import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const CHROME_CANDIDATES = [
	process.env.CHROME_BIN,
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter((candidate) => typeof candidate === 'string' && candidate.length > 0);

function findChromeBinary() {
	for (const candidate of CHROME_CANDIDATES) {
		if (candidate && existsSync(candidate)) return candidate;
	}
	throw new Error(
		'No Chromium/Chrome binary found. Set CHROME_BIN to a local Chrome or Chromium executable.'
	);
}

/** @returns {Promise<number>} */
function pickFreePort() {
	return new Promise((resolvePort, rejectPort) => {
		const probe = createServer();
		probe.on('error', rejectPort);
		probe.listen(0, '127.0.0.1', () => {
			const address = probe.address();
			const port = typeof address === 'object' && address ? address.port : 0;
			probe.close((err) => (err ? rejectPort(err) : resolvePort(port)));
		});
	});
}

/**
 * Minimal CDP client over Node 24's built-in WebSocket.
 */
class CdpSession {
	/** @param {WebSocket} ws */
	constructor(ws) {
		this.ws = ws;
		this.nextId = 1;
		/** @type {Map<number, { resolve: (value: any) => void, reject: (reason?: unknown) => void }>} */
		this.pending = new Map();
		/** @type {Map<string, Set<(params: any) => void>>} */
		this.listeners = new Map();

		ws.addEventListener('message', (event) => {
			const text = typeof event.data === 'string' ? event.data : String(event.data);
			const payload = JSON.parse(text);
			if (typeof payload.id === 'number') {
				const entry = this.pending.get(payload.id);
				if (!entry) return;
				this.pending.delete(payload.id);
				if (payload.error) {
					entry.reject(new Error(payload.error.message || JSON.stringify(payload.error)));
				} else {
					entry.resolve(payload.result);
				}
				return;
			}
			if (typeof payload.method === 'string') {
				const handlers = this.listeners.get(payload.method);
				if (handlers) {
					for (const handler of handlers) handler(payload.params);
				}
			}
		});
		ws.addEventListener('close', () => {
			for (const entry of this.pending.values()) {
				entry.reject(new Error('CDP WebSocket closed'));
			}
			this.pending.clear();
		});
		ws.addEventListener('error', () => {
			for (const entry of this.pending.values()) {
				entry.reject(new Error('CDP WebSocket error'));
			}
			this.pending.clear();
		});
	}

	/**
	 * @param {string} url
	 * @returns {Promise<CdpSession>}
	 */
	static async connect(url) {
		const ws = new WebSocket(url);
		await new Promise((resolveOpen, rejectOpen) => {
			ws.addEventListener('open', () => resolveOpen(undefined), { once: true });
			ws.addEventListener('error', (err) => rejectOpen(err), { once: true });
		});
		return new CdpSession(ws);
	}

	/**
	 * @param {string} method
	 * @param {Record<string, unknown>} [params]
	 * @param {number} [timeoutMs]
	 * @returns {Promise<any>}
	 */
	send(method, params = {}, timeoutMs = 20_000) {
		const id = this.nextId++;
		return new Promise((resolveSend, rejectSend) => {
			const timer = setTimeout(() => {
				if (this.pending.delete(id)) {
					rejectSend(new Error(`CDP timeout waiting for ${method}`));
				}
			}, timeoutMs);
			timer.unref();
			this.pending.set(id, {
				resolve: (value) => {
					clearTimeout(timer);
					resolveSend(value);
				},
				reject: (reason) => {
					clearTimeout(timer);
					rejectSend(reason);
				}
			});
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}

	/**
	 * @param {string} method
	 * @param {(params: any) => void} handler
	 */
	on(method, handler) {
		let set = this.listeners.get(method);
		if (!set) {
			set = new Set();
			this.listeners.set(method, set);
		}
		set.add(handler);
		return () => set?.delete(handler);
	}

	/**
	 * @param {string} method
	 * @param {(params: any) => boolean} [predicate]
	 * @param {number} [timeoutMs]
	 * @returns {Promise<any>}
	 */
	waitForEvent(method, predicate = () => true, timeoutMs = 5_000) {
		return new Promise((resolveEvent, rejectEvent) => {
			const timer = setTimeout(() => {
				unsubscribe();
				rejectEvent(new Error(`CDP timeout waiting for event ${method}`));
			}, timeoutMs);
			timer.unref();
			const unsubscribe = this.on(method, (params) => {
				if (!predicate(params)) return;
				clearTimeout(timer);
				unsubscribe();
				resolveEvent(params);
			});
		});
	}

	close() {
		try {
			this.ws.close();
		} catch {
			// Ignore close errors during teardown.
		}
	}
}

/**
 * Server preload script that mocks external upstream HTTPS endpoints offline
 * while leaving all local HTTP, SQLite, CSRF, ETag, and session routes untouched.
 */
const UPSTREAM_MOCK_SOURCE = `import { appendFileSync } from 'node:fs';

const eventsPath = process.env.FLAVORITHM_UPSTREAM_EVENTS_PATH ?? '';
const realFetch = globalThis.fetch.bind(globalThis);

function recordEvent(event) {
	appendFileSync(eventsPath, JSON.stringify(event) + '\\n', 'utf8');
}

globalThis.fetch = async (input, init = {}) => {
	const req = input instanceof Request ? input : new Request(input, init);
	const url = req.url;
	const signal = init.signal ?? (input instanceof Request ? input.signal : undefined);

	if (url === 'https://models.dev/api.json') {
		return Response.json({
			openai: {
				name: 'OpenAI',
				env: ['OPENAI_API_KEY'],
				doc: 'https://platform.openai.com/docs',
				models: {
					'gpt-4o-mini': {
						id: 'gpt-4o-mini',
						name: 'GPT-4o mini',
						modalities: { input: ['text', 'image'], output: ['text'] }
					}
				}
			}
		});
	}

	if (url === 'https://api.resend.com/emails') {
		const rawBody = await req.clone().text();
		const parsed = rawBody ? JSON.parse(rawBody) : {};
		const text = String(parsed.text || '');
		const match = text.match(/https?:\\/\\/[^\\s]+\\?reset=([^\\s&]+)/);
		recordEvent({
			kind: 'resend',
			to: parsed.to?.[0] ?? '',
			resetToken: match ? decodeURIComponent(match[1]) : ''
		});
		return Response.json({ id: 're_mock_browser_test' });
	}

	if (url === 'https://api.openai.com/v1/chat/completions') {
		const auth = req.headers.get('authorization') ?? '';
		const rawBody = await req.clone().text();

		if (rawBody.includes('Identify visible food ingredients')) {
			recordEvent({ kind: 'openai-vision-start', auth });
			await new Promise((resolveDelay, rejectDelay) => {
				const timer = setTimeout(resolveDelay, 15_000);
				if (signal) {
					if (signal.aborted) {
						clearTimeout(timer);
						recordEvent({ kind: 'openai-vision-aborted', auth });
						rejectDelay(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
						return;
					}
					signal.addEventListener(
						'abort',
						() => {
							clearTimeout(timer);
							recordEvent({ kind: 'openai-vision-aborted', auth });
							rejectDelay(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
						},
						{ once: true }
					);
				}
			});
			return Response.json({
				choices: [
					{
						message: {
							content: JSON.stringify({
								ingredients: [{ name: 'basil', quantity: 1, unit: 'bunch', category: 'Produce' }]
							})
						}
					}
				]
			});
		}

		if (rawBody.includes('Conversation transcript')) {
			recordEvent({ kind: 'openai-chat', auth });
			return Response.json({
				choices: [
					{
						message: {
							content: JSON.stringify({
								reply: 'Right away, Master. Opening the account sign-in dialog.',
								commands: [{ type: 'ui', action: 'sign-in' }]
							})
						}
					}
				]
			});
		}

		recordEvent({ kind: 'openai-generate', auth });
		return Response.json({
			choices: [
				{
					message: {
						content: JSON.stringify({
							recipes: [
								{
									title: 'Browser Verified Herb Risotto',
									description: 'Creamy arborio rice finished with fresh herbs.',
									image: '',
									time: 25,
									servings: 2,
									difficulty: 'Easy',
									cuisine: 'Italian',
									tags: ['weeknight', 'vegetarian'],
									ingredients: [{ name: 'Arborio rice', quantity: 1, unit: 'cup' }],
									steps: ['Simmer arborio rice with warm stock and herbs until creamy.'],
									nutrition: {
										calories: 420,
										fat: 12,
										saturatedFat: 4,
										sodium: 480,
										carbs: 64,
										fiber: 3,
										sugar: 2,
										protein: 11
									}
								}
							]
						})
					}
				}
			]
		});
	}

	return realFetch(input, init);
};
`;

if (!existsSync(resolve('build/handler.js'))) {
	throw new Error('Build output missing at build/handler.js. Run `npm run build` first.');
}

const chromeBin = findChromeBinary();
const screenshotDir = process.env.FLAVORITHM_SCREENSHOT_DIR?.trim() || '';
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });

const workDir = mkdtempSync(join(tmpdir(), 'flavorithm-browser-test-'));
const dbPath = join(workDir, 'browser-test.sqlite');
const eventsPath = join(workDir, 'upstream-events.jsonl');
const preloadPath = join(workDir, 'mock-upstream.mjs');
const profileDir = join(workDir, 'chrome-profile');
const tinyPngPath = join(workDir, 'scan-sample.png');

writeFileSync(eventsPath, '', 'utf8');
writeFileSync(preloadPath, UPSTREAM_MOCK_SOURCE, 'utf8');
mkdirSync(profileDir, { recursive: true });
// Valid 1x1 transparent PNG for photo scan input testing.
writeFileSync(
	tinyPngPath,
	Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
		'base64'
	)
);

const port = await pickFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const password = 'BrowserTestPassword123!';

/** @returns {Array<Record<string, any>>} */
function readUpstreamEvents() {
	const content = readFileSync(eventsPath, 'utf8').trim();
	if (!content) return [];
	return content.split('\n').map((line) => JSON.parse(line));
}

/**
 * Create a server-side HTTP client with cookie jar for multi-user fixture setup & assertions.
 */
function createApiClient() {
	let cookie = '';
	/**
	 * @param {string} path
	 * @param {unknown} [body]
	 * @param {string} [method]
	 * @param {Record<string, string>} [extraHeaders]
	 */
	return async function apiRequest(
		path,
		body,
		method = body === undefined ? 'GET' : 'POST',
		extraHeaders = {}
	) {
		const response = await fetch(`${baseUrl}${path}`, {
			method,
			headers: {
				Origin: baseUrl,
				...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
				...(cookie ? { Cookie: cookie } : {}),
				...extraHeaders
			},
			body: body === undefined ? undefined : JSON.stringify(body)
		});
		const setCookie = response.headers.get('set-cookie');
		if (setCookie) cookie = setCookie.split(';')[0];
		return { response, data: await response.json(), etag: response.headers.get('etag') };
	};
}

const server = spawn(
	process.execPath,
	['--import', pathToFileURL(preloadPath).href, 'server.mjs'],
	{
		env: {
			...process.env,
			HOST: '127.0.0.1',
			PORT: String(port),
			ORIGIN: baseUrl,
			FLAVORITHM_DB_PATH: dbPath,
			FLAVORITHM_UPSTREAM_EVENTS_PATH: eventsPath,
			FLAVORITHM_AUTH_MODE: 'local',
			FLAVORITHM_CHATGPT_AUTH_FLOW: 'local',
			RESEND_API_KEY: 're_mock_browser_test',
			EMAIL_FROM: 'Flavorithm <noreply@example.test>',
			BRAVE_SEARCH_API_KEY: ''
		},
		stdio: ['ignore', 'pipe', 'pipe']
	}
);

let serverOutput = '';
server.stdout.on('data', (chunk) => (serverOutput += chunk));
server.stderr.on('data', (chunk) => (serverOutput += chunk));

/** @type {import('node:child_process').ChildProcess | null} */
let chrome = null;
/** @type {CdpSession | null} */
let cdp = null;

try {
	for (let i = 0; i < 150; i++) {
		if (server.exitCode !== null) {
			throw new Error(`Browser test server exited early:\n${serverOutput}`);
		}
		try {
			const probe = await fetch(`${baseUrl}/api/auth`);
			if (probe.ok) break;
		} catch {
			// Wait for server startup.
		}
		if (i === 149) throw new Error(`Timed out waiting for server:\n${serverOutput}`);
		await pause(100);
	}

	const debugPort = await pickFreePort();
	chrome = spawn(
		chromeBin,
		[
			'--headless=new',
			'--no-sandbox',
			'--disable-gpu',
			'--disable-dev-shm-usage',
			'--disable-background-networking',
			'--disable-site-isolation-trials',
			'--disable-features=RenderDocument,BackForwardCache',
			'--no-first-run',
			'--no-default-browser-check',
			'--window-size=1280,900',
			`--remote-debugging-port=${debugPort}`,
			`--user-data-dir=${profileDir}`,
			`${baseUrl}/api/auth`
		],
		{ stdio: 'ignore', detached: true }
	);

	const devToolsOrigin = `http://127.0.0.1:${debugPort}`;
	for (let i = 0; i < 150; i++) {
		if (chrome.exitCode !== null) {
			throw new Error(`Chrome exited early (${chrome.exitCode}).`);
		}
		try {
			const listRes = await fetch(`${devToolsOrigin}/json/list`);
			if (listRes.ok) {
				/** @type {Array<{ type?: string, url?: string, webSocketDebuggerUrl?: string }>} */
				const targets = await listRes.json();
				const candidate = targets.find(
					(target) =>
						target.type === 'page' &&
						target.url === `${baseUrl}/api/auth` &&
						Boolean(target.webSocketDebuggerUrl)
				);
				if (candidate?.webSocketDebuggerUrl) {
					const probe = await CdpSession.connect(candidate.webSocketDebuggerUrl);
					const check = await probe
						.send(
							'Runtime.evaluate',
							{
								expression:
									"document.readyState === 'complete' && document.contentType === 'application/json'",
								returnByValue: true
							},
							1_000
						)
						.catch(() => null);
					if (check?.result?.value === true) {
						cdp = probe;
						break;
					}
					probe.close();
				}
			}
		} catch {
			// Wait for Chrome DevTools endpoint and initial COOP page commit.
		}
		await pause(100);
	}
	if (!cdp) {
		throw new Error('Could not attach CDP session to settled Chrome page target.');
	}

	const session = cdp;
	await session.send('Page.enable');
	await session.send('Runtime.enable');
	await session.send('DOM.enable');
	await session.send('Network.enable');
	await session.send('Network.setBlockedURLs', {
		urls: [
			'https://images.unsplash.com/*',
			'https://fonts.googleapis.com/*',
			'https://fonts.gstatic.com/*'
		]
	});
	await session.send('Network.setBypassServiceWorker', { bypass: true });
	await session.send('Page.addScriptToEvaluateOnNewDocument', {
		source: `
			try { delete Object.getPrototypeOf(navigator).serviceWorker; } catch {}
			(() => {
				globalThis.__flavorithmApiLog = [];
				const origFetch = globalThis.fetch.bind(globalThis);
				globalThis.fetch = async (input, init) => {
					const rawUrl =
						typeof input === 'string'
							? input
							: input instanceof URL
								? input.href
								: String(input?.url ?? '');
					const parsed = new URL(rawUrl, location.origin);
					const method = String(
						init?.method ??
							(typeof input === 'object' && input && 'method' in input ? input.method : 'GET')
					).toUpperCase();
					const res = await origFetch(input, init);
					if (parsed.origin === location.origin && parsed.pathname.startsWith('/api/')) {
						(globalThis.__flavorithmApiLog ??= []).push({
							url: parsed.pathname + parsed.search,
							method,
							status: res.status
						});
					}
					return res;
				};
			})();
		`
	});

	/** @type {Array<{ url: string, status: number, method: string }>} */
	const apiResponses = [];
	/** @type {Array<string>} */
	const pageErrors = [];
	/** @type {Map<string, { url: string, method: string }>} */
	const requestMeta = new Map();

	session.on('Runtime.exceptionThrown', (params) => {
		const details = params.exceptionDetails;
		pageErrors.push(
			String(details?.exception?.description || details?.text || 'Uncaught page exception')
		);
	});

	session.on('Network.requestWillBeSent', (params) => {
		const url = String(params.request?.url ?? '');
		if (url.startsWith(`${baseUrl}/api/`)) {
			requestMeta.set(String(params.requestId), {
				url: url.slice(baseUrl.length),
				method: String(params.request?.method ?? 'GET')
			});
		}
	});
	session.on('Network.responseReceived', (params) => {
		const meta = requestMeta.get(String(params.requestId));
		if (meta) {
			apiResponses.push({
				url: meta.url,
				method: meta.method,
				status: Number(params.response?.status ?? 0)
			});
		}
	});

	/**
	 * @param {string} expression
	 * @returns {Promise<any>}
	 */
	async function evalInPage(expression) {
		const outcome = await session.send(
			'Runtime.evaluate',
			{
				expression,
				awaitPromise: true,
				returnByValue: true
			},
			10_000
		);
		if (outcome.exceptionDetails) {
			const desc =
				outcome.exceptionDetails.exception?.description ||
				outcome.exceptionDetails.text ||
				'Runtime evaluation error';
			throw new Error(`${desc}\nExpression: ${expression}`);
		}
		return outcome.result?.value;
	}

	/**
	 * Evaluate a function in the page context with structured JSON arguments via CDP
	 * without interpolating dynamic values into JS source strings.
	 *
	 * @param {(...args: any[]) => unknown} pageFn
	 * @param {...unknown} args
	 * @returns {Promise<any>}
	 */
	async function callInPage(pageFn, ...args) {
		const globalObj = await session.send('Runtime.evaluate', { expression: 'globalThis' }, 10_000);
		const objectId = globalObj.result?.objectId;
		if (!objectId) throw new Error('Could not resolve page globalThis objectId');
		const outcome = await session.send(
			'Runtime.callFunctionOn',
			{
				objectId,
				functionDeclaration: pageFn.toString(),
				arguments: args.map((value) => ({ value })),
				awaitPromise: true,
				returnByValue: true
			},
			10_000
		);
		if (outcome.exceptionDetails) {
			const desc =
				outcome.exceptionDetails.exception?.description ||
				outcome.exceptionDetails.text ||
				'Runtime callFunctionOn error';
			throw new Error(desc);
		}
		return outcome.result?.value;
	}

	/**
	 * @param {string | (() => Promise<any>)} check
	 * @param {string} label
	 * @param {number} [timeoutMs]
	 */
	async function waitFor(check, label, timeoutMs = 10_000) {
		const deadline = Date.now() + timeoutMs;
		let lastError = '';
		while (Date.now() < deadline) {
			try {
				const value = typeof check === 'function' ? await check() : await evalInPage(check);
				if (value) return value;
			} catch (err) {
				lastError = err instanceof Error ? err.message : String(err);
			}
			await pause(60);
		}
		const snapshot = await evalInPage(
			`JSON.stringify({ url: location.href, readyState: document.readyState, navMarker: Boolean(globalThis.__flavorithmNavMarker), hasMain: Boolean(document.querySelector('main#kitchen-content')), apiLog: globalThis.__flavorithmApiLog ?? null, dialog: document.querySelector('[role="dialog"]')?.getAttribute('aria-label') ?? null, toast: document.querySelector('.toast')?.textContent?.trim() ?? null, error: document.querySelector('[role="alert"]')?.textContent?.trim() ?? null })`
		).catch((e) => `evalError:${e instanceof Error ? e.message : String(e)}`);
		const recentApi = JSON.stringify(apiResponses.slice(-10));
		const recentErrors = pageErrors.length
			? ` Errors: ${JSON.stringify(pageErrors.slice(-5))}`
			: '';
		throw new Error(
			`Timed out waiting for ${label}.${lastError ? ` Last error: ${lastError}.` : ''} Page: ${snapshot} API: ${recentApi}${recentErrors}`
		);
	}

	/**
	 * @param {string} url
	 */
	async function navigateTo(url) {
		await evalInPage(`(globalThis.__flavorithmNavMarker = true)`).catch(() => {});
		const loaded = session
			.waitForEvent('Page.loadEventFired', () => true, 15_000)
			.catch(() => null);
		await session.send('Page.navigate', { url });
		await loaded;
		await waitFor(
			`!globalThis.__flavorithmNavMarker && document.readyState === 'complete' && Boolean(document.querySelector('main#kitchen-content')) && Array.isArray(globalThis.__flavorithmApiLog) && globalThis.__flavorithmApiLog.some((r) => r.url === '/api/auth')`,
			`app shell mount and hydration on ${url}`,
			15_000
		);
		await pause(60);
	}

	async function reloadPage() {
		const currentUrl = await evalInPage(`location.href`);
		await navigateTo(String(currentUrl));
	}

	/**
	 * @param {string} selector
	 */
	async function clickSelector(selector) {
		await waitFor(
			() =>
				callInPage((sel) => {
					const el = /** @type {HTMLButtonElement | null} */ (document.querySelector(sel));
					return Boolean(el && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
				}, selector),
			`clickable ${selector}`
		);
		await callInPage((sel) => {
			const el = /** @type {HTMLElement | null} */ (document.querySelector(sel));
			el?.click();
			return true;
		}, selector);
	}

	/**
	 * @param {string} text
	 * @param {string} [rootSelector]
	 */
	async function clickButtonByText(text, rootSelector = 'document') {
		await waitFor(
			() =>
				callInPage(
					(buttonText, rootSel) => {
						const root = rootSel === 'document' ? document : document.querySelector(rootSel);
						if (!root) return false;
						const btn = [...root.querySelectorAll('button')].find(
							(b) =>
								!b.disabled &&
								b.getAttribute('aria-disabled') !== 'true' &&
								b.textContent?.replace(/\s+/g, ' ').trim().includes(buttonText)
						);
						if (!btn) return false;
						btn.click();
						return true;
					},
					text,
					rootSelector
				),
			`button "${text}" in ${rootSelector}`
		);
	}

	/**
	 * @param {string} selector
	 * @param {string} value
	 */
	async function setInputValue(selector, value) {
		await waitFor(
			() => callInPage((sel) => Boolean(document.querySelector(sel)), selector),
			`input ${selector}`
		);
		await callInPage(
			(sel, nextVal) => {
				const el = document.querySelector(sel);
				if (!el) return false;
				const proto =
					el instanceof HTMLTextAreaElement
						? HTMLTextAreaElement.prototype
						: HTMLInputElement.prototype;
				const desc = Object.getOwnPropertyDescriptor(proto, 'value');
				desc?.set?.call(el, nextVal);
				el.dispatchEvent(new Event('input', { bubbles: true }));
				el.dispatchEvent(new Event('change', { bubbles: true }));
				return true;
			},
			selector,
			value
		);
	}

	/**
	 * @param {string} filename
	 */
	async function captureScreenshotIfRequested(filename) {
		if (!screenshotDir) return;
		await pause(180);
		const shot = await session.send('Page.captureScreenshot', { format: 'png' });
		writeFileSync(join(screenshotDir, filename), Buffer.from(shot.data, 'base64'));
	}

	// =========================================================================
	// Scenario 1: Guest promotion across page reload + local registration
	// =========================================================================
	console.log('1/5 Verifying guest promotion across reload and local signup migration...');
	await navigateTo(`${baseUrl}/`);
	await waitFor(
		`document.querySelectorAll('article.recipe-card').length >= 8`,
		'starter recipes rendered'
	);

	// Toggle 'Lemon-herb chicken & crispy potatoes' bookmark twice (unsave -> save) to promote it.
	for (const expectedPrefix of [
		'Save recipe Lemon-herb chicken',
		'Unsave recipe Lemon-herb chicken'
	]) {
		await evalInPage(`(() => {
			const card = [...document.querySelectorAll('article.recipe-card')].find((el) =>
				el.textContent?.includes('Lemon-herb chicken')
			);
			const btn = card?.querySelector('button.save-recipe');
			if (!btn) throw new Error('Bookmark button not found');
			btn.click();
			return true;
		})()`);
		await waitFor(
			() =>
				callInPage((prefix) => {
					const card = [...document.querySelectorAll('article.recipe-card')].find((el) =>
						el.textContent?.includes('Lemon-herb chicken')
					);
					const ariaLabel = card?.querySelector('button.save-recipe')?.getAttribute('aria-label');
					return typeof ariaLabel === 'string' && ariaLabel.startsWith(prefix);
				}, expectedPrefix),
			`Lemon-herb chicken bookmark -> ${expectedPrefix}`
		);
	}

	// Navigate to My pantry and edit starter 'eggs' quantity from 4 -> 12.
	await clickButtonByText('My pantry', 'aside.sidebar nav');
	await clickSelector('[data-pantry-edit="pantry-eggs"]');
	await setInputValue('#pantry-amount-pantry-eggs', '12');
	await clickSelector('form.pantry-edit-form button.pantry-done-button');
	await waitFor(
		`(() => {
			const raw = localStorage.getItem('flavorithm-guest-kitchen');
			if (!raw) return false;
			const parsed = JSON.parse(raw);
			const eggs = parsed.pantry?.find((i) => i.id === 'pantry-eggs');
			return eggs?.quantity === 12 && eggs?.sample === false;
		})()`,
		'promoted guest pantry persisted to localStorage'
	);

	// Reload browser page and verify promoted items are NOT re-tagged as sample.
	await reloadPage();
	await clickButtonByText('My pantry', 'aside.sidebar nav');
	const guestAfterReload = await evalInPage(`(() => {
		const raw = JSON.parse(localStorage.getItem('flavorithm-guest-kitchen') || '{}');
		const eggs = raw.pantry?.find((i) => i.id === 'pantry-eggs');
		const chicken = raw.recipes?.find((r) => r.id === 'lemon-herb-chicken');
		return {
			schema: localStorage.getItem('flavorithm-guest-schema'),
			eggsQuantity: eggs?.quantity,
			eggsSample: eggs?.sample,
			chickenSaved: chicken?.saved,
			chickenSampleSaved: chicken?.sampleSaved
		};
	})()`);
	assert.deepEqual(guestAfterReload, {
		schema: '1',
		eggsQuantity: 12,
		eggsSample: false,
		chickenSaved: true,
		chickenSampleSaved: false
	});

	// Register local account via AccountDialogs and verify promoted items migrate while untouched samples clear.
	await clickSelector('aside.sidebar button.profile-button');
	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Sign in or create an account'`,
		'Account dialog open'
	);
	await captureScreenshotIfRequested('account-dialog.png');
	await setInputValue('#auth-name', 'Alice Chef');
	await setInputValue('#auth-email', 'alice@example.test');
	await setInputValue('#auth-password', password);
	await clickSelector('[role="dialog"] form button[type="submit"]');

	await waitFor(
		`Boolean(document.querySelector('aside.sidebar button.profile-button')?.textContent?.includes('Alice Chef')) && document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Recipe preferences'`,
		'Alice signed in and Recipe preferences onboarding dialog open'
	);
	await clickButtonByText('Maybe later', '[role="dialog"]');
	await waitFor(`!document.querySelector('[role="dialog"]')`, 'Post-signup dialog closed');
	// Wait for staged signup migration PUT /api/state to complete.
	await waitFor(
		`localStorage.getItem('flavorithm-guest-kitchen') === null && localStorage.getItem('flavorithm-guest-schema') === null`,
		'guest storage cleared after baseline adoption and staging'
	);
	await waitFor(
		`!document.body.textContent?.includes('Saving changes')`,
		'initial signup sync settled'
	);

	const aliceServerState = await evalInPage(`fetch('/api/state').then((r) => r.json())`);
	assert.equal(aliceServerState.state.pantry.length, 1);
	assert.equal(aliceServerState.state.pantry[0].name, 'eggs');
	assert.equal(aliceServerState.state.pantry[0].quantity, 12);
	const savedIdsAfterSignup = aliceServerState.state.recipes
		.filter((/** @type {{ saved?: boolean }} */ r) => r.saved)
		.map((/** @type {{ id: string }} */ r) => r.id);
	assert.deepEqual(savedIdsAfterSignup, ['lemon-herb-chicken']);

	// =========================================================================
	// Scenario 2: Same-tab sign-in clears apiKey and cancels active photo scan
	// =========================================================================
	console.log('2/5 Verifying same-tab sign-in clears apiKey and cancels active photo scan...');
	const benApi = createApiClient();
	const benReg = await benApi('/api/auth', {
		action: 'register',
		name: 'Ben Baker',
		email: 'ben@example.test',
		password
	});
	assert.equal(benReg.response.status, 201);
	const benUserId = String(benReg.data.user.id);

	// Enter Alice's API key in Settings.
	await evalInPage(`(globalThis.__flavorithmApiLog = [])`);
	await clickButtonByText('Settings & themes', 'aside.sidebar');
	await waitFor(
		`Boolean(document.querySelector('#ai-provider-api-key')) && Array.isArray(globalThis.__flavorithmApiLog) && globalThis.__flavorithmApiLog.some((r) => r.url.startsWith('/api/models'))`,
		'API key input visible and Settings catalog loaded'
	);
	await setInputValue('#ai-provider-api-key', 'sk-alice-tab-secret');
	await clickButtonByText('Done', '[role="dialog"]');
	await waitFor(`!document.querySelector('[role="dialog"]')`, 'Settings closed');

	// Ask Basil for a sign-in action button so we can trigger same-tab sign-in while a scan is running.
	await clickSelector('button.butler-launcher');
	await setInputValue('.butler-panel textarea', 'Open sign-in please');
	await clickSelector('.butler-panel button.butler-send');
	await waitFor(
		`Boolean(document.querySelector('.butler-panel button.action-button'))`,
		'Basil sign-in action card'
	);
	await clickSelector('.butler-panel button[aria-label="Close dialog"]');
	await waitFor(`!document.querySelector('.butler-panel')`, 'Basil closed');

	// Navigate to Discover and start a photo scan (mock holds OpenAI vision open for 2.5s).
	await clickButtonByText('Discover', 'aside.sidebar nav');
	const docRoot = await session.send('DOM.getDocument', { depth: 1 });
	const fileInputNode = await session.send('DOM.querySelector', {
		nodeId: docRoot.root.nodeId,
		selector: 'input[type="file"][aria-label="Scan ingredients"]'
	});
	assert.ok(fileInputNode.nodeId, 'Expected hidden scan file input node');
	await session.send('DOM.setFileInputFiles', {
		nodeId: fileInputNode.nodeId,
		files: [tinyPngPath]
	});
	await waitFor(
		`Boolean(document.querySelector('.scan-status'))`,
		'photo scan status banner active'
	);
	for (let i = 0; i < 60; i++) {
		if (readUpstreamEvents().some((e) => e.kind === 'openai-vision-start')) break;
		await pause(50);
	}
	assert.ok(
		readUpstreamEvents().some((e) => e.kind === 'openai-vision-start'),
		'Expected User A vision scan to reach upstream before User B sign-in'
	);

	// While the scan is actively in flight, open Account sign-in via Basil and sign in as Ben!
	await clickSelector('button.butler-launcher');
	await clickSelector('.butler-panel button.action-button');
	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Sign in or create an account'`,
		'Account dialog opened during active scan'
	);
	// Switch to login mode if needed.
	if (
		await evalInPage(
			`document.querySelector('[role="dialog"] h2')?.textContent?.trim() === 'Create an account'`
		)
	) {
		await clickButtonByText('Already have a kitchen? Sign in', '[role="dialog"]');
		await waitFor(
			`document.querySelector('[role="dialog"] h2')?.textContent?.trim() === 'Sign in'`,
			'Account dialog switched to login mode'
		);
	}
	await setInputValue('#auth-email', 'ben@example.test');
	await setInputValue('#auth-password', password);
	await clickSelector('[role="dialog"] form button[type="submit"]');

	await waitFor(
		`document.querySelector('aside.sidebar button.profile-button')?.textContent?.includes('Ben Baker') && !document.querySelector('[role="dialog"]')`,
		'Ben signed in in same tab'
	);
	assert.equal(await evalInPage(`Boolean(document.querySelector('.scan-status'))`), false);

	await waitFor(`true`, 'upstream abort flush');
	for (let i = 0; i < 30; i++) {
		if (readUpstreamEvents().some((e) => e.kind === 'openai-vision-aborted')) break;
		await pause(50);
	}
	assert.ok(
		readUpstreamEvents().some((e) => e.kind === 'openai-vision-aborted'),
		'Expected User A in-flight vision scan to be aborted on User B sign-in'
	);

	// Verify Alice's API key did NOT leak into Ben's session.
	await clickButtonByText('Settings & themes', 'aside.sidebar');
	await waitFor(`Boolean(document.querySelector('#ai-provider-api-key'))`, 'Ben API key input');
	const benKeyInputValue = await evalInPage(
		`document.querySelector('#ai-provider-api-key')?.value ?? 'missing'`
	);
	assert.equal(benKeyInputValue, '');
	await clickButtonByText('Done', '[role="dialog"]');
	await waitFor(`!document.querySelector('[role="dialog"]')`, 'Settings closed');

	// =========================================================================
	// Scenario 3: ?reset survives reload and resetPassword clears revoked session
	// =========================================================================
	console.log('3/5 Verifying ?reset survives reload and resetPassword clears revoked session...');
	const resetReq = await benApi('/api/auth', {
		action: 'requestPasswordReset',
		email: 'ben@example.test'
	});
	assert.equal(resetReq.response.status, 200);
	const resendEvent = readUpstreamEvents()
		.reverse()
		.find((e) => e.kind === 'resend' && e.to === 'ben@example.test');
	assert.ok(resendEvent?.resetToken, 'Expected captured password reset token');
	const resetToken = String(resendEvent.resetToken);

	// Navigate to /?reset=<token> while signed in as Ben.
	await navigateTo(`${baseUrl}/?reset=${encodeURIComponent(resetToken)}`);
	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Reset password'`,
		'Reset password dialog open'
	);
	assert.equal(await evalInPage(`new URL(location.href).searchParams.get('reset')`), resetToken);

	// Reload before submitting and confirm ?reset stays active and dialog reopens.
	await reloadPage();
	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Reset password'`,
		'Reset password dialog reopened after reload'
	);
	assert.equal(await evalInPage(`new URL(location.href).searchParams.get('reset')`), resetToken);
	await captureScreenshotIfRequested('reset-dialog.png');

	apiResponses.length = 0;
	await evalInPage(`(globalThis.__flavorithmApiLog = [])`);
	const newBenPassword = 'BenResetPassword789!';
	await setInputValue('#reset-password', newBenPassword);
	await clickSelector('[role="dialog"] form button[type="submit"]');

	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Sign in or create an account' && location.search === ''`,
		'Reset completed, URL cleaned, and Account sign-in dialog opened'
	);
	await pause(250);
	const postResetState = await evalInPage(`({
		lastAccount: localStorage.getItem('flavorithm-last-account'),
		sidebarProfile: document.querySelector('aside.sidebar button.profile-button')?.textContent?.replace(/\\s+/g, ' ').trim() ?? '',
		apiLog: globalThis.__flavorithmApiLog ?? []
	})`);
	assert.equal(postResetState.lastAccount, null);
	assert.match(postResetState.sidebarProfile, /Sign in/);
	const postReset401s = postResetState.apiLog.filter(
		(/** @type {{ status: number }} */ r) => r.status === 401
	);
	assert.deepEqual(
		postReset401s,
		[],
		`Expected zero 401 zombie requests after resetPassword, got: ${JSON.stringify(postReset401s)}`
	);

	// =========================================================================
	// Scenario 4: Household join & leave preserve personal AI key & refresh ChatGPT
	// =========================================================================
	console.log('4/5 Verifying household join/leave preserve personal AI and refresh connections...');
	const aliceApi = createApiClient();
	const aliceLogin = await aliceApi('/api/auth', {
		action: 'login',
		email: 'alice@example.test',
		password
	});
	assert.equal(aliceLogin.response.status, 200);
	const inviteOne = await aliceApi('/api/household', { action: 'createInvite' });
	assert.equal(inviteOne.response.status, 200);

	// Persist usePersonalAI: true on Ben's preferences so personal AI override is active.
	const benLogin = await benApi('/api/auth', {
		action: 'login',
		email: 'ben@example.test',
		password: newBenPassword
	});
	assert.equal(benLogin.response.status, 200);
	const benState = await benApi('/api/state');
	const savedBenPrefs = await benApi(
		'/api/state',
		{
			state: {
				...benState.data.state,
				preferences: {
					...benState.data.state.preferences,
					usePersonalAI: true,
					provider: 'openai',
					model: 'gpt-4o-mini'
				}
			}
		},
		'PUT',
		{ 'If-Match': String(benState.etag) }
	);
	assert.equal(savedBenPrefs.response.status, 200);

	// Sign in as Ben in the browserAccount dialog already open from Scenario 3!
	await setInputValue('#auth-email', 'ben@example.test');
	await setInputValue('#auth-password', newBenPassword);
	await clickSelector('[role="dialog"] form button[type="submit"]');
	await waitFor(
		`document.querySelector('aside.sidebar button.profile-button')?.textContent?.includes('Ben Baker') && !document.querySelector('[role="dialog"]')`,
		'Ben signed in with new password'
	);

	// Enter Ben's personal OpenAI API key in Settings.
	await clickButtonByText('Settings & themes', 'aside.sidebar');
	await waitFor(`Boolean(document.querySelector('#ai-provider-api-key'))`, 'Ben API key input');
	await setInputValue('#ai-provider-api-key', 'sk-ben-personal-key');
	await clickButtonByText('Done', '[role="dialog"]');
	await waitFor(`!document.querySelector('[role="dialog"]')`, 'Settings closed');

	// Join Alice's household via HouseholdDialogs.
	await clickButtonByText('My household', 'aside.sidebar');
	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Your household' && document.querySelectorAll('[role="dialog"] .member-row').length >= 1`,
		'Household dialog open and roster loaded'
	);

	apiResponses.length = 0;
	await evalInPage(`(globalThis.__flavorithmApiLog = [])`);
	await setInputValue('#household-join-code', String(inviteOne.data.inviteCode));
	await clickSelector('[role="dialog"] form button[type="submit"]');
	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Your household' && document.querySelectorAll('[role="dialog"] .member-row').length === 2 && Boolean(document.querySelector('.toast')?.textContent?.includes('Welcome to your shared kitchen.'))`,
		'Joined household transition completed with 2 members visible'
	);
	await captureScreenshotIfRequested('household-dialog.png');
	await clickSelector('[role="dialog"] button.dialog-close');
	await waitFor(`!document.querySelector('[role="dialog"]')`, 'Household dialog closed');
	const joinApiLog = await evalInPage(`globalThis.__flavorithmApiLog ?? []`);
	assert.ok(
		joinApiLog.some(
			(/** @type {{ url: string, status: number }} */ r) =>
				r.url === '/api/connections/chatgpt' && r.status === 200
		),
		'Expected /api/connections/chatgpt refresh during join'
	);

	// Click Generate recipes immediately without visiting Settings.
	await clickButtonByText('Discover', 'aside.sidebar nav');
	await clickButtonByText('Generate', '.recipe-section');
	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Generate recipes'`,
		'Generate recipes dialog open'
	);
	await setInputValue('#generate-prompt', 'Herb risotto from shared pantry');
	await clickSelector('[role="dialog"] form button[type="submit"]');
	await waitFor(
		`!document.querySelector('[role="dialog"]') && Boolean(document.body.textContent?.includes('Browser Verified Herb Risotto'))`,
		'Generated recipe rendered without opening Settings'
	);
	assert.ok(
		readUpstreamEvents().some(
			(e) => e.kind === 'openai-generate' && e.auth === 'Bearer sk-ben-personal-key'
		),
		'Expected /api/ai generate to use preserved sk-ben-personal-key after join'
	);

	// Now leave the household and verify ChatGPT connections refresh again & apiKey stays intact.
	await clickButtonByText('My household', 'aside.sidebar');
	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Your household' && document.querySelectorAll('[role="dialog"] .member-row').length === 2`,
		'Household dialog open with 2 members before leave'
	);
	await clickButtonByText('Leave this household', '[role="dialog"]');
	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Leave household'`,
		'Leave household confirmation dialog'
	);
	apiResponses.length = 0;
	await evalInPage(`(globalThis.__flavorithmApiLog = [])`);
	await clickSelector('[role="dialog"] button.danger-action');
	await waitFor(`!document.querySelector('[role="dialog"]')`, 'Left household and dialog closed');
	const leaveApiLog = await evalInPage(`globalThis.__flavorithmApiLog ?? []`);
	assert.ok(
		leaveApiLog.some(
			(/** @type {{ url: string, status: number }} */ r) =>
				r.url === '/api/connections/chatgpt' && r.status === 200
		),
		'Expected /api/connections/chatgpt refresh during leaveHousehold'
	);

	await clickButtonByText('Settings & themes', 'aside.sidebar');
	await waitFor(
		`Boolean(document.querySelector('#ai-provider-api-key'))`,
		'API key input after leave'
	);
	assert.equal(
		await evalInPage(`document.querySelector('#ai-provider-api-key')?.value ?? ''`),
		'sk-ben-personal-key'
	);
	await clickButtonByText('Done', '[role="dialog"]');
	await waitFor(`!document.querySelector('[role="dialog"]')`, 'Settings closed');

	// =========================================================================
	// Scenario 5: Shared-household account deletion flushes edits & clears voice key
	// =========================================================================
	console.log(
		'5/5 Verifying shared-household deleteAccount flushes uncommitted pantry edit and removes voice storage...'
	);
	const inviteTwo = await aliceApi('/api/household', { action: 'createInvite' });
	assert.equal(inviteTwo.response.status, 200);
	const benRejoin = await benApi('/api/household', {
		action: 'join',
		code: inviteTwo.data.inviteCode,
		confirmReplace: true
	});
	assert.equal(benRejoin.response.status, 200);

	// Reload so client `members` starts empty (`[]`), proving deleteAccount checks /api/household!
	await reloadPage();
	await waitFor(
		`document.querySelector('aside.sidebar button.profile-button')?.textContent?.includes('Ben Baker')`,
		'Ben hydrated in shared household after reload'
	);
	await callInPage(
		(storageKey) => localStorage.setItem(storageKey, '{"provider":"groq"}'),
		`flavorithm-voice:${benUserId}`
	);

	// Open My pantry and leave an inline edit uncommitted (eggs quantity 12 -> 24), then immediately delete account!
	await clickButtonByText('My pantry', 'aside.sidebar nav');
	await clickSelector('[data-pantry-edit="pantry-eggs"]');
	await setInputValue('#pantry-amount-pantry-eggs', '24');

	await clickButtonByText('Settings & themes', 'aside.sidebar');
	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Settings'`,
		'Settings dialog open'
	);
	await clickButtonByText('Delete account', '[role="dialog"]');
	await waitFor(
		`document.querySelector('[role="dialog"]')?.getAttribute('aria-label') === 'Delete account'`,
		'Delete account dialog open'
	);
	await setInputValue('#delete-password', newBenPassword);
	await clickSelector('[role="dialog"] form button[type="submit"]');

	await waitFor(
		`!document.querySelector('[role="dialog"]') && Boolean(document.querySelector('aside.sidebar button.profile-button')?.textContent?.includes('Sign in'))`,
		'Ben account deleted and returned to guest kitchen'
	);

	assert.equal(
		await callInPage(
			(storageKey) => localStorage.getItem(storageKey),
			`flavorithm-voice:${benUserId}`
		),
		null
	);

	// Surviving household member Alice must see the flushed quantity (24)!
	const aliceFinalState = await aliceApi('/api/state');
	assert.equal(aliceFinalState.response.status, 200);
	const sharedEggs = aliceFinalState.data.state.pantry.find(
		(/** @type {{ id: string }} */ item) => item.id === 'pantry-eggs'
	);
	assert.equal(sharedEggs?.quantity, 24);

	console.log('Browser verification passed (5/5 scenarios).');
} finally {
	cdp?.close();
	if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
		try {
			if (chrome.pid) process.kill(-chrome.pid, 'SIGKILL');
		} catch {
			chrome.kill('SIGKILL');
		}
		await Promise.race([
			new Promise((resolveExit) => chrome?.once('exit', resolveExit)),
			pause(2_000)
		]);
	}
	if (server.exitCode === null && server.signalCode === null) {
		server.kill('SIGTERM');
		const forceServerKill = setTimeout(() => {
			if (server.exitCode === null && server.signalCode === null) {
				server.kill('SIGKILL');
			}
		}, 2_000);
		forceServerKill.unref();
		await new Promise((resolveExit) => server.once('exit', resolveExit));
		clearTimeout(forceServerKill);
	}
	rmSync(workDir, { recursive: true, force: true });
}

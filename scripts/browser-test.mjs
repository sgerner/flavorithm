import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createInitialState } from '../src/lib/data.ts';

/**
 * Resolve a local Chromium/Chrome binary without installing external browser packages.
 * @returns {string}
 */
function resolveChromeBinary() {
	/** @type {string[]} */
	const playwrightBins = [];
	const pwRoot = join(homedir(), '.cache', 'ms-playwright');
	if (existsSync(pwRoot)) {
		for (const entry of readdirSync(pwRoot).sort().reverse()) {
			if (entry.startsWith('chromium_headless_shell-')) {
				playwrightBins.push(
					join(pwRoot, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
					join(pwRoot, entry, 'chrome-linux', 'headless_shell')
				);
			} else if (entry.startsWith('chromium-')) {
				playwrightBins.push(
					join(pwRoot, entry, 'chrome-linux64', 'chrome'),
					join(pwRoot, entry, 'chrome-linux', 'chrome')
				);
			}
		}
	}
	const candidates = [
		process.env.CHROME_BIN?.trim(),
		...playwrightBins,
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
		'/usr/bin/google-chrome',
		'/usr/bin/google-chrome-stable',
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
	].filter(/** @param {string | undefined} v @returns {v is string} */ (v) => Boolean(v));
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	throw new Error(
		'No Chrome/Chromium binary found. Set CHROME_BIN to a local Chrome executable path.'
	);
}

/**
 * Minimal Chrome DevTools Protocol client over Node 24's built-in WebSocket.
 */
class CdpSession {
	/**
	 * @param {WebSocket} ws
	 */
	constructor(ws) {
		this.ws = ws;
		this.nextId = 1;
		/** @type {Map<number, { resolve: (value: any) => void, reject: (err: Error) => void }>} */
		this.pending = new Map();
		/** @type {Map<string, Set<(params: any) => void>>} */
		this.listeners = new Map();

		ws.addEventListener('message', (event) => {
			const data = JSON.parse(String(event.data));
			if (typeof data.id === 'number') {
				const waiter = this.pending.get(data.id);
				if (!waiter) return;
				this.pending.delete(data.id);
				if (data.error) {
					waiter.reject(new Error(data.error.message || JSON.stringify(data.error)));
				} else {
					waiter.resolve(data.result);
				}
				return;
			}
			if (typeof data.method === 'string') {
				const handlers = this.listeners.get(data.method);
				if (handlers) {
					for (const handler of handlers) handler(data.params);
				}
			}
		});
		ws.addEventListener('close', () => {
			for (const [, waiter] of this.pending) {
				waiter.reject(new Error('CDP WebSocket closed'));
			}
			this.pending.clear();
		});
	}

	/**
	 * @param {string} wsUrl
	 * @returns {Promise<CdpSession>}
	 */
	static async connect(wsUrl) {
		const ws = new WebSocket(wsUrl);
		await new Promise((resolve, reject) => {
			ws.addEventListener('open', resolve, { once: true });
			ws.addEventListener('error', (err) => reject(new Error(`CDP WebSocket error: ${err}`)), {
				once: true
			});
		});
		return new CdpSession(ws);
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
	}

	/**
	 * @param {string} method
	 * @param {Record<string, unknown>} [params]
	 * @param {number} [timeoutMs]
	 * @returns {Promise<any>}
	 */
	send(method, params = {}, timeoutMs = 15000) {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				if (this.pending.delete(id)) {
					reject(new Error(`CDP ${method} timed out`));
				}
			}, timeoutMs);
			timer.unref?.();
			this.pending.set(id, {
				resolve: (value) => {
					clearTimeout(timer);
					resolve(value);
				},
				reject: (err) => {
					clearTimeout(timer);
					reject(err);
				}
			});
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}

	/**
	 * Navigate to a URL and wait for its specific loaderId 'load' lifecycle event.
	 * @param {string} url
	 */
	async navigate(url) {
		/** @type {Set<string>} */
		const seenLoaders = new Set();
		/** @type {string | null} */
		let expectedLoader = null;
		/** @type {() => void} */
		let finish = () => {};
		const loaded = new Promise((resolve) => {
			/** @param {any} params */
			const onLifecycle = (params) => {
				if (params?.name !== 'load' || typeof params?.loaderId !== 'string') return;
				seenLoaders.add(params.loaderId);
				if (expectedLoader && params.loaderId === expectedLoader) {
					cleanup();
				}
			};
			const timer = setTimeout(() => cleanup(), 10000);
			timer.unref?.();
			const cleanup = () => {
				clearTimeout(timer);
				this.listeners.get('Page.lifecycleEvent')?.delete(onLifecycle);
				resolve(undefined);
			};
			finish = cleanup;
			this.on('Page.lifecycleEvent', onLifecycle);
		});
		const nav = await this.send('Page.navigate', { url });
		if (nav?.errorText) {
			finish();
			throw new Error(`Page.navigate(${url}) failed: ${nav.errorText}`);
		}
		if (!nav?.loaderId || seenLoaders.has(nav.loaderId)) {
			finish();
		} else {
			expectedLoader = nav.loaderId;
		}
		await loaded;
	}

	/**
	 * Evaluate an expression in the page context and return its JSON-serializable value.
	 * @template T
	 * @param {string} expression
	 * @param {number} [timeoutMs]
	 * @returns {Promise<T>}
	 */
	async eval(expression, timeoutMs = 10000) {
		const res = await this.send(
			'Runtime.evaluate',
			{
				expression,
				awaitPromise: true,
				returnByValue: true
			},
			timeoutMs
		);
		if (res.exceptionDetails) {
			const detail =
				res.exceptionDetails.exception?.description ||
				res.exceptionDetails.text ||
				'Runtime.evaluate exception';
			throw new Error(detail);
		}
		return /** @type {T} */ (res.result?.value);
	}

	/**
	 * Wait until a page predicate returns a truthy value.
	 * @template T
	 * @param {string} expression
	 * @param {string} label
	 * @param {number} [timeoutMs]
	 * @returns {Promise<T>}
	 */
	async waitFor(expression, label, timeoutMs = 10000) {
		const deadline = Date.now() + timeoutMs;
		let lastError = '';
		while (Date.now() < deadline) {
			try {
				const value = await this.eval(expression, 1500);
				if (value) return /** @type {T} */ (value);
			} catch (err) {
				lastError = err instanceof Error ? err.message : String(err);
			}
			await pause(40);
		}
		let detail = '';
		try {
			detail = JSON.stringify(
				await this.eval(
					`({ path: window.location.pathname, hydrated: window.__stateHydratedCount, avatar: Boolean(document.querySelector('.top-avatar')?.textContent?.includes('Account settings')), butler: Boolean(document.querySelector('.butler-launcher')) })`,
					1000
				)
			);
		} catch {}
		throw new Error(
			`Timed out waiting for ${label}${lastError ? ` (last error: ${lastError})` : ''}${detail ? ` ${detail}` : ''}`
		);
	}

	/**
	 * Dispatch a real keyboard key press via CDP Input.dispatchKeyEvent.
	 * @param {'Enter' | ' ' | 'Escape'} key
	 */
	async pressKey(key) {
		const spec =
			key === 'Enter'
				? { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }
				: key === ' '
					? { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' }
					: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, text: '' };
		await this.send('Input.dispatchKeyEvent', {
			type: spec.text ? 'rawKeyDown' : 'keyDown',
			key: spec.key,
			code: spec.code,
			windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
			nativeVirtualKeyCode: spec.windowsVirtualKeyCode
		});
		if (spec.text) {
			await this.send('Input.dispatchKeyEvent', {
				type: 'char',
				key: spec.key,
				code: spec.code,
				text: spec.text,
				unmodifiedText: spec.text,
				windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
				nativeVirtualKeyCode: spec.windowsVirtualKeyCode
			});
		}
		await this.send('Input.dispatchKeyEvent', {
			type: 'keyUp',
			key: spec.key,
			code: spec.code,
			windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
			nativeVirtualKeyCode: spec.windowsVirtualKeyCode
		});
	}

	close() {
		try {
			this.ws.close();
		} catch {}
	}
}

const externalUrl = process.env.FLAVORITHM_SMOKE_URL?.trim();
const baseUrl = externalUrl ? new URL(externalUrl).origin : 'http://127.0.0.1:5191';
const origin = process.env.ORIGIN ? new URL(process.env.ORIGIN).origin : baseUrl;
const server = externalUrl
	? null
	: spawn(process.execPath, ['server.mjs'], {
			env: {
				...process.env,
				HOST: '127.0.0.1',
				PORT: '5191',
				ORIGIN: origin,
				FLAVORITHM_DB_PATH: ':memory:',
				FLAVORITHM_AUTH_MODE: 'local',
				FLAVORITHM_CHATGPT_AUTH_FLOW: 'local',
				RESEND_API_KEY: '',
				BRAVE_SEARCH_API_KEY: ''
			},
			stdio: ['ignore', 'pipe', 'pipe']
		});

let serverOutput = '';
if (server) {
	server.stdout.on('data', (chunk) => (serverOutput += chunk));
	server.stderr.on('data', (chunk) => (serverOutput += chunk));
}

/** @type {string[]} */
const profileDirs = [];
/** @type {import('node:child_process').ChildProcess | null} */
let chrome = null;
/** @type {CdpSession | null} */
let cdp = null;

/**
 * Terminate a detached Chrome process group cleanly.
 * @param {import('node:child_process').ChildProcess | null} proc
 */
async function killChromeProc(proc) {
	if (!proc) return;
	if (proc.pid) {
		try {
			process.kill(-proc.pid, 'SIGTERM');
		} catch {}
	}
	if (proc.exitCode === null) {
		try {
			proc.kill('SIGTERM');
		} catch {}
		await pause(120);
	}
	if (proc.pid) {
		try {
			process.kill(-proc.pid, 'SIGKILL');
		} catch {}
	}
	if (proc.exitCode === null) {
		try {
			proc.kill('SIGKILL');
		} catch {}
	}
}

try {
	for (let i = 0; i < 150; i++) {
		if (server && server.exitCode !== null) {
			throw new Error(`Browser test server stopped: ${serverOutput}`);
		}
		try {
			const response = await fetch(`${baseUrl}/api/auth`);
			if (response.ok) break;
		} catch {}
		if (i === 149) throw new Error(`Browser test server did not start: ${serverOutput}`);
		await pause(100);
	}

	const testPassword = 'DisposableBrowserPass123!';
	/**
	 * @param {string} suffix
	 */
	const registerTestAccount = async (suffix) => {
		const email = `browser-tester-${suffix}@example.test`;
		const res = await fetch(`${baseUrl}/api/auth`, {
			method: 'POST',
			headers: { Origin: origin, 'Content-Type': 'application/json' },
			body: JSON.stringify({
				action: 'register',
				name: `Tester ${suffix.toUpperCase()}`,
				email,
				password: testPassword
			})
		});
		assert.equal(res.status, 201, `Expected registration for ${email} to succeed`);
		const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
		assert.ok(cookie.includes('='), 'Expected session cookie from /api/auth');
		await res.arrayBuffer();
		return { email, cookie };
	};
	const accounts = [await registerTestAccount('a'), await registerTestAccount('b')];
	let resetStep = 0;

	/** @type {string[]} */
	const pageExceptions = [];
	const chromeBin = resolveChromeBinary();
	const headlessFlag = chromeBin.includes('headless') ? '--headless' : '--headless=new';

	/**
	 * Spawn a clean Chrome instance and boot the SvelteKit SPA shell once.
	 * @returns {Promise<{ session: CdpSession, proc: import('node:child_process').ChildProcess }>}
	 */
	const bootBrowserSession = async () => {
		cdp?.close();
		await killChromeProc(chrome);
		const dir = mkdtempSync(join(tmpdir(), 'flavorithm-chrome-'));
		profileDirs.push(dir);
		let chromeStderr = '';
		const proc = spawn(
			chromeBin,
			[
				headlessFlag,
				'--no-sandbox',
				'--disable-gpu',
				'--disable-features=BackForwardCache,PaintHolding,Translate',
				'--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1, EXCLUDE localhost',
				'--no-first-run',
				'--no-default-browser-check',
				'--window-size=1280,900',
				`--user-data-dir=${dir}`,
				'--remote-debugging-port=0',
				'about:blank'
			],
			{
				detached: true,
				env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: 'disabled:' },
				stdio: ['ignore', 'ignore', 'pipe']
			}
		);
		chrome = proc;

		const browserWsUrl = await new Promise((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new Error(`Timed out waiting for Chrome DevTools endpoint: ${chromeStderr}`)),
				10000
			);
			proc.stderr?.on('data', (chunk) => {
				chromeStderr += String(chunk);
				const match = chromeStderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
				if (match) {
					clearTimeout(timer);
					resolve(match[1]);
				}
			});
			proc.once('exit', (code) => {
				clearTimeout(timer);
				reject(new Error(`Chrome exited prematurely (${code}): ${chromeStderr}`));
			});
		});

		const debugHttpOrigin = new URL(browserWsUrl).origin.replace(/^ws:/, 'http:');
		const targetsRes = await fetch(`${debugHttpOrigin}/json/list`);
		const rawTargets = await targetsRes.json();
		assert.ok(Array.isArray(rawTargets));
		/** @type {Array<{ type: string, webSocketDebuggerUrl?: string }>} */
		const targets = rawTargets;
		const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
		assert.ok(pageTarget?.webSocketDebuggerUrl, 'Expected an inspectable page target from Chrome');

		const session = await CdpSession.connect(pageTarget.webSocketDebuggerUrl);
		await session.send('Page.enable');
		await session.send('Page.setLifecycleEventsEnabled', { enabled: true });
		await session.send('Runtime.enable');
		await session.send('Page.addScriptToEvaluateOnNewDocument', {
			source: `(() => {
				window.__stateHydratedCount = 0;
				window.__flavorithmOnlineListenerReady = false;
				const originalWindowAddEventListener = window.addEventListener.bind(window);
				window.addEventListener = (type, listener, options) => {
					const result = originalWindowAddEventListener(type, listener, options);
					if (type === 'online') window.__flavorithmOnlineListenerReady = true;
					return result;
				};
				window.__suppressStateWrites = false;
				window.__capturedAiPayloads = [];
				if ('serviceWorker' in navigator) {
					Object.defineProperty(navigator.serviceWorker, 'register', {
						value: () => new Promise(() => {})
					});
				}
				const origFetch = window.fetch.bind(window);
				window.fetch = async (input, init) => {
					const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
					if (url.includes('/api/connections/chatgpt')) {
						return new Response(
							JSON.stringify({
								configured: true,
								mode: 'local',
								host: { model: 'gpt-5-codex' },
								accounts: []
							}),
							{ status: 200, headers: { 'Content-Type': 'application/json' } }
						);
					}
					if (url.includes('/api/models')) {
						return new Response(JSON.stringify({ providers: [] }), {
							status: 200,
							headers: { 'Content-Type': 'application/json' }
						});
					}
					if (url.includes('/api/ai')) {
						const rawBody = typeof init?.body === 'string' ? init.body : '{}';
						const parsed = JSON.parse(rawBody);
						window.__capturedAiPayloads.push(parsed);
						const responsePayload =
							parsed.action === 'chat'
								? { reply: 'Mock Basil acknowledged.', proposals: [] }
								: { recipes: [] };
						return new Response(JSON.stringify(responsePayload), {
							status: 200,
							headers: { 'Content-Type': 'application/json' }
						});
					}
					const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
					if (window.__suppressStateWrites && method === 'PUT' && url.includes('/api/state')) {
						const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
						return new Response(
							JSON.stringify({ state: parsedBody.state ?? {} }),
							{ status: 200, headers: { 'Content-Type': 'application/json', ETag: '"suppressed"' } }
						);
					}
					const res = await origFetch(input, init);
					if (method === 'GET' && new URL(url, window.location.origin).pathname === '/api/state' && res.status === 200) {
						window.__stateHydratedCount = (window.__stateHydratedCount || 0) + 1;
					}
					return res;
				};
			})();`
		});
		await session.send('Network.enable');
		await session.send('Network.setCacheDisabled', { cacheDisabled: true });
		await session.send('Network.setBypassServiceWorker', { bypass: true });
		session.on('Runtime.exceptionThrown', (p) => {
			const desc =
				`${p.exceptionDetails?.text} ${p.exceptionDetails?.exception?.description ?? ''}`.trim();
			pageExceptions.push(desc);
		});

		try {
			await session.navigate(baseUrl);
			await session.waitFor(
				`window.location.pathname === '/' && Boolean(document.querySelector('nav button'))`,
				'initial SPA shell',
				8000
			);
			await session.waitFor(
				'window.__flavorithmOnlineListenerReady === true',
				'hydrated app connectivity listener',
				8000
			);
			return { session, proc };
		} catch (bootErr) {
			session.close();
			await killChromeProc(proc);
			throw bootErr;
		}
	};

	for (let attempt = 1; attempt <= 4; attempt++) {
		try {
			const booted = await bootBrowserSession();
			cdp = booted.session;
			chrome = booted.proc;
			break;
		} catch (err) {
			if (attempt === 4) throw err;
			await pause(200);
		}
	}
	if (!cdp) throw new Error('Failed to boot Chrome CDP session');

	/**
	 * Alternate between the two disposable accounts so refreshAuth()'s changedIdentity path
	 * resets kitchenSync, filters, and view state cleanly and hydrates the mutated /api/state
	 * without full-page browser reloads.
	 * @param {(state: ReturnType<typeof createInitialState>) => void} mutator
	 */
	const resetKitchenInBrowser = async (mutator) => {
		if (!cdp) throw new Error('Missing CDP session');
		const account = accounts[resetStep++ % accounts.length];

		await cdp.eval(`(() => {
			window.__suppressStateWrites = true;
			document.querySelector('#butler-panel button[aria-label="Close dialog"]')?.click();
			document.querySelector('.flavor-dialog:not([inert]) button[aria-label="Close dialog"]')?.click();
			Array.from(document.querySelectorAll('.shopping-filters button'))
				.find((b) => b.textContent?.includes('Show all'))
				?.click();
			Array.from(document.querySelectorAll('nav button'))
				.find((b) => b.textContent?.includes('Discover'))
				?.click();
		})()`);

		const currentRes = await fetch(`${baseUrl}/api/state`, {
			headers: { Origin: origin, Cookie: account.cookie }
		});
		assert.equal(currentRes.status, 200, 'Expected GET /api/state 200');
		const etag = currentRes.headers.get('etag') ?? '';
		await currentRes.arrayBuffer();
		const nextState = createInitialState();
		mutator(nextState);
		const putRes = await fetch(`${baseUrl}/api/state`, {
			method: 'PUT',
			headers: {
				Origin: origin,
				Cookie: account.cookie,
				'Content-Type': 'application/json',
				'If-Match': etag
			},
			body: JSON.stringify({ state: nextState })
		});
		assert.equal(putRes.status, 200, 'Expected PUT /api/state 200');
		await putRes.arrayBuffer();

		const prevHydrated = await cdp.eval(`(async () => {
			window.localStorage.clear();
			window.sessionStorage.clear();
			const res = await fetch('/api/auth', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					action: 'login',
					email: ${JSON.stringify(account.email)},
					password: ${JSON.stringify(testPassword)}
				})
			});
			if (res.status !== 200) throw new Error('Browser login failed: ' + res.status);
			window.__suppressStateWrites = false;
			const prev = Number(window.__stateHydratedCount) || 0;
			window.dispatchEvent(new Event('online'));
			return prev;
		})()`);

		await cdp.waitFor(
			`Number(window.__stateHydratedCount) > ${prevHydrated} && Boolean(document.querySelector('.top-avatar')?.textContent?.includes('Account settings') && document.querySelector('.butler-launcher'))`,
			'hydrated signed-in app shell'
		);
		await pause(60);
	};

	// =========================================================================
	// 1. Pantry row switch commits quantity, unit, category, expires & promotes sample
	// =========================================================================
	await resetKitchenInBrowser((state) => {
		state.pantry = [
			{
				id: 'p-sample-1',
				name: 'Cherry tomatoes',
				quantity: 2,
				unit: 'cups',
				category: 'Produce',
				expires: '2026-12-05',
				sample: true
			},
			{
				id: 'p-sample-2',
				name: 'Extra-virgin olive oil',
				quantity: 1,
				unit: 'bottle',
				category: 'Oils & condiments',
				expires: '2027-03-01',
				sample: true
			}
		];
	});

	await cdp.eval(`(() => {
		const btn = Array.from(document.querySelectorAll('nav button')).find((b) =>
			b.textContent?.toLowerCase().includes('pantry')
		);
		btn?.click();
	})()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-pantry-edit="p-sample-1"]'))`,
		'Pantry view rows'
	);

	// Click Edit on row 1, modify all 4 editable fields, then immediately click Edit on row 2
	await cdp.eval(`(() => {
		document.querySelector('[data-pantry-edit="p-sample-1"]').click();
	})()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('#pantry-amount-p-sample-1'))`,
		'row 1 edit form'
	);
	await cdp.eval(`(() => {
		const setInput = (sel, val) => {
			const el = document.querySelector(sel);
			el.value = val;
			el.dispatchEvent(new Event('input', { bubbles: true }));
		};
		setInput('#pantry-name-p-sample-1', 'Heirloom cherry tomatoes');
		setInput('#pantry-amount-p-sample-1', '6');
		setInput('#pantry-unit-p-sample-1', 'lb');
		setInput('#pantry-category-p-sample-1', 'Farmstand');
		setInput('#pantry-expiry-p-sample-1', '2026-12-22');
		document.querySelector('[data-pantry-edit="p-sample-2"]').click();
	})()`);

	await cdp.waitFor(
		`Boolean(document.querySelector('#pantry-amount-p-sample-2'))`,
		'row 2 edit form after switching'
	);
	const rowSwitchState = await cdp.eval(`(() => {
		const row1 = document.querySelector('#pantry-item-p-sample-1')?.closest('.pantry-row');
		return {
			row1Text: row1?.textContent ?? '',
			row1HasSampleBadge: Boolean(row1?.querySelector('.sample-badge')),
			activeId: document.activeElement?.id ?? '',
			hasCategoryScroll: Boolean(
				document.querySelector('.filter-tabs-scroll .pantry-categories .filter-count')
			)
		};
	})()`);
	assert.match(rowSwitchState.row1Text, /Heirloom cherry tomatoes/);
	assert.match(rowSwitchState.row1Text, /6 lb/);
	assert.match(rowSwitchState.row1Text, /Farmstand/);
	assert.match(rowSwitchState.row1Text, /2026-12-22/);
	assert.equal(rowSwitchState.row1HasSampleBadge, false, 'Edited sample row must promote sample');
	assert.equal(rowSwitchState.activeId, 'pantry-name-p-sample-2');
	assert.equal(rowSwitchState.hasCategoryScroll, true, 'Expected #173 category count pills');

	// Verify #173 search-clear button and blank-quantity fallback
	await cdp.eval(`(() => {
		const amt = document.querySelector('#pantry-amount-p-sample-2');
		amt.value = '';
		amt.dispatchEvent(new Event('input', { bubbles: true }));
		document.querySelector('.pantry-done-button').click();
		const search = document.querySelector('.pantry-search input[type="search"]');
		search.value = 'Heirloom';
		search.dispatchEvent(new Event('input', { bubbles: true }));
	})()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('.pantry-search .search-clear'))`,
		'search clear button'
	);
	await cdp.eval(`document.querySelector('.pantry-search .search-clear').click()`);
	const afterClearSearch = await cdp.eval(`(() => ({
		query: document.querySelector('.pantry-search input[type="search"]').value,
		row2Text: document.querySelector('#pantry-item-p-sample-2')?.closest('.pantry-row')?.textContent ?? ''
	}))()`);
	assert.equal(afterClearSearch.query, '');
	assert.match(afterClearSearch.row2Text, /1 bottle/);

	// =========================================================================
	// 2. Active pantry edit commits before /api/ai in Basil chat & recipe generation
	// =========================================================================
	await resetKitchenInBrowser((state) => {
		state.pantry = [
			{
				id: 'p-ai-1',
				name: 'Baby spinach',
				quantity: 1,
				unit: 'bag',
				category: 'Produce',
				expires: '2099-01-15',
				sample: true
			}
		];
	});

	// Navigate to Pantry, start editing Baby spinach to quantity 11 WITHOUT clicking Done, then ask Basil
	await cdp.eval(`(() => {
		Array.from(document.querySelectorAll('nav button'))
			.find((b) => b.textContent?.toLowerCase().includes('pantry'))
			?.click();
	})()`);
	await cdp.waitFor(`Boolean(document.querySelector('[data-pantry-edit="p-ai-1"]'))`, 'p-ai-1 row');
	await cdp.eval(`(() => {
		document.querySelector('[data-pantry-edit="p-ai-1"]').click();
	})()`);
	await cdp.waitFor(`Boolean(document.querySelector('#pantry-amount-p-ai-1'))`, 'p-ai-1 input');
	await cdp.eval(`(() => {
		const input = document.querySelector('#pantry-amount-p-ai-1');
		input.value = '11';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		document.querySelector('.butler-launcher').click();
	})()`);
	await cdp.waitFor(`Boolean(document.querySelector('#butler-message'))`, 'Basil chat input');
	await cdp.eval(`(() => {
		window.__capturedAiPayloads = [];
		const textarea = document.querySelector('#butler-message');
		textarea.value = 'What is my spinach stock?';
		textarea.dispatchEvent(new Event('input', { bubbles: true }));
		textarea.closest('form').requestSubmit();
	})()`);
	/** @type {Array<Record<string, any>>} */
	const basilPayloads = await cdp.waitFor(
		`window.__capturedAiPayloads?.length ? window.__capturedAiPayloads : null`,
		'Basil /api/ai chat request'
	);
	assert.equal(basilPayloads.length, 1, 'Expected Basil /api/ai chat request');
	assert.equal(basilPayloads[0].action, 'chat');
	const butlerContext = JSON.parse(basilPayloads[0].context);
	assert.equal(
		butlerContext.pantry.find((/** @type {{ id: string }} */ i) => i.id === 'p-ai-1')?.quantity,
		11,
		'Basil /api/ai context must include committed inline pantry quantity'
	);

	// Close Basil, start editing Baby spinach to quantity 14 WITHOUT clicking Done, then Generate recipes
	await cdp.eval(
		`document.querySelector('#butler-panel button[aria-label="Close dialog"]')?.click()`
	);
	await pause(120);
	await cdp.eval(`(() => {
		document.querySelector('[data-pantry-edit="p-ai-1"]').click();
	})()`);
	await cdp.waitFor(`Boolean(document.querySelector('#pantry-amount-p-ai-1'))`, 'p-ai-1 re-edit');
	await cdp.eval(`(() => {
		const input = document.querySelector('#pantry-amount-p-ai-1');
		input.value = '14';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		Array.from(document.querySelectorAll('nav button'))
			.find((b) => b.textContent?.includes('Discover'))
			?.click();
	})()`);
	await cdp.waitFor(
		`Boolean(Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Generate')))`,
		'Discover Generate button'
	);
	await cdp.eval(`(() => {
		window.__capturedAiPayloads = [];
		const genBtn = Array.from(document.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('Generate')
		);
		genBtn.click();
	})()`);
	await cdp.waitFor(`Boolean(document.querySelector('[role="dialog"] form'))`, 'Generate dialog');
	await cdp.eval(`(() => {
		document.querySelector('[role="dialog"] form').requestSubmit();
	})()`);
	/** @type {Array<Record<string, any>>} */
	const generatePayloads = await cdp.waitFor(
		`window.__capturedAiPayloads?.length ? window.__capturedAiPayloads : null`,
		'Generate /api/ai request'
	);
	assert.equal(generatePayloads.length, 1, 'Expected Generate /api/ai request');
	assert.equal(generatePayloads[0].action, 'generate');
	const generatedSpinach = generatePayloads[0].pantry.find(
		(/** @type {{ name: string }} */ i) => i.name === 'Baby spinach'
	);
	assert.equal(
		generatedSpinach?.quantity,
		14,
		'Generate /api/ai payload must include committed inline pantry quantity'
	);
	assert.equal(
		'id' in (generatedSpinach ?? {}),
		false,
		'Generate /api/ai payload must strip client-internal pantry id (#183)'
	);

	// =========================================================================
	// 3. Shopping fractional quantities (0.125 cup, 0.005 tsp): validity, blur, Done, Escape, cleared fallback
	// =========================================================================
	await resetKitchenInBrowser((state) => {
		state.shopping = [
			{
				id: 's-cream',
				name: 'Heavy cream',
				quantity: 0.125,
				unit: 'cup',
				checked: false,
				sourceKey: 'recipe:sauce'
			},
			{
				id: 's-salt',
				name: 'Fine sea salt',
				quantity: 0.005,
				unit: 'tsp',
				checked: false,
				sourceKey: 'recipe:sauce'
			}
		];
	});

	await cdp.eval(`(() => {
		Array.from(document.querySelectorAll('nav button'))
			.find((b) => b.textContent?.includes('Shopping'))
			?.click();
	})()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-shopping-edit="s-cream"]'))`,
		'Shopping view rows'
	);

	// Check 0.125 cup input validity
	await cdp.eval(`document.querySelector('[data-shopping-edit="s-cream"]').click()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-shopping-quantity="s-cream"]'))`,
		'Heavy cream quantity input'
	);
	const creamValidity = await cdp.eval(`(() => {
		const input = document.querySelector('[data-shopping-quantity="s-cream"]');
		return {
			valid: input.validity.valid,
			type: input.getAttribute('type'),
			inputmode: input.getAttribute('inputmode'),
			ariaLabel: input.getAttribute('aria-label') ?? '',
			value: input.value
		};
	})()`);
	assert.deepEqual(
		{
			valid: creamValidity.valid,
			type: creamValidity.type,
			inputmode: creamValidity.inputmode,
			value: creamValidity.value
		},
		{
			valid: true,
			type: 'text',
			inputmode: 'decimal',
			value: '0.125'
		}
	);
	assert.match(creamValidity.ariaLabel, /^Quantity of Heavy cream\b/);
	await cdp.eval(`document.querySelector('.shopping-row form button[type="submit"]').click()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-shopping-edit="s-cream"]'))`,
		'Heavy cream Done'
	);
	assert.match(
		await cdp.eval(
			`document.querySelector('[data-shopping-edit="s-cream"]').closest('.shopping-row').textContent`
		),
		/0\.13\s+cup/
	);

	// Check 0.005 tsp input validity, blur, Done, Escape, and cleared fallback
	await cdp.eval(`document.querySelector('[data-shopping-edit="s-salt"]').click()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-shopping-quantity="s-salt"]'))`,
		'Fine sea salt quantity input'
	);
	const saltAfterBlur = await cdp.eval(`(() => {
		const input = document.querySelector('[data-shopping-quantity="s-salt"]');
		const validBefore = input.validity.valid;
		input.dispatchEvent(new Event('blur', { bubbles: true }));
		return {
			validBefore,
			validAfter: input.validity.valid,
			type: input.getAttribute('type'),
			inputmode: input.getAttribute('inputmode'),
			ariaLabel: input.getAttribute('aria-label') ?? '',
			value: input.value
		};
	})()`);
	assert.deepEqual(
		{
			validBefore: saltAfterBlur.validBefore,
			validAfter: saltAfterBlur.validAfter,
			type: saltAfterBlur.type,
			inputmode: saltAfterBlur.inputmode,
			value: saltAfterBlur.value
		},
		{
			validBefore: true,
			validAfter: true,
			type: 'text',
			inputmode: 'decimal',
			value: '0.005'
		}
	);
	assert.match(saltAfterBlur.ariaLabel, /^Quantity of Fine sea salt\b/);

	// Submit Done and verify 0.005 tsp stays rendered
	await cdp.eval(`document.querySelector('.shopping-row form button[type="submit"]').click()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-shopping-edit="s-salt"]'))`,
		'Fine sea salt Done'
	);
	assert.match(
		await cdp.eval(
			`document.querySelector('[data-shopping-edit="s-salt"]').closest('.shopping-row').textContent`
		),
		/0\.005\s+tsp/
	);

	// Re-open 0.005 tsp, edit to 4, press Escape -> must revert to 0.005 tsp and restore focus
	await cdp.eval(`document.querySelector('[data-shopping-edit="s-salt"]').click()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-shopping-quantity="s-salt"]'))`,
		'Fine sea salt re-edit for Escape'
	);
	await cdp.eval(`(() => {
		const input = document.querySelector('[data-shopping-quantity="s-salt"]');
		input.focus();
		input.value = '4';
		input.dispatchEvent(new Event('input', { bubbles: true }));
	})()`);
	await cdp.pressKey('Escape');
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-shopping-edit="s-salt"]'))`,
		'Fine sea salt Escape closed editor'
	);
	const afterEscape = await cdp.eval(`(() => ({
		text: document.querySelector('[data-shopping-edit="s-salt"]').closest('.shopping-row').textContent,
		activeEditAttr: document.activeElement?.getAttribute('data-shopping-edit') ?? ''
	}))()`);
	assert.match(afterEscape.text, /0\.005\s+tsp/);
	assert.equal(afterEscape.activeEditAttr, 's-salt');

	// Re-open 0.005 tsp, clear quantity input completely, click Done -> must fall back to 0.005 (not 1)
	await cdp.eval(`document.querySelector('[data-shopping-edit="s-salt"]').click()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-shopping-quantity="s-salt"]'))`,
		'Fine sea salt re-edit for clear fallback'
	);
	await cdp.eval(`(() => {
		const input = document.querySelector('[data-shopping-quantity="s-salt"]');
		input.value = '';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		document.querySelector('.shopping-row form button[type="submit"]').click();
	})()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-shopping-edit="s-salt"]'))`,
		'Fine sea salt Done after clear'
	);
	assert.match(
		await cdp.eval(
			`document.querySelector('[data-shopping-edit="s-salt"]').closest('.shopping-row').textContent`
		),
		/0\.005\s+tsp/
	);

	// =========================================================================
	// 4. Keyboard focus recovery across all 5 unmounting row actions (non-last & last rows)
	// =========================================================================
	const readFocusInfo = async () => {
		if (!cdp) throw new Error('Missing CDP');
		// Wait past Svelte's 120ms out:fadeMotion transition so inert outgoing nodes have unmounted
		await pause(200);
		return await cdp.eval(`(() => {
			const el = document.activeElement;
			return {
				tag: el?.tagName ?? 'NULL',
				isBody: !el || el === document.body || el === document.documentElement,
				inInert: Boolean(el?.closest?.('[inert]')),
				pantryEdit: el?.getAttribute?.('data-pantry-edit') ?? '',
				pantryRestock: el?.getAttribute?.('data-pantry-restock') ?? '',
				pantryReset: el?.hasAttribute?.('data-pantry-reset-filters') ?? false,
				pantryAdd: el?.hasAttribute?.('data-pantry-add') ?? false,
				shoppingEdit: el?.getAttribute?.('data-shopping-edit') ?? '',
				shoppingCheck: el?.getAttribute?.('data-shopping-check') ?? '',
				shoppingComplete: el?.hasAttribute?.('data-shopping-complete-transfer') ?? false,
				shoppingBrowse: el?.hasAttribute?.('data-shopping-browse') ?? false
			};
		})()`);
	};

	// 4a. Pantry Remove (non-last -> next row Edit; last -> Add ingredients header control)
	await resetKitchenInBrowser((state) => {
		state.pantry = [
			{ id: 'pr-1', name: 'Shallots', quantity: 3, unit: 'pieces', category: 'Produce' },
			{ id: 'pr-2', name: 'Capers', quantity: 1, unit: 'jar', category: 'Pantry' }
		];
	});
	await cdp.eval(`(() => {
		Array.from(document.querySelectorAll('nav button'))
			.find((b) => b.textContent?.toLowerCase().includes('pantry'))
			?.click();
	})()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-pantry-remove="pr-1"]'))`,
		'Pantry Remove rows'
	);
	await cdp.eval(`document.querySelector('[data-pantry-remove="pr-1"]').focus()`);
	await cdp.pressKey('Enter');
	const focusAfterPantryRemove1 = await readFocusInfo();
	assert.equal(focusAfterPantryRemove1.isBody, false);
	assert.equal(focusAfterPantryRemove1.inInert, false);
	assert.equal(focusAfterPantryRemove1.pantryEdit, 'pr-2');

	await cdp.eval(`document.querySelector('[data-pantry-remove="pr-2"]').focus()`);
	await cdp.pressKey('Enter');
	const focusAfterPantryRemoveLast = await readFocusInfo();
	assert.equal(focusAfterPantryRemoveLast.isBody, false);
	assert.equal(focusAfterPantryRemoveLast.inInert, false);
	assert.equal(focusAfterPantryRemoveLast.pantryAdd, true);

	// 4b. Pantry Restock (non-last -> next depleted Restock; last -> Add ingredients fallback)
	await resetKitchenInBrowser((state) => {
		state.pantry = [
			{ id: 'dep-1', name: 'Milk', quantity: 0, unit: 'carton', category: 'Dairy & eggs' },
			{ id: 'dep-2', name: 'Eggs', quantity: 0, unit: 'dozen', category: 'Dairy & eggs' }
		];
	});
	await cdp.eval(`(() => {
		Array.from(document.querySelectorAll('nav button'))
			.find((b) => b.textContent?.toLowerCase().includes('pantry'))
			?.click();
	})()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-pantry-restock="dep-1"]'))`,
		'Pantry Restock rows'
	);
	await cdp.eval(`document.querySelector('[data-pantry-restock="dep-1"]').focus()`);
	await cdp.pressKey('Enter');
	const focusAfterRestock1 = await readFocusInfo();
	assert.equal(focusAfterRestock1.isBody, false);
	assert.equal(focusAfterRestock1.inInert, false);
	assert.equal(focusAfterRestock1.pantryRestock, 'dep-2');

	await cdp.eval(`document.querySelector('[data-pantry-restock="dep-2"]').focus()`);
	await cdp.pressKey('Enter');
	const focusAfterRestockLast = await readFocusInfo();
	assert.equal(focusAfterRestockLast.isBody, false);
	assert.equal(focusAfterRestockLast.inInert, false);
	assert.equal(focusAfterRestockLast.pantryAdd, true);

	// 4c. Filtered pantry Done (non-last -> next surviving row Edit; last -> Reset filters fallback)
	await resetKitchenInBrowser((state) => {
		state.pantry = [
			{ id: 'fp-1', name: 'Kale', quantity: 1, unit: 'bunch', category: 'Produce' },
			{ id: 'fp-2', name: 'Lemons', quantity: 4, unit: 'pieces', category: 'Produce' },
			{ id: 'fp-3', name: 'Rice', quantity: 2, unit: 'lb', category: 'Grains' }
		];
	});
	await cdp.eval(`(() => {
		Array.from(document.querySelectorAll('nav button'))
			.find((b) => b.textContent?.toLowerCase().includes('pantry'))
			?.click();
	})()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('.pantry-categories button'))`,
		'Pantry category pills'
	);
	await cdp.eval(`(() => {
		document.querySelector('.pantry-categories button[data-category="produce"]')?.click();
	})()`);
	await pause(80);

	// Edit fp-1 category from Produce -> Spices so clicking Done unmounts fp-1 from Produce filter
	await cdp.eval(`document.querySelector('[data-pantry-edit="fp-1"]').click()`);
	await cdp.waitFor(`Boolean(document.querySelector('#pantry-category-fp-1'))`, 'fp-1 edit');
	await cdp.eval(`(() => {
		const cat = document.querySelector('#pantry-category-fp-1');
		cat.value = 'Spices';
		cat.dispatchEvent(new Event('input', { bubbles: true }));
		document.querySelector('.pantry-done-button').focus();
	})()`);
	await cdp.pressKey('Enter');
	const focusAfterFilteredDone1 = await readFocusInfo();
	assert.equal(focusAfterFilteredDone1.isBody, false);
	assert.equal(focusAfterFilteredDone1.inInert, false);
	assert.equal(focusAfterFilteredDone1.pantryEdit, 'fp-2');

	// Edit fp-2 category from Produce -> Spices (last Produce row) -> focus moves to Reset filters!
	await cdp.eval(`document.querySelector('[data-pantry-edit="fp-2"]').click()`);
	await cdp.waitFor(`Boolean(document.querySelector('#pantry-category-fp-2'))`, 'fp-2 edit');
	await cdp.eval(`(() => {
		const cat = document.querySelector('#pantry-category-fp-2');
		cat.value = 'Spices';
		cat.dispatchEvent(new Event('input', { bubbles: true }));
		document.querySelector('.pantry-done-button').focus();
	})()`);
	await cdp.pressKey('Enter');
	const focusAfterFilteredDoneLast = await readFocusInfo();
	assert.equal(focusAfterFilteredDoneLast.isBody, false);
	assert.equal(focusAfterFilteredDoneLast.inInert, false);
	assert.equal(focusAfterFilteredDoneLast.pantryReset, true);

	// 4d. Shopping Remove (non-last -> next row Edit; last -> Browse recipes empty-state button)
	await resetKitchenInBrowser((state) => {
		state.shopping = [
			{ id: 'sr-1', name: 'Avocados', quantity: 2, unit: 'pieces', checked: false },
			{ id: 'sr-2', name: 'Cilantro', quantity: 1, unit: 'bunch', checked: false }
		];
	});
	await cdp.eval(`(() => {
		Array.from(document.querySelectorAll('nav button'))
			.find((b) => b.textContent?.includes('Shopping'))
			?.click();
	})()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-shopping-remove="sr-1"]'))`,
		'Shopping Remove rows'
	);
	await cdp.eval(`document.querySelector('[data-shopping-remove="sr-1"]').focus()`);
	await cdp.pressKey('Enter');
	const focusAfterShopRemove1 = await readFocusInfo();
	assert.equal(focusAfterShopRemove1.isBody, false);
	assert.equal(focusAfterShopRemove1.inInert, false);
	assert.equal(focusAfterShopRemove1.shoppingEdit, 'sr-2');

	await cdp.eval(`document.querySelector('[data-shopping-remove="sr-2"]').focus()`);
	await cdp.pressKey('Enter');
	const focusAfterShopRemoveLast = await readFocusInfo();
	assert.equal(focusAfterShopRemoveLast.isBody, false);
	assert.equal(focusAfterShopRemoveLast.inInert, false);
	assert.equal(focusAfterShopRemoveLast.shoppingBrowse, true);

	// 4e. Shopping Hide purchased checkboxes (non-last -> next checkbox; last -> Put purchased items in my pantry)
	await resetKitchenInBrowser((state) => {
		state.shopping = [
			{ id: 'sc-1', name: 'Sourdough', quantity: 1, unit: 'loaf', checked: false },
			{ id: 'sc-2', name: 'Butter', quantity: 1, unit: 'block', checked: false }
		];
	});
	await cdp.eval(`(() => {
		Array.from(document.querySelectorAll('nav button'))
			.find((b) => b.textContent?.includes('Shopping'))
			?.click();
	})()`);
	await cdp.waitFor(
		`Boolean(document.querySelector('[data-shopping-check="sc-1"]'))`,
		'Shopping checkbox rows'
	);
	await cdp.eval(`(() => {
		Array.from(document.querySelectorAll('.shopping-filters button'))
			.find((b) => b.textContent?.includes('Hide purchased'))
			?.click();
	})()`);
	await pause(80);

	await cdp.eval(`document.querySelector('[data-shopping-check="sc-1"]').focus()`);
	await cdp.pressKey(' ');
	const focusAfterCheck1 = await readFocusInfo();
	assert.equal(focusAfterCheck1.isBody, false);
	assert.equal(focusAfterCheck1.inInert, false);
	assert.equal(focusAfterCheck1.shoppingCheck, 'sc-2');

	await cdp.eval(`document.querySelector('[data-shopping-check="sc-2"]').focus()`);
	await cdp.pressKey(' ');
	const focusAfterCheckLast = await readFocusInfo();
	assert.equal(focusAfterCheckLast.isBody, false);
	assert.equal(focusAfterCheckLast.inInert, false);
	assert.equal(focusAfterCheckLast.shoppingComplete, true);

	assert.deepEqual(
		pageExceptions,
		[],
		'Expected zero uncaught runtime exceptions during browser test'
	);

	console.log(
		'Browser CDP test passed: pantry/shopping views, AI auto-save, precision, and focus recovery verified.'
	);
} finally {
	cdp?.close();
	await killChromeProc(chrome);
	if (server && server.exitCode === null) {
		server.kill('SIGTERM');
		await pause(150);
		if (server.exitCode === null) server.kill('SIGKILL');
	}
	for (const dir of profileDirs) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {}
	}
}

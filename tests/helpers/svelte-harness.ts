import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import ts from 'typescript';
import type { VoiceState } from '../../src/lib/voice-capture.ts';

export type MockVoiceCallbacks = {
	onState?: (state: VoiceState) => void;
	onTranscript?: (text: string) => void;
	onError?: (message: string) => void;
};

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LIB_ROOT = path.join(REPO_ROOT, 'src', 'lib');
const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
};

const noopComponent = () => {};
const iconProxy = new Proxy(
	{ __esModule: true },
	{
		get(target, prop) {
			if (prop in target) return target[prop as keyof typeof target];
			if (typeof prop === 'symbol') return undefined;
			return noopComponent;
		}
	}
);

export function cssEscape(value: string): string {
	if (typeof globalThis.CSS?.escape === 'function') {
		return globalThis.CSS.escape(value);
	}
	const str = String(value);
	const length = str.length;
	let result = '';
	for (let index = 0; index < length; index += 1) {
		const codeUnit = str.charCodeAt(index);
		if (codeUnit === 0x0000) {
			result += '\uFFFD';
			continue;
		}
		if (
			(codeUnit >= 0x0001 && codeUnit <= 0x001f) ||
			codeUnit === 0x007f ||
			(index === 0 && codeUnit >= 0x0030 && codeUnit <= 0x0039) ||
			(index === 1 && codeUnit >= 0x0030 && codeUnit <= 0x0039 && str.charCodeAt(0) === 0x002d)
		) {
			result += `\\${codeUnit.toString(16)} `;
			continue;
		}
		if (index === 0 && length === 1 && codeUnit === 0x002d) {
			result += `\\${str.charAt(index)}`;
			continue;
		}
		if (
			codeUnit >= 0x0080 ||
			codeUnit === 0x002d ||
			codeUnit === 0x005f ||
			(codeUnit >= 0x0030 && codeUnit <= 0x0039) ||
			(codeUnit >= 0x0041 && codeUnit <= 0x005a) ||
			(codeUnit >= 0x0061 && codeUnit <= 0x007a)
		) {
			result += str.charAt(index);
			continue;
		}
		result += `\\${str.charAt(index)}`;
	}
	return result;
}

export class MockVoiceCapture {
	static instances: MockVoiceCapture[] = [];

	readonly callbacks: MockVoiceCallbacks;
	readonly calls: Array<'start' | 'stop' | 'cancel' | 'discard' | 'retry'> = [];
	state: VoiceState = 'idle';
	retainedAudio = false;
	startedCount = 0;
	stoppedCount = 0;
	cancelledCount = 0;
	discardedCount = 0;
	retriedCount = 0;

	constructor(callbacks: MockVoiceCallbacks = {}) {
		this.callbacks = callbacks;
		MockVoiceCapture.instances.push(this);
	}

	get hasRetainedAudio(): boolean {
		return this.retainedAudio;
	}

	async start(): Promise<void> {
		this.calls.push('start');
		this.startedCount += 1;
		this.state = 'recording';
		this.callbacks.onState?.(this.state);
	}

	stop(): void {
		this.calls.push('stop');
		this.stoppedCount += 1;
		if (this.state === 'recording') {
			this.state = 'transcribing';
			this.callbacks.onState?.(this.state);
		}
	}

	cancel(): void {
		this.calls.push('cancel');
		this.cancelledCount += 1;
		this.retainedAudio = false;
		this.state = 'idle';
		this.callbacks.onState?.(this.state);
	}

	discard(): void {
		this.calls.push('discard');
		this.discardedCount += 1;
		this.retainedAudio = false;
		this.state = 'idle';
		this.callbacks.onState?.(this.state);
	}

	async retry(): Promise<void> {
		this.calls.push('retry');
		this.retriedCount += 1;
		if (!this.retainedAudio) {
			this.callbacks.onError?.('No recording is available to retry. Record again.');
			return;
		}
		this.state = 'transcribing';
		this.callbacks.onState?.(this.state);
	}
}

export type MemoryStorage = Storage & Map<string, string>;

export function makeMemoryStorage(): MemoryStorage {
	const store = new Map<string, string>();
	return new Proxy(store, {
		get(target, prop) {
			if (prop === 'getItem') return (key: string) => target.get(String(key)) ?? null;
			if (prop === 'setItem')
				return (key: string, value: string) => {
					target.set(String(key), String(value));
				};
			if (prop === 'removeItem')
				return (key: string) => {
					target.delete(String(key));
				};
			if (prop === 'clear')
				return () => {
					target.clear();
				};
			if (prop === 'key')
				return (index: number) => {
					const keys = [...target.keys()];
					return keys[index] ?? null;
				};
			if (prop === 'length') return target.size;
			if (typeof prop === 'string') return target.get(prop);
			return undefined;
		},
		ownKeys(target) {
			return [...target.keys()];
		},
		getOwnPropertyDescriptor(target, prop) {
			if (typeof prop === 'string' && target.has(prop)) {
				return { enumerable: true, configurable: true, value: target.get(prop) };
			}
			return undefined;
		}
	}) as unknown as MemoryStorage;
}

export type MatchMediaController = {
	matchMedia: (query: string) => {
		readonly media: string;
		readonly matches: boolean;
		addEventListener: (
			event: string,
			listener: (ev: { media: string; matches: boolean }) => void
		) => void;
		removeEventListener: (
			event: string,
			listener: (ev: { media: string; matches: boolean }) => void
		) => void;
	};
	queries: string[];
	listenerCount: (query?: string) => number;
	setMatches: (next: boolean | Record<string, boolean>) => void;
};

export function createMatchMediaController(
	initial: boolean | Record<string, boolean> = false
): MatchMediaController {
	let defaultMatches = typeof initial === 'boolean' ? initial : false;
	const perQuery = new Map<string, boolean>(
		typeof initial === 'object' && initial !== null ? Object.entries(initial) : []
	);
	const listenersByQuery = new Map<
		string,
		Set<(ev: { media: string; matches: boolean }) => void>
	>();
	const queries: string[] = [];

	const matchesFor = (query: string): boolean =>
		perQuery.has(query) ? Boolean(perQuery.get(query)) : defaultMatches;

	return {
		queries,
		listenerCount(query?: string) {
			if (query !== undefined) return listenersByQuery.get(query)?.size ?? 0;
			let total = 0;
			for (const set of listenersByQuery.values()) total += set.size;
			return total;
		},
		setMatches(next) {
			if (typeof next === 'boolean') {
				defaultMatches = next;
				for (const key of perQuery.keys()) perQuery.set(key, next);
			} else {
				for (const [key, val] of Object.entries(next)) {
					perQuery.set(key, val);
				}
			}
			for (const [query, set] of listenersByQuery.entries()) {
				const current = matchesFor(query);
				for (const listener of [...set]) {
					listener({ media: query, matches: current });
				}
			}
		},
		matchMedia(query: string) {
			queries.push(query);
			let set = listenersByQuery.get(query);
			if (!set) {
				set = new Set();
				listenersByQuery.set(query, set);
			}
			return {
				get media() {
					return query;
				},
				get matches() {
					return matchesFor(query);
				},
				addEventListener(event, listener) {
					if (event === 'change') set!.add(listener);
				},
				removeEventListener(event, listener) {
					if (event === 'change') set!.delete(listener);
				}
			};
		}
	};
}

export type RecordedDownload = {
	filename: string;
	content: string;
	type: string;
};

type CompileMode = 'server' | 'client';

const transpiledCache = new Map<string, string>();

function probeFilePath(candidateBase: string): string | null {
	const suffixes = ['', '.ts', '.js', '.mjs', '.svelte', '/index.ts', '/index.js'];
	for (const suffix of suffixes) {
		const full = candidateBase + suffix;
		if (existsSync(full) && statSync(full).isFile()) {
			return full;
		}
	}
	return null;
}

export function resolveRepoModulePath(specifier: string, fromDir = REPO_ROOT): string | null {
	if (specifier.startsWith('#lib/')) {
		const resolved = probeFilePath(path.resolve(LIB_ROOT, specifier.slice('#lib/'.length)));
		if (!resolved) {
			throw new Error(`Unable to resolve #lib import "${specifier}" under ${LIB_ROOT}`);
		}
		return resolved;
	}
	if (specifier.startsWith('src/')) {
		const resolved = probeFilePath(path.resolve(REPO_ROOT, specifier));
		if (!resolved) {
			throw new Error(`Unable to resolve repo path "${specifier}"`);
		}
		return resolved;
	}
	if (path.isAbsolute(specifier)) {
		return probeFilePath(specifier);
	}
	if (specifier.startsWith('./') || specifier.startsWith('../')) {
		const resolved = probeFilePath(path.resolve(fromDir, specifier));
		if (!resolved) {
			throw new Error(`Unable to resolve relative import "${specifier}" from ${fromDir}`);
		}
		return resolved;
	}
	return null;
}

function getTranspiledModuleCode(absPath: string, mode: CompileMode): string {
	const cacheKey = `${mode}:${absPath}`;
	const cached = transpiledCache.get(cacheKey);
	if (cached !== undefined) return cached;

	const raw = readFileSync(absPath, 'utf8');
	const relFilename = path.relative(REPO_ROOT, absPath);
	let jsCode: string;
	if (absPath.endsWith('.svelte')) {
		const compiled = compile(raw, { filename: relFilename, generate: mode });
		assert.equal(
			compiled.warnings.length,
			0,
			`Expected 0 Svelte compiler warnings in ${relFilename}, got: ${JSON.stringify(compiled.warnings)}`
		);
		jsCode = compiled.js.code;
	} else {
		jsCode = raw;
	}

	const output = ts.transpileModule(jsCode, {
		fileName: absPath.endsWith('.svelte') ? `${absPath}.ts` : absPath,
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			esModuleInterop: true
		}
	}).outputText;

	transpiledCache.set(cacheKey, output);
	return output;
}

export type HarnessOptions = {
	mode?: CompileMode;
	matchMedia?: boolean | Record<string, boolean> | null;
	onLine?: boolean;
	fetch?: typeof fetch;
	storage?: MemoryStorage;
	sessionStorage?: MemoryStorage;
	extraGlobals?: Record<string, unknown>;
	moduleOverrides?: Record<string, Record<string, unknown>>;
	useRealVoiceCapture?: boolean;
};

export type HarnessSandbox = {
	context: Record<string, unknown>;
	requireModule: (specifier: string, fromDir?: string) => any;
	storage: MemoryStorage;
	sessionStorage: MemoryStorage;
	media: MatchMediaController | null;
	assignedUrls: string[];
	reloadedCount: () => number;
	downloads: RecordedDownload[];
	clipboardWrites: string[];
	navigatorState: { onLine: boolean; clipboard: { writeText: (text: string) => Promise<void> } };
	setFetch: (next: typeof fetch) => void;
};

export function createHarnessSandbox(options: HarnessOptions = {}): HarnessSandbox {
	const mode: CompileMode = options.mode ?? 'server';
	const storage = options.storage ?? makeMemoryStorage();
	const sessionStorage = options.sessionStorage ?? makeMemoryStorage();
	const media =
		options.matchMedia === null ? null : createMatchMediaController(options.matchMedia ?? false);
	const assignedUrls: string[] = [];
	let reloads = 0;
	const downloads: RecordedDownload[] = [];
	const clipboardWrites: string[] = [];
	const blobPayloads = new Map<string, { content: string; type: string }>();

	class HarnessBlob extends Blob {
		readonly __syncText: string;

		constructor(parts?: BlobPart[], opts?: BlobPropertyBag) {
			super(parts, opts);
			this.__syncText = (parts ?? [])
				.map((part) => (typeof part === 'string' ? part : ''))
				.join('');
		}
	}

	const customUrl = Object.assign(
		function URLConstructor(input: string | URL, base?: string | URL) {
			return new URL(input, base);
		},
		{
			canParse: URL.canParse?.bind(URL),
			parse: URL.parse?.bind(URL),
			createObjectURL(blob: Blob) {
				const token = `blob:harness-${blobPayloads.size + 1}`;
				const syncText =
					blob && typeof (blob as HarnessBlob).__syncText === 'string'
						? (blob as HarnessBlob).__syncText
						: '';
				blobPayloads.set(token, { content: syncText, type: blob?.type ?? '' });
				if (!syncText && blob && typeof blob.text === 'function') {
					void blob.text().then((text) => {
						const record = blobPayloads.get(token);
						if (record) record.content = text;
					});
				}
				return token;
			},
			revokeObjectURL(token: string) {
				blobPayloads.delete(token);
			}
		}
	);
	Object.setPrototypeOf(customUrl, URL);
	customUrl.prototype = URL.prototype;

	const navigatorState = {
		onLine: options.onLine ?? true,
		clipboard: {
			async writeText(text: string) {
				clipboardWrites.push(String(text));
			}
		}
	};

	let fetchImpl: typeof fetch =
		options.fetch ??
		(async () =>
			new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			}));

	const windowListeners = new Map<string, Set<EventListener>>();
	const documentStub: Record<string, unknown> = {
		activeElement: null,
		body: { nodeName: 'BODY', contains: () => false },
		documentElement: {
			dataset: {},
			style: {},
			classList: {
				add: () => {},
				remove: () => {},
				toggle: () => {},
				contains: () => false
			}
		},
		getElementById: () => null,
		querySelector: () => null,
		querySelectorAll: () => [],
		contains: () => false,
		createElement: (tag: string) => {
			const el = {
				tagName: String(tag).toUpperCase(),
				href: '',
				download: '',
				style: {},
				setAttribute: () => {},
				removeAttribute: () => {},
				focus: () => {},
				click: () => {
					if (String(tag).toLowerCase() === 'a') {
						const payload = blobPayloads.get(el.href);
						downloads.push({
							filename: el.download,
							content: payload?.content ?? '',
							type: payload?.type ?? ''
						});
					}
				}
			};
			return el;
		}
	};

	const windowStub: Record<string, unknown> = {
		location: {
			href: 'http://localhost/',
			origin: 'http://localhost',
			pathname: '/',
			search: '',
			assign: (url: string) => {
				assignedUrls.push(url);
			},
			reload: () => {
				reloads += 1;
			}
		},
		scrollTo: () => {},
		getComputedStyle: () => ({
			scrollPaddingInlineStart: '0px',
			paddingInlineStart: '0px'
		}),
		addEventListener: (type: string, listener: EventListener) => {
			let set = windowListeners.get(type);
			if (!set) {
				set = new Set();
				windowListeners.set(type, set);
			}
			set.add(listener);
		},
		removeEventListener: (type: string, listener: EventListener) => {
			windowListeners.get(type)?.delete(listener);
		},
		...(media ? { matchMedia: media.matchMedia } : {})
	};

	const normalizedOverrides = new Map<string, Record<string, unknown>>();
	const rawOverrides = options.moduleOverrides ?? {};
	for (const [key, value] of Object.entries(rawOverrides)) {
		normalizedOverrides.set(key, value);
		const maybePath =
			key.startsWith('#lib/') ||
			key.startsWith('src/') ||
			key.startsWith('./') ||
			key.startsWith('../')
				? resolveRepoModulePath(key, REPO_ROOT)
				: null;
		if (maybePath) normalizedOverrides.set(maybePath, value);
	}

	const moduleCache = new Map<string, { exports: any }>();
	const voiceCaptureAbsPath = path.join(LIB_ROOT, 'voice-capture.ts');

	const context: Record<string, unknown> = {
		Object,
		Array,
		String,
		Number,
		Boolean,
		Symbol,
		BigInt,
		Math,
		Date,
		RegExp,
		JSON,
		Intl,
		Map,
		Set,
		WeakMap,
		WeakSet,
		Promise,
		Proxy,
		Reflect,
		FinalizationRegistry,
		WeakRef,
		Error,
		TypeError,
		RangeError,
		SyntaxError,
		ReferenceError,
		URIError,
		EvalError,
		AggregateError,
		DOMException,
		structuredClone,
		AbortController,
		AbortSignal,
		Blob: HarnessBlob,
		File,
		FormData,
		Headers,
		Request,
		Response,
		URL: customUrl,
		URLSearchParams,
		Event,
		CustomEvent,
		EventTarget,
		TextEncoder,
		TextDecoder,
		atob,
		btoa,
		crypto,
		performance,
		CSS: { escape: cssEscape },
		encodeURI,
		decodeURI,
		encodeURIComponent,
		decodeURIComponent,
		parseInt,
		parseFloat,
		isNaN,
		isFinite,
		console,
		queueMicrotask,
		setTimeout: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
			const timer = setTimeout(fn, ms, ...args);
			timer.unref?.();
			return timer;
		},
		clearTimeout,
		setInterval: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
			const timer = setInterval(fn, ms, ...args);
			timer.unref?.();
			return timer;
		},
		clearInterval,
		requestAnimationFrame: (cb: (ts: number) => void) => {
			const timer = setTimeout(() => cb(performance.now()), 0);
			timer.unref?.();
			return timer as unknown as number;
		},
		cancelAnimationFrame: (id: number) => {
			clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
		},
		localStorage: storage,
		sessionStorage,
		navigator: navigatorState,
		document: documentStub,
		window: windowStub,
		fetch: (...args: Parameters<typeof fetch>) => fetchImpl(...args),
		...options.extraGlobals
	};
	context.globalThis = context;
	if (context.window && typeof context.window === 'object') {
		const winObj = context.window as Record<string, unknown>;
		if (!('localStorage' in winObj)) winObj.localStorage = context.localStorage;
		if (!('sessionStorage' in winObj)) winObj.sessionStorage = context.sessionStorage;
		if (!('document' in winObj)) winObj.document = context.document;
		if (!('navigator' in winObj)) winObj.navigator = context.navigator;
		if (!('CSS' in winObj)) winObj.CSS = context.CSS;
	}

	function evaluateLocalModule(absPath: string): any {
		const existing = moduleCache.get(absPath);
		if (existing) return existing.exports;

		const record: { exports: any } = { exports: {} };
		moduleCache.set(absPath, record);

		const code = getTranspiledModuleCode(absPath, mode);
		const moduleDir = path.dirname(absPath);
		const localRequire = (specifier: string) => requireModule(specifier, moduleDir);
		const factory = runInNewContext(
			`(function (exports, require, module, __filename, __dirname) {\n${code}\n})`,
			context,
			{ filename: absPath }
		) as (
			exportsObj: any,
			req: (id: string) => any,
			modObj: { exports: any },
			filename: string,
			dirname: string
		) => void;

		factory(record.exports, localRequire, record, absPath, moduleDir);

		if (absPath === voiceCaptureAbsPath && !options.useRealVoiceCapture) {
			record.exports = {
				...record.exports,
				VoiceCapture: MockVoiceCapture
			};
		}
		const override = normalizedOverrides.get(absPath);
		if (override) {
			const nextExports: Record<string, unknown> = {
				...record.exports,
				...override
			};
			if (record.exports && record.exports.__esModule && !('__esModule' in nextExports)) {
				Object.defineProperty(nextExports, '__esModule', { value: true });
			}
			record.exports = nextExports;
		}
		return record.exports;
	}

	function requireModule(specifier: string, fromDir = REPO_ROOT): any {
		const directOverride = normalizedOverrides.get(specifier);
		if (specifier === '@lucide/svelte') {
			return directOverride ? { ...iconProxy, ...directOverride } : iconProxy;
		}
		if (
			specifier === 'svelte/internal/disclose-version' ||
			specifier === 'svelte/internal/init-operations'
		) {
			return {};
		}
		const repoPath = resolveRepoModulePath(specifier, fromDir);
		if (repoPath) {
			return evaluateLocalModule(repoPath);
		}
		const external = nodeRequire(specifier);
		return directOverride ? { ...external, ...directOverride } : external;
	}

	context.require = (specifier: string) => requireModule(specifier, REPO_ROOT);

	return {
		context,
		requireModule,
		storage,
		sessionStorage,
		media,
		assignedUrls,
		reloadedCount: () => reloads,
		downloads,
		clipboardWrites,
		navigatorState,
		setFetch(next: typeof fetch) {
			fetchImpl = next;
		}
	};
}

export function loadServerComponent(
	specifier: string,
	options: Omit<HarnessOptions, 'mode'> = {}
): { component: any; exports: Record<string, any>; sandbox: HarnessSandbox } {
	const sandbox = createHarnessSandbox({ ...options, mode: 'server' });
	const mod = sandbox.requireModule(specifier, REPO_ROOT);
	return {
		component: mod.default ?? mod,
		exports: mod,
		sandbox
	};
}

export function compileInlineServerComponent(
	svelteSource: string,
	filename: string,
	options: Omit<HarnessOptions, 'mode'> & { baseDir?: string } = {}
): { component: any; exports: Record<string, any>; sandbox: HarnessSandbox } {
	const sandbox = createHarnessSandbox({ ...options, mode: 'server' });
	const compiled = compile(svelteSource, { filename, generate: 'server' });
	assert.equal(
		compiled.warnings.length,
		0,
		`Expected 0 Svelte compiler warnings in ${filename}, got: ${JSON.stringify(compiled.warnings)}`
	);
	const cjs = ts.transpileModule(compiled.js.code, {
		fileName: `${filename}.ts`,
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			esModuleInterop: true
		}
	}).outputText;
	const baseDir = options.baseDir ?? REPO_ROOT;
	const record: { exports: Record<string, any> } = { exports: {} };
	const factory = runInNewContext(
		`(function (exports, require, module) {\n${cjs}\n})`,
		sandbox.context,
		{ filename }
	) as (exportsObj: any, req: (id: string) => any, modObj: { exports: any }) => void;
	factory(record.exports, (id) => sandbox.requireModule(id, baseDir), record);
	return {
		component: record.exports.default,
		exports: record.exports,
		sandbox
	};
}

export function renderComponent(
	specifier: string,
	props: Record<string, unknown> = {},
	options: Omit<HarnessOptions, 'mode'> = {}
): {
	html: string;
	head: string;
	doc: HtmlElement;
	tags: ParsedTag[];
	sandbox: HarnessSandbox;
} {
	const { component, sandbox } = loadServerComponent(specifier, options);
	const rendered = render(component, { props });
	const html = rendered.body;
	return {
		html,
		head: rendered.head,
		doc: parseHtml(html),
		tags: parseOpeningTags(html),
		sandbox
	};
}

export function mountReactiveScript<TApi>(
	svelteScriptSource: string,
	options: Omit<HarnessOptions, 'mode'> & { filename?: string; baseDir?: string } = {}
): {
	api: TApi;
	sandbox: HarnessSandbox;
	dispose: () => void;
} {
	const filename = options.filename ?? 'reactive-harness.svelte';
	const fullSource = svelteScriptSource.trim().startsWith('<script')
		? svelteScriptSource
		: `<script lang="ts">\n${svelteScriptSource}\n</script>`;
	const sandbox = createHarnessSandbox({ ...options, mode: 'client' });
	const compiled = compile(fullSource, { filename, generate: 'client' });
	assert.equal(
		compiled.warnings.length,
		0,
		`Expected 0 Svelte compiler warnings in ${filename}, got: ${JSON.stringify(compiled.warnings)}`
	);
	const cjs = ts.transpileModule(compiled.js.code, {
		fileName: `${filename}.ts`,
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			esModuleInterop: true
		}
	}).outputText;

	let capturedApi!: TApi;
	sandbox.context.__exposeHarness = (api: TApi) => {
		capturedApi = api;
	};
	const baseDir = options.baseDir ?? REPO_ROOT;
	const record: { exports: Record<string, any> } = { exports: {} };
	const factory = runInNewContext(
		`(function (exports, require, module) {\n${cjs}\n})`,
		sandbox.context,
		{ filename }
	) as (exportsObj: any, req: (id: string) => any, modObj: { exports: any }) => void;
	factory(record.exports, (id) => sandbox.requireModule(id, baseDir), record);

	const dispose = svelteClient.effect_root(() => {
		record.exports.default(null, {});
	});

	return {
		api: capturedApi,
		sandbox,
		dispose
	};
}

// ---------------------------------------------------------------------------
// HTML Tree Parser & ARIA / Accessibility Inspection Helpers
// ---------------------------------------------------------------------------

export type HtmlElement = {
	tag: string;
	attrs: Map<string, string>;
	children: Array<HtmlElement | string>;
	parent: HtmlElement | null;
};

export type ParsedTag = {
	tag: string;
	attrs: Record<string, string>;
};

const VOID_TAGS = new Set([
	'area',
	'base',
	'br',
	'col',
	'embed',
	'hr',
	'img',
	'input',
	'link',
	'meta',
	'param',
	'source',
	'track',
	'wbr'
]);

const HTML_ENTITIES: Record<string, string> = {
	'&quot;': '"',
	'&#39;': "'",
	'&#x27;': "'",
	'&lt;': '<',
	'&gt;': '>',
	'&amp;': '&'
};

export function decodeEntities(text: string): string {
	return text.replace(/&(?:quot|#39|#x27|lt|gt|amp);/gi, (entity) => {
		return HTML_ENTITIES[entity.toLowerCase()] ?? entity;
	});
}

function isAsciiWhitespace(ch: string | undefined): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isAsciiAlpha(ch: string | undefined): boolean {
	if (!ch) return false;
	return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isTagNameChar(ch: string | undefined): boolean {
	if (!ch) return false;
	return isAsciiAlpha(ch) || (ch >= '0' && ch <= '9') || ch === '-' || ch === '_' || ch === ':';
}

export function parseHtml(html: string): HtmlElement {
	const root: HtmlElement = { tag: '#document', attrs: new Map(), children: [], parent: null };
	const stack: HtmlElement[] = [root];
	let pos = 0;

	while (pos < html.length) {
		const lt = html.indexOf('<', pos);
		if (lt === -1) {
			const tail = decodeEntities(html.slice(pos));
			if (tail) stack[stack.length - 1]!.children.push(tail);
			break;
		}

		if (lt > pos) {
			const text = decodeEntities(html.slice(pos, lt));
			if (text) stack[stack.length - 1]!.children.push(text);
		}

		if (html.startsWith('<!--', lt)) {
			const commentEnd = html.indexOf('-->', lt + 4);
			pos = commentEnd === -1 ? html.length : commentEnd + 3;
			continue;
		}

		if (html[lt + 1] === '/') {
			const gt = html.indexOf('>', lt + 2);
			if (gt === -1) break;
			const closeTag = html
				.slice(lt + 2, gt)
				.trim()
				.toLowerCase();
			for (let idx = stack.length - 1; idx > 0; idx -= 1) {
				if (stack[idx]!.tag === closeTag) {
					stack.length = idx;
					break;
				}
			}
			pos = gt + 1;
			continue;
		}

		const firstTagChar = html[lt + 1];
		if (!isAsciiAlpha(firstTagChar)) {
			stack[stack.length - 1]!.children.push('<');
			pos = lt + 1;
			continue;
		}

		let cursor = lt + 2;
		while (cursor < html.length && isTagNameChar(html[cursor])) {
			cursor += 1;
		}
		const tag = html.slice(lt + 1, cursor).toLowerCase();
		const attrs = new Map<string, string>();
		let selfClosing = VOID_TAGS.has(tag);

		while (cursor < html.length) {
			while (cursor < html.length && isAsciiWhitespace(html[cursor])) {
				cursor += 1;
			}
			if (cursor >= html.length) break;

			const ch = html[cursor]!;
			if (ch === '>') {
				cursor += 1;
				break;
			}
			if (ch === '/' && html[cursor + 1] === '>') {
				selfClosing = true;
				cursor += 2;
				break;
			}
			if (ch === '/') {
				cursor += 1;
				continue;
			}

			const nameStart = cursor;
			while (cursor < html.length) {
				const c = html[cursor]!;
				if (isAsciiWhitespace(c) || c === '=' || c === '>' || c === '/') break;
				cursor += 1;
			}
			const attrName = html.slice(nameStart, cursor).toLowerCase();
			while (cursor < html.length && isAsciiWhitespace(html[cursor])) {
				cursor += 1;
			}

			let attrValue = '';
			if (html[cursor] === '=') {
				cursor += 1;
				while (cursor < html.length && isAsciiWhitespace(html[cursor])) {
					cursor += 1;
				}
				const quote = html[cursor];
				if (quote === '"' || quote === "'") {
					cursor += 1;
					const valStart = cursor;
					const closeQuote = html.indexOf(quote, cursor);
					if (closeQuote === -1) {
						attrValue = html.slice(valStart);
						cursor = html.length;
					} else {
						attrValue = html.slice(valStart, closeQuote);
						cursor = closeQuote + 1;
					}
				} else {
					const valStart = cursor;
					while (cursor < html.length) {
						const c = html[cursor]!;
						if (isAsciiWhitespace(c) || c === '>' || (c === '/' && html[cursor + 1] === '>')) {
							break;
						}
						cursor += 1;
					}
					attrValue = html.slice(valStart, cursor);
				}
			}

			if (attrName) {
				attrs.set(attrName, decodeEntities(attrValue));
			}
		}

		const parent = stack[stack.length - 1]!;
		const element: HtmlElement = {
			tag,
			attrs,
			children: [],
			parent
		};
		parent.children.push(element);
		if (!selfClosing) stack.push(element);
		pos = cursor;
	}

	return root;
}

export function hasClass(el: HtmlElement, className: string): boolean {
	return (el.attrs.get('class') ?? '').split(/\s+/).includes(className);
}

export function queryAll(
	node: HtmlElement,
	predicate: (el: HtmlElement) => boolean,
	results: HtmlElement[] = []
): HtmlElement[] {
	for (const child of node.children) {
		if (typeof child === 'string') continue;
		if (predicate(child)) results.push(child);
		queryAll(child, predicate, results);
	}
	return results;
}

export function queryById(node: HtmlElement, id: string): HtmlElement | undefined {
	return queryAll(node, (el) => el.attrs.get('id') === id)[0];
}

function collectText(
	node: HtmlElement,
	options: { skipAriaHidden: boolean; skipVisuallyHidden: boolean }
): string {
	if (node.tag === 'svg') return '';
	if (options.skipAriaHidden && node.attrs.get('aria-hidden') === 'true') return '';
	if (options.skipVisuallyHidden && hasClass(node, 'visually-hidden')) return ' ';
	let out = '';
	for (const child of node.children) {
		out += typeof child === 'string' ? child : collectText(child, options);
	}
	return out;
}

export function rawTextContent(el: HtmlElement): string {
	return collectText(el, { skipAriaHidden: false, skipVisuallyHidden: false })
		.replace(/\s+/g, ' ')
		.trim();
}

export function accessibleText(el: HtmlElement): string {
	return collectText(el, { skipAriaHidden: true, skipVisuallyHidden: false })
		.replace(/\s+/g, ' ')
		.trim();
}

export function visibleText(el: HtmlElement): string {
	return collectText(el, { skipAriaHidden: false, skipVisuallyHidden: true })
		.replace(/\s+/g, ' ')
		.trim();
}

export function assertUniqueIds(doc: HtmlElement, contextLabel = 'DOM'): Map<string, HtmlElement> {
	const idMap = new Map<string, HtmlElement>();
	for (const el of queryAll(doc, (candidate) => candidate.attrs.has('id'))) {
		const id = el.attrs.get('id')!;
		assert.notEqual(id.trim(), '', `${contextLabel}: expected non-empty id on <${el.tag}>`);
		assert.equal(idMap.has(id), false, `${contextLabel}: duplicate DOM id "${id}" rendered`);
		idMap.set(id, el);
	}
	return idMap;
}

export function accessibleName(el: HtmlElement, idMap: Map<string, HtmlElement>): string {
	const labelledBy = el.attrs.get('aria-labelledby');
	if (labelledBy !== undefined) {
		const parts = labelledBy
			.split(/\s+/)
			.filter(Boolean)
			.map((id) => {
				const target = idMap.get(id);
				assert.ok(target, `aria-labelledby target "${id}" must exist in rendered DOM`);
				return accessibleText(target);
			});
		return parts.join(' ').replace(/\s+/g, ' ').trim();
	}
	const ariaLabel = el.attrs.get('aria-label');
	if (ariaLabel !== undefined && ariaLabel.trim() !== '') {
		return ariaLabel.trim();
	}
	return accessibleText(el);
}

export function parseOpeningTags(html: string): ParsedTag[] {
	const doc = parseHtml(html);
	return queryAll(doc, () => true).map((el) => ({
		tag: el.tag,
		attrs: Object.fromEntries(el.attrs.entries())
	}));
}

export function getTagById(tags: ParsedTag[], id: string): ParsedTag | undefined {
	return tags.find((entry) => entry.attrs.id === id);
}

export function findElementTextById(html: string, targetId: string): string | null {
	const doc = parseHtml(html);
	const found = queryById(doc, targetId);
	if (!found) return null;
	if (VOID_TAGS.has(found.tag)) return '';
	return rawTextContent(found);
}

export function assertValidRenderedAccessibility(html: string, contextLabel: string): ParsedTag[] {
	const doc = parseHtml(html);
	const idMap = assertUniqueIds(doc, contextLabel);
	const tags: ParsedTag[] = queryAll(doc, () => true).map((el) => ({
		tag: el.tag,
		attrs: Object.fromEntries(el.attrs.entries())
	}));

	const controlTags = new Set(['input', 'select', 'textarea']);
	for (const entry of tags) {
		if (entry.tag === 'label' && entry.attrs.for) {
			const target = getTagById(tags, entry.attrs.for);
			assert.ok(
				target && controlTags.has(target.tag),
				`${contextLabel}: <label for="${entry.attrs.for}"> did not resolve to a rendered form control`
			);
		}
		if ('aria-describedby' in entry.attrs) {
			const tokens = entry.attrs['aria-describedby']!.trim().split(/\s+/).filter(Boolean);
			assert.ok(
				tokens.length > 0,
				`${contextLabel}: empty aria-describedby on <${entry.tag} id="${entry.attrs.id ?? ''}">`
			);
			for (const token of tokens) {
				const targetEl = idMap.get(token);
				assert.ok(
					targetEl,
					`${contextLabel}: aria-describedby token "${token}" on <${entry.tag} id="${entry.attrs.id ?? ''}"> did not resolve to any rendered id`
				);
				const text = rawTextContent(targetEl);
				assert.ok(
					text.length > 0,
					`${contextLabel}: aria-describedby target #${token} had empty text`
				);
			}
		}
	}
	return tags;
}

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import type { Component } from 'svelte';
import * as svelteAttachments from 'svelte/attachments';
import { compile } from 'svelte/compiler';
import ts from 'typescript';

import * as actionLabelsMod from '../../src/lib/action-labels.ts';
import * as aiConnectionsMod from '../../src/lib/ai-connections.ts';
import * as aiContinuationMod from '../../src/lib/ai-continuation.ts';
import * as ariaLabelsMod from '../../src/lib/aria-labels.ts';
import * as butlerActionsMod from '../../src/lib/butler-actions.ts';
import * as butlerChatMod from '../../src/lib/butler-chat.ts';
import * as butlerMod from '../../src/lib/butler.ts';
import * as clientSyncMod from '../../src/lib/client-sync.ts';
import * as clientWorkflowsMod from '../../src/lib/client-workflows.ts';
import * as cookingSessionMod from '../../src/lib/cooking-session.ts';
import * as coverCacheMod from '../../src/lib/cover-cache.ts';
import * as coverSyncMod from '../../src/lib/cover-sync.ts';
import * as coverUploadMod from '../../src/lib/cover-upload.ts';
import * as dataMod from '../../src/lib/data.ts';
import * as discoveryMod from '../../src/lib/discovery.ts';
import * as domainMod from '../../src/lib/domain.ts';
import * as focusMod from '../../src/lib/focus.ts';
import * as formValidationMod from '../../src/lib/form-validation.ts';
import * as guestStorageMod from '../../src/lib/guest-storage.ts';
import * as identityHeadersMod from '../../src/lib/identity-headers.ts';
import * as importSessionMod from '../../src/lib/import-session.ts';
import * as kitchenExportMod from '../../src/lib/kitchen-export.ts';
import * as kitchenWorkflowsMod from '../../src/lib/kitchen-workflows.ts';
import * as listEditorsMod from '../../src/lib/list-editors.ts';
import * as modalPreloaderMod from '../../src/lib/modal-preloader.ts';
import * as plannerMod from '../../src/lib/planner.ts';
import * as recipeCollectionMod from '../../src/lib/recipe-collection.ts';
import * as recipeCoverMod from '../../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../../src/lib/recipe-draft.ts';
import * as recipeScraperMod from '../../src/lib/recipe-scraper.ts';
import * as recipeSubflowsMod from '../../src/lib/recipe-subflows.ts';
import * as searchPickerMod from '../../src/lib/search-picker.ts';
import * as statusMod from '../../src/lib/status.ts';
import * as voiceCaptureMod from '../../src/lib/voice-capture.ts';
import * as voiceConfigMod from '../../src/lib/voice-config.ts';
import * as voiceControllerMod from '../../src/lib/voice-controller.ts';

export const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const svelteInitOperationsPath = path.resolve(
	repoRoot,
	'node_modules/svelte/src/internal/init-operations.js'
);

export interface SvelteClientRuntime {
	effect_root: (fn: () => void | (() => void)) => () => void;
	flush: (fn?: () => void) => void;
	flush_sync?: (fn?: () => void) => void;
	proxy: <T extends object>(value: T) => T;
	tick: () => Promise<void>;
	untrack: <T>(fn: () => T) => T;
	user_effect: (fn: () => void | (() => void)) => void;
	component_context: Record<string, unknown> | null;
	set_component_context: (ctx: Record<string, unknown> | null) => void;
	[key: string]: unknown;
}

export const svelteClient = nodeRequire('svelte/internal/client') as SvelteClientRuntime;
export const svelteServer = nodeRequire('svelte/internal/server') as Record<string, unknown>;
export const svelteDiscloseVersion: Record<string, unknown> = {};
export const svelteInitOperations: Record<string, unknown> = {};
export const svelteClientIndex = nodeRequire(
	path.resolve(repoRoot, 'node_modules/svelte/src/index-client.js')
) as typeof import('svelte');

export function initSvelteDomOperations(): void {
	nodeRequire(svelteInitOperationsPath);
}

export type SvelteVmMode = 'server' | 'client-script' | 'client-dom';
export type ServerComponent<Props extends Record<string, any> = Record<string, any>> =
	Component<Props>;

export function readRepoFile(relPath: string): string {
	return readFileSync(path.join(repoRoot, relPath), 'utf8');
}

const noopFn = () => {};

/**
 * Dual-interop no-op Svelte component usable both directly (`Comp(...)`) and as
 * a CommonJS default export (`{ __esModule: true, default: noopComponent }`).
 */
export const noopComponent: ((...args: unknown[]) => void) & {
	__esModule: true;
	default: (...args: unknown[]) => void;
} = Object.assign((..._args: unknown[]) => {}, {
	__esModule: true as const,
	default: noopFn
});

export function componentModule<T extends Record<string, unknown> = Record<string, never>>(
	component: unknown = noopComponent,
	namedExports?: T
): { __esModule: true; default: unknown } & T {
	return {
		...(namedExports ?? ({} as T)),
		__esModule: true as const,
		default: component
	};
}

export const noopComponentModule = componentModule(noopComponent);

export const iconProxy: Record<string, unknown> = new Proxy(
	{},
	{
		get: (_target, prop) => (prop === '__esModule' ? true : noopComponent)
	}
);

export const defaultFocusStub = {
	...focusMod,
	activeFocusedElement: () => null,
	busyAction: () => ({ destroy: noopFn }),
	focusHandoff: noopFn,
	focusTrap: () => ({ update: noopFn, destroy: noopFn })
};

export const defaultMotionStub = {
	revealMotion: () => ({}),
	fadeMotion: () => ({}),
	backdropMotion: () => ({}),
	dialogMotion: () => ({}),
	motionDuration: () => 0,
	prefersReducedMotion: () => false
};

export function createSvelteRuntimeShims(
	mode: SvelteVmMode = 'client-script',
	options?: { svelteClient?: unknown }
): Record<string, unknown> {
	const defaultSvelte =
		mode === 'client-dom'
			? svelteClientIndex
			: mode === 'server'
				? {
						onMount: noopFn,
						onDestroy: noopFn,
						tick: () => Promise.resolve(),
						untrack: <T>(fn: () => T) => fn()
					}
				: {
						onMount: noopFn,
						onDestroy: noopFn,
						tick: () => Promise.resolve(),
						untrack: svelteClient.untrack
					};

	return {
		svelte: defaultSvelte,
		'svelte/animate': { flip: () => ({}) },
		'svelte/attachments': svelteAttachments,
		'svelte/internal/client': options?.svelteClient ?? svelteClient,
		'svelte/internal/server': svelteServer,
		'svelte/internal/disclose-version': svelteDiscloseVersion,
		'svelte/internal/init-operations': svelteInitOperations
	};
}

const compileCache = new Map<string, string>();

export function clearSvelteCompileCache(): void {
	compileCache.clear();
}

export function getSvelteCompileCacheSize(): number {
	return compileCache.size;
}

export function extractInstanceScript(svelteSource: string, filename = 'component.svelte'): string {
	const scriptStart = svelteSource.indexOf('<script lang="ts">');
	assert.notEqual(scriptStart, -1, `expected <script lang="ts"> in ${filename}`);
	const scriptEnd = svelteSource.indexOf('</script>', scriptStart);
	assert.notEqual(scriptEnd, -1, `expected closing </script> in ${filename}`);
	return svelteSource.slice(0, scriptEnd + '</script>'.length);
}

export function injectScriptHook(
	svelteSource: string,
	hookCode: string,
	filename = 'component.svelte'
): string {
	const scriptStart = svelteSource.indexOf('<script lang="ts">');
	assert.notEqual(scriptStart, -1, `expected <script lang="ts"> in ${filename}`);
	const scriptEnd = svelteSource.indexOf('</script>', scriptStart);
	assert.notEqual(scriptEnd, -1, `expected closing </script> in ${filename}`);
	return `${svelteSource.slice(0, scriptEnd)}\n${hookCode}\n${svelteSource.slice(scriptEnd)}`;
}

function compileAndTranspile(
	source: string,
	filename: string,
	generate: 'server' | 'client',
	cacheNamespace: 'server' | 'client' | 'client-script'
): string {
	const cacheKey = `${cacheNamespace}:${filename}:${source}`;
	const cached = compileCache.get(cacheKey);
	if (cached !== undefined) {
		return cached;
	}
	const compiled = compile(source, { filename, generate });
	assert.equal(
		compiled.warnings.length,
		0,
		`expected 0 Svelte compiler warnings in ${filename}, got: ${JSON.stringify(compiled.warnings)}`
	);
	const outputText = ts.transpileModule(compiled.js.code, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022
		}
	}).outputText;
	compileCache.set(cacheKey, outputText);
	return outputText;
}

export function compileSvelteServer(source: string, filename: string): string {
	return compileAndTranspile(source, filename, 'server', 'server');
}

export function compileSvelteClient(source: string, filename: string): string {
	return compileAndTranspile(source, filename, 'client', 'client');
}

export function compileSvelteClientScript(source: string, filename: string): string {
	const scriptOnly = extractInstanceScript(source, filename);
	return compileAndTranspile(scriptOnly, filename, 'client', 'client-script');
}

export function createStrictRequire(
	allowlist: Record<string, unknown>,
	label = 'Svelte VM sandbox'
): (id: string) => unknown {
	return (id: string) => {
		if (Object.prototype.hasOwnProperty.call(allowlist, id)) {
			return allowlist[id];
		}
		throw new Error(
			`Unallowlisted VM import "${id}" in ${label}. Register it in tests/helpers/svelte-vm-registry.ts or the suite allowlist.`
		);
	};
}

export interface EvaluateSvelteVmOptions {
	mode?: SvelteVmMode;
	allowlist?: Record<string, unknown>;
	globals?: Record<string, unknown>;
	svelteClient?: unknown;
	label?: string;
	onSandbox?: (sandbox: Record<string, unknown>) => void;
}

export function evaluateCommonJsModule<TExports extends Record<string, any> = Record<string, any>>(
	jsCode: string,
	options: EvaluateSvelteVmOptions = {}
): TExports {
	const mode = options.mode ?? 'client-script';
	const runtimeShims = createSvelteRuntimeShims(mode, { svelteClient: options.svelteClient });
	if (
		mode === 'client-dom' &&
		!(
			options.allowlist &&
			Object.prototype.hasOwnProperty.call(options.allowlist, 'svelte/internal/init-operations')
		)
	) {
		delete runtimeShims['svelte/internal/init-operations'];
	}
	const mergedAllowlist: Record<string, unknown> = {
		...runtimeShims,
		...(options.allowlist ?? {})
	};
	const strictRequire = createStrictRequire(mergedAllowlist, options.label ?? 'Svelte VM sandbox');
	const mod: { exports: TExports } = { exports: {} as TExports };
	const sandbox: Record<string, unknown> = {
		exports: mod.exports,
		module: mod,
		require:
			mode === 'client-dom'
				? (id: string) => {
						if (
							id === 'svelte/internal/init-operations' &&
							!Object.prototype.hasOwnProperty.call(mergedAllowlist, id)
						) {
							return nodeRequire(svelteInitOperationsPath);
						}
						return strictRequire(id);
					}
				: strictRequire,
		console,
		crypto,
		structuredClone,
		queueMicrotask,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		URL,
		URLSearchParams,
		Headers,
		Request,
		Response,
		Blob,
		File,
		FormData,
		AbortController,
		TextEncoder,
		TextDecoder,
		...(options.globals ?? {})
	};
	if (!Object.prototype.hasOwnProperty.call(options.globals ?? {}, 'globalThis')) {
		sandbox.globalThis = sandbox;
	}
	options.onSandbox?.(sandbox);
	runInNewContext(jsCode, sandbox);
	return mod.exports;
}

export function loadSvelteServerComponent<Props extends Record<string, any> = Record<string, any>>(
	jsCode: string,
	allowlist: Record<string, unknown> = {},
	globals: Record<string, unknown> = {},
	label = 'SSR VM component'
): ServerComponent<Props> {
	const modExports = evaluateCommonJsModule<{ default: ServerComponent<Props> }>(jsCode, {
		mode: 'server',
		allowlist,
		globals,
		label
	});
	return modExports.default;
}

export function loadSvelteClientComponent<
	TComponent = (anchor: unknown, props?: Record<string, any>) => Record<string, any> | void
>(
	jsCode: string,
	options: Omit<EvaluateSvelteVmOptions, 'mode'> & { dom?: boolean } = {}
): TComponent {
	const modExports = evaluateCommonJsModule<{ default: TComponent }>(jsCode, {
		...options,
		mode: options.dom ? 'client-dom' : 'client-script',
		label: options.label ?? 'Client VM component'
	});
	return modExports.default;
}

export interface MemoryStorage extends Storage {
	readonly values: Map<string, string>;
	readonly valuesMap: Map<string, string>;
	[key: string]: unknown;
}

export function makeMemoryStorage(initial: Record<string, string> = {}): MemoryStorage {
	const store = new Map<string, string>(Object.entries(initial));
	const base = {
		getItem: (key: string): string | null => (store.has(key) ? store.get(key)! : null),
		setItem: (key: string, value: string): void => {
			store.set(String(key), String(value));
		},
		removeItem: (key: string): void => {
			store.delete(String(key));
		},
		clear: (): void => {
			store.clear();
		},
		key: (index: number): string | null => Array.from(store.keys())[index] ?? null,
		get length(): number {
			return store.size;
		},
		get values(): Map<string, string> {
			return store;
		},
		get valuesMap(): Map<string, string> {
			return store;
		}
	};

	return new Proxy(base as unknown as MemoryStorage, {
		get(target, prop, receiver) {
			if (prop in target) {
				const value = Reflect.get(target, prop, receiver);
				return typeof value === 'function' ? value.bind(target) : value;
			}
			if (typeof prop === 'string' && store.has(prop)) {
				return store.get(prop);
			}
			return undefined;
		},
		set(target, prop, value) {
			if (typeof prop === 'string' && !(prop in target)) {
				store.set(prop, String(value));
				return true;
			}
			return Reflect.set(target, prop, value);
		},
		deleteProperty(_target, prop) {
			if (typeof prop === 'string') {
				store.delete(prop);
			}
			return true;
		},
		ownKeys() {
			return Array.from(store.keys());
		},
		getOwnPropertyDescriptor(_target, prop) {
			if (typeof prop === 'string' && store.has(prop)) {
				return {
					configurable: true,
					enumerable: true,
					writable: true,
					value: store.get(prop)
				};
			}
			return undefined;
		}
	});
}

/**
 * Canonical runtime module specifiers imported (statically or via dynamic `import()`)
 * by `src/routes/+page.svelte` (`<script module>` + `<script lang="ts">`),
 * excluding `import type` and `typeof import(...)` type-only specifiers.
 */
export const PAGE_MODULE_SPECIFIERS = [
	'svelte',
	'svelte/animate',
	'svelte/attachments',
	'@lucide/svelte',
	'#lib/action-labels.ts',
	'#lib/ai-connections.ts',
	'#lib/ai-continuation.ts',
	'#lib/aria-labels.ts',
	'#lib/butler-actions.ts',
	'#lib/butler-chat.ts',
	'#lib/butler.ts',
	'#lib/client-sync.ts',
	'#lib/client-workflows.ts',
	'#lib/cooking-session.ts',
	'#lib/cover-cache.ts',
	'#lib/cover-sync.ts',
	'#lib/cover-upload.ts',
	'#lib/data.ts',
	'#lib/discovery.ts',
	'#lib/domain.ts',
	'#lib/focus.ts',
	'#lib/form-validation.ts',
	'#lib/guest-storage.ts',
	'#lib/identity-headers.ts',
	'#lib/import-session.ts',
	'#lib/kitchen-export.ts',
	'#lib/kitchen-workflows.ts',
	'#lib/list-editors.ts',
	'#lib/modal-preloader.ts',
	'#lib/motion.ts',
	'#lib/planner.ts',
	'#lib/recipe-collection.ts',
	'#lib/recipe-cover.ts',
	'#lib/recipe-detail.ts',
	'#lib/recipe-draft.ts',
	'#lib/recipe-scraper.ts',
	'#lib/recipe-subflows.ts',
	'#lib/search-picker.ts',
	'#lib/status.ts',
	'#lib/voice-capture.ts',
	'#lib/voice-config.ts',
	'#lib/voice-controller.ts',
	'#lib/components/AIConnection.svelte',
	'#lib/components/AccountDialogs.svelte',
	'#lib/components/BasilAvatar.svelte',
	'#lib/components/ButlerChat.svelte',
	'#lib/components/DialogCloseButton.svelte',
	'#lib/components/DisclosureButton.svelte',
	'#lib/components/FormField.svelte',
	'#lib/components/HouseholdDialogs.svelte',
	'#lib/components/MobileDrawer.svelte',
	'#lib/components/ModalDialog.svelte',
	'#lib/components/PantryView.svelte',
	'#lib/components/RecipeDetail.svelte',
	'#lib/components/RecipeEditor.svelte',
	'#lib/components/RecipeImport.svelte',
	'#lib/components/SearchPicker.svelte',
	'#lib/components/SegmentedRadioGroup.svelte',
	'#lib/components/ShoppingView.svelte',
	'#lib/components/StatusRegion.svelte',
	'#lib/components/SyncStatus.svelte',
	'#lib/components/TabList.svelte',
	'#lib/components/ToggleButton.svelte',
	'#lib/components/VoiceSessionBanner.svelte',
	'#lib/components/VoiceSettings.svelte'
] as const;

export function createPageModulePreset(
	overrides: Record<string, unknown> = {},
	options: { mode?: SvelteVmMode } = {}
): Record<string, unknown> {
	const mode = options.mode ?? 'client-script';
	const runtimeShims = createSvelteRuntimeShims(mode);
	return {
		svelte: runtimeShims.svelte,
		'svelte/animate': runtimeShims['svelte/animate'],
		'svelte/attachments': runtimeShims['svelte/attachments'],
		'@lucide/svelte': iconProxy,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/ai-connections.ts': aiConnectionsMod,
		'#lib/ai-continuation.ts': aiContinuationMod,
		'#lib/aria-labels.ts': ariaLabelsMod,
		'#lib/butler-actions.ts': butlerActionsMod,
		'#lib/butler-chat.ts': butlerChatMod,
		'#lib/butler.ts': butlerMod,
		'#lib/client-sync.ts': clientSyncMod,
		'#lib/client-workflows.ts': clientWorkflowsMod,
		'#lib/cooking-session.ts': cookingSessionMod,
		'#lib/cover-cache.ts': coverCacheMod,
		'#lib/cover-sync.ts': coverSyncMod,
		'#lib/cover-upload.ts': coverUploadMod,
		'#lib/data.ts': dataMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/domain.ts': domainMod,
		'#lib/focus.ts': defaultFocusStub,
		'#lib/form-validation.ts': formValidationMod,
		'#lib/guest-storage.ts': guestStorageMod,
		'#lib/identity-headers.ts': identityHeadersMod,
		'#lib/import-session.ts': importSessionMod,
		'#lib/kitchen-export.ts': kitchenExportMod,
		'#lib/kitchen-workflows.ts': kitchenWorkflowsMod,
		'#lib/list-editors.ts': listEditorsMod,
		'#lib/modal-preloader.ts': modalPreloaderMod,
		'#lib/motion.ts': defaultMotionStub,
		'#lib/planner.ts': plannerMod,
		'#lib/recipe-collection.ts': recipeCollectionMod,
		'#lib/recipe-cover.ts': recipeCoverMod,
		'#lib/recipe-detail.ts': recipeDetailMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-scraper.ts': recipeScraperMod,
		'#lib/recipe-subflows.ts': recipeSubflowsMod,
		'#lib/search-picker.ts': searchPickerMod,
		'#lib/status.ts': statusMod,
		'#lib/voice-capture.ts': { ...voiceCaptureMod, VoiceCapture: class {} },
		'#lib/voice-config.ts': voiceConfigMod,
		'#lib/voice-controller.ts': voiceControllerMod,
		'#lib/components/AIConnection.svelte': noopComponentModule,
		'#lib/components/AccountDialogs.svelte': noopComponentModule,
		'#lib/components/BasilAvatar.svelte': noopComponentModule,
		'#lib/components/ButlerChat.svelte': noopComponentModule,
		'#lib/components/DialogCloseButton.svelte': noopComponentModule,
		'#lib/components/DisclosureButton.svelte': noopComponentModule,
		'#lib/components/FormField.svelte': noopComponentModule,
		'#lib/components/HouseholdDialogs.svelte': noopComponentModule,
		'#lib/components/MobileDrawer.svelte': noopComponentModule,
		'#lib/components/ModalDialog.svelte': noopComponentModule,
		'#lib/components/PantryView.svelte': noopComponentModule,
		'#lib/components/RecipeDetail.svelte': noopComponentModule,
		'#lib/components/RecipeEditor.svelte': noopComponentModule,
		'#lib/components/RecipeImport.svelte': componentModule(noopComponent, {
			emptyImportSession: importSessionMod.emptyImportSession
		}),
		'#lib/components/SearchPicker.svelte': noopComponentModule,
		'#lib/components/SegmentedRadioGroup.svelte': noopComponentModule,
		'#lib/components/ShoppingView.svelte': noopComponentModule,
		'#lib/components/StatusRegion.svelte': noopComponentModule,
		'#lib/components/SyncStatus.svelte': noopComponentModule,
		'#lib/components/TabList.svelte': noopComponentModule,
		'#lib/components/ToggleButton.svelte': noopComponentModule,
		'#lib/components/VoiceSessionBanner.svelte': noopComponentModule,
		'#lib/components/VoiceSettings.svelte': noopComponentModule,
		...overrides
	};
}

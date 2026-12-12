import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import * as svelte from 'svelte';
import * as svelteAnimate from 'svelte/animate';
import sharp from 'sharp';
import {
	clearCachedCovers,
	clearMemoryCoverCacheForTests,
	getCachedCover,
	getCachedCoverSync,
	putCachedCovers
} from '../src/lib/cover-cache.ts';
import { recipeCover } from '../src/lib/recipe-cover.ts';
import { uploadCoverBlob } from '../src/lib/cover-upload.ts';
import { createNewUserState } from '../src/lib/data.ts';
import { enqueueCoverUploadIds, readCoverUploadQueue } from '../src/lib/offline-sync.ts';
import { statusStore } from '../src/lib/status.ts';
import type { AppState, Recipe, User } from '../src/lib/types.ts';
import {
	compileSvelteClientScript,
	createPageModulePreset,
	evaluateCommonJsModule,
	injectScriptHook,
	readRepoFile
} from './helpers/svelte-vm-registry.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	effect_root: (fn: () => void) => () => void;
};

type FakeCoverRecord = {
	id: string;
	base64: string;
	byteLength: number;
	updatedAt: number;
};

function createFakeIndexedDb(options?: { failOpen?: boolean; failClear?: boolean }) {
	const store = new Map<string, FakeCoverRecord>();
	let putCount = 0;
	let clearCount = 0;

	function makeRequest<T>(executor: () => T): IDBRequest<T> {
		const req: Record<string, unknown> = {
			result: undefined,
			error: null,
			onsuccess: null,
			onerror: null
		};
		queueMicrotask(() => {
			try {
				req.result = executor();
				(req.onsuccess as (() => void) | null)?.();
			} catch (err) {
				req.error = err;
				(req.onerror as (() => void) | null)?.();
			}
		});
		return req as unknown as IDBRequest<T>;
	}

	const db = {
		objectStoreNames: {
			contains: (name: string) => name === 'covers'
		},
		createObjectStore: () => ({}),
		close: () => {},
		onversionchange: null as (() => void) | null,
		transaction: (_name: string, _mode: string) => {
			const tx: Record<string, unknown> = {
				oncomplete: null,
				onerror: null,
				onabort: null,
				objectStore: () => ({
					get: (id: string) => makeRequest(() => store.get(id)),
					getAll: () => makeRequest(() => Array.from(store.values())),
					put: (record: FakeCoverRecord) => {
						putCount += 1;
						store.set(record.id, record);
						return makeRequest(() => record.id);
					},
					delete: (id: string) => {
						store.delete(id);
						return makeRequest(() => undefined);
					},
					clear: () => {
						if (options?.failClear) {
							throw new Error('IndexedDB clear blocked');
						}
						clearCount += 1;
						store.clear();
						return makeRequest(() => undefined);
					}
				})
			};
			queueMicrotask(() => {
				(tx.oncomplete as (() => void) | null)?.();
			});
			return tx as unknown as IDBTransaction;
		}
	} as unknown as IDBDatabase;

	const indexedDB = {
		open: () => {
			if (options?.failOpen) {
				throw new Error('IndexedDB open blocked');
			}
			const req: Record<string, unknown> = {
				result: db,
				onupgradeneeded: null,
				onsuccess: null,
				onerror: null,
				onblocked: null
			};
			queueMicrotask(() => {
				(req.onupgradeneeded as (() => void) | null)?.();
				(req.onsuccess as (() => void) | null)?.();
			});
			return req as unknown as IDBOpenDBRequest;
		}
	} as unknown as IDBFactory;

	return {
		indexedDB,
		store,
		get putCount() {
			return putCount;
		},
		get clearCount() {
			return clearCount;
		}
	};
}

async function makeJpegCover(color: string): Promise<{
	id: string;
	bytes: Uint8Array;
	base64: string;
	path: string;
}> {
	const buf = await sharp({
		create: { width: 24, height: 24, channels: 3, background: color }
	})
		.jpeg()
		.toBuffer();
	const bytes = new Uint8Array(buf);
	const id = createHash('sha256').update(bytes).digest('hex');
	return {
		id,
		bytes,
		base64: Buffer.from(bytes).toString('base64'),
		path: `/api/recipe-covers/${id}`
	};
}

function withFakeIndexedDb<T>(
	fake: ReturnType<typeof createFakeIndexedDb>,
	fn: () => Promise<T>
): Promise<T> {
	const prev = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
	clearMemoryCoverCacheForTests();
	(globalThis as { indexedDB?: IDBFactory }).indexedDB = fake.indexedDB;
	return fn().finally(() => {
		clearMemoryCoverCacheForTests();
		if (prev === undefined) {
			delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
		} else {
			(globalThis as { indexedDB?: IDBFactory }).indexedDB = prev;
		}
	});
}

function makeRecipe(id: string, image: string): Recipe {
	return {
		id,
		title: `Recipe ${id}`,
		description: 'Test recipe',
		image,
		time: 20,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: ['dinner'],
		ingredients: [{ name: 'Pasta', quantity: 200, unit: 'g' }],
		steps: ['Boil pasta.'],
		nutrition: {
			calories: 320,
			fat: 8,
			saturatedFat: 2,
			sodium: 240,
			carbs: 50,
			fiber: 3,
			sugar: 2,
			protein: 11
		}
	};
}

function flushAsync(ms = 30): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeStorage(seed?: Record<string, string>) {
	const map = new Map<string, string>(Object.entries(seed ?? {}));
	const storage: Storage = {
		get length() {
			return map.size;
		},
		clear() {
			map.clear();
		},
		getItem(key: string) {
			return map.has(key) ? (map.get(key) ?? null) : null;
		},
		key(index: number) {
			return Array.from(map.keys())[index] ?? null;
		},
		removeItem(key: string) {
			map.delete(key);
		},
		setItem(key: string, value: string) {
			map.set(key, String(value));
		}
	};
	return { map, storage };
}

function makeFileInputEvent(name: string, content: string): Event {
	const file = new File([content], name, { type: 'application/json' });
	const input = { files: [file], value: name };
	return { currentTarget: input, target: input } as unknown as Event;
}

type CoverPageApi = {
	user: User | null;
	kitchen: AppState;
	authMode: 'login' | 'register';
	name: string;
	email: string;
	password: string;
	deletePassword: string;
	joinCode: string;
	sessionExpired: boolean;
	online: boolean;
	coverRestoreActive: boolean;
	coverPendingIds: string[];
	coverRestoreFailedIds: string[];
	logout: () => Promise<void>;
	deleteAccount: (event: SubmitEvent) => Promise<void>;
	leaveHousehold: () => Promise<void>;
	join: (event?: SubmitEvent | boolean) => Promise<void>;
	authenticate: (event?: SubmitEvent | { confirmInviteReplace?: boolean }) => Promise<void>;
	refreshAuth: () => Promise<unknown>;
	retrySync: () => Promise<void>;
	reconnectKitchen: () => Promise<void>;
	uploadStagedCovers: (
		coverIds: string[],
		prefetchedCovers?: Record<string, string>
	) => Promise<void>;
	handleSessionExpiryFailure: (status: number, data: unknown, message?: string) => boolean;
	handleIdentityMismatch: (showNotice?: boolean) => void;
	clearManagedIdentity: () => void;
	restoreGuestSession: (options?: { preserveLastAccount?: boolean }) => void;
	handleMergeBackupInput: (event: Event) => Promise<void>;
};

const pageHookBody = `{
	get user() { return user; },
	set user(value: User | null) { user = value; },
	get kitchen() { return kitchen; },
	set kitchen(value: AppState) { kitchen = value; },
	get authMode() { return authMode; },
	set authMode(value: 'login' | 'register') { authMode = value; },
	get name() { return name; },
	set name(value: string) { name = value; },
	get email() { return email; },
	set email(value: string) { email = value; },
	get password() { return password; },
	set password(value: string) { password = value; },
	get deletePassword() { return deletePassword; },
	set deletePassword(value: string) { deletePassword = value; },
	get joinCode() { return joinCode; },
	set joinCode(value: string) { joinCode = value; },
	get sessionExpired() { return sessionExpired; },
	get online() { return online; },
	set online(value: boolean) { online = value; },
	get coverRestoreActive() { return coverRestoreActive; },
	get coverPendingIds() { return coverPendingIds; },
	get coverRestoreFailedIds() { return coverRestoreFailedIds; },
	logout,
	deleteAccount,
	leaveHousehold,
	join,
	authenticate,
	refreshAuth,
	retrySync,
	reconnectKitchen,
	uploadStagedCovers,
	handleSessionExpiryFailure,
	handleIdentityMismatch,
	clearManagedIdentity,
	restoreGuestSession,
	handleMergeBackupInput
}`;

const pageSource = readRepoFile('src/routes/+page.svelte');
const hookedClientJs = compileSvelteClientScript(
	injectScriptHook(
		pageSource,
		`(globalThis as any).__onCoverPrivacyPageInit?.(${pageHookBody});`,
		'src/routes/+page.svelte'
	),
	'src/routes/+page.svelte'
);

async function mountPageHarness(options: {
	fetchImpl: typeof fetch;
	storageSeed?: Record<string, string>;
	initialOnline?: boolean;
}) {
	statusStore.reset();
	const local = makeStorage(options.storageSeed);
	const session = makeStorage();
	const navigatorStub = { onLine: options.initialOnline ?? true };
	const mountCallbacks: Array<() => void | (() => void)> = [];
	const destroyCallbacks: Array<() => void> = [];
	const cleanups: Array<() => void> = [];
	let capturedApi: CoverPageApi | null = null;

	const svelteWithLifecycle = {
		...svelte,
		onMount: (fn: () => void | (() => void)) => {
			mountCallbacks.push(fn);
		},
		onDestroy: (fn: () => void) => {
			destroyCallbacks.push(fn);
		}
	};

	const fakeWindow = {
		location: {
			href: 'http://localhost/',
			origin: 'http://localhost',
			pathname: '/',
			search: '',
			hash: '',
			assign() {},
			reload() {}
		},
		history: { replaceState() {} },
		localStorage: local.storage,
		sessionStorage: session.storage,
		navigator: navigatorStub,
		matchMedia: () => ({
			matches: false,
			addEventListener() {},
			removeEventListener() {}
		}),
		addEventListener() {},
		removeEventListener() {},
		scrollTo() {},
		open: () => null,
		setTimeout,
		clearTimeout,
		setInterval: (fn: (...args: unknown[]) => void, ms?: number) => setInterval(fn, ms).unref(),
		clearInterval
	};

	const fakeDocument = {
		hidden: false,
		visibilityState: 'visible',
		title: 'Flavorithm',
		documentElement: {
			dataset: {} as Record<string, string>,
			classList: { toggle() {} },
			setAttribute() {}
		},
		body: { style: {} },
		activeElement: null,
		addEventListener() {},
		removeEventListener() {},
		querySelector: () => null,
		querySelectorAll: () => [],
		getElementById: () => null,
		createElement: () => ({})
	};

	const modMap = createPageModulePreset({
		svelte: svelteWithLifecycle,
		'svelte/animate': svelteAnimate
	});

	const globals: Record<string, unknown> = {
		__onCoverPrivacyPageInit: (api: CoverPageApi) => {
			capturedApi = api;
		},
		window: fakeWindow,
		document: fakeDocument,
		localStorage: local.storage,
		sessionStorage: session.storage,
		navigator: navigatorStub,
		fetch: options.fetchImpl,
		URL,
		URLSearchParams,
		Headers,
		Request,
		Response,
		AbortController,
		AbortSignal,
		DOMException,
		RangeError,
		Blob,
		File,
		TextEncoder,
		TextDecoder,
		CSS: { escape: (v: string) => v },
		crypto,
		structuredClone,
		setTimeout,
		clearTimeout,
		setInterval: fakeWindow.setInterval,
		clearInterval,
		queueMicrotask,
		Promise,
		JSON,
		Math,
		Date,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Map,
		Set,
		WeakMap,
		WeakSet,
		RegExp,
		Error,
		TypeError,
		Intl
	};
	globals.globalThis = globals;

	const PageModule = evaluateCommonJsModule<{ default: (anchor: unknown, props: unknown) => void }>(
		hookedClientJs,
		{
			mode: 'client-script',
			allowlist: modMap,
			globals,
			label: 'src/routes/+page.svelte'
		}
	);
	const disposeEffects = svelteClient.effect_root(() => {
		PageModule.default({}, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
		for (const cb of mountCallbacks) {
			const teardown = cb();
			if (typeof teardown === 'function') cleanups.push(teardown);
		}
	});
	assert.ok(capturedApi, 'expected page API hook to initialize');

	return {
		api: capturedApi as CoverPageApi,
		local,
		navigatorStub,
		cleanup() {
			for (const fn of cleanups) {
				try {
					fn();
				} catch {
					// Ignore cleanup errors.
				}
			}
			for (const fn of destroyCallbacks) {
				try {
					fn();
				} catch {
					// Ignore destroy errors.
				}
			}
			disposeEffects();
			statusStore.reset();
		}
	};
}

test('putCachedCovers only writes to IndexedDB when persist: true is explicitly requested', async () => {
	const fake = createFakeIndexedDb();
	const coverA = await makeJpegCover('#b54b2c');
	const coverB = await makeJpegCover('#2b6f57');

	await withFakeIndexedDb(fake, async () => {
		await putCachedCovers({ [coverA.id]: coverA.base64, [coverB.id]: coverB.base64 });

		assert.equal(getCachedCoverSync(coverA.id), coverA.base64);
		assert.equal(getCachedCoverSync(coverB.id), coverB.base64);
		assert.equal(fake.putCount, 0, 'default cache writes must not touch IndexedDB');
		assert.equal(fake.store.size, 0);

		await putCachedCovers({ [coverA.id]: coverA.base64 }, { persist: true });
		assert.equal(fake.putCount, 1);
		assert.equal(fake.store.size, 1);
		assert.equal(fake.store.get(coverA.id)?.base64, coverA.base64);

		await clearCachedCovers();
		assert.equal(getCachedCoverSync(coverA.id), null);
		assert.equal(fake.store.size, 0);
	});
});

test('recipeCover does not persist authenticated images on load and uploadCoverBlob skips IndexedDB writes', async () => {
	const fake = createFakeIndexedDb();
	const cover = await makeJpegCover('#7c4a2d');

	await withFakeIndexedDb(fake, async () => {
		let currentSrc: string | null = cover.path;
		const loadListeners = new Set<(event?: Event) => void>();
		const mockImg = {
			tagName: 'IMG',
			complete: true,
			naturalWidth: 24,
			getAttribute: (name: string) => (name === 'src' ? currentSrc : null),
			setAttribute: (name: string, value: string) => {
				if (name === 'src') currentSrc = value;
			},
			get src() {
				return currentSrc ?? '';
			},
			set src(value: string) {
				currentSrc = value;
			},
			addEventListener(type: string, listener: (event?: Event) => void) {
				if (type === 'load') loadListeners.add(listener);
			},
			removeEventListener(type: string, listener: (event?: Event) => void) {
				if (type === 'load') loadListeners.delete(listener);
			}
		} as unknown as HTMLImageElement;

		const action = recipeCover(mockImg, {
			id: 'rec-auth-1',
			title: 'Braised lentils',
			image: cover.path
		});
		assert.equal(loadListeners.size, 0, 'recipeCover must not register a load caching listener');
		await flushAsync(20);
		assert.equal(fake.putCount, 0, 'loading an authenticated cover must not write to IndexedDB');
		assert.equal(getCachedCoverSync(cover.id), null);
		action.destroy();

		// Authenticated cover upload must also write zero records to IndexedDB or memoryCache.
		const uploadedPath = await uploadCoverBlob(
			new Blob([new Uint8Array(cover.bytes)], { type: 'image/jpeg' }),
			{
				coverId: cover.id,
				fetchImpl: async () => Response.json({ image: cover.path })
			}
		);
		assert.equal(uploadedPath, cover.path);
		await flushAsync(20);
		assert.equal(fake.putCount, 0, 'uploadCoverBlob must not persist uploaded covers to IndexedDB');
		assert.equal(fake.store.size, 0);
		assert.equal(getCachedCoverSync(cover.id), null);
	});
});

test('clearCachedCovers does not throw when IndexedDB fails in restricted browsers', async () => {
	const failingOpen = createFakeIndexedDb({ failOpen: true });
	const cover = await makeJpegCover('#3d5a80');

	await withFakeIndexedDb(failingOpen, async () => {
		await putCachedCovers({ [cover.id]: cover.base64 });
		assert.equal(getCachedCoverSync(cover.id), cover.base64);
		await assert.doesNotReject(() => clearCachedCovers());
		assert.equal(getCachedCoverSync(cover.id), null);
	});

	const failingClear = createFakeIndexedDb({ failClear: true });
	await withFakeIndexedDb(failingClear, async () => {
		await putCachedCovers({ [cover.id]: cover.base64 }, { persist: true });
		await assert.doesNotReject(() => clearCachedCovers());
		assert.equal(getCachedCoverSync(cover.id), null);
	});
});

test('authenticated startup hydration purges pre-existing legacy records in flavorithm-cover-cache', async () => {
	const fake = createFakeIndexedDb();
	const legacyCover = await makeJpegCover('#8a3b12');
	const signedInUser: User = {
		id: 'cook-legacy-purge',
		name: 'Casey',
		email: 'casey@example.test',
		householdId: 'home-legacy-1'
	};
	const state = createNewUserState();
	state.recipes = [makeRecipe('r-legacy', legacyCover.path)];

	await withFakeIndexedDb(fake, async () => {
		// Seed a pre-existing legacy cover record on disk before startup hydration.
		await putCachedCovers({ [legacyCover.id]: legacyCover.base64 }, { persist: true });
		assert.equal(fake.store.size, 1);

		const harness = await mountPageHarness({
			fetchImpl: async (input) => {
				const url = String(input);
				if (url.startsWith('/api/auth')) {
					return Response.json({
						user: signedInUser,
						state,
						etag: '"etag-1"',
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null
					});
				}
				if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
					return Response.json({ connected: false, accounts: [], providers: [] });
				}
				return Response.json({});
			}
		});
		try {
			await flushAsync(40);
			assert.equal(harness.api.user?.id, signedInUser.id);
			assert.equal(fake.store.size, 0, 'legacy IndexedDB cover records must be purged on startup');
			assert.equal(getCachedCoverSync(legacyCover.id), null);
			assert.equal(await getCachedCover(legacyCover.id), null);
		} finally {
			harness.cleanup();
		}
	});
});

test('guest backup import persists covers, registration promotes and uploads them, then clears flavorithm-cover-cache', async () => {
	const fake = createFakeIndexedDb();
	const guestCover = await makeJpegCover('#2f7d4b');
	const newUser: User = {
		id: 'cook-promoted',
		name: 'Sam',
		email: 'sam@example.test',
		householdId: 'home-promoted'
	};
	const uploadedIds: string[] = [];

	const backupState = createNewUserState();
	backupState.recipes = [makeRecipe('guest-r1', guestCover.path)];
	const archiveJson = JSON.stringify({
		exportedAt: '2026-10-31T12:00:00.000Z',
		source: 'guest',
		hasPendingChanges: false,
		state: backupState,
		covers: { [guestCover.id]: guestCover.base64 }
	});

	await withFakeIndexedDb(fake, async () => {
		let savedState: AppState = createNewUserState();
		const harness = await mountPageHarness({
			fetchImpl: async (input, init) => {
				const url = String(input);
				const method = init?.method ?? 'GET';
				if (url.startsWith('/api/auth') && method === 'GET') {
					return Response.json({
						user: null,
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null
					});
				}
				if (url === '/api/auth' && method === 'POST') {
					return Response.json({ user: newUser });
				}
				if (url === '/api/state' && method === 'GET') {
					return new Response(JSON.stringify({ state: savedState }), {
						status: 200,
						headers: { 'content-type': 'application/json', etag: '"etag-new-1"' }
					});
				}
				if (url === '/api/state' && method === 'PUT') {
					const body = JSON.parse(String(init?.body || '{}')) as { state: AppState };
					savedState = body.state;
					return new Response(JSON.stringify({ state: savedState }), {
						status: 200,
						headers: { 'content-type': 'application/json', etag: '"etag-new-2"' }
					});
				}
				if (url === '/api/recipe-covers' && method === 'POST') {
					const hdrs = new Headers(init?.headers);
					const coverId = hdrs.get('x-flavorithm-cover-id') ?? '';
					uploadedIds.push(coverId);
					return Response.json({ image: `/api/recipe-covers/${coverId}` });
				}
				if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
					return Response.json({ connected: false, accounts: [], providers: [] });
				}
				return Response.json({});
			}
		});
		try {
			await flushAsync(40);
			assert.equal(harness.api.user, null);

			// Guest imports backup with cover -> staged in IndexedDB + memoryCache.
			await harness.api.handleMergeBackupInput(
				makeFileInputEvent('guest-backup.json', archiveJson)
			);
			await flushAsync(40);
			assert.equal(fake.store.size, 1, 'guest backup import should persist staged cover');
			assert.equal(getCachedCoverSync(guestCover.id), guestCover.base64);

			// Guest registers -> promotes staged covers, uploads them, and clears IndexedDB + memoryCache.
			harness.api.authMode = 'register';
			harness.api.name = 'Sam';
			harness.api.email = 'sam@example.test';
			harness.api.password = 'secure guest password 123';
			await harness.api.authenticate({ preventDefault() {} } as unknown as SubmitEvent);
			await flushAsync(80);

			assert.equal((harness.api.user as User | null)?.id, newUser.id);
			assert.deepEqual(uploadedIds, [guestCover.id]);
			assert.equal(
				fake.store.size,
				0,
				'flavorithm-cover-cache must be cleared after registration cover promotion'
			);
			assert.equal(
				getCachedCoverSync(guestCover.id),
				null,
				'memoryCache must be cleared after registration cover upload finishes'
			);
		} finally {
			harness.cleanup();
		}
	});
});

test('all session teardown and household transition handlers clear memoryCache and flavorithm-cover-cache', async () => {
	const fake = createFakeIndexedDb();
	const cover = await makeJpegCover('#5a3d7a');
	const baseUser: User = {
		id: 'cook-teardown',
		name: 'Alex',
		email: 'alex@example.test',
		householdId: 'home-a'
	};
	const nextHouseholdUser: User = {
		...baseUser,
		householdId: 'home-b'
	};
	const serverState = createNewUserState();

	async function seedBothCaches() {
		await putCachedCovers({ [cover.id]: cover.base64 }, { persist: true });
		assert.equal(getCachedCoverSync(cover.id), cover.base64);
		assert.equal(fake.store.size, 1);
	}

	async function assertBothCleared(label: string) {
		await flushAsync(30);
		assert.equal(getCachedCoverSync(cover.id), null, `${label}: memoryCache should be cleared`);
		assert.equal(fake.store.size, 0, `${label}: flavorithm-cover-cache should be cleared`);
	}

	await withFakeIndexedDb(fake, async () => {
		let currentUser: User | null = baseUser;
		const harness = await mountPageHarness({
			fetchImpl: async (input, init) => {
				const url = String(input);
				const method = init?.method ?? 'GET';
				if (url.startsWith('/api/auth') && method === 'GET') {
					return Response.json({
						user: currentUser,
						state: serverState,
						etag: '"etag-td-1"',
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null
					});
				}
				if (url === '/api/auth' && method === 'POST') {
					const body = JSON.parse(String(init?.body || '{}')) as { action?: string };
					if (body.action === 'logout' || body.action === 'deleteAccount') {
						currentUser = null;
						return Response.json({ ok: true });
					}
					return Response.json({ user: currentUser });
				}
				if (url === '/api/household' && method === 'POST') {
					currentUser = nextHouseholdUser;
					return Response.json({
						user: nextHouseholdUser,
						state: serverState,
						etag: '"etag-td-2"',
						members: [{ ...nextHouseholdUser, role: 'owner' }],
						invites: [],
						canManage: true
					});
				}
				if (url === '/api/state') {
					return new Response(JSON.stringify({ state: serverState }), {
						status: 200,
						headers: { 'content-type': 'application/json', etag: '"etag-td-2"' }
					});
				}
				if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
					return Response.json({ connected: false, accounts: [], providers: [] });
				}
				return Response.json({});
			}
		});

		try {
			await flushAsync(40);
			assert.equal(harness.api.user?.id, baseUser.id);

			// 1. handleIdentityMismatch
			await seedBothCaches();
			harness.api.handleIdentityMismatch(false);
			await assertBothCleared('handleIdentityMismatch');

			// 2. handleSessionExpiryFailure (marks session expired)
			harness.api.user = baseUser;
			await seedBothCaches();
			const expired = harness.api.handleSessionExpiryFailure(401, { code: 'session_expired' });
			assert.equal(expired, true);
			await assertBothCleared('handleSessionExpiryFailure');

			// 3. logout
			harness.api.user = baseUser;
			currentUser = baseUser;
			await seedBothCaches();
			await harness.api.logout();
			await assertBothCleared('logout');

			// 4. leaveHousehold (via executeHouseholdTransition)
			harness.api.user = baseUser;
			currentUser = baseUser;
			await seedBothCaches();
			await harness.api.leaveHousehold();
			await assertBothCleared('leaveHousehold');

			// 5. join (via executeHouseholdTransition)
			harness.api.user = baseUser;
			currentUser = baseUser;
			harness.api.joinCode = 'INVITE-1234';
			await seedBothCaches();
			await harness.api.join(true);
			await assertBothCleared('join');

			// 6. deleteAccount
			harness.api.user = baseUser;
			currentUser = baseUser;
			harness.api.deletePassword = 'valid delete password 123';
			await seedBothCaches();
			await harness.api.deleteAccount({ preventDefault() {} } as unknown as SubmitEvent);
			await assertBothCleared('deleteAccount');

			// 7. clearManagedIdentity
			harness.api.user = baseUser;
			await seedBothCaches();
			harness.api.clearManagedIdentity();
			await assertBothCleared('clearManagedIdentity');

			// 8. restoreGuestSession
			harness.api.user = baseUser;
			await seedBothCaches();
			harness.api.restoreGuestSession();
			await assertBothCleared('restoreGuestSession');
		} finally {
			harness.cleanup();
		}
	});
});

test('offline reload with only queued covers stays unlocked, preserves IndexedDB blobs, and drains on reconnect', async () => {
	const fake = createFakeIndexedDb();
	const queuedCover = await makeJpegCover('#c94a38');
	const staleCover = await makeJpegCover('#333333');
	const signedInUser: User = {
		id: 'cook-offline-cover-only',
		name: 'Morgan',
		email: 'morgan@example.test',
		householdId: 'home-offline-cover-only'
	};
	const serverState = createNewUserState();
	serverState.recipes = [makeRecipe('r-offline-cover', queuedCover.path)];

	const seed = makeStorage({
		'flavorithm-last-account': JSON.stringify(signedInUser)
	});
	enqueueCoverUploadIds(seed.storage, signedInUser, [queuedCover.id]);

	await withFakeIndexedDb(fake, async () => {
		await putCachedCovers(
			{ [queuedCover.id]: queuedCover.base64, [staleCover.id]: staleCover.base64 },
			{ persist: true }
		);
		let onlineMode = false;
		const uploadedIds: string[] = [];

		const harness = await mountPageHarness({
			storageSeed: Object.fromEntries(seed.map.entries()),
			initialOnline: false,
			fetchImpl: async (input, init) => {
				const url = String(input);
				const method = init?.method ?? 'GET';
				if (!onlineMode) {
					throw new TypeError('Failed to fetch');
				}
				if (url.startsWith('/api/auth') && method === 'GET') {
					return Response.json({
						user: signedInUser,
						state: serverState,
						etag: '"etag-off-cover-1"',
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null
					});
				}
				if (url === '/api/auth' && method === 'POST') {
					return Response.json({ user: signedInUser });
				}
				if (url === '/api/state' && method === 'GET') {
					return new Response(
						JSON.stringify({
							state: serverState,
							userId: signedInUser.id,
							householdId: signedInUser.householdId
						}),
						{
							status: 200,
							headers: { 'content-type': 'application/json', etag: '"etag-off-cover-1"' }
						}
					);
				}
				if (url === '/api/recipe-covers/missing' && method === 'POST') {
					return Response.json({
						missing: uploadedIds.includes(queuedCover.id) ? [] : [queuedCover.id]
					});
				}
				if (url === '/api/recipe-covers' && method === 'POST') {
					const coverId = new Headers(init?.headers).get('x-flavorithm-cover-id') ?? '';
					uploadedIds.push(coverId);
					return Response.json({ image: `/api/recipe-covers/${coverId}` });
				}
				if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
					return Response.json({ connected: false, accounts: [], providers: [] });
				}
				return Response.json({});
			}
		});

		try {
			await flushAsync(60);
			assert.equal(harness.api.user?.id, signedInUser.id);
			assert.equal(harness.api.sessionExpired, false);
			assert.deepEqual(Array.from(harness.api.coverPendingIds), [queuedCover.id]);
			assert.equal(
				fake.store.has(queuedCover.id),
				true,
				'queued cover blob must survive offline reload'
			);
			assert.equal(
				fake.store.has(staleCover.id),
				false,
				'unqueued stale cover blob should be purged'
			);

			// Reconnect online -> queued cover drains automatically without forced re-login.
			onlineMode = true;
			harness.navigatorStub.onLine = true;
			harness.api.online = true;
			await harness.api.reconnectKitchen();
			await flushAsync(80);

			assert.equal(harness.api.sessionExpired, false);
			assert.deepEqual(uploadedIds, [queuedCover.id]);
			assert.deepEqual(Array.from(harness.api.coverPendingIds), []);
			assert.equal(fake.store.has(queuedCover.id), false);
		} finally {
			harness.cleanup();
		}
	});
});

test('confirmed HTTP 401 startup with only queued covers locks session, preserves IndexedDB blobs, and drains after re-authentication', async () => {
	const fake = createFakeIndexedDb();
	const queuedCover = await makeJpegCover('#c94a38');
	const staleCover = await makeJpegCover('#333333');
	const signedInUser: User = {
		id: 'cook-401-startup-cover-only',
		name: 'Morgan',
		email: 'morgan-401@example.test',
		householdId: 'home-401-startup-cover-only'
	};
	const serverState = createNewUserState();
	serverState.recipes = [makeRecipe('r-401-startup-cover', queuedCover.path)];

	const seed = makeStorage({
		'flavorithm-last-account': JSON.stringify(signedInUser)
	});
	enqueueCoverUploadIds(seed.storage, signedInUser, [queuedCover.id]);

	await withFakeIndexedDb(fake, async () => {
		await putCachedCovers(
			{ [queuedCover.id]: queuedCover.base64, [staleCover.id]: staleCover.base64 },
			{ persist: true }
		);
		let authenticated = false;
		const uploadedIds: string[] = [];

		const harness = await mountPageHarness({
			storageSeed: Object.fromEntries(seed.map.entries()),
			initialOnline: true,
			fetchImpl: async (input, init) => {
				const url = String(input);
				const method = init?.method ?? 'GET';
				if (url.startsWith('/api/auth') && method === 'GET' && !authenticated) {
					return Response.json(
						{ error: 'Authentication required', code: 'session_expired' },
						{ status: 401 }
					);
				}
				if (url === '/api/auth' && method === 'POST') {
					authenticated = true;
					return Response.json({ user: signedInUser });
				}
				if (url === '/api/state' && method === 'GET') {
					return new Response(
						JSON.stringify({
							state: serverState,
							userId: signedInUser.id,
							householdId: signedInUser.householdId
						}),
						{
							status: 200,
							headers: { 'content-type': 'application/json', etag: '"etag-401-cover-1"' }
						}
					);
				}
				if (url === '/api/recipe-covers/missing' && method === 'POST') {
					return Response.json({
						missing: uploadedIds.includes(queuedCover.id) ? [] : [queuedCover.id]
					});
				}
				if (url === '/api/recipe-covers' && method === 'POST') {
					const coverId = new Headers(init?.headers).get('x-flavorithm-cover-id') ?? '';
					uploadedIds.push(coverId);
					return Response.json({ image: `/api/recipe-covers/${coverId}` });
				}
				if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
					return Response.json({ connected: false, accounts: [], providers: [] });
				}
				return Response.json({});
			}
		});

		try {
			await flushAsync(60);
			assert.equal(harness.api.user?.id, signedInUser.id);
			assert.equal(harness.api.sessionExpired, true);
			assert.deepEqual(Array.from(harness.api.coverPendingIds), [queuedCover.id]);
			assert.equal(
				fake.store.has(queuedCover.id),
				true,
				'queued cover blob must survive 401 startup expiry'
			);
			assert.equal(
				fake.store.has(staleCover.id),
				false,
				'unqueued stale cover blob should be purged'
			);

			// Re-authenticate -> queued cover drains automatically.
			harness.api.authMode = 'login';
			harness.api.email = signedInUser.email;
			harness.api.password = 'valid password 123';
			await harness.api.authenticate({ preventDefault() {} } as unknown as SubmitEvent);
			await flushAsync(80);

			assert.equal(harness.api.sessionExpired, false);
			assert.deepEqual(uploadedIds, [queuedCover.id]);
			assert.deepEqual(Array.from(harness.api.coverPendingIds), []);
			assert.equal(fake.store.has(queuedCover.id), false);
		} finally {
			harness.cleanup();
		}
	});
});

test('HTTP 401 session expiry during /api/auth, /api/state, and uploadStagedCovers preserves queued IndexedDB blobs and drains after re-authentication', async () => {
	const fake = createFakeIndexedDb();
	const coverA = await makeJpegCover('#b45309');
	const coverB = await makeJpegCover('#15803d');
	const coverC = await makeJpegCover('#1d4ed8');
	const coverD = await makeJpegCover('#7c3aed');
	const signedInUser: User = {
		id: 'cook-401-covers',
		name: 'Jordan',
		email: 'jordan@example.test',
		householdId: 'home-401-covers'
	};
	const serverState = createNewUserState();
	serverState.recipes = [
		makeRecipe('r-401-a', coverA.path),
		makeRecipe('r-401-b', coverB.path),
		makeRecipe('r-401-c', coverC.path),
		makeRecipe('r-401-d', coverD.path)
	];

	await withFakeIndexedDb(fake, async () => {
		let authExpired = false;
		let stateExpired = false;
		let uploadExpired = false;
		const serverPresent = new Set<string>([coverA.id, coverB.id, coverC.id, coverD.id]);
		const uploadedIds = new Set<string>();
		let uploadRequestsDuring401 = 0;

		const harness = await mountPageHarness({
			fetchImpl: async (input, init) => {
				const url = String(input);
				const method = init?.method ?? 'GET';
				if (url.startsWith('/api/auth') && method === 'GET') {
					return Response.json({
						user: authExpired ? null : signedInUser,
						state: authExpired ? undefined : serverState,
						etag: '"etag-401-1"',
						authMode: 'local',
						loginUrl: null,
						logoutUrl: null
					});
				}
				if (url === '/api/auth' && method === 'POST') {
					authExpired = false;
					stateExpired = false;
					uploadExpired = false;
					return Response.json({ user: signedInUser });
				}
				if (url === '/api/state') {
					if (stateExpired) {
						return Response.json(
							{ error: 'Authentication required', code: 'session_expired' },
							{ status: 401 }
						);
					}
					return new Response(
						JSON.stringify({
							state: serverState,
							userId: signedInUser.id,
							householdId: signedInUser.householdId
						}),
						{
							status: 200,
							headers: { 'content-type': 'application/json', etag: '"etag-401-1"' }
						}
					);
				}
				if (url === '/api/recipe-covers/missing' && method === 'POST') {
					const parsed = JSON.parse(String(init?.body || '{}')) as { ids: string[] };
					return Response.json({ missing: parsed.ids.filter((id) => !serverPresent.has(id)) });
				}
				if (url === '/api/recipe-covers' && method === 'POST') {
					const coverId = new Headers(init?.headers).get('x-flavorithm-cover-id') ?? '';
					if (uploadExpired) {
						uploadRequestsDuring401 += 1;
						return Response.json(
							{ error: 'Authentication required', code: 'session_expired' },
							{ status: 401 }
						);
					}
					serverPresent.add(coverId);
					uploadedIds.add(coverId);
					return Response.json({ image: `/api/recipe-covers/${coverId}` });
				}
				if (url.startsWith('/api/connections') || url.startsWith('/api/models')) {
					return Response.json({ connected: false, accounts: [], providers: [] });
				}
				return Response.json({});
			}
		});

		try {
			await flushAsync(40);
			assert.equal(harness.api.user?.id, signedInUser.id);

			// 1. /api/auth expiry (refreshAuth returns user: null) preserves queued cover + IndexedDB blob.
			serverPresent.delete(coverA.id);
			await putCachedCovers({ [coverA.id]: coverA.base64 }, { persist: true });
			enqueueCoverUploadIds(harness.local.storage, signedInUser, [coverA.id]);
			authExpired = true;
			await harness.api.refreshAuth();
			await flushAsync(40);
			assert.equal(harness.api.sessionExpired, true);
			assert.deepEqual(readCoverUploadQueue(harness.local.storage, signedInUser).ids, [coverA.id]);
			assert.equal(fake.store.has(coverA.id), true);

			// Re-authenticate -> drains coverA.
			harness.api.authMode = 'login';
			harness.api.email = signedInUser.email;
			harness.api.password = 'valid password 123';
			await harness.api.authenticate({ preventDefault() {} } as unknown as SubmitEvent);
			await flushAsync(80);
			assert.equal(harness.api.sessionExpired, false);
			assert.equal(uploadedIds.has(coverA.id), true);
			assert.equal(fake.store.has(coverA.id), false);

			// 2. /api/state 401 expiry preserves queued coverB + IndexedDB blob.
			serverPresent.delete(coverB.id);
			await putCachedCovers({ [coverB.id]: coverB.base64 }, { persist: true });
			enqueueCoverUploadIds(harness.local.storage, signedInUser, [coverB.id]);
			stateExpired = true;
			harness.api.kitchen = {
				...harness.api.kitchen,
				pantry: [
					...harness.api.kitchen.pantry,
					{ id: 'p-401-state', name: 'Sea salt', quantity: 1, unit: 'tsp', category: 'Spices' }
				]
			};
			await flushAsync(20);
			await harness.api.retrySync();
			await flushAsync(40);
			assert.equal(harness.api.sessionExpired, true);
			assert.deepEqual(readCoverUploadQueue(harness.local.storage, signedInUser).ids, [coverB.id]);
			assert.equal(fake.store.has(coverB.id), true);

			// Re-authenticate -> drains coverB.
			harness.api.authMode = 'login';
			harness.api.email = signedInUser.email;
			harness.api.password = 'valid password 123';
			await harness.api.authenticate({ preventDefault() {} } as unknown as SubmitEvent);
			await flushAsync(80);
			assert.equal(harness.api.sessionExpired, false);
			assert.equal(uploadedIds.has(coverB.id), true);
			assert.equal(fake.store.has(coverB.id), false);

			// 3. uploadStagedCovers 401 expiry routes through handleSessionExpiryFailure,
			//    aborts remaining workers, retains unsent cover IDs + IndexedDB blobs, and drains after re-auth.
			serverPresent.delete(coverC.id);
			serverPresent.delete(coverD.id);
			await putCachedCovers(
				{ [coverC.id]: coverC.base64, [coverD.id]: coverD.base64 },
				{ persist: true }
			);
			uploadExpired = true;
			await harness.api.uploadStagedCovers([coverC.id, coverD.id]);
			await flushAsync(40);
			assert.ok(uploadRequestsDuring401 >= 1);
			assert.equal(harness.api.sessionExpired, true);
			assert.deepEqual(readCoverUploadQueue(harness.local.storage, signedInUser).ids, [
				coverC.id,
				coverD.id
			]);
			assert.deepEqual(Array.from(harness.api.coverPendingIds), [coverC.id, coverD.id]);
			assert.deepEqual(Array.from(harness.api.coverRestoreFailedIds), []);
			assert.equal(fake.store.has(coverC.id), true);
			assert.equal(fake.store.has(coverD.id), true);

			// Re-authenticate -> drains coverC and coverD.
			harness.api.authMode = 'login';
			harness.api.email = signedInUser.email;
			harness.api.password = 'valid password 123';
			await harness.api.authenticate({ preventDefault() {} } as unknown as SubmitEvent);
			await flushAsync(80);
			assert.equal(harness.api.sessionExpired, false);
			assert.equal(uploadedIds.has(coverC.id), true);
			assert.equal(uploadedIds.has(coverD.id), true);
			assert.deepEqual(Array.from(harness.api.coverPendingIds), []);
			assert.equal(fake.store.has(coverC.id), false);
			assert.equal(fake.store.has(coverD.id), false);
		} finally {
			harness.cleanup();
		}
	});
});

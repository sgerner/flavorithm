import { COVER_PATH, MAX_COVER_BYTES } from '#lib/domain.ts';
import { listAllQueuedCoverIds } from '#lib/offline-sync.ts';
import type { AppState } from '#lib/types.ts';

const COVER_CACHE_DB_NAME = 'flavorithm-cover-cache';
const COVER_CACHE_DB_VERSION = 1;
const COVER_CACHE_STORE_NAME = 'covers';
const COVER_PATH_PREFIX = '/api/recipe-covers/';
const COVER_ID_PATTERN = /^[a-f0-9]{64}$/;
const STRICT_BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_CACHED_COVER_TOTAL_BYTES = 50_000_000;
export const STAGED_COVER_PIN_MS = 7 * 24 * 60 * 60 * 1000;

type CachedCoverRecord = {
	id: string;
	base64: string;
	byteLength: number;
	updatedAt: number;
	pinnedUntil?: number;
};

type IdbRequestLike<T = unknown> = {
	result: T;
	onsuccess: ((event?: unknown) => void) | null;
	onerror: ((event?: unknown) => void) | null;
};

type IdbOpenRequestLike = IdbRequestLike<IdbDatabaseLike> & {
	onupgradeneeded: ((event?: unknown) => void) | null;
	onblocked: ((event?: unknown) => void) | null;
};

type IdbObjectStoreLike = {
	get(key: string): IdbRequestLike<unknown>;
	getAll(): IdbRequestLike<unknown>;
	put(value: CachedCoverRecord): IdbRequestLike<unknown>;
	delete(key: string): IdbRequestLike<unknown>;
	clear(): IdbRequestLike<unknown>;
};

type IdbTransactionLike = {
	objectStore(name: string): IdbObjectStoreLike;
	oncomplete: ((event?: unknown) => void) | null;
	onerror: ((event?: unknown) => void) | null;
	onabort: ((event?: unknown) => void) | null;
};

type IdbDatabaseLike = {
	objectStoreNames: { contains(name: string): boolean };
	createObjectStore(name: string, options: { keyPath: string }): unknown;
	transaction(name: string, mode: 'readonly' | 'readwrite'): IdbTransactionLike;
	close(): void;
	onversionchange: ((event?: unknown) => void) | null;
};

type IdbFactoryLike = {
	open(name: string, version?: number): IdbOpenRequestLike;
};

type CoverCacheStorageLike = {
	getItem(key: string): string | null;
	key(index: number): string | null;
	readonly length: number;
};

export type PutCachedCoverOptions = {
	persist?: boolean;
	pinnedUntil?: number;
};

const memoryCache = new Map<string, string>();
const inFlightFetches = new Map<string, Promise<boolean>>();
let dbPromise: Promise<IdbDatabaseLike | null> | null = null;

export function isValidCoverId(id: string): boolean {
	return typeof id === 'string' && COVER_ID_PATTERN.test(id);
}

export function extractCoverId(imagePath: string | null | undefined): string | null {
	if (typeof imagePath !== 'string' || !COVER_PATH.test(imagePath)) return null;
	return imagePath.slice(COVER_PATH_PREFIX.length);
}

export function collectReferencedCoverIds(
	state: Pick<AppState, 'recipes'> | null | undefined
): string[] {
	if (!state || !Array.isArray(state.recipes)) return [];
	const seen = new Set<string>();
	for (const recipe of state.recipes) {
		const id = extractCoverId(recipe?.image);
		if (id) seen.add(id);
	}
	return Array.from(seen);
}

export function bytesToBase64(bytes: Uint8Array): string {
	if (typeof Buffer !== 'undefined') {
		return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
	}
	let binary = '';
	const chunkSize = 0x8000;
	for (let offset = 0; offset < bytes.length; offset += chunkSize) {
		const slice = bytes.subarray(offset, offset + chunkSize);
		binary += String.fromCharCode(...slice);
	}
	return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array | null {
	if (
		typeof base64 !== 'string' ||
		base64.length === 0 ||
		base64.length % 4 !== 0 ||
		!STRICT_BASE64_PATTERN.test(base64)
	) {
		return null;
	}
	try {
		if (typeof Buffer !== 'undefined') {
			const buf = Buffer.from(base64, 'base64');
			return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
		}
		const binary = atob(base64);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i += 1) {
			bytes[i] = binary.charCodeAt(i);
		}
		return bytes;
	} catch {
		return null;
	}
}

export function isValidCoverBytes(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 4 &&
		bytes.byteLength <= MAX_COVER_BYTES &&
		bytes[0] === 0xff &&
		bytes[1] === 0xd8
	);
}

export function isValidCoverBase64(base64: string): boolean {
	if (
		typeof base64 !== 'string' ||
		base64.length === 0 ||
		base64.length > Math.ceil(MAX_COVER_BYTES / 3) * 4 + 4
	) {
		return false;
	}
	const bytes = base64ToBytes(base64);
	return bytes !== null && isValidCoverBytes(bytes);
}

export function coverBase64ToDataUrl(base64: string): string {
	return `data:image/jpeg;base64,${base64}`;
}

export function hasIndexedDbCoverCache(): boolean {
	const idb = (globalThis as { indexedDB?: IdbFactoryLike }).indexedDB;
	return Boolean(idb && typeof idb.open === 'function');
}

function openCoverCacheDb(): Promise<IdbDatabaseLike | null> {
	const idb = (globalThis as { indexedDB?: IdbFactoryLike }).indexedDB;
	if (!idb || typeof idb.open !== 'function') return Promise.resolve(null);
	if (dbPromise) return dbPromise;
	dbPromise = new Promise<IdbDatabaseLike | null>((resolve) => {
		try {
			const request = idb.open(COVER_CACHE_DB_NAME, COVER_CACHE_DB_VERSION);
			request.onupgradeneeded = () => {
				const db = request.result;
				if (!db.objectStoreNames.contains(COVER_CACHE_STORE_NAME)) {
					db.createObjectStore(COVER_CACHE_STORE_NAME, { keyPath: 'id' });
				}
			};
			request.onsuccess = () => {
				const db = request.result;
				db.onversionchange = () => {
					db.close();
					dbPromise = null;
				};
				resolve(db);
			};
			request.onerror = () => {
				dbPromise = null;
				resolve(null);
			};
			request.onblocked = () => {
				dbPromise = null;
				resolve(null);
			};
		} catch {
			dbPromise = null;
			resolve(null);
		}
	});
	return dbPromise;
}

function runIdbRequest<T>(request: IdbRequestLike<T>): Promise<T | undefined> {
	return new Promise((resolve) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => resolve(undefined);
	});
}

function waitForTransaction(tx: IdbTransactionLike): Promise<boolean> {
	return new Promise((resolve) => {
		tx.oncomplete = () => resolve(true);
		tx.onerror = () => resolve(false);
		tx.onabort = () => resolve(false);
	});
}

function normalizePinnedUntil(value: number | undefined): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

async function pruneOverflow(db: IdbDatabaseLike): Promise<void> {
	try {
		const tx = db.transaction(COVER_CACHE_STORE_NAME, 'readwrite');
		const store = tx.objectStore(COVER_CACHE_STORE_NAME);
		const all = (await runIdbRequest(store.getAll())) as CachedCoverRecord[] | undefined;
		if (!Array.isArray(all) || all.length === 0) return;
		let totalBytes = 0;
		for (const item of all) {
			totalBytes += typeof item.byteLength === 'number' ? item.byteLength : 0;
		}
		if (totalBytes <= MAX_CACHED_COVER_TOTAL_BYTES) return;
		const protectedIds = getProtectedQueuedCoverIds();
		const now = Date.now();
		const evictable = all
			.filter((item) => !(typeof item.pinnedUntil === 'number' && item.pinnedUntil > now))
			.sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
		for (const item of evictable) {
			if (totalBytes <= MAX_CACHED_COVER_TOTAL_BYTES) break;
			if (protectedIds.has(item.id)) continue;
			store.delete(item.id);
			memoryCache.delete(item.id);
			totalBytes -= typeof item.byteLength === 'number' ? item.byteLength : 0;
		}
		await waitForTransaction(tx);
	} catch {
		// Best-effort pruning; ignore quota/transaction errors.
	}
}

function getProtectedQueuedCoverIds(): Set<string> {
	try {
		const storage = (globalThis as unknown as { localStorage?: CoverCacheStorageLike })
			.localStorage;
		return listAllQueuedCoverIds(storage);
	} catch {
		return new Set<string>();
	}
}

export function getCachedCoverSync(id: string): string | null {
	if (!isValidCoverId(id)) return null;
	return memoryCache.get(id) ?? null;
}

export async function getCachedCover(id: string): Promise<string | null> {
	if (!isValidCoverId(id)) return null;
	const inMemory = memoryCache.get(id);
	if (inMemory) return inMemory;
	const db = await openCoverCacheDb();
	if (!db) return null;
	try {
		const tx = db.transaction(COVER_CACHE_STORE_NAME, 'readonly');
		const store = tx.objectStore(COVER_CACHE_STORE_NAME);
		const record = (await runIdbRequest(store.get(id))) as CachedCoverRecord | undefined;
		if (record && typeof record.base64 === 'string' && isValidCoverBase64(record.base64)) {
			memoryCache.set(id, record.base64);
			return record.base64;
		}
	} catch {
		// Ignore IndexedDB read errors in restricted environments.
	}
	return null;
}

export async function getCachedCovers(ids: readonly string[]): Promise<Record<string, string>> {
	const result: Record<string, string> = {};
	const missingFromMemory: string[] = [];
	const seen = new Set<string>();
	for (const id of ids) {
		if (!isValidCoverId(id) || seen.has(id)) continue;
		seen.add(id);
		const inMemory = memoryCache.get(id);
		if (inMemory) {
			result[id] = inMemory;
		} else {
			missingFromMemory.push(id);
		}
	}
	if (missingFromMemory.length === 0) return result;
	const db = await openCoverCacheDb();
	if (!db) return result;
	try {
		const tx = db.transaction(COVER_CACHE_STORE_NAME, 'readonly');
		const store = tx.objectStore(COVER_CACHE_STORE_NAME);
		const lookups = await Promise.all(
			missingFromMemory.map(async (id) => {
				const record = (await runIdbRequest(store.get(id))) as CachedCoverRecord | undefined;
				return { id, record };
			})
		);
		for (const { id, record } of lookups) {
			if (record && typeof record.base64 === 'string' && isValidCoverBase64(record.base64)) {
				memoryCache.set(id, record.base64);
				result[id] = record.base64;
			}
		}
	} catch {
		// Ignore IndexedDB read errors.
	}
	return result;
}

export async function putCachedCover(
	id: string,
	base64: string,
	options?: PutCachedCoverOptions
): Promise<boolean> {
	if (!isValidCoverId(id)) return false;
	const bytes = base64ToBytes(base64);
	if (!bytes || !isValidCoverBytes(bytes)) return false;
	memoryCache.set(id, base64);
	if (!options?.persist) return true;
	const db = await openCoverCacheDb();
	if (!db) return true;
	const pinnedUntil = normalizePinnedUntil(options?.pinnedUntil);
	try {
		const tx = db.transaction(COVER_CACHE_STORE_NAME, 'readwrite');
		const store = tx.objectStore(COVER_CACHE_STORE_NAME);
		const record: CachedCoverRecord = {
			id,
			base64,
			byteLength: bytes.byteLength,
			updatedAt: Date.now(),
			...(pinnedUntil !== undefined ? { pinnedUntil } : {})
		};
		store.put(record);
		const ok = await waitForTransaction(tx);
		if (ok) {
			void pruneOverflow(db);
		}
		return ok;
	} catch {
		return true;
	}
}

export async function putCachedCoverBytes(
	id: string,
	bytes: Uint8Array,
	options?: PutCachedCoverOptions
): Promise<boolean> {
	if (!isValidCoverId(id) || !isValidCoverBytes(bytes)) return false;
	return putCachedCover(id, bytesToBase64(bytes), options);
}

export async function putCachedCovers(
	covers: Record<string, string>,
	options?: PutCachedCoverOptions
): Promise<number> {
	const entries: CachedCoverRecord[] = [];
	const now = Date.now();
	const pinnedUntil = normalizePinnedUntil(options?.pinnedUntil);
	for (const [id, base64] of Object.entries(covers)) {
		if (!isValidCoverId(id)) continue;
		const bytes = base64ToBytes(base64);
		if (!bytes || !isValidCoverBytes(bytes)) continue;
		memoryCache.set(id, base64);
		entries.push({
			id,
			base64,
			byteLength: bytes.byteLength,
			updatedAt: now,
			...(pinnedUntil !== undefined ? { pinnedUntil } : {})
		});
	}
	if (entries.length === 0) return 0;
	if (!options?.persist) return entries.length;
	const db = await openCoverCacheDb();
	if (!db) return entries.length;
	try {
		const tx = db.transaction(COVER_CACHE_STORE_NAME, 'readwrite');
		const store = tx.objectStore(COVER_CACHE_STORE_NAME);
		for (const entry of entries) {
			store.put(entry);
		}
		const ok = await waitForTransaction(tx);
		if (ok) {
			void pruneOverflow(db);
		}
	} catch {
		// In-memory cache already updated.
	}
	return entries.length;
}

export async function unpinCachedCovers(ids: readonly string[]): Promise<void> {
	const validIds = Array.from(new Set(ids.filter((id) => isValidCoverId(id))));
	if (validIds.length === 0) return;
	const db = await openCoverCacheDb();
	if (!db) return;
	try {
		const tx = db.transaction(COVER_CACHE_STORE_NAME, 'readwrite');
		const store = tx.objectStore(COVER_CACHE_STORE_NAME);
		const lookups = await Promise.all(
			validIds.map(async (id) => {
				const record = (await runIdbRequest(store.get(id))) as CachedCoverRecord | undefined;
				return { id, record };
			})
		);
		let updated = false;
		for (const { record } of lookups) {
			if (record && record.pinnedUntil !== undefined) {
				const { pinnedUntil: _ignored, ...rest } = record;
				store.put(rest);
				updated = true;
			}
		}
		if (updated) {
			await waitForTransaction(tx);
		}
	} catch {
		// Best-effort unpin; ignore IndexedDB errors.
	}
}

export async function deleteCachedCover(id: string): Promise<void> {
	if (!isValidCoverId(id)) return;
	memoryCache.delete(id);
	const db = await openCoverCacheDb();
	if (!db) return;
	try {
		const tx = db.transaction(COVER_CACHE_STORE_NAME, 'readwrite');
		tx.objectStore(COVER_CACHE_STORE_NAME).delete(id);
		await waitForTransaction(tx);
	} catch {
		// Ignore IndexedDB delete errors.
	}
}

/** Delete staged bytes while keeping any live-session memory copy available. */
export async function deletePersistedCachedCover(id: string): Promise<void> {
	if (!isValidCoverId(id)) return;
	const db = await openCoverCacheDb();
	if (!db) return;
	try {
		const tx = db.transaction(COVER_CACHE_STORE_NAME, 'readwrite');
		tx.objectStore(COVER_CACHE_STORE_NAME).delete(id);
		await waitForTransaction(tx);
	} catch {
		// Ignore IndexedDB delete errors.
	}
}

export async function deletePersistedCachedCovers(ids: readonly string[]): Promise<void> {
	await Promise.all(ids.map((id) => deletePersistedCachedCover(id)));
}

export function clearMemoryCachedCovers(): void {
	memoryCache.clear();
}

export async function clearPersistedCachedCovers(): Promise<void> {
	const db = await openCoverCacheDb();
	if (!db) return;
	try {
		const tx = db.transaction(COVER_CACHE_STORE_NAME, 'readwrite');
		tx.objectStore(COVER_CACHE_STORE_NAME).clear();
		await waitForTransaction(tx);
	} catch {
		// Ignore IndexedDB clear errors.
	}
}

export async function clearCachedCovers(): Promise<void> {
	clearMemoryCachedCovers();
	inFlightFetches.clear();
	await clearPersistedCachedCovers();
}

export async function clearCachedCoversExcept(ids: readonly string[]): Promise<void> {
	const retainedIds = new Set(ids.filter((id) => isValidCoverId(id)));
	for (const id of memoryCache.keys()) {
		if (!retainedIds.has(id)) memoryCache.delete(id);
	}
	inFlightFetches.clear();
	const db = await openCoverCacheDb();
	if (!db) return;
	try {
		const tx = db.transaction(COVER_CACHE_STORE_NAME, 'readwrite');
		const store = tx.objectStore(COVER_CACHE_STORE_NAME);
		const records = (await runIdbRequest(store.getAll())) as CachedCoverRecord[] | undefined;
		if (Array.isArray(records)) {
			for (const record of records) {
				if (!retainedIds.has(record.id)) store.delete(record.id);
			}
		}
		await waitForTransaction(tx);
	} catch {
		// Ignore IndexedDB errors in restricted browsers.
	}
}

export function clearMemoryCoverCacheForTests(): void {
	memoryCache.clear();
	inFlightFetches.clear();
	dbPromise = null;
}

/** Fetch an authenticated cover into the session memory cache without persisting server bytes. */
export async function cacheCoverFromUrl(
	id: string,
	options?: { fetchImpl?: typeof fetch; signal?: AbortSignal }
): Promise<boolean> {
	if (!isValidCoverId(id)) return false;
	if (memoryCache.has(id)) return true;
	const existing = await getCachedCover(id);
	if (existing) return true;
	const fetchFn = options?.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
	if (!fetchFn) return false;

	const pending = inFlightFetches.get(id);
	if (pending) return pending;

	const task = (async () => {
		try {
			const response = await fetchFn(`${COVER_PATH_PREFIX}${id}`, {
				credentials: 'same-origin',
				signal: options?.signal
			});
			if (!response.ok) return false;
			const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
			if (contentType && !contentType.startsWith('image/jpeg')) return false;
			const bytes = new Uint8Array(await response.arrayBuffer());
			if (!isValidCoverBytes(bytes)) return false;
			return await putCachedCoverBytes(id, bytes);
		} catch {
			return false;
		} finally {
			inFlightFetches.delete(id);
		}
	})();

	inFlightFetches.set(id, task);
	return task;
}

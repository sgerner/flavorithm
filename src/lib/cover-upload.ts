import { COVER_PATH, MAX_COVER_BYTES } from '#lib/domain.ts';
import {
	cacheCoverFromUrl,
	extractCoverId,
	hasIndexedDbCoverCache,
	putCachedCoverBytes
} from '#lib/cover-cache.ts';

export { COVER_PATH, MAX_COVER_BYTES };
export const COVER_ID_HEADER = 'X-Flavorithm-Cover-Id';
export const MAX_AI_PHOTO_INPUT_BYTES = 20_000_000;
export const MAX_AI_PHOTO_EDGE = 1600;
export const MAX_AI_PHOTO_BYTES = 1_500_000;
export const MAX_AI_PHOTO_DATA_URL_LENGTH = 2_000_000;
export const MAX_PHOTO_PREVIEW_EDGE = 192;
export const MAX_PHOTO_PREVIEW_BYTES = 100_000;
export const MAX_PHOTO_PREVIEW_DATA_URL_LENGTH = 150_000;

const SUPPORTED_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const JPEG_QUALITIES = [0.85, 0.7, 0.5, 0.3];

function throwIfAborted(signal?: AbortSignal) {
	if (signal?.aborted) {
		throw new DOMException('Photo preparation aborted.', 'AbortError');
	}
}

async function drawPhotoCanvas(
	file: File,
	maxInputBytes: number,
	maxInputLabel: string,
	maxEdge: number,
	unsupportedMessage = 'Choose a JPG, PNG, or WebP photo.',
	signal?: AbortSignal
): Promise<HTMLCanvasElement> {
	if (!SUPPORTED_PHOTO_TYPES.includes((file.type ?? '').toLowerCase())) {
		throw new Error(unsupportedMessage);
	}
	if (file.size > maxInputBytes) {
		throw new Error(`Choose a photo under ${maxInputLabel}.`);
	}
	throwIfAborted(signal);
	let bitmap: ImageBitmap;
	try {
		bitmap = await createImageBitmap(file);
	} catch {
		throwIfAborted(signal);
		throw new Error('Could not read that photo. Try another file.');
	}
	try {
		throwIfAborted(signal);
		if (bitmap.width <= 0 || bitmap.height <= 0) {
			throw new Error('Could not read that photo. Try another file.');
		}
		const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
		const canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext('2d');
		if (!context) throw new Error('Could not prepare this photo.');
		context.fillStyle = '#fff';
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return canvas;
	} finally {
		bitmap.close();
	}
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
	return new Promise((resolve, reject) => {
		try {
			canvas.toBlob(resolve, 'image/jpeg', quality);
		} catch {
			reject(new Error('Could not prepare this photo.'));
		}
	});
}

function blobToDataUrl(blob: Blob, signal?: AbortSignal): Promise<string> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException('Photo preparation aborted.', 'AbortError'));
			return;
		}
		let reader: FileReader | undefined;
		const cleanup = () => signal?.removeEventListener('abort', onAbort);
		const fail = () => {
			cleanup();
			reject(new Error('Could not read that photo. Try another file.'));
		};
		const onAbort = () => {
			cleanup();
			try {
				reader?.abort();
			} catch {
				// Ignore abort errors on inactive readers.
			}
			reject(new DOMException('Photo preparation aborted.', 'AbortError'));
		};
		try {
			reader = new FileReader();
		} catch {
			fail();
			return;
		}
		signal?.addEventListener('abort', onAbort, { once: true });
		reader.onload = () => {
			if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
				cleanup();
				resolve(reader.result);
			} else {
				fail();
			}
		};
		reader.onerror = fail;
		reader.onabort = () => {
			if (signal?.aborted) {
				cleanup();
				reject(new DOMException('Photo preparation aborted.', 'AbortError'));
			} else {
				fail();
			}
		};
		try {
			reader.readAsDataURL(blob.type ? blob : new Blob([blob], { type: 'image/jpeg' }));
		} catch {
			fail();
		}
	});
}

function dataUrlToFile(dataUrl: string): File {
	if (!dataUrl || dataUrl.length > MAX_AI_PHOTO_DATA_URL_LENGTH || !dataUrl.startsWith('data:')) {
		throw new Error('Could not read that photo. Try another file.');
	}
	const comma = dataUrl.indexOf(',');
	if (comma < 0) {
		throw new Error('Could not read that photo. Try another file.');
	}
	const headerParts = dataUrl
		.slice(5, comma)
		.split(';')
		.map((part) => part.trim().toLowerCase())
		.filter(Boolean);
	const mimeType = headerParts[0] && !headerParts[0].includes('=') ? headerParts[0] : '';
	if (!SUPPORTED_PHOTO_TYPES.includes(mimeType)) {
		throw new Error('Choose a JPG, PNG, or WebP photo.');
	}
	if (!headerParts.includes('base64')) {
		throw new Error('Could not read that photo. Try another file.');
	}
	let binary: string;
	try {
		binary = atob(dataUrl.slice(comma + 1).replace(/\s+/g, ''));
	} catch {
		throw new Error('Could not read that photo. Try another file.');
	}
	if (!binary.length) {
		throw new Error('Could not read that photo. Try another file.');
	}
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return new File([bytes], 'recipe-cover.jpg', { type: mimeType });
}

export const COVER_UPLOAD_TIMEOUT_MS = 20_000;

export function createCoverAbortController(): AbortController {
	return new AbortController();
}

function createAbortError(message: string): Error {
	if (typeof DOMException !== 'undefined') {
		return new DOMException(message, 'AbortError');
	}
	const error = new Error(message);
	error.name = 'AbortError';
	return error;
}

export function isCoverUploadAbortError(cause: unknown): boolean {
	return Boolean(
		cause &&
		typeof cause === 'object' &&
		'name' in cause &&
		(cause as { name?: unknown }).name === 'AbortError'
	);
}

function mapCoverUploadStatusError(status: number): string {
	if (status === 401 || status === 403) {
		return 'Sign in to upload a cover photo.';
	}
	if (status === 413) {
		return 'Cover photo is too large. Try a smaller photo.';
	}
	if (status === 429) {
		return 'Too many cover uploads right now. Wait a moment and try again.';
	}
	if (status === 502 || status === 503 || status === 504) {
		return 'Cover upload failed because the server is temporarily unavailable. Try again in a moment.';
	}
	return 'Could not upload the cover photo.';
}

/** Upload a prepared JPEG cover blob with a 20-second timeout, caller AbortSignal, and safe error mapping. */
export async function uploadCoverBlob(
	body: Blob,
	options?: {
		signal?: AbortSignal;
		timeoutMs?: number;
		fetchImpl?: typeof fetch;
		headers?: HeadersInit;
		coverId?: string;
	}
): Promise<string> {
	const callerSignal = options?.signal;
	if (callerSignal?.aborted) {
		throw createAbortError('Cover upload cancelled.');
	}
	const timeoutMs = options?.timeoutMs ?? COVER_UPLOAD_TIMEOUT_MS;
	const fetchFn = options?.fetchImpl ?? fetch;
	const requestController = new AbortController();
	let timedOut = false;
	const onCallerAbort = () => {
		requestController.abort();
	};
	callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
	const timer =
		timeoutMs > 0
			? setTimeout(() => {
					timedOut = true;
					requestController.abort();
				}, timeoutMs)
			: undefined;

	const requestHeaders: Record<string, string> = { 'Content-Type': 'image/jpeg' };
	if (options?.headers) {
		const extra = new Headers(options.headers);
		extra.forEach((value, key) => {
			requestHeaders[key] = value;
		});
	}
	if (options?.coverId) {
		requestHeaders[COVER_ID_HEADER] = options.coverId;
	}

	let response: Response;
	try {
		response = await fetchFn('/api/recipe-covers', {
			method: 'POST',
			headers: requestHeaders,
			body,
			signal: requestController.signal
		});
	} catch (cause) {
		if (callerSignal?.aborted) {
			throw createAbortError('Cover upload cancelled.');
		}
		if (timedOut) {
			throw new Error('Uploading the cover photo timed out. Check your connection and try again.');
		}
		throw cause;
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		callerSignal?.removeEventListener('abort', onCallerAbort);
	}

	if (callerSignal?.aborted) {
		throw createAbortError('Cover upload cancelled.');
	}

	const result = (await response.json().catch(() => null)) as {
		image?: unknown;
		error?: unknown;
		code?: unknown;
	} | null;

	if (!response.ok) {
		const message =
			typeof result?.error === 'string' && result.error.trim()
				? result.error.trim()
				: mapCoverUploadStatusError(response.status);
		throw Object.assign(new Error(message), {
			status: response.status,
			...(typeof result?.code === 'string' ? { code: result.code } : {})
		});
	}

	if (typeof result?.image !== 'string' || !COVER_PATH.test(result.image)) {
		throw new Error('Could not upload the cover photo.');
	}

	const uploadedId = extractCoverId(result.image);
	if (uploadedId && hasIndexedDbCoverCache()) {
		if (
			options?.coverId &&
			options.coverId === uploadedId &&
			typeof body.arrayBuffer === 'function'
		) {
			void body
				.arrayBuffer()
				.then((buffer) => putCachedCoverBytes(uploadedId, new Uint8Array(buffer)))
				.catch(() => {});
		} else if (!options?.fetchImpl) {
			void cacheCoverFromUrl(uploadedId);
		}
	}

	return result.image;
}

/** Decode and redraw to bound storage, correct orientation, and discard camera metadata. */
export async function prepareCover(file: File, signal?: AbortSignal): Promise<Blob> {
	const canvas = await drawPhotoCanvas(
		file,
		10_000_000,
		'10 MB',
		1200,
		'Choose a JPG, PNG, or WebP photo.',
		signal
	);
	for (const quality of JPEG_QUALITIES) {
		throwIfAborted(signal);
		const blob = await canvasToJpeg(canvas, quality);
		throwIfAborted(signal);
		if (blob && blob.size <= MAX_COVER_BYTES) return blob;
	}
	throw new Error('This photo is too detailed. Try a smaller photo.');
}

/** Re-encode an attached import photo data URL into a 1200px JPEG cover blob under MAX_COVER_BYTES. */
export async function prepareCoverFromDataUrl(
	dataUrl: string,
	signal?: AbortSignal
): Promise<Blob> {
	throwIfAborted(signal);
	return prepareCover(dataUrlToFile(dataUrl), signal);
}

/** Resize and compress a photo for AI vision or recipe capture into a bounded JPEG data URL. */
export async function prepareAIPhoto(
	file: File,
	options?: { unsupportedMessage?: string; signal?: AbortSignal }
): Promise<string> {
	const canvas = await drawPhotoCanvas(
		file,
		MAX_AI_PHOTO_INPUT_BYTES,
		'20 MB',
		MAX_AI_PHOTO_EDGE,
		options?.unsupportedMessage,
		options?.signal
	);
	for (const quality of JPEG_QUALITIES) {
		throwIfAborted(options?.signal);
		const blob = await canvasToJpeg(canvas, quality);
		throwIfAborted(options?.signal);
		if (blob && blob.size < MAX_AI_PHOTO_BYTES) {
			const dataUrl = await blobToDataUrl(blob, options?.signal);
			if (dataUrl.length < MAX_AI_PHOTO_DATA_URL_LENGTH) return dataUrl;
		}
	}
	throw new Error('This photo is too detailed. Try a smaller photo.');
}

/** Resize and compress a staged photo into a CSP-safe JPEG data URL thumbnail. */
export async function preparePhotoPreview(
	file: File,
	options?: { signal?: AbortSignal }
): Promise<string> {
	const canvas = await drawPhotoCanvas(
		file,
		MAX_AI_PHOTO_INPUT_BYTES,
		'20 MB',
		MAX_PHOTO_PREVIEW_EDGE,
		undefined,
		options?.signal
	);
	for (const quality of JPEG_QUALITIES) {
		throwIfAborted(options?.signal);
		const blob = await canvasToJpeg(canvas, quality);
		throwIfAborted(options?.signal);
		if (blob && blob.size <= MAX_PHOTO_PREVIEW_BYTES) {
			const dataUrl = await blobToDataUrl(blob, options?.signal);
			if (dataUrl.length <= MAX_PHOTO_PREVIEW_DATA_URL_LENGTH) return dataUrl;
		}
	}
	throw new Error('This photo is too detailed. Try a smaller photo.');
}

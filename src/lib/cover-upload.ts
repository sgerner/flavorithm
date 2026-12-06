export const MAX_COVER_BYTES = 300_000;
export const COVER_PATH = /^\/api\/recipe-covers\/[a-f0-9]{64}$/;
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

/** Decode and redraw to bound storage, correct orientation, and discard camera metadata. */
export async function prepareCover(file: File): Promise<Blob> {
	const canvas = await drawPhotoCanvas(file, 10_000_000, '10 MB', 1200);
	for (const quality of JPEG_QUALITIES) {
		const blob = await canvasToJpeg(canvas, quality);
		if (blob && blob.size <= MAX_COVER_BYTES) return blob;
	}
	throw new Error('This photo is too detailed. Try a smaller photo.');
}

/** Re-encode an attached import photo data URL into a 1200px JPEG cover blob under MAX_COVER_BYTES. */
export async function prepareCoverFromDataUrl(dataUrl: string): Promise<Blob> {
	return prepareCover(dataUrlToFile(dataUrl));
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

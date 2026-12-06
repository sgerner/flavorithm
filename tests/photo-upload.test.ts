import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
	COVER_UPLOAD_TIMEOUT_MS,
	MAX_AI_PHOTO_BYTES,
	MAX_AI_PHOTO_DATA_URL_LENGTH,
	MAX_AI_PHOTO_EDGE,
	MAX_AI_PHOTO_INPUT_BYTES,
	MAX_COVER_BYTES,
	MAX_PHOTO_PREVIEW_BYTES,
	MAX_PHOTO_PREVIEW_DATA_URL_LENGTH,
	MAX_PHOTO_PREVIEW_EDGE,
	isCoverUploadAbortError,
	prepareAIPhoto,
	prepareCover,
	prepareCoverFromDataUrl,
	preparePhotoPreview,
	uploadCoverBlob
} from '../src/lib/cover-upload.ts';

type MockOptions = {
	bitmapWidth?: number;
	bitmapHeight?: number;
	decodeError?: Error;
	nullContext?: boolean;
	blobSizeForQuality?: (quality: number) => number | null;
	readerError?: boolean;
	onReadStart?: () => void;
};

function installPhotoMocks(t: TestContext, options: MockOptions = {}) {
	const state = {
		decodeCalls: 0,
		bitmapClosed: 0,
		readerAborted: 0,
		canvasWidth: 0,
		canvasHeight: 0,
		operations: [] as string[],
		qualities: [] as number[]
	};

	class MockFileReader {
		result: string | ArrayBuffer | null = null;
		onload: (() => void) | null = null;
		onerror: (() => void) | null = null;
		onabort: (() => void) | null = null;
		private aborted = false;

		abort() {
			this.aborted = true;
			state.readerAborted += 1;
			this.onabort?.();
		}

		readAsDataURL(blob: Blob) {
			options.onReadStart?.();
			if (this.aborted) return;
			if (options.readerError) {
				queueMicrotask(() => {
					if (!this.aborted) this.onerror?.();
				});
				return;
			}
			void blob.arrayBuffer().then((buffer) => {
				if (this.aborted) return;
				const type = blob.type || 'image/jpeg';
				this.result = `data:${type};base64,${Buffer.from(buffer).toString('base64')}`;
				this.onload?.();
			});
		}
	}

	const overrides: Record<string, unknown> = {
		createImageBitmap: async () => {
			state.decodeCalls += 1;
			if (options.decodeError) throw options.decodeError;
			return {
				width: options.bitmapWidth ?? 4032,
				height: options.bitmapHeight ?? 3024,
				close() {
					state.bitmapClosed += 1;
					state.operations.push('close');
				}
			};
		},
		document: {
			createElement(tag: string) {
				assert.equal(tag, 'canvas');
				const canvas = {
					width: 0,
					height: 0,
					getContext(kind: string) {
						assert.equal(kind, '2d');
						if (options.nullContext) return null;
						return {
							fillStyle: '',
							fillRect(x: number, y: number, w: number, h: number) {
								state.canvasWidth = canvas.width;
								state.canvasHeight = canvas.height;
								state.operations.push(`fill:${this.fillStyle}:${x},${y},${w},${h}`);
							},
							drawImage(_img: unknown, x: number, y: number, w: number, h: number) {
								state.operations.push(`draw:${x},${y},${w},${h}`);
							}
						};
					},
					toBlob(callback: (blob: Blob | null) => void, type: string, quality: number) {
						assert.equal(type, 'image/jpeg');
						state.qualities.push(quality);
						const size = options.blobSizeForQuality ? options.blobSizeForQuality(quality) : 128;
						queueMicrotask(() => {
							callback(size === null ? null : new Blob([new Uint8Array(size)], { type }));
						});
					}
				};
				return canvas;
			}
		},
		FileReader: MockFileReader
	};

	for (const [name, value] of Object.entries(overrides)) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, { configurable: true, value });
		t.after(() => {
			if (previous) Object.defineProperty(globalThis, name, previous);
			else Reflect.deleteProperty(globalThis, name);
		});
	}

	return state;
}

function fakeFile(size: number, type = 'image/jpeg', name = 'camera.jpg'): File {
	const file = new File(['x'], name, { type });
	Object.defineProperty(file, 'size', { value: size });
	return file;
}

test('prepareAIPhoto scales longest edge to 1600px, fills white background, avoids upscaling, and accepts up to 20 MB', async (t) => {
	const landscape = installPhotoMocks(t, { bitmapWidth: 4032, bitmapHeight: 3024 });
	const dataUrl = await prepareAIPhoto(
		fakeFile(MAX_AI_PHOTO_INPUT_BYTES, 'image/png', 'recipe.png')
	);
	assert.match(dataUrl, /^data:image\/jpeg;base64,/);
	assert.ok(dataUrl.length < MAX_AI_PHOTO_DATA_URL_LENGTH);
	assert.equal(landscape.canvasWidth, MAX_AI_PHOTO_EDGE);
	assert.equal(landscape.canvasHeight, 1200);
	assert.deepEqual(landscape.operations, [
		'fill:#fff:0,0,1600,1200',
		'draw:0,0,1600,1200',
		'close'
	]);
	assert.equal(landscape.bitmapClosed, 1);

	const portrait = installPhotoMocks(t, { bitmapWidth: 3024, bitmapHeight: 4032 });
	await prepareAIPhoto(fakeFile(8_500_000, 'image/webp', 'pantry.webp'));
	assert.equal(portrait.canvasWidth, 1200);
	assert.equal(portrait.canvasHeight, MAX_AI_PHOTO_EDGE);
	assert.equal(portrait.bitmapClosed, 1);

	const small = installPhotoMocks(t, { bitmapWidth: 900, bitmapHeight: 600 });
	await prepareAIPhoto(fakeFile(250_000, 'image/jpeg', 'small.jpg'));
	assert.equal(small.canvasWidth, 900);
	assert.equal(small.canvasHeight, 600);
	assert.equal(small.bitmapClosed, 1);
});

test('prepareAIPhoto enforces 20 MB input limit and rejects unsupported file formats before decoding', async (t) => {
	const state = installPhotoMocks(t);

	await assert.rejects(
		prepareAIPhoto(fakeFile(MAX_AI_PHOTO_INPUT_BYTES + 1, 'image/jpeg')),
		/Choose a photo under 20 MB\./
	);
	await assert.rejects(
		prepareAIPhoto(fakeFile(1_024, 'image/heic', 'IMG_0001.HEIC')),
		/Choose a JPG, PNG, or WebP photo\./
	);
	await assert.rejects(
		prepareAIPhoto(fakeFile(1_024, 'application/pdf', 'recipe.pdf'), {
			unsupportedMessage:
				'Choose a JPG, PNG, or WebP photo. For other files, paste their recipe text.'
		}),
		/paste their recipe text/
	);
	assert.equal(state.decodeCalls, 0);
});

test('prepareAIPhoto falls back to lower JPEG qualities to stay below 1.5 MB and 2 MB data URL limits', async (t) => {
	const fallback = installPhotoMocks(t, {
		blobSizeForQuality: (quality) => {
			if (quality === 0.85) return MAX_AI_PHOTO_BYTES; // 1.5 MB exact -> rejected (must be below 1.5 MB)
			if (quality === 0.7) return 1_499_995; // < 1.5 MB, but base64 data URL exceeds 2_000_000 chars
			if (quality === 0.5) return 420_000;
			return 200_000;
		}
	});
	const result = await prepareAIPhoto(fakeFile(12_000_000, 'image/jpeg'));
	assert.deepEqual(fallback.qualities, [0.85, 0.7, 0.5]);
	assert.ok(result.length < MAX_AI_PHOTO_DATA_URL_LENGTH);
	assert.equal(fallback.bitmapClosed, 1);

	const tooDetailed = installPhotoMocks(t, {
		blobSizeForQuality: () => MAX_AI_PHOTO_BYTES + 50_000
	});
	await assert.rejects(
		prepareAIPhoto(fakeFile(12_000_000, 'image/jpeg')),
		/This photo is too detailed\. Try a smaller photo\./
	);
	assert.deepEqual(tooDetailed.qualities, [0.85, 0.7, 0.5, 0.3]);
	assert.equal(tooDetailed.bitmapClosed, 1);
});

test('prepareAIPhoto catches decode, canvas, and FileReader errors and releases ImageBitmap', async (t) => {
	installPhotoMocks(t, { decodeError: new Error('EncodingError: cannot decode') });
	await assert.rejects(
		prepareAIPhoto(fakeFile(500_000, 'image/jpeg')),
		/Could not read that photo\. Try another file\./
	);

	const noContext = installPhotoMocks(t, { nullContext: true });
	await assert.rejects(
		prepareAIPhoto(fakeFile(500_000, 'image/jpeg')),
		/Could not prepare this photo\./
	);
	assert.equal(noContext.bitmapClosed, 1);

	const readerFailed = installPhotoMocks(t, { readerError: true });
	await assert.rejects(
		prepareAIPhoto(fakeFile(500_000, 'image/jpeg')),
		/Could not read that photo\. Try another file\./
	);
	assert.equal(readerFailed.bitmapClosed, 1);
});

test('prepareAIPhoto honors AbortSignal before decoding and during data URL encoding', async (t) => {
	const preAbortedState = installPhotoMocks(t);
	const preAborted = new AbortController();
	preAborted.abort();
	await assert.rejects(
		prepareAIPhoto(fakeFile(500_000, 'image/jpeg'), { signal: preAborted.signal }),
		(error: unknown) => error instanceof DOMException && error.name === 'AbortError'
	);
	assert.equal(preAbortedState.decodeCalls, 0);

	const controller = new AbortController();
	const midFlightState = installPhotoMocks(t, {
		onReadStart: () => controller.abort()
	});
	await assert.rejects(
		prepareAIPhoto(fakeFile(500_000, 'image/jpeg'), { signal: controller.signal }),
		(error: unknown) => error instanceof DOMException && error.name === 'AbortError'
	);
	assert.equal(midFlightState.bitmapClosed, 1);
	assert.equal(midFlightState.readerAborted, 1);
});

test('preparePhotoPreview encodes bounded CSP-safe JPEG data URLs, validates inputs, and honors AbortSignal', async (t) => {
	const landscape = installPhotoMocks(t, {
		bitmapWidth: 4032,
		bitmapHeight: 3024,
		blobSizeForQuality: (quality) => (quality > 0.7 ? MAX_PHOTO_PREVIEW_BYTES + 10 : 8_192)
	});
	const previewUrl = await preparePhotoPreview(fakeFile(4_000_000, 'image/png', 'pantry.png'));
	assert.match(previewUrl, /^data:image\/jpeg;base64,/);
	assert.ok(previewUrl.length <= MAX_PHOTO_PREVIEW_DATA_URL_LENGTH);
	assert.equal(landscape.canvasWidth, MAX_PHOTO_PREVIEW_EDGE);
	assert.equal(landscape.canvasHeight, 144);
	assert.deepEqual(landscape.qualities, [0.85, 0.7]);
	assert.equal(landscape.bitmapClosed, 1);

	const small = installPhotoMocks(t, { bitmapWidth: 96, bitmapHeight: 64 });
	await preparePhotoPreview(fakeFile(12_000, 'image/webp', 'tiny.webp'));
	assert.equal(small.canvasWidth, 96);
	assert.equal(small.canvasHeight, 64);
	assert.equal(small.bitmapClosed, 1);

	const invalid = installPhotoMocks(t);
	await assert.rejects(
		preparePhotoPreview(fakeFile(MAX_AI_PHOTO_INPUT_BYTES + 1, 'image/jpeg')),
		/Choose a photo under 20 MB\./
	);
	await assert.rejects(
		preparePhotoPreview({ name: 'stub.jpg' } as File),
		/Choose a JPG, PNG, or WebP photo\./
	);
	assert.equal(invalid.decodeCalls, 0);

	const controller = new AbortController();
	const abortedState = installPhotoMocks(t, {
		onReadStart: () => controller.abort()
	});
	await assert.rejects(
		preparePhotoPreview(fakeFile(250_000, 'image/jpeg'), { signal: controller.signal }),
		(error: unknown) => error instanceof DOMException && error.name === 'AbortError'
	);
	assert.equal(abortedState.bitmapClosed, 1);
	assert.equal(abortedState.readerAborted, 1);
});

test('prepareCover keeps existing 10 MB input limit, 1200px edge, and 300 KB output cap', async (t) => {
	const state = installPhotoMocks(t, {
		bitmapWidth: 2400,
		bitmapHeight: 1200,
		blobSizeForQuality: (quality) => (quality > 0.7 ? MAX_COVER_BYTES + 10 : MAX_COVER_BYTES)
	});
	await assert.rejects(
		prepareCover(fakeFile(10_000_001, 'image/jpeg')),
		/Choose a photo under 10 MB\./
	);
	assert.equal(state.decodeCalls, 0);

	const blob = await prepareCover(fakeFile(9_000_000, 'image/jpeg'));
	assert.equal(blob.size, MAX_COVER_BYTES);
	assert.equal(state.canvasWidth, 1200);
	assert.equal(state.canvasHeight, 600);
	assert.deepEqual(state.qualities, [0.85, 0.7]);
	assert.equal(state.bitmapClosed, 1);
});

test('prepareCoverFromDataUrl re-encodes attached import data URLs into 1200px JPEG blobs under 300 KB and rejects invalid payloads', async (t) => {
	const validPngDataUrl = `data:image/png;base64,${Buffer.from('fake-png-bytes').toString('base64')}`;
	const state = installPhotoMocks(t, {
		bitmapWidth: 1600,
		bitmapHeight: 1200,
		blobSizeForQuality: (quality) => (quality > 0.7 ? MAX_COVER_BYTES + 25 : 180_000)
	});

	const coverBlob = await prepareCoverFromDataUrl(validPngDataUrl);
	assert.equal(coverBlob.type, 'image/jpeg');
	assert.equal(coverBlob.size, 180_000);
	assert.equal(state.canvasWidth, 1200);
	assert.equal(state.canvasHeight, 900);
	assert.deepEqual(state.qualities, [0.85, 0.7]);
	assert.equal(state.bitmapClosed, 1);

	const invalidState = installPhotoMocks(t);
	await assert.rejects(
		prepareCoverFromDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='),
		/Choose a JPG, PNG, or WebP photo\./
	);
	for (const badDataUrl of [
		'',
		'https://images.example.com/photo.jpg',
		'data:image/jpeg;base64,',
		'data:image/jpeg;base64,not valid base64$$$',
		`data:image/jpeg;base64,${'A'.repeat(MAX_AI_PHOTO_DATA_URL_LENGTH)}`
	]) {
		await assert.rejects(
			prepareCoverFromDataUrl(badDataUrl),
			/Could not read that photo\. Try another file\./
		);
	}
	assert.equal(invalidState.decodeCalls, 0);
});

test('uploadCoverBlob enforces 20s timeout, honors caller AbortSignal, and maps HTML 413/502 responses without SyntaxError', async () => {
	assert.equal(COVER_UPLOAD_TIMEOUT_MS, 20_000);
	const validCoverPath = `/api/recipe-covers/${'b'.repeat(64)}`;
	const sampleBlob = new Blob(['jpeg-bytes'], { type: 'image/jpeg' });

	// 1. Valid upload returns validated cover path.
	const uploaded = await uploadCoverBlob(sampleBlob, {
		fetchImpl: async (input, init) => {
			assert.equal(input, '/api/recipe-covers');
			assert.equal(init?.method, 'POST');
			assert.ok(init?.signal instanceof AbortSignal);
			return new Response(JSON.stringify({ image: validCoverPath }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
	});
	assert.equal(uploaded, validCoverPath);

	// 2. HTML 413 and 502 proxy pages map to plain-language errors with zero SyntaxError text.
	for (const [status, html, pattern] of [
		[413, '<html><body><h1>413 Request Entity Too Large</h1></body></html>', /too large/i],
		[
			502,
			'<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head></html>',
			/temporarily unavailable/i
		]
	] as const) {
		await assert.rejects(
			uploadCoverBlob(sampleBlob, {
				fetchImpl: async () =>
					new Response(html, {
						status,
						headers: { 'content-type': 'text/html; charset=utf-8' }
					})
			}),
			(err: unknown) => {
				assert.ok(err instanceof Error);
				assert.doesNotMatch(err.message, /SyntaxError|Unexpected token/i);
				assert.match(err.message, pattern);
				return true;
			}
		);
	}

	// 3. Caller AbortSignal aborts in-flight fetch with AbortError.
	const callerController = new AbortController();
	let requestSignalAborted = false;
	const pendingAbort = uploadCoverBlob(sampleBlob, {
		signal: callerController.signal,
		fetchImpl: (_input, init) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => {
					requestSignalAborted = true;
					reject(new DOMException('The operation was aborted.', 'AbortError'));
				});
			})
	});
	callerController.abort();
	await assert.rejects(pendingAbort, (err: unknown) => {
		assert.equal(isCoverUploadAbortError(err), true);
		return true;
	});
	assert.equal(requestSignalAborted, true);

	// 4. Timeout aborts stalled upload and surfaces plain timeout message (not AbortError).
	await assert.rejects(
		uploadCoverBlob(sampleBlob, {
			timeoutMs: 25,
			fetchImpl: (_input, init) =>
				new Promise((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => {
						reject(new DOMException('The operation was aborted.', 'AbortError'));
					});
				})
		}),
		(err: unknown) => {
			assert.ok(err instanceof Error);
			assert.equal(isCoverUploadAbortError(err), false);
			assert.match(err.message, /timed out/i);
			return true;
		}
	);
});

import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { beforeEach, test } from 'node:test';
import type { User } from '../src/lib/types.ts';
import type { VoiceProvider } from '../src/lib/voice-config.ts';
import { makeMemoryStorage, mountReactiveScript } from './helpers/svelte-harness.ts';
process.env.FLAVORITHM_DB_PATH = ':memory:';
const {
	transcribeVoice,
	validateVoiceAudio,
	localWhisperUrl,
	probeLocalWhisper,
	resetLocalWhisperProbeCache
} = await import('../src/lib/server/voice.ts');
beforeEach(() => resetLocalWhisperProbeCache());
const {
	appendDictatedText,
	appendVoiceTranscript,
	isVoiceDialog,
	isVoiceTargetActive,
	parseQuickShoppingItems,
	pcmWav,
	planVoiceRetry,
	planVoiceStart,
	resolveClosedDialog,
	VoiceCapture
} = await import('../src/lib/voice-capture.ts');
const { MAX_WAV_BYTES, voiceProviders } = await import('../src/lib/voice-config.ts');
const route = await import('../src/routes/api/voice/+server.ts');
function form(provider = 'groq', model = 'whisper-large-v3-turbo') {
	const value = new FormData();
	value.set('provider', provider);
	value.set('model', model);
	value.set('apiKey', 'test-secret');
	value.set('language', 'en-US');
	value.set(
		'audio',
		new Blob([pcmWav(new Float32Array(1600).fill(0.2))], { type: 'audio/wav' }),
		'audio.wav'
	);
	return value;
}
test('PCM encoder and validator enforce mono 16kHz bounded audio, including corrupt chunk lengths', () => {
	const wav = pcmWav(new Float32Array([-2, 0, 2]));
	validateVoiceAudio(wav);
	const view = new DataView(wav.buffer);
	assert.equal(view.getInt16(44, true), -32768);
	assert.equal(view.getInt16(48, true), 32767);
	for (const index of [0, 4, 8, 16, 20, 22, 24, 28, 32, 34, 36, 40]) {
		const bad = wav.slice();
		bad[index] ^= 1;
		assert.throws(() => validateVoiceAudio(bad));
	}
	assert.throws(() => validateVoiceAudio(new Uint8Array(MAX_WAV_BYTES + 2)));
	assert.throws(() => validateVoiceAudio(pcmWav(new Float32Array())));
});
test('Groq uses only the fixed transcription endpoint, approved model and sanitized upload', async () => {
	const value = form();
	value.set('url', 'http://127.0.0.1/private');
	const result = await transcribeVoice(value, (async (input, init) => {
		assert.equal(String(input), 'https://api.groq.com/openai/v1/audio/transcriptions');
		assert.equal(init?.redirect, 'error');
		assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-secret');
		const body = init?.body as FormData;
		assert.equal(body.get('model'), 'whisper-large-v3-turbo');
		assert.equal(body.get('language'), 'en');
		assert.equal(body.has('url'), false);
		assert.equal((body.get('file') as File).name, 'recording.wav');
		return Response.json({ text: '  tomatoes and rice  ' });
	}) as typeof fetch);
	assert.equal(result.text, 'tomatoes and rice');
});
test('Deepgram sends binary WAV using Token auth and reads transcript', async () => {
	const result = await transcribeVoice(form('deepgram', 'nova-3'), (async (input, init) => {
		const url = new URL(String(input));
		assert.equal(url.origin, 'https://api.deepgram.com');
		assert.equal(url.pathname, '/v1/listen');
		assert.equal(url.searchParams.get('model'), 'nova-3');
		assert.equal(new Headers(init?.headers).get('authorization'), 'Token test-secret');
		assert.equal(new Headers(init?.headers).get('content-type'), 'audio/wav');
		assert.ok(init?.body instanceof Blob);
		return Response.json({
			results: { channels: [{ alternatives: [{ transcript: 'two onions' }] }] }
		});
	}) as typeof fetch);
	assert.equal(result.text, 'two onions');
});
test('local endpoint is operator configured; uses operator token rather than client credentials', async () => {
	const old = process.env.WHISPER_TRANSCRIPTION_URL,
		oldKey = process.env.WHISPER_API_KEY;
	try {
		delete process.env.WHISPER_TRANSCRIPTION_URL;
		await assert.rejects(transcribeVoice(form('local', ''), fetch), /not configured/);
		process.env.WHISPER_TRANSCRIPTION_URL = 'http://whisper:8080/inference';
		process.env.WHISPER_API_KEY = 'operator-secret';
		await transcribeVoice(form('local', ''), (async (input, init) => {
			assert.equal(String(input), 'http://whisper:8080/inference');
			assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer operator-secret');
			return Response.json({ text: 'one avocado' });
		}) as typeof fetch);
		process.env.WHISPER_TRANSCRIPTION_URL = 'file:///etc/passwd';
		assert.equal(localWhisperUrl(), null);
		process.env.WHISPER_TRANSCRIPTION_URL = 'https://user:pass@example.com';
		assert.equal(localWhisperUrl(), null);
	} finally {
		if (old === undefined) delete process.env.WHISPER_TRANSCRIPTION_URL;
		else process.env.WHISPER_TRANSCRIPTION_URL = old;
		if (oldKey === undefined) delete process.env.WHISPER_API_KEY;
		else process.env.WHISPER_API_KEY = oldKey;
	}
});
test('rejects missing keys, arbitrary models, malformed audio, empty transcripts and upstream failures without exposing secrets', async () => {
	const never = (async () => {
		throw new Error('must not call');
	}) as typeof fetch;
	for (const [name, value] of [
		['model', 'unapproved'],
		['apiKey', ''],
		['provider', 'http://localhost'],
		['language', '../bad']
	]) {
		const f = form();
		f.set(name, value);
		await assert.rejects(transcribeVoice(f, never));
	}
	const bad = form();
	bad.set('audio', new Blob(['bad']));
	await assert.rejects(transcribeVoice(bad, never));
	for (const status of [401, 402, 429, 500]) {
		await assert.rejects(
			transcribeVoice(
				form(),
				(async () => new Response('secret provider payload', { status })) as typeof fetch
			),
			(error: any) => {
				assert.doesNotMatch(error.message, /secret provider payload/);
				return true;
			}
		);
	}
	await assert.rejects(
		transcribeVoice(form(), (async () => Response.json({ text: '' })) as typeof fetch),
		/No speech/
	);
	await assert.rejects(
		transcribeVoice(form(), (async () => Response.json({ status: 'ok' })) as typeof fetch),
		/unexpected response/
	);
	await assert.rejects(
		transcribeVoice(form(), (async () => new Response('a'.repeat(256001))) as typeof fetch)
	);
});
function event(body: FormData, signedIn = true, origin = 'https://flavorithm.example') {
	return {
		request: new Request('https://flavorithm.example/api/voice', {
			method: 'POST',
			headers: { origin },
			body
		}),
		locals: { user: signedIn ? { id: 'voice-tester' } : null },
		fetch: (async () => Response.json({ text: 'hello' })) as typeof fetch
	} as any;
}
test('voice API enforces authentication, origin and streaming upload limit; never returns credentials', async () => {
	assert.equal((await route.POST(event(form(), false))).status, 401);
	assert.equal((await route.POST(event(form(), true, 'https://evil.example'))).status, 403);
	const response = await route.POST(event(form()));
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { text: 'hello' });
	assert.equal(response.headers.get('cache-control'), 'no-store');
	const largeEvent = event(form());
	largeEvent.request = new Request('https://flavorithm.example/api/voice', {
		method: 'POST',
		headers: {
			origin: 'https://flavorithm.example',
			'content-type': 'multipart/form-data; boundary=test'
		},
		body: new Uint8Array(MAX_WAV_BYTES + 20_000)
	});
	assert.equal((await route.POST(largeEvent)).status, 413);
	const availability = await route.GET({ locals: { user: { id: 'voice-tester' } } } as any);
	assert.deepEqual(Object.keys(await availability.json()), ['localAvailable']);
});
test('GET /api/voice probes /health and fallback transcription endpoint, rejecting network errors, auth/404, and 5xx', async () => {
	const oldUrl = process.env.WHISPER_TRANSCRIPTION_URL,
		oldKey = process.env.WHISPER_API_KEY;
	const getAvailability = async (fetcher: typeof fetch, signedIn = true) => {
		const response = await route.GET({
			locals: { user: signedIn ? { id: 'voice-tester' } : null },
			fetch: fetcher,
			request: new Request('https://flavorithm.example/api/voice')
		} as any);
		return { status: response.status, body: await response.json() };
	};
	try {
		const unauth = await getAvailability(fetch, false);
		assert.equal(unauth.status, 401);

		delete process.env.WHISPER_TRANSCRIPTION_URL;
		delete process.env.WHISPER_API_KEY;
		assert.deepEqual(
			(
				await getAvailability((async () => {
					throw new Error('must not probe unconfigured endpoint');
				}) as typeof fetch)
			).body,
			{ localAvailable: false }
		);

		process.env.WHISPER_TRANSCRIPTION_URL = 'http://flavorithm-whisper:8080/inference';
		process.env.WHISPER_API_KEY = 'probe-secret';
		const healthyCalls: string[] = [];
		assert.deepEqual(
			(
				await getAvailability((async (input, init) => {
					healthyCalls.push(String(input));
					assert.equal(init?.method, 'GET');
					assert.equal(init?.redirect, 'error');
					assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer probe-secret');
					return Response.json({ status: 'ok' });
				}) as typeof fetch)
			).body,
			{ localAvailable: true }
		);
		assert.deepEqual(healthyCalls, ['http://flavorithm-whisper:8080/health']);

		assert.deepEqual(
			(
				await getAvailability((async () => {
					throw new TypeError('fetch failed');
				}) as typeof fetch)
			).body,
			{ localAvailable: false }
		);

		for (const status of [500, 502, 503]) {
			const calls: string[] = [];
			assert.deepEqual(
				(
					await getAvailability((async (input) => {
						calls.push(String(input));
						return new Response('unhealthy', { status });
					}) as typeof fetch)
				).body,
				{ localAvailable: false }
			);
			assert.deepEqual(calls, ['http://flavorithm-whisper:8080/health']);
		}

		process.env.WHISPER_TRANSCRIPTION_URL = 'http://whisper:8000/v1/audio/transcriptions';
		for (const status of [200, 405]) {
			const calls: string[] = [];
			assert.deepEqual(
				(
					await getAvailability((async (input) => {
						calls.push(String(input));
						if (String(input).endsWith('/health'))
							return new Response('not found', { status: 404 });
						return new Response('', { status });
					}) as typeof fetch)
				).body,
				{ localAvailable: true }
			);
			assert.deepEqual(calls, [
				'http://whisper:8000/health',
				'http://whisper:8000/v1/audio/transcriptions'
			]);
		}

		for (const status of [401, 403, 404, 500, 502, 503]) {
			assert.deepEqual(
				(
					await getAvailability((async (input) => {
						if (String(input).endsWith('/health'))
							return new Response('not found', { status: 404 });
						return new Response('rejected', { status });
					}) as typeof fetch)
				).body,
				{ localAvailable: false }
			);
		}

		assert.deepEqual(
			(
				await getAvailability((async (input) => {
					if (String(input).endsWith('/health')) return new Response('not found', { status: 404 });
					throw new TypeError('connection reset');
				}) as typeof fetch)
			).body,
			{ localAvailable: false }
		);
	} finally {
		if (oldUrl === undefined) delete process.env.WHISPER_TRANSCRIPTION_URL;
		else process.env.WHISPER_TRANSCRIPTION_URL = oldUrl;
		if (oldKey === undefined) delete process.env.WHISPER_API_KEY;
		else process.env.WHISPER_API_KEY = oldKey;
	}
});
test('cancelling a pending microphone permission releases tracks and suppresses recording', async (t) => {
	let allow!: (stream: any) => void;
	let stopped = false;
	let recorderCreated = false;
	for (const [name, value] of Object.entries({
		navigator: {
			mediaDevices: {
				getUserMedia: () =>
					new Promise((resolve) => {
						allow = resolve;
					})
			}
		},
		MediaRecorder: class {
			constructor() {
				recorderCreated = true;
			}
		}
	})) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, { configurable: true, value });
		t.after(() => {
			if (previous) Object.defineProperty(globalThis, name, previous);
			else Reflect.deleteProperty(globalThis, name);
		});
	}

	const states: string[] = [];
	const capture = new VoiceCapture({
		state: (value) => states.push(value),
		text: () => assert.fail('late transcript'),
		error: () => assert.fail('late error')
	});
	const pending = capture.start({ provider: 'local', model: '', apiKey: '' });
	capture.cancel();
	allow({
		getTracks: () => [
			{
				stop: () => {
					stopped = true;
				}
			}
		]
	});
	await pending;
	assert.equal(stopped, true);
	assert.equal(recorderCreated, false);
	assert.deepEqual(states, ['idle']);
});

test('record/stop converts to WAV, uploads once, and cancellation suppresses a late result', async (t) => {
	let stopped = 0,
		uploads = 0;
	let resolveUpload!: (response: Response) => void;
	const overrides = {
		navigator: {
			language: 'en-US',
			mediaDevices: {
				getUserMedia: async () => ({
					getTracks: () => [
						{
							stop: () => {
								stopped++;
							}
						}
					]
				})
			}
		},
		MediaRecorder: class {
			state = 'inactive';
			mimeType = 'audio/webm';
			ondataavailable?: (event: any) => void;
			onstop?: () => void;
			static isTypeSupported() {
				return true;
			}
			start() {
				this.state = 'recording';
			}
			stop() {
				this.state = 'inactive';
				queueMicrotask(() => {
					this.ondataavailable?.({ data: new Blob(['fake encoded recording']) });
					this.onstop?.();
				});
			}
		},
		OfflineAudioContext: class {
			destination = {};
			async decodeAudioData() {
				return { duration: 0.1 };
			}
			createBufferSource() {
				return { buffer: null, connect() {}, start() {} };
			}
			async startRendering() {
				return { getChannelData: () => new Float32Array(1600) };
			}
		},
		fetch: async (_input: any, init: any) => {
			uploads++;
			assert.equal(_input, '/api/voice');
			validateVoiceAudio(new Uint8Array(await init.body.get('audio').arrayBuffer()));
			return new Promise<Response>((resolve) => {
				resolveUpload = resolve;
			});
		}
	};
	for (const [name, value] of Object.entries(overrides)) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, { configurable: true, value });
		t.after(() => {
			if (previous) Object.defineProperty(globalThis, name, previous);
			else Reflect.deleteProperty(globalThis, name);
		});
	}
	const text: string[] = [],
		states: string[] = [];
	const capture = new VoiceCapture({
		state: (value) => states.push(value),
		text: (value) => text.push(value),
		error: (message) => assert.fail(message)
	});
	await capture.start({ provider: 'groq', model: 'whisper-large-v3-turbo', apiKey: 'key' });
	assert.deepEqual(states, ['recording']);
	capture.stop();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(uploads, 1);
	assert.ok(stopped > 0);
	assert.equal(states.at(-1), 'transcribing');
	capture.cancel();
	resolveUpload(Response.json({ text: 'late carrots' }));
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(text.length, 0);
	assert.equal(states.at(-1), 'idle');
	const next = new VoiceCapture({
		state: (value) => states.push(value),
		text: (value) => text.push(value),
		error: (message) => assert.fail(message)
	});
	await next.start({ provider: 'local', model: '', apiKey: '' });
	next.stop();
	await new Promise((resolve) => setImmediate(resolve));
	resolveUpload(Response.json({ text: 'fresh carrots' }));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(text, ['fresh carrots']);
	assert.equal(uploads, 2);
	assert.equal(states.at(-1), 'idle');
});

test('isVoiceTargetActive tracks modal handoffs, reviewingDraft, shopping page navigation, and overlays', () => {
	assert.equal(isVoiceTargetActive('', { modal: 'import', page: 'discover' }), false);
	assert.equal(isVoiceTargetActive('import', { modal: 'import', page: 'discover' }), true);
	assert.equal(
		isVoiceTargetActive('import', { modal: 'import', page: 'discover', reviewingDraft: true }),
		false
	);
	assert.equal(
		isVoiceTargetActive('import', { modal: 'import', page: 'discover', reviewingDraft: false }),
		true
	);
	assert.equal(isVoiceTargetActive('import', { modal: '', page: 'discover' }), false);
	assert.equal(isVoiceTargetActive('import', { modal: 'pantry', page: 'discover' }), false);
	assert.equal(
		isVoiceTargetActive('import', { modal: 'import', page: 'discover', overlay: true }),
		false
	);

	assert.equal(isVoiceTargetActive('pantry', { modal: 'pantry', page: 'discover' }), true);
	assert.equal(isVoiceTargetActive('pantry', { modal: '', page: 'pantry' }), false);

	assert.equal(isVoiceTargetActive('shopping', { modal: '', page: 'shopping' }), true);
	assert.equal(isVoiceTargetActive('shopping', { modal: '', page: 'discover' }), false);
	assert.equal(isVoiceTargetActive('shopping', { modal: 'settings', page: 'shopping' }), false);
	assert.equal(isVoiceTargetActive('shopping', { modal: 'import', page: 'shopping' }), false);
	assert.equal(
		isVoiceTargetActive('shopping', { modal: '', page: 'shopping', overlay: true }),
		false
	);
});

test('appendVoiceTranscript merges transcripts cleanly without duplicate separators and enforces maxLength', () => {
	assert.equal(
		appendVoiceTranscript('', '  2 avocados, sourdough bread  '),
		'2 avocados, sourdough bread'
	);
	assert.equal(appendVoiceTranscript('milk', '2 avocados'), 'milk, 2 avocados');
	assert.equal(appendVoiceTranscript('milk, ', '2 avocados'), 'milk, 2 avocados');
	assert.equal(appendVoiceTranscript('milk;', '2 avocados'), 'milk, 2 avocados');
	assert.equal(appendVoiceTranscript('2 lemons.', 'olive oil.'), '2 lemons, olive oil.');
	assert.equal(appendVoiceTranscript('milk', '   '), 'milk');
	assert.equal(
		appendVoiceTranscript('Preheat oven to 400F.\n', 'Roast chickpeas 20 minutes.', '\n', 20_000),
		'Preheat oven to 400F.\nRoast chickpeas 20 minutes.'
	);
	assert.equal(appendVoiceTranscript('abcde', 'fghij', '\n', 8), 'abcde\nfg');
});

test('parseQuickShoppingItems splits voice lists, preserves commas in typed mode, and rejects zero quantities', () => {
	let seq = 0;
	const parsed = parseQuickShoppingItems(
		'200g pasta, 2 lemons; 1.5 kg potatoes\nand 2 cans of black beans, olive oil.',
		() => `item-${++seq}`
	);
	assert.deepEqual(parsed, {
		items: [
			{ id: 'item-1', name: 'pasta', quantity: 200, unit: 'g', checked: false },
			{ id: 'item-2', name: 'lemons', quantity: 2, unit: 'piece', checked: false },
			{ id: 'item-3', name: 'potatoes', quantity: 1.5, unit: 'kg', checked: false },
			{ id: 'item-4', name: 'black beans', quantity: 2, unit: 'cans', checked: false },
			{ id: 'item-5', name: 'olive oil', quantity: 1, unit: 'piece', checked: false }
		]
	});
	assert.deepEqual(parseQuickShoppingItems(' , ; \n '), { items: [] });
	assert.deepEqual(
		parseQuickShoppingItems('2% milk', () => 'milk-1'),
		{
			items: [{ id: 'milk-1', name: '2% milk', quantity: 1, unit: 'piece', checked: false }]
		}
	);

	// Typed quick-add (split: false) keeps commas/semicolons inside a single item name
	assert.deepEqual(
		parseQuickShoppingItems('chicken, boneless thighs', {
			split: false,
			createId: () => 'typed-1'
		}),
		{
			items: [
				{
					id: 'typed-1',
					name: 'chicken, boneless thighs',
					quantity: 1,
					unit: 'piece',
					checked: false
				}
			]
		}
	);
	assert.deepEqual(
		parseQuickShoppingItems('2 lbs chicken, boneless thighs', {
			split: false,
			createId: () => 'typed-2'
		}),
		{
			items: [
				{
					id: 'typed-2',
					name: 'chicken, boneless thighs',
					quantity: 2,
					unit: 'lbs',
					checked: false
				}
			]
		}
	);

	// Zero quantities return an actionable error in both voice and typed modes
	assert.deepEqual(parseQuickShoppingItems('0 lemons'), {
		items: [],
		error: 'Enter a quantity above zero.'
	});
	assert.deepEqual(parseQuickShoppingItems('0.0 kg potatoes', { split: false }), {
		items: [],
		error: 'Enter a quantity above zero.'
	});
	assert.deepEqual(parseQuickShoppingItems('2 lemons, 0 apples'), {
		items: [],
		error: 'Enter a quantity above zero.'
	});
});

test('failed uploads retain 16kHz WAV across 401/429/502/503/HTML/empty/malformed/network errors, surface readable messages, retry manually without re-encoding, and free memory on success/discard/cancel/new capture', async (t) => {
	let stoppedTracks = 0;
	let decodeCalls = 0;
	let nextResponse: () => Promise<Response> = async () =>
		Response.json(
			{ error: 'The voice service rejected its API key. Check Voice input in Settings.' },
			{ status: 401 }
		);
	const sentUploads: { provider: string; apiKey: string; wavBytes: Uint8Array }[] = [];
	const overrides = {
		navigator: {
			language: 'en-US',
			mediaDevices: {
				getUserMedia: async () => ({
					getTracks: () => [
						{
							stop: () => {
								stoppedTracks++;
							}
						}
					]
				})
			}
		},
		MediaRecorder: class {
			state = 'inactive';
			mimeType = 'audio/webm';
			ondataavailable?: (event: any) => void;
			onstop?: () => void;
			static isTypeSupported() {
				return true;
			}
			start() {
				this.state = 'recording';
			}
			stop() {
				this.state = 'inactive';
				queueMicrotask(() => {
					this.ondataavailable?.({ data: new Blob(['recorded-audio']) });
					this.onstop?.();
				});
			}
		},
		OfflineAudioContext: class {
			destination = {};
			async decodeAudioData() {
				decodeCalls++;
				return { duration: 0.1 };
			}
			createBufferSource() {
				return { buffer: null, connect() {}, start() {} };
			}
			async startRendering() {
				return { getChannelData: () => new Float32Array(1600).fill(0.25) };
			}
		},
		fetch: async (_input: any, init: any) => {
			const audio = init.body.get('audio') as File;
			const wavBytes = new Uint8Array(await audio.arrayBuffer());
			validateVoiceAudio(wavBytes);
			sentUploads.push({
				provider: String(init.body.get('provider')),
				apiKey: String(init.body.get('apiKey')),
				wavBytes
			});
			return nextResponse();
		}
	};
	for (const [name, value] of Object.entries(overrides)) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, { configurable: true, value });
		t.after(() => {
			if (previous) Object.defineProperty(globalThis, name, previous);
			else Reflect.deleteProperty(globalThis, name);
		});
	}

	const states: string[] = [];
	const transcripts: string[] = [];
	const errors: string[] = [];
	const retainedFlags: boolean[] = [];
	let resolveIdle: (() => void) | undefined;
	const waitForIdle = () =>
		new Promise<void>((resolve) => {
			resolveIdle = resolve;
		});
	const capture = new VoiceCapture({
		state: (value) => {
			states.push(value);
			if (value === 'idle') {
				resolveIdle?.();
				resolveIdle = undefined;
			}
		},
		text: (value) => transcripts.push(value),
		error: (value) => errors.push(value),
		retained: (value) => retainedFlags.push(value)
	});

	// Initial recording fails with 401
	await capture.start({ provider: 'groq', model: 'whisper-large-v3-turbo', apiKey: 'bad-key' });
	const firstIdle = waitForIdle();
	capture.stop();
	await firstIdle;
	assert.equal(stoppedTracks, 1);
	assert.equal(decodeCalls, 1);
	assert.equal(capture.hasRetainedAudio, true);
	assert.equal(retainedFlags.at(-1), true);
	assert.equal(states.at(-1), 'idle');
	assert.match(errors.at(-1)!, /rejected its API key/);

	// Manual retries across 429, 502 HTML gateway, 503 empty body, 200 malformed JSON, 200 empty body, and network failure
	for (const failure of [
		async () =>
			Response.json(
				{ error: 'Voice service usage limit reached. Check your provider quota or try later.' },
				{ status: 429 }
			),
		async () => new Response('<html><body>502 Bad Gateway</body></html>', { status: 502 }),
		async () => new Response('', { status: 503 }),
		async () => new Response('{malformed json', { status: 200 }),
		async () => new Response('', { status: 200 }),
		async () => {
			throw new TypeError('Failed to fetch');
		}
	]) {
		nextResponse = failure;
		await capture.retry({
			provider: 'groq',
			model: 'whisper-large-v3-turbo',
			apiKey: 'updated-key'
		});
		assert.equal(capture.hasRetainedAudio, true);
		assert.equal(decodeCalls, 1, 'must reuse encoded WAV without re-decoding');
		assert.equal(states.at(-1), 'idle');
		assert.doesNotMatch(
			errors.at(-1)!,
			/Unexpected token|Unexpected end|SyntaxError|Failed to fetch/i
		);
	}

	// Switching to browser provider during retry preserves retained WAV and explains clearly
	await capture.retry({ provider: 'browser', model: '', apiKey: '' });
	assert.equal(capture.hasRetainedAudio, true);
	assert.match(errors.at(-1)!, /Browser dictation cannot transcribe a saved recording/);

	// Manual retry with valid cloud key succeeds, emits transcript, and clears retained audio
	nextResponse = async () => Response.json({ text: 'chickpeas and spinach' });
	await capture.retry({ provider: 'deepgram', model: 'nova-3', apiKey: 'good-deepgram-key' });
	assert.equal(capture.hasRetainedAudio, false);
	assert.equal(retainedFlags.at(-1), false);
	assert.deepEqual(transcripts, ['chickpeas and spinach']);
	assert.equal(sentUploads.at(-1)?.provider, 'deepgram');
	assert.equal(sentUploads.at(-1)?.apiKey, 'good-deepgram-key');
	assert.deepEqual(sentUploads.at(-1)?.wavBytes, sentUploads[0].wavBytes);

	// Discard frees retained audio memory
	nextResponse = async () => new Response('<html>502</html>', { status: 502 });
	await capture.start({ provider: 'local', model: '', apiKey: '' });
	const secondIdle = waitForIdle();
	capture.stop();
	await secondIdle;
	assert.equal(capture.hasRetainedAudio, true);
	capture.discard();
	assert.equal(capture.hasRetainedAudio, false);
	assert.equal(retainedFlags.at(-1), false);

	// Starting a new capture frees previously retained audio
	await capture.start({ provider: 'local', model: '', apiKey: '' });
	const thirdIdle = waitForIdle();
	capture.stop();
	await thirdIdle;
	assert.equal(capture.hasRetainedAudio, true);
	nextResponse = async () => Response.json({ text: 'fresh basil' });
	await capture.start({ provider: 'local', model: '', apiKey: '' });
	assert.equal(capture.hasRetainedAudio, false);
	capture.cancel();
	assert.equal(capture.hasRetainedAudio, false);
});

test('browser dictation stays active across pauses and appends multiple phrases until stopped', async (t) => {
	let instance: any;
	let startCalls = 0;
	let stopCalls = 0;
	const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
	const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
	Object.defineProperty(globalThis, 'navigator', {
		configurable: true,
		value: { language: 'en-US' }
	});
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: {
			SpeechRecognition: class {
				lang = '';
				continuous = false;
				interimResults = true;
				onresult?: (event: any) => void;
				onerror?: (event: any) => void;
				onend?: () => void;
				constructor() {
					instance = this;
				}
				start() {
					startCalls++;
				}
				stop() {
					stopCalls++;
					this.onend?.();
				}
				abort() {}
			}
		}
	});
	t.after(() => {
		if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
		else Reflect.deleteProperty(globalThis, 'window');
		if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
		else Reflect.deleteProperty(globalThis, 'navigator');
	});

	const states: string[] = [];
	const phrases: string[] = [];
	const errors: string[] = [];
	const capture = new VoiceCapture({
		state: (value) => states.push(value),
		text: (value) => phrases.push(value),
		error: (value) => errors.push(value)
	});

	await capture.start({ provider: 'browser', model: '', apiKey: '' });
	assert.equal(instance.continuous, true);
	assert.equal(instance.interimResults, false);
	assert.deepEqual(states, ['recording']);
	assert.equal(startCalls, 1);

	// First spoken phrase, then second phrase in continuous mode
	instance.onresult?.({
		resultIndex: 0,
		results: [[{ transcript: '2 tomatoes' }]]
	});
	instance.onresult?.({
		resultIndex: 1,
		results: [[{ transcript: '2 tomatoes' }], [{ transcript: '200 g pasta' }]]
	});

	// Natural shelf-checking pause where browser emits no-speech + onend
	instance.onerror?.({ error: 'no-speech' });
	instance.onend?.();
	assert.equal(errors.length, 0);
	assert.equal(startCalls, 2, 'restarts recognition across silence pauses');
	assert.deepEqual(states, ['recording']);

	// Third phrase after pause restart (resultIndex resets to 0 on restarted session)
	instance.onresult?.({
		resultIndex: 0,
		results: [[{ transcript: 'fresh spinach' }]]
	});

	// User explicitly stops dictation
	capture.stop();
	assert.equal(stopCalls, 1);
	assert.deepEqual(phrases, ['2 tomatoes', '200 g pasta', 'fresh spinach']);
	assert.deepEqual(states, ['recording', 'idle']);
});

test('voice dialog context helpers preserve pantry/import across Settings and Sign-in redirects and open import for recipe dictation', () => {
	// Pantry missing cloud key -> redirects to Settings and restores pantry on close
	const pantryPlan = planVoiceStart({
		forRecipe: false,
		modal: 'pantry',
		provider: 'groq',
		localAvailable: false,
		signedIn: true,
		apiKey: ''
	});
	assert.deepEqual(pantryPlan, {
		action: 'settings',
		targetDialog: 'pantry',
		resumeDialog: 'pantry',
		message: 'Add a voice API key in Voice input settings.'
	});
	assert.deepEqual(resolveClosedDialog('settings', pantryPlan.resumeDialog), {
		modal: 'pantry',
		resumeDialog: ''
	});

	// Recipe dictation started with no dialog open -> targets and remembers import
	const recipeNoModal = planVoiceStart({
		forRecipe: true,
		modal: '',
		provider: 'deepgram',
		localAvailable: false,
		signedIn: true,
		apiKey: ''
	});
	assert.deepEqual(recipeNoModal, {
		action: 'settings',
		targetDialog: 'import',
		resumeDialog: 'import',
		message: 'Add a voice API key in Voice input settings.'
	});
	assert.deepEqual(resolveClosedDialog('settings', recipeNoModal.resumeDialog), {
		modal: 'import',
		resumeDialog: ''
	});

	// Signed-out cloud voice redirects to auth and restores originating dialog
	const authRedirect = planVoiceStart({
		forRecipe: false,
		modal: 'pantry',
		provider: 'groq',
		localAvailable: false,
		signedIn: false,
		apiKey: ''
	});
	assert.equal(authRedirect.action, 'auth');
	assert.equal(authRedirect.resumeDialog, 'pantry');
	assert.deepEqual(resolveClosedDialog('auth', authRedirect.resumeDialog), {
		modal: 'pantry',
		resumeDialog: ''
	});

	// Retry plan checks missing key before uploading and succeeds once key is entered
	assert.equal(
		planVoiceRetry({
			modal: 'import',
			voiceTarget: 'import',
			provider: 'groq',
			localAvailable: false,
			signedIn: true,
			apiKey: '   '
		}).action,
		'settings'
	);
	assert.deepEqual(
		planVoiceRetry({
			modal: 'import',
			voiceTarget: 'import',
			provider: 'groq',
			localAvailable: false,
			signedIn: true,
			apiKey: 'gsk_valid'
		}),
		{ action: 'retry', provider: 'groq' }
	);

	// Appending phrases formats pantry with commas (without stripping trailing periods), shopping with commas, and import with newlines
	let pantryText = '';
	pantryText = appendDictatedText('pantry', pantryText, '2 eggs');
	pantryText = appendDictatedText('pantry', pantryText, 'spinach');
	assert.equal(pantryText, '2 eggs, spinach');
	assert.equal(appendDictatedText('pantry', '2 oz.', 'cheddar'), '2 oz., cheddar');

	let shoppingText = '';
	shoppingText = appendDictatedText('shopping', shoppingText, '2 lemons.');
	shoppingText = appendDictatedText('shopping', shoppingText, 'olive oil.');
	assert.equal(shoppingText, '2 lemons, olive oil.');

	let importText = '1 tbsp olive oil\n';
	importText = appendDictatedText('import', importText, '2 cloves garlic');
	assert.equal(importText, '1 tbsp olive oil\n2 cloves garlic');

	// Shopping inline voice returns directly to shopping page (resumeDialog '') after Settings
	const shoppingPlan = planVoiceStart({
		target: 'shopping',
		modal: '',
		provider: 'groq',
		localAvailable: false,
		signedIn: true,
		apiKey: ''
	});
	assert.deepEqual(shoppingPlan, {
		action: 'settings',
		targetDialog: 'shopping',
		resumeDialog: '',
		message: 'Add a voice API key in Voice input settings.'
	});
	assert.deepEqual(resolveClosedDialog('settings', shoppingPlan.resumeDialog), {
		modal: '',
		resumeDialog: ''
	});
});

test('isVoiceDialog and resolveClosedDialog classify pantry and import dialogs consistently', () => {
	assert.equal(isVoiceDialog('pantry'), true);
	assert.equal(isVoiceDialog('import'), true);
	for (const nonVoice of ['', 'shopping', 'settings', 'auth', 'recover', 'plan']) {
		assert.equal(isVoiceDialog(nonVoice), false, `expected ${nonVoice} not to be a voice dialog`);
	}
	assert.deepEqual(resolveClosedDialog('pantry', 'pantry'), { modal: '', resumeDialog: '' });
	assert.deepEqual(resolveClosedDialog('import', 'import'), { modal: '', resumeDialog: '' });
	assert.deepEqual(resolveClosedDialog('recover', 'import'), { modal: 'import', resumeDialog: '' });
	assert.deepEqual(resolveClosedDialog('plan', 'pantry'), { modal: '', resumeDialog: 'pantry' });
});

test('planVoiceStart and planVoiceRetry preserve exact readiness, auth, and browser retry behavior across all 720 VoiceTarget combinations', async (t) => {
	const browserRetryError =
		'Browser dictation cannot transcribe a saved recording. Choose Local Whisper, Groq, or Deepgram in Settings to retry, or discard the recording.';
	assert.equal(browserRetryError.length, 142);

	const targets = ['pantry', 'import', 'shopping'] as const;
	const modals = ['', 'pantry', 'import', 'settings'] as const;
	const providers = voiceProviders.map((item) => item.id);
	const booleans = [false, true] as const;
	const apiKeys = ['', '   ', 'gsk_valid'] as const;

	let combinations = 0;
	let sharedMatches = 0;
	let browserCases = 0;

	for (const target of targets) {
		for (const modal of modals) {
			const expectedResume =
				modal === 'pantry' || modal === 'import' ? modal : target === 'shopping' ? '' : target;
			for (const provider of providers) {
				for (const localAvailable of booleans) {
					for (const signedIn of booleans) {
						const resolved =
							provider === 'auto' ? (localAvailable && signedIn ? 'local' : 'browser') : provider;
						for (const apiKey of apiKeys) {
							combinations++;
							const hasKey = Boolean(apiKey.trim());
							const startPlan = planVoiceStart({
								target,
								modal,
								provider,
								localAvailable,
								signedIn,
								apiKey
							});
							const retryPlan = planVoiceRetry({
								modal,
								voiceTarget: target,
								provider,
								localAvailable,
								signedIn,
								apiKey
							});

							if (resolved === 'browser') {
								browserCases++;
								assert.deepEqual(startPlan, {
									action: 'start',
									targetDialog: target,
									provider: 'browser'
								});
								if (!signedIn) {
									assert.deepEqual(retryPlan, {
										action: 'auth',
										resumeDialog: expectedResume,
										message: 'Sign in to retry voice transcription.'
									});
								} else {
									assert.deepEqual(retryPlan, {
										action: 'error',
										message: browserRetryError
									});
								}
							} else {
								sharedMatches++;
								if (!signedIn) {
									assert.deepEqual(startPlan, {
										action: 'auth',
										targetDialog: target,
										resumeDialog: expectedResume,
										message: 'Sign in to use voice transcription.'
									});
									assert.deepEqual(retryPlan, {
										action: 'auth',
										resumeDialog: expectedResume,
										message: 'Sign in to retry voice transcription.'
									});
								} else if ((resolved === 'groq' || resolved === 'deepgram') && !hasKey) {
									const message = 'Add a voice API key in Voice input settings.';
									assert.deepEqual(startPlan, {
										action: 'settings',
										targetDialog: target,
										resumeDialog: expectedResume,
										message
									});
									assert.deepEqual(retryPlan, {
										action: 'settings',
										resumeDialog: expectedResume,
										message
									});
								} else if (resolved === 'local' && !localAvailable) {
									const message =
										'Local Whisper needs an endpoint configured by the server operator.';
									assert.deepEqual(startPlan, {
										action: 'settings',
										targetDialog: target,
										resumeDialog: expectedResume,
										message
									});
									assert.deepEqual(retryPlan, {
										action: 'settings',
										resumeDialog: expectedResume,
										message
									});
								} else {
									assert.deepEqual(startPlan, {
										action: 'start',
										targetDialog: target,
										provider: resolved
									});
									assert.deepEqual(retryPlan, {
										action: 'retry',
										provider: resolved
									});
								}
							}
						}
					}
				}
			}
		}
	}

	assert.equal(combinations, 720);
	assert.equal(sharedMatches, 468);
	assert.equal(browserCases, 252);

	// Legacy forRecipe fallback remains intact when target is omitted, while explicit target wins
	assert.equal(
		planVoiceStart({
			modal: '',
			provider: 'browser',
			localAvailable: false,
			signedIn: false,
			apiKey: ''
		}).targetDialog,
		'pantry'
	);
	assert.equal(
		planVoiceStart({
			forRecipe: true,
			modal: '',
			provider: 'browser',
			localAvailable: false,
			signedIn: false,
			apiKey: ''
		}).targetDialog,
		'import'
	);
	assert.equal(
		planVoiceStart({
			forRecipe: true,
			target: 'shopping',
			modal: '',
			provider: 'browser',
			localAvailable: false,
			signedIn: false,
			apiKey: ''
		}).targetDialog,
		'shopping'
	);

	// VoiceCapture.retry shares the exact 142-char browser retry error and keeps retained audio
	const overrides = {
		navigator: {
			language: 'en-US',
			mediaDevices: {
				getUserMedia: async () => ({
					getTracks: () => [{ stop() {} }]
				})
			}
		},
		MediaRecorder: class {
			state = 'inactive';
			mimeType = 'audio/webm';
			ondataavailable?: (event: any) => void;
			onstop?: () => void;
			static isTypeSupported() {
				return true;
			}
			start() {
				this.state = 'recording';
			}
			stop() {
				this.state = 'inactive';
				queueMicrotask(() => {
					this.ondataavailable?.({ data: new Blob(['recorded-audio']) });
					this.onstop?.();
				});
			}
		},
		OfflineAudioContext: class {
			destination = {};
			async decodeAudioData() {
				return { duration: 0.1 };
			}
			createBufferSource() {
				return { buffer: null, connect() {}, start() {} };
			}
			async startRendering() {
				return { getChannelData: () => new Float32Array(1600).fill(0.25) };
			}
		},
		fetch: async () => new Response('', { status: 503 })
	};
	for (const [name, value] of Object.entries(overrides)) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, { configurable: true, value });
		t.after(() => {
			if (previous) Object.defineProperty(globalThis, name, previous);
			else Reflect.deleteProperty(globalThis, name);
		});
	}

	const errors: string[] = [];
	const retainedNotifications: boolean[] = [];
	let idleResolve: (() => void) | undefined;
	const capture = new VoiceCapture({
		state: (value) => {
			if (value === 'idle') {
				idleResolve?.();
				idleResolve = undefined;
			}
		},
		text: () => assert.fail('unexpected transcript'),
		error: (value) => errors.push(value),
		retained: (value) => retainedNotifications.push(value)
	});

	await capture.start({ provider: 'local', model: '', apiKey: '' });
	const idle = new Promise<void>((resolve) => {
		idleResolve = resolve;
	});
	capture.stop();
	await idle;
	assert.equal(capture.hasRetainedAudio, true);
	assert.deepEqual(retainedNotifications, [true]);

	await capture.retry({ provider: 'browser', model: '', apiKey: '' });
	assert.equal(capture.hasRetainedAudio, true);
	assert.equal(errors.at(-1), browserRetryError);
	assert.deepEqual(retainedNotifications, [true]);
});

test('probeLocalWhisper coalesces SvelteKit server_fetch wrappers, enforces 30s/5s TTLs, bounds 16 keys, and honors resetLocalWhisperProbeCache', async (t) => {
	const oldUrl = process.env.WHISPER_TRANSCRIPTION_URL;
	const oldKey = process.env.WHISPER_API_KEY;
	const realNow = Date.now;
	let fakeNow = 1_000_000;
	Date.now = () => fakeNow;
	t.after(() => {
		Date.now = realNow;
		if (oldUrl === undefined) delete process.env.WHISPER_TRANSCRIPTION_URL;
		else process.env.WHISPER_TRANSCRIPTION_URL = oldUrl;
		if (oldKey === undefined) delete process.env.WHISPER_API_KEY;
		else process.env.WHISPER_API_KEY = oldKey;
		resetLocalWhisperProbeCache();
	});

	process.env.WHISPER_TRANSCRIPTION_URL = 'http://whisper:8000/v1/audio/transcriptions';
	process.env.WHISPER_API_KEY = '  probe-token  ';

	let upstreamCalls: string[] = [];
	let releaseHealth!: () => void;
	let gateHealth = true;
	let fallbackStatus = 405;
	t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
		const target = String(input);
		upstreamCalls.push(target);
		if (target.endsWith('/health')) {
			if (gateHealth) {
				await new Promise<void>((resolve) => {
					releaseHealth = resolve;
				});
			}
			return new Response('not found', { status: 404 });
		}
		return new Response('', { status: fallbackStatus });
	});

	const makeNamedServerFetch = (): typeof fetch => {
		const server_fetch: typeof fetch = (input, init) => globalThis.fetch(input, init);
		return server_fetch;
	};
	const makeKitCreateFetchWrapper = (): typeof fetch => {
		const noop = () => {};
		const server_fetch: typeof fetch = (input, init) => globalThis.fetch(input, init);
		return (input, init) => {
			const response = server_fetch(input, init);
			response.catch(noop);
			return response;
		};
	};

	// Benchmark scenario: 10 concurrent signed-in GET /api/voice loads across server_fetch wrappers
	// coalesce to 2 upstream calls (1 /health + 1 fallback GET) instead of 20.
	const concurrentPromises = Array.from({ length: 10 }, (_, index) =>
		route.GET({
			locals: { user: { id: `user-${index}` } },
			fetch: index % 2 === 0 ? makeNamedServerFetch() : makeKitCreateFetchWrapper(),
			request: new Request('https://flavorithm.example/api/voice')
		} as any)
	);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(upstreamCalls, ['http://whisper:8000/health']);
	gateHealth = false;
	releaseHealth();

	const responses = await Promise.all(concurrentPromises);
	const bodies = await Promise.all(responses.map((response) => response.json()));
	assert.equal(
		bodies.every((body) => body.localAvailable === true),
		true
	);
	assert.deepEqual(upstreamCalls, [
		'http://whisper:8000/health',
		'http://whisper:8000/v1/audio/transcriptions'
	]);

	// Normalized URL and trimmed API key hit the 30s positive cache with 0 additional upstream requests.
	upstreamCalls = [];
	process.env.WHISPER_TRANSCRIPTION_URL = '  HTTP://WHISPER:8000/v1/audio/transcriptions  ';
	process.env.WHISPER_API_KEY = 'probe-token';
	fakeNow += 29_999;
	assert.equal(await probeLocalWhisper(makeNamedServerFetch()), true);
	assert.equal(await probeLocalWhisper(), true);
	assert.deepEqual(upstreamCalls, []);

	// At 30s expiry, memorized direct mode skips /health and issues only 1 direct GET across 10 concurrent loads.
	fakeNow += 1;
	const refreshWave = await Promise.all(
		Array.from({ length: 10 }, () => probeLocalWhisper(makeKitCreateFetchWrapper()))
	);
	assert.equal(refreshWave.every(Boolean), true);
	assert.deepEqual(upstreamCalls, ['http://whisper:8000/v1/audio/transcriptions']);

	// Editing WHISPER_API_KEY or WHISPER_TRANSCRIPTION_URL invalidates cache keys immediately.
	upstreamCalls = [];
	process.env.WHISPER_API_KEY = 'rotated-token';
	assert.equal(await probeLocalWhisper(makeNamedServerFetch()), true);
	assert.deepEqual(upstreamCalls, [
		'http://whisper:8000/health',
		'http://whisper:8000/v1/audio/transcriptions'
	]);

	// Negative outcome caches false for 5s (not 30s) so setup-whisper.sh recovers after 5s.
	upstreamCalls = [];
	process.env.WHISPER_TRANSCRIPTION_URL = 'http://whisper-down:8080/inference';
	fallbackStatus = 503;
	assert.equal(await probeLocalWhisper(makeNamedServerFetch()), false);
	assert.equal(upstreamCalls.length, 2);

	upstreamCalls = [];
	fakeNow += 4_999;
	assert.equal(await probeLocalWhisper(makeNamedServerFetch()), false);
	assert.deepEqual(upstreamCalls, []);

	fallbackStatus = 200;
	fakeNow += 1;
	assert.equal(await probeLocalWhisper(makeNamedServerFetch()), true);
	assert.equal(upstreamCalls.length, 2);

	// Bounding cache map to 16 entries evicts least-recently-used key while keeping recent 16.
	resetLocalWhisperProbeCache();
	upstreamCalls = [];
	for (let i = 0; i < 17; i++) {
		process.env.WHISPER_TRANSCRIPTION_URL = `http://whisper-${i}:8000/v1/audio/transcriptions`;
		assert.equal(await probeLocalWhisper(makeNamedServerFetch()), true);
	}
	upstreamCalls = [];
	// Entry 1..16 remain cached.
	process.env.WHISPER_TRANSCRIPTION_URL = 'http://whisper-1:8000/v1/audio/transcriptions';
	assert.equal(await probeLocalWhisper(makeNamedServerFetch()), true);
	assert.deepEqual(upstreamCalls, []);
	// Entry 0 was evicted and re-probes.
	process.env.WHISPER_TRANSCRIPTION_URL = 'http://whisper-0:8000/v1/audio/transcriptions';
	assert.equal(await probeLocalWhisper(makeNamedServerFetch()), true);
	assert.equal(upstreamCalls.length, 2);

	// resetLocalWhisperProbeCache clears cached entries immediately.
	upstreamCalls = [];
	resetLocalWhisperProbeCache();
	assert.equal(await probeLocalWhisper(makeNamedServerFetch()), true);
	assert.equal(upstreamCalls.length, 2);
});

test('probeLocalWhisper memorizes direct mode after /health 404/405 and re-checks /health once if direct GET returns 404', async (t) => {
	const oldUrl = process.env.WHISPER_TRANSCRIPTION_URL;
	const oldKey = process.env.WHISPER_API_KEY;
	const realNow = Date.now;
	let fakeNow = 5_000_000;
	Date.now = () => fakeNow;
	t.after(() => {
		Date.now = realNow;
		if (oldUrl === undefined) delete process.env.WHISPER_TRANSCRIPTION_URL;
		else process.env.WHISPER_TRANSCRIPTION_URL = oldUrl;
		if (oldKey === undefined) delete process.env.WHISPER_API_KEY;
		else process.env.WHISPER_API_KEY = oldKey;
		resetLocalWhisperProbeCache();
	});

	delete process.env.WHISPER_API_KEY;
	process.env.WHISPER_TRANSCRIPTION_URL = 'http://whisper-direct:8000/v1/audio/transcriptions';

	let healthStatus = 405;
	let directStatus = 405;
	const calls: string[] = [];
	const fetcher: typeof fetch = async (input) => {
		const target = String(input);
		calls.push(target);
		if (target.endsWith('/health')) return new Response('', { status: healthStatus });
		return new Response('', { status: directStatus });
	};

	// 1. /health returns 405 and fallback GET succeeds -> records direct mode.
	assert.equal(await probeLocalWhisper(fetcher), true);
	assert.deepEqual(calls, [
		'http://whisper-direct:8000/health',
		'http://whisper-direct:8000/v1/audio/transcriptions'
	]);

	// 2. Subsequent refresh skips /health and probes direct endpoint once.
	calls.length = 0;
	fakeNow += 30_000;
	assert.equal(await probeLocalWhisper(fetcher), true);
	assert.deepEqual(calls, ['http://whisper-direct:8000/v1/audio/transcriptions']);

	// 3. Direct GET returning 404 re-checks /health once; if /health is 200 OK, returns true and switches back to health mode.
	calls.length = 0;
	directStatus = 404;
	healthStatus = 200;
	fakeNow += 30_000;
	assert.equal(await probeLocalWhisper(fetcher), true);
	assert.deepEqual(calls, [
		'http://whisper-direct:8000/v1/audio/transcriptions',
		'http://whisper-direct:8000/health'
	]);

	// Next refresh uses health mode directly (/health 200 -> 1 call).
	calls.length = 0;
	fakeNow += 30_000;
	assert.equal(await probeLocalWhisper(fetcher), true);
	assert.deepEqual(calls, ['http://whisper-direct:8000/health']);

	// 4. Switch back to direct mode, then have both direct GET and /health return 404 -> returns false in 2 calls without looping.
	calls.length = 0;
	healthStatus = 404;
	directStatus = 200;
	fakeNow += 30_000;
	assert.equal(await probeLocalWhisper(fetcher), true);
	assert.deepEqual(calls, [
		'http://whisper-direct:8000/health',
		'http://whisper-direct:8000/v1/audio/transcriptions'
	]);

	calls.length = 0;
	directStatus = 404;
	healthStatus = 404;
	fakeNow += 30_000;
	assert.equal(await probeLocalWhisper(fetcher), false);
	assert.deepEqual(calls, [
		'http://whisper-direct:8000/v1/audio/transcriptions',
		'http://whisper-direct:8000/health'
	]);
});

test('probeLocalWhisper isolates caller AbortSignals without aborting shared probes, caching false negatives, or leaking listeners', async (t) => {
	const oldUrl = process.env.WHISPER_TRANSCRIPTION_URL;
	t.after(() => {
		if (oldUrl === undefined) delete process.env.WHISPER_TRANSCRIPTION_URL;
		else process.env.WHISPER_TRANSCRIPTION_URL = oldUrl;
		resetLocalWhisperProbeCache();
	});
	process.env.WHISPER_TRANSCRIPTION_URL = 'http://whisper-shared:8080/inference';

	// Already-aborted caller returns false immediately without invoking fetcher or caching false.
	const preAborted = new AbortController();
	preAborted.abort();
	let fetcherInvocations = 0;
	let observedUpstreamSignal: AbortSignal | undefined;
	let resolveUpstream!: (response: Response) => void;
	const sharedFetcher: typeof fetch = async (_input, init) => {
		fetcherInvocations++;
		observedUpstreamSignal = init?.signal ?? undefined;
		return new Promise<Response>((resolve) => {
			resolveUpstream = resolve;
		});
	};

	assert.equal(await probeLocalWhisper(sharedFetcher, preAborted.signal), false);
	assert.equal(fetcherInvocations, 0);
	assert.equal(getEventListeners(preAborted.signal, 'abort').length, 0);

	// Start two concurrent callers sharing one probe; aborting caller A leaves caller B and upstream probe intact.
	const callerA = new AbortController();
	const callerB = new AbortController();
	const pendingA = probeLocalWhisper(sharedFetcher, callerA.signal);
	const pendingB = probeLocalWhisper(sharedFetcher, callerB.signal);

	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(fetcherInvocations, 1);
	assert.equal(getEventListeners(callerA.signal, 'abort').length, 1);
	assert.equal(getEventListeners(callerB.signal, 'abort').length, 1);

	callerA.abort();
	assert.equal(await pendingA, false);
	assert.equal(getEventListeners(callerA.signal, 'abort').length, 0);
	assert.equal(observedUpstreamSignal?.aborted, false);

	resolveUpstream(Response.json({ status: 'ok' }));
	assert.equal(await pendingB, true);
	assert.equal(getEventListeners(callerB.signal, 'abort').length, 0);

	// Cache holds the true upstream result (not a false negative from callerA disconnecting).
	assert.equal(await probeLocalWhisper(sharedFetcher), true);
	assert.equal(fetcherInvocations, 1);
});

const nodeRequire = createRequire(import.meta.url);
const svelteClient = nodeRequire('svelte/internal/client') as {
	flush: (fn?: () => void) => void;
};

type VoiceProbeHarnessApi = {
	user: User | null;
	modal: string;
	voiceProvider: VoiceProvider;
	voiceModel: string;
	voiceApiKey: string;
	readonly localVoiceAvailable: boolean;
};

const VOICE_PROBE_REACTIVE_SCRIPT = `
	import { untrack } from 'svelte';
	import type { User } from '#lib/types.ts';
	import {
		readStoredVoicePreferences,
		shouldProbeLocalVoice,
		startLocalVoiceProbe,
		type VoiceProvider
	} from '#lib/voice-config.ts';

	let user = $state<User | null>(null);
	let modal = $state('');
	let voiceProvider = $state<VoiceProvider>('auto');
	let voiceModel = $state('');
	let voiceApiKey = $state('');
	let localVoiceAvailable = $state(false);
	let voiceOwner = $derived(user?.id ?? '');
	let probedVoiceOwner = $state('');
	let shouldProbeVoice = $derived(
		shouldProbeLocalVoice({
			voiceOwner,
			probedVoiceOwner,
			voiceProvider,
			modal
		})
	);

	$effect(() => {
		const owner = voiceOwner;
		if (typeof window === 'undefined') return;
		untrack(() => {
			voiceApiKey = '';
			const stored = readStoredVoicePreferences(localStorage, owner);
			voiceProvider = stored.provider;
			voiceModel = stored.model;
			localVoiceAvailable = false;
			probedVoiceOwner = '';
		});
	});

	$effect(() => {
		if (typeof window === 'undefined' || !shouldProbeVoice) return;
		const owner = voiceOwner;
		return startLocalVoiceProbe({
			owner,
			getCurrentUserId: () => user?.id,
			setLocalVoiceAvailable: (available) => {
				localVoiceAvailable = available;
			},
			setProbedVoiceOwner: (probedOwner) => {
				probedVoiceOwner = probedOwner;
			}
		});
	});

	(globalThis as any).__exposeHarness({
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get voiceProvider() { return voiceProvider; },
		set voiceProvider(value: VoiceProvider) { voiceProvider = value; },
		get voiceModel() { return voiceModel; },
		set voiceModel(value: string) { voiceModel = value; },
		get voiceApiKey() { return voiceApiKey; },
		set voiceApiKey(value: string) { voiceApiKey = value; },
		get localVoiceAvailable() { return localVoiceAvailable; }
	});
`;

function createVoiceProbeHarness(options: {
	fetchImpl: typeof fetch;
	includeAbortController?: boolean;
	initialStorage?: Record<string, string>;
}) {
	const storage = makeMemoryStorage();
	for (const [key, value] of Object.entries(options.initialStorage ?? {})) {
		storage.setItem(key, value);
	}
	const mounted = mountReactiveScript<VoiceProbeHarnessApi>(VOICE_PROBE_REACTIVE_SCRIPT, {
		filename: 'voice-probe-harness.svelte',
		storage,
		fetch: options.fetchImpl,
		...(options.includeAbortController === false
			? { extraGlobals: { AbortController: undefined } }
			: {})
	});
	svelteClient.flush();
	return { api: mounted.api, storage, dispose: mounted.dispose };
}

type VoiceWorkflowHarnessApi = {
	user: User | null;
	modal: string;
	page: string;
	resumeDialog: string;
	pendingAIContinuation: unknown;
	voiceProvider: VoiceProvider;
	voiceModel: string;
	voiceApiKey: string;
	voiceTarget: string;
	voiceError: string;
	voiceRetained: boolean;
	importReviewingDraft: boolean;
	readonly localVoiceAvailable: boolean;
	readonly toastText: string;
	dictate: () => void;
	dictateRecipe: () => void;
	dictateShopping: () => void;
	retryVoiceTranscription: () => Promise<void>;
	openVoiceSettings: () => void;
	openSettings: (focusTarget?: boolean | 'ai' | 'voice') => Promise<void>;
	openButlerControl: (target: string) => void;
	closeDialog: () => void;
	seedRetainedVoiceCapture: (capture: unknown, target: 'pantry' | 'import' | 'shopping') => void;
};

const VOICE_WORKFLOW_REACTIVE_SCRIPT = `
	import { untrack } from 'svelte';
	import { emptyImportSession, type ImportSession } from '#lib/import-session.ts';
	import type { User } from '#lib/types.ts';
	import {
		isVoiceDialog,
		resolveClosedDialog,
		VoiceCapture,
		type ResumeDialog,
		type VoiceState,
		type VoiceTarget
	} from '#lib/voice-capture.ts';
	import {
		readStoredVoicePreferences,
		shouldProbeLocalVoice,
		startLocalVoiceProbe,
		type VoiceProvider
	} from '#lib/voice-config.ts';
	import {
		prepareVoiceDictationStart,
		runClearVoiceSessionWorkflow,
		runOpenSettingsWorkflow,
		runOpenVoiceSettingsWorkflow,
		runRetryVoiceTranscriptionWorkflow,
		shouldClearContextWhenOpeningSettings
	} from '#lib/client-workflows.ts';

	let user = $state<User | null>(null);
	let modal = $state('');
	let page = $state('discover');
	let mobileNav = $state(false);
	let error = $state('');
	let toast = $state('');
	let resumeDialog = $state<ResumeDialog>('');
	let pendingAIContinuation = $state<{ kind: string } | null>(null);
	let importSession = $state<ImportSession>(emptyImportSession());

	let voiceProvider = $state<VoiceProvider>('auto');
	let voiceModel = $state('');
	let voiceApiKey = $state('');
	let localVoiceAvailable = $state(false);
	let voiceOwner = $derived(user?.id ?? '');
	let probedVoiceOwner = $state('');
	let shouldProbeVoice = $derived(
		shouldProbeLocalVoice({
			voiceOwner,
			probedVoiceOwner,
			voiceProvider,
			modal
		})
	);

	let voiceState = $state<VoiceState>('idle');
	let voiceStarting = $state(false);
	let voiceBusy = $derived(voiceStarting || voiceState !== 'idle');
	let voiceRetained = $state(false);
	let voiceError = $state('');
	let voiceTarget = $state<VoiceTarget | ''>('');
	let voiceCapture: VoiceCapture | undefined;
	let voiceReturnFocus = $state<HTMLElement | null>(null);
	let activeVoiceImportSession: ImportSession | undefined;

	$effect(() => {
		const owner = voiceOwner;
		if (typeof window === 'undefined') return;
		untrack(() => {
			voiceApiKey = '';
			const stored = readStoredVoicePreferences(localStorage, owner);
			voiceProvider = stored.provider;
			voiceModel = stored.model;
			localVoiceAvailable = false;
			probedVoiceOwner = '';
		});
	});

	$effect(() => {
		if (typeof window === 'undefined' || !shouldProbeVoice) return;
		const owner = voiceOwner;
		return startLocalVoiceProbe({
			owner,
			getCurrentUserId: () => user?.id,
			setLocalVoiceAvailable: (available) => {
				localVoiceAvailable = available;
			},
			setProbedVoiceOwner: (probedOwner) => {
				probedVoiceOwner = probedOwner;
			}
		});
	});

	function notify(message: string) {
		toast = message;
	}

	function openAuthentication() {
		mobileNav = false;
		error = '';
		modal = 'auth';
	}

	function openImport() {
		if (pendingAIContinuation?.kind === 'import') pendingAIContinuation = null;
		resumeDialog = '';
		error = '';
		mobileNav = false;
		modal = 'import';
	}

	function clearVoiceSession(restoreFocus = true) {
		runClearVoiceSessionWorkflow({
			restoreFocus,
			readUntracked: untrack,
			getVoiceTarget: () => voiceTarget,
			getShoppingMicButton: () => undefined,
			getVoiceReturnFocus: () => voiceReturnFocus,
			isFocusManagedByVoice: () => false,
			getVoiceCapture: () => voiceCapture,
			clearVoiceCapture: () => {
				voiceCapture = undefined;
			},
			resetVoiceState: (idle) => {
				voiceStarting = idle.voiceStarting;
				voiceState = idle.voiceState;
				voiceRetained = idle.voiceRetained;
				voiceError = idle.voiceError;
				voiceTarget = idle.voiceTarget;
				voiceReturnFocus = idle.voiceReturnFocus;
				activeVoiceImportSession = idle.activeVoiceImportSession;
			}
		});
	}

	async function openSettings(focusTarget: boolean | 'ai' | 'voice' = false) {
		mobileNav = false;
		if (shouldClearContextWhenOpeningSettings(focusTarget, modal)) {
			resumeDialog = '';
			pendingAIContinuation = null;
		}
		modal = 'settings';
		error = '';
		await runOpenSettingsWorkflow({
			initialUserId: user?.id ?? null,
			getCurrentUserId: () => user?.id ?? null,
			refreshAuth: async () => {
				const res = await fetch('/api/auth');
				const payload = res.ok ? await res.json() : null;
				if (payload && 'user' in payload) user = payload.user;
				return {};
			},
			loadConnectionsAndCatalog: async () => {},
			onError: (e) => {
				error ||= (e as Error).message;
			}
		});
	}

	function openButlerControl(target: string) {
		switch (target) {
			case 'settings':
				if (isVoiceDialog(modal)) resumeDialog = modal;
				void openSettings();
				break;
			case 'voice-settings':
				if (isVoiceDialog(modal)) resumeDialog = modal;
				void openSettings('voice');
				break;
			case 'ai-settings':
				void openSettings(true);
				break;
		}
	}

	function openVoiceSettings() {
		runOpenVoiceSettingsWorkflow({
			modal,
			voiceTarget,
			clearPendingContinuation: () => {
				pendingAIContinuation = null;
			},
			setResumeDialog: (next) => {
				resumeDialog = next;
			},
			openSettings: (focusTarget) => {
				void openSettings(focusTarget);
			}
		});
	}

	async function retryVoiceTranscription() {
		await runRetryVoiceTranscriptionWorkflow({
			voiceBusy,
			voiceCapture,
			voiceTarget,
			modal,
			provider: voiceProvider,
			localAvailable: localVoiceAvailable,
			signedIn: Boolean(user),
			voiceModel,
			voiceApiKey,
			clearPendingContinuation: () => {
				pendingAIContinuation = null;
			},
			setResumeDialog: (next) => {
				resumeDialog = next;
			},
			openAuth: openAuthentication,
			openVoiceSettings: () => {
				void openSettings('voice');
			},
			setVoiceError: (message) => {
				voiceError = message;
			},
			notify,
			prepareImportSessionForRetry: () => {
				importSession.reviewingDraft = false;
				activeVoiceImportSession = importSession;
			}
		});
	}

	async function startDictation(target: VoiceTarget) {
		const resolvedProvider = prepareVoiceDictationStart({
			target,
			voiceBusy,
			modal,
			provider: voiceProvider,
			localAvailable: localVoiceAvailable,
			signedIn: Boolean(user),
			apiKey: voiceApiKey,
			clearPendingContinuation: () => {
				pendingAIContinuation = null;
			},
			setResumeDialog: (next) => {
				resumeDialog = next;
			},
			openAuth: openAuthentication,
			openVoiceSettings: () => {
				void openSettings('voice');
			},
			notify,
			getActiveElement: () => null,
			clearVoiceSession: (restoreFocus) => {
				clearVoiceSession(restoreFocus);
			},
			setVoiceReturnFocus: (activeEl) => {
				voiceReturnFocus = activeEl;
			},
			openImportTarget: () => {
				importSession.reviewingDraft = false;
				if (modal !== 'import') openImport();
			},
			openPantryTarget: () => {
				mobileNav = false;
				error = '';
				modal = 'pantry';
			},
			openShoppingTarget: () => {
				mobileNav = false;
				error = '';
				modal = '';
				if (page !== 'shopping') page = 'shopping';
			}
		});
		if (!resolvedProvider) return;
		voiceStarting = true;
		voiceTarget = target;
		activeVoiceImportSession = importSession;
		const capture = new VoiceCapture({
			state: (value) => {
				if (voiceCapture === capture) voiceState = value;
			},
			retained: (value) => {
				if (voiceCapture === capture) voiceRetained = value;
			},
			text: () => {},
			error: (message) => {
				if (voiceCapture === capture) {
					voiceError = message;
					notify(message);
				}
			}
		});
		voiceCapture = capture;
		try {
			await capture.start({ provider: resolvedProvider, model: voiceModel, apiKey: voiceApiKey });
		} finally {
			if (voiceCapture === capture) {
				voiceStarting = false;
				if (voiceState === 'idle' && !capture.hasRetainedAudio) {
					voiceTarget = '';
					voiceReturnFocus = null;
				}
			}
		}
	}

	function dictate() {
		if (voiceBusy) return;
		void startDictation('pantry');
	}
	function dictateRecipe() {
		if (voiceBusy) return;
		void startDictation('import');
	}
	function dictateShopping() {
		if (voiceBusy) return;
		void startDictation('shopping');
	}

	function closeDialog() {
		if (isVoiceDialog(modal) && voiceTarget === modal) {
			clearVoiceSession(false);
		}
		if (modal) {
			const next = resolveClosedDialog(modal, resumeDialog);
			resumeDialog = next.resumeDialog;
			modal = next.modal;
		}
		error = '';
	}

	(globalThis as any).__exposeHarness({
		get user() { return user; },
		set user(value: User | null) { user = value; },
		get modal() { return modal; },
		set modal(value: string) { modal = value; },
		get page() { return page; },
		set page(value: string) { page = value; },
		get resumeDialog() { return resumeDialog; },
		set resumeDialog(value: string) { resumeDialog = value as ResumeDialog; },
		get pendingAIContinuation() { return pendingAIContinuation; },
		set pendingAIContinuation(value: unknown) { pendingAIContinuation = value as any; },
		get voiceProvider() { return voiceProvider; },
		set voiceProvider(value: VoiceProvider) { voiceProvider = value; },
		get voiceModel() { return voiceModel; },
		set voiceModel(value: string) { voiceModel = value; },
		get voiceApiKey() { return voiceApiKey; },
		set voiceApiKey(value: string) { voiceApiKey = value; },
		get voiceTarget() { return voiceTarget; },
		set voiceTarget(value: string) { voiceTarget = value as VoiceTarget | ''; },
		get voiceError() { return voiceError; },
		set voiceError(value: string) { voiceError = value; },
		get voiceRetained() { return voiceRetained; },
		set voiceRetained(value: boolean) { voiceRetained = value; },
		get importReviewingDraft() { return importSession.reviewingDraft; },
		set importReviewingDraft(value: boolean) { importSession.reviewingDraft = value; },
		get localVoiceAvailable() { return localVoiceAvailable; },
		get toastText() { return toast; },
		dictate,
		dictateRecipe,
		dictateShopping,
		retryVoiceTranscription,
		openVoiceSettings,
		openSettings,
		openButlerControl,
		closeDialog,
		seedRetainedVoiceCapture: (capture: unknown, target: VoiceTarget) => {
			voiceCapture = capture as VoiceCapture;
			voiceTarget = target;
			voiceRetained = true;
		}
	});
`;

function createVoiceWorkflowHarness(options: {
	fetchImpl: typeof fetch;
	initialStorage?: Record<string, string>;
	VoiceCaptureImpl?: unknown;
}) {
	const storage = makeMemoryStorage();
	for (const [key, value] of Object.entries(options.initialStorage ?? {})) {
		storage.setItem(key, value);
	}
	const mounted = mountReactiveScript<VoiceWorkflowHarnessApi>(VOICE_WORKFLOW_REACTIVE_SCRIPT, {
		filename: 'voice-workflow-harness.svelte',
		storage,
		fetch: options.fetchImpl,
		extraGlobals: { HTMLElement: class {} },
		moduleOverrides: options.VoiceCaptureImpl
			? {
					'#lib/voice-capture.ts': {
						VoiceCapture: options.VoiceCaptureImpl
					}
				}
			: undefined
	});
	svelteClient.flush();
	return { api: mounted.api, storage, dispose: mounted.dispose };
}

test('voice-config reactive probe flow gates /api/voice probes on auto/local/settings, preserves voiceApiKey, aborts in-flight probes on cleanup, and tolerates missing AbortController', async () => {
	const voiceRequests: Array<{ signal?: AbortSignal; resolve: (response: Response) => void }> = [];
	const harness = createVoiceProbeHarness({
		initialStorage: {
			'flavorithm-voice:user-cloud': JSON.stringify({
				provider: 'groq',
				model: 'whisper-large-v3-turbo'
			}),
			'flavorithm-voice:user-browser': JSON.stringify({
				provider: 'browser',
				model: ''
			}),
			'flavorithm-voice:user-deepgram': JSON.stringify({
				provider: 'deepgram',
				model: 'nova-3'
			})
		},
		fetchImpl: async (input, init) => {
			const url = String(input);
			if (url === '/api/voice') {
				return new Promise<Response>((resolve) => {
					voiceRequests.push({ signal: init?.signal ?? undefined, resolve });
				});
			}
			return Response.json({ ok: true });
		}
	});

	try {
		const { api } = harness;
		const flushMicrotasks = async () => {
			await new Promise((resolve) => setImmediate(resolve));
			svelteClient.flush();
		};

		// Non-local providers (browser, deepgram, groq) skip eager startup /api/voice fetches.
		for (const id of ['user-browser', 'user-deepgram', 'user-cloud']) {
			svelteClient.flush(() => {
				api.user = {
					id,
					householdId: 'hh-1',
					name: 'Chef',
					email: `${id}@example.com`,
					emailVerified: true
				};
			});
			await flushMicrotasks();
			assert.equal(voiceRequests.length, 0, `must not eagerly probe /api/voice for ${id}`);
		}

		// Opening Settings probes lazily while keeping voiceApiKey intact.
		assert.equal(api.voiceProvider, 'groq');
		svelteClient.flush(() => {
			api.voiceApiKey = 'gsk_in_memory_secret';
			api.modal = 'settings';
		});
		assert.equal(api.voiceApiKey, 'gsk_in_memory_secret');
		assert.equal(voiceRequests.length, 1);
		assert.equal(voiceRequests[0].signal?.aborted, false);

		// Closing Settings before settlement aborts in-flight /api/voice without marking owner probed.
		svelteClient.flush(() => {
			api.modal = '';
		});
		assert.equal(voiceRequests[0].signal?.aborted, true);
		voiceRequests[0].resolve(Response.json({ localAvailable: true }));
		await flushMicrotasks();
		assert.equal(api.localVoiceAvailable, false);
		assert.equal(api.voiceApiKey, 'gsk_in_memory_secret');

		// Reopening Settings retries because the earlier probe was aborted before settlement.
		svelteClient.flush(() => {
			api.modal = 'settings';
		});
		assert.equal(voiceRequests.length, 2);
		voiceRequests[1].resolve(Response.json({ localAvailable: true }));
		await flushMicrotasks();
		assert.equal(api.localVoiceAvailable, true);
		assert.equal(api.voiceApiKey, 'gsk_in_memory_secret');

		// After non-aborted settlement, closing/reopening Settings or switching to local/auto does not re-probe.
		svelteClient.flush(() => {
			api.modal = '';
		});
		svelteClient.flush(() => {
			api.modal = 'settings';
		});
		svelteClient.flush(() => {
			api.voiceProvider = 'local';
			api.modal = '';
		});
		svelteClient.flush(() => {
			api.voiceProvider = 'auto';
		});
		await flushMicrotasks();
		assert.equal(voiceRequests.length, 2);

		// Signing out and back in as an auto-provider user resets localVoiceAvailable and probes once.
		svelteClient.flush(() => {
			api.user = null;
		});
		assert.equal(api.localVoiceAvailable, false);
		svelteClient.flush(() => {
			api.user = {
				id: 'user-auto',
				householdId: 'hh-2',
				name: 'Auto Chef',
				email: 'auto@example.com',
				emailVerified: true
			};
		});
		assert.equal(voiceRequests.length, 3);
		voiceRequests[2].resolve(Response.json({ localAvailable: true }));
		await flushMicrotasks();
		assert.equal(api.localVoiceAvailable, true);
	} finally {
		harness.dispose();
	}

	// VM sandbox without AbortController (matching planner.test.ts) still probes cleanly on auto.
	let noAbortCalls = 0;
	const noAbortHarness = createVoiceProbeHarness({
		includeAbortController: false,
		fetchImpl: async (input, init) => {
			if (String(input) === '/api/voice') {
				noAbortCalls++;
				assert.equal(init, undefined);
				return Response.json({ localAvailable: true });
			}
			return Response.json({ ok: true });
		}
	});
	try {
		svelteClient.flush(() => {
			noAbortHarness.api.user = {
				id: 'user-vm',
				householdId: 'hh-vm',
				name: 'VM Chef',
				email: 'vm@example.com',
				emailVerified: true
			};
		});
		await new Promise((resolve) => setImmediate(resolve));
		svelteClient.flush();
		assert.equal(noAbortCalls, 1);
		assert.equal(noAbortHarness.api.localVoiceAvailable, true);
	} finally {
		noAbortHarness.dispose();
	}
});

test('voice workflow coordinators and +page.svelte preserve #117 voice targets, import reviewingDraft handoff, and dialog/auth/AI guards', async () => {
	const pageSource = readFileSync('src/routes/+page.svelte', 'utf8');
	assert.match(pageSource, /\bshouldClearContextWhenOpeningSettings\(focusTarget,\s*modal\)/);
	assert.match(pageSource, /\brunOpenVoiceSettingsWorkflow\(/);
	assert.match(pageSource, /\brunRetryVoiceTranscriptionWorkflow\(/);
	assert.match(pageSource, /\bprepareVoiceDictationStart\(/);
	assert.match(pageSource, /\bisVoiceDialog\(modal\)/);

	const startedProviders: string[] = [];
	const retriedProviders: string[] = [];
	let cancelledCount = 0;

	class StubVoiceCapture {
		hasRetainedAudio = false;
		async start(opts: { provider: string }) {
			startedProviders.push(opts.provider);
		}
		async retry(opts: { provider: string }) {
			retriedProviders.push(opts.provider);
		}
		cancel() {
			cancelledCount++;
		}
		discard() {}
	}

	let authUser: User | null = null;
	const harness = createVoiceWorkflowHarness({
		VoiceCaptureImpl: StubVoiceCapture,
		fetchImpl: async (input) => {
			if (String(input) === '/api/auth') {
				return Response.json({
					user: authUser,
					authMode: 'local',
					loginUrl: null,
					logoutUrl: null,
					capabilities: { emailDelivery: false, recipeSearch: false }
				});
			}
			return Response.json({ ok: true });
		}
	});

	try {
		const { api } = harness;

		// 1. Signed-out recipe dictation redirects to auth with resumeDialog='import', clears
		// pendingAIContinuation, and leaves #117's reviewed recipe draft untouched.
		svelteClient.flush(() => {
			authUser = null;
			api.user = null;
			api.modal = '';
			api.voiceProvider = 'groq';
			api.importReviewingDraft = true;
			api.pendingAIContinuation = { kind: 'butler' };
			api.dictateRecipe();
		});
		assert.equal(api.modal, 'auth');
		assert.equal(api.resumeDialog, 'import');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.importReviewingDraft, true);
		assert.equal(api.toastText, 'Sign in to use voice transcription.');

		// Closing auth restores 'import', and closing 'import' clears resumeDialog.
		svelteClient.flush(() => api.closeDialog());
		assert.equal(api.modal, 'import');
		assert.equal(api.resumeDialog, '');
		svelteClient.flush(() => api.closeDialog());
		assert.equal(api.modal, '');

		// 2. Signed-in shopping dictation without API key redirects to voice settings with
		// resumeDialog='' so closing Settings returns directly to the Shopping page (#117).
		authUser = {
			id: 'user-guards',
			householdId: 'hh-guards',
			name: 'Chef',
			email: 'chef@example.com',
			emailVerified: true
		};
		svelteClient.flush(() => {
			api.user = authUser;
		});
		svelteClient.flush(() => {
			api.page = 'shopping';
			api.modal = '';
			api.voiceProvider = 'groq';
			api.voiceApiKey = '';
			api.pendingAIContinuation = { kind: 'butler' };
			api.dictateShopping();
		});
		assert.equal(api.modal, 'settings');
		assert.equal(api.resumeDialog, '');
		assert.equal(api.pendingAIContinuation, null);
		assert.equal(api.toastText, 'Add a voice API key in Voice input settings.');
		svelteClient.flush(() => api.closeDialog());
		assert.equal(api.modal, '');
		assert.equal(api.page, 'shopping');

		// 3. Ready recipe dictation opens 'import' and flips reviewingDraft=false so recording starts
		// on the source form (#117), and closing 'import' cancels the active voice session.
		svelteClient.flush(() => {
			api.modal = '';
			api.voiceProvider = 'groq';
			api.voiceApiKey = 'gsk_ready';
			api.importReviewingDraft = true;
			api.dictateRecipe();
		});
		await new Promise((resolve) => setImmediate(resolve));
		svelteClient.flush();
		assert.equal(api.modal, 'import');
		assert.equal(api.importReviewingDraft, false);
		assert.deepEqual(startedProviders, ['groq']);

		const settleAsync = async () => {
			for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
			svelteClient.flush();
		};

		// 4. openButlerControl('settings' / 'voice-settings') preserves voice dialogs in resumeDialog,
		// while plain openSettings() from non-voice modals clears resumeDialog & pendingAIContinuation.
		svelteClient.flush(() => {
			api.modal = 'pantry';
			api.openButlerControl('voice-settings');
		});
		assert.equal(api.modal, 'settings');
		assert.equal(api.resumeDialog, 'pantry');
		await settleAsync();
		svelteClient.flush(() => api.closeDialog());
		assert.equal(api.modal, 'pantry');

		svelteClient.flush(() => {
			api.modal = 'plan';
			api.resumeDialog = 'pantry';
			api.pendingAIContinuation = { kind: 'butler' };
		});
		await api.openSettings();
		svelteClient.flush();
		assert.equal(api.modal, 'settings');
		assert.equal(api.resumeDialog, '');
		assert.equal(api.pendingAIContinuation, null);

		// 5. openVoiceSettings falls back to voiceTarget for 'pantry'/'import' and '' for 'shopping'.
		svelteClient.flush(() => {
			api.modal = '';
			api.voiceTarget = 'import';
			api.openVoiceSettings();
		});
		assert.equal(api.resumeDialog, 'import');
		await settleAsync();
		svelteClient.flush(() => {
			api.modal = '';
			api.voiceTarget = 'shopping';
			api.openVoiceSettings();
		});
		assert.equal(api.resumeDialog, '');
		await settleAsync();

		// 6. retryVoiceTranscription routes auth/settings redirects through redirectVoicePlan, surfaces
		// the 142-char browser retry error, and retries cloud transcription when ready.
		const retained = new StubVoiceCapture();
		retained.hasRetainedAudio = true;
		svelteClient.flush(() => {
			api.modal = 'pantry';
			api.voiceProvider = 'browser';
			api.seedRetainedVoiceCapture(retained, 'pantry');
		});
		await api.retryVoiceTranscription();
		svelteClient.flush();
		assert.equal(api.voiceError.length, 142);
		assert.equal(api.voiceRetained, true);

		svelteClient.flush(() => {
			api.voiceProvider = 'groq';
			api.voiceApiKey = '';
		});
		await api.retryVoiceTranscription();
		svelteClient.flush();
		assert.equal(api.modal, 'settings');
		assert.equal(api.resumeDialog, 'pantry');

		svelteClient.flush(() => {
			api.closeDialog();
			api.voiceApiKey = 'gsk_ready';
		});
		await api.retryVoiceTranscription();
		svelteClient.flush();
		assert.deepEqual(retriedProviders, ['groq']);

		const beforeCancel = cancelledCount;
		svelteClient.flush(() => {
			api.modal = 'pantry';
			api.seedRetainedVoiceCapture(retained, 'pantry');
			api.closeDialog();
		});
		assert.equal(cancelledCount, beforeCancel + 1);
		assert.equal(api.voiceTarget, '');
		await settleAsync();
	} finally {
		harness.dispose();
	}
});

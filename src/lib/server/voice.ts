import { ApiError } from './db.ts';
import { MAX_WAV_BYTES, voiceProviders } from '../voice-config.ts';

const WHISPER_PROBE_TIMEOUT_MS = 2_500;
const WHISPER_PROBE_POSITIVE_TTL_MS = 30_000;
const WHISPER_PROBE_NEGATIVE_TTL_MS = 5_000;
const WHISPER_PROBE_CACHE_MAX_ENTRIES = 16;

type WhisperProbeMode = 'health' | 'direct';

type LocalWhisperProbeEntry = {
	value?: boolean;
	expiresAt: number;
	pending?: Promise<boolean>;
	mode: WhisperProbeMode;
};

let whisperProbeCache = new WeakMap<typeof fetch, Map<string, LocalWhisperProbeEntry>>();

function isSvelteKitServerFetch(fetcher: typeof fetch): boolean {
	if (fetcher.name === 'server_fetch') return true;
	if (fetcher.name !== '') return false;
	const source = Function.prototype.toString.call(fetcher);
	return source.includes('server_fetch(input, init)') && source.includes('.catch(noop)');
}

function whisperProbeFetcherKey(fetcher: typeof fetch): typeof fetch {
	return isSvelteKitServerFetch(fetcher) ? globalThis.fetch : fetcher;
}

function setBoundedProbeEntry(
	entries: Map<string, LocalWhisperProbeEntry>,
	key: string,
	entry: LocalWhisperProbeEntry,
	now: number
): void {
	if (entries.has(key)) {
		entries.delete(key);
		entries.set(key, entry);
		return;
	}
	if (entries.size >= WHISPER_PROBE_CACHE_MAX_ENTRIES) {
		for (const [candidateKey, candidate] of entries) {
			if (!candidate.pending && now >= candidate.expiresAt) {
				entries.delete(candidateKey);
				if (entries.size < WHISPER_PROBE_CACHE_MAX_ENTRIES) break;
			}
		}
	}
	while (entries.size >= WHISPER_PROBE_CACHE_MAX_ENTRIES) {
		const oldest = entries.keys().next().value;
		if (oldest === undefined) break;
		entries.delete(oldest);
	}
	entries.set(key, entry);
}

function isDirectEndpointReachable(response: Response): boolean {
	return (
		response.ok ||
		(response.status >= 400 && response.status < 500 && ![401, 403, 404].includes(response.status))
	);
}

async function runLocalWhisperProbe(
	fetcher: typeof fetch,
	url: URL,
	sanitizedToken: string,
	initialMode: WhisperProbeMode
): Promise<{ available: boolean; mode: WhisperProbeMode }> {
	const headers = new Headers();
	if (sanitizedToken) headers.set('Authorization', `Bearer ${sanitizedToken}`);
	const init: RequestInit = {
		method: 'GET',
		headers,
		redirect: 'error',
		signal: AbortSignal.timeout(WHISPER_PROBE_TIMEOUT_MS)
	};
	const healthUrl = new URL('/health', url);
	const hasDistinctHealthUrl = healthUrl.href !== url.href;
	let currentMode = initialMode;
	try {
		if (currentMode === 'direct' && hasDistinctHealthUrl) {
			const directResponse = await fetcher(url, init);
			void directResponse.body?.cancel().catch(() => {});
			if (directResponse.status === 404) {
				currentMode = 'health';
				const health = await fetcher(healthUrl, init);
				void health.body?.cancel().catch(() => {});
				return { available: health.ok, mode: 'health' };
			}
			return {
				available: isDirectEndpointReachable(directResponse),
				mode: 'direct'
			};
		}

		let fellBackFromMissingHealth = false;
		if (hasDistinctHealthUrl) {
			const health = await fetcher(healthUrl, init);
			void health.body?.cancel().catch(() => {});
			if (health.ok) return { available: true, mode: 'health' };
			if (health.status !== 404 && health.status !== 405) {
				return { available: false, mode: 'health' };
			}
			fellBackFromMissingHealth = true;
		}
		const response = await fetcher(url, init);
		void response.body?.cancel().catch(() => {});
		const available = isDirectEndpointReachable(response);
		return {
			available,
			mode: available && fellBackFromMissingHealth ? 'direct' : 'health'
		};
	} catch {
		return { available: false, mode: currentMode };
	}
}

async function awaitProbeWithSignal(
	pending: Promise<boolean>,
	signal?: AbortSignal
): Promise<boolean> {
	if (!signal) return pending;
	if (signal.aborted) return false;
	let onAbort: (() => void) | undefined;
	const abortedPromise = new Promise<boolean>((resolve) => {
		onAbort = () => resolve(false);
		signal.addEventListener('abort', onAbort, { once: true });
	});
	try {
		return await Promise.race([pending, abortedPromise]);
	} finally {
		if (onAbort) signal.removeEventListener('abort', onAbort);
	}
}

/** Clear the shared Whisper availability probe cache so injected-fetch tests remain isolated. */
export function resetLocalWhisperProbeCache(): void {
	whisperProbeCache = new WeakMap();
}

export function localWhisperUrl(): URL | null {
	try {
		const url = new URL(process.env.WHISPER_TRANSCRIPTION_URL || '');
		if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
			return null;
		return url;
	} catch {
		return null;
	}
}

export async function probeLocalWhisper(
	fetcher: typeof fetch = fetch,
	signal?: AbortSignal
): Promise<boolean> {
	const url = localWhisperUrl();
	if (!url || signal?.aborted) return false;
	const rawToken = process.env.WHISPER_API_KEY?.trim() ?? '';
	const sanitizedToken = rawToken && !/[\r\n]/.test(rawToken) ? rawToken : '';
	const cacheKey = `${url.href}\n${sanitizedToken}`;
	const cache = whisperProbeCache;
	const fetcherKey = whisperProbeFetcherKey(fetcher);
	let entries = cache.get(fetcherKey);
	if (!entries) {
		entries = new Map();
		cache.set(fetcherKey, entries);
	}
	const existing = entries.get(cacheKey);
	if (existing?.pending) {
		setBoundedProbeEntry(entries, cacheKey, existing, Date.now());
		return awaitProbeWithSignal(existing.pending, signal);
	}
	const now = Date.now();
	if (existing && existing.value !== undefined && now < existing.expiresAt) {
		setBoundedProbeEntry(entries, cacheKey, existing, now);
		return existing.value;
	}
	const entry: LocalWhisperProbeEntry = existing ?? {
		expiresAt: 0,
		mode: 'health'
	};
	const pending = runLocalWhisperProbe(fetcher, url, sanitizedToken, entry.mode).then((result) => {
		const settledAt = Date.now();
		entry.pending = undefined;
		entry.value = result.available;
		entry.mode = result.mode;
		entry.expiresAt =
			settledAt +
			(result.available ? WHISPER_PROBE_POSITIVE_TTL_MS : WHISPER_PROBE_NEGATIVE_TTL_MS);
		if (whisperProbeCache === cache && entries.get(cacheKey) === entry) {
			setBoundedProbeEntry(entries, cacheKey, entry, settledAt);
		}
		return result.available;
	});
	entry.pending = pending;
	setBoundedProbeEntry(entries, cacheKey, entry, now);
	return awaitProbeWithSignal(pending, signal);
}

// Accept only the bounded canonical PCM WAV produced by our recorder. No remote file URLs.
export function validateVoiceAudio(bytes: Uint8Array) {
	const b = Buffer.from(bytes);
	if (
		b.length < 46 ||
		b.length > MAX_WAV_BYTES ||
		b.length % 2 ||
		b.toString('ascii', 0, 4) !== 'RIFF' ||
		b.readUInt32LE(4) !== b.length - 8 ||
		b.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
		b.readUInt32LE(16) !== 16 ||
		b.readUInt16LE(20) !== 1 ||
		b.readUInt16LE(22) !== 1 ||
		b.readUInt32LE(24) !== 16000 ||
		b.readUInt32LE(28) !== 32000 ||
		b.readUInt16LE(32) !== 2 ||
		b.readUInt16LE(34) !== 16 ||
		b.toString('ascii', 36, 40) !== 'data' ||
		b.readUInt32LE(40) !== b.length - 44
	) {
		throw new ApiError(400, 'Record up to two minutes of audio using the microphone button.');
	}
}

export async function transcribeVoice(form: FormData, fetcher: typeof fetch, signal?: AbortSignal) {
	const provider = form.get('provider');
	const model = form.get('model');
	const key = form.get('apiKey');
	const language = form.get('language');
	const audio = form.get('audio');
	if (
		typeof provider !== 'string' ||
		!['local', 'groq', 'deepgram'].includes(provider) ||
		typeof model !== 'string' ||
		typeof key !== 'string' ||
		key.length > 2048 ||
		/[\r\n]/.test(key) ||
		typeof language !== 'string' ||
		!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language) ||
		!(audio instanceof File)
	)
		throw new ApiError(400, 'Choose a voice connection and record some audio.');
	if (audio.size > MAX_WAV_BYTES) throw new ApiError(413, 'Keep recordings under two minutes.');
	const bytes = new Uint8Array(await audio.arrayBuffer());
	validateVoiceAudio(bytes);
	const spec = voiceProviders.find((p) => p.id === provider);
	if (
		provider !== 'local' &&
		(!spec || !('models' in spec) || !(spec.models as readonly string[]).includes(model))
	)
		throw new ApiError(400, 'Choose a supported transcription model.');
	if (provider !== 'local' && !key.trim())
		throw new ApiError(400, 'Enter a voice API key in Settings.');
	let url: URL;
	let body: Blob | FormData;
	const headers = new Headers();
	if (provider === 'deepgram') {
		url = new URL('https://api.deepgram.com/v1/listen');
		url.search = new URLSearchParams({
			model,
			smart_format: 'true',
			language: language.split('-')[0],
			mip_opt_out: 'true'
		}).toString();
		headers.set('Authorization', `Token ${key.trim()}`);
		headers.set('Content-Type', 'audio/wav');
		body = new Blob([bytes], { type: 'audio/wav' });
	} else {
		const local = localWhisperUrl();
		if (provider === 'local' && !local)
			throw new ApiError(503, 'Local Whisper is not configured on this installation.');
		url =
			provider === 'local'
				? local!
				: new URL('https://api.groq.com/openai/v1/audio/transcriptions');
		const token = provider === 'local' ? process.env.WHISPER_API_KEY : key.trim();
		if (token) headers.set('Authorization', `Bearer ${token}`);
		const upload = new FormData();
		upload.set('file', new Blob([bytes], { type: 'audio/wav' }), 'recording.wav');
		upload.set('model', provider === 'local' ? process.env.WHISPER_MODEL || 'whisper-1' : model);
		upload.set('response_format', 'json');
		upload.set('language', language.split('-')[0]);
		body = upload;
	}
	try {
		const response = await fetcher(url, {
			method: 'POST',
			headers,
			body,
			redirect: 'error',
			signal: AbortSignal.any([AbortSignal.timeout(90_000), ...(signal ? [signal] : [])])
		});
		if (!response.ok) {
			void response.body?.cancel().catch(() => {});
			if ([401, 403].includes(response.status))
				throw new ApiError(
					401,
					'The voice service rejected its API key. Check Voice input in Settings.'
				);
			if ([402, 429].includes(response.status))
				throw new ApiError(
					429,
					'Voice service usage limit reached. Check your provider quota or try later.'
				);
			throw new ApiError(502, 'The voice service could not transcribe this recording. Try again.');
		}
		if (!response.body) throw new Error('Empty response');
		const reader = response.body.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				size += value.byteLength;
				if (size > 256_000) {
					void reader.cancel().catch(() => {});
					throw new Error('Oversize response');
				}
				chunks.push(value);
			}
		} finally {
			reader.releaseLock();
		}
		const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
		const text =
			provider === 'deepgram'
				? data.results?.channels?.[0]?.alternatives?.[0]?.transcript
				: data.text;
		if (typeof text !== 'string')
			throw new ApiError(
				502,
				'The voice service returned an unexpected response. Check Voice input in Settings and try again.'
			);
		if (!text.trim())
			throw new ApiError(422, 'No speech was detected. Try speaking closer to the microphone.');
		if (text.length > 20_000) throw new Error('Oversize transcript');
		return { text: text.trim() };
	} catch (error) {
		if (error instanceof ApiError) throw error;
		throw new ApiError(
			502,
			'Voice transcription failed or timed out. Check the service and try again.'
		);
	}
}

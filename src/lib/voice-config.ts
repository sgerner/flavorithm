export const voiceProviders = [
	{
		id: 'auto',
		name: 'Automatic',
		help: 'Use local Whisper when available; otherwise use browser dictation.'
	},
	{
		id: 'browser',
		name: 'Browser dictation',
		help: 'No API key. Requires a browser with speech recognition.'
	},
	{
		id: 'local',
		name: 'Local Whisper',
		help: 'Uses the Whisper service configured for this installation.'
	},
	{
		id: 'groq',
		name: 'Groq',
		help: 'Free plan with usage limits; Whisper Turbo is a low-cost paid option.',
		url: 'https://console.groq.com/keys',
		pricing: 'https://console.groq.com/docs/speech-to-text',
		models: ['whisper-large-v3-turbo', 'whisper-large-v3']
	},
	{
		id: 'deepgram',
		name: 'Deepgram',
		help: 'Introductory free credits, then pay-as-you-go. Credits are not a recurring free tier.',
		url: 'https://console.deepgram.com/',
		pricing: 'https://deepgram.com/pricing',
		models: ['nova-3', 'nova-2']
	}
] as const;
export type VoiceProvider = (typeof voiceProviders)[number]['id'];
export type VoiceOptions = { provider: VoiceProvider; model: string; apiKey: string };
export const MAX_VOICE_SECONDS = 120;
export const MAX_WAV_BYTES = 44 + 16000 * 2 * MAX_VOICE_SECONDS;

export function readStoredVoicePreferences(
	storage: Pick<Storage, 'getItem'> | null | undefined,
	owner: string
): { provider: VoiceProvider; model: string } {
	if (owner && storage) {
		try {
			const saved = JSON.parse(storage.getItem(`flavorithm-voice:${owner}`) || '{}');
			const spec = voiceProviders.find((item) => item.id === saved.provider);
			if (spec) {
				const model =
					'models' in spec
						? (spec.models as readonly string[]).includes(saved.model)
							? saved.model
							: spec.models[0]
						: '';
				return { provider: spec.id, model };
			}
		} catch {}
	}
	return { provider: 'auto', model: '' };
}

export function shouldProbeLocalVoice(options: {
	voiceOwner: string;
	probedVoiceOwner: string;
	voiceProvider: VoiceProvider;
	modal: string;
}): boolean {
	return (
		Boolean(options.voiceOwner) &&
		options.probedVoiceOwner !== options.voiceOwner &&
		(options.voiceProvider === 'auto' ||
			options.voiceProvider === 'local' ||
			options.modal === 'settings')
	);
}

export function startLocalVoiceProbe(options: {
	owner: string;
	getCurrentUserId: () => string | undefined;
	setLocalVoiceAvailable: (available: boolean) => void;
	setProbedVoiceOwner: (owner: string) => void;
	fetcher?: typeof fetch;
	AbortControllerCtor?: typeof AbortController;
}): () => void {
	let aborted = false;
	const AbortCtor =
		options.AbortControllerCtor !== undefined
			? options.AbortControllerCtor
			: typeof AbortController !== 'undefined'
				? AbortController
				: undefined;
	const controller = AbortCtor ? new AbortCtor() : undefined;
	const fetcher = options.fetcher ?? fetch;
	fetcher('/api/voice', controller ? { signal: controller.signal } : undefined)
		.then((response) => (response.ok ? response.json() : null))
		.then((data) => {
			if (!aborted && options.getCurrentUserId() === options.owner) {
				options.setLocalVoiceAvailable(Boolean(data?.localAvailable));
			}
		})
		.catch(() => {})
		.finally(() => {
			if (!aborted && options.getCurrentUserId() === options.owner) {
				options.setProbedVoiceOwner(options.owner);
			}
		});
	return () => {
		aborted = true;
		controller?.abort();
	};
}

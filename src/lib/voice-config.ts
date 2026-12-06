import {
	canonicalizePantryCategory,
	hasNonPositiveLeadingQuantity,
	parseIngredientLine,
	roundShoppingQuantity
} from './domain.ts';
import type { ShoppingItem, User } from './types.ts';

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
export type VoiceState = 'idle' | 'recording' | 'transcribing';
export type VoiceDialog = 'pantry' | 'import';
export type VoiceTarget = VoiceDialog | 'shopping';
export type ResumeDialog = '' | VoiceDialog;
export const MAX_VOICE_SECONDS = 120;
export const MAX_WAV_BYTES = 44 + 16000 * 2 * MAX_VOICE_SECONDS;

export function formatVoiceSessionIdentity(
	user: Pick<User, 'id' | 'householdId'> | null | undefined
): string {
	return user?.id ? `${user.id}:${user.householdId ?? ''}` : 'guest';
}

export function isVoiceDialog(value: string): value is VoiceDialog {
	return value === 'pantry' || value === 'import';
}

export function isVoiceTargetActive(
	target: VoiceTarget | '',
	view: {
		modal: string;
		page: string;
		overlay?: boolean;
		reviewingDraft?: boolean;
	}
): boolean {
	if (!target || view.overlay) return false;
	if (target === 'shopping') return view.page === 'shopping' && !view.modal;
	if (target === 'import' && view.reviewingDraft) return false;
	return view.modal === target;
}

function stripTrailingChars(value: string, chars: string): string {
	let end = value.length;
	while (end > 0 && chars.includes(value[end - 1])) {
		end -= 1;
	}
	return end === value.length ? value : value.slice(0, end);
}

export function appendVoiceTranscript(
	current: string,
	transcript: string,
	separator = ', ',
	maxLength?: number
): string {
	const incoming = transcript.trim();
	if (!incoming) return maxLength !== undefined ? current.slice(0, maxLength) : current;
	const existing =
		separator === '\n' ? current.trimEnd() : stripTrailingChars(current, ' \t\r\n,;.').trimEnd();
	const merged = existing ? `${existing}${separator}${incoming}` : incoming;
	return maxLength !== undefined ? merged.slice(0, maxLength) : merged;
}

export type QuickShoppingParseOptions = {
	createId?: () => string;
	split?: boolean;
	typedPrefix?: string;
};

export type QuickShoppingParseResult = {
	items: ShoppingItem[];
	error?: string;
};

function isQuickShoppingDelimiter(code: number): boolean {
	return code === 44 || code === 59 || code === 10 || code === 13;
}

function splitQuickShoppingSegments(chunk: string): string[] {
	const length = chunk.length;
	if (length === 0) return [];
	const segments: string[] = [];
	let segmentStart = 0;
	let bracketCursor = 0;
	let i = 0;
	while (i < length) {
		if (!isQuickShoppingDelimiter(chunk.charCodeAt(i))) {
			i += 1;
			continue;
		}
		let runEnd = i + 1;
		while (runEnd < length && isQuickShoppingDelimiter(chunk.charCodeAt(runEnd))) {
			runEnd += 1;
		}
		if (bracketCursor < runEnd) bracketCursor = runEnd;
		while (bracketCursor < length) {
			const code = chunk.charCodeAt(bracketCursor);
			if (code === 91 || code === 93) break;
			bracketCursor += 1;
		}
		if (bracketCursor < length && chunk.charCodeAt(bracketCursor) === 93) {
			i = runEnd;
			continue;
		}
		const part = chunk.slice(segmentStart, i).trim();
		if (part) segments.push(part);
		segmentStart = runEnd;
		i = runEnd;
	}
	const tail = chunk.slice(segmentStart).trim();
	if (tail) segments.push(tail);
	return segments;
}

function extractQuickShoppingCategory(raw: string): {
	body: string;
	category?: string;
} {
	const trimmed = raw.trim();
	if (!trimmed.endsWith(']')) return { body: trimmed };
	let openBracket = -1;
	for (let i = trimmed.length - 2; i >= 0; i -= 1) {
		const ch = trimmed[i];
		if (ch === ']') break;
		if (ch === '[') {
			openBracket = i;
			break;
		}
	}
	if (openBracket <= 0) return { body: trimmed };
	const body = stripTrailingChars(trimmed.slice(0, openBracket).trim(), '.,;:').trim();
	if (!body) return { body: trimmed };
	const rawCategory = trimmed
		.slice(openBracket + 1, -1)
		.trim()
		.replace(/\s+/g, ' ')
		.slice(0, 100);
	return rawCategory ? { body, category: canonicalizePantryCategory(rawCategory) } : { body };
}

function parseQuickShoppingChunk(
	chunk: string,
	split: boolean,
	createId: () => string
): QuickShoppingParseResult {
	const segments = split ? splitQuickShoppingSegments(chunk) : [chunk.trim()].filter(Boolean);
	const items: ShoppingItem[] = [];
	for (let i = 0; i < segments.length; i++) {
		let value = split ? stripTrailingChars(segments[i], '.').trim() : segments[i];
		if (split && segments.length > 1 && i > 0) {
			value = value.replace(/^([-*•]\s+)?and\s+/i, '$1').trim();
		}
		if (!value) continue;
		const tagged = extractQuickShoppingCategory(value);
		if (!tagged.body) continue;
		if (hasNonPositiveLeadingQuantity(tagged.body)) {
			return { items: [], error: 'Enter a quantity above zero.' };
		}
		const parsed = parseIngredientLine(tagged.body, { maxNameLength: 200 });
		if (!parsed) continue;
		const quantity = Math.min(1_000_000, roundShoppingQuantity(parsed.quantity) || parsed.quantity);
		items.push({
			id: createId(),
			name: parsed.name,
			quantity,
			unit: parsed.unit.slice(0, 40),
			checked: false,
			...(tagged.category ? { category: tagged.category } : {})
		});
	}
	return { items };
}

export function parseQuickShoppingItems(
	input: string,
	options?: (() => string) | QuickShoppingParseOptions
): QuickShoppingParseResult {
	const resolvedOptions: QuickShoppingParseOptions =
		typeof options === 'function' ? { createId: options } : (options ?? {});
	const createId = resolvedOptions.createId ?? (() => globalThis.crypto.randomUUID());
	const split = resolvedOptions.split ?? true;
	const prefix = resolvedOptions.typedPrefix
		? stripTrailingChars(resolvedOptions.typedPrefix, ' \t\r\n,;.').trim()
		: '';
	if (split && prefix) {
		const trimmed = input.trim();
		if (stripTrailingChars(trimmed, ' \t\r\n,;.').trim() === prefix) {
			return parseQuickShoppingChunk(prefix, false, createId);
		}
		if (trimmed.startsWith(prefix)) {
			let idx = prefix.length;
			while (idx < trimmed.length && (trimmed[idx] === ' ' || trimmed[idx] === '\t')) {
				idx += 1;
			}
			let sawSeparator = false;
			while (idx < trimmed.length && isQuickShoppingDelimiter(trimmed.charCodeAt(idx))) {
				sawSeparator = true;
				idx += 1;
			}
			if (sawSeparator) {
				const prefixResult = parseQuickShoppingChunk(prefix, false, createId);
				if (prefixResult.error) return prefixResult;
				const suffixResult = parseQuickShoppingChunk(trimmed.slice(idx).trim(), true, createId);
				if (suffixResult.error) return suffixResult;
				return { items: [...prefixResult.items, ...suffixResult.items] };
			}
		}
	}
	return parseQuickShoppingChunk(input, split, createId);
}

export function resolveVoiceProvider(
	provider: VoiceProvider,
	localAvailable: boolean,
	signedIn: boolean
): Exclude<VoiceProvider, 'auto'> {
	if (provider === 'auto') return localAvailable && signedIn ? 'local' : 'browser';
	return provider;
}

export type VoiceStartPlan =
	| {
			action: 'auth';
			targetDialog: VoiceTarget;
			resumeDialog: ResumeDialog;
			message: string;
	  }
	| {
			action: 'settings';
			targetDialog: VoiceTarget;
			resumeDialog: ResumeDialog;
			message: string;
	  }
	| {
			action: 'start';
			targetDialog: VoiceTarget;
			provider: Exclude<VoiceProvider, 'auto'>;
	  };

export const BROWSER_RETRY_ERROR =
	'Browser dictation cannot transcribe a saved recording. Choose Local Whisper, Groq, or Deepgram in Settings to retry, or discard the recording.';

export function isBrowserRetryProvider(provider: VoiceProvider): provider is 'browser' {
	return provider === 'browser';
}

function resolveResumeDialog(modal: string, target: VoiceTarget): ResumeDialog {
	if (isVoiceDialog(modal)) return modal;
	return isVoiceDialog(target) ? target : '';
}

function voiceSettingsMessage(
	provider: Exclude<VoiceProvider, 'auto'>,
	localAvailable: boolean,
	apiKey: string
): string | null {
	if ((provider === 'groq' || provider === 'deepgram') && !apiKey.trim()) {
		return 'Add a voice API key in Voice input settings.';
	}
	if (provider === 'local' && !localAvailable) {
		return 'Local Whisper needs an endpoint configured by the server operator.';
	}
	return null;
}

export function planVoiceStart(input: {
	forRecipe?: boolean;
	target?: VoiceTarget;
	modal: string;
	provider: VoiceProvider;
	localAvailable: boolean;
	signedIn: boolean;
	apiKey: string;
}): VoiceStartPlan {
	const targetDialog: VoiceTarget = input.target ?? (input.forRecipe ? 'import' : 'pantry');
	const resumeDialog = resolveResumeDialog(input.modal, targetDialog);
	const resolved = resolveVoiceProvider(input.provider, input.localAvailable, input.signedIn);
	if (resolved !== 'browser' && !input.signedIn) {
		return {
			action: 'auth',
			targetDialog,
			resumeDialog,
			message: 'Sign in to use voice transcription.'
		};
	}
	const settingsMessage = voiceSettingsMessage(resolved, input.localAvailable, input.apiKey);
	if (settingsMessage) {
		return {
			action: 'settings',
			targetDialog,
			resumeDialog,
			message: settingsMessage
		};
	}
	return {
		action: 'start',
		targetDialog,
		provider: resolved
	};
}

export type VoiceRetryPlan =
	| {
			action: 'auth';
			resumeDialog: ResumeDialog;
			message: string;
	  }
	| {
			action: 'settings';
			resumeDialog: ResumeDialog;
			message: string;
	  }
	| {
			action: 'error';
			message: string;
	  }
	| {
			action: 'retry';
			provider: 'local' | 'groq' | 'deepgram';
	  };

export function planVoiceRetry(input: {
	modal: string;
	voiceTarget: VoiceTarget;
	provider: VoiceProvider;
	localAvailable: boolean;
	signedIn: boolean;
	apiKey: string;
}): VoiceRetryPlan {
	const resumeDialog = resolveResumeDialog(input.modal, input.voiceTarget);
	if (!input.signedIn) {
		return {
			action: 'auth',
			resumeDialog,
			message: 'Sign in to retry voice transcription.'
		};
	}
	const resolved = resolveVoiceProvider(input.provider, input.localAvailable, input.signedIn);
	const settingsMessage = voiceSettingsMessage(resolved, input.localAvailable, input.apiKey);
	if (settingsMessage) {
		return {
			action: 'settings',
			resumeDialog,
			message: settingsMessage
		};
	}
	if (isBrowserRetryProvider(resolved)) {
		return {
			action: 'error',
			message: BROWSER_RETRY_ERROR
		};
	}
	return {
		action: 'retry',
		provider: resolved
	};
}

export function resolveClosedDialog(
	currentModal: string,
	resumeDialog: ResumeDialog
): { modal: string; resumeDialog: ResumeDialog } {
	if (
		resumeDialog &&
		(currentModal === 'settings' ||
			currentModal === 'auth' ||
			currentModal === 'recover' ||
			currentModal === 'onboarding')
	) {
		return { modal: resumeDialog, resumeDialog: '' };
	}
	return {
		modal: '',
		resumeDialog: isVoiceDialog(currentModal) ? '' : resumeDialog
	};
}

export type VoiceContinuation = {
	surface: VoiceTarget | '';
	reopenSettings: boolean;
};

export function captureVoiceContinuation(input: {
	modal: string;
	page: string;
	voiceTarget: VoiceTarget | '';
	existing?: VoiceContinuation | null;
	reopenSettings?: boolean;
}): VoiceContinuation {
	const surface: VoiceTarget | '' = isVoiceDialog(input.modal)
		? input.modal
		: input.voiceTarget
			? input.voiceTarget
			: input.existing?.surface
				? input.existing.surface
				: input.page === 'shopping'
					? 'shopping'
					: '';
	return {
		surface,
		reopenSettings: Boolean(input.reopenSettings)
	};
}

export function resolveVoicePostAuth(
	continuation: VoiceContinuation | null
):
	| { action: 'none' }
	| { action: 'settings'; continuation: VoiceContinuation }
	| { action: 'surface'; surface: VoiceTarget | ''; continuation: null } {
	if (!continuation) return { action: 'none' };
	if (continuation.reopenSettings) {
		return {
			action: 'settings',
			continuation: { surface: continuation.surface, reopenSettings: false }
		};
	}
	return {
		action: 'surface',
		surface: continuation.surface,
		continuation: null
	};
}

export function resolveClosedVoiceContinuation(
	currentModal: string,
	continuation: VoiceContinuation | null
): {
	handled: boolean;
	modal: string;
	navigateShopping: boolean;
	continuation: VoiceContinuation | null;
} {
	if (
		continuation &&
		(currentModal === 'settings' ||
			currentModal === 'auth' ||
			currentModal === 'recover' ||
			currentModal === 'onboarding')
	) {
		if (isVoiceDialog(continuation.surface)) {
			return {
				handled: true,
				modal: continuation.surface,
				navigateShopping: false,
				continuation: null
			};
		}
		if (continuation.surface === 'shopping') {
			return {
				handled: true,
				modal: '',
				navigateShopping: true,
				continuation: null
			};
		}
		return {
			handled: true,
			modal: '',
			navigateShopping: false,
			continuation: null
		};
	}
	return {
		handled: false,
		modal: '',
		navigateShopping: false,
		continuation: isVoiceDialog(currentModal) ? null : continuation
	};
}

export function planRetainedVoiceTrigger(input: {
	hasRetainedAudio: boolean;
	retainedTarget: VoiceTarget | '';
	target?: VoiceTarget;
	confirmedReplace?: boolean;
	modal: string;
	page: string;
	overlay: boolean;
	reviewingDraft: boolean;
}): 'proceed' | 'reopen' | 'confirm-replace' {
	if (!input.hasRetainedAudio || !input.retainedTarget || input.confirmedReplace) {
		return 'proceed';
	}
	if (input.target && input.target !== input.retainedTarget) {
		return 'proceed';
	}
	const active = isVoiceTargetActive(input.retainedTarget, {
		modal: input.modal,
		page: input.page,
		overlay: input.overlay,
		reviewingDraft: input.reviewingDraft
	});
	return active ? 'confirm-replace' : 'reopen';
}

export function appendDictatedText(target: VoiceTarget, current: string, incoming: string): string {
	const text = incoming.trim();
	if (!text) return target === 'import' ? current.slice(0, 20000) : current;
	if (target === 'import') {
		const base = current.trimEnd();
		return [base, text].filter(Boolean).join('\n').slice(0, 20000);
	}
	const maxLength = target === 'shopping' ? 2000 : 20000;
	const cleaned = stripTrailingChars(text, '.').trim();
	if (!cleaned) return current.slice(0, maxLength);
	return appendVoiceTranscript(current, cleaned, ', ', maxLength);
}

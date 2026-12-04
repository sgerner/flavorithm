import type { Preferences, User } from './types.ts';

export const SCAN_PHOTO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const SCAN_PHOTO_ACCEPT = SCAN_PHOTO_MIME_TYPES.join(',');
export const MAX_SCAN_PHOTO_BYTES = 5 * 1024 * 1024;

export function isSupportedScanPhotoType(mimeType: string): boolean {
	return (SCAN_PHOTO_MIME_TYPES as readonly string[]).includes(mimeType.toLowerCase());
}

export function readScanPhotoDataUrl(file: File, signal?: AbortSignal): Promise<string> {
	if (signal?.aborted) {
		return Promise.reject(new DOMException('Photo staging aborted.', 'AbortError'));
	}
	if (typeof FileReader !== 'undefined') {
		return new Promise((resolve, reject) => {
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
				reject(new DOMException('Photo staging aborted.', 'AbortError'));
			};
			try {
				reader = new FileReader();
			} catch {
				fail();
				return;
			}
			signal?.addEventListener('abort', onAbort, { once: true });
			reader.onload = () => {
				if (
					typeof reader?.result === 'string' &&
					/^data:image\/(?:jpeg|png|webp);base64,/i.test(reader.result)
				) {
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
					reject(new DOMException('Photo staging aborted.', 'AbortError'));
				} else {
					fail();
				}
			};
			try {
				reader.readAsDataURL(file);
			} catch {
				fail();
			}
		});
	}
	return file.arrayBuffer().then(
		(buffer) => {
			if (signal?.aborted) {
				throw new DOMException('Photo staging aborted.', 'AbortError');
			}
			const mime = isSupportedScanPhotoType(file.type) ? file.type.toLowerCase() : 'image/jpeg';
			return `data:${mime};base64,${Buffer.from(buffer).toString('base64')}`;
		},
		() => {
			if (signal?.aborted) {
				throw new DOMException('Photo staging aborted.', 'AbortError');
			}
			throw new Error('Could not read that photo. Try another file.');
		}
	);
}

export type GenerateGuestFilters = Partial<Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>>;

export type PendingAIContinuation =
	| { kind: 'import' }
	| { kind: 'generate'; prompt: string; guestFilters?: GenerateGuestFilters }
	| {
			kind: 'butler';
			prompt: string;
			recipeId?: string;
			servings?: number;
			baseServings?: number;
			fromMeal?: boolean;
			tab?: 'recipe' | 'nutrition';
	  }
	| { kind: 'scan'; returnToPantryModal?: boolean }
	| { kind: 'nutrition'; recipeId: string; servings?: number };

export type ChatGPTConnectionStatus = {
	connected: boolean;
	planEnabled: boolean;
};

export function hasAIConnection(args: {
	user: User | null;
	preferences: Pick<Preferences, 'provider' | 'model'>;
	apiKey: string;
	activeChatGPTAccount?: ChatGPTConnectionStatus;
	usingHostAI?: boolean;
}): boolean {
	if (!args.user) return false;
	if (args.usingHostAI) return true;
	const isPlan = args.preferences.provider === 'chatgpt';
	if (
		(isPlan
			? !args.activeChatGPTAccount?.connected || !args.activeChatGPTAccount.planEnabled
			: !args.apiKey) ||
		!args.preferences.model
	) {
		return false;
	}
	return true;
}

export function captureGenerateGuestFilters(
	current: Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>,
	defaults: Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>
): GenerateGuestFilters | undefined {
	const filters: GenerateGuestFilters = {};
	if (current.maxTime !== defaults.maxTime) filters.maxTime = current.maxTime;
	if (current.diet !== defaults.diet) filters.diet = current.diet;
	if (current.allergies !== defaults.allergies) filters.allergies = current.allergies;
	return Object.keys(filters).length > 0 ? filters : undefined;
}

export function applyGenerateGuestFilters<
	T extends Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>
>(target: T, filters?: GenerateGuestFilters): T {
	if (!filters) return target;
	if (filters.maxTime !== undefined) target.maxTime = filters.maxTime;
	if (filters.diet !== undefined) target.diet = filters.diet;
	if (filters.allergies !== undefined) target.allergies = filters.allergies;
	return target;
}

export type PostSetupResolution = 'settings' | 'resume' | 'none';

export function resolvePostSetupAction(
	continuation: PendingAIContinuation | null,
	aiReady: boolean
): PostSetupResolution {
	if (!continuation) return 'none';
	return aiReady ? 'resume' : 'settings';
}

export function shouldOpenPantryOnScanError(args: {
	aborted: boolean;
	modal: string;
	page: string;
	hasOverlay: boolean;
	fromContinuation: boolean;
}): boolean {
	if (args.aborted) return false;
	if (args.modal === 'pantry') return true;
	if (args.modal || args.hasOverlay) return false;
	return args.page === 'pantry' || args.fromContinuation;
}

export type ButlerOwnerSnapshot<TMessage = unknown, TDraftRecipe = unknown> = {
	messages: TMessage[];
	recipeDrafts: TDraftRecipe[];
	draft: string;
	error: string;
	failedPrompt: string;
	applying: string;
};

export function isGuestButlerOwner(owner: string): boolean {
	return owner === 'guest' || owner.startsWith('guest:');
}

export function isSignedInButlerOwner(owner: string): boolean {
	return Boolean(owner) && !isGuestButlerOwner(owner);
}

export function transitionButlerOwner<TMessage = unknown, TDraftRecipe = unknown>(
	previousOwner: string,
	nextOwner: string,
	current: ButlerOwnerSnapshot<TMessage, TDraftRecipe>
): ButlerOwnerSnapshot<TMessage, TDraftRecipe> {
	const preserveGuestPrompt = isGuestButlerOwner(previousOwner) && isSignedInButlerOwner(nextOwner);
	const pendingPrompt = preserveGuestPrompt
		? current.draft.trim()
			? current.draft
			: current.failedPrompt
		: '';
	return {
		messages: [],
		recipeDrafts: [],
		draft: pendingPrompt,
		error: '',
		failedPrompt: '',
		applying: ''
	};
}

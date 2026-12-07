import { validateThinkingBudget } from './form-validation.ts';
import type { Preferences, User } from './types.ts';

export const SCAN_PHOTO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const SCAN_PHOTO_ACCEPT = SCAN_PHOTO_MIME_TYPES.join(',');

export function isSupportedScanPhotoType(mimeType: string): boolean {
	return (SCAN_PHOTO_MIME_TYPES as readonly string[]).includes(mimeType.toLowerCase());
}

export type GenerateGuestFilters = Partial<Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>>;

export type PendingAIContinuation =
	| { kind: 'import' }
	| { kind: 'generate'; prompt: string; guestFilters?: GenerateGuestFilters }
	| {
			kind: 'butler';
			prompt: string;
			recipeId?: string;
			mealId?: string | null;
			servings?: number;
			baseServings?: number;
			fromMeal?: boolean;
			tab?: 'recipe' | 'nutrition';
	  }
	| { kind: 'scan'; returnToPantryModal?: boolean }
	| { kind: 'nutrition'; recipeId: string; mealId?: string | null; servings?: number }
	| { kind: 'search'; query: string };

export type ChatGPTConnectionStatus = {
	connected: boolean;
	planEnabled: boolean;
};

export function hasAIConnection(args: {
	user: User | null;
	preferences: Pick<Preferences, 'provider' | 'model' | 'reasoning'>;
	apiKey: string;
	activeChatGPTAccount?: ChatGPTConnectionStatus;
	usingHostAI?: boolean;
	modelReasoning?: { budgetMin?: number; budgetMax?: number } | null;
	hasInvalidSettings?: boolean;
}): boolean {
	if (!args.user) return false;
	if (args.usingHostAI) return true;
	if (args.hasInvalidSettings) return false;
	const isPlan = args.preferences.provider === 'chatgpt';
	if (
		(isPlan
			? !args.activeChatGPTAccount?.connected || !args.activeChatGPTAccount.planEnabled
			: !args.apiKey.trim()) ||
		!args.preferences.model.trim()
	) {
		return false;
	}
	const reasoning = args.preferences.reasoning;
	if (reasoning?.enabled !== false && reasoning?.budgetTokens !== undefined) {
		if (
			validateThinkingBudget(reasoning.budgetTokens, args.modelReasoning, {
				enabled: reasoning.enabled
			})
		) {
			return false;
		}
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
	aiReady: boolean,
	returnToSettings = false
): PostSetupResolution {
	if (returnToSettings) return 'settings';
	if (!continuation) return 'none';
	if (continuation.kind === 'search') return 'resume';
	return aiReady ? 'resume' : 'settings';
}

export type ContinuationExitIntent = 'confirm' | 'dismiss';

export type ContinuationDialogExitResolution =
	| { action: 'return-to-login' }
	| { action: 'resume' }
	| { action: 'dismiss' }
	| { action: 'return-to-settings' }
	| { action: 'close' };

export function resolveContinuationDialogExit(args: {
	modal: string;
	intent: ContinuationExitIntent;
	continuation: PendingAIContinuation | null;
	aiReady: boolean;
}): ContinuationDialogExitResolution {
	if (args.modal === 'recover' && args.intent === 'dismiss') {
		return { action: 'return-to-login' };
	}
	if (args.modal === 'delete' && args.continuation) {
		return { action: 'return-to-settings' };
	}
	if (args.modal === 'settings' && args.intent === 'confirm') {
		if (!args.continuation) return { action: 'close' };
		return args.continuation.kind === 'search' || args.aiReady
			? { action: 'resume' }
			: { action: 'dismiss' };
	}
	if ((args.modal === 'settings' || args.modal === 'auth') && args.intent === 'dismiss') {
		return args.continuation ? { action: 'dismiss' } : { action: 'close' };
	}
	return { action: 'close' };
}

export function resolveDismissedScanModal(
	hasStagedScanFile: boolean,
	returnToPantryModal?: boolean
): 'pantry' | '' {
	return hasStagedScanFile || returnToPantryModal ? 'pantry' : '';
}

export function isHostAIFallbackError(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const status = (error as { status?: unknown }).status;
	const code = (error as { code?: unknown }).code;
	return status === 400 || status === 503 || code === 'host_ai_unavailable';
}

export class AISetupRedirectError extends Error {
	readonly code = 'ai_setup_redirect' as const;
	readonly surface: 'auth' | 'settings';

	constructor(surface: 'auth' | 'settings', message: string) {
		super(message);
		this.name = 'AISetupRedirectError';
		this.surface = surface;
	}
}

export function isAISetupRedirectError(error: unknown): error is AISetupRedirectError {
	return Boolean(
		error && typeof error === 'object' && (error as { code?: unknown }).code === 'ai_setup_redirect'
	);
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

export function shouldOpenPantryOnScanSuccess(args: {
	modal: string;
	hasOverlay: boolean;
	hasUndoToast: boolean;
}): boolean {
	if (args.hasUndoToast) return false;
	if (args.modal === 'pantry') return true;
	if (args.modal || args.hasOverlay) return false;
	return true;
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

import { DIET_OPTIONS, normalizeAllergies, normalizeDiet } from './discovery.ts';
import type { Preferences, User } from './types.ts';

export const SCAN_PHOTO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const SCAN_PHOTO_ACCEPT = SCAN_PHOTO_MIME_TYPES.join(',');

export function isSupportedScanPhotoType(mimeType: string): boolean {
	return (SCAN_PHOTO_MIME_TYPES as readonly string[]).includes(mimeType.toLowerCase());
}

export type GenerateGuestFilters = Partial<Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>>;

export type GenerateDraftFilters = Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>;

export type PendingAIContinuation =
	| { kind: 'import' }
	| {
			kind: 'generate';
			prompt: string;
			guestFilters?: GenerateGuestFilters;
			draftFilters?: GenerateDraftFilters;
	  }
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

export function normalizeGenerateDiet(diet: string): string {
	return normalizeDiet(diet);
}

export function createGenerateDraftFilters(
	preferences: Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>
): GenerateDraftFilters {
	return {
		maxTime: preferences.maxTime,
		diet: normalizeGenerateDiet(preferences.diet),
		allergies: preferences.allergies
	};
}

export function captureGenerateGuestFilters(
	current: Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>,
	defaults: Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>
): GenerateGuestFilters | undefined {
	const normalizedDefaults = createGenerateDraftFilters(defaults);
	const filters: GenerateGuestFilters = {};
	if (current.maxTime !== normalizedDefaults.maxTime) filters.maxTime = current.maxTime;
	if (normalizeGenerateDiet(current.diet) !== normalizedDefaults.diet) {
		filters.diet = current.diet;
	}
	if (current.allergies !== normalizedDefaults.allergies) filters.allergies = current.allergies;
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

export function resolveRestoredGenerateFilters(
	accountPreferences: Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>,
	continuation?: Extract<PendingAIContinuation, { kind: 'generate' }> | null
): GenerateDraftFilters {
	const base = createGenerateDraftFilters(accountPreferences);
	if (continuation?.guestFilters) {
		return createGenerateDraftFilters(
			applyGenerateGuestFilters({ ...base }, continuation.guestFilters)
		);
	}
	if (continuation?.draftFilters) {
		return createGenerateDraftFilters(continuation.draftFilters);
	}
	return base;
}

export function mergeGeneratePreferences<
	T extends Pick<Preferences, 'maxTime' | 'diet' | 'allergies'>
>(preferences: T, draftFilters: GenerateDraftFilters): T {
	const canonicalSavedDiet = normalizeDiet(preferences.diet);
	const savedIsCustomDiet =
		canonicalSavedDiet !== 'none' &&
		!DIET_OPTIONS.some((option) => option.value === canonicalSavedDiet);
	const diet =
		savedIsCustomDiet && draftFilters.diet === 'none'
			? canonicalSavedDiet
			: normalizeGenerateDiet(draftFilters.diet);
	const rawAllergies = normalizeAllergies(draftFilters.allergies);
	const allergies =
		rawAllergies === preferences.allergies ? preferences.allergies : rawAllergies.trim();
	return {
		...preferences,
		maxTime: draftFilters.maxTime,
		diet,
		allergies
	};
}

export type PostSetupResolution = 'settings' | 'resume' | 'none';

export function resolvePostSetupAction(
	continuation: PendingAIContinuation | null,
	aiReady: boolean
): PostSetupResolution {
	if (!continuation) return 'none';
	return aiReady ? 'resume' : 'settings';
}

export type ContinuationExitIntent = 'confirm' | 'dismiss';

export type ContinuationDialogExitResolution =
	| { action: 'return-to-login' }
	| { action: 'resume' }
	| { action: 'dismiss' }
	| { action: 'complete-post-setup' }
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
		return { action: 'complete-post-setup' };
	}
	if (args.modal === 'settings' && args.intent === 'confirm') {
		if (!args.continuation) return { action: 'close' };
		return args.aiReady ? { action: 'resume' } : { action: 'dismiss' };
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

export function resolveButlerOwner(
	user: Pick<User, 'id' | 'householdId'> | null,
	retainedDraftOwnerId: string | null = null
): string {
	if (user) return `${user.id}:${user.householdId}`;
	return retainedDraftOwnerId ? `guest:${retainedDraftOwnerId}` : 'guest:';
}

export function isGuestButlerOwner(owner: string): boolean {
	return owner === 'guest' || owner.startsWith('guest:');
}

export function isSignedInButlerOwner(owner: string): boolean {
	return Boolean(owner) && !isGuestButlerOwner(owner);
}

export function extractSignedInButlerUserId(owner: string): string | null {
	if (!isSignedInButlerOwner(owner)) return null;
	const separator = owner.indexOf(':');
	const userId = separator === -1 ? owner : owner.slice(0, separator);
	return userId || null;
}

export function extractExpiredGuestOwnerId(owner: string): string | null {
	if (!owner.startsWith('guest:')) return null;
	const userId = owner.slice('guest:'.length);
	return userId || null;
}

export function shouldPreserveButlerDraftOnOwnerChange(
	previousOwner: string,
	nextOwner: string
): boolean {
	if (
		(previousOwner === 'guest' || previousOwner === 'guest:') &&
		isSignedInButlerOwner(nextOwner)
	) {
		return true;
	}
	const prevUserId = extractSignedInButlerUserId(previousOwner);
	const nextExpiredId = extractExpiredGuestOwnerId(nextOwner);
	if (prevUserId && nextExpiredId && prevUserId === nextExpiredId) {
		return true;
	}
	const prevExpiredId = extractExpiredGuestOwnerId(previousOwner);
	const nextUserId = extractSignedInButlerUserId(nextOwner);
	if (prevExpiredId && nextUserId && prevExpiredId === nextUserId) {
		return true;
	}
	if (prevExpiredId && nextExpiredId && prevExpiredId === nextExpiredId) {
		return true;
	}
	return false;
}

export function transitionButlerOwner<TMessage = unknown, TDraftRecipe = unknown>(
	previousOwner: string,
	nextOwner: string,
	current: ButlerOwnerSnapshot<TMessage, TDraftRecipe>
): ButlerOwnerSnapshot<TMessage, TDraftRecipe> {
	const preservePrompt = shouldPreserveButlerDraftOnOwnerChange(previousOwner, nextOwner);
	const pendingPrompt = preservePrompt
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

export type IdentityDraftDisposition =
	| { action: 'none'; retainedDraftOwnerId: string | null }
	| { action: 'retain-for-expired-user'; retainedDraftOwnerId: string }
	| { action: 'restore-retained-owner'; retainedDraftOwnerId: null }
	| { action: 'keep-guest'; retainedDraftOwnerId: null }
	| { action: 'wipe-all'; retainedDraftOwnerId: null };

export function resolveIdentityDraftDisposition(args: {
	previousUser: Pick<User, 'id' | 'householdId'> | null;
	nextUser: Pick<User, 'id' | 'householdId'> | null;
	retainedDraftOwnerId: string | null;
	managedAuth: boolean;
}): IdentityDraftDisposition {
	const { previousUser, nextUser, retainedDraftOwnerId, managedAuth } = args;
	if (managedAuth) {
		const changed =
			Boolean(previousUser) !== Boolean(nextUser) ||
			Boolean(
				previousUser &&
				nextUser &&
				(previousUser.id !== nextUser.id || previousUser.householdId !== nextUser.householdId)
			);
		return changed
			? { action: 'wipe-all', retainedDraftOwnerId: null }
			: { action: 'none', retainedDraftOwnerId: null };
	}
	if (previousUser && !nextUser) {
		return { action: 'retain-for-expired-user', retainedDraftOwnerId: previousUser.id };
	}
	if (!previousUser && nextUser) {
		if (retainedDraftOwnerId) {
			return retainedDraftOwnerId === nextUser.id
				? { action: 'restore-retained-owner', retainedDraftOwnerId: null }
				: { action: 'wipe-all', retainedDraftOwnerId: null };
		}
		return { action: 'keep-guest', retainedDraftOwnerId: null };
	}
	if (previousUser && nextUser) {
		if (previousUser.id !== nextUser.id || previousUser.householdId !== nextUser.householdId) {
			return { action: 'wipe-all', retainedDraftOwnerId: null };
		}
		return { action: 'none', retainedDraftOwnerId: null };
	}
	return { action: 'none', retainedDraftOwnerId };
}

export function isHostAIFallbackError(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const status = (error as { status?: number }).status;
	const code = (error as { code?: string }).code;
	return status === 400 || status === 503 || code === 'host_ai_unavailable';
}

export function isSessionExpiredError(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const status = (error as { status?: number }).status;
	const code = (error as { code?: string }).code;
	const message = (error as { message?: string }).message;
	return (
		status === 401 &&
		(code === 'session_expired' || message === 'Authentication required' || code === undefined)
	);
}

export class AISetupRedirectError extends Error {
	readonly redirect: 'auth' | 'settings';

	constructor(redirect: 'auth' | 'settings', message = '') {
		super(message);
		this.name = 'AISetupRedirectError';
		this.redirect = redirect;
	}
}

export function isAISetupRedirectError(error: unknown): error is AISetupRedirectError {
	return error instanceof AISetupRedirectError;
}

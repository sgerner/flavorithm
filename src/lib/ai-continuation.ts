import type { Preferences, Recipe, User } from './types.ts';

export const SCAN_PHOTO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const SCAN_PHOTO_ACCEPT = SCAN_PHOTO_MIME_TYPES.join(',');

export function isSupportedScanPhotoType(mimeType: string): boolean {
	return (SCAN_PHOTO_MIME_TYPES as readonly string[]).includes(mimeType.toLowerCase());
}

export function validateScanPhotoFile(
	file: { type: string; size: number },
	maxBytes: number
): string | null {
	if (!isSupportedScanPhotoType(file.type)) {
		return 'Choose a JPG, PNG, or WebP photo.';
	}
	if (file.size > maxBytes) {
		return 'Choose a photo under 20 MB.';
	}
	return null;
}

export function formatRecognizedScanIngredients(
	items: ReadonlyArray<{
		name?: unknown;
		quantity?: unknown;
		unit?: unknown;
		category?: unknown;
	}>,
	formatUnitDisplay: (unit: string) => string
): string {
	return items
		.map((item) => {
			const cleanName = String(item.name ?? '')
				.replace(/[,;\r\n]+/g, ' ')
				.replace(/\s+/g, ' ')
				.trim();
			const cleanCategory = String(item.category ?? '')
				.replace(/[\[\]\r\n]+/g, ' ')
				.replace(/\s+/g, ' ')
				.trim();
			const displayUnit = formatUnitDisplay(String(item.unit ?? ''));
			return cleanCategory
				? `${item.quantity} ${displayUnit} ${cleanName} [${cleanCategory}]`
				: `${item.quantity} ${displayUnit} ${cleanName}`;
		})
		.join('\n');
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

export function canRecordAIContinuation(modal: string): boolean {
	return modal === 'auth' || modal === 'settings';
}

export function recordPendingAIContinuation(options: {
	modal: string;
	continuation: PendingAIContinuation;
	clearResumeDialog: () => void;
	setPendingContinuation: (next: PendingAIContinuation) => void;
}): boolean {
	if (!canRecordAIContinuation(options.modal)) return false;
	options.clearResumeDialog();
	options.setPendingContinuation(options.continuation);
	return true;
}

export function resolveRestoredButlerServings(
	recipe: Pick<Recipe, 'servings'>,
	targetServings: number | undefined,
	baseServings: number | undefined,
	fromMeal: boolean
): number | undefined {
	if (
		!fromMeal &&
		baseServings !== undefined &&
		targetServings === baseServings &&
		recipe.servings !== baseServings
	) {
		return undefined;
	}
	return targetServings;
}

export function runRestoreAIContinuationWorkflow(options: {
	continuation: PendingAIContinuation | null;
	clearPendingContinuation: () => void;
	setModal: (modal: string) => void;
	setPrompt: (prompt: string) => void;
	reopenButler: (prompt: string) => void | Promise<void>;
	pinButlerRecipe?: (pinned: {
		recipeId: string;
		servings: number | undefined;
		baseServings: number;
		fromMeal: boolean;
		tab: 'recipe' | 'nutrition';
	}) => void;
	clearPinnedButlerRecipe?: () => void;
	hasStagedScanFile: () => boolean;
	isAIReady: () => boolean;
	scanStagedPhoto: () => void | Promise<void>;
	findRecipe: (recipeId: string) => Recipe | null;
	selectRecipeForNutrition: (
		recipe: Recipe | null,
		servings: number | undefined,
		tab: 'recipe' | 'nutrition'
	) => void;
}): void {
	const continuation = options.continuation;
	options.clearPendingContinuation();
	if (!continuation) {
		options.setModal('');
		return;
	}
	switch (continuation.kind) {
		case 'import':
			options.setModal('import');
			break;
		case 'generate':
			options.setPrompt(continuation.prompt);
			options.setModal('generate');
			break;
		case 'butler': {
			const recipe = continuation.recipeId ? options.findRecipe(continuation.recipeId) : null;
			if (recipe) {
				options.pinButlerRecipe?.({
					recipeId: recipe.id,
					servings: continuation.servings,
					baseServings: continuation.baseServings ?? recipe.servings,
					fromMeal: Boolean(continuation.fromMeal),
					tab: continuation.tab ?? 'recipe'
				});
			} else {
				options.clearPinnedButlerRecipe?.();
			}
			options.selectRecipeForNutrition(null, undefined, 'recipe');
			options.setModal('');
			void options.reopenButler(continuation.prompt);
			break;
		}
		case 'scan':
			options.setModal('pantry');
			if (options.hasStagedScanFile() && options.isAIReady()) {
				void options.scanStagedPhoto();
			}
			break;
		case 'nutrition': {
			const recipe = options.findRecipe(continuation.recipeId);
			options.selectRecipeForNutrition(
				recipe,
				recipe ? continuation.servings : undefined,
				recipe ? 'nutrition' : 'recipe'
			);
			options.setModal('');
			break;
		}
	}
}

export function runDismissAIContinuationWorkflow(options: {
	continuation: PendingAIContinuation | null;
	clearPendingContinuation: () => void;
	setModal: (modal: string) => void;
	setPrompt: (prompt: string) => void;
	clearPinnedButlerRecipe?: () => void;
	clearStagedScanFile: () => void;
	findRecipe: (recipeId: string) => Recipe | null;
	selectRecipeForNutrition: (
		recipe: Recipe | null,
		servings: number | undefined,
		tab: 'recipe' | 'nutrition'
	) => void;
}): void {
	const continuation = options.continuation;
	options.clearPendingContinuation();
	if (!continuation) {
		options.setModal('');
		return;
	}
	switch (continuation.kind) {
		case 'import':
			options.setModal('import');
			break;
		case 'generate':
			options.setPrompt(continuation.prompt);
			options.setModal('');
			break;
		case 'butler': {
			const recipe = continuation.recipeId ? options.findRecipe(continuation.recipeId) : null;
			options.clearPinnedButlerRecipe?.();
			options.selectRecipeForNutrition(
				recipe,
				recipe
					? resolveRestoredButlerServings(
							recipe,
							continuation.servings,
							continuation.baseServings,
							Boolean(continuation.fromMeal)
						)
					: undefined,
				recipe ? (continuation.tab ?? 'recipe') : 'recipe'
			);
			options.setModal('');
			break;
		}
		case 'scan':
			if (continuation.returnToPantryModal) {
				options.setModal('pantry');
			} else {
				options.clearStagedScanFile();
				options.setModal('');
			}
			break;
		case 'nutrition': {
			const recipe = options.findRecipe(continuation.recipeId);
			options.selectRecipeForNutrition(
				recipe,
				recipe ? continuation.servings : undefined,
				recipe ? 'nutrition' : 'recipe'
			);
			options.setModal('');
			break;
		}
	}
}

export function runCancelScanWorkflow(options: {
	silent?: boolean;
	isScanBusy: () => boolean;
	hasStagedScanFile: () => boolean;
	bumpGeneration: () => void;
	abortActiveScan: () => void;
	setScanBusy: (busy: boolean) => void;
	clearStagedScanFile: () => void;
	clearImageInput: () => void;
	notify: (message: string) => void;
}): boolean {
	if (!options.isScanBusy() && !options.hasStagedScanFile()) return false;
	const wasBusy = options.isScanBusy();
	options.bumpGeneration();
	options.abortActiveScan();
	options.setScanBusy(false);
	options.clearStagedScanFile();
	options.clearImageInput();
	if (!options.silent && wasBusy) {
		options.notify('Photo scan cancelled.');
	}
	return true;
}

export type ScanPantryPhotoWorkflowOptions = {
	file: File;
	fromContinuation?: boolean;
	isBusy: () => boolean;
	getModal: () => string;
	setModal: (modal: string) => void;
	getPage: () => string;
	hasOverlay: () => boolean;
	getStagedScanFile: () => File | null;
	setStagedScanFile: (file: File | null) => void;
	needAI: () => Promise<boolean>;
	ensureVisionSupport?: () => Promise<'ready' | 'busy' | 'unsupported'>;
	onVisionUnsupported?: () => Promise<void> | void;
	recordContinuation: (continuation: PendingAIContinuation) => boolean;
	nextGeneration: () => number;
	getGeneration: () => number;
	setController: (controller: AbortController | undefined) => void;
	setScanBusy: (busy: boolean) => void;
	getOwnerKey: () => string;
	preparePhoto: (file: File, options: { signal: AbortSignal }) => Promise<string>;
	requestVision: (image: string, signal: AbortSignal) => Promise<{ ingredients?: unknown } | null>;
	formatUnitDisplay: (unit: string) => string;
	getPantryInput: () => string;
	setPantryInput: (next: string) => void;
	clearImageInput: () => void;
	notify: (message: string) => void;
};

export async function runScanPantryPhotoWorkflow(
	options: ScanPantryPhotoWorkflowOptions
): Promise<void> {
	if (options.isBusy()) return;
	const startedInPantryModal = options.getModal() === 'pantry';
	options.setStagedScanFile(options.file);
	if (!(await options.needAI())) {
		if (
			!options.recordContinuation({
				kind: 'scan',
				returnToPantryModal: startedInPantryModal
			})
		) {
			options.setModal('pantry');
		}
		return;
	}
	if (options.ensureVisionSupport) {
		const visionStatus = await options.ensureVisionSupport();
		if (visionStatus === 'busy' || options.isBusy()) return;
		if (visionStatus === 'unsupported') {
			await options.onVisionUnsupported?.();
			options.recordContinuation({
				kind: 'scan',
				returnToPantryModal: startedInPantryModal || Boolean(options.fromContinuation)
			});
			options.notify(
				'Your selected model accepts text only and cannot scan photos. Choose a model with image input in Settings.'
			);
			return;
		}
	}
	const generation = options.nextGeneration();
	const currentController = new AbortController();
	options.setController(currentController);
	const owner = options.getOwnerKey();
	options.setScanBusy(true);
	try {
		const image = await options.preparePhoto(options.file, { signal: currentController.signal });
		const result = await options.requestVision(image, currentController.signal);
		if (
			generation !== options.getGeneration() ||
			currentController.signal.aborted ||
			owner !== options.getOwnerKey()
		) {
			return;
		}
		const items = Array.isArray(result?.ingredients) ? result.ingredients : [];
		if (!items.length) {
			if (options.getStagedScanFile() === options.file) {
				options.setStagedScanFile(null);
			}
			options.notify('No ingredients detected in that photo.');
			return;
		}
		const recognized = formatRecognizedScanIngredients(items, options.formatUnitDisplay);
		options.setPantryInput(
			[options.getPantryInput().trim(), recognized].filter(Boolean).join('\n').slice(0, 20_000)
		);
		if (options.getStagedScanFile() === options.file) {
			options.setStagedScanFile(null);
		}
		options.setModal('pantry');
		options.notify('Review what we spotted before adding it.');
	} catch (error) {
		if (generation === options.getGeneration()) {
			if (
				shouldOpenPantryOnScanError({
					aborted: currentController.signal.aborted,
					modal: options.getModal(),
					page: options.getPage(),
					hasOverlay: options.hasOverlay(),
					fromContinuation: Boolean(options.fromContinuation)
				})
			) {
				options.setModal('pantry');
			}
			options.notify(
				currentController.signal.aborted
					? 'Photo scan cancelled.'
					: error instanceof Error && error.message
						? error.message
						: 'Could not recognize ingredients from that photo.'
			);
		}
	} finally {
		if (generation === options.getGeneration()) {
			options.setScanBusy(false);
			options.setController(undefined);
		}
		options.clearImageInput();
	}
}

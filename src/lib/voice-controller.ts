import {
	canAppendImportTranscript,
	isReviewingImportDraft,
	type ImportSession
} from '#lib/import-session.ts';
import type { User } from '#lib/types.ts';
import {
	appendDictatedText,
	isVoiceDialog,
	isVoiceTargetActive,
	parseQuickShoppingItems,
	planVoiceRetry,
	planVoiceStart,
	voiceProviders,
	type QuickShoppingParseResult,
	type ResumeDialog,
	type VoiceOptions,
	type VoiceProvider,
	type VoiceRetryPlan,
	type VoiceStartPlan,
	type VoiceState,
	type VoiceTarget
} from '#lib/voice-config.ts';

export type VoiceBannerElements = {
	sessionEl: HTMLDivElement | null;
	stopButton: HTMLButtonElement | null;
	cancelButton: HTMLButtonElement | null;
	retryButton: HTMLButtonElement | null;
};

export type VoiceCaptureCallbacks = {
	state: (value: VoiceState) => void;
	text: (value: string) => void;
	error: (value: string, status?: number) => void;
	retained?: (value: boolean) => void;
};

export type VoiceCaptureLike = {
	readonly hasRetainedAudio: boolean;
	readonly isStopping?: boolean;
	start: (options: VoiceOptions) => Promise<void>;
	retry: (options: VoiceOptions) => Promise<void>;
	stop: () => void;
	abortUpload?: () => void;
	cancel: () => void;
	discard: () => void;
};

export type VoiceCaptureConstructor = new (callbacks: VoiceCaptureCallbacks) => VoiceCaptureLike;

export type VoiceRecordingBinding = {
	ownerId: string;
	householdId: string;
	sessionIdentity: string;
	target: VoiceTarget;
	importSession: ImportSession | null;
};

export type VoiceControllerSnapshot = {
	provider: VoiceProvider;
	model: string;
	apiKey: string;
	localAvailable: boolean;
	localChecking: boolean;
	state: VoiceState;
	starting: boolean;
	retained: boolean;
	error: string;
	target: VoiceTarget | '';
	ownerId: string;
	householdId: string;
	sessionIdentity: string;
	busy: boolean;
	blocking: boolean;
	shoppingTypedPrefix: string;
	shoppingDictated: boolean;
};

export function formatVoiceSessionIdentity(
	user: Pick<User, 'id' | 'householdId'> | null | undefined
): string {
	return user?.id ? `${user.id}:${user.householdId ?? ''}` : 'guest';
}

export type VoiceControllerHost = {
	getUser: () => User | null;
	getModal: () => string;
	setModal: (modal: string) => void;
	getPage: () => string;
	navigate: (page: string) => void;
	getOverlay: () => boolean;
	getResumeDialog: () => ResumeDialog;
	setResumeDialog: (value: ResumeDialog) => void;
	clearPendingAIContinuation: () => void;
	clearModalError: () => void;
	closeMobileNav: () => void;
	openAuthentication: () => void;
	openVoiceSettingsModal: () => void | Promise<void>;
	recordVoiceContinuation?: (reopenSettings: boolean, target: VoiceTarget | '') => void;
	clearVoiceContinuation?: () => void;
	openImportModal: () => void;
	getImportSession: () => ImportSession;
	getPantryInput: () => string;
	setPantryInput: (value: string) => void;
	getShoppingText: () => string;
	setShoppingText: (value: string) => void;
	notify: (message: string) => void;
	isBlocked?: () => boolean;
	onUnauthorized?: () => void | Promise<void>;
	tick?: () => Promise<void>;
	fetchImpl?: typeof fetch;
	createAbortController?: () => AbortController | undefined;
	getStorage?: () => Pick<Storage, 'getItem'> | null;
	createCapture?: (callbacks: VoiceCaptureCallbacks) => VoiceCaptureLike;
	loadCapture?: () => Promise<VoiceCaptureConstructor>;
	onChange?: (snapshot: VoiceControllerSnapshot) => void;
};

export function createInitialVoiceSnapshot(): VoiceControllerSnapshot {
	return {
		provider: 'auto',
		model: '',
		apiKey: '',
		localAvailable: false,
		localChecking: false,
		state: 'idle',
		starting: false,
		retained: false,
		error: '',
		target: '',
		ownerId: '',
		householdId: '',
		sessionIdentity: '',
		busy: false,
		blocking: false,
		shoppingTypedPrefix: '',
		shoppingDictated: false
	};
}

export function createVoiceController(host: VoiceControllerHost) {
	let provider: VoiceProvider = 'auto';
	let model = '';
	let apiKey = '';
	let localAvailable = false;
	let state: VoiceState = 'idle';
	let activeProvider: VoiceProvider | '' = '';
	let starting = false;
	let retained = false;
	let error = '';
	let binding: VoiceRecordingBinding | null = null;
	let shoppingTypedPrefix = '';
	let shoppingDictated = false;
	let activeAccountId = '';
	let activeHouseholdId = '';
	let availabilityRequestId = 0;
	let startRequestId = 0;
	let probedOwnerId = '';
	let activeProbeOwnerId = '';
	let activeProbeAbort: (() => void) | null = null;

	let capture: VoiceCaptureLike | undefined;
	let returnFocus: HTMLElement | null = null;
	let shoppingMicButton: HTMLButtonElement | null = null;
	let pantryVoiceButton: HTMLButtonElement | null = null;
	let bannerElements: VoiceBannerElements = {
		sessionEl: null,
		stopButton: null,
		cancelButton: null,
		retryButton: null
	};

	const nextTick = () => (host.tick ? host.tick() : Promise.resolve());
	const getBusy = () => starting || state !== 'idle';
	const getBlocking = () =>
		starting || state === 'transcribing' || (state === 'recording' && activeProvider !== 'browser');
	const getTarget = (): VoiceTarget | '' => binding?.target ?? '';
	const getOwnerId = (): string => binding?.ownerId ?? '';
	const getHouseholdId = (): string => binding?.householdId ?? '';
	const getSessionIdentity = (): string => binding?.sessionIdentity ?? '';

	function snapshot(): VoiceControllerSnapshot {
		return {
			provider,
			model,
			apiKey,
			localAvailable,
			localChecking: Boolean(activeProbeAbort),
			state,
			starting,
			retained,
			error,
			target: getTarget(),
			ownerId: getOwnerId(),
			householdId: getHouseholdId(),
			sessionIdentity: getSessionIdentity(),
			busy: getBusy(),
			blocking: getBlocking(),
			shoppingTypedPrefix,
			shoppingDictated
		};
	}

	function emit() {
		host.onChange?.(snapshot());
	}

	function isFocusManagedByVoice(): boolean {
		if (typeof document === 'undefined') return false;
		const active = document.activeElement;
		return (
			!active ||
			active === document.body ||
			active === returnFocus ||
			active === shoppingMicButton ||
			Boolean(bannerElements.sessionEl?.contains(active))
		);
	}

	function isInteractiveFocusElement(el: HTMLElement | null | undefined): el is HTMLElement {
		return Boolean(
			el &&
			el.isConnected &&
			!(el as HTMLButtonElement).disabled &&
			!el.closest?.('[inert], [hidden]')
		);
	}

	function scheduleIdleFocus(endedTarget: VoiceTarget | '', restoreEl: HTMLElement | null) {
		if (!endedTarget) return;
		void nextTick().then(() => {
			if (
				getBusy() ||
				retained ||
				!isVoiceTargetActive(endedTarget, {
					modal: host.getModal(),
					page: host.getPage(),
					overlay: host.getOverlay(),
					reviewingDraft: isReviewingImportDraft(host.getImportSession())
				})
			) {
				return;
			}
			if (isInteractiveFocusElement(restoreEl)) {
				restoreEl.focus({ preventScroll: true });
				return;
			}
			if (endedTarget === 'pantry' && isInteractiveFocusElement(pantryVoiceButton)) {
				pantryVoiceButton.focus({ preventScroll: true });
				return;
			}
			if (typeof document !== 'undefined') {
				const activeDialog = document.querySelector?.<HTMLElement>('[aria-modal="true"]');
				if (activeDialog && !activeDialog.contains?.(document.activeElement)) {
					const dialogControl = activeDialog.querySelector?.<HTMLElement>(
						'button:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"])'
					);
					(isInteractiveFocusElement(dialogControl) ? dialogControl : activeDialog).focus({
						preventScroll: true
					});
				}
			}
		});
	}

	function clearSession(restoreFocus = true) {
		startRequestId += 1;
		const target = getTarget();
		const restoreEl = target === 'shopping' ? (shoppingMicButton ?? returnFocus) : returnFocus;
		const shouldRestore = restoreFocus && Boolean(target) && isFocusManagedByVoice();
		const current = capture;
		capture = undefined;
		current?.cancel();
		starting = false;
		state = 'idle';
		activeProvider = '';
		retained = false;
		error = '';
		binding = null;
		returnFocus = null;
		emit();
		if (shouldRestore) {
			scheduleIdleFocus(target, restoreEl);
		}
	}

	function resetShoppingDraft() {
		if (!shoppingTypedPrefix && !shoppingDictated) return;
		shoppingTypedPrefix = '';
		shoppingDictated = false;
		emit();
	}

	function loadSavedPreferences(ownerId: string) {
		provider = 'auto';
		model = '';
		const storage =
			host.getStorage?.() ??
			(typeof localStorage !== 'undefined' ? (localStorage as Pick<Storage, 'getItem'>) : null);
		if (!storage || !ownerId) return;
		try {
			const saved = JSON.parse(storage.getItem(`flavorithm-voice:${ownerId}`) || '{}');
			const spec = voiceProviders.find((item) => item.id === saved.provider);
			if (spec) {
				provider = spec.id;
				model =
					'models' in spec
						? (spec.models as readonly string[]).includes(saved.model)
							? saved.model
							: spec.models[0]
						: '';
			}
		} catch {
			// Ignore malformed or inaccessible local voice preference JSON.
		}
	}

	function abortActiveProbe() {
		availabilityRequestId++;
		activeProbeAbort?.();
	}

	function resetAvailabilityProbe() {
		abortActiveProbe();
		probedOwnerId = '';
		localAvailable = false;
	}

	function syncAvailability(modalOverride?: string) {
		const ownerId = host.getUser()?.id ?? '';
		const currentModal = modalOverride ?? host.getModal();
		const shouldProbe =
			Boolean(ownerId) &&
			activeAccountId === ownerId &&
			probedOwnerId !== ownerId &&
			(provider === 'auto' || provider === 'local' || currentModal === 'settings');
		if (!shouldProbe) {
			if (activeProbeAbort) {
				abortActiveProbe();
				emit();
			}
			return;
		}
		if (activeProbeAbort) {
			if (activeProbeOwnerId === ownerId) return;
			abortActiveProbe();
		}
		const fetchFn =
			host.fetchImpl ??
			(typeof fetch === 'function'
				? (...args: Parameters<typeof fetch>) => fetch(...args)
				: undefined);
		if (!fetchFn) return;
		const controller = host.createAbortController
			? host.createAbortController()
			: typeof AbortController !== 'undefined'
				? new AbortController()
				: undefined;
		let aborted = false;
		const requestId = ++availabilityRequestId;
		activeProbeOwnerId = ownerId;
		activeProbeAbort = () => {
			aborted = true;
			activeProbeOwnerId = '';
			activeProbeAbort = null;
			controller?.abort();
		};
		emit();
		let requestPromise: Promise<Response>;
		try {
			requestPromise = Promise.resolve(
				controller ? fetchFn('/api/voice', { signal: controller.signal }) : fetchFn('/api/voice')
			);
		} catch {
			requestPromise = Promise.reject(new Error('Voice probe failed'));
		}
		void requestPromise
			.then((res) => (res.ok ? res.json() : null))
			.then((data) => {
				if (!aborted && requestId === availabilityRequestId && host.getUser()?.id === ownerId) {
					localAvailable = Boolean(data?.localAvailable);
				}
			})
			.catch(() => {
				if (!aborted && requestId === availabilityRequestId && host.getUser()?.id === ownerId) {
					localAvailable = false;
				}
			})
			.finally(() => {
				if (!aborted && requestId === availabilityRequestId && host.getUser()?.id === ownerId) {
					probedOwnerId = ownerId;
					activeProbeOwnerId = '';
					activeProbeAbort = null;
					emit();
				}
			});
	}

	function hasRetainedForOwner(userId: string | null | undefined): boolean {
		if (!userId) return false;
		return Boolean(retained && capture?.hasRetainedAudio && binding?.ownerId === userId);
	}

	function hasRetainedForSession(
		user: Pick<User, 'id' | 'householdId'> | null | undefined
	): boolean {
		if (!user?.id) return false;
		return Boolean(
			retained &&
			capture?.hasRetainedAudio &&
			binding?.ownerId === user.id &&
			binding.sessionIdentity === formatVoiceSessionIdentity(user)
		);
	}

	function hasRetainedSessionIdentity(sessionIdentity: string | null | undefined): boolean {
		if (!sessionIdentity) return false;
		return Boolean(
			retained &&
			capture?.hasRetainedAudio &&
			binding?.ownerId &&
			binding.sessionIdentity === sessionIdentity
		);
	}

	function syncUser(user: User | null): {
		preservedRetained: boolean;
		switchedAccount: boolean;
		switchedHousehold: boolean;
	} {
		const nextId = user?.id ?? '';
		const nextHouseholdId = user?.householdId ?? '';
		const nextSessionIdentity = formatVoiceSessionIdentity(user);
		if (!nextId) {
			const hadLocalAvailable = localAvailable;
			resetAvailabilityProbe();
			if (retained && capture?.hasRetainedAudio && binding?.ownerId) {
				activeAccountId = binding.ownerId;
				activeHouseholdId = binding.householdId;
				emit();
				return { preservedRetained: true, switchedAccount: false, switchedHousehold: false };
			}
			if (activeAccountId) {
				clearSession(false);
				shoppingTypedPrefix = '';
				shoppingDictated = false;
				apiKey = '';
				provider = 'auto';
				model = '';
				activeAccountId = '';
				activeHouseholdId = '';
				emit();
			} else if (hadLocalAvailable) {
				emit();
			}
			return { preservedRetained: false, switchedAccount: false, switchedHousehold: false };
		}

		const foreignRetained = Boolean(binding?.ownerId && binding.ownerId !== nextId);
		const switchedAccount = Boolean(
			(activeAccountId && activeAccountId !== nextId) || foreignRetained
		);
		if (switchedAccount) {
			resetAvailabilityProbe();
			clearSession(false);
			shoppingTypedPrefix = '';
			shoppingDictated = false;
			apiKey = '';
			activeAccountId = nextId;
			activeHouseholdId = nextHouseholdId;
			loadSavedPreferences(nextId);
			emit();
			syncAvailability();
			return { preservedRetained: false, switchedAccount: true, switchedHousehold: false };
		}

		const foreignHouseholdRetained = Boolean(
			binding?.ownerId === nextId && binding.sessionIdentity !== nextSessionIdentity
		);
		const switchedHousehold = Boolean(
			(activeAccountId === nextId && activeHouseholdId && activeHouseholdId !== nextHouseholdId) ||
			foreignHouseholdRetained
		);
		if (switchedHousehold) {
			clearSession(false);
			shoppingTypedPrefix = '';
			shoppingDictated = false;
			activeAccountId = nextId;
			activeHouseholdId = nextHouseholdId;
			emit();
			syncAvailability();
			return { preservedRetained: false, switchedAccount: false, switchedHousehold: true };
		}

		if (hasRetainedForSession(user)) {
			activeAccountId = nextId;
			activeHouseholdId = nextHouseholdId;
			emit();
			syncAvailability();
			return { preservedRetained: true, switchedAccount: false, switchedHousehold: false };
		}

		if (activeAccountId !== nextId) {
			resetAvailabilityProbe();
			if (getBusy() && (!binding?.ownerId || binding.sessionIdentity !== nextSessionIdentity)) {
				clearSession(false);
			}
			activeAccountId = nextId;
			activeHouseholdId = nextHouseholdId;
			loadSavedPreferences(nextId);
			emit();
			syncAvailability();
			return { preservedRetained: false, switchedAccount: false, switchedHousehold: false };
		}

		activeHouseholdId = nextHouseholdId;
		syncAvailability();
		return {
			preservedRetained: Boolean(retained),
			switchedAccount: false,
			switchedHousehold: false
		};
	}

	function signOut() {
		resetAvailabilityProbe();
		clearSession(false);
		shoppingTypedPrefix = '';
		shoppingDictated = false;
		apiKey = '';
		provider = 'auto';
		model = '';
		activeAccountId = '';
		activeHouseholdId = '';
		emit();
	}

	function syncView(view: {
		modal: string;
		page: string;
		overlay: boolean;
		reviewingDraft: boolean;
	}) {
		syncAvailability(view.modal);
		const target = getTarget();
		if (!target) return;
		if (getBusy() && !isVoiceTargetActive(target, view)) {
			clearSession(true);
		}
	}

	function clearImportAudio(restoreFocus = false) {
		if (getTarget() === 'import') {
			clearSession(restoreFocus);
		}
	}

	function openSettings() {
		const modal = host.getModal();
		const target = getTarget();
		host.recordVoiceContinuation?.(false, target);
		if (target === 'import') {
			const session = host.getImportSession();
			if (session.reviewingDraft) session.reviewingDraft = false;
		}
		host.clearPendingAIContinuation();
		if (isVoiceDialog(modal)) host.setResumeDialog(modal);
		else if (isVoiceDialog(target)) host.setResumeDialog(target);
		else host.setResumeDialog('');
		if (!retained && error) clearSession(false);
		void host.openVoiceSettingsModal();
	}

	function voicePlanInput(currentModal = host.getModal(), currentUser = host.getUser()) {
		return {
			modal: currentModal,
			provider,
			localAvailable,
			signedIn: Boolean(currentUser),
			apiKey
		};
	}

	function redirectVoicePlan(
		plan: VoiceStartPlan | VoiceRetryPlan,
		options?: { exitCurrentImportReview?: boolean },
		target: VoiceTarget | '' = getTarget()
	): plan is Extract<VoiceStartPlan | VoiceRetryPlan, { action: 'auth' | 'settings' }> {
		if (plan.action !== 'auth' && plan.action !== 'settings') return false;
		if (options?.exitCurrentImportReview) {
			const session = host.getImportSession();
			if (session.reviewingDraft) {
				session.reviewingDraft = false;
			}
		}
		host.clearPendingAIContinuation();
		host.setResumeDialog(plan.resumeDialog);
		const needsSettings =
			plan.action === 'auth' && (provider === 'groq' || provider === 'deepgram') && !apiKey.trim();
		host.recordVoiceContinuation?.(
			needsSettings,
			target || (isVoiceDialog(plan.resumeDialog) ? plan.resumeDialog : '')
		);
		if (plan.action === 'auth') {
			host.openAuthentication();
		} else void host.openVoiceSettingsModal();
		host.notify(plan.message);
		return true;
	}

	function discardRecording() {
		capture?.discard();
		clearSession(true);
	}

	async function retry() {
		const target = getTarget();
		if (getBusy() || host.isBlocked?.() || !target || !binding) return;
		if (!capture?.hasRetainedAudio) {
			if (error) await start(target);
			return;
		}
		const currentUser = host.getUser();
		if (binding.ownerId && currentUser) {
			if (currentUser.id !== binding.ownerId) {
				signOut();
				syncUser(currentUser);
				return;
			}
			if (formatVoiceSessionIdentity(currentUser) !== binding.sessionIdentity) {
				clearSession(false);
				resetShoppingDraft();
				syncUser(currentUser);
				return;
			}
		}
		if (target === 'import') {
			const currentSession = host.getImportSession();
			if (!binding.importSession || currentSession !== binding.importSession) {
				clearSession(false);
				return;
			}
			if (currentSession.reviewingDraft) {
				currentSession.reviewingDraft = false;
			}
		}
		const plan = planVoiceRetry({
			...voicePlanInput(host.getModal(), currentUser),
			voiceTarget: target
		});
		if (redirectVoicePlan(plan, undefined, target)) return;
		if (plan.action === 'error') {
			error = plan.message;
			emit();
			host.notify(plan.message);
			return;
		}
		error = '';
		activeProvider = plan.provider;
		emit();
		await capture.retry({
			provider: plan.provider,
			model,
			apiKey
		});
	}

	function applyShoppingTranscript(text: string) {
		const current = host.getShoppingText();
		if (!shoppingDictated) {
			shoppingTypedPrefix = current.replace(/[\s,;.]+$/, '').trim();
			shoppingDictated = true;
		}
		const next = appendDictatedText('shopping', current, text);
		host.setShoppingText(next);
	}

	function stopFinalizingDictation() {
		if (capture?.isStopping) capture.abortUpload?.();
	}

	function onShoppingInput(nextValue: string) {
		stopFinalizingDictation();
		const trimmed = nextValue.trim();
		if (!trimmed) {
			resetShoppingDraft();
			return;
		}
		if (!shoppingDictated) return;
		if (shoppingTypedPrefix) {
			const stripped = trimmed.replace(/[\s,;.]+$/, '').trim();
			if (stripped === shoppingTypedPrefix) {
				shoppingTypedPrefix = '';
				shoppingDictated = false;
				emit();
				return;
			}
			if (!trimmed.startsWith(shoppingTypedPrefix)) {
				shoppingTypedPrefix = '';
				emit();
			}
		}
	}

	function parseShoppingQuickAdd(raw: string, createId?: () => string): QuickShoppingParseResult {
		return parseQuickShoppingItems(raw, {
			split: shoppingDictated,
			typedPrefix: shoppingTypedPrefix,
			createId
		});
	}

	async function start(target: VoiceTarget) {
		if (getBusy() || host.isBlocked?.()) return;
		const currentModal = host.getModal();
		const currentUser = host.getUser();
		const plan = planVoiceStart({
			...voicePlanInput(currentModal, currentUser),
			target
		});
		if (
			redirectVoicePlan(
				plan,
				{
					exitCurrentImportReview: target === 'import' && currentModal === 'import'
				},
				target
			)
		) {
			return;
		}

		const activeEl =
			typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		clearSession(false);
		host.clearVoiceContinuation?.();
		host.setResumeDialog('');
		returnFocus = target === 'shopping' ? (shoppingMicButton ?? activeEl) : activeEl;

		if (target === 'import') {
			const session = host.getImportSession();
			if (session.reviewingDraft) {
				session.reviewingDraft = false;
			}
			if (host.getModal() !== 'import') host.openImportModal();
		} else if (target === 'pantry') {
			host.closeMobileNav();
			host.clearModalError();
			host.setModal('pantry');
		} else {
			host.closeMobileNav();
			host.clearModalError();
			host.setModal('');
			if (host.getPage() !== 'shopping') host.navigate('shopping');
		}

		const startedUser = host.getUser();
		const startedOwner = startedUser?.id ?? '';
		const startedHouseholdId = startedUser?.householdId ?? '';
		const startedSessionIdentity = formatVoiceSessionIdentity(startedUser);
		const startedImportSession = target === 'import' ? host.getImportSession() : null;
		const requestId = ++startRequestId;
		starting = true;
		activeProvider = plan.provider;
		binding = {
			ownerId: startedOwner,
			householdId: startedHouseholdId,
			sessionIdentity: startedSessionIdentity,
			target,
			importSession: startedImportSession
		};
		emit();

		let instance!: VoiceCaptureLike;
		const callbacks: VoiceCaptureCallbacks = {
			state: (value) => {
				if (capture !== instance) return;
				const focusInVoiceUi = isFocusManagedByVoice();
				state = value;
				if (value === 'idle') activeProvider = '';
				if (value === 'recording') {
					emit();
					if (focusInVoiceUi) {
						void nextTick().then(() => {
							if (capture === instance && state === 'recording') {
								bannerElements.stopButton?.focus();
							}
						});
					}
				} else if (value === 'transcribing') {
					emit();
					if (focusInVoiceUi) {
						void nextTick().then(() => {
							if (capture === instance && state === 'transcribing') {
								bannerElements.cancelButton?.focus();
							}
						});
					}
				} else if (value === 'idle') {
					starting = false;
					if (instance.hasRetainedAudio || error) {
						emit();
						if (focusInVoiceUi) {
							void nextTick().then(() => {
								if (capture === instance && retained) {
									bannerElements.retryButton?.focus();
								}
							});
						}
					} else {
						const endedTarget = getTarget();
						const restoreEl =
							endedTarget === 'shopping' ? (shoppingMicButton ?? returnFocus) : returnFocus;
						binding = null;
						returnFocus = null;
						emit();
						if (focusInVoiceUi) {
							scheduleIdleFocus(endedTarget, restoreEl);
						}
					}
				}
			},
			retained: (value) => {
				if (capture === instance) {
					retained = value;
					emit();
				}
			},
			text: (text) => {
				if (
					capture !== instance ||
					getTarget() !== target ||
					!isVoiceTargetActive(target, {
						modal: host.getModal(),
						page: host.getPage(),
						overlay: host.getOverlay(),
						reviewingDraft: isReviewingImportDraft(host.getImportSession())
					})
				) {
					return;
				}
				const liveUser = host.getUser();
				const liveUserId = liveUser?.id ?? '';
				if (formatVoiceSessionIdentity(liveUser) !== startedSessionIdentity) {
					return;
				}
				if (target === 'import') {
					const liveSession = host.getImportSession();
					if (
						!startedImportSession ||
						!canAppendImportTranscript({
							modal: host.getModal(),
							currentSession: liveSession,
							startedSession: startedImportSession,
							currentUserId: liveUserId || undefined,
							startedUserId: startedOwner || undefined
						})
					) {
						return;
					}
					error = '';
					liveSession.text = appendDictatedText('import', liveSession.text, text);
					emit();
				} else if (target === 'pantry') {
					error = '';
					host.setPantryInput(
						appendDictatedText('pantry', host.getPantryInput(), text).slice(0, 20000)
					);
					emit();
					host.notify('Review your ingredients, then add them.');
				} else {
					error = '';
					applyShoppingTranscript(text);
					emit();
					host.notify('Review your items, then add them.');
				}
			},
			error: (message, status) => {
				if (capture === instance) {
					error = message;
					emit();
					host.notify(message);
					if (status === 401) {
						host.recordVoiceContinuation?.(false, getTarget());
						void host.onUnauthorized?.();
					}
				}
			}
		};

		if (host.createCapture) {
			instance = host.createCapture(callbacks);
		} else {
			void nextTick().then(() => {
				if (requestId === startRequestId && starting && !capture && isFocusManagedByVoice()) {
					bannerElements.cancelButton?.focus();
				}
			});
			try {
				const CaptureClass = host.loadCapture
					? await host.loadCapture()
					: (await import('#lib/voice-capture.ts')).VoiceCapture;
				const stillValid =
					requestId === startRequestId &&
					starting &&
					binding?.target === target &&
					formatVoiceSessionIdentity(host.getUser()) === startedSessionIdentity &&
					(target !== 'import' || host.getImportSession() === startedImportSession) &&
					isVoiceTargetActive(target, {
						modal: host.getModal(),
						page: host.getPage(),
						overlay: host.getOverlay(),
						reviewingDraft: isReviewingImportDraft(host.getImportSession())
					});
				if (!stillValid) {
					if (requestId === startRequestId) {
						clearSession(false);
					}
					return;
				}
				instance = new CaptureClass(callbacks);
			} catch {
				if (requestId !== startRequestId) return;
				const focusInVoiceUi = isFocusManagedByVoice();
				starting = false;
				state = 'idle';
				activeProvider = '';
				error = 'Could not load voice input. Check your connection and try again.';
				emit();
				host.notify(error);
				if (focusInVoiceUi) {
					void nextTick().then(() => {
						if (requestId === startRequestId && error) {
							bannerElements.retryButton?.focus();
						}
					});
				}
				return;
			}
		}

		capture = instance;
		void nextTick().then(() => {
			if (capture === instance && isFocusManagedByVoice()) {
				if (state === 'recording') bannerElements.stopButton?.focus();
				else if (starting) bannerElements.cancelButton?.focus();
			}
		});

		try {
			await instance.start({ provider: plan.provider, model, apiKey });
		} finally {
			if (capture === instance) {
				const focusInVoiceUi = isFocusManagedByVoice();
				starting = false;
				if (state === 'idle' && !instance.hasRetainedAudio && !error) {
					const endedTarget = getTarget();
					const restoreEl =
						endedTarget === 'shopping' ? (shoppingMicButton ?? returnFocus) : returnFocus;
					binding = null;
					returnFocus = null;
					emit();
					if (focusInVoiceUi) {
						scheduleIdleFocus(endedTarget, restoreEl);
					}
				} else {
					emit();
				}
			}
		}
	}

	return {
		get snapshot() {
			return snapshot();
		},
		setProvider(value: VoiceProvider) {
			if (provider === value) return;
			provider = value;
			emit();
			syncAvailability();
		},
		setModel(value: string) {
			if (model === value) return;
			model = value;
			emit();
		},
		setApiKey(value: string) {
			if (apiKey === value) return;
			apiKey = value;
			emit();
		},
		setLocalAvailable(value: boolean) {
			if (localAvailable === value) return;
			localAvailable = value;
			emit();
		},
		setShoppingMicButton(el: HTMLButtonElement | null | undefined) {
			shoppingMicButton = el ?? null;
		},
		setPantryVoiceButton(el: HTMLButtonElement | null | undefined) {
			pantryVoiceButton = el ?? null;
		},
		scheduleIdleFocus,
		setStateForTest(next: {
			target?: VoiceTarget | '';
			starting?: boolean;
			retained?: boolean;
			capture?: VoiceCaptureLike;
		}) {
			if (next.capture !== undefined) {
				capture = next.capture;
			}
			if (next.target !== undefined) {
				if (next.target === '') {
					binding = null;
				} else {
					const currentUser = host.getUser();
					binding = {
						ownerId: currentUser?.id ?? '',
						householdId: currentUser?.householdId ?? '',
						sessionIdentity: formatVoiceSessionIdentity(currentUser),
						target: next.target,
						importSession: next.target === 'import' ? host.getImportSession() : null
					};
				}
			}
			if (next.starting !== undefined) starting = next.starting;
			if (next.retained !== undefined) retained = next.retained;
			emit();
		},
		registerBannerElements(elements: VoiceBannerElements) {
			bannerElements = elements;
		},
		hasRetainedForOwner,
		hasRetainedForSession,
		hasRetainedSessionIdentity,
		syncUser,
		signOut,
		syncView,
		clearSession,
		clearImportAudio,
		openSettings,
		discardRecording,
		retry,
		start,
		stop() {
			capture?.stop();
		},
		stopForInteraction() {
			if (!getBusy() || getBlocking()) return;
			capture?.stop();
		},
		stopFinalizingDictation() {
			if (capture?.isStopping) capture.abortUpload?.();
		},
		dictate() {
			if (getBusy() || host.isBlocked?.()) return;
			void start('pantry');
		},
		dictateRecipe() {
			if (getBusy() || host.isBlocked?.()) return;
			void start('import');
		},
		dictateShopping() {
			if (getBusy() || host.isBlocked?.()) return;
			void start('shopping');
		},
		onShoppingInput,
		resetShoppingDraft,
		parseShoppingQuickAdd,
		destroy() {
			abortActiveProbe();
			clearSession(false);
		}
	};
}

export type ToastItem = {
	id: number;
	message: string;
	owner: string;
	undo: (() => void) | null;
	actionLabel: string;
};

export type StatusSnapshot = {
	buffers: [string, string];
	activeSlot: 0 | 1;
	version: number;
	announcedVersion: number;
	freshInCurrentTurn: boolean;
	owner: string;
	toast: ToastItem | null;
	activeScope: string;
	modalScopes: string[];
};

export type AnnounceOptions = {
	debounce?: number;
};

export type NotifyOptions = {
	owner?: string;
	actionLabel?: string;
};

export type ToastDomEnv = {
	readonly document?: Document;
	readonly window?: Window & typeof globalThis;
	readonly ResizeObserver?: typeof ResizeObserver;
};

export type StickyTopClearanceConfig = {
	target: HTMLElement | null | undefined;
	property: string;
	heightProperty?: string;
	bufferPx?: number;
};

export type StickyTopClearanceOptions =
	| {
			property: string;
			heightProperty?: string;
			bufferPx?: number;
			target?: HTMLElement | null;
	  }
	| ((node: HTMLElement, doc: Document | undefined) => StickyTopClearanceConfig | null | undefined);

const DEFAULT_TOAST_DURATION_MS = 4200;
const DEFAULT_SEARCH_DEBOUNCE_MS = 300;

export function isToastVisibleForOwner(toast: ToastItem | null, owner: string): boolean {
	return Boolean(toast && toast.owner === owner);
}

export function formatUndoAnnouncement(message: string, actionLabel = 'Undo'): string {
	const trimmed = message.trim();
	if (!trimmed) return '';
	const punctuated = /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
	const label = actionLabel.trim() || 'Undo';
	return `${punctuated} ${label} available.`;
}

export function formatRecipeStatus(
	count: number,
	view: string,
	hasSavedRecipes: boolean,
	hasFilterOrQuery: boolean
): string {
	if (view === 'saved') {
		if (count === 0) {
			return hasSavedRecipes || hasFilterOrQuery
				? 'No saved recipes found. Try another search or filter.'
				: 'No saved recipes yet. Tap the bookmark on any recipe to keep it close.';
		}
		return `${count} saved recipe${count === 1 ? '' : 's'} shown.`;
	}
	if (count === 0) {
		return 'No recipes found. Try another search or generate recipes.';
	}
	return `${count} recipe${count === 1 ? '' : 's'} shown.`;
}

export function formatPantryStatus(
	visibleCount: number,
	totalCount: number,
	filter: string,
	hasSearchOrCategory = false
): string {
	if (totalCount === 0) {
		return 'No ingredients yet. Add a few things from your fridge to get started.';
	}
	if (visibleCount === 0) {
		return hasSearchOrCategory
			? 'No matching ingredients. Try another search, category, or expiry filter.'
			: 'No matching ingredients. Try another expiry filter or update a best-before date.';
	}
	if (filter === 'soon') {
		return `${visibleCount} ingredient${visibleCount === 1 ? '' : 's'} expiring soon.`;
	}
	if (filter === 'expired') {
		return `${visibleCount} expired ingredient${visibleCount === 1 ? '' : 's'}.`;
	}
	if (hasSearchOrCategory) {
		return `${visibleCount} matching ingredient${visibleCount === 1 ? '' : 's'} shown.`;
	}
	return `${visibleCount} ingredient${visibleCount === 1 ? '' : 's'} in your pantry.`;
}

export function formatShoppingStatus(
	visibleCount: number,
	totalCount: number,
	checkedCount: number,
	filter: string,
	sourceLabel?: string,
	hasQuery = false
): string {
	const cleanSource = sourceLabel?.trim();
	if (totalCount === 0) {
		return 'Your shopping list is empty.';
	}
	if (visibleCount === 0) {
		if (hasQuery) {
			return cleanSource
				? `No matching shopping items in ${cleanSource}. Try another search.`
				: 'No matching shopping items. Try another search.';
		}
		return cleanSource
			? `All ${checkedCount} ${checkedCount === 1 ? 'item' : 'items'} purchased in ${cleanSource}.`
			: `All ${checkedCount} ${checkedCount === 1 ? 'item' : 'items'} purchased.`;
	}
	if (hasQuery) {
		if (filter === 'unpurchased') {
			return cleanSource
				? `${visibleCount} matching unpurchased ${visibleCount === 1 ? 'item' : 'items'} shown for ${cleanSource}.`
				: `${visibleCount} matching unpurchased ${visibleCount === 1 ? 'item' : 'items'} shown.`;
		}
		return cleanSource
			? `${visibleCount} matching shopping ${visibleCount === 1 ? 'item' : 'items'} shown for ${cleanSource}.`
			: `${visibleCount} matching shopping ${visibleCount === 1 ? 'item' : 'items'} shown.`;
	}
	if (filter === 'unpurchased') {
		return cleanSource
			? `${visibleCount} unpurchased ${visibleCount === 1 ? 'item' : 'items'} shown for ${cleanSource}.`
			: `${visibleCount} unpurchased ${visibleCount === 1 ? 'item' : 'items'} shown.`;
	}
	return cleanSource
		? `${visibleCount} shopping ${visibleCount === 1 ? 'item' : 'items'} shown for ${cleanSource}.`
		: `${visibleCount} shopping ${visibleCount === 1 ? 'item' : 'items'} shown.`;
}

export function formatWebSearchStatus(count: number): string {
	if (count === 0) {
		return 'No online recipes found. Try another search or import a link.';
	}
	return `${count} online recipe${count === 1 ? '' : 's'} found.`;
}

function toLocalCalendarDate(value: Date | string): Date | null {
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? null : value;
	}
	const trimmed = value.trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
	const parsed = new Date(`${trimmed}T12:00:00`);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function formatPlannerWeekStatus(
	weekStart: Date | string,
	weekEnd: Date | string,
	plannedMealCount?: number,
	isCurrentWeek = false
): string {
	const start = toLocalCalendarDate(weekStart);
	const end = toLocalCalendarDate(weekEnd);
	if (!start || !end) return '';
	const startLabel = start.toLocaleDateString('en', { month: 'long', day: 'numeric' });
	const endLabel = end.toLocaleDateString('en', {
		month: start.getMonth() !== end.getMonth() ? 'short' : undefined,
		day: 'numeric'
	});
	const prefix = isCurrentWeek
		? `This week, ${startLabel} – ${endLabel}`
		: `Showing ${startLabel} – ${endLabel}`;
	if (typeof plannedMealCount === 'number' && Number.isFinite(plannedMealCount)) {
		const count = Math.max(0, Math.trunc(plannedMealCount));
		const mealSummary =
			count === 0 ? 'No planned meals' : `${count} planned meal${count === 1 ? '' : 's'}`;
		return `${prefix}. ${mealSummary}.`;
	}
	return `${prefix}.`;
}

export function createStatusStore(options?: {
	toastDurationMs?: number;
	initialOwner?: string;
	domEnv?: ToastDomEnv;
}) {
	const toastDurationMs = options?.toastDurationMs ?? DEFAULT_TOAST_DURATION_MS;
	const subscribers = new Set<(value: StatusSnapshot) => void>();

	let domEnv: ToastDomEnv | undefined = options?.domEnv;
	let buffers: [string, string] = ['', ''];
	let activeSlot: 0 | 1 = 1;
	let version = 0;
	let announcedVersion = 0;
	let freshInCurrentTurn = false;
	let freshTurnToken = 0;
	let currentOwner = options?.initialOwner ?? '';
	let toastId = 0;
	let toast: ToastItem | null = null;
	let toastReturnFocus: HTMLElement | null = null;
	let activeToastNode: HTMLElement | null = null;
	const stickyClearanceOwners = new WeakMap<HTMLElement, Map<string, HTMLElement>>();
	let modalScopes: string[] = [];
	let toastHovered = false;
	let toastFocused = false;
	let debounceTimer: ReturnType<typeof setTimeout> | undefined;
	let toastTimer: ReturnType<typeof setTimeout> | undefined;

	function getDoc(): Document | undefined {
		if (domEnv && 'document' in domEnv) return domEnv.document;
		return typeof document !== 'undefined' ? document : undefined;
	}

	function getWin(): (Window & typeof globalThis) | undefined {
		if (domEnv && 'window' in domEnv) return domEnv.window;
		return typeof window !== 'undefined' ? window : undefined;
	}

	function getResizeObserver(): typeof ResizeObserver | undefined {
		if (domEnv && 'ResizeObserver' in domEnv) return domEnv.ResizeObserver;
		return typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined;
	}

	function setDomEnv(nextEnv?: ToastDomEnv) {
		domEnv = nextEnv;
	}

	function isInsideToast(node: unknown): boolean {
		if (!node || typeof node !== 'object') return false;
		if (
			activeToastNode &&
			(node === activeToastNode ||
				(typeof activeToastNode.contains === 'function' && activeToastNode.contains(node as Node)))
		) {
			return true;
		}
		const candidate = node as { closest?: (selector: string) => unknown };
		return typeof candidate.closest === 'function' && Boolean(candidate.closest('.toast'));
	}

	function isFocusInToast(eventTarget?: unknown): boolean {
		if (isInsideToast(eventTarget)) return true;
		const doc = getDoc();
		const active = doc ? doc.activeElement : null;
		return isInsideToast(active);
	}

	function rememberToastReturnFocus(candidate: unknown) {
		if (!candidate || typeof candidate !== 'object') return;
		const doc = getDoc();
		if (doc && (candidate === doc.body || candidate === doc.documentElement)) return;
		if (isInsideToast(candidate)) return;
		const element = candidate as HTMLElement;
		if (typeof element.focus === 'function') {
			toastReturnFocus = element;
		}
	}

	function canRestoreFocus(target: HTMLElement | null | undefined): target is HTMLElement {
		if (!target || !target.isConnected || typeof target.focus !== 'function') return false;
		if ((target as HTMLElement & { inert?: boolean }).inert) return false;
		if (typeof target.hasAttribute === 'function' && target.hasAttribute('inert')) return false;
		if (typeof target.closest === 'function' && target.closest('[inert]')) return false;
		if ((target as HTMLButtonElement).disabled) return false;
		return true;
	}

	function handleWindowFocusIn(event: FocusEvent) {
		if (isToastVisibleForOwner(toast, currentOwner)) {
			rememberToastReturnFocus(event.target);
		}
	}

	function trackToastClearance(node: HTMLElement, _message?: string) {
		activeToastNode = node;
		const syncClearance = () => {
			const doc = getDoc();
			if (activeToastNode !== node || !doc) return;
			const rectHeight =
				typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect().height : 0;
			const height = Math.max(rectHeight, node.offsetHeight ?? 0);
			if (!(height > 0)) return;
			const win = getWin();
			const computedBottom =
				win && typeof win.getComputedStyle === 'function'
					? Number.parseFloat(win.getComputedStyle(node).bottom)
					: Number.NaN;
			const bottom = Number.isFinite(computedBottom) ? Math.max(0, computedBottom) : 25;
			doc.documentElement?.style?.setProperty?.(
				'--toast-clearance',
				`${Math.ceil(height + bottom + 12)}px`
			);
		};
		const onToastFocusIn = (event: FocusEvent) => {
			rememberToastReturnFocus(event.relatedTarget);
		};
		syncClearance();
		const ResizeObserverCtor = getResizeObserver();
		const observer = ResizeObserverCtor ? new ResizeObserverCtor(() => syncClearance()) : null;
		observer?.observe(node);
		node.addEventListener?.('focusin', onToastFocusIn);
		const initialWin = getWin();
		initialWin?.addEventListener?.('resize', syncClearance);
		return {
			update() {
				syncClearance();
			},
			destroy() {
				observer?.disconnect();
				node.removeEventListener?.('focusin', onToastFocusIn);
				(getWin() ?? initialWin)?.removeEventListener?.('resize', syncClearance);
				if (activeToastNode === node) {
					activeToastNode = null;
					getDoc()?.documentElement?.style?.removeProperty?.('--toast-clearance');
				}
			}
		};
	}

	function trackStickyTopClearance(node: HTMLElement, initialOptions: StickyTopClearanceOptions) {
		let currentOptions = initialOptions;
		let trackedTarget: HTMLElement | null = null;
		let trackedProperties: string[] = [];

		const claimOwner = (target: HTMLElement, prop: string) => {
			let owners = stickyClearanceOwners.get(target);
			if (!owners) {
				owners = new Map();
				stickyClearanceOwners.set(target, owners);
			}
			owners.set(prop, node);
		};

		const releaseOwned = (target: HTMLElement | null, props: string[]) => {
			if (!target || props.length === 0) return;
			const owners = stickyClearanceOwners.get(target);
			for (const prop of props) {
				if (owners?.get(prop) === node) {
					owners.delete(prop);
					target.style?.removeProperty?.(prop);
				}
			}
			if (owners && owners.size === 0) {
				stickyClearanceOwners.delete(target);
			}
		};

		const resolveConfig = (): StickyTopClearanceConfig | null => {
			const doc = getDoc();
			if (typeof currentOptions === 'function') {
				return currentOptions(node, doc) ?? null;
			}
			return {
				target: currentOptions.target !== undefined ? currentOptions.target : doc?.documentElement,
				property: currentOptions.property,
				heightProperty: currentOptions.heightProperty,
				bufferPx: currentOptions.bufferPx
			};
		};

		const syncClearance = () => {
			const config = resolveConfig();
			const target = config?.target ?? null;
			const nextProps = config
				? config.heightProperty
					? [config.property, config.heightProperty]
					: [config.property]
				: [];

			if (trackedTarget && trackedTarget !== target) {
				releaseOwned(trackedTarget, trackedProperties);
				trackedTarget = null;
				trackedProperties = [];
			} else if (trackedTarget) {
				const removed = trackedProperties.filter((prop) => !nextProps.includes(prop));
				if (removed.length > 0) {
					releaseOwned(trackedTarget, removed);
				}
			}

			if (!config || !target) return;

			const rectHeight =
				typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect().height : 0;
			const height = Math.max(rectHeight, node.offsetHeight ?? 0);
			if (!(height > 0)) {
				releaseOwned(target, nextProps);
				trackedTarget = null;
				trackedProperties = [];
				return;
			}

			const bufferPx = config.bufferPx ?? 12;
			trackedTarget = target;
			trackedProperties = nextProps;

			claimOwner(target, config.property);
			target.style?.setProperty?.(config.property, `${Math.ceil(height + bufferPx)}px`);

			if (config.heightProperty) {
				claimOwner(target, config.heightProperty);
				target.style?.setProperty?.(config.heightProperty, `${Math.ceil(height)}px`);
			}
		};

		syncClearance();
		const ResizeObserverCtor = getResizeObserver();
		const observer = ResizeObserverCtor ? new ResizeObserverCtor(() => syncClearance()) : null;
		observer?.observe(node);
		const initialWin = getWin();
		initialWin?.addEventListener?.('resize', syncClearance);

		return {
			update(nextOptions: StickyTopClearanceOptions) {
				currentOptions = nextOptions;
				syncClearance();
			},
			destroy() {
				observer?.disconnect();
				(getWin() ?? initialWin)?.removeEventListener?.('resize', syncClearance);
				releaseOwned(trackedTarget, trackedProperties);
				trackedTarget = null;
				trackedProperties = [];
			}
		};
	}

	function snapshot(): StatusSnapshot {
		return {
			buffers: [buffers[0], buffers[1]],
			activeSlot,
			version,
			announcedVersion,
			freshInCurrentTurn,
			owner: currentOwner,
			toast: isToastVisibleForOwner(toast, currentOwner) ? toast : null,
			activeScope: modalScopes.length ? modalScopes[modalScopes.length - 1] : 'root',
			modalScopes: [...modalScopes]
		};
	}

	function emit() {
		const current = snapshot();
		for (const listener of subscribers) listener(current);
	}

	function clearDebounce() {
		if (debounceTimer !== undefined) {
			clearTimeout(debounceTimer);
			debounceTimer = undefined;
		}
	}

	function clearToastTimer() {
		if (toastTimer !== undefined) {
			clearTimeout(toastTimer);
			toastTimer = undefined;
		}
	}

	function scheduleToastAutoHide() {
		clearToastTimer();
		// Untimed Undo toasts stay visible while the owner remains active and are cleared on reset/owner change.
		if (!toast || toast.undo || toastHovered || toastFocused) return;
		const expectedId = toast.id;
		toastTimer = setTimeout(() => {
			toastTimer = undefined;
			if (toast && toast.id === expectedId && !toast.undo && !toastHovered && !toastFocused) {
				dismissToast();
			}
		}, toastDurationMs);
	}

	function commitAnnouncement(rawMessage: string) {
		const message = rawMessage.trim();
		if (!message) return;
		activeSlot = activeSlot === 0 ? 1 : 0;
		buffers = activeSlot === 0 ? [message, ''] : ['', message];
		version += 1;
		freshInCurrentTurn = true;
		const turn = ++freshTurnToken;
		queueMicrotask(() => {
			if (freshTurnToken === turn && freshInCurrentTurn) {
				freshInCurrentTurn = false;
				emit();
			}
		});
		emit();
	}

	function markAnnounced(consumedVersion = version) {
		const clamped = Math.min(version, Math.max(0, Math.trunc(consumedVersion)));
		if (clamped <= announcedVersion) return;
		announcedVersion = clamped;
		emit();
	}

	function announce(message: string, announceOptions?: AnnounceOptions) {
		const trimmed = message.trim();
		if (!trimmed) return;
		const delay = announceOptions?.debounce ?? 0;
		clearDebounce();
		if (delay > 0) {
			debounceTimer = setTimeout(() => {
				debounceTimer = undefined;
				commitAnnouncement(trimmed);
			}, delay);
			return;
		}
		commitAnnouncement(trimmed);
	}

	function announceDeferred(resolveMessage: () => string, delayMs = DEFAULT_SEARCH_DEBOUNCE_MS) {
		clearDebounce();
		const expectedOwner = currentOwner;
		debounceTimer = setTimeout(() => {
			debounceTimer = undefined;
			if (currentOwner !== expectedOwner) return;
			commitAnnouncement(resolveMessage());
		}, delayMs);
	}

	function setOwner(nextOwner: string) {
		if (currentOwner === nextOwner) return;
		currentOwner = nextOwner;
		clearDebounce();
		clearToastTimer();
		buffers = ['', ''];
		activeSlot = 1;
		announcedVersion = version;
		freshInCurrentTurn = false;
		freshTurnToken += 1;
		toast = null;
		toastReturnFocus = null;
		toastHovered = false;
		toastFocused = false;
		emit();
		if (!activeToastNode) {
			getDoc()?.documentElement?.style?.removeProperty?.('--toast-clearance');
		}
	}

	function dismissToast(forceRestoreFocus = false, restoreFromBody = false) {
		const doc = getDoc();
		const active = doc ? doc.activeElement : null;
		const visibleForCurrentOwner = isToastVisibleForOwner(toast, currentOwner);
		const shouldRestoreFocus =
			visibleForCurrentOwner &&
			(forceRestoreFocus ||
				isInsideToast(active) ||
				(restoreFromBody &&
					Boolean(doc) &&
					(active === doc?.body || active === doc?.documentElement)));
		const returnTarget = toastReturnFocus;
		clearToastTimer();
		toastHovered = false;
		toastFocused = false;
		toastReturnFocus = null;
		const hadToast = Boolean(toast);
		toast = null;
		if (hadToast) emit();
		if (!activeToastNode && doc) {
			doc.documentElement?.style?.removeProperty?.('--toast-clearance');
		}
		if (shouldRestoreFocus && canRestoreFocus(returnTarget)) {
			returnTarget.focus({ preventScroll: true });
		}
	}

	function notify(message: string, undo?: () => void, notifyOptions?: NotifyOptions) {
		const trimmed = message.trim();
		if (!trimmed) return;
		const toastOwner = notifyOptions?.owner ?? currentOwner;
		if (toastOwner !== currentOwner) return;
		const doc = getDoc();
		if (doc) {
			rememberToastReturnFocus(doc.activeElement);
		}
		clearDebounce();
		clearToastTimer();
		toastHovered = false;
		toastFocused = false;
		const id = ++toastId;
		const actionLabel = undo ? notifyOptions?.actionLabel?.trim() || 'Undo' : 'Undo';
		toast = {
			id,
			message: trimmed,
			owner: toastOwner,
			undo: undo ?? null,
			actionLabel
		};
		commitAnnouncement(undo ? formatUndoAnnouncement(trimmed, actionLabel) : trimmed);
		if (!undo) {
			scheduleToastAutoHide();
		}
	}

	function runToastUndo(expectedOwner = currentOwner): boolean {
		if (!toast?.undo) return false;
		if (toast.owner !== currentOwner || toast.owner !== expectedOwner) {
			dismissToast();
			return false;
		}
		const callback = toast.undo;
		const restoreTarget = isFocusInToast() ? toastReturnFocus : null;
		dismissToast();
		callback();
		const doc = getDoc();
		const activeAfter = doc ? doc.activeElement : null;
		if (
			!toast &&
			canRestoreFocus(restoreTarget) &&
			(!doc ||
				!activeAfter ||
				activeAfter === doc.body ||
				activeAfter === doc.documentElement ||
				isInsideToast(activeAfter))
		) {
			restoreTarget.focus({ preventScroll: true });
		}
		return true;
	}

	function setToastHovered(hovered: boolean) {
		if (toastHovered === hovered) return;
		toastHovered = hovered;
		if (!toast || toast.undo) return;
		if (toastHovered || toastFocused) clearToastTimer();
		else scheduleToastAutoHide();
	}

	function setToastFocused(focused: boolean) {
		if (toastFocused === focused) return;
		toastFocused = focused;
		if (!toast || toast.undo) return;
		if (toastHovered || toastFocused) clearToastTimer();
		else scheduleToastAutoHide();
	}

	function registerModal(scopeId: string): () => void {
		if (!modalScopes.includes(scopeId)) {
			modalScopes = [...modalScopes, scopeId];
			emit();
		}
		return () => {
			if (modalScopes.includes(scopeId)) {
				modalScopes = modalScopes.filter((id) => id !== scopeId);
				emit();
			}
		};
	}

	function reset() {
		clearDebounce();
		clearToastTimer();
		buffers = ['', ''];
		activeSlot = 1;
		version = 0;
		announcedVersion = 0;
		freshInCurrentTurn = false;
		freshTurnToken += 1;
		toast = null;
		toastReturnFocus = null;
		modalScopes = [];
		toastHovered = false;
		toastFocused = false;
		emit();
		if (!activeToastNode) {
			getDoc()?.documentElement?.style?.removeProperty?.('--toast-clearance');
		}
	}

	return {
		subscribe(listener: (value: StatusSnapshot) => void) {
			subscribers.add(listener);
			listener(snapshot());
			return () => {
				subscribers.delete(listener);
			};
		},
		get state() {
			return snapshot();
		},
		setDomEnv,
		announce,
		announceDeferred,
		markAnnounced,
		setOwner,
		notify,
		dismissToast,
		runToastUndo,
		isFocusInToast,
		rememberToastReturnFocus,
		handleWindowFocusIn,
		trackToastClearance,
		trackStickyTopClearance,
		setToastHovered,
		setToastFocused,
		registerModal,
		reset
	};
}

export const statusStore = createStatusStore();
export const setStatusDomEnv = statusStore.setDomEnv;
export const announce = statusStore.announce;
export const announceDeferred = statusStore.announceDeferred;
export const markStatusAnnounced = statusStore.markAnnounced;
export const setStatusOwner = statusStore.setOwner;
export const notifyStatus = statusStore.notify;
export const dismissToast = statusStore.dismissToast;
export const runToastUndo = statusStore.runToastUndo;
export const isFocusInToast = statusStore.isFocusInToast;
export const rememberToastReturnFocus = statusStore.rememberToastReturnFocus;
export const handleToastWindowFocusIn = statusStore.handleWindowFocusIn;
export const trackToastClearance = statusStore.trackToastClearance;
export const trackStickyTopClearance = statusStore.trackStickyTopClearance;
export const setToastHovered = statusStore.setToastHovered;
export const setToastFocused = statusStore.setToastFocused;
export const resetStatus = statusStore.reset;

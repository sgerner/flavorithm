/** Keep keyboard focus inside an active modal or drawer and return it cleanly on close. */
export type FocusTrapOptions = {
	enabled?: boolean;
	key?: unknown;
	returnFocus?: HTMLElement | (() => HTMLElement | null | undefined) | null;
	fallbackFocus?: HTMLElement | (() => HTMLElement | null | undefined) | null;
};

type ResolvedOptions = {
	enabled: boolean;
	key: unknown;
	returnFocus?: HTMLElement | (() => HTMLElement | null | undefined) | null;
	fallbackFocus?: HTMLElement | (() => HTMLElement | null | undefined) | null;
};

type TrapEntry = {
	node: HTMLElement;
	returnFocus: HTMLElement | null;
	fallbackFocus: ResolvedOptions['fallbackFocus'];
	deactivate: (exiting?: boolean) => void;
};

const FOCUSABLE_SELECTOR =
	'button:not([disabled]):not([tabindex="-1"]),a[href]:not([tabindex="-1"]),input:not([disabled]):not([tabindex="-1"]),select:not([disabled]):not([tabindex="-1"]),textarea:not([disabled]):not([tabindex="-1"]),details > summary:first-of-type:not([tabindex="-1"]),[tabindex]:not([tabindex="-1"])';

const MAX_RESTORE_MICROTASK_RETRIES = 8;

const activeTraps: TrapEntry[] = [];
let originalOverflow = '';
let handoffFocus: HTMLElement | null = null;
let handoffClosingNode: HTMLElement | null = null;
let handoffOverflow: string | null = null;
let restoreGeneration = 0;
let cancelPendingRestore: (() => void) | null = null;

export function activeFocusedElement(): HTMLElement | null {
	if (typeof document === 'undefined') return null;
	const active = document.activeElement as HTMLElement | null;
	if (!active || active === document.body || active === document.documentElement) return null;
	return active;
}

function resolveOptions(param?: FocusTrapOptions | boolean): ResolvedOptions {
	if (typeof param === 'boolean') return { enabled: param, key: undefined };
	return {
		enabled: param?.enabled ?? true,
		key: param?.key,
		returnFocus: param?.returnFocus,
		fallbackFocus: param?.fallbackFocus
	};
}

function resolveReturnElement(
	target: ResolvedOptions['returnFocus'],
	fallback: HTMLElement | null
): HTMLElement | null {
	const explicit = typeof target === 'function' ? target() : target;
	return explicit ?? fallback;
}

function isFirstSummaryOfDetails(el: Element): boolean {
	const parent = el.parentElement;
	if (!parent || parent.tagName.toUpperCase() !== 'DETAILS') return false;
	for (const child of Array.from(parent.children)) {
		if (child.tagName.toUpperCase() === 'SUMMARY') return child === el;
	}
	return false;
}

export function focusableControls(node: HTMLElement): HTMLElement[] {
	return queryFocusableControls(node, {
		boundary: node,
		requireConnected: false,
		requireLayout: false,
		checkDisabled: false,
		inertAttributeOnly: true,
		requireTabOrder: false
	});
}

function isUsableFocusTarget(
	el: HTMLElement | null | undefined,
	closingNode: HTMLElement
): el is HTMLElement {
	if (!el) return false;
	const doc = closingNode.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
	if (doc && (el === doc.body || el === doc.documentElement)) return false;
	if (!el.isConnected || closingNode.contains(el)) return false;
	if ((el as { disabled?: boolean }).disabled) return false;
	return isVisibleElement(el, { requireConnected: false, requireLayout: false });
}

function resolveFallbackTarget(
	fallbackFocus: ResolvedOptions['fallbackFocus'],
	closingNode: HTMLElement
): HTMLElement | null {
	const explicit = typeof fallbackFocus === 'function' ? fallbackFocus() : fallbackFocus;
	if (isUsableFocusTarget(explicit, closingNode)) return explicit;
	const doc = closingNode.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
	if (!doc || typeof doc.querySelector !== 'function') return null;
	const mainTarget = doc.querySelector<HTMLElement>('#kitchen-content, main, [role="main"]');
	return isUsableFocusTarget(mainTarget, closingNode) ? mainTarget : null;
}

function hasExternalActiveFocus(
	targets: Array<HTMLElement | null>,
	closingNode: HTMLElement
): boolean {
	const doc = closingNode.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
	const active = (doc?.activeElement ?? null) as HTMLElement | null;
	return Boolean(
		active &&
		active !== doc?.body &&
		active !== doc?.documentElement &&
		!targets.includes(active) &&
		active.isConnected &&
		!closingNode.contains(active) &&
		!active.closest('[inert], [hidden], [data-focus-backdrop]')
	);
}

function scheduleFocusRestore(
	returnTarget: HTMLElement | null,
	fallbackFocus: ResolvedOptions['fallbackFocus'],
	closingNode: HTMLElement,
	expectedTopTrap: TrapEntry | null = null
) {
	cancelPendingRestore?.();
	const token = ++restoreGeneration;
	const doc = closingNode.ownerDocument ?? (typeof document !== 'undefined' ? document : null);

	let restoreObserver: MutationObserver | null = null;
	let observedCandidate: HTMLElement | null = null;
	let rafId: number | null = null;
	let cleaned = false;
	let retries = 0;

	const clearClosingNodeFocus = () => {
		const active = (doc?.activeElement ?? null) as HTMLElement | null;
		if (
			active &&
			(closingNode.contains(active) || !active.isConnected || active.closest('[inert]'))
		) {
			active.blur?.();
		}
	};

	const onExternalFocusIn = () => {
		if (expectedTopTrap) return;
		const fallback = resolveFallbackTarget(fallbackFocus, closingNode);
		if (hasExternalActiveFocus([returnTarget, fallback], closingNode)) cleanup();
	};

	const cleanup = () => {
		if (cleaned) return;
		cleaned = true;
		restoreObserver?.disconnect();
		restoreObserver = null;
		observedCandidate = null;
		if (rafId !== null && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(rafId);
		}
		rafId = null;
		if (doc && typeof doc.removeEventListener === 'function') {
			doc.removeEventListener('focusin', onExternalFocusIn);
		}
		if (cancelPendingRestore === cleanup) cancelPendingRestore = null;
	};
	cancelPendingRestore = cleanup;

	const observeInertAncestors = (candidate: HTMLElement) => {
		if (typeof MutationObserver === 'undefined') return;
		if (restoreObserver && observedCandidate === candidate) return;
		restoreObserver?.disconnect();
		restoreObserver = new MutationObserver(() => {
			attempt();
		});
		observedCandidate = candidate;
		let current: HTMLElement | null = candidate;
		while (current) {
			restoreObserver.observe(current, { attributes: true, attributeFilter: ['inert'] });
			current = current.parentElement;
		}
		if (!expectedTopTrap && doc && typeof doc.addEventListener === 'function') {
			doc.addEventListener('focusin', onExternalFocusIn);
		}
	};

	const attempt = (): 'done' | 'inert' => {
		if (
			cleaned ||
			token !== restoreGeneration ||
			(activeTraps.at(-1) ?? null) !== expectedTopTrap
		) {
			cleanup();
			return 'done';
		}
		handoffFocus = null;
		handoffClosingNode = null;
		handoffOverflow = null;

		if (expectedTopTrap) {
			const parentNode = expectedTopTrap.node;
			if (!parentNode.isConnected) {
				cleanup();
				return 'done';
			}
			if (parentNode.closest('[inert]')) {
				clearClosingNodeFocus();
				observeInertAncestors(parentNode);
				return 'inert';
			}
			const primary =
				isUsableFocusTarget(returnTarget, closingNode) && parentNode.contains(returnTarget)
					? returnTarget
					: null;
			if (primary && !primary.closest('[inert]')) {
				primary.focus({ preventScroll: true });
				cleanup();
				return 'done';
			}
			if (isVisibleElement(parentNode, { requireConnected: false, requireLayout: false })) {
				(focusableControls(parentNode)[0] || parentNode).focus({ preventScroll: true });
			}
			cleanup();
			return 'done';
		}

		const fallback = resolveFallbackTarget(fallbackFocus, closingNode);
		if (hasExternalActiveFocus([returnTarget, fallback], closingNode)) {
			cleanup();
			return 'done';
		}

		const primary = isUsableFocusTarget(returnTarget, closingNode) ? returnTarget : null;
		if (primary) {
			if (!primary.closest('[inert]')) {
				primary.focus({ preventScroll: true });
				cleanup();
				return 'done';
			}
			if (retries >= MAX_RESTORE_MICROTASK_RETRIES && fallback && !fallback.closest('[inert]')) {
				fallback.focus({ preventScroll: true });
				cleanup();
				return 'done';
			}
			clearClosingNodeFocus();
			observeInertAncestors(primary);
			return 'inert';
		}

		if (fallback) {
			if (!fallback.closest('[inert]')) {
				fallback.focus({ preventScroll: true });
				cleanup();
				return 'done';
			}
			clearClosingNodeFocus();
			observeInertAncestors(fallback);
			return 'inert';
		}

		clearClosingNodeFocus();
		cleanup();
		return 'done';
	};

	const pollMicrotask = () => {
		if (attempt() !== 'inert') return;
		if (rafId === null && typeof requestAnimationFrame === 'function') {
			rafId = requestAnimationFrame(() => {
				rafId = null;
				if (attempt() === 'inert' && restoreObserver === null) cleanup();
			});
		}
		if (retries < MAX_RESTORE_MICROTASK_RETRIES) {
			retries += 1;
			queueMicrotask(pollMicrotask);
		} else if (restoreObserver === null && rafId === null) {
			cleanup();
		}
	};

	queueMicrotask(pollMicrotask);
}

export function focusTrap(node: HTMLElement, param?: FocusTrapOptions | boolean) {
	let options = resolveOptions(param);
	let active = false;
	let focusGeneration = 0;
	let inertObserver: MutationObserver | null = null;

	const entry: TrapEntry = {
		node,
		returnFocus: null,
		fallbackFocus: options.fallbackFocus,
		deactivate
	};

	function focusInitial() {
		const token = ++focusGeneration;
		const applyFocus = () => {
			if (
				!active ||
				token !== focusGeneration ||
				activeTraps.at(-1) !== entry ||
				node.inert ||
				node.hidden ||
				!node.isConnected ||
				node.closest('[hidden], [inert]')
			) {
				return true;
			}
			const controls = focusableControls(node);
			const preferred = controls.find((control) =>
				control.hasAttribute('data-dialog-initial-focus')
			);
			(preferred || controls[0] || node).focus({ preventScroll: !preferred });
			return node.contains(document.activeElement);
		};
		queueMicrotask(() => {
			if (!applyFocus() && typeof requestAnimationFrame === 'function') {
				requestAnimationFrame(() => {
					if (!node.contains(document.activeElement)) applyFocus();
				});
			}
		});
	}

	function keydown(event: KeyboardEvent) {
		if (event.key !== 'Tab' || !active || activeTraps.at(-1) !== entry) return;
		const elements = focusableControls(node);
		if (!elements.length) {
			event.preventDefault();
			node.focus();
			return;
		}
		const first = elements[0];
		const last = elements[elements.length - 1];
		const current = document.activeElement as HTMLElement | null;
		if (!current || !node.contains(current)) {
			event.preventDefault();
			(event.shiftKey ? last : first).focus();
		} else if (event.shiftKey && (current === first || current === node)) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && (current === last || current === node)) {
			event.preventDefault();
			first.focus();
		}
	}

	function outrostart(event: Event) {
		if (event.target === node) deactivate(true);
	}

	function deactivate(exiting = false) {
		if (!active) {
			if (exiting) node.removeAttribute('aria-modal');
			return;
		}
		active = false;
		focusGeneration += 1;
		node.removeEventListener('keydown', keydown);
		node.removeEventListener('outrostart', outrostart);
		inertObserver?.disconnect();
		inertObserver = null;
		if (exiting) node.removeAttribute('aria-modal');

		const index = activeTraps.indexOf(entry);
		if (index === -1) return;

		const dynamicReturn =
			typeof options.returnFocus === 'function' ? options.returnFocus() : undefined;
		const returnTarget =
			dynamicReturn === null
				? null
				: (dynamicReturn ?? entry.returnFocus ?? resolveReturnElement(options.returnFocus, null));
		const wasTop = index === activeTraps.length - 1;
		if (!wasTop) {
			const next = activeTraps[index + 1];
			if (
				next &&
				(!next.returnFocus || !next.returnFocus.isConnected || node.contains(next.returnFocus))
			) {
				next.returnFocus = returnTarget;
				if (!next.fallbackFocus) next.fallbackFocus = entry.fallbackFocus;
			}
			activeTraps.splice(index, 1);
			return;
		}

		activeTraps.splice(index, 1);
		const parentTrap = activeTraps.at(-1) ?? null;
		if (!parentTrap) {
			document.body.style.overflow = originalOverflow;
			handoffOverflow = originalOverflow;
		}
		handoffFocus = returnTarget;
		handoffClosingNode = node;
		scheduleFocusRestore(returnTarget, entry.fallbackFocus, node, parentTrap);
	}

	function activate() {
		if (active) return;
		for (const stale of [...activeTraps]) {
			if (stale.node.inert) stale.deactivate(true);
		}
		const previous = activeFocusedElement();
		const explicitReturn = resolveReturnElement(options.returnFocus, null);
		entry.returnFocus =
			handoffFocus !== null
				? explicitReturn &&
					explicitReturn.isConnected &&
					!handoffClosingNode?.contains(explicitReturn)
					? explicitReturn
					: handoffFocus
				: (explicitReturn ?? previous);
		entry.fallbackFocus = options.fallbackFocus;

		if (activeTraps.length === 0) {
			originalOverflow = handoffOverflow ?? document.body.style.overflow;
		}
		handoffFocus = null;
		handoffClosingNode = null;
		handoffOverflow = null;
		restoreGeneration += 1;
		cancelPendingRestore?.();

		active = true;
		activeTraps.push(entry);

		document.body.style.overflow = 'hidden';
		node.addEventListener('keydown', keydown);
		node.addEventListener('outrostart', outrostart);

		if (typeof MutationObserver !== 'undefined') {
			inertObserver = new MutationObserver(() => {
				if (node.inert) deactivate(true);
			});
			inertObserver.observe(node, { attributes: true, attributeFilter: ['inert'] });
		}

		focusInitial();
	}

	if (options.enabled) activate();

	return {
		update(nextParam?: FocusTrapOptions | boolean) {
			const next = resolveOptions(nextParam);
			const keyChanged = next.key !== options.key;
			options = next;
			entry.fallbackFocus = options.fallbackFocus;
			if (active && (!entry.returnFocus || !entry.returnFocus.isConnected)) {
				const explicitReturn = resolveReturnElement(options.returnFocus, null);
				if (explicitReturn) entry.returnFocus = explicitReturn;
			}
			if (options.enabled && !active) {
				activate();
			} else if (!options.enabled && active) {
				deactivate(false);
			} else if (options.enabled && active && keyChanged) {
				node.scrollTop = 0;
				focusInitial();
			}
		},
		destroy() {
			deactivate(true);
		}
	};
}

export type FocusTarget =
	HTMLElement | string | (() => HTMLElement | null | undefined) | null | undefined;

export type FocusHandoffOptions = {
	/** Selector for the repeating row element when deleting list items. */
	row?: string;
	/** Ancestor selector used to scope paired toggle or fallback lookup. */
	within?: string;
	/** Target control within the paired container or neighbor row. */
	target?: FocusTarget;
	/** Fallback control when no neighbor row or primary target exists. */
	fallback?: FocusTarget;
};

export const HANDOFF_FOCUSABLE_SELECTOR = FOCUSABLE_SELECTOR;

type AncestorAnchor = {
	el: HTMLElement;
	parent: HTMLElement;
	childIndex: number;
	nextSibling: Element | null;
	prevSibling: Element | null;
};

type HandoffSnapshot = {
	scope: HTMLElement | null;
	withinEl: HTMLElement | null;
	rowEl: HTMLElement | null;
	rowContainer: HTMLElement | null;
	rowSelector: string;
	rowNextSibling: Element | null;
	rowPrevSibling: Element | null;
	rowRawIndex: number;
	controlSelector: string;
	ancestors: AncestorAnchor[];
};

function escapeCssIdent(value: string) {
	return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
		? CSS.escape(value)
		: value.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
}

type VisibilityOptions = { requireConnected?: boolean; requireLayout?: boolean };

type FocusableOptions = VisibilityOptions & {
	boundary?: ParentNode | null;
	checkDisabled?: boolean;
	inertAttributeOnly?: boolean;
	requireTabOrder?: boolean;
	excludeDocumentRoots?: boolean;
};

function hasClassToken(el: Element, token: string): boolean {
	const raw = el.getAttribute?.('class');
	if (typeof raw === 'string') {
		if (raw === token) return true;
		const len = token.length;
		let idx = raw.indexOf(token);
		while (idx !== -1) {
			const beforeOk = idx === 0 || raw.charCodeAt(idx - 1) <= 32;
			const afterIdx = idx + len;
			const afterOk = afterIdx === raw.length || raw.charCodeAt(afterIdx) <= 32;
			if (beforeOk && afterOk) return true;
			idx = raw.indexOf(token, idx + 1);
		}
		return false;
	}
	return Boolean(el.classList?.contains?.(token));
}

function matchesSimpleOrFullSelector(el: Element, selector: string): boolean {
	if (selector.length > 1 && selector.charCodeAt(0) === 46 && /^\.[a-zA-Z0-9_-]+$/.test(selector)) {
		return hasClassToken(el, selector.slice(1));
	}
	return Boolean(typeof el.matches === 'function' && el.matches(selector));
}

function isInertElement(el: Element | null | undefined, attributeOnly = false): boolean {
	if (!el) return true;
	let cur: Element | null | undefined = el;
	let walkedParents = false;
	while (cur) {
		if (!attributeOnly && (cur as HTMLElement & { inert?: boolean }).inert) {
			return true;
		}
		if (cur.hasAttribute?.('inert')) return true;
		if (cur.parentElement) {
			walkedParents = true;
			cur = cur.parentElement;
		} else {
			break;
		}
	}
	return !walkedParents && typeof el.closest === 'function'
		? Boolean(el.closest('[inert]'))
		: false;
}

function isDetailsElementOpen(details: Element): boolean {
	return Boolean((details as HTMLDetailsElement).open || details.hasAttribute?.('open'));
}

function isClosedDetailsDescendant(el: Element, boundary?: ParentNode | null): boolean {
	let current: Element | null = el;
	while (current && current !== boundary) {
		const parent: HTMLElement | null = current.parentElement;
		if (parent?.tagName.toUpperCase() === 'DETAILS' && !isDetailsElementOpen(parent)) {
			if (!isFirstSummaryOfDetails(current)) return true;
		}
		current = parent;
	}
	return false;
}

function isVisibleElement(el: HTMLElement, options: VisibilityOptions = {}): boolean {
	const { requireConnected = true, requireLayout = true } = options;
	if (requireConnected && el.isConnected === false) return false;
	if (el.hidden || el.hasAttribute?.('hidden') || el.closest?.('[hidden]')) return false;
	if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
		try {
			const style = window.getComputedStyle(el);
			if (style.display === 'none' || style.visibility === 'hidden') return false;
			if (el.offsetParent === null && style.position === 'fixed') return true;
		} catch {
			// Ignore synthetic test elements unsupported by getComputedStyle.
		}
	}
	if (!requireLayout) return el.offsetParent !== null;
	if (el.offsetParent !== null && el.offsetParent !== undefined) return true;
	return typeof el.getClientRects === 'function' && el.getClientRects().length > 0;
}

function matchesFocusable(
	el: Element | null | undefined,
	options: FocusableOptions = {}
): el is HTMLElement {
	const {
		boundary,
		requireConnected = true,
		requireLayout = true,
		checkDisabled = true,
		inertAttributeOnly = false,
		requireTabOrder = true,
		excludeDocumentRoots = false
	} = options;
	if (!el || typeof (el as HTMLElement).focus !== 'function') return false;
	const htmlEl = el as HTMLElement;
	if (excludeDocumentRoots && typeof document !== 'undefined') {
		if (htmlEl === document.body || htmlEl === document.documentElement) return false;
	}
	if (requireConnected && htmlEl.isConnected === false) return false;
	if (checkDisabled && htmlEl.hasAttribute?.('disabled')) return false;
	if (isInertElement(htmlEl, inertAttributeOnly)) return false;
	if (requireTabOrder && typeof htmlEl.tabIndex === 'number' && htmlEl.tabIndex < 0) return false;
	if (
		htmlEl.tagName.toUpperCase() === 'SUMMARY' &&
		!htmlEl.hasAttribute?.('tabindex') &&
		!isFirstSummaryOfDetails(htmlEl)
	) {
		return false;
	}
	if (isClosedDetailsDescendant(htmlEl, boundary)) return false;
	return isVisibleElement(htmlEl, { requireConnected, requireLayout });
}

function queryFocusableControls(root: ParentNode, options?: FocusableOptions): HTMLElement[] {
	if (!root || typeof root.querySelectorAll !== 'function') return [];
	return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) =>
		matchesFocusable(el, options)
	);
}

/** True when an element participates in keyboard Tab navigation. */
export function isFocusable(el: Element | null | undefined): el is HTMLElement {
	return matchesFocusable(el);
}

/** True when an element can safely receive programmatic focus(), including tabindex="-1" landmarks. */
function isProgrammaticallyFocusable(el: Element | null | undefined): el is HTMLElement {
	return matchesFocusable(el, { requireTabOrder: false, excludeDocumentRoots: true });
}

/** Return ordered Tab-focusable descendants within root. */
export function getFocusableControls(root: ParentNode): HTMLElement[] {
	return queryFocusableControls(root);
}

function selectorForElement(el: HTMLElement): string {
	const rawClass = el.getAttribute?.('class');
	if (typeof rawClass === 'string') {
		const trimmed = rawClass.trimStart();
		if (trimmed) {
			let end = 0;
			while (end < trimmed.length && trimmed.charCodeAt(end) > 32) end += 1;
			return `${el.tagName.toLowerCase()}.${escapeCssIdent(trimmed.slice(0, end))}`;
		}
		return el.tagName.toLowerCase();
	}
	const firstClass = el.classList?.[0];
	if (firstClass) return `${el.tagName.toLowerCase()}.${escapeCssIdent(firstClass)}`;
	return el.tagName.toLowerCase();
}

function resolveHandoffOptionTarget(
	target: FocusTarget,
	scopes?: Array<ParentNode | null | undefined>
): HTMLElement | null {
	if (!target) return null;
	if (typeof target === 'function') {
		const resolved = target();
		return isProgrammaticallyFocusable(resolved) ? resolved : null;
	}
	if (typeof target === 'string') {
		const rawScopes = scopes ?? [typeof document !== 'undefined' ? document : null];
		for (const scope of rawScopes) {
			if (!scope || typeof scope.querySelectorAll !== 'function') continue;
			const maybeElement = scope as Partial<Element>;
			if (
				typeof maybeElement.matches === 'function' &&
				maybeElement.matches(target) &&
				isProgrammaticallyFocusable(scope as Element)
			) {
				return scope as HTMLElement;
			}
			const matches = Array.from(scope.querySelectorAll<HTMLElement>(target));
			const found = matches.find(isProgrammaticallyFocusable);
			if (found) return found;
		}
		return null;
	}
	return isProgrammaticallyFocusable(target) ? target : null;
}

function focusControlInRow(
	item: HTMLElement,
	controlSelector: string,
	controlIndex = 0
): HTMLElement | null {
	if (controlSelector) {
		const matched = Array.from(item.querySelectorAll<HTMLElement>(controlSelector)).find(
			isFocusable
		);
		if (matched) return matched;
	}
	const itemControls = getFocusableControls(item);
	if (!itemControls.length) return null;
	return itemControls[Math.min(Math.max(0, controlIndex), itemControls.length - 1)];
}

/** Keep an active control focusable via aria-disabled="true" while blocking repeat activations. */
export function busyAction(node: HTMLElement, busy = false) {
	let isBusy = Boolean(busy);
	const isFormNode = node.tagName.toUpperCase() === 'FORM';
	const form = isFormNode
		? (node as HTMLFormElement)
		: ((node.closest?.('form') as HTMLFormElement | null) ?? null);
	const isSubmitControl =
		node.tagName.toUpperCase() === 'BUTTON' &&
		((node as HTMLButtonElement).type === 'submit' || !node.getAttribute('type'));

	function sync(next: boolean) {
		isBusy = Boolean(next);
		if (isBusy) node.setAttribute('aria-disabled', 'true');
		else node.removeAttribute('aria-disabled');
	}

	function onClick(event: MouseEvent) {
		if (!isBusy) return;
		event.preventDefault();
		event.stopImmediatePropagation();
	}

	function onKeyDown(event: KeyboardEvent) {
		if (!isBusy) return;
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			event.stopImmediatePropagation();
		}
	}

	function onSubmit(event: SubmitEvent) {
		if (!isBusy) return;
		if (isFormNode || !event.submitter || event.submitter === node) {
			event.preventDefault();
			event.stopImmediatePropagation();
		}
	}

	sync(isBusy);
	node.addEventListener('click', onClick, true);
	node.addEventListener('keydown', onKeyDown, true);
	if (form && (isFormNode || isSubmitControl)) {
		form.addEventListener('submit', onSubmit, true);
	}

	return {
		update(nextBusy = false) {
			sync(nextBusy);
		},
		destroy() {
			node.removeEventListener('click', onClick, true);
			node.removeEventListener('keydown', onKeyDown, true);
			if (form && (isFormNode || isSubmitControl)) {
				form.removeEventListener('submit', onSubmit, true);
			}
		}
	};
}

function isMatchingActiveRow(
	el: Element | null | undefined,
	container: HTMLElement,
	selector: string
): el is HTMLElement {
	return Boolean(
		el &&
		el.parentElement === container &&
		typeof (el as HTMLElement).matches === 'function' &&
		el.matches(selector) &&
		!isInertElement(el) &&
		isVisibleElement(el as HTMLElement)
	);
}

function resolveLazyNeighborRow(snapshot: HandoffSnapshot): HTMLElement | null {
	const { rowContainer, rowSelector, rowEl, rowNextSibling, rowPrevSibling, rowRawIndex } =
		snapshot;
	if (
		!rowContainer ||
		!rowSelector ||
		rowContainer.isConnected === false ||
		isInertElement(rowContainer)
	) {
		return null;
	}
	const siblings = rowContainer.children;
	let split = Math.min(rowRawIndex, siblings.length);
	if (rowEl && rowEl.parentElement === rowContainer) {
		const idx = Array.prototype.indexOf.call(siblings, rowEl);
		for (let i = idx + 1; i < siblings.length; i++) {
			if (isMatchingActiveRow(siblings[i], rowContainer, rowSelector)) {
				return siblings[i] as HTMLElement;
			}
		}
		for (let i = idx - 1; i >= 0; i--) {
			if (isMatchingActiveRow(siblings[i], rowContainer, rowSelector)) {
				return siblings[i] as HTMLElement;
			}
		}
		return null;
	}
	if (rowPrevSibling && rowPrevSibling.parentElement === rowContainer) {
		split = Array.prototype.indexOf.call(siblings, rowPrevSibling) + 1;
	} else if (rowRawIndex === 0) {
		split = 0;
	} else if (rowNextSibling && rowNextSibling.parentElement === rowContainer) {
		split = Array.prototype.indexOf.call(siblings, rowNextSibling);
	}
	for (let i = split; i < siblings.length; i++) {
		if (isMatchingActiveRow(siblings[i], rowContainer, rowSelector)) {
			return siblings[i] as HTMLElement;
		}
	}
	for (let i = split - 1; i >= 0; i--) {
		if (isMatchingActiveRow(siblings[i], rowContainer, rowSelector)) {
			return siblings[i] as HTMLElement;
		}
	}
	return null;
}

function firstFocusableInSubtree(el: Element): HTMLElement | null {
	if (isInertElement(el) || (el as HTMLElement).hasAttribute?.('hidden')) return null;
	if (
		typeof el.matches === 'function' &&
		el.matches(HANDOFF_FOCUSABLE_SELECTOR) &&
		isFocusable(el)
	) {
		return el;
	}
	return getFocusableControls(el)[0] ?? null;
}

function lastFocusableInSubtree(el: Element): HTMLElement | null {
	if (isInertElement(el) || (el as HTMLElement).hasAttribute?.('hidden')) return null;
	const descendants = getFocusableControls(el);
	if (descendants.length > 0) return descendants[descendants.length - 1];
	if (
		typeof el.matches === 'function' &&
		el.matches(HANDOFF_FOCUSABLE_SELECTOR) &&
		isFocusable(el)
	) {
		return el;
	}
	return null;
}

function resolveLazyDomNeighbor(snapshot: HandoffSnapshot): HTMLElement | null {
	const { ancestors, withinEl, scope } = snapshot;
	if (!ancestors.length) return null;
	const neighborRoot = withinEl ?? scope;

	let anchorIndex = 0;
	for (let i = ancestors.length - 1; i >= 0; i--) {
		const el = ancestors[i].el;
		if (el.isConnected === false || isInertElement(el) || !isVisibleElement(el)) {
			anchorIndex = i;
			break;
		}
	}

	for (let level = anchorIndex; level < ancestors.length; level++) {
		const link = ancestors[level];
		if (link.parent.isConnected === false || isInertElement(link.parent)) continue;
		const siblings = link.parent.children;
		let startIdx: number;
		if (link.el.parentElement === link.parent) {
			startIdx = Array.prototype.indexOf.call(siblings, link.el) + 1;
		} else if (link.prevSibling && link.prevSibling.parentElement === link.parent) {
			startIdx = Array.prototype.indexOf.call(siblings, link.prevSibling) + 1;
		} else if (link.childIndex === 0) {
			startIdx = 0;
		} else if (link.nextSibling && link.nextSibling.parentElement === link.parent) {
			startIdx = Array.prototype.indexOf.call(siblings, link.nextSibling);
		} else {
			startIdx = Math.min(link.childIndex, siblings.length);
		}
		for (let i = startIdx; i < siblings.length; i++) {
			const found = firstFocusableInSubtree(siblings[i]);
			if (found) return found;
		}
	}

	for (let level = anchorIndex; level < ancestors.length; level++) {
		const link = ancestors[level];
		if (link.parent.isConnected === false || isInertElement(link.parent)) continue;
		const siblings = link.parent.children;
		let endIdx: number;
		if (link.el.parentElement === link.parent) {
			endIdx = Array.prototype.indexOf.call(siblings, link.el) - 1;
		} else if (link.prevSibling && link.prevSibling.parentElement === link.parent) {
			endIdx = Array.prototype.indexOf.call(siblings, link.prevSibling);
		} else if (link.nextSibling && link.nextSibling.parentElement === link.parent) {
			endIdx = Array.prototype.indexOf.call(siblings, link.nextSibling) - 1;
		} else {
			endIdx = Math.min(link.childIndex, siblings.length) - 1;
		}
		for (let i = endIdx; i >= 0; i--) {
			const found = lastFocusableInSubtree(siblings[i]);
			if (found) return found;
		}
		if (
			link.parent !== neighborRoot &&
			typeof link.parent.matches === 'function' &&
			link.parent.matches(HANDOFF_FOCUSABLE_SELECTOR) &&
			isFocusable(link.parent)
		) {
			return link.parent;
		}
	}

	return null;
}

/** Hand off keyboard focus when a toggle, list row button, or conditional control unmounts. */
export function focusHandoff(node: HTMLElement, options: FocusHandoffOptions = {}) {
	let currentOptions = options;
	let hadFocus = false;
	let destroyed = false;
	let snapshot: HandoffSnapshot | null = null;

	function captureSnapshot() {
		if (node.isConnected === false) return;
		const rowSelector = currentOptions.row ?? '';
		const withinSelector = currentOptions.within ?? '';
		let rowEl: HTMLElement | null = null;
		let withinEl: HTMLElement | null = null;
		let scope: HTMLElement | null = null;

		let walk: HTMLElement | null = node;
		let walkedParents = false;
		while (walk) {
			if ((walk as HTMLElement & { inert?: boolean }).inert || walk.hasAttribute?.('inert')) {
				return;
			}
			if (!rowEl && rowSelector && matchesSimpleOrFullSelector(walk, rowSelector)) {
				rowEl = walk;
			}
			if (!withinEl && withinSelector && matchesSimpleOrFullSelector(walk, withinSelector)) {
				withinEl = walk;
			}
			if (
				!scope &&
				(walk.tagName?.toUpperCase() === 'MAIN' || walk.getAttribute?.('role') === 'dialog')
			) {
				scope = walk;
			}
			if (walk.parentElement) {
				walkedParents = true;
				walk = walk.parentElement;
			} else {
				break;
			}
		}
		if (!walkedParents) {
			if (isInertElement(node)) return;
			if (!rowEl && rowSelector) {
				rowEl = (node.closest?.(rowSelector) as HTMLElement | null) ?? null;
			}
			if (!withinEl && withinSelector) {
				withinEl = (node.closest?.(withinSelector) as HTMLElement | null) ?? null;
			}
			if (!scope) {
				scope = (node.closest?.('[role="dialog"], main') as HTMLElement | null) ?? null;
			}
		}
		if (!scope && typeof document !== 'undefined') {
			scope = document.body;
		}

		const rowContainer = rowEl?.parentElement ?? null;
		let rowRawIndex = -1;
		let rowNextSibling: Element | null = null;
		let rowPrevSibling: Element | null = null;

		const neighborRoot = withinEl ?? scope;
		const ancestors: AncestorAnchor[] = [];
		let cur: HTMLElement | null = rowEl ?? node;
		while (cur && cur !== neighborRoot) {
			const parent: HTMLElement | null = cur.parentElement;
			if (!parent) break;
			const siblings = parent.children;
			const idx = Array.prototype.indexOf.call(siblings, cur);
			const nextSibling = idx !== -1 && idx + 1 < siblings.length ? siblings[idx + 1] : null;
			const prevSibling = idx > 0 ? siblings[idx - 1] : null;
			if (cur === rowEl) {
				rowRawIndex = idx;
				rowNextSibling = nextSibling;
				rowPrevSibling = prevSibling;
			}
			ancestors.push({
				el: cur,
				parent,
				childIndex: Math.max(0, idx),
				nextSibling,
				prevSibling
			});
			cur = parent;
		}
		if (rowEl && rowContainer && rowRawIndex === -1 && rowEl === neighborRoot) {
			const rowSiblings = rowContainer.children;
			rowRawIndex = Array.prototype.indexOf.call(rowSiblings, rowEl);
			rowNextSibling =
				rowRawIndex !== -1 && rowRawIndex + 1 < rowSiblings.length
					? rowSiblings[rowRawIndex + 1]
					: null;
			rowPrevSibling = rowRawIndex > 0 ? rowSiblings[rowRawIndex - 1] : null;
		}

		snapshot = {
			scope,
			withinEl,
			rowEl,
			rowContainer,
			rowSelector,
			rowNextSibling,
			rowPrevSibling,
			rowRawIndex: Math.max(0, rowRawIndex),
			controlSelector: selectorForElement(node),
			ancestors
		};
	}

	function isFocusDropped(): boolean {
		if (typeof document === 'undefined') return false;
		const active = document.activeElement as HTMLElement | null;
		if (!active || active === document.body || active === document.documentElement) return true;
		if (active === node) return true;
		if (active.isConnected === false || isInertElement(active) || !isVisibleElement(active)) {
			return true;
		}
		return false;
	}

	function resolveHandoffTarget(): HTMLElement | null {
		if (!snapshot) return null;
		const { scope, withinEl, rowSelector, controlSelector } = snapshot;

		if (
			scope &&
			typeof document !== 'undefined' &&
			scope !== document.body &&
			(scope.isConnected === false || isInertElement(scope) || !isVisibleElement(scope))
		) {
			return null;
		}

		const activeWithin =
			withinEl &&
			withinEl.isConnected !== false &&
			!isInertElement(withinEl) &&
			isVisibleElement(withinEl)
				? withinEl
				: null;
		const docRoot = typeof document !== 'undefined' ? document : null;
		const fallbackScopes = [activeWithin, scope, docRoot];

		if (rowSelector) {
			const neighborRow = resolveLazyNeighborRow(snapshot);
			if (neighborRow) {
				if (currentOptions.target) {
					const targeted = resolveHandoffOptionTarget(currentOptions.target, [neighborRow]);
					if (targeted) return targeted;
				}
				const rowMatch = focusControlInRow(neighborRow, controlSelector);
				if (rowMatch) return rowMatch;
			}
			const fallbackFromRow = resolveHandoffOptionTarget(currentOptions.fallback, fallbackScopes);
			if (fallbackFromRow) return fallbackFromRow;
		} else {
			const targetScopes = currentOptions.within ? [activeWithin] : [scope, docRoot];
			const primary = resolveHandoffOptionTarget(currentOptions.target, targetScopes);
			if (primary) return primary;
			const fallback = resolveHandoffOptionTarget(currentOptions.fallback, fallbackScopes);
			if (fallback) return fallback;
		}

		const lazyNeighbor = resolveLazyDomNeighbor(snapshot);
		if (lazyNeighbor) return lazyNeighbor;
		if (activeWithin) {
			const firstInWithin = getFocusableControls(activeWithin)[0];
			if (firstInWithin) return firstInWithin;
		}
		if (isProgrammaticallyFocusable(scope)) return scope;
		return null;
	}

	function recoverIfLost() {
		if (!hadFocus) return;
		const nodeUnavailable =
			node.isConnected === false || isInertElement(node) || !isVisibleElement(node);
		if (!nodeUnavailable) return;
		hadFocus = false;
		if (!isFocusDropped()) return;
		const target = resolveHandoffTarget();
		target?.focus({ preventScroll: true });
	}

	function onFocusIn() {
		hadFocus = true;
		captureSnapshot();
	}

	function onFocusOut(event: FocusEvent) {
		const related = event.relatedTarget as HTMLElement | null;
		if (
			related &&
			(typeof document === 'undefined' ||
				(related !== document.body && related !== document.documentElement)) &&
			related.isConnected !== false &&
			!related.hasAttribute?.('disabled') &&
			!isInertElement(related) &&
			!node.contains?.(related)
		) {
			hadFocus = false;
			return;
		}
		// Blink/Chromium dispatches focusout(relatedTarget: null) synchronously inside
		// WillRemoveChild BEFORE node.isConnected becomes false; defer clearing hadFocus.
		queueMicrotask(() => {
			if (destroyed) return;
			const nodeUnavailable =
				node.isConnected === false || isInertElement(node) || !isVisibleElement(node);
			if (nodeUnavailable) {
				recoverIfLost();
				return;
			}
			const active = typeof document !== 'undefined' ? document.activeElement : null;
			if (active !== node && !node.contains?.(active)) {
				hadFocus = false;
			}
		});
	}

	function onClickCapture() {
		hadFocus = true;
		captureSnapshot();
		queueMicrotask(() => {
			queueMicrotask(recoverIfLost);
		});
	}

	node.addEventListener('focusin', onFocusIn);
	node.addEventListener('focusout', onFocusOut);
	node.addEventListener('click', onClickCapture, true);

	return {
		update(nextOptions: FocusHandoffOptions = {}) {
			currentOptions = nextOptions;
		},
		destroy() {
			destroyed = true;
			node.removeEventListener('focusin', onFocusIn);
			node.removeEventListener('focusout', onFocusOut);
			node.removeEventListener('click', onClickCapture, true);
			if (hadFocus) {
				queueMicrotask(recoverIfLost);
			}
		}
	};
}

export function escapeSelectorValue(value: string): string {
	if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
		return CSS.escape(value);
	}
	return value.replace(/["\\#.:[\]()>+~*^$|]/g, '\\$&');
}

export function isFocusableElement(element: Element | null | undefined): element is HTMLElement {
	if (!element || typeof (element as HTMLElement).focus !== 'function') return false;
	const htmlEl = element as HTMLElement & {
		disabled?: boolean;
		inert?: boolean;
		isConnected?: boolean;
	};
	if (htmlEl.isConnected === false) return false;
	if (htmlEl.disabled || htmlEl.hasAttribute?.('disabled')) return false;
	if (htmlEl.inert || htmlEl.hasAttribute?.('inert')) return false;
	if (typeof htmlEl.closest === 'function' && htmlEl.closest('[inert]')) return false;
	return true;
}

/** Focus the first connected, non-inert, enabled element matching any candidate selector. */
export function focusFirstMatching(
	selectors: readonly string[],
	root:
		| (Partial<Pick<ParentNode, 'querySelector' | 'querySelectorAll'>> & object)
		| null
		| undefined = typeof document !== 'undefined' ? document : null
): HTMLElement | null {
	if (!root) return null;
	for (const selector of selectors) {
		if (!selector) continue;
		if (typeof root.querySelectorAll === 'function') {
			const matches = Array.from(root.querySelectorAll<HTMLElement>(selector));
			for (const match of matches) {
				if (isFocusableElement(match)) {
					match.focus();
					return match;
				}
			}
		} else if (typeof root.querySelector === 'function') {
			const single = root.querySelector<HTMLElement>(selector);
			if (isFocusableElement(single)) {
				single.focus();
				return single;
			}
		}
	}
	return null;
}

/** Return true when activeElement is missing, disconnected, inert, or dropped to document.body. */
export function hasLostFocus(
	doc: Pick<Document, 'activeElement' | 'body'> | null | undefined = typeof document !== 'undefined'
		? document
		: null
): boolean {
	if (!doc) return false;
	const active = doc.activeElement as (HTMLElement & { isConnected?: boolean }) | null;
	if (!active || active === doc.body) return true;
	if (active.isConnected === false) return true;
	if (typeof active.closest === 'function' && active.closest('[inert]')) return true;
	return false;
}

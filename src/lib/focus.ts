/** Keep keyboard focus in a modal and return it to its trigger on close. */
let activeTraps = 0;
let originalOverflow = '';
let originalFocus: HTMLElement | null = null;

export function focusTrap(node: HTMLElement) {
	const previous = document.activeElement as HTMLElement | null;
	const controls = () =>
		Array.from(
			node.querySelectorAll<HTMLElement>(
				'button:not([disabled]):not([tabindex="-1"]),a[href]:not([tabindex="-1"]),input:not([disabled]):not([tabindex="-1"]),select:not([disabled]):not([tabindex="-1"]),textarea:not([disabled]):not([tabindex="-1"]),[tabindex]:not([tabindex="-1"])'
			)
		).filter((el) => el.offsetParent !== null);
	queueMicrotask(() => {
		(controls()[0] || node).focus();
	});
	function keydown(event: KeyboardEvent) {
		if (event.key !== 'Tab') return;
		const elements = controls();
		if (!elements.length) {
			event.preventDefault();
			node.focus();
			return;
		}
		const first = elements[0],
			last = elements[elements.length - 1];
		if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	}
	node.addEventListener('keydown', keydown);
	if (activeTraps === 0) {
		originalOverflow = document.body.style.overflow;
		originalFocus = previous;
	}
	activeTraps += 1;
	document.body.style.overflow = 'hidden';
	return {
		destroy() {
			node.removeEventListener('keydown', keydown);
			activeTraps -= 1;
			if (activeTraps === 0) {
				document.body.style.overflow = originalOverflow;
				const returnTarget = originalFocus;
				queueMicrotask(() => {
					if (activeTraps === 0 && returnTarget?.isConnected && !returnTarget.closest('[inert]'))
						returnTarget.focus({ preventScroll: true });
				});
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
	const htmlEl = element as HTMLElement & { disabled?: boolean; isConnected?: boolean };
	if (htmlEl.isConnected === false) return false;
	if (htmlEl.disabled) return false;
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

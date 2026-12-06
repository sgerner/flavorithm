import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as focusMod from '../src/lib/focus.ts';
import * as motionMod from '../src/lib/motion.ts';
import * as statusMod from '../src/lib/status.ts';
import {
	createStatusStore,
	formatPantryStatus,
	formatPlannerWeekStatus,
	formatRecipeStatus,
	formatShoppingStatus,
	formatUndoAnnouncement,
	formatWebSearchStatus,
	isToastVisibleForOwner
} from '../src/lib/status.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('alternates between two polite status buffers so consecutive identical notifications always mutate', () => {
	const store = createStatusStore({ toastDurationMs: 100 });
	assert.deepEqual(store.state.buffers, ['', '']);

	store.notify('Invite code copied.');
	assert.equal(store.state.activeSlot, 0);
	assert.deepEqual(store.state.buffers, ['Invite code copied.', '']);
	assert.equal(store.state.version, 1);

	store.notify('Invite code copied.');
	assert.equal(store.state.activeSlot, 1);
	assert.deepEqual(store.state.buffers, ['', 'Invite code copied.']);
	assert.equal(store.state.version, 2);

	store.notify('Invite code copied.');
	assert.equal(store.state.activeSlot, 0);
	assert.deepEqual(store.state.buffers, ['Invite code copied.', '']);
	assert.equal(store.state.version, 3);

	store.reset();
});

test('debounces rapid search announcements and cancels pending debounce on immediate filter or toast', async () => {
	const store = createStatusStore({ toastDurationMs: 100 });
	let currentCount = 6;

	store.announceDeferred(() => `${currentCount} recipes shown.`, 40);
	currentCount = 3;
	store.announceDeferred(() => `${currentCount} recipes shown.`, 40);
	currentCount = 0;
	store.announceDeferred(() => formatRecipeStatus(currentCount, 'discover', false, true), 40);

	assert.equal(store.state.version, 0);
	await wait(65);
	assert.equal(store.state.version, 1);
	assert.equal(
		store.state.buffers[store.state.activeSlot],
		'No recipes found. Try another search or generate recipes.'
	);

	// Immediate announcement cancels pending debounce so stale search counts never overwrite it
	store.announceDeferred(() => '99 recipes shown.', 40);
	store.announce('2 ingredients expiring soon.');
	assert.equal(store.state.version, 2);
	assert.equal(store.state.buffers[store.state.activeSlot], '2 ingredients expiring soon.');

	await wait(65);
	assert.equal(store.state.version, 2);
	assert.equal(store.state.buffers[store.state.activeSlot], '2 ingredients expiring soon.');

	store.reset();
});

test('Undo toasts announce Undo available and persist indefinitely for the active owner with zero automatic timeout', (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const store = createStatusStore({ toastDurationMs: 4200, initialOwner: 'user-a:hh-1' });
	let undone = 0;

	store.notify('Planned meal removed.', () => {
		undone += 1;
	});

	assert.equal(
		store.state.buffers[store.state.activeSlot],
		'Planned meal removed. Undo available.'
	);
	assert.ok(store.state.toast);
	assert.equal(store.state.toast.message, 'Planned meal removed.');
	assert.equal(store.state.toast.owner, 'user-a:hh-1');
	assert.equal(typeof store.state.toast.undo, 'function');

	// Advance far beyond 10 seconds (e.g., 60 seconds) — Undo toast remains visible for the same owner
	t.mock.timers.tick(60_000);
	assert.ok(store.state.toast);
	assert.equal(store.state.toast.message, 'Planned meal removed.');

	assert.equal(store.runToastUndo('user-a:hh-1'), true);
	assert.equal(undone, 1);
	assert.equal(store.state.toast, null);

	store.reset();
});

test('toasts do not survive reset/logout and Undo after reset is a no-op', (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const store = createStatusStore({ toastDurationMs: 4200, initialOwner: 'user-a:hh-1' });
	let undone = 0;

	store.notify('Olive oil removed.', () => {
		undone += 1;
	});
	assert.ok(store.state.toast);

	// Simulate sign-out / account deletion resetting the status store and transitioning to guest
	store.reset();
	store.setOwner('guest:');

	assert.equal(store.state.toast, null);
	assert.deepEqual(store.state.buffers, ['', '']);
	assert.equal(store.runToastUndo(), false);
	assert.equal(undone, 0);

	// Sign-out confirmation notification for guest still announces and auto-hides normally
	store.notify('Signed out. Your household is safely saved.');
	const guestState = store.state;
	assert.equal(guestState.version, 1);
	assert.equal(
		guestState.buffers[guestState.activeSlot],
		'Signed out. Your household is safely saved.'
	);
	assert.ok(guestState.toast);
	assert.equal(guestState.toast.owner, 'guest:');
	assert.equal(guestState.toast.undo, null);

	t.mock.timers.tick(4201);
	assert.equal(store.state.toast, null);

	store.reset();
});

test('cross-owner Undo toast is hidden with no visible Undo button and cross-owner Undo is a no-op', async () => {
	const store = createStatusStore({ toastDurationMs: 4200, initialOwner: 'user-a:hh-1' });
	let undone = 0;

	store.notify('Milk removed.', () => {
		undone += 1;
	});
	const userAToast = store.state.toast;
	assert.ok(userAToast);
	assert.equal(isToastVisibleForOwner(userAToast, 'user-a:hh-1'), true);
	assert.equal(isToastVisibleForOwner(userAToast, 'user-b:hh-2'), false);

	// Even before setOwner runs, a cross-owner Undo attempt (e.g. stale caller) is a no-op and hides the toast
	store.notify('Bread removed.', () => {
		undone += 1;
	});
	assert.equal(store.runToastUndo('user-b:hh-2'), false);
	assert.equal(undone, 0);
	assert.equal(store.state.toast, null);

	// Switching owner/household clears any active untimed Undo toast so User B sees neither banner nor Undo button
	store.notify('Eggs removed.', () => {
		undone += 1;
	});
	store.announceDeferred(() => '4 recipes shown.', 30);
	store.setOwner('user-b:hh-2');

	const userBState = store.state;
	assert.equal(userBState.owner, 'user-b:hh-2');
	assert.equal(userBState.toast, null);
	assert.equal(isToastVisibleForOwner(userBState.toast, 'user-b:hh-2'), false);
	assert.equal(store.runToastUndo(), false);
	assert.equal(undone, 0);

	// Stale in-flight async notification tagged with User A's owner is ignored after switching to User B
	store.notify(
		'3 ingredients added to your pantry.',
		() => {
			undone += 1;
		},
		{ owner: 'user-a:hh-1' }
	);
	assert.equal(store.state.toast, null);
	assert.equal(store.runToastUndo(), false);
	assert.equal(undone, 0);

	await wait(45);
	assert.equal(
		store.state.buffers[store.state.activeSlot],
		'',
		'Pending debounced search from previous owner does not fire for new owner'
	);

	store.reset();
});

test('standard informational toasts auto-hide after 4.2s and pause on hover or focus', (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const store = createStatusStore({ toastDurationMs: 4200 });

	store.notify('Preferences saved.');
	assert.ok(store.state.toast);
	const versionAfterNotify = store.state.version;

	t.mock.timers.tick(2000);
	store.setToastHovered(true);
	t.mock.timers.tick(10_000);
	assert.ok(store.state.toast, 'Toast stays visible while hovered');

	store.setToastFocused(true);
	store.setToastHovered(false);
	t.mock.timers.tick(10_000);
	assert.ok(store.state.toast, 'Toast stays visible while focused');

	store.setToastFocused(false);
	t.mock.timers.tick(4199);
	assert.ok(store.state.toast);
	t.mock.timers.tick(2);
	assert.equal(store.state.toast, null, 'Toast hides visually after 4.2s once unfocused');
	assert.equal(store.state.version, versionAfterNotify, 'Visual auto-hide does not re-announce');

	store.reset();
});

test('tracks modal announcer stack, announcedVersion consumption, and scopes active announcements to topmost open modal', async () => {
	const store = createStatusStore({ toastDurationMs: 100, initialOwner: 'u-1:h-1' });
	assert.equal(store.state.activeScope, 'root');
	assert.equal(store.state.version, 0);
	assert.equal(store.state.announcedVersion, 0);

	const closeButler = store.registerModal('butler');
	assert.equal(store.state.activeScope, 'butler');

	const closeSettings = store.registerModal('settings');
	assert.equal(store.state.activeScope, 'settings');
	assert.equal(store.state.freshInCurrentTurn, false);

	store.notify('Code copied.');
	assert.equal(store.state.version, 1);
	assert.equal(store.state.announcedVersion, 0);
	assert.equal(store.state.freshInCurrentTurn, true);
	await Promise.resolve();
	assert.equal(store.state.freshInCurrentTurn, false);
	assert.equal(
		store.state.announcedVersion,
		0,
		'Unconsumed version remains < version after freshInCurrentTurn microtask expires'
	);

	store.markAnnounced(1);
	assert.equal(store.state.announcedVersion, 1);

	closeSettings();
	assert.equal(store.state.activeScope, 'butler');

	closeButler();
	assert.equal(store.state.activeScope, 'root');

	store.notify('Pantry updated.');
	assert.equal(store.state.version, 2);
	assert.equal(store.state.announcedVersion, 1);
	store.setOwner('u-2:h-2');
	assert.equal(
		store.state.announcedVersion,
		store.state.version,
		'Owner switch synchronizes announcedVersion when buffers clear'
	);

	store.reset();
	assert.equal(store.state.version, 0);
	assert.equal(store.state.announcedVersion, 0);
});

test('formats recipe, pantry, online search, and Undo status messages clearly', () => {
	assert.equal(formatUndoAnnouncement('Olive oil removed.'), 'Olive oil removed. Undo available.');
	assert.equal(formatUndoAnnouncement('Changes applied'), 'Changes applied. Undo available.');
	assert.equal(
		formatUndoAnnouncement(
			'Device storage is full. Export your kitchen before leaving.',
			'Export now'
		),
		'Device storage is full. Export your kitchen before leaving. Export now available.'
	);

	assert.equal(formatRecipeStatus(1, 'discover', false, false), '1 recipe shown.');
	assert.equal(formatRecipeStatus(4, 'saved', true, false), '4 saved recipes shown.');
	assert.equal(
		formatRecipeStatus(0, 'saved', false, false),
		'No saved recipes yet. Tap the bookmark on any recipe to keep it close.'
	);
	assert.equal(
		formatRecipeStatus(0, 'saved', true, true),
		'No saved recipes found. Try another search or filter.'
	);

	assert.equal(
		formatPantryStatus(0, 0, 'all'),
		'No ingredients yet. Add a few things from your fridge to get started.'
	);
	assert.equal(
		formatPantryStatus(0, 5, 'expired'),
		'No matching ingredients. Try another expiry filter or update a best-before date.'
	);
	assert.equal(formatPantryStatus(2, 5, 'soon'), '2 ingredients expiring soon.');
	assert.equal(formatPantryStatus(1, 5, 'expired'), '1 expired ingredient.');
	assert.equal(formatPantryStatus(3, 5, 'all', true), '3 matching ingredients shown.');
	assert.equal(
		formatPantryStatus(0, 5, 'all', true),
		'No matching ingredients. Try another search, category, or expiry filter.'
	);

	assert.equal(formatShoppingStatus(0, 0, 0, 'all'), 'Your shopping list is empty.');
	assert.equal(formatShoppingStatus(0, 3, 3, 'unpurchased'), 'All 3 items purchased.');
	assert.equal(
		formatShoppingStatus(0, 2, 2, 'unpurchased', 'Lemon chickpea orzo'),
		'All 2 items purchased in Lemon chickpea orzo.'
	);
	assert.equal(formatShoppingStatus(2, 4, 2, 'unpurchased'), '2 unpurchased items shown.');
	assert.equal(
		formatShoppingStatus(2, 3, 1, 'unpurchased', 'Week of Dec 7'),
		'2 unpurchased items shown for Week of Dec 7.'
	);
	assert.equal(formatShoppingStatus(4, 4, 2, 'all'), '4 shopping items shown.');
	assert.equal(
		formatShoppingStatus(3, 3, 1, 'all', 'Added by you'),
		'3 shopping items shown for Added by you.'
	);

	assert.equal(
		formatWebSearchStatus(0),
		'No online recipes found. Try another search or import a link.'
	);
	assert.equal(formatWebSearchStatus(3), '3 online recipes found.');

	assert.equal(
		formatPlannerWeekStatus('2026-11-16', '2026-11-22', 0, true),
		'This week, November 16 – 22. No planned meals.'
	);
	assert.equal(
		formatPlannerWeekStatus('2026-11-30', '2026-12-06', 1, false),
		'Showing November 30 – Dec 6. 1 planned meal.'
	);
	assert.equal(
		formatPlannerWeekStatus(
			new Date('2026-12-07T12:00:00'),
			new Date('2026-12-13T12:00:00'),
			4,
			false
		),
		'Showing December 7 – 13. 4 planned meals.'
	);
	assert.equal(formatPlannerWeekStatus('2026-12-07', '2026-12-13'), 'Showing December 7 – 13.');
	assert.equal(formatPlannerWeekStatus('invalid', '2026-12-13', 2), '');
});

test('status store tracks --toast-clearance, restores focus when dismissing or undoing from inside .toast, and clears return focus on owner change', () => {
	const styleProps = new Map<string, string>();
	let activeElement: unknown = null;
	const docBody = {};
	const docElement = {
		style: {
			setProperty: (prop: string, val: string) => styleProps.set(prop, val),
			removeProperty: (prop: string) => styleProps.delete(prop)
		}
	};
	const makeControl = (inToast = false) => {
		const calls: Array<{ preventScroll?: boolean } | undefined> = [];
		const ctrl = {
			isConnected: true,
			inert: false,
			disabled: false,
			focusCalls: calls,
			focus(opts?: { preventScroll?: boolean }) {
				calls.push(opts);
				activeElement = ctrl;
			},
			closest(selector: string) {
				return selector === '.toast' && inToast ? {} : null;
			},
			hasAttribute() {
				return false;
			}
		};
		return ctrl;
	};

	const store = createStatusStore({
		initialOwner: 'u-1:h-1',
		domEnv: {
			document: {
				body: docBody,
				documentElement: docElement,
				get activeElement() {
					return activeElement;
				}
			} as unknown as Document,
			window: {
				getComputedStyle: () => ({ bottom: '20px' }),
				addEventListener: () => {},
				removeEventListener: () => {}
			} as unknown as Window & typeof globalThis
		}
	});

	const trigger = makeControl(false);
	const undoBtn = makeControl(true);
	trigger.focus();

	let undone = 0;
	store.notify('Removed carrots', () => {
		undone += 1;
	});

	const action = store.trackToastClearance({
		offsetHeight: 58,
		getBoundingClientRect: () => ({ height: 58 }),
		contains: (node: unknown) => node === undoBtn,
		addEventListener: () => {},
		removeEventListener: () => {}
	} as unknown as HTMLElement);
	assert.equal(styleProps.get('--toast-clearance'), '90px');

	undoBtn.focus();
	assert.equal(store.isFocusInToast(), true);
	assert.equal(store.runToastUndo('u-1:h-1'), true);
	assert.equal(undone, 1);
	assert.equal(activeElement, trigger);
	assert.equal(trigger.focusCalls.at(-1)?.preventScroll, true);

	action.destroy();
	assert.equal(styleProps.has('--toast-clearance'), false);

	// Owner change drops stored return focus so later dismissals do not jump back to previous owner controls.
	trigger.focus();
	store.notify('Removed basil', () => {});
	store.setOwner('u-2:h-2');
	const otherControl = makeControl(false);
	otherControl.focus();
	store.notify('Welcome');
	store.dismissToast(true);
	assert.equal(activeElement, otherControl);
});

// --- Real Svelte 5 client ModalDialog + StatusRegion 300ms outro handoff harness ---

const nodeRequire = createRequire(import.meta.url);
const svelteInternalClient = nodeRequire('svelte/internal/client');
const svelteClientIndex = nodeRequire(
	`${process.cwd()}/node_modules/svelte/src/index-client.js`
) as Record<string, unknown>;

type ListenerRecord = { fn: (event: any) => void; capture: boolean };
type ObserverEntry = { target: MiniElement; callback: () => void };
const miniObservers = new Set<ObserverEntry>();

function queueInertMutation(target: MiniElement) {
	for (const entry of miniObservers) {
		if (entry.target === target) {
			queueMicrotask(() => entry.callback());
		}
	}
}

class MiniMutationObserver {
	private cb: () => void;
	private entries: ObserverEntry[] = [];
	constructor(cb: () => void) {
		this.cb = cb;
	}
	observe(target: MiniElement) {
		const entry = { target, callback: this.cb };
		this.entries.push(entry);
		miniObservers.add(entry);
	}
	disconnect() {
		for (const entry of this.entries) miniObservers.delete(entry);
		this.entries = [];
	}
}

class MiniNode {
	ownerDocument: MiniDocument;
	nodeType: number;
	parentNode: MiniNode | null = null;
	childNodes: MiniNode[] = [];
	data = '';
	listeners = new Map<string, ListenerRecord[]>();

	constructor(doc: MiniDocument, nodeType: number) {
		this.ownerDocument = doc;
		this.nodeType = nodeType;
	}

	get parentElement(): MiniElement | null {
		return this.parentNode instanceof MiniElement ? this.parentNode : null;
	}
	get firstChild(): MiniNode | null {
		return this.childNodes[0] ?? null;
	}
	get lastChild(): MiniNode | null {
		return this.childNodes[this.childNodes.length - 1] ?? null;
	}
	get nextSibling(): MiniNode | null {
		if (!this.parentNode) return null;
		const idx = this.parentNode.childNodes.indexOf(this);
		return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
	}
	get previousSibling(): MiniNode | null {
		if (!this.parentNode) return null;
		const idx = this.parentNode.childNodes.indexOf(this);
		return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
	}
	get isConnected(): boolean {
		let cur: MiniNode | null = this;
		while (cur) {
			if (cur === this.ownerDocument) return true;
			cur = cur.parentNode;
		}
		return false;
	}
	get nodeValue(): string | null {
		return this.nodeType === 3 || this.nodeType === 8 ? this.data : null;
	}
	set nodeValue(val: string | null) {
		this.data = val ?? '';
	}
	get textContent(): string {
		if (this.nodeType === 3) return this.data;
		if (this.nodeType === 8) return '';
		return this.childNodes.map((child) => child.textContent).join('');
	}
	set textContent(val: string) {
		this.childNodes = [];
		if (val) this.appendChild(new MiniText(this.ownerDocument, val));
	}

	appendChild<T extends MiniNode>(node: T): T {
		if (node.nodeType === 11) {
			for (const child of [...node.childNodes]) this.appendChild(child);
			return node;
		}
		node.remove();
		node.parentNode = this;
		this.childNodes.push(node);
		return node;
	}

	append(...nodes: MiniNode[]) {
		for (const node of nodes) this.appendChild(node);
	}

	insertBefore<T extends MiniNode>(node: T, ref: MiniNode | null): T {
		if (!ref) return this.appendChild(node);
		if (node.nodeType === 11) {
			for (const child of [...node.childNodes]) this.insertBefore(child, ref);
			return node;
		}
		node.remove();
		const idx = this.childNodes.indexOf(ref);
		node.parentNode = this;
		if (idx === -1) this.childNodes.push(node);
		else this.childNodes.splice(idx, 0, node);
		return node;
	}

	removeChild<T extends MiniNode>(node: T): T {
		const idx = this.childNodes.indexOf(node);
		if (idx !== -1) {
			this.childNodes.splice(idx, 1);
			node.parentNode = null;
		}
		return node;
	}

	remove() {
		if (this.parentNode) this.parentNode.removeChild(this);
	}

	before(...nodes: MiniNode[]) {
		if (!this.parentNode) return;
		for (const node of nodes) this.parentNode.insertBefore(node, this);
	}

	after(...nodes: MiniNode[]) {
		if (!this.parentNode) return;
		const ref = this.nextSibling;
		for (const node of nodes) this.parentNode.insertBefore(node, ref);
	}

	contains(other: MiniNode | null): boolean {
		let cur = other;
		while (cur) {
			if (cur === this) return true;
			cur = cur.parentNode;
		}
		return false;
	}

	addEventListener(type: string, fn: (event: any) => void, opts?: boolean | { capture?: boolean }) {
		const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
		const list = this.listeners.get(type) ?? [];
		list.push({ fn, capture });
		this.listeners.set(type, list);
	}

	removeEventListener(
		type: string,
		fn: (event: any) => void,
		opts?: boolean | { capture?: boolean }
	) {
		const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
		const list = this.listeners.get(type);
		if (!list) return;
		this.listeners.set(
			type,
			list.filter((item) => !(item.fn === fn && item.capture === capture))
		);
	}

	dispatchEvent(rawEvent: any): boolean {
		const type = String(rawEvent?.type ?? '');
		const bubbles = Boolean(rawEvent?.bubbles);
		let prevented = Boolean(rawEvent?.defaultPrevented);
		let stopped = false;
		const eventObj = {
			type,
			bubbles,
			target: rawEvent?.target ?? this,
			currentTarget: this as MiniNode,
			relatedTarget: rawEvent?.relatedTarget ?? null,
			key: rawEvent?.key,
			get defaultPrevented() {
				return prevented;
			},
			preventDefault() {
				prevented = true;
			},
			stopPropagation() {
				stopped = true;
			},
			stopImmediatePropagation() {
				stopped = true;
			}
		};
		const path: MiniNode[] = [this];
		if (bubbles) {
			let cur = this.parentNode;
			while (cur) {
				path.push(cur);
				cur = cur.parentNode;
			}
		}
		for (const node of path) {
			if (stopped) break;
			eventObj.currentTarget = node;
			for (const item of [...(node.listeners.get(type) ?? [])]) {
				if (!item.capture) item.fn(eventObj);
			}
		}
		return !prevented;
	}

	cloneNode(deep = false): MiniNode {
		const copy = new MiniNode(this.ownerDocument, this.nodeType);
		copy.data = this.data;
		if (deep) {
			for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
		}
		return copy;
	}
}

class MiniText extends MiniNode {
	constructor(doc: MiniDocument, text = '') {
		super(doc, 3);
		this.data = text;
	}
	override cloneNode(): MiniText {
		return new MiniText(this.ownerDocument, this.data);
	}
}

class MiniComment extends MiniNode {
	constructor(doc: MiniDocument, text = '') {
		super(doc, 8);
		this.data = text;
	}
	override cloneNode(): MiniComment {
		return new MiniComment(this.ownerDocument, this.data);
	}
}

class MiniFragment extends MiniNode {
	constructor(doc: MiniDocument) {
		super(doc, 11);
	}
	override cloneNode(deep = false): MiniFragment {
		const copy = new MiniFragment(this.ownerDocument);
		if (deep) {
			for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
		}
		return copy;
	}
}

function parseMiniHtml(doc: MiniDocument, html: string, parent: MiniNode) {
	const stack: MiniNode[] = [parent];
	const voidTags = new Set(['INPUT', 'IMG', 'BR', 'HR', 'META', 'LINK', 'PATH', 'LINE', 'CIRCLE']);
	let cursor = 0;
	while (cursor < html.length) {
		const current = stack[stack.length - 1];
		const lt = html.indexOf('<', cursor);
		if (lt === -1) {
			current.appendChild(new MiniText(doc, html.slice(cursor)));
			break;
		}
		if (lt > cursor) current.appendChild(new MiniText(doc, html.slice(cursor, lt)));
		if (html.startsWith('<!--', lt)) {
			const end = html.indexOf('-->', lt + 4);
			const commentText = end === -1 ? '' : html.slice(lt + 4, end);
			current.appendChild(new MiniComment(doc, commentText));
			cursor = end === -1 ? html.length : end + 3;
			continue;
		}
		if (html.startsWith('</', lt)) {
			const gt = html.indexOf('>', lt + 2);
			if (stack.length > 1) stack.pop();
			cursor = gt === -1 ? html.length : gt + 1;
			continue;
		}
		let pos = lt + 1;
		while (pos < html.length && !/[\s/>]/.test(html[pos])) pos++;
		const tagName = html.slice(lt + 1, pos);
		const el = new MiniElement(doc, tagName);
		let selfClosing = false;
		while (pos < html.length) {
			while (pos < html.length && /\s/.test(html[pos])) pos++;
			if (html[pos] === '>') {
				pos++;
				break;
			}
			if (html.startsWith('/>', pos)) {
				selfClosing = true;
				pos += 2;
				break;
			}
			const nameStart = pos;
			while (pos < html.length && !/[\s=/>]/.test(html[pos])) pos++;
			const attrName = html.slice(nameStart, pos);
			while (pos < html.length && /\s/.test(html[pos])) pos++;
			let attrVal = '';
			if (html[pos] === '=') {
				pos++;
				while (pos < html.length && /\s/.test(html[pos])) pos++;
				const q = html[pos];
				if (q === '"' || q === "'") {
					pos++;
					const close = html.indexOf(q, pos);
					attrVal = close === -1 ? html.slice(pos) : html.slice(pos, close);
					pos = close === -1 ? html.length : close + 1;
				} else {
					const vStart = pos;
					while (pos < html.length && !/[\s>]/.test(html[pos])) pos++;
					attrVal = html.slice(vStart, pos);
				}
			}
			if (attrName) el.setAttribute(attrName, attrVal);
		}
		current.appendChild(el);
		if (!selfClosing && !voidTags.has(el.tagName)) stack.push(el);
		cursor = pos;
	}
}

class MiniElement extends MiniNode {
	tagName: string;
	nodeName: string;
	namespaceURI = 'http://www.w3.org/1999/xhtml';
	attributes = new Map<string, string>();
	style: Record<string, any> = {
		overflow: '',
		display: 'block',
		visibility: 'visible',
		position: 'static',
		bottom: '25px',
		setProperty(k: string, v: string) {
			this[k] = v;
		},
		removeProperty(k: string) {
			delete this[k];
		}
	};
	private _inert = false;
	private _hidden = false;
	disabled = false;
	offsetHeight = 56;
	offsetParent: object | null = {};
	content: MiniFragment | null = null;

	constructor(doc: MiniDocument, tagName: string) {
		super(doc, 1);
		this.tagName = tagName.toUpperCase();
		this.nodeName = this.tagName;
		if (this.tagName === 'TEMPLATE') this.content = new MiniFragment(doc);
	}

	get children(): MiniElement[] {
		return this.childNodes.filter((n): n is MiniElement => n instanceof MiniElement);
	}
	get className(): string {
		return this.attributes.get('class') ?? '';
	}
	set className(val: string) {
		if (val) this.attributes.set('class', val);
		else this.attributes.delete('class');
	}
	get classList() {
		const tokens = () => (this.attributes.get('class') ?? '').split(/\s+/).filter(Boolean);
		return {
			contains: (c: string) => tokens().includes(c),
			add: (...names: string[]) => {
				this.className = [...new Set([...tokens(), ...names])].join(' ');
			},
			remove: (...names: string[]) => {
				this.className = tokens()
					.filter((item) => !names.includes(item))
					.join(' ');
			},
			toggle: (name: string, force?: boolean) => {
				const has = tokens().includes(name);
				const next = force ?? !has;
				if (next && !has) this.className = [...tokens(), name].join(' ');
				else if (!next && has)
					this.className = tokens()
						.filter((i) => i !== name)
						.join(' ');
				return next;
			}
		};
	}
	get inert(): boolean {
		return this._inert;
	}
	set inert(v: boolean) {
		const next = Boolean(v);
		if (this._inert === next && this.attributes.has('inert') === next) return;
		this._inert = next;
		if (next) this.attributes.set('inert', '');
		else this.attributes.delete('inert');
		queueInertMutation(this);
	}
	get hidden(): boolean {
		return this._hidden;
	}
	set hidden(v: boolean) {
		this._hidden = Boolean(v);
	}
	set innerHTML(html: string) {
		const target = this.tagName === 'TEMPLATE' && this.content ? this.content : this;
		target.childNodes = [];
		parseMiniHtml(this.ownerDocument, html, target);
	}
	setAttribute(name: string, val: string) {
		const prev = this.attributes.get(name);
		this.attributes.set(name, String(val));
		if (name === 'inert') {
			this._inert = true;
			if (prev !== String(val)) queueInertMutation(this);
		}
	}
	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}
	hasAttribute(name: string): boolean {
		if (name === 'inert' && this._inert) return true;
		return this.attributes.has(name);
	}
	removeAttribute(name: string) {
		const had = this.attributes.delete(name);
		if (name === 'inert') {
			const changed = had || this._inert;
			this._inert = false;
			if (changed) queueInertMutation(this);
		}
	}
	getBoundingClientRect() {
		return { top: 0, left: 0, right: 200, bottom: 56, width: 200, height: this.offsetHeight };
	}
	getClientRects() {
		return [{}];
	}
	focus() {
		if (!this.isConnected || this.disabled || this.closest('[inert]')) return;
		this.ownerDocument.activeElement = this;
	}
	blur() {
		if (this.ownerDocument.activeElement === this) {
			this.ownerDocument.activeElement = this.ownerDocument.body;
		}
	}
	animate(_keyframes: unknown, options?: { duration?: number }) {
		let cancelled = false;
		const rawDuration = Number(options?.duration ?? 0);
		// Model browser Web Animations API frame delay: dummy 0ms setup animations finish on next ~16ms frame,
		// while 300ms dialogMotion / 190ms backdropMotion outros hold the DOM node for their full duration.
		const delayMs = rawDuration <= 0 ? 16 : rawDuration;
		const anim: {
			playState: string;
			currentTime: number;
			effect: unknown;
			onfinish: (() => void) | null;
			cancel: () => void;
		} = {
			playState: 'running',
			currentTime: 0,
			effect: {},
			onfinish: null,
			cancel() {
				cancelled = true;
				anim.playState = 'idle';
				clearTimeout(timer);
			}
		};
		const timer = setTimeout(() => {
			if (cancelled) return;
			anim.currentTime = rawDuration;
			anim.playState = 'finished';
			anim.onfinish?.();
		}, delayMs);
		return anim;
	}

	private matchesSimple(compound: string): boolean {
		let sel = compound.trim();
		if (!sel) return false;
		const attrRegex = /\[([^\]=]+)(?:="?([^"\]]*)"?)?\]/g;
		let m: RegExpExecArray | null;
		while ((m = attrRegex.exec(sel)) !== null) {
			const [, attrName, attrVal] = m;
			if (attrVal !== undefined && m[0].includes('=')) {
				if (this.getAttribute(attrName) !== attrVal) return false;
			} else if (!this.hasAttribute(attrName)) {
				return false;
			}
		}
		sel = sel.replace(/\[[^\]]+\]/g, '');
		if (!sel) return true;
		if (sel.startsWith('#')) return this.getAttribute('id') === sel.slice(1);
		const [tag, ...classes] = sel.split('.');
		if (tag && tag !== '*' && this.tagName !== tag.toUpperCase()) return false;
		return classes.every((cls) => !cls || this.classList.contains(cls));
	}

	matches(selector: string): boolean {
		return selector
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean)
			.some((chain) => {
				const parts = chain.split(/\s+/).filter(Boolean);
				if (!parts.length || !this.matchesSimple(parts[parts.length - 1])) return false;
				let cur: MiniElement | null = this;
				for (let i = parts.length - 2; i >= 0; i--) {
					cur = cur?.parentElement ?? null;
					while (cur && !cur.matchesSimple(parts[i])) cur = cur.parentElement;
					if (!cur) return false;
				}
				return true;
			});
	}

	closest(selector: string): MiniElement | null {
		let cur: MiniElement | null = this;
		while (cur) {
			if (cur.matches(selector)) return cur;
			cur = cur.parentElement;
		}
		return null;
	}

	querySelectorAll(selector: string): MiniElement[] {
		const out: MiniElement[] = [];
		const visit = (el: MiniElement) => {
			for (const child of el.children) {
				if (child.matches(selector)) out.push(child);
				visit(child);
			}
		};
		visit(this);
		return out;
	}

	querySelector(selector: string): MiniElement | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}

	override cloneNode(deep = false): MiniElement {
		const copy = new MiniElement(this.ownerDocument, this.tagName);
		for (const [k, v] of this.attributes.entries()) copy.setAttribute(k, v);
		if (deep) {
			for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
		}
		return copy;
	}
}

class MiniDocument extends MiniNode {
	documentElement: MiniElement;
	body: MiniElement;
	activeElement: MiniElement | null;
	constructor() {
		super(null as unknown as MiniDocument, 9);
		this.ownerDocument = this;
		this.documentElement = new MiniElement(this, 'html');
		this.body = new MiniElement(this, 'body');
		this.documentElement.appendChild(this.body);
		this.appendChild(this.documentElement);
		this.activeElement = this.body;
	}
	createElement(tag: string) {
		return new MiniElement(this, tag);
	}
	createTextNode(text = '') {
		return new MiniText(this, text);
	}
	createComment(text = '') {
		return new MiniComment(this, text);
	}
	createDocumentFragment() {
		return new MiniFragment(this);
	}
	querySelector(sel: string) {
		return this.documentElement.querySelector(sel);
	}
	querySelectorAll(sel: string) {
		return this.documentElement.querySelectorAll(sel);
	}
}

async function flushMicrotasks(turns = 6) {
	for (let i = 0; i < turns; i++) await Promise.resolve();
}

function readSlotAnnouncement(container: MiniElement): string {
	return container
		.querySelectorAll('[data-status-slot]')
		.map((slot) => slot.textContent.trim())
		.filter(Boolean)
		.join(' | ');
}

test('closing ModalDialog under 300ms normal motion releases modal scope at 0ms and announces once on root StatusRegion without re-announcing consumed modal statuses', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const advanceMotion = async () => {
		// Svelte starts WAAPI transitions on a 16ms frame before running their duration timer.
		t.mock.timers.tick(20);
		await flushMicrotasks();
		t.mock.timers.tick(300);
		await flushMicrotasks();
	};

	const doc = new MiniDocument();
	const win = {
		document: doc,
		navigator: { userAgent: 'NodeMiniDOM' },
		matchMedia: (q: string) => ({
			matches: q === '(prefers-reduced-motion: reduce)' ? false : false
		}),
		getComputedStyle: (el: MiniElement) => el.style,
		addEventListener: () => {},
		removeEventListener: () => {},
		requestAnimationFrame: (cb: () => void) => setTimeout(cb, 16),
		cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
	};

	const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
	const globalKeys = [
		'window',
		'document',
		'Node',
		'Element',
		'HTMLElement',
		'Text',
		'Comment',
		'DocumentFragment',
		'MutationObserver',
		'customElements',
		'requestAnimationFrame',
		'cancelAnimationFrame'
	];
	for (const key of globalKeys) {
		savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
	}
	Object.assign(globalThis, {
		window: win,
		document: doc,
		Node: MiniNode,
		Element: MiniElement,
		HTMLElement: MiniElement,
		Text: MiniText,
		Comment: MiniComment,
		DocumentFragment: MiniFragment,
		MutationObserver: MiniMutationObserver,
		customElements: { get: () => undefined },
		requestAnimationFrame: win.requestAnimationFrame,
		cancelAnimationFrame: win.cancelAnimationFrame
	});
	try {
		nodeRequire('svelte/internal/init-operations');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
			throw error;
		}
	}
	statusMod.resetStatus();
	statusMod.setStatusDomEnv({
		document: doc as unknown as Document,
		window: win as unknown as Window & typeof globalThis
	});
	statusMod.setStatusOwner('cook-1:hh-1');

	const compileComponent = (
		filename: string,
		source: string,
		extraMods: Record<string, unknown> = {}
	) => {
		const js = compile(source, { filename, generate: 'client' }).js.code;
		const cjs = ts.transpileModule(js, {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
		}).outputText;
		const noopIcon = () => {};
		const iconProxy = new Proxy({}, { get: () => noopIcon });
		const modMap: Record<string, unknown> = {
			svelte: svelteClientIndex,
			'svelte/internal/disclose-version': {},
			'svelte/internal/init-operations': nodeRequire('svelte/internal/init-operations'),
			'svelte/internal/client': svelteInternalClient,
			'@lucide/svelte': iconProxy,
			'#lib/action-labels.ts': actionLabelsMod,
			'#lib/focus.ts': focusMod,
			'#lib/motion.ts': motionMod,
			'#lib/status.ts': statusMod,
			...extraMods
		};
		const exports: { default?: any } = {};
		const sandbox: Record<string, unknown> = {
			exports,
			module: { exports },
			require: (id: string) => {
				if (id === 'svelte/internal/init-operations') return nodeRequire(id);
				if (id in modMap) return modMap[id];
				throw new Error(`Unexpected dependency ${id} in ${filename}`);
			},
			window: win,
			document: doc,
			MutationObserver: MiniMutationObserver,
			CustomEvent,
			requestAnimationFrame: win.requestAnimationFrame,
			cancelAnimationFrame: win.cancelAnimationFrame,
			queueMicrotask,
			setTimeout,
			clearTimeout
		};
		sandbox.globalThis = sandbox;
		runInNewContext(cjs, sandbox);
		return exports.default;
	};

	const DialogCloseButton = compileComponent(
		'src/lib/components/DialogCloseButton.svelte',
		readFileSync('src/lib/components/DialogCloseButton.svelte', 'utf8')
	);
	const ModalDialog = compileComponent(
		'src/lib/components/ModalDialog.svelte',
		readFileSync('src/lib/components/ModalDialog.svelte', 'utf8'),
		{ '#lib/components/DialogCloseButton.svelte': { __esModule: true, default: DialogCloseButton } }
	);
	const StatusRegion = compileComponent(
		'src/lib/components/StatusRegion.svelte',
		readFileSync('src/lib/components/StatusRegion.svelte', 'utf8')
	);
	const Harness = compileComponent(
		'StatusOutroHarness.svelte',
		`<script>
			import ModalDialog from '#lib/components/ModalDialog.svelte';
			import StatusRegion from '#lib/components/StatusRegion.svelte';
			let {
				modalOpen = false,
				stackedOpen = false,
				butlerOpen = false,
				owner = 'cook-1:hh-1'
			} = $props();
		</script>
		<div class="root-host">
			<StatusRegion {owner} muted={Boolean(modalOpen || stackedOpen || butlerOpen)} />
		</div>
		{#if modalOpen}
			<div class="detail-host" inert={stackedOpen}>
				<ModalDialog label="Recipe detail" onclose={() => {}}>
					<StatusRegion modal {owner} />
				</ModalDialog>
			</div>
		{/if}
		{#if stackedOpen}
			<div class="editor-host">
				<ModalDialog label="Edit recipe" onclose={() => {}}>
					<StatusRegion modal {owner} />
				</ModalDialog>
			</div>
		{/if}
		{#if butlerOpen}
			<div class="butler-host" role="dialog">
				<StatusRegion modal open={butlerOpen} {owner} />
			</div>
		{/if}`,
		{
			'#lib/components/ModalDialog.svelte': { __esModule: true, default: ModalDialog },
			'#lib/components/StatusRegion.svelte': { __esModule: true, default: StatusRegion }
		}
	);

	const { mount, unmount, flushSync } = svelteClientIndex as {
		mount: (comp: any, opts: any) => any;
		unmount: (inst: any) => Promise<void>;
		flushSync: () => void;
	};

	const target = doc.createElement('div');
	doc.body.appendChild(target);
	const props = svelteInternalClient.proxy({
		modalOpen: false,
		stackedOpen: false,
		butlerOpen: false,
		owner: 'cook-1:hh-1'
	});

	let instance: any;
	try {
		instance = mount(Harness, { target, props });
		flushSync();
		await flushMicrotasks();

		const rootHost = target.querySelector('.root-host')!;
		let rootSlotMutations = 0;
		let lastRootText = '';
		const checkRootMutation = () => {
			const next = readSlotAnnouncement(rootHost);
			if (next && next !== lastRootText) {
				rootSlotMutations += 1;
			}
			lastRootText = next;
		};

		// 1. Open primary ModalDialog (RecipeDetail) and emit a non-closing notification (e.g. nutrition/rating)
		props.modalOpen = true;
		flushSync();
		await flushMicrotasks();
		await advanceMotion();

		const detailHost = target.querySelector('.detail-host')!;
		assert.ok(detailHost.querySelector('[role="dialog"]'));
		assert.notEqual(statusMod.statusStore.state.activeScope, 'root');

		statusMod.notifyStatus('Nutrition estimate refreshed, per serving.');
		flushSync();
		await flushMicrotasks();
		checkRootMutation();

		assert.equal(
			readSlotAnnouncement(detailHost),
			'Nutrition estimate refreshed, per serving.',
			'Non-closing modal notification announces inside active modal StatusRegion'
		);
		assert.equal(readSlotAnnouncement(rootHost), '');
		assert.equal(rootSlotMutations, 0);
		assert.equal(statusMod.statusStore.state.announcedVersion, statusMod.statusStore.state.version);

		// Close RecipeDetail WITHOUT a new notify: root StatusRegion must NOT re-announce consumed version
		props.modalOpen = false;
		flushSync();
		await flushMicrotasks();
		checkRootMutation();

		assert.ok(
			target.querySelector('.detail-host [role="dialog"]'),
			'Closing ModalDialog stays mounted during 300ms normal motion outro'
		);
		assert.equal(
			statusMod.statusStore.state.activeScope,
			'root',
			'ModalDialog releases modal scope at 0ms before 300ms outro finishes'
		);
		assert.equal(
			readSlotAnnouncement(rootHost),
			'',
			'Already-consumed modal notification never re-announces on root StatusRegion during close'
		);
		assert.equal(rootSlotMutations, 0);

		await advanceMotion();
		assert.equal(Boolean(target.querySelector('.detail-host')), false);
		checkRootMutation();
		assert.equal(rootSlotMutations, 0);

		// 2. Non-closing ButlerChat notification announces once inside ButlerChat and not again on close
		props.butlerOpen = true;
		flushSync();
		await flushMicrotasks();
		const butlerHost = target.querySelector('.butler-host')!;
		statusMod.notifyStatus('Added 2 pantry items.');
		flushSync();
		await flushMicrotasks();
		assert.equal(readSlotAnnouncement(butlerHost), 'Added 2 pantry items.');
		assert.equal(readSlotAnnouncement(rootHost), '');

		props.butlerOpen = false;
		flushSync();
		await flushMicrotasks();
		checkRootMutation();
		assert.equal(readSlotAnnouncement(rootHost), '');
		assert.equal(rootSlotMutations, 0);

		// 3. Closing ModalDialog + notify (close -> notify) under 300ms outro announces at 0ms on root once
		props.modalOpen = true;
		flushSync();
		await flushMicrotasks();
		await advanceMotion();

		props.modalOpen = false;
		statusMod.notifyStatus('Preferences saved.');
		flushSync();
		await flushMicrotasks();
		checkRootMutation();

		const closingDialog = target.querySelector('.detail-host [role="dialog"]');
		assert.ok(closingDialog, 'Dialog remains in DOM at 0ms while 300ms outro runs');
		assert.equal(closingDialog.hasAttribute('data-modal-closing'), true);
		assert.equal(statusMod.statusStore.state.activeScope, 'root');
		assert.equal(statusMod.statusStore.state.freshInCurrentTurn, false);
		assert.equal(
			readSlotAnnouncement(rootHost),
			'Preferences saved.',
			'Root StatusRegion mutates [data-status-slot] at 0ms during 300ms ModalDialog outro'
		);
		assert.equal(rootSlotMutations, 1);

		// Advance past 16ms WAAPI frame start and full 300ms outro completion: zero duplicate announcement
		await advanceMotion();
		checkRootMutation();
		assert.equal(Boolean(target.querySelector('.detail-host')), false);
		assert.equal(rootSlotMutations, 1, 'Single notify never announces twice across outro');

		// 4. Reverse call order (notify -> close after microtask expiry) still announces unconsumed version once
		props.modalOpen = true;
		flushSync();
		await flushMicrotasks();
		await advanceMotion();

		// Simulate notify firing right as dialog closes across microtask boundary
		statusMod.notifyStatus('Meal marked cooked.');
		props.modalOpen = false;
		await flushMicrotasks();
		flushSync();
		await flushMicrotasks();
		checkRootMutation();

		assert.ok(target.querySelector('.detail-host [role="dialog"]'));
		assert.equal(readSlotAnnouncement(rootHost), 'Meal marked cooked.');
		assert.equal(rootSlotMutations, 2);

		await advanceMotion();
		checkRootMutation();
		assert.equal(rootSlotMutations, 2);

		// 5. Stacked ModalDialog (RecipeEditor closing over open RecipeDetail) hands scope back at 0ms
		props.modalOpen = true;
		flushSync();
		await flushMicrotasks();
		await advanceMotion();

		props.stackedOpen = true;
		flushSync();
		await flushMicrotasks();
		await advanceMotion();

		props.stackedOpen = false;
		statusMod.notifyStatus('Recipe updated.');
		flushSync();
		await flushMicrotasks();

		assert.ok(
			target.querySelector('.editor-host [role="dialog"]'),
			'Closing stacked RecipeEditor dialog is still animating its 300ms outro'
		);
		assert.equal(
			readSlotAnnouncement(target.querySelector('.detail-host')!),
			'Recipe updated.',
			'Underlying open RecipeDetail StatusRegion receives announcement at 0ms'
		);
		assert.equal(readSlotAnnouncement(rootHost), '');
	} finally {
		if (instance) await unmount(instance);
		miniObservers.clear();
		statusMod.setStatusDomEnv(undefined);
		statusMod.resetStatus();
		for (const [key, desc] of savedGlobals.entries()) {
			if (desc) Object.defineProperty(globalThis, key, desc);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import * as svelte from 'svelte';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import * as ariaLabelsMod from '../src/lib/aria-labels.ts';
import * as aiConnectionsMod from '../src/lib/ai-connections.ts';
import * as aiContinuationMod from '../src/lib/ai-continuation.ts';
import * as butlerActionsMod from '../src/lib/butler-actions.ts';
import * as butlerChatMod from '../src/lib/butler-chat.ts';
import * as dataMod from '../src/lib/data.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import * as focusMod from '../src/lib/focus.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as identityHeadersMod from '../src/lib/identity-headers.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import * as searchPickerMod from '../src/lib/search-picker.ts';
import * as statusMod from '../src/lib/status.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';

import {
	compileSvelteClient,
	compileSvelteClientScript,
	componentModule,
	createPageModulePreset,
	iconProxy,
	initSvelteDomOperations,
	injectScriptHook,
	loadSvelteClientComponent,
	makeMemoryStorage,
	noopComponentModule,
	svelteClient as svelteInternalClient,
	svelteClientIndex
} from './helpers/svelte-vm-registry.ts';

const {
	HANDOFF_FOCUSABLE_SELECTOR,
	activeFocusedElement,
	busyAction,
	focusHandoff,
	focusTrap,
	focusableControls,
	getFocusableControls,
	isFocusable
} = focusMod;
const { createRawSnippet, flushSync, mount, unmount } = svelteClientIndex;

type ListenerEntry = {
	listener: (event: any) => void;
	capture: boolean;
};

type ObserverTarget = {
	target: MockNode;
	attributeFilter?: string[];
};

type SelectorStep = {
	combinator: 'descendant' | 'child';
	compound: string;
};

function splitTopLevelCommas(selector: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < selector.length; i++) {
		const ch = selector[i];
		if (ch === '(' || ch === '[') depth += 1;
		else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
		else if (ch === ',' && depth === 0) {
			parts.push(selector.slice(start, i).trim());
			start = i + 1;
		}
	}
	parts.push(selector.slice(start).trim());
	return parts.filter(Boolean);
}

function tokenizeSelectorSteps(singleSelector: string): SelectorStep[] {
	const steps: SelectorStep[] = [];
	let depth = 0;
	let buf = '';
	let nextCombinator: 'descendant' | 'child' = 'descendant';

	const flush = () => {
		const trimmed = buf.trim();
		if (trimmed) {
			steps.push({ combinator: nextCombinator, compound: trimmed });
			nextCombinator = 'descendant';
		}
		buf = '';
	};

	for (let i = 0; i < singleSelector.length; i++) {
		const ch = singleSelector[i];
		if (ch === '(' || ch === '[') {
			depth += 1;
			buf += ch;
		} else if (ch === ')' || ch === ']') {
			depth = Math.max(0, depth - 1);
			buf += ch;
		} else if (depth === 0 && ch === '>') {
			flush();
			nextCombinator = 'child';
		} else if (depth === 0 && /\s/.test(ch)) {
			flush();
		} else {
			buf += ch;
		}
	}
	flush();
	return steps;
}

const activeObservers = new Set<MockMutationObserver>();

class MockMutationObserver {
	private callback: (
		records: Array<{ type: 'attributes'; target: MockNode; attributeName: string }>
	) => void;
	private targets: ObserverTarget[] = [];
	private pending: Array<{ type: 'attributes'; target: MockNode; attributeName: string }> = [];
	private scheduled = false;

	constructor(
		callback: (
			records: Array<{ type: 'attributes'; target: MockNode; attributeName: string }>
		) => void
	) {
		this.callback = callback;
	}

	observe(target: MockNode, options?: { attributes?: boolean; attributeFilter?: string[] }) {
		this.targets.push({ target, attributeFilter: options?.attributeFilter });
		activeObservers.add(this);
	}

	disconnect() {
		this.targets = [];
		this.pending = [];
		activeObservers.delete(this);
	}

	notifyAttribute(target: MockNode, attributeName: string) {
		const matched = this.targets.some(
			(entry) =>
				entry.target === target &&
				(!entry.attributeFilter || entry.attributeFilter.includes(attributeName))
		);
		if (!matched) return;
		this.pending.push({ type: 'attributes', target, attributeName });
		if (!this.scheduled) {
			this.scheduled = true;
			queueMicrotask(() => {
				this.scheduled = false;
				if (!this.pending.length || !activeObservers.has(this)) return;
				const batch = this.pending.splice(0, this.pending.length);
				this.callback(batch);
			});
		}
	}
}

function notifyAttributeMutation(target: MockNode, attributeName: string) {
	for (const observer of [...activeObservers]) {
		observer.notifyAttribute(target, attributeName);
	}
}

class MockEventTarget {
	listeners = new Map<string, ListenerEntry[]>();

	addEventListener(
		type: string,
		listener: (event: any) => void,
		options?: boolean | { capture?: boolean }
	) {
		const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
		let list = this.listeners.get(type);
		if (!list) {
			list = [];
			this.listeners.set(type, list);
		}
		if (!list.some((item) => item.listener === listener && item.capture === capture)) {
			list.push({ listener, capture });
		}
	}

	removeEventListener(
		type: string,
		listener: (event: any) => void,
		options?: boolean | { capture?: boolean }
	) {
		const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
		const list = this.listeners.get(type);
		if (!list) return;
		const idx = list.findIndex((item) => item.listener === listener && item.capture === capture);
		if (idx !== -1) list.splice(idx, 1);
	}

	invokeListeners(
		type: string,
		event: any,
		capturePhase: boolean,
		isImmediateStopped?: () => boolean
	) {
		const list = [...(this.listeners.get(type) ?? [])];
		for (const entry of list) {
			if (entry.capture === capturePhase) {
				entry.listener.call(this, event);
				if (isImmediateStopped?.()) break;
			}
		}
	}

	dispatchEvent(rawEvent: {
		type: string;
		bubbles?: boolean;
		target?: unknown;
		[key: string]: any;
	}) {
		const bubbles = Boolean(rawEvent.bubbles);
		if (!bubbles) {
			let prevented = Boolean(rawEvent.defaultPrevented);
			let immediateStopped = false;
			if (!rawEvent.target) {
				Object.defineProperty(rawEvent, 'target', {
					configurable: true,
					value: this
				});
			}
			Object.defineProperty(rawEvent, 'currentTarget', {
				configurable: true,
				value: this
			});
			if (typeof rawEvent.preventDefault !== 'function') {
				rawEvent.preventDefault = () => {
					prevented = true;
				};
				Object.defineProperty(rawEvent, 'defaultPrevented', {
					configurable: true,
					get: () => prevented
				});
			}
			if (typeof rawEvent.stopPropagation !== 'function') {
				rawEvent.stopPropagation = () => {};
			}
			if (typeof rawEvent.stopImmediatePropagation !== 'function') {
				rawEvent.stopImmediatePropagation = () => {
					immediateStopped = true;
				};
			}
			this.invokeListeners(rawEvent.type, rawEvent, false, () => immediateStopped);
			return !rawEvent.defaultPrevented;
		}
		return dispatchBubbling(this, rawEvent);
	}

	dispatch(init: { type: string; bubbles?: boolean; [key: string]: any }) {
		const event: Record<string, any> = { ...init };
		const allowed = this.dispatchEvent(event as { type: string; bubbles?: boolean });
		return { ...event, defaultPrevented: !allowed };
	}
}

class MockNode extends MockEventTarget {
	nodeType = 1;
	childNodes: MockNode[] = [];
	parentNode: MockNode | null = null;
	ownerDocument: MockDocument;
	data = '';

	constructor(doc: MockDocument, nodeType = 1) {
		super();
		this.ownerDocument = doc;
		this.nodeType = nodeType;
	}

	get parentElement(): MockElement | null {
		return this.parentNode instanceof MockElement ? this.parentNode : null;
	}

	get firstChild(): MockNode | null {
		return this.childNodes[0] ?? null;
	}

	get lastChild(): MockNode | null {
		return this.childNodes[this.childNodes.length - 1] ?? null;
	}

	get nextSibling(): MockNode | null {
		if (!this.parentNode) return null;
		const idx = this.parentNode.childNodes.indexOf(this);
		return idx !== -1 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
	}

	get previousSibling(): MockNode | null {
		if (!this.parentNode) return null;
		const idx = this.parentNode.childNodes.indexOf(this);
		return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
	}

	get isConnected(): boolean {
		let cur: MockNode | null = this;
		while (cur) {
			if (cur === this.ownerDocument || cur === this.ownerDocument.documentElement) return true;
			cur = cur.parentNode;
		}
		return false;
	}

	get nodeValue(): string | null {
		return this.nodeType === 3 || this.nodeType === 8 ? this.data : null;
	}

	set nodeValue(value: string | null) {
		if (this.nodeType === 3 || this.nodeType === 8) {
			this.data = value ?? '';
		}
	}

	get textContent(): string {
		if (this.nodeType === 3 || this.nodeType === 8) return this.data;
		return this.childNodes.map((child) => child.textContent).join('');
	}

	set textContent(value: string) {
		if (this.nodeType === 3 || this.nodeType === 8) {
			this.data = value;
			return;
		}
		for (const child of this.childNodes) child.parentNode = null;
		this.childNodes = value ? [new MockText(this.ownerDocument, value)] : [];
		for (const child of this.childNodes) child.parentNode = this;
	}

	appendChild<T extends MockNode>(node: T): T {
		return this.insertBefore(node, null);
	}

	append(...nodes: MockNode[]) {
		for (const node of nodes) this.appendChild(node);
		return this;
	}

	insertBefore<T extends MockNode>(node: T, ref: MockNode | null): T {
		const nodesToInsert =
			node instanceof MockDocumentFragment ? [...node.childNodes] : [node as MockNode];
		if (node instanceof MockDocumentFragment) node.childNodes = [];
		for (const item of nodesToInsert) {
			if (item.parentNode) item.parentNode.removeChild(item);
			item.parentNode = this;
			if (ref === null) {
				this.childNodes.push(item);
			} else {
				const idx = this.childNodes.indexOf(ref);
				if (idx === -1) this.childNodes.push(item);
				else this.childNodes.splice(idx, 0, item);
			}
		}
		return node;
	}

	removeChild<T extends MockNode>(node: T): T {
		const idx = this.childNodes.indexOf(node);
		if (idx !== -1) {
			const active = this.ownerDocument?.activeElement;
			const removingActive = Boolean(
				active && active !== this.ownerDocument.body && node.contains(active)
			);
			if (removingActive && active) {
				this.ownerDocument.activeElement = this.ownerDocument.body;
				dispatchBubbling(active, { type: 'focusout', relatedTarget: null, bubbles: true });
			}
			this.childNodes.splice(idx, 1);
			node.parentNode = null;
		}
		return node;
	}

	remove() {
		if (this.parentNode) this.parentNode.removeChild(this);
	}

	before(...nodes: MockNode[]) {
		if (!this.parentNode) return;
		for (const node of nodes) this.parentNode.insertBefore(node, this);
	}

	after(...nodes: MockNode[]) {
		if (!this.parentNode) return;
		const ref = this.nextSibling;
		for (const node of nodes) this.parentNode.insertBefore(node, ref);
	}

	contains(other: MockNode | null): boolean {
		let cur = other;
		while (cur) {
			if (cur === this) return true;
			cur = cur.parentNode;
		}
		return false;
	}

	cloneNode(deep = false): MockNode {
		const copy = new MockNode(this.ownerDocument, this.nodeType);
		copy.data = this.data;
		if (deep) {
			for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
		}
		return copy;
	}
}

class MockText extends MockNode {
	constructor(doc: MockDocument, text = '') {
		super(doc, 3);
		this.data = text;
	}

	override cloneNode(): MockText {
		return new MockText(this.ownerDocument, this.data);
	}
}

class MockComment extends MockNode {
	constructor(doc: MockDocument, text = '') {
		super(doc, 8);
		this.data = text;
	}

	override cloneNode(): MockComment {
		return new MockComment(this.ownerDocument, this.data);
	}
}

class MockDocumentFragment extends MockNode {
	constructor(doc: MockDocument) {
		super(doc, 11);
	}

	override cloneNode(deep = false): MockDocumentFragment {
		const copy = new MockDocumentFragment(this.ownerDocument);
		if (deep) {
			for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
		}
		return copy;
	}
}

class MockElement extends MockNode {
	tagName: string;
	nodeName: string;
	namespaceURI = 'http://www.w3.org/1999/xhtml';
	attributes = new Map<string, string>();
	style: Record<string, string> = {
		overflow: '',
		display: 'block',
		visibility: 'visible',
		position: 'static'
	};
	private _hidden = false;
	private _inert = false;
	private _disabled = false;
	open = false;
	selected = false;
	scrollTop = 0;
	offsetParent: object | null = {};
	lastFocusOptions: { preventScroll?: boolean } | undefined = undefined;
	content: MockDocumentFragment | null = null;
	private _innerHTML = '';

	get options(): MockElement[] {
		return this.tagName === 'SELECT' ? this.querySelectorAll('option') : [];
	}

	constructor(doc: MockDocument, tagName: string, attrs: Record<string, string> = {}) {
		super(doc, 1);
		this.tagName = tagName.toUpperCase();
		this.nodeName = this.tagName;
		if (this.tagName === 'TEMPLATE') {
			this.content = new MockDocumentFragment(doc);
		}
		for (const [key, value] of Object.entries(attrs)) {
			this.setAttribute(key, value);
		}
	}

	get id(): string {
		return this.attributes.get('id') ?? '';
	}

	get disabled(): boolean {
		return this._disabled;
	}

	set disabled(value: boolean) {
		this._disabled = Boolean(value);
		if (this._disabled) this.attributes.set('disabled', '');
		else this.attributes.delete('disabled');
	}

	set id(value: string) {
		if (value) this.setAttribute('id', value);
		else this.removeAttribute('id');
	}

	get type(): string {
		return this.attributes.get('type') ?? (this.tagName === 'BUTTON' ? 'submit' : '');
	}

	set type(value: string) {
		if (value) this.setAttribute('type', value);
		else this.removeAttribute('type');
	}

	get tabIndex(): number {
		if (this.attributes.has('tabindex')) return Number(this.attributes.get('tabindex'));
		if (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(this.tagName)) return 0;
		if (this.tagName === 'A' && this.attributes.has('href')) return 0;
		if (
			this.tagName === 'SUMMARY' &&
			this.parentElement?.tagName === 'DETAILS' &&
			this.parentElement.children.find((child) => child.tagName === 'SUMMARY') === this
		) {
			return 0;
		}
		return -1;
	}

	set tabIndex(value: number) {
		this.setAttribute('tabindex', String(value));
	}

	get children(): MockElement[] {
		return this.childNodes.filter((child): child is MockElement => child instanceof MockElement);
	}

	get className(): string {
		return this.attributes.get('class') ?? '';
	}

	set className(value: string) {
		if (value) this.attributes.set('class', value);
		else this.attributes.delete('class');
	}

	get classList() {
		const tokens = () =>
			(this.attributes.get('class') ?? '')
				.split(/\s+/)
				.map((part) => part.trim())
				.filter(Boolean);
		return {
			get length() {
				return tokens().length;
			},
			get [0]() {
				return tokens()[0];
			},
			item: (index: number) => tokens()[index] ?? null,
			contains: (cls: string) => tokens().includes(cls),
			add: (...names: string[]) => {
				const set = new Set([...tokens(), ...names]);
				this.className = [...set].join(' ');
			},
			remove: (...names: string[]) => {
				const removeSet = new Set(names);
				this.className = tokens()
					.filter((item) => !removeSet.has(item))
					.join(' ');
			},
			toggle: (name: string, force?: boolean) => {
				const cur = tokens();
				const has = cur.includes(name);
				const shouldHave = force ?? !has;
				if (shouldHave && !has) this.className = [...cur, name].join(' ');
				else if (!shouldHave && has) this.className = cur.filter((item) => item !== name).join(' ');
				return shouldHave;
			}
		};
	}

	get hidden(): boolean {
		return this._hidden;
	}

	set hidden(value: boolean) {
		const next = Boolean(value);
		this._hidden = next;
		if (next) this.attributes.set('hidden', '');
		else this.attributes.delete('hidden');
	}

	get inert(): boolean {
		return this._inert;
	}

	set inert(value: boolean) {
		const next = Boolean(value);
		if (this._inert === next && this.attributes.has('inert') === next) return;
		this._inert = next;
		if (next) this.attributes.set('inert', '');
		else this.attributes.delete('inert');
		notifyAttributeMutation(this, 'inert');
	}

	get innerHTML(): string {
		return this._innerHTML;
	}

	set innerHTML(html: string) {
		this._innerHTML = html;
		const target = this.tagName === 'TEMPLATE' && this.content ? this.content : this;
		target.childNodes = [];
		parseHtmlInto(this.ownerDocument, html, target);
	}

	override append(...nodes: MockNode[]) {
		for (const node of nodes) this.appendChild(node);
		return this;
	}

	getClientRects() {
		return this.offsetParent !== null || this.style.position === 'fixed' ? [{}] : [];
	}

	focus(options?: { preventScroll?: boolean }) {
		if (!this.isConnected || this.disabled || this.closest('[inert], [hidden]')) return;
		if (this.tagName === 'SUMMARY' && !this.attributes.has('tabindex')) {
			const firstSummary =
				this.parentElement?.tagName === 'DETAILS'
					? this.parentElement.children.find((child) => child.tagName === 'SUMMARY')
					: null;
			if (firstSummary !== this) return;
		}
		this.lastFocusOptions = options;
		const previous = this.ownerDocument.activeElement;
		this.ownerDocument.activeElement = this;
		if (previous && previous !== this && previous !== this.ownerDocument.body) {
			dispatchBubbling(previous, { type: 'focusout', relatedTarget: this, bubbles: true });
		}
		dispatchBubbling(this, { type: 'focusin', relatedTarget: previous, bubbles: true });
	}

	blur() {
		if (this.ownerDocument.activeElement === this) {
			this.ownerDocument.activeElement = this.ownerDocument.body;
		}
	}

	closest(selector: string): MockElement | null {
		let cur: MockElement | null = this;
		while (cur) {
			if (cur.matches(selector)) return cur;
			cur = cur.parentElement;
		}
		return null;
	}

	matches(selector: string, scopeRoot?: MockElement): boolean {
		return splitTopLevelCommas(selector).some((part) => this.matchesChain(part, scopeRoot));
	}

	private matchesChain(selector: string, scopeRoot?: MockElement): boolean {
		const steps = tokenizeSelectorSteps(selector);
		if (!steps.length) return false;
		return this.matchStepIndex(steps, steps.length - 1, scopeRoot);
	}

	private matchStepIndex(steps: SelectorStep[], index: number, scopeRoot?: MockElement): boolean {
		const step = steps[index];
		if (!this.matchesCompound(step.compound, scopeRoot)) return false;
		if (index === 0) return true;
		const prevCombinator = step.combinator;
		if (prevCombinator === 'child') {
			return Boolean(
				this.parentElement && this.parentElement.matchStepIndex(steps, index - 1, scopeRoot)
			);
		}
		let ancestor = this.parentElement;
		while (ancestor) {
			if (ancestor.matchStepIndex(steps, index - 1, scopeRoot)) return true;
			ancestor = ancestor.parentElement;
		}
		return false;
	}

	private matchesCompound(raw: string, scopeRoot?: MockElement): boolean {
		let sel = raw.trim();
		if (!sel) return false;
		if (sel === ':scope') return scopeRoot ? this === scopeRoot : true;

		while (sel.includes(':not(')) {
			const start = sel.indexOf(':not(');
			let depth = 1;
			let end = start + 5;
			while (end < sel.length && depth > 0) {
				if (sel[end] === '(') depth += 1;
				else if (sel[end] === ')') depth -= 1;
				end += 1;
			}
			const inner = sel.slice(start + 5, end - 1);
			if (this.matches(inner, scopeRoot)) return false;
			sel = sel.slice(0, start) + sel.slice(end);
		}

		if (sel.includes(':first-of-type')) {
			if (!this.parentElement) return false;
			const firstSameTag = this.parentElement.children.find((c) => c.tagName === this.tagName);
			if (firstSameTag !== this) return false;
			sel = sel.replaceAll(':first-of-type', '');
		}

		const nthChildMatch = sel.match(/:nth-child\((\d+)\)/);
		if (nthChildMatch) {
			if (!this.parentElement) return false;
			const expectedIdx = Number(nthChildMatch[1]) - 1;
			if (this.parentElement.children.indexOf(this) !== expectedIdx) return false;
			sel = sel.replace(/:nth-child\(\d+\)/g, '');
		}

		const attrRegex = /\[([^\]^=]+)(\^=|=)?"?([^"\]]*)"?\]/g;
		let attrMatch: RegExpExecArray | null;
		while ((attrMatch = attrRegex.exec(sel)) !== null) {
			const [, attrName, op, attrVal] = attrMatch;
			if (attrName === 'tabindex') {
				const explicit = this.attributes.get('tabindex');
				if (explicit === undefined) return false;
				if (op === '=' && explicit !== attrVal) return false;
			} else if (op === '^=') {
				const current = this.getAttribute(attrName);
				if (!current || !current.startsWith(attrVal)) return false;
			} else if (op === '=') {
				if (this.getAttribute(attrName) !== attrVal) return false;
			} else if (!this.hasAttribute(attrName)) {
				return false;
			}
		}
		sel = sel.replace(/\[[^\]]+\]/g, '');
		if (!sel) return true;
		if (sel.startsWith('#')) {
			return this.id === sel.slice(1);
		}
		const [tagPart, ...classes] = sel.split('.');
		if (tagPart && tagPart !== '*' && this.tagName !== tagPart.toUpperCase()) {
			return false;
		}
		for (const cls of classes) {
			const unescaped = cls.replace(/\\/g, '');
			if (unescaped && !this.classList.contains(unescaped)) return false;
		}
		return true;
	}

	querySelector(selector: string): MockElement | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}

	querySelectorAll(selector: string): MockElement[] {
		const results: MockElement[] = [];
		const visit = (el: MockElement) => {
			for (const child of el.children) {
				if (child.matches(selector, this)) results.push(child);
				visit(child);
			}
		};
		visit(this);
		return results;
	}

	setAttribute(name: string, value: string) {
		const prevHad = this.attributes.has(name);
		const prevVal = this.attributes.get(name);
		if (name === 'disabled' && (value as unknown) === false) {
			this.attributes.delete('disabled');
			this._disabled = false;
			return;
		}
		this.attributes.set(name, String(value));
		if (name === 'open') this.open = true;
		if (name === 'disabled') this._disabled = true;
		if (name === 'hidden') this._hidden = true;
		if (name === 'inert') {
			this._inert = true;
			if (!prevHad || prevVal !== String(value)) notifyAttributeMutation(this, 'inert');
		}
	}

	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}

	hasAttribute(name: string): boolean {
		if (name === 'inert' && this._inert) return true;
		if (name === 'hidden' && this._hidden) return true;
		if (name === 'open' && this.open) return true;
		if (name === 'disabled' && this.disabled) return true;
		return this.attributes.has(name);
	}

	removeAttribute(name: string) {
		const had = this.attributes.delete(name);
		if (name === 'open') this.open = false;
		if (name === 'disabled') this.disabled = false;
		if (name === 'hidden') this._hidden = false;
		if (name === 'inert') {
			const changed = had || this._inert;
			this._inert = false;
			if (changed) notifyAttributeMutation(this, 'inert');
		}
	}

	override cloneNode(deep = false): MockElement {
		const copy = new MockElement(this.ownerDocument, this.tagName);
		for (const [k, v] of this.attributes.entries()) copy.setAttribute(k, v);
		if (deep) {
			for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
		}
		return copy;
	}
}

class MockHTMLMediaElement extends MockElement {}

function isHtmlWhitespace(ch: string): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isTagNameChar(ch: string): boolean {
	const code = ch.charCodeAt(0);
	return (
		(code >= 65 && code <= 90) ||
		(code >= 97 && code <= 122) ||
		(code >= 48 && code <= 57) ||
		ch === '-'
	);
}

function findHtmlCommentEnd(html: string, contentStart: number): { dataEnd: number; next: number } {
	if (html.startsWith('>', contentStart)) {
		return { dataEnd: contentStart, next: contentStart + 1 };
	}
	if (html.startsWith('->', contentStart)) {
		return { dataEnd: contentStart, next: contentStart + 2 };
	}
	for (let i = contentStart; i < html.length; i++) {
		if (html.startsWith('-->', i)) {
			return { dataEnd: i, next: i + 3 };
		}
		if (html.startsWith('--!>', i)) {
			return { dataEnd: i, next: i + 4 };
		}
	}
	return { dataEnd: html.length, next: html.length };
}

function parseHtmlInto(doc: MockDocument, html: string, parent: MockNode) {
	const stack: MockNode[] = [parent];
	const voidTags = new Set(['INPUT', 'IMG', 'BR', 'HR', 'META', 'LINK']);
	let cursor = 0;

	while (cursor < html.length) {
		const current = stack[stack.length - 1];
		const lt = html.indexOf('<', cursor);
		if (lt === -1) {
			current.appendChild(new MockText(doc, html.slice(cursor)));
			break;
		}
		if (lt > cursor) {
			current.appendChild(new MockText(doc, html.slice(cursor, lt)));
			cursor = lt;
		}

		if (html.startsWith('<!--', cursor)) {
			const { dataEnd, next } = findHtmlCommentEnd(html, cursor + 4);
			current.appendChild(new MockComment(doc, html.slice(cursor + 4, dataEnd)));
			cursor = next;
			continue;
		}

		if (html.startsWith('</', cursor)) {
			const gt = html.indexOf('>', cursor + 2);
			if (gt === -1) break;
			if (stack.length > 1) stack.pop();
			cursor = gt + 1;
			continue;
		}

		let pos = cursor + 1;
		while (pos < html.length && isTagNameChar(html[pos])) pos++;
		const tag = html.slice(cursor + 1, pos);
		if (!tag) {
			current.appendChild(new MockText(doc, '<'));
			cursor += 1;
			continue;
		}

		const el = new MockElement(doc, tag);
		let selfClosing = false;
		while (pos < html.length) {
			while (pos < html.length && isHtmlWhitespace(html[pos])) pos++;
			if (pos >= html.length) break;
			if (html[pos] === '>') {
				pos += 1;
				break;
			}
			if (html[pos] === '/' && html[pos + 1] === '>') {
				selfClosing = true;
				pos += 2;
				break;
			}

			const nameStart = pos;
			while (
				pos < html.length &&
				!isHtmlWhitespace(html[pos]) &&
				html[pos] !== '=' &&
				html[pos] !== '>' &&
				!(html[pos] === '/' && html[pos + 1] === '>')
			) {
				pos++;
			}
			const attrName = html.slice(nameStart, pos);
			while (pos < html.length && isHtmlWhitespace(html[pos])) pos++;

			let attrValue = '';
			if (html[pos] === '=') {
				pos += 1;
				while (pos < html.length && isHtmlWhitespace(html[pos])) pos++;
				const quote = html[pos];
				if (quote === '"' || quote === "'") {
					pos += 1;
					const valStart = pos;
					const closeQuote = html.indexOf(quote, pos);
					if (closeQuote === -1) {
						attrValue = html.slice(valStart);
						pos = html.length;
					} else {
						attrValue = html.slice(valStart, closeQuote);
						pos = closeQuote + 1;
					}
				} else {
					const valStart = pos;
					while (pos < html.length && !isHtmlWhitespace(html[pos]) && html[pos] !== '>') {
						pos++;
					}
					attrValue = html.slice(valStart, pos);
				}
			}

			if (attrName) el.setAttribute(attrName, attrValue);
		}

		current.appendChild(el);
		if (!selfClosing && !voidTags.has(el.tagName)) {
			stack.push(el);
		}
		cursor = pos;
	}
}

function dispatchBubbling(startTarget: MockEventTarget, rawEvent: Record<string, any>): boolean {
	const doc =
		startTarget instanceof MockNode
			? startTarget.ownerDocument
			: startTarget instanceof MockDocument
				? startTarget
				: mockDoc;
	const path: MockEventTarget[] = [];
	if (startTarget instanceof MockNode) {
		let cur: MockNode | null = startTarget;
		while (cur) {
			path.push(cur);
			cur = cur.parentNode;
		}
		if (path[path.length - 1] !== doc) path.push(doc);
		path.push(doc.defaultView);
	} else if (startTarget instanceof MockDocument) {
		path.push(doc, doc.defaultView);
	} else {
		path.push(startTarget);
	}

	let prevented = Boolean(rawEvent.defaultPrevented);
	let stopped = Boolean(rawEvent.cancelBubble);
	let immediateStopped = false;
	const event: Record<string, any> = {
		...rawEvent,
		bubbles: true,
		target: rawEvent.target ?? startTarget,
		composedPath: () => path,
		get defaultPrevented() {
			return prevented;
		},
		preventDefault() {
			prevented = true;
		},
		get cancelBubble() {
			return stopped;
		},
		stopPropagation() {
			stopped = true;
		},
		stopImmediatePropagation() {
			stopped = true;
			immediateStopped = true;
		}
	};

	for (let i = path.length - 1; i >= 0 && !stopped; i--) {
		Object.defineProperty(event, 'currentTarget', { configurable: true, value: path[i] });
		path[i].invokeListeners(event.type, event, true, () => immediateStopped);
	}
	for (let i = 0; i < path.length && !stopped; i++) {
		Object.defineProperty(event, 'currentTarget', { configurable: true, value: path[i] });
		path[i].invokeListeners(event.type, event, false, () => immediateStopped);
	}
	return !prevented;
}

class MockWindow extends MockEventTarget {
	document!: MockDocument;
	navigator = { userAgent: 'NodeMockDOM' };
	computedStyleCalls = 0;
	private nextRafId = 1;
	private rafCallbacks = new Map<number, () => void>();

	getComputedStyle(el: MockElement) {
		this.computedStyleCalls += 1;
		return el.style;
	}

	resetComputedStyleCalls() {
		this.computedStyleCalls = 0;
	}

	requestAnimationFrame = (cb: () => void): number => {
		const id = this.nextRafId++;
		this.rafCallbacks.set(id, cb);
		return id;
	};

	cancelAnimationFrame = (id: number) => {
		this.rafCallbacks.delete(id);
	};

	flushAnimationFrames() {
		const pending = [...this.rafCallbacks.values()];
		this.rafCallbacks.clear();
		for (const cb of pending) cb();
	}

	reset() {
		this.listeners.clear();
		this.rafCallbacks.clear();
		this.computedStyleCalls = 0;
	}
}

class MockDocument extends MockNode {
	body: MockElement;
	documentElement: MockElement;
	activeElement: MockElement | null = null;
	defaultView: MockWindow;

	constructor(win: MockWindow) {
		super(null as unknown as MockDocument, 9);
		this.ownerDocument = this;
		this.defaultView = win;
		win.document = this;
		this.documentElement = new MockElement(this, 'html');
		this.body = new MockElement(this, 'body');
		this.documentElement.appendChild(this.body);
		this.appendChild(this.documentElement);
		this.activeElement = this.body;
	}

	createElement(tag: string) {
		return new MockElement(this, tag);
	}

	createTextNode(text = '') {
		return new MockText(this, text);
	}

	createComment(text = '') {
		return new MockComment(this, text);
	}

	createDocumentFragment() {
		return new MockDocumentFragment(this);
	}

	importNode<T extends MockNode>(node: T, deep = false): T {
		return node.cloneNode(deep) as T;
	}

	querySelector(selector: string): MockElement | null {
		return this.documentElement.querySelector(selector);
	}

	querySelectorAll(selector: string): MockElement[] {
		return this.documentElement.querySelectorAll(selector);
	}

	el(tag: string, attrs: Record<string, string> = {}) {
		return new MockElement(this, tag, attrs);
	}

	reset() {
		activeObservers.clear();
		this.listeners.clear();
		this.defaultView.reset();
		this.body.childNodes = [];
		this.body.listeners.clear();
		this.body.style.overflow = '';
		this.body.inert = false;
		this.body.hidden = false;
		this.activeElement = this.body;
	}
}

const mockWin = new MockWindow();
const mockDoc = new MockDocument(mockWin);

function installGlobalDOM() {
	(globalThis as any).Node = MockNode;
	(globalThis as any).Element = MockElement;
	(globalThis as any).HTMLElement = MockElement;
	(globalThis as any).HTMLMediaElement = MockHTMLMediaElement;
	(globalThis as any).Text = MockText;
	(globalThis as any).Comment = MockComment;
	(globalThis as any).DocumentFragment = MockDocumentFragment;
	(globalThis as any).MutationObserver = MockMutationObserver;
	(globalThis as any).customElements = { get: () => undefined };
	(globalThis as any).window = mockWin;
	(globalThis as any).document = mockDoc;
	(globalThis as any).requestAnimationFrame = mockWin.requestAnimationFrame;
	(globalThis as any).cancelAnimationFrame = mockWin.cancelAnimationFrame;
	Object.defineProperty(globalThis, 'navigator', {
		configurable: true,
		value: mockWin.navigator
	});
}

installGlobalDOM();
initSvelteDomOperations();

function compileClientSource(
	filename: string,
	source: string,
	extraMods: Record<string, unknown> = {}
) {
	const cjs = compileSvelteClient(source, filename);
	return loadSvelteClientComponent<any>(cjs, {
		dom: true,
		label: filename,
		allowlist: {
			'@lucide/svelte': iconProxy,
			'#lib/action-labels.ts': actionLabelsMod,
			'#lib/aria-labels.ts': ariaLabelsMod,
			'#lib/focus.ts': focusMod,
			'#lib/form-validation.ts': formValidationMod,
			'#lib/identity-headers.ts': identityHeadersMod,
			'#lib/motion.ts': {
				backdropMotion: () => ({ duration: 0 }),
				dialogMotion: () => ({ duration: 0 }),
				fadeMotion: () => ({ duration: 0 }),
				revealMotion: () => ({ duration: 0 })
			},
			...extraMods
		},
		globals: {
			Date,
			Intl,
			Map,
			Set,
			JSON,
			Array,
			Object,
			String,
			Number,
			Boolean,
			Math,
			window: mockWin,
			document: mockDoc,
			MutationObserver: MockMutationObserver,
			requestAnimationFrame: mockWin.requestAnimationFrame,
			cancelAnimationFrame: mockWin.cancelAnimationFrame,
			queueMicrotask,
			setTimeout,
			fetch: (...args: unknown[]) => (mockWin as any).fetch(...args),
			clearTimeout
		}
	});
}

function compileClientComponent(filePath: string, extraMods: Record<string, unknown> = {}) {
	return compileClientSource(filePath, readFileSync(filePath, 'utf8'), extraMods);
}

const FormField = compileClientComponent('src/lib/components/FormField.svelte');
const DialogCloseButton = compileClientComponent('src/lib/components/DialogCloseButton.svelte');
const ModalDialog = compileClientComponent('src/lib/components/ModalDialog.svelte', {
	'#lib/components/DialogCloseButton.svelte': componentModule(DialogCloseButton)
});
const AccountDialogs = compileClientComponent('src/lib/components/AccountDialogs.svelte', {
	'./FormField.svelte': componentModule(FormField)
});
const HouseholdDialogs = compileClientComponent('src/lib/components/HouseholdDialogs.svelte', {
	'./FormField.svelte': componentModule(FormField)
});
const MobileDrawer = compileClientComponent('src/lib/components/MobileDrawer.svelte');
const ToggleButton = compileClientComponent('src/lib/components/ToggleButton.svelte');
const RecipeDetail = compileClientComponent('src/lib/components/RecipeDetail.svelte', {
	'#lib/components/ModalDialog.svelte': componentModule(ModalDialog),
	'#lib/components/StatusRegion.svelte': noopComponentModule,
	'#lib/components/ToggleButton.svelte': componentModule(ToggleButton),
	'#lib/discovery.ts': discoveryMod,
	'#lib/form-validation.ts': formValidationMod,
	'#lib/identity-headers.ts': identityHeadersMod,
	'#lib/recipe-cover.ts': coverMod,
	'#lib/recipe-draft.ts': recipeDraftMod,
	'#lib/recipe-detail.ts': recipeDetailMod
});

async function flushMicrotasks(turns = 4) {
	for (let i = 0; i < turns; i++) {
		await Promise.resolve();
	}
}

function withMockDOM(run: (doc: MockDocument, win: MockWindow) => Promise<void> | void) {
	return async () => {
		installGlobalDOM();
		mockDoc.reset();
		try {
			await run(mockDoc, mockWin);
		} finally {
			mockDoc.reset();
		}
	};
}

function tabEvent(shiftKey = false) {
	let prevented = false;
	return {
		type: 'keydown',
		key: 'Tab',
		shiftKey,
		bubbles: false,
		get defaultPrevented() {
			return prevented;
		},
		preventDefault() {
			prevented = true;
		}
	};
}

test(
	'focusableControls includes visible summary disclosures, skips closed details children, and excludes tabindex="-1"',
	withMockDOM(async (doc) => {
		const dialog = doc.el('div', { 'aria-modal': 'true' });
		const closeBtn = doc.el('button');
		const inactiveTabBtn = doc.el('button', { tabindex: '-1', role: 'tab' });
		const inactiveRadioBtn = doc.el('button', { tabindex: '-1', role: 'radio' });
		const closedDetails = doc.el('details');
		const closedSummary = doc.el('summary');
		const extraClosedSummary = doc.el('summary');
		const hiddenSelect = doc.el('select');
		const hiddenInput = doc.el('input');
		closedDetails.append(closedSummary, extraClosedSummary, hiddenSelect, hiddenInput);

		const openDetails = doc.el('details', { open: '' });
		const openSummary = doc.el('summary');
		const extraOpenSummary = doc.el('summary');
		const visibleInput = doc.el('input');
		openDetails.append(openSummary, extraOpenSummary, visibleInput);

		const bareSummary = doc.el('summary');
		const scrollRegion = doc.el('div', { tabindex: '0', role: 'region' });
		const programmaticTarget = doc.el('div', { tabindex: '-1' });
		const saveBtn = doc.el('button');
		dialog.append(
			closeBtn,
			inactiveTabBtn,
			inactiveRadioBtn,
			closedDetails,
			openDetails,
			bareSummary,
			scrollRegion,
			programmaticTarget,
			saveBtn
		);
		doc.body.append(dialog);

		assert.deepEqual(focusableControls(dialog as unknown as HTMLElement), [
			closeBtn,
			closedSummary,
			openSummary,
			visibleInput,
			scrollRegion,
			saveBtn
		]);

		const trigger = doc.el('button');
		doc.body.append(trigger);
		trigger.focus();

		const trap = focusTrap(dialog as unknown as HTMLElement);
		await flushMicrotasks();
		assert.equal(doc.activeElement, closeBtn);
		assert.deepEqual(closeBtn.lastFocusOptions, { preventScroll: true });

		saveBtn.hidden = true;
		scrollRegion.hidden = true;
		openDetails.hidden = true;
		const backWrap = tabEvent(true);
		dialog.dispatchEvent(backWrap);
		assert.equal(backWrap.defaultPrevented, true);
		assert.equal(doc.activeElement, closedSummary);

		const forwardWrap = tabEvent(false);
		dialog.dispatchEvent(forwardWrap);
		assert.equal(forwardWrap.defaultPrevented, true);
		assert.equal(doc.activeElement, closeBtn);

		trap.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, trigger);
		assert.deepEqual(trigger.lastFocusOptions, { preventScroll: true });
	})
);

test(
	'focusTrap scrolls the marked initial control into view and restores focus to the opener',
	withMockDOM(async (doc) => {
		const trigger = doc.el('button');
		const dialog = doc.el('div');
		const close = doc.el('button');
		const unratedStar = doc.el('button');
		const selectedStar = doc.el('button');
		unratedStar.setAttribute('data-dialog-initial-focus', '');
		unratedStar.setAttribute('tabindex', '-1');
		selectedStar.setAttribute('data-dialog-initial-focus', '');
		dialog.append(close, unratedStar, selectedStar);
		doc.body.append(trigger, dialog);
		trigger.focus();

		const trap = focusTrap(dialog as unknown as HTMLElement);
		await flushMicrotasks();
		assert.equal(doc.activeElement, selectedStar);
		assert.deepEqual(selectedStar.lastFocusOptions, { preventScroll: false });

		trap.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, trigger);
	})
);

test(
	'focusTrap deactivates on outrostart, unlocks scroll immediately, and never steals focus during 300ms outro',
	withMockDOM(async (doc) => {
		const trigger = doc.el('button');
		const pageInput = doc.el('input');
		const dialog = doc.el('div', { 'aria-modal': 'true' });
		const closeBtn = doc.el('button');
		dialog.append(closeBtn);
		doc.body.append(trigger, pageInput, dialog);

		trigger.focus();
		const trap = focusTrap(dialog as unknown as HTMLElement);
		await flushMicrotasks();
		assert.equal(doc.body.style.overflow, 'hidden');
		assert.equal(doc.activeElement, closeBtn);

		// Child transition outrostart must NOT deactivate parent dialog trap
		const child = doc.el('span');
		dialog.append(child);
		dialog.dispatchEvent({ type: 'outrostart', target: child });
		assert.equal(doc.body.style.overflow, 'hidden');
		assert.equal(dialog.getAttribute('aria-modal'), 'true');

		// Dialog outrostart deactivates immediately before destroy()
		dialog.dispatchEvent({ type: 'outrostart', target: dialog });
		assert.equal(doc.body.style.overflow, '');
		assert.equal(dialog.getAttribute('aria-modal'), null);
		await flushMicrotasks();
		assert.equal(doc.activeElement, trigger);

		// User focuses a page input during the 300ms exit transition
		pageInput.focus();
		assert.equal(doc.activeElement, pageInput);

		// Unmount after 300ms must retain focus on pageInput
		trap.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, pageInput);
		assert.equal(doc.body.style.overflow, '');
	})
);

test(
	'switching modals and opening a dialog from a mobile drawer keep one active modal and skip intermediate focus return',
	withMockDOM(async (doc) => {
		const menuBtn = doc.el('button');
		const drawer = doc.el('aside');
		const drawerClose = doc.el('button');
		const settingsTrigger = doc.el('button');
		drawer.append(drawerClose, settingsTrigger);
		doc.body.append(menuBtn, drawer);

		const drawerTrap = focusTrap(drawer as unknown as HTMLElement, {
			enabled: false,
			returnFocus: () => menuBtn as unknown as HTMLElement
		});
		assert.equal(doc.body.style.overflow, '');

		menuBtn.focus();
		drawerTrap.update({
			enabled: true,
			returnFocus: () => menuBtn as unknown as HTMLElement
		});
		await flushMicrotasks();
		assert.equal(doc.activeElement, drawerClose);
		assert.equal(doc.body.style.overflow, 'hidden');

		drawerTrap.update({
			enabled: false,
			returnFocus: () => menuBtn as unknown as HTMLElement
		});
		await flushMicrotasks();
		assert.equal(doc.activeElement, menuBtn);
		assert.equal(doc.body.style.overflow, '');

		// Reopen drawer, then click Settings (closes drawer + opens modal synchronously)
		drawerTrap.update({
			enabled: true,
			returnFocus: () => menuBtn as unknown as HTMLElement
		});
		await flushMicrotasks();
		settingsTrigger.focus();

		const modal1 = doc.el('div', { 'aria-modal': 'true' });
		const modal1Close = doc.el('button');
		modal1.append(modal1Close);
		doc.body.append(modal1);

		menuBtn.inert = true;
		drawerTrap.update({
			enabled: false,
			returnFocus: () => menuBtn as unknown as HTMLElement
		});
		const trap1 = focusTrap(modal1 as unknown as HTMLElement, { key: 'settings' });
		await flushMicrotasks();

		assert.equal(doc.activeElement, modal1Close);
		assert.equal(doc.body.style.overflow, 'hidden');

		modal1.inert = true;
		const modal2 = doc.el('div', { 'aria-modal': 'true' });
		const modal2Close = doc.el('button');
		modal2.append(modal2Close);
		doc.body.append(modal2);
		const trap2 = focusTrap(modal2 as unknown as HTMLElement, { key: 'delete' });
		await flushMicrotasks();

		const activeModals = [modal1, modal2].filter((el) => el.getAttribute('aria-modal') === 'true');
		assert.equal(activeModals.length, 1);
		assert.equal(activeModals[0], modal2);
		assert.equal(doc.activeElement, modal2Close);

		trap1.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, modal2Close);
		assert.equal(doc.body.style.overflow, 'hidden');

		menuBtn.inert = false;
		modal2.dispatchEvent({ type: 'outrostart', target: modal2 });
		await flushMicrotasks();
		assert.equal(doc.activeElement, menuBtn);
		assert.equal(doc.body.style.overflow, '');

		trap2.destroy();
		drawerTrap.destroy();
	})
);

test(
	'ModalDialog handles Escape with stopPropagation, honors child defaultPrevented, switches viewKey cleanly, and strips aria-modal on outrostart/inert',
	withMockDOM(async (doc, win) => {
		const trigger = doc.el('button', { class: 'settings-trigger' });
		const mountRoot = doc.el('div');
		doc.body.append(trigger, mountRoot);
		trigger.focus();

		let closeCalls = 0;
		let windowEscapeCalls = 0;
		let currentViewKey = 'settings';
		let comboboxExpanded = true;

		win.addEventListener('keydown', (event) => {
			if (event.key === 'Escape' && !event.defaultPrevented) {
				windowEscapeCalls += 1;
			}
		});

		const props = svelteInternalClient.proxy({
			onclose: () => {
				closeCalls += 1;
			},
			label: 'Settings',
			closeLabel: 'Close settings',
			viewKey: currentViewKey,
			children: createRawSnippet(() => ({
				render: () =>
					`<div class="dialog-inner"><!----><!-- bang comment --!><input class="combobox-input" /><button type="button" class="save-btn">Save</button></div>`,
				setup(node: Element) {
					const input = (node as unknown as MockElement).querySelector('.combobox-input');
					input?.addEventListener('keydown', (event) => {
						if (event.key === 'Escape' && comboboxExpanded) {
							comboboxExpanded = false;
							event.preventDefault();
							event.stopPropagation();
						}
					});
				}
			}))
		});

		const instance = mount(ModalDialog, {
			target: mountRoot as unknown as Element,
			props
		});
		flushSync();
		await flushMicrotasks();

		const dialog = mountRoot.querySelector('[role="dialog"]')!;
		assert.ok(dialog);
		assert.equal(dialog.getAttribute('aria-modal'), 'true');
		assert.equal(dialog.getAttribute('aria-label'), 'Settings');
		assert.equal(doc.querySelectorAll('[aria-modal="true"]').length, 1);

		const closeBtn = dialog.querySelector('.dialog-close')!;
		assert.equal(doc.activeElement, closeBtn);

		// 1st Escape inside expanded child combobox prevents default -> ModalDialog stays open
		const combobox = dialog.querySelector('.combobox-input')!;
		combobox.focus();
		combobox.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
		assert.equal(comboboxExpanded, false);
		assert.equal(closeCalls, 0);
		assert.equal(windowEscapeCalls, 0);

		// 2nd Escape on collapsed combobox closes ModalDialog AND stops propagation before window
		const secondEsc = { type: 'keydown', key: 'Escape', bubbles: true };
		const notPrevented = combobox.dispatchEvent(secondEsc);
		assert.equal(notPrevented, false);
		assert.equal(closeCalls, 1);
		assert.equal(windowEscapeCalls, 0);

		// Clicking header close button invokes onclose
		closeBtn.dispatchEvent({ type: 'click', bubbles: true });
		assert.equal(closeCalls, 2);

		// Switching viewKey resets scrollTop, keeps strictly 1 [aria-modal="true"], and re-focuses
		dialog.scrollTop = 180;
		props.viewKey = 'delete';
		props.label = 'Delete account';
		flushSync();
		await flushMicrotasks();
		assert.equal(dialog.scrollTop, 0);
		assert.equal(dialog.getAttribute('aria-label'), 'Delete account');
		assert.equal(doc.querySelectorAll('[aria-modal="true"]').length, 1);
		assert.equal(doc.activeElement, closeBtn);

		// Setting dialog inert (Svelte 5 pause_effect) or outrostart strips aria-modal immediately
		dialog.inert = true;
		await flushMicrotasks();
		assert.equal(dialog.getAttribute('aria-modal'), null);
		assert.equal(doc.body.style.overflow, '');
		assert.equal(doc.activeElement, trigger);
		assert.deepEqual(trigger.lastFocusOptions, { preventScroll: true });

		await unmount(instance);
	})
);

test(
	'MobileDrawer restores focus to .mobile-menu when <main inert> is still set at restore time across Escape, X, backdrop, and Dismiss',
	withMockDOM(async (doc, win) => {
		const shell = doc.el('div', { class: 'app-shell' });
		const drawerRoot = doc.el('div');
		const main = doc.el('main', { id: 'kitchen-content', tabindex: '-1' });
		const menuBtn = doc.el('button', {
			class: 'icon-button mobile-menu',
			'aria-label': 'Toggle navigation'
		});
		main.append(menuBtn);
		shell.append(drawerRoot, main);
		doc.body.append(shell);

		let closeReason = '';
		const drawerProps = svelteInternalClient.proxy({
			open: false,
			modal: false,
			hidden: false,
			trigger: menuBtn as unknown as HTMLElement,
			onclose: () => {
				drawerProps.open = false;
				drawerProps.modal = false;
				drawerProps.hidden = true;
				flushSync();
				if (closeReason === 'backdrop' || closeReason === 'dismiss') {
					setTimeout(() => {
						main.inert = false;
					}, 0);
				} else {
					queueMicrotask(() => {
						queueMicrotask(() => {
							main.inert = false;
						});
					});
				}
			},
			children: createRawSnippet(() => ({
				render: () => `<nav><button type="button" class="nav-item">Discover</button></nav>`
			}))
		});

		win.addEventListener('keydown', (event) => {
			if (event.key === 'Escape' && !event.defaultPrevented && drawerProps.open) {
				event.preventDefault();
				drawerProps.onclose();
			}
		});

		const instance = mount(MobileDrawer, {
			target: drawerRoot as unknown as Element,
			props: drawerProps
		});
		flushSync();

		const sidebar = drawerRoot.querySelector('#kitchen-sidebar')!;
		assert.ok(sidebar);
		assert.equal(sidebar.getAttribute('role'), null);
		assert.equal(sidebar.getAttribute('aria-modal'), null);
		assert.equal(sidebar.inert, false);

		drawerProps.hidden = true;
		flushSync();
		assert.equal(sidebar.inert, true);
		assert.equal(sidebar.getAttribute('aria-modal'), null);

		const openMobileDrawer = async () => {
			menuBtn.focus();
			assert.equal(doc.activeElement, menuBtn);
			drawerProps.open = true;
			drawerProps.modal = true;
			drawerProps.hidden = false;
			main.inert = true;
			flushSync();
			await flushMicrotasks();

			assert.equal(sidebar.getAttribute('role'), 'dialog');
			assert.equal(sidebar.getAttribute('aria-modal'), 'true');
			assert.equal(sidebar.inert, false);
			assert.equal(main.inert, true);
			assert.equal(doc.body.style.overflow, 'hidden');
			assert.equal(sidebar.contains(doc.activeElement), true);
		};

		// 1. Close via Escape inside #kitchen-sidebar while <main inert> is still true at initial restore microtask
		closeReason = 'escape';
		await openMobileDrawer();
		const navItem = sidebar.querySelector('.nav-item')!;
		navItem.focus();
		navItem.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
		await Promise.resolve();
		assert.equal(main.inert, true);
		assert.equal(sidebar.getAttribute('aria-modal'), null);
		await flushMicrotasks(8);
		assert.equal(main.inert, false);
		assert.equal(doc.activeElement, menuBtn);
		assert.deepEqual(menuBtn.lastFocusOptions, { preventScroll: true });
		assert.equal(doc.body.style.overflow, '');

		// 1b. Close via window-level Escape when focus fell to document.body
		closeReason = 'window-escape';
		await openMobileDrawer();
		doc.activeElement = doc.body;
		win.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: false });
		await flushMicrotasks(8);
		assert.equal(main.inert, false);
		assert.equal(doc.activeElement, menuBtn);

		// 2. Close via X (.sidebar-close) button while <main inert> is still true at initial restore microtask
		closeReason = 'x';
		await openMobileDrawer();
		const closeBtn = sidebar.querySelector('.sidebar-close')!;
		closeBtn.focus();
		closeBtn.dispatchEvent({ type: 'click', bubbles: true });
		await Promise.resolve();
		assert.equal(main.inert, true);
		await flushMicrotasks(8);
		assert.equal(main.inert, false);
		assert.equal(doc.activeElement, menuBtn);

		// 3. Close via pointer click on .nav-backdrop while <main inert> clears asynchronously via MutationObserver
		closeReason = 'backdrop';
		await openMobileDrawer();
		const backdrop = drawerRoot.querySelector('.nav-backdrop')!;
		assert.ok(backdrop);
		const pointerDownAllowed = backdrop.dispatchEvent({ type: 'pointerdown', bubbles: true });
		assert.equal(pointerDownAllowed, false);
		backdrop.dispatchEvent({ type: 'click', bubbles: true });
		await flushMicrotasks(8);
		assert.equal(main.inert, true);
		await new Promise((resolve) => setTimeout(resolve, 10));
		await flushMicrotasks(4);
		assert.equal(main.inert, false);
		assert.equal(doc.activeElement, menuBtn);

		// 4. Close via assistive-technology activation of [aria-label="Dismiss navigation"] ("Dismiss")
		closeReason = 'dismiss';
		await openMobileDrawer();
		const dismissBtn = drawerRoot.querySelector('[aria-label="Dismiss navigation"]')!;
		assert.ok(dismissBtn);
		dismissBtn.focus();
		assert.equal(doc.activeElement, dismissBtn);
		dismissBtn.dispatchEvent({ type: 'click', bubbles: true });
		await flushMicrotasks(8);
		assert.equal(main.inert, true);
		await new Promise((resolve) => setTimeout(resolve, 10));
		await flushMicrotasks(4);
		assert.equal(main.inert, false);
		assert.equal(doc.activeElement, menuBtn);

		await unmount(instance);
	})
);

test(
	'focusTrap falls back to #kitchen-content when trigger unmounts or stays inside a separate inert subtree',
	withMockDOM(async (doc) => {
		const shell = doc.el('div', { class: 'app-shell' });
		const closedSidebar = doc.el('aside', { id: 'kitchen-sidebar' });
		const sidebarTrigger = doc.el('button', { class: 'sidebar-settings' });
		closedSidebar.append(sidebarTrigger);

		const main = doc.el('main', { id: 'kitchen-content', tabindex: '-1' });
		const cardTrigger = doc.el('button', { class: 'recipe-card-open' });
		main.append(cardTrigger);
		shell.append(closedSidebar, main);
		doc.body.append(shell);

		// 1. Trigger unmounts while RecipeDetail/ModalDialog is open (e.g. Hide or Delete) and .app-shell clears inert asynchronously
		cardTrigger.focus();
		assert.equal(doc.activeElement, cardTrigger);

		const detailDialog = doc.el('div', { role: 'dialog', 'aria-modal': 'true' });
		const hideBtn = doc.el('button', { class: 'hide-recipe' });
		detailDialog.append(hideBtn);
		doc.body.append(detailDialog);

		shell.inert = true;
		const detailTrap = focusTrap(detailDialog as unknown as HTMLElement);
		await flushMicrotasks();
		assert.equal(doc.activeElement, hideBtn);

		cardTrigger.remove();
		assert.equal(cardTrigger.isConnected, false);
		detailDialog.dispatchEvent({ type: 'outrostart', target: detailDialog });
		queueMicrotask(() => {
			queueMicrotask(() => {
				shell.inert = false;
			});
		});

		await Promise.resolve();
		assert.equal(detailDialog.contains(doc.activeElement), false);

		await flushMicrotasks(8);
		assert.equal(shell.inert, false);
		assert.equal(doc.activeElement, main);
		assert.deepEqual(main.lastFocusOptions, { preventScroll: true });
		detailTrap.destroy();

		// 2. Trigger disconnects mid-restore (after initial microtask saw it connected inside inert .app-shell)
		const transientTrigger = doc.el('button', { class: 'shopping-handoff' });
		main.append(transientTrigger);
		transientTrigger.focus();

		const detailDialog2 = doc.el('div', { role: 'dialog', 'aria-modal': 'true' });
		const shopBtn = doc.el('button');
		detailDialog2.append(shopBtn);
		doc.body.append(detailDialog2);

		shell.inert = true;
		const detailTrap2 = focusTrap(detailDialog2 as unknown as HTMLElement);
		await flushMicrotasks();
		assert.equal(doc.activeElement, shopBtn);

		detailDialog2.dispatchEvent({ type: 'outrostart', target: detailDialog2 });
		setTimeout(() => {
			transientTrigger.remove();
			shell.inert = false;
		}, 0);

		await flushMicrotasks(8);
		assert.equal(shell.inert, true);
		await new Promise((resolve) => setTimeout(resolve, 10));
		await flushMicrotasks(4);
		assert.equal(shell.inert, false);
		assert.equal(doc.activeElement, main);
		detailTrap2.destroy();

		// 3. Trigger remains inside a permanently inert ancestor (closed mobile sidebar) while #kitchen-content is interactive
		closedSidebar.inert = false;
		sidebarTrigger.focus();
		assert.equal(doc.activeElement, sidebarTrigger);

		const settingsModal = doc.el('div', { role: 'dialog', 'aria-modal': 'true' });
		const doneBtn = doc.el('button');
		settingsModal.append(doneBtn);
		doc.body.append(settingsModal);

		closedSidebar.inert = true;
		shell.inert = true;
		const settingsTrap = focusTrap(settingsModal as unknown as HTMLElement);
		await flushMicrotasks();
		assert.equal(doc.activeElement, doneBtn);

		shell.inert = false;
		settingsModal.dispatchEvent({ type: 'outrostart', target: settingsModal });
		await flushMicrotasks(12);
		assert.equal(closedSidebar.inert, true);
		assert.equal(doc.activeElement, main);
		settingsTrap.destroy();
	})
);

test(
	'RecipeDetail combines ModalDialog focus trap with ToggleButton step state and restores focus to #kitchen-content when Hide unmounts trigger',
	withMockDOM(async (doc) => {
		const shell = doc.el('div', { class: 'app-shell' });
		const main = doc.el('main', { id: 'kitchen-content', tabindex: '-1' });
		const cardTrigger = doc.el('button', { class: 'recipe-card-button' });
		main.append(cardTrigger);
		const detailRoot = doc.el('div');
		shell.append(main);
		doc.body.append(shell, detailRoot);

		cardTrigger.focus();
		assert.equal(doc.activeElement, cardTrigger);

		const sampleRecipe: Recipe = {
			id: 'focaccia-detail',
			title: 'Rosemary Focaccia',
			description: 'Crisp olive oil bread.',
			image: '/covers/focaccia.jpg',
			time: 45,
			servings: 4,
			difficulty: 'Easy',
			cuisine: 'Italian',
			tags: ['Bread'],
			ingredients: [{ name: 'Bread flour', quantity: 500, unit: 'g' }],
			steps: ['Mix dough.', 'Bake until golden.'],
			nutrition: {
				calories: 310,
				fat: 9,
				saturatedFat: 1,
				sodium: 410,
				carbs: 49,
				fiber: 2,
				sugar: 1,
				protein: 8
			}
		};

		let hiddenToggled = false;
		const filteredCuisines: string[] = [];
		const filteredTags: string[] = [];
		const detailProps = svelteInternalClient.proxy({
			recipe: sampleRecipe,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {
				hiddenToggled = true;
				cardTrigger.remove();
			},
			filterByCuisine: (cuisine: string) => {
				filteredCuisines.push(cuisine);
				detailProps.activeCuisine = cuisine;
			},
			filterByTag: (tag: string) => {
				filteredTags.push(tag);
				detailProps.activeTags = [tag];
			},
			activeCuisine: '',
			activeTags: [] as string[],
			busy: false,
			completedSteps: [] as number[]
		});

		shell.inert = true;
		const instance = mount(RecipeDetail, {
			target: detailRoot as unknown as Element,
			props: detailProps
		});
		flushSync();
		await flushMicrotasks();

		const dialog = detailRoot.querySelector('[role="dialog"]')!;
		assert.ok(dialog);
		assert.equal(dialog.getAttribute('aria-modal'), 'true');
		assert.equal(dialog.getAttribute('aria-label'), 'Rosemary Focaccia');
		assert.equal(doc.activeElement, dialog.querySelector('.close-detail'));

		const cuisineButton = dialog.querySelector('.cuisine-badge')!;
		assert.ok(cuisineButton);
		assert.equal(cuisineButton.getAttribute('aria-pressed'), 'false');
		assert.equal(cuisineButton.classList.contains('active'), false);
		cuisineButton.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		assert.deepEqual(filteredCuisines, ['Italian']);
		assert.equal(cuisineButton.getAttribute('aria-pressed'), 'true');
		assert.equal(cuisineButton.classList.contains('active'), true);

		const recipeTagsList = dialog.querySelector('.recipe-tags')!;
		assert.ok(recipeTagsList);
		const tagButton = recipeTagsList.querySelector('button')!;
		assert.ok(tagButton);
		assert.equal(tagButton.getAttribute('aria-pressed'), 'false');
		assert.equal(tagButton.classList.contains('active'), false);
		tagButton.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		assert.deepEqual(filteredTags, ['Bread']);
		assert.equal(tagButton.getAttribute('aria-pressed'), 'true');
		assert.equal(tagButton.classList.contains('active'), true);

		const stepsList = dialog.querySelector('.steps-list')!;
		const stepButtons = stepsList.querySelectorAll('button');
		assert.equal(stepButtons.length, 2);
		assert.equal(stepButtons[0]!.getAttribute('aria-pressed'), 'false');
		assert.equal(stepButtons[0]!.querySelector('.visually-hidden')?.textContent, 'Step 01');

		stepButtons[0]!.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		assert.equal(stepButtons[0]!.getAttribute('aria-pressed'), 'true');
		assert.equal(stepButtons[0]!.classList.contains('done'), true);
		assert.equal(stepButtons[0]!.querySelector('.visually-hidden')?.textContent, 'Step 01');

		const manageButtons = dialog.querySelectorAll('.recipe-manage-button');
		const hideButton = manageButtons.find((btn) => btn.textContent.trim() === 'Hide')!;
		assert.ok(hideButton);
		hideButton.focus();
		hideButton.dispatchEvent({ type: 'click', bubbles: true });
		assert.equal(hiddenToggled, true);
		assert.equal(cardTrigger.isConnected, false);

		dialog.dispatchEvent({ type: 'outrostart', target: dialog });
		queueMicrotask(() => {
			shell.inert = false;
		});
		await flushMicrotasks(8);

		assert.equal(dialog.getAttribute('aria-modal'), null);
		assert.equal(shell.inert, false);
		assert.equal(doc.activeElement, main);
		assert.deepEqual(main.lastFocusOptions, { preventScroll: true });

		await unmount(instance);
	})
);

test(
	'stacked ModalDialog over stay-mounted inert parent restores child returnFocus and inherits parent returnFocus on delete',
	withMockDOM(async (doc) => {
		const shell = doc.el('div', { class: 'app-shell' });
		const main = doc.el('main', { id: 'kitchen-content', tabindex: '-1' });
		const cardTrigger = doc.el('button', { class: 'recipe-card-button' });
		main.append(cardTrigger);
		shell.append(main);
		const parentWrap = doc.el('div', { class: 'detail-layer' });
		const childRoot = doc.el('div', { class: 'child-layer' });
		doc.body.append(shell, parentWrap, childRoot);

		assert.equal(activeFocusedElement(), null);
		cardTrigger.focus();
		const capturedCardTrigger = activeFocusedElement();
		assert.equal(capturedCardTrigger, cardTrigger);

		shell.inert = true;
		cardTrigger.blur();
		assert.equal(activeFocusedElement(), null);

		const parentProps = svelteInternalClient.proxy({
			onclose: () => {},
			label: 'Roasted Cauliflower',
			closeLabel: 'Close recipe',
			returnFocus: capturedCardTrigger,
			children: createRawSnippet(() => ({
				render: () =>
					`<div class="parent-actions"><button type="button" class="edit-btn">Edit</button><button type="button" class="delete-btn">Delete</button></div>`
			}))
		});
		const parentInstance = mount(ModalDialog, {
			target: parentWrap as unknown as Element,
			props: parentProps
		});
		flushSync();
		await flushMicrotasks();

		const parentDialog = parentWrap.querySelector('[role="dialog"]')!;
		const editBtn = parentDialog.querySelector('.edit-btn')!;
		const deleteBtn = parentDialog.querySelector('.delete-btn')!;
		assert.equal(doc.body.style.overflow, 'hidden');
		assert.equal(doc.activeElement, parentDialog.querySelector('.dialog-close'));

		editBtn.focus();
		const capturedEditBtn = activeFocusedElement();
		assert.equal(capturedEditBtn, editBtn);
		parentWrap.inert = true;
		editBtn.blur();

		const childProps = svelteInternalClient.proxy({
			onclose: () => {},
			label: 'Edit recipe',
			closeLabel: 'Close editor',
			viewKey: 'editor',
			returnFocus: capturedEditBtn,
			children: createRawSnippet(() => ({
				render: () => `<button type="button" class="save-edit">Save changes</button>`
			}))
		});
		const childInstance = mount(ModalDialog, {
			target: childRoot as unknown as Element,
			props: childProps
		});
		flushSync();
		await flushMicrotasks();

		const childDialog = childRoot.querySelector('[role="dialog"]')!;
		const childClose = childDialog.querySelector('.dialog-close')!;
		const childSave = childDialog.querySelector('.save-edit')!;
		assert.equal(doc.activeElement, childClose);

		const parentTab = tabEvent(false);
		parentDialog.dispatchEvent(parentTab);
		assert.equal(parentTab.defaultPrevented, false);

		childSave.focus();
		const childWrap = tabEvent(false);
		childDialog.dispatchEvent(childWrap);
		assert.equal(childWrap.defaultPrevented, true);
		assert.equal(doc.activeElement, childClose);

		childDialog.dispatchEvent({ type: 'outrostart', target: childDialog });
		queueMicrotask(() => {
			parentWrap.inert = false;
		});
		await flushMicrotasks(8);
		assert.equal(parentWrap.inert, false);
		assert.equal(doc.activeElement, editBtn);
		assert.deepEqual(editBtn.lastFocusOptions, { preventScroll: true });
		assert.equal(doc.body.style.overflow, 'hidden');
		await unmount(childInstance);

		deleteBtn.focus();
		const capturedDeleteBtn = activeFocusedElement();
		parentWrap.inert = true;
		deleteBtn.blur();

		const confirmProps = svelteInternalClient.proxy({
			onclose: () => {},
			label: 'Delete recipe?',
			closeLabel: 'Close confirmation',
			returnFocus: capturedDeleteBtn,
			children: createRawSnippet(() => ({
				render: () => `<button type="button" class="confirm-delete">Delete recipe</button>`
			}))
		});
		const confirmInstance = mount(ModalDialog, {
			target: childRoot as unknown as Element,
			props: confirmProps
		});
		flushSync();
		await flushMicrotasks();

		cardTrigger.remove();
		await unmount(parentInstance);
		parentWrap.remove();
		const confirmDialog = childRoot.querySelector('[role="dialog"]')!;
		confirmDialog.dispatchEvent({ type: 'outrostart', target: confirmDialog });
		queueMicrotask(() => {
			shell.inert = false;
		});
		await flushMicrotasks(8);

		assert.equal(doc.body.style.overflow, '');
		assert.equal(doc.activeElement, main);
		assert.deepEqual(main.lastFocusOptions, { preventScroll: true });
		await unmount(confirmInstance);
	})
);

test(
	'ModalDialog onescape delegates Escape events with repeat state while keeping X button wired to onclose',
	withMockDOM(async (doc, win) => {
		const trigger = doc.el('button', { class: 'new-recipe-trigger' });
		const editorRoot = doc.el('div');
		doc.body.append(trigger, editorRoot);
		trigger.focus();

		let closeCalls = 0;
		let discardCalls = 0;
		let confirmingDiscard = false;
		let windowEscapeCalls = 0;
		win.addEventListener('keydown', (event) => {
			if (event.key === 'Escape' && !event.defaultPrevented) {
				windowEscapeCalls += 1;
			}
		});

		const instance = mount(ModalDialog, {
			target: editorRoot as unknown as Element,
			props: {
				label: 'New recipe',
				onclose: () => {
					closeCalls += 1;
					confirmingDiscard = true;
				},
				onescape: (event: KeyboardEvent) => {
					if (event.defaultPrevented) return;
					event.preventDefault();
					if (event.repeat) return;
					if (confirmingDiscard) {
						discardCalls += 1;
						return;
					}
					confirmingDiscard = true;
				},
				children: createRawSnippet(() => ({
					render: () =>
						`<div class="editor-inner"><input id="editor-title" /><button type="button" class="keep-editing">Keep editing</button></div>`
				}))
			}
		});
		flushSync();
		await flushMicrotasks();

		const dialog = editorRoot.querySelector('[role="dialog"]')!;
		const closeBtn = dialog.querySelector('.dialog-close')!;
		const titleInput = dialog.querySelector('#editor-title')!;
		const keepEditingBtn = dialog.querySelector('.keep-editing')!;

		// 1st Escape inside form stops propagation before window and triggers onescape without calling onclose
		titleInput.focus();
		const firstNotPrevented = titleInput.dispatchEvent({
			type: 'keydown',
			key: 'Escape',
			repeat: false,
			bubbles: true
		});
		assert.equal(firstNotPrevented, false);
		assert.equal(windowEscapeCalls, 0);
		assert.equal(closeCalls, 0);
		assert.equal(confirmingDiscard, true);
		assert.equal(discardCalls, 0);

		// Held-down Escape auto-repeat does NOT confirm discard
		keepEditingBtn.focus();
		keepEditingBtn.dispatchEvent({
			type: 'keydown',
			key: 'Escape',
			repeat: true,
			bubbles: true
		});
		assert.equal(discardCalls, 0);

		// Clicking header X close button invokes onclose rather than onescape
		closeBtn.dispatchEvent({ type: 'click', bubbles: true });
		assert.equal(closeCalls, 1);
		assert.equal(discardCalls, 0);

		// 2nd deliberate Escape (even from .dialog-close) confirms discard
		closeBtn.focus();
		const secondNotPrevented = closeBtn.dispatchEvent({
			type: 'keydown',
			key: 'Escape',
			repeat: false,
			bubbles: true
		});
		assert.equal(secondNotPrevented, false);
		assert.equal(windowEscapeCalls, 0);
		assert.equal(discardCalls, 1);

		await unmount(instance);
	})
);

test(
	'getFocusableControls matches details > summary:first-of-type and excludes bare, secondary, or closed-details controls',
	withMockDOM(async (doc) => {
		assert.ok(
			HANDOFF_FOCUSABLE_SELECTOR.includes('details > summary:first-of-type:not([tabindex="-1"])')
		);
		assert.equal(/(?:^|,)summary:not/.test(HANDOFF_FOCUSABLE_SELECTOR), false);

		const container = doc.el('div', { tabindex: '-1' });
		const closeBtn = doc.el('button');
		const bareSummary = doc.el('summary');

		const details = doc.el('details');
		const firstSummary = doc.el('summary');
		const secondSummary = doc.el('summary');
		const hiddenInput = doc.el('input');
		details.append(firstSummary, secondSummary, hiddenInput);

		const customTab = doc.el('div', { tabindex: '0' });
		const skippedOption = doc.el('button', { tabindex: '-1' });

		container.append(closeBtn, bareSummary, details, customTab, skippedOption);
		doc.body.append(container);

		assert.equal(isFocusable(bareSummary as unknown as Element), false);
		assert.equal(isFocusable(secondSummary as unknown as Element), false);
		assert.equal(isFocusable(firstSummary as unknown as Element), true);

		assert.deepEqual(getFocusableControls(container as unknown as ParentNode), [
			closeBtn,
			firstSummary,
			customTab
		]);

		details.setAttribute('open', '');
		assert.deepEqual(getFocusableControls(container as unknown as ParentNode), [
			closeBtn,
			firstSummary,
			hiddenInput,
			customTab
		]);
	})
);

test(
	'focusableControls, getFocusableControls, and isFocusable preserve edge-case parity across details boundaries, disabled, detached, .inert, and client rects',
	withMockDOM(async (doc) => {
		// 1. <details> boundary: focusableControls bounds closed-<details> walks at node;
		// getFocusableControls and isFocusable walk ancestors outside root.
		const outerDetails = doc.el('details');
		const outerSummary = doc.el('summary');
		const innerScope = doc.el('div');
		const innerBtn = doc.el('button');
		innerScope.append(innerBtn);
		outerDetails.append(outerSummary, innerScope);
		doc.body.append(outerDetails);

		assert.deepEqual(focusableControls(innerScope as unknown as HTMLElement), [innerBtn]);
		assert.deepEqual(getFocusableControls(innerScope as unknown as ParentNode), []);
		assert.equal(isFocusable(innerBtn as unknown as Element), false);
		assert.equal(isFocusable(outerSummary as unknown as Element), true);

		outerDetails.setAttribute('open', '');
		assert.deepEqual(focusableControls(innerScope as unknown as HTMLElement), [innerBtn]);
		assert.deepEqual(getFocusableControls(innerScope as unknown as ParentNode), [innerBtn]);
		assert.equal(isFocusable(innerBtn as unknown as Element), true);

		// Closed <details> without any <summary> hides all descendants in both helpers.
		const summarylessDetails = doc.el('details');
		const summarylessInput = doc.el('input');
		summarylessDetails.append(summarylessInput);
		doc.body.append(summarylessDetails);
		assert.deepEqual(focusableControls(summarylessDetails as unknown as HTMLElement), []);
		assert.deepEqual(getFocusableControls(summarylessDetails as unknown as ParentNode), []);
		assert.equal(isFocusable(summarylessInput as unknown as Element), false);

		// 2. disabled & negative tabindex controls: standard <button disabled> is excluded everywhere;
		// explicit [tabindex="0"][disabled] and [tabindex="-2"] are filtered by getFocusableControls/isFocusable.
		const disabledScope = doc.el('div');
		const plainDisabledBtn = doc.el('button', { disabled: '' });
		const tabbableDisabledBtn = doc.el('button', { disabled: '', tabindex: '0' });
		const negativeTabDiv = doc.el('div', { tabindex: '-2' });
		const enabledBtn = doc.el('button');
		disabledScope.append(plainDisabledBtn, tabbableDisabledBtn, negativeTabDiv, enabledBtn);
		doc.body.append(disabledScope);

		assert.equal(isFocusable(plainDisabledBtn as unknown as Element), false);
		assert.equal(isFocusable(tabbableDisabledBtn as unknown as Element), false);
		assert.equal(isFocusable(negativeTabDiv as unknown as Element), false);
		assert.deepEqual(focusableControls(disabledScope as unknown as HTMLElement), [
			tabbableDisabledBtn,
			negativeTabDiv,
			enabledBtn
		]);
		assert.deepEqual(getFocusableControls(disabledScope as unknown as ParentNode), [enabledBtn]);

		// 3. Detached subtrees (isConnected === false): focusableControls inspects detached nodes;
		// getFocusableControls and isFocusable require DOM connection.
		const detachedScope = doc.el('div');
		const detachedBtn = doc.el('button');
		detachedScope.append(detachedBtn);
		assert.equal(detachedBtn.isConnected, false);
		assert.deepEqual(focusableControls(detachedScope as unknown as HTMLElement), [detachedBtn]);
		assert.deepEqual(getFocusableControls(detachedScope as unknown as ParentNode), []);
		assert.equal(isFocusable(detachedBtn as unknown as Element), false);

		// 4. .inert property vs [inert] attribute: [inert] attribute/ancestor excludes in both;
		// property-only .inert without attribute is rejected by isFocusable/getFocusableControls.
		const inertScope = doc.el('div');
		const attrInertBtn = doc.el('button');
		attrInertBtn.inert = true;
		const propOnlyInertBtn = doc.el('button');
		Object.defineProperty(propOnlyInertBtn, 'inert', {
			value: true,
			configurable: true
		});
		inertScope.append(attrInertBtn, propOnlyInertBtn);
		doc.body.append(inertScope);

		assert.equal(attrInertBtn.hasAttribute('inert'), true);
		assert.equal(propOnlyInertBtn.hasAttribute('inert'), false);
		assert.equal(isFocusable(attrInertBtn as unknown as Element), false);
		assert.equal(isFocusable(propOnlyInertBtn as unknown as Element), false);
		assert.deepEqual(focusableControls(inertScope as unknown as HTMLElement), [propOnlyInertBtn]);
		assert.deepEqual(getFocusableControls(inertScope as unknown as ParentNode), []);

		// 5. Layout & client-rect cases: position:fixed with null offsetParent is visible everywhere;
		// null offsetParent with non-empty getClientRects() is accepted by isFocusable/getFocusableControls;
		// undefined offsetParent without client rects is accepted only by focusableControls.
		const layoutScope = doc.el('div');
		const fixedBtn = doc.el('button');
		fixedBtn.offsetParent = null;
		fixedBtn.style.position = 'fixed';

		const clientRectBtn = doc.el('button');
		clientRectBtn.offsetParent = null;
		clientRectBtn.getClientRects = () => [{}];

		const zeroRectBtn = doc.el('button');
		zeroRectBtn.offsetParent = null;

		const undefinedOffsetBtn = doc.el('button');
		(undefinedOffsetBtn as { offsetParent: unknown }).offsetParent = undefined;
		undefinedOffsetBtn.getClientRects = () => [];

		layoutScope.append(fixedBtn, clientRectBtn, zeroRectBtn, undefinedOffsetBtn);
		doc.body.append(layoutScope);

		assert.equal(isFocusable(fixedBtn as unknown as Element), true);
		assert.equal(isFocusable(clientRectBtn as unknown as Element), true);
		assert.equal(isFocusable(zeroRectBtn as unknown as Element), false);
		assert.equal(isFocusable(undefinedOffsetBtn as unknown as Element), false);
		assert.deepEqual(focusableControls(layoutScope as unknown as HTMLElement), [
			fixedBtn,
			undefinedOffsetBtn
		]);
		assert.deepEqual(getFocusableControls(layoutScope as unknown as ParentNode), [
			fixedBtn,
			clientRectBtn
		]);
	})
);

test(
	'busyAction toggles aria-disabled and blocks duplicate click, keydown, and form submit',
	withMockDOM(async (doc) => {
		const form = doc.el('form');
		const submitBtn = doc.el('button', { type: 'submit' });
		form.append(submitBtn);
		doc.body.append(form);

		let clicks = 0;
		let submits = 0;
		submitBtn.addEventListener('click', () => {
			clicks++;
		});
		form.addEventListener('submit', () => {
			submits++;
		});

		const guard = busyAction(submitBtn as unknown as HTMLElement, false);
		assert.equal(submitBtn.getAttribute('aria-disabled'), null);

		submitBtn.dispatch({ type: 'click', bubbles: true });
		form.dispatch({ type: 'submit', submitter: submitBtn, bubbles: true });
		assert.equal(clicks, 1);
		assert.equal(submits, 1);

		guard.update(true);
		assert.equal(submitBtn.getAttribute('aria-disabled'), 'true');

		const blockedClick = submitBtn.dispatch({ type: 'click', bubbles: true });
		const blockedEnter = submitBtn.dispatch({ type: 'keydown', key: 'Enter', bubbles: true });
		const allowedTab = submitBtn.dispatch({ type: 'keydown', key: 'Tab', bubbles: true });
		const blockedSubmit = form.dispatch({ type: 'submit', submitter: submitBtn, bubbles: true });

		assert.equal(blockedClick.defaultPrevented, true);
		assert.equal(blockedEnter.defaultPrevented, true);
		assert.equal(allowedTab.defaultPrevented, false);
		assert.equal(blockedSubmit.defaultPrevented, true);
		assert.equal(clicks, 1);
		assert.equal(submits, 1);

		guard.update(false);
		assert.equal(submitBtn.getAttribute('aria-disabled'), null);
		submitBtn.dispatch({ type: 'click', bubbles: true });
		assert.equal(clicks, 2);

		guard.destroy();
	})
);

test(
	'focusHandoff computes neighbors lazily at unmount with zero getComputedStyle calls on focusin/click across 85 sites',
	withMockDOM(async (doc, win) => {
		const main = doc.el('main', { id: 'kitchen-content', tabindex: '-1' });
		doc.body.append(main);

		const list = doc.el('div', { class: 'pantry-list' });
		main.append(list);
		const handoffs: Array<{ destroy: () => void }> = [];
		const removeButtons: MockElement[] = [];

		for (let i = 0; i < 85; i++) {
			const row = doc.el('div', { class: 'pantry-row' });
			const edit = doc.el('button', { class: 'pantry-edit-button' });
			const restock = doc.el('button', { class: 'restock-item' });
			const remove = doc.el('button', { class: 'pantry-remove-button' });
			row.append(edit, restock, remove);
			list.append(row);
			removeButtons.push(remove);
			handoffs.push(
				focusHandoff(remove as unknown as HTMLElement, {
					row: '.pantry-row',
					target: '.pantry-remove-button',
					fallback: '#kitchen-content'
				})
			);
		}

		const runFocusClickCycle = () => {
			for (const btn of removeButtons) {
				btn.focus();
				btn.dispatch({ type: 'click', bubbles: true });
			}
		};
		for (let warmup = 0; warmup < 3; warmup++) {
			runFocusClickCycle();
		}
		win.resetComputedStyleCalls();
		const cycleDurationsMs: number[] = [];
		for (let sample = 0; sample < 7; sample++) {
			const startMs = performance.now();
			runFocusClickCycle();
			cycleDurationsMs.push(performance.now() - startMs);
		}
		cycleDurationsMs.sort((a, b) => a - b);
		const p50Ms = cycleDurationsMs[Math.floor(cycleDurationsMs.length / 2)];

		assert.equal(win.computedStyleCalls, 0);
		assert.ok(
			p50Ms < 100,
			`Expected <100ms p50 for 85 focusin+click cycles, got ${p50Ms.toFixed(2)}ms`
		);
		await flushMicrotasks();

		win.resetComputedStyleCalls();
		const targetBtn = removeButtons[10];
		targetBtn.focus();
		targetBtn.dispatch({ type: 'click', bubbles: true });
		assert.equal(win.computedStyleCalls, 0);

		targetBtn.parentElement!.remove();
		handoffs[10].destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, removeButtons[11]);
		assert.ok(
			win.computedStyleCalls <= 6,
			`Expected lazy neighbor check (<= 6 style reads), got ${win.computedStyleCalls}`
		);

		const toolbar = doc.el('div', { class: 'toolbar' });
		const beforeBtn = doc.el('button', { class: 'before-btn' });
		const transientWrap = doc.el('span');
		const transientBtn = doc.el('button', { class: 'transient-btn' });
		transientWrap.append(transientBtn);
		const afterBtn = doc.el('button', { class: 'after-btn' });
		toolbar.append(beforeBtn, transientWrap, afterBtn);
		main.append(toolbar);

		const transientHandoff = focusHandoff(transientBtn as unknown as HTMLElement);
		transientBtn.focus();
		transientBtn.dispatch({ type: 'click', bubbles: true });
		transientWrap.remove();
		transientHandoff.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, afterBtn);

		const tailWrap = doc.el('span');
		const tailBtn = doc.el('button', { class: 'tail-btn' });
		tailWrap.append(tailBtn);
		toolbar.append(tailWrap);
		const tailHandoff = focusHandoff(tailBtn as unknown as HTMLElement);
		tailBtn.focus();
		tailWrap.remove();
		tailHandoff.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, afterBtn);

		const midBtn = doc.el('button', { class: 'mid-btn' });
		toolbar.insertBefore(midBtn, toolbar.children[1] ?? null);
		const midHandoff = focusHandoff(midBtn as unknown as HTMLElement);
		midBtn.focus();
		midBtn.dispatch({ type: 'click', bubbles: true });
		const replacementBtn = doc.el('button', { class: 'replacement-btn' });
		const midIdx = toolbar.children.indexOf(midBtn);
		midBtn.remove();
		midHandoff.destroy();
		toolbar.insertBefore(replacementBtn, toolbar.children[midIdx] ?? null);
		await flushMicrotasks();
		assert.equal(doc.activeElement, replacementBtn);

		for (const h of handoffs) h.destroy();
	})
);

test(
	'focusHandoff moves focus on paired Edit/Done toggle, inert row deletion, and async unmount',
	withMockDOM(async (doc) => {
		const main = doc.el('main', { id: 'kitchen-content', tabindex: '-1' });
		const list = doc.el('div');
		const addInput = doc.el('input', { class: 'add-shopping' });
		main.append(list, addInput);
		doc.body.append(main);

		// 1. Shopping Edit -> input.shopping-name
		const row1 = doc.el('div', { class: 'shopping-row' });
		const editBtn = doc.el('button', { class: 'edit-btn' });
		const remove1 = doc.el('button', { class: 'icon-button' });
		row1.append(editBtn, remove1);

		const row2 = doc.el('div', { class: 'shopping-row' });
		const remove2 = doc.el('button', { class: 'icon-button' });
		row2.append(remove2);
		list.append(row1, row2);

		const editHandoff = focusHandoff(editBtn as unknown as HTMLElement, {
			within: '.shopping-row',
			target: 'input.shopping-name'
		});
		editBtn.focus();
		editBtn.dispatch({ type: 'click', bubbles: true });
		editBtn.remove();
		editHandoff.destroy();
		const nameInput = doc.el('input', { class: 'shopping-name' });
		row1.insertBefore(nameInput, row1.firstChild);
		await flushMicrotasks();
		assert.equal(doc.activeElement, nameInput);

		// 2. Outgoing animation setting row1.inert = true focuses neighbor row2 remove button
		const remove1Handoff = focusHandoff(remove1 as unknown as HTMLElement, {
			row: '.shopping-row',
			target: ':scope > .icon-button',
			fallback: 'input.add-shopping'
		});
		remove1.focus();
		remove1.dispatch({ type: 'click', bubbles: true });
		row1.inert = true;
		doc.activeElement = doc.body;
		await flushMicrotasks();
		assert.equal(doc.activeElement, remove2);
		remove1Handoff.destroy();

		// 3. Deleting last row2 focuses fallback addInput
		row1.remove();
		const remove2Handoff = focusHandoff(remove2 as unknown as HTMLElement, {
			row: '.shopping-row',
			target: ':scope > .icon-button',
			fallback: 'input.add-shopping'
		});
		remove2.focus();
		remove2.dispatch({ type: 'click', bubbles: true });
		row2.remove();
		remove2Handoff.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, addInput);

		// 4. Async unmount without click (e.g., ButlerChat Stop reply finishing) focuses #butler-message
		const chatDialog = doc.el('div', { id: 'butler-panel', tabindex: '-1', role: 'dialog' });
		const messageBox = doc.el('textarea', { id: 'butler-message' });
		const stopBtn = doc.el('button');
		chatDialog.append(messageBox, stopBtn);
		doc.body.append(chatDialog);

		const stopHandoff = focusHandoff(stopBtn as unknown as HTMLElement, {
			target: '#butler-message'
		});
		stopBtn.focus();
		stopBtn.remove();
		stopHandoff.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, messageBox);

		// 5. Removing .active-filter-chip hands focus to neighbor chip, then falls back to .recipe-facet-picker input
		const recipeSection = doc.el('section', { class: 'recipe-section' });
		const facetPicker = doc.el('div', { class: 'recipe-facet-picker' });
		const facetInput = doc.el('input');
		facetPicker.append(facetInput);
		const activeFilters = doc.el('div', { class: 'active-recipe-filters' });
		const chip1 = doc.el('button', { class: 'active-filter-chip' });
		const chip2 = doc.el('button', { class: 'active-filter-chip' });
		const resetBtn = doc.el('button', { class: 'text-button clear-facet-filters' });
		activeFilters.append(chip1, chip2, resetBtn);
		recipeSection.append(facetPicker, activeFilters);
		doc.body.append(recipeSection);

		const chipOpts = {
			row: '.active-filter-chip',
			target: '.active-filter-chip',
			fallback: '.recipe-facet-picker input, .filter-tabs button.active, .search-box input'
		};
		const chip1Handoff = focusHandoff(chip1 as unknown as HTMLElement, chipOpts);
		chip1.focus();
		chip1.dispatch({ type: 'click', bubbles: true });
		chip1.remove();
		chip1Handoff.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, chip2);

		const chip2Handoff = focusHandoff(chip2 as unknown as HTMLElement, chipOpts);
		chip2.focus();
		chip2.dispatch({ type: 'click', bubbles: true });
		activeFilters.remove();
		chip2Handoff.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, facetInput);
	})
);

test(
	'compiled ButlerChat.svelte restores launcher focus across close/toggle and skips inert wrappers',
	withMockDOM(async (doc) => {
		const hookedButlerSource = injectScriptHook(
			readFileSync('src/lib/components/ButlerChat.svelte', 'utf8'),
			`
	(globalThis as any).__onButlerInit?.({
		get open() { return open; },
		set open(value: boolean) { open = value; },
		set launcher(el: HTMLButtonElement | undefined) { launcher = el; },
		set input(el: HTMLTextAreaElement | undefined) { input = el; },
		close,
		toggle
	});`,
			'src/lib/components/ButlerChat.svelte'
		);
		const butlerJs = compileSvelteClientScript(
			hookedButlerSource,
			'src/lib/components/ButlerChat.svelte'
		);

		let butlerApi!: {
			open: boolean;
			launcher: HTMLButtonElement | undefined;
			input: HTMLTextAreaElement | undefined;
			close: () => Promise<void>;
			toggle: () => Promise<void>;
		};
		const ButlerChatClient = loadSvelteClientComponent(butlerJs, {
			label: 'ButlerChat.svelte',
			allowlist: {
				svelte: {
					...svelte,
					onDestroy: () => {},
					tick: () => new Promise<void>((resolve) => queueMicrotask(resolve))
				},
				'@lucide/svelte': iconProxy,
				'./BasilAvatar.svelte': noopComponentModule,
				'./ChatMarkdown.svelte': noopComponentModule,
				'./StatusRegion.svelte': noopComponentModule,
				'#lib/action-labels.ts': actionLabelsMod,
				'#lib/components/DialogCloseButton.svelte': noopComponentModule,
				'#lib/components/ToggleButton.svelte': noopComponentModule,
				'#lib/ai-continuation.ts': aiContinuationMod,
				'#lib/butler-actions.ts': butlerActionsMod,
				'#lib/butler-chat.ts': butlerChatMod,
				'#lib/focus.ts': focusMod
			},
			globals: {
				window: globalThis.window,
				document: globalThis.document,
				AbortController,
				Object,
				Array,
				Error,
				Map,
				Set,
				Math,
				JSON,
				String,
				Boolean,
				Promise,
				setTimeout,
				clearTimeout,
				__onButlerInit: (api: typeof butlerApi) => {
					butlerApi = api;
				}
			}
		});

		const kitchen = dataMod.createNewUserState();
		const dispose = svelteInternalClient.effect_root(() => {
			ButlerChatClient(null, {
				get kitchen() {
					return kitchen;
				},
				owner: 'u1:h1',
				request: async () => ({ reply: 'Hello', commands: [] }),
				apply: () => JSON.stringify(kitchen)
			});
		});
		try {
			await flushMicrotasks();

			const wrapper = doc.el('div');
			const launcher = doc.el('button', { class: 'butler-launcher' });
			const input = doc.el('textarea', { id: 'butler-message' });
			wrapper.append(launcher);
			doc.body.append(wrapper);

			butlerApi.launcher = launcher as unknown as HTMLButtonElement;
			butlerApi.input = input as unknown as HTMLTextAreaElement;

			// 1. toggle() opens panel and focuses #butler-message
			const panel1 = doc.el('div', { id: 'butler-panel', tabindex: '-1' });
			panel1.append(input);
			doc.body.append(panel1);
			await butlerApi.toggle();
			assert.equal(butlerApi.open, true);
			assert.equal(doc.activeElement, input);

			// 2. close() explicitly restores focus to launcher even if opened while focus was elsewhere
			const trap1 = focusTrap(panel1 as unknown as HTMLElement, {
				returnFocus: () => launcher as unknown as HTMLElement
			});
			await flushMicrotasks();
			await butlerApi.close();
			panel1.remove();
			trap1.destroy();
			await flushMicrotasks();
			assert.equal(butlerApi.open, false);
			assert.equal(doc.activeElement, launcher);
			assert.equal(launcher.lastFocusOptions?.preventScroll, true);

			// 3. toggle() while open delegates to close() and restores launcher focus
			doc.body.append(panel1);
			await butlerApi.toggle();
			assert.equal(butlerApi.open, true);
			await butlerApi.toggle();
			assert.equal(butlerApi.open, false);
			assert.equal(doc.activeElement, launcher);

			// 4. Chained modal setting wrapper.inert = true prevents close() from stealing focus
			await butlerApi.toggle();
			const modalInput = doc.el('input', { id: 'auth-email' });
			const authDialog = doc.el('div', { tabindex: '-1' });
			authDialog.append(modalInput);
			doc.body.append(authDialog);
			wrapper.inert = true;
			modalInput.focus();
			await butlerApi.close();
			await flushMicrotasks();
			assert.equal(doc.activeElement, modalInput);
		} finally {
			dispose();
		}
	})
);

test('compiled +page.svelte handleWindowKeydown dismisses one Escape layer at a time across overlays, mobileNav, and inline edits', async () => {
	const hookedPageSource = injectScriptHook(
		readFileSync('src/routes/+page.svelte', 'utf8'),
		`
	(globalThis as any).__onPageEscapeInit?.({
		get kitchen() { return kitchen; },
		set kitchen(v: AppState) { kitchen = v; },
		get page() { return page; },
		set page(v: string) { page = v; },
		get modal() { return modal; },
		set modal(v: string) { modal = v; },
		get resumeDialog() { return resumeDialog; },
		set resumeDialog(v: string) { resumeDialog = v; },
		get editingRecipe() { return editingRecipe; },
		set editingRecipe(v: Recipe | null) { editingRecipe = v; },
		get editingRecipeMode() { return editingRecipeMode; },
		set editingRecipeMode(v: 'create' | 'edit') { editingRecipeMode = v; },
		get selected() { return selected; },
		set selected(v: Recipe | null) {
			if (v && !kitchen.recipes.some((r) => r.id === v.id)) {
				kitchen.recipes = [v, ...kitchen.recipes];
			}
			selectedId = v?.id ?? null;
		},
		get selectedMealServings() { return selectedMealServings; },
		set selectedMealServings(v: number | undefined) { selectedMealServings = v; },
		get butlerOpen() { return butlerOpen; },
		set butlerOpen(v: boolean) { butlerOpen = v; },
		set butlerChat(v: any) { butlerChat = v; },
		get mobileNav() { return mobileNav; },
		set mobileNav(v: boolean) { mobileNav = v; },
		get pantryDraft() { return pantryDraft; },
		set pantryDraft(v: any) { pantryDraft = v; },
		get editingShoppingId() { return editingShoppingId; },
		set editingShoppingId(v: string) { editingShoppingId = v; },
		handleWindowKeydown
	});`,
		'src/routes/+page.svelte'
	);
	const clientScriptJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');
	const storage = makeMemoryStorage();

	let api!: {
		kitchen: AppState;
		page: string;
		modal: string;
		resumeDialog: string;
		editingRecipe: Recipe | null;
		editingRecipeMode: 'create' | 'edit';
		selected: Recipe | null;
		selectedMealServings: number | undefined;
		butlerOpen: boolean;
		butlerChat: { close: () => Promise<void> } | undefined;
		mobileNav: boolean;
		pantryDraft: unknown;
		editingShoppingId: string;
		handleWindowKeydown: (e: KeyboardEvent) => void;
	};
	const PageClient = loadSvelteClientComponent(clientScriptJs, {
		label: 'src/routes/+page.svelte',
		allowlist: createPageModulePreset({
			svelte,
			'#lib/focus.ts': focusMod,
			'#lib/motion.ts': {
				backdropMotion: () => ({}),
				dialogMotion: () => ({}),
				revealMotion: () => ({}),
				fadeMotion: () => ({}),
				motionDuration: () => 0,
				prefersReducedMotion: () => true
			}
		}),
		globals: {
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			RangeError,
			Promise,
			URL,
			Response,
			Request,
			crypto,
			CSS: { escape: (v: string) => String(v) },
			console,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			localStorage: storage,
			navigator: { onLine: true },
			document: { querySelector: () => null },
			window: {
				location: { assign: () => {}, reload: () => {} },
				scrollTo: () => {}
			},
			fetch: async () =>
				new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				}),
			__onPageEscapeInit: (instance: typeof api) => {
				api = instance;
			}
		}
	});
	const dispose = svelteInternalClient.effect_root(() => {
		PageClient(null, { data: { authMode: 'local', loginUrl: null, logoutUrl: null } });
	});

	const pressEscape = (defaultPrevented = false) => {
		let prevented = defaultPrevented;
		const event = {
			key: 'Escape',
			get defaultPrevented() {
				return prevented;
			},
			preventDefault() {
				prevented = true;
			}
		} as unknown as KeyboardEvent;
		api.handleWindowKeydown(event);
		return prevented;
	};

	try {
		const sampleRecipe = dataMod.seedRecipes[0];

		// 1. defaultPrevented Escape (e.g. open SearchPicker listbox) leaves modal and mobileNav untouched.
		api.mobileNav = true;
		api.modal = 'settings';
		pressEscape(true);
		assert.equal(api.mobileNav, true);
		assert.equal(api.modal, 'settings');

		// 2. Window Escape steps modal through resumeDialog ('settings' -> 'import' -> '') one layer at a time while preserving underlying mobileNav.
		api.resumeDialog = 'import';
		api.modal = 'settings';
		api.mobileNav = true;
		pressEscape();
		await flushMicrotasks();
		assert.equal(api.modal, 'import');
		assert.equal(api.mobileNav, true);

		pressEscape();
		await flushMicrotasks();
		assert.equal(api.modal, '');
		assert.equal(api.mobileNav, true);

		// 3. Window Escape with modal layered over editingRecipe + mobileNav dismisses modal first, then editingRecipe, then mobileNav.
		api.modal = 'settings';
		api.editingRecipe = structuredClone(sampleRecipe);
		api.editingRecipeMode = 'create';
		pressEscape();
		await flushMicrotasks();
		assert.equal(api.modal, '');
		assert.equal(api.editingRecipe?.id, sampleRecipe.id);
		assert.equal(api.editingRecipeMode, 'create');
		assert.equal(api.mobileNav, true);

		pressEscape();
		await flushMicrotasks();
		assert.equal(api.editingRecipe, null);
		assert.equal(api.editingRecipeMode, 'edit');
		assert.equal(api.mobileNav, true);

		// 4. Window Escape with selected + mobileNav dismisses selected first and resets selectedMealServings.
		api.selected = structuredClone(sampleRecipe);
		api.selectedMealServings = 6;
		pressEscape();
		await flushMicrotasks();
		assert.equal(api.selected, null);
		assert.equal(api.selectedMealServings, undefined);
		assert.equal(api.mobileNav, true);

		// 5. Window Escape with butlerOpen + mobileNav closes ButlerChat first while keeping mobileNav open.
		let butlerClosed = 0;
		api.butlerChat = {
			close: async () => {
				butlerClosed += 1;
				api.butlerOpen = false;
			}
		};
		api.butlerOpen = true;
		pressEscape();
		await flushMicrotasks();
		assert.equal(butlerClosed, 1);
		assert.equal(api.butlerOpen, false);
		assert.equal(api.mobileNav, true);

		// 5b. Window Escape before ButlerChat loads dismisses the fallback Basil panel while keeping mobileNav open.
		api.butlerChat = undefined;
		api.butlerOpen = true;
		pressEscape();
		await flushMicrotasks();
		assert.equal(api.butlerOpen, false);
		assert.equal(api.mobileNav, true);

		// 6. Window Escape with mobileNav + pantryDraft clears mobileNav first; next Escape cancels pantryDraft.
		const pantryItem = api.kitchen.pantry[0];
		api.pantryDraft = {
			id: pantryItem.id,
			quantity: pantryItem.quantity,
			unit: pantryItem.unit,
			category: pantryItem.category,
			expires: pantryItem.expires ?? ''
		};
		pressEscape();
		await flushMicrotasks();
		assert.equal(api.mobileNav, false);
		assert.notEqual(api.pantryDraft, null);

		pressEscape();
		await flushMicrotasks();
		assert.equal(api.pantryDraft, null);

		// 7. Window Escape on shopping page cancels active inline shopping edit and calls preventDefault().
		api.page = 'shopping';
		api.editingShoppingId = 'shop-1';
		const prevented = pressEscape();
		await flushMicrotasks();
		assert.equal(prevented, true);
		assert.equal(api.editingShoppingId, '');
	} finally {
		statusMod.resetStatus();
		dispose();
	}
});

test(
	'extracted AccountDialogs preserves keyboard focus handoff, invalid-field focus, CLI recovery, and Escape dismissal',
	withMockDOM(async (doc) => {
		const trigger = doc.el('button', { id: 'account-trigger' });
		const host = doc.el('div');
		doc.body.append(trigger, host);
		trigger.focus();

		let harness!: {
			modal: string;
			authMode: string;
			emailDelivery: boolean;
			busy: boolean;
			resetToken: string;
			authEmailError: string;
			deletePasswordError: string;
			cliRecoverCopied: boolean;
			copyClicks: number;
			focusInvalid: () => boolean;
		};

		const AccountHarness = compileClientSource(
			'AccountHarness.svelte',
			`<script lang="ts">
				import ModalDialog from '#lib/components/ModalDialog.svelte';
				import AccountDialogs from '#lib/components/AccountDialogs.svelte';
				import { focusFirstInvalid } from '#lib/form-validation.ts';

				let { onReady }: { onReady: (api: unknown) => void } = $props();
				let modal = $state('auth');
				let authMode = $state('login');
				let emailDelivery = $state(false);
				let busy = $state(false);
				let resetToken = $state('tok-active');
				let authEmailError = $state('');
				let deletePasswordError = $state('');
				let cliRecoverCopied = $state(false);
				let copyClicks = $state(0);
				let formEl = $state<HTMLFormElement | undefined>(undefined);

				(() => onReady)()({
					get modal() { return modal; },
					set modal(v: string) { modal = v; },
					get authMode() { return authMode; },
					set authMode(v: string) { authMode = v; },
					get emailDelivery() { return emailDelivery; },
					set emailDelivery(v: boolean) { emailDelivery = v; },
					get busy() { return busy; },
					set busy(v: boolean) { busy = v; },
					get resetToken() { return resetToken; },
					set resetToken(v: string) { resetToken = v; },
					get authEmailError() { return authEmailError; },
					set authEmailError(v: string) { authEmailError = v; },
					get deletePasswordError() { return deletePasswordError; },
					set deletePasswordError(v: string) { deletePasswordError = v; },
					get cliRecoverCopied() { return cliRecoverCopied; },
					set cliRecoverCopied(v: boolean) { cliRecoverCopied = v; },
					get copyClicks() { return copyClicks; },
					focusInvalid: () => Boolean(focusFirstInvalid(formEl))
				});
			</script>
			<ModalDialog
				label="Account"
				viewKey={modal}
				onclose={() => {
					modal = '';
				}}
			>
				<AccountDialogs
					{modal}
					managedAuth={false}
					{emailDelivery}
					{busy}
					{resetToken}
					{authEmailError}
					{deletePasswordError}
					{cliRecoverCopied}
					bind:authMode
					bind:formEl
					onAuthenticate={(e) => e.preventDefault()}
					onDeleteAccount={(e) => e.preventDefault()}
					onRecover={(e) => e.preventDefault()}
					onOpenRecover={() => { modal = 'recover'; }}
					onReopenReset={() => { modal = 'reset'; }}
					onDismissReset={() => { resetToken = ''; }}
					onCopyCliRecoverCommand={() => {
						copyClicks += 1;
						cliRecoverCopied = true;
					}}
					onBackToLogin={() => {
						modal = 'auth';
						authMode = 'login';
					}}
					onToggleAuthMode={() => {
						authMode = authMode === 'register' ? 'login' : 'register';
					}}
				/>
			</ModalDialog>`,
			{
				'#lib/components/ModalDialog.svelte': { __esModule: true, default: ModalDialog },
				'#lib/components/AccountDialogs.svelte': { __esModule: true, default: AccountDialogs }
			}
		);

		const instance = mount(AccountHarness, {
			target: host as unknown as Element,
			props: {
				onReady: (api: typeof harness) => {
					harness = api;
				}
			}
		});
		flushSync();
		await flushMicrotasks();

		// 1. Dismissing active reset reopen banner transfers focus to #auth-email instead of dropping to body
		const dismissResetBtn = host.querySelector('.reset-reopen-actions .text-button')!;
		dismissResetBtn.focus();
		dismissResetBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.resetToken, '');
		assert.equal(doc.activeElement?.id, 'auth-email');

		// 2. Reopening password reset from banner transfers focus to #reset-password, and Back to sign in returns to #auth-email
		harness.resetToken = 'tok-active';
		flushSync();
		const reopenResetBtn = host.querySelector('.reset-reopen-actions .secondary')!;
		reopenResetBtn.focus();
		reopenResetBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.modal, 'reset');
		assert.equal(doc.activeElement?.id, 'reset-password');

		const backFromResetBtn = host.querySelector('button.text-button.full')!;
		backFromResetBtn.focus();
		backFromResetBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.modal, 'auth');
		assert.equal(doc.activeElement?.id, 'auth-email');

		// 3. Forgot password without emailDelivery opens CLI recovery, focuses #cli-recover-email, retains copy focus, and returns to #auth-email
		const openRecoverBtn = host.querySelector('form button.text-button')!;
		openRecoverBtn.focus();
		openRecoverBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.modal, 'recover');
		assert.equal(doc.activeElement?.id, 'cli-recover-email');

		const copyCmdBtn = host.querySelector('.cli-recovery-box .icon-button')!;
		copyCmdBtn.focus();
		copyCmdBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.copyClicks, 1);
		assert.equal(doc.activeElement === copyCmdBtn, true);
		assert.equal(copyCmdBtn.getAttribute('aria-label'), 'Reset command copied');

		const backFromCliBtn = host.querySelector('button.secondary.full')!;
		backFromCliBtn.focus();
		backFromCliBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.modal, 'auth');
		assert.equal(doc.activeElement?.id, 'auth-email');

		// 4. Email-delivery recover view focuses #recover-email, focuses invalid #recover-email via bind:formEl, and hands off Back to sign in -> #auth-email
		harness.emailDelivery = true;
		flushSync();
		const openEmailRecoverBtn = host.querySelector('form button.text-button')!;
		openEmailRecoverBtn.focus();
		openEmailRecoverBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.modal, 'recover');
		assert.equal(doc.activeElement?.id, 'recover-email');

		const backFromEmailRecoverBtn = host.querySelector('button.text-button.full')!;
		backFromEmailRecoverBtn.focus();
		backFromEmailRecoverBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.modal, 'auth');
		assert.equal(doc.activeElement?.id, 'auth-email');

		// 5. bind:formEl + focusFirstInvalid focuses invalid controls across auth and delete dialogs
		harness.authEmailError = 'Enter your email address.';
		flushSync();
		assert.equal(harness.focusInvalid(), true);
		assert.equal(doc.activeElement?.id, 'auth-email');

		harness.modal = 'delete';
		harness.deletePasswordError = 'Enter your password to confirm account deletion.';
		flushSync();
		assert.equal(harness.focusInvalid(), true);
		assert.equal(doc.activeElement?.id, 'delete-password');

		// 6. Escape inside extracted dialog invokes ModalDialog onclose, and deactivating dialog restores trigger focus
		const dialog = host.querySelector('[role="dialog"]')!;
		const deletePwdInput = host.querySelector('#delete-password')!;
		deletePwdInput.focus();
		deletePwdInput.dispatchEvent({
			type: 'keydown',
			key: 'Escape',
			repeat: false,
			bubbles: true
		});
		flushSync();
		assert.equal(harness.modal, '');
		dialog.inert = true;
		await flushMicrotasks();
		assert.equal(doc.activeElement === trigger, true);

		await unmount(instance);
	})
);

test(
	'extracted HouseholdDialogs preserves invite focus handoff and pending-edit recovery across join, confirmJoin, and leave',
	withMockDOM(async (doc) => {
		const trigger = doc.el('button', { id: 'household-trigger' });
		const host = doc.el('div');
		doc.body.append(trigger, host);
		trigger.focus();

		let harness!: {
			modal: string;
			householdBusy: boolean;
			busy: boolean;
			joinCodeError: string;
			pendingUnsyncedExit: {
				kind: 'logout' | 'join' | 'leave';
				confirmJoinReplace?: boolean;
			} | null;
			invites: Array<{ inviteId: string; expiresAt: number }>;
			exportsCount: number;
			discardJoinCalls: number;
			discardConfirmJoinCalls: number;
			discardLeaveCalls: number;
			focusInvalid: () => boolean;
		};
		const pendingExports: Array<() => void> = [];

		const HouseholdHarness = compileClientSource(
			'HouseholdHarness.svelte',
			`<script lang="ts">
				import ModalDialog from '#lib/components/ModalDialog.svelte';
				import HouseholdDialogs from '#lib/components/HouseholdDialogs.svelte';
				import { focusFirstInvalid } from '#lib/form-validation.ts';

				let {
					onReady,
					onAsyncExport
				}: {
					onReady: (api: unknown) => void;
					onAsyncExport: (done: () => void) => void;
				} = $props();
				let modal = $state('household');
				let householdBusy = $state(false);
				let busy = $state(false);
				let joinCodeError = $state('');
				let pendingUnsyncedExit = $state<{
					kind: 'logout' | 'join' | 'leave';
					confirmJoinReplace?: boolean;
				} | null>(null);
				let invites = $state([
					{ inviteId: 'inv-1', expiresAt: Date.UTC(2026, 11, 20) },
					{ inviteId: 'inv-2', expiresAt: Date.UTC(2026, 11, 21) }
				]);
				let exportsCount = $state(0);
				let discardJoinCalls = $state(0);
				let discardConfirmJoinCalls = $state(0);
				let discardLeaveCalls = $state(0);
				let formEl = $state<HTMLFormElement | undefined>(undefined);

				const user = { id: 'u-1', name: 'Alex', email: 'alex@example.com', householdId: 'h-1' };
				const members = [
					{ id: 'u-1', name: 'Alex', email: 'alex@example.com', role: 'owner' },
					{ id: 'u-2', name: 'Sam', email: 'sam@example.com', role: 'member' }
				];

				(() => onReady)()({
					get modal() { return modal; },
					set modal(v: string) { modal = v; },
					get householdBusy() { return householdBusy; },
					set householdBusy(v: boolean) { householdBusy = v; },
					get busy() { return busy; },
					set busy(v: boolean) { busy = v; },
					get joinCodeError() { return joinCodeError; },
					set joinCodeError(v: string) { joinCodeError = v; },
					get pendingUnsyncedExit() { return pendingUnsyncedExit; },
					set pendingUnsyncedExit(v: typeof pendingUnsyncedExit) { pendingUnsyncedExit = v; },
					get invites() { return invites; },
					get exportsCount() { return exportsCount; },
					get discardJoinCalls() { return discardJoinCalls; },
					get discardConfirmJoinCalls() { return discardConfirmJoinCalls; },
					get discardLeaveCalls() { return discardLeaveCalls; },
					focusInvalid: () => Boolean(focusFirstInvalid(formEl))
				});
			</script>
			<ModalDialog
				label="Household"
				viewKey={modal}
				onclose={() => {
					modal = '';
				}}
			>
				<HouseholdDialogs
					{modal}
					{user}
					{members}
					householdInvites={invites}
					canManageHousehold={true}
					{householdBusy}
					{busy}
					{joinCodeError}
					{pendingUnsyncedExit}
					bind:formEl
					onAskRemoveMember={() => {}}
					onRevokeInvite={(id) => { invites = invites.filter((item) => item.inviteId !== id); }}
					onCreateInvite={() => {}}
					onCopyInvite={() => {}}
					onJoin={(e) => e.preventDefault()}
					onConfirmJoin={() => {}}
					onDiscardAndJoin={() => {
						discardJoinCalls += 1;
						householdBusy = true;
						pendingUnsyncedExit = null;
					}}
					onDiscardAndConfirmJoin={() => {
						discardConfirmJoinCalls += 1;
						householdBusy = true;
						pendingUnsyncedExit = null;
					}}
					onDiscardAndLeave={() => {
						discardLeaveCalls += 1;
						busy = true;
						householdBusy = true;
						pendingUnsyncedExit = null;
					}}
					onCancelUnsyncedExit={() => { pendingUnsyncedExit = null; }}
					onOpenLeave={() => { pendingUnsyncedExit = null; modal = 'leave'; }}
					onCancelSubdialog={() => { pendingUnsyncedExit = null; modal = 'household'; }}
					onCancelRemoveMember={() => { modal = 'household'; }}
					onConfirmRemoveMember={() => {}}
					onLeaveHousehold={() => {}}
					onExportKitchen={() => {
						exportsCount += 1;
						onAsyncExport(() => {
							pendingUnsyncedExit = null;
						});
					}}
				/>
			</ModalDialog>`,
			{
				'#lib/components/ModalDialog.svelte': { __esModule: true, default: ModalDialog },
				'#lib/components/HouseholdDialogs.svelte': { __esModule: true, default: HouseholdDialogs }
			}
		);

		const instance = mount(HouseholdHarness, {
			target: host as unknown as Element,
			props: {
				onReady: (api: typeof harness) => {
					harness = api;
				},
				onAsyncExport: (done: () => void) => {
					pendingExports.push(done);
				}
			}
		});
		flushSync();
		await flushMicrotasks();

		// 1. Revoking invitations stages inline confirmation, returns focus on Keep/Escape, and hands focus to the next invite row button then Create invitation on confirm
		const firstRevoke = host.querySelectorAll('.invite-row button')[0]!;
		firstRevoke.focus();
		firstRevoke.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.invites.length, 2);
		const keepFirstBtn = host.querySelector('.invite-row .unsynced-exit-actions .secondary')!;
		assert.equal(keepFirstBtn.textContent?.trim(), 'Keep invitation');
		assert.equal(doc.activeElement === keepFirstBtn, true);

		keepFirstBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.invites.length, 2);
		assert.equal(host.querySelector('.invite-row .unsynced-exit-confirm'), null);
		const restoredFirstRevoke = host.querySelectorAll('.invite-row button')[0]!;
		assert.equal(doc.activeElement === restoredFirstRevoke, true);

		restoredFirstRevoke.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		const escapeKeepBtn = host.querySelector('.invite-row .unsynced-exit-actions .secondary')!;
		assert.equal(doc.activeElement === escapeKeepBtn, true);
		escapeKeepBtn.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.modal, 'household');
		assert.equal(harness.invites.length, 2);
		assert.equal(host.querySelector('.invite-row .unsynced-exit-confirm'), null);
		const afterEscapeRevoke = host.querySelectorAll('.invite-row button')[0]!;
		assert.equal(doc.activeElement === afterEscapeRevoke, true);

		afterEscapeRevoke.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		const confirmFirstRevoke = host.querySelector(
			'.invite-row .unsynced-exit-actions .danger-action'
		)!;
		confirmFirstRevoke.focus();
		confirmFirstRevoke.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.invites.length, 1);
		const remainingRevoke = host.querySelector('.invite-row button')!;
		assert.equal(doc.activeElement === remainingRevoke, true);

		remainingRevoke.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		const confirmSecondRevoke = host.querySelector(
			'.invite-row .unsynced-exit-actions .danger-action'
		)!;
		confirmSecondRevoke.focus();
		confirmSecondRevoke.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.invites.length, 0);
		const createInviteBtn = host.querySelector('.household-invites button.primary')!;
		assert.equal(doc.activeElement === createInviteBtn, true);

		// 2. Household join pending-edit recovery: Cancel -> #household-join-code; async Export backup -> Join household submit; Discard hands off to Join household submit without dropping to body
		harness.pendingUnsyncedExit = { kind: 'join' };
		flushSync();
		const joinCancelExitBtn = host.querySelector('.unsynced-exit-actions .text-button')!;
		joinCancelExitBtn.focus();
		joinCancelExitBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.pendingUnsyncedExit, null);
		assert.equal(doc.activeElement?.id, 'household-join-code');

		harness.pendingUnsyncedExit = { kind: 'join' };
		flushSync();
		const joinExportExitBtn = host.querySelector('.unsynced-exit-actions .secondary')!;
		joinExportExitBtn.focus();
		joinExportExitBtn.dispatchEvent({ type: 'click', bubbles: true });
		await flushMicrotasks();
		// Simulate async archive export resolving after initial click microtasks have already drained
		pendingExports.shift()?.();
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.exportsCount, 1);
		assert.equal(harness.pendingUnsyncedExit, null);
		assert.equal(doc.activeElement === host.querySelector('form button[type="submit"]'), true);

		harness.pendingUnsyncedExit = { kind: 'join' };
		harness.householdBusy = true;
		flushSync();
		const discardJoinBtn = host.querySelector('.unsynced-exit-actions .danger-action')!;
		discardJoinBtn.focus();
		discardJoinBtn.dispatchEvent({ type: 'click', bubbles: true });
		assert.equal(harness.discardJoinCalls, 0);
		harness.householdBusy = false;
		flushSync();
		discardJoinBtn.focus();
		discardJoinBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.discardJoinCalls, 1);
		assert.equal(harness.pendingUnsyncedExit, null);
		assert.equal(doc.activeElement === host.querySelector('form button[type="submit"]'), true);
		harness.householdBusy = false;
		flushSync();

		// 3. confirmJoin pending-edit recovery: Cancel -> .dialog-actions .secondary; Discard hands off to .dialog-actions .danger-action while transition is in flight
		harness.modal = 'confirmJoin';
		harness.pendingUnsyncedExit = { kind: 'join', confirmJoinReplace: true };
		flushSync();
		await flushMicrotasks();
		const confirmCancelExitBtn = host.querySelector('.unsynced-exit-actions .text-button')!;
		confirmCancelExitBtn.focus();
		confirmCancelExitBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.pendingUnsyncedExit, null);
		assert.equal(doc.activeElement === host.querySelector('.dialog-actions .secondary'), true);

		harness.pendingUnsyncedExit = { kind: 'join', confirmJoinReplace: true };
		flushSync();
		const discardConfirmBtn = host.querySelector('.unsynced-exit-actions .danger-action')!;
		discardConfirmBtn.focus();
		discardConfirmBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.discardConfirmJoinCalls, 1);
		assert.equal(harness.pendingUnsyncedExit, null);
		assert.equal(doc.activeElement === host.querySelector('.dialog-actions .danger-action'), true);
		harness.householdBusy = false;
		flushSync();

		// 4. leave pending-edit recovery: async Export backup -> Leave household button; Cancel -> Stay in household button; Discard hands off to Leave household button while in flight
		harness.modal = 'leave';
		harness.pendingUnsyncedExit = { kind: 'leave' };
		flushSync();
		await flushMicrotasks();
		const leaveExportExitBtn = host.querySelector('.unsynced-exit-actions .secondary')!;
		leaveExportExitBtn.focus();
		leaveExportExitBtn.dispatchEvent({ type: 'click', bubbles: true });
		await flushMicrotasks();
		pendingExports.shift()?.();
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.exportsCount, 2);
		assert.equal(harness.pendingUnsyncedExit, null);
		assert.equal(doc.activeElement === host.querySelector('.dialog-actions .danger-action'), true);

		harness.pendingUnsyncedExit = { kind: 'leave' };
		flushSync();
		const leaveCancelExitBtn = host.querySelector('.unsynced-exit-actions .text-button')!;
		leaveCancelExitBtn.focus();
		leaveCancelExitBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.pendingUnsyncedExit, null);
		assert.equal(doc.activeElement === host.querySelector('.dialog-actions .secondary'), true);

		harness.pendingUnsyncedExit = { kind: 'leave' };
		flushSync();
		const discardLeaveBtn = host.querySelector('.unsynced-exit-actions .danger-action')!;
		discardLeaveBtn.focus();
		discardLeaveBtn.dispatchEvent({ type: 'click', bubbles: true });
		flushSync();
		await flushMicrotasks();
		assert.equal(harness.discardLeaveCalls, 1);
		assert.equal(harness.pendingUnsyncedExit, null);
		assert.equal(doc.activeElement === host.querySelector('.dialog-actions .danger-action'), true);
		harness.busy = false;
		harness.householdBusy = false;
		flushSync();

		// 5. Invalid invite code focuses #household-join-code via bound formEl
		harness.modal = 'household';
		harness.pendingUnsyncedExit = null;
		harness.joinCodeError = 'Enter an invitation code.';
		flushSync();
		assert.equal(harness.focusInvalid(), true);
		assert.equal(doc.activeElement?.id, 'household-join-code');

		await unmount(instance);
	})
);

test(
	'AIConnection stages inline confirmations for personal disconnect and host disable with focusHandoff, busyAction, Escape, and prop resets',
	withMockDOM(async (doc, win) => {
		const host = doc.el('div');
		doc.body.append(host);

		const HostAIDefault = compileClientComponent('src/lib/components/HostAIDefault.svelte', {
			'./FormField.svelte': { __esModule: true, default: FormField }
		});
		const SearchPicker = compileClientComponent('src/lib/components/SearchPicker.svelte', {
			'#lib/search-picker.ts': searchPickerMod
		});
		const AIConnection = compileClientComponent('src/lib/components/AIConnection.svelte', {
			'./FormField.svelte': { __esModule: true, default: FormField },
			'./HostAIDefault.svelte': { __esModule: true, default: HostAIDefault },
			'./SearchPicker.svelte': { __esModule: true, default: SearchPicker },
			'#lib/ai-connections.ts': aiConnectionsMod
		});

		const hostRequests: Array<Record<string, unknown>> = [];
		const pendingHostResolvers: Array<(ok: boolean) => void> = [];
		const prevFetch = (globalThis as any).fetch;
		(win as any).fetch = async (_url: string, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
			hostRequests.push(body);
			const ok = await new Promise<boolean>((resolve) => pendingHostResolvers.push(resolve));
			return new Response(JSON.stringify(ok ? { ok: true } : { error: 'Host disable failed.' }), {
				status: ok ? 200 : 500,
				headers: { 'Content-Type': 'application/json' }
			});
		};
		(globalThis as any).fetch = (win as any).fetch;

		let harness!: {
			signedIn: boolean;
			busy: boolean;
			provider: string;
			model: string;
			usePersonalAI: boolean | undefined;
			accountId: string;
			connected: boolean;
			hostAdmin: boolean;
			hostModel: string | null;
			disconnectCalls: number;
			refreshCalls: number;
		};

		const AIHarness = compileClientSource(
			'AIConnectionHarness.svelte',
			`<script lang="ts">
				import ModalDialog from '#lib/components/ModalDialog.svelte';
				import AIConnection from '#lib/components/AIConnection.svelte';
				import { createInitialState } from '#lib/data.ts';

				let {
					onReady,
					onDisconnectTrigger
				}: {
					onReady: (api: unknown) => void;
					onDisconnectTrigger: () => void;
				} = $props();

				let preferences = $state({
					...createInitialState().preferences,
					provider: 'chatgpt',
					chatgptAccountId: 'acct-1',
					model: 'gpt-5-codex'
				});
				let apiKey = $state('');
				let signedIn = $state(true);
				let busy = $state(false);
				let connected = $state(true);
				let accountId = $state('acct-1');
				let hostAdmin = $state(true);
				let hostModel = $state<string | null>(null);
				let disconnectCalls = $state(0);
				let refreshCalls = $state(0);

				let accounts = $derived([
					{ id: 'acct-1', label: 'Personal Plus', connected: accountId === 'acct-1' ? connected : true, planEnabled: true },
					{ id: 'acct-2', label: 'Work Team', connected: true, planEnabled: true }
				]);
				let activeAccount = $derived(accounts.find((a) => a.id === preferences.chatgptAccountId));

				$effect(() => onReady({
					get signedIn() { return signedIn; },
					set signedIn(v: boolean) { signedIn = v; },
					get busy() { return busy; },
					set busy(v: boolean) { busy = v; },
					get provider() { return preferences.provider; },
					set provider(v: string) { preferences.provider = v; },
					get model() { return preferences.model; },
					set model(v: string) { preferences.model = v; },
					get usePersonalAI() { return preferences.usePersonalAI; },
					set usePersonalAI(v: boolean | undefined) { preferences.usePersonalAI = v; },
					get accountId() { return preferences.chatgptAccountId ?? ''; },
					set accountId(v: string) {
						accountId = v;
						preferences.chatgptAccountId = v;
					},
					get connected() { return connected; },
					set connected(v: boolean) { connected = v; },
					get hostAdmin() { return hostAdmin; },
					set hostAdmin(v: boolean) { hostAdmin = v; },
					get hostModel() { return hostModel; },
					set hostModel(v: string | null) { hostModel = v; },
					get disconnectCalls() { return disconnectCalls; },
					get refreshCalls() { return refreshCalls; }
				}));
			</script>
			<ModalDialog label="Settings" viewKey="settings" onclose={() => {}}>
				<AIConnection
					bind:preferences
					bind:apiKey
					providers={[]}
					accountModels={[{ id: 'gpt-5-codex', name: 'GPT-5 Codex', vision: true }]}
					chatGPT={{
						configured: true,
						mode: 'device',
						hostAdmin,
						host: hostModel ? { model: hostModel } : null,
						accounts
					}}
					{activeAccount}
					{signedIn}
					managedAuth={false}
					{busy}
					loading={false}
					catalogError=""
					authorizationUrl=""
					device={null}
					oncancel={() => {}}
					oncopycode={() => {}}
					onselect={(id) => { preferences.provider = id; }}
					onaccount={() => {}}
					onconnect={() => {}}
					ondisconnect={() => {
						disconnectCalls += 1;
						onDisconnectTrigger();
					}}
					onrefresh={() => {
						refreshCalls += 1;
						hostModel = null;
					}}
					onsignin={() => {}}
				/>
			</ModalDialog>`,
			{
				'#lib/components/ModalDialog.svelte': { __esModule: true, default: ModalDialog },
				'#lib/components/AIConnection.svelte': { __esModule: true, default: AIConnection },
				'#lib/data.ts': dataMod
			}
		);

		const disconnectControl: { finish: (() => void) | null } = { finish: null };
		const instance = mount(AIHarness, {
			target: host as unknown as Element,
			props: {
				onReady: (api: typeof harness) => {
					harness = api;
				},
				onDisconnectTrigger: () => {
					harness.busy = true;
					disconnectControl.finish = () => {
						harness.connected = false;
						harness.model = '';
						harness.busy = false;
					};
				}
			}
		});
		try {
			flushSync();
			await flushMicrotasks();

			// 1. Personal Disconnect stages confirmation, hands focus to Keep connection, and restores Disconnect on Keep/Escape
			const disconnectBtn = host.querySelector(
				'.connection-setup .connection-actions button.danger'
			)!;
			assert.equal(disconnectBtn.textContent?.trim(), 'Disconnect');
			disconnectBtn.focus();
			disconnectBtn.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			await flushMicrotasks();
			assert.equal(harness.disconnectCalls, 0);
			const keepConnBtn = host.querySelector(
				'.connection-setup .unsynced-exit-actions .secondary'
			)!;
			assert.equal(keepConnBtn.textContent?.trim(), 'Keep connection');
			assert.equal(doc.activeElement === keepConnBtn, true);

			keepConnBtn.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			await flushMicrotasks();
			assert.equal(host.querySelector('.connection-setup .unsynced-exit-confirm'), null);
			const restoredDisconnectBtn = host.querySelector(
				'.connection-setup .connection-actions button.danger'
			)!;
			assert.equal(doc.activeElement === restoredDisconnectBtn, true);

			// Escape on staged confirmation cancels without invoking ondisconnect and restores focus to Disconnect
			restoredDisconnectBtn.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			await flushMicrotasks();
			const escapeKeepConnBtn = host.querySelector(
				'.connection-setup .unsynced-exit-actions .secondary'
			)!;
			escapeKeepConnBtn.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
			flushSync();
			await flushMicrotasks();
			assert.equal(harness.disconnectCalls, 0);
			assert.equal(host.querySelector('.connection-setup .unsynced-exit-confirm'), null);
			assert.equal(
				doc.activeElement ===
					host.querySelector('.connection-setup .connection-actions button.danger'),
				true
			);

			// Switching accounts resets staged personal disconnect confirmation
			const stageAgainBtn = host.querySelector(
				'.connection-setup .connection-actions button.danger'
			)!;
			stageAgainBtn.focus();
			stageAgainBtn.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			assert.notEqual(host.querySelector('.connection-setup .unsynced-exit-confirm'), null);
			harness.accountId = 'acct-2';
			flushSync();
			await flushMicrotasks();
			assert.equal(host.querySelector('.connection-setup .unsynced-exit-confirm'), null);
			harness.accountId = 'acct-1';
			flushSync();

			// Confirming Disconnect account guards repeat clicks via busyAction and hands focus to .connection-actions button
			const stageConfirmBtn = host.querySelector(
				'.connection-setup .connection-actions button.danger'
			)!;
			stageConfirmBtn.focus();
			stageConfirmBtn.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			await flushMicrotasks();
			const confirmDisconnectBtn = host.querySelector(
				'.connection-setup .unsynced-exit-actions .danger-button'
			)!;
			confirmDisconnectBtn.focus();
			confirmDisconnectBtn.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			assert.equal(harness.disconnectCalls, 1);
			assert.equal(confirmDisconnectBtn.getAttribute('aria-disabled'), 'true');
			// Duplicate click while busy is blocked by busyAction
			confirmDisconnectBtn.dispatchEvent({ type: 'click', bubbles: true });
			assert.equal(harness.disconnectCalls, 1);
			disconnectControl.finish?.();
			flushSync();
			await flushMicrotasks();
			assert.equal(host.querySelector('.connection-setup .unsynced-exit-confirm'), null);
			const reconnectBtn = host.querySelector('.connection-setup .connection-actions button')!;
			assert.equal(doc.activeElement === reconnectBtn, true);

			// 2. Host AI disable stages inline confirmation, cancels cleanly, guards repeat clicks, and restores focus on confirm
			harness.connected = true;
			harness.model = 'gpt-5-codex';
			harness.usePersonalAI = true;
			harness.hostModel = 'gpt-5-codex';
			flushSync();
			await flushMicrotasks();

			const disableHostTrigger = host.querySelector('.device-login button.secondary')!;
			assert.equal(disableHostTrigger.textContent?.trim(), 'Disable host connection');
			disableHostTrigger.focus();
			disableHostTrigger.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			await flushMicrotasks();
			assert.equal(hostRequests.length, 0);
			const keepHostBtn = host.querySelector('.device-login .unsynced-exit-actions .secondary')!;
			assert.equal(keepHostBtn.textContent?.trim(), 'Keep host connection');
			assert.equal(doc.activeElement === keepHostBtn, true);

			keepHostBtn.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			await flushMicrotasks();
			assert.equal(host.querySelector('.device-login .unsynced-exit-confirm'), null);
			const restoredHostTrigger = host.querySelector('.device-login button.secondary')!;
			assert.equal(doc.activeElement === restoredHostTrigger, true);

			restoredHostTrigger.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			await flushMicrotasks();
			const confirmHostDisableBtn = host.querySelector(
				'.device-login .unsynced-exit-actions .danger-button'
			)!;
			confirmHostDisableBtn.focus();
			confirmHostDisableBtn.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			await flushMicrotasks();
			assert.equal(hostRequests.length, 1);
			assert.deepEqual(hostRequests[0], { action: 'host' });
			assert.equal(confirmHostDisableBtn.getAttribute('aria-disabled'), 'true');
			// Repeat click while hostBusy is true is blocked
			confirmHostDisableBtn.dispatchEvent({ type: 'click', bubbles: true });
			assert.equal(hostRequests.length, 1);

			pendingHostResolvers.shift()?.(true);
			await flushMicrotasks(6);
			flushSync();
			await flushMicrotasks();
			assert.equal(harness.refreshCalls, 1);
			assert.equal(host.querySelector('.device-login .unsynced-exit-confirm'), null);
			const enableHostBtn = host.querySelector('.device-login button.secondary')!;
			assert.equal(enableHostBtn.textContent?.trim(), 'Use selected connection for this host');
			assert.equal(doc.activeElement === enableHostBtn, true);
		} finally {
			(globalThis as any).fetch = prevFetch;
			await unmount(instance);
		}
	})
);

test(
	'RecipeDetail ToggleButton handoff moves focus to adjacent detail-tag-option or #recipe-detail-tag-query when recipe-only tags unmount',
	withMockDOM(async (doc) => {
		const detailRoot = doc.el('div');
		doc.body.append(detailRoot);

		const sampleRecipe: Recipe = {
			id: 'tag-handoff-detail',
			title: 'Herb Flatbread',
			description: 'Quick skillet bread.',
			image: '/covers/flatbread.jpg',
			time: 20,
			servings: 4,
			difficulty: 'Easy',
			cuisine: 'Mediterranean',
			saved: true,
			tags: ['rare-one', 'rare-two'],
			ingredients: [{ name: 'Flour', quantity: 200, unit: 'g' }],
			steps: ['Mix and cook.'],
			nutrition: {
				calories: 220,
				fat: 4,
				saturatedFat: 1,
				sodium: 300,
				carbs: 38,
				fiber: 2,
				sugar: 1,
				protein: 7
			}
		};

		const detailProps = svelteInternalClient.proxy({
			recipe: sampleRecipe,
			householdTags: [] as string[],
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			onUpdateTags: (nextTags: string[]) => {
				detailProps.recipe = { ...detailProps.recipe, tags: nextTags };
			},
			busy: false,
			completedSteps: [] as number[]
		});

		const instance = mount(RecipeDetail, {
			target: detailRoot as unknown as Element,
			props: detailProps
		});

		try {
			flushSync();
			await flushMicrotasks();

			const editTagsBtn = detailRoot.querySelector('.edit-recipe-tags-button')!;
			editTagsBtn.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			await flushMicrotasks();

			const options = detailRoot.querySelectorAll('.detail-tag-option');
			assert.equal(options.length, 2);
			const firstOption = options[0];
			const secondOption = options[1];

			// Removing first recipe-only tag hands focus to the adjacent tag option
			firstOption.focus();
			assert.equal(
				doc.activeElement === firstOption,
				true,
				`firstOption.focus failed: connected=${firstOption.isConnected} disabled=${firstOption.disabled} attrDisabled=${firstOption.getAttribute('disabled')} inertOrHidden=${Boolean(firstOption.closest('[inert], [hidden]'))}`
			);
			firstOption.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			await flushMicrotasks();
			assert.equal(
				doc.activeElement === secondOption,
				true,
				`expected secondOption, got ${doc.activeElement?.tagName}#${doc.activeElement?.id}.${doc.activeElement?.className} (firstConnected=${firstOption.isConnected}, secondConnected=${secondOption.isConnected})`
			);

			// Removing the last remaining recipe-only tag falls back to #recipe-detail-tag-query
			secondOption.dispatchEvent({ type: 'click', bubbles: true });
			flushSync();
			await flushMicrotasks();
			const queryInput = detailRoot.querySelector('#recipe-detail-tag-query')!;
			assert.equal(doc.activeElement === queryInput, true);
		} finally {
			await unmount(instance);
		}
	})
);

test(
	'focusHandoff keeps focus off document.body for draft-tag-chip groups and batch-select-visible',
	withMockDOM(async (doc) => {
		const main = doc.el('main', { id: 'kitchen-content', tabindex: '-1' });

		// 1. Draft tag chips group (matching RecipeEditor / RecipeImport options)
		const field = doc.el('div', { class: 'field' });
		const tagsInput = doc.el('input', { id: 'editor-tags' });
		const assist = doc.el('div', { class: 'draft-tag-assist' });
		const chipsGroup = doc.el('div', { class: 'draft-tag-chips' });
		const chipA = doc.el('button', { class: 'draft-tag-chip applied', type: 'button' });
		const chipB = doc.el('button', { class: 'draft-tag-chip applied', type: 'button' });
		chipsGroup.append(chipA, chipB);
		assist.append(chipsGroup);
		field.append(tagsInput, assist);

		// 2. Batch actions bar (matching +page.svelte .batch-select-visible options)
		const batchActions = doc.el('div', { class: 'batch-recipe-actions' });
		const selectVisibleBtn = doc.el('button', {
			class: 'text-button batch-select-visible',
			type: 'button'
		});
		const editTagsBtn = doc.el('button', {
			class: 'secondary batch-edit-tags-button',
			type: 'button'
		});
		const cancelSelectionBtn = doc.el('button', {
			class: 'text-button batch-cancel-selection',
			type: 'button'
		});
		batchActions.append(selectVisibleBtn, editTagsBtn, cancelSelectionBtn);

		main.append(field, batchActions);
		doc.body.append(main);

		const handoffA = focusHandoff(chipA as unknown as HTMLElement, {
			row: '.draft-tag-chip',
			target: '.draft-tag-chip',
			within: '.draft-tag-assist',
			fallback: '#editor-tags'
		});
		const handoffB = focusHandoff(chipB as unknown as HTMLElement, {
			row: '.draft-tag-chip',
			target: '.draft-tag-chip',
			within: '.draft-tag-assist',
			fallback: '#editor-tags'
		});
		const handoffSelectVisible = focusHandoff(selectVisibleBtn as unknown as HTMLElement, {
			within: '.batch-recipe-actions',
			target: '.batch-edit-tags-button',
			fallback: '.batch-cancel-selection'
		});

		// Removing chipA moves focus to neighbor chipB
		chipA.focus();
		chipA.dispatchEvent({ type: 'click', bubbles: true });
		chipA.remove();
		handoffA.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, chipB);

		// Removing last chipB falls back to #editor-tags
		chipB.dispatchEvent({ type: 'click', bubbles: true });
		chipB.remove();
		handoffB.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, tagsInput);

		// Unmounting .batch-select-visible moves focus to .batch-edit-tags-button
		selectVisibleBtn.focus();
		selectVisibleBtn.dispatchEvent({ type: 'click', bubbles: true });
		selectVisibleBtn.remove();
		handoffSelectVisible.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, editTagsBtn);
	})
);

test(
	'focusHandoff keeps focus off document.body for .batch-drop-hidden and .batch-clear-changes',
	withMockDOM(async (doc) => {
		const main = doc.el('main', { id: 'kitchen-content', tabindex: '-1' });

		// 1. Batch actions bar with .batch-drop-hidden -> .batch-edit-tags-button or fallback .batch-cancel-selection
		const batchActions = doc.el('div', { class: 'batch-recipe-actions' });
		const dropHiddenBtn = doc.el('button', {
			class: 'text-button batch-drop-hidden',
			type: 'button'
		});
		const editTagsBtn = doc.el('button', {
			class: 'secondary batch-edit-tags-button',
			type: 'button'
		});
		const cancelSelectionBtn = doc.el('button', {
			class: 'text-button batch-cancel-selection',
			type: 'button'
		});
		batchActions.append(dropHiddenBtn, editTagsBtn, cancelSelectionBtn);

		// 2. Batch tag popover with .batch-clear-changes -> #batch-tag-search or fallback .batch-tag-chip
		const popover = doc.el('div', { id: 'batch-tag-popover', class: 'batch-tag-popover' });
		const searchInput = doc.el('input', { id: 'batch-tag-search', type: 'text' });
		const tagChip = doc.el('button', { class: 'batch-tag-chip', type: 'button' });
		const clearChangesBtn = doc.el('button', {
			class: 'text-button batch-clear-changes',
			type: 'button'
		});
		popover.append(searchInput, tagChip, clearChangesBtn);

		main.append(batchActions, popover);
		doc.body.append(main);

		const handoffDropEnabled = focusHandoff(dropHiddenBtn as unknown as HTMLElement, {
			within: '.batch-recipe-actions',
			target: '.batch-edit-tags-button',
			fallback: '.batch-cancel-selection'
		});
		dropHiddenBtn.focus();
		dropHiddenBtn.dispatchEvent({ type: 'click', bubbles: true });
		dropHiddenBtn.remove();
		handoffDropEnabled.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, editTagsBtn);

		// When dropping hidden recipes leaves zero selected recipes, Edit tags is disabled -> falls back to Cancel selection
		const dropHiddenBtnEmpty = doc.el('button', {
			class: 'text-button batch-drop-hidden',
			type: 'button'
		});
		batchActions.append(dropHiddenBtnEmpty);
		const handoffDropDisabled = focusHandoff(dropHiddenBtnEmpty as unknown as HTMLElement, {
			within: '.batch-recipe-actions',
			target: '.batch-edit-tags-button',
			fallback: '.batch-cancel-selection'
		});
		dropHiddenBtnEmpty.focus();
		dropHiddenBtnEmpty.dispatchEvent({ type: 'click', bubbles: true });
		editTagsBtn.disabled = true;
		dropHiddenBtnEmpty.remove();
		handoffDropDisabled.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, cancelSelectionBtn);

		// Clearing pending changes inside #batch-tag-popover hands focus to #batch-tag-search
		const handoffClearToSearch = focusHandoff(clearChangesBtn as unknown as HTMLElement, {
			within: '#batch-tag-popover',
			target: '#batch-tag-search',
			fallback: '.batch-tag-chip'
		});
		clearChangesBtn.focus();
		clearChangesBtn.dispatchEvent({ type: 'click', bubbles: true });
		clearChangesBtn.remove();
		handoffClearToSearch.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, searchInput);

		// If #batch-tag-search is disabled/unavailable, fallback focuses .batch-tag-chip
		const clearChangesBtnFallback = doc.el('button', {
			class: 'text-button batch-clear-changes',
			type: 'button'
		});
		popover.append(clearChangesBtnFallback);
		const handoffClearToChip = focusHandoff(clearChangesBtnFallback as unknown as HTMLElement, {
			within: '#batch-tag-popover',
			target: '#batch-tag-search',
			fallback: '.batch-tag-chip'
		});
		clearChangesBtnFallback.focus();
		clearChangesBtnFallback.dispatchEvent({ type: 'click', bubbles: true });
		searchInput.disabled = true;
		clearChangesBtnFallback.remove();
		handoffClearToChip.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement, tagChip);
	})
);

test(
	'batch selection focus fallback and hidden-warning Drop hidden handoff stay off document.body',
	withMockDOM(async (doc) => {
		const main = doc.el('main', { id: 'kitchen-content', tabindex: '-1' });
		const recipeSection = doc.el('section', { class: 'recipe-section' });
		const recipeActions = doc.el('div', { class: 'recipe-actions' });
		const selectRecipesBtn = doc.el('button', {
			class: 'secondary select-recipes-button',
			type: 'button'
		});
		const headerNewRecipeBtn = doc.el('button', { class: 'secondary', type: 'button' });
		recipeActions.append(selectRecipesBtn, headerNewRecipeBtn);

		const batchBar = doc.el('div', { class: 'batch-recipe-bar' });
		const warningBanner = doc.el('div', { class: 'batch-hidden-warning', role: 'status' });
		const dropHiddenBtn = doc.el('button', {
			class: 'text-button batch-drop-hidden',
			type: 'button'
		});
		warningBanner.append(dropHiddenBtn);

		const batchActions = doc.el('div', { class: 'batch-recipe-actions' });
		const editTagsBtn = doc.el('button', {
			class: 'secondary batch-edit-tags-button',
			type: 'button'
		});
		const cancelSelectionBtn = doc.el('button', {
			class: 'text-button batch-cancel-selection',
			type: 'button'
		});
		batchActions.append(editTagsBtn, cancelSelectionBtn);
		batchBar.append(warningBanner, batchActions);

		const emptyState = doc.el('div', { class: 'empty-state' });
		const emptyNewRecipeBtn = doc.el('button', { class: 'secondary', type: 'button' });
		emptyState.append(emptyNewRecipeBtn);

		recipeSection.append(recipeActions, batchBar, emptyState);
		main.append(recipeSection);
		doc.body.append(main);

		// 1. Drop hidden inside .batch-hidden-warning hands focus within .batch-recipe-bar
		const handoffDrop = focusHandoff(dropHiddenBtn as unknown as HTMLElement, {
			within: '.batch-recipe-bar',
			target: '.batch-edit-tags-button',
			fallback: '.batch-cancel-selection'
		});
		dropHiddenBtn.focus();
		dropHiddenBtn.dispatchEvent({ type: 'click', bubbles: true });
		warningBanner.remove();
		handoffDrop.destroy();
		await flushMicrotasks();
		assert.equal(doc.activeElement === editTagsBtn, true);

		// 2. When selectRecipesButton is still connected, restore focus to it
		assert.equal(focusMod.isFocusableElement(selectRecipesBtn as unknown as Element), true);
		selectRecipesBtn.focus();
		assert.equal(doc.activeElement === selectRecipesBtn, true);

		// 3. When selectRecipesButton unmounts (emptying Saved), fall back in order:
		// .empty-state button -> .recipe-actions button -> #kitchen-content
		selectRecipesBtn.remove();
		assert.equal(focusMod.isFocusableElement(selectRecipesBtn as unknown as Element), false);
		const fallbackSelectors = ['.empty-state button', '.recipe-actions button', '#kitchen-content'];
		focusMod.focusFirstMatching(fallbackSelectors, doc as unknown as Document);
		assert.equal(doc.activeElement === emptyNewRecipeBtn, true);

		emptyState.remove();
		focusMod.focusFirstMatching(fallbackSelectors, doc as unknown as Document);
		assert.equal(doc.activeElement === headerNewRecipeBtn, true);

		headerNewRecipeBtn.disabled = true;
		focusMod.focusFirstMatching(fallbackSelectors, doc as unknown as Document);
		assert.equal(doc.activeElement === main, true);
	})
);

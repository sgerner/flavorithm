import assert from 'node:assert/strict';

export type HtmlElement = {
	tag: string;
	attrs: Map<string, string>;
	children: Array<HtmlElement | string>;
	parent: HtmlElement | null;
};

export const VOID_TAGS = new Set([
	'area',
	'base',
	'br',
	'col',
	'embed',
	'hr',
	'img',
	'input',
	'link',
	'meta',
	'param',
	'source',
	'track',
	'wbr'
]);

const HTML_ENTITIES: Record<string, string> = {
	'&quot;': '"',
	'&apos;': "'",
	'&#39;': "'",
	'&#x27;': "'",
	'&lt;': '<',
	'&gt;': '>',
	'&amp;': '&'
};

export function decodeEntities(text: string): string {
	return text.replace(/&(?:quot|apos|#39|#x27|lt|gt|amp);/gi, (entity) => {
		return HTML_ENTITIES[entity.toLowerCase()] ?? entity;
	});
}

function isAsciiWhitespace(ch: string): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isAsciiAlpha(ch: string): boolean {
	return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isTagNameChar(ch: string): boolean {
	return isAsciiAlpha(ch) || (ch >= '0' && ch <= '9') || ch === '-' || ch === '_' || ch === ':';
}

export function parseHtml(html: string): HtmlElement {
	const root: HtmlElement = { tag: '#document', attrs: new Map(), children: [], parent: null };
	const stack: HtmlElement[] = [root];
	let pos = 0;

	while (pos < html.length) {
		const lt = html.indexOf('<', pos);
		if (lt === -1) {
			const tail = decodeEntities(html.slice(pos));
			if (tail) stack[stack.length - 1]!.children.push(tail);
			break;
		}

		if (lt > pos) {
			const text = decodeEntities(html.slice(pos, lt));
			if (text) stack[stack.length - 1]!.children.push(text);
		}

		if (html.startsWith('<!--', lt)) {
			const commentEnd = html.indexOf('-->', lt + 4);
			pos = commentEnd === -1 ? html.length : commentEnd + 3;
			continue;
		}

		if (html[lt + 1] === '/') {
			const gt = html.indexOf('>', lt + 2);
			if (gt === -1) break;
			const closeTag = html
				.slice(lt + 2, gt)
				.trim()
				.toLowerCase();
			for (let idx = stack.length - 1; idx > 0; idx -= 1) {
				if (stack[idx]!.tag === closeTag) {
					stack.length = idx;
					break;
				}
			}
			pos = gt + 1;
			continue;
		}

		const firstTagChar = html[lt + 1] ?? '';
		if (!isAsciiAlpha(firstTagChar)) {
			stack[stack.length - 1]!.children.push('<');
			pos = lt + 1;
			continue;
		}

		let cursor = lt + 2;
		while (cursor < html.length && isTagNameChar(html[cursor]!)) {
			cursor += 1;
		}
		const tag = html.slice(lt + 1, cursor).toLowerCase();
		const attrs = new Map<string, string>();
		let selfClosing = VOID_TAGS.has(tag);

		while (cursor < html.length) {
			while (cursor < html.length && isAsciiWhitespace(html[cursor]!)) {
				cursor += 1;
			}
			if (cursor >= html.length) break;

			const ch = html[cursor]!;
			if (ch === '>') {
				cursor += 1;
				break;
			}
			if (ch === '/' && html[cursor + 1] === '>') {
				selfClosing = true;
				cursor += 2;
				break;
			}
			if (ch === '/') {
				cursor += 1;
				continue;
			}

			const nameStart = cursor;
			while (cursor < html.length) {
				const c = html[cursor]!;
				if (isAsciiWhitespace(c) || c === '=' || c === '>' || c === '/') break;
				cursor += 1;
			}
			const attrName = html.slice(nameStart, cursor).toLowerCase();
			while (cursor < html.length && isAsciiWhitespace(html[cursor]!)) {
				cursor += 1;
			}

			let attrValue = '';
			if (html[cursor] === '=') {
				cursor += 1;
				while (cursor < html.length && isAsciiWhitespace(html[cursor]!)) {
					cursor += 1;
				}
				const quote = html[cursor];
				if (quote === '"' || quote === "'") {
					cursor += 1;
					const valStart = cursor;
					const closeQuote = html.indexOf(quote, cursor);
					if (closeQuote === -1) {
						attrValue = html.slice(valStart);
						cursor = html.length;
					} else {
						attrValue = html.slice(valStart, closeQuote);
						cursor = closeQuote + 1;
					}
				} else {
					const valStart = cursor;
					while (cursor < html.length) {
						const c = html[cursor]!;
						if (isAsciiWhitespace(c) || c === '>' || (c === '/' && html[cursor + 1] === '>')) {
							break;
						}
						cursor += 1;
					}
					attrValue = html.slice(valStart, cursor);
				}
			}

			if (attrName) {
				attrs.set(attrName, decodeEntities(attrValue));
			}
		}

		const parent = stack[stack.length - 1]!;
		const element: HtmlElement = {
			tag,
			attrs,
			children: [],
			parent
		};
		parent.children.push(element);
		if (!selfClosing) stack.push(element);
		pos = cursor;
	}

	return root;
}

export function hasClass(el: HtmlElement, className: string): boolean {
	return (el.attrs.get('class') ?? '').split(/\s+/).includes(className);
}

export function hasAncestorClass(el: HtmlElement, className: string): boolean {
	let cur = el.parent;
	while (cur) {
		if (hasClass(cur, className)) return true;
		cur = cur.parent;
	}
	return false;
}

export function queryAll(
	node: HtmlElement,
	predicate: (el: HtmlElement) => boolean,
	results: HtmlElement[] = []
): HtmlElement[] {
	for (const child of node.children) {
		if (typeof child === 'string') continue;
		if (predicate(child)) results.push(child);
		queryAll(child, predicate, results);
	}
	return results;
}

export function buildIdMap(doc: HtmlElement): Map<string, HtmlElement> {
	const idMap = new Map<string, HtmlElement>();
	for (const el of queryAll(doc, (candidate) => candidate.attrs.has('id'))) {
		idMap.set(el.attrs.get('id')!, el);
	}
	return idMap;
}

export function assertUniqueIds(doc: HtmlElement, contextLabel?: string): Map<string, HtmlElement> {
	const prefix = contextLabel ? `${contextLabel}: ` : '';
	const idMap = new Map<string, HtmlElement>();
	for (const el of queryAll(doc, (candidate) => candidate.attrs.has('id'))) {
		const id = el.attrs.get('id')!;
		assert.notEqual(id.trim(), '', `${prefix}expected non-empty id on <${el.tag}>`);
		assert.equal(idMap.has(id), false, `${prefix}duplicate DOM id "${id}" rendered`);
		idMap.set(id, el);
	}
	return idMap;
}

export type CollectTextOptions = {
	skipAriaHidden?: boolean;
	skipVisuallyHidden?: boolean;
	includeImgAlt?: boolean;
};

export function collectText(node: HtmlElement, options: CollectTextOptions = {}): string {
	const { skipAriaHidden = false, skipVisuallyHidden = false, includeImgAlt = false } = options;
	if (skipAriaHidden && node.attrs.get('aria-hidden') === 'true') return '';
	if (skipVisuallyHidden && hasClass(node, 'visually-hidden')) return ' ';
	if (node.tag === 'img') {
		return includeImgAlt ? (node.attrs.get('alt') ?? '') : '';
	}
	let out = '';
	for (const child of node.children) {
		out += typeof child === 'string' ? child : collectText(child, options);
	}
	return out;
}

export function accessibleText(el: HtmlElement): string {
	return collectText(el, {
		skipAriaHidden: true,
		skipVisuallyHidden: false,
		includeImgAlt: true
	})
		.replace(/\s+/g, ' ')
		.trim();
}

export function visibleText(el: HtmlElement, options: { skipAriaHidden?: boolean } = {}): string {
	return collectText(el, {
		skipAriaHidden: options.skipAriaHidden ?? false,
		skipVisuallyHidden: true,
		includeImgAlt: false
	})
		.replace(/\s+/g, ' ')
		.trim();
}

export function accessibleName(el: HtmlElement, idMap: Map<string, HtmlElement>): string {
	const labelledBy = el.attrs.get('aria-labelledby');
	if (labelledBy !== undefined) {
		const parts = labelledBy
			.split(/\s+/)
			.filter(Boolean)
			.map((id) => {
				const target = idMap.get(id);
				assert.ok(target, `aria-labelledby target "${id}" must exist in rendered DOM`);
				return accessibleText(target);
			});
		return parts.join(' ').replace(/\s+/g, ' ').trim();
	}
	const ariaLabel = el.attrs.get('aria-label');
	if (ariaLabel !== undefined && ariaLabel.trim() !== '') {
		return ariaLabel.replace(/\s+/g, ' ').trim();
	}
	return accessibleText(el);
}

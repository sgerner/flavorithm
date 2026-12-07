import fs from 'node:fs';
import path from 'node:path';

export interface CssRuleBlock {
	media: string | null;
	selector: string;
	body: string;
	line: number;
}

export interface CssDeclaration {
	prop: string;
	value: string;
	line: number;
}

export interface CssRule {
	media: string | null;
	selector: string;
	declarations: Map<string, string>;
	line: number;
}

export interface ExtractCssRuleBlocksOptions {
	expandSelectors?: boolean;
}

export interface ParseCssDeclarationsOptions {
	normalizeParenWhitespace?: boolean;
}

export interface ParseCssRulesOptions {
	expandSelectors?: boolean;
	normalizeParenWhitespace?: boolean;
}

const RULE_BODY_START_LINE = new WeakMap<object, number>();

function isAsciiWhitespace(ch: string): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

export function lineNumberAt(source: string, offset: number): number {
	let line = 1;
	const end = Math.min(Math.max(0, offset), source.length);
	for (let i = 0; i < end; i++) {
		if (source.charCodeAt(i) === 10) line++;
	}
	return line;
}

function createLineLookup(source: string): (offset: number) => number {
	const newlines: number[] = [];
	for (let i = 0; i < source.length; i++) {
		if (source.charCodeAt(i) === 10) newlines.push(i);
	}
	return (offset: number): number => {
		const target = Math.min(Math.max(0, offset), source.length);
		let lo = 0;
		let hi = newlines.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (newlines[mid]! < target) lo = mid + 1;
			else hi = mid;
		}
		return lo + 1;
	};
}

export function stripCssComments(css: string): string {
	if (css.indexOf('/*') === -1) return css;

	let out = '';
	let chunkStart = 0;
	let i = 0;
	while (i < css.length) {
		const ch = css[i]!;
		if (ch === "'" || ch === '"') {
			const quote = ch;
			i++;
			while (i < css.length) {
				if (css[i] === '\\') {
					i = Math.min(i + 2, css.length);
					continue;
				}
				if (css[i] === quote) {
					i++;
					break;
				}
				i++;
			}
			continue;
		}
		if (ch === '/' && css[i + 1] === '*') {
			if (i > chunkStart) {
				out += css.slice(chunkStart, i);
			}
			const end = css.indexOf('*/', i + 2);
			const limit = end === -1 ? css.length : end + 2;
			let lineStart = i;
			while (true) {
				const nl = css.indexOf('\n', lineStart);
				if (nl === -1 || nl >= limit) {
					out += ' '.repeat(limit - lineStart);
					break;
				}
				out += ' '.repeat(nl - lineStart) + '\n';
				lineStart = nl + 1;
			}
			i = limit;
			chunkStart = limit;
			continue;
		}
		i++;
	}
	if (chunkStart < css.length) {
		out += css.slice(chunkStart);
	}
	return out;
}

export function splitTopLevelSelectors(selectorList: string): string[] {
	const cleaned = stripCssComments(selectorList);
	if (cleaned.indexOf(',') === -1) {
		const single = cleaned.trim().replace(/\s+/g, ' ');
		return single ? [single] : [];
	}

	const selectors: string[] = [];
	let start = 0;
	let parenDepth = 0;
	let bracketDepth = 0;
	let quote: string | null = null;

	for (let i = 0; i < cleaned.length; i++) {
		const ch = cleaned[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
		} else if (ch === '(') {
			parenDepth++;
		} else if (ch === ')' && parenDepth > 0) {
			parenDepth--;
		} else if (ch === '[') {
			bracketDepth++;
		} else if (ch === ']' && bracketDepth > 0) {
			bracketDepth--;
		} else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
			const part = cleaned.slice(start, i).trim().replace(/\s+/g, ' ');
			if (part) selectors.push(part);
			start = i + 1;
		}
	}

	const tail = cleaned.slice(start).trim().replace(/\s+/g, ' ');
	if (tail) selectors.push(tail);
	return selectors;
}

function isMediaPrelude(prelude: string): boolean {
	const lower = prelude.toLowerCase();
	return lower === '@media' || lower.startsWith('@media ') || lower.startsWith('@media(');
}

export function extractCssRuleBlocks(
	css: string,
	options: ExtractCssRuleBlocksOptions = {}
): CssRuleBlock[] {
	const { expandSelectors = false } = options;
	const stripped = stripCssComments(css);
	const lineAt = createLineLookup(stripped);
	const rules: CssRuleBlock[] = [];

	function walk(startOffset: number, endOffset: number, media: string | null): void {
		let i = startOffset;
		while (i < endOffset) {
			while (i < endOffset && stripped.charCodeAt(i) <= 32) i++;
			if (i >= endOffset) break;

			let openIdx = -1;
			let semiIdx = -1;
			let quote: string | null = null;
			let parenDepth = 0;

			for (let cursor = i; cursor < endOffset; cursor++) {
				const ch = stripped[cursor]!;
				if (quote !== null) {
					if (ch === '\\') cursor++;
					else if (ch === quote) quote = null;
					continue;
				}
				if (ch === "'" || ch === '"') {
					quote = ch;
				} else if (ch === '(') {
					parenDepth++;
				} else if (ch === ')' && parenDepth > 0) {
					parenDepth--;
				} else if (ch === ';' && parenDepth === 0) {
					semiIdx = cursor;
					break;
				} else if (ch === '{') {
					openIdx = cursor;
					break;
				}
			}

			if (semiIdx !== -1) {
				i = semiIdx + 1;
				continue;
			}
			if (openIdx === -1) break;

			const prelude = stripped.slice(i, openIdx).trim().replace(/\s+/g, ' ');
			let depth = 1;
			let j = openIdx + 1;
			let bodyQuote: string | null = null;
			while (j < endOffset && depth > 0) {
				const ch = stripped[j]!;
				if (bodyQuote !== null) {
					if (ch === '\\') {
						j = Math.min(j + 2, endOffset);
						continue;
					}
					if (ch === bodyQuote) {
						bodyQuote = null;
					}
					j++;
					continue;
				}
				if (ch === "'" || ch === '"') {
					bodyQuote = ch;
				} else if (ch === '{') {
					depth++;
				} else if (ch === '}') {
					depth--;
				}
				j++;
			}

			const closeIdx = depth === 0 ? j - 1 : endOffset;
			if (isMediaPrelude(prelude)) {
				walk(openIdx + 1, closeIdx, prelude);
			} else if (!prelude.startsWith('@') && prelude.length > 0) {
				const ruleLine = lineAt(i);
				const bodyStartLine = lineAt(openIdx + 1);
				const body = stripped.slice(openIdx + 1, closeIdx);
				if (expandSelectors) {
					for (const selector of splitTopLevelSelectors(prelude)) {
						const block: CssRuleBlock = {
							media,
							selector,
							body,
							line: ruleLine
						};
						RULE_BODY_START_LINE.set(block, bodyStartLine);
						rules.push(block);
					}
				} else {
					const block: CssRuleBlock = {
						media,
						selector: prelude,
						body,
						line: ruleLine
					};
					RULE_BODY_START_LINE.set(block, bodyStartLine);
					rules.push(block);
				}
			}
			i = j;
		}
	}

	walk(0, stripped.length, null);
	return rules;
}

function findTopLevelColon(segment: string): number {
	let quote: string | null = null;
	let parenDepth = 0;
	for (let i = 0; i < segment.length; i++) {
		const ch = segment[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
		} else if (ch === '(') {
			parenDepth++;
		} else if (ch === ')' && parenDepth > 0) {
			parenDepth--;
		} else if (ch === ':' && parenDepth === 0) {
			return i;
		}
	}
	return -1;
}

export function parseCssDeclarations(
	input: string | Pick<CssRuleBlock, 'body' | 'line'>,
	options: ParseCssDeclarationsOptions = {}
): CssDeclaration[] {
	const { normalizeParenWhitespace = false } = options;
	const rawBody = typeof input === 'string' ? input : input.body;
	const baseLine = typeof input === 'string' ? 1 : (RULE_BODY_START_LINE.get(input) ?? input.line);
	const body = stripCssComments(rawBody);
	const lineAt =
		body.length > 256 ? createLineLookup(body) : (offset: number) => lineNumberAt(body, offset);
	const decls: CssDeclaration[] = [];

	let segStart = 0;
	let quote: string | null = null;
	let parenDepth = 0;

	for (let i = 0; i <= body.length; i++) {
		const atEnd = i === body.length;
		if (!atEnd) {
			const ch = body[i]!;
			if (quote !== null) {
				if (ch === '\\') i++;
				else if (ch === quote) quote = null;
				continue;
			}
			if (ch === "'" || ch === '"') {
				quote = ch;
				continue;
			}
			if (ch === '(') {
				parenDepth++;
				continue;
			}
			if (ch === ')' && parenDepth > 0) {
				parenDepth--;
				continue;
			}
			if (ch !== ';' || parenDepth !== 0) {
				continue;
			}
		}

		const segment = body.slice(segStart, i);
		const colonIdx = findTopLevelColon(segment);
		if (colonIdx !== -1) {
			const rawProp = segment.slice(0, colonIdx);
			const prop = rawProp.trim();
			if (prop) {
				let value = segment
					.slice(colonIdx + 1)
					.trim()
					.replace(/\s+/g, ' ');
				if (normalizeParenWhitespace) {
					value = value.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
				}
				const leadingWs = rawProp.search(/\S/);
				const offsetInBody = segStart + (leadingWs === -1 ? 0 : leadingWs);
				const line = baseLine + lineAt(offsetInBody) - 1;
				decls.push({ prop, value, line });
			}
		}
		segStart = i + 1;
	}

	return decls;
}

export function parseCssRules(css: string, options: ParseCssRulesOptions = {}): CssRule[] {
	const { expandSelectors = false, normalizeParenWhitespace = false } = options;
	return extractCssRuleBlocks(css, { expandSelectors }).map((block) => {
		const declarations = new Map<string, string>();
		for (const decl of parseCssDeclarations(block, { normalizeParenWhitespace })) {
			declarations.set(decl.prop, decl.value);
		}
		return {
			media: block.media,
			selector: block.selector,
			declarations,
			line: block.line
		};
	});
}

export function walkSourceFiles(dir: string, extensions: readonly string[]): string[] {
	const files: string[] = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			files.push(...walkSourceFiles(fullPath, extensions));
		} else if (extensions.some((ext) => entry.name.endsWith(ext))) {
			files.push(fullPath);
		}
	}
	return files.sort();
}

export function extractSvelteStyleBlocks(source: string): string[] {
	const blocks: string[] = [];
	let pos = 0;

	while (pos < source.length) {
		const openStart = source.indexOf('<style', pos);
		if (openStart === -1) break;

		const afterName = source[openStart + 6];
		if (afterName !== '>' && afterName !== '/' && !isAsciiWhitespace(afterName ?? '')) {
			pos = openStart + 6;
			continue;
		}

		let cursor = openStart + 6;
		let openEnd = -1;
		let selfClosing = false;
		let quote: string | null = null;

		while (cursor < source.length) {
			const ch = source[cursor]!;
			if (quote !== null) {
				if (ch === quote) quote = null;
				cursor++;
				continue;
			}
			if (ch === "'" || ch === '"') {
				quote = ch;
				cursor++;
				continue;
			}
			if (ch === '/' && source[cursor + 1] === '>') {
				selfClosing = true;
				openEnd = cursor + 1;
				break;
			}
			if (ch === '>') {
				openEnd = cursor;
				break;
			}
			cursor++;
		}

		if (openEnd === -1) break;
		if (selfClosing) {
			pos = openEnd + 1;
			continue;
		}

		let searchFrom = openEnd + 1;
		let closeStart = -1;
		let closeEnd = -1;

		while (searchFrom < source.length) {
			const candidate = source.indexOf('</style', searchFrom);
			if (candidate === -1) break;
			let closeCursor = candidate + 7;
			while (closeCursor < source.length && isAsciiWhitespace(source[closeCursor]!)) {
				closeCursor++;
			}
			if (source[closeCursor] === '>') {
				closeStart = candidate;
				closeEnd = closeCursor + 1;
				break;
			}
			searchFrom = candidate + 7;
		}

		if (closeStart === -1) break;
		blocks.push(source.slice(openEnd + 1, closeStart));
		pos = closeEnd;
	}

	return blocks;
}

export function extractSvelteStyle(source: string): string {
	return extractSvelteStyleBlocks(source).join('\n');
}

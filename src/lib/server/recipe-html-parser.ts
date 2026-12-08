export const MAX_META_TEXT_ATTRIBUTE_LENGTH = 40_000;
export const MAX_WEBPAGE_RECIPE_TEXT_LENGTH = 20_000;

const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'title', 'textarea']);
const HIDDEN_TEXT_ELEMENTS = new Set([
	'head',
	'script',
	'style',
	'title',
	'textarea',
	'template',
	'noscript',
	'svg',
	'nav',
	'header',
	'footer'
]);
const HTML_BLOCK_ELEMENTS = new Set([
	'p',
	'div',
	'li',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'section',
	'article',
	'br',
	'tr'
]);
const HTML_VOID_ELEMENTS = new Set([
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
const MICRODATA_IGNORED_ELEMENTS = new Set(['script', 'style', 'template', 'noscript', 'svg']);
const LIST_CONTAINER_ELEMENTS = new Set(['ul', 'ol', 'menu']);
const OPEN_GRAPH_IMAGE_META_KEYS = new Set(['og:image', 'og:image:secure_url', 'og:image:url']);
const TWITTER_IMAGE_META_KEYS = new Set([
	'twitter:image',
	'twitter:image:src',
	'twitter:image:url'
]);
const MICRODATA_NUTRITION_PROP_NAMES = new Set([
	'calories',
	'fatContent',
	'saturatedFatContent',
	'sodiumContent',
	'carbohydrateContent',
	'fiberContent',
	'sugarContent',
	'proteinContent'
]);

export type ParsedRecipeHtml = {
	sourceUrl: string;
	metaImage: string;
	metaTitle: string;
	metaCaption: string;
	siteName: string;
	pageTitles: string[];
	jsonLdRecords: unknown[];
	microdataRecipeCandidates: Record<string, unknown>[];
	bodyText: string;
};

export type RecipeHtmlParserOptions = {
	selectedUrl: URL;
	validateCanonicalUrl: (value: string) => URL;
	requireSameOriginCanonical: boolean;
	validateHttpsUrl: (value: string, maxLength?: number) => string | undefined;
	onJsonLdParse?: () => void;
	onRawTextCollectorFlush?: (collector: 'jsonLd' | 'title', partCount: number) => void;
};

export type RecipeHtmlStreamParser = {
	write(chunk: string): void;
	end(): ParsedRecipeHtml;
};

type HtmlTextBuffer = {
	parts: string[];
	length: number;
	pendingSpace: boolean;
	newlineCount: number;
};

type RawTextCollector = {
	parts: string[];
	pendingParts: string[];
};

const RAW_TEXT_PARTS_PER_BATCH = 256;

function createRawTextCollector(): RawTextCollector {
	return { parts: [], pendingParts: [] };
}

function appendRawTextPart(
	collector: RawTextCollector,
	text: string,
	name: 'jsonLd' | 'title',
	onFlush?: (collector: 'jsonLd' | 'title', partCount: number) => void
): void {
	collector.pendingParts.push(text);
	if (collector.pendingParts.length < RAW_TEXT_PARTS_PER_BATCH) return;
	const partCount = collector.pendingParts.length;
	collector.parts.push(collector.pendingParts.join(''));
	collector.pendingParts.length = 0;
	onFlush?.(name, partCount);
}

function takeRawText(collector: RawTextCollector): string {
	if (collector.pendingParts.length > 0) {
		collector.parts.push(collector.pendingParts.join(''));
	}
	const rawText = collector.parts.join('');
	collector.parts.length = 0;
	collector.pendingParts.length = 0;
	return rawText;
}

type MicrodataScope = {
	record: Record<string, unknown>;
	textBuffer: HtmlTextBuffer;
	propNames: string[];
	parentScope?: MicrodataScope;
	parentListCapture?: MicrodataPropCapture;
};

type MicrodataPropCapture = {
	targetScope: MicrodataScope;
	propNames: string[];
	textBuffer: HtmlTextBuffer;
	nestedItems: unknown[];
};

type OpenMicrodataElement = {
	tag: string;
	scope?: MicrodataScope;
	propCapture?: MicrodataPropCapture;
};

function createHtmlTextBuffer(): HtmlTextBuffer {
	return {
		parts: [],
		length: 0,
		pendingSpace: false,
		newlineCount: 0
	};
}

function appendHtmlText(buffer: HtmlTextBuffer, text: string): void {
	if (buffer.length >= MAX_WEBPAGE_RECIPE_TEXT_LENGTH || !text) return;
	if (text === '\n') {
		buffer.pendingSpace = false;
		if (buffer.length > 0 && buffer.newlineCount < 2) {
			buffer.parts.push('\n');
			buffer.length += 1;
			buffer.newlineCount += 1;
		}
		return;
	}
	let runStart = -1;
	const textLen = text.length;
	let index = 0;
	for (; index < textLen && buffer.length < MAX_WEBPAGE_RECIPE_TEXT_LENGTH; index += 1) {
		const code = text.charCodeAt(index);
		if (code === 13) {
			if (runStart >= 0) {
				buffer.parts.push(text.slice(runStart, index));
				runStart = -1;
			}
			continue;
		}
		if (code === 10) {
			if (runStart >= 0) {
				buffer.parts.push(text.slice(runStart, index));
				runStart = -1;
			}
			buffer.pendingSpace = false;
			if (buffer.length > 0 && buffer.newlineCount < 2) {
				buffer.parts.push('\n');
				buffer.length += 1;
				buffer.newlineCount += 1;
			}
			continue;
		}
		if (code === 32 || code === 9 || code === 12) {
			if (runStart >= 0) {
				buffer.parts.push(text.slice(runStart, index));
				runStart = -1;
			}
			if (buffer.length > 0 && buffer.newlineCount === 0) {
				buffer.pendingSpace = true;
			}
			continue;
		}
		if (buffer.pendingSpace) {
			if (runStart >= 0) {
				buffer.parts.push(text.slice(runStart, index));
				runStart = -1;
			}
			buffer.parts.push(' ');
			buffer.length += 1;
			buffer.pendingSpace = false;
			if (buffer.length >= MAX_WEBPAGE_RECIPE_TEXT_LENGTH) break;
		}
		if (runStart < 0) runStart = index;
		buffer.length += 1;
		buffer.newlineCount = 0;
	}
	if (runStart >= 0) {
		buffer.parts.push(text.slice(runStart, index));
	}
}

function normalizeHtmlText(buffer: HtmlTextBuffer): string {
	return buffer.parts.join('').trim();
}

function selectPrimaryHtmlText(main: string, article: string, documentText: string): string {
	for (const candidate of [main, article]) {
		if (!candidate) continue;
		if (!isMinorHtmlContainerText(candidate, documentText)) return candidate;
	}
	return documentText;
}

function isMinorHtmlContainerText(candidate: string, documentText: string): boolean {
	if (candidate.length >= 200) return false;
	const candidateReadable = countReadableCharacters(candidate);
	const documentReadable = countReadableCharacters(documentText);
	return documentReadable >= candidateReadable * 2 && documentReadable - candidateReadable >= 40;
}

function countReadableCharacters(text: string): number {
	let count = 0;
	for (let index = 0; index < text.length; index += 1) {
		const code = text.charCodeAt(index);
		if (
			(code >= 48 && code <= 57) ||
			(code >= 65 && code <= 90) ||
			(code >= 97 && code <= 122) ||
			code >= 192
		) {
			count += 1;
		}
	}
	return count;
}

function isAsciiLetter(code: number): boolean {
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isHtmlNameCharacter(code: number): boolean {
	return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45 || code === 58;
}

function isHtmlWhitespace(code: number): boolean {
	return code === 9 || code === 10 || code === 12 || code === 13 || code === 32;
}

function isAnyWhitespaceCode(code: number): boolean {
	return (
		code === 9 ||
		code === 10 ||
		code === 11 ||
		code === 12 ||
		code === 13 ||
		code === 32 ||
		code === 160
	);
}

function asciiEqualsIgnoreCaseAt(text: string, offset: number, expected: string): boolean {
	if (offset + expected.length > text.length) return false;
	for (let index = 0; index < expected.length; index += 1) {
		let code = text.charCodeAt(offset + index);
		if (code >= 65 && code <= 90) code += 32;
		if (code !== expected.charCodeAt(index)) return false;
	}
	return true;
}

function containsAsciiIgnoreCaseInRange(
	text: string,
	start: number,
	end: number,
	expectedLower: string
): boolean {
	const needleLen = expectedLower.length;
	if (end - start < needleLen) return false;
	const firstLower = expectedLower.charCodeAt(0);
	const firstUpper = firstLower - 32;
	const limit = end - needleLen;
	for (let index = start; index <= limit; index += 1) {
		const code = text.charCodeAt(index);
		if (code !== firstLower && code !== firstUpper) continue;
		if (asciiEqualsIgnoreCaseAt(text, index, expectedLower)) return true;
	}
	return false;
}

function findHtmlTagEnd(html: string, start: number): number {
	let quote = 0;
	for (let index = start; index < html.length; index += 1) {
		const code = html.charCodeAt(index);
		if (quote) {
			if (code === quote) quote = 0;
		} else if (code === 34 || code === 39) quote = code;
		else if (code === 62) return index;
	}
	return -1;
}

function findRawTextClose(html: string, tag: string, start: number): number {
	const tagLen = tag.length;
	const maxIndex = html.length - tagLen - 3;
	let index = html.indexOf('</', start);
	while (index >= 0 && index <= maxIndex) {
		if (asciiEqualsIgnoreCaseAt(html, index + 2, tag)) {
			const afterName = html.charCodeAt(index + tagLen + 2);
			if (afterName === 62 || afterName === 47 || isHtmlWhitespace(afterName)) {
				return index;
			}
		}
		index = html.indexOf('</', index + 2);
	}
	return -1;
}

function decodeHtmlCodePoint(codePoint: number): string | undefined {
	try {
		return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
			? String.fromCodePoint(codePoint)
			: undefined;
	} catch {
		return undefined;
	}
}

export function decodeHtmlEntities(text: string): string {
	const firstAmp = text.indexOf('&');
	if (firstAmp < 0) return text;
	const parts: string[] = [];
	let buffer = '';
	const append = (value: string) => {
		let offset = 0;
		while (offset < value.length) {
			const capacity = 4096 - buffer.length;
			buffer += value.slice(offset, offset + capacity);
			offset += capacity;
			if (buffer.length === 4096) {
				parts.push(buffer);
				buffer = '';
			}
		}
	};

	let plainStart = 0;
	for (let index = firstAmp; index < text.length; index += 1) {
		if (text[index] !== '&') continue;
		let semicolon = index + 1;
		const limit = Math.min(text.length, index + 34);
		while (semicolon < limit && text[semicolon] !== ';') semicolon += 1;
		if (semicolon >= limit || text[semicolon] !== ';') continue;
		const entity = text.slice(index + 1, semicolon).toLowerCase();
		let decoded: string | undefined;
		if (entity === 'amp') decoded = '&';
		else if (entity === 'lt') decoded = '<';
		else if (entity === 'gt') decoded = '>';
		else if (entity === 'quot') decoded = '"';
		else if (entity === 'apos') decoded = "'";
		else if (entity === 'nbsp') decoded = ' ';
		else if (/^#x[\da-f]+$/i.test(entity)) {
			decoded = decodeHtmlCodePoint(Number.parseInt(entity.slice(2), 16));
		} else if (/^#\d+$/.test(entity)) {
			decoded = decodeHtmlCodePoint(Number.parseInt(entity.slice(1), 10));
		}
		append(text.slice(plainStart, index));
		append(decoded ?? text.slice(index, semicolon + 1));
		plainStart = semicolon + 1;
		index = semicolon;
	}
	append(text.slice(plainStart));
	if (buffer) parts.push(buffer);
	return parts.join('');
}

export function collapseSingleLineText(value: string): string {
	if (!value) return '';
	let out = '';
	let pendingSpace = false;
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (isAnyWhitespaceCode(code)) {
			if (out.length > 0) pendingSpace = true;
			continue;
		}
		if (pendingSpace) {
			out += ' ';
			pendingSpace = false;
		}
		out += value[index];
	}
	return out;
}

export function normalizeCaptionText(value: string): string {
	if (!value) return '';
	const parts: string[] = [];
	let length = 0;
	let pendingSpace = false;
	let newlineCount = 0;
	let chunk = '';

	for (let index = 0; index < value.length && length < MAX_WEBPAGE_RECIPE_TEXT_LENGTH; index += 1) {
		const code = value.charCodeAt(index);
		if (code === 13) {
			if (value.charCodeAt(index + 1) === 10) continue;
			pendingSpace = false;
			if (length > 0 && newlineCount < 2) {
				chunk += '\n';
				length += 1;
				newlineCount += 1;
			}
			continue;
		}
		if (code === 10) {
			pendingSpace = false;
			if (length > 0 && newlineCount < 2) {
				chunk += '\n';
				length += 1;
				newlineCount += 1;
			}
			continue;
		}
		if (code === 32 || code === 9 || code === 11 || code === 12 || code === 160) {
			if (length > 0 && newlineCount === 0) {
				pendingSpace = true;
			}
			continue;
		}
		if (pendingSpace) {
			chunk += ' ';
			length += 1;
			pendingSpace = false;
			if (length >= MAX_WEBPAGE_RECIPE_TEXT_LENGTH) break;
		}
		chunk += value[index];
		length += 1;
		newlineCount = 0;
		if (chunk.length >= 4_096) {
			parts.push(chunk);
			chunk = '';
		}
	}
	if (chunk) parts.push(chunk);
	return parts.join('').trim();
}

export function readHtmlAttribute(
	attributes: string,
	name: string,
	maxLength?: number
): string | undefined {
	const expectedName = name.toLowerCase();
	let cursor = 0;
	while (cursor < attributes.length) {
		while (cursor < attributes.length && isHtmlWhitespace(attributes.charCodeAt(cursor)))
			cursor += 1;
		if (attributes[cursor] === '/') {
			cursor += 1;
			continue;
		}
		const nameStart = cursor;
		while (
			cursor < attributes.length &&
			!isHtmlWhitespace(attributes.charCodeAt(cursor)) &&
			attributes[cursor] !== '=' &&
			attributes[cursor] !== '>'
		) {
			cursor += 1;
		}
		if (cursor === nameStart) {
			cursor += 1;
			continue;
		}
		const nameMatches =
			asciiEqualsIgnoreCaseAt(attributes, nameStart, expectedName) &&
			cursor - nameStart === expectedName.length;
		while (cursor < attributes.length && isHtmlWhitespace(attributes.charCodeAt(cursor)))
			cursor += 1;
		let value = '';
		if (attributes[cursor] === '=') {
			cursor += 1;
			while (cursor < attributes.length && isHtmlWhitespace(attributes.charCodeAt(cursor)))
				cursor += 1;
			const quote = attributes[cursor] === '"' || attributes[cursor] === "'";
			const quoteCharacter = quote ? attributes[cursor++] : '';
			const valueStart = cursor;
			if (quote) {
				while (cursor < attributes.length && attributes[cursor] !== quoteCharacter) cursor += 1;
				value = attributes.slice(valueStart, cursor);
				if (attributes[cursor] === quoteCharacter) cursor += 1;
			} else {
				while (
					cursor < attributes.length &&
					!isHtmlWhitespace(attributes.charCodeAt(cursor)) &&
					attributes[cursor] !== '>'
				) {
					cursor += 1;
				}
				value = attributes.slice(valueStart, cursor);
			}
		}
		if (nameMatches) {
			const bounded = maxLength !== undefined ? value.slice(0, maxLength) : value;
			return bounded.replace(/&amp;/gi, '&');
		}
	}
	return undefined;
}

export function isRecipeNode(value: Record<string, unknown>): boolean {
	const types = Array.isArray(value['@type']) ? value['@type'] : [value['@type']];
	return types.some((type) => typeof type === 'string' && /(?:^|\/)Recipe$/i.test(type));
}

export function extractHtmlCharset(rawBytes: Uint8Array, contentType: string): string {
	if (
		rawBytes.byteLength >= 3 &&
		rawBytes[0] === 0xef &&
		rawBytes[1] === 0xbb &&
		rawBytes[2] === 0xbf
	) {
		return 'utf-8';
	}
	if (rawBytes.byteLength >= 2 && rawBytes[0] === 0xff && rawBytes[1] === 0xfe) {
		return 'utf-16le';
	}
	if (rawBytes.byteLength >= 2 && rawBytes[0] === 0xfe && rawBytes[1] === 0xff) {
		return 'utf-16be';
	}

	const headerMatch = /;\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s;]+))/i.exec(contentType);
	const headerCharset = (headerMatch?.[1] ?? headerMatch?.[2] ?? headerMatch?.[3] ?? '').trim();
	if (headerCharset) return headerCharset;

	const headPreview = new TextDecoder('latin1').decode(rawBytes.subarray(0, 1024));
	for (const tagMatch of headPreview.matchAll(/<meta\b[^>]*>/gi)) {
		const tag = tagMatch[0];
		const directCharset = /\bcharset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"';/>]+))/i.exec(tag);
		const hasHttpEquivContentType =
			/\bhttp-equiv\s*=\s*(?:"content-type"|'content-type'|content-type\b)/i.test(tag);
		if (!hasHttpEquivContentType && directCharset) {
			const label = (directCharset[1] ?? directCharset[2] ?? directCharset[3] ?? '').trim();
			if (label) return label;
		}
		if (hasHttpEquivContentType) {
			const contentAttr = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
			const contentVal = contentAttr?.[1] ?? contentAttr?.[2] ?? contentAttr?.[3] ?? '';
			const metaCharset = /;\s*charset\s*=\s*([^\s;]+)/i.exec(contentVal)?.[1]?.trim();
			if (metaCharset) return metaCharset.replace(/^["']|["']$/g, '');
		}
	}

	return 'utf-8';
}

function trimJsonLdSource(source: string): string {
	let start = 0;
	let end = source.length;
	while (start < end && isHtmlWhitespace(source.charCodeAt(start))) start += 1;
	while (end > start && isHtmlWhitespace(source.charCodeAt(end - 1))) end -= 1;
	if (source.startsWith('<!--', start)) {
		start += 4;
		while (start < end && isHtmlWhitespace(source.charCodeAt(start))) start += 1;
	}
	if (source.slice(Math.max(start, end - 3), end) === '-->') {
		end -= 3;
		while (end > start && isHtmlWhitespace(source.charCodeAt(end - 1))) end -= 1;
	}
	return source.slice(start, end);
}

function decodeBoundedMetaSingleLine(rawContent: string | undefined, maxLength: number): string {
	if (!rawContent) return '';
	const decoded = decodeHtmlEntities(rawContent.slice(0, MAX_META_TEXT_ATTRIBUTE_LENGTH));
	return collapseSingleLineText(decoded).slice(0, maxLength).trim();
}

function decodeBoundedMetaCaption(rawContent: string | undefined): string {
	if (!rawContent) return '';
	const decoded = decodeHtmlEntities(rawContent.slice(0, MAX_META_TEXT_ATTRIBUTE_LENGTH));
	return normalizeCaptionText(decoded);
}

function parseSchemaOrgType(rawType: string): string | undefined {
	try {
		const parsed = new URL(rawType);
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
		const host = parsed.hostname.toLowerCase();
		if (host !== 'schema.org' && host !== 'www.schema.org') return undefined;
		const segment = parsed.pathname.replace(/^\/+|\/+$/g, '');
		return segment || undefined;
	} catch {
		return undefined;
	}
}

function parseMicrodataPropNames(rawItemProp: string): string[] {
	const names: string[] = [];
	for (const token of rawItemProp.split(/\s+/)) {
		const trimmed = token.trim();
		if (!trimmed) continue;
		const normalized = parseSchemaOrgType(trimmed) ?? trimmed;
		if (normalized && !names.includes(normalized)) {
			names.push(normalized);
		}
	}
	return names.slice(0, 16);
}

function addMicrodataProperty(
	record: Record<string, unknown>,
	propNames: readonly string[],
	value: unknown
): void {
	if (value === undefined || value === '') return;
	for (const rawProp of propNames) {
		const prop = rawProp === 'ingredients' ? 'recipeIngredient' : rawProp;
		if (Object.keys(record).length >= 200 && !(prop in record)) continue;
		const alwaysArray =
			prop === 'recipeIngredient' ||
			prop === 'recipeInstructions' ||
			prop === 'instructions' ||
			prop === 'itemListElement' ||
			prop === 'step';
		const existing = record[prop];
		if (existing === undefined) {
			record[prop] = alwaysArray ? [value] : value;
		} else if (Array.isArray(existing)) {
			if (existing.length < 100) existing.push(value);
		} else {
			record[prop] = [existing, value];
		}
	}
}

function isAttributionTextAnchorPropList(propNames: readonly string[]): boolean {
	return propNames.some(
		(prop) => prop === 'author' || prop === 'creator' || prop === 'publisher' || prop === 'name'
	);
}

function readMicrodataElementAttributeValue(
	tagName: string,
	attributes: string,
	propNames: readonly string[] = []
): string | undefined {
	const content = readHtmlAttribute(attributes, 'content');
	if (content !== undefined) return decodeHtmlEntities(content).trim();

	if (
		tagName === 'img' ||
		tagName === 'audio' ||
		tagName === 'embed' ||
		tagName === 'iframe' ||
		tagName === 'source' ||
		tagName === 'track' ||
		tagName === 'video'
	) {
		const src = readHtmlAttribute(attributes, 'src');
		if (src !== undefined) return decodeHtmlEntities(src).trim();
	}

	if (tagName === 'a' || tagName === 'area' || tagName === 'link') {
		if (tagName === 'a' && isAttributionTextAnchorPropList(propNames)) {
			return undefined;
		}
		const href = readHtmlAttribute(attributes, 'href');
		if (href !== undefined) return decodeHtmlEntities(href).trim();
	}

	if (tagName === 'time') {
		const datetime = readHtmlAttribute(attributes, 'datetime');
		if (datetime !== undefined && datetime.trim()) return decodeHtmlEntities(datetime).trim();
	}

	if (tagName === 'data' || tagName === 'meter' || tagName === 'input') {
		const val = readHtmlAttribute(attributes, 'value');
		if (val !== undefined) return decodeHtmlEntities(val).trim();
	}

	return undefined;
}

function isInstructionPropList(propNames: readonly string[]): boolean {
	return propNames.includes('recipeInstructions') || propNames.includes('instructions');
}

function isIngredientPropList(propNames: readonly string[]): boolean {
	return propNames.includes('recipeIngredient') || propNames.includes('ingredients');
}

function isStepLikeScope(scope: MicrodataScope): boolean {
	const rawTypes = Array.isArray(scope.record['@type'])
		? scope.record['@type']
		: [scope.record['@type']];
	if (
		rawTypes.some(
			(type) => typeof type === 'string' && /^(?:HowToStep|HowToDirection)$/i.test(type)
		)
	) {
		return true;
	}
	return (
		scope.propNames.includes('recipeInstructions') ||
		scope.propNames.includes('instructions') ||
		scope.propNames.includes('itemListElement') ||
		scope.propNames.includes('step')
	);
}

function shouldFallbackScopeText(scope: MicrodataScope): boolean {
	if (
		scope.record.text !== undefined ||
		scope.record.name !== undefined ||
		scope.record.value !== undefined ||
		scope.record.minValue !== undefined ||
		scope.record.maxValue !== undefined ||
		scope.record.amount !== undefined ||
		scope.record.quantity !== undefined ||
		scope.record.itemListElement !== undefined ||
		scope.record.item !== undefined
	) {
		return false;
	}
	if (isStepLikeScope(scope)) return true;
	const rawTypes = Array.isArray(scope.record['@type'])
		? scope.record['@type']
		: [scope.record['@type']];
	if (
		rawTypes.some(
			(type) =>
				typeof type === 'string' &&
				/^(?:PropertyValue|QuantitativeValue|ListItem|Person|Organization)$/i.test(type)
		)
	) {
		return true;
	}
	return (
		scope.propNames.includes('recipeIngredient') ||
		scope.propNames.includes('ingredients') ||
		scope.propNames.includes('recipeYield') ||
		scope.propNames.includes('yield') ||
		scope.propNames.includes('item') ||
		scope.propNames.includes('servingSize') ||
		scope.propNames.includes('author') ||
		scope.propNames.includes('creator') ||
		scope.propNames.includes('publisher') ||
		scope.propNames.some((prop) => MICRODATA_NUTRITION_PROP_NAMES.has(prop))
	);
}

function finalizeMicrodataRecipeCandidate(
	record: Record<string, unknown>
): Record<string, unknown> {
	const prepared: Record<string, unknown> = { ...record };
	if (prepared.recipeIngredient === undefined && prepared.ingredients !== undefined) {
		prepared.recipeIngredient = prepared.ingredients;
	}
	if (typeof prepared.recipeIngredient === 'string') {
		prepared.recipeIngredient = [prepared.recipeIngredient];
	}
	if (prepared.recipeInstructions === undefined) {
		prepared.recipeInstructions =
			prepared.instructions ?? prepared.step ?? prepared.itemListElement;
	}
	if (prepared.recipeYield === undefined && prepared.yield !== undefined) {
		prepared.recipeYield = prepared.yield;
	}
	if (Array.isArray(prepared.nutrition) && prepared.nutrition.length > 0) {
		prepared.nutrition = prepared.nutrition[0];
	}
	return prepared;
}

/**
 * Find the earliest index of a trailing '&' within the last 33 characters that has no ';'
 * after it, so HTML entities split across chunk boundaries are held back intact.
 */
function findTrailingIncompleteEntityStart(data: string, start: number): number {
	const searchStart = Math.max(start, data.length - 33);
	for (let index = data.length - 1; index >= searchStart; index -= 1) {
		const code = data.charCodeAt(index);
		if (code === 59) return -1; // ';'
		if (code === 38) return index; // '&'
	}
	return -1;
}

export function createRecipeHtmlStreamParser(
	options: RecipeHtmlParserOptions
): RecipeHtmlStreamParser {
	const {
		selectedUrl,
		validateCanonicalUrl,
		requireSameOriginCanonical,
		validateHttpsUrl,
		onJsonLdParse,
		onRawTextCollectorFlush
	} = options;

	// Tokenizer state
	let carry = '';
	let rawTextTag = '';
	let inComment = false;
	let ended = false;

	// Shared ignored-ancestor depths (template, svg, noscript, script, style)
	let templateDepth = 0;
	let svgDepth = 0;
	let noscriptDepth = 0;
	let scriptIgnoredDepth = 0;
	let styleIgnoredDepth = 0;

	const isMetaIgnored = () => templateDepth > 0 || svgDepth > 0 || noscriptDepth > 0;
	const isMicrodataIgnored = () =>
		templateDepth > 0 ||
		svgDepth > 0 ||
		noscriptDepth > 0 ||
		scriptIgnoredDepth > 0 ||
		styleIgnoredDepth > 0;

	// Collector 1: Canonical <link>
	let canonicalResolved = false;
	let canonicalUrl = selectedUrl.href;

	// Collector 2: <meta> tags
	let ogImage = '';
	let twitterImage = '';
	let ogTitle = '';
	let twitterTitle = '';
	let ogDescription = '';
	let twitterDescription = '';
	let metaDescription = '';
	let siteName = '';
	let metaComplete = false;

	// Collector 3: <title> and <h1>
	let docTitle = '';
	let capturingTitle = false;
	let titleRawParts = createRawTextCollector();
	let h1Depth = 0;
	let seenH1 = false;
	const h1Buffer = createHtmlTextBuffer();

	// Collector 4: JSON-LD <script type="application/ld+json">
	const jsonLdRecords: unknown[] = [];
	let scriptCount = 0;
	let inJsonLdScript = false;
	let jsonLdParts = createRawTextCollector();

	// Collector 5: Microdata (disabled until first itemscope is seen)
	let microdataActive = false;
	const allScopes: MicrodataScope[] = [];
	const scopeStack: MicrodataScope[] = [];
	const activePropCaptures: MicrodataPropCapture[] = [];
	const openElements: OpenMicrodataElement[] = [];

	// Collector 6: Capped body text (document / main / article)
	const documentText = createHtmlTextBuffer();
	const mainText = createHtmlTextBuffer();
	const articleText = createHtmlTextBuffer();
	const bodyHiddenDepth = new Map<string, number>();
	let bodyHiddenCount = 0;
	let mainDepth = 0;
	let articleDepth = 0;
	let bodyTextSaturated = false;

	const needsBodyText = () =>
		!bodyTextSaturated &&
		bodyHiddenCount === 0 &&
		(documentText.length < MAX_WEBPAGE_RECIPE_TEXT_LENGTH ||
			(mainDepth > 0 && mainText.length < MAX_WEBPAGE_RECIPE_TEXT_LENGTH) ||
			(articleDepth > 0 && articleText.length < MAX_WEBPAGE_RECIPE_TEXT_LENGTH));

	const updateBodyTextSaturated = () => {
		if (
			documentText.length >= MAX_WEBPAGE_RECIPE_TEXT_LENGTH &&
			mainText.length >= MAX_WEBPAGE_RECIPE_TEXT_LENGTH &&
			articleText.length >= MAX_WEBPAGE_RECIPE_TEXT_LENGTH
		) {
			bodyTextSaturated = true;
		}
	};

	const appendBodyBoundary = () => {
		if (bodyTextSaturated || bodyHiddenCount > 0) return;
		appendHtmlText(documentText, '\n');
		if (mainDepth > 0) appendHtmlText(mainText, '\n');
		if (articleDepth > 0) appendHtmlText(articleText, '\n');
		updateBodyTextSaturated();
	};

	const appendMicrodataText = (text: string) => {
		for (const capture of activePropCaptures) {
			appendHtmlText(capture.textBuffer, text);
		}
		const topScope = scopeStack.at(-1);
		if (topScope) appendHtmlText(topScope.textBuffer, text);
	};

	const needsMicrodataText = () => {
		if (!microdataActive || isMicrodataIgnored()) return false;
		if (activePropCaptures.length === 0 && scopeStack.length === 0) return false;
		for (const capture of activePropCaptures) {
			if (capture.textBuffer.length < MAX_WEBPAGE_RECIPE_TEXT_LENGTH) return true;
		}
		const topScope = scopeStack.at(-1);
		return Boolean(topScope && topScope.textBuffer.length < MAX_WEBPAGE_RECIPE_TEXT_LENGTH);
	};

	const finalizeScope = (scope: MicrodataScope) => {
		if (shouldFallbackScopeText(scope)) {
			const ownText = normalizeHtmlText(scope.textBuffer);
			if (ownText) scope.record.text = ownText;
		}
		const isInstructionChild =
			scope.propNames.includes('itemListElement') ||
			scope.propNames.includes('step') ||
			scope.propNames.includes('recipeInstructions') ||
			scope.propNames.includes('instructions');
		const isIngredientChild =
			scope.propNames.includes('itemListElement') ||
			scope.propNames.includes('item') ||
			scope.propNames.includes('recipeIngredient') ||
			scope.propNames.includes('ingredients');
		if (
			scope.parentListCapture &&
			((isInstructionPropList(scope.parentListCapture.propNames) && isInstructionChild) ||
				(isIngredientPropList(scope.parentListCapture.propNames) && isIngredientChild))
		) {
			scope.parentListCapture.nestedItems.push(scope.record);
		} else if (scope.parentScope && scope.propNames.length > 0) {
			addMicrodataProperty(scope.parentScope.record, scope.propNames, scope.record);
		}
	};

	const closeElementEntry = (entry: OpenMicrodataElement) => {
		if (entry.propCapture) {
			const captureIndex = activePropCaptures.lastIndexOf(entry.propCapture);
			if (captureIndex >= 0) activePropCaptures.splice(captureIndex, 1);

			if (entry.propCapture.nestedItems.length > 0) {
				for (const item of entry.propCapture.nestedItems) {
					addMicrodataProperty(
						entry.propCapture.targetScope.record,
						entry.propCapture.propNames,
						item
					);
				}
			} else {
				const text = normalizeHtmlText(entry.propCapture.textBuffer);
				if (text) {
					const enclosingListCapture = activePropCaptures.findLast(
						(candidate) =>
							candidate.targetScope === entry.propCapture!.targetScope &&
							(isInstructionPropList(candidate.propNames) ||
								isIngredientPropList(candidate.propNames))
					);
					const isChildInstructionProp =
						entry.propCapture.propNames.includes('recipeInstructions') ||
						entry.propCapture.propNames.includes('instructions') ||
						entry.propCapture.propNames.includes('itemListElement') ||
						entry.propCapture.propNames.includes('step');
					const isChildIngredientProp =
						entry.propCapture.propNames.includes('recipeIngredient') ||
						entry.propCapture.propNames.includes('ingredients') ||
						entry.propCapture.propNames.includes('itemListElement') ||
						entry.propCapture.propNames.includes('item');
					if (
						enclosingListCapture &&
						((isInstructionPropList(enclosingListCapture.propNames) && isChildInstructionProp) ||
							(isIngredientPropList(enclosingListCapture.propNames) && isChildIngredientProp))
					) {
						enclosingListCapture.nestedItems.push(text);
					} else if (
						(isInstructionPropList(entry.propCapture.propNames) ||
							isIngredientPropList(entry.propCapture.propNames)) &&
						text.includes('\n')
					) {
						for (const lineItem of text.split(/\n+/)) {
							const cleaned = lineItem.trim();
							if (cleaned) {
								addMicrodataProperty(
									entry.propCapture.targetScope.record,
									entry.propCapture.propNames,
									cleaned
								);
							}
						}
					} else {
						addMicrodataProperty(
							entry.propCapture.targetScope.record,
							entry.propCapture.propNames,
							text
						);
					}
				}
			}
		}

		if (entry.scope) {
			const scopeIndex = scopeStack.lastIndexOf(entry.scope);
			if (scopeIndex >= 0) scopeStack.splice(scopeIndex, 1);
			finalizeScope(entry.scope);
		}
	};

	const flushJsonLdScript = () => {
		if (!inJsonLdScript) return;
		inJsonLdScript = false;
		if (jsonLdParts.parts.length === 0 && jsonLdParts.pendingParts.length === 0) return;
		const raw = takeRawText(jsonLdParts);
		const source = trimJsonLdSource(raw);
		onJsonLdParse?.();
		try {
			jsonLdRecords.push(JSON.parse(source));
		} catch {
			// Ignore invalid JSON-LD blocks and continue looking for valid structured nodes.
		}
	};

	const flushTitleRaw = () => {
		if (!capturingTitle) return;
		capturingTitle = false;
		if (titleRawParts.parts.length === 0 && titleRawParts.pendingParts.length === 0) return;
		const raw = takeRawText(titleRawParts);
		if (!docTitle) {
			docTitle = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim();
		}
	};

	const needsAnyText = () =>
		needsBodyText() ||
		(h1Depth > 0 && !isMicrodataIgnored() && h1Buffer.length < MAX_WEBPAGE_RECIPE_TEXT_LENGTH) ||
		needsMicrodataText();

	const dispatchText = (rawText: string) => {
		if (!rawText) return;
		const wantBody = needsBodyText();
		const wantH1 =
			h1Depth > 0 && !isMicrodataIgnored() && h1Buffer.length < MAX_WEBPAGE_RECIPE_TEXT_LENGTH;
		const wantMicrodata = needsMicrodataText();
		if (!wantBody && !wantH1 && !wantMicrodata) return;

		const decoded = decodeHtmlEntities(rawText);
		if (wantBody) {
			appendHtmlText(documentText, decoded);
			if (mainDepth > 0) appendHtmlText(mainText, decoded);
			if (articleDepth > 0) appendHtmlText(articleText, decoded);
			updateBodyTextSaturated();
		}
		if (wantH1) {
			appendHtmlText(h1Buffer, decoded);
		}
		if (wantMicrodata) {
			appendMicrodataText(decoded);
		}
	};

	const dispatchRawText = (tag: string, rawText: string) => {
		if (!rawText) return;
		if (tag === 'script') {
			if (inJsonLdScript) {
				appendRawTextPart(jsonLdParts, rawText, 'jsonLd', onRawTextCollectorFlush);
			}
			return;
		}
		if (tag === 'title') {
			if (capturingTitle) {
				appendRawTextPart(titleRawParts, rawText, 'title', onRawTextCollectorFlush);
			}
			if (needsMicrodataText()) {
				appendMicrodataText(decodeHtmlEntities(rawText));
			}
			return;
		}
		if (tag === 'textarea') {
			if (needsMicrodataText()) {
				appendMicrodataText(decodeHtmlEntities(rawText));
			}
		}
	};

	const handleCanonicalLink = (attributes: string) => {
		const rel = readHtmlAttribute(attributes, 'rel')?.toLowerCase().split(/\s+/) ?? [];
		const href = readHtmlAttribute(attributes, 'href');
		if (!rel.includes('canonical') || !href) return;
		canonicalResolved = true;
		try {
			const canonical = validateCanonicalUrl(
				new URL(href.replace(/&amp;/g, '&'), selectedUrl).href
			);
			canonicalUrl =
				requireSameOriginCanonical && canonical.origin !== selectedUrl.origin
					? selectedUrl.href
					: canonical.href;
		} catch {
			canonicalUrl = selectedUrl.href;
		}
	};

	const handleMetaTag = (attributes: string) => {
		const propKey = readHtmlAttribute(attributes, 'property')?.trim() ?? '';
		const nameKey = readHtmlAttribute(attributes, 'name')?.trim() ?? '';
		const key = (propKey || nameKey).toLowerCase();
		if (!key) return;

		const isOpenGraphImage = OPEN_GRAPH_IMAGE_META_KEYS.has(key);
		const isTwitterImage = !isOpenGraphImage && TWITTER_IMAGE_META_KEYS.has(key);
		if (isOpenGraphImage || isTwitterImage) {
			if (isOpenGraphImage && ogImage) return;
			if (isTwitterImage && (ogImage || twitterImage)) return;
			const rawContent = readHtmlAttribute(attributes, 'content', 8_001);
			if (!rawContent || rawContent.length > 8_000) return;
			const decoded = decodeHtmlEntities(rawContent).trim();
			if (
				!decoded ||
				decoded.length > 4_000 ||
				decoded.startsWith('#') ||
				decoded.startsWith('?')
			) {
				return;
			}
			try {
				const valid = validateHttpsUrl(new URL(decoded, selectedUrl).href, 4_000);
				if (!valid) return;
				if (isOpenGraphImage) ogImage = valid;
				else if (!twitterImage) twitterImage = valid;
			} catch {
				return;
			}
		} else if (key === 'og:title') {
			if (!ogTitle) {
				ogTitle = decodeBoundedMetaSingleLine(
					readHtmlAttribute(attributes, 'content', MAX_META_TEXT_ATTRIBUTE_LENGTH),
					300
				);
			}
		} else if (key === 'twitter:title') {
			if (!twitterTitle) {
				twitterTitle = decodeBoundedMetaSingleLine(
					readHtmlAttribute(attributes, 'content', MAX_META_TEXT_ATTRIBUTE_LENGTH),
					300
				);
			}
		} else if (key === 'og:description') {
			if (!ogDescription) {
				ogDescription = decodeBoundedMetaCaption(
					readHtmlAttribute(attributes, 'content', MAX_META_TEXT_ATTRIBUTE_LENGTH)
				);
			}
		} else if (key === 'twitter:description') {
			if (!twitterDescription) {
				twitterDescription = decodeBoundedMetaCaption(
					readHtmlAttribute(attributes, 'content', MAX_META_TEXT_ATTRIBUTE_LENGTH)
				);
			}
		} else if (key === 'description') {
			if (!metaDescription) {
				metaDescription = decodeBoundedMetaCaption(
					readHtmlAttribute(attributes, 'content', MAX_META_TEXT_ATTRIBUTE_LENGTH)
				);
			}
		} else if (key === 'og:site_name') {
			if (!siteName) {
				siteName = decodeBoundedMetaSingleLine(
					readHtmlAttribute(attributes, 'content', MAX_META_TEXT_ATTRIBUTE_LENGTH),
					200
				);
			}
		}

		if (ogImage && ogTitle && ogDescription && siteName) {
			metaComplete = true;
		}
	};

	const handleMicrodataTag = (
		name: string,
		closing: boolean,
		selfClosing: boolean,
		data: string,
		attrStart: number,
		attrEnd: number,
		cachedAttributes: string | undefined
	) => {
		if (isMicrodataIgnored()) return;

		if (!microdataActive) {
			if (closing || attrEnd - attrStart < 9) return;
			if (!containsAsciiIgnoreCaseInRange(data, attrStart, attrEnd, 'itemscope')) return;
			const attributes = cachedAttributes ?? data.slice(attrStart, attrEnd);
			if (readHtmlAttribute(attributes, 'itemscope') === undefined) return;
			microdataActive = true;
			cachedAttributes = attributes;
		}

		if (closing) {
			if (HTML_BLOCK_ELEMENTS.has(name)) appendMicrodataText('\n');
			let matchIndex = -1;
			for (let i = openElements.length - 1; i >= 0; i -= 1) {
				if (openElements[i].tag === name) {
					matchIndex = i;
					break;
				}
			}
			if (matchIndex >= 0) {
				while (openElements.length > matchIndex) {
					closeElementEntry(openElements.pop()!);
				}
			}
			return;
		}

		if (name === 'li') {
			for (let i = openElements.length - 1; i >= 0; i -= 1) {
				if (LIST_CONTAINER_ELEMENTS.has(openElements[i].tag)) break;
				if (openElements[i].tag === 'li') {
					while (openElements.length > i) {
						closeElementEntry(openElements.pop()!);
					}
					break;
				}
			}
		} else if (name === 'p' && openElements.at(-1)?.tag === 'p') {
			closeElementEntry(openElements.pop()!);
		}

		if (HTML_BLOCK_ELEMENTS.has(name)) appendMicrodataText('\n');

		const isVoid = selfClosing || HTML_VOID_ELEMENTS.has(name);
		const mayHaveItemAttr =
			attrEnd - attrStart >= 8 && containsAsciiIgnoreCaseInRange(data, attrStart, attrEnd, 'item');
		let hasItemScope = false;
		let propNames: string[] = [];
		let attributes = cachedAttributes;

		if (mayHaveItemAttr) {
			attributes ??= data.slice(attrStart, attrEnd);
			hasItemScope =
				readHtmlAttribute(attributes, 'itemscope') !== undefined && allScopes.length < 500;
			const rawItemProp = readHtmlAttribute(attributes, 'itemprop');
			if (rawItemProp) propNames = parseMicrodataPropNames(rawItemProp);
		}

		const parentScope = scopeStack.at(-1);

		if (hasItemScope) {
			const rawItemType = readHtmlAttribute(attributes!, 'itemtype') ?? '';
			const types = rawItemType
				.split(/\s+/)
				.map((entry) => parseSchemaOrgType(entry.trim()))
				.filter((entry): entry is string => Boolean(entry));
			const record: Record<string, unknown> = {};
			if (types.length === 1) record['@type'] = types[0];
			else if (types.length > 1) record['@type'] = types;

			const parentListCapture = parentScope
				? activePropCaptures.findLast(
						(candidate) =>
							candidate.targetScope === parentScope &&
							(isInstructionPropList(candidate.propNames) ||
								isIngredientPropList(candidate.propNames))
					)
				: undefined;

			const newScope: MicrodataScope = {
				record,
				textBuffer: createHtmlTextBuffer(),
				propNames,
				parentScope,
				parentListCapture
			};
			allScopes.push(newScope);

			if (isVoid) {
				finalizeScope(newScope);
			} else {
				scopeStack.push(newScope);
				openElements.push({ tag: name, scope: newScope });
			}
			return;
		}

		if (propNames.length > 0 && parentScope) {
			const immediateValue = readMicrodataElementAttributeValue(name, attributes!, propNames);
			if (immediateValue !== undefined) {
				addMicrodataProperty(parentScope.record, propNames, immediateValue);
				if (!isVoid && openElements.length < 2_000) {
					openElements.push({ tag: name });
				}
			} else if (!isVoid && activePropCaptures.length < 64) {
				const propCapture: MicrodataPropCapture = {
					targetScope: parentScope,
					propNames,
					textBuffer: createHtmlTextBuffer(),
					nestedItems: []
				};
				activePropCaptures.push(propCapture);
				openElements.push({ tag: name, propCapture });
			}
			return;
		}

		if (!isVoid && openElements.length < 2_000) {
			openElements.push({ tag: name });
		}
	};

	const dispatchTag = (
		name: string,
		closing: boolean,
		selfClosing: boolean,
		data: string,
		attrStart: number,
		attrEnd: number,
		chunkMayHaveItemScope: boolean
	) => {
		let cachedAttributes: string | undefined;

		// 1. Body-text collector
		if (!bodyTextSaturated) {
			if (closing) {
				if (HTML_BLOCK_ELEMENTS.has(name)) appendBodyBoundary();
				if (name === 'main' && mainDepth > 0) mainDepth -= 1;
				if (name === 'article' && articleDepth > 0) articleDepth -= 1;
				if (HIDDEN_TEXT_ELEMENTS.has(name)) {
					const depth = bodyHiddenDepth.get(name) ?? 0;
					if (depth > 0) {
						bodyHiddenCount -= 1;
						if (depth === 1) bodyHiddenDepth.delete(name);
						else bodyHiddenDepth.set(name, depth - 1);
					}
				}
			} else {
				if (!selfClosing) {
					if (name === 'main') mainDepth += 1;
					if (name === 'article') articleDepth += 1;
					if (HIDDEN_TEXT_ELEMENTS.has(name)) {
						bodyHiddenDepth.set(name, (bodyHiddenDepth.get(name) ?? 0) + 1);
						bodyHiddenCount += 1;
					}
				}
				if (HTML_BLOCK_ELEMENTS.has(name)) appendBodyBoundary();
			}
		}

		// 2. JSON-LD collector (<script>)
		if (name === 'script') {
			if (closing) {
				flushJsonLdScript();
			} else if (!selfClosing) {
				scriptCount += 1;
				if (scriptCount <= 50) {
					cachedAttributes ??= data.slice(attrStart, attrEnd);
					const type = readHtmlAttribute(cachedAttributes, 'type')
						?.split(';')[0]
						.trim()
						.toLowerCase();
					inJsonLdScript = type === 'application/ld+json';
					jsonLdParts = createRawTextCollector();
				} else {
					inJsonLdScript = false;
				}
			}
		}

		// 3. <title> raw text lifecycle
		if (name === 'title') {
			if (closing) {
				flushTitleRaw();
			} else if (!selfClosing && !docTitle && !isMicrodataIgnored()) {
				capturingTitle = true;
				titleRawParts = createRawTextCollector();
			}
		}

		// 4. Shared ignored-ancestor depths (template, svg, noscript, script, style)
		if (
			name === 'script' ||
			name === 'style' ||
			name === 'template' ||
			name === 'noscript' ||
			name === 'svg'
		) {
			if (closing) {
				if (name === 'template' && templateDepth > 0) templateDepth -= 1;
				else if (name === 'svg' && svgDepth > 0) svgDepth -= 1;
				else if (name === 'noscript' && noscriptDepth > 0) noscriptDepth -= 1;
				else if (name === 'script' && scriptIgnoredDepth > 0) scriptIgnoredDepth -= 1;
				else if (name === 'style' && styleIgnoredDepth > 0) styleIgnoredDepth -= 1;
			} else if (!selfClosing) {
				if (name === 'template') templateDepth += 1;
				else if (name === 'svg') svgDepth += 1;
				else if (name === 'noscript') noscriptDepth += 1;
				else if (name === 'script') scriptIgnoredDepth += 1;
				else if (name === 'style') styleIgnoredDepth += 1;
			}
			return;
		}

		// 5. Canonical <link> collector
		if (!canonicalResolved && !closing && name === 'link' && !isMetaIgnored()) {
			cachedAttributes ??= data.slice(attrStart, attrEnd);
			handleCanonicalLink(cachedAttributes);
		}

		// 6. <meta> tag collector
		if (!metaComplete && !closing && name === 'meta' && !isMetaIgnored()) {
			cachedAttributes ??= data.slice(attrStart, attrEnd);
			handleMetaTag(cachedAttributes);
		}

		// 7. <h1> title collector
		if (name === 'h1') {
			if (closing) {
				if (h1Depth > 0) h1Depth -= 1;
			} else if (!seenH1 && !selfClosing) {
				seenH1 = true;
				h1Depth = 1;
			} else if (h1Depth > 0 && !selfClosing) {
				h1Depth += 1;
			}
		}

		// 8. Microdata collector
		if (microdataActive || chunkMayHaveItemScope) {
			handleMicrodataTag(name, closing, selfClosing, data, attrStart, attrEnd, cachedAttributes);
		}
	};

	const processBuffer = (data: string, isFinal: boolean) => {
		const chunkMayHaveItemScope =
			microdataActive ||
			(data.length >= 9 && (data.indexOf('itemscope') >= 0 || /itemscope/i.test(data)));
		let cursor = 0;

		while (cursor < data.length) {
			if (inComment) {
				const commentEnd = data.indexOf('-->', cursor);
				if (commentEnd < 0) {
					if (!isFinal) {
						carry = data.slice(Math.max(cursor, data.length - 2));
					}
					return;
				}
				cursor = commentEnd + 3;
				inComment = false;
				continue;
			}

			if (rawTextTag) {
				const closingStart = findRawTextClose(data, rawTextTag, cursor);
				if (closingStart < 0) {
					if (isFinal) {
						if (
							(rawTextTag === 'script' && inJsonLdScript) ||
							rawTextTag === 'title' ||
							rawTextTag === 'textarea'
						) {
							dispatchRawText(rawTextTag, data.slice(cursor));
						}
						return;
					}
					const holdback = rawTextTag.length + 2;
					let safeEnd = Math.max(cursor, data.length - holdback);
					if (
						safeEnd > cursor &&
						(rawTextTag === 'title' || rawTextTag === 'textarea') &&
						needsMicrodataText()
					) {
						const entityStart = findTrailingIncompleteEntityStart(data.slice(0, safeEnd), cursor);
						if (entityStart >= 0) safeEnd = entityStart;
					}
					if (
						safeEnd > cursor &&
						((rawTextTag === 'script' && inJsonLdScript) ||
							rawTextTag === 'title' ||
							rawTextTag === 'textarea')
					) {
						dispatchRawText(rawTextTag, data.slice(cursor, safeEnd));
					}
					carry = data.slice(safeEnd);
					return;
				}
				if (
					closingStart > cursor &&
					((rawTextTag === 'script' && inJsonLdScript) ||
						rawTextTag === 'title' ||
						rawTextTag === 'textarea')
				) {
					dispatchRawText(rawTextTag, data.slice(cursor, closingStart));
				}
				cursor = closingStart;
				rawTextTag = '';
				continue;
			}

			const tagStart = data.indexOf('<', cursor);
			if (tagStart < 0) {
				if (needsAnyText()) {
					if (!isFinal) {
						const entityStart = findTrailingIncompleteEntityStart(data, cursor);
						if (entityStart >= 0) {
							if (entityStart > cursor) dispatchText(data.slice(cursor, entityStart));
							carry = data.slice(entityStart);
							return;
						}
					}
					dispatchText(data.slice(cursor));
				}
				return;
			}

			if (tagStart > cursor && needsAnyText()) {
				dispatchText(data.slice(cursor, tagStart));
			}

			const remaining = data.length - tagStart;
			if (!isFinal && remaining < 2) {
				carry = data.slice(tagStart);
				return;
			}

			// Comment check: <!-- ... -->
			if (data.startsWith('<!--', tagStart)) {
				const commentEnd = data.indexOf('-->', tagStart + 4);
				if (commentEnd < 0) {
					inComment = true;
					if (!isFinal) {
						carry = data.slice(Math.max(tagStart + 4, data.length - 2));
					}
					return;
				}
				cursor = commentEnd + 3;
				continue;
			}
			if (!isFinal && remaining < 4 && '<!--'.startsWith(data.slice(tagStart))) {
				carry = data.slice(tagStart);
				return;
			}

			// Declaration or processing instruction: <! ... > or <? ... >
			const nextChar = data[tagStart + 1];
			if (nextChar === '!' || nextChar === '?') {
				const declarationEnd = findHtmlTagEnd(data, tagStart + 2);
				if (declarationEnd < 0) {
					if (!isFinal) carry = data.slice(tagStart);
					return;
				}
				cursor = declarationEnd + 1;
				continue;
			}

			let nameStart = tagStart + 1;
			let closing = false;
			if (data[nameStart] === '/') {
				closing = true;
				nameStart += 1;
				while (nameStart < data.length && isHtmlWhitespace(data.charCodeAt(nameStart))) {
					nameStart += 1;
				}
				if (!isFinal && nameStart >= data.length) {
					carry = data.slice(tagStart);
					return;
				}
			}

			const firstCode = data.charCodeAt(nameStart);
			if (!isAsciiLetter(firstCode)) {
				if (needsAnyText()) dispatchText('<');
				cursor = tagStart + 1;
				continue;
			}

			let hasUpper = firstCode <= 90;
			let nameEnd = nameStart + 1;
			while (nameEnd < data.length) {
				const code = data.charCodeAt(nameEnd);
				if (code >= 97 && code <= 122) {
					nameEnd += 1;
				} else if (code >= 65 && code <= 90) {
					hasUpper = true;
					nameEnd += 1;
				} else if ((code >= 48 && code <= 57) || code === 45 || code === 58) {
					nameEnd += 1;
				} else {
					break;
				}
			}
			if (!isFinal && nameEnd >= data.length) {
				carry = data.slice(tagStart);
				return;
			}

			const tagEnd = data.charCodeAt(nameEnd) === 62 ? nameEnd : findHtmlTagEnd(data, nameEnd);
			if (tagEnd < 0) {
				if (!isFinal) carry = data.slice(tagStart);
				return;
			}

			if (bodyTextSaturated && !microdataActive && !chunkMayHaveItemScope) {
				const nameLen = nameEnd - nameStart;
				const c0 = firstCode | 32;
				const interesting =
					(c0 === 115 && (nameLen === 6 || nameLen === 5 || nameLen === 3)) ||
					(c0 === 116 && (nameLen === 8 || nameLen === 5)) ||
					(c0 === 110 && nameLen === 8) ||
					(!canonicalResolved && c0 === 108 && nameLen === 4) ||
					(!metaComplete && c0 === 109 && nameLen === 4) ||
					((!seenH1 || h1Depth > 0) && c0 === 104 && nameLen === 2);
				if (!interesting) {
					cursor = tagEnd + 1;
					continue;
				}
			}

			let selfClosing = false;
			if (!closing && tagEnd > nameEnd) {
				let tail = tagEnd - 1;
				while (tail >= nameEnd && isHtmlWhitespace(data.charCodeAt(tail))) tail -= 1;
				selfClosing = data.charCodeAt(tail) === 47;
			}
			const rawName = data.slice(nameStart, nameEnd);
			const name = hasUpper ? rawName.toLowerCase() : rawName;
			dispatchTag(
				name,
				closing,
				selfClosing,
				data,
				closing ? tagEnd : nameEnd,
				tagEnd,
				chunkMayHaveItemScope
			);
			cursor = tagEnd + 1;
			if (
				!closing &&
				!selfClosing &&
				(name === 'script' || name === 'style' || name === 'title' || name === 'textarea')
			) {
				rawTextTag = name;
			}
		}
	};

	return {
		write(chunk: string) {
			if (ended || !chunk) return;
			const data = carry ? carry + chunk : chunk;
			carry = '';
			processBuffer(data, false);
		},
		end(): ParsedRecipeHtml {
			if (!ended) {
				ended = true;
				if (carry) {
					const remaining = carry;
					carry = '';
					processBuffer(remaining, true);
				}
				flushJsonLdScript();
				flushTitleRaw();
				while (openElements.length > 0) {
					closeElementEntry(openElements.pop()!);
				}
			}

			const microdataRecipeCandidates: Record<string, unknown>[] = [];
			for (const scope of allScopes) {
				if (!isRecipeNode(scope.record)) continue;
				microdataRecipeCandidates.push(finalizeMicrodataRecipeCandidate(scope.record));
			}

			const h1Title = normalizeHtmlText(h1Buffer).replace(/\s+/g, ' ').trim();
			const pageTitles = [docTitle, h1Title].filter(Boolean);

			const normalizedMain = normalizeHtmlText(mainText);
			const normalizedArticle = normalizeHtmlText(articleText);
			const normalizedDocument = normalizeHtmlText(documentText);
			const bodyText = selectPrimaryHtmlText(
				normalizedMain,
				normalizedArticle,
				normalizedDocument
			).slice(0, MAX_WEBPAGE_RECIPE_TEXT_LENGTH);

			return {
				sourceUrl: canonicalUrl,
				metaImage: ogImage || twitterImage,
				metaTitle: ogTitle || twitterTitle,
				metaCaption: ogDescription || twitterDescription || metaDescription,
				siteName,
				pageTitles,
				jsonLdRecords,
				microdataRecipeCandidates,
				bodyText
			};
		}
	};
}

export function parseRecipeHtml(html: string, options: RecipeHtmlParserOptions): ParsedRecipeHtml {
	const parser = createRecipeHtmlStreamParser(options);
	parser.write(html);
	return parser.end();
}

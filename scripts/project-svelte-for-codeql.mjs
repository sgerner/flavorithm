import {
	existsSync,
	globSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmdirSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import { dirname, isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { parse } from 'svelte/compiler';
import ts from 'typescript';

export const DEFAULT_SOURCE_DIR = 'src';
export const DEFAULT_OUTPUT_DIR = 'codeql-svelte';

const PROJECTION_MARKER = '.flavorithm-codeql-projection';
const PROJECTION_MARKER_CONTENT = 'flavorithm-codeql-projection-v1\n';

/**
 * @typedef {import('svelte/compiler').AST.Root} SvelteRoot
 * @typedef {import('svelte/compiler').AST.Script} SvelteScript
 * @typedef {import('svelte/compiler').AST.Fragment} SvelteFragment
 * @typedef {import('svelte/compiler').AST.BaseElement} SvelteBaseElement
 * @typedef {import('svelte/compiler').AST.Attribute} SvelteAttribute
 * @typedef {import('svelte/compiler').AST.BindDirective} SvelteBindDirective
 * @typedef {import('svelte/compiler').AST.SnippetBlock} SvelteSnippetBlock
 * @typedef {import('svelte/compiler').AST.IfBlock} SvelteIfBlock
 * @typedef {import('svelte/compiler').AST.EachBlock} SvelteEachBlock
 * @typedef {import('svelte/compiler').AST.AwaitBlock} SvelteAwaitBlock
 * @typedef {import('svelte/compiler').AST.SvelteElement} SvelteDynamicElement
 * @typedef {import('svelte/compiler').AST.SvelteComponent} SvelteDynamicComponent
 */

/**
 * @typedef {{
 *   nextId: number;
 *   source: string;
 *   projectedComponents: ReadonlySet<string>;
 *   activeGuards: readonly string[];
 * }} ProjectionState
 */

/**
 * @typedef {{
 *   rootDir: string;
 *   srcDir: string;
 *   outDir: string;
 *   normalizedPrefix: string;
 *   sourceFilePath: string;
 *   outputFilePath: string;
 * }} ModuleRewriteContext
 */

/**
 * @typedef {{
 *   exportedName: string;
 *   localName: string;
 * }} RuntimeExportEntry
 */

/** @type {ReadonlyMap<string, ReadonlySet<string>>} */
const ELEMENT_DOM_PROPERTY_SINKS = new Map([
	['href', new Set(['a', 'area', 'base', 'link'])],
	[
		'src',
		new Set(['audio', 'embed', 'iframe', 'img', 'input', 'script', 'source', 'track', 'video'])
	],
	['srcdoc', new Set(['iframe'])],
	['action', new Set(['form'])],
	['formaction', new Set(['button', 'input'])],
	['data', new Set(['object'])],
	['poster', new Set(['video'])],
	['type', new Set(['button', 'input'])],
	['value', new Set(['button', 'input', 'option', 'select', 'textarea'])]
]);

/** @type {ReadonlySet<string>} */
const SVG_HREF_ATTRIBUTE_SINKS = new Set(['use', 'image', 'feimage', 'animate', 'mpath', 'set']);

/** @type {ReadonlyMap<string, string>} */
const ATTRIBUTE_TO_DOM_PROPERTY = new Map([
	['href', 'href'],
	['src', 'src'],
	['srcdoc', 'srcdoc'],
	['action', 'action'],
	['formaction', 'formAction'],
	['data', 'data'],
	['poster', 'poster'],
	['type', 'type'],
	['value', 'value']
]);

/** @type {ReadonlySet<string>} */
const URL_OR_HTML_ATTRIBUTES = new Set([
	'action',
	'data',
	'formaction',
	'href',
	'poster',
	'src',
	'srcdoc',
	'xlink:href'
]);

/** @type {ReadonlySet<string>} */
const SVELTE_RUNE_NAMES = new Set([
	'$state',
	'$derived',
	'$effect',
	'$props',
	'$bindable',
	'$inspect',
	'$host'
]);

/** @type {ReadonlySet<string>} */
const SIDE_EFFECT_FREE_UNARY_OPERATORS = new Set(['!', '+', '-', '~', 'typeof', 'void']);

const IDENTIFIER_PATTERN = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;
const STORE_REFERENCE_PATTERN = /^\$[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;
const STYLESHEET_SPECIFIER_PATTERN = /\.(?:css|scss|sass|less|pcss|postcss)(?:[?#].*)?$/i;
const SVELTE_TYPES_SPECIFIER_PATTERN = /^(?:\.\.?\/)+(\$types(?:\.(?:js|ts|d\.ts))?)$/;

const RUNE_PRELUDE = [
	'function $state<T>(initial?: T): T {',
	'\treturn initial as T;',
	'}',
	'$state.raw = function <T>(initial?: T): T {',
	'\treturn initial as T;',
	'};',
	'$state.eager = function <T>(value: T): T {',
	'\treturn value;',
	'};',
	'$state.snapshot = function <T>(value: T): T {',
	'\treturn value;',
	'};',
	'function $derived<T>(expression: T): T {',
	'\treturn expression;',
	'}',
	'$derived.by = function <T>(fn: () => T): T {',
	'\treturn fn();',
	'};',
	'function $bindable<T>(fallback?: T): T {',
	'\treturn fallback as T;',
	'}',
	'function $effect(fn: () => void | (() => void)): void {',
	'\tconst cleanup = fn();',
	'\tif (typeof cleanup === "function") cleanup();',
	'}',
	'$effect.pre = function (fn: () => void | (() => void)): void {',
	'\tconst cleanup = fn();',
	'\tif (typeof cleanup === "function") cleanup();',
	'};',
	'$effect.tracking = function (): boolean {',
	'\treturn false;',
	'};',
	'$effect.root = function (fn: () => void | (() => void)): () => void {',
	'\tconst cleanup = fn();',
	'\treturn typeof cleanup === "function" ? cleanup : () => {};',
	'};',
	'function $props<T = Record<string, any>>(): T {',
	'\treturn (globalThis as any).__svelte_props as T;',
	'}',
	'$props.id = function (): string {',
	'\treturn "svelte-id";',
	'};',
	'function $inspect<T extends any[]>(...values: T): {',
	'\twith: (fn: (type: "init" | "update", ...args: T) => void) => void;',
	'} {',
	'\treturn { with: (fn) => fn("init", ...values) };',
	'}',
	'function $host<T extends HTMLElement = HTMLElement>(): T {',
	'\treturn document.createElement("div") as unknown as T;',
	'}',
	'function __svelte_store_get<T>(store: {',
	'\tsubscribe: (run: (value: T) => any, ...args: any[]) => any;',
	'}): T {',
	'\tlet value!: T;',
	'\tstore.subscribe((next) => {',
	'\t\tvalue = next;',
	'\t});',
	'\treturn value;',
	'}',
	'function __svelte_each<T>(collection: Iterable<T> | ArrayLike<T> | null | undefined): T[] {',
	'\treturn collection ? Array.from(collection) : [];',
	'}',
	'function __svelte_event_handler<E extends EventTarget, K extends string>(',
	'\t_target: E,',
	'\t_type: K,',
	'\thandler:',
	'\t\t| ((',
	'\t\t\t\tevent: (K extends keyof HTMLElementEventMap',
	'\t\t\t\t\t? HTMLElementEventMap[K]',
	'\t\t\t\t\t: K extends keyof WindowEventMap',
	'\t\t\t\t\t\t? WindowEventMap[K]',
	'\t\t\t\t\t\t: Event) & { currentTarget: EventTarget & E }',
	'\t\t  ) => any)',
	'\t\t| null',
	'\t\t| undefined',
	'): EventListener {',
	'\treturn (handler ?? (() => {})) as EventListener;',
	'}',
	'void [',
	'\t$state,',
	'\t$derived,',
	'\t$bindable,',
	'\t$effect,',
	'\t$props,',
	'\t$inspect,',
	'\t$host,',
	'\t__svelte_store_get,',
	'\t__svelte_each,',
	'\t__svelte_event_handler',
	'];'
].join('\n');

/**
 * @param {ProjectionState} state
 * @param {string} prefix
 * @returns {string}
 */
function nextIdentifier(state, prefix) {
	const current = state.nextId;
	state.nextId += 1;
	return `__svelte_${prefix}_${current}`;
}

/**
 * @param {string} source
 * @param {unknown} node
 * @returns {string}
 */
function sliceNode(source, node) {
	const range = /** @type {{ start?: number; end?: number } | null | undefined} */ (node);
	if (!range || typeof range.start !== 'number' || typeof range.end !== 'number') {
		return 'undefined';
	}
	return source.slice(range.start, range.end);
}

/**
 * Slice an ESTree pattern node including any trailing TypeScript `typeAnnotation` that extends past `node.end`.
 *
 * @param {string} source
 * @param {unknown} node
 * @returns {string}
 */
function sliceTypedPattern(source, node) {
	const range =
		/** @type {{ start?: number; end?: number; typeAnnotation?: { end?: number } } | null | undefined} */ (
			node
		);
	if (!range || typeof range.start !== 'number' || typeof range.end !== 'number') {
		return 'undefined';
	}
	const typeEnd =
		typeof range.typeAnnotation?.end === 'number' ? range.typeAnnotation.end : range.end;
	return source.slice(range.start, Math.max(range.end, typeEnd));
}

/**
 * @param {string} expr
 * @returns {string}
 */
function wrapExpr(expr) {
	const trimmed = expr.trim();
	if (!trimmed) return '(undefined)';
	if (trimmed.includes('//')) {
		return `(\n${trimmed}\n)`;
	}
	return `(${trimmed})`;
}

/**
 * Append a statement-terminating semicolon while keeping trailing single-line `//` comments valid.
 *
 * @param {string} statementText
 * @returns {string}
 */
function terminateStatement(statementText) {
	const trimmed = statementText.trim();
	if (!trimmed) return '';
	const scanner = ts.createScanner(
		ts.ScriptTarget.Latest,
		false,
		ts.LanguageVariant.Standard,
		trimmed
	);
	/** @type {ts.SyntaxKind} */
	let lastNonWhitespaceKind = ts.SyntaxKind.Unknown;
	/** @type {ts.SyntaxKind} */
	let lastCodeTokenKind = ts.SyntaxKind.Unknown;
	for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
		if (
			token === ts.SyntaxKind.WhitespaceTrivia ||
			token === ts.SyntaxKind.NewLineTrivia ||
			token === ts.SyntaxKind.ConflictMarkerTrivia
		) {
			continue;
		}
		lastNonWhitespaceKind = token;
		if (
			token !== ts.SyntaxKind.SingleLineCommentTrivia &&
			token !== ts.SyntaxKind.MultiLineCommentTrivia
		) {
			lastCodeTokenKind = token;
		}
	}
	if (lastCodeTokenKind === ts.SyntaxKind.SemicolonToken) {
		return trimmed;
	}
	if (lastNonWhitespaceKind === ts.SyntaxKind.SingleLineCommentTrivia) {
		return `${trimmed}\n;`;
	}
	return `${trimmed};`;
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeTemplateLiteralChunk(value) {
	return value
		.replaceAll('\\', '\\\\')
		.replaceAll('`', '\\`')
		.replaceAll('${', '\\${')
		.replaceAll('\r', '\\r');
}

/**
 * @param {string} key
 * @returns {string}
 */
function formatObjectKey(key) {
	return IDENTIFIER_PATTERN.test(key) ? key : JSON.stringify(key);
}

/**
 * @param {string} text
 * @param {number} depth
 * @returns {string}
 */
function indentBlock(text, depth) {
	if (!text.trim()) return '';
	const prefix = '\t'.repeat(depth);
	return text
		.split('\n')
		.map((line) => (line.length > 0 ? `${prefix}${line}` : ''))
		.join('\n');
}

/**
 * @param {string} parent
 * @param {string} target
 * @returns {boolean}
 */
function isPathWithin(parent, target) {
	const relativePath = relative(parent, target);
	return (
		relativePath === '' ||
		(relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
	);
}

/**
 * @param {string} directory
 * @param {boolean} isRoot
 * @returns {void}
 */
function assertOwnedProjectionContents(directory, isRoot) {
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const entryPath = resolve(directory, entry.name);
		if (isRoot && entry.name === PROJECTION_MARKER) {
			if (
				!entry.isFile() ||
				entry.isSymbolicLink() ||
				readFileSync(entryPath, 'utf8') !== PROJECTION_MARKER_CONTENT
			) {
				throw new Error(
					`Refusing to clean output directory with an invalid projection marker: ${directory}`
				);
			}
			continue;
		}
		if (entry.isDirectory()) {
			assertOwnedProjectionContents(entryPath, false);
			continue;
		}
		if (entry.isFile() && entry.name.endsWith('.svelte.ts')) continue;
		throw new Error(
			`Refusing to clean output directory containing non-generated content: ${entryPath}`
		);
	}
}

/**
 * @param {string} directory
 * @param {boolean} isRoot
 * @returns {void}
 */
function clearOwnedProjectionFiles(directory, isRoot) {
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		if (isRoot && entry.name === PROJECTION_MARKER) continue;
		const entryPath = resolve(directory, entry.name);
		if (entry.isDirectory()) {
			clearOwnedProjectionFiles(entryPath, false);
			rmdirSync(entryPath);
		} else {
			unlinkSync(entryPath);
		}
	}
}

/**
 * Mark a fresh output directory, or clear only generated files from a directory previously marked by this tool.
 *
 * @param {string} outDir
 * @returns {void}
 */
function prepareProjectionDirectory(outDir) {
	if (!existsSync(outDir)) {
		mkdirSync(outDir, { recursive: true });
		writeFileSync(resolve(outDir, PROJECTION_MARKER), PROJECTION_MARKER_CONTENT, { flag: 'wx' });
		return;
	}

	const directoryStat = lstatSync(outDir);
	if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
		throw new Error(`Refusing to use a non-directory or symlinked output path: ${outDir}`);
	}

	const markerPath = resolve(outDir, PROJECTION_MARKER);
	if (!existsSync(markerPath)) {
		if (readdirSync(outDir).length > 0) {
			throw new Error(`Refusing to clean non-generated output directory: ${outDir}`);
		}
		writeFileSync(markerPath, PROJECTION_MARKER_CONTENT, { flag: 'wx' });
		return;
	}

	assertOwnedProjectionContents(outDir, true);
	clearOwnedProjectionFiles(outDir, true);
}

/**
 * @param {unknown} exprNode
 * @returns {boolean}
 */
function isSideEffectFreeEstreeExpression(exprNode) {
	if (!exprNode || typeof exprNode !== 'object') return false;
	const node = /** @type {Record<string, unknown>} */ (exprNode);
	switch (node.type) {
		case 'Identifier':
		case 'Literal':
		case 'ThisExpression':
			return true;
		case 'ChainExpression':
		case 'ParenthesizedExpression':
		case 'TSAsExpression':
		case 'TSTypeAssertion':
		case 'TSNonNullExpression':
		case 'TSSatisfiesExpression':
			return isSideEffectFreeEstreeExpression(node.expression);
		case 'UnaryExpression':
			return (
				typeof node.operator === 'string' &&
				SIDE_EFFECT_FREE_UNARY_OPERATORS.has(node.operator) &&
				isSideEffectFreeEstreeExpression(node.argument)
			);
		case 'BinaryExpression':
		case 'LogicalExpression':
			return (
				isSideEffectFreeEstreeExpression(node.left) && isSideEffectFreeEstreeExpression(node.right)
			);
		case 'ConditionalExpression':
			return (
				isSideEffectFreeEstreeExpression(node.test) &&
				isSideEffectFreeEstreeExpression(node.consequent) &&
				isSideEffectFreeEstreeExpression(node.alternate)
			);
		case 'MemberExpression':
			if (!isSideEffectFreeEstreeExpression(node.object)) return false;
			return node.computed ? isSideEffectFreeEstreeExpression(node.property) : true;
		case 'TemplateLiteral':
			return (
				Array.isArray(node.expressions) &&
				node.expressions.every((part) => isSideEffectFreeEstreeExpression(part))
			);
		case 'ArrayExpression':
			return (
				Array.isArray(node.elements) &&
				node.elements.every((elem) => elem === null || isSideEffectFreeEstreeExpression(elem))
			);
		case 'CallExpression': {
			const callee = /** @type {Record<string, unknown> | undefined} */ (node.callee);
			const obj = /** @type {Record<string, unknown> | undefined} */ (callee?.object);
			const prop = /** @type {Record<string, unknown> | undefined} */ (callee?.property);
			if (
				callee?.type === 'MemberExpression' &&
				!callee.computed &&
				obj?.type === 'Identifier' &&
				obj.name === 'Array' &&
				prop?.type === 'Identifier' &&
				prop.name === 'isArray' &&
				Array.isArray(node.arguments) &&
				node.arguments.length === 1
			) {
				return isSideEffectFreeEstreeExpression(node.arguments[0]);
			}
			return false;
		}
		default:
			return false;
	}
}

/**
 * @param {unknown} patternNode
 * @param {Set<string>} target
 * @returns {void}
 */
function collectEstreePatternNames(patternNode, target) {
	if (!patternNode || typeof patternNode !== 'object') return;
	const node = /** @type {Record<string, unknown>} */ (patternNode);
	switch (node.type) {
		case 'Identifier':
			if (typeof node.name === 'string') {
				target.add(node.name);
			}
			break;
		case 'AssignmentPattern':
			collectEstreePatternNames(node.left, target);
			break;
		case 'RestElement':
			collectEstreePatternNames(node.argument, target);
			break;
		case 'ArrayPattern':
			if (Array.isArray(node.elements)) {
				for (const elem of node.elements) {
					collectEstreePatternNames(elem, target);
				}
			}
			break;
		case 'ObjectPattern':
			if (Array.isArray(node.properties)) {
				for (const prop of node.properties) {
					const propRec = /** @type {Record<string, unknown> | null} */ (prop);
					if (!propRec) continue;
					if (propRec.type === 'RestElement') {
						collectEstreePatternNames(propRec.argument, target);
					} else {
						collectEstreePatternNames(propRec.value, target);
					}
				}
			}
			break;
	}
}

/**
 * @param {string} exprCode
 * @param {ReadonlySet<string>} shadowedNames
 * @returns {boolean}
 */
function expressionReferencesAnyName(exprCode, shadowedNames) {
	if (shadowedNames.size === 0) return false;
	const sf = ts.createSourceFile(
		'__guard.ts',
		exprCode,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TS
	);
	let matched = false;
	/**
	 * @param {ts.Node} node
	 * @returns {void}
	 */
	const visit = (node) => {
		if (matched) return;
		if (ts.isIdentifier(node)) {
			const parent = node.parent;
			const isMemberName = parent && ts.isPropertyAccessExpression(parent) && parent.name === node;
			const isPropKey = parent && ts.isPropertyAssignment(parent) && parent.name === node;
			if (!isMemberName && !isPropKey && shadowedNames.has(node.text)) {
				matched = true;
				return;
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(sf);
	return matched;
}

/**
 * @param {string} source
 * @param {unknown} paramNode
 * @returns {string}
 */
function formatSnippetParameter(source, paramNode) {
	const param = /** @type {Record<string, unknown> | null | undefined} */ (paramNode);
	if (!param) return '';
	if (param.type === 'AssignmentPattern') {
		const left = /** @type {Record<string, unknown> | undefined} */ (param.left);
		if (left?.typeAnnotation) {
			return sliceNode(source, param).trim();
		}
		const leftText = sliceNode(source, param.left).trim();
		const rightText = sliceNode(source, param.right).trim();
		return `${leftText}: any = ${rightText}`;
	}
	if (param.type === 'RestElement') {
		if (param.typeAnnotation) {
			return sliceTypedPattern(source, param).trim();
		}
		return `${sliceNode(source, param).trim()}: any[]`;
	}
	if (param.typeAnnotation) {
		return sliceTypedPattern(source, param).trim();
	}
	return `${sliceNode(source, param).trim()}: any`;
}

/**
 * @param {ProjectionState} state
 * @param {SvelteAttribute['value']} value
 * @returns {{ expr: string; isStaticString: boolean }}
 */
function projectAttributeValue(state, value) {
	if (value === true) {
		return { expr: '""', isStaticString: true };
	}
	if (!Array.isArray(value)) {
		const rawExpr = sliceNode(state.source, value.expression).trim();
		return { expr: rawExpr || 'undefined', isStaticString: false };
	}
	if (value.length === 0) {
		return { expr: '""', isStaticString: true };
	}
	if (value.length === 1 && value[0]?.type === 'Text') {
		return { expr: JSON.stringify(value[0].data), isStaticString: true };
	}
	if (value.length === 1 && value[0]?.type === 'ExpressionTag') {
		const inner = sliceNode(state.source, value[0].expression).trim();
		return {
			expr: `\`\${${inner || 'undefined'}}\``,
			isStaticString: false
		};
	}
	const chunks = value.map((part) => {
		if (part.type === 'Text') {
			return escapeTemplateLiteralChunk(part.data);
		}
		const inner = sliceNode(state.source, part.expression).trim();
		return `\${${inner || 'undefined'}}`;
	});
	return {
		expr: `\`${chunks.join('')}\``,
		isStaticString: false
	};
}

/**
 * @param {string} rawAttributeName
 * @returns {{ eventName: string; capture: boolean }}
 */
function parseEventAttributeName(rawAttributeName) {
	const rawEvent = rawAttributeName.slice(2);
	if (rawEvent.endsWith('capture') && rawEvent.length > 'capture'.length) {
		return {
			eventName: rawEvent.slice(0, -'capture'.length),
			capture: true
		};
	}
	return { eventName: rawEvent, capture: false };
}

/**
 * @param {ProjectionState} state
 * @param {string} targetVar
 * @param {SvelteBindDirective} attr
 * @returns {string[]}
 */
function projectDomBindDirective(state, targetVar, attr) {
	/** @type {string[]} */
	const lines = [];
	const rawExpr = /** @type {{ type?: string; expressions?: unknown[] }} */ (attr.expression);

	if (rawExpr?.type === 'SequenceExpression' && Array.isArray(rawExpr.expressions)) {
		const [getterNode, setterNode] = rawExpr.expressions;
		const getterExpr = sliceNode(state.source, getterNode);
		const setterExpr = sliceNode(state.source, setterNode);
		const bindVal = nextIdentifier(state, 'bind');
		lines.push(`const ${bindVal} = ${wrapExpr(getterExpr)}();`);
		if (IDENTIFIER_PATTERN.test(attr.name) && attr.name !== 'this') {
			lines.push(`(${targetVar} as any).${attr.name} = ${bindVal};`);
			lines.push(
				`${targetVar}.addEventListener("input", () => { ${wrapExpr(setterExpr)}((${targetVar} as any).${attr.name}); });`
			);
		} else {
			lines.push(`${wrapExpr(setterExpr)}(${bindVal});`);
		}
		return lines;
	}

	const targetExpr = sliceNode(state.source, attr.expression).trim();
	if (!targetExpr) return lines;

	if (attr.name === 'this') {
		lines.push(`${targetExpr} = ${targetVar} as any;`);
		return lines;
	}

	if (attr.name === 'checked') {
		const evVar = nextIdentifier(state, 'event');
		lines.push(`(${targetVar} as HTMLInputElement).checked = Boolean(${wrapExpr(targetExpr)});`);
		lines.push(
			`${targetVar}.addEventListener("change", (${evVar}) => { ${targetExpr} = (${evVar}.currentTarget as HTMLInputElement).checked; });`
		);
		return lines;
	}

	if (attr.name === 'group') {
		const evVar = nextIdentifier(state, 'event');
		lines.push(`void ${wrapExpr(targetExpr)};`);
		lines.push(
			`${targetVar}.addEventListener("change", (${evVar}) => { ${targetExpr} = (${evVar}.currentTarget as HTMLInputElement).value as any; });`
		);
		return lines;
	}

	const propAccess = IDENTIFIER_PATTERN.test(attr.name)
		? `.${attr.name}`
		: `[${JSON.stringify(attr.name)}]`;
	const evVar = nextIdentifier(state, 'event');
	lines.push(`(${targetVar} as any)${propAccess} = ${wrapExpr(targetExpr)};`);
	lines.push(
		`${targetVar}.addEventListener("input", (${evVar}) => { ${targetExpr} = (${evVar}.currentTarget as any)${propAccess}; });`
	);
	return lines;
}

/**
 * @param {ProjectionState} state
 * @param {string} targetVar
 * @param {string | null} staticTagName
 * @param {SvelteBaseElement['attributes']} attributes
 * @returns {{ lines: string[]; letBindings: string[] }}
 */
function projectDomAttributes(state, targetVar, staticTagName, attributes) {
	/** @type {string[]} */
	const lines = [];
	/** @type {string[]} */
	const letBindings = [];
	const normalizedTag = staticTagName ? staticTagName.toLowerCase() : null;

	for (const attr of attributes) {
		switch (attr.type) {
			case 'Attribute': {
				if (attr.name.startsWith('on') && attr.name.length > 2 && attr.value !== true) {
					const { eventName, capture } = parseEventAttributeName(attr.name);
					const { expr } = projectAttributeValue(state, attr.value);
					const eventLiteral = JSON.stringify(eventName);
					const wrappedHandler = `__svelte_event_handler(${targetVar}, ${eventLiteral}, ${wrapExpr(expr)})`;
					const args = capture
						? `${eventLiteral}, ${wrappedHandler}, true`
						: `${eventLiteral}, ${wrappedHandler}`;
					lines.push(`${targetVar}.addEventListener(${args});`);
					break;
				}

				const lowerName = attr.name.toLowerCase();
				const { expr, isStaticString } = projectAttributeValue(state, attr.value);
				const matchingTags = ELEMENT_DOM_PROPERTY_SINKS.get(lowerName);
				const domProp = ATTRIBUTE_TO_DOM_PROPERTY.get(lowerName);
				const isSvgHrefSink =
					lowerName === 'xlink:href' ||
					(lowerName === 'href' &&
						normalizedTag !== null &&
						SVG_HREF_ATTRIBUTE_SINKS.has(normalizedTag));

				if (normalizedTag && matchingTags?.has(normalizedTag) && domProp) {
					if (domProp === 'value' && !isStaticString) {
						lines.push(`${targetVar}.${domProp} = String(${wrapExpr(expr)});`);
					} else if (domProp === 'type' && !isStaticString) {
						lines.push(`${targetVar}.${domProp} = ${wrapExpr(expr)} as any;`);
					} else {
						lines.push(`${targetVar}.${domProp} = ${wrapExpr(expr)};`);
					}
				} else if (isSvgHrefSink || (!normalizedTag && URL_OR_HTML_ATTRIBUTES.has(lowerName))) {
					if (isStaticString) {
						lines.push(`${targetVar}.setAttribute(${JSON.stringify(attr.name)}, ${expr});`);
					} else {
						lines.push(
							`${targetVar}.setAttribute(${JSON.stringify(attr.name)}, ${wrapExpr(expr)} as string);`
						);
					}
				} else if (isStaticString) {
					lines.push(`${targetVar}.setAttribute(${JSON.stringify(attr.name)}, ${expr});`);
				} else {
					lines.push(
						`${targetVar}.setAttribute(${JSON.stringify(attr.name)}, String(${wrapExpr(expr)}));`
					);
				}
				break;
			}
			case 'SpreadAttribute': {
				const spreadExpr = sliceNode(state.source, attr.expression);
				lines.push(`Object.assign(${targetVar}, ${wrapExpr(spreadExpr)});`);
				break;
			}
			case 'BindDirective': {
				lines.push(...projectDomBindDirective(state, targetVar, attr));
				break;
			}
			case 'OnDirective': {
				if (attr.expression) {
					const handlerExpr = sliceNode(state.source, attr.expression);
					const eventLiteral = JSON.stringify(attr.name);
					lines.push(
						`${targetVar}.addEventListener(${eventLiteral}, __svelte_event_handler(${targetVar}, ${eventLiteral}, ${wrapExpr(handlerExpr)}));`
					);
				}
				break;
			}
			case 'ClassDirective': {
				const condExpr = sliceNode(state.source, attr.expression);
				lines.push(
					`if (${wrapExpr(condExpr)}) ${targetVar}.classList.add(${JSON.stringify(attr.name)});`
				);
				break;
			}
			case 'StyleDirective': {
				if (attr.value === true) {
					const ident = IDENTIFIER_PATTERN.test(attr.name) ? attr.name : JSON.stringify(attr.name);
					lines.push(
						`${targetVar}.style.setProperty(${JSON.stringify(attr.name)}, String(${ident}));`
					);
				} else {
					const { expr } = projectAttributeValue(state, attr.value);
					lines.push(
						`${targetVar}.style.setProperty(${JSON.stringify(attr.name)}, String(${wrapExpr(expr)}));`
					);
				}
				break;
			}
			case 'UseDirective':
			case 'TransitionDirective': {
				const callee = attr.name;
				if (attr.expression) {
					const argExpr = sliceNode(state.source, attr.expression);
					lines.push(`${callee}(${targetVar}, ${wrapExpr(argExpr)});`);
				} else {
					lines.push(`${callee}(${targetVar});`);
				}
				break;
			}
			case 'AnimateDirective': {
				const callee = attr.name;
				const rectArg = `{ from: ${targetVar}.getBoundingClientRect(), to: ${targetVar}.getBoundingClientRect() }`;
				if (attr.expression) {
					const argExpr = sliceNode(state.source, attr.expression);
					lines.push(`${callee}(${targetVar}, ${rectArg}, ${wrapExpr(argExpr)});`);
				} else {
					lines.push(`${callee}(${targetVar}, ${rectArg});`);
				}
				break;
			}
			case 'LetDirective': {
				const pattern = attr.expression ? sliceNode(state.source, attr.expression) : attr.name;
				letBindings.push(`const ${pattern} = ({} as any);`);
				break;
			}
			case 'AttachTag': {
				const attachExpr = sliceNode(state.source, attr.expression);
				lines.push(`${wrapExpr(attachExpr)}(${targetVar});`);
				break;
			}
		}
	}

	return { lines, letBindings };
}

/**
 * @param {ProjectionState} state
 * @param {SvelteSnippetBlock} node
 * @returns {{ name: string; arity: number; code: string }}
 */
function projectSnippetBlock(state, node) {
	const name = sliceNode(state.source, node.expression).trim();
	const typeParams = node.typeParams ? `<${node.typeParams}>` : '';
	/** @type {Set<string>} */
	const paramNames = new Set();
	for (const param of node.parameters) {
		collectEstreePatternNames(param, paramNames);
	}
	const params = node.parameters
		.map((param) => formatSnippetParameter(state.source, param))
		.join(', ');
	const inheritedGuards = state.activeGuards.filter(
		(guard) => !expressionReferencesAnyName(guard, paramNames)
	);
	/** @type {ProjectionState} */
	const snippetState = {
		...state,
		activeGuards: inheritedGuards,
		get nextId() {
			return state.nextId;
		},
		set nextId(value) {
			state.nextId = value;
		}
	};
	const bodyLines = projectFragment(snippetState, node.body, null, {
		invokeUnreferencedSnippets: true
	});
	if (bodyLines.length > 0 && inheritedGuards.length > 0) {
		bodyLines.unshift(`if (!(${inheritedGuards.join(' && ')})) return;`);
	}
	const bodyText = indentBlock(bodyLines.join('\n'), 1);
	const code = bodyText
		? `function ${name}${typeParams}(${params}): any {\n${bodyText}\n}`
		: `function ${name}${typeParams}(${params}): any {}`;
	return { name, arity: node.parameters.length, code };
}

/**
 * @param {string} name
 * @param {number} arity
 * @returns {string}
 */
function buildSyntheticCall(name, arity) {
	const args = Array.from({ length: arity }, () => '({} as any)').join(', ');
	return `${name}(${args});`;
}

/**
 * @param {ProjectionState} state
 * @param {SvelteBaseElement | SvelteDynamicComponent} node
 * @param {string} calleeExpr
 * @param {boolean} isProjectedComponent
 * @returns {string}
 */
function projectComponentElement(state, node, calleeExpr, isProjectedComponent) {
	/** @type {string[]} */
	const scopeLines = [];
	/** @type {string[]} */
	const propEntries = [];
	/** @type {string[]} */
	const postCallLines = [];
	/** @type {Set<string>} */
	const explicitPropNames = new Set();
	/** @type {string | null} */
	let bindThisTarget = null;
	/** @type {string | null} */
	let bindThisSetter = null;

	for (const attr of node.attributes) {
		switch (attr.type) {
			case 'Attribute': {
				explicitPropNames.add(attr.name);
				if (attr.value === true) {
					propEntries.push(`${formatObjectKey(attr.name)}: true`);
				} else {
					const { expr } = projectAttributeValue(state, attr.value);
					propEntries.push(`${formatObjectKey(attr.name)}: ${wrapExpr(expr)}`);
				}
				break;
			}
			case 'SpreadAttribute': {
				const spreadExpr = sliceNode(state.source, attr.expression);
				propEntries.push(`...${wrapExpr(spreadExpr)}`);
				break;
			}
			case 'BindDirective': {
				const rawExpr = /** @type {{ type?: string; expressions?: unknown[] }} */ (attr.expression);
				if (attr.name === 'this') {
					if (rawExpr?.type === 'SequenceExpression' && Array.isArray(rawExpr.expressions)) {
						const [getterNode, setterNode] = rawExpr.expressions;
						const getterExpr = sliceNode(state.source, getterNode);
						const setterExpr = sliceNode(state.source, setterNode);
						scopeLines.push(`void ${wrapExpr(getterExpr)}();`);
						bindThisSetter = wrapExpr(setterExpr);
					} else {
						const targetExpr = sliceNode(state.source, attr.expression).trim();
						if (targetExpr) {
							bindThisTarget = targetExpr;
						}
					}
					break;
				}

				explicitPropNames.add(attr.name);
				if (rawExpr?.type === 'SequenceExpression' && Array.isArray(rawExpr.expressions)) {
					const [getterNode, setterNode] = rawExpr.expressions;
					const getterExpr = sliceNode(state.source, getterNode);
					const setterExpr = sliceNode(state.source, setterNode);
					const bindVar = nextIdentifier(state, 'comp_bind');
					scopeLines.push(`const ${bindVar} = ${wrapExpr(getterExpr)}();`);
					propEntries.push(`${formatObjectKey(attr.name)}: ${bindVar}`);
					postCallLines.push(`${wrapExpr(setterExpr)}(${bindVar});`);
				} else {
					const targetExpr = sliceNode(state.source, attr.expression).trim();
					propEntries.push(`${formatObjectKey(attr.name)}: ${wrapExpr(targetExpr)}`);
					const nextVal = nextIdentifier(state, 'bound');
					postCallLines.push(
						`((${nextVal}: any) => { ${targetExpr} = ${nextVal}; })(${wrapExpr(targetExpr)});`
					);
				}
				break;
			}
			case 'OnDirective': {
				if (attr.expression) {
					const handlerExpr = sliceNode(state.source, attr.expression);
					const propKey = formatObjectKey(`on:${attr.name}`);
					propEntries.push(`${propKey}: ${wrapExpr(handlerExpr)}`);
				}
				break;
			}
			case 'LetDirective': {
				const pattern = attr.expression ? sliceNode(state.source, attr.expression) : attr.name;
				scopeLines.push(`const ${pattern} = ({} as any);`);
				break;
			}
			case 'AttachTag': {
				const attachExpr = sliceNode(state.source, attr.expression);
				postCallLines.push(`${wrapExpr(attachExpr)}(document.createElement("div"));`);
				break;
			}
		}
	}

	/** @type {SvelteSnippetBlock[]} */
	const childSnippets = [];
	/** @type {SvelteFragment['nodes']} */
	const defaultChildNodes = [];

	for (const child of node.fragment.nodes) {
		if (child.type === 'SnippetBlock') {
			childSnippets.push(child);
		} else if (child.type === 'Comment' || (child.type === 'Text' && !child.data.trim())) {
			continue;
		} else {
			defaultChildNodes.push(child);
		}
	}

	for (const snippetNode of childSnippets) {
		const projected = projectSnippetBlock(state, snippetNode);
		scopeLines.push(projected.code);
		scopeLines.push(buildSyntheticCall(projected.name, projected.arity));
		if (!explicitPropNames.has(projected.name)) {
			explicitPropNames.add(projected.name);
			propEntries.push(`${formatObjectKey(projected.name)}: ${projected.name}`);
		}
	}

	if (defaultChildNodes.length > 0) {
		const childrenFn = nextIdentifier(state, 'children');
		const childBody = projectFragment(state, { type: 'Fragment', nodes: defaultChildNodes }, null, {
			invokeUnreferencedSnippets: true
		});
		if (childBody.length > 0 && state.activeGuards.length > 0) {
			childBody.unshift(`if (!(${state.activeGuards.join(' && ')})) return;`);
		}
		const indented = indentBlock(childBody.join('\n'), 1);
		scopeLines.push(
			indented
				? `const ${childrenFn} = (): any => {\n${indented}\n};`
				: `const ${childrenFn} = (): any => {};`
		);
		scopeLines.push(`${childrenFn}();`);
		if (!explicitPropNames.has('children')) {
			propEntries.push(`children: ${childrenFn}`);
		}
	}

	const propsLiteral =
		propEntries.length > 0 ? `{\n${indentBlock(propEntries.join(',\n'), 1)}\n}` : '{}';
	const invocationExpr = isProjectedComponent
		? `${calleeExpr}(${propsLiteral})`
		: `(${calleeExpr} as any)(${propsLiteral})`;

	if (bindThisTarget) {
		scopeLines.push(`${bindThisTarget} = ${invocationExpr};`);
	} else if (bindThisSetter) {
		scopeLines.push(`${bindThisSetter}(${invocationExpr});`);
	} else {
		scopeLines.push(`${invocationExpr};`);
	}
	scopeLines.push(...postCallLines);

	return `{\n${indentBlock(scopeLines.join('\n'), 1)}\n}`;
}

/**
 * @param {ProjectionState} state
 * @param {SvelteDynamicElement} node
 * @param {string | null} parentVar
 * @returns {string}
 */
function projectDynamicElement(state, node, parentVar) {
	const elVar = nextIdentifier(state, 'el');
	const tagNode = /** @type {{ type?: string; value?: unknown; start?: number; end?: number }} */ (
		node.tag
	);
	let tagExpr;
	if (
		tagNode?.type === 'Literal' &&
		typeof tagNode.value === 'string' &&
		sliceNode(state.source, tagNode) === tagNode.value
	) {
		tagExpr = JSON.stringify(tagNode.value);
	} else {
		tagExpr = wrapExpr(sliceNode(state.source, node.tag));
	}

	/** @type {string[]} */
	const bodyLines = [];
	if (parentVar) {
		bodyLines.push(`${parentVar}.appendChild(${elVar});`);
	}
	const { lines: attrLines, letBindings } = projectDomAttributes(
		state,
		elVar,
		null,
		node.attributes
	);
	bodyLines.push(...letBindings, ...attrLines);
	bodyLines.push(
		...projectFragment(state, node.fragment, elVar, { invokeUnreferencedSnippets: true })
	);
	const elVarPattern = new RegExp(`\\b${elVar}\\b`);
	const needsElBinding = bodyLines.some((line) => elVarPattern.test(line));
	const createLine = needsElBinding
		? `const ${elVar} = document.createElement(${tagExpr});`
		: `document.createElement(${tagExpr});`;
	const lines = [createLine, ...bodyLines];
	return `{\n${indentBlock(lines.join('\n'), 1)}\n}`;
}

/**
 * @param {ProjectionState} state
 * @param {SvelteBaseElement} node
 * @param {string | null} parentVar
 * @returns {string}
 */
function projectRegularDomElement(state, node, parentVar) {
	const elVar = nextIdentifier(state, 'el');
	/** @type {string[]} */
	const bodyLines = [];
	if (parentVar) {
		bodyLines.push(`${parentVar}.appendChild(${elVar});`);
	}
	const { lines: attrLines, letBindings } = projectDomAttributes(
		state,
		elVar,
		node.name,
		node.attributes
	);
	bodyLines.push(...letBindings, ...attrLines);
	bodyLines.push(
		...projectFragment(state, node.fragment, elVar, { invokeUnreferencedSnippets: true })
	);
	const elVarPattern = new RegExp(`\\b${elVar}\\b`);
	const needsElBinding = bodyLines.some((line) => elVarPattern.test(line));
	const createLine = needsElBinding
		? `const ${elVar} = document.createElement(${JSON.stringify(node.name)});`
		: `document.createElement(${JSON.stringify(node.name)});`;
	const lines = [createLine, ...bodyLines];
	return `{\n${indentBlock(lines.join('\n'), 1)}\n}`;
}

/**
 * @param {ProjectionState} state
 * @param {readonly string[]} nextGuards
 * @returns {ProjectionState}
 */
function withActiveGuards(state, nextGuards) {
	return {
		...state,
		activeGuards: nextGuards,
		get nextId() {
			return state.nextId;
		},
		set nextId(value) {
			state.nextId = value;
		}
	};
}

/**
 * @param {ProjectionState} state
 * @param {SvelteIfBlock} node
 * @param {string | null} parentVar
 * @returns {string}
 */
function projectIfBlock(state, node, parentVar) {
	const testExpr = sliceNode(state.source, node.test);
	const pureGuard = isSideEffectFreeEstreeExpression(node.test) ? wrapExpr(testExpr) : null;
	const consequentState = pureGuard
		? withActiveGuards(state, [...state.activeGuards, pureGuard])
		: state;
	const consequentLines = projectFragment(consequentState, node.consequent, parentVar, {
		invokeUnreferencedSnippets: true
	});
	const consequentBody = indentBlock(consequentLines.join('\n'), 1);
	let result = consequentBody ? `if (${testExpr}) {\n${consequentBody}\n}` : `if (${testExpr}) {}`;

	if (node.alternate) {
		const alternateState = pureGuard
			? withActiveGuards(state, [...state.activeGuards, `!(${pureGuard})`])
			: state;
		if (
			node.alternate.nodes.length === 1 &&
			node.alternate.nodes[0]?.type === 'IfBlock' &&
			node.alternate.nodes[0].elseif
		) {
			result += ` else ${projectIfBlock(alternateState, node.alternate.nodes[0], parentVar)}`;
		} else {
			const alternateLines = projectFragment(alternateState, node.alternate, parentVar, {
				invokeUnreferencedSnippets: true
			});
			const alternateBody = indentBlock(alternateLines.join('\n'), 1);
			result += alternateBody ? ` else {\n${alternateBody}\n}` : ' else {}';
		}
	}
	return result;
}

/**
 * @param {ProjectionState} state
 * @param {SvelteEachBlock} node
 * @param {string | null} parentVar
 * @returns {string}
 */
function projectEachBlock(state, node, parentVar) {
	const collectionExpr = wrapExpr(sliceNode(state.source, node.expression));
	const itemVar = nextIdentifier(state, 'item');
	const contextPattern = node.context ? sliceTypedPattern(state.source, node.context).trim() : null;
	const indexName = node.index?.trim() || null;

	/** @type {string[]} */
	const loopBodyLines = [];
	const isIgnoredLoopContext = node.context?.type === 'Identifier' && node.context.name === '_';
	if (contextPattern && !isIgnoredLoopContext) {
		loopBodyLines.push(`const ${contextPattern} = ${itemVar};`);
	} else {
		loopBodyLines.push(`void ${itemVar};`);
	}
	if (node.key) {
		loopBodyLines.push(`void ${wrapExpr(sliceNode(state.source, node.key))};`);
	}
	loopBodyLines.push(
		...projectFragment(state, node.body, parentVar, { invokeUnreferencedSnippets: true })
	);
	if (indexName) {
		loopBodyLines.push(`${indexName} += 1;`);
	}

	const indentedLoopBody = indentBlock(loopBodyLines.join('\n'), 1);
	const forStmt = indentedLoopBody
		? `for (const ${itemVar} of __svelte_each(${collectionExpr})) {\n${indentedLoopBody}\n}`
		: `for (const ${itemVar} of __svelte_each(${collectionExpr})) {}`;

	/** @type {string[]} */
	const outerLines = [];
	if (indexName) {
		outerLines.push(`let ${indexName} = 0;`);
	}
	outerLines.push(forStmt);

	if (node.fallback) {
		const fallbackLines = projectFragment(state, node.fallback, parentVar, {
			invokeUnreferencedSnippets: true
		});
		const indentedFallback = indentBlock(fallbackLines.join('\n'), 1);
		if (indentedFallback) {
			outerLines.push(`if ((${collectionExpr} as any)?.length === 0) {\n${indentedFallback}\n}`);
		}
	}

	if (outerLines.length === 1) {
		return outerLines[0] ?? '';
	}
	return `{\n${indentBlock(outerLines.join('\n'), 1)}\n}`;
}

/**
 * @param {ProjectionState} state
 * @param {SvelteAwaitBlock} node
 * @param {string | null} parentVar
 * @returns {string}
 */
function projectAwaitBlock(state, node, parentVar) {
	const awaitVar = nextIdentifier(state, 'await');
	const targetExpr = wrapExpr(sliceNode(state.source, node.expression));
	/** @type {string[]} */
	const lines = [`const ${awaitVar} = Promise.resolve(${targetExpr});`];

	if (node.pending) {
		const pendingLines = projectFragment(state, node.pending, parentVar, {
			invokeUnreferencedSnippets: true
		});
		const pendingBody = indentBlock(pendingLines.join('\n'), 1);
		if (pendingBody) {
			lines.push(`{\n${pendingBody}\n}`);
		}
	}

	if (node.then) {
		const valueParam = node.value ? sliceTypedPattern(state.source, node.value).trim() : '';
		const thenLines = projectFragment(state, node.then, parentVar, {
			invokeUnreferencedSnippets: true
		});
		const thenBody = indentBlock(thenLines.join('\n'), 1);
		lines.push(
			thenBody
				? `void ${awaitVar}.then((${valueParam}) => {\n${thenBody}\n});`
				: `void ${awaitVar}.then((${valueParam}) => {});`
		);
	}

	if (node.catch) {
		const errorParam = node.error ? sliceTypedPattern(state.source, node.error).trim() : '';
		const catchLines = projectFragment(state, node.catch, parentVar, {
			invokeUnreferencedSnippets: true
		});
		const catchBody = indentBlock(catchLines.join('\n'), 1);
		lines.push(
			catchBody
				? `void ${awaitVar}.catch((${errorParam}) => {\n${catchBody}\n});`
				: `void ${awaitVar}.catch((${errorParam}) => {});`
		);
	}

	return `{\n${indentBlock(lines.join('\n'), 1)}\n}`;
}

/**
 * @param {ProjectionState} state
 * @param {SvelteFragment} fragment
 * @param {string | null} parentVar
 * @param {{ invokeUnreferencedSnippets: boolean }} options
 * @returns {string[]}
 */
function projectFragment(state, fragment, parentVar, options) {
	/** @type {string[]} */
	const statements = [];
	/** @type {Array<{ name: string; arity: number }>} */
	const declaredSnippets = [];
	/** @type {Set<string>} */
	const renderedNames = new Set();

	for (const node of fragment.nodes) {
		if (node.type === 'RenderTag') {
			const rawRender = sliceNode(state.source, node.expression).trim();
			const identMatch = rawRender.match(/^([$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*)/u);
			if (identMatch?.[1]) {
				renderedNames.add(identMatch[1]);
			}
		}
	}

	for (const node of fragment.nodes) {
		switch (node.type) {
			case 'Text':
			case 'Comment':
				break;

			case 'SnippetBlock': {
				const projected = projectSnippetBlock(state, node);
				statements.push(projected.code);
				declaredSnippets.push({ name: projected.name, arity: projected.arity });
				break;
			}

			case 'RenderTag': {
				const callExpr = sliceNode(state.source, node.expression).trim();
				if (callExpr) {
					statements.push(terminateStatement(callExpr));
				}
				break;
			}

			case 'ConstTag': {
				const decl = sliceNode(state.source, node.declaration).trim();
				if (decl) {
					statements.push(terminateStatement(decl));
				}
				break;
			}

			case 'DeclarationTag': {
				const decl = sliceNode(state.source, node.declaration).trim();
				if (decl) {
					statements.push(terminateStatement(decl));
				}
				break;
			}

			case 'DebugTag': {
				const idents = node.identifiers
					.map((id) => sliceNode(state.source, id).trim())
					.filter(Boolean)
					.join(', ');
				if (idents) {
					statements.push(`console.debug(${idents});`);
				}
				break;
			}

			case 'HtmlTag': {
				const htmlTarget = nextIdentifier(state, 'html');
				const htmlExpr = sliceNode(state.source, node.expression);
				const htmlLines = [`const ${htmlTarget} = document.createElement("div");`];
				if (parentVar) {
					htmlLines.push(`${parentVar}.appendChild(${htmlTarget});`);
				}
				htmlLines.push(`${htmlTarget}.innerHTML = ${wrapExpr(htmlExpr)};`);
				statements.push(`{\n${indentBlock(htmlLines.join('\n'), 1)}\n}`);
				break;
			}

			case 'ExpressionTag': {
				const expr = sliceNode(state.source, node.expression);
				if (parentVar) {
					statements.push(
						`${parentVar}.appendChild(document.createTextNode(String(${wrapExpr(expr)})));`
					);
				} else {
					statements.push(`document.createTextNode(String(${wrapExpr(expr)}));`);
				}
				break;
			}

			case 'RegularElement':
			case 'TitleElement':
			case 'SlotElement': {
				statements.push(projectRegularDomElement(state, node, parentVar));
				break;
			}

			case 'SvelteElement': {
				statements.push(projectDynamicElement(state, node, parentVar));
				break;
			}

			case 'Component': {
				const isProjected = state.projectedComponents.has(node.name);
				statements.push(projectComponentElement(state, node, node.name, isProjected));
				break;
			}

			case 'SvelteComponent': {
				const compExpr = wrapExpr(sliceNode(state.source, node.expression));
				statements.push(projectComponentElement(state, node, compExpr, false));
				break;
			}

			case 'SvelteSelf': {
				statements.push(projectComponentElement(state, node, '__svelteComponent', true));
				break;
			}

			case 'SvelteWindow': {
				const { lines } = projectDomAttributes(state, 'window', null, node.attributes);
				statements.push(...lines);
				break;
			}

			case 'SvelteDocument': {
				const { lines } = projectDomAttributes(state, 'document', null, node.attributes);
				statements.push(...lines);
				break;
			}

			case 'SvelteBody': {
				const { lines } = projectDomAttributes(state, 'document.body', 'body', node.attributes);
				statements.push(...lines);
				break;
			}

			case 'SvelteHead': {
				const headLines = projectFragment(state, node.fragment, 'document.head', {
					invokeUnreferencedSnippets: true
				});
				if (headLines.length > 0) {
					statements.push(`{\n${indentBlock(headLines.join('\n'), 1)}\n}`);
				}
				break;
			}

			case 'SvelteFragment':
			case 'SvelteBoundary': {
				/** @type {string[]} */
				const boundaryLines = [];
				for (const attr of node.attributes) {
					if (attr.type === 'Attribute' && attr.value !== true) {
						const { expr } = projectAttributeValue(state, attr.value);
						if (attr.name === 'onerror') {
							boundaryLines.push(`${wrapExpr(expr)}(new Error("boundary"), () => {});`);
						} else {
							boundaryLines.push(`void ${wrapExpr(expr)};`);
						}
					} else if (attr.type === 'LetDirective') {
						const pattern = attr.expression ? sliceNode(state.source, attr.expression) : attr.name;
						boundaryLines.push(`const ${pattern} = ({} as any);`);
					}
				}
				boundaryLines.push(
					...projectFragment(state, node.fragment, parentVar, {
						invokeUnreferencedSnippets: true
					})
				);
				if (boundaryLines.length > 0) {
					statements.push(`{\n${indentBlock(boundaryLines.join('\n'), 1)}\n}`);
				}
				break;
			}

			case 'IfBlock': {
				statements.push(projectIfBlock(state, node, parentVar));
				break;
			}

			case 'EachBlock': {
				statements.push(projectEachBlock(state, node, parentVar));
				break;
			}

			case 'AwaitBlock': {
				statements.push(projectAwaitBlock(state, node, parentVar));
				break;
			}

			case 'KeyBlock': {
				const keyExpr = sliceNode(state.source, node.expression);
				const keyLines = [
					`void ${wrapExpr(keyExpr)};`,
					...projectFragment(state, node.fragment, parentVar, {
						invokeUnreferencedSnippets: true
					})
				];
				statements.push(`{\n${indentBlock(keyLines.join('\n'), 1)}\n}`);
				break;
			}
		}
	}

	if (options.invokeUnreferencedSnippets) {
		for (const snippet of declaredSnippets) {
			if (!renderedNames.has(snippet.name)) {
				statements.push(buildSyntheticCall(snippet.name, snippet.arity));
			}
		}
	}

	return statements;
}

/**
 * @param {string} fromDir
 * @param {string} targetPath
 * @returns {string}
 */
function toRelativeModuleSpecifier(fromDir, targetPath) {
	let rel = relative(fromDir, targetPath).replaceAll('\\', '/');
	if (!rel.startsWith('.')) {
		rel = `./${rel}`;
	}
	return rel;
}

/**
 * @param {string} rawSpecifier
 * @param {ModuleRewriteContext} ctx
 * @returns {string}
 */
function rewriteModuleSpecifier(rawSpecifier, ctx) {
	const outputDir = dirname(ctx.outputFilePath);
	const sourceDir = dirname(ctx.sourceFilePath);

	if (rawSpecifier === '#lib' || rawSpecifier.startsWith('#lib/')) {
		if (rawSpecifier.endsWith('.svelte')) {
			const subPath = rawSpecifier.slice('#lib/'.length);
			const targetOut = resolve(ctx.outDir, ctx.normalizedPrefix, 'lib', `${subPath}.ts`);
			return toRelativeModuleSpecifier(outputDir, targetOut);
		}
		return rawSpecifier;
	}

	if (rawSpecifier === '$lib' || rawSpecifier.startsWith('$lib/')) {
		const subPath = rawSpecifier === '$lib' ? '' : rawSpecifier.slice('$lib/'.length);
		if (rawSpecifier.endsWith('.svelte')) {
			const targetOut = resolve(ctx.outDir, ctx.normalizedPrefix, 'lib', `${subPath}.ts`);
			return toRelativeModuleSpecifier(outputDir, targetOut);
		}
		const targetSrc = subPath ? resolve(ctx.srcDir, 'lib', subPath) : resolve(ctx.srcDir, 'lib');
		return toRelativeModuleSpecifier(outputDir, targetSrc);
	}

	if (
		rawSpecifier === '.' ||
		rawSpecifier === '..' ||
		rawSpecifier.startsWith('./') ||
		rawSpecifier.startsWith('../')
	) {
		if (SVELTE_TYPES_SPECIFIER_PATTERN.test(rawSpecifier)) {
			const resolvedTypesTarget = resolve(sourceDir, rawSpecifier);
			const routeDir = relative(ctx.rootDir, dirname(resolvedTypesTarget)).replaceAll('\\', '/');
			const svelteKitTypesPath = resolve(ctx.rootDir, '.svelte-kit', 'types', routeDir, '$types');
			return toRelativeModuleSpecifier(outputDir, svelteKitTypesPath);
		}

		const resolvedSourceTarget = resolve(sourceDir, rawSpecifier);
		if (rawSpecifier.endsWith('.svelte')) {
			if (isPathWithin(ctx.srcDir, resolvedSourceTarget)) {
				const relInSrc = relative(ctx.srcDir, resolvedSourceTarget).replaceAll('\\', '/');
				const targetOut = resolve(ctx.outDir, ctx.normalizedPrefix, `${relInSrc}.ts`);
				return toRelativeModuleSpecifier(outputDir, targetOut);
			}
			return `${toRelativeModuleSpecifier(outputDir, resolvedSourceTarget)}.ts`;
		}

		return toRelativeModuleSpecifier(outputDir, resolvedSourceTarget);
	}

	return rawSpecifier;
}

/**
 * @param {string} originalLiteralText
 * @param {string} nextValue
 * @returns {string}
 */
function formatStringLiteralLike(originalLiteralText, nextValue) {
	const quote = originalLiteralText.startsWith("'") ? "'" : '"';
	if (quote === "'") {
		const escaped = nextValue
			.replaceAll('\\', '\\\\')
			.replaceAll("'", "\\'")
			.replaceAll('\n', '\\n')
			.replaceAll('\r', '\\r');
		return `'${escaped}'`;
	}
	return JSON.stringify(nextValue);
}

/**
 * Collect specifier span replacements within a TypeScript AST subtree.
 *
 * @param {ts.SourceFile} sourceFile
 * @param {ts.Node} rootNode
 * @param {ModuleRewriteContext} ctx
 * @returns {Array<{ start: number; end: number; text: string }>}
 */
function collectSpecifierReplacements(sourceFile, rootNode, ctx) {
	/** @type {Array<{ start: number; end: number; text: string }>} */
	const edits = [];
	/**
	 * @param {ts.StringLiteralLike} literalNode
	 * @returns {void}
	 */
	const recordLiteralRewrite = (literalNode) => {
		const nextSpecifier = rewriteModuleSpecifier(literalNode.text, ctx);
		if (nextSpecifier === literalNode.text) return;
		const start = literalNode.getStart(sourceFile);
		const end = literalNode.getEnd();
		const originalRaw = sourceFile.text.slice(start, end);
		edits.push({
			start,
			end,
			text: formatStringLiteralLike(originalRaw, nextSpecifier)
		});
	};

	/**
	 * @param {ts.Node} node
	 * @returns {void}
	 */
	const visit = (node) => {
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
			recordLiteralRewrite(node.moduleSpecifier);
		} else if (
			ts.isExportDeclaration(node) &&
			node.moduleSpecifier &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			recordLiteralRewrite(node.moduleSpecifier);
		} else if (
			ts.isCallExpression(node) &&
			node.expression.kind === ts.SyntaxKind.ImportKeyword &&
			node.arguments.length >= 1 &&
			node.arguments[0] &&
			ts.isStringLiteralLike(node.arguments[0])
		) {
			recordLiteralRewrite(node.arguments[0]);
		} else if (
			ts.isImportTypeNode(node) &&
			ts.isLiteralTypeNode(node.argument) &&
			ts.isStringLiteral(node.argument.literal)
		) {
			recordLiteralRewrite(node.argument.literal);
		}
		ts.forEachChild(node, visit);
	};
	visit(rootNode);
	return edits;
}

/**
 * Apply non-overlapping text replacements relative to `[baseStart, baseEnd]` in `sourceFile.text`.
 *
 * @param {ts.SourceFile} sourceFile
 * @param {number} baseStart
 * @param {number} baseEnd
 * @param {ReadonlyArray<{ start: number; end: number; text: string }>} edits
 * @returns {string}
 */
function applyNodeEdits(sourceFile, baseStart, baseEnd, edits) {
	const sorted = [...edits]
		.filter((edit) => edit.start >= baseStart && edit.end <= baseEnd)
		.sort((a, b) => b.start - a.start);
	let result = sourceFile.text.slice(baseStart, baseEnd);
	for (const edit of sorted) {
		const relStart = edit.start - baseStart;
		const relEnd = edit.end - baseStart;
		result = `${result.slice(0, relStart)}${edit.text}${result.slice(relEnd)}`;
	}
	return result;
}

/**
 * @param {ts.SourceFile} sourceFile
 * @param {ts.Node} node
 * @param {ModuleRewriteContext} ctx
 * @returns {string}
 */
function rewriteNodeText(sourceFile, node, ctx) {
	const start = node.getStart(sourceFile);
	const end = node.getEnd();
	const edits = collectSpecifierReplacements(sourceFile, node, ctx);
	return applyNodeEdits(sourceFile, start, end, edits);
}

/**
 * @param {ts.BindingName} nameNode
 * @param {Set<string>} target
 * @returns {void}
 */
function collectTsBindingNames(nameNode, target) {
	if (ts.isIdentifier(nameNode)) {
		target.add(nameNode.text);
		return;
	}
	for (const element of nameNode.elements) {
		if (ts.isOmittedExpression(element)) continue;
		collectTsBindingNames(element.name, target);
	}
}

/**
 * @param {ts.ImportDeclaration} stmt
 * @returns {string[]}
 */
function collectImportedValueNames(stmt) {
	/** @type {string[]} */
	const names = [];
	const clause = stmt.importClause;
	if (!clause || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return names;
	if (clause.name) {
		names.push(clause.name.text);
	}
	const bindings = clause.namedBindings;
	if (!bindings) return names;
	if (ts.isNamespaceImport(bindings)) {
		names.push(bindings.name.text);
	} else if (ts.isNamedImports(bindings)) {
		for (const spec of bindings.elements) {
			if (!spec.isTypeOnly) {
				names.push(spec.name.text);
			}
		}
	}
	return names;
}

/**
 * @param {ts.Node} rootNode
 * @returns {boolean}
 */
function subtreeReferencesSvelteModule(rootNode) {
	let found = false;
	/**
	 * @param {ts.Node} node
	 * @returns {void}
	 */
	const visit = (node) => {
		if (found) return;
		if (
			ts.isCallExpression(node) &&
			node.expression.kind === ts.SyntaxKind.ImportKeyword &&
			node.arguments[0] &&
			ts.isStringLiteralLike(node.arguments[0]) &&
			node.arguments[0].text.endsWith('.svelte')
		) {
			found = true;
			return;
		}
		if (
			ts.isImportTypeNode(node) &&
			ts.isLiteralTypeNode(node.argument) &&
			ts.isStringLiteral(node.argument.literal) &&
			node.argument.literal.text.endsWith('.svelte')
		) {
			found = true;
			return;
		}
		ts.forEachChild(node, visit);
	};
	visit(rootNode);
	return found;
}

/**
 * @param {readonly (ts.SourceFile | null)[]} sourceFiles
 * @returns {Set<string>}
 */
function collectProjectedComponentNames(sourceFiles) {
	/** @type {Set<string>} */
	const names = new Set();
	for (const sf of sourceFiles) {
		if (!sf) continue;
		for (const stmt of sf.statements) {
			if (
				ts.isImportDeclaration(stmt) &&
				ts.isStringLiteral(stmt.moduleSpecifier) &&
				stmt.moduleSpecifier.text.endsWith('.svelte') &&
				stmt.importClause &&
				stmt.importClause.phaseModifier !== ts.SyntaxKind.TypeKeyword &&
				stmt.importClause.name
			) {
				names.add(stmt.importClause.name.text);
			} else if (ts.isVariableStatement(stmt)) {
				for (const decl of stmt.declarationList.declarations) {
					if (ts.isIdentifier(decl.name) && subtreeReferencesSvelteModule(decl)) {
						names.add(decl.name.text);
					}
				}
			}
		}
	}
	return names;
}

/**
 * Collect base store names (`foo` for `$foo`) referenced in module, instance, or template ASTs.
 *
 * @param {readonly (ts.SourceFile | null)[]} sourceFiles
 * @returns {Set<string>}
 */
function collectReferencedStoreNames(sourceFiles) {
	/** @type {Set<string>} */
	const referencedDollarNames = new Set();
	/** @type {Set<string>} */
	const declaredDollarNames = new Set();

	for (const sf of sourceFiles) {
		if (!sf) continue;
		/**
		 * @param {ts.Node} node
		 * @returns {void}
		 */
		const visit = (node) => {
			if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) {
				/** @type {Set<string>} */
				const bound = new Set();
				collectTsBindingNames(node.name, bound);
				for (const item of bound) {
					if (item.startsWith('$')) declaredDollarNames.add(item);
				}
			} else if (
				(ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
				node.name?.text.startsWith('$')
			) {
				declaredDollarNames.add(node.name.text);
			} else if (ts.isImportDeclaration(node)) {
				for (const imported of collectImportedValueNames(node)) {
					if (imported.startsWith('$')) declaredDollarNames.add(imported);
				}
			}

			if (ts.isIdentifier(node)) {
				const text = node.text;
				if (
					STORE_REFERENCE_PATTERN.test(text) &&
					!text.startsWith('$$') &&
					!SVELTE_RUNE_NAMES.has(text)
				) {
					const parent = node.parent;
					const isPropAccessName =
						parent && ts.isPropertyAccessExpression(parent) && parent.name === node;
					const isObjectPropKey = parent && ts.isPropertyAssignment(parent) && parent.name === node;
					const isTypeNode = parent && ts.isTypeNode(parent);
					if (!isPropAccessName && !isObjectPropKey && !isTypeNode) {
						referencedDollarNames.add(text);
					}
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(sf);
	}

	/** @type {Set<string>} */
	const storeBaseNames = new Set();
	for (const dollarName of referencedDollarNames) {
		if (!declaredDollarNames.has(dollarName)) {
			storeBaseNames.add(dollarName.slice(1));
		}
	}
	return storeBaseNames;
}

/**
 * @param {SvelteScript | null} scriptNode
 * @returns {{
 *   rawGenerics: string;
 *   genericNames: Set<string>;
 *   fnTypeParams: string;
 *   aliasTypeParams: string;
 *   aliasTypeArgs: string;
 * }}
 */
function parseScriptGenerics(scriptNode) {
	/** @type {Set<string>} */
	const genericNames = new Set();
	if (!scriptNode) {
		return {
			rawGenerics: '',
			genericNames,
			fnTypeParams: '',
			aliasTypeParams: '',
			aliasTypeArgs: ''
		};
	}

	let rawGenerics = '';
	for (const attr of scriptNode.attributes) {
		if (attr.type === 'Attribute' && attr.name === 'generics' && Array.isArray(attr.value)) {
			rawGenerics = attr.value
				.map((chunk) => (chunk.type === 'Text' ? chunk.data : ''))
				.join('')
				.trim();
			break;
		}
	}

	if (!rawGenerics) {
		return {
			rawGenerics: '',
			genericNames,
			fnTypeParams: '',
			aliasTypeParams: '',
			aliasTypeArgs: ''
		};
	}

	const probeCode = `type __SvelteGenericProbe<${rawGenerics}> = 0;`;
	const probeSf = ts.createSourceFile(
		'__generics.ts',
		probeCode,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TS
	);
	const decl = probeSf.statements[0];
	if (!decl || !ts.isTypeAliasDeclaration(decl) || !decl.typeParameters) {
		return {
			rawGenerics,
			genericNames,
			fnTypeParams: `<${rawGenerics}>`,
			aliasTypeParams: `<${rawGenerics}>`,
			aliasTypeArgs: ''
		};
	}

	/** @type {string[]} */
	const aliasParams = [];
	/** @type {string[]} */
	const aliasArgs = [];
	for (const tp of decl.typeParameters) {
		genericNames.add(tp.name.text);
		aliasArgs.push(tp.name.text);
		const tpText = tp.getText(probeSf);
		aliasParams.push(tp.default ? tpText : `${tpText} = any`);
	}

	return {
		rawGenerics,
		genericNames,
		fnTypeParams: `<${rawGenerics}>`,
		aliasTypeParams: `<${aliasParams.join(', ')}>`,
		aliasTypeArgs: `<${aliasArgs.join(', ')}>`
	};
}

/**
 * Check whether a type/interface declaration references any `<script generics>` type parameter.
 *
 * @param {ts.TypeAliasDeclaration | ts.InterfaceDeclaration} decl
 * @param {ReadonlySet<string>} genericNames
 * @returns {boolean}
 */
function declarationReferencesComponentGenerics(decl, genericNames) {
	if (genericNames.size === 0) return false;
	/** @type {Set<string>} */
	const localTypeParams = new Set();
	if (decl.typeParameters) {
		for (const tp of decl.typeParameters) {
			localTypeParams.add(tp.name.text);
		}
	}
	let references = false;
	/**
	 * @param {ts.Node} node
	 * @param {ReadonlySet<string>} shadowed
	 * @returns {void}
	 */
	const visit = (node, shadowed) => {
		if (references) return;
		let nextShadowed = shadowed;
		if (
			(ts.isFunctionTypeNode(node) ||
				ts.isMethodSignature(node) ||
				ts.isCallSignatureDeclaration(node) ||
				ts.isMappedTypeNode(node)) &&
			'typeParameters' in node &&
			node.typeParameters
		) {
			const copy = new Set(shadowed);
			const params = /** @type {ts.NodeArray<ts.TypeParameterDeclaration>} */ (node.typeParameters);
			for (const tp of params) {
				copy.add(tp.name.text);
			}
			nextShadowed = copy;
		} else if (ts.isMappedTypeNode(node)) {
			const copy = new Set(shadowed);
			copy.add(node.typeParameter.name.text);
			nextShadowed = copy;
		}
		if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
			const name = node.typeName.text;
			if (genericNames.has(name) && !nextShadowed.has(name)) {
				references = true;
				return;
			}
		}
		ts.forEachChild(node, (child) => visit(child, nextShadowed));
	};
	if (ts.isTypeAliasDeclaration(decl)) {
		visit(decl.type, localTypeParams);
	} else {
		if (decl.heritageClauses) {
			for (const clause of decl.heritageClauses) {
				visit(clause, localTypeParams);
			}
		}
		for (const member of decl.members) {
			visit(member, localTypeParams);
		}
	}
	return references;
}

/**
 * @param {ts.Statement} stmt
 * @returns {ts.Modifier | null}
 */
function findExportModifier(stmt) {
	if (!ts.canHaveModifiers(stmt)) return null;
	const modifiers = ts.getModifiers(stmt);
	if (!modifiers) return null;
	return modifiers.find((mod) => mod.kind === ts.SyntaxKind.ExportKeyword) ?? null;
}

/**
 * Strip the `export` modifier from a declaration statement while applying specifier rewrites.
 *
 * @param {ts.SourceFile} sf
 * @param {ts.Statement} stmt
 * @param {ts.Modifier} exportMod
 * @param {ModuleRewriteContext} ctx
 * @returns {string}
 */
function stripExportAndRewrite(sf, stmt, exportMod, ctx) {
	const baseStart = stmt.getStart(sf);
	const baseEnd = stmt.getEnd();
	const edits = collectSpecifierReplacements(sf, stmt, ctx);
	let removeEnd = exportMod.getEnd();
	while (removeEnd < baseEnd && (sf.text[removeEnd] === ' ' || sf.text[removeEnd] === '\t')) {
		removeEnd += 1;
	}
	edits.push({
		start: exportMod.getStart(sf),
		end: removeEnd,
		text: ''
	});
	return applyNodeEdits(sf, baseStart, baseEnd, edits);
}

/**
 * Transform `<script module>` statements at module top level, rewriting specifiers and emitting store subscriptions.
 *
 * @param {ts.SourceFile} moduleSf
 * @param {ModuleRewriteContext} ctx
 * @param {ReadonlySet<string>} neededStores
 * @param {Set<string>} emittedStores
 * @returns {string[]}
 */
function transformModuleScript(moduleSf, ctx, neededStores, emittedStores) {
	/** @type {string[]} */
	const out = [];
	/**
	 * @param {Iterable<string>} candidateNames
	 * @returns {void}
	 */
	const appendStoreSubscriptions = (candidateNames) => {
		for (const name of candidateNames) {
			if (neededStores.has(name) && !emittedStores.has(name)) {
				emittedStores.add(name);
				out.push(`let $${name} = __svelte_store_get(${name});`);
			}
		}
	};

	for (const stmt of moduleSf.statements) {
		if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
			if (!stmt.importClause && STYLESHEET_SPECIFIER_PATTERN.test(stmt.moduleSpecifier.text)) {
				continue;
			}
			out.push(rewriteNodeText(moduleSf, stmt, ctx));
			appendStoreSubscriptions(collectImportedValueNames(stmt));
			continue;
		}

		out.push(rewriteNodeText(moduleSf, stmt, ctx));
		if (ts.isVariableStatement(stmt)) {
			/** @type {Set<string>} */
			const declared = new Set();
			for (const decl of stmt.declarationList.declarations) {
				collectTsBindingNames(decl.name, declared);
			}
			appendStoreSubscriptions(declared);
		}
	}

	return out;
}

/**
 * Transform `<script>` statements into hoisted module declarations, `__svelteComponent` body statements,
 * `$props()` input type, and runtime component exports.
 *
 * @param {ts.SourceFile} instanceSf
 * @param {ModuleRewriteContext} ctx
 * @param {ReadonlySet<string>} genericNames
 * @param {ReadonlySet<string>} neededStores
 * @param {Set<string>} emittedModuleStores
 * @returns {{
 *   hoistedStatements: string[];
 *   bodyStatements: string[];
 *   propsType: string;
 *   runtimeExports: RuntimeExportEntry[];
 *   bindableProps: Array<{ propKey: string; localName: string }>;
 * }}
 */
function transformInstanceScript(instanceSf, ctx, genericNames, neededStores, emittedModuleStores) {
	/** @type {string[]} */
	const hoistedStatements = [];
	/** @type {string[]} */
	const bodyStatements = [];
	/** @type {RuntimeExportEntry[]} */
	const runtimeExports = [];
	/** @type {Array<{ propKey: string; localName: string }>} */
	const bindableProps = [];
	/** @type {Set<string>} */
	const emittedLocalStores = new Set(emittedModuleStores);
	/** @type {Map<string, string>} */
	const genericLocalTypeDefinitions = new Map();
	let propsType = 'Record<string, any>';

	for (const stmt of instanceSf.statements) {
		if (
			(ts.isTypeAliasDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) &&
			declarationReferencesComponentGenerics(stmt, genericNames)
		) {
			if (ts.isTypeAliasDeclaration(stmt) && !stmt.typeParameters) {
				genericLocalTypeDefinitions.set(
					stmt.name.text,
					rewriteNodeText(instanceSf, stmt.type, ctx)
				);
			} else if (ts.isInterfaceDeclaration(stmt) && !stmt.typeParameters && !stmt.heritageClauses) {
				const openBrace = instanceSf.text.indexOf('{', stmt.name.getEnd());
				if (openBrace !== -1) {
					const edits = collectSpecifierReplacements(instanceSf, stmt, ctx);
					genericLocalTypeDefinitions.set(
						stmt.name.text,
						applyNodeEdits(instanceSf, openBrace, stmt.getEnd(), edits)
					);
				}
			}
		}
	}

	/**
	 * @param {string[]} targetList
	 * @param {Iterable<string>} candidateNames
	 * @param {boolean} isModuleScope
	 * @returns {void}
	 */
	const appendStoreSubscriptions = (targetList, candidateNames, isModuleScope) => {
		for (const name of candidateNames) {
			if (neededStores.has(name) && !emittedLocalStores.has(name)) {
				emittedLocalStores.add(name);
				if (isModuleScope) {
					emittedModuleStores.add(name);
				}
				targetList.push(`let $${name} = __svelte_store_get(${name});`);
			}
		}
	};

	for (const stmt of instanceSf.statements) {
		if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
			if (!stmt.importClause && STYLESHEET_SPECIFIER_PATTERN.test(stmt.moduleSpecifier.text)) {
				continue;
			}
			hoistedStatements.push(rewriteNodeText(instanceSf, stmt, ctx));
			appendStoreSubscriptions(hoistedStatements, collectImportedValueNames(stmt), true);
			continue;
		}

		if (ts.isExportDeclaration(stmt)) {
			if (stmt.moduleSpecifier || stmt.isTypeOnly) {
				hoistedStatements.push(rewriteNodeText(instanceSf, stmt, ctx));
				continue;
			}
			if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
				/** @type {string[]} */
				const typeSpecs = [];
				for (const spec of stmt.exportClause.elements) {
					if (spec.isTypeOnly) {
						const rawSpec = spec.propertyName
							? `${spec.propertyName.text} as ${spec.name.text}`
							: spec.name.text;
						typeSpecs.push(rawSpec);
					} else {
						runtimeExports.push({
							exportedName: spec.name.text,
							localName: (spec.propertyName ?? spec.name).text
						});
					}
				}
				if (typeSpecs.length > 0) {
					hoistedStatements.push(`export type { ${typeSpecs.join(', ')} };`);
				}
				continue;
			}
		}

		if (ts.isTypeAliasDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) {
			if (!declarationReferencesComponentGenerics(stmt, genericNames)) {
				hoistedStatements.push(rewriteNodeText(instanceSf, stmt, ctx));
			} else {
				const exportMod = findExportModifier(stmt);
				bodyStatements.push(
					exportMod
						? stripExportAndRewrite(instanceSf, stmt, exportMod, ctx)
						: rewriteNodeText(instanceSf, stmt, ctx)
				);
			}
			continue;
		}

		if (ts.isVariableStatement(stmt)) {
			const baseStart = stmt.getStart(instanceSf);
			const baseEnd = stmt.getEnd();
			const edits = collectSpecifierReplacements(instanceSf, stmt, ctx);
			const exportMod = findExportModifier(stmt);
			if (exportMod) {
				let removeEnd = exportMod.getEnd();
				while (
					removeEnd < baseEnd &&
					(instanceSf.text[removeEnd] === ' ' || instanceSf.text[removeEnd] === '\t')
				) {
					removeEnd += 1;
				}
				edits.push({
					start: exportMod.getStart(instanceSf),
					end: removeEnd,
					text: ''
				});
			}

			/** @type {Set<string>} */
			const declaredNames = new Set();
			for (const decl of stmt.declarationList.declarations) {
				collectTsBindingNames(decl.name, declaredNames);

				const unwrappedPropsInit =
					decl.initializer && ts.isAsExpression(decl.initializer)
						? decl.initializer.expression
						: decl.initializer;
				if (
					unwrappedPropsInit &&
					ts.isCallExpression(unwrappedPropsInit) &&
					ts.isIdentifier(unwrappedPropsInit.expression) &&
					unwrappedPropsInit.expression.text === '$props'
				) {
					if (ts.isObjectBindingPattern(decl.name)) {
						for (const element of decl.name.elements) {
							if (!ts.isIdentifier(element.name) || !element.initializer) continue;
							const unwrappedBindable = ts.isAsExpression(element.initializer)
								? element.initializer.expression
								: element.initializer;
							if (
								ts.isCallExpression(unwrappedBindable) &&
								ts.isIdentifier(unwrappedBindable.expression) &&
								unwrappedBindable.expression.text === '$bindable'
							) {
								const localName = element.name.text;
								let propKey = localName;
								if (element.propertyName) {
									if (
										ts.isIdentifier(element.propertyName) ||
										ts.isStringLiteral(element.propertyName) ||
										ts.isNumericLiteral(element.propertyName)
									) {
										propKey = element.propertyName.text;
									}
								}
								bindableProps.push({ propKey, localName });
							}
						}
					}
					const callNode = unwrappedPropsInit;
					let resolvedPropsType = 'Record<string, any>';
					if (decl.type) {
						if (
							ts.isTypeReferenceNode(decl.type) &&
							ts.isIdentifier(decl.type.typeName) &&
							!decl.type.typeArguments &&
							genericLocalTypeDefinitions.has(decl.type.typeName.text)
						) {
							resolvedPropsType = `(${genericLocalTypeDefinitions.get(decl.type.typeName.text)})`;
						} else {
							resolvedPropsType = rewriteNodeText(instanceSf, decl.type, ctx);
						}
					} else if (decl.initializer && ts.isAsExpression(decl.initializer)) {
						const asType = decl.initializer.type;
						if (
							ts.isTypeReferenceNode(asType) &&
							ts.isIdentifier(asType.typeName) &&
							!asType.typeArguments &&
							genericLocalTypeDefinitions.has(asType.typeName.text)
						) {
							resolvedPropsType = `(${genericLocalTypeDefinitions.get(asType.typeName.text)})`;
						} else {
							resolvedPropsType = rewriteNodeText(instanceSf, asType, ctx);
						}
					} else if (callNode.typeArguments && callNode.typeArguments[0]) {
						const typeArg = callNode.typeArguments[0];
						if (
							ts.isTypeReferenceNode(typeArg) &&
							ts.isIdentifier(typeArg.typeName) &&
							!typeArg.typeArguments &&
							genericLocalTypeDefinitions.has(typeArg.typeName.text)
						) {
							resolvedPropsType = `(${genericLocalTypeDefinitions.get(typeArg.typeName.text)})`;
						} else {
							resolvedPropsType = rewriteNodeText(instanceSf, typeArg, ctx);
						}
					}
					edits.push({
						start: callNode.getStart(instanceSf),
						end: callNode.getEnd(),
						text: '__svelte_input_props'
					});
					propsType = resolvedPropsType;
				}
			}

			if (exportMod) {
				for (const name of declaredNames) {
					runtimeExports.push({ exportedName: name, localName: name });
				}
			}

			bodyStatements.push(applyNodeEdits(instanceSf, baseStart, baseEnd, edits));
			appendStoreSubscriptions(bodyStatements, declaredNames, false);
			continue;
		}

		if (
			ts.isFunctionDeclaration(stmt) ||
			ts.isClassDeclaration(stmt) ||
			ts.isEnumDeclaration(stmt)
		) {
			const exportMod = findExportModifier(stmt);
			if (exportMod) {
				if (stmt.name) {
					runtimeExports.push({
						exportedName: stmt.name.text,
						localName: stmt.name.text
					});
				}
				bodyStatements.push(stripExportAndRewrite(instanceSf, stmt, exportMod, ctx));
			} else {
				bodyStatements.push(rewriteNodeText(instanceSf, stmt, ctx));
			}
			continue;
		}

		bodyStatements.push(rewriteNodeText(instanceSf, stmt, ctx));
	}

	return {
		hoistedStatements,
		bodyStatements,
		propsType,
		runtimeExports,
		bindableProps
	};
}

/**
 * Project a single Svelte component source string into an unminified TypeScript module for CodeQL.
 *
 * @param {string} source
 * @param {{
 *   filename?: string;
 *   rootDir?: string;
 *   srcDir?: string;
 *   outDir?: string;
 *   sourcePath?: string;
 *   outputPath?: string;
 * }} [options]
 * @returns {string}
 */
export function projectSvelteSource(source, options = {}) {
	const filename = (options.filename ?? 'Component.svelte').replaceAll('\\', '/');
	const rootDir = resolve(options.rootDir ?? process.cwd());
	const srcDir = resolve(rootDir, options.srcDir ?? DEFAULT_SOURCE_DIR);
	const outDir = resolve(rootDir, options.outDir ?? DEFAULT_OUTPUT_DIR);
	const srcPrefix = relative(rootDir, srcDir).replaceAll('\\', '/');
	const normalizedPrefix =
		srcPrefix && !srcPrefix.startsWith('..') ? posix.normalize(srcPrefix) : DEFAULT_SOURCE_DIR;
	const sourceFilePath = options.sourcePath
		? resolve(options.sourcePath)
		: isAbsolute(filename)
			? filename
			: filename.startsWith(`${normalizedPrefix}/`)
				? resolve(rootDir, filename)
				: resolve(srcDir, filename);
	const relFromSrc = isPathWithin(srcDir, sourceFilePath)
		? relative(srcDir, sourceFilePath).replaceAll('\\', '/')
		: filename;
	const outputFilePath = options.outputPath
		? resolve(options.outputPath)
		: resolve(outDir, posix.join(normalizedPrefix, `${relFromSrc}.ts`));

	/** @type {ModuleRewriteContext} */
	const rewriteCtx = {
		rootDir,
		srcDir,
		outDir,
		normalizedPrefix,
		sourceFilePath,
		outputFilePath
	};

	/** @type {SvelteRoot} */
	const ast = parse(source, { filename, modern: true });

	const moduleRaw = ast.module ? sliceNode(source, ast.module.content).trim() : '';
	const instanceRaw = ast.instance ? sliceNode(source, ast.instance.content).trim() : '';

	const moduleSf =
		moduleRaw && moduleRaw !== 'undefined'
			? ts.createSourceFile(
					`${filename}.module.ts`,
					moduleRaw,
					ts.ScriptTarget.Latest,
					true,
					ts.ScriptKind.TS
				)
			: null;
	const instanceSf =
		instanceRaw && instanceRaw !== 'undefined'
			? ts.createSourceFile(
					`${filename}.instance.ts`,
					instanceRaw,
					ts.ScriptTarget.Latest,
					true,
					ts.ScriptKind.TS
				)
			: null;

	const projectedComponents = collectProjectedComponentNames([moduleSf, instanceSf]);
	const genericsInfo = parseScriptGenerics(ast.instance);

	/** @type {ProjectionState} */
	const state = {
		nextId: 0,
		source,
		projectedComponents,
		activeGuards: []
	};

	const templateStatements = projectFragment(state, ast.fragment, null, {
		invokeUnreferencedSnippets: true
	});
	const templateCodeForScan = templateStatements.join('\n');
	const templateSf = templateCodeForScan
		? ts.createSourceFile(
				`${filename}.template.ts`,
				templateCodeForScan,
				ts.ScriptTarget.Latest,
				true,
				ts.ScriptKind.TS
			)
		: null;

	const neededStores = collectReferencedStoreNames([moduleSf, instanceSf, templateSf]);
	/** @type {Set<string>} */
	const emittedModuleStores = new Set();

	/** @type {string[]} */
	const sections = [`// Svelte component projection for CodeQL: ${filename}`, RUNE_PRELUDE];

	if (moduleSf) {
		const moduleStatements = transformModuleScript(
			moduleSf,
			rewriteCtx,
			neededStores,
			emittedModuleStores
		);
		if (moduleStatements.length > 0) {
			sections.push(`// <script module>\n${moduleStatements.join('\n')}`);
		}
	}

	/** @type {string[]} */
	let hoistedInstanceStatements = [];
	/** @type {string[]} */
	let instanceBodyStatements = [];
	let propsType = 'Record<string, any>';
	/** @type {RuntimeExportEntry[]} */
	let runtimeExports = [];
	/** @type {Array<{ propKey: string; localName: string }>} */
	let bindableProps = [];

	if (instanceSf) {
		const transformed = transformInstanceScript(
			instanceSf,
			rewriteCtx,
			genericsInfo.genericNames,
			neededStores,
			emittedModuleStores
		);
		hoistedInstanceStatements = transformed.hoistedStatements;
		instanceBodyStatements = transformed.bodyStatements;
		propsType = transformed.propsType;
		runtimeExports = transformed.runtimeExports;
		bindableProps = transformed.bindableProps;
	}

	if (hoistedInstanceStatements.length > 0) {
		sections.push(`// <script> module declarations\n${hoistedInstanceStatements.join('\n')}`);
	}

	const templateBody = indentBlock(templateStatements.join('\n'), 1);
	const templateFnCode = templateBody
		? `function __svelteTemplate(): void {\n${templateBody}\n}\n__svelteTemplate();`
		: 'function __svelteTemplate(): void {}\n__svelteTemplate();';

	const returnObjectEntries = runtimeExports.map((entry) =>
		entry.exportedName === entry.localName
			? entry.localName
			: `${formatObjectKey(entry.exportedName)}: ${entry.localName}`
	);
	const returnStmt =
		returnObjectEntries.length > 0 ? `return { ${returnObjectEntries.join(', ')} };` : 'return {};';

	const bindableWriteBacks = bindableProps.map(
		({ propKey, localName }) =>
			`(__svelte_input_props as Record<string, any>)[${JSON.stringify(propKey)}] = ${localName};`
	);

	const componentInnerParts = [
		...(instanceBodyStatements.length > 0 ? [instanceBodyStatements.join('\n')] : []),
		templateFnCode,
		...(bindableWriteBacks.length > 0 ? [bindableWriteBacks.join('\n')] : []),
		returnStmt
	];
	const indentedComponentBody = indentBlock(componentInnerParts.join('\n\n'), 1);

	const mergedTypeLine = genericsInfo.aliasTypeParams
		? `type __svelteComponent${genericsInfo.aliasTypeParams} = ReturnType<typeof __svelteComponent${genericsInfo.aliasTypeArgs}>;`
		: 'type __svelteComponent = ReturnType<typeof __svelteComponent>;';

	sections.push(
		[
			`function __svelteComponent${genericsInfo.fnTypeParams}(__svelte_input_props: ${propsType}) {`,
			indentedComponentBody,
			'}',
			mergedTypeLine,
			'export default __svelteComponent;',
			'__svelteComponent({} as any);'
		].join('\n')
	);

	return `${sections.join('\n\n')}\n`;
}

/**
 * Project every `.svelte` file in `srcDir` into disposable `.ts` modules under `outDir`.
 *
 * @param {{
 *   rootDir?: string;
 *   srcDir?: string;
 *   outDir?: string;
 * }} [options]
 * @returns {{
 *   sourceFiles: string[];
 *   outputFiles: string[];
 * }}
 */
export function projectSvelteDirectory(options = {}) {
	const rootDir = resolve(options.rootDir ?? process.cwd());
	const srcDir = resolve(rootDir, options.srcDir ?? DEFAULT_SOURCE_DIR);
	const outDir = resolve(rootDir, options.outDir ?? DEFAULT_OUTPUT_DIR);

	if (isPathWithin(srcDir, outDir) || isPathWithin(outDir, srcDir)) {
		throw new Error(
			`Refusing projection output directory that overlaps the Svelte source directory: ${outDir}`
		);
	}

	const discovered = globSync('**/*.svelte', { cwd: srcDir })
		.map((entry) => entry.replaceAll('\\', '/'))
		.sort();

	prepareProjectionDirectory(outDir);

	/** @type {string[]} */
	const sourceFiles = [];
	/** @type {string[]} */
	const outputFiles = [];

	const srcPrefix = relative(rootDir, srcDir).replaceAll('\\', '/');
	const normalizedPrefix =
		srcPrefix && !srcPrefix.startsWith('..') ? posix.normalize(srcPrefix) : DEFAULT_SOURCE_DIR;

	for (const relativeSvelte of discovered) {
		const absInput = resolve(srcDir, relativeSvelte);
		const displayPath = posix.join(normalizedPrefix, relativeSvelte);
		const relOutput = posix.join(normalizedPrefix, `${relativeSvelte}.ts`);
		const absOutput = resolve(outDir, relOutput);
		const projectedTs = projectSvelteSource(readFileSync(absInput, 'utf8'), {
			filename: displayPath,
			rootDir,
			srcDir,
			outDir,
			sourcePath: absInput,
			outputPath: absOutput
		});
		mkdirSync(dirname(absOutput), { recursive: true });
		writeFileSync(absOutput, projectedTs, 'utf8');
		sourceFiles.push(displayPath);
		outputFiles.push(absOutput);
	}

	return { sourceFiles, outputFiles };
}

/**
 * @param {readonly string[]} argv
 * @returns {{ rootDir?: string; srcDir?: string; outDir?: string }}
 */
export function parseCliArgs(argv) {
	/** @type {{ rootDir?: string; srcDir?: string; outDir?: string }} */
	const parsed = {};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--root' && i + 1 < argv.length) {
			i += 1;
			parsed.rootDir = argv[i];
		} else if (arg?.startsWith('--root=')) {
			parsed.rootDir = arg.slice('--root='.length);
		} else if (arg === '--src-dir' && i + 1 < argv.length) {
			i += 1;
			parsed.srcDir = argv[i];
		} else if (arg?.startsWith('--src-dir=')) {
			parsed.srcDir = arg.slice('--src-dir='.length);
		} else if (arg === '--out-dir' && i + 1 < argv.length) {
			i += 1;
			parsed.outDir = argv[i];
		} else if (arg?.startsWith('--out-dir=')) {
			parsed.outDir = arg.slice('--out-dir='.length);
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return parsed;
}

if (import.meta.main) {
	const cliOptions = parseCliArgs(process.argv.slice(2));
	const { outputFiles } = projectSvelteDirectory(cliOptions);
	console.log(`Projected ${outputFiles.length} Svelte component(s) for CodeQL.`);
}

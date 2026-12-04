import {
	existsSync,
	globSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmdirSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import { dirname, isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'svelte/compiler';

export const DEFAULT_SOURCE_DIR = 'src';
export const DEFAULT_OUTPUT_DIR = 'codeql-svelte';

const PROJECTION_MARKER = '.flavorithm-codeql-projection';
const PROJECTION_MARKER_CONTENT = 'flavorithm-codeql-projection-v1\n';

/**
 * @typedef {import('svelte/compiler').AST.Root} SvelteRoot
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
 * }} ProjectionState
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

const IDENTIFIER_PATTERN = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;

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
	'}'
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
					const args = capture
						? `${JSON.stringify(eventName)}, ${wrapExpr(expr)}, true`
						: `${JSON.stringify(eventName)}, ${wrapExpr(expr)}`;
					lines.push(`${targetVar}.addEventListener(${args});`);
					break;
				}

				const lowerName = attr.name.toLowerCase();
				const { expr, isStaticString } = projectAttributeValue(state, attr.value);
				const matchingTags = ELEMENT_DOM_PROPERTY_SINKS.get(lowerName);
				const domProp = ATTRIBUTE_TO_DOM_PROPERTY.get(lowerName);

				if (normalizedTag && matchingTags?.has(normalizedTag) && domProp) {
					if (domProp === 'value' && !isStaticString) {
						lines.push(`${targetVar}.${domProp} = String(${wrapExpr(expr)});`);
					} else {
						lines.push(`${targetVar}.${domProp} = ${wrapExpr(expr)};`);
					}
				} else if (!normalizedTag && URL_OR_HTML_ATTRIBUTES.has(lowerName)) {
					lines.push(
						`${targetVar}.setAttribute(${JSON.stringify(attr.name)}, ${wrapExpr(expr)} as string);`
					);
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
					lines.push(
						`${targetVar}.addEventListener(${JSON.stringify(attr.name)}, ${wrapExpr(handlerExpr)});`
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
	const params = node.parameters.map((param) => sliceNode(state.source, param).trim()).join(', ');
	const bodyLines = projectFragment(state, node.body, null, { invokeUnreferencedSnippets: true });
	const bodyText = indentBlock(bodyLines.join('\n'), 1);
	const code = bodyText
		? `function ${name}${typeParams}(${params}) {\n${bodyText}\n}`
		: `function ${name}${typeParams}(${params}) {}`;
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
 * @returns {string}
 */
function projectComponentElement(state, node, calleeExpr) {
	/** @type {string[]} */
	const scopeLines = [];
	/** @type {string[]} */
	const propEntries = [];
	/** @type {string[]} */
	const postCallLines = [];
	/** @type {Set<string>} */
	const explicitPropNames = new Set();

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
				explicitPropNames.add(attr.name);
				const rawExpr = /** @type {{ type?: string; expressions?: unknown[] }} */ (attr.expression);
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
					if (attr.name !== 'this') {
						const nextVal = nextIdentifier(state, 'bound');
						postCallLines.push(
							`((${nextVal}: any) => { ${targetExpr} = ${nextVal}; })(${wrapExpr(targetExpr)});`
						);
					}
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
		const indented = indentBlock(childBody.join('\n'), 1);
		scopeLines.push(
			indented
				? `const ${childrenFn} = () => {\n${indented}\n};`
				: `const ${childrenFn} = () => {};`
		);
		scopeLines.push(`${childrenFn}();`);
		if (!explicitPropNames.has('children')) {
			propEntries.push(`children: ${childrenFn}`);
		}
	}

	const propsLiteral =
		propEntries.length > 0 ? `{\n${indentBlock(propEntries.join(',\n'), 1)}\n}` : '{}';
	scopeLines.push(`(${calleeExpr} as any)(${propsLiteral});`);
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
	const lines = [`const ${elVar} = document.createElement(${tagExpr});`];
	if (parentVar) {
		lines.push(`${parentVar}.appendChild(${elVar});`);
	}
	const { lines: attrLines, letBindings } = projectDomAttributes(
		state,
		elVar,
		null,
		node.attributes
	);
	lines.push(...letBindings, ...attrLines);
	lines.push(...projectFragment(state, node.fragment, elVar, { invokeUnreferencedSnippets: true }));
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
	const lines = [`const ${elVar} = document.createElement(${JSON.stringify(node.name)});`];
	if (parentVar) {
		lines.push(`${parentVar}.appendChild(${elVar});`);
	}
	const { lines: attrLines, letBindings } = projectDomAttributes(
		state,
		elVar,
		node.name,
		node.attributes
	);
	lines.push(...letBindings, ...attrLines);
	lines.push(...projectFragment(state, node.fragment, elVar, { invokeUnreferencedSnippets: true }));
	return `{\n${indentBlock(lines.join('\n'), 1)}\n}`;
}

/**
 * @param {ProjectionState} state
 * @param {SvelteIfBlock} node
 * @param {string | null} parentVar
 * @returns {string}
 */
function projectIfBlock(state, node, parentVar) {
	const testExpr = sliceNode(state.source, node.test);
	const consequentLines = projectFragment(state, node.consequent, parentVar, {
		invokeUnreferencedSnippets: true
	});
	const consequentBody = indentBlock(consequentLines.join('\n'), 1);
	let result = consequentBody ? `if (${testExpr}) {\n${consequentBody}\n}` : `if (${testExpr}) {}`;

	if (node.alternate) {
		if (
			node.alternate.nodes.length === 1 &&
			node.alternate.nodes[0]?.type === 'IfBlock' &&
			node.alternate.nodes[0].elseif
		) {
			result += ` else ${projectIfBlock(state, node.alternate.nodes[0], parentVar)}`;
		} else {
			const alternateLines = projectFragment(state, node.alternate, parentVar, {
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
	const contextPattern = node.context
		? sliceNode(state.source, node.context).trim()
		: nextIdentifier(state, 'item');
	const indexName = node.index?.trim() || null;

	/** @type {string[]} */
	const loopBodyLines = [];
	if (!node.context) {
		loopBodyLines.push(`void ${contextPattern};`);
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
		? `for (const ${contextPattern} of ${collectionExpr}) {\n${indentedLoopBody}\n}`
		: `for (const ${contextPattern} of ${collectionExpr}) {}`;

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
		const valueParam = node.value ? sliceNode(state.source, node.value).trim() : '';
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
		const errorParam = node.error ? sliceNode(state.source, node.error).trim() : '';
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
					statements.push(`${callExpr};`);
				}
				break;
			}

			case 'ConstTag': {
				const decl = sliceNode(state.source, node.declaration).trim();
				if (decl) {
					statements.push(decl.endsWith(';') ? decl : `${decl};`);
				}
				break;
			}

			case 'DeclarationTag': {
				const decl = sliceNode(state.source, node.declaration).trim();
				if (decl) {
					statements.push(decl.endsWith(';') ? decl : `${decl};`);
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
				statements.push(projectComponentElement(state, node, node.name));
				break;
			}

			case 'SvelteComponent': {
				const compExpr = wrapExpr(sliceNode(state.source, node.expression));
				statements.push(projectComponentElement(state, node, compExpr));
				break;
			}

			case 'SvelteSelf': {
				statements.push(projectComponentElement(state, node, '__svelteTemplate'));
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
 * Project a single Svelte component source string into an unminified TypeScript module for CodeQL.
 *
 * @param {string} source
 * @param {{ filename?: string }} [options]
 * @returns {string}
 */
export function projectSvelteSource(source, options = {}) {
	const filename = options.filename ?? 'Component.svelte';
	/** @type {SvelteRoot} */
	const ast = parse(source, { filename, modern: true });

	/** @type {ProjectionState} */
	const state = {
		nextId: 0,
		source
	};

	/** @type {string[]} */
	const sections = [`// Svelte component projection for CodeQL: ${filename}`, RUNE_PRELUDE];

	if (ast.module) {
		const moduleCode = sliceNode(source, ast.module.content).trim();
		if (moduleCode && moduleCode !== 'undefined') {
			sections.push(`// <script module>\n${moduleCode}`);
		}
	}

	if (ast.instance) {
		const instanceCode = sliceNode(source, ast.instance.content).trim();
		if (instanceCode && instanceCode !== 'undefined') {
			sections.push(`// <script>\n${instanceCode}`);
		}
	}

	const templateStatements = projectFragment(state, ast.fragment, null, {
		invokeUnreferencedSnippets: true
	});
	const templateBody = indentBlock(templateStatements.join('\n'), 1);
	sections.push(
		templateBody
			? `export function __svelteTemplate(): void {\n${templateBody}\n}\n__svelteTemplate();`
			: 'export function __svelteTemplate(): void {}\n__svelteTemplate();'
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
		const projectedTs = projectSvelteSource(readFileSync(absInput, 'utf8'), {
			filename: displayPath
		});
		const relOutput = posix.join(normalizedPrefix, `${relativeSvelte}.ts`);
		const absOutput = resolve(outDir, relOutput);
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

/**
 * @returns {boolean}
 */
function isDirectExecution() {
	const entry = process.argv[1];
	if (!entry) return false;
	const modulePath = fileURLToPath(import.meta.url);
	try {
		return realpathSync(resolve(entry)) === realpathSync(modulePath);
	} catch {
		return resolve(entry) === modulePath;
	}
}

if (isDirectExecution()) {
	const cliOptions = parseCliArgs(process.argv.slice(2));
	const { outputFiles } = projectSvelteDirectory(cliOptions);
	console.log(`Projected ${outputFiles.length} Svelte component(s) for CodeQL.`);
}

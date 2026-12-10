import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

/** @typedef {'bash' | 'sh'} SupportedShell */

/**
 * @typedef {object} ValidateShellScriptOptions
 * @property {SupportedShell} [shell]
 * @property {string} [label]
 */

/**
 * @typedef {object} VerifyShellScriptsOptions
 * @property {string} [rootDir]
 */

/**
 * @typedef {object} VerifyShellScriptsResult
 * @property {string[]} checkedFiles
 */

/**
 * @typedef {object} PendingHeredoc
 * @property {string} delimiter
 * @property {boolean} stripTabs
 * @property {boolean} isQuoted
 * @property {number} startLine
 */

/**
 * @typedef {object} CollectedHeredoc
 * @property {string} delimiter
 * @property {string} body
 * @property {boolean} isQuoted
 * @property {number} startLine
 */

/** @typedef {'word' | 'in' | 'patternStart' | 'pattern' | 'body'} CaseParseState */

export const SUPPORTED_SHELLS = new Set(['bash', 'sh']);

const POSIX_DISALLOWED_KEYWORDS = new Set([
	'function',
	'source',
	'local',
	'declare',
	'typeset',
	'shopt'
]);
const COMMAND_PREFIX_KEYWORDS = new Set([
	'if',
	'then',
	'elif',
	'else',
	'do',
	'while',
	'until',
	'!',
	'time',
	'{'
]);
const POSIX_COLON_EXPANSION_OPS = new Set(['-', '=', '?', '+']);
const POSIX_PARAM_EXPANSION_OPS = new Set(['-', '=', '?', '+', '#', '%']);
const SPECIAL_PARAM_CHARS = new Set(['@', '*', '#', '?', '-', '$', '!']);
const SHELL_METACHARS = new Set([' ', '\t', '\r', '\n', ';', '&', '|', '(', ')', '<', '>']);
const REQUIRED_POSIX_FILES = [
	'.husky/pre-commit',
	'deploy/skynet/setup-whisper.sh',
	'deploy/skynet/update.sh'
];

/**
 * @param {unknown} condition
 * @param {string} message
 * @returns {asserts condition}
 */
function check(condition, message) {
	if (!condition) throw new Error(message);
}

/**
 * @param {string} ch
 * @returns {boolean}
 */
function isAsciiAlpha(ch) {
	const code = ch.charCodeAt(0);
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/**
 * @param {string} ch
 * @returns {boolean}
 */
function isAsciiDigit(ch) {
	const code = ch.charCodeAt(0);
	return code >= 48 && code <= 57;
}

/**
 * @param {string} ch
 * @returns {boolean}
 */
function isIdentStart(ch) {
	return ch === '_' || isAsciiAlpha(ch);
}

/**
 * @param {string} ch
 * @returns {boolean}
 */
function isIdentChar(ch) {
	return isIdentStart(ch) || isAsciiDigit(ch);
}

/**
 * @param {string} word
 * @returns {boolean}
 */
function isEnvAssignment(word) {
	const eqIndex = word.indexOf('=');
	if (eqIndex <= 0) return false;
	if (!isIdentStart(word[0] ?? '')) return false;
	for (let idx = 1; idx < eqIndex; idx += 1) {
		if (!isIdentChar(word[idx] ?? '')) return false;
	}
	return true;
}

/**
 * @param {string} firstLine
 * @returns {'sh' | 'bash' | 'other' | null}
 */
function parseShebangShell(firstLine) {
	const trimmed = firstLine.endsWith('\r') ? firstLine.slice(0, -1) : firstLine;
	if (!trimmed.startsWith('#!')) return null;
	const rest = trimmed.slice(2).trim();
	if (rest.length === 0) return 'other';
	let spaceIdx = -1;
	for (let idx = 0; idx < rest.length; idx += 1) {
		if (rest[idx] === ' ' || rest[idx] === '\t') {
			spaceIdx = idx;
			break;
		}
	}
	const interpreter = spaceIdx === -1 ? rest : rest.slice(0, spaceIdx);
	if (interpreter === '/bin/sh' || interpreter === '/usr/bin/sh') return 'sh';
	if (interpreter === '/bin/bash' || interpreter === '/usr/bin/bash') return 'bash';
	if (interpreter === '/usr/bin/env' && spaceIdx !== -1) {
		const args = rest.slice(spaceIdx + 1).trim();
		let nextSpace = -1;
		for (let idx = 0; idx < args.length; idx += 1) {
			if (args[idx] === ' ' || args[idx] === '\t') {
				nextSpace = idx;
				break;
			}
		}
		const target = nextSpace === -1 ? args : args.slice(0, nextSpace);
		if (target === 'sh') return 'sh';
		if (target === 'bash') return 'bash';
	}
	return 'other';
}

/**
 * @param {string} source
 * @param {number} startIndex
 * @returns {{ delimiter: string; isQuoted: boolean; nextIndex: number }}
 */
function readHeredocDelimiter(source, startIndex) {
	const len = source.length;
	let i = startIndex;
	while (i < len && (source[i] === ' ' || source[i] === '\t')) i += 1;

	let delimiter = '';
	let isQuoted = false;
	while (i < len) {
		const ch = source[i] ?? '';
		if (SHELL_METACHARS.has(ch)) break;
		if (ch === "'") {
			isQuoted = true;
			i += 1;
			while (i < len && source[i] !== "'") {
				delimiter += source[i];
				i += 1;
			}
			if (i < len && source[i] === "'") i += 1;
			continue;
		}
		if (ch === '"') {
			isQuoted = true;
			i += 1;
			while (i < len && source[i] !== '"') {
				if (source[i] === '\\' && i + 1 < len) {
					i += 1;
				}
				delimiter += source[i];
				i += 1;
			}
			if (i < len && source[i] === '"') i += 1;
			continue;
		}
		if (ch === '\\' && i + 1 < len) {
			isQuoted = true;
			i += 1;
			delimiter += source[i];
			i += 1;
			continue;
		}
		delimiter += ch;
		i += 1;
	}
	return { delimiter, isQuoted, nextIndex: i };
}

/**
 * Linear-time shell scanner that validates POSIX portability rules (when `isPosix` is true)
 * and extracts heredoc bodies so embedded `#!/bin/sh` scripts inside `bash` can be validated.
 *
 * @param {string} source
 * @param {{
 *   isPosix: boolean;
 *   label: string;
 *   heredocs: CollectedHeredoc[];
 *   lineOffset?: number;
 *   mode?: 'commands' | 'unquoted-heredoc';
 * }} ctx
 * @returns {void}
 */
function scanShellSource(source, ctx) {
	const len = source.length;
	let i = 0;
	let line = 1 + (ctx.lineOffset ?? 0);
	/** @type {PendingHeredoc[]} */
	const pendingHeredocs = [];

	/**
	 * @param {string} detail
	 * @param {number} [atLine]
	 * @returns {never}
	 */
	const failPosix = (detail, atLine = line) => {
		throw new Error(`${ctx.label} (line ${atLine}): non-POSIX shell syntax — ${detail}.`);
	};

	const consumePendingHeredocs = () => {
		while (pendingHeredocs.length > 0 && i < len) {
			const spec = pendingHeredocs.shift();
			if (!spec) break;
			const bodyStart = i;
			let bodyEnd = i;
			while (i < len) {
				const lineStart = i;
				while (i < len && source[i] !== '\n') i += 1;
				const lineEnd = i;
				const rawLine = source.slice(lineStart, lineEnd);
				const withoutCr = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
				let candidate = withoutCr;
				if (spec.stripTabs) {
					let t = 0;
					while (t < candidate.length && candidate[t] === '\t') t += 1;
					candidate = candidate.slice(t);
				}
				if (i < len && source[i] === '\n') {
					i += 1;
					line += 1;
				}
				if (candidate === spec.delimiter) {
					bodyEnd = lineStart;
					break;
				}
				bodyEnd = i;
			}
			const rawBody = source.slice(bodyStart, bodyEnd);
			const body = spec.stripTabs
				? rawBody
						.split('\n')
						.map((entry) => {
							let t = 0;
							while (t < entry.length && entry[t] === '\t') t += 1;
							return entry.slice(t);
						})
						.join('\n')
				: rawBody;
			ctx.heredocs.push({
				delimiter: spec.delimiter,
				body,
				isQuoted: spec.isQuoted,
				startLine: spec.startLine
			});
			if (ctx.isPosix && !spec.isQuoted && body.length > 0) {
				scanShellSource(body, {
					isPosix: true,
					label: ctx.label,
					heredocs: ctx.heredocs,
					lineOffset: spec.startLine - 1,
					mode: 'unquoted-heredoc'
				});
			}
		}
	};

	const skipSingleQuoted = () => {
		i += 1; // opening '
		while (i < len) {
			const ch = source[i];
			if (ch === '\n') line += 1;
			i += 1;
			if (ch === "'") return;
		}
	};

	const skipAnsiCQuoted = () => {
		i += 2; // opening $'
		while (i < len) {
			const ch = source[i];
			if (ch === '\\' && i + 1 < len) {
				if (source[i + 1] === '\n') line += 1;
				i += 2;
				continue;
			}
			if (ch === '\n') line += 1;
			i += 1;
			if (ch === "'") return;
		}
	};

	const skipArithmeticExpansion = () => {
		i += 3; // $((
		let depth = 2;
		while (i < len && depth > 0) {
			const ch = source[i];
			if (ch === '\\' && i + 1 < len) {
				if (source[i + 1] === '\n') line += 1;
				i += 2;
				continue;
			}
			if (ch === "'") {
				skipSingleQuoted();
				continue;
			}
			if (ch === '"') {
				scanDoubleQuoted();
				continue;
			}
			if (ch === '$' && source[i + 1] === '{') {
				scanParamExpansion();
				continue;
			}
			if (ch === '$' && source[i + 1] === '(') {
				if (source[i + 2] === '(') {
					skipArithmeticExpansion();
				} else {
					scanCommandSubstitution();
				}
				continue;
			}
			if (ch === '`') {
				scanBacktickSubstitution();
				continue;
			}
			if (ch === '(') {
				depth += 1;
			} else if (ch === ')') {
				depth -= 1;
			} else if (ch === '\n') {
				line += 1;
			}
			i += 1;
		}
	};

	/**
	 * @param {boolean} [inDoubleQuotes]
	 */
	const scanBacktickSubstitution = (inDoubleQuotes = false) => {
		const startLine = line;
		i += 1; // opening `
		let inner = '';
		while (i < len) {
			const ch = source[i] ?? '';
			if (ch === '\\' && i + 1 < len) {
				const next = source[i + 1] ?? '';
				if (next === '\n') {
					line += 1;
					inner += '\\\n';
				} else if (
					next === '$' ||
					next === '`' ||
					next === '\\' ||
					(inDoubleQuotes && next === '"')
				) {
					inner += next;
				} else {
					inner += `\\${next}`;
				}
				i += 2;
				continue;
			}
			if (ch === '`') {
				i += 1;
				break;
			}
			if (ch === '\n') line += 1;
			inner += ch;
			i += 1;
		}
		if (inner.length > 0) {
			scanShellSource(inner, {
				isPosix: ctx.isPosix,
				label: ctx.label,
				heredocs: ctx.heredocs,
				lineOffset: startLine - 1
			});
		}
	};

	const scanParamExpansion = () => {
		const startLine = line;
		i += 2; // ${
		if (i >= len) return;

		// Check leading prefix operators
		if (source[i] === '!' && source[i + 1] !== '}') {
			if (ctx.isPosix) {
				failPosix("indirect or prefix parameter expansion '${!...}' is not POSIX", startLine);
			}
			i += 1;
		} else if (source[i] === '#' && source[i + 1] !== '}') {
			i += 1;
		}

		// Read parameter name (identifier, positional digits, or special single char)
		if (i < len) {
			const first = source[i] ?? '';
			if (isIdentStart(first)) {
				i += 1;
				while (i < len && isIdentChar(source[i] ?? '')) i += 1;
			} else if (isAsciiDigit(first)) {
				i += 1;
				while (i < len && isAsciiDigit(source[i] ?? '')) i += 1;
			} else if (SPECIAL_PARAM_CHARS.has(first)) {
				i += 1;
			}
		}

		// Inspect operator right after parameter name
		if (i < len && source[i] !== '}') {
			const op = source[i] ?? '';
			if (ctx.isPosix) {
				if (op === '[') {
					failPosix("array parameter expansion '${var[...]}' is not POSIX", startLine);
				}
				if (op === '/') {
					failPosix("pattern substitution '${var/...}' is not POSIX", startLine);
				}
				if (op === ',' || op === '^') {
					failPosix(`case modification expansion '\${var${op}...}' is not POSIX`, startLine);
				}
				if (op === '@') {
					failPosix("parameter transformation '${var@...}' is not POSIX", startLine);
				}
				if (op === ':') {
					const next = source[i + 1] ?? '';
					if (!POSIX_COLON_EXPANSION_OPS.has(next)) {
						failPosix("substring expansion '${var:offset}' is not POSIX", startLine);
					}
				} else if (!POSIX_PARAM_EXPANSION_OPS.has(op)) {
					failPosix(`unsupported parameter expansion operator '${op}' in '\${...}'`, startLine);
				}
			}
		}

		// Scan until matching closing '}'
		let braceDepth = 1;
		while (i < len && braceDepth > 0) {
			const ch = source[i];
			if (ch === '\\' && i + 1 < len) {
				if (source[i + 1] === '\n') line += 1;
				i += 2;
				continue;
			}
			if (ch === "'") {
				skipSingleQuoted();
				continue;
			}
			if (ch === '"') {
				scanDoubleQuoted();
				continue;
			}
			if (ch === '$' && source[i + 1] === "'") {
				if (ctx.isPosix) {
					failPosix("ANSI-C quoting $'...' is not POSIX", line);
				}
				skipAnsiCQuoted();
				continue;
			}
			if (ch === '$' && source[i + 1] === '{') {
				scanParamExpansion();
				continue;
			}
			if (ch === '$' && source[i + 1] === '(') {
				if (source[i + 2] === '(') {
					skipArithmeticExpansion();
				} else {
					scanCommandSubstitution();
				}
				continue;
			}
			if (ch === '`') {
				scanBacktickSubstitution();
				continue;
			}
			if (ch === '{') {
				braceDepth += 1;
			} else if (ch === '}') {
				braceDepth -= 1;
			} else if (ch === '\n') {
				line += 1;
			}
			i += 1;
		}
	};

	const scanDoubleQuoted = () => {
		i += 1; // opening "
		while (i < len) {
			const ch = source[i];
			if (ch === '\\' && i + 1 < len) {
				if (source[i + 1] === '\n') line += 1;
				i += 2;
				continue;
			}
			if (ch === '"') {
				i += 1;
				return;
			}
			if (ch === '$' && source[i + 1] === '{') {
				scanParamExpansion();
				continue;
			}
			if (ch === '$' && source[i + 1] === '(') {
				if (source[i + 2] === '(') {
					skipArithmeticExpansion();
				} else {
					scanCommandSubstitution();
				}
				continue;
			}
			if (ch === '`') {
				scanBacktickSubstitution(true);
				continue;
			}
			if (ch === '\n') line += 1;
			i += 1;
		}
	};

	const scanUnquotedHeredoc = () => {
		while (i < len) {
			const ch = source[i];
			if (ch === '\\' && i + 1 < len) {
				if (source[i + 1] === '\n') line += 1;
				i += 2;
				continue;
			}
			if (ch === '$' && source[i + 1] === '{') {
				scanParamExpansion();
				continue;
			}
			if (ch === '$' && source[i + 1] === '(') {
				if (source[i + 2] === '(') {
					skipArithmeticExpansion();
				} else {
					scanCommandSubstitution();
				}
				continue;
			}
			if (ch === '`') {
				scanBacktickSubstitution();
				continue;
			}
			if (ch === '\n') line += 1;
			i += 1;
		}
	};

	/**
	 * @param {boolean} stopAtCloseParen
	 */
	const scanCommands = (stopAtCloseParen) => {
		let cmdPos = true;
		let inSetCommand = false;
		/** @type {'[' | 'test' | null} */
		let testCommandKind = null;
		let expectRedirectTarget = false;
		let prevWordWasOptionO = false;
		let subshellDepth = 0;
		/** @type {CaseParseState[]} */
		const caseStack = [];

		/**
		 * @returns {CaseParseState | undefined}
		 */
		const currentCaseState = () => caseStack[caseStack.length - 1];

		while (i < len) {
			const ch = source[i] ?? '';

			// Horizontal whitespace
			if (ch === ' ' || ch === '\t' || ch === '\r') {
				i += 1;
				continue;
			}

			// Newline
			if (ch === '\n') {
				i += 1;
				line += 1;
				consumePendingHeredocs();
				cmdPos = true;
				inSetCommand = false;
				testCommandKind = null;
				expectRedirectTarget = false;
				prevWordWasOptionO = false;
				continue;
			}

			// Comment at word start
			if (ch === '#') {
				while (i < len && source[i] !== '\n') i += 1;
				continue;
			}

			// Closing paren of case pattern, subshell, or command substitution
			if (ch === ')') {
				i += 1;
				const caseState = currentCaseState();
				if (caseState === 'patternStart' || caseState === 'pattern') {
					caseStack[caseStack.length - 1] = 'body';
					cmdPos = true;
					inSetCommand = false;
					testCommandKind = null;
					expectRedirectTarget = false;
					prevWordWasOptionO = false;
					continue;
				}
				if (subshellDepth > 0) {
					subshellDepth -= 1;
					cmdPos = true;
					inSetCommand = false;
					testCommandKind = null;
					expectRedirectTarget = false;
					prevWordWasOptionO = false;
					continue;
				}
				if (stopAtCloseParen) return;
				cmdPos = true;
				inSetCommand = false;
				testCommandKind = null;
				expectRedirectTarget = false;
				prevWordWasOptionO = false;
				continue;
			}

			// Optional leading '(' in case pattern, arithmetic command ((, or subshell (
			if (ch === '(') {
				if (currentCaseState() === 'patternStart') {
					caseStack[caseStack.length - 1] = 'pattern';
					i += 1;
					continue;
				}
				if (source[i + 1] === '(') {
					if (ctx.isPosix) {
						failPosix("arithmetic command '(( ... ))' is not POSIX", line);
					}
					i += 2;
					subshellDepth += 2;
					cmdPos = true;
					inSetCommand = false;
					testCommandKind = null;
					expectRedirectTarget = false;
					prevWordWasOptionO = false;
					continue;
				}
				i += 1;
				subshellDepth += 1;
				cmdPos = true;
				inSetCommand = false;
				testCommandKind = null;
				expectRedirectTarget = false;
				prevWordWasOptionO = false;
				continue;
			}

			// Semicolon / ;;
			if (ch === ';') {
				const isDoubleSemi = source[i + 1] === ';';
				i += isDoubleSemi ? 2 : 1;
				if (isDoubleSemi && currentCaseState() === 'body') {
					caseStack[caseStack.length - 1] = 'patternStart';
				}
				cmdPos = true;
				inSetCommand = false;
				testCommandKind = null;
				expectRedirectTarget = false;
				prevWordWasOptionO = false;
				continue;
			}

			// Pipe |, ||, |&
			if (ch === '|') {
				if (source[i + 1] === '&') {
					if (ctx.isPosix) {
						failPosix("pipe stderr operator '|&' is not POSIX", line);
					}
					i += 2;
				} else if (source[i + 1] === '|') {
					i += 2;
				} else {
					i += 1;
				}
				const caseState = currentCaseState();
				if (caseState === 'patternStart' || caseState === 'pattern') {
					caseStack[caseStack.length - 1] = 'pattern';
					continue;
				}
				cmdPos = true;
				inSetCommand = false;
				testCommandKind = null;
				expectRedirectTarget = false;
				prevWordWasOptionO = false;
				continue;
			}

			// Ampersand &, &&, &>, &>>
			if (ch === '&') {
				if (source[i + 1] === '>') {
					if (ctx.isPosix) {
						failPosix("combined redirection '&>' is not POSIX", line);
					}
					i += source[i + 2] === '>' ? 3 : 2;
					expectRedirectTarget = true;
					prevWordWasOptionO = false;
					continue;
				}
				i += source[i + 1] === '&' ? 2 : 1;
				cmdPos = true;
				inSetCommand = false;
				testCommandKind = null;
				expectRedirectTarget = false;
				prevWordWasOptionO = false;
				continue;
			}

			// Input redirection <, <<, <<-, <<<, <&
			if (ch === '<') {
				if (source[i + 1] === '<') {
					if (source[i + 2] === '<') {
						if (ctx.isPosix) {
							failPosix("here-string '<<<' is not POSIX", line);
						}
						i += 3;
						expectRedirectTarget = true;
						prevWordWasOptionO = false;
						continue;
					}
					const stripTabs = source[i + 2] === '-';
					i += stripTabs ? 3 : 2;
					const { delimiter, isQuoted, nextIndex } = readHeredocDelimiter(source, i);
					i = nextIndex;
					if (delimiter.length > 0) {
						pendingHeredocs.push({
							delimiter,
							stripTabs,
							isQuoted,
							startLine: line + 1
						});
					}
					prevWordWasOptionO = false;
					continue;
				}
				if (source[i + 1] === '&' || source[i + 1] === '>') {
					i += 2;
				} else {
					i += 1;
				}
				expectRedirectTarget = true;
				prevWordWasOptionO = false;
				continue;
			}

			// Output redirection >, >>, >&, >|
			if (ch === '>') {
				if (source[i + 1] === '>' || source[i + 1] === '&' || source[i + 1] === '|') {
					i += 2;
				} else {
					i += 1;
				}
				expectRedirectTarget = true;
				prevWordWasOptionO = false;
				continue;
			}

			// Line continuation \<newline>
			if (ch === '\\' && source[i + 1] === '\n') {
				i += 2;
				line += 1;
				continue;
			}

			// Read a shell word (may contain quotes, escapes, and expansions)
			const wordStartLine = line;
			let plainWord = '';
			let isPlain = true;

			while (i < len) {
				const wch = source[i] ?? '';
				if (SHELL_METACHARS.has(wch)) break;
				if (wch === '\\' && i + 1 < len) {
					if (source[i + 1] === '\n') {
						i += 2;
						line += 1;
						continue;
					}
					isPlain = false;
					i += 2;
					continue;
				}
				if (wch === "'") {
					isPlain = false;
					skipSingleQuoted();
					continue;
				}
				if (wch === '"') {
					isPlain = false;
					scanDoubleQuoted();
					continue;
				}
				if (wch === '$' && source[i + 1] === "'") {
					if (ctx.isPosix) {
						failPosix("ANSI-C quoting $'...' is not POSIX", line);
					}
					isPlain = false;
					skipAnsiCQuoted();
					continue;
				}
				if (wch === '$' && source[i + 1] === '{') {
					isPlain = false;
					scanParamExpansion();
					continue;
				}
				if (wch === '$' && source[i + 1] === '(') {
					isPlain = false;
					if (source[i + 2] === '(') {
						skipArithmeticExpansion();
					} else {
						scanCommandSubstitution();
					}
					continue;
				}
				if (wch === '`') {
					isPlain = false;
					scanBacktickSubstitution();
					continue;
				}
				plainWord += wch;
				i += 1;
			}

			// Handle fd-prefixed redirection like 2>&1 or 2>/dev/null
			if (
				isPlain &&
				plainWord.length > 0 &&
				(source[i] === '>' || source[i] === '<') &&
				/^\d+$/.test(plainWord)
			) {
				continue;
			}

			if (expectRedirectTarget) {
				expectRedirectTarget = false;
				prevWordWasOptionO = false;
				continue;
			}

			const caseState = currentCaseState();
			if (caseState === 'word') {
				caseStack[caseStack.length - 1] = 'in';
				cmdPos = false;
				prevWordWasOptionO = false;
				continue;
			}
			if (caseState === 'in') {
				if (isPlain && plainWord === 'in') {
					caseStack[caseStack.length - 1] = 'patternStart';
				}
				cmdPos = false;
				prevWordWasOptionO = false;
				continue;
			}
			if (caseState === 'patternStart') {
				if (isPlain && plainWord === 'esac') {
					caseStack.pop();
					cmdPos = false;
					prevWordWasOptionO = false;
					continue;
				}
				caseStack[caseStack.length - 1] = 'pattern';
				cmdPos = false;
				prevWordWasOptionO = false;
				continue;
			}
			if (caseState === 'pattern') {
				cmdPos = false;
				prevWordWasOptionO = false;
				continue;
			}

			if (isPlain && plainWord === '[[') {
				if (ctx.isPosix) {
					failPosix("extended test '[[' is not POSIX", wordStartLine);
				}
				cmdPos = false;
				prevWordWasOptionO = false;
				continue;
			}

			if (cmdPos) {
				if (isPlain) {
					if (plainWord === 'case') {
						caseStack.push('word');
						cmdPos = false;
						prevWordWasOptionO = false;
						continue;
					}
					if (plainWord === 'esac' && caseState === 'body') {
						caseStack.pop();
						cmdPos = false;
						prevWordWasOptionO = false;
						continue;
					}
					if (ctx.isPosix && POSIX_DISALLOWED_KEYWORDS.has(plainWord) && source[i] !== ')') {
						failPosix(`'${plainWord}' is not POSIX in command position`, wordStartLine);
					}
					if (plainWord === 'set') {
						inSetCommand = true;
						cmdPos = false;
						prevWordWasOptionO = false;
						continue;
					}
					if (plainWord === '[' || plainWord === 'test') {
						testCommandKind = plainWord;
						cmdPos = false;
						prevWordWasOptionO = false;
						continue;
					}
					if (COMMAND_PREFIX_KEYWORDS.has(plainWord) || isEnvAssignment(plainWord)) {
						cmdPos = true;
						prevWordWasOptionO = false;
						continue;
					}
				}
				cmdPos = false;
				prevWordWasOptionO = false;
				continue;
			}

			// Argument position checks (e.g., set -o pipefail / [ == ] / test ==)
			if (isPlain) {
				if (testCommandKind === '[' && plainWord === ']') {
					testCommandKind = null;
					prevWordWasOptionO = false;
					continue;
				}
				if (ctx.isPosix) {
					if (testCommandKind !== null && plainWord === '==') {
						failPosix("test equality operator '==' is not POSIX (use '=')", wordStartLine);
					}
					if (
						(inSetCommand || prevWordWasOptionO) &&
						(plainWord === 'pipefail' || plainWord === '-opipefail' || plainWord === '+opipefail')
					) {
						failPosix("'pipefail' shell option is not POSIX", wordStartLine);
					}
				}
			}
			prevWordWasOptionO =
				isPlain &&
				plainWord.length >= 2 &&
				(plainWord[0] === '-' || plainWord[0] === '+') &&
				plainWord.endsWith('o') &&
				!plainWord.startsWith('--');
		}
	};

	const scanCommandSubstitution = () => {
		i += 2; // $(
		scanCommands(true);
	};

	if (ctx.mode === 'unquoted-heredoc') {
		scanUnquotedHeredoc();
	} else {
		scanCommands(false);
	}
}

/**
 * Validate a shell script offline with `bash -n` or `sh -n`, enforce POSIX portability
 * rules for `sh` scripts, and recursively validate embedded `#!/bin/sh` heredocs.
 *
 * @param {string} script
 * @param {ValidateShellScriptOptions} [options]
 * @returns {void}
 */
export function validateShellScript(script, { shell = 'bash', label = 'shell script' } = {}) {
	check(
		typeof script === 'string' && script.trim().length > 0,
		`${label}: script must be a non-empty string.`
	);
	check(
		SUPPORTED_SHELLS.has(shell),
		`${label}: unsupported shell '${String(shell)}' (expected 'bash' or 'sh').`
	);

	/** @type {CollectedHeredoc[]} */
	const heredocs = [];
	if (shell === 'sh') {
		scanShellSource(script, {
			isPosix: true,
			label,
			heredocs
		});
	}

	const syntaxCheck = spawnSync(shell, ['-n'], {
		input: script,
		encoding: 'utf8'
	});
	if (syntaxCheck.error) {
		throw new Error(`${label}: failed to execute '${shell} -n': ${syntaxCheck.error.message}`);
	}
	if (syntaxCheck.status !== 0) {
		const details = (
			syntaxCheck.stderr ||
			syntaxCheck.stdout ||
			`exit code ${syntaxCheck.status}`
		).trim();
		throw new Error(`${label}: '${shell} -n' syntax check failed: ${details}`);
	}

	if (shell !== 'sh') {
		scanShellSource(script, {
			isPosix: false,
			label,
			heredocs
		});
	}

	for (const heredoc of heredocs) {
		const newlineIdx = heredoc.body.indexOf('\n');
		const firstLine = newlineIdx === -1 ? heredoc.body : heredoc.body.slice(0, newlineIdx);
		if (parseShebangShell(firstLine) === 'sh') {
			validateShellScript(heredoc.body, {
				shell: 'sh',
				label: `${label} (heredoc <<${heredoc.delimiter} at line ${heredoc.startLine})`
			});
		}
	}
}

/**
 * Validate `.husky/pre-commit` and `deploy/skynet/*.sh` offline for POSIX `sh` syntax
 * and portability.
 *
 * @param {VerifyShellScriptsOptions} [options]
 * @returns {VerifyShellScriptsResult}
 */
export function verifyShellScripts({ rootDir = DEFAULT_ROOT_DIR } = {}) {
	const resolvedRoot = resolve(rootDir);

	for (const relPath of REQUIRED_POSIX_FILES) {
		const absPath = join(resolvedRoot, relPath);
		check(existsSync(absPath), `Missing required POSIX shell script at ${relPath}.`);
	}

	const skynetDir = join(resolvedRoot, 'deploy', 'skynet');
	const skynetScripts = readdirSync(skynetDir, { withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith('.sh'))
		.map((entry) => join('deploy', 'skynet', entry.name).split(sep).join('/'))
		.sort();

	const targets = ['.husky/pre-commit', ...skynetScripts];
	/** @type {string[]} */
	const checkedFiles = [];

	for (const relPath of targets) {
		const absPath = join(resolvedRoot, relPath);
		const normalizedRel = relative(resolvedRoot, absPath).split(sep).join('/');
		const source = readFileSync(absPath, 'utf8');
		const newlineIdx = source.indexOf('\n');
		const firstLine = newlineIdx === -1 ? source : source.slice(0, newlineIdx);
		const shebangShell = parseShebangShell(firstLine);
		if (shebangShell !== null) {
			check(
				shebangShell === 'sh',
				`${normalizedRel}: expected POSIX '/bin/sh' shebang (got '${firstLine.trim()}').`
			);
		}
		validateShellScript(source, { shell: 'sh', label: normalizedRel });
		checkedFiles.push(normalizedRel);
	}

	return { checkedFiles };
}

/**
 * @param {readonly string[]} argv
 * @returns {VerifyShellScriptsOptions}
 */
function parseCliArgs(argv) {
	/** @type {VerifyShellScriptsOptions} */
	const options = {};
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--root') {
			const value = argv[index + 1];
			check(Boolean(value), "Missing directory path after '--root'.");
			options.rootDir = value;
			index += 1;
			continue;
		}
		throw new Error(`Unknown argument '${arg}'.`);
	}
	return options;
}

if (import.meta.main) {
	try {
		verifyShellScripts(parseCliArgs(process.argv.slice(2)));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}

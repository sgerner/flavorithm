import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isScalar, parseDocument } from 'yaml';
import { SUPPORTED_SHELLS, validateShellScript } from './verify-shell-scripts.mjs';

const DEFAULT_ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

/**
 * @typedef {object} VerifyGithubConfigsOptions
 * @property {string} [rootDir]
 */

/**
 * @typedef {object} VerifyGithubConfigsResult
 * @property {string} dependabotFile
 * @property {string[]} workflowFiles
 */

/** @type {ReadonlyArray<{ name: string; min: number; max: number }>} */
const CRON_FIELDS = [
	{ name: 'minute', min: 0, max: 59 },
	{ name: 'hour', min: 0, max: 23 },
	{ name: 'day-of-month', min: 1, max: 31 },
	{ name: 'month', min: 1, max: 12 },
	{ name: 'day-of-week', min: 0, max: 6 }
];

const MAX_DAYS_PER_MONTH = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const DEPENDABOT_INTERVALS = new Set([
	'daily',
	'weekly',
	'monthly',
	'quarterly',
	'semiannually',
	'yearly',
	'cron'
]);

/** @type {ReadonlyArray<readonly [string, string]>} */
const REQUIRED_DEPENDABOT_TARGETS = [
	['npm', '/'],
	['github-actions', '/'],
	['docker', '/'],
	['docker', '/deploy/skynet'],
	['docker-compose', '/deploy/skynet']
];

const DIGITS_PATTERN = /^\d+$/;
const PINNED_ACTION_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@([0-9a-f]{40})$/;
const ACTION_VERSION_COMMENT_PATTERN = /^\s*v\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?\s*$/;
const NPM_VALUE_FLAGS = new Set([
	'-C',
	'--prefix',
	'-w',
	'--workspace',
	'--registry',
	'--cache',
	'--loglevel',
	'--userconfig',
	'--globalconfig',
	'--script-shell',
	'--tag'
]);
const BANNED_NPM_INSTALL_SUBCOMMANDS = new Set([
	'install',
	'i',
	'add',
	'in',
	'ins',
	'inst',
	'insta',
	'instal',
	'isntall',
	'install-test',
	'it'
]);
const NPM_CI_SUBCOMMANDS = new Set(['ci', 'clean-install', 'ic', 'install-ci-test', 'cit']);

/**
 * @param {unknown} condition
 * @param {string} message
 * @returns {asserts condition}
 */
function check(condition, message) {
	if (!condition) throw new Error(message);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonEmptyString(value) {
	return typeof value === 'string' && value.trim().length > 0;
}

/**
 * @param {unknown} value
 * @returns {value is string[]}
 */
function isNonEmptyStringArray(value) {
	return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);
}

/**
 * @param {string} raw
 * @returns {number | null}
 */
function parseCronInt(raw) {
	if (!DIGITS_PATTERN.test(raw)) return null;
	const parsed = Number.parseInt(raw, 10);
	return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * @param {string} token
 * @param {{ name: string; min: number; max: number }} spec
 * @param {string} label
 * @returns {Set<number>}
 */
function parseCronField(token, spec, label) {
	const segments = token.split(',');
	check(
		segments.every((s) => s.length > 0),
		`${label}: invalid ${spec.name} cron field '${token}' (empty list item).`
	);

	/** @type {Set<number>} */
	const values = new Set();
	for (const segment of segments) {
		const slashParts = segment.split('/');
		check(slashParts.length <= 2, `${label}: malformed ${spec.name} cron step '${segment}'.`);
		const [base = '', stepRaw] = slashParts;

		let rangeStart = spec.min;
		let rangeEnd = spec.max;
		if (base !== '*') {
			if (base.includes('-')) {
				const dashParts = base.split('-');
				check(dashParts.length === 2, `${label}: malformed ${spec.name} cron range '${base}'.`);
				const start = parseCronInt(dashParts[0] ?? '');
				const end = parseCronInt(dashParts[1] ?? '');
				const inBounds =
					start !== null &&
					end !== null &&
					start >= spec.min &&
					start <= spec.max &&
					end >= spec.min &&
					end <= spec.max &&
					start <= end;
				check(
					inBounds,
					`${label}: ${spec.name} range '${base}' must stay within ${spec.min}-${spec.max} with start <= end.`
				);
				rangeStart = start;
				rangeEnd = end;
			} else {
				const single = parseCronInt(base);
				check(
					single !== null && single >= spec.min && single <= spec.max,
					`${label}: ${spec.name} value '${base}' must be within ${spec.min}-${spec.max}.`
				);
				rangeStart = single;
				rangeEnd = stepRaw !== undefined ? spec.max : single;
			}
		}

		let step = 1;
		if (stepRaw !== undefined) {
			const parsedStep = parseCronInt(stepRaw);
			const maxStep = rangeEnd - rangeStart;
			check(
				parsedStep !== null && parsedStep >= 1 && parsedStep <= maxStep,
				`${label}: invalid ${spec.name} cron step '${segment}' (expected 1-${Math.max(maxStep, 1)}).`
			);
			step = parsedStep;
		}

		for (let value = rangeStart; value <= rangeEnd; value += step) {
			values.add(value);
		}
	}
	return values;
}

/**
 * Validate a 5-field POSIX cron expression with field-specific ranges, step bounds,
 * and reachable calendar day/month combinations.
 *
 * @param {string} expression
 * @param {string} [label]
 * @returns {void}
 */
export function validateCronExpression(expression, label = 'schedule') {
	check(isNonEmptyString(expression), `${label}: expected non-empty 5-field cron expression.`);
	const fields = expression.trim().split(/\s+/);
	check(
		fields.length === CRON_FIELDS.length,
		`${label}: invalid cron '${expression}' (expected 5 fields, got ${fields.length}).`
	);

	const expanded = CRON_FIELDS.map((spec, i) => parseCronField(fields[i] ?? '', spec, label));
	const domValues = expanded[2];
	const monthValues = expanded[3];
	if (domValues && monthValues) {
		const reachable = [...monthValues].some((month) =>
			[...domValues].some((day) => day <= (MAX_DAYS_PER_MONTH[month] ?? 31))
		);
		check(reachable, `${label}: day-of-month '${fields[2]}' never occurs in month '${fields[3]}'.`);
	}
}

/**
 * @param {string} source
 * @param {string} label
 * @returns {{ doc: ReturnType<typeof parseDocument>; mapping: Record<string, unknown> }}
 */
function parseYamlDocument(source, label) {
	const doc = parseDocument(source, { uniqueKeys: true });
	if (doc.errors.length > 0) {
		throw new Error(
			`Invalid YAML in ${label}: ${doc.errors.map((err) => err.message.trim()).join('; ')}`
		);
	}
	/** @type {unknown} */
	let parsed;
	try {
		parsed = doc.toJS({ maxAliasCount: 100 });
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		throw new Error(`Invalid YAML in ${label}: ${msg}`, { cause: error });
	}
	check(isPlainObject(parsed), `Invalid YAML in ${label}: top-level value must be a mapping.`);
	return { doc, mapping: parsed };
}

/**
 * @param {string} source
 * @param {string} [label]
 * @returns {Record<string, unknown>}
 */
export function parseYamlMapping(source, label = '<yaml>') {
	return parseYamlDocument(source, label).mapping;
}

/**
 * @param {unknown} updateTypes
 * @returns {boolean}
 */
function isMinorAndPatchOnly(updateTypes) {
	return (
		isNonEmptyStringArray(updateTypes) &&
		updateTypes.length === 2 &&
		updateTypes.includes('minor') &&
		updateTypes.includes('patch')
	);
}

/**
 * @param {unknown} updateTypes
 * @returns {boolean}
 */
function isAllowedNpmUpdateTypes(updateTypes) {
	return (
		isNonEmptyStringArray(updateTypes) &&
		updateTypes.every((type) => type === 'minor' || type === 'patch')
	);
}

/**
 * @param {unknown} patterns
 * @returns {boolean}
 */
function canMatchPrettierPackages(patterns) {
	if (!isNonEmptyStringArray(patterns)) return true;
	return patterns.some((glob) => {
		const re = new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`);
		return re.test('prettier') || re.test('prettier-plugin-svelte');
	});
}

/**
 * @param {string} value
 * @returns {string}
 */
function trimSlashes(value) {
	let start = 0;
	let end = value.length;
	while (start < end && value[start] === '/') start += 1;
	while (end > start && value[end - 1] === '/') end -= 1;
	return value.slice(start, end);
}

/**
 * @param {string} rawDir
 * @returns {boolean}
 */
function isSafeDependabotDirectory(rawDir) {
	const trimmed = rawDir.trim();
	if (!trimmed.startsWith('/') || trimmed.includes('\\')) return false;
	if (trimmed === '/') return true;
	let end = trimmed.length;
	while (end > 1 && trimmed[end - 1] === '/') end -= 1;
	const segments = trimmed.slice(1, end).split('/');
	return segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

/**
 * @param {Record<string, unknown>} config
 * @param {string} label
 * @param {string} rootDir
 * @returns {void}
 */
function validateDependabotDirectories(config, label, rootDir) {
	const resolvedRoot = resolve(rootDir);
	if (!Array.isArray(config.updates)) return;
	for (const [index, entry] of config.updates.entries()) {
		if (!isPlainObject(entry)) continue;
		const ctx = `${label} updates[${index}]`;
		const dirs = Array.isArray(entry.directories)
			? entry.directories
			: isNonEmptyString(entry.directory)
				? [entry.directory]
				: [];
		for (const rawDir of dirs) {
			if (!isNonEmptyString(rawDir)) continue;
			const trimmed = rawDir.trim();
			const relSubpath = trimmed === '/' ? '.' : trimSlashes(trimmed);
			const targetDir = resolve(resolvedRoot, relSubpath);
			const rel = relative(resolvedRoot, targetDir);
			check(
				!rel.startsWith('..') && !isAbsolute(rel),
				`${ctx}: directory '${trimmed}' must stay within the repository.`
			);
			check(
				existsSync(targetDir) && statSync(targetDir).isDirectory(),
				`${ctx}: directory '${trimmed}' does not exist.`
			);
			const realRoot = realpathSync(resolvedRoot);
			const realTarget = realpathSync(targetDir);
			const realRel = relative(realRoot, realTarget);
			check(
				!realRel.startsWith('..') && !isAbsolute(realRel),
				`${ctx}: directory '${trimmed}' must resolve inside the repository.`
			);
		}
	}
}

/**
 * Validate `.github/dependabot.yml` YAML syntax, schedules, and Flavorithm's Dependabot policies.
 *
 * @param {string} source
 * @param {string} [label]
 * @param {VerifyGithubConfigsOptions} [options]
 * @returns {Record<string, unknown>}
 */
export function validateDependabotYaml(source, label = '.github/dependabot.yml', { rootDir } = {}) {
	const config = parseYamlMapping(source, label);
	check(config.version === 2, `${label}: version must be 2.`);
	check(Array.isArray(config.updates) && config.updates.length > 0, `${label}: updates required.`);

	/** @type {Set<string>} */
	const coveredTargets = new Set();

	for (const [index, entry] of config.updates.entries()) {
		const ctx = `${label} updates[${index}]`;
		check(isPlainObject(entry), `${ctx}: expected mapping object.`);
		const ecosystem = entry['package-ecosystem'];
		check(isNonEmptyString(ecosystem), `${ctx}: package-ecosystem is required.`);

		const dirs = Array.isArray(entry.directories)
			? entry.directories
			: isNonEmptyString(entry.directory)
				? [entry.directory]
				: [];
		check(
			isNonEmptyStringArray(dirs) && dirs.every(isSafeDependabotDirectory),
			`${ctx}: directory paths must start with '/' without '..' traversal.`
		);
		for (const dir of dirs) coveredTargets.add(`${ecosystem}:${dir.trim()}`);

		const schedule = entry.schedule;
		check(
			isPlainObject(schedule) &&
				isNonEmptyString(schedule.interval) &&
				DEPENDABOT_INTERVALS.has(schedule.interval),
			`${ctx}: unsupported schedule.interval.`
		);
		if (schedule.interval === 'cron') {
			check(isNonEmptyString(schedule.cronjob), `${ctx}: cronjob is required for interval 'cron'.`);
			validateCronExpression(schedule.cronjob, `${ctx}.schedule.cronjob`);
		} else {
			check(schedule.cronjob === undefined, `${ctx}: cronjob is only valid for interval 'cron'.`);
		}

		if (ecosystem === 'github-actions' && dirs.includes('/')) {
			const actionsGroup = isPlainObject(entry.groups) ? entry.groups.actions : null;
			check(
				isPlainObject(actionsGroup) &&
					isNonEmptyStringArray(actionsGroup.patterns) &&
					actionsGroup.patterns.includes('*'),
				`${ctx}: github-actions must group '*' updates under groups.actions.`
			);
		}

		if (ecosystem === 'npm') {
			const groups = isPlainObject(entry.groups) ? entry.groups : null;
			const formatters = groups && isPlainObject(groups.formatters) ? groups.formatters : null;
			check(Boolean(formatters), `${ctx}: npm updates must define groups.formatters.`);
			check(
				isNonEmptyStringArray(formatters?.patterns) &&
					formatters.patterns.includes('prettier*') &&
					formatters.patterns.every((pattern) => pattern.startsWith('prettier')),
				`${ctx}: groups.formatters.patterns must include 'prettier*' and only match 'prettier*' patterns.`
			);
			check(
				!Array.isArray(formatters?.['exclude-patterns']) ||
					!formatters['exclude-patterns'].some(
						(p) => typeof p === 'string' && (p === '*' || p.startsWith('prettier'))
					),
				`${ctx}: groups.formatters must not exclude 'prettier*'.`
			);
			check(
				isMinorAndPatchOnly(formatters?.['update-types']),
				`${ctx}: groups.formatters must restrict update-types to [minor, patch].`
			);

			const compat =
				groups && isPlainObject(groups['compatible-updates']) ? groups['compatible-updates'] : null;
			check(Boolean(compat), `${ctx}: npm updates must define groups.compatible-updates.`);
			check(
				isNonEmptyStringArray(compat?.patterns) && compat.patterns.includes('*'),
				`${ctx}: groups.compatible-updates.patterns must include '*'.`
			);
			check(
				isNonEmptyStringArray(compat?.['exclude-patterns']) &&
					compat['exclude-patterns'].includes('prettier*'),
				`${ctx}: groups.compatible-updates.exclude-patterns must include 'prettier*'.`
			);
			check(
				isMinorAndPatchOnly(compat?.['update-types']),
				`${ctx}: groups.compatible-updates must restrict update-types to [minor, patch].`
			);

			for (const [name, group] of Object.entries(groups ?? {})) {
				if (name === 'formatters' || name === 'compatible-updates') continue;
				check(isPlainObject(group), `${ctx}: groups.${name} must be an object.`);
				check(
					isAllowedNpmUpdateTypes(group['update-types']),
					`${ctx}: npm group '${name}' must restrict update-types to a non-empty subset of [minor, patch].`
				);
				const excludes = isNonEmptyStringArray(group['exclude-patterns'])
					? group['exclude-patterns']
					: [];
				check(
					!canMatchPrettierPackages(group.patterns) || excludes.includes('prettier*'),
					`${ctx}: npm group '${name}' must include 'prettier*' in exclude-patterns.`
				);
			}
		}
	}

	for (const [ecosystem, dir] of REQUIRED_DEPENDABOT_TARGETS) {
		check(
			coveredTargets.has(`${ecosystem}:${dir}`),
			`${label}: missing required '${ecosystem}' update entry for '${dir}'.`
		);
	}
	if (rootDir !== undefined) {
		validateDependabotDirectories(config, label, rootDir);
	}
	return config;
}

/**
 * @param {unknown} runsOn
 * @returns {boolean}
 */
function isValidRunsOn(runsOn) {
	if (isNonEmptyString(runsOn) || isNonEmptyStringArray(runsOn)) {
		return true;
	}
	if (!isPlainObject(runsOn) || Object.keys(runsOn).length === 0) {
		return false;
	}
	const hasGroup = runsOn.group !== undefined;
	const hasLabels = runsOn.labels !== undefined;
	if (!hasGroup && !hasLabels) {
		return false;
	}
	if (hasGroup && !isNonEmptyString(runsOn.group)) {
		return false;
	}
	if (hasLabels && !isNonEmptyString(runsOn.labels) && !isNonEmptyStringArray(runsOn.labels)) {
		return false;
	}
	return true;
}

/**
 * @typedef {object} ShellCommandSegment
 * @property {string} segment
 * @property {string[]} tokens
 */

/**
 * @typedef {object} ShellCaseFrame
 * @property {'expectWord' | 'expectIn' | 'expectPattern' | 'inBody'} state
 * @property {number} parenDepth
 * @property {boolean} hasLeadingParen
 * @property {boolean} patternHasTokens
 * @property {number} patternParenDepth
 */

const SHELL_COMMAND_PREFIX_KEYWORDS = new Set([
	'if',
	'then',
	'elif',
	'else',
	'do',
	'{',
	'!',
	'time'
]);

/**
 * Linear-time, quote-aware shell scanner that splits command segments and tokens
 * while stripping only unquoted comments and descending into command substitutions.
 *
 * @param {string} source
 * @param {number} startIndex
 * @param {boolean} stopAtCloseParen
 * @param {ShellCommandSegment[]} segments
 * @returns {number}
 */
function scanShellRange(source, startIndex, stopAtCloseParen, segments) {
	const len = source.length;
	let i = startIndex;
	let segmentStart = startIndex;
	/** @type {string[]} */
	let currentTokens = [];
	let currentToken = '';
	let hasToken = false;
	let currentTokenQuoted = false;
	let commandPosition = true;
	let parenDepth = 0;
	/** @type {ShellCaseFrame[]} */
	const caseStack = [];

	/**
	 * @param {ShellCaseFrame} frame
	 */
	const resetCasePattern = (frame) => {
		frame.state = 'expectPattern';
		frame.hasLeadingParen = false;
		frame.patternHasTokens = false;
		frame.patternParenDepth = 0;
	};

	const flushToken = () => {
		if (!hasToken) return;
		const token = currentToken;
		const wasQuoted = currentTokenQuoted;
		currentToken = '';
		hasToken = false;
		currentTokenQuoted = false;

		const topCase = caseStack[caseStack.length - 1];
		if (topCase && topCase.parenDepth === parenDepth) {
			if (topCase.state === 'expectWord') {
				topCase.state = 'expectIn';
				return;
			}
			if (topCase.state === 'expectIn') {
				if (!wasQuoted && token === 'in') {
					resetCasePattern(topCase);
					return;
				}
				caseStack.pop();
			} else if (topCase.state === 'expectPattern') {
				if (
					!wasQuoted &&
					token === 'esac' &&
					!topCase.hasLeadingParen &&
					!topCase.patternHasTokens
				) {
					caseStack.pop();
					return;
				}
				topCase.patternHasTokens = true;
				return;
			} else if (topCase.state === 'inBody') {
				if (!wasQuoted && token === 'esac' && currentTokens.length === 0) {
					caseStack.pop();
					return;
				}
			}
		}

		if (commandPosition) {
			if (!wasQuoted && token === 'case') {
				caseStack.push({
					state: 'expectWord',
					parenDepth,
					hasLeadingParen: false,
					patternHasTokens: false,
					patternParenDepth: 0
				});
				return;
			}
			if (wasQuoted || !SHELL_COMMAND_PREFIX_KEYWORDS.has(token)) {
				commandPosition = false;
			}
		}

		currentTokens.push(token);
	};

	/**
	 * @param {number} endIndex
	 */
	const flushSegment = (endIndex) => {
		flushToken();
		if (currentTokens.length > 0) {
			const segment = source.slice(segmentStart, endIndex).trim();
			segments.push({
				segment: segment.length > 0 ? segment : currentTokens.join(' '),
				tokens: currentTokens
			});
			currentTokens = [];
		}
		commandPosition = true;
	};

	/**
	 * @param {boolean} inDoubleQuotes
	 * @returns {string}
	 */
	const consumeBacktickSubstitution = (inDoubleQuotes) => {
		i += 1; // opening `
		let inner = '';
		while (i < len) {
			const ch = source[i] ?? '';
			if (ch === '\\' && i + 1 < len) {
				const next = source[i + 1] ?? '';
				if (next === '\n') {
					i += 2;
					continue;
				}
				if (next === '\r' && source[i + 2] === '\n') {
					i += 3;
					continue;
				}
				if (next === '$' || next === '`' || next === '\\' || (inDoubleQuotes && next === '"')) {
					inner += next;
				} else {
					inner += `\\${next}`;
				}
				i += 2;
				continue;
			}
			i += 1;
			if (ch === '`') break;
			inner += ch;
		}
		scanShellRange(inner, 0, false, segments);
		return `\`${inner}\``;
	};

	/**
	 * @returns {string}
	 */
	const consumeArithmeticExpansion = () => {
		const start = i;
		i += 3; // $((
		let depth = 2;
		while (i < len && depth > 0) {
			const ch = source[i] ?? '';
			if (ch === '\\' && i + 1 < len) {
				i += 2;
				continue;
			}
			if (ch === "'") {
				i += 1;
				while (i < len && source[i] !== "'") i += 1;
				if (i < len) i += 1;
				continue;
			}
			if (ch === '"') {
				consumeDoubleQuoted();
				continue;
			}
			if (ch === '$' && source[i + 1] === '(') {
				if (source[i + 2] === '(') {
					consumeArithmeticExpansion();
				} else {
					i = scanShellRange(source, i + 2, true, segments);
				}
				continue;
			}
			if (ch === '`') {
				consumeBacktickSubstitution(false);
				continue;
			}
			if (ch === '(') {
				depth += 1;
			} else if (ch === ')') {
				depth -= 1;
			}
			i += 1;
		}
		return source.slice(start, i);
	};

	/**
	 * @returns {string}
	 */
	const consumeParamExpansion = () => {
		const start = i;
		i += 2; // ${
		let depth = 1;
		while (i < len && depth > 0) {
			const ch = source[i] ?? '';
			if (ch === '\\' && i + 1 < len) {
				i += 2;
				continue;
			}
			if (ch === "'") {
				i += 1;
				while (i < len && source[i] !== "'") i += 1;
				if (i < len) i += 1;
				continue;
			}
			if (ch === '"') {
				consumeDoubleQuoted();
				continue;
			}
			if (ch === '$' && source[i + 1] === '{') {
				depth += 1;
				i += 2;
				continue;
			}
			if (ch === '$' && source[i + 1] === '(') {
				if (source[i + 2] === '(') {
					consumeArithmeticExpansion();
				} else {
					i = scanShellRange(source, i + 2, true, segments);
				}
				continue;
			}
			if (ch === '`') {
				consumeBacktickSubstitution(false);
				continue;
			}
			if (ch === '}') {
				depth -= 1;
			}
			i += 1;
		}
		return source.slice(start, i);
	};

	/**
	 * @returns {string}
	 */
	const consumeDoubleQuoted = () => {
		i += 1; // opening "
		let text = '';
		while (i < len) {
			const ch = source[i] ?? '';
			if (ch === '"') {
				i += 1;
				break;
			}
			if (ch === '\\' && i + 1 < len) {
				const next = source[i + 1] ?? '';
				if (next === '\n') {
					i += 2;
					continue;
				}
				if (next === '\r' && source[i + 2] === '\n') {
					i += 3;
					continue;
				}
				if (next === '"' || next === '\\' || next === '$' || next === '`') {
					text += next;
				} else {
					text += `\\${next}`;
				}
				i += 2;
				continue;
			}
			if (ch === '$' && source[i + 1] === '(') {
				if (source[i + 2] === '(') {
					text += consumeArithmeticExpansion();
				} else {
					const subStart = i;
					i = scanShellRange(source, i + 2, true, segments);
					text += source.slice(subStart, i);
				}
				continue;
			}
			if (ch === '$' && source[i + 1] === '{') {
				text += consumeParamExpansion();
				continue;
			}
			if (ch === '`') {
				text += consumeBacktickSubstitution(true);
				continue;
			}
			text += ch;
			i += 1;
		}
		return text;
	};

	while (i < len) {
		const ch = source[i] ?? '';

		if (ch === ' ' || ch === '\t' || ch === '\r') {
			flushToken();
			i += 1;
			continue;
		}

		if (ch === '\n') {
			flushSegment(i);
			i += 1;
			segmentStart = i;
			continue;
		}

		if (ch === '#' && !hasToken) {
			flushSegment(i);
			while (i < len && source[i] !== '\n') i += 1;
			if (i < len && source[i] === '\n') i += 1;
			segmentStart = i;
			continue;
		}

		if (ch === '\\') {
			if (i + 1 < len) {
				const next = source[i + 1] ?? '';
				if (next === '\n') {
					i += 2;
					continue;
				}
				if (next === '\r' && source[i + 2] === '\n') {
					i += 3;
					continue;
				}
				currentToken += next;
				hasToken = true;
				currentTokenQuoted = true;
				i += 2;
				continue;
			}
			currentToken += '\\';
			hasToken = true;
			currentTokenQuoted = true;
			i += 1;
			continue;
		}

		if (ch === "'") {
			hasToken = true;
			currentTokenQuoted = true;
			i += 1;
			while (i < len && source[i] !== "'") {
				currentToken += source[i] ?? '';
				i += 1;
			}
			if (i < len && source[i] === "'") i += 1;
			continue;
		}

		if (ch === '$' && source[i + 1] === "'") {
			hasToken = true;
			currentTokenQuoted = true;
			i += 2;
			while (i < len) {
				const innerCh = source[i] ?? '';
				if (innerCh === '\\' && i + 1 < len) {
					currentToken += source[i + 1] ?? '';
					i += 2;
					continue;
				}
				i += 1;
				if (innerCh === "'") break;
				currentToken += innerCh;
			}
			continue;
		}

		if (ch === '"') {
			hasToken = true;
			currentTokenQuoted = true;
			currentToken += consumeDoubleQuoted();
			continue;
		}

		if (ch === '$' && source[i + 1] === '(') {
			hasToken = true;
			if (source[i + 2] === '(') {
				currentToken += consumeArithmeticExpansion();
			} else {
				const subStart = i;
				i = scanShellRange(source, i + 2, true, segments);
				currentToken += source.slice(subStart, i);
			}
			continue;
		}

		if (ch === '$' && source[i + 1] === '{') {
			hasToken = true;
			currentToken += consumeParamExpansion();
			continue;
		}

		if (ch === '`') {
			hasToken = true;
			currentToken += consumeBacktickSubstitution(false);
			continue;
		}

		if (ch === ';') {
			flushToken();
			const topCase = caseStack[caseStack.length - 1];
			if (topCase && topCase.state === 'inBody' && topCase.parenDepth === parenDepth) {
				if (source[i + 1] === ';' && source[i + 2] === '&') {
					flushSegment(i);
					i += 3;
					segmentStart = i;
					resetCasePattern(topCase);
					continue;
				}
				if (source[i + 1] === ';' || source[i + 1] === '&') {
					flushSegment(i);
					i += 2;
					segmentStart = i;
					resetCasePattern(topCase);
					continue;
				}
			}
			flushSegment(i);
			i += 1;
			segmentStart = i;
			continue;
		}

		if (ch === '|') {
			flushToken();
			const topCase = caseStack[caseStack.length - 1];
			if (topCase && topCase.state === 'expectPattern' && topCase.parenDepth === parenDepth) {
				topCase.patternHasTokens = true;
				i += 1;
				continue;
			}
			flushSegment(i);
			i += source[i + 1] === '|' ? 2 : 1;
			segmentStart = i;
			continue;
		}

		if (ch === '&') {
			if (source[i + 1] === '&') {
				flushSegment(i);
				i += 2;
				segmentStart = i;
				continue;
			}
			const prev = i > 0 ? (source[i - 1] ?? '') : '';
			const next = source[i + 1] ?? '';
			if (prev !== '>' && prev !== '<' && next !== '>') {
				flushSegment(i);
				i += 1;
				segmentStart = i;
				continue;
			}
		}

		if (ch === '(') {
			const topCase = caseStack[caseStack.length - 1];
			if (topCase && topCase.state === 'expectPattern' && topCase.parenDepth === parenDepth) {
				if (
					!topCase.hasLeadingParen &&
					!topCase.patternHasTokens &&
					!hasToken &&
					topCase.patternParenDepth === 0
				) {
					topCase.hasLeadingParen = true;
					i += 1;
					continue;
				}
				topCase.patternParenDepth += 1;
				currentToken += '(';
				hasToken = true;
				i += 1;
				continue;
			}
			parenDepth += 1;
			flushSegment(i);
			i += 1;
			segmentStart = i;
			continue;
		}

		if (ch === ')') {
			const topCase = caseStack[caseStack.length - 1];
			if (
				topCase &&
				topCase.state === 'expectPattern' &&
				topCase.parenDepth === parenDepth &&
				topCase.patternParenDepth > 0
			) {
				topCase.patternParenDepth -= 1;
				currentToken += ')';
				hasToken = true;
				i += 1;
				continue;
			}
			flushToken();
			const activeCase = caseStack[caseStack.length - 1];
			if (
				activeCase &&
				activeCase.state === 'expectPattern' &&
				activeCase.parenDepth === parenDepth
			) {
				activeCase.state = 'inBody';
				currentTokens = [];
				commandPosition = true;
				i += 1;
				segmentStart = i;
				continue;
			}
			if (stopAtCloseParen && parenDepth === 0) {
				flushSegment(i);
				return i + 1;
			}
			if (parenDepth > 0) parenDepth -= 1;
			flushSegment(i);
			i += 1;
			segmentStart = i;
			continue;
		}

		currentToken += ch;
		hasToken = true;
		i += 1;
	}

	flushSegment(i);
	return i;
}

/**
 * @param {string} source
 * @returns {ShellCommandSegment[]}
 */
function scanShellCommandSegments(source) {
	/** @type {ShellCommandSegment[]} */
	const segments = [];
	scanShellRange(source, 0, false, segments);
	return segments;
}

/**
 * @param {string} source
 * @param {string} sCtx
 * @returns {void}
 */
function validateStepRunNpmCommands(source, sCtx) {
	const segments = scanShellCommandSegments(source);

	for (const { segment, tokens } of segments) {
		for (let i = 0; i < tokens.length; i += 1) {
			const token = tokens[i] ?? '';
			if (token !== 'npm' && !token.endsWith('/npm')) continue;

			let subcommand = '';
			for (let j = i + 1; j < tokens.length; j += 1) {
				const arg = tokens[j] ?? '';
				if (arg === '--') break;
				if (NPM_VALUE_FLAGS.has(arg)) {
					j += 1;
					continue;
				}
				if (arg.startsWith('-')) {
					continue;
				}
				subcommand = arg;
				break;
			}

			check(
				!BANNED_NPM_INSTALL_SUBCOMMANDS.has(subcommand),
				`${sCtx}: 'npm ${subcommand}' is prohibited in workflows; use 'npm ci --ignore-scripts' instead (got '${segment}').`
			);

			if (NPM_CI_SUBCOMMANDS.has(subcommand)) {
				let hasIgnoreScripts = false;
				let hasDisallowedScriptsFlag = false;
				for (let j = i + 1; j < tokens.length; j += 1) {
					const arg = tokens[j] ?? '';
					if (arg === '--') break;
					if (NPM_VALUE_FLAGS.has(arg)) {
						j += 1;
						continue;
					}
					if (arg === '--ignore-scripts') {
						hasIgnoreScripts = true;
						continue;
					}
					if (arg.startsWith('--ignore-scripts=')) {
						const value = arg.slice('--ignore-scripts='.length).toLowerCase();
						if (value === 'true') {
							hasIgnoreScripts = true;
						} else {
							hasDisallowedScriptsFlag = true;
						}
						continue;
					}
					if (arg === '--no-ignore-scripts' || arg.startsWith('--no-ignore-scripts=')) {
						hasDisallowedScriptsFlag = true;
						continue;
					}
					if (arg === '--foreground-scripts') {
						hasDisallowedScriptsFlag = true;
						continue;
					}
					if (arg.startsWith('--foreground-scripts=')) {
						const value = arg.slice('--foreground-scripts='.length).toLowerCase();
						if (value !== 'false') {
							hasDisallowedScriptsFlag = true;
						}
						continue;
					}
				}
				check(
					hasIgnoreScripts && !hasDisallowedScriptsFlag,
					`${sCtx}: npm ci command must include '--ignore-scripts' (got '${segment}').`
				);
			}
		}
	}
}

/**
 * @param {unknown} value
 * @param {string} ctx
 * @returns {'bash' | 'sh'}
 */
function parseSupportedShell(value, ctx) {
	check(
		isNonEmptyString(value) && SUPPORTED_SHELLS.has(value.trim()),
		`${ctx}: shell must be 'bash' or 'sh' (got '${String(value)}').`
	);
	return /** @type {'bash' | 'sh'} */ (value.trim());
}

/**
 * @param {unknown} defaults
 * @param {string} ctx
 * @returns {'bash' | 'sh' | undefined}
 */
function resolveDefaultsShell(defaults, ctx) {
	if (defaults === undefined) return undefined;
	check(isPlainObject(defaults), `${ctx}: defaults must be a mapping.`);
	if (defaults.run === undefined) return undefined;
	check(isPlainObject(defaults.run), `${ctx}: defaults.run must be a mapping.`);
	if (defaults.run.shell === undefined) return undefined;
	return parseSupportedShell(defaults.run.shell, `${ctx}.defaults.run.shell`);
}

/**
 * Validate a GitHub Actions workflow YAML document for syntax, schedule cron syntax,
 * and Flavorithm's CI security policies.
 *
 * @param {string} source
 * @param {string} [label]
 * @param {VerifyGithubConfigsOptions} [options]
 * @returns {Record<string, unknown>}
 */
export function validateWorkflowYaml(
	source,
	label = '.github/workflows/workflow.yml',
	{ rootDir } = {}
) {
	const { doc, mapping: workflow } = parseYamlDocument(source, label);
	check(isNonEmptyString(workflow.name), `${label}: top-level 'name' is required.`);

	const onConfig = workflow.on;
	check(
		isNonEmptyString(onConfig) ||
			isNonEmptyStringArray(onConfig) ||
			(isPlainObject(onConfig) && Object.keys(onConfig).length > 0),
		`${label}: 'on' must configure at least one trigger.`
	);
	const triggerNames = isNonEmptyString(onConfig)
		? [onConfig.trim()]
		: isNonEmptyStringArray(onConfig)
			? onConfig.map((trigger) => trigger.trim())
			: Object.keys(onConfig).map((trigger) => trigger.trim());
	check(
		!triggerNames.includes('pull_request_target'),
		`${label}: 'pull_request_target' trigger is prohibited.`
	);

	if (isPlainObject(onConfig) && Object.hasOwn(onConfig, 'schedule')) {
		const schedule = onConfig.schedule;
		check(Array.isArray(schedule) && schedule.length > 0, `${label}: on.schedule cannot be empty.`);
		for (const [i, item] of schedule.entries()) {
			check(isPlainObject(item) && isNonEmptyString(item.cron), `${label}: schedule cron missing.`);
			validateCronExpression(item.cron, `${label} on.schedule[${i}].cron`);
		}
	}

	const perms = workflow.permissions;
	check(
		isPlainObject(perms) &&
			perms.contents === 'read' &&
			Object.values(perms).every((v) => v === 'read' || v === 'none'),
		`${label}: top-level permissions must set contents: read without top-level write grants.`
	);

	const concurrency = workflow.concurrency;
	check(
		isPlainObject(concurrency) &&
			isNonEmptyString(concurrency.group) &&
			(typeof concurrency['cancel-in-progress'] === 'boolean' ||
				isNonEmptyString(concurrency['cancel-in-progress'])),
		`${label}: top-level concurrency must specify 'group' and 'cancel-in-progress'.`
	);

	const workflowDefaultShell = resolveDefaultsShell(workflow.defaults, label);

	const jobs = workflow.jobs;
	check(isPlainObject(jobs) && Object.keys(jobs).length > 0, `${label}: jobs cannot be empty.`);

	/** @type {Map<string, string[]>} */
	const needsGraph = new Map();

	for (const [jobId, job] of Object.entries(jobs)) {
		const jCtx = `${label} jobs.${jobId}`;
		check(isPlainObject(job), `${jCtx}: job must be a mapping.`);
		const jobDefaultShell = resolveDefaultsShell(job.defaults, jCtx);
		check(
			isValidRunsOn(job['runs-on']),
			`${jCtx}: runs-on must be a non-empty runner string, label array, or group/labels mapping.`
		);
		check(
			typeof job['timeout-minutes'] === 'number' &&
				Number.isFinite(job['timeout-minutes']) &&
				job['timeout-minutes'] > 0,
			`${jCtx}: timeout-minutes must be a positive number.`
		);

		const needs =
			job.needs === undefined
				? []
				: isNonEmptyString(job.needs)
					? [job.needs]
					: isNonEmptyStringArray(job.needs)
						? job.needs
						: null;
		check(
			needs !== null && needs.every((dep) => dep !== jobId && Object.hasOwn(jobs, dep)),
			`${jCtx}: needs must reference other defined jobs in this workflow.`
		);
		needsGraph.set(jobId, needs);

		if (job.permissions !== undefined) {
			check(
				isPlainObject(job.permissions),
				`${jCtx}: permissions must be a mapping object (shorthands like 'write-all' or 'read-all' are prohibited).`
			);
			for (const [scope, level] of Object.entries(job.permissions)) {
				if (level === 'read' || level === 'none') continue;
				if (scope === 'packages' && level === 'write') {
					check(
						jobId === 'publish' && needs.includes('gate'),
						`${jCtx}: packages: write is restricted to the 'publish' job gated by 'needs: gate'.`
					);
					continue;
				}
				if (scope === 'security-events' && level === 'write') {
					check(
						jobId === 'codeql',
						`${jCtx}: security-events: write is restricted to the 'codeql' job.`
					);
					continue;
				}
				throw new Error(
					`${jCtx}: permission '${scope}: ${String(level)}' is not allowed (expected 'read' or 'none').`
				);
			}
		}

		check(Array.isArray(job.steps) && job.steps.length > 0, `${jCtx}: steps cannot be empty.`);
		/** @type {Set<string>} */
		const codeqlShas = new Set();

		for (const [stepIndex, step] of job.steps.entries()) {
			const sCtx = `${jCtx}.steps[${stepIndex}]`;
			check(isPlainObject(step), `${sCtx}: step must be a mapping.`);
			const hasUses = step.uses !== undefined;
			const hasRun = step.run !== undefined;
			check(hasUses !== hasRun, `${sCtx}: step must define either 'uses' or 'run', not both.`);

			if (hasUses) {
				check(step.shell === undefined, `${sCtx}: 'shell' is not allowed on a 'uses' step.`);
				check(isNonEmptyString(step.uses), `${sCtx}: uses must be a non-empty string.`);
				const spec = step.uses.trim();
				const normalizedSpec = spec.toLowerCase();
				if (spec.startsWith('./')) {
					check(
						!spec.includes('@'),
						`${sCtx}: local action '${spec}' must not include an '@' ref suffix.`
					);
					check(
						!spec.includes('\\'),
						`${sCtx}: local action '${spec}' must use '/' path separators.`
					);
					let end = spec.length;
					while (end > 2 && spec[end - 1] === '/') end -= 1;
					const subpath = spec.slice(2, end);
					const segments = subpath.split('/');
					check(
						subpath.length > 0 &&
							segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..'),
						`${sCtx}: local action '${spec}' must stay within the repository without '..' traversal.`
					);
					if (rootDir !== undefined) {
						const resolvedRoot = resolve(rootDir);
						const actionDir = resolve(resolvedRoot, subpath);
						const rel = relative(resolvedRoot, actionDir);
						check(
							rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel),
							`${sCtx}: local action '${spec}' must resolve inside the repository.`
						);
						check(
							existsSync(actionDir) && statSync(actionDir).isDirectory(),
							`${sCtx}: local action directory '${spec}' does not exist.`
						);
						const realRoot = realpathSync(resolvedRoot);
						const realActionDir = realpathSync(actionDir);
						const realRel = relative(realRoot, realActionDir);
						check(
							realRel.length > 0 && !realRel.startsWith('..') && !isAbsolute(realRel),
							`${sCtx}: local action '${spec}' must resolve inside the repository.`
						);
					}
				} else {
					const shaMatch = spec.match(PINNED_ACTION_PATTERN);
					const usesNode = doc.getIn(['jobs', jobId, 'steps', stepIndex, 'uses'], true);
					const comment = isScalar(usesNode) ? (usesNode.comment ?? '') : '';
					check(
						Boolean(shaMatch) && ACTION_VERSION_COMMENT_PATTERN.test(comment),
						`${sCtx}: external action '${spec}' must pin a 40-char lowercase commit SHA with a '# vX.Y.Z' comment.`
					);
					if (normalizedSpec.startsWith('github/codeql-action/') && shaMatch?.[1]) {
						codeqlShas.add(shaMatch[1]);
					}
				}
				const withInputs = isPlainObject(step.with) ? step.with : null;
				if (normalizedSpec.startsWith('actions/checkout@')) {
					check(
						withInputs?.['persist-credentials'] === false,
						`${sCtx}: actions/checkout must set with.persist-credentials: false.`
					);
				}
				if (normalizedSpec.startsWith('actions/setup-node@')) {
					check(
						String(withInputs?.['node-version'] ?? '') === '24',
						`${sCtx}: actions/setup-node must set with.node-version: 24.`
					);
				}
			} else {
				const stepShell =
					step.shell !== undefined
						? parseSupportedShell(step.shell, `${sCtx}.shell`)
						: (jobDefaultShell ?? workflowDefaultShell ?? 'bash');
				check(isNonEmptyString(step.run), `${sCtx}: run must be a non-empty string.`);
				check(
					!step.run.includes('${{'),
					`${sCtx}: run script must not inline '\${{' expressions; bind dynamic values via step env.`
				);
				validateStepRunNpmCommands(step.run, sCtx);
				validateShellScript(step.run, { shell: stepShell, label: sCtx });
			}
		}

		check(
			codeqlShas.size <= 1,
			`${jCtx}: all github/codeql-action/* steps must pin the same commit SHA.`
		);
	}

	/** @type {Map<string, 1 | 2>} */
	const visitState = new Map();
	/** @type {string[]} */
	const visitStack = [];

	/**
	 * @param {string} currentJobId
	 * @returns {void}
	 */
	const visitJob = (currentJobId) => {
		const state = visitState.get(currentJobId);
		if (state === 2) return;
		if (state === 1) {
			const cycleStart = visitStack.indexOf(currentJobId);
			const cyclePath = [...visitStack.slice(cycleStart), currentJobId].join(' -> ');
			throw new Error(`${label}: circular job dependency detected in needs (${cyclePath}).`);
		}
		visitState.set(currentJobId, 1);
		visitStack.push(currentJobId);
		for (const dep of needsGraph.get(currentJobId) ?? []) {
			visitJob(dep);
		}
		visitStack.pop();
		visitState.set(currentJobId, 2);
	};

	for (const jobId of needsGraph.keys()) {
		if (!visitState.has(jobId)) {
			visitJob(jobId);
		}
	}

	return workflow;
}

/**
 * Validate `.github/dependabot.yml` and every `.github/workflows/*.yml` file in `rootDir`.
 *
 * @param {VerifyGithubConfigsOptions} [options]
 * @returns {VerifyGithubConfigsResult}
 */
export function verifyGithubConfigs({ rootDir = DEFAULT_ROOT_DIR } = {}) {
	const resolvedRoot = resolve(rootDir);
	const dependabotPath = join(resolvedRoot, '.github', 'dependabot.yml');
	check(
		existsSync(dependabotPath),
		'Missing required Dependabot configuration at .github/dependabot.yml.'
	);

	const dependabotRelPath = relative(resolvedRoot, dependabotPath).split(sep).join('/');
	const dependabotConfig = validateDependabotYaml(
		readFileSync(dependabotPath, 'utf8'),
		dependabotRelPath
	);

	const workflowsDir = join(resolvedRoot, '.github', 'workflows');
	check(
		existsSync(workflowsDir),
		'Missing required GitHub Actions directory at .github/workflows.'
	);

	const workflowEntries = readdirSync(workflowsDir, { withFileTypes: true })
		.filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
		.map((entry) => entry.name)
		.sort();
	check(
		workflowEntries.length > 0,
		'No GitHub Actions workflow YAML files found in .github/workflows.'
	);

	/** @type {string[]} */
	const workflowFiles = [];
	for (const fileName of workflowEntries) {
		const workflowPath = join(workflowsDir, fileName);
		const workflowRelPath = relative(resolvedRoot, workflowPath).split(sep).join('/');
		const parsed = validateWorkflowYaml(readFileSync(workflowPath, 'utf8'), workflowRelPath, {
			rootDir: resolvedRoot
		});
		if (isPlainObject(parsed.jobs)) {
			for (const [jobId, job] of Object.entries(parsed.jobs)) {
				if (!isPlainObject(job) || !isPlainObject(job.permissions)) continue;
				if (workflowRelPath !== '.github/workflows/container.yml') {
					check(
						job.permissions.packages !== 'write',
						`${workflowRelPath} jobs.${jobId}: packages: write is only permitted in .github/workflows/container.yml.`
					);
				}
				if (workflowRelPath !== '.github/workflows/security.yml') {
					check(
						job.permissions['security-events'] !== 'write',
						`${workflowRelPath} jobs.${jobId}: security-events: write is only permitted in .github/workflows/security.yml.`
					);
				}
			}
		}
		workflowFiles.push(workflowRelPath);
	}

	validateDependabotDirectories(dependabotConfig, dependabotRelPath, resolvedRoot);

	return { dependabotFile: dependabotRelPath, workflowFiles };
}

/**
 * @param {readonly string[]} argv
 * @returns {VerifyGithubConfigsOptions}
 */
function parseCliArgs(argv) {
	/** @type {VerifyGithubConfigsOptions} */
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
		verifyGithubConfigs(parseCliArgs(process.argv.slice(2)));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isScalar, parseDocument } from 'yaml';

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
 * Validate `.github/dependabot.yml` YAML syntax, schedules, and Flavorithm's Dependabot policies.
 *
 * @param {string} source
 * @param {string} [label]
 * @returns {Record<string, unknown>}
 */
export function validateDependabotYaml(source, label = '.github/dependabot.yml') {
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
			isNonEmptyStringArray(dirs) && dirs.every((dir) => dir.trim().startsWith('/')),
			`${ctx}: directory paths must start with '/'.`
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
				isNonEmptyStringArray(formatters?.patterns) && formatters.patterns.includes('prettier*'),
				`${ctx}: groups.formatters.patterns must include 'prettier*'.`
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
					!Array.isArray(group['update-types']) || !group['update-types'].includes('major'),
					`${ctx}: npm group '${name}' must not bundle major updates.`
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
	return config;
}

/**
 * @param {string} source
 * @returns {string[]}
 */
function extractNpmCiCommands(source) {
	return source
		.split(/\r?\n/)
		.filter((line) => !/^\s*#/.test(line))
		.join('\n')
		.replace(/\\\n\s*/g, ' ')
		.split(/\n|&&|\|\||;|\|/)
		.map((s) => s.trim())
		.filter((s) => /\bnpm\s+ci\b/.test(s));
}

/**
 * Validate a GitHub Actions workflow YAML document for syntax, schedule cron syntax,
 * and Flavorithm's CI security policies.
 *
 * @param {string} source
 * @param {string} [label]
 * @returns {Record<string, unknown>}
 */
export function validateWorkflowYaml(source, label = '.github/workflows/workflow.yml') {
	const { doc, mapping: workflow } = parseYamlDocument(source, label);
	check(isNonEmptyString(workflow.name), `${label}: top-level 'name' is required.`);

	const onConfig = workflow.on;
	check(
		isNonEmptyString(onConfig) ||
			isNonEmptyStringArray(onConfig) ||
			(isPlainObject(onConfig) && Object.keys(onConfig).length > 0),
		`${label}: 'on' must configure at least one trigger.`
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

	const jobs = workflow.jobs;
	check(isPlainObject(jobs) && Object.keys(jobs).length > 0, `${label}: jobs cannot be empty.`);

	for (const [jobId, job] of Object.entries(jobs)) {
		const jCtx = `${label} jobs.${jobId}`;
		check(isPlainObject(job), `${jCtx}: job must be a mapping.`);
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

		if (isPlainObject(job.permissions) && job.permissions.packages === 'write') {
			check(
				jobId === 'publish' && needs.includes('gate'),
				`${jCtx}: packages: write is restricted to the 'publish' job gated by 'needs: gate'.`
			);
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
				check(isNonEmptyString(step.uses), `${sCtx}: uses must be a non-empty string.`);
				const spec = step.uses.trim();
				if (!spec.startsWith('./')) {
					const shaMatch = spec.match(PINNED_ACTION_PATTERN);
					const usesNode = doc.getIn(['jobs', jobId, 'steps', stepIndex, 'uses'], true);
					const comment = isScalar(usesNode) ? (usesNode.comment ?? '') : '';
					check(
						Boolean(shaMatch) && ACTION_VERSION_COMMENT_PATTERN.test(comment),
						`${sCtx}: external action '${spec}' must pin a 40-char lowercase commit SHA with a '# vX.Y.Z' comment.`
					);
					if (spec.startsWith('github/codeql-action/') && shaMatch?.[1]) {
						codeqlShas.add(shaMatch[1]);
					}
				}
				const withInputs = isPlainObject(step.with) ? step.with : null;
				if (spec.startsWith('actions/checkout@')) {
					check(
						withInputs?.['persist-credentials'] === false,
						`${sCtx}: actions/checkout must set with.persist-credentials: false.`
					);
				}
				if (spec.startsWith('actions/setup-node@')) {
					check(
						String(withInputs?.['node-version'] ?? '') === '24',
						`${sCtx}: actions/setup-node must set with.node-version: 24.`
					);
				}
			} else {
				check(isNonEmptyString(step.run), `${sCtx}: run must be a non-empty string.`);
				for (const cmd of extractNpmCiCommands(step.run)) {
					check(
						/(?:^|\s)--ignore-scripts(?:\s|$)/.test(cmd),
						`${sCtx}: npm ci command must include '--ignore-scripts' (got '${cmd}').`
					);
				}
			}
		}

		check(
			codeqlShas.size <= 1,
			`${jCtx}: all github/codeql-action/* steps must pin the same commit SHA.`
		);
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
	validateDependabotYaml(readFileSync(dependabotPath, 'utf8'), dependabotRelPath);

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
		const parsed = validateWorkflowYaml(readFileSync(workflowPath, 'utf8'), workflowRelPath);
		if (workflowRelPath !== '.github/workflows/container.yml' && isPlainObject(parsed.jobs)) {
			for (const [jobId, job] of Object.entries(parsed.jobs)) {
				check(
					!isPlainObject(job) ||
						!isPlainObject(job.permissions) ||
						job.permissions.packages !== 'write',
					`${workflowRelPath} jobs.${jobId}: packages: write is only permitted in .github/workflows/container.yml.`
				);
			}
		}
		workflowFiles.push(workflowRelPath);
	}

	return { dependabotFile: dependabotRelPath, workflowFiles };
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

if (isDirectExecution()) {
	try {
		verifyGithubConfigs(parseCliArgs(process.argv.slice(2)));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { z } from 'zod';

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

const identifierPattern = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const envVarNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const githubExpressionPattern = /^\$\{\{[\s\S]+\}\}$/;
const cronFieldTokenPattern = /^[0-9*,/-]+$/;

const jobIdSchema = z.string().regex(identifierPattern, 'Expected valid GitHub Actions identifier');
const stepIdSchema = z.string().regex(identifierPattern, 'Expected valid GitHub Actions step id');
const envKeySchema = z
	.string()
	.regex(envVarNamePattern, 'Expected valid environment variable name');

const scalarValueSchema = z.union([z.string(), z.number(), z.boolean()]);
const nonEmptyStringSchema = z.string().trim().min(1);
const nonEmptyStringListSchema = z.array(nonEmptyStringSchema).min(1);
const expressionStringSchema = z
	.string()
	.trim()
	.regex(githubExpressionPattern, 'Expected GitHub Actions ${{ ... }} expression');
const booleanOrExpressionSchema = z.union([z.boolean(), expressionStringSchema]);
const positiveNumberOrExpressionSchema = z.union([z.number().positive(), expressionStringSchema]);

/**
 * @param {string} value
 * @returns {boolean}
 */
function isValidPosixCron(value) {
	const fields = value.trim().split(/\s+/);
	if (fields.length !== 5) return false;
	return fields.every((field) => field.length > 0 && cronFieldTokenPattern.test(field));
}

const cronExpressionSchema = z
	.string()
	.trim()
	.min(1)
	.refine(isValidPosixCron, 'Expected 5-field POSIX cron expression');

const dependabotEcosystemSchema = z.enum([
	'bazel',
	'bun',
	'bundler',
	'cargo',
	'composer',
	'conda',
	'devcontainers',
	'docker',
	'docker-compose',
	'dotnet-sdk',
	'elm',
	'github-actions',
	'gitsubmodule',
	'gomod',
	'gradle',
	'helm',
	'hex',
	'julia',
	'maven',
	'mix',
	'npm',
	'nuget',
	'pip',
	'pub',
	'rust-toolchain',
	'swift',
	'terraform',
	'uv',
	'vcpkg'
]);

const dependabotScheduleSchema = z
	.strictObject({
		interval: z.enum(['daily', 'weekly', 'monthly', 'quarterly', 'semiannually', 'yearly', 'cron']),
		day: z
			.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'])
			.optional(),
		time: z
			.string()
			.regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM 24-hour time')
			.optional(),
		timezone: nonEmptyStringSchema.optional(),
		cronjob: cronExpressionSchema.optional()
	})
	.superRefine((schedule, ctx) => {
		if (schedule.interval === 'cron' && !schedule.cronjob) {
			ctx.addIssue({
				code: 'custom',
				path: ['cronjob'],
				message: "schedule.cronjob is required when schedule.interval is 'cron'."
			});
		}
		if (schedule.interval !== 'cron' && schedule.cronjob !== undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['cronjob'],
				message: "schedule.cronjob is only valid when schedule.interval is 'cron'."
			});
		}
	});

const dependabotGroupSchema = z
	.strictObject({
		'applies-to': z.enum(['version-updates', 'security-updates']).optional(),
		'dependency-type': z.enum(['production', 'development']).optional(),
		patterns: nonEmptyStringListSchema.optional(),
		'exclude-patterns': nonEmptyStringListSchema.optional(),
		'update-types': z
			.array(z.enum(['major', 'minor', 'patch']))
			.min(1)
			.optional()
	})
	.superRefine((group, ctx) => {
		if (
			group.patterns === undefined &&
			group['dependency-type'] === undefined &&
			group['update-types'] === undefined
		) {
			ctx.addIssue({
				code: 'custom',
				message:
					"Dependabot group must define at least one of 'patterns', 'dependency-type', or 'update-types'."
			});
		}
	});

const dependabotAllowItemSchema = z.strictObject({
	'dependency-name': nonEmptyStringSchema.optional(),
	'dependency-type': z.enum(['direct', 'indirect', 'all', 'production', 'development']).optional()
});

const dependabotIgnoreItemSchema = z.strictObject({
	'dependency-name': nonEmptyStringSchema,
	versions: nonEmptyStringListSchema.optional(),
	'update-types': z
		.array(
			z.enum([
				'version-update:semver-major',
				'version-update:semver-minor',
				'version-update:semver-patch'
			])
		)
		.min(1)
		.optional()
});

const dependabotCommitMessageSchema = z.strictObject({
	prefix: z.string().trim().min(1).max(50).optional(),
	'prefix-development': z.string().trim().min(1).max(50).optional(),
	include: z.literal('scope').optional()
});

const dependabotCooldownSchema = z.strictObject({
	'default-days': z.number().int().min(1).max(90).optional(),
	'semver-major-days': z.number().int().min(1).max(90).optional(),
	'semver-minor-days': z.number().int().min(1).max(90).optional(),
	'semver-patch-days': z.number().int().min(1).max(90).optional(),
	include: nonEmptyStringListSchema.optional(),
	exclude: nonEmptyStringListSchema.optional()
});

const dependabotDirectorySchema = z
	.string()
	.trim()
	.min(1)
	.startsWith('/', "Dependabot directory path must start with '/'");

const dependabotUpdateSchema = z
	.strictObject({
		'package-ecosystem': dependabotEcosystemSchema,
		directory: dependabotDirectorySchema.optional(),
		directories: z.array(dependabotDirectorySchema).min(1).optional(),
		schedule: dependabotScheduleSchema,
		'open-pull-requests-limit': z.number().int().min(0).max(100).optional(),
		groups: z.record(nonEmptyStringSchema, dependabotGroupSchema).optional(),
		allow: z.array(dependabotAllowItemSchema).min(1).optional(),
		ignore: z.array(dependabotIgnoreItemSchema).min(1).optional(),
		labels: nonEmptyStringListSchema.optional(),
		assignees: nonEmptyStringListSchema.optional(),
		reviewers: nonEmptyStringListSchema.optional(),
		milestone: z.number().int().positive().optional(),
		'pull-request-branch-name': z
			.strictObject({
				separator: z.enum(['-', '_', '/'])
			})
			.optional(),
		'rebase-strategy': z.enum(['auto', 'disabled']).optional(),
		'target-branch': nonEmptyStringSchema.optional(),
		vendor: z.boolean().optional(),
		'versioning-strategy': z
			.enum(['auto', 'increase', 'increase-if-necessary', 'lockfile-only', 'widen'])
			.optional(),
		'commit-message': dependabotCommitMessageSchema.optional(),
		'insecure-external-code-execution': z.enum(['allow', 'deny']).optional(),
		registries: z.union([z.literal('*'), nonEmptyStringListSchema]).optional(),
		cooldown: dependabotCooldownSchema.optional()
	})
	.superRefine((entry, ctx) => {
		const hasDirectory = entry.directory !== undefined;
		const hasDirectories = entry.directories !== undefined;
		if (hasDirectory === hasDirectories) {
			ctx.addIssue({
				code: 'custom',
				path: ['directory'],
				message: "Dependabot update entry must specify exactly one of 'directory' or 'directories'."
			});
		}
	});

/**
 * @param {readonly ('major' | 'minor' | 'patch')[] | undefined} updateTypes
 * @returns {boolean}
 */
function isMinorAndPatchOnly(updateTypes) {
	if (!updateTypes) return false;
	if (new Set(updateTypes).size !== updateTypes.length) return false;
	return (
		updateTypes.includes('minor') && updateTypes.includes('patch') && !updateTypes.includes('major')
	);
}

/**
 * @param {string} glob
 * @returns {RegExp}
 */
function dependabotGlobToRegExp(glob) {
	const escaped = glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*');
	return new RegExp(`^${escaped}$`);
}

/**
 * @param {readonly string[] | undefined} patterns
 * @returns {boolean}
 */
function canMatchPrettierPackages(patterns) {
	if (!patterns) return true;
	return patterns.some((pattern) => {
		const matcher = dependabotGlobToRegExp(pattern);
		return matcher.test('prettier') || matcher.test('prettier-plugin-svelte');
	});
}

const dependabotConfigSchema = z
	.strictObject({
		version: z.literal(2),
		'enable-beta-ecosystems': z.boolean().optional(),
		registries: z
			.record(nonEmptyStringSchema, z.record(nonEmptyStringSchema, z.unknown()))
			.optional(),
		updates: z.array(dependabotUpdateSchema).min(1)
	})
	.superRefine((config, ctx) => {
		const npmIndices = config.updates
			.map((entry, index) => (entry['package-ecosystem'] === 'npm' ? index : -1))
			.filter((index) => index !== -1);

		if (npmIndices.length === 0) {
			ctx.addIssue({
				code: 'custom',
				path: ['updates'],
				message: "Dependabot configuration must include an 'npm' package-ecosystem entry."
			});
			return;
		}

		for (const index of npmIndices) {
			const entry = config.updates[index];
			if (!entry) continue;
			const groups = entry.groups;
			const formatters = groups?.formatters;
			if (!formatters) {
				ctx.addIssue({
					code: 'custom',
					path: ['updates', index, 'groups', 'formatters'],
					message: "npm Dependabot groups must define a 'formatters' group for prettier* updates."
				});
			} else {
				if (!formatters.patterns?.includes('prettier*')) {
					ctx.addIssue({
						code: 'custom',
						path: ['updates', index, 'groups', 'formatters', 'patterns'],
						message: "npm 'formatters' group must include 'prettier*' in patterns."
					});
				}
				if (
					formatters['exclude-patterns']?.some(
						(pattern) => pattern === '*' || pattern.startsWith('prettier')
					)
				) {
					ctx.addIssue({
						code: 'custom',
						path: ['updates', index, 'groups', 'formatters', 'exclude-patterns'],
						message: "npm 'formatters' group must not exclude 'prettier*'."
					});
				}
				if (!isMinorAndPatchOnly(formatters['update-types'])) {
					ctx.addIssue({
						code: 'custom',
						path: ['updates', index, 'groups', 'formatters', 'update-types'],
						message: "npm 'formatters' group must restrict update-types to [minor, patch]."
					});
				}
			}

			const compatibleUpdates = groups?.['compatible-updates'];
			if (!compatibleUpdates) {
				ctx.addIssue({
					code: 'custom',
					path: ['updates', index, 'groups', 'compatible-updates'],
					message: "npm Dependabot groups must define a 'compatible-updates' group."
				});
			} else {
				if (!compatibleUpdates.patterns?.includes('*')) {
					ctx.addIssue({
						code: 'custom',
						path: ['updates', index, 'groups', 'compatible-updates', 'patterns'],
						message: "npm 'compatible-updates' group must include '*' in patterns."
					});
				}
				if (!compatibleUpdates['exclude-patterns']?.includes('prettier*')) {
					ctx.addIssue({
						code: 'custom',
						path: ['updates', index, 'groups', 'compatible-updates', 'exclude-patterns'],
						message: "npm 'compatible-updates' group must include 'prettier*' in exclude-patterns."
					});
				}
				if (!isMinorAndPatchOnly(compatibleUpdates['update-types'])) {
					ctx.addIssue({
						code: 'custom',
						path: ['updates', index, 'groups', 'compatible-updates', 'update-types'],
						message: "npm 'compatible-updates' group must restrict update-types to [minor, patch]."
					});
				}
			}

			if (groups) {
				for (const [groupName, group] of Object.entries(groups)) {
					if (groupName === 'formatters' || groupName === 'compatible-updates') continue;
					if (
						canMatchPrettierPackages(group.patterns) &&
						!group['exclude-patterns']?.includes('prettier*')
					) {
						ctx.addIssue({
							code: 'custom',
							path: ['updates', index, 'groups', groupName, 'exclude-patterns'],
							message: `npm group '${groupName}' matches prettier packages and must include 'prettier*' in exclude-patterns.`
						});
					}
				}
			}
		}
	});

const permissionLevelSchema = z.enum(['read', 'write', 'none']);

const workflowPermissionsSchema = z.union([
	z.enum(['read-all', 'write-all']),
	z.strictObject({
		actions: permissionLevelSchema.optional(),
		'artifact-metadata': permissionLevelSchema.optional(),
		attestations: permissionLevelSchema.optional(),
		checks: permissionLevelSchema.optional(),
		contents: permissionLevelSchema.optional(),
		deployments: permissionLevelSchema.optional(),
		discussions: permissionLevelSchema.optional(),
		'id-token': permissionLevelSchema.optional(),
		issues: permissionLevelSchema.optional(),
		models: permissionLevelSchema.optional(),
		packages: permissionLevelSchema.optional(),
		pages: permissionLevelSchema.optional(),
		'pull-requests': permissionLevelSchema.optional(),
		'repository-projects': permissionLevelSchema.optional(),
		'security-events': permissionLevelSchema.optional(),
		statuses: permissionLevelSchema.optional()
	})
]);

const workflowEnvSchema = z.record(envKeySchema, scalarValueSchema);

const workflowDefaultsSchema = z.strictObject({
	run: z
		.strictObject({
			shell: nonEmptyStringSchema.optional(),
			'working-directory': nonEmptyStringSchema.optional()
		})
		.refine(
			(runDefaults) =>
				runDefaults.shell !== undefined || runDefaults['working-directory'] !== undefined,
			"defaults.run must specify 'shell' or 'working-directory'."
		)
});

const workflowConcurrencySchema = z.union([
	nonEmptyStringSchema,
	z.strictObject({
		group: nonEmptyStringSchema,
		'cancel-in-progress': booleanOrExpressionSchema.optional()
	})
]);

/**
 * @param {{
 *   branches?: string[];
 *   'branches-ignore'?: string[];
 *   tags?: string[];
 *   'tags-ignore'?: string[];
 *   paths?: string[];
 *   'paths-ignore'?: string[];
 * }} filter
 * @param {z.RefinementCtx} ctx
 * @returns {void}
 */
function checkBranchTagPathFilterExclusivity(filter, ctx) {
	if (filter.branches !== undefined && filter['branches-ignore'] !== undefined) {
		ctx.addIssue({
			code: 'custom',
			path: ['branches-ignore'],
			message: "Trigger cannot specify both 'branches' and 'branches-ignore'."
		});
	}
	if (filter.tags !== undefined && filter['tags-ignore'] !== undefined) {
		ctx.addIssue({
			code: 'custom',
			path: ['tags-ignore'],
			message: "Trigger cannot specify both 'tags' and 'tags-ignore'."
		});
	}
	if (filter.paths !== undefined && filter['paths-ignore'] !== undefined) {
		ctx.addIssue({
			code: 'custom',
			path: ['paths-ignore'],
			message: "Trigger cannot specify both 'paths' and 'paths-ignore'."
		});
	}
}

const pushTriggerSchema = z
	.strictObject({
		branches: nonEmptyStringListSchema.optional(),
		'branches-ignore': nonEmptyStringListSchema.optional(),
		tags: nonEmptyStringListSchema.optional(),
		'tags-ignore': nonEmptyStringListSchema.optional(),
		paths: nonEmptyStringListSchema.optional(),
		'paths-ignore': nonEmptyStringListSchema.optional()
	})
	.superRefine(checkBranchTagPathFilterExclusivity)
	.nullable();

const pullRequestTriggerSchema = z
	.strictObject({
		types: nonEmptyStringListSchema.optional(),
		branches: nonEmptyStringListSchema.optional(),
		'branches-ignore': nonEmptyStringListSchema.optional(),
		paths: nonEmptyStringListSchema.optional(),
		'paths-ignore': nonEmptyStringListSchema.optional()
	})
	.superRefine(checkBranchTagPathFilterExclusivity)
	.nullable();

const workflowDispatchInputSchema = z
	.strictObject({
		description: nonEmptyStringSchema.optional(),
		required: z.boolean().optional(),
		default: scalarValueSchema.optional(),
		type: z.enum(['boolean', 'choice', 'environment', 'number', 'string']).optional(),
		options: nonEmptyStringListSchema.optional(),
		deprecationMessage: nonEmptyStringSchema.optional()
	})
	.superRefine((input, ctx) => {
		if (input.type === 'choice' && !input.options) {
			ctx.addIssue({
				code: 'custom',
				path: ['options'],
				message: "workflow_dispatch choice input must specify 'options'."
			});
		}
		if (input.type !== 'choice' && input.options !== undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['options'],
				message: "workflow_dispatch 'options' is only valid when type is 'choice'."
			});
		}
	});

const workflowDispatchTriggerSchema = z
	.strictObject({
		inputs: z.record(jobIdSchema, workflowDispatchInputSchema).optional()
	})
	.nullable();

const workflowRunTriggerSchema = z
	.strictObject({
		workflows: nonEmptyStringListSchema,
		types: z
			.array(z.enum(['completed', 'requested', 'in_progress']))
			.min(1)
			.optional(),
		branches: nonEmptyStringListSchema.optional(),
		'branches-ignore': nonEmptyStringListSchema.optional()
	})
	.superRefine(checkBranchTagPathFilterExclusivity);

const scheduleTriggerSchema = z
	.array(
		z.strictObject({
			cron: cronExpressionSchema
		})
	)
	.min(1);

const typesOnlyTriggerSchema = z
	.strictObject({
		types: nonEmptyStringListSchema.optional()
	})
	.nullable();

const bareEventNameSchema = z.enum([
	'check_run',
	'check_suite',
	'create',
	'delete',
	'deployment',
	'deployment_status',
	'discussion',
	'discussion_comment',
	'fork',
	'gollum',
	'issue_comment',
	'issues',
	'label',
	'merge_group',
	'milestone',
	'page_build',
	'public',
	'pull_request',
	'pull_request_review',
	'pull_request_review_comment',
	'pull_request_target',
	'push',
	'registry_package',
	'release',
	'repository_dispatch',
	'status',
	'watch',
	'workflow_call',
	'workflow_dispatch'
]);

const workflowOnMappingSchema = z
	.strictObject({
		push: pushTriggerSchema.optional(),
		pull_request: pullRequestTriggerSchema.optional(),
		pull_request_target: pullRequestTriggerSchema.optional(),
		workflow_dispatch: workflowDispatchTriggerSchema.optional(),
		workflow_run: workflowRunTriggerSchema.optional(),
		schedule: scheduleTriggerSchema.optional(),
		merge_group: typesOnlyTriggerSchema.optional(),
		release: typesOnlyTriggerSchema.optional(),
		repository_dispatch: typesOnlyTriggerSchema.optional(),
		issues: typesOnlyTriggerSchema.optional(),
		issue_comment: typesOnlyTriggerSchema.optional(),
		workflow_call: z
			.strictObject({
				inputs: z.record(jobIdSchema, z.record(nonEmptyStringSchema, z.unknown())).optional(),
				outputs: z.record(jobIdSchema, z.record(nonEmptyStringSchema, z.unknown())).optional(),
				secrets: z.record(jobIdSchema, z.record(nonEmptyStringSchema, z.unknown())).optional()
			})
			.nullable()
			.optional()
	})
	.refine(
		(triggers) => Object.keys(triggers).length > 0,
		"Workflow 'on' mapping must configure at least one trigger."
	);

const workflowOnSchema = z.union([
	bareEventNameSchema,
	z.array(bareEventNameSchema).min(1),
	workflowOnMappingSchema
]);

const conditionExpressionSchema = z.union([z.boolean(), z.number(), nonEmptyStringSchema]);

const workflowStepSchema = z
	.strictObject({
		id: stepIdSchema.optional(),
		if: conditionExpressionSchema.optional(),
		name: nonEmptyStringSchema.optional(),
		uses: nonEmptyStringSchema.optional(),
		run: nonEmptyStringSchema.optional(),
		'working-directory': nonEmptyStringSchema.optional(),
		shell: nonEmptyStringSchema.optional(),
		with: z.record(nonEmptyStringSchema, scalarValueSchema).optional(),
		env: workflowEnvSchema.optional(),
		'continue-on-error': booleanOrExpressionSchema.optional(),
		'timeout-minutes': positiveNumberOrExpressionSchema.optional()
	})
	.superRefine((step, ctx) => {
		const hasUses = step.uses !== undefined;
		const hasRun = step.run !== undefined;
		if (!hasUses && !hasRun) {
			ctx.addIssue({
				code: 'custom',
				path: ['run'],
				message: "Workflow step must define either 'uses' or 'run'."
			});
		} else if (hasUses && hasRun) {
			ctx.addIssue({
				code: 'custom',
				path: ['run'],
				message: "Workflow step cannot define both 'uses' and 'run'."
			});
		}

		if (hasRun && step.with !== undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['with'],
				message: "Workflow 'run' step cannot specify 'with'."
			});
		}

		if (hasUses && step.shell !== undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['shell'],
				message: "Workflow 'uses' step cannot specify 'shell'."
			});
		}

		if (hasUses && step['working-directory'] !== undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['working-directory'],
				message: "Workflow 'uses' step cannot specify 'working-directory'."
			});
		}
	});

const runsOnSchema = z.union([
	nonEmptyStringSchema,
	nonEmptyStringListSchema,
	z
		.strictObject({
			group: nonEmptyStringSchema.optional(),
			labels: z.union([nonEmptyStringSchema, nonEmptyStringListSchema]).optional()
		})
		.refine(
			(target) => target.group !== undefined || target.labels !== undefined,
			"runs-on object must specify 'group' or 'labels'."
		)
]);

const workflowEnvironmentSchema = z.union([
	nonEmptyStringSchema,
	z.strictObject({
		name: nonEmptyStringSchema,
		url: nonEmptyStringSchema.optional()
	})
]);

const workflowStrategySchema = z.strictObject({
	matrix: z.record(nonEmptyStringSchema, z.unknown()),
	'fail-fast': booleanOrExpressionSchema.optional(),
	'max-parallel': positiveNumberOrExpressionSchema.optional()
});

const workflowJobSchema = z
	.strictObject({
		name: nonEmptyStringSchema.optional(),
		needs: z.union([jobIdSchema, z.array(jobIdSchema).min(1)]).optional(),
		if: conditionExpressionSchema.optional(),
		'runs-on': runsOnSchema,
		'timeout-minutes': positiveNumberOrExpressionSchema.optional(),
		permissions: workflowPermissionsSchema.optional(),
		outputs: z.record(jobIdSchema, nonEmptyStringSchema).optional(),
		env: workflowEnvSchema.optional(),
		defaults: workflowDefaultsSchema.optional(),
		concurrency: workflowConcurrencySchema.optional(),
		environment: workflowEnvironmentSchema.optional(),
		'continue-on-error': booleanOrExpressionSchema.optional(),
		strategy: workflowStrategySchema.optional(),
		steps: z.array(workflowStepSchema).min(1)
	})
	.superRefine((job, ctx) => {
		const seenStepIds = new Set();
		for (const [stepIndex, step] of job.steps.entries()) {
			if (!step.id) continue;
			if (seenStepIds.has(step.id)) {
				ctx.addIssue({
					code: 'custom',
					path: ['steps', stepIndex, 'id'],
					message: `Duplicate step id '${step.id}' within job.`
				});
			}
			seenStepIds.add(step.id);
		}
	});

const workflowConfigSchema = z
	.strictObject({
		name: nonEmptyStringSchema,
		'run-name': nonEmptyStringSchema.optional(),
		on: workflowOnSchema,
		permissions: workflowPermissionsSchema.optional(),
		env: workflowEnvSchema.optional(),
		defaults: workflowDefaultsSchema.optional(),
		concurrency: workflowConcurrencySchema.optional(),
		jobs: z.record(jobIdSchema, workflowJobSchema)
	})
	.superRefine((workflow, ctx) => {
		const jobIds = Object.keys(workflow.jobs);
		if (jobIds.length === 0) {
			ctx.addIssue({
				code: 'custom',
				path: ['jobs'],
				message: 'Workflow must define at least one job.'
			});
			return;
		}

		/** @type {Map<string, string[]>} */
		const needsByJob = new Map();

		for (const [jobId, job] of Object.entries(workflow.jobs)) {
			const rawNeeds = job.needs;
			const dependencies =
				typeof rawNeeds === 'string' ? [rawNeeds] : Array.isArray(rawNeeds) ? rawNeeds : [];
			const seenNeeds = new Set();
			/** @type {string[]} */
			const validDependencies = [];

			for (const [depIndex, dependency] of dependencies.entries()) {
				const issuePath = Array.isArray(rawNeeds)
					? ['jobs', jobId, 'needs', depIndex]
					: ['jobs', jobId, 'needs'];

				if (seenNeeds.has(dependency)) {
					ctx.addIssue({
						code: 'custom',
						path: issuePath,
						message: `Job '${jobId}' lists duplicate dependency '${dependency}' in needs.`
					});
					continue;
				}
				seenNeeds.add(dependency);

				if (dependency === jobId) {
					ctx.addIssue({
						code: 'custom',
						path: issuePath,
						message: `Job '${jobId}' cannot depend on itself in needs.`
					});
					continue;
				}

				if (!Object.hasOwn(workflow.jobs, dependency)) {
					ctx.addIssue({
						code: 'custom',
						path: issuePath,
						message: `Job '${jobId}' references unknown job '${dependency}' in needs.`
					});
					continue;
				}

				validDependencies.push(dependency);
			}

			needsByJob.set(jobId, validDependencies);
		}

		/** @type {Map<string, 'visiting' | 'visited'>} */
		const visitState = new Map();

		/**
		 * @param {string} jobId
		 * @param {string[]} stack
		 * @returns {void}
		 */
		const detectCycles = (jobId, stack) => {
			const state = visitState.get(jobId);
			if (state === 'visited') return;
			if (state === 'visiting') {
				const cycleStart = stack.indexOf(jobId);
				const cycle = [...stack.slice(cycleStart >= 0 ? cycleStart : 0), jobId].join(' -> ');
				ctx.addIssue({
					code: 'custom',
					path: ['jobs', jobId, 'needs'],
					message: `Circular job dependency detected in needs: ${cycle}.`
				});
				return;
			}
			visitState.set(jobId, 'visiting');
			for (const dep of needsByJob.get(jobId) ?? []) {
				detectCycles(dep, [...stack, jobId]);
			}
			visitState.set(jobId, 'visited');
		};

		for (const jobId of jobIds) {
			if (!visitState.has(jobId)) {
				detectCycles(jobId, []);
			}
		}
	});

/**
 * @param {readonly PropertyKey[]} issuePath
 * @returns {string}
 */
function formatIssuePath(issuePath) {
	if (issuePath.length === 0) return '<root>';
	return issuePath.map((segment) => String(segment)).join('.');
}

/**
 * @param {string} label
 * @param {z.ZodError} error
 * @returns {Error}
 */
function buildZodValidationError(label, error) {
	const details = error.issues
		.map((issue) => `${formatIssuePath(issue.path)}: ${issue.message}`)
		.join('; ');
	return new Error(`Invalid GitHub YAML schema in ${label}: ${details}`);
}

/**
 * Parse a YAML string into a plain JavaScript object while rejecting syntax errors,
 * duplicate keys, multi-document streams, and non-mapping roots.
 *
 * @param {string} source
 * @param {string} [label]
 * @returns {Record<string, unknown>}
 */
export function parseYamlMapping(source, label = '<yaml>') {
	const doc = parseDocument(source, { uniqueKeys: true });
	if (doc.errors.length > 0) {
		const messages = doc.errors.map((err) => err.message.trim()).join('; ');
		throw new Error(`Invalid YAML in ${label}: ${messages}`);
	}

	/** @type {unknown} */
	let parsed;
	try {
		parsed = doc.toJS({ maxAliasCount: 100 });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Invalid YAML in ${label}: ${message}`, { cause: error });
	}

	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error(`Invalid YAML in ${label}: top-level value must be a mapping object.`);
	}

	return /** @type {Record<string, unknown>} */ (parsed);
}

/**
 * Validate a `.github/dependabot.yml` document offline.
 *
 * @param {string} source
 * @param {string} [label]
 * @returns {z.infer<typeof dependabotConfigSchema>}
 */
export function validateDependabotYaml(source, label = '.github/dependabot.yml') {
	const parsed = parseYamlMapping(source, label);
	const result = dependabotConfigSchema.safeParse(parsed);
	if (!result.success) {
		throw buildZodValidationError(label, result.error);
	}
	return result.data;
}

/**
 * Validate a GitHub Actions workflow YAML document offline.
 *
 * @param {string} source
 * @param {string} [label]
 * @returns {z.infer<typeof workflowConfigSchema>}
 */
export function validateWorkflowYaml(source, label = '.github/workflows/workflow.yml') {
	const parsed = parseYamlMapping(source, label);
	const result = workflowConfigSchema.safeParse(parsed);
	if (!result.success) {
		throw buildZodValidationError(label, result.error);
	}
	return result.data;
}

/**
 * @param {string} rootDir
 * @param {string} targetPath
 * @returns {string}
 */
function toRelativePosixPath(rootDir, targetPath) {
	return relative(rootDir, targetPath).split(sep).join('/');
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
	if (!existsSync(dependabotPath)) {
		throw new Error('Missing required Dependabot configuration at .github/dependabot.yml.');
	}

	const dependabotRelPath = toRelativePosixPath(resolvedRoot, dependabotPath);
	validateDependabotYaml(readFileSync(dependabotPath, 'utf8'), dependabotRelPath);

	const workflowsDir = join(resolvedRoot, '.github', 'workflows');
	if (!existsSync(workflowsDir)) {
		throw new Error('Missing required GitHub Actions directory at .github/workflows.');
	}

	const workflowEntries = readdirSync(workflowsDir, { withFileTypes: true })
		.filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
		.map((entry) => entry.name)
		.sort();

	if (workflowEntries.length === 0) {
		throw new Error('No GitHub Actions workflow YAML files found in .github/workflows.');
	}

	/** @type {string[]} */
	const validatedWorkflows = [];
	for (const fileName of workflowEntries) {
		const workflowPath = join(workflowsDir, fileName);
		const workflowRelPath = toRelativePosixPath(resolvedRoot, workflowPath);
		validateWorkflowYaml(readFileSync(workflowPath, 'utf8'), workflowRelPath);
		validatedWorkflows.push(workflowRelPath);
	}

	return {
		dependabotFile: dependabotRelPath,
		workflowFiles: validatedWorkflows
	};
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
			if (!value) {
				throw new Error("Missing directory path after '--root'.");
			}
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
		const message = error instanceof Error ? error.message : String(error);
		console.error(message);
		process.exitCode = 1;
	}
}

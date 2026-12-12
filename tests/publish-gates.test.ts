import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
	discoverTimezoneTestFiles,
	EXCLUDED_TEST_FILES,
	NON_UTC_TIMEZONES
} from '../scripts/run-timezone-tests.mjs';
import {
	validateComposePins,
	validateDockerfilePins,
	verifyContainerPins
} from '../scripts/verify-container-pins.mjs';
import {
	validateCronExpression,
	validateDependabotYaml,
	validateWorkflowYaml,
	verifyGithubConfigs
} from '../scripts/verify-github-configs.mjs';

const scriptPath = resolve('scripts/verify-publish-gates.mjs');
const githubConfigsScriptPath = resolve('scripts/verify-github-configs.mjs');
const containerPinsScriptPath = resolve('scripts/verify-container-pins.mjs');
const dependabotPath = resolve('.github/dependabot.yml');
const workflowsDirectory = resolve('.github/workflows');
const ciWorkflowPath = resolve('.github/workflows/ci.yml');
const securityWorkflowPath = resolve('.github/workflows/security.yml');
const containerWorkflowPath = resolve('.github/workflows/container.yml');
const dockerfilePath = resolve('Dockerfile');
const composeOverridePath = resolve('deploy/skynet/compose.override.yml');
const packageJsonPath = resolve('package.json');
const agentsDocPath = resolve('AGENTS.md');
const githubAutomationDocPath = resolve('docs/github-automation.md');
const defaultSha = '0123456789abcdef0123456789abcdef01234567';
const defaultRepository = 'sgerner/flavorithm';
const testGithubToken = 'ghs_test_publish_gate_secret_token';
const testRegistryToken = 'v1.ghcr_test_pull_bearer_token';

type WorkflowRunFixture = {
	id?: number;
	name?: string;
	path: string;
	head_sha?: string;
	head_branch?: string;
	event?: string;
	status: string;
	conclusion: string | null;
	run_number: number;
	run_attempt?: number;
	head_repository?: {
		full_name?: string;
		fork?: boolean;
	};
};

type MockStepResponse = {
	status?: number;
	headers?: Record<string, string>;
	body?: unknown;
	delayMs?: number;
	destroySocket?: boolean;
};

type MockServerConfig = {
	pages?: WorkflowRunFixture[][];
	githubStatus?: number;
	githubCompareStatus?: number;
	githubComparePayload?: Record<string, unknown>;
	ghcrTokenStatus?: number;
	ghcrManifestStatus?: number;
	compareSequence?: MockStepResponse[];
	runsSequence?: MockStepResponse[];
	ghcrTokenSequence?: MockStepResponse[];
	ghcrManifestSequence?: MockStepResponse[];
	expectedRepository?: string;
	expectedActor?: string;
};

function buildEvent(overrides: Record<string, unknown> = {}) {
	return {
		action: 'completed',
		repository: { full_name: defaultRepository },
		workflow_run: {
			id: 1001,
			name: 'CI',
			path: '.github/workflows/ci.yml',
			head_branch: 'main',
			head_sha: defaultSha,
			event: 'push',
			status: 'completed',
			conclusion: 'success',
			run_number: 12,
			head_repository: {
				full_name: defaultRepository,
				fork: false
			},
			...overrides
		}
	};
}

function makeRun(
	workflow: 'CI' | 'Security',
	overrides: Partial<WorkflowRunFixture> = {}
): WorkflowRunFixture {
	return {
		id: workflow === 'CI' ? 100 : 200,
		name: workflow,
		path: workflow === 'CI' ? '.github/workflows/ci.yml' : '.github/workflows/security.yml',
		head_sha: defaultSha,
		head_branch: 'main',
		event: 'push',
		status: 'completed',
		conclusion: 'success',
		run_number: 1,
		run_attempt: 1,
		head_repository: {
			full_name: defaultRepository,
			fork: false
		},
		...overrides
	};
}

async function withMockApis<T>(
	config: MockServerConfig,
	fn: (context: {
		baseUrl: string;
		requests: Array<{
			method: string;
			url: string;
			authorization: string | null;
			accept: string | null;
		}>;
	}) => Promise<T>
): Promise<T> {
	const requests: Array<{
		method: string;
		url: string;
		authorization: string | null;
		accept: string | null;
	}> = [];
	const pages = config.pages ?? [[]];
	const expectedRepo = (config.expectedRepository ?? defaultRepository).toLowerCase();
	const expectedActor = config.expectedActor ?? 'sgerner';

	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		const requestUrl = new URL(req.url ?? '/', `http://${req.headers.host}`);
		requests.push({
			method: req.method ?? 'GET',
			url: requestUrl.pathname + requestUrl.search,
			authorization: req.headers.authorization ?? null,
			accept: req.headers.accept ?? null
		});

		const applyStep = (sequence: MockStepResponse[] | undefined): boolean => {
			const step = sequence?.shift();
			if (!step) return false;
			const respond = () => {
				if (step.destroySocket) {
					req.socket.destroy();
					return;
				}
				const status = step.status ?? 200;
				res.writeHead(status, {
					'Content-Type': 'application/json',
					...step.headers
				});
				res.end(step.body !== undefined ? JSON.stringify(step.body) : '');
			};
			if (step.delayMs && step.delayMs > 0) {
				setTimeout(respond, step.delayMs);
			} else {
				respond();
			}
			return true;
		};

		if (requestUrl.pathname.includes('/compare/')) {
			assert.equal(req.headers.authorization, `Bearer ${testGithubToken}`);
			if (applyStep(config.compareSequence)) return;
			const status = config.githubCompareStatus ?? 200;
			res.writeHead(status, { 'Content-Type': 'application/json' });
			res.end(
				JSON.stringify(
					status === 200
						? (config.githubComparePayload ?? { status: 'behind' })
						: { message: 'Not Found' }
				)
			);
			return;
		}

		if (requestUrl.pathname.endsWith('/actions/runs')) {
			assert.equal(req.headers.authorization, `Bearer ${testGithubToken}`);
			if (applyStep(config.runsSequence)) return;
			if (config.githubStatus && config.githubStatus !== 200) {
				res.writeHead(config.githubStatus, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ message: 'GitHub API error' }));
				return;
			}
			const pageNumber = Number(requestUrl.searchParams.get('page') ?? '1');
			const pageRuns = pages[pageNumber - 1] ?? [];
			const totalCount = pages.reduce((sum, page) => sum + page.length, 0);
			const headers: Record<string, string> = { 'Content-Type': 'application/json' };
			if (pageNumber < pages.length) {
				const nextUrl = new URL(requestUrl.href);
				nextUrl.searchParams.set('page', String(pageNumber + 1));
				headers.Link = `<${requestUrl.origin}${requestUrl.pathname}?page=1>; rel="first", <${nextUrl.href}>; rel="next"`;
			}
			res.writeHead(200, headers);
			res.end(JSON.stringify({ total_count: totalCount, workflow_runs: pageRuns }));
			return;
		}

		if (requestUrl.pathname === '/token') {
			if (applyStep(config.ghcrTokenSequence)) return;
			if (config.ghcrTokenStatus && config.ghcrTokenStatus !== 200) {
				res.writeHead(config.ghcrTokenStatus, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ errors: [{ code: 'UNAUTHORIZED' }] }));
				return;
			}
			const expectedBasic =
				'Basic ' + Buffer.from(`${expectedActor}:${testGithubToken}`, 'utf8').toString('base64');
			assert.equal(req.headers.authorization, expectedBasic);
			assert.equal(requestUrl.searchParams.get('service'), 'ghcr.io');
			assert.equal(requestUrl.searchParams.get('scope'), `repository:${expectedRepo}:pull`);
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ token: testRegistryToken }));
			return;
		}

		if (requestUrl.pathname.startsWith('/v2/')) {
			assert.equal(req.headers.authorization, `Bearer ${testRegistryToken}`);
			if (applyStep(config.ghcrManifestSequence)) return;
			const status = config.ghcrManifestStatus ?? 404;
			res.writeHead(status, { 'Content-Type': 'application/json' });
			res.end(
				status === 200
					? JSON.stringify({ schemaVersion: 2 })
					: JSON.stringify({ errors: [{ code: 'MANIFEST_UNKNOWN' }] })
			);
			return;
		}

		res.writeHead(404, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify({ message: 'Unhandled mock route' }));
	});

	await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
	server.unref();
	const { port } = server.address() as AddressInfo;
	const baseUrl = `http://127.0.0.1:${port}`;
	try {
		return await fn({ baseUrl, requests });
	} finally {
		await new Promise<void>((resolveClose, rejectClose) =>
			server.close((error) => (error ? rejectClose(error) : resolveClose()))
		);
	}
}

async function runGate(options: {
	event?: unknown;
	env?: Record<string, string | undefined>;
	entryPath?: string;
}): Promise<{ status: number | null; stdout: string; stderr: string; outputFile: string }> {
	const directory = mkdtempSync(join(tmpdir(), 'flavorithm-publish-gate-'));
	const eventPath = join(directory, 'event.json');
	const outputPath = join(directory, 'github-output.txt');
	try {
		if (options.event !== undefined) {
			writeFileSync(eventPath, JSON.stringify(options.event), 'utf8');
		}
		const childEnv: NodeJS.ProcessEnv = {
			...process.env,
			GITHUB_TOKEN: testGithubToken,
			GITHUB_REPOSITORY: defaultRepository,
			GITHUB_ACTOR: 'sgerner',
			GITHUB_EVENT_NAME: 'workflow_run',
			GITHUB_EVENT_PATH: eventPath,
			GITHUB_OUTPUT: outputPath,
			PUBLISH_GATE_RETRY_BASE_DELAY_MS: '10',
			...options.env
		};
		for (const [key, value] of Object.entries(childEnv)) {
			if (value === undefined) delete childEnv[key];
		}

		const { status, stdout, stderr } = await new Promise<{
			status: number | null;
			stdout: string;
			stderr: string;
		}>((resolveRun, rejectRun) => {
			const child = spawn(
				process.execPath,
				['--experimental-strip-types', options.entryPath ?? scriptPath],
				{
					env: childEnv,
					stdio: ['ignore', 'pipe', 'pipe']
				}
			);
			let out = '';
			let err = '';
			child.stdout.setEncoding('utf8');
			child.stderr.setEncoding('utf8');
			child.stdout.on('data', (chunk) => (out += chunk));
			child.stderr.on('data', (chunk) => (err += chunk));
			child.on('error', rejectRun);
			child.on('close', (code) => resolveRun({ status: code, stdout: out, stderr: err }));
		});

		const outputFile = existsSync(outputPath) ? readFileSync(outputPath, 'utf8') : '';
		return { status, stdout, stderr, outputFile };
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

test('publish gate skips main() on module import and executes main() when invoked via a symlink', async () => {
	const scriptUrl = pathToFileURL(scriptPath).href;
	const importProbe = spawnSync(
		process.execPath,
		[
			'--input-type=module',
			'-e',
			`const mod = await import(${JSON.stringify(scriptUrl)});
			if (typeof mod.verifyPublishGates !== 'function') {
				throw new Error('Expected verifyPublishGates export');
			}`
		],
		{
			encoding: 'utf8',
			env: { ...process.env, GITHUB_TOKEN: '' }
		}
	);
	assert.equal(importProbe.status, 0, importProbe.stderr);
	assert.equal(importProbe.stdout, '');
	assert.equal(importProbe.stderr, '');

	const symlinkDir = mkdtempSync(join(tmpdir(), 'flavorithm-publish-gate-symlink-'));
	const symlinkEntry = join(symlinkDir, 'verify-publish-gates-link.mjs');
	symlinkSync(scriptPath, symlinkEntry);
	try {
		await withMockApis(
			{
				pages: [[makeRun('CI'), makeRun('Security')]],
				ghcrManifestStatus: 404
			},
			async ({ baseUrl, requests }) => {
				const result = await runGate({
					entryPath: symlinkEntry,
					event: buildEvent(),
					env: {
						GITHUB_API_URL: baseUrl,
						GHCR_URL: baseUrl
					}
				});

				assert.equal(result.status, 0, result.stderr);
				assert.equal(result.outputFile, `ready=true\ncommit_sha=${defaultSha}\n`);
				assert.match(result.stdout, /ready=true/);
				assert.equal(requests.length, 3);
			}
		);
	} finally {
		rmSync(symlinkDir, { recursive: true, force: true });
	}
});

test('publish gate sets ready=true when CI and Security succeeded and GHCR lacks the commit tag', async () => {
	const mixedCaseRepo = 'Sgerner/Flavorithm';
	await withMockApis(
		{
			expectedRepository: mixedCaseRepo,
			expectedActor: 'sgerner',
			pages: [
				[
					makeRun('CI', { head_repository: { full_name: mixedCaseRepo, fork: false } }),
					makeRun('Security', { head_repository: { full_name: mixedCaseRepo, fork: false } })
				]
			],
			ghcrManifestStatus: 404
		},
		async ({ baseUrl, requests }) => {
			const result = await runGate({
				event: {
					action: 'completed',
					repository: { full_name: mixedCaseRepo },
					workflow_run: {
						id: 1001,
						name: 'Security',
						path: '.github/workflows/security.yml',
						head_branch: 'main',
						head_sha: defaultSha,
						event: 'push',
						status: 'completed',
						conclusion: 'success',
						run_number: 4,
						head_repository: { full_name: mixedCaseRepo, fork: false }
					}
				},
				env: {
					GITHUB_REPOSITORY: mixedCaseRepo,
					GITHUB_API_URL: baseUrl,
					GHCR_URL: baseUrl
				}
			});

			assert.equal(result.status, 0, result.stderr);
			assert.equal(result.outputFile, `ready=true\ncommit_sha=${defaultSha}\n`);
			assert.match(result.stdout, /ready=true/);
			assert.equal(requests.length, 3);
			assert.equal(
				requests[0]?.url,
				`/repos/Sgerner/Flavorithm/actions/runs?head_sha=${defaultSha}&event=push&branch=main&per_page=100&page=1`
			);
			assert.equal(requests[2]?.url, `/v2/sgerner/flavorithm/manifests/sha-${defaultSha}`);
			assert.match(requests[2]?.accept ?? '', /application\/vnd\.oci\.image\.manifest\.v1\+json/);
		}
	);
});

test('publish gate outputs ready=false and exits 0 when sibling workflow is pending or missing', async () => {
	await withMockApis(
		{
			pages: [[makeRun('CI'), makeRun('Security', { status: 'in_progress', conclusion: null })]]
		},
		async ({ baseUrl, requests }) => {
			const pending = await runGate({
				event: buildEvent(),
				env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
			});
			assert.equal(pending.status, 0, pending.stderr);
			assert.equal(pending.outputFile, 'ready=false\n');
			assert.match(pending.stdout, /Security push run #1 is in_progress/);
			assert.equal(requests.length, 1, 'GHCR must not be queried while sibling run is pending');
		}
	);

	await withMockApis({ pages: [[makeRun('CI')]] }, async ({ baseUrl, requests }) => {
		const missing = await runGate({
			event: buildEvent(),
			env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
		});
		assert.equal(missing.status, 0, missing.stderr);
		assert.equal(missing.outputFile, 'ready=false\n');
		assert.equal(requests.length, 1);
	});
});

test('publish gate outputs ready=false and exits 0 when either workflow failed', async () => {
	await withMockApis(
		{
			pages: [[makeRun('CI'), makeRun('Security', { conclusion: 'failure' })]]
		},
		async ({ baseUrl, requests }) => {
			const siblingFailed = await runGate({
				event: buildEvent(),
				env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
			});
			assert.equal(siblingFailed.status, 0, siblingFailed.stderr);
			assert.equal(siblingFailed.outputFile, 'ready=false\n');
			assert.match(siblingFailed.stdout, /Security push run #1 concluded with failure/);
			assert.equal(requests.length, 1);
		}
	);

	await withMockApis({ pages: [] }, async ({ baseUrl, requests }) => {
		const triggeringFailed = await runGate({
			event: buildEvent({ conclusion: 'failure' }),
			env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
		});
		assert.equal(triggeringFailed.status, 0, triggeringFailed.stderr);
		assert.equal(triggeringFailed.outputFile, 'ready=false\n');
		assert.equal(requests.length, 0);
	});
});

test('publish gate selects highest run_number and strips @ref suffixes across paginated runs', async () => {
	await withMockApis(
		{
			pages: [
				[
					makeRun('CI', {
						path: '.github/workflows/ci.yml@refs/heads/main',
						run_number: 10,
						conclusion: 'failure'
					}),
					makeRun('Security', {
						path: '.github/workflows/security.yml@refs/heads/main',
						run_number: 7,
						conclusion: 'failure'
					})
				],
				[
					makeRun('CI', {
						path: '.github/workflows/ci.yml@0123456789abcdef0123456789abcdef01234567',
						run_number: 11,
						conclusion: 'success'
					}),
					makeRun('Security', {
						path: '.github/workflows/security.yml@main',
						run_number: 8,
						conclusion: 'success'
					})
				]
			],
			ghcrManifestStatus: 404
		},
		async ({ baseUrl, requests }) => {
			const recovered = await runGate({
				event: buildEvent({ run_number: 11 }),
				env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
			});
			assert.equal(recovered.status, 0, recovered.stderr);
			assert.equal(recovered.outputFile, `ready=true\ncommit_sha=${defaultSha}\n`);
			assert.equal(requests.length, 4, 'two paginated GitHub pages plus GHCR token and manifest');
		}
	);

	await withMockApis(
		{
			pages: [
				[
					makeRun('CI', {
						path: '.github/workflows/ci.yml@refs/heads/main',
						run_number: 11,
						conclusion: 'success'
					}),
					makeRun('Security', {
						path: '.github/workflows/security.yml@refs/heads/main',
						run_number: 8,
						conclusion: 'success'
					})
				],
				[
					makeRun('Security', {
						path: '.github/workflows/security.yml@refs/heads/main',
						run_number: 9,
						conclusion: 'failure'
					})
				]
			]
		},
		async ({ baseUrl }) => {
			const regressed = await runGate({
				event: buildEvent({ run_number: 11 }),
				env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
			});
			assert.equal(regressed.status, 0, regressed.stderr);
			assert.equal(regressed.outputFile, 'ready=false\n');
			assert.match(regressed.stdout, /Security push run #9 concluded with failure/);
		}
	);
});

test('publish gate skips tags already present in ghcr.io', async () => {
	await withMockApis(
		{
			pages: [[makeRun('CI', { run_number: 5 }), makeRun('Security', { run_number: 5 })]],
			ghcrManifestStatus: 200
		},
		async ({ baseUrl, requests }) => {
			const duplicate = await runGate({
				event: buildEvent({ run_number: 5 }),
				env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
			});
			assert.equal(duplicate.status, 0, duplicate.stderr);
			assert.equal(duplicate.outputFile, 'ready=false\n');
			assert.match(
				duplicate.stdout,
				new RegExp(`tag sha-${defaultSha} already exists in ghcr\\.io`)
			);
			assert.equal(requests.length, 3);
		}
	);
});

test('publish gate rejects fork, non-push, and non-main workflow_run events without API calls', async () => {
	await withMockApis({ pages: [] }, async ({ baseUrl, requests }) => {
		const cases = [
			buildEvent({
				event: 'pull_request',
				head_repository: { full_name: 'attacker/flavorithm', fork: true }
			}),
			buildEvent({
				head_repository: { full_name: defaultRepository, fork: true }
			}),
			buildEvent({
				head_repository: { full_name: 'other-owner/flavorithm', fork: false }
			}),
			buildEvent({ event: 'schedule' }),
			buildEvent({ event: 'workflow_dispatch' }),
			buildEvent({ head_branch: 'feature/branch' })
		];

		for (const event of cases) {
			const result = await runGate({
				event,
				env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
			});
			assert.equal(result.status, 0, result.stderr);
			assert.equal(result.outputFile, 'ready=false\n');
		}
		assert.equal(requests.length, 0);
	});
});

test('publish gate exits non-zero on GitHub or GHCR API errors without exposing tokens', async () => {
	await withMockApis({ githubStatus: 502 }, async ({ baseUrl, requests }) => {
		const githubError = await runGate({
			event: buildEvent(),
			env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
		});
		assert.notEqual(githubError.status, 0);
		assert.equal(githubError.outputFile, '');
		assert.equal(requests.length, 4, 'initial attempt plus 3 bounded retries');
		assert.match(githubError.stderr, /GitHub workflow runs request failed \(502\)/);
		assert.doesNotMatch(githubError.stderr, new RegExp(testGithubToken));
	});

	await withMockApis(
		{
			pages: [[makeRun('CI'), makeRun('Security')]],
			ghcrTokenStatus: 401
		},
		async ({ baseUrl, requests }) => {
			const tokenError = await runGate({
				event: buildEvent(),
				env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
			});
			assert.notEqual(tokenError.status, 0);
			assert.equal(tokenError.outputFile, '');
			assert.equal(requests.length, 2, '401 must fail immediately without retrying GHCR token');
			assert.match(tokenError.stderr, /GHCR token login failed \(401\)/);
			assert.doesNotMatch(tokenError.stderr, new RegExp(testGithubToken));
		}
	);

	await withMockApis(
		{
			pages: [[makeRun('CI'), makeRun('Security')]],
			ghcrManifestStatus: 500
		},
		async ({ baseUrl, requests }) => {
			const manifestError = await runGate({
				event: buildEvent(),
				env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
			});
			assert.notEqual(manifestError.status, 0);
			assert.equal(manifestError.outputFile, '');
			assert.equal(requests.length, 6, '1 runs + 1 token + 4 manifest attempts');
			assert.match(manifestError.stderr, /GHCR manifest inspection failed \(500\)/);
			assert.doesNotMatch(manifestError.stderr, new RegExp(testRegistryToken));
		}
	);

	const missingToken = await runGate({
		event: buildEvent(),
		env: { GITHUB_TOKEN: '' }
	});
	assert.notEqual(missingToken.status, 0);
	assert.match(missingToken.stderr, /GITHUB_TOKEN is required/);
});

test('publish gate retries transient 429, Retry-After 403, 5xx, network, and timeout failures while failing fast on client errors', async () => {
	const retryAfterHttpDate = new Date(Date.now() + 30_000).toUTCString();
	await withMockApis(
		{
			pages: [[makeRun('CI'), makeRun('Security')]],
			runsSequence: [
				{ status: 403, headers: { 'Retry-After': '300' }, body: { message: 'secondary limit' } },
				{ status: 502, body: { message: 'bad gateway' } }
			],
			ghcrTokenSequence: [
				{ status: 429, headers: { 'Retry-After': retryAfterHttpDate }, body: { message: 'rate' } }
			],
			ghcrManifestSequence: [{ destroySocket: true }, { delayMs: 120, status: 200 }],
			ghcrManifestStatus: 404
		},
		async ({ baseUrl, requests }) => {
			const startedAt = Date.now();
			const recovered = await runGate({
				event: buildEvent(),
				env: {
					GITHUB_API_URL: baseUrl,
					GHCR_URL: baseUrl,
					PUBLISH_GATE_MAX_RETRY_DELAY_MS: '20',
					PUBLISH_GATE_REQUEST_TIMEOUT_MS: '40'
				}
			});
			const elapsedMs = Date.now() - startedAt;

			assert.equal(recovered.status, 0, recovered.stderr);
			assert.equal(recovered.outputFile, `ready=true\ncommit_sha=${defaultSha}\n`);
			assert.equal(
				requests.length,
				8,
				'3 runs attempts + 2 token attempts + 3 manifest attempts (reset, timeout, 404)'
			);
			assert.ok(elapsedMs < 5_000, `expected capped Retry-After delay, took ${elapsedMs}ms`);
		}
	);

	await withMockApis(
		{
			runsSequence: [{ status: 403, body: { message: 'resource not accessible' } }]
		},
		async ({ baseUrl, requests }) => {
			const forbiddenWithoutRetryAfter = await runGate({
				event: buildEvent(),
				env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
			});
			assert.notEqual(forbiddenWithoutRetryAfter.status, 0);
			assert.equal(requests.length, 1, '403 without Retry-After must not retry');
			assert.match(
				forbiddenWithoutRetryAfter.stderr,
				/GitHub workflow runs request failed \(403\)/
			);
		}
	);

	await withMockApis(
		{
			runsSequence: [{ status: 400, headers: { 'Retry-After': '1' }, body: { message: 'bad' } }]
		},
		async ({ baseUrl, requests }) => {
			const badRequest = await runGate({
				event: buildEvent(),
				env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
			});
			assert.notEqual(badRequest.status, 0);
			assert.equal(requests.length, 1, '400 must not retry');
			assert.match(badRequest.stderr, /GitHub workflow runs request failed \(400\)/);
		}
	);
});

test('publish gate validates workflow_dispatch ref, commit_sha format, main ancestry, push runs, and GHCR tag', async () => {
	const upperSha = defaultSha.toUpperCase();

	for (const compareStatus of ['identical', 'behind'] as const) {
		await withMockApis(
			{
				githubComparePayload: { status: compareStatus },
				compareSequence: compareStatus === 'behind' ? [{ status: 503 }] : [],
				pages: [[makeRun('CI'), makeRun('Security')]],
				ghcrManifestStatus: 404
			},
			async ({ baseUrl, requests }) => {
				const dispatched = await runGate({
					event: {
						repository: { full_name: defaultRepository },
						inputs: { commit_sha: upperSha }
					},
					env: {
						GITHUB_EVENT_NAME: 'workflow_dispatch',
						GITHUB_REF: 'refs/heads/main',
						GITHUB_API_URL: baseUrl,
						GHCR_URL: baseUrl
					}
				});

				assert.equal(dispatched.status, 0, dispatched.stderr);
				assert.equal(dispatched.outputFile, `ready=true\ncommit_sha=${defaultSha}\n`);
				assert.equal(requests[0]?.url, `/repos/${defaultRepository}/compare/main...${defaultSha}`);
				assert.equal(requests.length, compareStatus === 'behind' ? 5 : 4);
			}
		);
	}

	await withMockApis({ pages: [] }, async ({ baseUrl, requests }) => {
		const nonMainRef = await runGate({
			event: {
				repository: { full_name: defaultRepository },
				inputs: { commit_sha: defaultSha }
			},
			env: {
				GITHUB_EVENT_NAME: 'workflow_dispatch',
				GITHUB_REF: 'refs/heads/feature/test',
				GITHUB_API_URL: baseUrl,
				GHCR_URL: baseUrl
			}
		});
		assert.equal(nonMainRef.status, 0, nonMainRef.stderr);
		assert.equal(nonMainRef.outputFile, 'ready=false\n');
		assert.equal(requests.length, 0);

		const invalidSha = await runGate({
			event: {
				repository: { full_name: defaultRepository },
				inputs: { commit_sha: 'not-a-40-char-sha' }
			},
			env: {
				GITHUB_EVENT_NAME: 'workflow_dispatch',
				GITHUB_REF: 'refs/heads/main',
				GITHUB_API_URL: baseUrl,
				GHCR_URL: baseUrl
			}
		});
		assert.notEqual(invalidSha.status, 0);
		assert.equal(invalidSha.outputFile, '');
		assert.match(invalidSha.stderr, /inputs\.commit_sha must be a 40-character hexadecimal/);
		assert.equal(requests.length, 0);
	});

	for (const offMainCase of [
		{ githubCompareStatus: 404 },
		{ githubComparePayload: { status: 'ahead' } },
		{ githubComparePayload: { status: 'diverged' } }
	]) {
		await withMockApis(
			{
				...offMainCase,
				pages: [[makeRun('CI'), makeRun('Security')]],
				ghcrManifestStatus: 404
			},
			async ({ baseUrl, requests }) => {
				const rejected = await runGate({
					event: {
						repository: { full_name: defaultRepository },
						inputs: { commit_sha: defaultSha }
					},
					env: {
						GITHUB_EVENT_NAME: 'workflow_dispatch',
						GITHUB_REF: 'refs/heads/main',
						GITHUB_API_URL: baseUrl,
						GHCR_URL: baseUrl
					}
				});
				assert.equal(rejected.status, 0, rejected.stderr);
				assert.equal(rejected.outputFile, 'ready=false\n');
				assert.equal(
					requests.length,
					1,
					'off-main or missing commit must stop after compare without querying runs or GHCR'
				);
			}
		);
	}

	await withMockApis(
		{
			githubComparePayload: { status: 'behind' },
			pages: [[makeRun('CI'), makeRun('Security', { conclusion: 'failure' })]]
		},
		async ({ baseUrl, requests }) => {
			const failedPushRun = await runGate({
				event: {
					repository: { full_name: defaultRepository },
					inputs: { commit_sha: defaultSha }
				},
				env: {
					GITHUB_EVENT_NAME: 'workflow_dispatch',
					GITHUB_REF: 'refs/heads/main',
					GITHUB_API_URL: baseUrl,
					GHCR_URL: baseUrl
				}
			});
			assert.equal(failedPushRun.status, 0, failedPushRun.stderr);
			assert.equal(failedPushRun.outputFile, 'ready=false\n');
			assert.equal(requests.length, 2);
		}
	);

	await withMockApis(
		{
			githubComparePayload: { status: 'behind' },
			pages: [[makeRun('CI'), makeRun('Security')]],
			ghcrManifestStatus: 200
		},
		async ({ baseUrl, requests }) => {
			const existingTag = await runGate({
				event: {
					repository: { full_name: defaultRepository },
					inputs: { commit_sha: defaultSha }
				},
				env: {
					GITHUB_EVENT_NAME: 'workflow_dispatch',
					GITHUB_REF: 'refs/heads/main',
					GITHUB_API_URL: baseUrl,
					GHCR_URL: baseUrl
				}
			});
			assert.equal(existingTag.status, 0, existingTag.stderr);
			assert.equal(existingTag.outputFile, 'ready=false\n');
			assert.equal(requests.length, 4);
		}
	);

	for (const malformedRunOverride of [
		{ head_sha: 'ffffffffffffffffffffffffffffffffffffffff' },
		{ head_sha: undefined },
		{ event: 'pull_request' },
		{ event: undefined },
		{ head_branch: 'feature/other' },
		{ head_branch: undefined },
		{ head_repository: { full_name: defaultRepository, fork: true } },
		{ head_repository: { full_name: 'attacker/flavorithm', fork: false } },
		{ head_repository: undefined }
	] as Array<Partial<WorkflowRunFixture>>) {
		await withMockApis(
			{
				pages: [[makeRun('CI', malformedRunOverride), makeRun('Security')]]
			},
			async ({ baseUrl, requests }) => {
				const rejected = await runGate({
					event: buildEvent(),
					env: { GITHUB_API_URL: baseUrl, GHCR_URL: baseUrl }
				});
				assert.equal(rejected.status, 0, rejected.stderr);
				assert.equal(rejected.outputFile, 'ready=false\n');
				assert.equal(
					requests.length,
					1,
					'missing or mismatched exact-SHA push-gate provenance must reject before GHCR'
				);
			}
		);
	}
});

test('CI workflow runs unprefixed host smoke checks after npm run build and preserves hardened container smoke checks', () => {
	const workflow = readFileSync(ciWorkflowPath, 'utf8');
	const parsed = validateWorkflowYaml(workflow, '.github/workflows/ci.yml');

	const topLevelEnv =
		parsed.env && typeof parsed.env === 'object' ? (parsed.env as Record<string, unknown>) : {};
	assert.equal(
		topLevelEnv.FLAVORITHM_SMOKE_URL,
		undefined,
		'CI workflow must not set FLAVORITHM_SMOKE_URL at top level'
	);

	const jobs =
		parsed.jobs && typeof parsed.jobs === 'object' ? (parsed.jobs as Record<string, unknown>) : {};
	const verifyJob =
		jobs.verify && typeof jobs.verify === 'object' ? (jobs.verify as Record<string, unknown>) : {};
	const jobEnv =
		verifyJob.env && typeof verifyJob.env === 'object'
			? (verifyJob.env as Record<string, unknown>)
			: {};
	assert.equal(
		jobEnv.FLAVORITHM_SMOKE_URL,
		undefined,
		'CI verify job must not set FLAVORITHM_SMOKE_URL at job level'
	);

	const steps = Array.isArray(verifyJob.steps)
		? (verifyJob.steps as Array<Record<string, unknown>>)
		: [];
	const findStepIndex = (predicate: (step: Record<string, unknown>) => boolean): number =>
		steps.findIndex(predicate);

	const buildIndex = findStepIndex((step) => step.run === 'npm run build');
	const hostSmokeIndex = findStepIndex((step) => step.run === 'npm run test:smoke');
	const hostSsoIndex = findStepIndex((step) => step.run === 'npm run test:sso');
	const dockerBuildIndex = findStepIndex(
		(step) => step.run === 'docker build --tag flavorithm:ci .'
	);
	const readinessIndex = findStepIndex(
		(step) => typeof step.run === 'string' && /\bnpm run readiness\b/.test(step.run)
	);
	const containerSmokeIndex = findStepIndex(
		(step) =>
			typeof step.run === 'string' &&
			/FLAVORITHM_SMOKE_URL=http:\/\/127\.0\.0\.1:5187\s+npm run test:smoke/.test(step.run)
	);
	const containerSsoIndex = findStepIndex(
		(step) =>
			typeof step.run === 'string' &&
			/FLAVORITHM_SMOKE_URL=http:\/\/127\.0\.0\.1:5188[\s\S]*?npm run test:sso/.test(step.run)
	);
	const containerOidcIndex = findStepIndex(
		(step) =>
			typeof step.run === 'string' &&
			/FLAVORITHM_AUTH_MODE=oidc[\s\S]*?FLAVORITHM_SMOKE_URL=http:\/\/127\.0\.0\.1:5189[\s\S]*?npm run test:sso/.test(
				step.run
			)
	);
	const browserTestIndex = findStepIndex(
		(step) => typeof step.run === 'string' && /\bnpm run test:browser\b/.test(step.run)
	);
	const voiceBrowserTestIndex = findStepIndex(
		(step) => typeof step.run === 'string' && /\bnpm run test:voice-browser\b/.test(step.run)
	);

	assert.notEqual(buildIndex, -1, 'expected npm run build step in ci.yml');
	assert.equal(
		hostSmokeIndex,
		buildIndex + 1,
		'unprefixed host npm run test:smoke must run immediately after npm run build'
	);
	assert.equal(
		hostSsoIndex,
		hostSmokeIndex + 1,
		'unprefixed host npm run test:sso must run immediately after host npm run test:smoke'
	);
	assert.equal(
		dockerBuildIndex,
		hostSsoIndex + 1,
		'host smoke checks must precede docker build --tag flavorithm:ci .'
	);
	assert.ok(readinessIndex > dockerBuildIndex, 'container readiness must run after docker build');
	assert.ok(
		containerSmokeIndex > readinessIndex,
		'container HTTP smoke must run after container readiness'
	);
	assert.ok(
		containerSsoIndex > containerSmokeIndex,
		'container SSO smoke must run after container HTTP smoke'
	);
	assert.ok(
		containerOidcIndex > containerSsoIndex,
		'container OIDC smoke must run after container proxy SSO smoke'
	);
	assert.notEqual(browserTestIndex, -1, 'expected npm run test:browser step in ci.yml');
	assert.notEqual(voiceBrowserTestIndex, -1, 'expected npm run test:voice-browser step in ci.yml');
	assert.ok(
		browserTestIndex > containerOidcIndex,
		'headless browser verification must run after container smoke checks'
	);
	assert.ok(
		voiceBrowserTestIndex > containerOidcIndex,
		'headless voice browser verification must run after container smoke checks'
	);

	for (const [label, stepIndex] of [
		['host HTTP smoke', hostSmokeIndex],
		['host SSO smoke', hostSsoIndex]
	] as const) {
		const step = steps[stepIndex] ?? {};
		const stepEnv =
			step.env && typeof step.env === 'object' ? (step.env as Record<string, unknown>) : {};
		assert.equal(
			stepEnv.FLAVORITHM_SMOKE_URL,
			undefined,
			`${label} step must not set FLAVORITHM_SMOKE_URL in step env`
		);
		assert.doesNotMatch(
			String(step.run ?? ''),
			/FLAVORITHM_SMOKE_URL/,
			`${label} step must not prefix FLAVORITHM_SMOKE_URL`
		);
	}

	assert.ok(
		(workflow.match(/--read-only/g) ?? []).length >= 4,
		'CI readiness, HTTP smoke, proxy SSO smoke, and OIDC SSO smoke must all run in --read-only containers'
	);
	assert.ok(
		(workflow.match(/--cap-drop ALL/g) ?? []).length >= 4,
		'CI readiness, HTTP smoke, proxy SSO smoke, and OIDC SSO smoke must all drop Linux capabilities'
	);
	assert.ok(
		(workflow.match(/--security-opt no-new-privileges:true/g) ?? []).length >= 4,
		'CI readiness, HTTP smoke, proxy SSO smoke, and OIDC SSO smoke must all enforce no-new-privileges'
	);

	const agentsDoc = readFileSync(agentsDocPath, 'utf8');
	const agentsLines = agentsDoc.split(/\r?\n/);
	const smokeDocLine = agentsLines.find((line) => line.startsWith('6. `npm run test:smoke`')) ?? '';
	const ssoDocLine = agentsLines.find((line) => line.startsWith('7. `npm run test:sso`')) ?? '';
	const dockerDocLine =
		agentsLines.find((line) => line.startsWith('8. `docker build --tag flavorithm:ci .`')) ?? '';
	assert.match(smokeDocLine, /\.github\/workflows\/ci\.yml[\s\S]*before `docker build`/);
	assert.match(ssoDocLine, /\.github\/workflows\/ci\.yml[\s\S]*before `docker build`/);
	assert.match(dockerDocLine, /\.github\/workflows\/ci\.yml[\s\S]*`FLAVORITHM_SMOKE_URL`/);
	assert.match(agentsDoc, /`npm run test:browser`/, 'AGENTS.md must document npm run test:browser');
	assert.match(
		agentsDoc,
		/`npm run test:voice-browser`/,
		'AGENTS.md must document npm run test:voice-browser'
	);

	const automationDoc = readFileSync(githubAutomationDocPath, 'utf8');
	const ciAutomationParagraph = automationDoc.split(/\r?\n\r?\n/)[1] ?? '';
	assert.match(ciAutomationParagraph, /\.github\/workflows\/ci\.yml/);
	assert.match(
		ciAutomationParagraph,
		/`npm run test:smoke`[\s\S]*`npm run test:sso`[\s\S]*`\.\/build\/handler\.js`[\s\S]*before `docker build`/
	);
	assert.match(
		ciAutomationParagraph,
		/hardened[\s\S]*`flavorithm:ci`[\s\S]*`FLAVORITHM_SMOKE_URL`/
	);
});

test('container workflow filters gate and publish, supports workflow_dispatch recovery, and isolates write permissions', () => {
	const workflow = readFileSync(containerWorkflowPath, 'utf8');
	assert.match(workflow, /workflows:\s*\[CI,\s*Security\]/);
	assert.match(
		workflow,
		/workflow_dispatch:\s[\s\S]*?inputs:\s[\s\S]*?commit_sha:\s[\s\S]*?required:\s*true[\s\S]*?type:\s*string/
	);
	const concurrencySection = workflow.match(/\nconcurrency:\n([\s\S]*?)\njobs:\n/)?.[1] ?? '';
	assert.match(concurrencySection, /group:\s*>-\s*\n\s*publish-container-\$\{\{/);
	assert.match(
		concurrencySection,
		/github\.event_name == 'workflow_run'\s*&&[\s\S]*?github\.event\.workflow_run\.conclusion == 'success'\s*&&[\s\S]*?github\.event\.workflow_run\.event == 'push'\s*&&[\s\S]*?github\.event\.workflow_run\.head_branch == 'main'\s*&&[\s\S]*?github\.event\.workflow_run\.head_repository\.fork == false\s*&&[\s\S]*?github\.event\.workflow_run\.head_repository\.full_name == github\.repository\s*&&[\s\S]*?github\.event\.workflow_run\.head_sha/
	);
	assert.match(
		concurrencySection,
		/github\.event_name == 'workflow_dispatch'\s*&&[\s\S]*?github\.ref == 'refs\/heads\/main'\s*&&[\s\S]*?github\.event\.inputs\.commit_sha != null\s*&&[\s\S]*?github\.event\.inputs\.commit_sha != ''\s*&&[\s\S]*?github\.event\.inputs\.commit_sha/
	);
	assert.match(concurrencySection, /\|\|\s*format\('ignored-\{0\}',\s*github\.run_id\)/);
	assert.doesNotMatch(
		workflow,
		/(?<!github\.event\.)inputs\.commit_sha/,
		'must use github.event.inputs.commit_sha instead of inputs.commit_sha on workflow_run workflows'
	);
	assert.match(concurrencySection, /cancel-in-progress:\s*false/);

	const [, gateSection = '', publishSection = ''] = workflow.split(/\n  (?:gate|publish):\n/);
	assert.match(gateSection, /github\.event_name == 'workflow_run'/);
	assert.match(gateSection, /github\.event\.workflow_run\.conclusion == 'success'/);
	assert.match(gateSection, /github\.event\.workflow_run\.event == 'push'/);
	assert.match(gateSection, /github\.event\.workflow_run\.head_branch == 'main'/);
	assert.match(gateSection, /github\.event\.workflow_run\.head_repository\.fork == false/);
	assert.match(
		gateSection,
		/github\.event\.workflow_run\.head_repository\.full_name == github\.repository/
	);
	assert.match(gateSection, /github\.event_name == 'workflow_dispatch'/);
	assert.match(gateSection, /github\.ref == 'refs\/heads\/main'/);
	assert.match(gateSection, /github\.event\.inputs\.commit_sha/);
	assert.match(gateSection, /actions:\s*read[\s\S]*?packages:\s*read/);
	assert.match(gateSection, /commit_sha:\s*\$\{\{\s*steps\.verify\.outputs\.commit_sha\s*\}\}/);

	assert.equal((workflow.match(/packages:\s*write/g) ?? []).length, 1);
	assert.match(publishSection, /needs:\s*gate/);
	assert.match(publishSection, /needs\.gate\.outputs\.ready == 'true'/);
	assert.match(publishSection, /needs\.gate\.outputs\.commit_sha != ''/);
	assert.match(
		publishSection,
		/needs\.gate\.outputs\.commit_sha == github\.event\.workflow_run\.head_sha/
	);
	assert.match(
		publishSection,
		/needs\.gate\.outputs\.commit_sha == github\.event\.inputs\.commit_sha/
	);
	assert.match(publishSection, /github\.event_name == 'workflow_dispatch'/);

	const [, publishStepsSection = ''] = publishSection.split(/\n    steps:\n/);
	assert.match(publishStepsSection, /ref:\s*\$\{\{\s*needs\.gate\.outputs\.commit_sha\s*\}\}/);
	assert.match(
		publishStepsSection,
		/uses:\s*actions\/setup-node@[0-9a-f]{40}\s+#\s*v\d+(?:\.\d+)*[\s\S]*?node-version:\s*24[\s\S]*?cache:\s*npm/
	);
	assert.match(publishStepsSection, /run:\s*npm ci --ignore-scripts/);
	assert.doesNotMatch(
		publishStepsSection,
		/\bnpm run build\b/,
		'publish should rely on FLAVORITHM_SMOKE_URL against the rebuilt container without a redundant host build'
	);
	assert.equal(
		(
			publishStepsSection.match(
				/COMMIT_SHA:\s*\$\{\{\s*needs\.gate\.outputs\.commit_sha\s*\}\}/g
			) ?? []
		).length,
		6
	);
	assert.equal(
		(publishStepsSection.match(/GHCR_TOKEN:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/g) ?? [])
			.length,
		1,
		'GHCR_TOKEN must only be exposed to the final image push step'
	);
	assert.doesNotMatch(publishStepsSection, /github\.event\.workflow_run\.head_sha/);
	assert.doesNotMatch(publishStepsSection, /github\.event\.inputs\.commit_sha/);

	assert.equal(
		(publishStepsSection.match(/--read-only/g) ?? []).length,
		4,
		'readiness, HTTP smoke, proxy SSO smoke, and OIDC SSO smoke must all run in --read-only containers'
	);
	assert.equal(
		(publishStepsSection.match(/--cap-drop ALL/g) ?? []).length,
		4,
		'readiness, HTTP smoke, proxy SSO smoke, and OIDC SSO smoke must all drop Linux capabilities'
	);
	assert.equal(
		(publishStepsSection.match(/--security-opt no-new-privileges:true/g) ?? []).length,
		4,
		'readiness, HTTP smoke, proxy SSO smoke, and OIDC SSO smoke must all enforce no-new-privileges'
	);
	assert.match(
		publishStepsSection,
		/image="ghcr\.io\/\$\{REPOSITORY,,\}:sha-\$COMMIT_SHA"[\s\S]*?"\$image"\s+npm run readiness/
	);
	assert.match(
		publishStepsSection,
		/FLAVORITHM_SMOKE_URL=http:\/\/127\.0\.0\.1:5187\s+npm run test:smoke/
	);
	assert.match(
		publishStepsSection,
		/FLAVORITHM_SMOKE_URL=http:\/\/127\.0\.0\.1:5188[\s\S]*?npm run test:sso/
	);
	assert.match(
		publishStepsSection,
		/FLAVORITHM_AUTH_MODE=oidc[\s\S]*?FLAVORITHM_SMOKE_URL=http:\/\/127\.0\.0\.1:5189[\s\S]*?npm run test:sso/
	);
	assert.match(publishStepsSection, /--password-stdin/);
	assert.match(
		publishStepsSection,
		/docker logout ghcr\.io[\s\S]*?trap\s+\w+\s+EXIT|trap\s+['"][^'"]*docker logout ghcr\.io[^'"]*['"]\s+EXIT/
	);
	assert.match(publishStepsSection, /GHCR_MAX_RETRIES:-3/);
	assert.match(publishStepsSection, /401\|403[\s\S]*?denied/);

	const buildIndex = publishStepsSection.indexOf('docker build ');
	const readinessIndex = publishStepsSection.indexOf('npm run readiness');
	const smokeIndex = publishStepsSection.indexOf('npm run test:smoke');
	const ssoIndex = publishStepsSection.indexOf('FLAVORITHM_SMOKE_URL=http://127.0.0.1:5188');
	const oidcIndex = publishStepsSection.indexOf('FLAVORITHM_SMOKE_URL=http://127.0.0.1:5189');
	const loginIndex = publishStepsSection.indexOf('docker login ghcr.io');
	const pushIndex = publishStepsSection.indexOf('docker push ');
	assert.ok(buildIndex !== -1 && readinessIndex > buildIndex, 'readiness must run after build');
	assert.ok(smokeIndex > readinessIndex, 'HTTP smoke test must run after readiness');
	assert.ok(ssoIndex > smokeIndex, 'SSO proxy smoke test must run after HTTP smoke test');
	assert.ok(oidcIndex > ssoIndex, 'SSO OIDC smoke test must run after SSO proxy smoke test');
	assert.ok(loginIndex > oidcIndex, 'GHCR login must run only after all container checks pass');
	assert.ok(pushIndex > loginIndex, 'GHCR push must run after GHCR login');

	const extractIfExpression = (section: string): string => {
		const lines = section.split('\n');
		const startIndex = lines.findIndex((line) => /^ {4}if:\s*>-\s*$/.test(line));
		assert.notEqual(startIndex, -1, 'expected folded job-level if: block');
		const exprLines: string[] = [];
		for (let i = startIndex + 1; i < lines.length; i += 1) {
			const line = lines[i] ?? '';
			if (!line.startsWith('      ')) break;
			exprLines.push(line.trim());
		}
		return exprLines.join(' ');
	};

	const evalWorkflowIf = (
		expression: string,
		context: { github: Record<string, unknown>; needs?: Record<string, unknown> }
	): boolean => {
		const getPath = (root: unknown, rawPath: string): unknown => {
			let current: unknown = root;
			for (const key of rawPath.split('.')) {
				if (current === null || current === undefined || typeof current !== 'object') {
					return null;
				}
				current = (current as Record<string, unknown>)[key];
			}
			return current ?? null;
		};
		const eq = (left: unknown, right: unknown): boolean => {
			if (typeof left === 'string' && typeof right === 'string') {
				return left.toLowerCase() === right.toLowerCase();
			}
			return left === right;
		};
		const tokenExpr = expression.replace(
			/\b(github|needs)((?:\.[A-Za-z0-9_]+)+)/g,
			(_match, rootName: string, rest: string) =>
				`get(${JSON.stringify(rootName)}, ${JSON.stringify(rest.slice(1))})`
		);
		const jsExpr = tokenExpr.replace(
			/(get\("[^"]+",\s*"[^"]+"\)|'[^']*'|true|false|null)\s*(==|!=)\s*(get\("[^"]+",\s*"[^"]+"\)|'[^']*'|true|false|null)/g,
			(_match, lhs: string, op: string, rhs: string) =>
				op === '==' ? `eq(${lhs}, ${rhs})` : `!eq(${lhs}, ${rhs})`
		);
		const fn = new Function('get', 'eq', `return Boolean(${jsExpr});`) as (
			get: (rootName: string, path: string) => unknown,
			eqFn: (left: unknown, right: unknown) => boolean
		) => boolean;
		const roots: Record<string, unknown> = {
			github: context.github,
			needs: context.needs ?? {}
		};
		return fn((rootName, path) => getPath(roots[rootName], path), eq);
	};

	const gateIf = extractIfExpression(gateSection);
	const publishIf = extractIfExpression(publishSection);

	const qualifyingWorkflowRun = {
		event_name: 'workflow_run',
		repository: defaultRepository,
		ref: 'refs/heads/main',
		event: {
			workflow_run: {
				head_sha: defaultSha,
				conclusion: 'success',
				event: 'push',
				head_branch: 'main',
				head_repository: {
					fork: false,
					full_name: defaultRepository
				}
			}
		}
	};

	assert.equal(evalWorkflowIf(gateIf, { github: qualifyingWorkflowRun }), true);
	assert.equal(
		evalWorkflowIf(publishIf, {
			github: qualifyingWorkflowRun,
			needs: { gate: { outputs: { ready: 'true', commit_sha: defaultSha } } }
		}),
		true
	);
	assert.equal(
		evalWorkflowIf(publishIf, {
			github: qualifyingWorkflowRun,
			needs: {
				gate: {
					outputs: {
						ready: 'true',
						commit_sha: 'ffffffffffffffffffffffffffffffffffffffff'
					}
				}
			}
		}),
		false
	);
	assert.equal(
		evalWorkflowIf(publishIf, {
			github: qualifyingWorkflowRun,
			needs: { gate: { outputs: { ready: 'false', commit_sha: '' } } }
		}),
		false
	);

	for (const nonQualifyingOverride of [
		{ conclusion: 'failure' },
		{ event: 'pull_request' },
		{ event: 'schedule' },
		{ event: 'workflow_dispatch' },
		{ head_branch: 'feature/branch' },
		{ head_repository: { fork: true, full_name: defaultRepository } },
		{ head_repository: { fork: false, full_name: 'attacker/flavorithm' } }
	]) {
		const github = {
			...qualifyingWorkflowRun,
			event: {
				workflow_run: {
					...qualifyingWorkflowRun.event.workflow_run,
					...nonQualifyingOverride
				}
			}
		};
		assert.equal(evalWorkflowIf(gateIf, { github }), false);
		assert.equal(
			evalWorkflowIf(publishIf, {
				github,
				needs: { gate: { outputs: { ready: 'true', commit_sha: defaultSha } } }
			}),
			false
		);
	}

	const qualifyingDispatch = {
		event_name: 'workflow_dispatch',
		repository: defaultRepository,
		ref: 'refs/heads/main',
		event: {
			inputs: { commit_sha: defaultSha.toUpperCase() }
		}
	};
	assert.equal(evalWorkflowIf(gateIf, { github: qualifyingDispatch }), true);
	assert.equal(
		evalWorkflowIf(publishIf, {
			github: qualifyingDispatch,
			needs: { gate: { outputs: { ready: 'true', commit_sha: defaultSha } } }
		}),
		true
	);
	assert.equal(
		evalWorkflowIf(publishIf, {
			github: qualifyingDispatch,
			needs: {
				gate: {
					outputs: {
						ready: 'true',
						commit_sha: 'ffffffffffffffffffffffffffffffffffffffff'
					}
				}
			}
		}),
		false
	);
	assert.equal(
		evalWorkflowIf(publishIf, {
			github: qualifyingDispatch,
			needs: { gate: { outputs: { ready: 'true', commit_sha: '' } } }
		}),
		false
	);

	for (const rejectedDispatch of [
		{ ...qualifyingDispatch, ref: 'refs/heads/feature/branch' },
		{ ...qualifyingDispatch, event: { inputs: { commit_sha: '' } } },
		{ ...qualifyingDispatch, event: {} }
	]) {
		assert.equal(evalWorkflowIf(gateIf, { github: rejectedDispatch }), false);
		assert.equal(
			evalWorkflowIf(publishIf, {
				github: rejectedDispatch,
				needs: { gate: { outputs: { ready: 'true', commit_sha: defaultSha } } }
			}),
			false
		);
	}
});

function extractPublishStepScript(workflow: string): string {
	const [, publishSection = ''] = workflow.split(/\n  publish:\n/);
	const match = publishSection.match(
		/- name: Publish commit image\n(?: {8}[A-Za-z_][A-Za-z0-9_-]*:.*\n(?: {10}.*\n)*)* {8}run: \|\n((?: {10}.*\n|\n)+)/
	);
	assert.ok(match?.[1], 'expected Publish commit image run: | block in container.yml');
	return match[1]
		.split('\n')
		.map((line) => (line.startsWith('          ') ? line.slice(10) : line))
		.join('\n');
}

type MockDockerStep = {
	exitCode: number;
	stdout?: string;
	stderr?: string;
};

async function runPublishCommitScript(options: {
	loginSteps?: MockDockerStep[];
	pushSteps?: MockDockerStep[];
	logoutExitCode?: number;
	env?: Record<string, string | undefined>;
}): Promise<{
	status: number | null;
	stdout: string;
	stderr: string;
	invocations: Array<{ args: string[]; stdin: string }>;
	sleeps: string[];
}> {
	const workflow = readFileSync(containerWorkflowPath, 'utf8');
	const script = extractPublishStepScript(workflow);
	const directory = mkdtempSync(join(tmpdir(), 'flavorithm-publish-step-'));
	const binDir = join(directory, 'bin');
	const statePath = join(directory, 'docker-state.json');
	const invocationsPath = join(directory, 'invocations.jsonl');
	const sleepsPath = join(directory, 'sleeps.log');
	const scriptFile = join(directory, 'publish-step.sh');

	try {
		mkdirSync(binDir, { recursive: true });
		writeFileSync(
			statePath,
			JSON.stringify({
				loginIndex: 0,
				pushIndex: 0,
				loginSteps: options.loginSteps ?? [{ exitCode: 0, stdout: 'Login Succeeded' }],
				pushSteps: options.pushSteps ?? [{ exitCode: 0, stdout: 'sha256:deadbeef size: 1234' }],
				logoutExitCode: options.logoutExitCode ?? 0
			}),
			'utf8'
		);
		writeFileSync(scriptFile, `set -eo pipefail\n${script}\n`, 'utf8');

		const mockDockerPath = join(binDir, 'docker');
		writeFileSync(
			mockDockerPath,
			`#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const stdin = args.includes('--password-stdin') ? readFileSync(0, 'utf8') : '';
appendFileSync(${JSON.stringify(invocationsPath)}, JSON.stringify({ args, stdin }) + '\\n', 'utf8');
const state = JSON.parse(readFileSync(${JSON.stringify(statePath)}, 'utf8'));
const subcommand = args[0];
if (subcommand === 'logout') {
	process.exit(state.logoutExitCode ?? 0);
}
const key = subcommand === 'login' ? 'login' : 'push';
const indexKey = key + 'Index';
const stepsKey = key + 'Steps';
const steps = state[stepsKey] || [];
const idx = state[indexKey] || 0;
const step = steps[Math.min(idx, steps.length - 1)] || { exitCode: 0 };
state[indexKey] = idx + 1;
writeFileSync(${JSON.stringify(statePath)}, JSON.stringify(state), 'utf8');
if (step.stdout) process.stdout.write(step.stdout + '\\n');
if (step.stderr) process.stderr.write(step.stderr + '\\n');
process.exit(step.exitCode ?? 0);
`,
			'utf8'
		);
		chmodSync(mockDockerPath, 0o755);

		const mockSleepPath = join(binDir, 'sleep');
		writeFileSync(
			mockSleepPath,
			`#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
appendFileSync(${JSON.stringify(sleepsPath)}, process.argv.slice(2).join(' ') + '\\n', 'utf8');
`,
			'utf8'
		);
		chmodSync(mockSleepPath, 0o755);

		const childEnv: NodeJS.ProcessEnv = {
			...process.env,
			PATH: `${binDir}:${process.env.PATH ?? ''}`,
			GHCR_TOKEN: testGithubToken,
			GHCR_USER: 'sgerner',
			COMMIT_SHA: defaultSha,
			REPOSITORY: 'Sgerner/Flavorithm',
			...options.env
		};
		for (const [key, value] of Object.entries(childEnv)) {
			if (value === undefined) delete childEnv[key];
		}

		const { status, stdout, stderr } = await new Promise<{
			status: number | null;
			stdout: string;
			stderr: string;
		}>((resolveRun, rejectRun) => {
			const child = spawn('bash', ['--noprofile', '--norc', scriptFile], {
				env: childEnv,
				stdio: ['ignore', 'pipe', 'pipe']
			});
			let out = '';
			let err = '';
			child.stdout.setEncoding('utf8');
			child.stderr.setEncoding('utf8');
			child.stdout.on('data', (chunk) => (out += chunk));
			child.stderr.on('data', (chunk) => (err += chunk));
			child.on('error', rejectRun);
			child.on('close', (code) => resolveRun({ status: code, stdout: out, stderr: err }));
		});

		const invocations = existsSync(invocationsPath)
			? readFileSync(invocationsPath, 'utf8')
					.trim()
					.split('\n')
					.filter(Boolean)
					.map((line) => JSON.parse(line) as { args: string[]; stdin: string })
			: [];
		const sleeps = existsSync(sleepsPath)
			? readFileSync(sleepsPath, 'utf8').trim().split('\n').filter(Boolean)
			: [];

		return { status, stdout, stderr, invocations, sleeps };
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

test('publish commit script retries transient GHCR login and push errors, aborts on permanent auth errors, and logs out on EXIT', async () => {
	const recovered = await runPublishCommitScript({
		loginSteps: [
			{ exitCode: 1, stderr: 'Error response from daemon: 503 Service Unavailable' },
			{ exitCode: 1, stderr: 'error parsing HTTP 429 response body: rate limit exceeded' },
			{ exitCode: 0, stdout: 'Login Succeeded' }
		],
		pushSteps: [
			{
				exitCode: 1,
				stdout: 'a401f8b9c403: Pushing [===>] 401.2kB/1.403MB',
				stderr: 'received unexpected HTTP status: 502 Bad Gateway'
			},
			{ exitCode: 1, stderr: 'net/http: TLS handshake timeout' },
			{ exitCode: 1, stderr: 'connection reset by peer' },
			{ exitCode: 0, stdout: `sha-${defaultSha}: digest: sha256:abcd size: 999` }
		]
	});
	assert.equal(recovered.status, 0, recovered.stderr);
	assert.deepEqual(recovered.sleeps, ['1', '2', '1', '2', '4']);
	const loginCalls = recovered.invocations.filter((call) => call.args[0] === 'login');
	const pushCalls = recovered.invocations.filter((call) => call.args[0] === 'push');
	const logoutCalls = recovered.invocations.filter((call) => call.args[0] === 'logout');
	assert.equal(loginCalls.length, 3, '2 transient login failures + 1 success');
	for (const call of loginCalls) {
		assert.deepEqual(call.args, ['login', 'ghcr.io', '--username', 'sgerner', '--password-stdin']);
		assert.equal(call.stdin, testGithubToken, 'stdin token must be supplied on every retry');
	}
	assert.equal(pushCalls.length, 4, '3 transient push failures + 1 success');
	assert.deepEqual(pushCalls[0]?.args, ['push', `ghcr.io/sgerner/flavorithm:sha-${defaultSha}`]);
	assert.equal(logoutCalls.length, 1);
	assert.deepEqual(logoutCalls[0]?.args, ['logout', 'ghcr.io']);

	const exhausted = await runPublishCommitScript({
		loginSteps: [{ exitCode: 0 }],
		pushSteps: [
			{ exitCode: 1, stderr: `503 Service Unavailable (${testGithubToken})` },
			{ exitCode: 1, stderr: '503 Service Unavailable' },
			{ exitCode: 1, stderr: '503 Service Unavailable' },
			{ exitCode: 1, stderr: '503 Service Unavailable' }
		],
		logoutExitCode: 1
	});
	assert.notEqual(exhausted.status, 0);
	assert.deepEqual(exhausted.sleeps, ['1', '2', '4']);
	assert.equal(
		exhausted.invocations.filter((call) => call.args[0] === 'push').length,
		4,
		'initial attempt plus 3 retries'
	);
	assert.equal(
		exhausted.invocations.filter((call) => call.args[0] === 'logout').length,
		1,
		'EXIT trap must still run docker logout ghcr.io'
	);
	assert.doesNotMatch(exhausted.stderr, new RegExp(testGithubToken));
	assert.doesNotMatch(exhausted.stdout, new RegExp(testGithubToken));

	for (const permanentLoginError of [
		'Error response from daemon: login attempt failed with status: 401 Unauthorized',
		'Error response from daemon: login attempt failed with status: 403 Forbidden',
		'denied: permission_denied: read_package'
	]) {
		const failedLogin = await runPublishCommitScript({
			loginSteps: [{ exitCode: 1, stderr: permanentLoginError }]
		});
		assert.notEqual(failedLogin.status, 0);
		assert.deepEqual(failedLogin.sleeps, []);
		assert.equal(
			failedLogin.invocations.filter((call) => call.args[0] === 'login').length,
			1,
			`permanent login error must not retry: ${permanentLoginError}`
		);
		assert.equal(failedLogin.invocations.filter((call) => call.args[0] === 'push').length, 0);
		assert.equal(failedLogin.invocations.filter((call) => call.args[0] === 'logout').length, 1);
	}

	for (const permanentPushError of [
		'denied: installation not allowed to Write organization package',
		'unexpected status from PUT request: 403 Forbidden',
		'error: HTTP 401'
	]) {
		const failedPush = await runPublishCommitScript({
			loginSteps: [{ exitCode: 0 }],
			pushSteps: [{ exitCode: 1, stderr: permanentPushError }]
		});
		assert.notEqual(failedPush.status, 0);
		assert.deepEqual(failedPush.sleeps, []);
		assert.equal(
			failedPush.invocations.filter((call) => call.args[0] === 'push').length,
			1,
			`permanent push error must not retry: ${permanentPushError}`
		);
		assert.equal(failedPush.invocations.filter((call) => call.args[0] === 'logout').length, 1);
	}
});

function isAllowedWorkflowUsesSpec(rawSpec: string): boolean {
	const trimmed = rawSpec.trim();
	const withoutComment = trimmed.replace(/\s+#.*$/, '').trim();
	const unquotedTarget = withoutComment.replace(/^(['"])(.*)\1$/, '$2');
	if (unquotedTarget.startsWith('./') && !unquotedTarget.includes('@')) {
		return true;
	}
	return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}\s+#\s*v\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?$/.test(
		trimmed
	);
}

test('all GitHub Actions workflows pin external uses steps to 40-character commit SHAs with version comments', () => {
	assert.equal(
		isAllowedWorkflowUsesSpec('actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1'),
		true
	);
	assert.equal(isAllowedWorkflowUsesSpec('./.github/actions/local-helper'), true);
	assert.equal(isAllowedWorkflowUsesSpec('actions/checkout@v7'), false);
	assert.equal(isAllowedWorkflowUsesSpec('actions/checkout@v7.0.1'), false);
	assert.equal(
		isAllowedWorkflowUsesSpec('actions/checkout@3D3C42E5AAC5BA805825DA76410C181273BA90B1 # v7.0.1'),
		false
	);
	assert.equal(
		isAllowedWorkflowUsesSpec('actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'),
		false
	);

	const workflowFiles = readdirSync(workflowsDirectory)
		.filter((file) => /\.ya?ml$/.test(file))
		.sort();
	assert.ok(workflowFiles.length >= 3, 'expected workflow YAML files in .github/workflows');

	let externalStepCount = 0;
	for (const file of workflowFiles) {
		const content = readFileSync(join(workflowsDirectory, file), 'utf8');
		const codeqlShas = new Set<string>();
		for (const [index, line] of content.split(/\r?\n/).entries()) {
			const match = line.match(/^\s*(?:-\s*)?uses:\s*(.+)$/);
			if (!match) continue;
			const spec = match[1]!;
			assert.ok(
				isAllowedWorkflowUsesSpec(spec),
				`${file}:${index + 1} must pin external action to 40-char lowercase commit SHA with "# v..." comment (got: ${spec.trim()})`
			);
			if (!spec.trim().startsWith('./')) {
				externalStepCount += 1;
			}
			const codeqlMatch = spec
				.trim()
				.match(/^github\/codeql-action\/[A-Za-z0-9_.-]+@([0-9a-f]{40})\b/);
			if (codeqlMatch) {
				codeqlShas.add(codeqlMatch[1]!);
			}
		}
		assert.ok(
			codeqlShas.size <= 1,
			`${file} must pin all github/codeql-action steps to the same commit SHA`
		);
	}
	assert.ok(
		externalStepCount >= 10,
		`expected at least 10 pinned external uses steps, got ${externalStepCount}`
	);
});

function extractNpmCiCommands(source: string): string[] {
	const withoutComments = source
		.split(/\r?\n/)
		.filter((line) => !/^\s*#/.test(line))
		.join('\n')
		.replace(/\\\n\s*/g, ' ');
	return withoutComments
		.split(/\n|&&|\|\||;|\|/)
		.map((segment) => segment.trim())
		.filter((segment) => /\bnpm\s+ci\b/.test(segment));
}

test('CI, Security, Publish container, and Dockerfile enforce --ignore-scripts on every npm ci command', () => {
	const targets = [
		{ label: '.github/workflows/ci.yml', path: ciWorkflowPath, minCommands: 1 },
		{ label: '.github/workflows/security.yml', path: securityWorkflowPath, minCommands: 2 },
		{ label: '.github/workflows/container.yml', path: containerWorkflowPath, minCommands: 1 },
		{ label: 'Dockerfile', path: dockerfilePath, minCommands: 2 }
	];

	for (const target of targets) {
		const content = readFileSync(target.path, 'utf8');
		const commands = extractNpmCiCommands(content);
		assert.ok(
			commands.length >= target.minCommands,
			`Expected at least ${target.minCommands} npm ci command(s) in ${target.label}, found ${commands.length}`
		);
		for (const command of commands) {
			assert.match(
				command,
				/(?:^|\s)--ignore-scripts(?:\s|$)/,
				`Expected --ignore-scripts in ${target.label}: ${command}`
			);
		}
	}
});

test('security workflow projects Svelte components to TypeScript before CodeQL init and analyze', () => {
	const securityWorkflow = readFileSync(securityWorkflowPath, 'utf8');
	const auditIdx = securityWorkflow.indexOf('\n  audit:');
	const codeqlJob = auditIdx === -1 ? securityWorkflow : securityWorkflow.slice(0, auditIdx);

	const setupNodeIdx = codeqlJob.indexOf('uses: actions/setup-node@');
	const nodeVersionMatch = codeqlJob.match(/node-version:\s*24\b/);
	const npmCiIdx = codeqlJob.indexOf('run: npm ci --ignore-scripts');
	const svelteKitSyncIdx = codeqlJob.indexOf('run: npx svelte-kit sync');
	const projectIdx = codeqlJob.indexOf('run: node scripts/project-svelte-for-codeql.mjs');
	const initIdx = codeqlJob.indexOf('uses: github/codeql-action/init@');
	const analyzeIdx = codeqlJob.indexOf('uses: github/codeql-action/analyze@');

	assert.notEqual(setupNodeIdx, -1, 'Expected codeql job to set up Node.js');
	assert.ok(nodeVersionMatch, 'Expected codeql job to use node-version: 24');
	assert.ok(npmCiIdx > setupNodeIdx, 'Expected npm ci --ignore-scripts after setup-node');
	assert.ok(
		svelteKitSyncIdx > npmCiIdx,
		'Expected npx svelte-kit sync after npm ci --ignore-scripts'
	);
	assert.ok(
		projectIdx > svelteKitSyncIdx,
		'Expected scripts/project-svelte-for-codeql.mjs to run after npx svelte-kit sync'
	);
	assert.ok(
		initIdx > projectIdx,
		'Expected scripts/project-svelte-for-codeql.mjs to run before github/codeql-action/init'
	);
	assert.ok(
		analyzeIdx > initIdx,
		'Expected github/codeql-action/analyze to run after github/codeql-action/init'
	);
});

test('security workflow and AGENTS.md audit the full lockfile at high severity without omitting dev dependencies', () => {
	const securityWorkflow = readFileSync(securityWorkflowPath, 'utf8');
	const agentsDoc = readFileSync(agentsDocPath, 'utf8');

	assert.match(
		securityWorkflow,
		/audit:\s[\s\S]*?run:\s*npm ci --ignore-scripts[\s\S]*?run:\s*npm audit --audit-level=high(?:\s|$)/
	);
	assert.doesNotMatch(
		securityWorkflow,
		/npm audit[^\n]*(?:--omit(?:=|\s+)dev|--production|--only(?:=|\s+)prod)/
	);

	assert.equal((agentsDoc.match(/`npm audit --audit-level=high`/g) ?? []).length, 2);
	assert.doesNotMatch(
		agentsDoc,
		/npm audit[^\n]*(?:--omit(?:=|\s+)dev|--production|--only(?:=|\s+)prod)/
	);
});

test('CI workflow builds flavorithm-updater:ci, smoke-tests update.sh in a hardened socketless container, and stays aligned with AGENTS.md and docs/github-automation.md', () => {
	const ciDoc = validateWorkflowYaml(
		readFileSync(ciWorkflowPath, 'utf8'),
		'.github/workflows/ci.yml'
	);
	const jobs = ciDoc.jobs as Record<string, { steps?: Array<{ name?: string; run?: string }> }>;
	const steps = jobs.verify?.steps ?? [];

	const updaterBuildIdx = steps.findIndex((step) =>
		(step.run ?? '').includes(
			'docker build --file deploy/skynet/Dockerfile.updater --tag flavorithm-updater:ci deploy/skynet'
		)
	);
	assert.notEqual(
		updaterBuildIdx,
		-1,
		'Expected CI workflow to build flavorithm-updater:ci from deploy/skynet/Dockerfile.updater with deploy/skynet context'
	);

	const updaterSmokeIdx = steps.findIndex((step) =>
		(step.run ?? '').includes('/bin/sh /app/deploy/skynet/update.sh')
	);
	assert.notEqual(
		updaterSmokeIdx,
		-1,
		'Expected CI workflow to smoke-test /app/deploy/skynet/update.sh in flavorithm-updater:ci'
	);
	assert.ok(
		updaterSmokeIdx > updaterBuildIdx,
		'Updater smoke test must run after building flavorithm-updater:ci'
	);

	const smokeRun = steps[updaterSmokeIdx]?.run ?? '';
	assert.doesNotMatch(
		smokeRun,
		/\/var\/run\/docker\.sock/,
		'Updater CI smoke test must not mount /var/run/docker.sock'
	);

	const composeOverride = readFileSync(composeOverridePath, 'utf8');
	assert.ok(composeOverride.includes('read_only: true'));
	assert.ok(composeOverride.includes('/tmp:rw,noexec,nosuid,size=32m,mode=1777'));
	assert.equal(composeOverride.includes('/root/.docker'), false);
	assert.ok(composeOverride.includes('CHOWN'));
	assert.ok(composeOverride.includes('DAC_READ_SEARCH'));
	assert.ok(composeOverride.includes('SETGID'));
	assert.ok(composeOverride.includes('SETPCAP'));
	assert.ok(composeOverride.includes('SETUID'));
	assert.equal(composeOverride.includes('DAC_OVERRIDE'), false);
	assert.equal(composeOverride.includes('FOWNER'), false);
	assert.ok(composeOverride.includes('no-new-privileges:true'));

	for (const forbiddenFragment of ['/root/.docker', 'DAC_OVERRIDE', 'FOWNER']) {
		assert.equal(
			smokeRun.includes(forbiddenFragment),
			false,
			`Expected CI updater smoke step to omit '${forbiddenFragment}'`
		);
	}

	for (const requiredFragment of [
		'--init',
		'--network host',
		'--read-only',
		'--tmpfs /tmp:rw,noexec,nosuid,size=32m,mode=1777',
		'--cap-drop ALL',
		'--cap-add CHOWN',
		'--cap-add DAC_READ_SEARCH',
		'--cap-add SETGID',
		'--cap-add SETPCAP',
		'--cap-add SETUID',
		'--security-opt no-new-privileges:true',
		'flavorithm-updater:ci',
		'/bin/sh /app/deploy/skynet/update.sh',
		'updater-entrypoint.sh',
		'docker --version',
		'docker compose version',
		'git --version',
		'curl --version',
		'jq --version',
		'setpriv --version',
		'exec /usr/local/bin/docker "$@"',
		'GIT_CONFIG_KEY_0=url./origin.git.insteadOf',
		'Flavorithm updated successfully',
		'$work_dir/state/deployed-state',
		'find "$work_dir/app" "$work_dir/state" -user 0 -print',
		'trap cleanup EXIT'
	]) {
		assert.ok(
			smokeRun.includes(requiredFragment),
			`Expected CI updater smoke step to include '${requiredFragment}'`
		);
	}

	const agentsDoc = readFileSync(agentsDocPath, 'utf8');
	const agentsLines = agentsDoc.split(/\r?\n/);
	const containerStepLine = agentsLines.find((line) => line.startsWith('8. ')) ?? '';
	const dockerAvailabilityLine =
		agentsLines.find((line) => line.startsWith('- Docker availability:')) ?? '';
	assert.ok(
		containerStepLine.includes(
			'`docker build --file deploy/skynet/Dockerfile.updater --tag flavorithm-updater:ci deploy/skynet`'
		),
		'Expected AGENTS.md step 8 to document flavorithm-updater:ci build command'
	);
	assert.ok(
		containerStepLine.includes('`deploy/skynet/update.sh`') &&
			containerStepLine.includes('`flavorithm-updater:ci`'),
		'Expected AGENTS.md step 8 to document hardened flavorithm-updater:ci smoke check'
	);
	assert.ok(
		dockerAvailabilityLine.includes(
			'`docker build --file deploy/skynet/Dockerfile.updater --tag flavorithm-updater:ci deploy/skynet`'
		),
		'Expected AGENTS.md Docker availability note to mention flavorithm-updater:ci'
	);

	const automationDoc = readFileSync(githubAutomationDocPath, 'utf8');
	assert.ok(
		automationDoc.includes('`flavorithm-updater:ci`') &&
			automationDoc.includes('`deploy/skynet/update.sh`'),
		'Expected docs/github-automation.md to document flavorithm-updater:ci build and update.sh smoke check'
	);
});

test('verify-github-configs validates live Dependabot and workflow YAML offline and is wired into check and AGENTS.md', () => {
	const result = verifyGithubConfigs();
	assert.equal(result.dependabotFile, '.github/dependabot.yml');
	assert.deepEqual(result.workflowFiles, [
		'.github/workflows/ci.yml',
		'.github/workflows/container.yml',
		'.github/workflows/security.yml'
	]);

	const cliRun = spawnSync(process.execPath, [githubConfigsScriptPath], {
		encoding: 'utf8'
	});
	assert.equal(cliRun.status, 0, cliRun.stderr);
	assert.equal(cliRun.stderr, '');

	const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
		scripts?: Record<string, string>;
		dependencies?: Record<string, string>;
		devDependencies?: Record<string, string>;
	};
	assert.match(pkg.scripts?.check ?? '', /\bnode scripts\/verify-shell-scripts\.mjs\b/);
	assert.match(pkg.scripts?.check ?? '', /\bnode scripts\/verify-github-configs\.mjs\b/);
	assert.equal(pkg.scripts?.test, 'node scripts/run-tests.mjs');
	assert.match(pkg.devDependencies?.yaml ?? '', /^\^2\.9\./);
	assert.equal(pkg.dependencies?.yaml, undefined);

	const agentsDoc = readFileSync(agentsDocPath, 'utf8');
	const checkStepLine =
		agentsDoc.split(/\r?\n/).find((line) => line.startsWith('2. `npm run check`')) ?? '';
	assert.match(checkStepLine, /\.husky\/pre-commit/);
	assert.match(checkStepLine, /scripts\/verify-shell-scripts\.mjs/);
	assert.match(checkStepLine, /\.github\/dependabot\.yml/);
	assert.match(checkStepLine, /\.github\/workflows\/\*\.yml/);

	const automationDoc = readFileSync(githubAutomationDocPath, 'utf8');
	assert.match(automationDoc, /\.husky\/pre-commit/);
	assert.match(automationDoc, /deploy\/skynet\/\*\.sh/);
});

test('CI workflow runs baseline tests in UTC and date-sensitive suites across Pacific/Honolulu, Asia/Tokyo, and Pacific/Kiritimati', () => {
	const ciDoc = validateWorkflowYaml(
		readFileSync(ciWorkflowPath, 'utf8'),
		'.github/workflows/ci.yml'
	);
	const jobs = ciDoc.jobs as Record<
		string,
		{ steps?: Array<{ name?: string; env?: Record<string, string>; run?: string }> }
	>;
	assert.deepEqual(Object.keys(jobs), ['verify'], 'Expected CI workflow to keep one verify job');

	const steps = jobs.verify?.steps ?? [];
	const baselineTestStep = steps.find(
		(step) =>
			(step.run ?? '').trim() === 'npm test' || /\bTZ=UTC\s+npm\s+test\b/.test(step.run ?? '')
	);
	assert.ok(baselineTestStep, 'Expected baseline npm test step in CI verify job');
	const pinsUtc =
		baselineTestStep.env?.TZ === 'UTC' ||
		/\bTZ=UTC\s+npm\s+test\b/.test(baselineTestStep.run ?? '');
	assert.equal(pinsUtc, true, 'Expected baseline npm test step in CI to pin TZ=UTC');

	const nonUtcStep = steps.find((step) => /\bnpm\s+run\s+test:tz\b/.test(step.run ?? ''));
	assert.ok(nonUtcStep, 'Expected CI verify job to run npm run test:tz for non-UTC timezones');

	const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
		scripts?: Record<string, string>;
	};
	assert.equal(
		packageJson.scripts?.['test:tz'],
		'node scripts/run-timezone-tests.mjs',
		'Expected package.json to wire test:tz to scripts/run-timezone-tests.mjs'
	);

	assert.deepEqual(
		[...NON_UTC_TIMEZONES],
		['Pacific/Honolulu', 'Asia/Tokyo', 'Pacific/Kiritimati'],
		'Expected scripts/run-timezone-tests.mjs to test Pacific/Honolulu, Asia/Tokyo, and Pacific/Kiritimati'
	);

	const discoveredSuites = discoverTimezoneTestFiles();
	assert.ok(
		discoveredSuites.length > 0,
		'Expected dynamic timezone runner to discover date-sensitive test suites under tests/'
	);
	for (const excluded of EXCLUDED_TEST_FILES) {
		assert.equal(
			discoveredSuites.includes(excluded),
			false,
			`Expected dynamic timezone runner to exclude meta-test '${excluded}'`
		);
	}

	const requiredDateSensitiveSuites = [
		'tests/aria-controls.test.ts',
		'tests/aria-labels.test.ts',
		'tests/butler-actions.test.ts',
		'tests/butler.test.ts',
		'tests/cli-reset-and-exits.test.ts',
		'tests/client-workflows.test.ts',
		'tests/domain.test.ts',
		'tests/form-validation.test.ts',
		'tests/kitchen-export.test.ts',
		'tests/kitchen-workflows.test.ts',
		'tests/pantry-inline-edit.test.ts',
		'tests/planner.test.ts',
		'tests/recipe-collection.test.ts',
		'tests/recipe-detail.test.ts',
		'tests/recipe-import.test.ts'
	];
	for (const suite of requiredDateSensitiveSuites) {
		assert.ok(
			discoveredSuites.includes(suite),
			`Expected dynamic timezone runner to discover date-sensitive suite '${suite}'`
		);
	}

	const agentsDoc = readFileSync(agentsDocPath, 'utf8');
	const automationDoc = readFileSync(githubAutomationDocPath, 'utf8');
	for (const requiredToken of [
		'npm run test:tz',
		'TZ=UTC',
		'TZ=Pacific/Honolulu',
		'TZ=Asia/Tokyo',
		'TZ=Pacific/Kiritimati'
	]) {
		assert.ok(agentsDoc.includes(requiredToken), `Expected AGENTS.md to document ${requiredToken}`);
		assert.ok(
			automationDoc.includes(requiredToken),
			`Expected docs/github-automation.md to document ${requiredToken}`
		);
	}
});

test('schedule validator enforces field-specific POSIX cron ranges, step bounds, and calendar dates', () => {
	for (const validCron of [
		'23 14 * * 1',
		'0 9 * * 1',
		'*/15 0-23/2 1,15 1-12/3 1-5',
		'5/15 * 29 2 *',
		'0 0 31 1,3,5 *'
	]) {
		assert.doesNotThrow(
			() => validateCronExpression(validCron),
			`Expected cron expression '${validCron}' to be accepted`
		);
	}

	const invalidCronCases: Array<{
		label: string;
		cron: string;
		expectedError: RegExp;
	}> = [
		{ label: 'too few fields', cron: '0 9 * *', expectedError: /expected 5 fields/ },
		{ label: 'too many fields', cron: '0 9 * * 1 2026', expectedError: /expected 5 fields/ },
		{ label: 'non-cron text', cron: 'every monday', expectedError: /expected 5 fields/ },
		{ label: 'minute > 59', cron: '60 14 * * 1', expectedError: /minute.*0-59/ },
		{ label: 'minute range > 59', cron: '0-60 14 * * 1', expectedError: /minute.*0-59/ },
		{ label: 'hour > 23', cron: '23 24 * * 1', expectedError: /hour.*0-23/ },
		{ label: 'hour range > 23', cron: '0 12-25 * * *', expectedError: /hour.*0-23/ },
		{ label: 'day-of-month < 1', cron: '0 0 0 * *', expectedError: /day-of-month.*1-31/ },
		{ label: 'day-of-month > 31', cron: '0 0 32 * *', expectedError: /day-of-month.*1-31/ },
		{ label: 'month < 1', cron: '0 0 1 0 *', expectedError: /month.*1-12/ },
		{ label: 'month > 12', cron: '0 0 1 13 *', expectedError: /month.*1-12/ },
		{ label: 'day-of-week > 6', cron: '0 0 * * 7', expectedError: /day-of-week.*0-6/ },
		{ label: 'day-of-week range > 6', cron: '0 0 * * 1-7', expectedError: /day-of-week.*0-6/ },
		{ label: 'inverted range', cron: '30-10 * * * *', expectedError: /minute.*start <= end/ },
		{ label: 'zero step', cron: '*/0 * * * *', expectedError: /minute cron step/ },
		{ label: 'range zero step', cron: '0-30/0 * * * *', expectedError: /minute cron step/ },
		{ label: 'minute step > 59', cron: '*/60 * * * *', expectedError: /minute cron step.*1-59/ },
		{ label: 'hour step > 23', cron: '0 */24 * * *', expectedError: /hour cron step.*1-23/ },
		{
			label: 'day-of-month step > 30',
			cron: '0 0 */31 * *',
			expectedError: /day-of-month cron step.*1-30/
		},
		{
			label: 'day-of-month step 32',
			cron: '0 0 */32 * *',
			expectedError: /day-of-month cron step.*1-30/
		},
		{ label: 'month step > 11', cron: '0 0 1 */12 *', expectedError: /month cron step.*1-11/ },
		{ label: 'month step 13', cron: '0 0 1 */13 *', expectedError: /month cron step.*1-11/ },
		{
			label: 'day-of-week step > 6',
			cron: '0 0 * * */7',
			expectedError: /day-of-week cron step.*1-6/
		},
		{
			label: 'subrange step larger than subrange span',
			cron: '10-20/15 * * * *',
			expectedError: /minute cron step.*1-10/
		},
		{
			label: 'offset step starting at field max',
			cron: '59/5 * * * *',
			expectedError: /minute cron step/
		},
		{ label: 'double slash step', cron: '*/5/2 * * * *', expectedError: /malformed.*cron step/ },
		{ label: 'missing step value', cron: '*/ * * * *', expectedError: /minute cron step/ },
		{ label: 'empty comma list item', cron: '1,,5 * * * *', expectedError: /empty list item/ },
		{ label: 'impossible February 30', cron: '0 0 30 2 *', expectedError: /never occurs in month/ },
		{ label: 'impossible April 31', cron: '0 0 31 4 *', expectedError: /never occurs in month/ }
	];

	const liveSecurity = readFileSync(securityWorkflowPath, 'utf8');
	const liveDependabot = readFileSync(dependabotPath, 'utf8');

	for (const testCase of invalidCronCases) {
		assert.throws(
			() => validateCronExpression(testCase.cron),
			testCase.expectedError,
			`Expected cron validator to reject ${testCase.label} ('${testCase.cron}')`
		);
		assert.throws(
			() =>
				validateWorkflowYaml(
					liveSecurity.replace("cron: '23 14 * * 1'", `cron: '${testCase.cron}'`),
					'.github/workflows/security.yml'
				),
			testCase.expectedError,
			`Expected workflow schedule validator to reject ${testCase.label}`
		);
		assert.throws(
			() =>
				validateDependabotYaml(
					liveDependabot.replace(
						'    schedule:\n      interval: weekly\n    open-pull-requests-limit: 5',
						`    schedule:\n      interval: cron\n      cronjob: '${testCase.cron}'\n    open-pull-requests-limit: 5`
					),
					'.github/dependabot.yml'
				),
			testCase.expectedError,
			`Expected Dependabot cronjob validator to reject ${testCase.label}`
		);
	}
});

test('Dependabot validator enforces YAML validity, schedule policies, tracked targets, and prettier* isolation without upstream key brittleness', () => {
	const liveDependabot = readFileSync(dependabotPath, 'utf8');
	const parsedLive = validateDependabotYaml(liveDependabot);
	assert.equal(parsedLive.version, 2);
	assert.ok(Array.isArray(parsedLive.updates));
	assert.equal(parsedLive.updates.length, 5);

	const validCronAndExtraUpstreamOptions = liveDependabot.replace(
		'    schedule:\n      interval: weekly\n    open-pull-requests-limit: 5',
		"    schedule:\n      interval: cron\n      cronjob: '0 9 * * 1'\n    open-pull-requests-limit: 5\n    labels: [dependencies]\n    cooldown:\n      default-days: 3"
	);
	assert.doesNotThrow(() => validateDependabotYaml(validCronAndExtraUpstreamOptions));

	const validCustomNpmGroup = liveDependabot.replace(
		"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]",
		"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]\n      dev-patches:\n        dependency-type: development\n        patterns: ['*']\n        exclude-patterns: ['prettier*']\n        update-types: [patch]"
	);
	assert.doesNotThrow(() => validateDependabotYaml(validCustomNpmGroup));

	const rejectedDependabotMutations: Array<{
		label: string;
		yaml: string;
		expectedError: RegExp;
	}> = [
		{
			label: 'unsupported schedule interval',
			yaml: liveDependabot.replace('interval: weekly', 'interval: biweekly'),
			expectedError: /schedule\.interval/
		},
		{
			label: 'cron interval missing cronjob',
			yaml: liveDependabot.replace('interval: weekly', 'interval: cron'),
			expectedError: /cronjob is required/
		},
		{
			label: 'cronjob specified on non-cron interval',
			yaml: liveDependabot.replace(
				'      interval: weekly\n    open-pull-requests-limit: 5',
				"      interval: weekly\n      cronjob: '0 9 * * 1'\n    open-pull-requests-limit: 5"
			),
			expectedError: /cronjob is only valid/
		},
		{
			label: 'duplicate YAML keys',
			yaml: liveDependabot.replace(
				'      interval: weekly\n    open-pull-requests-limit: 5',
				'      interval: weekly\n      interval: daily\n    open-pull-requests-limit: 5'
			),
			expectedError: /Map keys must be unique/i
		},
		{
			label: 'malformed YAML syntax',
			yaml: `${liveDependabot}  - package-ecosystem: [unclosed\n`,
			expectedError: /Invalid YAML/
		},
		{
			label: 'multi-document YAML stream',
			yaml: `${liveDependabot}---\nversion: 2\nupdates: []\n`,
			expectedError: /Invalid YAML/
		},
		{
			label: 'missing required skynet docker-compose target',
			yaml: liveDependabot.replace(
				'  - package-ecosystem: docker-compose\n    directory: /deploy/skynet\n    schedule:\n      interval: weekly\n',
				''
			),
			expectedError: /missing required 'docker-compose'.*\/deploy\/skynet/
		},
		{
			label: 'missing github-actions wildcard group',
			yaml: liveDependabot.replace("    groups:\n      actions:\n        patterns: ['*']\n", ''),
			expectedError: /github-actions must group '\*'/
		},
		{
			label: 'missing exclude-patterns on compatible-updates',
			yaml: liveDependabot.replace("        exclude-patterns: ['prettier*']\n", ''),
			expectedError: /compatible-updates\.exclude-patterns/
		},
		{
			label: 'compatible-updates excluding non-prettier pattern only',
			yaml: liveDependabot.replace(
				"        exclude-patterns: ['prettier*']",
				"        exclude-patterns: ['eslint*']"
			),
			expectedError: /compatible-updates\.exclude-patterns.*prettier\*/
		},
		{
			label: 'missing formatters group',
			yaml: liveDependabot.replace(
				"      formatters:\n        patterns: ['prettier*']\n        update-types: [minor, patch]\n",
				''
			),
			expectedError: /groups\.formatters/
		},
		{
			label: 'major updates allowed in compatible-updates',
			yaml: liveDependabot.replace(
				"      compatible-updates:\n        patterns: ['*']\n        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]",
				"      compatible-updates:\n        patterns: ['*']\n        exclude-patterns: ['prettier*']\n        update-types: [major, minor, patch]"
			),
			expectedError: /compatible-updates.*\[minor, patch\]/
		},
		{
			label: 'additional wildcard npm group missing prettier* exclusion',
			yaml: liveDependabot.replace(
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]",
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]\n      all-dev:\n        dependency-type: development\n        patterns: ['*']\n        update-types: [minor, patch]"
			),
			expectedError: /all-dev.*exclude-patterns/
		},
		{
			label: 'custom npm group omitting update-types',
			yaml: liveDependabot.replace(
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]",
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]\n      all-dev:\n        dependency-type: development\n        patterns: ['*']\n        exclude-patterns: ['prettier*']"
			),
			expectedError: /all-dev.*update-types/
		},
		{
			label: 'custom npm group with empty update-types',
			yaml: liveDependabot.replace(
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]",
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]\n      all-dev:\n        dependency-type: development\n        patterns: ['*']\n        exclude-patterns: ['prettier*']\n        update-types: []"
			),
			expectedError: /all-dev.*update-types/
		},
		{
			label: 'custom npm group with non-array update-types',
			yaml: liveDependabot.replace(
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]",
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]\n      all-dev:\n        dependency-type: development\n        patterns: ['*']\n        exclude-patterns: ['prettier*']\n        update-types: minor"
			),
			expectedError: /all-dev.*update-types/
		},
		{
			label: 'custom npm group with major in update-types',
			yaml: liveDependabot.replace(
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]",
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]\n      all-dev:\n        dependency-type: development\n        patterns: ['*']\n        exclude-patterns: ['prettier*']\n        update-types: [minor, major]"
			),
			expectedError: /all-dev.*update-types/
		},
		{
			label: 'custom npm group with unsupported value in update-types',
			yaml: liveDependabot.replace(
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]",
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]\n      all-dev:\n        dependency-type: development\n        patterns: ['*']\n        exclude-patterns: ['prettier*']\n        update-types: [minor, security]"
			),
			expectedError: /all-dev.*update-types/
		},
		{
			label: 'wildcard pattern added to groups.formatters.patterns',
			yaml: liveDependabot.replace(
				"      formatters:\n        patterns: ['prettier*']",
				"      formatters:\n        patterns: ['prettier*', '*']"
			),
			expectedError: /groups\.formatters\.patterns/
		},
		{
			label: 'non-prettier pattern added to groups.formatters.patterns',
			yaml: liveDependabot.replace(
				"      formatters:\n        patterns: ['prettier*']",
				"      formatters:\n        patterns: ['prettier*', 'eslint*']"
			),
			expectedError: /groups\.formatters\.patterns/
		},
		{
			label: 'path traversal in Dependabot directory',
			yaml: liveDependabot.replace('directory: /deploy/skynet', 'directory: /deploy/../skynet'),
			expectedError: /directory paths must start with '\/' without '\.\.' traversal/
		}
	];

	for (const mutation of rejectedDependabotMutations) {
		assert.throws(
			() => validateDependabotYaml(mutation.yaml, '.github/dependabot.yml'),
			mutation.expectedError,
			`Expected Dependabot validator to reject ${mutation.label}`
		);
	}

	assert.doesNotThrow(() =>
		validateDependabotYaml(liveDependabot, '.github/dependabot.yml', { rootDir: resolve('.') })
	);
	const emptyDependabotRoot = mkdtempSync(join(tmpdir(), 'flavorithm-dependabot-root-'));
	try {
		assert.throws(
			() =>
				validateDependabotYaml(liveDependabot, '.github/dependabot.yml', {
					rootDir: emptyDependabotRoot
				}),
			/directory '\/deploy\/skynet' does not exist/
		);
	} finally {
		rmSync(emptyDependabotRoot, { recursive: true, force: true });
	}
});

test('workflow validator enforces YAML validity, repo CI security policies, and step sanity without upstream key brittleness', () => {
	const liveCi = readFileSync(ciWorkflowPath, 'utf8');
	const liveContainer = readFileSync(containerWorkflowPath, 'utf8');
	const liveSecurity = readFileSync(securityWorkflowPath, 'utf8');

	assert.equal(validateWorkflowYaml(liveCi, '.github/workflows/ci.yml').name, 'CI');
	assert.equal(
		validateWorkflowYaml(liveContainer, '.github/workflows/container.yml').name,
		'Publish container'
	);
	assert.equal(
		validateWorkflowYaml(liveSecurity, '.github/workflows/security.yml').name,
		'Security'
	);

	const withBenignUpstreamKeys = `${liveCi}\nrun-name: CI #${'${{ github.run_number }}'}\ndefaults:\n  run:\n    shell: bash\n`;
	assert.doesNotThrow(() =>
		validateWorkflowYaml(withBenignUpstreamKeys, '.github/workflows/ci.yml')
	);

	assert.doesNotThrow(() =>
		validateWorkflowYaml(
			liveCi.replace('    runs-on: ubuntu-24.04', '    runs-on: [ubuntu-24.04]'),
			'.github/workflows/ci.yml'
		)
	);
	assert.doesNotThrow(() =>
		validateWorkflowYaml(
			liveCi.replace(
				'    runs-on: ubuntu-24.04',
				'    runs-on:\n      group: ubuntu-runners\n      labels: [ubuntu-24.04]'
			),
			'.github/workflows/ci.yml'
		)
	);
	assert.doesNotThrow(() =>
		validateWorkflowYaml(
			[
				'name: Diamond DAG',
				'on: push',
				'permissions:',
				'  contents: read',
				'concurrency:',
				'  group: dag-${{ github.run_id }}',
				'  cancel-in-progress: true',
				'jobs:',
				'  base:',
				'    runs-on: ubuntu-24.04',
				'    timeout-minutes: 5',
				'    steps:',
				'      - run: echo base',
				'  left:',
				'    needs: base',
				'    runs-on: ubuntu-24.04',
				'    timeout-minutes: 5',
				'    steps:',
				'      - run: echo left',
				'  right:',
				'    needs: base',
				'    runs-on: ubuntu-24.04',
				'    timeout-minutes: 5',
				'    steps:',
				'      - run: echo right',
				'  join:',
				'    needs: [left, right]',
				'    runs-on: ubuntu-24.04',
				'    timeout-minutes: 5',
				'    steps:',
				'      - run: echo join',
				''
			].join('\n'),
			'.github/workflows/dag.yml'
		)
	);

	assert.doesNotThrow(() =>
		validateWorkflowYaml(
			liveCi.replace(
				'        run: npm ci --ignore-scripts',
				'        run: |\n          # Never run npm install here\n          npm ci \\\n            --ignore-scripts=TRUE \\\n            --foreground-scripts=FALSE # trailing npm install comment'
			),
			'.github/workflows/ci.yml'
		)
	);

	assert.doesNotThrow(() =>
		validateWorkflowYaml(
			liveCi.replace(
				'        run: npm ci --ignore-scripts',
				'        run: |\n          echo "$(case "${RUNNER_OS:-Linux}" in Linux) npm ci --ignore-scripts;; esac)"'
			),
			'.github/workflows/ci.yml'
		)
	);

	const rejectedWorkflowMutations: Array<{
		label: string;
		yaml: string;
		expectedError: RegExp;
	}> = [
		{
			label: 'duplicate job keys',
			yaml: `${liveSecurity}\n  audit:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n    steps:\n      - run: echo duplicate\n`,
			expectedError: /Map keys must be unique/i
		},
		{
			label: 'top-level write permission grant',
			yaml: liveCi.replace('permissions:\n  contents: read', 'permissions:\n  contents: write'),
			expectedError: /top-level permissions/
		},
		{
			label: 'missing top-level concurrency config',
			yaml: liveCi.replace(
				"concurrency:\n  group: ci-${{ github.event_name }}-${{ github.event.pull_request.number || github.run_id }}\n  cancel-in-progress: ${{ github.event_name == 'pull_request' }}\n\n",
				''
			),
			expectedError: /concurrency/
		},
		{
			label: 'missing job timeout-minutes',
			yaml: liveCi.replace('    timeout-minutes: 20\n', ''),
			expectedError: /timeout-minutes/
		},
		{
			label: 'packages: write granted on non-publish job',
			yaml: liveContainer.replace('      packages: read', '      packages: write'),
			expectedError: /packages: write is restricted/
		},
		{
			label: 'publish job omitting needs: gate while keeping packages: write',
			yaml: liveContainer.replace('    needs: gate\n', ''),
			expectedError: /packages: write is restricted/
		},
		{
			label: 'unpinned external uses action tag',
			yaml: liveCi.replace(
				'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
				'uses: actions/checkout@v7.0.1'
			),
			expectedError: /40-char lowercase commit SHA/
		},
		{
			label: 'pinned external uses action missing version comment',
			yaml: liveCi.replace(
				'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
				'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'
			),
			expectedError: /# vX\.Y\.Z/
		},
		{
			label: 'mismatched codeql-action SHAs within job',
			yaml: liveSecurity.replace(
				'uses: github/codeql-action/analyze@915412ff23e8b7659517e607487dbeae018f2934 # v4.39.5',
				'uses: github/codeql-action/analyze@0000000000000000000000000000000000000000 # v4.39.5'
			),
			expectedError: /codeql-action.*same commit SHA/
		},
		{
			label: 'actions/checkout missing persist-credentials: false',
			yaml: liveCi.replace('        with:\n          persist-credentials: false\n', ''),
			expectedError: /persist-credentials: false/
		},
		{
			label: 'actions/setup-node targeting wrong Node major',
			yaml: liveCi.replace('node-version: 24', 'node-version: 22'),
			expectedError: /node-version: 24/
		},
		{
			label: 'npm ci without --ignore-scripts',
			yaml: liveCi.replace('run: npm ci --ignore-scripts', 'run: npm ci'),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'npm ci with --no-ignore-scripts overriding --ignore-scripts',
			yaml: liveCi.replace(
				'run: npm ci --ignore-scripts',
				'run: npm ci --ignore-scripts --no-ignore-scripts'
			),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'npm ci with --ignore-scripts=FALSE',
			yaml: liveCi.replace(
				'run: npm ci --ignore-scripts',
				'run: npm ci --ignore-scripts --ignore-scripts=FALSE'
			),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'npm ci with --ignore-scripts=0',
			yaml: liveCi.replace('run: npm ci --ignore-scripts', 'run: npm ci --ignore-scripts=0'),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'npm ci with --foreground-scripts=true',
			yaml: liveCi.replace(
				'run: npm ci --ignore-scripts',
				'run: npm ci --ignore-scripts --foreground-scripts=true'
			),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'npm ci with --foreground-scripts=TRUE',
			yaml: liveCi.replace(
				'run: npm ci --ignore-scripts',
				'run: npm ci --ignore-scripts --foreground-scripts=TRUE'
			),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'npm ci with --ignore-scripts placed after -- terminator',
			yaml: liveCi.replace('run: npm ci --ignore-scripts', 'run: npm ci -- --ignore-scripts'),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'quoted # in double quotes hiding npm install',
			yaml: liveCi.replace(
				'        run: npm ci --ignore-scripts',
				'        run: |\n          env NOTE="a #b" npm install --ignore-scripts'
			),
			expectedError: /'npm install' is prohibited/
		},
		{
			label: 'quoted # in single quotes hiding npm ci without --ignore-scripts',
			yaml: liveCi.replace(
				'        run: npm ci --ignore-scripts',
				"        run: |\n          npm --tag 'a #b' ci"
			),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'escaped # hiding npm install',
			yaml: liveCi.replace(
				'        run: npm ci --ignore-scripts',
				'        run: |\n          npm --tag \\#tag install'
			),
			expectedError: /'npm install' is prohibited/
		},
		{
			label: 'double-quoted command substitution hiding npm install',
			yaml: liveCi.replace(
				'run: npm ci --ignore-scripts',
				'run: echo "$(npm install)" && npm ci --ignore-scripts'
			),
			expectedError: /'npm install' is prohibited/
		},
		{
			label: 'case pattern inside command substitution hiding npm ci without --ignore-scripts',
			yaml: liveCi.replace(
				'run: npm ci --ignore-scripts',
				'run: echo "$(case "$x" in x) npm ci;; esac)"'
			),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'case pattern with optional leading paren and alternation inside command substitution',
			yaml: liveCi.replace(
				'run: npm ci --ignore-scripts',
				'run: echo "$(case "$x" in (x|y) npm ci;; esac)"'
			),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'case clause without trailing ;; before esac inside command substitution',
			yaml: liveCi.replace(
				'run: npm ci --ignore-scripts',
				'run: echo "$(case "$x" in x) npm ci; esac)"'
			),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'case fallthrough terminator ;& inside command substitution hiding npm install',
			yaml: liveCi.replace(
				'run: npm ci --ignore-scripts',
				'run: echo "$(case "$x" in a) echo ok;& b) npm install;; esac)"'
			),
			expectedError: /'npm install' is prohibited/
		},
		{
			label: 'nested case statements inside command substitution hiding npm ci',
			yaml: liveCi.replace(
				'run: npm ci --ignore-scripts',
				'run: echo "$(case "$x" in x) case "$y" in y) npm ci;; esac;; esac)"'
			),
			expectedError: /--ignore-scripts/
		},
		{
			label: 'backtick command substitution hiding npm install',
			yaml: liveCi.replace(
				'run: npm ci --ignore-scripts',
				'run: echo "`npm install`" && npm ci --ignore-scripts'
			),
			expectedError: /'npm install' is prohibited/
		},
		{
			label: 'mixed-case Actions/Checkout missing persist-credentials: false',
			yaml: liveCi
				.replace(
					'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
					'uses: Actions/Checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1'
				)
				.replace('        with:\n          persist-credentials: false\n', ''),
			expectedError: /persist-credentials: false/
		},
		{
			label: 'mixed-case ACTIONS/SETUP-NODE targeting wrong Node major',
			yaml: liveCi
				.replace(
					'uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0',
					'uses: ACTIONS/SETUP-NODE@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0'
				)
				.replace('node-version: 24', 'node-version: 22'),
			expectedError: /node-version: 24/
		},
		{
			label: 'mixed-case GitHub/CodeQL-Action with mismatched SHA',
			yaml: liveSecurity.replace(
				'uses: github/codeql-action/analyze@915412ff23e8b7659517e607487dbeae018f2934 # v4.39.5',
				'uses: GitHub/CodeQL-Action/analyze@0000000000000000000000000000000000000000 # v4.39.5'
			),
			expectedError: /codeql-action.*same commit SHA/
		},
		{
			label: 'uppercase commit SHA in external action',
			yaml: liveCi.replace(
				'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
				'uses: actions/checkout@3D3C42E5AAC5BA805825DA76410C181273BA90B1 # v7.0.1'
			),
			expectedError: /40-char lowercase commit SHA/
		},
		{
			label: 'needs referencing nonexistent job',
			yaml: liveContainer.replace('    needs: gate', '    needs: missing-gate'),
			expectedError: /needs must reference other defined jobs/
		},
		{
			label: 'job depending on itself in needs',
			yaml: liveContainer.replace('    needs: gate', '    needs: publish'),
			expectedError: /needs must reference other defined jobs/
		},
		{
			label: 'step omitting both uses and run',
			yaml: liveContainer.replace('        run: node scripts/verify-publish-gates.mjs', ''),
			expectedError: /must define either 'uses' or 'run'/
		},
		{
			label: 'step combining both uses and run',
			yaml: liveContainer.replace(
				'        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
				'        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        run: echo invalid'
			),
			expectedError: /must define either 'uses' or 'run', not both/
		},
		{
			label: 'job permissions write-all string shorthand',
			yaml: liveContainer.replace(
				'    permissions:\n      contents: read\n      actions: read\n      packages: read',
				'    permissions: write-all'
			),
			expectedError: /permissions must be a mapping object/
		},
		{
			label: 'job permissions read-all string shorthand',
			yaml: liveContainer.replace(
				'    permissions:\n      contents: read\n      actions: read\n      packages: read',
				'    permissions: read-all'
			),
			expectedError: /permissions must be a mapping object/
		},
		{
			label: 'unauthorized job contents: write scope',
			yaml: liveContainer.replace('      contents: read', '      contents: write'),
			expectedError: /permission 'contents: write' is not allowed/
		},
		{
			label: 'unauthorized job id-token: write scope',
			yaml: liveContainer.replace('      packages: read', '      id-token: write'),
			expectedError: /permission 'id-token: write' is not allowed/
		},
		{
			label: 'security-events: write on non-codeql job',
			yaml: liveSecurity.replace(
				'  audit:\n    runs-on: ubuntu-24.04',
				'  audit:\n    runs-on: ubuntu-24.04\n    permissions:\n      contents: read\n      security-events: write'
			),
			expectedError: /security-events: write is restricted to the 'codeql' job/
		},
		{
			label: 'pull_request_target in mapping on block',
			yaml: liveCi.replace('  pull_request:\n', '  pull_request_target:\n'),
			expectedError: /pull_request_target/
		},
		{
			label: 'pull_request_target as string on trigger',
			yaml: liveCi.replace(
				'on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [main]\n  workflow_dispatch:',
				'on: pull_request_target'
			),
			expectedError: /pull_request_target/
		},
		{
			label: 'pull_request_target in array on trigger',
			yaml: liveCi.replace(
				'on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [main]\n  workflow_dispatch:',
				'on: [push, pull_request_target]'
			),
			expectedError: /pull_request_target/
		},
		{
			label: 'inline ${{ expression in step.run',
			yaml: liveCi.replace(
				'run: npm test',
				'run: echo "${{ github.event.pull_request.title }}" && npm test'
			),
			expectedError: /run script must not inline '\$\{\{'/
		},
		{
			label: 'missing job runs-on',
			yaml: liveCi.replace('    runs-on: ubuntu-24.04\n', ''),
			expectedError: /runs-on/
		},
		{
			label: 'empty job runs-on label list',
			yaml: liveCi.replace('    runs-on: ubuntu-24.04', '    runs-on: []'),
			expectedError: /runs-on/
		},
		{
			label: 'empty job runs-on mapping',
			yaml: liveCi.replace('    runs-on: ubuntu-24.04', '    runs-on: {}'),
			expectedError: /runs-on/
		},
		{
			label: '2-job circular needs cycle',
			yaml: liveContainer.replace('  gate:\n', '  gate:\n    needs: publish\n'),
			expectedError: /circular job dependency detected in needs/
		},
		{
			label: '3-job circular needs cycle',
			yaml: [
				'name: Cycle 3',
				'on: push',
				'permissions:',
				'  contents: read',
				'concurrency:',
				'  group: cycle-${{ github.run_id }}',
				'  cancel-in-progress: true',
				'jobs:',
				'  alpha:',
				'    needs: gamma',
				'    runs-on: ubuntu-24.04',
				'    timeout-minutes: 5',
				'    steps:',
				'      - run: echo alpha',
				'  beta:',
				'    needs: alpha',
				'    runs-on: ubuntu-24.04',
				'    timeout-minutes: 5',
				'    steps:',
				'      - run: echo beta',
				'  gamma:',
				'    needs: beta',
				'    runs-on: ubuntu-24.04',
				'    timeout-minutes: 5',
				'    steps:',
				'      - run: echo gamma',
				''
			].join('\n'),
			expectedError: /circular job dependency detected in needs/
		},
		{
			label: 'npm install in step.run',
			yaml: liveCi.replace('run: npm ci --ignore-scripts', 'run: npm install --ignore-scripts'),
			expectedError: /'npm install' is prohibited/
		},
		{
			label: 'npm i shorthand in step.run',
			yaml: liveCi.replace('run: npm ci --ignore-scripts', 'run: npm i'),
			expectedError: /'npm i' is prohibited/
		},
		{
			label: 'npm add shorthand in step.run',
			yaml: liveCi.replace('run: npm ci --ignore-scripts', 'run: npm add zod'),
			expectedError: /'npm add' is prohibited/
		},
		{
			label: 'npm --prefix install in step.run',
			yaml: liveCi.replace('run: npm ci --ignore-scripts', 'run: npm --prefix ./sub install'),
			expectedError: /'npm install' is prohibited/
		},
		{
			label: 'local ./ action with @ ref suffix',
			yaml: liveCi.replace('        run: npm test', '        uses: ./.github/actions/local@v1'),
			expectedError: /local action.*must not include an '@' ref suffix/
		},
		{
			label: 'local ./ action with .. traversal',
			yaml: liveCi.replace(
				'        run: npm test',
				'        uses: ./.github/actions/../../outside'
			),
			expectedError: /local action.*without '\.\.' traversal/
		},
		{
			label: 'invalid shell syntax in step.run',
			yaml: liveCi.replace(
				'        run: npm test',
				'        run: |\n          if [ -n "$HOME" ; then\n            npm test\n'
			),
			expectedError: /'bash -n' syntax check failed/
		},
		{
			label: 'step.shell set on uses step',
			yaml: liveCi.replace(
				'      - name: Check out source\n        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
				'      - name: Check out source\n        shell: bash\n        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1'
			),
			expectedError: /'shell' is not allowed on a 'uses' step/
		},
		{
			label: 'unsupported step.shell value',
			yaml: liveCi.replace('        run: npm test', '        shell: pwsh\n        run: npm test'),
			expectedError: /shell must be 'bash' or 'sh'/
		},
		{
			label: 'unsupported workflow defaults.run.shell value',
			yaml: `${liveCi}\ndefaults:\n  run:\n    shell: zsh\n`,
			expectedError: /defaults\.run\.shell: shell must be 'bash' or 'sh'/
		},
		{
			label: 'incompatible step.shell: sh on Bash-only container.yml step',
			yaml: liveContainer.replace(
				'      - name: Build verified commit\n',
				'      - name: Build verified commit\n        shell: sh\n'
			),
			expectedError: /non-POSIX shell syntax.*case modification/i
		},
		{
			label: 'incompatible job.defaults.run.shell: sh on Bash-only container.yml publish job',
			yaml: liveContainer.replace(
				'    runs-on: ubuntu-24.04\n    timeout-minutes: 20',
				'    runs-on: ubuntu-24.04\n    timeout-minutes: 20\n    defaults:\n      run:\n        shell: sh'
			),
			expectedError: /non-POSIX shell syntax.*case modification/i
		},
		{
			label: 'incompatible workflow.defaults.run.shell: sh on Bash-only container.yml',
			yaml: `${liveContainer}\ndefaults:\n  run:\n    shell: sh\n`,
			expectedError: /non-POSIX shell syntax.*case modification/i
		},
		{
			label: 'Bashism inside embedded #!/bin/sh heredoc in ci.yml',
			yaml: liveCi.replace(
				'          #!/bin/sh\n          set -eu\n',
				'          #!/bin/sh\n          set -euo pipefail\n'
			),
			expectedError: /heredoc <<EOF.*pipefail/i
		}
	];

	for (const mutation of rejectedWorkflowMutations) {
		assert.throws(
			() => validateWorkflowYaml(mutation.yaml, '.github/workflows/mutation.yml'),
			mutation.expectedError,
			`Expected workflow validator to reject ${mutation.label}`
		);
	}
});

test('verify-github-configs rejects missing files, misplaced packages: write, and exits non-zero on invalid workspace configs', () => {
	const tempRoot = mkdtempSync(join(tmpdir(), 'flavorithm-github-configs-'));
	try {
		assert.throws(
			() => verifyGithubConfigs({ rootDir: tempRoot }),
			/Missing required Dependabot configuration/
		);

		const githubDir = join(tempRoot, '.github');
		const workflowsDir = join(githubDir, 'workflows');
		mkdirSync(githubDir, { recursive: true });
		writeFileSync(join(githubDir, 'dependabot.yml'), readFileSync(dependabotPath, 'utf8'));

		assert.throws(
			() => verifyGithubConfigs({ rootDir: tempRoot }),
			/Missing required GitHub Actions directory/
		);

		mkdirSync(workflowsDir, { recursive: true });
		assert.throws(
			() => verifyGithubConfigs({ rootDir: tempRoot }),
			/No GitHub Actions workflow YAML files found/
		);

		writeFileSync(
			join(workflowsDir, 'rogue-publish.yml'),
			readFileSync(containerWorkflowPath, 'utf8'),
			'utf8'
		);
		assert.throws(
			() => verifyGithubConfigs({ rootDir: tempRoot }),
			/rogue-publish\.yml.*packages: write is only permitted in \.github\/workflows\/container\.yml/
		);
		rmSync(join(workflowsDir, 'rogue-publish.yml'));

		writeFileSync(
			join(workflowsDir, 'broken.yml'),
			[
				'name: Broken',
				'on: push',
				'permissions:',
				'  contents: read',
				'concurrency:',
				'  group: broken-${{ github.run_id }}',
				'  cancel-in-progress: true',
				'jobs:',
				'  build:',
				'    runs-on: ubuntu-24.04',
				'    timeout-minutes: 5',
				'    steps:',
				'      - name: Missing action and command',
				''
			].join('\n'),
			'utf8'
		);
		assert.throws(
			() => verifyGithubConfigs({ rootDir: tempRoot }),
			/\.github\/workflows\/broken\.yml.*must define either 'uses' or 'run'/
		);

		const failedCli = spawnSync(process.execPath, [githubConfigsScriptPath, '--root', tempRoot], {
			encoding: 'utf8'
		});
		assert.equal(failedCli.status, 1);
		assert.match(failedCli.stderr, /\.github\/workflows\/broken\.yml/);
		rmSync(join(workflowsDir, 'broken.yml'));

		writeFileSync(
			join(workflowsDir, 'rogue-security.yml'),
			readFileSync(securityWorkflowPath, 'utf8'),
			'utf8'
		);
		assert.throws(
			() => verifyGithubConfigs({ rootDir: tempRoot }),
			/rogue-security\.yml.*security-events: write is only permitted in \.github\/workflows\/security\.yml/
		);
		const rogueSecurityCli = spawnSync(
			process.execPath,
			[githubConfigsScriptPath, '--root', tempRoot],
			{ encoding: 'utf8' }
		);
		assert.equal(rogueSecurityCli.status, 1);
		assert.match(rogueSecurityCli.stderr, /security-events: write is only permitted/);
		rmSync(join(workflowsDir, 'rogue-security.yml'));

		const localActionCi = `${readFileSync(ciWorkflowPath, 'utf8')}      - name: Run local action\n        uses: ./.github/actions/local-check\n`;
		writeFileSync(join(workflowsDir, 'ci.yml'), localActionCi, 'utf8');
		assert.throws(
			() => verifyGithubConfigs({ rootDir: tempRoot }),
			/local action directory '\.\/\.github\/actions\/local-check' does not exist/
		);
		const missingActionCli = spawnSync(
			process.execPath,
			[githubConfigsScriptPath, '--root', tempRoot],
			{ encoding: 'utf8' }
		);
		assert.equal(missingActionCli.status, 1);
		assert.match(
			missingActionCli.stderr,
			/local action directory '\.\/\.github\/actions\/local-check' does not exist/
		);

		mkdirSync(join(githubDir, 'actions', 'local-check'), { recursive: true });
		assert.throws(
			() => verifyGithubConfigs({ rootDir: tempRoot }),
			/\.github\/dependabot\.yml.*directory '\/deploy\/skynet' does not exist/
		);
		const missingDependabotDirCli = spawnSync(
			process.execPath,
			[githubConfigsScriptPath, '--root', tempRoot],
			{ encoding: 'utf8' }
		);
		assert.equal(missingDependabotDirCli.status, 1);
		assert.match(missingDependabotDirCli.stderr, /directory '\/deploy\/skynet' does not exist/);

		mkdirSync(join(tempRoot, 'deploy', 'skynet'), { recursive: true });
		writeFileSync(
			join(workflowsDir, 'container.yml'),
			readFileSync(containerWorkflowPath, 'utf8'),
			'utf8'
		);
		writeFileSync(
			join(workflowsDir, 'security.yml'),
			readFileSync(securityWorkflowPath, 'utf8'),
			'utf8'
		);
		const validResult = verifyGithubConfigs({ rootDir: tempRoot });
		assert.equal(validResult.dependabotFile, '.github/dependabot.yml');
		assert.deepEqual(validResult.workflowFiles, [
			'.github/workflows/ci.yml',
			'.github/workflows/container.yml',
			'.github/workflows/security.yml'
		]);
		const validCli = spawnSync(process.execPath, [githubConfigsScriptPath, '--root', tempRoot], {
			encoding: 'utf8'
		});
		assert.equal(validCli.status, 0, validCli.stderr);
		assert.equal(validCli.stderr, '');
	} finally {
		rmSync(tempRoot, { recursive: true, force: true });
	}
});

test('verifyPublishGates arms request timeouts after synchronous fetch initialization so cold dispatch does not spuriously retry', async () => {
	const { verifyPublishGates } = await import('../scripts/verify-publish-gates.mjs');
	let calls = 0;
	const coldFetchImpl: typeof fetch = (input, init) => {
		calls += 1;
		if (calls === 1) {
			const end = Date.now() + 45;
			while (Date.now() < end) {
				// Simulate Node 24's synchronous lazyUndici() cold-start module load before dispatch.
			}
		}
		if (init?.signal?.aborted) {
			return Promise.reject(init.signal.reason);
		}
		const url = String(input);
		const buildResponse = (): Response => {
			if (url.includes('/actions/runs')) {
				return new Response(
					JSON.stringify({
						total_count: 2,
						workflow_runs: [makeRun('CI'), makeRun('Security')]
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url.includes('/token')) {
				return new Response(JSON.stringify({ token: testRegistryToken }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({ errors: [{ code: 'MANIFEST_UNKNOWN' }] }), {
				status: 404,
				headers: { 'Content-Type': 'application/json' }
			});
		};
		return new Promise<Response>((resolveResponse, rejectResponse) => {
			const onAbort = () => rejectResponse(init?.signal?.reason);
			init?.signal?.addEventListener('abort', onAbort, { once: true });
			setTimeout(() => {
				init?.signal?.removeEventListener('abort', onAbort);
				if (init?.signal?.aborted) {
					rejectResponse(init.signal.reason);
					return;
				}
				resolveResponse(buildResponse());
			}, 2);
		});
	};

	const result = await verifyPublishGates({
		env: {
			GITHUB_TOKEN: testGithubToken,
			GITHUB_REPOSITORY: defaultRepository,
			GITHUB_ACTOR: 'sgerner',
			GITHUB_EVENT_NAME: 'workflow_run',
			PUBLISH_GATE_REQUEST_TIMEOUT_MS: '25',
			PUBLISH_GATE_RETRY_BASE_DELAY_MS: '5'
		},
		event: buildEvent(),
		fetchImpl: coldFetchImpl
	});
	assert.equal(result.ready, true);
	assert.equal(calls, 3, 'cold synchronous fetch setup must not consume requestTimeoutMs');
});

test('Dockerfile pins a single shared base stage by exact version and sha256 digest, and verify-container-pins is wired into check and docs', () => {
	const dockerfile = readFileSync(dockerfilePath, 'utf8');
	const fromLines = dockerfile
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => /^FROM\s+/i.test(line));
	assert.equal(fromLines.length, 5, `Expected 5 stages in Dockerfile, got ${fromLines.length}`);
	assert.match(
		fromLines[0] ?? '',
		/^FROM node:\d+\.\d+\.\d+-bookworm-slim@sha256:[0-9a-f]{64} AS base$/,
		'Dockerfile must define a single pinned base stage with exact version tag and lowercase sha256 digest'
	);
	assert.deepEqual(fromLines.slice(1), [
		'FROM base AS dependencies',
		'FROM dependencies AS build',
		'FROM base AS production-dependencies',
		'FROM base AS runtime'
	]);

	const liveResult = verifyContainerPins();
	assert.deepEqual(liveResult.dockerfiles, ['Dockerfile', 'deploy/skynet/Dockerfile.updater']);
	assert.deepEqual(liveResult.composeFiles, ['deploy/skynet/compose.override.yml']);

	const cliRun = spawnSync(process.execPath, [containerPinsScriptPath], {
		encoding: 'utf8'
	});
	assert.equal(cliRun.status, 0, cliRun.stderr);
	assert.equal(cliRun.stderr, '');

	const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
		scripts?: Record<string, string>;
	};
	assert.match(pkg.scripts?.check ?? '', /\bnode scripts\/verify-container-pins\.mjs\b/);

	const agentsDoc = readFileSync(agentsDocPath, 'utf8');
	const checkStepLine =
		agentsDoc.split(/\r?\n/).find((line) => line.startsWith('2. `npm run check`')) ?? '';
	assert.match(checkStepLine, /scripts\/verify-container-pins\.mjs/);
	assert.match(checkStepLine, /`Dockerfile`/);

	const automationDoc = readFileSync(githubAutomationDocPath, 'utf8');
	assert.match(automationDoc, /scripts\/verify-container-pins\.mjs/);
	assert.match(automationDoc, /shared `base` stage/);
});

test('validateDockerfilePins accepts shared-stage pinned Dockerfiles and rejects missing digests, malformed digests, floating tags, and ARG interpolation', () => {
	const digest = '0123456789abcdef'.repeat(4);

	const validSharedStage = [
		'# Shared pinned base',
		`FROM node:26.15.0-bookworm-slim@sha256:${digest} AS base`,
		'',
		'FROM base AS dependencies',
		'RUN npm ci --ignore-scripts',
		'',
		'FROM dependencies AS build',
		'RUN npm run build',
		'',
		'FROM base AS production-dependencies',
		'RUN npm ci --omit=dev --ignore-scripts',
		'',
		'FROM base AS runtime',
		'CMD ["node", "server.mjs"]',
		''
	].join('\n');
	const validResult = validateDockerfilePins(validSharedStage, 'Dockerfile');
	assert.equal(validResult.stageCount, 5);
	assert.deepEqual(validResult.externalImages, [`node:26.15.0-bookworm-slim@sha256:${digest}`]);

	const validWithPlatformAndScratch = [
		`FROM --platform=$BUILDPLATFORM \\`,
		`  docker:29.10.1-cli@sha256:${digest} AS builder`,
		'from scratch as empty'
	].join('\n');
	const platformResult = validateDockerfilePins(validWithPlatformAndScratch, 'Dockerfile.multi');
	assert.equal(platformResult.stageCount, 2);
	assert.deepEqual(platformResult.externalImages, [`docker:29.10.1-cli@sha256:${digest}`]);

	assert.throws(
		() => validateDockerfilePins('FROM node:26.15.0-bookworm-slim AS base\n', 'Dockerfile'),
		/Dockerfile:1:.*64-character lowercase @sha256: digest/
	);
	assert.throws(
		() =>
			validateDockerfilePins(
				`FROM node:26.15.0-bookworm-slim@sha256:${'A'.repeat(64)} AS base\n`,
				'Dockerfile'
			),
		/Dockerfile:1:.*64-character lowercase @sha256: digest/
	);
	assert.throws(
		() =>
			validateDockerfilePins(
				`FROM node:26.15.0-bookworm-slim@sha256:${'a'.repeat(63)} AS base\n`,
				'Dockerfile'
			),
		/Dockerfile:1:.*64-character lowercase @sha256: digest/
	);
	assert.throws(
		() =>
			validateDockerfilePins(
				`FROM node:26.15.0-bookworm-slim@sha512:${digest} AS base\n`,
				'Dockerfile'
			),
		/Dockerfile:1:.*64-character lowercase @sha256: digest/
	);
	assert.throws(
		() =>
			validateDockerfilePins(`FROM node:26-bookworm-slim@sha256:${digest} AS base\n`, 'Dockerfile'),
		/Dockerfile:1:.*floating tag '26-bookworm-slim'/
	);
	assert.throws(
		() =>
			validateDockerfilePins(
				`FROM node:26.15-bookworm-slim@sha256:${digest} AS base\n`,
				'Dockerfile'
			),
		/Dockerfile:1:.*floating tag '26\.15-bookworm-slim'/
	);
	assert.throws(
		() => validateDockerfilePins(`FROM node:latest@sha256:${digest} AS base\n`, 'Dockerfile'),
		/Dockerfile:1:.*floating tag 'latest'/
	);
	assert.throws(
		() => validateDockerfilePins(`FROM node@sha256:${digest} AS base\n`, 'Dockerfile'),
		/Dockerfile:1:.*explicit version tag/
	);
	assert.throws(
		() =>
			validateDockerfilePins(
				'ARG BASE_IMAGE=node:26.15.0-bookworm-slim\nFROM $BASE_IMAGE AS base\n',
				'Dockerfile'
			),
		/Dockerfile:2:.*without ARG interpolation/
	);
	assert.throws(
		() => validateDockerfilePins('FROM base AS runtime\n', 'Dockerfile'),
		/Dockerfile:1:.*64-character lowercase @sha256: digest/
	);
	assert.throws(
		() => validateDockerfilePins('# comment only\n', 'Dockerfile'),
		/Dockerfile: expected at least one FROM instruction/
	);
});

test('validateComposePins enforces sha256 digests on external services while skipping local build tags, and CLI fails on unpinned fixtures', () => {
	const digest = 'fedcba9876543210'.repeat(4);

	const validCompose = [
		'services:',
		'  flavorithm:',
		'    image: flavorithm:local',
		'    build:',
		'      context: .',
		'  flavorithm-whisper:',
		`    image: ghcr.io/ggml-org/whisper.cpp:main@sha256:${digest}`,
		'  flavorithm-updater:',
		'    image: flavorithm-updater:local',
		'    build:',
		'      context: ./deploy/skynet',
		''
	].join('\n');
	const composeResult = validateComposePins(validCompose, 'deploy/skynet/compose.override.yml');
	assert.deepEqual(composeResult.externalImages, [
		`ghcr.io/ggml-org/whisper.cpp:main@sha256:${digest}`
	]);
	assert.deepEqual(composeResult.skippedLocalImages, [
		'flavorithm:local',
		'flavorithm-updater:local'
	]);

	assert.throws(
		() =>
			validateComposePins(
				'services:\n  flavorithm-whisper:\n    image: ghcr.io/ggml-org/whisper.cpp:main\n',
				'deploy/skynet/compose.override.yml'
			),
		/deploy\/skynet\/compose\.override\.yml:3.*64-character lowercase @sha256: digest/
	);
	assert.throws(
		() =>
			validateComposePins(
				`services:\n  flavorithm-whisper:\n    image: ghcr.io/ggml-org/whisper.cpp:main@sha256:${'F'.repeat(64)}\n`,
				'deploy/skynet/compose.override.yml'
			),
		/deploy\/skynet\/compose\.override\.yml:3.*64-character lowercase @sha256: digest/
	);
	assert.throws(
		() =>
			validateComposePins(
				'services:\n  rogue:\n    image: flavorithm:local\n',
				'deploy/skynet/compose.override.yml'
			),
		/deploy\/skynet\/compose\.override\.yml:3.*64-character lowercase @sha256: digest/
	);

	const tempRoot = mkdtempSync(join(tmpdir(), 'flavorithm-container-pins-'));
	try {
		mkdirSync(join(tempRoot, 'deploy', 'skynet'), { recursive: true });
		writeFileSync(
			join(tempRoot, 'Dockerfile'),
			`FROM node:26.15.0-bookworm-slim@sha256:${digest} AS base\nFROM base AS runtime\n`,
			'utf8'
		);
		writeFileSync(
			join(tempRoot, 'deploy', 'skynet', 'Dockerfile.updater'),
			`FROM docker:29.10.1-cli@sha256:${digest}\n`,
			'utf8'
		);
		writeFileSync(join(tempRoot, 'deploy', 'skynet', 'compose.override.yml'), validCompose, 'utf8');

		const okCli = spawnSync(process.execPath, [containerPinsScriptPath, '--root', tempRoot], {
			encoding: 'utf8'
		});
		assert.equal(okCli.status, 0, okCli.stderr);

		writeFileSync(join(tempRoot, 'Dockerfile'), 'FROM node:26-bookworm-slim AS runtime\n', 'utf8');
		const badCli = spawnSync(process.execPath, [containerPinsScriptPath, '--root', tempRoot], {
			encoding: 'utf8'
		});
		assert.equal(badCli.status, 1);
		assert.match(badCli.stderr, /Dockerfile:1:/);
	} finally {
		rmSync(tempRoot, { recursive: true, force: true });
	}
});

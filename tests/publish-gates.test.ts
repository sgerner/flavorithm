import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
	validateDependabotYaml,
	validateWorkflowYaml,
	verifyGithubConfigs
} from '../scripts/verify-github-configs.mjs';

const scriptPath = resolve('scripts/verify-publish-gates.mjs');
const githubConfigsScriptPath = resolve('scripts/verify-github-configs.mjs');
const dependabotPath = resolve('.github/dependabot.yml');
const workflowsDirectory = resolve('.github/workflows');
const ciWorkflowPath = resolve('.github/workflows/ci.yml');
const securityWorkflowPath = resolve('.github/workflows/security.yml');
const containerWorkflowPath = resolve('.github/workflows/container.yml');
const dockerfilePath = resolve('Dockerfile');
const packageJsonPath = resolve('package.json');
const agentsDocPath = resolve('AGENTS.md');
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
			const child = spawn(process.execPath, ['--experimental-strip-types', scriptPath], {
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

		const outputFile = existsSync(outputPath) ? readFileSync(outputPath, 'utf8') : '';
		return { status, stdout, stderr, outputFile };
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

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

test('container workflow filters gate and publish, supports workflow_dispatch recovery, and isolates write permissions', () => {
	const workflow = readFileSync(containerWorkflowPath, 'utf8');
	assert.match(workflow, /workflows:\s*\[CI,\s*Security\]/);
	assert.match(
		workflow,
		/workflow_dispatch:\s[\s\S]*?inputs:\s[\s\S]*?commit_sha:\s[\s\S]*?required:\s*true[\s\S]*?type:\s*string/
	);
	assert.match(
		workflow,
		/group:\s*publish-container-\$\{\{\s*github\.event\.workflow_run\.head_sha\s*\|\|\s*github\.event\.inputs\.commit_sha\s*\}\}/
	);
	assert.doesNotMatch(
		workflow,
		/(?<!github\.event\.)inputs\.commit_sha/,
		'must use github.event.inputs.commit_sha instead of inputs.commit_sha on workflow_run workflows'
	);
	assert.match(workflow, /cancel-in-progress:\s*false/);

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
	assert.equal(
		(
			publishStepsSection.match(
				/COMMIT_SHA:\s*\$\{\{\s*needs\.gate\.outputs\.commit_sha\s*\}\}/g
			) ?? []
		).length,
		2
	);
	assert.doesNotMatch(publishStepsSection, /github\.event\.workflow_run\.head_sha/);
	assert.doesNotMatch(publishStepsSection, /github\.event\.inputs\.commit_sha/);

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

test('CI, Security, and Dockerfile enforce --ignore-scripts on every npm ci command', () => {
	const targets = [
		{ label: '.github/workflows/ci.yml', path: ciWorkflowPath, minCommands: 1 },
		{ label: '.github/workflows/security.yml', path: securityWorkflowPath, minCommands: 1 },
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
	assert.match(pkg.scripts?.check ?? '', /\bnode scripts\/verify-github-configs\.mjs\b/);
	assert.equal(pkg.scripts?.test, 'node scripts/run-tests.mjs');
	assert.match(pkg.devDependencies?.yaml ?? '', /^\^2\.9\./);
	assert.equal(pkg.dependencies?.yaml, undefined);

	const agentsDoc = readFileSync(agentsDocPath, 'utf8');
	const checkStepLine =
		agentsDoc.split(/\r?\n/).find((line) => line.startsWith('2. `npm run check`')) ?? '';
	assert.match(checkStepLine, /\.github\/dependabot\.yml/);
	assert.match(checkStepLine, /\.github\/workflows\/\*\.yml/);
});

test('Dependabot schema rejects invalid intervals, unknown or duplicate keys, and broken prettier* group isolation', () => {
	const liveDependabot = readFileSync(dependabotPath, 'utf8');
	const parsedLive = validateDependabotYaml(liveDependabot);
	assert.equal(parsedLive.version, 2);
	assert.equal(parsedLive.updates.length, 4);

	const validCronSchedule = liveDependabot.replace(
		'    schedule:\n      interval: weekly\n    open-pull-requests-limit: 5',
		"    schedule:\n      interval: cron\n      cronjob: '0 9 * * 1'\n    open-pull-requests-limit: 5"
	);
	assert.equal(validateDependabotYaml(validCronSchedule).updates[0]?.schedule.interval, 'cron');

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
			label: 'unknown top-level key',
			yaml: `${liveDependabot}unexpected-top-level: true\n`,
			expectedError: /Unrecognized key/i
		},
		{
			label: 'unknown update-level key',
			yaml: liveDependabot.replace(
				'    open-pull-requests-limit: 5',
				'    open-pull-requests-limit: 5\n    unknown-flag: true'
			),
			expectedError: /Unrecognized key/i
		},
		{
			label: 'unknown group-level key',
			yaml: liveDependabot.replace(
				"        exclude-patterns: ['prettier*']",
				"        excludes: ['prettier*']"
			),
			expectedError: /Unrecognized key/i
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
			label: 'missing exclude-patterns on compatible-updates',
			yaml: liveDependabot.replace("        exclude-patterns: ['prettier*']\n", ''),
			expectedError: /compatible-updates.*exclude-patterns/
		},
		{
			label: 'compatible-updates excluding non-prettier pattern only',
			yaml: liveDependabot.replace(
				"        exclude-patterns: ['prettier*']",
				"        exclude-patterns: ['eslint*']"
			),
			expectedError: /compatible-updates.*prettier\*/
		},
		{
			label: 'missing formatters group',
			yaml: liveDependabot.replace(
				"      formatters:\n        patterns: ['prettier*']\n        update-types: [minor, patch]\n",
				''
			),
			expectedError: /formatters/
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
				"        exclude-patterns: ['prettier*']\n        update-types: [minor, patch]\n      all-dev:\n        dependency-type: development\n        patterns: ['*']"
			),
			expectedError: /all-dev.*exclude-patterns/
		}
	];

	for (const mutation of rejectedDependabotMutations) {
		assert.throws(
			() => validateDependabotYaml(mutation.yaml, '.github/dependabot.yml'),
			mutation.expectedError,
			`Expected Dependabot validator to reject ${mutation.label}`
		);
	}
});

test('workflow schema rejects duplicate or unknown keys, bad triggers or permissions, invalid needs, and malformed steps', () => {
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

	const rejectedWorkflowMutations: Array<{
		label: string;
		yaml: string;
		expectedError: RegExp;
	}> = [
		{
			label: 'duplicate job keys',
			yaml: `${liveSecurity}\n  audit:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo duplicate\n`,
			expectedError: /Map keys must be unique/i
		},
		{
			label: 'unknown top-level key',
			yaml: `${liveCi}\nunexpected: true\n`,
			expectedError: /Unrecognized key/i
		},
		{
			label: 'unknown workflow trigger',
			yaml: liveCi.replace('  pull_request:\n', '  pull_requests:\n'),
			expectedError: /on/
		},
		{
			label: 'workflow_run missing workflows list',
			yaml: liveContainer.replace('    workflows: [CI, Security]\n', ''),
			expectedError: /workflows/
		},
		{
			label: 'invalid schedule cron expression',
			yaml: liveSecurity.replace("cron: '23 14 * * 1'", "cron: 'every monday'"),
			expectedError: /cron/i
		},
		{
			label: 'unknown permission scope',
			yaml: liveContainer.replace('packages: write', 'package: write'),
			expectedError: /permissions/
		},
		{
			label: 'invalid permission access level',
			yaml: liveContainer.replace('packages: write', 'packages: admin'),
			expectedError: /permissions/
		},
		{
			label: 'unknown job key in container publish job',
			yaml: liveContainer.replace(
				'    runs-on: ubuntu-24.04\n    timeout-minutes: 20',
				'    runs-on: ubuntu-24.04\n    timeout: 20'
			),
			expectedError: /Unrecognized key/i
		},
		{
			label: 'needs referencing nonexistent job',
			yaml: liveContainer.replace('    needs: gate', '    needs: missing-gate'),
			expectedError: /unknown job 'missing-gate'/
		},
		{
			label: 'job depending on itself in needs',
			yaml: liveContainer.replace('    needs: gate', '    needs: publish'),
			expectedError: /cannot depend on itself/
		},
		{
			label: 'duplicate job id in needs array',
			yaml: liveContainer.replace('    needs: gate', '    needs: [gate, gate]'),
			expectedError: /duplicate dependency 'gate'/
		},
		{
			label: 'circular needs graph between jobs',
			yaml: liveContainer.replace('  gate:\n    if: >-', '  gate:\n    needs: publish\n    if: >-'),
			expectedError: /Circular job dependency/
		},
		{
			label: 'step omitting both uses and run',
			yaml: liveContainer.replace('        run: node scripts/verify-publish-gates.mjs', ''),
			expectedError: /must define either 'uses' or 'run'/
		},
		{
			label: 'step combining both uses and run',
			yaml: liveContainer.replace(
				'      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
				'      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        run: echo invalid'
			),
			expectedError: /cannot define both 'uses' and 'run'/
		},
		{
			label: 'run step specifying with inputs',
			yaml: liveCi.replace(
				'      - name: Install dependencies\n        run: npm ci --ignore-scripts',
				'      - name: Install dependencies\n        run: npm ci --ignore-scripts\n        with:\n          cache: npm'
			),
			expectedError: /'run' step cannot specify 'with'/
		},
		{
			label: 'uses step specifying shell',
			yaml: liveContainer.replace(
				'      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
				'      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        shell: bash'
			),
			expectedError: /'uses' step cannot specify 'shell'/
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

test('verify-github-configs rejects missing files and exits non-zero on invalid workspace configs', () => {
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
			join(workflowsDir, 'broken.yml'),
			'name: Broken\non: push\njobs:\n  build:\n    runs-on: ubuntu-24.04\n    steps:\n      - name: Missing action and command\n',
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
	} finally {
		rmSync(tempRoot, { recursive: true, force: true });
	}
});

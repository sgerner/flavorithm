import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import {
	isValidBranchName,
	parseCommitHeader,
	redactSecret
} from '../scripts/verify-pr-freshness.mjs';

const scriptPath = resolve('scripts/verify-pr-freshness.mjs');
const ciWorkflowPath = resolve('.github/workflows/ci.yml');
const securityWorkflowPath = resolve('.github/workflows/security.yml');
const containerWorkflowPath = resolve('.github/workflows/container.yml');
const defaultRepository = 'sgerner/flavorithm';
const testGithubToken = 'ghs_test_pr_freshness_secret_token';

type MockGitHubApiConfig = {
	mainSha?: string;
	expectedRepository?: string;
	expectedBranch?: string;
	status?: number;
	errorMessage?: string;
	objectType?: string;
	rawResponseBody?: unknown;
};

type RecordedRequest = {
	method: string;
	url: string;
	authorization: string | null;
	accept: string | null;
	apiVersion: string | null;
};

function runGit(cwd: string, args: string[]): string {
	const result = spawnSync('git', args, {
		cwd,
		encoding: 'utf8',
		env: {
			...process.env,
			GIT_AUTHOR_NAME: 'Flavorithm Test',
			GIT_AUTHOR_EMAIL: 'ci@flavorithm.test',
			GIT_COMMITTER_NAME: 'Flavorithm Test',
			GIT_COMMITTER_EMAIL: 'ci@flavorithm.test'
		}
	});
	assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
	return result.stdout.trim();
}

function createPrMergeRepo(options?: {
	advanceMainAfterMerge?: boolean;
	mergeMessageBody?: string;
}): {
	rootDir: string;
	originDir: string;
	mergeRepoDir: string;
	baseMainSha: string;
	liveMainSha: string;
	prHeadSha: string;
	mergeHeadSha: string;
} {
	const rootDir = mkdtempSync(join(tmpdir(), 'flavorithm-pr-freshness-git-'));
	const originDir = join(rootDir, 'origin');
	const mergeRepoDir = join(rootDir, 'pr-merge');

	runGit(rootDir, ['init', '--initial-branch=main', originDir]);
	writeFileSync(join(originDir, 'README.md'), '# Flavorithm\n', 'utf8');
	runGit(originDir, ['add', 'README.md']);
	runGit(originDir, ['commit', '-m', 'Initial main commit']);
	const baseMainSha = runGit(originDir, ['rev-parse', 'HEAD']);

	runGit(originDir, ['checkout', '-b', 'feature/pr-branch']);
	writeFileSync(join(originDir, 'feature.txt'), 'pull request change\n', 'utf8');
	runGit(originDir, ['add', 'feature.txt']);
	runGit(originDir, ['commit', '-m', 'Add feature change']);
	const prHeadSha = runGit(originDir, ['rev-parse', 'HEAD']);

	// Materialize synthetic refs/pull/<number>/merge style commit merging feature into baseMainSha
	runGit(rootDir, ['clone', '--quiet', originDir, mergeRepoDir]);
	runGit(mergeRepoDir, ['checkout', '-B', 'pr-merge-ref', baseMainSha]);
	const mergeMessage = options?.mergeMessageBody
		? `Merge ${prHeadSha} into ${baseMainSha}\n\n${options.mergeMessageBody}`
		: `Merge ${prHeadSha} into ${baseMainSha}`;
	runGit(mergeRepoDir, ['merge', '--no-ff', '-m', mergeMessage, prHeadSha]);
	const mergeHeadSha = runGit(mergeRepoDir, ['rev-parse', 'HEAD']);

	let liveMainSha = baseMainSha;
	if (options?.advanceMainAfterMerge) {
		runGit(originDir, ['checkout', 'main']);
		writeFileSync(join(originDir, 'competing.txt'), 'competing main merge\n', 'utf8');
		runGit(originDir, ['add', 'competing.txt']);
		runGit(originDir, ['commit', '-m', 'Advance main with competing PR']);
		liveMainSha = runGit(originDir, ['rev-parse', 'HEAD']);
	}

	return {
		rootDir,
		originDir,
		mergeRepoDir,
		baseMainSha,
		liveMainSha,
		prHeadSha,
		mergeHeadSha
	};
}

async function withMockGitHubApi<T>(
	config: MockGitHubApiConfig,
	fn: (context: { baseUrl: string; requests: RecordedRequest[] }) => Promise<T>
): Promise<T> {
	const requests: RecordedRequest[] = [];
	const expectedRepo = config.expectedRepository ?? defaultRepository;
	const expectedBranch = config.expectedBranch ?? 'main';
	const encodedBranch = expectedBranch
		.split('/')
		.map((segment) => encodeURIComponent(segment))
		.join('/');
	const expectedPath = `/repos/${expectedRepo}/git/ref/heads/${encodedBranch}`;

	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		const requestUrl = new URL(req.url ?? '/', `http://${req.headers.host}`);
		requests.push({
			method: req.method ?? 'GET',
			url: requestUrl.pathname + requestUrl.search,
			authorization: req.headers.authorization ?? null,
			accept: req.headers.accept ?? null,
			apiVersion:
				typeof req.headers['x-github-api-version'] === 'string'
					? req.headers['x-github-api-version']
					: null
		});

		if (req.method === 'GET' && requestUrl.pathname === expectedPath) {
			if (config.status && config.status !== 200) {
				res.writeHead(config.status, { 'Content-Type': 'application/json' });
				res.end(
					JSON.stringify({
						message: config.errorMessage ?? 'GitHub API error'
					})
				);
				return;
			}

			assert.equal(req.headers.authorization, `Bearer ${testGithubToken}`);
			assert.equal(req.headers.accept, 'application/vnd.github+json');
			assert.equal(req.headers['x-github-api-version'], '2022-11-28');

			res.writeHead(200, { 'Content-Type': 'application/json' });
			if (config.rawResponseBody !== undefined) {
				res.end(JSON.stringify(config.rawResponseBody));
				return;
			}
			res.end(
				JSON.stringify({
					ref: `refs/heads/${expectedBranch}`,
					object: {
						sha: config.mainSha ?? '0123456789abcdef0123456789abcdef01234567',
						type: config.objectType ?? 'commit'
					}
				})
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

async function runFreshnessCheck(options: {
	cwd: string;
	event?: unknown;
	env?: Record<string, string | undefined>;
}): Promise<{ status: number | null; stdout: string; stderr: string }> {
	const tempDir = mkdtempSync(join(tmpdir(), 'flavorithm-pr-freshness-env-'));
	const eventPath = join(tempDir, 'event.json');
	try {
		if (options.event !== undefined) {
			writeFileSync(eventPath, JSON.stringify(options.event), 'utf8');
		}
		const childEnv: NodeJS.ProcessEnv = {
			...process.env,
			GITHUB_TOKEN: testGithubToken,
			GITHUB_REPOSITORY: defaultRepository,
			GITHUB_EVENT_NAME: 'pull_request',
			GITHUB_BASE_REF: 'main',
			...(options.event !== undefined ? { GITHUB_EVENT_PATH: eventPath } : {}),
			...options.env
		};
		for (const [key, value] of Object.entries(childEnv)) {
			if (value === undefined) delete childEnv[key];
		}

		return await new Promise((resolveRun, rejectRun) => {
			const child = spawn(process.execPath, [scriptPath], {
				cwd: options.cwd,
				env: childEnv,
				stdio: ['ignore', 'pipe', 'pipe']
			});
			let stdout = '';
			let stderr = '';
			child.stdout.setEncoding('utf8');
			child.stderr.setEncoding('utf8');
			child.stdout.on('data', (chunk) => (stdout += chunk));
			child.stderr.on('data', (chunk) => (stderr += chunk));
			child.on('error', rejectRun);
			child.on('close', (status) => resolveRun({ status, stdout, stderr }));
		});
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
}

test('pr freshness check exits 0 when HEAD merges current refs/heads/main', async () => {
	const fixture = createPrMergeRepo();
	const mixedCaseRepo = 'Sgerner/Flavorithm';
	try {
		await withMockGitHubApi(
			{
				mainSha: fixture.liveMainSha.toUpperCase(),
				expectedRepository: mixedCaseRepo
			},
			async ({ baseUrl, requests }) => {
				const result = await runFreshnessCheck({
					cwd: fixture.mergeRepoDir,
					event: {
						repository: { full_name: mixedCaseRepo },
						pull_request: { base: { ref: 'main' } }
					},
					env: {
						GITHUB_REPOSITORY: undefined,
						GITHUB_BASE_REF: undefined,
						GITHUB_API_URL: baseUrl
					}
				});

				assert.equal(result.status, 0, result.stderr);
				assert.equal(result.stderr, '');
				assert.match(result.stdout, /Pull request base is fresh/);
				assert.match(result.stdout, new RegExp(fixture.baseMainSha));
				assert.equal(requests.length, 1);
				assert.equal(requests[0]?.url, `/repos/${mixedCaseRepo}/git/ref/heads/main`);
			}
		);
	} finally {
		rmSync(fixture.rootDir, { recursive: true, force: true });
	}
});

test('pr freshness check exits 1 when live refs/heads/main has advanced past HEAD first parent', async () => {
	const fixture = createPrMergeRepo({ advanceMainAfterMerge: true });
	try {
		assert.notEqual(fixture.baseMainSha, fixture.liveMainSha);
		await withMockGitHubApi({ mainSha: fixture.liveMainSha }, async ({ baseUrl, requests }) => {
			const result = await runFreshnessCheck({
				cwd: fixture.mergeRepoDir,
				env: { GITHUB_API_URL: baseUrl }
			});

			assert.equal(result.status, 1);
			assert.equal(result.stdout, '');
			assert.match(result.stderr, /is stale/);
			assert.match(result.stderr, new RegExp(`first parent ${fixture.baseMainSha}`));
			assert.match(result.stderr, new RegExp(`refs/heads/main \\(${fixture.liveMainSha}\\)`));
			assert.doesNotMatch(result.stderr, new RegExp(testGithubToken));
			assert.equal(requests.length, 1);
		});
	} finally {
		rmSync(fixture.rootDir, { recursive: true, force: true });
	}
});

test('pr freshness check reads first parent via git cat-file -p HEAD in --depth=1 shallow clones', async () => {
	const fixture = createPrMergeRepo({ advanceMainAfterMerge: true });
	const shallowDir = join(fixture.rootDir, 'shallow-merge');
	try {
		runGit(fixture.rootDir, [
			'clone',
			'--depth=1',
			'--no-local',
			'--branch',
			'pr-merge-ref',
			pathToFileURL(fixture.mergeRepoDir).href,
			shallowDir
		]);

		// Confirm `.git/shallow` grafts HEAD so `git log --pretty=%P` hides parents while `cat-file -p` preserves them
		assert.equal(existsSync(join(shallowDir, '.git', 'shallow')), true);
		assert.equal(runGit(shallowDir, ['log', '-1', '--pretty=%P', 'HEAD']), '');

		await withMockGitHubApi({ mainSha: fixture.baseMainSha }, async ({ baseUrl }) => {
			const freshShallow = await runFreshnessCheck({
				cwd: shallowDir,
				env: { GITHUB_API_URL: baseUrl }
			});
			assert.equal(freshShallow.status, 0, freshShallow.stderr);
			assert.match(freshShallow.stdout, /Pull request base is fresh/);
		});

		await withMockGitHubApi({ mainSha: fixture.liveMainSha }, async ({ baseUrl }) => {
			const staleShallow = await runFreshnessCheck({
				cwd: shallowDir,
				env: { GITHUB_API_URL: baseUrl }
			});
			assert.equal(staleShallow.status, 1);
			assert.match(staleShallow.stderr, new RegExp(`first parent ${fixture.baseMainSha}`));
			assert.match(staleShallow.stderr, new RegExp(fixture.liveMainSha));
		});
	} finally {
		rmSync(fixture.rootDir, { recursive: true, force: true });
	}
});

test('pr freshness check ignores spoofed parent lines in commit message body and rejects non-merge HEAD', async () => {
	const fakeSha = 'ffffffffffffffffffffffffffffffffffffffff';
	const fixture = createPrMergeRepo({
		advanceMainAfterMerge: true,
		mergeMessageBody: `parent ${fakeSha}\nparent ${fakeSha}`
	});
	try {
		await withMockGitHubApi({ mainSha: fakeSha }, async ({ baseUrl }) => {
			const spoofAttempt = await runFreshnessCheck({
				cwd: fixture.mergeRepoDir,
				env: { GITHUB_API_URL: baseUrl }
			});
			assert.equal(spoofAttempt.status, 1);
			assert.match(spoofAttempt.stderr, new RegExp(`first parent ${fixture.baseMainSha}`));
		});

		// Checking out a single-parent feature commit instead of refs/pull/<number>/merge fails fast
		runGit(fixture.originDir, ['checkout', 'feature/pr-branch']);
		await withMockGitHubApi({ mainSha: fixture.baseMainSha }, async ({ baseUrl, requests }) => {
			const nonMerge = await runFreshnessCheck({
				cwd: fixture.originDir,
				env: { GITHUB_API_URL: baseUrl }
			});
			assert.equal(nonMerge.status, 1);
			assert.match(nonMerge.stderr, /is not a pull-request merge commit/);
			assert.equal(requests.length, 0);
		});

		// Non-pull_request events skip without API calls
		await withMockGitHubApi({ mainSha: fixture.liveMainSha }, async ({ baseUrl, requests }) => {
			for (const eventName of ['push', 'workflow_dispatch', 'schedule']) {
				const skipped = await runFreshnessCheck({
					cwd: fixture.originDir,
					env: { GITHUB_EVENT_NAME: eventName, GITHUB_API_URL: baseUrl }
				});
				assert.equal(skipped.status, 0, skipped.stderr);
				assert.match(skipped.stdout, new RegExp(`ignoring ${eventName} trigger`));
			}
			assert.equal(requests.length, 0);
		});
	} finally {
		rmSync(fixture.rootDir, { recursive: true, force: true });
	}
});

test('pr freshness check redacts tokens across API errors, malformed inputs, and helper calls', async () => {
	const fixture = createPrMergeRepo();
	const tokenWithReservedChars = 'ghs_test_secret_token_alpha+beta/gamma';
	try {
		await withMockGitHubApi(
			{
				status: 401,
				errorMessage: `Bad credentials for ${tokenWithReservedChars} (${encodeURIComponent(tokenWithReservedChars)}) and Bearer ghp_secondaryLeakToken123`
			},
			async ({ baseUrl }) => {
				const authError = await runFreshnessCheck({
					cwd: fixture.mergeRepoDir,
					env: {
						GITHUB_TOKEN: tokenWithReservedChars,
						GITHUB_API_URL: baseUrl
					}
				});

				assert.equal(authError.status, 1);
				assert.equal(authError.stdout, '');
				assert.match(
					authError.stderr,
					/GitHub ref request for refs\/heads\/main failed \(401\): Bad credentials for \[redacted\] \(\[redacted\]\) and Bearer \[redacted\]/
				);
				assert.doesNotMatch(authError.stderr, /ghs_test_secret_token/);
				assert.doesNotMatch(authError.stderr, /ghp_secondaryLeakToken123/);
			}
		);

		await withMockGitHubApi(
			{
				mainSha: fixture.baseMainSha,
				objectType: 'tag'
			},
			async ({ baseUrl }) => {
				const tagRefError = await runFreshnessCheck({
					cwd: fixture.mergeRepoDir,
					env: { GITHUB_API_URL: baseUrl }
				});
				assert.equal(tagRefError.status, 1);
				assert.match(tagRefError.stderr, /resolved to tag, expected commit/);
				assert.doesNotMatch(tagRefError.stderr, new RegExp(testGithubToken));
			}
		);

		const credentialedUrlError = await runFreshnessCheck({
			cwd: fixture.mergeRepoDir,
			env: {
				GITHUB_API_URL: `http://x-access-token:${testGithubToken}@127.0.0.1:9`
			}
		});
		assert.equal(credentialedUrlError.status, 1);
		assert.match(credentialedUrlError.stderr, /GITHUB_API_URL must not embed credentials/);
		assert.doesNotMatch(credentialedUrlError.stderr, new RegExp(testGithubToken));

		const missingToken = await runFreshnessCheck({
			cwd: fixture.mergeRepoDir,
			env: { GITHUB_TOKEN: '' }
		});
		assert.equal(missingToken.status, 1);
		assert.match(missingToken.stderr, /GITHUB_TOKEN is required/);

		const invalidRepo = await runFreshnessCheck({
			cwd: fixture.mergeRepoDir,
			env: { GITHUB_REPOSITORY: '../invalid' }
		});
		assert.equal(invalidRepo.status, 1);
		assert.match(invalidRepo.stderr, /GITHUB_REPOSITORY must be set in owner\/repo format/);

		const invalidBranch = await runFreshnessCheck({
			cwd: fixture.mergeRepoDir,
			env: { GITHUB_BASE_REF: 'main..evil' }
		});
		assert.equal(invalidBranch.status, 1);
		assert.match(invalidBranch.stderr, /Target base branch name is invalid/);
	} finally {
		rmSync(fixture.rootDir, { recursive: true, force: true });
	}

	assert.equal(
		redactSecret(
			`Header Authorization: Bearer custom-secret and pat github_pat_11ABCDEF0123456789`,
			'custom-secret'
		),
		'Header Authorization: Bearer [redacted] and pat [redacted]'
	);
	assert.equal(isValidBranchName('main'), true);
	assert.equal(isValidBranchName('release/1.0'), true);
	assert.equal(isValidBranchName('../main'), false);
	assert.equal(isValidBranchName('main.lock'), false);
	assert.deepEqual(
		parseCommitHeader(
			`tree ${'a'.repeat(40)}\r\nparent ${'b'.repeat(40)}\r\nparent ${'c'.repeat(40)}\r\n\r\nparent ${'d'.repeat(40)}\r\n`
		),
		{
			tree: 'a'.repeat(40),
			parents: ['b'.repeat(40), 'c'.repeat(40)]
		}
	);
});

test('CI, Security, and Publish container workflows isolate concurrency by event and gate stale or non-push runs', () => {
	const ciWorkflow = readFileSync(ciWorkflowPath, 'utf8');
	const securityWorkflow = readFileSync(securityWorkflowPath, 'utf8');
	const containerWorkflow = readFileSync(containerWorkflowPath, 'utf8');

	// CI keeps single verify job, read-only contents permission, persist-credentials: false, event-scoped concurrency, and runs verify-pr-freshness.mjs before npm ci
	assert.match(ciWorkflow, /permissions:\s*\n\s*contents:\s*read/);
	assert.doesNotMatch(ciWorkflow, /statuses:\s*write|pull-requests:\s*write/);
	assert.match(
		ciWorkflow,
		/group:\s*ci-\$\{\{\s*github\.event_name\s*\}\}-\$\{\{\s*github\.event\.pull_request\.number\s*\|\|\s*github\.run_id\s*\}\}/
	);
	assert.match(
		ciWorkflow,
		/cancel-in-progress:\s*\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}/
	);
	assert.match(ciWorkflow, /persist-credentials:\s*false/);

	const freshnessIndex = ciWorkflow.indexOf('run: node scripts/verify-pr-freshness.mjs');
	const installIndex = ciWorkflow.indexOf('run: npm ci');
	const testIndex = ciWorkflow.indexOf('run: npm test');
	assert.ok(freshnessIndex > 0, 'ci.yml must run scripts/verify-pr-freshness.mjs');
	assert.ok(
		freshnessIndex < installIndex && installIndex < testIndex,
		'ci.yml must verify PR freshness before installing dependencies, building, and testing'
	);
	assert.match(
		ciWorkflow,
		/- name: Verify pull request base freshness\s+if:\s*github\.event_name == 'pull_request'\s+env:\s+GITHUB_TOKEN:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}\s+run:\s*node scripts\/verify-pr-freshness\.mjs/
	);

	// Security workflow isolates concurrency keys by github.event_name
	assert.match(
		securityWorkflow,
		/group:\s*security-\$\{\{\s*github\.event_name\s*\}\}-\$\{\{\s*github\.event\.pull_request\.number\s*\|\|\s*github\.run_id\s*\}\}/
	);
	assert.match(
		securityWorkflow,
		/cancel-in-progress:\s*\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}/
	);

	// Publish container gate job skips non-push workflow_run completions up front
	assert.match(
		containerWorkflow,
		/gate:\s+if:\s*>-[\s\S]*?github\.event\.workflow_run\.event == 'push'[\s\S]*?runs-on:\s*ubuntu-24\.04/
	);
});

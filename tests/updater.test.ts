import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { isSeq, parseDocument } from 'yaml';

const updaterScriptPath = resolve('deploy/skynet/update.sh');
const updaterEntrypointPath = resolve('deploy/skynet/updater-entrypoint.sh');
const updaterDockerfilePath = resolve('deploy/skynet/Dockerfile.updater');
const realComposePath = resolve('compose.yml');
const realOverridePath = resolve('deploy/skynet/compose.override.yml');
const envExamplePath = resolve('.env.example');
const dockerDeploymentDocPath = resolve('docs/docker-deployment.md');
const dependabotPath = resolve('.github/dependabot.yml');

interface WorkflowRunFixture {
	id?: number;
	name?: string;
	path?: string;
	head_sha?: string;
	head_branch?: string | null;
	event?: string;
	status?: string;
	conclusion?: string | null;
	run_number?: unknown;
	run_attempt?: unknown;
	head_repository?: {
		full_name?: string | null;
		fork?: boolean;
	} | null;
}

interface WorkflowRunsMockConfig {
	pages?: WorkflowRunFixture[][];
	statusCode?: number;
	rawBody?: unknown;
	totalCount?: number;
}

function makeWorkflowRun(
	sha: string,
	workflow: 'CI' | 'Security',
	overrides: Partial<WorkflowRunFixture> = {}
): WorkflowRunFixture {
	return {
		id: workflow === 'CI' ? 1001 : 2001,
		name: workflow,
		path: workflow === 'CI' ? '.github/workflows/ci.yml' : '.github/workflows/security.yml',
		head_sha: sha.toLowerCase(),
		head_branch: 'main',
		event: 'push',
		status: 'completed',
		conclusion: 'success',
		run_number: 1,
		run_attempt: 1,
		head_repository: {
			full_name: 'sgerner/flavorithm',
			fork: false
		},
		...overrides
	};
}

interface RecordedRequest {
	method: string;
	url: string;
	authorization: string | undefined;
}

interface DeployedState {
	sha: string;
	image: string;
}

interface Harness {
	rootDir: string;
	bareRepoDir: string;
	workRepoDir: string;
	appDir: string;
	stateDir: string;
	tmpRuntimeBaseDir: string;
	runtimeScriptPath: string;
	binDir: string;
	dockerStateFile: string;
	dockerLogFile: string;
	requests: RecordedRequest[];
	setWorkflowRuns: (sha: string, config: WorkflowRunFixture[] | WorkflowRunsMockConfig) => void;
	passWorkflowGates: (sha: string, branch?: string) => void;
	commitAndPush: (files: Record<string, string>, message: string) => string;
	readDeployedState: () => DeployedState;
	writeDeployedState: (sha: string, image: string) => void;
	readDockerState: () => DockerSimState;
	writeDockerState: (patch: Partial<DockerSimState>) => void;
	readDockerLog: () => string[];
	clearDockerLog: () => void;
	runUpdater: (options?: {
		env?: Record<string, string | undefined>;
		useIsolatedTools?: boolean;
		omitTools?: ReadonlyArray<'git' | 'docker' | 'curl' | 'jq'>;
		omitRuntimeScriptEnv?: boolean;
	}) => Promise<{ code: number | null; stdout: string; stderr: string }>;
	cleanup: () => Promise<void>;
}

interface ContainerInspectSnapshot {
	status: string;
	health?: string | null;
}

interface DockerSimState {
	containerImage: string;
	containerStatus: string;
	containerHealth: string;
	containerLogs: string;
	inspectSequence?: ContainerInspectSnapshot[];
	inspectIndex?: number;
	tags: Record<string, string>;
	imageHealthMap: Record<string, string>;
	imageStatusMap?: Record<string, string>;
	imageLogsMap?: Record<string, string>;
	imageInspectSequenceMap?: Record<string, ContainerInspectSnapshot[]>;
	nextBuildImage: string;
	failBuild: boolean;
	failBuildCount?: number;
	failBuildStderr?: string;
	failBuildExitCode?: number;
	failUpCount: number;
	failRollbackHealthCount: number;
	failRollbackTag: boolean;
	failLogs?: boolean;
}

function git(cwd: string, args: string[]) {
	const res = spawnSync('git', args, {
		cwd,
		encoding: 'utf8',
		env: {
			...process.env,
			GIT_AUTHOR_NAME: 'Test Author',
			GIT_AUTHOR_EMAIL: 'author@flavorithm.test',
			GIT_COMMITTER_NAME: 'Test Author',
			GIT_COMMITTER_EMAIL: 'author@flavorithm.test'
		}
	});
	assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
	return res.stdout.trim();
}

function findCommand(name: string): string {
	const res = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' });
	assert.equal(res.status, 0, `Missing required host tool: ${name}`);
	return res.stdout.trim();
}

async function createHarness(): Promise<Harness> {
	const rootDir = mkdtempSync(join(tmpdir(), 'flavorithm-updater-test-'));
	const bareRepoDir = join(rootDir, 'origin.git');
	const workRepoDir = join(rootDir, 'work');
	const appDir = join(rootDir, 'app');
	const stateDir = join(rootDir, 'state');
	const tmpRuntimeBaseDir = join(rootDir, 'tmp-base');
	const runtimeScriptPath = join(rootDir, 'runtime-dir', 'update.sh');
	const binDir = join(rootDir, 'bin');
	const dockerStateFile = join(rootDir, 'docker-state.json');
	const dockerLogFile = join(rootDir, 'docker-commands.log');

	mkdirSync(bareRepoDir, { recursive: true });
	mkdirSync(workRepoDir, { recursive: true });
	mkdirSync(stateDir, { recursive: true });
	mkdirSync(tmpRuntimeBaseDir, { recursive: true });
	chmodSync(tmpRuntimeBaseDir, 0o777);
	mkdirSync(binDir, { recursive: true });

	git(bareRepoDir, ['init', '--bare', '--initial-branch=main']);
	git(workRepoDir, ['init', '--initial-branch=main']);

	mkdirSync(join(workRepoDir, 'deploy', 'skynet'), { recursive: true });
	copyFileSync(realComposePath, join(workRepoDir, 'compose.yml'));
	copyFileSync(realOverridePath, join(workRepoDir, 'deploy', 'skynet', 'compose.override.yml'));
	copyFileSync(updaterDockerfilePath, join(workRepoDir, 'deploy', 'skynet', 'Dockerfile.updater'));
	copyFileSync(
		updaterEntrypointPath,
		join(workRepoDir, 'deploy', 'skynet', 'updater-entrypoint.sh')
	);
	chmodSync(join(workRepoDir, 'deploy', 'skynet', 'updater-entrypoint.sh'), 0o755);
	copyFileSync(updaterScriptPath, join(workRepoDir, 'deploy', 'skynet', 'update.sh'));
	chmodSync(join(workRepoDir, 'deploy', 'skynet', 'update.sh'), 0o755);
	writeFileSync(join(workRepoDir, 'version.txt'), 'v1\n');

	git(workRepoDir, ['add', '.']);
	git(workRepoDir, ['commit', '-m', 'Initial healthy release']);
	const initialSha = git(workRepoDir, ['rev-parse', 'HEAD']);
	git(workRepoDir, ['push', bareRepoDir, 'HEAD:refs/heads/main']);

	git(rootDir, ['clone', bareRepoDir, appDir]);
	writeFileSync(join(appDir, '.env'), 'ORIGIN=https://eat.flavorithm.test\n');

	const initialImage = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
	writeFileSync(join(stateDir, 'deployed-state'), `${initialSha}\n${initialImage}\n`);

	const initialDockerState: DockerSimState = {
		containerImage: initialImage,
		containerStatus: 'running',
		containerHealth: 'healthy',
		containerLogs: '',
		tags: {
			'flavorithm:local': initialImage,
			'flavorithm:rollback': initialImage
		},
		imageHealthMap: {
			[initialImage]: 'healthy'
		},
		imageStatusMap: {},
		imageLogsMap: {},
		imageInspectSequenceMap: {},
		nextBuildImage: 'sha256:2222222222222222222222222222222222222222222222222222222222222222',
		failBuild: false,
		failUpCount: 0,
		failRollbackHealthCount: 0,
		failRollbackTag: false,
		failLogs: false
	};
	writeFileSync(dockerStateFile, JSON.stringify(initialDockerState, null, 2));
	writeFileSync(dockerLogFile, '');

	const mockDockerMjs = join(binDir, 'mock-docker.mjs');
	writeFileSync(
		mockDockerMjs,
		`import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const statePath = process.env.MOCK_DOCKER_STATE_FILE;
const logPath = process.env.MOCK_DOCKER_LOG_FILE;
const appDir = process.env.FLAVORITHM_UPDATE_APP_DIR;
const args = process.argv.slice(2);
const state = JSON.parse(readFileSync(statePath, 'utf8'));

let appHead = '';
try {
	const headContent = readFileSync(join(appDir, '.git', 'HEAD'), 'utf8').trim();
	appHead = headContent.startsWith('ref: ')
		? readFileSync(join(appDir, '.git', headContent.slice(5)), 'utf8').trim()
		: headContent;
} catch {}

appendFileSync(logPath, JSON.stringify({ args, appHead }) + '\\n');

function saveState() {
	writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function validateComposeFiles(composePaths) {
	if (composePaths.length === 0) return false;
	for (const file of composePaths) {
		if (!existsSync(file)) return false;
		const content = readFileSync(file, 'utf8');
		if (
			content.includes('INVALID_COMPOSE_SYNTAX') ||
			!content.includes('services:') ||
			content.includes(':\\n\\t')
		) {
			return false;
		}
	}
	const envPath = join(dirname(composePaths[0]), '.env');
	return existsSync(envPath);
}

if (args[0] === 'inspect') {
	const fmtIdx = args.indexOf('--format');
	const fmt = fmtIdx >= 0 ? args[fmtIdx + 1] : '';
	if (state.containerStatus === 'missing') {
		process.exit(1);
	}
	if (fmt.includes('.Image')) {
		process.stdout.write(state.containerImage + '\\n');
		process.exit(0);
	}
	let status = state.containerStatus ?? 'running';
	let health = state.containerHealth ?? '';
	if (
		state.containerImage === state.tags['flavorithm:rollback'] &&
		state.failRollbackHealthCount > 0
	) {
		state.failRollbackHealthCount -= 1;
		saveState();
		status = 'running';
		health = 'unhealthy';
	} else if (Array.isArray(state.inspectSequence) && state.inspectSequence.length > 0) {
		const idx = Math.min(state.inspectIndex ?? 0, state.inspectSequence.length - 1);
		const snap = state.inspectSequence[idx];
		state.inspectIndex = (state.inspectIndex ?? 0) + 1;
		saveState();
		if (snap.status === 'missing') {
			process.exit(1);
		}
		status = snap.status;
		health = snap.health ?? '';
	}
	if (fmt === '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}') {
		process.stdout.write(status + '|' + health + '\\n');
		process.exit(0);
	}
	if (fmt.includes('.State.Health')) {
		process.stdout.write((health || status) + '\\n');
		process.exit(0);
	}
	if (fmt.includes('.State.Status')) {
		process.stdout.write(status + '\\n');
		process.exit(0);
	}
	process.exit(1);
}

if (args[0] === 'logs') {
	const container = args[args.length - 1];
	if (container !== 'flavorithm' || state.failLogs || state.containerStatus === 'missing') {
		if (state.containerLogs) {
			process.stderr.write(state.containerLogs);
		} else {
			process.stderr.write('Error response from daemon: No such container: ' + container + '\\n');
		}
		process.exit(1);
	}
	const tailIdx = args.indexOf('--tail');
	const tailCount = tailIdx >= 0 ? Number(args[tailIdx + 1]) : NaN;
	let output = state.containerLogs ?? '';
	if (Number.isInteger(tailCount) && tailCount >= 0 && output) {
		const hasTrailingNewline = output.endsWith('\\n');
		const lines = hasTrailingNewline ? output.slice(0, -1).split('\\n') : output.split('\\n');
		const sliced = tailCount === 0 ? [] : lines.slice(-tailCount);
		output = sliced.join('\\n') + (hasTrailingNewline && sliced.length > 0 ? '\\n' : '');
	}
	if (output) {
		process.stderr.write(output);
	}
	process.exit(0);
}

if (args[0] === 'tag') {
	const [, src, dst] = args;
	if (dst === 'flavorithm:rollback' && state.failRollbackTag) {
		process.stderr.write('simulated rollback tag failure\\n');
		process.exit(1);
	}
	const resolved = state.tags[src] || src;
	if (!resolved || (!resolved.startsWith('sha256:') && !state.tags[src])) {
		process.stderr.write('No such image: ' + src + '\\n');
		process.exit(1);
	}
	state.tags[dst] = resolved;
	saveState();
	process.exit(0);
}

if (args[0] === 'compose') {
	const composeFiles = [];
	for (let i = 1; i < args.length; i += 1) {
		if (args[i] === '-f' && args[i + 1]) {
			composeFiles.push(args[i + 1]);
			i += 1;
		}
	}
	if (!validateComposeFiles(composeFiles)) {
		process.stderr.write('invalid compose configuration\\n');
		process.exit(1);
	}
	if (args.includes('config')) {
		process.exit(0);
	}
	if (args.includes('build')) {
		const buildStderr =
			typeof state.failBuildStderr === 'string' ? state.failBuildStderr : 'docker build failed\\n';
		const buildExitCode =
			typeof state.failBuildExitCode === 'number' ? state.failBuildExitCode : 1;
		if (state.failBuild) {
			process.stderr.write(buildStderr);
			process.exit(buildExitCode);
		}
		if (state.failBuildCount > 0) {
			state.failBuildCount -= 1;
			saveState();
			process.stderr.write(buildStderr);
			process.exit(buildExitCode);
		}
		state.tags['flavorithm:local'] = state.nextBuildImage;
		saveState();
		process.exit(0);
	}
	if (args.includes('up')) {
		if (state.failUpCount > 0) {
			state.failUpCount -= 1;
			saveState();
			process.stderr.write('docker compose up failed\\n');
			process.exit(1);
		}
		const localImage = state.tags['flavorithm:local'];
		if (!localImage) {
			process.stderr.write('missing flavorithm:local\\n');
			process.exit(1);
		}
		state.containerImage = localImage;
		state.containerStatus =
			(state.imageStatusMap && state.imageStatusMap[localImage]) || 'running';
		state.containerHealth =
			state.imageHealthMap[localImage] !== undefined
				? state.imageHealthMap[localImage]
				: 'healthy';
		if (state.imageLogsMap && Object.prototype.hasOwnProperty.call(state.imageLogsMap, localImage)) {
			state.containerLogs = state.imageLogsMap[localImage];
		}
		state.inspectSequence =
			state.imageInspectSequenceMap && state.imageInspectSequenceMap[localImage]
				? state.imageInspectSequenceMap[localImage]
				: undefined;
		state.inspectIndex = 0;
		saveState();
		process.exit(0);
	}
}

process.stderr.write('Unsupported mock docker command: ' + args.join(' ') + '\\n');
process.exit(1);
`
	);

	const mockDockerSh = join(binDir, 'docker');
	writeFileSync(mockDockerSh, `#!/bin/sh\nexec "${process.execPath}" "${mockDockerMjs}" "$@"\n`);
	chmodSync(mockDockerSh, 0o755);

	const requests: RecordedRequest[] = [];
	const workflowRunsBySha = new Map<string, WorkflowRunsMockConfig>();

	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		const url = req.url ?? '';
		requests.push({
			method: req.method ?? 'GET',
			url,
			authorization:
				typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined
		});

		const parsedUrl = new URL(url, 'http://127.0.0.1');
		const runsMatch = parsedUrl.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/actions\/runs$/);
		if (runsMatch) {
			const sha = (parsedUrl.searchParams.get('head_sha') ?? '').toLowerCase();
			const configured = workflowRunsBySha.get(sha);
			if (!configured) {
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end(JSON.stringify({ total_count: 0, workflow_runs: [] }));
				return;
			}
			const statusCode = configured.statusCode ?? 200;
			if (statusCode !== 200) {
				res.writeHead(statusCode, { 'content-type': 'application/json' });
				res.end(JSON.stringify({ message: 'GitHub API error' }));
				return;
			}
			if (configured.rawBody !== undefined) {
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end(
					typeof configured.rawBody === 'string'
						? configured.rawBody
						: JSON.stringify(configured.rawBody)
				);
				return;
			}
			const pages = configured.pages ?? [[]];
			const pageNumber = Number(parsedUrl.searchParams.get('page') ?? '1');
			const pageRuns = pageNumber >= 1 ? (pages[pageNumber - 1] ?? []) : [];
			const totalCount = configured.totalCount ?? pages.reduce((sum, page) => sum + page.length, 0);
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(
				JSON.stringify({
					total_count: totalCount,
					workflow_runs: pageRuns
				})
			);
			return;
		}

		res.writeHead(404, { 'content-type': 'application/json' });
		res.end(JSON.stringify({ message: 'Not Found' }));
	});

	await new Promise<void>((resolveListen) => {
		server.listen(0, '127.0.0.1', () => resolveListen());
	});
	server.unref();
	const address = server.address();
	assert.ok(address && typeof address === 'object');
	const apiBaseUrl = `http://127.0.0.1:${address.port}`;

	function setWorkflowRuns(sha: string, config: WorkflowRunFixture[] | WorkflowRunsMockConfig) {
		const normalizedSha = sha.toLowerCase();
		if (Array.isArray(config)) {
			workflowRunsBySha.set(normalizedSha, { pages: [config], statusCode: 200 });
		} else {
			workflowRunsBySha.set(normalizedSha, config);
		}
	}

	function passWorkflowGates(sha: string, branch = 'main') {
		setWorkflowRuns(sha, [
			makeWorkflowRun(sha, 'CI', { head_branch: branch }),
			makeWorkflowRun(sha, 'Security', { head_branch: branch })
		]);
	}

	function commitAndPush(files: Record<string, string>, message: string): string {
		for (const [relPath, content] of Object.entries(files)) {
			const fullPath = join(workRepoDir, relPath);
			mkdirSync(dirname(fullPath), { recursive: true });
			writeFileSync(fullPath, content);
		}
		git(workRepoDir, ['add', '.']);
		git(workRepoDir, ['commit', '-m', message]);
		const sha = git(workRepoDir, ['rev-parse', 'HEAD']);
		git(workRepoDir, ['push', bareRepoDir, 'HEAD:refs/heads/main']);
		return sha;
	}

	function readDeployedState(): DeployedState {
		const raw = readFileSync(join(stateDir, 'deployed-state'), 'utf8').split(/\r?\n/);
		return {
			sha: (raw[0] ?? '').trim(),
			image: (raw[1] ?? '').trim()
		};
	}

	function writeDeployedState(sha: string, image: string) {
		writeFileSync(join(stateDir, 'deployed-state'), `${sha}\n${image}\n`);
	}

	function readDockerState(): DockerSimState {
		return JSON.parse(readFileSync(dockerStateFile, 'utf8')) as DockerSimState;
	}

	function writeDockerState(patch: Partial<DockerSimState>) {
		const next = { ...readDockerState(), ...patch };
		writeFileSync(dockerStateFile, JSON.stringify(next, null, 2));
	}

	function readDockerLog(): string[] {
		const raw = readFileSync(dockerLogFile, 'utf8').trim();
		if (!raw) return [];
		return raw.split('\n');
	}

	function clearDockerLog() {
		writeFileSync(dockerLogFile, '');
	}

	async function runUpdater(options?: {
		env?: Record<string, string | undefined>;
		useIsolatedTools?: boolean;
		omitTools?: ReadonlyArray<'git' | 'docker' | 'curl' | 'jq'>;
		omitRuntimeScriptEnv?: boolean;
	}) {
		let pathEnv = `${binDir}:${process.env.PATH ?? ''}`;
		let isolatedDir: string | undefined;
		const omittedTools = new Set(options?.omitTools ?? []);
		if (options?.useIsolatedTools || omittedTools.size > 0) {
			isolatedDir = mkdtempSync(join(rootDir, 'isolated-bin-'));
			for (const cmd of [
				'sh',
				'mkdir',
				'mktemp',
				'dirname',
				'cp',
				'ln',
				'chmod',
				'mv',
				'rm',
				'cat',
				'tr',
				'awk',
				'cmp',
				'sleep',
				'timeout',
				'base64',
				'git',
				'curl',
				'jq'
			] as const) {
				if ((cmd === 'git' || cmd === 'curl' || cmd === 'jq') && omittedTools.has(cmd)) {
					continue;
				}
				symlinkSync(findCommand(cmd), join(isolatedDir, cmd));
			}
			if (!omittedTools.has('docker')) {
				symlinkSync(mockDockerSh, join(isolatedDir, 'docker'));
			}
			const poisonApk = join(isolatedDir, 'apk');
			writeFileSync(
				poisonApk,
				`#!/bin/sh\nprintf '%s\\n' "unexpected apk invocation: $*" >&2\nexit 99\n`
			);
			chmodSync(poisonApk, 0o755);
			pathEnv = isolatedDir;
		}

		const repoUrl =
			options?.env && 'FLAVORITHM_UPDATE_REPO_URL' in options.env
				? (options.env.FLAVORITHM_UPDATE_REPO_URL ?? '')
				: 'https://github.com/sgerner/flavorithm.git';

		const mergedEnv: NodeJS.ProcessEnv = {
			...process.env,
			PATH: pathEnv,
			TMPDIR: tmpRuntimeBaseDir,
			MOCK_DOCKER_STATE_FILE: dockerStateFile,
			MOCK_DOCKER_LOG_FILE: dockerLogFile,
			FLAVORITHM_UPDATE_INTERVAL_SECONDS: '0',
			FLAVORITHM_UPDATE_COMMAND_TIMEOUT_SECONDS: '15',
			FLAVORITHM_UPDATE_BRANCH: 'main',
			FLAVORITHM_UPDATE_REPO_URL: repoUrl,
			FLAVORITHM_GITHUB_API_URL: apiBaseUrl,
			FLAVORITHM_UPDATE_APP_DIR: appDir,
			FLAVORITHM_UPDATE_STATE_DIR: stateDir,
			FLAVORITHM_UPDATER_RUNTIME_SCRIPT: runtimeScriptPath,
			FLAVORITHM_HEALTH_MAX_ATTEMPTS: '2',
			FLAVORITHM_HEALTH_INTERVAL_SECONDS: '0',
			FLAVORITHM_UPDATE_MAX_POLLS: '1',
			GIT_CONFIG_COUNT: '2',
			GIT_CONFIG_KEY_0: `url.${bareRepoDir}.insteadOf`,
			GIT_CONFIG_VALUE_0: 'https://github.com/sgerner/flavorithm.git',
			GIT_CONFIG_KEY_1: `url.${bareRepoDir}.insteadOf`,
			GIT_CONFIG_VALUE_1: 'git@github.com:sgerner/flavorithm.git',
			...options?.env
		};
		if (options?.omitRuntimeScriptEnv) {
			delete mergedEnv.FLAVORITHM_UPDATER_RUNTIME_SCRIPT;
		}

		return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveRun) => {
			const child = spawn('/bin/sh', [join(appDir, 'deploy', 'skynet', 'update.sh')], {
				cwd: appDir,
				env: mergedEnv
			});
			let stdout = '';
			let stderr = '';
			child.stdout.on('data', (chunk: Buffer) => {
				stdout += chunk.toString('utf8');
			});
			child.stderr.on('data', (chunk: Buffer) => {
				stderr += chunk.toString('utf8');
			});
			child.on('close', (code) => {
				if (isolatedDir) {
					rmSync(isolatedDir, { recursive: true, force: true });
				}
				resolveRun({ code, stdout, stderr });
			});
		});
	}

	async function cleanup() {
		await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
		rmSync(rootDir, { recursive: true, force: true });
	}

	return {
		rootDir,
		bareRepoDir,
		workRepoDir,
		appDir,
		stateDir,
		tmpRuntimeBaseDir,
		runtimeScriptPath,
		binDir,
		dockerStateFile,
		dockerLogFile,
		requests,
		setWorkflowRuns,
		passWorkflowGates,
		commitAndPush,
		readDeployedState,
		writeDeployedState,
		readDockerState,
		writeDockerState,
		readDockerLog,
		clearDockerLog,
		runUpdater,
		cleanup
	};
}

test('creates 0700 mktemp -d runtime copy by default without live apk installs, skips GitHub API on deployed/failed SHA, and migrates legacy deployed-sha', async () => {
	const h = await createHarness();
	try {
		const upToDate = await h.runUpdater({ useIsolatedTools: true, omitRuntimeScriptEnv: true });
		assert.equal(upToDate.code, 0, upToDate.stderr);

		const tmpEntries = readdirSync(h.tmpRuntimeBaseDir);
		assert.equal(
			tmpEntries.includes('flavorithm-update.sh'),
			false,
			'Must not create predictable /tmp/flavorithm-update.sh'
		);
		const runtimeDirs = tmpEntries.filter((name) => name.startsWith('flavorithm-updater.'));
		assert.equal(runtimeDirs.length, 1, 'Expected one mktemp -d runtime directory');
		const createdRuntimeDir = join(h.tmpRuntimeBaseDir, runtimeDirs[0]);
		assert.equal(
			statSync(createdRuntimeDir).mode & 0o777,
			0o700,
			'Runtime directory must have mode 0700'
		);
		const createdScript = join(createdRuntimeDir, 'update.sh');
		assert.ok(existsSync(createdScript), 'Expected update.sh inside mktemp -d directory');
		assert.equal(statSync(createdScript).mode & 0o777, 0o700, 'Runtime script must have mode 0700');
		assert.deepEqual(
			readdirSync(createdRuntimeDir),
			['update.sh'],
			'Must not leave temporary staging files behind'
		);

		assert.doesNotMatch(upToDate.stderr, /unexpected apk invocation/);
		assert.match(upToDate.stdout, /No update detected/);
		assert.equal(
			h.requests.length,
			0,
			'Should not call GitHub API when remote_sha == deployed_sha'
		);

		const failedSha = h.commitAndPush({ 'version.txt': 'broken\n' }, 'Previously failed commit');
		writeFileSync(join(h.stateDir, 'failed-sha'), `${failedSha}\n`);
		const skippedFailed = await h.runUpdater();
		assert.equal(skippedFailed.code, 0, skippedFailed.stderr);
		assert.match(skippedFailed.stdout, /Skipping previously failed commit/);
		assert.equal(h.requests.length, 0, 'Should not call GitHub API when remote_sha == failed-sha');

		// Legacy deployment upgrade: seeds atomic deployed-state from legacy deployed-sha only when container is healthy
		rmSync(join(h.stateDir, 'deployed-state'), { force: true });
		rmSync(join(h.stateDir, 'failed-sha'), { force: true });
		writeFileSync(join(h.stateDir, 'deployed-sha'), `${failedSha}\n`);
		git(h.appDir, ['fetch', '--no-tags', h.bareRepoDir, failedSha]);
		git(h.appDir, ['checkout', '--force', failedSha]);
		h.writeDockerState({ containerHealth: 'unhealthy' });
		await h.runUpdater();
		assert.equal(
			existsSync(join(h.stateDir, 'deployed-state')),
			false,
			'Must never seed deployed-state image from an unhealthy container'
		);

		h.writeDockerState({ containerHealth: 'healthy' });
		await h.runUpdater();
		assert.deepEqual(h.readDeployedState(), {
			sha: failedSha,
			image: h.readDockerState().containerImage
		});
		assert.equal(existsSync(join(h.stateDir, 'deployed-sha')), false);
	} finally {
		await h.cleanup();
	}
});

test('validates GitHub repo URLs and 40-char SHAs and supports optional FLAVORITHM_GITHUB_TOKEN', async () => {
	const h = await createHarness();
	try {
		const nextSha = h.commitAndPush({ 'version.txt': 'v2\n' }, 'Candidate commit');

		for (const badUrl of [
			'https://gitlab.com/sgerner/flavorithm.git',
			'https://github.com/sgerner/flavorithm/extra',
			'https://github.com/sgerner/flavorithm?check_name=none',
			'https://github.com/sgerner/..',
			'https://github.com/-bad/flavorithm.git'
		]) {
			const res = await h.runUpdater({ env: { FLAVORITHM_UPDATE_REPO_URL: badUrl } });
			assert.equal(res.code, 0);
			assert.match(res.stdout, /Invalid GitHub repository URL/);
		}
		assert.equal(h.requests.length, 0);

		// Simulate malformed non-40-hex output from git ls-remote via branch with no ref
		const missingBranch = await h.runUpdater({
			env: { FLAVORITHM_UPDATE_BRANCH: 'nonexistent-branch' }
		});
		assert.equal(missingBranch.code, 0);
		assert.match(missingBranch.stdout, /Could not resolve a valid 40-character SHA/);
		assert.equal(h.requests.length, 0);

		// Verify SSH repo URL parsing + optional FLAVORITHM_GITHUB_TOKEN header forwarding
		h.passWorkflowGates(nextSha);
		const sshDeploy = await h.runUpdater({
			env: {
				FLAVORITHM_UPDATE_REPO_URL: 'git@github.com:sgerner/flavorithm.git',
				FLAVORITHM_GITHUB_TOKEN: 'ghp_secretTestToken123'
			}
		});
		assert.equal(sshDeploy.code, 0, sshDeploy.stderr);
		assert.match(sshDeploy.stdout, /Flavorithm updated successfully/);
		assert.doesNotMatch(sshDeploy.stdout + sshDeploy.stderr, /ghp_secretTestToken123/);
		assert.equal(h.requests.length, 1);
		assert.equal(
			h.requests[0].url,
			`/repos/sgerner/flavorithm/actions/runs?head_sha=${nextSha}&event=push&branch=main&per_page=100&page=1`
		);
		assert.equal(h.requests[0].authorization, 'Bearer ghp_secretTestToken123');

		// Verify URI encoding of FLAVORITHM_UPDATE_BRANCH and custom workflow paths under isolated POSIX + curl + jq tools
		const customBranch = 'release/2026+hotfix';
		writeFileSync(join(h.workRepoDir, 'version.txt'), 'v3-branch\n');
		git(h.workRepoDir, ['add', 'version.txt']);
		git(h.workRepoDir, ['commit', '-m', 'Custom branch release']);
		const branchSha = git(h.workRepoDir, ['rev-parse', 'HEAD']);
		git(h.workRepoDir, ['push', h.bareRepoDir, `HEAD:refs/heads/${customBranch}`]);
		h.setWorkflowRuns(branchSha, [
			makeWorkflowRun(branchSha, 'CI', {
				head_branch: customBranch,
				path: '.github/workflows/custom-ci.yml'
			}),
			makeWorkflowRun(branchSha, 'Security', {
				head_branch: customBranch,
				path: '.github/workflows/custom-security.yml'
			})
		]);
		h.requests.length = 0;

		const branchDeploy = await h.runUpdater({
			useIsolatedTools: true,
			env: {
				FLAVORITHM_UPDATE_BRANCH: customBranch,
				FLAVORITHM_CI_WORKFLOW_PATH: '.github/workflows/custom-ci.yml',
				FLAVORITHM_SECURITY_WORKFLOW_PATH: '.github/workflows/custom-security.yml'
			}
		});
		assert.equal(branchDeploy.code, 0, branchDeploy.stderr);
		assert.match(branchDeploy.stdout, /Flavorithm updated successfully/);
		assert.equal(h.requests.length, 1);
		assert.equal(
			h.requests[0].url,
			`/repos/sgerner/flavorithm/actions/runs?head_sha=${branchSha}&event=push&branch=release%2F2026%2Bhotfix&per_page=100&page=1`
		);
	} finally {
		await h.cleanup();
	}
});

test('enforces CI and Security push workflow gates, provenance, reruns, @ref paths, and pagination', async () => {
	const h = await createHarness();
	try {
		const initialState = h.readDeployedState();
		const nextImage = 'sha256:3333333333333333333333333333333333333333333333333333333333333333';
		h.writeDockerState({
			nextBuildImage: nextImage,
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[nextImage]: 'healthy'
			}
		});

		const candidateSha = h.commitAndPush({ 'version.txt': 'v2-gated\n' }, 'Gated release');

		const blockedConfigs: WorkflowRunsMockConfig[] = [
			// Neither workflow queued yet
			{ pages: [[]] },
			// CI passed, Security missing
			{ pages: [[makeWorkflowRun(candidateSha, 'CI')]] },
			// Security passed, CI missing
			{ pages: [[makeWorkflowRun(candidateSha, 'Security')]] },
			// CI passed, Security still in_progress or queued
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI'),
						makeWorkflowRun(candidateSha, 'Security', { status: 'in_progress', conclusion: null })
					]
				]
			},
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI'),
						makeWorkflowRun(candidateSha, 'Security', { status: 'queued', conclusion: null })
					]
				]
			},
			// CI passed, Security failed or cancelled
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI'),
						makeWorkflowRun(candidateSha, 'Security', { conclusion: 'failure' })
					]
				]
			},
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI'),
						makeWorkflowRun(candidateSha, 'Security', { conclusion: 'cancelled' })
					]
				]
			},
			// CI failed while Security passed
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI', { conclusion: 'failure' }),
						makeWorkflowRun(candidateSha, 'Security')
					]
				]
			},
			// Passing run from an unrelated workflow file
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI', { path: '.github/workflows/other.yml' }),
						makeWorkflowRun(candidateSha, 'Security')
					]
				]
			},
			// Non-push events must never satisfy push gates
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI', { event: 'pull_request' }),
						makeWorkflowRun(candidateSha, 'Security', { event: 'pull_request' })
					]
				]
			},
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI', { event: 'schedule' }),
						makeWorkflowRun(candidateSha, 'Security', { event: 'workflow_dispatch' })
					]
				]
			},
			// Fork, external repository, or missing head_repository must be rejected
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI', {
							head_repository: { full_name: 'sgerner/flavorithm', fork: true }
						}),
						makeWorkflowRun(candidateSha, 'Security', {
							head_repository: { full_name: 'sgerner/flavorithm', fork: false }
						})
					]
				]
			},
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI', {
							head_repository: { full_name: 'attacker/flavorithm', fork: false }
						}),
						makeWorkflowRun(candidateSha, 'Security')
					]
				]
			},
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI', { head_repository: null }),
						makeWorkflowRun(candidateSha, 'Security')
					]
				]
			},
			// Mismatched head_branch or head_sha
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI', { head_branch: 'feature/other' }),
						makeWorkflowRun(candidateSha, 'Security')
					]
				]
			},
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI', {
							head_sha: 'ffffffffffffffffffffffffffffffffffffffff'
						}),
						makeWorkflowRun(candidateSha, 'Security')
					]
				]
			},
			// Newer failed rerun (by run_number, run_attempt, or id) supersedes earlier passing run
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI', { run_number: 10, conclusion: 'success' }),
						makeWorkflowRun(candidateSha, 'Security', { run_number: 7, conclusion: 'success' })
					],
					[makeWorkflowRun(candidateSha, 'Security', { run_number: 8, conclusion: 'failure' })]
				]
			},
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI'),
						makeWorkflowRun(candidateSha, 'Security', {
							run_number: 7,
							run_attempt: 1,
							conclusion: 'success'
						}),
						makeWorkflowRun(candidateSha, 'Security', {
							run_number: 7,
							run_attempt: 2,
							conclusion: 'failure'
						})
					]
				]
			},
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI'),
						makeWorkflowRun(candidateSha, 'Security', {
							run_number: 7,
							run_attempt: 2,
							id: 200,
							conclusion: 'success'
						}),
						makeWorkflowRun(candidateSha, 'Security', {
							run_number: 7,
							run_attempt: 2,
							id: 201,
							conclusion: 'failure'
						})
					]
				]
			},
			// Fail-closed on HTTP errors, missing workflow_runs, or non-numeric run_number
			{ statusCode: 502 },
			{ rawBody: { total_count: 2 } },
			{ rawBody: 'not-valid-json' },
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI', { run_number: '12' }),
						makeWorkflowRun(candidateSha, 'Security')
					]
				]
			},
			{
				pages: [
					[
						makeWorkflowRun(candidateSha, 'CI'),
						makeWorkflowRun(candidateSha, 'Security', { run_number: null })
					]
				]
			}
		];

		for (const config of blockedConfigs) {
			h.setWorkflowRuns(candidateSha, config);
			const skipped = await h.runUpdater();
			assert.equal(skipped.code, 0, skipped.stderr);
			assert.match(skipped.stdout, /CI and Security push gates have not completed with success/);
			assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialState.sha);
			assert.deepEqual(h.readDeployedState(), initialState);
			assert.equal(existsSync(join(h.stateDir, 'failed-sha')), false);
		}

		// Fail-closed when pagination exceeds 50 pages without writing failed-sha
		const fiftyOnePages: WorkflowRunFixture[][] = Array.from({ length: 51 }, (_, idx) => [
			idx === 0
				? makeWorkflowRun(candidateSha, 'CI', { run_number: 1 })
				: makeWorkflowRun(candidateSha, 'Security', { run_number: idx + 1 })
		]);
		h.setWorkflowRuns(candidateSha, { pages: fiftyOnePages });
		h.requests.length = 0;
		const overPaginated = await h.runUpdater();
		assert.equal(overPaginated.code, 0, overPaginated.stderr);
		assert.match(
			overPaginated.stdout,
			/CI and Security push gates have not completed with success/
		);
		assert.equal(h.requests.length, 50, 'Must stop and fail closed after 50 pages');
		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialState.sha);
		assert.equal(existsSync(join(h.stateDir, 'failed-sha')), false);

		// Once paginated latest CI and Security push runs succeed (ignoring cancelled PR/fork runs, normalizing @ref and leading slashes, and matching case-insensitively), deploy succeeds
		h.setWorkflowRuns(candidateSha, {
			pages: [
				[
					// Cancelled PR runs with higher run_number must be ignored
					makeWorkflowRun(candidateSha, 'CI', {
						event: 'pull_request',
						run_number: 99,
						conclusion: 'cancelled'
					}),
					makeWorkflowRun(candidateSha, 'Security', {
						event: 'pull_request',
						run_number: 99,
						conclusion: 'cancelled'
					}),
					// Fork run with higher run_number must be ignored
					makeWorkflowRun(candidateSha, 'Security', {
						run_number: 98,
						conclusion: 'failure',
						head_repository: { full_name: 'sgerner/flavorithm', fork: true }
					}),
					// Earlier failed push runs on page 1
					makeWorkflowRun(candidateSha, 'CI', {
						path: '/.github/workflows/ci.yml@refs/heads/main',
						head_sha: candidateSha.toUpperCase(),
						head_repository: { full_name: 'Sgerner/Flavorithm', fork: false },
						run_number: 10,
						run_attempt: 1,
						conclusion: 'failure'
					}),
					makeWorkflowRun(candidateSha, 'Security', {
						path: '///.github/workflows/security.yml@main',
						head_sha: candidateSha.toUpperCase(),
						head_repository: { full_name: 'Sgerner/Flavorithm', fork: false },
						run_number: 7,
						run_attempt: 1,
						id: 300,
						conclusion: 'failure'
					})
				],
				[
					// Newer passing reruns on page 2 (higher run_number for CI; higher run_attempt/id for Security)
					makeWorkflowRun(candidateSha, 'CI', {
						path: `/.github/workflows/ci.yml@${candidateSha.toUpperCase()}`,
						head_sha: candidateSha.toUpperCase(),
						head_repository: { full_name: 'Sgerner/Flavorithm', fork: false },
						run_number: 11,
						run_attempt: 1,
						conclusion: 'success'
					}),
					makeWorkflowRun(candidateSha, 'Security', {
						path: '.github/workflows/security.yml@refs/heads/main',
						head_sha: candidateSha.toUpperCase(),
						head_repository: { full_name: 'Sgerner/Flavorithm', fork: false },
						run_number: 7,
						run_attempt: 2,
						id: 301,
						conclusion: 'failure'
					}),
					makeWorkflowRun(candidateSha, 'Security', {
						path: '.github/workflows/security.yml@refs/heads/main',
						head_sha: candidateSha.toUpperCase(),
						head_repository: { full_name: 'Sgerner/Flavorithm', fork: false },
						run_number: 7,
						run_attempt: 2,
						id: 302,
						conclusion: 'success'
					})
				]
			]
		});
		h.requests.length = 0;

		const deployed = await h.runUpdater({ useIsolatedTools: true });
		assert.equal(deployed.code, 0, deployed.stderr);
		assert.match(deployed.stdout, /Flavorithm updated successfully/);
		assert.equal(h.requests.length, 2, 'Expected two paginated /actions/runs requests');
		assert.equal(
			h.requests[0].url,
			`/repos/sgerner/flavorithm/actions/runs?head_sha=${candidateSha}&event=push&branch=main&per_page=100&page=1`
		);
		assert.equal(
			h.requests[1].url,
			`/repos/sgerner/flavorithm/actions/runs?head_sha=${candidateSha}&event=push&branch=main&per_page=100&page=2`
		);
		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), candidateSha);
		assert.deepEqual(h.readDeployedState(), { sha: candidateSha, image: nextImage });
		assert.equal(h.readDockerState().tags['flavorithm:rollback'], nextImage);
		assert.equal(h.readDockerState().tags['flavorithm:local'], nextImage);
	} finally {
		await h.cleanup();
	}
});

test('resets /app to deployed_sha before rollback when compose.override.yml is invalid', async () => {
	const h = await createHarness();
	try {
		const { sha: initialSha, image: initialImage } = h.readDeployedState();

		const brokenComposeSha = h.commitAndPush(
			{
				'deploy/skynet/compose.override.yml': 'INVALID_COMPOSE_SYNTAX: [\n'
			},
			'Break compose override'
		);
		h.passWorkflowGates(brokenComposeSha);
		h.clearDockerLog();

		const res = await h.runUpdater();
		assert.equal(res.code, 0, res.stderr);
		assert.match(res.stdout, /Compose validation, build, or health check failed/);
		assert.match(res.stdout, /Rollback to .* succeeded/);

		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialSha);
		assert.deepEqual(h.readDeployedState(), { sha: initialSha, image: initialImage });
		assert.equal(readFileSync(join(h.stateDir, 'failed-sha'), 'utf8').trim(), brokenComposeSha);
		assert.equal(
			statSync(join(h.stateDir, 'failed-sha')).mode & 0o777,
			0o644,
			'failed-sha must be written with mode 0644'
		);

		const entries = h
			.readDockerLog()
			.map((line) => JSON.parse(line) as { args: string[]; appHead: string });
		const failedConfigIdx = entries.findIndex(
			(e) => e.args[0] === 'compose' && e.args.includes('config') && e.appHead === brokenComposeSha
		);
		const rollbackUpIdx = entries.findIndex(
			(e) => e.args[0] === 'compose' && e.args.includes('up')
		);
		assert.ok(failedConfigIdx >= 0, 'Expected compose config validation on candidate SHA');
		assert.ok(rollbackUpIdx > failedConfigIdx, 'Expected compose up during rollback');
		assert.equal(
			entries[rollbackUpIdx].appHead,
			initialSha,
			'Expected /app to be reset to deployed_sha BEFORE rollback compose up'
		);
		assert.equal(
			entries.some((e) => e.args[0] === 'compose' && e.args.includes('build')),
			false,
			'Should not run docker compose build when compose config fails'
		);
	} finally {
		await h.cleanup();
	}
});

test('rolls back container image and checkout when new container fails health check', async () => {
	const h = await createHarness();
	try {
		const { sha: initialSha, image: initialImage } = h.readDeployedState();
		const unhealthyImage =
			'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

		h.writeDockerState({
			nextBuildImage: unhealthyImage,
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[unhealthyImage]: 'unhealthy'
			}
		});

		const brokenAppSha = h.commitAndPush({ 'version.txt': 'unhealthy-build\n' }, 'Unhealthy app');
		h.passWorkflowGates(brokenAppSha);

		const res = await h.runUpdater();
		assert.equal(res.code, 0, res.stderr);
		assert.match(res.stdout, /Flavorithm did not become healthy after the update/);
		assert.match(res.stdout, /Rollback to .* succeeded/);

		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialSha);
		assert.deepEqual(h.readDeployedState(), { sha: initialSha, image: initialImage });
		assert.equal(readFileSync(join(h.stateDir, 'failed-sha'), 'utf8').trim(), brokenAppSha);

		const finalDocker = h.readDockerState();
		assert.equal(finalDocker.containerImage, initialImage);
		assert.equal(finalDocker.containerHealth, 'healthy');
		assert.equal(finalDocker.tags['flavorithm:local'], initialImage);
		assert.equal(finalDocker.tags['flavorithm:rollback'], initialImage);
	} finally {
		await h.cleanup();
	}
});

test('preserves deployed-state image when Poll 1 rollback fails and retries recovery on Poll 2 without rebuilding', async () => {
	const h = await createHarness();
	try {
		const { sha: initialSha, image: initialImage } = h.readDeployedState();
		const brokenImage = 'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';

		h.writeDockerState({
			nextBuildImage: brokenImage,
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[brokenImage]: 'unhealthy'
			},
			// Rollback health check stops immediately after one unhealthy poll on Poll 1
			failRollbackHealthCount: 1
		});

		const brokenSha = h.commitAndPush({ 'version.txt': 'rollback-retry\n' }, 'Broken release');
		h.passWorkflowGates(brokenSha);

		// Poll 1: deployment fails AND rollback health check fails
		const poll1 = await h.runUpdater();
		assert.equal(poll1.code, 0, poll1.stderr);
		assert.match(poll1.stdout, /Rollback failed; retrying recovery/);
		assert.deepEqual(h.readDeployedState(), { sha: initialSha, image: initialImage });
		assert.equal(h.readDockerState().tags['flavorithm:rollback'], initialImage);
		assert.equal(
			existsSync(join(h.stateDir, 'failed-sha')),
			false,
			'failed-sha must not be recorded before verified rollback'
		);
		assert.equal(readFileSync(join(h.stateDir, 'rollback-pending'), 'utf8').trim(), brokenSha);
		assert.equal(
			statSync(join(h.stateDir, 'rollback-pending')).mode & 0o777,
			0o644,
			'rollback-pending must be written with mode 0644'
		);

		// Poll 2: retries restoring deployed_sha without rebuilding or calling GitHub API
		const requestsBeforePoll2 = h.requests.length;
		h.clearDockerLog();
		const poll2 = await h.runUpdater();
		assert.equal(poll2.code, 0, poll2.stderr);
		assert.match(poll2.stdout, /Retrying pending rollback/);
		assert.match(poll2.stdout, /Rollback to .* succeeded/);

		assert.equal(
			h.requests.length,
			requestsBeforePoll2,
			'Poll 2 recovery must not call GitHub API'
		);
		const poll2Entries = h
			.readDockerLog()
			.map((line) => JSON.parse(line) as { args: string[]; appHead: string });
		assert.equal(
			poll2Entries.some((e) => e.args[0] === 'compose' && e.args.includes('build')),
			false,
			'Poll 2 must not rebuild broken commit over flavorithm:local'
		);

		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialSha);
		assert.deepEqual(h.readDeployedState(), { sha: initialSha, image: initialImage });
		assert.equal(readFileSync(join(h.stateDir, 'failed-sha'), 'utf8').trim(), brokenSha);
		assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);
		assert.equal(h.readDockerState().tags['flavorithm:local'], initialImage);
		assert.equal(h.readDockerState().containerImage, initialImage);
		assert.equal(h.readDockerState().containerHealth, 'healthy');
	} finally {
		await h.cleanup();
	}
});

test('writes deployed SHA and image atomically, treats rollback docker tag as non-fatal, and converges cleanly across crash windows', async () => {
	const h = await createHarness();
	try {
		// Part A: Non-fatal docker tag failure during healthy deploy still commits atomic deployed-state and clears rollback-pending
		const sha2 = h.commitAndPush({ 'version.txt': 'v2-nonfatal-tag\n' }, 'Non-fatal tag release');
		const image2 = 'sha256:2222222222222222222222222222222222222222222222222222222222222222';
		h.writeDockerState({
			nextBuildImage: image2,
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[image2]: 'healthy'
			},
			failRollbackTag: true
		});
		h.passWorkflowGates(sha2);

		const deployNonFatalTag = await h.runUpdater();
		assert.equal(deployNonFatalTag.code, 0, deployNonFatalTag.stderr);
		assert.match(deployNonFatalTag.stdout, /Flavorithm updated successfully/);
		assert.deepEqual(h.readDeployedState(), { sha: sha2, image: image2 });
		assert.equal(
			statSync(join(h.stateDir, 'deployed-state')).mode & 0o777,
			0o644,
			'deployed-state must be written with mode 0644'
		);
		assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);
		assert.equal(existsSync(join(h.stateDir, 'failed-sha')), false);

		// Restore working docker tag so next poll repairs flavorithm:rollback from deployed-state
		h.writeDockerState({ failRollbackTag: false });

		// Part B: Crash BEFORE atomic deployed-state write (checkout & running container are at sha3/image3, but deployed-state is still sha2/image2 and rollback-pending is set)
		const sha3 = h.commitAndPush({ 'version.txt': 'v3-crash-before\n' }, 'Crash before commit');
		const image3 = 'sha256:3434343434343434343434343434343434343434343434343434343434343434';
		git(h.appDir, ['fetch', '--no-tags', h.bareRepoDir, sha3]);
		git(h.appDir, ['checkout', '--force', sha3]);
		h.writeDockerState({
			containerImage: image3,
			containerHealth: 'healthy',
			nextBuildImage: image3,
			tags: {
				'flavorithm:local': image3,
				'flavorithm:rollback': image2
			},
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[image2]: 'healthy',
				[image3]: 'healthy'
			}
		});
		writeFileSync(join(h.stateDir, 'rollback-pending'), 'recover\n');
		h.passWorkflowGates(sha3);

		const recoverBeforeWrite = await h.runUpdater();
		assert.equal(recoverBeforeWrite.code, 0, recoverBeforeWrite.stderr);
		assert.match(recoverBeforeWrite.stdout, new RegExp(`Rollback to ${sha2} succeeded`));
		assert.equal(
			git(h.appDir, ['rev-parse', 'HEAD']),
			sha2,
			'Must restore checkout to sha2 matching image2'
		);
		assert.equal(
			h.readDockerState().containerImage,
			image2,
			'Must restore container image to image2 matching sha2 (never pairing image3 with sha2)'
		);
		assert.deepEqual(h.readDeployedState(), { sha: sha2, image: image2 });
		assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);
		assert.equal(
			existsSync(join(h.stateDir, 'failed-sha')),
			false,
			'Interrupted healthy commit must not be marked failed-sha'
		);

		// Next poll cleanly deploys sha3/image3
		const redeployAfterRecover = await h.runUpdater();
		assert.equal(redeployAfterRecover.code, 0, redeployAfterRecover.stderr);
		assert.match(redeployAfterRecover.stdout, /Flavorithm updated successfully/);
		assert.deepEqual(h.readDeployedState(), { sha: sha3, image: image3 });

		// Part C: Crash IMMEDIATELY AFTER atomic deployed-state write (deployed-state is sha4/image4, but rollback-pending still exists and flavorithm:rollback still points to image3)
		const sha4 = h.commitAndPush({ 'version.txt': 'v4-crash-after\n' }, 'Crash after commit');
		const image4 = 'sha256:4545454545454545454545454545454545454545454545454545454545454545';
		git(h.appDir, ['fetch', '--no-tags', h.bareRepoDir, sha4]);
		git(h.appDir, ['checkout', '--force', sha4]);
		h.writeDeployedState(sha4, image4);
		writeFileSync(join(h.stateDir, 'rollback-pending'), 'recover\n');
		h.writeDockerState({
			containerImage: image4,
			containerHealth: 'healthy',
			tags: {
				'flavorithm:local': image4,
				'flavorithm:rollback': image3
			},
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[image4]: 'healthy'
			}
		});

		const recoverAfterWrite = await h.runUpdater();
		assert.equal(recoverAfterWrite.code, 0, recoverAfterWrite.stderr);
		assert.match(recoverAfterWrite.stdout, new RegExp(`Rollback to ${sha4} succeeded`));
		assert.equal(
			git(h.appDir, ['rev-parse', 'HEAD']),
			sha4,
			'Checkout must converge to sha4 matching image4'
		);
		assert.equal(
			h.readDockerState().containerImage,
			image4,
			'Container image must converge to image4 matching sha4'
		);
		assert.equal(h.readDockerState().tags['flavorithm:rollback'], image4);
		assert.deepEqual(h.readDeployedState(), { sha: sha4, image: image4 });
		assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);
		assert.equal(existsSync(join(h.stateDir, 'failed-sha')), false);
	} finally {
		await h.cleanup();
	}
});

test('treats missing or invalid deployed SHA as no rollback target, clears pending marker, and continues deploying', async () => {
	const h = await createHarness();
	try {
		// Part A: Empty state directory + pre-existing rollback-pending marker
		rmSync(join(h.stateDir, 'deployed-state'), { force: true });
		writeFileSync(join(h.stateDir, 'rollback-pending'), 'recover\n');

		const sha2 = h.commitAndPush({ 'version.txt': 'v2-from-empty\n' }, 'Deploy from empty state');
		const image2 = 'sha256:5656565656565656565656565656565656565656565656565656565656565656';
		h.writeDockerState({
			nextBuildImage: image2,
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[image2]: 'healthy'
			}
		});
		h.passWorkflowGates(sha2);

		const emptyStateDeploy = await h.runUpdater();
		assert.equal(emptyStateDeploy.code, 0, emptyStateDeploy.stderr);
		assert.match(emptyStateDeploy.stdout, /No rollback target.*clearing pending rollback marker/);
		assert.match(emptyStateDeploy.stdout, /Flavorithm updated successfully/);
		assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);
		assert.deepEqual(h.readDeployedState(), { sha: sha2, image: image2 });

		// Part B: Invalid deployed SHA in deployed-state + pre-existing rollback-pending marker
		h.writeDeployedState('not-a-valid-40-char-sha', image2);
		writeFileSync(join(h.stateDir, 'rollback-pending'), `${sha2}\n`);

		const sha3 = h.commitAndPush(
			{ 'version.txt': 'v3-from-invalid\n' },
			'Deploy from invalid state'
		);
		const image3 = 'sha256:6767676767676767676767676767676767676767676767676767676767676767';
		h.writeDockerState({
			nextBuildImage: image3,
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[image3]: 'healthy'
			}
		});
		h.passWorkflowGates(sha3);

		const invalidStateDeploy = await h.runUpdater();
		assert.equal(invalidStateDeploy.code, 0, invalidStateDeploy.stderr);
		assert.match(invalidStateDeploy.stdout, /No rollback target.*clearing pending rollback marker/);
		assert.match(invalidStateDeploy.stdout, /Flavorithm updated successfully/);
		assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);
		assert.deepEqual(h.readDeployedState(), { sha: sha3, image: image3 });

		// Part C: Initial deploy fails when no deployed-state exists yet, then subsequent healthy commit deploys without wedging
		rmSync(join(h.stateDir, 'deployed-state'), { force: true });
		const brokenSha = h.commitAndPush(
			{ 'version.txt': 'v4-initial-fail\n' },
			'Broken initial deploy'
		);
		const brokenImage = 'sha256:7878787878787878787878787878787878787878787878787878787878787878';
		h.writeDockerState({
			nextBuildImage: brokenImage,
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[brokenImage]: 'unhealthy'
			}
		});
		h.passWorkflowGates(brokenSha);

		const failedInitialPoll = await h.runUpdater();
		assert.equal(failedInitialPoll.code, 0, failedInitialPoll.stderr);
		assert.match(
			failedInitialPoll.stdout,
			/No rollback target: no valid deployed SHA recorded; clearing pending rollback marker/
		);
		assert.equal(
			existsSync(join(h.stateDir, 'rollback-pending')),
			false,
			'Must clear rollback-pending when no rollback target exists'
		);
		assert.equal(readFileSync(join(h.stateDir, 'failed-sha'), 'utf8').trim(), brokenSha);

		const fixedSha = h.commitAndPush({ 'version.txt': 'v5-recovered\n' }, 'Healthy follow-up');
		const fixedImage = 'sha256:8989898989898989898989898989898989898989898989898989898989898989';
		h.writeDockerState({
			nextBuildImage: fixedImage,
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[fixedImage]: 'healthy'
			}
		});
		h.passWorkflowGates(fixedSha);

		const recoveredPoll = await h.runUpdater();
		assert.equal(recoveredPoll.code, 0, recoveredPoll.stderr);
		assert.match(recoveredPoll.stdout, /Flavorithm updated successfully/);
		assert.deepEqual(h.readDeployedState(), { sha: fixedSha, image: fixedImage });
	} finally {
		await h.cleanup();
	}
});

test('isolates active mktemp -d runtime script from corrupted update.sh during rollback and re-executes healthy script updates', async () => {
	const h = await createHarness();
	try {
		const { sha: initialSha } = h.readDeployedState();

		// Part A: Commit corrupts deploy/skynet/update.sh AND breaks compose.override.yml
		const corruptUpdaterSha = h.commitAndPush(
			{
				'deploy/skynet/update.sh': '#!/bin/sh\nfi )) syntax error in repo copy\n',
				'deploy/skynet/compose.override.yml': 'INVALID_COMPOSE_SYNTAX: [\n'
			},
			'Corrupt update.sh with broken compose'
		);
		h.passWorkflowGates(corruptUpdaterSha);

		const rollbackRes = await h.runUpdater({ omitRuntimeScriptEnv: true });
		assert.equal(rollbackRes.code, 0, rollbackRes.stderr);
		assert.match(rollbackRes.stdout, /Rollback to .* succeeded/);
		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialSha);

		// Clear previous mktemp -d directory before testing self-update re-execution
		for (const entry of readdirSync(h.tmpRuntimeBaseDir)) {
			rmSync(join(h.tmpRuntimeBaseDir, entry), { recursive: true, force: true });
		}

		// Part B: Healthy commit updates deploy/skynet/update.sh itself
		git(h.workRepoDir, ['reset', '--hard', initialSha]);
		const updatedScript = readFileSync(updaterScriptPath, 'utf8').replace(
			'completed_polls=0',
			'log "re-executed-updated-script-v2"\ncompleted_polls=0'
		);
		writeFileSync(join(h.workRepoDir, 'deploy', 'skynet', 'update.sh'), updatedScript);
		chmodSync(join(h.workRepoDir, 'deploy', 'skynet', 'update.sh'), 0o755);
		git(h.workRepoDir, ['add', 'deploy/skynet/update.sh']);
		git(h.workRepoDir, ['commit', '-m', 'Healthy updater self-update']);
		const selfUpdateSha = git(h.workRepoDir, ['rev-parse', 'HEAD']);
		git(h.workRepoDir, ['push', '--force', h.bareRepoDir, 'HEAD:refs/heads/main']);

		const nextImage = 'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd';
		h.writeDockerState({
			nextBuildImage: nextImage,
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[nextImage]: 'healthy'
			}
		});
		h.passWorkflowGates(selfUpdateSha);

		const selfUpdateRes = await h.runUpdater({ omitRuntimeScriptEnv: true });
		assert.equal(selfUpdateRes.code, 0, selfUpdateRes.stderr);
		assert.match(selfUpdateRes.stdout, /Flavorithm updated successfully/);
		assert.match(selfUpdateRes.stdout, /Updater script changed; re-executing/);
		assert.match(selfUpdateRes.stdout, /re-executed-updated-script-v2/);
		assert.match(selfUpdateRes.stdout, new RegExp(`No update detected \\(${selfUpdateSha}\\)`));
		assert.deepEqual(h.readDeployedState(), { sha: selfUpdateSha, image: nextImage });

		const runtimeDirs = readdirSync(h.tmpRuntimeBaseDir).filter((name) =>
			name.startsWith('flavorithm-updater.')
		);
		assert.equal(
			runtimeDirs.length,
			1,
			'Self-update exec must reuse the same 0700 mktemp -d runtime directory'
		);
		const runtimeDir = join(h.tmpRuntimeBaseDir, runtimeDirs[0]);
		assert.equal(statSync(runtimeDir).mode & 0o777, 0o700);
		assert.equal(readFileSync(join(runtimeDir, 'update.sh'), 'utf8'), updatedScript);
	} finally {
		await h.cleanup();
	}
});

test('recovers pending local rollbacks and skips deployed or failed SHAs offline without curl or jq', async () => {
	const h = await createHarness();
	try {
		const { sha: initialSha, image: initialImage } = h.readDeployedState();
		const brokenSha = h.commitAndPush({ 'version.txt': 'v2-offline-rollback\n' }, 'Broken deploy');
		const brokenImage = 'sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

		git(h.appDir, ['fetch', '--no-tags', h.bareRepoDir, brokenSha]);
		git(h.appDir, ['checkout', '--force', brokenSha]);
		h.writeDockerState({
			containerImage: brokenImage,
			containerHealth: 'unhealthy',
			tags: {
				'flavorithm:local': brokenImage,
				'flavorithm:rollback': initialImage
			}
		});
		writeFileSync(join(h.stateDir, 'rollback-pending'), `${brokenSha}\n`);

		const rollbackOffline = await h.runUpdater({
			useIsolatedTools: true,
			omitTools: ['curl', 'jq'],
			omitRuntimeScriptEnv: true
		});
		assert.equal(rollbackOffline.code, 0, rollbackOffline.stderr);
		assert.match(rollbackOffline.stdout, /Retrying pending rollback/);
		assert.match(rollbackOffline.stdout, new RegExp(`Rollback to ${initialSha} succeeded`));
		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialSha);
		assert.equal(h.readDockerState().containerImage, initialImage);
		assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);
		assert.equal(readFileSync(join(h.stateDir, 'failed-sha'), 'utf8').trim(), brokenSha);
		assert.equal(h.requests.length, 0);

		const skipFailedOffline = await h.runUpdater({
			useIsolatedTools: true,
			omitTools: ['curl', 'jq']
		});
		assert.equal(skipFailedOffline.code, 0, skipFailedOffline.stderr);
		assert.match(skipFailedOffline.stdout, /Skipping previously failed commit/);
		assert.equal(h.requests.length, 0);

		git(h.workRepoDir, ['reset', '--hard', initialSha]);
		git(h.workRepoDir, ['push', '--force', h.bareRepoDir, 'HEAD:refs/heads/main']);
		const noUpdateOffline = await h.runUpdater({
			useIsolatedTools: true,
			omitTools: ['curl', 'jq']
		});
		assert.equal(noUpdateOffline.code, 0, noUpdateOffline.stderr);
		assert.match(noUpdateOffline.stdout, /No update detected/);
		assert.equal(h.requests.length, 0);
	} finally {
		await h.cleanup();
	}
});

test('fails closed by skipping candidate deploys when curl or jq is missing without recording failed-sha', async () => {
	const h = await createHarness();
	try {
		const initialState = h.readDeployedState();
		const nextImage = 'sha256:abababababababababababababababababababababababababababababababab';
		h.writeDockerState({
			nextBuildImage: nextImage,
			imageHealthMap: {
				...h.readDockerState().imageHealthMap,
				[nextImage]: 'healthy'
			}
		});

		const candidateSha = h.commitAndPush({ 'version.txt': 'v2-needs-gates\n' }, 'Candidate');
		h.passWorkflowGates(candidateSha);

		for (const missingTool of ['curl', 'jq'] as const) {
			const res = await h.runUpdater({
				useIsolatedTools: true,
				omitTools: [missingTool]
			});
			assert.equal(res.code, 0, res.stderr);
			assert.equal(res.stderr, '');
			assert.match(
				res.stdout,
				new RegExp(
					`Skipping ${candidateSha}: curl and jq are required to verify GitHub Actions push gates\\.`
				)
			);
			assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialState.sha);
			assert.deepEqual(h.readDeployedState(), initialState);
			assert.equal(existsSync(join(h.stateDir, 'failed-sha')), false);
			assert.equal(h.requests.length, 0);
		}

		const deployed = await h.runUpdater({ useIsolatedTools: true });
		assert.equal(deployed.code, 0, deployed.stderr);
		assert.match(deployed.stdout, /Flavorithm updated successfully/);
		assert.deepEqual(h.readDeployedState(), { sha: candidateSha, image: nextImage });
	} finally {
		await h.cleanup();
	}
});

test('verifies git and docker at startup and cleans up auto-created runtime_dir across exec on non-zero exit', async () => {
	const h = await createHarness();
	try {
		for (const missingRequired of ['git', 'docker'] as const) {
			const failedStartup = await h.runUpdater({
				useIsolatedTools: true,
				omitTools: [missingRequired],
				omitRuntimeScriptEnv: true
			});
			assert.equal(failedStartup.code, 1);
			assert.match(
				failedStartup.stderr,
				new RegExp(`\\[flavorithm-updater\\] Missing required command: ${missingRequired}`)
			);
			const lingeringDirs = readdirSync(h.tmpRuntimeBaseDir).filter((name) =>
				name.startsWith('flavorithm-updater.')
			);
			assert.deepEqual(
				lingeringDirs,
				[],
				`Auto-created runtime_dir must be deleted when ${missingRequired} is missing`
			);
		}

		// Caller-supplied FLAVORITHM_UPDATER_RUNTIME_SCRIPT directory must never be deleted on failure
		const callerRuntimeFailure = await h.runUpdater({
			useIsolatedTools: true,
			omitTools: ['git'],
			omitRuntimeScriptEnv: false
		});
		assert.equal(callerRuntimeFailure.code, 1);
		assert.equal(
			existsSync(dirname(h.runtimeScriptPath)),
			true,
			'Caller-supplied runtime script directory must be preserved on non-zero exit'
		);

		// Auto-created runtime_dir is also cleaned up when a self-updated script exits non-zero after exec
		const crashingUpdateScript = readFileSync(updaterScriptPath, 'utf8').replace(
			'completed_polls=0',
			'exit 7\ncompleted_polls=0'
		);
		writeFileSync(join(h.workRepoDir, 'deploy', 'skynet', 'update.sh'), crashingUpdateScript);
		chmodSync(join(h.workRepoDir, 'deploy', 'skynet', 'update.sh'), 0o755);
		git(h.workRepoDir, ['add', 'deploy/skynet/update.sh']);
		git(h.workRepoDir, ['commit', '-m', 'Self-update that fails after re-exec']);
		const selfUpdateSha = git(h.workRepoDir, ['rev-parse', 'HEAD']);
		git(h.workRepoDir, ['push', h.bareRepoDir, 'HEAD:refs/heads/main']);
		h.passWorkflowGates(selfUpdateSha);

		const selfUpdateCrash = await h.runUpdater({
			useIsolatedTools: true,
			omitRuntimeScriptEnv: true
		});
		assert.equal(selfUpdateCrash.code, 7);
		const lingeringAfterCrash = readdirSync(h.tmpRuntimeBaseDir).filter((name) =>
			name.startsWith('flavorithm-updater.')
		);
		assert.deepEqual(
			lingeringAfterCrash,
			[],
			'Auto-created runtime_dir must be deleted on non-zero exit even across self-update exec'
		);
	} finally {
		await h.cleanup();
	}
});

test('bakes updater tools in Dockerfile.updater, configures Dependabot, and hardens flavorithm-updater in compose.override.yml', () => {
	const dockerfileUpdater = readFileSync(updaterDockerfilePath, 'utf8');
	assert.match(
		dockerfileUpdater,
		/^FROM docker:[^\s@]+@sha256:[0-9a-f]{64}\b/m,
		'Dockerfile.updater must pin the base docker CLI image by sha256 digest'
	);
	assert.match(
		dockerfileUpdater,
		/\bapk add --no-cache\b[^\n]*\bgit\b[^\n]*\bcurl\b[^\n]*\bjq\b[^\n]*\bsetpriv\b/,
		'Dockerfile.updater must install git, curl, jq, and setpriv at build time'
	);
	assert.match(dockerfileUpdater, /\bHOME=\/tmp\b/);
	assert.match(dockerfileUpdater, /\bDOCKER_CONFIG=\/tmp\/\.docker\b/);
	assert.match(
		dockerfileUpdater,
		/^COPY --chmod=0755 updater-entrypoint\.sh \/usr\/local\/bin\/updater-entrypoint\.sh$/m
	);
	assert.match(dockerfileUpdater, /^ENTRYPOINT \["\/usr\/local\/bin\/updater-entrypoint\.sh"\]$/m);
	assert.doesNotMatch(dockerfileUpdater, /\/root\/\.docker/);

	const entrypointScript = readFileSync(updaterEntrypointPath, 'utf8');
	assert.match(
		entrypointScript,
		/find "\$dir" -xdev -depth -user 0 -exec chown -h "\$\{target_uid\}:\$\{target_gid\}" \{\} \+\s*$/m
	);
	assert.doesNotMatch(
		entrypointScript,
		/find "\$dir"[^\n]*(?:2>\/dev\/null|\|\|\s*true)/,
		'updater-entrypoint.sh must not suppress find or chown ownership repair errors'
	);
	const setprivCalls = entrypointScript.match(/exec setpriv[\s\S]*?-- "\$@"/g) ?? [];
	assert.equal(
		setprivCalls.length,
		3,
		'updater-entrypoint.sh must clear capabilities via setpriv on root fallback and both non-root paths'
	);
	for (const call of setprivCalls) {
		assert.match(call, /--inh-caps=-all/);
		assert.match(call, /--ambient-caps=-all/);
		assert.match(call, /--bounding-set=-all/);
	}
	assert.match(
		entrypointScript,
		/if \[ -z "\$target_uid" \]; then\s*\n\s*exec setpriv[\s\S]*?--inh-caps=-all[\s\S]*?--ambient-caps=-all[\s\S]*?--bounding-set=-all[\s\S]*?-- "\$@"\s*\nfi/
	);

	const updaterScript = readFileSync(updaterScriptPath, 'utf8');
	assert.doesNotMatch(updaterScript, /\bapk\s+add\b/, 'update.sh must not run live apk add');

	const dependabotYaml = readFileSync(dependabotPath, 'utf8');
	assert.match(
		dependabotYaml,
		/- package-ecosystem:\s*docker\s*\n\s*directory:\s*\/deploy\/skynet\s*\n\s*schedule:\s*\n\s*interval:\s*weekly/,
		'dependabot.yml must check /deploy/skynet docker ecosystem weekly'
	);
	assert.match(
		dependabotYaml,
		/- package-ecosystem:\s*docker-compose\s*\n\s*directory:\s*\/deploy\/skynet\s*\n\s*schedule:\s*\n\s*interval:\s*weekly/,
		'dependabot.yml must retain /deploy/skynet docker-compose ecosystem weekly'
	);

	const composeRaw = readFileSync(realComposePath, 'utf8');
	const composeDoc = parseDocument(composeRaw, { uniqueKeys: true });
	assert.deepEqual(composeDoc.errors, [], 'compose.yml must be valid YAML');
	const composeJs = composeDoc.toJS() as {
		services?: {
			flavorithm?: {
				env_file?: unknown;
				environment?: Record<string, unknown>;
			};
		};
	};
	const baseAppService = composeJs.services?.flavorithm;
	assert.ok(baseAppService, 'Expected flavorithm service in compose.yml');
	assert.equal(
		baseAppService.env_file,
		undefined,
		'compose.yml must not load .env via env_file on services.flavorithm'
	);
	const baseEnv = baseAppService.environment ?? {};
	assert.equal(baseEnv.NODE_ENV, 'production');
	assert.equal(baseEnv.HOST, '0.0.0.0');
	assert.equal(baseEnv.PORT, 3000);
	assert.equal(baseEnv.FLAVORITHM_DB_PATH, '/app/data/flavorithm.sqlite');

	const envExampleKeys = Array.from(
		readFileSync(envExamplePath, 'utf8').matchAll(/^(?:#\s*)?([A-Z][A-Z0-9_]*)=/gm),
		(m) => m[1]!
	);
	const uniqueExamplePassThroughKeys = [
		...new Set(
			envExampleKeys.filter((key) => !['FLAVORITHM_DB_PATH', 'HOST', 'PORT'].includes(key))
		),
		'BODY_SIZE_LIMIT',
		'ADDRESS_HEADER',
		'XFF_DEPTH'
	];
	for (const key of uniqueExamplePassThroughKeys) {
		assert.equal(
			Object.hasOwn(baseEnv, key) && baseEnv[key] === null,
			true,
			`compose.yml services.flavorithm.environment must allowlist passthrough key ${key}`
		);
	}
	for (const key of Object.keys(baseEnv)) {
		assert.equal(
			key === 'FLAVORITHM_GITHUB_TOKEN' ||
				key === 'FLAVORITHM_GITHUB_API_URL' ||
				key.startsWith('FLAVORITHM_UPDATE_') ||
				key.startsWith('FLAVORITHM_UPDATER_'),
			false,
			`compose.yml services.flavorithm must not expose updater key ${key}`
		);
	}

	const composeOverride = readFileSync(realOverridePath, 'utf8');
	const overrideDoc = parseDocument(composeOverride, { uniqueKeys: true });
	assert.deepEqual(overrideDoc.errors, [], 'deploy/skynet/compose.override.yml must be valid YAML');
	const overrideAppEnvFileNode = overrideDoc.getIn(['services', 'flavorithm', 'env_file'], true);
	assert.equal(
		isSeq(overrideAppEnvFileNode) &&
			overrideAppEnvFileNode.tag === '!reset' &&
			overrideAppEnvFileNode.items.length === 0,
		true,
		'deploy/skynet/compose.override.yml must reset services.flavorithm.env_file with !reset []'
	);

	const appSectionMatch = composeOverride.match(/^  flavorithm:\n((?:    .*\n|\n)*)/m);
	assert.ok(appSectionMatch, 'Expected flavorithm service in compose.override.yml');
	assert.match(appSectionMatch[1], /^\s*env_file:\s*!reset\s*\[\]\s*$/m);
	assert.doesNotMatch(
		appSectionMatch[1],
		/\bFLAVORITHM_GITHUB_TOKEN\b|\bFLAVORITHM_UPDATE_/,
		'services.flavorithm in compose.override.yml must omit updater keys'
	);

	const updaterSectionMatch = composeOverride.match(/^  flavorithm-updater:\n((?:    .*\n|\n)*)/m);
	assert.ok(updaterSectionMatch, 'Expected flavorithm-updater service in compose.override.yml');
	const updaterBlock = updaterSectionMatch[1];

	assert.match(updaterBlock, /^\s*image:\s*flavorithm-updater:local\s*$/m);
	assert.match(
		updaterBlock,
		/^\s*build:\s*\n\s*context:\s*\.\/deploy\/skynet\s*\n\s*dockerfile:\s*Dockerfile\.updater\s*$/m
	);
	assert.match(updaterBlock, /^\s*init:\s*true\s*$/m);
	assert.match(
		updaterBlock,
		/^\s*env_file:\s*\n\s*-\s*path:\s*\.env\.updater\s*\n\s*required:\s*false\s*$/m,
		'flavorithm-updater must load optional .env.updater via env_file'
	);
	assert.doesNotMatch(
		updaterBlock,
		/^\s*environment:\s*$/m,
		'flavorithm-updater must not interpolate updater keys from .env'
	);
	assert.doesNotMatch(
		updaterBlock,
		/\$\{FLAVORITHM_GITHUB_TOKEN|\$\{FLAVORITHM_UPDATE_/,
		'flavorithm-updater must not interpolate FLAVORITHM_GITHUB_TOKEN or FLAVORITHM_UPDATE_* from .env'
	);
	assert.match(updaterBlock, /^\s*read_only:\s*true\s*$/m);
	assert.match(updaterBlock, /^\s*-\s*\/tmp:rw,noexec,nosuid,size=32m,mode=1777\s*$/m);
	assert.doesNotMatch(updaterBlock, /\/root\/\.docker/);
	assert.match(updaterBlock, /^\s*cap_drop:\s*\n\s*-\s*ALL\s*$/m);
	assert.match(
		updaterBlock,
		/^\s*cap_add:\s*\n\s*-\s*CHOWN\s*\n\s*-\s*DAC_READ_SEARCH\s*\n\s*-\s*SETGID\s*\n\s*-\s*SETPCAP\s*\n\s*-\s*SETUID\s*$/m
	);
	assert.doesNotMatch(updaterBlock, /\bDAC_OVERRIDE\b|\bFOWNER\b/);
	assert.match(updaterBlock, /^\s*security_opt:\s*\n\s*-\s*no-new-privileges:true\s*$/m);
	assert.match(updaterBlock, /^\s*pids_limit:\s*128\s*$/m);
	assert.match(updaterBlock, /^\s*cpus:\s*2\s*$/m);
	assert.match(updaterBlock, /^\s*mem_limit:\s*512m\s*$/m);

	const deploymentDoc = readFileSync(dockerDeploymentDocPath, 'utf8');
	assert.match(deploymentDoc, /`\.env\.updater`[^\n]*mode `0600`/);
	assert.doesNotMatch(deploymentDoc, /`FLAVORITHM_GITHUB_TOKEN`\s+in\s+`\.env`/);
	assert.match(deploymentDoc, /`deploy\/skynet\/updater-entrypoint\.sh`/);
	assert.match(deploymentDoc, /`0644`/);

	const composeCliProbe = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' });
	if (composeCliProbe.status === 0) {
		const stackDir = mkdtempSync(join(tmpdir(), 'flavorithm-compose-isolation-'));
		try {
			mkdirSync(join(stackDir, 'deploy', 'skynet'), { recursive: true });
			copyFileSync(realComposePath, join(stackDir, 'compose.yml'));
			copyFileSync(realOverridePath, join(stackDir, 'deploy', 'skynet', 'compose.override.yml'));
			writeFileSync(
				join(stackDir, '.env'),
				[
					'ORIGIN=https://eat.flavorithm.test',
					'BODY_SIZE_LIMIT=12M',
					'FLAVORITHM_GITHUB_TOKEN=tok-misplaced-dotenv',
					'FLAVORITHM_UPDATE_BRANCH=misplaced-dotenv-branch',
					'UNALLOWLISTED_SECRET=tok-unallowlisted'
				].join('\n') + '\n',
				'utf8'
			);

			const cleanHostEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME };

			const baseConfig = spawnSync(
				'docker',
				['compose', '-f', 'compose.yml', 'config', '--format', 'json'],
				{
					cwd: stackDir,
					env: cleanHostEnv,
					encoding: 'utf8'
				}
			);
			assert.equal(baseConfig.status, 0, baseConfig.stderr);
			const baseParsed = JSON.parse(baseConfig.stdout) as {
				services: { flavorithm: { environment: Record<string, string | null> } };
			};
			assert.equal(
				baseParsed.services.flavorithm.environment.ORIGIN,
				'https://eat.flavorithm.test'
			);
			assert.equal(baseParsed.services.flavorithm.environment.BODY_SIZE_LIMIT, '12M');
			assert.equal(
				Object.hasOwn(baseParsed.services.flavorithm.environment, 'FLAVORITHM_GITHUB_TOKEN'),
				false
			);
			assert.equal(
				Object.hasOwn(baseParsed.services.flavorithm.environment, 'FLAVORITHM_UPDATE_BRANCH'),
				false
			);
			assert.equal(
				Object.hasOwn(baseParsed.services.flavorithm.environment, 'UNALLOWLISTED_SECRET'),
				false
			);

			// Public Skynet deployment without .env.updater must pass docker compose config
			const publicSkynet = spawnSync(
				'docker',
				[
					'compose',
					'-p',
					'flavorithm',
					'-f',
					'compose.yml',
					'-f',
					'deploy/skynet/compose.override.yml',
					'config',
					'--format',
					'json'
				],
				{
					cwd: stackDir,
					env: cleanHostEnv,
					encoding: 'utf8'
				}
			);
			assert.equal(publicSkynet.status, 0, publicSkynet.stderr);
			const publicParsed = JSON.parse(publicSkynet.stdout) as {
				services: {
					flavorithm: { environment: Record<string, string | null> };
					'flavorithm-updater': { environment?: Record<string, string | null> | null };
				};
			};
			assert.equal(
				publicParsed.services.flavorithm.environment.WHISPER_TRANSCRIPTION_URL,
				'http://flavorithm-whisper:8080/inference'
			);
			assert.equal(publicParsed.services.flavorithm.environment.WHISPER_MODEL, 'base');
			assert.equal(
				Object.hasOwn(publicParsed.services.flavorithm.environment, 'FLAVORITHM_GITHUB_TOKEN'),
				false
			);
			assert.equal(
				Object.hasOwn(publicParsed.services.flavorithm.environment, 'FLAVORITHM_UPDATE_BRANCH'),
				false
			);
			assert.equal(
				Object.hasOwn(
					publicParsed.services['flavorithm-updater'].environment ?? {},
					'FLAVORITHM_GITHUB_TOKEN'
				),
				false
			);

			// Private/authenticated Skynet deployment with mode-0600 .env.updater isolates keys to updater
			const updaterEnvPath = join(stackDir, '.env.updater');
			writeFileSync(
				updaterEnvPath,
				'FLAVORITHM_GITHUB_TOKEN=tok-isolated-updater\nFLAVORITHM_UPDATE_BRANCH=release\n',
				{ encoding: 'utf8', mode: 0o600 }
			);
			const privateSkynet = spawnSync(
				'docker',
				[
					'compose',
					'-p',
					'flavorithm',
					'-f',
					'compose.yml',
					'-f',
					'deploy/skynet/compose.override.yml',
					'config',
					'--format',
					'json'
				],
				{
					cwd: stackDir,
					env: cleanHostEnv,
					encoding: 'utf8'
				}
			);
			assert.equal(privateSkynet.status, 0, privateSkynet.stderr);
			const privateParsed = JSON.parse(privateSkynet.stdout) as {
				services: {
					flavorithm: { environment: Record<string, string | null> };
					'flavorithm-updater': { environment?: Record<string, string | null> | null };
				};
			};
			assert.equal(
				privateParsed.services['flavorithm-updater'].environment?.FLAVORITHM_GITHUB_TOKEN,
				'tok-isolated-updater'
			);
			assert.equal(
				privateParsed.services['flavorithm-updater'].environment?.FLAVORITHM_UPDATE_BRANCH,
				'release'
			);
			assert.equal(
				Object.hasOwn(privateParsed.services.flavorithm.environment, 'FLAVORITHM_GITHUB_TOKEN'),
				false
			);
			assert.equal(
				Object.hasOwn(privateParsed.services.flavorithm.environment, 'FLAVORITHM_UPDATE_BRANCH'),
				false
			);
		} finally {
			rmSync(stackDir, { recursive: true, force: true });
		}
	}
	assert.match(
		deploymentDoc,
		/only after a\s+`running` `flavorithm` container passes its `healthy` check \(stopping polling\s+immediately on `unhealthy`, `exited`, or `dead` terminal states\)/
	);
	assert.match(
		deploymentDoc,
		/captures up to 60 redacted container log lines from `flavorithm` to `stderr`,\s+recreates `flavorithm`/
	);
});

test('rejects stopped dead|healthy and exited|healthy containers and stops polling immediately on terminal states while continuing non-terminal states', async () => {
	const h = await createHarness();
	try {
		const initialState = h.readDeployedState();
		const staleImage = 'sha256:9090909090909090909090909090909090909090909090909090909090909090';

		// Part A: ensure_rollback_image must reject dead|healthy and exited|healthy containers during legacy deployed-sha migration
		const legacySha = h.commitAndPush({ 'version.txt': 'v2-legacy-stopped\n' }, 'Legacy stopped');
		rmSync(join(h.stateDir, 'deployed-state'), { force: true });
		writeFileSync(join(h.stateDir, 'deployed-sha'), `${legacySha}\n`);
		git(h.appDir, ['fetch', '--no-tags', h.bareRepoDir, legacySha]);
		git(h.appDir, ['checkout', '--force', legacySha]);

		for (const stoppedStatus of ['dead', 'exited'] as const) {
			h.writeDockerState({
				containerImage: staleImage,
				containerStatus: stoppedStatus,
				containerHealth: 'healthy'
			});
			const migrateStopped = await h.runUpdater();
			assert.equal(migrateStopped.code, 0, migrateStopped.stderr);
			assert.equal(
				existsSync(join(h.stateDir, 'deployed-state')),
				false,
				`ensure_rollback_image must not seed deployed-state from ${stoppedStatus}|healthy container`
			);
			assert.equal(
				h.readDockerState().tags['flavorithm:rollback'],
				initialState.image,
				`ensure_rollback_image must not overwrite flavorithm:rollback from ${stoppedStatus}|healthy container`
			);
		}

		// Restore initial deployed-state and checkout before testing wait_until_healthy polling
		git(h.appDir, ['checkout', '--force', initialState.sha]);
		rmSync(join(h.stateDir, 'deployed-sha'), { force: true });
		h.writeDeployedState(initialState.sha, initialState.image);
		h.writeDockerState({
			containerImage: initialState.image,
			containerStatus: 'running',
			containerHealth: 'healthy',
			tags: {
				'flavorithm:local': initialState.image,
				'flavorithm:rollback': initialState.image
			}
		});

		// Part B: Terminal states (unhealthy, exited, dead — even with stale starting/healthy Health.Status) stop polling on attempt 1
		const terminalCases: Array<{
			label: string;
			snapshot: ContainerInspectSnapshot;
			expectedState: string;
		}> = [
			{
				label: 'running|unhealthy',
				snapshot: { status: 'running', health: 'unhealthy' },
				expectedState: 'unhealthy'
			},
			{
				label: 'exited|healthy',
				snapshot: { status: 'exited', health: 'healthy' },
				expectedState: 'exited'
			},
			{
				label: 'exited|starting',
				snapshot: { status: 'exited', health: 'starting' },
				expectedState: 'exited'
			},
			{
				label: 'dead|healthy',
				snapshot: { status: 'dead', health: 'healthy' },
				expectedState: 'dead'
			}
		];

		for (let i = 0; i < terminalCases.length; i += 1) {
			const tc = terminalCases[i];
			const candidateSha = h.commitAndPush(
				{ 'version.txt': `terminal-${i}-${tc.label}\n` },
				`Terminal candidate ${tc.label}`
			);
			const candidateImage = `sha256:f${i + 1}${'0'.repeat(62)}`;
			h.passWorkflowGates(candidateSha);
			h.clearDockerLog();
			h.writeDockerState({
				nextBuildImage: candidateImage,
				imageInspectSequenceMap: {
					[candidateImage]: [tc.snapshot, { status: 'running', health: 'healthy' }]
				},
				imageLogsMap: {
					[candidateImage]: `crash-output:${tc.label}\n`
				}
			});

			const res = await h.runUpdater({
				env: {
					FLAVORITHM_HEALTH_MAX_ATTEMPTS: '6',
					FLAVORITHM_HEALTH_INTERVAL_SECONDS: '0'
				}
			});
			assert.equal(res.code, 0, res.stderr);
			assert.match(
				res.stdout,
				new RegExp(
					`Flavorithm did not become healthy after the update \\(state=${tc.expectedState}\\)\\.`
				),
				`Expected terminal failure state=${tc.expectedState} for ${tc.label}`
			);
			assert.match(res.stdout, /Rollback to .* succeeded/);
			assert.equal(
				res.stderr.includes(`crash-output:${tc.label}`),
				true,
				`Expected crash output for ${tc.label} in stderr`
			);
			assert.deepEqual(h.readDeployedState(), initialState);
			assert.equal(h.readDockerState().tags['flavorithm:rollback'], initialState.image);

			const entries = h
				.readDockerLog()
				.map((line) => JSON.parse(line) as { args: string[]; appHead: string });
			const candidateHealthInspects = entries.filter(
				(e) =>
					e.args[0] === 'inspect' &&
					e.args.includes(
						'{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}'
					) &&
					e.appHead === candidateSha
			);
			assert.equal(
				candidateHealthInspects.length,
				1,
				`Expected ${tc.label} to stop polling immediately on attempt 1 without retrying`
			);
		}

		// Part C: Missing container across attempts logs state=unknown and missing docker logs does not block rollback
		const missingSha = h.commitAndPush({ 'version.txt': 'missing-container\n' }, 'Missing');
		const missingImage = 'sha256:a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1';
		h.passWorkflowGates(missingSha);
		h.clearDockerLog();
		h.writeDockerState({
			nextBuildImage: missingImage,
			imageStatusMap: {
				[missingImage]: 'missing'
			},
			imageLogsMap: {
				[missingImage]: ''
			}
		});

		const missingRes = await h.runUpdater({
			env: {
				FLAVORITHM_HEALTH_MAX_ATTEMPTS: '3',
				FLAVORITHM_HEALTH_INTERVAL_SECONDS: '0'
			}
		});
		assert.equal(missingRes.code, 0, missingRes.stderr);
		assert.match(
			missingRes.stdout,
			/Flavorithm did not become healthy after the update \(state=unknown\)\./
		);
		assert.match(missingRes.stdout, /Rollback to .* succeeded/);
		assert.match(missingRes.stderr, /No such container: flavorithm/);

		const missingInspects = h
			.readDockerLog()
			.map((line) => JSON.parse(line) as { args: string[]; appHead: string })
			.filter((e) => e.args[0] === 'inspect' && e.appHead === missingSha);
		assert.equal(missingInspects.length, 3, 'Expected missing container to poll all 3 attempts');

		// Part D: Non-terminal states (created, restarting, starting) continue polling until running|healthy
		const transientSha = h.commitAndPush({ 'version.txt': 'transient-states\n' }, 'Transient');
		const transientImage =
			'sha256:b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2';
		h.passWorkflowGates(transientSha);
		h.clearDockerLog();
		h.writeDockerState({
			nextBuildImage: transientImage,
			imageInspectSequenceMap: {
				[transientImage]: [
					{ status: 'created', health: 'starting' },
					{ status: 'restarting', health: 'healthy' },
					{ status: 'running', health: 'starting' },
					{ status: 'running', health: 'healthy' }
				]
			}
		});

		const transientRes = await h.runUpdater({
			env: {
				FLAVORITHM_HEALTH_MAX_ATTEMPTS: '5',
				FLAVORITHM_HEALTH_INTERVAL_SECONDS: '0'
			}
		});
		assert.equal(transientRes.code, 0, transientRes.stderr);
		assert.match(transientRes.stdout, /Flavorithm updated successfully/);
		assert.deepEqual(h.readDeployedState(), { sha: transientSha, image: transientImage });
		const transientInspects = h
			.readDockerLog()
			.map((line) => JSON.parse(line) as { args: string[]; appHead: string })
			.filter(
				(e) =>
					e.args[0] === 'inspect' &&
					e.args.includes(
						'{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}'
					) &&
					e.appHead === transientSha
			);
		assert.equal(
			transientInspects.length,
			4,
			'Expected created -> restarting -> starting -> healthy to poll 4 times'
		);
	} finally {
		await h.cleanup();
	}
});

test('captures last 60 redacted crash log lines to stderr right before rollback container recreation under isolated POSIX tools', async () => {
	const h = await createHarness();
	try {
		const initialState = h.readDeployedState();
		const ghToken = 'ghp_secretTestToken123';
		const ghAuthB64 = Buffer.from(`x-access-token:${ghToken}`, 'utf8').toString('base64');
		const proxySecret = 'tok-proxy-shared-val-longer';
		const oidcSecret = 'tok-oidc-client-val';
		const openaiSecret = 'tok-openai-oauth-val';
		const oauthEncKey = 'tok-oauth-enc-key+base64/==';
		const resendKey = 'tok-proxy-shared'; // shorter prefix of proxySecret to test longest-first redaction
		const braveKey = 'tok-brave*glob?[chars]\\val';
		const whisperKey = 'tok-whisper-voice-val';

		writeFileSync(
			join(h.appDir, '.env'),
			[
				'ORIGIN=https://eat.flavorithm.test',
				'# Commented line must be ignored',
				`FLAVORITHM_PROXY_SHARED_SECRET="${proxySecret}"`,
				`export FLAVORITHM_OIDC_CLIENT_SECRET = '${oidcSecret}'`,
				`OPENAI_OAUTH_CLIENT_SECRET=${openaiSecret} # inline comment`,
				`FLAVORITHM_OAUTH_ENCRYPTION_KEY=${oauthEncKey}`,
				`RESEND_API_KEY=${resendKey}`,
				'BRAVE_SEARCH_API_KEY=   ',
				'WHISPER_API_KEY=""'
			].join('\r\n') + '\r\n'
		);

		const eightyLines: string[] = [];
		for (let lineNum = 1; lineNum <= 80; lineNum += 1) {
			eightyLines.push(`log-line-${lineNum}: normal diagnostic entry`);
		}
		eightyLines[75] = `auth-leak token=${ghToken} basic=${ghAuthB64}`;
		eightyLines[76] = `dotenv-leak proxy=${proxySecret} short=${resendKey} oidc=${oidcSecret} openai=${openaiSecret} enc=${oauthEncKey}`;
		eightyLines[77] = `env-leak brave=${braveKey} whisper=${whisperKey}`;

		const crashingImage = 'sha256:c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3';
		const crashingSha = h.commitAndPush({ 'version.txt': 'crash-with-secrets\n' }, 'Crash build');
		h.passWorkflowGates(crashingSha);
		h.clearDockerLog();
		h.writeDockerState({
			nextBuildImage: crashingImage,
			imageStatusMap: {
				[crashingImage]: 'exited'
			},
			imageHealthMap: {
				[crashingImage]: 'starting'
			},
			imageLogsMap: {
				[crashingImage]: `${eightyLines.join('\n')}\n`
			}
		});

		const res = await h.runUpdater({
			useIsolatedTools: true,
			env: {
				FLAVORITHM_GITHUB_TOKEN: ghToken,
				BRAVE_SEARCH_API_KEY: braveKey,
				WHISPER_API_KEY: `  ${whisperKey}  `
			}
		});
		assert.equal(res.code, 0, res.stderr);
		assert.match(res.stdout, /Rollback to .* succeeded/);
		assert.deepEqual(h.readDeployedState(), initialState);

		// Verify tail=60 omits lines 1..20 and includes lines 21..80
		assert.doesNotMatch(res.stderr, /\blog-line-20:/);
		assert.match(res.stderr, /\blog-line-21:/);
		assert.match(res.stderr, /\blog-line-80:/);

		// Verify every secret value (including base64 git auth, longest-first prefix overlap, and glob metacharacters) is redacted
		for (const secret of [
			ghToken,
			ghAuthB64,
			proxySecret,
			oidcSecret,
			openaiSecret,
			oauthEncKey,
			resendKey,
			braveKey,
			whisperKey
		]) {
			assert.equal(
				res.stderr.includes(secret),
				false,
				`Expected secret to be redacted from stderr: ${secret}`
			);
		}
		assert.match(res.stderr, /auth-leak token=\[redacted\] basic=\[redacted\]/);
		assert.match(
			res.stderr,
			/dotenv-leak proxy=\[redacted\] short=\[redacted\] oidc=\[redacted\] openai=\[redacted\] enc=\[redacted\]/
		);
		assert.match(res.stderr, /env-leak brave=\[redacted\] whisper=\[redacted\]/);

		// Verify exact Docker command order: retag rollback -> logs --tail 60 flavorithm -> compose up -d --no-deps flavorithm
		const entries = h
			.readDockerLog()
			.map((line) => JSON.parse(line) as { args: string[]; appHead: string });
		const retagIdx = entries.findIndex(
			(e) =>
				e.args[0] === 'tag' &&
				e.args[1] === 'flavorithm:rollback' &&
				e.args[2] === 'flavorithm:local'
		);
		const logsIdx = entries.findIndex((e) => e.args[0] === 'logs');
		const rollbackUpIdx = entries.findIndex(
			(e, idx) => idx > retagIdx && e.args[0] === 'compose' && e.args.includes('up')
		);
		assert.ok(retagIdx >= 0, 'Expected docker tag flavorithm:rollback flavorithm:local');
		assert.equal(
			logsIdx,
			retagIdx + 1,
			'Expected docker logs immediately after retagging flavorithm:local'
		);
		assert.deepEqual(entries[logsIdx].args, ['logs', '--tail', '60', 'flavorithm']);
		assert.equal(
			rollbackUpIdx,
			logsIdx + 1,
			'Expected docker logs right before rollback docker compose up -d --no-deps flavorithm'
		);
	} finally {
		await h.cleanup();
	}
});

test('updater container repairs legacy root files, drops privileges for updates and rollbacks, and preserves host git access', async (t) => {
	const dockerProbe = spawnSync('docker', ['info'], { encoding: 'utf8' });
	if (dockerProbe.status !== 0) {
		t.skip('Docker daemon unavailable');
		return;
	}
	const hostUid = process.getuid?.();
	const hostGid = process.getgid?.();
	if (hostUid === undefined || hostGid === undefined || hostUid === 0) {
		t.skip('Requires non-root POSIX host user');
		return;
	}

	const imageTag = 'flavorithm-updater:ci';
	const buildRes = spawnSync(
		'docker',
		['build', '--file', updaterDockerfilePath, '--tag', imageTag, resolve('deploy/skynet')],
		{ encoding: 'utf8' }
	);
	assert.equal(buildRes.status, 0, buildRes.stderr);

	const workDir = mkdtempSync(join(tmpdir(), 'flavorithm-updater-docker-'));
	const originDir = join(workDir, 'origin.git');
	const seedDir = join(workDir, 'seed');
	const appDir = join(workDir, 'app');
	const stateDir = join(workDir, 'state');
	const mockBinDir = join(workDir, 'mock-bin');
	const mockStateDir = join(workDir, 'mock-state');

	let activeTargetSha = '';
	const server = createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://127.0.0.1');
		if (
			url.pathname === '/repos/sgerner/flavorithm/actions/runs' &&
			url.searchParams.get('head_sha') === activeTargetSha &&
			url.searchParams.get('event') === 'push' &&
			url.searchParams.get('branch') === 'main'
		) {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(
				JSON.stringify({
					total_count: 2,
					workflow_runs: [
						makeWorkflowRun(activeTargetSha, 'CI'),
						makeWorkflowRun(activeTargetSha, 'Security')
					]
				})
			);
			return;
		}
		res.writeHead(404);
		res.end('not found');
	});

	await new Promise<void>((resolveListen) => {
		server.listen(0, '127.0.0.1', () => resolveListen());
	});
	const address = server.address();
	assert.ok(address && typeof address === 'object');
	const apiPort = address.port;

	const runContainer = (args: string[]) =>
		new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveRun, reject) => {
			const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
			let stdout = '';
			let stderr = '';
			child.stdout.on('data', (chunk) => {
				stdout += chunk.toString();
			});
			child.stderr.on('data', (chunk) => {
				stderr += chunk.toString();
			});
			child.on('error', reject);
			child.on('close', (code) => resolveRun({ code, stdout, stderr }));
		});

	const collectRootOwnedPaths = (dir: string): string[] => {
		const found: string[] = [];
		const stack = [dir];
		while (stack.length > 0) {
			const current = stack.pop()!;
			const st = statSync(current);
			if (st.uid === 0) {
				found.push(current);
			}
			if (st.isDirectory()) {
				for (const entry of readdirSync(current)) {
					stack.push(join(current, entry));
				}
			}
		}
		return found;
	};

	try {
		mkdirSync(originDir, { recursive: true });
		mkdirSync(join(seedDir, 'deploy', 'skynet'), { recursive: true });
		mkdirSync(stateDir, { recursive: true });
		mkdirSync(mockBinDir, { recursive: true });
		mkdirSync(mockStateDir, { recursive: true });

		git(originDir, ['init', '--bare', '--initial-branch=main']);
		git(seedDir, ['init', '--initial-branch=main']);
		copyFileSync(realComposePath, join(seedDir, 'compose.yml'));
		copyFileSync(realOverridePath, join(seedDir, 'deploy', 'skynet', 'compose.override.yml'));
		copyFileSync(updaterDockerfilePath, join(seedDir, 'deploy', 'skynet', 'Dockerfile.updater'));
		copyFileSync(updaterEntrypointPath, join(seedDir, 'deploy', 'skynet', 'updater-entrypoint.sh'));
		chmodSync(join(seedDir, 'deploy', 'skynet', 'updater-entrypoint.sh'), 0o755);
		copyFileSync(updaterScriptPath, join(seedDir, 'deploy', 'skynet', 'update.sh'));
		chmodSync(join(seedDir, 'deploy', 'skynet', 'update.sh'), 0o755);
		writeFileSync(join(seedDir, 'release.txt'), 'v1\n');
		git(seedDir, ['add', '.']);
		git(seedDir, ['commit', '-m', 'Initial release']);
		const initialSha = git(seedDir, ['rev-parse', 'HEAD']);
		git(seedDir, ['push', originDir, 'HEAD:refs/heads/main']);

		git(workDir, ['clone', originDir, appDir]);
		writeFileSync(join(appDir, '.env'), 'ORIGIN=https://eat.flavorithm.test\n');

		const initialImage = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
		const healthyImage = 'sha256:2222222222222222222222222222222222222222222222222222222222222222';
		const brokenImage = 'sha256:3333333333333333333333333333333333333333333333333333333333333333';

		writeFileSync(join(mockStateDir, 'current-image'), `${initialImage}\n`);
		writeFileSync(join(mockStateDir, 'health'), 'healthy\n');

		const mockDockerScript = `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> /mock-state/docker.log
find_compose_subcmd() {
	shift
	while [ "$#" -gt 0 ]; do
		case "$1" in
			-p|-f|--project-name|--file|--env-file|--profile|--project-directory)
				shift 2
				;;
			-*)
				shift
				;;
			*)
				printf '%s' "$1"
				return 0
				;;
		esac
	done
	return 1
}
if [ "\${1:-}" = "compose" ]; then
	subcmd="$(find_compose_subcmd "$@" || true)"
	case "$subcmd" in
		config)
			exec /usr/local/bin/docker "$@"
			;;
		build)
			exit 0
			;;
		up)
			if [ -f /mock-state/rollback-next ]; then
				cp /mock-state/rollback-image /mock-state/current-image
				printf 'healthy\\n' > /mock-state/health
				rm -f /mock-state/rollback-next
			else
				printf '%s\\n' "$MOCK_NEXT_IMAGE" > /mock-state/current-image
				printf '%s\\n' "$MOCK_NEXT_HEALTH" > /mock-state/health
			fi
			exit 0
			;;
		*)
			printf 'unexpected docker compose invocation: %s\\n' "$*" >&2
			exit 1
			;;
	esac
fi
case "\${1:-}" in
	inspect)
		case "\${3:-}" in
			*Health*)
				health="$(cat /mock-state/health)"
				printf 'running|%s\\n' "$health"
				;;
			*Image*)
				cat /mock-state/current-image
				;;
			*)
				exit 1
				;;
		esac
		;;
	tag)
		if [ "\${2:-}" = "flavorithm:rollback" ] && [ "\${3:-}" = "flavorithm:local" ]; then
			touch /mock-state/rollback-next
		elif [ "\${3:-}" = "flavorithm:rollback" ]; then
			printf '%s\\n' "\${2:-}" > /mock-state/rollback-image
		fi
		exit 0
		;;
	logs)
		printf 'mock container logs\\n'
		exit 0
		;;
	*)
		printf 'unexpected docker invocation: %s\\n' "$*" >&2
		exit 1
		;;
esac
`;
		writeFileSync(join(mockBinDir, 'docker'), mockDockerScript);
		chmodSync(join(mockBinDir, 'docker'), 0o755);

		// Seed legacy root-owned (0:0) files inside both root-owned and host-owned 0700 directories under /state and /app
		const seedLegacy = await runContainer([
			'run',
			'--rm',
			'--entrypoint',
			'/bin/sh',
			'-v',
			`${appDir}:/app`,
			'-v',
			`${stateDir}:/state`,
			imageTag,
			'-eu',
			'-c',
			[
				`printf '%s\\n%s\\n' '${initialSha}' '${initialImage}' > /state/deployed-state`,
				'chmod 0600 /state/deployed-state',
				'mkdir -p /state/legacy-root-dir /app/legacy-root-dir /state/host-private-dir /app/host-private-dir',
				'printf "legacy\\n" > /state/legacy-root-dir/nested',
				'printf "legacy\\n" > /app/legacy-root-dir/nested',
				'printf "legacy\\n" > /state/host-private-dir/root-owned-file',
				'printf "legacy\\n" > /app/host-private-dir/root-owned-file',
				'printf "legacy\\n" > /app/.git/legacy-root-marker',
				'chmod 0600 /state/legacy-root-dir/nested /app/legacy-root-dir/nested /state/host-private-dir/root-owned-file /app/host-private-dir/root-owned-file /app/.git/legacy-root-marker',
				'chmod 0700 /state/legacy-root-dir /app/legacy-root-dir /state/host-private-dir /app/host-private-dir',
				`chown ${hostUid}:${hostGid} /state/host-private-dir /app/host-private-dir`
			].join(' && ')
		]);
		assert.equal(seedLegacy.code, 0, seedLegacy.stderr);
		assert.equal(statSync(join(stateDir, 'deployed-state')).uid, 0);
		assert.equal(statSync(join(stateDir, 'host-private-dir')).uid, hostUid);
		assert.equal(statSync(join(stateDir, 'host-private-dir')).mode & 0o777, 0o700);
		assert.equal(statSync(join(stateDir, 'host-private-dir', 'root-owned-file')).uid, 0);
		assert.equal(statSync(join(appDir, 'host-private-dir')).uid, hostUid);
		assert.equal(statSync(join(appDir, 'host-private-dir')).mode & 0o777, 0o700);
		assert.equal(statSync(join(appDir, 'host-private-dir', 'root-owned-file')).uid, 0);

		const capabilityArgs = [
			'--cap-drop',
			'ALL',
			'--cap-add',
			'CHOWN',
			'--cap-add',
			'DAC_READ_SEARCH',
			'--cap-add',
			'SETGID',
			'--cap-add',
			'SETPCAP',
			'--cap-add',
			'SETUID',
			'--security-opt',
			'no-new-privileges:true'
		];

		const runUpdaterInContainer = (nextImage: string, nextHealth: string) =>
			runContainer([
				'run',
				'--rm',
				'--init',
				'--network',
				'host',
				'--read-only',
				'--tmpfs',
				'/tmp:rw,noexec,nosuid,size=32m,mode=1777',
				...capabilityArgs,
				'-w',
				'/app',
				'-v',
				`${appDir}:/app`,
				'-v',
				`${stateDir}:/state`,
				'-v',
				`${originDir}:/origin.git:ro`,
				'-v',
				`${mockBinDir}:/mock-bin:ro`,
				'-v',
				`${mockStateDir}:/mock-state`,
				'-e',
				'PATH=/mock-bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
				'-e',
				`MOCK_NEXT_IMAGE=${nextImage}`,
				'-e',
				`MOCK_NEXT_HEALTH=${nextHealth}`,
				'-e',
				'FLAVORITHM_UPDATE_INTERVAL_SECONDS=0',
				'-e',
				'FLAVORITHM_UPDATE_COMMAND_TIMEOUT_SECONDS=30',
				'-e',
				'FLAVORITHM_UPDATE_BRANCH=main',
				'-e',
				'FLAVORITHM_UPDATE_REPO_URL=https://github.com/sgerner/flavorithm.git',
				'-e',
				`FLAVORITHM_GITHUB_API_URL=http://127.0.0.1:${apiPort}`,
				'-e',
				'FLAVORITHM_HEALTH_MAX_ATTEMPTS=2',
				'-e',
				'FLAVORITHM_HEALTH_INTERVAL_SECONDS=0',
				'-e',
				'FLAVORITHM_UPDATE_MAX_POLLS=1',
				'-e',
				'GIT_CONFIG_COUNT=2',
				'-e',
				'GIT_CONFIG_KEY_0=url./origin.git.insteadOf',
				'-e',
				'GIT_CONFIG_VALUE_0=https://github.com/sgerner/flavorithm.git',
				'-e',
				'GIT_CONFIG_KEY_1=safe.directory',
				'-e',
				'GIT_CONFIG_VALUE_1=/origin.git',
				imageTag,
				'/bin/sh',
				'/app/deploy/skynet/update.sh'
			]);

		// Part 1: Repair legacy 0:0 files/dirs and deploy a healthy commit as the host owner
		writeFileSync(join(seedDir, 'release.txt'), 'v2\n');
		git(seedDir, ['add', 'release.txt']);
		git(seedDir, ['commit', '-m', 'Healthy v2']);
		const targetSha = git(seedDir, ['rev-parse', 'HEAD']);
		git(seedDir, ['push', originDir, 'HEAD:refs/heads/main']);
		activeTargetSha = targetSha;

		const updateRes = await runUpdaterInContainer(healthyImage, 'healthy');
		assert.equal(updateRes.code, 0, `${updateRes.stdout}\n${updateRes.stderr}`);
		assert.match(
			updateRes.stdout,
			new RegExp(`Flavorithm updated successfully \\(${targetSha}\\)`)
		);
		assert.deepEqual(collectRootOwnedPaths(appDir), []);
		assert.deepEqual(collectRootOwnedPaths(stateDir), []);
		assert.equal(statSync(join(stateDir, 'deployed-state')).uid, hostUid);
		assert.equal(statSync(join(stateDir, 'deployed-state')).gid, hostGid);
		assert.equal(statSync(join(stateDir, 'deployed-state')).mode & 0o777, 0o644);
		assert.equal(
			readFileSync(join(stateDir, 'deployed-state'), 'utf8'),
			`${targetSha}\n${healthyImage}\n`
		);
		assert.equal(statSync(join(stateDir, 'legacy-root-dir', 'nested')).uid, hostUid);
		assert.equal(statSync(join(appDir, 'legacy-root-dir', 'nested')).uid, hostUid);
		assert.equal(statSync(join(stateDir, 'host-private-dir', 'root-owned-file')).uid, hostUid);
		assert.equal(statSync(join(appDir, 'host-private-dir', 'root-owned-file')).uid, hostUid);
		assert.equal(git(appDir, ['rev-parse', 'HEAD']), targetSha);
		git(appDir, ['fetch', '--no-tags', originDir, 'main']);

		// Verify all Linux capability sets are zeroed on both non-root and root-owned fallback paths
		const assertAllCapsZero = (statusOutput: string, label: string) => {
			for (const field of ['CapInh', 'CapPrm', 'CapEff', 'CapBnd', 'CapAmb']) {
				assert.match(
					statusOutput,
					new RegExp(`^${field}:\\s+0000000000000000$`, 'm'),
					`${label}: expected ${field} to be 0000000000000000, got:\n${statusOutput}`
				);
			}
		};

		const nonRootCapsRes = await runContainer([
			'run',
			'--rm',
			'--init',
			'--read-only',
			'--tmpfs',
			'/tmp:rw,noexec,nosuid,size=32m,mode=1777',
			...capabilityArgs,
			'-v',
			`${appDir}:/app`,
			'-v',
			`${stateDir}:/state`,
			imageTag,
			'/bin/sh',
			'-eu',
			'-c',
			'printf "uid=%s gid=%s\\n" "$(id -u)" "$(id -g)" && grep -E "^Cap(Inh|Prm|Eff|Bnd|Amb):" /proc/self/status'
		]);
		assert.equal(nonRootCapsRes.code, 0, nonRootCapsRes.stderr);
		assert.match(nonRootCapsRes.stdout, new RegExp(`^uid=${hostUid} gid=${hostGid}$`, 'm'));
		assertAllCapsZero(nonRootCapsRes.stdout, 'non-root path');

		const rootFallbackCapsRes = await runContainer([
			'run',
			'--rm',
			'--init',
			'--read-only',
			'--tmpfs',
			'/tmp:rw,noexec,nosuid,size=32m,mode=1777',
			'--tmpfs',
			'/app:rw,uid=0,gid=0,mode=0755',
			'--tmpfs',
			'/state:rw,uid=0,gid=0,mode=0755',
			...capabilityArgs,
			imageTag,
			'/bin/sh',
			'-eu',
			'-c',
			'printf "uid=%s gid=%s\\n" "$(id -u)" "$(id -g)" && grep -E "^Cap(Inh|Prm|Eff|Bnd|Amb):" /proc/self/status && printf "ok" > /state/probe && cat /state/probe'
		]);
		assert.equal(rootFallbackCapsRes.code, 0, rootFallbackCapsRes.stderr);
		assert.match(rootFallbackCapsRes.stdout, /^uid=0 gid=0$/m);
		assertAllCapsZero(rootFallbackCapsRes.stdout, 'root-owned fallback path');
		assert.match(rootFallbackCapsRes.stdout, /ok$/);

		// Part 2: Roll back an unhealthy commit as the host owner and verify 0644 failed-sha + host git access
		writeFileSync(join(seedDir, 'release.txt'), 'v3-broken\n');
		git(seedDir, ['add', 'release.txt']);
		git(seedDir, ['commit', '-m', 'Unhealthy v3']);
		const brokenSha = git(seedDir, ['rev-parse', 'HEAD']);
		git(seedDir, ['push', originDir, 'HEAD:refs/heads/main']);
		activeTargetSha = brokenSha;

		const rollbackRes = await runUpdaterInContainer(brokenImage, 'unhealthy');
		assert.equal(rollbackRes.code, 0, `${rollbackRes.stdout}\n${rollbackRes.stderr}`);
		assert.match(rollbackRes.stdout, new RegExp(`Rollback to ${targetSha} succeeded`));
		assert.deepEqual(collectRootOwnedPaths(appDir), []);
		assert.deepEqual(collectRootOwnedPaths(stateDir), []);
		assert.equal(statSync(join(stateDir, 'failed-sha')).uid, hostUid);
		assert.equal(statSync(join(stateDir, 'failed-sha')).mode & 0o777, 0o644);
		assert.equal(readFileSync(join(stateDir, 'failed-sha'), 'utf8').trim(), brokenSha);
		assert.equal(git(appDir, ['rev-parse', 'HEAD']), targetSha);
		git(appDir, ['fetch', '--no-tags', originDir, 'main']);
	} finally {
		await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
		// Non-root host cleanup must succeed without a root helper container
		rmSync(workDir, { recursive: true, force: true });
	}
});

test('retries transient image build errors within the same poll and redacts configured secrets from failed build stderr under isolated tools', async () => {
	const h = await createHarness();
	try {
		const nextImage = 'sha256:3030303030303030303030303030303030303030303030303030303030303030';
		const ghToken = 'tok-build-gh-secret';
		const proxySecret = 'ref-build-proxy-secret';
		writeFileSync(
			join(h.appDir, '.env'),
			`ORIGIN=https://eat.flavorithm.test\nFLAVORITHM_PROXY_SHARED_SECRET=${proxySecret}\n`
		);

		h.writeDockerState({
			nextBuildImage: nextImage,
			failBuildCount: 2,
			failBuildStderr: `ERROR: failed to solve: 503 Service Unavailable while pulling registry token=${ghToken} proxy=${proxySecret}\n`
		});

		const candidateSha = h.commitAndPush(
			{ 'version.txt': 'v2-transient-retry\n' },
			'Transient retry'
		);
		h.passWorkflowGates(candidateSha);
		h.clearDockerLog();

		const res = await h.runUpdater({
			useIsolatedTools: true,
			env: {
				FLAVORITHM_GITHUB_TOKEN: ghToken,
				FLAVORITHM_UPDATE_BUILD_MAX_RETRIES: '3',
				FLAVORITHM_UPDATE_BUILD_RETRY_BASE_DELAY_SECONDS: '0',
				FLAVORITHM_UPDATE_BUILD_MAX_RETRY_DELAY_SECONDS: '0',
				FLAVORITHM_UPDATE_BUILD_MAX_TOTAL_RETRY_DELAY_SECONDS: '0'
			}
		});
		assert.equal(res.code, 0, res.stderr);
		assert.match(
			res.stdout,
			/Image build failed transiently \(exit 1\); retrying in 0s \(retry 1\/3\)/
		);
		assert.match(
			res.stdout,
			/Image build failed transiently \(exit 1\); retrying in 0s \(retry 2\/3\)/
		);
		assert.match(res.stdout, /Flavorithm updated successfully/);

		assert.equal(res.stderr.includes(ghToken), false, 'Expected FLAVORITHM_GITHUB_TOKEN redacted');
		assert.equal(
			res.stderr.includes(proxySecret),
			false,
			'Expected FLAVORITHM_PROXY_SHARED_SECRET redacted'
		);
		assert.match(res.stderr, /token=\[redacted\] proxy=\[redacted\]/);

		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), candidateSha);
		assert.deepEqual(h.readDeployedState(), { sha: candidateSha, image: nextImage });
		assert.equal(existsSync(join(h.stateDir, 'failed-sha')), false);
		assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);

		const entries = h
			.readDockerLog()
			.map((line) => JSON.parse(line) as { args: string[]; appHead: string });
		const buildCalls = entries.filter((e) => e.args[0] === 'compose' && e.args.includes('build'));
		assert.equal(buildCalls.length, 3, 'Expected 2 failed build attempts plus 1 successful retry');
		for (const call of buildCalls) {
			assert.equal(call.args.includes('--pull'), true);
			assert.equal(call.args.includes('flavorithm'), true);
		}
	} finally {
		await h.cleanup();
	}
});

test('resets /app without recreating healthy container or recording failed-sha when transient build retries are exhausted, then recovers on next poll', async () => {
	const h = await createHarness();
	try {
		const { sha: initialSha, image: initialImage } = h.readDeployedState();
		const nextImage = 'sha256:4040404040404040404040404040404040404040404040404040404040404040';

		h.writeDockerState({
			nextBuildImage: nextImage,
			failBuild: true,
			failBuildStderr:
				'ERROR: toomanyrequests: HTTP 429 Too Many Requests from registry-1.docker.io\n'
		});

		const candidateSha = h.commitAndPush(
			{ 'version.txt': 'v2-multi-poll\n' },
			'Multi-poll recovery'
		);
		h.passWorkflowGates(candidateSha);
		h.clearDockerLog();

		const poll1 = await h.runUpdater({
			useIsolatedTools: true,
			env: {
				FLAVORITHM_UPDATE_BUILD_MAX_RETRIES: '1',
				FLAVORITHM_UPDATE_BUILD_RETRY_BASE_DELAY_SECONDS: '0',
				FLAVORITHM_UPDATE_BUILD_MAX_RETRY_DELAY_SECONDS: '0',
				FLAVORITHM_UPDATE_BUILD_MAX_TOTAL_RETRY_DELAY_SECONDS: '0'
			}
		});
		assert.equal(poll1.code, 0, poll1.stderr);
		assert.match(poll1.stdout, /Image build failed transiently after 2 attempts/);
		assert.match(poll1.stdout, /keeping healthy container running and retrying/);

		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialSha);
		assert.deepEqual(h.readDeployedState(), { sha: initialSha, image: initialImage });
		assert.equal(
			existsSync(join(h.stateDir, 'failed-sha')),
			false,
			'Must not record failed-sha on exhausted transient build errors'
		);
		assert.equal(
			existsSync(join(h.stateDir, 'rollback-pending')),
			false,
			'Must clear rollback-pending after clean /app reset'
		);

		const poll1Entries = h
			.readDockerLog()
			.map((line) => JSON.parse(line) as { args: string[]; appHead: string });
		const poll1Builds = poll1Entries.filter(
			(e) => e.args[0] === 'compose' && e.args.includes('build')
		);
		const poll1Ups = poll1Entries.filter((e) => e.args[0] === 'compose' && e.args.includes('up'));
		assert.equal(poll1Builds.length, 2, 'Expected initial attempt + 1 retry');
		assert.equal(
			poll1Ups.length,
			0,
			'Must not recreate already-healthy container on transient build failure'
		);

		// Poll 2: upstream registry recovers
		h.writeDockerState({ failBuild: false });
		h.clearDockerLog();
		const poll2 = await h.runUpdater({
			useIsolatedTools: true,
			env: {
				FLAVORITHM_UPDATE_BUILD_MAX_RETRIES: '1',
				FLAVORITHM_UPDATE_BUILD_RETRY_BASE_DELAY_SECONDS: '0'
			}
		});
		assert.equal(poll2.code, 0, poll2.stderr);
		assert.match(poll2.stdout, /Flavorithm updated successfully/);
		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), candidateSha);
		assert.deepEqual(h.readDeployedState(), { sha: candidateSha, image: nextImage });
		assert.equal(existsSync(join(h.stateDir, 'failed-sha')), false);
	} finally {
		await h.cleanup();
	}
});

test('treats timeout exit codes 124 and 143 as transient, falls back to rollback when container is unhealthy, and clears rollback-pending when deployed_sha is empty', async () => {
	const h = await createHarness();
	try {
		const { sha: initialSha, image: initialImage } = h.readDeployedState();
		const candidateSha = h.commitAndPush({ 'version.txt': 'v2-timeout-cases\n' }, 'Timeout cases');
		h.passWorkflowGates(candidateSha);

		// Part A: GNU (124) and BusyBox (143) timeout exit codes are transient even when prior stderr mentions unauthorized/forbidden
		const timeoutCases = [
			{ exitCode: 124 as const, stderr: '', label: 'GNU timeout 124 with empty stderr' },
			{ exitCode: 143 as const, stderr: '', label: 'BusyBox timeout 143 with empty stderr' },
			{
				exitCode: 124 as const,
				stderr: 'WARN: prior build step logged unauthorized token hint before hanging\n',
				label: 'GNU timeout 124 with unauthorized in stderr'
			},
			{
				exitCode: 143 as const,
				stderr: 'WARN: prior build step logged forbidden route check before SIGTERM\n',
				label: 'BusyBox timeout 143 with forbidden in stderr'
			}
		] as const;

		for (const timeoutCase of timeoutCases) {
			h.writeDockerState({
				failBuild: true,
				failBuildStderr: timeoutCase.stderr,
				failBuildExitCode: timeoutCase.exitCode,
				containerStatus: 'running',
				containerHealth: 'healthy'
			});
			h.clearDockerLog();
			const res = await h.runUpdater({
				useIsolatedTools: true,
				env: {
					FLAVORITHM_UPDATE_BUILD_MAX_RETRIES: '1',
					FLAVORITHM_UPDATE_BUILD_RETRY_BASE_DELAY_SECONDS: '0'
				}
			});
			assert.equal(res.code, 0, `${timeoutCase.label}: ${res.stderr}`);
			assert.match(res.stdout, new RegExp(`exit ${timeoutCase.exitCode}`));
			assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialSha);
			assert.equal(existsSync(join(h.stateDir, 'failed-sha')), false);
			assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);
			const entries = h
				.readDockerLog()
				.map((line) => JSON.parse(line) as { args: string[]; appHead: string });
			assert.equal(
				entries.filter((e) => e.args[0] === 'compose' && e.args.includes('build')).length,
				2,
				`Expected retry on ${timeoutCase.label}`
			);
			assert.equal(
				entries.filter((e) => e.args[0] === 'compose' && e.args.includes('up')).length,
				0,
				`Expected no container recreation when healthy on ${timeoutCase.label}`
			);
		}

		// Part B: If container is not healthy after exhausted transient retries, fall back to rollback_to_deployed "" without writing failed-sha
		h.writeDockerState({
			failBuild: true,
			failBuildStderr: 'npm error code ECONNRESET\n',
			failBuildExitCode: 1,
			containerStatus: 'running',
			containerHealth: 'unhealthy'
		});
		h.clearDockerLog();
		const unhealthyRes = await h.runUpdater({
			useIsolatedTools: true,
			env: {
				FLAVORITHM_UPDATE_BUILD_MAX_RETRIES: '0',
				FLAVORITHM_UPDATE_BUILD_RETRY_BASE_DELAY_SECONDS: '0'
			}
		});
		assert.equal(unhealthyRes.code, 0, unhealthyRes.stderr);
		assert.match(unhealthyRes.stdout, /not healthy.*falling back to rollback/);
		assert.match(unhealthyRes.stdout, /Rollback to .* succeeded/);
		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialSha);
		assert.equal(existsSync(join(h.stateDir, 'failed-sha')), false);
		assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);
		assert.equal(h.readDockerState().containerHealth, 'healthy');
		assert.equal(h.readDockerState().containerImage, initialImage);

		// Part C: When deployed_sha is empty, remove rollback-pending without resetting /app or writing failed-sha
		rmSync(join(h.stateDir, 'deployed-state'), { force: true });
		h.writeDockerState({
			failBuild: true,
			failBuildStderr: 'ERROR: 502 Bad Gateway\n',
			failBuildExitCode: 1
		});
		const noDeployedRes = await h.runUpdater({
			useIsolatedTools: true,
			env: {
				FLAVORITHM_UPDATE_BUILD_MAX_RETRIES: '0',
				FLAVORITHM_UPDATE_BUILD_RETRY_BASE_DELAY_SECONDS: '0'
			}
		});
		assert.equal(noDeployedRes.code, 0, noDeployedRes.stderr);
		assert.match(noDeployedRes.stdout, /no valid deployed SHA; clearing pending rollback marker/);
		assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), candidateSha);
		assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);
		assert.equal(existsSync(join(h.stateDir, 'failed-sha')), false);
	} finally {
		await h.cleanup();
	}
});

test('records failed-sha immediately without retrying on deterministic build errors, permanent 401/403/404 errors, and hex digests containing 429 or 5xx', async () => {
	const cases = [
		{
			label: 'default deterministic failBuild',
			stderr: undefined
		},
		{
			label: 'permanent 401 unauthorized',
			stderr: 'ERROR: failed to authorize: 401 Unauthorized\n'
		},
		{
			label: 'permanent 403 forbidden',
			stderr: 'ERROR: 403 Forbidden: pull access denied for flavorithm\n'
		},
		{
			label: 'permanent 404 not found',
			stderr: 'npm error 404 Not Found - GET https://registry.npmjs.org/missing-pkg\n'
		},
		{
			label: 'hex digest containing 429 and 503',
			stderr:
				'ERROR: failed to solve: digest sha256:503429abcdef0123456789502429abcdef0123456789abcdef0123456789abcd compilation failed\n'
		},
		{
			label: 'compiler line:col containing 512',
			stderr: 'ERROR: src/routes/+page.svelte:512:4 Unexpected token during vite build\n'
		},
		{
			label: 'compiler tuple containing (502, 4)',
			stderr: 'ERROR: TypeScript syntax error at (502, 4) while compiling module\n'
		},
		{
			label: 'duration containing 500 ms',
			stderr: 'ERROR: vite build failed after 500 ms with non-zero exit code\n'
		},
		{
			label: 'compiler line:col containing 404 and tuple (403, 4)',
			stderr: 'ERROR: src/routes/+page.svelte:404:4 and (403, 4) failed in 401 ms\n'
		},
		{
			label: 'deterministic error containing eof_marker identifier',
			stderr: 'ERROR: parser failed at token: eof_marker in src/lib/parser.ts\n'
		}
	] as const;

	for (const testCase of cases) {
		const h = await createHarness();
		try {
			const { sha: initialSha, image: initialImage } = h.readDeployedState();
			const brokenSha = h.commitAndPush(
				{ 'version.txt': `broken-${testCase.label}\n` },
				`Broken build: ${testCase.label}`
			);
			h.passWorkflowGates(brokenSha);
			h.writeDockerState({
				failBuild: true,
				failBuildStderr: testCase.stderr
			});
			h.clearDockerLog();

			const res = await h.runUpdater({
				useIsolatedTools: true,
				env: {
					FLAVORITHM_UPDATE_BUILD_MAX_RETRIES: '3',
					FLAVORITHM_UPDATE_BUILD_RETRY_BASE_DELAY_SECONDS: '0'
				}
			});
			assert.equal(res.code, 0, `${testCase.label}: ${res.stderr}`);
			assert.match(res.stdout, /aborting without retry/);
			assert.match(res.stdout, /Rollback to .* succeeded/);
			assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), initialSha);
			assert.deepEqual(h.readDeployedState(), { sha: initialSha, image: initialImage });
			assert.equal(
				readFileSync(join(h.stateDir, 'failed-sha'), 'utf8').trim(),
				brokenSha,
				`${testCase.label}: expected failed-sha to be recorded`
			);
			assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);

			const entries = h
				.readDockerLog()
				.map((line) => JSON.parse(line) as { args: string[]; appHead: string });
			const buildCalls = entries.filter((e) => e.args[0] === 'compose' && e.args.includes('build'));
			assert.equal(
				buildCalls.length,
				1,
				`${testCase.label}: must not retry non-transient build error`
			);
		} finally {
			await h.cleanup();
		}
	}
});

test('retries real HTTP 500/502/503/504/429 registry and gateway errors and normalizes leading-zero retry integers', async () => {
	const transientCases = [
		{
			label: 'HTTP 500 status',
			stderr: 'ERROR: failed to solve: received unexpected HTTP status: 500\n'
		},
		{
			label: 'HTTP 502 status',
			stderr: 'ERROR: failed to solve: received unexpected HTTP status: 502\n'
		},
		{
			label: 'HTTP 503 registry status',
			stderr:
				'ERROR: unexpected status from GET request to https://registry-1.docker.io/v2/library/node/manifests/24: 503\n'
		},
		{
			label: 'HTTP 504 gateway time-out',
			stderr: 'ERROR: HTTP/1.1 504 Gateway Time-out\n'
		},
		{
			label: 'HTTP/2 429 rate limit',
			stderr: 'ERROR: HTTP/2 429 from registry-1.docker.io\n'
		},
		{
			label: 'transient 503 alongside unrelated line:col 404 tuple',
			stderr:
				'WARN: check src/routes/+page.svelte:404:4 (403, 4) 401 ms\nERROR: failed to solve: received unexpected HTTP status: 503\n'
		},
		{
			label: 'Docker/BuildKit unexpected EOF',
			stderr: 'ERROR: failed to copy: httpReadSeeker: failed open: unexpected EOF\n'
		},
		{
			label: 'Go io.EOF registry drop',
			stderr:
				'ERROR: failed to do request: Head "https://registry-1.docker.io/v2/library/node/manifests/24": EOF\n'
		},
		{
			label: 'BuildKit context canceled',
			stderr: 'ERROR: failed to solve: Canceled: context canceled\n'
		},
		{
			label: 'npm FETCH_ERROR',
			stderr: 'npm error code FETCH_ERROR\nnpm error errno FETCH_ERROR\n'
		},
		{
			label: 'npm Unexpected end of JSON input',
			stderr: 'npm error Unexpected end of JSON input while parsing near "...truncated"\n'
		}
	] as const;

	for (const testCase of transientCases) {
		const h = await createHarness();
		try {
			const nextImage = 'sha256:5050505050505050505050505050505050505050505050505050505050505050';
			h.writeDockerState({
				nextBuildImage: nextImage,
				failBuildCount: 1,
				failBuildStderr: testCase.stderr
			});

			const candidateSha = h.commitAndPush(
				{ 'version.txt': `retry-${testCase.label}\n` },
				`Retry: ${testCase.label}`
			);
			h.passWorkflowGates(candidateSha);
			h.clearDockerLog();

			const res = await h.runUpdater({
				useIsolatedTools: true,
				env: {
					FLAVORITHM_UPDATE_BUILD_MAX_RETRIES: '08',
					FLAVORITHM_UPDATE_BUILD_RETRY_BASE_DELAY_SECONDS: '00',
					FLAVORITHM_UPDATE_BUILD_MAX_RETRY_DELAY_SECONDS: '09',
					FLAVORITHM_UPDATE_BUILD_MAX_TOTAL_RETRY_DELAY_SECONDS: '09'
				}
			});
			assert.equal(res.code, 0, `${testCase.label}: ${res.stderr}`);
			assert.match(
				res.stdout,
				/Image build failed transiently \(exit 1\); retrying in 0s \(retry 1\/8\)/,
				`${testCase.label}: expected leading-zero retry budget 08 to normalize to 8`
			);
			assert.match(res.stdout, /Flavorithm updated successfully/);
			assert.equal(git(h.appDir, ['rev-parse', 'HEAD']), candidateSha);
			assert.deepEqual(h.readDeployedState(), { sha: candidateSha, image: nextImage });
			assert.equal(existsSync(join(h.stateDir, 'failed-sha')), false);
			assert.equal(existsSync(join(h.stateDir, 'rollback-pending')), false);
		} finally {
			await h.cleanup();
		}
	}

	// Verify 08/09 non-zero retry delays also evaluate safely in POSIX arithmetic without octal failure
	const budgetHarness = await createHarness();
	try {
		const { sha: initialSha } = budgetHarness.readDeployedState();
		const candidateSha = budgetHarness.commitAndPush(
			{ 'version.txt': 'octal-budget-check\n' },
			'Octal budget check'
		);
		budgetHarness.passWorkflowGates(candidateSha);
		budgetHarness.writeDockerState({
			failBuild: true,
			failBuildStderr: 'ERROR: HTTP/2 503\n'
		});

		const res = await budgetHarness.runUpdater({
			useIsolatedTools: true,
			env: {
				FLAVORITHM_UPDATE_BUILD_MAX_RETRIES: '09',
				FLAVORITHM_UPDATE_BUILD_RETRY_BASE_DELAY_SECONDS: '08',
				FLAVORITHM_UPDATE_BUILD_MAX_RETRY_DELAY_SECONDS: '09',
				FLAVORITHM_UPDATE_BUILD_MAX_TOTAL_RETRY_DELAY_SECONDS: '00'
			}
		});
		assert.equal(res.code, 0, res.stderr);
		assert.match(res.stdout, /transient retry delay budget exhausted/);
		assert.equal(git(budgetHarness.appDir, ['rev-parse', 'HEAD']), initialSha);
		assert.equal(existsSync(join(budgetHarness.stateDir, 'failed-sha')), false);
	} finally {
		await budgetHarness.cleanup();
	}
});

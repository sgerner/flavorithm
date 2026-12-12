import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { hash } from 'node:crypto';
import {
	chmodSync,
	copyFileSync,
	existsSync,
	globSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_TEST_GLOB } from '../scripts/run-tests.mjs';
import { validateShellScript, verifyShellScripts } from '../scripts/verify-shell-scripts.mjs';

const preCommitHookPath = resolve('.husky/pre-commit');
const verifyShellScriptsPath = resolve('scripts/verify-shell-scripts.mjs');

const setupWhisperScriptPath = resolve('deploy/skynet/setup-whisper.sh');
const updaterScriptPath = resolve('deploy/skynet/update.sh');
const realComposePath = resolve('compose.yml');
const realOverridePath = resolve('deploy/skynet/compose.override.yml');
const packageJsonPath = resolve('package.json');
const agentsDocPath = resolve('AGENTS.md');
const dockerDeploymentDocPath = resolve('docs/docker-deployment.md');

interface ContainerSnapshot {
	status: string;
	health?: string | null;
}

interface DockerMockState {
	whisperSequence: ContainerSnapshot[];
	appSequence: ContainerSnapshot[];
	whisperInspectIndex: number;
	appInspectIndex: number;
	whisperLogs: string;
	appLogs: string;
	failConfig?: boolean;
	failPull?: boolean;
	failUp?: boolean;
}

interface CurlMockState {
	payload: string;
	exitCode: number;
	omitOutput?: boolean;
}

interface LoggedCommand {
	args: string[];
	cwd: string;
}

interface SetupWhisperHarness {
	rootDir: string;
	stackDir: string;
	modelDir: string;
	modelPayload: string;
	modelSha256: string;
	readCurlLog: () => LoggedCommand[];
	clearCurlLog: () => void;
	readDockerLog: () => LoggedCommand[];
	clearDockerLog: () => void;
	writeCurlState: (patch: Partial<CurlMockState>) => void;
	writeDockerState: (patch: Partial<DockerMockState>) => void;
	runSetupWhisper: (options?: {
		env?: Record<string, string | undefined>;
		omitDefaultTestEnv?: boolean;
		useRealCurl?: boolean;
		omitSha256sum?: boolean;
	}) => Promise<{ code: number | null; stdout: string; stderr: string }>;
	cleanup: () => void;
}

function findCommand(name: string): string {
	const res = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' });
	assert.equal(res.status, 0, `Missing required host tool: ${name}`);
	return res.stdout.trim();
}

function createHarness(): SetupWhisperHarness {
	const rootDir = mkdtempSync(join(tmpdir(), 'flavorithm-setup-whisper-test-'));
	const stackDir = join(rootDir, 'stack');
	const modelDir = join(rootDir, 'appdata', 'flavorithm-whisper');
	const binDir = join(rootDir, 'bin');
	const curlStateFile = join(rootDir, 'curl-state.json');
	const curlLogFile = join(rootDir, 'curl-commands.log');
	const dockerStateFile = join(rootDir, 'docker-state.json');
	const dockerLogFile = join(rootDir, 'docker-commands.log');

	mkdirSync(join(stackDir, 'deploy', 'skynet'), { recursive: true });
	mkdirSync(binDir, { recursive: true });

	copyFileSync(realComposePath, join(stackDir, 'compose.yml'));
	copyFileSync(realOverridePath, join(stackDir, 'deploy', 'skynet', 'compose.override.yml'));
	copyFileSync(setupWhisperScriptPath, join(stackDir, 'deploy', 'skynet', 'setup-whisper.sh'));
	chmodSync(join(stackDir, 'deploy', 'skynet', 'setup-whisper.sh'), 0o755);
	writeFileSync(join(stackDir, '.env'), 'ORIGIN=https://eat.flavorithm.test\n');

	const modelPayload = 'synthetic-ggml-base-model-binary-fixture\n';
	const modelSha256 = hash('sha256', modelPayload, 'hex');

	const initialCurlState: CurlMockState = {
		payload: modelPayload,
		exitCode: 0,
		omitOutput: false
	};
	writeFileSync(curlStateFile, JSON.stringify(initialCurlState, null, 2));
	writeFileSync(curlLogFile, '');

	const initialDockerState: DockerMockState = {
		whisperSequence: [{ status: 'running', health: 'healthy' }],
		appSequence: [{ status: 'running', health: 'healthy' }],
		whisperInspectIndex: 0,
		appInspectIndex: 0,
		whisperLogs: 'whisper container tail line\n',
		appLogs: 'flavorithm app container tail line\n',
		failConfig: false,
		failPull: false,
		failUp: false
	};
	writeFileSync(dockerStateFile, JSON.stringify(initialDockerState, null, 2));
	writeFileSync(dockerLogFile, '');

	const mockCurlMjs = join(binDir, 'mock-curl.mjs');
	writeFileSync(
		mockCurlMjs,
		`import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const statePath = process.env.MOCK_CURL_STATE_FILE;
const logPath = process.env.MOCK_CURL_LOG_FILE;
const args = process.argv.slice(2);
const state = JSON.parse(readFileSync(statePath, 'utf8'));

appendFileSync(logPath, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');

if (state.exitCode !== 0) {
	process.stderr.write('simulated curl failure\\n');
	process.exit(state.exitCode);
}

const outIdx = args.indexOf('--output');
if (outIdx >= 0 && args[outIdx + 1] && !state.omitOutput) {
	writeFileSync(args[outIdx + 1], state.payload);
}
process.exit(0);
`
	);

	const mockCurlSh = join(binDir, 'curl');
	writeFileSync(mockCurlSh, `#!/bin/sh\nexec "${process.execPath}" "${mockCurlMjs}" "$@"\n`);
	chmodSync(mockCurlSh, 0o755);

	const mockDockerMjs = join(binDir, 'mock-docker.mjs');
	writeFileSync(
		mockDockerMjs,
		`import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const statePath = process.env.MOCK_DOCKER_STATE_FILE;
const logPath = process.env.MOCK_DOCKER_LOG_FILE;
const args = process.argv.slice(2);
const state = JSON.parse(readFileSync(statePath, 'utf8'));

appendFileSync(logPath, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');

function saveState() {
	writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function renderFormat(fmt, snapshot) {
	const healthObj =
		snapshot.health !== undefined && snapshot.health !== null ? { Status: snapshot.health } : null;
	if (fmt === '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}') {
		return snapshot.status + '|' + (healthObj ? healthObj.Status : '');
	}
	if (fmt === '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}') {
		return healthObj ? healthObj.Status : snapshot.status;
	}
	return snapshot.status;
}

if (args[0] === 'compose') {
	const composeFiles = [];
	for (let i = 1; i < args.length; i += 1) {
		if (args[i] === '-f' && args[i + 1]) {
			composeFiles.push(args[i + 1]);
			i += 1;
		}
	}
	for (const file of composeFiles) {
		if (!existsSync(file)) {
			process.stderr.write('missing compose file: ' + file + '\\n');
			process.exit(1);
		}
	}
	if (composeFiles.length > 0 && !existsSync(join(dirname(composeFiles[0]), '.env'))) {
		process.stderr.write('missing .env\\n');
		process.exit(1);
	}
	if (args.includes('config')) {
		if (state.failConfig) process.exit(1);
		process.exit(0);
	}
	if (args.includes('pull')) {
		if (state.failPull) process.exit(1);
		process.exit(0);
	}
	if (args.includes('up')) {
		if (state.failUp) process.exit(1);
		process.exit(0);
	}
}

if (args[0] === 'inspect') {
	const fmtIdx = args.indexOf('--format');
	const fmt = fmtIdx >= 0 ? args[fmtIdx + 1] : '';
	const container = args[args.length - 1];
	if (container === 'flavorithm-whisper') {
		const seq = state.whisperSequence;
		if (!Array.isArray(seq) || seq.length === 0) process.exit(1);
		const idx = Math.min(state.whisperInspectIndex, seq.length - 1);
		const snap = seq[idx];
		state.whisperInspectIndex += 1;
		saveState();
		if (snap.status === 'missing') process.exit(1);
		process.stdout.write(renderFormat(fmt, snap) + '\\n');
		process.exit(0);
	}
	if (container === 'flavorithm') {
		const seq = state.appSequence;
		if (!Array.isArray(seq) || seq.length === 0) process.exit(1);
		const idx = Math.min(state.appInspectIndex, seq.length - 1);
		const snap = seq[idx];
		state.appInspectIndex += 1;
		saveState();
		if (snap.status === 'missing') process.exit(1);
		process.stdout.write(renderFormat(fmt, snap) + '\\n');
		process.exit(0);
	}
	process.exit(1);
}

if (args[0] === 'logs') {
	const container = args[args.length - 1];
	if (container === 'flavorithm-whisper') {
		process.stdout.write(state.whisperLogs);
		process.exit(0);
	}
	if (container === 'flavorithm') {
		process.stdout.write(state.appLogs);
		process.exit(0);
	}
	process.exit(1);
}

process.stderr.write('Unsupported mock docker command: ' + args.join(' ') + '\\n');
process.exit(1);
`
	);

	const mockDockerSh = join(binDir, 'docker');
	writeFileSync(mockDockerSh, `#!/bin/sh\nexec "${process.execPath}" "${mockDockerMjs}" "$@"\n`);
	chmodSync(mockDockerSh, 0o755);

	function readJsonLines(filePath: string): LoggedCommand[] {
		const raw = readFileSync(filePath, 'utf8').trim();
		if (!raw) return [];
		return raw.split('\n').map((line) => JSON.parse(line) as LoggedCommand);
	}

	function readCurlLog(): LoggedCommand[] {
		return readJsonLines(curlLogFile);
	}

	function clearCurlLog() {
		writeFileSync(curlLogFile, '');
	}

	function readDockerLog(): LoggedCommand[] {
		return readJsonLines(dockerLogFile);
	}

	function clearDockerLog() {
		writeFileSync(dockerLogFile, '');
	}

	function writeCurlState(patch: Partial<CurlMockState>) {
		const current = JSON.parse(readFileSync(curlStateFile, 'utf8')) as CurlMockState;
		writeFileSync(curlStateFile, JSON.stringify({ ...current, ...patch }, null, 2));
	}

	function writeDockerState(patch: Partial<DockerMockState>) {
		const current = JSON.parse(readFileSync(dockerStateFile, 'utf8')) as DockerMockState;
		writeFileSync(
			dockerStateFile,
			JSON.stringify(
				{
					...current,
					whisperInspectIndex: 0,
					appInspectIndex: 0,
					...patch
				},
				null,
				2
			)
		);
	}

	async function runSetupWhisper(options?: {
		env?: Record<string, string | undefined>;
		omitDefaultTestEnv?: boolean;
		useRealCurl?: boolean;
		omitSha256sum?: boolean;
	}) {
		const isolatedDir = mkdtempSync(join(rootDir, 'isolated-bin-'));
		const hostTools = ['sh', 'mkdir', 'rm', 'mv', 'chmod', 'sleep'];
		if (!options?.omitSha256sum) {
			hostTools.push('sha256sum');
		}
		for (const cmd of hostTools) {
			symlinkSync(findCommand(cmd), join(isolatedDir, cmd));
		}
		if (options?.useRealCurl) {
			symlinkSync(findCommand('curl'), join(isolatedDir, 'curl'));
		} else {
			symlinkSync(mockCurlSh, join(isolatedDir, 'curl'));
		}
		symlinkSync(mockDockerSh, join(isolatedDir, 'docker'));

		const baseEnv: NodeJS.ProcessEnv = {
			...process.env,
			PATH: isolatedDir,
			MOCK_CURL_STATE_FILE: curlStateFile,
			MOCK_CURL_LOG_FILE: curlLogFile,
			MOCK_DOCKER_STATE_FILE: dockerStateFile,
			MOCK_DOCKER_LOG_FILE: dockerLogFile,
			FLAVORITHM_STACK_DIR: stackDir,
			FLAVORITHM_WHISPER_MODEL_DIR: modelDir,
			FLAVORITHM_WHISPER_MODEL_SHA256: modelSha256
		};

		if (!options?.omitDefaultTestEnv) {
			baseEnv.FLAVORITHM_HEALTH_MAX_ATTEMPTS = '4';
			baseEnv.FLAVORITHM_HEALTH_INTERVAL_SECONDS = '0';
		}

		if (options?.env) {
			for (const [key, value] of Object.entries(options.env)) {
				if (value === undefined) {
					delete baseEnv[key];
				} else {
					baseEnv[key] = value;
				}
			}
		}

		return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveRun) => {
			const child = spawn('/bin/sh', [join(stackDir, 'deploy', 'skynet', 'setup-whisper.sh')], {
				cwd: rootDir,
				env: baseEnv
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
				rmSync(isolatedDir, { recursive: true, force: true });
				resolveRun({ code, stdout, stderr });
			});
		});
	}

	function cleanup() {
		rmSync(rootDir, { recursive: true, force: true });
	}

	return {
		rootDir,
		stackDir,
		modelDir,
		modelPayload,
		modelSha256,
		readCurlLog,
		clearCurlLog,
		readDockerLog,
		clearDockerLog,
		writeCurlState,
		writeDockerState,
		runSetupWhisper,
		cleanup
	};
}

test('package.json scripts.check validates .husky/pre-commit and deploy/skynet/*.sh syntax and POSIX portability', () => {
	const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
		scripts?: Record<string, string>;
	};
	const checkScript = pkg.scripts?.check ?? '';
	const testScript = pkg.scripts?.test ?? '';

	assert.match(
		checkScript,
		/\bsvelte-check\s+--tsconfig\s+\.\/tsconfig\.json\s+--fail-on-warnings\b/
	);
	assert.match(
		checkScript,
		/\bfor\s+f\s+in\s+\.husky\/pre-commit\s+deploy\/skynet\/\*\.sh;\s*do\s+sh\s+-n\s+"\$f"\s*\|\|\s*exit\s+1;\s*done\b/
	);
	assert.match(checkScript, /\bnode\s+scripts\/verify-shell-scripts\.mjs\b/);
	assert.equal(testScript, 'node scripts/run-tests.mjs');

	const matchedTests = globSync(DEFAULT_TEST_GLOB).map((entry) => entry.replaceAll('\\', '/'));
	assert.ok(
		matchedTests.includes('tests/setup-whisper.test.ts'),
		`Expected ${DEFAULT_TEST_GLOB} to include tests/setup-whisper.test.ts`
	);

	const workspace = mkdtempSync(join(tmpdir(), 'flavorithm-check-syntax-'));
	try {
		const stubBin = join(workspace, 'stub-bin');
		mkdirSync(stubBin, { recursive: true });
		mkdirSync(join(workspace, '.husky'), { recursive: true });
		mkdirSync(join(workspace, 'deploy', 'skynet'), { recursive: true });

		for (const stub of ['svelte-kit', 'svelte-check', 'tsc', 'node']) {
			const stubPath = join(stubBin, stub);
			writeFileSync(stubPath, '#!/bin/sh\nexit 0\n');
			chmodSync(stubPath, 0o755);
		}
		symlinkSync(findCommand('sh'), join(stubBin, 'sh'));

		const runCheckScript = () =>
			spawnSync('/bin/sh', ['-c', checkScript], {
				cwd: workspace,
				encoding: 'utf8',
				env: {
					...process.env,
					PATH: stubBin
				}
			});

		// Valid .husky/pre-commit, setup-whisper.sh, and update.sh pass scripts.check
		copyFileSync(preCommitHookPath, join(workspace, '.husky', 'pre-commit'));
		copyFileSync(setupWhisperScriptPath, join(workspace, 'deploy', 'skynet', 'setup-whisper.sh'));
		copyFileSync(updaterScriptPath, join(workspace, 'deploy', 'skynet', 'update.sh'));
		const validRun = runCheckScript();
		assert.equal(validRun.status, 0, validRun.stderr);

		// Broken .husky/pre-commit must fail scripts.check even when deploy/skynet/*.sh are valid
		writeFileSync(
			join(workspace, '.husky', 'pre-commit'),
			'if [ -n "$foo" ; then\n  npx lint-staged\n'
		);
		const brokenHookRun = runCheckScript();
		assert.notEqual(
			brokenHookRun.status,
			0,
			'scripts.check must exit non-zero when .husky/pre-commit has broken syntax'
		);
		copyFileSync(preCommitHookPath, join(workspace, '.husky', 'pre-commit'));

		// Broken setup-whisper.sh (alphabetically first) must still fail even when update.sh is valid
		writeFileSync(
			join(workspace, 'deploy', 'skynet', 'setup-whisper.sh'),
			'#!/bin/sh\nif [ "$foo" = bar ; then\n  echo missing fi\n'
		);
		const brokenSetupRun = runCheckScript();
		assert.notEqual(
			brokenSetupRun.status,
			0,
			'scripts.check must exit non-zero when setup-whisper.sh has broken syntax'
		);

		// Broken update.sh (alphabetically second) must also fail when setup-whisper.sh is valid
		copyFileSync(setupWhisperScriptPath, join(workspace, 'deploy', 'skynet', 'setup-whisper.sh'));
		writeFileSync(
			join(workspace, 'deploy', 'skynet', 'update.sh'),
			'#!/bin/sh\ncase "$x" in\n  foo) echo unclosed\n'
		);
		const brokenUpdateRun = runCheckScript();
		assert.notEqual(
			brokenUpdateRun.status,
			0,
			'scripts.check must exit non-zero when update.sh has broken syntax'
		);
	} finally {
		rmSync(workspace, { recursive: true, force: true });
	}
});

test('verify-shell-scripts validates live hooks and POSIX scripts, rejects Bashisms, and ignores literals/non-shell heredocs', () => {
	const liveResult = verifyShellScripts();
	assert.deepEqual(liveResult.checkedFiles, [
		'.husky/pre-commit',
		'deploy/skynet/setup-whisper.sh',
		'deploy/skynet/update.sh',
		'deploy/skynet/updater-entrypoint.sh'
	]);

	const cliRun = spawnSync(process.execPath, [verifyShellScriptsPath], {
		encoding: 'utf8'
	});
	assert.equal(cliRun.status, 0, cliRun.stderr);
	assert.equal(cliRun.stderr, '');

	// Valid POSIX constructs, comments, single-quoted jq/Go templates, non-shell heredocs, and argument values
	assert.doesNotThrow(() =>
		validateShellScript(
			[
				'#!/bin/sh',
				'set -eu',
				'# Comments mentioning [[ (( local source function declare typeset shopt pipefail <<< &> |& ${var,,} are ignored',
				"jq_filter='if [[ .a ]] then (( .b )) else local source function declare typeset shopt ${var,,} <<< &> |& end'",
				'awk_filter=\'$1 == "ok" { print $2 }\'',
				'raw_state="$(docker inspect --format \'{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}\' "$1" 2>/dev/null || true)"',
				'docker tag flavorithm:rollback flavorithm:local',
				'printf "%s\\n" local source function declare typeset shopt pipefail ==',
				'n=$((1 + 2))',
				'trimmed="${raw_state%%|*}"',
				'fallback="${trimmed:-default}"',
				'if [ "$fallback" = "default" ] && test "$fallback" = "default" && [ "$fallback" != "==" ]; then',
				'  printf "%s\\n" ok',
				'fi',
				'if command test "$fallback" = "default" && command [ "$fallback" = "default" ] && command -p test "$fallback" = "default" && command -p -- [ "$fallback" != "==" ]; then',
				'  command -v test >/dev/null && command -v local >/dev/null || true',
				'fi',
				'case_out="$(case "$fallback" in (a|b) printf "%s" ab ;; esac)"',
				'subshell_out="$( (printf "%s" sub); printf "%s" "$case_out" )"',
				'bt_out=`printf "%s" "$subshell_out"`',
				'bt_quoted="`printf \'%s\' \\"$bt_out\\"`"',
				"cat <<'EOF'",
				'Single-quoted heredoc with [[ ]] (( x++ )) local declare typeset shopt ${var,,} $(local x=1) `local x=1` <<< &> |&',
				'EOF',
				'cat <<"EOF"',
				'Double-quoted heredoc with ${var,,} $(local x=1) `local x=1`',
				'EOF',
				'cat <<\\EOF',
				'Backslash-quoted heredoc with ${var,,} $(local x=1) `local x=1`',
				'EOF',
				'cat <<EOF',
				'Unquoted heredoc with valid ${fallback:-ok} and escaped \\${var,,} \\$(local x=1) \\`local x=1\\`',
				'EOF',
				''
			].join('\n'),
			{ shell: 'sh', label: 'valid-posix.sh' }
		)
	);

	// Rejected Bashisms in POSIX sh scripts
	const rejectedPosixCases: Array<{ label: string; script: string; expectedError: RegExp }> = [
		{
			label: 'case modification expansion ${var,,}',
			script: '#!/bin/sh\nimg="ghcr.io/${REPOSITORY,,}"\n',
			expectedError: /case modification/i
		},
		{
			label: 'pattern substitution ${var//a/b}',
			script: '#!/bin/sh\nout="${text//foo/bar}"\n',
			expectedError: /pattern substitution/i
		},
		{
			label: 'substring expansion ${var:0:4}',
			script: '#!/bin/sh\nprefix="${sha:0:8}"\n',
			expectedError: /substring expansion/i
		},
		{
			label: 'indirect expansion ${!var}',
			script: '#!/bin/sh\necho "${!ref}"\n',
			expectedError: /indirect/i
		},
		{
			label: 'array indexing ${arr[0]}',
			script: '#!/bin/sh\necho "${arr[0]}"\n',
			expectedError: /array parameter expansion/i
		},
		{
			label: "ANSI-C quoting $'...'",
			script: "#!/bin/sh\nprintf '%s' $'line1\\nline2'\n",
			expectedError: /ANSI-C quoting/i
		},
		{
			label: 'extended test [[',
			script: '#!/bin/sh\nif [[ "$a" = "b" ]]; then echo ok; fi\n',
			expectedError: /extended test '\[\['/
		},
		{
			label: 'arithmetic command ((',
			script: '#!/bin/sh\n(( count += 1 ))\n',
			expectedError: /arithmetic command/i
		},
		{
			label: 'set -euo pipefail',
			script: '#!/bin/sh\nset -euo pipefail\n',
			expectedError: /pipefail/i
		},
		{
			label: 'here-string <<<',
			script: '#!/bin/sh\ngrep foo <<< "$bar"\n',
			expectedError: /here-string '<<<'/
		},
		{
			label: 'combined redirect &>',
			script: '#!/bin/sh\necho hi &>/dev/null\n',
			expectedError: /combined redirection '&>'/
		},
		{
			label: 'pipe stderr |&',
			script: '#!/bin/sh\necho hi |& cat\n',
			expectedError: /pipe stderr operator '\|&'/
		},
		{
			label: 'function keyword in command position',
			script: '#!/bin/sh\nfunction greet() {\n  echo hi\n}\n',
			expectedError: /'function' is not POSIX/
		},
		{
			label: 'source keyword in command position',
			script: '#!/bin/sh\nsource ./env.sh\n',
			expectedError: /'source' is not POSIX/
		},
		{
			label: 'local keyword in command position',
			script: '#!/bin/sh\ngreet() {\n  local name="world"\n  echo "$name"\n}\n',
			expectedError: /'local' is not POSIX/
		},
		{
			label: 'declare builtin in command position',
			script: '#!/bin/sh\ndeclare -r x=1\n',
			expectedError: /'declare' is not POSIX/
		},
		{
			label: 'typeset builtin in command position',
			script: '#!/bin/sh\ntypeset x=1\n',
			expectedError: /'typeset' is not POSIX/
		},
		{
			label: 'shopt builtin in command position',
			script: '#!/bin/sh\nshopt -s nullglob\n',
			expectedError: /'shopt' is not POSIX/
		},
		{
			label: 'bracket test equality operator ==',
			script: '#!/bin/sh\nif [ "$a" == "$b" ]; then echo ok; fi\n',
			expectedError: /test equality operator '==' is not POSIX/
		},
		{
			label: 'test command equality operator ==',
			script: '#!/bin/sh\nif test "$a" == "$b"; then echo ok; fi\n',
			expectedError: /test equality operator '==' is not POSIX/
		},
		{
			label: 'command-wrapped test equality operator ==',
			script: '#!/bin/sh\nif command test "$a" == "$b"; then echo ok; fi\n',
			expectedError: /test equality operator '==' is not POSIX/
		},
		{
			label: 'command-wrapped bracket test equality operator ==',
			script: '#!/bin/sh\nif command [ "$a" == "$b" ]; then echo ok; fi\n',
			expectedError: /test equality operator '==' is not POSIX/
		},
		{
			label: 'command -p wrapped test equality operator ==',
			script: '#!/bin/sh\nif command -p test "$a" == "$b"; then echo ok; fi\n',
			expectedError: /test equality operator '==' is not POSIX/
		},
		{
			label: 'command -p -- wrapped bracket test equality operator ==',
			script: '#!/bin/sh\nif command -p -- [ "$a" == "$b" ]; then echo ok; fi\n',
			expectedError: /test equality operator '==' is not POSIX/
		},
		{
			label: 'Bashism inside case arm within double-quoted $(...)',
			script: '#!/bin/sh\nout="$(case "$x" in a) echo "${var,,}" ;; esac)"\n',
			expectedError: /case modification/i
		},
		{
			label: 'Bashism after optional-paren case inside $(...)',
			script: '#!/bin/sh\nout="$(case "$x" in (a|b) echo ok ;; esac; local y=1)"\n',
			expectedError: /'local' is not POSIX/
		},
		{
			label: 'Bashism after nested subshell inside $(...)',
			script: '#!/bin/sh\nout="$( (echo ok); echo "${var,,}" )"\n',
			expectedError: /case modification/i
		},
		{
			label: 'Bashism inside backtick substitution',
			script: '#!/bin/sh\nout=`local y=1; echo "$y"`\n',
			expectedError: /'local' is not POSIX/
		},
		{
			label: 'Bashism inside double-quoted backtick substitution',
			script: '#!/bin/sh\nout="`echo \\${var,,}`"\n',
			expectedError: /case modification/i
		},
		{
			label: 'parameter expansion Bashism inside unquoted heredoc',
			script: '#!/bin/sh\ncat <<EOF\n${var,,}\nEOF\n',
			expectedError: /case modification/i
		},
		{
			label: 'command substitution Bashism inside unquoted heredoc',
			script: '#!/bin/sh\ncat <<-EOF\n\t$(local y=1)\n\tEOF\n',
			expectedError: /'local' is not POSIX/
		},
		{
			label: 'backtick Bashism inside unquoted heredoc',
			script: '#!/bin/sh\ncat <<EOF\n`shopt -s nullglob`\nEOF\n',
			expectedError: /'shopt' is not POSIX/
		}
	];

	for (const testCase of rejectedPosixCases) {
		assert.throws(
			() => validateShellScript(testCase.script, { shell: 'sh', label: testCase.label }),
			testCase.expectedError,
			`Expected POSIX validator to reject ${testCase.label}`
		);
	}

	// Embedded #!/bin/sh heredocs inside bash scripts are validated as POSIX sh
	assert.doesNotThrow(() =>
		validateShellScript(
			[
				'image="ghcr.io/${REPOSITORY,,}"',
				"cat > /tmp/mock <<'EOF'",
				'#!/bin/sh',
				'set -eu',
				'printf "%s\\n" "$1"',
				'EOF',
				''
			].join('\n'),
			{ shell: 'bash', label: 'bash-with-posix-heredoc' }
		)
	);
	assert.throws(
		() =>
			validateShellScript(
				["cat > /tmp/mock <<'EOF'", '#!/bin/sh', 'set -euo pipefail', 'EOF', ''].join('\n'),
				{ shell: 'bash', label: 'bash-with-bashism-heredoc' }
			),
		/heredoc <<EOF.*pipefail/i
	);

	// verifyShellScripts --root rejects broken .husky/pre-commit and Bashisms in deploy/skynet/*.sh
	const tempRoot = mkdtempSync(join(tmpdir(), 'flavorithm-verify-shell-'));
	try {
		mkdirSync(join(tempRoot, '.husky'), { recursive: true });
		mkdirSync(join(tempRoot, 'deploy', 'skynet'), { recursive: true });
		copyFileSync(preCommitHookPath, join(tempRoot, '.husky', 'pre-commit'));
		copyFileSync(setupWhisperScriptPath, join(tempRoot, 'deploy', 'skynet', 'setup-whisper.sh'));
		copyFileSync(updaterScriptPath, join(tempRoot, 'deploy', 'skynet', 'update.sh'));

		assert.deepEqual(verifyShellScripts({ rootDir: tempRoot }).checkedFiles, [
			'.husky/pre-commit',
			'deploy/skynet/setup-whisper.sh',
			'deploy/skynet/update.sh'
		]);

		writeFileSync(
			join(tempRoot, '.husky', 'pre-commit'),
			'if [ -n "$foo" ; then\n  npx lint-staged\n'
		);
		assert.throws(
			() => verifyShellScripts({ rootDir: tempRoot }),
			/\.husky\/pre-commit.*'sh -n' syntax check failed/
		);
		copyFileSync(preCommitHookPath, join(tempRoot, '.husky', 'pre-commit'));

		writeFileSync(
			join(tempRoot, 'deploy', 'skynet', 'setup-whisper.sh'),
			'#!/bin/sh\nset -eu\nfn() {\n  local x=1\n}\n'
		);
		const failedCli = spawnSync(process.execPath, [verifyShellScriptsPath, '--root', tempRoot], {
			encoding: 'utf8'
		});
		assert.notEqual(failedCli.status, 0);
		assert.match(failedCli.stderr, /setup-whisper\.sh.*'local' is not POSIX/);
	} finally {
		rmSync(tempRoot, { recursive: true, force: true });
	}
});

test('passes default and overridden curl timeouts, caches verified models, and polls until both containers are healthy', async () => {
	const h = createHarness();
	try {
		h.writeDockerState({
			whisperSequence: [
				{ status: 'running', health: 'starting' },
				{ status: 'running', health: 'healthy' },
				{ status: 'running', health: 'healthy' }
			],
			appSequence: [
				{ status: 'running', health: 'starting' },
				{ status: 'running', health: 'starting' },
				{ status: 'running', health: 'healthy' }
			]
		});

		const firstRun = await h.runSetupWhisper({
			omitDefaultTestEnv: true,
			env: {
				FLAVORITHM_HEALTH_INTERVAL_SECONDS: '0'
			}
		});
		assert.equal(firstRun.code, 0, firstRun.stderr);
		assert.match(firstRun.stdout, /Local Whisper is healthy and connected to Flavorithm\./);

		const curlCalls = h.readCurlLog();
		assert.equal(curlCalls.length, 1);
		const curlArgs = curlCalls[0]!.args;
		const modelFile = join(h.modelDir, 'ggml-base.bin');
		const modelTmp = `${modelFile}.part`;
		assert.deepEqual(curlArgs, [
			'--fail',
			'--location',
			'--connect-timeout',
			'15',
			'--max-time',
			'600',
			'--retry',
			'5',
			'--retry-delay',
			'5',
			'--retry-all-errors',
			'--output',
			modelTmp,
			'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin?download=true'
		]);

		assert.equal(existsSync(modelTmp), false, 'Must not leave .part file behind');
		assert.equal(readFileSync(modelFile, 'utf8'), h.modelPayload);
		assert.equal(statSync(h.modelDir).mode & 0o777, 0o755);
		assert.equal(statSync(modelFile).mode & 0o777, 0o644);

		const dockerCalls = h.readDockerLog();
		const composeCalls = dockerCalls.filter((entry) => entry.args[0] === 'compose');
		assert.equal(composeCalls.length, 3);
		for (const call of composeCalls) {
			assert.equal(call.cwd, h.stackDir);
		}
		assert.deepEqual(composeCalls[0]!.args, [
			'compose',
			'-p',
			'flavorithm',
			'-f',
			'compose.yml',
			'-f',
			'deploy/skynet/compose.override.yml',
			'config',
			'--quiet'
		]);
		assert.deepEqual(composeCalls[1]!.args, [
			'compose',
			'-p',
			'flavorithm',
			'-f',
			'compose.yml',
			'-f',
			'deploy/skynet/compose.override.yml',
			'pull',
			'flavorithm-whisper'
		]);
		assert.deepEqual(composeCalls[2]!.args, [
			'compose',
			'-p',
			'flavorithm',
			'-f',
			'compose.yml',
			'-f',
			'deploy/skynet/compose.override.yml',
			'up',
			'-d',
			'--no-deps',
			'flavorithm-whisper',
			'flavorithm'
		]);

		const inspectCalls = dockerCalls.filter((entry) => entry.args[0] === 'inspect');
		assert.equal(
			inspectCalls.length,
			6,
			'Expected 3 polling attempts inspecting both flavorithm-whisper and flavorithm before both became healthy'
		);
		assert.equal(
			dockerCalls.some((entry) => entry.args[0] === 'logs'),
			false,
			'Must not tail container logs on a healthy setup'
		);

		// Second run reuses verified cached model without calling curl and cleans up stale .part
		h.clearCurlLog();
		h.clearDockerLog();
		writeFileSync(modelTmp, 'stale-partial-download');
		h.writeDockerState({
			whisperSequence: [{ status: 'running', health: 'healthy' }],
			appSequence: [{ status: 'running', health: 'healthy' }]
		});

		const cachedRun = await h.runSetupWhisper();
		assert.equal(cachedRun.code, 0, cachedRun.stderr);
		assert.equal(h.readCurlLog().length, 0, 'Must skip curl when cached model matches SHA-256');
		assert.equal(existsSync(modelTmp), false, 'Must remove stale .part file when using cache');
		assert.equal(statSync(h.modelDir).mode & 0o777, 0o755);
		assert.equal(statSync(modelFile).mode & 0o777, 0o644);

		// Corrupted cache triggers re-download with custom curl timeout/retry env overrides
		writeFileSync(modelFile, 'corrupted-bytes');
		h.clearCurlLog();
		h.writeDockerState({
			whisperSequence: [{ status: 'running', health: 'healthy' }],
			appSequence: [{ status: 'running', health: 'healthy' }]
		});

		const redownloadRun = await h.runSetupWhisper({
			env: {
				FLAVORITHM_CURL_CONNECT_TIMEOUT_SECONDS: '7',
				FLAVORITHM_CURL_MAX_TIME_SECONDS: '120',
				FLAVORITHM_CURL_RETRIES: '2',
				FLAVORITHM_CURL_RETRY_DELAY_SECONDS: '1',
				FLAVORITHM_WHISPER_MODEL_COMMIT: 'deadbeefcafebabe1234567890abcdef12345678'
			}
		});
		assert.equal(redownloadRun.code, 0, redownloadRun.stderr);
		assert.equal(h.readCurlLog().length, 1);
		assert.deepEqual(h.readCurlLog()[0]!.args, [
			'--fail',
			'--location',
			'--connect-timeout',
			'7',
			'--max-time',
			'120',
			'--retry',
			'2',
			'--retry-delay',
			'1',
			'--retry-all-errors',
			'--output',
			modelTmp,
			'https://huggingface.co/ggerganov/whisper.cpp/resolve/deadbeefcafebabe1234567890abcdef12345678/ggml-base.bin?download=true'
		]);
		assert.equal(readFileSync(modelFile, 'utf8'), h.modelPayload);
	} finally {
		h.cleanup();
	}
});

test('aborts stalled HTTP downloads under real curl --max-time and rejects checksum mismatches or missing sha256sum', async () => {
	const h = createHarness();
	const stallServer = createServer((_req: IncomingMessage, res: ServerResponse) => {
		res.writeHead(200, {
			'content-type': 'application/octet-stream',
			'content-length': '1048576'
		});
		res.write('partial');
		// Intentionally never call res.end() to simulate a stalled upstream transfer.
	});
	await new Promise<void>((resolveListen) => {
		stallServer.listen(0, '127.0.0.1', () => resolveListen());
	});
	stallServer.unref();

	try {
		const missingShaTool = await h.runSetupWhisper({ omitSha256sum: true });
		assert.equal(missingShaTool.code, 1);
		assert.match(missingShaTool.stderr, /sha256sum is required to verify the Whisper model\./);
		assert.equal(h.readDockerLog().length, 0);

		const address = stallServer.address();
		assert.ok(address && typeof address === 'object');
		const stalledUrl = `http://127.0.0.1:${address.port}/ggml-base.bin`;

		const stalledRun = await h.runSetupWhisper({
			useRealCurl: true,
			env: {
				FLAVORITHM_WHISPER_MODEL_URL: stalledUrl,
				FLAVORITHM_CURL_CONNECT_TIMEOUT_SECONDS: '1',
				FLAVORITHM_CURL_MAX_TIME_SECONDS: '1',
				FLAVORITHM_CURL_RETRIES: '0',
				FLAVORITHM_CURL_RETRY_DELAY_SECONDS: '0'
			}
		});
		assert.equal(stalledRun.code, 1);
		assert.match(stalledRun.stderr, /Failed to download the Whisper model\./);
		assert.equal(existsSync(join(h.modelDir, 'ggml-base.bin')), false);
		assert.equal(existsSync(join(h.modelDir, 'ggml-base.bin.part')), false);
		assert.equal(h.readDockerLog().length, 0);

		h.writeCurlState({ payload: 'tampered-model-payload', exitCode: 0 });
		const badChecksumRun = await h.runSetupWhisper();
		assert.equal(badChecksumRun.code, 1);
		assert.match(badChecksumRun.stderr, /Whisper model checksum verification failed\./);
		assert.equal(existsSync(join(h.modelDir, 'ggml-base.bin')), false);
		assert.equal(existsSync(join(h.modelDir, 'ggml-base.bin.part')), false);
		assert.equal(h.readDockerLog().length, 0);
	} finally {
		stallServer.closeAllConnections();
		await new Promise<void>((resolveClose) => stallServer.close(() => resolveClose()));
		h.cleanup();
	}
});

test('exits 1 immediately on unhealthy, exited, or dead state for either container and tails logs for both containers to stderr', async () => {
	const h = createHarness();
	try {
		// Seed cached model once so container failure cases isolate polling behavior
		const seedRun = await h.runSetupWhisper();
		assert.equal(seedRun.code, 0, seedRun.stderr);

		const terminalFailureCases: Array<{
			label: string;
			whisper: ContainerSnapshot;
			app: ContainerSnapshot;
		}> = [
			{
				label: 'flavorithm unhealthy while flavorithm-whisper is healthy',
				whisper: { status: 'running', health: 'healthy' },
				app: { status: 'running', health: 'unhealthy' }
			},
			{
				label: 'flavorithm exited while Health.Status is still starting',
				whisper: { status: 'running', health: 'healthy' },
				app: { status: 'exited', health: 'starting' }
			},
			{
				label: 'flavorithm dead while Health.Status is still healthy',
				whisper: { status: 'running', health: 'healthy' },
				app: { status: 'dead', health: 'healthy' }
			},
			{
				label: 'flavorithm-whisper unhealthy while flavorithm is healthy',
				whisper: { status: 'running', health: 'unhealthy' },
				app: { status: 'running', health: 'healthy' }
			},
			{
				label: 'flavorithm-whisper exited while Health.Status is starting',
				whisper: { status: 'exited', health: 'starting' },
				app: { status: 'running', health: 'healthy' }
			},
			{
				label: 'flavorithm-whisper dead while Health.Status is starting',
				whisper: { status: 'dead', health: 'starting' },
				app: { status: 'running', health: 'healthy' }
			}
		];

		for (const tc of terminalFailureCases) {
			h.clearDockerLog();
			h.writeDockerState({
				whisperSequence: [tc.whisper, { status: 'running', health: 'healthy' }],
				appSequence: [tc.app, { status: 'running', health: 'healthy' }],
				whisperLogs: `whisper-log:${tc.label}\n`,
				appLogs: `app-log:${tc.label}\n`
			});

			const res = await h.runSetupWhisper({
				env: {
					FLAVORITHM_HEALTH_MAX_ATTEMPTS: '6',
					FLAVORITHM_HEALTH_INTERVAL_SECONDS: '0'
				}
			});
			assert.equal(res.code, 1, `Expected exit 1 for: ${tc.label}`);
			assert.equal(res.stdout, '', `Expected empty stdout on failure for: ${tc.label}`);
			assert.match(res.stderr, new RegExp(`whisper-log:${tc.label}`));
			assert.match(res.stderr, new RegExp(`app-log:${tc.label}`));
			assert.match(res.stderr, /Local Whisper or Flavorithm did not become healthy/);

			const dockerCalls = h.readDockerLog();
			const inspectCalls = dockerCalls.filter((entry) => entry.args[0] === 'inspect');
			assert.equal(
				inspectCalls.length,
				2,
				`Expected terminal state (${tc.label}) to stop polling on first attempt without retrying`
			);
			const logCalls = dockerCalls.filter((entry) => entry.args[0] === 'logs');
			assert.deepEqual(
				logCalls.map((entry) => entry.args),
				[
					['logs', '--tail', '60', 'flavorithm-whisper'],
					['logs', '--tail', '60', 'flavorithm']
				],
				`Expected logs tailed for both containers on: ${tc.label}`
			);
		}

		// Polling timeout when flavorithm stays starting across FLAVORITHM_HEALTH_MAX_ATTEMPTS
		h.clearDockerLog();
		h.writeDockerState({
			whisperSequence: [{ status: 'running', health: 'healthy' }],
			appSequence: [{ status: 'running', health: 'starting' }],
			whisperLogs: 'whisper-timeout-log\n',
			appLogs: 'app-timeout-log\n'
		});

		const timeoutRun = await h.runSetupWhisper({
			env: {
				FLAVORITHM_HEALTH_MAX_ATTEMPTS: '3',
				FLAVORITHM_HEALTH_INTERVAL_SECONDS: '0'
			}
		});
		assert.equal(timeoutRun.code, 1);
		assert.equal(timeoutRun.stdout, '');
		assert.match(timeoutRun.stderr, /whisper-timeout-log/);
		assert.match(timeoutRun.stderr, /app-timeout-log/);
		assert.match(timeoutRun.stderr, /Local Whisper or Flavorithm did not become healthy/);

		const timeoutInspects = h.readDockerLog().filter((entry) => entry.args[0] === 'inspect');
		assert.equal(
			timeoutInspects.length,
			6,
			'Expected 3 attempts * 2 containers = 6 docker inspect calls before timing out'
		);
	} finally {
		h.cleanup();
	}
});

test('AGENTS.md and docs/docker-deployment.md document shell syntax checks and dual-container health gates', () => {
	const agentsDoc = readFileSync(agentsDocPath, 'utf8');
	assert.match(agentsDoc, /`npm run check`[^\n]*`deploy\/skynet\/\*\.sh`/);
	assert.equal((agentsDoc.match(/`npm audit --audit-level=high`/g) ?? []).length, 2);

	const deploymentDoc = readFileSync(dockerDeploymentDocPath, 'utf8');
	assert.match(
		deploymentDoc,
		/setup-whisper\.sh[\s\S]{0,240}waits until\s+both containers report `healthy`\./
	);
	assert.match(
		deploymentDoc,
		/`setup-whisper\.sh`[\s\S]{0,240}waits until both `flavorithm-whisper` and `flavorithm` report\s+`healthy`\./
	);
});

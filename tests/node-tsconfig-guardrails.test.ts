import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const formatHost: ts.FormatDiagnosticsHost = {
	getCanonicalFileName: (fileName) => fileName,
	getCurrentDirectory: () => process.cwd(),
	getNewLine: () => '\n'
};

const sourceFileCache = new Map<string, ts.SourceFile | undefined>();
const previousProgramByConfig = new Map<string, ts.Program>();

function ensureSvelteKitSync(): void {
	if (!existsSync('node_modules/$app/tsconfig.json')) {
		execFileSync(process.execPath, ['node_modules/@sveltejs/kit/svelte-kit.js', 'sync'], {
			stdio: 'inherit'
		});
	}
}

function typecheckNodeConfig(
	configFileName: 'tsconfig.scripts.json' | 'tsconfig.server.json',
	virtualFiles: Record<string, string> = {},
	targetFile?: string
): { diagnostics: readonly ts.Diagnostic[]; fileNames: readonly string[] } {
	ensureSvelteKitSync();
	const repoRoot = resolve('.');
	const configPath = resolve(repoRoot, configFileName);
	const virtualByAbsPath = new Map<string, string>(
		Object.entries(virtualFiles).map(([relOrAbs, content]) => [
			resolve(repoRoot, relOrAbs),
			content
		])
	);

	const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
	const configErrorMessage = configFile.error
		? ts.formatDiagnostics([configFile.error], formatHost)
		: `Could not read ${configFileName}`;
	assert.equal(configFile.error, undefined, configErrorMessage);

	let tempDir: string | null = null;
	try {
		const parseHost: ts.ParseConfigHost = {
			useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
			fileExists: (filePath) =>
				virtualByAbsPath.has(resolve(filePath)) || ts.sys.fileExists(filePath),
			readFile: (filePath) => virtualByAbsPath.get(resolve(filePath)) ?? ts.sys.readFile(filePath),
			readDirectory: (rootDir, extensions, excludes, includes, depth) => {
				const diskMatches = ts.sys.readDirectory(rootDir, extensions, excludes, includes, depth);
				if (virtualByAbsPath.size === 0 || resolve(rootDir) !== repoRoot) {
					return diskMatches;
				}
				tempDir ??= mkdtempSync(join(tmpdir(), 'flavorithm-node-tsconfig-'));
				for (const [virtualAbsPath, content] of virtualByAbsPath) {
					const relPath = relative(repoRoot, virtualAbsPath);
					if (relPath.startsWith('..')) continue;
					const scratchFile = join(tempDir, relPath);
					mkdirSync(dirname(scratchFile), { recursive: true });
					writeFileSync(scratchFile, content, 'utf8');
				}
				const virtualMatches = ts.sys
					.readDirectory(tempDir, extensions, excludes, includes, depth)
					.map((matched) => resolve(repoRoot, relative(tempDir!, matched)));
				return [...new Set([...diskMatches.map((entry) => resolve(entry)), ...virtualMatches])];
			}
		};

		const parsed = ts.parseJsonConfigFileContent(configFile.config, parseHost, dirname(configPath));
		assert.equal(parsed.errors.length, 0, ts.formatDiagnostics(parsed.errors, formatHost));

		const baseHost = ts.createCompilerHost(parsed.options);
		const originalGetSourceFile = baseHost.getSourceFile.bind(baseHost);
		const originalFileExists = baseHost.fileExists.bind(baseHost);
		const originalReadFile = baseHost.readFile.bind(baseHost);

		baseHost.fileExists = (fileName) =>
			virtualByAbsPath.has(resolve(fileName)) || originalFileExists(fileName);
		baseHost.readFile = (fileName) =>
			virtualByAbsPath.get(resolve(fileName)) ?? originalReadFile(fileName);
		baseHost.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
			const absPath = resolve(fileName);
			const virtualSource = virtualByAbsPath.get(absPath);
			if (virtualSource !== undefined) {
				return ts.createSourceFile(fileName, virtualSource, languageVersion);
			}
			const target =
				typeof languageVersion === 'number' ? languageVersion : languageVersion.languageVersion;
			const cacheKey = `${absPath}::${String(target)}`;
			if (!shouldCreateNewSourceFile && sourceFileCache.has(cacheKey)) {
				return sourceFileCache.get(cacheKey);
			}
			const loaded = originalGetSourceFile(
				fileName,
				languageVersion,
				onError,
				shouldCreateNewSourceFile
			);
			if (loaded) {
				sourceFileCache.set(cacheKey, loaded);
			}
			return loaded;
		};

		const program = ts.createProgram({
			rootNames: parsed.fileNames,
			options: parsed.options,
			host: baseHost,
			oldProgram: previousProgramByConfig.get(configFileName)
		});
		previousProgramByConfig.set(configFileName, program);
		const targetSourceFile = targetFile
			? program.getSourceFile(resolve(repoRoot, targetFile))
			: undefined;
		if (targetFile) {
			assert.ok(targetSourceFile, `Expected ${configFileName} program to load ${targetFile}`);
		}
		return {
			diagnostics: ts.getPreEmitDiagnostics(program, targetSourceFile),
			fileNames: parsed.fileNames.map((entry) => resolve(entry))
		};
	} finally {
		if (tempDir) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	}
}

test('package.json scripts.check runs isolated server and script tsconfigs and root tsconfig excludes node-globals.d.ts', () => {
	const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
		scripts?: Record<string, string>;
	};
	const checkScript = pkg.scripts?.check ?? '';
	assert.match(checkScript, /\btsc\s+--noEmit\s+-p\s+\.\/tsconfig\.server\.json\b/);
	assert.match(checkScript, /\btsc\s+--noEmit\s+-p\s+\.\/tsconfig\.scripts\.json\b/);

	const rootTsconfig = JSON.parse(readFileSync('tsconfig.json', 'utf8')) as {
		exclude?: string[];
		compilerOptions?: Record<string, unknown>;
	};
	assert.ok(
		rootTsconfig.exclude?.includes('src/node-globals.d.ts'),
		'Expected tsconfig.json exclude to contain src/node-globals.d.ts so browser modules keep DOM Storage types'
	);
	const serviceWorkerTsconfig = JSON.parse(
		readFileSync('tsconfig.service-worker.json', 'utf8')
	) as {
		compilerOptions?: Record<string, unknown>;
	};
	for (const [name, config] of [
		['tsconfig.json', rootTsconfig],
		['tsconfig.service-worker.json', serviceWorkerTsconfig]
	] as const) {
		assert.equal(
			config.compilerOptions?.noUnusedLocals,
			true,
			`Expected ${name} compilerOptions.noUnusedLocals to be true`
		);
		assert.equal(
			config.compilerOptions?.noUnusedParameters,
			true,
			`Expected ${name} compilerOptions.noUnusedParameters to be true`
		);
		assert.equal(
			config.compilerOptions?.noImplicitOverride,
			true,
			`Expected ${name} compilerOptions.noImplicitOverride to be true`
		);
	}
});

test('tsconfig.scripts.json and tsconfig.server.json pass with zero diagnostics and preserve Node Navigator', () => {
	const scriptsBaseline = typecheckNodeConfig('tsconfig.scripts.json');
	assert.equal(
		scriptsBaseline.diagnostics.length,
		0,
		ts.formatDiagnostics(scriptsBaseline.diagnostics, formatHost)
	);
	assert.ok(scriptsBaseline.fileNames.includes(resolve('src/node-globals.d.ts')));
	assert.ok(scriptsBaseline.fileNames.includes(resolve('server.mjs')));

	const serverBaseline = typecheckNodeConfig('tsconfig.server.json');
	assert.equal(
		serverBaseline.diagnostics.length,
		0,
		ts.formatDiagnostics(serverBaseline.diagnostics, formatHost)
	);
	assert.ok(serverBaseline.fileNames.includes(resolve('src/node-globals.d.ts')));
	assert.ok(serverBaseline.fileNames.includes(resolve('src/hooks.server.ts')));
	assert.ok(serverBaseline.fileNames.includes(resolve('src/lib/server/ai.ts')));
	assert.ok(serverBaseline.fileNames.includes(resolve('src/routes/api/recipe-covers/+server.ts')));

	const navigatorProbeRel = 'src/lib/server/navigator-probe.ts';
	const navigatorProbe = typecheckNodeConfig(
		'tsconfig.server.json',
		{
			[navigatorProbeRel]: `
			const currentNavigator: Navigator = navigator;
			export const runtimeSummary = \`\${currentNavigator.userAgent}:\${currentNavigator.hardwareConcurrency}\`;
		`
		},
		navigatorProbeRel
	);
	assert.equal(
		navigatorProbe.diagnostics.length,
		0,
		ts.formatDiagnostics(navigatorProbe.diagnostics, formatHost)
	);
});

test('tsconfig.scripts.json rejects window, document, localStorage methods, and nested script errors', () => {
	const nestedScriptRel = 'scripts/nested/guardrail-check.mjs';
	const nestedResult = typecheckNodeConfig(
		'tsconfig.scripts.json',
		{
			[nestedScriptRel]: [
				'const win = window;',
				'const doc = document;',
				"const cached = localStorage.getItem('kitchen');",
				"/** @type {number} */ const badCount = 'not-a-number';",
				'export { win, doc, cached, badCount };'
			].join('\n')
		},
		nestedScriptRel
	);

	assert.ok(
		nestedResult.fileNames.includes(resolve(nestedScriptRel)),
		'Expected tsconfig.scripts.json scripts/**/*.mjs glob to include nested script directories'
	);

	const nestedDiagnostics = nestedResult.diagnostics.filter(
		(diag) => diag.file && resolve(diag.file.fileName) === resolve(nestedScriptRel)
	);
	const formatted = ts.formatDiagnostics(nestedDiagnostics, formatHost);
	assert.match(formatted, /Cannot find name 'window'/);
	assert.match(formatted, /Cannot find name 'document'/);
	assert.match(formatted, /Property 'getItem' does not exist on type 'Storage'/);
	assert.match(formatted, /Type 'string' is not assignable to type 'number'/);
});

test('tsconfig.server.json rejects window, document, and localStorage methods in server modules', () => {
	const serverProbeRel = 'src/lib/server/dom-leak-probe.ts';
	const serverResult = typecheckNodeConfig(
		'tsconfig.server.json',
		{
			[serverProbeRel]: [
				'export function leakBrowserGlobals() {',
				'\tconst win = window;',
				'\tconst doc = document;',
				"\tconst saved = localStorage.getItem('guest');",
				"\tsessionStorage.setItem('guest', '1');",
				'\treturn { win, doc, saved };',
				'}'
			].join('\n')
		},
		serverProbeRel
	);

	const probeDiagnostics = serverResult.diagnostics.filter(
		(diag) => diag.file && resolve(diag.file.fileName) === resolve(serverProbeRel)
	);
	const formatted = ts.formatDiagnostics(probeDiagnostics, formatHost);
	assert.match(formatted, /Cannot find name 'window'/);
	assert.match(formatted, /Cannot find name 'document'/);
	assert.match(formatted, /Property 'getItem' does not exist on type 'Storage'/);
	assert.match(formatted, /Property 'setItem' does not exist on type 'Storage'/);
});

test('tsconfig.server.json and tsconfig.scripts.json inherit noUnusedLocals, noUnusedParameters, and noImplicitOverride', () => {
	const serverProbeRel = 'src/lib/server/strict-checks-probe.ts';
	const serverResult = typecheckNodeConfig(
		'tsconfig.server.json',
		{
			[serverProbeRel]: [
				'class BaseProbe {',
				'\tlabel() {',
				"\t\treturn 'base';",
				'\t}',
				'}',
				'export class ChildProbe extends BaseProbe {',
				'\tlabel() {',
				"\t\treturn 'child';",
				'\t}',
				'}',
				'export function strictProbe(unusedParam: string) {',
				'\tconst unusedLocal = 1;',
				"\treturn 'ok';",
				'}'
			].join('\n')
		},
		serverProbeRel
	);

	const serverDiagnostics = serverResult.diagnostics.filter(
		(diag) => diag.file && resolve(diag.file.fileName) === resolve(serverProbeRel)
	);
	const serverFormatted = ts.formatDiagnostics(serverDiagnostics, formatHost);
	assert.match(serverFormatted, /'unusedLocal' is declared but its value is never read/);
	assert.match(serverFormatted, /'unusedParam' is declared but its value is never read/);
	assert.match(serverFormatted, /must have an 'override' modifier/);

	const scriptProbeRel = 'scripts/nested/strict-checks-probe.mjs';
	const scriptResult = typecheckNodeConfig(
		'tsconfig.scripts.json',
		{
			[scriptProbeRel]: [
				'export function strictScriptProbe(unusedParam) {',
				'\tconst unusedLocal = 1;',
				"\treturn 'ok';",
				'}'
			].join('\n')
		},
		scriptProbeRel
	);

	const scriptDiagnostics = scriptResult.diagnostics.filter(
		(diag) => diag.file && resolve(diag.file.fileName) === resolve(scriptProbeRel)
	);
	const scriptFormatted = ts.formatDiagnostics(scriptDiagnostics, formatHost);
	assert.match(scriptFormatted, /'unusedLocal' is declared but its value is never read/);
	assert.match(scriptFormatted, /'unusedParam' is declared but its value is never read/);
});

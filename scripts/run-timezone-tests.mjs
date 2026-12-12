import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NON_UTC_TIMEZONES = /** @type {const} */ ([
	'Pacific/Honolulu',
	'Asia/Tokyo',
	'Pacific/Kiritimati'
]);

/** @type {ReadonlySet<string>} */
export const EXCLUDED_TEST_FILES = new Set([
	'tests/publish-gates.test.ts',
	'tests/runner/run-tests.test.ts'
]);

const DEFAULT_RUNNER_SCRIPT = fileURLToPath(new URL('./run-tests.mjs', import.meta.url));

/** @type {Readonly<Record<string, string>>} */
const DEFAULT_SUBPATH_IMPORTS = {
	'#lib': './src/lib',
	'#lib/*': './src/lib/*'
};

const DIRECT_LOCAL_DATE_TOKEN_PATTERN =
	/\b(?:Intl\.DateTimeFormat|toLocaleDateString|expiryStatus|parseCalendarDate|validateMealDate|getFullYear|getMonth|getDate)\b/;
const LOCAL_DATE_CONSTRUCTOR_PATTERN = /\bnew\s+Date\s*\([^),;\n]+,/;

const FROM_SPECIFIER_PATTERN = /\bfrom\s+['"]([^'"\n]+)['"]/g;
const SIDE_EFFECT_IMPORT_PATTERN = /^\s*import\s+['"]([^'"\n]+)['"]/gm;
const DYNAMIC_IMPORT_PATTERN = /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;
const READ_REPO_FILE_PATTERN = /\breadRepoFile\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;

const RESOLVE_EXTENSIONS = ['.ts', '.js', '.mjs', '.svelte'];

/**
 * Normalize a filesystem path to POSIX forward slashes.
 *
 * @param {string} filePath
 * @returns {string}
 */
function toPosixPath(filePath) {
	return sep === '/' ? filePath : filePath.split(sep).join('/');
}

/**
 * Recursively collect all `.test.ts` files under `dir`.
 *
 * @param {string} dir
 * @param {string} rootDir
 * @param {string[]} [results]
 * @returns {string[]}
 */
function collectTestFiles(dir, rootDir, results = []) {
	if (!existsSync(dir)) {
		return results;
	}
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const fullPath = join(dir, entry.name);
		if (entry.isDirectory()) {
			collectTestFiles(fullPath, rootDir, results);
		} else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
			results.push(toPosixPath(relative(rootDir, fullPath)));
		}
	}
	return results;
}

/**
 * Read Node subpath `#` import aliases from `package.json`, falling back to `#lib/*`.
 *
 * @param {string} rootDir
 * @returns {Record<string, string>}
 */
function loadSubpathImports(rootDir) {
	const pkgPath = resolve(rootDir, 'package.json');
	if (!existsSync(pkgPath)) {
		return { ...DEFAULT_SUBPATH_IMPORTS };
	}
	try {
		const parsed = JSON.parse(readFileSync(pkgPath, 'utf8'));
		if (
			!parsed ||
			typeof parsed !== 'object' ||
			!parsed.imports ||
			typeof parsed.imports !== 'object'
		) {
			return { ...DEFAULT_SUBPATH_IMPORTS };
		}
		/** @type {Record<string, string>} */
		const map = {};
		for (const [key, value] of Object.entries(parsed.imports)) {
			if (typeof value === 'string') {
				map[key] = value;
			}
		}
		return Object.keys(map).length > 0 ? map : { ...DEFAULT_SUBPATH_IMPORTS };
	} catch {
		return { ...DEFAULT_SUBPATH_IMPORTS };
	}
}

/**
 * Return true if `source` directly references local-date APIs or local Date constructors.
 *
 * @param {string} source
 * @returns {boolean}
 */
export function hasDirectLocalDateUsage(source) {
	return (
		DIRECT_LOCAL_DATE_TOKEN_PATTERN.test(source) || LOCAL_DATE_CONSTRUCTOR_PATTERN.test(source)
	);
}

/**
 * Check whether a `from '...'` match belongs to a TypeScript type-only import or export.
 *
 * @param {string} source
 * @param {number} fromIndex
 * @returns {boolean}
 */
function isTypeOnlyFromStatement(source, fromIndex) {
	const statementStart = Math.max(
		source.lastIndexOf(';', fromIndex - 1) + 1,
		source.lastIndexOf('\nimport ', fromIndex - 1) + 1,
		source.lastIndexOf('\nexport ', fromIndex - 1) + 1,
		0
	);
	const prefix = source.slice(statementStart, fromIndex).trimStart();
	return /^(?:import|export)\s+type\b/.test(prefix);
}

/**
 * Extract local module specifiers and `readRepoFile(...)` paths referenced by `source`.
 *
 * @param {string} source
 * @returns {string[]}
 */
function extractReferencedSpecifiers(source) {
	/** @type {string[]} */
	const specifiers = [];
	for (const match of source.matchAll(FROM_SPECIFIER_PATTERN)) {
		if (match.index !== undefined && isTypeOnlyFromStatement(source, match.index)) {
			continue;
		}
		if (match[1]) {
			specifiers.push(match[1]);
		}
	}
	for (const match of source.matchAll(SIDE_EFFECT_IMPORT_PATTERN)) {
		if (match[1]) {
			specifiers.push(match[1]);
		}
	}
	for (const match of source.matchAll(DYNAMIC_IMPORT_PATTERN)) {
		if (match[1]) {
			specifiers.push(match[1]);
		}
	}
	for (const match of source.matchAll(READ_REPO_FILE_PATTERN)) {
		if (match[1]) {
			specifiers.push(match[1]);
		}
	}
	return specifiers;
}

/**
 * Resolve a local import or repo file specifier to an existing file strictly inside `<rootDir>/src/`.
 *
 * @param {string} fromFile
 * @param {string} specifier
 * @param {string} rootDir
 * @param {string} srcDir
 * @param {Record<string, string>} subpathImports
 * @returns {string | null}
 */
function resolveSrcImport(fromFile, specifier, rootDir, srcDir, subpathImports) {
	/** @type {string | null} */
	let basePath = null;

	if (specifier.startsWith('#')) {
		if (Object.hasOwn(subpathImports, specifier)) {
			basePath = resolve(rootDir, subpathImports[specifier]);
		} else {
			for (const [alias, target] of Object.entries(subpathImports)) {
				if (!alias.endsWith('/*') || !target.endsWith('/*')) {
					continue;
				}
				const prefix = alias.slice(0, -1);
				if (specifier.startsWith(prefix)) {
					const suffix = specifier.slice(prefix.length);
					basePath = resolve(rootDir, target.slice(0, -1) + suffix);
					break;
				}
			}
		}
	} else if (specifier.startsWith('.')) {
		basePath = resolve(dirname(fromFile), specifier);
	} else if (specifier.startsWith('src/')) {
		basePath = resolve(rootDir, specifier);
	}

	if (!basePath) {
		return null;
	}

	const candidates = [
		basePath,
		...RESOLVE_EXTENSIONS.map((ext) => `${basePath}${ext}`),
		...RESOLVE_EXTENSIONS.map((ext) => join(basePath, `index${ext}`))
	];

	for (const candidate of candidates) {
		const relToSrc = relative(srcDir, candidate);
		if (relToSrc === '' || relToSrc.startsWith('..') || isAbsolute(relToSrc)) {
			continue;
		}
		try {
			if (statSync(candidate).isFile()) {
				return candidate;
			}
		} catch {
			// Ignore missing candidate paths.
		}
	}

	return null;
}

/**
 * Discover date-sensitive test files under `tests/` by scanning for direct local-date usage
 * and transitively following local imports into `src/`.
 *
 * @param {{
 *   rootDir?: string;
 *   testsDir?: string;
 *   exclude?: Iterable<string>;
 * }} [options]
 * @returns {string[]}
 */
export function discoverTimezoneTestFiles(options = {}) {
	const rootDir = resolve(options.rootDir ?? process.cwd());
	const testsDir = resolve(rootDir, options.testsDir ?? 'tests');
	const srcDir = resolve(rootDir, 'src');
	const excluded = new Set(options.exclude ?? EXCLUDED_TEST_FILES);
	const subpathImports = loadSubpathImports(rootDir);

	/** @type {Map<string, boolean>} */
	const directMatchCache = new Map();
	/** @type {Map<string, string[]>} */
	const srcDepsCache = new Map();

	/**
	 * @param {string} absFile
	 * @returns {{ directMatch: boolean; deps: string[] }}
	 */
	const inspectFile = (absFile) => {
		const cachedMatch = directMatchCache.get(absFile);
		const cachedDeps = srcDepsCache.get(absFile);
		if (cachedMatch !== undefined && cachedDeps !== undefined) {
			return { directMatch: cachedMatch, deps: cachedDeps };
		}
		const source = readFileSync(absFile, 'utf8');
		const directMatch = hasDirectLocalDateUsage(source);
		/** @type {string[]} */
		const deps = [];
		/** @type {Set<string>} */
		const seenDeps = new Set();
		for (const specifier of extractReferencedSpecifiers(source)) {
			const resolved = resolveSrcImport(absFile, specifier, rootDir, srcDir, subpathImports);
			if (resolved && !seenDeps.has(resolved)) {
				seenDeps.add(resolved);
				deps.push(resolved);
			}
		}
		directMatchCache.set(absFile, directMatch);
		srcDepsCache.set(absFile, deps);
		return { directMatch, deps };
	};

	/**
	 * @param {string} absEntryFile
	 * @returns {boolean}
	 */
	const isDateSensitiveSuite = (absEntryFile) => {
		/** @type {Set<string>} */
		const visited = new Set([absEntryFile]);
		/** @type {string[]} */
		const queue = [absEntryFile];

		while (queue.length > 0) {
			const current = queue.shift();
			if (!current) continue;
			const { directMatch, deps } = inspectFile(current);
			if (directMatch) {
				return true;
			}
			for (const dep of deps) {
				if (!visited.has(dep)) {
					visited.add(dep);
					queue.push(dep);
				}
			}
		}

		return false;
	};

	const candidateFiles = collectTestFiles(testsDir, rootDir).sort();
	/** @type {string[]} */
	const discovered = [];

	for (const relPath of candidateFiles) {
		if (excluded.has(relPath)) {
			continue;
		}
		if (isDateSensitiveSuite(resolve(rootDir, relPath))) {
			discovered.push(relPath);
		}
	}

	return discovered;
}

/**
 * Run discovered date-sensitive test suites in fresh child processes across non-UTC timezones.
 *
 * @param {{
 *   rootDir?: string;
 *   testsDir?: string;
 *   exclude?: Iterable<string>;
 *   timezones?: readonly string[];
 *   extraArgs?: readonly string[];
 *   runnerScript?: string;
 *   spawn?: typeof spawnSync;
 *   env?: NodeJS.ProcessEnv;
 *   log?: (message: string) => void;
 *   errorLog?: (message: string) => void;
 * }} [options]
 * @returns {{
 *   exitCode: number;
 *   signal: NodeJS.Signals | null;
 *   discoveredFiles: string[];
 *   failedTimezone: string | null;
 * }}
 */
export function runTimezoneTests(options = {}) {
	const rootDir = resolve(options.rootDir ?? process.cwd());
	const timezones = options.timezones ?? NON_UTC_TIMEZONES;
	const extraArgs = options.extraArgs ?? [];
	const runnerScript = options.runnerScript ?? DEFAULT_RUNNER_SCRIPT;
	const spawn = options.spawn ?? spawnSync;
	const baseEnv = options.env ?? process.env;
	const log = options.log ?? ((message) => console.log(message));
	const errorLog = options.errorLog ?? ((message) => console.error(message));

	const discoveredFiles = discoverTimezoneTestFiles({
		rootDir,
		testsDir: options.testsDir,
		exclude: options.exclude
	});

	if (discoveredFiles.length === 0) {
		errorLog('Error: No date-sensitive test suites were discovered under tests/.');
		return {
			exitCode: 1,
			signal: null,
			discoveredFiles,
			failedTimezone: null
		};
	}

	for (const tz of timezones) {
		log(`Running ${discoveredFiles.length} date-sensitive test suites under TZ=${tz}`);
		/** @type {NodeJS.ProcessEnv} */
		const childEnv = { ...baseEnv, TZ: tz };
		delete childEnv.NODE_TEST_CONTEXT;
		delete childEnv.NODE_TEST_WORKER_ID;

		const result = spawn(process.execPath, [runnerScript, ...extraArgs, ...discoveredFiles], {
			cwd: rootDir,
			stdio: 'inherit',
			env: childEnv
		});

		if (result.error) {
			throw result.error;
		}
		if (result.signal) {
			return {
				exitCode: 1,
				signal: result.signal,
				discoveredFiles,
				failedTimezone: tz
			};
		}
		const status = result.status ?? 1;
		if (status !== 0) {
			return {
				exitCode: status,
				signal: null,
				discoveredFiles,
				failedTimezone: tz
			};
		}
	}

	return {
		exitCode: 0,
		signal: null,
		discoveredFiles,
		failedTimezone: null
	};
}

if (import.meta.main) {
	const outcome = runTimezoneTests({
		extraArgs: process.argv.slice(2)
	});
	if (outcome.signal) {
		process.exitCode = 1;
		process.kill(process.pid, outcome.signal);
	} else {
		process.exitCode = outcome.exitCode;
	}
}

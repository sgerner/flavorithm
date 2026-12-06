import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { test } from 'node:test';

const gitignorePath = resolve('.gitignore');
const dockerignorePath = resolve('.dockerignore');

interface DockerIgnoreRule {
	negated: boolean;
	segments: string[];
	matchAll: boolean;
}

function cleanPosixRelativePath(rawPath: string): string {
	let cleaned = rawPath.replaceAll('\\', '/').trim();
	while (cleaned.startsWith('/')) cleaned = cleaned.slice(1);
	while (cleaned.endsWith('/')) cleaned = cleaned.slice(0, -1);
	if (!cleaned) return '';
	const normalized = posix.normalize(cleaned);
	if (normalized === '.' || normalized === '') return '';
	return normalized.startsWith('./') ? normalized.slice(2) : normalized;
}

function matchSegment(value: string, pattern: string): boolean {
	let vIdx = 0;
	let pIdx = 0;
	let starIdx = -1;
	let matchIdx = 0;

	while (vIdx < value.length) {
		if (pIdx < pattern.length && pattern[pIdx] === '\\' && pIdx + 1 < pattern.length) {
			if (value[vIdx] === pattern[pIdx + 1]) {
				vIdx += 1;
				pIdx += 2;
				continue;
			}
		} else if (pIdx < pattern.length && (pattern[pIdx] === '?' || pattern[pIdx] === value[vIdx])) {
			vIdx += 1;
			pIdx += 1;
			continue;
		} else if (pIdx < pattern.length && pattern[pIdx] === '*') {
			starIdx = pIdx;
			matchIdx = vIdx;
			pIdx += 1;
			continue;
		}

		if (starIdx !== -1) {
			pIdx = starIdx + 1;
			matchIdx += 1;
			vIdx = matchIdx;
			continue;
		}

		return false;
	}

	while (pIdx < pattern.length && pattern[pIdx] === '*') {
		pIdx += 1;
	}

	return pIdx === pattern.length;
}

function matchSegments(pathSegments: string[], patternSegments: string[]): boolean {
	const pLen = patternSegments.length;
	const sLen = pathSegments.length;
	const dp: boolean[][] = Array.from({ length: pLen + 1 }, () => Array(sLen + 1).fill(false));
	dp[0]![0] = true;

	for (let i = 1; i <= pLen; i += 1) {
		if (patternSegments[i - 1] === '**') {
			dp[i]![0] = dp[i - 1]![0]!;
		}
	}

	for (let i = 1; i <= pLen; i += 1) {
		const pat = patternSegments[i - 1]!;
		for (let j = 1; j <= sLen; j += 1) {
			if (pat === '**') {
				dp[i]![j] = dp[i - 1]![j]! || dp[i]![j - 1]!;
			} else if (dp[i - 1]![j - 1]! && matchSegment(pathSegments[j - 1]!, pat)) {
				dp[i]![j] = true;
			}
		}
	}

	return dp[pLen]![sLen]!;
}

function parseDockerIgnore(contents: string): DockerIgnoreRule[] {
	const rules: DockerIgnoreRule[] = [];
	const lines = contents.replace(/^\ufeff/, '').split(/\r?\n/);

	for (const rawLine of lines) {
		const trimmed = rawLine.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;

		let negated = false;
		let rawPattern = trimmed;
		if (rawPattern.startsWith('!')) {
			negated = true;
			rawPattern = rawPattern.slice(1).trim();
		}
		if (!rawPattern) continue;

		if (rawPattern === '.') {
			rules.push({ negated, segments: [], matchAll: true });
			continue;
		}

		const cleaned = cleanPosixRelativePath(rawPattern);
		if (!cleaned) continue;
		rules.push({
			negated,
			segments: cleaned.split('/'),
			matchAll: false
		});
	}

	return rules;
}

function isDockerIgnored(rules: DockerIgnoreRule[], candidatePath: string): boolean {
	const cleaned = cleanPosixRelativePath(candidatePath);
	assert.notEqual(
		cleaned,
		'',
		`Candidate path must not be empty: ${JSON.stringify(candidatePath)}`
	);
	const pathSegments = cleaned.split('/');

	let ignored = false;
	for (const rule of rules) {
		let matched = rule.matchAll;
		if (!matched) {
			for (let prefixLen = 1; prefixLen <= pathSegments.length; prefixLen += 1) {
				if (matchSegments(pathSegments.slice(0, prefixLen), rule.segments)) {
					matched = true;
					break;
				}
			}
		}
		if (matched) {
			ignored = !rule.negated;
		}
	}

	return ignored;
}

function runGit(cwd: string, args: string[]): string {
	const result = spawnSync('git', args, {
		cwd,
		encoding: 'utf8',
		env: {
			...process.env,
			GIT_AUTHOR_NAME: 'Ignore Test',
			GIT_AUTHOR_EMAIL: 'ignore-test@flavorithm.test',
			GIT_COMMITTER_NAME: 'Ignore Test',
			GIT_COMMITTER_EMAIL: 'ignore-test@flavorithm.test'
		}
	});
	assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
	return result.stdout;
}

test('.gitignore blocks backups, databases, and key files while retaining .env.example and data/', () => {
	const gitignoreContents = readFileSync(gitignorePath, 'utf8');
	const lines = gitignoreContents.split(/\r?\n/).map((line) => line.trim());
	assert.ok(lines.includes('!.env.example'), '.gitignore must keep !.env.example');
	assert.ok(lines.includes('codeql-svelte/'), '.gitignore must ignore codeql-svelte/');
	assert.ok(lines.includes('backups/'), '.gitignore must ignore backups/');
	assert.ok(lines.includes('oauth.key'), '.gitignore must ignore oauth.key');
	assert.ok(lines.includes('*.key'), '.gitignore must ignore *.key');
	assert.equal(
		lines.includes('data/') || lines.includes('data'),
		false,
		'.gitignore must preserve the data/ directory itself for fresh local installs'
	);

	const repoDir = mkdtempSync(join(tmpdir(), 'flavorithm-gitignore-test-'));
	try {
		runGit(repoDir, ['init', '-q']);
		copyFileSync(gitignorePath, join(repoDir, '.gitignore'));

		const fixtures: Array<{ path: string; shouldStage: boolean }> = [
			{ path: '.gitignore', shouldStage: true },
			{ path: '.env.example', shouldStage: true },
			{ path: 'data/.keep', shouldStage: true },
			{ path: 'src/routes/+page.svelte', shouldStage: true },
			{ path: '.env', shouldStage: false },
			{ path: '.env.local', shouldStage: false },
			{ path: '.env.production', shouldStage: false },
			{ path: '.env.updater', shouldStage: false },
			{ path: 'codeql-svelte/src/routes/+page.svelte.ts', shouldStage: false },
			{ path: 'backups/flavorithm.sqlite', shouldStage: false },
			{ path: 'backups/oauth.key', shouldStage: false },
			{ path: 'backups/2026-11-28/snapshot.json', shouldStage: false },
			{ path: 'data/flavorithm.sqlite', shouldStage: false },
			{ path: 'data/flavorithm.sqlite-wal', shouldStage: false },
			{ path: 'data/flavorithm.sqlite-shm', shouldStage: false },
			{ path: 'data/kitchen.db', shouldStage: false },
			{ path: 'data/kitchen.db-journal', shouldStage: false },
			{ path: 'data/oauth.key', shouldStage: false },
			{ path: 'oauth.key', shouldStage: false },
			{ path: 'nested/keys/oauth.key', shouldStage: false },
			{ path: 'nested/certs/tls.key', shouldStage: false },
			{ path: 'nested/db/local.sqlite', shouldStage: false },
			{ path: 'nested/db/local.sqlite-wal', shouldStage: false },
			{ path: 'nested/db/local.db', shouldStage: false },
			{ path: 'nested/db/local.db-shm', shouldStage: false }
		];

		for (const fixture of fixtures) {
			const fullPath = join(repoDir, fixture.path);
			mkdirSync(dirname(fullPath), { recursive: true });
			if (fixture.path !== '.gitignore') {
				writeFileSync(fullPath, `fixture:${fixture.path}\n`, 'utf8');
			}
		}

		runGit(repoDir, ['add', '.']);
		const staged = new Set(
			runGit(repoDir, ['diff', '--cached', '--name-only']).split(/\r?\n/).filter(Boolean)
		);

		for (const fixture of fixtures) {
			assert.equal(
				staged.has(fixture.path),
				fixture.shouldStage,
				`Expected git add . staged=${String(fixture.shouldStage)} for ${fixture.path}`
			);
		}
	} finally {
		rmSync(repoDir, { recursive: true, force: true });
	}
});

test('.dockerignore excludes backups, secrets, databases, and non-build files while retaining Dockerfile inputs', () => {
	const rawDockerignore = readFileSync(dockerignorePath, 'utf8');
	const lines = rawDockerignore.split(/\r?\n/).map((line) => line.trim());
	assert.equal(
		lines.includes('!.env.example'),
		false,
		'.dockerignore must omit !.env.example so .env.example edits do not invalidate Docker build cache'
	);
	assert.equal(
		lines.includes('*'),
		false,
		'.dockerignore must use targeted exclusions instead of *'
	);

	const scriptsIdx = lines.indexOf('scripts');
	const readinessExceptionIdx = lines.indexOf('!scripts/readiness.mjs');
	assert.notEqual(scriptsIdx, -1, '.dockerignore must exclude scripts');
	assert.ok(
		readinessExceptionIdx > scriptsIdx,
		'!scripts/readiness.mjs must follow scripts so Dockerfile can copy scripts/readiness.mjs'
	);

	const rules = parseDockerIgnore(rawDockerignore);

	const excludedPaths = [
		'backups',
		'backups/flavorithm.sqlite',
		'backups/oauth.key',
		'backups/archive/restore.tar',
		'data',
		'data/flavorithm.sqlite',
		'data/oauth.key',
		'oauth.key',
		'nested/oauth.key',
		'nested/deep/service.key',
		'.hidden.key',
		'flavorithm.sqlite',
		'flavorithm.sqlite-wal',
		'flavorithm.sqlite-shm',
		'nested/sub/flavorithm.sqlite',
		'nested/sub/flavorithm.sqlite-wal',
		'kitchen.db',
		'kitchen.db-journal',
		'nested/sub/kitchen.db',
		'nested/sub/kitchen.db-shm',
		'.env',
		'.env.local',
		'.env.production',
		'.env.updater',
		'.env.example',
		'.git/HEAD',
		'.github/workflows/ci.yml',
		'.husky/pre-commit',
		'.svelte-kit/tsconfig.json',
		'.vite/deps/_metadata.json',
		'build/handler.js',
		'codeql-svelte',
		'codeql-svelte/src/routes/+page.svelte.ts',
		'dist/index.js',
		'coverage/lcov.info',
		'node_modules/vite/package.json',
		'deploy',
		'deploy/skynet/update.sh',
		'deploy/skynet/compose.override.yml',
		'docs',
		'docs/docker-deployment.md',
		'scripts/smoke-test.mjs',
		'scripts/sso-smoke-test.mjs',
		'scripts/seed-dev.mjs',
		'tests',
		'tests/ignore-rules.test.ts',
		'Dockerfile',
		'.dockerignore',
		'.gitignore',
		'.prettierignore',
		'.prettierrc.json',
		'.stitch.json',
		'AGENTS.md',
		'README.md',
		'compose.yml',
		'tsconfig.scripts.json',
		'tsconfig.server.json',
		'.DS_Store',
		'npm-debug.log'
	];

	for (const candidate of excludedPaths) {
		assert.equal(
			isDockerIgnored(rules, candidate),
			true,
			`Expected .dockerignore to exclude ${candidate}`
		);
	}

	const retainedPaths = [
		'package.json',
		'package-lock.json',
		'server.mjs',
		'scripts/readiness.mjs',
		'src/',
		'src/app.html',
		'src/hooks.server.ts',
		'src/service-worker.ts',
		'src/routes/+page.svelte',
		'src/lib/server/oauth-storage.ts',
		'static/',
		'static/favicon.svg',
		'static/manifest.webmanifest',
		'vite.config.ts',
		'tsconfig.json',
		'tsconfig.service-worker.json'
	];

	for (const candidate of retainedPaths) {
		assert.equal(
			isDockerIgnored(rules, candidate),
			false,
			`Expected .dockerignore to retain ${candidate}`
		);
	}
});

test('Docker ignore evaluator enforces root anchoring and sequential negation semantics', () => {
	const rootAnchoredRules = parseDockerIgnore(
		'*.key\n*.sqlite*\nscripts\n!scripts/readiness.mjs\n'
	);
	assert.equal(isDockerIgnored(rootAnchoredRules, 'oauth.key'), true);
	assert.equal(
		isDockerIgnored(rootAnchoredRules, 'backups/oauth.key'),
		false,
		'Root-anchored *.key without **/ does not match subdirectory files in .dockerignore'
	);
	assert.equal(
		isDockerIgnored(rootAnchoredRules, 'backups/flavorithm.sqlite'),
		false,
		'Root-anchored *.sqlite* without **/ does not match subdirectory files in .dockerignore'
	);
	assert.equal(isDockerIgnored(rootAnchoredRules, 'scripts/readiness.mjs'), false);
	assert.equal(isDockerIgnored(rootAnchoredRules, 'scripts/smoke-test.mjs'), true);

	const misorderedNegation = parseDockerIgnore('!scripts/readiness.mjs\nscripts\n');
	assert.equal(
		isDockerIgnored(misorderedNegation, 'scripts/readiness.mjs'),
		true,
		'Excluding scripts after !scripts/readiness.mjs overrides the earlier exception'
	);
});

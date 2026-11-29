import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * @typedef {{
 *   repository?: { full_name?: string | null } | null;
 *   pull_request?: {
 *     base?: { ref?: string | null } | null;
 *   } | null;
 * }} PullRequestEventPayload
 */

/**
 * @typedef {{
 *   fresh: boolean;
 *   skipped: boolean;
 *   headSha: string | null;
 *   baseParentSha: string | null;
 *   prHeadSha: string | null;
 *   mainSha: string | null;
 *   baseBranch: string;
 *   reason: string;
 * }} PrFreshnessResult
 */

const REPOSITORY_PATTERN = /^(?!\.{1,2}\/)(?!.*\/\.{1,2}$)[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/i;
const GITHUB_TOKEN_PATTERN = /\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g;
const AUTH_SCHEME_PATTERN = /\b(Bearer|Basic)\s+[^\s,;)"']+/gi;
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * @param {string} message
 * @param {string} secret
 * @returns {string}
 */
export function redactSecret(message, secret) {
	let redacted = message;
	const trimmed = secret.trim();
	if (trimmed) {
		redacted = redacted.replaceAll(trimmed, '[redacted]');
		const encoded = encodeURIComponent(trimmed);
		if (encoded && encoded !== trimmed) {
			redacted = redacted.replaceAll(encoded, '[redacted]');
		}
	}
	redacted = redacted.replace(GITHUB_TOKEN_PATTERN, '[redacted]');
	redacted = redacted.replace(AUTH_SCHEME_PATTERN, '$1 [redacted]');
	return redacted;
}

/**
 * @param {string} branch
 * @returns {boolean}
 */
export function isValidBranchName(branch) {
	if (!branch || branch.length > 255) return false;
	if (
		branch.startsWith('/') ||
		branch.endsWith('/') ||
		branch.startsWith('.') ||
		branch.endsWith('.') ||
		branch.endsWith('.lock') ||
		branch.includes('..') ||
		branch.includes('//') ||
		branch.includes('@{')
	) {
		return false;
	}
	return /^[A-Za-z0-9._/-]+$/.test(branch);
}

/**
 * Parses raw `git cat-file -p HEAD` output strictly up to the first blank line
 * so commit message bodies cannot spoof `parent` header entries.
 *
 * @param {string} rawCommitObject
 * @returns {{ parents: string[]; tree: string | null }}
 */
export function parseCommitHeader(rawCommitObject) {
	const normalized = rawCommitObject.replace(/\r\n/g, '\n');
	const blankLineIndex = normalized.indexOf('\n\n');
	const headerSection = blankLineIndex === -1 ? normalized : normalized.slice(0, blankLineIndex);
	/** @type {string[]} */
	const parents = [];
	/** @type {string | null} */
	let tree = null;

	for (const line of headerSection.split('\n')) {
		if (line.startsWith('tree ')) {
			const sha = line.slice('tree '.length).trim();
			if (!COMMIT_SHA_PATTERN.test(sha)) {
				throw new Error('HEAD commit header contains an invalid tree SHA.');
			}
			tree = sha.toLowerCase();
		} else if (line.startsWith('parent ')) {
			const sha = line.slice('parent '.length).trim();
			if (!COMMIT_SHA_PATTERN.test(sha)) {
				throw new Error('HEAD commit header contains an invalid parent SHA.');
			}
			parents.push(sha.toLowerCase());
		}
	}

	return { parents, tree };
}

/**
 * Reads `HEAD` and its commit header directly from the object database so
 * `--depth=1` shallow checkouts of `refs/pull/<number>/merge` retain parent SHAs.
 *
 * @param {{ cwd?: string }} [options]
 * @returns {{ headSha: string; baseParentSha: string; prHeadSha: string; parents: string[] }}
 */
export function readHeadMergeParents({ cwd = process.cwd() } = {}) {
	/** @type {string} */
	let headShaRaw;
	/** @type {string} */
	let rawCommitObject;
	try {
		headShaRaw = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
			cwd,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe']
		}).trim();
		rawCommitObject = execFileSync('git', ['cat-file', '-p', 'HEAD'], {
			cwd,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe']
		});
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		throw new Error(`Failed to inspect HEAD commit via git: ${detail}`);
	}

	if (!COMMIT_SHA_PATTERN.test(headShaRaw)) {
		throw new Error('git rev-parse HEAD did not return a 40-character hexadecimal SHA.');
	}
	const headSha = headShaRaw.toLowerCase();
	const { parents } = parseCommitHeader(rawCommitObject);
	if (parents.length < 2) {
		throw new Error(
			`HEAD (${headSha}) is not a pull-request merge commit (found ${parents.length} parent(s)); expected refs/pull/<number>/merge.`
		);
	}

	return {
		headSha,
		baseParentSha: parents[0],
		prHeadSha: parents[1],
		parents
	};
}

/**
 * @param {string} rawApiUrl
 * @returns {URL}
 */
function parseGitHubApiBase(rawApiUrl) {
	/** @type {URL} */
	let parsed;
	try {
		parsed = new URL(rawApiUrl);
	} catch {
		throw new Error('GITHUB_API_URL must be a valid HTTP(S) URL.');
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
		throw new Error('GITHUB_API_URL must use http: or https: protocol.');
	}
	if (parsed.username || parsed.password) {
		throw new Error('GITHUB_API_URL must not embed credentials.');
	}
	return parsed;
}

/**
 * @param {{
 *   githubApiBase: URL;
 *   repository: string;
 *   branch: string;
 *   token: string;
 *   fetchImpl: typeof fetch;
 * }} options
 * @returns {Promise<string>}
 */
async function fetchBranchTipSha({ githubApiBase, repository, branch, token, fetchImpl }) {
	const baseHref = githubApiBase.href.replace(/\/+$/, '');
	const [owner, repo] = repository.split('/');
	const encodedBranch = branch
		.split('/')
		.map((segment) => encodeURIComponent(segment))
		.join('/');
	const refUrl = new URL(`${baseHref}/repos/${owner}/${repo}/git/ref/heads/${encodedBranch}`);

	const controller = new AbortController();
	const timeoutId = setTimeout(
		() => controller.abort(new Error('GitHub ref request timed out.')),
		REQUEST_TIMEOUT_MS
	);

	/** @type {Response} */
	let response;
	try {
		response = await fetchImpl(refUrl, {
			headers: {
				Accept: 'application/vnd.github+json',
				Authorization: `Bearer ${token}`,
				'X-GitHub-Api-Version': '2022-11-28',
				'User-Agent': 'flavorithm-pr-freshness'
			},
			redirect: 'error',
			signal: controller.signal
		});
	} finally {
		clearTimeout(timeoutId);
	}

	if (!response.ok) {
		let detail = '';
		try {
			const errorPayload = /** @type {{ message?: unknown } | null} */ (await response.json());
			if (typeof errorPayload?.message === 'string' && errorPayload.message.trim()) {
				const sanitized = redactSecret(
					errorPayload.message.replace(/\s+/g, ' ').trim().slice(0, 200),
					token
				);
				detail = `: ${sanitized}`;
			}
		} catch {
			// Ignore non-JSON error bodies and report HTTP status alone.
		}
		throw new Error(
			`GitHub ref request for refs/heads/${branch} failed (${response.status})${detail}.`
		);
	}

	const payload =
		/** @type {{ ref?: unknown; object?: { sha?: unknown; type?: unknown } | null } | null} */ (
			await response.json()
		);
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		throw new Error(`GitHub ref response for refs/heads/${branch} was not a JSON object.`);
	}
	const refObject = payload.object;
	if (!refObject || typeof refObject !== 'object') {
		throw new Error(`GitHub ref response for refs/heads/${branch} did not contain an object.`);
	}
	if (refObject.type !== undefined && refObject.type !== 'commit') {
		throw new Error(
			`GitHub ref refs/heads/${branch} resolved to ${String(refObject.type)}, expected commit.`
		);
	}
	if (typeof refObject.sha !== 'string' || !COMMIT_SHA_PATTERN.test(refObject.sha)) {
		throw new Error(
			`GitHub ref refs/heads/${branch} did not contain a 40-character hexadecimal commit SHA.`
		);
	}

	return refObject.sha.toLowerCase();
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {PullRequestEventPayload | undefined}
 */
function readOptionalEventPayload(env) {
	const eventPath = env.GITHUB_EVENT_PATH?.trim();
	if (!eventPath) return undefined;
	return /** @type {PullRequestEventPayload} */ (JSON.parse(readFileSync(eventPath, 'utf8')));
}

/**
 * @param {{
 *   env?: NodeJS.ProcessEnv;
 *   event?: PullRequestEventPayload;
 *   cwd?: string;
 *   fetchImpl?: typeof fetch;
 * }} [options]
 * @returns {Promise<PrFreshnessResult>}
 */
export async function verifyPrFreshness({
	env = process.env,
	event,
	cwd = process.cwd(),
	fetchImpl = fetch
} = {}) {
	const eventName = env.GITHUB_EVENT_NAME?.trim() ?? '';
	if (eventName && eventName !== 'pull_request') {
		return {
			fresh: true,
			skipped: true,
			headSha: null,
			baseParentSha: null,
			prHeadSha: null,
			mainSha: null,
			baseBranch: 'main',
			reason: `ignoring ${eventName} trigger`
		};
	}

	const token = env.GITHUB_TOKEN?.trim() ?? '';
	if (!token) {
		throw new Error('GITHUB_TOKEN is required to verify pull request base freshness.');
	}

	let parsedEvent = event;
	if (!parsedEvent && (!env.GITHUB_REPOSITORY?.trim() || !env.GITHUB_BASE_REF?.trim())) {
		parsedEvent = readOptionalEventPayload(env);
	}

	const repository =
		env.GITHUB_REPOSITORY?.trim() || parsedEvent?.repository?.full_name?.trim() || '';
	if (!REPOSITORY_PATTERN.test(repository)) {
		throw new Error('GITHUB_REPOSITORY must be set in owner/repo format.');
	}

	const baseBranch =
		env.GITHUB_BASE_REF?.trim() || parsedEvent?.pull_request?.base?.ref?.trim() || 'main';
	if (!isValidBranchName(baseBranch)) {
		throw new Error('Target base branch name is invalid.');
	}

	const githubApiBase = parseGitHubApiBase(env.GITHUB_API_URL?.trim() || 'https://api.github.com');
	const { headSha, baseParentSha, prHeadSha } = readHeadMergeParents({ cwd });
	const mainSha = await fetchBranchTipSha({
		githubApiBase,
		repository,
		branch: baseBranch,
		token,
		fetchImpl
	});

	if (baseParentSha !== mainSha) {
		return {
			fresh: false,
			skipped: false,
			headSha,
			baseParentSha,
			prHeadSha,
			mainSha,
			baseBranch,
			reason: `Pull request merge commit ${headSha} is stale: first parent ${baseParentSha} lags behind live refs/heads/${baseBranch} (${mainSha}). Update or rebase the pull request branch onto ${baseBranch} and re-run checks.`
		};
	}

	return {
		fresh: true,
		skipped: false,
		headSha,
		baseParentSha,
		prHeadSha,
		mainSha,
		baseBranch,
		reason: `Pull request base is fresh: HEAD ${headSha} merges current refs/heads/${baseBranch} (${mainSha}).`
	};
}

/**
 * @param {unknown} error
 * @param {string} secret
 * @returns {string}
 */
function formatRedactedError(error, secret) {
	if (error instanceof Error) {
		const causeMessage =
			error.cause instanceof Error && error.cause.message !== error.message
				? ` (${error.cause.message})`
				: '';
		return redactSecret(`${error.message}${causeMessage}`, secret);
	}
	return redactSecret(String(error), secret);
}

async function main() {
	const token = process.env.GITHUB_TOKEN?.trim() ?? '';
	const result = await verifyPrFreshness();
	const safeReason = redactSecret(result.reason, token);
	if (!result.fresh) {
		console.error(safeReason);
		process.exitCode = 1;
		return;
	}
	console.log(safeReason);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	main().catch((error) => {
		console.error(formatRedactedError(error, process.env.GITHUB_TOKEN?.trim() ?? ''));
		process.exitCode = 1;
	});
}

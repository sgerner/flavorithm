import { appendFileSync, readFileSync } from 'node:fs';

/**
 * @typedef {{
 *   id?: unknown;
 *   name?: unknown;
 *   path?: unknown;
 *   head_sha?: unknown;
 *   head_branch?: unknown;
 *   event?: unknown;
 *   status?: unknown;
 *   conclusion?: unknown;
 *   run_number: number;
 *   run_attempt?: unknown;
 *   head_repository?: {
 *     full_name?: unknown;
 *     fork?: unknown;
 *   } | null;
 * }} WorkflowRunRecord
 */

/**
 * @typedef {{
 *   repository?: { full_name?: string | null } | null;
 *   inputs?: { commit_sha?: unknown } | null;
 *   workflow_run?: (Record<string, unknown> & {
 *     event?: unknown;
 *     head_branch?: unknown;
 *     head_sha?: unknown;
 *     status?: unknown;
 *     conclusion?: unknown;
 *     head_repository?: {
 *       full_name?: unknown;
 *       fork?: unknown;
 *     } | null;
 *   }) | null;
 * }} WorkflowRunEventPayload
 */

/**
 * @typedef {{
 *   maxRetries: number;
 *   baseDelayMs: number;
 *   maxRetryDelayMs: number;
 *   requestTimeoutMs: number;
 *   remainingSleepMs: number;
 * }} RetryBudget
 */

/** @type {ReadonlyArray<readonly [string, string]>} */
const REQUIRED_WORKFLOWS = [
	['CI', '.github/workflows/ci.yml'],
	['Security', '.github/workflows/security.yml']
];

const MANIFEST_ACCEPT_HEADER = [
	'application/vnd.oci.image.index.v1+json',
	'application/vnd.oci.image.manifest.v1+json',
	'application/vnd.docker.distribution.manifest.list.v2+json',
	'application/vnd.docker.distribution.manifest.v2+json'
].join(', ');

const REPOSITORY_PATTERN = /^(?!\.{1,2}\/)(?!.*\/\.{1,2}$)[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/i;
const MAX_PAGES = 50;
const PER_PAGE = 100;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;
const DEFAULT_MAX_TOTAL_RETRY_DELAY_MS = 180_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const USER_AGENT = 'flavorithm-publish-gate';

/**
 * @param {string | undefined} rawValue
 * @param {number} fallback
 * @param {{ min?: number; max?: number }} [bounds]
 * @returns {number}
 */
function parseEnvInt(rawValue, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
	if (typeof rawValue !== 'string' || !rawValue.trim()) return fallback;
	const parsed = Number.parseInt(rawValue.trim(), 10);
	if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
	return parsed;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {RetryBudget}
 */
function createRetryBudget(env) {
	return {
		maxRetries: parseEnvInt(env.PUBLISH_GATE_MAX_RETRIES, DEFAULT_MAX_RETRIES, {
			min: 0,
			max: 10
		}),
		baseDelayMs: parseEnvInt(env.PUBLISH_GATE_RETRY_BASE_DELAY_MS, DEFAULT_RETRY_BASE_DELAY_MS, {
			min: 0,
			max: 60_000
		}),
		maxRetryDelayMs: parseEnvInt(env.PUBLISH_GATE_MAX_RETRY_DELAY_MS, DEFAULT_MAX_RETRY_DELAY_MS, {
			min: 0,
			max: 120_000
		}),
		requestTimeoutMs: parseEnvInt(env.PUBLISH_GATE_REQUEST_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, {
			min: 20,
			max: 60_000
		}),
		remainingSleepMs: parseEnvInt(
			env.PUBLISH_GATE_MAX_TOTAL_RETRY_DELAY_MS,
			DEFAULT_MAX_TOTAL_RETRY_DELAY_MS,
			{
				min: 0,
				max: 240_000
			}
		)
	};
}

/**
 * @param {string | null | undefined} headerValue
 * @param {number} [now]
 * @returns {number | null}
 */
export function parseRetryAfterMs(headerValue, now = Date.now()) {
	if (typeof headerValue !== 'string') return null;
	const trimmed = headerValue.trim();
	if (!trimmed) return null;
	if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
		const seconds = Number(trimmed);
		if (Number.isFinite(seconds) && seconds >= 0) {
			return Math.ceil(seconds * 1000);
		}
		return null;
	}
	const parsedDate = Date.parse(trimmed);
	if (!Number.isNaN(parsedDate)) {
		return Math.max(0, parsedDate - now);
	}
	return null;
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isRedirectError(error) {
	if (!(error instanceof Error)) return false;
	const cause = /** @type {{ message?: unknown } | undefined} */ (error.cause);
	const combined = `${error.message} ${typeof cause?.message === 'string' ? cause.message : ''}`;
	return /redirect/i.test(combined);
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
	if (ms <= 0) return Promise.resolve();
	return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

/**
 * @param {RetryBudget} retryBudget
 * @param {number} attempt
 * @param {number | null} [retryAfterMs]
 * @returns {number | null}
 */
function reserveRetryDelayMs(retryBudget, attempt, retryAfterMs = null) {
	const rawDelayMs = retryAfterMs !== null ? retryAfterMs : retryBudget.baseDelayMs * 2 ** attempt;
	const cappedDelayMs = Math.min(rawDelayMs, retryBudget.maxRetryDelayMs);
	if (cappedDelayMs > 0 && retryBudget.remainingSleepMs <= 0) return null;
	const delayMs = Math.min(cappedDelayMs, retryBudget.remainingSleepMs);
	retryBudget.remainingSleepMs -= delayMs;
	return delayMs;
}

let globalFetchWarmed = false;

/**
 * Pre-initialize Node's lazy built-in `fetch` / `undici` dispatcher (and its WASM HTTP parser when
 * tight sub-second timeouts are configured) before arming per-request timeout timers so cold-start
 * module/WASM initialization cannot consume tight timeout budgets under heavy CPU load.
 *
 * @param {typeof fetch} fetchImpl
 * @param {number} requestTimeoutMs
 * @returns {Promise<void>}
 */
async function ensureGlobalFetchWarmed(fetchImpl, requestTimeoutMs) {
	if (globalFetchWarmed || fetchImpl !== globalThis.fetch) return;
	globalFetchWarmed = true;
	const { createServer } = await import('node:http');
	new Request('http://127.0.0.1');
	if (requestTimeoutMs < 1_000) {
		const warmupServer = createServer((_req, res) => {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end('{}');
		});
		try {
			await new Promise((resolveListen, rejectListen) => {
				warmupServer.once('error', rejectListen);
				warmupServer.listen(0, '127.0.0.1', () => resolveListen(undefined));
			});
			const address = warmupServer.address();
			if (address && typeof address === 'object') {
				const warmupUrl = `http://127.0.0.1:${address.port}/warmup`;
				await (await globalThis.fetch(warmupUrl)).json();
				await (await globalThis.fetch(warmupUrl)).json();
			}
		} catch {
			// Best-effort warmup; proceed with live request path if loopback bind is unavailable.
		} finally {
			await new Promise((resolveClose) => warmupServer.close(() => resolveClose(undefined)));
		}
		return;
	}
	await globalThis.fetch('http://127.0.0.1:1', { signal: AbortSignal.abort() }).catch(() => {});
}

/**
 * @param {URL | string} url
 * @param {RequestInit} init
 * @param {{
 *   fetchImpl: typeof fetch;
 *   retryBudget: RetryBudget;
 * }} context
 * @returns {Promise<Response>}
 */
async function fetchWithRetry(url, init, { fetchImpl, retryBudget }) {
	await ensureGlobalFetchWarmed(fetchImpl, retryBudget.requestTimeoutMs);
	for (let attempt = 0; attempt <= retryBudget.maxRetries; attempt += 1) {
		const controller = new AbortController();
		/** @type {ReturnType<typeof setTimeout> | undefined} */
		let timeoutId;
		/** @type {ReturnType<typeof setImmediate> | undefined} */
		let immediateId;
		let headersSettled = false;
		const clearRequestTimeout = () => {
			if (timeoutId !== undefined) {
				clearTimeout(timeoutId);
				timeoutId = undefined;
			}
			if (immediateId !== undefined) {
				clearImmediate(immediateId);
				immediateId = undefined;
			}
		};
		try {
			const responsePromise = fetchImpl(url, {
				...init,
				signal: controller.signal
			});
			timeoutId = setTimeout(() => {
				// Keep Immediate ref'd while awaiting headers so libuv polls with a 0ms timeout:
				// already-buffered fast responses win in poll, while genuinely stalled requests
				// abort immediately in the check phase without waiting for future network I/O.
				immediateId = setImmediate(() => {
					controller.abort(
						new DOMException('The operation was aborted due to timeout', 'TimeoutError')
					);
				});
				if (headersSettled) {
					immediateId.unref?.();
				}
			}, retryBudget.requestTimeoutMs);
			timeoutId.unref?.();
			const response = await responsePromise;
			headersSettled = true;
			clearRequestTimeout();
			const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
			const isRetryableStatus =
				response.status === 429 ||
				(response.status >= 500 && response.status < 600) ||
				(response.status === 403 && retryAfterMs !== null);
			const armBodyTimeout = () => {
				const bodyTimeoutId = setTimeout(() => {
					controller.abort(
						new DOMException('The operation was aborted due to timeout', 'TimeoutError')
					);
				}, retryBudget.requestTimeoutMs);
				bodyTimeoutId.unref?.();
			};
			if (!isRetryableStatus || attempt === retryBudget.maxRetries) {
				armBodyTimeout();
				return response;
			}
			const delayMs = reserveRetryDelayMs(retryBudget, attempt, retryAfterMs);
			if (delayMs === null) {
				armBodyTimeout();
				return response;
			}
			await response.body?.cancel().catch(() => {});
			await sleep(delayMs);
		} catch (error) {
			headersSettled = true;
			clearRequestTimeout();
			if (isRedirectError(error) || attempt === retryBudget.maxRetries) {
				throw error;
			}
			const delayMs = reserveRetryDelayMs(retryBudget, attempt);
			if (delayMs === null) throw error;
			await sleep(delayMs);
		}
	}
	throw new Error('Exhausted publish gate HTTP retry loop unexpectedly.');
}

/**
 * @param {unknown} rawPath
 * @returns {string}
 */
export function normalizeWorkflowPath(rawPath) {
	if (typeof rawPath !== 'string') return '';
	const atIndex = rawPath.indexOf('@');
	return (atIndex === -1 ? rawPath : rawPath.slice(0, atIndex)).replace(/^\/+/, '');
}

/**
 * @param {string | null | undefined} linkHeader
 * @param {string} expectedOrigin
 * @returns {URL | null}
 */
function parseNextLink(linkHeader, expectedOrigin) {
	if (typeof linkHeader !== 'string' || !linkHeader.trim()) return null;
	for (const segment of linkHeader.split(',')) {
		if (!/;\s*rel="next"(?:\s*;|\s*$)/.test(segment)) continue;
		const match = segment.match(/<([^>]+)>/);
		if (!match?.[1]) continue;
		const nextUrl = new URL(match[1]);
		if (nextUrl.origin !== expectedOrigin) {
			throw new Error('Refusing cross-origin pagination link from GitHub API.');
		}
		return nextUrl;
	}
	return null;
}

/**
 * @param {WorkflowRunRecord} candidate
 * @param {WorkflowRunRecord | undefined} current
 * @returns {boolean}
 */
function isNewerRun(candidate, current) {
	if (!current) return true;
	if (candidate.run_number !== current.run_number) {
		return candidate.run_number > current.run_number;
	}
	const candidateAttempt = typeof candidate.run_attempt === 'number' ? candidate.run_attempt : 1;
	const currentAttempt = typeof current.run_attempt === 'number' ? current.run_attempt : 1;
	if (candidateAttempt !== currentAttempt) {
		return candidateAttempt > currentAttempt;
	}
	const candidateId = typeof candidate.id === 'number' ? candidate.id : 0;
	const currentId = typeof current.id === 'number' ? current.id : 0;
	return candidateId > currentId;
}

/**
 * @param {URL} githubApiBase
 * @param {string} repository
 * @param {string} endpointPath
 * @returns {URL}
 */
function buildGithubRepoUrl(githubApiBase, repository, endpointPath) {
	const baseHref = githubApiBase.href.replace(/\/+$/, '');
	const [owner, repo] = repository.split('/');
	return new URL(`${baseHref}/repos/${owner}/${repo}/${endpointPath}`);
}

/**
 * @param {URL} url
 * @param {{ token: string; fetchImpl: typeof fetch; retryBudget: RetryBudget }} options
 * @returns {Promise<Response>}
 */
function fetchGithubApi(url, { token, fetchImpl, retryBudget }) {
	return fetchWithRetry(
		url,
		{
			headers: {
				Accept: 'application/vnd.github+json',
				Authorization: `Bearer ${token}`,
				'X-GitHub-Api-Version': '2022-11-28',
				'User-Agent': USER_AGENT
			},
			redirect: 'error'
		},
		{ fetchImpl, retryBudget }
	);
}

/**
 * @param {URL} url
 * @param {{ accept: string; scheme: 'Basic' | 'Bearer'; secret: string; fetchImpl: typeof fetch; retryBudget: RetryBudget }} options
 * @returns {Promise<Response>}
 */
async function fetchGhcr(url, { accept, scheme, secret, fetchImpl, retryBudget }) {
	try {
		return await fetchWithRetry(
			url,
			{
				headers: {
					Accept: accept,
					Authorization: `${scheme} ${secret}`,
					'User-Agent': USER_AGENT
				},
				redirect: 'error'
			},
			{ fetchImpl, retryBudget }
		);
	} catch (error) {
		const rawMessage = error instanceof Error ? error.message : String(error);
		throw new Error(redactSecret(rawMessage, secret), { cause: undefined });
	}
}

/**
 * @param {{ event?: unknown; head_branch?: unknown; head_repository?: unknown }} run
 * @param {string} repository
 * @returns {string | null}
 */
function getMainPushRejectionReason(run, repository) {
	if (run.event !== 'push') return `ignoring ${run.event || 'non-push'} workflow_run`;
	if (run.head_branch !== 'main') return `ignoring branch ${run.head_branch || 'unknown'}`;
	const headRepo =
		run.head_repository && typeof run.head_repository === 'object'
			? /** @type {{ fork?: unknown; full_name?: unknown }} */ (run.head_repository)
			: null;
	if (
		!headRepo ||
		headRepo.fork === true ||
		typeof headRepo.full_name !== 'string' ||
		headRepo.full_name.toLowerCase() !== repository.toLowerCase()
	) {
		return 'ignoring fork or external repository workflow_run';
	}
	return null;
}

/**
 * @param {{
 *   githubApiBase: URL;
 *   repository: string;
 *   headSha: string;
 *   token: string;
 *   fetchImpl: typeof fetch;
 *   retryBudget: RetryBudget;
 * }} options
 * @returns {Promise<{ onMain: boolean; reason?: string }>}
 */
async function checkMainAncestry({
	githubApiBase,
	repository,
	headSha,
	token,
	fetchImpl,
	retryBudget
}) {
	const compareUrl = buildGithubRepoUrl(githubApiBase, repository, `compare/main...${headSha}`);
	const response = await fetchGithubApi(compareUrl, { token, fetchImpl, retryBudget });
	if (response.status === 404) {
		await response.body?.cancel().catch(() => {});
		return {
			onMain: false,
			reason: `commit ${headSha} was not found when comparing against main`
		};
	}
	if (!response.ok) {
		throw new Error(`GitHub commit comparison failed (${response.status}).`);
	}
	const data = /** @type {{ status?: unknown } | null} */ (await response.json());
	if (data?.status !== 'identical' && data?.status !== 'behind') {
		const statusLabel = typeof data?.status === 'string' ? data.status : 'unknown';
		return {
			onMain: false,
			reason: `commit ${headSha} is not on main (compare status: ${statusLabel})`
		};
	}
	return { onMain: true };
}

/**
 * @param {{
 *   githubApiBase: URL;
 *   repository: string;
 *   headSha: string;
 *   token: string;
 *   fetchImpl: typeof fetch;
 *   retryBudget: RetryBudget;
 * }} options
 * @returns {Promise<unknown[]>}
 */
async function fetchWorkflowRuns({
	githubApiBase,
	repository,
	headSha,
	token,
	fetchImpl,
	retryBudget
}) {
	const makePageUrl = (/** @type {number} */ page) => {
		const url = buildGithubRepoUrl(githubApiBase, repository, 'actions/runs');
		url.searchParams.set('head_sha', headSha);
		url.searchParams.set('event', 'push');
		url.searchParams.set('branch', 'main');
		url.searchParams.set('per_page', String(PER_PAGE));
		url.searchParams.set('page', String(page));
		return url;
	};

	/** @type {unknown[]} */
	const runs = [];
	let page = 1;
	/** @type {URL | null} */
	let nextUrl = makePageUrl(page);

	while (nextUrl) {
		if (page > MAX_PAGES) {
			throw new Error('Exceeded pagination limit while listing GitHub workflow runs.');
		}
		const response = await fetchGithubApi(nextUrl, { token, fetchImpl, retryBudget });
		if (!response.ok) {
			throw new Error(`GitHub workflow runs request failed (${response.status}).`);
		}
		const data = /** @type {{ workflow_runs?: unknown; total_count?: unknown } | null} */ (
			await response.json()
		);
		if (!Array.isArray(data?.workflow_runs)) {
			throw new Error('GitHub workflow runs response did not contain a workflow_runs array.');
		}
		runs.push(...data.workflow_runs);

		const linkedNext = parseNextLink(response.headers.get('link'), githubApiBase.origin);
		if (linkedNext) {
			nextUrl = linkedNext;
			page += 1;
		} else if (
			typeof data.total_count === 'number' &&
			runs.length < data.total_count &&
			data.workflow_runs.length === PER_PAGE
		) {
			page += 1;
			nextUrl = makePageUrl(page);
		} else {
			nextUrl = null;
		}
	}

	return runs;
}

/**
 * @param {{
 *   ghcrBase: URL;
 *   repository: string;
 *   actor: string;
 *   token: string;
 *   tag: string;
 *   fetchImpl: typeof fetch;
 *   retryBudget: RetryBudget;
 * }} options
 * @returns {Promise<boolean>}
 */
async function checkGhcrTagExists({
	ghcrBase,
	repository,
	actor,
	token,
	tag,
	fetchImpl,
	retryBudget
}) {
	const baseHref = ghcrBase.href.replace(/\/+$/, '');
	const imageRepository = repository.toLowerCase();
	const tokenUrl = new URL(`${baseHref}/token`);
	tokenUrl.searchParams.set('service', 'ghcr.io');
	tokenUrl.searchParams.set('scope', `repository:${imageRepository}:pull`);

	const basicCredentials = Buffer.from(`${actor}:${token}`, 'utf8').toString('base64');
	const tokenResponse = await fetchGhcr(tokenUrl, {
		accept: 'application/json',
		scheme: 'Basic',
		secret: basicCredentials,
		fetchImpl,
		retryBudget
	});
	if (!tokenResponse.ok) {
		throw new Error(`GHCR token login failed (${tokenResponse.status}).`);
	}
	const tokenPayload = /** @type {{ token?: unknown; access_token?: unknown } | null} */ (
		await tokenResponse.json()
	);
	const registryToken = tokenPayload?.token || tokenPayload?.access_token;
	if (typeof registryToken !== 'string' || !registryToken.trim()) {
		throw new Error('GHCR token login response did not include a pull token.');
	}

	const manifestUrl = new URL(`${baseHref}/v2/${imageRepository}/manifests/${tag}`);
	const manifestResponse = await fetchGhcr(manifestUrl, {
		accept: MANIFEST_ACCEPT_HEADER,
		scheme: 'Bearer',
		secret: registryToken,
		fetchImpl,
		retryBudget
	});
	if (manifestResponse.status === 200) {
		await manifestResponse.body?.cancel().catch(() => {});
		return true;
	}
	if (manifestResponse.status === 404) {
		await manifestResponse.body?.cancel().catch(() => {});
		return false;
	}
	throw new Error(`GHCR manifest inspection failed (${manifestResponse.status}).`);
}

/**
 * @param {{
 *   env?: NodeJS.ProcessEnv;
 *   event?: WorkflowRunEventPayload;
 *   fetchImpl?: typeof fetch;
 * }} [options]
 * @returns {Promise<{ ready: boolean; reason: string; commitSha?: string }>}
 */
export async function verifyPublishGates({ env = process.env, event, fetchImpl = fetch } = {}) {
	const token = env.GITHUB_TOKEN?.trim() ?? '';
	if (!token) {
		throw new Error('GITHUB_TOKEN is required to verify publish gates.');
	}

	/** @type {WorkflowRunEventPayload | undefined} */
	let parsedEvent = event;
	if (!parsedEvent) {
		const eventPath = env.GITHUB_EVENT_PATH?.trim();
		if (!eventPath) {
			throw new Error('GITHUB_EVENT_PATH is required to read the workflow_run payload.');
		}
		parsedEvent = /** @type {WorkflowRunEventPayload} */ (
			JSON.parse(readFileSync(eventPath, 'utf8'))
		);
	}

	const eventName = env.GITHUB_EVENT_NAME?.trim() || 'workflow_run';
	if (eventName !== 'workflow_run' && eventName !== 'workflow_dispatch') {
		return { ready: false, reason: `ignoring ${eventName} trigger` };
	}

	const repository =
		env.GITHUB_REPOSITORY?.trim() || parsedEvent?.repository?.full_name?.trim() || '';
	if (!REPOSITORY_PATTERN.test(repository)) {
		throw new Error('GITHUB_REPOSITORY must be set in owner/repo format.');
	}

	const githubApiBase = new URL(env.GITHUB_API_URL?.trim() || 'https://api.github.com');
	const ghcrBase = new URL(env.GHCR_URL?.trim() || 'https://ghcr.io');
	const retryBudget = createRetryBudget(env);

	/** @type {string} */
	let headSha;
	if (eventName === 'workflow_dispatch') {
		const githubRef = env.GITHUB_REF?.trim() ?? '';
		if (githubRef !== 'refs/heads/main') {
			return {
				ready: false,
				reason: `ignoring workflow_dispatch on ${githubRef || 'unknown ref'}`
			};
		}
		const rawCommitSha = parsedEvent?.inputs?.commit_sha;
		if (typeof rawCommitSha !== 'string' || !COMMIT_SHA_PATTERN.test(rawCommitSha)) {
			throw new Error(
				'workflow_dispatch inputs.commit_sha must be a 40-character hexadecimal commit SHA.'
			);
		}
		headSha = rawCommitSha.toLowerCase();

		const ancestry = await checkMainAncestry({
			githubApiBase,
			repository,
			headSha,
			token,
			fetchImpl,
			retryBudget
		});
		if (!ancestry.onMain) {
			return { ready: false, reason: ancestry.reason ?? `commit ${headSha} is not on main` };
		}
	} else {
		const workflowRun = parsedEvent?.workflow_run;
		if (!workflowRun || typeof workflowRun !== 'object') {
			throw new Error('Event payload does not contain a workflow_run object.');
		}

		const rejectionReason = getMainPushRejectionReason(workflowRun, repository);
		if (rejectionReason !== null) return { ready: false, reason: rejectionReason };

		if (
			typeof workflowRun.head_sha !== 'string' ||
			!COMMIT_SHA_PATTERN.test(workflowRun.head_sha)
		) {
			throw new Error('workflow_run.head_sha must be a 40-character hexadecimal commit SHA.');
		}
		headSha = workflowRun.head_sha.toLowerCase();

		if (workflowRun.status !== 'completed' || workflowRun.conclusion !== 'success') {
			return {
				ready: false,
				reason: `triggering workflow run did not succeed (${workflowRun.status ?? 'unknown'}/${workflowRun.conclusion ?? 'none'})`
			};
		}
	}

	const runs = await fetchWorkflowRuns({
		githubApiBase,
		repository,
		headSha,
		token,
		fetchImpl,
		retryBudget
	});

	/** @type {Map<string, WorkflowRunRecord>} */
	const latestByPath = new Map();
	const requiredPaths = new Set(REQUIRED_WORKFLOWS.map(([, path]) => path));

	for (const rawRun of runs) {
		if (!rawRun || typeof rawRun !== 'object') continue;
		const run = /** @type {Record<string, unknown>} */ (rawRun);
		if (typeof run.head_sha !== 'string' || run.head_sha.toLowerCase() !== headSha) continue;
		if (getMainPushRejectionReason(run, repository) !== null) continue;
		const normalizedPath = normalizeWorkflowPath(run.path);
		if (!requiredPaths.has(normalizedPath)) continue;
		if (typeof run.run_number !== 'number' || !Number.isFinite(run.run_number)) {
			throw new Error(`Workflow run for ${normalizedPath} is missing a numeric run_number.`);
		}
		const typedRun = /** @type {WorkflowRunRecord} */ (run);
		if (isNewerRun(typedRun, latestByPath.get(normalizedPath))) {
			latestByPath.set(normalizedPath, typedRun);
		}
	}

	for (const [label, workflowPath] of REQUIRED_WORKFLOWS) {
		const latest = latestByPath.get(workflowPath);
		if (!latest) {
			return { ready: false, reason: `${label} push run has not been recorded yet` };
		}
		if (latest.status !== 'completed') {
			return {
				ready: false,
				reason: `${label} push run #${latest.run_number} is ${latest.status}`
			};
		}
		if (latest.conclusion !== 'success') {
			return {
				ready: false,
				reason: `${label} push run #${latest.run_number} concluded with ${latest.conclusion ?? 'none'}`
			};
		}
	}

	const tag = `sha-${headSha}`;
	const actor = env.GITHUB_ACTOR?.trim() || repository.split('/')[0];
	const alreadyPublished = await checkGhcrTagExists({
		ghcrBase,
		repository,
		actor,
		token,
		tag,
		fetchImpl,
		retryBudget
	});
	if (alreadyPublished) {
		return { ready: false, reason: `tag ${tag} already exists in ghcr.io` };
	}

	return {
		ready: true,
		commitSha: headSha,
		reason: `CI and Security push runs succeeded and ${tag} is not in ghcr.io`
	};
}

/**
 * @param {string} message
 * @param {string} secret
 * @returns {string}
 */
function redactSecret(message, secret) {
	if (!secret) return message;
	return message.replaceAll(secret, '[redacted]');
}

async function main() {
	const result = await verifyPublishGates();
	const outputPath = process.env.GITHUB_OUTPUT?.trim();
	if (outputPath) {
		const lines = [`ready=${result.ready}`];
		if (result.commitSha) {
			lines.push(`commit_sha=${result.commitSha}`);
		}
		appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
	}
	console.log(`ready=${result.ready} (${result.reason})`);
}

if (import.meta.main) {
	main().catch((error) => {
		const rawMessage = error instanceof Error ? error.message : String(error);
		console.error(redactSecret(rawMessage, process.env.GITHUB_TOKEN?.trim() ?? ''));
		process.exitCode = 1;
	});
}

import { extractCoverId, isValidCoverId } from '#lib/cover-cache.ts';
import { MAX_RECIPES } from '#lib/domain.ts';
import type { Recipe } from '#lib/types.ts';

export type CoverSyncIssueKind = 'upload-failed' | 'missing-local';

export type CoverSyncIssue = {
	coverId: string;
	recipeTitles: string[];
	reason: string;
	kind: CoverSyncIssueKind;
	retryable: boolean;
};

export const UNAVAILABLE_LOCAL_COVER_REASON =
	'Cover photo is missing on the server and is not available on this device.';

export async function fetchMissingCoverIds(
	coverIds: readonly string[],
	options?: {
		headers?: HeadersInit;
		signal?: AbortSignal;
		fetchImpl?: typeof fetch;
	}
): Promise<string[]> {
	const uniqueIds: string[] = [];
	const seen = new Set<string>();
	for (const id of coverIds) {
		if (!isValidCoverId(id) || seen.has(id)) continue;
		seen.add(id);
		uniqueIds.push(id);
		if (uniqueIds.length >= MAX_RECIPES) break;
	}
	if (uniqueIds.length === 0) return [];

	const fetchFn = options?.fetchImpl ?? fetch;
	const requestHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
	if (options?.headers) {
		const extra = new Headers(options.headers);
		extra.forEach((value, key) => {
			requestHeaders[key] = value;
		});
	}

	const response = await fetchFn('/api/recipe-covers/missing', {
		method: 'POST',
		credentials: 'same-origin',
		headers: requestHeaders,
		body: JSON.stringify({ ids: uniqueIds }),
		signal: options?.signal
	});

	const payload = (await response.json().catch(() => null)) as {
		missing?: unknown;
		error?: unknown;
		code?: unknown;
	} | null;

	if (!response.ok) {
		const message =
			typeof payload?.error === 'string' && payload.error.trim()
				? payload.error.trim()
				: 'Could not verify recipe cover photos with the server.';
		throw Object.assign(new Error(message), {
			status: response.status,
			...(typeof payload?.code === 'string' ? { code: payload.code } : {})
		});
	}

	if (
		!payload ||
		!Array.isArray(payload.missing) ||
		payload.missing.some((id) => typeof id !== 'string')
	) {
		throw new Error('The server returned an invalid cover manifest. Try syncing again.');
	}

	const allowed = new Set(uniqueIds);
	const missing: string[] = [];
	const seenMissing = new Set<string>();
	for (const id of payload.missing) {
		if (allowed.has(id) && !seenMissing.has(id)) {
			seenMissing.add(id);
			missing.push(id);
		}
	}
	return missing;
}

export function buildCoverSyncIssues(
	recipes: readonly Pick<Recipe, 'title' | 'image'>[],
	failureReasonsById: Readonly<Record<string, string>>,
	unavailableIds: readonly string[]
): CoverSyncIssue[] {
	const titlesByCoverId = new Map<string, string[]>();
	for (const recipe of recipes) {
		const id = extractCoverId(recipe?.image);
		if (!id) continue;
		const title = recipe.title?.trim() || 'Untitled recipe';
		const list = titlesByCoverId.get(id);
		if (list) {
			if (!list.includes(title)) list.push(title);
		} else {
			titlesByCoverId.set(id, [title]);
		}
	}

	const issues: CoverSyncIssue[] = [];
	const seen = new Set<string>();

	for (const [coverId, reason] of Object.entries(failureReasonsById)) {
		if (seen.has(coverId)) continue;
		const recipeTitles = titlesByCoverId.get(coverId);
		if (!recipeTitles?.length) continue;
		seen.add(coverId);
		issues.push({
			coverId,
			recipeTitles,
			reason: reason?.trim() || 'Could not upload the cover photo.',
			kind: 'upload-failed',
			retryable: true
		});
	}

	for (const coverId of unavailableIds) {
		if (seen.has(coverId)) continue;
		const recipeTitles = titlesByCoverId.get(coverId);
		if (!recipeTitles?.length) continue;
		seen.add(coverId);
		issues.push({
			coverId,
			recipeTitles,
			reason: UNAVAILABLE_LOCAL_COVER_REASON,
			kind: 'missing-local',
			retryable: false
		});
	}

	return issues;
}

export function createCoverManifestTracker() {
	let activeHouseholdId: string | null = null;
	const verifiedIds = new Set<string>();
	const checkedIds = new Set<string>();
	const unavailableIds = new Set<string>();

	function ensureHousehold(householdId: string) {
		if (activeHouseholdId !== householdId) {
			activeHouseholdId = householdId;
			verifiedIds.clear();
			checkedIds.clear();
			unavailableIds.clear();
		}
	}

	return {
		reset() {
			activeHouseholdId = null;
			verifiedIds.clear();
			checkedIds.clear();
			unavailableIds.clear();
		},
		getUncheckedIds(
			householdId: string,
			referencedIds: readonly string[],
			options?: { force?: boolean }
		): string[] {
			ensureHousehold(householdId);
			const capped: string[] = [];
			const seen = new Set<string>();
			for (const id of referencedIds) {
				if (!isValidCoverId(id) || seen.has(id)) continue;
				seen.add(id);
				if (options?.force || !checkedIds.has(id)) {
					capped.push(id);
					if (capped.length >= MAX_RECIPES) break;
				}
			}
			return capped;
		},
		markVerified(householdId: string, ids: readonly string[]) {
			ensureHousehold(householdId);
			for (const id of ids) {
				if (isValidCoverId(id)) {
					checkedIds.add(id);
					verifiedIds.add(id);
					unavailableIds.delete(id);
				}
			}
		},
		markUnavailable(householdId: string, ids: readonly string[]) {
			ensureHousehold(householdId);
			for (const id of ids) {
				if (isValidCoverId(id)) {
					checkedIds.add(id);
					verifiedIds.delete(id);
					unavailableIds.add(id);
				}
			}
		},
		markMissing(householdId: string, ids: readonly string[]) {
			ensureHousehold(householdId);
			for (const id of ids) {
				if (isValidCoverId(id)) {
					checkedIds.delete(id);
					verifiedIds.delete(id);
					unavailableIds.delete(id);
				}
			}
		},
		clearUnavailable(householdId: string, ids: readonly string[]) {
			ensureHousehold(householdId);
			for (const id of ids) {
				unavailableIds.delete(id);
			}
		},
		getUnavailableIds(householdId: string): string[] {
			ensureHousehold(householdId);
			return Array.from(unavailableIds);
		},
		isVerified(householdId: string, id: string): boolean {
			ensureHousehold(householdId);
			return verifiedIds.has(id);
		}
	};
}

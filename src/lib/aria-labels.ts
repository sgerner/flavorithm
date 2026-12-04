/**
 * Shared prefix-safe ARIA label builders and sibling collision disambiguators.
 *
 * Designed for WCAG 2.2:
 * - SC 2.4.6 Headings and Labels (Technique G131): distinct, target-specific labels for repeated controls
 * - SC 2.5.3 Label in Name (Technique G208 / avoiding Failure F96): accessible names begin with exact visible text
 * - SC 4.1.2 Name, Role, Value (Technique ARIA14): programmatic naming via aria-label
 */

/**
 * Collapses runs of whitespace into single spaces and trims leading/trailing whitespace.
 */
export function normalizeLabelPart(value: string | null | undefined): string {
	if (!value) return '';
	return value.replace(/\s+/g, ' ').trim();
}

/**
 * Checks whether `accessibleName` starts with `visibleText` at a clean token boundary,
 * satisfying WCAG 2.2 SC 2.5.3 (Technique G208) and preventing Failure F96.
 */
export function startsWithVisibleLabel(accessibleName: string, visibleText: string): boolean {
	const normalizedVisible = normalizeLabelPart(visibleText);
	if (!normalizedVisible) return true;
	const normalizedName = normalizeLabelPart(accessibleName);
	if (normalizedName === normalizedVisible) return true;
	if (!normalizedName.startsWith(normalizedVisible)) return false;
	const boundary = normalizedName.charAt(normalizedVisible.length);
	return boundary === ' ' || boundary === ',' || boundary === ':' || boundary === '·';
}

/**
 * Builds an accessible label guaranteed to begin with the exact normalized `visiblePrefix`,
 * followed by an optional `target` and optional comma-separated `qualifiers`.
 *
 * Examples:
 * - `prefixSafeLabel('Save recipe', 'Lemon Pasta')` -> `'Save recipe Lemon Pasta'`
 * - `prefixSafeLabel('Use first', 'Spinach', 'expires 2026-12-01')` -> `'Use first Spinach, expires 2026-12-01'`
 * - `prefixSafeLabel('Rate recipe', 'Chili', 'Sat, Nov 28')` -> `'Rate recipe Chili, Sat, Nov 28'`
 */
export function prefixSafeLabel(
	visiblePrefix: string,
	target?: string | null,
	...qualifiers: ReadonlyArray<string | null | undefined>
): string {
	const prefix = normalizeLabelPart(visiblePrefix);
	if (!prefix) {
		throw new Error('prefixSafeLabel requires a non-empty visiblePrefix');
	}
	const cleanTarget = normalizeLabelPart(target);
	const cleanQualifiers = qualifiers.map((entry) => normalizeLabelPart(entry)).filter(Boolean);

	let result = cleanTarget ? `${prefix} ${cleanTarget}` : prefix;
	if (cleanQualifiers.length > 0) {
		result = `${result}, ${cleanQualifiers.join(', ')}`;
	}
	return result;
}

/**
 * Creates a per-list stateful disambiguator that appends ordinal suffixes `(2)`, `(3)`, ...
 * when sibling accessible names collide, matching `ButlerChat.svelte` while preserving
 * the leading visible label prefix.
 */
export function createLabelDisambiguator(): (label: string) => string {
	const counts = new Map<string, number>();
	const used = new Set<string>();
	return (label: string): string => {
		const base = normalizeLabelPart(label);
		if (!base) return '';
		let next = (counts.get(base) ?? 0) + 1;
		let candidate = next === 1 ? base : `${base} (${next})`;
		while (used.has(candidate)) {
			next += 1;
			candidate = `${base} (${next})`;
		}
		counts.set(base, next);
		used.add(candidate);
		return candidate;
	};
}

/**
 * Disambiguates a sequence of sibling accessible names in order using ordinal suffixes `(2)`, `(3)`, ...
 */
export function disambiguateLabels(labels: readonly string[]): string[] {
	const nextLabel = createLabelDisambiguator();
	return labels.map((label) => nextLabel(label));
}

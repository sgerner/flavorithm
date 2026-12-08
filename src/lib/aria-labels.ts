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
export function createLabelDisambiguator(options?: {
	normalized?: boolean;
}): (label: string) => string {
	const counts = new Map<string, number>();
	const used = new Set<string>();
	const skipNormalize = Boolean(options?.normalized);
	return (label: string): string => {
		const base = skipNormalize ? label : normalizeLabelPart(label);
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

export interface ShoppingRowLabelInput {
	id: string;
	name?: string | null;
	source?: string | null;
	quantity?: string | null;
	unit?: string | null;
	checked?: boolean;
	editing?: boolean;
}

export interface ShoppingRowLabels {
	group: string;
	check: string;
	toggle?: string;
	edit?: string;
	remove: string;
	editName: string;
	editQuantity: string;
	editUnit: string;
}

export type ShoppingStaticRowLabelInput = Omit<ShoppingRowLabelInput, 'checked'>;

export type ShoppingStaticRowLabels = Omit<ShoppingRowLabels, 'check'>;

export interface ShoppingCheckLabelEntry {
	id: string;
	purchased: string;
	needed: string;
}

export interface ShoppingCheckLabelInput {
	id: string;
	name?: string | null;
	source?: string | null;
	quantity?: string | null;
	unit?: string | null;
	checked?: boolean;
}

function normalizeShoppingRowLabelParts(
	row: Pick<ShoppingStaticRowLabelInput, 'name' | 'source' | 'quantity' | 'unit'>
): { name: string; source: string; amount: string } {
	const name = normalizeLabelPart(row.name) || 'shopping item';
	const source = normalizeLabelPart(row.source);
	const cleanQuantity = normalizeLabelPart(row.quantity);
	const cleanUnit = normalizeLabelPart(row.unit);
	const amount =
		cleanQuantity && cleanUnit ? `${cleanQuantity} ${cleanUnit}` : cleanQuantity || cleanUnit;
	return { name, source, amount };
}

/**
 * Builds checked-invariant, disambiguated, prefix-safe ARIA labels for visible shopping rows
 * (`group`, `toggle`, `edit`, `remove`, `editName`, `editQuantity`, `editUnit`), skipping hidden
 * read-only `toggle` and `edit` controls when a row is in inline edit mode so sibling ordinals
 * do not shift.
 */
export function shoppingStaticRowLabels(
	rows: ReadonlyArray<ShoppingStaticRowLabelInput>
): Map<string, ShoppingStaticRowLabels> {
	const disambiguateGroup = createLabelDisambiguator();
	const disambiguateToggle = createLabelDisambiguator();
	const disambiguateEdit = createLabelDisambiguator();
	const disambiguateRemove = createLabelDisambiguator();
	const disambiguateEditName = createLabelDisambiguator();
	const disambiguateEditQuantity = createLabelDisambiguator();
	const disambiguateEditUnit = createLabelDisambiguator();
	const map = new Map<string, ShoppingStaticRowLabels>();

	for (const row of rows) {
		const { name, source, amount } = normalizeShoppingRowLabelParts(row);
		const editing = Boolean(row.editing);

		map.set(row.id, {
			group: disambiguateGroup(prefixSafeLabel(name, undefined, source, amount)),
			toggle: editing
				? undefined
				: disambiguateToggle(prefixSafeLabel(name, undefined, source, amount)),
			edit: editing ? undefined : disambiguateEdit(prefixSafeLabel('Edit', name, source, amount)),
			remove: disambiguateRemove(prefixSafeLabel('Remove', name, source, amount)),
			editName: disambiguateEditName(prefixSafeLabel('Item name for', name, source, amount)),
			editQuantity: disambiguateEditQuantity(prefixSafeLabel('Quantity of', name, source, amount)),
			editUnit: disambiguateEditUnit(prefixSafeLabel('Unit for', name, source, amount))
		});
	}

	return map;
}

/**
 * Precomputes checked-invariant `Mark <name> purchased/needed` base checkbox labels for visible
 * shopping rows so checked toggles only disambiguate checkbox labels without re-normalizing text.
 */
export function prepareShoppingCheckLabels(
	rows: ReadonlyArray<ShoppingStaticRowLabelInput>
): ShoppingCheckLabelEntry[] {
	return rows.map((row) => {
		const { name, source, amount } = normalizeShoppingRowLabelParts(row);
		return {
			id: row.id,
			purchased: prefixSafeLabel('Mark', `${name} purchased`, source, amount),
			needed: prefixSafeLabel('Mark', `${name} needed`, source, amount)
		};
	});
}

/**
 * Disambiguates precomputed checkbox labels in order using duplicate-signature tracking so
 * toggling one duplicate item keeps every visible checkbox accessible name unique and prefix-safe.
 */
export function resolveShoppingCheckLabels(
	entries: readonly ShoppingCheckLabelEntry[],
	isChecked: (id: string, index: number) => boolean
): Map<string, string> {
	const counts = new Map<string, number>();
	const used = new Set<string>();
	const map = new Map<string, string>();
	for (let index = 0; index < entries.length; index += 1) {
		const entry = entries[index]!;
		const base = isChecked(entry.id, index) ? entry.needed : entry.purchased;
		if (!base) {
			map.set(entry.id, '');
			continue;
		}
		let next = (counts.get(base) ?? 0) + 1;
		let candidate = next === 1 ? base : `${base} (${next})`;
		while (used.has(candidate)) {
			next += 1;
			candidate = `${base} (${next})`;
		}
		counts.set(base, next);
		used.add(candidate);
		map.set(entry.id, candidate);
	}
	return map;
}

/**
 * Builds disambiguated, prefix-safe checkbox ARIA labels (`Mark <name> purchased/needed`) for
 * visible shopping rows.
 */
export function shoppingCheckLabels(
	rows: ReadonlyArray<ShoppingCheckLabelInput>
): Map<string, string> {
	return resolveShoppingCheckLabels(prepareShoppingCheckLabels(rows), (_id, index) =>
		Boolean(rows[index]?.checked)
	);
}

/**
 * Builds disambiguated, prefix-safe ARIA labels for visible shopping rows using source and
 * formatted quantity qualifiers, skipping hidden read-only `toggle` and `edit` controls when a
 * row is in inline edit mode so sibling ordinals do not shift.
 */
export function shoppingRowLabels(
	rows: ReadonlyArray<ShoppingRowLabelInput>
): Map<string, ShoppingRowLabels> {
	const staticLabels = shoppingStaticRowLabels(rows);
	const checkLabels = shoppingCheckLabels(rows);
	const map = new Map<string, ShoppingRowLabels>();

	for (const row of rows) {
		const base = staticLabels.get(row.id)!;
		map.set(row.id, {
			...base,
			check: checkLabels.get(row.id) ?? ''
		});
	}

	return map;
}

export interface ShoppingNoteLabelInput extends ShoppingStaticRowLabelInput {
	hasNote?: boolean;
	editingNote?: boolean;
}

export interface ShoppingNoteLabels {
	noteToggle?: string;
	noteInput: string;
	noteSave?: string;
	noteClear?: string;
}

/**
 * Builds disambiguated, prefix-safe ARIA labels for inline shopper note controls (`Add note`,
 * `Edit note`, `Shopper note for …`, `Save`, and `Clear`), skipping hidden controls on rows
 * currently in full edit or note-edit mode so sibling ordinals stay contiguous and unique.
 */
export function shoppingNoteLabels(
	rows: ReadonlyArray<ShoppingNoteLabelInput>
): Map<string, ShoppingNoteLabels> {
	const disambiguateAddNote = createLabelDisambiguator();
	const disambiguateEditNote = createLabelDisambiguator();
	const disambiguateNoteInput = createLabelDisambiguator();
	const disambiguateNoteSave = createLabelDisambiguator();
	const disambiguateNoteClear = createLabelDisambiguator();
	const map = new Map<string, ShoppingNoteLabels>();

	for (const row of rows) {
		const name = normalizeLabelPart(row.name) || 'shopping item';
		const source = normalizeLabelPart(row.source);
		const cleanQuantity = normalizeLabelPart(row.quantity);
		const cleanUnit = normalizeLabelPart(row.unit);
		const amount =
			cleanQuantity && cleanUnit ? `${cleanQuantity} ${cleanUnit}` : cleanQuantity || cleanUnit;
		const editing = Boolean(row.editing);
		const editingNote = !editing && Boolean(row.editingNote);
		const hasNote = Boolean(row.hasNote);

		const noteToggle =
			editing || editingNote
				? undefined
				: hasNote
					? disambiguateEditNote(prefixSafeLabel('Edit note', name, source, amount))
					: disambiguateAddNote(prefixSafeLabel('Add note', name, source, amount));

		map.set(row.id, {
			noteToggle,
			noteInput: disambiguateNoteInput(prefixSafeLabel('Shopper note for', name, source, amount)),
			noteSave: editingNote
				? disambiguateNoteSave(prefixSafeLabel('Save', `note for ${name}`, source, amount))
				: undefined,
			noteClear: editingNote
				? disambiguateNoteClear(prefixSafeLabel('Clear', `note for ${name}`, source, amount))
				: undefined
		});
	}

	return map;
}

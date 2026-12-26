<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { CloudOff, RefreshCw, Download } from '@lucide/svelte';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import { revealMotion } from '#lib/motion.ts';
	import DisclosureButton from '#lib/components/DisclosureButton.svelte';
	import type { CoverSyncIssue } from '#lib/cover-sync.ts';
	import type { AppState } from '#lib/types.ts';
	import type { DetachedHouseholdRecovery, SyncConflict } from '#lib/offline-sync.ts';
	let {
		kitchen,
		online,
		ready = true,
		pending,
		syncing,
		conflicts,
		retry,
		resolve,
		exportPending,
		syncNow,
		lastCheckedAt = null,
		now,
		revalidating = false,
		sessionExpired = false,
		signIn,
		discardRecovery,
		detachedRecovery = false,
		detachedRecoveryEntries = [],
		quarantined = false,
		error = '',
		coverSyncActive = false,
		coverSyncUploaded = 0,
		coverSyncTotal = 0,
		coverPendingCount = 0,
		coverIssues = [],
		retryCovers,
		dismissMissingCovers
	}: {
		kitchen: AppState;
		online: boolean;
		ready?: boolean;
		pending: boolean;
		syncing: boolean;
		conflicts: SyncConflict[];
		retry: () => void;
		resolve: (choice: 'local' | 'remote') => void;
		exportPending: () => void;
		syncNow?: () => void;
		lastCheckedAt?: number | null;
		now?: number;
		revalidating?: boolean;
		sessionExpired?: boolean;
		signIn?: () => void;
		discardRecovery?: () => void;
		detachedRecovery?: boolean;
		detachedRecoveryEntries?: DetachedHouseholdRecovery[];
		quarantined?: boolean;
		error?: string;
		coverSyncActive?: boolean;
		coverSyncUploaded?: number;
		coverSyncTotal?: number;
		coverPendingCount?: number;
		coverIssues?: CoverSyncIssue[];
		retryCovers?: () => void;
		dismissMissingCovers?: () => void;
	} = $props();
	const uid = $props.id();
	const reviewPanelId = `${uid}-conflicts`;
	const recoveryPanelId = `${uid}-recovery`;
	const coverReviewPanelId = `${uid}-cover-review`;
	let review = $state(false);
	let recoveryReview = $state(false);
	let coverReview = $state(false);
	let hasDiscardRecovery = $derived(Boolean(discardRecovery));
	let hasCoverWork = $derived(coverSyncActive || coverPendingCount > 0 || coverIssues.length > 0);
	let saved = $derived(
		online &&
			ready &&
			!sessionExpired &&
			!pending &&
			!syncing &&
			!revalidating &&
			!conflicts.length &&
			!error &&
			!detachedRecovery &&
			!hasCoverWork
	);
	let busySyncing = $derived(syncing || revalidating || coverSyncActive);
	let showSyncNow = $derived(
		ready && !sessionExpired && !detachedRecovery && !conflicts.length && !error
	);
	let hasRetryableCoverIssues = $derived(coverIssues.some((issue) => issue.retryable));
	let lastCheckedCopy = $derived.by(() => {
		if (lastCheckedAt === null || lastCheckedAt === undefined) return '';
		const referenceNow =
			now !== undefined ? now : typeof Date !== 'undefined' ? Date.now() : lastCheckedAt;
		const elapsedMs = referenceNow > lastCheckedAt ? referenceNow - lastCheckedAt : 0;
		const elapsedSeconds = (elapsedMs / 1000) | 0;
		if (elapsedSeconds < 45) return 'Checked just now';
		const elapsedMinutes = (elapsedSeconds / 60) | 0;
		if (elapsedMinutes < 60) return `Checked ${elapsedMinutes}m ago`;
		const elapsedHours = (elapsedMinutes / 60) | 0;
		if (elapsedHours < 24) return `Checked ${elapsedHours}h ago`;
		const elapsedDays = (elapsedHours / 24) | 0;
		return `Checked ${elapsedDays}d ago`;
	});
	let reviewOpen = $derived(!sessionExpired && review && conflicts.length > 0);
	let recoveryReviewOpen = $derived(
		!sessionExpired && recoveryReview && detachedRecovery && !reviewOpen
	);
	let coverReviewOpen = $derived(
		!sessionExpired && coverReview && hasCoverWork && !reviewOpen && !recoveryReviewOpen
	);
	let detachedSummary = $derived.by(() => {
		let recipes = 0;
		let pantry = 0;
		let meals = 0;
		let shopping = 0;
		let menus = 0;
		let quarantinedCount = 0;
		for (const entry of detachedRecoveryEntries) {
			const state = entry.pending?.local ?? entry.records?.[entry.records.length - 1]?.local;
			if (state) {
				recipes += state.recipes?.length ?? 0;
				pantry += state.pantry?.length ?? 0;
				meals += state.meals?.length ?? 0;
				shopping += state.shopping?.length ?? 0;
				menus += state.menus?.length ?? 0;
			}
			quarantinedCount += entry.quarantined?.length ?? 0;
		}
		const parts: string[] = [];
		if (recipes) parts.push(`${recipes} ${recipes === 1 ? 'recipe' : 'recipes'}`);
		if (pantry) parts.push(`${pantry} ${pantry === 1 ? 'pantry item' : 'pantry items'}`);
		if (meals) parts.push(`${meals} ${meals === 1 ? 'planned meal' : 'planned meals'}`);
		if (shopping) parts.push(`${shopping} ${shopping === 1 ? 'shopping item' : 'shopping items'}`);
		if (menus) parts.push(`${menus} ${menus === 1 ? 'saved menu' : 'saved menus'}`);
		if (quarantinedCount) {
			parts.push(
				`${quarantinedCount} ${quarantinedCount === 1 ? 'quarantined entry' : 'quarantined entries'}`
			);
		}
		return {
			householdCount: detachedRecoveryEntries.length,
			itemSummary: parts.join(', ')
		};
	});
	let conflictLabels = $derived.by(() => {
		const counts = new Map<string, number>();
		return conflicts.map((conflict) => {
			const base = describe(conflict.path);
			const next = (counts.get(base) ?? 0) + 1;
			counts.set(base, next);
			return next === 1 ? base : `${base} (${next})`;
		});
	});
	function describe(path: string): string {
		const match =
			/^kitchen\.(recipes|pantry|shopping|meals|menus)(?:\[([^\]]+)\])?(?:\.(.*))?$/.exec(path);
		const names: Record<string, string> = {
			maxTime: 'Cooking time',
			time: 'Total time',
			prepTime: 'Prep time',
			cookTime: 'Cook time',
			complexity: 'Difficulty',
			cuisines: 'Cuisines',
			diet: 'Diet',
			allergies: 'Allergies',
			quantity: 'Quantity',
			unit: 'Unit',
			category: 'Category',
			minQuantity: 'Minimum stock',
			restockQuantity: 'Restock amount',
			recipeId: 'Recipe',
			note: 'Note',
			completedAt: 'Cooking status',
			leftoverServings: 'Leftovers',
			title: 'Title',
			name: 'Name',
			days: 'Days',
			items: 'Menu items',
			dayOffset: 'Day',
			ingredients: 'Ingredients',
			steps: 'Instructions',
			stepSections: 'Step sections',
			source: 'Source link',
			sourceName: 'Source',
			servings: 'Servings',
			date: 'Date',
			slot: 'Meal',
			checked: 'Purchased',
			nutrition: 'Nutrition',
			calories: 'Calories',
			protein: 'Protein',
			carbs: 'Carbohydrates',
			fat: 'Fat',
			fiber: 'Fiber',
			ratings: 'Ratings'
		};
		if (match) {
			const group = match[1] as 'recipes' | 'pantry' | 'shopping' | 'meals' | 'menus';
			if (!match[2])
				return {
					recipes: 'Recipes',
					pantry: 'Pantry',
					shopping: 'Shopping list',
					meals: 'Meal plan',
					menus: 'Saved menus'
				}[group];
			const list = group === 'menus' ? (kitchen.menus ?? []) : kitchen[group];
			const item = list.find((entry) => entry.id === match[2]);
			const name =
				item && 'title' in item
					? item.title
					: item && 'name' in item
						? item.name
						: item && 'date' in item
							? `${item.date} ${item.slot}`
							: group === 'menus'
								? 'Removed menu'
								: 'Removed item';
			return `${name} · ${
				match[3]
					?.split('.')
					.map((field) => names[field] || field)
					.join(' · ') || (group === 'menus' ? 'Saved menu' : 'Item')
			}`;
		}
		const field = path.replace(/^kitchen\.preferences\./, '').split('.')[0];
		return names[field] || 'Kitchen preferences';
	}
	function valueText(value: unknown): string {
		if (value === undefined || value === null) return 'Removed';
		if (typeof value === 'boolean') return value ? 'Yes' : 'No';
		if (Array.isArray(value)) return value.length ? value.map(valueText).join('; ') : 'None';
		if (typeof value === 'object') {
			const item = value as Record<string, unknown>;
			if (typeof item.title === 'string') return item.title;
			if (
				typeof item.name === 'string' &&
				typeof item.days === 'number' &&
				Array.isArray(item.items)
			) {
				const dayLabel = item.days === 1 ? '1 day' : `${item.days} days`;
				const itemsText = item.items.length ? valueText(item.items) : 'No meals';
				return `${item.name} · ${dayLabel} · ${itemsText}`;
			}
			if (typeof item.dayOffset === 'number' && typeof item.slot === 'string') {
				const dayPrefix =
					Number.isFinite(item.dayOffset) && item.dayOffset >= 0
						? `Day ${item.dayOffset + 1} ${item.slot}`
						: item.slot;
				const parts: string[] = [dayPrefix];
				if (typeof item.recipeId === 'string' && item.recipeId.trim()) {
					const recipeTitle = (kitchen.recipes ?? [])
						.find((recipe) => recipe.id === item.recipeId)
						?.title?.trim();
					parts.push(recipeTitle || 'Removed recipe');
				}
				if (typeof item.note === 'string' && item.note.trim()) {
					parts.push(item.note.trim());
				}
				if (typeof item.servings === 'number') {
					parts.push(`${item.servings} ${item.servings === 1 ? 'serving' : 'servings'}`);
				}
				return parts.join(' · ');
			}
			if (typeof item.name === 'string') {
				const unit = typeof item.unit === 'string' ? item.unit.trim() : '';
				return `${item.name}${item.quantity !== undefined ? ` · ${item.quantity}${unit ? ` ${unit}` : ''}` : ''}`;
			}
			return Object.entries(item)
				.map(([key, entry]) => `${key}: ${valueText(entry)}`)
				.join('; ');
		}
		return String(value);
	}
</script>

<section
	class={{ 'sync-bar': saved, 'sync-notice': !saved }}
	role={saved ? undefined : 'region'}
	aria-label={saved ? undefined : 'Kitchen synchronization'}
	in:revealMotion|global
>
	<div class="sync-status-group">
		<div
			class={['sync-status-line', { muted: saved }]}
			role="status"
			aria-live="polite"
			aria-atomic="true"
		>
			{#if saved}
				<span>Kitchen saved</span>
			{:else if !online}<CloudOff size={18} aria-hidden="true" /><span>
					Offline{pending
						? ' · Changes pending on this device'
						: detachedRecovery
							? ' · Previous household recovery data saved on this device'
							: ''}{coverPendingCount > 0
						? ` · ${coverPendingCount} cover photo${coverPendingCount === 1 ? '' : 's'} pending on this device`
						: ''}
				</span>
			{:else if sessionExpired}<span>
					{pending
						? 'Session expired · Changes saved on this device'
						: 'Session expired · Sign in again to sync'}{coverPendingCount > 0
						? ` · ${coverPendingCount} cover photo${coverPendingCount === 1 ? '' : 's'} pending on this device`
						: ''}
				</span>
			{:else if conflicts.length}<span>Some kitchen changes need your review.</span>
			{:else if coverSyncActive && coverSyncTotal > 0}<RefreshCw
					size={18}
					aria-hidden="true"
				/><span>Uploading cover photos ({coverSyncUploaded} of {coverSyncTotal})…</span>
			{:else if busySyncing}<RefreshCw size={18} aria-hidden="true" /><span>
					Syncing your kitchen…
				</span>
			{:else if pending}<span>
					{error
						? 'Kitchen sync failed. Your changes are pending.'
						: 'Changes pending on this device. Waiting to sync.'}
				</span>
			{:else if error}<span>
					{error.includes('invalid')
						? 'That kitchen change was rejected. No pending changes are queued.'
						: !ready
							? 'Kitchen sync failed. No pending changes are queued.'
							: 'Kitchen storage or sync needs attention. No pending changes are queued.'}
				</span>
			{:else if !ready}<span>Kitchen sync has not finished. Retry sync to load your kitchen.</span>
			{:else if detachedRecovery}<span>
					Unsynced data from a previous household is saved on this device. Back it up or discard it
					when ready.
				</span>
			{:else if coverIssues.length > 0}<span>
					{coverIssues.length === 1
						? '1 recipe cover photo could not be synced.'
						: `${coverIssues.length} recipe cover photos could not be synced.`}
				</span>
			{:else if coverPendingCount > 0}<span>
					{coverPendingCount === 1
						? '1 cover photo pending on this device.'
						: `${coverPendingCount} cover photos pending on this device.`}
				</span>
			{:else}<span>Kitchen saved</span>{/if}
		</div>
		{#if lastCheckedCopy}
			<span class="sync-last-checked muted">· {lastCheckedCopy}</span>
		{/if}
	</div>
	{#if showSyncNow}
		<button
			class="secondary sync-now-button"
			type="button"
			disabled={!online || busySyncing}
			{@attach fromAction(busyAction, () => busySyncing)}
			onclick={() => {
				if (online && !busySyncing) (syncNow ?? retry)();
			}}
		>
			Sync now
		</button>
	{/if}
	{#if !saved}
		{#if sessionExpired && signIn}
			<button class="primary" type="button" onclick={signIn}>Sign in to unlock</button>
		{:else if conflicts.length}
			<DisclosureButton
				class="secondary"
				expanded={reviewOpen}
				controls={reviewOpen ? reviewPanelId : undefined}
				onclick={() => {
					review = !review;
					if (review) {
						coverReview = false;
						recoveryReview = false;
					}
				}}
			>
				Review changes
			</DisclosureButton>
		{:else if !sessionExpired && !showSyncNow && (!ready || pending || Boolean(error))}<button
				class="secondary"
				type="button"
				disabled={!online || busySyncing}
				{@attach fromAction(busyAction, () => busySyncing)}
				{@attach fromAction(focusHandoff, () => ({ fallback: '#kitchen-content' }))}
				onclick={() => {
					if (online && !busySyncing) retry();
				}}
			>
				Retry sync
			</button>
		{/if}
		{#if !sessionExpired && hasCoverWork}
			<DisclosureButton
				class="secondary"
				expanded={coverReviewOpen}
				controls={coverReviewOpen ? coverReviewPanelId : undefined}
				onclick={() => {
					coverReview = !coverReview;
					if (coverReview) {
						review = false;
						recoveryReview = false;
					}
				}}
			>
				Review cover uploads
			</DisclosureButton>
		{/if}
		{#if error && (!sessionExpired || error !== 'Authentication required')}<p
				class="error"
				role="alert"
			>
				{error}
			</p>{/if}
		{#if !sessionExpired && (pending || quarantined || conflicts.length > 0 || detachedRecovery || (Boolean(error) && (ready || error !== 'Could not load your kitchen.')) || error.includes('quarantined')) && !reviewOpen && !coverReviewOpen && !recoveryReviewOpen}
			<button class="secondary" type="button" onclick={exportPending}>
				<Download size={16} /> Back up my changes
			</button>
		{/if}
		{#if !sessionExpired && detachedRecovery}
			<DisclosureButton
				class="secondary"
				expanded={recoveryReviewOpen}
				controls={recoveryReviewOpen ? recoveryPanelId : undefined}
				onclick={() => {
					recoveryReview = !recoveryReview;
					if (recoveryReview) {
						review = false;
						coverReview = false;
					}
				}}
			>
				Review recovery data
			</DisclosureButton>
		{/if}
		{#if coverReviewOpen}
			<div id={coverReviewPanelId} class="sync-review">
				{#if coverSyncActive && coverSyncTotal > 0}
					<p>Uploading cover photos ({coverSyncUploaded} of {coverSyncTotal})…</p>
					<progress
						value={coverSyncUploaded}
						max={coverSyncTotal}
						aria-label="Cover upload progress"
					></progress>
				{:else if coverPendingCount > 0}
					<p>
						{coverPendingCount === 1
							? '1 cover photo is queued on this device and will retry when connected.'
							: `${coverPendingCount} cover photos are queued on this device and will retry when connected.`}
					</p>
				{/if}
				{#if coverIssues.length > 0}
					<p>
						{pending
							? 'Your recipe changes are still pending on this device, and these cover photos need attention before they appear on other devices.'
							: 'Your recipes are saved, but these cover photos still need attention before they appear on other devices.'}
					</p>
					<!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable cover issue list needs keyboard focus.) -->
					<div
						class="sync-review-list"
						tabindex="0"
						role="region"
						aria-label="Cover photo upload issues"
					>
						<ul>
							{#each coverIssues as issue (issue.coverId)}
								<li>
									<strong>{issue.recipeTitles.join(', ')}</strong>
									<div>{issue.reason}</div>
								</li>
							{/each}
						</ul>
					</div>
				{:else if pending}
					<p>Your recipe changes are still pending on this device.</p>
				{/if}
				<div class="sync-actions">
					<button class="secondary" type="button" onclick={exportPending}>
						<Download size={16} /> Back up my changes
					</button>
					{#if retryCovers && hasRetryableCoverIssues}
						<button
							class="primary"
							type="button"
							disabled={!online || coverSyncActive || !hasRetryableCoverIssues}
							{@attach fromAction(busyAction, () => coverSyncActive)}
							onclick={() => {
								if (online && !coverSyncActive && hasRetryableCoverIssues) retryCovers();
							}}
						>
							Retry covers
						</button>
					{/if}
					{#if dismissMissingCovers && coverIssues.some((issue) => issue.kind === 'missing-local')}
						<button class="secondary" type="button" onclick={dismissMissingCovers}>
							Dismiss missing covers
						</button>
					{/if}
				</div>
			</div>
		{/if}
		{#if recoveryReviewOpen}
			<div id={recoveryPanelId} class="sync-review sync-recovery-review">
				<p>
					Unsynced changes from a previous household are saved on this device. Back them up before
					discarding, or discard them if you no longer need them.
				</p>
				{#if detachedSummary.itemSummary}
					<p class="sync-recovery-summary">
						{detachedSummary.householdCount} previous household{detachedSummary.householdCount === 1
							? ''
							: 's'} saved on this device: {detachedSummary.itemSummary}.
					</p>
				{/if}
				<div class="sync-actions">
					<button class="secondary" type="button" onclick={exportPending}>
						<Download size={16} /> Back up my changes
					</button>
					{#if hasDiscardRecovery}
						<button
							class="primary danger-button"
							type="button"
							onclick={() => {
								recoveryReview = false;
								discardRecovery?.();
							}}
						>
							Discard recovery data
						</button>
					{/if}
				</div>
			</div>
		{/if}
		{#if reviewOpen}
			<div id={reviewPanelId} class="sync-review">
				<p>
					Your edits are kept on this device until you choose. Independent changes will be kept
					either way.
				</p>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable conflict list needs keyboard focus.) -->
				<div
					class="sync-review-list"
					tabindex="0"
					role="region"
					aria-label="Conflicting kitchen changes"
				>
					<ul>
						{#each conflicts as conflict, i}{const label = $derived(
								conflictLabels[i] ?? describe(conflict.path)
							)}
							<li>
								<strong>{describe(conflict.path)}</strong>
								<div>Your value: {valueText(conflict.local)?.slice(0, 180)}</div>
								<div>
									Household value: {valueText(conflict.remote)?.slice(0, 180)}
								</div>
								{#if (valueText(conflict.local)?.length || 0) > 180 || (valueText(conflict.remote)?.length || 0) > 180}<details>
										<summary>Show complete values</summary>
										<p>Your value</p>
										<!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable conflict value needs keyboard focus.) -->
										<pre tabindex="0" role="region" aria-label={`${label}: your value`}>{valueText(
												conflict.local
											)}</pre>
										<p>Household value</p>
										<!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable conflict value needs keyboard focus.) -->
										<pre
											tabindex="0"
											role="region"
											aria-label={`${label}: household value`}>{valueText(conflict.remote)}</pre>
									</details>{/if}
							</li>{/each}
					</ul>
				</div>
				<div class="sync-actions">
					<button class="secondary" type="button" onclick={exportPending}>
						<Download size={16} /> Back up my changes
					</button>
					<button
						class="secondary"
						type="button"
						disabled={!online}
						{@attach fromAction(busyAction, () => busySyncing)}
						{@attach fromAction(focusHandoff, () => ({ fallback: '#kitchen-content' }))}
						onclick={() => {
							if (!busySyncing && online) resolve('remote');
						}}
					>
						Use household values
					</button>
					<button
						class="primary"
						type="button"
						disabled={!online}
						{@attach fromAction(busyAction, () => busySyncing)}
						{@attach fromAction(focusHandoff, () => ({ fallback: '#kitchen-content' }))}
						onclick={() => {
							if (!busySyncing && online) resolve('local');
						}}
					>
						Use my values
					</button>
				</div>
			</div>
		{/if}
	{/if}
</section>

<style>
	.sync-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 0.5rem 0.75rem;
		margin-block-end: 0.5rem;
	}
	.sync-notice {
		padding: 1rem;
		border-block: 1px solid var(--line);
		background: var(--wash);
		margin-block-end: 1rem;
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.75rem;
	}
	.sync-status-group {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.35rem;
	}
	.sync-notice > .sync-status-group {
		flex: 1;
		min-width: 12rem;
	}
	.sync-status-line {
		display: inline-flex;
		gap: 0.5rem;
		align-items: center;
	}
	.sync-status-line.muted,
	.sync-last-checked {
		line-height: 1.7;
		font-size: 0.9375rem;
	}
	.sync-now-button {
		padding: 0.35rem 0.75rem;
		font-size: 0.875rem;
		min-height: 2.25rem;
	}
	.sync-review {
		flex-basis: 100%;
		font-size: 1rem;
	}
	.sync-review-list {
		max-height: 20rem;
		overflow: auto;
		margin-block: 0.75rem;
	}
	.sync-review ul {
		margin: 0;
		padding-inline-start: 1.25rem;
	}
	.sync-review li {
		padding-block: 0.5rem;
		overflow-wrap: anywhere;
	}
	.sync-review summary {
		display: inline-flex;
		align-items: center;
		min-height: 24px;
		min-width: 24px;
		cursor: pointer;
	}
	pre {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		max-height: 24rem;
		overflow: auto;
	}
	.sync-actions {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	@media (max-width: 600px) {
		.sync-actions button {
			width: 100%;
		}
	}
</style>

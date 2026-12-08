<script lang="ts">
	import { CloudOff, RefreshCw, Download } from '@lucide/svelte';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import { revealMotion } from '#lib/motion.ts';
	import DisclosureButton from '#lib/components/DisclosureButton.svelte';
	import type { CoverSyncIssue } from '#lib/cover-sync.ts';
	import type { AppState } from '#lib/types.ts';
	import type { SyncConflict } from '#lib/offline-sync.ts';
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
		quarantined = false,
		error = '',
		coverSyncActive = false,
		coverSyncUploaded = 0,
		coverSyncTotal = 0,
		coverIssues = [],
		retryCovers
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
		quarantined?: boolean;
		error?: string;
		coverSyncActive?: boolean;
		coverSyncUploaded?: number;
		coverSyncTotal?: number;
		coverIssues?: CoverSyncIssue[];
		retryCovers?: () => void;
	} = $props();
	const uid = $props.id();
	const reviewPanelId = `${uid}-review`;
	const coverReviewPanelId = `${uid}-cover-review`;
	let review = $state(false);
	let coverReview = $state(false);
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
			!coverSyncActive &&
			coverIssues.length === 0
	);
	let busySyncing = $derived(syncing || revalidating);
	let showSyncNow = $derived(
		ready && !sessionExpired && !detachedRecovery && !conflicts.length && !error
	);
	let hasRetryableCoverIssues = $derived(coverIssues.some((issue) => issue.retryable));
	let coverReviewOpen = $derived(!sessionExpired && coverReview && coverIssues.length > 0);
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
		const match = /^kitchen\.(recipes|pantry|shopping|meals)(?:\[([^\]]+)\])?(?:\.(.*))?$/.exec(
			path
		);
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
			restockQuantity: 'Restock amount',
			recipeId: 'Recipe',
			note: 'Note',
			completedAt: 'Cooking status',
			leftoverServings: 'Leftovers',
			title: 'Title',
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
			const group = match[1] as 'recipes' | 'pantry' | 'shopping' | 'meals';
			if (!match[2])
				return {
					recipes: 'Recipes',
					pantry: 'Pantry',
					shopping: 'Shopping list',
					meals: 'Meal plan'
				}[group];
			const item = kitchen[group].find((entry) => entry.id === match[2]);
			const name =
				item && 'title' in item
					? item.title
					: item && 'name' in item
						? item.name
						: item && 'date' in item
							? `${item.date} ${item.slot}`
							: 'Removed item';
			return `${name} · ${
				match[3]
					?.split('.')
					.map((field) => names[field] || field)
					.join(' · ') || 'Item'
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
	class:sync-bar={saved}
	class:sync-notice={!saved}
	role={saved ? undefined : 'region'}
	aria-label={saved ? undefined : 'Kitchen synchronization'}
	in:revealMotion|global
>
	<div class="sync-status-group">
		<div
			class="sync-status-line"
			class:muted={saved}
			role="status"
			aria-live="polite"
			aria-atomic="true"
		>
			{#if saved}
				<span>Kitchen saved</span>
			{:else if !online}<CloudOff size={18} aria-hidden="true" /><span
					>Offline{pending
						? ' · Changes pending on this device'
						: detachedRecovery
							? ' · Previous household recovery data saved on this device'
							: ''}</span
				>
			{:else if sessionExpired}<span
					>{pending
						? 'Session expired · Changes saved on this device'
						: 'Session expired · Sign in again to sync'}</span
				>
			{:else if conflicts.length}<span>Some kitchen changes need your review.</span>
			{:else if busySyncing}<RefreshCw size={18} aria-hidden="true" /><span
					>Syncing your kitchen…</span
				>
			{:else if pending}<span
					>{error
						? 'Kitchen sync failed. Your changes are pending.'
						: 'Changes pending on this device. Waiting to sync.'}</span
				>
			{:else if error}<span
					>{error.includes('invalid')
						? 'That kitchen change was rejected. No pending changes are queued.'
						: !ready
							? 'Kitchen sync failed. No pending changes are queued.'
							: 'Kitchen storage or sync needs attention. No pending changes are queued.'}</span
				>
			{:else if !ready}<span>Kitchen sync has not finished. Retry sync to load your kitchen.</span>
			{:else if detachedRecovery}<span
					>Unsynced data from a previous household is saved on this device. Back it up or discard it
					when ready.</span
				>
			{:else if coverSyncActive && coverSyncTotal > 0}<RefreshCw
					size={18}
					aria-hidden="true"
				/><span>Syncing recipe cover photos ({coverSyncUploaded} of {coverSyncTotal})…</span>
			{:else if coverIssues.length > 0}<span
					>{coverIssues.length === 1
						? '1 recipe cover photo could not be synced.'
						: `${coverIssues.length} recipe cover photos could not be synced.`}</span
				>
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
			use:busyAction={busySyncing}
			onclick={() => {
				if (online && !busySyncing) (syncNow ?? retry)();
			}}>Sync now</button
		>
	{/if}
	{#if !saved}
		{#if sessionExpired && signIn}
			<button class="primary" type="button" onclick={signIn}>Sign in to unlock</button>
		{:else if conflicts.length}
			<DisclosureButton
				class="secondary"
				expanded={reviewOpen}
				controls={reviewOpen ? reviewPanelId : undefined}
				onclick={() => (review = !review)}>Review changes</DisclosureButton
			>
		{:else if !showSyncNow && online && !busySyncing && (!ready || pending || Boolean(error))}<button
				class="secondary"
				type="button"
				use:focusHandoff={{ fallback: '#kitchen-content' }}
				onclick={retry}>Retry sync</button
			>
		{/if}
		{#if !sessionExpired && coverIssues.length > 0}
			<DisclosureButton
				class="secondary"
				expanded={coverReviewOpen}
				controls={coverReviewOpen ? coverReviewPanelId : undefined}
				onclick={() => (coverReview = !coverReview)}>Review cover uploads</DisclosureButton
			>
		{/if}
		{#if error && (!sessionExpired || error !== 'Authentication required')}<p
				class="error"
				role="alert"
			>
				{error}
			</p>{/if}
		{#if !sessionExpired && (pending || quarantined || conflicts.length > 0 || detachedRecovery || (Boolean(error) && (ready || error !== 'Could not load your kitchen.')) || error.includes('quarantined')) && !reviewOpen && !coverReviewOpen}
			<button class="secondary" type="button" onclick={exportPending}
				><Download size={16} /> Back up my changes</button
			>
		{/if}
		{#if !sessionExpired && detachedRecovery && discardRecovery && !reviewOpen}
			<button class="secondary" type="button" onclick={discardRecovery}
				>Discard recovery data</button
			>
		{/if}
		{#if coverReviewOpen}
			<div id={coverReviewPanelId} class="sync-review">
				<p>
					Your recipes are saved, but these cover photos still need attention before they appear on
					other devices.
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
				<div class="sync-actions">
					<button class="secondary" type="button" onclick={exportPending}
						><Download size={16} /> Back up my changes</button
					>
					{#if retryCovers}
						<button
							class="primary"
							type="button"
							disabled={!online || coverSyncActive || !hasRetryableCoverIssues}
							use:busyAction={coverSyncActive}
							onclick={() => {
								if (online && !coverSyncActive && hasRetryableCoverIssues) retryCovers();
							}}>Retry missing covers</button
						>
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
						{#each conflicts as conflict, i}{@const label =
								conflictLabels[i] ?? describe(conflict.path)}
							<li>
								<strong>{describe(conflict.path)}</strong>
								<div>Your value: {valueText(conflict.local)?.slice(0, 180)}</div>
								<div>
									Household value: {valueText(conflict.remote)?.slice(0, 180)}
								</div>
								{#if (valueText(conflict.local)?.length || 0) > 180 || (valueText(conflict.remote)?.length || 0) > 180}<details
									>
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
					<button class="secondary" type="button" onclick={exportPending}
						><Download size={16} /> Back up my changes</button
					>
					<button
						class="secondary"
						type="button"
						disabled={!online}
						use:busyAction={busySyncing}
						use:focusHandoff={{ fallback: '#kitchen-content' }}
						onclick={() => {
							if (!busySyncing && online) resolve('remote');
						}}>Use household values</button
					>
					<button
						class="primary"
						type="button"
						disabled={!online}
						use:busyAction={busySyncing}
						use:focusHandoff={{ fallback: '#kitchen-content' }}
						onclick={() => {
							if (!busySyncing && online) resolve('local');
						}}>Use my values</button
					>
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

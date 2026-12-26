<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { ArrowRight, Copy, Download, Plus } from '@lucide/svelte';
	import {
		createLabelDisambiguator,
		normalizeLabelPart,
		prefixSafeLabel
	} from '#lib/aria-labels.ts';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import FormField from './FormField.svelte';
	import type { User } from '#lib/types.ts';

	const inviteExpiryFormatter = new Intl.DateTimeFormat('en', {
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	});

	export type HouseholdMemberItem = {
		id: string;
		name: string;
		email: string;
		role: string;
	};

	export type HouseholdInviteItem = {
		inviteId: string;
		expiresAt: number;
	};

	export type PendingUnsyncedHouseholdExit = {
		kind: 'logout' | 'join' | 'leave';
		confirmJoinReplace?: boolean;
	} | null;

	let {
		modal,
		user = null,
		householdName = '',
		members = [],
		householdInvites = [],
		canManageHousehold = false,
		householdBusy = false,
		busy = false,
		inviteCode = '',
		confirmingInviteId = $bindable(''),
		inviteCopied = false,
		confirmCloseUncopiedInvite = false,
		inviteGuardBannerEl = $bindable<HTMLDivElement | undefined>(undefined),
		memberToRemove = null,
		householdNameError = '',
		householdRenameError = '',
		joinCodeError = '',
		error = '',
		targetHouseholdName = '',
		targetOwnerName = '',
		pendingUnsyncedExit = null,
		householdNameDraft = $bindable(''),
		joinCode = $bindable(''),
		renameFormEl = $bindable<HTMLElement | undefined>(undefined),
		formEl = $bindable<HTMLFormElement | undefined>(undefined),
		onRenameHousehold = () => {},
		onClearRenameError = () => {},
		onAskRemoveMember,
		onRevokeInvite,
		onCreateInvite,
		onCopyInvite,
		onKeepInviteOpen = () => {},
		onCloseWithoutCopyingInvite = () => {},
		onJoin,
		onConfirmJoin,
		onDiscardAndJoin = () => {},
		onDiscardAndConfirmJoin = () => {},
		onDiscardAndLeave = () => {},
		onCancelUnsyncedExit = () => {},
		onOpenLeave,
		onCancelSubdialog,
		onCancelRemoveMember,
		onConfirmRemoveMember,
		onLeaveHousehold,
		onExportKitchen,
		onClearError = () => {}
	}: {
		modal: string;
		user?: User | null;
		householdName?: string;
		members?: HouseholdMemberItem[];
		householdInvites?: HouseholdInviteItem[];
		canManageHousehold?: boolean;
		householdBusy?: boolean;
		busy?: boolean;
		inviteCode?: string;
		confirmingInviteId?: string;
		inviteCopied?: boolean;
		confirmCloseUncopiedInvite?: boolean;
		inviteGuardBannerEl?: HTMLDivElement;
		memberToRemove?: HouseholdMemberItem | null;
		householdNameError?: string;
		householdRenameError?: string;
		joinCodeError?: string;
		error?: string;
		targetHouseholdName?: string;
		targetOwnerName?: string;
		pendingUnsyncedExit?: PendingUnsyncedHouseholdExit;
		householdNameDraft?: string;
		joinCode?: string;
		renameFormEl?: HTMLElement;
		formEl?: HTMLFormElement;
		onRenameHousehold?: (event?: Event) => void;
		onClearRenameError?: () => void;
		onAskRemoveMember: (member: HouseholdMemberItem) => void;
		onRevokeInvite: (inviteId: string) => void;
		onCreateInvite: () => void;
		onCopyInvite: () => void;
		onKeepInviteOpen?: () => void;
		onCloseWithoutCopyingInvite?: () => void;
		onJoin: (event: SubmitEvent) => void;
		onConfirmJoin: () => void;
		onDiscardAndJoin?: () => void;
		onDiscardAndConfirmJoin?: () => void;
		onDiscardAndLeave?: () => void;
		onCancelUnsyncedExit?: () => void;
		onOpenLeave: () => void;
		onCancelSubdialog: () => void;
		onCancelRemoveMember: () => void;
		onConfirmRemoveMember: () => void;
		onLeaveHousehold: () => void;
		onExportKitchen: () => void;
		onClearError?: () => void;
	} = $props();

	let resolvedHouseholdName = $derived(householdName.trim() || user?.householdName?.trim() || '');

	let householdMemberLabels = $derived.by(() => {
		const disambiguateRemove = createLabelDisambiguator();
		const map = new Map<string, string>();
		if (!canManageHousehold) return map;
		for (const member of members) {
			if (member.role === 'owner' || member.id === user?.id) continue;
			const name = normalizeLabelPart(member.name);
			const email = normalizeLabelPart(member.email);
			const qualifier =
				name && email && name.toLowerCase() !== email.toLowerCase() ? email : undefined;
			map.set(
				member.id,
				disambiguateRemove(prefixSafeLabel('Remove', name || email || 'member', qualifier))
			);
		}
		return map;
	});

	let householdInviteLabels = $derived.by(() => {
		const disambiguateRevoke = createLabelDisambiguator();
		const map = new Map<string, { expiryText: string; revoke: string }>();
		for (const invite of householdInvites) {
			const expiryText = Number.isFinite(invite.expiresAt)
				? inviteExpiryFormatter.format(invite.expiresAt)
				: 'Unknown date';
			map.set(invite.inviteId, {
				expiryText,
				revoke: disambiguateRevoke(prefixSafeLabel('Revoke', 'invitation', `expires ${expiryText}`))
			});
		}
		return map;
	});

	$effect(() => {
		if (
			confirmingInviteId &&
			(!canManageHousehold ||
				!householdInvites.some((invite) => invite.inviteId === confirmingInviteId))
		) {
			confirmingInviteId = '';
		}
	});
</script>

{#if modal === 'household'}
	{const showSoloHouseholdHelp = $derived(
		members.length <= 1 && (members.length === 1 || !householdBusy)
	)}
	<span class="dialog-spark">✳</span>
	<h2>Your household</h2>
	<p class="muted">
		{#if resolvedHouseholdName}
			<b>{resolvedHouseholdName}</b> · Shared pantry, recipes, meals, and shopping.
		{:else}
			Shared pantry, recipes, meals, and shopping.
		{/if}
	</p>
	{#if householdBusy}<p class="muted" role="status">Updating household…</p>{/if}
	{#if canManageHousehold}
		<div class="household-rename-form" bind:this={renameFormEl}>
			<FormField
				id="household-name"
				label="Household name"
				help="Use 2 to 80 characters."
				error={householdNameError}
				errorId={householdRenameError ? 'household-rename-error' : undefined}
				invalid={Boolean(householdNameError || householdRenameError)}
				alert={!householdRenameError}
			>
				{#snippet children(field)}
					<input
						maxlength="80"
						autocomplete="off"
						bind:value={householdNameDraft}
						oninput={onClearRenameError}
						onkeydown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault();
								onRenameHousehold(e);
							}
						}}
						{...field}
					/>
				{/snippet}
			</FormField>
			{#if householdRenameError}<p class="error" id="household-rename-error" role="alert">
					{householdRenameError}
				</p>{/if}
			<button
				type="button"
				class="secondary full"
				disabled={Boolean(resolvedHouseholdName) &&
					householdNameDraft.trim() === resolvedHouseholdName}
				{@attach fromAction(busyAction, () => householdBusy)}
				onclick={(e) => onRenameHousehold(e)}
			>
				Save household name
			</button>
		</div>
	{/if}
	<div class="household-members">
		{#each members as member (member.id)}
			<div class="member-row">
				<span class="profile-avatar">{member.name.trim().charAt(0).toUpperCase() || '•'}</span>
				<div class="member-copy">
					<b>{member.name}{member.id === user?.id ? ' · You' : ''}</b><span>{member.email}</span>
				</div>
				<span class={['member-role', { 'owner-role': member.role === 'owner' }]}>
					{member.role === 'owner' ? 'Owner' : 'Member'}
				</span>
				{#if canManageHousehold && member.role !== 'owner' && member.id !== user?.id}
					<button
						class="text-button danger member-remove"
						aria-label={householdMemberLabels.get(member.id)}
						{@attach fromAction(busyAction, () => householdBusy)}
						onclick={() => {
							if (!householdBusy) onAskRemoveMember(member);
						}}
					>
						Remove
					</button>
				{/if}
			</div>
		{/each}
	</div>
	{#if canManageHousehold}
		<section class="household-invites">
			<h3>Invitations</h3>
			{#if householdInvites.length}
				<div class="invite-list">
					{#each householdInvites as invite (invite.inviteId)}
						{const inviteLabel = $derived(householdInviteLabels.get(invite.inviteId))}
						{const confirmingRevoke = $derived(confirmingInviteId === invite.inviteId)}
						<div class={['invite-row', { confirming: confirmingRevoke }]}>
							<span>
								Expires {inviteLabel?.expiryText ?? inviteExpiryFormatter.format(invite.expiresAt)}
							</span>{#if confirmingRevoke}
								<div class="unsynced-exit-confirm" role="status">
									<p>
										Revoke this invitation? Anyone with this one-time code will no longer be able to
										join your household.
									</p>
									<div class="unsynced-exit-actions">
										<button
											type="button"
											class="secondary"
											{@attach fromAction(busyAction, () => householdBusy)}
											{@attach fromAction(focusHandoff, () => ({
												within: '.invite-row',
												target: 'button',
												fallback: 'button.primary'
											}))}
											onkeydown={(event) => {
												if (event.key === 'Escape' && !householdBusy) {
													event.preventDefault();
													event.stopPropagation();
													confirmingInviteId = '';
												}
											}}
											onclick={() => {
												if (!householdBusy) confirmingInviteId = '';
											}}
										>
											Keep invitation
										</button><button
											type="button"
											class="primary danger-action"
											aria-label={inviteLabel?.revoke}
											aria-busy={householdBusy}
											{@attach fromAction(busyAction, () => householdBusy)}
											{@attach fromAction(focusHandoff, () => ({
												row: '.invite-row',
												target: 'button',
												within: '.household-invites',
												fallback: 'button.primary'
											}))}
											onkeydown={(event) => {
												if (event.key === 'Escape' && !householdBusy) {
													event.preventDefault();
													event.stopPropagation();
													confirmingInviteId = '';
												}
											}}
											onclick={() => {
												if (!householdBusy) onRevokeInvite(invite.inviteId);
											}}
										>
											Revoke invitation
										</button>
									</div>
								</div>
							{:else}<button
									type="button"
									class="text-button danger"
									aria-label={inviteLabel?.revoke}
									{@attach fromAction(busyAction, () => householdBusy)}
									{@attach fromAction(focusHandoff, () => ({
										within: '.invite-row',
										target: '.unsynced-exit-actions .secondary',
										fallback: 'button.primary'
									}))}
									onclick={() => {
										if (!householdBusy) {
											onClearError();
											confirmingInviteId = invite.inviteId;
										}
									}}
								>
									Revoke
								</button>{/if}
						</div>
					{/each}
				</div>
			{:else}
				<p class="muted">No active invitations.</p>
			{/if}
			<button
				class="primary full"
				{@attach fromAction(busyAction, () => householdBusy)}
				onclick={onCreateInvite}
			>
				<Plus size={17} /> Create invitation
			</button>
			{#if inviteCode}
				<div class="invite-code">
					<code>{inviteCode}</code><button
						type="button"
						class="icon-button"
						aria-label={inviteCopied ? 'Invitation copied' : 'Copy invitation'}
						aria-describedby="household-invite-help"
						onclick={onCopyInvite}
					>
						<Copy size={17} />
					</button>
				</div>
				<p class="field-help" id="household-invite-help">
					{inviteCopied
						? 'Invite code copied. Share privately—this one-time code won’t be shown again after closing.'
						: 'Copy and share privately before closing. This one-time code works once and won’t be shown again.'}
				</p>
				{#if confirmCloseUncopiedInvite && !inviteCopied}
					<div
						class="unsynced-exit-confirm"
						role="alert"
						tabindex="-1"
						bind:this={inviteGuardBannerEl}
					>
						<p>
							You haven’t copied this one-time invitation code yet. Closing Your household hides it
							permanently.
						</p>
						<div class="unsynced-exit-actions">
							<button type="button" class="secondary" onclick={onCopyInvite}>
								<Copy size={16} aria-hidden="true" /> Copy invitation
							</button><button
								type="button"
								class="secondary"
								{@attach fromAction(focusHandoff, () => ({
									target: '.invite-code .icon-button',
									fallback: '.dialog-close'
								}))}
								onclick={onKeepInviteOpen}
							>
								Keep open
							</button><button
								type="button"
								class="primary danger-action"
								onclick={onCloseWithoutCopyingInvite}
							>
								Close without copying
							</button>
						</div>
					</div>
				{/if}
			{/if}
		</section>
	{:else}
		<p class="muted">Only the household owner can manage invitations or remove members.</p>
	{/if}
	<hr />
	<h3>Have an invitation?</h3>
	<form novalidate bind:this={formEl} onsubmit={onJoin} oninput={onClearError}>
		<FormField
			id="household-join-code"
			label="Invite code"
			help="Paste the one-time invitation code shared by your household owner."
			helpIds={showSoloHouseholdHelp ? ['household-solo-help'] : []}
			error={joinCodeError}
			errorId={error ? 'household-form-error' : undefined}
			invalid={Boolean(joinCodeError || error)}
			alert={!error}
		>
			{#snippet children(field)}
				<input
					bind:value={joinCode}
					placeholder="Paste invitation code"
					autocomplete="off"
					{...field}
				/>
			{/snippet}
		</FormField>
		<button
			type="submit"
			class="secondary full"
			{@attach fromAction(busyAction, () => householdBusy)}
		>
			Join household <ArrowRight size={17} />
		</button>
	</form>
	{#if error}<p class="error" id="household-form-error" role="alert">{error}</p>{/if}
	{#if pendingUnsyncedExit?.kind === 'join'}
		<div class="unsynced-exit-confirm" role="alert">
			<p>
				You have unsynced kitchen edits in your current household. Export a backup first, or discard
				those unsynced edits to join this household.
			</p>
			<div class="unsynced-exit-actions">
				<button
					type="button"
					class="secondary"
					{@attach fromAction(busyAction, () => householdBusy)}
					{@attach fromAction(focusHandoff, () => ({
						target: 'form button[type="submit"]',
						fallback: '#household-join-code, .dialog-close'
					}))}
					onclick={() => {
						if (!householdBusy) onExportKitchen();
					}}
				>
					<Download size={16} /> Export backup
				</button><button
					type="button"
					class="primary danger-action"
					{@attach fromAction(busyAction, () => householdBusy)}
					{@attach fromAction(focusHandoff, () => ({
						target: 'form button[type="submit"]',
						fallback: '#household-join-code, .dialog-close'
					}))}
					onclick={() => {
						if (!householdBusy) onDiscardAndJoin();
					}}
				>
					Discard changes and join
				</button><button
					type="button"
					class="text-button"
					{@attach fromAction(busyAction, () => householdBusy)}
					{@attach fromAction(focusHandoff, () => ({
						target: '#household-join-code',
						fallback: '.dialog-close'
					}))}
					onclick={() => {
						if (!householdBusy) onCancelUnsyncedExit();
					}}
				>
					Cancel
				</button>
			</div>
		</div>
	{/if}
	{#if members.length > 1}
		<button
			class="text-button danger full"
			{@attach fromAction(busyAction, () => householdBusy)}
			onclick={() => {
				if (!householdBusy) onOpenLeave();
			}}
		>
			Leave this household
		</button>
	{:else if showSoloHouseholdHelp}
		<p class="field-help" id="household-solo-help">
			You already have your own personal kitchen. Invite someone above to share it, or enter an
			invite code to join another household.
		</p>
	{/if}
{:else if modal === 'confirmJoin'}
	<h2>Replace your personal kitchen?</h2>
	<p class="muted">
		{#if targetHouseholdName && targetOwnerName}
			Joining <b>{targetHouseholdName}</b> (owned by <b>{targetOwnerName}</b>) will replace your
			current personal kitchen, including any saved recipes, cover photos, pantry items, planned
			meals, saved menus, and shopping list. Download a backup first if you want to keep a copy.
		{:else if targetHouseholdName}
			Joining <b>{targetHouseholdName}</b> will replace your current personal kitchen, including any saved
			recipes, cover photos, pantry items, planned meals, saved menus, and shopping list. Download a backup
			first if you want to keep a copy.
		{:else}
			Joining this household will replace your current personal kitchen, including any saved
			recipes, cover photos, pantry items, planned meals, saved menus, and shopping list. Download a
			backup first if you want to keep a copy.
		{/if}
	</p>
	<button
		class="secondary full"
		{@attach fromAction(busyAction, () => householdBusy)}
		onclick={() => {
			if (!householdBusy) onExportKitchen();
		}}
	>
		<Download size={17} /> Export backup
	</button>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	{#if pendingUnsyncedExit?.kind === 'join'}
		<div class="unsynced-exit-confirm" role="alert">
			<p>
				You have unsynced kitchen edits in your current household. Export a backup above, or discard
				those unsynced edits to replace your kitchen.
			</p>
			<div class="unsynced-exit-actions">
				<button
					type="button"
					class="primary danger-action"
					{@attach fromAction(busyAction, () => householdBusy)}
					{@attach fromAction(focusHandoff, () => ({
						target: '.dialog-actions .danger-action',
						fallback: '.dialog-close'
					}))}
					onclick={() => {
						if (!householdBusy) onDiscardAndConfirmJoin();
					}}
				>
					Discard changes and replace
				</button><button
					type="button"
					class="text-button"
					{@attach fromAction(busyAction, () => householdBusy)}
					{@attach fromAction(focusHandoff, () => ({
						target: '.dialog-actions .secondary',
						fallback: '.dialog-close'
					}))}
					onclick={() => {
						if (!householdBusy) onCancelUnsyncedExit();
					}}
				>
					Cancel
				</button>
			</div>
		</div>
	{/if}
	<div class="dialog-actions">
		<button
			class="secondary"
			{@attach fromAction(busyAction, () => householdBusy)}
			onclick={() => {
				if (!householdBusy) onCancelSubdialog();
			}}
		>
			Cancel
		</button><button
			class="primary danger-action"
			{@attach fromAction(busyAction, () => householdBusy)}
			onclick={onConfirmJoin}
		>
			{householdBusy ? 'Joining…' : 'Replace kitchen'}
		</button>
	</div>
{:else if modal === 'removeMember'}
	<h2>Remove household member?</h2>
	<p class="muted">
		{memberToRemove?.name} will lose access to this shared kitchen. Their account will remain active.
	</p>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	<div class="dialog-actions">
		<button
			class="secondary"
			{@attach fromAction(busyAction, () => householdBusy)}
			onclick={() => {
				if (!householdBusy) onCancelRemoveMember();
			}}
		>
			Keep member
		</button><button
			class="primary danger-action"
			{@attach fromAction(busyAction, () => householdBusy)}
			onclick={onConfirmRemoveMember}
		>
			{householdBusy ? 'Removing…' : 'Remove member'}
		</button>
	</div>
{:else if modal === 'leave'}
	{const nextHouseholdOwner = $derived(
		canManageHousehold ? members.find((member) => member.id !== user?.id) : undefined
	)}
	<h2>Leave this household?</h2>
	<p class="muted">
		Leaving gives you a new personal kitchen. The shared pantry and recipes stay with your
		household. You can rejoin with a new invitation.
	</p>
	{#if nextHouseholdOwner}
		<p class="field-help" id="leave-owner-help">
			Ownership of this household will transfer to <b>{nextHouseholdOwner.name}</b>.
		</p>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	{#if pendingUnsyncedExit?.kind === 'leave'}
		<div class="unsynced-exit-confirm" role="alert">
			<p>
				You have unsynced kitchen edits in this household. Export a backup first, or discard those
				unsynced edits to leave now.
			</p>
			<div class="unsynced-exit-actions">
				<button
					type="button"
					class="secondary"
					{@attach fromAction(busyAction, () => busy || householdBusy)}
					{@attach fromAction(focusHandoff, () => ({
						target: '.dialog-actions .danger-action',
						fallback: '.dialog-close'
					}))}
					onclick={() => {
						if (!busy && !householdBusy) onExportKitchen();
					}}
				>
					<Download size={16} /> Export backup
				</button><button
					type="button"
					class="primary danger-action"
					{@attach fromAction(busyAction, () => busy || householdBusy)}
					{@attach fromAction(focusHandoff, () => ({
						target: '.dialog-actions .danger-action',
						fallback: '.dialog-close'
					}))}
					onclick={() => {
						if (!busy && !householdBusy) onDiscardAndLeave();
					}}
				>
					Discard changes and leave
				</button><button
					type="button"
					class="text-button"
					{@attach fromAction(busyAction, () => busy || householdBusy)}
					{@attach fromAction(focusHandoff, () => ({
						target: '.dialog-actions .secondary',
						fallback: '.dialog-close'
					}))}
					onclick={() => {
						if (!busy && !householdBusy) onCancelUnsyncedExit();
					}}
				>
					Cancel
				</button>
			</div>
		</div>
	{/if}
	<div class="dialog-actions">
		<button
			class="secondary"
			{@attach fromAction(busyAction, () => busy || householdBusy)}
			onclick={() => {
				if (!busy && !householdBusy) onCancelSubdialog();
			}}
		>
			Stay in household
		</button><button
			class="primary danger-action"
			aria-describedby={nextHouseholdOwner ? 'leave-owner-help' : undefined}
			{@attach fromAction(busyAction, () => busy || householdBusy)}
			onclick={onLeaveHousehold}
		>
			{busy || householdBusy ? 'Leaving…' : 'Leave household'}
		</button>
	</div>
{/if}

<style>
	.household-rename-form {
		margin: 12px 0 6px;
	}
	.household-members {
		margin-top: 10px;
	}
	.household-members .member-row {
		gap: 9px;
		flex-wrap: wrap;
		padding: 12px 0;
	}
	.member-copy {
		min-width: 0;
		flex: 1 1 125px;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.member-copy span {
		font-size: 13px;
		color: var(--muted);
		overflow-wrap: anywhere;
	}
	.member-remove {
		min-width: 44px;
		min-height: 44px;
		padding-inline: 6px;
		font-size: 13px;
	}
	.household-invites {
		margin-top: 22px;
		padding: 18px 0 4px;
		border-top: 1px solid var(--line);
	}
	.household-invites h3 {
		margin-bottom: 6px;
	}
	.invite-list {
		margin: 8px 0 14px;
	}
	.invite-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 44px;
		border-bottom: 1px solid var(--line);
		font-size: 14px;
	}
	.invite-row.confirming {
		padding-block: 10px 2px;
	}
	.invite-row :global(.unsynced-exit-confirm) {
		flex: 1 1 100%;
		margin: 2px 0 10px;
	}
	.invite-row button {
		min-width: 44px;
		min-height: 44px;
	}
	.invite-row .text-button {
		padding-inline: 6px;
	}
</style>

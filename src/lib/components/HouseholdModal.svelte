<script lang="ts">
	import { ArrowRight, Copy, Plus } from '@lucide/svelte';
	import {
		createLabelDisambiguator,
		normalizeLabelPart,
		prefixSafeLabel
	} from '#lib/aria-labels.ts';
	import FormField from '#lib/components/FormField.svelte';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import { validateInviteCode } from '#lib/form-validation.ts';
	import { cookedBadgeFormatter } from '#lib/planner.ts';
	import type { User } from '#lib/types.ts';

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

	interface Props {
		user?: User | null;
		members?: readonly HouseholdMemberItem[];
		householdInvites?: readonly HouseholdInviteItem[];
		canManageHousehold?: boolean;
		householdBusy?: boolean;
		inviteCode?: string;
		joinCode?: string;
		error?: string;
		formSubmitted?: boolean;
		formEl?: HTMLFormElement | undefined;
		onAskRemoveMember?: (member: HouseholdMemberItem) => void;
		onCreateInvite?: () => void;
		onRevokeInvite?: (inviteId: string) => void;
		onCopyInviteCode?: () => void;
		onJoin?: (event: SubmitEvent) => void;
		onOpenLeave?: () => void;
	}

	let {
		user = null,
		members = [],
		householdInvites = [],
		canManageHousehold = false,
		householdBusy = false,
		inviteCode = '',
		joinCode = $bindable(''),
		error = '',
		formSubmitted = false,
		formEl = $bindable<HTMLFormElement | undefined>(undefined),
		onAskRemoveMember = () => {},
		onCreateInvite = () => {},
		onRevokeInvite = () => {},
		onCopyInviteCode = () => {},
		onJoin = (event: SubmitEvent) => event.preventDefault(),
		onOpenLeave = () => {}
	}: Props = $props();

	let joinCodeError = $derived(formSubmitted ? validateInviteCode(joinCode) : '');
	let showSoloHouseholdHelp = $derived(
		members.length <= 1 && (members.length === 1 || !householdBusy)
	);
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
				? cookedBadgeFormatter.format(invite.expiresAt)
				: 'Unknown date';
			map.set(invite.inviteId, {
				expiryText,
				revoke: disambiguateRevoke(prefixSafeLabel('Revoke', 'invitation', `expires ${expiryText}`))
			});
		}
		return map;
	});
</script>

<span class="dialog-spark">✳</span>
<h2>Your household</h2>
<p class="muted">Shared pantry, recipes, meals, and shopping.</p>
{#if householdBusy}<p class="muted" role="status">Updating household…</p>{/if}
<div class="household-members">
	{#each members as member (member.id)}<div class="member-row">
			<span class="profile-avatar">{member.name.trim().charAt(0).toUpperCase() || '•'}</span>
			<div class="member-copy">
				<b>{member.name}{member.id === user?.id ? ' · You' : ''}</b><span>{member.email}</span>
			</div>
			<span class="member-role" class:owner-role={member.role === 'owner'}
				>{member.role === 'owner' ? 'Owner' : 'Member'}</span
			>
			{#if canManageHousehold && member.role !== 'owner' && member.id !== user?.id}<button
					class="text-button danger member-remove"
					aria-label={householdMemberLabels.get(member.id)}
					use:busyAction={householdBusy}
					onclick={() => {
						if (!householdBusy) onAskRemoveMember(member);
					}}>Remove</button
				>{/if}
		</div>{/each}
</div>
{#if canManageHousehold}<section class="household-invites">
		<h3>Invitations</h3>
		{#if householdInvites.length}<div class="invite-list">
				{#each householdInvites as invite (invite.inviteId)}{@const inviteLabel =
						householdInviteLabels.get(invite.inviteId)}
					<div class="invite-row">
						<span
							>Expires {inviteLabel?.expiryText ??
								cookedBadgeFormatter.format(invite.expiresAt)}</span
						><button
							class="text-button danger"
							aria-label={inviteLabel?.revoke}
							use:busyAction={householdBusy}
							use:focusHandoff={{
								row: '.invite-row',
								target: 'button',
								within: '.household-invites',
								fallback: 'button.primary'
							}}
							onclick={() => {
								if (!householdBusy) onRevokeInvite(invite.inviteId);
							}}>Revoke</button
						>
					</div>{/each}
			</div>{:else}<p class="muted">No active invitations.</p>{/if}
		<button
			class="primary full"
			use:busyAction={householdBusy}
			onclick={() => {
				if (!householdBusy) onCreateInvite();
			}}><Plus size={17} /> Create invitation</button
		>
		{#if inviteCode}<div class="invite-code">
				<code>{inviteCode}</code><button
					class="icon-button"
					aria-label="Copy invitation"
					aria-describedby="household-invite-help"
					onclick={onCopyInviteCode}><Copy size={17} /></button
				>
			</div>
			<p class="field-help" id="household-invite-help">
				Share privately. This code works once.
			</p>{/if}
	</section>{:else}<p class="muted">
		Only the household owner can manage invitations or remove members.
	</p>{/if}
<hr />
<h3>Have an invitation?</h3>
<form novalidate bind:this={formEl} onsubmit={onJoin}>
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
	<button type="submit" class="secondary full" use:busyAction={householdBusy}
		>Join household <ArrowRight size={17} /></button
	>
</form>
{#if error}<p class="error" id="household-form-error" role="alert">{error}</p>{/if}
{#if members.length > 1}
	<button
		class="text-button danger full"
		use:busyAction={householdBusy}
		onclick={() => {
			if (!householdBusy) onOpenLeave();
		}}>Leave this household</button
	>
{:else if showSoloHouseholdHelp}
	<p class="field-help" id="household-solo-help">
		You already have your own personal kitchen. Invite someone above to share it, or enter an invite
		code to join another household.
	</p>
{/if}

<style>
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
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 44px;
		border-bottom: 1px solid var(--line);
		font-size: 14px;
	}
	.invite-row button {
		min-width: 44px;
		min-height: 44px;
		padding-inline: 6px;
	}
</style>

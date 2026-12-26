<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { ArrowRight, Check, Copy, Download } from '@lucide/svelte';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import type { AuthServerErrorTargets } from '#lib/form-validation.ts';
	import FormField from './FormField.svelte';

	let {
		modal,
		managedAuth,
		providerLoginUrl = null,
		emailDelivery = false,
		busy = false,
		error = '',
		resetToken = '',
		authNameError = '',
		authEmailError = '',
		authPasswordError = '',
		authInviteCodeError = '',
		authServerTargets = { name: false, email: false, password: false },
		authValidationSummary = '',
		pendingInviteSignupConfirm = false,
		deletePasswordError = '',
		resetPasswordError = '',
		recoverEmailError = '',
		cliRecoverEmailError = '',
		cliRecoverCommand = "npm run auth:reset-password -- --email 'you@example.com' --password-stdin",
		cliRecoverCopied = false,
		authMode = $bindable('register'),
		name = $bindable(''),
		email = $bindable(''),
		password = $bindable(''),
		authInviteCode = $bindable(''),
		deletePassword = $bindable(''),
		formEl = $bindable<HTMLFormElement | undefined>(undefined),
		onAuthenticate,
		onConfirmInviteSignup = () => {},
		onCancelInviteSignup = () => {},
		onExportKitchen = () => {},
		onDeleteAccount,
		onCancelDelete = () => {},
		onRecover,
		onOpenRecover,
		onReopenReset = () => {},
		onDismissReset = () => {},
		onCliEmailInput = () => {},
		onCopyCliRecoverCommand = () => {},
		onBackToLogin = () => {},
		onToggleAuthMode,
		onClearError = () => {}
	}: {
		modal: string;
		managedAuth: boolean;
		providerLoginUrl?: string | null;
		emailDelivery?: boolean;
		busy?: boolean;
		error?: string;
		resetToken?: string;
		authNameError?: string;
		authEmailError?: string;
		authPasswordError?: string;
		authInviteCodeError?: string;
		authServerTargets?: AuthServerErrorTargets;
		authValidationSummary?: string;
		pendingInviteSignupConfirm?: boolean;
		deletePasswordError?: string;
		resetPasswordError?: string;
		recoverEmailError?: string;
		cliRecoverEmailError?: string;
		cliRecoverCommand?: string;
		cliRecoverCopied?: boolean;
		authMode?: string;
		name?: string;
		email?: string;
		password?: string;
		authInviteCode?: string;
		deletePassword?: string;
		formEl?: HTMLFormElement;
		onAuthenticate: (event: SubmitEvent) => void;
		onConfirmInviteSignup?: () => void;
		onCancelInviteSignup?: () => void;
		onExportKitchen?: () => void;
		onDeleteAccount: (event: SubmitEvent) => void;
		onCancelDelete?: () => void;
		onRecover: (event: SubmitEvent) => void;
		onOpenRecover: () => void;
		onReopenReset?: () => void;
		onDismissReset?: () => void;
		onCliEmailInput?: () => void;
		onCopyCliRecoverCommand?: () => void;
		onBackToLogin?: () => void;
		onToggleAuthMode: () => void;
		onClearError?: () => void;
	} = $props();
</script>

{#if modal === 'auth' && managedAuth}
	<span class="dialog-spark">✳</span>
	<h2>Managed by your organization</h2>
	<p class="muted">Your account and access are managed by your organization's identity provider.</p>
	{#if providerLoginUrl}
		<a class="primary full" href={providerLoginUrl}>
			Continue with organization sign-in <ArrowRight size={17} />
		</a>
	{:else}
		<p class="muted">Sign in through your organization's access proxy, then reload Flavorithm.</p>
	{/if}
{:else if modal === 'auth'}
	<span class="dialog-spark">✳</span>
	<h2>{authMode === 'register' ? 'Create an account' : 'Sign in'}</h2>
	<p class="muted">Sync your pantry, recipes, and household.</p>
	{#if resetToken}
		<div class="reset-reopen-banner" role="status">
			<p>You have an active password reset link in this tab.</p>
			<div class="reset-reopen-actions">
				<button
					type="button"
					class="secondary"
					{@attach fromAction(focusHandoff, () => ({
						target: '#reset-password',
						fallback: '.dialog-close'
					}))}
					onclick={onReopenReset}
				>
					Reopen password reset
				</button><button
					type="button"
					class="text-button"
					{@attach fromAction(focusHandoff, () => ({
						target: '#auth-email',
						fallback: '.dialog-close'
					}))}
					onclick={onDismissReset}
				>
					Dismiss
				</button>
			</div>
		</div>
	{/if}
	<form novalidate bind:this={formEl} onsubmit={onAuthenticate} oninput={onClearError}>
		{#if authMode === 'register'}
			<FormField
				id="auth-name"
				label="Your name"
				help="Use 2 to 80 characters."
				error={authNameError}
				errorId={error && authServerTargets.name ? 'auth-form-error' : undefined}
				invalid={Boolean(authNameError || authServerTargets.name)}
			>
				{#snippet children(field)}
					<input
						maxlength="80"
						autocomplete="name"
						data-dialog-initial-focus=""
						bind:value={name}
						{...field}
					/>
				{/snippet}
			</FormField>
		{/if}
		<FormField
			id="auth-email"
			label="Email address"
			error={authEmailError}
			errorId={error && authServerTargets.email ? 'auth-form-error' : undefined}
			invalid={Boolean(authEmailError || authServerTargets.email)}
		>
			{#snippet children(field)}
				<input
					type="email"
					autocomplete="email"
					data-dialog-initial-focus={authMode !== 'register' ? '' : undefined}
					bind:value={email}
					{...field}
				/>
			{/snippet}
		</FormField>
		<FormField
			id="auth-password"
			label="Password"
			help={authMode === 'register' ? 'Use 10 to 128 characters.' : 'Enter your account password.'}
			error={authPasswordError}
			errorId={error && authServerTargets.password ? 'auth-form-error' : undefined}
			invalid={Boolean(authPasswordError || authServerTargets.password)}
		>
			{#snippet children(field)}
				<input
					type="password"
					maxlength="128"
					autocomplete={authMode === 'register' ? 'new-password' : 'current-password'}
					bind:value={password}
					{...field}
				/>
			{/snippet}
		</FormField>
		{#if authMode === 'register'}
			<FormField
				id="auth-invite-code"
				label="Invite code (optional)"
				help="Have a household invitation? Paste the one-time code to join right away."
				error={authInviteCodeError}
				errorId={error && authServerTargets.inviteCode ? 'auth-form-error' : undefined}
				invalid={Boolean(authInviteCodeError || authServerTargets.inviteCode)}
			>
				{#snippet children(field)}
					<input
						maxlength="100"
						autocomplete="off"
						placeholder="Paste invitation code"
						bind:value={authInviteCode}
						{...field}
					/>
				{/snippet}
			</FormField>
		{/if}
		{#if authMode === 'login'}
			<button
				type="button"
				class="text-button"
				{@attach fromAction(focusHandoff, () => ({
					target: '#recover-email, #cli-recover-email',
					fallback: '.dialog-close'
				}))}
				onclick={onOpenRecover}
			>
				{emailDelivery ? 'Forgot your password?' : 'Forgot your password? CLI recovery'}
			</button>
		{/if}
		{#if error || authValidationSummary}
			<p class="error" id="auth-form-error" role="alert" tabindex="-1">
				{error || authValidationSummary}
			</p>
		{/if}
		{#if authMode === 'register' && pendingInviteSignupConfirm}
			<div class="unsynced-exit-confirm" role="alert">
				<p>
					Joining an invited household opens its shared kitchen instead of migrating the items you
					edited on this device. Export a backup first, or continue to join the household.
				</p>
				<div class="unsynced-exit-actions">
					<button
						type="button"
						class="secondary"
						{@attach fromAction(busyAction, () => busy)}
						onclick={() => {
							if (!busy) onExportKitchen();
						}}
					>
						<Download size={16} /> Export backup
					</button><button
						type="button"
						class="primary"
						{@attach fromAction(busyAction, () => busy)}
						onclick={() => {
							if (!busy) onConfirmInviteSignup();
						}}
					>
						Continue and join household
					</button><button
						type="button"
						class="text-button"
						{@attach fromAction(busyAction, () => busy)}
						{@attach fromAction(focusHandoff, () => ({
							target: '#auth-invite-code',
							fallback: '.dialog-close'
						}))}
						onclick={() => {
							if (!busy) onCancelInviteSignup();
						}}
					>
						Cancel
					</button>
				</div>
			</div>
		{/if}
		<button type="submit" class="primary full" {@attach fromAction(busyAction, () => busy)}>
			{busy
				? 'Opening your kitchen…'
				: authMode === 'register'
					? 'Create account'
					: 'Sign in'}<ArrowRight size={17} />
		</button>
	</form>
	<button type="button" class="text-button full" onclick={onToggleAuthMode}>
		{authMode === 'register'
			? 'Already have a kitchen? Sign in'
			: 'New around here? Create an account'}
	</button>
{:else if modal === 'delete' && !managedAuth}
	<h2>Delete your account?</h2>
	<p class="muted">
		This permanently deletes your account, preferences, and sessions. Your shared kitchen remains
		for other members; a household with no members is deleted. This cannot be undone.
	</p>
	<form novalidate bind:this={formEl} onsubmit={onDeleteAccount} oninput={onClearError}>
		<FormField
			id="delete-password"
			label="Confirm with your password"
			help="Enter your current password to confirm permanent deletion."
			error={deletePasswordError}
			errorId={error ? 'delete-form-error' : undefined}
			invalid={Boolean(deletePasswordError || error)}
			alert={!error}
		>
			{#snippet children(field)}
				<input
					type="password"
					maxlength="128"
					autocomplete="current-password"
					data-dialog-initial-focus=""
					bind:value={deletePassword}
					{...field}
				/>
			{/snippet}
		</FormField>
		{#if error}
			<p class="error" id="delete-form-error" role="alert">{error}</p>
		{/if}
		<div class="dialog-actions">
			<button
				type="button"
				class="secondary"
				{@attach fromAction(busyAction, () => busy)}
				onclick={() => {
					if (!busy) onCancelDelete();
				}}
			>
				Cancel
			</button><button
				type="submit"
				class="primary danger-button"
				{@attach fromAction(busyAction, () => busy)}
			>
				Permanently delete my account
			</button>
		</div>
	</form>
{:else if (modal === 'recover' || modal === 'reset') && !managedAuth}
	<span class="dialog-spark">✳</span>
	<h2>{modal === 'reset' ? 'Reset password' : 'Forgot your password?'}</h2>
	{#if modal === 'reset' || emailDelivery}
		<p class="muted">
			{modal === 'reset'
				? 'Choose a new password to open your kitchen again.'
				: 'We’ll email a link to reset your password.'}
		</p>
		<form novalidate bind:this={formEl} onsubmit={onRecover} oninput={onClearError}>
			{#if modal === 'reset'}
				<FormField
					id="reset-password"
					label="New password"
					help="Use 10 to 128 characters."
					error={resetPasswordError}
					errorId={error ? 'recover-form-error' : undefined}
					invalid={Boolean(resetPasswordError || error)}
					alert={!error}
				>
					{#snippet children(field)}
						<input
							type="password"
							maxlength="128"
							autocomplete="new-password"
							data-dialog-initial-focus=""
							bind:value={password}
							{...field}
						/>
					{/snippet}
				</FormField>
			{:else}
				<FormField
					id="recover-email"
					label="Email address"
					help="We’ll send a reset link if an account matches this email."
					error={recoverEmailError}
					errorId={error ? 'recover-form-error' : undefined}
					invalid={Boolean(recoverEmailError || error)}
					alert={!error}
				>
					{#snippet children(field)}
						<input
							type="email"
							autocomplete="email"
							data-dialog-initial-focus=""
							bind:value={email}
							{...field}
						/>
					{/snippet}
				</FormField>
			{/if}
			{#if error}
				<p class="error" id="recover-form-error" role="alert">{error}</p>
			{/if}
			<button type="submit" class="primary full" {@attach fromAction(busyAction, () => busy)}>
				{busy ? 'One moment…' : modal === 'reset' ? 'Reset password' : 'Send reset link'}<ArrowRight
					size={17}
				/>
			</button>
		</form>
		<button
			type="button"
			class="text-button full"
			{@attach fromAction(focusHandoff, () => ({
				target: '#auth-email',
				fallback: '.dialog-close'
			}))}
			onclick={onBackToLogin}
		>
			Back to sign in
		</button>
	{:else}
		<p class="muted">
			Email delivery is not configured on this server, so reset links cannot be sent by email.
		</p>
		<FormField
			id="cli-recover-email"
			label="Email address"
			help="Optional: enter your email to prefill the operator reset command."
			error={cliRecoverEmailError}
			errorId={error ? 'recover-form-error' : undefined}
			invalid={Boolean(cliRecoverEmailError || error)}
			alert={!error}
		>
			{#snippet children(field)}
				<input
					type="email"
					maxlength="254"
					autocomplete="email"
					data-dialog-initial-focus=""
					bind:value={email}
					oninput={onCliEmailInput}
					{...field}
				/>
			{/snippet}
		</FormField>
		<div class="cli-recovery-box">
			<p class="field-help" id="cli-recover-command-help">
				A server operator can reset a local account password and revoke active sessions from the
				host or container terminal:
			</p>
			<div class="invite-code">
				<code>{cliRecoverCommand}</code><button
					type="button"
					class="icon-button"
					aria-label={cliRecoverCopied ? 'Reset command copied' : 'Copy reset command'}
					aria-describedby="cli-recover-command-help"
					onclick={onCopyCliRecoverCommand}
				>
					{#if cliRecoverCopied}<Check size={17} />{:else}<Copy size={17} />{/if}
				</button>
			</div>
			{#if cliRecoverCopied}
				<p class="field-help" role="status">Reset command copied to clipboard.</p>
			{/if}
			<p class="field-help">
				Pipe a replacement password via standard input (10–128 characters) to keep it out of shell
				history and scrollback, or ask the server operator to configure email delivery.
			</p>
		</div>
		{#if error}<p class="error" id="recover-form-error" role="alert">{error}</p>{/if}
		<button
			type="button"
			class="secondary full"
			{@attach fromAction(focusHandoff, () => ({
				target: '#auth-email',
				fallback: '.dialog-close'
			}))}
			onclick={onBackToLogin}
		>
			Back to sign in
		</button>
	{/if}
{/if}

<script lang="ts">
	import { ArrowRight } from '@lucide/svelte';
	import FormField from '#lib/components/FormField.svelte';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import {
		validateEmail,
		validatePassword,
		validateRegistrationName
	} from '#lib/form-validation.ts';

	interface Props {
		modal: 'auth' | 'delete' | 'recover' | 'reset';
		authMode?: string;
		managedAuth?: boolean;
		providerLoginUrl?: string | null;
		emailDelivery?: boolean;
		name?: string;
		email?: string;
		password?: string;
		deletePassword?: string;
		error?: string;
		busy?: boolean;
		formSubmitted?: boolean;
		formEl?: HTMLFormElement | undefined;
		onAuthenticate?: (event: SubmitEvent) => void;
		onDeleteAccount?: (event: SubmitEvent) => void;
		onRecover?: (event: SubmitEvent) => void;
		onOpenRecover?: () => void;
		onBackToSignIn?: () => void;
		onToggleAuthMode?: () => void;
	}

	let {
		modal = $bindable(),
		authMode = $bindable('register'),
		managedAuth = false,
		providerLoginUrl = null,
		emailDelivery = false,
		name = $bindable(''),
		email = $bindable(''),
		password = $bindable(''),
		deletePassword = $bindable(''),
		error = $bindable(''),
		busy = false,
		formSubmitted = $bindable(false),
		formEl = $bindable<HTMLFormElement | undefined>(undefined),
		onAuthenticate = (event: SubmitEvent) => event.preventDefault(),
		onDeleteAccount = (event: SubmitEvent) => event.preventDefault(),
		onRecover = (event: SubmitEvent) => event.preventDefault(),
		onOpenRecover,
		onBackToSignIn,
		onToggleAuthMode
	}: Props = $props();

	function handleBackToSignIn() {
		if (onBackToSignIn) {
			onBackToSignIn();
			return;
		}
		modal = 'auth';
		authMode = 'login';
		formSubmitted = false;
		error = '';
	}

	let authNameError = $derived(
		formSubmitted && modal === 'auth' && authMode === 'register'
			? validateRegistrationName(name)
			: ''
	);
	let authEmailError = $derived(
		formSubmitted && modal === 'auth'
			? validateEmail(email, authMode === 'register' ? 'register' : 'login')
			: ''
	);
	let authPasswordError = $derived(
		formSubmitted && modal === 'auth'
			? validatePassword(password, authMode === 'register' ? 'register' : 'login')
			: ''
	);
	let authValidationSummary = $derived(
		authNameError || authEmailError || authPasswordError
			? 'Fix the highlighted account fields before continuing.'
			: ''
	);
	let deletePasswordError = $derived(
		formSubmitted && modal === 'delete' ? validatePassword(deletePassword, 'delete') : ''
	);
	let recoverEmailError = $derived(
		formSubmitted && modal === 'recover' ? validateEmail(email, 'recover') : ''
	);
	let cliRecoverEmailError = $derived(
		modal === 'recover' && !emailDelivery && email.trim() ? validateEmail(email, 'recover') : ''
	);
	let cliRecoverCommandEmail = $derived(
		email.trim() && !validateEmail(email, 'recover')
			? email.trim().toLowerCase()
			: 'you@example.com'
	);
	let resetPasswordError = $derived(
		formSubmitted && modal === 'reset' ? validatePassword(password, 'reset') : ''
	);
</script>

{#if modal === 'auth' && managedAuth}<span class="dialog-spark">✳</span>
	<h2>Managed by your organization</h2>
	<p class="muted">Your account and access are managed by your organization's identity provider.</p>
	{#if providerLoginUrl}<a class="primary full" href={providerLoginUrl}
			>Continue with organization sign-in <ArrowRight size={17} /></a
		>{:else}<p class="muted">
			Sign in through your organization's access proxy, then reload Flavorithm.
		</p>{/if}
{:else if modal === 'auth'}<span class="dialog-spark">✳</span>
	<h2>{authMode === 'register' ? 'Create an account' : 'Sign in'}</h2>
	<p class="muted">Sync your pantry, recipes, and household.</p>
	<form novalidate bind:this={formEl} onsubmit={onAuthenticate}>
		{#if authMode === 'register'}<FormField
				id="auth-name"
				label="Your name"
				help="Use 2 to 80 characters."
				error={authNameError}
			>
				{#snippet children(field)}
					<input maxlength="80" autocomplete="name" bind:value={name} {...field} />
				{/snippet}
			</FormField>{/if}
		<FormField
			id="auth-email"
			label="Email address"
			error={authEmailError}
			errorId={error ? 'auth-form-error' : undefined}
			invalid={Boolean(authEmailError || error)}
		>
			{#snippet children(field)}
				<input type="email" autocomplete="email" bind:value={email} {...field} />
			{/snippet}
		</FormField>
		<FormField
			id="auth-password"
			label="Password"
			help={authMode === 'register' ? 'Use 10 to 128 characters.' : 'Enter your account password.'}
			error={authPasswordError}
			errorId={error && authMode === 'login' ? 'auth-form-error' : undefined}
			invalid={Boolean(authPasswordError || (error && authMode === 'login'))}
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
		{#if authMode === 'login'}<button
				type="button"
				class="text-button"
				use:focusHandoff={{
					target: '#recover-email, #cli-recover-email',
					fallback: '.dialog-close'
				}}
				onclick={() => {
					if (onOpenRecover) onOpenRecover();
					else {
						modal = 'recover';
						formSubmitted = false;
						error = '';
					}
				}}>{emailDelivery ? 'Forgot your password?' : 'Forgot your password? CLI recovery'}</button
			>{/if}{#if error || authValidationSummary}<p class="error" id="auth-form-error" role="alert">
				{error || authValidationSummary}
			</p>{/if}<button type="submit" class="primary full" use:busyAction={busy}
			>{busy
				? 'Opening your kitchen…'
				: authMode === 'register'
					? 'Create account'
					: 'Sign in'}<ArrowRight size={17} /></button
		>
	</form>
	<button
		class="text-button full"
		onclick={() => {
			if (onToggleAuthMode) onToggleAuthMode();
			else {
				authMode = authMode === 'register' ? 'login' : 'register';
				formSubmitted = false;
				error = '';
			}
		}}
		>{authMode === 'register'
			? 'Already have a kitchen? Sign in'
			: 'New around here? Create an account'}</button
	>
{:else if modal === 'delete' && !managedAuth}
	<h2>Delete your account?</h2>
	<p class="muted">
		This permanently deletes your account, preferences, and sessions. Your shared kitchen remains
		for other members; a household with no members is deleted. This cannot be undone.
	</p>
	<form novalidate bind:this={formEl} onsubmit={onDeleteAccount}>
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
					bind:value={deletePassword}
					{...field}
				/>
			{/snippet}
		</FormField>{#if error}<p class="error" id="delete-form-error" role="alert">
				{error}
			</p>{/if}<button type="submit" class="primary danger-button full" use:busyAction={busy}
			>Permanently delete my account</button
		>
	</form>
{:else if (modal === 'recover' || modal === 'reset') && !managedAuth}<span class="dialog-spark"
		>✳</span
	>
	<h2>{modal === 'reset' ? 'Reset password' : 'Forgot your password?'}</h2>
	{#if modal === 'reset' || emailDelivery}
		<p class="muted">
			{modal === 'reset'
				? 'Choose a new password to open your kitchen again.'
				: 'We’ll email a link to reset your password.'}
		</p>
		<form novalidate bind:this={formEl} onsubmit={onRecover}>
			{#if modal === 'reset'}<FormField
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
							bind:value={password}
							{...field}
						/>
					{/snippet}
				</FormField>{:else}<FormField
					id="recover-email"
					label="Email address"
					help="We’ll send a reset link if an account matches this email."
					error={recoverEmailError}
					errorId={error ? 'recover-form-error' : undefined}
					invalid={Boolean(recoverEmailError || error)}
					alert={!error}
				>
					{#snippet children(field)}
						<input type="email" autocomplete="email" bind:value={email} {...field} />
					{/snippet}
				</FormField>{/if}{#if error}<p class="error" id="recover-form-error" role="alert">
					{error}
				</p>{/if}<button type="submit" class="primary full" use:busyAction={busy}
				>{busy
					? 'One moment…'
					: modal === 'reset'
						? 'Reset password'
						: 'Send reset link'}<ArrowRight size={17} /></button
			>
		</form>
		{#if modal === 'recover'}
			<button
				type="button"
				class="text-button full"
				use:focusHandoff={{ target: '#auth-email', fallback: '.dialog-close' }}
				onclick={handleBackToSignIn}>Back to sign in</button
			>
		{/if}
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
				<input type="email" maxlength="254" autocomplete="email" bind:value={email} {...field} />
			{/snippet}
		</FormField>
		<div class="cli-recovery-box">
			<p class="field-help">
				A server operator can reset a local account password and revoke active sessions from the
				host or container terminal:
			</p>
			<div class="invite-code">
				<code>npm run auth:reset-password -- --email {cliRecoverCommandEmail} --password-stdin</code
				>
			</div>
			<p class="field-help">
				Pipe a replacement password via standard input (10–128 characters) to keep it out of shell
				history and scrollback, or ask the server operator to configure email delivery.
			</p>
		</div>
		{#if error}<p class="error" id="recover-form-error" role="alert">{error}</p>{/if}
		<button
			type="button"
			class="secondary full"
			use:focusHandoff={{ target: '#auth-email', fallback: '.dialog-close' }}
			onclick={handleBackToSignIn}>Back to sign in</button
		>
	{/if}
{/if}

<script lang="ts">
	import { ArrowRight } from '@lucide/svelte';
	import FormField from './FormField.svelte';

	let {
		modal,
		managedAuth,
		providerLoginUrl = null,
		emailDelivery = false,
		busy = false,
		error = '',
		authNameError = '',
		authEmailError = '',
		authPasswordError = '',
		authValidationSummary = '',
		deletePasswordError = '',
		resetPasswordError = '',
		recoverEmailError = '',
		authMode = $bindable('register'),
		name = $bindable(''),
		email = $bindable(''),
		password = $bindable(''),
		deletePassword = $bindable(''),
		formEl = $bindable<HTMLFormElement | undefined>(undefined),
		onAuthenticate,
		onDeleteAccount,
		onRecover,
		onOpenRecover,
		onToggleAuthMode
	}: {
		modal: string;
		managedAuth: boolean;
		providerLoginUrl?: string | null;
		emailDelivery?: boolean;
		busy?: boolean;
		error?: string;
		authNameError?: string;
		authEmailError?: string;
		authPasswordError?: string;
		authValidationSummary?: string;
		deletePasswordError?: string;
		resetPasswordError?: string;
		recoverEmailError?: string;
		authMode?: string;
		name?: string;
		email?: string;
		password?: string;
		deletePassword?: string;
		formEl?: HTMLFormElement;
		onAuthenticate: (event: SubmitEvent) => void;
		onDeleteAccount: (event: SubmitEvent) => void;
		onRecover: (event: SubmitEvent) => void;
		onOpenRecover: () => void;
		onToggleAuthMode: () => void;
	} = $props();
</script>

{#if modal === 'auth' && managedAuth}
	<span class="dialog-spark">✳</span>
	<h2>Managed by your organization</h2>
	<p class="muted">Your account and access are managed by your organization's identity provider.</p>
	{#if providerLoginUrl}
		<a class="primary full" href={providerLoginUrl}
			>Continue with organization sign-in <ArrowRight size={17} /></a
		>
	{:else}
		<p class="muted">Sign in through your organization's access proxy, then reload Flavorithm.</p>
	{/if}
{:else if modal === 'auth'}
	<span class="dialog-spark">✳</span>
	<h2>{authMode === 'register' ? 'Create an account' : 'Sign in'}</h2>
	<p class="muted">Sync your pantry, recipes, and household.</p>
	<form novalidate bind:this={formEl} onsubmit={onAuthenticate}>
		{#if authMode === 'register'}
			<FormField
				id="auth-name"
				label="Your name"
				help="Use 2 to 80 characters."
				error={authNameError}
			>
				{#snippet children(field)}
					<input maxlength="80" autocomplete="name" bind:value={name} {...field} />
				{/snippet}
			</FormField>
		{/if}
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
		{#if authMode === 'login' && emailDelivery}
			<button type="button" class="text-button" onclick={onOpenRecover}
				>Forgot your password?</button
			>
		{/if}
		{#if error || authValidationSummary}
			<p class="error" id="auth-form-error" role="alert">
				{error || authValidationSummary}
			</p>
		{/if}
		<button type="submit" class="primary full" disabled={busy}
			>{busy
				? 'Opening your kitchen…'
				: authMode === 'register'
					? 'Create account'
					: 'Sign in'}<ArrowRight size={17} /></button
		>
	</form>
	<button class="text-button full" onclick={onToggleAuthMode}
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
		</FormField>
		{#if error}
			<p class="error" id="delete-form-error" role="alert">{error}</p>
		{/if}
		<button type="submit" class="primary danger-button full" disabled={busy}
			>Permanently delete my account</button
		>
	</form>
{:else if (modal === 'reset' || (modal === 'recover' && emailDelivery)) && !managedAuth}
	<span class="dialog-spark">✳</span>
	<h2>{modal === 'reset' ? 'Reset password' : 'Forgot your password?'}</h2>
	<p class="muted">
		{modal === 'reset'
			? 'Choose a new password to open your kitchen again.'
			: 'We’ll email a link to reset your password.'}
	</p>
	<form novalidate bind:this={formEl} onsubmit={onRecover}>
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
					<input type="email" autocomplete="email" bind:value={email} {...field} />
				{/snippet}
			</FormField>
		{/if}
		{#if error}
			<p class="error" id="recover-form-error" role="alert">{error}</p>
		{/if}
		<button type="submit" class="primary full" disabled={busy}
			>{busy ? 'One moment…' : modal === 'reset' ? 'Reset password' : 'Send reset link'}<ArrowRight
				size={17}
			/></button
		>
	</form>
{/if}

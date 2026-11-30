<script lang="ts">
	import { Check, Download, LogOut, Moon, SlidersHorizontal, Sun } from '@lucide/svelte';
	import { ACTION_LABELS } from '#lib/action-labels.ts';
	import type { ConnectionModel, ConnectionProvider } from '#lib/ai-connections.ts';
	import AIConnection from '#lib/components/AIConnection.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import VoiceSettings from '#lib/components/VoiceSettings.svelte';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import {
		validateEmail,
		validatePassword,
		validateRegistrationName
	} from '#lib/form-validation.ts';
	import type { Preferences, User } from '#lib/types.ts';
	import type { VoiceProvider } from '#lib/voice-config.ts';

	type ChatGPTAccount = {
		id: string;
		label: string;
		email?: string;
		subject?: string;
		planEnabled: boolean;
		connected: boolean;
		updatedAt?: number;
	};

	interface Props {
		themes: readonly string[];
		preferences: Preferences;
		user?: User | null;
		managedAuth?: boolean;
		providerLogoutUrl?: string | null;
		emailDelivery?: boolean;
		verificationBusy?: boolean;
		profileName?: string;
		profileEmail?: string;
		profileCurrentPassword?: string;
		profileBusy?: boolean;
		profileError?: string;
		profileSubmitted?: boolean;
		profileFormEl?: HTMLFormElement | undefined;
		currentPassword?: string;
		newPassword?: string;
		confirmNewPassword?: string;
		passwordBusy?: boolean;
		passwordError?: string;
		passwordSubmitted?: boolean;
		passwordFormEl?: HTMLFormElement | undefined;
		voiceProvider?: VoiceProvider;
		voiceModel?: string;
		voiceApiKey?: string;
		localVoiceAvailable?: boolean;
		apiKey?: string;
		providers?: ConnectionProvider[];
		accountModels?: ConnectionModel[];
		chatGPT?: {
			configured: boolean;
			mode: string;
			hostAdmin?: boolean;
			host?: { model: string } | null;
			safeReason?: string;
			accounts: ChatGPTAccount[];
		};
		activeChatGPTAccount?: ChatGPTAccount;
		connectionBusy?: boolean;
		catalogLoading?: boolean;
		catalogError?: string;
		chatGPTAuthorizationUrl?: string;
		chatGPTDevice?: {
			loginId?: string;
			userCode: string;
			verificationUrl: string;
			expiresAt: number;
			interval?: number;
		} | null;
		hasSampleRecords?: boolean;
		error?: string;
		deferredInstall?: { prompt: () => void } | null;
		onOpenOnboarding?: () => void;
		onSendEmailVerification?: () => void;
		onSaveAccountProfile?: (event: SubmitEvent) => void;
		onSubmitPasswordChange?: (event: SubmitEvent) => void;
		onCancelChatGPTDevice?: () => void;
		onCopyChatGPTDeviceCode?: () => void;
		onSelectProvider?: (id: string) => void;
		onSelectAccount?: () => void;
		onConnectChatGPT?: (id?: string, reconsent?: boolean) => void;
		onDisconnectChatGPT?: () => void;
		onRefreshAI?: () => void;
		onOpenAuth?: () => void;
		onOverrideAI?: () => void;
		onClearSample?: () => void;
		onExportKitchen?: () => void;
		onOpenDeleteAccount?: () => void;
		onLogout?: () => void;
		onDone?: () => void;
	}

	let {
		themes,
		preferences = $bindable(),
		user = null,
		managedAuth = false,
		providerLogoutUrl = null,
		emailDelivery = false,
		verificationBusy = false,
		profileName = $bindable(''),
		profileEmail = $bindable(''),
		profileCurrentPassword = $bindable(''),
		profileBusy = false,
		profileError = $bindable(''),
		profileSubmitted = $bindable(false),
		profileFormEl = $bindable<HTMLFormElement | undefined>(undefined),
		currentPassword = $bindable(''),
		newPassword = $bindable(''),
		confirmNewPassword = $bindable(''),
		passwordBusy = false,
		passwordError = $bindable(''),
		passwordSubmitted = $bindable(false),
		passwordFormEl = $bindable<HTMLFormElement | undefined>(undefined),
		voiceProvider = $bindable<VoiceProvider>('auto'),
		voiceModel = $bindable(''),
		voiceApiKey = $bindable(''),
		localVoiceAvailable = false,
		apiKey = $bindable(''),
		providers = [],
		accountModels = [],
		chatGPT = { configured: false, mode: 'unavailable', accounts: [] },
		activeChatGPTAccount,
		connectionBusy = false,
		catalogLoading = false,
		catalogError = '',
		chatGPTAuthorizationUrl = '',
		chatGPTDevice = null,
		hasSampleRecords = false,
		error = '',
		deferredInstall = null,
		onOpenOnboarding = () => {},
		onSendEmailVerification = () => {},
		onSaveAccountProfile = (event: SubmitEvent) => event.preventDefault(),
		onSubmitPasswordChange = (event: SubmitEvent) => event.preventDefault(),
		onCancelChatGPTDevice = () => {},
		onCopyChatGPTDeviceCode = () => {},
		onSelectProvider = () => {},
		onSelectAccount = () => {},
		onConnectChatGPT = () => {},
		onDisconnectChatGPT = () => {},
		onRefreshAI = () => {},
		onOpenAuth = () => {},
		onOverrideAI = () => {},
		onClearSample = () => {},
		onExportKitchen = () => {},
		onOpenDeleteAccount = () => {},
		onLogout = () => {},
		onDone = () => {}
	}: Props = $props();

	let profileEmailChanged = $derived(
		Boolean(user && profileEmail.trim().toLowerCase() !== user.email.toLowerCase())
	);
	let profileDirty = $derived(
		Boolean(user && (profileName.trim() !== user.name || profileEmailChanged))
	);
	let profileNameError = $derived(profileSubmitted ? validateRegistrationName(profileName) : '');
	let profileEmailError = $derived(profileSubmitted ? validateEmail(profileEmail, 'register') : '');
	let profilePasswordError = $derived(
		profileSubmitted && profileEmailChanged
			? !profileCurrentPassword
				? 'Enter your current password to change your email address.'
				: validatePassword(profileCurrentPassword, 'login')
			: ''
	);
	let currentPasswordError = $derived(
		passwordSubmitted ? validatePassword(currentPassword, 'login') : ''
	);
	let newPasswordError = $derived(
		passwordSubmitted ? validatePassword(newPassword, 'register') : ''
	);
	let confirmPasswordError = $derived(
		passwordSubmitted
			? confirmNewPassword !== newPassword
				? 'New passwords do not match.'
				: validatePassword(confirmNewPassword, 'register')
			: ''
	);
</script>

<h2>Settings</h2>
<div class="settings-section">
	<h3>Appearance</h3>
	<div class="theme-grid" role="group" aria-label="Color theme">
		{#each themes as theme}<ToggleButton
				class={{ active: preferences.theme === theme }}
				pressed={preferences.theme === theme}
				onclick={() => (preferences.theme = theme)}
				>{theme}{#if preferences.theme === theme}<Check
						size={13}
						aria-hidden="true"
					/>{/if}</ToggleButton
			>{/each}
	</div>
	<ToggleButton
		class={{ secondary: true, active: preferences.dark }}
		pressed={preferences.dark}
		onclick={() => (preferences.dark = !preferences.dark)}
		>{#if preferences.dark}<Sun size={16} aria-hidden="true" />{:else}<Moon
				size={16}
				aria-hidden="true"
			/>{/if}Dark appearance</ToggleButton
	>
</div>

<div class="settings-section">
	<h3>Recipe preferences</h3>
	<p class="muted">
		{preferences.maxTime} minutes · {preferences.complexity} · {preferences.cuisines?.join(', ') ||
			'Open to every cuisine'}
	</p>
	<button class="secondary" type="button" onclick={onOpenOnboarding}
		>{ACTION_LABELS.editRecipePreferences}
		<SlidersHorizontal size={16} aria-hidden="true" /></button
	>
</div>
{#if user}{#if managedAuth}<div class="settings-section">
			<h3>Organization account</h3>
			<p class="muted">{user.email} · Managed by your identity provider</p>
		</div>{:else}<div class="settings-section account-controls">
			<h3>Account profile</h3>
			<p class="muted">
				{user.email} · {user.emailVerified ? 'Verified' : 'Not verified'}
			</p>
			{#if user.emailVerified}<p class="field-help">
					Email verification is optional for using your kitchen.
				</p>{:else}<button
					type="button"
					class="secondary"
					aria-describedby={!emailDelivery ? 'settings-email-delivery-help' : undefined}
					disabled={!emailDelivery}
					use:busyAction={verificationBusy}
					use:focusHandoff={{ fallback: '.dialog-close' }}
					onclick={onSendEmailVerification}
					>{verificationBusy ? 'Sending…' : 'Send / resend verification email'}</button
				>{#if !emailDelivery}<p class="field-help" id="settings-email-delivery-help">
						Email delivery is unavailable. Ask the server operator to configure email delivery.
					</p>{/if}{/if}
			<form
				novalidate
				class="account-form"
				bind:this={profileFormEl}
				onsubmit={onSaveAccountProfile}
			>
				<FormField
					id="profile-name"
					label="Display name"
					error={profileNameError}
					errorId={profileError ? 'profile-form-error' : undefined}
					invalid={Boolean(profileNameError || profileError)}
					alert={!profileError}
				>
					{#snippet children(field)}
						<input maxlength="80" autocomplete="name" bind:value={profileName} {...field} />
					{/snippet}
				</FormField>
				<FormField
					id="profile-email"
					label="Email address"
					error={profileEmailError}
					errorId={profileError ? 'profile-form-error' : undefined}
					invalid={Boolean(profileEmailError || profileError)}
					alert={!profileError}
				>
					{#snippet children(field)}
						<input
							type="email"
							maxlength="254"
							autocomplete="email"
							bind:value={profileEmail}
							{...field}
						/>
					{/snippet}
				</FormField>
				<FormField
					id="profile-current-password"
					label="Current password"
					help={profileEmailChanged
						? 'Confirm with your current password to update your email. Other sessions sign out and verification resets.'
						: 'Required only when changing your email address.'}
					error={profilePasswordError}
					errorId={profileError ? 'profile-form-error' : undefined}
					invalid={Boolean(profilePasswordError || (profileError && profileEmailChanged))}
					alert={!profileError}
				>
					{#snippet children(field)}
						<input
							type="password"
							maxlength="128"
							autocomplete="current-password"
							bind:value={profileCurrentPassword}
							{...field}
						/>
					{/snippet}
				</FormField>
				{#if profileError}<p class="error" id="profile-form-error" role="alert">
						{profileError}
					</p>{/if}
				<button
					type="submit"
					class="secondary"
					disabled={!profileDirty}
					use:busyAction={profileBusy}>{profileBusy ? 'Saving profile…' : 'Save profile'}</button
				>
			</form>
		</div>
		<div class="settings-section account-controls">
			<h3>Change password</h3>
			<p class="muted">Keeps this browser signed in and signs out sessions on other devices.</p>
			<form
				novalidate
				class="account-form"
				bind:this={passwordFormEl}
				onsubmit={onSubmitPasswordChange}
			>
				<FormField
					id="change-current-password"
					label="Current password"
					error={currentPasswordError}
					errorId={passwordError ? 'password-form-error' : undefined}
					invalid={Boolean(currentPasswordError || passwordError)}
					alert={!passwordError}
				>
					{#snippet children(field)}
						<input
							type="password"
							maxlength="128"
							autocomplete="current-password"
							bind:value={currentPassword}
							{...field}
						/>
					{/snippet}
				</FormField>
				<FormField
					id="change-new-password"
					label="New password"
					help="Use between 10 and 128 characters."
					error={newPasswordError}
					errorId={passwordError ? 'password-form-error' : undefined}
					invalid={Boolean(newPasswordError || passwordError)}
					alert={!passwordError}
				>
					{#snippet children(field)}
						<input
							type="password"
							maxlength="128"
							autocomplete="new-password"
							bind:value={newPassword}
							{...field}
						/>
					{/snippet}
				</FormField>
				<FormField
					id="change-confirm-password"
					label="Confirm new password"
					error={confirmPasswordError}
					errorId={passwordError ? 'password-form-error' : undefined}
					invalid={Boolean(confirmPasswordError || passwordError)}
					alert={!passwordError}
				>
					{#snippet children(field)}
						<input
							type="password"
							maxlength="128"
							autocomplete="new-password"
							bind:value={confirmNewPassword}
							{...field}
						/>
					{/snippet}
				</FormField>
				{#if passwordError}<p class="error" id="password-form-error" role="alert">
						{passwordError}
					</p>{/if}
				<button type="submit" class="secondary" use:busyAction={passwordBusy}
					>{passwordBusy ? 'Updating password…' : 'Update password'}</button
				>
			</form>
		</div>{/if}{/if}
<div class="settings-section">
	<VoiceSettings
		bind:provider={voiceProvider}
		bind:model={voiceModel}
		bind:apiKey={voiceApiKey}
		localAvailable={localVoiceAvailable}
		userId={user?.id}
	/>
</div>
<div class="settings-section intelligence-settings">
	<AIConnection
		bind:preferences
		bind:apiKey
		{providers}
		{accountModels}
		{chatGPT}
		activeAccount={activeChatGPTAccount}
		signedIn={Boolean(user)}
		{managedAuth}
		busy={connectionBusy}
		loading={catalogLoading}
		{catalogError}
		authorizationUrl={chatGPTAuthorizationUrl}
		device={chatGPTDevice}
		oncancel={onCancelChatGPTDevice}
		oncopycode={onCopyChatGPTDeviceCode}
		onselect={onSelectProvider}
		onaccount={onSelectAccount}
		onconnect={onConnectChatGPT}
		ondisconnect={onDisconnectChatGPT}
		onrefresh={onRefreshAI}
		onsignin={onOpenAuth}
		onoverride={onOverrideAI}
	/>
</div>

{#if hasSampleRecords}<div class="settings-section">
		<h3>Sample data</h3>
		<p class="muted">
			Remove untouched starter ingredients, planned meals, and saved recipe bookmarks while keeping
			everything you added or edited.
		</p>
		<div class="dialog-actions">
			<button
				class="secondary"
				use:focusHandoff={{ fallback: '.dialog-close' }}
				onclick={onClearSample}>Clear sample data</button
			>
		</div>
	</div>{/if}
<div class="settings-section">
	<h3>Your data</h3>
	<p class="muted">
		{#if !user}
			Export the kitchen saved in this browser as JSON.
		{:else if managedAuth}
			Export your account and shared kitchen.
		{:else}
			Export your account and shared kitchen, or permanently remove your account.
		{/if}
	</p>
	<div class="dialog-actions">
		<button class="secondary" onclick={onExportKitchen}
			><Download size={16} /> Export my data</button
		>{#if user && !managedAuth}<button class="text-button danger" onclick={onOpenDeleteAccount}
				>Delete account</button
			>{/if}
	</div>
</div>
{#if error}<p class="error" role="alert">{error}</p>{/if}
<div class="dialog-actions">
	{#if user && (!managedAuth || providerLogoutUrl)}<button class="text-button" onclick={onLogout}
			><LogOut size={16} /> Sign out</button
		>{:else if user && managedAuth}<span class="muted"
			>Sign-out is managed by your access proxy.</span
		>{:else if !user && !managedAuth}<button class="text-button" onclick={onOpenAuth}
			>Create an account</button
		>{:else if !user}<button class="text-button" onclick={onOpenAuth}>Organization sign-in</button
		>{/if}{#if deferredInstall}<button class="secondary" onclick={() => deferredInstall.prompt()}
			>Install app</button
		>{/if}<button class="primary" onclick={onDone}>Done <Check size={17} /></button>
</div>

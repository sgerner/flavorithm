<script lang="ts">
	import { Check, Download, LogOut, Moon, SlidersHorizontal, Sun } from '@lucide/svelte';
	import type { ConnectionModel, ConnectionProvider } from '#lib/ai-connections.ts';
	import AIConnection from '#lib/components/AIConnection.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import VoiceSettings from '#lib/components/VoiceSettings.svelte';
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
	<button class="secondary" onclick={onOpenOnboarding}
		>Edit my taste preferences <SlidersHorizontal size={16} /></button
	>
</div>
{#if user}<div class="settings-section">
		<h3>{managedAuth ? 'Organization account' : 'Account email'}</h3>
		<p class="muted">
			{user.email}{managedAuth
				? ' · Managed by your identity provider'
				: ` · ${user.emailVerified ? 'Verified' : 'Not verified'}`}
		</p>
		{#if !managedAuth}
			{#if user.emailVerified}<p class="muted">
					Email verification is optional for using your kitchen.
				</p>{:else}<button
					class="secondary"
					aria-describedby={!emailDelivery ? 'settings-email-delivery-help' : undefined}
					disabled={!emailDelivery || verificationBusy}
					onclick={onSendEmailVerification}
					>{verificationBusy ? 'Sending…' : 'Send / resend verification email'}</button
				>{#if !emailDelivery}<p class="field-help" id="settings-email-delivery-help">
						Email delivery is unavailable. Ask the server operator to configure email delivery.
					</p>{/if}{/if}
		{/if}
	</div>{/if}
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
			<button class="secondary" onclick={onClearSample}>Clear sample data</button>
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

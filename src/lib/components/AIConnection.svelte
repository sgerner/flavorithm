<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import { ArrowUpRight, RefreshCw, Check, Copy } from '@lucide/svelte';
	import FormField from './FormField.svelte';
	import HostAIDefault from './HostAIDefault.svelte';
	import SearchPicker from './SearchPicker.svelte';
	import { busyAction, focusHandoff } from '#lib/focus.ts';
	import { describeBy, validateThinkingBudget } from '#lib/form-validation.ts';
	import { identityHeaders, isIdentityMismatch, type TabIdentity } from '#lib/identity-headers.ts';
	import { revealMotion } from '#lib/motion.ts';
	import type { Preferences } from '#lib/types.ts';
	import {
		HOST_CONNECTION_ID,
		buildConnectionOptions,
		hasReasoningControls,
		resolveConnectionModel,
		type CatalogProvider,
		type ConnectionModel
	} from '#lib/ai-connections.ts';
	type Account = { id: string; label: string; connected: boolean; planEnabled: boolean };
	let {
		preferences = $bindable(),
		apiKey = $bindable(''),
		providers,
		accountModels,
		chatGPT,
		activeAccount,
		userId,
		signedIn,
		managedAuth,
		busy,
		loading,
		catalogError,
		authorizationUrl,
		device,
		oncancel,
		oncopycode,
		onselect,
		onaccount,
		onconnect,
		ondisconnect,
		onrefresh,
		onsignin,
		onoverride,
		identity = null,
		onedit,
		submitted = false,
		requireComplete = true,
		pendingContinuation = false,
		onidentitymismatch,
		budgetInvalid = $bindable(false)
	}: {
		preferences: Preferences;
		apiKey: string;
		providers: CatalogProvider[];
		accountModels: ConnectionModel[];
		chatGPT: {
			configured: boolean;
			mode: string;
			hostAdmin?: boolean;
			hostShared?: boolean;
			host?: { model: string } | null;
			safeReason?: string;
			accounts: Account[];
		};
		activeAccount?: Account;
		userId?: string;
		signedIn: boolean;
		managedAuth: boolean;
		busy: boolean;
		loading: boolean;
		catalogError: string;
		authorizationUrl: string;
		device: { userCode: string; verificationUrl: string; expiresAt: number } | null;
		oncancel: () => void;
		oncopycode: () => void;
		onselect: (id: string) => void;
		onaccount: (id: string) => void;
		onconnect: (id?: string, reconsent?: boolean) => void;
		ondisconnect: () => void;
		onrefresh: () => void;
		onsignin: () => void;
		onoverride?: (enabled: boolean) => void;
		identity?: TabIdentity | null;
		onidentitymismatch?: () => void;
		onedit?: () => void;
		submitted?: boolean;
		requireComplete?: boolean;
		pendingContinuation?: boolean;
		budgetInvalid?: boolean;
	} = $props();
	let hostError = $state('');
	let hostBusy = $state(false);
	let confirmingDisconnect = $state(false);
	let confirmingHostDisable = $state(false);
	let sawCatalogLoading = $state(false);
	let lastHostUserId = $state<string | undefined>(undefined);
	let personalAccounts = $derived(chatGPT.accounts.filter((a) => a.id !== HOST_CONNECTION_ID));
	let selectedHostAccount = $derived(
		signedIn && activeAccount && activeAccount.id !== HOST_CONNECTION_ID
			? personalAccounts.find((a) => a.id === activeAccount.id && a.connected)
			: undefined
	);
	let prevDisconnectContext: string | undefined;
	let prevHostContext: string | undefined;
	$effect(() => {
		if (loading) sawCatalogLoading = true;
	});
	$effect(() => {
		if (userId !== lastHostUserId) {
			lastHostUserId = userId;
			hostError = '';
			hostBusy = false;
		}
		const nextDisconnectContext = `${signedIn}:${preferences.provider}:${Boolean(preferences.usePersonalAI)}:${activeAccount?.id ?? ''}:${Boolean(activeAccount?.connected)}`;
		if (
			(prevDisconnectContext !== undefined && nextDisconnectContext !== prevDisconnectContext) ||
			!signedIn ||
			preferences.provider !== 'chatgpt' ||
			Boolean(chatGPT.host && !preferences.usePersonalAI) ||
			!activeAccount?.connected ||
			activeAccount.id === HOST_CONNECTION_ID
		) {
			confirmingDisconnect = false;
		}
		prevDisconnectContext = nextDisconnectContext;
	});
	$effect(() => {
		const nextHostContext = `${signedIn}:${Boolean(chatGPT.hostAdmin)}:${chatGPT.host?.model ?? ''}`;
		if (
			(prevHostContext !== undefined && nextHostContext !== prevHostContext) ||
			!signedIn ||
			!chatGPT.hostAdmin ||
			!chatGPT.host
		) {
			confirmingHostDisable = false;
		}
		prevHostContext = nextHostContext;
	});
	async function setHost(enabled: boolean) {
		if (hostBusy || busy || !signedIn || (userId !== undefined && !userId)) return;
		const targetAccountId = enabled ? selectedHostAccount?.id : undefined;
		if (enabled && (!targetAccountId || !preferences.model.trim())) return;
		const owner = userId;
		hostError = '';
		hostBusy = true;
		try {
			const response = await fetch('/api/connections/chatgpt', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', ...identityHeaders(identity) },
				body: JSON.stringify({
					action: 'host',
					...(enabled ? { accountId: targetAccountId, model: preferences.model } : {})
				})
			});
			if (!response.ok) {
				const data = await response.json();
				if (isIdentityMismatch(response.status, data?.code)) onidentitymismatch?.();
				throw new Error(data.error);
			}
			if (!enabled) confirmingHostDisable = false;
			onrefresh();
		} catch (error) {
			if (userId !== owner || !signedIn) return;
			hostError = (error as Error).message;
		} finally {
			if (userId === owner) hostBusy = false;
		}
	}
	let usingHost = $derived(Boolean(chatGPT.host && !preferences.usePersonalAI));
	let subscription = $derived(preferences.provider === 'chatgpt');
	let resolved = $derived(resolveConnectionModel(preferences, providers, accountModels));
	let provider = $derived(resolved.provider);
	let models = $derived(resolved.models);
	let selectedModel = $derived(resolved.selectedModel);
	let catalogOutage = $derived(
		!subscription && !providers.length && !loading && Boolean(preferences.provider)
	);
	let providerOmitted = $derived(
		!subscription && providers.length > 0 && Boolean(preferences.provider) && !provider
	);
	let reasoning = $derived(
		hasReasoningControls(selectedModel?.reasoning) ? selectedModel?.reasoning : undefined
	);
	function togglePersonalOverride(enabled: boolean) {
		preferences.usePersonalAI = enabled;
		onoverride?.(enabled);
	}
	let options = $derived(buildConnectionOptions(providers));
	let lastExternalModel = preferences.model;
	let lastExternalBudget = preferences.reasoning?.budgetTokens;
	let budgetDraft = $state(
		preferences.reasoning?.budgetTokens !== undefined
			? String(preferences.reasoning.budgetTokens)
			: ''
	);
	let budgetBadInput = $state(false);
	$effect(() => {
		const currentModel = preferences.model;
		const currentBudget = preferences.reasoning?.budgetTokens;
		if (currentModel !== lastExternalModel || currentBudget !== lastExternalBudget) {
			lastExternalModel = currentModel;
			lastExternalBudget = currentBudget;
			budgetDraft = currentBudget !== undefined ? String(currentBudget) : '';
			budgetBadInput = false;
		}
	});
	let connectionError = $derived.by(() => {
		if (!submitted || !signedIn || usingHost) return '';
		if (
			!subscription &&
			(requireComplete || Boolean(apiKey.trim())) &&
			((provider && !provider.supported) || providerOmitted)
		) {
			return 'Choose a supported AI connection.';
		}
		if ((pendingContinuation || requireComplete) && subscription) {
			if (!activeAccount?.connected) {
				return 'Connect your ChatGPT account or choose an API key provider.';
			}
			if (!activeAccount.planEnabled) {
				return 'Enable ChatGPT plan usage or choose another connection.';
			}
		}
		if (
			(pendingContinuation || requireComplete) &&
			!subscription &&
			!provider &&
			!catalogOutage &&
			(!loading || !preferences.provider.trim())
		) {
			return 'Choose an AI connection before continuing.';
		}
		return '';
	});
	let apiKeyError = $derived(
		submitted &&
			requireComplete &&
			signedIn &&
			!usingHost &&
			!subscription &&
			(provider?.supported || catalogOutage) &&
			!apiKey.trim()
			? `Enter your ${provider?.name || preferences.provider} API key.`
			: ''
	);
	let modelPickerVisible = $derived(
		!usingHost &&
			((subscription &&
				activeAccount?.connected &&
				activeAccount.planEnabled &&
				models.length > 0) ||
				(!subscription && Boolean(provider?.supported || catalogOutage)))
	);
	let modelError = $derived(
		submitted &&
			signedIn &&
			modelPickerVisible &&
			models.length > 0 &&
			(requireComplete || subscription || Boolean(apiKey.trim())) &&
			!preferences.model.trim()
			? 'Choose a model.'
			: ''
	);
	let manualModelError = $derived(
		submitted &&
			signedIn &&
			!usingHost &&
			catalogOutage &&
			(requireComplete || Boolean(apiKey.trim())) &&
			!preferences.model.trim()
			? 'Enter a model ID.'
			: ''
	);
	let budgetError = $derived(
		!usingHost && reasoning?.budgetMin !== undefined && preferences.reasoning?.enabled !== false
			? validateThinkingBudget(
					budgetDraft !== '' || budgetBadInput ? budgetDraft : preferences.reasoning?.budgetTokens,
					reasoning,
					{
						enabled: preferences.reasoning?.enabled,
						badInput: budgetBadInput
					}
				)
			: ''
	);
	$effect(() => {
		budgetInvalid = Boolean(budgetError);
	});
	function selectModel(id: string) {
		onedit?.();
		preferences.model = id;
		preferences.reasoning = undefined;
		lastExternalModel = id;
		lastExternalBudget = undefined;
		budgetDraft = '';
		budgetBadInput = false;
	}
	function setEffort(value: string) {
		onedit?.();
		const next = { ...preferences.reasoning };
		if (value) next.effort = value;
		else delete next.effort;
		preferences.reasoning = Object.keys(next).length ? next : undefined;
	}
	function setThinking(value: string) {
		onedit?.();
		preferences.reasoning = value === '' ? undefined : { enabled: value === 'on' };
		lastExternalBudget = undefined;
		budgetDraft = '';
		budgetBadInput = false;
	}
	function handleBudgetInput(event: Event & { currentTarget: HTMLInputElement }) {
		onedit?.();
		const input = event.currentTarget;
		const raw = input.value;
		const badInput = Boolean(input.validity?.badInput);
		budgetDraft = raw;
		budgetBadInput = badInput;
		if (badInput) return;
		const trimmed = raw.trim();
		if (!trimmed) {
			const next = { ...preferences.reasoning };
			delete next.budgetTokens;
			lastExternalBudget = undefined;
			preferences.reasoning = Object.keys(next).length ? next : undefined;
			return;
		}
		if (!validateThinkingBudget(trimmed, reasoning, { enabled: preferences.reasoning?.enabled })) {
			const parsed = Number(trimmed);
			const next = { ...preferences.reasoning, budgetTokens: parsed };
			lastExternalBudget = parsed;
			preferences.reasoning = next;
		}
	}
</script>

<h3 id="ai-connection-heading" tabindex="-1">AI connection</h3>
<p class="muted">Choose what powers your recipes.</p>
{#if !signedIn}
	<p class="field-help" id="ai-signin-help">
		{managedAuth
			? 'Sign in through your organization to connect a model.'
			: 'Sign in to save a ChatGPT connection or use an API key.'}
	</p>
	{#if !managedAuth}<button class="secondary" onclick={onsignin}>Sign in to connect</button>{/if}
{/if}
{#if chatGPT.hostAdmin}
	<div class="device-login">
		<h4>Host AI administration</h4>
		<p class="muted">
			{#if chatGPT.hostShared}
				Shared with every signed-in account on this server by default. Individual cooks can still
				choose a personal AI connection.
			{:else}
				Active for this admin account only. The server operator can enable server-wide sharing in
				host configuration so every signed-in account can use this connection.
			{/if}
		</p>
		{#if chatGPT.host}<p>Host connection enabled · {chatGPT.host.model}</p>
			{#if confirmingHostDisable}
				<div class="unsynced-exit-confirm" role="status">
					<p>
						Disable the host ChatGPT connection? Stored host credentials will be removed and
						accounts using the host default will need another AI connection.
					</p>
					<div class="unsynced-exit-actions">
						<button
							type="button"
							class="secondary"
							{@attach fromAction(busyAction, () => busy || hostBusy)}
							{@attach fromAction(focusHandoff, () => ({
								within: '.device-login',
								target: 'button',
								fallback: '#ai-connection-heading'
							}))}
							onkeydown={(event) => {
								if (event.key === 'Escape' && !busy && !hostBusy) {
									event.preventDefault();
									event.stopPropagation();
									confirmingHostDisable = false;
								}
							}}
							onclick={() => {
								if (!busy && !hostBusy) confirmingHostDisable = false;
							}}
						>
							Keep host connection
						</button><button
							type="button"
							class="primary danger-button"
							aria-busy={hostBusy}
							{@attach fromAction(busyAction, () => busy || hostBusy)}
							{@attach fromAction(focusHandoff, () => ({
								within: '.device-login',
								target: 'button',
								fallback: '#ai-connection-heading'
							}))}
							onkeydown={(event) => {
								if (event.key === 'Escape' && !busy && !hostBusy) {
									event.preventDefault();
									event.stopPropagation();
									confirmingHostDisable = false;
								}
							}}
							onclick={() => {
								if (!busy && !hostBusy) void setHost(false);
							}}
						>
							Disable host connection
						</button>
					</div>
				</div>
			{:else}
				<button
					type="button"
					class="secondary"
					{@attach fromAction(busyAction, () => busy || hostBusy)}
					{@attach fromAction(focusHandoff, () => ({
						within: '.device-login',
						target: '.unsynced-exit-actions .secondary',
						fallback: '#ai-connection-heading'
					}))}
					onclick={() => {
						if (!busy && !hostBusy) {
							hostError = '';
							confirmingHostDisable = true;
						}
					}}
				>
					Disable host connection
				</button>
			{/if}
		{:else}<p class="muted">
				Connect ChatGPT with a device code below and choose its model, then enable sharing.
			</p>
			<button
				class="secondary"
				disabled={!subscription || !selectedHostAccount || !preferences.model.trim()}
				{@attach fromAction(busyAction, () => busy || hostBusy)}
				{@attach fromAction(focusHandoff, () => ({ within: '.device-login', target: 'button' }))}
				onclick={() => setHost(true)}
			>
				Use selected connection for this host
			</button>{/if}
		{#if hostError}<p class="error" role="alert">{hostError}</p>{/if}
	</div>
{/if}
<HostAIDefault
	host={chatGPT.host}
	{signedIn}
	{usingHost}
	usePersonalAI={Boolean(preferences.usePersonalAI)}
	signinHelpId={!signedIn ? 'ai-signin-help' : undefined}
	ontoggle={togglePersonalOverride}
/>
{#if !usingHost}
	<SearchPicker
		id="ai-connection"
		label="Connection"
		placeholder={loading ? 'Loading connections…' : 'Search providers or models…'}
		{options}
		value={preferences.provider}
		fallback={preferences.provider === 'chatgpt' ? 'ChatGPT subscription' : preferences.provider}
		describedBy={describeBy(
			!signedIn ? 'ai-signin-help' : undefined,
			chatGPT.host ? 'ai-host-help' : undefined,
			loading ? 'ai-catalog-loading-help' : undefined,
			subscription && !device && chatGPT.mode === 'device' ? 'ai-device-mode-help' : undefined,
			subscription && chatGPT.mode === 'local' ? 'ai-local-mode-help' : undefined,
			subscription && chatGPT.mode !== 'local' && !chatGPT.configured && signedIn
				? 'ai-unconfigured-help'
				: undefined,
			!subscription && provider && !provider.supported ? 'ai-unsupported-provider-help' : undefined
		)}
		error={connectionError}
		errorId={providerOmitted ? 'ai-omitted-provider-error' : undefined}
		invalid={Boolean(connectionError || providerOmitted)}
		alert
		{onselect}
	/>
	{#if catalogError}<p class="error" role="alert">{catalogError}</p>
		<button
			class="text-button"
			{@attach fromAction(busyAction, () => loading)}
			onclick={() => {
				if (!loading) onrefresh();
			}}
		>
			<RefreshCw size={15} /> Retry model catalog
		</button>{/if}
{/if}
<p
	id="ai-catalog-loading-help"
	class={['field-help', { 'visually-hidden': usingHost || !loading }]}
	role="status"
	aria-live="polite"
	aria-atomic="true"
>
	{usingHost
		? ''
		: loading
			? 'Loading model catalog…'
			: sawCatalogLoading && !catalogError
				? 'Model catalog ready.'
				: ''}
</p>

<div
	class={['plan-status', { 'visually-hidden': usingHost || !subscription }]}
	role="status"
	aria-live="polite"
	aria-atomic="true"
>
	<span
		class={[
			'connection-status',
			{
				connected:
					!usingHost &&
					subscription &&
					Boolean(activeAccount?.connected && activeAccount?.planEnabled && models.length > 0)
			}
		]}
	>
		{#if !usingHost}
			{#if subscription}
				{#if device}Waiting for approval<span class="visually-hidden">
						· Enter code {device.userCode} in ChatGPT
					</span>
				{:else if busy}Connecting…
				{:else if !chatGPT.configured && signedIn}Not connected<span class="visually-hidden">
						· {chatGPT.safeReason ||
							'Unable to load authorization options. Retry the connection settings.'}
					</span>
				{:else if activeAccount?.connected && activeAccount.planEnabled}
					{#if models.length > 0}<Check size={16} aria-hidden="true" /> Connected
					{:else if loading}Checking connection…
					{:else}Model catalog unavailable{/if}
				{:else if activeAccount?.connected}Plan access needed{:else}Not connected{/if}
			{:else if provider?.supported}
				{provider.name} selected. Enter an API key and model.
			{:else if provider}
				{provider.name} integration is not yet supported.
			{/if}
		{/if}
	</span>
</div>

{#if !usingHost}
	{#key preferences.provider}
		<div class="connection-setup" in:revealMotion>
			{#if subscription}
				{#if personalAccounts.length}
					<FormField id="ai-chatgpt-account" label="ChatGPT account">
						{#snippet children(field)}
							<select
								value={activeAccount?.id ?? ''}
								onchange={(event) => onaccount(event.currentTarget.value)}
								disabled={busy}
								{...field}
							>
								{#each personalAccounts as account}<option value={account.id}>
										{account.label}{!account.connected
											? ' · reconnect'
											: !account.planEnabled
												? ' · plan disabled'
												: ''}
									</option>{/each}
							</select>
						{/snippet}
					</FormField>
				{/if}
				{#if activeAccount?.id !== HOST_CONNECTION_ID}
					<div class="connection-actions">
						<button
							type="button"
							class="primary"
							disabled={!signedIn || !chatGPT.configured}
							aria-busy={busy}
							{@attach fromAction(busyAction, () => busy)}
							onclick={() => {
								if (!busy) onconnect(activeAccount?.id);
							}}
						>
							{busy
								? 'Connecting…'
								: activeAccount
									? 'Reconnect with ChatGPT'
									: 'Continue with ChatGPT'}<ArrowUpRight size={17} />
						</button>
						{#if busy && !device}<button
								type="button"
								class="secondary cancel-action"
								{@attach fromAction(focusHandoff, () => ({
									within: '.connection-setup',
									target: '.connection-actions button'
								}))}
								onclick={oncancel}
							>
								Cancel
							</button>{/if}
						{#if activeAccount}<button
								type="button"
								class="secondary"
								disabled={!signedIn || !chatGPT.configured}
								{@attach fromAction(busyAction, () => busy)}
								onclick={() => {
									if (!busy) onconnect();
								}}
							>
								Add account
							</button>{/if}
						{#if activeAccount?.connected && !activeAccount.planEnabled}<button
								type="button"
								class="secondary"
								disabled={!chatGPT.configured}
								{@attach fromAction(busyAction, () => busy)}
								onclick={() => {
									if (!busy) onconnect(activeAccount?.id, true);
								}}
							>
								Enable plan usage
							</button>{/if}
					</div>
				{/if}
				{#if device}
					<div class="device-login" in:revealMotion>
						<p>Open ChatGPT and enter this code:</p>
						<div class="device-code-row">
							<code>{device.userCode}</code><button
								class="text-button"
								onclick={oncopycode}
								aria-label="Copy ChatGPT authorization code"
							>
								<Copy size={18} />
							</button>
						</div>
						<div class="connection-actions">
							<a
								class="primary"
								href={device.verificationUrl}
								target="_blank"
								rel="noopener noreferrer"
							>
								Open ChatGPT <ArrowUpRight size={17} />
							</a><button
								type="button"
								class="secondary cancel-action"
								{@attach fromAction(focusHandoff, () => ({
									within: '.connection-setup',
									target: '.connection-actions button'
								}))}
								onclick={oncancel}
							>
								Cancel
							</button>
						</div>
						<p class="muted">Waiting for approval. This code expires in 15 minutes.</p>
					</div>
				{:else if chatGPT.mode === 'device'}
					<p class="field-help" id="ai-device-mode-help">
						Connect in your browser with a one-time code. No API key or installation needed.
					</p>
				{/if}
				{#if chatGPT.mode === 'local'}<p class="field-help" id="ai-local-mode-help">
						Complete ChatGPT authorization in your browser. Flavorithm handles the connection.
					</p>
				{:else if !chatGPT.configured && signedIn}<p class="field-help" id="ai-unconfigured-help">
						{chatGPT.safeReason ||
							'Unable to load authorization options. Retry the connection settings.'}
					</p>{/if}
				{#if authorizationUrl}<a
						class="text-button auth-fallback"
						href={authorizationUrl}
						target="_blank"
						rel="noreferrer noopener"
					>
						Open ChatGPT authorization <ArrowUpRight size={16} />
					</a>{/if}
				{#if activeAccount?.connected && activeAccount.id !== HOST_CONNECTION_ID}
					<div class="connection-actions">
						<a
							class="text-button"
							href="https://chatgpt.com/settings/usage"
							target="_blank"
							rel="noreferrer"
						>
							Manage plan usage <ArrowUpRight size={15} />
						</a>
						{#if !confirmingDisconnect}
							<button
								type="button"
								class="text-button danger"
								{@attach fromAction(busyAction, () => busy)}
								{@attach fromAction(focusHandoff, () => ({
									within: '.connection-setup',
									target: '.unsynced-exit-actions .secondary',
									fallback: '.connection-actions button'
								}))}
								onclick={() => {
									if (!busy) confirmingDisconnect = true;
								}}
							>
								Disconnect
							</button>
						{/if}
					</div>
					{#if confirmingDisconnect}
						<div class="unsynced-exit-confirm" role="status">
							<p>
								Disconnect {activeAccount.label || 'this ChatGPT account'}? Stored ChatGPT
								credentials will be removed and your selected model will be cleared.
							</p>
							<div class="unsynced-exit-actions">
								<button
									type="button"
									class="secondary"
									{@attach fromAction(busyAction, () => busy)}
									{@attach fromAction(focusHandoff, () => ({
										within: '.connection-setup',
										target: '.connection-actions button.danger',
										fallback: '.connection-actions button'
									}))}
									onkeydown={(event) => {
										if (event.key === 'Escape' && !busy) {
											event.preventDefault();
											event.stopPropagation();
											confirmingDisconnect = false;
										}
									}}
									onclick={() => {
										if (!busy) confirmingDisconnect = false;
									}}
								>
									Keep connection
								</button><button
									type="button"
									class="primary danger-button"
									aria-busy={busy}
									{@attach fromAction(busyAction, () => busy)}
									{@attach fromAction(focusHandoff, () => ({
										within: '.connection-setup',
										target: '.connection-actions button',
										fallback: '#ai-connection-heading'
									}))}
									onkeydown={(event) => {
										if (event.key === 'Escape' && !busy) {
											event.preventDefault();
											event.stopPropagation();
											confirmingDisconnect = false;
										}
									}}
									onclick={() => {
										if (!busy) ondisconnect();
									}}
								>
									Disconnect account
								</button>
							</div>
						</div>
					{/if}
				{/if}
			{:else if provider?.supported || catalogOutage}
				<FormField
					id="ai-provider-api-key"
					label={`${provider?.name || preferences.provider} API key`}
					error={apiKeyError}
					alert={!connectionError}
				>
					{#snippet children(field)}
						<input
							type="password"
							autocomplete="off"
							spellcheck="false"
							placeholder={provider?.apiKeyHint || 'Your provider API key'}
							bind:value={apiKey}
							oninput={() => onedit?.()}
							disabled={!signedIn}
							{...field}
						/>
					{/snippet}
					{#snippet helpSnippet(helpId)}
						<p class="field-help" id={helpId}>
							Kept in memory for this tab. Uses {provider?.name || preferences.provider} API billing.{#if provider?.documentation}
								<a href={provider.documentation} target="_blank" rel="noreferrer">
									Provider setup <ArrowUpRight size={13} />
								</a>{/if}
						</p>
					{/snippet}
				</FormField>
			{:else if providerOmitted}<p class="error" id="ai-omitted-provider-error" role="status">
					Provider “{preferences.provider}” is not in the loaded catalog. Choose a supported
					connection above, or retry the catalog.
				</p>
			{:else if provider}<p class="field-help" id="ai-unsupported-provider-help">
					This provider requires an integration Flavorithm does not support yet. Choose another
					connection.
				</p>{/if}
		</div>
	{/key}
{/if}

{#if !usingHost && ((subscription && activeAccount?.connected && activeAccount.planEnabled && models.length > 0) || (!subscription && (provider?.supported || catalogOutage)))}
	{#if models.length || loading}
		<SearchPicker
			id="ai-model"
			label="Model"
			placeholder="Search this provider’s models…"
			options={models.map((model) => ({
				id: model.id,
				label: model.name,
				detail: `${model.id}${model.vision ? ' · image input' : ''}${hasReasoningControls(model.reasoning) ? ' · reasoning' : ''}`
			}))}
			value={preferences.model}
			fallback={preferences.model}
			describedBy={selectedModel && !selectedModel.vision ? 'ai-model-vision-help' : undefined}
			error={modelError}
			errorId={!loading && resolved.modelOmitted ? 'ai-model-omitted-error' : undefined}
			invalid={Boolean(modelError || (!loading && resolved.modelOmitted))}
			alert={!connectionError && !apiKeyError}
			onselect={selectModel}
			disabled={!signedIn || !models.length}
		/>
	{:else}
		<FormField
			id="ai-manual-model"
			label="Model"
			error={manualModelError}
			errorId={!loading && resolved.modelOmitted ? 'ai-model-omitted-error' : undefined}
			invalid={Boolean(manualModelError || (!loading && resolved.modelOmitted))}
			alert={!connectionError && !apiKeyError}
		>
			{#snippet children(field)}
				<input
					bind:value={preferences.model}
					placeholder="Enter model ID…"
					disabled={!signedIn}
					oninput={() => onedit?.()}
					onchange={() => (preferences.reasoning = undefined)}
					{...field}
				/>
			{/snippet}
		</FormField>
	{/if}
	{#if subscription}<button
			class="text-button"
			aria-busy={loading}
			{@attach fromAction(busyAction, () => loading || busy)}
			onclick={() => {
				if (!loading && !busy) onrefresh();
			}}
		>
			<RefreshCw size={15} /> Refresh account models
		</button>{/if}
	{#if !loading && resolved.modelOmitted}<p class="error" id="ai-model-omitted-error" role="status">
			Model “{preferences.model}” is not in the loaded catalog and may be retired or lack image
			support. Choose an available model above, or test a live request.
		</p>{/if}
	{#if selectedModel && !selectedModel.vision}<p class="field-help" id="ai-model-vision-help">
			This model accepts text only. Choose a model with image input to import photos.
		</p>{/if}
	{#if reasoning}
		<div class="reasoning-fields" in:revealMotion>
			{#if reasoning.toggle}<FormField id="ai-thinking" label="Thinking">
					{#snippet children(field)}
						<select
							value={preferences.reasoning?.enabled === undefined
								? ''
								: preferences.reasoning.enabled
									? 'on'
									: 'off'}
							onchange={(event) => setThinking(event.currentTarget.value)}
							{...field}
						>
							<option value="">Model default</option><option value="on">On</option><option
								value="off"
							>
								Off
							</option>
						</select>
					{/snippet}
				</FormField>{/if}
			{#if reasoning.efforts.length}<FormField id="ai-reasoning-level" label="Reasoning level">
					{#snippet children(field)}
						<select
							value={preferences.reasoning?.effort || ''}
							disabled={preferences.reasoning?.enabled === false}
							onchange={(event) => setEffort(event.currentTarget.value)}
							{...field}
						>
							<option value="">Model default</option>{#each reasoning.efforts as effort}<option
									value={effort}
								>
									{effort === 'xhigh'
										? 'Extra high'
										: effort.charAt(0).toUpperCase() + effort.slice(1)}
								</option>{/each}
						</select>
					{/snippet}
				</FormField>{/if}
			{#if reasoning.budgetMin !== undefined}<FormField
					id="ai-thinking-budget"
					label="Thinking budget (tokens)"
					help={`Optional whole number from ${reasoning.budgetMin.toLocaleString('en-US')} to ${Math.min(reasoning.budgetMax ?? 32768, 32768).toLocaleString('en-US')} tokens.`}
					error={budgetError}
					alert={!connectionError && !apiKeyError && !modelError}
				>
					{#snippet children(field)}
						<input
							type="number"
							min={reasoning.budgetMin}
							max={reasoning.budgetMax ?? 32768}
							step="1"
							placeholder="Model default"
							value={budgetDraft}
							disabled={preferences.reasoning?.enabled === false}
							oninput={handleBudgetInput}
							{...field}
						/>
					{/snippet}
				</FormField>{/if}
		</div>
	{/if}
{:else if !usingHost && subscription && activeAccount?.connected && activeAccount.planEnabled && !catalogError}
	<button
		class="text-button"
		{@attach fromAction(busyAction, () => loading || busy)}
		{@attach fromAction(focusHandoff, () => ({ fallback: '#ai-connection-heading' }))}
		onclick={() => {
			if (!loading && !busy) onrefresh();
		}}
	>
		<RefreshCw size={15} /> Refresh account models
	</button>
{/if}
<p class="catalog-credit">
	Provider and model options from <a href="https://models.dev" target="_blank" rel="noreferrer">
		models.dev <ArrowUpRight size={13} />
	</a>. ChatGPT models come from your connected account.
</p>

<style>
	.connection-setup {
		min-width: 0;
	}
	.plan-status {
		min-width: 0;
		margin-top: 8px;
	}
	.connection-status {
		display: inline-flex;
		gap: 7px;
		align-items: flex-start;
		max-width: 100%;
		min-width: 0;
		font-size: 15px;
		line-height: 1.4;
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.connection-status :global(svg) {
		flex-shrink: 0;
		margin-top: 0.18em;
	}
	.connection-status.connected {
		color: var(--green);
		font-weight: 600;
	}
	.device-login {
		margin-block: 20px;
		padding-block: 16px;
		border-block: 1px solid var(--line);
	}
	.device-code-row {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-block: 12px;
	}
	.device-code-row code {
		font-size: clamp(22px, 6vw, 30px);
		font-weight: 700;
		letter-spacing: 0.08em;
		user-select: all;
		overflow-wrap: anywhere;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-width: 44px;
		min-height: 44px;
	}
	.device-login .primary {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-width: 44px;
		min-height: 44px;
		text-decoration: none;
	}
	.reasoning-fields {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
		gap: 0 16px;
		margin-top: 12px;
	}
	.auth-fallback {
		margin-top: 14px;
	}
	.cancel-action {
		min-width: 44px;
		min-height: 44px;
	}
	.catalog-credit {
		color: var(--muted);
		font-size: 14px;
		line-height: 1.65;
		margin-top: 20px;
	}
	@media (max-width: 480px) {
		:global(.intelligence-settings .connection-actions > .primary),
		:global(.intelligence-settings .connection-actions > .secondary) {
			width: 100%;
			justify-content: center;
			min-height: 46px;
		}
	}
</style>

<script lang="ts">
	import { Check } from '@lucide/svelte';
	import FormField from './FormField.svelte';

	let {
		host,
		signedIn,
		usingHost,
		usePersonalAI,
		signinHelpId,
		ontoggle
	}: {
		host?: { model: string } | null;
		signedIn: boolean;
		usingHost: boolean;
		usePersonalAI: boolean;
		signinHelpId?: string;
		ontoggle: (enabled: boolean) => void;
	} = $props();
</script>

{#if host}
	<div class="host-default-banner">
		<div class="plan-status" role="status" aria-live="polite" aria-atomic="true">
			<span class={['connection-status', { connected: usingHost }]}>
				{#if usingHost}<Check size={16} aria-hidden="true" /> Host ChatGPT connection active by default{:else}Personal
					AI override active{/if}
			</span>
		</div>
		<p class="field-help" id="ai-host-help">
			{#if usingHost}
				AI is provided by this host by default. Your saved personal connection and reasoning
				settings remain unchanged.
			{:else}
				Requests use your personal connection below instead of shared host AI ({host.model}).
			{/if}
		</p>
		{#if signedIn}
			<label class="host-override" for="ai-host-override">
				<input
					id="ai-host-override"
					type="checkbox"
					aria-describedby="ai-host-override-help"
					aria-invalid="false"
					checked={usePersonalAI}
					onchange={(event) => ontoggle(event.currentTarget.checked)}
				/>
				<span>
					<b>Use a personal AI connection instead</b>
					<small id="ai-host-override-help">
						Unlock your own API key or ChatGPT subscription without changing shared host settings.
					</small>
				</span>
			</label>
		{/if}
	</div>
	{#if usingHost}
		<FormField id="ai-host-connection" label="Connection" helpIds={[signinHelpId, 'ai-host-help']}>
			{#snippet children(field)}
				<input
					type="text"
					class="readonly-input"
					value="Host ChatGPT connection"
					readonly
					{...field}
				/>
			{/snippet}
		</FormField>
		<FormField
			id="ai-host-model"
			label="Model"
			help="Managed by the host administrator. Turn on a personal AI connection above to choose your own model or reasoning settings."
		>
			{#snippet children(field)}
				<input type="text" class="readonly-input" value={host.model} readonly {...field} />
			{/snippet}
		</FormField>
	{/if}
{/if}

<style>
	.plan-status {
		min-width: 0;
		margin-top: 0;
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
	.host-default-banner {
		min-width: 0;
		margin-block: 16px;
		padding: 14px 16px;
		background: var(--wash);
		border-left: 3px solid var(--green);
	}
	.host-default-banner .field-help {
		margin: 6px 0 0;
	}
	.host-override {
		display: flex;
		align-items: flex-start;
		gap: 12px;
		margin-top: 14px;
		font-size: 14px;
		cursor: pointer;
	}
	.host-override input {
		width: 20px;
		height: 20px;
		flex: 0 0 20px;
		margin-top: 2px;
		accent-color: var(--green);
	}
	.host-override span {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.host-override small {
		color: var(--muted);
		line-height: 1.5;
	}
	.readonly-input {
		background: var(--wash);
		color: var(--muted);
		cursor: default;
	}
</style>

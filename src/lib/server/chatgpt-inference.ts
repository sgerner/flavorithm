import { formatRetryWait, parseRetryAfter, type ReasoningSettings } from '#lib/ai-connections.ts';

export type WrappedCatalogTransport = {
	transportId: string;
	rebind?: (baseFetcher: typeof fetch) => typeof fetch;
};

const wrappedCatalogFetchers = new WeakMap<typeof fetch, typeof fetch>();
const wrappedCatalogTransports = new WeakMap<typeof fetch, WrappedCatalogTransport>();
const catalogEvictors = new Set<(userId?: string, accountId?: string) => void>();

export function registerWrappedCatalogFetcher(
	wrapped: typeof fetch,
	underlying: typeof fetch,
	transport?: WrappedCatalogTransport
): typeof fetch {
	wrappedCatalogFetchers.set(wrapped, wrappedCatalogFetchers.get(underlying) ?? underlying);
	const resolvedTransport = transport ?? wrappedCatalogTransports.get(underlying);
	if (resolvedTransport) {
		wrappedCatalogTransports.set(wrapped, resolvedTransport);
	}
	return wrapped;
}

export function unwrapCatalogFetcher(fetcher: typeof fetch): typeof fetch | undefined {
	return wrappedCatalogFetchers.get(fetcher);
}

export function getWrappedCatalogTransport(
	fetcher: typeof fetch
): WrappedCatalogTransport | undefined {
	return wrappedCatalogTransports.get(fetcher);
}

export function registerChatGPTCatalogEvictor(
	evictor: (userId?: string, accountId?: string) => void
): void {
	catalogEvictors.add(evictor);
}

export function evictChatGPTModelCatalog(userId?: string, accountId?: string): void {
	for (const evictor of catalogEvictors) {
		evictor(userId, accountId);
	}
}

/** Official Sign in with ChatGPT plan inference, over the public Responses API. */
export class ChatGPTInferenceError extends Error {
	status: number;
	code?: string;
	retryAfter?: number;
	constructor(message: string, status = 502, code?: string, retryAfter?: number) {
		super(message);
		this.status = status;
		this.code = code;
		this.retryAfter = retryAfter;
		this.name = 'ChatGPTInferenceError';
	}
}
const MAX_RESPONSE_BYTES = 3_000_000;
const TIMEOUT_MS = 90_000;
const knownErrors: Record<string, string> = {
	subscription_sharing_usage_limit_exceeded:
		'Your ChatGPT plan usage limit for Flavorithm has been reached. Review your app limit in ChatGPT Settings → Usage, or explicitly choose an API-key connection.',
	subscription_sharing_usage_unavailable:
		'ChatGPT plan usage is temporarily unavailable. Try again later or explicitly choose another connection.',
	subscription_sharing_invalid_user:
		'Your ChatGPT connection needs to be renewed. Reconnect the selected account.',
	chatpass_v2_scope_not_authorized:
		'This connection has not been granted ChatGPT plan usage. Enable it from the connection settings.',
	chatpass_v2_invalid_authorization_context:
		'The ChatGPT connection is not authorized for this request. Reconnect or check the app registration.'
};
function upstreamFailure(value: unknown, status = 502, retryAfter?: number): ChatGPTInferenceError {
	const body = value as { error?: { code?: string }; response?: { error?: { code?: string } } };
	const code =
		body?.error?.code || body?.response?.error?.code || (value as { code?: string })?.code;
	if (code && knownErrors[code]) {
		const mappedStatus = /limit/.test(code) ? 429 : status;
		return new ChatGPTInferenceError(
			knownErrors[code],
			mappedStatus,
			code,
			mappedStatus === 429 ? (retryAfter ?? 60) : undefined
		);
	}
	if (status === 400)
		return new ChatGPTInferenceError(
			'ChatGPT rejected this request (for example, the selected model may not accept photos). Check your input or choose another model in Settings.',
			400,
			code || 'invalid_input'
		);
	if (status === 401)
		return new ChatGPTInferenceError(
			'Your ChatGPT connection needs to be renewed. Reconnect the selected account.',
			401,
			code || 'chatgpt_auth_error'
		);
	if (status === 403)
		return new ChatGPTInferenceError(
			'ChatGPT plan access was not authorized. Check the granted permissions, account eligibility, and app registration.',
			403,
			code || 'chatgpt_permission_error'
		);
	if (status === 404)
		return new ChatGPTInferenceError(
			'The selected ChatGPT model was not found for this account. Choose an available model in Settings.',
			404,
			code || 'model_not_found'
		);
	if (status === 429) {
		const waitNote = retryAfter
			? `Try again in ${formatRetryWait(retryAfter)}, or review ChatGPT Settings → Usage.`
			: 'Review ChatGPT Settings → Usage or try again later.';
		return new ChatGPTInferenceError(
			`ChatGPT usage is currently limited. ${waitNote}`,
			429,
			code || 'rate_limited',
			retryAfter ?? 60
		);
	}
	return new ChatGPTInferenceError(
		'ChatGPT could not complete this request. No API-key billing was used as a fallback.',
		status >= 500 ? 502 : status,
		code
	);
}

async function limitedJson(response: Response) {
	if (Number(response.headers.get('content-length') || 0) > MAX_RESPONSE_BYTES)
		throw new ChatGPTInferenceError('ChatGPT returned an oversized response.');
	if (!response.body) throw new ChatGPTInferenceError('ChatGPT returned an empty response.');
	const reader = response.body.getReader();
	let bytes = 0;
	let text = '';
	const decoder = new TextDecoder();
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > MAX_RESPONSE_BYTES) {
				await reader.cancel();
				throw new ChatGPTInferenceError('ChatGPT returned an oversized response.');
			}
			text += decoder.decode(value, { stream: true });
		}
		text += decoder.decode();
		try {
			return JSON.parse(text);
		} catch {
			throw new ChatGPTInferenceError('ChatGPT returned an invalid response.');
		}
	} finally {
		reader.releaseLock();
	}
}
function normalizeReasoningLevels(
	levels: unknown
): { efforts: string[]; toggle: false } | undefined {
	if (!Array.isArray(levels)) return undefined;
	const efforts: string[] = [];
	for (const level of levels) {
		const raw =
			typeof level === 'string'
				? level
				: level && typeof level === 'object'
					? (level as { effort?: unknown }).effort
					: undefined;
		if (typeof raw === 'string' && /^[a-z_]{1,24}$/.test(raw) && !efforts.includes(raw)) {
			efforts.push(raw);
		}
	}
	return efforts.length ? { efforts, toggle: false } : undefined;
}

export async function listChatGPTModels(
	accessToken: string,
	fetcher: typeof fetch = fetch
): Promise<{
	providers: Array<{
		id: string;
		name: string;
		models: Array<{
			id: string;
			name: string;
			vision: boolean;
			reasoning?: { efforts: string[]; toggle: boolean };
		}>;
	}>;
}> {
	let response: Response;
	try {
		response = await fetcher('https://api.openai.com/v1/models', {
			headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
			redirect: 'error',
			signal: AbortSignal.timeout(20_000)
		});
	} catch {
		throw new ChatGPTInferenceError('Could not reach your ChatGPT model catalog. Try again.');
	}
	const body = await limitedJson(response);
	if (!response.ok) throw upstreamFailure(body, response.status);
	if (!Array.isArray(body.models))
		throw new ChatGPTInferenceError('ChatGPT returned an unexpected model catalog.');
	const models = body.models
		.filter(
			(model: any) =>
				model?.visibility === 'list' &&
				typeof model.slug === 'string' &&
				typeof model.display_name === 'string'
		)
		.map((model: any) => {
			const reasoning = normalizeReasoningLevels(model.supported_reasoning_levels);
			return {
				id: model.slug,
				name: model.display_name,
				...(reasoning ? { reasoning } : {}),
				vision: Array.isArray(model.input_modalities)
					? model.input_modalities.includes('image')
					: false
			};
		});
	if (!models.length)
		throw new ChatGPTInferenceError(
			'No eligible ChatGPT models are available for this account.',
			403
		);
	return { providers: [{ id: 'chatgpt', name: 'ChatGPT plan', models }] };
}
export type ChatGPTResponseAction =
	'generate' | 'vision' | 'nutrition' | 'import' | 'capture' | 'chat';

function isRecipeAction(action?: ChatGPTResponseAction): boolean {
	return !action || action === 'generate' || action === 'import' || action === 'capture';
}

function incompleteMessage(action?: ChatGPTResponseAction): string {
	if (isRecipeAction(action))
		return 'ChatGPT stopped before finishing the recipe. Please try again.';
	if (action === 'chat') return 'ChatGPT stopped before finishing Basil’s reply. Please try again.';
	if (action === 'vision')
		return 'ChatGPT stopped before finishing ingredient recognition. Please try again.';
	return 'ChatGPT stopped before finishing the nutrition estimate. Please try again.';
}

function incompleteCutoffMessage(action?: ChatGPTResponseAction): string {
	return `${incompleteMessage(action).replace(/\. Please try again\.$/, '')} because it reached the output limit. Shorten your prompt or try another model.`;
}

function unconfirmedStreamMessage(action?: ChatGPTResponseAction): string {
	if (isRecipeAction(action))
		return 'ChatGPT ended the stream before confirming completion. No partial recipe was saved.';
	if (action === 'chat')
		return 'ChatGPT ended the stream before confirming completion. No partial reply was shown.';
	return 'ChatGPT ended the stream before confirming completion. Please try again.';
}

function emptyOutputMessage(action?: ChatGPTResponseAction): string {
	if (isRecipeAction(action))
		return 'ChatGPT completed without recipe text. Try a different request.';
	if (action === 'chat') return 'ChatGPT completed without a reply. Try a different request.';
	if (action === 'vision')
		return 'ChatGPT completed without ingredient results. Try a different request.';
	return 'ChatGPT completed without a nutrition estimate. Try a different request.';
}

function isCallerAbort(
	error: unknown,
	timeoutSignal: AbortSignal,
	callerSignal?: AbortSignal
): boolean {
	if (callerSignal?.aborted) return true;
	if (timeoutSignal.aborted) return false;
	return error instanceof Error && error.name === 'AbortError';
}

function isTimeoutFailure(error: unknown, signal: AbortSignal): boolean {
	if (error instanceof Error && error.name === 'TimeoutError') return true;
	const reason = signal.aborted ? signal.reason : undefined;
	return reason instanceof Error && reason.name === 'TimeoutError';
}

export async function chatGPTResponse(
	options: {
		accessToken: string;
		model: string;
		instructions: string;
		prompt: string;
		action?: ChatGPTResponseAction;
		image?: string;
		reasoning?: ReasoningSettings;
		signal?: AbortSignal;
		timeoutMs?: number;
	},
	fetcher: typeof fetch = fetch
): Promise<string> {
	if (options.signal?.aborted) {
		throw new ChatGPTInferenceError('The AI request was cancelled.', 499, 'request_cancelled');
	}
	const controller = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
	const requestSignal = options.signal ? AbortSignal.any([controller, options.signal]) : controller;
	const content = options.image
		? [
				{ type: 'input_text', text: options.prompt },
				{ type: 'input_image', image_url: options.image, detail: 'low' }
			]
		: [{ type: 'input_text', text: options.prompt }];
	let response: Response;
	try {
		response = await fetcher('https://api.openai.com/v1/responses', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${options.accessToken}`,
				'Content-Type': 'application/json',
				Accept: 'text/event-stream',
				'User-Agent': 'Flavorithm/1.0'
			},
			redirect: 'error',
			signal: requestSignal,
			body: JSON.stringify({
				model: options.model,
				...(options.reasoning?.effort ? { reasoning: { effort: options.reasoning.effort } } : {}),
				instructions: options.instructions,
				input: [{ role: 'user', content }],
				store: false,
				stream: true
			})
		});
	} catch (error) {
		if (isCallerAbort(error, controller, options.signal)) {
			throw new ChatGPTInferenceError('The AI request was cancelled.', 499, 'request_cancelled');
		}
		if (controller.aborted || isTimeoutFailure(error, controller)) {
			throw new ChatGPTInferenceError(
				'ChatGPT took too long to respond. Please try again.',
				504,
				'timeout'
			);
		}
		throw new ChatGPTInferenceError(
			'Could not reach ChatGPT. Check your connection and try again.'
		);
	}
	if (!response.ok) {
		let body: unknown;
		try {
			body = await limitedJson(response);
		} catch {}
		throw upstreamFailure(
			body,
			response.status,
			parseRetryAfter(response.headers.get('retry-after'))
		);
	}
	if (!response.body) throw new ChatGPTInferenceError('ChatGPT returned an empty stream.');
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	const chunks: string[] = [];
	let trailingCR = false;
	let trailingLF = false;
	let bytes = 0;
	let output = '';
	let completed = false;
	let onAbort: (() => void) | undefined;
	const streamTimeout = new Promise<never>((_, reject) => {
		const abort = () =>
			reject(requestSignal.reason ?? new DOMException('The operation timed out.', 'TimeoutError'));
		if (requestSignal.aborted) {
			abort();
			return;
		}
		onAbort = abort;
		requestSignal.addEventListener('abort', onAbort, { once: true });
	});
	streamTimeout.catch(() => {});

	function consumeEvent(raw: string) {
		const data = raw
			.split('\n')
			.filter((line) => line.startsWith('data:'))
			.map((line) => line.slice(5).trimStart())
			.join('\n');
		if (!data || data === '[DONE]') return;
		let event: any;
		try {
			event = JSON.parse(data);
		} catch {
			throw new ChatGPTInferenceError('ChatGPT returned an invalid event stream.');
		}
		if (event.type === 'response.output_text.delta' && typeof event.delta === 'string')
			output += event.delta;
		if (event.type === 'response.failed' || event.type === 'error')
			throw upstreamFailure(event, 502);
		if (event.type === 'response.incomplete') {
			const reason = event.response?.incomplete_details?.reason ?? event.incomplete_details?.reason;
			if (reason === 'max_output_tokens' || reason === 'max_tokens') {
				throw new ChatGPTInferenceError(
					incompleteCutoffMessage(options.action),
					422,
					'output_truncated'
				);
			}
			throw new ChatGPTInferenceError(incompleteMessage(options.action));
		}
		if (event.type === 'response.completed') {
			if (event.response?.status === 'incomplete') {
				const reason = event.response?.incomplete_details?.reason;
				if (reason === 'max_output_tokens' || reason === 'max_tokens') {
					throw new ChatGPTInferenceError(
						incompleteCutoffMessage(options.action),
						422,
						'output_truncated'
					);
				}
				throw new ChatGPTInferenceError(incompleteMessage(options.action));
			}
			if (event.response?.status && event.response.status !== 'completed')
				throw new ChatGPTInferenceError('ChatGPT did not complete the request.');
			const finalText = Array.isArray(event.response?.output)
				? event.response.output
						.flatMap((item: any) => (Array.isArray(item.content) ? item.content : []))
						.filter((item: any) => item.type === 'output_text' && typeof item.text === 'string')
						.map((item: any) => item.text)
						.join('')
				: '';
			if (finalText) output = finalText;
			completed = true;
		}
	}

	function scanChunk(decoded: string, flush = false) {
		let chunk = trailingCR ? '\r' + decoded : decoded;
		trailingCR = false;
		if (!flush && chunk.endsWith('\r')) {
			trailingCR = true;
			chunk = chunk.slice(0, -1);
		}
		if (!chunk) return;
		if (chunk.includes('\r')) chunk = chunk.replace(/\r\n/g, '\n');

		let start = 0;
		if (trailingLF && chunk.startsWith('\n')) {
			const last = chunks[chunks.length - 1];
			if (last.length === 1) chunks.pop();
			else chunks[chunks.length - 1] = last.slice(0, -1);
			const raw = chunks.join('');
			chunks.length = 0;
			trailingLF = false;
			consumeEvent(raw);
			start = 1;
		}
		let separator: number;
		while ((separator = chunk.indexOf('\n\n', start)) !== -1) {
			const slice = chunk.slice(start, separator);
			let raw: string;
			if (chunks.length > 0) {
				if (slice) chunks.push(slice);
				raw = chunks.join('');
				chunks.length = 0;
			} else {
				raw = slice;
			}
			trailingLF = false;
			consumeEvent(raw);
			start = separator + 2;
		}
		if (start < chunk.length) {
			const remainder = start === 0 ? chunk : chunk.slice(start);
			chunks.push(remainder);
			trailingLF = remainder.endsWith('\n');
		}
	}

	try {
		while (true) {
			const { done, value } = await Promise.race([reader.read(), streamTimeout]);
			if (done) break;
			bytes += value.byteLength;
			if (bytes > MAX_RESPONSE_BYTES)
				throw new ChatGPTInferenceError('ChatGPT returned an oversized response.');
			scanChunk(decoder.decode(value, { stream: true }));
			if (completed) {
				await reader.cancel();
				break;
			}
		}
		if (!completed) {
			scanChunk(decoder.decode(), true);
			if (!completed && chunks.length > 0) {
				const remainder = chunks.join('');
				if (remainder.trim()) consumeEvent(remainder);
			}
		}
	} catch (error) {
		void reader.cancel().catch(() => {});
		if (error instanceof ChatGPTInferenceError) throw error;
		if (isCallerAbort(error, controller, options.signal)) {
			throw new ChatGPTInferenceError('The AI request was cancelled.', 499, 'request_cancelled');
		}
		if (controller.aborted || isTimeoutFailure(error, controller)) {
			throw new ChatGPTInferenceError(
				'ChatGPT took too long to respond. Please try again.',
				504,
				'timeout'
			);
		}
		throw new ChatGPTInferenceError(
			'The ChatGPT connection was interrupted before completion. Please try again.'
		);
	} finally {
		if (onAbort) requestSignal.removeEventListener('abort', onAbort);
		try {
			reader.releaseLock();
		} catch {}
	}
	if (!completed) throw new ChatGPTInferenceError(unconfirmedStreamMessage(options.action));
	if (!output.trim()) throw new ChatGPTInferenceError(emptyOutputMessage(options.action));
	return output;
}

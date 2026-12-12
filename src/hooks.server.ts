import type { Handle } from '@sveltejs/kit/hooks';
import {
	IDENTITY_MISMATCH_CODE,
	IDENTITY_MISMATCH_MESSAGE,
	hasIdentityPreconditionMismatch
} from '#lib/identity-headers.ts';
import { getUserFromSession } from '#lib/server/db.ts';
import {
	SESSION_COOKIE,
	authenticateOidcSession,
	authenticateProxyRequest,
	clearSessionCookie,
	ensureProxyRequestBinding,
	getAuthMode,
	isAuthModeConfigured,
	requestOriginIsSecure,
	setOidcSessionCookie,
	revokeProxyRequestBinding
} from '#lib/server/sso.ts';

function isApiPath(pathname: string): boolean {
	return pathname === '/api' || pathname.startsWith('/api/');
}

function isAuthPath(pathname: string): boolean {
	return pathname === '/auth' || pathname.startsWith('/auth/');
}

function isPublicAuthRequest(
	request: Request,
	pathname: string,
	mode: 'local' | 'oidc' | 'proxy' | 'invalid'
): boolean {
	return pathname === '/api/auth' && (request.method === 'GET' || mode === 'local');
}

function isHostedChatGPTCallbackRequest(request: Request, pathname: string): boolean {
	return pathname === '/api/connections/chatgpt/callback' && request.method === 'GET';
}

function isCoverDownloadRequest(request: Request, pathname: string): boolean {
	return (
		pathname.startsWith('/api/recipe-covers/') &&
		(request.method === 'GET' || request.method === 'HEAD')
	);
}

function isFrameworkAsset(pathname: string): boolean {
	return (
		pathname.startsWith('/_app/') ||
		pathname.startsWith('/assets/') ||
		pathname === '/favicon.ico' ||
		pathname === '/robots.txt' ||
		pathname === '/manifest.webmanifest'
	);
}

function acceptsHtml(request: Request): boolean {
	return (request.headers.get('accept') ?? '').includes('text/html');
}

function unauthorizedApiResponse(): Response {
	return Response.json(
		{ error: 'Authentication required', code: 'session_expired' },
		{ status: 401 }
	);
}

function identityMismatchApiResponse(): Response {
	return Response.json(
		{ error: IDENTITY_MISMATCH_MESSAGE, code: IDENTITY_MISMATCH_CODE },
		{ status: 409 }
	);
}

function unavailableResponse(api: boolean): Response {
	return api
		? Response.json({ error: 'Authentication is unavailable' }, { status: 503 })
		: new Response('Authentication is unavailable', {
				status: 503,
				headers: { 'Content-Type': 'text/plain; charset=utf-8' }
			});
}

function proxyUnauthorizedResponse(api: boolean): Response {
	return api
		? unauthorizedApiResponse()
		: new Response('Authentication required', {
				status: 403,
				headers: { 'Content-Type': 'text/plain; charset=utf-8' }
			});
}

function ensureNoStore(response: Response): void {
	const cacheControl = response.headers.get('Cache-Control');
	const alreadyNoStore = cacheControl
		?.split(',')
		.some((directive) => directive.trim().toLowerCase() === 'no-store');
	if (!alreadyNoStore) response.headers.set('Cache-Control', 'no-store, max-age=0');
}

function hasExplicitPrivateMaxAge(pathname: string, response: Response): boolean {
	if (pathname !== '/api/models' || !response.ok) return false;
	const directives = (response.headers.get('Cache-Control') ?? '')
		.split(',')
		.map((directive) => directive.trim().toLowerCase());
	return (
		directives.includes('private') &&
		!directives.includes('no-store') &&
		directives.some((directive) => /^max-age=[1-9]\d*$/.test(directive))
	);
}

function withSecurityHeaders(
	response: Response,
	request: Request,
	pathname: string,
	authMode: 'local' | 'oidc' | 'proxy' | 'invalid'
): Response {
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('X-Frame-Options', 'DENY');
	if (!response.headers.has('Referrer-Policy')) {
		response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	}
	response.headers.set('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
	response.headers.set('Cross-Origin-Resource-Policy', 'same-origin');
	response.headers.set('X-Flavorithm-Auth-Mode', authMode);
	const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
	if (new URL(request.url).protocol === 'https:' || forwardedProto === 'https') {
		response.headers.set('Strict-Transport-Security', 'max-age=31536000');
	}
	const preservePrivateCache = hasExplicitPrivateMaxAge(pathname, response);
	if (isApiPath(pathname)) {
		if (preservePrivateCache) {
			response.headers.delete('Pragma');
			response.headers.delete('Expires');
		} else {
			ensureNoStore(response);
			response.headers.set('Pragma', 'no-cache');
			response.headers.set('Expires', '0');
		}
	}
	if (pathname.startsWith('/auth/')) response.headers.set('Cache-Control', 'no-store');
	if ((authMode === 'oidc' || authMode === 'proxy') && !preservePrivateCache) {
		ensureNoStore(response);
	}
	return response;
}

const FALLBACK_HEAD_TITLE = '<title>Flavorithm</title>';

function stripDuplicateFallbackTitle(html: string): string {
	const headEnd = html.indexOf('</head>');
	if (headEnd === -1) return html;
	const head = html.slice(0, headEnd);
	const fallbackStart = head.lastIndexOf(FALLBACK_HEAD_TITLE);
	if (fallbackStart === -1) return html;
	if (head.slice(fallbackStart + FALLBACK_HEAD_TITLE.length).trim() !== '') return html;
	const beforeFallback = head.slice(0, fallbackStart);
	if (!/<title[\s>]/i.test(beforeFallback)) return html;

	let removeStart = fallbackStart;
	while (removeStart > 0 && (head[removeStart - 1] === ' ' || head[removeStart - 1] === '\t')) {
		removeStart -= 1;
	}
	if (removeStart > 0 && head[removeStart - 1] === '\n') {
		removeStart -= 1;
		if (removeStart > 0 && head[removeStart - 1] === '\r') {
			removeStart -= 1;
		}
	} else {
		removeStart = fallbackStart;
	}
	return html.slice(0, removeStart) + html.slice(fallbackStart + FALLBACK_HEAD_TITLE.length);
}

function resolvePage(
	event: Parameters<Handle>[0]['event'],
	resolve: Parameters<Handle>[0]['resolve']
): ReturnType<Parameters<Handle>[0]['resolve']> {
	return resolve(event, {
		transformPageChunk: ({ html }) => stripDuplicateFallbackTitle(html)
	});
}

export const handle: Handle = async ({ event, resolve }) => {
	const mode = getAuthMode();
	event.locals.authMode = mode ?? 'invalid';
	const path = event.url.pathname;
	const api = isApiPath(path);
	const publicRequest =
		isPublicAuthRequest(event.request, path, event.locals.authMode) ||
		isHostedChatGPTCallbackRequest(event.request, path);
	let response: Response;

	if (!mode) {
		response = unavailableResponse(api);
	} else if (!isAuthModeConfigured(mode)) {
		response = unavailableResponse(api);
	} else {
		if (mode === 'local') {
			event.locals.user = getUserFromSession(event.cookies.get(SESSION_COOKIE));
		} else if (mode === 'oidc') {
			if (isFrameworkAsset(path)) {
				event.locals.user = null;
			} else {
				// The cookie name is shared for compatibility with the existing app, but
				// only a session created for this configured issuer and client is accepted.
				const session = authenticateOidcSession(event.cookies.get(SESSION_COOKIE), {
					renew: path !== '/auth/logout'
				});
				event.locals.user = session?.user ?? null;
				if (session?.setCookie) {
					setOidcSessionCookie(
						event.cookies,
						session.token,
						session.expiresAt,
						requestOriginIsSecure(event.url, event.request)
					);
				}
			}
		} else if (isFrameworkAsset(path)) {
			event.locals.user = null;
		} else {
			const identity = authenticateProxyRequest(event.request);
			event.locals.user = identity?.user ?? null;
			if (identity && path !== '/auth/logout') {
				const binding = ensureProxyRequestBinding({
					currentToken: event.cookies.get(SESSION_COOKIE),
					user: identity.user,
					issuer: identity.issuer,
					subject: identity.subject
				});
				if (binding.setCookie) {
					setOidcSessionCookie(
						event.cookies,
						binding.token,
						binding.expiresAt,
						requestOriginIsSecure(event.url, event.request)
					);
				}
			} else {
				// A binding cookie is never an identity credential. Removing it when
				// the proxy assertion is absent makes that boundary explicit.
				revokeProxyRequestBinding(event.cookies.get(SESSION_COOKIE));
				clearSessionCookie(event.cookies);
			}
		}

		if (api && !publicRequest && !event.locals.user) {
			response = unauthorizedApiResponse();
		} else if (
			api &&
			event.locals.user &&
			!publicRequest &&
			!isCoverDownloadRequest(event.request, path) &&
			hasIdentityPreconditionMismatch(event.locals.user, {
				request: event.request,
				url: event.url
			})
		) {
			response = identityMismatchApiResponse();
		} else if (
			!event.locals.user &&
			!publicRequest &&
			mode === 'oidc' &&
			!isAuthPath(path) &&
			!isFrameworkAsset(path)
		) {
			if (
				(event.request.method === 'GET' || event.request.method === 'HEAD') &&
				acceptsHtml(event.request)
			) {
				const loginUrl = new URL('/auth/login', event.url.origin);
				loginUrl.searchParams.set('returnTo', `${event.url.pathname}${event.url.search}`);
				response = new Response(null, { status: 303, headers: { Location: loginUrl.href } });
			} else if (api) {
				response = unauthorizedApiResponse();
			} else {
				response = await resolvePage(event, resolve);
			}
		} else if (
			!event.locals.user &&
			!publicRequest &&
			mode === 'proxy' &&
			!isAuthPath(path) &&
			!isFrameworkAsset(path)
		) {
			response = proxyUnauthorizedResponse(api);
		} else {
			response = await resolvePage(event, resolve);
		}
	}

	return withSecurityHeaders(response, event.request, path, event.locals.authMode);
};

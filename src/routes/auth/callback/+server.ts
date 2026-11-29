import type { RequestHandler } from './$types';
import { ApiError } from '#lib/server/db.ts';
import {
	completeOidcLogin,
	getAuthMode,
	getConfiguredPublicOrigin,
	requestOriginIsSecure,
	setOidcSessionCookie,
	ssoErrorHtmlResponse
} from '#lib/server/sso.ts';

function failure(error: unknown): Response {
	const status = error instanceof ApiError ? error.status : 401;
	return ssoErrorHtmlResponse({
		status,
		title: 'Sign-in failed · Flavorithm',
		heading: 'Sign-in failed',
		message: 'Sign-in could not be completed. Please return to the app and try again.'
	});
}

export const GET: RequestHandler = async ({ url, cookies, request, locals }) => {
	if (locals.authMode !== 'oidc' || getAuthMode() !== 'oidc') {
		return ssoErrorHtmlResponse({
			status: 404,
			title: 'Sign-in unavailable · Flavorithm',
			heading: 'Sign-in unavailable',
			message: 'Organization sign-in is not enabled.'
		});
	}
	try {
		const result = await completeOidcLogin({ callbackUrl: url, cookies });
		setOidcSessionCookie(
			cookies,
			result.token,
			result.expiresAt,
			requestOriginIsSecure(url, request)
		);
		const origin = getConfiguredPublicOrigin();
		if (!origin) throw new ApiError(503, 'Organization sign-in is not configured correctly');
		return new Response(null, {
			status: 303,
			headers: {
				Location: new URL(result.returnTo, origin).href,
				'Cache-Control': 'no-store',
				'Referrer-Policy': 'no-referrer'
			}
		});
	} catch (error) {
		return failure(error);
	}
};

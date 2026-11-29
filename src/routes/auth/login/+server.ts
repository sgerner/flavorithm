import type { RequestHandler } from './$types';
import { ApiError, clientAddress, consumeRateLimit } from '#lib/server/db.ts';
import {
	createOidcAuthorizationRedirect,
	getAuthMode,
	ssoErrorHtmlResponse
} from '#lib/server/sso.ts';

export const GET: RequestHandler = async (event) => {
	const { url, cookies, locals } = event;
	if (locals.authMode !== 'oidc' || getAuthMode() !== 'oidc') {
		return ssoErrorHtmlResponse({
			status: 404,
			title: 'Sign-in unavailable · Flavorithm',
			heading: 'Sign-in unavailable',
			message: 'Organization sign-in is not enabled.'
		});
	}
	const address = clientAddress(event);
	if (!address) {
		return ssoErrorHtmlResponse({
			status: 403,
			title: 'Unable to start sign-in · Flavorithm',
			heading: 'Unable to start sign-in',
			message: 'The request source could not be verified.'
		});
	}
	try {
		consumeRateLimit(`oidc-login:${address}`, 100, 10 * 60 * 1000);
		const authorizationUrl = await createOidcAuthorizationRedirect({
			requestUrl: url,
			cookies,
			returnTo: url.searchParams.get('returnTo')
		});
		return new Response(null, {
			status: 302,
			headers: {
				Location: authorizationUrl.href,
				'Cache-Control': 'no-store',
				'Referrer-Policy': 'no-referrer'
			}
		});
	} catch (error) {
		const limited = error instanceof ApiError && error.status === 429;
		return ssoErrorHtmlResponse({
			status: error instanceof ApiError ? error.status : 503,
			title: limited
				? 'Too many sign-in attempts · Flavorithm'
				: 'Sign-in unavailable · Flavorithm',
			heading: limited ? 'Too many sign-in attempts' : 'Sign-in unavailable',
			message: limited
				? 'Too many sign-in attempts. Please wait before trying again.'
				: 'Organization sign-in is temporarily unavailable.'
		});
	}
};

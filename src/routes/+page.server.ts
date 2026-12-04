import type { PageServerLoad } from './$types';
import { getAuthMetadata } from '#lib/server/sso.ts';

export const load: PageServerLoad = ({ locals }) => ({
	...getAuthMetadata(locals.authMode),
	capabilities: {
		emailDelivery: Boolean(process.env.RESEND_API_KEY?.trim() && process.env.EMAIL_FROM?.trim()),
		recipeSearch: Boolean(process.env.BRAVE_SEARCH_API_KEY?.trim())
	}
});

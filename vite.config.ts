import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
export default defineConfig(({ command }) => ({
	plugins: [
		tailwindcss(),
		sveltekit({
			adapter: adapter(),
			onwarn(warning, defaultHandler) {
				defaultHandler(warning);
				if (command === 'build' && !warning.filename?.includes('node_modules')) {
					const filename = warning.filename ?? '<unknown>';
					const location = warning.start ? `:${warning.start.line}:${warning.start.column}` : '';
					throw new Error(
						`Svelte compiler warning in ${filename}${location} (${warning.code}): ${warning.message}`
					);
				}
			},
			csp: {
				directives: {
					'script-src': ['self'],
					'style-src': ['self', 'unsafe-inline', 'https://fonts.googleapis.com'],
					'img-src': ['self', 'https:', 'data:'],
					'font-src': ['self', 'https://fonts.gstatic.com'],
					'connect-src': ['self'],
					'worker-src': ['self', 'blob:'],
					'frame-ancestors': ['none'],
					'form-action': ['self'],
					'base-uri': ['self'],
					'object-src': ['none']
				}
			}
		})
	],
	server: { host: '0.0.0.0' }
}));

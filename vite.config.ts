import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

type BundlerWarning = {
	code?: string;
	id?: string;
	loc?: { file?: string; line: number; column: number };
	plugin?: string;
	message: string;
};

type BundlerWarningInput = BundlerWarning | string | (() => BundlerWarning | string);
type BundlerDefaultHandler = (warning: BundlerWarningInput) => void;
type BundlerOnWarn = (warning: BundlerWarning, defaultHandler: BundlerDefaultHandler) => void;

const IGNORED_BUNDLER_WARNING_CODES = new Set([
	'PLUGIN_TIMINGS',
	'CIRCULAR_DEPENDENCY',
	'THIS_IS_UNDEFINED'
]);
const DYNAMIC_IMPORT_WARNING_IGNORE_MESSAGES = ['Unsupported expression', 'statically analyzed'];

type BuildConfigWithRolldown = {
	rolldownOptions?: {
		onwarn?: BundlerOnWarn;
		output?: {
			codeSplitting?: {
				groups?: Array<{ name: string; test: RegExp | string; priority?: number }>;
			};
		};
	};
};

function normalizeBundlerWarning(warning: BundlerWarningInput): BundlerWarning {
	const resolved = typeof warning === 'function' ? warning() : warning;
	return typeof resolved === 'string' ? { message: resolved } : resolved;
}

function isNodeModulesWarning(warning: BundlerWarning): boolean {
	return Boolean(
		warning.id?.includes('node_modules') || warning.loc?.file?.includes('node_modules')
	);
}

function failOnBundlerWarnings(command: 'build' | 'serve'): Plugin {
	return {
		name: 'flavorithm-fail-on-bundler-warnings',
		configResolved(resolved) {
			const wrapped = new Set<object>();
			const targets: BuildConfigWithRolldown[] = [
				resolved.build as BuildConfigWithRolldown,
				...Object.values(resolved.environments ?? {}).map(
					(env) => env.build as BuildConfigWithRolldown
				)
			];

			for (const target of targets) {
				if (!target) continue;
				const rolldownOptions = (target.rolldownOptions ??= {});
				if (wrapped.has(rolldownOptions)) continue;
				wrapped.add(rolldownOptions);

				const existingOnWarn = rolldownOptions.onwarn;
				rolldownOptions.onwarn = (warning, defaultHandler) => {
					const handleWarning: BundlerDefaultHandler = (nextWarning) => {
						defaultHandler(nextWarning);
						if (command !== 'build') return;
						const normalized = normalizeBundlerWarning(nextWarning);
						if (IGNORED_BUNDLER_WARNING_CODES.has(normalized.code ?? '')) return;
						if (
							normalized.plugin === 'rollup-plugin-dynamic-import-variables' &&
							DYNAMIC_IMPORT_WARNING_IGNORE_MESSAGES.some((message) =>
								normalized.message.includes(message)
							)
						)
							return;
						if (isNodeModulesWarning(normalized)) return;
						const id = normalized.id ?? normalized.loc?.file ?? '<unknown>';
						const location = normalized.loc
							? `:${normalized.loc.line}:${normalized.loc.column}`
							: '';
						const code = normalized.code ?? 'WARNING';
						throw new Error(
							`Vite bundler warning in ${id}${location} (${code}): ${normalized.message}`
						);
					};

					if (existingOnWarn) {
						existingOnWarn(warning, handleWarning);
					} else {
						handleWarning(warning);
					}
				};
			}
		}
	};
}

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
		}),
		failOnBundlerWarnings(command)
	],
	build: { chunkSizeWarningLimit: 600 },
	environments: {
		client: {
			build: {
				rolldownOptions: {
					output: {
						codeSplitting: {
							groups: [
								{
									name: 'pantry-view',
									test: /[\\/]src[\\/]lib[\\/]components[\\/]PantryView\.svelte$/
								},
								{
									name: 'shopping-view',
									test: /src[\\/]lib[\\/]components[\\/]ShoppingView\.svelte/,
									priority: 10
								}
							]
						}
					}
				}
			}
		}
	},
	server: { host: '0.0.0.0' }
}));

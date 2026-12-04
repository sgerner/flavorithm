import { realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';

export const CATALOG_URL = 'https://models.dev/api.json';
export const MIN_COMPATIBLE_ENDPOINTS = 10;

const DEFAULT_OUTPUT_URL = new URL(
	'../src/lib/server/compatible-provider-endpoints.ts',
	import.meta.url
);
const DEFAULT_OUTPUT_PATH = fileURLToPath(DEFAULT_OUTPUT_URL);
const PRETTIER_CONFIG_PATH = fileURLToPath(new URL('../.prettierrc.json', import.meta.url));

/**
 * @typedef {[string, string]} CompatibleEndpointEntry
 */

/**
 * @typedef {(input: string | URL | Request, init?: RequestInit) => Promise<Response>} CatalogFetcher
 */

/**
 * @typedef {object} UpdateCompatibleEndpointsOptions
 * @property {CatalogFetcher} [fetcher]
 * @property {string | URL} [outputPath]
 */

/**
 * @typedef {object} UpdateCompatibleEndpointsResult
 * @property {CompatibleEndpointEntry[]} endpoints
 * @property {string} source
 */

/**
 * Validate a models.dev catalog payload and extract sorted `[id, baseUrl]` pairs
 * for safe OpenAI-compatible API-key providers.
 *
 * @param {unknown} catalog
 * @returns {CompatibleEndpointEntry[]}
 */
export function extractCompatibleEndpoints(catalog) {
	if (catalog === null || typeof catalog !== 'object' || Array.isArray(catalog)) {
		throw new Error('Catalog payload must be a JSON object.');
	}

	return Object.entries(catalog)
		.flatMap(
			/** @returns {CompatibleEndpointEntry[]} */ ([id, rawProvider]) => {
				if (
					!/^[a-z0-9-]{1,100}$/.test(id) ||
					Object.hasOwn(Object.prototype, id) ||
					rawProvider === null ||
					typeof rawProvider !== 'object' ||
					Array.isArray(rawProvider)
				) {
					return [];
				}
				const provider = /** @type {Record<string, unknown>} */ (rawProvider);
				if (
					provider.npm !== '@ai-sdk/openai-compatible' ||
					typeof provider.api !== 'string' ||
					!Array.isArray(provider.env) ||
					!provider.env.length ||
					!provider.env.every(
						(/** @type {unknown} */ key) =>
							typeof key === 'string' && /API_KEY|TOKEN|KEY$/.test(key)
					) ||
					/[{}$]/.test(provider.api)
				) {
					return [];
				}
				try {
					const url = new URL(provider.api);
					const hostname = url.hostname.replace(/^\[|\]$/g, '');
					const normalizedPathname = url.pathname.replace(/\/+$/, '');
					if (
						url.protocol !== 'https:' ||
						url.username ||
						url.password ||
						url.port ||
						url.search ||
						url.hash ||
						/[{}$]|%7[bd]/i.test(url.href) ||
						isIP(hostname) !== 0 ||
						!hostname.includes('.') ||
						/\.(local|localhost|internal|test|invalid)\.?$/i.test(hostname) ||
						hostname.endsWith('.') ||
						normalizedPathname.toLowerCase().endsWith('/chat/completions')
					) {
						return [];
					}
					return [[id, `${url.origin}${normalizedPathname}`]];
				} catch {
					return [];
				}
			}
		)
		.sort(([a], [b]) => a.localeCompare(b));
}

/**
 * Serialize sorted `[id, url]` pairs into the TypeScript snapshot module and format with Prettier.
 *
 * @param {ReadonlyArray<readonly [string, string]>} endpoints
 * @returns {Promise<string>}
 */
export async function formatCompatibleEndpointsModule(endpoints) {
	const sortedEndpoints = [...endpoints].sort(([a], [b]) => a.localeCompare(b));
	const entriesSource = sortedEndpoints
		.map(([id, url]) => `\t${JSON.stringify(id)}: ${JSON.stringify(url)}`)
		.join(',\n');
	const rawSource =
		'// Generated from models.dev by npm run catalog:update. Review credential destinations before committing.\n' +
		'export const COMPATIBLE_PROVIDER_ENDPOINTS: Record<string, string> = {\n' +
		(entriesSource ? `${entriesSource}\n` : '') +
		'};\n';
	const prettierConfig = await prettier.resolveConfig(DEFAULT_OUTPUT_PATH, {
		config: PRETTIER_CONFIG_PATH
	});
	if (!prettierConfig) {
		throw new Error(`Failed to resolve Prettier configuration at ${PRETTIER_CONFIG_PATH}.`);
	}
	return prettier.format(rawSource, {
		...prettierConfig,
		filepath: DEFAULT_OUTPUT_PATH
	});
}

/**
 * Refresh the reviewed credential-destination snapshot; runtime catalog data never changes hosts.
 *
 * @param {UpdateCompatibleEndpointsOptions} [options]
 * @returns {Promise<UpdateCompatibleEndpointsResult>}
 */
export async function updateCompatibleProviderEndpoints(options = {}) {
	const { fetcher = fetch, outputPath = DEFAULT_OUTPUT_URL } = options;
	const response = await fetcher(CATALOG_URL, {
		headers: { 'User-Agent': 'Flavorithm/1.0', Accept: 'application/json' },
		redirect: 'error',
		signal: AbortSignal.timeout(15_000)
	});
	if (!response.ok) {
		throw new Error(`Catalog request failed (${response.status}).`);
	}
	const catalog = /** @type {unknown} */ (await response.json());
	const endpoints = extractCompatibleEndpoints(catalog);
	if (endpoints.length < MIN_COMPATIBLE_ENDPOINTS) {
		throw new Error(
			'Catalog returned too few compatible endpoints; refusing to overwrite the snapshot.'
		);
	}
	const source = await formatCompatibleEndpointsModule(endpoints);
	await writeFile(outputPath, source, 'utf8');
	return { endpoints, source };
}

/**
 * @returns {boolean}
 */
function isDirectExecution() {
	const entry = process.argv[1];
	if (!entry) return false;
	const modulePath = fileURLToPath(import.meta.url);
	try {
		return realpathSync(resolve(entry)) === realpathSync(modulePath);
	} catch {
		return resolve(entry) === modulePath;
	}
}

if (isDirectExecution()) {
	const { endpoints } = await updateCompatibleProviderEndpoints();
	console.log(`Updated ${endpoints.length} compatible provider endpoints.`);
}

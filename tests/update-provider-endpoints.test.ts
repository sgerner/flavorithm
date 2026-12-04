import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as prettier from 'prettier';
import {
	CATALOG_URL,
	extractCompatibleEndpoints,
	formatCompatibleEndpointsModule,
	MIN_COMPATIBLE_ENDPOINTS,
	updateCompatibleProviderEndpoints,
	type CatalogFetcher
} from '../scripts/update-provider-endpoints.mjs';
import { COMPATIBLE_PROVIDER_ENDPOINTS } from '../src/lib/server/compatible-provider-endpoints.ts';

const scriptPath = resolve('scripts/update-provider-endpoints.mjs');
const snapshotPath = resolve('src/lib/server/compatible-provider-endpoints.ts');
const prettierConfigPath = resolve('.prettierrc.json');

function makeProvider(
	api: string,
	overrides: {
		npm?: unknown;
		env?: unknown;
	} = {}
) {
	return {
		npm: '@ai-sdk/openai-compatible',
		api,
		env: ['EXAMPLE_API_KEY'],
		...overrides
	};
}

function makeMinimumCatalog(count = MIN_COMPATIBLE_ENDPOINTS): Record<string, unknown> {
	const catalog: Record<string, unknown> = {};
	for (let index = 1; index <= count; index += 1) {
		const id = `provider-${String(index).padStart(2, '0')}`;
		catalog[id] = makeProvider(`https://api.${id}.example.com/v1`);
	}
	return catalog;
}

test('isDirectExecution skips network on import and runs CLI entrypoint on direct invocation', () => {
	const scriptUrl = pathToFileURL(scriptPath).href;
	const importProbe = spawnSync(
		process.execPath,
		[
			'--input-type=module',
			'-e',
			`globalThis.fetch = () => { throw new Error('fetch must not execute on module import'); };
			const mod = await import(${JSON.stringify(scriptUrl)});
			if (
				typeof mod.extractCompatibleEndpoints !== 'function' ||
				typeof mod.formatCompatibleEndpointsModule !== 'function' ||
				typeof mod.updateCompatibleProviderEndpoints !== 'function'
			) {
				throw new Error('Missing expected exports');
			}`
		],
		{ encoding: 'utf8' }
	);

	assert.equal(importProbe.status, 0, importProbe.stderr);
	assert.equal(importProbe.stdout, '');

	const tempDir = mkdtempSync(join(tmpdir(), 'flavorithm-catalog-cli-'));
	const preloadPath = join(tempDir, 'mock-fetch.mjs');
	try {
		writeFileSync(
			preloadPath,
			`globalThis.fetch = async () => new Response('stubbed offline response', { status: 503 });\n`,
			'utf8'
		);
		const cliProbe = spawnSync(
			process.execPath,
			['--import', pathToFileURL(preloadPath).href, scriptPath],
			{ encoding: 'utf8' }
		);
		assert.notEqual(cliProbe.status, 0);
		assert.match(cliProbe.stderr, /Catalog request failed \(503\)/);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
});

test('generated module matches checked-in snapshot and passes Prettier checks outside repo root', async () => {
	const checkedInSnapshot = readFileSync(snapshotPath, 'utf8');
	const reversedEntries = Object.entries(COMPATIBLE_PROVIDER_ENDPOINTS).reverse();
	assert.equal(reversedEntries.length, 180);

	const syntheticCatalog = Object.fromEntries(
		reversedEntries.map(([id, url], index) => [
			id,
			makeProvider(index % 2 === 0 ? `${url}/` : url, {
				env: index % 3 === 0 ? ['PROVIDER_TOKEN'] : ['PROVIDER_API_KEY']
			})
		])
	);

	const tempDir = mkdtempSync(join(tmpdir(), 'flavorithm-catalog-update-'));
	const tempOutputPath = join(tempDir, 'compatible-provider-endpoints.ts');
	try {
		let observedUrl = '';
		let observedInit: RequestInit | undefined;
		const fetcher: CatalogFetcher = async (input, init) => {
			observedUrl = String(input);
			observedInit = init;
			return Response.json(syntheticCatalog);
		};

		const result = await updateCompatibleProviderEndpoints({
			fetcher,
			outputPath: tempOutputPath
		});

		assert.equal(observedUrl, CATALOG_URL);
		assert.equal(observedInit?.redirect, 'error');
		assert.equal(new Headers(observedInit?.headers).get('accept'), 'application/json');
		assert.equal(new Headers(observedInit?.headers).get('user-agent'), 'Flavorithm/1.0');
		assert.ok(observedInit?.signal instanceof AbortSignal);

		const written = readFileSync(tempOutputPath, 'utf8');
		assert.equal(result.endpoints.length, 180);
		assert.equal(result.source, checkedInSnapshot);
		assert.equal(written, checkedInSnapshot);

		const prettierConfig = await prettier.resolveConfig(snapshotPath, {
			config: prettierConfigPath
		});
		assert.ok(prettierConfig);
		assert.equal(
			await prettier.check(written, { ...prettierConfig, filepath: snapshotPath }),
			true
		);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
});

test('extractCompatibleEndpoints enforces provider ID, npm adapter, env key, and URL security filters', () => {
	const catalog: Record<string, unknown> = {
		'valid-api-key': makeProvider('https://api.valid-one.example.com/v1', {
			env: ['VALID_API_KEY']
		}),
		'valid-token': makeProvider('https://api.valid-two.example.com/openai', {
			env: ['ACCESS_TOKEN_NAME']
		}),
		validkey: makeProvider('https://api.valid-three.example.com', {
			env: ['SERVICE_KEY']
		}),
		UpperCase: makeProvider('https://api.uppercase.example.com/v1'),
		under_score: makeProvider('https://api.underscore.example.com/v1'),
		['a'.repeat(101)]: makeProvider('https://api.too-long.example.com/v1'),
		constructor: makeProvider('https://api.proto.example.com/v1'),
		toString: makeProvider('https://api.tostring.example.com/v1'),
		'null-provider': null,
		'primitive-provider': 'https://api.primitive.example.com/v1',
		'array-provider': [makeProvider('https://api.array.example.com/v1')],
		'wrong-npm': makeProvider('https://api.wrong-npm.example.com/v1', {
			npm: '@ai-sdk/openai'
		}),
		'empty-env': makeProvider('https://api.empty-env.example.com/v1', {
			env: []
		}),
		'mixed-env': makeProvider('https://api.mixed-env.example.com/v1', {
			env: ['AZURE_RESOURCE_NAME', 'AZURE_API_KEY']
		}),
		'non-string-env': makeProvider('https://api.non-string-env.example.com/v1', {
			env: [123]
		}),
		'http-scheme': makeProvider('http://api.insecure.example.com/v1'),
		'url-username': makeProvider('https://user@api.credentials.example.com/v1'),
		'url-password': makeProvider('https://user:pass@api.credentials.example.com/v1'),
		'custom-port': makeProvider('https://api.port.example.com:8443/v1'),
		'query-string': makeProvider('https://api.query.example.com/v1?version=2'),
		'hash-fragment': makeProvider('https://api.hash.example.com/v1#section'),
		'brace-template': makeProvider('https://api.template.example.com/{tenant}/v1'),
		'encoded-brace-template': makeProvider('https://api.template.example.com/%7Btenant%7D/v1'),
		'dollar-template': makeProvider('https://api.template.example.com/$TENANT/v1'),
		'ipv4-host': makeProvider('https://1.1.1.1/v1'),
		'ipv6-host': makeProvider('https://[2606:4700:4700::1111]/v1'),
		'single-label-host': makeProvider('https://intranet/v1'),
		'trailing-dot-host': makeProvider('https://api.example.com./v1'),
		'local-tld': makeProvider('https://llm.home.local/v1'),
		'localhost-tld': makeProvider('https://llm.dev.localhost/v1'),
		'internal-tld': makeProvider('https://llm.corp.internal/v1'),
		'test-tld': makeProvider('https://llm.staging.TEST/v1'),
		'invalid-tld': makeProvider('https://llm.domain.invalid/v1'),
		'unparseable-url': makeProvider('not a valid url')
	};

	assert.deepEqual(extractCompatibleEndpoints(catalog), [
		['valid-api-key', 'https://api.valid-one.example.com/v1'],
		['valid-token', 'https://api.valid-two.example.com/openai'],
		['validkey', 'https://api.valid-three.example.com']
	]);
});

test('extractCompatibleEndpoints strips multiple trailing slashes before rejecting /chat/completions', () => {
	const catalog: Record<string, unknown> = {
		'single-slash': makeProvider('https://api.single.example.com/v1/'),
		'double-slash': makeProvider('https://api.double.example.com/v1//'),
		'many-slashes': makeProvider('https://api.many.example.com/openai////'),
		'root-slashes': makeProvider('https://api.root.example.com///'),
		'direct-completions': makeProvider('https://api.bad.example.com/chat/completions'),
		'slash-completions': makeProvider('https://api.bad.example.com/chat/completions/'),
		'v1-slash-completions': makeProvider('https://api.bad.example.com/v1/chat/completions///'),
		'mixed-case-completions': makeProvider('https://api.bad.example.com/v1/Chat/Completions/')
	};

	assert.deepEqual(extractCompatibleEndpoints(catalog), [
		['double-slash', 'https://api.double.example.com/v1'],
		['many-slashes', 'https://api.many.example.com/openai'],
		['root-slashes', 'https://api.root.example.com'],
		['single-slash', 'https://api.single.example.com/v1']
	]);
});

test('numeric provider IDs preserve localeCompare order instead of JS array-index order', async () => {
	const catalog: Record<string, unknown> = {
		abacus: makeProvider('https://routellm.abacus.ai/v1'),
		'302ai': makeProvider('https://api.302.ai/v1'),
		'302': makeProvider('https://numeric-302.example.com/v1'),
		'2': makeProvider('https://two.example.com/v1'),
		'10': makeProvider('https://ten.example.com/v1'),
		'01': makeProvider('https://zero-one.example.com/v1')
	};

	const endpoints = extractCompatibleEndpoints(catalog);
	const expectedOrder = ['01', '10', '2', '302', '302ai', 'abacus'].sort((a, b) =>
		a.localeCompare(b)
	);
	assert.deepEqual(
		endpoints.map(([id]) => id),
		expectedOrder
	);
	assert.notDeepEqual(
		Object.keys(Object.fromEntries(endpoints)),
		expectedOrder,
		'Object.fromEntries reorders integer keys like 2, 10, and 302 ahead of 01'
	);

	const formatted = await formatCompatibleEndpointsModule([...endpoints].reverse());
	const keyMatches = Array.from(
		formatted.matchAll(/^\t(?:'([^']+)'|([a-zA-Z_$][a-zA-Z0-9_$]*)):/gm),
		(match) => match[1] ?? match[2]
	);
	assert.deepEqual(keyMatches, expectedOrder);

	const prettierConfig = await prettier.resolveConfig(snapshotPath, {
		config: prettierConfigPath
	});
	assert.ok(prettierConfig);
	assert.equal(
		await prettier.check(formatted, { ...prettierConfig, filepath: snapshotPath }),
		true
	);
});

test('rejects invalid payloads, HTTP errors, and undersized catalogs without overwriting outputPath', async () => {
	for (const invalidPayload of [
		null,
		undefined,
		[],
		Array.from({ length: 12 }, () => makeProvider('https://api.array-item.example.com/v1')),
		'https://api.string.example.com/v1',
		42,
		true
	]) {
		assert.throws(
			() => extractCompatibleEndpoints(invalidPayload),
			/Catalog payload must be a JSON object/
		);
	}

	const tempDir = mkdtempSync(join(tmpdir(), 'flavorithm-catalog-guard-'));
	const guardedPath = join(tempDir, 'compatible-provider-endpoints.ts');
	const sentinelContent = '// sentinel snapshot content\n';
	writeFileSync(guardedPath, sentinelContent, 'utf8');

	try {
		const failureFetchers: Array<{ fetcher: CatalogFetcher; pattern: RegExp }> = [
			{
				fetcher: async () => new Response('upstream unavailable', { status: 503 }),
				pattern: /Catalog request failed \(503\)/
			},
			{
				fetcher: async () =>
					new Response('{not-json', {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					}),
				pattern: /SyntaxError|JSON/i
			},
			{
				fetcher: async () => Response.json(null),
				pattern: /Catalog payload must be a JSON object/
			},
			{
				fetcher: async () =>
					Response.json(
						Array.from({ length: 12 }, (_, index) =>
							makeProvider(`https://api.item-${index}.example.com/v1`)
						)
					),
				pattern: /Catalog payload must be a JSON object/
			},
			{
				fetcher: async () => Response.json('unexpected string payload'),
				pattern: /Catalog payload must be a JSON object/
			},
			{
				fetcher: async () => Response.json(makeMinimumCatalog(0)),
				pattern: /too few compatible endpoints/
			},
			{
				fetcher: async () => Response.json(makeMinimumCatalog(MIN_COMPATIBLE_ENDPOINTS - 1)),
				pattern: /too few compatible endpoints/
			}
		];

		for (const { fetcher, pattern } of failureFetchers) {
			await assert.rejects(
				updateCompatibleProviderEndpoints({ fetcher, outputPath: guardedPath }),
				pattern
			);
			assert.equal(readFileSync(guardedPath, 'utf8'), sentinelContent);
		}

		const validResult = await updateCompatibleProviderEndpoints({
			fetcher: async () => Response.json(makeMinimumCatalog(MIN_COMPATIBLE_ENDPOINTS)),
			outputPath: guardedPath
		});
		assert.equal(validResult.endpoints.length, MIN_COMPATIBLE_ENDPOINTS);
		assert.equal(readFileSync(guardedPath, 'utf8'), validResult.source);
		assert.notEqual(validResult.source, sentinelContent);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
});

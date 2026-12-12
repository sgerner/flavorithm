import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { render } from 'svelte/server';
import {
	buildManagedLoginUrl,
	clearSessionImportClip,
	PENDING_IMPORT_CLIP_SESSION_KEY,
	PENDING_IMPORT_CLIP_TTL_MS,
	persistSessionImportClip,
	readSessionImportClip,
	resolveInitialImportClip
} from '#lib/client-workflows.ts';
import {
	buildImportBookmarkletHref,
	emptyImportSession,
	MAX_IMPORT_TEXT_LENGTH,
	parseIncomingImportParams,
	replaceImportSessionWithUrl,
	type ImportSession
} from '#lib/import-session.ts';
import { parseStructuredRecipeText } from '#lib/recipe-scraper.ts';
import {
	compileSvelteClientScript,
	compileSvelteServer,
	createPageModulePreset,
	injectScriptHook,
	loadSvelteClientComponent,
	loadSvelteServerComponent,
	makeMemoryStorage,
	readRepoFile,
	svelteClient
} from './helpers/svelte-vm-registry.ts';

test('manifest.webmanifest declares a GET share_target at / with title, text, and url params', () => {
	const manifest = JSON.parse(readRepoFile('static/manifest.webmanifest')) as {
		share_target?: {
			action?: string;
			method?: string;
			enctype?: string;
			params?: Record<string, string>;
		};
	};
	assert.deepEqual(manifest.share_target, {
		action: '/',
		method: 'GET',
		enctype: 'application/x-www-form-urlencoded',
		params: {
			title: 'title',
			text: 'text',
			url: 'url'
		}
	});
});

test('parseIncomingImportParams normalizes all 5 share-target and bookmarklet payload shapes', () => {
	// 1. Direct url + title drops browser tab title when URL is present
	assert.deepEqual(
		parseIncomingImportParams(
			new URLSearchParams('url=https%3A%2F%2Fexample.com%2Frecipe&title=Pasta')
		),
		{
			url: 'https://example.com/recipe',
			text: ''
		}
	);

	// 2. Embedded link in text retains surrounding notes
	assert.deepEqual(
		parseIncomingImportParams(
			new URLSearchParams('text=Check%20this%20out%20https%3A%2F%2Fexample.com%2Fchili')
		),
		{
			url: 'https://example.com/chili',
			text: 'Check this out'
		}
	);

	// 3. Mealie-compatible recipe_import_url drops title when URL is present
	assert.deepEqual(
		parseIncomingImportParams(
			new URLSearchParams('recipe_import_url=https%3A%2F%2Fexample.com%2Fsoup&title=Tomato+Soup')
		),
		{
			url: 'https://example.com/soup',
			text: ''
		}
	);

	// 4. Short import query param
	assert.deepEqual(
		parseIncomingImportParams(new URLSearchParams('import=https%3A%2F%2Fexample.com%2Ftacos')),
		{
			url: 'https://example.com/tacos',
			text: ''
		}
	);

	// 5. Structured recipe text without URL parses locally without AI (including title-only/title+text shares)
	const structuredText = [
		'Garlic Butter Pasta',
		'Ingredients:',
		'- 8 oz spaghetti',
		'- 2 tbsp butter',
		'- 3 cloves garlic',
		'Instructions:',
		'1. Boil spaghetti until al dente.',
		'2. Toss with melted butter and sautéed garlic.'
	].join('\n');
	const parsedStructured = parseIncomingImportParams(new URLSearchParams({ text: structuredText }));
	assert.deepEqual(parsedStructured, {
		url: '',
		text: structuredText
	});
	const localDraft = parseStructuredRecipeText(parsedStructured!.text);
	assert.ok(localDraft);
	assert.equal(localDraft.recipe.title, 'Garlic Butter Pasta');

	const parsedTitleAndText = parseIncomingImportParams(
		new URLSearchParams({
			title: 'Garlic Butter Pasta',
			text: [
				'Ingredients:',
				'- 8 oz spaghetti',
				'- 2 tbsp butter',
				'Instructions:',
				'1. Boil spaghetti and toss with butter.'
			].join('\n')
		})
	);
	assert.deepEqual(parsedTitleAndText, {
		url: '',
		text: [
			'Garlic Butter Pasta',
			'Ingredients:',
			'- 8 oz spaghetti',
			'- 2 tbsp butter',
			'Instructions:',
			'1. Boil spaghetti and toss with butter.'
		].join('\n')
	});
	assert.deepEqual(parseIncomingImportParams(new URLSearchParams({ title: 'Grandma Chili' })), {
		url: '',
		text: 'Grandma Chili'
	});

	// Preserves explicit user notes from text alongside a URL while dropping separate title param
	assert.deepEqual(
		parseIncomingImportParams(
			new URLSearchParams({
				url: 'https://example.com/chili',
				title: 'Best Chili',
				text: 'Best Chili https://example.com/chili'
			})
		),
		{
			url: 'https://example.com/chili',
			text: 'Best Chili'
		}
	);
	assert.deepEqual(
		parseIncomingImportParams(
			new URLSearchParams({
				url: 'https://example.com/chili',
				title: 'Browser Tab Title',
				text: 'Double the garlic'
			})
		),
		{
			url: 'https://example.com/chili',
			text: 'Double the garlic'
		}
	);

	// Rejects unsafe schemes (including inside text=) and caps notes to 20,000 characters
	assert.equal(parseIncomingImportParams(new URLSearchParams('url=javascript%3Aalert(1)')), null);
	assert.equal(
		parseIncomingImportParams(new URLSearchParams('import=file%3A%2F%2F%2Fetc%2Fpasswd')),
		null
	);
	assert.equal(parseIncomingImportParams(new URLSearchParams('text=javascript%3Aalert(1)')), null);
	assert.equal(
		parseIncomingImportParams(new URLSearchParams('text=Try+javascript%3Aalert(1)')),
		null
	);
	assert.equal(
		parseIncomingImportParams(new URLSearchParams('text=data%3Atext%2Fhtml%2Chi')),
		null
	);
	assert.equal(
		parseIncomingImportParams(new URLSearchParams('text=file%3A%2F%2F%2Fetc%2Fpasswd')),
		null
	);
	assert.deepEqual(
		parseIncomingImportParams(
			new URLSearchParams({ text: 'Bake at 350F 10:30 to 11:00\nPrep: 15 min' })
		),
		{
			url: '',
			text: 'Bake at 350F 10:30 to 11:00\nPrep: 15 min'
		}
	);
	const longNotes = 'a'.repeat(MAX_IMPORT_TEXT_LENGTH + 500);
	const capped = parseIncomingImportParams(new URLSearchParams({ text: longNotes }));
	assert.equal(capped?.text.length, MAX_IMPORT_TEXT_LENGTH);
});

test('replaceImportSessionWithUrl supports incoming notes/text and preserves undo rollback', () => {
	const existing: ImportSession = {
		...emptyImportSession(),
		url: 'https://example.com/old-recipe',
		text: 'Existing notes'
	};
	const replaced = replaceImportSessionWithUrl(existing, 'https://example.com/new-recipe', {
		owner: 'u1:h1',
		text: 'Shared pasta note'
	});
	assert.equal(replaced.session.url, 'https://example.com/new-recipe');
	assert.equal(replaced.session.text, 'Shared pasta note');
	assert.ok(replaced.previous);
	assert.equal(replaced.previous.url, 'https://example.com/old-recipe');
	assert.equal(replaced.previous.text, 'Existing notes');

	const rolledBack = replaced.rollback(replaced.session, { currentOwner: 'u1:h1' });
	assert.equal(rolledBack.ok, true);
	if (rolledBack.ok) {
		assert.equal(rolledBack.session.url, 'https://example.com/old-recipe');
		assert.equal(rolledBack.session.text, 'Existing notes');
	}

	// Identical incoming clip does not create a redundant undo snapshot
	const identical = replaceImportSessionWithUrl(
		replaced.session,
		'https://example.com/new-recipe',
		{ owner: 'u1:h1', text: 'Shared pasta note' }
	);
	assert.equal(identical.previous, null);
});

test('buildImportBookmarkletHref builds a safe origin-scoped clipper and rejects non-http origins', () => {
	const href = buildImportBookmarkletHref('https://kitchen.example.test/recipes?foo=bar#top');
	assert.match(href, /^javascript:\(\(\)=>\{/);
	assert.ok(href.includes('"https://kitchen.example.test/"'));
	assert.ok(href.includes('u.searchParams.set("url",location.href)'));
	assert.ok(!href.includes('document.title'));
	assert.ok(!href.includes('"title"'));
	assert.ok(!href.includes('foo=bar'));

	assert.equal(buildImportBookmarkletHref(''), '');
	assert.equal(buildImportBookmarkletHref('not-a-url'), '');
	assert.equal(buildImportBookmarkletHref('javascript:alert(1)'), '');
	assert.equal(buildImportBookmarkletHref('data:text/html,hi'), '');

	// Executing the bookmarklet opens a new tab with only url param without double-navigating the source tab
	const expectedClipperTarget =
		'https://kitchen.example.test/?url=https%3A%2F%2Frecipes.example.com%2Fpasta';
	const scriptBody = href.slice('javascript:'.length);
	const openedCalls: Array<{ url: string; target: string; args: unknown[] }> = [];
	const assignedCalls: string[] = [];
	const openedHandle = { opener: 'https://recipes.example.com' as unknown };
	runInNewContext(scriptBody, {
		URL,
		location: {
			href: 'https://recipes.example.com/pasta',
			assign: (nextUrl: string) => assignedCalls.push(nextUrl)
		},
		document: { title: 'Garlic Pasta' },
		window: {
			open: (nextUrl: string, target: string, ...rest: unknown[]) => {
				openedCalls.push({ url: nextUrl, target, args: rest });
				return openedHandle;
			}
		}
	});
	assert.equal(openedCalls.length, 1);
	assert.equal(openedCalls[0].url, expectedClipperTarget);
	assert.equal(openedCalls[0].target, '_blank');
	assert.deepEqual(openedCalls[0].args, []);
	assert.equal(openedHandle.opener, null);
	assert.deepEqual(assignedCalls, []);

	// Even if clearing w.opener throws, source tab still stays on the recipe page
	const throwingHandle = Object.defineProperty({}, 'opener', {
		set() {
			throw new Error('cross-origin');
		}
	});
	const assignedOnThrow: string[] = [];
	runInNewContext(scriptBody, {
		URL,
		location: {
			href: 'https://recipes.example.com/pasta',
			assign: (nextUrl: string) => assignedOnThrow.push(nextUrl)
		},
		document: { title: 'Garlic Pasta' },
		window: {
			open: () => throwingHandle
		}
	});
	assert.deepEqual(assignedOnThrow, []);

	// When popup is blocked (window.open returns null), falls back to location.assign
	const fallbackAssigned: string[] = [];
	runInNewContext(scriptBody, {
		URL,
		location: {
			href: 'https://recipes.example.com/pasta',
			assign: (nextUrl: string) => fallbackAssigned.push(nextUrl)
		},
		document: { title: 'Garlic Pasta' },
		window: {
			open: () => null
		}
	});
	assert.deepEqual(fallbackAssigned, [expectedClipperTarget]);
});

test('sessionStorage import clip continuation and buildManagedLoginUrl preserve clips safely', () => {
	const sessionStorage = makeMemoryStorage();
	assert.equal(readSessionImportClip(sessionStorage), null);

	const resolved = resolveInitialImportClip({
		searchParams: new URLSearchParams('url=https%3A%2F%2Fexample.com%2Frecipe&title=Pasta'),
		sessionStorage
	});
	assert.equal(resolved.fromQuery, true);
	assert.equal(resolved.hadQueryParams, true);
	assert.deepEqual(resolved.clip, { url: 'https://example.com/recipe', text: '' });
	assert.ok(sessionStorage.getItem(PENDING_IMPORT_CLIP_SESSION_KEY));

	// Subsequent mount after query stripping reads from sessionStorage
	const resumed = resolveInitialImportClip({
		searchParams: new URLSearchParams(),
		sessionStorage
	});
	assert.equal(resumed.fromQuery, false);
	assert.equal(resumed.hadQueryParams, false);
	assert.deepEqual(resumed.clip, { url: 'https://example.com/recipe', text: '' });

	clearSessionImportClip(sessionStorage);
	assert.equal(readSessionImportClip(sessionStorage), null);

	// Rejects empty clip
	assert.equal(persistSessionImportClip(sessionStorage, { url: '', text: '' }), false);

	// Persists savedAt timestamp and expires clips older than 15 minutes, removing stale keys
	const baseNow = 1_700_000_000_000;
	assert.equal(
		persistSessionImportClip(
			sessionStorage,
			{ url: 'https://example.com/fresh', text: 'Fresh pasta' },
			baseNow
		),
		true
	);
	const rawStored = JSON.parse(sessionStorage.getItem(PENDING_IMPORT_CLIP_SESSION_KEY) ?? '{}') as {
		url?: string;
		text?: string;
		savedAt?: number;
	};
	assert.equal(rawStored.savedAt, baseNow);
	assert.deepEqual(readSessionImportClip(sessionStorage, baseNow + PENDING_IMPORT_CLIP_TTL_MS), {
		url: 'https://example.com/fresh',
		text: 'Fresh pasta'
	});
	assert.equal(
		readSessionImportClip(sessionStorage, baseNow + PENDING_IMPORT_CLIP_TTL_MS + 1),
		null
	);
	assert.equal(
		sessionStorage.getItem(PENDING_IMPORT_CLIP_SESSION_KEY),
		null,
		'expired clip should be removed from sessionStorage'
	);

	// Rejects and clears legacy entries missing savedAt
	sessionStorage.setItem(
		PENDING_IMPORT_CLIP_SESSION_KEY,
		JSON.stringify({ url: 'https://example.com/legacy', text: 'Legacy' })
	);
	assert.equal(readSessionImportClip(sessionStorage, baseNow), null);
	assert.equal(sessionStorage.getItem(PENDING_IMPORT_CLIP_SESSION_KEY), null);

	// buildManagedLoginUrl preserves /auth/login at root / and passes returnTo for non-root paths
	assert.equal(buildManagedLoginUrl('/auth/login', 'https://kitchen.example.test/'), '/auth/login');
	assert.equal(
		buildManagedLoginUrl('/auth/login', 'https://kitchen.example.test/recipes?tab=saved#top'),
		'/auth/login?returnTo=%2Frecipes%3Ftab%3Dsaved%23top'
	);
	assert.equal(
		buildManagedLoginUrl('/auth/login?returnTo=%2Fpantry', 'https://kitchen.example.test/other'),
		'/auth/login?returnTo=%2Fpantry'
	);
});

test('RecipeImport.svelte renders Clip from your browser footer with draggable bookmarklet and copy button', () => {
	const recipeImportJs = compileSvelteServer(
		readRepoFile('src/lib/components/RecipeImport.svelte'),
		'src/lib/components/RecipeImport.svelte'
	);
	const RecipeImport = loadSvelteServerComponent(
		recipeImportJs,
		{
			...createPageModulePreset(),
			'#lib/components/SearchPicker.svelte': { __esModule: true, default: () => {} },
			'./FormField.svelte': { __esModule: true, default: () => {} }
		},
		{},
		'RecipeImport.svelte SSR'
	);
	const rendered = render(RecipeImport, {
		props: {
			session: emptyImportSession(),
			capture: async () => null,
			save: () => {},
			dictate: () => {},
			bookmarkletOrigin: 'https://kitchen.example.test'
		}
	});
	assert.match(rendered.body, /Clip from your browser/);
	assert.match(rendered.body, /Save to Flavorithm/);
	assert.match(rendered.body, /Copy bookmarklet/);
	assert.match(rendered.body, /draggable="true"/);
	assert.match(rendered.body, /href="javascript:/);
	assert.match(rendered.body, /kitchen\.example\.test/);
});

test('RecipeImport.svelte cancels in-page bookmarklet navigation and copies bookmarklet text', async () => {
	const copied: string[] = [];
	const hookedSource = injectScriptHook(
		readRepoFile('src/lib/components/RecipeImport.svelte'),
		`globalThis.__recipeImportHook = {
			handleBookmarkletClick,
			copyBookmarklet,
			getBookmarkletHref: () => bookmarkletHref,
			getBookmarkletStatus: () => bookmarkletStatus,
			getBookmarkletCopied: () => bookmarkletCopied,
			clearSource,
			discardDraft,
			requestClose,
			confirmClose,
			requestOpenSavedRecipe,
			getConfirmingAction: () => confirmingAction
		};`,
		'src/lib/components/RecipeImport.svelte'
	);

	let capturedSandbox: Record<string, unknown> = {};
	const sessionStorage = makeMemoryStorage();
	const componentJs = compileSvelteClientScript(
		hookedSource,
		'src/lib/components/RecipeImport.svelte'
	);
	const Component = loadSvelteClientComponent(componentJs, {
		allowlist: {
			...createPageModulePreset(),
			'#lib/components/SearchPicker.svelte': { __esModule: true, default: () => {} },
			'./FormField.svelte': { __esModule: true, default: () => {} }
		},
		globals: {
			window: {
				location: { origin: 'https://kitchen.example.test' },
				sessionStorage
			},
			navigator: {
				clipboard: {
					writeText: async (value: string) => {
						copied.push(value);
					}
				}
			}
		},
		onSandbox: (sandbox) => {
			capturedSandbox = sandbox;
		},
		label: 'RecipeImport.svelte client'
	});

	const dispose = svelteClient.effect_root(() => {
		Component(null, {
			session: emptyImportSession(),
			capture: async () => null,
			save: () => {},
			dictate: () => {}
		});
	});
	const activeHook = capturedSandbox.__recipeImportHook as
		| {
				handleBookmarkletClick: (event: MouseEvent) => void;
				copyBookmarklet: (fromLinkClick?: boolean) => Promise<void>;
				getBookmarkletHref: () => string;
				getBookmarkletStatus: () => string;
				getBookmarkletCopied: () => boolean;
				clearSource: () => void;
				discardDraft: () => void;
				requestClose: () => Promise<void>;
				confirmClose: () => void;
				requestOpenSavedRecipe: (recipeId: string) => Promise<void>;
				getConfirmingAction: () => string | null;
		  }
		| undefined;

	try {
		assert.ok(activeHook);
		assert.equal(
			activeHook.getBookmarkletHref(),
			buildImportBookmarkletHref('https://kitchen.example.test')
		);

		let prevented = false;
		activeHook.handleBookmarkletClick({
			preventDefault: () => {
				prevented = true;
			}
		} as unknown as MouseEvent);
		await new Promise((resolve) => setTimeout(resolve, 0));

		assert.equal(prevented, true, 'clicking bookmarklet anchor in-page must call preventDefault()');
		assert.equal(copied.length, 1);
		assert.equal(copied[0], activeHook.getBookmarkletHref());
		assert.equal(activeHook.getBookmarkletCopied(), true);
		assert.match(activeHook.getBookmarkletStatus(), /Bookmarklet copied/);

		// clearSource, discardDraft, requestClose (clean), and confirmClose clear any stored sessionStorage clip
		for (const action of ['clearSource', 'discardDraft', 'requestClose', 'confirmClose'] as const) {
			persistSessionImportClip(sessionStorage, {
				url: 'https://example.com/shared-clip',
				text: ''
			});
			assert.ok(readSessionImportClip(sessionStorage));
			await activeHook[action]();
			assert.equal(
				readSessionImportClip(sessionStorage),
				null,
				`${action} should clear pending sessionStorage import clip`
			);
		}

		// When onclearclip is supplied (as in +page.svelte), clearSource/discardDraft/requestClose/confirmClose delegate to it
		let onclearclipCalls = 0;
		let closeCalls = 0;
		const disposeWithCallback = svelteClient.effect_root(() => {
			Component(null, {
				session: emptyImportSession(),
				capture: async () => null,
				save: () => {},
				dictate: () => {},
				close: () => {
					closeCalls += 1;
				},
				onclearclip: () => {
					onclearclipCalls += 1;
				}
			});
		});
		try {
			const hookWithCallback = capturedSandbox.__recipeImportHook as NonNullable<typeof activeHook>;
			hookWithCallback.clearSource();
			hookWithCallback.discardDraft();
			await hookWithCallback.requestClose();
			hookWithCallback.confirmClose();
			assert.equal(onclearclipCalls, 4);
			assert.equal(closeCalls, 2);
		} finally {
			disposeWithCallback();
		}

		// Clean clipped URL opens saved duplicate in one click without discard banner; typed notes still trigger discard banner
		const openedSavedIds: string[] = [];
		const cleanClipSession: ImportSession = {
			...emptyImportSession(),
			url: 'https://example.com/saved-pasta',
			text: ''
		};
		const disposeCleanDuplicate = svelteClient.effect_root(() => {
			Component(null, {
				session: cleanClipSession,
				capture: async () => null,
				save: () => {},
				dictate: () => {},
				openSavedRecipe: (recipeId: string) => {
					openedSavedIds.push(recipeId);
				}
			});
		});
		try {
			const hookCleanDuplicate = capturedSandbox.__recipeImportHook as NonNullable<
				typeof activeHook
			>;
			await hookCleanDuplicate.requestOpenSavedRecipe('saved-recipe-1');
			assert.deepEqual(openedSavedIds, ['saved-recipe-1']);
			assert.equal(hookCleanDuplicate.getConfirmingAction(), null);
		} finally {
			disposeCleanDuplicate();
		}

		const notedSession: ImportSession = {
			...emptyImportSession(),
			url: 'https://example.com/saved-pasta',
			text: 'Add extra basil'
		};
		const disposeNotedDuplicate = svelteClient.effect_root(() => {
			Component(null, {
				session: notedSession,
				capture: async () => null,
				save: () => {},
				dictate: () => {},
				openSavedRecipe: (recipeId: string) => {
					openedSavedIds.push(recipeId);
				}
			});
		});
		try {
			const hookNotedDuplicate = capturedSandbox.__recipeImportHook as NonNullable<
				typeof activeHook
			>;
			await hookNotedDuplicate.requestOpenSavedRecipe('saved-recipe-2');
			assert.deepEqual(openedSavedIds, ['saved-recipe-1']);
			assert.equal(hookNotedDuplicate.getConfirmingAction(), 'open-saved');
		} finally {
			disposeNotedDuplicate();
		}
	} finally {
		dispose();
	}
});

test('+page.svelte strips incoming share params, preserves pending clip across guest local sign-in and OIDC redirect, and clears on logout', async () => {
	const rawPageSource = readRepoFile('src/routes/+page.svelte');
	const hydrateRequestAnchor = "\t\trequest('/api/auth?hydrate=1')";
	assert.ok(
		rawPageSource.includes(hydrateRequestAnchor),
		'expected hydration auth request anchor in +page.svelte'
	);
	const pageSourceWithResumeHook = rawPageSource.replace(
		hydrateRequestAnchor,
		`\t\tglobalThis.__resumePendingImportClipAfterHydration = resumePendingImportClipAfterHydration;\n${hydrateRequestAnchor}`
	);
	const hookedPageSource = injectScriptHook(
		pageSourceWithResumeHook,
		`globalThis.__shareTargetPageApi = {
			getModal: () => modal,
			getImportSession: () => importSession,
			setImportSession: (next: ImportSession) => {
				importSession = next;
			},
			getAutoStartImport: () => autoStartImport,
			setResumeDialog: (next: typeof resumeDialog) => {
				resumeDialog = next;
			},
			setCredentials: (nextEmail: string, nextPassword: string) => {
				authMode = 'login';
				email = nextEmail;
				password = nextPassword;
			},
			openAuthentication,
			captureImport,
			saveImportedRecipe,
			authenticate,
			logout,
			closeDialog,
			openSavedRecipe,
			getFirstRecipeId: () => kitchen.recipes[0]?.id ?? null,
			applyIncomingImportClip,
			triggerUndo: () => statusStore.state.toast?.undo?.()
		};`,
		'src/routes/+page.svelte'
	);
	const pageJs = compileSvelteClientScript(hookedPageSource, 'src/routes/+page.svelte');

	const mountPage = (options: {
		href: string;
		authMode: 'local' | 'oidc' | 'proxy';
		sessionStorage: ReturnType<typeof makeMemoryStorage>;
		fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
	}) => {
		const replacedUrls: string[] = [];
		const assignedUrls: string[] = [];
		let reloadCalls = 0;
		let onMountCb: (() => void) | null = null;
		let capturedSandbox: Record<string, unknown> = {};

		const localStorage = makeMemoryStorage();
		const win = {
			location: {
				href: options.href,
				origin: new URL(options.href).origin,
				assign: (url: string) => assignedUrls.push(url),
				reload: () => {
					reloadCalls += 1;
				}
			},
			history: {
				replaceState: (_state: unknown, _title: string, url: string) => {
					replacedUrls.push(url);
					win.location.href = new URL(url, win.location.origin).href;
				}
			},
			localStorage,
			sessionStorage: options.sessionStorage,
			addEventListener: () => {},
			removeEventListener: () => {},
			matchMedia: () => ({
				matches: false,
				addEventListener: () => {},
				removeEventListener: () => {}
			}),
			scrollTo: () => {},
			setTimeout: () => 0,
			clearTimeout: () => {},
			setInterval: () => 0,
			clearInterval: () => {}
		};

		const PageComponent = loadSvelteClientComponent(pageJs, {
			allowlist: {
				...createPageModulePreset(),
				svelte: {
					onMount: (cb: () => void) => {
						onMountCb = cb;
					},
					onDestroy: () => {},
					tick: () => Promise.resolve(),
					untrack: <T>(fn: () => T) => fn()
				}
			},
			globals: {
				window: win,
				localStorage,
				sessionStorage: options.sessionStorage,
				navigator: { onLine: true },
				document: {
					documentElement: {
						setAttribute: () => {},
						dataset: {},
						classList: { toggle: () => {}, add: () => {}, remove: () => {} }
					},
					body: {
						classList: { toggle: () => {}, add: () => {}, remove: () => {} }
					},
					visibilityState: 'visible',
					addEventListener: () => {},
					removeEventListener: () => {},
					activeElement: null
				},
				setTimeout: () => 0,
				clearTimeout: () => {},
				setInterval: () => 0,
				clearInterval: () => {},
				fetch: options.fetchImpl
			},
			onSandbox: (sandbox) => {
				capturedSandbox = sandbox;
			},
			label: '+page.svelte share target'
		});

		const dispose = svelteClient.effect_root(() => {
			PageComponent(null, {
				data: {
					authMode: options.authMode,
					loginUrl: options.authMode === 'oidc' ? '/auth/login' : null,
					logoutUrl: options.authMode === 'oidc' ? '/auth/logout' : null,
					displayName: null
				}
			});
		});

		const api = capturedSandbox.__shareTargetPageApi as {
			getModal: () => string;
			getImportSession: () => ImportSession;
			setImportSession: (next: ImportSession) => void;
			getAutoStartImport: () => boolean;
			setResumeDialog: (next: string) => void;
			setCredentials: (email: string, password: string) => void;
			openAuthentication: () => void;
			captureImport: (
				input: { url?: string; prompt: string; adjustments?: string; image?: string },
				signal: AbortSignal
			) => Promise<unknown>;
			saveImportedRecipe: (recipe: unknown) => void;
			authenticate: () => Promise<void>;
			logout: () => Promise<void>;
			closeDialog: () => void;
			openSavedRecipe: (
				recipeId: string,
				options?: { returnToSearch?: boolean; resetImportSession?: boolean }
			) => void;
			getFirstRecipeId: () => string | null;
			applyIncomingImportClip: (clip: { url: string; text: string }) => void;
			triggerUndo: () => void;
		};

		assert.ok(onMountCb);
		assert.ok(api);
		(onMountCb as () => void)();
		const resumePendingImportClipAfterHydration =
			capturedSandbox.__resumePendingImportClipAfterHydration as
				((allowUrlClips: boolean) => void) | undefined;
		assert.ok(resumePendingImportClipAfterHydration);
		return {
			api: { ...api, resumePendingImportClipAfterHydration },
			replacedUrls,
			assignedUrls,
			getReloadCalls: () => reloadCalls,
			dispose
		};
	};

	const flushAsync = async () => {
		for (let i = 0; i < 6; i += 1) {
			await new Promise((resolve) => setImmediate(resolve));
		}
	};

	// Scenario A: Guest clips URL -> strips query -> opens import -> captureImport prompts auth -> local sign-in resumes with autoStartImport = true
	const guestSessionStorage = makeMemoryStorage();
	const guestMount = mountPage({
		href: 'https://kitchen.example.test/?url=https%3A%2F%2Fexample.com%2Frecipe&title=Pasta',
		authMode: 'local',
		sessionStorage: guestSessionStorage,
		fetchImpl: async (url, init) => {
			const method = (init?.method ?? 'GET').toUpperCase();
			if (url.startsWith('/api/auth') && method === 'GET') {
				return new Response(JSON.stringify({ authMode: 'local', user: null, capabilities: {} }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				});
			}
			if (url === '/api/auth' && method === 'POST') {
				const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string };
				if (body.action === 'login') {
					return new Response(
						JSON.stringify({
							user: {
								id: 'u-1',
								householdId: 'h-1',
								name: 'Alex Cook',
								email: 'alex@example.test',
								emailVerified: true
							},
							state: null
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					);
				}
				if (body.action === 'logout') {
					return new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					});
				}
			}
			if (url === '/api/state') {
				return new Response(JSON.stringify({ state: null }), {
					status: 200,
					headers: { 'Content-Type': 'application/json', etag: '"v1"' }
				});
			}
			if (url === '/api/connections/chatgpt') {
				return new Response(JSON.stringify({ host: null, accounts: [] }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({ providers: [] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
	});

	assert.deepEqual(guestMount.replacedUrls, ['/']);
	await flushAsync();
	assert.equal(guestMount.api.getModal(), 'import');
	assert.equal(guestMount.api.getImportSession().url, 'https://example.com/recipe');
	assert.equal(guestMount.api.getImportSession().text, '');
	assert.equal(guestMount.api.getAutoStartImport(), true);
	assert.equal(
		readSessionImportClip(guestSessionStorage),
		null,
		'hydration should consume and clear sessionStorage clip for local guest sessions'
	);

	// Guest captureImport prompts local auth and keeps clip in memory (not sessionStorage)
	const captureResult = await guestMount.api.captureImport(
		{ url: 'https://example.com/recipe', prompt: '' },
		new AbortController().signal
	);
	assert.equal(captureResult, null);
	assert.equal(guestMount.api.getModal(), 'auth');
	assert.equal(
		readSessionImportClip(guestSessionStorage),
		null,
		'local guest captureImport should not persist clip to sessionStorage'
	);

	// Completing local sign-in resumes import modal from in-memory importSession with autoStartImport = true
	guestMount.api.setCredentials('alex@example.test', 'correct-horse-battery');
	await guestMount.api.authenticate();
	await flushAsync();
	assert.equal(guestMount.api.getModal(), 'import');
	assert.equal(guestMount.api.getAutoStartImport(), true);
	assert.equal(guestMount.api.getImportSession().url, 'https://example.com/recipe');
	assert.equal(guestMount.api.getImportSession().text, '');
	assert.equal(readSessionImportClip(guestSessionStorage), null);

	// Replacing an unsaved import session preserves toast undo
	guestMount.api.applyIncomingImportClip({
		url: 'https://example.com/chili',
		text: 'Spicy chili'
	});
	assert.equal(guestMount.api.getImportSession().url, 'https://example.com/chili');
	guestMount.api.triggerUndo();
	assert.equal(guestMount.api.getImportSession().url, 'https://example.com/recipe');
	assert.equal(guestMount.api.getImportSession().text, '');

	// Closing import dialog or opening a saved duplicate clears any pending sessionStorage clip
	persistSessionImportClip(guestSessionStorage, {
		url: 'https://example.com/stale-import',
		text: ''
	});
	guestMount.api.closeDialog();
	assert.equal(guestMount.api.getModal(), '');
	assert.equal(readSessionImportClip(guestSessionStorage), null);

	// Explicit logout clears any pending sessionStorage clip
	persistSessionImportClip(guestSessionStorage, {
		url: 'https://example.com/stale',
		text: 'Stale'
	});
	await guestMount.api.logout();
	assert.equal(readSessionImportClip(guestSessionStorage), null);

	// Scenario A2: Guest clips URL, dismisses auth modal, and reloads -> no modal reopens
	const dismissedGuestStorage = makeMemoryStorage();
	const guestFetch = async () =>
		new Response(JSON.stringify({ authMode: 'local', user: null, capabilities: {} }), {
			status: 200,
			headers: { 'Content-Type': 'application/json' }
		});
	const dismissedFirstMount = mountPage({
		href: 'https://kitchen.example.test/?url=https%3A%2F%2Fexample.com%2Fguest-loop&title=Loop+Title',
		authMode: 'local',
		sessionStorage: dismissedGuestStorage,
		fetchImpl: guestFetch
	});
	await flushAsync();
	assert.equal(dismissedFirstMount.api.getModal(), 'import');
	assert.equal(readSessionImportClip(dismissedGuestStorage), null);
	await dismissedFirstMount.api.captureImport(
		{ url: 'https://example.com/guest-loop', prompt: '' },
		new AbortController().signal
	);
	assert.equal(dismissedFirstMount.api.getModal(), 'auth');
	// Even if a stale clip somehow existed, dismissing auth clears it
	persistSessionImportClip(dismissedGuestStorage, {
		url: 'https://example.com/guest-loop',
		text: ''
	});
	dismissedFirstMount.api.closeDialog();
	assert.equal(dismissedFirstMount.api.getModal(), 'import');
	assert.equal(readSessionImportClip(dismissedGuestStorage), null);
	dismissedFirstMount.api.closeDialog();
	assert.equal(dismissedFirstMount.api.getModal(), '');
	assert.equal(readSessionImportClip(dismissedGuestStorage), null);

	// Opening a saved duplicate with resetImportSession also clears any pending sessionStorage clip
	const firstRecipeId = dismissedFirstMount.api.getFirstRecipeId();
	assert.ok(firstRecipeId);
	persistSessionImportClip(dismissedGuestStorage, {
		url: 'https://example.com/guest-loop',
		text: ''
	});
	dismissedFirstMount.api.openSavedRecipe(firstRecipeId, { resetImportSession: true });
	assert.equal(readSessionImportClip(dismissedGuestStorage), null);
	dismissedFirstMount.dispose();

	// Reloading after auth dismissal opens normal guest workspace without reopening import or auth
	const dismissedReloadMount = mountPage({
		href: 'https://kitchen.example.test/',
		authMode: 'local',
		sessionStorage: dismissedGuestStorage,
		fetchImpl: guestFetch
	});
	await flushAsync();
	assert.equal(dismissedReloadMount.api.getModal(), '');
	assert.equal(readSessionImportClip(dismissedGuestStorage), null);
	dismissedReloadMount.dispose();

	// Scenario B: OIDC unauthenticated mount preserves sessionStorage clip across clearManagedIdentity + redirect, then resumes on return
	const oidcSessionStorage = makeMemoryStorage();
	const oidcFirstMount = mountPage({
		href: 'https://kitchen.example.test/?url=https%3A%2F%2Fexample.com%2Foidc-pasta&title=OIDC+Pasta',
		authMode: 'oidc',
		sessionStorage: oidcSessionStorage,
		fetchImpl: async () =>
			new Response(
				JSON.stringify({
					authMode: 'oidc',
					loginUrl: '/auth/login',
					logoutUrl: '/auth/logout',
					user: null,
					capabilities: {}
				}),
				{ status: 200, headers: { 'Content-Type': 'application/json' } }
			)
	});
	assert.deepEqual(oidcFirstMount.replacedUrls, ['/']);
	await flushAsync();
	assert.deepEqual(oidcFirstMount.assignedUrls, ['/auth/login']);
	assert.deepEqual(readSessionImportClip(oidcSessionStorage), {
		url: 'https://example.com/oidc-pasta',
		text: ''
	});

	// Return from OIDC callback with authenticated user resumes import and clears sessionStorage
	const oidcSecondMount = mountPage({
		href: 'https://kitchen.example.test/',
		authMode: 'oidc',
		sessionStorage: oidcSessionStorage,
		fetchImpl: async (url) => {
			if (url.startsWith('/api/auth')) {
				return new Response(
					JSON.stringify({
						authMode: 'oidc',
						loginUrl: '/auth/login',
						logoutUrl: '/auth/logout',
						user: {
							id: 'u-oidc',
							householdId: 'h-oidc',
							name: 'Morgan Chef',
							email: 'morgan@example.test',
							emailVerified: true
						},
						capabilities: {}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url === '/api/state') {
				return new Response(JSON.stringify({ state: null }), {
					status: 200,
					headers: { 'Content-Type': 'application/json', etag: '"v1"' }
				});
			}
			if (url === '/api/connections/chatgpt') {
				return new Response(JSON.stringify({ host: null, accounts: [] }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({ providers: [] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
	});
	await flushAsync();
	assert.equal(oidcSecondMount.api.getModal(), 'import');
	assert.equal(oidcSecondMount.api.getAutoStartImport(), true);
	assert.equal(oidcSecondMount.api.getImportSession().url, 'https://example.com/oidc-pasta');
	assert.equal(oidcSecondMount.api.getImportSession().text, '');
	assert.equal(readSessionImportClip(oidcSessionStorage), null);

	// Scenario C: Guest opens clipped URL, closes modal without typing, and reloads -> does not reopen modal or replay link
	const abandonedSessionStorage = makeMemoryStorage();
	const localFetch = async (url: string, init?: RequestInit) => {
		const method = (init?.method ?? 'GET').toUpperCase();
		if (url.startsWith('/api/auth') && method === 'GET') {
			return new Response(JSON.stringify({ authMode: 'local', user: null, capabilities: {} }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
		if (url === '/api/auth' && method === 'POST') {
			return new Response(
				JSON.stringify({
					user: {
						id: 'u-2',
						householdId: 'h-2',
						name: 'Sam Cook',
						email: 'sam@example.test',
						emailVerified: true
					},
					state: null
				}),
				{ status: 200, headers: { 'Content-Type': 'application/json' } }
			);
		}
		if (url === '/api/state') {
			return new Response(JSON.stringify({ state: null }), {
				status: 200,
				headers: { 'Content-Type': 'application/json', etag: '"v1"' }
			});
		}
		if (url === '/api/connections/chatgpt') {
			return new Response(JSON.stringify({ host: null, accounts: [] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
		if (url === '/api/household') {
			return new Response(JSON.stringify({ household: { id: 'h-2', name: 'Home', members: [] } }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
		return new Response(JSON.stringify({ providers: [] }), {
			status: 200,
			headers: { 'Content-Type': 'application/json' }
		});
	};
	const abandonedFirstMount = mountPage({
		href: 'https://kitchen.example.test/?url=https%3A%2F%2Fexample.com%2Fabandoned&title=Abandoned',
		authMode: 'local',
		sessionStorage: abandonedSessionStorage,
		fetchImpl: localFetch
	});
	await flushAsync();
	assert.equal(abandonedFirstMount.api.getModal(), 'import');
	assert.equal(readSessionImportClip(abandonedSessionStorage), null);
	abandonedFirstMount.api.closeDialog();
	assert.equal(abandonedFirstMount.api.getModal(), '');

	const abandonedReloadMount = mountPage({
		href: 'https://kitchen.example.test/',
		authMode: 'local',
		sessionStorage: abandonedSessionStorage,
		fetchImpl: localFetch
	});
	await flushAsync();
	assert.equal(abandonedReloadMount.api.getModal(), '');
	assert.equal(abandonedReloadMount.api.getImportSession().url, '');

	// Scenario D: Guest edits clipped URL/text before local sign-in -> sign-in resumes edited content
	const editedSessionStorage = makeMemoryStorage();
	const editedMount = mountPage({
		href: 'https://kitchen.example.test/?url=https%3A%2F%2Fexample.com%2Foriginal&title=Original',
		authMode: 'local',
		sessionStorage: editedSessionStorage,
		fetchImpl: localFetch
	});
	await flushAsync();
	assert.equal(editedMount.api.getImportSession().url, 'https://example.com/original');
	editedMount.api.setImportSession({
		...editedMount.api.getImportSession(),
		url: 'https://example.com/edited-pasta',
		text: 'Make it extra garlicky'
	});
	await editedMount.api.captureImport(
		{ url: 'https://example.com/edited-pasta', prompt: 'Make it extra garlicky' },
		new AbortController().signal
	);
	assert.equal(editedMount.api.getModal(), 'auth');
	editedMount.api.setCredentials('sam@example.test', 'correct-horse-battery');
	await editedMount.api.authenticate();
	await flushAsync();
	assert.equal(editedMount.api.getModal(), 'import');
	assert.equal(editedMount.api.getAutoStartImport(), true);
	assert.equal(editedMount.api.getImportSession().url, 'https://example.com/edited-pasta');
	assert.equal(editedMount.api.getImportSession().text, 'Make it extra garlicky');

	// Scenario E: Guest closes clipped modal and signs in from Household -> resumes Household even if stale sessionStorage clip exists
	const householdSessionStorage = makeMemoryStorage();
	const householdMount = mountPage({
		href: 'https://kitchen.example.test/?url=https%3A%2F%2Fexample.com%2Fabandoned-two&title=Abandoned',
		authMode: 'local',
		sessionStorage: householdSessionStorage,
		fetchImpl: localFetch
	});
	await flushAsync();
	householdMount.api.closeDialog();
	persistSessionImportClip(householdSessionStorage, {
		url: 'https://example.com/stale-clip',
		text: 'Stale'
	});
	householdMount.api.setResumeDialog('household');
	householdMount.api.openAuthentication();
	householdMount.api.setCredentials('sam@example.test', 'correct-horse-battery');
	await householdMount.api.authenticate();
	await flushAsync();
	assert.equal(householdMount.api.getModal(), 'household');
	assert.equal(readSessionImportClip(householdSessionStorage), null);

	// Scenario F: Host AI personal fallback, ai('capture'), and saveImportedRecipe all clear PENDING_IMPORT_CLIP_SESSION_KEY
	const cleanupSessionStorage = makeMemoryStorage();
	let recipeImportCalls = 0;
	const cleanupMount = mountPage({
		href: 'https://kitchen.example.test/',
		authMode: 'local',
		sessionStorage: cleanupSessionStorage,
		fetchImpl: async (url, init) => {
			const method = (init?.method ?? 'GET').toUpperCase();
			if (url.startsWith('/api/auth') && method === 'GET') {
				return new Response(
					JSON.stringify({
						authMode: 'local',
						user: {
							id: 'u-3',
							householdId: 'h-3',
							name: 'Taylor Chef',
							email: 'taylor@example.test',
							emailVerified: true
						},
						capabilities: {}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url === '/api/state') {
				return new Response(
					JSON.stringify({
						state: {
							preferences: {
								provider: 'chatgpt',
								chatgptAccountId: 'acct-1',
								model: 'gpt-5',
								usePersonalAI: false
							}
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json', etag: '"v1"' } }
				);
			}
			if (url === '/api/connections/chatgpt') {
				return new Response(
					JSON.stringify({
						host: { model: 'gpt-5-mini' },
						accounts: [{ id: 'acct-1', connected: true, planEnabled: true }]
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url === '/api/recipe-import' && method === 'POST') {
				recipeImportCalls += 1;
				if (recipeImportCalls === 1) {
					return new Response(
						JSON.stringify({ code: 'host_ai_unavailable', error: 'Host AI quota reached' }),
						{ status: 503, headers: { 'Content-Type': 'application/json' } }
					);
				}
				return new Response(
					JSON.stringify({
						recipe: {
							id: 'rec-fallback',
							title: 'Fallback Pasta',
							servings: 2,
							time: 20,
							ingredients: [{ name: 'pasta', quantity: 200, unit: 'g' }],
							steps: ['Boil pasta.'],
							tags: []
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url === '/api/ai' && method === 'POST') {
				return new Response(
					JSON.stringify({
						recipe: {
							id: 'rec-ai',
							title: 'AI Soup',
							servings: 2,
							time: 25,
							ingredients: [{ name: 'tomato', quantity: 4, unit: '' }],
							steps: ['Simmer tomatoes.'],
							tags: []
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ providers: [] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}
	});
	await flushAsync();
	persistSessionImportClip(cleanupSessionStorage, {
		url: 'https://example.com/fallback-recipe',
		text: 'Fallback'
	});
	const fallbackImported = await cleanupMount.api.captureImport(
		{ url: 'https://example.com/fallback-recipe', prompt: '' },
		new AbortController().signal
	);
	assert.ok(fallbackImported);
	assert.equal(recipeImportCalls, 2);
	assert.equal(
		readSessionImportClip(cleanupSessionStorage),
		null,
		'Host AI personal fallback success should clear sessionStorage clip'
	);

	persistSessionImportClip(cleanupSessionStorage, {
		url: 'https://example.com/ai-capture',
		text: 'AI capture'
	});
	const aiCaptured = await cleanupMount.api.captureImport(
		{ prompt: 'Make a quick tomato soup with basil' },
		new AbortController().signal
	);
	assert.ok(aiCaptured);
	assert.equal(
		readSessionImportClip(cleanupSessionStorage),
		null,
		'ai("capture") success should clear sessionStorage clip'
	);

	persistSessionImportClip(cleanupSessionStorage, {
		url: 'https://example.com/save-recipe',
		text: 'Save'
	});
	cleanupMount.api.saveImportedRecipe({
		id: 'rec-saved',
		title: 'Saved Pasta',
		servings: 2,
		time: 15,
		ingredients: [{ name: 'pasta', quantity: 200, unit: 'g' }],
		steps: ['Cook pasta.'],
		tags: []
	});
	assert.equal(
		readSessionImportClip(cleanupSessionStorage),
		null,
		'saveImportedRecipe should clear sessionStorage clip'
	);

	// Scenario G: Proxy unauthenticated captureImport persists clip before full-page reload
	const proxySessionStorage = makeMemoryStorage();
	const proxyMount = mountPage({
		href: 'https://kitchen.example.test/',
		authMode: 'proxy',
		sessionStorage: proxySessionStorage,
		fetchImpl: async () =>
			new Response(
				JSON.stringify({
					authMode: 'proxy',
					user: null,
					capabilities: {}
				}),
				{ status: 200, headers: { 'Content-Type': 'application/json' } }
			)
	});
	await flushAsync();
	const reloadsBeforeCapture = proxyMount.getReloadCalls();
	await proxyMount.api.captureImport(
		{ url: 'https://example.com/proxy-soup', prompt: 'Proxy Soup' },
		new AbortController().signal
	);
	assert.equal(proxyMount.getReloadCalls(), reloadsBeforeCapture + 1);
	assert.deepEqual(readSessionImportClip(proxySessionStorage), {
		url: 'https://example.com/proxy-soup',
		text: 'Proxy Soup'
	});

	// Scenario H: Direct regression test for resumePendingImportClipAfterHydration guard
	// (if (user || !managedAuth || !pendingClip.url) clearSessionImportClip(storage))
	const guardOidcStorage = makeMemoryStorage();
	const guardOidcMount = mountPage({
		href: 'https://kitchen.example.test/',
		authMode: 'oidc',
		sessionStorage: guardOidcStorage,
		fetchImpl: async () =>
			new Response(
				JSON.stringify({
					authMode: 'oidc',
					loginUrl: '/auth/login',
					logoutUrl: '/auth/logout',
					user: null,
					capabilities: {}
				}),
				{ status: 200, headers: { 'Content-Type': 'application/json' } }
			)
	});
	await flushAsync();
	persistSessionImportClip(guardOidcStorage, {
		url: 'https://example.com/managed-guard-oidc',
		text: ''
	});
	guardOidcMount.api.resumePendingImportClipAfterHydration(true);
	assert.deepEqual(
		readSessionImportClip(guardOidcStorage),
		{ url: 'https://example.com/managed-guard-oidc', text: '' },
		'unauthenticated OIDC URL clip must remain in sessionStorage if resumePendingImportClipAfterHydration is called'
	);

	// Non-URL text clip is cleared even when managedAuth is true and user is null
	persistSessionImportClip(guardOidcStorage, {
		url: '',
		text: 'Text-only recipe notes'
	});
	guardOidcMount.api.resumePendingImportClipAfterHydration(true);
	assert.equal(
		readSessionImportClip(guardOidcStorage),
		null,
		'non-URL clip should be cleared by resumePendingImportClipAfterHydration even for unauthenticated managedAuth'
	);

	// Unauthenticated proxy URL clip is also preserved if resumePendingImportClipAfterHydration is called directly
	proxyMount.api.resumePendingImportClipAfterHydration(true);
	assert.deepEqual(
		readSessionImportClip(proxySessionStorage),
		{ url: 'https://example.com/proxy-soup', text: 'Proxy Soup' },
		'unauthenticated proxy URL clip must remain in sessionStorage if resumePendingImportClipAfterHydration is called'
	);

	// Authenticated managedAuth URL clip is cleared
	persistSessionImportClip(oidcSessionStorage, {
		url: 'https://example.com/managed-signed-in',
		text: ''
	});
	oidcSecondMount.api.resumePendingImportClipAfterHydration(true);
	assert.equal(
		readSessionImportClip(oidcSessionStorage),
		null,
		'authenticated managedAuth URL clip should be cleared by resumePendingImportClipAfterHydration'
	);

	// Unauthenticated local guest URL clip is cleared
	persistSessionImportClip(abandonedSessionStorage, {
		url: 'https://example.com/local-guest-guard',
		text: ''
	});
	abandonedReloadMount.api.resumePendingImportClipAfterHydration(true);
	assert.equal(
		readSessionImportClip(abandonedSessionStorage),
		null,
		'unauthenticated local guest URL clip should be cleared by resumePendingImportClipAfterHydration'
	);

	guardOidcMount.dispose();
	guestMount.dispose();
	oidcFirstMount.dispose();
	oidcSecondMount.dispose();
	abandonedFirstMount.dispose();
	abandonedReloadMount.dispose();
	editedMount.dispose();
	householdMount.dispose();
	cleanupMount.dispose();
	proxyMount.dispose();
});

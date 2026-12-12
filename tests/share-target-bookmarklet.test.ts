import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { render } from 'svelte/server';
import {
	buildManagedLoginUrl,
	clearSessionImportClip,
	PENDING_IMPORT_CLIP_SESSION_KEY,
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
	const hookedPageSource = injectScriptHook(
		rawPageSource,
		`globalThis.__shareTargetPageApi = {
			getModal: () => modal,
			getImportSession: () => importSession,
			getAutoStartImport: () => autoStartImport,
			setCredentials: (nextEmail: string, nextPassword: string) => {
				authMode = 'login';
				email = nextEmail;
				password = nextPassword;
			},
			captureImport,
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
			getAutoStartImport: () => boolean;
			setCredentials: (email: string, password: string) => void;
			captureImport: (
				input: { url?: string; prompt: string; adjustments?: string; image?: string },
				signal: AbortSignal
			) => Promise<unknown>;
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
		return { api, replacedUrls, assignedUrls, getReloadCalls: () => reloadCalls, dispose };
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
	// Local guest hydration clears sessionStorage immediately after loading clip into importSession
	assert.equal(readSessionImportClip(guestSessionStorage), null);

	// Guest captureImport prompts local auth without re-persisting clip to sessionStorage
	const captureResult = await guestMount.api.captureImport(
		{ url: 'https://example.com/recipe', prompt: '' },
		new AbortController().signal
	);
	assert.equal(captureResult, null);
	assert.equal(guestMount.api.getModal(), 'auth');
	assert.equal(readSessionImportClip(guestSessionStorage), null);

	// Completing local sign-in resumes import modal with autoStartImport = true from in-memory importSession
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

	// Scenario C: Proxy unauthenticated captureImport persists clip before reloading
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
		{ url: 'https://example.com/proxy-soup', prompt: '' },
		new AbortController().signal
	);
	assert.equal(proxyMount.getReloadCalls(), reloadsBeforeCapture + 1);
	assert.deepEqual(readSessionImportClip(proxySessionStorage), {
		url: 'https://example.com/proxy-soup',
		text: ''
	});
	proxyMount.dispose();
	guestMount.dispose();
	oidcFirstMount.dispose();
	oidcSecondMount.dispose();
});

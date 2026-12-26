import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import sharp from 'sharp';
import { compile, parse, type AST } from 'svelte/compiler';
import { recipeCover, recipeImageError, recipePlaceholder } from '../src/lib/recipe-cover.ts';
import { COVER_PATH, MAX_COVER_BYTES } from '../src/lib/cover-upload.ts';
import {
	STAGED_COVER_PIN_MS,
	clearMemoryCoverCacheForTests,
	putCachedCovers,
	unpinCachedCovers
} from '../src/lib/cover-cache.ts';
import {
	UNAVAILABLE_LOCAL_COVER_REASON,
	buildCoverSyncIssues,
	createCoverManifestTracker,
	fetchMissingCoverIds
} from '../src/lib/cover-sync.ts';
import { MAX_RECIPES } from '../src/lib/domain.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
process.env.FLAVORITHM_AUTH_MODE = 'local';
const backend = await import('../src/lib/server/db.ts');
const { handle } = await import('../src/hooks.server.ts');
const { storeCover, readCover, readCoversForState, restoreVerifiedCover, findMissingCoverIds } =
	await import('../src/lib/server/recipe-covers.ts');
const upload = await import('../src/routes/api/recipe-covers/+server.ts');
const missingEndpoint = await import('../src/routes/api/recipe-covers/missing/+server.ts');
const download = await import('../src/routes/api/recipe-covers/[id]/+server.ts');

test('covers are validated, resized, deduplicated, household private, and survive state validation', async () => {
	const { user, token } = await backend.registerUser(
		'Cover owner',
		'cover@example.com',
		'secure password for covers'
	);
	const { user: other } = await backend.registerUser(
		'Other owner',
		'other@example.com',
		'another secure password'
	);
	const bytes = await sharp({
		create: { width: 1600, height: 800, channels: 3, background: '#b65c42' }
	})
		.jpeg()
		.toBuffer();
	const image = await storeCover(user.householdId, bytes);
	assert.match(image, COVER_PATH);
	assert.equal(await storeCover(user.householdId, bytes), image);
	const id = image.split('/').at(-1)!;
	assert.equal(readCover(other.householdId, id), undefined);
	const stored = readCover(user.householdId, id)!;
	const metadata = await sharp(stored).metadata();
	assert.equal(metadata.width, 1200);
	assert.equal(metadata.height, 600);
	assert.equal(metadata.exif, undefined);
	const state = backend.getState(user)!;
	state.recipes[0].image = image;
	assert.ok(backend.validateAppState(state));
	for (const invalid of [
		'/api/recipe-covers/../../secret',
		'data:image/jpeg;base64,AAAA',
		'/other.svg'
	]) {
		state.recipes[0].image = invalid;
		assert.equal(backend.validateAppState(state), null);
	}
	await assert.rejects(storeCover(user.householdId, new Uint8Array(MAX_COVER_BYTES + 1)), {
		status: 413
	});
	await assert.rejects(storeCover(user.householdId, new Uint8Array([255, 216, 255, 0, 255, 217])), {
		status: 400
	});
	const event = { locals: { user }, params: { id } };
	const directResponse = await download.GET(event as never);
	assert.equal(directResponse.status, 200);
	assert.equal(directResponse.headers.get('cache-control'), 'private, no-store');
	const coverUrl = `https://flavorithm.example/api/recipe-covers/${id}`;
	const hookedResponse = await handle({
		event: {
			request: new Request(coverUrl),
			url: new URL(coverUrl),
			cookies: { get: (name: string) => (name === 'flavorithm_session' ? token : undefined) },
			locals: { user: null, authMode: 'invalid' }
		},
		resolve: async (resolvedEvent: { locals: { user: typeof user } }) =>
			download.GET({ ...resolvedEvent, params: { id } } as never)
	} as never);
	assert.equal(hookedResponse.headers.get('cache-control'), 'private, no-store');
	assert.equal((await download.GET({ ...event, locals: { user: other } } as never)).status, 404);
	assert.equal((await download.GET({ ...event, locals: {} } as never)).status, 401);
	const post = (body: Uint8Array, origin = 'http://localhost') =>
		upload.POST({
			locals: { user },
			request: new Request('http://localhost/api/recipe-covers', {
				method: 'POST',
				headers: { Origin: origin, 'Content-Type': 'image/jpeg' },
				body: new Uint8Array(body)
			})
		} as never);
	assert.equal((await post(bytes)).status, 200);
	assert.equal((await post(bytes, 'https://other.example')).status, 403);
	assert.equal((await post(new Uint8Array(MAX_COVER_BYTES + 1))).status, 413);
});

test('old unused uploads are reclaimed while saved covers and recent drafts are retained', async () => {
	const { user } = await backend.registerUser(
		'Cleanup owner',
		'cleanup@example.com',
		'secure cleanup password'
	);
	const make = async (background: string) =>
		storeCover(
			user.householdId,
			await sharp({ create: { width: 10, height: 10, channels: 3, background } })
				.jpeg()
				.toBuffer()
		);
	const saved = await make('red');
	const orphan = await make('blue');
	const state = backend.getState(user)!;
	state.recipes[0].image = saved;
	backend.saveState(user, state, { ifMatch: backend.getStateEtag(user), ifNoneMatch: null });
	backend
		.getDatabase()
		.prepare('UPDATE recipe_covers SET created_at = 0 WHERE household_id = ?')
		.run(user.householdId);
	const recent = await make('green');
	await make('yellow');
	assert.ok(readCover(user.householdId, saved.split('/').at(-1)!));
	assert.equal(readCover(user.householdId, orphan.split('/').at(-1)!), undefined);
	assert.ok(readCover(user.householdId, recent.split('/').at(-1)!));
});

test('fallbacks are stable, local, themed, and varied', () => {
	assert.equal(recipePlaceholder({ id: '1', title: 'Tomato pasta' }), '/recipe-covers/pasta.svg');
	assert.equal(recipePlaceholder({ id: '2', title: 'Garden salad' }), '/recipe-covers/garden.svg');
	const paths = Array.from({ length: 30 }, (_, i) =>
		recipePlaceholder({ id: String(i), title: 'Family favorite' })
	);
	assert.ok(new Set(paths).size >= 4);
	assert.deepEqual(
		paths,
		Array.from({ length: 30 }, (_, i) =>
			recipePlaceholder({ id: String(i), title: 'Family favorite' })
		)
	);

	function createMockImage(options: {
		src?: string | null;
		complete?: boolean;
		naturalWidth?: number;
	}) {
		let currentAttr = options.src ?? null;
		let complete = options.complete ?? false;
		let naturalWidth = options.naturalWidth ?? 0;
		let assignments = 0;
		const listeners = new Set<(event?: Event) => void>();
		const node = {
			tagName: 'IMG',
			get complete() {
				return complete;
			},
			set complete(value: boolean) {
				complete = value;
			},
			get naturalWidth() {
				return naturalWidth;
			},
			set naturalWidth(value: number) {
				naturalWidth = value;
			},
			getAttribute: (name: string) => (name === 'src' ? currentAttr : null),
			setAttribute: (name: string, value: string) => {
				if (name === 'src') currentAttr = value;
			},
			set src(value: string) {
				currentAttr = value;
				assignments++;
			},
			get src() {
				return currentAttr ?? '';
			},
			addEventListener(type: string, listener: (event?: Event) => void) {
				if (type === 'error') listeners.add(listener);
			},
			removeEventListener(type: string, listener: (event?: Event) => void) {
				if (type === 'error') listeners.delete(listener);
			}
		};
		return {
			node: node as unknown as HTMLImageElement,
			get assignments() {
				return assignments;
			},
			get listenerCount() {
				return listeners.size;
			},
			emitError() {
				for (const listener of [...listeners]) {
					listener({ target: node, currentTarget: node } as unknown as Event);
				}
			}
		};
	}

	// Pre-hydration broken cover swaps immediately on mount when src is non-empty.
	const preHydration = createMockImage({
		src: `/api/recipe-covers/${'a'.repeat(64)}`,
		complete: true,
		naturalWidth: 0
	});
	const preHydrationAction = recipeCover(preHydration.node, {
		id: 'cover-pre',
		title: 'Tomato pasta',
		image: `/api/recipe-covers/${'a'.repeat(64)}`
	});
	assert.equal(preHydration.node.getAttribute('src'), '/recipe-covers/pasta.svg');
	assert.equal(preHydration.assignments, 1);
	preHydrationAction.destroy();
	assert.equal(preHydration.listenerCount, 0);

	// Empty src does not swap even if complete && naturalWidth === 0.
	const emptySrc = createMockImage({ src: '', complete: true, naturalWidth: 0 });
	recipeCover(emptySrc.node, '/recipe-covers/garden.svg').destroy();
	assert.equal(emptySrc.node.getAttribute('src'), '');
	assert.equal(emptySrc.assignments, 0);

	// Loaded valid cover does not swap on mount or update.
	const loadedOk = createMockImage({
		src: 'https://images.example/photo.jpg',
		complete: true,
		naturalWidth: 800
	});
	const loadedAction = recipeCover(loadedOk.node, {
		id: 'ok-1',
		title: 'Tomato pasta',
		image: 'https://images.example/photo.jpg'
	});
	loadedAction.update({
		id: 'ok-1',
		title: 'Garden salad',
		image: 'https://images.example/photo.jpg'
	});
	assert.equal(loadedOk.node.getAttribute('src'), 'https://images.example/photo.jpg');
	assert.equal(loadedOk.assignments, 0);
	loadedAction.destroy();

	// Runtime error event, loop guard, update theme refresh, image reset, and destroy cleanup.
	const runtimeImg = createMockImage({
		src: 'https://broken.example/cover.jpg',
		complete: false,
		naturalWidth: 0
	});
	const runtimeAction = recipeCover(runtimeImg.node, {
		id: 'draft-1',
		title: 'Tomato pasta',
		tags: [],
		image: 'https://broken.example/cover.jpg'
	});
	assert.equal(runtimeImg.assignments, 0);
	runtimeImg.emitError();
	assert.equal(runtimeImg.node.getAttribute('src'), '/recipe-covers/pasta.svg');
	assert.equal(runtimeImg.assignments, 1);
	// Missing SVG firing error again must not loop.
	runtimeImg.emitError();
	assert.equal(runtimeImg.assignments, 1);
	// Editing draft.title or draft.tags refreshes active fallback theme.
	runtimeAction.update({
		id: 'draft-1',
		title: 'Garden salad',
		tags: [],
		image: 'https://broken.example/cover.jpg'
	});
	assert.equal(runtimeImg.node.getAttribute('src'), '/recipe-covers/garden.svg');
	assert.equal(runtimeImg.assignments, 2);
	runtimeAction.update({
		id: 'draft-1',
		title: 'House bowl',
		tags: ['ramen'],
		image: 'https://broken.example/cover.jpg'
	});
	assert.equal(runtimeImg.node.getAttribute('src'), '/recipe-covers/pasta.svg');
	assert.equal(runtimeImg.assignments, 3);
	// Changing draft.image to a new URL resets fallback state instead of overwriting the new cover.
	runtimeImg.node.setAttribute('src', 'https://valid.example/new.jpg');
	runtimeAction.update({
		id: 'draft-1',
		title: 'Garden salad',
		tags: [],
		image: 'https://valid.example/new.jpg'
	});
	assert.equal(runtimeImg.node.getAttribute('src'), 'https://valid.example/new.jpg');
	assert.equal(runtimeImg.assignments, 3);
	// After destroy(), subsequent error events are ignored.
	runtimeAction.destroy();
	assert.equal(runtimeImg.listenerCount, 0);
	runtimeImg.emitError();
	assert.equal(runtimeImg.node.getAttribute('src'), 'https://valid.example/new.jpg');
	assert.equal(runtimeImg.assignments, 3);

	// Container element delegation handles pre-hydration and capture-phase error events without inline onerror.
	const childImg = createMockImage({
		src: 'https://images.unsplash.com/photo-broken',
		complete: false,
		naturalWidth: 0
	});
	const captureListeners = new Set<(event?: Event) => void>();
	const wrapper = {
		tagName: 'DIV',
		querySelector: (selector: string) => (selector === 'img' ? childImg.node : null),
		addEventListener(type: string, listener: (event?: Event) => void, capture?: boolean) {
			if (type === 'error' && capture === true) captureListeners.add(listener);
		},
		removeEventListener(type: string, listener: (event?: Event) => void, capture?: boolean) {
			if (type === 'error' && capture === true) captureListeners.delete(listener);
		}
	} as unknown as HTMLElement;
	const wrapperAction = recipeCover(wrapper, '/recipe-covers/garden.svg');
	assert.equal(captureListeners.size, 1);
	for (const listener of [...captureListeners]) {
		listener({ target: {} } as unknown as Event);
	}
	assert.equal(childImg.assignments, 0);
	for (const listener of [...captureListeners]) {
		listener({ target: childImg.node } as unknown as Event);
	}
	assert.equal(childImg.node.getAttribute('src'), '/recipe-covers/garden.svg');
	assert.equal(childImg.assignments, 1);
	wrapperAction.destroy();
	assert.equal(captureListeners.size, 0);

	// Legacy helper remains idempotent.
	const recipe = { id: 'cover-fail', title: 'Tomato pasta' };
	const legacyImg = createMockImage({ src: `/api/recipe-covers/${'a'.repeat(64)}` });
	recipeImageError({ currentTarget: legacyImg.node } as unknown as Event, recipe);
	assert.equal(legacyImg.node.getAttribute('src'), '/recipe-covers/pasta.svg');
	assert.equal(legacyImg.assignments, 1);
	recipeImageError({ currentTarget: legacyImg.node } as unknown as Event, recipe);
	assert.equal(legacyImg.assignments, 1);
});

test('offscreen and mobile recipe covers lazy load, decode asynchronously, declare dimensions, and suppress hidden mobile thumbnails', () => {
	const pageSource = readFileSync('src/routes/+page.svelte', 'utf8');
	const appCss = readFileSync('src/app.css', 'utf8');
	const ast = parse(pageSource, { modern: true });

	type ElementRecord = {
		node: AST.RegularElement;
		ancestors: AST.SvelteNode[];
	};

	const elements: ElementRecord[] = [];
	function walk(node: unknown, ancestors: AST.SvelteNode[] = []): void {
		if (!node || typeof node !== 'object') return;
		if (Array.isArray(node)) {
			for (const item of node) walk(item, ancestors);
			return;
		}
		const svelteNode = node as AST.SvelteNode & Record<string, unknown>;
		const nextAncestors =
			typeof svelteNode.type === 'string' ? [...ancestors, svelteNode] : ancestors;
		if (svelteNode.type === 'RegularElement') {
			elements.push({ node: svelteNode as AST.RegularElement, ancestors });
		}
		for (const [key, value] of Object.entries(svelteNode)) {
			if (key === 'parent') continue;
			if (value && typeof value === 'object') walk(value, nextAncestors);
		}
	}
	walk(ast.fragment);

	function staticAttr(el: AST.RegularElement, name: string): string | undefined {
		const attr = el.attributes.find((item) => item.type === 'Attribute' && item.name === name);
		if (!attr || attr.type !== 'Attribute' || !Array.isArray(attr.value)) return undefined;
		const first = attr.value[0];
		return attr.value.length === 1 && first?.type === 'Text' ? first.data : undefined;
	}

	function rawAttr(el: AST.RegularElement, name: string): string | undefined {
		const attr = el.attributes.find((item) => item.type === 'Attribute' && item.name === name);
		if (!attr) return undefined;
		return pageSource.slice(attr.start, attr.end);
	}

	function rawAttachment(
		source: string,
		el: AST.RegularElement,
		action: string
	): string | undefined {
		const prefix = `{@attach fromAction(${action},`;
		return el.attributes
			.filter((item) => item.type === 'AttachTag')
			.map((item) => source.slice(item.start, item.end))
			.find((text) => text.startsWith(prefix));
	}

	function findCoverInContainer(
		className: string
	): ElementRecord & { container: AST.RegularElement } {
		const container = elements.find(({ node }) =>
			(staticAttr(node, 'class') ?? rawAttr(node, 'class') ?? '')
				.split(/[^\w-]+/)
				.includes(className)
		);
		assert.ok(container, `expected .${className} container in +page.svelte`);
		const img = elements.find(
			(record) => record.node.name === 'img' && record.ancestors.includes(container.node)
		);
		assert.ok(img, `expected cover <img> inside .${className}`);
		return {
			container: container.node,
			node: img.node,
			ancestors: img.ancestors.slice(img.ancestors.indexOf(container.node) + 1)
		};
	}

	function assertFallbacks(cover: ElementRecord & { container: AST.RegularElement }): void {
		assert.match(
			rawAttr(cover.node, 'src') ?? '',
			/recipe\.image\s*\|\|\s*recipePlaceholder\(recipe\)/
		);
		assert.equal(rawAttr(cover.node, 'onerror'), undefined);
		const candidates = [
			cover.node,
			...cover.ancestors.filter(
				(ancestor): ancestor is AST.RegularElement => ancestor.type === 'RegularElement'
			),
			cover.container
		];
		const actionDirective = candidates
			.map((candidate) => rawAttachment(pageSource, candidate, 'recipeCover'))
			.find(Boolean);
		assert.equal(actionDirective, '{@attach fromAction(recipeCover, () => recipe)}');
	}

	// No element in +page.svelte or RecipeEditor.svelte binds inline onerror, and SSR emits no this.__e=event handlers.
	for (const { node } of elements) {
		assert.equal(rawAttr(node, 'onerror'), undefined);
	}
	const bannerImg = findCoverInContainer('banner-visual');
	assert.equal(
		rawAttachment(pageSource, bannerImg.container, 'recipeCover'),
		"{@attach fromAction(recipeCover, () => '/recipe-covers/garden.svg')}"
	);
	assert.equal(rawAttr(bannerImg.node, 'onerror'), undefined);

	const editorSource = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	const editorAst = parse(editorSource, { modern: true });
	const editorElements: AST.RegularElement[] = [];
	function walkEditor(node: unknown): void {
		if (!node || typeof node !== 'object') return;
		if (Array.isArray(node)) {
			for (const item of node) walkEditor(item);
			return;
		}
		const svelteNode = node as AST.SvelteNode & Record<string, unknown>;
		if (svelteNode.type === 'RegularElement') {
			editorElements.push(svelteNode as AST.RegularElement);
		}
		for (const [key, value] of Object.entries(svelteNode)) {
			if (key === 'parent') continue;
			if (value && typeof value === 'object') walkEditor(value);
		}
	}
	walkEditor(editorAst.fragment);
	for (const el of editorElements) {
		assert.equal(
			el.attributes.find((item) => item.type === 'Attribute' && item.name === 'onerror'),
			undefined
		);
	}
	const coverPicker = editorElements.find((el) =>
		(staticAttr(el, 'class') ?? '').split(/\s+/).includes('cover-picker')
	);
	assert.ok(coverPicker, 'expected .cover-picker in RecipeEditor.svelte');
	const editorDirective = rawAttachment(editorSource, coverPicker, 'recipeCover') ?? '';
	assert.match(
		editorDirective,
		/\{@attach fromAction\(recipeCover,\s*\(\) => \(\{\s*id:\s*draft\.id,\s*title:\s*draft\.title,\s*tags:\s*draft\.tags,\s*image:\s*draft\.image\s*\}\)\)\}/s
	);
	const importSource = readFileSync('src/lib/components/RecipeImport.svelte', 'utf8');
	const importAst = parse(importSource, { modern: true });
	const importElements: AST.RegularElement[] = [];
	function walkImport(node: unknown): void {
		if (!node || typeof node !== 'object') return;
		if (Array.isArray(node)) {
			for (const item of node) walkImport(item);
			return;
		}
		const svelteNode = node as AST.SvelteNode & Record<string, unknown>;
		if (svelteNode.type === 'RegularElement') {
			importElements.push(svelteNode as AST.RegularElement);
		}
		for (const [key, value] of Object.entries(svelteNode)) {
			if (key === 'parent') continue;
			if (value && typeof value === 'object') walkImport(value);
		}
	}
	walkImport(importAst.fragment);
	for (const el of importElements) {
		assert.equal(
			el.attributes.find((item) => item.type === 'Attribute' && item.name === 'onerror'),
			undefined
		);
	}
	const importCoverPicker = importElements.find((el) =>
		(staticAttr(el, 'class') ?? '').split(/\s+/).includes('cover-picker')
	);
	assert.ok(importCoverPicker, 'expected .cover-picker in RecipeImport.svelte');
	const importDirective = rawAttachment(importSource, importCoverPicker, 'recipeCover') ?? '';
	assert.match(
		importDirective,
		/\{@attach fromAction\(recipeCover,\s*\(\) => \(\{\s*id:\s*draft\.id,\s*title:\s*draft\.title,\s*tags:\s*draft\.tags,\s*image:\s*draft\.image\s*\}\)\)\}/s
	);
	const pageServerJs = compile(pageSource, {
		filename: 'src/routes/+page.svelte',
		generate: 'server'
	}).js.code;
	const editorServerJs = compile(editorSource, {
		filename: 'src/lib/components/RecipeEditor.svelte',
		generate: 'server'
	}).js.code;
	const importServerJs = compile(importSource, {
		filename: 'src/lib/components/RecipeImport.svelte',
		generate: 'server'
	}).js.code;
	assert.doesNotMatch(pageServerJs, /\bon(?:error|load)="this\.__e=event"/);
	assert.doesNotMatch(editorServerJs, /\bon(?:error|load)="this\.__e=event"/);
	assert.doesNotMatch(importServerJs, /\bon(?:error|load)="this\.__e=event"/);

	// 1. .pick-list scrollport covers match 75x60 CSS and defer offscreen loads.
	const pickListImg = findCoverInContainer('pick-list');
	assert.equal(staticAttr(pickListImg.node, 'loading'), 'lazy');
	assert.equal(staticAttr(pickListImg.node, 'decoding'), 'async');
	assert.equal(staticAttr(pickListImg.node, 'width'), '75');
	assert.equal(staticAttr(pickListImg.node, 'height'), '60');
	assertFallbacks(pickListImg);
	assert.match(appCss, /\.pick-list img\s*\{[^}]*height:\s*60px;[^}]*width:\s*75px;/s);

	// 2. .cooked-history-row covers match 54x48 component CSS and defer offscreen loads.
	const historyImg = findCoverInContainer('cooked-history-row');
	assert.equal(staticAttr(historyImg.node, 'loading'), 'lazy');
	assert.equal(staticAttr(historyImg.node, 'decoding'), 'async');
	assert.equal(staticAttr(historyImg.node, 'width'), '54');
	assert.equal(staticAttr(historyImg.node, 'height'), '48');
	assertFallbacks(historyImg);
	assert.match(pageSource, /\.cooked-history-row img\s*\{[^}]*width:\s*54px;[^}]*height:\s*48px;/s);

	// 3. .calendar-meal covers are suppressed on mobile (<= 650px) and lazy/sized above 650px.
	const calendarImg = findCoverInContainer('calendar-meal');
	assert.equal(staticAttr(calendarImg.node, 'loading'), 'lazy');
	assert.equal(staticAttr(calendarImg.node, 'decoding'), 'async');
	assert.equal(staticAttr(calendarImg.node, 'width'), '180');
	assert.equal(staticAttr(calendarImg.node, 'height'), '65');
	assertFallbacks(calendarImg);
	const mobileGuardIf = calendarImg.ancestors.find((ancestor) => ancestor.type === 'IfBlock');
	assert.ok(
		mobileGuardIf && mobileGuardIf.type === 'IfBlock',
		'calendar cover must be conditional'
	);
	assert.equal(mobileGuardIf.test.type, 'UnaryExpression');
	assert.equal(mobileGuardIf.test.operator, '!');
	assert.equal(mobileGuardIf.test.argument.type, 'Identifier');
	assert.equal(mobileGuardIf.test.argument.name, 'mobileCalendar');
	assert.match(appCss, /\.calendar-meal img\s*\{[^}]*width:\s*100%;[^}]*height:\s*65px;/s);
	assert.match(
		appCss,
		/@media \(max-width: 650px\)\s*\{[\s\S]*?\.calendar-meal img\s*\{\s*display:\s*none;\s*\}/
	);
	assert.match(
		appCss,
		/@media \(max-height: 500px\) and \(orientation: landscape\)\s*\{[\s\S]*?\.calendar-meal img\s*\{\s*display:\s*none;\s*\}/
	);

	// 4. .recipe-grid (.recipe-card) keeps eager loading for the first row.
	const gridCardImg = findCoverInContainer('recipe-card');
	assert.match(rawAttr(gridCardImg.node, 'loading') ?? '', /i\s*>\s*2\s*\?\s*'lazy'\s*:\s*'eager'/);
	assertFallbacks(gridCardImg);

	// 5. Execute the real mobileCalendar + matchMedia lifecycle from +page.svelte against mock windows.
	assert.ok(ast.instance, 'expected instance <script> in +page.svelte');
	const scriptSource = pageSource.slice(ast.instance.start, ast.instance.end);
	const stateDecl = scriptSource.match(/let mobileCalendar = \$state\([\s\S]*?\);/)?.[0];
	const mountSetup = scriptSource.match(
		/const calendarMedia =[\s\S]*?calendarMedia\?\.addEventListener\('change', calendarMediaChanged\);/
	)?.[0];
	const mountCleanup = scriptSource.match(
		/calendarMedia\?\.removeEventListener\('change', calendarMediaChanged\);/
	)?.[0];
	assert.ok(stateDecl && mountSetup && mountCleanup, 'expected mobileCalendar media query wiring');
	assert.match(stateDecl, /typeof window\.matchMedia === 'function'/);
	assert.match(mountSetup, /typeof window\.matchMedia === 'function'/);

	function mountCalendarMediaHarness(win: unknown) {
		const context: Record<string, unknown> = {
			window: win,
			$state: <T>(initial: T) => initial
		};
		const api = runInNewContext(
			`${stateDecl}
			function mount() {
				${mountSetup}
				return () => {
					${mountCleanup}
				};
			}
			({ get mobileCalendar() { return mobileCalendar; }, mount });`,
			context
		) as { readonly mobileCalendar: boolean; mount: () => () => void };
		return api;
	}

	// Guard when window.matchMedia is unavailable.
	const withoutMatchMedia = mountCalendarMediaHarness({});
	assert.equal(withoutMatchMedia.mobileCalendar, false);
	const noopCleanup = withoutMatchMedia.mount();
	assert.equal(withoutMatchMedia.mobileCalendar, false);
	noopCleanup();

	// Suppresses below/at 650px or short-height landscape, mounts immediately when resized out, and cleans up on unmount.
	let matches = true;
	const listeners = new Set<() => void>();
	const queries: string[] = [];
	const withMatchMedia = mountCalendarMediaHarness({
		matchMedia(query: string) {
			queries.push(query);
			return {
				get matches() {
					return matches;
				},
				addEventListener(event: string, listener: () => void) {
					if (event === 'change') listeners.add(listener);
				},
				removeEventListener(event: string, listener: () => void) {
					if (event === 'change') listeners.delete(listener);
				}
			};
		}
	});
	assert.equal(withMatchMedia.mobileCalendar, true);
	const cleanup = withMatchMedia.mount();
	assert.ok(
		queries.every(
			(q) => q === '(max-width: 650px), (max-height: 500px) and (orientation: landscape)'
		)
	);
	assert.equal(listeners.size, 1);
	assert.equal(withMatchMedia.mobileCalendar, true);

	matches = false;
	for (const listener of listeners) listener();
	assert.equal(withMatchMedia.mobileCalendar, false);

	matches = true;
	for (const listener of listeners) listener();
	assert.equal(withMatchMedia.mobileCalendar, true);

	cleanup();
	assert.equal(listeners.size, 0);
	matches = false;
	for (const listener of listeners) listener();
	assert.equal(withMatchMedia.mobileCalendar, true);
});

test('solo recipe covers block solo leave and unconfirmed household join without losing bytes or invites', async () => {
	const { user: solo } = await backend.registerUser(
		'Solo Cover Cook',
		'solo-cover@example.com',
		'secure solo cover password'
	);
	const { user: partner } = await backend.registerUser(
		'Partner Cook',
		'partner-cover@example.com',
		'secure partner cover password'
	);
	const soloHouseholdId = solo.householdId;
	const coverPath = await storeCover(
		soloHouseholdId,
		await sharp({ create: { width: 40, height: 40, channels: 3, background: '#557744' } })
			.jpeg()
			.toBuffer()
	);
	const coverId = coverPath.split('/').at(-1)!;
	assert.ok(readCover(soloHouseholdId, coverId));

	assert.throws(() => backend.leaveHousehold(solo), { status: 400 });
	assert.ok(readCover(soloHouseholdId, coverId));

	const invite = backend.createHouseholdInvite(partner);
	assert.throws(() => backend.joinHousehold(solo, invite.inviteCode), {
		status: 409,
		code: 'confirm_replace'
	});
	assert.ok(readCover(soloHouseholdId, coverId));

	const inviteRow = backend
		.getDatabase()
		.prepare('SELECT uses_remaining FROM household_invites WHERE invite_id = ?')
		.get(invite.inviteId) as { uses_remaining: number };
	assert.equal(inviteRow.uses_remaining, 1);

	const joined = backend.joinHousehold(solo, invite.inviteCode, { confirmReplace: true });
	assert.equal(joined.householdId, partner.householdId);
	assert.equal(readCover(soloHouseholdId, coverId), undefined);
});

test('POST /api/recipe-covers returns 409 identity_mismatch when uploader leaves or deletes household mid-upload', async () => {
	const { user: host } = await backend.registerUser(
		'Mid-upload Host',
		'midupload-host@example.com',
		'secure midupload host pass'
	);
	const { user: uploader } = await backend.registerUser(
		'Mid-upload Member',
		'midupload-member@example.com',
		'secure midupload member pass'
	);
	const invite = backend.createHouseholdInvite(host);
	const sharedMember = backend.joinHousehold(uploader, invite.inviteCode, { confirmReplace: true });
	const sharedHouseholdId = sharedMember.householdId;

	const jpeg = await sharp({
		create: { width: 80, height: 60, channels: 3, background: '#884422' }
	})
		.jpeg()
		.toBuffer();

	// 1. Member is removed from the shared household while the JPEG upload stream is already in flight.
	let releaseUploadBody!: () => void;
	const bodyGate = new Promise<void>((resolve) => {
		releaseUploadBody = resolve;
	});
	const inFlightStream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			await bodyGate;
			controller.enqueue(new Uint8Array(jpeg));
			controller.close();
		}
	});
	const pendingUpload = upload.POST({
		locals: { user: { ...sharedMember } },
		url: new URL('http://localhost/api/recipe-covers'),
		request: new Request('http://localhost/api/recipe-covers', {
			method: 'POST',
			headers: {
				Origin: 'http://localhost',
				'Content-Type': 'image/jpeg',
				'X-Flavorithm-User-Id': sharedMember.id,
				'X-Flavorithm-Household-Id': sharedHouseholdId
			},
			body: inFlightStream,
			duplex: 'half'
		} as RequestInit)
	} as never);

	backend.removeHouseholdMember(host, sharedMember.id);
	releaseUploadBody();

	const removedResponse = await pendingUpload;
	assert.equal(removedResponse.status, 409);
	const removedPayload = await removedResponse.json();
	assert.equal(removedPayload.code, 'identity_mismatch');

	const leakedCovers = backend
		.getDatabase()
		.prepare('SELECT COUNT(*) AS count FROM recipe_covers WHERE household_id = ?')
		.get(sharedHouseholdId) as { count: number };
	assert.equal(leakedCovers.count, 0);

	// 2. Solo household is deleted via confirmReplace join mid-upload -> returns 409 instead of 500 FK error.
	const { user: soloUploader } = await backend.registerUser(
		'Mid-upload Solo',
		'midupload-solo@example.com',
		'secure midupload solo pass'
	);
	const deletedSoloHouseholdId = soloUploader.householdId;
	const secondInvite = backend.createHouseholdInvite(host);

	let releaseSoloStream!: () => void;
	const soloGate = new Promise<void>((resolve) => {
		releaseSoloStream = resolve;
	});
	const soloStream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			await soloGate;
			controller.enqueue(new Uint8Array(jpeg));
			controller.close();
		}
	});
	const pendingSoloUpload = upload.POST({
		locals: { user: { ...soloUploader } },
		url: new URL('http://localhost/api/recipe-covers'),
		request: new Request('http://localhost/api/recipe-covers', {
			method: 'POST',
			headers: {
				Origin: 'http://localhost',
				'Content-Type': 'image/jpeg',
				'X-Flavorithm-User-Id': soloUploader.id,
				'X-Flavorithm-Household-Id': deletedSoloHouseholdId
			},
			body: soloStream,
			duplex: 'half'
		} as RequestInit)
	} as never);

	backend.joinHousehold(soloUploader, secondInvite.inviteCode, { confirmReplace: true });
	releaseSoloStream();

	const deletedHouseholdResponse = await pendingSoloUpload;
	assert.equal(deletedHouseholdResponse.status, 409);
	assert.equal((await deletedHouseholdResponse.json()).code, 'identity_mismatch');
});

test('readCoversForState and restoreVerifiedCover preserve verbatim SHA-256 JPEG bytes across household switches and enforce validation', async () => {
	const { user: solo } = await backend.registerUser(
		'Backup Cover Owner',
		'backup-cover-owner@example.com',
		'secure backup cover password'
	);
	const { user: partner } = await backend.registerUser(
		'Backup Partner Owner',
		'backup-partner-owner@example.com',
		'secure backup partner password'
	);

	const rawJpeg = await sharp({
		create: { width: 320, height: 240, channels: 3, background: '#c76d3b' }
	})
		.jpeg({ quality: 82 })
		.toBuffer();
	const coverPath = await storeCover(solo.householdId, rawJpeg, solo.id);
	const coverId = coverPath.split('/').at(-1)!;
	const originalBytes = readCover(solo.householdId, coverId)!;
	assert.ok(originalBytes && originalBytes.length > 0);

	// Unreferenced cover should not appear in readCoversForState.
	const unreferencedPath = await storeCover(
		solo.householdId,
		await sharp({ create: { width: 32, height: 32, channels: 3, background: '#336699' } })
			.jpeg()
			.toBuffer(),
		solo.id
	);
	const unreferencedId = unreferencedPath.split('/').at(-1)!;

	const soloState = backend.getState(solo)!;
	soloState.recipes[0].image = coverPath;
	backend.saveState(solo, soloState, {
		ifMatch: backend.getStateEtag(solo),
		ifNoneMatch: null
	});

	const exportedCovers = readCoversForState(solo.householdId, soloState);
	assert.deepEqual(Object.keys(exportedCovers), [coverId]);
	assert.equal(exportedCovers[unreferencedId], undefined);
	assert.deepEqual(Buffer.from(exportedCovers[coverId], 'base64'), Buffer.from(originalBytes));

	// Join partner household (deletes old solo household & its recipe_covers rows).
	const invite = backend.createHouseholdInvite(partner);
	const joinedUser = backend.joinHousehold(solo, invite.inviteCode, { confirmReplace: true });
	assert.equal(joinedUser.householdId, partner.householdId);
	assert.equal(readCover(solo.householdId, coverId), undefined);
	assert.equal(readCover(joinedUser.householdId, coverId), undefined);

	// Restore via POST /api/recipe-covers with X-Flavorithm-Cover-Id -> verbatim bytes, same ID.
	const restoreResponse = await upload.POST({
		locals: { user: joinedUser },
		url: new URL('http://localhost/api/recipe-covers'),
		request: new Request('http://localhost/api/recipe-covers', {
			method: 'POST',
			headers: {
				Origin: 'http://localhost',
				'Content-Type': 'image/jpeg',
				'X-Flavorithm-Cover-Id': coverId,
				'X-Flavorithm-User-Id': joinedUser.id,
				'X-Flavorithm-Household-Id': joinedUser.householdId
			},
			body: new Uint8Array(originalBytes)
		})
	} as never);
	assert.equal(restoreResponse.status, 200);
	assert.deepEqual(await restoreResponse.json(), { image: coverPath });
	const restoredBytes = readCover(joinedUser.householdId, coverId)!;
	assert.deepEqual(Buffer.from(restoredBytes), Buffer.from(originalBytes));

	// Download restored cover returns 200 with Cache-Control: private, no-store.
	const restoredDownload = await download.GET({
		locals: { user: joinedUser },
		params: { id: coverId }
	} as never);
	assert.equal(restoredDownload.status, 200);
	assert.equal(restoredDownload.headers.get('cache-control'), 'private, no-store');

	// Digest mismatch, invalid ID, and corrupt JPEG bytes are rejected with 400.
	await assert.rejects(
		restoreVerifiedCover(joinedUser.householdId, 'f'.repeat(64), originalBytes, joinedUser.id),
		{ status: 400 }
	);
	await assert.rejects(
		restoreVerifiedCover(joinedUser.householdId, 'not-a-sha256', originalBytes, joinedUser.id),
		{ status: 400 }
	);
	await assert.rejects(
		restoreVerifiedCover(
			joinedUser.householdId,
			coverId,
			new Uint8Array(MAX_COVER_BYTES + 1),
			joinedUser.id
		),
		{ status: 413 }
	);
});

test('readCoversForState batches multi-cover SQLite reads, preserves household scoping and deduplication, and handles edge cases', async () => {
	const { user: primary } = await backend.registerUser(
		'Batch Cover Owner',
		'batch-cover-owner@example.com',
		'secure batch cover password'
	);
	const { user: other } = await backend.registerUser(
		'Other Batch Cover Owner',
		'other-batch-cover-owner@example.com',
		'secure other batch cover password'
	);

	const jpegA = await sharp({
		create: { width: 40, height: 30, channels: 3, background: '#a14d2e' }
	})
		.jpeg()
		.toBuffer();
	const jpegB = await sharp({
		create: { width: 30, height: 40, channels: 3, background: '#2e6f5e' }
	})
		.jpeg()
		.toBuffer();
	const jpegUnreferenced = await sharp({
		create: { width: 20, height: 20, channels: 3, background: '#4a4a8a' }
	})
		.jpeg()
		.toBuffer();
	const jpegOther = await sharp({
		create: { width: 24, height: 24, channels: 3, background: '#8a6f2e' }
	})
		.jpeg()
		.toBuffer();

	const pathA = await storeCover(primary.householdId, jpegA, primary.id);
	const pathB = await storeCover(primary.householdId, jpegB, primary.id);
	const pathUnreferenced = await storeCover(primary.householdId, jpegUnreferenced, primary.id);
	const pathOther = await storeCover(other.householdId, jpegOther, other.id);

	const idA = pathA.split('/').at(-1)!;
	const idB = pathB.split('/').at(-1)!;
	const idUnreferenced = pathUnreferenced.split('/').at(-1)!;
	const idOther = pathOther.split('/').at(-1)!;
	const idMissing = 'a'.repeat(64);
	const idEmpty = '0'.repeat(64);
	const idOversized = '1'.repeat(64);

	const expectedBase64A = Buffer.from(readCover(primary.householdId, idA)!).toString('base64');
	const expectedBase64B = Buffer.from(readCover(primary.householdId, idB)!).toString('base64');

	// Insert synthetic empty and oversized blobs to verify size guards.
	const db = backend.getDatabase();
	const now = Date.now();
	db.prepare(
		'INSERT INTO recipe_covers (household_id, id, bytes, created_at) VALUES (?, ?, ?, ?)'
	).run(primary.householdId, idEmpty, new Uint8Array(0), now);
	db.prepare(
		'INSERT INTO recipe_covers (household_id, id, bytes, created_at) VALUES (?, ?, ?, ?)'
	).run(primary.householdId, idOversized, new Uint8Array(MAX_COVER_BYTES + 1), now);

	let coverQueries = 0;
	const origPrepare = db.prepare.bind(db);
	db.prepare = ((sql: string) => {
		if (sql.includes('recipe_covers')) coverQueries += 1;
		return origPrepare(sql);
	}) as typeof db.prepare;

	try {
		// Null, undefined, empty, and non-cover states should return {} without querying SQLite.
		assert.deepEqual(readCoversForState(primary.householdId, null), {});
		assert.deepEqual(readCoversForState(primary.householdId, undefined), {});
		assert.deepEqual(readCoversForState(primary.householdId, { recipes: [] }), {});
		assert.deepEqual(
			readCoversForState(primary.householdId, {
				recipes: [
					{ image: '' },
					{ image: '/other.svg' },
					{ image: '/api/recipe-covers/not-a-valid-hash' }
				] as never
			}),
			{}
		);
		assert.equal(coverQueries, 0);

		// Multi-cover state with duplicates, missing, other-household, empty, and oversized covers
		// executes a single batched query and returns identical base64 strings.
		const multiState = {
			recipes: [
				{ image: pathA },
				{ image: pathB },
				{ image: pathA }, // duplicate
				{ image: `/api/recipe-covers/${idMissing}` },
				{ image: pathOther }, // other household
				{ image: `/api/recipe-covers/${idEmpty}` },
				{ image: `/api/recipe-covers/${idOversized}` },
				{ image: '/other.svg' }
			]
		} as never;

		const exported = readCoversForState(primary.householdId, multiState);
		assert.equal(coverQueries, 1);
		assert.deepEqual(Object.keys(exported).sort(), [idA, idB].sort());
		assert.equal(exported[idA], expectedBase64A);
		assert.equal(exported[idB], expectedBase64B);
		assert.equal(exported[idUnreferenced], undefined);
		assert.equal(exported[idOther], undefined);
		assert.equal(exported[idMissing], undefined);
		assert.equal(exported[idEmpty], undefined);
		assert.equal(exported[idOversized], undefined);

		// Synthetic state with >500 unique cover IDs chunks into multiple batched queries.
		coverQueries = 0;
		const syntheticRecipes = Array.from({ length: 501 }, (_, idx) => ({
			image: `/api/recipe-covers/${(idx + 1).toString(16).padStart(64, '0')}`
		}));
		syntheticRecipes[0] = { image: pathA };
		syntheticRecipes[500] = { image: pathB };
		const chunked = readCoversForState(primary.householdId, {
			recipes: syntheticRecipes
		} as never);
		assert.equal(coverQueries, 2);
		assert.equal(chunked[idA], expectedBase64A);
		assert.equal(chunked[idB], expectedBase64B);
	} finally {
		db.prepare = origPrepare;
	}
});

test('recipeCover resolves cached cover bytes as a base64 JPEG data URL before SVG fallback', async () => {
	clearMemoryCoverCacheForTests();
	try {
		const jpeg = await sharp({
			create: { width: 24, height: 24, channels: 3, background: '#2d6a4f' }
		})
			.jpeg()
			.toBuffer();
		const coverId = 'b'.repeat(64);
		const coverPath = `/api/recipe-covers/${coverId}`;
		await putCachedCovers({ [coverId]: jpeg.toString('base64') });

		let currentSrc: string | null = coverPath;
		const listeners = new Set<(event?: Event) => void>();
		const mockImg = {
			tagName: 'IMG',
			complete: false,
			naturalWidth: 0,
			getAttribute: (name: string) => (name === 'src' ? currentSrc : null),
			setAttribute: (name: string, value: string) => {
				if (name === 'src') currentSrc = value;
			},
			get src() {
				return currentSrc ?? '';
			},
			set src(value: string) {
				currentSrc = value;
			},
			addEventListener(type: string, listener: (event?: Event) => void) {
				if (type === 'error') listeners.add(listener);
			},
			removeEventListener(type: string, listener: (event?: Event) => void) {
				if (type === 'error') listeners.delete(listener);
			}
		} as unknown as HTMLImageElement;

		const action = recipeCover(mockImg, {
			id: 'guest-recipe-1',
			title: 'Tomato pasta',
			image: coverPath
		});
		assert.equal(currentSrc, `data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}`);
		action.destroy();
	} finally {
		clearMemoryCoverCacheForTests();
	}
});

test('POST /api/recipe-covers/missing returns only unstored household IDs and enforces auth, origin, bounds, and identity preconditions', async () => {
	const { user } = await backend.registerUser(
		'Manifest owner',
		'manifest-owner@example.com',
		'secure manifest password'
	);
	const { user: other } = await backend.registerUser(
		'Manifest other',
		'manifest-other@example.com',
		'another manifest password'
	);

	const storedBytes = await sharp({
		create: { width: 12, height: 12, channels: 3, background: '#114488' }
	})
		.jpeg()
		.toBuffer();
	const storedPath = await storeCover(user.householdId, storedBytes, user.id);
	const storedId = storedPath.split('/').at(-1)!;
	const otherBytes = await sharp({
		create: { width: 12, height: 12, channels: 3, background: '#884411' }
	})
		.jpeg()
		.toBuffer();
	const otherPath = await storeCover(other.householdId, otherBytes, other.id);
	const otherId = otherPath.split('/').at(-1)!;
	const missingId = 'c'.repeat(64);

	const callMissing = (
		body: unknown,
		options?: {
			localsUser?: typeof user | null;
			origin?: string;
			headers?: Record<string, string>;
		}
	) =>
		missingEndpoint.POST({
			locals: { user: options?.localsUser === undefined ? user : options.localsUser },
			url: new URL('http://localhost/api/recipe-covers/missing'),
			request: new Request('http://localhost/api/recipe-covers/missing', {
				method: 'POST',
				headers: {
					Origin: options?.origin ?? 'http://localhost',
					'Content-Type': 'application/json',
					...(options?.headers ?? {})
				},
				body: JSON.stringify(body)
			})
		} as never);

	// Stored ID in user's household is omitted; other household's ID and unstored ID are returned.
	const okRes = await callMissing(
		{ ids: [storedId, otherId, missingId, missingId] },
		{
			headers: {
				'X-Flavorithm-User-Id': user.id,
				'X-Flavorithm-Household-Id': user.householdId
			}
		}
	);
	assert.equal(okRes.status, 200);
	assert.deepEqual(await okRes.json(), { missing: [otherId, missingId] });

	// Empty array returns empty missing array.
	const emptyRes = await callMissing({ ids: [] });
	assert.equal(emptyRes.status, 200);
	assert.deepEqual(await emptyRes.json(), { missing: [] });

	// Rejects invalid cover IDs, non-array payload, and > MAX_RECIPES IDs.
	assert.equal((await callMissing({ ids: ['not-hex'] })).status, 400);
	assert.equal((await callMissing({ ids: 'not-an-array' })).status, 400);
	const tooMany = Array.from({ length: MAX_RECIPES + 1 }, (_, i) =>
		i.toString(16).padStart(64, '0')
	);
	assert.equal((await callMissing({ ids: tooMany })).status, 400);
	const oversizedRes = await callMissing({ ids: ['x'.repeat(65 * 1024)] });
	assert.equal(oversizedRes.status, 413);

	// Enforces origin, auth, and household identity preconditions (409).
	assert.equal(
		(await callMissing({ ids: [missingId] }, { origin: 'https://evil.example' })).status,
		403
	);
	assert.equal((await callMissing({ ids: [missingId] }, { localsUser: null })).status, 401);
	const mismatchRes = await callMissing(
		{ ids: [missingId] },
		{
			headers: {
				'X-Flavorithm-User-Id': user.id,
				'X-Flavorithm-Household-Id': other.householdId
			}
		}
	);
	assert.equal(mismatchRes.status, 409);
	assert.equal((await mismatchRes.json()).code, 'identity_mismatch');

	// Direct helper returns expected missing subset.
	assert.deepEqual(findMissingCoverIds(user.householdId, [storedId, missingId], user.id), [
		missingId
	]);
});

test('cover-cache pruneOverflow preserves active pinnedUntil staged covers while evicting unpinned and expired entries', async () => {
	clearMemoryCoverCacheForTests();
	const originalIndexedDB = (globalThis as { indexedDB?: unknown }).indexedDB;
	const records = new Map<string, Record<string, unknown>>();

	const makeRequest = <T>(result: T) => {
		const req: { result: T; onsuccess?: () => void; onerror?: () => void } = { result };
		queueMicrotask(() => req.onsuccess?.());
		return req;
	};

	const mockDb = {
		objectStoreNames: { contains: () => true },
		createObjectStore: () => ({}),
		transaction: () => {
			const tx: {
				oncomplete?: () => void;
				onerror?: () => void;
				onabort?: () => void;
				objectStore: () => unknown;
			} = {
				objectStore: () => ({
					get: (id: string) => makeRequest(records.get(id)),
					getAll: () => makeRequest(Array.from(records.values())),
					put: (rec: Record<string, unknown>) => {
						records.set(String(rec.id), { ...rec });
						return makeRequest(rec.id);
					},
					delete: (id: string) => {
						records.delete(id);
						return makeRequest(undefined);
					},
					clear: () => {
						records.clear();
						return makeRequest(undefined);
					}
				})
			};
			setTimeout(() => tx.oncomplete?.(), 0);
			return tx;
		}
	};

	(globalThis as { indexedDB?: unknown }).indexedDB = {
		open: () => {
			const req: {
				result: unknown;
				onupgradeneeded?: () => void;
				onsuccess?: () => void;
				onerror?: () => void;
				onblocked?: () => void;
			} = { result: mockDb };
			queueMicrotask(() => req.onsuccess?.());
			return req;
		}
	};

	try {
		const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
		const pinnedId = '1'.repeat(64);
		const expiredPinId = '2'.repeat(64);
		const unpinnedId = '3'.repeat(64);
		const triggerId = '4'.repeat(64);

		// Seed oversized records (> 50 MB total) directly so pruneOverflow triggers on next put.
		records.set(pinnedId, {
			id: pinnedId,
			base64: tinyJpeg,
			byteLength: 30_000_000,
			updatedAt: 100,
			pinnedUntil: Date.now() + STAGED_COVER_PIN_MS
		});
		records.set(expiredPinId, {
			id: expiredPinId,
			base64: tinyJpeg,
			byteLength: 25_000_000,
			updatedAt: 200,
			pinnedUntil: Date.now() - 1000
		});
		records.set(unpinnedId, {
			id: unpinnedId,
			base64: tinyJpeg,
			byteLength: 25_000_000,
			updatedAt: 300
		});

		await putCachedCovers(
			{ [triggerId]: tinyJpeg },
			{
				persist: true,
				pinnedUntil: Date.now() + STAGED_COVER_PIN_MS
			}
		);
		await new Promise((resolve) => setTimeout(resolve, 20));

		// Pinned covers survive even though pinnedId has the oldest updatedAt; expired & unpinned are evicted.
		assert.equal(records.has(pinnedId), true);
		assert.equal(records.has(triggerId), true);
		assert.equal(records.has(expiredPinId), false);
		assert.equal(records.has(unpinnedId), false);

		// unpinCachedCovers clears pinnedUntil on confirmed covers.
		await unpinCachedCovers([pinnedId]);
		assert.equal(records.get(pinnedId)?.pinnedUntil, undefined);
	} finally {
		if (originalIndexedDB === undefined) {
			delete (globalThis as { indexedDB?: unknown }).indexedDB;
		} else {
			(globalThis as { indexedDB?: unknown }).indexedDB = originalIndexedDB;
		}
		clearMemoryCoverCacheForTests();
	}
});

test('cover-sync tracker caches checked, verified, and unavailable IDs per household, caps at MAX_RECIPES, and maps per-recipe issues', async () => {
	const tracker = createCoverManifestTracker();
	const idA = 'a'.repeat(64);
	const idB = 'b'.repeat(64);
	const idC = 'c'.repeat(64);

	assert.deepEqual(tracker.getUncheckedIds('hh-1', [idA, idB]), [idA, idB]);
	tracker.markVerified('hh-1', [idA]);
	tracker.markUnavailable('hh-1', [idB]);

	// Repeated polls skip both verified and unavailable IDs (preventing infinite retry loops).
	assert.deepEqual(tracker.getUncheckedIds('hh-1', [idA, idB]), []);
	assert.deepEqual(tracker.getUncheckedIds('hh-1', [idA, idB, idC]), [idC]);
	tracker.markMissing('hh-1', [idC]);
	assert.deepEqual(tracker.getUncheckedIds('hh-1', [idA, idB, idC], { force: false }), [idC]);
	assert.deepEqual(tracker.getUncheckedIds('hh-1', [idA, idB, idC]), [idC]);
	assert.deepEqual(tracker.getUncheckedIds('hh-1', [idA, idB, idC], { force: true }), [
		idA,
		idB,
		idC
	]);
	// Re-marking a previously verified cover as missing makes it eligible for non-forced retries again.
	tracker.markMissing('hh-1', [idA]);
	assert.deepEqual(tracker.getUncheckedIds('hh-1', [idA, idB, idC], { force: false }), [idA, idC]);
	// Switching households resets the cache.
	assert.deepEqual(tracker.getUncheckedIds('hh-2', [idA, idB]), [idA, idB]);

	// fetchMissingCoverIds caps payload at MAX_RECIPES.
	let sentIdsCount = 0;
	const manyIds = Array.from({ length: MAX_RECIPES + 15 }, (_, i) =>
		i.toString(16).padStart(64, '0')
	);
	const missing = await fetchMissingCoverIds(manyIds, {
		fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
			const parsed = JSON.parse(String(init?.body || '{}')) as { ids: string[] };
			sentIdsCount = parsed.ids.length;
			return Response.json({ missing: [manyIds[0]] });
		}) as typeof fetch
	});
	assert.equal(sentIdsCount, MAX_RECIPES);
	assert.deepEqual(missing, [manyIds[0]]);
	await assert.rejects(
		fetchMissingCoverIds([manyIds[0]], {
			fetchImpl: (async () => Response.json({})) as typeof fetch
		}),
		/invalid cover manifest/i
	);
	await assert.rejects(
		fetchMissingCoverIds([manyIds[0]], {
			fetchImpl: (async () => Response.json({ missing: [manyIds[0], 7] })) as typeof fetch
		}),
		/invalid cover manifest/i
	);

	// buildCoverSyncIssues maps failed and unavailable covers to recipe titles.
	const issues = buildCoverSyncIssues(
		[
			{ title: 'Lemon Pasta', image: `/api/recipe-covers/${idA}` },
			{ title: 'Roasted Carrots', image: `/api/recipe-covers/${idB}` }
		],
		{ [idA]: 'This household has reached its cover photo storage limit.' },
		[idB]
	);
	assert.equal(issues.length, 2);
	assert.deepEqual(issues[0], {
		coverId: idA,
		recipeTitles: ['Lemon Pasta'],
		reason: 'This household has reached its cover photo storage limit.',
		kind: 'upload-failed',
		retryable: true
	});
	assert.deepEqual(issues[1], {
		coverId: idB,
		recipeTitles: ['Roasted Carrots'],
		reason: UNAVAILABLE_LOCAL_COVER_REASON,
		kind: 'missing-local',
		retryable: false
	});
});

test('restoreVerifiedCover short-circuits existing household covers before Sharp and write locks while enforcing checksum and membership', async () => {
	const { user: host } = await backend.registerUser(
		'FastPath Host',
		'fastpath-host@example.com',
		'secure fastpath host password'
	);
	const { user: member } = await backend.registerUser(
		'FastPath Member',
		'fastpath-member@example.com',
		'secure fastpath member password'
	);
	const { user: outsider } = await backend.registerUser(
		'FastPath Outsider',
		'fastpath-outsider@example.com',
		'secure fastpath outsider password'
	);
	const invite = backend.createHouseholdInvite(host);
	const joinedMember = backend.joinHousehold(member, invite.inviteCode, { confirmReplace: true });

	const rawJpeg = await sharp({
		create: { width: 120, height: 90, channels: 3, background: '#4a7c59' }
	})
		.jpeg({ quality: 82 })
		.toBuffer();
	const coverPath = await storeCover(host.householdId, rawJpeg, host.id);
	const coverId = coverPath.split('/').at(-1)!;
	const storedBytes = readCover(host.householdId, coverId)!;

	// 1. Existing cover with matching SHA-256 returns canonical path with zero BEGIN IMMEDIATE write locks.
	const db = backend.getDatabase();
	const originalExec = db.exec.bind(db);
	let beginImmediateCount = 0;
	db.exec = ((sql: string) => {
		if (/BEGIN\s+IMMEDIATE/i.test(sql)) beginImmediateCount += 1;
		return originalExec(sql);
	}) as typeof db.exec;

	try {
		const restoredPath = await restoreVerifiedCover(
			host.householdId,
			coverId.toUpperCase(),
			storedBytes,
			host.id
		);
		assert.equal(restoredPath, coverPath);
		assert.equal(beginImmediateCount, 0);

		// 2. Existing row with non-JPEG sentinel bytes and matching SHA-256 returns immediately, proving Sharp is skipped.
		const sentinelBytes = new Uint8Array(Buffer.from('not-a-jpeg-fast-path-sentinel'));
		const sentinelId = createHash('sha256').update(sentinelBytes).digest('hex');
		db.prepare(
			'INSERT INTO recipe_covers (household_id, id, bytes, created_at) VALUES (?, ?, ?, ?)'
		).run(host.householdId, sentinelId, sentinelBytes, Date.now());

		const sentinelPath = await restoreVerifiedCover(
			host.householdId,
			sentinelId,
			sentinelBytes,
			host.id
		);
		assert.equal(sentinelPath, `/api/recipe-covers/${sentinelId}`);
		assert.equal(beginImmediateCount, 0);

		// 3. Same sentinel bytes for another household do NOT short-circuit and fail Sharp validation with 400.
		await assert.rejects(
			restoreVerifiedCover(outsider.householdId, sentinelId, sentinelBytes, outsider.id),
			{ status: 400 }
		);
		assert.equal(beginImmediateCount, 0);

		// 4. Existing cover ID with mismatched payload bytes still fails SHA-256 verification with 400.
		const tamperedBytes = new Uint8Array(storedBytes);
		tamperedBytes[0] ^= 0xff;
		await assert.rejects(restoreVerifiedCover(host.householdId, coverId, tamperedBytes, host.id), {
			status: 400
		});
		assert.equal(beginImmediateCount, 0);

		// 5. Missing valid JPEG cover still runs Sharp verification and inserts via BEGIN IMMEDIATE.
		const outsiderPath = await restoreVerifiedCover(
			outsider.householdId,
			coverId,
			storedBytes,
			outsider.id
		);
		assert.equal(outsiderPath, coverPath);
		assert.equal(beginImmediateCount, 1);
		assert.deepEqual(
			Buffer.from(readCover(outsider.householdId, coverId)!),
			Buffer.from(storedBytes)
		);
	} finally {
		db.exec = originalExec;
	}

	// 6. Removed member cannot hit the fast path for an already-stored cover (returns 409 identity_mismatch).
	backend.removeHouseholdMember(host, joinedMember.id);
	await assert.rejects(
		restoreVerifiedCover(host.householdId, coverId, storedBytes, joinedMember.id),
		{ status: 409, code: 'identity_mismatch' }
	);
	const removedHttpResponse = await upload.POST({
		locals: { user: { ...joinedMember } },
		url: new URL('http://localhost/api/recipe-covers'),
		request: new Request('http://localhost/api/recipe-covers', {
			method: 'POST',
			headers: {
				Origin: 'http://localhost',
				'Content-Type': 'image/jpeg',
				'X-Flavorithm-Cover-Id': coverId,
				'X-Flavorithm-User-Id': joinedMember.id,
				'X-Flavorithm-Household-Id': host.householdId
			},
			body: new Uint8Array(storedBytes)
		})
	} as never);
	assert.equal(removedHttpResponse.status, 409);
	assert.equal((await removedHttpResponse.json()).code, 'identity_mismatch');

	// 7. Non-existent household rejects with 409 identity_mismatch even when userId is omitted.
	await assert.rejects(restoreVerifiedCover('non-existent-household-id', coverId, storedBytes), {
		status: 409,
		code: 'identity_mismatch'
	});
});

test('restoreVerifiedCover handles 250 already-stored covers at concurrency 3 without write locks or Sharp overhead', async () => {
	const { user } = await backend.registerUser(
		'Bench Cover User',
		'bench-cover-user@example.com',
		'secure bench cover password'
	);
	const baseJpeg = await sharp({
		create: { width: 320, height: 240, channels: 3, background: '#8a5a44' }
	})
		.jpeg({ quality: 80 })
		.toBuffer();

	const db = backend.getDatabase();
	const now = Date.now();
	const insertStmt = db.prepare(
		'INSERT INTO recipe_covers (household_id, id, bytes, created_at) VALUES (?, ?, ?, ?)'
	);
	const covers: Array<{ id: string; bytes: Uint8Array }> = [];
	for (let i = 0; i < 250; i++) {
		const payload = Buffer.concat([baseJpeg, Buffer.from([i & 0xff, (i >> 8) & 0xff])]);
		const id = createHash('sha256').update(payload).digest('hex');
		insertStmt.run(user.householdId, id, payload, now);
		covers.push({ id, bytes: payload });
	}

	const originalExec = db.exec.bind(db);
	let beginImmediateCount = 0;
	db.exec = ((sql: string) => {
		if (/BEGIN\s+IMMEDIATE/i.test(sql)) beginImmediateCount += 1;
		return originalExec(sql);
	}) as typeof db.exec;

	let nextIndex = 0;
	const startMs = performance.now();
	try {
		await Promise.all(
			Array.from({ length: 3 }, async () => {
				while (nextIndex < covers.length) {
					const cover = covers[nextIndex++];
					const restored = await restoreVerifiedCover(
						user.householdId,
						cover.id,
						cover.bytes,
						user.id
					);
					assert.equal(restored, `/api/recipe-covers/${cover.id}`);
				}
			})
		);
	} finally {
		db.exec = originalExec;
	}
	const elapsedMs = performance.now() - startMs;

	assert.equal(beginImmediateCount, 0);
	assert.ok(
		elapsedMs < 2000,
		`Expected 250 existing cover restores to short-circuit quickly, took ${elapsedMs.toFixed(2)} ms`
	);
});

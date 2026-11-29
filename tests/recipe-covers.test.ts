import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import sharp from 'sharp';
import { compile, parse, type AST } from 'svelte/compiler';
import { COVER_PATH, MAX_COVER_BYTES } from '../src/lib/cover-upload.ts';
import {
	MOBILE_CALENDAR_MEDIA_QUERY,
	dateKey,
	isMobileCalendarViewport,
	observeMobileCalendar,
	weekDatesForOffset
} from '../src/lib/planner.ts';
import {
	recipeCardCoverLoading,
	recipeCover,
	recipeImageError,
	recipePlaceholder
} from '../src/lib/recipe-cover.ts';
import type { Meal, Recipe } from '../src/lib/types.ts';
import { hasClass, queryAll, renderComponent } from './helpers/svelte-harness.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
process.env.FLAVORITHM_AUTH_MODE = 'local';
const backend = await import('../src/lib/server/db.ts');
const { handle } = await import('../src/hooks.server.ts');
const { storeCover, readCover } = await import('../src/lib/server/recipe-covers.ts');
const upload = await import('../src/routes/api/recipe-covers/+server.ts');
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
	const appCss = readFileSync('src/app.css', 'utf8');
	const mealPlannerSource = readFileSync('src/lib/components/MealPlanner.svelte', 'utf8');

	const sampleRecipe: Recipe = {
		id: 'pasta-1',
		title: 'Tomato pasta',
		description: 'Simple weeknight pasta.',
		image: '',
		time: 20,
		servings: 4,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: ['Quick'],
		ingredients: [{ name: 'pasta', quantity: 200, unit: 'g' }],
		steps: ['Boil and toss.'],
		nutrition: {
			calories: 380,
			fat: 8,
			saturatedFat: 1,
			sodium: 240,
			carbs: 62,
			fiber: 4,
			sugar: 5,
			protein: 12
		},
		saved: true
	};

	// 0. AST & SSR CSP verification: zero inline onerror attributes or this.__e=event handlers across all cover-bearing components.
	type ElementRecord = { node: AST.RegularElement; ancestors: AST.SvelteNode[] };
	function collectElements(source: string): ElementRecord[] {
		const ast = parse(source, { modern: true });
		const records: ElementRecord[] = [];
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
				records.push({ node: svelteNode as AST.RegularElement, ancestors });
			}
			for (const [key, value] of Object.entries(svelteNode)) {
				if (key === 'parent') continue;
				if (value && typeof value === 'object') walk(value, nextAncestors);
			}
		}
		walk(ast.fragment);
		return records;
	}

	function staticAttr(el: AST.RegularElement, name: string): string | undefined {
		const attr = el.attributes.find((item) => item.type === 'Attribute' && item.name === name);
		if (!attr || attr.type !== 'Attribute' || !Array.isArray(attr.value)) return undefined;
		const first = attr.value[0];
		return attr.value.length === 1 && first?.type === 'Text' ? first.data : undefined;
	}

	function rawDirective(source: string, el: AST.RegularElement, name: string): string | undefined {
		const directive = el.attributes.find(
			(item) => item.type === 'UseDirective' && item.name === name
		);
		if (!directive) return undefined;
		return source.slice(directive.start, directive.end);
	}

	const coverFiles = [
		'src/routes/+page.svelte',
		'src/lib/components/RecipeEditor.svelte',
		'src/lib/components/MealPlanner.svelte',
		'src/lib/components/MealModals.svelte'
	] as const;

	for (const file of coverFiles) {
		const source = readFileSync(file, 'utf8');
		for (const { node } of collectElements(source)) {
			assert.equal(
				node.attributes.find((item) => item.type === 'Attribute' && item.name === 'onerror'),
				undefined,
				`Expected no inline onerror attribute in ${file}`
			);
		}
		const serverJs = compile(source, { filename: file, generate: 'server' }).js.code;
		assert.doesNotMatch(serverJs, /\bon(?:error|load)="this\.__e=event"/);
	}

	const pageSource = readFileSync('src/routes/+page.svelte', 'utf8');
	const pageElements = collectElements(pageSource);
	const bannerVisual = pageElements.find(({ node }) =>
		(staticAttr(node, 'class') ?? '').split(/\s+/).includes('banner-visual')
	);
	assert.ok(bannerVisual, 'expected .banner-visual in +page.svelte');
	assert.equal(
		rawDirective(pageSource, bannerVisual.node, 'recipeCover'),
		"use:recipeCover={'/recipe-covers/garden.svg'}"
	);
	const imageOpen = pageElements.find(({ node }) =>
		(staticAttr(node, 'class') ?? '').split(/\s+/).includes('image-open')
	);
	assert.ok(imageOpen, 'expected .image-open in +page.svelte');
	assert.equal(rawDirective(pageSource, imageOpen.node, 'recipeCover'), 'use:recipeCover={recipe}');

	const editorSource = readFileSync('src/lib/components/RecipeEditor.svelte', 'utf8');
	const coverPicker = collectElements(editorSource).find(({ node }) =>
		(staticAttr(node, 'class') ?? '').split(/\s+/).includes('cover-picker')
	);
	assert.ok(coverPicker, 'expected .cover-picker in RecipeEditor.svelte');
	assert.match(
		rawDirective(editorSource, coverPicker.node, 'recipeCover') ?? '',
		/use:recipeCover=\{\{\s*id:\s*draft\.id,\s*title:\s*draft\.title,\s*tags:\s*draft\.tags,\s*image:\s*draft\.image\s*\}\}/s
	);

	// 1. MealModals .pick-list scrollport covers match 75x60 CSS and defer offscreen loads.
	const pickListRender = renderComponent('#lib/components/MealModals.svelte', {
		modal: 'pickRecipe',
		recipes: [sampleRecipe]
	});
	const pickListContainer = queryAll(pickListRender.doc, (el) => hasClass(el, 'pick-list'))[0];
	assert.ok(pickListContainer, 'expected .pick-list container in MealModals.svelte');
	const pickListImg = queryAll(pickListContainer, (el) => el.tag === 'img')[0];
	assert.ok(pickListImg, 'expected cover <img> inside .pick-list');
	assert.equal(pickListImg.attrs.get('loading'), 'lazy');
	assert.equal(pickListImg.attrs.get('decoding'), 'async');
	assert.equal(pickListImg.attrs.get('width'), '75');
	assert.equal(pickListImg.attrs.get('height'), '60');
	assert.equal(pickListImg.attrs.get('src'), '/recipe-covers/pasta.svg');
	assert.match(appCss, /\.pick-list img\s*\{[^}]*height:\s*60px;[^}]*width:\s*75px;/s);

	// 2. MealPlanner desktop (> 650px): .calendar-meal and .cooked-history-row covers lazy load with declared dimensions.
	const mondayKey = dateKey(weekDatesForOffset(0)[0]!);
	const meals: Meal[] = [
		{
			id: 'cal-1',
			date: mondayKey,
			slot: 'Dinner',
			recipeId: sampleRecipe.id,
			servings: 4
		},
		{
			id: 'hist-1',
			date: '2026-11-10',
			slot: 'Dinner',
			recipeId: sampleRecipe.id,
			servings: 4,
			completedAt: '2026-11-10T18:30:00.000Z'
		}
	];

	const desktopPlanner = renderComponent(
		'#lib/components/MealPlanner.svelte',
		{
			recipes: [sampleRecipe],
			meals
		},
		{
			matchMedia: { [MOBILE_CALENDAR_MEDIA_QUERY]: false }
		}
	);
	const desktopCalendarMeal = queryAll(desktopPlanner.doc, (el) =>
		hasClass(el, 'calendar-meal')
	)[0];
	assert.ok(desktopCalendarMeal, 'expected .calendar-meal in MealPlanner desktop render');
	const desktopCalendarImg = queryAll(desktopCalendarMeal, (el) => el.tag === 'img')[0];
	assert.ok(desktopCalendarImg, 'expected cover <img> inside desktop .calendar-meal');
	assert.equal(desktopCalendarImg.attrs.get('loading'), 'lazy');
	assert.equal(desktopCalendarImg.attrs.get('decoding'), 'async');
	assert.equal(desktopCalendarImg.attrs.get('width'), '180');
	assert.equal(desktopCalendarImg.attrs.get('height'), '65');
	assert.equal(desktopCalendarImg.attrs.get('src'), '/recipe-covers/pasta.svg');
	assert.match(appCss, /\.calendar-meal img\s*\{[^}]*width:\s*100%;[^}]*height:\s*65px;/s);
	assert.match(
		appCss,
		/@media \(max-width: 650px\)\s*\{[\s\S]*?\.calendar-meal img\s*\{\s*display:\s*none;\s*\}/
	);
	assert.match(
		appCss,
		/@media \(max-height: 500px\) and \(orientation: landscape\)\s*\{[\s\S]*?\.calendar-meal img\s*\{\s*display:\s*none;\s*\}/
	);

	const historyRow = queryAll(desktopPlanner.doc, (el) => hasClass(el, 'cooked-history-row'))[0];
	assert.ok(historyRow, 'expected .cooked-history-row in MealPlanner render');
	const historyImg = queryAll(historyRow, (el) => el.tag === 'img')[0];
	assert.ok(historyImg, 'expected cover <img> inside .cooked-history-row');
	assert.equal(historyImg.attrs.get('loading'), 'lazy');
	assert.equal(historyImg.attrs.get('decoding'), 'async');
	assert.equal(historyImg.attrs.get('width'), '54');
	assert.equal(historyImg.attrs.get('height'), '48');
	assert.equal(historyImg.attrs.get('src'), '/recipe-covers/pasta.svg');
	assert.match(
		mealPlannerSource,
		/\.cooked-history-row img\s*\{[^}]*width:\s*54px;[^}]*height:\s*48px;/s
	);

	// 3. MealPlanner mobile (<= 650px): suppresses hidden .calendar-meal thumbnails while keeping .cooked-history-row cover.
	const mobilePlanner = renderComponent(
		'#lib/components/MealPlanner.svelte',
		{
			recipes: [sampleRecipe],
			meals
		},
		{
			matchMedia: { [MOBILE_CALENDAR_MEDIA_QUERY]: true }
		}
	);
	const mobileCalendarMeal = queryAll(mobilePlanner.doc, (el) => hasClass(el, 'calendar-meal'))[0];
	assert.ok(mobileCalendarMeal, 'expected .calendar-meal in MealPlanner mobile render');
	assert.equal(
		queryAll(mobileCalendarMeal, (el) => el.tag === 'img').length,
		0,
		'mobile .calendar-meal must omit hidden cover <img>'
	);
	const mobileHistoryRow = queryAll(mobilePlanner.doc, (el) =>
		hasClass(el, 'cooked-history-row')
	)[0];
	assert.ok(mobileHistoryRow);
	assert.equal(queryAll(mobileHistoryRow, (el) => el.tag === 'img').length, 1);

	// 4. Recipe grid cover loading helper keeps eager loading for the first 3 cards and lazy thereafter.
	assert.equal(recipeCardCoverLoading(0), 'eager');
	assert.equal(recipeCardCoverLoading(1), 'eager');
	assert.equal(recipeCardCoverLoading(2), 'eager');
	assert.equal(recipeCardCoverLoading(3), 'lazy');
	assert.equal(recipeCardCoverLoading(12), 'lazy');

	// 5. Execute isMobileCalendarViewport & observeMobileCalendar against mock windows.
	assert.equal(isMobileCalendarViewport(null), false);
	assert.equal(isMobileCalendarViewport({}), false);
	let observed = true;
	const noopCleanup = observeMobileCalendar((next) => {
		observed = next;
	}, {});
	assert.equal(observed, false);
	noopCleanup();

	// Suppresses below/at 650px or short-height landscape, mounts immediately when resized out, and cleans up on unmount.
	let matches = true;
	const listeners = new Set<() => void>();
	const queries: string[] = [];
	const mockWindow = {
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
	};

	assert.equal(isMobileCalendarViewport(mockWindow), true);
	let mobileCalendar = false;
	const cleanup = observeMobileCalendar((next) => {
		mobileCalendar = next;
	}, mockWindow);
	assert.ok(
		queries.every(
			(q) => q === '(max-width: 650px), (max-height: 500px) and (orientation: landscape)'
		)
	);
	assert.equal(listeners.size, 1);
	assert.equal(mobileCalendar, true);

	matches = false;
	for (const listener of listeners) listener();
	assert.equal(mobileCalendar, false);

	matches = true;
	for (const listener of listeners) listener();
	assert.equal(mobileCalendar, true);

	cleanup();
	assert.equal(listeners.size, 0);
	matches = false;
	for (const listener of listeners) listener();
	assert.equal(mobileCalendar, true);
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

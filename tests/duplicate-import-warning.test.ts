import assert from 'node:assert/strict';
import test from 'node:test';
import { render } from 'svelte/server';
import * as dataMod from '../src/lib/data.ts';
import * as importSessionMod from '../src/lib/import-session.ts';
import type { Recipe } from '../src/lib/types.ts';
import {
	accessibleName,
	buildIdMap,
	hasClass,
	parseHtml,
	queryAll,
	visibleText
} from './helpers/html-aria.ts';
import {
	compileSvelteClient,
	compileSvelteServer,
	componentModule,
	createPageModulePreset,
	injectScriptHook,
	loadSvelteServerComponent,
	readRepoFile,
	type ServerComponent
} from './helpers/svelte-vm-registry.ts';

function compileNoWarnings(source: string, filename: string): string {
	compileSvelteClient(source, filename);
	return compileSvelteServer(source, filename);
}

function loadServerComponent(
	serverJs: string,
	modMap: Record<string, unknown>,
	extraGlobals: Record<string, unknown> = {}
): ServerComponent {
	return loadSvelteServerComponent(
		serverJs,
		modMap,
		{
			Date,
			Intl,
			Map,
			Set,
			Number,
			String,
			Boolean,
			Array,
			Object,
			Math,
			JSON,
			RegExp,
			Error,
			RangeError,
			Promise,
			URL,
			Response,
			Request,
			crypto,
			console,
			setTimeout,
			clearTimeout,
			...extraGlobals
		},
		'duplicate-import-warning-test.mjs'
	);
}

function buildSavedRecipe(overrides: Partial<Recipe> = {}): Recipe {
	return {
		id: 'saved-tomato-beans',
		title: 'Tomato butter beans with garlicky toast',
		description: 'Creamy braised butter beans.',
		image: '',
		time: 25,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Mediterranean',
		tags: ['Dinner'],
		ingredients: [{ name: 'butter beans', quantity: 400, unit: 'g' }],
		steps: ['Simmer tomatoes and butter beans.'],
		nutrition: {
			calories: 420,
			fat: 12,
			saturatedFat: 2,
			sodium: 580,
			carbs: 54,
			fiber: 12,
			sugar: 8,
			protein: 18
		},
		source: 'https://recipes.example.com/tomato-butter-beans/',
		saved: true,
		...overrides
	};
}

test('RecipeImport renders duplicate warning banner and relabels buttons on capture and draft review', () => {
	const formFieldSource = readRepoFile('src/lib/components/FormField.svelte');
	const searchPickerSource = readRepoFile('src/lib/components/SearchPicker.svelte');
	const recipeImportSource = readRepoFile('src/lib/components/RecipeImport.svelte');

	const baseMods = createPageModulePreset();
	const FormField = loadServerComponent(
		compileNoWarnings(formFieldSource, 'FormField.svelte'),
		baseMods
	);
	const SearchPicker = loadServerComponent(
		compileNoWarnings(searchPickerSource, 'SearchPicker.svelte'),
		baseMods
	);
	const RecipeImport = loadServerComponent(
		compileNoWarnings(recipeImportSource, 'RecipeImport.svelte'),
		{
			...baseMods,
			'./FormField.svelte': componentModule(FormField),
			'#lib/components/SearchPicker.svelte': componentModule(SearchPicker)
		}
	);

	const saved = buildSavedRecipe();
	const unsaved = buildSavedRecipe({
		id: 'unsaved-pasta',
		title: 'Lemon Garlic Pasta',
		source: 'https://recipes.example.com/lemon-garlic-pasta',
		saved: false
	});
	const savedRecipes = [saved, unsaved];

	// 1. Capture view with matching URL (including tracking params and hash)
	{
		const session = {
			...importSessionMod.emptyImportSession(),
			url: 'https://recipes.example.com/tomato-butter-beans?utm_source=digest&fbclid=123#card'
		};
		const { body } = render(RecipeImport, {
			props: {
				session,
				savedRecipes,
				openSavedRecipe: () => {},
				capture: async () => null,
				save: () => {},
				dictate: () => {}
			}
		});
		const doc = parseHtml(body);
		const notices = queryAll(doc, (el) => hasClass(el, 'duplicate-recipe-notice'));
		assert.equal(notices.length, 1, 'capture view renders inline duplicate notice');
		const noticeText = visibleText(notices[0]!);
		assert.match(noticeText, /Already in your collection: Tomato butter beans with garlicky toast/);
		assert.match(noticeText, /Open saved recipe/);

		const submitBtn = queryAll(
			doc,
			(el) => el.tag === 'button' && el.attrs.get('type') === 'submit'
		)[0]!;
		assert.equal(visibleText(submitBtn), 'Create duplicate draft');
	}

	// 2. Capture view with non-matching / unsaved URL shows no warning banner
	{
		const session = {
			...importSessionMod.emptyImportSession(),
			url: 'https://recipes.example.com/lemon-garlic-pasta'
		};
		const { body } = render(RecipeImport, {
			props: {
				session,
				savedRecipes,
				openSavedRecipe: () => {},
				capture: async () => null,
				save: () => {},
				dictate: () => {}
			}
		});
		const doc = parseHtml(body);
		assert.equal(queryAll(doc, (el) => hasClass(el, 'duplicate-recipe-notice')).length, 0);
		const submitBtn = queryAll(
			doc,
			(el) => el.tag === 'button' && el.attrs.get('type') === 'submit'
		)[0]!;
		assert.equal(visibleText(submitBtn), 'Create recipe draft');
	}

	// 3. Draft review view matching by canonical URL or normalized title relabels Save button
	for (const draftCase of [
		{
			label: 'URL match',
			draft: buildSavedRecipe({
				id: 'draft-1',
				title: 'Different Draft Name',
				source: 'https://recipes.example.com/tomato-butter-beans?gclid=42'
			})
		},
		{
			label: 'title match',
			draft: buildSavedRecipe({
				id: 'draft-2',
				title: '  TOMATO BUTTER BEANS WITH GARLICKY TOAST | Food Blog ',
				source: undefined
			})
		}
	]) {
		const session = {
			...importSessionMod.emptyImportSession(),
			draft: draftCase.draft,
			reviewingDraft: true
		};
		const { body } = render(RecipeImport, {
			props: {
				session,
				savedRecipes,
				openSavedRecipe: () => {},
				capture: async () => null,
				save: () => {},
				dictate: () => {}
			}
		});
		const doc = parseHtml(body);
		const notices = queryAll(doc, (el) => hasClass(el, 'duplicate-recipe-notice'));
		assert.equal(notices.length, 1, `review view renders duplicate notice for ${draftCase.label}`);
		assert.match(
			visibleText(notices[0]!),
			/Already in your collection: Tomato butter beans with garlicky toast/
		);
		const submitBtn = queryAll(
			doc,
			(el) => el.tag === 'button' && el.attrs.get('type') === 'submit'
		)[0]!;
		assert.equal(visibleText(submitBtn), 'Save duplicate copy');
	}
});

test('Find recipes online renders Open saved for matching URLs and openSavedRecipe preserves ImportSession', () => {
	const pageSource = readRepoFile('src/routes/+page.svelte');
	const modalDialogSource = readRepoFile('src/lib/components/ModalDialog.svelte');
	const formFieldSource = readRepoFile('src/lib/components/FormField.svelte');
	const dialogCloseSource = readRepoFile('src/lib/components/DialogCloseButton.svelte');

	const baseMods = createPageModulePreset();
	const DialogCloseButton = loadServerComponent(
		compileNoWarnings(dialogCloseSource, 'DialogCloseButton.svelte'),
		baseMods
	);
	const ModalDialog = loadServerComponent(
		compileNoWarnings(modalDialogSource, 'ModalDialog.svelte'),
		{
			...baseMods,
			'./DialogCloseButton.svelte': componentModule(DialogCloseButton),
			'#lib/components/DialogCloseButton.svelte': componentModule(DialogCloseButton)
		}
	);
	const FormField = loadServerComponent(
		compileNoWarnings(formFieldSource, 'FormField.svelte'),
		baseMods
	);

	type PageHarnessApi = {
		kitchen: ReturnType<typeof dataMod.createNewUserState>;
		modal: string;
		selectedId: string | null;
		searchResults: { title: string; url: string; description: string }[];
		importSession: importSessionMod.ImportSession;
		openSavedRecipe: (recipeId: string) => void;
	};

	const hookedSource = injectScriptHook(
		pageSource,
		`(globalThis as any).__dupTestConfigure?.({
			get kitchen() { return kitchen; },
			set kitchen(v) { kitchen = v; },
			get modal() { return modal; },
			set modal(v) { modal = v; },
			get selectedId() { return selectedId; },
			set selectedId(v) { selectedId = v; },
			get searchResults() { return searchResults; },
			set searchResults(v) { searchResults = v; },
			get importSession() { return importSession; },
			set importSession(v) { importSession = v; },
			openSavedRecipe
		});`,
		'src/routes/+page.svelte'
	);

	const saved = buildSavedRecipe();
	let capturedApi: PageHarnessApi | null = null;
	const Page = loadServerComponent(
		compileNoWarnings(hookedSource, '+page.svelte'),
		{
			...baseMods,
			'#lib/components/ModalDialog.svelte': componentModule(ModalDialog),
			'#lib/components/FormField.svelte': componentModule(FormField),
			'#lib/components/DialogCloseButton.svelte': componentModule(DialogCloseButton)
		},
		{
			__dupTestConfigure: (api: PageHarnessApi) => {
				capturedApi = api;
				api.kitchen = {
					...dataMod.createNewUserState(),
					recipes: [saved]
				};
				api.modal = 'search';
				api.importSession = {
					...importSessionMod.emptyImportSession(),
					url: 'https://recipes.example.com/tomato-butter-beans',
					text: 'Keep my draft notes'
				};
				api.searchResults = [
					{
						title: 'Tomato Butter Beans',
						url: 'https://recipes.example.com/tomato-butter-beans?utm_source=search#top',
						description: 'Already saved link'
					},
					{
						title: 'Crispy Chickpea Bowl',
						url: 'https://recipes.example.com/crispy-chickpea-bowl',
						description: 'New recipe link'
					}
				];
			}
		}
	);

	const { body } = render(Page, {
		props: {
			data: {
				authMode: 'local',
				loginUrl: null,
				logoutUrl: null
			}
		}
	});
	const doc = parseHtml(body);
	const idMap = buildIdMap(doc);
	const rowButtons = queryAll(doc, (el) => hasClass(el, 'web-result')).map(
		(row) => queryAll(row, (el) => el.tag === 'button')[0]!
	);
	assert.equal(rowButtons.length, 2);

	// Matched row shows Open saved with WCAG 2.5.3 compliant accessible name
	assert.equal(visibleText(rowButtons[0]!), 'Open saved');
	assert.equal(
		accessibleName(rowButtons[0]!, idMap),
		'Open saved Tomato butter beans with garlicky toast'
	);

	// Unmatched row keeps Import recipe
	assert.equal(visibleText(rowButtons[1]!), 'Import recipe');
	assert.equal(accessibleName(rowButtons[1]!, idMap), 'Import recipe Crispy Chickpea Bowl');

	// Calling openSavedRecipe closes modal, opens RecipeDetail for saved.id, and preserves importSession
	assert.ok(capturedApi);
	const api = capturedApi as PageHarnessApi;
	api.openSavedRecipe(saved.id);
	assert.equal(api.modal, '');
	assert.equal(api.selectedId, saved.id);
	assert.equal(api.importSession.text, 'Keep my draft notes');
	assert.equal(api.importSession.url, 'https://recipes.example.com/tomato-butter-beans');
});

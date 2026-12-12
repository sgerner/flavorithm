import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as svelte from 'svelte';
import { compile } from 'svelte/compiler';
import ts from 'typescript';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as searchPickerMod from '../src/lib/search-picker.ts';
import {
	PICKER_VISIBLE_LIMIT,
	activeOptionId,
	escapePickerState,
	filterPickerOptions,
	focusPickerState,
	inputPickerState,
	resolvePickerPlaceholder,
	resolvePickerValue,
	stepPickerActive,
	type PickerOption
} from '../src/lib/search-picker.ts';

const nodeRequire = createRequire(import.meta.url);
const svelteInternalClient = nodeRequire('svelte/internal/client') as Record<string, unknown>;

const options: PickerOption[] = [
	{
		id: 'chatgpt',
		label: 'ChatGPT subscription',
		detail: 'Authorize your ChatGPT plan · no API key'
	},
	{
		id: 'openai',
		label: 'OpenAI',
		detail: '4 models · API key',
		searchText: 'openai gpt-5 o3'
	},
	{
		id: 'anthropic',
		label: 'Anthropic',
		detail: '3 models · API key',
		searchText: 'anthropic claude sonnet'
	},
	{
		id: 'azure',
		label: 'Azure',
		detail: 'Integration not yet supported',
		searchText: 'azure gpt-5',
		disabled: true,
		searchOnly: true
	}
];

test('focus retains selected combobox value while listing all non-searchOnly options until typing begins', () => {
	const focused = focusPickerState();
	assert.equal(focused.open, true);
	assert.equal(focused.filtering, false);
	assert.equal(
		resolvePickerValue({
			options,
			value: 'openai',
			fallback: 'openai',
			query: focused.query,
			filtering: focused.filtering
		}),
		'OpenAI'
	);
	assert.equal(
		resolvePickerValue({
			options,
			value: 'custom-model',
			fallback: 'custom-model',
			query: focused.query,
			filtering: focused.filtering
		}),
		'custom-model'
	);
	assert.deepEqual(
		filterPickerOptions(options, 'OpenAI', focused.filtering).map((option) => option.id),
		['chatgpt', 'openai', 'anthropic']
	);

	const typing = inputPickerState('claude');
	assert.equal(typing.filtering, true);
	assert.equal(
		resolvePickerValue({
			options,
			value: 'openai',
			fallback: 'openai',
			query: typing.query,
			filtering: typing.filtering
		}),
		'claude'
	);
	assert.deepEqual(
		filterPickerOptions(options, typing.query, typing.filtering).map((option) => option.id),
		['anthropic']
	);

	const cleared = inputPickerState('');
	assert.equal(
		resolvePickerValue({
			options,
			value: 'openai',
			fallback: 'openai',
			query: cleared.query,
			filtering: cleared.filtering
		}),
		''
	);
	assert.equal(PICKER_VISIBLE_LIMIT, 80);
});

test('ArrowDown and ArrowUp start at list boundaries, wrap cleanly, and skip disabled options', () => {
	const list: PickerOption[] = [
		{ id: 'first', label: 'First' },
		{ id: 'disabled-mid', label: 'Disabled middle', disabled: true },
		{ id: 'last', label: 'Last' }
	];

	let active = -1;
	active = stepPickerActive(list, active, 'ArrowUp');
	assert.equal(active, 2);
	active = stepPickerActive(list, active, 'ArrowUp');
	assert.equal(active, 0);
	active = stepPickerActive(list, active, 'ArrowUp');
	assert.equal(active, 2);

	active = -1;
	active = stepPickerActive(list, active, 'ArrowDown');
	assert.equal(active, 0);
	active = stepPickerActive(list, active, 'ArrowDown');
	assert.equal(active, 2);
	active = stepPickerActive(list, active, 'ArrowDown');
	assert.equal(active, 0);

	const edgeDisabled: PickerOption[] = [
		{ id: 'd0', label: 'Disabled 0', disabled: true },
		{ id: 'enabled', label: 'Enabled' },
		{ id: 'd2', label: 'Disabled 2', disabled: true }
	];
	assert.equal(stepPickerActive(edgeDisabled, -1, 'ArrowDown'), 1);
	assert.equal(stepPickerActive(edgeDisabled, -1, 'ArrowUp'), 1);
	assert.equal(stepPickerActive(edgeDisabled, 1, 'ArrowDown'), 1);
	assert.equal(stepPickerActive(edgeDisabled, 1, 'ArrowUp'), 1);
});

test('disabled-only and empty queries keep active at -1 and omit aria-activedescendant', () => {
	const azureMatches = filterPickerOptions(options, 'azure', true);
	assert.deepEqual(
		azureMatches.map((option) => option.id),
		['azure']
	);
	assert.equal(azureMatches[0].disabled, true);

	const downActive = stepPickerActive(azureMatches, -1, 'ArrowDown');
	const upActive = stepPickerActive(azureMatches, -1, 'ArrowUp');
	assert.equal(downActive, -1);
	assert.equal(upActive, -1);
	assert.equal(activeOptionId('picker', true, false, azureMatches, downActive), undefined);
	assert.equal(activeOptionId('picker', true, false, azureMatches, 0), undefined);
	assert.equal(activeOptionId('picker', false, false, options, 0), undefined);
	assert.equal(activeOptionId('picker', true, true, options, 0), undefined);
	assert.equal(activeOptionId('picker', true, false, options, 1), 'picker-option-1');

	const noMatches = filterPickerOptions(options, 'nonexistent-provider', true);
	assert.deepEqual(noMatches, []);
	assert.equal(stepPickerActive(noMatches, -1, 'ArrowDown'), -1);
	assert.equal(stepPickerActive(noMatches, -1, 'ArrowUp'), -1);
});

test('Escape resets open and filtering state when active, and leaves collapsed state unhandled to bubble', () => {
	const filteringState = { ...inputPickerState('open'), active: 1 };
	const dismissed = escapePickerState(filteringState);
	assert.equal(dismissed.handled, true);
	assert.deepEqual(dismissed.state, {
		open: false,
		filtering: false,
		query: '',
		active: -1
	});
	assert.equal(
		resolvePickerValue({
			options,
			value: 'openai',
			fallback: 'openai',
			query: dismissed.state.query,
			filtering: dismissed.state.filtering
		}),
		'OpenAI'
	);

	const openUnfiltered = focusPickerState();
	const closedFromFocus = escapePickerState(openUnfiltered);
	assert.equal(closedFromFocus.handled, true);
	assert.equal(closedFromFocus.state.open, false);

	const collapsedAgain = escapePickerState(closedFromFocus.state);
	assert.equal(collapsedAgain.handled, false);

	const closedButFiltering = escapePickerState({ open: false, filtering: true });
	assert.equal(closedButFiltering.handled, true);
	assert.equal(closedButFiltering.state.filtering, false);
});

test('multi-filter fallback renders via placeholder while keeping blurred and focused input values empty', () => {
	const basePlaceholder = 'Filter by tag or cuisine';

	// 2+ active filters pass value='' and fallback='2 filters active'
	assert.equal(
		resolvePickerValue({
			options,
			value: '',
			fallback: '2 filters active',
			query: '',
			filtering: false
		}),
		''
	);
	assert.equal(
		resolvePickerPlaceholder({
			placeholder: basePlaceholder,
			value: '',
			fallback: '2 filters active'
		}),
		'2 filters active'
	);

	// Focusing without typing keeps input empty and lists all non-searchOnly options
	const focused = focusPickerState();
	assert.equal(
		resolvePickerValue({
			options,
			value: '',
			fallback: '2 filters active',
			query: focused.query,
			filtering: focused.filtering
		}),
		''
	);
	assert.deepEqual(
		filterPickerOptions(options, '', focused.filtering).map((option) => option.id),
		['chatgpt', 'openai', 'anthropic']
	);

	// Typing into the multi-filter combobox displays the typed query
	const typed = inputPickerState('open');
	assert.equal(
		resolvePickerValue({
			options,
			value: '',
			fallback: '2 filters active',
			query: typed.query,
			filtering: typed.filtering
		}),
		'open'
	);

	// Single active filter uses base placeholder and displays matched option label
	assert.equal(
		resolvePickerPlaceholder({
			placeholder: basePlaceholder,
			value: 'openai',
			fallback: ''
		}),
		basePlaceholder
	);
	assert.equal(
		resolvePickerValue({
			options,
			value: 'openai',
			fallback: '',
			query: '',
			filtering: false
		}),
		'OpenAI'
	);
});

test('queryMode keeps idle input empty across 0, 1, and 2+ filters and surfaces active count in placeholder', () => {
	const basePlaceholder = 'Tag or cuisine…';
	const facetOptions: PickerOption[] = [
		{ id: 'all', label: 'All tags & cuisines', selected: false },
		{ id: 'cuisine:asian-inspired', label: 'Asian-inspired', selected: true },
		{ id: 'tag:vegan', label: 'vegan', selected: false }
	];

	// 0 active filters: base placeholder, empty value
	assert.equal(
		resolvePickerPlaceholder({
			placeholder: basePlaceholder,
			options: [
				{ id: 'all', label: 'All tags & cuisines', selected: true },
				{ id: 'cuisine:asian-inspired', label: 'Asian-inspired', selected: false }
			],
			value: '',
			fallback: '',
			queryMode: true
		}),
		basePlaceholder
	);
	assert.equal(
		resolvePickerValue({
			options: facetOptions,
			value: '',
			fallback: '',
			query: '',
			filtering: false,
			queryMode: true
		}),
		''
	);

	// 1 active filter (e.g. Asian-inspired): placeholder '1 filter active', idle value '' (never 'Asian-inspired')
	assert.equal(
		resolvePickerPlaceholder({
			placeholder: basePlaceholder,
			options: facetOptions,
			value: 'cuisine:asian-inspired',
			fallback: '',
			queryMode: true
		}),
		'1 filter active'
	);
	assert.equal(
		resolvePickerValue({
			options: facetOptions,
			value: 'cuisine:asian-inspired',
			fallback: '',
			query: '',
			filtering: false,
			queryMode: true
		}),
		''
	);

	// Selecting Asian-inspired then typing 'v' searches 'v' (not 'Asian-inspiredv')
	const typedV = inputPickerState('v');
	assert.equal(
		resolvePickerValue({
			options: facetOptions,
			value: 'cuisine:asian-inspired',
			fallback: '',
			query: typedV.query,
			filtering: typedV.filtering,
			queryMode: true
		}),
		'v'
	);
	assert.deepEqual(
		filterPickerOptions(facetOptions, typedV.query, typedV.filtering).map((o) => o.id),
		['tag:vegan']
	);

	// 2+ active filters: placeholder '2 filters active', idle value '', Backspace on empty input stays empty
	assert.equal(
		resolvePickerPlaceholder({
			placeholder: basePlaceholder,
			options: facetOptions.map((o) => (o.id === 'all' ? o : { ...o, selected: true })),
			value: '',
			fallback: '2 filters active',
			queryMode: true
		}),
		'2 filters active'
	);
	assert.equal(
		resolvePickerValue({
			options: facetOptions,
			value: '',
			fallback: '2 filters active',
			query: '',
			filtering: false,
			queryMode: true
		}),
		''
	);
});

test('SearchPicker.svelte selects resolved input after single-value pick and Escape revert while keeping queryMode input empty', async () => {
	const source = readFileSync(
		new URL('../src/lib/components/SearchPicker.svelte', import.meta.url),
		'utf8'
	);
	const scriptEnd = source.indexOf('</script>', source.indexOf('<script lang="ts">'));
	const hookedScript =
		source.slice(0, scriptEnd) +
		`\n\t(globalThis as any).__onSearchPickerInit?.({
		setInputEl: (el: HTMLInputElement) => { inputEl = el; },
		choose,
		keyboard,
		focusInput: (el: HTMLInputElement) => {
			selectingOnFocus = !queryMode;
			({ open, filtering, query, active } = focusPickerState());
			if (!queryMode) el.select();
		},
		typeInput: (val: string) => {
			selectingOnFocus = false;
			({ open, filtering, query, active } = inputPickerState(val));
		},
		getState: () => ({
			open,
			filtering,
			query,
			active,
			resolvedValue: resolvePickerValue({
				options,
				value,
				fallback,
				query,
				filtering,
				queryMode,
				selectedPrefix
			}),
			resolvedPlaceholder: resolvePickerPlaceholder({ placeholder, options, value, fallback, queryMode })
		})
	});\n</script>`;

	const compiled = compile(hookedScript, { filename: 'SearchPicker.svelte', generate: 'client' });
	assert.equal(compiled.warnings.length, 0);
	const clientJs = ts.transpileModule(compiled.js.code, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	}).outputText;

	let selectCount = 0;
	const mockInput = {
		value: '',
		select: () => {
			selectCount += 1;
		}
	} as unknown as HTMLInputElement;
	const mockDocument = {
		activeElement: mockInput as unknown
	};
	const disposes: Array<() => void> = [];

	const mountPicker = (props: Record<string, unknown>) => {
		let api: any = null;
		const exports: { default?: any } = {};
		const sandbox: Record<string, unknown> = {
			exports,
			require: (id: string) => {
				if (id === 'svelte') return svelte;
				if (id === 'svelte/internal/client') return svelteInternalClient;
				if (id.startsWith('svelte/internal/')) return {};
				if (id === '@lucide/svelte') return new Proxy({}, { get: () => () => {} });
				if (id === '#lib/motion.ts') return { revealMotion: () => ({}) };
				if (id === '#lib/form-validation.ts') return formValidationMod;
				if (id === '#lib/search-picker.ts') return searchPickerMod;
				throw new Error(`Unexpected import ${id}`);
			},
			document: mockDocument,
			CSS: { escape: (s: string) => s },
			Promise,
			Boolean,
			String,
			Number,
			Array,
			Object,
			Set,
			Map,
			__onSearchPickerInit: (captured: any) => {
				api = captured;
			}
		};
		sandbox.globalThis = sandbox;
		runInNewContext(clientJs, sandbox);
		const dispose = (svelteInternalClient as any).effect_root(() => {
			exports.default(null, props);
		});
		disposes.push(dispose);
		assert.ok(api, 'expected SearchPicker script init');
		api.setInputEl(mockInput);
		(svelteInternalClient as any).flush();
		return api;
	};

	try {
		// 1. Single-value picker (AIConnection provider/model): picking an option selects resolved text after tick()
		let chosenProvider = 'chatgpt';
		const singleApi = mountPicker({
			label: 'Provider',
			placeholder: 'Search providers',
			options,
			get value() {
				return chosenProvider;
			},
			onselect: (id: string) => {
				chosenProvider = id;
			}
		});
		selectCount = 0;
		mockDocument.activeElement = mockInput;
		singleApi.focusInput(mockInput);
		(svelteInternalClient as any).flush();
		assert.equal(selectCount, 1, 'initial focus selects resolved label in single-value mode');

		singleApi.typeInput('open');
		(svelteInternalClient as any).flush();
		assert.equal(singleApi.getState().resolvedValue, 'open');
		singleApi.choose(options[1]!);
		(svelteInternalClient as any).flush();
		assert.equal(chosenProvider, 'openai');
		assert.equal(singleApi.getState().resolvedValue, 'OpenAI');
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(
			selectCount,
			2,
			'choosing an option selects resolved label so next keystroke replaces it'
		);

		// Escape after typing also selects reverted label when input remains focused
		singleApi.typeInput('anth');
		(svelteInternalClient as any).flush();
		assert.equal(singleApi.getState().resolvedValue, 'anth');
		await singleApi.keyboard({
			key: 'Escape',
			preventDefault: () => {},
			stopPropagation: () => {}
		});
		(svelteInternalClient as any).flush();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(singleApi.getState().resolvedValue, 'OpenAI');
		assert.equal(selectCount, 3, 'Escape revert re-selects resolved label');

		// 2. queryMode picker (.recipe-facet-picker): never populates or selects input on focus/pick, keeps placeholder count
		let selectedFacet = 'cuisine:asian-inspired';
		const facetOpts: PickerOption[] = [
			{ id: 'all', label: 'All tags & cuisines', selected: false },
			{ id: 'cuisine:asian-inspired', label: 'Asian-inspired', selected: true },
			{ id: 'tag:vegan', label: 'vegan', selected: false }
		];
		const queryApi = mountPicker({
			label: 'Filter by tag or cuisine',
			placeholder: 'Tag or cuisine…',
			queryMode: true,
			options: facetOpts,
			get value() {
				return selectedFacet;
			},
			onselect: (id: string) => {
				selectedFacet = id;
			}
		});
		selectCount = 0;
		mockInput.value = 'v';
		queryApi.focusInput(mockInput);
		(svelteInternalClient as any).flush();
		assert.equal(selectCount, 0, 'queryMode does not call select() on focus');
		assert.equal(queryApi.getState().resolvedValue, '');
		assert.equal(queryApi.getState().resolvedPlaceholder, '1 filter active');

		queryApi.choose(facetOpts[2]!);
		(svelteInternalClient as any).flush();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(selectCount, 0, 'queryMode does not call select() after picking');
		assert.equal(mockInput.value, '', 'queryMode clears transient DOM input value after picking');

		// 3. selectedPrefix and keyboard Delete removal for Cookbooks picker
		assert.equal(
			resolvePickerValue({
				options: [{ id: 'sf-1', label: 'Weeknight 30m', removable: true }],
				value: 'sf-1',
				selectedPrefix: 'Cookbooks: '
			}),
			'Cookbooks: Weeknight 30m'
		);
		const removedIds: string[] = [];
		let cookbookOpts: PickerOption[] = [
			{ id: 'sf-1', label: 'Weeknight 30m', detail: '6 recipes', removable: true },
			{ id: 'sf-2', label: 'High protein vegetarian', detail: '4 recipes', removable: true }
		];
		const cookbookApi = mountPicker({
			label: 'Cookbooks',
			placeholder: 'Cookbooks',
			icon: 'book',
			selectedPrefix: 'Cookbooks: ',
			get options() {
				return cookbookOpts;
			},
			value: 'sf-1',
			onselect: () => {},
			onremove: (id: string) => {
				removedIds.push(id);
				cookbookOpts = cookbookOpts.filter((item) => item.id !== id);
			}
		});
		assert.equal(cookbookApi.getState().resolvedValue, 'Cookbooks: Weeknight 30m');
		cookbookApi.focusInput(mockInput);
		(svelteInternalClient as any).flush();

		// Editing a nonempty filter query must NOT remove the highlighted option on Delete or Backspace
		cookbookApi.typeInput('week');
		(svelteInternalClient as any).flush();
		await cookbookApi.keyboard({
			key: 'ArrowDown',
			preventDefault: () => {},
			stopPropagation: () => {}
		});
		let prevented = false;
		await cookbookApi.keyboard({
			key: 'Delete',
			preventDefault: () => {
				prevented = true;
			},
			stopPropagation: () => {}
		});
		assert.equal(
			prevented,
			false,
			'Delete while editing a nonempty filter query should not preventDefault'
		);
		assert.deepEqual(
			removedIds,
			[],
			'Delete while editing a nonempty filter query must not remove the active cookbook'
		);
		await cookbookApi.keyboard({
			key: 'Backspace',
			preventDefault: () => {
				prevented = true;
			},
			stopPropagation: () => {}
		});
		assert.equal(
			prevented,
			false,
			'Backspace while editing a nonempty filter query should not preventDefault'
		);
		assert.deepEqual(
			removedIds,
			[],
			'Backspace while editing a nonempty filter query must not remove the active cookbook'
		);

		// Clearing the filter query allows Delete to remove the highlighted cookbook
		cookbookApi.typeInput('');
		(svelteInternalClient as any).flush();
		await cookbookApi.keyboard({
			key: 'ArrowDown',
			preventDefault: () => {},
			stopPropagation: () => {}
		});
		await cookbookApi.keyboard({
			key: 'Delete',
			preventDefault: () => {
				prevented = true;
			},
			stopPropagation: () => {}
		});
		assert.equal(prevented, true, 'Delete with empty query should preventDefault');
		assert.deepEqual(removedIds, ['sf-1']);

		// Re-focusing without typing also allows Backspace to remove the highlighted cookbook
		prevented = false;
		cookbookApi.focusInput(mockInput);
		(svelteInternalClient as any).flush();
		await cookbookApi.keyboard({
			key: 'ArrowDown',
			preventDefault: () => {},
			stopPropagation: () => {}
		});
		await cookbookApi.keyboard({
			key: 'Backspace',
			preventDefault: () => {
				prevented = true;
			},
			stopPropagation: () => {}
		});
		assert.equal(prevented, true, 'Backspace when not filtering should preventDefault');
		assert.deepEqual(removedIds, ['sf-1', 'sf-2']);
	} finally {
		for (const dispose of disposes) dispose();
	}
});

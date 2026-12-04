import assert from 'node:assert/strict';
import test from 'node:test';
import { createNewUserState, seedRecipes } from '#lib/data.ts';
import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import {
	appendImportTranscript,
	applyImportedRecipeSave,
	buildImportCaptureRequest,
	canAppendImportTranscript,
	clearImportLinkInPlace,
	clearImportSourceInPlace,
	cloneImportSession,
	emptyImportSession,
	hasUnsavedImportContent,
	isReviewingImportDraft,
	isUnavailableImportPageError,
	MAX_IMPORT_TEXT_LENGTH,
	recordImportUrlFailure,
	replaceImportSessionWithUrl,
	type ImportSession
} from '#lib/import-session.ts';
import { MAX_RECIPES } from '#lib/recipe-collection.ts';
import { createDraftBaseline } from '#lib/recipe-draft.ts';
import type { Recipe } from '#lib/types.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const { validateAppState } = await import('#lib/server/db.ts');

const makeRecipe = (id: string, overrides: Partial<Recipe> = {}): Recipe => ({
	...structuredClone(seedRecipes[0]),
	id,
	...overrides
});

test('online search import over an empty session loads the link without offering undo', () => {
	const initial = emptyImportSession();
	assert.equal(hasUnsavedImportContent(initial), false);

	const { session, previous } = replaceImportSessionWithUrl(
		initial,
		'https://example.com/recipes/lemon-pasta'
	);
	assert.equal(session.url, 'https://example.com/recipes/lemon-pasta');
	assert.equal(session.text, '');
	assert.equal(session.photo, '');
	assert.equal(session.draft, null);
	assert.equal(session.reviewingDraft, false);
	assert.equal(previous, null);

	const repeated = replaceImportSessionWithUrl(session, 'https://example.com/recipes/lemon-pasta');
	assert.equal(repeated.previous, null);
});

test('online search import over active draft/photo offers undo restoring url, text, photo, draft, notes, and view', () => {
	const draft = makeRecipe('draft-1', { title: 'Roasted Cauliflower Tacos', servings: 4 });
	const baseline = createDraftBaseline(draft);
	draft.servings = 6;
	const activeReview: ImportSession = {
		url: 'https://example.com/recipes/cauliflower-tacos',
		text: 'cauliflower, lime, warm tortillas',
		photo:
			'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==',
		photoName: 'tacos-card.png',
		draft,
		baseline,
		assumptions: ['Assumed 2 tsp cumin', 'Estimated 4 servings'],
		reviewingDraft: true
	};

	const replaced = replaceImportSessionWithUrl(
		activeReview,
		'https://example.com/recipes/tomato-soup'
	);
	assert.equal(replaced.session.url, 'https://example.com/recipes/tomato-soup');
	assert.equal(replaced.session.text, '');
	assert.equal(replaced.session.photo, '');
	assert.equal(replaced.session.draft, null);
	assert.equal(isReviewingImportDraft(replaced.session), false);
	assert.ok(replaced.previous);

	// Mutating the original draft after replacement cannot corrupt the undo snapshot.
	draft.title = 'Mutated title';
	const restoredReview = cloneImportSession(replaced.previous);
	assert.equal(restoredReview.url, 'https://example.com/recipes/cauliflower-tacos');
	assert.equal(restoredReview.text, 'cauliflower, lime, warm tortillas');
	assert.equal(restoredReview.photoName, 'tacos-card.png');
	assert.equal(restoredReview.photo.startsWith('data:image/png;base64,'), true);
	assert.equal(restoredReview.draft?.title, 'Roasted Cauliflower Tacos');
	assert.equal(restoredReview.draft?.servings, 6);
	assert.equal(restoredReview.baseline?.servings, 4);
	assert.deepEqual(restoredReview.assumptions, ['Assumed 2 tsp cumin', 'Estimated 4 servings']);
	assert.equal(isReviewingImportDraft(restoredReview), true);

	// Also preserves source-screen view when user had navigated Back before importing from search.
	const activeSourceView: ImportSession = { ...restoredReview, reviewingDraft: false };
	const replacedFromSource = replaceImportSessionWithUrl(
		activeSourceView,
		'https://example.com/recipes/chili'
	);
	assert.ok(replacedFromSource.previous);
	const restoredSource = cloneImportSession(replacedFromSource.previous);
	assert.equal(restoredSource.draft?.title, 'Roasted Cauliflower Tacos');
	assert.equal(isReviewingImportDraft(restoredSource), false);
});

test('import workspace remembers source screen vs review screen across closes and reopens', () => {
	const session = emptyImportSession();
	assert.equal(isReviewingImportDraft(session), false);

	// Generating a draft switches to review.
	session.draft = makeRecipe('draft-2', { title: 'Herb Risotto' });
	session.assumptions = ['Assumed arborio rice'];
	session.reviewingDraft = true;
	assert.equal(isReviewingImportDraft(cloneImportSession(session)), true);

	// Navigating Back switches to source while keeping draft & assumptions across dialog reopen.
	session.reviewingDraft = false;
	const reopenedOnSource = cloneImportSession(session);
	assert.equal(isReviewingImportDraft(reopenedOnSource), false);
	assert.equal(reopenedOnSource.draft?.title, 'Herb Risotto');
	assert.deepEqual(reopenedOnSource.assumptions, ['Assumed arborio rice']);

	// Returning to reviewed draft restores review across dialog reopen.
	reopenedOnSource.reviewingDraft = true;
	assert.equal(isReviewingImportDraft(cloneImportSession(reopenedOnSource)), true);
});

test('voice dictation appends on source view even with a draft and ignores late transcripts on review or close', () => {
	const voiceDraft = makeRecipe('draft-voice');
	const session: ImportSession = {
		url: '',
		text: '2 cups chickpeas',
		photo: '',
		photoName: '',
		draft: voiceDraft,
		baseline: createDraftBaseline(voiceDraft),
		assumptions: ['Assumed cooked chickpeas'],
		reviewingDraft: false
	};

	assert.equal(
		canAppendImportTranscript({
			modal: 'import',
			currentSession: session,
			startedSession: session,
			currentUserId: 'user-1',
			startedUserId: 'user-1'
		}),
		true
	);
	session.text = appendImportTranscript(session.text, 'add smoked paprika and lemon zest');
	assert.equal(session.text, '2 cups chickpeas\nadd smoked paprika and lemon zest');

	// Switching to review screen blocks late transcripts.
	session.reviewingDraft = true;
	assert.equal(
		canAppendImportTranscript({
			modal: 'import',
			currentSession: session,
			startedSession: session,
			currentUserId: 'user-1',
			startedUserId: 'user-1'
		}),
		false
	);

	// Closing dialog blocks late transcripts even when on source view.
	session.reviewingDraft = false;
	assert.equal(
		canAppendImportTranscript({
			modal: '',
			currentSession: session,
			startedSession: session,
			currentUserId: 'user-1',
			startedUserId: 'user-1'
		}),
		false
	);

	// Replacing session or changing account blocks late transcripts.
	assert.equal(
		canAppendImportTranscript({
			modal: 'import',
			currentSession: emptyImportSession(),
			startedSession: session,
			currentUserId: 'user-1',
			startedUserId: 'user-1'
		}),
		false
	);
	assert.equal(
		canAppendImportTranscript({
			modal: 'import',
			currentSession: session,
			startedSession: session,
			currentUserId: 'user-2',
			startedUserId: 'user-1'
		}),
		false
	);

	// Enforces 20,000-character ceiling.
	const oversized = appendImportTranscript('a'.repeat(19_995), '1234567890');
	assert.equal(oversized.length, MAX_IMPORT_TEXT_LENGTH);
	assert.equal(oversized, `${'a'.repeat(19_995)}\n1234`);
});

test('clearing source removes only text and photo while preserving draft, estimate notes, and session identity', () => {
	const keptDraft = makeRecipe('draft-keep', { title: 'Shakshuka', servings: 4 });
	const keptBaseline = createDraftBaseline(keptDraft);
	const session: ImportSession = {
		url: 'https://example.com/shakshuka',
		text: 'old pasted notes',
		photo: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
		photoName: 'notes.jpg',
		draft: keptDraft,
		baseline: keptBaseline,
		assumptions: ['Assumed 4 large eggs'],
		reviewingDraft: false
	};
	const originalReference = session;

	clearImportSourceInPlace(session);
	assert.equal(session, originalReference);
	assert.equal(session.url, '');
	assert.equal(session.text, '');
	assert.equal(session.photo, '');
	assert.equal(session.photoName, '');
	assert.equal(session.draft?.title, 'Shakshuka');
	assert.deepEqual(session.baseline, keptBaseline);
	assert.deepEqual(session.assumptions, ['Assumed 4 large eggs']);
	assert.equal(isReviewingImportDraft(session), false);

	// Discard draft resets everything.
	const discarded = emptyImportSession();
	assert.deepEqual(discarded, {
		url: '',
		text: '',
		photo: '',
		photoName: '',
		draft: null,
		baseline: null,
		assumptions: [],
		reviewingDraft: false
	});
});

test('saving an imported recipe offers undo restoring prior recipes, replaced entries, and review draft', () => {
	const kitchen = createNewUserState();
	const originalTarget = structuredClone(kitchen.recipes[2]);
	const replacementBaseline = createDraftBaseline(
		makeRecipe(originalTarget.id, { servings: 2, ingredients: originalTarget.ingredients })
	);
	const replacementDraft = makeRecipe(originalTarget.id, {
		title: 'Accidentally Replaced Soup',
		image: '/legacy/placeholder.svg',
		servings: 6,
		importNotes: ['Estimated 1 tbsp olive oil'],
		saved: true
	});
	const session: ImportSession = {
		url: 'https://example.com/soup',
		text: 'make it extra garlicky',
		photo: '',
		photoName: '',
		draft: replacementDraft,
		baseline: replacementBaseline,
		assumptions: ['Estimated 1 tbsp olive oil'],
		reviewingDraft: true
	};

	const applied = applyImportedRecipeSave(kitchen, session, replacementDraft);
	assert.equal(applied.saved.nutritionStale, true);
	assert.equal(applied.nextRecipes.length, kitchen.recipes.length);
	assert.equal(applied.nextRecipes[0].id, originalTarget.id);
	assert.equal(applied.nextRecipes[0].title, 'Accidentally Replaced Soup');
	assert.deepEqual(applied.nextSession, emptyImportSession());

	// Simulate client sanitizeKitchenState + server /api/state validation round-trip (which normalizes bounds and key ordering).
	const syncedKitchen = sanitizeKitchenState(
		validateAppState(sanitizeKitchenState({ ...kitchen, recipes: applied.nextRecipes }))
	);
	assert.ok(syncedKitchen);

	const rolledBack = applied.rollback(syncedKitchen);
	assert.equal(rolledBack.ok, true);
	if (rolledBack.ok) {
		assert.deepEqual(rolledBack.kitchen.recipes, kitchen.recipes);
		assert.equal(rolledBack.kitchen.recipes[2].id, originalTarget.id);
		assert.equal(rolledBack.kitchen.recipes[2].title, originalTarget.title);
		assert.equal(rolledBack.session.draft?.title, 'Accidentally Replaced Soup');
		assert.equal(rolledBack.session.baseline?.servings, 2);
		assert.equal(rolledBack.session.url, 'https://example.com/soup');
		assert.equal(rolledBack.session.text, 'make it extra garlicky');
		assert.deepEqual(rolledBack.session.assumptions, ['Estimated 1 tbsp olive oil']);
		assert.equal(isReviewingImportDraft(rolledBack.session), true);
	}
});

test('save undo keeps newer kitchen edits when the kitchen changes before undo', () => {
	const kitchen = createNewUserState();
	const imported = makeRecipe('new-import', { title: 'Crispy Tofu Bowl', saved: true });
	const session: ImportSession = {
		url: '',
		text: 'tofu, rice, cucumber',
		photo: '',
		photoName: '',
		draft: imported,
		baseline: createDraftBaseline(imported),
		assumptions: [],
		reviewingDraft: true
	};

	const applied = applyImportedRecipeSave(kitchen, session, imported);
	const editedKitchen = {
		...kitchen,
		recipes: applied.nextRecipes,
		pantry: [{ id: 'p-1', name: 'tofu', quantity: 1, unit: 'piece', category: 'Protein' }]
	};

	const rolledBack = applied.rollback(editedKitchen);
	assert.deepEqual(rolledBack, { ok: false });

	// Full collection still throws cleanly before mutating state.
	const fullKitchen = {
		...kitchen,
		recipes: Array.from({ length: MAX_RECIPES }, (_, i) => makeRecipe(`r-${i}`))
	};
	assert.throws(() => applyImportedRecipeSave(fullKitchen, session, imported), /250 recipes/);
});

test('per-field link clear preserves text and photo, Clear returns an undoable snapshot, and retrying a failed URL sends sourceUrl attribution', () => {
	assert.equal(clearImportSourceInPlace(emptyImportSession()), null);

	const session: ImportSession = {
		url: 'https://blocked.example.com/chili',
		text: '',
		photo: '',
		photoName: '',
		draft: null,
		baseline: null,
		assumptions: [],
		reviewingDraft: false
	};

	// First attempt sends url and records the attempted standalone URL.
	const firstAttempt = buildImportCaptureRequest(session);
	assert.deepEqual(firstAttempt, {
		input: { url: 'https://blocked.example.com/chili', prompt: '' },
		attemptedUrl: 'https://blocked.example.com/chili'
	});
	recordImportUrlFailure(session, firstAttempt.attemptedUrl);
	assert.equal(session.failedUrl, 'https://blocked.example.com/chili');

	// Retrying the same failed URL with pasted text sends sourceUrl without url.
	session.text = '1 lb beef, 2 cans beans, simmer 30 minutes.';
	session.photo = 'data:image/png;base64,iVBORw0KGgo=';
	session.photoName = 'chili-card.png';
	const retryWithFallback = buildImportCaptureRequest(session);
	assert.deepEqual(retryWithFallback, {
		input: {
			sourceUrl: 'https://blocked.example.com/chili',
			prompt: '1 lb beef, 2 cans beans, simmer 30 minutes.',
			image: 'data:image/png;base64,iVBORw0KGgo='
		}
	});
	assert.equal('url' in retryWithFallback.input, false);

	// Per-field link clear removes url and failedUrl while leaving text and photo intact.
	clearImportLinkInPlace(session);
	assert.equal(session.url, '');
	assert.equal(session.failedUrl, undefined);
	assert.equal(session.text, '1 lb beef, 2 cans beans, simmer 30 minutes.');
	assert.equal(session.photo, 'data:image/png;base64,iVBORw0KGgo=');
	assert.equal(session.photoName, 'chili-card.png');

	// Full Clear returns a snapshot that restores all cleared inputs on Undo.
	session.url = 'https://recipes.example.com/stew';
	const snapshot = clearImportSourceInPlace(session);
	assert.ok(snapshot);
	assert.equal(session.url, '');
	assert.equal(session.text, '');
	assert.equal(session.photo, '');
	assert.equal(session.photoName, '');
	const restored = cloneImportSession(snapshot);
	assert.equal(restored.url, 'https://recipes.example.com/stew');
	assert.equal(restored.text, '1 lb beef, 2 cans beans, simmer 30 minutes.');
	assert.equal(restored.photo, 'data:image/png;base64,iVBORw0KGgo=');
	assert.equal(restored.photoName, 'chili-card.png');
});

test('isUnavailableImportPageError distinguishes unavailable pages from rejected URLs, cancellations, and auth/provider failures', () => {
	// Genuine unavailable-page errors -> true
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(new Error('Recipe page returned status 403.'), { status: 502 })
		),
		true
	);
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(new Error('Recipe page request timed out.'), { status: 504 })
		),
		true
	);
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(new Error('The selected page did not return HTML.'), { status: 415 })
		),
		true
	);
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(new Error('Recipe page is larger than 1 MB.'), { status: 413 })
		),
		true
	);
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(new Error('The selected page does not contain readable recipe content.'), {
				status: 422
			})
		),
		true
	);
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(
				new Error(
					'Could not read the linked webpage. Connect a model in Settings to create a draft from your notes, or try another link.'
				),
				{ status: 422, code: 'page_unavailable_ai_required' }
			)
		),
		true
	);
	assert.equal(isUnavailableImportPageError(new TypeError('fetch failed')), true);

	// Cancelled requests -> false
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(new Error('Recipe page returned status 502.'), { status: 502 }),
			true
		),
		false
	);
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(new Error('The AI request was cancelled.'), {
				status: 499,
				code: 'request_cancelled'
			})
		),
		false
	);
	const abortErr = new Error('The operation was aborted.');
	abortErr.name = 'AbortError';
	assert.equal(isUnavailableImportPageError(abortErr), false);

	// Rejected URLs (400) -> false
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(new Error('Recipe page URL must resolve to a public address.'), { status: 400 })
		),
		false
	);

	// Readable unstructured page needing AI connection, auth, quota, or upstream provider errors -> false
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(
				new Error(
					'This page does not include structured recipe data. Connect a model in Settings to extract it, or paste the recipe text.'
				),
				{ status: 422, code: 'ai_connection_required' }
			)
		),
		false
	);
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(new Error('Request is too large.'), { status: 413 })
		),
		false
	);
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(new Error('OpenAI request failed with status 502.'), {
				status: 502,
				code: 'upstream_error'
			})
		),
		false
	);
	assert.equal(
		isUnavailableImportPageError(
			Object.assign(new Error('OpenAI request timed out.'), { status: 504, code: 'timeout' })
		),
		false
	);
	for (const status of [401, 403, 404, 409, 429, 500, 503]) {
		assert.equal(
			isUnavailableImportPageError(Object.assign(new Error('Non-page failure'), { status })),
			false,
			`expected false for HTTP ${status}`
		);
	}
});

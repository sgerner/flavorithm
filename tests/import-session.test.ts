import assert from 'node:assert/strict';
import test from 'node:test';
import { createNewUserState, seedRecipes } from '#lib/data.ts';
import { sanitizeKitchenState } from '#lib/guest-storage.ts';
import {
	appendImportTranscript,
	applyApprovedNutrition,
	applyGeneratedBatchSave,
	applyImportedRecipeSave,
	applyPreparedImportDraft,
	canAppendImportTranscript,
	clearImportSourceInPlace,
	cloneImportSession,
	emptyGeneratedBatch,
	emptyImportSession,
	hasUnsavedImportContent,
	isReviewingGeneratedBatch,
	isReviewingImportDraft,
	MAX_IMPORT_ADJUSTMENTS_LENGTH,
	MAX_IMPORT_TEXT_LENGTH,
	replaceImportSessionWithUrl,
	snapshotImportDraftForUndo,
	snapshotImportForCaptureUndo,
	stableKitchenSnapshot,
	stageGeneratedRecipes,
	toggleGeneratedCandidate,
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

test('stageGeneratedRecipes, toggleGeneratedCandidate, and applyGeneratedBatchSave save only selected candidates, enforce 250 cap, and verify snapshot on undo', () => {
	const kitchen = createNewUserState();
	const c1 = makeRecipe('ai-1', {
		title: 'Charred Broccoli Noodle Bowl',
		saved: false,
		nutrition: {
			calories: 0,
			fat: 0,
			saturatedFat: 0,
			sodium: 0,
			carbs: 0,
			fiber: 0,
			sugar: 0,
			protein: 0
		}
	});
	const c2 = makeRecipe('ai-2', { title: 'Unselected Lentil Soup', saved: false });
	const c3 = makeRecipe('ai-3', { title: 'Crispy Chickpea Flatbread', saved: false });

	const staged = stageGeneratedRecipes([c1, c2, c3]);
	assert.equal(isReviewingGeneratedBatch(staged), true);
	assert.deepEqual(staged.selectedIds, ['ai-1', 'ai-2', 'ai-3']);
	assert.equal(staged.candidates[0]?.provenance, 'ai-generated');

	staged.selectedIds = toggleGeneratedCandidate(staged.selectedIds, 'ai-2');
	assert.deepEqual(staged.selectedIds, ['ai-1', 'ai-3']);

	assert.throws(
		() => applyGeneratedBatchSave(kitchen, { ...staged, selectedIds: [] }, 'quick bowls'),
		/Select at least one recipe/
	);

	// Enforce 250-recipe collection cap before mutating state; allow partial selection that fits.
	const nearFullKitchen = {
		...kitchen,
		recipes: Array.from({ length: MAX_RECIPES - 1 }, (_, i) => makeRecipe(`existing-${i}`))
	};
	assert.throws(
		() => applyGeneratedBatchSave(nearFullKitchen, staged, 'quick bowls'),
		/250 recipes/
	);
	const singleSelected = applyGeneratedBatchSave(
		nearFullKitchen,
		{ ...staged, selectedIds: ['ai-1'] },
		'quick bowls'
	);
	assert.equal(singleSelected.nextRecipes.length, MAX_RECIPES);

	const applied = applyGeneratedBatchSave(kitchen, staged, 'spicy pantry dinner');
	assert.equal(applied.savedRecipes.length, 2);
	assert.equal(applied.savedRecipes[0]?.id, 'ai-1');
	assert.equal(applied.savedRecipes[0]?.saved, true);
	assert.equal(applied.savedRecipes[0]?.nutritionStale, true);
	assert.equal(applied.savedRecipes[1]?.id, 'ai-3');
	assert.equal(applied.savedRecipes[1]?.nutritionStale, false);
	assert.equal(
		applied.nextRecipes.some((item) => item.id === 'ai-2'),
		false
	);
	assert.deepEqual(applied.nextBatch, emptyGeneratedBatch());

	const syncedKitchen = sanitizeKitchenState(
		validateAppState(sanitizeKitchenState({ ...kitchen, recipes: applied.nextRecipes }))
	);
	const rolledBack = applied.rollback(syncedKitchen);
	assert.equal(rolledBack.ok, true);
	if (rolledBack.ok) {
		assert.deepEqual(rolledBack.kitchen.recipes, kitchen.recipes);
		assert.equal(isReviewingGeneratedBatch(rolledBack.batch), true);
		assert.equal(rolledBack.batch.candidates.length, 3);
		assert.deepEqual(rolledBack.batch.selectedIds, ['ai-1', 'ai-3']);
		assert.equal(rolledBack.prompt, 'spicy pantry dinner');
	}

	const mutatedKitchen = {
		...kitchen,
		recipes: applied.nextRecipes,
		pantry: [{ id: 'p-new', name: 'garlic', quantity: 3, unit: 'clove', category: 'Produce' }]
	};
	assert.deepEqual(applied.rollback(mutatedKitchen), { ok: false });
});

test('applyApprovedNutrition validates flat NutritionSchema, updates matching recipe.id, clears nutritionStale, and verifies snapshot on undo', () => {
	const kitchen = createNewUserState();
	kitchen.recipes = [
		makeRecipe('r-first', { title: 'First Dish', nutritionStale: false }),
		makeRecipe('r-target', { title: 'Target Dish', nutritionStale: true }),
		makeRecipe('r-third', { title: 'Third Dish', nutritionStale: false })
	];
	const originalTargetNutrition = structuredClone(kitchen.recipes[1].nutrition);

	const flatEstimate: Recipe['nutrition'] = {
		calories: 515,
		fat: 18,
		saturatedFat: 4,
		sodium: 490,
		carbs: 61,
		fiber: 9,
		sugar: 6,
		protein: 24
	};

	assert.throws(() => applyApprovedNutrition(kitchen, 'r-target', undefined), /expected format/);
	assert.throws(
		() => applyApprovedNutrition(kitchen, 'r-target', { nutrition: flatEstimate }),
		/expected format/
	);
	assert.throws(
		() => applyApprovedNutrition(kitchen, 'missing-id', flatEstimate),
		/Could not find/
	);

	const applied = applyApprovedNutrition(kitchen, 'r-target', flatEstimate);
	assert.deepEqual(applied.updated.nutrition, flatEstimate);
	assert.equal(applied.updated.nutritionStale, false);
	assert.deepEqual(applied.nextRecipes[0], kitchen.recipes[0]);
	assert.deepEqual(applied.nextRecipes[2], kitchen.recipes[2]);
	assert.deepEqual(applied.nextRecipes[1]?.nutrition, flatEstimate);
	assert.equal(applied.nextRecipes[1]?.nutritionStale, false);

	const syncedKitchen = sanitizeKitchenState(
		validateAppState(sanitizeKitchenState({ ...kitchen, recipes: applied.nextRecipes }))
	);
	const rolledBack = applied.rollback(syncedKitchen);
	assert.equal(rolledBack.ok, true);
	if (rolledBack.ok) {
		assert.deepEqual(rolledBack.kitchen.recipes[1]?.nutrition, originalTargetNutrition);
		assert.equal(rolledBack.kitchen.recipes[1]?.nutritionStale, true);
		assert.deepEqual(rolledBack.nutrition, flatEstimate);
	}

	const mutatedKitchen = {
		...kitchen,
		recipes: applied.nextRecipes,
		pantry: [{ id: 'p-1', name: 'olive oil', quantity: 1, unit: 'tbsp', category: 'Pantry' }]
	};
	assert.deepEqual(applied.rollback(mutatedKitchen), { ok: false });
});

test('save undo restores attached session photo, promoted cover path, and cover removal opt-out state', () => {
	const kitchen = createNewUserState();
	const coverPath = `/api/recipe-covers/${'b'.repeat(64)}`;
	const baseDraft = makeRecipe('photo-import-1', {
		title: 'Charred Broccoli Pasta',
		image: '',
		saved: false
	});
	const baseline = createDraftBaseline(baseDraft);
	const photoDataUrl =
		'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//aAAgBAQABPxA=';

	// Case 1: Attached photo was promoted to /api/recipe-covers/<sha256> at save time.
	const promotedSession: ImportSession = {
		url: '',
		text: 'broccoli, orecchiette, chili flakes',
		photo: photoDataUrl,
		photoName: 'dinner-plate.jpg',
		draft: structuredClone(baseDraft),
		baseline,
		assumptions: ['Estimated 2 tbsp olive oil'],
		reviewingDraft: true
	};
	const savedWithPromotedCover = {
		...structuredClone(baseDraft),
		image: coverPath,
		importNotes: ['Estimated 2 tbsp olive oil']
	};
	const appliedPromoted = applyImportedRecipeSave(kitchen, promotedSession, savedWithPromotedCover);
	assert.equal(appliedPromoted.saved.image, coverPath);
	assert.deepEqual(appliedPromoted.nextSession, emptyImportSession());

	const syncedPromoted = sanitizeKitchenState(
		validateAppState(sanitizeKitchenState({ ...kitchen, recipes: appliedPromoted.nextRecipes }))
	);
	assert.ok(syncedPromoted);
	// Background sync / getState populates preferences.ratings = {} when no ratings exist yet.
	const syncedWithEmptyRatings = {
		...syncedPromoted,
		preferences: { ...syncedPromoted.preferences, ratings: {} }
	};
	const rolledBackPromoted = appliedPromoted.rollback(syncedWithEmptyRatings);
	assert.equal(rolledBackPromoted.ok, true);
	if (rolledBackPromoted.ok) {
		assert.equal(rolledBackPromoted.session.photo, photoDataUrl);
		assert.equal(rolledBackPromoted.session.photoName, 'dinner-plate.jpg');
		assert.equal(rolledBackPromoted.session.draft?.image, coverPath);
		assert.equal(rolledBackPromoted.session.skipPhotoCover, undefined);
		assert.equal(isReviewingImportDraft(rolledBackPromoted.session), true);
	}

	// Case 2: User removed the promoted photo cover before saving; Undo keeps skipPhotoCover: true.
	const optedOutSession: ImportSession = {
		...promotedSession,
		draft: structuredClone(baseDraft),
		skipPhotoCover: true
	};
	const appliedOptedOut = applyImportedRecipeSave(kitchen, optedOutSession, {
		...structuredClone(baseDraft),
		image: ''
	});
	const rolledBackOptedOut = appliedOptedOut.rollback({
		...kitchen,
		recipes: appliedOptedOut.nextRecipes
	});
	assert.equal(rolledBackOptedOut.ok, true);
	if (rolledBackOptedOut.ok) {
		assert.equal(rolledBackOptedOut.session.photo, photoDataUrl);
		assert.equal(rolledBackOptedOut.session.draft?.image, '');
		assert.equal(rolledBackOptedOut.session.skipPhotoCover, true);

		clearImportSourceInPlace(rolledBackOptedOut.session);
		assert.equal(rolledBackOptedOut.session.photo, '');
		assert.equal(rolledBackOptedOut.session.skipPhotoCover, undefined);
	}
});

test('applyPreparedImportDraft snapshots replaced drafts and scopes rollback against later imports, input edits, and household switches', () => {
	// 1. Empty session does not offer replacement undo.
	const initial = emptyImportSession();
	initial.text = 'chickpeas, lemon, spinach';
	assert.equal(snapshotImportDraftForUndo(initial), null);

	const firstDraft = makeRecipe('draft-a', {
		title: 'Lemon Chickpea Skillet',
		servings: 2,
		tags: ['weeknight', 'vegetarian']
	});
	const firstApplied = applyPreparedImportDraft(
		initial,
		{ recipe: firstDraft, assumptions: ['Assumed drained chickpeas'] },
		{ owner: 'user-1:hh-1' }
	);
	assert.equal(firstApplied.canUndo, false);
	assert.deepEqual(firstApplied.rollback(initial, { currentOwner: 'user-1:hh-1' }), { ok: false });
	assert.equal(initial.draft?.title, 'Lemon Chickpea Skillet');
	assert.equal(isReviewingImportDraft(initial), true);

	// 2. User edits Draft A, navigates Back, updates prompt, and prepares Draft B -> undo restores Draft A.
	initial.draft!.servings = 4;
	initial.draft!.tags = ['weeknight', 'meal-prep'];
	initial.reviewingDraft = false;
	initial.text = 'creamy mushroom pasta';
	const previousSnapshot = snapshotImportDraftForUndo(initial);
	assert.ok(previousSnapshot);

	const secondDraft = makeRecipe('draft-b', {
		title: 'Creamy Mushroom Pasta',
		servings: 3,
		tags: ['comfort']
	});
	const secondApplied = applyPreparedImportDraft(
		initial,
		{ recipe: secondDraft, assumptions: ['Estimated 2 tbsp parmesan'] },
		{ previousSnapshot, owner: 'user-1:hh-1' }
	);
	assert.equal(secondApplied.canUndo, true);
	assert.equal(initial.draft?.title, 'Creamy Mushroom Pasta');

	// Navigating Back without changing inputs still allows rolling back Draft B -> Draft A once.
	const backView = { ...cloneImportSession(initial), reviewingDraft: false };
	const restored = secondApplied.rollback(backView, { currentOwner: 'user-1:hh-1' });
	assert.equal(restored.ok, true);
	if (restored.ok) {
		assert.equal(restored.session.draft?.title, 'Lemon Chickpea Skillet');
		assert.equal(restored.session.draft?.servings, 4);
		assert.deepEqual(restored.session.draft?.tags, ['weeknight', 'meal-prep']);
		assert.equal(restored.session.baseline?.servings, 2);
		assert.deepEqual(restored.session.assumptions, ['Assumed drained chickpeas']);
		assert.equal(restored.session.reviewingDraft, true);
	}
	// Repeat rollback is rejected once consumed.
	assert.deepEqual(secondApplied.rollback(initial, { currentOwner: 'user-1:hh-1' }), {
		ok: false
	});

	// 3. Household or account switch blocks rollback even if session snapshot matches.
	const ownerScoped = applyPreparedImportDraft(
		initial,
		{ recipe: secondDraft, assumptions: [] },
		{ previousSnapshot, owner: 'user-1:hh-1' }
	);
	assert.deepEqual(ownerScoped.rollback(initial, { currentOwner: 'user-1:hh-2' }), { ok: false });
	assert.deepEqual(ownerScoped.rollback(initial, { currentOwner: 'guest:' }), { ok: false });

	// 4. Editing the replacement draft, editing source inputs, discarding, or running a later import blocks rollback.
	const editedDraftSession = cloneImportSession(initial);
	editedDraftSession.draft!.title = 'Edited Mushroom Pasta';
	assert.deepEqual(ownerScoped.rollback(editedDraftSession, { currentOwner: 'user-1:hh-1' }), {
		ok: false
	});

	const editedSourceSession = cloneImportSession(initial);
	editedSourceSession.reviewingDraft = false;
	editedSourceSession.text = 'fresh current input';
	assert.deepEqual(ownerScoped.rollback(editedSourceSession, { currentOwner: 'user-1:hh-1' }), {
		ok: false
	});

	assert.deepEqual(ownerScoped.rollback(emptyImportSession(), { currentOwner: 'user-1:hh-1' }), {
		ok: false
	});

	// Invalidating (e.g. when a later import runs, even with identical recipe payload) blocks rollback.
	const repeatedFirst = applyPreparedImportDraft(
		initial,
		{ recipe: secondDraft, assumptions: [] },
		{ previousSnapshot, owner: 'user-1:hh-1' }
	);
	const repeatedSecond = applyPreparedImportDraft(
		initial,
		{ recipe: secondDraft, assumptions: [] },
		{ owner: 'user-1:hh-1' }
	);
	assert.deepEqual(
		repeatedFirst.rollback(initial, { currentOwner: 'user-1:hh-1' }),
		{ ok: false },
		'later import on same session must invalidate earlier undo even with identical recipe payload'
	);
	assert.equal(repeatedSecond.rollback(initial, { currentOwner: 'user-1:hh-1' }).ok, true);

	// Clearing source in place invalidates active undo even if source fields are restored.
	const beforeClear = applyPreparedImportDraft(
		initial,
		{ recipe: secondDraft, assumptions: [] },
		{ previousSnapshot, owner: 'user-1:hh-1' }
	);
	const savedText = initial.text;
	clearImportSourceInPlace(initial);
	initial.text = savedText;
	assert.deepEqual(beforeClear.rollback(initial, { currentOwner: 'user-1:hh-1' }), { ok: false });

	// replaceImportSessionWithUrl rollback is also scoped to owner, untouched session, and single use.
	const replacedUrl = replaceImportSessionWithUrl(initial, 'https://example.com/fresh-pasta', {
		owner: 'user-1:hh-1'
	});
	assert.ok(replacedUrl.previous);
	assert.deepEqual(replacedUrl.rollback(replacedUrl.session, { currentOwner: 'user-1:hh-2' }), {
		ok: false
	});
	const editedUrlSession = { ...cloneImportSession(replacedUrl.session), text: 'added notes' };
	assert.deepEqual(replacedUrl.rollback(editedUrlSession, { currentOwner: 'user-1:hh-1' }), {
		ok: false
	});
	const urlRolledBack = replacedUrl.rollback(replacedUrl.session, { currentOwner: 'user-1:hh-1' });
	assert.equal(urlRolledBack.ok, true);
	if (urlRolledBack.ok) {
		assert.equal(urlRolledBack.session.draft?.title, 'Creamy Mushroom Pasta');
	}
	assert.deepEqual(replacedUrl.rollback(replacedUrl.session, { currentOwner: 'user-1:hh-1' }), {
		ok: false
	});
});

test('automatic search capture carries the replaced import through to draft undo', () => {
	const owner = 'cook:household';
	const handwritten = { ...emptyImportSession(), text: 'Grandma’s recipe notes' };
	const replaced = replaceImportSessionWithUrl(handwritten, 'https://example.com/soup', { owner });
	assert.equal(snapshotImportForCaptureUndo(replaced.session, 'other:household'), null);

	const previousSnapshot = snapshotImportForCaptureUndo(replaced.session, owner);
	const applied = applyPreparedImportDraft(
		replaced.session,
		{ recipe: makeRecipe('soup'), assumptions: [] },
		{ owner, previousSnapshot }
	);
	assert.equal(applied.canUndo, true);
	assert.deepEqual(replaced.rollback(replaced.session, { currentOwner: owner }), { ok: false });
	assert.deepEqual(applied.rollback(replaced.session, { currentOwner: owner }), {
		ok: true,
		session: handwritten
	});
});

test('ImportSession tracks adjustments across unsaved checks, cloning, Clear, URL replacement, and undo snapshots', () => {
	assert.equal(MAX_IMPORT_ADJUSTMENTS_LENGTH, 2_000);

	const session = emptyImportSession();
	session.adjustments = 'Swap chicken for crispy tofu and halve for 2';
	assert.equal(hasUnsavedImportContent(session), true);

	const cloned = cloneImportSession(session);
	assert.equal(cloned.adjustments, 'Swap chicken for crispy tofu and halve for 2');

	// Replacing a session that only has adjustments snapshots the prior session for undo.
	const replaced = replaceImportSessionWithUrl(
		session,
		'https://recipes.example.com/chicken-soup',
		{ owner: 'cook:hh-1' }
	);
	assert.equal(replaced.previous?.adjustments, 'Swap chicken for crispy tofu and halve for 2');
	assert.equal(replaced.session.adjustments, undefined);

	const restoredUrl = replaced.rollback(replaced.session, { currentOwner: 'cook:hh-1' });
	assert.equal(restoredUrl.ok, true);
	if (restoredUrl.ok) {
		assert.equal(restoredUrl.session.adjustments, 'Swap chicken for crispy tofu and halve for 2');
	}

	// Draft replacement undo restores adjustments and invalidates if adjustments changes afterward.
	const working: ImportSession = {
		...emptyImportSession(),
		url: 'https://recipes.example.com/chicken-soup',
		text: 'Extra ginger',
		adjustments: 'Swap chicken for tofu'
	};
	const draftA = makeRecipe('draft-adj-a', { title: 'Tofu Noodle Soup', servings: 2 });
	applyPreparedImportDraft(
		working,
		{ recipe: draftA, assumptions: ['Swapped chicken for tofu'] },
		{ owner: 'cook:hh-1' }
	);
	const priorSnapshot = snapshotImportDraftForUndo(working);
	assert.equal(priorSnapshot?.adjustments, 'Swap chicken for tofu');

	working.reviewingDraft = false;
	working.adjustments = 'Swap chicken for chickpeas and make it spicy';
	const draftB = makeRecipe('draft-adj-b', { title: 'Spicy Chickpea Soup', servings: 2 });
	const secondApplied = applyPreparedImportDraft(
		working,
		{ recipe: draftB, assumptions: ['Swapped chicken for chickpeas'] },
		{ previousSnapshot: priorSnapshot, owner: 'cook:hh-1' }
	);
	assert.equal(secondApplied.canUndo, true);

	const mutatedAdjustments = cloneImportSession(working);
	mutatedAdjustments.reviewingDraft = false;
	mutatedAdjustments.adjustments = 'Edited adjustments after draft';
	assert.deepEqual(secondApplied.rollback(mutatedAdjustments, { currentOwner: 'cook:hh-1' }), {
		ok: false
	});

	const rolledBackDraft = secondApplied.rollback(working, { currentOwner: 'cook:hh-1' });
	assert.equal(rolledBackDraft.ok, true);
	if (rolledBackDraft.ok) {
		assert.equal(rolledBackDraft.session.draft?.title, 'Tofu Noodle Soup');
		assert.equal(rolledBackDraft.session.adjustments, 'Swap chicken for tofu');
		assert.equal(rolledBackDraft.session.url, 'https://recipes.example.com/chicken-soup');
		assert.equal(rolledBackDraft.session.text, 'Extra ginger');
	}

	// Save undo also restores adjustments alongside url and text.
	const kitchen = createNewUserState();
	const savedResult = applyImportedRecipeSave(kitchen, working, draftB);
	const rolledBackSave = savedResult.rollback({
		...kitchen,
		recipes: savedResult.nextRecipes
	});
	assert.equal(rolledBackSave.ok, true);
	if (rolledBackSave.ok) {
		assert.equal(
			rolledBackSave.session.adjustments,
			'Swap chicken for chickpeas and make it spicy'
		);
	}

	// Clear resets adjustments in place while preserving reviewed draft metadata.
	clearImportSourceInPlace(working);
	assert.equal(working.url, '');
	assert.equal(working.text, '');
	assert.equal(working.adjustments, '');
	assert.equal(working.draft?.title, 'Spicy Chickpea Soup');
});

test('stableKitchenSnapshot serializes keys in UTF-16 code-point order and preserves JSON, undefined, toJSON, and empty ratings rules', () => {
	// UTF-16 code-point ordering for small (<= 16 keys) objects: '0' < 'A' < 'B' < '_' < 'a' < 'b'
	assert.equal(
		stableKitchenSnapshot({ b: 1, a: 2, _: 3, B: 4, A: 5, '0': 6 }),
		'{"0":6,"A":5,"B":4,"_":3,"a":2,"b":1}'
	);

	// UTF-16 code-point ordering for large (> 16 keys) objects exercising Array.prototype.sort path
	const largeKeys = [
		'k18',
		'k02',
		'K01',
		'k10',
		'_k',
		'k05',
		'k17',
		'k09',
		'k04',
		'k12',
		'k08',
		'k16',
		'k03',
		'k15',
		'k07',
		'k14',
		'k06',
		'k13',
		'k11'
	];
	const largeObj: Record<string, number> = {};
	for (let i = 0; i < largeKeys.length; i++) {
		largeObj[largeKeys[i]] = i;
	}
	const parsedLargeKeys = Object.keys(JSON.parse(stableKitchenSnapshot(largeObj)));
	assert.deepEqual(
		parsedLargeKeys,
		[...largeKeys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
	);

	// Empty ratings object is omitted; non-empty ratings, ratings with undefined keys, and array ratings are preserved
	assert.equal(stableKitchenSnapshot({ a: 1, ratings: {} }), '{"a":1}');
	assert.equal(
		stableKitchenSnapshot({ a: 1, ratings: { r2: 4, r1: 5 } }),
		'{"a":1,"ratings":{"r1":5,"r2":4}}'
	);
	assert.equal(stableKitchenSnapshot({ a: 1, ratings: { r1: undefined } }), '{"a":1,"ratings":{}}');
	assert.equal(stableKitchenSnapshot({ a: 1, ratings: [] }), '{"a":1,"ratings":[]}');

	// undefined, function, and symbol handling in objects and arrays
	const sym = Symbol('ignored');
	const fn = () => 'ignored';
	assert.equal(
		stableKitchenSnapshot({
			keep: 'ok',
			dropUndef: undefined,
			dropFn: fn,
			dropSym: sym,
			list: [1, undefined, fn, sym, null]
		}),
		'{"keep":"ok","list":[1,null,null,null,null]}'
	);

	// Exact JSON escaping for strings, keys, special numbers, boxed primitives, and nested arrays
	const tricky = {
		'quote"key\\line\n': 'line1\n"quoted"\\slash\t\u0000😀\uD800',
		nums: [NaN, Infinity, -Infinity, -0, 0, 3.5],
		boxed: [new String('hi'), new Number(42), new Boolean(false)],
		nested: [[], [1, [2, undefined]]]
	};
	assert.equal(
		stableKitchenSnapshot(tricky),
		'{"boxed":["hi",42,false],"nested":[[],[1,[2,null]]],"nums":[null,null,null,0,0,3.5],"quote\\"key\\\\line\\n":"line1\\n\\"quoted\\"\\\\slash\\t\\u0000😀\\ud800"}'
	);

	// toJSON methods (Date, custom object receiving property key / array index, and toJSON returning undefined)
	const toJsonKeys: string[] = [];
	const withToJson = {
		when: new Date('2026-01-02T03:04:05.000Z'),
		custom: {
			toJSON(key: string) {
				toJsonKeys.push(key);
				return { z: 1, a: 2 };
			}
		},
		omitted: {
			toJSON() {
				return undefined;
			}
		},
		arr: [
			{
				toJSON(key: string) {
					toJsonKeys.push(key);
					return 'from-array';
				}
			},
			{
				toJSON() {
					return undefined;
				}
			}
		]
	};
	assert.equal(
		stableKitchenSnapshot(withToJson),
		'{"arr":["from-array",null],"custom":{"a":2,"z":1},"when":"2026-01-02T03:04:05.000Z"}'
	);
	assert.deepEqual(toJsonKeys, ['0', 'custom']);
});

test('save helpers defer sanitization until rollback fallback, cache it, and isolate rollback from post-save mutations', () => {
	// 1. applyImportedRecipeSave: unsanitized match skips sanitization; sanitized fallback succeeds and rejects post-save mutations.
	const kitchen = createNewUserState();
	kitchen.preferences.diet = 'x'.repeat(250); // exceeds 200-char sanitization bound
	const draft = makeRecipe('lazy-import-1', { title: 'Lazy Import Soup', saved: false });
	const session: ImportSession = {
		...emptyImportSession(),
		draft,
		baseline: createDraftBaseline(draft),
		reviewingDraft: true
	};

	const appliedImport = applyImportedRecipeSave(kitchen, session, draft);
	// appliedSnapshot reflects the unsanitized state directly (sanitization was not run eagerly on the save path).
	assert.equal(appliedImport.appliedSnapshot.includes('x'.repeat(250)), true);

	// Direct unsanitized match succeeds.
	const directKitchen = { ...kitchen, recipes: appliedImport.nextRecipes };
	assert.equal(appliedImport.rollback(directKitchen).ok, true);

	// Sanitized kitchen (diet clamped to 200 chars + empty ratings) triggers lazy sanitization fallback and succeeds.
	const sanitizedImportKitchen = {
		...sanitizeKitchenState(directKitchen),
		preferences: { ...sanitizeKitchenState(directKitchen).preferences, ratings: {} }
	};
	assert.equal(appliedImport.rollback(sanitizedImportKitchen).ok, true);

	// Repeated mismatched rollback calls reuse cached sanitizedAppliedSnapshot and reject mutated state.
	const mutatedImportKitchen = {
		...sanitizedImportKitchen,
		pantry: [{ id: 'p-1', name: 'salt', quantity: 1, unit: 'tsp', category: 'Pantry' }]
	};
	assert.deepEqual(appliedImport.rollback(mutatedImportKitchen), { ok: false });
	assert.deepEqual(appliedImport.rollback(mutatedImportKitchen), { ok: false });

	// Mutating applied.nextRecipes in place after save cannot poison the lazy sanitized snapshot.
	appliedImport.nextRecipes[0].title = 'Mutated In Place';
	assert.deepEqual(appliedImport.rollback({ ...kitchen, recipes: appliedImport.nextRecipes }), {
		ok: false
	});

	// 2. applyGeneratedBatchSave: lazy fallback matches sanitized state and rejects mutations.
	const batchKitchen = createNewUserState();
	batchKitchen.preferences.diet = 'y'.repeat(250);
	const staged = stageGeneratedRecipes([
		makeRecipe('lazy-gen-1', { title: 'Lazy Gen Bowl', saved: false })
	]);
	const appliedBatch = applyGeneratedBatchSave(batchKitchen, staged, 'quick bowl');
	assert.equal(appliedBatch.appliedSnapshot.includes('y'.repeat(250)), true);
	const sanitizedBatchKitchen = sanitizeKitchenState({
		...batchKitchen,
		recipes: appliedBatch.nextRecipes
	});
	assert.equal(appliedBatch.rollback(sanitizedBatchKitchen).ok, true);
	appliedBatch.nextRecipes[0].title = 'Mutated Batch In Place';
	assert.deepEqual(appliedBatch.rollback({ ...batchKitchen, recipes: appliedBatch.nextRecipes }), {
		ok: false
	});

	// 3. applyApprovedNutrition: removing duplicate deepClone keeps previousKitchen isolated and lazy rollback intact.
	const nutKitchen = createNewUserState();
	nutKitchen.preferences.diet = 'z'.repeat(250);
	const targetId = nutKitchen.recipes[0].id;
	const originalTitle = nutKitchen.recipes[0].title;
	const originalCalories = nutKitchen.recipes[0].nutrition.calories;
	const estimate: Recipe['nutrition'] = {
		calories: 600,
		fat: 20,
		saturatedFat: 5,
		sodium: 500,
		carbs: 70,
		fiber: 10,
		sugar: 8,
		protein: 30
	};
	const appliedNut = applyApprovedNutrition(nutKitchen, targetId, estimate);
	assert.equal(appliedNut.appliedSnapshot.includes('z'.repeat(250)), true);
	const sanitizedNutKitchen = sanitizeKitchenState({
		...nutKitchen,
		recipes: appliedNut.nextRecipes
	});

	// Mutating applied.nextRecipes and applied.updated does not corrupt previousKitchen restored on rollback.
	appliedNut.updated.title = 'Mutated Updated';
	appliedNut.nextRecipes[0].title = 'Mutated NextRecipes';
	const restoredNut = appliedNut.rollback(sanitizedNutKitchen);
	assert.equal(restoredNut.ok, true);
	if (restoredNut.ok) {
		assert.equal(restoredNut.kitchen.recipes[0].title, originalTitle);
		assert.equal(restoredNut.kitchen.recipes[0].nutrition.calories, originalCalories);
	}
	assert.deepEqual(appliedNut.rollback({ ...nutKitchen, recipes: appliedNut.nextRecipes }), {
		ok: false
	});
});

test('stageGeneratedRecipes captures effective preferences, omits conflicting candidates by default, and allows manual opt-in', () => {
	const kitchen = createNewUserState();
	const safeCandidate = makeRecipe('safe-1', {
		title: 'Roasted Chickpea Bowl',
		saved: false,
		ingredients: [
			{ name: 'chickpeas', quantity: 1, unit: 'can', note: 'drained and rinsed' },
			{ name: 'olive oil', quantity: 2, unit: 'tbsp' }
		]
	});
	const allergenCandidate = makeRecipe('conflict-1', {
		title: 'Peanut Noodle Stir-Fry',
		saved: false,
		ingredients: [
			{ name: 'rice noodles', quantity: 200, unit: 'g' },
			{ name: 'peanut butter', quantity: 3, unit: 'tbsp' }
		]
	});
	const dietCandidate = makeRecipe('conflict-2', {
		title: 'Creamy Chicken Pasta',
		saved: false,
		ingredients: [
			{ name: 'chicken breast', quantity: 1, unit: 'lb' },
			{ name: 'pasta', quantity: 8, unit: 'oz' }
		]
	});

	const staged = stageGeneratedRecipes([safeCandidate, allergenCandidate, dietCandidate], {
		diet: 'vegetarian',
		allergies: 'peanuts'
	});
	assert.equal(staged.reviewing, true);
	assert.deepEqual(staged.preferences, { diet: 'vegetarian', allergies: 'peanuts' });
	assert.deepEqual(staged.selectedIds, ['safe-1']);
	assert.equal(staged.candidates.length, 3);

	// Manual opt-in via checkbox toggle still works.
	staged.selectedIds = toggleGeneratedCandidate(staged.selectedIds, 'conflict-1');
	assert.deepEqual(staged.selectedIds, ['safe-1', 'conflict-1']);

	const applied = applyGeneratedBatchSave(kitchen, staged, 'quick noodles');
	const rolledBack = applied.rollback({ ...kitchen, recipes: applied.nextRecipes });
	assert.equal(rolledBack.ok, true);
	if (rolledBack.ok) {
		assert.deepEqual(rolledBack.batch.preferences, { diet: 'vegetarian', allergies: 'peanuts' });
		assert.deepEqual(rolledBack.batch.selectedIds, ['safe-1', 'conflict-1']);
	}
});

test('applyApprovedNutrition validates requested snapshot via applyNutritionRefresh and rejects stale writes', () => {
	const kitchen = createNewUserState();
	const target = makeRecipe('r-sync', {
		title: 'Sync Target',
		servings: 2,
		nutritionStale: true
	});
	kitchen.recipes = [target];
	const requested = {
		servings: target.servings,
		ingredients: target.ingredients.map((item) => ({ ...item })),
		nutrition: { ...target.nutrition },
		nutritionStale: target.nutritionStale
	};
	const estimate: Recipe['nutrition'] = {
		calories: 520,
		fat: 16,
		saturatedFat: 3,
		sodium: 450,
		carbs: 62,
		fiber: 8,
		sugar: 5,
		protein: 26
	};

	// Matching live recipe succeeds
	const okResult = applyApprovedNutrition(kitchen, 'r-sync', estimate, requested);
	assert.deepEqual(okResult.updated.nutrition, estimate);
	assert.equal(okResult.updated.nutritionStale, false);

	// Diverged ingredients rejected with quantities-changed reason
	const changedIngredientsKitchen = {
		...kitchen,
		recipes: [
			{
				...target,
				nutritionStale: false,
				ingredients: [...target.ingredients, { name: 'butter', quantity: 2, unit: 'tbsp' }]
			}
		]
	};
	assert.throws(
		() =>
			applyApprovedNutrition(changedIngredientsKitchen, 'r-sync', estimate, {
				...requested,
				nutritionStale: false
			}),
		(err: unknown) => {
			const e = err as Error & { reason?: string; nextRecipes?: Recipe[] };
			return (
				e.reason === 'quantities-changed' &&
				/Ingredients or servings changed/.test(e.message) &&
				e.nextRecipes?.[0]?.nutritionStale === true
			);
		}
	);

	// Diverged servings rejected with quantities-changed reason
	const changedServingsKitchen = {
		...kitchen,
		recipes: [{ ...target, servings: 6 }]
	};
	assert.throws(
		() => applyApprovedNutrition(changedServingsKitchen, 'r-sync', estimate, requested),
		/Ingredients or servings changed/
	);

	// Diverged nutrition rejected with nutrition-changed reason
	const changedNutritionKitchen = {
		...kitchen,
		recipes: [{ ...target, nutrition: { ...target.nutrition, calories: 700 } }]
	};
	assert.throws(
		() => applyApprovedNutrition(changedNutritionKitchen, 'r-sync', estimate, requested),
		(err: unknown) => {
			const e = err as Error & { reason?: string };
			return e.reason === 'nutrition-changed' && /Nutrition changed/.test(e.message);
		}
	);
});

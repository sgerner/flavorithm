import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNewUserState, seedRecipes } from '#lib/data.ts';
import {
	COPY_RECIPE_SUFFIX,
	createBlankRecipe,
	createDuplicateRecipeDraft,
	DEFAULT_RECIPE_FILTER,
	filterTabScrollTarget,
	filterTabsOverflow,
	finalizeManualRecipe,
	formatDuplicateRecipeTitle,
	formatRecipeShareText,
	hasActiveRecipeFilters,
	hasZeroNutrition,
	insertRecipes,
	MAX_RECIPES,
	recipeShareFilename,
	resetRecipeFilterState,
	sharePlainText,
	validateDuplicateRecipeScaling
} from '#lib/recipe-collection.ts';
import {
	createDraftBaseline,
	MAX_DRAFT_INGREDIENTS,
	MAX_DRAFT_STEPS,
	validateRecipeDraft
} from '#lib/recipe-draft.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const { validateAppState } = await import('#lib/server/db.ts');
const recipe = (id: string) => ({ ...structuredClone(seedRecipes[0]), id });
const collection = (count: number) =>
	Array.from({ length: count }, (_, i) => recipe(`existing-${i}`));

test('recipe filter helpers detect active filters and reset to defaults', () => {
	const defaults = resetRecipeFilterState();
	assert.deepEqual(defaults, {
		filter: DEFAULT_RECIPE_FILTER,
		query: '',
		showHiddenRecipes: false
	});
	assert.equal(hasActiveRecipeFilters(defaults), false);
	assert.equal(hasActiveRecipeFilters({ ...defaults, filter: 'High protein' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, query: 'dal' }), true);
	assert.equal(hasActiveRecipeFilters({ ...defaults, showHiddenRecipes: true }), true);
});

test('filter tab scroll target centers off-screen pills and clamps to scroll bounds', () => {
	assert.equal(
		filterTabScrollTarget({
			clientWidth: 700,
			scrollWidth: 700,
			pillLeft: 436,
			pillWidth: 104
		}),
		0
	);
	assert.equal(
		filterTabScrollTarget({
			clientWidth: 358,
			scrollWidth: 701,
			pillLeft: 0,
			pillWidth: 86
		}),
		0
	);
	const highProteinTarget = filterTabScrollTarget({
		clientWidth: 358,
		scrollWidth: 701,
		pillLeft: 436.6,
		pillWidth: 104
	});
	assert.ok(highProteinTarget > 250 && highProteinTarget < 343);
	assert.equal(
		filterTabScrollTarget({
			clientWidth: 358,
			scrollWidth: 701,
			pillLeft: 550,
			pillWidth: 151
		}),
		343
	);
});

test('filter tab overflow flags reflect left and right scrollable horizontal edges', () => {
	assert.deepEqual(filterTabsOverflow({ scrollLeft: 0, clientWidth: 700, scrollWidth: 700 }), {
		left: false,
		right: false
	});
	assert.deepEqual(filterTabsOverflow({ scrollLeft: 0, clientWidth: 358, scrollWidth: 701 }), {
		left: false,
		right: true
	});
	assert.deepEqual(filterTabsOverflow({ scrollLeft: 310, clientWidth: 358, scrollWidth: 701 }), {
		left: true,
		right: true
	});
	assert.deepEqual(filterTabsOverflow({ scrollLeft: 343, clientWidth: 358, scrollWidth: 701 }), {
		left: true,
		right: false
	});
});

test('the last recipe slot is saveable under the actual household schema', () => {
	const existing = collection(MAX_RECIPES - 1);
	const recipes = insertRecipes(existing, [recipe('imported')]);
	assert.equal(recipes.length, MAX_RECIPES);
	assert.equal(recipes[0].id, 'imported');
	assert.ok(validateAppState({ ...createNewUserState(), recipes }));
	assert.equal(existing.length, MAX_RECIPES - 1);
});

test('a full collection rejects an import without changing the saved kitchen', () => {
	const existing = collection(MAX_RECIPES);
	const before = structuredClone(existing);
	assert.throws(() => insertRecipes(existing, [recipe('imported')]), /250 recipes/);
	assert.deepEqual(existing, before);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: existing }));
	assert.equal(
		validateAppState({ ...createNewUserState(), recipes: [recipe('imported'), ...existing] }),
		null
	);
});

test('generation batches are atomic and replacing an existing ID needs no extra slot', () => {
	const existing = collection(MAX_RECIPES - 2);
	assert.throws(
		() => insertRecipes(existing, [recipe('a'), recipe('b'), recipe('c')]),
		/250 recipes/
	);
	assert.equal(existing.length, MAX_RECIPES - 2);
	const full = insertRecipes(existing, [recipe('a'), recipe('b')]);
	const replacement = { ...recipe('a'), title: 'Updated recipe' };
	const updated = insertRecipes(full, [replacement]);
	assert.equal(updated.length, MAX_RECIPES);
	assert.equal(updated[0].title, 'Updated recipe');
	assert.equal(updated.filter((item) => item.id === 'a').length, 1);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: updated }));
});

test('blank recipe starts with expected defaults and zeroed nutrition', () => {
	const blank = createBlankRecipe('manual-blank');
	assert.equal(blank.id, 'manual-blank');
	assert.equal(blank.title, '');
	assert.equal(blank.time, 30);
	assert.equal(blank.servings, 2);
	assert.deepEqual(blank.tags, []);
	assert.deepEqual(blank.ingredients, [{ name: '', quantity: 1, unit: 'piece' }]);
	assert.deepEqual(blank.steps, ['']);
	assert.equal(hasZeroNutrition(blank.nutrition), true);
});

test('finalizeManualRecipe sets manual provenance, saved flag, and stale nutrition only when zeroed', () => {
	const zeroDraft = {
		...createBlankRecipe('grandma-stew'),
		title: 'Grandma’s Beef Stew',
		cuisine: 'Homestyle',
		difficulty: 'Easy',
		tags: ['comfort', 'family'],
		ingredients: [{ name: 'beef chuck', quantity: 2, unit: 'lb' }],
		steps: ['Simmer gently until tender.']
	};
	const savedZero = finalizeManualRecipe(zeroDraft);
	assert.equal(savedZero.provenance, 'manual');
	assert.equal(savedZero.saved, true);
	assert.equal(savedZero.nutritionStale, true);

	const inserted = insertRecipes(collection(2), [savedZero]);
	assert.equal(inserted[0].id, 'grandma-stew');
	assert.ok(validateAppState({ ...createNewUserState(), recipes: inserted }));

	const withNutrition = finalizeManualRecipe({
		...zeroDraft,
		id: 'grandma-stew-nutrition',
		nutrition: { ...zeroDraft.nutrition, calories: 480, protein: 38 }
	});
	assert.equal(withNutrition.provenance, 'manual');
	assert.equal(withNutrition.saved, true);
	assert.equal(withNutrition.nutritionStale, false);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [withNutrition] }));

	const full = collection(MAX_RECIPES);
	assert.throws(() => insertRecipes(full, [savedZero]), /250 recipes/);
});

test('createDuplicateRecipeDraft assigns fresh ID, appends (Copy), scales ingredients, clears personal flags, and clamps editor limits', () => {
	const coverHash = 'a'.repeat(64);
	const source = {
		...structuredClone(seedRecipes[0]),
		id: 'source-dish',
		title: 'Lemon Herb Chicken',
		image: `/api/recipe-covers/${coverHash}`,
		source: 'https://example.com/recipes/lemon-herb-chicken',
		servings: 2,
		ingredients: [
			{ name: 'Chicken thighs', quantity: 12, unit: 'oz' },
			{ name: 'Baking powder', quantity: 0.125, unit: 'tsp' }
		],
		rating: 5,
		hidden: true,
		saved: true,
		sampleSaved: true
	};

	// Unscaled duplicate keeps exact quantities while clearing rating/hidden/saved/sampleSaved
	const unscaled = createDuplicateRecipeDraft(source, { id: 'dup-unscaled' });
	assert.equal(unscaled.id, 'dup-unscaled');
	assert.equal(unscaled.title, 'Lemon Herb Chicken (Copy)');
	assert.equal(unscaled.servings, 2);
	assert.equal(unscaled.ingredients[0].quantity, 12);
	assert.equal(unscaled.ingredients[1].quantity, 0.125);
	assert.equal(unscaled.image, `/api/recipe-covers/${coverHash}`);
	assert.equal(unscaled.source, 'https://example.com/recipes/lemon-herb-chicken');
	assert.equal(unscaled.saved, false);
	assert.equal('rating' in unscaled, false);
	assert.equal('hidden' in unscaled, false);
	assert.equal('sampleSaved' in unscaled, false);

	// Scaled duplicate scales ingredient quantities to target servings
	const scaled = createDuplicateRecipeDraft(source, { id: 'dup-scaled', servings: 5 });
	assert.equal(scaled.servings, 5);
	assert.equal(scaled.ingredients[0].quantity, 30);
	assert.equal(scaled.ingredients[1].quantity, 0.31);

	// Long title, >60 ingredients, >40 steps, >30 tags, and insecure URLs are clamped/sanitized
	const oversizedTitle = 'Spicy Weeknight Sheet-Pan '.repeat(10);
	assert.equal(formatDuplicateRecipeTitle(oversizedTitle).length <= 200, true);
	assert.equal(formatDuplicateRecipeTitle(oversizedTitle).endsWith(COPY_RECIPE_SUFFIX), true);
	assert.equal(formatDuplicateRecipeTitle('   '), 'Recipe (Copy)');

	const oversized = createDuplicateRecipeDraft(
		{
			...source,
			title: oversizedTitle,
			image: 'http://insecure.example/photo.jpg',
			source: 'https://user:secret@example.com/private',
			tags: Array.from({ length: 45 }, (_, i) => `tag-${i}`),
			ingredients: Array.from({ length: 75 }, (_, i) => ({
				name: `Ingredient ${i}`,
				quantity: 1,
				unit: 'cup'
			})),
			steps: Array.from({ length: 55 }, (_, i) => `Step ${i + 1}`)
		},
		{ id: 'dup-clamped' }
	);
	assert.equal(oversized.title.length <= 200, true);
	assert.equal(oversized.title.endsWith(' (Copy)'), true);
	assert.equal(oversized.ingredients.length, MAX_DRAFT_INGREDIENTS);
	assert.equal(oversized.steps.length, MAX_DRAFT_STEPS);
	assert.equal(oversized.tags.length, 30);
	assert.equal(oversized.image, '');
	assert.equal(oversized.source, undefined);
	assert.equal(oversized.nutritionStale, true);

	const finalized = finalizeManualRecipe(scaled, createDraftBaseline(scaled));
	assert.equal(finalized.saved, true);
	assert.equal(finalized.provenance, 'manual');
	assert.equal(finalized.nutritionStale, false);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [source, finalized] }));
});

test('duplicating a valid source whose scaled quantity exceeds editor bounds does not silently clip, blocks unreviewed saves, and marks nutritionStale after review', () => {
	// Valid 1-serving source recipe with 600,000 g (<= 1,000,000 schema & editor limit) and current nutrition
	const bulkSource = {
		...structuredClone(seedRecipes[0]),
		id: 'bulk-brine',
		title: 'Bakery Poolish',
		servings: 1,
		ingredients: [
			{ name: 'Water', quantity: 600_000, unit: 'g' },
			{ name: 'Instant yeast', quantity: 500, unit: 'g' }
		],
		nutrition: {
			calories: 240,
			fat: 1,
			saturatedFat: 0,
			sodium: 15,
			carbs: 48,
			fiber: 2,
			sugar: 0,
			protein: 8
		},
		nutritionStale: false,
		saved: true
	};
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [bulkSource] }));

	// Unscaled duplicate (1 serving) stays within bounds and keeps nutrition current
	assert.equal(validateDuplicateRecipeScaling(bulkSource, 1), '');
	const unscaledCopy = createDuplicateRecipeDraft(bulkSource, { id: 'bulk-copy-1x', servings: 1 });
	assert.equal(unscaledCopy.ingredients[0].quantity, 600_000);
	assert.equal(unscaledCopy.nutritionStale, false);
	const savedUnscaled = finalizeManualRecipe(unscaledCopy, createDraftBaseline(unscaledCopy));
	assert.equal(savedUnscaled.nutritionStale, false);

	// Scaling to 2 servings produces 1,200,000 g (> 1,000,000 editor limit): never silently clipped to 1,000,000
	const scalingWarning = validateDuplicateRecipeScaling(bulkSource, 2);
	assert.match(scalingWarning, /Water/);
	assert.match(scalingWarning, /1,200,000 g/);
	assert.match(scalingWarning, /1,000,000/);

	const overflowDraft = createDuplicateRecipeDraft(bulkSource, { id: 'bulk-copy-2x', servings: 2 });
	const overflowBaseline = createDraftBaseline(overflowDraft);
	assert.equal(overflowDraft.servings, 2);
	assert.equal(overflowDraft.ingredients[0].quantity, 1_200_000);
	assert.equal(overflowDraft.ingredients[1].quantity, 1_000);
	assert.equal(overflowDraft.nutritionStale, true);

	// Both validateRecipeDraft and finalizeManualRecipe reject saving the unrepresentable 1,200,000 g draft
	const draftCheck = validateRecipeDraft(overflowDraft, { baseline: overflowBaseline });
	assert.equal(draftCheck.ok, false);
	assert.throws(
		() => finalizeManualRecipe(overflowDraft, overflowBaseline),
		/Ingredient 1 \(1,200,000 g\) exceeds the 1,000,000 limit/
	);

	// Reviewing the ingredient to 1,000,000 g (or converting to 1,200 kg) allows saving and marks nutritionStale: true
	const reviewedClipped = structuredClone(overflowDraft);
	reviewedClipped.ingredients[0].quantity = 1_000_000;
	const savedClipped = finalizeManualRecipe(reviewedClipped, overflowBaseline);
	assert.equal(savedClipped.ingredients[0].quantity, 1_000_000);
	assert.equal(savedClipped.nutritionStale, true);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [bulkSource, savedClipped] }));

	const reviewedConverted = structuredClone(overflowDraft);
	reviewedConverted.ingredients[0] = { name: 'Water', quantity: 1_200, unit: 'kg' };
	const savedConverted = finalizeManualRecipe(reviewedConverted, overflowBaseline);
	assert.equal(savedConverted.ingredients[0].quantity, 1_200);
	assert.equal(savedConverted.ingredients[0].unit, 'kg');
	assert.equal(savedConverted.nutritionStale, true);
	assert.ok(validateAppState({ ...createNewUserState(), recipes: [bulkSource, savedConverted] }));

	// Also covers scaled underflow below 0.000001 editor minimum
	const microSource = {
		...bulkSource,
		id: 'micro-batch',
		servings: 100,
		ingredients: [{ name: 'Saffron', quantity: 0.000001, unit: 'g' }]
	};
	assert.match(validateDuplicateRecipeScaling(microSource, 1), /0\.000001/);
	const underflowDraft = createDuplicateRecipeDraft(microSource, {
		id: 'micro-copy-1x',
		servings: 1
	});
	assert.equal(underflowDraft.ingredients[0].quantity, 1e-8);
	assert.equal(underflowDraft.nutritionStale, true);
	assert.throws(
		() => finalizeManualRecipe(underflowDraft, createDraftBaseline(underflowDraft)),
		/below the 0\.000001 minimum/
	);
});

test('finalizeManualRecipe uses draft baseline to mark nutritionStale when servings or ingredients change without nutrition edits', () => {
	const duplicateDraft = createDuplicateRecipeDraft(seedRecipes[0], {
		id: 'dup-nutrition',
		servings: 4
	});
	const baseline = createDraftBaseline(duplicateDraft);

	// Title/step tweak only -> nutritionStale remains false
	const titleTweak = finalizeManualRecipe(
		{ ...duplicateDraft, title: 'Garlicky Lemon Chicken' },
		baseline
	);
	assert.equal(titleTweak.nutritionStale, false);

	// Ingredient edit without nutrition update -> nutritionStale becomes true
	const editedIngredients = structuredClone(duplicateDraft);
	editedIngredients.ingredients[0].quantity += 4;
	const savedStaleFromIngredient = finalizeManualRecipe(editedIngredients, baseline);
	assert.equal(savedStaleFromIngredient.nutritionStale, true);

	// Servings edit inside editor without nutrition update -> nutritionStale becomes true
	const editedServings = { ...structuredClone(duplicateDraft), servings: 6 };
	const savedStaleFromServings = finalizeManualRecipe(editedServings, baseline);
	assert.equal(savedStaleFromServings.nutritionStale, true);

	// Ingredient edit accompanied by updated non-zero nutrition -> nutritionStale stays false
	const editedWithNutrition = structuredClone(editedIngredients);
	editedWithNutrition.nutrition.calories += 90;
	const savedFreshNutrition = finalizeManualRecipe(editedWithNutrition, baseline);
	assert.equal(savedFreshNutrition.nutritionStale, false);
});

test('formatRecipeShareText and sharePlainText format scaled plain text, omit private metadata, and respect share/clipboard/download fallbacks', async () => {
	const dish = {
		...structuredClone(seedRecipes[0]),
		id: 'private-recipe-id-99',
		title: 'Sesame Ginger Noodles',
		description: 'Fast weeknight noodles.',
		image: `/api/recipe-covers/${'b'.repeat(64)}`,
		time: 20,
		servings: 2,
		cuisine: 'Asian-inspired',
		difficulty: 'Easy',
		tags: ['quick', 'vegetarian'],
		ingredients: [
			{ name: 'Rice noodles', quantity: 200, unit: 'g' },
			{ name: 'Sesame oil', quantity: 0.75, unit: 'tbsp' }
		],
		steps: ['Boil the noodles.', 'Toss with sesame dressing.'],
		source: 'https://example.com/sesame-noodles',
		rating: 5,
		hidden: true
	};

	const text = formatRecipeShareText(dish, 3);
	assert.match(text, /^Sesame Ginger Noodles\n\nFast weeknight noodles\./);
	assert.match(text, /20 min · 3 servings · Asian-inspired · Easy/);
	assert.match(text, /Tags: quick, vegetarian/);
	assert.match(text, /Ingredients\n- 300 g Rice noodles\n- 1\.13 tbsp Sesame oil/);
	assert.match(text, /Steps\n1\. Boil the noodles\.\n2\. Toss with sesame dressing\./);
	assert.match(text, /Source: https:\/\/example\.com\/sesame-noodles$/);
	assert.doesNotMatch(text, /private-recipe-id-99|recipe-covers|rating|Hidden|5 stars/i);

	// Credentialed and non-HTTPS URLs are stripped from shared text
	const credentialedText = formatRecipeShareText({
		...dish,
		source: 'https://chef:token123@example.com/secret'
	});
	assert.doesNotMatch(credentialedText, /token123|Source:/);
	const httpText = formatRecipeShareText({
		...dish,
		source: 'http://example.com/unencrypted'
	});
	assert.doesNotMatch(httpText, /unencrypted|Source:/);

	assert.equal(
		recipeShareFilename('Sesame Ginger Noodles!'),
		'flavorithm-sesame-ginger-noodles.txt'
	);
	assert.equal(recipeShareFilename('   ***   '), 'flavorithm-recipe.txt');
	assert.equal(recipeShareFilename(`${'-'.repeat(100)}soup`), 'flavorithm-soup.txt');
	const longSlugFilename = recipeShareFilename('Crispy Garlic Herb '.repeat(10));
	assert.equal(longSlugFilename.endsWith('-.txt'), false);
	assert.equal(longSlugFilename.length <= 'flavorithm-'.length + 80 + '.txt'.length, true);

	const payload = {
		title: dish.title,
		text,
		filename: recipeShareFilename(dish.title)
	};

	// 1. Web Share succeeds first
	const sharedCalls: Array<{ title?: string; text?: string }> = [];
	let clipboardCalls = 0;
	let downloadCalls = 0;
	const sharedOutcome = await sharePlainText(payload, {
		navigator: {
			canShare: () => true,
			share: async (data) => {
				sharedCalls.push(data);
			},
			clipboard: {
				writeText: async () => {
					clipboardCalls += 1;
				}
			}
		},
		download: () => {
			downloadCalls += 1;
		}
	});
	assert.equal(sharedOutcome, 'shared');
	assert.equal(sharedCalls.length, 1);
	assert.equal(clipboardCalls, 0);
	assert.equal(downloadCalls, 0);

	// 2. Native share AbortError exits cleanly without clipboard or download fallback
	const abortedOutcome = await sharePlainText(payload, {
		navigator: {
			share: async () => {
				const abort = new Error('Share sheet dismissed');
				abort.name = 'AbortError';
				throw abort;
			},
			clipboard: {
				writeText: async () => {
					clipboardCalls += 1;
				}
			}
		},
		download: () => {
			downloadCalls += 1;
		}
	});
	assert.equal(abortedOutcome, 'aborted');
	assert.equal(clipboardCalls, 0);
	assert.equal(downloadCalls, 0);

	// 3. Non-AbortError share failure or canShare=false falls back to clipboard
	let copiedText = '';
	const copiedOutcome = await sharePlainText(payload, {
		navigator: {
			canShare: () => false,
			share: async () => {
				throw new Error('Should not run when canShare is false');
			},
			clipboard: {
				writeText: async (value) => {
					copiedText = value;
				}
			}
		},
		download: () => {
			downloadCalls += 1;
		}
	});
	assert.equal(copiedOutcome, 'copied');
	assert.equal(copiedText, text);
	assert.equal(downloadCalls, 0);

	// 4. Clipboard unavailability or rejection falls back to .txt download
	const downloads: Array<{ content: string; filename: string; type: string }> = [];
	const downloadedOutcome = await sharePlainText(payload, {
		navigator: {
			clipboard: {
				writeText: async () => {
					throw new Error('Clipboard permission denied');
				}
			}
		},
		download: (content, filename, type) => {
			downloads.push({ content, filename, type });
		}
	});
	assert.equal(downloadedOutcome, 'downloaded');
	assert.deepEqual(downloads, [
		{ content: text, filename: 'flavorithm-sesame-ginger-noodles.txt', type: 'text/plain' }
	]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { render } from 'svelte/server';
import * as svelteRuntime from 'svelte';
import * as actionLabelsMod from '../src/lib/action-labels.ts';
import {
	compileSvelteClientScript,
	compileSvelteServer,
	componentModule,
	createPageModulePreset,
	iconProxy,
	injectScriptHook,
	loadSvelteClientComponent,
	loadSvelteServerComponent,
	noopComponentModule,
	readRepoFile,
	svelteClient
} from './helpers/svelte-vm-registry.ts';
import * as discoveryMod from '../src/lib/discovery.ts';
import { rankRecipes } from '../src/lib/discovery.ts';
import * as focusMod from '../src/lib/focus.ts';
import * as formValidationMod from '../src/lib/form-validation.ts';
import * as motionMod from '../src/lib/motion.ts';
import { mergeKitchenStates } from '../src/lib/offline-sync.ts';
import * as coverMod from '../src/lib/recipe-cover.ts';
import * as recipeDraftMod from '../src/lib/recipe-draft.ts';
import { MAX_SERVINGS } from '../src/lib/recipe-draft.ts';
import * as recipeDetailMod from '../src/lib/recipe-detail.ts';
import {
	MAX_RECIPE_SERVINGS,
	MIN_RECIPE_SERVINGS,
	NUTRITION_COMPARISON_ROWS,
	SERVING_MULTIPLIERS,
	activeServingMultiplier,
	applyRecipeRating,
	bookmarkLabel,
	clampServings,
	formatNutritionDelta,
	groupRecipeIngredients,
	groupRecipeSteps,
	formatScaledIngredientQuantity,
	isValidServings,
	nextRatingStarForKey,
	nextRecipeTabForKey,
	nutritionAmountHeading,
	nutritionMultiplierFor,
	nutritionServingSizeLabel,
	parseNutritionEstimate,
	ratingTabIndex,
	resolveActiveServings,
	resolveServingsFallback,
	scaleIngredientQuantity,
	scaleNutritionValue,
	scaleServingsByMultiplier,
	starRatingLabel,
	stepServings,
	toggleRecipeRating
} from '../src/lib/recipe-detail.ts';
import type { AppState, Preferences, Recipe } from '../src/lib/types.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const backendModulePath: string = '../src/lib/server/db.ts';
const backend = await import(backendModulePath);

function sampleRecipe(overrides: Partial<Recipe> = {}): Recipe {
	return {
		id: 'lemon-pasta',
		title: 'Lemon Herb Pasta',
		description: 'Bright weeknight pasta.',
		image: 'https://example.com/pasta.jpg',
		time: 20,
		servings: 2,
		difficulty: 'Easy',
		cuisine: 'Italian',
		tags: ['pasta'],
		ingredients: [{ name: 'Pasta', quantity: 200, unit: 'g' }],
		steps: ['Boil pasta.', 'Toss with lemon and herbs.'],
		nutrition: {
			calories: 420,
			fat: 12,
			saturatedFat: 3,
			sodium: 380,
			carbs: 62,
			fiber: 4,
			sugar: 3,
			protein: 14
		},
		...overrides
	};
}

function samplePreferences(overrides: Partial<Preferences> = {}): Preferences {
	return {
		diet: '',
		allergies: '',
		maxTime: 0,
		complexity: '',
		cuisines: [],
		theme: 'nosh',
		dark: false,
		provider: '',
		model: '',
		...overrides
	};
}

test('serving steppers clamp between 0.25 and MAX_SERVINGS and preserve fractional values', () => {
	assert.equal(MIN_RECIPE_SERVINGS, 0.25);
	assert.equal(MAX_RECIPE_SERVINGS, MAX_SERVINGS);
	assert.deepEqual(SERVING_MULTIPLIERS, [0.5, 1, 1.5, 2]);
	assert.equal(isValidServings(0.25), true);
	assert.equal(isValidServings(0.5), true);
	assert.equal(isValidServings(1), true);
	assert.equal(isValidServings(1.5), true);
	assert.equal(isValidServings(2.5), true);
	assert.equal(isValidServings(24), true);
	assert.equal(isValidServings(25), true);
	assert.equal(isValidServings(MAX_SERVINGS), true);
	assert.equal(isValidServings(0), false);
	assert.equal(isValidServings(-1), false);
	assert.equal(isValidServings(0.24), false);
	assert.equal(isValidServings(MAX_SERVINGS + 1), false);
	assert.equal(isValidServings(null), false);
	assert.equal(isValidServings(undefined), false);
	assert.equal(isValidServings(Number.NaN), false);
	assert.equal(isValidServings(Number.POSITIVE_INFINITY), false);

	assert.equal(stepServings(MIN_RECIPE_SERVINGS, -1, 4), 0.25);
	assert.equal(stepServings(MAX_RECIPE_SERVINGS, 1, 4), MAX_SERVINGS);
	assert.equal(stepServings(4, 1, 4), 5);
	assert.equal(stepServings(4, -1, 4), 3);

	// Blank input falls back to lastValidServings
	assert.equal(stepServings(null, 1, 4), 5);
	assert.equal(stepServings(undefined, -1, 4), 3);
	assert.equal(stepServings(null, -1, 1), 0.25);
	assert.equal(stepServings(undefined, 1, MAX_SERVINGS), MAX_SERVINGS);

	// Fractional values increment/decrement without snapping to whole numbers
	assert.equal(stepServings(1.5, 1, 2), 2.5);
	assert.equal(stepServings(1.5, -1, 2), 0.5);
	assert.equal(stepServings(0.5, -1, 2), 0.25);
	assert.equal(stepServings(2.4, 1, 2), 3.4);
	assert.equal(stepServings(2.4, -1, 2), 1.4);

	// Out-of-range values clamp into MIN_RECIPE_SERVINGS..MAX_SERVINGS
	assert.equal(stepServings(0, 1, 2), 1);
	assert.equal(stepServings(MAX_SERVINGS + 50, -1, 2), MAX_SERVINGS);
	assert.equal(clampServings(Number.NaN), 0.25);
	assert.equal(clampServings(0.1), 0.25);
	assert.equal(clampServings(1.555), 1.56);
	assert.equal(clampServings(1.554), 1.55);
	assert.equal(clampServings(MAX_SERVINGS + 10), MAX_SERVINGS);

	// Multiplier presets scale odd, single, and boundary yields cleanly
	assert.equal(scaleServingsByMultiplier(1, 0.5), 0.5);
	assert.equal(scaleServingsByMultiplier(3, 0.5), 1.5);
	assert.equal(scaleServingsByMultiplier(3, 1.5), 4.5);
	assert.equal(scaleServingsByMultiplier(2, 2), 4);
	assert.equal(scaleServingsByMultiplier(0.25, 0.5), 0.25);
	assert.equal(scaleServingsByMultiplier(MAX_SERVINGS, 2), MAX_SERVINGS);
	assert.equal(scaleServingsByMultiplier(3, 0), 3);
	assert.equal(scaleServingsByMultiplier(3, Number.NaN), 3);

	// Active multiplier selection is unambiguous at normal values, serving limits, and clamped yields
	assert.equal(activeServingMultiplier(3, 1.5), 0.5);
	assert.equal(activeServingMultiplier(3, 3), 1);
	assert.equal(activeServingMultiplier(3, 4.5), 1.5);
	assert.equal(activeServingMultiplier(3, 6), 2);
	assert.equal(activeServingMultiplier(3, 2), null);
	assert.equal(activeServingMultiplier(0.25, 0.25), 1);
	assert.equal(activeServingMultiplier(0.25, 0.38), 1.5);
	assert.equal(activeServingMultiplier(0.25, 0.5), 2);
	assert.equal(activeServingMultiplier(0.3, 0.25), null);
	assert.equal(activeServingMultiplier(MAX_SERVINGS, MAX_SERVINGS), 1);
	assert.equal(activeServingMultiplier(MAX_SERVINGS, MAX_SERVINGS / 2), 0.5);
	assert.equal(activeServingMultiplier(8_000, MAX_SERVINGS), null);
	assert.equal(activeServingMultiplier(3, null), null);
	assert.equal(activeServingMultiplier(3, undefined), null);
	assert.equal(activeServingMultiplier(3, 0), null);
	assert.equal(activeServingMultiplier(3, 0.1), null);
	assert.equal(activeServingMultiplier(3, MAX_SERVINGS + 1), null);
	assert.equal(activeServingMultiplier(3, Number.NaN), null);
});

test('transient blank servings keep scaled ingredients and nutrition stable via lastValidServings', () => {
	assert.equal(resolveServingsFallback(undefined, 4), 4);
	assert.equal(resolveServingsFallback(6, 4), 6);
	assert.equal(resolveServingsFallback(50, 4), 50);
	assert.equal(resolveServingsFallback(MAX_SERVINGS + 50, 4), MAX_SERVINGS);

	// User scaled from 2 -> 5, then pressed Backspace (null/undefined)
	const activeDuringBlank = resolveActiveServings(null, 5);
	assert.equal(activeDuringBlank, 5);
	assert.equal(scaleIngredientQuantity(200, 2, activeDuringBlank), 500);
	assert.equal(scaleIngredientQuantity(0.75, 2, 3), 1.13);
	assert.equal(scaleIngredientQuantity(0.01, 4, 1), 0.0025);
	assert.equal(formatScaledIngredientQuantity(200, 2, activeDuringBlank), '500');
	assert.equal(formatScaledIngredientQuantity(0.75, 2, 3), '1.13');
	assert.equal(formatScaledIngredientQuantity(0.01, 4, 1), '0.0025');
	assert.equal(formatScaledIngredientQuantity(5e-7, 1, 1), '0.0000005');
});

test('nutrition multiplier and labels scale for serving, scaled, and whole-recipe modes', () => {
	const recipe = sampleRecipe({ servings: 2 });
	const scaledServings = 5;

	assert.equal(nutritionMultiplierFor('serving', recipe.servings, scaledServings), 1);
	assert.equal(nutritionMultiplierFor('scaled', recipe.servings, scaledServings), 5);
	assert.equal(nutritionMultiplierFor('recipe', recipe.servings, scaledServings), 2);

	assert.equal(
		scaleNutritionValue(
			recipe.nutrition.calories,
			nutritionMultiplierFor('scaled', recipe.servings, scaledServings)
		),
		2100
	);
	assert.equal(
		scaleNutritionValue(
			recipe.nutrition.protein,
			nutritionMultiplierFor('scaled', recipe.servings, scaledServings)
		),
		70
	);

	assert.equal(nutritionServingSizeLabel('serving', 5), '1 serving');
	assert.equal(nutritionServingSizeLabel('scaled', 1), '1 serving');
	assert.equal(nutritionServingSizeLabel('scaled', 5), '5 servings');
	assert.equal(nutritionServingSizeLabel('recipe', 5), 'Whole recipe');

	assert.equal(nutritionAmountHeading('serving', 5), 'Amount per serving');
	assert.equal(nutritionAmountHeading('scaled', 1), 'Amount per 1 serving');
	assert.equal(nutritionAmountHeading('scaled', 5), 'Amount per 5 servings');
	assert.equal(nutritionAmountHeading('recipe', 5), 'Amount per recipe');

	// Fractional scaled servings scale nutrition and labels accurately
	assert.equal(nutritionMultiplierFor('scaled', 3, 1.5), 1.5);
	assert.equal(scaleNutritionValue(recipe.nutrition.calories, 1.5), 630);
	assert.equal(scaleNutritionValue(recipe.nutrition.calories, 0.5), 210);
	assert.equal(nutritionServingSizeLabel('scaled', 1.5), '1.5 servings');
	assert.equal(nutritionAmountHeading('scaled', 0.5), 'Amount per 0.5 servings');
});

test('tab, bookmark, and rating radiogroup helpers support ARIA labels and keyboard navigation', () => {
	assert.equal(nextRecipeTabForKey('recipe', 'ArrowRight'), 'nutrition');
	assert.equal(nextRecipeTabForKey('nutrition', 'ArrowRight'), 'recipe');
	assert.equal(nextRecipeTabForKey('recipe', 'ArrowLeft'), 'nutrition');
	assert.equal(nextRecipeTabForKey('nutrition', 'ArrowLeft'), 'recipe');
	assert.equal(nextRecipeTabForKey('nutrition', 'Home'), 'recipe');
	assert.equal(nextRecipeTabForKey('recipe', 'End'), 'nutrition');
	assert.equal(nextRecipeTabForKey('recipe', 'Enter'), undefined);

	assert.equal(bookmarkLabel(false), 'Save recipe');
	assert.equal(bookmarkLabel(undefined), 'Save recipe');
	assert.equal(bookmarkLabel(true), 'Unsave recipe');

	assert.equal(starRatingLabel(1), 'Rate 1 star');
	assert.equal(starRatingLabel(2), 'Rate 2 stars');
	assert.equal(starRatingLabel(5), 'Rate 5 stars');
	assert.deepEqual(
		[undefined, 0, 3, 7].map((rating) =>
			[1, 2, 3, 4, 5].filter((star) => ratingTabIndex(rating, star) === 0)
		),
		[[1], [1], [3], [1]]
	);

	assert.equal(nextRatingStarForKey(1, 'ArrowRight'), 2);
	assert.equal(nextRatingStarForKey(5, 'ArrowRight'), 1);
	assert.equal(nextRatingStarForKey(1, 'ArrowLeft'), 5);
	assert.equal(nextRatingStarForKey(3, 'ArrowUp'), 2);
	assert.equal(nextRatingStarForKey(3, 'ArrowDown'), 4);
	assert.equal(nextRatingStarForKey(4, 'Home'), 1);
	assert.equal(nextRatingStarForKey(2, 'End'), 5);
	assert.equal(nextRatingStarForKey(2, 'Tab'), undefined);

	assert.equal(toggleRecipeRating(undefined, 4), 4);
	assert.equal(toggleRecipeRating(3, 4), 4);
	assert.equal(toggleRecipeRating(4, 4), undefined);
});

test('clearing a rating deletes keys across recipe, preferences, discovery, offline sync, and db saveState', async () => {
	const pasta = sampleRecipe({ id: 'pasta', cuisine: 'Italian' });
	const tacos = sampleRecipe({ id: 'tacos', title: 'Fish Tacos', cuisine: 'Mexican' });

	let ratings = applyRecipeRating(pasta, undefined, 5);
	ratings = applyRecipeRating(tacos, ratings, 4);
	assert.equal(pasta.rating, 5);
	assert.deepEqual(ratings, { pasta: 5, tacos: 4 });

	const baseState: AppState = {
		pantry: [],
		recipes: [{ ...pasta }, { ...tacos }],
		meals: [],
		shopping: [],
		preferences: samplePreferences({ ratings: { ...ratings } })
	};

	// Clear pasta rating while keeping tacos rating
	ratings = applyRecipeRating(pasta, ratings, undefined);
	assert.equal('rating' in pasta, false);
	assert.equal(pasta.rating, undefined);
	assert.deepEqual(ratings, { tacos: 4 });
	assert.equal('pasta' in (ratings ?? {}), false);

	// Discovery ranking treats cleared recipe as unrated rather than 0-star or stale 5-star
	const italian2 = sampleRecipe({ id: 'italian-2', cuisine: 'Italian' });
	const mex2 = sampleRecipe({ id: 'mex-2', cuisine: 'Mexican' });
	const ranked = rankRecipes([italian2, mex2, pasta, tacos], [], samplePreferences({ ratings }));
	assert.equal(ranked[0]?.cuisine, 'Mexican');

	// Offline three-way merge propagates rating deletion cleanly without conflict
	const localState: AppState = {
		...baseState,
		recipes: [pasta, { ...tacos }],
		preferences: samplePreferences({ ratings })
	};
	const remoteState: AppState = {
		...baseState,
		pantry: [{ id: 'lime', name: 'Lime', quantity: 2, unit: 'each', category: 'Produce' }]
	};
	const merged = mergeKitchenStates(baseState, localState, remoteState);
	assert.equal(merged.conflicts.length, 0);
	assert.equal(merged.state.recipes.find((r) => r.id === 'pasta')?.rating, undefined);
	assert.equal('pasta' in (merged.state.preferences.ratings ?? {}), false);
	assert.equal(merged.state.preferences.ratings?.tacos, 4);

	// SQLite persistence in db.ts saveState + getState deletes cleared rating and preserves other ratings
	const account = await backend.registerUser(
		'chef-rating-test',
		'chef-rating@example.com',
		'correct horse battery'
	);
	const initial = backend.getState(account.user)!;
	const target = structuredClone(initial.recipes[0]!);
	const secondary = structuredClone(initial.recipes[1]!);

	let persistedRatings = applyRecipeRating(target, initial.preferences.ratings, 5);
	persistedRatings = applyRecipeRating(secondary, persistedRatings, 3);
	backend.saveState(
		account.user,
		{
			...initial,
			recipes: [target, secondary, ...initial.recipes.slice(2)],
			preferences: { ...initial.preferences, ratings: persistedRatings }
		},
		{ ifMatch: backend.getStateEtag(account.user), ifNoneMatch: null }
	);

	const afterRate = backend.getState(account.user)!;
	assert.equal(afterRate.recipes[0]?.rating, 5);
	assert.equal(afterRate.preferences.ratings?.[target.id], 5);
	assert.equal(afterRate.recipes[1]?.rating, 3);

	const clearedTarget = structuredClone(afterRate.recipes[0]!);
	const clearedRatings = applyRecipeRating(clearedTarget, afterRate.preferences.ratings, undefined);
	backend.saveState(
		account.user,
		{
			...afterRate,
			recipes: [clearedTarget, ...afterRate.recipes.slice(1)],
			preferences: { ...afterRate.preferences, ratings: clearedRatings }
		},
		{ ifMatch: backend.getStateEtag(account.user), ifNoneMatch: null }
	);

	const afterClear = backend.getState(account.user)!;
	assert.equal(afterClear.recipes[0]?.rating, undefined);
	assert.equal('rating' in afterClear.recipes[0]!, false);
	assert.equal(target.id in (afterClear.preferences.ratings ?? {}), false);
	assert.equal(afterClear.recipes[1]?.rating, 3);
	assert.equal(afterClear.preferences.ratings?.[secondary.id], 3);

	// Clearing the last remaining rating omits ratings map (returns undefined) and treats <= 0 as clear
	const finalTarget = structuredClone(afterClear.recipes[1]!);
	const emptiedRatings = applyRecipeRating(finalTarget, afterClear.preferences.ratings, 0);
	assert.equal('rating' in finalTarget, false);
	assert.equal(emptiedRatings, undefined);
});

test('groupRecipeIngredients and groupRecipeSteps group consecutive sections and carry sparse headings forward', () => {
	const ingredientGroups = groupRecipeIngredients([
		{ name: 'Salt', quantity: 1, unit: 'tsp' },
		{ name: 'Flour', quantity: 3, unit: 'cup', note: 'sifted', section: 'For the dough' },
		{ name: 'Butter', quantity: 0.5, unit: 'cup', note: 'softened' },
		{ name: 'Cinnamon', quantity: 2, unit: 'tbsp', section: 'For the filling' },
		{ name: 'Cream cheese', quantity: 4, unit: 'oz', note: 'room temperature', section: 'Frosting' }
	]);
	assert.deepEqual(
		ingredientGroups.map((g) => ({
			heading: g.heading,
			startIndex: g.startIndex,
			names: g.items.map((item) => item.name),
			notes: g.items.map((item) => item.note)
		})),
		[
			{ heading: undefined, startIndex: 0, names: ['Salt'], notes: [undefined] },
			{
				heading: 'For the dough',
				startIndex: 1,
				names: ['Flour', 'Butter'],
				notes: ['sifted', 'softened']
			},
			{ heading: 'For the filling', startIndex: 3, names: ['Cinnamon'], notes: [undefined] },
			{
				heading: 'Frosting',
				startIndex: 4,
				names: ['Cream cheese'],
				notes: ['room temperature']
			}
		]
	);

	const stepGroups = groupRecipeSteps(
		['Preheat oven.', 'Mix dough.', 'Let rise.', 'Bake rolls.'],
		['', 'Make the dough', '', 'Bake']
	);
	assert.deepEqual(stepGroups, [
		{ startIndex: 0, steps: [{ index: 0, text: 'Preheat oven.' }] },
		{
			heading: 'Make the dough',
			startIndex: 1,
			steps: [
				{ index: 1, text: 'Mix dough.' },
				{ index: 2, text: 'Let rise.' }
			]
		},
		{ heading: 'Bake', startIndex: 3, steps: [{ index: 3, text: 'Bake rolls.' }] }
	]);
});

test('parseNutritionEstimate validates all eight flat NutritionSchema fields and rejects nested or malformed values', () => {
	const validFlat = {
		calories: 480,
		fat: 16,
		saturatedFat: 4,
		sodium: 350,
		carbs: 58,
		fiber: 6,
		sugar: 3,
		protein: 22
	};
	assert.deepEqual(parseNutritionEstimate(validFlat), validFlat);
	assert.equal(parseNutritionEstimate(undefined), null);
	assert.equal(parseNutritionEstimate(null), null);
	assert.equal(parseNutritionEstimate([validFlat]), null);
	assert.equal(parseNutritionEstimate({ nutrition: validFlat }), null);
	assert.equal(parseNutritionEstimate({ ...validFlat, calories: -1 }), null);
	assert.equal(parseNutritionEstimate({ ...validFlat, sodium: 1_000_001 }), null);
	assert.equal(parseNutritionEstimate({ ...validFlat, protein: Number.NaN }), null);
	const { fiber: _omitted, ...missingField } = validFlat;
	assert.equal(parseNutritionEstimate(missingField), null);

	assert.equal(formatNutritionDelta(420, 480, ''), '+60');
	assert.equal(formatNutritionDelta(380, 350, 'mg'), '-30mg');
	assert.equal(formatNutritionDelta(3, 3, 'g'), 'No change');
});

test('RecipeDetail Nutrition facts tab renders Cancel while busy and stages current-vs-estimated diff card with Apply estimate and Discard', () => {
	const compileServer = (filePath: string, filename: string) =>
		compileSvelteServer(readRepoFile(filePath), filename);
	const baseMods: Record<string, unknown> = {
		svelte: svelteRuntime,
		'@lucide/svelte': iconProxy,
		'#lib/action-labels.ts': actionLabelsMod,
		'#lib/discovery.ts': discoveryMod,
		'#lib/focus.ts': focusMod,
		'#lib/form-validation.ts': formValidationMod,
		'#lib/motion.ts': motionMod,
		'#lib/recipe-cover.ts': coverMod,
		'#lib/recipe-draft.ts': recipeDraftMod,
		'#lib/recipe-detail.ts': recipeDetailMod
	};
	const DialogCloseButtonServer = loadSvelteServerComponent(
		compileServer('src/lib/components/DialogCloseButton.svelte', 'DialogCloseButton.svelte'),
		baseMods,
		{},
		'DialogCloseButton.svelte'
	);
	const ModalDialogServer = loadSvelteServerComponent(
		compileServer('src/lib/components/ModalDialog.svelte', 'ModalDialog.svelte'),
		{
			...baseMods,
			'#lib/components/DialogCloseButton.svelte': componentModule(DialogCloseButtonServer)
		},
		{},
		'ModalDialog.svelte'
	);
	const ToggleButtonServer = loadSvelteServerComponent(
		compileServer('src/lib/components/ToggleButton.svelte', 'ToggleButton.svelte'),
		baseMods,
		{},
		'ToggleButton.svelte'
	);
	const RecipeDetailServer = loadSvelteServerComponent(
		compileServer('src/lib/components/RecipeDetail.svelte', 'RecipeDetail.svelte'),
		{
			...baseMods,
			'#lib/components/ModalDialog.svelte': componentModule(ModalDialogServer),
			'#lib/components/StatusRegion.svelte': noopComponentModule,
			'#lib/components/ToggleButton.svelte': componentModule(ToggleButtonServer)
		},
		{},
		'RecipeDetail.svelte'
	);

	const recipe = sampleRecipe({ nutritionStale: true });
	const pendingEstimate: Recipe['nutrition'] = {
		calories: 480,
		fat: 16,
		saturatedFat: 4,
		sodium: 350,
		carbs: 58,
		fiber: 6,
		sugar: 3,
		protein: 22
	};
	const baseProps = {
		recipe,
		close: () => {},
		save: () => {},
		shop: () => {},
		plan: () => {},
		rate: () => {},
		nutrition: () => {},
		edit: () => {},
		remove: () => {},
		toggleHidden: () => {},
		tab: 'nutrition' as const
	};

	const busyHtml = render(RecipeDetailServer, {
		props: {
			...baseProps,
			busy: true,
			cancelNutrition: () => {},
			pendingNutrition: pendingEstimate
		}
	}).body;
	assert.match(busyHtml, /Refreshing nutrition estimate…/);
	assert.match(busyHtml, />Cancel<\/button>/);
	assert.doesNotMatch(busyHtml, /Review AI nutrition estimate/);

	const stagedHtml = render(RecipeDetailServer, {
		props: {
			...baseProps,
			busy: false,
			cancelNutrition: () => {},
			pendingNutrition: pendingEstimate,
			applyNutrition: () => {},
			discardNutrition: () => {}
		}
	}).body;
	assert.match(stagedHtml, /Review AI nutrition estimate/);
	assert.match(stagedHtml, />Apply estimate<\/button>/);
	assert.match(stagedHtml, />Discard<\/button>/);
	for (const row of NUTRITION_COMPARISON_ROWS) {
		assert.ok(stagedHtml.includes(row.label), `expected comparison card to include ${row.label}`);
	}
	assert.match(stagedHtml, /\+60/);
	assert.match(stagedHtml, /-30mg/);
	assert.match(stagedHtml, /No change/);
	assert.doesNotMatch(stagedHtml, />Cancel<\/button>/);

	// Inline Edit tags button renders alongside clickable browse tag badges and matches canonical variants
	const browseHtml = render(RecipeDetailServer, {
		props: {
			...baseProps,
			recipe: sampleRecipe({ tags: ['weeknight', 'pasta'] }),
			tab: 'recipe' as const,
			busy: false,
			activeTags: ['weeknights'],
			householdTags: ['weeknight', 'vegetarian', 'meal-prep'],
			filterByTag: () => {},
			onUpdateTags: () => {}
		}
	}).body;
	assert.match(browseHtml, /class="secondary edit-recipe-tags-button\b[^"]*"/);
	assert.match(browseHtml, /Edit tags<\/button>/);
	assert.match(browseHtml, /aria-pressed="true"[^>]*>weeknight<\/button>/);
	assert.match(browseHtml, /aria-pressed="false"[^>]*>pasta<\/button>/);

	// Scheduled slot strip renders above detail-actions with cooked status and Reopen button
	const scheduledHtml = render(RecipeDetailServer, {
		props: {
			...baseProps,
			tab: 'recipe' as const,
			busy: false,
			scheduledMeal: {
				label: 'Scheduled · Tue, Dec 8 · Dinner · 2 servings',
				cookedLabel: 'Cooked Dec 8',
				canReopen: true,
				reopenLabel: 'Reopen Lemon Herb Pasta Dinner 2026-12-08'
			},
			onreopen: () => {}
		}
	}).body;
	const stripIdx = scheduledHtml.indexOf('class="detail-scheduled-strip');
	const actionsIdx = scheduledHtml.indexOf('class="detail-actions');
	assert.notEqual(stripIdx, -1, 'expected scheduled slot strip');
	assert.notEqual(actionsIdx, -1, 'expected detail-actions');
	assert.ok(stripIdx < actionsIdx, 'expected scheduled slot strip above detail-actions');
	assert.ok(scheduledHtml.includes('Scheduled · Tue, Dec 8 · Dinner · 2 servings'));
	assert.ok(scheduledHtml.includes('Cooked Dec 8'));
	assert.match(
		scheduledHtml,
		/<button[^>]*class="secondary detail-reopen-button[^"]*"[^>]*aria-label="Reopen Lemon Herb Pasta Dinner 2026-12-08"[^>]*>Reopen<\/button>/
	);
});

test('RecipeDetail inline Edit tags resolves canonical variants and dismisses on Escape before closing dialog, and RecipeImport/RecipeEditor render searchable tag suggestions', () => {
	// 1. RecipeDetail client VM: inline Edit tags toggles/adds canonical tags and Escape closes editor first
	let detailApi!: {
		readonly editingTags: boolean;
		readonly newTagCandidate: string;
		setTagQuery: (q: string) => void;
		toggleInlineTags: () => void;
		commitTagToggle: (rawTag: string, clearQuery?: boolean) => void;
		handleTagQueryKeydown: (e: KeyboardEvent) => void;
		handleEscape: (e: KeyboardEvent) => void;
	};
	const hookedDetailJs = compileSvelteClientScript(
		injectScriptHook(
			readRepoFile('src/lib/components/RecipeDetail.svelte'),
			`
	(globalThis as any).__onDetailInit?.({
		get editingTags() { return editingTags; },
		get newTagCandidate() { return newTagCandidate; },
		setTagQuery: (q: string) => { tagQuery = q; },
		toggleInlineTags: () => { void toggleTagEditor(); },
		commitTagToggle,
		handleTagQueryKeydown,
		handleEscape
	});`,
			'src/lib/components/RecipeDetail.svelte'
		),
		'src/lib/components/RecipeDetail.svelte'
	);
	const DetailClient = loadSvelteClientComponent(hookedDetailJs, {
		label: 'src/lib/components/RecipeDetail.svelte',
		allowlist: createPageModulePreset({}, { mode: 'client-script' }),
		globals: {
			__onDetailInit: (api: typeof detailApi) => {
				detailApi = api;
			}
		}
	});

	let closeCalls = 0;
	let liveRecipe = svelteClient.proxy(sampleRecipe({ tags: ['pasta', 'quick'] }));
	const disposeDetail = svelteClient.effect_root(() => {
		DetailClient(null, {
			get recipe() {
				return liveRecipe;
			},
			householdTags: ['dessert', 'weeknight', 'quick'],
			close: () => {
				closeCalls += 1;
			},
			onUpdateTags: (next: string[]) => {
				liveRecipe.tags = next;
			},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {},
			busy: false
		});
	});
	try {
		assert.equal(detailApi.editingTags, false);
		detailApi.toggleInlineTags();
		assert.equal(detailApi.editingTags, true);
		detailApi.commitTagToggle('quick');
		assert.deepEqual(liveRecipe.tags, ['pasta']);

		// Enter on plural variant 'desserts' resolves against existing household tag 'dessert'
		detailApi.setTagQuery('desserts');
		detailApi.handleTagQueryKeydown({
			key: 'Enter',
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.deepEqual(liveRecipe.tags, ['pasta', 'dessert']);

		// First Escape closes inline tag editor without closing RecipeDetail modal
		let firstPrevented = false;
		detailApi.handleEscape({
			preventDefault: () => {
				firstPrevented = true;
			}
		} as unknown as KeyboardEvent);
		assert.equal(firstPrevented, true);
		assert.equal(detailApi.editingTags, false);
		assert.equal(closeCalls, 0);

		// Re-open, add brand-new tag via Enter, then close on Escape
		detailApi.toggleInlineTags();
		detailApi.setTagQuery('holiday baking');
		assert.equal(detailApi.newTagCandidate, 'holiday baking');
		detailApi.handleTagQueryKeydown({
			key: 'Enter',
			preventDefault: () => {}
		} as unknown as KeyboardEvent);
		assert.deepEqual(liveRecipe.tags, ['pasta', 'dessert', 'holiday baking']);

		// Close inline editor on Escape, then second Escape closes RecipeDetail modal
		detailApi.handleEscape({ preventDefault: () => {} } as unknown as KeyboardEvent);
		assert.equal(detailApi.editingTags, false);
		assert.equal(closeCalls, 0);
		detailApi.handleEscape({ preventDefault: () => {} } as unknown as KeyboardEvent);
		assert.equal(closeCalls, 1);
	} finally {
		disposeDetail();
	}

	// 2. RecipeImport & RecipeEditor SSR: render SearchPicker + suggested household tags, with RecipeImport Tags above collapsed More recipe details
	const serverPreset = createPageModulePreset({ svelte: svelteRuntime }, { mode: 'server' });
	const FormFieldServer = loadSvelteServerComponent(
		compileSvelteServer(readRepoFile('src/lib/components/FormField.svelte'), 'FormField.svelte'),
		serverPreset,
		{},
		'FormField.svelte'
	);
	const SearchPickerServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/SearchPicker.svelte'),
			'SearchPicker.svelte'
		),
		serverPreset,
		{},
		'SearchPicker.svelte'
	);
	const ModalDialogServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/ModalDialog.svelte'),
			'ModalDialog.svelte'
		),
		serverPreset,
		{},
		'ModalDialog.svelte'
	);
	const componentAllowlist = {
		...serverPreset,
		'./FormField.svelte': componentModule(FormFieldServer),
		'./StatusRegion.svelte': noopComponentModule,
		'#lib/components/FormField.svelte': componentModule(FormFieldServer),
		'#lib/components/SearchPicker.svelte': componentModule(SearchPickerServer),
		'#lib/components/ModalDialog.svelte': componentModule(ModalDialogServer)
	};

	const RecipeImportServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/RecipeImport.svelte'),
			'RecipeImport.svelte'
		),
		componentAllowlist,
		{},
		'RecipeImport.svelte'
	);
	const importReviewHtml = render(RecipeImportServer, {
		props: {
			householdTags: ['dessert', 'weeknight', 'high-protein'],
			session: {
				url: '',
				text: '',
				photo: '',
				photoName: '',
				draft: sampleRecipe({ title: 'Berry Tart', tags: ['dessert'] }),
				baseline: null,
				assumptions: [],
				reviewingDraft: true
			},
			capture: async () => null,
			save: () => {}
		}
	}).body;
	const importTagsIdx = importReviewHtml.indexOf('id="import-tags"');
	const importPickerIdx = importReviewHtml.indexOf('id="import-tag-picker"');
	const moreDetailsIdx = importReviewHtml.indexOf('More recipe details');
	assert.notEqual(importTagsIdx, -1, 'expected #import-tags in RecipeImport review form');
	assert.notEqual(importPickerIdx, -1, 'expected #import-tag-picker SearchPicker in RecipeImport');
	assert.notEqual(moreDetailsIdx, -1, 'expected More recipe details disclosure in RecipeImport');
	assert.ok(
		importTagsIdx < moreDetailsIdx && importPickerIdx < moreDetailsIdx,
		'expected Tags input and SearchPicker above collapsed More recipe details disclosure'
	);
	assert.match(importReviewHtml, /aria-label="weeknight add tag"/);

	const RecipeEditorServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/RecipeEditor.svelte'),
			'RecipeEditor.svelte'
		),
		componentAllowlist,
		{},
		'RecipeEditor.svelte'
	);
	const editorHtml = render(RecipeEditorServer, {
		props: {
			recipe: sampleRecipe({ tags: ['dessert'] }),
			householdTags: ['dessert', 'weeknight', 'meal-prep'],
			cancel: () => {},
			save: () => {}
		}
	}).body;
	assert.match(editorHtml, /id="editor-tags"/);
	assert.match(editorHtml, /id="editor-tag-picker"/);
	assert.match(editorHtml, /aria-label="weeknight add tag"/);
});

test('RecipeDetail renders per-recipe cook count, last-cooked date, and recent cook dates inside .detail-meta', (t) => {
	const componentAllowlist = {
		...createPageModulePreset({}, { mode: 'server' }),
		'#lib/components/ModalDialog.svelte': componentModule(
			loadSvelteServerComponent(
				compileSvelteServer(
					readRepoFile('src/lib/components/ModalDialog.svelte'),
					'ModalDialog.svelte'
				),
				{
					...createPageModulePreset({}, { mode: 'server' }),
					'#lib/components/DialogCloseButton.svelte': noopComponentModule
				},
				{},
				'ModalDialog.svelte'
			)
		),
		'#lib/components/StatusRegion.svelte': noopComponentModule,
		'#lib/components/ToggleButton.svelte': noopComponentModule
	};
	const RecipeDetailServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/RecipeDetail.svelte'),
			'RecipeDetail.svelte'
		),
		componentAllowlist,
		{},
		'RecipeDetail.svelte'
	);

	const baseProps = {
		recipe: sampleRecipe(),
		close: () => {},
		save: () => {},
		shop: () => {},
		plan: () => {},
		rate: () => {},
		nutrition: () => {},
		edit: () => {},
		remove: () => {},
		toggleHidden: () => {},
		busy: false
	};

	const neverCookedHtml = render(RecipeDetailServer, { props: baseProps }).body;
	assert.match(neverCookedHtml, /class="detail-cook-history"[\s\S]*?Never cooked/);
	assert.doesNotMatch(neverCookedHtml, /class="detail-recent-cooks"/);

	t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15, 12) });
	const dec4 = new Date(2026, 11, 4, 12, 0, 0).toISOString();
	const nov20 = new Date(2025, 10, 20, 12, 0, 0).toISOString();
	const cookedHtml = render(RecipeDetailServer, {
		props: {
			...baseProps,
			cookSummary: {
				recipeId: 'lemon-pasta',
				cookCount: 3,
				lastCookedAt: dec4,
				lastCookedTime: Date.parse(dec4),
				recentMeals: [
					{
						mealId: 'm-3',
						completedAt: dec4,
						completedTime: Date.parse(dec4),
						date: '2026-12-04',
						slot: 'Dinner'
					},
					{
						mealId: 'm-2',
						completedAt: nov20,
						completedTime: Date.parse(nov20),
						date: '2025-11-20',
						slot: 'Dinner'
					}
				]
			}
		}
	}).body;
	assert.match(cookedHtml, /class="detail-cook-history"[\s\S]*?Cooked 3 times · Last cooked/);
	assert.match(cookedHtml, /class="detail-recent-cooks"[\s\S]*?Recent: Dec 4, Nov 20, 2025/);
});

test('RecipeDetail renders decimal servings input, multiplier presets, and keeps actions enabled for fractional servings', () => {
	const componentAllowlist = {
		...createPageModulePreset({}, { mode: 'server' }),
		'#lib/components/ModalDialog.svelte': componentModule(
			loadSvelteServerComponent(
				compileSvelteServer(
					readRepoFile('src/lib/components/ModalDialog.svelte'),
					'ModalDialog.svelte'
				),
				{
					...createPageModulePreset({}, { mode: 'server' }),
					'#lib/components/DialogCloseButton.svelte': noopComponentModule
				},
				{},
				'ModalDialog.svelte'
			)
		),
		'#lib/components/StatusRegion.svelte': noopComponentModule,
		'#lib/components/ToggleButton.svelte': noopComponentModule
	};
	const RecipeDetailServer = loadSvelteServerComponent(
		compileSvelteServer(
			readRepoFile('src/lib/components/RecipeDetail.svelte'),
			'RecipeDetail.svelte'
		),
		componentAllowlist,
		{},
		'RecipeDetail.svelte'
	);

	const html = render(RecipeDetailServer, {
		props: {
			recipe: sampleRecipe({ servings: 3 }),
			initialServings: 1.5,
			hasCustomServings: true,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {},
			busy: false
		}
	}).body;

	assert.match(html, /inputmode="decimal"/);
	assert.match(html, /min="0\.25"/);
	assert.match(html, /step="any"/);
	assert.match(html, /0\.25–10,000 servings or pick a multiplier/);
	assert.match(html, /aria-pressed="true"[^>]*aria-label="Scale recipe by 0\.5×"[^>]*>0\.5×/);
	assert.match(html, /aria-pressed="false"[^>]*aria-label="Scale recipe by 1×"[^>]*>1×/);
	assert.match(html, /aria-pressed="false"[^>]*aria-label="Scale recipe by 1\.5×"[^>]*>1\.5×/);
	assert.match(html, /aria-pressed="false"[^>]*aria-label="Scale recipe by 2×"[^>]*>2×/);
	assert.doesNotMatch(html, /class="error"[^>]*role="alert"/);
	assert.doesNotMatch(
		html,
		/<button[^>]*disabled[^>]*>[\s\S]*?(?:Mark cooked|Plan a meal|Shopping list|Share|Duplicate)/
	);

	// Regression: at the lower serving limit (0.25), only 1× reports aria-pressed="true" (not 0.5×)
	const minLimitHtml = render(RecipeDetailServer, {
		props: {
			recipe: sampleRecipe({ servings: MIN_RECIPE_SERVINGS }),
			initialServings: MIN_RECIPE_SERVINGS,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {},
			busy: false
		}
	}).body;
	assert.match(
		minLimitHtml,
		/aria-pressed="false"[^>]*aria-label="Scale recipe by 0\.5×"[^>]*>0\.5×/
	);
	assert.match(minLimitHtml, /aria-pressed="true"[^>]*aria-label="Scale recipe by 1×"[^>]*>1×/);
	assert.match(
		minLimitHtml,
		/aria-pressed="false"[^>]*aria-label="Scale recipe by 1\.5×"[^>]*>1\.5×/
	);
	assert.match(minLimitHtml, /aria-pressed="false"[^>]*aria-label="Scale recipe by 2×"[^>]*>2×/);

	// Regression: at the upper serving limit (10,000), only 1× reports aria-pressed="true" (not 1.5× or 2×)
	const maxLimitHtml = render(RecipeDetailServer, {
		props: {
			recipe: sampleRecipe({ servings: MAX_SERVINGS }),
			initialServings: MAX_SERVINGS,
			close: () => {},
			save: () => {},
			shop: () => {},
			plan: () => {},
			rate: () => {},
			nutrition: () => {},
			edit: () => {},
			remove: () => {},
			toggleHidden: () => {},
			busy: false
		}
	}).body;
	assert.match(
		maxLimitHtml,
		/aria-pressed="false"[^>]*aria-label="Scale recipe by 0\.5×"[^>]*>0\.5×/
	);
	assert.match(maxLimitHtml, /aria-pressed="true"[^>]*aria-label="Scale recipe by 1×"[^>]*>1×/);
	assert.match(
		maxLimitHtml,
		/aria-pressed="false"[^>]*aria-label="Scale recipe by 1\.5×"[^>]*>1\.5×/
	);
	assert.match(maxLimitHtml, /aria-pressed="false"[^>]*aria-label="Scale recipe by 2×"[^>]*>2×/);

	// Regression: clamped near-limit servings (e.g. 8,000 -> 10,000 or 0.3 -> 0.25) do not mark clamped presets active
	for (const [recipeServings, initialServings] of [
		[0.3, MIN_RECIPE_SERVINGS],
		[8_000, MAX_SERVINGS]
	] as const) {
		const clampedHtml = render(RecipeDetailServer, {
			props: {
				recipe: sampleRecipe({ servings: recipeServings }),
				initialServings,
				close: () => {},
				save: () => {},
				shop: () => {},
				plan: () => {},
				rate: () => {},
				nutrition: () => {},
				edit: () => {},
				remove: () => {},
				toggleHidden: () => {},
				busy: false
			}
		}).body;
		for (const label of ['0\\.5×', '1×', '1\\.5×', '2×']) {
			assert.match(
				clampedHtml,
				new RegExp(`aria-pressed="false"[^>]*aria-label="Scale recipe by ${label}"`)
			);
		}
	}
});

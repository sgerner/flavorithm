import assert from 'node:assert/strict';
import test from 'node:test';
import {
	appStateSchema,
	isCanonicallyEqual,
	isKitchenState,
	isKitchenValidationSpied,
	isStrictlyNormalizedKitchenState,
	validateKitchenState
} from '../src/lib/state-schema.ts';
import type { AppState, ShoppingItem } from '../src/lib/types.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';

const { parseKitchenBackupJson } = await import('../src/lib/kitchen-export.ts');
const backend = await import('../src/lib/server/db.ts');

function buildFullNormalizedState(): AppState {
	const activeShoppingWithNote: ShoppingItem = {
		id: 'shop-1',
		name: 'Olive oil',
		quantity: 1,
		unit: 'bottle',
		checked: false,
		note: 'Cold-pressed California brand from Trader Joes',
		category: 'Pantry',
		sourceKey: 'recipe:r-1',
		requirementKey: 'olive oil::bottle',
		requirementQuantity: 1,
		customized: true,
		sample: false,
		restockQuantity: 2,
		restockUnit: 'bottle',
		restockSample: false
	};

	const activeShoppingWithoutNote: ShoppingItem = {
		id: 'shop-2',
		name: 'Sea salt',
		quantity: 1,
		unit: 'box',
		checked: true
	};

	const retiredShoppingWithNote: ShoppingItem = {
		id: 'retired-shop-1',
		name: 'San Marzano tomatoes',
		quantity: 2,
		unit: 'can',
		checked: true,
		note: 'Whole peeled, DOP certified',
		category: 'Canned Goods',
		sourceKey: 'meal:m-1',
		requirementKey: 'san marzano tomatoes::can',
		requirementQuantity: 2,
		customized: false,
		sample: true,
		restockQuantity: 4,
		restockUnit: 'can',
		restockSample: true
	};

	return {
		pantry: [
			{
				id: 'p-1',
				name: 'Arborio rice',
				quantity: 500,
				unit: 'g',
				category: 'Grains',
				expires: '2027-06-01',
				sample: false,
				restockQuantity: 1000
			}
		],
		recipes: [
			{
				id: 'r-1',
				title: 'Mushroom Risotto',
				description: 'Creamy stovetop risotto with roasted cremini mushrooms.',
				image: 'https://images.example.com/risotto.jpg',
				time: 45,
				prepTime: 15,
				cookTime: 30,
				servings: 4,
				difficulty: 'Medium',
				cuisine: 'Italian',
				tags: ['Comfort', 'Vegetarian'],
				ingredients: [
					{
						name: 'Arborio rice',
						quantity: 300,
						unit: 'g',
						note: 'Unrinsed',
						section: 'Base'
					}
				],
				steps: ['Toast the rice in olive oil.', 'Ladle warm stock gradually.'],
				stepSections: ['Prep', 'Simmer'],
				nutrition: {
					calories: 480,
					fat: 14,
					saturatedFat: 4,
					sodium: 620,
					carbs: 72,
					fiber: 4,
					sugar: 3,
					protein: 13
				},
				source: 'https://recipes.example.com/mushroom-risotto',
				sourceName: 'Example Kitchen',
				provenance: 'web-import',
				importNotes: ['Converted cups to grams'],
				nutritionStale: false,
				rating: 5,
				saved: true,
				sampleSaved: false,
				hidden: false
			}
		],
		meals: [
			{
				id: 'm-1',
				date: '2026-12-07',
				slot: 'Dinner',
				recipeId: 'r-1',
				servings: 4,
				note: 'Serve with green salad',
				completedAt: '2026-12-07T19:30:00.000Z',
				leftoverServings: 1,
				pantryDeductions: [
					{
						pantryId: 'p-1',
						name: 'Arborio rice',
						quantity: 300,
						unit: 'g'
					}
				],
				retiredShopping: [retiredShoppingWithNote],
				sample: false
			}
		],
		shopping: [activeShoppingWithNote, activeShoppingWithoutNote],
		dismissedShopping: {
			'week:2026-12-07': {
				'water::cup': true
			}
		},
		preferences: {
			diet: 'Vegetarian',
			allergies: 'Tree nuts',
			maxTime: 60,
			complexity: 'Medium',
			cuisines: ['Italian', 'Japanese'],
			pinnedTags: ['Comfort'],
			onboardingStatus: 'completed',
			theme: 'nosh',
			dark: true,
			provider: 'openai',
			model: 'gpt-5',
			reasoning: {
				effort: 'medium',
				enabled: true,
				budgetTokens: 2048
			},
			ratings: {
				'r-1': 5
			},
			chatgptAccountId: 'acct-123',
			usePersonalAI: true
		}
	};
}

test('fast-path appStateSchema.safeParse matches full Zod parsing across all required and optional AppState fields', () => {
	const fullState = buildFullNormalizedState();

	assert.equal(
		isStrictlyNormalizedKitchenState(fullState),
		true,
		'fixture must qualify for the fast normalized validation path'
	);

	const fastParsed = appStateSchema.safeParse(fullState);
	const zodParsed = appStateSchema.safeParse(fullState, {});

	assert.equal(fastParsed.success, true);
	assert.equal(zodParsed.success, true);
	if (!fastParsed.success || !zodParsed.success) return;

	assert.deepEqual(fastParsed.data, zodParsed.data);
	assert.equal(isCanonicallyEqual(fastParsed.data, zodParsed.data), true);
	assert.equal(isCanonicallyEqual(fastParsed.data, fullState), true);

	assert.equal(fastParsed.data.shopping[0]?.note, 'Cold-pressed California brand from Trader Joes');
	assert.equal('note' in (fastParsed.data.shopping[1] ?? {}), false);
	assert.equal(fastParsed.data.meals[0]?.retiredShopping?.[0]?.note, 'Whole peeled, DOP certified');

	// Fast-path cloning must return fresh references isolated from input.
	assert.notEqual(fastParsed.data, fullState);
	assert.notEqual(fastParsed.data.shopping[0], fullState.shopping[0]);
	assert.notEqual(
		fastParsed.data.meals[0]?.retiredShopping?.[0],
		fullState.meals[0]?.retiredShopping?.[0]
	);

	const validated = validateKitchenState(fullState);
	assert.deepEqual(validated, zodParsed.data);
});

test('isKitchenState returns true for normalized states with shopping notes whether safeParse is unspied or spied', () => {
	const fullState = buildFullNormalizedState();

	assert.equal(isKitchenValidationSpied(), false);
	assert.equal(isKitchenState(fullState), true);

	const originalSafeParse = appStateSchema.safeParse;
	let spyCalls = 0;
	appStateSchema.safeParse = ((...args: Parameters<typeof originalSafeParse>) => {
		spyCalls += 1;
		return originalSafeParse.apply(appStateSchema, args);
	}) as typeof originalSafeParse;
	try {
		assert.equal(isKitchenValidationSpied(), true);
		assert.equal(isKitchenState(fullState), true);
		assert.equal(spyCalls, 1);
	} finally {
		appStateSchema.safeParse = originalSafeParse;
	}
});

test('saveStateWithEtag and getState round-trip shopping and retired meal shopping notes without loss', async () => {
	const { user } = await backend.registerUser(
		'Notes Tester',
		'shopping-notes@example.test',
		'a sufficiently long password'
	);
	const state = buildFullNormalizedState();
	const etag = backend.getStateEtag(user);

	const saved = backend.saveStateWithEtag(user, state, {
		ifMatch: etag,
		ifNoneMatch: null
	});
	assert.equal(saved.state.shopping[0]?.note, 'Cold-pressed California brand from Trader Joes');
	assert.equal('note' in (saved.state.shopping[1] ?? {}), false);
	assert.equal(saved.state.meals[0]?.retiredShopping?.[0]?.note, 'Whole peeled, DOP certified');

	const reloaded = backend.getState(user);
	assert.ok(reloaded);
	assert.equal(reloaded.shopping[0]?.note, 'Cold-pressed California brand from Trader Joes');
	assert.equal('note' in (reloaded.shopping[1] ?? {}), false);
	assert.equal(reloaded.meals[0]?.retiredShopping?.[0]?.note, 'Whole peeled, DOP certified');
});

test('parseKitchenBackupJson preserves shopping and retired meal shopping notes on normalized backup payloads', () => {
	const state = buildFullNormalizedState();
	assert.equal(isStrictlyNormalizedKitchenState(state), true);

	const archiveJson = JSON.stringify({
		exportedAt: '2026-12-07T18:30:00.000Z',
		source: 'guest',
		hasPendingChanges: false,
		state
	});

	const parsed = parseKitchenBackupJson(archiveJson);
	assert.equal(parsed.ok, true);
	if (!parsed.ok) return;

	assert.equal(parsed.state.shopping[0]?.note, 'Cold-pressed California brand from Trader Joes');
	assert.equal('note' in (parsed.state.shopping[1] ?? {}), false);
	assert.equal(parsed.state.meals[0]?.retiredShopping?.[0]?.note, 'Whole peeled, DOP certified');

	const serverExportJson = JSON.stringify({
		exportedAt: '2026-12-07T18:30:00.000Z',
		state
	});

	const parsedServer = parseKitchenBackupJson(serverExportJson);
	assert.equal(parsedServer.ok, true);
	if (!parsedServer.ok) return;

	assert.equal(
		parsedServer.state.shopping[0]?.note,
		'Cold-pressed California brand from Trader Joes'
	);
	assert.equal('note' in (parsedServer.state.shopping[1] ?? {}), false);
	assert.equal(
		parsedServer.state.meals[0]?.retiredShopping?.[0]?.note,
		'Whole peeled, DOP certified'
	);
});

test('menus schema validates optional menus, fast-path parity, duplicate ids, and 50-menu / 42-item caps', () => {
	const base = buildFullNormalizedState();
	assert.equal(isStrictlyNormalizedKitchenState(base), true);

	const withMenus: AppState = {
		...base,
		menus: [
			{
				id: 'menu-1',
				name: 'Weeknight Favorites',
				days: 2,
				items: [
					{ dayOffset: 0, slot: 'Dinner', recipeId: 'r-1', servings: 4 },
					{ dayOffset: 3, slot: 'Lunch', note: 'Leftovers' }
				]
			}
		]
	};
	assert.equal(isStrictlyNormalizedKitchenState(withMenus), true);
	const validated = validateKitchenState(withMenus);
	assert.ok(validated);
	assert.equal(isCanonicallyEqual(validated, withMenus), true);

	// Duplicate menu IDs rejected
	const dupIds = {
		...withMenus,
		menus: [withMenus.menus![0]!, { ...withMenus.menus![0]! }]
	};
	assert.equal(appStateSchema.safeParse(dupIds).success, false);
	assert.equal(isStrictlyNormalizedKitchenState(dupIds), false);

	// > 50 menus rejected
	const tooManyMenus = {
		...base,
		menus: Array.from({ length: 51 }, (_, i) => ({
			id: `m-${i}`,
			name: `Menu ${i}`,
			days: 1,
			items: [{ dayOffset: 0, slot: 'Dinner', note: 'Soup' }]
		}))
	};
	assert.equal(appStateSchema.safeParse(tooManyMenus).success, false);

	// > 42 items in a menu rejected
	const tooManyItems = {
		...base,
		menus: [
			{
				id: 'm-big',
				name: 'Too big',
				days: 7,
				items: Array.from({ length: 43 }, (_, i) => ({
					dayOffset: i % 7,
					slot: 'Dinner',
					note: `Meal ${i}`
				}))
			}
		]
	};
	assert.equal(appStateSchema.safeParse(tooManyItems).success, false);

	// Recipe entry missing servings rejected
	const missingServings = {
		...base,
		menus: [
			{
				id: 'm-bad',
				name: 'Missing servings',
				days: 1,
				items: [{ dayOffset: 0, slot: 'Dinner', recipeId: 'r-1' }]
			}
		]
	};
	assert.equal(appStateSchema.safeParse(missingServings).success, false);
});

test('shopping store field validates 1..80 trimmed strings, omits blank stores, and preserves fast-path parity', () => {
	const base = buildFullNormalizedState();
	const withStore: AppState = {
		...base,
		shopping: [
			{
				...base.shopping[0]!,
				store: 'Costco'
			},
			base.shopping[1]!
		]
	};
	assert.equal(isStrictlyNormalizedKitchenState(withStore), true);
	const fastParsed = appStateSchema.safeParse(withStore);
	assert.equal(fastParsed.success, true);
	if (!fastParsed.success) return;
	assert.equal(fastParsed.data.shopping[0]?.store, 'Costco');
	assert.equal('store' in (fastParsed.data.shopping[1] ?? {}), false);

	// Trimming and blank-omission on slow Zod path
	const untrimmed = {
		...base,
		shopping: [
			{ ...base.shopping[0]!, store: "  Trader Joe's  " },
			{ ...base.shopping[1]!, store: '   ' }
		]
	};
	assert.equal(isStrictlyNormalizedKitchenState(untrimmed), false);
	const normalized = appStateSchema.safeParse(untrimmed);
	assert.equal(normalized.success, true);
	if (!normalized.success) return;
	assert.equal(normalized.data.shopping[0]?.store, "Trader Joe's");
	assert.equal('store' in (normalized.data.shopping[1] ?? {}), false);

	// > 80 chars rejected
	const tooLong = {
		...base,
		shopping: [{ ...base.shopping[0]!, store: 'S'.repeat(81) }]
	};
	assert.equal(appStateSchema.safeParse(tooLong).success, false);
});

test('pantry item location validates optional trimmed strings up to 100 chars with fast-path parity and backward compatibility', () => {
	const base = buildFullNormalizedState();
	// Existing payloads without location continue to pass fast-path and Zod parsing.
	assert.equal('location' in base.pantry[0]!, false);
	assert.equal(isStrictlyNormalizedKitchenState(base), true);

	const withLocation: AppState = {
		...base,
		pantry: [
			{
				...base.pantry[0]!,
				location: 'Pantry'
			},
			{
				id: 'p-2',
				name: 'Greek yogurt',
				quantity: 1,
				unit: 'tub',
				category: 'Dairy & eggs',
				location: 'Fridge'
			},
			{
				id: 'p-3',
				name: 'Olive oil',
				quantity: 1,
				unit: 'bottle',
				category: 'Oils & condiments'
			}
		]
	};
	assert.equal(isStrictlyNormalizedKitchenState(withLocation), true);
	const fastParsed = appStateSchema.safeParse(withLocation);
	const zodParsed = appStateSchema.safeParse(withLocation, {});
	assert.equal(fastParsed.success, true);
	assert.equal(zodParsed.success, true);
	if (!fastParsed.success || !zodParsed.success) return;
	assert.deepEqual(fastParsed.data, zodParsed.data);
	assert.equal(fastParsed.data.pantry[0]?.location, 'Pantry');
	assert.equal(fastParsed.data.pantry[1]?.location, 'Fridge');
	assert.equal('location' in fastParsed.data.pantry[2]!, false);

	// Untrimmed or blank location falls off fast-path and is normalized/omitted by Zod.
	const untrimmed = {
		...base,
		pantry: [
			{ ...base.pantry[0]!, location: '  Freezer  ' },
			{ id: 'p-blank', name: 'Salt', quantity: 1, unit: 'box', category: 'Spices', location: '   ' }
		]
	};
	assert.equal(isStrictlyNormalizedKitchenState(untrimmed), false);
	const normalized = appStateSchema.safeParse(untrimmed);
	assert.equal(normalized.success, true);
	if (normalized.success) {
		assert.equal(normalized.data.pantry[0]?.location, 'Freezer');
		assert.equal('location' in normalized.data.pantry[1]!, false);
	}

	// Location longer than 100 chars is rejected.
	const tooLong = {
		...base,
		pantry: [{ ...base.pantry[0]!, location: 'L'.repeat(101) }]
	};
	assert.equal(isStrictlyNormalizedKitchenState(tooLong), false);
	assert.equal(appStateSchema.safeParse(tooLong).success, false);
});

test('pantry minQuantity schema validates positive bounded values, preserves them on fast-path clone, and rejects invalid thresholds', () => {
	const base = buildFullNormalizedState();
	const withMinQuantity = {
		...base,
		pantry: [
			{
				id: 'oil-1',
				name: 'Olive oil',
				quantity: 200,
				unit: 'ml',
				category: 'Oils & condiments',
				minQuantity: 500
			},
			{
				id: 'salt-1',
				name: 'Sea salt',
				quantity: 1,
				unit: 'jar',
				category: 'Spices'
			}
		]
	};
	assert.equal(isStrictlyNormalizedKitchenState(withMinQuantity), true);
	const parsed = appStateSchema.safeParse(withMinQuantity);
	assert.equal(parsed.success, true);
	if (parsed.success) {
		assert.equal(parsed.data.pantry[0]?.minQuantity, 500);
		assert.equal('minQuantity' in (parsed.data.pantry[1] ?? {}), false);
		assert.equal(isCanonicallyEqual(parsed.data, withMinQuantity), true);
	}

	// Zero, negative, over-limit, and non-numeric minQuantity rejected
	for (const badMin of [0, -10, 1_000_001, Number.NaN, '500']) {
		const invalid = {
			...base,
			pantry: [
				{
					id: 'oil-bad',
					name: 'Olive oil',
					quantity: 200,
					unit: 'ml',
					category: 'Oils & condiments',
					minQuantity: badMin
				}
			]
		};
		assert.equal(appStateSchema.safeParse(invalid).success, false);
		assert.equal(isStrictlyNormalizedKitchenState(invalid), false);
	}
});

test('savedFilters schema validates, normalizes, enforces fast-path parity, and rejects invalid values or > 20 entries', () => {
	const base = buildFullNormalizedState();
	const withSavedFilters: AppState = {
		...base,
		preferences: {
			...base.preferences,
			savedFilters: [
				{
					id: 'sf-1',
					name: 'Weeknight 30m',
					tags: ['Weeknight'],
					ratingFilter: '4+',
					maxTime: 30
				},
				{
					id: 'sf-2',
					name: 'High protein vegetarian',
					presets: ['Plant-powered', 'High protein'],
					pantryOnly: true,
					cookStatus: 'never-cooked',
					hideConflictingRecipes: true,
					cuisine: 'Mediterranean',
					query: 'chickpea'
				}
			]
		}
	};

	assert.equal(isStrictlyNormalizedKitchenState(withSavedFilters), true);
	const fastParsed = appStateSchema.safeParse(withSavedFilters);
	const zodParsed = appStateSchema.safeParse(withSavedFilters, {});
	assert.equal(fastParsed.success, true);
	assert.equal(zodParsed.success, true);
	if (fastParsed.success && zodParsed.success) {
		assert.deepEqual(fastParsed.data, zodParsed.data);
		assert.deepEqual(
			fastParsed.data.preferences.savedFilters,
			withSavedFilters.preferences.savedFilters
		);
		// Fresh clone isolation
		assert.notEqual(
			fastParsed.data.preferences.savedFilters?.[0],
			withSavedFilters.preferences.savedFilters?.[0]
		);
	}

	// Normalization strips defaults and empty arrays via Zod path, and fast-path rejects non-normalized form
	const nonNormalized = {
		...base,
		preferences: {
			...base.preferences,
			savedFilters: [
				{
					id: 'sf-norm',
					name: '  Quick   dinners  ',
					query: '   ',
					tags: ['Weeknight', 'weeknight'],
					cuisine: '  ',
					ratingFilter: 'any' as const,
					maxTime: null,
					pantryOnly: false,
					presets: ['High protein', 'Plant-powered'] as Array<
						'Plant-powered' | 'Comfort food' | 'High protein'
					>,
					cookStatus: 'all' as const,
					hideConflictingRecipes: false
				}
			]
		}
	};
	assert.equal(isStrictlyNormalizedKitchenState(nonNormalized), false);
	const normalizedParsed = appStateSchema.safeParse(nonNormalized);
	assert.equal(normalizedParsed.success, true);
	if (normalizedParsed.success) {
		assert.deepEqual(normalizedParsed.data.preferences.savedFilters, [
			{
				id: 'sf-norm',
				name: 'Quick dinners',
				tags: ['Weeknight'],
				presets: ['Plant-powered', 'High protein']
			}
		]);
		assert.equal(isStrictlyNormalizedKitchenState(normalizedParsed.data), true);
	}

	// Empty savedFilters array normalizes to undefined
	const emptyArr = { ...base, preferences: { ...base.preferences, savedFilters: [] } };
	assert.equal(isStrictlyNormalizedKitchenState(emptyArr), false);
	const emptyParsed = appStateSchema.safeParse(emptyArr);
	assert.equal(emptyParsed.success, true);
	if (emptyParsed.success) {
		assert.equal('savedFilters' in emptyParsed.data.preferences, false);
	}

	// Reject > 20 entries
	const tooMany = {
		...base,
		preferences: {
			...base.preferences,
			savedFilters: Array.from({ length: 21 }, (_, i) => ({
				id: `sf-${i}`,
				name: `Cookbook ${i}`
			}))
		}
	};
	assert.equal(appStateSchema.safeParse(tooMany).success, false);
	assert.equal(isStrictlyNormalizedKitchenState(tooMany), false);

	// Reject name > 60 chars
	const longName = {
		...base,
		preferences: {
			...base.preferences,
			savedFilters: [{ id: 'sf-long', name: 'A'.repeat(61) }]
		}
	};
	assert.equal(appStateSchema.safeParse(longName).success, false);
	assert.equal(isStrictlyNormalizedKitchenState(longName), false);

	// Reject invalid filter values
	const invalidMaxTime = {
		...base,
		preferences: {
			...base.preferences,
			savedFilters: [{ id: 'sf-bad-time', name: 'Bad time', maxTime: 25 }]
		}
	};
	assert.equal(appStateSchema.safeParse(invalidMaxTime).success, false);
	assert.equal(isStrictlyNormalizedKitchenState(invalidMaxTime), false);

	const invalidRating = {
		...base,
		preferences: {
			...base.preferences,
			savedFilters: [{ id: 'sf-bad-rating', name: 'Bad rating', ratingFilter: '2+' }]
		}
	};
	assert.equal(appStateSchema.safeParse(invalidRating).success, false);
	assert.equal(isStrictlyNormalizedKitchenState(invalidRating), false);

	const duplicateIds = {
		...base,
		preferences: {
			...base.preferences,
			savedFilters: [
				{ id: 'dup', name: 'First' },
				{ id: 'dup', name: 'Second' }
			]
		}
	};
	assert.equal(appStateSchema.safeParse(duplicateIds).success, false);
	assert.equal(isStrictlyNormalizedKitchenState(duplicateIds), false);

	const blankId = {
		...base,
		preferences: {
			...base.preferences,
			savedFilters: [{ id: '   ', name: 'Blank id' }]
		}
	};
	assert.equal(appStateSchema.safeParse(blankId).success, false);
	assert.equal(isStrictlyNormalizedKitchenState(blankId), false);
});

test('PantryDeduction preserves optional category, location, expires, and minQuantity across schema and guest storage', async () => {
	const { sanitizeKitchenState } = await import('../src/lib/guest-storage.ts');
	const base = buildFullNormalizedState();

	// Legacy deductions without optional metadata remain strictly normalized
	assert.equal(isStrictlyNormalizedKitchenState(base), true);
	assert.equal(appStateSchema.safeParse(base).success, true);

	// Updated fixture with metadata validates on both fast path and Zod path
	const withMeta: AppState = {
		...base,
		meals: [
			{
				...base.meals[0]!,
				pantryDeductions: [
					{
						pantryId: 'p-1',
						name: 'Chicken',
						quantity: 500,
						unit: 'g',
						category: 'Meat',
						location: 'Freezer',
						expires: '2026-12-09',
						minQuantity: 750
					}
				]
			}
		]
	};
	assert.equal(isStrictlyNormalizedKitchenState(withMeta), true);
	const parsed = appStateSchema.safeParse(withMeta);
	assert.equal(parsed.success, true);
	assert.deepEqual(parsed.data?.meals[0]?.pantryDeductions, withMeta.meals[0]?.pantryDeductions);

	// Whitespace-padded optional text is trimmed, minQuantity persists, and blank values are omitted
	const padded = {
		...base,
		meals: [
			{
				...base.meals[0]!,
				pantryDeductions: [
					{
						pantryId: 'p-1',
						name: 'Chicken',
						quantity: 500,
						unit: 'g',
						category: '  Meat  ',
						location: '  Freezer  ',
						expires: '  2026-12-09  ',
						minQuantity: 750
					},
					{
						pantryId: 'p-2',
						name: 'Salt',
						quantity: 5,
						unit: 'g',
						category: '   ',
						expires: ''
					}
				]
			}
		]
	};
	assert.equal(isStrictlyNormalizedKitchenState(padded), false);
	const validatedPadded = validateKitchenState(padded);
	assert.ok(validatedPadded);
	assert.deepEqual(validatedPadded.meals[0]?.pantryDeductions, [
		{
			pantryId: 'p-1',
			name: 'Chicken',
			quantity: 500,
			unit: 'g',
			category: 'Meat',
			location: 'Freezer',
			expires: '2026-12-09',
			minQuantity: 750
		},
		{
			pantryId: 'p-2',
			name: 'Salt',
			quantity: 5,
			unit: 'g'
		}
	]);

	// Guest-storage sanitizer preserves all deduction metadata
	const sanitized = sanitizeKitchenState(padded);
	assert.deepEqual(
		sanitized.meals[0]?.pantryDeductions,
		validatedPadded.meals[0]?.pantryDeductions
	);

	for (const badMinQuantity of [0, -1, 1_000_001, '750']) {
		const invalid = structuredClone(withMeta);
		invalid.meals[0]!.pantryDeductions![0]!.minQuantity = badMinQuantity as number;
		assert.equal(appStateSchema.safeParse(invalid).success, false);
		assert.equal(isStrictlyNormalizedKitchenState(invalid), false);
	}
	const tooLongLocation = structuredClone(withMeta);
	tooLongLocation.meals[0]!.pantryDeductions![0]!.location = 'x'.repeat(101);
	assert.equal(appStateSchema.safeParse(tooLongLocation).success, false);
	assert.equal(isStrictlyNormalizedKitchenState(tooLongLocation), false);
});

test('appStateSchema and validateKitchenState accept fractional servings from 0.25 to 10,000 and reject out-of-range values', () => {
	const base = buildFullNormalizedState();
	const recipe = {
		...base.recipes[0],
		id: 'r-frac',
		servings: 1.5
	};
	const validFractional = {
		...base,
		recipes: [recipe],
		meals: [
			{
				id: 'meal-frac',
				date: '2026-12-10',
				slot: 'Dinner',
				recipeId: recipe.id,
				servings: 0.5,
				leftoverServings: 0.25
			}
		],
		menus: [
			{
				id: 'menu-frac',
				name: 'Small batch',
				days: 1,
				items: [{ dayOffset: 0, slot: 'Dinner', recipeId: recipe.id, servings: 1.5 }]
			}
		]
	};

	const parsed = appStateSchema.safeParse(validFractional);
	assert.equal(parsed.success, true);
	if (!parsed.success) return;
	assert.equal(parsed.data.recipes[0].servings, 1.5);
	assert.equal(parsed.data.meals[0].servings, 0.5);
	assert.equal(parsed.data.menus?.[0].items[0].servings, 1.5);
	assert.equal(isStrictlyNormalizedKitchenState(parsed.data), true);
	assert.ok(validateKitchenState(parsed.data));

	for (const badServings of [0, -0.5, 0.24, 10_000.5]) {
		assert.equal(
			appStateSchema.safeParse({
				...validFractional,
				recipes: [{ ...recipe, servings: badServings }]
			}).success,
			false
		);
		assert.equal(
			appStateSchema.safeParse({
				...validFractional,
				meals: [{ ...validFractional.meals[0], servings: badServings }]
			}).success,
			false
		);
		assert.equal(
			appStateSchema.safeParse({
				...validFractional,
				menus: [
					{
						...validFractional.menus[0],
						items: [{ dayOffset: 0, slot: 'Dinner', recipeId: recipe.id, servings: badServings }]
					}
				]
			}).success,
			false
		);
	}
});

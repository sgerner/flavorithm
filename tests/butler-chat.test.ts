import assert from 'node:assert/strict';
import test from 'node:test';
import { applyButlerCommands } from '../src/lib/butler.ts';
import { createKitchenSync } from '../src/lib/client-sync.ts';
import { hasKitchenUndoDelta, mergeKitchenUndo } from '../src/lib/client-workflows.ts';
import { createInitialState, createNewUserState } from '../src/lib/data.ts';
import { sanitizeKitchenState } from '../src/lib/guest-storage.ts';
import {
	BUTLER_HISTORY_LIMIT,
	BUTLER_TIMEOUT_MESSAGE,
	butlerRequestError,
	createButlerChat,
	formatButlerMessage,
	matchesButlerSnapshot,
	pairButlerHistory,
	shouldRestoreDraft,
	snapshotButlerKitchen,
	type ButlerChatMessage,
	type ButlerChatResult,
	type ButlerTurn
} from '../src/lib/butler-chat.ts';
import type { AppState, Recipe } from '../src/lib/types.ts';

process.env.FLAVORITHM_DB_PATH = ':memory:';
const backendModulePath: string = '../src/lib/server/db.ts';
const backend = (await import(backendModulePath)) as typeof import('../src/lib/server/db.ts');

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function createHarness(options: {
	owner?: string;
	timeoutMs?: number;
	request: (
		prompt: string,
		history: ButlerTurn[],
		signal?: AbortSignal,
		recipeDrafts?: Recipe[]
	) => Promise<ButlerChatResult | null>;
}) {
	let kitchen: AppState = createInitialState();
	let owner = options.owner ?? 'user-1:house-1';
	let draft = '';
	let messages: ButlerChatMessage[] = [];
	let recipeDrafts: Recipe[] = [];
	let busy = false;
	let applying = '';
	let error = '';
	let failedPrompt = '';

	const chat = createButlerChat({
		getKitchen: () => kitchen,
		getOwner: () => owner,
		isWorking: () => busy || !!applying,
		getDraft: () => draft,
		setDraft: (value) => {
			draft = value;
		},
		getMessages: () => messages,
		setMessages: (value) => {
			messages = value;
		},
		getRecipeDrafts: () => recipeDrafts,
		setRecipeDrafts: (value) => {
			recipeDrafts = value;
		},
		setBusy: (value) => {
			busy = value;
		},
		setError: (value) => {
			error = value;
		},
		getFailedPrompt: () => failedPrompt,
		setFailedPrompt: (value) => {
			failedPrompt = value;
		},
		request: options.request,
		timeoutMs: options.timeoutMs
	});

	return {
		chat,
		get kitchen() {
			return kitchen;
		},
		set kitchen(value: AppState) {
			kitchen = value;
		},
		get owner() {
			return owner;
		},
		setOwner(next: string) {
			owner = next;
			chat.cancelRequest();
			messages = [];
			recipeDrafts = [];
			draft = '';
			error = '';
			failedPrompt = '';
			applying = '';
		},
		get draft() {
			return draft;
		},
		set draft(value: string) {
			draft = value;
		},
		get messages() {
			return messages;
		},
		get recipeDrafts() {
			return recipeDrafts;
		},
		get busy() {
			return busy;
		},
		get error() {
			return error;
		},
		get failedPrompt() {
			return failedPrompt;
		}
	};
}

test('stop removes the unanswered turn, restores draft, and preserves prior pending action cards', async () => {
	let turn = 0;
	const secondCall = deferred<ButlerChatResult>();
	let observedSignal: AbortSignal | undefined;
	const harness = createHarness({
		request: async (_prompt, _history, signal) => {
			turn += 1;
			if (turn === 1) {
				return {
					reply: 'Shall I add onions to the pantry?',
					commands: [
						{
							type: 'pantry.upsert',
							item: { id: 'onion-1', name: 'Onion', quantity: 2, unit: 'each', category: 'Produce' }
						}
					]
				};
			}
			observedSignal = signal;
			return secondCall.promise;
		}
	});

	harness.draft = 'Add onions please';
	await harness.chat.send();
	assert.equal(harness.messages.length, 2);
	assert.equal(harness.messages[1].actions?.[0]?.status, 'pending');

	harness.draft = 'Also plan Thursday dinner with spinach';
	const pendingSend = harness.chat.send();
	assert.equal(harness.busy, true);
	assert.equal(harness.draft, '');
	assert.equal(harness.messages.length, 3);
	assert.equal(harness.messages[1].actions?.[0]?.status, 'pending');

	harness.chat.stop();
	secondCall.reject(new DOMException('Aborted', 'AbortError'));
	await pendingSend;

	assert.equal(observedSignal?.aborted, true);
	assert.equal(harness.busy, false);
	assert.equal(harness.error, '');
	assert.equal(harness.failedPrompt, '');
	assert.equal(harness.draft, 'Also plan Thursday dinner with spinach');
	assert.equal(harness.messages.length, 2);
	assert.equal(harness.messages[1].actions?.[0]?.status, 'pending');
});

test('stop and request failures preserve text typed while a request is in flight', async () => {
	assert.equal(shouldRestoreDraft('', 'Plan pasta'), true);
	assert.equal(shouldRestoreDraft('   ', 'Plan pasta'), true);
	assert.equal(shouldRestoreDraft('Plan pasta', 'Plan pasta'), true);
	assert.equal(shouldRestoreDraft('  Plan pasta  ', 'Plan pasta'), true);
	assert.equal(shouldRestoreDraft('Actually make risotto', 'Plan pasta'), false);

	let inFlight = deferred<ButlerChatResult>();
	const harness = createHarness({
		request: () => inFlight.promise
	});

	// 1. Typing while in flight + stop() keeps the newly typed draft
	harness.draft = 'Plan pasta tonight';
	const stoppedTurn = harness.chat.send();
	assert.equal(harness.draft, '');
	harness.draft = 'Actually make mushroom risotto';
	harness.chat.stop();
	inFlight.reject(new DOMException('Aborted', 'AbortError'));
	await stoppedTurn;
	assert.equal(harness.messages.length, 0);
	assert.equal(harness.draft, 'Actually make mushroom risotto');
	assert.equal(harness.error, '');
	assert.equal(harness.failedPrompt, '');

	// 2. Typing while in flight + request failure keeps the newly typed draft while recording failedPrompt
	inFlight = deferred<ButlerChatResult>();
	harness.draft = 'Plan soup tonight';
	const failedTurn = harness.chat.send();
	assert.equal(harness.draft, '');
	harness.draft = 'Hold the garlic in tomorrow’s soup';
	inFlight.reject(new Error('Provider temporarily unavailable.'));
	await failedTurn;
	assert.equal(harness.messages.length, 0);
	assert.equal(harness.draft, 'Hold the garlic in tomorrow’s soup');
	assert.equal(harness.failedPrompt, 'Plan soup tonight');
	assert.equal(harness.error, 'Provider temporarily unavailable.');

	// 3. Clicking a starter prompt while unsent text is in draft preserves the unsent draft
	inFlight = deferred<ButlerChatResult>();
	harness.draft = 'My half-finished note';
	const starterTurn = harness.chat.send('Plan dinners for the week using my pantry.');
	assert.equal(harness.draft, 'My half-finished note');
	harness.chat.stop();
	inFlight.reject(new DOMException('Aborted', 'AbortError'));
	await starterTurn;
	assert.equal(harness.draft, 'My half-finished note');
});

test('90-second request timeout surfaces reason.message, rolls back the unanswered turn, and restores draft', async () => {
	const harness = createHarness({
		timeoutMs: 20,
		request: (_prompt, _history, signal) =>
			new Promise<ButlerChatResult>((_, reject) => {
				signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
					once: true
				});
			})
	});

	harness.draft = 'Build a three-course Sunday roast';
	await harness.chat.send();

	assert.equal(harness.busy, false);
	assert.equal(harness.messages.length, 0);
	assert.equal(harness.error, BUTLER_TIMEOUT_MESSAGE);
	assert.equal(harness.draft, 'Build a three-course Sunday roast');
	assert.equal(harness.failedPrompt, 'Build a three-course Sunday roast');

	const bareController = new AbortController();
	bareController.abort();
	assert.equal(
		butlerRequestError(new DOMException('Aborted', 'AbortError'), bareController.signal),
		'The request was interrupted. Please try again.'
	);
});

test('retries send edited draft text or fall back to failedPrompt without leaving duplicate user turns', async () => {
	const calls: Array<{ prompt: string; history: ButlerTurn[] }> = [];
	let shouldFail = true;
	const harness = createHarness({
		request: async (prompt, history) => {
			calls.push({ prompt, history });
			if (shouldFail) throw new Error('Provider temporarily unavailable.');
			return { reply: `Handled: ${prompt}`, commands: [] };
		}
	});

	harness.draft = 'Plan pasta tonight';
	await harness.chat.send();
	assert.equal(harness.messages.length, 0);
	assert.equal(harness.draft, 'Plan pasta tonight');
	assert.equal(harness.failedPrompt, 'Plan pasta tonight');
	assert.equal(harness.error, 'Provider temporarily unavailable.');

	// Edit the restored draft before clicking Try again
	harness.draft = 'Plan lemon caper pasta tonight';
	await harness.chat.retry();
	assert.equal(harness.messages.length, 0);
	assert.equal(harness.draft, 'Plan lemon caper pasta tonight');
	assert.equal(harness.failedPrompt, 'Plan lemon caper pasta tonight');

	// Clear the textarea completely and verify retry falls back to failedPrompt
	harness.draft = '   ';
	shouldFail = false;
	await harness.chat.retry();

	assert.equal(harness.error, '');
	assert.equal(harness.failedPrompt, '');
	assert.equal(harness.draft, '');
	assert.deepEqual(
		harness.messages.map(({ role, content }) => ({ role, content })),
		[
			{ role: 'user', content: 'Plan lemon caper pasta tonight' },
			{ role: 'assistant', content: 'Handled: Plan lemon caper pasta tonight' }
		]
	);
	assert.deepEqual(calls, [
		{ prompt: 'Plan pasta tonight', history: [] },
		{ prompt: 'Plan lemon caper pasta tonight', history: [] },
		{ prompt: 'Plan lemon caper pasta tonight', history: [] }
	]);
});

test('clear and owner changes discard pending prompts without restoring draft', async () => {
	let currentDeferred = deferred<ButlerChatResult>();
	const harness = createHarness({
		request: () => currentDeferred.promise
	});

	harness.draft = 'Discard me on clear';
	const firstSend = harness.chat.send();
	harness.chat.clear();
	currentDeferred.reject(new Error('late failure'));
	await firstSend;
	assert.equal(harness.draft, '');
	assert.equal(harness.messages.length, 0);
	assert.equal(harness.error, '');

	currentDeferred = deferred<ButlerChatResult>();
	harness.draft = 'Discard me on account switch';
	const secondSend = harness.chat.send();
	harness.setOwner('user-2:house-2');
	currentDeferred.resolve({ reply: 'Late reply', commands: [] });
	await secondSend;
	assert.equal(harness.draft, '');
	assert.equal(harness.messages.length, 0);
});

test('pairButlerHistory keeps only completed user and assistant pairs and preserves applied action notes', () => {
	const raw: ButlerChatMessage[] = [
		{ id: 1, role: 'assistant', content: 'Orphan assistant greeting' },
		{ id: 2, role: 'user', content: 'Unanswered first question' },
		{ id: 3, role: 'user', content: 'Add garlic' },
		{
			id: 4,
			role: 'assistant',
			content: 'Ready for review.',
			actions: [
				{
					id: 'butler-action-0',
					label: 'Add item',
					title: 'Garlic',
					summary: 'Pantry · 3 cloves',
					details: ['Add pantry item: Garlic · 3 cloves · Produce'],
					commands: [],
					destructive: false,
					status: 'applied'
				}
			]
		},
		{ id: 5, role: 'user', content: 'Unanswered trailing question' }
	];

	const paired = pairButlerHistory(raw, formatButlerMessage, 20);
	assert.deepEqual(paired, [
		{ role: 'user', content: 'Add garlic' },
		{ role: 'assistant', content: 'Ready for review.\n\n[User applied: Garlic]' }
	]);

	const manyTurns: ButlerTurn[] = Array.from({ length: 24 }, (_, index) => ({
		role: index % 2 === 0 ? 'user' : 'assistant',
		content: `turn-${index}`
	}));
	manyTurns.push({ role: 'user', content: 'unanswered-tail' });
	assert.equal(BUTLER_HISTORY_LIMIT, 20);
	const window = pairButlerHistory(manyTurns, (turn) => turn.content.slice(0, 8000));
	assert.equal(window.length, BUTLER_HISTORY_LIMIT);
	assert.equal(window[0].role, 'user');
	assert.equal(window[0].content, 'turn-4');
	assert.equal(window.at(-1)?.role, 'assistant');
	assert.equal(window.at(-1)?.content, 'turn-23');
});

test('assistant messages record droppedCommands warnings while keeping valid action cards', async () => {
	const { runAIRequest } = await import('../src/lib/server/ai.ts');
	const kitchen = createInitialState();
	const savedRecipe = kitchen.recipes[0]!;
	const harness = createHarness({
		request: async (prompt) =>
			(await runAIRequest(
				{
					action: 'chat',
					provider: 'openai',
					model: 'test-model',
					apiKey: 'test-key',
					messages: [{ role: 'user', content: prompt }],
					context: JSON.stringify({ ...kitchen, today: '2026-10-23' })
				},
				async () =>
					new Response(
						JSON.stringify({
							choices: [
								{
									message: {
										content: JSON.stringify({
											reply:
												'Scheduled your saved dish; incomplete pantry and soup items were omitted.',
											commands: [
												{
													type: 'recipe.upsert',
													recipe: { id: 'broken-new-soup', title: 'Broken Soup', servings: 0 }
												},
												{
													type: 'meal.upsert',
													meal: {
														id: 'bad-dinner',
														date: '2026-10-24',
														slot: 'Dinner',
														recipeId: 'broken-new-soup',
														servings: 2
													}
												},
												{
													type: 'meal.upsert',
													meal: {
														id: 'good-dinner',
														date: '2026-10-25',
														slot: 'Dinner',
														recipeId: savedRecipe.id,
														servings: 2
													}
												}
											]
										})
									}
								}
							]
						}),
						{ headers: { 'Content-Type': 'application/json' } }
					)
			)) as ButlerChatResult
	});

	harness.draft = 'Plan two dinners for this weekend';
	await harness.chat.send();

	assert.equal(harness.messages.length, 2);
	assert.equal(harness.messages[1].actions?.length, 1);
	assert.equal(harness.messages[1].actions?.[0]?.title, savedRecipe.title);
	assert.equal(harness.messages[1].warning, '2 invalid actions were omitted from this reply.');
});

test('createButlerChat freezes action details from initial snapshot and splits [User applied] from [User opened] in history', async () => {
	const observedHistory: ButlerTurn[][] = [];
	let callCount = 0;
	const harness = createHarness({
		request: async (_prompt, history) => {
			observedHistory.push(history);
			callCount += 1;
			if (callCount === 1) {
				return {
					reply: 'Here is a pantry removal and an export shortcut.',
					commands: [
						{ type: 'pantry.delete', id: harness.kitchen.pantry[0].id },
						{ type: 'ui', action: 'export-shopping' }
					]
				};
			}
			return { reply: 'Noted.', commands: [] };
		}
	});

	const removedItemName = harness.kitchen.pantry[0].name;
	harness.draft = 'Remove the first pantry item and export my shopping list';
	await harness.chat.send();

	const actions = harness.messages[1].actions ?? [];
	assert.equal(actions.length, 2);
	assert.match(actions[0].details[0], new RegExp(`^Remove pantry item: ${removedItemName}`));
	assert.match(actions[1].details[0], /^Export shopping list:/);

	// Mutate live kitchen state and mark both cards applied; frozen details stay intact and history splits applied vs opened.
	harness.kitchen = { ...harness.kitchen, pantry: harness.kitchen.pantry.slice(1) };
	actions[0].status = 'applied';
	actions[1].status = 'applied';
	assert.match(actions[0].details[0], new RegExp(`^Remove pantry item: ${removedItemName}`));

	harness.draft = 'What next?';
	await harness.chat.send();
	assert.deepEqual(observedHistory[1], [
		{ role: 'user', content: 'Remove the first pantry item and export my shopping list' },
		{
			role: 'assistant',
			content: `Here is a pantry removal and an export shortcut.\n\n[User applied: ${removedItemName}]\n[User opened: Export shopping list]`
		}
	]);
});

test('null request result from AI setup detour rolls back unanswered turn, restores draft, and leaves error empty', async () => {
	let divertToSetup = false;
	const harness = createHarness({
		request: async (prompt) => {
			if (divertToSetup) return null;
			return {
				reply: `Prepared: ${prompt}`,
				commands: [
					{
						type: 'pantry.upsert',
						item: {
							id: 'garlic-1',
							name: 'Garlic',
							quantity: 3,
							unit: 'clove',
							category: 'Produce'
						}
					}
				]
			};
		}
	});

	harness.draft = 'Stock garlic';
	await harness.chat.send();
	assert.equal(harness.messages.length, 2);
	assert.equal(harness.messages[1].actions?.[0]?.status, 'pending');

	divertToSetup = true;
	harness.draft = 'Plan dinners for the week using my pantry.';
	await harness.chat.send();

	assert.equal(harness.busy, false);
	assert.equal(harness.error, '');
	assert.equal(harness.failedPrompt, '');
	assert.equal(harness.draft, 'Plan dinners for the week using my pantry.');
	assert.equal(harness.messages.length, 2);
	assert.equal(harness.messages[1].actions?.[0]?.status, 'pending');
});

function memoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => {
			map.set(key, String(value));
		},
		removeItem: (key: string) => {
			map.delete(key);
		}
	};
}

test('matchesButlerSnapshot reuses journal canonical equality without sanitizing away fields solely for proposal comparison', () => {
	const base = sanitizeKitchenState(createInitialState());
	const snapshot = snapshotButlerKitchen(base);

	// Reordered object keys and undefined-valued properties match canonically (matching /api/state validation)
	const reorderedFirstPantry = base.pantry[0]!;
	const reorderedKitchen: AppState = {
		shopping: structuredClone(base.shopping),
		meals: structuredClone(base.meals),
		recipes: base.recipes.map((recipe) => ({
			saved: recipe.saved,
			nutrition: recipe.nutrition,
			steps: recipe.steps,
			ingredients: recipe.ingredients,
			tags: recipe.tags,
			cuisine: recipe.cuisine,
			difficulty: recipe.difficulty,
			servings: recipe.servings,
			time: recipe.time,
			image: recipe.image,
			description: recipe.description,
			title: recipe.title,
			id: recipe.id,
			source: undefined,
			rating: recipe.rating,
			hidden: recipe.hidden,
			sampleSaved: recipe.sampleSaved
		})),
		pantry: [
			{
				expires: reorderedFirstPantry.expires,
				category: reorderedFirstPantry.category,
				unit: reorderedFirstPantry.unit,
				quantity: reorderedFirstPantry.quantity,
				name: reorderedFirstPantry.name,
				id: reorderedFirstPantry.id,
				sample: reorderedFirstPantry.sample,
				restockQuantity: reorderedFirstPantry.restockQuantity
			},
			...structuredClone(base.pantry.slice(1))
		],
		preferences: {
			usePersonalAI: base.preferences.usePersonalAI,
			chatgptAccountId: base.preferences.chatgptAccountId,
			ratings: base.preferences.ratings,
			reasoning: base.preferences.reasoning,
			model: base.preferences.model,
			provider: base.preferences.provider,
			dark: base.preferences.dark,
			theme: base.preferences.theme,
			onboardingStatus: base.preferences.onboardingStatus,
			cuisines: base.preferences.cuisines ? [...base.preferences.cuisines] : undefined,
			complexity: base.preferences.complexity,
			maxTime: base.preferences.maxTime,
			allergies: base.preferences.allergies,
			diet: base.preferences.diet
		}
	};
	assert.equal(matchesButlerSnapshot(snapshot, reorderedKitchen), true);

	// Unsanitized field differences are NOT erased for proposal comparison
	const withBlankExpires: AppState = {
		...structuredClone(base),
		pantry: [
			{ ...structuredClone(base.pantry[0]!), expires: '' },
			...structuredClone(base.pantry.slice(1))
		]
	};
	const blankExpiresSnapshot = snapshotButlerKitchen(withBlankExpires);
	const withoutBlankExpires: AppState = {
		...structuredClone(base),
		pantry: [
			{ ...structuredClone(base.pantry[0]!), expires: undefined },
			...structuredClone(base.pantry.slice(1))
		]
	};
	assert.equal(matchesButlerSnapshot(blankExpiresSnapshot, withoutBlankExpires), false);

	const withNonHttpsSource: AppState = {
		...structuredClone(base),
		recipes: [
			{ ...structuredClone(base.recipes[0]!), source: 'Family card' },
			...structuredClone(base.recipes.slice(1))
		]
	};
	assert.equal(matchesButlerSnapshot(snapshotButlerKitchen(withNonHttpsSource), base), false);

	const withEmptyRatingsObject: AppState = {
		...structuredClone(base),
		preferences: { ...structuredClone(base.preferences), ratings: {} }
	};
	assert.equal(matchesButlerSnapshot(snapshot, withEmptyRatingsObject), false);
});

test('multi-card Basil proposals and Undo stay active across /api/state sync while disjoint household edits survive Undo', async () => {
	const account = await backend.registerUser(
		'basil-sync-chef',
		'basil-sync-chef@example.com',
		'correct horse battery'
	);
	let activeUser = account.user;
	let kitchen = sanitizeKitchenState(backend.getState(activeUser) ?? createNewUserState());
	let etag = backend.getStateEtag(activeUser);
	let toastMessage = '';
	const toastBox: { undo: (() => void) | null } = { undo: null };

	const kitchenSync = createKitchenSync({
		storage: memoryStorage(),
		getUser: () => activeUser,
		getState: () => sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))),
		setState: (next) => {
			kitchen = sanitizeKitchenState(next);
		},
		onStatus: () => {},
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => ({
				state: backend.getState(owner) ?? createNewUserState(),
				etag: backend.getStateEtag(owner),
				userId: owner.id,
				householdId: owner.householdId
			}),
			put: async (state, ifMatch) => {
				const validated = backend.validateAppState(state);
				assert.ok(validated, 'synced state must pass validateAppState');
				const saved = backend.saveState(owner, validated, {
					ifMatch: ifMatch || null,
					ifNoneMatch: ifMatch ? null : '*'
				});
				etag = backend.getStateEtag(owner);
				return { state: saved, etag };
			}
		})
	});
	kitchenSync.initialize(activeUser, kitchen, etag);

	const notify = (message: string, undo?: () => void) => {
		const notifyOwner = `${activeUser.id}:${activeUser.householdId}`;
		toastMessage = message;
		toastBox.undo = undo
			? () => {
					toastBox.undo = null;
					toastMessage = '';
					if (notifyOwner === `${activeUser.id}:${activeUser.householdId}`) undo();
				}
			: null;
	};

	const applyButler = (commands: unknown[], expectedSnapshot: string, onUndo?: () => void) => {
		if (!matchesButlerSnapshot(expectedSnapshot, kitchen)) {
			throw new Error(
				'Your kitchen changed since this proposal. Ask Basil for an updated proposal.'
			);
		}
		const previousKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const result = applyButlerCommands(JSON.parse(JSON.stringify(previousKitchen)), commands);
		const commandAppliedState = JSON.parse(JSON.stringify(result.state)) as AppState;
		kitchen = result.state;
		const appliedSnapshot = snapshotButlerKitchen(kitchen);
		if (hasKitchenUndoDelta(previousKitchen, commandAppliedState)) {
			notify('Basil’s changes applied.', () => {
				const reverted = mergeKitchenUndo(commandAppliedState, previousKitchen, kitchen);
				if (reverted) {
					kitchen = reverted;
					onUndo?.();
				} else {
					notify('Your kitchen changed again. Review the current values before editing.');
				}
			});
		}
		return appliedSnapshot;
	};

	let owner = `${activeUser.id}:${activeUser.householdId}`;
	let draft = '';
	let messages: ButlerChatMessage[] = [];
	let recipeDrafts: Recipe[] = [];
	let busy = false;
	let applying = '';
	let error = '';
	let failedPrompt = '';

	const newStew: Recipe = {
		...structuredClone(kitchen.recipes[0]!),
		id: 'basil-herb-stew',
		title: 'Herb Bean Stew',
		servings: 4,
		saved: true,
		sampleSaved: undefined
	};
	const existingRecipeId = kitchen.recipes[0]!.id;

	const chat = createButlerChat({
		getKitchen: () => kitchen,
		getOwner: () => owner,
		isWorking: () => busy || !!applying,
		getDraft: () => draft,
		setDraft: (value) => {
			draft = value;
		},
		getMessages: () => messages,
		setMessages: (value) => {
			messages = value;
		},
		getRecipeDrafts: () => recipeDrafts,
		setRecipeDrafts: (value) => {
			recipeDrafts = value;
		},
		setBusy: (value) => {
			busy = value;
		},
		setApplying: (value) => {
			applying = value;
		},
		setError: (value) => {
			error = value;
		},
		getFailedPrompt: () => failedPrompt,
		setFailedPrompt: (value) => {
			failedPrompt = value;
		},
		apply: applyButler,
		request: async () => ({
			reply: 'I have prepared a stew card, stocked thyme, and noted your five-star rating.',
			commands: [
				{ type: 'recipe.upsert', recipe: newStew },
				{
					type: 'pantry.upsert',
					item: {
						id: 'fresh-thyme',
						name: 'Thyme',
						quantity: 1,
						unit: 'bunch',
						category: 'Produce',
						expires: '2026-12-01'
					}
				},
				{
					type: 'preferences.update',
					preferences: { ratings: { [existingRecipeId]: 5 } }
				}
			]
		})
	});

	await chat.send('Prepare supper, stock thyme, and rate my first recipe');
	const assistantMessage = messages[1]!;
	assert.equal(assistantMessage.actions?.length, 3);
	assert.equal(
		recipeDrafts.some((r) => r.id === 'basil-herb-stew'),
		true
	);

	// 1. Apply Card 1 (recipe.upsert) and test pre-sync Undo restoring card, snapshot, recipeDrafts, and history
	await chat.applyAction(assistantMessage, assistantMessage.actions![0]!);
	assert.equal(error, '');
	assert.equal(assistantMessage.actions![0]!.status, 'applied');
	assert.equal(
		recipeDrafts.some((r) => r.id === 'basil-herb-stew'),
		false
	);
	assert.equal(
		kitchen.recipes.some((r) => r.id === 'basil-herb-stew'),
		true
	);
	assert.match(formatButlerMessage(assistantMessage), /\[User applied:/);

	assert.ok(toastBox.undo);
	toastBox.undo();
	assert.equal(
		kitchen.recipes.some((r) => r.id === 'basil-herb-stew'),
		false
	);
	assert.equal(assistantMessage.actions![0]!.status, 'pending');
	assert.equal(
		recipeDrafts.some((r) => r.id === 'basil-herb-stew'),
		true
	);
	assert.equal(matchesButlerSnapshot(assistantMessage.snapshot, kitchen), true);
	assert.doesNotMatch(formatButlerMessage(assistantMessage), /\[User applied:/);
	const historyAfterUndo = pairButlerHistory(messages, formatButlerMessage);
	assert.doesNotMatch(historyAfterUndo[1]?.content ?? '', /\[User applied:/);

	// 2. Re-apply Card 1, run 500ms /api/state background sync, and verify sibling cards + Undo stay active
	await chat.applyAction(assistantMessage, assistantMessage.actions![0]!);
	assert.equal(assistantMessage.actions![0]!.status, 'applied');
	kitchenSync.stage(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))));
	await kitchenSync.sync();

	assert.equal(matchesButlerSnapshot(assistantMessage.snapshot, kitchen), true);
	assert.equal(assistantMessage.actions![1]!.status, 'pending');
	assert.equal(assistantMessage.actions![2]!.status, 'pending');

	// 3. Apply sibling Card 2 (pantry.upsert) AFTER sync, then sync again
	await chat.applyAction(assistantMessage, assistantMessage.actions![1]!);
	assert.equal(error, '');
	assert.equal(assistantMessage.actions![1]!.status, 'applied');
	assert.equal(
		kitchen.pantry.some((item) => item.id === 'fresh-thyme'),
		true
	);
	kitchenSync.stage(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))));
	await kitchenSync.sync();
	assert.equal(matchesButlerSnapshot(assistantMessage.snapshot, kitchen), true);

	// 4. Undo Card 2 AFTER sync: reverts thyme, resets Card 2 to pending, keeps Card 1 applied and Card 3 active
	assert.ok(toastBox.undo);
	toastBox.undo();
	assert.equal(
		kitchen.pantry.some((item) => item.id === 'fresh-thyme'),
		false
	);
	assert.equal(assistantMessage.actions![0]!.status, 'applied');
	assert.equal(assistantMessage.actions![1]!.status, 'pending');
	assert.equal(assistantMessage.actions![2]!.status, 'pending');
	assert.equal(matchesButlerSnapshot(assistantMessage.snapshot, kitchen), true);

	kitchenSync.stage(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))));
	await kitchenSync.sync();

	// 5. Apply Card 3 (preferences.update rating) and sync: rating persists on recipe and preferences across /api/state
	await chat.applyAction(assistantMessage, assistantMessage.actions![2]!);
	assert.equal(assistantMessage.actions![2]!.status, 'applied');
	assert.equal(kitchen.recipes.find((r) => r.id === existingRecipeId)?.rating, 5);
	assert.equal(kitchen.preferences.ratings?.[existingRecipeId], 5);
	kitchenSync.stage(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))));
	await kitchenSync.sync();
	assert.equal(matchesButlerSnapshot(assistantMessage.snapshot, kitchen), true);
	const reloadedFromDb = backend.getState(activeUser)!;
	assert.equal(reloadedFromDb.recipes.find((r) => r.id === existingRecipeId)?.rating, 5);
	assert.equal(reloadedFromDb.preferences.ratings?.[existingRecipeId], 5);

	// 6. Intervening local edit marks pending sibling Card 2 stale while three-way Undo only blocks conflicting edits
	const ratingUndo = toastBox.undo;
	kitchen = {
		...kitchen,
		pantry: [
			...kitchen.pantry,
			{ id: 'local-lemon', name: 'Lemon', quantity: 3, unit: 'each', category: 'Produce' }
		]
	};
	assert.equal(matchesButlerSnapshot(assistantMessage.snapshot, kitchen), false);
	await chat.applyAction(assistantMessage, assistantMessage.actions![1]!);
	assert.match(error, /Your kitchen changed/);
	assert.equal(assistantMessage.actions![1]!.status, 'pending');

	// Editing the same rated recipe blocks Undo rather than clobbering the newer rating
	kitchen = {
		...kitchen,
		recipes: kitchen.recipes.map((r) => (r.id === existingRecipeId ? { ...r, rating: 3 } : r)),
		preferences: {
			...kitchen.preferences,
			ratings: { ...(kitchen.preferences.ratings ?? {}), [existingRecipeId]: 3 }
		}
	};
	ratingUndo?.();
	assert.match(toastMessage, /Your kitchen changed again/);
	assert.equal(kitchen.recipes.find((r) => r.id === existingRecipeId)?.rating, 3);

	// 7. Disjoint household edit merged during 500ms sync marks pending proposals stale yet SURVIVES Undo
	kitchenSync.stage(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))));
	await kitchenSync.sync();

	const partnerAccount = await backend.registerUser(
		'basil-household-partner',
		'basil-household-partner@example.com',
		'correct horse battery'
	);
	const invite = backend.createHouseholdInvite(activeUser);
	const partnerUser = backend.joinHousehold(partnerAccount.user, invite.inviteCode, true);

	await chat.send('Stock thyme again');
	const latestMessage = messages.at(-1)!;
	assert.equal(matchesButlerSnapshot(latestMessage.snapshot, kitchen), true);

	// Household partner commits disjoint pantry + shopping edits to shared household state
	const partnerState = structuredClone(backend.getState(partnerUser)!);
	partnerState.pantry.push({
		id: 'remote-capers',
		name: 'Capers',
		quantity: 1,
		unit: 'jar',
		category: 'Pantry'
	});
	partnerState.shopping.push({
		id: 'partner-milk',
		name: 'Oat milk',
		quantity: 2,
		unit: 'carton',
		checked: false
	});
	backend.saveState(partnerUser, partnerState, {
		ifMatch: backend.getStateEtag(partnerUser),
		ifNoneMatch: null
	});

	// Apply local Basil card (fresh-thyme) while partner edits are committed on the server, then run 500ms sync
	await chat.applyAction(latestMessage, latestMessage.actions![1]!);
	assert.equal(latestMessage.actions![1]!.status, 'applied');
	assert.match(formatButlerMessage(latestMessage), /\[User applied:/);
	const undoAfterHouseholdMerge = toastBox.undo;
	kitchenSync.stage(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))));
	await kitchenSync.sync();

	// Partner's disjoint edits merged in, marking remaining pending proposals stale
	assert.equal(
		kitchen.pantry.some((item) => item.id === 'remote-capers'),
		true
	);
	assert.equal(
		kitchen.shopping.some((item) => item.id === 'partner-milk'),
		true
	);
	assert.equal(
		kitchen.pantry.some((item) => item.id === 'fresh-thyme'),
		true
	);
	assert.equal(matchesButlerSnapshot(latestMessage.snapshot, kitchen), false);

	// Clicking Undo cleanly reverts Basil's fresh-thyme, preserves disjoint household edits, and resets card + history
	assert.ok(undoAfterHouseholdMerge);
	undoAfterHouseholdMerge();
	assert.equal(toastMessage, '');
	assert.equal(
		kitchen.pantry.some((item) => item.id === 'fresh-thyme'),
		false
	);
	assert.equal(
		kitchen.pantry.some((item) => item.id === 'remote-capers'),
		true
	);
	assert.equal(
		kitchen.shopping.some((item) => item.id === 'partner-milk'),
		true
	);
	assert.equal(latestMessage.actions![1]!.status, 'pending');
	assert.doesNotMatch(formatButlerMessage(latestMessage), /\[User applied:/);
	const historyAfterHouseholdUndo = pairButlerHistory(messages, formatButlerMessage);
	assert.doesNotMatch(historyAfterHouseholdUndo.at(-1)?.content ?? '', /\[User applied:/);

	// Syncing the Undo back to /api/state persists the partner's disjoint edits while removing fresh-thyme
	kitchenSync.stage(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))));
	await kitchenSync.sync();
	const partnerReloaded = backend.getState(partnerUser)!;
	assert.equal(
		partnerReloaded.pantry.some((item) => item.id === 'fresh-thyme'),
		false
	);
	assert.equal(
		partnerReloaded.pantry.some((item) => item.id === 'remote-capers'),
		true
	);
	assert.equal(
		partnerReloaded.shopping.some((item) => item.id === 'partner-milk'),
		true
	);

	// 8. Undoing an earlier turn's action after a newer assistant reply arrived marks it dismissed (not pending) and resets history
	await chat.send('Prepare another thyme card');
	const turnBeforeFollowup = messages.at(-1)!;
	await chat.applyAction(turnBeforeFollowup, turnBeforeFollowup.actions![1]!);
	const undoSupersededTurn = toastBox.undo;
	assert.equal(turnBeforeFollowup.actions![1]!.status, 'applied');
	await chat.send('Any quick garnish tips?');
	assert.equal(turnBeforeFollowup.actions![0]!.status, 'dismissed');
	assert.ok(undoSupersededTurn);
	undoSupersededTurn();
	assert.equal(turnBeforeFollowup.actions![1]!.status, 'dismissed');
	assert.doesNotMatch(formatButlerMessage(turnBeforeFollowup), /\[User applied:/);
	assert.equal(
		kitchen.pantry.some((item) => item.id === 'fresh-thyme'),
		false
	);

	// 9. Owner guard blocks Undo callbacks across account/household switches
	await chat.send('Stock thyme for current owner');
	const ownerGuardedMessage = messages.at(-1)!;
	await chat.applyAction(ownerGuardedMessage, ownerGuardedMessage.actions![1]!);
	const crossOwnerUndo = toastBox.undo;
	const otherAccount = await backend.registerUser(
		'second-owner',
		'second-owner@example.com',
		'correct horse battery'
	);
	activeUser = otherAccount.user;
	owner = `${activeUser.id}:${activeUser.householdId}`;
	kitchen = sanitizeKitchenState(backend.getState(activeUser) ?? createNewUserState());
	messages = [];
	recipeDrafts = [];
	crossOwnerUndo?.();
	assert.equal(messages.length, 0);
	assert.equal(recipeDrafts.length, 0);
});

test('meal.complete explicit deductPantry (true and false) preserves canonical snapshots across /api/state sync and cleanly reverts on Undo', async () => {
	const account = await backend.registerUser(
		'basil-meal-complete-chef',
		'basil-meal-complete-chef@example.com',
		'correct horse battery'
	);
	const activeUser = account.user;
	let kitchen = sanitizeKitchenState(createInitialState());
	const targetRecipe = kitchen.recipes.find((recipe) => recipe.id === 'tomato-butter-beans')!;
	kitchen = sanitizeKitchenState({
		...kitchen,
		meals: [
			{
				id: 'friday-dinner',
				date: '2026-10-23',
				slot: 'Dinner',
				recipeId: targetRecipe.id,
				servings: 2
			},
			{
				id: 'saturday-lunch',
				date: '2026-10-24',
				slot: 'Lunch',
				recipeId: targetRecipe.id,
				servings: 2
			}
		],
		shopping: [
			{
				id: 'checked-beans',
				name: 'cannellini beans',
				quantity: 2,
				unit: 'cans',
				checked: true,
				sourceKey: 'week:2026-10-19'
			}
		]
	});
	backend.saveState(activeUser, backend.validateAppState(kitchen)!, {
		ifMatch: backend.getStateEtag(activeUser),
		ifNoneMatch: null
	});
	let etag = backend.getStateEtag(activeUser);
	const toastBox: { undo: (() => void) | null } = { undo: null };

	const kitchenSync = createKitchenSync({
		storage: memoryStorage(),
		getUser: () => activeUser,
		getState: () => sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))),
		setState: (next) => {
			kitchen = sanitizeKitchenState(next);
		},
		onStatus: () => {},
		transport: (owner) => ({
			identity: { userId: owner.id, householdId: owner.householdId },
			get: async () => ({
				state: backend.getState(owner) ?? createNewUserState(),
				etag: backend.getStateEtag(owner),
				userId: owner.id,
				householdId: owner.householdId
			}),
			put: async (state, ifMatch) => {
				const validated = backend.validateAppState(state);
				assert.ok(validated, 'synced meal.complete state must pass validateAppState');
				const saved = backend.saveState(owner, validated, {
					ifMatch: ifMatch || null,
					ifNoneMatch: ifMatch ? null : '*'
				});
				etag = backend.getStateEtag(owner);
				return { state: saved, etag };
			}
		})
	});
	kitchenSync.initialize(activeUser, kitchen, etag);

	const fixedNow = new Date('2026-10-23T19:00:00Z');
	const applyButler = (commands: unknown[], expectedSnapshot: string, onUndo?: () => void) => {
		if (!matchesButlerSnapshot(expectedSnapshot, kitchen)) {
			throw new Error(
				'Your kitchen changed since this proposal. Ask Basil for an updated proposal.'
			);
		}
		const previousKitchen = JSON.parse(JSON.stringify(kitchen)) as AppState;
		const result = applyButlerCommands(
			JSON.parse(JSON.stringify(previousKitchen)),
			commands,
			fixedNow
		);
		const commandAppliedState = JSON.parse(JSON.stringify(result.state)) as AppState;
		kitchen = result.state;
		const appliedSnapshot = snapshotButlerKitchen(kitchen);
		if (hasKitchenUndoDelta(previousKitchen, commandAppliedState)) {
			toastBox.undo = () => {
				toastBox.undo = null;
				const reverted = mergeKitchenUndo(commandAppliedState, previousKitchen, kitchen);
				if (reverted) {
					kitchen = reverted;
					onUndo?.();
				}
			};
		}
		return appliedSnapshot;
	};

	let draft = '';
	let messages: ButlerChatMessage[] = [];
	let recipeDrafts: Recipe[] = [];
	let busy = false;
	let applying = '';
	let error = '';
	let failedPrompt = '';
	let nextCommands: unknown[] = [];

	const chat = createButlerChat({
		getKitchen: () => kitchen,
		getOwner: () => `${activeUser.id}:${activeUser.householdId}`,
		isWorking: () => busy || !!applying,
		getDraft: () => draft,
		setDraft: (value) => {
			draft = value;
		},
		getMessages: () => messages,
		setMessages: (value) => {
			messages = value;
		},
		getRecipeDrafts: () => recipeDrafts,
		setRecipeDrafts: (value) => {
			recipeDrafts = value;
		},
		setBusy: (value) => {
			busy = value;
		},
		setApplying: (value) => {
			applying = value;
		},
		setError: (value) => {
			error = value;
		},
		getFailedPrompt: () => failedPrompt,
		setFailedPrompt: (value) => {
			failedPrompt = value;
		},
		apply: applyButler,
		request: async () => ({
			reply: 'Ready to record your meal and update your rating.',
			commands: nextCommands
		})
	});

	// 1. deductPantry: false leaves pantry and weekly checked rows untouched across sync and cleanly undoes
	const baselineSnapshot = snapshotButlerKitchen(kitchen);
	const baselinePantry = structuredClone(kitchen.pantry);
	nextCommands = [
		{ type: 'meal.complete', id: 'friday-dinner', deductPantry: false, leftoverServings: 0 },
		{ type: 'preferences.update', preferences: { ratings: { [targetRecipe.id]: 4 } } }
	];
	await chat.send('We ordered takeout instead of cooking Friday dinner');
	const skipDeductMsg = messages.at(-1)!;
	assert.equal(skipDeductMsg.actions?.length, 2);

	await chat.applyAction(skipDeductMsg, skipDeductMsg.actions![0]!);
	assert.equal(error, '');
	assert.equal(skipDeductMsg.actions![0]!.status, 'applied');
	assert.deepEqual(kitchen.pantry, baselinePantry);
	assert.equal(
		kitchen.shopping.find((item) => item.id === 'checked-beans')?.quantity,
		2,
		'weekly checked row stays intact when deductPantry is false'
	);

	kitchenSync.stage(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))));
	await kitchenSync.sync();
	assert.equal(matchesButlerSnapshot(skipDeductMsg.snapshot, kitchen), true);
	assert.equal(skipDeductMsg.actions![1]!.status, 'pending');

	assert.ok(toastBox.undo);
	toastBox.undo();
	assert.equal(matchesButlerSnapshot(baselineSnapshot, kitchen), true);
	assert.equal(skipDeductMsg.actions![0]!.status, 'pending');
	assert.equal(matchesButlerSnapshot(skipDeductMsg.snapshot, kitchen), true);
	assert.doesNotMatch(formatButlerMessage(skipDeductMsg), /\[User applied:/);

	kitchenSync.stage(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))));
	await kitchenSync.sync();

	// 2. deductPantry: true deducts pantry, retires uncovered weekly checked rows, refreshes week shopping, survives sync, and cleanly undoes
	const preDeductSpinach =
		kitchen.pantry.find((item) => item.id === 'pantry-spinach')?.quantity ?? 0;
	assert.ok(preDeductSpinach > 0);
	nextCommands = [
		{ type: 'meal.complete', id: 'friday-dinner', deductPantry: true, leftoverServings: 1 },
		{ type: 'preferences.update', preferences: { ratings: { [targetRecipe.id]: 5 } } }
	];
	await chat.send('We cooked Friday dinner from pantry stock with 1 leftover');
	const deductMsg = messages.at(-1)!;
	assert.equal(deductMsg.actions?.length, 2);

	await chat.applyAction(deductMsg, deductMsg.actions![0]!);
	assert.equal(error, '');
	assert.equal(deductMsg.actions![0]!.status, 'applied');
	assert.equal(
		kitchen.meals.find((meal) => meal.id === 'friday-dinner')?.completedAt,
		fixedNow.toISOString()
	);
	assert.equal(kitchen.meals.find((meal) => meal.id === 'friday-dinner')?.leftoverServings, 1);
	assert.ok(
		(kitchen.meals.find((meal) => meal.id === 'friday-dinner')?.pantryDeductions?.length ?? 0) > 0
	);
	assert.ok(
		(kitchen.pantry.find((item) => item.id === 'pantry-spinach')?.quantity ?? 0) < preDeductSpinach
	);

	kitchenSync.stage(sanitizeKitchenState(JSON.parse(JSON.stringify(kitchen))));
	await kitchenSync.sync();
	assert.equal(matchesButlerSnapshot(deductMsg.snapshot, kitchen), true);
	assert.equal(deductMsg.actions![1]!.status, 'pending');

	// Undo after /api/state sync restores uncompleted meal, pantry stock, and checked shopping rows, while keeping sibling Card 2 actionable
	assert.ok(toastBox.undo);
	toastBox.undo();
	assert.equal(matchesButlerSnapshot(baselineSnapshot, kitchen), true);
	assert.equal(kitchen.meals.find((meal) => meal.id === 'friday-dinner')?.completedAt, undefined);
	assert.equal(
		kitchen.meals.find((meal) => meal.id === 'friday-dinner')?.pantryDeductions,
		undefined
	);
	assert.deepEqual(kitchen.pantry, baselinePantry);
	assert.equal(kitchen.shopping.find((item) => item.id === 'checked-beans')?.quantity, 2);
	assert.equal(deductMsg.actions![0]!.status, 'pending');
	assert.equal(matchesButlerSnapshot(deductMsg.snapshot, kitchen), true);
	assert.doesNotMatch(formatButlerMessage(deductMsg), /\[User applied:/);

	// Sibling Card 2 remains enabled and applies cleanly on the restored baseline snapshot
	await chat.applyAction(deductMsg, deductMsg.actions![1]!);
	assert.equal(error, '');
	assert.equal(deductMsg.actions![1]!.status, 'applied');
	assert.equal(kitchen.recipes.find((r) => r.id === targetRecipe.id)?.rating, 5);
});

import {
	cacheCoverFromUrl,
	coverBase64ToDataUrl,
	extractCoverId,
	getCachedCover,
	getCachedCoverSync,
	hasIndexedDbCoverCache
} from '#lib/cover-cache.ts';

/** Pick a stable local illustration for recipes that have no uploaded image. */
export function recipePlaceholder(recipe: { id: string; title: string; tags?: string[] }): string {
	const text = `${recipe.title} ${(recipe.tags ?? []).join(' ')}`.toLowerCase();
	const themes = [
		{ terms: /pasta|noodle|ramen|spaghetti|orzo|lasagna/, file: 'pasta' },
		{ terms: /salad|lettuce|greens|kale|cucumber|avocado/, file: 'garden' },
		{ terms: /soup|stew|chili|broth|curry/, file: 'simmer' },
		{ terms: /bread|toast|sandwich|pizza|flatbread/, file: 'bake' },
		{ terms: /rice|grain|quinoa|bowl|lentil|bean/, file: 'grains' },
		{ terms: /breakfast|pancake|waffle|oat|berry|dessert|sweet/, file: 'sunrise' }
	];
	const matched = themes.find((theme) => theme.terms.test(text));
	if (matched) return `/recipe-covers/${matched.file}.svg`;

	// FNV-1a keeps the fallback stable across sessions and independent of runtime randomness.
	let hash = 0x811c9dc5;
	for (const char of `${recipe.id}\0${recipe.title}`) {
		hash ^= char.codePointAt(0) ?? 0;
		hash = Math.imul(hash, 0x01000193);
	}
	const defaults = ['garden', 'simmer', 'grains', 'sunrise', 'bake', 'pasta'];
	return `/recipe-covers/${defaults[(hash >>> 0) % defaults.length]}.svg`;
}

export type RecipeCoverTarget =
	| string
	| {
			id: string;
			title: string;
			tags?: string[];
			image?: string;
	  };

function resolveFallback(target: RecipeCoverTarget): string {
	return typeof target === 'string' ? target : recipePlaceholder(target);
}

function targetImage(target: RecipeCoverTarget): string | undefined {
	return typeof target === 'string' ? undefined : target.image;
}

function isDirectImage(node: HTMLElement): node is HTMLImageElement {
	return (
		node.tagName === 'IMG' || 'naturalWidth' in node || typeof node.querySelector !== 'function'
	);
}

function resolveImage(node: HTMLElement): HTMLImageElement | null {
	return isDirectImage(node) ? node : node.querySelector('img');
}

/** Replace failed remote or private images with cached JPEG data URLs or local illustrations without inline event attributes. */
export function recipeCover(
	node: HTMLElement,
	target: RecipeCoverTarget
): {
	update: (nextTarget: RecipeCoverTarget) => void;
	destroy: () => void;
} {
	let currentTarget = target;
	let fallbackActive = false;
	let destroyed = false;
	let generation = 0;
	let attemptedCacheId: string | null = null;
	let pendingCacheId: string | null = null;
	const directImage = isDirectImage(node);

	function resolveCoverId(image: HTMLImageElement, coverTarget: RecipeCoverTarget): string | null {
		return extractCoverId(targetImage(coverTarget)) ?? extractCoverId(image.getAttribute('src'));
	}

	function applyFallback(image: HTMLImageElement, fallback: string): void {
		fallbackActive = true;
		if (image.getAttribute('src') !== fallback) {
			image.src = fallback;
		}
	}

	function applyCachedDataUrl(image: HTMLImageElement, coverId: string, base64: string): void {
		fallbackActive = false;
		const dataUrl = coverBase64ToDataUrl(base64);
		if (image.getAttribute('src') !== dataUrl) {
			image.src = dataUrl;
		}
		const token = generation;
		queueMicrotask(() => {
			if (destroyed || token !== generation) return;
			const activeImage = resolveImage(node);
			if (!activeImage) return;
			if (extractCoverId(activeImage.getAttribute('src')) === coverId) {
				activeImage.src = dataUrl;
			}
		});
	}

	function tryCachedOrFallback(image: HTMLImageElement, fallback: string, isBroken: boolean): void {
		const currentSrc = image.getAttribute('src') ?? '';
		const alreadyDataUrl = currentSrc.startsWith('data:');
		const coverId = resolveCoverId(image, currentTarget);
		if (coverId && !alreadyDataUrl && attemptedCacheId !== coverId) {
			const syncCached = getCachedCoverSync(coverId);
			if (syncCached) {
				applyCachedDataUrl(image, coverId, syncCached);
				return;
			}
			if (hasIndexedDbCoverCache()) {
				const token = ++generation;
				pendingCacheId = coverId;
				void getCachedCover(coverId).then((cached) => {
					if (destroyed || token !== generation) return;
					pendingCacheId = null;
					const activeImage = resolveImage(node);
					if (!activeImage) return;
					if (cached) {
						applyCachedDataUrl(activeImage, coverId, cached);
					} else {
						attemptedCacheId = coverId;
						if (isBroken || (activeImage.complete && activeImage.naturalWidth === 0)) {
							applyFallback(activeImage, resolveFallback(currentTarget));
						}
					}
				});
				return;
			}
		}
		if (isBroken) {
			if (coverId && alreadyDataUrl) {
				attemptedCacheId = coverId;
			}
			applyFallback(image, fallback);
		}
	}

	function onError(event?: Event): void {
		const image = resolveImage(node);
		if (!image) return;
		if (!directImage && event?.target && event.target !== image) return;
		const coverId = resolveCoverId(image, currentTarget);
		if (coverId && pendingCacheId === coverId) return;
		tryCachedOrFallback(image, resolveFallback(currentTarget), true);
	}

	function onLoad(event?: Event): void {
		if (!hasIndexedDbCoverCache()) return;
		const image = resolveImage(node);
		if (!image) return;
		if (!directImage && event?.target && event.target !== image) return;
		const loadedId = extractCoverId(image.getAttribute('src'));
		if (loadedId) {
			void cacheCoverFromUrl(loadedId);
		}
	}

	const initialImage = resolveImage(node);
	const initialSrc = initialImage?.getAttribute('src');
	if (initialImage && initialSrc) {
		const initialBroken = initialImage.complete && initialImage.naturalWidth === 0;
		tryCachedOrFallback(initialImage, resolveFallback(currentTarget), initialBroken);
		if (
			!initialBroken &&
			initialImage.complete &&
			initialImage.naturalWidth > 0 &&
			hasIndexedDbCoverCache()
		) {
			const loadedId = extractCoverId(initialSrc);
			if (loadedId) {
				void cacheCoverFromUrl(loadedId);
			}
		}
	}

	if (directImage) {
		node.addEventListener('error', onError);
		node.addEventListener('load', onLoad);
	} else {
		node.addEventListener('error', onError, true);
		node.addEventListener('load', onLoad, true);
	}

	return {
		update(nextTarget: RecipeCoverTarget): void {
			const previousFallback = resolveFallback(currentTarget);
			const previousImage = targetImage(currentTarget);
			currentTarget = nextTarget;
			const nextFallback = resolveFallback(currentTarget);
			const nextImage = targetImage(currentTarget);
			const imageChanged = previousImage !== nextImage;
			if (imageChanged) {
				generation += 1;
				fallbackActive = false;
				attemptedCacheId = null;
				pendingCacheId = null;
			}
			const image = resolveImage(node);
			if (!image) return;
			const currentSrc = image.getAttribute('src');
			const brokenCurrent =
				Boolean(currentSrc) &&
				(!imageChanged || currentSrc !== previousFallback) &&
				image.complete &&
				image.naturalWidth === 0;
			if (imageChanged && currentSrc) {
				tryCachedOrFallback(image, nextFallback, brokenCurrent);
				return;
			}
			if ((fallbackActive && !imageChanged && currentSrc === previousFallback) || brokenCurrent) {
				tryCachedOrFallback(image, nextFallback, true);
			}
		},
		destroy(): void {
			destroyed = true;
			generation += 1;
			if (directImage) {
				node.removeEventListener('error', onError);
				node.removeEventListener('load', onLoad);
			} else {
				node.removeEventListener('error', onError, true);
				node.removeEventListener('load', onLoad, true);
			}
		}
	};
}

/** Replace failed remote or private images with the same local illustration used for empty covers. */
export function recipeImageError(
	event: Event,
	recipe: { id: string; title: string; tags?: string[] }
): void {
	const image = event.currentTarget as HTMLImageElement;
	const fallback = recipePlaceholder(recipe);
	if (image.getAttribute('src') !== fallback) image.src = fallback;
}

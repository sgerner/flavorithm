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

/** Replace failed remote or private images with local illustrations without inline event attributes. */
export function recipeCover(
	node: HTMLElement,
	target: RecipeCoverTarget
): {
	update: (nextTarget: RecipeCoverTarget) => void;
	destroy: () => void;
} {
	let currentTarget = target;
	let fallbackActive = false;
	const directImage = isDirectImage(node);

	function applyFallback(image: HTMLImageElement, fallback: string): void {
		fallbackActive = true;
		if (image.getAttribute('src') !== fallback) {
			image.src = fallback;
		}
	}

	function onError(event?: Event): void {
		const image = resolveImage(node);
		if (!image) return;
		if (!directImage && event?.target && event.target !== image) return;
		applyFallback(image, resolveFallback(currentTarget));
	}

	const initialImage = resolveImage(node);
	const initialSrc = initialImage?.getAttribute('src');
	if (initialImage && initialSrc && initialImage.complete && initialImage.naturalWidth === 0) {
		applyFallback(initialImage, resolveFallback(currentTarget));
	}

	if (directImage) {
		node.addEventListener('error', onError);
	} else {
		node.addEventListener('error', onError, true);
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
				fallbackActive = false;
			}
			const image = resolveImage(node);
			if (!image) return;
			const currentSrc = image.getAttribute('src');
			const brokenCurrent =
				Boolean(currentSrc) &&
				(!imageChanged || currentSrc !== previousFallback) &&
				image.complete &&
				image.naturalWidth === 0;
			if ((fallbackActive && !imageChanged && currentSrc === previousFallback) || brokenCurrent) {
				applyFallback(image, nextFallback);
			}
		},
		destroy(): void {
			if (directImage) {
				node.removeEventListener('error', onError);
			} else {
				node.removeEventListener('error', onError, true);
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

/** Eager-load the first desktop grid row (indices 0..2) and lazy-load offscreen recipe cards. */
export function recipeCardCoverLoading(index: number): 'eager' | 'lazy' {
	return index > 2 ? 'lazy' : 'eager';
}

<script lang="ts">
	import { fromAction } from 'svelte/attachments';
	import type { Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { focusHandoff, type FocusHandoffOptions } from '#lib/focus.ts';

	type Props = Omit<HTMLButtonAttributes, 'aria-pressed' | 'aria-label'> & {
		pressed: boolean;
		label?: string;
		handoff?: FocusHandoffOptions;
		children?: Snippet;
	};

	let { pressed, label, handoff, type = 'button', children, ...rest }: Props = $props();

	function maybeFocusHandoff(node: HTMLElement, options?: FocusHandoffOptions) {
		let action = options ? focusHandoff(node, options) : null;
		return {
			update(nextOptions?: FocusHandoffOptions) {
				if (nextOptions) {
					if (action) action.update(nextOptions);
					else action = focusHandoff(node, nextOptions);
				} else if (action) {
					action.destroy();
					action = null;
				}
			},
			destroy() {
				action?.destroy();
				action = null;
			}
		};
	}
</script>

<button
	{...rest}
	{type}
	aria-pressed={pressed}
	aria-label={label}
	{@attach fromAction(maybeFocusHandoff, () => handoff)}
>
	{@render children?.()}
</button>

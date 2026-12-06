import type { LockManager } from 'node:worker_threads';

declare global {
	// Activate @types/node web-globals `onabort` guards so `Storage` exposes no methods on Node 24
	// without `--experimental-webstorage`, while preserving Node's `Navigator` surface.
	var onabort: never;

	interface Navigator {
		readonly hardwareConcurrency: number;
		readonly language: string;
		readonly languages: readonly string[];
		readonly locks: LockManager;
		readonly platform: string;
		readonly userAgent: string;
	}

	var Navigator: {
		prototype: Navigator;
		new (): Navigator;
	};

	var Storage: never;
}

export {};

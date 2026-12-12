import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isScalar, LineCounter, parseDocument } from 'yaml';

const DEFAULT_ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

const SHA256_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const SPECIFIC_VERSION_TAG_PATTERN = /^v?\d+\.\d+\.\d+(?:[.-][0-9A-Za-z._-]+)?$/;
const LOCAL_BUILD_IMAGE_PATTERN = /^[a-z0-9][a-z0-9._-]*:local$/;
const STAGE_NAME_PATTERN = /^[a-z][a-z0-9._-]*$/i;

/** @type {ReadonlyArray<string>} */
const REQUIRED_DOCKERFILES = ['Dockerfile', 'deploy/skynet/Dockerfile.updater'];

/** @type {ReadonlyArray<string>} */
const REQUIRED_COMPOSE_FILES = ['deploy/skynet/compose.override.yml'];

/**
 * @typedef {object} VerifyContainerPinsOptions
 * @property {string} [rootDir]
 */

/**
 * @typedef {object} VerifyContainerPinsResult
 * @property {string[]} dockerfiles
 * @property {string[]} composeFiles
 */

/**
 * @param {unknown} condition
 * @param {string} message
 * @returns {asserts condition}
 */
function check(condition, message) {
	if (!condition) throw new Error(message);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonEmptyString(value) {
	return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Split a Dockerfile into logical instructions while tracking each instruction's
 * 1-based starting line number and collapsing backslash line continuations.
 *
 * @param {string} source
 * @returns {Array<{ lineNumber: number; text: string }>}
 */
function parseDockerfileInstructions(source) {
	const rawLines = source.split(/\r?\n/);
	/** @type {Array<{ lineNumber: number; text: string }>} */
	const instructions = [];

	let currentStartLine = 0;
	/** @type {string[]} */
	let currentParts = [];

	for (let index = 0; index < rawLines.length; index += 1) {
		const rawLine = rawLines[index] ?? '';
		const trimmed = rawLine.trim();

		if (currentParts.length === 0) {
			if (trimmed.length === 0 || trimmed.startsWith('#')) {
				continue;
			}
			currentStartLine = index + 1;
		} else if (trimmed.startsWith('#')) {
			// Comments inside a line continuation are ignored by BuildKit/Docker.
			continue;
		}

		const continuationMatch = rawLine.match(/^(.*)\\[ \t]*$/);
		if (continuationMatch) {
			currentParts.push((continuationMatch[1] ?? '').trim());
			continue;
		}

		currentParts.push(trimmed);
		instructions.push({
			lineNumber: currentStartLine,
			text: currentParts.filter((part) => part.length > 0).join(' ')
		});
		currentStartLine = 0;
		currentParts = [];
	}

	if (currentParts.length > 0) {
		instructions.push({
			lineNumber: currentStartLine,
			text: currentParts.filter((part) => part.length > 0).join(' ')
		});
	}

	return instructions;
}

/**
 * Split an image reference into repository, optional tag, and optional digest.
 *
 * @param {string} reference
 * @returns {{ repo: string; tag: string | null; digest: string | null; hasMultipleAt: boolean }}
 */
function splitImageReference(reference) {
	const atParts = reference.split('@');
	if (atParts.length > 2) {
		return { repo: reference, tag: null, digest: null, hasMultipleAt: true };
	}

	const nameAndTag = atParts[0] ?? '';
	const digest = atParts.length === 2 ? (atParts[1] ?? '') : null;

	const lastSlash = nameAndTag.lastIndexOf('/');
	const colonIndex = nameAndTag.indexOf(':', lastSlash + 1);
	if (colonIndex === -1) {
		return { repo: nameAndTag, tag: null, digest, hasMultipleAt: false };
	}

	return {
		repo: nameAndTag.slice(0, colonIndex),
		tag: nameAndTag.slice(colonIndex + 1),
		digest,
		hasMultipleAt: false
	};
}

/**
 * Validate that every external `FROM` instruction in a Dockerfile pins both a
 * specific non-floating version tag and a 64-character lowercase `@sha256:` digest,
 * while permitting internal stage aliases and `scratch`.
 *
 * @param {string} source
 * @param {string} [label]
 * @returns {{ stageCount: number; externalImages: string[] }}
 */
export function validateDockerfilePins(source, label = 'Dockerfile') {
	check(typeof source === 'string', `${label}: Dockerfile contents must be a string.`);

	const instructions = parseDockerfileInstructions(source);
	/** @type {Set<string>} */
	const definedStages = new Set();
	/** @type {string[]} */
	const externalImages = [];
	let stageCount = 0;

	for (const { lineNumber, text } of instructions) {
		const tokens = text.split(/\s+/).filter((token) => token.length > 0);
		if (tokens.length === 0 || (tokens[0] ?? '').toUpperCase() !== 'FROM') {
			continue;
		}

		stageCount += 1;
		const ctx = `${label}:${lineNumber}`;

		let tokenIndex = 1;
		while (tokenIndex < tokens.length && (tokens[tokenIndex] ?? '').startsWith('--')) {
			tokenIndex += 1;
		}

		const imageRef = tokens[tokenIndex] ?? '';
		check(imageRef.length > 0, `${ctx}: FROM instruction is missing an image reference.`);

		let stageAlias = null;
		if (tokenIndex + 1 < tokens.length) {
			const asKeyword = (tokens[tokenIndex + 1] ?? '').toUpperCase();
			stageAlias = tokens[tokenIndex + 2] ?? '';
			check(
				asKeyword === 'AS' &&
					tokenIndex + 3 === tokens.length &&
					STAGE_NAME_PATTERN.test(stageAlias),
				`${ctx}: malformed FROM stage alias in '${text}'.`
			);
		}

		const normalizedRef = imageRef.toLowerCase();
		const isInternalStage =
			!imageRef.includes('/') &&
			!imageRef.includes(':') &&
			!imageRef.includes('@') &&
			(normalizedRef === 'scratch' || definedStages.has(normalizedRef));

		if (!isInternalStage) {
			check(
				!imageRef.includes('$'),
				`${ctx}: external FROM image '${imageRef}' must use a literal image reference without ARG interpolation.`
			);

			const { repo, tag, digest, hasMultipleAt } = splitImageReference(imageRef);
			check(!hasMultipleAt, `${ctx}: malformed FROM image digest in '${imageRef}'.`);
			check(
				digest !== null && SHA256_DIGEST_PATTERN.test(digest),
				`${ctx}: external FROM image '${imageRef}' must pin a 64-character lowercase @sha256: digest.`
			);
			check(
				repo.length > 0 && tag !== null && tag.length > 0,
				`${ctx}: external FROM image '${imageRef}' must include an explicit version tag alongside its @sha256: digest.`
			);
			check(
				SPECIFIC_VERSION_TAG_PATTERN.test(tag),
				`${ctx}: external FROM image '${imageRef}' uses floating tag '${tag}'; pin an exact version tag (e.g. major.minor.patch) and @sha256: digest.`
			);

			externalImages.push(imageRef);
		}

		if (stageAlias !== null) {
			definedStages.add(stageAlias.toLowerCase());
		}
	}

	check(stageCount > 0, `${label}: expected at least one FROM instruction.`);
	return { stageCount, externalImages };
}

/**
 * Validate that every external `image:` reference in a Docker Compose YAML file
 * pins a 64-character lowercase `@sha256:` digest, while skipping local build tags
 * (such as `flavorithm:local` and `flavorithm-updater:local`).
 *
 * @param {string} source
 * @param {string} [label]
 * @returns {{ externalImages: string[]; skippedLocalImages: string[] }}
 */
export function validateComposePins(source, label = 'deploy/skynet/compose.override.yml') {
	check(typeof source === 'string', `${label}: Compose contents must be a string.`);

	const lineCounter = new LineCounter();
	const doc = parseDocument(source, { uniqueKeys: true, lineCounter });
	if (doc.errors.length > 0) {
		throw new Error(
			`Invalid YAML in ${label}: ${doc.errors.map((err) => err.message.trim()).join('; ')}`
		);
	}

	/** @type {unknown} */
	let parsed;
	try {
		parsed = doc.toJS({ maxAliasCount: 100 });
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		throw new Error(`Invalid YAML in ${label}: ${msg}`, { cause: error });
	}

	check(isPlainObject(parsed), `${label}: top-level value must be a YAML mapping.`);
	const services = parsed.services;
	check(
		isPlainObject(services) && Object.keys(services).length > 0,
		`${label}: services must be a non-empty mapping.`
	);

	/** @type {string[]} */
	const externalImages = [];
	/** @type {string[]} */
	const skippedLocalImages = [];

	for (const [serviceName, service] of Object.entries(services)) {
		check(isPlainObject(service), `${label}: service '${serviceName}' must be a mapping.`);
		if (service.image === undefined) continue;

		const imageNode = doc.getIn(['services', serviceName, 'image'], true);
		const lineNumber =
			isScalar(imageNode) && Array.isArray(imageNode.range)
				? lineCounter.linePos(imageNode.range[0]).line
				: null;
		const loc = lineNumber !== null ? `${label}:${lineNumber}` : label;
		const ctx = `${loc} (services.${serviceName}.image)`;

		check(isNonEmptyString(service.image), `${ctx}: image must be a non-empty string.`);
		const imageRef = service.image.trim();

		if (service.build !== undefined && LOCAL_BUILD_IMAGE_PATTERN.test(imageRef)) {
			skippedLocalImages.push(imageRef);
			continue;
		}

		check(
			!imageRef.includes('$'),
			`${ctx}: external image '${imageRef}' must use a literal image reference without variable interpolation.`
		);

		const { repo, digest, hasMultipleAt } = splitImageReference(imageRef);
		check(!hasMultipleAt, `${ctx}: malformed image digest in '${imageRef}'.`);
		check(
			repo.length > 0 && digest !== null && SHA256_DIGEST_PATTERN.test(digest),
			`${ctx}: external image '${imageRef}' must pin a 64-character lowercase @sha256: digest.`
		);

		externalImages.push(imageRef);
	}

	return { externalImages, skippedLocalImages };
}

/**
 * Validate container image digest pinning across repository Dockerfiles and
 * Skynet Compose definitions offline.
 *
 * @param {VerifyContainerPinsOptions} [options]
 * @returns {VerifyContainerPinsResult}
 */
export function verifyContainerPins({ rootDir = DEFAULT_ROOT_DIR } = {}) {
	const resolvedRoot = resolve(rootDir);

	/** @type {string[]} */
	const dockerfiles = [];
	for (const relPath of REQUIRED_DOCKERFILES) {
		const fullPath = join(resolvedRoot, relPath);
		check(existsSync(fullPath), `Missing required Dockerfile at ${relPath}.`);
		const displayPath = relative(resolvedRoot, fullPath).split(sep).join('/');
		validateDockerfilePins(readFileSync(fullPath, 'utf8'), displayPath);
		dockerfiles.push(displayPath);
	}

	/** @type {string[]} */
	const composeFiles = [];
	for (const relPath of REQUIRED_COMPOSE_FILES) {
		const fullPath = join(resolvedRoot, relPath);
		check(existsSync(fullPath), `Missing required Compose file at ${relPath}.`);
		const displayPath = relative(resolvedRoot, fullPath).split(sep).join('/');
		validateComposePins(readFileSync(fullPath, 'utf8'), displayPath);
		composeFiles.push(displayPath);
	}

	return { dockerfiles, composeFiles };
}

/**
 * @param {readonly string[]} argv
 * @returns {VerifyContainerPinsOptions}
 */
function parseCliArgs(argv) {
	/** @type {VerifyContainerPinsOptions} */
	const options = {};
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--root') {
			const value = argv[index + 1];
			check(Boolean(value), "Missing directory path after '--root'.");
			options.rootDir = value;
			index += 1;
			continue;
		}
		throw new Error(`Unknown argument '${arg}'.`);
	}
	return options;
}

if (import.meta.main) {
	try {
		verifyContainerPins(parseCliArgs(process.argv.slice(2)));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}

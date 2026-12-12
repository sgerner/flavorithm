import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { IDENTITY_MISMATCH_CODE, IDENTITY_MISMATCH_MESSAGE } from '../identity-headers.ts';
import { ApiError, getDatabase } from './db.ts';
import { COVER_PATH, MAX_COVER_BYTES, MAX_RECIPES } from '../domain.ts';
import type { AppState } from '../types.ts';

const COVER_ID_PATTERN = /^[a-f0-9]{64}$/;
const COVER_PATH_PREFIX = '/api/recipe-covers/';
const MAX_HOUSEHOLD_COVER_BYTES = 50_000_000;
const COVER_BATCH_CHUNK_SIZE = 500;

const db = getDatabase();
db.exec(`CREATE TABLE IF NOT EXISTS recipe_covers (
 household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
 id TEXT NOT NULL, bytes BLOB NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (household_id, id)
)`);

function insertCoverBytes(
	householdId: string,
	id: string,
	bytes: Uint8Array,
	userId?: string
): string {
	const now = Date.now();
	db.exec('BEGIN IMMEDIATE');
	try {
		if (userId !== undefined) {
			const member = db.prepare('SELECT household_id FROM users WHERE id = ?').get(userId) as
				{ household_id: string } | undefined;
			if (!member || member.household_id !== householdId) {
				throw new ApiError(409, IDENTITY_MISMATCH_MESSAGE, IDENTITY_MISMATCH_CODE);
			}
		}
		const household = db.prepare('SELECT 1 FROM households WHERE id = ?').get(householdId);
		if (!household) {
			throw new ApiError(409, IDENTITY_MISMATCH_MESSAGE, IDENTITY_MISMATCH_CODE);
		}
		// Keep recent drafts; reclaim older photos only when no saved recipe references them.
		db.prepare(
			`DELETE FROM recipe_covers WHERE household_id = ? AND created_at < ? AND NOT EXISTS (
		 SELECT 1 FROM household_state, json_each(household_state.state_json, '$.recipes') AS recipe
		 WHERE household_state.household_id = recipe_covers.household_id
		 AND json_extract(recipe.value, '$.image') = '/api/recipe-covers/' || recipe_covers.id
		)`
		).run(householdId, now - 24 * 60 * 60 * 1000);
		const existing = db
			.prepare('SELECT 1 FROM recipe_covers WHERE household_id = ? AND id = ?')
			.get(householdId, id);
		if (!existing) {
			const usage = db
				.prepare(
					'SELECT COALESCE(SUM(length(bytes)), 0) AS total FROM recipe_covers WHERE household_id = ?'
				)
				.get(householdId) as { total: number };
			if (usage.total + bytes.length > MAX_HOUSEHOLD_COVER_BYTES)
				throw new ApiError(413, 'This household has reached its cover photo storage limit.');
			db.prepare(
				'INSERT INTO recipe_covers (household_id, id, bytes, created_at) VALUES (?, ?, ?, ?)'
			).run(householdId, id, bytes, now);
		}
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
	return `${COVER_PATH_PREFIX}${id}`;
}

export async function storeCover(
	householdId: string,
	bytes: Uint8Array,
	userId?: string
): Promise<string> {
	if (!bytes.length || bytes.length > MAX_COVER_BYTES)
		throw new ApiError(413, 'Cover photo is too large.');
	try {
		const image = sharp(bytes, { limitInputPixels: 40_000_000, failOn: 'warning' });
		const metadata = await image.metadata();
		if (metadata.format !== 'jpeg') throw new Error('Invalid JPEG');
		bytes = await image
			.rotate()
			.resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true })
			.jpeg({ quality: 80 })
			.toBuffer();
	} catch {
		throw new ApiError(400, 'Could not read this JPEG photo.');
	}
	if (bytes.length > MAX_COVER_BYTES) throw new ApiError(413, 'Cover photo is too large.');
	const id = createHash('sha256').update(bytes).digest('hex');
	return insertCoverBytes(householdId, id, bytes, userId);
}

/**
 * Restore a previously exported JPEG cover photo verbatim without lossy re-compression,
 * verifying both its SHA-256 content ID and JPEG integrity before storing.
 */
export async function restoreVerifiedCover(
	householdId: string,
	expectedId: string,
	bytes: Uint8Array,
	userId?: string
): Promise<string> {
	const normalizedId = expectedId.trim().toLowerCase();
	if (!COVER_ID_PATTERN.test(normalizedId)) {
		throw new ApiError(400, 'Invalid cover photo identifier.');
	}
	if (!bytes.length) {
		throw new ApiError(400, 'A photo is required.');
	}
	if (bytes.length > MAX_COVER_BYTES) {
		throw new ApiError(413, 'Cover photo is too large.');
	}
	const actualId = createHash('sha256').update(bytes).digest('hex');
	if (actualId !== normalizedId) {
		throw new ApiError(400, 'Cover photo checksum does not match its identifier.');
	}
	try {
		const image = sharp(bytes, { limitInputPixels: 40_000_000, failOn: 'warning' });
		const metadata = await image.metadata();
		if (
			metadata.format !== 'jpeg' ||
			!metadata.width ||
			!metadata.height ||
			metadata.width <= 0 ||
			metadata.height <= 0
		) {
			throw new Error('Invalid JPEG');
		}
		await image.stats();
	} catch {
		throw new ApiError(400, 'Could not read this JPEG photo.');
	}
	return insertCoverBytes(householdId, normalizedId, bytes, userId);
}

export function readCover(householdId: string, id: string): Uint8Array | undefined {
	const row = db
		.prepare('SELECT bytes FROM recipe_covers WHERE household_id = ? AND id = ?')
		.get(householdId, id) as { bytes: Uint8Array } | undefined;
	return row?.bytes;
}

/**
 * Return the subset of validated 64-character hex cover IDs that are not stored in
 * `recipe_covers` for `householdId`, preserving input order and deduplicating entries.
 */
export function findMissingCoverIds(
	householdId: string,
	rawIds: readonly unknown[],
	userId?: string
): string[] {
	if (!Array.isArray(rawIds)) {
		throw new ApiError(400, 'Cover photo identifiers must be an array.');
	}
	if (rawIds.length > MAX_RECIPES) {
		throw new ApiError(400, `Cannot check more than ${MAX_RECIPES} cover photos at once.`);
	}
	const uniqueIds: string[] = [];
	const seen = new Set<string>();
	for (const raw of rawIds) {
		if (typeof raw !== 'string' || !COVER_ID_PATTERN.test(raw)) {
			throw new ApiError(400, 'Invalid cover photo identifier.');
		}
		if (!seen.has(raw)) {
			seen.add(raw);
			uniqueIds.push(raw);
		}
	}
	if (userId !== undefined) {
		const member = db.prepare('SELECT household_id FROM users WHERE id = ?').get(userId) as
			{ household_id: string } | undefined;
		if (!member || member.household_id !== householdId) {
			throw new ApiError(409, IDENTITY_MISMATCH_MESSAGE, IDENTITY_MISMATCH_CODE);
		}
	}
	const household = db.prepare('SELECT 1 FROM households WHERE id = ?').get(householdId);
	if (!household) {
		throw new ApiError(409, IDENTITY_MISMATCH_MESSAGE, IDENTITY_MISMATCH_CODE);
	}
	if (uniqueIds.length === 0) return [];
	const placeholders = uniqueIds.map(() => '?').join(', ');
	const rows = db
		.prepare(`SELECT id FROM recipe_covers WHERE household_id = ? AND id IN (${placeholders})`)
		.all(householdId, ...uniqueIds) as Array<{ id: string }>;
	const present = new Set(rows.map((row) => row.id));
	return uniqueIds.filter((id) => !present.has(id));
}

/**
 * Read all household cover blobs referenced by `state.recipes` as base64-encoded JPEGs keyed by
 * their 64-character SHA-256 ID.
 */
export function readCoversForState(
	householdId: string,
	state: Pick<AppState, 'recipes'> | null | undefined
): Record<string, string> {
	const covers: Record<string, string> = {};
	if (!state || !Array.isArray(state.recipes)) return covers;
	const uniqueIds: string[] = [];
	const seen = new Set<string>();
	for (const recipe of state.recipes) {
		const image = recipe?.image;
		if (typeof image !== 'string' || !COVER_PATH.test(image)) continue;
		const id = image.slice(COVER_PATH_PREFIX.length);
		if (seen.has(id)) continue;
		seen.add(id);
		uniqueIds.push(id);
	}
	if (uniqueIds.length === 0) return covers;
	for (let offset = 0; offset < uniqueIds.length; offset += COVER_BATCH_CHUNK_SIZE) {
		const chunk = uniqueIds.slice(offset, offset + COVER_BATCH_CHUNK_SIZE);
		const placeholders = chunk.map(() => '?').join(', ');
		const rows = db
			.prepare(
				`SELECT id, bytes FROM recipe_covers WHERE household_id = ? AND id IN (${placeholders})`
			)
			.all(householdId, ...chunk) as Array<{ id: string; bytes: Uint8Array }>;
		for (const row of rows) {
			const bytes = row.bytes;
			if (bytes && bytes.length > 0 && bytes.length <= MAX_COVER_BYTES) {
				covers[row.id] = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
					'base64'
				);
			}
		}
	}
	return covers;
}

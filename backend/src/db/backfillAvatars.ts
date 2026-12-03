/**
 * backfillAvatars.ts — Idempotent backfill of existing local disk avatars into user_avatars BYTEA storage.
 * Usage (dev) : npm --prefix backend run avatars:backfill
 * Usage (prod): npm --prefix backend run avatars:backfill:prod
 *
 * Safety guarantees:
 * - Reads only users with legacy '/uploads/avatars/...' profile_photo_url values.
 * - Verifies target user row exists, file exists on disk, size <= 1 MB, and magic bytes match JPEG/PNG/WebP.
 * - Writes BYTEA to user_avatars and updates users.profile_photo_url atomically inside a transaction.
 * - NEVER deletes or modifies original files in backend/uploads/avatars.
 * - Re-running is safe and idempotent.
 */
import fs from 'fs';
import path from 'path';
import type { Pool } from 'pg';
import { pool, sanitizeDbErrorMessage } from '../config/database';
import { upsertUserAvatarWithClient } from '../models/avatar.model';
import {
  AVATARS_UPLOAD_DIR,
  detectImageMimeFromBuffer,
  MAX_FILE_SIZE_BYTES,
} from '../middlewares/upload.middleware';

export interface BackfillSummary {
  scanned: number;
  migrated: number;
  alreadyMigratedOrSkipped: number;
  skippedMissingFile: number;
  skippedInvalidImage: number;
  skippedMissingUser: number;
  failed: number;
}

const LEGACY_AVATAR_PREFIX = '/uploads/avatars/';

const resolveLegacyAvatarPath = (avatarsDir: string, profilePhotoUrl: string): string | null => {
  if (!profilePhotoUrl.startsWith(LEGACY_AVATAR_PREFIX)) {
    return null;
  }

  const relativePart = profilePhotoUrl.slice(LEGACY_AVATAR_PREFIX.length).split('?')[0].trim();
  if (!relativePart || relativePart.includes('/') || relativePart.includes('\\') || relativePart === '.' || relativePart === '..') {
    return null;
  }

  const resolvedBase = path.resolve(avatarsDir);
  const candidate = path.resolve(resolvedBase, relativePart);
  if (!candidate.startsWith(resolvedBase + path.sep)) {
    return null;
  }

  return candidate;
};

export const backfillExistingAvatars = async (options?: {
  dbPool?: Pick<Pool, 'query' | 'connect'>;
  avatarsDir?: string;
  dryRun?: boolean;
}): Promise<BackfillSummary> => {
  const dbPool = options?.dbPool ?? pool;
  const avatarsDir = path.resolve(options?.avatarsDir ?? process.env.AVATARS_DIR ?? AVATARS_UPLOAD_DIR);
  const dryRun = Boolean(options?.dryRun);

  const summary: BackfillSummary = {
    scanned: 0,
    migrated: 0,
    alreadyMigratedOrSkipped: 0,
    skippedMissingFile: 0,
    skippedInvalidImage: 0,
    skippedMissingUser: 0,
    failed: 0,
  };

  const candidatesRes = await dbPool.query<{ id: string; profile_photo_url: string }>(
    `SELECT id, profile_photo_url
     FROM users
     WHERE profile_photo_url LIKE '/uploads/avatars/%'
     ORDER BY created_at ASC`
  );

  for (const row of candidatesRes.rows) {
    summary.scanned += 1;
    const filePath = resolveLegacyAvatarPath(avatarsDir, row.profile_photo_url);

    if (!filePath || !fs.existsSync(filePath)) {
      summary.skippedMissingFile += 1;
      console.warn(`⚠️  [AvatarBackfill] Skipping user ${row.id}: source file not found (${row.profile_photo_url})`);
      continue;
    }

    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(filePath);
    } catch (err) {
      summary.failed += 1;
      console.error(`❌ [AvatarBackfill] Failed reading file for user ${row.id}:`, sanitizeDbErrorMessage(err));
      continue;
    }

    if (buffer.length === 0 || buffer.length > MAX_FILE_SIZE_BYTES) {
      summary.skippedInvalidImage += 1;
      console.warn(
        `⚠️  [AvatarBackfill] Skipping user ${row.id}: file size ${buffer.length} bytes is empty or exceeds 1 MB limit`
      );
      continue;
    }

    const mimeType = detectImageMimeFromBuffer(buffer);
    if (!mimeType) {
      summary.skippedInvalidImage += 1;
      console.warn(`⚠️  [AvatarBackfill] Skipping user ${row.id}: invalid image magic bytes`);
      continue;
    }

    if (dryRun) {
      summary.migrated += 1;
      console.log(`🔎 [AvatarBackfill] Dry-run verified user ${row.id} (${mimeType}, ${buffer.length} bytes)`);
      continue;
    }

    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');

      const currentUserRes = await client.query<{ id: string; profile_photo_url: string | null }>(
        `SELECT id, profile_photo_url FROM users WHERE id = $1 FOR UPDATE`,
        [row.id]
      );
      const currentUser = currentUserRes.rows[0];
      if (!currentUser) {
        await client.query('ROLLBACK');
        summary.skippedMissingUser += 1;
        continue;
      }

      if (!currentUser.profile_photo_url || !currentUser.profile_photo_url.startsWith(LEGACY_AVATAR_PREFIX)) {
        await client.query('ROLLBACK');
        summary.alreadyMigratedOrSkipped += 1;
        continue;
      }

      const saved = await upsertUserAvatarWithClient(client, {
        userId: row.id,
        mimeType,
        data: buffer,
      });

      if (!saved) {
        await client.query('ROLLBACK');
        summary.skippedMissingUser += 1;
        continue;
      }

      await client.query('COMMIT');
      summary.migrated += 1;
      console.log(
        `✅ [AvatarBackfill] Migrated avatar for user ${row.id} (${mimeType}, ${buffer.length} bytes) -> ${saved.photoUrl}`
      );
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      summary.failed += 1;
      console.error(`❌ [AvatarBackfill] Failed migrating user ${row.id}:`, sanitizeDbErrorMessage(err));
    } finally {
      client.release();
    }
  }

  return summary;
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const dirFlagIdx = args.indexOf('--dir');
  const avatarsDir = dirFlagIdx >= 0 && args[dirFlagIdx + 1] ? args[dirFlagIdx + 1] : undefined;

  backfillExistingAvatars({ dryRun, avatarsDir })
    .then(async (summary) => {
      console.log('📦 [AvatarBackfill] Summary:', JSON.stringify(summary));
      await pool.end();
      process.exit(summary.failed > 0 ? 1 : 0);
    })
    .catch(async (err) => {
      console.error('❌ [AvatarBackfill] Fatal error:', sanitizeDbErrorMessage(err));
      try {
        await pool.end();
      } catch {
        // ignore pool end error
      }
      process.exit(1);
    });
}

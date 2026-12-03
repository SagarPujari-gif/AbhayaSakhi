import type { Pool, PoolClient } from 'pg';
import { pool } from '../config/database';
import { USER_COLUMNS, UserRow } from './user.model';

export interface UserAvatarRow {
  user_id: string;
  mime_type: string;
  data: Buffer;
  size_bytes: number;
  updated_at: Date;
}

export const buildAvatarPhotoUrl = (userId: string, updatedAt: Date): string =>
  `/api/profile/avatars/${userId}?v=${new Date(updatedAt).getTime()}`;

export const buildAvatarEtag = (
  userId: string,
  updatedAt: Date | string,
  sizeBytes: number
): string => `"avatar-${userId}-${new Date(updatedAt).getTime()}-${sizeBytes}"`;

export const getUserAvatarByUserId = async (
  userId: string,
  dbPool: Pick<Pool, 'query'> = pool
): Promise<UserAvatarRow | null> => {
  const result = await dbPool.query<UserAvatarRow>(
    `SELECT user_id, mime_type, data, size_bytes, updated_at
     FROM user_avatars
     WHERE user_id = $1`,
    [userId]
  );
  return result.rows[0] ?? null;
};

/**
 * Atomically store/replace binary avatar bytes in user_avatars and update
 * users.profile_photo_url with the versioned authenticated avatar route.
 */
export const upsertUserAvatarWithClient = async (
  client: Pick<PoolClient, 'query'>,
  params: {
    userId: string;
    mimeType: string;
    data: Buffer;
  }
): Promise<{ user: UserRow; updatedAt: Date; photoUrl: string } | null> => {
  const existingUser = await client.query<{ id: string }>(
    `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
    [params.userId]
  );
  if (existingUser.rows.length === 0) {
    return null;
  }

  const avatarRes = await client.query<{ updated_at: Date }>(
    `INSERT INTO user_avatars (user_id, mime_type, data, size_bytes, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (user_id) DO UPDATE
       SET mime_type = EXCLUDED.mime_type,
           data = EXCLUDED.data,
           size_bytes = EXCLUDED.size_bytes,
           updated_at = NOW()
     RETURNING updated_at`,
    [params.userId, params.mimeType, params.data, params.data.length]
  );

  const updatedAt = new Date(avatarRes.rows[0]?.updated_at ?? Date.now());
  const photoUrl = buildAvatarPhotoUrl(params.userId, updatedAt);

  const userRes = await client.query<UserRow>(
    `UPDATE users
     SET profile_photo_url = $1, updated_at = NOW()
     WHERE id = $2
     RETURNING ${USER_COLUMNS}`,
    [photoUrl, params.userId]
  );

  const updatedUser = userRes.rows[0];
  if (!updatedUser) {
    return null;
  }

  return { user: updatedUser, updatedAt, photoUrl };
};

export const saveUserAvatar = async (
  params: {
    userId: string;
    mimeType: string;
    data: Buffer;
  },
  dbPool: Pick<Pool, 'connect'> = pool
): Promise<{ user: UserRow; updatedAt: Date; photoUrl: string } | null> => {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const result = await upsertUserAvatarWithClient(client, params);
    if (!result) {
      await client.query('ROLLBACK');
      return null;
    }
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const deleteUserAvatar = async (
  userId: string,
  dbPool: Pick<Pool, 'connect'> = pool
): Promise<UserRow | null> => {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM user_avatars WHERE user_id = $1`, [userId]);
    const result = await client.query<UserRow>(
      `UPDATE users
       SET profile_photo_url = NULL, updated_at = NOW()
       WHERE id = $1
       RETURNING ${USER_COLUMNS}`,
      [userId]
    );
    await client.query('COMMIT');
    return result.rows[0] ?? null;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

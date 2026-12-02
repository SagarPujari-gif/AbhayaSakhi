import crypto from 'crypto';
import { pool } from '../config/database';
import { env } from '../config/env';

// -----------------------------------------------------------------
// Configuration & Cryptographic Helpers
// -----------------------------------------------------------------

export const RESET_TOKEN_EXPIRY_MINUTES = 15;
export const RESET_COOLDOWN_SECONDS = 60;

/**
 * Generate a cryptographically random 256-bit recovery token (64 hex chars).
 */
export const generateResetToken = (): string => {
  return crypto.randomBytes(32).toString('hex');
};

/**
 * Hash a recovery token using HMAC-SHA256 keyed by OTP_SECRET with domain separation.
 * Raw tokens are never stored in the database or logged.
 */
export const hashResetToken = (token: string): string => {
  return crypto
    .createHmac('sha256', env.OTP_SECRET)
    .update(`password-reset:${token.trim()}`)
    .digest('hex');
};

// -----------------------------------------------------------------
// Cooldown & Creation
// -----------------------------------------------------------------

export interface ResetCooldownResult {
  allowed: boolean;
  waitSeconds: number;
}

/**
 * Check if a recent active password reset token was generated within RESET_COOLDOWN_SECONDS.
 */
export const checkPasswordResetCooldown = async (
  email: string
): Promise<ResetCooldownResult> => {
  const normalizedEmail = email.toLowerCase().trim();
  const result = await pool.query<{ created_at: Date }>(
    `SELECT created_at
     FROM password_resets
     WHERE email = $1 AND used_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [normalizedEmail]
  );

  if (result.rows.length === 0) {
    return { allowed: true, waitSeconds: 0 };
  }

  const createdMs = new Date(result.rows[0].created_at).getTime();
  const elapsedSeconds = (Date.now() - createdMs) / 1000;
  if (elapsedSeconds < RESET_COOLDOWN_SECONDS) {
    return {
      allowed: false,
      waitSeconds: Math.max(1, Math.ceil(RESET_COOLDOWN_SECONDS - elapsedSeconds)),
    };
  }

  return { allowed: true, waitSeconds: 0 };
};

/**
 * Invalidate prior unused password reset tokens for the user and create a new
 * single-use time-limited token in PostgreSQL.
 */
export const createPasswordResetToken = async (params: {
  userId: string;
  email: string;
}): Promise<{ resetId: string; rawToken: string; expiresAt: Date }> => {
  const normalizedEmail = params.email.toLowerCase().trim();
  const rawToken = generateResetToken();
  const tokenHash = hashResetToken(rawToken);
  const expiresAt = new Date(Date.now() + RESET_TOKEN_EXPIRY_MINUTES * 60 * 1000);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Invalidate all previous unused tokens for this user
    await client.query(
      `UPDATE password_resets
       SET used_at = NOW()
       WHERE user_id = $1 AND used_at IS NULL`,
      [params.userId]
    );

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO password_resets (user_id, email, token_hash, expires_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [params.userId, normalizedEmail, tokenHash, expiresAt]
    );

    await client.query('COMMIT');

    return {
      resetId: inserted.rows[0].id,
      rawToken,
      expiresAt,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

/**
 * Remove or invalidate an unconsumed password reset record if email delivery failed.
 */
export const deletePasswordResetById = async (resetId: string): Promise<void> => {
  await pool.query(`DELETE FROM password_resets WHERE id = $1 AND used_at IS NULL`, [resetId]);
};

// -----------------------------------------------------------------
// Atomic Single-Use Password Reset Verification & Update
// -----------------------------------------------------------------

export type ConsumeResetResult =
  | { success: true; userId: string }
  | {
      success: false;
      reason: 'INVALID_OR_EXPIRED';
      message: string;
    };

/**
 * Atomically validate a recovery token, mark it single-use consumed, update the user's
 * password hash, and increment token_version to invalidate all active sessions.
 */
export const consumePasswordResetToken = async (
  rawToken: string,
  newPasswordHash: string
): Promise<ConsumeResetResult> => {
  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length < 32) {
    return {
      success: false,
      reason: 'INVALID_OR_EXPIRED',
      message: 'This password reset link is invalid or has expired.',
    };
  }

  const tokenHash = hashResetToken(trimmed);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const tokenRes = await client.query<{
      id: string;
      user_id: string;
      expires_at: Date;
      used_at: Date | null;
    }>(
      `SELECT id, user_id, expires_at, used_at
       FROM password_resets
       WHERE token_hash = $1
       LIMIT 1
       FOR UPDATE`,
      [tokenHash]
    );

    if (tokenRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return {
        success: false,
        reason: 'INVALID_OR_EXPIRED',
        message: 'This password reset link is invalid or has expired.',
      };
    }

    const record = tokenRes.rows[0];
    if (record.used_at !== null || new Date() > new Date(record.expires_at)) {
      await client.query('ROLLBACK');
      return {
        success: false,
        reason: 'INVALID_OR_EXPIRED',
        message: 'This password reset link has expired or has already been used.',
      };
    }

    // Mark all open recovery tokens for this user as consumed
    await client.query(
      `UPDATE password_resets
       SET used_at = NOW()
       WHERE user_id = $1 AND used_at IS NULL`,
      [record.user_id]
    );

    // Update password hash and bump token_version to revoke existing JWT sessions
    await client.query(
      `UPDATE users
       SET password_hash = $1,
           password_updated_at = NOW(),
           token_version = token_version + 1,
           updated_at = NOW()
       WHERE id = $2`,
      [newPasswordHash, record.user_id]
    );

    await client.query('COMMIT');
    return { success: true, userId: record.user_id };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

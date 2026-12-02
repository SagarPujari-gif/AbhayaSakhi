import crypto from 'crypto';
import { pool } from '../config/database';
import { env } from '../config/env';

// -----------------------------------------------------------------
// Database Row & Data Types
// -----------------------------------------------------------------

/** Database row for an email verification record. */
export interface EmailVerificationRow {
  id: string;
  user_id: string;
  email: string;
  otp_hash: string;
  attempts: number;
  max_attempts: number;
  expires_at: Date;
  resend_available_at: Date;
  consumed_at: Date | null;
  created_at: Date;
}

/** Result when generating a new OTP verification session. */
export interface CreateOtpSession {
  otp: string;
  expiresAt: Date;
  resendAvailableAt: Date;
}

export interface CreateOtpResult {
  success: boolean;
  data?: CreateOtpSession;
  cooldownRemaining?: number;
  error?: string;
}

/** Status outcomes for OTP verification attempts. */
export type VerifyOtpStatus =
  | 'SUCCESS'
  | 'NO_ACTIVE_OTP'
  | 'EXPIRED'
  | 'MAX_ATTEMPTS_EXCEEDED'
  | 'INVALID_OTP';

export interface VerifyOtpResult {
  success: boolean;
  status: VerifyOtpStatus;
  userId?: string;
  attemptsRemaining?: number;
  error?: string;
}

export interface CooldownStatus {
  allowed: boolean;
  secondsRemaining: number;
}

// -----------------------------------------------------------------
// Cryptographic Utility Functions
// -----------------------------------------------------------------

/**
 * Generates a cryptographically secure 6-digit numeric OTP.
 * Uses crypto.randomInt(0, 1000000) with 6-digit zero-padding to guarantee exactly 6 digits
 * covering values from 000000 through 999999 inclusive.
 */
export const generateOtp = (): string => {
  return crypto.randomInt(0, 1000000).toString().padStart(6, '0');
};

/**
 * Hashes a 6-digit OTP using HMAC-SHA256 keyed with server-side OTP_SECRET.
 * Binds the normalized email address to the OTP to prevent replay across accounts.
 * Plaintext OTPs are never stored in the database.
 */
export const hashOtp = (email: string, otp: string): string => {
  return crypto
    .createHmac('sha256', env.OTP_SECRET)
    .update(`${email.toLowerCase().trim()}:${otp.trim()}`)
    .digest('hex');
};

/**
 * Compares a candidate OTP against a stored hash using timing-safe equality comparison
 * to eliminate timing side-channel vulnerabilities.
 */
export const verifyOtpHash = (email: string, candidateOtp: string, storedHash: string): boolean => {
  const candidateHash = hashOtp(email, candidateOtp);
  const storedBuffer = Buffer.from(storedHash, 'hex');
  const candidateBuffer = Buffer.from(candidateHash, 'hex');

  if (storedBuffer.length !== candidateBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(storedBuffer, candidateBuffer);
};

// -----------------------------------------------------------------
// Verification Queries and Operations
// -----------------------------------------------------------------

/**
 * Checks if an email is currently subject to the 60-second resend cooldown.
 */
export const checkResendCooldown = async (email: string): Promise<CooldownStatus> => {
  const result = await pool.query<{ resend_available_at: Date }>(
    `SELECT resend_available_at
     FROM email_verifications
     WHERE email = $1
     ORDER BY created_at DESC
     LIMIT 1`,
    [email.toLowerCase().trim()]
  );

  if (result.rows.length === 0) {
    return { allowed: true, secondsRemaining: 0 };
  }

  const resendAvailableAt = new Date(result.rows[0].resend_available_at).getTime();
  const now = Date.now();

  if (resendAvailableAt > now) {
    const secondsRemaining = Math.ceil((resendAvailableAt - now) / 1000);
    return { allowed: false, secondsRemaining };
  }

  return { allowed: true, secondsRemaining: 0 };
};

/**
 * Finds the latest active (unconsumed) verification row for an email.
 */
export const findActiveVerificationByEmail = async (
  email: string
): Promise<EmailVerificationRow | null> => {
  const result = await pool.query<EmailVerificationRow>(
    `SELECT id, user_id, email, otp_hash, attempts, max_attempts, expires_at, resend_available_at, consumed_at, created_at
     FROM email_verifications
     WHERE email = $1 AND consumed_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [email.toLowerCase().trim()]
  );
  return result.rows[0] ?? null;
};

/**
 * Transactionally generates and records a new 6-digit OTP verification session.
 * 
 * Guarantees:
 * 1. Verifies 60-second resend cooldown before dispatching a new OTP.
 * 2. Invalidates all previous unconsumed OTPs for the user/email.
 * 3. Enforces 5-minute expiry and 5 maximum attempts.
 * 4. Only persists the HMAC-SHA256 hash in PostgreSQL; never the plaintext OTP.
 * 5. Returns plaintext OTP to the caller strictly for email dispatch.
 */
export const createVerificationOtp = async (
  userId: string,
  email: string
): Promise<CreateOtpResult> => {
  const normalizedEmail = email.toLowerCase().trim();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Check resend cooldown on the most recent row with row lock
    const latestResendCheck = await client.query<{ resend_available_at: Date }>(
      `SELECT resend_available_at
       FROM email_verifications
       WHERE email = $1
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [normalizedEmail]
    );

    if (latestResendCheck.rows.length > 0) {
      const resendAvailableAt = new Date(latestResendCheck.rows[0].resend_available_at).getTime();
      const now = Date.now();
      if (resendAvailableAt > now) {
        await client.query('ROLLBACK');
        const secondsRemaining = Math.ceil((resendAvailableAt - now) / 1000);
        return {
          success: false,
          cooldownRemaining: secondsRemaining,
          error: `Please wait ${secondsRemaining} second${secondsRemaining === 1 ? '' : 's'} before requesting another verification code.`,
        };
      }
    }

    // 2. Invalidate any active/unconsumed OTPs for this user or email
    await client.query(
      `UPDATE email_verifications
       SET consumed_at = NOW()
       WHERE (user_id = $1 OR email = $2) AND consumed_at IS NULL`,
      [userId, normalizedEmail]
    );

    // 3. Generate fresh 6-digit numeric OTP and calculate HMAC-SHA256 hash
    const otp = generateOtp();
    const otpHash = hashOtp(normalizedEmail, otp);

    // 4. Insert new verification record with 5-minute expiry and 60-second cooldown
    const insertResult = await client.query<EmailVerificationRow>(
      `INSERT INTO email_verifications (
         user_id,
         email,
         otp_hash,
         attempts,
         max_attempts,
         expires_at,
         resend_available_at
       ) VALUES (
         $1,
         $2,
         $3,
         0,
         5,
         NOW() + INTERVAL '5 minutes',
         NOW() + INTERVAL '60 seconds'
       )
       RETURNING id, user_id, email, otp_hash, attempts, max_attempts, expires_at, resend_available_at, consumed_at, created_at`,
      [userId, normalizedEmail, otpHash]
    );

    await client.query('COMMIT');

    const row = insertResult.rows[0];
    return {
      success: true,
      data: {
        otp,
        expiresAt: row.expires_at,
        resendAvailableAt: row.resend_available_at,
      },
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Atomically verifies a submitted 6-digit OTP code against the database.
 * 
 * Guarantees:
 * 1. Uses row-level lock (FOR UPDATE) to prevent race conditions.
 * 2. Enforces 5-minute expiration window.
 * 3. Enforces 5 maximum attempt limit.
 * 4. Uses timing-safe constant-time hash comparison.
 * 5. On success: Marks OTP consumed (consumed_at = NOW()) and updates users table
 *    (is_verified = TRUE, email_verified_at = NOW()).
 * 6. On failure: Atomically increments attempts counter. If max attempts reached,
 *    locks out the OTP immediately by setting consumed_at = NOW().
 */
export const verifyOtpAttempt = async (
  email: string,
  candidateOtp: string
): Promise<VerifyOtpResult> => {
  const normalizedEmail = email.toLowerCase().trim();
  const sanitizedOtp = candidateOtp.trim();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Lock and retrieve the latest active verification record for this email
    const result = await client.query<EmailVerificationRow>(
      `SELECT id, user_id, email, otp_hash, attempts, max_attempts, expires_at, resend_available_at, consumed_at, created_at
       FROM email_verifications
       WHERE email = $1 AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [normalizedEmail]
    );

    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return {
        success: false,
        status: 'NO_ACTIVE_OTP',
        error: 'No active verification code found for this email address. Please request a new code.',
      };
    }

    const record = result.rows[0];
    const now = Date.now();
    const expiresAt = new Date(record.expires_at).getTime();

    // 1. Expiration check (5-minute window)
    if (expiresAt <= now) {
      await client.query(
        'UPDATE email_verifications SET consumed_at = NOW() WHERE id = $1',
        [record.id]
      );
      await client.query('COMMIT');
      return {
        success: false,
        status: 'EXPIRED',
        error: 'The verification code has expired. Please request a new code.',
      };
    }

    // 2. Maximum attempts check
    if (record.attempts >= record.max_attempts) {
      await client.query(
        'UPDATE email_verifications SET consumed_at = NOW() WHERE id = $1',
        [record.id]
      );
      await client.query('COMMIT');
      return {
        success: false,
        status: 'MAX_ATTEMPTS_EXCEEDED',
        attemptsRemaining: 0,
        error: 'Maximum verification attempts exceeded. Please request a new verification code.',
      };
    }

    // 3. Timing-safe verification of HMAC hash
    const isMatch = verifyOtpHash(normalizedEmail, sanitizedOtp, record.otp_hash);

    if (isMatch) {
      // Mark OTP session consumed
      await client.query(
        'UPDATE email_verifications SET consumed_at = NOW() WHERE id = $1',
        [record.id]
      );

      // Atomically update user verification status in PostgreSQL
      await client.query(
        `UPDATE users
         SET is_verified = TRUE,
             email_verified_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [record.user_id]
      );

      await client.query('COMMIT');

      return {
        success: true,
        status: 'SUCCESS',
        userId: record.user_id,
      };
    }

    // 4. Mismatch: atomically increment attempts and consume if limit reached
    const incrementResult = await client.query<{ attempts: number; max_attempts: number }>(
      `UPDATE email_verifications
       SET attempts = attempts + 1,
           consumed_at = CASE WHEN attempts + 1 >= max_attempts THEN NOW() ELSE NULL END
       WHERE id = $1
       RETURNING attempts, max_attempts`,
      [record.id]
    );

    await client.query('COMMIT');

    const updated = incrementResult.rows[0];
    const attemptsRemaining = Math.max(0, updated.max_attempts - updated.attempts);

    if (attemptsRemaining === 0) {
      return {
        success: false,
        status: 'MAX_ATTEMPTS_EXCEEDED',
        attemptsRemaining: 0,
        error: 'Incorrect verification code. You have reached the maximum allowed attempts. Please request a new code.',
      };
    }

    return {
      success: false,
      status: 'INVALID_OTP',
      attemptsRemaining,
      error: `Incorrect verification code. ${attemptsRemaining} attempt${attemptsRemaining === 1 ? '' : 's'} remaining.`,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Checks whether a given user is marked as email-verified in the database.
 */
export const getUserVerificationStatus = async (
  userId: string
): Promise<{ exists: boolean; isVerified: boolean; emailVerifiedAt: Date | null }> => {
  const result = await pool.query<{ is_verified: boolean; email_verified_at: Date | null }>(
    'SELECT is_verified, email_verified_at FROM users WHERE id = $1',
    [userId]
  );

  if (result.rows.length === 0) {
    return { exists: false, isVerified: false, emailVerifiedAt: null };
  }

  return {
    exists: true,
    isVerified: result.rows[0].is_verified,
    emailVerifiedAt: result.rows[0].email_verified_at,
  };
};

/**
 * Invalidates any existing unconsumed verification entries for a user.
 */
export const invalidateActiveVerifications = async (userId: string): Promise<number> => {
  const result = await pool.query(
    'UPDATE email_verifications SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL',
    [userId]
  );
  return result.rowCount ?? 0;
};

/**
 * Clears the 60-second resend cooldown on the active verification record when
 * SMTP delivery fails immediately so the user can retry without waiting for a failed send.
 */
export const clearResendCooldown = async (userId: string, email: string): Promise<void> => {
  await pool.query(
    `UPDATE email_verifications
     SET resend_available_at = NOW()
     WHERE id = (
       SELECT id
       FROM email_verifications
       WHERE user_id = $1 AND email = $2 AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1
     )`,
    [userId, email.toLowerCase().trim()]
  );
};

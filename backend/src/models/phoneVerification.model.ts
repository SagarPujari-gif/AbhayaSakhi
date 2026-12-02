import crypto from 'crypto';
import { pool } from '../config/database';
import { env } from '../config/env';
import { validatePhoneE164 } from '../services/sms.service';

export type PhoneOtpTargetType = 'USER' | 'TRUSTED_CONTACT';

export const PHONE_OTP_MAX_ATTEMPTS = 5;
const PER_PHONE_WINDOW_MINUTES = 15;
const PER_PHONE_MAX_REQUESTS = 5;
const PER_USER_WINDOW_MINUTES = 15;
const PER_USER_MAX_REQUESTS = 12;

export type PhoneOtpSendErrorCode =
  | 'INVALID_PHONE'
  | 'OTP_LOCKED'
  | 'OTP_RESEND_COOLDOWN'
  | 'OTP_PHONE_RATE_LIMIT'
  | 'OTP_USER_RATE_LIMIT';

export type PhoneOtpVerifyErrorCode =
  | 'INVALID_PHONE'
  | 'OTP_NOT_FOUND'
  | 'PHONE_MISMATCH'
  | 'OTP_EXPIRED'
  | 'OTP_INCORRECT'
  | 'OTP_ATTEMPTS_EXHAUSTED';

export type VerifyPhoneOtpResult =
  | { valid: true; normalizedPhone: string }
  | {
      valid: false;
      status: 400 | 429;
      code: PhoneOtpVerifyErrorCode;
      error: string;
      attemptsRemaining?: number;
      maxAttempts?: number;
      retryAfterSeconds?: number;
    };

const generatePhoneOtp = (): string => crypto.randomInt(100000, 1000000).toString();

export const hashPhoneOtp = (
  targetType: PhoneOtpTargetType,
  targetId: string,
  otp: string
): string =>
  crypto
    .createHmac('sha256', env.OTP_SECRET)
    .update(`phone-otp:${targetType}:${targetId}:${otp.trim()}`)
    .digest('hex');

export const createPhoneOtpChallenge = async (params: {
  targetType: PhoneOtpTargetType;
  targetId: string;
  userId: string;
  phoneNumber: string;
}): Promise<
  | {
      success: true;
      otp: string;
      recordId: string;
      expiresAt: Date;
      resendAvailableAt: Date;
      expirySeconds: number;
      cooldownSeconds: number;
      maxAttempts: number;
      normalizedPhone: string;
    }
  | {
      success: false;
      status: 400 | 429;
      code: PhoneOtpSendErrorCode;
      error: string;
      retryAfterSeconds?: number;
    }
> => {
  const phoneCheck = validatePhoneE164(params.phoneNumber);
  if (!phoneCheck.valid) {
    return {
      success: false,
      status: 400,
      code: 'INVALID_PHONE',
      error: phoneCheck.error,
    };
  }

  const expirySeconds = env.OTP_EXPIRY_SECONDS;
  const cooldownSeconds = env.OTP_RESEND_COOLDOWN_SECONDS;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Temporary lockout check after max failed attempts on this exact target & number
    const lockRes = await client.query<{ locked_until: Date }>(
      `SELECT locked_until
       FROM phone_otp_verifications
       WHERE target_type = $1 AND target_id = $2 AND phone_number = $3
         AND locked_until IS NOT NULL AND locked_until > NOW()
       ORDER BY locked_until DESC
       LIMIT 1`,
      [params.targetType, params.targetId, phoneCheck.normalized]
    );

    if (lockRes.rows.length > 0) {
      const until = new Date(lockRes.rows[0].locked_until).getTime();
      const waitSec = Math.max(1, Math.ceil((until - Date.now()) / 1000));
      await client.query('ROLLBACK');
      return {
        success: false,
        status: 429,
        code: 'OTP_LOCKED',
        retryAfterSeconds: waitSec,
        error: `Too many incorrect OTP attempts. Try requesting a new code after ${waitSec}s.`,
      };
    }

    // 2. Per-target & number resend cooldown enforcement
    const cooldownRes = await client.query<{ resend_available_at: Date }>(
      `SELECT resend_available_at
       FROM phone_otp_verifications
       WHERE target_type = $1 AND target_id = $2 AND phone_number = $3
         AND consumed_at IS NULL AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1`,
      [params.targetType, params.targetId, phoneCheck.normalized]
    );

    if (cooldownRes.rows.length > 0) {
      const avail = new Date(cooldownRes.rows[0].resend_available_at).getTime();
      if (Date.now() < avail) {
        const waitSec = Math.max(1, Math.ceil((avail - Date.now()) / 1000));
        await client.query('ROLLBACK');
        return {
          success: false,
          status: 429,
          code: 'OTP_RESEND_COOLDOWN',
          retryAfterSeconds: waitSec,
          error: `Please wait ${waitSec}s before requesting another SMS verification code.`,
        };
      }
    }

    // 3. System-wide per-destination phone number SMS bombing protection
    const phoneRateRes = await client.query<{ recent_count: string; oldest_at: Date | null }>(
      `SELECT COUNT(id)::int AS recent_count, MIN(created_at) AS oldest_at
       FROM phone_otp_verifications
       WHERE phone_number = $1
         AND created_at > NOW() - make_interval(mins => $2)`,
      [phoneCheck.normalized, PER_PHONE_WINDOW_MINUTES]
    );
    const recentForNumber = Number(phoneRateRes.rows[0]?.recent_count ?? 0);
    if (recentForNumber >= PER_PHONE_MAX_REQUESTS) {
      const oldestMs = phoneRateRes.rows[0]?.oldest_at
        ? new Date(phoneRateRes.rows[0].oldest_at).getTime()
        : Date.now();
      const waitSec = Math.max(
        30,
        Math.ceil((oldestMs + PER_PHONE_WINDOW_MINUTES * 60 * 1000 - Date.now()) / 1000)
      );
      await client.query('ROLLBACK');
      return {
        success: false,
        status: 429,
        code: 'OTP_PHONE_RATE_LIMIT',
        retryAfterSeconds: waitSec,
        error: `Too many OTP requests sent to this mobile number recently. Try again after ${Math.ceil(
          waitSec / 60
        )} minute(s).`,
      };
    }

    // 4. Per-user rate limit across all destinations
    const userRateRes = await client.query<{ recent_count: string; oldest_at: Date | null }>(
      `SELECT COUNT(id)::int AS recent_count, MIN(created_at) AS oldest_at
       FROM phone_otp_verifications
       WHERE user_id = $1
         AND created_at > NOW() - make_interval(mins => $2)`,
      [params.userId, PER_USER_WINDOW_MINUTES]
    );
    const recentForUser = Number(userRateRes.rows[0]?.recent_count ?? 0);
    if (recentForUser >= PER_USER_MAX_REQUESTS) {
      const oldestMs = userRateRes.rows[0]?.oldest_at
        ? new Date(userRateRes.rows[0].oldest_at).getTime()
        : Date.now();
      const waitSec = Math.max(
        30,
        Math.ceil((oldestMs + PER_USER_WINDOW_MINUTES * 60 * 1000 - Date.now()) / 1000)
      );
      await client.query('ROLLBACK');
      return {
        success: false,
        status: 429,
        code: 'OTP_USER_RATE_LIMIT',
        retryAfterSeconds: waitSec,
        error: `Too many mobile OTP requests from your account recently. Try again after ${Math.ceil(
          waitSec / 60
        )} minute(s).`,
      };
    }

    // Invalidate all previous unconsumed challenges for this target
    await client.query(
      `UPDATE phone_otp_verifications
       SET consumed_at = NOW()
       WHERE target_type = $1 AND target_id = $2 AND consumed_at IS NULL`,
      [params.targetType, params.targetId]
    );

    const otp = generatePhoneOtp();
    const otpHash = hashPhoneOtp(params.targetType, params.targetId, otp);

    const ins = await client.query<{ id: string; expires_at: Date; resend_available_at: Date }>(
      `INSERT INTO phone_otp_verifications (
         target_type, target_id, user_id, phone_number, otp_hash,
         max_attempts, expires_at, resend_available_at
       )
       VALUES (
         $1, $2, $3, $4, $5,
         $6, NOW() + make_interval(secs => $7), NOW() + make_interval(secs => $8)
       )
       RETURNING id, expires_at, resend_available_at`,
      [
        params.targetType,
        params.targetId,
        params.userId,
        phoneCheck.normalized,
        otpHash,
        PHONE_OTP_MAX_ATTEMPTS,
        expirySeconds,
        cooldownSeconds,
      ]
    );

    await client.query('COMMIT');
    return {
      success: true,
      otp,
      recordId: ins.rows[0].id,
      expiresAt: ins.rows[0].expires_at,
      resendAvailableAt: ins.rows[0].resend_available_at,
      expirySeconds,
      cooldownSeconds,
      maxAttempts: PHONE_OTP_MAX_ATTEMPTS,
      normalizedPhone: phoneCheck.normalized,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const deletePhoneOtpById = async (recordId: string): Promise<void> => {
  await pool.query(`DELETE FROM phone_otp_verifications WHERE id = $1`, [recordId]);
};

export const verifyPhoneOtpChallenge = async (params: {
  targetType: PhoneOtpTargetType;
  targetId: string;
  userId: string;
  phoneNumber: string;
  otp: string;
}): Promise<VerifyPhoneOtpResult> => {
  const phoneCheck = validatePhoneE164(params.phoneNumber);
  if (!phoneCheck.valid) {
    return { valid: false, status: 400, code: 'INVALID_PHONE', error: phoneCheck.error };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Lock active/most-recent challenge for exact target & phone number
    const res = await client.query<{
      id: string;
      phone_number: string;
      otp_hash: string;
      attempts: number;
      max_attempts: number;
      expires_at: Date;
      consumed_at: Date | null;
      locked_until: Date | null;
    }>(
      `SELECT id, phone_number, otp_hash, attempts, max_attempts, expires_at, consumed_at, locked_until
       FROM phone_otp_verifications
       WHERE target_type = $1 AND target_id = $2 AND user_id = $3 AND phone_number = $4
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [params.targetType, params.targetId, params.userId, phoneCheck.normalized]
    );

    if (res.rows.length === 0) {
      // Distinguish phone-changed mismatch vs never requested / wrong user
      const otherPhone = await client.query<{ id: string }>(
        `SELECT id FROM phone_otp_verifications
         WHERE target_type = $1 AND target_id = $2 AND user_id = $3 AND consumed_at IS NULL
         LIMIT 1`,
        [params.targetType, params.targetId, params.userId]
      );
      await client.query('ROLLBACK');
      if (otherPhone.rows.length > 0) {
        return {
          valid: false,
          status: 400,
          code: 'PHONE_MISMATCH',
          error: 'Mobile number changed since the last OTP was sent. Request a fresh SMS OTP.',
        };
      }
      return {
        valid: false,
        status: 400,
        code: 'OTP_NOT_FOUND',
        error: 'No active SMS OTP found. Click Send SMS OTP to receive a code.',
      };
    }

    const row = res.rows[0];

    // Enforce temporary lockout cooldown if still active
    if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
      const waitSec = Math.max(
        1,
        Math.ceil((new Date(row.locked_until).getTime() - Date.now()) / 1000)
      );
      await client.query('ROLLBACK');
      return {
        valid: false,
        status: 429,
        code: 'OTP_ATTEMPTS_EXHAUSTED',
        attemptsRemaining: 0,
        maxAttempts: row.max_attempts,
        retryAfterSeconds: waitSec,
        error: `Too many incorrect OTP attempts. Temporary verification cooldown active for ${waitSec}s.`,
      };
    }

    if (row.consumed_at !== null) {
      await client.query('ROLLBACK');
      if (row.attempts >= row.max_attempts) {
        return {
          valid: false,
          status: 400,
          code: 'OTP_ATTEMPTS_EXHAUSTED',
          attemptsRemaining: 0,
          maxAttempts: row.max_attempts,
          retryAfterSeconds: 0,
          error: 'Maximum OTP attempts reached for the previous code. Request a fresh SMS OTP.',
        };
      }
      return {
        valid: false,
        status: 400,
        code: 'OTP_NOT_FOUND',
        error: 'Verification code is no longer active. Request a new SMS OTP.',
      };
    }

    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await client.query(`UPDATE phone_otp_verifications SET consumed_at = NOW() WHERE id = $1`, [
        row.id,
      ]);
      await client.query('COMMIT');
      return {
        valid: false,
        status: 400,
        code: 'OTP_EXPIRED',
        attemptsRemaining: 0,
        maxAttempts: row.max_attempts,
        error: 'OTP expired. Please request a fresh SMS OTP.',
      };
    }

    const expected = hashPhoneOtp(params.targetType, params.targetId, params.otp);
    const match =
      expected.length === row.otp_hash.length &&
      crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(row.otp_hash, 'utf8'));

    if (!match) {
      const nextAttempts = row.attempts + 1;
      const remaining = Math.max(0, row.max_attempts - nextAttempts);
      const lockoutSec = env.OTP_LOCKOUT_SECONDS;

      if (remaining === 0) {
        await client.query(
          `UPDATE phone_otp_verifications
           SET attempts = $1,
               consumed_at = NOW(),
               locked_until = NOW() + make_interval(secs => $2)
           WHERE id = $3`,
          [nextAttempts, lockoutSec, row.id]
        );
        await client.query('COMMIT');
        return {
          valid: false,
          status: 429,
          code: 'OTP_ATTEMPTS_EXHAUSTED',
          attemptsRemaining: 0,
          maxAttempts: row.max_attempts,
          retryAfterSeconds: lockoutSec,
          error: `Maximum attempts reached. Temporary verification cooldown for ${lockoutSec}s before requesting a new OTP.`,
        };
      }

      // Challenge stays unconsumed while attempts remain so user can retry immediately
      await client.query(`UPDATE phone_otp_verifications SET attempts = $1 WHERE id = $2`, [
        nextAttempts,
        row.id,
      ]);
      await client.query('COMMIT');
      return {
        valid: false,
        status: 400,
        code: 'OTP_INCORRECT',
        attemptsRemaining: remaining,
        maxAttempts: row.max_attempts,
        error: `Incorrect OTP. Please try again (${remaining} attempt${
          remaining === 1 ? '' : 's'
        } remaining).`,
      };
    }

    await client.query(`UPDATE phone_otp_verifications SET consumed_at = NOW() WHERE id = $1`, [
      row.id,
    ]);
    await client.query('COMMIT');
    return { valid: true, normalizedPhone: phoneCheck.normalized };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

import crypto from 'crypto';
import { pool } from '../config/database';
import { env } from '../config/env';
import { recordUserActivity } from './workspace.model';

export const CONTACT_OTP_EXPIRY_MINUTES = 10;
export const CONTACT_OTP_COOLDOWN_SECONDS = 60;
export const CONTACT_OTP_MAX_ATTEMPTS = 5;
export const INVITATION_EXPIRY_HOURS = 48;

export const generateContactOtp = (): string =>
  crypto.randomInt(0, 1000000).toString().padStart(6, '0');

export const hashContactOtp = (contactId: string, email: string, otp: string): string =>
  crypto
    .createHmac('sha256', env.OTP_SECRET)
    .update(`contact-otp:${contactId}:${email.toLowerCase().trim()}:${otp.trim()}`)
    .digest('hex');

const verifyContactOtpHash = (
  contactId: string,
  email: string,
  candidateOtp: string,
  storedHash: string
): boolean => {
  const candidateHash = hashContactOtp(contactId, email, candidateOtp);
  const bufA = Buffer.from(candidateHash, 'hex');
  const bufB = Buffer.from(storedHash, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

export const generateInvitationToken = (): string => crypto.randomBytes(32).toString('hex');

export const hashInvitationToken = (token: string): string =>
  crypto
    .createHmac('sha256', env.OTP_SECRET)
    .update(`contact-invite:${token.trim()}`)
    .digest('hex');

// -----------------------------------------------------------------
// Contact Email OTP Verification Lifecycle
// -----------------------------------------------------------------

export const createContactEmailOtp = async (params: {
  userId: string;
  contactId: string;
  email: string;
}): Promise<
  | { success: true; otpId: string; otp: string; expiresAt: Date }
  | { success: false; cooldownRemaining: number; error: string }
> => {
  const normalizedEmail = params.email.toLowerCase().trim();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Enforce cooldown based on latest active unconsumed OTP for this contact
    const cooldownRes = await client.query<{ resend_available_at: Date }>(
      `SELECT resend_available_at
       FROM contact_email_verifications
       WHERE contact_id = $1 AND user_id = $2 AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1`,
      [params.contactId, params.userId]
    );

    if (cooldownRes.rows.length > 0) {
      const availableMs = new Date(cooldownRes.rows[0].resend_available_at).getTime();
      const diffSec = Math.ceil((availableMs - Date.now()) / 1000);
      if (diffSec > 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          cooldownRemaining: diffSec,
          error: `Please wait ${diffSec} seconds before requesting another verification code.`,
        };
      }
    }

    // Invalidate previous unconsumed OTPs for this contact
    await client.query(
      `UPDATE contact_email_verifications
       SET consumed_at = NOW()
       WHERE contact_id = $1 AND consumed_at IS NULL`,
      [params.contactId]
    );

    const otp = generateContactOtp();
    const otpHash = hashContactOtp(params.contactId, normalizedEmail, otp);
    const expiresAt = new Date(Date.now() + CONTACT_OTP_EXPIRY_MINUTES * 60 * 1000);
    const resendAvailableAt = new Date(Date.now() + CONTACT_OTP_COOLDOWN_SECONDS * 1000);

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO contact_email_verifications (
         contact_id, user_id, email, otp_hash, attempts, max_attempts, expires_at, resend_available_at
       )
       VALUES ($1, $2, $3, $4, 0, $5, $6, $7)
       RETURNING id`,
      [
        params.contactId,
        params.userId,
        normalizedEmail,
        otpHash,
        CONTACT_OTP_MAX_ATTEMPTS,
        expiresAt,
        resendAvailableAt,
      ]
    );

    await client.query('COMMIT');
    return { success: true, otpId: inserted.rows[0].id, otp, expiresAt };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const deleteContactOtpById = async (otpId: string): Promise<void> => {
  await pool.query(`DELETE FROM contact_email_verifications WHERE id = $1 AND consumed_at IS NULL`, [
    otpId,
  ]);
};

export type VerifyContactOtpResult =
  | { success: true }
  | {
      success: false;
      code: 'NO_ACTIVE_OTP' | 'EXPIRED' | 'MAX_ATTEMPTS_EXCEEDED' | 'INVALID_OTP';
      attemptsRemaining?: number;
      error: string;
    };

export const verifyContactEmailOtp = async (params: {
  userId: string;
  contactId: string;
  email: string;
  otp: string;
}): Promise<VerifyContactOtpResult> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const res = await client.query<{
      id: string;
      email: string;
      otp_hash: string;
      attempts: number;
      max_attempts: number;
      expires_at: Date;
    }>(
      `SELECT id, email, otp_hash, attempts, max_attempts, expires_at
       FROM contact_email_verifications
       WHERE contact_id = $1 AND user_id = $2 AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [params.contactId, params.userId]
    );

    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'NO_ACTIVE_OTP',
        error: 'No active verification code found. Please send a verification code first.',
      };
    }

    const row = res.rows[0];
    if (new Date() > new Date(row.expires_at)) {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'EXPIRED',
        error: 'Verification code has expired. Please send a new code.',
      };
    }

    if (row.attempts >= row.max_attempts) {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'MAX_ATTEMPTS_EXCEEDED',
        attemptsRemaining: 0,
        error: 'Maximum verification attempts exceeded. Please request a new code.',
      };
    }

    const matched = verifyContactOtpHash(params.contactId, row.email, params.otp, row.otp_hash);
    if (!matched) {
      const nextAttempts = row.attempts + 1;
      await client.query(
        `UPDATE contact_email_verifications SET attempts = $1 WHERE id = $2`,
        [nextAttempts, row.id]
      );
      await client.query('COMMIT');
      const remaining = Math.max(0, row.max_attempts - nextAttempts);
      return {
        success: false,
        code: remaining === 0 ? 'MAX_ATTEMPTS_EXCEEDED' : 'INVALID_OTP',
        attemptsRemaining: remaining,
        error:
          remaining === 0
            ? 'Maximum verification attempts exceeded. Please request a new code.'
            : `Incorrect verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
      };
    }

    // Consume OTP and mark contact email verified
    await client.query(`UPDATE contact_email_verifications SET consumed_at = NOW() WHERE id = $1`, [
      row.id,
    ]);

    await client.query(
      `UPDATE trusted_contacts
       SET email_verified = TRUE,
           email_verified_at = NOW(),
           verification_status = 'VERIFIED',
           updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [params.contactId, params.userId]
    );

    await client.query('COMMIT');
    return { success: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// -----------------------------------------------------------------
// Invitation Token & Consent Lifecycle
// -----------------------------------------------------------------

export const createContactInvitation = async (params: {
  userId: string;
  contactId: string;
  email: string;
}): Promise<{ invitationId: string; rawToken: string; expiresAt: Date }> => {
  const normalizedEmail = params.email.toLowerCase().trim();
  const rawToken = generateInvitationToken();
  const tokenHash = hashInvitationToken(rawToken);
  const expiresAt = new Date(Date.now() + INVITATION_EXPIRY_HOURS * 60 * 60 * 1000);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Invalidate any previous unresponded invitations for this contact
    await client.query(
      `UPDATE contact_invitations
       SET responded_at = NOW()
       WHERE contact_id = $1 AND responded_at IS NULL`,
      [params.contactId]
    );

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO contact_invitations (contact_id, user_id, email, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [params.contactId, params.userId, normalizedEmail, tokenHash, expiresAt]
    );

    await client.query(
      `UPDATE trusted_contacts
       SET invitation_status = 'PENDING',
           consent_responded_at = NULL,
           updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [params.contactId, params.userId]
    );

    await client.query('COMMIT');
    return { invitationId: inserted.rows[0].id, rawToken, expiresAt };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const rollbackContactInvitation = async (params: {
  invitationId: string;
  contactId: string;
  previousInvitationStatus: string;
}): Promise<void> => {
  await pool.query(`DELETE FROM contact_invitations WHERE id = $1`, [params.invitationId]);
  await pool.query(
    `UPDATE trusted_contacts SET invitation_status = $1, updated_at = NOW() WHERE id = $2`,
    [params.previousInvitationStatus, params.contactId]
  );
};

export interface InvitationPreviewResult {
  valid: boolean;
  status: 'VALID' | 'EXPIRED' | 'ALREADY_RESPONDED' | 'INVALID';
  message?: string;
  invitation?: {
    inviterName: string;
    contactName: string;
    relationship: string | null;
    permissions: {
      canReceiveSos: boolean;
      canViewJourney: boolean;
      canViewLocation: boolean;
    };
    expiresAt: string;
  };
}

export const getContactInvitationPreview = async (
  rawToken: string
): Promise<InvitationPreviewResult> => {
  const trimmed = rawToken.trim();
  if (trimmed.length < 32) {
    return { valid: false, status: 'INVALID', message: 'Invalid invitation link.' };
  }

  const tokenHash = hashInvitationToken(trimmed);
  const res = await pool.query<{
    expires_at: Date;
    responded_at: Date | null;
    decision: string | null;
    contact_name: string;
    relationship: string | null;
    can_receive_sos: boolean;
    can_view_journey: boolean;
    can_view_location: boolean;
    inviter_name: string;
  }>(
    `SELECT ci.expires_at, ci.responded_at, ci.decision,
            tc.contact_name, tc.relationship,
            tc.can_receive_sos, tc.can_view_journey, tc.can_view_location,
            u.full_name AS inviter_name
     FROM contact_invitations ci
     JOIN trusted_contacts tc ON tc.id = ci.contact_id
     JOIN users u ON u.id = ci.user_id
     WHERE ci.token_hash = $1
     LIMIT 1`,
    [tokenHash]
  );

  if (res.rows.length === 0) {
    return {
      valid: false,
      status: 'INVALID',
      message: 'This trusted contact invitation link is invalid or was withdrawn.',
    };
  }

  const row = res.rows[0];
  if (row.responded_at !== null) {
    return {
      valid: false,
      status: 'ALREADY_RESPONDED',
      message: row.decision
        ? `You already ${row.decision.toLowerCase()} this invitation.`
        : 'This invitation link is no longer active because a newer link or edit superseded it.',
    };
  }

  if (new Date() > new Date(row.expires_at)) {
    return {
      valid: false,
      status: 'EXPIRED',
      message: 'This invitation link has expired. Ask the account holder to send a fresh invitation.',
    };
  }

  return {
    valid: true,
    status: 'VALID',
    invitation: {
      inviterName: row.inviter_name,
      contactName: row.contact_name,
      relationship: row.relationship,
      permissions: {
        canReceiveSos: Boolean(row.can_receive_sos),
        canViewJourney: Boolean(row.can_view_journey),
        canViewLocation: Boolean(row.can_view_location),
      },
      expiresAt: new Date(row.expires_at).toISOString(),
    },
  };
};

export const respondToContactInvitation = async (
  rawToken: string,
  decision: 'ACCEPTED' | 'DECLINED'
): Promise<
  | { success: true; decision: 'ACCEPTED' | 'DECLINED'; inviterName: string; contactName: string }
  | { success: false; message: string }
> => {
  const trimmed = rawToken.trim();
  if (trimmed.length < 32) {
    return { success: false, message: 'Invalid invitation token.' };
  }

  const tokenHash = hashInvitationToken(trimmed);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const res = await client.query<{
      id: string;
      contact_id: string;
      user_id: string;
      expires_at: Date;
      responded_at: Date | null;
      contact_name: string;
      inviter_name: string;
    }>(
      `SELECT ci.id, ci.contact_id, ci.user_id, ci.expires_at, ci.responded_at,
              tc.contact_name, u.full_name AS inviter_name
       FROM contact_invitations ci
       JOIN trusted_contacts tc ON tc.id = ci.contact_id
       JOIN users u ON u.id = ci.user_id
       WHERE ci.token_hash = $1
       LIMIT 1
       FOR UPDATE OF ci`,
      [tokenHash]
    );

    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, message: 'This invitation link is invalid or was removed.' };
    }

    const row = res.rows[0];
    if (row.responded_at !== null) {
      await client.query('ROLLBACK');
      return { success: false, message: 'This invitation link has already been used.' };
    }

    if (new Date() > new Date(row.expires_at)) {
      await client.query(
        `UPDATE trusted_contacts SET invitation_status = 'EXPIRED', updated_at = NOW() WHERE id = $1`,
        [row.contact_id]
      );
      await client.query('COMMIT');
      return {
        success: false,
        message: 'This invitation link has expired. Please ask for a new invitation.',
      };
    }

    await client.query(
      `UPDATE contact_invitations
       SET responded_at = NOW(), decision = $1
       WHERE id = $2`,
      [decision, row.id]
    );

    // Accepting proves inbox ownership of the invited email too if not already marked
    await client.query(
      `UPDATE trusted_contacts
       SET invitation_status = $1,
           consent_responded_at = NOW(),
           updated_at = NOW()
       WHERE id = $2`,
      [decision, row.contact_id]
    );

    await client.query('COMMIT');

    await recordUserActivity({
      userId: row.user_id,
      category: 'CONTACT',
      title: `Trusted contact invitation ${decision.toLowerCase()}`,
      detail: `${row.contact_name} ${decision === 'ACCEPTED' ? 'accepted' : 'declined'} your invitation`,
    });

    return {
      success: true,
      decision,
      inviterName: row.inviter_name,
      contactName: row.contact_name,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  findUserById,
  markUserPhoneVerified,
  setUserPhoneSmsConsent,
  updateUserProfile,
  toSafeUser,
} from '../models/user.model';
import {
  buildAvatarEtag,
  deleteUserAvatar,
  getUserAvatarByUserId,
  saveUserAvatar,
} from '../models/avatar.model';
import {
  createPhoneOtpChallenge,
  deletePhoneOtpById,
  verifyPhoneOtpChallenge,
} from '../models/phoneVerification.model';
import {
  getSmsProviderStatus,
  maskPhoneNumber,
  sendVerificationSmsOtp,
  validatePhoneE164,
} from '../services/sms.service';
import { recordUserActivity } from '../models/workspace.model';
import { detectImageMimeFromBuffer } from '../middlewares/upload.middleware';

const logProfileActivitySafe = async (
  userId: string,
  title: string,
  detail: string
): Promise<void> => {
  try {
    await recordUserActivity({ userId, category: 'ACCOUNT', title, detail });
  } catch {
    // Non-blocking audit log write
  }
};

// -----------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------

const updateProfileSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, 'Full name must be at least 2 characters')
    .max(100, 'Full name must not exceed 100 characters')
    .optional(),
  phoneNumber: z
    .string()
    .trim()
    .nullable()
    .optional(),
  bio: z
    .string()
    .trim()
    .max(500, 'Bio must not exceed 500 characters')
    .nullable()
    .optional(),
});

// -----------------------------------------------------------------
// GET /api/profile/me
// -----------------------------------------------------------------

export const getProfile = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const user = await findUserById(userId);

    if (!user) {
      res.status(404).json({
        status: 'error',
        error: 'User profile not found.',
      });
      return;
    }

    res.status(200).json({
      status: 'ok',
      user: toSafeUser(user),
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// PATCH /api/profile/me
// -----------------------------------------------------------------

export const updateProfile = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;

    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        status: 'error',
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message,
        })),
      });
      return;
    }

    let normalizedPhone: string | null | undefined = parsed.data.phoneNumber;
    if (typeof parsed.data.phoneNumber === 'string' && parsed.data.phoneNumber.trim().length > 0) {
      const check = validatePhoneE164(parsed.data.phoneNumber);
      if (!check.valid) {
        res.status(400).json({ status: 'error', error: check.error });
        return;
      }
      normalizedPhone = check.normalized;
    } else if (parsed.data.phoneNumber === '') {
      normalizedPhone = null;
    }

    // Explicitly update only validated profile fields.
    // Role, email, and verification states are never accepted.
    const updatedUser = await updateUserProfile(userId, {
      fullName: parsed.data.fullName,
      phoneNumber: normalizedPhone,
      bio: parsed.data.bio,
    });

    if (!updatedUser) {
      res.status(404).json({
        status: 'error',
        error: 'User profile not found.',
      });
      return;
    }

    await logProfileActivitySafe(userId, 'Profile details updated', updatedUser.full_name);

    res.status(200).json({
      status: 'ok',
      message: 'Profile updated successfully.',
      user: toSafeUser(updatedUser),
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// GET /api/profile/avatars/:userId
// -----------------------------------------------------------------

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const matchesIfNoneMatch = (headerValue: string | string[] | undefined, etag: string): boolean => {
  if (!headerValue) return false;
  const raw = Array.isArray(headerValue) ? headerValue.join(',') : headerValue;
  return raw
    .split(',')
    .map((part) => part.trim())
    .some((candidate) => candidate === '*' || candidate === etag || candidate === `W/${etag}`);
};

export const getUserAvatar = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const requesterId = (req as any).userId as string;
    const targetUserId = req.params.userId;

    if (!UUID_REGEX.test(targetUserId)) {
      res.status(400).json({
        status: 'error',
        error: 'Invalid user ID format.',
      });
      return;
    }

    if (targetUserId !== requesterId) {
      const requester = await findUserById(requesterId);
      if (!requester || requester.role !== 'ADMIN') {
        res.status(403).json({
          status: 'error',
          error: 'You are not authorized to access this profile avatar.',
        });
        return;
      }
    }

    const avatar = await getUserAvatarByUserId(targetUserId);
    if (!avatar) {
      res.status(404).json({
        status: 'error',
        error: 'Profile avatar not found.',
      });
      return;
    }

    const etag = buildAvatarEtag(avatar.user_id, avatar.updated_at, avatar.size_bytes);
    const hasVersionToken = typeof req.query.v === 'string' && req.query.v.trim().length > 0;
    const cacheControl = hasVersionToken
      ? 'private, max-age=31536000, immutable'
      : 'private, max-age=300, must-revalidate';

    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', new Date(avatar.updated_at).toUTCString());
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
      res.status(304).end();
      return;
    }

    res.setHeader('Content-Type', avatar.mime_type);
    res.setHeader('Content-Length', String(avatar.data.length));
    res.status(200).send(avatar.data);
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/profile/me/photo
// -----------------------------------------------------------------

export const uploadPhoto = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;

    if (!req.file || !req.file.buffer) {
      res.status(400).json({
        status: 'error',
        error: 'No image file uploaded. Please upload a JPEG, PNG, or WebP image.',
      });
      return;
    }

    const mimeType =
      ((req as any).validatedAvatarMime as string | undefined) ||
      detectImageMimeFromBuffer(req.file.buffer);
    if (!mimeType) {
      res.status(400).json({
        status: 'error',
        error: 'Invalid file content. The uploaded file does not match genuine JPEG, PNG, or WebP image data.',
      });
      return;
    }

    const saved = await saveUserAvatar({
      userId,
      mimeType,
      data: req.file.buffer,
    });

    if (!saved) {
      res.status(404).json({
        status: 'error',
        error: 'User profile not found.',
      });
      return;
    }

    await logProfileActivitySafe(userId, 'Profile photo uploaded', 'Avatar image stored in database');

    res.status(200).json({
      status: 'ok',
      message: 'Profile photo uploaded successfully.',
      user: toSafeUser(saved.user),
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// DELETE /api/profile/me/photo
// -----------------------------------------------------------------

export const deletePhoto = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const updatedUser = await deleteUserAvatar(userId);

    if (!updatedUser) {
      res.status(404).json({
        status: 'error',
        error: 'User profile not found.',
      });
      return;
    }

    await logProfileActivitySafe(userId, 'Profile photo removed', 'Avatar cleared');

    res.status(200).json({
      status: 'ok',
      message: 'Profile photo removed.',
      user: toSafeUser(updatedUser),
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// Mobile Number OTP Verification & Removal
// -----------------------------------------------------------------

const sendUserPhoneOtpSchema = z.object({
  consentGranted: z.literal(true, {
    errorMap: () => ({
      message: 'Explicit SMS verification consent is required before sending an OTP.',
    }),
  }),
});

const verifyUserPhoneOtpSchema = z.object({
  otp: z.string().trim().regex(/^\d{6}$/, 'Verification code must be 6 digits'),
});

const phoneConsentSchema = z.object({
  consent: z.boolean(),
});

export const postSendProfilePhoneOtp = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = sendUserPhoneOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        status: 'error',
        error: parsed.error.issues[0]?.message || 'Explicit SMS consent is required.',
      });
      return;
    }

    const smsStatus = getSmsProviderStatus('OTP');
    if (!smsStatus.configured) {
      res.status(503).json({
        status: 'error',
        code: 'SMS_PROVIDER_UNCONFIGURED',
        error: smsStatus.reason,
        missingFields: smsStatus.missingFields,
      });
      return;
    }

    const user = await findUserById(userId);
    if (!user) {
      res.status(404).json({ status: 'error', error: 'User profile not found.' });
      return;
    }
    if (!user.phone_number) {
      res.status(400).json({
        status: 'error',
        error: 'Save a valid E.164 mobile number to your profile before verifying via SMS OTP.',
      });
      return;
    }

    const challenge = await createPhoneOtpChallenge({
      targetType: 'USER',
      targetId: userId,
      userId,
      phoneNumber: user.phone_number,
    });
    if (!challenge.success) {
      res.status(challenge.status).json({
        status: 'error',
        code: challenge.code,
        error: challenge.error,
        retryAfterSeconds: challenge.retryAfterSeconds ?? null,
      });
      return;
    }

    const smsRes = await sendVerificationSmsOtp({
      toPhone: challenge.normalizedPhone,
      otp: challenge.otp,
      recipientName: user.full_name,
    });
    if (!smsRes.success) {
      await deletePhoneOtpById(challenge.recordId);
      res.status(smsRes.unconfigured ? 503 : 502).json({
        status: 'error',
        code: smsRes.unconfigured ? 'SMS_PROVIDER_UNCONFIGURED' : 'SMS_GATEWAY_REJECTED',
        error: smsRes.error || 'Failed to send SMS verification OTP.',
      });
      return;
    }

    await logProfileActivitySafe(
      userId,
      'Sent mobile OTP verification',
      challenge.normalizedPhone
    );

    res.status(200).json({
      status: 'ok',
      message: `Verification OTP sent to ${maskPhoneNumber(
        challenge.normalizedPhone
      )} via ${smsStatus.provider.toUpperCase()}.`,
      destinationPhone: challenge.normalizedPhone,
      maskedPhone: maskPhoneNumber(challenge.normalizedPhone),
      cooldownSeconds: challenge.cooldownSeconds,
      expiresInSeconds: challenge.expirySeconds,
      maxAttempts: challenge.maxAttempts,
      resendAvailableAt: challenge.resendAvailableAt.toISOString(),
      expiresAt: challenge.expiresAt.toISOString(),
    });
  } catch (err) {
    next(err);
  }
};

export const postVerifyProfilePhoneOtp = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = verifyUserPhoneOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        status: 'error',
        error: parsed.error.issues[0]?.message || 'Enter a valid 6-digit OTP.',
      });
      return;
    }

    const user = await findUserById(userId);
    if (!user || !user.phone_number) {
      res.status(400).json({ status: 'error', error: 'No mobile number configured on profile.' });
      return;
    }

    const verifyRes = await verifyPhoneOtpChallenge({
      targetType: 'USER',
      targetId: userId,
      userId,
      phoneNumber: user.phone_number,
      otp: parsed.data.otp,
    });
    if (!verifyRes.valid) {
      res.status(verifyRes.status).json({
        status: 'error',
        code: verifyRes.code,
        error: verifyRes.error,
        attemptsRemaining: verifyRes.attemptsRemaining ?? null,
        maxAttempts: verifyRes.maxAttempts ?? null,
        retryAfterSeconds: verifyRes.retryAfterSeconds ?? null,
      });
      return;
    }

    const updated = await markUserPhoneVerified(userId, verifyRes.normalizedPhone, true);
    await logProfileActivitySafe(userId, 'Verified mobile number via OTP', verifyRes.normalizedPhone);

    res.status(200).json({
      status: 'ok',
      message: 'Mobile number verified successfully.',
      user: updated ? toSafeUser(updated) : null,
    });
  } catch (err) {
    next(err);
  }
};

export const patchProfilePhoneConsent = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = phoneConsentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ status: 'error', error: 'Provide consent boolean value.' });
      return;
    }

    const updated = await setUserPhoneSmsConsent(userId, parsed.data.consent);
    if (!updated) {
      res.status(404).json({ status: 'error', error: 'User profile not found.' });
      return;
    }
    res.status(200).json({ status: 'ok', user: toSafeUser(updated) });
  } catch (err) {
    next(err);
  }
};

export const deleteProfilePhone = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const updated = await updateUserProfile(userId, { phoneNumber: null });
    if (!updated) {
      res.status(404).json({ status: 'error', error: 'User profile not found.' });
      return;
    }
    await logProfileActivitySafe(userId, 'Removed profile mobile number', 'Verification & SMS consent cleared');
    res.status(200).json({
      status: 'ok',
      message: 'Mobile number removed and SMS consent cleared.',
      user: toSafeUser(updated),
    });
  } catch (err) {
    next(err);
  }
};

import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env, getAppBaseUrl } from '../config/env';
import {
  findUserByEmail,
  findUserById,
  createUser,
  incrementUserTokenVersion,
  recordSuccessfulLogin,
  toSafeUser,
} from '../models/user.model';
import {
  ActivityEventType,
  detectPlatformFromRequest,
  recordUserActivityEvent,
} from '../models/activity.model';
import {
  createVerificationOtp,
  verifyOtpAttempt,
  getUserVerificationStatus,
  checkResendCooldown,
  clearResendCooldown,
} from '../models/verification.model';
import {
  checkPasswordResetCooldown,
  createPasswordResetToken,
  deletePasswordResetById,
  consumePasswordResetToken,
} from '../models/passwordReset.model';
import {
  sendVerificationOtpEmail,
  sendPasswordResetEmail,
  validateRecipientDomain,
  buildEmailDeliveryStatusMeta,
  SendEmailResult,
} from '../services/email.service';
import {
  setSessionCookie,
  clearSessionCookie,
  ensureCsrfCookie,
} from '../middlewares/csrf.middleware';
import { extractAuthToken } from '../middlewares/auth.middleware';

// -----------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------

const passwordFieldSchema = z
  .string({ required_error: 'Password is required' })
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must not exceed 128 characters')
  .regex(/[A-Za-z]/, 'Password must contain at least one letter')
  .regex(/\d/, 'Password must contain at least one number');

const registerSchema = z.object({
  fullName: z
    .string({ required_error: 'Full name is required' })
    .trim()
    .min(2, 'Full name must be at least 2 characters')
    .max(100, 'Full name must not exceed 100 characters'),
  email: z
    .string({ required_error: 'Email is required' })
    .trim()
    .toLowerCase()
    .email('Must be a valid email address')
    .max(255),
  password: passwordFieldSchema,
  acceptedTerms: z.literal(true, {
    errorMap: () => ({
      message: 'You must accept the Privacy Policy and Terms of Service to create an account',
    }),
  }),
});

const loginSchema = z.object({
  email: z
    .string({ required_error: 'Email is required' })
    .trim()
    .toLowerCase()
    .email('Must be a valid email address'),
  password: z.string({ required_error: 'Password is required' }),
});

const verifyOtpSchema = z.object({
  email: z
    .string({ required_error: 'Email is required' })
    .trim()
    .toLowerCase()
    .email('Must be a valid email address'),
  otp: z
    .string({ required_error: 'Verification code is required' })
    .trim()
    .regex(/^\d{6}$/, 'Verification code must be exactly 6 digits'),
});

const resendOtpSchema = z.object({
  email: z
    .string({ required_error: 'Email is required' })
    .trim()
    .toLowerCase()
    .email('Must be a valid email address'),
});

const forgotPasswordSchema = z.object({
  email: z
    .string({ required_error: 'Email is required' })
    .trim()
    .toLowerCase()
    .email('Must be a valid email address')
    .max(255),
});

const resetPasswordSchema = z.object({
  token: z
    .string({ required_error: 'Recovery token is required' })
    .trim()
    .min(32, 'Invalid password recovery token')
    .max(256, 'Invalid password recovery token'),
  password: passwordFieldSchema,
});

// -----------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------

const BCRYPT_ROUNDS = 12;

/** Sign an HS256 JWT containing the user ID and current token_version. */
const signToken = (userId: string, tokenVersion: number): string =>
  jwt.sign({ sub: userId, tv: tokenVersion }, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: env.JWT_EXPIRES_IN as any,
  });

// -----------------------------------------------------------------
// POST /api/auth/register
// -----------------------------------------------------------------

export const register = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = registerSchema.safeParse(req.body);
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

    const { fullName, email, password } = parsed.data;
    const normalizedEmail = email.toLowerCase().trim();

    // Check for duplicate email
    const existing = await findUserByEmail(normalizedEmail);
    if (existing) {
      res.status(409).json({
        status: 'error',
        error: 'An account with this email address already exists',
      });
      return;
    }

    // Verify recipient email domain can actually receive mail before creating account
    const domainCheck = await validateRecipientDomain(normalizedEmail);
    if (!domainCheck.valid) {
      res.status(400).json({
        status: 'error',
        error: domainCheck.reason || 'Invalid email domain.',
        details: [{ field: 'email', message: domainCheck.reason || 'Invalid email domain.' }],
      });
      return;
    }

    // Hash password — never store plain text
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    // Create user (defaults to is_verified = FALSE in database schema)
    const newUser = await createUser({
      fullName,
      email: normalizedEmail,
      passwordHash,
      termsAcceptedAt: new Date(),
    });

    // Generate verification OTP session transactionally
    const otpSession = await createVerificationOtp(newUser.id, normalizedEmail);

    if (!otpSession.success || !otpSession.data) {
      // Account created, but initial code generation hit an unexpected state
      res.status(201).json({
        status: 'ok',
        message: 'Account created, but we could not generate a verification code at this moment. Please click Resend Code below.',
        requiresVerification: true,
        email: newUser.email,
        emailDeliveryFailed: true,
        retryAfter: 0,
      });
      return;
    }

    // Dispatch branded verification email via configured email provider
    const emailResult = await sendVerificationOtpEmail(
      normalizedEmail,
      otpSession.data.otp,
      newUser.full_name
    );

    if (!emailResult.success) {
      // Clear cooldown so the user is not forced to wait 60s when the initial email failed
      await clearResendCooldown(newUser.id, normalizedEmail);
      res.status(201).json(buildRegisterEmailResponse(newUser.email, emailResult));
      return;
    }

    // Success — NEVER return JWT token, OTP code, or OTP hash
    res.status(201).json(buildRegisterEmailResponse(newUser.email, emailResult));
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/auth/login
// -----------------------------------------------------------------

export const buildRegisterEmailResponse = (
  email: string,
  emailResult: SendEmailResult
) => {
  const emailStatus = buildEmailDeliveryStatusMeta(emailResult);
  if (!emailResult.success) {
    return {
      status: 'ok' as const,
      message: `Account created, but the verification email could not be accepted for delivery: ${emailResult.error || 'Delivery failed.'}`,
      requiresVerification: true,
      email,
      emailDeliveryFailed: true,
      emailDeliveryError: emailResult.error,
      errorCode: emailResult.errorCode,
      ...emailStatus,
      retryAfter: 0,
    };
  }

  return {
    status: 'ok' as const,
    message:
      'Registration successful. Your 6-digit verification code has been accepted by the email provider. Check your inbox and spam folder.',
    requiresVerification: true,
    email,
    ...emailStatus,
    retryAfter: 60,
  };
};

export const buildResendOtpResponse = (emailResult: SendEmailResult) => {
  const emailStatus = buildEmailDeliveryStatusMeta(emailResult);
  if (!emailResult.success) {
    return {
      status: 'error' as const,
      error:
        emailResult.error ||
        'Failed to submit the verification code to your email provider. Please try again shortly.',
      errorCode: emailResult.errorCode,
      ...emailStatus,
      retryAfter: 0,
    };
  }

  return {
    status: 'ok' as const,
    message:
      'If an unverified account exists for this email address, the verification code has been accepted by the email provider.',
    ...emailStatus,
    retryAfter: 60,
  };
};

export const login = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = loginSchema.safeParse(req.body);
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

    const { email, password } = parsed.data;
    const normalizedEmail = email.toLowerCase().trim();

    // Look up user
    const user = await findUserByEmail(normalizedEmail);

    // Use a constant-time comparison to prevent timing attacks.
    // Even if user not found, run bcrypt.compare against dummy hash.
    const dummyHash = '$2a$12$invalidhashusedtopreventiduserenumeration...............';
    const hashToCompare = user ? user.password_hash : dummyHash;
    const passwordMatch = await bcrypt.compare(password, hashToCompare);

    if (!user || !passwordMatch) {
      // Generic message — never reveal which field was wrong
      res.status(401).json({
        status: 'error',
        error: 'Invalid email or password',
      });
      return;
    }

    // Check account verification status
    const verificationStatus = await getUserVerificationStatus(user.id);
    if (!verificationStatus.isVerified) {
      const cooldown = await checkResendCooldown(normalizedEmail);
      // Block unverified accounts from logging in; NEVER issue a JWT
      res.status(403).json({
        status: 'error',
        error: 'Verify your email first.',
        requiresVerification: true,
        email: user.email,
        cooldownRemaining: cooldown.secondsRemaining,
      });
      return;
    }

    // Verified account — issue HS256 JWT into HttpOnly session cookie & ensure CSRF cookie
    const token = signToken(user.id, user.token_version);
    setSessionCookie(res, token);
    ensureCsrfCookie(req, res);

    // Record successful sign-in once per authenticated login request
    const loginSessionId = crypto.randomUUID();
    await recordSuccessfulLogin(user.id, 'PASSWORD', loginSessionId);
    await recordUserActivityEvent({
      userId: user.id,
      eventType: 'SIGN_IN',
      platform: detectPlatformFromRequest(req),
      sessionId: loginSessionId,
      details: 'Password sign-in',
    });

    res.status(200).json({
      status: 'ok',
      message: 'Login successful',
      user: toSafeUser(user),
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/auth/verify-otp
// -----------------------------------------------------------------

export const verifyOtp = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = verifyOtpSchema.safeParse(req.body);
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

    const { email, otp } = parsed.data;
    const normalizedEmail = email.toLowerCase().trim();

    // Call atomic verification model (checks expiry, lockout, row-locks, marks user verified)
    const result = await verifyOtpAttempt(normalizedEmail, otp);

    if (!result.success) {
      if (result.status === 'MAX_ATTEMPTS_EXCEEDED') {
        res.status(400).json({
          status: 'error',
          error: result.error || 'Maximum verification attempts exceeded. Please request a new code.',
          code: 'MAX_ATTEMPTS_EXCEEDED',
          attemptsRemaining: 0,
        });
        return;
      }

      if (result.status === 'EXPIRED') {
        res.status(400).json({
          status: 'error',
          error: result.error || 'The verification code has expired. Please request a new code.',
          code: 'EXPIRED',
        });
        return;
      }

      if (result.status === 'INVALID_OTP') {
        res.status(400).json({
          status: 'error',
          error: result.error || 'Incorrect verification code.',
          code: 'INVALID_OTP',
          attemptsRemaining: result.attemptsRemaining,
        });
        return;
      }

      // NO_ACTIVE_OTP or general invalid state
      res.status(400).json({
        status: 'error',
        error: result.error || 'No active verification code found for this email address. Please request a new code.',
        code: result.status,
      });
      return;
    }

    // Look up verified user to return safe representation
    const user = await findUserById(result.userId!);
    if (!user) {
      res.status(404).json({
        status: 'error',
        error: 'User account not found',
      });
      return;
    }

    // Successful verification: account is now verified.
    // User must explicitly sign in via POST /api/auth/login to obtain a session JWT.
    res.status(200).json({
      status: 'ok',
      verified: true,
      message: 'Email verified successfully. Please sign in with your email and password.',
      user: toSafeUser(user),
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/auth/resend-otp
// -----------------------------------------------------------------

export const resendOtp = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = resendOtpSchema.safeParse(req.body);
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

    const { email } = parsed.data;
    const normalizedEmail = email.toLowerCase().trim();

    // Validate recipient domain before attempting dispatch
    const domainCheck = await validateRecipientDomain(normalizedEmail);
    if (!domainCheck.valid) {
      res.status(400).json({
        status: 'error',
        error: domainCheck.reason || 'Invalid email domain.',
        retryAfter: 0,
      });
      return;
    }

    // Look up user
    const user = await findUserByEmail(normalizedEmail);

    // If account does not exist, return generic response to prevent account enumeration
    if (!user) {
      res.status(200).json({
        status: 'ok',
        message: 'If an unverified account exists for this email address, a verification code has been sent.',
        retryAfter: 60,
      });
      return;
    }

    // Check if account is already verified
    const verificationStatus = await getUserVerificationStatus(user.id);
    if (verificationStatus.isVerified) {
      // Do not reveal that the account is already verified
      res.status(200).json({
        status: 'ok',
        message: 'If an unverified account exists for this email address, a verification code has been sent.',
        retryAfter: 60,
      });
      return;
    }

    // Generate new OTP session (enforces 60-second cooldown transactionally)
    const sessionResult = await createVerificationOtp(user.id, normalizedEmail);

    if (!sessionResult.success) {
      if (sessionResult.cooldownRemaining && sessionResult.cooldownRemaining > 0) {
        res.status(429).json({
          status: 'error',
          error: sessionResult.error || `Please wait ${sessionResult.cooldownRemaining} seconds before requesting another verification code.`,
          retryAfter: sessionResult.cooldownRemaining,
        });
        return;
      }

      res.status(500).json({
        status: 'error',
        error: 'Failed to generate verification code. Please try again shortly.',
      });
      return;
    }

    // Dispatch verification email
    const emailResult = await sendVerificationOtpEmail(
      normalizedEmail,
      sessionResult.data!.otp,
      user.full_name
    );

    if (!emailResult.success) {
      // Allow user to retry after fixing configuration or transient provider errors
      await clearResendCooldown(user.id, normalizedEmail);
      const statusCode = emailResult.errorCode === 'RECIPIENT_REJECTED' ? 400 : 502;
      res.status(statusCode).json(buildResendOtpResponse(emailResult));
      return;
    }

    // Success — generic response without leaking internal IDs
    res.status(200).json(buildResendOtpResponse(emailResult));
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// GET /api/auth/me  (requires JWT middleware)
// -----------------------------------------------------------------

export const getMe = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // req.userId is set by requireAuth middleware
    const userId = (req as any).userId as string;

    const user = await findUserById(userId);
    if (!user) {
      res.status(404).json({ status: 'error', error: 'User not found' });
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
// GET /api/auth/csrf
// -----------------------------------------------------------------

export const getCsrfToken = (req: Request, res: Response): void => {
  const csrfToken = ensureCsrfCookie(req, res);
  res.status(200).json({
    status: 'ok',
    csrfToken,
  });
};

// -----------------------------------------------------------------
// POST /api/auth/logout
// -----------------------------------------------------------------

export const logout = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { token } = extractAuthToken(req);
    if (token) {
      try {
        const decoded = jwt.verify(token, env.JWT_SECRET, {
          algorithms: ['HS256'],
        }) as { sub?: string };
        if (decoded?.sub) {
          await incrementUserTokenVersion(decoded.sub);
          await recordUserActivityEvent({
            userId: decoded.sub,
            eventType: 'SIGN_OUT',
            platform: detectPlatformFromRequest(req),
            sessionId: typeof req.body?.sessionId === 'string' ? req.body.sessionId : null,
            details: 'Explicit sign-out',
          });
        }
      } catch {
        // Ignore expired or malformed tokens during logout cleanup
      }
    }

    clearSessionCookie(res);
    res.status(200).json({
      status: 'ok',
      message: 'Signed out successfully.',
    });
  } catch (err) {
    next(err);
  }
};

const ALLOWED_CLIENT_ACTIVITY_EVENTS = new Set<ActivityEventType>([
  'APP_OPEN',
  'APP_RESUME',
  'APP_BACKGROUND',
  'SESSION_RESTORED',
]);

export const postRecordActivity = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const eventType = String(req.body?.eventType || '') as ActivityEventType;
    if (!ALLOWED_CLIENT_ACTIVITY_EVENTS.has(eventType)) {
      res.status(400).json({ status: 'error', error: 'Invalid activity eventType' });
      return;
    }
    const platform = detectPlatformFromRequest(req);
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : null;
    const clientEventId = typeof req.body?.clientEventId === 'string' ? req.body.clientEventId : null;
    const details = typeof req.body?.details === 'string' ? req.body.details : null;

    const outcome = await recordUserActivityEvent({
      userId,
      eventType,
      platform,
      sessionId,
      clientEventId,
      details,
    });
    res.status(200).json({ status: 'ok', ...outcome });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/auth/forgot-password
// -----------------------------------------------------------------

export const forgotPassword = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = forgotPasswordSchema.safeParse(req.body);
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

    const normalizedEmail = parsed.data.email.toLowerCase().trim();
    const genericSuccessMessage =
      'If a verified account exists for this email address, password recovery instructions have been sent.';

    const user = await findUserByEmail(normalizedEmail);
    if (!user || !user.is_verified) {
      // Anti-enumeration: identical response for unknown or unverified emails
      res.status(200).json({
        status: 'ok',
        message: genericSuccessMessage,
      });
      return;
    }

    const cooldown = await checkPasswordResetCooldown(normalizedEmail);
    if (!cooldown.allowed) {
      res.status(200).json({
        status: 'ok',
        message: genericSuccessMessage,
        retryAfter: cooldown.waitSeconds,
      });
      return;
    }

    const domainCheck = await validateRecipientDomain(normalizedEmail);
    if (!domainCheck.valid) {
      res.status(200).json({
        status: 'ok',
        message: genericSuccessMessage,
      });
      return;
    }

    const { resetId, rawToken } = await createPasswordResetToken({
      userId: user.id,
      email: normalizedEmail,
    });

    const appBaseUrl = getAppBaseUrl();
    const resetUrl = `${appBaseUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;
    const emailResult = await sendPasswordResetEmail(
      normalizedEmail,
      resetUrl,
      user.full_name
    );

    if (!emailResult.success) {
      await deletePasswordResetById(resetId);
      const statusCode = emailResult.errorCode === 'RECIPIENT_REJECTED' ? 400 : 502;
      res.status(statusCode).json({
        status: 'error',
        error:
          emailResult.error ||
          'Unable to send the password reset email right now. Please try again shortly.',
      });
      return;
    }

    res.status(200).json({
      status: 'ok',
      message: genericSuccessMessage,
      retryAfter: 60,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/auth/reset-password
// -----------------------------------------------------------------

export const resetPassword = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = resetPasswordSchema.safeParse(req.body);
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

    const { token, password } = parsed.data;
    const newPasswordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const result = await consumePasswordResetToken(token, newPasswordHash);

    if (!result.success) {
      res.status(400).json({
        status: 'error',
        error: result.message,
        code: result.reason,
      });
      return;
    }

    clearSessionCookie(res);
    res.status(200).json({
      status: 'ok',
      message: 'Your password has been reset successfully. Please sign in with your new password.',
    });
  } catch (err) {
    next(err);
  }
};

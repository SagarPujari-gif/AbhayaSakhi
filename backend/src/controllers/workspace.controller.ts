import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getAppBaseUrl } from '../config/env';
import { findUserById, toSafeUser } from '../models/user.model';
import {
  getOrCreatePrivacySettings,
  updatePrivacySettings,
  listTrustedContacts,
  getTrustedContactById,
  createTrustedContact,
  updateTrustedContact,
  deleteTrustedContact,
  markContactPhoneVerified,
  setContactSmsConsent,
  listJourneys,
  startJourney,
  checkInJourney,
  endJourney,
  getUserActivityLogs,
  recordUserActivity,
} from '../models/workspace.model';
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
import { stopAllUserJourneySharing } from '../models/journey.model';
import { getPublicSafetyReportCount } from '../models/safetyMap.model';
import { emitJourneyStatusUpdate } from '../services/socket.service';
import {
  createContactEmailOtp,
  deleteContactOtpById,
  verifyContactEmailOtp,
  createContactInvitation,
  rollbackContactInvitation,
  getContactInvitationPreview,
  respondToContactInvitation,
} from '../models/contactVerification.model';
import {
  sendContactInvitationEmail,
  sendContactVerificationOtpEmail,
  validateRecipientDomain,
  buildEmailDeliveryStatusMeta,
  SendEmailResult,
} from '../services/email.service';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const phoneWithCountryCodeSchema = z
  .string({ required_error: 'Phone number with country code is required' })
  .trim()
  .superRefine((val, ctx) => {
    const check = validatePhoneE164(val);
    if (!check.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: check.error,
      });
    }
  })
  .transform((val) => {
    const check = validatePhoneE164(val);
    return check.valid ? check.normalized : val;
  });

const updatePrivacySchema = z
  .object({
    locationPermissionGranted: z.boolean().optional(),
    shareJourneyWithContacts: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.locationPermissionGranted !== undefined ||
      data.shareJourneyWithContacts !== undefined,
    { message: 'Provide at least one privacy setting to update' }
  );

const createContactSchema = z.object({
  contactName: z
    .string({ required_error: 'Full name is required' })
    .trim()
    .min(2, 'Full name must be at least 2 characters')
    .max(100, 'Full name cannot exceed 100 characters'),
  email: z
    .string({ required_error: 'Email address is required' })
    .trim()
    .toLowerCase()
    .email('Enter a valid contact email address')
    .max(255),
  phoneNumber: phoneWithCountryCodeSchema,
  relationship: z
    .string()
    .trim()
    .min(2, 'Relationship must be at least 2 characters')
    .max(50, 'Relationship label cannot exceed 50 characters')
    .optional()
    .nullable(),
  canViewJourney: z.boolean().optional().default(true),
  canReceiveSos: z.boolean().optional().default(true),
  canViewLocation: z.boolean().optional().default(false),
});

const updateContactSchema = z
  .object({
    contactName: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters')
      .max(100, 'Full name cannot exceed 100 characters')
      .optional(),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email('Enter a valid contact email address')
      .max(255)
      .optional(),
    phoneNumber: phoneWithCountryCodeSchema.optional(),
    relationship: z
      .string()
      .trim()
      .max(50, 'Relationship label cannot exceed 50 characters')
      .optional()
      .nullable(),
    canViewJourney: z.boolean().optional(),
    canReceiveSos: z.boolean().optional(),
    canViewLocation: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.contactName !== undefined ||
      data.email !== undefined ||
      data.phoneNumber !== undefined ||
      data.relationship !== undefined ||
      data.canViewJourney !== undefined ||
      data.canReceiveSos !== undefined ||
      data.canViewLocation !== undefined,
    { message: 'Provide at least one field to update' }
  );

const verifyContactOtpSchema = z.object({
  otp: z
    .string({ required_error: 'Verification code is required' })
    .trim()
    .regex(/^\d{6}$/, 'Verification code must be exactly 6 digits'),
});

const respondInvitationSchema = z.object({
  token: z
    .string({ required_error: 'Invitation token is required' })
    .trim()
    .min(32, 'Invalid invitation token')
    .max(256),
  decision: z.enum(['ACCEPTED', 'DECLINED']),
});

const startJourneySchema = z.object({
  originLabel: z
    .string()
    .trim()
    .max(160, 'Origin label cannot exceed 160 characters')
    .optional()
    .nullable(),
  destinationLabel: z
    .string({ required_error: 'Destination is required' })
    .trim()
    .min(2, 'Destination must be at least 2 characters')
    .max(160, 'Destination cannot exceed 160 characters'),
  intervalMinutes: z.coerce.number().int().min(5).max(180).default(15),
  estimatedDurationMinutes: z.coerce.number().int().min(5).max(720).default(45),
});

const endJourneySchema = z.object({
  status: z.enum(['COMPLETED', 'CANCELLED']).default('COMPLETED'),
});

const emergencyEventSchema = z.object({
  eventType: z.enum(['BUFFER_STARTED', 'BUFFER_CANCELLED', 'DIALER_112_OPENED']),
});

const sendValidationError = (res: Response, error: z.ZodError): void => {
  res.status(400).json({
    status: 'error',
    error: 'Validation failed',
    details: error.issues.map((i) => ({
      field: i.path.join('.'),
      message: i.message,
    })),
  });
};

// -----------------------------------------------------------------
// GET /api/workspace/overview
// -----------------------------------------------------------------

export const getWorkspaceOverview = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const user = await findUserById(userId);
    if (!user) {
      res.status(404).json({ status: 'error', error: 'User not found' });
      return;
    }

    const [privacy, contacts, journeyData, activityLogs, safetyReportsCount] = await Promise.all([
      getOrCreatePrivacySettings(userId),
      listTrustedContacts(userId),
      listJourneys(userId, 15),
      getUserActivityLogs(userId, 20),
      getPublicSafetyReportCount(),
    ]);

    const contactStats = {
      total: contacts.length,
      verified: contacts.filter((c) => c.emailVerified).length,
      pendingInvitations: contacts.filter((c) => c.invitationStatus === 'PENDING').length,
      emergencyPermitted: contacts.filter((c) => c.canReceiveSos).length,
      activeTrusted: contacts.filter((c) => c.isActiveTrusted).length,
    };

    res.status(200).json({
      status: 'ok',
      user: toSafeUser(user),
      privacy,
      contacts,
      contactStats,
      activeJourney: journeyData.activeJourney,
      journeyHistory: journeyData.history,
      activityLogs,
      safetyReportsCount,
      capabilities: {
        emergencyDispatchImplemented: true,
        liveGpsImplemented: true,
        communityReportingImplemented: true,
        contactEmailOtpImplemented: true,
        smsProviderConfigured: getSmsProviderStatus('SOS').configured,
      },
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// Privacy Settings
// -----------------------------------------------------------------

export const getPrivacySettings = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const privacy = await getOrCreatePrivacySettings(userId);
    res.status(200).json({ status: 'ok', privacy });
  } catch (err) {
    next(err);
  }
};

export const patchPrivacySettings = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = updatePrivacySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const privacy = await updatePrivacySettings(userId, parsed.data);
    await recordUserActivity({
      userId,
      category: 'PRIVACY',
      title: 'Privacy preferences updated',
      detail: `Location permission: ${
        privacy.locationPermissionGranted ? 'Granted' : 'Off'
      } • Share journey status: ${privacy.shareJourneyWithContacts ? 'Enabled' : 'Off'}`,
    });

    res.status(200).json({
      status: 'ok',
      message: 'Privacy preferences updated',
      privacy,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// Trusted Contacts CRUD & Permissions
// -----------------------------------------------------------------

export const getTrustedContacts = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const contacts = await listTrustedContacts(userId);
    res.status(200).json({
      status: 'ok',
      contacts,
      smsProviderStatus: getSmsProviderStatus('OTP'),
    });
  } catch (err) {
    next(err);
  }
};

export const postTrustedContact = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = createContactSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const owner = await findUserById(userId);
    if (!owner) {
      res.status(404).json({ status: 'error', error: 'User account not found' });
      return;
    }

    if (parsed.data.email.toLowerCase() === owner.email.toLowerCase()) {
      res.status(400).json({
        status: 'error',
        error: 'You cannot add your own account email as a trusted contact.',
      });
      return;
    }

    const domainCheck = await validateRecipientDomain(parsed.data.email);
    if (!domainCheck.valid) {
      res.status(400).json({
        status: 'error',
        error: domainCheck.reason || 'Contact email domain cannot receive email.',
      });
      return;
    }

    const created = await createTrustedContact(userId, parsed.data);
    if (!created.success) {
      const status = created.code === 'DUPLICATE_CONTACT' ? 409 : 400;
      res.status(status).json({ status: 'error', error: created.error });
      return;
    }

    await recordUserActivity({
      userId,
      category: 'CONTACT',
      title: 'Added trusted contact',
      detail: `${created.contact.contactName} (email unverified; consent not yet sent)`,
    });

    res.status(201).json({
      status: 'ok',
      message: 'Trusted contact added. Verify their email and send an invitation to request consent.',
      contact: created.contact,
    });
  } catch (err) {
    next(err);
  }
};

export const patchTrustedContact = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const contactId = req.params.id;
    if (!UUID_REGEX.test(contactId)) {
      res.status(400).json({ status: 'error', error: 'Invalid contact ID format' });
      return;
    }

    const parsed = updateContactSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    if (parsed.data.email !== undefined) {
      const owner = await findUserById(userId);
      if (owner && parsed.data.email.toLowerCase() === owner.email.toLowerCase()) {
        res.status(400).json({
          status: 'error',
          error: 'You cannot use your own account email as a trusted contact.',
        });
        return;
      }

      const domainCheck = await validateRecipientDomain(parsed.data.email);
      if (!domainCheck.valid) {
        res.status(400).json({
          status: 'error',
          error: domainCheck.reason || 'Contact email domain cannot receive email.',
        });
        return;
      }
    }

    const updated = await updateTrustedContact(userId, contactId, parsed.data);
    if (!updated.success) {
      const status =
        updated.code === 'DUPLICATE_CONTACT' ? 409 : updated.code === 'NOT_FOUND' ? 404 : 400;
      res.status(status).json({ status: 'error', error: updated.error });
      return;
    }

    await recordUserActivity({
      userId,
      category: 'CONTACT',
      title: updated.emailReset
        ? 'Updated contact details (verification reset)'
        : 'Updated trusted contact settings',
      detail: `${updated.contact.contactName} — SOS: ${
        updated.contact.canReceiveSos ? 'On' : 'Off'
      }, Journey: ${updated.contact.canViewJourney ? 'On' : 'Off'}, Location: ${
        updated.contact.canViewLocation ? 'On' : 'Off'
      }`,
    });

    res.status(200).json({
      status: 'ok',
      message: updated.emailReset
        ? 'Contact updated. Because the email changed, email verification and consent were reset.'
        : 'Contact settings updated.',
      contact: updated.contact,
    });
  } catch (err) {
    next(err);
  }
};

export const removeTrustedContact = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const contactId = req.params.id;
    if (!UUID_REGEX.test(contactId)) {
      res.status(400).json({ status: 'error', error: 'Invalid contact ID format' });
      return;
    }

    const deleted = await deleteTrustedContact(userId, contactId);
    if (!deleted) {
      res.status(404).json({ status: 'error', error: 'Trusted contact not found' });
      return;
    }

    await recordUserActivity({
      userId,
      category: 'CONTACT',
      title: 'Removed trusted contact',
      detail: `${deleted.contactName} removed and all permissions revoked`,
    });

    res.status(200).json({
      status: 'ok',
      message: 'Trusted contact removed and future sharing access revoked.',
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// Contact Email Verification OTP (Configured Email Provider)
// -----------------------------------------------------------------

export const buildContactOtpResponse = (emailResult: SendEmailResult) => {
  const emailStatus = buildEmailDeliveryStatusMeta(emailResult);
  if (!emailResult.success) {
    return {
      status: 'error' as const,
      error: emailResult.error || 'Failed to submit verification code to the email provider.',
      errorCode: emailResult.errorCode,
      ...emailStatus,
    };
  }

  return {
    status: 'ok' as const,
    message:
      'Verification code accepted by email provider for delivery to contact email. Valid for 10 minutes.',
    ...emailStatus,
    retryAfter: 60,
  };
};

export const postSendContactOtp = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const contactId = req.params.id;
    if (!UUID_REGEX.test(contactId)) {
      res.status(400).json({ status: 'error', error: 'Invalid contact ID format' });
      return;
    }

    const [owner, contact] = await Promise.all([
      findUserById(userId),
      getTrustedContactById(userId, contactId),
    ]);

    if (!owner || !contact) {
      res.status(404).json({ status: 'error', error: 'Trusted contact not found' });
      return;
    }

    if (!contact.email) {
      res.status(400).json({
        status: 'error',
        error: 'Add an email address to this contact before sending email verification.',
      });
      return;
    }

    if (contact.emailVerified) {
      res.status(200).json({
        status: 'ok',
        message: 'This contact email address is already verified.',
        contact,
      });
      return;
    }

    const domainCheck = await validateRecipientDomain(contact.email);
    if (!domainCheck.valid) {
      res.status(400).json({
        status: 'error',
        error: domainCheck.reason || 'Contact email domain cannot receive email.',
      });
      return;
    }

    const otpResult = await createContactEmailOtp({
      userId,
      contactId,
      email: contact.email,
    });

    if (!otpResult.success) {
      res.status(429).json({
        status: 'error',
        error: otpResult.error,
        retryAfter: otpResult.cooldownRemaining,
      });
      return;
    }

    const emailResult = await sendContactVerificationOtpEmail({
      recipientEmail: contact.email,
      recipientName: contact.contactName,
      ownerName: owner.full_name,
      otp: otpResult.otp,
    });

    if (!emailResult.success) {
      await deleteContactOtpById(otpResult.otpId);
      const statusCode = emailResult.errorCode === 'RECIPIENT_REJECTED' ? 400 : 502;
      res.status(statusCode).json(buildContactOtpResponse(emailResult));
      return;
    }

    const otpResponse = buildContactOtpResponse(emailResult);

    await recordUserActivity({
      userId,
      category: 'CONTACT',
      title: 'Sent contact email verification code',
      detail: `${contact.contactName} via ${otpResponse.provider === 'brevo' ? 'Brevo API' : 'SMTP'}`,
    });

    res.status(200).json(otpResponse);
  } catch (err) {
    next(err);
  }
};

export const postVerifyContactOtp = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const contactId = req.params.id;
    if (!UUID_REGEX.test(contactId)) {
      res.status(400).json({ status: 'error', error: 'Invalid contact ID format' });
      return;
    }

    const parsed = verifyContactOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const contact = await getTrustedContactById(userId, contactId);
    if (!contact) {
      res.status(404).json({ status: 'error', error: 'Trusted contact not found' });
      return;
    }

    if (!contact.email) {
      res.status(400).json({ status: 'error', error: 'Contact has no email address.' });
      return;
    }

    const verifyResult = await verifyContactEmailOtp({
      userId,
      contactId,
      email: contact.email,
      otp: parsed.data.otp,
    });

    if (!verifyResult.success) {
      res.status(400).json({
        status: 'error',
        error: verifyResult.error,
        code: verifyResult.code,
        attemptsRemaining: verifyResult.attemptsRemaining,
      });
      return;
    }

    const refreshed = await getTrustedContactById(userId, contactId);
    await recordUserActivity({
      userId,
      category: 'CONTACT',
      title: 'Verified trusted contact email',
      detail: contact.contactName,
    });

    res.status(200).json({
      status: 'ok',
      message: 'Contact email verified successfully.',
      contact: refreshed,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// Contact Invitation & Consent (Configured Email Provider + Public Token Routes)
// -----------------------------------------------------------------

export const buildContactInviteResponse = <TContact>(
  emailResult: SendEmailResult,
  contact?: TContact
) => {
  const emailStatus = buildEmailDeliveryStatusMeta(emailResult);
  if (!emailResult.success) {
    return {
      status: 'error' as const,
      error: emailResult.error || 'Failed to submit invitation email to the email provider.',
      errorCode: emailResult.errorCode,
      ...emailStatus,
    };
  }

  return {
    status: 'ok' as const,
    message: 'Trusted contact invitation accepted by email provider. Awaiting explicit response.',
    ...emailStatus,
    contact,
  };
};

export const postSendContactInvitation = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const contactId = req.params.id;
    if (!UUID_REGEX.test(contactId)) {
      res.status(400).json({ status: 'error', error: 'Invalid contact ID format' });
      return;
    }

    const [owner, contact] = await Promise.all([
      findUserById(userId),
      getTrustedContactById(userId, contactId),
    ]);

    if (!owner || !contact) {
      res.status(404).json({ status: 'error', error: 'Trusted contact not found' });
      return;
    }

    if (!contact.email) {
      res.status(400).json({
        status: 'error',
        error: 'An email address is required to send a consent invitation (no SMS provider configured).',
      });
      return;
    }

    const domainCheck = await validateRecipientDomain(contact.email);
    if (!domainCheck.valid) {
      res.status(400).json({
        status: 'error',
        error: domainCheck.reason || 'Contact email domain cannot receive email.',
      });
      return;
    }

    const previousStatus = contact.invitationStatus;
    const invitation = await createContactInvitation({
      userId,
      contactId,
      email: contact.email,
    });

    const appBaseUrl = getAppBaseUrl();
    const invitationUrl = `${appBaseUrl}/contact-invitation?token=${encodeURIComponent(
      invitation.rawToken
    )}`;

    const emailResult = await sendContactInvitationEmail({
      recipientEmail: contact.email,
      recipientName: contact.contactName,
      ownerName: owner.full_name,
      relationship: contact.relationship,
      permissions: {
        canReceiveSos: contact.canReceiveSos,
        canViewJourney: contact.canViewJourney,
        canViewLocation: contact.canViewLocation,
      },
      invitationUrl,
    });

    if (!emailResult.success) {
      await rollbackContactInvitation({
        invitationId: invitation.invitationId,
        contactId,
        previousInvitationStatus: previousStatus,
      });
      const statusCode = emailResult.errorCode === 'RECIPIENT_REJECTED' ? 400 : 502;
      res.status(statusCode).json(buildContactInviteResponse(emailResult));
      return;
    }

    const refreshed = await getTrustedContactById(userId, contactId);
    await recordUserActivity({
      userId,
      category: 'CONTACT',
      title: 'Sent trusted contact invitation',
      detail: `${contact.contactName} invited via email`,
    });

    res.status(200).json(buildContactInviteResponse(emailResult, refreshed));
  } catch (err) {
    next(err);
  }
};

export const getPublicContactInvitation = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const preview = await getContactInvitationPreview(token);
    if (!preview.valid) {
      res.status(400).json({
        status: 'error',
        code: preview.status,
        error: preview.message || 'Invalid or expired invitation link.',
      });
      return;
    }

    res.status(200).json({
      status: 'ok',
      invitation: preview.invitation,
    });
  } catch (err) {
    next(err);
  }
};

export const postRespondContactInvitation = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = respondInvitationSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const result = await respondToContactInvitation(parsed.data.token, parsed.data.decision);
    if (!result.success) {
      res.status(400).json({ status: 'error', error: result.message });
      return;
    }

    res.status(200).json({
      status: 'ok',
      decision: result.decision,
      message:
        result.decision === 'ACCEPTED'
          ? `You accepted ${result.inviterName}'s trusted contact invitation.`
          : `You declined ${result.inviterName}'s trusted contact invitation.`,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// Journeys
// -----------------------------------------------------------------

export const getJourneys = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const data = await listJourneys(userId, 20);
    res.status(200).json({
      status: 'ok',
      activeJourney: data.activeJourney,
      history: data.history,
    });
  } catch (err) {
    next(err);
  }
};

export const postStartJourney = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = startJourneySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const started = await startJourney(userId, parsed.data);
    if (!started.success) {
      res.status(409).json({ status: 'error', error: started.error });
      return;
    }

    await recordUserActivity({
      userId,
      category: 'JOURNEY',
      title: 'Journey check-in started',
      detail: `${started.journey.destinationLabel} (every ${started.journey.intervalMinutes} min)`,
    });

    res.status(201).json({
      status: 'ok',
      message: 'Journey check-in session started',
      journey: started.journey,
    });
  } catch (err) {
    next(err);
  }
};

export const postCheckInJourney = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    if (!UUID_REGEX.test(journeyId)) {
      res.status(400).json({ status: 'error', error: 'Invalid journey ID format' });
      return;
    }

    const updated = await checkInJourney(userId, journeyId);
    if (!updated) {
      res.status(404).json({ status: 'error', error: 'Active journey not found' });
      return;
    }

    await recordUserActivity({
      userId,
      category: 'JOURNEY',
      title: 'Journey safety check-in recorded',
      detail: updated.destinationLabel,
    });

    res.status(200).json({
      status: 'ok',
      message: 'Safety check-in recorded',
      journey: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const postEndJourney = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    if (!UUID_REGEX.test(journeyId)) {
      res.status(400).json({ status: 'error', error: 'Invalid journey ID format' });
      return;
    }

    const parsed = endJourneySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const ended = await endJourney(userId, journeyId, parsed.data.status);
    if (!ended) {
      res.status(404).json({ status: 'error', error: 'Active journey not found' });
      return;
    }

    await recordUserActivity({
      userId,
      category: 'JOURNEY',
      title: ended.status === 'COMPLETED' ? 'Journey completed safely' : 'Journey cancelled',
      detail: ended.destinationLabel,
    });

    res.status(200).json({
      status: 'ok',
      message: `Journey marked as ${ended.status.toLowerCase()}`,
      journey: ended,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// Honest Emergency Buffer Event Log
// -----------------------------------------------------------------

export const postEmergencyEvent = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = emergencyEventSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const descriptions: Record<
      z.infer<typeof emergencyEventSchema>['eventType'],
      { title: string; detail: string }
    > = {
      BUFFER_STARTED: {
        title: 'SOS confirmation buffer started',
        detail: '5-second false-alarm safeguard activated (no automated alert sent)',
      },
      BUFFER_CANCELLED: {
        title: 'SOS confirmation buffer cancelled',
        detail: 'Cancelled safely during countdown',
      },
      DIALER_112_OPENED: {
        title: 'Emergency 112 dialer screen opened',
        detail: 'Confirmed local SOS buffer; no automated server alert dispatched',
      },
    };

    const entry = descriptions[parsed.data.eventType];
    const log = await recordUserActivity({
      userId,
      category: 'EMERGENCY',
      title: entry.title,
      detail: entry.detail,
    });

    res.status(201).json({
      status: 'ok',
      activity: log,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// Trusted Contact Mobile OTP Verification & SMS Consent + Stop-All Sharing
// -----------------------------------------------------------------

export const postSendContactPhoneOtp = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const contactId = req.params.id;
    if (!UUID_REGEX.test(contactId)) {
      res.status(400).json({ status: 'error', error: 'Invalid contact ID format' });
      return;
    }

    if (req.body?.consentGranted !== true) {
      res.status(400).json({
        status: 'error',
        error: 'Explicit SMS verification consent must be confirmed before sending OTP.',
      });
      return;
    }

    let contact = await getTrustedContactById(userId, contactId);
    if (!contact) {
      res.status(404).json({ status: 'error', error: 'Trusted contact not found' });
      return;
    }

    // Optional inline phone update during mobile verification flow (validated, normalized, invalidates old verification)
    let phoneUpdated = false;
    if (typeof req.body?.phoneNumber === 'string' && req.body.phoneNumber.trim().length > 0) {
      const check = validatePhoneE164(req.body.phoneNumber);
      if (!check.valid) {
        res.status(400).json({ status: 'error', code: 'INVALID_PHONE', error: check.error });
        return;
      }
      if (check.normalized !== contact.phoneNumber) {
        const updatedRes = await updateTrustedContact(userId, contact.id, {
          phoneNumber: check.normalized,
        });
        if (updatedRes.success) {
          contact = updatedRes.contact;
          phoneUpdated = true;
        }
      }
    }

    const smsStatus = getSmsProviderStatus('OTP');
    if (!smsStatus.configured) {
      res.status(503).json({
        status: 'error',
        code: 'SMS_PROVIDER_UNCONFIGURED',
        error: smsStatus.reason,
        missingFields: smsStatus.missingFields,
        ...(phoneUpdated ? { contact } : {}),
      });
      return;
    }

    const challenge = await createPhoneOtpChallenge({
      targetType: 'TRUSTED_CONTACT',
      targetId: contact.id,
      userId,
      phoneNumber: contact.phoneNumber,
    });
    if (!challenge.success) {
      res.status(challenge.status).json({
        status: 'error',
        code: challenge.code,
        error: challenge.error,
        retryAfterSeconds: challenge.retryAfterSeconds ?? null,
        ...(phoneUpdated ? { contact } : {}),
      });
      return;
    }

    const smsRes = await sendVerificationSmsOtp({
      toPhone: challenge.normalizedPhone,
      otp: challenge.otp,
      recipientName: contact.contactName,
    });
    if (!smsRes.success) {
      await deletePhoneOtpById(challenge.recordId);
      res.status(smsRes.unconfigured ? 503 : 502).json({
        status: 'error',
        code: smsRes.unconfigured ? 'SMS_PROVIDER_UNCONFIGURED' : 'SMS_GATEWAY_REJECTED',
        error: smsRes.error || 'Failed to deliver mobile OTP via SMS gateway.',
        ...(phoneUpdated ? { contact } : {}),
      });
      return;
    }

    await recordUserActivity({
      userId,
      category: 'CONTACT',
      title: 'Sent trusted contact mobile OTP',
      detail: `${contact.contactName} (${challenge.normalizedPhone})`,
    });

    res.status(200).json({
      status: 'ok',
      message: `Mobile OTP sent to ${maskPhoneNumber(
        challenge.normalizedPhone
      )} via ${smsStatus.provider.toUpperCase()}.`,
      destinationPhone: challenge.normalizedPhone,
      maskedPhone: maskPhoneNumber(challenge.normalizedPhone),
      cooldownSeconds: challenge.cooldownSeconds,
      expiresInSeconds: challenge.expirySeconds,
      maxAttempts: challenge.maxAttempts,
      resendAvailableAt: challenge.resendAvailableAt.toISOString(),
      expiresAt: challenge.expiresAt.toISOString(),
      ...(phoneUpdated ? { contact } : {}),
    });
  } catch (err) {
    next(err);
  }
};

export const postVerifyContactPhoneOtp = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const contactId = req.params.id;
    if (!UUID_REGEX.test(contactId)) {
      res.status(400).json({ status: 'error', error: 'Invalid contact ID format' });
      return;
    }

    const parsed = verifyContactOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const contact = await getTrustedContactById(userId, contactId);
    if (!contact) {
      res.status(404).json({ status: 'error', error: 'Trusted contact not found' });
      return;
    }

    const verifyRes = await verifyPhoneOtpChallenge({
      targetType: 'TRUSTED_CONTACT',
      targetId: contact.id,
      userId,
      phoneNumber: contact.phoneNumber,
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

    const updated = await markContactPhoneVerified(userId, contact.id, verifyRes.normalizedPhone, true);
    await recordUserActivity({
      userId,
      category: 'CONTACT',
      title: 'Verified trusted contact mobile number',
      detail: `${contact.contactName} (${verifyRes.normalizedPhone})`,
    });

    res.status(200).json({
      status: 'ok',
      message: 'Contact mobile number verified and SMS consent enabled.',
      contact: updated,
    });
  } catch (err) {
    next(err);
  }
};

export const patchContactSmsConsent = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const contactId = req.params.id;
    if (!UUID_REGEX.test(contactId)) {
      res.status(400).json({ status: 'error', error: 'Invalid contact ID format' });
      return;
    }
    if (typeof req.body?.smsConsent !== 'boolean') {
      res.status(400).json({ status: 'error', error: 'Provide smsConsent boolean value.' });
      return;
    }

    const existing = await getTrustedContactById(userId, contactId);
    if (!existing) {
      res.status(404).json({ status: 'error', error: 'Trusted contact not found' });
      return;
    }
    if (req.body.smsConsent && !existing.phoneVerified) {
      res.status(400).json({
        status: 'error',
        error: 'Verify contact mobile number via OTP before enabling emergency SMS alerts.',
      });
      return;
    }

    const updated = await setContactSmsConsent(userId, contactId, req.body.smsConsent);
    res.status(200).json({ status: 'ok', contact: updated });
  } catch (err) {
    next(err);
  }
};

export const postStopAllLocationSharing = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const [stoppedJourneys, privacy] = await Promise.all([
      stopAllUserJourneySharing(userId),
      updatePrivacySettings(userId, { locationPermissionGranted: false }),
    ]);

    for (const j of stoppedJourneys) {
      await emitJourneyStatusUpdate(j.id, {
        status: j.status,
        sharingState: j.sharingState,
        estimatedArrivalAt: j.estimatedArrivalAt,
        lastCheckInAt: j.lastCheckInAt,
        eventType: 'SHARING_STOPPED',
      });
    }

    await recordUserActivity({
      userId,
      category: 'PRIVACY',
      title: 'Stopped all active location sharing',
      detail: `${stoppedJourneys.length} active journey(s) cleared and privacy permission set to OFF`,
    });

    res.status(200).json({
      status: 'ok',
      message: `Stopped location sharing across ${stoppedJourneys.length} journey(s) and reset location permission.`,
      stoppedCount: stoppedJourneys.length,
      privacy,
    });
  } catch (err) {
    next(err);
  }
};

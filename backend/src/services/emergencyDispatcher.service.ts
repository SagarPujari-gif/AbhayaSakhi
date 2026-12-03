import { getAppBaseUrl } from '../config/env';
import { findUserById } from '../models/user.model';
import { getTrustedContactById, recordUserActivity } from '../models/workspace.model';
import {
  ACK_TOKEN_EXPIRY_HOURS,
  claimQueuedRecipients,
  claimRecipientForRetry,
  generateAckToken,
  hashAckToken,
  saveRecipientDeliveryOutcome,
} from '../models/emergency.model';
import {
  SendEmailResult,
  sendEmergencySosAlertEmail,
  validateRecipientDomain,
} from './email.service';
import { sendEmergencySosSms } from './sms.service';

/**
 * Maps provider send outcomes to attempt states without claiming confirmed inbox delivery.
 * - ACCEPTED_BY_PROVIDER -> attempt status 'ACCEPTED' (never 'DELIVERED')
 * - TIMED_OUT / UNKNOWN_OUTCOME -> attempt status 'UNKNOWN' (and recipient remains retryable)
 * - REJECTED / NETWORK_ERROR / CONFIG_ERROR -> attempt status 'FAILED'
 */
export const resolveEmailPersistenceOutcome = (
  emailResult: SendEmailResult
): { success: boolean; deliveryState: 'ACCEPTED' | 'FAILED' | 'UNKNOWN' } => {
  if (emailResult.success) {
    return { success: true, deliveryState: 'ACCEPTED' };
  }
  if (
    emailResult.deliveryOutcome === 'TIMED_OUT' ||
    emailResult.deliveryOutcome === 'UNKNOWN_OUTCOME'
  ) {
    return { success: false, deliveryState: 'UNKNOWN' };
  }
  return { success: false, deliveryState: 'FAILED' };
};

export const deliverEmailChannel = async (params: {
  eventId: string;
  recipientId: string;
  attemptNumber: number;
  contactName: string;
  email: string;
  requesterName: string;
  requesterPhone: string | null;
  activatedAtIso: string;
  note: string | null;
  mapUrl: string | null;
  locationLabel: string | null;
  ackUrl: string;
  ackTokenHash: string;
  ackExpiresAt: Date;
}): Promise<boolean> => {
  const domainCheck = await validateRecipientDomain(params.email);
  if (!domainCheck.valid) {
    await saveRecipientDeliveryOutcome({
      recipientId: params.recipientId,
      eventId: params.eventId,
      channel: 'EMAIL',
      attemptNumber: params.attemptNumber,
      success: false,
      deliveryState: 'FAILED',
      errorMessage: domainCheck.reason || 'Recipient domain rejected email delivery.',
    });
    return false;
  }

  const emailResult = await sendEmergencySosAlertEmail({
    recipientEmail: params.email,
    recipientName: params.contactName,
    requesterName: params.requesterName,
    requesterPhone: params.requesterPhone,
    activatedAtIso: params.activatedAtIso,
    note: params.note,
    mapUrl: params.mapUrl,
    locationLabel: params.locationLabel,
    ackUrl: params.ackUrl,
  });

  const persisted = resolveEmailPersistenceOutcome(emailResult);

  await saveRecipientDeliveryOutcome({
    recipientId: params.recipientId,
    eventId: params.eventId,
    channel: 'EMAIL',
    emailProvider: emailResult.provider,
    attemptNumber: params.attemptNumber,
    success: persisted.success,
    deliveryState: persisted.deliveryState,
    messageId: emailResult.messageId,
    errorMessage: emailResult.error,
    ackTokenHash: persisted.success ? params.ackTokenHash : undefined,
    ackTokenExpiresAt: persisted.success ? params.ackExpiresAt : undefined,
  });

  return persisted.success;
};

const deliverSmsChannel = async (params: {
  eventId: string;
  recipientId: string;
  attemptNumber: number;
  contactName: string;
  phoneNumber: string;
  requesterName: string;
  activatedAtIso: string;
  hasAuthorizedLocation: boolean;
  ackUrl: string;
  ackTokenHash: string;
  ackExpiresAt: Date;
}): Promise<boolean> => {
  const smsRes = await sendEmergencySosSms({
    toPhone: params.phoneNumber,
    recipientName: params.contactName,
    requesterName: params.requesterName,
    eventRef: params.eventId.slice(0, 8).toUpperCase(),
    activatedAtIso: params.activatedAtIso,
    ackUrl: params.ackUrl,
    hasAuthorizedLocation: params.hasAuthorizedLocation,
  });

  await saveRecipientDeliveryOutcome({
    recipientId: params.recipientId,
    eventId: params.eventId,
    channel: 'SMS',
    attemptNumber: params.attemptNumber,
    success: smsRes.success,
    deliveryState: smsRes.deliveryState,
    unconfigured: smsRes.unconfigured,
    messageId: smsRes.providerMessageId,
    errorMessage: smsRes.error,
    ackTokenHash: smsRes.success ? params.ackTokenHash : undefined,
    ackTokenExpiresAt: smsRes.success ? params.ackExpiresAt : undefined,
  });

  return smsRes.success;
};

const deliverSingleRecipient = async (params: {
  eventId: string;
  userId: string;
  requesterName: string;
  requesterPhone: string | null;
  activatedAtIso: string;
  shareLocation: boolean;
  locationLat: number | null;
  locationLng: number | null;
  locationLabel: string | null;
  note: string | null;
  dispatchEmail: boolean;
  dispatchSms: boolean;
  recipient: {
    id: string;
    trusted_contact_id: string | null;
    contact_name: string;
    email: string;
    phone_number: string | null;
    can_view_location_snapshot: boolean;
    attempt_count: number;
    sms_attempt_count: number;
    sms_eligible: boolean;
  };
}): Promise<{ emailOk: boolean; smsOk: boolean }> => {
  const { recipient } = params;

  try {
    // Revalidate live contact ownership/verification/consent/SOS permission at dispatch time
    if (!recipient.trusted_contact_id) {
      if (params.dispatchEmail) {
        await saveRecipientDeliveryOutcome({
          recipientId: recipient.id,
          eventId: params.eventId,
          channel: 'EMAIL',
          attemptNumber: recipient.attempt_count,
          success: false,
          errorMessage: 'Contact record was removed prior to dispatch.',
        });
      }
      if (params.dispatchSms) {
        await saveRecipientDeliveryOutcome({
          recipientId: recipient.id,
          eventId: params.eventId,
          channel: 'SMS',
          attemptNumber: recipient.sms_attempt_count,
          success: false,
          errorMessage: 'Contact record was removed prior to dispatch.',
        });
      }
      return { emailOk: false, smsOk: false };
    }

    const liveContact = await getTrustedContactById(params.userId, recipient.trusted_contact_id);
    if (
      !liveContact ||
      !liveContact.emailVerified ||
      liveContact.invitationStatus !== 'ACCEPTED' ||
      !liveContact.canReceiveSos
    ) {
      const msg = 'Contact eligibility or SOS consent was revoked before dispatch.';
      if (params.dispatchEmail) {
        await saveRecipientDeliveryOutcome({
          recipientId: recipient.id,
          eventId: params.eventId,
          channel: 'EMAIL',
          attemptNumber: recipient.attempt_count,
          success: false,
          errorMessage: msg,
        });
      }
      if (params.dispatchSms) {
        await saveRecipientDeliveryOutcome({
          recipientId: recipient.id,
          eventId: params.eventId,
          channel: 'SMS',
          attemptNumber: recipient.sms_attempt_count,
          success: false,
          errorMessage: msg,
        });
      }
      return { emailOk: false, smsOk: false };
    }

    const permitMap =
      params.shareLocation &&
      recipient.can_view_location_snapshot &&
      liveContact.canViewLocation &&
      params.locationLat !== null &&
      params.locationLng !== null;

    const mapUrl = permitMap
      ? `https://www.openstreetmap.org/?mlat=${params.locationLat}&mlon=${params.locationLng}#map=16/${params.locationLat}/${params.locationLng}`
      : null;

    const appBaseUrl = getAppBaseUrl();
    const ackExpiresAt = new Date(Date.now() + ACK_TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);

    let emailOk = false;
    let smsOk = false;

    const tasks: Promise<void>[] = [];

    if (params.dispatchEmail) {
      const rawEmailTok = generateAckToken();
      const emailAckUrl = `${appBaseUrl}/emergency-ack?token=${encodeURIComponent(rawEmailTok)}`;
      tasks.push(
        deliverEmailChannel({
          eventId: params.eventId,
          recipientId: recipient.id,
          attemptNumber: recipient.attempt_count,
          contactName: recipient.contact_name,
          email: recipient.email,
          requesterName: params.requesterName,
          requesterPhone: params.requesterPhone,
          activatedAtIso: params.activatedAtIso,
          note: params.note,
          mapUrl,
          locationLabel: permitMap ? params.locationLabel : null,
          ackUrl: emailAckUrl,
          ackTokenHash: hashAckToken(rawEmailTok),
          ackExpiresAt,
        }).then((ok) => {
          emailOk = ok;
        })
      );
    }

    if (params.dispatchSms) {
      if (!liveContact.phoneVerified || !liveContact.smsConsent || !recipient.phone_number) {
        await saveRecipientDeliveryOutcome({
          recipientId: recipient.id,
          eventId: params.eventId,
          channel: 'SMS',
          attemptNumber: recipient.sms_attempt_count,
          success: false,
          errorMessage: 'Recipient mobile number is no longer verified/consented for SMS.',
        });
      } else {
        const rawSmsTok = generateAckToken();
        const smsAckUrl = `${appBaseUrl}/emergency-ack?token=${encodeURIComponent(rawSmsTok)}`;
        tasks.push(
          deliverSmsChannel({
            eventId: params.eventId,
            recipientId: recipient.id,
            attemptNumber: recipient.sms_attempt_count,
            contactName: recipient.contact_name,
            phoneNumber: recipient.phone_number,
            requesterName: params.requesterName,
            activatedAtIso: params.activatedAtIso,
            hasAuthorizedLocation: permitMap,
            ackUrl: smsAckUrl,
            ackTokenHash: hashAckToken(rawSmsTok),
            ackExpiresAt,
          }).then((ok) => {
            smsOk = ok;
          })
        );
      }
    }

    await Promise.all(tasks);
    return { emailOk, smsOk };
  } catch (err: any) {
    if (params.dispatchEmail) {
      await saveRecipientDeliveryOutcome({
        recipientId: recipient.id,
        eventId: params.eventId,
        channel: 'EMAIL',
        attemptNumber: recipient.attempt_count,
        success: false,
        errorMessage: err?.message || 'Unexpected error during emergency email dispatch.',
      });
    }
    if (params.dispatchSms) {
      await saveRecipientDeliveryOutcome({
        recipientId: recipient.id,
        eventId: params.eventId,
        channel: 'SMS',
        attemptNumber: recipient.sms_attempt_count,
        success: false,
        errorMessage: err?.message || 'Unexpected error during emergency SMS dispatch.',
      });
    }
    return { emailOk: false, smsOk: false };
  }
};

/**
 * Background queue processor running on the Node server so delivery completes
 * reliably even if the user closes their browser tab after confirmation.
 */
export const enqueueEmergencyDispatch = (eventId: string): void => {
  setImmediate(async () => {
    try {
      const claimed = await claimQueuedRecipients(eventId);
      if (!claimed || claimed.recipients.length === 0) return;

      const { event, recipients } = claimed;
      const requester = await findUserById(event.user_id);
      const requesterName = requester?.full_name || 'AbhayaSakhi User';
      const requesterPhone = requester?.phone_number ?? null;

      await Promise.all(
        recipients.map((rec) =>
          deliverSingleRecipient({
            eventId: event.id,
            userId: event.user_id,
            requesterName,
            requesterPhone,
            activatedAtIso: new Date(event.activated_at).toISOString(),
            shareLocation: Boolean(event.share_location),
            locationLat: event.location_lat ?? null,
            locationLng: event.location_lng ?? null,
            locationLabel: event.location_label ?? null,
            note: event.note ?? null,
            dispatchEmail: rec.delivery_status === 'SENDING',
            dispatchSms: rec.sms_delivery_status === 'SENDING',
            recipient: rec,
          })
        )
      );
    } catch (err: any) {
      console.error('⚠️ [EmergencyDispatcher] Queue dispatch error:', err?.message || err);
    }
  });
};

/**
 * Retry sending failed or explicitly confirmed unknown channel(s) for one recipient
 * without resending already-accepted or delivered channels.
 */
export const retryFailedRecipientNow = async (
  userId: string,
  eventId: string,
  recipientId: string,
  channelFilter: 'ALL_FAILED' | 'EMAIL' | 'SMS' = 'ALL_FAILED',
  options?: { confirmDuplicateRisk?: boolean }
): Promise<
  | { success: true; accepted: boolean; delivered: boolean }
  | {
      success: false;
      code: 'NOT_FOUND' | 'CONFLICT';
      errorCode?: 'UNKNOWN_RETRY_CONFIRMATION_REQUIRED' | 'ALREADY_ACCEPTED';
      error: string;
    }
> => {
  const claimed = await claimRecipientForRetry(
    userId,
    eventId,
    recipientId,
    channelFilter,
    options
  );
  if (!claimed.success) {
    return claimed;
  }

  const requester = await findUserById(userId);
  const outcome = await deliverSingleRecipient({
    eventId: claimed.event.id,
    userId,
    requesterName: requester?.full_name || 'AbhayaSakhi User',
    requesterPhone: requester?.phone_number ?? null,
    activatedAtIso: new Date(claimed.event.activated_at).toISOString(),
    shareLocation: Boolean(claimed.event.share_location),
    locationLat: claimed.event.location_lat ?? null,
    locationLng: claimed.event.location_lng ?? null,
    locationLabel: claimed.event.location_label ?? null,
    note: claimed.event.note ?? null,
    dispatchEmail: claimed.retryEmail,
    dispatchSms: claimed.retrySms,
    recipient: claimed.recipient,
  });

  const anyAccepted = outcome.emailOk || outcome.smsOk;
  const allRetriedAccepted =
    (!claimed.retryEmail || outcome.emailOk) && (!claimed.retrySms || outcome.smsOk);

  await recordUserActivity({
    userId,
    category: 'EMERGENCY',
    title: allRetriedAccepted
      ? `Retried SOS notification accepted for ${claimed.recipient.contact_name}`
      : `Retried SOS notification failed for ${claimed.recipient.contact_name}`,
    detail: `Email=${claimed.retryEmail ? outcome.emailOk : 'skipped'} SMS=${claimed.retrySms ? outcome.smsOk : 'skipped'}`,
  });

  // Never report delivered=true solely because email or SMS provider accepted the request
  return { success: true, accepted: anyAccepted, delivered: false };
};

import { getAppBaseUrl } from '../config/env';
import { findUserById, findVerifiedUserByEmail } from '../models/user.model';
import {
  getActivePushSubscriptionsForRecipientEmail,
} from '../models/pushSubscription.model';
import { getTrustedContactById, recordUserActivity } from '../models/workspace.model';
import {
  ACK_TOKEN_EXPIRY_HOURS,
  calculateEmergencyRetryDelayMs,
  claimCrashOrphanedChannelRecipients,
  claimQueuedRecipients,
  claimRecipientForRetry,
  CrashOrphanedChannelRecord,
  generateAckToken,
  getEmergencySchemaCapabilities,
  getEventNotificationRecipientsSnapshot,
  getPendingSosAlertsForRecipientEmail,
  hashAckToken,
  recordRealtimeAttemptOutcome,
  saveRecipientDeliveryOutcome,
} from '../models/emergency.model';
import {
  SendEmailResult,
  sendEmergencySosAlertEmail,
  sendNearbyHelpAlertEmail,
  validateRecipientDomain,
} from './email.service';
import { sendEmergencySosSms } from './sms.service';
import {
  emitNearbyHelpRequestToUser,
  emitNearbyHelpStatusToUser,
  emitSosAlertToUser,
  emitSosClearedToEventRooms,
  emitSosClearedToUser,
  emitSosLocationToAuthorizedRooms,
  emitSosStatusToOwner,
  getConnectedUserSocketCount,
  registerUserSocketConnectHandler,
  SocketSosAlertPayload,
} from './socket.service';
import {
  buildEmergencyPushPayload,
  buildEmergencyResolvedPushPayload,
  buildNearbyHelpPushPayload,
  getWebPushStatus,
  sendEmergencyWebPush,
  WebPushBatchResult,
} from './webPush.service';
import {
  MatchedHelperNotificationTarget,
  updateHelperOfferPushStatus,
} from '../models/nearbyHelpers.model';
import type { Socket } from 'socket.io';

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

export interface RealtimeDispatchOutcome {
  socketDelivered: boolean;
  pushAccepted: boolean;
  pushAttempted: boolean;
  finalStatus: string;
}

/**
 * Attempt immediate Socket.IO delivery to connected recipient user sessions and
 * standards-based Web Push delivery (when offline/backgrounded or unpushed).
 * Respects per-recipient eligibility, consent, and strict location-sharing boundaries.
 */
export const deliverRealtimeChannelsForRecipient = async (params: {
  eventId: string;
  ownerUserId: string;
  requesterName: string;
  requesterPhone: string | null;
  activatedAtIso: string;
  note: string | null;
  shareLocation: boolean;
  locationLat: number | null;
  locationLng: number | null;
  locationAccuracyMeters: number | null;
  locationLabel: string | null;
  recipient: {
    id: string;
    trusted_contact_id: string | null;
    contact_name: string;
    email: string;
    can_view_location_snapshot: boolean;
    realtime_attempt_count?: number;
    realtime_max_attempts?: number;
    push_sent_at?: Date | null;
    acknowledged_at?: Date | null;
    delivery_status?: string;
    realtime_delivery_status?: string;
  };
  deps?: {
    findVerifiedUserByEmailFn?: typeof findVerifiedUserByEmail;
    getConnectedCountFn?: typeof getConnectedUserSocketCount;
    emitSosAlertFn?: typeof emitSosAlertToUser;
    getSubscriptionsFn?: typeof getActivePushSubscriptionsForRecipientEmail;
    isWebPushConfiguredFn?: () => boolean;
    sendWebPushFn?: (args: {
      subscriptions: Awaited<ReturnType<typeof getActivePushSubscriptionsForRecipientEmail>>;
      payload: ReturnType<typeof buildEmergencyPushPayload>;
    }) => Promise<WebPushBatchResult>;
    recordOutcomeFn?: typeof recordRealtimeAttemptOutcome;
    emitOwnerStatusFn?: typeof emitSosStatusToOwner;
    getSchemaCapabilitiesFn?: typeof getEmergencySchemaCapabilities;
  };
}): Promise<RealtimeDispatchOutcome> => {
  const { recipient } = params;
  if (
    Boolean(recipient.acknowledged_at) ||
    recipient.delivery_status === 'ACKNOWLEDGED' ||
    recipient.realtime_delivery_status === 'ACKNOWLEDGED' ||
    recipient.realtime_delivery_status === 'EXPIRED'
  ) {
    return {
      socketDelivered: false,
      pushAccepted: false,
      pushAttempted: false,
      finalStatus: recipient.realtime_delivery_status ?? 'ACKNOWLEDGED',
    };
  }

  const getCapsFn = params.deps?.getSchemaCapabilitiesFn ?? getEmergencySchemaCapabilities;
  const schemaCaps = await getCapsFn();
  if (!schemaCaps.hasRealtimeRecipientColumns) {
    return {
      socketDelivered: false,
      pushAccepted: false,
      pushAttempted: false,
      finalStatus: 'NOT_APPLICABLE',
    };
  }

  const appBaseUrl = getAppBaseUrl();
  const ackExpiresAt = new Date(Date.now() + ACK_TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);
  const attemptNum = Math.max(1, recipient.realtime_attempt_count ?? 1);
  const nextRetryAt = new Date(Date.now() + calculateEmergencyRetryDelayMs(attemptNum));

  const findUserFn = params.deps?.findVerifiedUserByEmailFn ?? findVerifiedUserByEmail;
  const getSocketCountFn = params.deps?.getConnectedCountFn ?? getConnectedUserSocketCount;
  const emitAlertFn = params.deps?.emitSosAlertFn ?? emitSosAlertToUser;
  const getSubsFn = params.deps?.getSubscriptionsFn ?? getActivePushSubscriptionsForRecipientEmail;
  const isWebPushConfiguredFn =
    params.deps?.isWebPushConfiguredFn ?? (() => getWebPushStatus().configured);
  const sendPushFn =
    params.deps?.sendWebPushFn ??
    ((args) => sendEmergencyWebPush({ subscriptions: args.subscriptions, payload: args.payload }));
  const recordOutcomeFn = params.deps?.recordOutcomeFn ?? recordRealtimeAttemptOutcome;
  const emitOwnerFn = params.deps?.emitOwnerStatusFn ?? emitSosStatusToOwner;

  let socketDelivered = false;
  let socketAttemptFailed = false;
  let pushAccepted = false;
  let pushAttempted = false;
  let finalStatus = recipient.realtime_delivery_status ?? 'QUEUED';

  const matchedUser = await findUserFn(recipient.email);
  const connectedCount = matchedUser ? getSocketCountFn(matchedUser.id) : 0;

  if (matchedUser && connectedCount > 0) {
    const rawSocketTok = generateAckToken();
    const socketAckUrl = `${appBaseUrl}/emergency-ack?token=${encodeURIComponent(rawSocketTok)}`;
    const locationAllowed =
      params.shareLocation &&
      recipient.can_view_location_snapshot &&
      params.locationLat !== null &&
      params.locationLng !== null;

    const alertPayload: SocketSosAlertPayload = {
      eventId: params.eventId,
      recipientId: recipient.id,
      requesterName: params.requesterName,
      requesterPhone: params.requesterPhone,
      contactName: recipient.contact_name,
      activatedAt: params.activatedAtIso,
      note: params.note,
      locationAllowed,
      locationLat: locationAllowed ? params.locationLat : null,
      locationLng: locationAllowed ? params.locationLng : null,
      locationAccuracyMeters: locationAllowed ? params.locationAccuracyMeters : null,
      locationLabel: locationAllowed ? params.locationLabel : null,
      mapUrl: locationAllowed
        ? `https://www.openstreetmap.org/?mlat=${params.locationLat}&mlon=${params.locationLng}#map=16/${params.locationLat}/${params.locationLng}`
        : null,
      ackToken: rawSocketTok,
      ackUrl: socketAckUrl,
    };

    const socketResult = await emitAlertFn(matchedUser.id, alertPayload);
    if (socketResult.confirmed) {
      socketDelivered = true;
      finalStatus = await recordOutcomeFn({
        recipientId: recipient.id,
        eventId: params.eventId,
        channel: 'SOCKET',
        attemptNumber: attemptNum,
        outcome: 'SOCKET_DELIVERED_TO_CONNECTED_SESSION',
        nextRetryAt,
        ackTokenHash: hashAckToken(rawSocketTok),
        ackTokenExpiresAt: ackExpiresAt,
      });
      emitOwnerFn(params.ownerUserId, {
        eventId: params.eventId,
        recipientId: recipient.id,
        realtimeDeliveryStatus: finalStatus,
      });
    } else if (socketResult.socketCount > 0) {
      socketAttemptFailed = true;
      finalStatus = await recordOutcomeFn({
        recipientId: recipient.id,
        eventId: params.eventId,
        channel: 'SOCKET',
        attemptNumber: attemptNum,
        outcome: 'FAILED',
        errorMessage: socketResult.timedOut
          ? 'Connected session did not confirm SOS receipt within timeout.'
          : 'Connected session did not acknowledge SOS receipt.',
        nextRetryAt,
      });
      emitOwnerFn(params.ownerUserId, {
        eventId: params.eventId,
        recipientId: recipient.id,
        realtimeDeliveryStatus: finalStatus,
      });
    }
  }

  // Attempt Web Push only when no socket confirmed receipt AND push has not already been accepted
  const shouldAttemptPush = !socketDelivered && !recipient.push_sent_at;
  if (shouldAttemptPush && isWebPushConfiguredFn()) {
    const subscriptions = await getSubsFn(recipient.email);
    if (subscriptions.length > 0) {
      pushAttempted = true;
      const rawPushTok = generateAckToken();
      const pushAckUrl = `${appBaseUrl}/emergency-ack?token=${encodeURIComponent(rawPushTok)}`;
      // Strictly omit raw GPS coordinates in push payload
      const pushPayload = buildEmergencyPushPayload({
        eventId: params.eventId,
        recipientId: recipient.id,
        senderName: params.requesterName,
        activatedAtIso: params.activatedAtIso,
        ackUrl: pushAckUrl,
      });

      const batch = await sendPushFn({ subscriptions, payload: pushPayload });
      if (batch.anyAccepted) {
        pushAccepted = true;
        finalStatus = await recordOutcomeFn({
          recipientId: recipient.id,
          eventId: params.eventId,
          channel: 'WEB_PUSH',
          attemptNumber: attemptNum,
          outcome: 'SENT_TO_PUSH_SERVICE',
          nextRetryAt,
          ackTokenHash: hashAckToken(rawPushTok),
          ackTokenExpiresAt: ackExpiresAt,
        });
        emitOwnerFn(params.ownerUserId, {
          eventId: params.eventId,
          recipientId: recipient.id,
          realtimeDeliveryStatus: finalStatus,
        });
      } else if (!socketDelivered) {
        finalStatus = await recordOutcomeFn({
          recipientId: recipient.id,
          eventId: params.eventId,
          channel: 'WEB_PUSH',
          attemptNumber: attemptNum,
          outcome: 'FAILED',
          errorMessage: batch.lastError || 'Web Push delivery failed for active device subscriptions.',
          nextRetryAt,
        });
        emitOwnerFn(params.ownerUserId, {
          eventId: params.eventId,
          recipientId: recipient.id,
          realtimeDeliveryStatus: finalStatus,
        });
      }
    } else if (!socketDelivered && !socketAttemptFailed) {
      finalStatus = await recordOutcomeFn({
        recipientId: recipient.id,
        eventId: params.eventId,
        channel: 'WEB_PUSH',
        attemptNumber: attemptNum,
        outcome: 'FAILED',
        errorMessage: 'Recipient is currently offline with no registered push subscription.',
        nextRetryAt,
      });
      emitOwnerFn(params.ownerUserId, {
        eventId: params.eventId,
        recipientId: recipient.id,
        realtimeDeliveryStatus: finalStatus,
      });
    }
  } else if (!socketDelivered && !pushAccepted && !recipient.push_sent_at && !socketAttemptFailed) {
    finalStatus = await recordOutcomeFn({
      recipientId: recipient.id,
      eventId: params.eventId,
      channel: 'SOCKET',
      attemptNumber: attemptNum,
      outcome: 'FAILED',
      errorMessage: 'Recipient has no active Socket.IO session and Web Push is not enabled.',
      nextRetryAt,
    });
    emitOwnerFn(params.ownerUserId, {
      eventId: params.eventId,
      recipientId: recipient.id,
      realtimeDeliveryStatus: finalStatus,
    });
  }

  return { socketDelivered, pushAccepted, pushAttempted, finalStatus };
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
  locationAccuracyMeters?: number | null;
  locationLabel: string | null;
  note: string | null;
  dispatchEmail: boolean;
  dispatchSms: boolean;
  dispatchRealtime?: boolean;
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
    realtime_attempt_count?: number;
    realtime_max_attempts?: number;
    push_sent_at?: Date | null;
    delivery_status?: string;
    realtime_delivery_status?: string;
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

    if (params.dispatchRealtime !== false) {
      tasks.push(
        deliverRealtimeChannelsForRecipient({
          eventId: params.eventId,
          ownerUserId: params.userId,
          requesterName: params.requesterName,
          requesterPhone: params.requesterPhone,
          activatedAtIso: params.activatedAtIso,
          note: params.note,
          shareLocation: params.shareLocation,
          locationLat: params.locationLat,
          locationLng: params.locationLng,
          locationAccuracyMeters: params.locationAccuracyMeters ?? null,
          locationLabel: params.locationLabel,
          recipient: {
            ...recipient,
            can_view_location_snapshot: permitMap,
          },
        }).then(() => undefined)
      );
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
            locationAccuracyMeters: event.location_accuracy_meters ?? null,
            locationLabel: event.location_label ?? null,
            note: event.note ?? null,
            dispatchEmail: rec.delivery_status === 'SENDING',
            dispatchSms: rec.sms_delivery_status === 'SENDING',
            dispatchRealtime: true,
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
 * Recover active Email/SMS recipient channels orphaned in QUEUED or mid-SENDING after a restart/crash,
 * re-validating live contact eligibility and location permission without re-sending already accepted channels.
 */
export const recoverCrashOrphanedChannels = async (deps?: {
  claimOrphanedFn?: () => Promise<CrashOrphanedChannelRecord[]>;
  findOwnerFn?: typeof findUserById;
  getContactFn?: typeof getTrustedContactById;
  deliverSingleFn?: typeof deliverSingleRecipient;
  saveOutcomeFn?: typeof saveRecipientDeliveryOutcome;
}): Promise<number> => {
  const claimOrphanedFn = deps?.claimOrphanedFn ?? (() => claimCrashOrphanedChannelRecipients(20));
  const findOwnerFn = deps?.findOwnerFn ?? findUserById;
  const getContactFn = deps?.getContactFn ?? getTrustedContactById;
  const deliverSingleFn = deps?.deliverSingleFn ?? deliverSingleRecipient;
  const saveOutcomeFn = deps?.saveOutcomeFn ?? saveRecipientDeliveryOutcome;

  const orphaned = await claimOrphanedFn();
  let recoveredCount = 0;

  for (const item of orphaned) {
    const { event, recipient, retryEmail, retrySms } = item;
    if (!retryEmail && !retrySms) continue;

    if (!recipient.trusted_contact_id) {
      if (retryEmail) {
        await saveOutcomeFn({
          recipientId: recipient.id,
          eventId: event.id,
          channel: 'EMAIL',
          attemptNumber: recipient.attempt_count,
          success: false,
          errorMessage: 'Trusted contact reference is missing for crash recovery.',
        });
      }
      if (retrySms) {
        await saveOutcomeFn({
          recipientId: recipient.id,
          eventId: event.id,
          channel: 'SMS',
          attemptNumber: recipient.sms_attempt_count,
          success: false,
          errorMessage: 'Trusted contact reference is missing for crash recovery.',
        });
      }
      continue;
    }

    const liveContact = await getContactFn(event.user_id, recipient.trusted_contact_id);
    if (
      !liveContact ||
      !liveContact.emailVerified ||
      liveContact.invitationStatus !== 'ACCEPTED' ||
      !liveContact.canReceiveSos
    ) {
      if (retryEmail) {
        await saveOutcomeFn({
          recipientId: recipient.id,
          eventId: event.id,
          channel: 'EMAIL',
          attemptNumber: recipient.attempt_count,
          success: false,
          errorMessage: 'Trusted contact is no longer eligible to receive SOS alerts.',
        });
      }
      if (retrySms) {
        await saveOutcomeFn({
          recipientId: recipient.id,
          eventId: event.id,
          channel: 'SMS',
          attemptNumber: recipient.sms_attempt_count,
          success: false,
          errorMessage: 'Trusted contact is no longer eligible to receive SOS SMS alerts.',
        });
      }
      continue;
    }

    const requester = await findOwnerFn(event.user_id);
    const permitMap =
      Boolean(event.share_location) &&
      Boolean(recipient.can_view_location_snapshot) &&
      Boolean(liveContact.canViewLocation) &&
      event.location_lat !== null &&
      event.location_lng !== null;

    await deliverSingleFn({
      eventId: event.id,
      userId: event.user_id,
      requesterName: requester?.full_name || 'AbhayaSakhi User',
      requesterPhone: requester?.phone_number ?? null,
      activatedAtIso: new Date(event.activated_at).toISOString(),
      shareLocation: Boolean(event.share_location),
      locationLat: event.location_lat ?? null,
      locationLng: event.location_lng ?? null,
      locationAccuracyMeters: event.location_accuracy_meters ?? null,
      locationLabel: event.location_label ?? null,
      note: event.note ?? null,
      dispatchEmail: retryEmail,
      dispatchSms: retrySms,
      dispatchRealtime: false,
      recipient: {
        ...recipient,
        can_view_location_snapshot: permitMap,
      },
    });
    recoveredCount += 1;
  }

  return recoveredCount;
};

/**
 * Serialize pending-alert synchronization per recipient user ID on this Node process so simultaneous
 * HTTP /pending-alerts polls, Socket.IO connect events, and sos:sync-pending emissions never race.
 */
const pendingSyncChainByUser = new Map<string, Promise<void>>();

const withPendingSyncLock = async <T>(userId: string, task: () => Promise<T>): Promise<T> => {
  const prior = pendingSyncChainByUser.get(userId) ?? Promise.resolve();
  let releaseNext!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  const chained = prior.catch(() => undefined).then(() => current);
  pendingSyncChainByUser.set(userId, chained);

  await prior.catch(() => undefined);
  try {
    return await task();
  } finally {
    releaseNext();
    if (pendingSyncChainByUser.get(userId) === chained) {
      pendingSyncChainByUser.delete(userId);
    }
  }
};

/**
 * Deliver all active unacknowledged SOS alerts to a recipient user immediately upon
 * Socket.IO connection/reconnection (or page load recovery), preventing duplicates cleanly.
 */
export const deliverPendingSosAlertsForConnectedUser = async (
  userId: string,
  targetSocket?: Socket,
  deps?: {
    findUserByIdFn?: typeof findUserById;
    getPendingFn?: typeof getPendingSosAlertsForRecipientEmail;
    getConnectedCountFn?: typeof getConnectedUserSocketCount;
    emitSosAlertFn?: typeof emitSosAlertToUser;
    recordOutcomeFn?: typeof recordRealtimeAttemptOutcome;
    emitOwnerStatusFn?: typeof emitSosStatusToOwner;
  }
): Promise<SocketSosAlertPayload[]> =>
  withPendingSyncLock(userId, async () => {
    const findUserFn = deps?.findUserByIdFn ?? findUserById;
    const getPendingFn = deps?.getPendingFn ?? getPendingSosAlertsForRecipientEmail;
    const getSocketCountFn = deps?.getConnectedCountFn ?? getConnectedUserSocketCount;
    const emitAlertFn = deps?.emitSosAlertFn ?? emitSosAlertToUser;
    const recordOutcomeFn = deps?.recordOutcomeFn ?? recordRealtimeAttemptOutcome;
    const emitOwnerFn = deps?.emitOwnerStatusFn ?? emitSosStatusToOwner;

    const user = await findUserFn(userId);
    if (!user || !user.is_verified) {
      return [];
    }

    const pending = await getPendingFn(user.email);
    if (pending.length === 0) {
      return [];
    }

    const appBaseUrl = getAppBaseUrl();
    const ackExpiresAt = new Date(Date.now() + ACK_TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);
    const hasLiveSocket = Boolean(targetSocket) || getSocketCountFn(user.id) > 0;
    const emitted: SocketSosAlertPayload[] = [];

    for (const item of pending) {
      const rawTok = generateAckToken();
      const ackUrl = `${appBaseUrl}/emergency-ack?token=${encodeURIComponent(rawTok)}`;
      const payload: SocketSosAlertPayload = {
        eventId: item.eventId,
        recipientId: item.recipientId,
        requesterName: item.requesterName,
        requesterPhone: item.requesterPhone,
        contactName: item.contactName,
        activatedAt: item.activatedAt,
        note: item.note,
        locationAllowed: item.locationAllowed,
        locationLat: item.locationLat,
        locationLng: item.locationLng,
        locationAccuracyMeters: item.locationAccuracyMeters,
        locationLabel: item.locationLabel,
        mapUrl:
          item.locationAllowed && item.locationLat !== null && item.locationLng !== null
            ? `https://www.openstreetmap.org/?mlat=${item.locationLat}&mlon=${item.locationLng}#map=16/${item.locationLat}/${item.locationLng}`
            : null,
        ackToken: rawTok,
        ackUrl,
      };

      if (hasLiveSocket) {
        const socketResult = await emitAlertFn(user.id, payload, targetSocket);
        if (
          socketResult.confirmed &&
          item.realtimeDeliveryStatus !== 'SOCKET_DELIVERED_TO_CONNECTED_SESSION'
        ) {
          const status = await recordOutcomeFn({
            recipientId: item.recipientId,
            eventId: item.eventId,
            channel: 'SOCKET',
            attemptNumber: Math.max(1, item.realtimeAttemptCount + 1),
            outcome: 'SOCKET_DELIVERED_TO_CONNECTED_SESSION',
            ackTokenHash: hashAckToken(rawTok),
            ackTokenExpiresAt: ackExpiresAt,
            onlyIfNotSocketDelivered: true,
          });
          emitOwnerFn(item.ownerUserId, {
            eventId: item.eventId,
            recipientId: item.recipientId,
            realtimeDeliveryStatus: status,
          });
        }
      }
      emitted.push(payload);
    }

    return emitted;
  });

/**
 * Notify active connected sessions that an SOS alert was acknowledged or resolved/cancelled
 * so alarm loops stop immediately across tabs/devices.
 */
export const notifySosClearedForEvent = async (params: {
  eventId: string;
  ownerUserId: string;
  reason: 'ACKNOWLEDGED' | 'RESOLVED' | 'CANCELLED' | 'EXPIRED';
  recipientEmail?: string;
  recipientId?: string;
  acknowledgedAt?: string;
  resolvedAt?: string | null;
  requesterName?: string;
  notifyViaPush?: boolean;
}): Promise<void> => {
  try {
    emitSosStatusToOwner(params.ownerUserId, {
      eventId: params.eventId,
      recipientId: params.recipientId,
      realtimeDeliveryStatus: params.reason === 'ACKNOWLEDGED' ? 'ACKNOWLEDGED' : 'EXPIRED',
      acknowledgedAt: params.acknowledgedAt,
    });

    if (params.recipientEmail) {
      const matched = await findVerifiedUserByEmail(params.recipientEmail);
      if (matched) {
        emitSosClearedToUser(matched.id, {
          eventId: params.eventId,
          recipientId: params.recipientId,
          reason: params.reason,
          resolvedAt: params.resolvedAt ?? null,
        });
      }
      return;
    }

    // Also update sender's own open tabs & public /emergency-ack token sessions immediately
    emitSosClearedToUser(params.ownerUserId, {
      eventId: params.eventId,
      reason: params.reason,
      resolvedAt: params.resolvedAt ?? null,
    });
    if (params.reason === 'RESOLVED' || params.reason === 'CANCELLED' || params.reason === 'EXPIRED') {
      emitSosClearedToEventRooms(params.eventId, {
        eventId: params.eventId,
        reason: params.reason,
        resolvedAt: params.resolvedAt ?? null,
      });
    }

    const recipients = await getEventNotificationRecipientsSnapshot(params.eventId);
    const pushReady = params.notifyViaPush && getWebPushStatus().configured;
    for (const r of recipients) {
      const matched = await findVerifiedUserByEmail(r.email);
      if (matched) {
        emitSosClearedToUser(matched.id, {
          eventId: params.eventId,
          recipientId: r.id,
          reason: params.reason,
          resolvedAt: params.resolvedAt ?? null,
        });
      }
      if (pushReady && params.reason === 'RESOLVED') {
        const subs = await getActivePushSubscriptionsForRecipientEmail(r.email).catch(() => []);
        if (subs.length > 0) {
          const payload = buildEmergencyResolvedPushPayload({
            eventId: params.eventId,
            recipientId: r.id,
            senderName: params.requesterName || 'AbhayaSakhi User',
            resolvedAtIso: params.resolvedAt || new Date().toISOString(),
          });
          await sendEmergencyWebPush({ subscriptions: subs, payload }).catch(() => undefined);
        }
      }
    }
  } catch (err: any) {
    console.warn('⚠️ [EmergencyDispatcher] Failed broadcasting SOS cleared event:', err?.message || err);
  }
};

export const broadcastSosLocationUpdate = async (params: {
  eventId: string;
  ownerUserId: string;
  sharingState: 'OFF' | 'LIVE' | 'STOPPED';
  lat: number | null;
  lng: number | null;
  accuracyMeters: number | null;
  updatedAt: string;
  recipients: Array<{ recipientId: string; email: string }>;
  acceptedHelperUserId?: string | null;
}): Promise<void> => {
  try {
    const recipientUserIds: string[] = [];
    const recipientIds: string[] = [];
    for (const r of params.recipients) {
      recipientIds.push(r.recipientId);
      const matched = await findVerifiedUserByEmail(r.email);
      if (matched) {
        recipientUserIds.push(matched.id);
      }
    }

    const mapUrl =
      params.sharingState === 'LIVE' && params.lat !== null && params.lng !== null
        ? `https://www.openstreetmap.org/?mlat=${params.lat}&mlon=${params.lng}#map=16/${params.lat}/${params.lng}`
        : null;

    emitSosLocationToAuthorizedRooms({
      ownerUserId: params.ownerUserId,
      recipientUserIds,
      recipientIds,
      acceptedHelperUserId: params.acceptedHelperUserId ?? null,
      payload: {
        eventId: params.eventId,
        sharingState: params.sharingState,
        lat: params.sharingState === 'LIVE' ? params.lat : null,
        lng: params.sharingState === 'LIVE' ? params.lng : null,
        accuracyMeters: params.sharingState === 'LIVE' ? params.accuracyMeters : null,
        updatedAt: params.updatedAt,
        mapUrl,
      },
    });
  } catch (err: any) {
    console.warn('⚠️ [EmergencyDispatcher] Failed broadcasting SOS location update:', err?.message || err);
  }
};

export const notifyMatchedNearbyHelpers = async (
  notifiedHelpers: MatchedHelperNotificationTarget[]
): Promise<void> => {
  if (notifiedHelpers.length === 0) return;
  const appBase = getAppBaseUrl();
  const helpUrl = `${appBase}/nearby-help`;
  const [pushStatus, caps] = await Promise.all([
    Promise.resolve(getWebPushStatus()),
    getEmergencySchemaCapabilities(),
  ]);
  const pushReady = pushStatus.configured && caps.hasPushSubscriptionsTable;

  await Promise.all(
    notifiedHelpers.map(async (target) => {
      emitNearbyHelpRequestToUser(target.helperUserId, {
        offerId: target.offerId,
        requestId: target.offerId,
        distanceMeters: target.distanceMeters,
        approximateAreaLabel: target.approximateAreaLabel,
        expiresAt: target.expiresAt,
      });

      await sendNearbyHelpAlertEmail({
        helperEmail: target.helperEmail,
        helperName: target.helperName,
        approximateAreaLabel: target.approximateAreaLabel,
        expiresAtIso: target.expiresAt,
        reviewUrl: helpUrl,
      }).catch(() => undefined);

      if (!pushReady) {
        await updateHelperOfferPushStatus(
          target.offerId,
          'UNCONFIGURED',
          'Browser push service is not configured on the server.'
        );
        return;
      }

      const subs = await getActivePushSubscriptionsForRecipientEmail(target.helperEmail).catch(() => []);

      if (subs.length === 0) {
        await updateHelperOfferPushStatus(
          target.offerId,
          'NO_SUBSCRIPTION',
          'Helper has no active browser push subscription registered.'
        );
        return;
      }

      const payload = buildNearbyHelpPushPayload({
        requestId: target.offerId,
        offerId: target.offerId,
        approximateAreaLabel: target.approximateAreaLabel,
        helpUrl,
      });

      const batch = await sendEmergencyWebPush({ subscriptions: subs, payload }).catch(() => null);
      if (!batch) {
        await updateHelperOfferPushStatus(
          target.offerId,
          'FAILED',
          'Unexpected Web Push transport error.'
        );
      } else if (batch.anyAccepted) {
        await updateHelperOfferPushStatus(target.offerId, 'ACCEPTED_BY_PUSH_SERVICE');
      } else if (batch.deactivatedCount > 0 && batch.failedCount === batch.deactivatedCount) {
        await updateHelperOfferPushStatus(
          target.offerId,
          'EXPIRED',
          batch.lastError || 'Registered browser push subscription expired.'
        );
      } else {
        await updateHelperOfferPushStatus(
          target.offerId,
          'FAILED',
          batch.lastError || 'Browser push service rejected delivery.'
        );
      }
    })
  );
};

export const emitNearbyHelpClearedToHelpers = (
  helperUserIds: string[],
  requestId: string,
  reason: 'CANCELLED' | 'RESOLVED' | 'EXPIRED'
): void => {
  for (const uid of helperUserIds) {
    emitNearbyHelpStatusToUser(uid, 'nearby-help:cleared', { requestId, reason });
  }
};

export const wireEmergencySocketHandlers = (): void => {
  registerUserSocketConnectHandler(async (userId, socket) => {
    await deliverPendingSosAlertsForConnectedUser(userId, socket);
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
    locationAccuracyMeters: claimed.event.location_accuracy_meters ?? null,
    locationLabel: claimed.event.location_label ?? null,
    note: claimed.event.note ?? null,
    dispatchEmail: claimed.retryEmail,
    dispatchSms: claimed.retrySms,
    dispatchRealtime: false,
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

import webpush from 'web-push';
import { env } from '../config/env';
import {
  markPushSubscriptionFailure,
  markPushSubscriptionSuccess,
  PushSubscriptionRow,
} from '../models/pushSubscription.model';

export interface WebPushConfigStatus {
  configured: boolean;
  publicKey: string | null;
  subject: string;
  reason: string;
}

export interface EmergencyWebPushPayload {
  type: 'EMERGENCY_SOS' | 'EMERGENCY_RESOLVED' | 'NEARBY_HELP_REQUEST';
  title: string;
  body: string;
  senderName: string;
  activatedAt: string;
  ackUrl: string;
  eventId: string;
  recipientId: string;
  tag: string;
}

export interface WebPushSendTransport {
  sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options?: { TTL?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' }
  ): Promise<{ statusCode?: number; headers?: Record<string, string>; body?: string }>;
}

export interface WebPushBatchResult {
  configured: boolean;
  attemptedCount: number;
  acceptedCount: number;
  failedCount: number;
  deactivatedCount: number;
  anyAccepted: boolean;
  lastError?: string;
}

export const getWebPushStatus = (): WebPushConfigStatus => {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim() || '';
  const privateKey = env.VAPID_PRIVATE_KEY?.trim() || '';
  const subject = env.VAPID_SUBJECT?.trim() || 'mailto:safety@abhayasakhi.org';

  if (!publicKey || !privateKey) {
    return {
      configured: false,
      publicKey: null,
      subject,
      reason:
        'Browser Web Push VAPID keys are not configured. Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY to enable background push alerts.',
    };
  }

  return {
    configured: true,
    publicKey,
    subject,
    reason: 'Standards-based VAPID Web Push configured.',
  };
};

/**
 * Builds the standards-based Web Push JSON payload for an active Emergency SOS.
 * Intentionally omits raw GPS coordinates or private street details; recipients view
 * authorized details only by opening the signed secure acknowledgement URL.
 */
export const buildEmergencyPushPayload = (params: {
  eventId: string;
  recipientId: string;
  senderName: string;
  activatedAtIso: string;
  ackUrl: string;
}): EmergencyWebPushPayload => {
  const timeStr = new Date(params.activatedAtIso).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });

  const cleanSender = params.senderName.trim().slice(0, 60) || 'AbhayaSakhi User';

  return {
    type: 'EMERGENCY_SOS',
    title: 'EMERGENCY SOS',
    body: `${cleanSender} activated an Emergency SOS at ${timeStr} IST. Tap to open and confirm receipt.`,
    senderName: cleanSender,
    activatedAt: params.activatedAtIso,
    ackUrl: params.ackUrl,
    eventId: params.eventId,
    recipientId: params.recipientId,
    tag: `abhayasakhi-sos-${params.eventId}`,
  };
};

export const buildEmergencyResolvedPushPayload = (params: {
  eventId: string;
  recipientId: string;
  senderName: string;
  resolvedAtIso: string;
  ackUrl?: string;
}): EmergencyWebPushPayload => {
  const timeStr = new Date(params.resolvedAtIso).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });
  const cleanSender = params.senderName.trim().slice(0, 60) || 'AbhayaSakhi User';

  return {
    type: 'EMERGENCY_RESOLVED',
    title: 'Emergency Resolved Safely',
    body: `${cleanSender} marked their Emergency SOS as resolved at ${timeStr} IST.`,
    senderName: cleanSender,
    activatedAt: params.resolvedAtIso,
    ackUrl: params.ackUrl || '/dashboard',
    eventId: params.eventId,
    recipientId: params.recipientId,
    tag: `abhayasakhi-sos-${params.eventId}`,
  };
};

export const buildNearbyHelpPushPayload = (params: {
  requestId: string;
  offerId: string;
  approximateAreaLabel: string;
  helpUrl: string;
}): EmergencyWebPushPayload => ({
  type: 'NEARBY_HELP_REQUEST',
  title: 'Nearby Emergency Help Request',
  body: `A verified user ${params.approximateAreaLabel} requested assistance. Open Nearby Help to review or respond.`,
  senderName: 'Nearby Verified Helper Alert',
  activatedAt: new Date().toISOString(),
  ackUrl: params.helpUrl,
  eventId: params.requestId,
  recipientId: params.offerId,
  tag: `abhayasakhi-nearby-${params.requestId}`,
});

const buildDefaultTransport = (status: WebPushConfigStatus): WebPushSendTransport => {
  const privateKey = env.VAPID_PRIVATE_KEY!.trim();
  webpush.setVapidDetails(status.subject, status.publicKey!, privateKey);
  return {
    sendNotification: (sub, payload, options) =>
      webpush.sendNotification(sub, payload, options),
  };
};

/**
 * Dispatches Web Push notifications to all active subscriptions of a single selected recipient.
 * Note: HTTP 201/202 from a browser push service indicates gateway acceptance (SENT_TO_PUSH_SERVICE),
 * never confirmed screen visibility or alarm playback on an offline/powered-off device.
 */
export const sendEmergencyWebPush = async (params: {
  subscriptions: Array<Pick<PushSubscriptionRow, 'endpoint' | 'p256dh_key' | 'auth_secret'>>;
  payload: EmergencyWebPushPayload;
  transport?: WebPushSendTransport;
  onSuccess?: (endpoint: string) => Promise<void>;
  onFailure?: (failure: { endpoint: string; statusCode?: number; errorMessage: string }) => Promise<{ deactivated: boolean }>;
}): Promise<WebPushBatchResult> => {
  const status = getWebPushStatus();
  if (!params.transport && !status.configured) {
    return {
      configured: false,
      attemptedCount: 0,
      acceptedCount: 0,
      failedCount: 0,
      deactivatedCount: 0,
      anyAccepted: false,
      lastError: status.reason,
    };
  }

  if (params.subscriptions.length === 0) {
    return {
      configured: true,
      attemptedCount: 0,
      acceptedCount: 0,
      failedCount: 0,
      deactivatedCount: 0,
      anyAccepted: false,
      lastError: 'Recipient has no active browser push subscriptions registered.',
    };
  }

  const transport = params.transport ?? buildDefaultTransport(status);
  const serialized = JSON.stringify(params.payload);
  const recordSuccess = params.onSuccess ?? markPushSubscriptionSuccess;
  const recordFailure = params.onFailure ?? markPushSubscriptionFailure;

  let acceptedCount = 0;
  let failedCount = 0;
  let deactivatedCount = 0;
  let lastError: string | undefined;

  for (const sub of params.subscriptions) {
    try {
      await transport.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh_key,
            auth: sub.auth_secret,
          },
        },
        serialized,
        {
          TTL: 3600,
          urgency: 'high',
        }
      );
      acceptedCount += 1;
      await recordSuccess(sub.endpoint).catch(() => undefined);
    } catch (err: any) {
      failedCount += 1;
      const statusCode =
        typeof err?.statusCode === 'number' ? err.statusCode : undefined;
      const msg = String(err?.body || err?.message || 'Push service rejected notification')
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 220);
      lastError = statusCode ? `HTTP ${statusCode}: ${msg}` : msg;
      const failOutcome = await recordFailure({
        endpoint: sub.endpoint,
        statusCode,
        errorMessage: lastError,
      }).catch(() => ({ deactivated: false }));
      if (failOutcome.deactivated) {
        deactivatedCount += 1;
      }
    }
  }

  return {
    configured: true,
    attemptedCount: params.subscriptions.length,
    acceptedCount,
    failedCount,
    deactivatedCount,
    anyAccepted: acceptedCount > 0,
    ...(lastError ? { lastError } : {}),
  };
};

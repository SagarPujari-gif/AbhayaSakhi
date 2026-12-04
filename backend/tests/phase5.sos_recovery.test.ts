import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app';
import { pool } from '../src/config/database';
import { env, validateEnvConfig } from '../src/config/env';
import { SESSION_COOKIE_NAME } from '../src/middlewares/csrf.middleware';
import {
  acknowledgeEmergencyAlert,
  acknowledgeEmergencyAlertForUser,
  calculateEmergencyRetryDelayMs,
  claimCrashOrphanedChannelRecipients,
  claimDueRealtimeRecipients,
  confirmEmergencyEvent,
  createEmergencyEvent,
  expireStaleEmergencyRecipients,
  getEmergencyEventsByUser,
  getEmergencySchemaCapabilities,
  getPendingSosAlertsForRecipientEmail,
  recordRealtimeAttemptOutcome,
  resetEmergencySchemaCapabilityCache,
  resolveVerifiedContactEmailByToken,
} from '../src/models/emergency.model';
import {
  getActivePushSubscriptionsForRecipientEmail,
  listActiveSubscriptionsForOwner,
  markPushSubscriptionFailure,
  PushSchemaPendingError,
  upsertPushSubscription,
} from '../src/models/pushSubscription.model';
import {
  deliverPendingSosAlertsForConnectedUser,
  deliverRealtimeChannelsForRecipient,
  recoverCrashOrphanedChannels,
} from '../src/services/emergencyDispatcher.service';
import {
  executeEmergencyRecoverySweep,
  isEmergencyRecoveryMonitorRunning,
  startEmergencyRecoveryMonitor,
  stopEmergencyRecoveryMonitor,
} from '../src/services/emergencyRecovery.service';
import {
  emitSosAlertToUser,
  initializeSocketServer,
} from '../src/services/socket.service';
import {
  buildEmergencyPushPayload,
  getWebPushStatus,
  sendEmergencyWebPush,
} from '../src/services/webPush.service';
import {
  mergeIncomingSosAlert,
  removeClearedSosAlerts,
  shouldRenderGlobalSosModal,
  syncPendingSosAlerts,
} from '../../client/src/utils/sosAlarmAudio';
import {
  formatRealtimeStatusLabel,
  realtimeStatusTone,
} from '../../client/src/utils/emergencyStatus';
import type { LiveSosAlert } from '../../client/src/types/auth';

const require = createRequire(__filename);
const clientIo = require('../../client/node_modules/socket.io-client') as {
  io: (url: string, opts?: Record<string, unknown>) => {
    connected: boolean;
    on: (event: string, cb: (...args: any[]) => void) => void;
    close: () => void;
    disconnect: () => void;
  };
};

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const CONTACT_USER_ID = '22222222-2222-4222-8222-222222222222';
const EVENT_ID = '33333333-3333-4333-8333-333333333333';
const RECIPIENT_ID = '44444444-4444-4444-8444-444444444444';
const TRUSTED_CONTACT_ID = '55555555-5555-4555-8555-555555555555';

describe('Phase 5: Reliable Emergency SOS Notifications, Web Push & Offline Recovery', () => {
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    const app = createApp({
      nodeEnv: 'production',
      corsOrigin: 'https://abhayasakhi.onrender.com',
      appBaseUrl: 'https://abhayasakhi.onrender.com',
    });
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    assert(address && typeof address === 'object');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await pool.end().catch(() => undefined);
  });

  it('verifies migration 016 adds push_subscriptions, recovery queue states, and safe constraints cleanly', () => {
    const sqlPath = path.resolve(
      __dirname,
      '../src/db/migrations/016_emergency_push_and_offline_recovery.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    assert.match(sql, /BEGIN;/i);
    assert.match(sql, /COMMIT;/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS push_subscriptions/i);
    assert.match(sql, /realtime_delivery_status/i);
    assert.match(sql, /'QUEUED'/);
    assert.match(sql, /'SENT_TO_PUSH_SERVICE'/);
    assert.match(sql, /'SOCKET_DELIVERED_TO_CONNECTED_SESSION'/);
    assert.match(sql, /'ACKNOWLEDGED'/);
    assert.match(sql, /'FAILED'/);
    assert.match(sql, /'EXPIRED'/);
    assert.match(sql, /'SOCKET', 'WEB_PUSH'/);
    assert.doesNotMatch(sql, /\b(DROP TABLE|TRUNCATE|DELETE FROM emergency_events)\b/i);
  });

  it('handles optional VAPID configuration cleanly and strips raw GPS coordinates from push payloads', async () => {
    const validWithoutVapid = validateEnvConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'x'.repeat(32),
      OTP_SECRET: 'y'.repeat(32),
      EMAIL_PROVIDER: 'brevo',
      BREVO_API_KEY: 'xkeysib-dummy-key',
      BREVO_SENDER_EMAIL: 'alerts@abhayasakhi.org',
      SMS_PROVIDER: 'none',
    });
    assert.equal(validWithoutVapid.success, true, 'Missing VAPID keys must not prevent startup');

    const payload = buildEmergencyPushPayload({
      eventId: EVENT_ID,
      recipientId: RECIPIENT_ID,
      senderName: 'Ananya Sharma',
      activatedAtIso: '2026-12-03T16:30:00.000Z',
      ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=testtoken123456',
    });

    assert.equal(payload.title, 'EMERGENCY SOS');
    assert.equal(payload.senderName, 'Ananya Sharma');
    assert.equal(payload.tag, `abhayasakhi-sos-${EVENT_ID}`);
    assert.match(payload.ackUrl, /\/emergency-ack\?token=/);
    const serialized = JSON.stringify(payload);
    assert.doesNotMatch(serialized, /locationLat|locationLng|12\.97|77\.59/i);

    // Web Push batch send records HTTP 201 acceptance and deactivates HTTP 410 Gone subscriptions
    const recordedSuccess: string[] = [];
    const recordedFailures: Array<{ endpoint: string; statusCode?: number }> = [];

    const prevPub = env.VAPID_PUBLIC_KEY;
    const prevPriv = env.VAPID_PRIVATE_KEY;
    (env as any).VAPID_PUBLIC_KEY = 'BTestPublicKey1234567890';
    (env as any).VAPID_PRIVATE_KEY = 'TestPrivateKey1234567890';
    try {
      assert.equal(getWebPushStatus().configured, true);

      const batch = await sendEmergencyWebPush({
        subscriptions: [
          {
            endpoint: 'https://fcm.googleapis.com/fcm/send/live-sub',
            p256dh_key: 'p256dh_valid',
            auth_secret: 'auth_valid',
          },
          {
            endpoint: 'https://fcm.googleapis.com/fcm/send/stale-sub',
            p256dh_key: 'p256dh_stale',
            auth_secret: 'auth_stale',
          },
        ],
        payload,
        transport: {
          async sendNotification(sub) {
            if (sub.endpoint.endsWith('stale-sub')) {
              const err: any = new Error('Subscription expired');
              err.statusCode = 410;
              throw err;
            }
            return { statusCode: 201 };
          },
        },
        onSuccess: async (endpoint) => {
          recordedSuccess.push(endpoint);
        },
        onFailure: async (failure) => {
          recordedFailures.push({ endpoint: failure.endpoint, statusCode: failure.statusCode });
          return { deactivated: failure.statusCode === 410 };
        },
      });

      assert.equal(batch.attemptedCount, 2);
      assert.equal(batch.acceptedCount, 1);
      assert.equal(batch.failedCount, 1);
      assert.equal(batch.deactivatedCount, 1);
      assert.equal(batch.anyAccepted, true);
      assert.deepEqual(recordedSuccess, ['https://fcm.googleapis.com/fcm/send/live-sub']);
      assert.equal(recordedFailures[0]?.statusCode, 410);
    } finally {
      (env as any).VAPID_PUBLIC_KEY = prevPub;
      (env as any).VAPID_PRIVATE_KEY = prevPriv;
    }
  });

  it('computes capped exponential backoff delays for offline recovery retries', () => {
    assert.equal(calculateEmergencyRetryDelayMs(1), 15_000);
    assert.equal(calculateEmergencyRetryDelayMs(2), 30_000);
    assert.equal(calculateEmergencyRetryDelayMs(3), 60_000);
    assert.equal(calculateEmergencyRetryDelayMs(4), 120_000);
    assert.equal(calculateEmergencyRetryDelayMs(8), 900_000);
    assert.equal(calculateEmergencyRetryDelayMs(12), 900_000);
  });

  it('Scenario A & C & D: delivers immediately via Socket.IO when online and sends privacy-safe Web Push when offline/backgrounded', async () => {
    const prevPub = env.VAPID_PUBLIC_KEY;
    const prevPriv = env.VAPID_PRIVATE_KEY;
    (env as any).VAPID_PUBLIC_KEY = 'BTestPublicKey1234567890';
    (env as any).VAPID_PRIVATE_KEY = 'TestPrivateKey1234567890';

    try {
      // Scenario A: Online contact receives targeted Socket.IO alert + authorized location check
      const emittedAlerts: Array<{ userId: string; locationAllowed: boolean; locationLat: number | null }> = [];
      const outcomesRecorded: Array<{ channel: string; outcome: string }> = [];

      const onlineRes = await deliverRealtimeChannelsForRecipient({
        eventId: EVENT_ID,
        ownerUserId: OWNER_ID,
        requesterName: 'Ananya',
        requesterPhone: '+919876543210',
        activatedAtIso: '2026-12-03T16:30:00.000Z',
        note: 'Walking home near bus stop',
        shareLocation: true,
        locationLat: 12.9716,
        locationLng: 77.5946,
        locationAccuracyMeters: 15,
        locationLabel: 'MG Road',
        recipient: {
          id: RECIPIENT_ID,
          trusted_contact_id: TRUSTED_CONTACT_ID,
          contact_name: 'Meera',
          email: 'meera@example.com',
          can_view_location_snapshot: false, // Contact permission explicitly disabled!
          push_sent_at: new Date(),
        },
        deps: {
          findVerifiedUserByEmailFn: async () => ({ id: CONTACT_USER_ID } as any),
          getConnectedCountFn: () => 1,
          emitSosAlertFn: async (uid, payload) => {
            emittedAlerts.push({
              userId: uid,
              locationAllowed: payload.locationAllowed,
              locationLat: payload.locationLat,
            });
            return { socketCount: 1, confirmed: true, timedOut: false };
          },
          getSubscriptionsFn: async () => [],
          recordOutcomeFn: async (entry) => {
            outcomesRecorded.push({ channel: entry.channel, outcome: entry.outcome });
            return 'SOCKET_DELIVERED_TO_CONNECTED_SESSION';
          },
          emitOwnerStatusFn: () => undefined,
          getSchemaCapabilitiesFn: async () => ({
            hasRealtimeRecipientColumns: true,
            hasPushSubscriptionsTable: true,
            hasWidenedAttemptStatus: true,
            hasWidenedTokenChannel: true,
          }),
        },
      });

      assert.equal(onlineRes.socketDelivered, true);
      assert.equal(onlineRes.finalStatus, 'SOCKET_DELIVERED_TO_CONNECTED_SESSION');
      assert.equal(emittedAlerts.length, 1);
      assert.equal(emittedAlerts[0].userId, CONTACT_USER_ID);
      assert.equal(emittedAlerts[0].locationAllowed, false);
      assert.equal(emittedAlerts[0].locationLat, null);
      assert.equal(outcomesRecorded[0]?.channel, 'SOCKET');

      // Scenario D: Closed / offline browser with active Web Push subscription
      const pushPayloadsSent: Array<{ title: string; rawJson: string }> = [];
      const pushOutcomes: Array<{ channel: string; outcome: string }> = [];

      const pushRes = await deliverRealtimeChannelsForRecipient({
        eventId: EVENT_ID,
        ownerUserId: OWNER_ID,
        requesterName: 'Ananya',
        requesterPhone: '+919876543210',
        activatedAtIso: '2026-12-03T16:30:00.000Z',
        note: null,
        shareLocation: true,
        locationLat: 12.9716,
        locationLng: 77.5946,
        locationAccuracyMeters: 10,
        locationLabel: 'Private Home',
        recipient: {
          id: RECIPIENT_ID,
          trusted_contact_id: TRUSTED_CONTACT_ID,
          contact_name: 'Meera',
          email: 'meera@example.com',
          can_view_location_snapshot: true,
        },
        deps: {
          findVerifiedUserByEmailFn: async () => ({ id: CONTACT_USER_ID } as any),
          getConnectedCountFn: () => 0,
          getSubscriptionsFn: async () => [
            {
              id: 'sub-1',
              user_id: CONTACT_USER_ID,
              contact_email: 'meera@example.com',
              endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
              p256dh_key: 'p256',
              auth_secret: 'auth',
              user_agent: null,
              device_label: 'Phone',
              is_active: true,
              last_success_at: null,
              last_failure_at: null,
              last_error: null,
              revoked_at: null,
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
          sendWebPushFn: async ({ payload }) => {
            pushPayloadsSent.push({ title: payload.title, rawJson: JSON.stringify(payload) });
            return {
              configured: true,
              attemptedCount: 1,
              acceptedCount: 1,
              failedCount: 0,
              deactivatedCount: 0,
              anyAccepted: true,
            };
          },
          recordOutcomeFn: async (entry) => {
            pushOutcomes.push({ channel: entry.channel, outcome: entry.outcome });
            return 'SENT_TO_PUSH_SERVICE';
          },
          emitOwnerStatusFn: () => undefined,
          getSchemaCapabilitiesFn: async () => ({
            hasRealtimeRecipientColumns: true,
            hasPushSubscriptionsTable: true,
            hasWidenedAttemptStatus: true,
            hasWidenedTokenChannel: true,
          }),
        },
      });

      assert.equal(pushRes.socketDelivered, false);
      assert.equal(pushRes.pushAttempted, true);
      assert.equal(pushRes.pushAccepted, true);
      assert.equal(pushRes.finalStatus, 'SENT_TO_PUSH_SERVICE');
      assert.equal(pushPayloadsSent[0]?.title, 'EMERGENCY SOS');
      assert.doesNotMatch(pushPayloadsSent[0]?.rawJson ?? '', /12\.9716|77\.5946|Private Home/);
    } finally {
      (env as any).VAPID_PUBLIC_KEY = prevPub;
      (env as any).VAPID_PRIVATE_KEY = prevPriv;
    }
  });

  it('Scenario B, E, F, G, H: recovers queued alerts on reconnect/sweep, skips revoked contacts, and expires stale rows', async () => {
    const recoveredRecipientIds: string[] = [];

    const sweepResult = await executeEmergencyRecoverySweep({
      expireFn: async () => 1,
      recoverOrphanedChannelsFn: async () => 0,
      claimFn: async () => [
        {
          event: {
            id: EVENT_ID,
            user_id: OWNER_ID,
            status: 'NOTIFICATIONS_ACCEPTED',
            wants_official_112: false,
            share_location: true,
            location_lat: 12.97,
            location_lng: 77.59,
            location_accuracy_meters: 20,
            location_label: 'MG Road',
            note: 'Need urgent help',
            activated_at: new Date('2026-12-03T16:30:00.000Z'),
            dispatched_at: new Date('2026-12-03T16:30:02.000Z'),
            cancelled_at: null,
            resolved_at: null,
          },
          recipient: {
            id: RECIPIENT_ID,
            event_id: EVENT_ID,
            user_id: OWNER_ID,
            trusted_contact_id: TRUSTED_CONTACT_ID,
            contact_name: 'Meera',
            relationship: 'Sister',
            email: 'meera@example.com',
            phone_number: '+919876543210',
            can_view_location_snapshot: true,
            channel: 'EMAIL',
            sms_eligible: false,
            sms_delivery_status: 'NOT_APPLICABLE',
            sms_attempt_count: 0,
            sms_last_attempt_at: null,
            sms_delivered_at: null,
            sms_provider_message_id: null,
            sms_last_error: null,
            delivery_status: 'ACCEPTED',
            attempt_count: 1,
            last_attempt_at: new Date(),
            delivered_at: null,
            acknowledged_at: null,
            last_error: null,
            realtime_delivery_status: 'QUEUED',
            realtime_attempt_count: 2,
            realtime_max_attempts: 8,
          },
        },
        {
          event: {
            id: EVENT_ID,
            user_id: OWNER_ID,
            status: 'NOTIFICATIONS_ACCEPTED',
            wants_official_112: false,
            share_location: false,
            location_lat: null,
            location_lng: null,
            location_accuracy_meters: null,
            location_label: null,
            note: null,
            activated_at: new Date('2026-12-03T16:30:00.000Z'),
            dispatched_at: new Date('2026-12-03T16:30:02.000Z'),
            cancelled_at: null,
            resolved_at: null,
          },
          recipient: {
            id: '66666666-6666-4666-8666-666666666666',
            event_id: EVENT_ID,
            user_id: OWNER_ID,
            trusted_contact_id: '77777777-7777-4777-8777-777777777777',
            contact_name: 'Revoked Contact',
            relationship: 'Friend',
            email: 'revoked@example.com',
            phone_number: null,
            can_view_location_snapshot: false,
            channel: 'EMAIL',
            sms_eligible: false,
            sms_delivery_status: 'NOT_APPLICABLE',
            sms_attempt_count: 0,
            sms_last_attempt_at: null,
            sms_delivered_at: null,
            sms_provider_message_id: null,
            sms_last_error: null,
            delivery_status: 'ACCEPTED',
            attempt_count: 1,
            last_attempt_at: new Date(),
            delivered_at: null,
            acknowledged_at: null,
            last_error: null,
            realtime_delivery_status: 'QUEUED',
            realtime_attempt_count: 1,
            realtime_max_attempts: 8,
          },
        },
      ],
      getContactFn: async (_ownerId, tcId) => {
        if (tcId === TRUSTED_CONTACT_ID) {
          return {
            id: tcId,
            contactName: 'Meera',
            email: 'meera@example.com',
            phoneNumber: '+919876543210',
            relationship: 'Sister',
            verificationStatus: 'VERIFIED',
            emailVerified: true,
            emailVerifiedAt: null,
            phoneVerified: false,
            phoneVerificationStatus: 'PENDING_SMS_PROVIDER',
            phoneVerifiedAt: null,
            smsConsent: false,
            smsConsentAt: null,
            invitationStatus: 'ACCEPTED',
            consentRespondedAt: null,
            canViewJourney: true,
            canReceiveSos: true,
            canViewLocation: true,
            isActiveTrusted: true,
            createdAt: '',
            updatedAt: '',
          };
        }
        return {
          id: tcId,
          contactName: 'Revoked Contact',
          email: 'revoked@example.com',
          phoneNumber: '+919800000000',
          relationship: 'Friend',
          verificationStatus: 'VERIFIED',
          emailVerified: true,
          emailVerifiedAt: null,
          phoneVerified: false,
          phoneVerificationStatus: 'PENDING_SMS_PROVIDER',
          phoneVerifiedAt: null,
          smsConsent: false,
          smsConsentAt: null,
          invitationStatus: 'REVOKED',
          consentRespondedAt: null,
          canViewJourney: false,
          canReceiveSos: false,
          canViewLocation: false,
          isActiveTrusted: false,
          createdAt: '',
          updatedAt: '',
        };
      },
      findOwnerFn: async () => ({ id: OWNER_ID, full_name: 'Ananya', phone_number: '+919811111111' } as any),
      deliverFn: async ({ recipient }) => {
        recoveredRecipientIds.push(recipient.id);
        return {
          socketDelivered: true,
          pushAccepted: false,
          pushAttempted: false,
          finalStatus: 'SOCKET_DELIVERED_TO_CONNECTED_SESSION',
        };
      },
    });

    assert.equal(sweepResult.expiredCount, 1);
    assert.equal(sweepResult.processedCount, 2);
    assert.equal(sweepResult.socketDeliveredCount, 1);
    assert.deepEqual(recoveredRecipientIds, [RECIPIENT_ID]);
  });

  it('deduplicates incoming alerts, clears on acknowledge/resolve, and formats all truthful statuses', () => {
    const alertA: LiveSosAlert = {
      eventId: EVENT_ID,
      recipientId: RECIPIENT_ID,
      requesterName: 'Ananya',
      requesterPhone: null,
      contactName: 'Meera',
      activatedAt: '2026-12-03T16:30:00.000Z',
      note: null,
      locationAllowed: false,
      locationLat: null,
      locationLng: null,
      locationAccuracyMeters: null,
      locationLabel: null,
      mapUrl: null,
      ackToken: 'a'.repeat(64),
      ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=aaa',
    };

    let list = mergeIncomingSosAlert([], alertA);
    list = mergeIncomingSosAlert(list, { ...alertA, ackToken: 'b'.repeat(64) });
    assert.equal(list.length, 1, 'Duplicate socket/reconnect delivery must not duplicate alarm alerts');
    assert.equal(list[0]?.ackToken, 'b'.repeat(64));

    list = removeClearedSosAlerts(list, { eventId: EVENT_ID, recipientId: RECIPIENT_ID });
    assert.equal(list.length, 0);

    for (const status of [
      'QUEUED',
      'SENT_TO_PUSH_SERVICE',
      'SOCKET_DELIVERED_TO_CONNECTED_SESSION',
      'ACKNOWLEDGED',
      'FAILED',
      'EXPIRED',
    ] as const) {
      const label = formatRealtimeStatusLabel(status);
      assert(label.includes(status), `Expected truthful status label to include ${status}`);
      assert(realtimeStatusTone(status));
    }
  });

  it('serves /sw.js with Service-Worker-Allowed and enforces auth on push/pending/ack endpoints', async () => {
    const swRes = await fetch(`${baseUrl}/sw.js`);
    const swBody = await swRes.text();
    assert.equal(swRes.status, 200);
    assert.equal(swRes.headers.get('service-worker-allowed'), '/');
    assert.equal(swRes.headers.get('cache-control'), 'no-cache, no-store, must-revalidate');
    assert.match(swBody, /EMERGENCY SOS/);

    const statusRes = await fetch(`${baseUrl}/api/emergency/push/status`);
    const statusJson = (await statusRes.json()) as Record<string, unknown>;
    assert.equal(statusRes.status, 200);
    assert.equal(statusJson['privateKey'], undefined);

    const pendingRes = await fetch(`${baseUrl}/api/emergency/pending-alerts`);
    assert.equal(pendingRes.status, 401);

    const ackRes = await fetch(`${baseUrl}/api/emergency/events/${EVENT_ID}/acknowledge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(ackRes.status, 401);

    const unauthSubRes = await fetch(`${baseUrl}/api/emergency/push/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/example',
          keys: { p256dh: 'p256dh_sample_key_1234', auth: 'auth_sample_1234' },
        },
      }),
    });
    // Either 401 (when VAPID configured) or 503 (when unconfigured in test env) — never 200
    assert(unauthSubRes.status === 401 || unauthSubRes.status === 503);
  });

  it('replaces push subscription ownership safely on shared browser takeover without COALESCE leakage', async () => {
    const endpoint = 'https://fcm.googleapis.com/fcm/send/shared-browser-device-1';
    const storedByEndpoint = new Map<
      string,
      {
        id: string;
        user_id: string | null;
        contact_email: string;
        endpoint: string;
        p256dh_key: string;
        auth_secret: string;
        user_agent: string | null;
        device_label: string | null;
        is_active: boolean;
        revoked_at: Date | null;
      }
    >();

    const capturedSql: string[] = [];
    const mockPool = {
      query: async (sql: string, params: unknown[] = []) => {
        capturedSql.push(sql);
        if (sql.includes('INSERT INTO push_subscriptions')) {
          const [userId, contactEmail, ep, p256dhKey, authSecret, userAgent, deviceLabel] = params as [
            string | null,
            string,
            string,
            string,
            string,
            string | null,
            string | null,
          ];
          const row = {
            id: 'sub-shared-1',
            user_id: userId,
            contact_email: contactEmail.trim().toLowerCase(),
            endpoint: ep,
            p256dh_key: p256dhKey,
            auth_secret: authSecret,
            user_agent: userAgent,
            device_label: deviceLabel,
            is_active: true,
            last_success_at: null,
            last_failure_at: null,
            last_error: null,
            revoked_at: null,
            created_at: new Date(),
            updated_at: new Date(),
          };
          storedByEndpoint.set(ep, row);
          return { rows: [row] };
        }
        if (sql.includes('FROM push_subscriptions ps') && sql.includes('LEFT JOIN users u')) {
          const email = String(params[0]).toLowerCase();
          const rows = Array.from(storedByEndpoint.values())
            .filter((r) => r.revoked_at === null && r.is_active && r.contact_email === email)
            .map((r) => ({
              ...r,
              owner_verified_email: r.contact_email,
            }));
          return { rows };
        }
        return { rows: [] };
      },
    };

    // First, User A registers endpoint
    await upsertPushSubscription(
      {
        userId: OWNER_ID,
        contactEmail: 'alice@example.com',
        endpoint,
        p256dhKey: 'p256dh_a',
        authSecret: 'auth_a',
        deviceLabel: 'Shared Chrome',
      },
      mockPool as any
    );

    // Second, User B signs in on the SAME browser and registers the same endpoint
    await upsertPushSubscription(
      {
        userId: CONTACT_USER_ID,
        contactEmail: 'bob@example.com',
        endpoint,
        p256dhKey: 'p256dh_b',
        authSecret: 'auth_b',
        deviceLabel: 'Shared Chrome',
      },
      mockPool as any
    );

    const upsertQuery = capturedSql.find((s) => s.includes('ON CONFLICT (endpoint) DO UPDATE'))!;
    assert(upsertQuery, 'Expected upsert SQL');
    assert.doesNotMatch(upsertQuery, /COALESCE\s*\(\s*EXCLUDED\.user_id/i);
    assert.match(upsertQuery, /user_id\s*=\s*EXCLUDED\.user_id/i);
    assert.match(upsertQuery, /contact_email\s*=\s*EXCLUDED\.contact_email/i);

    const aliceSubs = await getActivePushSubscriptionsForRecipientEmail('alice@example.com', mockPool as any);
    const bobSubs = await getActivePushSubscriptionsForRecipientEmail('bob@example.com', mockPool as any);
    assert.equal(aliceSubs.length, 0, 'Former browser user must never receive pushes after takeover');
    assert.equal(bobSubs.length, 1);
    assert.equal(bobSubs[0]?.user_id, CONTACT_USER_ID);
  });

  it('requires real Socket.IO client receipt ack, handles timeouts, and isolates per-user rooms', async () => {
    const app = createApp({
      nodeEnv: 'production',
      corsOrigin: 'https://abhayasakhi.onrender.com',
      appBaseUrl: 'https://abhayasakhi.onrender.com',
    });
    const socketServer = http.createServer(app);
    const ioServer = initializeSocketServer(socketServer, {
      nodeEnv: 'production',
      corsOrigin: 'https://abhayasakhi.onrender.com',
    });

    await new Promise<void>((resolve) => {
      socketServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = socketServer.address();
    assert(addr && typeof addr === 'object');
    const socketBaseUrl = `http://127.0.0.1:${addr.port}`;

    const originalPoolQuery = pool.query.bind(pool);
    (pool as any).query = async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM users') && params[0] === CONTACT_USER_ID) {
        return {
          rows: [
            {
              id: CONTACT_USER_ID,
              full_name: 'Meera Contact',
              email: 'meera@example.com',
              role: 'USER',
              is_verified: true,
              token_version: 0,
            },
          ],
        };
      }
      if (sql.includes('FROM users') && params[0] === OWNER_ID) {
        return {
          rows: [
            {
              id: OWNER_ID,
              full_name: 'Ananya',
              email: 'ananya@example.com',
              role: 'USER',
              is_verified: true,
              token_version: 0,
            },
          ],
        };
      }
      return { rows: [] };
    };

    try {
      const contactJwt = jwt.sign({ sub: CONTACT_USER_ID, tv: 0 }, env.JWT_SECRET, {
        algorithm: 'HS256',
        expiresIn: '5m',
      });

      const samplePayload = {
        eventId: EVENT_ID,
        recipientId: RECIPIENT_ID,
        requesterName: 'Ananya',
        requesterPhone: '+919811111111',
        contactName: 'Meera Contact',
        activatedAt: new Date().toISOString(),
        note: 'Need help',
        locationAllowed: false,
        locationLat: null,
        locationLng: null,
        locationAccuracyMeters: null,
        locationLabel: null,
        mapUrl: null,
        ackToken: 'c'.repeat(64),
        ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=' + 'c'.repeat(64),
      };

      // 1. Socket ignores receipt callback -> timeout & unconfirmed
      const silentSocket = clientIo.io(socketBaseUrl, {
        path: '/socket.io',
        transports: ['websocket', 'polling'],
        reconnection: false,
        extraHeaders: {
          Origin: 'https://abhayasakhi.onrender.com',
          Cookie: `${SESSION_COOKIE_NAME}=${contactJwt}`,
        },
      });
      await new Promise<void>((resolve, reject) => {
        silentSocket.on('connect', () => resolve());
        silentSocket.on('connect_error', reject);
      });

      let ownerAlertCountOnSilentSocket = 0;
      silentSocket.on('sos:alert', (incoming: any) => {
        if (incoming?.eventId === 'wrong-owner-evt') {
          ownerAlertCountOnSilentSocket += 1;
        }
        // Intentionally do not invoke callback for EVENT_ID to test timeout
      });

      // Cross-user room authorization check: emitting to OWNER_ID must never hit CONTACT_USER_ID
      const wrongRoomRes = await emitSosAlertToUser(
        OWNER_ID,
        { ...samplePayload, eventId: 'wrong-owner-evt' },
        undefined,
        80
      );
      assert.equal(wrongRoomRes.socketCount, 0);
      assert.equal(ownerAlertCountOnSilentSocket, 0);

      const timeoutRes = await emitSosAlertToUser(CONTACT_USER_ID, samplePayload, undefined, 120);
      assert.equal(timeoutRes.socketCount, 1);
      assert.equal(timeoutRes.confirmed, false);
      assert.equal(timeoutRes.timedOut, true);
      silentSocket.disconnect();

      // 2. Socket acknowledges receipt via callback -> confirmed: true
      const ackingSocket = clientIo.io(socketBaseUrl, {
        path: '/socket.io',
        transports: ['websocket', 'polling'],
        reconnection: false,
        extraHeaders: {
          Origin: 'https://abhayasakhi.onrender.com',
          Cookie: `${SESSION_COOKIE_NAME}=${contactJwt}`,
        },
      });
      await new Promise<void>((resolve, reject) => {
        ackingSocket.on('connect', () => resolve());
        ackingSocket.on('connect_error', reject);
      });

      ackingSocket.on('sos:alert', (incoming: any, cb?: (ack: any) => void) => {
        cb?.({ received: true, eventId: incoming.eventId, recipientId: incoming.recipientId });
      });

      const confirmedRes = await emitSosAlertToUser(CONTACT_USER_ID, samplePayload, undefined, 500);
      assert.equal(confirmedRes.socketCount, 1);
      assert.equal(confirmedRes.confirmed, true);
      assert.equal(confirmedRes.timedOut, false);
      ackingSocket.disconnect();

      // 3. Offline HTTP sync (0 connected sockets) must NOT record SOCKET_DELIVERED_TO_CONNECTED_SESSION
      const offlineRecorded: string[] = [];
      const offlinePending = await deliverPendingSosAlertsForConnectedUser(CONTACT_USER_ID, undefined, {
        findUserByIdFn: async () =>
          ({ id: CONTACT_USER_ID, email: 'meera@example.com', is_verified: true }) as any,
        getPendingFn: async () => [
          {
            eventId: EVENT_ID,
            recipientId: RECIPIENT_ID,
            ownerUserId: OWNER_ID,
            requesterName: 'Ananya',
            requesterPhone: null,
            contactName: 'Meera',
            activatedAt: new Date().toISOString(),
            note: null,
            locationAllowed: false,
            locationLat: null,
            locationLng: null,
            locationAccuracyMeters: null,
            locationLabel: null,
            realtimeDeliveryStatus: 'QUEUED',
            realtimeAttemptCount: 1,
            expiresAt: null,
          },
        ],
        getConnectedCountFn: () => 0,
        emitSosAlertFn: async () => ({ socketCount: 0, confirmed: false, timedOut: false }),
        recordOutcomeFn: async (p) => {
          offlineRecorded.push(p.outcome);
          return p.outcome;
        },
        emitOwnerStatusFn: () => undefined,
      });
      assert.equal(offlinePending.length, 1);
      assert.equal(
        offlineRecorded.length,
        0,
        'HTTP sync without live socket confirmation must not record SOCKET_DELIVERED_TO_CONNECTED_SESSION'
      );
    } finally {
      (pool as any).query = originalPoolQuery;
      ioServer.close();
      await new Promise<void>((resolve) => {
        socketServer.close(() => resolve());
      });
    }
  });

  it('handles Web Push 404/410 permanent revocation vs 429/5xx/timeout transient retry without double-push', async () => {
    const deactivatedEndpoints: string[] = [];
    const transientEndpoints: string[] = [];

    const subs = [
      {
        id: 'sub-gone-410',
        user_id: CONTACT_USER_ID,
        contact_email: 'meera@example.com',
        endpoint: 'https://push.example/gone-410',
        p256dh_key: 'p1',
        auth_secret: 'a1',
        user_agent: null,
        device_label: 'Old Tab',
        is_active: true,
        last_success_at: null,
        last_failure_at: null,
        last_error: null,
        revoked_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        id: 'sub-notfound-404',
        user_id: CONTACT_USER_ID,
        contact_email: 'meera@example.com',
        endpoint: 'https://push.example/notfound-404',
        p256dh_key: 'p2',
        auth_secret: 'a2',
        user_agent: null,
        device_label: 'Stale Tab',
        is_active: true,
        last_success_at: null,
        last_failure_at: null,
        last_error: null,
        revoked_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        id: 'sub-rate-429',
        user_id: CONTACT_USER_ID,
        contact_email: 'meera@example.com',
        endpoint: 'https://push.example/rate-429',
        p256dh_key: 'p3',
        auth_secret: 'a3',
        user_agent: null,
        device_label: 'Mobile',
        is_active: true,
        last_success_at: null,
        last_failure_at: null,
        last_error: null,
        revoked_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        id: 'sub-server-503',
        user_id: CONTACT_USER_ID,
        contact_email: 'meera@example.com',
        endpoint: 'https://push.example/server-503',
        p256dh_key: 'p4',
        auth_secret: 'a4',
        user_agent: null,
        device_label: 'Desktop',
        is_active: true,
        last_success_at: null,
        last_failure_at: null,
        last_error: null,
        revoked_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      },
    ];

    const batch = await sendEmergencyWebPush({
      subscriptions: subs,
      payload: buildEmergencyPushPayload({
        eventId: EVENT_ID,
        recipientId: RECIPIENT_ID,
        senderName: 'Ananya',
        activatedAtIso: new Date().toISOString(),
        ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=x',
      }),
      transport: {
        sendNotification: async (sub) => {
          if (sub.endpoint.endsWith('gone-410')) {
            const e: any = new Error('Gone');
            e.statusCode = 410;
            throw e;
          }
          if (sub.endpoint.endsWith('notfound-404')) {
            const e: any = new Error('Not Found');
            e.statusCode = 404;
            throw e;
          }
          if (sub.endpoint.endsWith('rate-429')) {
            const e: any = new Error('Too Many Requests');
            e.statusCode = 429;
            throw e;
          }
          const e: any = new Error('Gateway Timeout');
          e.statusCode = 503;
          throw e;
        },
      },
      onSuccess: async () => undefined,
      onFailure: async ({ endpoint, statusCode }) => {
        const deactivated = statusCode === 404 || statusCode === 410;
        if (deactivated) {
          deactivatedEndpoints.push(endpoint);
        } else {
          transientEndpoints.push(endpoint);
        }
        return { deactivated };
      },
    });

    assert.equal(batch.anyAccepted, false);
    assert.equal(batch.deactivatedCount, 2);
    assert.equal(batch.failedCount, 4);
    assert.deepEqual(deactivatedEndpoints, [
      'https://push.example/gone-410',
      'https://push.example/notfound-404',
    ]);
    assert.deepEqual(transientEndpoints, [
      'https://push.example/rate-429',
      'https://push.example/server-503',
    ]);
    assert(batch.lastError && batch.lastError.includes('503'));

    // Verify markPushSubscriptionFailure helper signature behavior for 410 vs 503
    assert.equal(typeof markPushSubscriptionFailure, 'function');

    // Push-once idempotency when push_sent_at already set
    let repeatPushCalled = false;
    const repeatedRes = await deliverRealtimeChannelsForRecipient({
      eventId: EVENT_ID,
      ownerUserId: OWNER_ID,
      requesterName: 'Ananya',
      requesterPhone: null,
      activatedAtIso: new Date().toISOString(),
      note: null,
      shareLocation: false,
      locationLat: null,
      locationLng: null,
      locationAccuracyMeters: null,
      locationLabel: null,
      recipient: {
        id: RECIPIENT_ID,
        email: 'meera@example.com',
        contact_name: 'Meera',
        can_view_location_snapshot: false,
        realtime_delivery_status: 'SENT_TO_PUSH_SERVICE',
        push_sent_at: new Date(),
      },
      deps: {
        findVerifiedUserByEmailFn: async () => null,
        isWebPushConfiguredFn: () => true,
        getSubscriptionsFn: async () => subs,
        sendWebPushFn: async () => {
          repeatPushCalled = true;
          return {
            configured: true,
            attemptedCount: 0,
            acceptedCount: 0,
            failedCount: 0,
            deactivatedCount: 0,
            anyAccepted: true,
          };
        },
        recordOutcomeFn: async () => 'SENT_TO_PUSH_SERVICE',
        emitOwnerStatusFn: () => undefined,
        getSchemaCapabilitiesFn: async () => ({
          hasRealtimeRecipientColumns: true,
          hasPushSubscriptionsTable: true,
          hasWidenedAttemptStatus: true,
          hasWidenedTokenChannel: true,
        }),
      },
    });
    assert.equal(repeatPushCalled, false, 'Already pushed recipient must not re-spam Web Push');
    assert.equal(repeatedRes.pushAttempted, false);
  });

  it('recovers crash-orphaned QUEUED/SENDING channels idempotently while checking live eligibility', async () => {
    const queries: string[] = [];
    const mockEvent = {
      id: EVENT_ID,
      user_id: OWNER_ID,
      status: 'DISPATCHING',
      share_location: true,
      location_lat: 12.97,
      location_lng: 77.59,
      location_accuracy_meters: 10,
      location_label: 'Bengaluru',
      note: 'SOS',
      activated_at: new Date(),
    };
    const mockRec = {
      id: RECIPIENT_ID,
      event_id: EVENT_ID,
      user_id: OWNER_ID,
      trusted_contact_id: TRUSTED_CONTACT_ID,
      contact_name: 'Meera',
      email: 'meera@example.com',
      phone_number: '+919800000001',
      delivery_status: 'ACCEPTED',
      attempt_count: 1,
      sms_eligible: true,
      sms_delivery_status: 'SENDING',
      sms_attempt_count: 2,
      can_view_location_snapshot: true,
      realtime_delivery_status: 'SENT_TO_PUSH_SERVICE',
      realtime_attempt_count: 1,
      realtime_max_attempts: 8,
    };

    const mockPool = {
      connect: async () => ({
        query: async (sql: string) => {
          queries.push(sql);
          if (sql.includes('FOR UPDATE OF eer SKIP LOCKED')) {
            return {
              rows: [{ recipient_id: RECIPIENT_ID, need_email: false, need_sms: true }],
            };
          }
          if (sql.includes('UPDATE emergency_event_recipients')) {
            return { rows: [mockRec] };
          }
          if (sql.includes('FROM emergency_events WHERE id = ANY')) {
            return { rows: [mockEvent] };
          }
          return { rows: [] };
        },
        release: () => undefined,
      }),
    };

    const claimed = await claimCrashOrphanedChannelRecipients(10, mockPool as any);
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0]?.retryEmail, false, 'Accepted Email must never be marked for retry');
    assert.equal(claimed[0]?.retrySms, true, 'Stuck SMS SENDING channel must be claimed for retry');
    const claimSql = queries.find((q) => q.includes('FOR UPDATE OF eer SKIP LOCKED'))!;
    assert.match(claimSql, /FOR UPDATE OF eer SKIP LOCKED/i);
    assert.match(claimSql, /COALESCE\(eer\.sms_last_attempt_at,\s*eer\.created_at\)\s*<=\s*NOW\(\)\s*-\s*INTERVAL\s*'45 seconds'/i);

    const dispatchedCalls: Array<{ email: boolean; sms: boolean; allowLocation: boolean }> = [];
    const recoveredCount = await recoverCrashOrphanedChannels({
      claimOrphanedFn: async () => claimed,
      findOwnerFn: async () => ({ id: OWNER_ID, full_name: 'Ananya', phone_number: null } as any),
      getContactFn: async () =>
        ({
          id: TRUSTED_CONTACT_ID,
          emailVerified: true,
          invitationStatus: 'ACCEPTED',
          canReceiveSos: true,
          canViewLocation: false, // live permission revoked!
        }) as any,
      deliverSingleFn: async (args) => {
        dispatchedCalls.push({
          email: args.dispatchEmail,
          sms: args.dispatchSms,
          allowLocation: args.recipient.can_view_location_snapshot,
        });
        return { emailOk: false, smsOk: true };
      },
    });
    assert.equal(recoveredCount, 1);
    assert.deepEqual(dispatchedCalls, [{ email: false, sms: true, allowLocation: false }]);

    // Recovery monitor schedules startup sweep + interval and clears timers cleanly
    assert.equal(isEmergencyRecoveryMonitorRunning(), false);
    assert.equal(startEmergencyRecoveryMonitor(), true);
    assert.equal(isEmergencyRecoveryMonitorRunning(), true);
    stopEmergencyRecoveryMonitor();
    assert.equal(isEmergencyRecoveryMonitorRunning(), false);
  });

  it('enforces max 8 realtime retries, FOR UPDATE SKIP LOCKED, and separate delivery_status vs ack', async () => {
    const captured: string[] = [];
    const mockPool = {
      connect: async () => ({
        query: async (sql: string) => {
          captured.push(sql);
          if (sql.includes('SELECT eer.id AS recipient_id')) {
            return { rows: [] };
          }
          if (sql.includes('UPDATE emergency_event_recipients')) {
            return { rows: [{ realtime_delivery_status: 'FAILED' }] };
          }
          return { rows: [] };
        },
        release: () => undefined,
      }),
    };

    await claimDueRealtimeRecipients(15, mockPool as any);
    const dueSql = captured.find((q) => q.includes('SELECT eer.id AS recipient_id'))!;
    assert.match(dueSql, /eer\.acknowledged_at IS NULL/i);
    assert.match(dueSql, /eer\.realtime_attempt_count < eer\.realtime_max_attempts/i);
    assert.match(dueSql, /FOR UPDATE OF eer SKIP LOCKED/i);

    const outcome = await recordRealtimeAttemptOutcome(
      {
        recipientId: RECIPIENT_ID,
        eventId: EVENT_ID,
        channel: 'WEB_PUSH',
        attemptNumber: 8,
        outcome: 'FAILED',
        errorMessage: '503 on attempt 8',
      },
      mockPool as any
    );
    assert.equal(outcome, 'FAILED');
    const updateSql = captured.find((q) => q.includes('UPDATE emergency_event_recipients'))!;
    assert.match(updateSql, /WHEN realtime_attempt_count >= realtime_max_attempts THEN NULL/i);
  });

  it('keeps two recipients acknowledgements independent, rejects cross-recipient/cancelled/resolved/expired tokens, and preserves FAILED email status', async () => {
    const rec2Id = '66666666-6666-4666-8666-666666666666';
    const state = new Map([
      [
        'rec1',
        {
          id: RECIPIENT_ID,
          event_id: EVENT_ID,
          user_id: OWNER_ID,
          contact_name: 'Meera',
          email: 'meera@example.com',
          delivery_status: 'FAILED', // Email failed! Must remain FAILED after ack
          realtime_delivery_status: 'SENT_TO_PUSH_SERVICE',
          acknowledged_at: null as Date | null,
          ack_token_expires_at: new Date(Date.now() + 3600_000),
          expires_at: new Date(Date.now() + 3600_000),
          event_status: 'FAILED',
          requester_name: 'Ananya',
          token_expires_at: null as Date | null,
        },
      ],
      [
        'rec2',
        {
          id: rec2Id,
          event_id: EVENT_ID,
          user_id: OWNER_ID,
          contact_name: 'Kavya',
          email: 'kavya@example.com',
          delivery_status: 'ACCEPTED',
          realtime_delivery_status: 'QUEUED',
          acknowledged_at: null as Date | null,
          ack_token_expires_at: new Date(Date.now() + 3600_000),
          expires_at: new Date(Date.now() + 3600_000),
          event_status: 'PARTIAL',
          requester_name: 'Ananya',
          token_expires_at: null as Date | null,
        },
      ],
    ]);

    let attemptInserts = 0;
    let activityCalls = 0;
    const mockDb = {
      connect: async () => ({
        query: async (sql: string, params: unknown[] = []) => {
          if (sql.includes('FOR UPDATE OF eer')) {
            if (sql.includes('LOWER(eer.email)')) {
              const targetEmail = String(params[1]).toLowerCase();
              const match = Array.from(state.values()).find((r) => r.email === targetEmail);
              return { rows: match ? [match] : [] };
            }
            return { rows: [state.get('rec1')!] };
          }
          if (sql.includes('UPDATE emergency_event_recipients')) {
            assert.doesNotMatch(
              sql,
              /SET[^;]*\bdelivery_status\s*=\s*'ACKNOWLEDGED'/i,
              'New acknowledgements must preserve delivery_status (EMAIL history) untouched'
            );
            const targetId = params[0];
            const row = Array.from(state.values()).find((r) => r.id === targetId)!;
            if (!row.acknowledged_at) row.acknowledged_at = new Date();
            row.realtime_delivery_status = 'ACKNOWLEDGED';
            return { rows: [{ acknowledged_at: row.acknowledged_at }] };
          }
          if (sql.includes('INSERT INTO emergency_notification_attempts')) {
            attemptInserts += 1;
            return { rows: [] };
          }
          if (sql.includes('SELECT email FROM emergency_event_recipients')) {
            return { rows: [{ email: 'meera@example.com' }] };
          }
          return { rows: [] };
        },
        release: () => undefined,
      }),
    };

    // 1. Cross-recipient IDOR blocked (unknown user cannot ack Meera's or Kavya's alert)
    const idorAttempt = await acknowledgeEmergencyAlertForUser(
      { userId: 'stranger-id', userEmail: 'stranger@example.com', eventId: EVENT_ID },
      mockDb as any,
      async () => {
        activityCalls += 1;
      }
    );
    assert.equal(idorAttempt.success, false);
    if (!idorAttempt.success) assert.equal(idorAttempt.code, 'NOT_FOUND');

    // 2. First ack for Rec1 updates Rec1 cleanly, keeps delivery_status='FAILED', leaves Rec2 pending
    const firstAck = await acknowledgeEmergencyAlertForUser(
      { userId: CONTACT_USER_ID, userEmail: 'meera@example.com', eventId: EVENT_ID },
      mockDb as any,
      async () => {
        activityCalls += 1;
      }
    );
    assert.equal(firstAck.success, true);
    assert.equal(state.get('rec1')!.delivery_status, 'FAILED');
    assert.equal(state.get('rec1')!.realtime_delivery_status, 'ACKNOWLEDGED');
    assert.equal(state.get('rec2')!.acknowledged_at, null, 'Second recipient must stay unacknowledged');
    assert.equal(attemptInserts, 1);
    assert.equal(activityCalls, 1);

    // 3. Repeat/reused ack does NOT duplicate notification attempt or activity rows
    const repeatTokenAck = await acknowledgeEmergencyAlert('t'.repeat(40), mockDb as any, async () => {
      activityCalls += 1;
    });
    assert.equal(repeatTokenAck.success, true);
    assert.equal(attemptInserts, 1);
    assert.equal(activityCalls, 1);

    // 4. Cancelled, Resolved, and Expired ack tokens rejected cleanly
    state.get('rec1')!.event_status = 'CANCELLED';
    const cancelledRes = await acknowledgeEmergencyAlert('t'.repeat(40), mockDb as any);
    assert.equal(cancelledRes.success, false);

    state.get('rec1')!.event_status = 'RESOLVED';
    const resolvedRes = await acknowledgeEmergencyAlert('t'.repeat(40), mockDb as any);
    assert.equal(resolvedRes.success, false);

    state.get('rec1')!.event_status = 'DISPATCHING';
    state.get('rec1')!.ack_token_expires_at = new Date(Date.now() - 10_000);
    const expiredRes = await acknowledgeEmergencyAlert('t'.repeat(40), mockDb as any);
    assert.equal(expiredRes.success, false);

    // 5. Token push resolver SQL checks active event & live trusted_contacts permission
    const tokenResolverSql: string[] = [];
    const resolvedEmail = await resolveVerifiedContactEmailByToken(
      { ackToken: 'k'.repeat(40), invitationToken: 'm'.repeat(40) },
      {
        query: async (sql: string) => {
          tokenResolverSql.push(sql);
          return { rows: [] };
        },
      } as any
    );
    assert.equal(resolvedEmail, null);
    const ackLookupSql = tokenResolverSql.find((s) => s.includes('FROM emergency_event_recipients'));
    const invLookupSql = tokenResolverSql.find((s) => s.includes('FROM contact_invitations'));
    assert(ackLookupSql, 'Expected acknowledgement token SQL query');
    assert(invLookupSql, 'Expected invitation token SQL query');
    assert.match(ackLookupSql, /ee\.status NOT IN \('CANCELLED', 'RESOLVED'\)/i);
    assert.match(ackLookupSql, /tc\.can_receive_sos = TRUE/i);
    assert.match(invLookupSql, /ci\.responded_at IS NOT NULL/i);
    assert.match(invLookupSql, /ci\.decision = 'ACCEPTED'/i);
    assert.match(invLookupSql, /LOWER\(ci\.email\) = LOWER\(tc\.email\)/i);
    assert.match(invLookupSql, /tc\.can_receive_sos = TRUE/i);
    assert.match(invLookupSql, /ci\.expires_at IS NULL OR ci\.expires_at > NOW\(\)/i);

    // 6. Pending alerts SQL explicitly checks eer.acknowledged_at IS NULL
    const pendingSql: string[] = [];
    await getPendingSosAlertsForRecipientEmail('meera@example.com', {
      query: async (sql: string) => {
        pendingSql.push(sql);
        return { rows: [] };
      },
    } as any);
    const pendingLookupSql = pendingSql.find((s) => s.includes('FROM emergency_event_recipients'));
    assert(pendingLookupSql, 'Expected pending SOS SQL query');
    assert.match(pendingLookupSql, /eer\.acknowledged_at IS NULL/i);
  });

  it('suppresses global SOS modal & siren on /emergency-ack and refreshes ackTokens cleanly', () => {
    assert.equal(shouldRenderGlobalSosModal('/emergency-ack', 2), false);
    assert.equal(shouldRenderGlobalSosModal('/dashboard', 2), true);
    assert.equal(shouldRenderGlobalSosModal('/dashboard', 0), false);

    const baseAlert: LiveSosAlert = {
      eventId: EVENT_ID,
      recipientId: RECIPIENT_ID,
      requesterName: 'Ananya',
      requesterPhone: null,
      contactName: 'Meera',
      activatedAt: '2026-12-03T16:30:00.000Z',
      note: null,
      locationAllowed: false,
      locationLat: null,
      locationLng: null,
      locationAccuracyMeters: null,
      locationLabel: null,
      mapUrl: null,
      ackToken: 'old-token',
      ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=old-token',
    };

    const synced = syncPendingSosAlerts([baseAlert], [
      {
        ...baseAlert,
        ackToken: 'fresh-token',
        ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=fresh-token',
      },
    ]);
    assert.equal(synced.length, 1);
    assert.equal(synced[0]?.ackToken, 'fresh-token');
  });

  it('verifies migration 016 drops channel constraint dynamically and makes backfill repeat-safe', () => {
    const sqlPath = path.resolve(
      __dirname,
      '../src/db/migrations/016_emergency_push_and_offline_recovery.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    assert.match(sql, /FROM pg_constraint/i);
    assert.match(sql, /ALTER TABLE emergency_recipient_tokens DROP CONSTRAINT/i);
    assert.doesNotMatch(sql, /DROP CONSTRAINT IF EXISTS emergency_recipient_tokens_channel_check/i);
    assert.match(sql, /AND eer\.realtime_delivery_status = 'QUEUED'/i);
    assert.match(sql, /eer\.acknowledged_at IS NOT NULL/i);
  });

  it('deduplicates concurrent pending-alert sync across HTTP/Socket/sync-pending and guards DB row transition', async () => {
    let liveRealtimeStatus: 'QUEUED' | 'SOCKET_DELIVERED_TO_CONNECTED_SESSION' = 'QUEUED';
    let attemptInsertCount = 0;

    const results = await Promise.all([
      deliverPendingSosAlertsForConnectedUser(CONTACT_USER_ID, undefined, {
        findUserByIdFn: async () =>
          ({ id: CONTACT_USER_ID, email: 'meera@example.com', is_verified: true }) as any,
        getPendingFn: async () => [
          {
            eventId: EVENT_ID,
            recipientId: RECIPIENT_ID,
            ownerUserId: OWNER_ID,
            requesterName: 'Ananya',
            requesterPhone: null,
            contactName: 'Meera',
            activatedAt: new Date().toISOString(),
            note: null,
            locationAllowed: false,
            locationLat: null,
            locationLng: null,
            locationAccuracyMeters: null,
            locationLabel: null,
            realtimeDeliveryStatus: liveRealtimeStatus,
            realtimeAttemptCount: 1,
            expiresAt: null,
          },
        ],
        getConnectedCountFn: () => 1,
        emitSosAlertFn: async () => {
          await new Promise((r) => setTimeout(r, 15));
          return { socketCount: 1, confirmed: true, timedOut: false };
        },
        recordOutcomeFn: async (p) => {
          assert.equal(p.onlyIfNotSocketDelivered, true);
          attemptInsertCount += 1;
          liveRealtimeStatus = 'SOCKET_DELIVERED_TO_CONNECTED_SESSION';
          return 'SOCKET_DELIVERED_TO_CONNECTED_SESSION';
        },
        emitOwnerStatusFn: () => undefined,
      }),
      deliverPendingSosAlertsForConnectedUser(CONTACT_USER_ID, undefined, {
        findUserByIdFn: async () =>
          ({ id: CONTACT_USER_ID, email: 'meera@example.com', is_verified: true }) as any,
        getPendingFn: async () => [
          {
            eventId: EVENT_ID,
            recipientId: RECIPIENT_ID,
            ownerUserId: OWNER_ID,
            requesterName: 'Ananya',
            requesterPhone: null,
            contactName: 'Meera',
            activatedAt: new Date().toISOString(),
            note: null,
            locationAllowed: false,
            locationLat: null,
            locationLng: null,
            locationAccuracyMeters: null,
            locationLabel: null,
            realtimeDeliveryStatus: liveRealtimeStatus,
            realtimeAttemptCount: 1,
            expiresAt: null,
          },
        ],
        getConnectedCountFn: () => 1,
        emitSosAlertFn: async () => ({ socketCount: 1, confirmed: true, timedOut: false }),
        recordOutcomeFn: async () => {
          attemptInsertCount += 1;
          return 'SOCKET_DELIVERED_TO_CONNECTED_SESSION';
        },
        emitOwnerStatusFn: () => undefined,
      }),
    ]);

    assert.equal(results.length, 2);
    assert.equal(results[0]?.length, 1);
    assert.equal(results[1]?.length, 1);
    assert.equal(attemptInsertCount, 1, 'Serialized concurrent sync must record only one SOCKET attempt');

    // Cross-process DB FOR UPDATE guard skips duplicate attempt & token inserts when already delivered
    let sqlAttemptInserts = 0;
    let sqlTokenInserts = 0;
    const status = await recordRealtimeAttemptOutcome(
      {
        recipientId: RECIPIENT_ID,
        eventId: EVENT_ID,
        channel: 'SOCKET',
        attemptNumber: 1,
        outcome: 'SOCKET_DELIVERED_TO_CONNECTED_SESSION',
        ackTokenHash: 'hash-should-not-insert',
        ackTokenExpiresAt: new Date(Date.now() + 3600_000),
        onlyIfNotSocketDelivered: true,
      },
      {
        connect: async () => ({
          query: async (sql: string) => {
            if (sql.includes('FOR UPDATE')) {
              return { rows: [{ realtime_delivery_status: 'SOCKET_DELIVERED_TO_CONNECTED_SESSION' }] };
            }
            if (sql.includes('INSERT INTO emergency_notification_attempts')) {
              sqlAttemptInserts += 1;
            }
            if (sql.includes('INSERT INTO emergency_recipient_tokens')) {
              sqlTokenInserts += 1;
            }
            return { rows: [] };
          },
          release: () => undefined,
        }),
      } as any
    );

    assert.equal(status, 'SOCKET_DELIVERED_TO_CONNECTED_SESSION');
    assert.equal(sqlAttemptInserts, 0);
    assert.equal(sqlTokenInserts, 0);
  });

  it('prevents SOS 500 internal error on pre-016 Neon schema and widens notification status/channel columns in Migration 016', async () => {
    const sqlPath = path.resolve(
      __dirname,
      '../src/db/migrations/016_emergency_push_and_offline_recovery.sql'
    );
    const migrationSql = fs.readFileSync(sqlPath, 'utf8');
    assert.match(migrationSql, /ALTER TABLE emergency_notification_attempts[\s\S]*ALTER COLUMN status TYPE VARCHAR\(48\)/i);
    assert.match(migrationSql, /ALTER TABLE emergency_recipient_tokens[\s\S]*ALTER COLUMN channel TYPE VARCHAR\(16\)/i);

    const pre016SchemaRows = [
      { table_name: 'emergency_event_recipients', column_name: 'id', character_maximum_length: null },
      { table_name: 'emergency_event_recipients', column_name: 'delivery_status', character_maximum_length: 20 },
      { table_name: 'emergency_event_recipients', column_name: 'sms_delivery_status', character_maximum_length: 25 },
      { table_name: 'emergency_notification_attempts', column_name: 'status', character_maximum_length: 20 },
      { table_name: 'emergency_recipient_tokens', column_name: 'channel', character_maximum_length: 10 },
    ];

    const executedSql: string[] = [];
    const createdEventRow = {
      id: EVENT_ID,
      user_id: OWNER_ID,
      status: 'CONFIRMATION_PENDING',
      wants_official_112: false,
      share_location: false,
      location_lat: null,
      location_lng: null,
      location_accuracy_meters: null,
      location_label: null,
      note: 'Test SOS',
      activated_at: new Date(),
      dispatched_at: null,
      cancelled_at: null,
      resolved_at: null,
    };
    const baseRecRow = {
      id: RECIPIENT_ID,
      event_id: EVENT_ID,
      user_id: OWNER_ID,
      trusted_contact_id: TRUSTED_CONTACT_ID,
      contact_name: 'Meera',
      relationship: 'Sister',
      email: 'meera@example.com',
      phone_number: '+919811111111',
      can_view_location_snapshot: false,
      channel: 'EMAIL',
      sms_eligible: false,
      sms_delivery_status: 'NOT_APPLICABLE',
      sms_attempt_count: 0,
      sms_last_attempt_at: null,
      sms_delivered_at: null,
      sms_provider_message_id: null,
      sms_last_error: null,
      delivery_status: 'PENDING',
      attempt_count: 0,
      last_attempt_at: null,
      delivered_at: null,
      acknowledged_at: null,
      last_error: null,
    };

    const pre016Pool = {
      query: async (sql: string) => {
        executedSql.push(sql);
        if (sql.includes('FROM information_schema.columns')) {
          return { rows: pre016SchemaRows };
        }
        if (sql.includes('FROM emergency_events')) {
          return { rows: [{ ...createdEventRow, status: 'NOTIFICATIONS_QUEUED' }] };
        }
        if (sql.includes('FROM emergency_event_recipients')) {
          assert.doesNotMatch(sql, /\brealtime_delivery_status\b/i);
          assert.doesNotMatch(sql, /\bexpires_at\b/i);
          return { rows: [{ ...baseRecRow, delivery_status: 'QUEUED' }] };
        }
        return { rows: [] };
      },
      connect: async () => ({
        query: async (sql: string) => {
          executedSql.push(sql);
          if (sql.includes('FROM information_schema.columns')) {
            return { rows: pre016SchemaRows };
          }
          if (sql.includes('FROM trusted_contacts')) {
            return {
              rows: [
                {
                  id: TRUSTED_CONTACT_ID,
                  contact_name: 'Meera',
                  relationship: 'Sister',
                  email: 'meera@example.com',
                  phone_number: '+919811111111',
                  email_verified: true,
                  phone_verified: false,
                  sms_consent: false,
                  invitation_status: 'ACCEPTED',
                  can_receive_sos: true,
                  can_view_location: false,
                },
              ],
            };
          }
          if (sql.includes('FROM emergency_events') && sql.includes('FOR UPDATE')) {
            return { rows: [createdEventRow] };
          }
          if (sql.includes('INSERT INTO emergency_events')) {
            return { rows: [createdEventRow] };
          }
          if (sql.includes('INSERT INTO emergency_event_recipients')) {
            assert.doesNotMatch(sql, /\brealtime_delivery_status\b/i);
            assert.doesNotMatch(sql, /\bexpires_at\b/i);
            return { rows: [baseRecRow] };
          }
          if (sql.includes('SELECT count(*) FROM emergency_event_recipients')) {
            return { rows: [{ count: '1' }] };
          }
          if (sql.includes('UPDATE emergency_events')) {
            return { rows: [{ ...createdEventRow, status: 'NOTIFICATIONS_QUEUED' }] };
          }
          if (sql.includes('UPDATE emergency_event_recipients')) {
            assert.doesNotMatch(sql, /\brealtime_delivery_status\b/i);
            assert.doesNotMatch(sql, /\bexpires_at\b/i);
            return { rows: [] };
          }
          if (sql.includes('FROM emergency_event_recipients')) {
            assert.doesNotMatch(sql, /\brealtime_delivery_status\b/i);
            return { rows: [{ ...baseRecRow, delivery_status: 'QUEUED' }] };
          }
          return { rows: [] };
        },
        release: () => undefined,
      }),
    };

    resetEmergencySchemaCapabilityCache();
    const caps = await getEmergencySchemaCapabilities(pre016Pool as any);
    assert.equal(caps.hasRealtimeRecipientColumns, false);
    assert.equal(caps.hasPushSubscriptionsTable, false);
    assert.equal(caps.hasWidenedAttemptStatus, false);

    // 1. SOS creation + confirmation + listing succeed on pre-016 Neon without 500 error
    const created = await createEmergencyEvent(
      OWNER_ID,
      {
        idempotencyKey: 'pre016-key-123456',
        selectedContactIds: [TRUSTED_CONTACT_ID],
        wantsOfficial112: false,
        shareLocation: false,
        note: 'Test SOS',
        mode: 'CONFIRMATION_PENDING',
      },
      pre016Pool as any,
      async () => undefined
    );
    assert.equal(created.success, true);
    if (created.success) {
      assert.equal(created.event.recipients?.[0]?.realtimeDeliveryStatus, 'NOT_APPLICABLE');
    }

    const confirmed = await confirmEmergencyEvent(
      OWNER_ID,
      EVENT_ID,
      pre016Pool as any,
      async () => undefined
    );
    assert.equal(confirmed.success, true);

    const history = await getEmergencyEventsByUser(OWNER_ID, 10, pre016Pool as any);
    assert.equal(history.length, 1);
    assert.equal(history[0]?.recipients?.[0]?.realtimeDeliveryStatus, 'NOT_APPLICABLE');
    assert.equal(formatRealtimeStatusLabel(history[0]?.recipients?.[0]?.realtimeDeliveryStatus), 'NOT_APPLICABLE');

    // 2. Realtime recovery, pending alerts, and push lookups degrade gracefully on pre-016
    assert.equal(await expireStaleEmergencyRecipients(pre016Pool as any), 0);
    assert.deepEqual(await claimDueRealtimeRecipients(10, pre016Pool as any), []);
    assert.deepEqual(await getPendingSosAlertsForRecipientEmail('meera@example.com', pre016Pool as any), []);
    assert.deepEqual(
      await listActiveSubscriptionsForOwner({ userId: CONTACT_USER_ID }, pre016Pool as any),
      []
    );
    assert.deepEqual(
      await getActivePushSubscriptionsForRecipientEmail('meera@example.com', pre016Pool as any),
      []
    );

    await assert.rejects(
      () =>
        upsertPushSubscription(
          {
            userId: CONTACT_USER_ID,
            contactEmail: 'meera@example.com',
            endpoint: 'https://push.example/device',
            p256dhKey: 'p256_valid_key_123',
            authSecret: 'auth_valid_key_123',
          },
          pre016Pool as any
        ),
      (err: unknown) => err instanceof PushSchemaPendingError && err.statusCode === 503
    );

    const rtPre016 = await deliverRealtimeChannelsForRecipient({
      eventId: EVENT_ID,
      ownerUserId: OWNER_ID,
      requesterName: 'Ananya',
      requesterPhone: null,
      activatedAtIso: new Date().toISOString(),
      note: null,
      shareLocation: false,
      locationLat: null,
      locationLng: null,
      locationAccuracyMeters: null,
      locationLabel: null,
      recipient: {
        id: RECIPIENT_ID,
        email: 'meera@example.com',
        contact_name: 'Meera',
        can_view_location_snapshot: false,
      },
      deps: {
        getSchemaCapabilitiesFn: async () => caps,
      },
    });
    assert.equal(rtPre016.finalStatus, 'NOT_APPLICABLE');

    // 3. Even if 016 columns exist while status VARCHAR(20) wasn't widened, 37-char attempt insert is guarded safely
    let attemptInsertHit = false;
    const unWidenedPool = {
      query: async (sql: string) => {
        if (sql.includes('FROM information_schema.columns')) {
          return {
            rows: [
              ...pre016SchemaRows,
              { table_name: 'emergency_event_recipients', column_name: 'realtime_delivery_status', character_maximum_length: 48 },
              { table_name: 'emergency_event_recipients', column_name: 'realtime_attempt_count', character_maximum_length: null },
              { table_name: 'emergency_event_recipients', column_name: 'realtime_max_attempts', character_maximum_length: null },
              { table_name: 'emergency_event_recipients', column_name: 'realtime_next_retry_at', character_maximum_length: null },
              { table_name: 'emergency_event_recipients', column_name: 'realtime_last_attempt_at', character_maximum_length: null },
              { table_name: 'emergency_event_recipients', column_name: 'push_sent_at', character_maximum_length: null },
              { table_name: 'emergency_event_recipients', column_name: 'socket_delivered_at', character_maximum_length: null },
              { table_name: 'emergency_event_recipients', column_name: 'acknowledged_by_user_id', character_maximum_length: null },
              { table_name: 'emergency_event_recipients', column_name: 'realtime_last_error', character_maximum_length: null },
              { table_name: 'emergency_event_recipients', column_name: 'expires_at', character_maximum_length: null },
            ],
          };
        }
        return { rows: [] };
      },
      connect: async () => ({
        query: async (sql: string) => {
          if (sql.includes('FROM information_schema.columns')) {
            return {
              rows: [
                ...pre016SchemaRows,
                { table_name: 'emergency_event_recipients', column_name: 'realtime_delivery_status', character_maximum_length: 48 },
                { table_name: 'emergency_event_recipients', column_name: 'realtime_attempt_count', character_maximum_length: null },
                { table_name: 'emergency_event_recipients', column_name: 'realtime_max_attempts', character_maximum_length: null },
                { table_name: 'emergency_event_recipients', column_name: 'realtime_next_retry_at', character_maximum_length: null },
                { table_name: 'emergency_event_recipients', column_name: 'realtime_last_attempt_at', character_maximum_length: null },
                { table_name: 'emergency_event_recipients', column_name: 'push_sent_at', character_maximum_length: null },
                { table_name: 'emergency_event_recipients', column_name: 'socket_delivered_at', character_maximum_length: null },
                { table_name: 'emergency_event_recipients', column_name: 'acknowledged_by_user_id', character_maximum_length: null },
                { table_name: 'emergency_event_recipients', column_name: 'realtime_last_error', character_maximum_length: null },
                { table_name: 'emergency_event_recipients', column_name: 'expires_at', character_maximum_length: null },
              ],
            };
          }
          if (sql.includes('INSERT INTO emergency_notification_attempts')) {
            attemptInsertHit = true;
          }
          if (sql.includes('UPDATE emergency_event_recipients')) {
            return { rows: [{ realtime_delivery_status: 'SOCKET_DELIVERED_TO_CONNECTED_SESSION' }] };
          }
          return { rows: [] };
        },
        release: () => undefined,
      }),
    };
    const safeStatus = await recordRealtimeAttemptOutcome(
      {
        recipientId: RECIPIENT_ID,
        eventId: EVENT_ID,
        channel: 'SOCKET',
        attemptNumber: 1,
        outcome: 'SOCKET_DELIVERED_TO_CONNECTED_SESSION',
      },
      unWidenedPool as any
    );
    assert.equal(safeStatus, 'SOCKET_DELIVERED_TO_CONNECTED_SESSION');
    assert.equal(attemptInsertHit, false, 'Must not insert 37-char status into un-widened VARCHAR(20) column');
  });
});

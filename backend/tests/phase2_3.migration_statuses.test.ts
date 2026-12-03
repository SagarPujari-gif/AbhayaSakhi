import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'dns/promises';
import fs from 'node:fs';
import path from 'node:path';
import { pool } from '../src/config/database';
import {
  claimRecipientForRetry,
  computeEmergencyEventRollupStatus,
  getEmergencyEventsByUser,
  resolveEmergencyEvent,
} from '../src/models/emergency.model';
import {
  createBrevoEmailProvider,
  createSmtpEmailProvider,
  setEmailProviderOverrideForTests,
} from '../src/services/email.service';
import {
  deliverEmailChannel,
  retryFailedRecipientNow,
} from '../src/services/emergencyDispatcher.service';
import { dispatchJourneyEmailsToRecipients } from '../src/services/journeyMonitor.service';
import {
  eventStatusTone,
  formatEmailStatusLabel,
  formatEventStatusLabel,
  recipientStatusTone,
} from '../../client/src/utils/emergencyStatus';

interface CapturedQuery {
  sql: string;
  params: unknown[];
}

const buildMockClient = (options?: {
  allRecipientsRows?: Array<{
    delivery_status: string;
    sms_eligible: boolean;
    sms_delivery_status: string;
  }>;
  retryRecipientRow?: Record<string, unknown> | null;
}) => {
  const queries: CapturedQuery[] = [];
  const fakeClient = {
    async query(sql: string, params: unknown[] = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: normalized, params });

      if (normalized.startsWith('SELECT delivery_status, sms_eligible, sms_delivery_status FROM emergency_event_recipients')) {
        return {
          rows: options?.allRecipientsRows ?? [
            { delivery_status: 'ACCEPTED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
          ],
        };
      }
      if (normalized.includes('FROM emergency_events WHERE id = $1 AND user_id = $2 FOR SHARE')) {
        return {
          rows: [
            {
              id: 'evt-1',
              user_id: 'usr-1',
              status: 'NOTIFICATIONS_PARTIALLY_ACCEPTED',
              activated_at: new Date(),
              share_location: false,
            },
          ],
        };
      }
      if (normalized.includes('FROM emergency_events WHERE id = $1 AND user_id = $2 FOR UPDATE')) {
        return {
          rows: [
            {
              id: 'evt-1',
              user_id: 'usr-1',
              status: 'NOTIFICATIONS_ACCEPTED',
              wants_official_112: false,
              share_location: false,
              activated_at: new Date(),
            },
          ],
        };
      }
      if (normalized.includes("SET status = 'RESOLVED'")) {
        return {
          rows: [
            {
              id: 'evt-1',
              user_id: 'usr-1',
              status: 'RESOLVED',
              wants_official_112: false,
              share_location: false,
              activated_at: new Date(),
              resolved_at: new Date(),
            },
          ],
        };
      }
      if (normalized.includes('FROM emergency_event_recipients WHERE event_id = $1 AND (')) {
        return {
          rows: [{ id: 'rec-acc', contact_name: 'Priya', email: 'priya@valid-domain.example' }],
        };
      }
      if (normalized.includes('FROM emergency_event_recipients WHERE id = $1 AND event_id = $2 AND user_id = $3 FOR UPDATE')) {
        return {
          rows: options?.retryRecipientRow ? [options.retryRecipientRow] : [],
        };
      }
      if (normalized.startsWith('UPDATE emergency_event_recipients SET delivery_status = CASE WHEN $2')) {
        const base = options?.retryRecipientRow ?? {};
        return {
          rows: [
            {
              ...base,
              attempt_count: (Number(base.attempt_count) || 0) + (params[1] ? 1 : 0),
              sms_attempt_count: (Number(base.sms_attempt_count) || 0) + (params[2] ? 1 : 0),
              delivery_status: params[1] ? 'SENDING' : base.delivery_status,
              sms_delivery_status: params[2] ? 'SENDING' : base.sms_delivery_status,
            },
          ],
        };
      }
      return { rows: [] };
    },
    release() {},
  };

  mock.method(pool, 'connect', async () => fakeClient as any);
  return queries;
};

describe('Phase 2.3: Migration 014 & Accurate Persisted Email Statuses', () => {
  afterEach(() => {
    setEmailProviderOverrideForTests(null);
    mock.restoreAll();
  });

  it('verifies migration 014 SQL is additive, transactional, and idempotent without touching records', () => {
    const migrationPath = path.resolve(
      __dirname,
      '../src/db/migrations/014_email_provider_acceptance_states.sql'
    );
    assert.equal(fs.existsSync(migrationPath), true, 'Migration 014 file must exist');
    const sql = fs.readFileSync(migrationPath, 'utf8');

    assert.match(sql, /\bBEGIN;/);
    assert.match(sql, /\bCOMMIT;/);
    assert.match(sql, /DROP CONSTRAINT IF EXISTS chk_recipient_delivery_status/);
    assert.match(sql, /'ACCEPTED'/);
    assert.match(sql, /'UNKNOWN'/);
    assert.match(sql, /DROP CONSTRAINT IF EXISTS chk_emergency_event_status/);
    assert.match(sql, /'NOTIFICATIONS_ACCEPTED'/);
    assert.match(sql, /'NOTIFICATIONS_PARTIALLY_ACCEPTED'/);
    assert.match(sql, /'NOTIFICATIONS_UNKNOWN'/);
    assert.match(sql, /array_length\(c\.conkey,\s*1\)\s*=\s*1/);
    assert.match(sql, /a\.attname\s*=\s*'status'/);
    assert.match(sql, /chk_journey_notifications_status/);
    assert.doesNotMatch(sql, /\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/i);
  });

  it('persists recipient=ACCEPTED and event=NOTIFICATIONS_ACCEPTED with NULL delivered_at for SMTP & Brevo acceptance', async () => {
    for (const providerType of ['smtp', 'brevo'] as const) {
      mock.restoreAll();
      mock.method(dns, 'resolveMx', async () => [{ exchange: 'mx.example.org', priority: 10 }] as any);
      const queries = buildMockClient({
        allRecipientsRows: [
          { delivery_status: 'ACCEPTED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
        ],
      });

      if (providerType === 'brevo') {
        setEmailProviderOverrideForTests(
          createBrevoEmailProvider({
            apiKey: 'xkeysib-test-key',
            senderEmail: 'alerts@abhayasakhi.org',
            fetchImpl: (async () =>
              new Response(JSON.stringify({ messageId: '<b201@mailin>' }), { status: 201 })) as typeof fetch,
          })
        );
      } else {
        setEmailProviderOverrideForTests(
          createSmtpEmailProvider({
            from: 'AbhayaSakhi <dev@gmail.com>',
            transporter: {
              async sendMail() {
                return {
                  accepted: ['priya@valid-domain.example'],
                  rejected: [],
                  messageId: '<smtp250@gmail.com>',
                };
              },
              async verify() {
                return true;
              },
            },
          })
        );
      }

      const ok = await deliverEmailChannel({
        eventId: 'evt-1',
        recipientId: 'rec-1',
        attemptNumber: 1,
        contactName: 'Priya',
        email: 'priya@valid-domain.example',
        requesterName: 'Asha',
        requesterPhone: null,
        activatedAtIso: '2026-12-03T08:00:00.000Z',
        note: null,
        mapUrl: null,
        locationLabel: null,
        ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=tok',
        ackTokenHash: 'hash-1',
        ackExpiresAt: new Date(Date.now() + 3600_000),
      });

      assert.equal(ok, true);
      const attemptInsert = queries.find((q) =>
        q.sql.startsWith('INSERT INTO emergency_notification_attempts')
      );
      assert.equal(attemptInsert?.params[4], 'ACCEPTED');

      const recUpdate = queries.find((q) => q.sql.startsWith('UPDATE emergency_event_recipients'));
      assert.equal(recUpdate?.params[3], 'ACCEPTED');
      assert.equal(recUpdate?.params[4], false); // delivered_at NOT set

      const eventUpdate = queries.find((q) => q.sql.startsWith('UPDATE emergency_events'));
      assert.equal(eventUpdate?.params[0], 'NOTIFICATIONS_ACCEPTED');
    }
  });

  it('computes accurate emergency event rollups across accepted, mixed, historical, and SMS-independent cases', () => {
    // All accepted (Brevo/SMTP + SMS gateway accepted) -> NOTIFICATIONS_ACCEPTED
    assert.equal(
      computeEmergencyEventRollupStatus([
        { delivery_status: 'ACCEPTED', sms_eligible: true, sms_delivery_status: 'ACCEPTED' },
        { delivery_status: 'ACCEPTED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
      ]),
      'NOTIFICATIONS_ACCEPTED'
    );

    // Mixed accepted + failed or unknown -> NOTIFICATIONS_PARTIALLY_ACCEPTED
    assert.equal(
      computeEmergencyEventRollupStatus([
        { delivery_status: 'ACCEPTED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
        { delivery_status: 'FAILED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
      ]),
      'NOTIFICATIONS_PARTIALLY_ACCEPTED'
    );
    assert.equal(
      computeEmergencyEventRollupStatus([
        { delivery_status: 'ACCEPTED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
        { delivery_status: 'UNKNOWN', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
      ]),
      'NOTIFICATIONS_PARTIALLY_ACCEPTED'
    );

    // SMS independent: Email FAILED + SMS ACCEPTED -> NOTIFICATIONS_PARTIALLY_ACCEPTED
    assert.equal(
      computeEmergencyEventRollupStatus([
        { delivery_status: 'FAILED', sms_eligible: true, sms_delivery_status: 'ACCEPTED' },
      ]),
      'NOTIFICATIONS_PARTIALLY_ACCEPTED'
    );

    // All UNKNOWN or UNKNOWN + FAILED with no accepted/delivered -> NOTIFICATIONS_UNKNOWN (not NOTIFICATION_FAILURE)
    assert.equal(
      computeEmergencyEventRollupStatus([
        { delivery_status: 'UNKNOWN', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
        { delivery_status: 'UNKNOWN', sms_eligible: true, sms_delivery_status: 'UNKNOWN' },
      ]),
      'NOTIFICATIONS_UNKNOWN'
    );
    assert.equal(
      computeEmergencyEventRollupStatus([
        { delivery_status: 'UNKNOWN', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
        { delivery_status: 'FAILED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
      ]),
      'NOTIFICATIONS_UNKNOWN'
    );

    // Definite failure ONLY when all enabled channels are FAILED
    assert.equal(
      computeEmergencyEventRollupStatus([
        { delivery_status: 'FAILED', sms_eligible: true, sms_delivery_status: 'FAILED' },
      ]),
      'NOTIFICATION_FAILURE'
    );

    // DELIVERED + UNKNOWN -> NOTIFICATIONS_PARTIALLY_DELIVERED
    assert.equal(
      computeEmergencyEventRollupStatus([
        { delivery_status: 'DELIVERED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
        { delivery_status: 'UNKNOWN', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
      ]),
      'NOTIFICATIONS_PARTIALLY_DELIVERED'
    );

    // Any in-flight -> NOTIFICATIONS_QUEUED
    assert.equal(
      computeEmergencyEventRollupStatus([
        { delivery_status: 'ACCEPTED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
        { delivery_status: 'SENDING', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
      ]),
      'NOTIFICATIONS_QUEUED'
    );

    // Frontend status handling for NOTIFICATIONS_UNKNOWN and historical compatibility
    assert.equal(eventStatusTone('NOTIFICATIONS_UNKNOWN'), 'warning');
    assert.equal(
      formatEventStatusLabel('NOTIFICATIONS_UNKNOWN'),
      'NOTIFICATIONS_UNKNOWN (Outcome Unconfirmed)'
    );
    assert.equal(eventStatusTone('NOTIFICATION_FAILURE'), 'emergency');
    assert.equal(eventStatusTone('NOTIFICATIONS_ACCEPTED'), 'primary');
    assert.equal(eventStatusTone('NOTIFICATIONS_DELIVERED'), 'primary');
    assert.equal(recipientStatusTone('UNKNOWN'), 'warning');
    assert.equal(formatEmailStatusLabel('UNKNOWN'), 'UNKNOWN (Outcome Unconfirmed)');
    assert.equal(formatEmailStatusLabel('ACCEPTED'), 'ACCEPTED (Provider Queued)');

    // Historical confirmed / acknowledged rows preserved seamlessly
    assert.equal(
      computeEmergencyEventRollupStatus([
        { delivery_status: 'ACKNOWLEDGED', sms_eligible: true, sms_delivery_status: 'DELIVERED' },
      ]),
      'NOTIFICATIONS_DELIVERED'
    );
    assert.equal(
      computeEmergencyEventRollupStatus([
        { delivery_status: 'DELIVERED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
        { delivery_status: 'FAILED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
      ]),
      'NOTIFICATIONS_PARTIALLY_DELIVERED'
    );
  });

  it('persists journey notification ACCEPTED, UNKNOWN, and FAILED outcomes cleanly', async () => {
    const poolQueries: CapturedQuery[] = [];
    mock.method(pool, 'query', async (sql: string, params: unknown[] = []) => {
      poolQueries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      return { rows: [] };
    });

    // Mixed call: 1 accepted, 1 rejected
    let idx = 0;
    setEmailProviderOverrideForTests(
      createBrevoEmailProvider({
        apiKey: 'xkeysib-test-key',
        senderEmail: 'alerts@abhayasakhi.org',
        fetchImpl: (async () => {
          idx += 1;
          if (idx === 1) {
            return new Response(JSON.stringify({ messageId: '<jrn-1>' }), { status: 201 });
          }
          return new Response(JSON.stringify({ message: 'Invalid recipient' }), { status: 400 });
        }) as typeof fetch,
      })
    );

    const outcome1 = await dispatchJourneyEmailsToRecipients({
      journey: {
        id: 'jrn-1',
        userId: 'usr-1',
        title: 'Late Return',
        originLabel: 'Lab',
        destinationLabel: 'Home',
        shareDestinationWithRecipients: false,
        estimatedArrivalAt: '2026-12-03T12:00:00.000Z',
        graceMinutes: 15,
        status: 'ACTIVE',
        sharingState: 'LIVE',
        notes: null,
      } as any,
      ownerName: 'Asha',
      eventType: 'STARTED',
      recipients: [
        {
          id: 'r-acc',
          trustedContactId: 'tc-1',
          contactName: 'Priya',
          email: 'priya@valid-domain.example',
          accessStatus: 'ACTIVE',
          canViewLocation: false,
        } as any,
        {
          id: 'r-fail',
          trustedContactId: 'tc-2',
          contactName: 'Kavita',
          email: 'kavita@valid-domain.example',
          accessStatus: 'ACTIVE',
          canViewLocation: false,
        } as any,
      ],
      rawTokensByRecipientId: { 'r-acc': 'tok-a', 'r-fail': 'tok-b' },
    });

    assert.deepEqual(outcome1, { accepted: 1, delivered: 0, failed: 1, unknown: 0 });
    const inserts = poolQueries.filter((q) => q.sql.startsWith('INSERT INTO journey_notifications'));
    assert.equal(inserts.length, 2);
    assert(inserts.some((q) => q.params[1] === 'r-acc' && q.params[4] === 'ACCEPTED'));
    assert(inserts.some((q) => q.params[1] === 'r-fail' && q.params[4] === 'FAILED'));
    // last_notified_at updated ONLY for accepted recipient r-acc
    const lastNotifiedUpdates = poolQueries.filter((q) =>
      q.sql.startsWith('UPDATE journey_recipients SET last_notified_at = NOW()')
    );
    assert.equal(lastNotifiedUpdates.length, 1);
    assert.deepEqual(lastNotifiedUpdates[0].params, ['r-acc']);

    // Unknown (5xx ambiguous) does not increment delivered or accepted and records UNKNOWN
    poolQueries.length = 0;
    setEmailProviderOverrideForTests(
      createBrevoEmailProvider({
        apiKey: 'xkeysib-test-key',
        senderEmail: 'alerts@abhayasakhi.org',
        fetchImpl: (async () => new Response('503', { status: 503 })) as typeof fetch,
      })
    );

    const outcomeUnk = await dispatchJourneyEmailsToRecipients({
      journey: {
        id: 'jrn-1',
        userId: 'usr-1',
        title: 'Late Return',
        originLabel: 'Lab',
        destinationLabel: 'Home',
        shareDestinationWithRecipients: false,
        estimatedArrivalAt: '2026-12-03T12:00:00.000Z',
        graceMinutes: 15,
        status: 'ACTIVE',
        sharingState: 'LIVE',
        notes: null,
      } as any,
      ownerName: 'Asha',
      eventType: 'CHECK_IN',
      recipients: [
        {
          id: 'r-unk',
          trustedContactId: 'tc-3',
          contactName: 'Meera',
          email: 'meera@valid-domain.example',
          accessStatus: 'ACTIVE',
          canViewLocation: false,
        } as any,
      ],
      rawTokensByRecipientId: { 'r-unk': 'tok-u' },
    });
    assert.deepEqual(outcomeUnk, { accepted: 0, delivered: 0, failed: 0, unknown: 1 });
    assert.equal(poolQueries.length, 1);
    assert.equal(poolQueries[0].params[4], 'UNKNOWN');
  });

  it('protects UNKNOWN email retries until confirmDuplicateRisk=true and blocks duplicate dispatch of ACCEPTED', async () => {
    // 1. ACCEPTED email cannot be retried
    buildMockClient({
      retryRecipientRow: {
        id: 'rec-1',
        event_id: 'evt-1',
        user_id: 'usr-1',
        delivery_status: 'ACCEPTED',
        sms_eligible: false,
        sms_delivery_status: 'NOT_APPLICABLE',
      },
    });
    const acceptedRetry = await claimRecipientForRetry('usr-1', 'evt-1', 'rec-1', 'EMAIL');
    assert.equal(acceptedRetry.success, false);
    if (!acceptedRetry.success) {
      assert.equal(acceptedRetry.code, 'CONFLICT');
      assert.equal(acceptedRetry.errorCode, 'ALREADY_ACCEPTED');
    }

    // 2. UNKNOWN email without explicit confirmation is blocked with clear warning
    mock.restoreAll();
    buildMockClient({
      retryRecipientRow: {
        id: 'rec-1',
        event_id: 'evt-1',
        user_id: 'usr-1',
        delivery_status: 'UNKNOWN',
        sms_eligible: false,
        sms_delivery_status: 'NOT_APPLICABLE',
      },
    });
    const unconfirmedRetry = await claimRecipientForRetry('usr-1', 'evt-1', 'rec-1', 'EMAIL');
    assert.equal(unconfirmedRetry.success, false);
    if (!unconfirmedRetry.success) {
      assert.equal(unconfirmedRetry.code, 'CONFLICT');
      assert.equal(unconfirmedRetry.errorCode, 'UNKNOWN_RETRY_CONFIRMATION_REQUIRED');
      assert.match(unconfirmedRetry.error, /duplicate/i);
    }

    // 3. UNKNOWN email WITH SMS failed and ALL_FAILED retries ONLY SMS without silently resending UNKNOWN email
    mock.restoreAll();
    buildMockClient({
      retryRecipientRow: {
        id: 'rec-1',
        event_id: 'evt-1',
        user_id: 'usr-1',
        delivery_status: 'UNKNOWN',
        sms_eligible: true,
        sms_delivery_status: 'FAILED',
      },
    });
    const smsOnlyOnAllFailed = await claimRecipientForRetry('usr-1', 'evt-1', 'rec-1', 'ALL_FAILED');
    assert.equal(smsOnlyOnAllFailed.success, true);
    if (smsOnlyOnAllFailed.success) {
      assert.equal(smsOnlyOnAllFailed.retryEmail, false);
      assert.equal(smsOnlyOnAllFailed.retrySms, true);
    }

    // 4. UNKNOWN email WITH confirmDuplicateRisk=true allows retry and reports accepted=true, delivered=false
    mock.restoreAll();
    mock.method(dns, 'resolveMx', async () => [{ exchange: 'mx.example.org', priority: 10 }] as any);
    buildMockClient({
      retryRecipientRow: {
        id: 'rec-1',
        event_id: 'evt-1',
        user_id: 'usr-1',
        trusted_contact_id: 'tc-1',
        contact_name: 'Priya',
        email: 'priya@valid-domain.example',
        can_view_location_snapshot: false,
        delivery_status: 'UNKNOWN',
        attempt_count: 1,
        sms_eligible: false,
        sms_delivery_status: 'NOT_APPLICABLE',
        sms_attempt_count: 0,
      },
    });
    mock.method(pool, 'query', async (sql: string) => {
      if (sql.includes('FROM trusted_contacts')) {
        return {
          rows: [
            {
              id: 'tc-1',
              user_id: 'usr-1',
              contact_name: 'Priya',
              relationship: 'Sister',
              email: 'priya@valid-domain.example',
              phone_number: null,
              email_verified: true,
              phone_verified: false,
              sms_consent: false,
              invitation_status: 'ACCEPTED',
              can_receive_sos: true,
              can_view_journey: true,
              can_view_location: false,
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
        };
      }
      if (sql.includes('INSERT INTO user_activity_logs')) {
        return {
          rows: [
            {
              id: 'act-1',
              user_id: 'usr-1',
              category: 'EMERGENCY',
              title: 'Retried SOS notification',
              detail: null,
              created_at: new Date(),
            },
          ],
        };
      }
      return {
        rows: [{ id: 'usr-1', full_name: 'Asha', phone_number: null }],
      };
    });
    setEmailProviderOverrideForTests(
      createBrevoEmailProvider({
        apiKey: 'xkeysib-test-key',
        senderEmail: 'alerts@abhayasakhi.org',
        fetchImpl: (async () =>
          new Response(JSON.stringify({ messageId: '<retry-ok@brevo>' }), { status: 201 })) as typeof fetch,
      })
    );

    const confirmedRetry = await retryFailedRecipientNow('usr-1', 'evt-1', 'rec-1', 'EMAIL', {
      confirmDuplicateRisk: true,
    });
    assert.equal(confirmedRetry.success, true);
    if (confirmedRetry.success) {
      assert.equal(confirmedRetry.accepted, true);
      assert.equal(confirmedRetry.delivered, false); // Never true solely for provider acceptance
    }
  });

  it('maintains backward compatibility with historical DELIVERED records and ACCEPTED resolution notifications', async () => {
    const queries = buildMockClient();
    mock.method(pool, 'query', async (sql: string) => {
      if (sql.includes('INSERT INTO user_activity_logs')) {
        return {
          rows: [
            {
              id: 'act-2',
              user_id: 'usr-1',
              category: 'EMERGENCY',
              title: 'Emergency SOS marked resolved',
              detail: null,
              created_at: new Date(),
            },
          ],
        };
      }
      return { rows: [] };
    });

    const resolved = await resolveEmergencyEvent('usr-1', 'evt-1');
    assert.equal(resolved.success, true);

    const deliveredLookup = queries.find((q) =>
      q.sql.includes("delivery_status IN ('ACCEPTED', 'DELIVERED', 'ACKNOWLEDGED')")
    );
    assert(deliveredLookup, 'Resolution should notify ACCEPTED, DELIVERED, and ACKNOWLEDGED contacts');

    // Summary counts separate accepted, delivered, unknown, and failed cleanly
    mock.restoreAll();
    mock.method(pool, 'query', async (sql: string) => {
      if (sql.includes('FROM emergency_events')) {
        return {
          rows: [
            {
              id: 'evt-hist',
              status: 'NOTIFICATIONS_PARTIALLY_ACCEPTED',
              wants_official_112: false,
              share_location: false,
              activated_at: new Date(),
            },
          ],
        };
      }
      return {
        rows: [
          {
            id: 'r1',
            event_id: 'evt-hist',
            contact_name: 'Accepted Contact',
            email: 'a@valid-domain.example',
            delivery_status: 'ACCEPTED',
            sms_delivery_status: 'NOT_APPLICABLE',
            attempt_count: 1,
          },
          {
            id: 'r2',
            event_id: 'evt-hist',
            contact_name: 'Historical Confirmed',
            email: 'b@valid-domain.example',
            delivery_status: 'DELIVERED',
            sms_delivery_status: 'NOT_APPLICABLE',
            attempt_count: 1,
          },
          {
            id: 'r3',
            event_id: 'evt-hist',
            contact_name: 'Unknown Timeout',
            email: 'c@valid-domain.example',
            delivery_status: 'UNKNOWN',
            sms_delivery_status: 'NOT_APPLICABLE',
            attempt_count: 1,
          },
          {
            id: 'r4',
            event_id: 'evt-hist',
            contact_name: 'Failed Contact',
            email: 'd@valid-domain.example',
            delivery_status: 'FAILED',
            sms_delivery_status: 'NOT_APPLICABLE',
            attempt_count: 1,
          },
        ],
      };
    });

    const events = await getEmergencyEventsByUser('usr-1', 10);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].recipientSummary, {
      total: 4,
      accepted: 1,
      delivered: 1,
      acknowledged: 0,
      failed: 1,
      unknown: 1,
      pending: 0,
    });
  });
});

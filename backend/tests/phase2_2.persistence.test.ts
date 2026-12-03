import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'dns/promises';
import { pool } from '../src/config/database';
import {
  claimRecipientForRetry,
  saveRecipientDeliveryOutcome,
} from '../src/models/emergency.model';
import { recordJourneyNotificationLog } from '../src/models/journey.model';
import {
  createBrevoEmailProvider,
  createSmtpEmailProvider,
  setEmailProviderOverrideForTests,
} from '../src/services/email.service';
import {
  deliverEmailChannel,
  resolveEmailPersistenceOutcome,
} from '../src/services/emergencyDispatcher.service';
import { dispatchJourneyEmailsToRecipients } from '../src/services/journeyMonitor.service';

interface CapturedQuery {
  sql: string;
  params: unknown[];
}

const mockDatabaseClient = (options?: {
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
            { delivery_status: 'DELIVERED', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
          ],
        };
      }
      if (normalized.includes('FROM emergency_events WHERE id = $1 AND user_id = $2 FOR SHARE')) {
        return {
          rows: [{ id: 'evt-1', user_id: 'usr-1', activated_at: new Date(), share_location: false }],
        };
      }
      if (normalized.includes('FROM emergency_event_recipients WHERE id = $1 AND event_id = $2 AND user_id = $3 FOR UPDATE')) {
        return {
          rows: options?.retryRecipientRow ? [options.retryRecipientRow] : [],
        };
      }
      return { rows: [] };
    },
    release() {},
  };

  mock.method(pool, 'connect', async () => fakeClient as any);
  return queries;
};

describe('Phase 2.2: Persisted Email Delivery Semantics', () => {
  afterEach(() => {
    setEmailProviderOverrideForTests(null);
    mock.restoreAll();
  });

  it('maps EmailDeliveryOutcome cleanly without asserting inbox delivery', () => {
    assert.deepEqual(
      resolveEmailPersistenceOutcome({
        success: true,
        provider: 'brevo',
        providerAccepted: true,
        smtpAccepted: false,
        deliveryOutcome: 'ACCEPTED_BY_PROVIDER',
        messageId: '<b1@brevo>',
      }),
      { success: true, deliveryState: 'ACCEPTED' }
    );
    assert.deepEqual(
      resolveEmailPersistenceOutcome({
        success: false,
        provider: 'brevo',
        deliveryOutcome: 'TIMED_OUT',
        errorCode: 'CONNECTION_ERROR',
      }),
      { success: false, deliveryState: 'UNKNOWN' }
    );
    assert.deepEqual(
      resolveEmailPersistenceOutcome({
        success: false,
        provider: 'brevo',
        deliveryOutcome: 'UNKNOWN_OUTCOME',
        errorCode: 'DELIVERY_FAILED',
      }),
      { success: false, deliveryState: 'UNKNOWN' }
    );
    assert.deepEqual(
      resolveEmailPersistenceOutcome({
        success: false,
        provider: 'brevo',
        deliveryOutcome: 'REJECTED',
        errorCode: 'AUTH_ERROR',
      }),
      { success: false, deliveryState: 'FAILED' }
    );
  });

  it('records attempt=ACCEPTED and keeps delivered_at NULL when Brevo returns HTTP 201', async () => {
    mock.method(dns, 'resolveMx', async () => [{ exchange: 'mx.example.org', priority: 10 }] as any);
    const queries = mockDatabaseClient({
      allRecipientsRows: [
        { delivery_status: 'DELIVERED', sms_eligible: true, sms_delivery_status: 'ACCEPTED' },
      ],
    });

    const mockFetch = (async () =>
      new Response(JSON.stringify({ messageId: '<brevo-accepted-201@mailin>' }), {
        status: 201,
      })) as typeof fetch;

    setEmailProviderOverrideForTests(
      createBrevoEmailProvider({
        apiKey: 'xkeysib-test-key',
        senderEmail: 'alerts@abhayasakhi.org',
        fetchImpl: mockFetch,
      })
    );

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
      ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=tok1',
      ackTokenHash: 'hash-1',
      ackExpiresAt: new Date(Date.now() + 3600_000),
    });

    assert.equal(ok, true);

    const attemptInsert = queries.find((q) =>
      q.sql.startsWith('INSERT INTO emergency_notification_attempts')
    );
    assert(attemptInsert, 'Expected insert into emergency_notification_attempts');
    assert.equal(attemptInsert.params[3], 'EMAIL');
    assert.equal(attemptInsert.params[4], 'ACCEPTED'); // Attempt records ACCEPTED, not DELIVERED
    assert.equal(attemptInsert.params[5], '<brevo-accepted-201@mailin>');

    const recUpdate = queries.find((q) => q.sql.startsWith('UPDATE emergency_event_recipients'));
    assert(recUpdate, 'Expected update to emergency_event_recipients');
    assert.equal(recUpdate.params[3], 'ACCEPTED'); // recipient delivery_status stores ACCEPTED
    assert.equal(recUpdate.params[4], false); // delivered_at timestamp flag MUST remain false
    assert(!recUpdate.sql.includes('sms_delivery_status')); // SMS channel completely independent
  });

  it('records attempt=ACCEPTED and keeps delivered_at NULL when local SMTP accepts submission', async () => {
    mock.method(dns, 'resolveMx', async () => [{ exchange: 'mx.example.org', priority: 10 }] as any);
    const queries = mockDatabaseClient();

    setEmailProviderOverrideForTests(
      createSmtpEmailProvider({
        from: 'AbhayaSakhi <dev@gmail.com>',
        transporter: {
          async sendMail() {
            return {
              accepted: ['priya@valid-domain.example'],
              rejected: [],
              messageId: '<smtp-accepted-250@gmail.com>',
            };
          },
          async verify() {
            return true;
          },
        },
      })
    );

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
      ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=tok2',
      ackTokenHash: 'hash-2',
      ackExpiresAt: new Date(Date.now() + 3600_000),
    });

    assert.equal(ok, true);
    const attemptInsert = queries.find((q) =>
      q.sql.startsWith('INSERT INTO emergency_notification_attempts')
    );
    assert.equal(attemptInsert?.params[4], 'ACCEPTED');
    const recUpdate = queries.find((q) => q.sql.startsWith('UPDATE emergency_event_recipients'));
    assert.equal(recUpdate?.params[3], 'ACCEPTED');
    assert.equal(recUpdate?.params[4], false);
  });

  it('records attempt=FAILED and recipient=FAILED on Brevo HTTP 401/400 rejection while preserving SMS independence', async () => {
    mock.method(dns, 'resolveMx', async () => [{ exchange: 'mx.example.org', priority: 10 }] as any);
    // Simulate SMS channel already ACCEPTED independently while EMAIL fails
    const queries = mockDatabaseClient({
      allRecipientsRows: [
        { delivery_status: 'FAILED', sms_eligible: true, sms_delivery_status: 'ACCEPTED' },
      ],
    });

    const mockFetch = (async () =>
      new Response(JSON.stringify({ code: 'unauthorized', message: 'Invalid API key' }), {
        status: 401,
      })) as typeof fetch;

    setEmailProviderOverrideForTests(
      createBrevoEmailProvider({
        apiKey: 'xkeysib-bad-key',
        senderEmail: 'alerts@abhayasakhi.org',
        fetchImpl: mockFetch,
      })
    );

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
      ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=tok3',
      ackTokenHash: 'hash-3',
      ackExpiresAt: new Date(Date.now() + 3600_000),
    });

    assert.equal(ok, false);

    const attemptInsert = queries.find((q) =>
      q.sql.startsWith('INSERT INTO emergency_notification_attempts')
    );
    assert.equal(attemptInsert?.params[4], 'FAILED');

    const tokenInsert = queries.find((q) =>
      q.sql.startsWith('INSERT INTO emergency_recipient_tokens')
    );
    assert.equal(tokenInsert, undefined);

    const recUpdate = queries.find((q) => q.sql.startsWith('UPDATE emergency_event_recipients'));
    assert(recUpdate?.sql.includes('SET delivery_status = $3::varchar'));
    assert.equal(recUpdate?.params[2], 'FAILED');
    assert(!recUpdate?.sql.includes('delivered_at'));

    // Event rollup sees Email FAILED + SMS ACCEPTED -> PARTIALLY_ACCEPTED (not clobbering SMS)
    const eventUpdate = queries.find((q) => q.sql.startsWith('UPDATE emergency_events'));
    assert.equal(eventUpdate?.params[0], 'NOTIFICATIONS_PARTIALLY_ACCEPTED');
  });

  it('records attempt=UNKNOWN and recipient=FAILED on Brevo timeout or 5xx/malformed outcome', async () => {
    mock.method(dns, 'resolveMx', async () => [{ exchange: 'mx.example.org', priority: 10 }] as any);

    for (const scenario of ['timeout', '5xx'] as const) {
      mock.restoreAll();
      mock.method(dns, 'resolveMx', async () => [{ exchange: 'mx.example.org', priority: 10 }] as any);
      const queries = mockDatabaseClient({
        allRecipientsRows: [
          { delivery_status: 'UNKNOWN', sms_eligible: false, sms_delivery_status: 'NOT_APPLICABLE' },
        ],
      });

      const mockFetch = (
        scenario === 'timeout'
          ? (_url: string | URL | Request, init?: RequestInit) =>
              new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                  const err = new Error('aborted');
                  err.name = 'AbortError';
                  reject(err);
                });
              })
          : async () => new Response('Server Error', { status: 503 })
      ) as typeof fetch;

      setEmailProviderOverrideForTests(
        createBrevoEmailProvider({
          apiKey: 'xkeysib-test-key',
          senderEmail: 'alerts@abhayasakhi.org',
          timeoutMs: 20,
          fetchImpl: mockFetch,
        })
      );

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
        ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=tok-unk',
        ackTokenHash: 'hash-unk',
        ackExpiresAt: new Date(Date.now() + 3600_000),
      });

      assert.equal(ok, false);
      const attemptInsert = queries.find((q) =>
        q.sql.startsWith('INSERT INTO emergency_notification_attempts')
      );
      assert.equal(attemptInsert?.params[4], 'UNKNOWN');

      const recUpdate = queries.find((q) => q.sql.startsWith('UPDATE emergency_event_recipients'));
      assert(recUpdate?.sql.includes('SET delivery_status = $3::varchar'));
      assert.equal(recUpdate?.params[2], 'UNKNOWN');

      const eventUpdate = queries.find((q) => q.sql.startsWith('UPDATE emergency_events'));
      assert.equal(eventUpdate?.params[0], 'NOTIFICATIONS_UNKNOWN');
    }
  });

  it('never sets sms_delivered_at on SMS gateway acceptance and preserves email status independence', async () => {
    const queries = mockDatabaseClient({
      allRecipientsRows: [
        { delivery_status: 'FAILED', sms_eligible: true, sms_delivery_status: 'ACCEPTED' },
      ],
    });

    await saveRecipientDeliveryOutcome({
      recipientId: 'rec-1',
      eventId: 'evt-1',
      channel: 'SMS',
      attemptNumber: 1,
      success: true,
      deliveryState: 'ACCEPTED',
      messageId: 'msg91-req-123',
    });

    const smsUpdate = queries.find((q) => q.sql.startsWith('UPDATE emergency_event_recipients'));
    assert(smsUpdate, 'Expected SMS update query');
    assert.equal(smsUpdate.params[0], 'ACCEPTED');
    assert.equal(smsUpdate.params[1], false); // setDeliveredAt === false
  });

  it('preserves retry idempotency: blocks duplicate email retry when status is DELIVERED/ACCEPTED', async () => {
    mockDatabaseClient({
      retryRecipientRow: {
        id: 'rec-1',
        event_id: 'evt-1',
        user_id: 'usr-1',
        delivery_status: 'DELIVERED',
        sms_eligible: true,
        sms_delivery_status: 'FAILED',
      },
    });

    // Email already succeeded/accepted -> EMAIL-only retry is rejected (409 conflict behavior)
    const emailOnlyRetry = await claimRecipientForRetry('usr-1', 'evt-1', 'rec-1', 'EMAIL');
    assert.equal(emailOnlyRetry.success, false);
    if (!emailOnlyRetry.success) {
      assert.equal(emailOnlyRetry.code, 'CONFLICT');
    }
  });

  it('persists journey notification status per current CHECK constraint without false timestamp on failure', async () => {
    const poolQueries: CapturedQuery[] = [];
    mock.method(pool, 'query', async (sql: string, params: unknown[] = []) => {
      poolQueries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      return { rows: [] };
    });

    const mockFetchTimeout = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      })) as typeof fetch;

    setEmailProviderOverrideForTests(
      createBrevoEmailProvider({
        apiKey: 'xkeysib-test-key',
        senderEmail: 'alerts@abhayasakhi.org',
        timeoutMs: 20,
        fetchImpl: mockFetchTimeout,
      })
    );

    const outcome = await dispatchJourneyEmailsToRecipients({
      journey: {
        id: 'jrn-1',
        userId: 'usr-1',
        title: 'Evening Walk',
        originLabel: 'Office',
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
          id: 'jrec-1',
          trustedContactId: 'tc-1',
          contactName: 'Priya',
          email: 'priya@valid-domain.example',
          accessStatus: 'ACTIVE',
          canViewLocation: false,
        } as any,
      ],
      rawTokensByRecipientId: { 'jrec-1': 'raw-token-1' },
    });

    assert.deepEqual(outcome, { accepted: 0, delivered: 0, failed: 0, unknown: 1 });
    assert.equal(poolQueries.length, 1);
    assert(poolQueries[0].sql.startsWith('INSERT INTO journey_notifications'));
    assert.equal(poolQueries[0].params[4], 'UNKNOWN');

    // Also check direct recordJourneyNotificationLog on provider acceptance
    await recordJourneyNotificationLog({
      journeyId: 'jrn-1',
      recipientId: 'jrec-1',
      eventType: 'STARTED',
      recipientEmail: 'priya@valid-domain.example',
      success: true,
      messageId: '<jrn-brevo-1>',
    });
    assert.equal(poolQueries[1].params[4], 'ACCEPTED');
    assert(poolQueries[2].sql.startsWith('UPDATE journey_recipients SET last_notified_at = NOW()'));
  });
});

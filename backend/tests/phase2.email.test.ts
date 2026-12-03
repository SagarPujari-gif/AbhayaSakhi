import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateEnvConfig } from '../src/config/env';
import {
  BREVO_API_ENDPOINT,
  buildEmailDeliveryStatusMeta,
  createBrevoEmailProvider,
  createSmtpEmailProvider,
  parseEmailAddress,
  sendContactInvitationEmail,
  sendContactVerificationOtpEmail,
  sendEmergencyResolvedEmail,
  sendEmergencySosAlertEmail,
  sendJourneyStatusEmail,
  sendPasswordResetEmail,
  sendVerificationOtpEmail,
  setEmailProviderOverrideForTests,
} from '../src/services/email.service';
import {
  buildRegisterEmailResponse,
  buildResendOtpResponse,
} from '../src/controllers/auth.controller';
import {
  buildContactInviteResponse,
  buildContactOtpResponse,
} from '../src/controllers/workspace.controller';

const DUMMY_SECRET_JWT = 'a'.repeat(40);
const DUMMY_SECRET_OTP = 'b'.repeat(40);
const DUMMY_BREVO_KEY = 'xkeysib-test-secret-do-not-leak-0123456789';

const baseValidEnv: NodeJS.ProcessEnv = {
  JWT_SECRET: DUMMY_SECRET_JWT,
  OTP_SECRET: DUMMY_SECRET_OTP,
};

describe('Phase 2: Brevo HTTPS Email Integration', () => {
  afterEach(() => {
    setEmailProviderOverrideForTests(null);
  });

  describe('Environment validation (SMTP vs Brevo)', () => {
    it('allows local development SMTP without Brevo credentials and rejects incomplete SMTP config', () => {
      const validSmtpDefault = validateEnvConfig({
        ...baseValidEnv,
        SMTP_USER: 'dev@gmail.com',
        SMTP_PASS: 'app-password-value',
      });
      assert.equal(validSmtpDefault.success, true);
      if (validSmtpDefault.success) {
        assert.equal(validSmtpDefault.data.EMAIL_PROVIDER, 'smtp');
      }

      const missingSmtpPass = validateEnvConfig({
        ...baseValidEnv,
        EMAIL_PROVIDER: 'smtp',
        SMTP_USER: 'dev@gmail.com',
      });
      assert.equal(missingSmtpPass.success, false);
      if (!missingSmtpPass.success) {
        assert(
          missingSmtpPass.error.issues.some((i) => i.path.join('.') === 'SMTP_PASS'),
          'Expected missing SMTP_PASS validation issue'
        );
      }
    });

    it('accepts Brevo production config without SMTP credentials and rejects missing Brevo config', () => {
      const validBrevo = validateEnvConfig({
        ...baseValidEnv,
        NODE_ENV: 'production',
        EMAIL_PROVIDER: 'brevo',
        BREVO_API_KEY: DUMMY_BREVO_KEY,
        BREVO_SENDER_EMAIL: 'alerts@abhayasakhi.org',
        BREVO_SENDER_NAME: 'AbhayaSakhi Alerts',
      });
      assert.equal(validBrevo.success, true);
      if (validBrevo.success) {
        assert.equal(validBrevo.data.EMAIL_PROVIDER, 'brevo');
      }

      const missingKey = validateEnvConfig({
        ...baseValidEnv,
        EMAIL_PROVIDER: 'brevo',
        BREVO_SENDER_EMAIL: 'alerts@abhayasakhi.org',
      });
      assert.equal(missingKey.success, false);
      if (!missingKey.success) {
        assert(missingKey.error.issues.some((i) => i.path.join('.') === 'BREVO_API_KEY'));
      }

      const missingSender = validateEnvConfig({
        ...baseValidEnv,
        EMAIL_PROVIDER: 'brevo',
        BREVO_API_KEY: DUMMY_BREVO_KEY,
      });
      assert.equal(missingSender.success, false);
      if (!missingSender.success) {
        assert(missingSender.error.issues.some((i) => i.path.join('.') === 'BREVO_SENDER_EMAIL'));
      }

      const invalidProvider = validateEnvConfig({
        ...baseValidEnv,
        EMAIL_PROVIDER: 'mailgun',
      });
      assert.equal(invalidProvider.success, false);
      if (!invalidProvider.success) {
        assert(invalidProvider.error.issues.some((i) => i.path.join('.') === 'EMAIL_PROVIDER'));
      }
    });
  });

  describe('Address normalization & Brevo HTTPS provider behavior', () => {
    it('normalizes string, named angle-bracket, and object recipient formats', () => {
      assert.deepEqual(parseEmailAddress('User@Example.COM'), { email: 'user@example.com' });
      assert.deepEqual(parseEmailAddress('"AbhayaSakhi" <Alerts@AbhayaSakhi.org>'), {
        email: 'alerts@abhayasakhi.org',
        name: 'AbhayaSakhi',
      });
      assert.deepEqual(parseEmailAddress({ email: 'Jane@Example.com', name: 'Jane Doe' }), {
        email: 'jane@example.com',
        name: 'Jane Doe',
      });
      assert.equal(parseEmailAddress('invalid-address'), null);
    });

    it('1. handles successful Brevo API 201 acceptance with full payload conversion', async () => {
      let capturedUrl = '';
      let capturedHeaders: Record<string, string> = {};
      let capturedBody: Record<string, any> = {};
      let callCount = 0;

      const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        callCount += 1;
        capturedUrl = String(input);
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body ?? '{}'));
        return new Response(JSON.stringify({ messageId: '<202612030530.12345@smtp-relay.mailin.fr>' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch;

      const provider = createBrevoEmailProvider({
        apiKey: DUMMY_BREVO_KEY,
        senderEmail: 'alerts@abhayasakhi.org',
        senderName: 'AbhayaSakhi Safety',
        fetchImpl: mockFetch,
      });

      const res = await provider.send({
        to: 'contact@example.com',
        cc: ['Observer <observer@example.com>'],
        bcc: [{ email: 'audit@example.com', name: 'Audit' }],
        replyTo: 'support@abhayasakhi.org',
        subject: 'Test Subject',
        html: '<p>Hello HTML</p>',
        text: 'Hello Text',
      });

      assert.equal(callCount, 1);
      assert.equal(capturedUrl, BREVO_API_ENDPOINT);
      assert.equal(capturedHeaders['api-key'], DUMMY_BREVO_KEY);
      assert.equal(capturedHeaders['content-type'], 'application/json');
      assert.deepEqual(capturedBody.sender, {
        name: 'AbhayaSakhi Safety',
        email: 'alerts@abhayasakhi.org',
      });
      assert.deepEqual(capturedBody.to, [{ email: 'contact@example.com' }]);
      assert.deepEqual(capturedBody.cc, [{ email: 'observer@example.com', name: 'Observer' }]);
      assert.deepEqual(capturedBody.bcc, [{ email: 'audit@example.com', name: 'Audit' }]);
      assert.deepEqual(capturedBody.replyTo, { email: 'support@abhayasakhi.org' });
      assert.equal(capturedBody.subject, 'Test Subject');
      assert.equal(capturedBody.htmlContent, '<p>Hello HTML</p>');
      assert.equal(capturedBody.textContent, 'Hello Text');
      assert(typeof capturedBody.headers['X-Entity-Ref-ID'] === 'string');

      assert.equal(res.success, true);
      assert.equal(res.provider, 'brevo');
      assert.equal(res.providerAccepted, true);
      assert.equal(res.smtpAccepted, false);
      assert.equal(res.deliveryOutcome, 'ACCEPTED_BY_PROVIDER');
      assert.equal(res.messageId, '<202612030530.12345@smtp-relay.mailin.fr>');
    });

    it('2 & 11. handles HTTP 401 invalid API key cleanly without exposing secret in errors or logs', async () => {
      const loggedLines: string[] = [];
      const originalError = console.error;
      console.error = (...args: unknown[]) => {
        loggedLines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      };

      try {
        let calls = 0;
        const mockFetch = (async () => {
          calls += 1;
          return new Response(
            JSON.stringify({
              code: 'unauthorized',
              message: `Key rejected: ${DUMMY_BREVO_KEY}`,
            }),
            { status: 401, headers: { 'content-type': 'application/json' } }
          );
        }) as typeof fetch;

        const provider = createBrevoEmailProvider({
          apiKey: DUMMY_BREVO_KEY,
          senderEmail: 'alerts@abhayasakhi.org',
          fetchImpl: mockFetch,
        });

        const res = await provider.send({
          recipientEmail: 'user@example.com',
          subject: 'Auth test',
          html: '<p>Auth</p>',
          text: 'Auth',
        });

        assert.equal(calls, 1);
        assert.equal(res.success, false);
        assert.equal(res.providerAccepted, false);
        assert.equal(res.deliveryOutcome, 'REJECTED');
        assert.equal(res.errorCode, 'AUTH_ERROR');
        assert(!String(res.error || '').includes(DUMMY_BREVO_KEY));
        assert(!loggedLines.join(' ').includes(DUMMY_BREVO_KEY));
      } finally {
        console.error = originalError;
      }
    });

    it('3. handles HTTP 400 invalid sender and rejected recipient responses', async () => {
      const senderMockFetch = (async () =>
        new Response(
          JSON.stringify({
            code: 'invalid_parameter',
            message: 'Sender is not validated in Brevo.',
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch;

      const senderProvider = createBrevoEmailProvider({
        apiKey: DUMMY_BREVO_KEY,
        senderEmail: 'unverified@example.com',
        fetchImpl: senderMockFetch,
      });

      const senderRes = await senderProvider.send({
        recipientEmail: 'user@example.com',
        subject: 'Sender test',
        html: '<p>Sender</p>',
        text: 'Sender',
      });
      assert.equal(senderRes.success, false);
      assert.equal(senderRes.deliveryOutcome, 'REJECTED');
      assert.equal(senderRes.errorCode, 'AUTH_ERROR');

      const recipientMockFetch = (async () =>
        new Response(
          JSON.stringify({
            code: 'invalid_parameter',
            message: 'Recipient address is invalid or blacklisted.',
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch;

      const recipientProvider = createBrevoEmailProvider({
        apiKey: DUMMY_BREVO_KEY,
        senderEmail: 'alerts@abhayasakhi.org',
        fetchImpl: recipientMockFetch,
      });

      const recipientRes = await recipientProvider.send({
        recipientEmail: 'bad@example.com',
        subject: 'Recipient test',
        html: '<p>Recipient</p>',
        text: 'Recipient',
      });
      assert.equal(recipientRes.success, false);
      assert.equal(recipientRes.deliveryOutcome, 'REJECTED');
      assert.equal(recipientRes.errorCode, 'RECIPIENT_REJECTED');
    });

    it('4. handles HTTP 5xx server error as UNKNOWN_OUTCOME with zero automatic retry', async () => {
      let calls = 0;
      const mockFetch = (async () => {
        calls += 1;
        return new Response(JSON.stringify({ message: 'Internal Server Error' }), { status: 503 });
      }) as typeof fetch;

      const provider = createBrevoEmailProvider({
        apiKey: DUMMY_BREVO_KEY,
        senderEmail: 'alerts@abhayasakhi.org',
        fetchImpl: mockFetch,
      });

      const res = await provider.send({
        recipientEmail: 'user@example.com',
        subject: 'SOS',
        html: '<p>SOS</p>',
        text: 'SOS',
      });

      assert.equal(calls, 1);
      assert.equal(res.success, false);
      assert.equal(res.providerAccepted, false);
      assert.equal(res.deliveryOutcome, 'UNKNOWN_OUTCOME');
      assert.equal(res.errorCode, 'DELIVERY_FAILED');
    });

    it('5. handles network failure safely without key leakage', async () => {
      const mockFetch = (async () => {
        throw new TypeError(`fetch failed using ${DUMMY_BREVO_KEY}`);
      }) as typeof fetch;

      const provider = createBrevoEmailProvider({
        apiKey: DUMMY_BREVO_KEY,
        senderEmail: 'alerts@abhayasakhi.org',
        fetchImpl: mockFetch,
      });

      const res = await provider.send({
        recipientEmail: 'user@example.com',
        subject: 'Network test',
        html: '<p>Test</p>',
        text: 'Test',
      });

      assert.equal(res.success, false);
      assert.equal(res.providerAccepted, false);
      assert.equal(res.deliveryOutcome, 'NETWORK_ERROR');
      assert.equal(res.errorCode, 'CONNECTION_ERROR');
      assert(!String(res.error || '').includes(DUMMY_BREVO_KEY));
    });

    it('6. handles request timeout cleanly via AbortController without retrying', async () => {
      let calls = 0;
      const mockFetch = ((_url: string | URL | Request, init?: RequestInit) => {
        calls += 1;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      }) as typeof fetch;

      const provider = createBrevoEmailProvider({
        apiKey: DUMMY_BREVO_KEY,
        senderEmail: 'alerts@abhayasakhi.org',
        timeoutMs: 30,
        fetchImpl: mockFetch,
      });

      const res = await provider.send({
        recipientEmail: 'user@example.com',
        subject: 'Timeout test',
        html: '<p>Test</p>',
        text: 'Test',
      });

      assert.equal(calls, 1);
      assert.equal(res.success, false);
      assert.equal(res.providerAccepted, false);
      assert.equal(res.deliveryOutcome, 'TIMED_OUT');
      assert.equal(res.errorCode, 'CONNECTION_ERROR');
    });

    it('7. treats malformed 2xx JSON or missing messageId as UNKNOWN_OUTCOME', async () => {
      const htmlMockFetch = (async () =>
        new Response('<html>Unexpected Proxy Page</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })) as typeof fetch;

      const htmlProvider = createBrevoEmailProvider({
        apiKey: DUMMY_BREVO_KEY,
        senderEmail: 'alerts@abhayasakhi.org',
        fetchImpl: htmlMockFetch,
      });
      const htmlRes = await htmlProvider.send({
        recipientEmail: 'user@example.com',
        subject: 'Malformed HTML',
        html: '<p>Test</p>',
        text: 'Test',
      });
      assert.equal(htmlRes.success, false);
      assert.equal(htmlRes.providerAccepted, false);
      assert.equal(htmlRes.deliveryOutcome, 'UNKNOWN_OUTCOME');

      const missingIdMockFetch = (async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch;

      const missingIdProvider = createBrevoEmailProvider({
        apiKey: DUMMY_BREVO_KEY,
        senderEmail: 'alerts@abhayasakhi.org',
        fetchImpl: missingIdMockFetch,
      });
      const missingIdRes = await missingIdProvider.send({
        recipientEmail: 'user@example.com',
        subject: 'Missing ID',
        html: '<p>Test</p>',
        text: 'Test',
      });
      assert.equal(missingIdRes.success, false);
      assert.equal(missingIdRes.providerAccepted, false);
      assert.equal(missingIdRes.deliveryOutcome, 'UNKNOWN_OUTCOME');
    });

    it('8. refuses dispatch immediately with CONFIG_ERROR when Brevo credentials are missing', async () => {
      let called = false;
      const mockFetch = (async () => {
        called = true;
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      const provider = createBrevoEmailProvider({
        apiKey: '',
        senderEmail: '',
        fetchImpl: mockFetch,
      });

      const res = await provider.send({
        recipientEmail: 'user@example.com',
        subject: 'Config check',
        html: '<p>Test</p>',
        text: 'Test',
      });

      assert.equal(called, false);
      assert.equal(res.success, false);
      assert.equal(res.deliveryOutcome, 'CONFIG_ERROR');
      assert.equal(res.errorCode, 'AUTH_ERROR');
    });
  });

  describe('9. SMTP development provider compatibility', () => {
    it('dispatches via Nodemailer transporter when configured for SMTP and detects rejections', async () => {
      let sentMailOptions: Record<string, unknown> = {};
      const acceptedProvider = createSmtpEmailProvider({
        from: 'AbhayaSakhi <dev@gmail.com>',
        transporter: {
          async sendMail(opts) {
            sentMailOptions = opts;
            return {
              accepted: ['citizen@example.com'],
              rejected: [],
              messageId: '<smtp-msg-1@gmail.com>',
              response: '250 2.0.0 OK',
            };
          },
          async verify() {
            return true;
          },
        },
      });

      const okRes = await acceptedProvider.send({
        recipientEmail: 'citizen@example.com',
        subject: 'Dev SMTP Subject',
        html: '<p>Dev HTML</p>',
        text: 'Dev Text',
      });
      assert.equal(okRes.success, true);
      assert.equal(okRes.provider, 'smtp');
      assert.equal(okRes.smtpAccepted, true);
      assert.equal(okRes.deliveryOutcome, 'ACCEPTED_BY_PROVIDER');
      assert.equal(sentMailOptions.from, 'AbhayaSakhi <dev@gmail.com>');

      const rejectedProvider = createSmtpEmailProvider({
        from: 'AbhayaSakhi <dev@gmail.com>',
        transporter: {
          async sendMail() {
            return {
              accepted: [],
              rejected: ['bad@example.com'],
              response: '550 User unknown',
            };
          },
          async verify() {
            return true;
          },
        },
      });

      const badRes = await rejectedProvider.send({
        recipientEmail: 'bad@example.com',
        subject: 'Rejected Test',
        html: '<p>Test</p>',
        text: 'Test',
      });
      assert.equal(badRes.success, false);
      assert.equal(badRes.errorCode, 'RECIPIENT_REJECTED');
    });
  });

  describe('10. All existing AbhayaSakhi email workflows preserve content & privacy', () => {
    it('routes all 7 workflows cleanly through Brevo provider preserving recipient, subject, HTML, and text', async () => {
      const capturedRequests: Array<{
        url: string;
        apiKey: string;
        body: Record<string, any>;
      }> = [];

      const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const body = JSON.parse(String(init?.body ?? '{}'));
        capturedRequests.push({
          url: String(input),
          apiKey: headers['api-key'],
          body,
        });
        return new Response(
          JSON.stringify({ messageId: `<wf-${capturedRequests.length}@brevo.test>` }),
          { status: 201 }
        );
      }) as typeof fetch;

      setEmailProviderOverrideForTests(
        createBrevoEmailProvider({
          apiKey: DUMMY_BREVO_KEY,
          senderEmail: 'noreply@abhayasakhi.org',
          senderName: 'AbhayaSakhi',
          fetchImpl: mockFetch,
        })
      );

      // 1. Account Verification OTP
      const r1 = await sendVerificationOtpEmail('user1@example.com', '482910', 'Asha');
      assert.equal(r1.success, true);

      // 2. Password Reset
      const r2 = await sendPasswordResetEmail(
        'user2@example.com',
        'https://abhayasakhi.onrender.com/reset-password?token=tok123',
        'Meera'
      );
      assert.equal(r2.success, true);

      // 3. Trusted Contact Email OTP
      const r3 = await sendContactVerificationOtpEmail({
        recipientEmail: 'contact1@example.com',
        recipientName: 'Kavita',
        ownerName: 'Asha',
        otp: '654321',
      });
      assert.equal(r3.success, true);

      // 4. Trusted Contact Invitation
      const r4 = await sendContactInvitationEmail({
        recipientEmail: 'contact2@example.com',
        recipientName: 'Priya',
        ownerName: 'Asha',
        relationship: 'Sister',
        permissions: { canReceiveSos: true, canViewJourney: true, canViewLocation: false },
        invitationUrl: 'https://abhayasakhi.onrender.com/contact-invitation?token=inv123',
      });
      assert.equal(r4.success, true);

      // 5. Emergency SOS Alert (with location)
      const r5 = await sendEmergencySosAlertEmail({
        recipientEmail: 'sos@example.com',
        recipientName: 'Priya',
        requesterName: 'Asha',
        requesterPhone: '+919876543210',
        activatedAtIso: '2026-12-03T00:00:00.000Z',
        note: 'Need immediate assistance',
        mapUrl: 'https://www.openstreetmap.org/?mlat=12.9716&mlon=77.5946',
        locationLabel: 'MG Road',
        ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=ack123',
      });
      assert.equal(r5.success, true);

      // 6. Emergency Resolved Update
      const r6 = await sendEmergencyResolvedEmail({
        recipientEmail: 'sos@example.com',
        recipientName: 'Priya',
        requesterName: 'Asha',
        resolvedAtIso: '2026-12-03T00:15:00.000Z',
      });
      assert.equal(r6.success, true);

      // 7a. Journey Status Email (private destination omitted when destinationLabel=null)
      const r7a = await sendJourneyStatusEmail({
        recipientEmail: 'guardian@example.com',
        recipientName: 'Priya',
        ownerName: 'Asha',
        eventType: 'STARTED',
        journeyTitle: 'Late Commute',
        destinationLabel: null,
        estimatedArrivalAtIso: '2026-12-03T01:00:00.000Z',
        liveViewUrl: 'https://abhayasakhi.onrender.com/journey-live?token=jrn123',
        note: 'Sharing check-in status',
      });
      assert.equal(r7a.success, true);

      // 7b. Journey Missed-Arrival Escalation
      const r7b = await sendJourneyStatusEmail({
        recipientEmail: 'guardian@example.com',
        recipientName: 'Priya',
        ownerName: 'Asha',
        eventType: 'MISSED_ARRIVAL_ESCALATION',
        journeyTitle: 'Late Commute',
        destinationLabel: 'Indiranagar',
        estimatedArrivalAtIso: '2026-12-03T01:00:00.000Z',
        liveViewUrl: null,
        note: null,
      });
      assert.equal(r7b.success, true);

      assert.equal(capturedRequests.length, 8);
      for (const req of capturedRequests) {
        assert.equal(req.url, BREVO_API_ENDPOINT);
        assert.equal(req.apiKey, DUMMY_BREVO_KEY);
      }

      assert.equal(capturedRequests[0].body.to[0].email, 'user1@example.com');
      assert.equal(capturedRequests[0].body.subject, 'AbhayaSakhi — Verify Your Email Address');
      assert(capturedRequests[0].body.htmlContent.includes('482910'));
      assert(capturedRequests[0].body.textContent.includes('482910'));

      assert.equal(capturedRequests[1].body.to[0].email, 'user2@example.com');
      assert.equal(capturedRequests[1].body.subject, 'AbhayaSakhi — Reset Your Password');
      assert(capturedRequests[1].body.htmlContent.includes('token=tok123'));

      assert.equal(capturedRequests[2].body.to[0].email, 'contact1@example.com');
      assert.equal(
        capturedRequests[2].body.subject,
        'AbhayaSakhi — Trusted Contact Email Verification Code'
      );
      assert(capturedRequests[2].body.htmlContent.includes('654321'));

      assert.equal(capturedRequests[3].body.to[0].email, 'contact2@example.com');
      assert.equal(
        capturedRequests[3].body.subject,
        'AbhayaSakhi — Trusted Contact Invitation from Asha'
      );
      assert(capturedRequests[3].body.htmlContent.includes('token=inv123'));

      assert.equal(capturedRequests[4].body.to[0].email, 'sos@example.com');
      assert.equal(capturedRequests[4].body.subject, 'URGENT: AbhayaSakhi Emergency SOS from Asha');
      assert(capturedRequests[4].body.htmlContent.includes('ack123'));
      assert(capturedRequests[4].body.htmlContent.includes('12.9716'));

      // 5b. Emergency SOS Alert with mapUrl omitted preserves location privacy
      const r5Private = await sendEmergencySosAlertEmail({
        recipientEmail: 'sos@example.com',
        recipientName: 'Priya',
        requesterName: 'Asha',
        requesterPhone: null,
        activatedAtIso: '2026-12-03T00:00:00.000Z',
        note: null,
        mapUrl: null,
        locationLabel: null,
        ackUrl: 'https://abhayasakhi.onrender.com/emergency-ack?token=ack-priv',
      });
      assert.equal(r5Private.success, true);
      const privateSosBody = capturedRequests[capturedRequests.length - 1].body;
      assert(
        privateSosBody.htmlContent.includes('No live location coordinates were included in this alert.')
      );
      assert(!privateSosBody.htmlContent.includes('Open Shared Location in Maps'));

      assert.equal(capturedRequests[5].body.to[0].email, 'sos@example.com');
      assert.equal(
        capturedRequests[5].body.subject,
        'AbhayaSakhi Update — Asha marked SOS resolved'
      );

      assert.equal(capturedRequests[6].body.to[0].email, 'guardian@example.com');
      assert.equal(capturedRequests[6].body.subject, 'AbhayaSakhi Journey Started — Asha');
      assert(capturedRequests[6].body.htmlContent.includes('Private destination'));
      assert(capturedRequests[6].body.htmlContent.includes('jrn123'));

      assert.equal(capturedRequests[7].body.to[0].email, 'guardian@example.com');
      assert.equal(
        capturedRequests[7].body.subject,
        'URGENT: Missed Journey Arrival for Asha'
      );
      assert(capturedRequests[7].body.htmlContent.includes('Indiranagar'));
      assert(!capturedRequests[7].body.htmlContent.includes('Open Authorized Journey View'));
    });
  });

  describe('12. Phase 2.1 API Response Serialization (SMTP vs Brevo)', () => {
    it('serializes providerAccepted=true and smtpAccepted=false when Brevo accepts email', async () => {
      const mockFetch = (async () =>
        new Response(JSON.stringify({ messageId: '<brevo-api-msg@brevo.test>' }), {
          status: 201,
        })) as typeof fetch;

      setEmailProviderOverrideForTests(
        createBrevoEmailProvider({
          apiKey: DUMMY_BREVO_KEY,
          senderEmail: 'alerts@abhayasakhi.org',
          fetchImpl: mockFetch,
        })
      );

      const otpEmailRes = await sendVerificationOtpEmail('asha@example.com', '123456', 'Asha');
      assert.deepEqual(buildEmailDeliveryStatusMeta(otpEmailRes), {
        provider: 'brevo',
        providerAccepted: true,
        smtpAccepted: false,
      });

      const registerJson = buildRegisterEmailResponse('asha@example.com', otpEmailRes);
      assert.equal(registerJson.provider, 'brevo');
      assert.equal(registerJson.providerAccepted, true);
      assert.equal(registerJson.smtpAccepted, false);
      assert(!registerJson.message.toLowerCase().includes('gmail smtp'));

      const resendJson = buildResendOtpResponse(otpEmailRes);
      assert.equal(resendJson.provider, 'brevo');
      assert.equal(resendJson.providerAccepted, true);
      assert.equal(resendJson.smtpAccepted, false);

      const contactOtpRes = await sendContactVerificationOtpEmail({
        recipientEmail: 'contact@example.com',
        recipientName: 'Priya',
        ownerName: 'Asha',
        otp: '654321',
      });
      const contactOtpJson = buildContactOtpResponse(contactOtpRes);
      assert.equal(contactOtpJson.provider, 'brevo');
      assert.equal(contactOtpJson.providerAccepted, true);
      assert.equal(contactOtpJson.smtpAccepted, false);
      assert(!String(contactOtpJson.message).toLowerCase().includes('gmail smtp'));

      const inviteRes = await sendContactInvitationEmail({
        recipientEmail: 'contact@example.com',
        recipientName: 'Priya',
        ownerName: 'Asha',
        relationship: 'Sister',
        permissions: { canReceiveSos: true, canViewJourney: true, canViewLocation: false },
        invitationUrl: 'https://abhayasakhi.onrender.com/contact-invitation?token=abc',
      });
      const inviteJson = buildContactInviteResponse(inviteRes, { id: 'c-1' });
      assert.equal(inviteJson.provider, 'brevo');
      assert.equal(inviteJson.providerAccepted, true);
      assert.equal(inviteJson.smtpAccepted, false);
      assert.deepEqual(inviteJson.contact, { id: 'c-1' });
    });

    it('serializes providerAccepted=true and smtpAccepted=true only when SMTP accepts email', async () => {
      setEmailProviderOverrideForTests(
        createSmtpEmailProvider({
          from: 'AbhayaSakhi <dev@gmail.com>',
          transporter: {
            async sendMail() {
              return {
                accepted: ['asha@example.com', 'contact@example.com'],
                rejected: [],
                messageId: '<smtp-accepted@gmail.com>',
              };
            },
            async verify() {
              return true;
            },
          },
        })
      );

      const otpEmailRes = await sendVerificationOtpEmail('asha@example.com', '123456', 'Asha');
      assert.deepEqual(buildEmailDeliveryStatusMeta(otpEmailRes), {
        provider: 'smtp',
        providerAccepted: true,
        smtpAccepted: true,
      });

      const registerJson = buildRegisterEmailResponse('asha@example.com', otpEmailRes);
      assert.equal(registerJson.provider, 'smtp');
      assert.equal(registerJson.providerAccepted, true);
      assert.equal(registerJson.smtpAccepted, true);

      const resendJson = buildResendOtpResponse(otpEmailRes);
      assert.equal(resendJson.provider, 'smtp');
      assert.equal(resendJson.providerAccepted, true);
      assert.equal(resendJson.smtpAccepted, true);

      const contactOtpRes = await sendContactVerificationOtpEmail({
        recipientEmail: 'contact@example.com',
        recipientName: 'Priya',
        ownerName: 'Asha',
        otp: '654321',
      });
      const contactOtpJson = buildContactOtpResponse(contactOtpRes);
      assert.equal(contactOtpJson.provider, 'smtp');
      assert.equal(contactOtpJson.providerAccepted, true);
      assert.equal(contactOtpJson.smtpAccepted, true);
    });

    it('serializes providerAccepted=false and smtpAccepted=false when email submission fails', () => {
      const failedBrevo = {
        success: false,
        provider: 'brevo' as const,
        providerAccepted: false,
        smtpAccepted: false,
        errorCode: 'AUTH_ERROR' as const,
        error: 'Auth error',
      };

      const regErr = buildRegisterEmailResponse('asha@example.com', failedBrevo);
      assert.equal(regErr.provider, 'brevo');
      assert.equal(regErr.providerAccepted, false);
      assert.equal(regErr.smtpAccepted, false);
      assert.equal(regErr.emailDeliveryFailed, true);

      const resendErr = buildResendOtpResponse(failedBrevo);
      assert.equal(resendErr.status, 'error');
      assert.equal(resendErr.provider, 'brevo');
      assert.equal(resendErr.providerAccepted, false);
      assert.equal(resendErr.smtpAccepted, false);

      const otpErr = buildContactOtpResponse(failedBrevo);
      assert.equal(otpErr.status, 'error');
      assert.equal(otpErr.providerAccepted, false);
      assert.equal(otpErr.smtpAccepted, false);

      const inviteErr = buildContactInviteResponse(failedBrevo);
      assert.equal(inviteErr.status, 'error');
      assert.equal(inviteErr.providerAccepted, false);
      assert.equal(inviteErr.smtpAccepted, false);
    });
  });
});

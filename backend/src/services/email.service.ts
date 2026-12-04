import crypto from 'crypto';
import dns from 'dns/promises';
import nodemailer from 'nodemailer';
import { env } from '../config/env';

export const BREVO_API_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
export const DEFAULT_BREVO_TIMEOUT_MS = 10_000;

export type EmailProviderName = 'smtp' | 'brevo';

export type EmailDeliveryOutcome =
  | 'ACCEPTED_BY_PROVIDER'
  | 'REJECTED'
  | 'TIMED_OUT'
  | 'NETWORK_ERROR'
  | 'CONFIG_ERROR'
  | 'UNKNOWN_OUTCOME';

export interface EmailAddress {
  email: string;
  name?: string;
}

export type EmailRecipientInput = string | EmailAddress;

export interface EmailDispatchPayload {
  recipientEmail?: string;
  to?: EmailRecipientInput | EmailRecipientInput[];
  cc?: EmailRecipientInput | EmailRecipientInput[];
  bcc?: EmailRecipientInput | EmailRecipientInput[];
  replyTo?: EmailRecipientInput;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

export interface EmailProvider {
  readonly name: EmailProviderName;
  send(payload: EmailDispatchPayload): Promise<SendEmailResult>;
}

export interface SmtpTransporterLike {
  sendMail(mailOptions: Record<string, unknown>): Promise<any>;
  verify(): Promise<unknown>;
}

// Lazy/conditional Nodemailer transporter for local SMTP delivery
export const createSmtpTransporter = (config?: {
  host?: string;
  port?: number;
  secure?: boolean;
  user?: string;
  pass?: string;
}): SmtpTransporterLike => {
  const user = config?.user ?? env.SMTP_USER;
  const pass = config?.pass ?? env.SMTP_PASS;
  return nodemailer.createTransport({
    host: config?.host ?? env.SMTP_HOST,
    port: config?.port ?? env.SMTP_PORT,
    secure: config?.secure ?? env.SMTP_SECURE, // true for 465, false for 587
    family: 4,
    ...(user && pass
      ? {
          auth: {
            user,
            pass,
          },
        }
      : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 12_000,
    socketTimeout: 20_000,
  } as any);
};

export const transporter = createSmtpTransporter();

export type EmailErrorCode =
  | 'AUTH_ERROR'
  | 'RECIPIENT_REJECTED'
  | 'INVALID_RECIPIENT_DOMAIN'
  | 'RATE_LIMITED'
  | 'CONNECTION_ERROR'
  | 'DELIVERY_FAILED';

export interface SendEmailResult {
  success: boolean;
  provider?: EmailProviderName;
  providerAccepted?: boolean;
  smtpAccepted?: boolean;
  deliveryOutcome?: EmailDeliveryOutcome;
  messageId?: string;
  errorCode?: EmailErrorCode;
  error?: string;
  isSandboxRestriction?: boolean;
}

export interface SmtpVerifyResult {
  success: boolean;
  errorCode?: EmailErrorCode;
  message: string;
}

export interface DomainValidationResult {
  valid: boolean;
  reason?: string;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Classifies Nodemailer / Gmail SMTP errors into safe, user-facing categories
 * without exposing credentials, passwords, OTPs, or internal stack traces.
 */
export const classifySmtpError = (
  err: any
): { errorCode: EmailErrorCode; userMessage: string } => {
  const code = String(err?.code || '').toUpperCase();
  const responseCode = Number(err?.responseCode || 0);
  const rawMessage = String(err?.message || '').toLowerCase();
  const responseText = String(err?.response || '').toLowerCase();
  const combined = `${rawMessage} ${responseText}`;

  if (
    code === 'EAUTH' ||
    responseCode === 535 ||
    responseCode === 534 ||
    combined.includes('username and password not accepted') ||
    combined.includes('invalid login') ||
    combined.includes('badcredentials')
  ) {
    return {
      errorCode: 'AUTH_ERROR',
      userMessage:
        'Email server authentication failed. Please contact the administrator to verify the Gmail SMTP configuration.',
    };
  }

  if (
    responseCode === 421 ||
    responseCode === 450 ||
    responseCode === 451 ||
    responseCode === 452 ||
    combined.includes('daily user sending limit') ||
    combined.includes('rate limit') ||
    combined.includes('try again later')
  ) {
    return {
      errorCode: 'RATE_LIMITED',
      userMessage:
        'The email provider temporarily rate-limited message sending. Please wait a minute and try again.',
    };
  }

  if (
    code === 'EENVELOPE' ||
    responseCode === 550 ||
    responseCode === 551 ||
    responseCode === 553 ||
    responseCode === 501 ||
    responseCode === 504 ||
    combined.includes('recipient address rejected') ||
    combined.includes('user unknown') ||
    combined.includes('no such user') ||
    combined.includes('address not found')
  ) {
    return {
      errorCode: 'RECIPIENT_REJECTED',
      userMessage:
        'The email address was rejected by the mail server. Please check the spelling of your email address.',
    };
  }

  if (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKET' ||
    code === 'ECONNECTION' ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'EDNS' ||
    code === 'ENOTFOUND' ||
    combined.includes('timeout') ||
    combined.includes('econnrefused')
  ) {
    return {
      errorCode: 'CONNECTION_ERROR',
      userMessage:
        'Could not reach the email server in time. Please try again in a few moments.',
    };
  }

  return {
    errorCode: 'DELIVERY_FAILED',
    userMessage:
      'Unable to send the verification email right now. Please verify your email address and try again.',
  };
};

/**
 * Checks whether the recipient email domain has valid mail routing (MX or A/AAAA fallback).
 * Catches nonexistent domains, typo domains, and RFC 7505 Null MX domains (such as example.com)
 * before submitting to Gmail SMTP, avoiding delayed asynchronous bounces.
 */
export const validateRecipientDomain = async (
  email: string
): Promise<DomainValidationResult> => {
  const parts = email.toLowerCase().trim().split('@');
  if (parts.length !== 2 || !parts[1]) {
    return { valid: false, reason: 'Please enter a valid email address.' };
  }

  const domain = parts[1];

  const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Object.assign(new Error('DNS timeout'), { code: 'ETIMEOUT' })), ms);
      promise.then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });

  try {
    const mxRecords = await withTimeout(dns.resolveMx(domain), 2500);
    const activeMx = mxRecords.filter(
      (rec) => rec.exchange && rec.exchange.trim() !== '' && rec.exchange.trim() !== '.'
    );

    if (activeMx.length === 0) {
      return {
        valid: false,
        reason: `The email domain "${domain}" does not accept incoming email. Please use a real email address.`,
      };
    }

    return { valid: true };
  } catch (err: any) {
    const code = String(err?.code || '').toUpperCase();

    if (code === 'ENOTFOUND' || code === 'NXDOMAIN') {
      return {
        valid: false,
        reason: `The email domain "${domain}" does not exist. Please check your email address for typos.`,
      };
    }

    if (code === 'ENODATA') {
      // RFC 5321 allows fallback to A/AAAA records when MX is absent
      try {
        const aRecords = await withTimeout(dns.resolve4(domain), 2000);
        if (aRecords.length > 0) return { valid: true };
      } catch {
        // Check IPv6 fallback below
      }
      try {
        const aaaaRecords = await withTimeout(dns.resolve6(domain), 2000);
        if (aaaaRecords.length > 0) return { valid: true };
      } catch {
        // Neither MX nor A/AAAA exists
      }
      return {
        valid: false,
        reason: `The email domain "${domain}" is not configured to receive email.`,
      };
    }

    // Do not block legitimate users on transient local DNS timeouts
    return { valid: true };
  }
};

const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Parses either a plain email, "Display Name <email>" string, or EmailAddress object.
 */
export const parseEmailAddress = (input: EmailRecipientInput): EmailAddress | null => {
  if (typeof input === 'object' && input !== null) {
    const email = String(input.email || '').toLowerCase().trim();
    if (!BASIC_EMAIL_REGEX.test(email)) return null;
    const name = input.name?.trim();
    return name ? { email, name } : { email };
  }

  const raw = String(input || '').trim();
  if (!raw) return null;

  const angleMatch = raw.match(/^(.*)<([^<>]+)>$/);
  if (angleMatch) {
    const displayName = angleMatch[1].trim().replace(/^["']|["']$/g, '').trim();
    const email = angleMatch[2].toLowerCase().trim();
    if (!BASIC_EMAIL_REGEX.test(email)) return null;
    return displayName ? { email, name: displayName } : { email };
  }

  const email = raw.toLowerCase();
  if (!BASIC_EMAIL_REGEX.test(email)) return null;
  return { email };
};

const normalizeRecipientList = (
  input?: EmailRecipientInput | EmailRecipientInput[]
): EmailAddress[] => {
  if (!input) return [];
  const items = Array.isArray(input) ? input : [input];
  const expanded: EmailRecipientInput[] = [];

  for (const item of items) {
    if (typeof item === 'string' && item.includes(',')) {
      for (const part of item.split(',')) {
        expanded.push(part);
      }
    } else {
      expanded.push(item);
    }
  }

  const deduped = new Map<string, EmailAddress>();
  for (const entry of expanded) {
    const parsed = parseEmailAddress(entry);
    if (parsed && !deduped.has(parsed.email)) {
      deduped.set(parsed.email, parsed);
    }
  }

  return Array.from(deduped.values());
};

const formatSmtpAddress = (addr: EmailAddress): string =>
  addr.name ? `${addr.name} <${addr.email}>` : addr.email;

const resolveBrevoSender = (overrides?: {
  senderEmail?: string;
  senderName?: string;
  smtpFrom?: string;
}): EmailAddress | null => {
  const smtpParsed = parseEmailAddress(overrides?.smtpFrom ?? env.SMTP_FROM);
  const emailRaw = (overrides?.senderEmail ?? env.BREVO_SENDER_EMAIL ?? '').trim().toLowerCase();
  if (!BASIC_EMAIL_REGEX.test(emailRaw)) {
    return null;
  }
  const nameRaw =
    (overrides?.senderName ?? env.BREVO_SENDER_NAME)?.trim() ||
    smtpParsed?.name ||
    'AbhayaSakhi';
  return { email: emailRaw, name: nameRaw };
};

const sanitizeForLog = (raw: unknown, secret?: string): string => {
  let text = String(raw || '').replace(/[\r\n]+/g, ' ').trim();
  if (secret && secret.trim()) {
    text = text.split(secret.trim()).join('[REDACTED]');
  }
  text = text.replace(/xkeysib-[a-zA-Z0-9_-]+/g, '[REDACTED_BREVO_KEY]');
  return text.slice(0, 180);
};

/**
 * Safely verifies connectivity to the configured email provider.
 * Never exposes credentials or passwords in output or errors.
 */
export const verifySmtpConnection = async (): Promise<SmtpVerifyResult> => {
  if (env.EMAIL_PROVIDER === 'brevo') {
    const sender = resolveBrevoSender();
    const apiKey = env.BREVO_API_KEY?.trim();
    if (!apiKey || !sender) {
      return {
        success: false,
        errorCode: 'AUTH_ERROR',
        message: 'Brevo email configuration is incomplete.',
      };
    }
    return {
      success: true,
      message: 'Brevo HTTPS email provider is configured.',
    };
  }

  try {
    await transporter.verify();
    return {
      success: true,
      message: 'Gmail SMTP connection verified successfully.',
    };
  } catch (err: any) {
    const classified = classifySmtpError(err);
    return {
      success: false,
      errorCode: classified.errorCode,
      message: classified.userMessage,
    };
  }
};

export interface SmtpProviderOptions {
  transporter?: SmtpTransporterLike;
  from?: string;
}

/**
 * Creates the Nodemailer SMTP email provider (retained for local development).
 */
export const createSmtpEmailProvider = (
  options?: SmtpProviderOptions
): EmailProvider => {
  const smtpClient = options?.transporter ?? transporter;
  const fromHeader = options?.from ?? env.SMTP_FROM;

  return {
    name: 'smtp',
    async send(payload: EmailDispatchPayload): Promise<SendEmailResult> {
      const toList = normalizeRecipientList(payload.to ?? payload.recipientEmail);
      if (toList.length === 0) {
        return {
          success: false,
          provider: 'smtp',
          providerAccepted: false,
          smtpAccepted: false,
          deliveryOutcome: 'REJECTED',
          errorCode: 'RECIPIENT_REJECTED',
          error: 'Please provide a valid recipient email address.',
        };
      }

      const ccList = normalizeRecipientList(payload.cc);
      const bccList = normalizeRecipientList(payload.bcc);
      const replyToAddr = payload.replyTo ? parseEmailAddress(payload.replyTo) : null;
      const expectedEmails = new Set(toList.map((r) => r.email));
      const maxAttempts = 2;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const info = await smtpClient.sendMail({
            from: fromHeader,
            to: toList.map(formatSmtpAddress).join(', '),
            ...(ccList.length > 0 ? { cc: ccList.map(formatSmtpAddress).join(', ') } : {}),
            ...(bccList.length > 0 ? { bcc: bccList.map(formatSmtpAddress).join(', ') } : {}),
            ...(replyToAddr ? { replyTo: formatSmtpAddress(replyToAddr) } : {}),
            subject: payload.subject,
            html: payload.html,
            text: payload.text,
            headers: {
              'X-Entity-Ref-ID': crypto.randomUUID(),
              ...payload.headers,
            },
          });

          const rejectedList = Array.isArray(info.rejected)
            ? info.rejected.map((a: any) => String(a).toLowerCase().trim())
            : [];
          const acceptedList = Array.isArray(info.accepted)
            ? info.accepted.map((a: any) => String(a).toLowerCase().trim())
            : [];

          const allExpectedAccepted = Array.from(expectedEmails).every((email) =>
            acceptedList.includes(email)
          );

          if (rejectedList.length > 0 || acceptedList.length === 0 || !allExpectedAccepted) {
            console.error('⚠️ [EmailService] SMTP server rejected recipient:', {
              rejectedCount: rejectedList.length,
              acceptedCount: acceptedList.length,
              response: info.response,
            });
            return {
              success: false,
              provider: 'smtp',
              providerAccepted: false,
              smtpAccepted: false,
              deliveryOutcome: 'REJECTED',
              errorCode: 'RECIPIENT_REJECTED',
              error:
                'The email address was rejected by the mail server. Please check the spelling of your email address.',
            };
          }

          return {
            success: true,
            provider: 'smtp',
            providerAccepted: true,
            smtpAccepted: true,
            deliveryOutcome: 'ACCEPTED_BY_PROVIDER',
            messageId: info.messageId,
          };
        } catch (err: any) {
          const classified = classifySmtpError(err);
          console.error(
            `⚠️ [EmailService] SMTP delivery error (attempt ${attempt}/${maxAttempts}):`,
            classified.errorCode,
            err?.code || 'NO_CODE',
            err?.responseCode || ''
          );
          if (classified.errorCode === 'CONNECTION_ERROR' && attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 800));
            continue;
          }
          return {
            success: false,
            provider: 'smtp',
            providerAccepted: false,
            smtpAccepted: false,
            deliveryOutcome:
              classified.errorCode === 'CONNECTION_ERROR' ? 'NETWORK_ERROR' : 'REJECTED',
            errorCode: classified.errorCode,
            error: classified.userMessage,
          };
        }
      }

      return {
        success: false,
        provider: 'smtp',
        providerAccepted: false,
        smtpAccepted: false,
        deliveryOutcome: 'NETWORK_ERROR',
        errorCode: 'CONNECTION_ERROR',
        error: 'Could not reach the email server in time. Please try again in a few moments.',
      };
    },
  };
};

export interface BrevoProviderOptions {
  apiKey?: string;
  senderEmail?: string;
  senderName?: string;
  smtpFrom?: string;
  timeoutMs?: number;
  endpoint?: string;
  fetchImpl?: typeof fetch;
}

const classifyBrevoHttpError = (
  status: number,
  parsedBody: Record<string, unknown> | null
): {
  errorCode: EmailErrorCode;
  deliveryOutcome: EmailDeliveryOutcome;
  userMessage: string;
} => {
  if (status === 401 || status === 403) {
    return {
      errorCode: 'AUTH_ERROR',
      deliveryOutcome: 'REJECTED',
      userMessage:
        'Transactional email authentication failed. Please contact the administrator to verify email provider configuration.',
    };
  }

  if (status === 429) {
    return {
      errorCode: 'RATE_LIMITED',
      deliveryOutcome: 'REJECTED',
      userMessage:
        'The email provider temporarily rate-limited message sending. Please wait a minute and try again.',
    };
  }

  if (status >= 500) {
    return {
      errorCode: 'DELIVERY_FAILED',
      deliveryOutcome: 'UNKNOWN_OUTCOME',
      userMessage:
        'The transactional email service returned a server error. Delivery is unconfirmed; please try again shortly.',
    };
  }

  const providerCode = String(parsedBody?.code || '').toLowerCase();
  const providerMessage = String(parsedBody?.message || '').toLowerCase();
  const combined = `${providerCode} ${providerMessage}`;

  if (
    combined.includes('sender') ||
    combined.includes('unverified') ||
    combined.includes('unauthorized sender')
  ) {
    return {
      errorCode: 'AUTH_ERROR',
      deliveryOutcome: 'REJECTED',
      userMessage:
        'Transactional email sender configuration was rejected by the email provider. Please verify the sender address.',
    };
  }

  if (
    combined.includes('recipient') ||
    combined.includes('blacklisted') ||
    combined.includes('blocked') ||
    combined.includes('invalid email') ||
    combined.includes('to is missing')
  ) {
    return {
      errorCode: 'RECIPIENT_REJECTED',
      deliveryOutcome: 'REJECTED',
      userMessage:
        'The email address was rejected by the email provider. Please check the spelling of the email address.',
    };
  }

  return {
    errorCode: 'DELIVERY_FAILED',
    deliveryOutcome: 'REJECTED',
    userMessage:
      'The transactional email request could not be accepted. Please verify the details and try again.',
  };
};

/**
 * Creates the Brevo HTTPS Transactional Email API v3 provider (for Render production).
 * Never retries ambiguous timeouts or 5xx responses automatically to avoid duplicate alerts.
 */
export const createBrevoEmailProvider = (
  options?: BrevoProviderOptions
): EmailProvider => {
  const endpoint = options?.endpoint ?? BREVO_API_ENDPOINT;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_BREVO_TIMEOUT_MS;
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;

  return {
    name: 'brevo',
    async send(payload: EmailDispatchPayload): Promise<SendEmailResult> {
      const apiKey = (options?.apiKey ?? env.BREVO_API_KEY ?? '').trim();
      const sender = resolveBrevoSender({
        senderEmail: options?.senderEmail,
        senderName: options?.senderName,
        smtpFrom: options?.smtpFrom,
      });

      if (!apiKey || !sender) {
        console.error('⚠️ [EmailService] Brevo configuration missing API key or valid sender email.');
        return {
          success: false,
          provider: 'brevo',
          providerAccepted: false,
          smtpAccepted: false,
          deliveryOutcome: 'CONFIG_ERROR',
          errorCode: 'AUTH_ERROR',
          error:
            'Transactional email provider is not configured. Please verify Brevo API credentials.',
        };
      }

      if (typeof fetchFn !== 'function') {
        return {
          success: false,
          provider: 'brevo',
          providerAccepted: false,
          smtpAccepted: false,
          deliveryOutcome: 'CONFIG_ERROR',
          errorCode: 'DELIVERY_FAILED',
          error: 'HTTPS client is unavailable in this Node runtime.',
        };
      }

      const toList = normalizeRecipientList(payload.to ?? payload.recipientEmail);
      if (toList.length === 0) {
        return {
          success: false,
          provider: 'brevo',
          providerAccepted: false,
          smtpAccepted: false,
          deliveryOutcome: 'REJECTED',
          errorCode: 'RECIPIENT_REJECTED',
          error: 'Please provide a valid recipient email address.',
        };
      }

      const ccList = normalizeRecipientList(payload.cc);
      const bccList = normalizeRecipientList(payload.bcc);
      const replyToAddr = payload.replyTo ? parseEmailAddress(payload.replyTo) : null;

      const requestBody: Record<string, unknown> = {
        sender: {
          name: sender.name || 'AbhayaSakhi',
          email: sender.email,
        },
        to: toList,
        ...(ccList.length > 0 ? { cc: ccList } : {}),
        ...(bccList.length > 0 ? { bcc: bccList } : {}),
        ...(replyToAddr ? { replyTo: replyToAddr } : {}),
        subject: payload.subject,
        htmlContent: payload.html,
        textContent: payload.text,
        headers: {
          'X-Entity-Ref-ID': crypto.randomUUID(),
          ...payload.headers,
        },
      };

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'api-key': apiKey,
          },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });

        const rawText = await response.text();
        let parsedBody: Record<string, unknown> | null = null;
        if (rawText) {
          try {
            const parsed = JSON.parse(rawText);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              parsedBody = parsed as Record<string, unknown>;
            }
          } catch {
            parsedBody = null;
          }
        }

        if (!response.ok) {
          const classified = classifyBrevoHttpError(response.status, parsedBody);
          const safeCode = sanitizeForLog(parsedBody?.code || 'HTTP_ERROR', apiKey);
          console.error('⚠️ [EmailService] Brevo API rejected request:', {
            httpStatus: response.status,
            providerCode: safeCode || 'UNKNOWN',
          });
          return {
            success: false,
            provider: 'brevo',
            providerAccepted: false,
            smtpAccepted: false,
            deliveryOutcome: classified.deliveryOutcome,
            errorCode: classified.errorCode,
            error: classified.userMessage,
          };
        }

        const messageId =
          parsedBody && typeof parsedBody.messageId === 'string'
            ? parsedBody.messageId.trim()
            : '';

        if (!parsedBody || !messageId) {
          console.error('⚠️ [EmailService] Malformed Brevo 2xx response (missing messageId).', {
            httpStatus: response.status,
          });
          return {
            success: false,
            provider: 'brevo',
            providerAccepted: false,
            smtpAccepted: false,
            deliveryOutcome: 'UNKNOWN_OUTCOME',
            errorCode: 'DELIVERY_FAILED',
            error:
              'Received an unexpected response from the email provider. Delivery status is unconfirmed.',
          };
        }

        // Provider API accepted message for queued processing; does not guarantee inbox placement
        return {
          success: true,
          provider: 'brevo',
          providerAccepted: true,
          smtpAccepted: false,
          deliveryOutcome: 'ACCEPTED_BY_PROVIDER',
          messageId,
        };
      } catch (err: any) {
        const isAbort =
          err?.name === 'AbortError' ||
          err?.name === 'TimeoutError' ||
          String(err?.message || '').toLowerCase().includes('aborted');

        if (isAbort) {
          console.error('⚠️ [EmailService] Brevo API request timed out.');
          return {
            success: false,
            provider: 'brevo',
            providerAccepted: false,
            smtpAccepted: false,
            deliveryOutcome: 'TIMED_OUT',
            errorCode: 'CONNECTION_ERROR',
            error:
              'Email provider request timed out before confirmation. Delivery status is unconfirmed.',
          };
        }

        console.error(
          '⚠️ [EmailService] Brevo network failure:',
          sanitizeForLog(err?.code || err?.name || 'NETWORK_ERROR', apiKey)
        );
        return {
          success: false,
          provider: 'brevo',
          providerAccepted: false,
          smtpAccepted: false,
          deliveryOutcome: 'NETWORK_ERROR',
          errorCode: 'CONNECTION_ERROR',
          error:
            'Could not reach the transactional email service in time. Please try again in a few moments.',
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
};

let emailProviderOverride: EmailProvider | null = null;

/**
 * Resolves the active email provider from EMAIL_PROVIDER unless overridden in isolated tests.
 */
export const getActiveEmailProvider = (): EmailProvider => {
  if (emailProviderOverride) {
    return emailProviderOverride;
  }
  return env.EMAIL_PROVIDER === 'brevo'
    ? createBrevoEmailProvider()
    : createSmtpEmailProvider();
};

/**
 * Allows automated tests to substitute a mocked EmailProvider without mutating .env files.
 */
export const setEmailProviderOverrideForTests = (provider: EmailProvider | null): void => {
  emailProviderOverride = provider;
};

export interface EmailDeliveryStatusMeta {
  provider: EmailProviderName;
  providerAccepted: boolean;
  smtpAccepted: boolean;
}

/**
 * Derives accurate provider status fields for API JSON serialization without claiming inbox delivery.
 * Sets smtpAccepted=true ONLY when the SMTP provider actually accepted the message.
 */
export const buildEmailDeliveryStatusMeta = (
  result: Pick<SendEmailResult, 'success' | 'provider' | 'providerAccepted' | 'smtpAccepted'>
): EmailDeliveryStatusMeta => {
  const provider: EmailProviderName = result.provider ?? env.EMAIL_PROVIDER;
  const providerAccepted = Boolean(result.providerAccepted ?? result.success);
  const smtpAccepted = provider === 'smtp' && Boolean(result.smtpAccepted ?? providerAccepted);

  return {
    provider,
    providerAccepted,
    smtpAccepted,
  };
};

/**
 * Dispatches any transactional email through the configured active provider ('smtp' or 'brevo').
 */
export const dispatchEmail = async (
  params: EmailDispatchPayload
): Promise<SendEmailResult> => {
  const provider = getActiveEmailProvider();
  return provider.send(params);
};

/**
 * Sends a branded 6-digit email verification OTP to the user via the configured email provider.
 *
 * Security & Reliability Guardrails:
 * - Never logs passwords, app passwords, API keys, OTPs, or sensitive payload data.
 * - Inspects provider acceptance and never claims success if rejected or unconfirmed.
 * - Uses unique `X-Entity-Ref-ID` headers so email clients do not collapse resent OTPs into old threads.
 */
export const sendVerificationOtpEmail = async (
  recipientEmail: string,
  otp: string,
  recipientName?: string
): Promise<SendEmailResult> => {
  const normalizedRecipient = recipientEmail.toLowerCase().trim();
  const safeDisplayName = escapeHtml(recipientName ? recipientName.trim() : 'Citizen');
  const plainName = recipientName ? recipientName.trim() : 'Citizen';

  const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>AbhayaSakhi Email Verification</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      background-color: #f8fafc;
      margin: 0;
      padding: 0;
      color: #0f172a;
    }
    .container {
      max-width: 560px;
      margin: 32px auto;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      overflow: hidden;
    }
    .header {
      background: #0284c7;
      color: #ffffff;
      padding: 24px 32px;
      text-align: left;
    }
    .brand-title {
      font-size: 20px;
      font-weight: 700;
      margin: 0;
    }
    .content {
      padding: 32px;
      line-height: 1.6;
    }
    .greeting {
      font-size: 16px;
      font-weight: 600;
      margin-top: 0;
    }
    .instructions {
      font-size: 14px;
      color: #334155;
    }
    .otp-box {
      margin: 24px 0;
      padding: 20px;
      background-color: #f0f9ff;
      border: 1px dashed #0284c7;
      border-radius: 10px;
      text-align: center;
    }
    .otp-code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 36px;
      font-weight: 800;
      letter-spacing: 8px;
      color: #0369a1;
      margin: 0;
    }
    .expiry-notice {
      font-size: 12px;
      font-weight: 600;
      color: #e11d48;
      margin: 8px 0 0 0;
    }
    .security-note {
      font-size: 12px;
      color: #64748b;
      margin-top: 24px;
      border-top: 1px solid #f1f5f9;
      padding-top: 16px;
    }
    .footer {
      background-color: #f8fafc;
      padding: 16px 32px;
      text-align: center;
      font-size: 11px;
      color: #94a3b8;
      border-top: 1px solid #e2e8f0;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1 class="brand-title">AbhayaSakhi Email Verification</h1>
    </div>
    <div class="content">
      <p class="greeting">Hello ${safeDisplayName},</p>
      <p class="instructions">
        Use the six-digit verification code below to verify your email address and activate your AbhayaSakhi account:
      </p>

      <div class="otp-box">
        <p class="otp-code">${otp}</p>
        <p class="expiry-notice">Valid for 5 minutes</p>
      </div>

      <p class="instructions">
        This verification code expires in <strong>5 minutes</strong>. If it expires, you can request a new code from the verification screen after the 60-second cooldown.
      </p>

      <p class="security-note">
        If you did not request this code, you can ignore this email. Never share your verification code with anyone.
      </p>
    </div>
    <div class="footer">
      &copy; AbhayaSakhi &bull; Automated Verification Message
    </div>
  </div>
</body>
</html>
  `.trim();

  const plainTextContent = `
AbhayaSakhi - Email Verification

Hello ${plainName},

Your six-digit AbhayaSakhi verification code is: ${otp}

This code expires in 5 minutes.

If you did not request this verification, please disregard this email.
Never share this code with anyone.
  `.trim();

  return dispatchEmail({
    recipientEmail: normalizedRecipient,
    subject: 'AbhayaSakhi — Verify Your Email Address',
    html: htmlContent,
    text: plainTextContent,
  });
};

/**
 * Sends a single-use password reset link to a verified AbhayaSakhi user via the configured email provider.
 * Never logs the reset URL or token.
 */
export const sendPasswordResetEmail = async (
  recipientEmail: string,
  resetUrl: string,
  recipientName?: string
): Promise<SendEmailResult> => {
  const normalizedRecipient = recipientEmail.toLowerCase().trim();
  const safeDisplayName = escapeHtml(recipientName ? recipientName.trim() : 'Citizen');
  const plainName = recipientName ? recipientName.trim() : 'Citizen';
  const safeResetHref = escapeHtml(resetUrl);

  const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>AbhayaSakhi Password Reset</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      background-color: #f8fafc;
      margin: 0;
      padding: 0;
      color: #0f172a;
    }
    .container {
      max-width: 560px;
      margin: 32px auto;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      overflow: hidden;
    }
    .header {
      background: #0284c7;
      color: #ffffff;
      padding: 24px 32px;
      text-align: left;
    }
    .brand-title {
      font-size: 20px;
      font-weight: 700;
      margin: 0;
    }
    .content {
      padding: 32px;
      line-height: 1.6;
    }
    .greeting {
      font-size: 16px;
      font-weight: 600;
      margin-top: 0;
    }
    .instructions {
      font-size: 14px;
      color: #334155;
    }
    .cta-wrap {
      margin: 24px 0;
      text-align: center;
    }
    .cta-btn {
      display: inline-block;
      background: #0284c7;
      color: #ffffff !important;
      text-decoration: none;
      font-weight: 600;
      font-size: 15px;
      padding: 12px 24px;
      border-radius: 8px;
    }
    .link-box {
      word-break: break-all;
      font-size: 12px;
      color: #475569;
      background: #f1f5f9;
      padding: 12px;
      border-radius: 8px;
      margin-top: 16px;
    }
    .security-note {
      font-size: 13px;
      color: #475569;
      margin-top: 20px;
    }
    .footer {
      padding: 16px 32px;
      background: #f8fafc;
      border-top: 1px solid #e2e8f0;
      font-size: 12px;
      color: #64748b;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1 class="brand-title">AbhayaSakhi Password Reset</h1>
    </div>
    <div class="content">
      <p class="greeting">Hello ${safeDisplayName},</p>
      <p class="instructions">
        We received a request to reset the password for your AbhayaSakhi account. Use the button below to choose a new password:
      </p>

      <div class="cta-wrap">
        <a href="${safeResetHref}" class="cta-btn">Reset Password</a>
      </div>

      <p class="instructions">
        This recovery link expires in <strong>15 minutes</strong> and can only be used once. If the button does not open, copy and paste this link into your browser:
      </p>

      <div class="link-box">${safeResetHref}</div>

      <p class="security-note">
        If you did not request a password reset, you can safely ignore this email. Your existing password remains unchanged.
      </p>
    </div>
    <div class="footer">
      &copy; AbhayaSakhi &bull; Security &amp; Account Recovery
    </div>
  </div>
</body>
</html>
  `.trim();

  const plainTextContent = `
AbhayaSakhi - Password Reset

Hello ${plainName},

We received a request to reset your AbhayaSakhi password.
Open the link below to set a new password (valid for 15 minutes, single-use):

${resetUrl}

If you did not request a password reset, please ignore this email. Your password will remain unchanged.
  `.trim();

  return dispatchEmail({
    recipientEmail: normalizedRecipient,
    subject: 'AbhayaSakhi — Reset Your Password',
    html: htmlContent,
    text: plainTextContent,
  });
};

/**
 * Sends a 6-digit single-use email ownership verification OTP to a trusted contact.
 * Never logs the OTP code.
 */
export const sendContactVerificationOtpEmail = async (params: {
  recipientEmail: string;
  recipientName: string;
  ownerName: string;
  otp: string;
}): Promise<SendEmailResult> => {
  const normalizedRecipient = params.recipientEmail.toLowerCase().trim();
  const safeRecipientName = escapeHtml(params.recipientName.trim() || 'Trusted Contact');
  const safeOwnerName = escapeHtml(params.ownerName.trim() || 'An AbhayaSakhi user');
  const plainRecipientName = params.recipientName.trim() || 'Trusted Contact';
  const plainOwnerName = params.ownerName.trim() || 'An AbhayaSakhi user';

  const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Verify Trusted Contact Email — AbhayaSakhi</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; background: #f8fafc; margin: 0; padding: 0; color: #0f172a; }
    .container { max-width: 560px; margin: 32px auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; }
    .header { background: #116B68; color: #ffffff; padding: 24px 32px; }
    .content { padding: 32px; line-height: 1.6; font-size: 14px; color: #334155; }
    .otp-box { margin: 22px 0; padding: 18px; background: #f0fdfa; border: 1px dashed #116B68; border-radius: 10px; text-align: center; }
    .otp-code { font-family: ui-monospace, monospace; font-size: 34px; font-weight: 800; letter-spacing: 8px; color: #116B68; margin: 0; }
    .footer { padding: 16px 32px; background: #f8fafc; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1 style="margin:0;font-size:20px;">Trusted Contact Email Verification</h1>
    </div>
    <div class="content">
      <p style="margin-top:0;font-weight:600;color:#0f172a;">Hello ${safeRecipientName},</p>
      <p>
        <strong>${safeOwnerName}</strong> listed your email address as a potential Trusted Contact on <strong>AbhayaSakhi</strong>.
        Share this single-use 6-digit code with ${safeOwnerName} only if you recognize them and wish to verify ownership of this email address:
      </p>
      <div class="otp-box">
        <p class="otp-code">${params.otp}</p>
        <p style="margin:8px 0 0;font-size:12px;color:#475569;">Expires in 10 minutes</p>
      </div>
      <p>
        Verifying your email proves inbox ownership only; you will receive a separate invitation to explicitly accept or decline trusted contact permissions.
      </p>
      <p style="font-size:12px;color:#64748b;">
        If you do not know ${safeOwnerName}, ignore this email and do not share the code.
      </p>
    </div>
    <div class="footer">&copy; AbhayaSakhi &bull; Trusted Contact Verification</div>
  </div>
</body>
</html>
  `.trim();

  const plainTextContent = `
AbhayaSakhi - Trusted Contact Email Verification

Hello ${plainRecipientName},

${plainOwnerName} listed your email as a Trusted Contact on AbhayaSakhi.
Verification code: ${params.otp} (expires in 10 minutes, single-use).

Share this code with ${plainOwnerName} only if you recognize this request.
  `.trim();

  return dispatchEmail({
    recipientEmail: normalizedRecipient,
    subject: 'AbhayaSakhi — Trusted Contact Email Verification Code',
    html: htmlContent,
    text: plainTextContent,
  });
};

/**
 * Sends a Trusted Contact invitation email explaining who invited the recipient,
 * what permissions are requested, and providing a single-use expiring Accept/Decline link.
 */
export const sendContactInvitationEmail = async (params: {
  recipientEmail: string;
  recipientName: string;
  ownerName: string;
  relationship: string | null;
  permissions: {
    canReceiveSos: boolean;
    canViewJourney: boolean;
    canViewLocation: boolean;
  };
  invitationUrl: string;
}): Promise<SendEmailResult> => {
  const normalizedRecipient = params.recipientEmail.toLowerCase().trim();
  const safeRecipientName = escapeHtml(params.recipientName.trim() || 'Trusted Contact');
  const safeOwnerName = escapeHtml(params.ownerName.trim() || 'An AbhayaSakhi user');
  const safeRelationship = params.relationship ? ` (${escapeHtml(params.relationship)})` : '';
  const safeUrl = escapeHtml(params.invitationUrl);

  const permissionItems: string[] = [];
  if (params.permissions.canReceiveSos) {
    permissionItems.push('Receive emergency SOS notifications when emergency alerting is active');
  }
  if (params.permissions.canViewJourney) {
    permissionItems.push('Receive journey check-in status updates');
  }
  if (params.permissions.canViewLocation) {
    permissionItems.push('View explicitly shared journey location information when enabled');
  }
  if (permissionItems.length === 0) {
    permissionItems.push('Be listed in their safety circle without active sharing permissions yet');
  }

  const htmlPermissions = permissionItems.map((p) => `<li>${escapeHtml(p)}</li>`).join('');
  const plainPermissions = permissionItems.map((p) => `- ${p}`).join('\n');

  const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Trusted Contact Invitation — AbhayaSakhi</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; background: #f8fafc; margin: 0; padding: 0; color: #0f172a; }
    .container { max-width: 560px; margin: 32px auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; }
    .header { background: #116B68; color: #ffffff; padding: 24px 32px; }
    .content { padding: 32px; line-height: 1.6; font-size: 14px; color: #334155; }
    .box { background: #f6f8f8; border: 1px solid #dce3e2; border-radius: 8px; padding: 14px 18px; margin: 18px 0; }
    .cta-btn { display: inline-block; background: #116B68; color: #ffffff !important; text-decoration: none; font-weight: 600; padding: 12px 24px; border-radius: 8px; }
    .footer { padding: 16px 32px; background: #f8fafc; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1 style="margin:0;font-size:20px;">Trusted Contact Invitation</h1>
    </div>
    <div class="content">
      <p style="margin-top:0;font-weight:600;color:#0f172a;">Hello ${safeRecipientName},</p>
      <p>
        <strong>${safeOwnerName}</strong> invited you${safeRelationship} to serve as a <strong>Trusted Contact</strong> on AbhayaSakhi.
      </p>
      <p>
        Being a Trusted Contact means ${safeOwnerName} may share safety status updates with you according to their consent settings. No information is shared until you explicitly accept this invitation.
      </p>
      <div class="box">
        <p style="margin:0 0 8px;font-weight:600;color:#0f172a;">Permissions requested by ${safeOwnerName}:</p>
        <ul style="margin:0;padding-left:18px;">${htmlPermissions}</ul>
      </div>
      <div style="margin:24px 0;text-align:center;">
        <a href="${safeUrl}" class="cta-btn">Review Invitation &amp; Accept or Decline</a>
      </div>
      <p style="font-size:12px;color:#475569;word-break:break-all;">
        This single-use link expires in 48 hours: ${safeUrl}
      </p>
    </div>
    <div class="footer">&copy; AbhayaSakhi &bull; Consent &amp; Safety Circle Invitation</div>
  </div>
</body>
</html>
  `.trim();

  const plainTextContent = `
AbhayaSakhi - Trusted Contact Invitation

Hello ${params.recipientName.trim()},

${params.ownerName.trim()} invited you${params.relationship ? ` (${params.relationship})` : ''} to serve as a Trusted Contact on AbhayaSakhi.

Permissions requested:
${plainPermissions}

Open this single-use link (expires in 48 hours) to Accept or Decline:
${params.invitationUrl}
  `.trim();

  return dispatchEmail({
    recipientEmail: normalizedRecipient,
    subject: `AbhayaSakhi — Trusted Contact Invitation from ${params.ownerName.trim()}`,
    html: htmlContent,
    text: plainTextContent,
  });
};

/**
 * Sends a real Emergency SOS alert email to an explicitly selected, verified,
 * consenting trusted contact via the configured email provider.
 * Location coordinates and map URL are included ONLY when permitted.
 */
export const sendEmergencySosAlertEmail = async (params: {
  recipientEmail: string;
  recipientName: string;
  requesterName: string;
  requesterPhone: string | null;
  activatedAtIso: string;
  note: string | null;
  mapUrl: string | null;
  locationLabel: string | null;
  ackUrl: string;
}): Promise<SendEmailResult> => {
  const normalizedRecipient = params.recipientEmail.toLowerCase().trim();
  const safeRecipient = escapeHtml(params.recipientName.trim() || 'Trusted Contact');
  const safeRequester = escapeHtml(params.requesterName.trim() || 'An AbhayaSakhi User');
  const safePhone = params.requesterPhone ? escapeHtml(params.requesterPhone.trim()) : null;
  const formattedTime = new Date(params.activatedAtIso).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });
  const safeTime = escapeHtml(`${formattedTime} IST`);
  const safeNote = params.note ? escapeHtml(params.note.trim()) : null;
  const safeMapUrl = params.mapUrl ? escapeHtml(params.mapUrl) : null;
  const safeLocationLabel = params.locationLabel ? escapeHtml(params.locationLabel) : null;
  const safeAckUrl = escapeHtml(params.ackUrl);

  const locationHtml = safeMapUrl
    ? `
      <div style="margin:16px 0;padding:14px 16px;background:#f0fdfa;border:1px solid #bfdcdc;border-radius:8px;">
        <p style="margin:0 0 6px;font-weight:600;color:#116B68;">Shared Location (Explicitly Permitted)</p>
        ${safeLocationLabel ? `<p style="margin:0 0 8px;font-size:13px;color:#334155;">${safeLocationLabel}</p>` : ''}
        <a href="${safeMapUrl}" style="display:inline-block;padding:8px 14px;background:#116B68;color:#ffffff;text-decoration:none;border-radius:6px;font-size:13px;font-weight:600;">
          Open Shared Location in Maps
        </a>
      </div>`
    : `<p style="font-size:13px;color:#64748b;">No live location coordinates were included in this alert.</p>`;

  const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>AbhayaSakhi Emergency Notification</title>
</head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#f8fafc;margin:0;padding:0;color:#0f172a;">
  <div style="max-width:560px;margin:28px auto;background:#ffffff;border:1px solid #f5c2c2;border-radius:12px;overflow:hidden;">
    <div style="background:#d24848;color:#ffffff;padding:22px 28px;">
      <h1 style="margin:0;font-size:20px;">AbhayaSakhi Emergency Notification</h1>
      <p style="margin:6px 0 0;font-size:13px;opacity:0.95;">Triggered by ${safeRequester}</p>
    </div>
    <div style="padding:28px;line-height:1.6;font-size:14px;color:#334155;">
      <p style="margin-top:0;font-weight:600;color:#0f172a;">Hello ${safeRecipient},</p>
      <p>
        <strong>${safeRequester}</strong> has activated an <strong>Emergency SOS</strong> alert and selected you as a verified, consenting trusted contact.
      </p>
      <div style="background:#fdf2f2;border:1px solid #f5c2c2;border-radius:8px;padding:14px 16px;margin:16px 0;">
        <p style="margin:0 0 6px;"><strong>Person Requesting Help:</strong> ${safeRequester}</p>
        <p style="margin:0 0 6px;"><strong>Activation Time:</strong> ${safeTime}</p>
        ${safePhone ? `<p style="margin:0 0 6px;"><strong>Registered Phone:</strong> ${safePhone}</p>` : ''}
        ${safeNote ? `<p style="margin:0;"><strong>Message:</strong> ${safeNote}</p>` : ''}
      </div>
      ${locationHtml}
      <p style="font-size:13px;color:#334155;">
        <strong>Recommended action:</strong> Try calling or messaging ${safeRequester} immediately. If you cannot reach them and suspect real danger, contact official local emergency services (112 in India).
      </p>
      <div style="margin:24px 0;text-align:center;">
        <a href="${safeAckUrl}" style="display:inline-block;background:#116B68;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 24px;border-radius:8px;">
          Acknowledge Receipt of This Alert
        </a>
      </div>
      <p style="font-size:12px;color:#64748b;word-break:break-all;">
        If the button does not open, use this link: ${safeAckUrl}
      </p>
    </div>
    <div style="padding:14px 28px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
      &copy; AbhayaSakhi &bull; Emergency Trusted Contact Alert
    </div>
  </div>
</body>
</html>
  `.trim();

  const plainTextContent = `
ABHAYASAKHI EMERGENCY NOTIFICATION

Hello ${params.recipientName.trim()},

${params.requesterName.trim()} activated an Emergency SOS alert and selected you as a trusted contact.

Activation Time: ${formattedTime} IST
${params.requesterPhone ? `Phone: ${params.requesterPhone}\n` : ''}${params.note ? `Message: ${params.note}\n` : ''}${params.mapUrl ? `Shared Location: ${params.mapUrl}\n` : 'Location coordinates were not shared.\n'}
Please try contacting ${params.requesterName.trim()} directly right away. If unreachable in danger, contact local emergency services (112).

Acknowledge receipt:
${params.ackUrl}
  `.trim();

  return dispatchEmail({
    recipientEmail: normalizedRecipient,
    subject: `URGENT: AbhayaSakhi Emergency SOS from ${params.requesterName.trim()}`,
    html: htmlContent,
    text: plainTextContent,
  });
};

/**
 * Sends an optional follow-up email notifying previously alerted contacts
 * that the initiating user marked the emergency event resolved / safe.
 */
export const sendEmergencyResolvedEmail = async (params: {
  recipientEmail: string;
  recipientName: string;
  requesterName: string;
  resolvedAtIso: string;
}): Promise<SendEmailResult> => {
  const normalizedRecipient = params.recipientEmail.toLowerCase().trim();
  const safeRecipient = escapeHtml(params.recipientName.trim() || 'Trusted Contact');
  const safeRequester = escapeHtml(params.requesterName.trim() || 'An AbhayaSakhi User');
  const formattedTime = new Date(params.resolvedAtIso).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });

  const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>AbhayaSakhi Emergency Update</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#f8fafc;margin:0;padding:0;color:#0f172a;">
  <div style="max-width:560px;margin:28px auto;background:#ffffff;border:1px solid #bfdcdc;border-radius:12px;overflow:hidden;">
    <div style="background:#116B68;color:#ffffff;padding:20px 28px;">
      <h1 style="margin:0;font-size:19px;">AbhayaSakhi Emergency Update — Marked Safe</h1>
    </div>
    <div style="padding:28px;line-height:1.6;font-size:14px;color:#334155;">
      <p style="margin-top:0;font-weight:600;color:#0f172a;">Hello ${safeRecipient},</p>
      <p>
        <strong>${safeRequester}</strong> has marked their recent Emergency SOS event as <strong>RESOLVED</strong> (${escapeHtml(formattedTime)} IST).
      </p>
      <p style="font-size:13px;color:#64748b;">
        Thank you for being part of their trusted safety circle.
      </p>
    </div>
  </div>
</body>
</html>
  `.trim();

  const plainTextContent = `
AbhayaSakhi Emergency Update - Marked Safe

Hello ${params.recipientName.trim()},

${params.requesterName.trim()} marked their recent Emergency SOS event as RESOLVED (${formattedTime} IST).
  `.trim();

  return dispatchEmail({
    recipientEmail: normalizedRecipient,
    subject: `AbhayaSakhi Update — ${params.requesterName.trim()} marked SOS resolved`,
    html: htmlContent,
    text: plainTextContent,
  });
};

/**
 * Sends a privacy-redacted Nearby Verified Helper assistance notification email.
 * Never exposes full profile details, phone number, email, or exact coordinates prior to helper acceptance.
 */
export const sendNearbyHelpAlertEmail = async (params: {
  helperEmail: string;
  helperName: string;
  approximateAreaLabel: string;
  expiresAtIso: string;
  reviewUrl: string;
}): Promise<SendEmailResult> => {
  const normalizedHelper = params.helperEmail.toLowerCase().trim();
  const safeHelper = escapeHtml(params.helperName.trim() || 'Verified Helper');
  const safeArea = escapeHtml(params.approximateAreaLabel);
  const expStr = new Date(params.expiresAtIso).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });

  const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>AbhayaSakhi Nearby Verified Help Alert</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#f8fafc;margin:0;padding:0;color:#0f172a;">
  <div style="max-width:560px;margin:28px auto;background:#ffffff;border:1px solid #fecaca;border-radius:12px;overflow:hidden;">
    <div style="background:#b91c1c;color:#ffffff;padding:20px 28px;">
      <h1 style="margin:0;font-size:19px;">Nearby Emergency Assistance Requested (Within 1 km)</h1>
    </div>
    <div style="padding:28px;line-height:1.6;font-size:14px;color:#334155;">
      <p style="margin-top:0;font-weight:600;color:#0f172a;">Hello ${safeHelper},</p>
      <p>
        An AbhayaSakhi user nearby (<strong>${safeArea}</strong>) has requested assistance from verified community helpers.
      </p>
      <p style="font-size:13px;color:#64748b;">
        For safety and privacy, personal details and precise coordinates remain hidden until you explicitly review and accept the request inside your signed-in Nearby Help console. Expires at ${escapeHtml(expStr)} IST.
      </p>
      <p style="margin:24px 0;">
        <a href="${escapeHtml(params.reviewUrl)}" style="display:inline-block;padding:12px 20px;background:#116B68;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">
          Open Nearby Help Console
        </a>
      </p>
    </div>
  </div>
</body>
</html>
  `.trim();

  const plainTextContent = `
Nearby Emergency Assistance Requested (Within 1 km)

Hello ${params.helperName.trim()},
An AbhayaSakhi user nearby (${params.approximateAreaLabel}) requested assistance from verified helpers.
Review or respond before ${expStr} IST: ${params.reviewUrl}
  `.trim();

  return dispatchEmail({
    recipientEmail: normalizedHelper,
    subject: 'AbhayaSakhi Alert — Nearby emergency help requested within 1 km',
    html: htmlContent,
    text: plainTextContent,
  });
};

export type JourneyEmailEventType =
  | 'STARTED'
  | 'LOCATION_GRANTED'
  | 'CHECK_IN'
  | 'ETA_EXTENDED'
  | 'MISSED_ARRIVAL_ESCALATION'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'SHARING_STOPPED';

/**
 * Sends a structured Journey Guardian status notification via the configured email provider.
 * Never claims delivery without provider acceptance, and never sends on raw GPS ticks.
 */
export const sendJourneyStatusEmail = async (params: {
  recipientEmail: string;
  recipientName: string;
  ownerName: string;
  eventType: JourneyEmailEventType;
  journeyTitle: string | null;
  destinationLabel: string | null;
  estimatedArrivalAtIso: string;
  liveViewUrl?: string | null;
  note?: string | null;
}): Promise<SendEmailResult> => {
  const normalizedRecipient = params.recipientEmail.toLowerCase().trim();
  const safeRecipient = escapeHtml(params.recipientName.trim() || 'Trusted Contact');
  const safeOwner = escapeHtml(params.ownerName.trim() || 'An AbhayaSakhi User');
  const safeTitle = params.journeyTitle ? escapeHtml(params.journeyTitle) : 'Personal Journey';
  const safeDest = params.destinationLabel ? escapeHtml(params.destinationLabel) : 'Private destination';
  const etaStr = new Date(params.estimatedArrivalAtIso).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });
  const safeEta = escapeHtml(`${etaStr} IST`);
  const safeNote = params.note ? escapeHtml(params.note) : null;
  const safeUrl = params.liveViewUrl ? escapeHtml(params.liveViewUrl) : null;

  const titles: Record<JourneyEmailEventType, { subject: string; heading: string; accent: string; body: string }> = {
    STARTED: {
      subject: `AbhayaSakhi Journey Started — ${params.ownerName.trim()}`,
      heading: 'Journey Monitoring Started',
      accent: '#116B68',
      body: `${safeOwner} started a journey ("${safeTitle}") and authorized you as a trusted contact observer.`,
    },
    LOCATION_GRANTED: {
      subject: `AbhayaSakhi — Journey Access Granted by ${params.ownerName.trim()}`,
      heading: 'Journey Sharing Access Granted',
      accent: '#116B68',
      body: `${safeOwner} granted you permission to monitor their active journey ("${safeTitle}").`,
    },
    CHECK_IN: {
      subject: `AbhayaSakhi — Safety Check-In from ${params.ownerName.trim()}`,
      heading: 'Journey Check-In Received',
      accent: '#116B68',
      body: `${safeOwner} confirmed a safe check-in during their active journey ("${safeTitle}").`,
    },
    ETA_EXTENDED: {
      subject: `AbhayaSakhi — Updated Arrival Time for ${params.ownerName.trim()}`,
      heading: 'Journey ETA Updated',
      accent: '#116B68',
      body: `${safeOwner} extended the estimated arrival time for "${safeTitle}".`,
    },
    MISSED_ARRIVAL_ESCALATION: {
      subject: `URGENT: Missed Journey Arrival for ${params.ownerName.trim()}`,
      heading: 'Missed Arrival Grace Period Escalation',
      accent: '#d24848',
      body: `${safeOwner} has not confirmed safe arrival within the configured grace period after their ETA. Please check on them directly.`,
    },
    COMPLETED: {
      subject: `AbhayaSakhi — ${params.ownerName.trim()} Arrived Safely`,
      heading: 'Journey Completed Safely',
      accent: '#15803d',
      body: `${safeOwner} confirmed safe arrival and completed "${safeTitle}". Live sharing for this journey has ended.`,
    },
    CANCELLED: {
      subject: `AbhayaSakhi — Journey Cancelled by ${params.ownerName.trim()}`,
      heading: 'Journey Cancelled',
      accent: '#475569',
      body: `${safeOwner} cancelled "${safeTitle}". Any active location sharing for this journey has stopped.`,
    },
    SHARING_STOPPED: {
      subject: `AbhayaSakhi — Location Sharing Stopped by ${params.ownerName.trim()}`,
      heading: 'Location Sharing Stopped',
      accent: '#475569',
      body: `${safeOwner} stopped sharing live location updates for "${safeTitle}".`,
    },
  };

  const meta = titles[params.eventType];

  const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>${escapeHtml(meta.heading)}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#f8fafc;margin:0;padding:0;color:#0f172a;">
  <div style="max-width:560px;margin:28px auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <div style="background:${meta.accent};color:#ffffff;padding:20px 28px;">
      <h1 style="margin:0;font-size:19px;">AbhayaSakhi — ${escapeHtml(meta.heading)}</h1>
    </div>
    <div style="padding:28px;line-height:1.6;font-size:14px;color:#334155;">
      <p style="margin-top:0;font-weight:600;color:#0f172a;">Hello ${safeRecipient},</p>
      <p>${meta.body}</p>
      <div style="background:#f6f8f8;border:1px solid #dce3e2;border-radius:8px;padding:14px 16px;margin:16px 0;">
        <p style="margin:0 0 6px;"><strong>Journey:</strong> ${safeTitle}</p>
        <p style="margin:0 0 6px;"><strong>Destination:</strong> ${safeDest}</p>
        <p style="margin:0;"><strong>Estimated Arrival (ETA):</strong> ${safeEta}</p>
        ${safeNote ? `<p style="margin:6px 0 0;"><strong>Note:</strong> ${safeNote}</p>` : ''}
      </div>
      ${
        safeUrl
          ? `<div style="margin:22px 0;text-align:center;">
               <a href="${safeUrl}" style="display:inline-block;background:#116B68;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:8px;">
                 Open Authorized Journey View
               </a>
             </div>
             <p style="font-size:12px;color:#64748b;word-break:break-all;">Private link (do not share publicly): ${safeUrl}</p>`
          : ''
      }
    </div>
  </div>
</body>
</html>
  `.trim();

  const plainTextContent = `
AbhayaSakhi — ${meta.heading}

Hello ${params.recipientName.trim()},

${meta.body}

Journey: ${params.journeyTitle || 'Personal Journey'}
Destination: ${params.destinationLabel || 'Private destination'}
ETA: ${etaStr} IST
${params.note ? `Note: ${params.note}\n` : ''}${params.liveViewUrl ? `\nAuthorized Journey View:\n${params.liveViewUrl}\n` : ''}
  `.trim();

  return dispatchEmail({
    recipientEmail: normalizedRecipient,
    subject: meta.subject,
    html: htmlContent,
    text: plainTextContent,
  });
};

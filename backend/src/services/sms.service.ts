import { env } from '../config/env';

export type SmsGatewayDeliveryState =
  | 'ACCEPTED'
  | 'SENT'
  | 'DELIVERED'
  | 'FAILED'
  | 'UNKNOWN'
  | 'UNCONFIGURED';

export interface SmsProviderStatus {
  configured: boolean;
  provider: 'none' | 'twilio' | 'msg91';
  missingFields: string[];
  reason: string;
}

export interface SendSmsResult {
  success: boolean;
  deliveryState: SmsGatewayDeliveryState;
  unconfigured?: boolean;
  providerMessageId?: string;
  error?: string;
}

/**
 * Normalize raw phone input into clean E.164 format (+countrydigits).
 * Automatically treats bare 10-digit Indian numbers (starting 6-9) as +91 if prefix omitted,
 * otherwise requires an explicit country code (+...).
 */
export const normalizePhoneE164 = (raw: string): string => {
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  if (/^[6-9]\d{9}$/.test(cleaned)) {
    return `+91${cleaned}`;
  }
  return cleaned;
};

/**
 * Validates normalized E.164 numbers with strict Indian +91 mobile rules (10 digits starting 6-9)
 * and general E.164 (+[1-9], 8..15 total digits) for supported international destinations.
 */
export const validatePhoneE164 = (
  phone: string
): { valid: true; normalized: string } | { valid: false; error: string } => {
  const normalized = normalizePhoneE164(phone);
  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
    return {
      valid: false,
      error: 'Enter a valid mobile number with country code (e.g. +919876543210).',
    };
  }
  if (normalized.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(normalized)) {
    return {
      valid: false,
      error: 'Indian mobile numbers (+91) must have 10 digits starting with 6, 7, 8, or 9.',
    };
  }
  return { valid: true, normalized };
};

/**
 * Masks an E.164 mobile number cleanly for UI display while keeping last 4 digits identifiable.
 */
export const maskPhoneNumber = (e164: string): string => {
  const cleaned = e164.trim();
  if (cleaned.length <= 6) return cleaned;
  const prefix = cleaned.startsWith('+91') ? '+91' : cleaned.slice(0, 3);
  const tail = cleaned.slice(-4);
  const maskedCount = Math.max(4, cleaned.length - prefix.length - tail.length);
  return `${prefix}${'•'.repeat(maskedCount)}${tail}`;
};

const resolveMsg91OtpTemplateId = (): string =>
  env.MSG91_OTP_TEMPLATE_ID?.trim() || env.MSG91_TEMPLATE_ID?.trim() || '';

/**
 * Checks whether a real SMS provider has valid non-empty configuration in environment variables.
 * Never fabricates configured status when credentials or India DLT template IDs are missing.
 */
export const getSmsProviderStatus = (purpose: 'GENERAL' | 'OTP' | 'SOS' = 'GENERAL'): SmsProviderStatus => {
  if (env.SMS_PROVIDER === 'twilio') {
    const missing: string[] = [];
    if (!env.TWILIO_ACCOUNT_SID?.trim()) missing.push('TWILIO_ACCOUNT_SID');
    if (!env.TWILIO_AUTH_TOKEN?.trim()) missing.push('TWILIO_AUTH_TOKEN');
    if (!env.TWILIO_FROM_NUMBER?.trim() && !env.TWILIO_MESSAGING_SERVICE_SID?.trim()) {
      missing.push('TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID');
    }
    if (missing.length > 0) {
      return {
        configured: false,
        provider: 'twilio',
        missingFields: missing,
        reason: `Twilio SMS is selected but missing: ${missing.join(', ')}.`,
      };
    }
    return {
      configured: true,
      provider: 'twilio',
      missingFields: [],
      reason: 'Twilio Programmable SMS configured.',
    };
  }

  if (env.SMS_PROVIDER === 'msg91') {
    const missing: string[] = [];
    if (!env.MSG91_AUTH_KEY?.trim()) missing.push('MSG91_AUTH_KEY');
    if (!env.MSG91_SENDER_ID?.trim()) missing.push('MSG91_SENDER_ID');
    if ((purpose === 'OTP' || purpose === 'GENERAL') && !resolveMsg91OtpTemplateId()) {
      missing.push('MSG91_OTP_TEMPLATE_ID (or MSG91_TEMPLATE_ID)');
    }
    if (purpose === 'SOS' && !env.MSG91_SOS_TEMPLATE_ID?.trim()) {
      missing.push('MSG91_SOS_TEMPLATE_ID');
    }
    if (missing.length > 0) {
      return {
        configured: false,
        provider: 'msg91',
        missingFields: missing,
        reason: `MSG91 India DLT SMS is selected but missing: ${missing.join(', ')}.`,
      };
    }
    return {
      configured: true,
      provider: 'msg91',
      missingFields: [],
      reason: 'MSG91 India DLT SMS configured.',
    };
  }

  return {
    configured: false,
    provider: 'none',
    missingFields: [
      'SMS_PROVIDER=msg91',
      'MSG91_AUTH_KEY',
      'MSG91_SENDER_ID',
      'MSG91_TEMPLATE_ID / MSG91_OTP_TEMPLATE_ID',
      'MSG91_SOS_TEMPLATE_ID',
    ],
    reason:
      'No SMS provider is configured (SMS_PROVIDER=none). Configure MSG91 India DLT credentials in server environment variables to enable real mobile OTP verification and SOS SMS alerts.',
  };
};

/**
 * Sanitized SMS availability summary for non-admin user endpoints (never leaks backend setup details).
 */
export const getPublicSmsProviderStatus = (
  purpose: 'GENERAL' | 'OTP' | 'SOS' = 'GENERAL'
): SmsProviderStatus => {
  const status = getSmsProviderStatus(purpose);
  if (status.configured) {
    return {
      configured: true,
      provider: status.provider,
      missingFields: [],
      reason: 'SMS alerts and verification codes are active.',
    };
  }
  return {
    configured: false,
    provider: 'none',
    missingFields: [],
    reason: 'SMS delivery is currently unavailable on this server.',
  };
};

const withTimeoutFetch = async (url: string, init: RequestInit): Promise<Response> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
};

const sendViaTwilio = async (params: {
  toPhone: string;
  body: string;
}): Promise<SendSmsResult> => {
  const sid = env.TWILIO_ACCOUNT_SID!.trim();
  const token = env.TWILIO_AUTH_TOKEN!.trim();
  const form = new URLSearchParams();
  form.set('To', params.toPhone);
  if (env.TWILIO_MESSAGING_SERVICE_SID?.trim()) {
    form.set('MessagingServiceSid', env.TWILIO_MESSAGING_SERVICE_SID.trim());
  } else {
    form.set('From', env.TWILIO_FROM_NUMBER!.trim());
  }
  form.set('Body', params.body);

  const authHeader = `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`;
  const res = await withTimeoutFetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
    {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    }
  );

  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok) {
    console.error('⚠️ [SmsService] Twilio SMS API rejected request:', res.status, payload?.code || 'ERR');
    return {
      success: false,
      deliveryState: 'FAILED',
      error: payload?.message || `Twilio rejected SMS request (HTTP ${res.status}).`,
    };
  }

  const rawTwilioStatus = String(payload?.status || '').toLowerCase();
  const deliveryState: SmsGatewayDeliveryState =
    rawTwilioStatus === 'delivered'
      ? 'DELIVERED'
      : rawTwilioStatus === 'sent'
        ? 'SENT'
        : 'ACCEPTED';

  return {
    success: true,
    deliveryState,
    providerMessageId: typeof payload?.sid === 'string' ? payload.sid : undefined,
  };
};

/**
 * Official MSG91 Flow API v5 (`POST https://control.msg91.com/api/v5/flow/`).
 * Authenticates via `authkey` header, strips leading `+` per MSG91 specification (`91XXXXXXXXXX`),
 * and distinguishes gateway acceptance (ACCEPTED + request_id) from carrier delivery (DELIVERED).
 * Never logs auth keys, recipient phone PII, or OTP plaintext.
 */
const sendViaMsg91Flow = async (params: {
  toPhone: string;
  templateId: string;
  variables: Record<string, string>;
}): Promise<SendSmsResult> => {
  const mobileDigits = params.toPhone.replace(/^\+/, '');
  const res = await withTimeoutFetch('https://control.msg91.com/api/v5/flow/', {
    method: 'POST',
    headers: {
      authkey: env.MSG91_AUTH_KEY!.trim(),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      template_id: params.templateId.trim(),
      sender: env.MSG91_SENDER_ID!.trim(),
      short_url: '0',
      recipients: [
        {
          mobiles: mobileDigits,
          ...params.variables,
        },
      ],
    }),
  });

  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok || payload?.type === 'error' || (payload?.type && payload.type !== 'success')) {
    console.error('⚠️ [SmsService] MSG91 Flow API error:', res.status, payload?.code || 'ERR');
    return {
      success: false,
      deliveryState: 'FAILED',
      error: payload?.message || `MSG91 rejected SMS request (HTTP ${res.status}).`,
    };
  }

  const requestId =
    typeof payload?.request_id === 'string'
      ? payload.request_id
      : typeof payload?.message === 'string' && payload.message.trim().length > 0
        ? payload.message.trim()
        : undefined;

  if (!requestId) {
    return {
      success: false,
      deliveryState: 'UNKNOWN',
      error: 'MSG91 returned an unexpected response without a request confirmation ID.',
    };
  }

  // MSG91 Flow API synchronously confirms gateway acceptance & queueing (carrier delivery arrives asynchronously)
  return {
    success: true,
    deliveryState: 'ACCEPTED',
    providerMessageId: requestId,
  };
};

export const sendVerificationSmsOtp = async (params: {
  toPhone: string;
  otp: string;
  recipientName?: string;
}): Promise<SendSmsResult> => {
  const status = getSmsProviderStatus('OTP');
  if (!status.configured) {
    return {
      success: false,
      deliveryState: 'UNCONFIGURED',
      unconfigured: true,
      error: status.reason,
    };
  }

  const check = validatePhoneE164(params.toPhone);
  if (!check.valid) {
    return { success: false, deliveryState: 'FAILED', error: check.error };
  }

  const expiryMinutes = Math.max(1, Math.round(env.OTP_EXPIRY_SECONDS / 60));

  try {
    if (status.provider === 'twilio') {
      const text = `AbhayaSakhi verification code: ${params.otp}. Valid for ${expiryMinutes} minutes. Never share this OTP with anyone.`;
      return await sendViaTwilio({ toPhone: check.normalized, body: text });
    }

    return await sendViaMsg91Flow({
      toPhone: check.normalized,
      templateId: resolveMsg91OtpTemplateId(),
      variables: {
        OTP: params.otp,
        VAR1: params.otp,
        NAME: (params.recipientName || 'User').slice(0, 30),
        EXPIRY: `${expiryMinutes} min`,
      },
    });
  } catch (err: any) {
    console.error('⚠️ [SmsService] OTP SMS network failure:', err?.name || 'ERR');
    return {
      success: false,
      deliveryState: 'FAILED',
      error: 'Unable to reach SMS gateway. Please try again shortly.',
    };
  }
};

export const sendEmergencySosSms = async (params: {
  toPhone: string;
  recipientName: string;
  requesterName: string;
  eventRef: string;
  activatedAtIso: string;
  ackUrl: string;
  hasAuthorizedLocation: boolean;
}): Promise<SendSmsResult> => {
  const status = getSmsProviderStatus('SOS');
  if (!status.configured) {
    return {
      success: false,
      deliveryState: 'UNCONFIGURED',
      unconfigured: true,
      error: status.reason,
    };
  }

  const check = validatePhoneE164(params.toPhone);
  if (!check.valid) {
    return { success: false, deliveryState: 'FAILED', error: check.error };
  }

  const timeStr = new Date(params.activatedAtIso).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });

  // Never expose raw GPS coordinates in unencrypted SMS text; share authorized token link only
  const locationDisclosure = params.hasAuthorizedLocation
    ? `Location link enabled inside secure alert: ${params.ackUrl}`
    : `Private status alert (no location shared): ${params.ackUrl}`;

  try {
    if (status.provider === 'twilio') {
      const text = `ABHAYASAKHI SOS: ${params.requesterName} activated an emergency alert at ${timeStr} IST (Ref ${params.eventRef}). ${locationDisclosure}`;
      return await sendViaTwilio({ toPhone: check.normalized, body: text });
    }

    return await sendViaMsg91Flow({
      toPhone: check.normalized,
      templateId: env.MSG91_SOS_TEMPLATE_ID!,
      variables: {
        SENDER: params.requesterName.slice(0, 30),
        REF: params.eventRef,
        TIME: `${timeStr} IST`,
        LINK: params.ackUrl,
        LOC_NOTE: params.hasAuthorizedLocation ? 'Shared inside secure link' : 'Private (status-only)',
      },
    });
  } catch (err: any) {
    console.error('⚠️ [SmsService] SOS SMS network failure:', err?.name || 'ERR');
    return {
      success: false,
      deliveryState: 'FAILED',
      error: 'SMS gateway timeout or connection failure during SOS dispatch.',
    };
  }
};

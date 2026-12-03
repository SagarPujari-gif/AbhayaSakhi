import dotenv from 'dotenv';
import { z } from 'zod';

// Load variables from .env file
dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(5000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  APP_BASE_URL: z.string().optional(),
  RENDER_EXTERNAL_URL: z.string().optional(),

  // PostgreSQL configuration
  DB_HOST: z.string().default('localhost'),
  DB_PORT: z.coerce.number().int().positive().default(5432),
  DB_NAME: z.string().default('abhayasakhi'),
  DB_USER: z.string().default('postgres'),
  DB_PASSWORD: z.string().default(''),

  // Optional complete connection string (takes precedence)
  DATABASE_URL: z.string().optional(),

  // JWT authentication
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters for security'),
  JWT_EXPIRES_IN: z.string().default('7d'),

  // Rate limiting
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000), // 15 minutes
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(10),

  // Email delivery provider ('smtp' for local Gmail SMTP, 'brevo' for Render HTTPS API)
  EMAIL_PROVIDER: z
    .preprocess((val) => {
      if (typeof val === 'string') {
        const trimmed = val.trim().toLowerCase();
        return trimmed === '' ? undefined : trimmed;
      }
      return val;
    }, z.enum(['smtp', 'brevo'], { message: "EMAIL_PROVIDER must be 'smtp' or 'brevo'" }).default('smtp')),

  // Email verification via Gmail SMTP / Nodemailer (required when EMAIL_PROVIDER=smtp)
  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: z
    .preprocess((val) => {
      if (typeof val === 'string') {
        return val.toLowerCase() === 'true' || val === '1';
      }
      return Boolean(val);
    }, z.boolean())
    .default(false),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  SMTP_FROM: z.string().default('AbhayaSakhi <noreply@abhayasakhi.org>'),

  // Brevo HTTPS Transactional Email API configuration (required when EMAIL_PROVIDER=brevo)
  BREVO_API_KEY: z.string().optional(),
  BREVO_SENDER_EMAIL: z.string().optional(),
  BREVO_SENDER_NAME: z.string().optional(),

  // Optional legacy Resend variables (no longer required)
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_EMAIL: z.string().optional(),

  // Server-Side OTP Hashing Secret & Policy
  OTP_SECRET: z.string().min(32, 'OTP_SECRET must be at least 32 characters for security'),
  OTP_EXPIRY_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(15).max(300).default(60),
  OTP_LOCKOUT_SECONDS: z.coerce.number().int().min(30).max(900).default(120),

  // Optional Real SMS Provider Configuration (MSG91 for India DLT or Twilio)
  SMS_PROVIDER: z.enum(['none', 'twilio', 'msg91']).default('none'),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM_NUMBER: z.string().optional(),
  TWILIO_MESSAGING_SERVICE_SID: z.string().optional(),
  MSG91_AUTH_KEY: z.string().optional(),
  MSG91_SENDER_ID: z.string().optional(),
  MSG91_TEMPLATE_ID: z.string().optional(),
  MSG91_OTP_TEMPLATE_ID: z.string().optional(),
  MSG91_SOS_TEMPLATE_ID: z.string().optional(),
  MSG91_WEBHOOK_SECRET: z.string().optional(),

  // Optional Standards-Based Web Push (VAPID) Configuration
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
}).superRefine((data, ctx) => {
  if (data.EMAIL_PROVIDER === 'smtp') {
    if (!data.SMTP_HOST || !data.SMTP_HOST.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SMTP_HOST'],
        message: 'SMTP_HOST is required when EMAIL_PROVIDER=smtp',
      });
    }
    if (!data.SMTP_USER || !data.SMTP_USER.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SMTP_USER'],
        message: 'SMTP_USER is required when EMAIL_PROVIDER=smtp',
      });
    }
    if (!data.SMTP_PASS || !data.SMTP_PASS.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SMTP_PASS'],
        message: 'SMTP_PASS is required when EMAIL_PROVIDER=smtp',
      });
    }
    if (!data.SMTP_FROM || !data.SMTP_FROM.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SMTP_FROM'],
        message: 'SMTP_FROM is required when EMAIL_PROVIDER=smtp',
      });
    }
  } else if (data.EMAIL_PROVIDER === 'brevo') {
    if (!data.BREVO_API_KEY || !data.BREVO_API_KEY.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['BREVO_API_KEY'],
        message: 'BREVO_API_KEY is required when EMAIL_PROVIDER=brevo',
      });
    }
    const senderEmail = data.BREVO_SENDER_EMAIL?.trim() || '';
    if (!senderEmail) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['BREVO_SENDER_EMAIL'],
        message: 'BREVO_SENDER_EMAIL is required when EMAIL_PROVIDER=brevo',
      });
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['BREVO_SENDER_EMAIL'],
        message: 'BREVO_SENDER_EMAIL must be a valid email address when EMAIL_PROVIDER=brevo',
      });
    }
  }
});

export type EnvConfig = z.infer<typeof envSchema>;

export const validateEnvConfig = (rawEnv: NodeJS.ProcessEnv) => envSchema.safeParse(rawEnv);

const parseEnv = (): EnvConfig => {
  const result = validateEnvConfig(process.env);

  if (!result.success) {
    console.error('❌ Invalid backend environment configuration:');
    result.error.issues.forEach((issue) => {
      console.error(`   - ${issue.path.join('.')}: ${issue.message}`);
    });
    process.exit(1);
  }

  return result.data;
};

export const env = parseEnv();

export const getAppBaseUrl = (): string => {
  const configured = env.APP_BASE_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }

  const originFallback = env.CORS_ORIGIN.split(',')[0]?.trim();
  if (originFallback && originFallback !== 'http://localhost:5173') {
    return originFallback.replace(/\/+$/, '');
  }

  const renderUrl = env.RENDER_EXTERNAL_URL?.trim();
  return (renderUrl || originFallback || 'http://localhost:5173').replace(/\/+$/, '');
};

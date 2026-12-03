# AbhayaSakhi — Render Unified Web Service Deployment Guide

AbhayaSakhi deploys on **one unified Render Node.js Web Service** serving:
- Compiled React 19 + TypeScript + Vite SPA (`client/dist`)
- Express REST API (`/api/*`)
- Same-origin Socket.IO real-time Journey Guardian channels (`/socket.io/*`)
- Neon PostgreSQL database (`abhayasakhi-production` / `abhayasakhi`) including persistent `user_avatars` `BYTEA` storage

---

## 1. Build & Start Commands

Defined in root [package.json](../package.json) and [render.yaml](../render.yaml):

- **Node Engine:** `>=22.12.0`
- **Build Command:** `npm run build:render`
  - Installs backend & client devDependencies (`tsc`, `vite`), compiles backend TypeScript to `backend/dist` (and copies SQL migrations), and compiles frontend Vite bundle to `client/dist`.
- **Start Command:** `npm start` (runs `npm --prefix backend start` -> `node dist/server.js`)
- **Health Check Path:** `/api/health` (verifies HTTP server + live Neon PostgreSQL `SELECT NOW()`)

---

## 2. Production Environment Variables

Configure these in the Render Web Service **Environment** tab before starting production traffic:

### Required Production Variables
| Variable | Value / Notes |
| :--- | :--- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Neon **POOLED** (`-pooler`) PostgreSQL URL for `abhayasakhi` with `?sslmode=verify-full` (strict TLS verified via `rejectUnauthorized: true`) |
| `APP_BASE_URL` | Public HTTPS service URL (e.g. `https://abhayasakhi.onrender.com`, no trailing slash) |
| `CORS_ORIGIN` | Allowed frontend origin(s), matching `APP_BASE_URL` (comma-separated, no `*`, no localhost) |
| `JWT_SECRET` | Random secret (`>= 32` characters) |
| `OTP_SECRET` | Random secret (`>= 32` characters, distinct from `JWT_SECRET`) |
| `EMAIL_PROVIDER` | `brevo` (Render Free blocks outbound SMTP ports; Brevo uses HTTPS API `v3/smtp/email`) |
| `BREVO_API_KEY` | Brevo Transactional Email API v3 key |
| `BREVO_SENDER_EMAIL` | Sender email verified in Brevo |
| `BREVO_SENDER_NAME` | `AbhayaSakhi` |
| `SMS_PROVIDER` | `none` (application boots cleanly without SMS credentials; never simulates SMS delivery) |

### Optional / Policy Variables (Defaults Available)
- `RATE_LIMIT_WINDOW_MS` (`900000`), `RATE_LIMIT_MAX_REQUESTS` (`10`)
- `OTP_EXPIRY_SECONDS` (`600`), `OTP_RESEND_COOLDOWN_SECONDS` (`60`), `OTP_LOCKOUT_SECONDS` (`120`)
- Optional MSG91 (if `SMS_PROVIDER=msg91`): `MSG91_AUTH_KEY`, `MSG91_SENDER_ID`, `MSG91_OTP_TEMPLATE_ID`, `MSG91_SOS_TEMPLATE_ID` (and optional `MSG91_WEBHOOK_SECRET`)
- Optional Web Push (VAPID) for real-time background Emergency SOS alerts: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (`sync: false` — generate via `npx --prefix backend web-push generate-vapid-keys`), and `VAPID_SUBJECT` (e.g. `mailto:safety@abhayasakhi.org`)
- `RENDER_EXTERNAL_URL` is automatically injected by Render.

*(Never set production secrets inside `.env` committed to Git.)*

---

## 3. Architecture & Runtime Notes

- **Trust Proxy & Cookies:** Express sets `trust proxy` to `1` for Render's reverse proxy, enabling accurate client `req.ip` rate-limiting and `HttpOnly`, `SameSite=Lax`, `Secure` session cookies over HTTPS.
- **Persistent Avatars:** Uploaded avatars (`<= 1 MB`) are stored in PostgreSQL `user_avatars` (`BYTEA`) and served via authenticated `GET /api/profile/avatars/:userId` with `Content-Type`, `ETag`, and `Cache-Control: private` — zero reliance on Render's ephemeral disk.
- **Email Delivery:** Brevo HTTPS API (`https://api.brevo.com/v3/smtp/email`) is used for all transactional emails (`OTP`, password reset, verification, SOS, journey alerts, acknowledgements). Provider acceptance is tracked accurately (`ACCEPTED` vs `UNKNOWN` vs `FAILED`).
- **Render Free Operational Behavior:** Render Free containers spin down after ~15 minutes of inactivity, pausing in-process timers (`30s` missed-ETA journey sweeps) until the next incoming request wakes the service and Neon compute. Once woken, `initializeDatabaseAndJourneyMonitor` keeps the journey monitor active across cold-start latencies (`12s` DB timeout).

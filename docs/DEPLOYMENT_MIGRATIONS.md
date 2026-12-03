# AbhayaSakhi — Production Database Migration & Avatar Backfill Guide

> Do **not** auto-execute migrations inside the HTTP server boot sequence. Run database migrations and existing-avatar backfill explicitly using Neon's **direct (unpooled)** connection string.

---

## 1. Prerequisites

- Compiled backend (`npm run build` or `npm --prefix backend run build`), which compiles TypeScript to `backend/dist` and copies SQL migrations `001`–`015` into `backend/dist/db/migrations`.
- Target `DATABASE_URL` pointing to Neon PostgreSQL (with `?sslmode=require` or `*.neon.tech` hostname — `backend/src/config/database.ts` enables TLS automatically even when `NODE_ENV=development`).
- For running schema migrations (`001`–`015`), prefer Neon's **direct (non-pooler)** connection string.
- For runtime application traffic on Render, configure `DATABASE_URL` with Neon's **`-pooler`** connection string.

---

## 2. Exact Migration Execution Commands

### From local workspace (TypeScript via `tsx`)

```powershell
$env:DATABASE_URL="postgresql://<user>:<password>@<direct-neon-host>/<db>?sslmode=require"
npm --prefix backend run migrate
```

### From compiled production build (Node.js only, no `tsx` required)

```bash
DATABASE_URL="postgresql://<user>:<password>@<direct-neon-host>/<db>?sslmode=require" \
  npm --prefix backend run migrate:prod
```

Migrations `001` through `015` are discovered and executed in alphabetical (`001_` → `015_`) order:
- Includes **Migration `014`** (`014_email_provider_acceptance_states.sql`) for Brevo/SMTP acceptance & unknown status states.
- Includes **Migration `015`** (`015_persistent_avatar_storage.sql`) creating the `user_avatars` `BYTEA` table (`<= 1 MB` per image) while preserving existing `users` and `users.profile_photo_url` values.

---

## 3. Existing Disk Avatar Backfill Commands

Run after restoring/migrating the database (including `014` and `015`), from a machine that has the existing files in `backend/uploads/avatars/`:

### Dry-run verification first (no database writes)

```powershell
$env:DATABASE_URL="postgresql://<user>:<password>@<direct-neon-host>/<db>?sslmode=require"
npm --prefix backend run avatars:backfill -- --dry-run
```

### Execute idempotent backfill (source TypeScript or compiled build)

```powershell
# TypeScript source
$env:DATABASE_URL="postgresql://<user>:<password>@<direct-neon-host>/<db>?sslmode=require"
npm --prefix backend run avatars:backfill

# Or compiled JS (optionally override directory with --dir <path>)
DATABASE_URL="postgresql://<user>:<password>@<direct-neon-host>/<db>?sslmode=require" \
  npm --prefix backend run avatars:backfill:prod -- --dir /path/to/uploads/avatars
```

Notes:
- Original local files in `backend/uploads/avatars/` are **never deleted** by the backfill script.
- Re-running the backfill is safe and idempotent.

---

## 4. Render Free Operational Note

The background missed-ETA journey monitor (`30s` interval) starts automatically even if initial PostgreSQL wakeup at server boot fails or times out, and individual sweep failures are logged safely without crashing the process. Note that on **Render Free**, the web service automatically spins down after ~15 minutes of inactivity, pausing in-process timers until the next incoming HTTP request wakes the service (unless kept active within monthly quota by an external health ping).

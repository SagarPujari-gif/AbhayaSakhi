import { pool } from '../config/database';

// -----------------------------------------------------------------
// Types
// -----------------------------------------------------------------

export type UserRole = 'USER' | 'MODERATOR' | 'ADMIN';

/** Full database row for a user. Never send this directly to clients. */
export interface UserRow {
  id: string;
  full_name: string;
  email: string;
  password_hash: string;
  is_verified: boolean;
  email_verified_at: Date | null;
  role: UserRole;
  phone_number: string | null;
  phone_verified: boolean;
  phone_verified_at: Date | null;
  phone_sms_consent: boolean;
  phone_sms_consent_at: Date | null;
  bio: string | null;
  profile_photo_url: string | null;
  terms_accepted_at: Date | null;
  token_version: number;
  password_updated_at: Date | null;
  login_count?: number;
  first_login_at?: Date | null;
  last_login_at?: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** Safe user object returned in API responses — no password hash. */
export interface SafeUser {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  phoneNumber: string | null;
  phoneVerified: boolean;
  phoneVerifiedAt: string | null;
  phoneSmsConsent: boolean;
  bio: string | null;
  profilePhotoUrl: string | null;
  isVerified: boolean;
  emailVerifiedAt: string | null;
  termsAcceptedAt: string | null;
  loginCount: number;
  firstLoginAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Convert a UserRow to a SafeUser for public consumption. */
export const toSafeUser = (row: UserRow): SafeUser => ({
  id: row.id,
  fullName: row.full_name,
  email: row.email,
  role: row.role ?? 'USER',
  phoneNumber: row.phone_number ?? null,
  phoneVerified: Boolean(row.phone_verified),
  phoneVerifiedAt: row.phone_verified_at ? new Date(row.phone_verified_at).toISOString() : null,
  phoneSmsConsent: Boolean(row.phone_sms_consent),
  bio: row.bio ?? null,
  profilePhotoUrl: row.profile_photo_url ?? null,
  isVerified: Boolean(row.is_verified),
  emailVerifiedAt: row.email_verified_at ? new Date(row.email_verified_at).toISOString() : null,
  termsAcceptedAt: row.terms_accepted_at ? new Date(row.terms_accepted_at).toISOString() : null,
  loginCount: Number(row.login_count ?? 0),
  firstLoginAt: row.first_login_at ? new Date(row.first_login_at).toISOString() : null,
  lastLoginAt: row.last_login_at ? new Date(row.last_login_at).toISOString() : null,
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
});

// -----------------------------------------------------------------
// Database queries
// -----------------------------------------------------------------

export const USER_COLUMNS = `
  id,
  full_name,
  email,
  password_hash,
  is_verified,
  email_verified_at,
  role,
  phone_number,
  phone_verified,
  phone_verified_at,
  phone_sms_consent,
  phone_sms_consent_at,
  bio,
  profile_photo_url,
  terms_accepted_at,
  token_version,
  password_updated_at,
  created_at,
  updated_at
`;

/**
 * Find a user by email. Returns full row for credential verification.
 */
export const findUserByEmail = async (email: string): Promise<UserRow | null> => {
  const result = await pool.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users WHERE email = $1`,
    [email.toLowerCase().trim()]
  );
  return result.rows[0] ?? null;
};

/** Find a user by their UUID. Returns the full row. */
export const findUserById = async (id: string): Promise<UserRow | null> => {
  const result = await pool.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users WHERE id = $1`,
    [id]
  );
  return result.rows[0] ?? null;
};

/**
 * Find a verified user account matching a normalized email address.
 * Used for recipient-targeted Socket.IO SOS alerts.
 */
export const findVerifiedUserByEmail = async (email: string): Promise<UserRow | null> => {
  const normalized = email.toLowerCase().trim();
  if (!normalized) return null;
  const result = await pool.query<UserRow>(
    `SELECT ${USER_COLUMNS}
     FROM users
     WHERE LOWER(email) = $1 AND is_verified = TRUE
     LIMIT 1`,
    [normalized]
  );
  return result.rows[0] ?? null;
};

/** Insert a new user. Automatically assigns role 'USER'. */
export const createUser = async (params: {
  fullName: string;
  email: string;
  passwordHash: string;
  termsAcceptedAt?: Date;
}): Promise<UserRow> => {
  const result = await pool.query<UserRow>(
    `INSERT INTO users (full_name, email, password_hash, role, terms_accepted_at)
     VALUES ($1, $2, $3, 'USER', $4)
     RETURNING ${USER_COLUMNS}`,
    [
      params.fullName.trim(),
      params.email.toLowerCase().trim(),
      params.passwordHash,
      params.termsAcceptedAt ?? new Date(),
    ]
  );
  return result.rows[0];
};

/**
 * Increment token_version for a user to immediately invalidate existing JWT sessions.
 */
export const incrementUserTokenVersion = async (id: string): Promise<void> => {
  await pool.query(
    `UPDATE users
     SET token_version = token_version + 1, updated_at = NOW()
     WHERE id = $1`,
    [id]
  );
};

/**
 * Update a user's editable profile fields.
 * Explicitly guards against modifying email, role, or credentials.
 */
export const updateUserProfile = async (
  id: string,
  fields: {
    fullName?: string;
    phoneNumber?: string | null;
    bio?: string | null;
    profilePhotoUrl?: string | null;
  }
): Promise<UserRow | null> => {
  const updates: string[] = [];
  const values: any[] = [];
  let paramIndex = 1;

  if (fields.fullName !== undefined) {
    updates.push(`full_name = $${paramIndex++}`);
    values.push(fields.fullName.trim());
  }

  if (fields.phoneNumber !== undefined) {
    const existing = await findUserById(id);
    const nextPhone = fields.phoneNumber ? fields.phoneNumber.trim() : null;
    updates.push(`phone_number = $${paramIndex++}`);
    values.push(nextPhone);
    if (!existing || existing.phone_number !== nextPhone) {
      updates.push(`phone_verified = FALSE`);
      updates.push(`phone_verified_at = NULL`);
      updates.push(`phone_sms_consent = FALSE`);
      updates.push(`phone_sms_consent_at = NULL`);
      await pool.query(
        `UPDATE phone_otp_verifications SET consumed_at = NOW()
         WHERE target_type = 'USER' AND target_id = $1 AND consumed_at IS NULL`,
        [id]
      );
    }
  }

  if (fields.bio !== undefined) {
    updates.push(`bio = $${paramIndex++}`);
    values.push(fields.bio ? fields.bio.trim() : null);
  }

  if (fields.profilePhotoUrl !== undefined) {
    updates.push(`profile_photo_url = $${paramIndex++}`);
    values.push(fields.profilePhotoUrl);
  }

  if (updates.length === 0) {
    return findUserById(id);
  }

  updates.push(`updated_at = NOW()`);
  values.push(id);

  const query = `
    UPDATE users
    SET ${updates.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING ${USER_COLUMNS}
  `;

  const result = await pool.query<UserRow>(query, values);
  return result.rows[0] ?? null;
};

export const markUserPhoneVerified = async (
  id: string,
  normalizedPhone: string,
  smsConsent = true
): Promise<UserRow | null> => {
  const result = await pool.query<UserRow>(
    `UPDATE users
     SET phone_number = $1,
         phone_verified = TRUE,
         phone_verified_at = NOW(),
         phone_sms_consent = $2,
         phone_sms_consent_at = CASE WHEN $2 THEN NOW() ELSE phone_sms_consent_at END,
         updated_at = NOW()
     WHERE id = $3
     RETURNING ${USER_COLUMNS}`,
    [normalizedPhone, smsConsent, id]
  );
  return result.rows[0] ?? null;
};

export const setUserPhoneSmsConsent = async (
  id: string,
  consent: boolean
): Promise<UserRow | null> => {
  const result = await pool.query<UserRow>(
    `UPDATE users
     SET phone_sms_consent = $1,
         phone_sms_consent_at = CASE WHEN $1 THEN NOW() ELSE NULL END,
         updated_at = NOW()
     WHERE id = $2
     RETURNING ${USER_COLUMNS}`,
    [consent, id]
  );
  return result.rows[0] ?? null;
};

/**
 * Update a user's role. Restricted to ADMIN operations.
 */
export const updateUserRole = async (id: string, role: UserRole): Promise<UserRow | null> => {
  const result = await pool.query<UserRow>(
    `UPDATE users
     SET role = $1, updated_at = NOW()
     WHERE id = $2
     RETURNING ${USER_COLUMNS}`,
    [role, id]
  );
  return result.rows[0] ?? null;
};

/**
 * Fetch all users for administration, supporting pagination, role filtering, and search.
 */
export const getAllUsers = async (options?: {
  limit?: number;
  offset?: number;
  search?: string;
  role?: UserRole;
}): Promise<{ users: UserRow[]; total: number }> => {
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
  const offset = Math.max(options?.offset ?? 0, 0);
  const conditions: string[] = [];
  const values: any[] = [];
  let paramIndex = 1;

  if (options?.role) {
    conditions.push(`role = $${paramIndex++}`);
    values.push(options.role);
  }

  if (options?.search) {
    conditions.push(`(full_name ILIKE $${paramIndex} OR email ILIKE $${paramIndex})`);
    values.push(`%${options.search.trim()}%`);
    paramIndex++;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  // Get total count
  const countResult = await pool.query<{ count: string }>(
    `SELECT count(*) FROM users ${whereClause}`,
    values
  );
  const total = parseInt(countResult.rows[0]?.count ?? '0', 10);

  // Get paginated rows
  values.push(limit, offset);
  const dataResult = await pool.query<UserRow>(
    `SELECT ${USER_COLUMNS}
     FROM users
     ${whereClause}
     ORDER BY created_at DESC
     LIMIT $${paramIndex++} OFFSET $${paramIndex}`,
    values
  );

  return {
    users: dataResult.rows,
    total,
  };
};

export interface UserLoginHistoryItem {
  id: string;
  userId: string;
  loggedInAt: string;
  authMethod: string;
  sessionId: string | null;
}

export const recordSuccessfulLogin = async (
  userId: string,
  authMethod = 'PASSWORD',
  sessionId?: string | null
): Promise<void> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE users
       SET login_count = COALESCE(login_count, 0) + 1,
           first_login_at = COALESCE(first_login_at, NOW()),
           last_login_at = NOW()
       WHERE id = $1`,
      [userId]
    );
    await client.query(
      `INSERT INTO user_login_history (user_id, logged_in_at, auth_method, session_id)
       VALUES ($1, NOW(), $2, $3)`,
      [userId, authMethod.slice(0, 32), sessionId ? sessionId.slice(0, 64) : null]
    );
    await client.query('COMMIT');
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    // Gracefully ignore missing column/table if migration 018 is not yet applied
    if (err?.code === '42703' || err?.code === '42P01') {
      return;
    }
    throw err;
  } finally {
    client.release();
  }
};

export const getUserLoginHistory = async (
  userId: string,
  limit = 50
): Promise<UserLoginHistoryItem[]> => {
  const safeLimit = Math.min(Math.max(Math.round(limit) || 50, 1), 200);
  try {
    const res = await pool.query<{
      id: string;
      user_id: string;
      logged_in_at: Date;
      auth_method: string;
      session_id: string | null;
    }>(
      `SELECT id, user_id, logged_in_at, auth_method, session_id
       FROM user_login_history
       WHERE user_id = $1
       ORDER BY logged_in_at DESC
       LIMIT $2`,
      [userId, safeLimit]
    );
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      loggedInAt: new Date(r.logged_in_at).toISOString(),
      authMethod: r.auth_method,
      sessionId: r.session_id,
    }));
  } catch (err: any) {
    if (err?.code === '42P01') {
      return [];
    }
    throw err;
  }
};

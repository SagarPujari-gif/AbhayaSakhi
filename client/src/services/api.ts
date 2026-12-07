import type {
  AuthSuccessResponse,
  RegisterSuccessResponse,
  AuthErrorResponse,
  AuthMeResponse,
  User,
  UserRole,
  LoginResult,
  RegisterResult,
  VerifyOtpResult,
  ResendOtpResult,
  ForgotPasswordResult,
  ResetPasswordResult,
  UpdateProfileInput,
  ProfileResponse,
  AdminUsersResponse,
  AdminUserQuery,
  ProfileResult,
  AdminUsersResult,
  UpdateUserRoleResult,
  WorkspaceOverview,
  WorkspaceResult,
  PrivacySettings,
  TrustedContact,
  CreateTrustedContactInput,
  UpdateTrustedContactInput,
  JourneySession,
  StartJourneyInput,
  ActivityLogEntry,
  ContactInvitationPreview,
  EligibleContactsResponse,
  CreateEmergencyEventInput,
  EmergencyEvent,
  EmergencyAttempt,
  EmergencyAckPreview,
  EligibleJourneyContact,
  IneligibleJourneyContact,
  JourneyDetails,
  CreateLiveJourneyInput,
  JourneyPoint,
  JourneyRecipient,
  RecipientJourneyView,
  SmsProviderStatus,
  SafetyReportCategory,
  SafetyModerationStatus,
  PublicSafetyReport,
  SafetyMapReportsResponse,
  GeocodeResult,
  OsmSafetyFacility,
  OsmSafetyFacilityKind,
  SafeExitRouteResult,
  LiveSosAlert,
  SafePushSubscription,
  WebPushStatus,
  NearbyHelperProfile,
  AdminHelperApplication,
  AdminChannelsStatus,
  HelperVerificationStatus,
  NearbyHelpRequestOwnerView,
  NearbyHelpOfferHelperView,
  NearbyHelpMessage,
} from '../types/auth';

const API_AUTH = '/api/auth';
const API_PROFILE = '/api/profile';
const API_ADMIN = '/api/admin';
const API_WORKSPACE = '/api/workspace';
const API_EMERGENCY = '/api/emergency';
const API_JOURNEYS = '/api/journeys';
const CSRF_COOKIE_NAME = 'abhayasakhi_csrf';

/**
 * Read a non-HttpOnly cookie by name from document.cookie.
 */
function readCookie(name: string): string | null {
  if (typeof document === 'undefined' || !document.cookie) {
    return null;
  }
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length));
      } catch {
        return trimmed.slice(prefix.length);
      }
    }
  }
  return null;
}

/**
 * Ensure the double-submit CSRF cookie exists before mutating API calls.
 */
async function ensureCsrfToken(): Promise<string | null> {
  const existing = readCookie(CSRF_COOKIE_NAME);
  if (existing) {
    return existing;
  }
  try {
    const response = await fetch(`${API_AUTH}/csrf`, {
      method: 'GET',
      credentials: 'include',
    });
    if (!response.ok) return null;
    const data = await response.json();
    return readCookie(CSRF_COOKIE_NAME) || data?.csrfToken || null;
  } catch {
    return null;
  }
}

/**
 * Perform a same-origin credentialed fetch with automatic CSRF header injection
 * for state-changing requests.
 */
async function apiFetch(url: string, options: RequestInit = {}, timeoutMs = 12000): Promise<Response> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers);

  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const csrfToken = await ensureCsrfToken();
    if (csrfToken && !headers.has('X-CSRF-Token')) {
      headers.set('X-CSRF-Token', csrfToken);
    }
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  try {
    return await fetch(url, {
      ...options,
      headers,
      credentials: 'include',
      signal: controller.signal,
    });
  } finally {
    window.clearTimeout(timer);
  }
}

function formatNetworkError(err: any, fallbackMessage: string): string {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'You appear to be offline. Reconnect to the internet and try again.';
  }
  if (err?.name === 'AbortError') {
    return 'Request timed out waiting for the server. Please try again.';
  }
  if (err?.message && /failed to fetch|networkerror|load failed/i.test(String(err.message))) {
    return 'Unable to reach the AbhayaSakhi backend server. Ensure the backend service (:5001) is running.';
  }
  return err?.message || fallbackMessage;
}

async function parseErrorData(response: Response): Promise<AuthErrorResponse & { message?: string; code?: string }> {
  try {
    const data = await response.json();
    return data;
  } catch {
    return {
      status: 'error',
      error: `Server returned unexpected response (HTTP ${response.status})`,
    };
  }
}

function extractErrorMessage(
  data: AuthErrorResponse & { message?: string; code?: string },
  fallbackStatus: number
): string {
  if (data.details && data.details.length > 0) {
    return data.details.map((d) => d.message).join('. ');
  }
  if (fallbackStatus === 404 && (!data.error || data.error === 'NotFound')) {
    return 'Requested API endpoint not found (HTTP 404). Make sure the AbhayaSakhi backend server is running.';
  }
  if (fallbackStatus === 502 || data?.code === 'BACKEND_UNREACHABLE') {
    return (
      data.error ||
      'Backend API server unavailable (HTTP 502). Ensure the backend server is running on port 5001.'
    );
  }
  if (fallbackStatus === 503) {
    return data.error || 'Service or database temporarily unavailable (HTTP 503). Please try again shortly.';
  }
  if (fallbackStatus === 504) {
    return 'Gateway timeout (HTTP 504). The backend took too long to respond.';
  }
  if (fallbackStatus >= 500) {
    return data.error || `Unexpected server error (HTTP ${fallbackStatus}).`;
  }
  if (data.error && data.message && data.error !== data.message) {
    return `${data.error}: ${data.message}`;
  }
  return data.error || data.message || `Request failed with status ${fallbackStatus}`;
}

/**
 * Register a new user account.
 * Connects to POST /api/auth/register
 */
export async function registerApi(
  fullName: string,
  email: string,
  password: string,
  acceptedTerms: boolean
): Promise<RegisterResult> {
  try {
    const response = await apiFetch(`${API_AUTH}/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fullName, email, password, acceptedTerms }),
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }

    const data: RegisterSuccessResponse = await response.json();
    if (!data || data.status !== 'ok') {
      return { success: false, error: 'Unexpected response from registration server.' };
    }

    return {
      success: true,
      requiresVerification: true,
      email: data.email || email,
      message: data.message,
      provider: data.provider,
      providerAccepted: data.providerAccepted,
      smtpAccepted: data.smtpAccepted,
      emailDeliveryFailed: data.emailDeliveryFailed,
      emailDeliveryError: data.emailDeliveryError,
      retryAfter: data.retryAfter,
    };
  } catch (err: any) {
    return {
      success: false,
      error: formatNetworkError(err, 'Unable to reach registration server. Please check your connection.'),
    };
  }
}

/**
 * Log in an existing verified user account via HttpOnly session cookie.
 * Connects to POST /api/auth/login
 */
export async function loginApi(
  email: string,
  password: string
): Promise<LoginResult> {
  try {
    const response = await apiFetch(`${API_AUTH}/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);

      if (response.status === 403 && errorData.requiresVerification) {
        return {
          success: false,
          requiresVerification: true,
          email: errorData.email || email,
          error: errorData.error || 'Account not verified. Please verify your email address.',
          cooldownRemaining: errorData.cooldownRemaining,
        };
      }

      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }

    const data: AuthSuccessResponse = await response.json();
    if (!data || !data.user?.id) {
      return {
        success: false,
        error: 'Unexpected response from authentication server.',
      };
    }

    return { success: true, user: data.user };
  } catch (err: any) {
    return {
      success: false,
      error: formatNetworkError(err, 'Unable to reach registration server. Please check your connection.'),
    };
  }
}

/**
 * Sign out and revoke the active HttpOnly session cookie.
 * Connects to POST /api/auth/logout
 */
export async function logoutApi(): Promise<void> {
  try {
    await apiFetch(`${API_AUTH}/logout`, {
      method: 'POST',
    });
  } catch {
    // Client state is always cleared even if network fails
  }
}

/**
 * Verify a 6-digit email OTP.
 * Connects to POST /api/auth/verify-otp
 */
export async function verifyOtpApi(
  email: string,
  otp: string
): Promise<VerifyOtpResult> {
  try {
    const response = await apiFetch(`${API_AUTH}/verify-otp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, otp }),
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return {
        success: false,
        error: extractErrorMessage(errorData, response.status),
        code: errorData.code,
        attemptsRemaining: errorData.attemptsRemaining,
      };
    }

    const data = await response.json();
    if (!data || data.status !== 'ok' || !data.user?.id) {
      return {
        success: false,
        error: 'Unexpected response from verification server.',
      };
    }

    return {
      success: true,
      user: data.user,
      message: data.message || 'Email verified successfully. Please sign in to continue.',
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to verify OTP code. Please check your connection.',
    };
  }
}

/**
 * Resend a new 6-digit OTP verification code.
 * Connects to POST /api/auth/resend-otp
 */
export async function resendOtpApi(email: string): Promise<ResendOtpResult> {
  try {
    const response = await apiFetch(`${API_AUTH}/resend-otp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email }),
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return {
        success: false,
        error: extractErrorMessage(errorData, response.status),
        errorCode: errorData.errorCode,
        retryAfter: errorData.retryAfter,
      };
    }

    const data = await response.json();
    return {
      success: true,
      message:
        data.message || 'Verification code accepted by email provider. Please check your inbox and spam folder.',
      provider: data.provider,
      providerAccepted: data.providerAccepted,
      smtpAccepted: data.smtpAccepted,
      retryAfter: data.retryAfter ?? 60,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to resend verification code. Please check your network.',
    };
  }
}

/**
 * Request a password reset link via the configured email provider.
 * Connects to POST /api/auth/forgot-password
 */
export async function forgotPasswordApi(email: string): Promise<ForgotPasswordResult> {
  try {
    const response = await apiFetch(`${API_AUTH}/forgot-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email }),
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return {
        success: false,
        error: extractErrorMessage(errorData, response.status),
      };
    }

    const data = await response.json();
    return {
      success: true,
      message:
        data.message ||
        'If a verified account exists for this email address, recovery instructions have been sent.',
      retryAfter: data.retryAfter,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to reach recovery service. Please check your connection.',
    };
  }
}

/**
 * Complete password recovery with a single-use token and new password.
 * Connects to POST /api/auth/reset-password
 */
export async function resetPasswordApi(
  token: string,
  password: string
): Promise<ResetPasswordResult> {
  try {
    const response = await apiFetch(`${API_AUTH}/reset-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token, password }),
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return {
        success: false,
        error: extractErrorMessage(errorData, response.status),
        code: errorData.code,
      };
    }

    const data = await response.json();
    return {
      success: true,
      message: data.message || 'Password reset successfully. Please sign in with your new password.',
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to reset password. Please check your connection.',
    };
  }
}

/**
 * Fetch authenticated user's profile via HttpOnly session cookie.
 * Connects to GET /api/auth/me
 */
export async function getMeApi(): Promise<
  { success: true; user: User } | { success: false; error: string; status?: number }
> {
  try {
    const response = await apiFetch(`${API_AUTH}/me`, {
      method: 'GET',
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return {
        success: false,
        error: extractErrorMessage(errorData, response.status),
        status: response.status,
      };
    }

    const data: AuthMeResponse = await response.json();
    if (!data?.user?.id) {
      return { success: false, error: 'Invalid session response from server.' };
    }
    return { success: true, user: data.user };
  } catch (err: any) {
    return {
      success: false,
      error: formatNetworkError(err, 'Unable to fetch user session from server.'),
    };
  }
}

/**
 * Fetch current user's full profile.
 * Connects to GET /api/profile/me
 */
export async function getProfileApi(): Promise<ProfileResult> {
  try {
    const response = await apiFetch(`${API_PROFILE}/me`, {
      method: 'GET',
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }

    const data: ProfileResponse = await response.json();
    return { success: true, user: data.user, message: data.message };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to retrieve profile information.',
    };
  }
}

/**
 * Update current user's profile information.
 * Connects to PATCH /api/profile/me
 */
export async function updateProfileApi(input: UpdateProfileInput): Promise<ProfileResult> {
  try {
    const response = await apiFetch(`${API_PROFILE}/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }

    const data: ProfileResponse = await response.json();
    return {
      success: true,
      user: data.user,
      message: data.message || 'Profile updated successfully',
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to update profile. Please try again.',
    };
  }
}

/**
 * Upload profile avatar image.
 * Connects to POST /api/profile/me/photo
 */
export async function uploadPhotoApi(file: File): Promise<ProfileResult> {
  try {
    const formData = new FormData();
    formData.append('photo', file);

    const response = await apiFetch(`${API_PROFILE}/me/photo`, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }

    const data: ProfileResponse = await response.json();
    return {
      success: true,
      user: data.user,
      message: data.message || 'Profile photo uploaded successfully',
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to upload photo. Please try again.',
    };
  }
}

/**
 * Delete profile avatar image.
 * Connects to DELETE /api/profile/me/photo
 */
export async function deletePhotoApi(): Promise<ProfileResult> {
  try {
    const response = await apiFetch(`${API_PROFILE}/me/photo`, {
      method: 'DELETE',
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }

    const data: ProfileResponse = await response.json();
    return {
      success: true,
      user: data.user,
      message: data.message || 'Profile photo removed successfully',
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to remove profile photo.',
    };
  }
}

/**
 * Admin: List registered users with search, role filter, and pagination.
 * Connects to GET /api/admin/users
 */
export async function getAdminUsersApi(query?: AdminUserQuery): Promise<AdminUsersResult> {
  try {
    const searchParams = new URLSearchParams();
    if (query?.page) searchParams.set('page', String(query.page));
    if (query?.limit) searchParams.set('limit', String(query.limit));
    if (query?.search && query.search.trim()) searchParams.set('search', query.search.trim());
    if (query?.role && query.role !== 'ALL') searchParams.set('role', query.role);

    const qs = searchParams.toString();
    const url = qs ? `${API_ADMIN}/users?${qs}` : `${API_ADMIN}/users`;

    const response = await apiFetch(url, {
      method: 'GET',
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }

    const data: AdminUsersResponse = await response.json();
    return {
      success: true,
      users: data.users,
      total: data.total,
      pagination: data.pagination,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to fetch users from administration portal.',
    };
  }
}

export interface UserLoginHistoryItem {
  id: string;
  userId: string;
  loggedInAt: string;
  authMethod: string;
  sessionId: string | null;
}

export interface UserLoginHistoryResponse {
  userId: string;
  loginCount: number;
  firstLoginAt: string | null;
  lastLoginAt: string | null;
  history: UserLoginHistoryItem[];
}

export async function getAdminUserLoginHistoryApi(
  userId: string,
  limit = 50
): Promise<WorkspaceResult<UserLoginHistoryResponse>> {
  try {
    const response = await apiFetch(
      `/api/admin/users/${encodeURIComponent(userId)}/login-history?limit=${limit}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        userId: data.userId,
        loginCount: Number(data.loginCount ?? 0),
        firstLoginAt: data.firstLoginAt ?? null,
        lastLoginAt: data.lastLoginAt ?? null,
        history: Array.isArray(data.history) ? data.history : [],
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to fetch user login history.',
    };
  }
}

export type ActivityEventType =
  | 'SIGN_IN'
  | 'APP_OPEN'
  | 'APP_RESUME'
  | 'APP_BACKGROUND'
  | 'SIGN_OUT'
  | 'SESSION_EXPIRED'
  | 'SESSION_RESTORED';

export type ActivityPlatform = 'WEB' | 'ANDROID_APK';

export interface UserActivityEvent {
  id: string;
  userId: string;
  sessionId: string | null;
  eventType: ActivityEventType;
  platform: ActivityPlatform;
  details: string | null;
  createdAt: string;
}

export interface AdminActivitySummary {
  registeredUsers: number;
  usersActiveToday: number;
  signInsToday: number;
  appOpensToday: number;
  activeRecentSessions: number;
  webEventsToday: number;
  androidEventsToday: number;
}

export async function recordUserActivityApi(input: {
  eventType: 'APP_OPEN' | 'APP_RESUME' | 'APP_BACKGROUND' | 'SESSION_RESTORED';
  sessionId?: string | null;
  clientEventId?: string | null;
  details?: string | null;
}): Promise<boolean> {
  try {
    const response = await apiFetch('/api/auth/activity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function getAdminActivitySummaryApi(): Promise<WorkspaceResult<AdminActivitySummary>> {
  try {
    const response = await apiFetch('/api/admin/activity/summary', { method: 'GET' });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.summary as AdminActivitySummary };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to load activity summary.' };
  }
}

export async function getAdminUserActivityApi(
  userId: string,
  filters?: { eventType?: string; platform?: string; limit?: number }
): Promise<WorkspaceResult<UserActivityEvent[]>> {
  try {
    const qs = new URLSearchParams();
    if (filters?.eventType && filters.eventType !== 'ALL') qs.set('eventType', filters.eventType);
    if (filters?.platform && filters.platform !== 'ALL') qs.set('platform', filters.platform);
    if (filters?.limit) qs.set('limit', String(filters.limit));
    const qStr = qs.toString();
    const response = await apiFetch(
      `/api/admin/users/${encodeURIComponent(userId)}/activity${qStr ? `?${qStr}` : ''}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: (data.events || []) as UserActivityEvent[] };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to load user activity.' };
  }
}

export async function getAdminHelperQueueApi(
  status: 'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED' = 'ALL'
): Promise<WorkspaceResult<{ schemaReady: boolean; applications: AdminHelperApplication[] }>> {
  try {
    const response = await apiFetch(`${API_ADMIN}/helpers/queue?status=${encodeURIComponent(status)}`, {
      method: 'GET',
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        schemaReady: Boolean(data.schemaReady),
        applications: (data.applications || []) as AdminHelperApplication[],
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to load helper verification queue.' };
  }
}

export async function getAdminChannelsStatusApi(): Promise<WorkspaceResult<AdminChannelsStatus>> {
  try {
    const response = await apiFetch(`${API_ADMIN}/channels-status`, {
      method: 'GET',
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data as AdminChannelsStatus };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to load messaging channel status.' };
  }
}

export async function adminUpdateHelperVerificationApi(
  userId: string,
  verificationStatus: HelperVerificationStatus,
  reviewNote?: string
): Promise<WorkspaceResult<NearbyHelperProfile>> {
  try {
    const response = await apiFetch(`${API_ADMIN}/users/${userId}/helper-verification`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        verificationStatus,
        ...(reviewNote && reviewNote.trim() ? { reviewNote: reviewNote.trim() } : {}),
      }),
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.profile as NearbyHelperProfile, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to update helper verification status.' };
  }
}

/**
 * Admin: Update a user's role.
 * Connects to PATCH /api/admin/users/:id/role
 */
export async function updateUserRoleApi(
  userId: string,
  role: UserRole
): Promise<UpdateUserRoleResult> {
  try {
    const response = await apiFetch(`${API_ADMIN}/users/${userId}/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role }),
    });

    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }

    const data = await response.json();
    return {
      success: true,
      user: data.user,
      message: data.message || `User role updated to ${role} successfully`,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to update user role.',
    };
  }
}

// -----------------------------------------------------------------
// Authenticated Personal Safety Workspace APIs
// -----------------------------------------------------------------

async function workspaceRequest<T>(
  path: string,
  options: RequestInit = {},
  extractKey?: string
): Promise<WorkspaceResult<T>> {
  try {
    const response = await apiFetch(`${API_WORKSPACE}${path}`, options);
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    const payload = extractKey ? data[extractKey] : data;
    return { success: true, data: payload as T, message: data.message };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to connect to the AbhayaSakhi workspace service.',
    };
  }
}

export async function getWorkspaceOverviewApi(): Promise<WorkspaceResult<WorkspaceOverview>> {
  return workspaceRequest<WorkspaceOverview>('/overview', { method: 'GET' });
}

export async function getPrivacySettingsApi(): Promise<WorkspaceResult<PrivacySettings>> {
  return workspaceRequest<PrivacySettings>('/privacy', { method: 'GET' }, 'privacy');
}

export async function updatePrivacySettingsApi(input: {
  locationPermissionGranted?: boolean;
  shareJourneyWithContacts?: boolean;
}): Promise<WorkspaceResult<PrivacySettings>> {
  return workspaceRequest<PrivacySettings>(
    '/privacy',
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    'privacy'
  );
}

export async function getTrustedContactsApi(): Promise<
  WorkspaceResult<TrustedContact[]> & { smsProviderStatus?: SmsProviderStatus }
> {
  try {
    const response = await apiFetch(`${API_WORKSPACE}/contacts`, { method: 'GET' });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: data.contacts as TrustedContact[],
      smsProviderStatus: data.smsProviderStatus as SmsProviderStatus | undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to load trusted contacts.',
    };
  }
}

export async function stopAllLocationSharingApi(): Promise<
  WorkspaceResult<{ stoppedCount: number; privacy: PrivacySettings }>
> {
  try {
    const response = await apiFetch(`${API_WORKSPACE}/privacy/stop-all-sharing`, {
      method: 'POST',
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: { stoppedCount: Number(data.stoppedCount ?? 0), privacy: data.privacy },
      message: data.message,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to stop location sharing.',
    };
  }
}

export interface PhoneOtpSendMeta {
  message?: string;
  cooldownSeconds?: number;
  destinationPhone?: string;
  maskedPhone?: string;
  expiresInSeconds?: number;
  maxAttempts?: number;
  contact?: TrustedContact;
}

export interface PhoneOtpErrorMeta {
  code?: string;
  attemptsRemaining?: number | null;
  maxAttempts?: number | null;
  retryAfterSeconds?: number | null;
  contact?: TrustedContact;
}

export async function sendProfilePhoneOtpApi(): Promise<
  | { success: true; data: PhoneOtpSendMeta; message?: string }
  | { success: false; error: string; meta?: PhoneOtpErrorMeta }
> {
  try {
    const response = await apiFetch(`${API_PROFILE}/me/phone/send-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ consentGranted: true }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        success: false,
        error: data?.error || `Failed to send OTP (${response.status}).`,
        meta: {
          code: data?.code,
          retryAfterSeconds: typeof data?.retryAfterSeconds === 'number' ? data.retryAfterSeconds : null,
        },
      };
    }
    return {
      success: true,
      data: {
        message: data?.message,
        cooldownSeconds: typeof data?.cooldownSeconds === 'number' ? data.cooldownSeconds : 60,
        destinationPhone: data?.destinationPhone,
        maskedPhone: data?.maskedPhone,
        expiresInSeconds: typeof data?.expiresInSeconds === 'number' ? data.expiresInSeconds : 600,
        maxAttempts: typeof data?.maxAttempts === 'number' ? data.maxAttempts : 5,
      },
      message: data?.message,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to send mobile verification code.' };
  }
}

export async function verifyProfilePhoneOtpApi(
  otp: string
): Promise<
  | { success: true; user: any; message?: string }
  | { success: false; error: string; meta?: PhoneOtpErrorMeta }
> {
  try {
    const response = await apiFetch(`${API_PROFILE}/me/phone/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ otp }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        success: false,
        error: data?.error || 'Failed to verify OTP.',
        meta: {
          code: data?.code,
          attemptsRemaining: typeof data?.attemptsRemaining === 'number' ? data.attemptsRemaining : null,
          maxAttempts: typeof data?.maxAttempts === 'number' ? data.maxAttempts : null,
          retryAfterSeconds: typeof data?.retryAfterSeconds === 'number' ? data.retryAfterSeconds : null,
        },
      };
    }
    return { success: true, user: data.user, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to verify mobile OTP.' };
  }
}

export async function updateProfilePhoneConsentApi(consent: boolean): Promise<ProfileResult> {
  try {
    const response = await apiFetch(`${API_PROFILE}/me/phone/consent`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ consent }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return { success: false, error: data?.error || 'Unable to update SMS consent.' };
    }
    return { success: true, user: data.user };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to update SMS consent.' };
  }
}

export async function deleteProfilePhoneApi(): Promise<ProfileResult> {
  try {
    const response = await apiFetch(`${API_PROFILE}/me/phone`, { method: 'DELETE' });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return { success: false, error: data?.error || 'Unable to remove mobile number.' };
    }
    return { success: true, user: data.user, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to remove mobile number.' };
  }
}

export async function sendContactPhoneOtpApi(
  contactId: string,
  phoneNumber?: string
): Promise<
  | { success: true; data: PhoneOtpSendMeta; message?: string }
  | { success: false; error: string; meta?: PhoneOtpErrorMeta }
> {
  try {
    const response = await apiFetch(`${API_WORKSPACE}/contacts/${contactId}/phone/send-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        consentGranted: true,
        ...(phoneNumber && phoneNumber.trim() ? { phoneNumber: phoneNumber.trim() } : {}),
      }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        success: false,
        error: data?.error || 'Failed to send mobile verification code.',
        meta: {
          code: data?.code,
          retryAfterSeconds: typeof data?.retryAfterSeconds === 'number' ? data.retryAfterSeconds : null,
          contact: data?.contact as TrustedContact | undefined,
        },
      };
    }
    return {
      success: true,
      data: {
        message: data?.message,
        cooldownSeconds: typeof data?.cooldownSeconds === 'number' ? data.cooldownSeconds : 60,
        destinationPhone: data?.destinationPhone,
        maskedPhone: data?.maskedPhone,
        expiresInSeconds: typeof data?.expiresInSeconds === 'number' ? data.expiresInSeconds : 600,
        maxAttempts: typeof data?.maxAttempts === 'number' ? data.maxAttempts : 5,
        contact: data?.contact as TrustedContact | undefined,
      },
      message: data?.message,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to send mobile verification code.' };
  }
}

export async function verifyContactPhoneOtpApi(
  contactId: string,
  otp: string
): Promise<
  | { success: true; data: TrustedContact; message?: string }
  | { success: false; error: string; meta?: PhoneOtpErrorMeta }
> {
  try {
    const response = await apiFetch(`${API_WORKSPACE}/contacts/${contactId}/phone/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ otp }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        success: false,
        error: data?.error || 'Failed to verify mobile code.',
        meta: {
          code: data?.code,
          attemptsRemaining: typeof data?.attemptsRemaining === 'number' ? data.attemptsRemaining : null,
          maxAttempts: typeof data?.maxAttempts === 'number' ? data.maxAttempts : null,
          retryAfterSeconds: typeof data?.retryAfterSeconds === 'number' ? data.retryAfterSeconds : null,
        },
      };
    }
    return { success: true, data: data.contact as TrustedContact, message: data?.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to verify mobile code.' };
  }
}

export async function updateContactSmsConsentApi(
  contactId: string,
  smsConsent: boolean
): Promise<WorkspaceResult<TrustedContact>> {
  try {
    const response = await apiFetch(`${API_WORKSPACE}/contacts/${contactId}/sms-consent`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ smsConsent }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return { success: false, error: data?.error || 'Unable to update contact SMS consent.' };
    }
    return { success: true, data: data.contact as TrustedContact };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to update contact SMS consent.' };
  }
}

export async function createTrustedContactApi(
  input: CreateTrustedContactInput
): Promise<WorkspaceResult<TrustedContact>> {
  return workspaceRequest<TrustedContact>(
    '/contacts',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    'contact'
  );
}

export async function updateTrustedContactApi(
  contactId: string,
  input: UpdateTrustedContactInput
): Promise<WorkspaceResult<TrustedContact>> {
  return workspaceRequest<TrustedContact>(
    `/contacts/${contactId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    'contact'
  );
}

export async function deleteTrustedContactApi(
  contactId: string
): Promise<WorkspaceResult<null>> {
  return workspaceRequest<null>(`/contacts/${contactId}`, { method: 'DELETE' });
}

export async function sendContactOtpApi(
  contactId: string
): Promise<WorkspaceResult<{ retryAfter?: number; contact?: TrustedContact }>> {
  try {
    const response = await apiFetch(`${API_WORKSPACE}/contacts/${contactId}/send-otp`, {
      method: 'POST',
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: { retryAfter: data.retryAfter ?? 60, contact: data.contact },
      message: data.message,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to send contact verification code.',
    };
  }
}

export async function verifyContactOtpApi(
  contactId: string,
  otp: string
): Promise<
  | { success: true; data: TrustedContact; message?: string }
  | { success: false; error: string; code?: string; attemptsRemaining?: number }
> {
  try {
    const response = await apiFetch(`${API_WORKSPACE}/contacts/${contactId}/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ otp }),
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return {
        success: false,
        error: extractErrorMessage(errorData, response.status),
        code: errorData.code,
        attemptsRemaining: errorData.attemptsRemaining,
      };
    }
    const data = await response.json();
    return {
      success: true,
      data: data.contact as TrustedContact,
      message: data.message,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to verify contact code.',
    };
  }
}

export async function sendContactInvitationApi(
  contactId: string
): Promise<WorkspaceResult<TrustedContact>> {
  return workspaceRequest<TrustedContact>(
    `/contacts/${contactId}/invite`,
    { method: 'POST' },
    'contact'
  );
}

export async function getContactInvitationApi(
  token: string
): Promise<WorkspaceResult<ContactInvitationPreview>> {
  try {
    const response = await apiFetch(
      `/api/contact-invitations?token=${encodeURIComponent(token)}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.invitation as ContactInvitationPreview };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to load invitation details.',
    };
  }
}

export async function respondToContactInvitationApi(
  token: string,
  decision: 'ACCEPTED' | 'DECLINED'
): Promise<WorkspaceResult<{ decision: 'ACCEPTED' | 'DECLINED' }>> {
  try {
    const response = await apiFetch('/api/contact-invitations/respond', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, decision }),
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: { decision: data.decision },
      message: data.message,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to submit invitation response.',
    };
  }
}

// -----------------------------------------------------------------
// Emergency SOS APIs
// -----------------------------------------------------------------

export async function getEligibleEmergencyContactsApi(): Promise<
  WorkspaceResult<EligibleContactsResponse>
> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/eligible-contacts`, { method: 'GET' });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data as EligibleContactsResponse };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to load eligible trusted contacts.',
    };
  }
}

export async function createEmergencyEventApi(
  input: CreateEmergencyEventInput
): Promise<WorkspaceResult<EmergencyEvent>> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.event as EmergencyEvent };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to create emergency SOS event.',
    };
  }
}

export async function confirmEmergencyEventApi(
  eventId: string
): Promise<WorkspaceResult<EmergencyEvent>> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/events/${eventId}/confirm`, {
      method: 'POST',
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.event as EmergencyEvent };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to confirm emergency SOS event.',
    };
  }
}

export async function cancelEmergencyEventApi(
  eventId: string
): Promise<WorkspaceResult<EmergencyEvent>> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/events/${eventId}/cancel`, {
      method: 'POST',
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: data.event as EmergencyEvent,
      message: data.message,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to cancel emergency countdown.',
    };
  }
}

export async function resolveEmergencyEventApi(
  eventId: string,
  notifyRecipients: boolean
): Promise<
  WorkspaceResult<{
    event: EmergencyEvent;
    alreadyResolved?: boolean;
    resolvedUpdateSentCount: number;
    resolvedUpdateFailedCount: number;
  }>
> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/events/${eventId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notifyRecipients }),
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        event: data.event as EmergencyEvent,
        alreadyResolved: Boolean(data.alreadyResolved),
        resolvedUpdateSentCount: data.resolvedUpdateSentCount ?? 0,
        resolvedUpdateFailedCount: data.resolvedUpdateFailedCount ?? 0,
      },
      message: data.message,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to mark emergency event resolved.',
    };
  }
}

export async function updateEmergencyLocationApi(
  eventId: string,
  payload: {
    lat: number;
    lng: number;
    accuracyMeters?: number | null;
    clientTimestamp?: string | null;
  }
): Promise<WorkspaceResult<{ deduplicated: boolean; event: EmergencyEvent }>> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/events/${eventId}/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: { deduplicated: Boolean(data.deduplicated), event: data.event as EmergencyEvent },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to send live SOS location update.' };
  }
}

export async function stopEmergencyLocationApi(
  eventId: string
): Promise<WorkspaceResult<EmergencyEvent>> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/events/${eventId}/location/stop`, {
      method: 'POST',
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.event as EmergencyEvent, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to stop live SOS location sharing.' };
  }
}

export async function getEmergencyEventsApi(): Promise<WorkspaceResult<EmergencyEvent[]>> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/events`, { method: 'GET' });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.events as EmergencyEvent[] };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to fetch emergency history.',
    };
  }
}

export async function getEmergencyEventByIdApi(
  eventId: string
): Promise<
  WorkspaceResult<{
    event: EmergencyEvent;
    attempts: EmergencyAttempt[];
    nearbyHelpRequest?: NearbyHelpRequestOwnerView | null;
  }>
> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/events/${eventId}`, { method: 'GET' });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        event: data.event as EmergencyEvent,
        attempts: data.attempts as EmergencyAttempt[],
        nearbyHelpRequest: (data.nearbyHelpRequest ?? null) as NearbyHelpRequestOwnerView | null,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to fetch emergency event details.',
    };
  }
}

export async function retryEmergencyRecipientApi(
  eventId: string,
  recipientId: string,
  channel: 'ALL_FAILED' | 'EMAIL' | 'SMS' = 'ALL_FAILED',
  confirmDuplicateRisk = false
): Promise<
  | { success: true; data: EmergencyEvent | null; message?: string; providerAccepted?: boolean }
  | { success: false; error: string; code?: string }
> {
  try {
    const response = await apiFetch(
      `${API_EMERGENCY}/events/${eventId}/recipients/${recipientId}/retry`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel,
          ...(confirmDuplicateRisk ? { confirmDuplicateRisk: true } : {}),
        }),
      }
    );
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        success: false,
        error: data?.error || `Retry failed (${response.status}).`,
        code: data?.errorCode,
      };
    }
    return {
      success: true,
      data: (data?.event as EmergencyEvent) ?? null,
      message: data?.message,
      providerAccepted: Boolean(data?.providerAccepted),
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to retry emergency alert delivery.',
    };
  }
}

export async function getEmergencyAckPreviewApi(
  token: string
): Promise<WorkspaceResult<EmergencyAckPreview>> {
  try {
    const response = await apiFetch(
      `${API_EMERGENCY}/acknowledgements?token=${encodeURIComponent(token)}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.acknowledgement as EmergencyAckPreview };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to load emergency alert acknowledgement.',
    };
  }
}

export async function acknowledgeEmergencyAlertApi(
  token: string
): Promise<WorkspaceResult<{ contactName: string; requesterName: string; acknowledgedAt: string }>> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/acknowledgements`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) {
      const errorData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errorData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        contactName: data.contactName,
        requesterName: data.requesterName,
        acknowledgedAt: data.acknowledgedAt,
      },
      message: data.message,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Unable to submit acknowledgement.',
    };
  }
}

// -----------------------------------------------------------------
// Stage 6 Live Journey Guardian APIs
// -----------------------------------------------------------------

export async function getEligibleJourneyContactsApi(): Promise<
  WorkspaceResult<{
    eligibleContacts: EligibleJourneyContact[];
    ineligibleContacts: IneligibleJourneyContact[];
  }>
> {
  try {
    const response = await apiFetch(`${API_JOURNEYS}/eligible-contacts`, { method: 'GET' });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        eligibleContacts: data.eligibleContacts,
        ineligibleContacts: data.ineligibleContacts,
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to fetch eligible journey contacts.' };
  }
}

export async function getLiveJourneysApi(): Promise<
  WorkspaceResult<{ currentJourney: JourneySession | null; history: JourneySession[] }>
> {
  try {
    const response = await apiFetch(API_JOURNEYS, { method: 'GET' });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: { currentJourney: data.currentJourney, history: data.history },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to fetch journey records.' };
  }
}

export async function createLiveJourneyApi(input: CreateLiveJourneyInput): Promise<
  WorkspaceResult<{
    journey: JourneySession;
    recipients: JourneyRecipient[];
    notificationOutcome?: { accepted?: number; delivered?: number; failed: number; unknown?: number };
  }>
> {
  try {
    const response = await apiFetch(API_JOURNEYS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        journey: data.journey,
        recipients: data.recipients,
        notificationOutcome: data.notificationOutcome,
      },
      message: data.message,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to create journey.' };
  }
}

export async function startDraftJourneyApi(
  journeyId: string
): Promise<WorkspaceResult<JourneySession>> {
  try {
    const response = await apiFetch(`${API_JOURNEYS}/${journeyId}/start`, { method: 'POST' });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.journey as JourneySession };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to start draft journey.' };
  }
}

export async function getJourneyDetailsApi(
  journeyId: string
): Promise<WorkspaceResult<JourneyDetails>> {
  try {
    const response = await apiFetch(`${API_JOURNEYS}/${journeyId}`, { method: 'GET' });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        journey: data.journey,
        recipients: data.recipients,
        checkIns: data.checkIns,
        notifications: data.notifications,
        points: data.points,
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to load journey details.' };
  }
}

export async function sendJourneyLocationApi(
  journeyId: string,
  payload: {
    lat: number;
    lng: number;
    heading?: number | null;
    accuracyMeters?: number | null;
    clientTimestamp?: string;
  }
): Promise<WorkspaceResult<{ deduplicated: boolean; journey: JourneySession; point: JourneyPoint | null }>> {
  try {
    const response = await apiFetch(`${API_JOURNEYS}/${journeyId}/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        deduplicated: Boolean(data.deduplicated),
        journey: data.journey,
        point: data.point,
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error while updating location.' };
  }
}

export async function updateJourneySharingApi(
  journeyId: string,
  action: 'pause' | 'resume' | 'stop'
): Promise<WorkspaceResult<JourneySession>> {
  try {
    const response = await apiFetch(`${API_JOURNEYS}/${journeyId}/sharing/${action}`, {
      method: 'POST',
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.journey as JourneySession };
  } catch (err: any) {
    return { success: false, error: err?.message || `Unable to ${action} location sharing.` };
  }
}

export async function recordLiveCheckInApi(
  journeyId: string,
  note?: string,
  notifyRecipients = false
): Promise<WorkspaceResult<JourneySession>> {
  try {
    const response = await apiFetch(`${API_JOURNEYS}/${journeyId}/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note, notifyRecipients }),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.journey as JourneySession, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to record check-in.' };
  }
}

export async function extendJourneyEtaApi(
  journeyId: string,
  estimatedArrivalAt: string,
  note?: string
): Promise<WorkspaceResult<JourneySession>> {
  try {
    const response = await apiFetch(`${API_JOURNEYS}/${journeyId}/eta`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ estimatedArrivalAt, note, notifyRecipients: true }),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.journey as JourneySession, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to extend arrival time.' };
  }
}

export async function finishLiveJourneyApi(
  journeyId: string,
  action: 'complete' | 'cancel',
  confirmArrival = true
): Promise<WorkspaceResult<JourneySession>> {
  try {
    const response = await apiFetch(`${API_JOURNEYS}/${journeyId}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmArrival }),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.journey as JourneySession, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || `Unable to ${action} journey.` };
  }
}

export async function addJourneyRecipientApi(
  journeyId: string,
  trustedContactId: string
): Promise<WorkspaceResult<JourneyRecipient>> {
  try {
    const response = await apiFetch(`${API_JOURNEYS}/${journeyId}/recipients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trustedContactId }),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.recipient as JourneyRecipient };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to add recipient.' };
  }
}

export async function revokeJourneyRecipientApi(
  journeyId: string,
  recipientId: string
): Promise<WorkspaceResult<JourneyRecipient>> {
  try {
    const response = await apiFetch(
      `${API_JOURNEYS}/${journeyId}/recipients/${recipientId}`,
      { method: 'DELETE' }
    );
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: data.recipient as JourneyRecipient,
      message: data.message,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to revoke recipient access.' };
  }
}

export async function evaluateJourneyStatusApi(
  journeyId: string
): Promise<WorkspaceResult<JourneySession>> {
  try {
    const response = await apiFetch(`${API_JOURNEYS}/${journeyId}/evaluate`, {
      method: 'POST',
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.journey as JourneySession };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to evaluate journey status.' };
  }
}

export async function getRecipientJourneyViewApi(
  token: string
): Promise<WorkspaceResult<RecipientJourneyView>> {
  try {
    const response = await apiFetch(
      `${API_JOURNEYS}/live-view?token=${encodeURIComponent(token)}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.view as RecipientJourneyView };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to load shared journey view.' };
  }
}

export async function getJourneysApi(): Promise<
  WorkspaceResult<{ activeJourney: JourneySession | null; history: JourneySession[] }>
> {
  return workspaceRequest<{ activeJourney: JourneySession | null; history: JourneySession[] }>(
    '/journeys',
    { method: 'GET' }
  );
}

export async function startJourneyApi(
  input: StartJourneyInput
): Promise<WorkspaceResult<JourneySession>> {
  return workspaceRequest<JourneySession>(
    '/journeys',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    'journey'
  );
}

export async function checkInJourneyApi(
  journeyId: string
): Promise<WorkspaceResult<JourneySession>> {
  return workspaceRequest<JourneySession>(
    `/journeys/${journeyId}/check-in`,
    { method: 'POST' },
    'journey'
  );
}

export async function endJourneyApi(
  journeyId: string,
  status: 'COMPLETED' | 'CANCELLED'
): Promise<WorkspaceResult<JourneySession>> {
  return workspaceRequest<JourneySession>(
    `/journeys/${journeyId}/end`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    },
    'journey'
  );
}

export async function recordEmergencyEventApi(
  eventType: 'BUFFER_STARTED' | 'BUFFER_CANCELLED' | 'DIALER_112_OPENED'
): Promise<WorkspaceResult<ActivityLogEntry>> {
  return workspaceRequest<ActivityLogEntry>(
    '/emergency-events',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventType }),
    },
    'activity'
  );
}

// -----------------------------------------------------------------
// Community Safety Map, Nominatim Search, OSM Facilities & Safe Exit
// -----------------------------------------------------------------

export async function getSafetyMapReportsApi(params?: {
  category?: string;
  moderation?: 'ALL_VISIBLE' | 'COMMUNITY_CONCERN' | 'MODERATOR_REVIEWED';
  days?: number | 'ALL';
  search?: string;
}): Promise<WorkspaceResult<SafetyMapReportsResponse>> {
  try {
    const qs = new URLSearchParams();
    if (params?.category && params.category !== 'ALL') qs.set('category', params.category);
    if (params?.moderation && params.moderation !== 'ALL_VISIBLE') {
      qs.set('moderation', params.moderation);
    }
    if (params?.days && params.days !== 'ALL') qs.set('days', String(params.days));
    if (params?.search && params.search.trim()) qs.set('search', params.search.trim());

    const queryStr = qs.toString();
    const response = await apiFetch(
      `/api/safety-map/reports${queryStr ? `?${queryStr}` : ''}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        reports: data.reports as PublicSafetyReport[],
        summary: data.summary,
        disclaimer: data.disclaimer,
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to load community safety reports.' };
  }
}

export interface SafetyHeatmapCell {
  cellId: string;
  lat: number;
  lng: number;
  reportCount: number;
  intensity: number;
  level: 'LOW' | 'MODERATE' | 'HIGH' | 'HIGHEST';
  dominantCategory: SafetyReportCategory;
  latestReportedAt: string;
}

export interface SafetyHeatmapResponse {
  cells: SafetyHeatmapCell[];
  totalEligibleReports: number;
  minThreshold: number;
  cellSizeDegrees: number;
  disclaimer: string;
  cached: boolean;
  generatedAt: string;
}

export async function getSafetyMapHeatmapApi(params?: {
  lat?: number | null;
  lng?: number | null;
  radius?: number | null;
  category?: SafetyReportCategory | 'ALL';
  days?: 7 | 30 | 'ALL';
  signal?: AbortSignal;
}): Promise<WorkspaceResult<SafetyHeatmapResponse>> {
  try {
    const qs = new URLSearchParams();
    if (params?.lat != null && params?.lng != null) {
      qs.set('lat', String(params.lat));
      qs.set('lng', String(params.lng));
    }
    if (params?.radius) qs.set('radius', String(params.radius));
    if (params?.category && params.category !== 'ALL') qs.set('category', params.category);
    if (params?.days && params.days !== 'ALL') qs.set('days', String(params.days));

    const queryStr = qs.toString();
    const response = await apiFetch(
      `/api/safety-map/heatmap${queryStr ? `?${queryStr}` : ''}`,
      { method: 'GET', signal: params?.signal }
    );
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        cells: data.cells || [],
        totalEligibleReports: data.totalEligibleReports ?? 0,
        minThreshold: data.minThreshold ?? 2,
        cellSizeDegrees: data.cellSizeDegrees ?? 0.005,
        disclaimer: data.disclaimer,
        cached: Boolean(data.cached),
        generatedAt: data.generatedAt,
      },
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { success: false, error: 'ABORTED' };
    }
    return { success: false, error: err?.message || 'Unable to load community safety heatmap.' };
  }
}

export async function getMySafetyReportsApi(): Promise<
  WorkspaceResult<Array<PublicSafetyReport & { contributesToHeatmap: boolean }>>
> {
  try {
    const response = await apiFetch('/api/safety-map/my-reports', { method: 'GET' });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.reports || [] };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to load your safety reports.' };
  }
}

export async function createSafetyReportApi(input: {
  category: SafetyReportCategory;
  title: string;
  description: string;
  areaLabel: string;
  lat: number;
  lng: number;
}): Promise<WorkspaceResult<PublicSafetyReport>> {
  try {
    const response = await apiFetch('/api/safety-map/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: data.report as PublicSafetyReport,
      message: data.message,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to submit community safety concern.' };
  }
}

export async function deleteSafetyReportApi(reportId: string): Promise<WorkspaceResult<null>> {
  try {
    const response = await apiFetch(`/api/safety-map/reports/${reportId}`, {
      method: 'DELETE',
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: null, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to withdraw safety report.' };
  }
}

export async function moderateSafetyReportApi(
  reportId: string,
  moderationStatus: SafetyModerationStatus,
  safetyGuidance?: string | null
): Promise<WorkspaceResult<PublicSafetyReport>> {
  try {
    const response = await apiFetch(`/api/safety-map/reports/${reportId}/moderation`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ moderationStatus, safetyGuidance }),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.report as PublicSafetyReport };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to update moderation status.' };
  }
}

export async function geocodeLocationApi(
  query: string,
  origin?: { lat: number; lng: number } | null
): Promise<WorkspaceResult<GeocodeResult[]>> {
  try {
    const qs = new URLSearchParams({ q: query });
    if (origin && Number.isFinite(origin.lat) && Number.isFinite(origin.lng)) {
      qs.set('lat', String(origin.lat));
      qs.set('lng', String(origin.lng));
    }
    const response = await apiFetch(`/api/safety-map/geocode?${qs.toString()}`, {
      method: 'GET',
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.results as GeocodeResult[] };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Location search failed.' };
  }
}

export async function getOsmSafetyFacilitiesApi(
  lat: number,
  lng: number,
  radius = 2000,
  forceRefresh = false,
  category: OsmSafetyFacilityKind | 'ALL' = 'ALL'
): Promise<
  WorkspaceResult<{
    available: boolean;
    cached: boolean;
    stale: boolean;
    retryable: boolean;
    source: string;
    fetchedAt?: string;
    facilities: OsmSafetyFacility[];
    reason?: string;
    disclaimer?: string;
  }>
> {
  try {
    const refreshParam = forceRefresh ? '&refresh=1' : '';
    const categoryParam = category && category !== 'ALL' ? `&category=${encodeURIComponent(category)}` : '';
    const response = await apiFetch(
      `/api/safety-map/facilities?lat=${lat}&lng=${lng}&radius=${radius}${categoryParam}${refreshParam}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        available: Boolean(data.available),
        cached: Boolean(data.cached),
        stale: Boolean(data.stale),
        retryable: data.retryable !== false,
        source: String(data.source || 'OpenStreetMap Overpass'),
        fetchedAt: data.fetchedAt,
        facilities: (data.facilities || []) as OsmSafetyFacility[],
        reason: data.reason,
        disclaimer: data.disclaimer,
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to fetch nearby public places.' };
  }
}

export async function getSafeExitRouteApi(params: {
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
}): Promise<WorkspaceResult<SafeExitRouteResult>> {
  try {
    const response = await apiFetch(
      `/api/safety-map/route?fromLat=${params.fromLat}&fromLng=${params.fromLng}&toLat=${params.toLat}&toLng=${params.toLng}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        provider: data.provider,
        distanceMeters: data.distanceMeters,
        durationSeconds: data.durationSeconds,
        coordinates: data.coordinates,
        disclaimer: data.disclaimer,
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to compute walking route.' };
  }
}

// -----------------------------------------------------------------
// Real-Time SOS Recovery & Standards-Based Web Push API
// -----------------------------------------------------------------

export async function getWebPushStatusApi(): Promise<WorkspaceResult<WebPushStatus>> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/push/status`, { method: 'GET' });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        configured: Boolean(data.configured),
        publicKey: data.publicKey ?? null,
        reason: String(data.reason || ''),
        schemaReady: typeof data.schemaReady === 'boolean' ? data.schemaReady : undefined,
        sosRealtimeSchemaReady:
          typeof data.sosRealtimeSchemaReady === 'boolean'
            ? data.sosRealtimeSchemaReady
            : undefined,
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to inspect Web Push availability.' };
  }
}

export async function getMyPushSubscriptionsApi(): Promise<
  WorkspaceResult<{ subscriptions: SafePushSubscription[]; pushStatus: WebPushStatus }>
> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/push/subscriptions`, { method: 'GET' });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        subscriptions: (data.subscriptions || []) as SafePushSubscription[],
        pushStatus: data.pushStatus as WebPushStatus,
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to load device push settings.' };
  }
}

export async function subscribePushApi(payload: {
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
  deviceLabel?: string;
  invitationToken?: string;
  ackToken?: string;
}): Promise<WorkspaceResult<SafePushSubscription>> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/push/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.subscription as SafePushSubscription, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to save push subscription.' };
  }
}

export async function unsubscribePushApi(payload: {
  endpoint: string;
  invitationToken?: string;
  ackToken?: string;
}): Promise<WorkspaceResult<{ revoked: boolean }>> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/push/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: { revoked: Boolean(data.revoked) }, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to disable browser push alerts.' };
  }
}

export async function getPendingSosAlertsApi(): Promise<WorkspaceResult<LiveSosAlert[]>> {
  try {
    const response = await apiFetch(`${API_EMERGENCY}/pending-alerts`, { method: 'GET' });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: (data.alerts || []) as LiveSosAlert[] };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to sync pending SOS alerts.' };
  }
}

export async function acknowledgeEmergencyForUserApi(
  eventId: string,
  recipientId?: string
): Promise<
  WorkspaceResult<{
    eventId: string;
    recipientId: string;
    contactName: string;
    requesterName: string;
    acknowledgedAt: string;
  }>
> {
  try {
    const response = await apiFetch(
      `${API_EMERGENCY}/events/${encodeURIComponent(eventId)}/acknowledge`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(recipientId ? { recipientId } : {}),
      }
    );
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to confirm alert acknowledgement.' };
  }
}

// -----------------------------------------------------------------
// Nearby Verified Helpers (1 km Radius) APIs
// -----------------------------------------------------------------

const API_NEARBY_HELP = '/api/nearby-help';

export async function getNearbyHelperProfileApi(): Promise<WorkspaceResult<NearbyHelperProfile>> {
  try {
    const response = await apiFetch(`${API_NEARBY_HELP}/helper/profile`, { method: 'GET' });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.profile as NearbyHelperProfile };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to load Nearby Helper profile.' };
  }
}

export async function updateNearbyHelperProfileApi(payload: {
  optedIn: boolean;
  availabilityStatus: 'OFFLINE' | 'AVAILABLE' | 'BUSY';
  consentAccepted: boolean;
  lat?: number | null;
  lng?: number | null;
  accuracyMeters?: number | null;
  clearLocation?: boolean;
}): Promise<WorkspaceResult<NearbyHelperProfile>> {
  try {
    const response = await apiFetch(`${API_NEARBY_HELP}/helper/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.profile as NearbyHelperProfile, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to update Nearby Helper preferences.' };
  }
}

export async function createNearbyHelpRequestApi(payload: {
  eventId: string;
  lat: number;
  lng: number;
  accuracyMeters?: number | null;
  shareOwnerName: boolean;
  shareOwnerPhone: boolean;
  sharePreciseLocationAfterAccept: boolean;
  consentAccepted: boolean;
}): Promise<WorkspaceResult<{ alreadyExists: boolean; request: NearbyHelpRequestOwnerView }>> {
  try {
    const response = await apiFetch(`${API_NEARBY_HELP}/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        alreadyExists: Boolean(data.alreadyExists),
        request: data.request as NearbyHelpRequestOwnerView,
      },
      message: data.message,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to create nearby helper request.' };
  }
}

export async function getOwnerNearbyHelpByEventApi(
  eventId: string
): Promise<WorkspaceResult<NearbyHelpRequestOwnerView | null>> {
  try {
    const response = await apiFetch(`${API_NEARBY_HELP}/requests/by-event/${encodeURIComponent(eventId)}`, {
      method: 'GET',
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: (data.request ?? null) as NearbyHelpRequestOwnerView | null };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to fetch nearby helper request.' };
  }
}

export async function cancelNearbyHelpRequestApi(requestId: string): Promise<WorkspaceResult<null>> {
  try {
    const response = await apiFetch(`${API_NEARBY_HELP}/requests/${encodeURIComponent(requestId)}/cancel`, {
      method: 'POST',
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: null, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to cancel nearby helper request.' };
  }
}

export async function postNearbyHelpMessageApi(
  requestId: string,
  message: string
): Promise<WorkspaceResult<NearbyHelpMessage>> {
  try {
    const response = await apiFetch(`${API_NEARBY_HELP}/requests/${encodeURIComponent(requestId)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: data.messageItem as NearbyHelpMessage };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to send message.' };
  }
}

export async function getHelperOffersApi(): Promise<
  WorkspaceResult<{ profile: NearbyHelperProfile; offers: NearbyHelpOfferHelperView[] }>
> {
  try {
    const response = await apiFetch(`${API_NEARBY_HELP}/offers`, { method: 'GET' });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return {
      success: true,
      data: {
        profile: data.profile as NearbyHelperProfile,
        offers: (data.offers || []) as NearbyHelpOfferHelperView[],
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to load nearby helper offers.' };
  }
}

export async function acceptHelperOfferApi(
  offerId: string,
  note?: string
): Promise<WorkspaceResult<{ requestId: string }>> {
  try {
    const response = await apiFetch(`${API_NEARBY_HELP}/offers/${encodeURIComponent(offerId)}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(note ? { note } : {}),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: { requestId: data.requestId }, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to accept assistance request.' };
  }
}

export async function declineHelperOfferApi(
  offerId: string,
  note?: string
): Promise<WorkspaceResult<null>> {
  try {
    const response = await apiFetch(`${API_NEARBY_HELP}/offers/${encodeURIComponent(offerId)}/decline`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(note ? { note } : {}),
    });
    if (!response.ok) {
      const errData = await parseErrorData(response);
      return { success: false, error: extractErrorMessage(errData, response.status) };
    }
    const data = await response.json();
    return { success: true, data: null, message: data.message };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Unable to decline assistance request.' };
  }
}

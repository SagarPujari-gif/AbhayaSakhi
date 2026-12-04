export type UserRole = 'USER' | 'MODERATOR' | 'ADMIN';

export type HelperVerificationStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface AdminUserNearbyHelperSummary {
  optedIn: boolean;
  verificationStatus: HelperVerificationStatus;
  availabilityStatus: 'OFFLINE' | 'AVAILABLE' | 'BUSY';
}

export interface AdminHelperApplication {
  userId: string;
  fullName: string;
  email: string;
  accountVerified: boolean;
  optedIn: boolean;
  verificationStatus: HelperVerificationStatus;
  availabilityStatus: 'OFFLINE' | 'AVAILABLE' | 'BUSY';
  hasStandbyLocation: boolean;
  standbyFresh: boolean;
  locationUpdatedAt: string | null;
  consentAcceptedAt: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
}

export interface AdminChannelsStatus {
  sms: {
    provider: 'none' | 'twilio' | 'msg91';
    configuredForOtp: boolean;
    configuredForSos: boolean;
    missingFields: string[];
    webhookSecretConfigured: boolean;
    dltRequirements: string;
    reason: string;
  };
  webPush: {
    vapidKeysConfigured: boolean;
    schemaReady: boolean;
    activeReady: boolean;
    subject: string;
    missingFields: string[];
    reason: string;
  };
  nearbyHelpers: {
    schemaReady: boolean;
    missingFields: string[];
  };
  whatsapp: {
    configured: boolean;
    provider: string;
    reason: string;
  };
}

export interface User {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  phoneNumber?: string | null;
  phoneVerified?: boolean;
  phoneVerifiedAt?: string | null;
  phoneSmsConsent?: boolean;
  bio?: string | null;
  profilePhotoUrl?: string | null;
  isVerified?: boolean;
  emailVerifiedAt?: string | null;
  termsAcceptedAt?: string | null;
  nearbyHelper?: AdminUserNearbyHelperSummary | null;
  loginCount?: number;
  firstLoginAt?: string | null;
  lastLoginAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SmsProviderStatus {
  configured: boolean;
  provider: 'none' | 'twilio' | 'msg91';
  missingFields: string[];
  reason: string;
}

export interface PrivacySettings {
  locationPermissionGranted: boolean;
  shareJourneyWithContacts: boolean;
  updatedAt: string;
}

export type ContactVerificationStatus = 'UNVERIFIED' | 'PENDING' | 'VERIFIED';
export type PhoneVerificationStatus = 'PENDING_SMS_PROVIDER' | 'UNVERIFIED' | 'VERIFIED';
export type InvitationStatus =
  | 'NOT_SENT'
  | 'PENDING'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'EXPIRED'
  | 'REVOKED';

export interface TrustedContact {
  id: string;
  contactName: string;
  email: string | null;
  phoneNumber: string;
  relationship: string | null;
  verificationStatus: ContactVerificationStatus;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  phoneVerified: boolean;
  phoneVerificationStatus: PhoneVerificationStatus;
  phoneVerifiedAt?: string | null;
  smsConsent?: boolean;
  smsConsentAt?: string | null;
  invitationStatus: InvitationStatus;
  consentRespondedAt: string | null;
  canViewJourney: boolean;
  canReceiveSos: boolean;
  canViewLocation: boolean;
  isActiveTrusted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ContactStats {
  total: number;
  verified: number;
  pendingInvitations: number;
  emergencyPermitted: number;
  activeTrusted: number;
}

export interface ContactInvitationPreview {
  inviterName: string;
  contactName: string;
  relationship: string | null;
  permissions: {
    canReceiveSos: boolean;
    canViewJourney: boolean;
    canViewLocation: boolean;
  };
  expiresAt: string;
}

export type EmergencyEventStatus =
  | 'CONFIRMATION_PENDING'
  | 'CANCELLED'
  | 'ACTIVE'
  | 'NOTIFICATIONS_QUEUED'
  | 'NOTIFICATIONS_ACCEPTED'
  | 'NOTIFICATIONS_PARTIALLY_ACCEPTED'
  | 'NOTIFICATIONS_PARTIALLY_DELIVERED'
  | 'NOTIFICATIONS_DELIVERED'
  | 'NOTIFICATIONS_UNKNOWN'
  | 'NOTIFICATION_FAILURE'
  | 'RESOLVED';

export type RecipientDeliveryStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'SENDING'
  | 'ACCEPTED'
  | 'DELIVERED'
  | 'FAILED'
  | 'UNKNOWN'
  | 'ACKNOWLEDGED';

export type SmsDeliveryStatus =
  | 'NOT_APPLICABLE'
  | 'UNCONFIGURED'
  | 'PENDING'
  | 'QUEUED'
  | 'SENDING'
  | 'ACCEPTED'
  | 'SENT'
  | 'DELIVERED'
  | 'FAILED'
  | 'UNKNOWN';

export type RealtimeDeliveryStatus =
  | 'NOT_APPLICABLE'
  | 'PENDING'
  | 'QUEUED'
  | 'SENT_TO_PUSH_SERVICE'
  | 'SOCKET_DELIVERED_TO_CONNECTED_SESSION'
  | 'ACKNOWLEDGED'
  | 'FAILED'
  | 'EXPIRED';

export interface EmergencyRecipient {
  id: string;
  eventId: string;
  trustedContactId: string | null;
  contactName: string;
  relationship: string | null;
  email: string;
  phoneNumber: string | null;
  canViewLocationSnapshot: boolean;
  channel: 'EMAIL';
  smsEligible?: boolean;
  smsDeliveryStatus?: SmsDeliveryStatus;
  smsAttemptCount?: number;
  smsLastAttemptAt?: string | null;
  smsDeliveredAt?: string | null;
  smsProviderMessageId?: string | null;
  smsLastError?: string | null;
  smsStatus: SmsDeliveryStatus | 'UNAVAILABLE_NO_PROVIDER';
  realtimeDeliveryStatus?: RealtimeDeliveryStatus;
  realtimeAttemptCount?: number;
  realtimeMaxAttempts?: number;
  realtimeNextRetryAt?: string | null;
  realtimeLastAttemptAt?: string | null;
  pushSentAt?: string | null;
  socketDeliveredAt?: string | null;
  realtimeLastError?: string | null;
  expiresAt?: string | null;
  deliveryStatus: RecipientDeliveryStatus;
  attemptCount: number;
  lastAttemptAt: string | null;
  deliveredAt: string | null;
  acknowledgedAt: string | null;
  lastError: string | null;
}

export interface EmergencyAttempt {
  id: string;
  recipientId: string;
  attemptNumber: number;
  channel: 'EMAIL' | 'SMS' | 'SOCKET' | 'WEB_PUSH';
  status:
    | 'QUEUED'
    | 'SENDING'
    | 'ACCEPTED'
    | 'SENT'
    | 'SENT_TO_PUSH_SERVICE'
    | 'SOCKET_DELIVERED_TO_CONNECTED_SESSION'
    | 'DELIVERED'
    | 'ACKNOWLEDGED'
    | 'FAILED'
    | 'EXPIRED'
    | 'UNKNOWN'
    | 'UNAVAILABLE';
  providerMessageId: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface LiveSosAlert {
  eventId: string;
  recipientId: string;
  requesterName: string;
  requesterPhone: string | null;
  contactName: string;
  activatedAt: string;
  note: string | null;
  locationAllowed: boolean;
  locationLat: number | null;
  locationLng: number | null;
  locationAccuracyMeters: number | null;
  locationLabel: string | null;
  mapUrl: string | null;
  ackToken: string;
  ackUrl: string;
}

export interface SafePushSubscription {
  id: string;
  endpointHost: string;
  deviceLabel: string | null;
  isActive: boolean;
  lastSuccessAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebPushStatus {
  configured: boolean;
  publicKey: string | null;
  reason: string;
  schemaReady?: boolean;
  sosRealtimeSchemaReady?: boolean;
}

export type EmergencyLocationSharingState = 'OFF' | 'LIVE' | 'STOPPED';

export interface EmergencyEvent {
  id: string;
  status: EmergencyEventStatus;
  wantsOfficial112: boolean;
  shareLocation: boolean;
  locationSharingState?: EmergencyLocationSharingState;
  locationLat: number | null;
  locationLng: number | null;
  locationAccuracyMeters: number | null;
  locationLabel: string | null;
  locationUpdatedAt?: string | null;
  locationRevokedAt?: string | null;
  note: string | null;
  activatedAt: string;
  dispatchedAt: string | null;
  cancelledAt: string | null;
  resolvedAt: string | null;
  recipients?: EmergencyRecipient[];
  recipientSummary?: {
    total: number;
    accepted?: number;
    delivered: number;
    acknowledged: number;
    failed: number;
    unknown?: number;
    pending: number;
  };
}

export interface EligibleContact {
  id: string;
  contactName: string;
  relationship: string | null;
  email: string;
  phoneNumber: string;
  emailVerified: boolean;
  phoneVerified?: boolean;
  smsConsent?: boolean;
  invitationStatus: string;
  canReceiveSos: boolean;
  canViewLocation: boolean;
}

export interface IneligibleContact {
  id: string;
  contactName: string;
  relationship: string | null;
  email: string | null;
  emailVerified: boolean;
  invitationStatus: string;
  canReceiveSos: boolean;
  reasons: string[];
}

export interface NearbyHelperProfile {
  userId: string;
  optedIn: boolean;
  verificationStatus: HelperVerificationStatus;
  availabilityStatus: 'OFFLINE' | 'AVAILABLE' | 'BUSY';
  hasStandbyLocation: boolean;
  standbyFresh?: boolean;
  locationUpdatedAt: string | null;
  consentAcceptedAt: string | null;
  verifiedByName?: string | null;
  verifiedAt?: string | null;
  reviewNote?: string | null;
  schemaReady: boolean;
}

export interface NearbyHelpMessage {
  id: string;
  senderRole: 'OWNER' | 'HELPER';
  senderLabel: string;
  message: string;
  createdAt: string;
}

export interface NearbyHelpRequestOwnerView {
  id: string;
  eventId: string;
  status: 'SEARCHING' | 'ACCEPTED' | 'CANCELLED' | 'RESOLVED' | 'EXPIRED';
  radiusMeters: number;
  helperNotifiedCount: number;
  declinedCount?: number;
  pushAcceptedCount?: number;
  pushUnavailableCount?: number;
  pushFailedCount?: number;
  shareOwnerName: boolean;
  shareOwnerPhone: boolean;
  sharePreciseLocationAfterAccept: boolean;
  acceptedHelper: {
    userId: string;
    firstName: string;
    acceptedAt: string;
    helperNote: string | null;
  } | null;
  expiresAt: string;
  createdAt: string;
  noHelpersMessage: string | null;
  messages: NearbyHelpMessage[];
}

export interface NearbyHelpOfferHelperView {
  offerId: string;
  requestId: string;
  status: 'NOTIFIED' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'REVOKED';
  requestStatus: 'SEARCHING' | 'ACCEPTED' | 'CANCELLED' | 'RESOLVED' | 'EXPIRED';
  distanceMeters: number;
  approximateAreaLabel: string;
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  ownerDisplayName: string | null;
  ownerPhone: string | null;
  preciseLocation: {
    lat: number;
    lng: number;
    accuracyMeters: number | null;
    updatedAt: string;
  } | null;
  messages: NearbyHelpMessage[];
}

export interface EligibleContactsResponse {
  eligibleContacts: EligibleContact[];
  ineligibleContacts: IneligibleContact[];
  activeEvent: EmergencyEvent | null;
  nearbyHelpRequest?: NearbyHelpRequestOwnerView | null;
  smsProviderConfigured: boolean;
  smsProviderStatus?: SmsProviderStatus;
  emailChannelConfigured: boolean;
}

export interface CreateEmergencyEventInput {
  idempotencyKey: string;
  selectedContactIds: string[];
  wantsOfficial112: boolean;
  shareLocation: boolean;
  locationLat?: number | null;
  locationLng?: number | null;
  locationAccuracyMeters?: number | null;
  locationLabel?: string | null;
  note?: string | null;
  mode: 'CONFIRMATION_PENDING' | 'IMMEDIATE';
}

export interface EmergencyAckPreview {
  recipientId?: string;
  eventId?: string;
  requesterName: string;
  requesterPhone?: string | null;
  contactName: string;
  eventStatus: EmergencyEventStatus;
  activatedAt: string;
  resolvedAt?: string | null;
  note: string | null;
  alreadyAcknowledged: boolean;
  acknowledgedAt: string | null;
  locationSharingState?: EmergencyLocationSharingState;
  canViewLocation?: boolean;
  locationUpdatedAt?: string | null;
  locationLat?: number | null;
  locationLng?: number | null;
  locationAccuracyMeters?: number | null;
  mapUrl: string | null;
  locationLabel: string | null;
}

export type JourneyStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'PAUSED'
  | 'OVERDUE_WARNING'
  | 'ESCALATED'
  | 'COMPLETED'
  | 'CANCELLED';

export type SharingState = 'OFF' | 'LIVE' | 'PAUSED' | 'STOPPED';

export interface JourneySession {
  id: string;
  title?: string | null;
  originLabel: string | null;
  destinationLabel: string;
  notes?: string | null;
  status: JourneyStatus;
  intervalMinutes: number;
  gracePeriodMinutes?: number;
  autoEscalateOnMissedEta?: boolean;
  shareLocation?: boolean;
  sharingState?: SharingState;
  shareDestinationWithRecipients?: boolean;
  expectedDepartureAt?: string;
  startedAt: string;
  estimatedArrivalAt: string;
  nextCheckInAt: string;
  lastCheckInAt: string | null;
  escalatedAt?: string | null;
  arrivedAt?: string | null;
  endedAt: string | null;
  lastLat?: number | null;
  lastLng?: number | null;
  lastHeading?: number | null;
  lastAccuracyMeters?: number | null;
  lastLocationAt?: string | null;
  originLat?: number | null;
  originLng?: number | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
}

export interface JourneyRecipient {
  id: string;
  journeyId: string;
  trustedContactId: string | null;
  contactName: string;
  relationship: string | null;
  email: string;
  canViewLocation: boolean;
  accessStatus: 'ACTIVE' | 'REVOKED';
  lastNotifiedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface JourneyPoint {
  id: string;
  lat: number;
  lng: number;
  accuracyMeters: number | null;
  recordedAt: string;
}

export interface JourneyCheckIn {
  id: string;
  eventType: string;
  note: string | null;
  createdAt: string;
}

export interface JourneyNotification {
  id: string;
  recipientId: string | null;
  eventType: string;
  recipientEmail: string;
  status: 'ACCEPTED' | 'DELIVERED' | 'FAILED' | 'UNKNOWN';
  errorMessage: string | null;
  createdAt: string;
}

export interface EligibleJourneyContact {
  id: string;
  contactName: string;
  relationship: string | null;
  email: string;
  emailVerified: boolean;
  invitationStatus: string;
  canViewJourney: boolean;
  canViewLocation: boolean;
}

export interface IneligibleJourneyContact {
  id: string;
  contactName: string;
  relationship: string | null;
  reasons: string[];
}

export interface JourneyDetails {
  journey: JourneySession;
  recipients: JourneyRecipient[];
  checkIns: JourneyCheckIn[];
  notifications: JourneyNotification[];
  points: JourneyPoint[];
}

export interface CreateLiveJourneyInput {
  title?: string | null;
  originLabel?: string | null;
  destinationLabel: string;
  notes?: string | null;
  expectedDepartureAt?: string;
  estimatedArrivalAt: string;
  intervalMinutes: number;
  gracePeriodMinutes: number;
  autoEscalateOnMissedEta: boolean;
  shareLocation: boolean;
  shareDestinationWithRecipients: boolean;
  selectedContactIds: string[];
  mode: 'DRAFT' | 'ACTIVE';
  originLat?: number | null;
  originLng?: number | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
}

export interface RecipientJourneyView {
  journeyId: string;
  recipientId: string;
  recipientName: string;
  ownerName: string;
  title: string | null;
  originLabel: string | null;
  destinationLabel: string | null;
  originLat?: number | null;
  originLng?: number | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
  status: JourneyStatus;
  sharingState: SharingState;
  locationPermissionGrantedToRecipient: boolean;
  startedAt: string;
  estimatedArrivalAt: string;
  lastCheckInAt: string | null;
  arrivedAt: string | null;
  endedAt: string | null;
  location: {
    lat: number;
    lng: number;
    heading?: number | null;
    accuracyMeters: number | null;
    updatedAt: string | null;
    stale: boolean;
  } | null;
  points: JourneyPoint[];
  checkIns: JourneyCheckIn[];
}

export type SafetyReportCategory =
  | 'STREETLIGHT'
  | 'BUS_STOP'
  | 'PATHWAY'
  | 'ISOLATED_STRETCH'
  | 'PUBLIC_TRANSIT'
  | 'CROWDED_HUB';

export type SafetyModerationStatus =
  | 'PENDING_REVIEW'
  | 'UNDER_REVIEW'
  | 'VERIFIED_FINDING'
  | 'RESOLVED_BY_CIVIC'
  | 'DISMISSED';

export interface PublicSafetyReport {
  id: string;
  category: SafetyReportCategory;
  title: string;
  description: string;
  areaLabel: string;
  lat: number;
  lng: number;
  moderationStatus: SafetyModerationStatus;
  isReviewed: boolean;
  safetyGuidance: string;
  reportedAt: string;
  updatedAt: string;
  isOwner?: boolean;
}

export interface SafetyMapReportsResponse {
  reports: PublicSafetyReport[];
  summary: {
    total: number;
    communityConcerns: number;
    moderatorReviewed: number;
  };
  disclaimer: string;
}

export interface GeocodeResult {
  placeId: string;
  displayName: string;
  lat: number;
  lng: number;
  type: string;
}

export type OsmSafetyFacilityKind =
  | 'BUS_STOP'
  | 'POLICE'
  | 'HOSPITAL'
  | 'PHARMACY'
  | 'TOILET'
  | 'TRANSIT_RAIL'
  | 'PETROL'
  | 'PUBLIC_BUILDING';

export interface OsmSafetyFacility {
  id: string;
  kind: OsmSafetyFacilityKind;
  subType?: string;
  name: string;
  address?: string | null;
  openingHours?: string | null;
  operator?: string | null;
  lat: number;
  lng: number;
  distanceMeters?: number;
  source: string;
}

export interface SafeExitRouteResult {
  provider: string;
  distanceMeters: number;
  durationSeconds: number;
  coordinates: [number, number][];
  disclaimer: string;
}

export type ActivityCategory =
  | 'ACCOUNT'
  | 'JOURNEY'
  | 'EMERGENCY'
  | 'PRIVACY'
  | 'CONTACT'
  | 'REPORT';

export interface ActivityLogEntry {
  id: string;
  category: ActivityCategory;
  title: string;
  detail: string | null;
  createdAt: string;
}

export interface WorkspaceCapabilities {
  emergencyDispatchImplemented: boolean;
  liveGpsImplemented: boolean;
  communityReportingImplemented: boolean;
  contactEmailOtpImplemented: boolean;
  smsProviderConfigured: boolean;
}

export interface WorkspaceOverview {
  user: User;
  privacy: PrivacySettings;
  contacts: TrustedContact[];
  contactStats: ContactStats;
  activeJourney: JourneySession | null;
  journeyHistory: JourneySession[];
  activityLogs: ActivityLogEntry[];
  safetyReportsCount: number;
  capabilities: WorkspaceCapabilities;
}

export interface CreateTrustedContactInput {
  contactName: string;
  email: string;
  phoneNumber: string;
  relationship?: string | null;
  canViewJourney?: boolean;
  canReceiveSos?: boolean;
  canViewLocation?: boolean;
}

export interface UpdateTrustedContactInput {
  contactName?: string;
  email?: string;
  phoneNumber?: string;
  relationship?: string | null;
  canViewJourney?: boolean;
  canReceiveSos?: boolean;
  canViewLocation?: boolean;
}

export interface StartJourneyInput {
  originLabel?: string | null;
  destinationLabel: string;
  intervalMinutes: number;
  estimatedDurationMinutes: number;
}

export interface AuthSuccessResponse {
  status: 'ok';
  message: string;
  user: User;
}

export type EmailProviderType = 'smtp' | 'brevo';

export interface RegisterSuccessResponse {
  status: 'ok';
  message: string;
  requiresVerification: boolean;
  email: string;
  provider?: EmailProviderType;
  providerAccepted?: boolean;
  smtpAccepted?: boolean;
  emailDeliveryFailed?: boolean;
  emailDeliveryError?: string;
  errorCode?: string;
  retryAfter?: number;
}

export interface AuthErrorResponse {
  status: 'error';
  error: string;
  requiresVerification?: boolean;
  email?: string;
  code?: string;
  errorCode?: string;
  attemptsRemaining?: number;
  retryAfter?: number;
  cooldownRemaining?: number;
  details?: { field: string; message: string }[];
}

export interface AuthMeResponse {
  status: 'ok';
  user: User;
}

export interface UpdateProfileInput {
  fullName?: string;
  phoneNumber?: string | null;
  bio?: string | null;
}

export interface ProfileResponse {
  status: 'ok';
  message?: string;
  user: User;
}

export interface AdminPagination {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface AdminUsersResponse {
  status: 'ok';
  users: User[];
  total: number;
  pagination: AdminPagination;
}

export interface AdminUserQuery {
  page?: number;
  limit?: number;
  search?: string;
  role?: string;
}

export type LoginResult =
  | { success: true; user: User }
  | { success: false; requiresVerification: true; email: string; error: string; cooldownRemaining?: number }
  | { success: false; requiresVerification?: false; error: string };

export type RegisterResult =
  | {
      success: true;
      requiresVerification: true;
      email: string;
      message: string;
      provider?: EmailProviderType;
      providerAccepted?: boolean;
      smtpAccepted?: boolean;
      emailDeliveryFailed?: boolean;
      emailDeliveryError?: string;
      retryAfter?: number;
    }
  | { success: false; error: string };

export type VerifyOtpResult =
  | { success: true; user: User; message: string }
  | { success: false; error: string; code?: string; attemptsRemaining?: number };

export type ResendOtpResult =
  | {
      success: true;
      message: string;
      provider?: EmailProviderType;
      providerAccepted?: boolean;
      smtpAccepted?: boolean;
      retryAfter?: number;
    }
  | { success: false; error: string; errorCode?: string; retryAfter?: number };

export type ForgotPasswordResult =
  | { success: true; message: string; retryAfter?: number }
  | { success: false; error: string };

export type ResetPasswordResult =
  | { success: true; message: string }
  | { success: false; error: string; code?: string };

export type ProfileResult =
  | { success: true; user: User; message?: string }
  | { success: false; error: string };

export type AdminUsersResult =
  | { success: true; users: User[]; total: number; pagination: AdminPagination }
  | { success: false; error: string };

export type UpdateUserRoleResult =
  | { success: true; user: User; message: string }
  | { success: false; error: string };

export type WorkspaceResult<T> =
  | { success: true; data: T; message?: string }
  | { success: false; error: string };

export interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (email: string, password: string) => Promise<LoginResult>;
  register: (
    fullName: string,
    email: string,
    password: string,
    acceptedTerms: boolean
  ) => Promise<RegisterResult>;
  verifyOtp: (email: string, otp: string) => Promise<VerifyOtpResult>;
  resendOtp: (email: string) => Promise<ResendOtpResult>;
  updateProfile: (data: UpdateProfileInput) => Promise<ProfileResult>;
  uploadPhoto: (file: File) => Promise<ProfileResult>;
  deletePhoto: () => Promise<ProfileResult>;
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
}

import React, { useState, useRef, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Camera,
  KeyRound,
  PhoneCall,
  Trash2,
  Edit3,
  Save,
  ArrowLeft,
  Loader2,
  Maximize2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { RoleBadge } from '../components/common/RoleBadge';
import { WorkspaceNav } from '../components/layout/WorkspaceNav';
import { PushNotificationCard } from '../components/safety/PushNotificationCard';
import { ProfilePhotoLightbox } from '../components/ui/ProfilePhotoLightbox';
import {
  deleteProfilePhoneApi,
  getMySafetyReportsApi,
  getTrustedContactsApi,
  sendProfilePhoneOtpApi,
  updateProfilePhoneConsentApi,
  verifyProfilePhoneOtpApi,
} from '../services/api';
import type { PublicSafetyReport, SmsProviderStatus } from '../types/auth';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  FormLabel,
  Input,
  Modal,
  Notification,
  StatusBadge,
} from '../components/ui';
import { formatIndianDate, getInitials } from '../utils/formatters';

export const ProfilePage: React.FC = () => {
  useDocumentTitle('Profile');
  const { user, updateProfile, uploadPhoto, deletePhoto, refreshUser } = useAuth();

  const [isEditing, setIsEditing] = useState(false);
  const [fullName, setFullName] = useState(user?.fullName || '');
  const [phoneNumber, setPhoneNumber] = useState(user?.phoneNumber || '');
  const [bio, setBio] = useState(user?.bio || '');

  const [isSaving, setIsSaving] = useState(false);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [isDeletingPhoto, setIsDeletingPhoto] = useState(false);
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);

  const [smsStatus, setSmsStatus] = useState<SmsProviderStatus | null>(null);
  const [myReports, setMyReports] = useState<Array<PublicSafetyReport & { contributesToHeatmap: boolean }>>([]);
  const [isPhoneOtpOpen, setIsPhoneOtpOpen] = useState(false);
  const [phoneOtpConsent, setPhoneOtpConsent] = useState(false);
  const [phoneOtpCode, setPhoneOtpCode] = useState('');
  const [phoneOtpError, setPhoneOtpError] = useState<string | null>(null);
  const [phoneOtpSuccess, setPhoneOtpSuccess] = useState<string | null>(null);
  const [phoneOtpCooldown, setPhoneOtpCooldown] = useState(0);
  const [phoneOtpChallengeActive, setPhoneOtpChallengeActive] = useState(false);
  const [phoneOtpExpired, setPhoneOtpExpired] = useState(false);
  const [phoneOtpLockoutActive, setPhoneOtpLockoutActive] = useState(false);
  const [phoneOtpAttemptsRemaining, setPhoneOtpAttemptsRemaining] = useState<number | null>(null);
  const [isSendingPhoneOtp, setIsSendingPhoneOtp] = useState(false);
  const [isVerifyingPhoneOtp, setIsVerifyingPhoneOtp] = useState(false);
  const [isUpdatingPhoneConsent, setIsUpdatingPhoneConsent] = useState(false);
  const [isRemovingPhone, setIsRemovingPhone] = useState(false);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [isPhotoLightboxOpen, setIsPhotoLightboxOpen] = useState(false);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (user && !isEditing) {
      setFullName(user.fullName || '');
      setPhoneNumber(user.phoneNumber || '');
      setBio(user.bio || '');
    }
  }, [user, isEditing]);

  useEffect(() => {
    void getTrustedContactsApi().then((res) => {
      if (res.success && res.smsProviderStatus) {
        setSmsStatus(res.smsProviderStatus);
      }
    });
    void getMySafetyReportsApi().then((r) => {
      if (r.success) setMyReports(r.data);
    });
  }, []);

  useEffect(() => {
    if (phoneOtpCooldown <= 0) {
      if (phoneOtpLockoutActive) setPhoneOtpLockoutActive(false);
      return;
    }
    const t = setInterval(
      () =>
        setPhoneOtpCooldown((prev) => {
          if (prev <= 1) {
            setPhoneOtpLockoutActive(false);
            return 0;
          }
          return prev - 1;
        }),
      1000
    );
    return () => clearInterval(t);
  }, [phoneOtpCooldown, phoneOtpLockoutActive]);

  const handleStartEdit = () => {
    setFullName(user?.fullName || '');
    setPhoneNumber(user?.phoneNumber || '');
    setBio(user?.bio || '');
    setErrorMessage(null);
    setSuccessMessage(null);
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setFullName(user?.fullName || '');
    setPhoneNumber(user?.phoneNumber || '');
    setBio(user?.bio || '');
    setErrorMessage(null);
    setIsEditing(false);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const trimmedName = fullName.trim();
    if (!trimmedName || trimmedName.length < 2) {
      setErrorMessage('Full name must be at least 2 characters.');
      return;
    }
    if (trimmedName.length > 100) {
      setErrorMessage('Full name cannot exceed 100 characters.');
      return;
    }

    let normalizedPhone: string | null = null;
    const rawPhone = phoneNumber.trim().replace(/[\s\-().]/g, '');
    if (rawPhone) {
      normalizedPhone = /^[6-9]\d{9}$/.test(rawPhone) ? `+91${rawPhone}` : rawPhone;
      if (!/^\+[1-9]\d{7,14}$/.test(normalizedPhone)) {
        setErrorMessage('Enter a valid mobile number with country code (e.g. +919876543210).');
        return;
      }
      if (normalizedPhone.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(normalizedPhone)) {
        setErrorMessage('Indian mobile numbers (+91) must have 10 digits starting with 6, 7, 8, or 9.');
        return;
      }
    }

    const trimmedBio = bio.trim();
    if (trimmedBio.length > 500) {
      setErrorMessage('Notes cannot exceed 500 characters.');
      return;
    }

    setIsSaving(true);
    const result = await updateProfile({
      fullName: trimmedName,
      phoneNumber: normalizedPhone,
      bio: trimmedBio || null,
    });
    setIsSaving(false);

    if (result.success) {
      setSuccessMessage('Profile updated.');
      setIsEditing(false);
    } else {
      setErrorMessage(result.error);
    }
  };

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      setErrorMessage('Only JPEG, PNG, and WebP images are supported.');
      return;
    }

    if (file.size > 1 * 1024 * 1024) {
      setErrorMessage('Image size must be 1 MB or smaller.');
      return;
    }

    const previewUrl = URL.createObjectURL(file);
    setPhotoPreview(previewUrl);
    setErrorMessage(null);
    setSuccessMessage(null);
    setIsUploadingPhoto(true);

    const result = await uploadPhoto(file);
    setIsUploadingPhoto(false);
    URL.revokeObjectURL(previewUrl);
    setPhotoPreview(null);

    if (result.success) {
      setSuccessMessage('Profile photo updated.');
    } else {
      setErrorMessage(result.error);
    }
  };

  const handleConfirmDeletePhoto = async () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setIsDeletingPhoto(true);
    const result = await deletePhoto();
    setIsDeletingPhoto(false);
    setIsDeleteConfirmOpen(false);

    if (result.success) {
      setSuccessMessage('Profile photo removed.');
    } else {
      setErrorMessage(result.error);
    }
  };

  const handleOpenPhoneOtp = () => {
    setPhoneOtpConsent(false);
    setPhoneOtpCode('');
    setPhoneOtpError(null);
    setPhoneOtpSuccess(null);
    setPhoneOtpChallengeActive(false);
    setPhoneOtpExpired(false);
    setPhoneOtpLockoutActive(false);
    setPhoneOtpAttemptsRemaining(null);
    setPhoneOtpCooldown(0);
    setIsPhoneOtpOpen(true);
  };

  const handleSendPhoneOtp = async () => {
    if (isSendingPhoneOtp || phoneOtpCooldown > 0) return;
    if (!phoneOtpConsent) {
      setPhoneOtpError('Please confirm explicit SMS verification consent first.');
      return;
    }
    setIsSendingPhoneOtp(true);
    setPhoneOtpError(null);
    setPhoneOtpSuccess(null);
    setPhoneOtpExpired(false);
    const res = await sendProfilePhoneOtpApi();
    setIsSendingPhoneOtp(false);
    if (res.success) {
      setPhoneOtpChallengeActive(true);
      setPhoneOtpLockoutActive(false);
      setPhoneOtpAttemptsRemaining(res.data.maxAttempts ?? 5);
      setPhoneOtpCode('');
      setPhoneOtpSuccess(res.message || 'Verification OTP sent to your mobile number.');
      setPhoneOtpCooldown(res.data.cooldownSeconds ?? 60);
    } else {
      if (typeof res.meta?.retryAfterSeconds === 'number' && res.meta.retryAfterSeconds > 0) {
        setPhoneOtpCooldown(res.meta.retryAfterSeconds);
        if (res.meta.code === 'OTP_LOCKED') setPhoneOtpLockoutActive(true);
      }
      setPhoneOtpError(res.error);
    }
  };

  const handleVerifyPhoneOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isVerifyingPhoneOtp) return;
    if (!phoneOtpChallengeActive && phoneOtpCode.trim().length === 0) {
      setPhoneOtpError('Click "Send SMS OTP" first to request a verification code.');
      return;
    }
    const code = phoneOtpCode.trim();
    if (!/^\d{6}$/.test(code)) {
      setPhoneOtpError('Enter the 6-digit SMS OTP.');
      return;
    }
    setIsVerifyingPhoneOtp(true);
    setPhoneOtpError(null);
    const res = await verifyProfilePhoneOtpApi(code);
    setIsVerifyingPhoneOtp(false);
    if (res.success) {
      await refreshUser();
      setIsPhoneOtpOpen(false);
      setSuccessMessage('Mobile number verified via SMS OTP.');
    } else {
      const codeTag = res.meta?.code;
      if (codeTag === 'OTP_EXPIRED') {
        setPhoneOtpExpired(true);
        setPhoneOtpAttemptsRemaining(0);
      } else if (codeTag === 'OTP_ATTEMPTS_EXHAUSTED') {
        setPhoneOtpLockoutActive(true);
        setPhoneOtpAttemptsRemaining(0);
        if (typeof res.meta?.retryAfterSeconds === 'number' && res.meta.retryAfterSeconds > 0) {
          setPhoneOtpCooldown(res.meta.retryAfterSeconds);
        }
      } else if (typeof res.meta?.attemptsRemaining === 'number') {
        setPhoneOtpAttemptsRemaining(res.meta.attemptsRemaining);
      }
      setPhoneOtpError(res.error);
    }
  };

  const handleToggleUserSmsConsent = async () => {
    if (!user || isUpdatingPhoneConsent) return;
    setIsUpdatingPhoneConsent(true);
    const res = await updateProfilePhoneConsentApi(!user.phoneSmsConsent);
    setIsUpdatingPhoneConsent(false);
    if (res.success) {
      await refreshUser();
      setSuccessMessage('Mobile SMS consent preference updated.');
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleRemovePhoneNumber = async () => {
    if (isRemovingPhone) return;
    setIsRemovingPhone(true);
    const res = await deleteProfilePhoneApi();
    setIsRemovingPhone(false);
    if (res.success) {
      await refreshUser();
      setPhoneNumber('');
      setSuccessMessage('Mobile number removed and verification cleared.');
    } else {
      setErrorMessage(res.error);
    }
  };

  const avatarSrc = photoPreview || user?.profilePhotoUrl || null;
  const canPreviewAvatar = Boolean(avatarSrc && failedAvatarUrl !== avatarSrc);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      <WorkspaceNav />
      <div className="max-w-3xl space-y-6">
      <div className="flex items-center justify-between">
        <Link
          to="/dashboard"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5E6866] hover:text-[#116B68]"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Dashboard</span>
        </Link>
        <RoleBadge role={user?.role} size="sm" />
      </div>

      {errorMessage && (
        <Notification
          tone="error"
          message={errorMessage}
          onDismiss={() => setErrorMessage(null)}
        />
      )}

      {successMessage && (
        <Notification
          tone="success"
          message={successMessage}
          onDismiss={() => setSuccessMessage(null)}
        />
      )}

      {/* Photo & Header */}
      <Card padding="md" className="flex flex-col sm:flex-row items-center sm:items-start gap-6">
        <div className="flex flex-col items-center gap-2.5 flex-shrink-0">
          <div className="relative w-24 h-24 rounded-full overflow-hidden bg-[#E8F0EB] text-[#116B68] flex items-center justify-center font-semibold text-2xl border border-[#CDE0D5]">
            {canPreviewAvatar && avatarSrc ? (
              <button
                type="button"
                onClick={() => setIsPhotoLightboxOpen(true)}
                aria-label="Open full profile photo"
                title="Click to enlarge profile photo"
                className="group relative w-full h-full cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#116B68]"
              >
                <img
                  src={avatarSrc}
                  alt={user?.fullName || 'Profile'}
                  onError={() => setFailedAvatarUrl(avatarSrc)}
                  className="w-full h-full object-cover transition-transform duration-150 group-hover:scale-105"
                />
                <span className="absolute inset-0 bg-black/0 group-hover:bg-black/25 flex items-center justify-center transition-colors">
                  <Maximize2 className="w-4 h-4 text-white opacity-0 group-hover:opacity-100" />
                </span>
              </button>
            ) : (
              <span>{getInitials(user?.fullName)}</span>
            )}
            {(isUploadingPhoto || isDeletingPhoto) && (
              <div className="absolute inset-0 bg-[#242B2A]/55 flex items-center justify-center text-white">
                <Loader2 className="w-5 h-5 animate-spin" />
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <input
              type="file"
              ref={fileInputRef}
              onChange={handlePhotoSelect}
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              id="profile-photo-input"
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploadingPhoto || isDeletingPhoto}
            >
              <Camera className="w-3.5 h-3.5" />
              <span>Change Photo</span>
            </Button>

            {user?.profilePhotoUrl && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setIsDeleteConfirmOpen(true)}
                disabled={isUploadingPhoto || isDeletingPhoto}
                className="border-[#F5C2C2] bg-[#FDF2F2] text-[#B91C1C] hover:bg-[#FCE5E5]"
                title="Remove photo"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove</span>
              </Button>
            )}
          </div>
          <span className="text-[11px] text-[#5E6866]">JPG, PNG, WebP (max 1 MB)</span>
        </div>

        <div className="flex-1 w-full text-center sm:text-left space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-[#242B2A]">{user?.fullName}</h1>
              <p className="text-sm text-[#5E6866]">{user?.email}</p>
            </div>

            {!isEditing && (
              <Button size="sm" variant="primary" onClick={handleStartEdit}>
                <Edit3 className="w-3.5 h-3.5" />
                <span>Edit Profile</span>
              </Button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1 text-xs text-[#5E6866]">
            <StatusBadge
              tone="success"
              size="sm"
              icon={<CheckCircle2 className="w-3 h-3" />}
            >
              Verified
            </StatusBadge>
            <span>Joined {formatIndianDate(user?.createdAt)}</span>
          </div>
        </div>
      </Card>

      {/* Account Form */}
      <Card padding="md">
        <CardHeader>
          <CardTitle>Account Details</CardTitle>
        </CardHeader>

        <form onSubmit={handleSaveProfile} className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            {isEditing ? (
              <Input
                id="fullName"
                type="text"
                label="Full Name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
                maxLength={100}
              />
            ) : (
              <div>
                <FormLabel>Full Name</FormLabel>
                <div className="px-3 py-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] text-sm text-[#242B2A]">
                  {user?.fullName}
                </div>
              </div>
            )}

            <div>
              <FormLabel>Email Address (read-only)</FormLabel>
              <div className="px-3 py-2.5 rounded-lg bg-[#EFECE4] border border-[#E5E0D5] text-sm text-[#5E6866] truncate">
                {user?.email}
              </div>
            </div>

            {isEditing ? (
              <Input
                id="phoneNumber"
                type="tel"
                label="Mobile Number (E.164 e.g. +919876543210)"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                maxLength={16}
                placeholder="+919876543210"
              />
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <FormLabel className="mb-0">Mobile Number</FormLabel>
                  {user?.phoneNumber && (
                    <StatusBadge tone={user.phoneVerified ? 'success' : 'warning'} size="sm">
                      {user.phoneVerified ? 'Mobile Verified' : 'Mobile Unverified'}
                    </StatusBadge>
                  )}
                </div>
                <div className="px-3 py-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] text-sm text-[#242B2A] flex items-center justify-between gap-2 flex-wrap">
                  <span>{user?.phoneNumber || <span className="text-[#5E6866]">Not set</span>}</span>
                  {user?.phoneNumber && (
                    <div className="flex items-center gap-1.5">
                      {!user.phoneVerified && (
                        <Button size="sm" variant="outline" onClick={handleOpenPhoneOtp}>
                          <KeyRound className="w-3 h-3 mr-1" />
                          <span>Verify OTP</span>
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isRemovingPhone}
                        onClick={() => void handleRemovePhoneNumber()}
                      >
                        Remove
                      </Button>
                    </div>
                  )}
                </div>
                {user?.phoneNumber && user.phoneVerified && (
                  <label className="flex items-center gap-2 text-xs text-[#5E6866] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(user.phoneSmsConsent)}
                      disabled={isUpdatingPhoneConsent}
                      onChange={() => void handleToggleUserSmsConsent()}
                      className="h-3.5 w-3.5 rounded border-[#CBD5E1] text-[#116B68]"
                    />
                    <span>Consent to receive SMS verification / safety notifications</span>
                  </label>
                )}
              </div>
            )}

            <div>
              <FormLabel>Role</FormLabel>
              <div className="px-3 py-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] flex items-center">
                <RoleBadge role={user?.role} size="sm" />
              </div>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <FormLabel htmlFor="bio" className="mb-0">
                Bio / Notes
              </FormLabel>
              {isEditing && <span className="text-xs text-[#5E6866]">{bio.length} / 500</span>}
            </div>
            {isEditing ? (
              <textarea
                id="bio"
                rows={3}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                maxLength={500}
                placeholder="Optional note or safety preferences"
                className="w-full px-3 py-2 rounded-lg border border-[#E5E0D5] text-sm text-[#242B2A] focus:outline-none focus:ring-2 focus:ring-[#116B68]/20 focus:border-[#116B68]"
              />
            ) : (
              <div className="px-3 py-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] text-sm text-[#242B2A] min-h-[4.5rem]">
                {user?.bio || <span className="text-[#5E6866]">No notes added.</span>}
              </div>
            )}
          </div>

          {isEditing && (
            <div className="flex flex-col-reverse sm:flex-row items-center justify-end gap-2.5 pt-4 border-t border-[#EFECE4]">
              <Button
                variant="outline"
                onClick={handleCancelEdit}
                disabled={isSaving}
                className="w-full sm:w-auto"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                isLoading={isSaving}
                loadingText="Saving..."
                className="w-full sm:w-auto"
              >
                <Save className="w-4 h-4" />
                <span>Save Changes</span>
              </Button>
            </div>
          )}
        </form>
      </Card>

      <PushNotificationCard />

      <ConfirmDialog
        isOpen={isDeleteConfirmOpen}
        onCancel={() => setIsDeleteConfirmOpen(false)}
        onConfirm={handleConfirmDeletePhoto}
        title="Remove Profile Photo"
        description="Your uploaded profile photo will be permanently deleted from the server."
        confirmLabel="Remove Photo"
        confirmVariant="emergency"
        isConfirming={isDeletingPhoto}
      />

      <Modal
        isOpen={isPhoneOtpOpen}
        onClose={() => setIsPhoneOtpOpen(false)}
        title="Verify Your Mobile Number"
        subtitle={user?.phoneNumber || ''}
      >
        <form onSubmit={handleVerifyPhoneOtp} className="space-y-4">
          {!smsStatus?.configured && (
            <Notification
              tone="warning"
              title="Mobile SMS Temporarily Unavailable"
              message="Mobile SMS verification is currently unavailable on the server. Verified email alerts remain active."
            />
          )}

          <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={phoneOtpConsent}
              onChange={(e) => setPhoneOtpConsent(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
            />
            <span>
              I consent to verify my mobile number ({user?.phoneNumber}) via 6-digit SMS OTP.
            </span>
          </label>

          {phoneOtpSuccess && <Notification tone="success" message={phoneOtpSuccess} />}
          {phoneOtpError && <Notification tone="error" message={phoneOtpError} />}

          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSendingPhoneOtp || phoneOtpCooldown > 0}
              isLoading={isSendingPhoneOtp}
              loadingText="Sending OTP..."
              onClick={() => void handleSendPhoneOtp()}
            >
              <PhoneCall className="w-3.5 h-3.5 mr-1.5" />
              <span>
                {phoneOtpCooldown > 0
                  ? phoneOtpLockoutActive
                    ? `Retry in ${phoneOtpCooldown}s`
                    : `Resend OTP in ${phoneOtpCooldown}s`
                  : phoneOtpChallengeActive || phoneOtpExpired
                    ? 'Resend SMS OTP'
                    : 'Send SMS OTP'}
              </span>
            </Button>
            <span className="text-[11px] text-[#5E6866]">
              {phoneOtpAttemptsRemaining !== null
                ? `${phoneOtpAttemptsRemaining} attempt${
                    phoneOtpAttemptsRemaining === 1 ? '' : 's'
                  } remaining`
                : 'Max 5 attempts'}
            </span>
          </div>

          <Input
            id="profilePhoneOtp"
            type="text"
            inputMode="numeric"
            maxLength={6}
            label="6-Digit SMS Code"
            value={phoneOtpCode}
            onChange={(e) => {
              setPhoneOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6));
              if (phoneOtpError) setPhoneOtpError(null);
            }}
            placeholder="Enter 6-digit OTP"
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIsPhoneOtpOpen(false)}>
              Close
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={isVerifyingPhoneOtp || phoneOtpLockoutActive || phoneOtpExpired}
              isLoading={isVerifyingPhoneOtp}
              loadingText="Verifying..."
            >
              Verify Mobile
            </Button>
          </div>
        </form>
      </Modal>

      <Card padding="lg" className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#123C38]">My Concern Reports</h2>
            <p className="text-xs text-[#5E6866]">
              Your submitted community safety reports and their current moderation status.
            </p>
          </div>
          <Link to="/safety-map" className="text-xs font-semibold text-[#116B68] hover:underline">
            Open Safety Map
          </Link>
        </div>
        {myReports.length === 0 ? (
          <p className="text-xs text-[#5E6866]">You have not submitted any community concern reports yet.</p>
        ) : (
          <div className="space-y-2">
            {myReports.map((rep) => (
              <div
                key={rep.id}
                className="p-3 rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div>
                  <div className="font-semibold text-[#123C38]">{rep.title}</div>
                  <div className="text-[#5E6866]">
                    {rep.areaLabel} · {new Date(rep.reportedAt).toLocaleString('en-IN')}
                  </div>
                  {rep.safetyGuidance && (
                    <div className="text-[11px] text-[#5E6866] mt-1">{rep.safetyGuidance}</div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded-full bg-white border border-[#E5E0D5] font-semibold text-[#123C38]">
                    {rep.moderationStatus}
                  </span>
                  {rep.contributesToHeatmap && (
                    <span className="px-2 py-0.5 rounded-full bg-[#E8F0EB] text-[#116B68] font-semibold">
                      In Heatmap
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <ProfilePhotoLightbox
        isOpen={isPhotoLightboxOpen}
        imageUrl={canPreviewAvatar ? avatarSrc : null}
        alt={user?.fullName || 'Profile photo'}
        caption={`${user?.fullName || 'Your'} Profile Photo`}
        onClose={() => setIsPhotoLightboxOpen(false)}
      />
      </div>
    </div>
  );
};

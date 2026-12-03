import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Edit3,
  KeyRound,
  Mail,
  PhoneCall,
  Plus,
  Send,
  ShieldAlert,
  Trash2,
  Users,
} from 'lucide-react';
import {
  createTrustedContactApi,
  deleteTrustedContactApi,
  getTrustedContactsApi,
  sendContactInvitationApi,
  sendContactOtpApi,
  sendContactPhoneOtpApi,
  updateContactSmsConsentApi,
  updateTrustedContactApi,
  verifyContactOtpApi,
  verifyContactPhoneOtpApi,
} from '../services/api';
import type { SmsProviderStatus, TrustedContact } from '../types/auth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { WorkspaceNav } from '../components/layout/WorkspaceNav';
import { PushNotificationCard } from '../components/safety/PushNotificationCard';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  EmptyState,
  Input,
  LoadingState,
  Modal,
  Notification,
  StatusBadge,
} from '../components/ui';

function invitationTone(status: TrustedContact['invitationStatus']) {
  if (status === 'ACCEPTED') return 'success' as const;
  if (status === 'PENDING') return 'warning' as const;
  if (status === 'DECLINED' || status === 'EXPIRED' || status === 'REVOKED') return 'emergency' as const;
  return 'neutral' as const;
}

export const TrustedContactsPage: React.FC = () => {
  useDocumentTitle('Trusted Contacts');

  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [smsStatus, setSmsStatus] = useState<SmsProviderStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Add / Edit Contact Modal
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingContact, setEditingContact] = useState<TrustedContact | null>(null);
  const [contactName, setContactName] = useState('');
  const [email, setEmail] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [relationship, setRelationship] = useState('');
  const [canReceiveSos, setCanReceiveSos] = useState(true);
  const [canViewJourney, setCanViewJourney] = useState(true);
  const [canViewLocation, setCanViewLocation] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Contact Email OTP Verification Modal
  const [otpTarget, setOtpTarget] = useState<TrustedContact | null>(null);
  const [otpInput, setOtpInput] = useState('');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpSuccess, setOtpSuccess] = useState<string | null>(null);
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [isSendingOtp, setIsSendingOtp] = useState(false);
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);

  // Card action loading states
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [invitingId, setInvitingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TrustedContact | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Contact Mobile OTP Verification Modal
  const [phoneOtpTarget, setPhoneOtpTarget] = useState<TrustedContact | null>(null);
  const [phoneOtpNumberInput, setPhoneOtpNumberInput] = useState('');
  const [isEditingPhoneInModal, setIsEditingPhoneInModal] = useState(false);
  const [phoneOtpConsent, setPhoneOtpConsent] = useState(false);
  const [phoneOtpInput, setPhoneOtpInput] = useState('');
  const [phoneOtpError, setPhoneOtpError] = useState<string | null>(null);
  const [phoneOtpSuccess, setPhoneOtpSuccess] = useState<string | null>(null);
  const [phoneOtpMaskedPhone, setPhoneOtpMaskedPhone] = useState<string | null>(null);
  const [phoneOtpChallengeActive, setPhoneOtpChallengeActive] = useState(false);
  const [phoneOtpExpired, setPhoneOtpExpired] = useState(false);
  const [phoneOtpLockoutActive, setPhoneOtpLockoutActive] = useState(false);
  const [phoneOtpAttemptsRemaining, setPhoneOtpAttemptsRemaining] = useState<number | null>(null);
  const [phoneOtpCooldown, setPhoneOtpCooldown] = useState(0);
  const [phoneOtpVerifiedDone, setPhoneOtpVerifiedDone] = useState(false);
  const [isSendingPhoneOtp, setIsSendingPhoneOtp] = useState(false);
  const [isVerifyingPhoneOtp, setIsVerifyingPhoneOtp] = useState(false);

  const loadContacts = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    const res = await getTrustedContactsApi();
    setIsLoading(false);

    if (res.success) {
      setContacts(res.data);
      setSmsStatus(res.smsProviderStatus ?? null);
    } else {
      setErrorMessage(res.error);
    }
  }, []);

  useEffect(() => {
    void loadContacts();
  }, [loadContacts]);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const t = setInterval(() => setOtpCooldown((prev) => (prev > 0 ? prev - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, [otpCooldown]);

  useEffect(() => {
    if (phoneOtpCooldown <= 0) {
      if (phoneOtpLockoutActive) {
        setPhoneOtpLockoutActive(false);
      }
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

  const openAddModal = () => {
    setEditingContact(null);
    setContactName('');
    setEmail('');
    setPhoneNumber('');
    setRelationship('');
    setCanReceiveSos(true);
    setCanViewJourney(true);
    setCanViewLocation(false);
    setErrorMessage(null);
    setIsFormOpen(true);
  };

  const openEditModal = (contact: TrustedContact) => {
    setEditingContact(contact);
    setContactName(contact.contactName);
    setEmail(contact.email || '');
    setPhoneNumber(contact.phoneNumber);
    setRelationship(contact.relationship || '');
    setCanReceiveSos(contact.canReceiveSos);
    setCanViewJourney(contact.canViewJourney);
    setCanViewLocation(contact.canViewLocation);
    setErrorMessage(null);
    setIsFormOpen(true);
  };

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    const trimmedName = contactName.trim();
    const trimmedEmail = email.trim().toLowerCase();
    const strippedPhone = phoneNumber.trim().replace(/[\s\-().]/g, '');
    const cleanedPhone = /^[6-9]\d{9}$/.test(strippedPhone) ? `+91${strippedPhone}` : strippedPhone;

    if (trimmedName.length < 2) {
      setErrorMessage('Full name must be at least 2 characters.');
      return;
    }
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setErrorMessage('Enter a valid email address for contact verification.');
      return;
    }
    if (!/^\+[1-9]\d{7,14}$/.test(cleanedPhone)) {
      setErrorMessage('Enter a valid phone number with country code (e.g. +919876543210).');
      return;
    }
    if (cleanedPhone.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(cleanedPhone)) {
      setErrorMessage('Indian mobile numbers (+91) must have 10 digits starting with 6, 7, 8, or 9.');
      return;
    }

    setIsSaving(true);
    if (editingContact) {
      const res = await updateTrustedContactApi(editingContact.id, {
        contactName: trimmedName,
        email: trimmedEmail,
        phoneNumber: cleanedPhone,
        relationship: relationship.trim() || null,
        canReceiveSos,
        canViewJourney,
        canViewLocation,
      });
      setIsSaving(false);

      if (res.success) {
        setContacts((prev) => prev.map((c) => (c.id === res.data.id ? res.data : c)));
        setIsFormOpen(false);
        setSuccessMessage(res.message || 'Contact details updated.');
      } else {
        setErrorMessage(res.error);
      }
    } else {
      const res = await createTrustedContactApi({
        contactName: trimmedName,
        email: trimmedEmail,
        phoneNumber: cleanedPhone,
        relationship: relationship.trim() || null,
        canReceiveSos,
        canViewJourney,
        canViewLocation,
      });
      setIsSaving(false);

      if (res.success) {
        setContacts((prev) => [res.data, ...prev]);
        setIsFormOpen(false);
        setSuccessMessage(
          res.message || 'Trusted contact added. Verify their email and send an invitation.'
        );
      } else {
        setErrorMessage(res.error);
      }
    }
  };

  const handleTogglePermission = async (
    contact: TrustedContact,
    field: 'canReceiveSos' | 'canViewJourney' | 'canViewLocation'
  ) => {
    setUpdatingId(contact.id);
    setErrorMessage(null);
    const res = await updateTrustedContactApi(contact.id, {
      [field]: !contact[field],
    });
    setUpdatingId(null);

    if (res.success) {
      setContacts((prev) => prev.map((c) => (c.id === contact.id ? res.data : c)));
      setSuccessMessage(`Updated consent permissions for ${contact.contactName}.`);
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleOpenOtpModal = (contact: TrustedContact) => {
    setOtpTarget(contact);
    setOtpInput('');
    setOtpError(null);
    setOtpSuccess(null);
    setOtpCooldown(0);
  };

  const handleSendContactOtp = async () => {
    if (!otpTarget || isSendingOtp || otpCooldown > 0) return;
    setIsSendingOtp(true);
    setOtpError(null);
    setOtpSuccess(null);

    const res = await sendContactOtpApi(otpTarget.id);
    setIsSendingOtp(false);

    if (res.success) {
      setOtpSuccess(
        res.message || `6-digit verification code accepted for delivery to ${otpTarget.email}.`
      );
      setOtpCooldown(res.data.retryAfter ?? 60);
    } else {
      setOtpError(res.error);
    }
  };

  const handleVerifyContactOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otpTarget || isVerifyingOtp) return;
    setOtpError(null);

    const code = otpInput.trim();
    if (!/^\d{6}$/.test(code)) {
      setOtpError('Enter the 6-digit verification code sent to the contact email.');
      return;
    }

    setIsVerifyingOtp(true);
    const res = await verifyContactOtpApi(otpTarget.id, code);
    setIsVerifyingOtp(false);

    if (res.success) {
      setContacts((prev) => prev.map((c) => (c.id === res.data.id ? res.data : c)));
      setOtpTarget(null);
      setSuccessMessage(`Verified email ownership for ${res.data.contactName}.`);
    } else {
      setOtpError(res.error);
    }
  };

  const handleSendInvitation = async (contact: TrustedContact) => {
    if (invitingId) return;
    setInvitingId(contact.id);
    setErrorMessage(null);
    setSuccessMessage(null);

    const res = await sendContactInvitationApi(contact.id);
    setInvitingId(null);

    if (res.success) {
      setContacts((prev) => prev.map((c) => (c.id === res.data.id ? res.data : c)));
      setSuccessMessage(
        res.message || `Invitation email submitted to provider for ${contact.contactName} (${contact.email}).`
      );
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    setErrorMessage(null);
    const res = await deleteTrustedContactApi(deleteTarget.id);
    setIsDeleting(false);

    if (res.success) {
      const removedName = deleteTarget.contactName;
      setContacts((prev) => prev.filter((c) => c.id !== deleteTarget.id));
      setDeleteTarget(null);
      setSuccessMessage(
        `Removed ${removedName} and immediately revoked future sharing permissions.`
      );
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleToggleSmsConsent = async (contact: TrustedContact) => {
    setUpdatingId(contact.id);
    setErrorMessage(null);
    const res = await updateContactSmsConsentApi(contact.id, !contact.smsConsent);
    setUpdatingId(null);
    if (res.success) {
      setContacts((prev) => prev.map((c) => (c.id === contact.id ? res.data : c)));
      setSuccessMessage(
        res.data.smsConsent
          ? `Enabled emergency SMS alerts for ${contact.contactName}.`
          : `Disabled emergency SMS alerts for ${contact.contactName}.`
      );
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleOpenPhoneOtpModal = (contact: TrustedContact) => {
    setPhoneOtpTarget(contact);
    setPhoneOtpNumberInput(contact.phoneNumber || '+91');
    setIsEditingPhoneInModal(!contact.phoneNumber);
    setPhoneOtpConsent(false);
    setPhoneOtpInput('');
    setPhoneOtpError(null);
    setPhoneOtpSuccess(null);
    setPhoneOtpMaskedPhone(null);
    setPhoneOtpChallengeActive(false);
    setPhoneOtpExpired(false);
    setPhoneOtpLockoutActive(false);
    setPhoneOtpAttemptsRemaining(null);
    setPhoneOtpCooldown(0);
    setPhoneOtpVerifiedDone(false);
  };

  const handleChangePhoneNumberFromModal = () => {
    if (!phoneOtpTarget) return;
    setIsEditingPhoneInModal(true);
    setPhoneOtpVerifiedDone(false);
    setPhoneOtpChallengeActive(false);
    setPhoneOtpExpired(false);
    setPhoneOtpLockoutActive(false);
    setPhoneOtpAttemptsRemaining(null);
    setPhoneOtpCooldown(0);
    setPhoneOtpInput('');
    setPhoneOtpError(null);
    setPhoneOtpSuccess(null);
    setPhoneOtpMaskedPhone(null);
  };

  const normalizeIndianOrE164Input = (raw: string): string => {
    const cleaned = raw.trim().replace(/[\s\-().]/g, '');
    if (/^[6-9]\d{9}$/.test(cleaned)) return `+91${cleaned}`;
    return cleaned;
  };

  const handleSendContactPhoneOtp = async () => {
    if (!phoneOtpTarget || isSendingPhoneOtp || phoneOtpCooldown > 0) return;

    const normalized = normalizeIndianOrE164Input(phoneOtpNumberInput);
    if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
      setPhoneOtpError('Enter a valid mobile number with country code (e.g. +919876543210).');
      return;
    }
    if (normalized.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(normalized)) {
      setPhoneOtpError('Indian mobile numbers (+91) must have 10 digits starting with 6, 7, 8, or 9.');
      return;
    }
    if (!phoneOtpConsent) {
      setPhoneOtpError('Confirm SMS verification consent before sending OTP.');
      return;
    }

    setIsSendingPhoneOtp(true);
    setPhoneOtpError(null);
    setPhoneOtpSuccess(null);
    setPhoneOtpExpired(false);
    setPhoneOtpNumberInput(normalized);

    const res = await sendContactPhoneOtpApi(phoneOtpTarget.id, normalized);
    setIsSendingPhoneOtp(false);

    if (res.success) {
      if (res.data.contact) {
        const updatedContact = res.data.contact;
        setContacts((prev) => prev.map((c) => (c.id === updatedContact.id ? updatedContact : c)));
        setPhoneOtpTarget(updatedContact);
      }
      setIsEditingPhoneInModal(false);
      setPhoneOtpChallengeActive(true);
      setPhoneOtpLockoutActive(false);
      setPhoneOtpAttemptsRemaining(res.data.maxAttempts ?? 5);
      setPhoneOtpInput('');
      setPhoneOtpMaskedPhone(res.data.maskedPhone || normalized);
      setPhoneOtpSuccess(
        res.message || `Verification OTP sent to ${res.data.maskedPhone || normalized}.`
      );
      setPhoneOtpCooldown(res.data.cooldownSeconds ?? 60);
    } else {
      if (res.meta?.contact) {
        const updatedContact = res.meta.contact;
        setContacts((prev) => prev.map((c) => (c.id === updatedContact.id ? updatedContact : c)));
        setPhoneOtpTarget(updatedContact);
      }
      if (typeof res.meta?.retryAfterSeconds === 'number' && res.meta.retryAfterSeconds > 0) {
        setPhoneOtpCooldown(res.meta.retryAfterSeconds);
        if (res.meta.code === 'OTP_LOCKED') {
          setPhoneOtpLockoutActive(true);
        }
      }
      setPhoneOtpError(
        res.meta?.code === 'SMS_PROVIDER_UNCONFIGURED'
          ? `Real SMS unavailable: ${res.error} Configure MSG91 India DLT credentials in backend/.env to deliver OTP codes.`
          : res.error
      );
    }
  };

  const handleVerifyContactPhoneOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phoneOtpTarget || isVerifyingPhoneOtp) return;

    if (!phoneOtpChallengeActive && phoneOtpInput.trim().length === 0) {
      setPhoneOtpError('Click "Send SMS OTP" first to request a 6-digit verification code.');
      return;
    }

    const code = phoneOtpInput.trim();
    if (!/^\d{6}$/.test(code)) {
      setPhoneOtpError('Enter the 6-digit SMS OTP sent to the contact mobile number.');
      return;
    }

    setIsVerifyingPhoneOtp(true);
    setPhoneOtpError(null);
    const res = await verifyContactPhoneOtpApi(phoneOtpTarget.id, code);
    setIsVerifyingPhoneOtp(false);

    if (res.success) {
      setContacts((prev) => prev.map((c) => (c.id === res.data.id ? res.data : c)));
      setPhoneOtpTarget(res.data);
      setPhoneOtpVerifiedDone(true);
      setPhoneOtpChallengeActive(false);
      setPhoneOtpLockoutActive(false);
      setPhoneOtpAttemptsRemaining(null);
      setPhoneOtpSuccess(`Verified ${res.data.phoneNumber} and enabled emergency SMS consent.`);
      setSuccessMessage(`Verified mobile number and SMS consent for ${res.data.contactName}.`);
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

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      <WorkspaceNav />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold text-[#202B2B]">
              Trusted Contacts &amp; Consent
            </h1>
            <StatusBadge tone="primary" size="sm">
              {contacts.filter((c) => c.isActiveTrusted).length} Active / {contacts.length} Total
            </StatusBadge>
          </div>
          <p className="text-xs sm:text-sm text-[#697575]">
            Verify contact email ownership, request explicit invitation consent, and control safety permissions.
          </p>
        </div>

        <Button variant="primary" onClick={openAddModal}>
          <Plus className="w-4 h-4 mr-1.5" />
          <span>Add Trusted Contact</span>
        </Button>
      </div>

      {!smsStatus?.configured && (
        <Notification
          tone="warning"
          title="Administrator Configuration Required for Real Mobile SMS"
          message={`${smsStatus?.reason || 'No SMS provider is configured.'} Unverified mobile numbers never receive emergency SMS or fabricated verification status.`}
        />
      )}

      {successMessage && (
        <Notification
          tone="success"
          message={successMessage}
          onDismiss={() => setSuccessMessage(null)}
        />
      )}

      {errorMessage && (
        <Notification
          tone="error"
          title="Trusted contacts error"
          message={errorMessage}
          onDismiss={() => setErrorMessage(null)}
        />
      )}

      {isLoading ? (
        <LoadingState label="Loading your trusted contacts..." />
      ) : contacts.length === 0 ? (
        <Card padding="lg">
          <EmptyState
            icon={<Users className="w-6 h-6 text-[#116B68]" />}
            title="No trusted contacts added yet"
            description="Add a family member or trusted companion, verify their email address, and send an invitation so they can review permissions and consent."
            action={
              <Button variant="primary" onClick={openAddModal}>
                <Plus className="w-4 h-4 mr-1.5" />
                <span>Add Your First Contact</span>
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {contacts.map((contact) => {
            const busy = updatingId === contact.id;
            const inviting = invitingId === contact.id;
            return (
              <Card key={contact.id} padding="md" className="space-y-4">
                <CardHeader className="flex items-start justify-between gap-2 pb-3 border-b border-[#EDF2F1]">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <CardTitle>{contact.contactName}</CardTitle>
                      {contact.relationship && (
                        <StatusBadge tone="neutral" size="sm">
                          {contact.relationship}
                        </StatusBadge>
                      )}
                      {contact.isActiveTrusted && (
                        <StatusBadge tone="success" size="sm">
                          Active Trusted Contact
                        </StatusBadge>
                      )}
                    </div>

                    <div className="text-xs text-[#697575] space-y-0.5">
                      <p className="truncate">{contact.email || 'No email set'}</p>
                      <p>{contact.phoneNumber}</p>
                    </div>

                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <StatusBadge
                        tone={contact.emailVerified ? 'success' : 'warning'}
                        size="sm"
                      >
                        {contact.emailVerified ? 'Email Verified' : 'Email Unverified'}
                      </StatusBadge>
                      <StatusBadge
                        tone={contact.phoneVerified ? 'success' : 'neutral'}
                        size="sm"
                      >
                        {contact.phoneVerified
                          ? contact.smsConsent
                            ? 'Mobile Verified • SMS On'
                            : 'Mobile Verified (SMS Off)'
                          : 'Mobile Unverified'}
                      </StatusBadge>
                      <StatusBadge tone={invitationTone(contact.invitationStatus)} size="sm">
                        Invite: {contact.invitationStatus}
                      </StatusBadge>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 flex-shrink-0">
                    <a
                      href={`tel:${contact.phoneNumber}`}
                      className="p-2 rounded-lg border border-[#DCE3E2] text-[#116B68] hover:bg-[#DCEFEB]/60 transition-colors"
                      title={`Call ${contact.contactName}`}
                      aria-label={`Call ${contact.contactName}`}
                    >
                      <PhoneCall className="w-4 h-4" />
                    </a>
                    <button
                      type="button"
                      onClick={() => openEditModal(contact)}
                      className="p-2 rounded-lg border border-[#DCE3E2] text-[#202B2B] hover:bg-[#F6F8F8] transition-colors"
                      title={`Edit ${contact.contactName}`}
                      aria-label={`Edit ${contact.contactName}`}
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(contact)}
                      className="p-2 rounded-lg border border-[#DCE3E2] text-[#697575] hover:text-[#B91C1C] hover:border-[#F5C2C2] transition-colors"
                      title={`Remove ${contact.contactName}`}
                      aria-label={`Remove ${contact.contactName}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </CardHeader>

                {/* Consent & Permission Controls */}
                <div className="space-y-2 text-xs">
                  <p className="font-semibold text-[#202B2B]">
                    Permission Controls {!contact.isActiveTrusted && '(Inactive until verified & accepted)'}
                  </p>

                  <label className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] cursor-pointer">
                    <span>May receive emergency notifications</span>
                    <input
                      type="checkbox"
                      checked={contact.canReceiveSos}
                      disabled={busy}
                      onChange={() => void handleTogglePermission(contact, 'canReceiveSos')}
                      className="h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] cursor-pointer">
                    <span>May receive journey updates</span>
                    <input
                      type="checkbox"
                      checked={contact.canViewJourney}
                      disabled={busy}
                      onChange={() => void handleTogglePermission(contact, 'canViewJourney')}
                      className="h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] cursor-pointer">
                    <span>May view shared journey location</span>
                    <input
                      type="checkbox"
                      checked={contact.canViewLocation}
                      disabled={busy}
                      onChange={() => void handleTogglePermission(contact, 'canViewLocation')}
                      className="h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] cursor-pointer">
                    <span>
                      Emergency SMS alerts{' '}
                      {!contact.phoneVerified && '(verify mobile via OTP first)'}
                    </span>
                    <input
                      type="checkbox"
                      checked={Boolean(contact.smsConsent)}
                      disabled={busy || !contact.phoneVerified}
                      onChange={() => void handleToggleSmsConsent(contact)}
                      className="h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
                    />
                  </label>
                </div>

                {/* Verification & Invitation Actions */}
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#EDF2F1]">
                  {!contact.emailVerified ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!contact.email}
                      onClick={() => handleOpenOtpModal(contact)}
                    >
                      <KeyRound className="w-3.5 h-3.5 mr-1.5" />
                      <span>Verify Email (OTP)</span>
                    </Button>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-[#15803D] px-2">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Email Confirmed</span>
                    </span>
                  )}

                  {!contact.phoneVerified ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleOpenPhoneOtpModal(contact)}
                    >
                      <PhoneCall className="w-3.5 h-3.5 mr-1.5" />
                      <span>Verify Mobile (OTP)</span>
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => openEditModal(contact)}
                      title="Changing mobile number invalidates previous OTP verification"
                    >
                      <Edit3 className="w-3.5 h-3.5 mr-1" />
                      <span>Change Number</span>
                    </Button>
                  )}

                  {contact.invitationStatus !== 'ACCEPTED' && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!contact.email || inviting}
                      isLoading={inviting}
                      loadingText="Sending..."
                      onClick={() => void handleSendInvitation(contact)}
                    >
                      <Send className="w-3.5 h-3.5 mr-1.5" />
                      <span>
                        {contact.invitationStatus === 'NOT_SENT'
                          ? 'Send Invitation'
                          : 'Resend Invitation'}
                      </span>
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <PushNotificationCard title="Receive Emergency Push Alerts on This Device" />

      {/* Add / Edit Contact Modal */}
      <Modal
        isOpen={isFormOpen}
        onClose={() => setIsFormOpen(false)}
        title={editingContact ? 'Edit Trusted Contact' : 'Add Trusted Contact'}
        subtitle={
          editingContact
            ? 'Changing email or mobile number invalidates previous verification and requires fresh confirmation'
            : 'Saved privately to your account; verification & consent follow'
        }
      >
        <form onSubmit={handleSaveContact} className="space-y-4">
          <Input
            id="contactName"
            type="text"
            label="Full Name"
            required
            value={contactName}
            onChange={(e) => setContactName(e.target.value)}
            placeholder="e.g., Priya Nair"
          />

          <Input
            id="contactEmail"
            type="email"
            label="Email Address"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="priya@example.com"
            leftIcon={<Mail className="w-4 h-4" />}
          />

          <Input
            id="contactPhone"
            type="tel"
            label="Phone Number (with country code)"
            required
            value={phoneNumber}
            onChange={(e) => setPhoneNumber(e.target.value)}
            placeholder="+91 98765 43210"
          />

          <Input
            id="contactRelationship"
            type="text"
            label="Relationship"
            value={relationship}
            onChange={(e) => setRelationship(e.target.value)}
            placeholder="e.g., Sister, Mother, Roommate"
          />

          <div className="space-y-2 pt-1 text-xs">
            <p className="font-semibold text-[#202B2B]">Permitted Information Scope</p>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={canReceiveSos}
                onChange={(e) => setCanReceiveSos(e.target.checked)}
                className="h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
              />
              <span>May receive emergency notifications</span>
            </label>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={canViewJourney}
                onChange={(e) => setCanViewJourney(e.target.checked)}
                className="h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
              />
              <span>May receive journey updates</span>
            </label>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={canViewLocation}
                onChange={(e) => setCanViewLocation(e.target.checked)}
                className="h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
              />
              <span>May view shared journey location (off until consent granted)</span>
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIsFormOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" isLoading={isSaving} loadingText="Saving...">
              {editingContact ? 'Save Changes' : 'Save Contact'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Contact Email OTP Verification Modal */}
      <Modal
        isOpen={Boolean(otpTarget)}
        onClose={() => setOtpTarget(null)}
        title="Verify Contact Email Ownership"
        subtitle={otpTarget?.email || ''}
      >
        <form onSubmit={handleVerifyContactOtp} className="space-y-4">
          <Notification
            tone="info"
            message={`Send a 6-digit single-use verification code to ${otpTarget?.email}, then enter the code shared by ${otpTarget?.contactName}.`}
          />

          {otpSuccess && <Notification tone="success" message={otpSuccess} />}
          {otpError && <Notification tone="error" message={otpError} />}

          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSendingOtp || otpCooldown > 0}
              isLoading={isSendingOtp}
              loadingText="Sending OTP..."
              onClick={() => void handleSendContactOtp()}
            >
              {otpCooldown > 0
                ? `Resend Code in ${otpCooldown}s`
                : 'Send Verification Code'}
            </Button>
            <span className="text-[11px] text-[#697575] inline-flex items-center gap-1">
              <ShieldAlert className="w-3.5 h-3.5" />
              Expires in 10 min &bull; Max 5 attempts
            </span>
          </div>

          <Input
            id="contactOtpInput"
            type="text"
            inputMode="numeric"
            maxLength={6}
            label="6-Digit Verification Code"
            value={otpInput}
            onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="Enter 6-digit OTP"
            leftIcon={<KeyRound className="w-4 h-4" />}
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setOtpTarget(null)}>
              Close
            </Button>
            <Button
              type="submit"
              variant="primary"
              isLoading={isVerifyingOtp}
              loadingText="Verifying..."
            >
              Verify Email
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
        isConfirming={isDeleting}
        title="Remove Trusted Contact"
        description={
          deleteTarget
            ? `Remove ${deleteTarget.contactName} (${deleteTarget.phoneNumber}) and revoke all emergency, journey, and location sharing permissions?`
            : ''
        }
        confirmLabel="Remove & Revoke Access"
        confirmVariant="emergency"
      />

      {/* Contact Mobile OTP Verification Modal */}
      <Modal
        isOpen={Boolean(phoneOtpTarget)}
        onClose={() => setPhoneOtpTarget(null)}
        title="Verify Contact Mobile Number"
        subtitle={
          phoneOtpTarget
            ? `${phoneOtpTarget.contactName} • ${phoneOtpNumberInput || phoneOtpTarget.phoneNumber}`
            : ''
        }
      >
        {phoneOtpVerifiedDone ? (
          <div className="space-y-4">
            <Notification
              tone="success"
              title="Mobile Number Verified"
              message={`${phoneOtpTarget?.phoneNumber} is now verified for ${phoneOtpTarget?.contactName}. Emergency SMS alerts are enabled.`}
            />
            <div className="flex items-center justify-between gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleChangePhoneNumberFromModal}
              >
                Change Number
              </Button>
              <Button type="button" variant="primary" onClick={() => setPhoneOtpTarget(null)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleVerifyContactPhoneOtp} className="space-y-4">
            {!smsStatus?.configured && (
              <Notification
                tone="warning"
                title="Administrator SMS Provider Not Configured"
                message={`${
                  smsStatus?.reason ||
                  'Configure MSG91 India DLT credentials in backend/.env to send real OTP SMS.'
                } You can still edit numbers cleanly; Send SMS OTP will confirm live gateway readiness.`}
              />
            )}

            {isEditingPhoneInModal ? (
              <div className="space-y-1.5">
                <Input
                  id="contactPhoneNumberModalInput"
                  type="tel"
                  label="Mobile Number (+91 India / E.164)"
                  value={phoneOtpNumberInput}
                  onChange={(e) => {
                    setPhoneOtpNumberInput(e.target.value);
                    setPhoneOtpError(null);
                  }}
                  placeholder="+919876543210"
                  helperText="10-digit Indian numbers default to +91. Updating the number invalidates prior OTP verification."
                />
              </div>
            ) : (
              <div className="p-3 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] flex items-center justify-between gap-2 text-xs">
                <div>
                  <span className="text-[#697575] block">
                    {phoneOtpChallengeActive && phoneOtpMaskedPhone
                      ? 'OTP Destination (Masked)'
                      : 'Destination Mobile (+91 / E.164)'}
                  </span>
                  <span className="font-mono font-semibold text-[#202B2B]">
                    {phoneOtpChallengeActive && phoneOtpMaskedPhone
                      ? phoneOtpMaskedPhone
                      : phoneOtpNumberInput}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleChangePhoneNumberFromModal}
                  className="text-xs font-semibold text-[#116B68] hover:underline"
                >
                  Change Number
                </button>
              </div>
            )}

            <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={phoneOtpConsent}
                onChange={(e) => {
                  setPhoneOtpConsent(e.target.checked);
                  if (e.target.checked) setPhoneOtpError(null);
                }}
                className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
              />
              <span>
                Confirm {phoneOtpTarget?.contactName} consents to receive OTP verification and emergency SMS alerts at {phoneOtpNumberInput || phoneOtpTarget?.phoneNumber}.
              </span>
            </label>

            {phoneOtpSuccess && <Notification tone="success" message={phoneOtpSuccess} />}
            {phoneOtpError && <Notification tone="error" message={phoneOtpError} />}
            {phoneOtpLockoutActive && phoneOtpCooldown > 0 && (
              <Notification
                tone="warning"
                title="Temporary Cooldown Active"
                message={`Too many incorrect OTP attempts. Retry requesting a fresh OTP in ${phoneOtpCooldown}s, or change mobile number.`}
              />
            )}

            <div className="flex items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isSendingPhoneOtp || phoneOtpCooldown > 0}
                isLoading={isSendingPhoneOtp}
                loadingText="Sending OTP..."
                onClick={() => void handleSendContactPhoneOtp()}
              >
                {phoneOtpCooldown > 0
                  ? phoneOtpLockoutActive
                    ? `Retry in ${phoneOtpCooldown}s`
                    : `Resend OTP in ${phoneOtpCooldown}s`
                  : phoneOtpChallengeActive || phoneOtpExpired
                    ? 'Resend SMS OTP'
                    : 'Send SMS OTP'}
              </Button>
              <span className="text-[11px] text-[#697575]">
                {phoneOtpAttemptsRemaining !== null
                  ? `${phoneOtpAttemptsRemaining} attempt${
                      phoneOtpAttemptsRemaining === 1 ? '' : 's'
                    } remaining`
                  : 'Max 5 attempts • Server-verified'}
              </span>
            </div>

            <Input
              id="contactPhoneOtpInput"
              type="text"
              inputMode="numeric"
              maxLength={6}
              label="6-Digit SMS OTP"
              value={phoneOtpInput}
              onChange={(e) => {
                setPhoneOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                if (phoneOtpError) setPhoneOtpError(null);
              }}
              placeholder={
                phoneOtpChallengeActive
                  ? 'Enter 6-digit SMS code'
                  : 'Request OTP above, then enter 6-digit code'
              }
              leftIcon={<KeyRound className="w-4 h-4" />}
            />

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setPhoneOtpTarget(null)}>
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
        )}
      </Modal>
    </div>
  );
};

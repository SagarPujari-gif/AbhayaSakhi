import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bell,
  CheckCircle2,
  Clock,
  History,
  MapPin,
  PhoneCall,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import {
  cancelEmergencyEventApi,
  confirmEmergencyEventApi,
  createEmergencyEventApi,
  getEligibleEmergencyContactsApi,
  getEmergencyEventByIdApi,
  getEmergencyEventsApi,
  resolveEmergencyEventApi,
  retryEmergencyRecipientApi,
} from '../services/api';
import type {
  EligibleContact,
  EmergencyEvent,
  IneligibleContact,
  SmsProviderStatus,
} from '../types/auth';
import {
  eventStatusTone,
  formatEmailStatusLabel,
  formatEventStatusLabel,
  formatRealtimeStatusLabel,
  realtimeStatusTone,
  recipientStatusTone,
} from '../utils/emergencyStatus';
import { useEmergencyAlerts } from '../context/EmergencyAlertContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { WorkspaceNav } from '../components/layout/WorkspaceNav';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  LoadingState,
  Modal,
  Notification,
  StatusBadge,
} from '../components/ui';
import { formatIndianDateTime } from '../utils/formatters';

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sos_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

const COUNTDOWN_SECONDS = 5;

export const EmergencySupportPage: React.FC = () => {
  useDocumentTitle('Emergency SOS & Alert Console');

  const [eligibleContacts, setEligibleContacts] = useState<EligibleContact[]>([]);
  const [ineligibleContacts, setIneligibleContacts] = useState<IneligibleContact[]>([]);
  const [smsStatus, setSmsStatus] = useState<SmsProviderStatus | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [wantsOfficial112, setWantsOfficial112] = useState(false);

  // Explicit optional location state
  const [shareLocation, setShareLocation] = useState(false);
  const [locationCoords, setLocationCoords] = useState<{
    lat: number;
    lng: number;
    accuracy: number;
  } | null>(null);
  const [locationStatusMsg, setLocationStatusMsg] = useState<string | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const [sosNote, setSosNote] = useState('');

  // Event & history state
  const [activeEvent, setActiveEvent] = useState<EmergencyEvent | null>(null);
  const [history, setHistory] = useState<EmergencyEvent[]>([]);
  const [pendingCountdownEventId, setPendingCountdownEventId] = useState<string | null>(null);
  const [countdownSeconds, setCountdownSeconds] = useState<number | null>(null);

  // Action & feedback states
  const [isLoading, setIsLoading] = useState(true);
  const [isActivating, setIsActivating] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isResolving, setIsResolving] = useState(false);
  const [notifyOnResolve, setNotifyOnResolve] = useState(true);
  const [retryingRecipientId, setRetryingRecipientId] = useState<string | null>(null);
  const [unknownRetryTarget, setUnknownRetryTarget] = useState<{
    eventId: string;
    recipientId: string;
    contactName: string;
    email: string;
  } | null>(null);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const activationKeyRef = useRef<string | null>(null);
  const { subscribeRecipientStatus } = useEmergencyAlerts();

  const loadWorkspace = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);

    const [eligRes, histRes] = await Promise.all([
      getEligibleEmergencyContactsApi(),
      getEmergencyEventsApi(),
    ]);
    setIsLoading(false);

    if (eligRes.success) {
      setEligibleContacts(eligRes.data.eligibleContacts);
      setIneligibleContacts(eligRes.data.ineligibleContacts);
      setSmsStatus(eligRes.data.smsProviderStatus ?? null);
      const liveEvent = eligRes.data.activeEvent;
      if (liveEvent && liveEvent.status === 'CONFIRMATION_PENDING') {
        setPendingCountdownEventId(liveEvent.id);
        setCountdownSeconds(COUNTDOWN_SECONDS);
      } else {
        setActiveEvent(liveEvent);
      }
    } else {
      setErrorMessage(eligRes.error);
    }

    if (histRes.success) {
      setHistory(histRes.data);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  // Poll backend while notifications are queued or sending
  useEffect(() => {
    if (!activeEvent) return;
    const stillInFlight =
      activeEvent.status === 'NOTIFICATIONS_QUEUED' ||
      (activeEvent.recipients ?? []).some(
        (r) => r.deliveryStatus === 'QUEUED' || r.deliveryStatus === 'SENDING'
      );
    if (!stillInFlight) return;

    const poller = setInterval(() => {
      void getEmergencyEventByIdApi(activeEvent.id).then((res) => {
        if (res.success) {
          setActiveEvent(res.data.event);
        }
      });
      void getEmergencyEventsApi().then((histRes) => {
        if (histRes.success) {
          setHistory(histRes.data);
        }
      });
    }, 2000);

    return () => clearInterval(poller);
  }, [activeEvent]);

  // Refresh live when trusted contacts connect via Socket.IO, receive push, or acknowledge
  useEffect(() => {
    return subscribeRecipientStatus((payload) => {
      if (activeEvent && payload.eventId === activeEvent.id) {
        void getEmergencyEventByIdApi(activeEvent.id).then((res) => {
          if (res.success) setActiveEvent(res.data.event);
        });
      }
      void getEmergencyEventsApi().then((histRes) => {
        if (histRes.success) setHistory(histRes.data);
      });
    });
  }, [activeEvent, subscribeRecipientStatus]);

  const handleConfirmDispatch = useCallback(async (eventId: string) => {
    setIsActivating(true);
    const res = await confirmEmergencyEventApi(eventId);
    setIsActivating(false);
    setCountdownSeconds(null);
    setPendingCountdownEventId(null);
    activationKeyRef.current = null;

    if (res.success) {
      setActiveEvent(res.data);
      setSuccessMessage(
        (res.data.recipients?.length ?? 0) > 0
          ? `Emergency SOS confirmed. Email notifications queued for ${res.data.recipients?.length} selected contact(s).`
          : '112 dial workflow active. Tap Call 112 below to place the official call.'
      );
      const histRes = await getEmergencyEventsApi();
      if (histRes.success) setHistory(histRes.data);
    } else {
      setErrorMessage(res.error);
    }
  }, []);

  // Countdown ticker
  useEffect(() => {
    if (countdownSeconds === null || !pendingCountdownEventId) return;
    if (countdownSeconds <= 0) {
      void handleConfirmDispatch(pendingCountdownEventId);
      return;
    }

    const timer = setTimeout(() => {
      setCountdownSeconds((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);

    return () => clearTimeout(timer);
  }, [countdownSeconds, pendingCountdownEventId, handleConfirmDispatch]);

  const toggleContact = (contactId: string) => {
    setSelectedIds((prev) =>
      prev.includes(contactId) ? prev.filter((id) => id !== contactId) : [...prev, contactId]
    );
  };

  const handleToggleLocationConsent = () => {
    const next = !shareLocation;
    setShareLocation(next);

    if (!next) {
      setLocationCoords(null);
      setLocationStatusMsg('Location sharing turned off. Alerts will not include GPS coordinates.');
      return;
    }

    if (!navigator.geolocation) {
      setLocationCoords(null);
      setLocationStatusMsg(
        'Browser geolocation is unavailable on this device. You may continue SOS without coordinates.'
      );
      return;
    }

    setIsLocating(true);
    setLocationStatusMsg('Requesting browser location permission...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsLocating(false);
        setLocationCoords({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Math.round(pos.coords.accuracy),
        });
        setLocationStatusMsg(
          `Captured real device coordinates (${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)} • ±${Math.round(pos.coords.accuracy)}m).`
        );
      },
      (err) => {
        setIsLocating(false);
        setLocationCoords(null);
        setLocationStatusMsg(
          `Location permission denied or unavailable (${err.message}). Your SOS can still activate without coordinates.`
        );
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 }
    );
  };

  const handleStartCountdown = async () => {
    if (isActivating || pendingCountdownEventId) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    if (selectedIds.length === 0 && !wantsOfficial112) {
      setErrorMessage(
        'Select at least one verified, consenting trusted contact OR check "I want to contact official emergency services (112)".'
      );
      return;
    }

    if (!activationKeyRef.current) {
      activationKeyRef.current = generateIdempotencyKey();
    }

    setIsActivating(true);
    const res = await createEmergencyEventApi({
      idempotencyKey: activationKeyRef.current,
      selectedContactIds: selectedIds,
      wantsOfficial112,
      shareLocation: Boolean(shareLocation && locationCoords),
      locationLat: locationCoords?.lat ?? null,
      locationLng: locationCoords?.lng ?? null,
      locationAccuracyMeters: locationCoords?.accuracy ?? null,
      locationLabel: locationCoords
        ? `Lat ${locationCoords.lat}, Lng ${locationCoords.lng} (±${locationCoords.accuracy}m)`
        : null,
      note: sosNote.trim() || null,
      mode: 'CONFIRMATION_PENDING',
    });
    setIsActivating(false);

    if (res.success) {
      if (res.data.status === 'CONFIRMATION_PENDING') {
        setPendingCountdownEventId(res.data.id);
        setCountdownSeconds(COUNTDOWN_SECONDS);
      } else {
        setActiveEvent(res.data);
        activationKeyRef.current = null;
      }
      const histRes = await getEmergencyEventsApi();
      if (histRes.success) setHistory(histRes.data);
    } else {
      activationKeyRef.current = null;
      setErrorMessage(res.error);
    }
  };

  const handleCancelCountdown = async () => {
    if (!pendingCountdownEventId || isCancelling) return;
    setIsCancelling(true);
    const res = await cancelEmergencyEventApi(pendingCountdownEventId);
    setIsCancelling(false);
    setCountdownSeconds(null);
    setPendingCountdownEventId(null);
    activationKeyRef.current = null;

    if (res.success) {
      setSuccessMessage(
        res.message || 'Emergency SOS cancelled during countdown. No notifications were sent.'
      );
      const histRes = await getEmergencyEventsApi();
      if (histRes.success) setHistory(histRes.data);
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleRetryRecipient = async (
    eventId: string,
    recipientId: string,
    channel: 'ALL_FAILED' | 'EMAIL' | 'SMS' = 'ALL_FAILED',
    confirmDuplicateRisk = false
  ) => {
    if (retryingRecipientId) return;
    setRetryingRecipientId(`${recipientId}:${channel}`);
    setErrorMessage(null);
    const res = await retryEmergencyRecipientApi(eventId, recipientId, channel, confirmDuplicateRisk);
    setRetryingRecipientId(null);

    if (res.success) {
      setUnknownRetryTarget(null);
      if (res.data) setActiveEvent(res.data);
      setSuccessMessage(
        res.message || 'Retry notification accepted cleanly without duplicating previously accepted channels.'
      );
      const histRes = await getEmergencyEventsApi();
      if (histRes.success) setHistory(histRes.data);
    } else {
      setErrorMessage(res.error);
      const refresh = await getEmergencyEventByIdApi(eventId);
      if (refresh.success) setActiveEvent(refresh.data.event);
    }
  };

  const handleResolveEvent = async () => {
    if (!activeEvent || isResolving) return;
    setIsResolving(true);
    setErrorMessage(null);

    const res = await resolveEmergencyEventApi(activeEvent.id, notifyOnResolve);
    setIsResolving(false);

    if (res.success) {
      setActiveEvent(null);
      setSelectedIds([]);
      setSosNote('');
      const extra =
        notifyOnResolve && res.data.resolvedUpdateSentCount > 0
          ? ` Submitted safety resolution update to ${res.data.resolvedUpdateSentCount} alerted contact(s).`
          : '';
      setSuccessMessage(`Emergency event marked resolved.${extra}`);
      const histRes = await getEmergencyEventsApi();
      if (histRes.success) setHistory(histRes.data);
    } else {
      setErrorMessage(res.error);
    }
  };

  const refreshActiveEvent = async () => {
    if (!activeEvent) return;
    const res = await getEmergencyEventByIdApi(activeEvent.id);
    if (res.success) {
      setActiveEvent(res.data.event);
    }
  };

  const helplines = [
    { number: '112', label: 'National Emergency (Police / Fire / Ambulance)', urgent: true },
    { number: '1091', label: 'Women Helpline (All India)', urgent: false },
    { number: '181', label: 'Women in Distress Helpline', urgent: false },
    { number: '1930', label: 'Cyber Crime Helpline', urgent: false },
  ];

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      <WorkspaceNav />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold text-[#202B2B]">
              Emergency SOS Console
            </h1>
            <StatusBadge tone="emergency" size="sm">
              Recipient-Selected Alerts
            </StatusBadge>
          </div>
          <p className="text-xs sm:text-sm text-[#697575]">
            Choose exact verified, consenting contacts to notify via email, optionally share coordinates, or use the manual 112 dialer.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 flex-shrink-0">
          <Link
            to="/safety-map"
            className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg border border-[#1E7B78] text-[#1E7B78] bg-white text-sm font-semibold hover:bg-[#EDF7F6] transition-colors"
          >
            <MapPin className="w-4 h-4" />
            <span>View Safety Map</span>
          </Link>

          <a
            href="tel:112"
            className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg bg-[#E65D5D] text-white text-sm font-semibold hover:bg-[#D24848] transition-colors"
          >
            <PhoneCall className="w-4 h-4" />
            <span>Dial 112 (Manual Call)</span>
          </a>
        </div>
      </div>

      {/* Honest Channel Capabilities Banner */}
      <Notification
        tone="info"
        title="Notification Channels & 112 Disclosure"
        message={
          smsStatus?.configured
            ? `Email notifications and real SMS (${smsStatus.provider.toUpperCase()}) are active for verified, consenting contacts. Browsers cannot automatically place 112 calls—dialing 112 requires your explicit tap.`
            : `Selected verified contacts receive alert emails with acknowledgement links via the configured email provider. ${
                smsStatus?.reason || 'SMS alerts require provider credentials in backend/.env.'
              } Browsers cannot automatically dispatch police to 112—dialing 112 requires your explicit tap.`
        }
      />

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
          title="Emergency SOS Error"
          message={errorMessage}
          onDismiss={() => setErrorMessage(null)}
        />
      )}

      {isLoading ? (
        <LoadingState label="Loading eligible contacts and emergency history..." />
      ) : (
        <>
          {/* CONFIRMATION COUNTDOWN OVERLAY CARD */}
          {countdownSeconds !== null && pendingCountdownEventId && (
            <Card padding="lg" className="border-2 border-[#E65D5D] bg-[#FDF2F2] space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-[#E65D5D] text-white flex items-center justify-center text-xl font-bold flex-shrink-0">
                    {countdownSeconds}
                  </div>
                  <div>
                    <h2 className="text-base sm:text-lg font-bold text-[#991B1B]">
                      Confirming Emergency SOS in {countdownSeconds}s
                    </h2>
                    <p className="text-xs sm:text-sm text-[#7F1D1D]">
                      {selectedIds.length > 0
                        ? `Preparing alerts for ${selectedIds.length} selected contact(s). Cancel now if this was accidental.`
                        : 'Preparing manual 112 emergency call workflow. Cancel now if accidental.'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    disabled={isCancelling}
                    isLoading={isCancelling}
                    loadingText="Cancelling..."
                    onClick={() => void handleCancelCountdown()}
                  >
                    <XCircle className="w-4 h-4 mr-1.5" />
                    <span>Cancel SOS</span>
                  </Button>
                  <Button
                    variant="emergency"
                    disabled={isActivating}
                    onClick={() => void handleConfirmDispatch(pendingCountdownEventId)}
                  >
                    <Bell className="w-4 h-4 mr-1.5" />
                    <span>Send Immediately</span>
                  </Button>
                </div>
              </div>
            </Card>
          )}

          {/* ACTIVE EMERGENCY SCREEN */}
          {activeEvent && (
            <Card padding="lg" className="border-2 border-[#E65D5D] space-y-5">
              <CardHeader className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#F5C2C2]">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="inline-block w-2.5 h-2.5 rounded-full bg-[#E65D5D] animate-pulse" />
                    <CardTitle>Active Emergency Event</CardTitle>
                    <StatusBadge tone={eventStatusTone(activeEvent.status)} size="sm">
                      {formatEventStatusLabel(activeEvent.status)}
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-[#697575]">
                    Event ID: {activeEvent.id} &bull; Activated:{' '}
                    {formatIndianDateTime(activeEvent.activatedAt)}
                  </p>
                </div>

                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void refreshActiveEvent()}
                >
                  <RefreshCw className="w-3.5 h-3.5 mr-1" />
                  <span>Refresh Status</span>
                </Button>
              </CardHeader>

              {activeEvent.status === 'NOTIFICATIONS_UNKNOWN' && (
                <Notification
                  tone="warning"
                  title="Email Provider Outcome Unconfirmed"
                  message="Provider confirmation timed out or returned an ambiguous response. Contacts may already have received the alert—verify with them or use Retry Email (May Duplicate) if needed."
                />
              )}

              {/* Location & Optional 112 Box */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="p-3.5 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] space-y-1">
                  <p className="font-semibold text-[#202B2B] flex items-center gap-1.5">
                    <MapPin className="w-4 h-4 text-[#116B68]" />
                    <span>Shared Location Status</span>
                  </p>
                  <p className="text-[#697575]">
                    {activeEvent.shareLocation &&
                    activeEvent.locationLat !== null &&
                    activeEvent.locationLng !== null
                      ? `Coordinates attached (${activeEvent.locationLat}, ${activeEvent.locationLng}) — sent ONLY to contacts with Location permission enabled.`
                      : 'No location coordinates shared in this event.'}
                  </p>
                </div>

                <div className="p-3.5 rounded-lg bg-[#FDF2F2] border border-[#F5C2C2] flex items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <p className="font-semibold text-[#991B1B]">
                      {activeEvent.wantsOfficial112
                        ? 'Official 112 Call Selected'
                        : 'Optional Official Assistance'}
                    </p>
                    <p className="text-[#7F1D1D]">
                      Place call manually using device dialer.
                    </p>
                  </div>
                  <a
                    href="tel:112"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#E65D5D] text-white font-semibold hover:bg-[#D24848] flex-shrink-0"
                  >
                    <PhoneCall className="w-3.5 h-3.5" />
                    <span>Call 112</span>
                  </a>
                </div>
              </div>

              {/* Per-Recipient Delivery & Acknowledgement Statuses */}
              <div className="space-y-2.5">
                <h3 className="text-sm font-semibold text-[#202B2B]">
                  Selected Recipients ({activeEvent.recipients?.length ?? 0})
                </h3>

                {(activeEvent.recipients?.length ?? 0) === 0 ? (
                  <p className="text-xs text-[#697575]">
                    No trusted contacts were selected for this event (112 dial workflow only).
                  </p>
                ) : (
                  <div className="space-y-2">
                    {(activeEvent.recipients ?? []).map((rec) => (
                      <div
                        key={rec.id}
                        className="p-3.5 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-[#202B2B]">
                              {rec.contactName}
                              {rec.relationship ? ` (${rec.relationship})` : ''}
                            </span>
                            <StatusBadge tone={recipientStatusTone(rec.deliveryStatus)} size="sm">
                              Email: {formatEmailStatusLabel(rec.deliveryStatus)}
                            </StatusBadge>
                            <StatusBadge
                              tone={
                                rec.smsDeliveryStatus === 'DELIVERED'
                                  ? 'success'
                                  : rec.smsDeliveryStatus === 'ACCEPTED' || rec.smsDeliveryStatus === 'SENT'
                                    ? 'primary'
                                    : rec.smsDeliveryStatus === 'FAILED'
                                      ? 'emergency'
                                      : rec.smsDeliveryStatus === 'QUEUED' ||
                                          rec.smsDeliveryStatus === 'SENDING' ||
                                          rec.smsDeliveryStatus === 'UNKNOWN'
                                        ? 'warning'
                                        : 'neutral'
                              }
                              size="sm"
                            >
                              SMS:{' '}
                              {rec.smsDeliveryStatus === 'DELIVERED'
                                ? 'DELIVERED'
                                : rec.smsDeliveryStatus === 'ACCEPTED'
                                  ? 'ACCEPTED (Gateway Queued)'
                                  : rec.smsDeliveryStatus === 'SENT' ||
                                      rec.smsDeliveryStatus === 'FAILED' ||
                                      rec.smsDeliveryStatus === 'UNKNOWN' ||
                                      rec.smsDeliveryStatus === 'QUEUED' ||
                                      rec.smsDeliveryStatus === 'SENDING'
                                    ? rec.smsDeliveryStatus
                                    : rec.smsDeliveryStatus === 'UNCONFIGURED'
                                      ? 'Provider Needed'
                                      : 'Not Verified / Off'}
                            </StatusBadge>
                            <StatusBadge
                              tone={realtimeStatusTone(rec.realtimeDeliveryStatus)}
                              size="sm"
                            >
                              Push / Live: {formatRealtimeStatusLabel(rec.realtimeDeliveryStatus)}
                            </StatusBadge>
                            <StatusBadge tone="neutral" size="sm">
                              Attempts: E {rec.attemptCount} / S {rec.smsAttemptCount ?? 0} / R{' '}
                              {rec.realtimeAttemptCount ?? 0}
                            </StatusBadge>
                          </div>
                          <p className="text-[#697575]">
                            {rec.email}
                            {rec.phoneNumber ? ` • ${rec.phoneNumber}` : ''}
                            {rec.socketDeliveredAt
                              ? ` • Live Alert Shown ${formatIndianDateTime(rec.socketDeliveredAt)}`
                              : ''}
                            {rec.pushSentAt
                              ? ` • Push Queued ${formatIndianDateTime(rec.pushSentAt)}`
                              : ''}
                            {rec.deliveredAt
                              ? ` • Email Confirmed ${formatIndianDateTime(rec.deliveredAt)}`
                              : ''}
                            {rec.smsDeliveredAt
                              ? ` • SMS Delivered ${formatIndianDateTime(rec.smsDeliveredAt)}`
                              : ''}
                            {rec.acknowledgedAt
                              ? ` • Acknowledged ${formatIndianDateTime(rec.acknowledgedAt)}`
                              : ''}
                          </p>
                          {rec.lastError && (
                            <p className="text-[#B91C1C] font-medium">Email error: {rec.lastError}</p>
                          )}
                          {rec.smsLastError && rec.smsDeliveryStatus === 'FAILED' && (
                            <p className="text-[#B91C1C] font-medium">SMS error: {rec.smsLastError}</p>
                          )}
                          {rec.realtimeLastError && rec.realtimeDeliveryStatus === 'FAILED' && (
                            <p className="text-[#B91C1C] font-medium">
                              Real-time/Push status: {rec.realtimeLastError}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                          {rec.phoneNumber && (
                            <a
                              href={`tel:${rec.phoneNumber}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#DCE3E2] bg-white text-[#116B68] font-medium hover:border-[#116B68]"
                            >
                              <PhoneCall className="w-3.5 h-3.5" />
                              <span>Call</span>
                            </a>
                          )}
                          {rec.deliveryStatus === 'FAILED' && (
                            <Button
                              size="sm"
                              variant="emergency"
                              isLoading={retryingRecipientId === `${rec.id}:EMAIL`}
                              loadingText="Retrying..."
                              onClick={() => void handleRetryRecipient(activeEvent.id, rec.id, 'EMAIL')}
                            >
                              Retry Email
                            </Button>
                          )}
                          {rec.deliveryStatus === 'UNKNOWN' && (
                            <Button
                              size="sm"
                              variant="outline"
                              isLoading={retryingRecipientId === `${rec.id}:EMAIL`}
                              loadingText="Retrying..."
                              onClick={() =>
                                setUnknownRetryTarget({
                                  eventId: activeEvent.id,
                                  recipientId: rec.id,
                                  contactName: rec.contactName,
                                  email: rec.email,
                                })
                              }
                            >
                              Retry Email (May Duplicate)
                            </Button>
                          )}
                          {(rec.smsDeliveryStatus === 'FAILED' || rec.smsDeliveryStatus === 'UNKNOWN') && (
                            <Button
                              size="sm"
                              variant="emergency"
                              isLoading={retryingRecipientId === `${rec.id}:SMS`}
                              loadingText="Retrying..."
                              onClick={() => void handleRetryRecipient(activeEvent.id, rec.id, 'SMS')}
                            >
                              Retry SMS
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Resolution Bar (Preserves History, Sends Optional Update) */}
              <div className="pt-4 border-t border-[#EDF2F1] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-xs text-[#202B2B] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notifyOnResolve}
                    onChange={(e) => setNotifyOnResolve(e.target.checked)}
                    className="h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
                  />
                  <span>
                    Send &ldquo;I am safe / SOS resolved&rdquo; email update to notified contacts
                  </span>
                </label>

                <Button
                  variant="primary"
                  isLoading={isResolving}
                  loadingText="Resolving..."
                  onClick={() => void handleResolveEvent()}
                >
                  <CheckCircle2 className="w-4 h-4 mr-1.5" />
                  <span>Mark Emergency Resolved</span>
                </Button>
              </div>
            </Card>
          )}

          {/* NEW SOS ACTIVATION WORKFLOW (STEPS 1-3) */}
          {!activeEvent && countdownSeconds === null && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* STEP 1: Select Eligible Recipients */}
              <Card padding="lg" className="lg:col-span-7 space-y-5">
                <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#EDF2F1]">
                  <div>
                    <CardTitle>Step 1 — Select SOS Recipients</CardTitle>
                    <p className="text-xs text-[#697575] mt-0.5">
                      Only verified, consenting contacts with SOS permission can be selected.
                    </p>
                  </div>
                  <Link
                    to="/trusted-contacts"
                    className="text-xs font-semibold text-[#116B68] hover:underline"
                  >
                    Manage Contacts
                  </Link>
                </CardHeader>

                {eligibleContacts.length === 0 ? (
                  <EmptyState
                    icon={<Users className="w-6 h-6 text-[#697575]" />}
                    title="No eligible SOS contacts ready"
                    description="Contacts appear here after email verification, invitation acceptance, and enabling Emergency SOS permission. You can still activate the optional 112 call workflow."
                    action={
                      <Link
                        to="/trusted-contacts"
                        className="inline-flex items-center justify-center px-4 py-2 rounded-lg bg-[#116B68] text-white text-sm font-medium hover:bg-[#0D5552]"
                      >
                        Verify &amp; Manage Contacts
                      </Link>
                    }
                  />
                ) : (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#202B2B]">
                        {selectedIds.length} of {eligibleContacts.length} eligible selected
                      </span>
                      <div className="flex gap-3">
                        <button
                          type="button"
                          onClick={() => setSelectedIds(eligibleContacts.map((c) => c.id))}
                          className="font-semibold text-[#116B68] hover:underline"
                        >
                          Select All Eligible
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedIds([])}
                          className="text-[#697575] hover:text-[#202B2B]"
                        >
                          Clear
                        </button>
                      </div>
                    </div>

                    <div className="space-y-2">
                      {eligibleContacts.map((contact) => {
                        const checked = selectedIds.includes(contact.id);
                        return (
                          <label
                            key={contact.id}
                            className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors ${
                              checked
                                ? 'bg-[#F0FDFA] border-[#116B68]'
                                : 'bg-white border-[#DCE3E2] hover:bg-[#F6F8F8]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleContact(contact.id)}
                              className="mt-1 h-4 w-4 rounded border-[#CBD5E1] text-[#116B68] focus:ring-[#116B68]"
                            />
                            <div className="flex-1 min-w-0 space-y-1 text-xs">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-semibold text-[#202B2B]">
                                  {contact.contactName}
                                </span>
                                {contact.relationship && (
                                  <StatusBadge tone="neutral" size="sm">
                                    {contact.relationship}
                                  </StatusBadge>
                                )}
                                <StatusBadge tone="success" size="sm">
                                  Verified &amp; Consented
                                </StatusBadge>
                              </div>
                              <p className="text-[#697575] truncate">{contact.email}</p>
                              <div className="flex flex-wrap gap-1.5 pt-0.5">
                                <StatusBadge tone="primary" size="sm">
                                  SOS Alert: Email Ready
                                </StatusBadge>
                                <StatusBadge
                                  tone={contact.phoneVerified && contact.smsConsent ? 'success' : 'neutral'}
                                  size="sm"
                                >
                                  {contact.phoneVerified && contact.smsConsent
                                    ? 'Mobile SMS Ready'
                                    : 'Mobile Unverified / SMS Off'}
                                </StatusBadge>
                                <StatusBadge
                                  tone={contact.canViewLocation ? 'primary' : 'neutral'}
                                  size="sm"
                                >
                                  {contact.canViewLocation
                                    ? 'Location Permitted'
                                    : 'Location Hidden'}
                                </StatusBadge>
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Ineligible Contacts Disclosure */}
                {ineligibleContacts.length > 0 && (
                  <div className="pt-3 border-t border-[#EDF2F1] space-y-2">
                    <p className="text-xs font-semibold text-[#697575]">
                      Ineligible Contacts ({ineligibleContacts.length} — cannot receive SOS yet)
                    </p>
                    <div className="space-y-1.5">
                      {ineligibleContacts.map((c) => (
                        <div
                          key={c.id}
                          className="p-2.5 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] text-xs space-y-0.5"
                        >
                          <span className="font-medium text-[#202B2B]">
                            {c.contactName}
                            {c.relationship ? ` (${c.relationship})` : ''}
                          </span>
                          <p className="text-[#B45309]">{c.reasons.join(' • ')}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </Card>

              {/* STEP 2 & 3: Optional Location, Optional 112 & Activate */}
              <div className="lg:col-span-5 space-y-5">
                <Card padding="lg" className="space-y-4">
                  <CardHeader>
                    <CardTitle>Step 2 — Location &amp; 112 Options</CardTitle>
                  </CardHeader>

                  {/* Optional Location Consent */}
                  <div className="p-3.5 rounded-xl bg-[#F6F8F8] border border-[#DCE3E2] space-y-2 text-xs">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={shareLocation}
                        disabled={isLocating}
                        onChange={handleToggleLocationConsent}
                        className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
                      />
                      <div className="space-y-0.5">
                        <span className="font-semibold text-[#202B2B] block">
                          Share my browser location with permitted recipients
                        </span>
                        <span className="text-[#697575] block">
                          Coordinates are sent only to selected contacts who also have location visibility permission—never published publicly. Denying location still allows SOS activation.
                        </span>
                      </div>
                    </label>
                    {locationStatusMsg && (
                      <p className="text-[11px] font-medium text-[#116B68] pl-6">
                        {locationStatusMsg}
                      </p>
                    )}
                  </div>

                  {/* Optional Official 112 Workflow */}
                  <div className="p-3.5 rounded-xl bg-[#FDF2F2] border border-[#F5C2C2] space-y-2 text-xs">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={wantsOfficial112}
                        onChange={(e) => setWantsOfficial112(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-[#F5C2C2] text-[#E65D5D]"
                      />
                      <div className="space-y-0.5">
                        <span className="font-semibold text-[#991B1B] block">
                          I want to contact official emergency services (112)
                        </span>
                        <span className="text-[#7F1D1D] block">
                          Optional: unlocks a manual 112 dialer screen. Can be used alongside contacts OR alone without alerting trusted contacts.
                        </span>
                      </div>
                    </label>
                  </div>

                  <Input
                    id="sosNote"
                    type="text"
                    label="Optional Situation Note"
                    value={sosNote}
                    onChange={(e) => setSosNote(e.target.value)}
                    placeholder="e.g., Waiting outside station Gate 3"
                  />

                  <div className="pt-2 space-y-2">
                    <Button
                      variant="emergency"
                      fullWidth
                      disabled={isActivating}
                      isLoading={isActivating}
                      loadingText="Preparing SOS..."
                      onClick={() => void handleStartCountdown()}
                      className="min-h-[48px] text-base"
                    >
                      <Bell className="w-5 h-5 mr-2" />
                      <span>Activate Emergency SOS (5s Buffer)</span>
                    </Button>
                    <p className="text-[11px] text-center text-[#697575]">
                      Starts a 5-second false-alarm safeguard countdown before sending any emails.
                    </p>
                  </div>
                </Card>

                {/* Official Helplines Card */}
                <Card padding="md" className="space-y-3">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-[#E65D5D]" />
                    <h3 className="text-sm font-semibold text-[#202B2B]">
                      Official Helplines (Manual Device Dial)
                    </h3>
                  </div>
                  <div className="space-y-2 text-xs">
                    {helplines.map((line) => (
                      <a
                        key={line.number}
                        href={`tel:${line.number}`}
                        className="flex items-center justify-between p-2.5 rounded-lg border border-[#DCE3E2] hover:border-[#116B68] transition-colors"
                      >
                        <span className="text-[#202B2B] font-medium">{line.label}</span>
                        <span className="font-bold text-[#B91C1C]">{line.number}</span>
                      </a>
                    ))}
                  </div>
                </Card>
              </div>
            </div>
          )}

          {/* EMERGENCY HISTORY */}
          <Card padding="lg" className="space-y-4">
            <CardHeader className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="w-5 h-5 text-[#116B68]" />
                <CardTitle>Emergency History</CardTitle>
              </div>
              <span className="text-xs text-[#697575]">
                {history.length} {history.length === 1 ? 'record' : 'records'}
              </span>
            </CardHeader>

            {history.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck className="w-6 h-6 text-[#697575]" />}
                title="No emergency SOS events recorded"
                description="Activated, cancelled, and resolved Emergency SOS events and per-recipient delivery outcomes will appear here."
              />
            ) : (
              <div className="space-y-3">
                {history.map((ev) => (
                  <div
                    key={ev.id}
                    className="p-4 rounded-xl bg-[#F6F8F8] border border-[#DCE3E2] space-y-2.5 text-xs"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <StatusBadge tone={eventStatusTone(ev.status)} size="sm">
                          {formatEventStatusLabel(ev.status)}
                        </StatusBadge>
                        {ev.wantsOfficial112 && (
                          <StatusBadge tone="neutral" size="sm">
                            112 Selected
                          </StatusBadge>
                        )}
                        <StatusBadge tone="neutral" size="sm">
                          {ev.shareLocation ? 'Location Shared' : 'No Location'}
                        </StatusBadge>
                      </div>
                      <span className="text-[#697575] inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        {formatIndianDateTime(ev.activatedAt)}
                      </span>
                    </div>

                    <p className="text-[11px] text-[#697575] font-mono">ID: {ev.id}</p>

                    {(ev.recipients?.length ?? 0) > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {(ev.recipients ?? []).map((r) => (
                          <span
                            key={r.id}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white border border-[#DCE3E2] text-[11px]"
                          >
                            <span className="font-medium text-[#202B2B]">{r.contactName}:</span>
                            <StatusBadge tone={recipientStatusTone(r.deliveryStatus)} size="sm">
                              {formatEmailStatusLabel(r.deliveryStatus)}
                            </StatusBadge>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </>
      )}

      <Modal
        isOpen={Boolean(unknownRetryTarget)}
        onClose={() => setUnknownRetryTarget(null)}
        title="Confirm Email Retry (Potential Duplicate)"
        subtitle={unknownRetryTarget ? `${unknownRetryTarget.contactName} (${unknownRetryTarget.email})` : ''}
      >
        <div className="space-y-4">
          <Notification
            tone="warning"
            title="Previous email outcome is unconfirmed (UNKNOWN)"
            message="The earlier email submission timed out or returned an ambiguous provider response, so it may have already reached this contact. Retrying could deliver a duplicate Emergency SOS email."
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setUnknownRetryTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="emergency"
              size="sm"
              isLoading={Boolean(
                unknownRetryTarget && retryingRecipientId === `${unknownRetryTarget.recipientId}:EMAIL`
              )}
              loadingText="Retrying..."
              onClick={() => {
                if (unknownRetryTarget) {
                  void handleRetryRecipient(
                    unknownRetryTarget.eventId,
                    unknownRetryTarget.recipientId,
                    'EMAIL',
                    true
                  );
                }
              }}
            >
              Confirm &amp; Retry Email
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bell,
  CheckCircle2,
  Clock,
  HandHeart,
  History,
  LocateFixed,
  MapPin,
  MapPinOff,
  PhoneCall,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import {
  cancelEmergencyEventApi,
  cancelNearbyHelpRequestApi,
  confirmEmergencyEventApi,
  createEmergencyEventApi,
  createNearbyHelpRequestApi,
  getEligibleEmergencyContactsApi,
  getEmergencyEventByIdApi,
  getEmergencyEventsApi,
  getOwnerNearbyHelpByEventApi,
  postNearbyHelpMessageApi,
  resolveEmergencyEventApi,
  retryEmergencyRecipientApi,
  stopEmergencyLocationApi,
  updateEmergencyLocationApi,
} from '../services/api';
import type {
  EligibleContact,
  EmergencyEvent,
  IneligibleContact,
  NearbyHelpRequestOwnerView,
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
import { useHighAccuracyGps, type GpsFixReading } from '../hooks/useHighAccuracyGps';
import { WorkspaceNav } from '../components/layout/WorkspaceNav';
import { PushNotificationCard } from '../components/safety/PushNotificationCard';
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

  // Explicit required two-option location consent
  const [locationChoice, setLocationChoice] = useState<'SHARE' | 'DO_NOT_SHARE' | null>(null);
  const shareLocation = locationChoice === 'SHARE';
  const [isChooseContactsModalOpen, setIsChooseContactsModalOpen] = useState(false);
  const [isEmergencyHelpModalOpen, setIsEmergencyHelpModalOpen] = useState(false);
  const [quickSosLocStatus, setQuickSosLocStatus] = useState<'IDLE' | 'ACQUIRING' | 'SHARED' | 'UNAVAILABLE' | 'PERMISSION_REQUIRED'>('IDLE');
  const [locationCoords, setLocationCoords] = useState<{
    lat: number;
    lng: number;
    accuracy: number;
  } | null>(null);
  const [locationStatusMsg, setLocationStatusMsg] = useState<string | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const [sosNote, setSosNote] = useState('');

  // Optional Nearby Verified Helpers (within 1 km) request consent state
  const [requestNearbyHelpers, setRequestNearbyHelpers] = useState(false);
  const [nearbyConsentAccepted, setNearbyConsentAccepted] = useState(false);
  const [shareOwnerNameWithHelper, setShareOwnerNameWithHelper] = useState(false);
  const [shareOwnerPhoneWithHelper, setShareOwnerPhoneWithHelper] = useState(false);
  const [sharePreciseLocWithHelper, setSharePreciseLocWithHelper] = useState(true);
  const [nearbyHelpRequest, setNearbyHelpRequest] = useState<NearbyHelpRequestOwnerView | null>(null);
  const [isTriggeringNearby, setIsTriggeringNearby] = useState(false);
  const [isCancellingNearby, setIsCancellingNearby] = useState(false);
  const [helperChatInput, setHelperChatInput] = useState('');
  const [isSendingHelperMsg, setIsSendingHelperMsg] = useState(false);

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
  const [confirmResolveArmed, setConfirmResolveArmed] = useState(false);
  const resolveArmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resolvingLockRef = useRef(false);
  const resolvedEventIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setConfirmResolveArmed(false);
    if (resolveArmTimerRef.current) {
      clearTimeout(resolveArmTimerRef.current);
      resolveArmTimerRef.current = null;
    }
    return () => {
      if (resolveArmTimerRef.current) {
        clearTimeout(resolveArmTimerRef.current);
        resolveArmTimerRef.current = null;
      }
    };
  }, [activeEvent?.id]);
  const [isStoppingLocation, setIsStoppingLocation] = useState(false);
  const [notifyOnResolve, setNotifyOnResolve] = useState(true);
  const [retryingRecipientId, setRetryingRecipientId] = useState<string | null>(null);
  const [unknownRetryTarget, setUnknownRetryTarget] = useState<{
    eventId: string;
    recipientId: string;
    contactName: string;
    email: string;
  } | null>(null);

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const activationKeyRef = useRef<string | null>(null);
  const lastSosLocSentRef = useRef<{ lat: number; lng: number; ts: number } | null>(null);
  const pendingNearbyConfigRef = useRef<{
    enabled: boolean;
    consentAccepted: boolean;
    shareOwnerName: boolean;
    shareOwnerPhone: boolean;
    sharePreciseLocationAfterAccept: boolean;
  } | null>(null);
  const { subscribeRecipientStatus, subscribeSosCleared, subscribeNearbyHelpUpdates } =
    useEmergencyAlerts();

  useEffect(() => {
    const onOn = () => setIsOnline(true);
    const onOff = () => setIsOnline(false);
    window.addEventListener('online', onOn);
    window.addEventListener('offline', onOff);
    return () => {
      window.removeEventListener('online', onOn);
      window.removeEventListener('offline', onOff);
    };
  }, []);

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
        setActiveEvent(null);
        setNearbyHelpRequest(null);
      } else {
        setActiveEvent(liveEvent);
        setNearbyHelpRequest(eligRes.data.nearbyHelpRequest ?? null);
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
        if (res.success && !resolvedEventIdsRef.current.has(res.data.event.id)) {
          if (res.data.event.status === 'RESOLVED' || res.data.event.status === 'CANCELLED') {
            resolvedEventIdsRef.current.add(res.data.event.id);
            setActiveEvent(null);
          } else {
            setActiveEvent(res.data.event);
          }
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
      if (activeEvent && payload.eventId === activeEvent.id && !resolvedEventIdsRef.current.has(activeEvent.id)) {
        void getEmergencyEventByIdApi(activeEvent.id).then((res) => {
          if (res.success && !resolvedEventIdsRef.current.has(res.data.event.id)) {
            if (res.data.event.status === 'RESOLVED' || res.data.event.status === 'CANCELLED') {
              resolvedEventIdsRef.current.add(res.data.event.id);
              setActiveEvent(null);
            } else {
              setActiveEvent(res.data.event);
              if (res.data.nearbyHelpRequest !== undefined) {
                setNearbyHelpRequest(res.data.nearbyHelpRequest);
              }
            }
          }
        });
      }
      void getEmergencyEventsApi().then((histRes) => {
        if (histRes.success) setHistory(histRes.data);
      });
    });
  }, [activeEvent, subscribeRecipientStatus]);

  // Refresh if resolved or cancelled from another tab
  useEffect(() => {
    return subscribeSosCleared((payload) => {
      if (activeEvent && payload.eventId === activeEvent.id && (payload.reason === 'RESOLVED' || payload.reason === 'CANCELLED')) {
        setActiveEvent(null);
        setNearbyHelpRequest(null);
        void getEmergencyEventsApi().then((histRes) => {
          if (histRes.success) setHistory(histRes.data);
        });
      }
    });
  }, [activeEvent, subscribeSosCleared]);

  // Refresh nearby helper acceptance & coordination messages in real time
  useEffect(() => {
    return subscribeNearbyHelpUpdates((eventName, payload) => {
      if (!activeEvent) return;
      if (payload?.eventId && payload.eventId !== activeEvent.id) return;
      if (
        eventName === 'nearby-help:accepted' ||
        eventName === 'nearby-help:declined' ||
        eventName === 'nearby-help:message' ||
        eventName === 'nearby-help:cleared'
      ) {
        void getOwnerNearbyHelpByEventApi(activeEvent.id).then((res) => {
          if (res.success) setNearbyHelpRequest(res.data);
        });
      }
    });
  }, [activeEvent, subscribeNearbyHelpUpdates]);

  // Live high-accuracy GPS tracking while Active Emergency has LIVE location sharing enabled
  const sosSharingLive =
    Boolean(activeEvent) &&
    activeEvent!.status !== 'CONFIRMATION_PENDING' &&
    activeEvent!.status !== 'RESOLVED' &&
    activeEvent!.status !== 'CANCELLED' &&
    Boolean(activeEvent!.shareLocation) &&
    activeEvent!.locationSharingState !== 'STOPPED';

  const {
    gpsState: sosGpsState,
    gpsMessage: sosGpsMessage,
    retryGps: retrySosGps,
  } = useHighAccuracyGps({
    journeyId: sosSharingLive ? activeEvent!.id : null,
    sharingState: sosSharingLive ? 'LIVE' : activeEvent?.locationSharingState === 'STOPPED' ? 'STOPPED' : 'OFF',
    shareLocation: sosSharingLive,
    isOnline,
    onValidFix: (fix: GpsFixReading, forceImmediate: boolean) => {
      if (!activeEvent || !sosSharingLive) return;
      const prev = lastSosLocSentRef.current;
      if (!forceImmediate && prev && fix.capturedAtMs - prev.ts < 10000) {
        const dLat = (fix.lat - prev.lat) * 111320;
        const dLng = (fix.lng - prev.lng) * 111320;
        if (Math.hypot(dLat, dLng) < 15) return;
      }
      lastSosLocSentRef.current = { lat: fix.lat, lng: fix.lng, ts: fix.capturedAtMs };
      void updateEmergencyLocationApi(activeEvent.id, {
        lat: fix.lat,
        lng: fix.lng,
        accuracyMeters: fix.accuracyMeters,
        clientTimestamp: fix.clientTimestamp,
      }).then((res) => {
        if (res.success && !res.data.deduplicated) {
          setActiveEvent((cur) =>
            cur && cur.id === res.data.event.id
              ? { ...cur, ...res.data.event, recipients: cur.recipients }
              : cur
          );
        }
      });
    },
  });

  const handleConfirmDispatch = useCallback(async (eventId: string) => {
    setIsActivating(true);
    const res = await confirmEmergencyEventApi(eventId);
    setIsActivating(false);
    setCountdownSeconds(null);
    setPendingCountdownEventId(null);
    activationKeyRef.current = null;

    if (res.success) {
      setActiveEvent(res.data);
      let extraMsg = '';
      const cfg = pendingNearbyConfigRef.current;
      pendingNearbyConfigRef.current = null;
      if (
        cfg?.enabled &&
        cfg.consentAccepted &&
        res.data.locationLat !== null &&
        res.data.locationLng !== null
      ) {
        const helpRes = await createNearbyHelpRequestApi({
          eventId: res.data.id,
          lat: res.data.locationLat,
          lng: res.data.locationLng,
          accuracyMeters: res.data.locationAccuracyMeters,
          shareOwnerName: cfg.shareOwnerName,
          shareOwnerPhone: cfg.shareOwnerPhone,
          sharePreciseLocationAfterAccept: cfg.sharePreciseLocationAfterAccept,
          consentAccepted: true,
        });
        if (helpRes.success) {
          setNearbyHelpRequest(helpRes.data.request);
          extraMsg = ` ${helpRes.message || ''}`;
        } else {
          extraMsg = ` (Nearby helpers: ${helpRes.error})`;
        }
      }
      setSuccessMessage(
        ((res.data.recipients?.length ?? 0) > 0
          ? `Emergency SOS confirmed. Alerts queued for ${res.data.recipients?.length} selected contact(s).`
          : '112 dial workflow active. Tap Call 112 below to place the official call.') + extraMsg
      );
      const histRes = await getEmergencyEventsApi();
      if (histRes.success) setHistory(histRes.data);
    } else {
      pendingNearbyConfigRef.current = null;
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

  const handleSelectLocationChoice = (choice: 'SHARE' | 'DO_NOT_SHARE') => {
    setLocationChoice(choice);

    if (choice === 'DO_NOT_SHARE') {
      setLocationCoords(null);
      setRequestNearbyHelpers(false);
      setLocationStatusMsg('Live location sharing is OFF. Your SOS will not include GPS coordinates.');
      return;
    }

    if (!navigator.geolocation) {
      setLocationCoords(null);
      setLocationStatusMsg(
        'Browser geolocation is unavailable on this device. You can still send SOS without pretending location is shared.'
      );
      return;
    }

    setIsLocating(true);
    setLocationStatusMsg('Requesting browser GPS permission...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsLocating(false);
        setLocationCoords({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Math.round(pos.coords.accuracy),
        });
        setLocationStatusMsg(
          `GPS permission granted (${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)} • ±${Math.round(pos.coords.accuracy)}m). Live updates will run while SOS stays active.`
        );
      },
      (err) => {
        setIsLocating(false);
        setLocationCoords(null);
        setLocationStatusMsg(
          `Location permission denied or unavailable (${err.message}). Retry GPS or choose "Do not share my location".`
        );
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }
    );
  };

  const handleStartCountdown = async () => {
    if (isActivating || pendingCountdownEventId) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    if (locationChoice === null) {
      setErrorMessage(
        'Please explicitly choose "Share my live location" OR "Do not share my location" before activating Emergency SOS.'
      );
      return;
    }

    let resolvedCoords = locationCoords;
    if (locationChoice === 'SHARE' && !resolvedCoords) {
      if (!navigator.geolocation) {
        setErrorMessage(
          'Browser geolocation is unavailable on this device. Switch to "Do not share my location" to send SOS without GPS.'
        );
        return;
      }
      setIsLocating(true);
      setLocationStatusMsg('Acquiring current GPS fix before activating SOS...');
      resolvedCoords = await new Promise<{ lat: number; lng: number; accuracy: number } | null>(
        (resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              resolve({
                lat: Number(pos.coords.latitude.toFixed(6)),
                lng: Number(pos.coords.longitude.toFixed(6)),
                accuracy: Math.round(pos.coords.accuracy),
              });
            },
            () => resolve(null),
            { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 }
          );
        }
      );
      setIsLocating(false);
      if (!resolvedCoords) {
        setLocationStatusMsg(
          'GPS permission denied, unavailable, or timed out. Retry GPS or select "Do not share my location".'
        );
        setErrorMessage(
          'Unable to acquire your live GPS location. Please allow location permission and retry, or select "Do not share my location" to continue without GPS.'
        );
        return;
      }
      setLocationCoords(resolvedCoords);
      setLocationStatusMsg(
        `GPS acquired (${resolvedCoords.lat.toFixed(4)}, ${resolvedCoords.lng.toFixed(4)} • ±${resolvedCoords.accuracy}m).`
      );
    }

    if (selectedIds.length === 0 && !wantsOfficial112) {
      setErrorMessage(
        'Select at least one verified, consenting trusted contact OR check "I want to contact official emergency services (112)".'
      );
      return;
    }

    if (requestNearbyHelpers && (!nearbyConsentAccepted || !resolvedCoords)) {
      setErrorMessage(
        !resolvedCoords
          ? 'Nearby Verified Helpers (1 km) requires an active browser GPS position. Capture GPS under "Share my live location" or uncheck Nearby Verified Helpers.'
          : 'Confirm explicit consent to share a coarse 1 km help request with verified nearby helpers.'
      );
      return;
    }

    if (!activationKeyRef.current) {
      activationKeyRef.current = generateIdempotencyKey();
    }

    pendingNearbyConfigRef.current = requestNearbyHelpers
      ? {
          enabled: true,
          consentAccepted: nearbyConsentAccepted,
          shareOwnerName: shareOwnerNameWithHelper,
          shareOwnerPhone: shareOwnerPhoneWithHelper,
          sharePreciseLocationAfterAccept: sharePreciseLocWithHelper,
        }
      : null;

    setIsActivating(true);
    const res = await createEmergencyEventApi({
      idempotencyKey: activationKeyRef.current,
      selectedContactIds: selectedIds,
      wantsOfficial112,
      shareLocation: Boolean(shareLocation && resolvedCoords),
      locationLat: resolvedCoords?.lat ?? null,
      locationLng: resolvedCoords?.lng ?? null,
      locationAccuracyMeters: resolvedCoords?.accuracy ?? null,
      locationLabel: resolvedCoords
        ? `Lat ${resolvedCoords.lat}, Lng ${resolvedCoords.lng} (±${resolvedCoords.accuracy}m)`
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
      pendingNearbyConfigRef.current = null;
      setErrorMessage(res.error);
    }
  };

  const handleQuickSos = async (withLocation: boolean, customContactIds?: string[]) => {
    if (isActivating || activeEvent || pendingCountdownEventId) return;
    const targetIds =
      customContactIds && customContactIds.length > 0
        ? customContactIds
        : selectedIds.length > 0
          ? selectedIds
          : eligibleContacts.map((c) => c.id);

    if (targetIds.length === 0) {
      setErrorMessage('No eligible verified trusted contacts selected. Please add or select contacts first.');
      setIsChooseContactsModalOpen(true);
      return;
    }

    setErrorMessage(null);
    setSuccessMessage(null);
    if (!activationKeyRef.current) {
      activationKeyRef.current = generateIdempotencyKey();
    }

    setIsActivating(true);
    const createRes = await createEmergencyEventApi({
      idempotencyKey: activationKeyRef.current,
      selectedContactIds: targetIds,
      wantsOfficial112: false,
      shareLocation: withLocation,
      locationLat: null,
      locationLng: null,
      locationAccuracyMeters: null,
      locationLabel: null,
      note: sosNote.trim() || null,
      mode: 'CONFIRMATION_PENDING',
    });

    if (!createRes.success) {
      setIsActivating(false);
      activationKeyRef.current = null;
      setErrorMessage(createRes.error);
      return;
    }

    const confirmRes = await confirmEmergencyEventApi(createRes.data.id);
    setIsActivating(false);
    activationKeyRef.current = null;

    if (!confirmRes.success) {
      setErrorMessage(confirmRes.error);
      return;
    }

    setActiveEvent(confirmRes.data);
    setSuccessMessage(
      withLocation
        ? 'SOS activated! Alerting selected contacts while acquiring your live GPS location.'
        : 'SOS activated without location sharing. Alerting selected trusted contacts.'
    );
    void getEmergencyEventsApi().then((h) => {
      if (h.success) setHistory(h.data);
    });

    if (withLocation && navigator.geolocation) {
      setQuickSosLocStatus('ACQUIRING');
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = Number(pos.coords.latitude.toFixed(6));
          const lng = Number(pos.coords.longitude.toFixed(6));
          const acc = Math.round(pos.coords.accuracy);
          if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
            void updateEmergencyLocationApi(createRes.data.id, {
              lat,
              lng,
              accuracyMeters: acc,
            }).then((u) => {
              if (u.success) setQuickSosLocStatus('SHARED');
            });
          } else {
            setQuickSosLocStatus('UNAVAILABLE');
          }
        },
        (err) => {
          setQuickSosLocStatus(err.code === 1 ? 'PERMISSION_REQUIRED' : 'UNAVAILABLE');
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
      );
    } else if (withLocation) {
      setQuickSosLocStatus('UNAVAILABLE');
    } else {
      setQuickSosLocStatus('IDLE');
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
    pendingNearbyConfigRef.current = null;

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

  const handleStopSosLocation = async () => {
    if (!activeEvent || isStoppingLocation) return;
    setIsStoppingLocation(true);
    setErrorMessage(null);
    const res = await stopEmergencyLocationApi(activeEvent.id);
    setIsStoppingLocation(false);
    if (res.success) {
      lastSosLocSentRef.current = null;
      setActiveEvent((cur) =>
        cur ? { ...cur, ...res.data, recipients: cur.recipients } : cur
      );
      setSuccessMessage(
        res.message || 'Live SOS location sharing stopped. Recipients can no longer see live updates.'
      );
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleRequestNearbyHelpFromActive = async () => {
    if (!activeEvent || isTriggeringNearby) return;
    if (activeEvent.locationLat === null || activeEvent.locationLng === null) {
      setErrorMessage('Live GPS coordinates must be active before requesting nearby verified helpers within 1 km.');
      return;
    }
    setIsTriggeringNearby(true);
    setErrorMessage(null);
    const res = await createNearbyHelpRequestApi({
      eventId: activeEvent.id,
      lat: activeEvent.locationLat,
      lng: activeEvent.locationLng,
      accuracyMeters: activeEvent.locationAccuracyMeters,
      shareOwnerName: shareOwnerNameWithHelper,
      shareOwnerPhone: shareOwnerPhoneWithHelper,
      sharePreciseLocationAfterAccept: sharePreciseLocWithHelper,
      consentAccepted: true,
    });
    setIsTriggeringNearby(false);
    if (res.success) {
      setNearbyHelpRequest(res.data.request);
      setSuccessMessage(res.message || 'Nearby verified helper request recorded.');
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleCancelNearbyHelp = async () => {
    if (!nearbyHelpRequest || isCancellingNearby) return;
    setIsCancellingNearby(true);
    const res = await cancelNearbyHelpRequestApi(nearbyHelpRequest.id);
    setIsCancellingNearby(false);
    if (res.success) {
      setNearbyHelpRequest((prev) => (prev ? { ...prev, status: 'CANCELLED' } : null));
      setSuccessMessage(res.message || 'Nearby verified helper request cancelled and access revoked.');
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleSendOwnerHelperMsg = async () => {
    if (!nearbyHelpRequest || !helperChatInput.trim() || isSendingHelperMsg) return;
    setIsSendingHelperMsg(true);
    const res = await postNearbyHelpMessageApi(nearbyHelpRequest.id, helperChatInput.trim());
    setIsSendingHelperMsg(false);
    if (res.success) {
      setHelperChatInput('');
      setNearbyHelpRequest((prev) =>
        prev ? { ...prev, messages: [...prev.messages, res.data] } : null
      );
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
    if (!activeEvent || isResolving || resolvingLockRef.current) return;

    if (!confirmResolveArmed) {
      setConfirmResolveArmed(true);
      if (resolveArmTimerRef.current) clearTimeout(resolveArmTimerRef.current);
      resolveArmTimerRef.current = setTimeout(() => {
        setConfirmResolveArmed(false);
        resolveArmTimerRef.current = null;
      }, 2000);
      return;
    }

    if (resolveArmTimerRef.current) {
      clearTimeout(resolveArmTimerRef.current);
      resolveArmTimerRef.current = null;
    }
    setConfirmResolveArmed(false);
    resolvingLockRef.current = true;
    setIsResolving(true);
    setErrorMessage(null);

    try {
      const targetId = activeEvent.id;
      const res = await resolveEmergencyEventApi(targetId, notifyOnResolve);

      if (res.success) {
        resolvedEventIdsRef.current.add(targetId);
        lastSosLocSentRef.current = null;
        setActiveEvent(null);
      setNearbyHelpRequest(null);
      setSelectedIds([]);
      setSosNote('');
      setLocationChoice(null);
      setLocationCoords(null);
      setRequestNearbyHelpers(false);
      setNearbyConsentAccepted(false);
      const extra =
        notifyOnResolve && !res.data.alreadyResolved
          ? res.data.resolvedUpdateSentCount > 0
            ? ` Safe resolution update submitted to ${res.data.resolvedUpdateSentCount} alerted contact(s).`
            : res.data.resolvedUpdateFailedCount > 0
              ? ' (Safe-status email updates failed for notified contacts.)'
              : ''
          : '';
      setSuccessMessage(
        (res.message || 'Emergency event marked resolved.') + extra
      );
      const histRes = await getEmergencyEventsApi();
      if (histRes.success) setHistory(histRes.data);
    } else {
      setErrorMessage(res.error);
    }
    } finally {
      resolvingLockRef.current = false;
      setIsResolving(false);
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
            <h1 className="text-xl sm:text-2xl font-bold text-[#242B2A]">
              Emergency SOS Console
            </h1>
            <StatusBadge tone="emergency" size="sm">
              Recipient-Selected Alerts
            </StatusBadge>
          </div>
          <p className="text-xs sm:text-sm text-[#5E6866]">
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
            ? `Active channels: Verified Email notifications and SMS (${smsStatus.provider.toUpperCase()}) for verified, consenting contacts, plus manual 112 dialing. Browsers cannot automatically place 112 calls—dialing 112 requires your explicit tap.`
            : 'Active channels: Verified Email notifications (plus manual 112 dialing and optional 1 km Nearby Verified Helpers). SMS alerts are currently unavailable on this server. Browsers cannot automatically dispatch police to 112—dialing 112 requires your explicit tap.'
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
          {/* FOUR PRIMARY SOS ACTION BUTTONS */}
          {!activeEvent && !pendingCountdownEventId && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button
                type="button"
                disabled={isActivating}
                onClick={() => void handleQuickSos(true)}
                className="text-left p-5 rounded-2xl bg-[#E65D5D] hover:bg-[#D14949] text-white shadow-sm transition-colors disabled:opacity-60 flex items-start gap-4 min-h-[104px]"
              >
                <ShieldAlert className="w-7 h-7 flex-shrink-0 mt-0.5" />
                <div>
                  <div className="text-base font-bold tracking-tight">SOS + LIVE LOCATION</div>
                  <p className="text-xs text-white/90 mt-1">
                    Alert selected trusted contacts with my live location.
                  </p>
                  {quickSosLocStatus !== 'IDLE' && (
                    <span className="inline-block mt-2 text-[11px] font-semibold bg-black/20 px-2 py-0.5 rounded">
                      GPS: {quickSosLocStatus}
                    </span>
                  )}
                </div>
              </button>

              <button
                type="button"
                disabled={isActivating}
                onClick={() => void handleQuickSos(false)}
                className="text-left p-5 rounded-2xl bg-[#116B68] hover:bg-[#0D5552] text-white shadow-sm transition-colors disabled:opacity-60 flex items-start gap-4 min-h-[104px]"
              >
                <ShieldCheck className="w-7 h-7 flex-shrink-0 mt-0.5" />
                <div>
                  <div className="text-base font-bold tracking-tight">SOS WITHOUT LOCATION</div>
                  <p className="text-xs text-white/90 mt-1">
                    Alert selected trusted contacts without sharing my location.
                  </p>
                </div>
              </button>

              <button
                type="button"
                disabled={isActivating}
                onClick={() => setIsChooseContactsModalOpen(true)}
                className="text-left p-5 rounded-2xl bg-white hover:bg-[#FAF8F3] text-[#123C38] border-2 border-[#116B68]/30 shadow-sm transition-colors disabled:opacity-60 flex items-start gap-4 min-h-[104px]"
              >
                <Users className="w-7 h-7 text-[#116B68] flex-shrink-0 mt-0.5" />
                <div>
                  <div className="text-base font-bold tracking-tight">CHOOSE CONTACTS</div>
                  <p className="text-xs text-[#5E6866] mt-1">
                    Select who receives your SOS and whether to share location.
                  </p>
                </div>
              </button>

              <button
                type="button"
                disabled={isActivating}
                onClick={() => setIsEmergencyHelpModalOpen(true)}
                className="text-left p-5 rounded-2xl bg-[#FAF8F3] hover:bg-[#F3EFE6] text-[#123C38] border-2 border-[#D8C5A0] shadow-sm transition-colors disabled:opacity-60 flex items-start gap-4 min-h-[104px]"
              >
                <PhoneCall className="w-7 h-7 text-[#123C38] flex-shrink-0 mt-0.5" />
                <div>
                  <div className="text-base font-bold tracking-tight">EMERGENCY &amp; NEARBY HELP</div>
                  <p className="text-xs text-[#5E6866] mt-1">
                    Call emergency services or request help within 1 km.
                  </p>
                </div>
              </button>
            </div>
          )}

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
                  <p className="text-xs text-[#5E6866]">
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

              {/* Live Location & Optional 112 Box */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="p-3.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold text-[#242B2A] flex items-center gap-1.5">
                      {activeEvent.shareLocation && activeEvent.locationSharingState !== 'STOPPED' ? (
                        <MapPin className="w-4 h-4 text-[#116B68]" />
                      ) : (
                        <MapPinOff className="w-4 h-4 text-[#5E6866]" />
                      )}
                      <span>Live SOS Location Sharing</span>
                    </p>
                    <StatusBadge
                      tone={
                        activeEvent.locationSharingState === 'STOPPED'
                          ? 'neutral'
                          : !activeEvent.shareLocation
                            ? 'neutral'
                            : sosGpsState === 'LIVE' &&
                                activeEvent.locationLat !== null &&
                                activeEvent.locationLng !== null
                              ? 'success'
                              : sosGpsState === 'DENIED'
                                ? 'emergency'
                                : 'warning'
                      }
                      size="sm"
                    >
                      {activeEvent.locationSharingState === 'STOPPED'
                        ? activeEvent.locationRevokedAt
                          ? 'REVOKED'
                          : 'STOPPED'
                        : !activeEvent.shareLocation
                          ? 'NOT_ENABLED'
                          : !isOnline
                            ? 'PAUSED'
                            : sosGpsState === 'DENIED'
                              ? 'FAILED'
                              : sosGpsState === 'UNAVAILABLE' || sosGpsState === 'TIMEOUT'
                                ? 'TEMPORARILY_UNAVAILABLE'
                                : sosGpsState === 'UPDATING' || isLocating
                                  ? 'ACQUIRING_LOCATION'
                                  : activeEvent.locationLat !== null &&
                                      activeEvent.locationLng !== null
                                    ? 'ACTIVE'
                                    : 'AWAITING_PERMISSION'}
                    </StatusBadge>
                  </div>

                  {activeEvent.shareLocation &&
                  activeEvent.locationSharingState !== 'STOPPED' &&
                  activeEvent.locationLat !== null &&
                  activeEvent.locationLng !== null ? (
                    <div className="space-y-1 text-[#475569]">
                      <p>
                        Coords: <span className="font-mono font-semibold">{activeEvent.locationLat.toFixed(5)}, {activeEvent.locationLng.toFixed(5)}</span>
                        {activeEvent.locationAccuracyMeters
                          ? ` (±${Math.round(activeEvent.locationAccuracyMeters)}m)`
                          : ''}
                      </p>
                      <p>
                        Last update:{' '}
                        <strong>
                          {formatIndianDateTime(activeEvent.locationUpdatedAt || activeEvent.activatedAt)}
                        </strong>
                      </p>
                      {sosGpsMessage && <p className="text-[11px] text-[#116B68]">{sosGpsMessage}</p>}
                    </div>
                  ) : (
                    <p className="text-[#5E6866]">
                      {activeEvent.locationSharingState === 'STOPPED'
                        ? 'Location sharing stopped by you and coordinates cleared.'
                        : 'No location coordinates shared in this event.'}
                    </p>
                  )}

                  {sosSharingLive && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isStoppingLocation}
                        isLoading={isStoppingLocation}
                        onClick={() => void handleStopSosLocation()}
                      >
                        <XCircle className="w-3.5 h-3.5 mr-1 text-[#B91C1C]" />
                        <span>Stop Sharing Location</span>
                      </Button>
                      {(sosGpsState === 'DENIED' || sosGpsState === 'TIMEOUT' || sosGpsState === 'UNAVAILABLE') && (
                        <Button size="sm" variant="outline" onClick={retrySosGps}>
                          <LocateFixed className="w-3.5 h-3.5 mr-1" />
                          <span>Retry GPS</span>
                        </Button>
                      )}
                    </div>
                  )}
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

              {/* Nearby Verified Helpers (within 1 km) Active Status & Coordination */}
              <div className="p-3.5 rounded-xl bg-[#F0FDFA] border border-[#CDE0D5] space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[#116B68]">
                    <HandHeart className="w-4 h-4" />
                    <span>Nearby Verified Helpers (Within 1 km)</span>
                  </div>
                  {nearbyHelpRequest && (
                    <StatusBadge
                      tone={
                        nearbyHelpRequest.status === 'ACCEPTED'
                          ? 'success'
                          : nearbyHelpRequest.status === 'SEARCHING'
                            ? 'warning'
                            : 'neutral'
                      }
                      size="sm"
                    >
                      {nearbyHelpRequest.status}
                    </StatusBadge>
                  )}
                </div>

                {!nearbyHelpRequest ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[#475569]">
                      No 1 km verified-helper request sent for this SOS.
                    </p>
                    {sosSharingLive &&
                      activeEvent.locationLat !== null &&
                      activeEvent.locationLng !== null && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isTriggeringNearby}
                          isLoading={isTriggeringNearby}
                          onClick={() => void handleRequestNearbyHelpFromActive()}
                        >
                          <HandHeart className="w-3.5 h-3.5 mr-1.5" />
                          <span>Request Nearby Verified Helpers</span>
                        </Button>
                      )}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {nearbyHelpRequest.noHelpersMessage && nearbyHelpRequest.status === 'SEARCHING' ? (
                      <p className="text-[#B45309] font-medium bg-white border border-[#FDE68A] rounded-lg p-2.5">
                        {nearbyHelpRequest.noHelpersMessage}
                      </p>
                    ) : nearbyHelpRequest.acceptedHelper ? (
                      <div className="p-2.5 rounded-lg bg-white border border-[#15803D] space-y-2">
                        <p className="font-semibold text-[#15803D]">
                          Verified helper {nearbyHelpRequest.acceptedHelper.firstName} accepted at{' '}
                          {formatIndianDateTime(nearbyHelpRequest.acceptedHelper.acceptedAt)}.
                        </p>
                        <div className="space-y-1.5 max-h-32 overflow-y-auto">
                          {nearbyHelpRequest.messages.map((m) => (
                            <div key={m.id} className="p-1.5 rounded bg-[#FAF8F3]">
                              <span className="font-semibold text-[#116B68]">
                                {m.senderRole === 'OWNER' ? 'You' : `${m.senderLabel} (Helper)`}:
                              </span>{' '}
                              <span>{m.message}</span>
                            </div>
                          ))}
                        </div>
                        <div className="flex gap-2">
                          <Input
                            id="owner-helper-msg"
                            type="text"
                            value={helperChatInput}
                            onChange={(e) => setHelperChatInput(e.target.value)}
                            placeholder="Send short update to accepted helper..."
                          />
                          <Button
                            size="sm"
                            variant="primary"
                            isLoading={isSendingHelperMsg}
                            onClick={() => void handleSendOwnerHelperMsg()}
                          >
                            <Send className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1 text-[#242B2A]">
                        <p>
                          Alerted <strong>{nearbyHelpRequest.helperNotifiedCount}</strong> verified helper(s) within 1 km (expires{' '}
                          {formatIndianDateTime(nearbyHelpRequest.expiresAt)}).
                        </p>
                        <p className="text-[11px] text-[#475569]">
                          Push accepted by browser service: {nearbyHelpRequest.pushAcceptedCount ?? 0} &bull; Declined: {nearbyHelpRequest.declinedCount ?? 0} &bull; Push unavailable/unsubscribed: {nearbyHelpRequest.pushUnavailableCount ?? 0} &bull; Push failed: {nearbyHelpRequest.pushFailedCount ?? 0}
                        </p>
                      </div>
                    )}

                    {(nearbyHelpRequest.status === 'SEARCHING' || nearbyHelpRequest.status === 'ACCEPTED') && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isCancellingNearby}
                        isLoading={isCancellingNearby}
                        onClick={() => void handleCancelNearbyHelp()}
                      >
                        Cancel Nearby Helper Request
                      </Button>
                    )}
                  </div>
                )}
              </div>

              {/* Per-Recipient Delivery & Acknowledgement Statuses */}
              <div className="space-y-2.5">
                <h3 className="text-sm font-semibold text-[#242B2A]">
                  Selected Recipients ({activeEvent.recipients?.length ?? 0})
                </h3>

                {(activeEvent.recipients?.length ?? 0) === 0 ? (
                  <p className="text-xs text-[#5E6866]">
                    No trusted contacts were selected for this event (112 dial workflow only).
                  </p>
                ) : (
                  <div className="space-y-2">
                    {(activeEvent.recipients ?? []).map((rec) => (
                      <div
                        key={rec.id}
                        className="p-3.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-[#242B2A]">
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
                          <p className="text-[#5E6866]">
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
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#E5E0D5] bg-white text-[#116B68] font-medium hover:border-[#116B68]"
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
              <div className="pt-4 border-t border-[#EFECE4] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-xs text-[#242B2A] cursor-pointer">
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

                <div className="flex flex-col items-end gap-1.5">
                  <Button
                    variant="primary"
                    isLoading={isResolving}
                    loadingText="Resolving..."
                    onClick={() => void handleResolveEvent()}
                    className={confirmResolveArmed ? 'bg-[#E65D5D] hover:bg-[#D14949]' : ''}
                  >
                    <CheckCircle2 className="w-4 h-4 mr-1.5" />
                    <span>
                      {confirmResolveArmed ? 'CONFIRM — MARK RESOLVED' : 'Mark Emergency Resolved'}
                    </span>
                  </Button>
                  {confirmResolveArmed && (
                    <span className="text-xs font-semibold text-[#B91C1C]">
                      Tap again within 2 seconds to confirm that you are safe.
                    </span>
                  )}
                </div>
              </div>
            </Card>
          )}

          {/* NEW SOS ACTIVATION WORKFLOW (STEPS 1-3) */}
          {!activeEvent && countdownSeconds === null && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* STEP 1: Select Eligible Recipients */}
              <Card padding="lg" className="lg:col-span-7 space-y-5">
                <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#EFECE4]">
                  <div>
                    <CardTitle>Step 1 — Select SOS Recipients</CardTitle>
                    <p className="text-xs text-[#5E6866] mt-0.5">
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
                    icon={<Users className="w-6 h-6 text-[#5E6866]" />}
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
                      <span className="font-medium text-[#242B2A]">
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
                          className="text-[#5E6866] hover:text-[#242B2A]"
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
                                : 'bg-white border-[#E5E0D5] hover:bg-[#FAF8F3]'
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
                                <span className="text-sm font-semibold text-[#242B2A]">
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
                              <p className="text-[#5E6866] truncate">{contact.email}</p>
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
                  <div className="pt-3 border-t border-[#EFECE4] space-y-2">
                    <p className="text-xs font-semibold text-[#5E6866]">
                      Ineligible Contacts ({ineligibleContacts.length} — cannot receive SOS yet)
                    </p>
                    <div className="space-y-1.5">
                      {ineligibleContacts.map((c) => (
                        <div
                          key={c.id}
                          className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] text-xs space-y-0.5"
                        >
                          <span className="font-medium text-[#242B2A]">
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

                  {/* Explicit 2-Choice Location Sharing Consent */}
                  <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] space-y-2.5 text-xs">
                    <p className="font-semibold text-[#242B2A]">
                      Live GPS Location Sharing (Select One) *
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={isLocating}
                        onClick={() => handleSelectLocationChoice('SHARE')}
                        className={`text-left p-2.5 rounded-lg border transition-colors ${
                          locationChoice === 'SHARE'
                            ? 'bg-[#F0FDFA] border-[#116B68] text-[#116B68]'
                            : 'bg-white border-[#E5E0D5] text-[#242B2A] hover:border-[#116B68]'
                        }`}
                      >
                        <span className="font-semibold block">Share my live location</span>
                        <span className="text-[11px] text-[#5E6866] block mt-0.5">
                          Continuously updates only selected contacts permitted to view location.
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={isLocating}
                        onClick={() => handleSelectLocationChoice('DO_NOT_SHARE')}
                        className={`text-left p-2.5 rounded-lg border transition-colors ${
                          locationChoice === 'DO_NOT_SHARE'
                            ? 'bg-[#EFECE4] border-[#475569] text-[#242B2A]'
                            : 'bg-white border-[#E5E0D5] text-[#5E6866] hover:border-[#475569]'
                        }`}
                      >
                        <span className="font-semibold block">Do not share my location</span>
                        <span className="text-[11px] text-[#5E6866] block mt-0.5">
                          Send SOS alerts without GPS coordinates.
                        </span>
                      </button>
                    </div>
                    {locationStatusMsg && (
                      <p className="text-[11px] font-medium text-[#116B68]">
                        {locationStatusMsg}
                      </p>
                    )}
                  </div>

                  {/* Optional Request Help from Nearby Verified Helpers (within 1 km) */}
                  <div className="p-3.5 rounded-xl bg-[#F0FDFA] border border-[#CDE0D5] space-y-2 text-xs">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={requestNearbyHelpers}
                        onChange={(e) => {
                          setRequestNearbyHelpers(e.target.checked);
                          if (e.target.checked && locationChoice !== 'SHARE') {
                            handleSelectLocationChoice('SHARE');
                          }
                        }}
                        className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
                      />
                      <div className="space-y-0.5">
                        <span className="font-semibold text-[#116B68] block">
                          Request help from nearby verified helpers (within 1 km)
                        </span>
                        <span className="text-[#475569] block">
                          Optional: sends a privacy-redacted distance alert (~XXX m away) only to admin-verified, opted-in AbhayaSakhi helpers within 1 km. Phone, email, and home address stay hidden.
                        </span>
                      </div>
                    </label>

                    {requestNearbyHelpers && (
                      <div className="pl-6 space-y-1.5 pt-1 border-t border-[#CDE0D5]">
                        <label className="flex items-start gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={nearbyConsentAccepted}
                            onChange={(e) => setNearbyConsentAccepted(e.target.checked)}
                            className="mt-0.5 h-3.5 w-3.5"
                          />
                          <span className="font-medium text-[#242B2A]">
                            I explicitly consent to request help within 1 km (never implies police/112 dispatch).
                          </span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer text-[#475569]">
                          <input
                            type="checkbox"
                            checked={shareOwnerNameWithHelper}
                            onChange={(e) => setShareOwnerNameWithHelper(e.target.checked)}
                            className="h-3.5 w-3.5"
                          />
                          <span>Reveal my first name to the helper who accepts</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer text-[#475569]">
                          <input
                            type="checkbox"
                            checked={sharePreciseLocWithHelper}
                            onChange={(e) => setSharePreciseLocWithHelper(e.target.checked)}
                            className="h-3.5 w-3.5"
                          />
                          <span>Share precise live GPS only after a helper accepts</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer text-[#475569]">
                          <input
                            type="checkbox"
                            checked={shareOwnerPhoneWithHelper}
                            onChange={(e) => setShareOwnerPhoneWithHelper(e.target.checked)}
                            className="h-3.5 w-3.5"
                          />
                          <span>Also allow accepted helper to see my phone number</span>
                        </label>
                      </div>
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
                    <p className="text-[11px] text-center text-[#5E6866]">
                      Starts a 5-second false-alarm safeguard countdown before sending any emails.
                    </p>
                  </div>
                </Card>

                {/* Official Helplines Card */}
                <Card padding="md" className="space-y-3">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-[#E65D5D]" />
                    <h3 className="text-sm font-semibold text-[#242B2A]">
                      Official Helplines (Manual Device Dial)
                    </h3>
                  </div>
                  <div className="space-y-2 text-xs">
                    {helplines.map((line) => (
                      <a
                        key={line.number}
                        href={`tel:${line.number}`}
                        className="flex items-center justify-between p-2.5 rounded-lg border border-[#E5E0D5] hover:border-[#116B68] transition-colors"
                      >
                        <span className="text-[#242B2A] font-medium">{line.label}</span>
                        <span className="font-bold text-[#B91C1C]">{line.number}</span>
                      </a>
                    ))}
                  </div>
                </Card>
              </div>
            </div>
          )}

          {/* WEB PUSH SUBSCRIPTION MANAGEMENT */}
          <PushNotificationCard title="Browser Push Emergency Alerts on This Device" />

          {/* EMERGENCY HISTORY */}
          <Card padding="lg" className="space-y-4">
            <CardHeader className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="w-5 h-5 text-[#116B68]" />
                <CardTitle>Emergency History</CardTitle>
              </div>
              <span className="text-xs text-[#5E6866]">
                {history.length} {history.length === 1 ? 'record' : 'records'}
              </span>
            </CardHeader>

            {history.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck className="w-6 h-6 text-[#5E6866]" />}
                title="No emergency SOS events recorded"
                description="Activated, cancelled, and resolved Emergency SOS events and per-recipient delivery outcomes will appear here."
              />
            ) : (
              <div className="space-y-3">
                {history.map((ev) => (
                  <div
                    key={ev.id}
                    className="p-4 rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] space-y-2.5 text-xs"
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
                      <span className="text-[#5E6866] inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        {formatIndianDateTime(ev.activatedAt)}
                      </span>
                    </div>

                    <p className="text-[11px] text-[#5E6866] font-mono">ID: {ev.id}</p>

                    {(ev.recipients?.length ?? 0) > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {(ev.recipients ?? []).map((r) => (
                          <span
                            key={r.id}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white border border-[#E5E0D5] text-[11px]"
                          >
                            <span className="font-medium text-[#242B2A]">{r.contactName}:</span>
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

      {/* BUTTON 3 MODAL — CHOOSE CONTACTS */}
      <Modal
        isOpen={isChooseContactsModalOpen}
        onClose={() => setIsChooseContactsModalOpen(false)}
        title="Choose Contacts & Location"
      >
        <div className="space-y-4 text-sm">
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="font-semibold text-[#123C38]">Step A — Eligible Trusted Contacts</span>
              {eligibleContacts.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(
                      selectedIds.length === eligibleContacts.length
                        ? []
                        : eligibleContacts.map((c) => c.id)
                    )
                  }
                  className="text-xs font-semibold text-[#116B68] underline"
                >
                  {selectedIds.length === eligibleContacts.length ? 'Clear All' : 'Select All'}
                </button>
              )}
            </div>
            {eligibleContacts.length === 0 ? (
              <p className="text-xs text-[#B91C1C]">
                No eligible verified contacts found. Add and verify contacts in Trusted Contacts first.
              </p>
            ) : (
              <div className="max-h-44 overflow-y-auto space-y-1.5 border border-[#E5E0D5] rounded-xl p-2.5 bg-[#FAF8F3]">
                {eligibleContacts.map((c) => {
                  const checked = selectedIds.includes(c.id);
                  return (
                    <label
                      key={c.id}
                      className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white border border-[#EFECE4] cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedIds((prev) =>
                              checked ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                            )
                          }
                          className="w-4 h-4 accent-[#116B68]"
                        />
                        <div>
                          <div className="font-medium text-[#123C38]">{c.contactName}</div>
                          <div className="text-[11px] text-[#5E6866]">{c.relationship || 'Trusted Contact'}</div>
                        </div>
                      </div>
                      <StatusBadge tone="success" size="sm">Verified</StatusBadge>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <span className="font-semibold text-[#123C38] block mb-2">Step B — Location</span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setLocationChoice('SHARE')}
                className={`p-2.5 rounded-xl border text-xs font-semibold ${
                  locationChoice === 'SHARE'
                    ? 'border-[#116B68] bg-[#E8F0EB] text-[#116B68]'
                    : 'border-[#E5E0D5] bg-white text-[#5E6866]'
                }`}
              >
                1. Share live location
              </button>
              <button
                type="button"
                onClick={() => setLocationChoice('DO_NOT_SHARE')}
                className={`p-2.5 rounded-xl border text-xs font-semibold ${
                  locationChoice !== 'SHARE'
                    ? 'border-[#116B68] bg-[#E8F0EB] text-[#116B68]'
                    : 'border-[#E5E0D5] bg-white text-[#5E6866]'
                }`}
              >
                2. Do not share location
              </button>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] text-xs text-[#242B2A]">
            <strong>Summary:</strong> {selectedIds.length} contact(s) selected ·{' '}
            {locationChoice === 'SHARE' ? 'Live location will be shared' : 'No location shared'}
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" onClick={() => setIsChooseContactsModalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={selectedIds.length === 0 || isActivating}
              onClick={() => {
                setIsChooseContactsModalOpen(false);
                void handleQuickSos(locationChoice === 'SHARE', selectedIds);
              }}
              className="bg-[#E65D5D] hover:bg-[#D14949] text-white"
            >
              Activate SOS
            </Button>
          </div>
        </div>
      </Modal>

      {/* BUTTON 4 MODAL — EMERGENCY (112) & NEARBY HELP */}
      <Modal
        isOpen={isEmergencyHelpModalOpen}
        onClose={() => setIsEmergencyHelpModalOpen(false)}
        title="Emergency Services & Nearby Help"
      >
        <div className="space-y-4 text-sm">
          <div className="p-4 rounded-xl bg-[#FDF2F2] border border-[#E65D5D]/40 space-y-2">
            <div className="font-bold text-[#991B1B]">Option A — Official Emergency Service (112)</div>
            <p className="text-xs text-[#5E6866]">
              112 is India&apos;s official emergency helpline. Tapping Call 112 opens your phone dialler; you must place the call yourself. Coordinates are not automatically sent to 112.
            </p>
            <a
              href="tel:112"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#E65D5D] hover:bg-[#D14949] text-white font-semibold text-xs"
            >
              <PhoneCall className="w-4 h-4" />
              <span>Call 112</span>
            </a>
          </div>

          <div className="p-4 rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] space-y-2">
            <div className="font-bold text-[#123C38]">Option B — Nearby Verified Helpers (Within 1 km)</div>
            <p className="text-xs text-[#5E6866]">
              Requests help from verified, opted-in AbhayaSakhi helpers within a strict 1 km radius using a fresh GPS fix and your explicit consent.
            </p>
            <Button
              variant="primary"
              onClick={() => {
                setIsEmergencyHelpModalOpen(false);
                setRequestNearbyHelpers(true);
              }}
            >
              Configure 1 km Nearby Helpers
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

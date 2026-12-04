import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  LocateFixed,
  Mail,
  Navigation,
  Pause,
  Play,
  Plus,
  ShieldAlert,
  Square,
  Users,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import {
  addJourneyRecipientApi,
  createLiveJourneyApi,
  evaluateJourneyStatusApi,
  extendJourneyEtaApi,
  finishLiveJourneyApi,
  getEligibleJourneyContactsApi,
  getJourneyDetailsApi,
  getLiveJourneysApi,
  recordLiveCheckInApi,
  revokeJourneyRecipientApi,
  sendJourneyLocationApi,
  startDraftJourneyApi,
  updateJourneySharingApi,
} from '../services/api';
import type {
  EligibleJourneyContact,
  IneligibleJourneyContact,
  JourneyDetails,
  JourneySession,
  JourneyStatus,
} from '../types/auth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useHighAccuracyGps, type GpsFixReading } from '../hooks/useHighAccuracyGps';
import { WorkspaceNav } from '../components/layout/WorkspaceNav';
import { JourneyLiveMap } from '../components/safety/JourneyLiveMap';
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
  Select,
  StatusBadge,
} from '../components/ui';
import { formatIndianDateTime } from '../utils/formatters';
import { searchOpenStreetMapPlaces } from '../utils/mapConfig';
import type { GeocodeResult } from '../types/auth';

function toLocalDateTimeInput(offsetMinutes: number): string {
  const d = new Date(Date.now() + offsetMinutes * 60 * 1000);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function statusTone(status: JourneyStatus) {
  if (status === 'COMPLETED') return 'success' as const;
  if (status === 'CANCELLED' || status === 'DRAFT') return 'neutral' as const;
  if (status === 'ESCALATED') return 'emergency' as const;
  if (status === 'OVERDUE_WARNING') return 'warning' as const;
  return 'primary' as const;
}

export const JourneyGuardianPage: React.FC = () => {
  useDocumentTitle('Live Journey Guardian');

  const [currentJourney, setCurrentJourney] = useState<JourneySession | null>(null);
  const [details, setDetails] = useState<JourneyDetails | null>(null);
  const [history, setHistory] = useState<JourneySession[]>([]);
  const [eligibleContacts, setEligibleContacts] = useState<EligibleJourneyContact[]>([]);
  const [ineligibleContacts, setIneligibleContacts] = useState<IneligibleJourneyContact[]>([]);

  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Real-time & Geolocation Status
  const [socketConnected, setSocketConnected] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lastSentRef = useRef<{ lat: number; lng: number; accuracyMeters: number; ts: number } | null>(null);

  // Create Journey Modal
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [originLabel, setOriginLabel] = useState('');
  const [originCoords, setOriginCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [originSuggestions, setOriginSuggestions] = useState<GeocodeResult[]>([]);
  const [isSearchingOrigin, setIsSearchingOrigin] = useState(false);
  const [destinationLabel, setDestinationLabel] = useState('');
  const [destCoords, setDestCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [destSuggestions, setDestSuggestions] = useState<GeocodeResult[]>([]);
  const [isSearchingDest, setIsSearchingDest] = useState(false);
  const [notes, setNotes] = useState('');
  const [departureInput, setDepartureInput] = useState(() => toLocalDateTimeInput(0));
  const [etaInput, setEtaInput] = useState(() => toLocalDateTimeInput(45));
  const [intervalMinutes, setIntervalMinutes] = useState('15');
  const [gracePeriodMinutes, setGracePeriodMinutes] = useState('10');
  const [autoEscalate, setAutoEscalate] = useState(true);
  const [shareLocationConsent, setShareLocationConsent] = useState(false);
  const [shareDestination, setShareDestination] = useState(true);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);

  // Extend ETA Modal
  const [isExtendOpen, setIsExtendOpen] = useState(false);
  const [extendMinutes, setExtendMinutes] = useState('15');
  const [addContactId, setAddContactId] = useState('');

  const loadWorkspace = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    const [jRes, eligRes] = await Promise.all([
      getLiveJourneysApi(),
      getEligibleJourneyContactsApi(),
    ]);
    setIsLoading(false);

    if (jRes.success) {
      setCurrentJourney(jRes.data.currentJourney);
      setHistory(jRes.data.history);
      if (jRes.data.currentJourney) {
        const detRes = await getJourneyDetailsApi(jRes.data.currentJourney.id);
        if (detRes.success) {
          setDetails(detRes.data);
        }
      } else {
        setDetails(null);
      }
    } else {
      setErrorMessage(jRes.error);
    }

    if (eligRes.success) {
      setEligibleContacts(eligRes.data.eligibleContacts);
      setIneligibleContacts(eligRes.data.ineligibleContacts);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  // Monitor browser network connectivity & coordinate freshness ticker
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const timer = setInterval(() => setNowMs(Date.now()), 10000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      clearInterval(timer);
    };
  }, []);

  // Real-time Socket.IO connection for active journey owner
  useEffect(() => {
    if (!currentJourney) {
      setSocketConnected(false);
      return;
    }

    const socket: Socket = io('/', {
      path: '/socket.io',
      withCredentials: true,
      auth: { role: 'owner', journeyId: currentJourney.id },
      reconnectionAttempts: 5,
    });

    socket.on('connect', () => setSocketConnected(true));
    socket.on('disconnect', () => setSocketConnected(false));
    socket.on('connect_error', () => setSocketConnected(false));

    socket.on(
      'journey:location',
      (payload: {
        lat: number;
        lng: number;
        heading?: number | null;
        accuracyMeters: number | null;
        updatedAt: string;
      }) => {
        setCurrentJourney((prev) =>
          prev
            ? {
                ...prev,
                lastLat: payload.lat,
                lastLng: payload.lng,
                lastHeading: payload.heading ?? prev.lastHeading ?? null,
                lastAccuracyMeters: payload.accuracyMeters,
                lastLocationAt: payload.updatedAt,
              }
            : prev
        );
        setDetails((prev) =>
          prev
            ? {
                ...prev,
                journey: {
                  ...prev.journey,
                  lastLat: payload.lat,
                  lastLng: payload.lng,
                  lastHeading: payload.heading ?? prev.journey.lastHeading ?? null,
                  lastAccuracyMeters: payload.accuracyMeters,
                  lastLocationAt: payload.updatedAt,
                },
                points: [
                  ...prev.points,
                  {
                    id: `${Date.now()}`,
                    lat: payload.lat,
                    lng: payload.lng,
                    accuracyMeters: payload.accuracyMeters,
                    recordedAt: payload.updatedAt,
                  },
                ],
              }
            : prev
        );
      }
    );

    socket.on('journey:status', () => {
      void getJourneyDetailsApi(currentJourney.id).then((res) => {
        if (res.success) {
          setCurrentJourney(res.data.journey);
          setDetails(res.data);
        }
      });
    });

    return () => {
      socket.disconnect();
    };
  }, [currentJourney?.id]);

  // Periodic missed-ETA evaluation while journey is running
  useEffect(() => {
    if (!currentJourney || currentJourney.status === 'DRAFT') return;
    const t = setInterval(() => {
      const etaPassed = Date.now() > new Date(currentJourney.estimatedArrivalAt).getTime();
      if (etaPassed && (currentJourney.status === 'ACTIVE' || currentJourney.status === 'OVERDUE_WARNING')) {
        void evaluateJourneyStatusApi(currentJourney.id).then((res) => {
          if (res.success && res.data.status !== currentJourney.status) {
            setCurrentJourney(res.data);
            void getJourneyDetailsApi(currentJourney.id).then((d) => {
              if (d.success) setDetails(d.data);
            });
          }
        });
      }
    }, 15000);
    return () => clearInterval(t);
  }, [currentJourney]);

  const {
    gpsState,
    gpsStateSetter,
    gpsMessage,
    setGpsMessage,
    retryGps,
  } = useHighAccuracyGps({
    journeyId: currentJourney?.id ?? null,
    sharingState: currentJourney?.sharingState ?? null,
    shareLocation: Boolean(currentJourney?.shareLocation),
    isOnline,
    onValidFix: (fix: GpsFixReading, forceImmediate: boolean) => {
      if (!currentJourney) return;
      const prev = lastSentRef.current;
      const accuracySignificantlyImproved =
        prev !== null && prev.accuracyMeters > 80 && fix.accuracyMeters <= prev.accuracyMeters * 0.5;

      if (
        !forceImmediate &&
        !accuracySignificantlyImproved &&
        prev &&
        fix.capturedAtMs - prev.ts < 15000 &&
        haversineMeters(prev.lat, prev.lng, fix.lat, fix.lng) < 15
      ) {
        return;
      }

      lastSentRef.current = {
        lat: fix.lat,
        lng: fix.lng,
        accuracyMeters: fix.accuracyMeters,
        ts: fix.capturedAtMs,
      };
      gpsStateSetter('UPDATING');
      void sendJourneyLocationApi(currentJourney.id, {
        lat: fix.lat,
        lng: fix.lng,
        heading: fix.heading,
        accuracyMeters: fix.accuracyMeters,
        clientTimestamp: fix.clientTimestamp,
      }).then((res) => {
        if (res.success) {
          gpsStateSetter('LIVE');
          setGpsMessage(
            fix.accuracyMeters > 150
              ? `Coarse network/Wi-Fi location (${fix.lat.toFixed(5)}, ${fix.lng.toFixed(5)} • ±${fix.accuracyMeters}m) — move near open sky for precise GPS.`
              : `Live GPS updated (${fix.lat.toFixed(5)}, ${fix.lng.toFixed(5)} • ±${fix.accuracyMeters}m).`
          );
          if (res.data.journey) {
            setCurrentJourney(res.data.journey);
          }
          if (res.data.point && !res.data.deduplicated) {
            setDetails((prevDetails) =>
              prevDetails
                ? {
                    ...prevDetails,
                    journey: res.data.journey,
                    points: prevDetails.points.some((p) => p.id === res.data.point!.id)
                      ? prevDetails.points
                      : [...prevDetails.points, res.data.point!],
                  }
                : prevDetails
            );
          }
        } else {
          gpsStateSetter('UNAVAILABLE');
          setGpsMessage(`Network/API issue updating location: ${res.error}`);
        }
      });
    },
  });

  useEffect(() => {
    if (!currentJourney || currentJourney.sharingState !== 'LIVE' || !currentJourney.shareLocation) {
      lastSentRef.current = null;
    }
  }, [currentJourney?.id, currentJourney?.sharingState, currentJourney?.shareLocation]);

  const handleOpenCreateModal = () => {
    setDepartureInput(toLocalDateTimeInput(0));
    setEtaInput(toLocalDateTimeInput(45));
    setOriginSuggestions([]);
    setDestSuggestions([]);
    setErrorMessage(null);
    setIsCreateOpen(true);
  };

  const handleSearchOriginPlace = async () => {
    const q = originLabel.trim();
    if (q.length < 2) return;
    setIsSearchingOrigin(true);
    const res = await searchOpenStreetMapPlaces(q);
    setIsSearchingOrigin(false);
    if (res.success) {
      setOriginSuggestions(res.results);
    }
  };

  const handleSearchDestinationPlace = async () => {
    const q = destinationLabel.trim();
    if (q.length < 2) return;
    setIsSearchingDest(true);
    const res = await searchOpenStreetMapPlaces(q);
    setIsSearchingDest(false);
    if (res.success) {
      setDestSuggestions(res.results);
    }
  };

  const handleCreateJourney = async (mode: 'DRAFT' | 'ACTIVE') => {
    if (isSubmitting) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    if (destinationLabel.trim().length < 2) {
      setErrorMessage('Destination must be at least 2 characters.');
      return;
    }

    const depDate = new Date(departureInput);
    const etaDate = new Date(etaInput);
    if (Number.isNaN(etaDate.getTime()) || etaDate.getTime() <= Date.now()) {
      setErrorMessage('Estimated arrival time must be a valid future date and time.');
      return;
    }

    setIsSubmitting(true);
    const res = await createLiveJourneyApi({
      title: title.trim() || null,
      originLabel: originLabel.trim() || null,
      destinationLabel: destinationLabel.trim(),
      originLat: originCoords?.lat ?? null,
      originLng: originCoords?.lng ?? null,
      destinationLat: destCoords?.lat ?? null,
      destinationLng: destCoords?.lng ?? null,
      notes: notes.trim() || null,
      expectedDepartureAt: Number.isNaN(depDate.getTime())
        ? new Date().toISOString()
        : depDate.toISOString(),
      estimatedArrivalAt: etaDate.toISOString(),
      intervalMinutes: Number(intervalMinutes),
      gracePeriodMinutes: Number(gracePeriodMinutes),
      autoEscalateOnMissedEta: autoEscalate,
      shareLocation: shareLocationConsent,
      shareDestinationWithRecipients: shareDestination,
      selectedContactIds,
      mode,
    });
    setIsSubmitting(false);

    if (res.success) {
      setIsCreateOpen(false);
      setTitle('');
      setOriginLabel('');
      setOriginCoords(null);
      setOriginSuggestions([]);
      setDestinationLabel('');
      setDestCoords(null);
      setDestSuggestions([]);
      setNotes('');
      setSelectedContactIds([]);
      const acceptedCount = res.data.notificationOutcome?.accepted ?? 0;
      const deliveredCount = res.data.notificationOutcome?.delivered ?? 0;
      const unknownCount = res.data.notificationOutcome?.unknown ?? 0;
      const failedCount = res.data.notificationOutcome?.failed ?? 0;
      const parts: string[] = [];
      if (acceptedCount > 0) parts.push(`${acceptedCount} accepted by provider`);
      if (deliveredCount > 0) parts.push(`${deliveredCount} confirmed delivered`);
      if (unknownCount > 0) parts.push(`${unknownCount} unconfirmed`);
      if (failedCount > 0) parts.push(`${failedCount} failed (check notification log)`);
      const outcomeMsg = parts.length > 0 ? ` Email alerts: ${parts.join(', ')}.` : '';
      setSuccessMessage(`${res.message || 'Journey saved.'}${outcomeMsg}`);
      await loadWorkspace();
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleStartDraft = async () => {
    if (!currentJourney || isSubmitting) return;
    setIsSubmitting(true);
    const res = await startDraftJourneyApi(currentJourney.id);
    setIsSubmitting(false);
    if (res.success) {
      setSuccessMessage('Journey started and live monitoring active.');
      await loadWorkspace();
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleSharingControl = async (action: 'pause' | 'resume' | 'stop') => {
    if (!currentJourney || isSubmitting) return;
    setIsSubmitting(true);
    const res = await updateJourneySharingApi(currentJourney.id, action);
    setIsSubmitting(false);
    if (res.success) {
      setSuccessMessage(
        action === 'stop'
          ? 'Location sharing stopped permanently and coordinates cleared.'
          : `Location sharing ${action === 'pause' ? 'paused' : 'resumed'}.`
      );
      await loadWorkspace();
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleCheckIn = async () => {
    if (!currentJourney || isSubmitting) return;
    setIsSubmitting(true);
    const res = await recordLiveCheckInApi(currentJourney.id, undefined, true);
    setIsSubmitting(false);
    if (res.success) {
      setSuccessMessage('Safety check-in recorded and recipients updated.');
      await loadWorkspace();
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleExtendEta = async (minutesToAdd: number) => {
    if (!currentJourney || isSubmitting) return;
    const baseMs = Math.max(Date.now(), new Date(currentJourney.estimatedArrivalAt).getTime());
    const nextEta = new Date(baseMs + minutesToAdd * 60 * 1000).toISOString();
    setIsSubmitting(true);
    const res = await extendJourneyEtaApi(
      currentJourney.id,
      nextEta,
      `Extended ETA by ${minutesToAdd} minutes`
    );
    setIsSubmitting(false);
    setIsExtendOpen(false);
    if (res.success) {
      setSuccessMessage(`Arrival time extended by ${minutesToAdd} minutes.`);
      await loadWorkspace();
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleFinishJourney = async (action: 'complete' | 'cancel') => {
    if (!currentJourney || isSubmitting) return;
    setIsSubmitting(true);
    const res = await finishLiveJourneyApi(currentJourney.id, action, action === 'complete');
    setIsSubmitting(false);
    if (res.success) {
      setSuccessMessage(
        action === 'complete' ? 'Arrival confirmed and journey completed.' : 'Journey cancelled.'
      );
      await loadWorkspace();
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleRevokeRecipient = async (recipientId: string) => {
    if (!currentJourney || isSubmitting) return;
    setIsSubmitting(true);
    const res = await revokeJourneyRecipientApi(currentJourney.id, recipientId);
    setIsSubmitting(false);
    if (res.success) {
      setSuccessMessage(res.message || 'Recipient access revoked immediately.');
      await loadWorkspace();
    } else {
      setErrorMessage(res.error);
    }
  };

  const handleAddLateRecipient = async () => {
    if (!currentJourney || !addContactId || isSubmitting) return;
    setIsSubmitting(true);
    const res = await addJourneyRecipientApi(currentJourney.id, addContactId);
    setIsSubmitting(false);
    if (res.success) {
      setAddContactId('');
      setSuccessMessage(`Granted journey monitoring access to ${res.data.contactName}.`);
      await loadWorkspace();
    } else {
      setErrorMessage(res.error);
    }
  };

  const activeRecipients = (details?.recipients ?? []).filter((r) => r.accessStatus === 'ACTIVE');
  const unusedEligible = eligibleContacts.filter(
    (c) => !activeRecipients.some((r) => r.trustedContactId === c.id)
  );

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      <WorkspaceNav />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold text-[#202B2B]">
              Live Journey Guardian
            </h1>
            <StatusBadge tone="primary" size="sm">
              GPS Consent + Real-Time Monitor
            </StatusBadge>
          </div>
          <p className="text-xs sm:text-sm text-[#697575]">
            Create journeys, share live browser GPS strictly with chosen verified contacts, check in, and handle missed-arrival safeguards.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/safety-map"
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-[#BFDCD6] bg-[#DCEFEB]/65 text-[#116B68] text-xs sm:text-sm font-semibold hover:bg-[#DCEFEB] transition-colors"
          >
            <Navigation className="w-4 h-4" />
            <span>View Safety Map</span>
          </Link>
          <Button
            variant="primary"
            disabled={Boolean(currentJourney) || isLoading}
            onClick={handleOpenCreateModal}
          >
            <Plus className="w-4 h-4 mr-1.5" />
            <span>{currentJourney ? 'Journey In Progress' : 'Create / Start Journey'}</span>
          </Button>
        </div>
      </div>

      <Notification
        tone="info"
        title="Browser GPS & Honest Background Tracking Scope"
        message="Live coordinates come strictly from your browser Geolocation API while this tab remains open and sharing is LIVE. Missing GPS updates alone never trigger police/112 dispatch; missed-ETA escalation notifies only your selected contacts after your chosen grace period."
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
          title="Journey Guardian Error"
          message={errorMessage}
          onDismiss={() => setErrorMessage(null)}
        />
      )}

      {isLoading ? (
        <LoadingState label="Loading Journey Guardian workspace..." />
      ) : (
        <>
          {/* ACTIVE OR DRAFT JOURNEY WORKSPACE */}
          {currentJourney && details ? (
            <div className="space-y-6">
              {(currentJourney.status === 'OVERDUE_WARNING' ||
                currentJourney.status === 'ESCALATED') && (
                <Card padding="md" className="border-2 border-[#E65D5D] bg-[#FDF2F2] space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-5 h-5 text-[#E65D5D] mt-0.5 flex-shrink-0" />
                      <div>
                        <p className="text-sm font-bold text-[#991B1B]">
                          {currentJourney.status === 'ESCALATED'
                            ? 'Missed Arrival Escalated to Authorized Contacts'
                            : 'Estimated Arrival Time Passed — Confirm Arrival or Extend ETA'}
                        </p>
                        <p className="text-xs text-[#7F1D1D]">
                          {currentJourney.status === 'ESCALATED'
                            ? 'Grace period elapsed; selected contacts were notified via email.'
                            : `Grace period: ${currentJourney.gracePeriodMinutes} min before optional contact notification.`}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="primary" onClick={() => void handleFinishJourney('complete')}>
                        Confirm Safe Arrival
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setIsExtendOpen(true)}>
                        Extend ETA
                      </Button>
                    </div>
                  </div>
                </Card>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Left: Status, Live Map & Controls */}
                <Card padding="lg" className="lg:col-span-8 space-y-5">
                  <CardHeader className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#EDF2F1]">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <CardTitle>
                          {currentJourney.title || currentJourney.destinationLabel}
                        </CardTitle>
                        <StatusBadge tone={statusTone(currentJourney.status)} size="sm">
                          {currentJourney.status}
                        </StatusBadge>
                        <StatusBadge
                          tone={
                            currentJourney.sharingState === 'LIVE'
                              ? 'success'
                              : currentJourney.sharingState === 'PAUSED'
                                ? 'warning'
                                : 'neutral'
                          }
                          size="sm"
                        >
                          Sharing: {currentJourney.sharingState}
                        </StatusBadge>
                      </div>
                      <p className="text-xs text-[#697575]">
                        {currentJourney.originLabel
                          ? `${currentJourney.originLabel} -> ${currentJourney.destinationLabel}`
                          : `Destination: ${currentJourney.destinationLabel}`}
                      </p>
                    </div>

                    <div className="flex flex-col items-end gap-1 text-[11px]">
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          socketConnected ? 'text-[#15803D]' : 'text-[#B45309]'
                        }`}
                      >
                        {socketConnected ? (
                          <Wifi className="w-3.5 h-3.5" />
                        ) : (
                          <WifiOff className="w-3.5 h-3.5" />
                        )}
                        <span>{socketConnected ? 'Socket Live' : 'Socket Disconnected'}</span>
                      </span>
                      <span className="inline-flex items-center gap-1 text-[#697575]">
                        <LocateFixed className="w-3.5 h-3.5" />
                        <span>GPS: {gpsState}</span>
                      </span>
                    </div>
                  </CardHeader>

                  {gpsMessage && (
                    <div
                      className={`text-xs font-medium px-3 py-2 rounded-lg border flex flex-wrap items-center justify-between gap-2 ${
                        gpsState === 'DENIED' ||
                        gpsState === 'TIMEOUT' ||
                        gpsState === 'OFFLINE' ||
                        gpsState === 'UNAVAILABLE'
                          ? 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]'
                          : 'text-[#116B68] bg-[#F0FDFA] border-[#BFDCD6]'
                      }`}
                    >
                      <span>{gpsMessage}</span>
                      {(gpsState === 'DENIED' || gpsState === 'TIMEOUT' || gpsState === 'UNAVAILABLE') && (
                        <button
                          type="button"
                          onClick={retryGps}
                          className="px-2.5 py-1 rounded bg-white border border-[#F59E0B] text-[#B45309] font-semibold hover:bg-[#FEF3C7]"
                        >
                          Retry GPS
                        </button>
                      )}
                    </div>
                  )}

                  {activeRecipients.length > 0 && (
                    <div className="px-3 py-2 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] text-xs text-[#202B2B]">
                      <strong>Currently able to view your location:</strong>{' '}
                      {currentJourney.sharingState === 'LIVE' || currentJourney.sharingState === 'PAUSED'
                        ? activeRecipients
                            .filter((r) => r.canViewLocation)
                            .map((r) => r.contactName)
                            .join(', ') || 'None (status-only contacts)'
                        : 'Nobody (GPS sharing is off/stopped)'}
                    </div>
                  )}

                  {/* Interactive Live Journey Map (OpenStreetMap + Leaflet) */}
                  <JourneyLiveMap
                    lat={currentJourney.lastLat ?? null}
                    lng={currentJourney.lastLng ?? null}
                    heading={currentJourney.lastHeading ?? null}
                    accuracyMeters={currentJourney.lastAccuracyMeters ?? null}
                    points={details.points}
                    originLat={currentJourney.originLat ?? null}
                    originLng={currentJourney.originLng ?? null}
                    originLabel={currentJourney.originLabel}
                    destinationLat={currentJourney.destinationLat ?? null}
                    destinationLng={currentJourney.destinationLng ?? null}
                    destinationLabel={currentJourney.destinationLabel}
                    sharingState={currentJourney.sharingState ?? 'OFF'}
                    updatedAt={currentJourney.lastLocationAt ?? null}
                    gpsWatcherStatus={gpsState}
                    stale={Boolean(
                      !isOnline ||
                        !socketConnected ||
                        gpsState === 'UNAVAILABLE' ||
                        gpsState === 'DENIED' ||
                        gpsState === 'TIMEOUT' ||
                        gpsState === 'OFFLINE' ||
                        currentJourney.sharingState === 'PAUSED' ||
                        (currentJourney.lastLocationAt &&
                          nowMs - Date.parse(currentJourney.lastLocationAt) > 60000)
                    )}
                    emptyLabel={
                      currentJourney.sharingState === 'STOPPED'
                        ? 'Location sharing stopped permanently.'
                        : currentJourney.shareLocation
                          ? 'Waiting for first browser coordinate fix...'
                          : 'Location sharing disabled for this journey.'
                    }
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div className="p-2.5 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2]">
                      <span className="text-[#697575] block">Estimated Arrival</span>
                      <span className="font-semibold text-[#202B2B]">
                        {formatIndianDateTime(currentJourney.estimatedArrivalAt)}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2]">
                      <span className="text-[#697575] block">Last Check-In</span>
                      <span className="font-semibold text-[#202B2B]">
                        {currentJourney.lastCheckInAt
                          ? formatIndianDateTime(currentJourney.lastCheckInAt)
                          : 'Not yet'}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2]">
                      <span className="text-[#697575] block">Escalation Grace</span>
                      <span className="font-semibold text-[#202B2B]">
                        {currentJourney.autoEscalateOnMissedEta
                          ? `${currentJourney.gracePeriodMinutes} min after ETA`
                          : 'Off'}
                      </span>
                    </div>
                  </div>

                  {/* Journey & Sharing Controls */}
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#EDF2F1]">
                    {currentJourney.status === 'DRAFT' ? (
                      <Button variant="primary" disabled={isSubmitting} onClick={() => void handleStartDraft()}>
                        <Play className="w-4 h-4 mr-1.5" />
                        <span>Start Draft Journey</span>
                      </Button>
                    ) : (
                      <>
                        <Button size="sm" variant="primary" disabled={isSubmitting} onClick={() => void handleCheckIn()}>
                          <CheckCircle2 className="w-4 h-4 mr-1" />
                          <span>Check In Safe</span>
                        </Button>
                        <Button size="sm" variant="outline" disabled={isSubmitting} onClick={() => setIsExtendOpen(true)}>
                          Extend ETA
                        </Button>
                        {currentJourney.sharingState === 'LIVE' && (
                          <Button size="sm" variant="outline" disabled={isSubmitting} onClick={() => void handleSharingControl('pause')}>
                            <Pause className="w-3.5 h-3.5 mr-1" />
                            <span>Pause GPS</span>
                          </Button>
                        )}
                        {(currentJourney.sharingState === 'PAUSED' || currentJourney.sharingState === 'OFF') && (
                          <Button size="sm" variant="outline" disabled={isSubmitting} onClick={() => void handleSharingControl('resume')}>
                            <Play className="w-3.5 h-3.5 mr-1" />
                            <span>Resume GPS</span>
                          </Button>
                        )}
                        {currentJourney.sharingState !== 'STOPPED' && (
                          <Button size="sm" variant="outline" disabled={isSubmitting} onClick={() => void handleSharingControl('stop')}>
                            <Square className="w-3.5 h-3.5 mr-1" />
                            <span>Stop Sharing</span>
                          </Button>
                        )}
                        <Button size="sm" variant="primary" disabled={isSubmitting} onClick={() => void handleFinishJourney('complete')}>
                          Mark Arrived
                        </Button>
                      </>
                    )}
                    <Button size="sm" variant="ghost" disabled={isSubmitting} onClick={() => void handleFinishJourney('cancel')}>
                      <XCircle className="w-3.5 h-3.5 mr-1" />
                      <span>Cancel Journey</span>
                    </Button>
                  </div>
                </Card>

                {/* Right: Authorized Recipients, Notifications & Timeline */}
                <div className="lg:col-span-4 space-y-5">
                  <Card padding="md" className="space-y-3">
                    <CardHeader className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Users className="w-4 h-4 text-[#116B68]" />
                        <CardTitle>Authorized Recipients ({activeRecipients.length})</CardTitle>
                      </div>
                      <Link to="/trusted-contacts" className="text-xs text-[#116B68] font-semibold hover:underline">
                        Manage Contacts
                      </Link>
                    </CardHeader>

                    {details.recipients.length === 0 ? (
                      <p className="text-xs text-[#697575]">
                        No contacts selected (private self-monitoring journey).
                      </p>
                    ) : (
                      <div className="space-y-2 text-xs">
                        {details.recipients.map((r) => (
                          <div
                            key={r.id}
                            className="p-2.5 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-[#202B2B] truncate">
                                {r.contactName}
                                {r.relationship ? ` (${r.relationship})` : ''}
                              </p>
                              <div className="flex flex-wrap gap-1 mt-0.5">
                                <StatusBadge
                                  tone={r.accessStatus === 'ACTIVE' ? 'success' : 'emergency'}
                                  size="sm"
                                >
                                  {r.accessStatus}
                                </StatusBadge>
                                <StatusBadge
                                  tone={r.canViewLocation ? 'primary' : 'neutral'}
                                  size="sm"
                                >
                                  {r.canViewLocation ? 'GPS Allowed' : 'Status Only'}
                                </StatusBadge>
                              </div>
                            </div>
                            {r.accessStatus === 'ACTIVE' && (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={isSubmitting}
                                onClick={() => void handleRevokeRecipient(r.id)}
                              >
                                Revoke
                              </Button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {unusedEligible.length > 0 && currentJourney.status !== 'DRAFT' && (
                      <div className="pt-2 border-t border-[#EDF2F1] flex gap-2">
                        <select
                          value={addContactId}
                          onChange={(e) => setAddContactId(e.target.value)}
                          className="flex-1 rounded-lg border border-[#DCE3E2] px-2.5 py-1.5 text-xs bg-white"
                        >
                          <option value="">Grant access to eligible contact...</option>
                          {unusedEligible.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.contactName} ({c.email})
                            </option>
                          ))}
                        </select>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!addContactId || isSubmitting}
                          onClick={() => void handleAddLateRecipient()}
                        >
                          Grant
                        </Button>
                      </div>
                    )}
                  </Card>

                  <Card padding="md" className="space-y-3">
                    <CardHeader className="flex items-center gap-2">
                      <Mail className="w-4 h-4 text-[#116B68]" />
                      <CardTitle>Email Notification Log ({details.notifications.length})</CardTitle>
                    </CardHeader>
                    {details.notifications.length === 0 ? (
                      <p className="text-xs text-[#697575]">No notifications dispatched yet.</p>
                    ) : (
                      <div className="space-y-1.5 max-h-40 overflow-y-auto text-xs">
                        {details.notifications.map((n) => (
                          <div
                            key={n.id}
                            className="flex items-center justify-between gap-2 p-2 rounded bg-[#F6F8F8] border border-[#DCE3E2]"
                          >
                            <span className="truncate">
                              <strong>{n.eventType}</strong> &bull; {n.recipientEmail}
                            </span>
                            <StatusBadge
                              tone={
                                n.status === 'DELIVERED'
                                  ? 'success'
                                  : n.status === 'ACCEPTED'
                                    ? 'primary'
                                    : n.status === 'UNKNOWN'
                                      ? 'warning'
                                      : 'emergency'
                              }
                              size="sm"
                            >
                              {n.status === 'ACCEPTED'
                                ? 'ACCEPTED (Provider Queued)'
                                : n.status}
                            </StatusBadge>
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>

                  <Card padding="md" className="space-y-3">
                    <CardHeader className="flex items-center gap-2">
                      <Clock className="w-4 h-4 text-[#116B68]" />
                      <CardTitle>Check-In &amp; Event Log</CardTitle>
                    </CardHeader>
                    <div className="space-y-1.5 max-h-44 overflow-y-auto text-xs">
                      {details.checkIns.map((ci) => (
                        <div key={ci.id} className="py-1.5 border-b border-[#EDF2F1] last:border-0">
                          <div className="flex justify-between gap-2">
                            <span className="font-semibold text-[#202B2B]">{ci.eventType}</span>
                            <span className="text-[#697575]">{formatIndianDateTime(ci.createdAt)}</span>
                          </div>
                          {ci.note && <p className="text-[#697575]">{ci.note}</p>}
                        </div>
                      ))}
                    </div>
                  </Card>
                </div>
              </div>
            </div>
          ) : (
            <Card padding="lg">
              <EmptyState
                icon={<Navigation className="w-6 h-6 text-[#116B68]" />}
                title="No live journey running"
                description="Create a journey with destination, ETA, selected verified contacts, and explicit GPS location-sharing preferences."
                action={
                  <div className="flex flex-wrap gap-2">
                    <Button variant="primary" onClick={handleOpenCreateModal}>
                      Create / Start Journey
                    </Button>
                    <Link
                      to="/privacy#permissions"
                      className="inline-flex items-center justify-center px-4 py-2 rounded-lg border border-[#DCE3E2] bg-white text-sm font-medium text-[#202B2B] hover:bg-[#F6F8F8]"
                    >
                      Privacy Permissions
                    </Link>
                  </div>
                }
              />
            </Card>
          )}

          {/* JOURNEY HISTORY */}
          <Card padding="lg" className="space-y-4">
            <CardHeader className="flex items-center justify-between gap-2">
              <CardTitle>Journey History</CardTitle>
              <span className="text-xs text-[#697575]">
                {history.length} past {history.length === 1 ? 'journey' : 'journeys'}
              </span>
            </CardHeader>

            {history.length === 0 ? (
              <EmptyState
                icon={<Clock className="w-6 h-6 text-[#697575]" />}
                title="No completed or cancelled journeys yet"
                description="Completed or cancelled journeys remain logged here while cleared GPS coordinates remain private."
              />
            ) : (
              <div className="divide-y divide-[#EDF2F1]">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs sm:text-sm"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-[#202B2B]">
                          {item.title ? `${item.title} — ` : ''}
                          {item.originLabel
                            ? `${item.originLabel} -> ${item.destinationLabel}`
                            : item.destinationLabel}
                        </span>
                        <StatusBadge tone={statusTone(item.status)} size="sm">
                          {item.status}
                        </StatusBadge>
                      </div>
                      <p className="text-xs text-[#697575]">
                        Started: {formatIndianDateTime(item.startedAt)} &bull; ETA:{' '}
                        {formatIndianDateTime(item.estimatedArrivalAt)}
                      </p>
                    </div>
                    <span className="text-xs text-[#697575] whitespace-nowrap">
                      {item.endedAt ? `Ended ${formatIndianDateTime(item.endedAt)}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </>
      )}

      {/* CREATE / START JOURNEY MODAL */}
      <Modal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        title="Configure Live Journey Guardian"
        subtitle="Select contacts and location-sharing consent explicitly"
      >
        <div className="space-y-4 max-h-[75vh] overflow-y-auto pr-1">
          <Input
            id="jTitle"
            type="text"
            label="Journey Title or Purpose (optional)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g., Evening commute from campus"
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <div className="flex items-end gap-1.5">
                <div className="flex-1">
                  <Input
                    id="jOrigin"
                    type="text"
                    label="Starting Location (optional)"
                    value={originLabel}
                    onChange={(e) => {
                      setOriginLabel(e.target.value);
                      setOriginCoords(null);
                    }}
                    placeholder="e.g., Library Gate"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleSearchOriginPlace()}
                  disabled={isSearchingOrigin || originLabel.trim().length < 2}
                >
                  {isSearchingOrigin ? '...' : 'Pin'}
                </Button>
              </div>
              {originCoords && (
                <p className="text-[11px] text-[#0F766E] font-medium">
                  Pinned on OpenStreetMap ({originCoords.lat.toFixed(4)}, {originCoords.lng.toFixed(4)})
                </p>
              )}
            </div>
            <div className="space-y-1">
              <div className="flex items-end gap-1.5">
                <div className="flex-1">
                  <Input
                    id="jDest"
                    type="text"
                    label="Destination"
                    required
                    value={destinationLabel}
                    onChange={(e) => {
                      setDestinationLabel(e.target.value);
                      setDestCoords(null);
                    }}
                    placeholder="e.g., Indiranagar Metro"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleSearchDestinationPlace()}
                  disabled={isSearchingDest || destinationLabel.trim().length < 2}
                >
                  {isSearchingDest ? '...' : 'Pin'}
                </Button>
              </div>
              {destCoords && (
                <p className="text-[11px] text-[#0F766E] font-medium">
                  Pinned on OpenStreetMap ({destCoords.lat.toFixed(4)}, {destCoords.lng.toFixed(4)})
                </p>
              )}
            </div>
          </div>

          {originSuggestions.length > 0 && (
            <div className="rounded-lg border border-[#DCE3E2] bg-[#F6F8F8] divide-y divide-[#EDF2F1] max-h-36 overflow-y-auto text-xs">
              {originSuggestions.map((place) => (
                <button
                  key={`orig-${place.placeId}`}
                  type="button"
                  onClick={() => {
                    setOriginLabel(place.displayName.split(',').slice(0, 2).join(','));
                    setOriginCoords({ lat: place.lat, lng: place.lng });
                    setOriginSuggestions([]);
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-[#F0FDFA] text-[#202B2B] flex items-center justify-between gap-2"
                >
                  <span className="truncate">{place.displayName}</span>
                  <span className="text-[10px] font-semibold text-[#116B68] flex-shrink-0">
                    Select Start Pin
                  </span>
                </button>
              ))}
            </div>
          )}

          {destSuggestions.length > 0 && (
            <div className="rounded-lg border border-[#DCE3E2] bg-[#F6F8F8] divide-y divide-[#EDF2F1] max-h-36 overflow-y-auto text-xs">
              {destSuggestions.map((place) => (
                <button
                  key={place.placeId}
                  type="button"
                  onClick={() => {
                    setDestinationLabel(place.displayName.split(',').slice(0, 2).join(','));
                    setDestCoords({ lat: place.lat, lng: place.lng });
                    setDestSuggestions([]);
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-[#F0FDFA] text-[#202B2B] flex items-center justify-between gap-2"
                >
                  <span className="truncate">{place.displayName}</span>
                  <span className="text-[10px] font-semibold text-[#116B68] flex-shrink-0">
                    Select Pin
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="space-y-1">
              <label htmlFor="jDep" className="block font-medium text-[#202B2B]">
                Expected Departure
              </label>
              <input
                id="jDep"
                type="datetime-local"
                value={departureInput}
                onChange={(e) => setDepartureInput(e.target.value)}
                className="w-full rounded-lg border border-[#DCE3E2] px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="jEta" className="block font-medium text-[#202B2B]">
                Estimated Arrival (ETA)
              </label>
              <input
                id="jEta"
                type="datetime-local"
                value={etaInput}
                onChange={(e) => setEtaInput(e.target.value)}
                className="w-full rounded-lg border border-[#DCE3E2] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              id="jInterval"
              label="Check-In Interval"
              value={intervalMinutes}
              onChange={(e) => setIntervalMinutes(e.target.value)}
              options={[
                { value: '10', label: 'Every 10 minutes' },
                { value: '15', label: 'Every 15 minutes' },
                { value: '30', label: 'Every 30 minutes' },
                { value: '60', label: 'Every 60 minutes' },
              ]}
            />
            <Select
              id="jGrace"
              label="Missed-ETA Grace Period"
              value={gracePeriodMinutes}
              onChange={(e) => setGracePeriodMinutes(e.target.value)}
              options={[
                { value: '5', label: '5 minutes' },
                { value: '10', label: '10 minutes' },
                { value: '15', label: '15 minutes' },
                { value: '30', label: '30 minutes' },
              ]}
            />
          </div>

          <Input
            id="jNotes"
            type="text"
            label="Optional Journey Notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g., Taking Bus 42B"
          />

          {/* Privacy & Location Consent */}
          <div className="p-3 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] space-y-2.5 text-xs">
            <p className="font-semibold text-[#202B2B]">Explicit Location &amp; Escalation Consent</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setShareLocationConsent(true)}
                className={`text-left p-2.5 rounded-lg border transition-colors ${
                  shareLocationConsent
                    ? 'bg-[#F0FDFA] border-[#116B68] text-[#116B68]'
                    : 'bg-white border-[#DCE3E2] text-[#202B2B]'
                }`}
              >
                <span className="font-semibold block">Share live GPS location</span>
                <span className="text-[11px] text-[#697575] block mt-0.5">
                  Updates only permitted selected contacts while LIVE.
                </span>
              </button>
              <button
                type="button"
                onClick={() => setShareLocationConsent(false)}
                className={`text-left p-2.5 rounded-lg border transition-colors ${
                  !shareLocationConsent
                    ? 'bg-[#EDF2F1] border-[#475569] text-[#202B2B]'
                    : 'bg-white border-[#DCE3E2] text-[#697575]'
                }`}
              >
                <span className="font-semibold block">Do not share GPS location</span>
                <span className="text-[11px] text-[#697575] block mt-0.5">
                  Send check-in &amp; ETA status updates only.
                </span>
              </button>
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={shareDestination}
                onChange={(e) => setShareDestination(e.target.checked)}
                className="h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
              />
              <span>Include destination in recipient journey view</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoEscalate}
                onChange={(e) => setAutoEscalate(e.target.checked)}
                className="h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
              />
              <span>Escalate to selected contacts if ETA + grace period expires unconfirmed</span>
            </label>
          </div>

          {/* Individual Recipient Checkboxes */}
          <div className="space-y-2 text-xs">
            <p className="font-semibold text-[#202B2B]">
              Select Verified, Consenting Contacts ({selectedContactIds.length} selected)
            </p>
            {eligibleContacts.length === 0 ? (
              <p className="text-[#697575]">
                No eligible contacts available. You can still monitor privately or verify contacts first.
              </p>
            ) : (
              <div className="space-y-1.5">
                {eligibleContacts.map((c) => (
                  <label
                    key={c.id}
                    className="flex items-center justify-between p-2.5 rounded-lg border border-[#DCE3E2] cursor-pointer hover:bg-[#F6F8F8]"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selectedContactIds.includes(c.id)}
                        onChange={() =>
                          setSelectedContactIds((prev) =>
                            prev.includes(c.id) ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                          )
                        }
                        className="h-4 w-4 rounded border-[#CBD5E1] text-[#116B68]"
                      />
                      <span className="font-medium text-[#202B2B]">
                        {c.contactName}
                        {c.relationship ? ` (${c.relationship})` : ''}
                      </span>
                    </div>
                    <StatusBadge tone={c.canViewLocation ? 'primary' : 'neutral'} size="sm">
                      {c.canViewLocation ? 'GPS Permitted' : 'Status Only'}
                    </StatusBadge>
                  </label>
                ))}
              </div>
            )}
            {ineligibleContacts.length > 0 && (
              <p className="text-[11px] text-[#B45309] flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>
                  {ineligibleContacts.length} contact(s) excluded (unverified email, consent pending, or journey updates off).
                </span>
              </p>
            )}
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-[#EDF2F1]">
            <Button variant="outline" onClick={() => setIsCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="outline"
              disabled={isSubmitting}
              onClick={() => void handleCreateJourney('DRAFT')}
            >
              Save Draft
            </Button>
            <Button
              variant="primary"
              isLoading={isSubmitting}
              loadingText="Starting..."
              onClick={() => void handleCreateJourney('ACTIVE')}
            >
              Start Journey Now
            </Button>
          </div>
        </div>
      </Modal>

      {/* EXTEND ETA MODAL */}
      <Modal
        isOpen={isExtendOpen}
        onClose={() => setIsExtendOpen(false)}
        title="Extend Estimated Arrival Time"
        subtitle="Updates ETA and notifies authorized recipients"
      >
        <div className="space-y-4">
          <Select
            id="extendMins"
            label="Add Extra Time"
            value={extendMinutes}
            onChange={(e) => setExtendMinutes(e.target.value)}
            options={[
              { value: '15', label: '+15 minutes' },
              { value: '30', label: '+30 minutes' },
              { value: '45', label: '+45 minutes' },
              { value: '60', label: '+60 minutes' },
            ]}
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setIsExtendOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              isLoading={isSubmitting}
              onClick={() => void handleExtendEta(Number(extendMinutes))}
            >
              Update ETA
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  MapPin,
  Navigation,
  PhoneCall,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  acknowledgeEmergencyAlertApi,
  getEmergencyAckPreviewApi,
} from '../services/api';
import type { EmergencyAckPreview } from '../types/auth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { BrandLogo } from '../components/common/BrandLogo';
import { JourneyLiveMap } from '../components/safety/JourneyLiveMap';
import { PushNotificationCard } from '../components/safety/PushNotificationCard';
import {
  Button,
  Card,
  LoadingState,
  Notification,
  StatusBadge,
} from '../components/ui';
import { formatIndianDateTime } from '../utils/formatters';

function playSirenPulse(ctx: AudioContext): void {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(780, now);
  osc.frequency.linearRampToValueAtTime(1040, now + 0.35);
  osc.frequency.linearRampToValueAtTime(780, now + 0.7);

  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.28, now + 0.05);
  gain.gain.setValueAtTime(0.28, now + 0.65);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.75);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.76);
}

export const EmergencyAckPage: React.FC = () => {
  useDocumentTitle('Emergency Alert Acknowledgement');
  const [searchParams] = useSearchParams();
  const token = (searchParams.get('token') || '').trim();

  const [preview, setPreview] = useState<EmergencyAckPreview | null>(null);
  const [livePoints, setLivePoints] = useState<
    Array<{ id: string; lat: number; lng: number; accuracyMeters: number | null; recordedAt: string }>
  >([]);
  const [isLoading, setIsLoading] = useState(Boolean(token));
  const [errorMessage, setErrorMessage] = useState<string | null>(
    token ? null : 'Missing emergency acknowledgement token. Open the link from your alert email or SMS.'
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [acknowledgedAt, setAcknowledgedAt] = useState<string | null>(null);

  // Alert sound & vibration state
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [isRinging, setIsRinging] = useState(false);
  const audioCtxRef = useRef<AudioContext | null>(null);

  const stopAlarm = useCallback(() => {
    setIsRinging(false);
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(0);
    }
    if (audioCtxRef.current && audioCtxRef.current.state === 'running') {
      void audioCtxRef.current.suspend().catch(() => undefined);
    }
  }, []);

  const loadPreview = useCallback(async () => {
    if (!token) return;
    setIsLoading(true);
    const res = await getEmergencyAckPreviewApi(token);
    setIsLoading(false);
    if (res.success) {
      setPreview(res.data);
      setErrorMessage(null);
      if (res.data.alreadyAcknowledged && res.data.acknowledgedAt) {
        setAcknowledgedAt(res.data.acknowledgedAt);
      }
    } else {
      setErrorMessage(res.error);
    }
  }, [token]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  // Real-time Socket.IO connection for live SOS GPS updates and immediate resolution clearing
  const previewEventId = preview?.eventId;
  const previewEventStatus = preview?.eventStatus;
  useEffect(() => {
    if (!token || !previewEventId || previewEventStatus === 'RESOLVED' || previewEventStatus === 'CANCELLED') {
      return;
    }

    const socket: Socket = io('/', {
      path: '/socket.io',
      withCredentials: true,
      auth: { ackToken: token },
      reconnectionAttempts: 5,
    });

    socket.on(
      'sos:location',
      (payload: {
        eventId: string;
        sharingState: 'OFF' | 'LIVE' | 'STOPPED';
        lat: number | null;
        lng: number | null;
        accuracyMeters: number | null;
        updatedAt: string;
        mapUrl: string | null;
      }) => {
        if (!payload || payload.eventId !== previewEventId) return;
        setPreview((prev) => {
          if (!prev) return prev;
          if (payload.sharingState === 'STOPPED' || payload.lat === null || payload.lng === null) {
            return {
              ...prev,
              locationSharingState: 'STOPPED',
              locationLat: null,
              locationLng: null,
              locationAccuracyMeters: null,
              mapUrl: null,
              locationLabel: null,
            };
          }
          return {
            ...prev,
            locationSharingState: payload.sharingState,
            locationLat: payload.lat,
            locationLng: payload.lng,
            locationAccuracyMeters: payload.accuracyMeters,
            locationUpdatedAt: payload.updatedAt,
            mapUrl: payload.mapUrl,
            locationLabel: `Lat ${payload.lat.toFixed(6)}, Lng ${payload.lng.toFixed(6)}${
              payload.accuracyMeters ? ` (±${Math.round(payload.accuracyMeters)}m)` : ''
            }`,
          };
        });
        if (payload.sharingState === 'STOPPED' || payload.lat === null || payload.lng === null) {
          setLivePoints([]);
        } else {
          setLivePoints((prev) => [
            ...prev.slice(-99),
            {
              id: `${Date.now()}`,
              lat: payload.lat!,
              lng: payload.lng!,
              accuracyMeters: payload.accuracyMeters,
              recordedAt: payload.updatedAt,
            },
          ]);
        }
      }
    );

    socket.on(
      'sos:cleared',
      (payload: { eventId: string; reason: string; resolvedAt?: string | null }) => {
        if (!payload || payload.eventId !== previewEventId) return;
        if (payload.reason === 'RESOLVED' || payload.reason === 'CANCELLED') {
          stopAlarm();
          setLivePoints([]);
          setPreview((prev) =>
            prev
              ? {
                  ...prev,
                  eventStatus: payload.reason === 'CANCELLED' ? 'CANCELLED' : 'RESOLVED',
                  resolvedAt: payload.resolvedAt ?? new Date().toISOString(),
                  locationSharingState: 'STOPPED',
                  locationLat: null,
                  locationLng: null,
                  mapUrl: null,
                }
              : prev
          );
        }
      }
    );

    const poller = setInterval(() => {
      void getEmergencyAckPreviewApi(token).then((res) => {
        if (res.success) {
          setPreview(res.data);
        }
      });
    }, 10000);

    return () => {
      clearInterval(poller);
      socket.disconnect();
    };
  }, [token, previewEventId, previewEventStatus, stopAlarm]);

  const shouldRing = Boolean(
    preview &&
      soundEnabled &&
      !acknowledgedAt &&
      preview.eventStatus !== 'RESOLVED' &&
      preview.eventStatus !== 'CANCELLED'
  );

  // Repeated Web Audio alarm + device vibration when active and permitted
  useEffect(() => {
    if (!shouldRing) {
      stopAlarm();
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      setIsRinging(false);
      return;
    }

    let cancelled = false;
    const ensureContextAndRing = async () => {
      try {
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioCtx();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        if (cancelled) return;
        if (ctx.state === 'running') {
          setAutoplayBlocked(false);
          setIsRinging(true);
          playSirenPulse(ctx);
          if (typeof navigator.vibrate === 'function') {
            navigator.vibrate([450, 200, 450]);
          }
        } else {
          setAutoplayBlocked(true);
          setIsRinging(false);
        }
      } catch {
        if (!cancelled) {
          setAutoplayBlocked(true);
          setIsRinging(false);
        }
      }
    };

    void ensureContextAndRing();
    const interval = setInterval(() => {
      if (audioCtxRef.current && audioCtxRef.current.state === 'running') {
        playSirenPulse(audioCtxRef.current);
        if (typeof navigator.vibrate === 'function') {
          navigator.vibrate([450, 200, 450]);
        }
      }
    }, 1200);

    return () => {
      cancelled = true;
      clearInterval(interval);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(0);
      }
    };
  }, [shouldRing, stopAlarm]);

  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => undefined);
        audioCtxRef.current = null;
      }
    };
  }, []);

  const handleEnableSound = async () => {
    setSoundEnabled(true);
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      await audioCtxRef.current.resume();
      if (audioCtxRef.current.state === 'running') {
        setAutoplayBlocked(false);
        setIsRinging(true);
        playSirenPulse(audioCtxRef.current);
        if (typeof navigator.vibrate === 'function') {
          navigator.vibrate([450, 200, 450]);
        }
      }
    } catch {
      setAutoplayBlocked(true);
    }
  };

  const handleMuteSound = () => {
    setSoundEnabled(false);
    stopAlarm();
  };

  const handleAcknowledge = async () => {
    if (!token || isSubmitting) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    const res = await acknowledgeEmergencyAlertApi(token);
    setIsSubmitting(false);

    if (res.success) {
      setAcknowledgedAt(res.data.acknowledgedAt);
      stopAlarm();
    } else {
      setErrorMessage(res.error);
    }
  };

  const isResolvedOrCancelled =
    preview?.eventStatus === 'RESOLVED' || preview?.eventStatus === 'CANCELLED';

  return (
    <div className="min-h-screen bg-[#FDF2F2]/60 py-6 sm:py-10 px-4">
      <div className="max-w-2xl mx-auto space-y-5">
        <div className="flex items-center justify-between">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#697575] hover:text-[#116B68]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to AbhayaSakhi</span>
          </Link>
          <BrandLogo size="sm" />
        </div>

        <Card padding="lg" className="space-y-5 border-2 border-[#E65D5D] bg-white">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#F5C2C2]">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-[#FDF2F2] border border-[#F5C2C2] flex items-center justify-center flex-shrink-0">
                <AlertTriangle className="w-6 h-6 text-[#E65D5D]" />
              </div>
              <div>
                <h1 className="text-lg sm:text-xl font-bold text-[#991B1B]">
                  {isResolvedOrCancelled ? 'Emergency SOS Update' : 'URGENT: Emergency SOS Alert'}
                </h1>
                <p className="text-xs text-[#697575]">
                  Authorized trusted contact alert &amp; acknowledgement
                </p>
              </div>
            </div>

            {preview && !isResolvedOrCancelled && !acknowledgedAt && (
              <div className="flex items-center gap-2">
                {soundEnabled && !autoplayBlocked ? (
                  <Button size="sm" variant="outline" onClick={handleMuteSound}>
                    <VolumeX className="w-4 h-4 mr-1.5 text-[#B91C1C]" />
                    <span>Mute / Stop Alarm</span>
                  </Button>
                ) : (
                  <Button size="sm" variant="emergency" onClick={() => void handleEnableSound()}>
                    <Volume2 className="w-4 h-4 mr-1.5" />
                    <span>Enable Alarm Sound</span>
                  </Button>
                )}
              </div>
            )}
          </div>

          {isLoading ? (
            <LoadingState label="Loading authorized emergency alert..." />
          ) : errorMessage || !preview ? (
            <div className="space-y-4">
              <Notification
                tone="error"
                title="Alert Link Unavailable"
                message={errorMessage || 'Invalid or expired emergency acknowledgement link.'}
              />
              <div className="flex flex-wrap gap-2">
                {token && (
                  <Button size="sm" variant="outline" onClick={() => void loadPreview()}>
                    <RefreshCw className="w-4 h-4 mr-1.5" />
                    <span>Retry</span>
                  </Button>
                )}
                <Link
                  to="/"
                  className="inline-flex items-center px-4 py-2 rounded-lg bg-[#116B68] text-white text-xs sm:text-sm font-medium hover:bg-[#0D5552]"
                >
                  Return Home
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {!isResolvedOrCancelled && !acknowledgedAt && (
                <div className="p-3.5 rounded-xl bg-[#991B1B] text-white space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="font-bold text-sm flex items-center gap-2">
                      {isRinging ? <Volume2 className="w-4 h-4 animate-pulse" /> : <VolumeX className="w-4 h-4" />}
                      <span>
                        {isRinging
                          ? 'Emergency Alarm Sound Active'
                          : autoplayBlocked
                            ? 'Tap "Enable Alarm Sound" to activate siren & vibration'
                            : 'Alarm Sound Muted'}
                      </span>
                    </span>
                  </div>
                  <p className="text-white/90">
                    Browsers block automatic audio until page interaction and cannot override OS mute switches or closed tabs.
                  </p>
                </div>
              )}

              {preview.eventStatus === 'RESOLVED' && (
                <Notification
                  tone="success"
                  title="Emergency Marked Resolved Safely"
                  message={`${preview.requesterName} marked this emergency as resolved${
                    preview.resolvedAt ? ` on ${formatIndianDateTime(preview.resolvedAt)}` : ''
                  }. Alarm sound stopped automatically.`}
                />
              )}

              <div className="p-4 rounded-xl bg-[#FDF2F2] border border-[#F5C2C2] space-y-2 text-xs sm:text-sm">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className="font-bold text-[#202B2B]">
                    From: {preview.requesterName}
                  </p>
                  <StatusBadge
                    tone={preview.eventStatus === 'RESOLVED' ? 'success' : 'emergency'}
                    size="sm"
                  >
                    {preview.eventStatus}
                  </StatusBadge>
                </div>
                <p className="text-xs text-[#697575]">
                  Recipient: <strong>{preview.contactName}</strong> &bull; Activated:{' '}
                  <strong>{formatIndianDateTime(preview.activatedAt)}</strong>
                  {preview.eventId ? ` • Ref ${preview.eventId.slice(0, 8).toUpperCase()}` : ''}
                </p>
                {preview.requesterPhone && (
                  <p className="text-xs">
                    Sender phone:{' '}
                    <a
                      href={`tel:${preview.requesterPhone}`}
                      className="font-semibold text-[#116B68] hover:underline"
                    >
                      {preview.requesterPhone}
                    </a>
                  </p>
                )}
                {preview.note && (
                  <p className="text-xs text-[#202B2B] pt-1.5 border-t border-[#F5C2C2]">
                    Note: {preview.note}
                  </p>
                )}
              </div>

              {preview.locationLat !== null &&
              preview.locationLat !== undefined &&
              preview.locationLng !== null &&
              preview.locationLng !== undefined ? (
                <div className="p-3.5 rounded-xl bg-[#F0FDFA] border border-[#BFDCD6] space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-[#116B68]">
                      <MapPin className="w-4 h-4" />
                      <span>
                        {preview.locationSharingState === 'LIVE'
                          ? 'Authorized Live Emergency Location'
                          : 'Authorized Emergency Location'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {preview.mapUrl && (
                        <a
                          href={preview.mapUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#116B68] bg-white text-[#116B68] font-semibold hover:bg-[#DCEFEB]"
                        >
                          Open Map
                        </a>
                      )}
                      <a
                        href={`https://www.openstreetmap.org/directions?to=${preview.locationLat}%2C${preview.locationLng}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#116B68] text-white font-semibold hover:bg-[#0D5552]"
                      >
                        <Navigation className="w-3.5 h-3.5" />
                        <span>Get Directions</span>
                      </a>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#475569]">
                    {preview.locationLabel && <span>{preview.locationLabel}</span>}
                    {preview.locationAccuracyMeters !== null &&
                      preview.locationAccuracyMeters !== undefined && (
                        <span>Accuracy: &plusmn;{Math.round(preview.locationAccuracyMeters)}m</span>
                      )}
                    <span>
                      Last updated:{' '}
                      <strong>
                        {formatIndianDateTime(preview.locationUpdatedAt || preview.activatedAt)}
                      </strong>
                    </span>
                  </div>
                  <JourneyLiveMap
                    lat={preview.locationLat}
                    lng={preview.locationLng}
                    accuracyMeters={preview.locationAccuracyMeters ?? null}
                    points={livePoints}
                    updatedAt={preview.locationUpdatedAt || preview.activatedAt}
                    sharingState={preview.locationSharingState === 'STOPPED' ? 'STOPPED' : 'LIVE'}
                    stale={
                      preview.locationSharingState === 'LIVE' &&
                      Boolean(preview.locationUpdatedAt || preview.activatedAt) &&
                      Date.now() -
                        new Date(preview.locationUpdatedAt || preview.activatedAt).getTime() >
                        2 * 60 * 1000
                    }
                    compact
                  />
                </div>
              ) : (
                <p className="text-xs text-[#697575] bg-[#F6F8F8] border border-[#DCE3E2] p-3 rounded-lg">
                  {preview.locationSharingState === 'STOPPED'
                    ? 'Location sharing has been stopped or ended for this emergency event.'
                    : 'No location coordinates were authorized or attached for this recipient.'}
                </p>
              )}

              {acknowledgedAt ? (
                <Notification
                  tone="success"
                  title="Alert Acknowledged"
                  message={`Confirmed received on ${formatIndianDateTime(acknowledgedAt)}. ${preview.requesterName} can see your acknowledgement. Alarm sound stopped.`}
                />
              ) : (
                <Button
                  variant="primary"
                  fullWidth
                  isLoading={isSubmitting}
                  loadingText="Confirming..."
                  onClick={() => void handleAcknowledge()}
                >
                  <CheckCircle2 className="w-4 h-4 mr-1.5" />
                  <span>Acknowledge Receipt &amp; Stop Alarm</span>
                </Button>
              )}

              <div className="pt-2 border-t border-[#EDF2F1] flex flex-wrap items-center justify-between gap-2 text-xs text-[#697575]">
                <span>If {preview.requesterName} is unreachable and in danger:</span>
                <a
                  href="tel:112"
                  className="inline-flex items-center gap-1 font-semibold text-[#B91C1C] hover:underline"
                >
                  <PhoneCall className="w-3.5 h-3.5" />
                  <span>Call 112 Manually</span>
                </a>
              </div>

              {token && (
                <PushNotificationCard
                  ackToken={token}
                  title="Enable Browser Push Alerts on This Device"
                />
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
};

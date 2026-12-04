import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { io, type Socket } from 'socket.io-client';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  MapPin,
  PhoneCall,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useAuth } from './AuthContext';
import {
  acknowledgeEmergencyAlertApi,
  acknowledgeEmergencyForUserApi,
  getPendingSosAlertsApi,
} from '../services/api';
import type { LiveSosAlert } from '../types/auth';
import {
  mergeIncomingSosAlert,
  playSosSirenPulse,
  removeClearedSosAlerts,
  shouldRenderGlobalSosModal,
  syncPendingSosAlerts,
} from '../utils/sosAlarmAudio';
import { Button } from '../components/ui';
import { formatIndianDateTime } from '../utils/formatters';

export interface SosRecipientStatusUpdatePayload {
  eventId: string;
  recipientId?: string;
  realtimeDeliveryStatus?: string;
  acknowledgedAt?: string;
}

interface EmergencyAlertContextValue {
  pendingAlerts: LiveSosAlert[];
  socketConnected: boolean;
  subscribeRecipientStatus: (listener: (payload: SosRecipientStatusUpdatePayload) => void) => () => void;
  subscribeSosCleared: (listener: (payload: { eventId: string; reason: string; resolvedAt?: string | null }) => void) => () => void;
  subscribeNearbyHelpUpdates: (listener: (eventName: string, payload: Record<string, unknown>) => void) => () => void;
  refreshPendingAlerts: () => Promise<void>;
}

const EmergencyAlertContext = createContext<EmergencyAlertContextValue>({
  pendingAlerts: [],
  socketConnected: false,
  subscribeRecipientStatus: () => () => undefined,
  subscribeSosCleared: () => () => undefined,
  subscribeNearbyHelpUpdates: () => () => undefined,
  refreshPendingAlerts: async () => undefined,
});

export const useEmergencyAlerts = () => useContext(EmergencyAlertContext);

export const EmergencyAlertProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, user } = useAuth();
  const location = useLocation();
  const isAckPage = location.pathname === '/emergency-ack';
  const [pendingAlerts, setPendingAlerts] = useState<LiveSosAlert[]>([]);
  const [socketConnected, setSocketConnected] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [isAcknowledging, setIsAcknowledging] = useState(false);
  const [ackError, setAckError] = useState<string | null>(null);

  const statusListenersRef = useRef(new Set<(payload: SosRecipientStatusUpdatePayload) => void>());
  const clearedListenersRef = useRef(
    new Set<(payload: { eventId: string; reason: string; resolvedAt?: string | null }) => void>()
  );
  const nearbyHelpListenersRef = useRef(
    new Set<(eventName: string, payload: Record<string, unknown>) => void>()
  );
  const audioCtxRef = useRef<AudioContext | null>(null);
  const alarmIntervalRef = useRef<number | null>(null);

  const stopAlarmLoop = useCallback(() => {
    if (alarmIntervalRef.current !== null) {
      window.clearInterval(alarmIntervalRef.current);
      alarmIntervalRef.current = null;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(0);
    }
    if (audioCtxRef.current && audioCtxRef.current.state === 'running') {
      void audioCtxRef.current.suspend().catch(() => undefined);
    }
  }, []);

  const triggerSingleAlarmPulse = useCallback(() => {
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtor();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        void ctx
          .resume()
          .then(() => {
            setAutoplayBlocked(false);
            playSosSirenPulse(ctx);
          })
          .catch(() => {
            setAutoplayBlocked(true);
          });
      } else {
        setAutoplayBlocked(false);
        playSosSirenPulse(ctx);
      }
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([320, 160, 320]);
      }
    } catch {
      setAutoplayBlocked(true);
    }
  }, []);

  const refreshPendingAlerts = useCallback(async () => {
    if (!isAuthenticated || !user?.isVerified) {
      setPendingAlerts([]);
      return;
    }
    const res = await getPendingSosAlertsApi();
    if (res.success) {
      setPendingAlerts((prev) => syncPendingSosAlerts(prev, res.data));
    }
  }, [isAuthenticated, user?.isVerified]);

  const subscribeRecipientStatus = useCallback(
    (listener: (payload: SosRecipientStatusUpdatePayload) => void) => {
      statusListenersRef.current.add(listener);
      return () => {
        statusListenersRef.current.delete(listener);
      };
    },
    []
  );

  const subscribeSosCleared = useCallback(
    (listener: (payload: { eventId: string; reason: string; resolvedAt?: string | null }) => void) => {
      clearedListenersRef.current.add(listener);
      return () => {
        clearedListenersRef.current.delete(listener);
      };
    },
    []
  );

  const subscribeNearbyHelpUpdates = useCallback(
    (listener: (eventName: string, payload: Record<string, unknown>) => void) => {
      nearbyHelpListenersRef.current.add(listener);
      return () => {
        nearbyHelpListenersRef.current.delete(listener);
      };
    },
    []
  );

  // Maintain single authenticated Socket.IO user session across pages & reconnects
  useEffect(() => {
    if (!isAuthenticated || !user?.isVerified) {
      stopAlarmLoop();
      setPendingAlerts([]);
      setSocketConnected(false);
      setAckError(null);
      return;
    }

    let cancelled = false;
    void refreshPendingAlerts();

    const socket: Socket = io('/', {
      path: '/socket.io',
      withCredentials: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 15000,
    });

    socket.on('connect', () => {
      if (cancelled) return;
      setSocketConnected(true);
    });

    socket.on('disconnect', () => {
      if (!cancelled) setSocketConnected(false);
    });

    socket.on('connect_error', () => {
      if (!cancelled) setSocketConnected(false);
    });

    socket.on(
      'sos:alert',
      (
        alert: LiveSosAlert,
        ackCallback?: (response: {
          received: boolean;
          eventId: string;
          recipientId: string;
        }) => void
      ) => {
        if (cancelled || !alert?.eventId) return;
        setAckError(null);
        setPendingAlerts((prev) => mergeIncomingSosAlert(prev, alert));
        if (typeof ackCallback === 'function') {
          ackCallback({
            received: true,
            eventId: alert.eventId,
            recipientId: alert.recipientId,
          });
        }
      }
    );

    socket.on(
      'sos:cleared',
      (payload: { eventId: string; recipientId?: string; reason: string; resolvedAt?: string | null }) => {
        if (cancelled || !payload?.eventId) return;
        setPendingAlerts((prev) => removeClearedSosAlerts(prev, payload));
        for (const listener of clearedListenersRef.current) {
          listener(payload);
        }
      }
    );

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
        if (cancelled || !payload?.eventId) return;
        setPendingAlerts((prev) =>
          prev.map((a) =>
            a.eventId !== payload.eventId
              ? a
              : {
                  ...a,
                  locationAllowed: payload.sharingState === 'LIVE' && payload.lat !== null && payload.lng !== null,
                  locationLat: payload.sharingState === 'LIVE' ? payload.lat : null,
                  locationLng: payload.sharingState === 'LIVE' ? payload.lng : null,
                  locationAccuracyMeters: payload.sharingState === 'LIVE' ? payload.accuracyMeters : null,
                  mapUrl: payload.sharingState === 'LIVE' ? payload.mapUrl : null,
                }
          )
        );
      }
    );

    for (const evtName of [
      'nearby-help:request',
      'nearby-help:accepted',
      'nearby-help:declined',
      'nearby-help:cleared',
      'nearby-help:message',
    ]) {
      socket.on(evtName, (payload: Record<string, unknown>) => {
        if (cancelled) return;
        for (const listener of nearbyHelpListenersRef.current) {
          listener(evtName, payload || {});
        }
      });
    }

    socket.on('sos:recipient-status', (payload: SosRecipientStatusUpdatePayload) => {
      if (cancelled) return;
      for (const listener of statusListenersRef.current) {
        listener(payload);
      }
    });

    const handleOnline = () => {
      void refreshPendingAlerts();
      if (socket.connected) {
        socket.emit('sos:sync-pending');
      } else {
        socket.connect();
      }
    };

    window.addEventListener('online', handleOnline);

    return () => {
      cancelled = true;
      setSocketConnected(false);
      setPendingAlerts([]);
      setAckError(null);
      window.removeEventListener('online', handleOnline);
      socket.removeAllListeners();
      socket.close();
      stopAlarmLoop();
    };
  }, [isAuthenticated, refreshPendingAlerts, stopAlarmLoop, user?.id, user?.isVerified]);

  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => undefined);
        audioCtxRef.current = null;
      }
    };
  }, []);

  const activeAlert = pendingAlerts[0] ?? null;

  // Single guarded repeating siren loop while unacknowledged alert is open outside /emergency-ack
  useEffect(() => {
    if (!isAuthenticated || isAckPage || !activeAlert || !soundEnabled) {
      stopAlarmLoop();
      return;
    }

    if (alarmIntervalRef.current !== null) {
      return;
    }

    triggerSingleAlarmPulse();
    alarmIntervalRef.current = window.setInterval(() => {
      triggerSingleAlarmPulse();
    }, 2200);

    return () => {
      stopAlarmLoop();
    };
  }, [
    isAuthenticated,
    isAckPage,
    activeAlert?.eventId,
    activeAlert?.recipientId,
    soundEnabled,
    stopAlarmLoop,
    triggerSingleAlarmPulse,
  ]);

  const handleAcknowledge = async (alert: LiveSosAlert) => {
    setIsAcknowledging(true);
    setAckError(null);

    const authAck = await acknowledgeEmergencyForUserApi(alert.eventId, alert.recipientId);
    const res =
      authAck.success || !alert.ackToken
        ? authAck
        : await acknowledgeEmergencyAlertApi(alert.ackToken);

    setIsAcknowledging(false);
    if (res.success) {
      setPendingAlerts((prev) => {
        const remaining = removeClearedSosAlerts(prev, {
          eventId: alert.eventId,
          recipientId: alert.recipientId,
        });
        if (remaining.length === 0) {
          stopAlarmLoop();
        }
        return remaining;
      });
    } else {
      setAckError(res.error);
    }
  };

  const showGlobalModal = Boolean(
    isAuthenticated && activeAlert && shouldRenderGlobalSosModal(location.pathname, pendingAlerts.length)
  );

  return (
    <EmergencyAlertContext.Provider
      value={{
        pendingAlerts: isAuthenticated ? pendingAlerts : [],
        socketConnected: isAuthenticated ? socketConnected : false,
        subscribeRecipientStatus,
        subscribeSosCleared,
        subscribeNearbyHelpUpdates,
        refreshPendingAlerts,
      }}
    >
      {children}

      {showGlobalModal && activeAlert && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="sos-fullscreen-title"
          className="fixed inset-0 z-[9999] bg-[#450A0A]/90 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="w-full max-w-lg rounded-2xl bg-white border-2 border-[#DC2626] shadow-2xl overflow-hidden">
            <div className="bg-[#B91C1C] text-white px-5 py-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-6 h-6 shrink-0 animate-pulse" />
                <div>
                  <h2 id="sos-fullscreen-title" className="text-lg font-extrabold tracking-wide">
                    EMERGENCY SOS
                  </h2>
                  <p className="text-xs text-red-100">
                    Immediate attention requested for {activeAlert.requesterName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (soundEnabled) {
                    setSoundEnabled(false);
                    stopAlarmLoop();
                  } else {
                    setSoundEnabled(true);
                    triggerSingleAlarmPulse();
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 px-2.5 py-1.5 text-xs font-semibold text-white"
              >
                {soundEnabled ? (
                  <>
                    <Volume2 className="w-4 h-4" />
                    <span>Sound On</span>
                  </>
                ) : (
                  <>
                    <VolumeX className="w-4 h-4" />
                    <span>Muted</span>
                  </>
                )}
              </button>
            </div>

            <div className="p-5 space-y-4">
              {autoplayBlocked && soundEnabled && (
                <button
                  type="button"
                  onClick={triggerSingleAlarmPulse}
                  className="w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  Browser paused audio autoplay — tap here to start audible alarm sound
                </button>
              )}

              {ackError && (
                <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">
                  {ackError}
                </div>
              )}

              <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C2C2] p-3.5 space-y-1.5 text-sm">
                <p className="font-bold text-[#202B2B]">
                  {activeAlert.requesterName} activated an Emergency SOS alert
                </p>
                <p className="text-xs text-[#697575]">
                  Recipient: <strong>{activeAlert.contactName}</strong> &bull; Activated:{' '}
                  <strong>{formatIndianDateTime(activeAlert.activatedAt)}</strong>
                </p>
                {activeAlert.requesterPhone && (
                  <p className="text-xs">
                    Contact phone:{' '}
                    <a
                      href={`tel:${activeAlert.requesterPhone}`}
                      className="font-semibold text-[#116B68] hover:underline"
                    >
                      {activeAlert.requesterPhone}
                    </a>
                  </p>
                )}
                {activeAlert.note && (
                  <p className="text-xs text-[#202B2B] pt-1.5 border-t border-[#F5C2C2]">
                    Note: {activeAlert.note}
                  </p>
                )}
              </div>

              {activeAlert.locationAllowed &&
              activeAlert.locationLat !== null &&
              activeAlert.locationLng !== null ? (
                <div className="rounded-xl bg-[#F0FDFA] border border-[#BFDCD6] p-3 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-semibold text-[#116B68]">
                      <MapPin className="w-4 h-4" />
                      Authorized Location Shared
                    </span>
                    {activeAlert.mapUrl && (
                      <a
                        href={activeAlert.mapUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-[#116B68] hover:underline"
                      >
                        <span>Open Map</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                  <p className="text-[#202B2B]">
                    {activeAlert.locationLabel ||
                      `${activeAlert.locationLat.toFixed(5)}, ${activeAlert.locationLng.toFixed(5)}`}
                    {activeAlert.locationAccuracyMeters
                      ? ` (±${Math.round(activeAlert.locationAccuracyMeters)}m)`
                      : ''}
                  </p>
                </div>
              ) : (
                <p className="rounded-lg bg-[#F6F8F8] border border-[#DCE3E2] px-3 py-2 text-xs text-[#697575]">
                  Private status alert — location coordinates were not shared with this contact.
                </p>
              )}

              <div className="space-y-2">
                <Button
                  type="button"
                  variant="emergency"
                  fullWidth
                  isLoading={isAcknowledging}
                  loadingText="Recording acknowledgement..."
                  onClick={() => void handleAcknowledge(activeAlert)}
                  className="py-3 text-sm font-extrabold tracking-wide"
                >
                  <CheckCircle2 className="w-4 h-4 mr-1.5" />
                  <span>I HAVE SEEN THIS ALERT</span>
                </Button>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-[#697575]">
                  <Link
                    to={`/emergency-ack?token=${encodeURIComponent(activeAlert.ackToken)}`}
                    onClick={() => stopAlarmLoop()}
                    className="font-semibold text-[#116B68] hover:underline"
                  >
                    Open Full Emergency Details &amp; Map
                  </Link>
                  <a
                    href="tel:112"
                    className="inline-flex items-center gap-1 font-semibold text-[#B91C1C] hover:underline"
                  >
                    <PhoneCall className="w-3.5 h-3.5" />
                    <span>Call 112 Manually</span>
                  </a>
                </div>
              </div>

              {pendingAlerts.length > 1 && (
                <p className="text-[11px] text-[#697575] text-center">
                  {pendingAlerts.length - 1} more pending emergency alert(s) waiting after this one.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </EmergencyAlertContext.Provider>
  );
};

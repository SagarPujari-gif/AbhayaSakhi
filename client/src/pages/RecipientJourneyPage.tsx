import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import {
  AlertTriangle,
  ArrowLeft,
  Clock,
  KeyRound,
  LogIn,
  Navigation,
  RefreshCw,
  ShieldAlert,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getRecipientJourneyViewApi } from '../services/api';
import type { JourneyStatus, RecipientJourneyView, SharingState } from '../types/auth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { BrandLogo } from '../components/common/BrandLogo';
import { JourneyLiveMap } from '../components/safety/JourneyLiveMap';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  LoadingState,
  Notification,
  StatusBadge,
} from '../components/ui';
import { formatIndianDateTime } from '../utils/formatters';

function statusTone(status: JourneyStatus) {
  if (status === 'COMPLETED') return 'success' as const;
  if (status === 'CANCELLED') return 'neutral' as const;
  if (status === 'ESCALATED') return 'emergency' as const;
  if (status === 'OVERDUE_WARNING') return 'warning' as const;
  return 'primary' as const;
}

function extractTokenInput(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  try {
    if (trimmed.includes('://') || trimmed.includes('?')) {
      const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://local.invalid/${trimmed.replace(/^\/+/, '')}`);
      const q = parsed.searchParams.get('token');
      if (q) return q.trim();
    }
  } catch {
    // Fall back to direct match below
  }
  const match = trimmed.match(/[?&]token=([^&#\s]+)/i);
  return match ? decodeURIComponent(match[1]).trim() : trimmed;
}

export const RecipientJourneyPage: React.FC = () => {
  useDocumentTitle('Shared Journey Monitor');
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const [searchParams] = useSearchParams();
  const token = (searchParams.get('token') || '').trim();

  const [view, setView] = useState<RecipientJourneyView | null>(null);
  const [isLoading, setIsLoading] = useState(Boolean(token));
  const [errorMessage, setErrorMessage] = useState<string | null>(
    token
      ? null
      : 'No journey access token was found in this URL. Please click the authorized "Open Authorized Journey View" link directly from your AbhayaSakhi notification email.'
  );
  const [recoveryInput, setRecoveryInput] = useState('');
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [socketConnected, setSocketConnected] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadView = useCallback(async () => {
    if (!token) {
      setIsLoading(false);
      setView(null);
      setErrorMessage(
        'No journey access token was found in this URL. Please click the authorized "Open Authorized Journey View" link directly from your AbhayaSakhi notification email.'
      );
      return;
    }
    setIsLoading(true);
    const res = await getRecipientJourneyViewApi(token);
    setIsLoading(false);

    if (res.success) {
      setView(res.data);
      setErrorMessage(null);
    } else {
      setView(null);
      setErrorMessage(res.error);
    }
  }, [token]);

  useEffect(() => {
    void loadView();
  }, [loadView]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const tick = setInterval(() => setNowMs(Date.now()), 10000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      clearInterval(tick);
    };
  }, []);

  // Real-time authenticated Socket.IO subscription using recipientToken
  useEffect(() => {
    if (!token || !view || view.status === 'COMPLETED' || view.status === 'CANCELLED') {
      setSocketConnected(false);
      return;
    }

    const socket: Socket = io('/', {
      path: '/socket.io',
      withCredentials: true,
      auth: { recipientToken: token },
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
        setView((prev) => {
          if (!prev || !prev.locationPermissionGrantedToRecipient) return prev;
          return {
            ...prev,
            location: {
              lat: payload.lat,
              lng: payload.lng,
              heading: payload.heading ?? null,
              accuracyMeters: payload.accuracyMeters,
              updatedAt: payload.updatedAt,
              stale: false,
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
          };
        });
      }
    );

    socket.on(
      'journey:status',
      (payload: {
        status: JourneyStatus;
        sharingState: SharingState;
        estimatedArrivalAt: string;
        lastCheckInAt: string | null;
      }) => {
        setView((prev) => {
          if (!prev) return prev;
          const stopped =
            payload.sharingState === 'STOPPED' ||
            payload.status === 'COMPLETED' ||
            payload.status === 'CANCELLED';
          return {
            ...prev,
            status: payload.status,
            sharingState: payload.sharingState,
            estimatedArrivalAt: payload.estimatedArrivalAt,
            lastCheckInAt: payload.lastCheckInAt,
            location: stopped ? null : prev.location,
            points: stopped ? [] : prev.points,
          };
        });
      }
    );

    socket.on('journey:revoked', (payload: { message?: string }) => {
      setView(null);
      setSocketConnected(false);
      setErrorMessage(payload?.message || 'Access to this journey was revoked by the owner.');
    });

    const fallbackPoller = window.setInterval(() => {
      void getRecipientJourneyViewApi(token).then((res) => {
        if (res.success) {
          setView(res.data);
        } else if (res.error.toLowerCase().includes('revoked')) {
          setView(null);
          setErrorMessage(res.error);
        }
      });
    }, 15000);

    return () => {
      window.clearInterval(fallbackPoller);
      socket.disconnect();
    };
  }, [token, view?.journeyId, view?.status]);

  const handleRecoveryOpen = (e: React.FormEvent) => {
    e.preventDefault();
    const extracted = extractTokenInput(recoveryInput);
    if (extracted.length < 32) {
      setRecoveryError('Please paste the full authorized journey link or valid access token from your email.');
      return;
    }
    setRecoveryError(null);
    navigate(`/journey-live?token=${encodeURIComponent(extracted)}`);
  };

  const updatedMs = view?.location?.updatedAt ? Date.parse(view.location.updatedAt) : null;
  const ageExceeded = updatedMs !== null && !Number.isNaN(updatedMs) && nowMs - updatedMs > 60000;
  const isStale = Boolean(
    view?.location &&
      (view.location.stale ||
        ageExceeded ||
        !socketConnected ||
        !isOnline ||
        view.sharingState === 'PAUSED')
  );

  return (
    <div className="min-h-screen bg-[#F6F8F8] py-8 px-4">
      <div className="max-w-4xl mx-auto space-y-5">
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

        {!isOnline && (
          <Notification
            tone="warning"
            title="Offline — Live Updates Paused"
            message="Your device lost internet connectivity. Any displayed coordinates may be outdated until connection is restored."
          />
        )}

        {isLoading ? (
          <LoadingState label="Validating authorized journey access link..." />
        ) : errorMessage || !view ? (
          <Card padding="lg" className="space-y-5">
            <Notification
              tone="error"
              title="Journey View Unavailable"
              message={errorMessage || 'This journey access link is invalid, expired, or has been revoked.'}
            />

            <div className="p-4 rounded-xl bg-[#F6F8F8] border border-[#DCE3E2] space-y-2 text-xs text-[#697575]">
              <p className="font-semibold text-[#202B2B]">How to access a shared journey:</p>
              <ul className="list-disc pl-5 space-y-1">
                <li>
                  Open the AbhayaSakhi journey notification email in your inbox and click{' '}
                  <strong>Open Authorized Journey View</strong> directly.
                </li>
                <li>
                  If access was revoked or the journey ended, the owner must grant access again before coordinates or status can be viewed.
                </li>
              </ul>
            </div>

            <form onSubmit={handleRecoveryOpen} className="space-y-2.5 pt-2 border-t border-[#EDF2F1]">
              <Input
                id="journeyRecoveryLink"
                type="text"
                label="Email client broke the button? Paste your full notification link or token"
                value={recoveryInput}
                onChange={(e) => setRecoveryInput(e.target.value)}
                placeholder="https://.../journey-live?token=..."
              />
              {recoveryError && <p className="text-xs text-[#B91C1C]">{recoveryError}</p>}
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <Button type="submit" variant="primary" size="sm">
                  <KeyRound className="w-4 h-4 mr-1.5" />
                  <span>Open Shared Journey</span>
                </Button>
                {token && (
                  <Button type="button" variant="outline" size="sm" onClick={() => void loadView()}>
                    <RefreshCw className="w-4 h-4 mr-1.5" />
                    <span>Retry Validation</span>
                  </Button>
                )}
                {isAuthenticated ? (
                  <Link
                    to="/journey-guardian"
                    className="inline-flex items-center justify-center px-3.5 py-2 rounded-lg border border-[#DCE3E2] bg-white text-xs sm:text-sm font-medium text-[#202B2B] hover:bg-[#F6F8F8]"
                  >
                    <Navigation className="w-4 h-4 mr-1.5 text-[#116B68]" />
                    <span>Open My Journey Guardian</span>
                  </Link>
                ) : (
                  <Link
                    to="/login"
                    className="inline-flex items-center justify-center px-3.5 py-2 rounded-lg border border-[#DCE3E2] bg-white text-xs sm:text-sm font-medium text-[#202B2B] hover:bg-[#F6F8F8]"
                  >
                    <LogIn className="w-4 h-4 mr-1.5 text-[#116B68]" />
                    <span>Sign In to AbhayaSakhi</span>
                  </Link>
                )}
                <Link
                  to="/"
                  className="inline-flex items-center justify-center px-3.5 py-2 rounded-lg text-xs sm:text-sm font-medium text-[#697575] hover:text-[#202B2B]"
                >
                  Return Home
                </Link>
              </div>
            </form>
          </Card>
        ) : (
          <>
            <Card padding="lg" className="space-y-4">
              <CardHeader className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#EDF2F1]">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Navigation className="w-5 h-5 text-[#116B68]" />
                    <CardTitle>{view.title || 'Shared Journey Monitor'}</CardTitle>
                    <StatusBadge tone={statusTone(view.status)} size="sm">
                      {view.status}
                    </StatusBadge>
                    <StatusBadge tone={view.sharingState === 'LIVE' ? 'success' : 'neutral'} size="sm">
                      Location: {view.sharingState}
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-[#697575]">
                    Shared by <strong>{view.ownerName}</strong> with{' '}
                    <strong>{view.recipientName}</strong>
                  </p>
                </div>

                <div className="flex items-center gap-1.5 text-xs">
                  {socketConnected ? (
                    <span className="inline-flex items-center gap-1 text-[#15803D] font-medium">
                      <Wifi className="w-3.5 h-3.5" />
                      <span>Real-Time Connected</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[#B45309] font-medium">
                      <WifiOff className="w-3.5 h-3.5" />
                      <span>Disconnected (Stale View)</span>
                    </span>
                  )}
                </div>
              </CardHeader>

              {(view.status === 'OVERDUE_WARNING' || view.status === 'ESCALATED') && (
                <Notification
                  tone="warning"
                  title={
                    view.status === 'ESCALATED'
                      ? 'Missed Arrival Escalated'
                      : 'Estimated Arrival Time Passed'
                  }
                  message="Missing GPS updates alone do not confirm an emergency, but the estimated arrival time has passed without arrival confirmation. Try contacting them directly."
                />
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2]">
                  <span className="text-[#697575] block">Destination</span>
                  <span className="font-semibold text-[#202B2B]">
                    {view.destinationLabel || 'Hidden by user privacy setting'}
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2]">
                  <span className="text-[#697575] block">Estimated Arrival</span>
                  <span className="font-semibold text-[#202B2B]">
                    {formatIndianDateTime(view.estimatedArrivalAt)}
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-[#F6F8F8] border border-[#DCE3E2]">
                  <span className="text-[#697575] block">Last Check-In</span>
                  <span className="font-semibold text-[#202B2B]">
                    {view.lastCheckInAt ? formatIndianDateTime(view.lastCheckInAt) : 'None yet'}
                  </span>
                </div>
              </div>
            </Card>

            {/* Authorized Live Location Map */}
            <Card padding="lg" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#202B2B]">
                  Authorized Location Map
                </h2>
                {isStale && view.location && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-[#B45309]">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>Last known coordinates (stale)</span>
                  </span>
                )}
              </div>

              {!view.locationPermissionGrantedToRecipient ? (
                <Notification
                  tone="info"
                  message="You are authorized for journey status & check-in updates, not live GPS coordinates for this recipient."
                />
              ) : (
                <JourneyLiveMap
                  lat={view.location?.lat ?? null}
                  lng={view.location?.lng ?? null}
                  heading={view.location?.heading ?? null}
                  accuracyMeters={view.location?.accuracyMeters ?? null}
                  points={view.points}
                  originLat={view.originLat ?? null}
                  originLng={view.originLng ?? null}
                  originLabel={view.originLabel}
                  destinationLat={view.destinationLat ?? null}
                  destinationLng={view.destinationLng ?? null}
                  destinationLabel={view.destinationLabel}
                  sharingState={view.sharingState}
                  updatedAt={view.location?.updatedAt ?? null}
                  stale={isStale}
                  emptyLabel={
                    view.sharingState === 'STOPPED'
                      ? 'Location sharing stopped by journey owner.'
                      : 'Waiting for owner to transmit initial browser coordinates.'
                  }
                />
              )}
            </Card>

            {/* Check-In History */}
            <Card padding="lg" className="space-y-3">
              <CardHeader className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#116B68]" />
                <CardTitle>Journey Check-In Timeline</CardTitle>
              </CardHeader>
              <div className="divide-y divide-[#EDF2F1] text-xs">
                {view.checkIns.map((c) => (
                  <div key={c.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div>
                      <span className="font-semibold text-[#202B2B]">{c.eventType}</span>
                      {c.note && <p className="text-[#697575]">{c.note}</p>}
                    </div>
                    <span className="text-[#697575] whitespace-nowrap">
                      {formatIndianDateTime(c.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
              <div className="pt-2 border-t border-[#EDF2F1] flex items-center gap-2 text-[11px] text-[#697575]">
                <ShieldAlert className="w-3.5 h-3.5 text-[#116B68]" />
                <span>Private recipient view — never share this link publicly.</span>
              </div>
            </Card>
          </>
        )}
      </div>
    </div>
  );
};

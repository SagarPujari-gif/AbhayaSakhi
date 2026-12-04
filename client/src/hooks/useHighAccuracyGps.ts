import { useCallback, useEffect, useRef, useState } from 'react';
import type { SharingState } from '../types/auth';

export type GpsWatcherState =
  | 'OFF'
  | 'STOPPED'
  | 'PAUSED'
  | 'OFFLINE'
  | 'UPDATING'
  | 'LIVE'
  | 'DENIED'
  | 'TIMEOUT'
  | 'UNAVAILABLE';

export interface GpsFixReading {
  lat: number;
  lng: number;
  accuracyMeters: number;
  heading: number | null;
  speedMps: number | null;
  clientTimestamp: string;
  capturedAtMs: number;
}

interface UseHighAccuracyGpsOptions {
  journeyId: string | null;
  sharingState: SharingState | null;
  shareLocation: boolean;
  isOnline: boolean;
  onValidFix: (fix: GpsFixReading, forceImmediate: boolean) => void | Promise<void>;
}

/**
 * Real browser Geolocation watcher configured strictly with enableHighAccuracy: true.
 * Never fabricates coordinates, smooths away real error radius, or invents compass headings.
 * Automatically cleans up watchPosition on pause/stop/offline/unmount and recovers cleanly.
 */
export function useHighAccuracyGps({
  journeyId,
  sharingState,
  shareLocation,
  isOnline,
  onValidFix,
}: UseHighAccuracyGpsOptions) {
  const [gpsState, setGpsState] = useState<GpsWatcherState>('OFF');
  const [gpsMessage, setGpsMessage] = useState<string | null>(null);
  const [lastFix, setLastFix] = useState<GpsFixReading | null>(null);
  const [restartNonce, setRestartNonce] = useState(0);

  const onValidFixRef = useRef(onValidFix);
  useEffect(() => {
    onValidFixRef.current = onValidFix;
  }, [onValidFix]);

  const retryGps = useCallback(() => {
    setRestartNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!journeyId) {
      setGpsState('OFF');
      setGpsMessage(null);
      setLastFix(null);
      return;
    }

    if (sharingState === 'STOPPED') {
      setGpsState('STOPPED');
      setGpsMessage('Location sharing stopped permanently for this journey.');
      setLastFix(null);
      return;
    }

    if (sharingState !== 'LIVE' || !shareLocation) {
      setGpsState(sharingState === 'PAUSED' ? 'PAUSED' : 'OFF');
      setGpsMessage(
        sharingState === 'PAUSED'
          ? 'Location sharing paused by user.'
          : 'Live location sharing is off.'
      );
      return;
    }

    if (!isOnline) {
      setGpsState('OFFLINE');
      setGpsMessage('Device offline — GPS watcher will resume automatically when network reconnects.');
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsState('UNAVAILABLE');
      setGpsMessage('Browser geolocation is unavailable on this device.');
      return;
    }

    let cancelled = false;
    setGpsState('UPDATING');
    setGpsMessage('Requesting high-accuracy browser GPS fix (only while this tab stays open)...');

    const handlePosition = (pos: GeolocationPosition, forceImmediate: boolean) => {
      if (cancelled) return;
      const lat = Number(pos.coords.latitude.toFixed(6));
      const lng = Number(pos.coords.longitude.toFixed(6));
      const accuracyMeters = Math.max(1, Math.round(pos.coords.accuracy));

      // Keep actual browser heading strictly when valid & finite; never invent a heading
      const heading =
        typeof pos.coords.heading === 'number' &&
        Number.isFinite(pos.coords.heading) &&
        pos.coords.heading >= 0 &&
        pos.coords.heading <= 360
          ? Number(pos.coords.heading.toFixed(1))
          : null;

      const speedMps =
        typeof pos.coords.speed === 'number' &&
        Number.isFinite(pos.coords.speed) &&
        pos.coords.speed >= 0
          ? Number(pos.coords.speed.toFixed(2))
          : null;

      const reading: GpsFixReading = {
        lat,
        lng,
        accuracyMeters,
        heading,
        speedMps,
        clientTimestamp: new Date(pos.timestamp).toISOString(),
        capturedAtMs: Date.now(),
      };

      setLastFix(reading);
      setGpsState('LIVE');
      void onValidFixRef.current(reading, forceImmediate);
    };

    const handleError = (err: GeolocationPositionError) => {
      if (cancelled) return;
      if (err.code === err.PERMISSION_DENIED) {
        setGpsState('DENIED');
        setGpsMessage('Browser location permission denied. Allow location access to share live GPS.');
      } else if (err.code === err.TIMEOUT) {
        setGpsState('TIMEOUT');
        setGpsMessage('GPS fix timed out — keep location enabled and click Retry GPS if outdoors.');
      } else {
        setGpsState('UNAVAILABLE');
        setGpsMessage(`Position unavailable right now (${err.message}).`);
      }
    };

    const geoOptions: PositionOptions = {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 5000,
    };

    navigator.geolocation.getCurrentPosition(
      (pos) => handlePosition(pos, true),
      handleError,
      geoOptions
    );

    const watchId = navigator.geolocation.watchPosition(
      (pos) => handlePosition(pos, false),
      handleError,
      geoOptions
    );

    // Trigger an immediate fresh fix when returning to the tab, unlocking, or restoring bfcache
    const refreshActiveFix = () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      navigator.geolocation.getCurrentPosition(
        (pos) => handlePosition(pos, true),
        handleError,
        geoOptions
      );
    };
    document.addEventListener('visibilitychange', refreshActiveFix);
    window.addEventListener('pageshow', refreshActiveFix);
    window.addEventListener('focus', refreshActiveFix);

    return () => {
      cancelled = true;
      navigator.geolocation.clearWatch(watchId);
      document.removeEventListener('visibilitychange', refreshActiveFix);
      window.removeEventListener('pageshow', refreshActiveFix);
      window.removeEventListener('focus', refreshActiveFix);
    };
  }, [journeyId, sharingState, shareLocation, isOnline, restartNonce]);

  return {
    gpsState,
    gpsStateSetter: setGpsState,
    gpsMessage,
    setGpsMessage,
    lastFix,
    retryGps,
  };
}

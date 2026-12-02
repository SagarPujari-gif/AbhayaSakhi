import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ChevronDown, ChevronUp, Crosshair, MapPinOff } from 'lucide-react';
import type { JourneyPoint, SharingState } from '../../types/auth';
import { AbhayaMap, type AbhayaMapCircle, type AbhayaMapMarker, type AbhayaMapPolyline } from '../map/AbhayaMap';
import { computeWalkingRoute, getTileProviderConfig } from '../../utils/mapConfig';
import {
  buildEndpointPinHtml,
  buildLivePositionMarkerHtml,
  escapeHtml,
  formatCompassDirection,
  formatRelativeAge,
} from '../../utils/mapMarkers';

export interface JourneyLiveMapProps {
  lat: number | null;
  lng: number | null;
  heading?: number | null;
  accuracyMeters: number | null;
  points?: JourneyPoint[];
  originLat?: number | null;
  originLng?: number | null;
  originLabel?: string | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
  destinationLabel?: string | null;
  updatedAt?: string | null;
  sharingState?: SharingState;
  stale?: boolean;
  emptyLabel?: string;
  compact?: boolean;
  gpsWatcherStatus?: string | null;
}

export const JourneyLiveMap: React.FC<JourneyLiveMapProps> = ({
  lat,
  lng,
  heading = null,
  accuracyMeters,
  points = [],
  originLat = null,
  originLng = null,
  originLabel = null,
  destinationLat = null,
  destinationLng = null,
  destinationLabel = null,
  updatedAt,
  sharingState = 'LIVE',
  stale = false,
  emptyLabel = 'No live coordinates available.',
  compact = false,
  gpsWatcherStatus = null,
}) => {
  const [tileStyle, setTileStyle] = useState<'primary' | 'fallback'>('primary');
  const [followMode, setFollowMode] = useState(true);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [plannedRouteCoords, setPlannedRouteCoords] = useState<Array<[number, number]> | null>(null);
  const fetchedRouteKeyRef = useRef<string | null>(null);

  const hasCoords = lat !== null && lng !== null;

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 10000);
    return () => window.clearInterval(id);
  }, []);

  // Fetch genuine OSRM walking geometry when origin & destination coordinates are both present
  useEffect(() => {
    if (
      originLat === null ||
      originLng === null ||
      destinationLat === null ||
      destinationLng === null
    ) {
      setPlannedRouteCoords(null);
      fetchedRouteKeyRef.current = null;
      return;
    }

    const key = `${originLat.toFixed(4)},${originLng.toFixed(4)}->${destinationLat.toFixed(
      4
    )},${destinationLng.toFixed(4)}`;
    if (fetchedRouteKeyRef.current === key) return;
    fetchedRouteKeyRef.current = key;

    let cancelled = false;
    void computeWalkingRoute({
      fromLat: originLat,
      fromLng: originLng,
      toLat: destinationLat,
      toLng: destinationLng,
    }).then((res) => {
      if (cancelled) return;
      if (res.success && res.route) {
        setPlannedRouteCoords(res.route.coordinates);
      } else {
        setPlannedRouteCoords(null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [originLat, originLng, destinationLat, destinationLng]);

  const { markers, polylines, circles, fitPoints } = useMemo(() => {
    if (!hasCoords || lat === null || lng === null) {
      return {
        markers: [] as AbhayaMapMarker[],
        polylines: [] as AbhayaMapPolyline[],
        circles: [] as AbhayaMapCircle[],
        fitPoints: [] as Array<[number, number]>,
      };
    }

    const nextMarkers: AbhayaMapMarker[] = [];
    const nextPolylines: AbhayaMapPolyline[] = [];
    const nextCircles: AbhayaMapCircle[] = [];
    const nextFitPoints: Array<[number, number]> = [[lat, lng]];

    const startPoint: [number, number] | null =
      originLat !== null && originLng !== null
        ? [originLat, originLng]
        : points.length > 0
          ? [points[0].lat, points[0].lng]
          : null;

    if (startPoint) {
      nextFitPoints.push(startPoint);
      nextMarkers.push({
        id: 'journey-start',
        lat: startPoint[0],
        lng: startPoint[1],
        html: buildEndpointPinHtml('Start', '#0D5552'),
        popupHtml: `<div><strong>Journey Start</strong>${
          originLabel ? `<br/>${escapeHtml(originLabel)}` : ''
        }</div>`,
        zIndexOffset: 240,
      });
    }

    if (destinationLat !== null && destinationLng !== null) {
      nextFitPoints.push([destinationLat, destinationLng]);
      nextMarkers.push({
        id: 'journey-dest',
        lat: destinationLat,
        lng: destinationLng,
        html: buildEndpointPinHtml('Dest', '#0F172A'),
        popupHtml: `<div><strong>Authorized Destination</strong><br/>${escapeHtml(
          destinationLabel || 'Shared destination'
        )}</div>`,
        zIndexOffset: 250,
      });

      const corridorPoints =
        plannedRouteCoords && plannedRouteCoords.length >= 2
          ? plannedRouteCoords
          : startPoint
            ? [startPoint, [destinationLat, destinationLng] as [number, number]]
            : [[lat, lng] as [number, number], [destinationLat, destinationLng] as [number, number]];

      nextPolylines.push({
        id: 'planned-corridor',
        points: corridorPoints,
        color: '#475569',
        weight: 3,
        opacity: 0.68,
        dashArray: '6, 8',
      });
    }

    if (points.length >= 2) {
      const trailPoints = points.map((p) => [p.lat, p.lng] as [number, number]);
      trailPoints.forEach((pt) => nextFitPoints.push(pt));
      nextPolylines.push({
        id: 'live-trail',
        points: trailPoints,
        color: '#0F766E',
        weight: 4.5,
        opacity: 0.92,
      });
    }

    if (accuracyMeters && accuracyMeters > 0) {
      nextCircles.push({
        id: 'gps-accuracy',
        lat,
        lng,
        radiusMeters: Math.min(accuracyMeters, 1500),
        color: stale ? '#D97706' : '#0F766E',
        fillColor: stale ? '#FDE68A' : '#0F766E',
        fillOpacity: 0.14,
        weight: 1.5,
      });
    }

    nextMarkers.push({
      id: 'live-gps-puck',
      lat,
      lng,
      html: buildLivePositionMarkerHtml({ stale, sharingState, heading }),
      iconSize: [52, 52],
      iconAnchor: [26, 26],
      zIndexOffset: 600,
      popupHtml: `<div>
        <strong>Live Safety Position</strong><br/>
        <span>${accuracyMeters ? `Accuracy: ±${Math.round(accuracyMeters)}m` : 'GPS active'}</span><br/>
        <span>Updated: ${escapeHtml(formatRelativeAge(updatedAt, nowMs))}</span>
      </div>`,
    });

    return {
      markers: nextMarkers,
      polylines: nextPolylines,
      circles: nextCircles,
      fitPoints: nextFitPoints,
    };
  }, [
    accuracyMeters,
    destinationLabel,
    destinationLat,
    destinationLng,
    hasCoords,
    heading,
    lat,
    lng,
    nowMs,
    originLabel,
    originLat,
    originLng,
    plannedRouteCoords,
    points,
    sharingState,
    stale,
    updatedAt,
  ]);

  if (!hasCoords || lat === null || lng === null) {
    return (
      <div
        className={`${
          compact ? 'h-56' : 'h-80'
        } rounded-xl border border-[#DCE3E2] bg-[#F6F8F8] flex flex-col items-center justify-center text-center p-6 space-y-2`}
      >
        <MapPinOff className="w-8 h-8 text-[#697575]" />
        <p className="text-xs sm:text-sm font-semibold text-[#202B2B]">{emptyLabel}</p>
        <p className="text-[11px] text-[#697575] max-w-sm">
          Coordinates render only when browser location permission and active sharing consent are granted.
        </p>
      </div>
    );
  }

  const stateBadge =
    sharingState === 'STOPPED'
      ? { label: 'STOPPED', bg: 'bg-[#475569] text-white' }
      : sharingState === 'PAUSED'
        ? { label: 'PAUSED', bg: 'bg-[#B45309] text-white' }
        : stale
          ? { label: 'STALE', bg: 'bg-[#D97706] text-white' }
          : { label: 'LIVE', bg: 'bg-[#0F766E] text-white' };

  const isCoarseAccuracy = typeof accuracyMeters === 'number' && accuracyMeters > 100;
  const providerLabel = getTileProviderConfig(tileStyle).shortLabel;

  return (
    <div className="flex flex-col gap-2">
      <AbhayaMap
        center={[lat, lng]}
        zoom={16}
        fitPoints={fitPoints}
        fitKey={`journey-${destinationLat ?? 'none'}-${destinationLng ?? 'none'}`}
        followTarget={{ lat, lng, zoom: 16 }}
        followActive={followMode}
        onUserPan={() => setFollowMode(false)}
        onFollowResume={() => setFollowMode(true)}
        markers={markers}
        polylines={polylines}
        circles={circles}
        tileStyle={tileStyle}
        onTileStyleChange={setTileStyle}
        heightClassName={compact ? 'h-72' : 'h-[430px] sm:h-[490px] lg:h-[540px]'}
        ariaLabel="Live Journey Guardian OpenStreetMap"
        topLeftOverlay={
          <>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold shadow-sm ${stateBadge.bg}`}
            >
              {!stale && sharingState === 'LIVE' && (
                <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
              )}
              <span>{stateBadge.label}</span>
            </span>

            <span
              className={`px-2.5 py-1 rounded-full bg-white/95 border text-[11px] font-medium shadow-sm ${
                isCoarseAccuracy
                  ? 'border-[#FDE68A] text-[#B45309]'
                  : 'border-[#DCE3E2] text-[#202B2B]'
              }`}
            >
              {accuracyMeters ? `±${Math.round(accuracyMeters)}m GPS` : 'GPS active'}
            </span>

            {typeof heading === 'number' && Number.isFinite(heading) && !stale && (
              <span className="px-2.5 py-1 rounded-full bg-white/95 border border-[#DCE3E2] text-[11px] font-medium text-[#0F766E] shadow-sm">
                Heading {Math.round(heading)}° ({formatCompassDirection(heading)})
              </span>
            )}

            <span className="px-2.5 py-1 rounded-full bg-white/95 border border-[#DCE3E2] text-[11px] text-[#697575] shadow-sm">
              {formatRelativeAge(updatedAt, nowMs)}
            </span>
          </>
        }
        bottomLeftOverlay={
          !followMode ? (
            <button
              type="button"
              onClick={() => setFollowMode(true)}
              className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/95 border border-[#0F766E] text-[#0F766E] text-xs font-semibold shadow-md hover:bg-[#F0FDFA]"
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span>Re-center Follow Mode</span>
            </button>
          ) : undefined
        }
      />

      {/* Crisp Footer Summary & Optional GPS Diagnostics Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#697575] px-1">
        <span>
          {points.length} GPS point{points.length === 1 ? '' : 's'} &bull;{' '}
          {followMode ? 'Follow: ON' : 'Manual explore'} &bull;{' '}
          {stale ? 'Stale / Last Known: ' : 'Updated: '}
          {updatedAt
            ? new Date(updatedAt).toLocaleTimeString('en-IN', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              })
            : 'Pending'}
        </span>

        <button
          type="button"
          onClick={() => setShowDiagnostics((v) => !v)}
          className="inline-flex items-center gap-1 font-semibold text-[#116B68] hover:underline"
        >
          <Activity className="w-3.5 h-3.5" />
          <span>GPS Diagnostics</span>
          {showDiagnostics ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {showDiagnostics && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 rounded-xl bg-[#F6F8F8] border border-[#DCE3E2] text-[11px] text-[#202B2B]">
          <div>
            <span className="text-[#697575] block">Coordinates</span>
            <span className="font-mono font-semibold">
              {lat.toFixed(6)}, {lng.toFixed(6)}
            </span>
          </div>
          <div>
            <span className="text-[#697575] block">Reported Accuracy</span>
            <span className={`font-semibold ${isCoarseAccuracy ? 'text-[#B45309]' : ''}`}>
              {accuracyMeters ? `±${Math.round(accuracyMeters)}m` : 'Not reported'}
              {isCoarseAccuracy ? ' (coarse IP/Wi-Fi)' : ''}
            </span>
          </div>
          <div>
            <span className="text-[#697575] block">Heading</span>
            <span className="font-semibold">
              {typeof heading === 'number' && Number.isFinite(heading)
                ? `${Math.round(heading)}° (${formatCompassDirection(heading)})`
                : 'Unavailable (stationary)'}
            </span>
          </div>
          <div>
            <span className="text-[#697575] block">Signal &amp; Renderer</span>
            <span className="font-semibold">
              {gpsWatcherStatus || sharingState} ({stale ? 'Stale' : 'Fresh'}) &bull; {providerLabel}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

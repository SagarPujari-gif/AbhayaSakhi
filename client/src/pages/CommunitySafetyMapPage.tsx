import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import L from 'leaflet';
import {
  AlertTriangle,
  Building2,
  Compass,
  Filter,
  Layers,
  Map as MapIcon,
  MessageSquarePlus,
  Navigation,
  RefreshCw,
  Route,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  createSafetyReportApi,
  deleteSafetyReportApi,
  getOsmSafetyFacilitiesApi,
  getSafetyMapHeatmapApi,
  getSafetyMapReportsApi,
  moderateSafetyReportApi,
  type SafetyHeatmapCell,
} from '../services/api';
import type {
  GeocodeResult,
  OsmSafetyFacility,
  OsmSafetyFacilityKind,
  PublicSafetyReport,
  SafeExitRouteResult,
  SafetyModerationStatus,
  SafetyReportCategory,
} from '../types/auth';
import { WorkspaceNav } from '../components/layout/WorkspaceNav';
import {
  AbhayaMap,
  type AbhayaMapCircle,
  type AbhayaMapMarker,
  type AbhayaMapPolyline,
} from '../components/map/AbhayaMap';
import {
  Button,
  Card,
  EmptyState,
  Input,
  LoadingState,
  Modal,
  Notification,
  Select,
  StatusBadge,
} from '../components/ui';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useMapFullscreen } from '../hooks/useMapFullscreen';
import { formatIndianDateTime } from '../utils/formatters';
import {
  computeWalkingRoute,
  getTileProviderConfig,
  searchOpenStreetMapPlaces,
} from '../utils/mapConfig';
import {
  buildClusterBadgeHtml,
  buildEndpointPinHtml,
  buildFacilityPinHtml,
  buildLivePositionMarkerHtml,
  buildSafetyReportPinHtml,
  escapeHtml,
} from '../utils/mapMarkers';
import {
  filterSafetyFacilities,
  toggleFacilityCategorySelection,
} from '../utils/safetyMapFilters';

const DEFAULT_CENTER: [number, number] = [12.9716, 77.5946];
const DEFAULT_ZOOM = 14;

const CATEGORY_META: Record<
  SafetyReportCategory,
  { label: string; short: string; color: string; bg: string }
> = {
  STREETLIGHT: {
    label: 'Broken Streetlight / Dark Stretch',
    short: 'Streetlight',
    color: '#B45309',
    bg: '#FEF3C7',
  },
  BUS_STOP: {
    label: 'Unsafe Bus Shelter / Stop',
    short: 'Bus Stop',
    color: '#C2410C',
    bg: '#FFEDD5',
  },
  PATHWAY: {
    label: 'Damaged Pathway / Obstruction',
    short: 'Pathway',
    color: '#991B1B',
    bg: '#FEE2E2',
  },
  ISOLATED_STRETCH: {
    label: 'Isolated / Low-Footfall Stretch',
    short: 'Isolated',
    color: '#7C2D12',
    bg: '#FED7AA',
  },
  PUBLIC_TRANSIT: {
    label: 'Transit Corridor Observation',
    short: 'Transit',
    color: '#0F766E',
    bg: '#CCFBF1',
  },
  CROWDED_HUB: {
    label: 'Crowded Commuter Hub',
    short: 'Hub',
    color: '#116B68',
    bg: '#E8F0EB',
  },
};

const FACILITY_PALETTE: Record<
  OsmSafetyFacilityKind,
  { label: string; shortLabel: string; shortCode: string; color: string }
> = {
  BUS_STOP: { label: 'Bus Stops & Stations', shortLabel: 'Bus Stops', shortCode: 'B', color: '#0369A1' },
  POLICE: { label: 'Police Stations & Posts', shortLabel: 'Police', shortCode: 'P', color: '#1D4ED8' },
  HOSPITAL: { label: 'Hospitals & Clinics', shortLabel: 'Hospitals', shortCode: 'H', color: '#15803D' },
  PHARMACY: { label: 'Pharmacies', shortLabel: 'Pharmacies', shortCode: 'Rx', color: '#0F766E' },
  TOILET: { label: 'Public Toilets', shortLabel: 'Toilets', shortCode: 'WC', color: '#7C3AED' },
  TRANSIT_RAIL: { label: 'Metro & Rail Stations', shortLabel: 'Metro/Rail', shortCode: 'M', color: '#4338CA' },
  PETROL: { label: 'Petrol / Fuel Stations', shortLabel: 'Petrol', shortCode: 'F', color: '#C2410C' },
  PUBLIC_BUILDING: { label: 'Public & Civic Buildings', shortLabel: 'Public Bldgs', shortCode: 'G', color: '#475569' },
};

const FACILITY_RADIUS_OPTIONS = [
  { value: 500, label: 'Within 500 m' },
  { value: 1000, label: 'Within 1 km' },
  { value: 2000, label: 'Within 2 km' },
  { value: 3000, label: 'Within 3 km' },
  { value: 5000, label: 'Within 5 km' },
];

function formatDistanceLabel(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return 'Distance unknown';
  if (meters < 1000) return `${Math.round(meters)} m away`;
  return `${(meters / 1000).toFixed(2)} km away`;
}

interface FacilityCluster {
  id: string;
  lat: number;
  lng: number;
  items: OsmSafetyFacility[];
}

function clusterFacilitiesByZoom(items: OsmSafetyFacility[], zoom: number): FacilityCluster[] {
  const clusterRadius = zoom >= 15 ? 0 : zoom >= 13 ? 220 : zoom >= 11 ? 900 : 4000;
  if (clusterRadius <= 0) {
    return items.map((f) => ({ id: f.id, lat: f.lat, lng: f.lng, items: [f] }));
  }

  const visited = new Set<string>();
  const clusters: FacilityCluster[] = [];
  for (const item of items) {
    if (visited.has(item.id)) continue;
    visited.add(item.id);
    const group = [item];
    for (const other of items) {
      if (visited.has(other.id)) continue;
      if (haversineMeters(item.lat, item.lng, other.lat, other.lng) <= clusterRadius) {
        visited.add(other.id);
        group.push(other);
      }
    }
    const avgLat = group.reduce((s, x) => s + x.lat, 0) / group.length;
    const avgLng = group.reduce((s, x) => s + x.lng, 0) / group.length;
    clusters.push({ id: `fc_${item.id}`, lat: avgLat, lng: avgLng, items: group });
  }
  return clusters;
}

function formatModerationLabel(
  status: SafetyModerationStatus,
  isOwner?: boolean
): {
  label: string;
  tone: 'warning' | 'primary' | 'success' | 'neutral';
  detail: string;
} {
  if (status === 'VERIFIED_FINDING') {
    return {
      label: 'Verified Finding (Reviewed)',
      tone: 'success',
      detail: 'Reviewed by an AbhayaSakhi moderator.',
    };
  }
  if (status === 'RESOLVED_BY_CIVIC') {
    return {
      label: 'Civic Issue Addressed',
      tone: 'success',
      detail: 'Marked resolved after moderator verification.',
    };
  }
  if (status === 'UNDER_REVIEW') {
    return {
      label: isOwner ? 'Under Review (Private to You)' : 'Under Moderator Review',
      tone: 'primary',
      detail: 'Queued with moderation team — hidden from general public view.',
    };
  }
  return {
    label: isOwner ? 'Pending Review (Private to You)' : 'Pending Moderator Review',
    tone: 'warning',
    detail: 'Visible only to you and moderators until verified.',
  };
}

function haversineMeters(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function clusterRadiusForZoom(zoom: number): number {
  if (zoom >= 15) return 0;
  if (zoom >= 13) return 380;
  if (zoom >= 11) return 1800;
  if (zoom >= 9) return 8000;
  return 45000;
}

interface ReportCluster {
  id: string;
  lat: number;
  lng: number;
  reports: PublicSafetyReport[];
}

function clusterReportsByZoom(reports: PublicSafetyReport[], zoom: number): ReportCluster[] {
  const radius = clusterRadiusForZoom(zoom);
  if (radius <= 0) {
    return reports.map((r) => ({ id: r.id, lat: r.lat, lng: r.lng, reports: [r] }));
  }

  const visited = new Set<string>();
  const clusters: ReportCluster[] = [];

  for (const r of reports) {
    if (visited.has(r.id)) continue;
    visited.add(r.id);
    const group = [r];
    for (const other of reports) {
      if (visited.has(other.id)) continue;
      if (haversineMeters(r.lat, r.lng, other.lat, other.lng) <= radius) {
        visited.add(other.id);
        group.push(other);
      }
    }
    const avgLat = group.reduce((s, x) => s + x.lat, 0) / group.length;
    const avgLng = group.reduce((s, x) => s + x.lng, 0) / group.length;
    clusters.push({ id: `c_${r.id}`, lat: avgLat, lng: avgLng, reports: group });
  }
  return clusters;
}

export const CommunitySafetyMapPage: React.FC = () => {
  useDocumentTitle('Community Safety Intelligence Map');
  const { user, isAuthenticated } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const isStaffModerator = user?.role === 'ADMIN' || user?.role === 'MODERATOR';

  const [tileStyle, setTileStyle] = useState<'primary' | 'fallback'>('primary');

  // Data Filters (strictly isolated from Overpass facilities)
  const initialCat = searchParams.get('category') || 'ALL';
  const [categoryFilter, setCategoryFilter] = useState<string>(
    initialCat === 'ALL' || initialCat in CATEGORY_META ? initialCat : 'ALL'
  );
  const [moderationFilter, setModerationFilter] = useState<
    'ALL_VISIBLE' | 'COMMUNITY_CONCERN' | 'MODERATOR_REVIEWED'
  >('ALL_VISIBLE');
  const [daysFilter, setDaysFilter] = useState<number | 'ALL'>('ALL');
  const [textFilter, setTextFilter] = useState('');

  // Map Layers (Real-data only)
  const [showConcernsLayer, setShowConcernsLayer] = useState(true);
  const [showReviewedLayer, setShowReviewedLayer] = useState(true);
  const [showFacilitiesLayer, setShowFacilitiesLayer] = useState(true);
  const [showDensityLayer, setShowDensityLayer] = useState(true);
  const [heatmapLevelFilter, setHeatmapLevelFilter] = useState<'ALL' | 'LOW' | 'MODERATE' | 'HIGH' | 'HIGHEST'>('ALL');
  const [heatmapCells, setHeatmapCells] = useState<SafetyHeatmapCell[]>([]);
  const [heatmapLoading, setHeatmapLoading] = useState(false);
  const [heatmapTotalEligible, setHeatmapTotalEligible] = useState(0);
  const [heatmapDisclaimer, setHeatmapDisclaimer] = useState<string>(
    'Heatmap intensity reflects eligible community-reported safety concerns, not verified crime statistics or a guarantee of safety. Absence of reports does not mean an area is safe.'
  );
  const [, setShowFacilityInfo] = useState(false);
  const [showLayerPopover, setShowLayerPopover] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Public Places Filters (OpenStreetMap Overpass — [] means all 8 categories)
  const [selectedFacilityKinds, setSelectedFacilityKinds] = useState<OsmSafetyFacilityKind[]>([]);
  const [facilityRadiusMeters, setFacilityRadiusMeters] = useState<number>(2000);
  const [facilitySearchText, setFacilitySearchText] = useState<string>('');
  const [facilityFetchedAt, setFacilityFetchedAt] = useState<string | null>(null);
  const [facilityAnchor, setFacilityAnchor] = useState<{ lat: number; lng: number } | null>({
    lat: DEFAULT_CENTER[0],
    lng: DEFAULT_CENTER[1],
  });

  // Reports & Selection
  const [reports, setReports] = useState<PublicSafetyReport[]>([]);
  const [summary, setSummary] = useState({ total: 0, communityConcerns: 0, moderatorReviewed: 0 });
  const [isLoadingReports, setIsLoadingReports] = useState(true);
  const [mapError, setMapError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [selectedReport, setSelectedReport] = useState<PublicSafetyReport | null>(null);
  const [selectedFacility, setSelectedFacility] = useState<OsmSafetyFacility | null>(null);

  // Geolocation & Top Place Search
  const [userLocation, setUserLocation] = useState<{
    lat: number;
    lng: number;
    accuracyMeters: number | null;
  } | null>(null);
  const [geoWarning, setGeoWarning] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<GeocodeResult[]>([]);
  const [searchProviderLabel, setSearchProviderLabel] = useState<string | null>(null);
  const [isSearchingPlace, setIsSearchingPlace] = useState(false);

  // Infrastructure Layer State
  const [facilities, setFacilities] = useState<OsmSafetyFacility[]>([]);
  const [facilityAvailable, setFacilityAvailable] = useState(true);
  const [facilityNotice, setFacilityNotice] = useState<string | null>(null);
  const [facilityStale, setFacilityStale] = useState(false);
  const [isLoadingFacilities, setIsLoadingFacilities] = useState(false);
  const clientFacilityCacheRef = useRef(
    new Map<
      string,
      {
        available: boolean;
        stale: boolean;
        fetchedAt?: string;
        facilities: OsmSafetyFacility[];
        reason?: string;
        ts: number;
      }
    >()
  );

  // Origin & Destination Route Planner (OSRM Real Walking Directions)
  const [routeOriginInput, setRouteOriginInput] = useState('');
  const [routeOriginPoint, setRouteOriginPoint] = useState<{
    lat: number;
    lng: number;
    label: string;
  } | null>(null);
  const [routeOriginResults, setRouteOriginResults] = useState<GeocodeResult[]>([]);
  const [isSearchingRouteOrigin, setIsSearchingRouteOrigin] = useState(false);

  const [routeDestInput, setRouteDestInput] = useState('');
  const [routeDestPoint, setRouteDestPoint] = useState<{
    lat: number;
    lng: number;
    label: string;
  } | null>(null);
  const [routeDestResults, setRouteDestResults] = useState<GeocodeResult[]>([]);
  const [isSearchingRouteDest, setIsSearchingRouteDest] = useState(false);

  const [mapClickPickMode, setMapClickPickMode] = useState<'ORIGIN' | 'DESTINATION' | null>(null);
  const [activeRoute, setActiveRoute] = useState<SafeExitRouteResult | null>(null);
  const [routeTargetLabel, setRouteTargetLabel] = useState<string | null>(null);
  const [isLoadingRoute, setIsLoadingRoute] = useState(false);

  // Submission Modal & Draft Pin
  const isReportOpen = searchParams.get('view') === 'report';
  const [draftCategory, setDraftCategory] = useState<SafetyReportCategory>('STREETLIGHT');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftArea, setDraftArea] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftCoords, setDraftCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [isSubmittingReport, setIsSubmittingReport] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Shared Map Ref & Viewport
  const mapRef = useRef<L.Map | null>(null);
  const currentCenterRef = useRef<{ lat: number; lng: number }>({
    lat: DEFAULT_CENTER[0],
    lng: DEFAULT_CENTER[1],
  });
  const [currentZoom, setCurrentZoom] = useState(DEFAULT_ZOOM);
  const didAutoFocusReportsRef = useRef(false);

  const invalidateMapViewport = useCallback(() => {
    mapRef.current?.invalidateSize({ animate: false, pan: false });
  }, []);

  const { rootRef, isFullscreen, toggleFullscreen, exitFullscreen } = useMapFullscreen({
    onLayoutSettled: invalidateMapViewport,
  });

  useEffect(() => {
    const t = window.setTimeout(invalidateMapViewport, 70);
    return () => window.clearTimeout(t);
  }, [mobileFiltersOpen, selectedReport, selectedFacility, invalidateMapViewport]);

  const fetchReports = useCallback(async () => {
    setIsLoadingReports(true);
    setMapError(null);
    const res = await getSafetyMapReportsApi({
      category: categoryFilter,
      moderation: moderationFilter,
      days: daysFilter,
      search: textFilter.trim() || undefined,
    });
    setIsLoadingReports(false);

    if (res.success) {
      setReports(res.data.reports);
      setSummary(res.data.summary);
      setSelectedReport((prev) =>
        prev ? res.data.reports.find((r) => r.id === prev.id) ?? null : null
      );
    } else {
      setMapError(res.error);
    }
  }, [categoryFilter, moderationFilter, daysFilter, textFilter]);

  useEffect(() => {
    void fetchReports();
  }, [fetchReports]);

  useEffect(() => {
    if (!showDensityLayer) {
      setHeatmapCells([]);
      return;
    }
    const controller = new AbortController();
    const target = facilityAnchor || userLocation;
    const timer = setTimeout(() => {
      setHeatmapLoading(true);
      void getSafetyMapHeatmapApi({
        lat: target?.lat ?? null,
        lng: target?.lng ?? null,
        radius: target ? facilityRadiusMeters : null,
        category: categoryFilter as SafetyReportCategory | 'ALL',
        days: daysFilter as 7 | 30 | 'ALL',
        signal: controller.signal,
      })
        .then((res) => {
          if (res.success && res.data) {
            setHeatmapCells(res.data.cells);
            setHeatmapTotalEligible(res.data.totalEligibleReports);
            if (res.data.disclaimer) setHeatmapDisclaimer(res.data.disclaimer);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setHeatmapLoading(false);
        });
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [showDensityLayer, facilityAnchor, userLocation, facilityRadiusMeters, categoryFilter, daysFilter]);

  const visibleReports = useMemo(
    () =>
      reports.filter((r) => {
        if (r.isReviewed && !showReviewedLayer) return false;
        if (!r.isReviewed && !showConcernsLayer) return false;
        return true;
      }),
    [reports, showConcernsLayer, showReviewedLayer]
  );

  const panOrFlyTo = useCallback((lat: number, lng: number, zoom?: number) => {
    currentCenterRef.current = { lat, lng };
    const map = mapRef.current;
    if (!map) return;
    if (typeof zoom === 'number') {
      map.flyTo([lat, lng], zoom, { duration: 0.65 });
    } else {
      map.panTo([lat, lng], { animate: true });
    }
  }, []);

  // Center once on nearby visible reports when focused in the same metro area (never zoom out broadly)
  useEffect(() => {
    if (didAutoFocusReportsRef.current || visibleReports.length === 0 || !mapRef.current) return;
    didAutoFocusReportsRef.current = true;
    if (visibleReports.length === 1) {
      panOrFlyTo(visibleReports[0].lat, visibleReports[0].lng, 15);
      void loadFacilitiesAround(visibleReports[0].lat, visibleReports[0].lng, false);
    } else {
      const bounds = L.latLngBounds(visibleReports.map((r) => [r.lat, r.lng] as [number, number]));
      const latSpan = Math.abs(bounds.getNorth() - bounds.getSouth());
      const lngSpan = Math.abs(bounds.getEast() - bounds.getWest());
      if (latSpan <= 1.2 && lngSpan <= 1.2) {
        mapRef.current.fitBounds(bounds.pad(0.25), { maxZoom: 15 });
        const center = bounds.getCenter();
        currentCenterRef.current = { lat: center.lat, lng: center.lng };
        void loadFacilitiesAround(center.lat, center.lng, false);
      }
    }
  }, [panOrFlyTo, visibleReports]);

  const loadFacilitiesAround = useCallback(
    async (
      lat: number,
      lng: number,
      forceRefresh = false,
      radiusOverride?: number
    ) => {
      const targetRadius = radiusOverride ?? facilityRadiusMeters;
      const gridKey = `${lat.toFixed(2)}:${lng.toFixed(2)}:${targetRadius}:ALL`;
      setFacilityAnchor({ lat, lng });

      const localCached = clientFacilityCacheRef.current.get(gridKey);
      if (
        !forceRefresh &&
        localCached &&
        localCached.available &&
        Date.now() - localCached.ts < 10 * 60 * 1000
      ) {
        setFacilities(localCached.facilities);
        setFacilityAvailable(true);
        setFacilityStale(localCached.stale);
        setFacilityFetchedAt(localCached.fetchedAt || new Date(localCached.ts).toISOString());
        setFacilityNotice(localCached.reason || null);
        return;
      }

      setIsLoadingFacilities(true);
      const res = await getOsmSafetyFacilitiesApi(
        lat,
        lng,
        targetRadius,
        forceRefresh,
        'ALL'
      );
      setIsLoadingFacilities(false);

      if (res.success) {
        setFacilities(res.data.facilities);
        setFacilityAvailable(res.data.available);
        setFacilityStale(res.data.stale);
        setFacilityFetchedAt(res.data.fetchedAt || new Date().toISOString());
        if (!res.data.available) {
          setFacilityNotice(
            res.data.reason ||
              'Some public-place providers are temporarily unavailable. Community safety reports and heatmap are still available.'
          );
        } else if (res.data.facilities.length === 0) {
          setFacilityNotice(
            `No tagged OpenStreetMap public facilities matched within ${(targetRadius / 1000).toFixed(
              1
            )} km.`
          );
          clientFacilityCacheRef.current.set(gridKey, {
            available: true,
            stale: res.data.stale,
            fetchedAt: res.data.fetchedAt,
            facilities: [],
            reason: `No tagged nodes found within ${(targetRadius / 1000).toFixed(1)} km.`,
            ts: Date.now(),
          });
        } else {
          setFacilityNotice(res.data.reason || null);
          clientFacilityCacheRef.current.set(gridKey, {
            available: true,
            stale: res.data.stale,
            fetchedAt: res.data.fetchedAt,
            facilities: res.data.facilities,
            reason: res.data.reason,
            ts: Date.now(),
          });
        }
      } else {
        setFacilityAvailable(false);
        setFacilityStale(false);
        setFacilityNotice('Public places discovery layer is temporarily unavailable.');
      }
    },
    [facilityRadiusMeters]
  );

  // Auto-center via GPS when already granted; otherwise load public places once around the focused default viewport
  const didAutoLocateRef = useRef(false);
  useEffect(() => {
    if (didAutoLocateRef.current) return;
    didAutoLocateRef.current = true;

    const loadDefaultViewport = () => {
      void loadFacilitiesAround(DEFAULT_CENTER[0], DEFAULT_CENTER[1], false);
    };

    if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
      loadDefaultViewport();
      return;
    }

    void navigator.permissions
      .query({ name: 'geolocation' as PermissionName })
      .then((perm) => {
        if (perm.state === 'granted' && navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              const coords = {
                lat: Number(pos.coords.latitude.toFixed(6)),
                lng: Number(pos.coords.longitude.toFixed(6)),
                accuracyMeters: Math.round(pos.coords.accuracy),
              };
              setUserLocation(coords);
              didAutoFocusReportsRef.current = true;
              panOrFlyTo(coords.lat, coords.lng, 15);
              void loadFacilitiesAround(coords.lat, coords.lng, false);
            },
            () => {
              loadDefaultViewport();
            },
            { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
          );
        } else {
          loadDefaultViewport();
        }
      })
      .catch(() => {
        loadDefaultViewport();
      });
  }, [loadFacilitiesAround, panOrFlyTo]);

  // Trigger place reload when distance radius changes around the active map anchor
  useEffect(() => {
    if (!showFacilitiesLayer) return;
    const target = facilityAnchor || userLocation;
    if (!target) return;
    void loadFacilitiesAround(target.lat, target.lng, false, facilityRadiusMeters);
  }, [facilityRadiusMeters, showFacilitiesLayer, loadFacilitiesAround]);

  const handleToggleFacilitiesLayer = () => {
    const next = !showFacilitiesLayer;
    setShowFacilitiesLayer(next);
    if (next) {
      const target = facilityAnchor || userLocation || currentCenterRef.current;
      void loadFacilitiesAround(target.lat, target.lng, false);
    } else {
      setShowFacilityInfo(false);
    }
  };

  const handleRetryFacilities = () => {
    const target = facilityAnchor || userLocation || currentCenterRef.current;
    void loadFacilitiesAround(target.lat, target.lng, true);
  };

  const handleSearchThisMapArea = () => {
    const center = currentCenterRef.current;
    setShowFacilitiesLayer(true);
    void loadFacilitiesAround(center.lat, center.lng, false);
  };

  const handleLocateMe = () => {
    setGeoWarning(null);
    if (!navigator.geolocation) {
      setGeoWarning('Browser geolocation is unavailable on this device.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracyMeters: Math.round(pos.coords.accuracy),
        };
        setUserLocation(coords);
        panOrFlyTo(coords.lat, coords.lng, 15);
        if (showFacilitiesLayer) {
          void loadFacilitiesAround(coords.lat, coords.lng, false);
        }
      },
      (err) => {
        setGeoWarning(
          err.code === err.PERMISSION_DENIED
            ? 'Location permission denied. Use the search bar or pan manually.'
            : `Unable to acquire high-accuracy GPS fix (${err.message}).`
        );
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  };

  const handleSearchPlaces = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (q.length < 2) return;
    setIsSearchingPlace(true);
    setMapError(null);
    setGeoWarning(null);

    const res = await searchOpenStreetMapPlaces(q);
    setIsSearchingPlace(false);

    if (res.success) {
      setSearchResults(res.results);
      setSearchProviderLabel(res.provider);
      if (res.results.length === 0) {
        setGeoWarning(`No matching OpenStreetMap locations found for "${q}".`);
      }
    } else {
      setMapError(res.error || 'Place lookup failed.');
    }
  };

  const handlePickSearchResult = (place: GeocodeResult) => {
    setSearchResults([]);
    setSelectedFacility(null);
    setSearchQuery(place.displayName.split(',')[0] || place.displayName);
    setFacilityAnchor({ lat: place.lat, lng: place.lng });
    panOrFlyTo(place.lat, place.lng, 15);
    if (showFacilitiesLayer) {
      void loadFacilitiesAround(place.lat, place.lng, false);
    }
    if (isReportOpen) {
      setDraftCoords({ lat: place.lat, lng: place.lng });
      if (!draftArea) setDraftArea(place.displayName.slice(0, 120));
    }
  };

  // Origin & Destination Route Planner Handlers
  const handleSearchRouteOrigin = async () => {
    const q = routeOriginInput.trim();
    if (q.length < 2) return;
    setIsSearchingRouteOrigin(true);
    const res = await searchOpenStreetMapPlaces(q);
    setIsSearchingRouteOrigin(false);
    if (res.success) {
      setRouteOriginResults(res.results);
      if (res.results.length === 0) {
        setGeoWarning(`No OpenStreetMap start locations found for "${q}".`);
      }
    } else {
      setMapError(res.error || 'Origin lookup failed.');
    }
  };

  const handleSearchRouteDest = async () => {
    const q = routeDestInput.trim();
    if (q.length < 2) return;
    setIsSearchingRouteDest(true);
    const res = await searchOpenStreetMapPlaces(q);
    setIsSearchingRouteDest(false);
    if (res.success) {
      setRouteDestResults(res.results);
      if (res.results.length === 0) {
        setGeoWarning(`No OpenStreetMap destination locations found for "${q}".`);
      }
    } else {
      setMapError(res.error || 'Destination lookup failed.');
    }
  };

  const handleUseMyGpsAsOrigin = () => {
    setGeoWarning(null);
    if (userLocation) {
      setRouteOriginPoint({ lat: userLocation.lat, lng: userLocation.lng, label: 'My Current GPS' });
      setRouteOriginInput('My Current GPS');
      setRouteOriginResults([]);
      return;
    }
    if (!navigator.geolocation) {
      setGeoWarning('Browser geolocation unavailable. Search an origin place or click on the map.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracyMeters: Math.round(pos.coords.accuracy),
        };
        setUserLocation(coords);
        setRouteOriginPoint({ lat: coords.lat, lng: coords.lng, label: 'My Current GPS' });
        setRouteOriginInput('My Current GPS');
        setRouteOriginResults([]);
      },
      () => {
        setGeoWarning('Location permission denied. Search an origin address or click "Pick Start on Map".');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  };

  const handleComputePlannedRoute = async () => {
    if (!routeOriginPoint || !routeDestPoint) {
      setGeoWarning('Select both an origin and destination to calculate an OSRM walking route.');
      return;
    }
    setMapError(null);
    setGeoWarning(null);
    setIsLoadingRoute(true);
    const outcome = await computeWalkingRoute({
      fromLat: routeOriginPoint.lat,
      fromLng: routeOriginPoint.lng,
      toLat: routeDestPoint.lat,
      toLng: routeDestPoint.lng,
    });
    setIsLoadingRoute(false);

    if (outcome.success && outcome.route) {
      setActiveRoute(outcome.route);
      setRouteTargetLabel(`${routeOriginPoint.label} → ${routeDestPoint.label}`);
      if (mapRef.current && outcome.route.coordinates.length >= 2) {
        mapRef.current.fitBounds(L.latLngBounds(outcome.route.coordinates).pad(0.22));
      }
    } else {
      setMapError(outcome.error || 'Unable to compute walking route between these points.');
    }
  };

  const handleRequestSafeExitRoute = async (toLat: number, toLng: number, label: string) => {
    if (
      !Number.isFinite(toLat) ||
      !Number.isFinite(toLng) ||
      toLat < -90 ||
      toLat > 90 ||
      toLng < -180 ||
      toLng > 180
    ) {
      setMapError('Invalid destination coordinates.');
      return;
    }
    setMapError(null);
    setGeoWarning(null);
    setActiveRoute(null);
    setIsLoadingRoute(true);
    setRouteDestPoint({ lat: toLat, lng: toLng, label });
    setRouteDestInput(label);

    const requestWithOrigin = async (fromLat: number, fromLng: number, originTitle: string) => {
      setRouteOriginPoint({ lat: fromLat, lng: fromLng, label: originTitle });
      setRouteOriginInput(originTitle);
      const outcome = await computeWalkingRoute({ fromLat, fromLng, toLat, toLng });
      setIsLoadingRoute(false);
      if (outcome.success && outcome.route) {
        setActiveRoute(outcome.route);
        setRouteTargetLabel(`${originTitle} → ${label}`);
        if (mapRef.current && outcome.route.coordinates.length >= 2) {
          mapRef.current.fitBounds(L.latLngBounds(outcome.route.coordinates).pad(0.22), {
            maxZoom: 16,
          });
        }
      } else {
        setActiveRoute(null);
        setMapError(outcome.error || 'Walking route unavailable for this pair.');
      }
    };

    if (userLocation) {
      await requestWithOrigin(userLocation.lat, userLocation.lng, 'My Current GPS');
      return;
    }

    if (facilityAnchor) {
      await requestWithOrigin(facilityAnchor.lat, facilityAnchor.lng, 'Search Center');
      return;
    }

    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const origin = {
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            accuracyMeters: Math.round(pos.coords.accuracy),
          };
          setUserLocation(origin);
          void requestWithOrigin(origin.lat, origin.lng, 'My Current GPS');
        },
        () => {
          setIsLoadingRoute(false);
          setGeoWarning('Allow browser location ("Use My GPS") or choose a Start point in the Route Planner.');
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
      );
    } else {
      setIsLoadingRoute(false);
      setGeoWarning('Choose a Start location in the Route Planner to compute a walking route.');
    }
  };

  const handleClearRoute = () => {
    setActiveRoute(null);
    setRouteTargetLabel(null);
    setRouteOriginPoint(null);
    setRouteOriginInput('');
    setRouteDestPoint(null);
    setRouteDestInput('');
    setMapClickPickMode(null);
  };

  const handleOpenReportModal = () => {
    setSubmitError(null);
    void exitFullscreen();
    if (!draftCoords) {
      const c = userLocation || currentCenterRef.current;
      setDraftCoords({ lat: Number(c.lat.toFixed(6)), lng: Number(c.lng.toFixed(6)) });
    }
    const next = new URLSearchParams(searchParams);
    next.set('view', 'report');
    setSearchParams(next, { replace: false });
  };

  const handleCloseReportModal = () => {
    setSubmitError(null);
    const next = new URLSearchParams(searchParams);
    next.delete('view');
    setSearchParams(next, { replace: true });
  };

  const handleSubmitSafetyReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftCoords) {
      setSubmitError('Select a coordinate pin on the map or use Search/Locate Me.');
      return;
    }
    setIsSubmittingReport(true);
    setSubmitError(null);
    const res = await createSafetyReportApi({
      category: draftCategory,
      title: draftTitle.trim(),
      description: draftDesc.trim(),
      areaLabel: draftArea.trim(),
      lat: draftCoords.lat,
      lng: draftCoords.lng,
    });
    setIsSubmittingReport(false);

    if (res.success) {
      handleCloseReportModal();
      setDraftTitle('');
      setDraftArea('');
      setDraftDesc('');
      setFeedback(
        res.message ||
          'Concern saved in PostgreSQL as Pending Review (visible only to you and moderators until approved).'
      );
      setSelectedReport(res.data);
      panOrFlyTo(res.data.lat, res.data.lng, 16);
      await fetchReports();
    } else {
      setSubmitError(res.error);
    }
  };

  const handleWithdrawOwnReport = async (reportId: string) => {
    const res = await deleteSafetyReportApi(reportId);
    if (res.success) {
      setSelectedReport(null);
      setFeedback(res.message || 'Pending report removed.');
      await fetchReports();
    } else {
      setMapError(res.error);
    }
  };

  const handleModerateReport = async (
    reportId: string,
    moderationStatus: SafetyModerationStatus
  ) => {
    const res = await moderateSafetyReportApi(reportId, moderationStatus);
    if (res.success) {
      setSelectedReport(res.data);
      setFeedback(`Updated moderation status to ${moderationStatus}.`);
      await fetchReports();
    } else {
      setMapError(res.error);
    }
  };

  const handleResetFilters = () => {
    setCategoryFilter('ALL');
    setModerationFilter('ALL_VISIBLE');
    setDaysFilter('ALL');
    setTextFilter('');
    setSelectedFacilityKinds([]);
    setFacilitySearchText('');
    setFacilityRadiusMeters(2000);
    setShowFacilitiesLayer(true);
    setShowConcernsLayer(true);
    setShowReviewedLayer(true);
    setSelectedFacility(null);
    handleClearRoute();
  };

  const hasActiveFilters =
    selectedFacilityKinds.length > 0 ||
    facilitySearchText.trim().length > 0 ||
    facilityRadiusMeters !== 2000 ||
    categoryFilter !== 'ALL' ||
    moderationFilter !== 'ALL_VISIBLE' ||
    daysFilter !== 'ALL' ||
    textFilter.trim().length > 0;

  const handleMapClick = useCallback(
    (lat: number, lng: number) => {
      if (mapClickPickMode === 'ORIGIN') {
        setRouteOriginPoint({ lat, lng, label: 'Pinned Start Location' });
        setRouteOriginInput('Pinned Start Location');
        setRouteOriginResults([]);
        setMapClickPickMode(null);
        return;
      }
      if (mapClickPickMode === 'DESTINATION') {
        setRouteDestPoint({ lat, lng, label: 'Pinned Destination' });
        setRouteDestInput('Pinned Destination');
        setRouteDestResults([]);
        setMapClickPickMode(null);
        return;
      }
      setDraftCoords({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
    },
    [mapClickPickMode]
  );

  const filteredFacilities = useMemo(() => {
    if (!showFacilitiesLayer) return [];
    const origin = facilityAnchor || userLocation || currentCenterRef.current;
    return filterSafetyFacilities({
      facilities,
      selectedKinds: selectedFacilityKinds,
      radiusMeters: facilityRadiusMeters,
      origin,
      searchText: facilitySearchText,
    });
  }, [
    facilities,
    facilityAnchor,
    facilityRadiusMeters,
    facilitySearchText,
    selectedFacilityKinds,
    showFacilitiesLayer,
    userLocation,
  ]);

  const facilityCategoryCounts = useMemo(() => {
    const origin = facilityAnchor || userLocation || currentCenterRef.current;
    const withinRadius = filterSafetyFacilities({
      facilities,
      selectedKinds: [],
      radiusMeters: facilityRadiusMeters,
      origin,
      searchText: facilitySearchText,
    });
    const counts: Partial<Record<OsmSafetyFacilityKind, number>> = {};
    for (const item of withinRadius) {
      counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    }
    return { total: withinRadius.length, counts };
  }, [facilities, facilityAnchor, facilityRadiusMeters, facilitySearchText, userLocation]);

  // Build declarative markers/polylines/circles for shared <AbhayaMap />
  const { mapMarkers, mapPolylines, mapCircles } = useMemo(() => {
    const markers: AbhayaMapMarker[] = [];
    const polylines: AbhayaMapPolyline[] = [];
    const circles: AbhayaMapCircle[] = [];

    if (showDensityLayer && visibleReports.length >= 3) {
      for (const r of visibleReports) {
        circles.push({
          id: `density-${r.id}`,
          lat: r.lat,
          lng: r.lng,
          radiusMeters: 350,
          color: r.isReviewed ? '#116B68' : '#D97706',
          fillColor: r.isReviewed ? '#116B68' : '#F59E0B',
          fillOpacity: 0.16,
          weight: 0,
        });
      }
    }

    const clusters = clusterReportsByZoom(visibleReports, currentZoom);
    for (const c of clusters) {
      if (c.reports.length > 1) {
        const reviewedCount = c.reports.filter((r) => r.isReviewed).length;
        markers.push({
          id: c.id,
          lat: c.lat,
          lng: c.lng,
          html: buildClusterBadgeHtml(c.reports.length, reviewedCount),
          iconSize: [40, 40],
          iconAnchor: [20, 20],
          zIndexOffset: 200,
          onClick: () => {
            if (!mapRef.current) return;
            const bounds = L.latLngBounds(c.reports.map((x) => [x.lat, x.lng] as [number, number]));
            mapRef.current.flyToBounds(bounds.pad(0.3), { maxZoom: 16, duration: 0.6 });
          },
        });
      } else {
        const rep = c.reports[0];
        const isSelected = selectedReport?.id === rep.id;
        const meta = CATEGORY_META[rep.category];
        const mod = formatModerationLabel(rep.moderationStatus, rep.isOwner);
        markers.push({
          id: `rep-${rep.id}`,
          lat: rep.lat,
          lng: rep.lng,
          html: buildSafetyReportPinHtml({
            category: rep.category,
            shortLabel: meta.short,
            isReviewed: rep.isReviewed,
            isSelected,
          }),
          zIndexOffset: isSelected ? 600 : 120,
          popupHtml: `<div>
            <div style="font-weight:700;color:#116B68;margin-bottom:2px;">${escapeHtml(meta.label)}</div>
            <div style="font-weight:600;color:#242B2A;">${escapeHtml(rep.title)}</div>
            <div style="color:#5E6866;margin-top:2px;">Area: ${escapeHtml(rep.areaLabel)}</div>
            <div style="margin-top:4px;font-size:11px;font-weight:600;color:${
              rep.isReviewed ? '#15803D' : '#B45309'
            };">${escapeHtml(mod.label)}</div>
          </div>`,
          onClick: () => {
            setSelectedFacility(null);
            setSelectedReport(rep);
            panOrFlyTo(rep.lat, rep.lng);
          },
        });
      }
    }

    if (showFacilitiesLayer) {
      const facilityClusters = clusterFacilitiesByZoom(filteredFacilities, currentZoom);
      for (const fc of facilityClusters) {
        if (fc.items.length > 1) {
          markers.push({
            id: fc.id,
            lat: fc.lat,
            lng: fc.lng,
            html: `<div style="width:34px;height:34px;border-radius:9999px;background:#1D4ED8;color:#ffffff;border:2px solid #ffffff;box-shadow:0 2px 8px rgba(15,23,42,0.28);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:11px;">${fc.items.length}</div>`,
            iconSize: [34, 34],
            iconAnchor: [17, 17],
            zIndexOffset: 110,
            onClick: () => {
              if (!mapRef.current) return;
              const bounds = L.latLngBounds(fc.items.map((x) => [x.lat, x.lng] as [number, number]));
              mapRef.current.flyToBounds(bounds.pad(0.28), { maxZoom: 16, duration: 0.55 });
            },
          });
        } else {
          const f = fc.items[0];
          const meta = FACILITY_PALETTE[f.kind];
          markers.push({
            id: `fac-${f.id}`,
            lat: f.lat,
            lng: f.lng,
            html: buildFacilityPinHtml(meta.color, meta.shortCode),
            iconSize: [26, 26],
            iconAnchor: [13, 13],
            zIndexOffset: 95,
            popupHtml: `<div style="min-width:170px;">
              <div style="font-weight:700;color:${meta.color};">${escapeHtml(meta.label)}</div>
              <div style="font-weight:600;color:#242B2A;">${escapeHtml(f.name)}</div>
              ${f.address ? `<div style="font-size:11px;color:#475569;margin-top:2px;">${escapeHtml(f.address)}</div>` : ''}
              ${
                typeof f.distanceMeters === 'number'
                  ? `<div style="font-size:11px;color:#0F766E;font-weight:600;margin-top:2px;">${escapeHtml(formatDistanceLabel(f.distanceMeters))}</div>`
                  : ''
              }
              <div style="font-size:10px;color:#5E6866;margin-top:2px;">OpenStreetMap Facility (Unverified)</div>
            </div>`,
            onClick: () => {
              setSelectedReport(null);
              setSelectedFacility(f);
            },
          });
        }
      }
    }

    if (routeOriginPoint) {
      markers.push({
        id: 'route-origin-pin',
        lat: routeOriginPoint.lat,
        lng: routeOriginPoint.lng,
        html: buildEndpointPinHtml('Start', '#0D5552'),
        zIndexOffset: 520,
        popupHtml: `<div><strong>Route Origin</strong><br/>${escapeHtml(routeOriginPoint.label)}</div>`,
      });
    }

    if (routeDestPoint) {
      markers.push({
        id: 'route-dest-pin',
        lat: routeDestPoint.lat,
        lng: routeDestPoint.lng,
        html: buildEndpointPinHtml('Dest', '#0F172A'),
        zIndexOffset: 530,
        popupHtml: `<div><strong>Route Destination</strong><br/>${escapeHtml(routeDestPoint.label)}</div>`,
      });
    }

    if (showDensityLayer && heatmapCells.length > 0) {
      const levelStyle: Record<
        SafetyHeatmapCell['level'],
        { fill: string; stroke: string; opacity: number; radiusMeters: number }
      > = {
        LOW: { fill: '#FDE047', stroke: '#EAB308', opacity: 0.34, radiusMeters: 240 },
        MODERATE: { fill: '#FB923C', stroke: '#EA580C', opacity: 0.42, radiusMeters: 280 },
        HIGH: { fill: '#EF4444', stroke: '#DC2626', opacity: 0.5, radiusMeters: 320 },
        HIGHEST: { fill: '#991B1B', stroke: '#7F1D1D', opacity: 0.58, radiusMeters: 360 },
      };
      for (const cell of heatmapCells) {
        if (heatmapLevelFilter !== 'ALL' && cell.level !== heatmapLevelFilter) continue;
        const st = levelStyle[cell.level];
        circles.push({
          id: `heatmap-cell-${cell.cellId}`,
          lat: cell.lat,
          lng: cell.lng,
          radiusMeters: st.radiusMeters,
          color: st.stroke,
          fillColor: st.fill,
          fillOpacity: st.opacity,
          weight: 1,
        });
      }
    }

    if (activeRoute && activeRoute.coordinates.length >= 2) {
      polylines.push({
        id: 'osrm-walking-route',
        points: activeRoute.coordinates,
        color: '#0284C7',
        weight: 5,
        opacity: 0.9,
      });
    }

    if (userLocation) {
      if (userLocation.accuracyMeters && userLocation.accuracyMeters > 0) {
        circles.push({
          id: 'user-gps-halo',
          lat: userLocation.lat,
          lng: userLocation.lng,
          radiusMeters: Math.min(userLocation.accuracyMeters, 1500),
          color: '#0F766E',
          fillColor: '#0F766E',
          fillOpacity: 0.12,
          weight: 1.5,
        });
      }
      markers.push({
        id: 'user-gps-puck',
        lat: userLocation.lat,
        lng: userLocation.lng,
        html: buildLivePositionMarkerHtml({ stale: false, sharingState: 'LIVE' }),
        iconSize: [52, 52],
        iconAnchor: [26, 26],
        zIndexOffset: 550,
        popupHtml: `<strong>Your Current GPS Location</strong>${
          userLocation.accuracyMeters ? `<br/>±${Math.round(userLocation.accuracyMeters)}m` : ''
        }`,
      });
    }

    if (draftCoords && isReportOpen) {
      markers.push({
        id: 'draft-concern-pin',
        lat: draftCoords.lat,
        lng: draftCoords.lng,
        html: buildEndpointPinHtml('New Concern Pin', '#E65D5D'),
        zIndexOffset: 700,
      });
    }

    return { mapMarkers: markers, mapPolylines: polylines, mapCircles: circles };
  }, [
    activeRoute,
    currentZoom,
    draftCoords,
    filteredFacilities,
    isReportOpen,
    panOrFlyTo,
    routeDestPoint,
    routeOriginPoint,
    selectedReport?.id,
    showDensityLayer,
    showFacilitiesLayer,
    userLocation,
    visibleReports,
  ]);

  const providerBadgeLabel = getTileProviderConfig(tileStyle).shortLabel;

  const categoryOptions = useMemo(
    () => [
      { value: 'ALL', label: 'All Concerns' },
      ...Object.entries(CATEGORY_META).map(([k, v]) => ({ value: k, label: v.short })),
    ],
    []
  );

  // Reusable detail body for desktop inspector & mobile bottom sheet
  const renderSelectedDetailCard = () => {
    if (selectedFacility) {
      const origin = userLocation || facilityAnchor || currentCenterRef.current;
      const dist =
        typeof selectedFacility.distanceMeters === 'number'
          ? selectedFacility.distanceMeters
          : Math.round(haversineMeters(origin.lat, origin.lng, selectedFacility.lat, selectedFacility.lng));
      return (
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge tone="primary" size="sm">
                  {FACILITY_PALETTE[selectedFacility.kind].label}
                </StatusBadge>
                <StatusBadge tone="neutral" size="sm">
                  OpenStreetMap Place (Unverified)
                </StatusBadge>
              </div>
              <h2 className="text-sm font-bold text-[#242B2A] mt-1">
                {selectedFacility.name}
              </h2>
              <p className="text-xs text-[#0F766E] font-semibold">
                {formatDistanceLabel(dist)}
              </p>
              <p className="text-xs text-[#475569]">
                {selectedFacility.address || 'Street address not listed on OpenStreetMap.'}
              </p>
              {selectedFacility.openingHours && (
                <p className="text-[11px] text-[#5E6866]">
                  Hours: {selectedFacility.openingHours}
                </p>
              )}
              {selectedFacility.operator && (
                <p className="text-[11px] text-[#5E6866]">
                  Operator: {selectedFacility.operator}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setSelectedFacility(null)}
              className="p-1.5 text-[#5E6866] hover:text-[#242B2A]"
              aria-label="Close facility details"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <a
              href={`https://www.openstreetmap.org/directions?to=${selectedFacility.lat}%2C${selectedFacility.lng}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#116B68] bg-white text-[#116B68] text-xs font-semibold hover:bg-[#E8F0EB]"
            >
              <Navigation className="w-3.5 h-3.5" />
              <span>Directions (OSM)</span>
            </a>

            <Button
              size="sm"
              variant="primary"
              className="flex-1"
              isLoading={isLoadingRoute}
              onClick={() =>
                void handleRequestSafeExitRoute(
                  selectedFacility.lat,
                  selectedFacility.lng,
                  selectedFacility.name
                )
              }
            >
              <Compass className="w-4 h-4 mr-1.5" />
              <span>Walk Route</span>
            </Button>
          </div>
        </div>
      );
    }

    if (selectedReport) {
      const mod = formatModerationLabel(selectedReport.moderationStatus, selectedReport.isOwner);
      return (
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="flex flex-wrap gap-1.5">
                <StatusBadge tone="neutral" size="sm">
                  {CATEGORY_META[selectedReport.category].short}
                </StatusBadge>
                <StatusBadge tone={mod.tone} size="sm">
                  {mod.label}
                </StatusBadge>
              </div>
              <h2 className="text-sm font-bold text-[#242B2A] pt-1">{selectedReport.title}</h2>
              <p className="text-xs text-[#5E6866]">
                Area: <strong>{selectedReport.areaLabel}</strong> &bull;{' '}
                {formatIndianDateTime(selectedReport.reportedAt)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedReport(null)}
              className="p-1.5 text-[#5E6866] hover:text-[#242B2A]"
              aria-label="Close details"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <p className="text-xs text-[#242B2A] leading-relaxed bg-[#FAF8F3] border border-[#E5E0D5] rounded-lg p-2.5">
            {selectedReport.description}
          </p>

          <div className="text-xs space-y-1 bg-[#F0FDFA] border border-[#CDE0D5] rounded-lg p-2.5">
            <p className="font-semibold text-[#116B68] flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Safety Guidance &amp; Verification</span>
            </p>
            <p className="text-[#242B2A]">{selectedReport.safetyGuidance}</p>
            <p className="text-[11px] text-[#5E6866]">{mod.detail}</p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              isLoading={isLoadingRoute}
              onClick={() =>
                void handleRequestSafeExitRoute(
                  selectedReport.lat,
                  selectedReport.lng,
                  selectedReport.areaLabel
                )
              }
            >
              <Route className="w-3.5 h-3.5 mr-1" />
              <span>Route Near Area</span>
            </Button>

            {selectedReport.isOwner && selectedReport.moderationStatus === 'PENDING_REVIEW' && (
              <Button
                size="sm"
                variant="emergency"
                onClick={() => void handleWithdrawOwnReport(selectedReport.id)}
              >
                <Trash2 className="w-3.5 h-3.5 mr-1" />
                <span>Withdraw Pending</span>
              </Button>
            )}
          </div>

          {isStaffModerator && (
            <div className="pt-2 border-t border-[#EFECE4] space-y-1.5 text-xs">
              <p className="font-semibold text-[#242B2A]">Moderator Actions:</p>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    'UNDER_REVIEW',
                    'VERIFIED_FINDING',
                    'RESOLVED_BY_CIVIC',
                    'DISMISSED',
                  ] as SafetyModerationStatus[]
                ).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => void handleModerateReport(selectedReport.id, st)}
                    className="px-2 py-1 rounded border border-[#E5E0D5] bg-white hover:border-[#116B68] text-[11px] font-medium"
                  >
                    {st.replace(/_/g, ' ')}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      );
    }

    return null;
  };

  return (
    <div className="bg-[#FAF8F3] min-h-screen">
      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 py-4 sm:py-5 space-y-3.5">
        {isAuthenticated && <WorkspaceNav />}

        {/* Compact Intelligence Header */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white border border-[#E5E0D5] rounded-2xl px-4 py-3 shadow-xs">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <MapIcon className="w-5 h-5 text-[#116B68]" />
              <h1 className="text-lg sm:text-xl font-bold text-[#242B2A]">
                Abhaya Safety Intelligence Map
              </h1>
              <StatusBadge tone="primary" size="sm">
                {summary.moderatorReviewed} Verified Public Reports
              </StatusBadge>
              <StatusBadge tone="neutral" size="sm">
                {providerBadgeLabel}
              </StatusBadge>
            </div>
            <p className="text-xs text-[#5E6866]">
              Public infrastructure observations reviewed before publication — unapproved submissions remain private to their submitter &amp; moderators, and personal journeys are never shown here.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void fetchReports()}
              disabled={isLoadingReports}
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isLoadingReports ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </Button>
            <Button size="sm" variant="primary" onClick={handleOpenReportModal}>
              <MessageSquarePlus className="w-4 h-4 mr-1.5" />
              <span>Submit Safety Concern</span>
            </Button>
          </div>
        </div>

        {(feedback || mapError || geoWarning) && (
          <div className="space-y-2">
            {feedback && (
              <Notification tone="success" message={feedback} onDismiss={() => setFeedback(null)} />
            )}
            {mapError && (
              <Notification tone="error" message={mapError} onDismiss={() => setMapError(null)} />
            )}
            {geoWarning && (
              <Notification tone="warning" message={geoWarning} onDismiss={() => setGeoWarning(null)} />
            )}
          </div>
        )}

        {/* DEDICATED NON-OVERLAPPING MAP TOOLBAR & FILTERS */}
        <div className="bg-white border border-[#E5E0D5] rounded-2xl p-3 sm:p-4 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <form
              onSubmit={handleSearchPlaces}
              className="relative flex-1 min-w-[210px] max-w-md flex items-center bg-[#FAF8F3] border border-[#E5E0D5] rounded-xl overflow-hidden"
            >
              <Search className="w-4 h-4 text-[#5E6866] ml-3 flex-shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search place, road, metro, landmark..."
                className="w-full px-2.5 py-2 text-xs sm:text-sm text-[#242B2A] bg-transparent focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchResults([]);
                  }}
                  className="px-1.5 text-[#5E6866] hover:text-[#242B2A]"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="submit"
                disabled={isSearchingPlace}
                className="px-3.5 py-2 text-xs font-semibold bg-[#116B68] text-white hover:bg-[#123C38]"
              >
                {isSearchingPlace ? '...' : 'Search'}
              </button>
            </form>

            <button
              type="button"
              onClick={handleLocateMe}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-[#116B68] text-[#116B68] text-xs font-semibold hover:bg-[#E8F0EB]/60"
            >
              <Navigation className="w-3.5 h-3.5" />
              <span>Use My GPS</span>
            </button>

            <button
              type="button"
              onClick={handleSearchThisMapArea}
              disabled={isLoadingFacilities}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#116B68] border border-[#116B68] text-white text-xs font-semibold hover:bg-[#123C38]"
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>{isLoadingFacilities ? 'Loading...' : 'Find Places Here'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowLayerPopover((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                showLayerPopover || showFacilitiesLayer || showDensityLayer
                  ? 'bg-[#E8F0EB]/60 border-[#116B68] text-[#123C38]'
                  : 'bg-white border-[#E5E0D5] text-[#242B2A] hover:bg-[#FAF8F3]'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Layers</span>
            </button>

            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              className="lg:hidden inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-[#E5E0D5] text-xs font-semibold text-[#242B2A]"
            >
              <Filter className="w-3.5 h-3.5 text-[#116B68]" />
              <span>{mobileFiltersOpen ? 'Hide Filters' : 'Filters'}</span>
            </button>

            {mapClickPickMode && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#116B68] text-white text-xs font-semibold">
                Click map to place{' '}
                {mapClickPickMode === 'ORIGIN' ? 'Start Pin' : 'Destination Pin'}
                <button
                  type="button"
                  onClick={() => setMapClickPickMode(null)}
                  className="underline ml-1"
                >
                  Cancel
                </button>
              </span>
            )}
          </div>

          {searchResults.length > 0 && (
            <div className="max-w-xl bg-white border border-[#E5E0D5] rounded-xl shadow-md divide-y divide-[#EFECE4] overflow-hidden text-xs">
              {searchProviderLabel && (
                <div className="px-3 py-1.5 bg-[#FAF8F3] text-[10px] font-semibold uppercase tracking-wide text-[#5E6866]">
                  Suggestions via {searchProviderLabel}
                </div>
              )}
              {searchResults.map((res) => (
                <button
                  key={res.placeId}
                  type="button"
                  onClick={() => handlePickSearchResult(res)}
                  className="w-full text-left px-3 py-2.5 hover:bg-[#E8F0EB]/50 text-[#242B2A] flex items-center justify-between gap-2"
                >
                  <span className="truncate">{res.displayName}</span>
                  <span className="text-[10px] uppercase text-[#116B68] font-semibold flex-shrink-0">
                    {res.type}
                  </span>
                </button>
              ))}
            </div>
          )}

          {showLayerPopover && (
            <div className="bg-[#FAF8F3] border border-[#E5E0D5] rounded-xl p-3 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#242B2A]">Map Layers</span>
                <button
                  type="button"
                  onClick={() => setShowLayerPopover(false)}
                  className="text-[#5E6866] hover:text-[#242B2A]"
                  aria-label="Close layers menu"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setTileStyle((s) => (s === 'primary' ? 'fallback' : 'primary'))
                  }
                  className="flex items-center justify-between px-2.5 py-2 rounded-lg border border-[#E5E0D5] bg-white hover:border-[#116B68] text-left"
                >
                  <span className="font-medium text-[#242B2A]">Road Style</span>
                  <span className="text-[10px] font-semibold text-[#116B68]">
                    {tileStyle === 'primary' ? 'OSM Std' : 'OSM HOT'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowReviewedLayer((v) => !v)}
                  className={`flex items-center justify-between px-2.5 py-2 rounded-lg border text-left ${
                    showReviewedLayer
                      ? 'bg-[#E8F0EB] border-[#116B68] text-[#116B68]'
                      : 'bg-white border-[#E5E0D5] text-[#5E6866]'
                  }`}
                >
                  <span className="font-medium">Moderator Reviewed</span>
                  <span className="text-[10px] font-bold">
                    {showReviewedLayer ? 'ON' : 'OFF'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleFacilitiesLayer}
                  className={`flex items-center justify-between px-2.5 py-2 rounded-lg border text-left ${
                    showFacilitiesLayer
                      ? 'bg-[#EFF6FF] border-[#2563EB] text-[#1D4ED8]'
                      : 'bg-white border-[#E5E0D5] text-[#242B2A]'
                  }`}
                >
                  <span className="font-medium">Public Places</span>
                  <span className="text-[10px] font-bold">
                    {isLoadingFacilities
                      ? '...'
                      : showFacilitiesLayer
                        ? facilityAvailable
                          ? `${facilities.length} found`
                          : 'Unavailable'
                        : 'OFF'}
                  </span>
                </button>

                {(isAuthenticated || isStaffModerator) && (
                  <button
                    type="button"
                    onClick={() => setShowConcernsLayer((v) => !v)}
                    className={`flex items-center justify-between px-2.5 py-2 rounded-lg border text-left ${
                      showConcernsLayer
                        ? 'bg-[#FFF7ED] border-[#EA580C] text-[#9A3412]'
                        : 'bg-white border-[#E5E0D5] text-[#5E6866]'
                    }`}
                  >
                    <span className="font-medium">Pending Reports</span>
                    <span className="text-[10px] font-bold">
                      {showConcernsLayer ? 'ON' : 'OFF'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}

          <div className={`${mobileFiltersOpen ? 'flex' : 'hidden lg:flex'} flex-col gap-2.5 pt-2 border-t border-[#EFECE4]`}>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={selectedFacilityKinds.length === 0}
                onClick={() => {
                  setSelectedFacilityKinds([]);
                  setShowFacilitiesLayer(true);
                }}
                className={`px-2.5 py-1.5 rounded-full text-[11px] font-semibold border transition-colors ${
                  selectedFacilityKinds.length === 0
                    ? 'bg-[#123C38] border-[#123C38] text-white'
                    : 'bg-[#FAF8F3] border-[#E5E0D5] text-[#242B2A] hover:border-[#116B68]'
                }`}
              >
                All Public Places ({facilityCategoryCounts.total})
              </button>
              {(Object.keys(FACILITY_PALETTE) as OsmSafetyFacilityKind[]).map((kind) => {
                const isSelected = selectedFacilityKinds.includes(kind);
                const count = facilityCategoryCounts.counts[kind] ?? 0;
                return (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedFacilityKinds((prev) => toggleFacilityCategorySelection(prev, kind));
                      setShowFacilitiesLayer(true);
                      setSelectedFacility(null);
                    }}
                    className={`px-2.5 py-1.5 rounded-full text-[11px] font-semibold border transition-colors ${
                      isSelected
                        ? 'bg-[#123C38] border-[#123C38] text-white'
                        : 'bg-[#FAF8F3] border-[#E5E0D5] text-[#242B2A] hover:border-[#116B68]'
                    }`}
                  >
                    {FACILITY_PALETTE[kind].shortLabel} ({count})
                  </button>
                );
              })}

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="px-2.5 py-1.5 rounded-full text-[11px] font-semibold border border-[#C93B3B] bg-[#FDF4F4] text-[#B12F2F] hover:bg-[#FEE2E2]"
                >
                  Reset Filters
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Nearby places distance radius"
                value={String(facilityRadiusMeters)}
                onChange={(e) => setFacilityRadiusMeters(Number(e.target.value))}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#FAF8F3] border border-[#E5E0D5] text-[#242B2A]"
              >
                {FACILITY_RADIUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={String(opt.value)}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="Community concern category filter"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#FAF8F3] border border-[#E5E0D5] text-[#242B2A]"
              >
                {categoryOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="Moderation visibility filter"
                value={moderationFilter}
                onChange={(e) =>
                  setModerationFilter(
                    e.target.value as 'ALL_VISIBLE' | 'COMMUNITY_CONCERN' | 'MODERATOR_REVIEWED'
                  )
                }
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#FAF8F3] border border-[#E5E0D5] text-[#242B2A]"
              >
                <option value="ALL_VISIBLE">All Visible</option>
                <option value="MODERATOR_REVIEWED">Moderator Reviewed Only</option>
                {(isAuthenticated || isStaffModerator) && (
                  <option value="COMMUNITY_CONCERN">
                    {isStaffModerator ? 'Pending Queue Only' : 'My Pending Submissions'}
                  </option>
                )}
              </select>

              <select
                aria-label="Date range filter"
                value={String(daysFilter)}
                onChange={(e) =>
                  setDaysFilter(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))
                }
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#FAF8F3] border border-[#E5E0D5] text-[#242B2A]"
              >
                <option value="ALL">All Dates</option>
                <option value="7">Last 7 Days</option>
                <option value="30">Last 30 Days</option>
                <option value="90">Last 90 Days</option>
              </select>
            </div>
          </div>
        </div>

        {/* MAP-FIRST CANVAS + INSPECTOR */}
        <div className="flex flex-col lg:flex-row gap-4 items-stretch">
          {/* Fullscreen-capable interactive map root wrapper */}
          <div
            ref={rootRef}
            className={
              isFullscreen
                ? 'fixed inset-0 z-[9999] w-screen h-screen bg-white p-2 sm:p-3 flex flex-col gap-2'
                : 'relative flex-1 min-h-0 flex flex-col'
            }
          >
            <AbhayaMap
              center={DEFAULT_CENTER}
              zoom={DEFAULT_ZOOM}
              markers={mapMarkers}
              polylines={mapPolylines}
              circles={mapCircles}
              tileStyle={tileStyle}
              onTileStyleChange={setTileStyle}
              onLocateClick={handleLocateMe}
              onMapClick={handleMapClick}
              onViewportChange={(bounds, z) => {
                setCurrentZoom(z);
                currentCenterRef.current = {
                  lat: (bounds.minLat + bounds.maxLat) / 2,
                  lng: (bounds.minLng + bounds.maxLng) / 2,
                };
              }}
              isFullscreenExternal={isFullscreen}
              onToggleFullscreenExternal={toggleFullscreen}
              showFullscreenToggle
              heightClassName="h-[70vh] min-h-[470px] sm:h-[630px] lg:h-[720px]"
              ariaLabel="Community Safety Intelligence OpenStreetMap"
              mapInstanceRef={mapRef}
              bottomLeftOverlay={
                <div className="pointer-events-auto hidden sm:flex flex-wrap items-center gap-2.5 bg-white/95 border border-[#E5E0D5] rounded-xl px-3 py-1.5 text-[11px] shadow-sm">
                  <span className="inline-flex items-center gap-1.5 text-[#242B2A] font-medium">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#15803D]" />
                    Verified Finding
                  </span>
                  {(isAuthenticated || isStaffModerator) && (
                    <span className="inline-flex items-center gap-1.5 text-[#242B2A] font-medium">
                      <span className="w-2.5 h-2.5 rounded-full bg-[#EA580C]" />
                      {isStaffModerator ? 'Pending Moderation' : 'Your Pending Report'}
                    </span>
                  )}
                  {showFacilitiesLayer && (
                    <button
                      type="button"
                      onClick={() => {
                        if (!facilityAvailable) handleRetryFacilities();
                        else {
                          setShowLayerPopover(true);
                          setShowFacilityInfo(true);
                        }
                      }}
                      className={`inline-flex items-center gap-1 font-semibold ${
                        facilityAvailable ? 'text-[#1D4ED8]' : 'text-[#B45309] underline'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          facilityAvailable ? 'bg-[#1D4ED8]' : 'bg-[#D97706]'
                        }`}
                      />
                      {isLoadingFacilities
                        ? 'Loading infrastructure...'
                        : facilityAvailable
                          ? `Infrastructure (${facilities.length})`
                          : 'Infrastructure paused · Retry'}
                    </button>
                  )}
                </div>
              }
            />
          </div>

          {/* DESKTOP INSPECTOR PANEL */}
          <div className="w-full lg:w-[390px] flex-shrink-0 flex flex-col gap-3 lg:max-h-[720px] lg:overflow-y-auto">
            {/* Community Heatmap Legend & Controls */}
            <div className="p-3.5 rounded-2xl bg-white border border-[#E5E0D5] text-xs space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-[#123C38]">
                  <span className="w-2.5 h-2.5 rounded-full bg-gradient-to-r from-[#FDE047] via-[#FB923C] to-[#991B1B]" />
                  <span>Community Concern Heatmap</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowDensityLayer((prev) => !prev)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors ${
                    showDensityLayer
                      ? 'bg-[#116B68] text-white'
                      : 'bg-[#F3EFE6] text-[#5E6866] hover:bg-[#E5E0D5]'
                  }`}
                >
                  {showDensityLayer ? 'Heatmap On' : 'Heatmap Off'}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {(['ALL', 'LOW', 'MODERATE', 'HIGH', 'HIGHEST'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setHeatmapLevelFilter(lvl)}
                    className={`px-2 py-0.5 rounded-full border font-medium transition-colors ${
                      heatmapLevelFilter === lvl
                        ? 'border-[#116B68] bg-[#E8F0EB] text-[#116B68]'
                        : 'border-[#E5E0D5] bg-white text-[#5E6866] hover:bg-[#FAF8F3]'
                    }`}
                  >
                    {lvl === 'ALL' ? 'All Levels' : lvl === 'HIGH' ? 'Higher' : lvl.charAt(0) + lvl.slice(1).toLowerCase()}
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between gap-1.5 text-[11px] text-[#5E6866]">
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#FDE047] border border-[#EAB308]" /> Low</span>
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#FB923C] border border-[#EA580C]" /> Moderate</span>
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#EF4444] border border-[#DC2626]" /> Higher</span>
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#991B1B] border border-[#7F1D1D]" /> Highest</span>
              </div>
              <div className="text-[11px] text-[#242B2A] font-medium">
                {!showDensityLayer
                  ? 'Heatmap layer hidden.'
                  : heatmapLoading
                    ? 'Calculating community concern density...'
                    : heatmapCells.length > 0
                      ? `${heatmapCells.length} aggregated zone(s) from ${heatmapTotalEligible} eligible reports.`
                      : 'No recent reports available meeting the minimum privacy threshold in this area.'}
              </div>
              <p className="text-[11px] text-[#5E6866] leading-relaxed">{heatmapDisclaimer}</p>
            </div>

            {/* Evidence Standard Notice */}
            <div className="p-3.5 rounded-2xl bg-white border border-[#E5E0D5] text-xs space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-[#116B68]">
                <ShieldAlert className="w-4 h-4 flex-shrink-0" />
                <span>Abhaya Evidence Standard</span>
              </div>
              <p className="text-[#5E6866] leading-relaxed">
                Public map pins display moderator-reviewed infrastructure reports only. Reporter identities and exact personal coordinates are never published.
              </p>
            </div>

            {/* Origin & Destination Route Planner (Real OSRM Walking Route) */}
            <Card padding="md" className="space-y-3 border border-[#E5E0D5]">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#242B2A] inline-flex items-center gap-1.5">
                  <Route className="w-4 h-4 text-[#116B68]" />
                  <span>Walking Route Planner (OSRM)</span>
                </h2>
                {(routeOriginPoint || routeDestPoint || activeRoute) && (
                  <button
                    type="button"
                    onClick={handleClearRoute}
                    className="text-xs font-semibold text-[#E65D5D] hover:underline"
                  >
                    Clear
                  </button>
                )}
              </div>

              <div className="space-y-2 text-xs">
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label htmlFor="routeOrigin" className="font-medium text-[#242B2A]">
                      Origin
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleUseMyGpsAsOrigin}
                        className="text-[11px] font-semibold text-[#116B68] hover:underline inline-flex items-center gap-1"
                      >
                        <Navigation className="w-3 h-3" />
                        <span>Use My GPS</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setMapClickPickMode('ORIGIN')}
                        className="text-[11px] font-semibold text-[#475569] hover:text-[#116B68]"
                      >
                        Pick on Map
                      </button>
                    </div>
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      id="routeOrigin"
                      type="text"
                      value={routeOriginInput}
                      onChange={(e) => {
                        setRouteOriginInput(e.target.value);
                        setRouteOriginPoint(null);
                      }}
                      placeholder="Starting stop, street, landmark..."
                      className="flex-1 rounded-lg border border-[#E5E0D5] px-2.5 py-1.5 text-xs text-[#242B2A]"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleSearchRouteOrigin()}
                      disabled={isSearchingRouteOrigin || routeOriginInput.trim().length < 2}
                    >
                      {isSearchingRouteOrigin ? '...' : 'Find'}
                    </Button>
                  </div>
                  {routeOriginResults.length > 0 && (
                    <div className="rounded-lg border border-[#E5E0D5] bg-[#FAF8F3] divide-y divide-[#EFECE4] max-h-28 overflow-y-auto">
                      {routeOriginResults.map((place) => (
                        <button
                          key={`ro-${place.placeId}`}
                          type="button"
                          onClick={() => {
                            const label = place.displayName.split(',').slice(0, 2).join(',');
                            setRouteOriginInput(label);
                            setRouteOriginPoint({ lat: place.lat, lng: place.lng, label });
                            setRouteOriginResults([]);
                          }}
                          className="w-full text-left px-2.5 py-1.5 hover:bg-[#F0FDFA] truncate"
                        >
                          {place.displayName}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label htmlFor="routeDest" className="font-medium text-[#242B2A]">
                      Destination
                    </label>
                    <button
                      type="button"
                      onClick={() => setMapClickPickMode('DESTINATION')}
                      className="text-[11px] font-semibold text-[#475569] hover:text-[#116B68]"
                    >
                      Pick on Map
                    </button>
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      id="routeDest"
                      type="text"
                      value={routeDestInput}
                      onChange={(e) => {
                        setRouteDestInput(e.target.value);
                        setRouteDestPoint(null);
                      }}
                      placeholder="Destination metro, station, campus..."
                      className="flex-1 rounded-lg border border-[#E5E0D5] px-2.5 py-1.5 text-xs text-[#242B2A]"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleSearchRouteDest()}
                      disabled={isSearchingRouteDest || routeDestInput.trim().length < 2}
                    >
                      {isSearchingRouteDest ? '...' : 'Find'}
                    </Button>
                  </div>
                  {routeDestResults.length > 0 && (
                    <div className="rounded-lg border border-[#E5E0D5] bg-[#FAF8F3] divide-y divide-[#EFECE4] max-h-28 overflow-y-auto">
                      {routeDestResults.map((place) => (
                        <button
                          key={`rd-${place.placeId}`}
                          type="button"
                          onClick={() => {
                            const label = place.displayName.split(',').slice(0, 2).join(',');
                            setRouteDestInput(label);
                            setRouteDestPoint({ lat: place.lat, lng: place.lng, label });
                            setRouteDestResults([]);
                          }}
                          className="w-full text-left px-2.5 py-1.5 hover:bg-[#F0FDFA] truncate"
                        >
                          {place.displayName}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  fullWidth
                  isLoading={isLoadingRoute}
                  disabled={!routeOriginPoint || !routeDestPoint}
                  onClick={() => void handleComputePlannedRoute()}
                >
                  <Compass className="w-3.5 h-3.5 mr-1.5" />
                  <span>Calculate Walking Route</span>
                </Button>
              </div>
            </Card>

            {/* Active Walking Navigation Route Banner */}
            {activeRoute && (
              <Card padding="md" className="border-2 border-[#0284C7] bg-[#F0F9FF] space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#0369A1] inline-flex items-center gap-1.5">
                    <Route className="w-4 h-4" />
                    <span>Walking Route Suggestion</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleClearRoute}
                    className="text-[#5E6866] hover:text-[#242B2A]"
                    aria-label="Clear route"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <p className="font-semibold text-[#242B2A]">{routeTargetLabel}</p>
                <p className="text-[#0369A1] font-medium">
                  {(activeRoute.distanceMeters / 1000).toFixed(2)} km &bull; ~
                  {Math.max(1, Math.round(activeRoute.durationSeconds / 60))} min walk (
                  {activeRoute.provider})
                </p>
                <p className="text-[11px] text-[#5E6866]">{activeRoute.disclaimer}</p>
              </Card>
            )}

            {/* Desktop Selected Detail Card */}
            {(selectedFacility || selectedReport) && (
              <Card padding="md" className="hidden lg:block border-2 border-[#116B68]">
                {renderSelectedDetailCard()}
              </Card>
            )}

            {/* NEARBY PUBLIC PLACES DISCOVERY PANEL (OpenStreetMap Overpass) */}
            <Card padding="md" className="space-y-3 border border-[#E5E0D5]">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#242B2A] inline-flex items-center gap-1.5">
                  <Building2 className="w-4 h-4 text-[#1D4ED8]" />
                  <span>Nearby Public Places ({filteredFacilities.length})</span>
                </h2>
                <button
                  type="button"
                  onClick={handleSearchThisMapArea}
                  disabled={isLoadingFacilities}
                  className="text-xs font-semibold text-[#116B68] hover:underline"
                >
                  {isLoadingFacilities ? 'Searching...' : 'Scan Area'}
                </button>
              </div>

              <p className="text-[11px] text-[#5E6866]">
                OpenStreetMap civic &amp; commercial locations within{' '}
                <strong>{(facilityRadiusMeters / 1000).toFixed(1)} km</strong> — not certified verified safe zones or emergency partners.
                {facilityFetchedAt && (
                  <span>
                    {' '}
                    Updated {formatIndianDateTime(facilityFetchedAt)}
                    {facilityStale ? ' (cached/stale)' : ''}.
                  </span>
                )}
              </p>

              <Input
                id="facilitySearchText"
                type="text"
                value={facilitySearchText}
                onChange={(e) => setFacilitySearchText(e.target.value)}
                placeholder="Filter nearby places by name or street..."
              />

              {facilityNotice && (
                <div className="p-2.5 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] text-[11px] text-[#92400E] flex items-center justify-between gap-2">
                  <span>{facilityNotice}</span>
                  {!facilityAvailable && (
                    <button
                      type="button"
                      onClick={handleRetryFacilities}
                      className="font-semibold underline flex-shrink-0"
                    >
                      Retry
                    </button>
                  )}
                </div>
              )}

              {isLoadingFacilities ? (
                <LoadingState label="Querying OpenStreetMap places..." />
              ) : !facilityAnchor && !userLocation ? (
                <div className="p-3 rounded-lg bg-[#FAF8F3] border border-[#E5E0D5] text-xs space-y-2">
                  <p className="text-[#475569]">
                    Click <strong>Use My GPS</strong> or search any area and press <strong>Find Places Here</strong> to list nearby bus stops, police stations, hospitals, pharmacies, toilets, metro/rail, petrol pumps, and public buildings.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="primary" onClick={handleLocateMe}>
                      <Navigation className="w-3.5 h-3.5 mr-1" />
                      <span>Use My GPS</span>
                    </Button>
                    <Button size="sm" variant="outline" onClick={handleSearchThisMapArea}>
                      <span>Scan Current Map Center</span>
                    </Button>
                  </div>
                </div>
              ) : filteredFacilities.length === 0 ? (
                <EmptyState
                  icon={<Building2 className="w-5 h-5 text-[#5E6866]" />}
                  title="No matching public places here"
                  description="Increase distance radius, switch category filter, or scan a different neighborhood."
                  action={
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setSelectedFacilityKinds([]);
                        setFacilitySearchText('');
                        setFacilityRadiusMeters(5000);
                      }}
                    >
                      Expand to 5 km &amp; All Categories
                    </Button>
                  }
                />
              ) : (
                <div className="divide-y divide-[#EFECE4] max-h-64 overflow-y-auto text-xs">
                  {filteredFacilities.map((f) => {
                    const meta = FACILITY_PALETTE[f.kind];
                    return (
                      <div key={f.id} className="py-2.5 space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedReport(null);
                              setSelectedFacility(f);
                              panOrFlyTo(f.lat, f.lng, 16);
                            }}
                            className="text-left font-semibold text-[#242B2A] hover:text-[#116B68] leading-snug"
                          >
                            {f.name}
                          </button>
                          <span
                            className="px-1.5 py-0.5 rounded text-[10px] font-bold text-white flex-shrink-0"
                            style={{ backgroundColor: meta.color }}
                          >
                            {meta.shortLabel}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#5E6866]">
                          {typeof f.distanceMeters === 'number'
                            ? `${formatDistanceLabel(f.distanceMeters)} • `
                            : ''}
                          {f.address || 'Address unavailable in OpenStreetMap'}
                        </p>
                        <div className="flex items-center gap-3 pt-0.5 text-[11px] font-semibold">
                          <a
                            href={`https://www.openstreetmap.org/directions?to=${f.lat}%2C${f.lng}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#116B68] hover:underline"
                          >
                            Directions
                          </a>
                          <button
                            type="button"
                            onClick={() => void handleRequestSafeExitRoute(f.lat, f.lng, f.name)}
                            className="text-[#1D4ED8] hover:underline"
                          >
                            Walk Route
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            {/* Report List / Honest Empty State */}
            <Card padding="md" className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#242B2A]">
                  Visible Reports ({visibleReports.length})
                </h2>
                {(categoryFilter !== 'ALL' ||
                  moderationFilter !== 'ALL_VISIBLE' ||
                  daysFilter !== 'ALL' ||
                  textFilter ||
                  !showConcernsLayer ||
                  !showReviewedLayer) && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="text-xs font-semibold text-[#116B68] hover:underline"
                  >
                    Reset Filters
                  </button>
                )}
              </div>

              <Input
                id="reportFeedSearch"
                type="text"
                value={textFilter}
                onChange={(e) => setTextFilter(e.target.value)}
                placeholder="Filter visible reports by keyword..."
              />

              {isLoadingReports ? (
                <LoadingState label="Loading community reports..." />
              ) : visibleReports.length === 0 ? (
                <EmptyState
                  icon={<AlertTriangle className="w-5 h-5 text-[#5E6866]" />}
                  title="0 visible reports match filters"
                  description="Only moderator-verified reports (and your own pending items when signed in) appear here. Submit a concern or adjust filters."
                  action={
                    <div className="flex flex-wrap justify-center gap-2">
                      <Button size="sm" variant="outline" onClick={handleResetFilters}>
                        Clear Filters
                      </Button>
                      <Button size="sm" variant="primary" onClick={handleOpenReportModal}>
                        Submit Concern
                      </Button>
                    </div>
                  }
                />
              ) : (
                <div className="divide-y divide-[#EFECE4] max-h-64 overflow-y-auto text-xs">
                  {visibleReports.map((r) => {
                    const mod = formatModerationLabel(r.moderationStatus, r.isOwner);
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          setSelectedFacility(null);
                          setSelectedReport(r);
                          panOrFlyTo(r.lat, r.lng, 16);
                        }}
                        className={`w-full text-left py-2.5 px-2 rounded-lg transition-colors space-y-1 ${
                          selectedReport?.id === r.id ? 'bg-[#F0FDFA]' : 'hover:bg-[#FAF8F3]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#242B2A] truncate">{r.title}</span>
                          <StatusBadge tone={mod.tone} size="sm">
                            {r.isReviewed ? 'Reviewed' : r.isOwner ? 'My Pending' : 'In Queue'}
                          </StatusBadge>
                        </div>
                        <p className="text-[#5E6866] truncate">
                          {CATEGORY_META[r.category].short} &bull; {r.areaLabel}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>
        </div>
      </div>

      {/* MOBILE BOTTOM-SHEET DETAIL DRAWER */}
      {(selectedReport || selectedFacility) && !isReportOpen && (
        <div className="lg:hidden fixed inset-x-0 bottom-0 z-[500] bg-white border-t-2 border-[#116B68] rounded-t-2xl shadow-2xl p-4 max-h-[65vh] overflow-y-auto">
          <div className="w-10 h-1 rounded-full bg-[#E5E0D5] mx-auto mb-3" />
          {renderSelectedDetailCard()}
        </div>
      )}

      {/* SUBMIT COMMUNITY SAFETY CONCERN MODAL */}
      <Modal
        isOpen={isReportOpen}
        onClose={handleCloseReportModal}
        title="Submit Public Infrastructure Concern"
        subtitle="Saved to PostgreSQL in private Pending Review status until verified by a moderator"
      >
        {!isAuthenticated ? (
          <div className="space-y-4">
            <Notification
              tone="info"
              title="Account Sign-In Required"
              message="Anyone can view verified community reports publicly. Submitting a new concern requires signing in to support moderation accountability."
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={handleCloseReportModal}>
                Close
              </Button>
              <Link
                to="/login"
                className="inline-flex items-center px-4 py-2 rounded-lg bg-[#116B68] text-white text-sm font-semibold hover:bg-[#0D5552]"
              >
                Sign In to Submit
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmitSafetyReport} className="space-y-4">
            {submitError && <Notification tone="error" message={submitError} />}

            <div className="p-3 rounded-lg bg-[#F0FDFA] border border-[#CDE0D5] text-xs space-y-1">
              <p className="font-semibold text-[#116B68]">
                Selected Pin Coordinates:{' '}
                {draftCoords
                  ? `${draftCoords.lat.toFixed(4)}, ${draftCoords.lng.toFixed(4)}`
                  : 'Click anywhere on the map or use Search/Locate Me'}
              </p>
              <p className="text-[#5E6866]">
                Privacy rule: describe public streetlights, stops, or pathways only — never name private individuals or share personal phone numbers.
              </p>
            </div>

            <Select
              id="concernCategory"
              label="Hazard Category"
              value={draftCategory}
              onChange={(e) => setDraftCategory(e.target.value as SafetyReportCategory)}
              options={Object.entries(CATEGORY_META).map(([value, meta]) => ({
                value,
                label: meta.label,
              }))}
            />

            <Input
              id="concernTitle"
              type="text"
              label="Short Concern Title"
              required
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              placeholder="e.g., 4 streetlights dark outside Metro Exit 2"
            />

            <Input
              id="concernArea"
              type="text"
              label="Public Street / Landmark"
              required
              value={draftArea}
              onChange={(e) => setDraftArea(e.target.value)}
              placeholder="e.g., Indiranagar 100ft Rd Footpath"
            />

            <div className="space-y-1.5">
              <label htmlFor="concernDesc" className="block text-sm font-medium text-[#242B2A]">
                Infrastructure Description
              </label>
              <textarea
                id="concernDesc"
                rows={3}
                required
                minLength={10}
                maxLength={600}
                value={draftDesc}
                onChange={(e) => setDraftDesc(e.target.value)}
                placeholder="Describe lighting, visibility, broken footpath, or transit waiting issue..."
                className="w-full rounded-lg border border-[#E5E0D5] px-3 py-2 text-sm text-[#242B2A] focus:outline-none focus:border-[#116B68]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={handleCloseReportModal}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" isLoading={isSubmittingReport} loadingText="Submitting...">
                Submit Concern for Review
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};

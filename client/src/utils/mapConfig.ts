import { geocodeLocationApi, getSafeExitRouteApi } from '../services/api';
import type { GeocodeResult, SafeExitRouteResult } from '../types/auth';

export interface TileProviderConfig {
  id: 'primary' | 'fallback';
  name: string;
  shortLabel: string;
  url: string;
  attribution: string;
  subdomains?: string | string[];
  maxZoom: number;
  detectRetina: boolean;
}

const DEFAULT_PRIMARY_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const DEFAULT_PRIMARY_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

const DEFAULT_FALLBACK_URL = 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png';
const DEFAULT_FALLBACK_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, Tiles style by <a href="https://www.hotosm.org/">Humanitarian OpenStreetMap Team</a>';

const parseMaxZoom = (): number => {
  const raw = Number(import.meta.env?.VITE_MAP_TILE_MAX_ZOOM);
  return Number.isFinite(raw) && raw >= 12 && raw <= 20 ? Math.round(raw) : 19;
};

const envString = (value: unknown, fallback: string): string =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;

const MAX_ZOOM = parseMaxZoom();
const PRIMARY_URL = envString(import.meta.env?.VITE_MAP_TILE_URL, DEFAULT_PRIMARY_URL);
const FALLBACK_URL = envString(import.meta.env?.VITE_MAP_FALLBACK_TILE_URL, DEFAULT_FALLBACK_URL);

export const PRIMARY_TILE_PROVIDER: TileProviderConfig = {
  id: 'primary',
  name: 'OpenStreetMap Standard',
  shortLabel: 'OpenStreetMap',
  url: PRIMARY_URL,
  attribution: envString(import.meta.env?.VITE_MAP_TILE_ATTRIBUTION, DEFAULT_PRIMARY_ATTRIBUTION),
  subdomains: PRIMARY_URL.includes('{s}') ? ['a', 'b', 'c'] : undefined,
  maxZoom: MAX_ZOOM,
  detectRetina: PRIMARY_URL.includes('{r}'),
};

export const BACKUP_TILE_PROVIDER: TileProviderConfig = {
  id: 'fallback',
  name: 'OpenStreetMap Humanitarian (HOT)',
  shortLabel: 'OSM Humanitarian',
  url: FALLBACK_URL,
  attribution: envString(import.meta.env?.VITE_MAP_FALLBACK_TILE_ATTRIBUTION, DEFAULT_FALLBACK_ATTRIBUTION),
  subdomains: FALLBACK_URL.includes('{s}') ? ['a', 'b', 'c'] : undefined,
  maxZoom: MAX_ZOOM,
  detectRetina: FALLBACK_URL.includes('{r}'),
};

export function getTileProviderConfig(style: 'primary' | 'fallback'): TileProviderConfig {
  return style === 'fallback' ? BACKUP_TILE_PROVIDER : PRIMARY_TILE_PROVIDER;
}

export function buildOpenStreetMapLink(lat: number, lng: number, zoom = 16): string {
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=${zoom}/${lat}/${lng}`;
}

export interface OsmPlaceSearchOutcome {
  success: boolean;
  results: GeocodeResult[];
  provider: string;
  error?: string;
}

/**
 * Search real OpenStreetMap places via AbhayaSakhi backend Nominatim proxy
 * (cached, User-Agent compliant, zero paid API keys required).
 */
export async function searchOpenStreetMapPlaces(query: string): Promise<OsmPlaceSearchOutcome> {
  const trimmed = query.trim();
  if (trimmed.length < 2) {
    return {
      success: false,
      results: [],
      provider: 'OpenStreetMap Nominatim',
      error: 'Enter at least 2 characters to search.',
    };
  }

  const res = await geocodeLocationApi(trimmed);
  if (res.success && Array.isArray(res.data)) {
    return {
      success: true,
      results: res.data,
      provider: 'OpenStreetMap Nominatim',
    };
  }

  return {
    success: false,
    results: [],
    provider: 'OpenStreetMap Nominatim',
    error: !res.success ? res.error : 'Place lookup is currently unavailable.',
  };
}

export interface WalkingRouteOutcome {
  success: boolean;
  route?: SafeExitRouteResult;
  error?: string;
}

/**
 * Fetch real walking route geometry and duration/distance from AbhayaSakhi backend OSRM proxy.
 * Never fabricates route geometry, distances, or travel durations.
 */
export async function computeWalkingRoute(params: {
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
}): Promise<WalkingRouteOutcome> {
  const res = await getSafeExitRouteApi(params);
  if (res.success && res.data && Array.isArray(res.data.coordinates) && res.data.coordinates.length >= 2) {
    return { success: true, route: res.data };
  }
  return {
    success: false,
    error: !res.success ? res.error : 'Walking route unavailable for this origin and destination.',
  };
}

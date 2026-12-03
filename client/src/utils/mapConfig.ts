import { geocodeLocationApi, getSafeExitRouteApi } from '../services/api';
import type { GeocodeResult, SafeExitRouteResult } from '../types/auth';
import {
  buildTileProviders,
  type TileProviderConfig,
  type TileStyle,
} from './tileProviders';

export {
  buildTileProviders,
  createTileBatchState,
  DEFAULT_FALLBACK_TILE_ATTRIBUTION,
  DEFAULT_FALLBACK_TILE_URL,
  DEFAULT_PRIMARY_TILE_ATTRIBUTION,
  DEFAULT_PRIMARY_TILE_URL,
  DEFAULT_TILE_REFERRER_POLICY,
  finishTileLoadBatch,
  recordTileError,
  recordTileLoadSuccess,
  TILE_FAILURE_SWITCH_THRESHOLD,
  type TileBatchState,
  type TileProviderConfig,
  type TileReferrerPolicy,
  type TileStyle,
} from './tileProviders';

const { primary: PRIMARY_TILE_PROVIDER, fallback: BACKUP_TILE_PROVIDER } = buildTileProviders({
  VITE_MAP_TILE_URL: import.meta.env?.VITE_MAP_TILE_URL,
  VITE_MAP_TILE_ATTRIBUTION: import.meta.env?.VITE_MAP_TILE_ATTRIBUTION,
  VITE_MAP_FALLBACK_TILE_URL: import.meta.env?.VITE_MAP_FALLBACK_TILE_URL,
  VITE_MAP_FALLBACK_TILE_ATTRIBUTION: import.meta.env?.VITE_MAP_FALLBACK_TILE_ATTRIBUTION,
  VITE_MAP_TILE_MAX_ZOOM: import.meta.env?.VITE_MAP_TILE_MAX_ZOOM,
});

export { BACKUP_TILE_PROVIDER, PRIMARY_TILE_PROVIDER };

export function getTileProviderConfig(style: TileStyle): TileProviderConfig {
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

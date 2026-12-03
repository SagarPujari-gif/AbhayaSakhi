export type TileStyle = 'primary' | 'fallback';

export type TileReferrerPolicy =
  | 'strict-origin-when-cross-origin'
  | 'origin-when-cross-origin'
  | 'origin'
  | 'strict-origin';

export interface TileProviderConfig {
  id: TileStyle;
  name: string;
  shortLabel: string;
  url: string;
  attribution: string;
  subdomains?: string | string[];
  maxZoom: number;
  detectRetina: boolean;
  referrerPolicy: TileReferrerPolicy;
}

export interface TileEnvOverrides {
  VITE_MAP_TILE_URL?: unknown;
  VITE_MAP_TILE_ATTRIBUTION?: unknown;
  VITE_MAP_FALLBACK_TILE_URL?: unknown;
  VITE_MAP_FALLBACK_TILE_ATTRIBUTION?: unknown;
  VITE_MAP_TILE_MAX_ZOOM?: unknown;
}

export const DEFAULT_PRIMARY_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const DEFAULT_PRIMARY_TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

export const DEFAULT_FALLBACK_TILE_URL = 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png';
export const DEFAULT_FALLBACK_TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, Tiles style by <a href="https://www.hotosm.org/">Humanitarian OpenStreetMap Team</a>';

export const DEFAULT_TILE_REFERRER_POLICY: TileReferrerPolicy = 'strict-origin-when-cross-origin';

/**
 * Threshold of failed tile loads before auto-switching to fallback.
 * Kept at 2 so compact mobile and embedded JourneyLiveMap viewports recover quickly.
 */
export const TILE_FAILURE_SWITCH_THRESHOLD = 2;

const envString = (value: unknown, fallback: string): string =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;

const parseMaxZoom = (rawValue: unknown): number => {
  const raw = Number(rawValue);
  return Number.isFinite(raw) && raw >= 12 && raw <= 20 ? Math.round(raw) : 19;
};

/**
 * Build primary and fallback OpenStreetMap-compatible tile provider configs.
 * Enforces an explicit origin-only Referrer-Policy compliant with OSM's tile usage policy.
 */
export function buildTileProviders(overrides?: TileEnvOverrides): {
  primary: TileProviderConfig;
  fallback: TileProviderConfig;
} {
  const maxZoom = parseMaxZoom(overrides?.VITE_MAP_TILE_MAX_ZOOM);
  const primaryUrl = envString(overrides?.VITE_MAP_TILE_URL, DEFAULT_PRIMARY_TILE_URL);
  const fallbackUrl = envString(overrides?.VITE_MAP_FALLBACK_TILE_URL, DEFAULT_FALLBACK_TILE_URL);

  return {
    primary: {
      id: 'primary',
      name: 'OpenStreetMap Standard',
      shortLabel: 'OpenStreetMap',
      url: primaryUrl,
      attribution: envString(
        overrides?.VITE_MAP_TILE_ATTRIBUTION,
        DEFAULT_PRIMARY_TILE_ATTRIBUTION
      ),
      subdomains: primaryUrl.includes('{s}') ? ['a', 'b', 'c'] : undefined,
      maxZoom,
      detectRetina: primaryUrl.includes('{r}'),
      referrerPolicy: DEFAULT_TILE_REFERRER_POLICY,
    },
    fallback: {
      id: 'fallback',
      name: 'OpenStreetMap Humanitarian (HOT)',
      shortLabel: 'OSM Humanitarian',
      url: fallbackUrl,
      attribution: envString(
        overrides?.VITE_MAP_FALLBACK_TILE_ATTRIBUTION,
        DEFAULT_FALLBACK_TILE_ATTRIBUTION
      ),
      subdomains: fallbackUrl.includes('{s}') ? ['a', 'b', 'c'] : undefined,
      maxZoom,
      detectRetina: fallbackUrl.includes('{r}'),
      referrerPolicy: DEFAULT_TILE_REFERRER_POLICY,
    },
  };
}

export interface TileBatchState {
  activeStyle: TileStyle;
  errorCount: number;
  successCount: number;
  switchedToFallback: boolean;
  notice: string | null;
}

export function createTileBatchState(
  activeStyle: TileStyle,
  switchedToFallback = false
): TileBatchState {
  return {
    activeStyle,
    errorCount: 0,
    successCount: 0,
    switchedToFallback,
    notice: switchedToFallback
      ? 'Primary OpenStreetMap layer failed; using backup OSM Humanitarian tiles.'
      : null,
  };
}

export interface TileErrorTransition {
  nextState: TileBatchState;
  switchToStyle: TileStyle | null;
  stopLoadingSpinner: boolean;
}

/**
 * Decide whether failed tile requests should trigger automatic failover from primary to fallback,
 * or surface a non-blocking degradation notice when both providers fail.
 */
export function recordTileError(
  state: TileBatchState,
  threshold: number = TILE_FAILURE_SWITCH_THRESHOLD
): TileErrorTransition {
  const nextErrorCount = state.errorCount + 1;

  if (nextErrorCount >= threshold) {
    if (state.activeStyle === 'primary') {
      return {
        nextState: createTileBatchState('fallback', true),
        switchToStyle: 'fallback',
        stopLoadingSpinner: false,
      };
    }

    return {
      nextState: {
        ...state,
        errorCount: nextErrorCount,
        notice:
          'Street map tiles failed to load from both OpenStreetMap providers. Check network connectivity or retry.',
      },
      switchToStyle: null,
      stopLoadingSpinner: true,
    };
  }

  return {
    nextState: {
      ...state,
      errorCount: nextErrorCount,
    },
    switchToStyle: null,
    stopLoadingSpinner: false,
  };
}

/**
 * Record a successfully rendered tile image, clearing temporary failover notices once tiles display.
 */
export function recordTileLoadSuccess(state: TileBatchState): TileBatchState {
  return {
    ...state,
    successCount: state.successCount + 1,
    notice: null,
  };
}

/**
 * Handle Leaflet's layer 'load' event cleanly.
 * Leaflet fires 'load' even when all tiles errored, so errors are preserved unless at least
 * one tile succeeded or no threshold failure occurred.
 */
export function finishTileLoadBatch(state: TileBatchState): TileBatchState {
  if (state.successCount > 0) {
    return {
      ...state,
      errorCount: 0,
      notice: null,
    };
  }
  return state;
}

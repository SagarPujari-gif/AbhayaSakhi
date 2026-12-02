export interface GeocodePlaceResult {
  placeId: string;
  displayName: string;
  lat: number;
  lng: number;
  type: string;
}

export interface OsmFacilityItem {
  id: string;
  kind: 'POLICE' | 'HOSPITAL' | 'PHARMACY' | 'TRANSIT';
  name: string;
  lat: number;
  lng: number;
  source: string;
}

export interface OsmFacilitiesLookupResult {
  available: boolean;
  cached: boolean;
  stale: boolean;
  retryable: boolean;
  source: string;
  facilities: OsmFacilityItem[];
  notice?: string;
}

export interface SafeExitRouteLookupResult {
  ok: true;
  provider: string;
  distanceMeters: number;
  durationSeconds: number;
  coordinates: [number, number][];
  disclaimer: string;
}

interface FacilityCacheEntry {
  facilities: OsmFacilityItem[];
  storedAt: number;
}

interface GeocodeCacheEntry {
  results: GeocodePlaceResult[];
  storedAt: number;
}

const FACILITY_CACHE_TTL_MS = 20 * 60 * 1000;
const FACILITY_STALE_TTL_MS = 6 * 60 * 60 * 1000;
const GEOCODE_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 250;
const OVERPASS_COOLDOWN_MS = 45 * 1000;

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const facilityCache = new Map<string, FacilityCacheEntry>();
const geocodeCache = new Map<string, GeocodeCacheEntry>();
const inFlightFacilities = new Map<string, Promise<OsmFacilitiesLookupResult>>();

let overpassCooldownUntil = 0;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const setBoundedMap = <K, V>(map: Map<K, V>, key: K, value: V): void => {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > MAX_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
};

const withTimeoutFetch = async (
  url: string,
  init: RequestInit = {},
  timeoutMs = 6000
): Promise<globalThis.Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

const buildFacilityCacheKey = (lat: number, lng: number, radius: number): string => {
  const qLat = (Math.round(lat * 100) / 100).toFixed(2);
  const qLng = (Math.round(lng * 100) / 100).toFixed(2);
  const qRad = Math.round(radius / 250) * 250;
  return `${qLat}:${qLng}:${qRad}`;
};

const parseOverpassElements = (elements: any[]): OsmFacilityItem[] =>
  elements
    .map((el) => {
      const fLat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
      const fLng = typeof el.lon === 'number' ? el.lon : el.center?.lon;
      if (!Number.isFinite(fLat) || !Number.isFinite(fLng)) return null;

      const tags = el.tags || {};
      let kind: OsmFacilityItem['kind'] = 'TRANSIT';
      if (tags.amenity === 'police') kind = 'POLICE';
      else if (tags.amenity === 'hospital') kind = 'HOSPITAL';
      else if (tags.amenity === 'pharmacy') kind = 'PHARMACY';

      const defaultName =
        kind === 'POLICE'
          ? 'Police Station (OSM)'
          : kind === 'HOSPITAL'
            ? 'Hospital (OSM)'
            : kind === 'PHARMACY'
              ? 'Pharmacy (OSM)'
              : 'Transit Station / Stop (OSM)';

      return {
        id: `${el.type}_${el.id}`,
        kind,
        name: String(tags.name || tags['name:en'] || defaultName),
        lat: Number(fLat),
        lng: Number(fLng),
        source: 'OpenStreetMap',
      };
    })
    .filter((item): item is OsmFacilityItem => item !== null)
    .slice(0, 35);

/**
 * Query nearby police stations, hospitals, pharmacies, and transit hubs from
 * OpenStreetMap Overpass mirrors with grid caching, in-flight deduplication,
 * exponential backoff, and graceful degradation. Never fabricates facilities.
 */
export const lookupOsmSafetyFacilities = async (params: {
  lat: number;
  lng: number;
  radius: number;
  forceRefresh?: boolean;
}): Promise<OsmFacilitiesLookupResult> => {
  const radius = Math.min(Math.max(Math.round(params.radius) || 2000, 300), 2500);
  const key = buildFacilityCacheKey(params.lat, params.lng, radius);
  const now = Date.now();
  const cachedEntry = facilityCache.get(key);

  if (!params.forceRefresh && cachedEntry && now - cachedEntry.storedAt < FACILITY_CACHE_TTL_MS) {
    return {
      available: true,
      cached: true,
      stale: false,
      retryable: false,
      source: 'OpenStreetMap Infrastructure (Cached)',
      facilities: cachedEntry.facilities,
    };
  }

  // Respect circuit cooldown unless user explicitly clicked Retry
  if (!params.forceRefresh && now < overpassCooldownUntil) {
    if (cachedEntry && now - cachedEntry.storedAt < FACILITY_STALE_TTL_MS) {
      return {
        available: true,
        cached: true,
        stale: true,
        retryable: true,
        source: 'OpenStreetMap Infrastructure (Cached)',
        facilities: cachedEntry.facilities,
        notice: 'Showing recently cached safety infrastructure while map servers recover.',
      };
    }
    return {
      available: false,
      cached: false,
      stale: false,
      retryable: true,
      source: 'OpenStreetMap Infrastructure',
      facilities: [],
      notice:
        'Public safety infrastructure layer is momentarily busy. Community reports remain fully active.',
    };
  }

  const existing = inFlightFacilities.get(key);
  if (existing) {
    return existing;
  }

  const busRadius = Math.min(radius, 1000);
  const overpassQuery = `
    [out:json][timeout:6];
    (
      node["amenity"="police"](around:${radius},${params.lat},${params.lng});
      way["amenity"="police"](around:${radius},${params.lat},${params.lng});
      node["amenity"="hospital"](around:${radius},${params.lat},${params.lng});
      way["amenity"="hospital"](around:${radius},${params.lat},${params.lng});
      node["amenity"="pharmacy"](around:${Math.min(radius, 1500)},${params.lat},${params.lng});
      node["railway"="station"](around:${radius},${params.lat},${params.lng});
      node["station"="subway"](around:${radius},${params.lat},${params.lng});
      node["highway"="bus_stop"](around:${busRadius},${params.lat},${params.lng});
    );
    out center 35;
  `.trim();

  const task = (async (): Promise<OsmFacilitiesLookupResult> => {
    const backoffDelaysMs = [0, 250, 600];

    for (let i = 0; i < OVERPASS_MIRRORS.length; i++) {
      if (backoffDelaysMs[i] > 0) {
        await sleep(backoffDelaysMs[i]);
      }
      const endpoint = OVERPASS_MIRRORS[i];
      try {
        const upstream = await withTimeoutFetch(
          endpoint,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'User-Agent': 'AbhayaSakhi-SafetyPlatform/1.0',
            },
            body: `data=${encodeURIComponent(overpassQuery)}`,
          },
          5500
        );

        if (!upstream.ok) {
          continue;
        }

        const payload: any = await upstream.json();
        const elements = Array.isArray(payload?.elements) ? payload.elements : null;
        if (!elements) {
          continue;
        }

        const facilities = parseOverpassElements(elements);
        overpassCooldownUntil = 0;
        setBoundedMap(facilityCache, key, {
          facilities,
          storedAt: Date.now(),
        });

        return {
          available: true,
          cached: false,
          stale: false,
          retryable: false,
          source: 'OpenStreetMap Infrastructure',
          facilities,
        };
      } catch {
        // Try next mirror with backoff
      }
    }

    // Enter short cooldown to prevent hammering saturated public Overpass mirrors
    overpassCooldownUntil = Date.now() + OVERPASS_COOLDOWN_MS;

    if (cachedEntry && Date.now() - cachedEntry.storedAt < FACILITY_STALE_TTL_MS) {
      return {
        available: true,
        cached: true,
        stale: true,
        retryable: true,
        source: 'OpenStreetMap Infrastructure (Cached)',
        facilities: cachedEntry.facilities,
        notice: 'Showing recently cached infrastructure while live map servers recover.',
      };
    }

    return {
      available: false,
      cached: false,
      stale: false,
      retryable: true,
      source: 'OpenStreetMap Infrastructure',
      facilities: [],
      notice:
        'Public safety infrastructure data is temporarily unavailable. Community reports remain active.',
    };
  })();

  inFlightFacilities.set(key, task);
  try {
    return await task;
  } finally {
    inFlightFacilities.delete(key);
  }
};

/**
 * Proxy OpenStreetMap Nominatim place/address/landmark search with memory cache
 * and clean user-facing errors.
 */
export const searchPlacesNominatim = async (
  rawQuery: string
): Promise<{ ok: true; results: GeocodePlaceResult[] } | { ok: false; error: string }> => {
  const normalized = rawQuery.trim().toLowerCase();
  const cached = geocodeCache.get(normalized);
  if (cached && Date.now() - cached.storedAt < GEOCODE_CACHE_TTL_MS) {
    return { ok: true, results: cached.results };
  }

  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&addressdetails=1&q=${encodeURIComponent(
      rawQuery.trim()
    )}`;
    const upstream = await withTimeoutFetch(
      url,
      {
        headers: {
          'User-Agent': 'AbhayaSakhi-SafetyPlatform/1.0 (+http://localhost:5173)',
          'Accept-Language': 'en',
        },
      },
      7500
    );

    if (!upstream.ok) {
      return {
        ok: false,
        error: 'Location search is temporarily busy. Try another query or pan the map manually.',
      };
    }

    const raw = (await upstream.json()) as any[];
    const results: GeocodePlaceResult[] = (Array.isArray(raw) ? raw : [])
      .map((item) => ({
        placeId: String(item.place_id),
        displayName: String(item.display_name || ''),
        lat: Number(item.lat),
        lng: Number(item.lon),
        type: String(item.type || item.class || 'place'),
      }))
      .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));

    setBoundedMap(geocodeCache, normalized, {
      results,
      storedAt: Date.now(),
    });

    return { ok: true, results };
  } catch {
    return {
      ok: false,
      error: 'Unable to reach location search right now. Check connection or pan manually.',
    };
  }
};

/**
 * Fetch walking route suggestion via OSRM foot profile with single transient retry
 * and explicit non-guarantee safety disclosure.
 */
export const lookupSafeExitWalkingRoute = async (params: {
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
}): Promise<
  | SafeExitRouteLookupResult
  | { ok: false; statusCode: 404 | 502; error: string }
> => {
  const url = `https://router.project-osrm.org/route/v1/foot/${params.fromLng},${params.fromLat};${params.toLng},${params.toLat}?overview=full&geometries=geojson&steps=false`;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await sleep(350);
    try {
      const upstream = await withTimeoutFetch(url, {}, 7500);
      if (!upstream.ok) continue;

      const data: any = await upstream.json();
      const route = Array.isArray(data?.routes) ? data.routes[0] : null;
      if (!route || !Array.isArray(route.geometry?.coordinates)) {
        return {
          ok: false,
          statusCode: 404,
          error: 'No walkable route found between these coordinates.',
        };
      }

      const coordinates: [number, number][] = route.geometry.coordinates
        .map((c: [number, number]) => [Number(c[1]), Number(c[0])] as [number, number])
        .filter((pair: [number, number]) => Number.isFinite(pair[0]) && Number.isFinite(pair[1]));

      if (coordinates.length < 2) {
        return {
          ok: false,
          statusCode: 404,
          error: 'No walkable route geometry returned for this segment.',
        };
      }

      return {
        ok: true,
        provider: 'OpenStreetMap OSRM (Foot Profile)',
        distanceMeters: Math.round(Number(route.distance) || 0),
        durationSeconds: Math.round(Number(route.duration) || 0),
        coordinates,
        disclaimer:
          'Navigation route generated by OpenStreetMap OSRM. This is a routing suggestion only — not a guarantee of personal safety.',
      };
    } catch {
      // Retry once
    }
  }

  return {
    ok: false,
    statusCode: 502,
    error: 'Walking route suggestion is temporarily unavailable right now.',
  };
};

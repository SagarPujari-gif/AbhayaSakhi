export interface GeocodePlaceResult {
  placeId: string;
  displayName: string;
  lat: number;
  lng: number;
  type: string;
  countryCode?: string | null;
  country?: string | null;
  state?: string | null;
  city?: string | null;
  distanceMeters?: number | null;
}

export type OsmFacilityCategory =
  | 'BUS_STOP'
  | 'POLICE'
  | 'HOSPITAL'
  | 'PHARMACY'
  | 'TOILET'
  | 'TRANSIT_RAIL'
  | 'PETROL'
  | 'PUBLIC_BUILDING';

export interface OsmFacilityItem {
  id: string;
  kind: OsmFacilityCategory;
  subType: string;
  name: string;
  address: string | null;
  openingHours: string | null;
  operator: string | null;
  lat: number;
  lng: number;
  distanceMeters: number;
  source: string;
}

export interface OsmFacilitiesLookupResult {
  available: boolean;
  cached: boolean;
  stale: boolean;
  retryable: boolean;
  source: string;
  fetchedAt: string;
  facilities: OsmFacilityItem[];
  notice?: string;
}

export type TravelMode = 'WALKING' | 'BIKE' | 'CAR';

export interface SafeExitRouteLookupResult {
  ok: true;
  mode: TravelMode;
  provider: string;
  trafficStatus: 'LIVE' | 'UNAVAILABLE';
  trafficNotice: string;
  distanceMeters: number;
  durationSeconds: number;
  coordinates: [number, number][];
  steps: string[];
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
const OVERPASS_COOLDOWN_MS = 8 * 1000;

const OVERPASS_MIRRORS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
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

const buildFacilityCacheKey = (
  lat: number,
  lng: number,
  radius: number,
  categoryKey: string
): string => {
  const qLat = (Math.round(lat * 100) / 100).toFixed(2);
  const qLng = (Math.round(lng * 100) / 100).toFixed(2);
  const qRad = Math.round(radius / 250) * 250;
  return `${qLat}:${qLng}:${qRad}:${categoryKey}`;
};

const haversineOsmMeters = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const formatOsmAddress = (tags: Record<string, any>): string | null => {
  if (typeof tags['addr:full'] === 'string' && tags['addr:full'].trim()) {
    return tags['addr:full'].trim().slice(0, 220);
  }
  const parts = [
    tags['addr:housenumber'],
    tags['addr:street'],
    tags['addr:suburb'] || tags['addr:neighbourhood'],
    tags['addr:city'] || tags['addr:town'] || tags['addr:village'],
    tags['addr:postcode'],
  ]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean);
  return parts.length > 0 ? parts.join(', ').slice(0, 220) : null;
};

const classifyOverpassElement = (
  tags: Record<string, any>
): { kind: OsmFacilityCategory; subType: string; defaultName: string } | null => {
  const amenity = String(tags.amenity || '').toLowerCase();
  const highway = String(tags.highway || '').toLowerCase();
  const railway = String(tags.railway || '').toLowerCase();
  const station = String(tags.station || '').toLowerCase();
  const pt = String(tags.public_transport || '').toLowerCase();
  const healthcare = String(tags.healthcare || '').toLowerCase();
  const office = String(tags.office || '').toLowerCase();
  const building = String(tags.building || '').toLowerCase();

  if (amenity === 'police') {
    return { kind: 'POLICE', subType: 'police', defaultName: 'Police Station / Post (OSM)' };
  }
  if (amenity === 'hospital' || amenity === 'clinic' || amenity === 'doctors' || healthcare === 'hospital') {
    return {
      kind: 'HOSPITAL',
      subType: amenity || 'hospital',
      defaultName: amenity === 'clinic' ? 'Medical Clinic (OSM)' : 'Hospital / Emergency (OSM)',
    };
  }
  if (amenity === 'pharmacy') {
    return { kind: 'PHARMACY', subType: 'pharmacy', defaultName: 'Pharmacy (OSM)' };
  }
  if (amenity === 'toilets') {
    return { kind: 'TOILET', subType: 'toilets', defaultName: 'Public Toilet (OSM)' };
  }
  if (amenity === 'fuel') {
    return { kind: 'PETROL', subType: 'fuel', defaultName: 'Petrol / Fuel Station (OSM)' };
  }
  if (
    highway === 'bus_stop' ||
    amenity === 'bus_station' ||
    ((pt === 'platform' || pt === 'stop_position') && String(tags.bus || '').toLowerCase() === 'yes')
  ) {
    return {
      kind: 'BUS_STOP',
      subType: amenity === 'bus_station' ? 'bus_station' : 'bus_stop',
      defaultName: amenity === 'bus_station' ? 'Bus Station (OSM)' : 'Bus Stop (OSM)',
    };
  }
  if (
    station === 'subway' ||
    railway === 'station' ||
    railway === 'halt' ||
    railway === 'subway_entrance' ||
    amenity === 'ferry_terminal' ||
    (pt === 'station' && (tags.subway === 'yes' || tags.train === 'yes' || tags.light_rail === 'yes'))
  ) {
    return {
      kind: 'TRANSIT_RAIL',
      subType: station === 'subway' ? 'metro_station' : railway || pt || 'station',
      defaultName: station === 'subway' ? 'Metro Station (OSM)' : 'Railway / Metro Station (OSM)',
    };
  }
  if (
    amenity === 'townhall' ||
    amenity === 'community_centre' ||
    amenity === 'library' ||
    amenity === 'courthouse' ||
    amenity === 'post_office' ||
    office === 'government' ||
    building === 'public' ||
    building === 'government'
  ) {
    return {
      kind: 'PUBLIC_BUILDING',
      subType: amenity || office || building || 'public_building',
      defaultName: 'Public / Civic Building (OSM)',
    };
  }
  return null;
};

export const parseOverpassElements = (
  elements: any[],
  centerLat: number,
  centerLng: number,
  requestedCategory?: OsmFacilityCategory | 'ALL'
): OsmFacilityItem[] => {
  const seenIds = new Set<string>();
  const deduped: OsmFacilityItem[] = [];

  for (const el of elements) {
    const fLat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
    const fLng = typeof el.lon === 'number' ? el.lon : el.center?.lon;
    if (!Number.isFinite(fLat) || !Number.isFinite(fLng)) continue;

    const tags = el.tags || {};
    const classified = classifyOverpassElement(tags);
    if (!classified) continue;
    if (requestedCategory && requestedCategory !== 'ALL' && classified.kind !== requestedCategory) {
      continue;
    }

    const rawId = `${el.type}_${el.id}`;
    if (seenIds.has(rawId)) continue;
    seenIds.add(rawId);

    const name = String(tags.name || tags['name:en'] || tags.ref || classified.defaultName).trim();
    const address = formatOsmAddress(tags);
    const distanceMeters = Math.round(haversineOsmMeters(centerLat, centerLng, Number(fLat), Number(fLng)));

    // Deduplicate dual-tagged same-name nodes/platforms within 35 meters cleanly
    const normalizedName = name.toLowerCase();
    const existingDuplicate = deduped.find(
      (existing) =>
        existing.kind === classified.kind &&
        existing.name.toLowerCase() === normalizedName &&
        haversineOsmMeters(existing.lat, existing.lng, Number(fLat), Number(fLng)) < 35
    );
    if (existingDuplicate) {
      if (!existingDuplicate.address && address) {
        existingDuplicate.address = address;
      }
      continue;
    }

    deduped.push({
      id: rawId,
      kind: classified.kind,
      subType: classified.subType,
      name,
      address,
      openingHours: typeof tags.opening_hours === 'string' ? tags.opening_hours.trim() : null,
      operator: typeof tags.operator === 'string' ? tags.operator.trim() : null,
      lat: Number(fLat),
      lng: Number(fLng),
      distanceMeters,
      source: 'OpenStreetMap',
    });
  }

  const dedupedSortLimit = requestedCategory === 'ALL' ? 280 : 220;
  return deduped.sort((a, b) => a.distanceMeters - b.distanceMeters).slice(0, dedupedSortLimit);
};

const buildCategoryOverpassClauses = (
  category: OsmFacilityCategory | 'ALL',
  lat: number,
  lng: number,
  radius: number
): string => {
  const busR = Math.min(radius, 2500);
  const allLeanClauses = [
    `node["highway"="bus_stop"](around:${busR},${lat},${lng});`,
    `node["public_transport"="platform"]["bus"="yes"](around:${busR},${lat},${lng});`,
    `node["amenity"="bus_station"](around:${radius},${lat},${lng});`,
    `node["amenity"="police"](around:${radius},${lat},${lng});`,
    `node["amenity"="hospital"](around:${radius},${lat},${lng});`,
    `node["amenity"="clinic"](around:${radius},${lat},${lng});`,
    `node["amenity"="pharmacy"](around:${radius},${lat},${lng});`,
    `node["amenity"="toilets"](around:${radius},${lat},${lng});`,
    `node["railway"="station"](around:${radius},${lat},${lng});`,
    `node["railway"="subway_entrance"](around:${radius},${lat},${lng});`,
    `node["amenity"="fuel"](around:${radius},${lat},${lng});`,
    `node["amenity"="townhall"](around:${radius},${lat},${lng});`,
    `node["amenity"="community_centre"](around:${radius},${lat},${lng});`,
    `node["amenity"="post_office"](around:${radius},${lat},${lng});`,
  ];

  const blocks: Record<OsmFacilityCategory, string[]> = {
    BUS_STOP: [
      `node["highway"="bus_stop"](around:${busR},${lat},${lng});`,
      `node["public_transport"="platform"]["bus"="yes"](around:${busR},${lat},${lng});`,
      `node["public_transport"="stop_position"]["bus"="yes"](around:${busR},${lat},${lng});`,
      `node["amenity"="bus_station"](around:${radius},${lat},${lng});`,
      `way["amenity"="bus_station"](around:${radius},${lat},${lng});`,
    ],
    POLICE: [
      `node["amenity"="police"](around:${radius},${lat},${lng});`,
      `way["amenity"="police"](around:${radius},${lat},${lng});`,
    ],
    HOSPITAL: [
      `node["amenity"="hospital"](around:${radius},${lat},${lng});`,
      `node["amenity"="clinic"](around:${radius},${lat},${lng});`,
      `node["amenity"="doctors"](around:${radius},${lat},${lng});`,
      `way["amenity"="hospital"](around:${radius},${lat},${lng});`,
      `way["amenity"="clinic"](around:${radius},${lat},${lng});`,
    ],
    PHARMACY: [
      `node["amenity"="pharmacy"](around:${radius},${lat},${lng});`,
      `way["amenity"="pharmacy"](around:${radius},${lat},${lng});`,
    ],
    TOILET: [
      `node["amenity"="toilets"](around:${radius},${lat},${lng});`,
      `way["amenity"="toilets"](around:${radius},${lat},${lng});`,
    ],
    TRANSIT_RAIL: [
      `node["railway"="station"](around:${radius},${lat},${lng});`,
      `node["railway"="halt"](around:${radius},${lat},${lng});`,
      `node["railway"="subway_entrance"](around:${radius},${lat},${lng});`,
      `way["railway"="station"](around:${radius},${lat},${lng});`,
      `node["station"="subway"](around:${radius},${lat},${lng});`,
    ],
    PETROL: [
      `node["amenity"="fuel"](around:${radius},${lat},${lng});`,
      `way["amenity"="fuel"](around:${radius},${lat},${lng});`,
    ],
    PUBLIC_BUILDING: [
      `node["amenity"="townhall"](around:${radius},${lat},${lng});`,
      `node["amenity"="community_centre"](around:${radius},${lat},${lng});`,
      `node["amenity"="library"](around:${radius},${lat},${lng});`,
      `node["amenity"="courthouse"](around:${radius},${lat},${lng});`,
      `node["amenity"="post_office"](around:${radius},${lat},${lng});`,
      `node["office"="government"](around:${radius},${lat},${lng});`,
    ],
  };

  const lines = category === 'ALL' ? allLeanClauses : blocks[category] ?? [];

  return `[out:json][timeout:12];\n(\n  ${lines.join('\n  ')}\n);\nout ${category === 'ALL' ? 'body 280' : 'center 220'};`;
};

const fetchOverpassMirrorElements = async (
  endpoint: string,
  overpassQuery: string,
  timeoutMs: number
): Promise<any[]> => {
  const upstream = await withTimeoutFetch(
    endpoint,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'AbhayaSakhi/1.0 (+https://abhayasakhi.onrender.com)',
      },
      body: `data=${encodeURIComponent(overpassQuery)}`,
    },
    timeoutMs
  );
  if (!upstream.ok) {
    throw new Error(`Overpass HTTP ${upstream.status}`);
  }
  const payload: any = await upstream.json();
  if (!Array.isArray(payload?.elements)) {
    throw new Error('Malformed Overpass JSON payload');
  }
  return payload.elements;
};

/**
 * Query nearby public facilities across 8 categories from OpenStreetMap Overpass mirrors
 * with grid caching, in-flight deduplication, exponential backoff, and graceful degradation.
 * Never fabricates facilities, addresses, or safe-zone claims.
 */
export const lookupOsmSafetyFacilities = async (params: {
  lat: number;
  lng: number;
  radius: number;
  category?: OsmFacilityCategory | 'ALL';
  forceRefresh?: boolean;
}): Promise<OsmFacilitiesLookupResult> => {
  const radius = Math.min(Math.max(Math.round(params.radius) || 2000, 300), 5000);
  const category = params.category ?? 'ALL';
  const key = buildFacilityCacheKey(params.lat, params.lng, radius, category);
  const allKey = buildFacilityCacheKey(params.lat, params.lng, radius, 'ALL');
  const now = Date.now();
  const cachedEntry = facilityCache.get(key);
  const cachedAllEntry = category !== 'ALL' ? facilityCache.get(allKey) : undefined;

  if (!params.forceRefresh && cachedEntry && now - cachedEntry.storedAt < FACILITY_CACHE_TTL_MS) {
    return {
      available: true,
      cached: true,
      stale: false,
      retryable: false,
      source: 'OpenStreetMap Overpass (Cached)',
      fetchedAt: new Date(cachedEntry.storedAt).toISOString(),
      facilities: cachedEntry.facilities.map((f) => ({
        ...f,
        distanceMeters: Math.round(haversineOsmMeters(params.lat, params.lng, f.lat, f.lng)),
      })),
    };
  }

  if (
    !params.forceRefresh &&
    cachedAllEntry &&
    now - cachedAllEntry.storedAt < FACILITY_CACHE_TTL_MS
  ) {
    return {
      available: true,
      cached: true,
      stale: false,
      retryable: false,
      source: 'OpenStreetMap Overpass (Cached)',
      fetchedAt: new Date(cachedAllEntry.storedAt).toISOString(),
      facilities: cachedAllEntry.facilities
        .filter((f) => f.kind === category)
        .map((f) => ({
          ...f,
          distanceMeters: Math.round(haversineOsmMeters(params.lat, params.lng, f.lat, f.lng)),
        })),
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
        source: 'OpenStreetMap Overpass (Cached)',
        fetchedAt: new Date(cachedEntry.storedAt).toISOString(),
        facilities: cachedEntry.facilities.map((f) => ({
          ...f,
          distanceMeters: Math.round(haversineOsmMeters(params.lat, params.lng, f.lat, f.lng)),
        })),
        notice: 'Showing recently cached OpenStreetMap places while Overpass servers recover.',
      };
    }
    return {
      available: false,
      cached: false,
      stale: false,
      retryable: true,
      source: 'OpenStreetMap Overpass',
      fetchedAt: new Date(now).toISOString(),
      facilities: [],
      notice:
        'OpenStreetMap Overpass servers are momentarily busy. Community safety reports remain active; retry in a moment.',
    };
  }

  if (!params.forceRefresh) {
    for (const supersetRadius of [radius, 2000, 3000, 5000]) {
      if (supersetRadius < radius) continue;
      const superset = facilityCache.get(
        buildFacilityCacheKey(params.lat, params.lng, supersetRadius, 'ALL')
      );
      if (superset && now - superset.storedAt < FACILITY_CACHE_TTL_MS) {
        const sliced = superset.facilities
          .filter((f) => category === 'ALL' || f.kind === category)
          .map((f) => ({
            ...f,
            distanceMeters: Math.round(haversineOsmMeters(params.lat, params.lng, f.lat, f.lng)),
          }))
          .filter((f) => f.distanceMeters <= radius)
          .sort((a, b) => a.distanceMeters - b.distanceMeters);

        return {
          available: true,
          cached: true,
          stale: false,
          retryable: false,
          source: 'OpenStreetMap Overpass (Cached)',
          fetchedAt: new Date(superset.storedAt).toISOString(),
          facilities: sliced,
        };
      }
    }
  }

  const existing = inFlightFacilities.get(key);
  if (existing) {
    return existing;
  }

  const overpassQuery = buildCategoryOverpassClauses(category, params.lat, params.lng, radius);

  const task = (async (): Promise<OsmFacilitiesLookupResult> => {
    let elements: any[] | null = null;
    const primaryTimeoutMs = radius > 2500 ? 14000 : 9000;
    const fallbackTimeoutMs = radius > 2500 ? 11000 : 8000;

    // Race top 2 mirrors first so one overloaded mirror cannot stall the request
    try {
      elements = await Promise.any(
        OVERPASS_MIRRORS.slice(0, 2).map((endpoint) =>
          fetchOverpassMirrorElements(endpoint, overpassQuery, primaryTimeoutMs)
        )
      );
    } catch {
      // Fallback sequentially to remaining mirror(s)
      for (const endpoint of OVERPASS_MIRRORS.slice(2)) {
        try {
          elements = await fetchOverpassMirrorElements(endpoint, overpassQuery, fallbackTimeoutMs);
          break;
        } catch {
          // Next mirror
        }
      }
    }

    if (elements) {
      const facilities = parseOverpassElements(elements, params.lat, params.lng, category);
      const storedAt = Date.now();
      overpassCooldownUntil = 0;
      setBoundedMap(facilityCache, key, {
        facilities,
        storedAt,
      });

      return {
        available: true,
        cached: false,
        stale: false,
        retryable: false,
        source: 'OpenStreetMap Overpass',
        fetchedAt: new Date(storedAt).toISOString(),
        facilities,
      };
    }

    // Enter short cooldown to prevent hammering saturated public Overpass mirrors
    overpassCooldownUntil = Date.now() + OVERPASS_COOLDOWN_MS;

    if (cachedEntry && Date.now() - cachedEntry.storedAt < FACILITY_STALE_TTL_MS) {
      return {
        available: true,
        cached: true,
        stale: true,
        retryable: true,
        source: 'OpenStreetMap Overpass (Cached)',
        fetchedAt: new Date(cachedEntry.storedAt).toISOString(),
        facilities: cachedEntry.facilities.map((f) => ({
          ...f,
          distanceMeters: Math.round(haversineOsmMeters(params.lat, params.lng, f.lat, f.lng)),
        })),
        notice: 'Showing recently cached nearby places while some public-place providers are temporarily unavailable.',
      };
    }

    // When expanding (e.g. 2 km -> 5 km) and Overpass is busy, preserve valid smaller-radius cached facilities
    for (const smallerRadius of [3000, 2000, 1000]) {
      if (smallerRadius >= radius) continue;
      const smallerEntry = facilityCache.get(
        buildFacilityCacheKey(params.lat, params.lng, smallerRadius, 'ALL')
      );
      if (smallerEntry && Date.now() - smallerEntry.storedAt < FACILITY_STALE_TTL_MS) {
        const sliced = smallerEntry.facilities
          .filter((f) => category === 'ALL' || f.kind === category)
          .map((f) => ({
            ...f,
            distanceMeters: Math.round(haversineOsmMeters(params.lat, params.lng, f.lat, f.lng)),
          }))
          .sort((a, b) => a.distanceMeters - b.distanceMeters);
        return {
          available: true,
          cached: true,
          stale: true,
          retryable: true,
          source: 'OpenStreetMap Overpass (Cached)',
          fetchedAt: new Date(smallerEntry.storedAt).toISOString(),
          facilities: sliced,
          notice: 'Showing recently cached nearby places while some public-place providers are temporarily unavailable.',
        };
      }
    }

    return {
      available: false,
      cached: false,
      stale: false,
      retryable: true,
      source: 'OpenStreetMap Overpass',
      fetchedAt: new Date().toISOString(),
      facilities: [],
      notice:
        'OpenStreetMap Overpass data is temporarily unavailable. Community reports remain active; retry shortly.',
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
 * Parse Photon (Komoot OpenStreetMap) GeoJSON features into uniform GeocodePlaceResult entries.
 */
export const parsePhotonGeocodeFeatures = (features: any[]): GeocodePlaceResult[] =>
  (Array.isArray(features) ? features : [])
    .map((feature, index) => {
      const coords = Array.isArray(feature?.geometry?.coordinates)
        ? feature.geometry.coordinates
        : [];
      const props = feature?.properties ?? {};
      const lng = Number(coords[0]);
      const lat = Number(coords[1]);
      const labelParts = [
        props.name,
        props.street,
        props.district || props.suburb,
        props.city || props.town || props.village,
        props.state,
        props.country,
      ]
        .map((part) => (typeof part === 'string' ? part.trim() : ''))
        .filter(Boolean);

      return {
        placeId: String(props.osm_id ? `photon-${props.osm_type ?? 'N'}-${props.osm_id}` : `photon-${index}`),
        displayName: Array.from(new Set(labelParts)).join(', ') || 'Selected location',
        lat,
        lng,
        type: String(props.osm_value || props.type || props.osm_key || 'place'),
      };
    })
    .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));

/**
 * Parse ArcGIS World GeocodeServer candidate responses into uniform GeocodePlaceResult entries.
 */
export const parseArcGisGeocodeCandidates = (candidates: any[]): GeocodePlaceResult[] =>
  (Array.isArray(candidates) ? candidates : [])
    .map((candidate, index) => {
      const lat = Number(candidate?.location?.y);
      const lng = Number(candidate?.location?.x);
      const displayName = String(
        candidate?.address || candidate?.attributes?.PlaceName || ''
      ).trim();

      return {
        placeId: `arcgis-${index}-${Math.round(lat * 10000)}-${Math.round(lng * 10000)}`,
        displayName: displayName || 'Selected location',
        lat,
        lng,
        type: String(candidate?.attributes?.Type || 'place'),
      };
    })
    .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));

/**
 * Proxy OpenStreetMap Nominatim place/address/landmark search with multi-provider fallback
 * (Photon, ArcGIS World GeocodeServer, Open-Meteo), memory cache, and clean user-facing errors.
 */
export const isExplicitInternationalQuery = (query: string): boolean => {
  const q = query.toLowerCase();
  return /\b(usa|u\.s\.a|united states|uk|united kingdom|england|london|new york|california|texas|canada|toronto|australia|sydney|melbourne|dubai|uae|singapore|germany|berlin|france|paris|japan|tokyo)\b/i.test(
    q
  );
};

export const rankAndDeduplicateGeocodeResults = (
  results: GeocodePlaceResult[],
  query: string,
  options?: { originLat?: number | null; originLng?: number | null; preferIndia?: boolean }
): GeocodePlaceResult[] => {
  const qLower = query.trim().toLowerCase();
  const qTokens = qLower
    .split(/[\s,]+/)
    .map((t) => t.replace(/[^a-z0-9]/g, ''))
    .filter((t) => t.length >= 2);
  const hasOrigin =
    typeof options?.originLat === 'number' &&
    typeof options?.originLng === 'number' &&
    isValidWgs84(options.originLat, options.originLng);

  const scored = results
    .map((item) => {
      const nameLower = item.displayName.toLowerCase();
      const firstSegment = nameLower.split(',')[0]?.trim() || '';
      const nameWords = new Set(
        nameLower
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 2)
      );
      let score = 0;
      let exactTokenHits = 0;

      if (firstSegment === qLower) score += 120;
      else if (firstSegment.startsWith(qLower)) score += 90;
      else if (nameLower.includes(qLower)) score += 60;

      for (const token of qTokens) {
        if (nameWords.has(token)) {
          exactTokenHits += 1;
          score += firstSegment.includes(token) ? 30 : 15;
        }
      }

      // Reject unrelated spelling-similar places (e.g. "Rewa" for "Reva Circle")
      if (qTokens.length > 0 && exactTokenHits === 0) {
        return null;
      }

      const isIndia =
        item.countryCode?.toUpperCase() === 'IN' ||
        /\bindia\b/i.test(item.country || '') ||
        /\bindia\b/i.test(item.displayName);

      if (options?.preferIndia) {
        if (isIndia) score += 80;
        else score -= 40;
      }

      if (item.city) score += 8;
      if (item.state) score += 6;
      if (item.country) score += 6;

      const dist =
        item.distanceMeters ??
        (hasOrigin && isValidWgs84(item.lat, item.lng)
          ? Math.round(haversineOsmMeters(options!.originLat!, options!.originLng!, item.lat, item.lng))
          : null);

      if (dist !== null) {
        if (dist <= 5000) score += 70;
        else if (dist <= 25000) score += 45;
        else if (dist <= 100000) score += 20;
      }

      return { item: { ...item, distanceMeters: dist }, score };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (a.item.distanceMeters ?? Infinity) - (b.item.distanceMeters ?? Infinity);
  });

  const deduped: GeocodePlaceResult[] = [];
  for (const { item } of scored) {
    const normName = item.displayName.toLowerCase().replace(/\s+/g, ' ').trim();
    const isDup = deduped.some((existing) => {
      if (existing.displayName.toLowerCase().replace(/\s+/g, ' ').trim() === normName) {
        return true;
      }
      return haversineOsmMeters(existing.lat, existing.lng, item.lat, item.lng) < 80;
    });
    if (!isDup) deduped.push(item);
  }
  return deduped;
};

export const isInIndiaBounds = (lat: number, lng: number): boolean =>
  isValidWgs84(lat, lng) && lat >= 6.0 && lat <= 38.0 && lng >= 68.0 && lng <= 98.0;

export const searchPlacesNominatim = async (
  rawQuery: string,
  options?: { originLat?: number | null; originLng?: number | null; countryCode?: string | null }
): Promise<{ ok: true; results: GeocodePlaceResult[] } | { ok: false; error: string }> => {
  const trimmed = rawQuery.trim();
  const hasOrigin =
    typeof options?.originLat === 'number' &&
    typeof options?.originLng === 'number' &&
    isValidWgs84(options.originLat, options.originLng);
  const explicitIntl = isExplicitInternationalQuery(trimmed);
  const effectiveCountry =
    options?.countryCode?.trim().toLowerCase() ||
    (explicitIntl
      ? null
      : !hasOrigin || isInIndiaBounds(options!.originLat!, options!.originLng!)
        ? 'in'
        : null);

  const cacheKey = `${trimmed.toLowerCase()}|${effectiveCountry || 'global'}|${
    hasOrigin ? `${options!.originLat!.toFixed(2)},${options!.originLng!.toFixed(2)}` : 'none'
  }`;
  const cached = geocodeCache.get(cacheKey);
  if (cached && Date.now() - cached.storedAt < GEOCODE_CACHE_TTL_MS) {
    return { ok: true, results: cached.results };
  }

  const encoded = encodeURIComponent(trimmed);
  const countryParam = effectiveCountry ? `&countrycodes=${encodeURIComponent(effectiveCountry)}` : '';
  const photonBias = hasOrigin
    ? `&lat=${encodeURIComponent(String(options!.originLat!))}&lon=${encodeURIComponent(String(options!.originLng!))}`
    : '';
  const providers: Array<{
    url: string;
    headers?: Record<string, string>;
    parse: (payload: any) => GeocodePlaceResult[];
  }> = [
    {
      url: `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&addressdetails=1${countryParam}&q=${encoded}`,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'AbhayaSakhi/1.0 (+https://abhayasakhi.onrender.com)',
        'Accept-Language': 'en',
      },
      parse: (raw: any) =>
        (Array.isArray(raw) ? raw : [])
          .map((item) => {
            const lat = Number(item.lat);
            const lng = Number(item.lon);
            const addr = item.address || {};
            return {
              placeId: String(item.place_id),
              displayName: String(item.display_name || ''),
              lat,
              lng,
              type: String(item.type || item.class || 'place'),
              countryCode: addr.country_code ? String(addr.country_code).toUpperCase() : null,
              country: addr.country ? String(addr.country) : null,
              state: addr.state ? String(addr.state) : null,
              city: addr.city || addr.town || addr.village || addr.suburb ? String(addr.city || addr.town || addr.village || addr.suburb) : null,
              distanceMeters: hasOrigin && isValidWgs84(lat, lng)
                ? Math.round(haversineOsmMeters(options!.originLat!, options!.originLng!, lat, lng))
                : null,
            };
          })
          .filter((r) => isValidWgs84(r.lat, r.lng)),
    },
    {
      url: `https://photon.komoot.io/api/?limit=6${photonBias}&q=${encoded}`,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'AbhayaSakhi/1.0 (+https://abhayasakhi.onrender.com)',
      },
      parse: (payload: any) => parsePhotonGeocodeFeatures(payload?.features ?? []),
    },
    {
      url: `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?SingleLine=${encoded}&f=json&maxLocations=6&outFields=PlaceName,Place_addr,Type${effectiveCountry === 'in' ? '&sourceCountry=IND' : ''}`,
      headers: { Accept: 'application/json' },
      parse: (payload: any) => parseArcGisGeocodeCandidates(payload?.candidates ?? []),
    },
    {
      url: `https://geocoding-api.open-meteo.com/v1/search?name=${encoded}&count=6&language=en&format=json${effectiveCountry === 'in' ? '&countryCode=IN' : ''}`,
      headers: { Accept: 'application/json' },
      parse: (payload: any) =>
        (Array.isArray(payload?.results) ? payload.results : [])
          .map((item: any, idx: number) => ({
            placeId: `openmeteo-${item.id ?? idx}`,
            displayName: [item.name, item.admin1, item.country]
              .map((v) => (typeof v === 'string' ? v.trim() : ''))
              .filter(Boolean)
              .join(', '),
            lat: Number(item.latitude),
            lng: Number(item.longitude),
            type: String(item.feature_code || 'place'),
          }))
          .filter((r: GeocodePlaceResult) => Number.isFinite(r.lat) && Number.isFinite(r.lng)),
    },
  ];

  let results: GeocodePlaceResult[] | null = null;
  for (const provider of providers) {
    try {
      const upstream = await withTimeoutFetch(
        provider.url,
        { headers: provider.headers },
        6000
      );
      if (!upstream.ok) continue;
      const payload = await upstream.json();
      let parsed = provider.parse(payload);
      if (effectiveCountry === 'in') {
        parsed = parsed.filter(
          (r) =>
            r.countryCode?.toUpperCase() === 'IN' ||
            isInIndiaBounds(r.lat, r.lng) ||
            /\bindia\b/i.test(r.country || r.displayName)
        );
      }
      if (parsed.length > 0 || results === null) {
        results = parsed;
      }
      if (parsed.length > 0) {
        break;
      }
    } catch {
      // Try next geocoding provider
    }
  }

  if (results === null) {
    return {
      ok: false,
      error: 'Location search is temporarily busy. Try another query or pan the map manually.',
    };
  }

  if (results.length > 0) {
    results = rankAndDeduplicateGeocodeResults(results, trimmed, {
      originLat: options?.originLat ?? null,
      originLng: options?.originLng ?? null,
      preferIndia: effectiveCountry === 'in',
    });
  }

  setBoundedMap(geocodeCache, cacheKey, {
    results,
    storedAt: Date.now(),
  });

  return { ok: true, results };
};

/**
 * Fetch walking route suggestion via OSRM foot profile with single transient retry
 * and explicit non-guarantee safety disclosure.
 */
export const isValidWgs84 = (lat: number, lng: number): boolean =>
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  lat >= -90 &&
  lat <= 90 &&
  lng >= -180 &&
  lng <= 180;

export const computeRealisticDurationSeconds = (
  distanceMeters: number,
  mode: TravelMode,
  osrmDurationSeconds?: number
): number => {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) return 0;
  if (mode === 'WALKING') {
    // 4.8 km/h = 1.333 m/s realistic pedestrian speed (public OSRM demo /foot often returns driving speeds)
    return Math.max(60, Math.round(distanceMeters / 1.333));
  }
  if (mode === 'BIKE') {
    // 28 km/h = 7.78 m/s urban two-wheeler estimate
    return Math.max(60, Math.round(distanceMeters / 7.78));
  }
  // CAR: 24 km/h = 6.67 m/s urban estimate, or OSRM duration if realistic
  const urbanCar = Math.max(60, Math.round(distanceMeters / 6.67));
  if (osrmDurationSeconds && osrmDurationSeconds > distanceMeters / 22) {
    return Math.max(urbanCar, Math.round(osrmDurationSeconds));
  }
  return urbanCar;
};

export const lookupSafeExitWalkingRoute = async (params: {
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
  mode?: TravelMode;
}): Promise<
  | SafeExitRouteLookupResult
  | { ok: false; statusCode: 404 | 502; error: string }
> => {
  const mode: TravelMode = params.mode || 'WALKING';
  if (
    !isValidWgs84(params.fromLat, params.fromLng) ||
    !isValidWgs84(params.toLat, params.toLng)
  ) {
    return {
      ok: false,
      statusCode: 404,
      error: 'Invalid start or destination coordinates.',
    };
  }
  const osrmProfile = mode === 'WALKING' ? 'foot' : 'driving';
  const url = `https://router.project-osrm.org/route/v1/${osrmProfile}/${params.fromLng},${params.fromLat};${params.toLng},${params.toLat}?overview=full&geometries=geojson&steps=true`;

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

      const distanceMeters = Math.round(Number(route.distance) || 0);
      const durationSeconds = computeRealisticDurationSeconds(
        distanceMeters,
        mode,
        Number(route.duration) || 0
      );
      const steps: string[] = [];
      if (Array.isArray(route.legs)) {
        for (const leg of route.legs) {
          if (Array.isArray(leg?.steps)) {
            for (const s of leg.steps.slice(0, 20)) {
              const name = typeof s?.name === 'string' && s.name.trim() ? s.name.trim() : 'Unnamed road/path';
              const dist = Math.round(Number(s?.distance) || 0);
              if (dist > 0) steps.push(`${name} (${dist} m)`);
            }
          }
        }
      }

      return {
        ok: true,
        mode,
        provider: `OpenStreetMap OSRM (${mode === 'WALKING' ? 'Foot' : mode === 'BIKE' ? 'Two-wheeler' : 'Car'} Estimate)`,
        trafficStatus: 'UNAVAILABLE',
        trafficNotice: 'Live traffic unavailable — showing estimated travel time.',
        distanceMeters,
        durationSeconds,
        coordinates,
        steps,
        disclaimer:
          'Navigation route generated by OpenStreetMap OSRM. Live traffic is unavailable; ETA is an estimate for this travel mode.',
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

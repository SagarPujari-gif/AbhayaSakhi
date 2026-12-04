import type { OsmSafetyFacility, OsmSafetyFacilityKind } from '../types/auth';

export const ALL_FACILITY_KINDS: OsmSafetyFacilityKind[] = [
  'BUS_STOP',
  'POLICE',
  'HOSPITAL',
  'PHARMACY',
  'TOILET',
  'TRANSIT_RAIL',
  'PETROL',
  'PUBLIC_BUILDING',
];

export const calcFacilityDistanceMeters = (
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number => {
  const earthRadius = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadius * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

export const toggleFacilityCategorySelection = (
  current: OsmSafetyFacilityKind[],
  clicked: OsmSafetyFacilityKind
): OsmSafetyFacilityKind[] => {
  if (current.includes(clicked)) {
    return current.filter((k) => k !== clicked);
  }
  const next = [...current, clicked];
  // When every category has been selected explicitly, normalize back to 'All' ([])
  return next.length >= ALL_FACILITY_KINDS.length ? [] : next;
};

export const filterSafetyFacilities = (params: {
  facilities: OsmSafetyFacility[];
  selectedKinds: OsmSafetyFacilityKind[];
  radiusMeters: number;
  origin: { lat: number; lng: number };
  searchText?: string;
}): OsmSafetyFacility[] => {
  const kw = (params.searchText || '').trim().toLowerCase();
  const kindSet = params.selectedKinds.length > 0 ? new Set(params.selectedKinds) : null;

  return params.facilities
    .map((f) => ({
      ...f,
      distanceMeters: Math.round(
        calcFacilityDistanceMeters(params.origin.lat, params.origin.lng, f.lat, f.lng)
      ),
    }))
    .filter((f) => {
      if (kindSet && !kindSet.has(f.kind)) {
        return false;
      }
      if ((f.distanceMeters ?? 0) > params.radiusMeters) {
        return false;
      }
      if (kw) {
        const hay = `${f.name} ${f.address || ''} ${f.subType || ''} ${f.kind}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    })
    .sort((a, b) => (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0));
};

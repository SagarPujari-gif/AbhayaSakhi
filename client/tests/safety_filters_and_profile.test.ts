import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_FACILITY_KINDS,
  filterSafetyFacilities,
  toggleFacilityCategorySelection,
} from '../src/utils/safetyMapFilters';
import { formatRealtimeStatusLabel } from '../src/utils/emergencyStatus';
import type { OsmSafetyFacility } from '../src/types/auth';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));

const ORIGIN = { lat: 12.9716, lng: 77.5946 };

const SAMPLE_FACILITIES: OsmSafetyFacility[] = ALL_FACILITY_KINDS.map((kind, i) => ({
  id: `fac-${kind}`,
  kind,
  subType: kind.toLowerCase(),
  name: `${kind} Place ${i + 1}`,
  address: `MG Road Block ${i + 1}`,
  openingHours: null,
  operator: null,
  lat: 12.9716 + i * 0.002,
  lng: 77.5946,
  distanceMeters: 0,
  source: 'OpenStreetMap',
}));

describe('Client Safety Map Filters, Push Status Labels & User Surface Checks', () => {
  it('supports All, single category, multi-select toggle, distance filter, search, and reset cleanly', () => {
    assert.equal(ALL_FACILITY_KINDS.length, 8);

    // 'All' ([] selection) shows all 8 categories within 5 km
    const allFiltered = filterSafetyFacilities({
      facilities: SAMPLE_FACILITIES,
      selectedKinds: [],
      radiusMeters: 5000,
      origin: ORIGIN,
    });
    assert.equal(allFiltered.length, 8);

    // Every individual category returns strictly that category
    for (const kind of ALL_FACILITY_KINDS) {
      const single = filterSafetyFacilities({
        facilities: SAMPLE_FACILITIES,
        selectedKinds: [kind],
        radiusMeters: 5000,
        origin: ORIGIN,
      });
      assert.equal(single.length, 1);
      assert.equal(single[0]?.kind, kind);
    }

    // Multi-select BUS_STOP + POLICE works together and toggles cleanly
    let sel = toggleFacilityCategorySelection([], 'BUS_STOP');
    assert.deepEqual(sel, ['BUS_STOP']);
    sel = toggleFacilityCategorySelection(sel, 'POLICE');
    assert.deepEqual(sel, ['BUS_STOP', 'POLICE']);

    const multiFiltered = filterSafetyFacilities({
      facilities: SAMPLE_FACILITIES,
      selectedKinds: sel,
      radiusMeters: 5000,
      origin: ORIGIN,
    });
    assert.deepEqual(
      multiFiltered.map((x) => x.kind),
      ['BUS_STOP', 'POLICE']
    );

    // Selecting all 8 normalizes back to 'All' ([])
    let allToggled = [...ALL_FACILITY_KINDS.slice(0, 7)];
    allToggled = toggleFacilityCategorySelection(allToggled, ALL_FACILITY_KINDS[7]!);
    assert.deepEqual(allToggled, []);

    // Radius cap excludes facilities beyond 500m
    const tightRadius = filterSafetyFacilities({
      facilities: SAMPLE_FACILITIES,
      selectedKinds: [],
      radiusMeters: 500,
      origin: ORIGIN,
    });
    assert(tightRadius.every((x) => (x.distanceMeters ?? 0) <= 500));
    assert(tightRadius.length < 8);

    // Keyword filter matches place name/street
    const kwFiltered = filterSafetyFacilities({
      facilities: SAMPLE_FACILITIES,
      selectedKinds: [],
      radiusMeters: 5000,
      origin: ORIGIN,
      searchText: 'Hospital',
    });
    assert.equal(kwFiltered.length, 1);
    assert.equal(kwFiltered[0]?.kind, 'HOSPITAL');
  });

  it('distinguishes all Push/Realtime delivery states honestly and keeps backend setup out of user pages', () => {
    assert.match(formatRealtimeStatusLabel('QUEUED'), /Queued/i);
    assert.match(formatRealtimeStatusLabel('SENT_TO_PUSH_SERVICE'), /not proof/i);
    assert.match(
      formatRealtimeStatusLabel('SOCKET_DELIVERED_TO_CONNECTED_SESSION'),
      /connected session/i
    );
    assert.match(formatRealtimeStatusLabel('ACKNOWLEDGED'), /Acknowledged/i);
    assert.match(formatRealtimeStatusLabel('FAILED'), /Failed/i);
    assert.match(formatRealtimeStatusLabel('EXPIRED'), /Expired/i);
    assert.match(formatRealtimeStatusLabel('NOT_APPLICABLE'), /NOT_APPLICABLE/);

    for (const rel of [
      '../src/pages/ProfilePage.tsx',
      '../src/pages/EmergencySupportPage.tsx',
      '../src/pages/TrustedContactsPage.tsx',
      '../src/components/safety/PushNotificationCard.tsx',
    ]) {
      const content = fs.readFileSync(path.resolve(CURRENT_DIR, rel), 'utf8');
      assert.doesNotMatch(
        content,
        /backend\/\.env|Configure Twilio|Configure MSG91/i,
        `${rel} must not expose backend setup instructions to ordinary users`
      );
    }

    const lightboxCode = fs.readFileSync(
      path.resolve(CURRENT_DIR, '../src/components/ui/ProfilePhotoLightbox.tsx'),
      'utf8'
    );
    assert.match(lightboxCode, /Escape/);
    assert.match(lightboxCode, /Close photo preview/);
    assert.match(lightboxCode, /onError/);
  });
});

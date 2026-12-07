import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import safetyMapRoutes from '../src/routes/safetyMap.routes';
import {
  classifyHeatmapLevel,
  HEATMAP_DISCLAIMER,
  HEATMAP_MIN_THRESHOLD,
} from '../src/models/safetyMap.model';
import {
  computeRealisticDurationSeconds,
  isExplicitInternationalQuery,
  isInIndiaBounds,
  isValidWgs84,
  lookupSafeExitWalkingRoute,
  rankAndDeduplicateGeocodeResults,
} from '../src/services/osmSafety.service';

describe('Phase 7: Community Safety Heatmap & Privacy Thresholds', () => {
  it('enforces minimum aggregation threshold >= 2 and exact safety disclaimer', () => {
    assert.ok(HEATMAP_MIN_THRESHOLD >= 2);
    assert.ok(HEATMAP_DISCLAIMER.includes('not verified crime statistics'));
    assert.ok(HEATMAP_DISCLAIMER.includes('Absence of reports does not mean an area is safe'));
  });

  it('classifies heatmap intensity levels from LOW to HIGHEST', () => {
    assert.equal(classifyHeatmapLevel(2, 10).level, 'LOW');
    assert.equal(classifyHeatmapLevel(3, 10).level, 'MODERATE');
    assert.equal(classifyHeatmapLevel(6, 10).level, 'HIGH');
    assert.equal(classifyHeatmapLevel(9, 10).level, 'HIGHEST');
  });

  it('rejects invalid coordinates and invalid bbox on GET /api/safety-map/heatmap', async () => {
    const app = express();
    app.use('/api/safety-map', safetyMapRoutes);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}/api/safety-map/heatmap`;

      const badLat = await fetch(`${base}?lat=999&lng=77`);
      assert.equal(badLat.status, 400);
      const badLatJson = (await badLat.json()) as { status: string };
      assert.equal(badLatJson.status, 'error');

      const badBbox = await fetch(`${base}?bbox=10,20,5,30`);
      assert.equal(badBbox.status, 400);
      const badBboxJson = (await badBbox.json()) as { status: string };
      assert.equal(badBboxJson.status, 'error');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('validates WGS84 coordinates and rejects invalid route endpoints', async () => {
    assert.equal(isValidWgs84(12.9716, 77.5946), true);
    assert.equal(isValidWgs84(91, 77.5946), false);
    assert.equal(isValidWgs84(12.9716, 181), false);
    assert.equal(isValidWgs84(NaN, 77.5946), false);

    const invalidRoute = await lookupSafeExitWalkingRoute({
      fromLat: 999,
      fromLng: 77.5946,
      toLat: 12.98,
      toLng: 77.6,
    });
    assert.equal(invalidRoute.ok, false);
    if (!invalidRoute.ok) {
      assert.equal(invalidRoute.statusCode, 404);
    }
  });

  it('detects India bounds for Bengaluru GPS vs US coordinates', () => {
    assert.equal(isInIndiaBounds(12.9716, 77.5946), true);
    assert.equal(isInIndiaBounds(33.8583, -118.0648), false);
    assert.equal(isInIndiaBounds(99, 77.5946), false);
  });

  it('prioritizes India-first matches, deduplicates providers, and detects explicit international queries', () => {
    assert.equal(isExplicitInternationalQuery('Times Square, New York, USA'), true);
    assert.equal(isExplicitInternationalQuery('Reva Circle'), false);

    const ranked = rankAndDeduplicateGeocodeResults(
      [
        {
          placeId: 'us-1',
          displayName: 'Reva Cir, Cerritos, California, USA',
          lat: 33.8583,
          lng: -118.0648,
          type: 'residential',
          countryCode: 'US',
          country: 'United States',
        },
        {
          placeId: 'in-1',
          displayName: 'Reva Circle, Yelahanka, Bengaluru, Karnataka, India',
          lat: 13.1155,
          lng: 77.6346,
          type: 'bus_stop',
          countryCode: 'IN',
          country: 'India',
          city: 'Bengaluru',
          state: 'Karnataka',
        },
        {
          placeId: 'in-dup',
          displayName: 'Reva Circle, Yelahanka, Bengaluru, Karnataka, India',
          lat: 13.1156,
          lng: 77.6347,
          type: 'bus_stop',
          countryCode: 'IN',
          country: 'India',
        },
      ],
      'Reva Circle',
      { originLat: 12.9716, originLng: 77.5946, preferIndia: true }
    );

    assert.equal(ranked.length, 2);
    assert.equal(ranked[0].placeId, 'in-1');
    assert.equal(ranked[0].countryCode, 'IN');

    // "Reva Circle" must reject unrelated spelling-similar "Rewa, Madhya Pradesh"
    const rewaFiltered = rankAndDeduplicateGeocodeResults(
      [
        {
          placeId: 'rewa-1',
          displayName: 'Rewa, Madhya Pradesh, India',
          lat: 24.5362,
          lng: 81.3037,
          type: 'city',
          countryCode: 'IN',
          country: 'India',
        },
      ],
      'Reva Circle',
      { preferIndia: true }
    );
    assert.equal(rewaFiltered.length, 0);
  });

  it('computes realistic durations for 20.47 km WALKING, BIKE, and CAR modes', () => {
    const walkSec = computeRealisticDurationSeconds(20470, 'WALKING', 1380);
    assert.ok(walkSec >= 14000, `Expected >= 14000s (~4h) for 20.47 km walk, got ${walkSec}s`);

    const bikeSec = computeRealisticDurationSeconds(20470, 'BIKE', 1380);
    assert.ok(bikeSec >= 2400 && bikeSec < walkSec);

    const carSec = computeRealisticDurationSeconds(20470, 'CAR', 1380);
    assert.ok(carSec >= 2400 && carSec < walkSec);

    assert.equal(computeRealisticDurationSeconds(0, 'WALKING'), 0);
  });
});

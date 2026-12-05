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
  isInIndiaBounds,
  isValidWgs84,
  lookupSafeExitWalkingRoute,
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
});

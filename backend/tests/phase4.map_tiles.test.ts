import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createApp } from '../src/app';
import {
  buildTileProviders,
  createTileBatchState,
  DEFAULT_FALLBACK_TILE_URL,
  DEFAULT_PRIMARY_TILE_URL,
  DEFAULT_TILE_REFERRER_POLICY,
  finishTileLoadBatch,
  recordTileError,
  recordTileLoadSuccess,
  TILE_FAILURE_SWITCH_THRESHOLD,
} from '../../client/src/utils/tileProviders';

describe('Phase 4: Map Tile Referrer-Policy, Provider Compliance & Fallback Resilience', () => {
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    const app = createApp({
      nodeEnv: 'production',
      corsOrigin: 'https://abhayasakhi.onrender.com',
      appBaseUrl: 'https://abhayasakhi.onrender.com',
    });
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    assert(address && typeof address === 'object');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('emits Referrer-Policy: strict-origin-when-cross-origin and CSP allowing OSM tile hosts', async () => {
    const res = await fetch(`${baseUrl}/safety-map`);
    await res.text();

    assert.equal(res.status, 200);
    assert.equal(
      res.headers.get('referrer-policy'),
      'strict-origin-when-cross-origin',
      'Must never emit no-referrer which causes tile.openstreetmap.org to return 403 Access Blocked PNG tiles'
    );

    const csp = res.headers.get('content-security-policy') ?? '';
    assert(csp.includes('https://tile.openstreetmap.org'));
    assert(csp.includes('https://*.tile.openstreetmap.org'));
    assert(csp.includes('https://*.tile.openstreetmap.fr'));
  });

  it('declares meta referrer policy in client/index.html as strict-origin-when-cross-origin', () => {
    const htmlPath = path.resolve(__dirname, '../../client/index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    assert.match(
      html,
      /<meta\s+name=["']referrer["']\s+content=["']strict-origin-when-cross-origin["']\s*\/?>/i
    );
  });

  it('configures free, key-free OSM primary and HOT fallback providers with required attribution', () => {
    const providers = buildTileProviders();

    assert.equal(providers.primary.url, DEFAULT_PRIMARY_TILE_URL);
    assert.equal(providers.fallback.url, DEFAULT_FALLBACK_TILE_URL);
    assert.equal(providers.primary.referrerPolicy, DEFAULT_TILE_REFERRER_POLICY);
    assert.equal(providers.fallback.referrerPolicy, DEFAULT_TILE_REFERRER_POLICY);

    // Must never fall back to watermarked unauthenticated CARTO tiles or Google unofficial tiles
    assert.doesNotMatch(providers.primary.url, /cartocdn|googleapis|mt\d\.google/i);
    assert.doesNotMatch(providers.fallback.url, /cartocdn|googleapis|mt\d\.google/i);

    assert.match(providers.primary.attribution, /openstreetmap\.org\/copyright/i);
    assert.match(providers.fallback.attribution, /hotosm\.org/i);
    assert.deepEqual(providers.fallback.subdomains, ['a', 'b', 'c']);
    assert.equal(providers.primary.maxZoom, 19);

    const custom = buildTileProviders({
      VITE_MAP_TILE_URL: 'https://tile.example.org/{s}/{z}/{x}/{y}.png',
      VITE_MAP_TILE_MAX_ZOOM: '18',
    });
    assert.equal(custom.primary.url, 'https://tile.example.org/{s}/{z}/{x}/{y}.png');
    assert.deepEqual(custom.primary.subdomains, ['a', 'b', 'c']);
    assert.equal(custom.primary.maxZoom, 18);
  });

  it('automatically switches from failing primary layer to fallback and preserves notices until real tiles load', () => {
    let state = createTileBatchState('primary');
    assert.equal(state.activeStyle, 'primary');
    assert.equal(state.notice, null);

    // First tile error stays on primary (avoids flapping on single transient failure)
    let transition = recordTileError(state);
    state = transition.nextState;
    assert.equal(transition.switchToStyle, null);
    assert.equal(state.errorCount, 1);

    // Reaching threshold switches cleanly to fallback provider
    assert.equal(TILE_FAILURE_SWITCH_THRESHOLD, 2);
    transition = recordTileError(state);
    assert.equal(transition.switchToStyle, 'fallback');
    assert.equal(transition.nextState.activeStyle, 'fallback');
    assert.match(transition.nextState.notice ?? '', /backup OSM Humanitarian/i);

    // Fallback recovers cleanly when actual tile images load
    let fallbackState = transition.nextState;
    fallbackState = recordTileLoadSuccess(fallbackState);
    assert.equal(fallbackState.successCount, 1);
    assert.equal(fallbackState.notice, null);
    fallbackState = finishTileLoadBatch(fallbackState);
    assert.equal(fallbackState.notice, null);

    // If fallback ALSO fails all tiles, Leaflet 'load' event must NOT erase the error banner
    let degradedFallback = createTileBatchState('fallback');
    for (let i = 0; i < TILE_FAILURE_SWITCH_THRESHOLD; i += 1) {
      const step = recordTileError(degradedFallback);
      degradedFallback = step.nextState;
      if (i === TILE_FAILURE_SWITCH_THRESHOLD - 1) {
        assert.equal(step.switchToStyle, null);
        assert.equal(step.stopLoadingSpinner, true);
      }
    }
    assert.match(degradedFallback.notice ?? '', /both OpenStreetMap providers/i);
    const afterLoadEvent = finishTileLoadBatch(degradedFallback);
    assert.match(afterLoadEvent.notice ?? '', /both OpenStreetMap providers/i);
  });

  it('verifies AbhayaMap forwards referrerPolicy and wires resilient tileload/tileerror handlers', () => {
    const abhayaMapPath = path.resolve(__dirname, '../../client/src/components/map/AbhayaMap.tsx');
    const source = fs.readFileSync(abhayaMapPath, 'utf8');

    assert.match(source, /referrerPolicy:\s*cfg\.referrerPolicy/);
    assert.match(source, /layer\.on\('tileload'/);
    assert.match(source, /layer\.on\('tileerror'/);
    assert.match(source, /recordTileError/);
    assert.match(source, /finishTileLoadBatch/);
    assert.match(source, />\s*Retry\s*</);
  });
});

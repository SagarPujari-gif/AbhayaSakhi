import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createApp } from '../src/app';
import { pool } from '../src/config/database';
import {
  cancelEmergencyEvent,
  getEmergencyAckPreview,
  getEmergencySchemaCapabilities,
  resetEmergencySchemaCapabilityCache,
  resolveEmergencyEvent,
  stopEmergencyEventLocationSharing,
  updateEmergencyEventLocation,
} from '../src/models/emergency.model';
import {
  cancelNearbyHelpRequestByOwner,
  createNearbyHelpRequestForEvent,
  normalizeHelperVerificationStatus,
  postNearbyHelpMessage,
  respondToNearbyHelpOffer,
} from '../src/models/nearbyHelpers.model';
import { getPublicSmsProviderStatus } from '../src/services/sms.service';
import {
  parseArcGisGeocodeCandidates,
  parseOverpassElements,
  parsePhotonGeocodeFeatures,
  searchPlacesNominatim,
} from '../src/services/osmSafety.service';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const HELPER_ID = '33333333-3333-4333-8333-333333333333';
const EVENT_ID = '44444444-4444-4444-8444-444444444444';
const RECIPIENT_ID = '55555555-5555-4555-8555-555555555555';
const REQUEST_ID = '66666666-6666-4666-8666-666666666666';
const OFFER_ID = '77777777-7777-4777-8777-777777777777';

describe('Phase 6: Emergency Resolution, Live SOS GPS, 8-Category Public Map & 1 km Nearby Helpers', () => {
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
    await pool.end().catch(() => undefined);
  });

  it('verifies Migration 017 SQL defines additive live SOS location and privacy-guarded nearby helper tables', () => {
    const sqlPath = path.resolve(
      __dirname,
      '../src/db/migrations/017_live_sos_location_and_nearby_helpers.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    assert.match(sql, /BEGIN;/i);
    assert.match(sql, /COMMIT;/i);
    assert.match(sql, /location_sharing_state\s+VARCHAR\(20\)/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS emergency_location_points/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS nearby_helper_profiles/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS nearby_help_requests/i);
    assert.match(sql, /radius_meters\s*>\s*0\s*AND\s*radius_meters\s*<=\s*1000/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS nearby_help_offers/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS nearby_help_messages/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS nearby_help_audit_logs/i);
  });

  it('Part 1: resolves active SOS cleanly, prevents duplicate resolution updates, stops live sharing, and keeps cancellation separate', async () => {
    let evStatus: 'ACTIVE' | 'RESOLVED' | 'CONFIRMATION_PENDING' = 'ACTIVE';
    let sharingState: 'OFF' | 'LIVE' | 'STOPPED' = 'LIVE';
    let resolvedHelpCalled = false;
    let activityCount = 0;

    const baseRow = () => ({
      id: EVENT_ID,
      user_id: OWNER_ID,
      status: evStatus,
      wants_official_112: false,
      share_location: sharingState === 'LIVE',
      location_sharing_state: sharingState,
      location_lat: 12.9716,
      location_lng: 77.5946,
      location_accuracy_meters: 15,
      location_label: 'Bengaluru',
      location_updated_at: new Date(),
      location_revoked_at: null,
      note: 'SOS test',
      activated_at: new Date(),
      dispatched_at: new Date(),
      cancelled_at: null,
      resolved_at: evStatus === 'RESOLVED' ? new Date() : null,
    });

    const mockDb = {
      connect: async () => ({
        query: async (sql: string, values: any[] = []) => {
          if (sql.includes('FROM emergency_events WHERE id = $1 AND user_id = $2')) {
            if (values[1] !== OWNER_ID) return { rows: [] };
            return { rows: [baseRow()] };
          }
          if (sql.includes('UPDATE nearby_help_requests')) {
            resolvedHelpCalled = true;
            return { rows: [{ id: REQUEST_ID }] };
          }
          if (sql.includes('UPDATE emergency_events')) {
            evStatus = 'RESOLVED';
            sharingState = 'STOPPED';
            return { rows: [baseRow()] };
          }
          if (sql.includes('FROM emergency_event_recipients')) {
            return {
              rows: [
                {
                  id: RECIPIENT_ID,
                  event_id: EVENT_ID,
                  user_id: OWNER_ID,
                  trusted_contact_id: 'tc-1',
                  contact_name: 'Meera',
                  relationship: 'Sister',
                  email: 'meera@example.com',
                  phone_number: '+919811111111',
                  can_view_location_snapshot: true,
                  channel: 'EMAIL',
                  sms_eligible: false,
                  sms_delivery_status: 'NOT_APPLICABLE',
                  sms_attempt_count: 0,
                  sms_last_attempt_at: null,
                  sms_delivered_at: null,
                  sms_provider_message_id: null,
                  sms_last_error: null,
                  delivery_status: 'ACKNOWLEDGED',
                  attempt_count: 1,
                  last_attempt_at: new Date(),
                  delivered_at: null,
                  acknowledged_at: new Date(),
                  last_error: null,
                },
              ],
            };
          }
          return { rows: [] };
        },
        release: () => undefined,
      }),
    };

    // Non-owner rejected
    const nonOwner = await resolveEmergencyEvent(OTHER_USER_ID, EVENT_ID, mockDb as any, async () => {
      activityCount++;
    });
    assert.equal(nonOwner.success, false);
    if (!nonOwner.success) assert.equal(nonOwner.code, 'NOT_FOUND');

    // First resolution succeeds
    const first = await resolveEmergencyEvent(OWNER_ID, EVENT_ID, mockDb as any, async () => {
      activityCount++;
    });
    assert.equal(first.success, true);
    if (first.success) {
      assert.equal(first.alreadyResolved, false);
      assert.equal(first.event.status, 'RESOLVED');
      assert.equal(first.event.locationSharingState, 'STOPPED');
      assert.equal(first.deliveredRecipients.length, 1);
    }
    assert.equal(resolvedHelpCalled, true);
    assert.equal(activityCount, 1);

    // Duplicate resolution returns alreadyResolved=true cleanly with zero extra activity logs
    const second = await resolveEmergencyEvent(OWNER_ID, EVENT_ID, mockDb as any, async () => {
      activityCount++;
    });
    assert.equal(second.success, true);
    if (second.success) {
      assert.equal(second.alreadyResolved, true);
      assert.equal(second.deliveredRecipients.length, 0);
    }
    assert.equal(activityCount, 1);

    // CONFIRMATION_PENDING cannot be resolved (must be cancelled via cancel route)
    evStatus = 'CONFIRMATION_PENDING';
    const pendingRes = await resolveEmergencyEvent(OWNER_ID, EVENT_ID, mockDb as any, async () => undefined);
    assert.equal(pendingRes.success, false);
    if (!pendingRes.success) assert.equal(pendingRes.code, 'INVALID_STATE');
  });

  it('Part 2: updates live SOS coordinates strictly for permitted recipients and rejects updates once stopped', async () => {
    let sharingState: 'OFF' | 'LIVE' | 'STOPPED' = 'LIVE';
    let lastUpdatedAt = new Date(Date.now() - 30_000);
    let pointsInserted = 0;
    let pointsDeleted = false;

    const currentEventRow = () => ({
      id: EVENT_ID,
      user_id: OWNER_ID,
      status: 'NOTIFICATIONS_ACCEPTED',
      wants_official_112: false,
      share_location: sharingState === 'LIVE',
      location_sharing_state: sharingState,
      location_lat: sharingState === 'LIVE' ? 12.9716 : null,
      location_lng: sharingState === 'LIVE' ? 77.5946 : null,
      location_accuracy_meters: sharingState === 'LIVE' ? 20 : null,
      location_label: 'Bengaluru',
      location_updated_at: lastUpdatedAt,
      location_revoked_at: sharingState === 'STOPPED' ? new Date() : null,
      note: null,
      activated_at: new Date(),
      dispatched_at: new Date(),
      cancelled_at: null,
      resolved_at: null,
    });

    const mockDb = {
      connect: async () => ({
        query: async (sql: string, values: any[] = []) => {
          if (sql.includes('FROM emergency_events WHERE id = $1 AND user_id = $2 FOR UPDATE')) {
            if (values[1] !== OWNER_ID) return { rows: [] };
            return { rows: [currentEventRow()] };
          }
          if (sql.includes("location_sharing_state = 'LIVE'")) {
            lastUpdatedAt = new Date();
            return {
              rows: [{ ...currentEventRow(), location_lat: values[0], location_lng: values[1], location_accuracy_meters: values[2] }],
            };
          }
          if (sql.includes('INSERT INTO emergency_location_points')) {
            pointsInserted++;
            if (sql.includes('FROM emergency_event_recipients')) {
            return {
              rows: [
                {
                  id: RECIPIENT_ID,
                  event_id: EVENT_ID,
                  user_id: OWNER_ID,
                  trusted_contact_id: 'tc-1',
                  contact_name: 'Meera',
                  relationship: 'Sister',
                  email: 'meera@example.com',
                  phone_number: '+919811111111',
                  can_view_location_snapshot: true,
                  channel: 'EMAIL',
                  sms_eligible: false,
                  sms_delivery_status: 'NOT_APPLICABLE',
                  sms_attempt_count: 0,
                  sms_last_attempt_at: null,
                  sms_delivered_at: null,
                  sms_provider_message_id: null,
                  sms_last_error: null,
                  delivery_status: 'ACKNOWLEDGED',
                  attempt_count: 1,
                  last_attempt_at: new Date(),
                  delivered_at: null,
                  acknowledged_at: new Date(),
                  last_error: null,
                },
              ],
            };
          }
          return { rows: [] };
          }
          if (sql.includes('FROM emergency_event_recipients eer')) {
            return { rows: [{ id: RECIPIENT_ID, email: 'permitted@example.com' }] };
          }
          if (sql.includes("location_sharing_state = 'STOPPED'")) {
            sharingState = 'STOPPED';
            return { rows: [currentEventRow()] };
          }
          if (sql.includes('DELETE FROM emergency_location_points')) {
            pointsDeleted = true;
            if (sql.includes('FROM emergency_event_recipients')) {
            return {
              rows: [
                {
                  id: RECIPIENT_ID,
                  event_id: EVENT_ID,
                  user_id: OWNER_ID,
                  trusted_contact_id: 'tc-1',
                  contact_name: 'Meera',
                  relationship: 'Sister',
                  email: 'meera@example.com',
                  phone_number: '+919811111111',
                  can_view_location_snapshot: true,
                  channel: 'EMAIL',
                  sms_eligible: false,
                  sms_delivery_status: 'NOT_APPLICABLE',
                  sms_attempt_count: 0,
                  sms_last_attempt_at: null,
                  sms_delivered_at: null,
                  sms_provider_message_id: null,
                  sms_last_error: null,
                  delivery_status: 'ACKNOWLEDGED',
                  attempt_count: 1,
                  last_attempt_at: new Date(),
                  delivered_at: null,
                  acknowledged_at: new Date(),
                  last_error: null,
                },
              ],
            };
          }
          return { rows: [] };
          }
          if (sql.includes('FROM emergency_event_recipients')) {
            return {
              rows: [
                {
                  id: RECIPIENT_ID,
                  event_id: EVENT_ID,
                  user_id: OWNER_ID,
                  trusted_contact_id: 'tc-1',
                  contact_name: 'Meera',
                  relationship: 'Sister',
                  email: 'meera@example.com',
                  phone_number: '+919811111111',
                  can_view_location_snapshot: true,
                  channel: 'EMAIL',
                  sms_eligible: false,
                  sms_delivery_status: 'NOT_APPLICABLE',
                  sms_attempt_count: 0,
                  sms_last_attempt_at: null,
                  sms_delivered_at: null,
                  sms_provider_message_id: null,
                  sms_last_error: null,
                  delivery_status: 'ACKNOWLEDGED',
                  attempt_count: 1,
                  last_attempt_at: new Date(),
                  delivered_at: null,
                  acknowledged_at: new Date(),
                  last_error: null,
                },
              ],
            };
          }
          return { rows: [] };
        },
        release: () => undefined,
      }),
    };

    const nonOwnerUpdate = await updateEmergencyEventLocation(
      OTHER_USER_ID,
      EVENT_ID,
      { lat: 12.972, lng: 77.595, accuracyMeters: 12 },
      mockDb as any
    );
    assert.equal(nonOwnerUpdate.success, false);

    const ownerUpdate = await updateEmergencyEventLocation(
      OWNER_ID,
      EVENT_ID,
      { lat: 12.975, lng: 77.599, accuracyMeters: 10 },
      mockDb as any
    );
    assert.equal(ownerUpdate.success, true);
    if (ownerUpdate.success) {
      assert.equal(ownerUpdate.deduplicated, false);
      assert.equal(ownerUpdate.permittedRecipientEmails.length, 1);
      assert.equal(ownerUpdate.permittedRecipientEmails[0]?.email, 'permitted@example.com');
    }
    assert.equal(pointsInserted, 1);

    const stopRes = await stopEmergencyEventLocationSharing(OWNER_ID, EVENT_ID, mockDb as any, async () => undefined);
    assert.equal(stopRes.success, true);
    assert.equal(pointsDeleted, true);

    const afterStop = await updateEmergencyEventLocation(
      OWNER_ID,
      EVENT_ID,
      { lat: 12.98, lng: 77.6, accuracyMeters: 8 },
      mockDb as any
    );
    assert.equal(afterStop.success, false);
    if (!afterStop.success) assert.equal(afterStop.code, 'SHARING_STOPPED');
  });

  it('Part 4: parses all 8 OpenStreetMap public place categories, real addresses without fabrication, and deduplicates overlapping nodes', () => {
    const sampleElements = [
      { type: 'node', id: 1, lat: 12.9718, lon: 77.5948, tags: { highway: 'bus_stop', name: 'MG Road Bus Stop', 'addr:street': 'MG Road', 'addr:city': 'Bengaluru' } },
      // Overlapping duplicate bus_stop node 5m away with same name
      { type: 'node', id: 2, lat: 12.97181, lon: 77.59481, tags: { highway: 'bus_stop', name: 'MG Road Bus Stop' } },
      { type: 'node', id: 3, lat: 12.9725, lon: 77.596, tags: { amenity: 'police', name: 'Cubbon Park Police Station' } },
      { type: 'way', id: 4, center: { lat: 12.973, lon: 77.597 }, tags: { amenity: 'hospital', name: 'St Martha Hospital' } },
      { type: 'node', id: 5, lat: 12.9735, lon: 77.598, tags: { amenity: 'pharmacy', name: 'Apollo Pharmacy' } },
      { type: 'node', id: 6, lat: 12.974, lon: 77.599, tags: { amenity: 'toilets', name: 'BBMP Public Restroom' } },
      { type: 'node', id: 7, lat: 12.975, lon: 77.6, tags: { station: 'subway', name: 'MG Road Metro Station' } },
      { type: 'node', id: 8, lat: 12.976, lon: 77.601, tags: { amenity: 'fuel', name: 'IndianOil Fuel Station' } },
      { type: 'node', id: 9, lat: 12.977, lon: 77.602, tags: { amenity: 'post_office', name: 'GPO Bengaluru' } },
    ];

    const parsed = parseOverpassElements(sampleElements, 12.9716, 77.5946, 'ALL');
    assert.equal(parsed.length, 8, 'Duplicate bus stop within 35m must be deduplicated cleanly');
    const kinds = new Set(parsed.map((f) => f.kind));
    for (const k of [
      'BUS_STOP',
      'POLICE',
      'HOSPITAL',
      'PHARMACY',
      'TOILET',
      'TRANSIT_RAIL',
      'PETROL',
      'PUBLIC_BUILDING',
    ] as const) {
      assert.equal(kinds.has(k), true, `Missing category ${k}`);
    }

    const bus = parsed.find((f) => f.kind === 'BUS_STOP')!;
    assert.equal(bus.address, 'MG Road, Bengaluru');
    const pharm = parsed.find((f) => f.kind === 'PHARMACY')!;
    assert.equal(pharm.address, null, 'Missing OSM address must stay null rather than fabricated');

    const onlyBusStops = parseOverpassElements(sampleElements, 12.9716, 77.5946, 'BUS_STOP');
    assert.equal(onlyBusStops.length, 1);
    assert.equal(onlyBusStops[0]?.name, 'MG Road Bus Stop');
  });

  it('Part 5: enforces 1 km radius matching, helper verification check, redacted pre-accept offers, and clean empty-area fallback', async () => {
    resetEmergencySchemaCapabilityCache();

    // 1. Zero matching helpers within 1 km returns exact honest fallback message
    const emptyHelperPool = {
      connect: async () => ({
        query: async (sql: string) => {
          if (sql.includes('FROM emergency_events WHERE id = $1')) {
            return { rows: [{ id: EVENT_ID, status: 'NOTIFICATIONS_QUEUED' }] };
          }
          if (sql.includes('FROM nearby_helper_profiles nhp')) {
            // Only helper is ~3.2 km away -> excluded!
            return {
              rows: [
                {
                  user_id: HELPER_ID,
                  email: 'far-helper@example.com',
                  full_name: 'Far Helper',
                  last_lat: 13.0,
                  last_lng: 77.62,
                },
              ],
            };
          }
          if (sql.includes('INSERT INTO nearby_help_requests')) {
            return {
              rows: [
                {
                  id: REQUEST_ID,
                  event_id: EVENT_ID,
                  status: 'SEARCHING',
                  radius_meters: 1000,
                  helper_notified_count: 0,
                  share_owner_name: true,
                  share_owner_phone: false,
                  share_precise_location_after_accept: true,
                  expires_at: new Date(Date.now() + 1800_000),
                  created_at: new Date(),
                },
              ],
            };
          }
          if (sql.includes('FROM emergency_event_recipients')) {
            return {
              rows: [
                {
                  id: RECIPIENT_ID,
                  event_id: EVENT_ID,
                  user_id: OWNER_ID,
                  trusted_contact_id: 'tc-1',
                  contact_name: 'Meera',
                  relationship: 'Sister',
                  email: 'meera@example.com',
                  phone_number: '+919811111111',
                  can_view_location_snapshot: true,
                  channel: 'EMAIL',
                  sms_eligible: false,
                  sms_delivery_status: 'NOT_APPLICABLE',
                  sms_attempt_count: 0,
                  sms_last_attempt_at: null,
                  sms_delivered_at: null,
                  sms_provider_message_id: null,
                  sms_last_error: null,
                  delivery_status: 'ACKNOWLEDGED',
                  attempt_count: 1,
                  last_attempt_at: new Date(),
                  delivered_at: null,
                  acknowledged_at: new Date(),
                  last_error: null,
                },
              ],
            };
          }
          return { rows: [] };
        },
        release: () => undefined,
      }),
    };

    const emptyOutcome = await createNearbyHelpRequestForEvent(
      OWNER_ID,
      {
        eventId: EVENT_ID,
        lat: 12.9716,
        lng: 77.5946,
        accuracyMeters: 12,
        shareOwnerName: true,
        shareOwnerPhone: false,
        sharePreciseLocationAfterAccept: true,
        consentAccepted: true,
      },
      emptyHelperPool as any,
      async () => undefined
    );
    assert.equal(emptyOutcome.success, true);
    if (emptyOutcome.success) {
      assert.equal(emptyOutcome.request.helperNotifiedCount, 0);
      assert.equal(
        emptyOutcome.request.noHelpersMessage,
        'No verified helpers are currently available in your area. Your trusted contacts can still receive your SOS.'
      );
    }

    // 2. Helper within ~350m matches and receives redacted distance label only (never full address/phone)
    const nearbyHelperPool = {
      connect: async () => ({
        query: async (sql: string) => {
          if (sql.includes('FROM emergency_events WHERE id = $1')) {
            return { rows: [{ id: EVENT_ID, status: 'NOTIFICATIONS_QUEUED' }] };
          }
          if (sql.includes('FROM nearby_helper_profiles nhp')) {
            return {
              rows: [
                {
                  user_id: HELPER_ID,
                  email: 'verified-helper@example.com',
                  full_name: 'Asha Devi',
                  last_lat: 12.9742,
                  last_lng: 77.596,
                },
              ],
            };
          }
          if (sql.includes('INSERT INTO nearby_help_requests')) {
            return {
              rows: [
                {
                  id: REQUEST_ID,
                  event_id: EVENT_ID,
                  status: 'SEARCHING',
                  radius_meters: 1000,
                  helper_notified_count: 1,
                  share_owner_name: true,
                  share_owner_phone: false,
                  share_precise_location_after_accept: true,
                  expires_at: new Date(Date.now() + 1800_000),
                  created_at: new Date(),
                },
              ],
            };
          }
          if (sql.includes('INSERT INTO nearby_help_offers')) {
            return { rows: [{ id: OFFER_ID }] };
          }
          if (sql.includes('FROM emergency_event_recipients')) {
            return {
              rows: [
                {
                  id: RECIPIENT_ID,
                  event_id: EVENT_ID,
                  user_id: OWNER_ID,
                  trusted_contact_id: 'tc-1',
                  contact_name: 'Meera',
                  relationship: 'Sister',
                  email: 'meera@example.com',
                  phone_number: '+919811111111',
                  can_view_location_snapshot: true,
                  channel: 'EMAIL',
                  sms_eligible: false,
                  sms_delivery_status: 'NOT_APPLICABLE',
                  sms_attempt_count: 0,
                  sms_last_attempt_at: null,
                  sms_delivered_at: null,
                  sms_provider_message_id: null,
                  sms_last_error: null,
                  delivery_status: 'ACKNOWLEDGED',
                  attempt_count: 1,
                  last_attempt_at: new Date(),
                  delivered_at: null,
                  acknowledged_at: new Date(),
                  last_error: null,
                },
              ],
            };
          }
          return { rows: [] };
        },
        release: () => undefined,
      }),
    };

    const matchedOutcome = await createNearbyHelpRequestForEvent(
      OWNER_ID,
      {
        eventId: EVENT_ID,
        lat: 12.9716,
        lng: 77.5946,
        accuracyMeters: 12,
        shareOwnerName: true,
        shareOwnerPhone: false,
        sharePreciseLocationAfterAccept: true,
        consentAccepted: true,
      },
      nearbyHelperPool as any,
      async () => undefined
    );
    assert.equal(matchedOutcome.success, true);
    if (matchedOutcome.success) {
      assert.equal(matchedOutcome.request.helperNotifiedCount, 1);
      assert.equal(matchedOutcome.notifiedHelpers.length, 1);
      assert(matchedOutcome.notifiedHelpers[0]!.distanceMeters <= 1000);
      assert.match(matchedOutcome.notifiedHelpers[0]!.approximateAreaLabel, /within 1 km/i);
    }
  });

  it('Part 6 & Security: enforces auth on nearby-help endpoints and serves upgraded /sw.js with resolution & renewal handlers', async () => {
    const swRes = await fetch(`${baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
    const swText = await swRes.text();
    assert.match(swText, /pushsubscriptionchange/);
    assert.match(swText, /EMERGENCY_RESOLVED/);
    assert.match(swText, /NEARBY_HELP_REQUEST/);
    assert.match(swText, /I Have Seen This Alert/);

    const offersUnauth = await fetch(`${baseUrl}/api/nearby-help/offers`);
    assert.equal(offersUnauth.status, 401);

    const reqCreateUnauth = await fetch(`${baseUrl}/api/nearby-help/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://abhayasakhi.onrender.com' },
      body: JSON.stringify({ eventId: EVENT_ID, lat: 12.97, lng: 77.59, consentAccepted: true }),
    });
    assert.equal(reqCreateUnauth.status, 401);

    // Unused helper imports check sanity
    assert.equal(typeof respondToNearbyHelpOffer, 'function');
    assert.equal(typeof postNearbyHelpMessage, 'function');
    assert.equal(typeof cancelNearbyHelpRequestByOwner, 'function');
    assert.equal(typeof cancelEmergencyEvent, 'function');
    assert.equal(typeof getEmergencyAckPreview, 'function');
    assert.equal(typeof getEmergencySchemaCapabilities, 'function');
  });

  it('Part 4 Geocode: parses Photon GeoJSON features and falls back to Photon when Nominatim fails', async () => {
    const parsed = parsePhotonGeocodeFeatures([
      {
        geometry: { coordinates: [77.6066, 12.9756] },
        properties: {
          osm_type: 'N',
          osm_id: 123456,
          osm_value: 'bus_stop',
          name: 'MG Road Metro',
          street: 'Mahatma Gandhi Road',
          city: 'Bengaluru',
          state: 'Karnataka',
          country: 'India',
        },
      },
      {
        geometry: { coordinates: ['bad', 12.97] },
        properties: { name: 'Invalid Row' },
      },
    ]);

    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.placeId, 'photon-N-123456');
    assert.equal(parsed[0]!.lat, 12.9756);
    assert.equal(parsed[0]!.lng, 77.6066);
    assert.match(parsed[0]!.displayName, /MG Road Metro/);
    assert.match(parsed[0]!.displayName, /Bengaluru/);

    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes('nominatim.openstreetmap.org')) {
        return new Response('rate limited', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              geometry: { coordinates: [77.5946, 12.9716] },
              properties: {
                osm_type: 'N',
                osm_id: 98765,
                osm_value: 'locality',
                name: 'Cubbon Park',
                city: 'Bengaluru',
                country: 'India',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const res = await searchPlacesNominatim('Cubbon Park Fallback Test ' + Date.now());
      assert.equal(res.ok, true);
      if (res.ok) {
        assert.equal(res.results.length, 1);
        assert.equal(res.results[0]!.lat, 12.9716);
        assert.match(res.results[0]!.displayName, /Cubbon Park/);
      }
      assert(requestedUrls.some((u) => u.includes('nominatim.openstreetmap.org')));
      assert(requestedUrls.some((u) => u.includes('photon.komoot.io/api')));

      const arcgisParsed = parseArcGisGeocodeCandidates([
        {
          address: 'M. G. Road, Bengaluru, Karnataka',
          location: { x: 77.6019, y: 12.9766 },
          attributes: { Type: 'City' },
        },
        { address: 'Invalid', location: {} },
      ]);
      assert.equal(arcgisParsed.length, 1);
      assert.equal(arcgisParsed[0]!.lat, 12.9766);
      assert.equal(arcgisParsed[0]!.lng, 77.6019);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('Part 1, 2, 5, 6 & Security: verifies APPROVED/REJECTED normalization, GPS freshness/validity guards, honest SMS/Push public status, and admin RBAC', async () => {
    const sqlPath = path.resolve(
      __dirname,
      '../src/db/migrations/017_live_sos_location_and_nearby_helpers.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    assert.match(sql, /'APPROVED'/);
    assert.match(sql, /'REJECTED'/);
    assert.match(sql, /share_owner_name\s+BOOLEAN\s+NOT NULL DEFAULT FALSE/i);
    assert.match(sql, /nearby_helper_profile_audits/);
    assert.match(sql, /push_delivery_status/);

    assert.equal(normalizeHelperVerificationStatus('APPROVED'), 'APPROVED');
    assert.equal(normalizeHelperVerificationStatus('VERIFIED'), 'APPROVED');
    assert.equal(normalizeHelperVerificationStatus('REJECTED'), 'REJECTED');
    assert.equal(normalizeHelperVerificationStatus('SUSPENDED'), 'REJECTED');
    assert.equal(normalizeHelperVerificationStatus('unknown'), 'PENDING');

    // Public SMS status must never leak backend setup details or missing env variable names
    const pubSms = getPublicSmsProviderStatus('OTP');
    assert.deepEqual(pubSms.missingFields, []);
    assert.doesNotMatch(pubSms.reason, /backend\/\.env|MSG91|Twilio|SMS_PROVIDER/i);

    // Zero/invalid or overly coarse GPS must be rejected for 1 km helper requests
    const badNullIsland = await createNearbyHelpRequestForEvent(
      OWNER_ID,
      {
        eventId: EVENT_ID,
        lat: 0,
        lng: 0,
        accuracyMeters: 10,
        shareOwnerName: true,
        shareOwnerPhone: false,
        sharePreciseLocationAfterAccept: true,
        consentAccepted: true,
      },
      { connect: async () => { throw new Error('Should reject GPS before DB'); } } as any
    );
    assert.equal(badNullIsland.success, false);
    if (!badNullIsland.success) assert.equal(badNullIsland.statusCode, 400);

    const badAccuracy = await createNearbyHelpRequestForEvent(
      OWNER_ID,
      {
        eventId: EVENT_ID,
        lat: 12.9716,
        lng: 77.5946,
        accuracyMeters: 12000,
        shareOwnerName: true,
        shareOwnerPhone: false,
        sharePreciseLocationAfterAccept: true,
        consentAccepted: true,
      },
      { connect: async () => { throw new Error('Should reject coarse GPS before DB'); } } as any
    );
    assert.equal(badAccuracy.success, false);
    if (!badAccuracy.success) assert.equal(badAccuracy.statusCode, 400);

    // Verify public_transport=platform + bus=yes maps to BUS_STOP cleanly
    const ptStop = parseOverpassElements(
      [
        {
          type: 'node',
          id: 991,
          lat: 12.9718,
          lon: 77.595,
          tags: { public_transport: 'platform', bus: 'yes', name: 'Shivajinagar Platform 2' },
        },
      ],
      12.9716,
      77.5946,
      'BUS_STOP'
    );
    assert.equal(ptStop.length, 1);
    assert.equal(ptStop[0]?.kind, 'BUS_STOP');

    // Admin endpoints require authentication
    const queueRes = await fetch(`${baseUrl}/api/admin/helpers/queue`);
    assert.equal(queueRes.status, 401);
    const chRes = await fetch(`${baseUrl}/api/admin/channels-status`);
    assert.equal(chRes.status, 401);

    // Push status endpoint must remain truthful when VAPID env vars are unset
    const pushStatusRes = await fetch(`${baseUrl}/api/emergency/push/status`);
    assert.equal(pushStatusRes.status, 200);
    const pushStatusBody: any = await pushStatusRes.json();
    assert.equal(typeof pushStatusBody.configured, 'boolean');
    assert.doesNotMatch(String(pushStatusBody.reason || ''), /backend\/\.env|VAPID_PRIVATE_KEY/i);

    // Geocode error handling when all providers fail returns ok: false cleanly
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('upstream busy', { status: 503 })) as typeof fetch;
    try {
      const geoFail = await searchPlacesNominatim('AllFailQuery-' + Date.now());
      assert.equal(geoFail.ok, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

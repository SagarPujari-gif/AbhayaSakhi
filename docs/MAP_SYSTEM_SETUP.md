# AbhayaSakhi OpenStreetMap & Leaflet Mapping System

AbhayaSakhi uses **OpenStreetMap + Leaflet** with a single reusable `<AbhayaMap />` component across:

- Community Safety Map (`/safety-map`)
- Live Journey Guardian (`/journey-guardian`)
- Recipient Live Journey View (`/journey-live`)
- Emergency SOS Acknowledgement Map (`/emergency-ack`)

No paid Google Maps or CARTO API key or billing account is required.

---

## Tile Providers & Configuration

Frontend tile configuration is controlled via `client/.env.local` (see `client/.env.example`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_MAP_TILE_URL` | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | Primary OpenStreetMap Standard street tiles |
| `VITE_MAP_TILE_ATTRIBUTION` | `© OpenStreetMap contributors` | Required copyright attribution displayed on the map |
| `VITE_MAP_FALLBACK_TILE_URL` | `https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png` | Automatic backup OpenStreetMap Humanitarian tiles |
| `VITE_MAP_FALLBACK_TILE_ATTRIBUTION` | `© OpenStreetMap contributors, HOT` | Attribution when backup layer is active |
| `VITE_MAP_TILE_MAX_ZOOM` | `19` | Maximum map zoom level |

### Usage Policy & Rate Limits

- **OpenStreetMap Standard & HOT Tiles**: Visible attribution is always rendered inside the Leaflet attribution control and subtle map badge. Do not proxy or strip attribution. (CARTO basemaps are not used because unauthenticated CARTO tiles return an `API KEY REQUIRED` watermark image.)
- **Nominatim Geocoding (`GET /api/safety-map/geocode`)**: Proxied through the AbhayaSakhi backend with a compliant `User-Agent` header and 15-minute in-memory result cache.
- **Overpass Nearby Safety Services (`GET /api/safety-map/facilities`)**: Proxied with a 3-mirror rotation, 20-minute coordinate cache, and 45-second cooldown backoff. Returns real OpenStreetMap amenities only (`available: boolean`).
- **OSRM Walking Directions (`GET /api/safety-map/route`)**: Proxied through the backend using real OSRM foot-routing geometry (`router.project-osrm.org`) and returns actual measured road distance and walking duration with a safety disclaimer.

---

## Security & Privacy Rules

- Public Community Safety Map endpoints (`GET /api/safety-map/reports`) return **moderator-reviewed reports only** (`VERIFIED_FINDING` and `RESOLVED_BY_CIVIC`) plus an authenticated user's own pending submission (`isOwner: true`). Unapproved reports from other users are never exposed publicly.
- Reporter identities (`user_id`, email, phone) are stripped from public report payloads, and public coordinates are quantized (`0.0001°` precision) to preserve street/area context without exposing pinpoint PII.
- Live Journey and Emergency SOS location sharing remain strictly protected by explicit user consent and HMAC-verified recipient access tokens.

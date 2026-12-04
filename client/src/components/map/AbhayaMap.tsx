import React, { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import {
  Crosshair,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Navigation,
  Plus,
} from 'lucide-react';
import {
  createTileBatchState,
  finishTileLoadBatch,
  getTileProviderConfig,
  recordTileError,
  recordTileLoadSuccess,
  type TileBatchState,
} from '../../utils/mapConfig';
import { useMapFullscreen } from '../../hooks/useMapFullscreen';

export interface AbhayaMapMarker {
  id: string;
  lat: number;
  lng: number;
  html: string;
  popupHtml?: string;
  title?: string;
  zIndexOffset?: number;
  iconAnchor?: [number, number];
  iconSize?: [number, number];
  interactive?: boolean;
  onClick?: () => void;
}

export interface AbhayaMapPolyline {
  id: string;
  points: Array<[number, number]>;
  color: string;
  weight?: number;
  opacity?: number;
  dashArray?: string;
}

export interface AbhayaMapCircle {
  id: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  color: string;
  fillColor?: string;
  fillOpacity?: number;
  weight?: number;
  dashArray?: string;
}

export interface AbhayaMapBounds {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
}

interface AbhayaMapProps {
  center?: [number, number];
  zoom?: number;
  fitPoints?: Array<[number, number]>;
  fitKey?: string | number;
  followTarget?: { lat: number; lng: number; zoom?: number } | null;
  followActive?: boolean;
  onFollowResume?: () => void;
  onUserPan?: () => void;
  onViewportChange?: (bounds: AbhayaMapBounds, zoom: number) => void;
  onMapClick?: (lat: number, lng: number) => void;
  markers?: AbhayaMapMarker[];
  polylines?: AbhayaMapPolyline[];
  circles?: AbhayaMapCircle[];
  tileStyle?: 'primary' | 'fallback';
  onTileStyleChange?: (next: 'primary' | 'fallback') => void;
  onLocateClick?: () => void;
  showControls?: boolean;
  showLayerToggle?: boolean;
  showFullscreenToggle?: boolean;
  showProviderBadge?: boolean;
  isFullscreenExternal?: boolean;
  onToggleFullscreenExternal?: () => void;
  topLeftOverlay?: React.ReactNode;
  bottomLeftOverlay?: React.ReactNode;
  heightClassName?: string;
  ariaLabel?: string;
  mapInstanceRef?: React.MutableRefObject<L.Map | null>;
}

const DEFAULT_CENTER: [number, number] = [20.5937, 78.9629];
const DEFAULT_ZOOM = 15;

export const AbhayaMap: React.FC<AbhayaMapProps> = ({
  center = DEFAULT_CENTER,
  zoom = DEFAULT_ZOOM,
  fitPoints,
  fitKey,
  followTarget = null,
  followActive = false,
  onFollowResume,
  onUserPan,
  onViewportChange,
  onMapClick,
  markers = [],
  polylines = [],
  circles = [],
  tileStyle: controlledTileStyle,
  onTileStyleChange,
  onLocateClick,
  showControls = true,
  showLayerToggle = true,
  showFullscreenToggle = true,
  showProviderBadge = true,
  isFullscreenExternal,
  onToggleFullscreenExternal,
  topLeftOverlay,
  bottomLeftOverlay,
  heightClassName = 'h-[360px]',
  ariaLabel = 'AbhayaSakhi Interactive Safety Map',
  mapInstanceRef,
}) => {
  const mapElRef = useRef<HTMLDivElement | null>(null);
  const leafletMapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const overlaysLayerRef = useRef<L.LayerGroup | null>(null);

  const onUserPanRef = useRef(onUserPan);
  const onViewportChangeRef = useRef(onViewportChange);
  const onMapClickRef = useRef(onMapClick);
  useEffect(() => {
    onUserPanRef.current = onUserPan;
    onViewportChangeRef.current = onViewportChange;
    onMapClickRef.current = onMapClick;
  }, [onUserPan, onViewportChange, onMapClick]);

  const [internalTileStyle, setInternalTileStyle] = useState<'primary' | 'fallback'>('primary');
  const activeTileStyle = controlledTileStyle ?? internalTileStyle;
  const setTileStyle = useCallback(
    (next: 'primary' | 'fallback') => {
      setInternalTileStyle(next);
      onTileStyleChange?.(next);
    },
    [onTileStyleChange]
  );

  const [tilesLoading, setTilesLoading] = useState(true);
  const [tileNotice, setTileNotice] = useState<string | null>(null);
  const [tileReloadNonce, setTileReloadNonce] = useState(0);
  const switchedToFallbackRef = useRef(false);
  const tileBatchRef = useRef<TileBatchState>(createTileBatchState('primary'));
  const appliedFitKeyRef = useRef<string | number | undefined>(undefined);
  const lastInitialCenterRef = useRef<[number, number] | null>(null);

  const {
    rootRef: containerRef,
    isFullscreen: internalFullscreen,
    toggleFullscreen: internalToggleFullscreen,
  } = useMapFullscreen({
    onLayoutSettled: () => {
      const map = leafletMapRef.current;
      if (map) {
        map.invalidateSize({ animate: false, pan: false });
        tileLayerRef.current?.redraw();
      }
    },
  });

  const isFullscreen = isFullscreenExternal ?? internalFullscreen;
  const handleToggleFullscreen = onToggleFullscreenExternal ?? internalToggleFullscreen;

  const emitViewport = useCallback((map: L.Map) => {
    if (!onViewportChangeRef.current) return;
    const b = map.getBounds();
    onViewportChangeRef.current(
      {
        minLat: b.getSouth(),
        minLng: b.getWest(),
        maxLat: b.getNorth(),
        maxLng: b.getEast(),
      },
      map.getZoom()
    );
  }, []);

  // Initialize Leaflet map once
  useEffect(() => {
    const el = mapElRef.current;
    if (!el || leafletMapRef.current) return;

    const map = L.map(el, {
      center,
      zoom,
      zoomControl: false,
      attributionControl: true,
      preferCanvas: true,
    });

    const overlays = L.layerGroup().addTo(map);
    leafletMapRef.current = map;
    overlaysLayerRef.current = overlays;
    if (mapInstanceRef) mapInstanceRef.current = map;
    lastInitialCenterRef.current = center;

    map.on('dragstart', () => {
      onUserPanRef.current?.();
    });
    map.on('moveend zoomend', () => {
      emitViewport(map);
    });
    map.on('click', (e: L.LeafletMouseEvent) => {
      onMapClickRef.current?.(e.latlng.lat, e.latlng.lng);
    });

    const resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => {
        if (!leafletMapRef.current) return;
        leafletMapRef.current.invalidateSize({ animate: false, pan: false });
        tileLayerRef.current?.redraw();
      });
    });
    resizeObserver.observe(el);

    const timer = window.setTimeout(() => {
      map.invalidateSize({ animate: false, pan: false });
      emitViewport(map);
    }, 150);

    return () => {
      window.clearTimeout(timer);
      resizeObserver.disconnect();
      map.remove();
      leafletMapRef.current = null;
      tileLayerRef.current = null;
      overlaysLayerRef.current = null;
      if (mapInstanceRef) mapInstanceRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Swap/attach tile layer smoothly when activeTileStyle or retry nonce changes
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map) return;

    const cfg = getTileProviderConfig(activeTileStyle);
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }

    const initialBatch = createTileBatchState(
      activeTileStyle,
      activeTileStyle === 'fallback' && switchedToFallbackRef.current
    );
    switchedToFallbackRef.current = false;
    tileBatchRef.current = initialBatch;
    setTilesLoading(true);
    setTileNotice(initialBatch.notice);

    const layer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      subdomains: cfg.subdomains ?? 'abc',
      maxZoom: cfg.maxZoom,
      detectRetina: cfg.detectRetina,
      referrerPolicy: cfg.referrerPolicy,
    });

    layer.on('loading', () => setTilesLoading(true));
    layer.on('tileload', () => {
      const next = recordTileLoadSuccess(tileBatchRef.current);
      tileBatchRef.current = next;
      setTileNotice(next.notice);
    });
    layer.on('load', () => {
      setTilesLoading(false);
      const next = finishTileLoadBatch(tileBatchRef.current);
      tileBatchRef.current = next;
      setTileNotice(next.notice);
    });
    layer.on('tileerror', () => {
      const transition = recordTileError(tileBatchRef.current);
      tileBatchRef.current = transition.nextState;
      if (transition.switchToStyle) {
        switchedToFallbackRef.current = true;
        setTileStyle(transition.switchToStyle);
        return;
      }
      if (transition.stopLoadingSpinner) {
        setTilesLoading(false);
      }
      setTileNotice(transition.nextState.notice);
    });

    layer.addTo(map);
    tileLayerRef.current = layer;

    const settle = window.setTimeout(() => setTilesLoading(false), 4500);
    return () => window.clearTimeout(settle);
  }, [activeTileStyle, setTileStyle, tileReloadNonce]);

  // Synchronize center/zoom when not actively following a GPS target and no explicit fitBounds overrides
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map || followTarget) return;
    if (fitPoints && fitPoints.length >= 2) return;
    const prev = lastInitialCenterRef.current;
    if (!prev || Math.abs(prev[0] - center[0]) > 0.0005 || Math.abs(prev[1] - center[1]) > 0.0005) {
      map.setView(center, map.getZoom(), { animate: true });
      lastInitialCenterRef.current = center;
    }
  }, [center, fitPoints, followTarget]);

  // One-time or fitKey-scoped bounds fitting
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map || !fitPoints || fitPoints.length === 0) return;
    if (followActive && followTarget) return;
    if (fitKey !== undefined && appliedFitKeyRef.current === fitKey) return;

    if (fitPoints.length === 1) {
      map.setView(fitPoints[0], zoom, { animate: true });
    } else {
      map.fitBounds(L.latLngBounds(fitPoints), { padding: [46, 46], maxZoom: 16 });
    }
    if (fitKey !== undefined) {
      appliedFitKeyRef.current = fitKey;
    }
  }, [fitKey, fitPoints, followActive, followTarget, zoom]);

  // Smooth GPS follow camera when followActive is enabled
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map || !followActive || !followTarget) return;
    map.setView([followTarget.lat, followTarget.lng], Math.max(map.getZoom(), followTarget.zoom ?? 16), {
      animate: true,
    });
  }, [followActive, followTarget]);

  // Render declarative markers, polylines, and circles cleanly in one shared LayerGroup
  useEffect(() => {
    const group = overlaysLayerRef.current;
    const map = leafletMapRef.current;
    if (!group || !map) return;

    group.clearLayers();

    for (const circle of circles) {
      L.circle([circle.lat, circle.lng], {
        radius: circle.radiusMeters,
        color: circle.color,
        fillColor: circle.fillColor ?? circle.color,
        fillOpacity: circle.fillOpacity ?? 0.12,
        weight: circle.weight ?? 1.5,
        dashArray: circle.dashArray,
      }).addTo(group);
    }

    for (const line of polylines) {
      if (line.points.length < 2) continue;
      L.polyline(line.points, {
        color: line.color,
        weight: line.weight ?? 4,
        opacity: line.opacity ?? 0.88,
        dashArray: line.dashArray,
        lineJoin: 'round',
        lineCap: 'round',
      }).addTo(group);
    }

    for (const m of markers) {
      const icon = L.divIcon({
        className: 'abhaya-leaflet-pin',
        html: m.html,
        iconSize: m.iconSize,
        iconAnchor: m.iconAnchor,
      });

      const marker = L.marker([m.lat, m.lng], {
        icon,
        zIndexOffset: m.zIndexOffset ?? 0,
        interactive: m.interactive ?? true,
        title: m.title,
      });

      if (m.popupHtml) {
        marker.bindPopup(m.popupHtml, { maxWidth: 280 });
      }
      if (m.onClick) {
        marker.on('click', () => {
          m.onClick?.();
        });
      }
      marker.addTo(group);
    }
  }, [circles, markers, polylines]);

  const activeConfig = getTileProviderConfig(activeTileStyle);

  return (
    <div
      ref={containerRef}
      className={`abhaya-map-root relative w-full overflow-hidden rounded-xl border border-[#E5E0D5] bg-[#EFECE4] ${
        isFullscreen ? 'flex-1 min-h-0' : heightClassName
      }`}
    >
      <div ref={mapElRef} className="w-full h-full z-0" role="region" aria-label={ariaLabel} />

      {/* Top-Left HUD Overlay Slot */}
      {topLeftOverlay && (
        <div className="pointer-events-none absolute top-2.5 left-2.5 right-14 z-[450] flex flex-wrap items-center gap-2">
          {topLeftOverlay}
        </div>
      )}

      {/* Subtle loading indicator while map street tiles hydrate */}
      {tilesLoading && (
        <div className="pointer-events-none absolute top-2.5 left-1/2 -translate-x-1/2 z-[450] inline-flex items-center gap-1.5 rounded-full bg-white/95 border border-[#E5E0D5] px-3 py-1 text-[11px] font-medium text-[#242B2A] shadow-sm">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#116B68]" />
          Loading OpenStreetMap tiles…
        </div>
      )}

      {/* Non-blocking tile degradation banner */}
      {tileNotice && (
        <div className="absolute bottom-10 left-2.5 z-[460] flex max-w-xs items-center gap-2 rounded-lg bg-amber-50/95 border border-amber-300 px-3 py-1.5 text-[11px] font-medium text-amber-900 shadow-sm">
          <span>{tileNotice}</span>
          <button
            type="button"
            onClick={() => {
              switchedToFallbackRef.current = false;
              setTileNotice(null);
              if (activeTileStyle === 'fallback') {
                setTileStyle('primary');
              } else {
                setTileReloadNonce((prev) => prev + 1);
              }
            }}
            className="shrink-0 rounded bg-amber-900/10 px-2 py-0.5 text-[10px] font-semibold text-amber-950 hover:bg-amber-900/20"
          >
            Retry
          </button>
        </div>
      )}

      {/* Floating Map Controls (Zoom In/Out, Locate/Recenter, Layer Toggle, Fullscreen) */}
      {showControls && (
        <div className="absolute top-2.5 right-2.5 z-[460] flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => leafletMapRef.current?.zoomIn()}
            title="Zoom in"
            aria-label="Zoom in"
            className="w-8 h-8 rounded-lg bg-white/95 hover:bg-white border border-[#E5E0D5] shadow-sm flex items-center justify-center text-[#242B2A]"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => leafletMapRef.current?.zoomOut()}
            title="Zoom out"
            aria-label="Zoom out"
            className="w-8 h-8 rounded-lg bg-white/95 hover:bg-white border border-[#E5E0D5] shadow-sm flex items-center justify-center text-[#242B2A]"
          >
            <Minus className="w-4 h-4" />
          </button>
          {onLocateClick && (
            <button
              type="button"
              onClick={onLocateClick}
              title="Center on my GPS location"
              aria-label="Center on my GPS location"
              className="w-8 h-8 rounded-lg bg-white/95 hover:bg-white border border-[#E5E0D5] shadow-sm flex items-center justify-center text-[#116B68]"
            >
              <Navigation className="w-4 h-4" />
            </button>
          )}
          {followTarget && !followActive && onFollowResume && (
            <button
              type="button"
              onClick={onFollowResume}
              title="Re-center on live GPS position"
              aria-label="Re-center on live GPS position"
              className="w-8 h-8 rounded-lg bg-[#116B68] hover:bg-[#0D5552] border border-[#0D5552] shadow-sm flex items-center justify-center text-white"
            >
              <Crosshair className="w-4 h-4" />
            </button>
          )}
          {showLayerToggle && (
            <button
              type="button"
              onClick={() => setTileStyle(activeTileStyle === 'primary' ? 'fallback' : 'primary')}
              title={`Switch basemap (current: ${activeConfig.shortLabel})`}
              aria-label={`Switch basemap (current: ${activeConfig.shortLabel})`}
              className="w-8 h-8 rounded-lg bg-white/95 hover:bg-white border border-[#E5E0D5] shadow-sm flex items-center justify-center text-[#242B2A]"
            >
              <Layers className="w-4 h-4" />
            </button>
          )}
          {showFullscreenToggle && (
            <button
              type="button"
              onClick={handleToggleFullscreen}
              title={isFullscreen ? 'Exit fullscreen map' : 'Expand fullscreen map'}
              aria-label={isFullscreen ? 'Exit fullscreen map' : 'Expand fullscreen map'}
              className="w-8 h-8 rounded-lg bg-white/95 hover:bg-white border border-[#E5E0D5] shadow-sm flex items-center justify-center text-[#242B2A]"
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          )}
        </div>
      )}

      {/* Bottom-Left Overlay Slot & Unobtrusive Tile Provider Pill */}
      {(bottomLeftOverlay || showProviderBadge) && (
        <div className="pointer-events-none absolute bottom-2 left-2.5 z-[450] flex flex-wrap items-center gap-2 max-w-[calc(100%-190px)]">
          {bottomLeftOverlay}
          {showProviderBadge && (
            <span className="inline-flex items-center rounded bg-white/90 px-2 py-0.5 text-[10px] font-medium text-[#526060] border border-[#E5E0D5]">
              {activeConfig.shortLabel}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

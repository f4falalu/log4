import { useRef, useEffect } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { tw } from '@/lib/colors';
import { useTheme } from 'next-themes';
import { getMapLibreStyle } from '@/lib/mapConfig';
import { DEFAULT_MAP_CENTER } from '@/lib/constants';
import type { MirrorStop } from '@/hooks/useMod4DispatcherMirror';

export interface DriverMarker {
  driver_id: string;
  driver_name: string;
  lat: number;
  lng: number;
  heading?: number;
  speed_mps?: number;
  battery_level?: number;
  vehicle_plate?: string;
  last_update?: string;
}

export interface DispatcherMapProps {
  drivers: DriverMarker[];
  selectedDriverId?: string | null;
  onDriverClick?: (driverId: string) => void;
  /** Route line (ordered [lng, lat]) for the selected driver, mirroring the driver app. */
  route?: [number, number][];
  /** Facility stops for the selected driver's active batch. */
  stops?: MirrorStop[];
  /** When set, the camera recenters on this driver as their GPS position updates. */
  followDriverId?: string | null;
  center?: [number, number];
  zoom?: number;
  height?: string;
}

const ROUTE_COLOR = '#f97316'; // orange-500 — matches the Mod4 driver app route line
const ROUTE_SOURCE_ID = 'mirror-route';
const ROUTE_GLOW_LAYER_ID = 'mirror-route-glow';
const ROUTE_LINE_LAYER_ID = 'mirror-route-line';

function driverMarkerSvg(driver: DriverMarker, isSelected: boolean): string {
  const batteryColor = driver.battery_level
    ? driver.battery_level > 50
      ? tw.emerald[500]
      : driver.battery_level > 20
        ? tw.amber[500]
        : tw.red[500]
    : tw.gray[500];

  return `
    <svg width="32" height="32" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
      <circle cx="16" cy="16" r="14" fill="${isSelected ? tw.blue[500] : batteryColor}" stroke="white" stroke-width="2"/>
      <path d="M16 10 L16 22 M10 16 L22 16" stroke="white" stroke-width="2" stroke-linecap="round"/>
    </svg>
  `;
}

function driverPopupHtml(driver: DriverMarker): string {
  return `
    <div style="font-family: system-ui; font-size: 12px;">
      <strong>${driver.driver_name}</strong><br/>
      ${driver.vehicle_plate ? `Vehicle: ${driver.vehicle_plate}<br/>` : ''}
      ${driver.speed_mps ? `Speed: ${Math.round(driver.speed_mps * 3.6)} km/h<br/>` : ''}
      ${driver.battery_level ? `Battery: ${driver.battery_level}%<br/>` : ''}
      ${driver.last_update ? `Updated: ${new Date(driver.last_update).toLocaleTimeString()}` : ''}
    </div>
  `;
}

function stopMarkerHtml(stop: MirrorStop): string {
  const label = String(stop.index + 1);
  if (stop.status === 'completed') {
    return `
      <div style="width:26px;height:26px;border-radius:50%;background:${tw.emerald[500]};border:2px solid white;box-shadow:0 1px 3px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
      </div>`;
  }
  if (stop.status === 'current') {
    return `
      <div style="position:relative;width:30px;height:30px;">
        <div style="position:absolute;inset:-4px;border-radius:50%;background:${ROUTE_COLOR}33;animation:mirror-ping 1.4s cubic-bezier(0,0,.2,1) infinite;"></div>
        <div style="position:relative;width:30px;height:30px;border-radius:50%;background:${ROUTE_COLOR};border:2px solid white;box-shadow:0 1px 3px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;color:white;font:600 13px system-ui;">${label}</div>
      </div>`;
  }
  return `
    <div style="width:24px;height:24px;border-radius:50%;background:white;border:2px solid ${tw.gray[400]};box-shadow:0 1px 3px rgba(0,0,0,.3);display:flex;align-items:center;justify-content:center;color:${tw.gray[600]};font:600 12px system-ui;">${label}</div>`;
}

/**
 * Mod4 Dispatcher Map
 *
 * Real-time driver tracking for the Mod4 dispatcher. When a driver is selected it
 * mirrors the driver app's navigation: the batch route line, facility stops (with
 * completed/current/pending status) and a camera that follows the live position.
 *
 * This is specific to the Mod4 dispatcher and is independent of the RouteServe
 * `map/live` system.
 */
export function DispatcherMap({
  drivers = [],
  selectedDriverId = null,
  onDriverClick,
  route,
  stops = [],
  followDriverId = null,
  center = DEFAULT_MAP_CENTER,
  zoom = 6,
  height = 'h-full',
}: DispatcherMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleReadyRef = useRef(false);
  const markersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  const stopMarkersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  const routeRef = useRef<[number, number][] | undefined>(route);
  const fittedRouteKeyRef = useRef<string | null>(null);
  const onDriverClickRef = useRef(onDriverClick);
  const { theme } = useTheme();

  useEffect(() => {
    onDriverClickRef.current = onDriverClick;
  }, [onDriverClick]);

  // Initialize map once.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: getMapLibreStyle(theme === 'dark' ? 'dark' : 'light'),
      center,
      zoom,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl(), 'top-right');
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

    const handleStyleReady = () => {
      styleReadyRef.current = true;
      applyRouteLayers(map, routeRef.current);
    };
    map.on('load', handleStyleReady);
    // Re-add the route source/layers after a basemap style swap (setStyle wipes them).
    map.on('style.load', handleStyleReady);

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      styleReadyRef.current = false;
      markersRef.current.clear();
      stopMarkersRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Swap basemap style on theme change.
  useEffect(() => {
    if (!mapRef.current) return;
    styleReadyRef.current = false;
    mapRef.current.setStyle(getMapLibreStyle(theme === 'dark' ? 'dark' : 'light'));
  }, [theme]);

  // Driver markers + camera follow.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const currentIds = new Set(drivers.map((d) => d.driver_id));
    markersRef.current.forEach((marker, id) => {
      if (!currentIds.has(id)) {
        marker.remove();
        markersRef.current.delete(id);
      }
    });

    drivers.forEach((driver) => {
      if (!driver.lat || !driver.lng) return;
      const isSelected = driver.driver_id === selectedDriverId;
      let marker = markersRef.current.get(driver.driver_id);

      if (!marker) {
        const el = document.createElement('div');
        el.className = 'driver-marker';
        el.style.width = '32px';
        el.style.height = '32px';
        el.style.cursor = 'pointer';
        el.style.transition = 'transform 0.2s';
        el.innerHTML = driverMarkerSvg(driver, isSelected);
        el.addEventListener('mouseenter', () => (el.style.transform = 'scale(1.2)'));
        el.addEventListener('mouseleave', () => (el.style.transform = 'scale(1)'));
        el.addEventListener('click', () => onDriverClickRef.current?.(driver.driver_id));

        marker = new maplibregl.Marker({ element: el, rotation: driver.heading || 0 })
          .setLngLat([driver.lng, driver.lat])
          .setPopup(new maplibregl.Popup({ offset: 25 }).setHTML(driverPopupHtml(driver)))
          .addTo(map);
        markersRef.current.set(driver.driver_id, marker);
      } else {
        marker.setLngLat([driver.lng, driver.lat]);
        if (driver.heading) marker.setRotation(driver.heading);
        marker.getElement().innerHTML = driverMarkerSvg(driver, isSelected);
        marker.setPopup(new maplibregl.Popup({ offset: 25 }).setHTML(driverPopupHtml(driver)));
      }
    });

    // Camera behavior:
    // - Following a driver: recenter on their live position (keep current zoom).
    // - Overview (no selection): fit all drivers into view.
    const followed = followDriverId
      ? drivers.find((d) => d.driver_id === followDriverId && d.lat && d.lng)
      : null;

    if (followed) {
      map.easeTo({ center: [followed.lng, followed.lat], duration: 800 });
    } else if (!selectedDriverId && drivers.length > 0 && map.isStyleLoaded()) {
      const bounds = new maplibregl.LngLatBounds();
      drivers.forEach((d) => {
        if (d.lat && d.lng) bounds.extend([d.lng, d.lat]);
      });
      if (!bounds.isEmpty()) {
        map.fitBounds(bounds, { padding: 50, maxZoom: 14, duration: 1000 });
      }
    }
  }, [drivers, selectedDriverId, followDriverId]);

  // Route line for the selected driver.
  useEffect(() => {
    routeRef.current = route;
    const map = mapRef.current;
    if (!map) return;
    if (styleReadyRef.current) applyRouteLayers(map, route);

    // Fit the route into view once per new route (before follow takes over).
    const key = route && route.length > 1 ? `${route.length}:${route[0]?.join(',')}` : null;
    if (route && route.length > 1 && key !== fittedRouteKeyRef.current && map.isStyleLoaded()) {
      const bounds = new maplibregl.LngLatBounds();
      route.forEach((c) => bounds.extend(c as [number, number]));
      if (!bounds.isEmpty()) {
        map.fitBounds(bounds, { padding: 80, maxZoom: 15, duration: 1000 });
        fittedRouteKeyRef.current = key;
      }
    }
    if (!route) fittedRouteKeyRef.current = null;
  }, [route]);

  // Stop markers for the selected driver's batch.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const currentIds = new Set(stops.map((s) => s.id));
    stopMarkersRef.current.forEach((marker, id) => {
      if (!currentIds.has(id)) {
        marker.remove();
        stopMarkersRef.current.delete(id);
      }
    });

    stops.forEach((stop) => {
      let marker = stopMarkersRef.current.get(stop.id);
      if (!marker) {
        const el = document.createElement('div');
        el.className = 'mirror-stop-marker';
        el.style.cursor = 'default';
        el.innerHTML = stopMarkerHtml(stop);
        marker = new maplibregl.Marker({ element: el })
          .setLngLat(stop.position)
          .setPopup(
            new maplibregl.Popup({ offset: 20 }).setHTML(
              `<div style="font-family:system-ui;font-size:12px;"><strong>${stop.index + 1}. ${stop.name}</strong>${stop.address ? `<br/>${stop.address}` : ''}<br/><span style="text-transform:capitalize;color:#6b7280;">${stop.status}</span></div>`
            )
          )
          .addTo(map);
        stopMarkersRef.current.set(stop.id, marker);
      } else {
        marker.setLngLat(stop.position);
        marker.getElement().innerHTML = stopMarkerHtml(stop);
      }
    });
  }, [stops]);

  return (
    <div ref={containerRef} className={height}>
      <style>{`@keyframes mirror-ping{75%,100%{transform:scale(2);opacity:0}}`}</style>
    </div>
  );
}

/** Add or update the route source + glow/line layers. Safe to call repeatedly. */
function applyRouteLayers(map: maplibregl.Map, route: [number, number][] | undefined) {
  const hasRoute = !!route && route.length > 1;
  const data: GeoJSON.Feature = {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: hasRoute ? route! : [] },
  };

  const source = map.getSource(ROUTE_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
  if (source) {
    source.setData(data);
    return;
  }

  if (!hasRoute) return;

  map.addSource(ROUTE_SOURCE_ID, { type: 'geojson', data });
  map.addLayer({
    id: ROUTE_GLOW_LAYER_ID,
    type: 'line',
    source: ROUTE_SOURCE_ID,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ROUTE_COLOR, 'line-width': 8, 'line-opacity': 0.3, 'line-blur': 3 },
  });
  map.addLayer({
    id: ROUTE_LINE_LAYER_ID,
    type: 'line',
    source: ROUTE_SOURCE_ID,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ROUTE_COLOR, 'line-width': 4, 'line-opacity': 0.9 },
  });
}

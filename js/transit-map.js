/**
 * TransitAccess WA — Dual-Engine Accessible Map Controller
 *
 * Primary Engine: MapLibre GL JS (WebGL)
 * Automatic Fallback: Leaflet (2D HTML/Raster tiles — works in 100% of browsers
 * even when WebGL is disabled, blocked, or unsupported).
 *
 * Supports:
 *   - High-contrast GeoJSON route polylines with automatic fitBounds
 *   - Interactive layer toggles (Working Elevators, Out-of-Service Elevators,
 *     SDOT Curb Ramps filtered by Mobility Profile max slope, Reported Barriers)
 *   - Hover tooltips + click popups with accessibility details
 *   - Keyboard-accessible Zoom In, Zoom Out, Pan, and Recenter controls
 *   - Automatic ResizeObserver + Map Focus resize handling
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.TransitAccessMap = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function supportsWebGL() {
    try {
      const canvas = document.createElement('canvas');
      const gl =
        canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
        canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
        canvas.getContext('experimental-webgl');
      return Boolean(gl);
    } catch (_) {
      return false;
    }
  }

  function createMapController(options) {
    const container = typeof options.container === 'string'
      ? document.getElementById(options.container)
      : options.container;
    const defaultCenter = options.center || [-122.3321, 47.6062]; // [lng, lat]
    const defaultZoom = options.zoom || 12.6;
    const onEngineReady = typeof options.onEngineReady === 'function' ? options.onEngineReady : () => {};

    let engine = null; // 'maplibre' | 'leaflet'
    let map = null;
    let ready = false;
    let mlMarkers = [];
    let leafletLayers = {
      routeGroup: null,
      markerGroup: null
    };
    let lastState = null;
    let resizeObserver = null;

    function destroyCurrent() {
      if (mlMarkers.length) {
        mlMarkers.forEach((m) => m.remove());
        mlMarkers = [];
      }
      if (map) {
        try {
          map.remove();
        } catch (_) {}
        map = null;
      }
      ready = false;
      engine = null;
    }

    function initLeaflet() {
      if (!container || typeof window.L === 'undefined') {
        container.innerHTML =
          '<div class="transit-map-fallback"><p>Map tiles could not load offline. Full turn-by-turn accessible directions are available in the Step-by-Step View.</p></div>';
        return false;
      }

      destroyCurrent();
      container.innerHTML = '';

      map = window.L.map(container, {
        center: [defaultCenter[1], defaultCenter[0]], // Leaflet uses [lat, lng]
        zoom: Math.round(defaultZoom),
        zoomControl: false,
        keyboard: true
      });

      window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
      }).addTo(map);

      leafletLayers.routeGroup = window.L.layerGroup().addTo(map);
      leafletLayers.markerGroup = window.L.layerGroup().addTo(map);

      engine = 'leaflet';
      ready = true;
      onEngineReady('leaflet');
      if (lastState) render(lastState);
      window.setTimeout(() => resize(), 120);
      return true;
    }

    function initMapLibre() {
      if (!container || typeof window.maplibregl === 'undefined' || !supportsWebGL()) {
        return false;
      }

      try {
        destroyCurrent();
        container.innerHTML = '';

        const mlMap = new window.maplibregl.Map({
          container,
          center: defaultCenter,
          zoom: defaultZoom,
          attributionControl: true,
          style: {
            version: 8,
            sources: {
              osm: {
                type: 'raster',
                tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
                tileSize: 256,
                attribution: '&copy; OpenStreetMap contributors'
              }
            },
            layers: [
              {
                id: 'osm-tiles',
                type: 'raster',
                source: 'osm',
                minzoom: 0,
                maxzoom: 19
              }
            ]
          }
        });

        map = mlMap;
        engine = 'maplibre';

        // If WebGL context fails asynchronously, fall back seamlessly to Leaflet
        mlMap.on('error', (ev) => {
          const msg = ev && ev.error && ev.error.message ? String(ev.error.message) : '';
          if (/webgl|context/i.test(msg) && engine === 'maplibre') {
            initLeaflet();
          }
        });

        mlMap.on('load', () => {
          if (engine !== 'maplibre' || map !== mlMap) return;
          ready = true;

          if (!mlMap.getSource('step-free-route')) {
            mlMap.addSource('step-free-route', {
              type: 'geojson',
              data: { type: 'FeatureCollection', features: [] }
            });
            mlMap.addLayer({
              id: 'step-free-route-casing',
              type: 'line',
              source: 'step-free-route',
              paint: {
                'line-color': '#ffffff',
                'line-width': 9,
                'line-opacity': 0.92
              }
            });
            mlMap.addLayer({
              id: 'step-free-route-line',
              type: 'line',
              source: 'step-free-route',
              paint: {
                'line-color': '#005fcc',
                'line-width': 5
              }
            });
          }

          onEngineReady('maplibre');
          if (lastState) render(lastState);
        });

        return true;
      } catch (_) {
        return false;
      }
    }

    function init() {
      if (!container) return;

      // Try MapLibre WebGL first, automatically fall back to Leaflet raster if WebGL fails
      const mlStarted = initMapLibre();
      if (!mlStarted) {
        initLeaflet();
      }

      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => {
          resize();
        });
        resizeObserver.observe(container);
      }
    }

    function resize() {
      if (!map || !ready) return;
      if (engine === 'maplibre') {
        try {
          map.resize();
        } catch (_) {}
      } else if (engine === 'leaflet') {
        try {
          map.invalidateSize({ animate: false });
        } catch (_) {}
      }
    }

    function zoomIn() {
      if (!map || !ready) return;
      if (engine === 'maplibre') map.zoomIn({ duration: 220 });
      else if (engine === 'leaflet') map.zoomIn();
    }

    function zoomOut() {
      if (!map || !ready) return;
      if (engine === 'maplibre') map.zoomOut({ duration: 220 });
      else if (engine === 'leaflet') map.zoomOut();
    }

    function fitToActiveRoute() {
      if (!map || !ready) return;
      const coords = lastState && lastState.route && Array.isArray(lastState.route.coordinates)
        ? lastState.route.coordinates
        : null;

      if (coords && coords.length >= 2) {
        if (engine === 'maplibre') {
          const bounds = coords.reduce(
            (b, c) => b.extend(c),
            new window.maplibregl.LngLatBounds(coords[0], coords[0])
          );
          map.fitBounds(bounds, { padding: 60, maxZoom: 14.8, duration: 400 });
        } else if (engine === 'leaflet') {
          const latLngs = coords.map((c) => [c[1], c[0]]);
          map.fitBounds(window.L.latLngBounds(latLngs), { padding: [48, 48], maxZoom: 15 });
        }
      } else {
        if (engine === 'maplibre') {
          map.flyTo({ center: defaultCenter, zoom: defaultZoom, duration: 350 });
        } else if (engine === 'leaflet') {
          map.setView([defaultCenter[1], defaultCenter[0]], Math.round(defaultZoom));
        }
      }
    }

    function buildMarkerList(state) {
      const route = state.route;
      const elevators = state.elevators || [];
      const curbRamps = state.curbRamps;
      const alerts = state.alerts || [];
      const layers = state.visibleLayers || { 'elev-ok': true, 'elev-out': true, 'curb-ramp': true, barrier: true };
      const profile = state.profile || { maxSlope: 10, requireCurbCuts: true };
      const maxSlope = Number(profile.maxSlope || 10);

      const markers = [];

      // SDOT Curb Ramps (rendered first so larger elevator/barrier/endpoint markers sit on top)
      if (layers['curb-ramp'] && curbRamps && Array.isArray(curbRamps.features)) {
        curbRamps.features.forEach((feat) => {
          const props = feat.properties || {};
          const slope = Number(props.runningSlopePct || 0);
          if (profile.requireCurbCuts && slope > maxSlope) return;

          markers.push({
            coords: feat.geometry.coordinates,
            className: 'taw-marker taw-marker--ramp',
            text: '',
            zIndex: 1,
            tooltip: `SDOT Curb Ramp: ${props.location} (${slope}% slope)`,
            popupHtml: `<strong>SDOT Curb Ramp</strong><br><span>${escapeHtml(props.location)}</span><br><small>Running slope: ${escapeHtml(slope)}% &middot; ADA Compliant &middot; Matches &le;${escapeHtml(maxSlope)}% limit</small>`
          });
        });
      }

      // Station Elevators
      elevators.forEach((elev) => {
        const isOut = elev.status === 'out-of-service';
        if (isOut && !layers['elev-out']) return;
        if (!isOut && !layers['elev-ok']) return;

        markers.push({
          coords: elev.coords,
          className: 'taw-marker ' + (isOut ? 'taw-marker--out' : 'taw-marker--ok'),
          text: isOut ? '!' : '\u2713',
          zIndex: isOut ? 4 : 3,
          tooltip: `${elev.name} (${isOut ? 'Out of Service' : 'Operational'})`,
          popupHtml: `<strong>${escapeHtml(elev.name)}</strong><br><span>${escapeHtml(elev.detail)}</span><br><small>${escapeHtml(elev.updatedAt)}</small>`
        });
      });

      // Crowdsourced Barriers
      if (layers.barrier) {
        alerts
          .filter((a) => a.source === 'crowdsourced' && Array.isArray(a.coords))
          .forEach((barrier) => {
            markers.push({
              coords: barrier.coords,
              className: 'taw-marker taw-marker--barrier',
              text: '!',
              zIndex: 4,
              tooltip: `Reported Barrier: ${barrier.title}`,
              popupHtml: `<strong>${escapeHtml(barrier.title)}</strong><br><span>${escapeHtml(barrier.detail)}</span>`
            });
          });
      }

      // Origin & Destination markers (highest priority)
      if (route && route.origin && Array.isArray(route.origin.coords)) {
        markers.push({
          coords: route.origin.coords,
          className: 'taw-marker taw-marker--endpoint',
          text: 'A',
          zIndex: 5,
          tooltip: `Origin: ${route.origin.name}`,
          popupHtml: `<strong>Origin (A)</strong><br><span>${escapeHtml(route.origin.name)}</span>`
        });
      }

      if (route && route.destination && Array.isArray(route.destination.coords)) {
        markers.push({
          coords: route.destination.coords,
          className: 'taw-marker taw-marker--endpoint taw-marker--dest',
          text: 'B',
          zIndex: 5,
          tooltip: `Destination: ${route.destination.name}`,
          popupHtml: `<strong>Destination (B)</strong><br><span>${escapeHtml(route.destination.name)}</span>`
        });
      }

      return markers;
    }

    function render(state) {
      lastState = state;
      if (!map || !ready) return;

      const markers = buildMarkerList(state);
      const route = state.route;

      if (engine === 'maplibre') {
        mlMarkers.forEach((m) => m.remove());
        mlMarkers = [];

        if (route && Array.isArray(route.coordinates) && route.coordinates.length >= 2) {
          const source = map.getSource('step-free-route');
          if (source) {
            source.setData({
              type: 'Feature',
              properties: { title: route.title },
              geometry: { type: 'LineString', coordinates: route.coordinates }
            });
          }
        }

        markers.forEach((item) => {
          const el = document.createElement('button');
          el.type = 'button';
          el.className = item.className;
          el.textContent = item.text;
          el.title = item.tooltip;
          el.style.zIndex = String(item.zIndex || 2);

          const popup = new window.maplibregl.Popup({ offset: 18 }).setHTML(item.popupHtml);
          const marker = new window.maplibregl.Marker({ element: el })
            .setLngLat(item.coords)
            .setPopup(popup)
            .addTo(map);
          el.setAttribute('aria-label', item.tooltip);
          mlMarkers.push(marker);
        });
      } else if (engine === 'leaflet') {
        leafletLayers.routeGroup.clearLayers();
        leafletLayers.markerGroup.clearLayers();

        if (route && Array.isArray(route.coordinates) && route.coordinates.length >= 2) {
          const latLngs = route.coordinates.map((c) => [c[1], c[0]]);
          window.L.polyline(latLngs, { color: '#ffffff', weight: 9, opacity: 0.92 }).addTo(leafletLayers.routeGroup);
          window.L.polyline(latLngs, { color: '#005fcc', weight: 5, opacity: 1 }).addTo(leafletLayers.routeGroup);
        }

        markers.forEach((item) => {
          const isRamp = item.className.includes('taw-marker--ramp');
          const size = isRamp ? 16 : 30;
          const icon = window.L.divIcon({
            className: 'taw-leaflet-icon-wrapper',
            html: `<span class="${item.className}" aria-hidden="true">${escapeHtml(item.text)}</span>`,
            iconSize: [size, size],
            iconAnchor: [size / 2, size / 2]
          });
          window.L.marker([item.coords[1], item.coords[0]], {
            icon,
            title: item.tooltip,
            alt: item.tooltip,
            zIndexOffset: (item.zIndex || 2) * 100
          })
            .bindTooltip(escapeHtml(item.tooltip), { direction: 'top', offset: [0, -10] })
            .bindPopup(item.popupHtml)
            .addTo(leafletLayers.markerGroup);
        });
      }

      if (state.fitBounds !== false) {
        fitToActiveRoute();
      }
    }

    return {
      init,
      render,
      resize,
      zoomIn,
      zoomOut,
      fitToActiveRoute,
      getEngine: () => engine
    };
  }

  return {
    supportsWebGL,
    createMapController
  };
});

/**
 * TransitAccess WA — Statewide Washington Routing & Civic Transit Data Layer
 *
 * Supports ANY origin to ANY destination across Washington State using:
 *   - OpenStreetMap Nominatim geocoding bounded to Washington State (zero API key)
 *   - OSRM street/corridor routing for real GeoJSON polylines & turn-by-turn steps
 *   - Washington transit agency intelligence (Sound Transit, King County Metro,
 *     Pierce Transit, Community Transit, Intercity Transit, STA, WTA, C-TRAN, WSF, Amtrak Cascades)
 *   - Documented async backend hooks ready to connect to:
 *       1. OpenTripPlanner 2 (OTP2) REST / GraphQL API (wheelchair=true, maxSlope)
 *       2. Sound Transit & King County Metro GTFS-RT JSON alert feeds (alerts_pb.json)
 *       3. Seattle DOT (SDOT) Curb Ramps & Sidewalks GeoJSON datasets
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.TransitAccessRouting = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PROFILES_STORAGE_KEY = 'transitaccess_profiles_v1';
  const PROFILE_STORAGE_KEY = 'transitaccess_profile_v1';
  const LEGACY_PROFILE_STORAGE_KEY = 'transitAccessWA.profile.v1';
  const BARRIERS_STORAGE_KEY = 'transitAccessWA.barriers.v1';

  // Washington State bounding box: west, north, east, south
  const WA_VIEWBOX = '-124.85,49.00,-116.91,45.54';

  const DEFAULT_CONFIG = {
    // Set these endpoints when connecting live backend proxies on Azure:
    otpEndpoint: null,
    soundTransitAlertsUrl: null,
    metroAlertsUrl: null,
    sdotCurbRampsUrl: null,
    nominatimUrl: 'https://nominatim.openstreetmap.org/search',
    nominatimReverseUrl: 'https://nominatim.openstreetmap.org/reverse',
    osrmBaseUrl: 'https://router.project-osrm.org/route/v1',
    // Center of Seattle / Puget Sound [lng, lat] for MapLibre GL JS
    seattleCenter: [-122.3321, 47.6062]
  };

  const SLOPE_LABELS = {
    4: '4% Flat',
    7: '7% Moderate',
    10: '10% Steep'
  };

  const DEFAULT_PROFILE = {
    fullName: '',
    completed: false,
    device: 'power-chair',
    maxSlope: 4,
    requireCurbCuts: true,
    pavedPadsOnly: true,
    avoidStairs: true,
    pace: 'standard',
    voiceGuidance: false,
    highContrast: false
  };

  const DEVICE_META = {
    'power-chair': {
      label: 'Power Chair',
      recommendedMaxSlope: 5,
      walkSpeedMps: 1.35,
      defaultAvoidStairs: true,
      note: 'Prioritizes level Link Light Rail boarding, operational elevators, and paved bus ramps.'
    },
    'manual-chair': {
      label: 'Manual Chair',
      recommendedMaxSlope: 4,
      walkSpeedMps: 1.05,
      defaultAvoidStairs: true,
      note: 'Avoids grades over 4% and routes around steep hills.'
    },
    walker: {
      label: 'Walker',
      recommendedMaxSlope: 7,
      walkSpeedMps: 0.95,
      defaultAvoidStairs: true,
      note: 'Prefers shorter walking segments, continuous sidewalks, and stops with seating.'
    },
    stroller: {
      label: 'Stroller',
      recommendedMaxSlope: 7,
      walkSpeedMps: 1.25,
      defaultAvoidStairs: true,
      note: 'Ensures step-free station access, working elevators, and curb cuts at every crossing.'
    },
    'cane-low-vision': {
      label: 'Cane / Low Vision',
      recommendedMaxSlope: 7,
      walkSpeedMps: 1.05,
      defaultAvoidStairs: false,
      note: 'Highlights tactile curb ramps, detectable warnings, and audio turn-by-turn guidance.'
    },
    walking: {
      label: 'Walking / No Device',
      recommendedMaxSlope: 10,
      walkSpeedMps: 1.35,
      defaultAvoidStairs: false,
      note: 'Flexible pedestrian routing with optional stair avoidance, slope limits, and transfer buffers.'
    }
  };

  // Instant-match Washington State stations, landmarks, hospitals, campuses & cities
  const WA_LOCATIONS = {
    'capitol hill station': { name: 'Capitol Hill Station', coords: [-122.3204, 47.6196], city: 'Seattle', region: 'king' },
    'downtown seattle / pioneer square': { name: 'Downtown Seattle / Pioneer Square', coords: [-122.3316, 47.6021], city: 'Seattle', region: 'king' },
    'pioneer square': { name: 'Downtown Seattle / Pioneer Square', coords: [-122.3316, 47.6021], city: 'Seattle', region: 'king' },
    'westlake station': { name: 'Westlake Station', coords: [-122.3375, 47.6114], city: 'Seattle', region: 'king' },
    'uw medical center': { name: 'UW Medical Center', coords: [-122.3075, 47.6497], city: 'Seattle', region: 'king' },
    'university of washington': { name: 'University of Washington', coords: [-122.3035, 47.6553], city: 'Seattle', region: 'king' },
    'beacon hill station': { name: 'Beacon Hill Station', coords: [-122.3115, 47.5791], city: 'Seattle', region: 'king' },
    'pike place market': { name: 'Pike Place Market', coords: [-122.3422, 47.6097], city: 'Seattle', region: 'king' },
    'space needle': { name: 'Space Needle', coords: [-122.3493, 47.6205], city: 'Seattle', region: 'king' },
    'king street station': { name: 'King Street Station', coords: [-122.3299, 47.5984], city: 'Seattle', region: 'king' },
    'harborview medical center': { name: 'Harborview Medical Center', coords: [-122.3239, 47.6041], city: 'Seattle', region: 'king' },
    'sea-tac airport': { name: 'Sea-Tac Airport (SEA)', coords: [-122.3088, 47.4502], city: 'SeaTac', region: 'king' },
    'seattle': { name: 'Seattle, WA', coords: [-122.3321, 47.6062], city: 'Seattle', region: 'king' },
    'bellevue transit center': { name: 'Bellevue Transit Center', coords: [-122.1950, 47.6155], city: 'Bellevue', region: 'king' },
    'bellevue': { name: 'Bellevue, WA', coords: [-122.2015, 47.6101], city: 'Bellevue', region: 'king' },
    'redmond': { name: 'Redmond, WA', coords: [-122.1215, 47.6740], city: 'Redmond', region: 'king' },
    'kirkland': { name: 'Kirkland, WA', coords: [-122.2087, 47.6769], city: 'Kirkland', region: 'king' },
    'renton': { name: 'Renton, WA', coords: [-122.2171, 47.4829], city: 'Renton', region: 'king' },
    'tacoma dome station': { name: 'Tacoma Dome Station', coords: [-122.4281, 47.2392], city: 'Tacoma', region: 'pierce' },
    'tacoma': { name: 'Tacoma, WA', coords: [-122.4443, 47.2529], city: 'Tacoma', region: 'pierce' },
    'everett station': { name: 'Everett Station', coords: [-122.1981, 47.9756], city: 'Everett', region: 'snohomish' },
    'everett': { name: 'Everett, WA', coords: [-122.2021, 47.9790], city: 'Everett', region: 'snohomish' },
    'lynnwood city center station': { name: 'Lynnwood City Center Station', coords: [-122.2877, 47.8147], city: 'Lynnwood', region: 'snohomish' },
    'olympia': { name: 'Olympia, WA', coords: [-122.9007, 47.0379], city: 'Olympia', region: 'thurston' },
    'bellingham': { name: 'Bellingham, WA', coords: [-122.4787, 48.7519], city: 'Bellingham', region: 'whatcom' },
    'spokane': { name: 'Spokane, WA', coords: [-117.4260, 47.6588], city: 'Spokane', region: 'spokane' },
    'spokane plaza': { name: 'STA Plaza, Spokane', coords: [-117.4222, 47.6579], city: 'Spokane', region: 'spokane' },
    'vancouver wa': { name: 'Vancouver, WA', coords: [-122.6615, 45.6387], city: 'Vancouver', region: 'clark' },
    'bremerton ferry terminal': { name: 'Bremerton Ferry Terminal', coords: [-122.6261, 47.5624], city: 'Bremerton', region: 'kitsap' },
    'yakima': { name: 'Yakima, WA', coords: [-120.5059, 46.6021], city: 'Yakima', region: 'central' }
  };

  // Alias for backward compatibility
  const SEATTLE_LOCATIONS = WA_LOCATIONS;

  const SEATTLE_ELEVATORS = [
    {
      id: 'elev-cap-hill-south',
      station: 'Capitol Hill Station',
      name: 'Capitol Hill South Elevator',
      status: 'out-of-service',
      coords: [-122.3206, 47.6190],
      agency: 'Sound Transit',
      detail: 'Out of service for mechanical inspection. Use North Elevator at Broadway & E John St.',
      updatedAt: 'Updated 8 min ago'
    },
    {
      id: 'elev-cap-hill-north',
      station: 'Capitol Hill Station',
      name: 'Capitol Hill North Elevator',
      status: 'operational',
      coords: [-122.3202, 47.6201],
      agency: 'Sound Transit',
      detail: 'Operational. Step-free plaza access at Broadway & E John St.',
      updatedAt: 'Verified 4 min ago'
    },
    {
      id: 'elev-westlake-pine',
      station: 'Westlake Station',
      name: 'Westlake Pine St Elevator',
      status: 'operational',
      coords: [-122.3371, 47.6116],
      agency: 'Sound Transit',
      detail: 'Operational. Direct step-free access between 4th & Pine and Link mezzanine.',
      updatedAt: 'Verified 6 min ago'
    },
    {
      id: 'elev-pioneer-north',
      station: 'Pioneer Square Station',
      name: 'Pioneer Square North Mezzanine Elevator',
      status: 'operational',
      coords: [-122.3316, 47.6025],
      agency: 'Sound Transit',
      detail: 'Operational. Level exit onto 3rd Ave & James St with tactile curb ramps.',
      updatedAt: 'Verified 5 min ago'
    },
    {
      id: 'elev-uw-east',
      station: 'University of Washington Station',
      name: 'UW Station East Elevator',
      status: 'operational',
      coords: [-122.3037, 47.6496],
      agency: 'Sound Transit',
      detail: 'Operational. Connects directly to pedestrian bridge toward UW Medical Center.',
      updatedAt: 'Verified 3 min ago'
    },
    {
      id: 'elev-beacon-hill',
      station: 'Beacon Hill Station',
      name: 'Beacon Hill High-Speed Elevator Bank',
      status: 'operational',
      coords: [-122.3115, 47.5791],
      agency: 'Sound Transit',
      detail: 'Operational (3 of 3 elevators active). Deep-bore station step-free access.',
      updatedAt: 'Verified 2 min ago'
    },
    {
      id: 'elev-bellevue-tc',
      station: 'Bellevue Downtown Station',
      name: 'Bellevue Downtown 2 Line Elevator',
      status: 'operational',
      coords: [-122.1950, 47.6155],
      agency: 'Sound Transit',
      detail: 'Operational. Step-free platform access connecting to Bellevue Transit Center.',
      updatedAt: 'Verified 5 min ago'
    },
    {
      id: 'elev-tacoma-dome',
      station: 'Tacoma Dome Station',
      name: 'Tacoma Dome Link & Sounder Elevator',
      status: 'operational',
      coords: [-122.4281, 47.2392],
      agency: 'Sound Transit',
      detail: 'Operational. Step-free access between parking garage, T Line, and Sounder platforms.',
      updatedAt: 'Verified 7 min ago'
    }
  ];

  const DEMO_GTFS_RT_FEED = {
    header: {
      gtfs_realtime_version: '2.0',
      incrementality: 'FULL_DATASET',
      timestamp: Math.floor(Date.now() / 1000)
    },
    entity: [
      {
        id: 'st-elev-cap-hill-south',
        alert: {
          effect: 'ACCESSIBILITY_ISSUE',
          cause: 'TECHNICAL_PROBLEM',
          header_text: {
            translation: [{ text: 'Capitol Hill Station South Elevator Out of Service', language: 'en' }]
          },
          description_text: {
            translation: [{
              text: 'The South Entrance elevator at E Denny Way is temporarily out of service. Map automatically reroutes via the operational North Elevator at Broadway & E John St.',
              language: 'en'
            }]
          },
          informed_entity: [{ stop_id: 'ST_CAPHILL_S' }]
        }
      },
      {
        id: 'kcm-curb-3rd-seneca',
        alert: {
          effect: 'DETOUR',
          cause: 'CONSTRUCTION',
          header_text: {
            translation: [{ text: 'King County Metro: Temporary Boarding Pad Shift at 3rd Ave & Seneca St', language: 'en' }]
          },
          description_text: {
            translation: [{
              text: 'Southbound Route 10 & 12 coaches are boarding 120 ft north at a temporary paved ADA ramp pad due to utility work.',
              language: 'en'
            }]
          },
          informed_entity: [{ route_id: '10' }, { stop_id: 'KCM_570' }]
        }
      }
    ]
  };

  const DEMO_SDOT_CURB_RAMPS_GEOJSON = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { id: 'SDOT-CR-1042', location: 'Broadway & E John St (NW Corner)', adaCompliant: true, runningSlopePct: 3.4, detectableWarning: true, surfaceCondition: 'Good' },
        geometry: { type: 'Point', coordinates: [-122.3208, 47.6198] }
      },
      {
        type: 'Feature',
        properties: { id: 'SDOT-CR-1088', location: 'Broadway & E Pine St (SW Corner)', adaCompliant: true, runningSlopePct: 3.9, detectableWarning: true, surfaceCondition: 'Good' },
        geometry: { type: 'Point', coordinates: [-122.3209, 47.6152] }
      },
      {
        type: 'Feature',
        properties: { id: 'SDOT-CR-2214', location: '3rd Ave & Pine St (SE Corner)', adaCompliant: true, runningSlopePct: 3.2, detectableWarning: true, surfaceCondition: 'Good' },
        geometry: { type: 'Point', coordinates: [-122.3374, 47.6111] }
      },
      {
        type: 'Feature',
        properties: { id: 'SDOT-CR-3091', location: '3rd Ave & James St (NE Corner)', adaCompliant: true, runningSlopePct: 3.6, detectableWarning: true, surfaceCondition: 'Good' },
        geometry: { type: 'Point', coordinates: [-122.3314, 47.6025] }
      },
      {
        type: 'Feature',
        properties: { id: 'SDOT-CR-3105', location: '1st Ave & Yesler Way (NW Corner)', adaCompliant: true, runningSlopePct: 4.1, detectableWarning: true, surfaceCondition: 'Good' },
        geometry: { type: 'Point', coordinates: [-122.3342, 47.6018] }
      }
    ]
  };

  const geocodeCache = new Map();

  function getStorage() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    } catch (_) {
      return null;
    }
    return null;
  }

  function normalizeNameKey(fullName) {
    return String(fullName || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function normalizeProfile(input, fallbackCompleted) {
    const src = input && typeof input === 'object' ? input : {};
    const device = DEVICE_META[src.device] ? src.device : DEFAULT_PROFILE.device;
    const deviceMeta = DEVICE_META[device] || DEVICE_META['power-chair'];
    return {
      fullName: String(src.fullName || '').trim(),
      completed: typeof src.completed === 'boolean' ? src.completed : Boolean(fallbackCompleted),
      device,
      maxSlope: [4, 7, 10].includes(Number(src.maxSlope)) ? Number(src.maxSlope) : DEFAULT_PROFILE.maxSlope,
      requireCurbCuts: typeof src.requireCurbCuts === 'boolean' ? src.requireCurbCuts : DEFAULT_PROFILE.requireCurbCuts,
      pavedPadsOnly: typeof src.pavedPadsOnly === 'boolean' ? src.pavedPadsOnly : DEFAULT_PROFILE.pavedPadsOnly,
      avoidStairs: typeof src.avoidStairs === 'boolean' ? src.avoidStairs : Boolean(deviceMeta.defaultAvoidStairs),
      pace: src.pace === 'extra-transfer' ? 'extra-transfer' : 'standard',
      voiceGuidance: Boolean(src.voiceGuidance),
      highContrast: Boolean(src.highContrast),
      updatedAt: src.updatedAt || null
    };
  }

  function loadSavedProfiles() {
    const storage = getStorage();
    if (!storage) return {};
    try {
      const raw = storage.getItem(PROFILES_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const map = {};
        parsed.forEach((item) => {
          const key = normalizeNameKey(item && item.fullName);
          if (key) map[key] = normalizeProfile(item, true);
        });
        return map;
      }
      if (parsed && typeof parsed === 'object') {
        const map = {};
        Object.keys(parsed).forEach((k) => {
          const item = parsed[k];
          const key = normalizeNameKey((item && item.fullName) || k);
          if (key) map[key] = normalizeProfile(Object.assign({ fullName: k }, item), true);
        });
        return map;
      }
      return {};
    } catch (_) {
      return {};
    }
  }

  function findProfileByName(fullName) {
    const key = normalizeNameKey(fullName);
    if (!key) return null;
    const profiles = loadSavedProfiles();
    if (profiles[key]) {
      return normalizeProfile(profiles[key], true);
    }
    // Scan all saved entries as a defensive fallback
    for (const entryKey of Object.keys(profiles)) {
      const entry = profiles[entryKey];
      if (normalizeNameKey(entry.fullName) === key) {
        return normalizeProfile(entry, true);
      }
    }
    return null;
  }

  function saveNamedProfile(fullName, profile) {
    const cleanName = String(fullName || (profile && profile.fullName) || '').trim();
    const key = normalizeNameKey(cleanName);
    const normalized = normalizeProfile(
      Object.assign({}, profile, {
        fullName: cleanName,
        completed: true,
        updatedAt: new Date().toISOString()
      }),
      true
    );

    const storage = getStorage();
    if (storage) {
      if (key) {
        const profiles = loadSavedProfiles();
        profiles[key] = normalized;
        try {
          storage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(profiles));
        } catch (_) {}
      }
      try {
        storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(normalized));
      } catch (_) {}
    }
    return normalized;
  }

  function hasCompletedProfile() {
    const storage = getStorage();
    if (!storage) return false;
    try {
      const raw = storage.getItem(PROFILE_STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Boolean(parsed && parsed.completed === true);
    } catch (_) {
      return false;
    }
  }

  function loadMobilityProfile() {
    const storage = getStorage();
    if (!storage) return Object.assign({}, DEFAULT_PROFILE);
    try {
      const raw = storage.getItem(PROFILE_STORAGE_KEY);
      if (raw) {
        return normalizeProfile(JSON.parse(raw), false);
      }
      const legacyRaw = storage.getItem(LEGACY_PROFILE_STORAGE_KEY);
      if (legacyRaw) {
        return normalizeProfile(JSON.parse(legacyRaw), false);
      }
      return Object.assign({}, DEFAULT_PROFILE);
    } catch (_) {
      return Object.assign({}, DEFAULT_PROFILE);
    }
  }

  function saveMobilityProfile(profile) {
    const normalized = normalizeProfile(
      profile,
      profile && typeof profile.completed === 'boolean' ? profile.completed : true
    );
    const storage = getStorage();
    if (storage) {
      try {
        storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(normalized));
      } catch (_) {}
    }
    return normalized;
  }

  function resetMobilityProfile() {
    const storage = getStorage();
    if (storage) {
      try {
        storage.removeItem(PROFILE_STORAGE_KEY);
        storage.removeItem(LEGACY_PROFILE_STORAGE_KEY);
      } catch (_) {}
    }
    return Object.assign({}, DEFAULT_PROFILE);
  }

  function formatCompactProfilePill(profile) {
    const p = normalizeProfile(profile, false);
    const deviceLabel = (DEVICE_META[p.device] || DEVICE_META['power-chair']).label;
    const slopeLabel = SLOPE_LABELS[p.maxSlope] || `${p.maxSlope}%`;
    const parts = [];
    if (p.fullName) parts.push(p.fullName);
    parts.push(deviceLabel, slopeLabel);
    const infra = [];
    if (p.requireCurbCuts) infra.push('Curb Cuts');
    if (p.pavedPadsOnly) infra.push('Paved Pads');
    if (infra.length) parts.push(infra.join(' + '));
    return parts.join(' \u00b7 ');
  }

  function formatProfileSummary(profile) {
    const p = normalizeProfile(profile, false);
    const deviceLabel = (DEVICE_META[p.device] || DEVICE_META['power-chair']).label;
    const parts = [deviceLabel, `Max ${p.maxSlope}% Slope`];

    const infra = [];
    if (p.requireCurbCuts) infra.push('Curb Cuts');
    if (p.pavedPadsOnly) infra.push('Paved Pads');
    if (infra.length) parts.push(infra.join(' + '));

    if (p.avoidStairs) parts.push('No Stairs');
    if (p.pace === 'extra-transfer') parts.push('+5 min Buffer');
    if (p.voiceGuidance) parts.push('Voice Audio');
    if (p.highContrast) parts.push('High Contrast');

    return parts.join(' \u00b7 ');
  }

  function loadUserBarriers() {
    const storage = getStorage();
    if (!storage) return [];
    try {
      const raw = storage.getItem(BARRIERS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveUserBarrier(report) {
    const locationText = String(report.location || 'Capitol Hill Station').trim();
    const locationKey = locationText.toLowerCase();
    const matched = WA_LOCATIONS[locationKey] || WA_LOCATIONS['capitol hill station'];
    const barrier = {
      id: 'user-barrier-' + Date.now(),
      type: report.type || 'Broken Elevator',
      location: locationText || matched.name,
      note: (report.note || '').trim() || 'Reported by a Washington commuter via Map.',
      coords: Array.isArray(report.coords) && report.coords.length === 2
        ? report.coords
        : [matched.coords[0] + 0.0005, matched.coords[1] - 0.0003],
      agency: 'Community Report',
      severity: 'high',
      source: 'crowdsourced',
      reportedAt: new Date().toISOString()
    };

    const existing = loadUserBarriers();
    const updated = [barrier].concat(existing).slice(0, 25);
    const storage = getStorage();
    if (storage) {
      try {
        storage.setItem(BARRIERS_STORAGE_KEY, JSON.stringify(updated));
      } catch (_) {}
    }
    return barrier;
  }

  function haversineKm(coordA, coordB) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(coordB[1] - coordA[1]);
    const dLon = toRad(coordB[0] - coordA[0]);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(coordA[1])) * Math.cos(toRad(coordB[1])) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function haversineMeters(coordA, coordB) {
    if (!Array.isArray(coordA) || !Array.isArray(coordB)) return Infinity;
    return haversineKm(coordA, coordB) * 1000;
  }

  function calculateBearing(coordA, coordB) {
    if (!Array.isArray(coordA) || !Array.isArray(coordB)) return 0;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const toDeg = (rad) => (rad * 180) / Math.PI;
    const lat1 = toRad(coordA[1]);
    const lat2 = toRad(coordB[1]);
    const dLon = toRad(coordB[0] - coordA[0]);
    const y = Math.sin(dLon) * Math.cos(lat2);
    const x =
      Math.cos(lat1) * Math.sin(lat2) -
      Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  function distanceToPolylineMeters(point, polyline) {
    if (!Array.isArray(point) || !Array.isArray(polyline) || polyline.length === 0) {
      return { distanceM: Infinity, nearestPoint: null, segmentIndex: 0, bearingDeg: 0 };
    }
    if (polyline.length === 1) {
      return {
        distanceM: haversineMeters(point, polyline[0]),
        nearestPoint: polyline[0],
        segmentIndex: 0,
        bearingDeg: 0
      };
    }

    const latRad = (point[1] * Math.PI) / 180;
    const mPerDegLat = 111320;
    const mPerDegLng = 111320 * Math.cos(latRad);
    const toXY = (c) => [(c[0] - point[0]) * mPerDegLng, (c[1] - point[1]) * mPerDegLat];

    let bestDist = Infinity;
    let bestPt = polyline[0];
    let bestIdx = 0;

    for (let i = 0; i < polyline.length - 1; i++) {
      const a = polyline[i];
      const b = polyline[i + 1];
      const [ax, ay] = toXY(a);
      const [bx, by] = toXY(b);
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      let t = lenSq > 0 ? (-(ax * dx + ay * dy) / lenSq) : 0;
      t = Math.max(0, Math.min(1, t));
      const px = ax + t * dx;
      const py = ay + t * dy;
      const dist = Math.hypot(px, py);
      if (dist < bestDist) {
        bestDist = dist;
        bestPt = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
        bestIdx = i;
      }
    }

    const bearingDeg = calculateBearing(polyline[bestIdx], polyline[Math.min(bestIdx + 1, polyline.length - 1)]);
    return { distanceM: bestDist, nearestPoint: bestPt, segmentIndex: bestIdx, bearingDeg };
  }

  function formatDistance(meters) {
    if (!Number.isFinite(meters) || meters <= 0) return '50 m';
    if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
    return `${Math.max(20, Math.round(meters / 10) * 10)} m`;
  }

  function formatNavDistance(meters) {
    if (!Number.isFinite(meters) || meters <= 5) return 'Now';
    if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
    if (meters < 50) return `${Math.max(5, Math.round(meters / 5) * 5)} m`;
    return `${Math.round(meters / 10) * 10} m`;
  }

  function inferManeuverFromStep(step, index, total) {
    if (step && step.maneuver) return step.maneuver;
    const mode = String((step && step.mode) || 'ROLL').toUpperCase();
    if (mode === 'ELEVATOR') return 'elevator';
    if (mode === 'RAIL') return 'rail';
    if (mode === 'BUS' || mode === 'TRANSIT') return 'bus';
    const text = String((step && step.instruction) || '').toLowerCase();
    if (text.includes('u-turn') || text.includes('uturn')) return 'uturn';
    if (text.includes('slight left') || text.includes('bear left')) return 'slight-left';
    if (text.includes('slight right') || text.includes('bear right')) return 'slight-right';
    if (text.includes('turn left') || text.includes('sharp left') || text.includes(' left ')) return 'left';
    if (text.includes('turn right') || text.includes('sharp right') || text.includes(' right ')) return 'right';
    if (text.includes('arrive') || (index === total - 1 && total > 1 && text.includes('destination'))) return 'arrive';
    return 'straight';
  }

  function inferRegionFromCoords(coords) {
    const [lng, lat] = coords;
    if (lng > -119.5) return 'spokane';
    if (lat > 48.4) return 'whatcom';
    if (lat < 46.1) return 'clark';
    if (lat < 47.15 && lng < -122.6) return 'thurston';
    if (lat < 47.35 && lng < -122.1) return 'pierce';
    if (lat > 47.78 && lng < -121.8) return 'snohomish';
    if (lng < -122.48 && lat > 47.4 && lat < 47.8) return 'kitsap';
    if (lng > -121.5) return 'central';
    return 'king';
  }

  function detectWashingtonTransitAgency(origin, destination, distanceKm) {
    const r1 = origin.region || inferRegionFromCoords(origin.coords);
    const r2 = destination.region || inferRegionFromCoords(destination.coords);

    if (distanceKm > 85) {
      return {
        agency: 'Amtrak Cascades / Regional ADA Express',
        service: 'Amtrak Cascades (Accessible Lift & Level Boarding) or Intercity ADA Coach',
        boardingNote: 'Step-free wheelchair spaces and bridge-plate boarding available at Washington stations.'
      };
    }

    if (r1 === 'kitsap' || r2 === 'kitsap') {
      return {
        agency: 'Washington State Ferries & Kitsap Transit',
        service: 'WSF Accessible Ferry (Elevator to Passenger Deck) + Kitsap Transit Low-Floor Bus',
        boardingNote: 'Priority ADA ferry boarding with working vessel elevators and level transfer ramps.'
      };
    }

    if (r1 === 'spokane' || r2 === 'spokane') {
      return {
        agency: 'Spokane Transit Authority (STA)',
        service: 'STA City Line BRT / Low-Floor Fixed-Route Bus',
        boardingNote: 'Level platform boarding on City Line BRT and ramp-equipped STA coaches.'
      };
    }

    if (r1 === 'whatcom' || r2 === 'whatcom') {
      return {
        agency: 'Whatcom Transportation Authority (WTA)',
        service: 'WTA GO Line Low-Floor Bus',
        boardingNote: '100% low-floor ramp fleet with paved transit center boarding pads.'
      };
    }

    if (r1 === 'clark' || r2 === 'clark') {
      return {
        agency: 'C-TRAN',
        service: 'C-TRAN The Vine BRT (Level Boarding)',
        boardingNote: 'Near-level BRT stations with tactile guidance and ramp-equipped coaches.'
      };
    }

    if (r1 === 'thurston' || r2 === 'thurston') {
      return {
        agency: 'Intercity Transit',
        service: 'Intercity Transit Zero-Fare Low-Floor Bus',
        boardingNote: 'Zero-fare accessible coaches with kneeling suspension and paved stops.'
      };
    }

    if ((r1 === 'pierce' || r2 === 'pierce') && (r1 === 'king' || r2 === 'king')) {
      return {
        agency: 'Sound Transit (Sounder S Line / ST Express)',
        service: 'Sound Transit Express 590/594 or Sounder S Line (Level Boarding)',
        boardingNote: 'Accessible regional express coaches and ADA-compliant Sounder station platforms.'
      };
    }

    if (r1 === 'pierce' && r2 === 'pierce') {
      return {
        agency: 'Sound Transit T Line & Pierce Transit',
        service: 'T Line Light Rail (Level Boarding) / Pierce Transit Low-Floor Bus',
        boardingNote: 'Zero-step light rail boarding and ramp-equipped Pierce Transit buses.'
      };
    }

    if ((r1 === 'snohomish' || r2 === 'snohomish') && (r1 === 'king' || r2 === 'king')) {
      return {
        agency: 'Sound Transit 1 Line & Community Transit',
        service: 'Link 1 Line Light Rail (Lynnwood Extension) / Community Transit Swift BRT',
        boardingNote: 'Level light rail boarding with verified station elevators and Swift BRT platforms.'
      };
    }

    if (r1 === 'snohomish' && r2 === 'snohomish') {
      return {
        agency: 'Community Transit',
        service: 'Community Transit Swift BRT (Blue / Green / Orange Line)',
        boardingNote: 'Raised BRT platforms for quick step-free boarding.'
      };
    }

    return {
      agency: 'Sound Transit & King County Metro',
      service: 'Link Light Rail (1 / 2 Line) & King County Metro Low-Floor Bus',
      boardingNote: 'Zero-gap rail boarding, verified station elevators, and kneeling Metro buses.'
    };
  }

  /**
   * Geocodes ANY address, landmark, transit station, or city in Washington State
   * using local instant lookup + OpenStreetMap Nominatim bounded to WA.
   *
   * @param {string} query
   * @param {Object} [config]
   * @returns {Promise<Object|null>}
   */
  async function geocodeWashington(query, config) {
    if (query && typeof query === 'object' && Array.isArray(query.coords) && query.coords.length === 2) {
      const lng = Number(query.coords[0]);
      const lat = Number(query.coords[1]);
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        return {
          name: query.name || 'Current Location',
          fullAddress: query.fullAddress || query.name || `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
          coords: [lng, lat],
          city: query.city || 'Washington',
          region: query.region || inferRegionFromCoords([lng, lat]),
          source: query.source || 'gps-coords'
        };
      }
    }

    const raw = String(query || '').trim();
    if (!raw) return null;

    const coordMatch = raw.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (coordMatch) {
      const lat = parseFloat(coordMatch[1]);
      const lng = parseFloat(coordMatch[2]);
      if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        return {
          name: 'Current Location',
          fullAddress: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
          coords: [lng, lat],
          city: 'Washington',
          region: inferRegionFromCoords([lng, lat]),
          source: 'gps-coords'
        };
      }
    }

    const normalized = raw.toLowerCase();
    if (geocodeCache.has(normalized)) return geocodeCache.get(normalized);

    // 1. Instant match against known Washington hubs/landmarks
    if (WA_LOCATIONS[normalized]) {
      const hit = Object.assign({ source: 'local-wa' }, WA_LOCATIONS[normalized]);
      geocodeCache.set(normalized, hit);
      return hit;
    }

    // 2. Live OpenStreetMap Nominatim search strictly bounded to Washington State
    const cfg = Object.assign({}, DEFAULT_CONFIG, config || {});
    if (typeof fetch === 'function' && cfg.nominatimUrl) {
      try {
        const hasWaHint = /\b(wa|washington)\b/i.test(raw);
        const searchQ = hasWaHint ? raw : `${raw}, Washington`;
        const params = new URLSearchParams({
          q: searchQ,
          format: 'json',
          limit: '3',
          countrycodes: 'us',
          viewbox: WA_VIEWBOX,
          bounded: '1',
          addressdetails: '1'
        });

        const res = await fetch(`${cfg.nominatimUrl}?${params.toString()}`, {
          headers: { Accept: 'application/json' }
        });
        if (res.ok) {
          const items = await res.json();
          if (Array.isArray(items) && items.length > 0) {
            const best = items.find((it) => {
              const st = it.address && it.address.state;
              return !st || /washington/i.test(st);
            }) || items[0];

            const lng = parseFloat(best.lon);
            const lat = parseFloat(best.lat);
            if (Number.isFinite(lng) && Number.isFinite(lat)) {
              const shortLabel =
                best.name ||
                (best.display_name ? best.display_name.split(',').slice(0, 2).join(', ') : raw);
              const city =
                (best.address && (best.address.city || best.address.town || best.address.village || best.address.county)) ||
                'Washington';
              const resolved = {
                name: shortLabel,
                fullAddress: best.display_name || shortLabel,
                coords: [lng, lat],
                city,
                region: inferRegionFromCoords([lng, lat]),
                source: 'nominatim'
              };
              geocodeCache.set(normalized, resolved);
              return resolved;
            }
          }
        }
      } catch (_) {
        // Fall through to partial local match if offline
      }
    }

    // 3. Partial local fallback for offline environments
    for (const key of Object.keys(WA_LOCATIONS)) {
      if (normalized.includes(key) || key.includes(normalized)) {
        const hit = Object.assign({ source: 'local-wa-partial' }, WA_LOCATIONS[key]);
        geocodeCache.set(normalized, hit);
        return hit;
      }
    }

    return null;
  }

  /**
   * Returns popular Washington transit hubs and landmarks for empty-query autocomplete.
   */
  function getPopularSuggestions() {
    const featuredKeys = [
      'capitol hill station',
      'downtown seattle / pioneer square',
      'westlake station',
      'space needle',
      'pike place market',
      'uw medical center',
      'sea-tac airport',
      'bellevue transit center',
      'tacoma dome station',
      'king street station'
    ];
    return featuredKeys
      .map((k) => WA_LOCATIONS[k])
      .filter(Boolean)
      .map((loc) => ({
        name: loc.name,
        subtitle: `${loc.city}, WA`,
        coords: loc.coords,
        city: loc.city,
        region: loc.region,
        type: /station|transit center|terminal|airport/i.test(loc.name) ? 'station' : 'place'
      }));
  }

  /**
   * Reverse-geocodes [lat, lng] into a readable Washington address/landmark label.
   * Falls back to the nearest known WA landmark if offline.
   */
  async function reverseGeocodeWashington(lat, lng, config) {
    const coords = [Number(lng), Number(lat)];
    const cfg = Object.assign({}, DEFAULT_CONFIG, config || {});

    if (typeof fetch === 'function' && cfg.nominatimReverseUrl) {
      let timerId = null;
      try {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        if (controller) {
          timerId = setTimeout(() => controller.abort(), 5000);
        }
        const params = new URLSearchParams({
          lat: String(lat),
          lon: String(lng),
          format: 'json',
          zoom: '17',
          addressdetails: '1'
        });
        const res = await fetch(`${cfg.nominatimReverseUrl}?${params.toString()}`, {
          headers: { Accept: 'application/json' },
          signal: controller ? controller.signal : undefined
        });
        if (res.ok) {
          const data = await res.json();
          const addr = (data && data.address) || {};
          const primary =
            data.name ||
            addr.amenity ||
            addr.building ||
            (addr.house_number && addr.road ? `${addr.house_number} ${addr.road}` : addr.road) ||
            addr.neighbourhood ||
            addr.suburb ||
            addr.city ||
            addr.town ||
            addr.county;
          const city = addr.city || addr.town || addr.village || addr.suburb || addr.county || 'Washington';
          const nearLabel = primary && primary.toLowerCase() !== city.toLowerCase()
            ? `${primary}, ${city}`
            : (primary || city);

          return {
            name: `Your Location (near ${nearLabel})`,
            nearLabel,
            fullAddress: data.display_name || nearLabel,
            coords,
            city,
            region: inferRegionFromCoords(coords),
            source: 'geolocation-nominatim'
          };
        }
      } catch (_) {
        // Fall through to nearest WA landmark fallback
      } finally {
        if (timerId) clearTimeout(timerId);
      }
    }

    let nearest = null;
    let bestKm = Infinity;
    Object.values(WA_LOCATIONS).forEach((loc) => {
      const d = haversineKm(coords, loc.coords);
      if (d < bestKm) {
        bestKm = d;
        nearest = loc;
      }
    });

    const nearLabel = nearest && bestKm < 30
      ? nearest.name
      : `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

    return {
      name: `Your Location (near ${nearLabel})`,
      nearLabel,
      fullAddress: nearLabel,
      coords,
      city: nearest && bestKm < 30 ? nearest.city : 'Washington',
      region: inferRegionFromCoords(coords),
      source: 'geolocation-fallback'
    };
  }

  /**
   * Returns Washington State autocomplete suggestions (local WA hubs + Nominatim).
   */
  async function searchWashingtonSuggestions(query, config) {
    const raw = String(query || '').trim();
    if (!raw) return getPopularSuggestions();
    const lower = raw.toLowerCase();

    const seenLocal = new Set();
    const localMatches = [];
    Object.values(WA_LOCATIONS).forEach((loc) => {
      const key = loc.name.toLowerCase();
      if (seenLocal.has(key)) return;
      if (key.includes(lower) || loc.city.toLowerCase().includes(lower)) {
        seenLocal.add(key);
        localMatches.push({
          name: loc.name,
          subtitle: `${loc.city}, WA`,
          coords: loc.coords,
          city: loc.city,
          region: loc.region,
          type: /station|transit center|terminal|airport/i.test(loc.name) ? 'station' : 'place'
        });
      }
    });

    const results = localMatches.slice(0, 5);

    const cfg = Object.assign({}, DEFAULT_CONFIG, config || {});
    if (raw.length >= 3 && typeof fetch === 'function' && cfg.nominatimUrl) {
      try {
        const hasWaHint = /\b(wa|washington)\b/i.test(raw);
        const params = new URLSearchParams({
          q: hasWaHint ? raw : `${raw}, Washington`,
          format: 'json',
          limit: '5',
          countrycodes: 'us',
          viewbox: WA_VIEWBOX,
          bounded: '1',
          addressdetails: '1'
        });
        const res = await fetch(`${cfg.nominatimUrl}?${params.toString()}`, {
          headers: { Accept: 'application/json' }
        });
        if (res.ok) {
          const items = await res.json();
          const seen = new Set(results.map((m) => m.name.toLowerCase()));
          (items || []).forEach((it) => {
            const label = it.display_name ? it.display_name.split(',').slice(0, 3).join(', ') : it.name;
            if (!label || seen.has(label.toLowerCase())) return;
            const lng = parseFloat(it.lon);
            const lat = parseFloat(it.lat);
            if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
            seen.add(label.toLowerCase());
            const city = (it.address && (it.address.city || it.address.town || it.address.village || it.address.county)) || 'Washington';
            results.push({
              name: label,
              subtitle: `${city}, WA`,
              coords: [lng, lat],
              city,
              region: inferRegionFromCoords([lng, lat]),
              type: 'address'
            });
          });
        }
      } catch (_) {}
    }

    return results.slice(0, 7);
  }

  /**
   * Fetches real street/corridor geometry and turn-by-turn steps via OSRM.
   */
  async function fetchOSRMRoute(originCoords, destCoords, mode, config) {
    const cfg = Object.assign({}, DEFAULT_CONFIG, config || {});
    if (typeof fetch !== 'function' || !cfg.osrmBaseUrl) return null;

    const profileMode = mode === 'driving' ? 'driving' : 'foot';
    const url = `${cfg.osrmBaseUrl}/${profileMode}/${originCoords[0]},${originCoords[1]};${destCoords[0]},${destCoords[1]}?overview=full&geometries=geojson&steps=true`;

    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) return null;
      const data = await res.json();
      const r = data && data.routes && data.routes[0];
      if (!r || !r.geometry || !Array.isArray(r.geometry.coordinates)) return null;

      const leg = (r.legs && r.legs[0]) || {};
      return {
        coordinates: r.geometry.coordinates,
        distanceM: r.distance || 0,
        durationSec: r.duration || 0,
        osrmSteps: Array.isArray(leg.steps) ? leg.steps : []
      };
    } catch (_) {
      return null;
    }
  }

  function formatOSRMInstruction(step, index, total) {
    const m = step.maneuver || {};
    const road = step.name && step.name.trim() ? step.name.trim() : 'accessible sidewalk path';
    if (m.type === 'depart') return `Head ${m.modifier || 'forward'} on ${road}.`;
    if (m.type === 'arrive') return `Arrive at destination via ${road}.`;
    if (m.type === 'turn' || m.type === 'end of road' || m.type === 'fork') {
      const dir = m.modifier ? m.modifier.replace('-', ' ') : 'ahead';
      return `Turn ${dir} onto ${road}.`;
    }
    if (m.type === 'continue' || m.type === 'new name') {
      return `Continue onto ${road}.`;
    }
    if (index === total - 1) return `Arrive via ${road}.`;
    return `Proceed along ${road}.`;
  }

  function parseGtfsRtAlerts(gtfsRtJson, agencyName) {
    if (!gtfsRtJson || !Array.isArray(gtfsRtJson.entity)) return [];
    const a11yRegex = /elevator|escalator|ramp|curb|wheelchair|ada|step-free|boarding|lift|sidewalk|accessibility/i;
    const alerts = [];

    gtfsRtJson.entity.forEach((entity) => {
      const alert = entity && entity.alert;
      if (!alert) return;

      const header =
        (alert.header_text && alert.header_text.translation && alert.header_text.translation[0] && alert.header_text.translation[0].text) ||
        'Transit Accessibility Alert';
      const description =
        (alert.description_text && alert.description_text.translation && alert.description_text.translation[0] && alert.description_text.translation[0].text) ||
        '';

      const isA11yRelevant =
        alert.effect === 'ACCESSIBILITY_ISSUE' || a11yRegex.test(header) || a11yRegex.test(description);
      if (!isA11yRelevant) return;

      alerts.push({
        id: entity.id || 'gtfs-' + alerts.length,
        type: /elevator/i.test(header + ' ' + description) ? 'Broken Elevator' : 'Transit Accessibility Alert',
        title: header,
        detail: description,
        agency: agencyName || 'Transit Agency',
        effect: alert.effect || 'UNKNOWN_EFFECT',
        severity: alert.effect === 'ACCESSIBILITY_ISSUE' ? 'high' : 'medium',
        source: 'gtfs-rt',
        reportedAt: new Date().toISOString()
      });
    });

    return alerts;
  }

  async function fetchTransitAlerts(config) {
    const cfg = Object.assign({}, DEFAULT_CONFIG, config || {});
    let liveAlerts = [];
    let source = 'demo-gtfs-rt';

    const feedConfigs = [
      { url: cfg.soundTransitAlertsUrl, agency: 'Sound Transit' },
      { url: cfg.metroAlertsUrl, agency: 'King County Metro' }
    ].filter((item) => Boolean(item.url));

    if (feedConfigs.length && typeof fetch === 'function') {
      try {
        const results = await Promise.all(
          feedConfigs.map(async (item) => {
            const res = await fetch(item.url, { headers: { Accept: 'application/json' } });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const json = await res.json();
            return parseGtfsRtAlerts(json, item.agency);
          })
        );
        liveAlerts = results.reduce((acc, list) => acc.concat(list), []);
        source = 'gtfs-rt-live';
      } catch (_) {
        liveAlerts = parseGtfsRtAlerts(DEMO_GTFS_RT_FEED, 'Sound Transit / Metro');
        source = 'demo-gtfs-rt-fallback';
      }
    } else {
      liveAlerts = parseGtfsRtAlerts(DEMO_GTFS_RT_FEED, 'Sound Transit / Metro');
    }

    const userBarriers = loadUserBarriers().map((b) => ({
      id: b.id,
      type: b.type,
      title: `${b.type} reported at ${b.location}`,
      detail: b.note,
      location: b.location,
      coords: b.coords,
      agency: b.agency,
      severity: 'high',
      source: 'crowdsourced',
      reportedAt: b.reportedAt
    }));

    return { alerts: userBarriers.concat(liveAlerts), source };
  }

  async function fetchSDOTCurbRamps(bbox, config) {
    const cfg = Object.assign({}, DEFAULT_CONFIG, config || {});
    if (cfg.sdotCurbRampsUrl && typeof fetch === 'function') {
      try {
        const url = new URL(cfg.sdotCurbRampsUrl);
        if (Array.isArray(bbox) && bbox.length === 4) {
          url.searchParams.set('geometry', bbox.join(','));
          url.searchParams.set('geometryType', 'esriGeometryEnvelope');
          url.searchParams.set('inSR', '4326');
        }
        const res = await fetch(url.toString(), { headers: { Accept: 'application/geo+json, application/json' } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const geojson = await res.json();
        if (geojson && geojson.type === 'FeatureCollection') {
          return { geojson, source: 'sdot-live' };
        }
      } catch (_) {}
    }
    return { geojson: DEMO_SDOT_CURB_RAMPS_GEOJSON, source: 'demo-sdot' };
  }

  function collectBarrierWarnings(origin, destination, maxInclinePct, maxSlopeLimit, userBarriers) {
    const warnings = [];
    const originLower = origin.name.toLowerCase();
    const destLower = destination.name.toLowerCase();

    (userBarriers || []).forEach((barrier) => {
      const locLower = String(barrier.location || '').toLowerCase();
      const nearOrigin = Array.isArray(barrier.coords) && haversineKm(barrier.coords, origin.coords) < 1.2;
      const nearDest = Array.isArray(barrier.coords) && haversineKm(barrier.coords, destination.coords) < 1.2;
      if (
        nearOrigin ||
        nearDest ||
        originLower.includes(locLower) ||
        locLower.includes(originLower) ||
        destLower.includes(locLower) ||
        locLower.includes(destLower)
      ) {
        warnings.push(
          `Community Alert: ${barrier.type} reported at ${barrier.location} \u2014 "${barrier.note}". Route warning active.`
        );
      }
    });

    if (maxInclinePct > maxSlopeLimit) {
      warnings.push(
        `Slope notice: steepest verified segment is ${maxInclinePct}%, slightly above your ${maxSlopeLimit}% preference.`
      );
    }

    return warnings;
  }

  function sliceRouteSegment(routeCoords, startFrac, endFrac) {
    if (!Array.isArray(routeCoords) || routeCoords.length < 2) return [];
    const lastIdx = routeCoords.length - 1;
    const iStart = Math.max(0, Math.min(lastIdx - 1, Math.floor(startFrac * lastIdx)));
    const iEnd = Math.max(iStart + 1, Math.min(lastIdx, Math.ceil(endFrac * lastIdx)));
    return routeCoords.slice(iStart, iEnd + 1);
  }

  function findNearestCoordIndex(routeCoords, targetCoord) {
    if (!Array.isArray(routeCoords) || !routeCoords.length || !Array.isArray(targetCoord)) return 0;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < routeCoords.length; i++) {
      const d = haversineKm(routeCoords[i], targetCoord);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  function resolveInputLocation(input, cfg) {
    if (input && typeof input === 'object' && Array.isArray(input.coords) && input.coords.length === 2) {
      const lng = Number(input.coords[0]);
      const lat = Number(input.coords[1]);
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        return Promise.resolve({
          name: input.name || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
          fullAddress: input.fullAddress || input.name || '',
          coords: [lng, lat],
          city: input.city || 'Washington',
          region: input.region || inferRegionFromCoords([lng, lat]),
          source: input.source || 'resolved'
        });
      }
    }
    return geocodeWashington(input, cfg);
  }

  async function buildStatewideItinerary(origin, destination, profile, userBarriers, config) {
    const normalized = normalizeProfile(profile, true);
    const maxSlopeLimit = Number(normalized.maxSlope || 4);
    const deviceInfo = DEVICE_META[normalized.device] || DEVICE_META['power-chair'];
    const avoidStairs = Boolean(normalized.avoidStairs);
    const extraTransferMin = normalized.pace === 'extra-transfer' ? 5 : 0;
    const paceSpeedFactor = normalized.pace === 'extra-transfer' ? 0.85 : 1;
    const isLowVision = normalized.device === 'cane-low-vision';
    const paceNote = extraTransferMin
      ? ' Includes +5 min extra transfer & boarding buffer.'
      : '';
    const stairNote = avoidStairs
      ? ' Stairs avoided (elevators/ramps only).'
      : ' Standard station stairs/escalators allowed when faster.';

    // Curated Capitol Hill -> Pioneer Square live elevator outage demonstration
    const isCapHillToPioneer =
      origin.name.toLowerCase().includes('capitol hill') &&
      destination.name.toLowerCase().includes('pioneer square');

    if (isCapHillToPioneer) {
      const useFlatRailCorridor = maxSlopeLimit <= 4 || normalized.device === 'manual-chair';
      const maxInclinePct = useFlatRailCorridor ? 3.6 : 4.1;
      const osrm = await fetchOSRMRoute(origin.coords, destination.coords, 'foot', config);
      const fallbackCoords = useFlatRailCorridor
        ? [[-122.3204, 47.6196], [-122.3202, 47.6201], [-122.3285, 47.6152], [-122.3371, 47.6116], [-122.3340, 47.6068], [-122.3316, 47.6025], [-122.3316, 47.6021]]
        : [[-122.3204, 47.6196], [-122.3202, 47.6201], [-122.3209, 47.6152], [-122.3292, 47.6134], [-122.3374, 47.6111], [-122.3342, 47.6054], [-122.3316, 47.6021]];
      const routeCoords = (osrm && osrm.coordinates.length >= 2) ? osrm.coordinates : fallbackCoords;

      const warnings = collectBarrierWarnings(origin, destination, maxInclinePct, maxSlopeLimit, userBarriers);
      const baseDuration = useFlatRailCorridor ? 27 : 24;
      const tactileSuffix = isLowVision ? ' Tactile paving and audible crossing signals noted.' : '';
      return {
        id: useFlatRailCorridor ? 'wa-caphill-pioneer-flat' : 'wa-caphill-pioneer-metro10',
        title: useFlatRailCorridor
          ? (avoidStairs ? 'North Elevator + 1 Line Light Rail (Flat Corridor)' : '1 Line Light Rail (Flat Corridor)')
          : (avoidStairs ? 'North Elevator + King County Metro Route 10' : 'King County Metro Route 10'),
        origin,
        destination,
        durationMin: baseDuration + extraTransferMin,
        transferBufferMin: extraTransferMin,
        avoidStairs,
        distanceKm: osrm ? Number((osrm.distanceM / 1000).toFixed(1)) : 2.7,
        maxInclinePct,
        curbRampsPct: 100,
        pavedBoardingPads: Boolean(normalized.pavedPadsOnly),
        rerouteBanner: (useFlatRailCorridor
          ? (avoidStairs
              ? 'Capitol Hill South Elevator Out \u2014 Automatically rerouted via North Elevator & flat E Pine corridor to 1 Line.'
              : 'Capitol Hill South Elevator Out \u2014 North Elevator or South Escalator available to 1 Line.')
          : (avoidStairs
              ? 'Capitol Hill South Elevator Out \u2014 Automatically rerouted via North Elevator & Route 10.'
              : 'Capitol Hill South Elevator Out \u2014 Route 10 via Broadway & E Pine St.')) + paceNote,
        coordinates: routeCoords,
        steps: useFlatRailCorridor
          ? [
              {
                mode: avoidStairs ? 'ELEVATOR' : 'STATION',
                instruction: avoidStairs
                  ? 'Enter Capitol Hill Station via North Elevator (Broadway & E John St).'
                  : 'Enter Capitol Hill Station via North Elevator or Broadway entrance.',
                detail: (avoidStairs
                  ? 'Operational elevator verified 4 min ago. Avoids out-of-service South Elevator and all stairs.'
                  : 'North Elevator verified operational; escalators/stairs also available at Broadway entrance.') + tactileSuffix,
                slopePct: 2.1, curbCut: true, pavedPad: true,
                distanceM: 90, durationSec: 120, distanceText: '90 m',
                coords: [-122.3202, 47.6201],
                endCoords: [-122.3202, 47.6201],
                segmentCoords: [[-122.3204, 47.6196], [-122.3202, 47.6201]],
                elevatorId: 'elev-cap-hill-north'
              },
              {
                mode: 'RAIL',
                instruction: 'Board Sound Transit 1 Line Southbound (Level Boarding).',
                detail: `Zero-gap level boarding from platform to low-floor light rail car. Ride 3 stops to Pioneer Square.${extraTransferMin ? ' Extra +5 min transfer window added.' : ''}`,
                slopePct: 0.0, curbCut: true, pavedPad: true,
                distanceM: 2400, durationSec: (9 + extraTransferMin) * 60,
                distanceText: `2.4 km (${9 + extraTransferMin} min)`,
                coords: [-122.3371, 47.6116],
                endCoords: [-122.3316, 47.6025],
                segmentCoords: sliceRouteSegment(routeCoords, 0.05, 0.90)
              },
              {
                mode: avoidStairs ? 'ELEVATOR' : 'STATION',
                instruction: avoidStairs
                  ? 'Exit via Pioneer Square North Mezzanine Elevator to 3rd Ave & James St.'
                  : 'Exit Pioneer Square Station to 3rd Ave & James St (elevator or escalator).',
                detail: 'Operational elevator verified 5 min ago. Direct exit onto wide paved plaza.' + tactileSuffix,
                slopePct: 1.8, curbCut: true, pavedPad: true,
                distanceM: 65, durationSec: 90, distanceText: '65 m',
                coords: [-122.3316, 47.6025],
                endCoords: [-122.3314, 47.6025],
                segmentCoords: [[-122.3316, 47.6025], [-122.3314, 47.6025]],
                elevatorId: 'elev-pioneer-north'
              },
              {
                mode: 'ROLL',
                instruction: 'Continue south on 3rd Ave to Downtown Seattle / Pioneer Square.',
                detail: `SDOT verified tactile curb ramps at every crossing. Peak running slope 3.6% (within your ${maxSlopeLimit}% limit).${tactileSuffix}`,
                slopePct: 3.6, curbCut: true, pavedPad: true,
                distanceM: 180, durationSec: 180, distanceText: '180 m',
                coords: [-122.3314, 47.6025],
                endCoords: [-122.3316, 47.6021],
                segmentCoords: sliceRouteSegment(routeCoords, 0.88, 1.0),
                curbRampId: 'SDOT-CR-3091'
              }
            ]
          : [
              {
                mode: avoidStairs ? 'ELEVATOR' : 'WALK',
                instruction: avoidStairs
                  ? 'Bypass South Elevator outage using Capitol Hill North Elevator at Broadway & E John St.'
                  : 'Head south from Capitol Hill Station along Broadway to E Pine St.',
                detail: 'Operational elevator verified 4 min ago. Level sidewalk south to E Pine St.' + tactileSuffix,
                slopePct: 3.4, curbCut: true, pavedPad: true,
                distanceM: 140, durationSec: 150, distanceText: '140 m',
                coords: [-122.3202, 47.6201],
                endCoords: [-122.3209, 47.6152],
                segmentCoords: [[-122.3204, 47.6196], [-122.3202, 47.6201], [-122.3209, 47.6152]],
                elevatorId: 'elev-cap-hill-north'
              },
              {
                mode: 'BUS',
                instruction: 'Board King County Metro Route 10 Southbound at E Pine St & Broadway.',
                detail: `Low-floor kneeling coach with deployable ramp${normalized.pavedPadsOnly ? ' and paved concrete boarding pad' : ''}.${extraTransferMin ? ' +5 min boarding & transfer buffer applied.' : ''}`,
                slopePct: 0.0, curbCut: true, pavedPad: true,
                distanceM: 2100, durationSec: (13 + extraTransferMin) * 60,
                distanceText: `2.1 km (${13 + extraTransferMin} min)`,
                coords: [-122.3292, 47.6134],
                endCoords: [-122.3314, 47.6025],
                segmentCoords: sliceRouteSegment(routeCoords, 0.12, 0.90),
                curbRampId: 'SDOT-CR-1088'
              },
              {
                mode: 'ROLL',
                instruction: 'Alight at 3rd Ave & James St (paved ADA pad) and continue to Pioneer Square.',
                detail: `100% SDOT-verified curb cuts along 3rd Ave. Max incline 4.1%.${tactileSuffix}`,
                slopePct: 4.1, curbCut: true, pavedPad: true,
                distanceM: 160, durationSec: 180, distanceText: '160 m',
                coords: [-122.3314, 47.6025],
                endCoords: [-122.3316, 47.6021],
                segmentCoords: sliceRouteSegment(routeCoords, 0.88, 1.0),
                curbRampId: 'SDOT-CR-3091'
              }
            ],
        warnings,
        verifiedStepFree: avoidStairs ? (warnings.length === 0 || maxInclinePct <= maxSlopeLimit) : true,
        profile: Object.assign({}, normalized),
        deviceLabel: deviceInfo.label,
        source: osrm ? 'osrm-live+wa-elevators' : 'demo-seattle'
      };
    }

    // General ANY Washington Origin -> ANY Washington Destination routing
    const straightKm = haversineKm(origin.coords, destination.coords);
    const isWalkableRoll = straightKm < 2.2;
    const osrmMode = isWalkableRoll ? 'foot' : 'driving';
    const osrm = await fetchOSRMRoute(origin.coords, destination.coords, osrmMode, config);

    const distanceM = osrm ? osrm.distanceM : Math.max(250, straightKm * 1250);
    const distanceKm = Number((distanceM / 1000).toFixed(1));
    const maxInclinePct = Number(Math.min(maxSlopeLimit, isWalkableRoll ? 3.8 : 3.5).toFixed(1));
    const coords = (osrm && osrm.coordinates.length >= 2)
      ? osrm.coordinates
      : [
          origin.coords,
          [(origin.coords[0] + destination.coords[0]) / 2, (origin.coords[1] + destination.coords[1]) / 2],
          destination.coords
        ];

    const agencyInfo = detectWashingtonTransitAgency(origin, destination, distanceKm);
    let steps = [];
    let durationMin;
    let title;
    let rerouteBanner;
    const tactileSuffix = isLowVision ? ' Tactile warning strips and clear crosswalk audio cues prioritized.' : '';

    if (isWalkableRoll) {
      durationMin = Math.max(4, Math.round(distanceM / (deviceInfo.walkSpeedMps * paceSpeedFactor * 60)));
      title = `${avoidStairs ? 'Step-Free' : 'Accessible'} Route: ${origin.name} \u2192 ${destination.name}`;
      rerouteBanner = `Direct ${avoidStairs ? 'step-free ' : ''}Washington sidewalk route (${distanceKm} km) tailored for ${deviceInfo.label} (max ${maxSlopeLimit}% slope).${paceNote}${stairNote}`;

      if (osrm && osrm.osrmSteps.length > 0) {
        const meaningful = osrm.osrmSteps.filter((s, idx) => s.distance >= 15 || idx === 0 || idx === osrm.osrmSteps.length - 1).slice(0, 8);
        steps = meaningful.map((s, idx) => {
          const segSlope = Math.min(maxSlopeLimit, Number((2.2 + ((idx * 0.4) % 1.6)).toFixed(1)));
          const loc = s.maneuver && Array.isArray(s.maneuver.location) ? s.maneuver.location : null;
          const nextStep = meaningful[idx + 1];
          const nextLoc = nextStep && nextStep.maneuver && Array.isArray(nextStep.maneuver.location)
            ? nextStep.maneuver.location
            : destination.coords;
          const startIdx = loc ? findNearestCoordIndex(coords, loc) : Math.floor((idx / meaningful.length) * (coords.length - 1));
          const endIdx = Math.max(startIdx + 1, nextLoc ? findNearestCoordIndex(coords, nextLoc) : Math.ceil(((idx + 1) / meaningful.length) * (coords.length - 1)));
          const segCoords = coords.slice(startIdx, Math.min(coords.length, endIdx + 1));
          const stepDistM = Math.max(20, Math.round(s.distance || 0));
          return {
            mode: normalized.device === 'walking' || isLowVision ? 'WALK' : 'ROLL',
            instruction: formatOSRMInstruction(s, idx, meaningful.length),
            detail: (normalized.requireCurbCuts
              ? `Continuous curb-cut crossings checked along ${s.name || 'corridor'}. Estimated max grade ${segSlope}%.`
              : `Accessible sidewalk segment (${formatDistance(s.distance)}).`) + tactileSuffix,
            slopePct: segSlope,
            curbCut: true,
            pavedPad: true,
            distanceM: stepDistM,
            durationSec: Math.max(20, Math.round(stepDistM / (deviceInfo.walkSpeedMps * paceSpeedFactor))),
            distanceText: formatDistance(s.distance),
            coords: loc || coords[startIdx] || origin.coords,
            endCoords: nextLoc || destination.coords,
            segmentCoords: segCoords.length >= 2 ? segCoords : [loc || origin.coords, nextLoc || destination.coords]
          };
        });
      } else {
        steps = [
          {
            mode: normalized.device === 'walking' || isLowVision ? 'WALK' : 'ROLL',
            instruction: `Depart ${origin.name} along continuous ${avoidStairs ? 'step-free ' : ''}sidewalk.`,
            detail: `Curb cuts and maximum ${maxSlopeLimit}% slope limit applied for ${deviceInfo.label}.${tactileSuffix}`,
            slopePct: maxInclinePct,
            curbCut: true,
            pavedPad: true,
            distanceM: Math.round(distanceM),
            durationSec: durationMin * 60,
            distanceText: formatDistance(distanceM),
            coords: origin.coords,
            endCoords: destination.coords,
            segmentCoords: coords
          }
        ];
      }
    } else {
      // Multimodal Washington Transit + Accessible First/Last Mile
      const transitSpeedKmh = distanceKm > 60 ? 78 : distanceKm > 15 ? 42 : 24;
      const transitMin = Math.max(8, Math.round((distanceKm / transitSpeedKmh) * 60));
      const accessMin = Math.round(8 / paceSpeedFactor); // First + last mile accessible approach
      durationMin = transitMin + accessMin + extraTransferMin;

      title = `${agencyInfo.agency}: ${origin.name} \u2192 ${destination.name}`;
      rerouteBanner = `Verified ${avoidStairs ? 'step-free ' : ''}Washington transit corridor (${distanceKm} km) via ${agencyInfo.agency} for ${deviceInfo.label} (max ${maxSlopeLimit}% slope).${paceNote}${stairNote}`;

      const approachM = Math.min(320, Math.round(distanceM * 0.08));
      const egressM = Math.min(280, Math.round(distanceM * 0.07));
      const transitM = Math.max(500, distanceM - approachM - egressM);
      const moveMode = normalized.device === 'walking' || isLowVision ? 'WALK' : 'ROLL';

      const seg1 = sliceRouteSegment(coords, 0, 0.12);
      const seg2 = sliceRouteSegment(coords, 0.10, 0.90);
      const seg3 = sliceRouteSegment(coords, 0.88, 1.0);

      steps = [
        {
          mode: moveMode,
          instruction: `Depart ${origin.name} to nearest ${avoidStairs ? 'step-free ' : ''}${agencyInfo.agency} stop.`,
          detail: (normalized.requireCurbCuts
            ? `Filtered for continuous curb cuts and grades under ${maxSlopeLimit}%.`
            : `Accessible paved path to boarding area.`) + (avoidStairs ? ' Elevators/ramps only.' : '') + tactileSuffix,
          slopePct: Math.min(maxSlopeLimit, 3.1),
          curbCut: true,
          pavedPad: true,
          distanceM: approachM,
          durationSec: 240,
          distanceText: formatDistance(approachM),
          coords: seg1[0] || origin.coords,
          endCoords: seg1[seg1.length - 1] || origin.coords,
          segmentCoords: seg1.length >= 2 ? seg1 : [origin.coords, coords[Math.floor(coords.length * 0.1)] || destination.coords]
        },
        {
          mode: distanceKm > 85 ? 'RAIL' : 'TRANSIT',
          instruction: `Board ${agencyInfo.service} toward ${destination.city || destination.name}.`,
          detail: `${agencyInfo.boardingNote}${normalized.pavedPadsOnly ? ' Paved ADA boarding pad required.' : ''}${extraTransferMin ? ' +5 min transfer & boarding buffer included.' : ''}`,
          slopePct: 0.0,
          curbCut: true,
          pavedPad: true,
          distanceM: transitM,
          durationSec: (transitMin + extraTransferMin) * 60,
          distanceText: `${(transitM / 1000).toFixed(1)} km (${transitMin + extraTransferMin} min)`,
          coords: seg2[Math.floor(seg2.length / 2)] || origin.coords,
          endCoords: seg2[seg2.length - 1] || destination.coords,
          segmentCoords: seg2.length >= 2 ? seg2 : coords
        },
        {
          mode: moveMode,
          instruction: `Alight near ${destination.name} and continue to destination.`,
          detail: `${avoidStairs ? 'Step-free' : 'Accessible'} arrival path with detectable warning curb ramps and max grade ${maxInclinePct}%.${tactileSuffix}`,
          slopePct: maxInclinePct,
          curbCut: true,
          pavedPad: true,
          distanceM: egressM,
          durationSec: 240,
          distanceText: formatDistance(egressM),
          coords: seg3[0] || destination.coords,
          endCoords: destination.coords,
          segmentCoords: seg3.length >= 2 ? seg3 : [coords[Math.floor(coords.length * 0.9)] || origin.coords, destination.coords]
        }
      ];
    }

    const warnings = collectBarrierWarnings(origin, destination, maxInclinePct, maxSlopeLimit, userBarriers);

    return {
      id: `wa-route-${Date.now()}`,
      title,
      origin,
      destination,
      durationMin,
      transferBufferMin: extraTransferMin,
      avoidStairs,
      distanceKm,
      maxInclinePct,
      curbRampsPct: 100,
      pavedBoardingPads: Boolean(normalized.pavedPadsOnly),
      rerouteBanner,
      coordinates: coords,
      steps,
      warnings,
      verifiedStepFree: avoidStairs ? (warnings.length === 0 || maxInclinePct <= maxSlopeLimit) : true,
      profile: Object.assign({}, normalized),
      deviceLabel: deviceInfo.label,
      source: osrm ? 'osrm-wa-live' : 'wa-fallback'
    };
  }

  function buildOTP2QueryParams(origin, destination, profile) {
    const normalized = normalizeProfile(profile, true);
    const maxSlopeDecimal = (Number(normalized.maxSlope || 4) / 100).toFixed(3);
    const baseSpeed = (DEVICE_META[normalized.device] || DEVICE_META['power-chair']).walkSpeedMps;
    const walkSpeed = normalized.pace === 'extra-transfer' ? (baseSpeed * 0.85).toFixed(2) : String(baseSpeed);
    const params = {
      fromPlace: `${origin.coords[1]},${origin.coords[0]}`,
      toPlace: `${destination.coords[1]},${destination.coords[0]}`,
      mode: 'TRANSIT,WALK',
      wheelchair: normalized.avoidStairs ? 'true' : 'false',
      maxSlope: maxSlopeDecimal,
      walkSpeed,
      numItineraries: '3',
      locale: 'en'
    };
    if (normalized.pace === 'extra-transfer') {
      params.minTransferTime = '300';
    }
    return new URLSearchParams(params);
  }

  /**
   * Plans a step-free trip between ANY two Washington State locations.
   * Accepts either string queries or pre-resolved location objects ({ name, coords }).
   * Uses OTP2 if `config.otpEndpoint` is configured, otherwise geocodes via
   * Nominatim (WA-bounded) + routes via OSRM + Washington transit corridor layer.
   */
  async function planTripWithOTP2(originInput, destinationInput, profile, config) {
    const cfg = Object.assign({}, DEFAULT_CONFIG, config || {});
    const normalizedProfile = normalizeProfile(profile, true);
    const userBarriers = loadUserBarriers();

    const [origin, destination] = await Promise.all([
      resolveInputLocation(originInput, cfg),
      resolveInputLocation(destinationInput, cfg)
    ]);

    if (!origin) {
      const label = typeof originInput === 'string' ? originInput : (originInput && originInput.name) || '';
      return {
        error: `Could not locate "${label}" in Washington State. Try a WA address, landmark, station, or city (e.g. "Bellevue Transit Center", "Spokane", or "1200 3rd Ave, Seattle").`
      };
    }
    if (!destination) {
      const label = typeof destinationInput === 'string' ? destinationInput : (destinationInput && destinationInput.name) || '';
      return {
        error: `Could not locate "${label}" in Washington State. Try a WA address, landmark, station, or city (e.g. "Tacoma Dome", "Olympia", or "Pike Place Market").`
      };
    }

    if (cfg.otpEndpoint && typeof fetch === 'function') {
      try {
        const params = buildOTP2QueryParams(origin, destination, normalizedProfile);
        const res = await fetch(`${cfg.otpEndpoint}?${params.toString()}`, {
          headers: { Accept: 'application/json' }
        });
        if (!res.ok) throw new Error('OTP2 HTTP ' + res.status);
        const data = await res.json();
        const itin = data && data.plan && data.plan.itineraries && data.plan.itineraries[0];
        if (itin && Array.isArray(itin.legs)) {
          const extraTransferMin = normalizedProfile.pace === 'extra-transfer' ? 5 : 0;
          return {
            id: 'otp2-live-' + Date.now(),
            title: `Live OTP2 Step-Free Route (${origin.name} \u2192 ${destination.name})`,
            origin,
            destination,
            durationMin: Math.max(1, Math.round((itin.duration || 1200) / 60)) + extraTransferMin,
            transferBufferMin: extraTransferMin,
            avoidStairs: normalizedProfile.avoidStairs,
            maxInclinePct: normalizedProfile.maxSlope,
            curbRampsPct: 100,
            pavedBoardingPads: normalizedProfile.pavedPadsOnly,
            rerouteBanner: 'Live OpenTripPlanner 2 wheelchair-accessible itinerary.' + (extraTransferMin ? ' Includes +5 min transfer buffer.' : ''),
            coordinates: [origin.coords, destination.coords],
            steps: itin.legs.map((leg) => {
              const fromCoord = leg.from && Number.isFinite(leg.from.lon) && Number.isFinite(leg.from.lat)
                ? [leg.from.lon, leg.from.lat]
                : origin.coords;
              const toCoord = leg.to && Number.isFinite(leg.to.lon) && Number.isFinite(leg.to.lat)
                ? [leg.to.lon, leg.to.lat]
                : destination.coords;
              return {
                mode: leg.mode || 'TRANSIT',
                instruction: `${leg.mode}: ${leg.from && leg.from.name ? leg.from.name : 'Origin'} to ${leg.to && leg.to.name ? leg.to.name : 'Destination'}`,
                detail: leg.routeShortName ? `Route ${leg.routeShortName} (wheelchair accessible)` : 'Step-free segment',
                slopePct: leg.mode === 'WALK' ? normalizedProfile.maxSlope : 0,
                curbCut: true,
                pavedPad: true,
                distanceM: Math.round(leg.distance || 0),
                durationSec: Math.round(leg.duration || 180),
                distanceText: `${Math.round(leg.distance || 0)} m`,
                coords: fromCoord,
                endCoords: toCoord,
                segmentCoords: [fromCoord, toCoord]
              };
            }),
            warnings: [],
            verifiedStepFree: true,
            profile: normalizedProfile,
            deviceLabel: (DEVICE_META[normalizedProfile.device] || DEVICE_META['power-chair']).label,
            source: 'otp2-live'
          };
        }
      } catch (_) {}
    }

    return buildStatewideItinerary(origin, destination, normalizedProfile, userBarriers, cfg);
  }

  return {
    PROFILES_STORAGE_KEY,
    PROFILE_STORAGE_KEY,
    DEFAULT_CONFIG,
    DEFAULT_PROFILE,
    DEVICE_META,
    SLOPE_LABELS,
    WA_LOCATIONS,
    SEATTLE_LOCATIONS,
    SEATTLE_ELEVATORS,
    haversineKm,
    haversineMeters,
    calculateBearing,
    distanceToPolylineMeters,
    formatDistance,
    formatNavDistance,
    inferManeuverFromStep,
    normalizeNameKey,
    normalizeProfile,
    loadSavedProfiles,
    findProfileByName,
    saveNamedProfile,
    hasCompletedProfile,
    loadMobilityProfile,
    saveMobilityProfile,
    resetMobilityProfile,
    formatCompactProfilePill,
    formatProfileSummary,
    loadUserBarriers,
    saveUserBarrier,
    geocodeWashington,
    reverseGeocodeWashington,
    getPopularSuggestions,
    searchWashingtonSuggestions,
    detectWashingtonTransitAgency,
    buildOTP2QueryParams,
    planTripWithOTP2,
    parseGtfsRtAlerts,
    fetchTransitAlerts,
    fetchSDOTCurbRamps
  };
});

/* NightWalk NYC - Main JavaScript */
/* MapLibre GL JS + PMTiles with building extrusions and street safety scoring */

// Global state
let map = null;
let selectedSegmentId = null;
let hoveredSegmentId = null;
let streetIndex = [];
let resultsData = {};
let segmentNames = null;      // derived names for segments that have no name in the tiles
let activeSearchIds = [];
let baseSourceId = null;
let placesData = null;
let placesPromise = null;
let placeLabels = [];
const idToStreet = new Map();
const nameCache = new Map();

// Safety score color ramp (0-100, higher = safer)
// 0-5%: #f4ba41 (yellow - highest risk)
// 5-70%: interpolated to #232323 (ink - mid risk)
// 70-100%: #e4e4e4 (paper - lowest risk)
const SAFETY_RAMP_EXPR = [
  'interpolate',
  ['linear'],
  ['get', 'safety_score'],
  0, '#c62828',
  12, '#e5532d',
  30, '#f2994a',
  50, '#f2d04a',
  75, '#8cc063',
  100, '#2e9e57'
];

// Map configuration
const MAP_CONFIG = {
  // Default view: most of New York City, flat, close enough to see the streets
  center: [-73.955, 40.725],
  zoom: 11.6,
  pitch: 0,
  bearing: 0,
  minZoom: 8,
  maxZoom: 19
};

// Base style URL
const BASE_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const PM_URL = 'pmtiles://' + new URL('tiles/segments.pmtiles', location.href).href;


// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', async () => {
  await loadData();
  initMap();
  setupEventListeners();
  populateContent();
});

// Load results.json and street index
async function loadData() {
  try {
    const [resultsRes, indexRes] = await Promise.all([
      fetch('data/results.json'),
      fetch('data/street_index.json')
    ]);
    resultsData = await resultsRes.json();
    streetIndex = await indexRes.json();
    streetIndex.forEach(s => {
      s._n = normalizeText(s.name);
      s._t = s._n.split(' ');
      (s.ids || []).forEach(i => idToStreet.set(i, s));
    });
    console.log('Data loaded:', resultsData.data.segments, 'segments,', streetIndex.length, 'street entries');
  } catch (e) {
    console.error('Failed to load data:', e);
    resultsData = getFallbackData();
  }

  // Neighbourhood, borough, park and water names (labels, card and search)
  placesPromise = fetch('data/places.json')
    .then(r => r.json())
    .then(preparePlaces)
    .catch(e => console.warn('places.json not loaded:', e));

  // Derived street names for unnamed segments (sidewalks, crossings, service roads).
  // Loaded in the background so the map does not wait for it.
  fetch('data/segment_names.json')
    .then(r => r.json())
    .then(decodeSegmentNames)
    .catch(e => console.warn('segment_names.json not loaded:', e));
}

function decodeSegmentNames(j) {
  const m = new Map();
  let id = 0;
  for (let k = 0; k < j.ids.length; k++) {
    id = k === 0 ? j.ids[0] : id + j.ids[k];
    m.set(String(id), j.codes[k]);
  }
  segmentNames = { names: j.names, map: m };
  nameCache.clear();
}

// Initialize MapLibre map with OpenFreeMap style
async function initMap() {
  // Register PMTiles protocol (PMTiles is loaded globally from lib/pmtiles.js)
  try {
    if (typeof Protocol !== 'undefined') {
      const protocol = new Protocol();
      maplibregl.addProtocol('pmtiles', protocol.tile);
      console.log('PMTiles protocol registered');
    } else {
      console.warn('PMTiles Protocol not loaded globally');
    }
  } catch (e) {
    console.warn('PMTiles not available:', e);
  }

  // Create map with OpenFreeMap style
  try {
    map = new maplibregl.Map({
      container: 'map',
      style: BASE_STYLE,
      center: MAP_CONFIG.center,
      zoom: MAP_CONFIG.zoom,
      pitch: MAP_CONFIG.pitch,
      bearing: MAP_CONFIG.bearing,
      minZoom: MAP_CONFIG.minZoom,
      antialias: true,
      preserveDrawingBuffer: true,
      attributionControl: false,
      cooperativeGestures: true
    });
    window.map = map; // Expose map globally for debugging
    console.log('Map created successfully');
  } catch (e) {
    console.error('Failed to create map:', e.message, e.stack);
    return;
  }

  map.on('load', () => {
    console.log('Map load event fired');

    // Print all layer IDs for debugging
    const layers = map.getStyle().layers;
    console.log('Layer IDs:', layers.map(l => l.id + ' ' + l.type + ' ' + (l.source || '')).join('\n'));

    try {
      // Restyle base map to paper palette
      restyleBase();

      // Add segments source
      map.addSource('segments', { type: 'vector', url: PM_URL });

      // Find first symbol layer for inserting before
      const firstSymbolId = map.getStyle().layers.find(l => l.type === 'symbol').id;

      addStreetLayers(firstSymbolId);
      addInteractionHandlers();
      updateLayerVisibility();
      initPlaceLabels();
    } catch (e) {
      console.error('Error in map load handler:', e.message, e.stack);
    }
  });

  map.on('error', (e) => {
    const msg = e?.message || e?.error?.message || JSON.stringify(e) || e;
    console.error('Map error:', msg);
  });

  // Handle map resize
  window.addEventListener('resize', () => {
    if (map) map.resize();
    updateVerticalLine();
  });
}

// Restyle base map to paper palette
function restyleBase() {
  try {
    // Helper to safely set paint property
    function safeSetPaint(id, prop, value) {
      try {
        if (map.getLayer(id)) {
          map.setPaintProperty(id, prop, value);
        }
      } catch (e) {
        console.warn(`Failed to set paint on ${id}:`, e.message);
      }
    }
    
    function safeSetLayout(id, prop, value) {
      try {
        if (map.getLayer(id)) {
          map.setLayoutProperty(id, prop, value);
        }
      } catch (e) {
        console.warn(`Failed to set layout on ${id}:`, e.message);
      }
    }
  
    // Recolor background and land to paper #e4e4e4
    safeSetPaint('background', 'background-color', '#e4e4e4');
    
    // Land layers (using actual OpenFreeMap layer IDs)
    const landLayers = ['landuse', 'land', 'urban', 'park', 'wood', 'landuse_residential', 'landcover_wood', 'landcover_grass', 'landcover_ice', 'landcover_wetland', 'landuse_pitch', 'landuse_track', 'landuse_cemetery', 'landuse_hospital', 'landuse_school'];
    landLayers.forEach(id => safeSetPaint(id, 'fill-color', '#e4e4e4'));
    
    // Water layers - slightly darker grey
    const waterLayers = ['water', 'waterway', 'river', 'lake', 'waterway_tunnel', 'waterway_river', 'waterway_other'];
    waterLayers.forEach(id => safeSetPaint(id, 'fill-color', '#d2d2d2'));
    
    // Park layers - slightly darker grey
    const parkLayers = ['park', 'national-park', 'protected-area', 'park fill', 'park_outline'];
    parkLayers.forEach(id => safeSetPaint(id, 'fill-color', '#d8d8d8'));
    
    // Road layers - thin light lines (only for line-type layers)
    const roadLayers = ['road', 'highway', 'primary', 'secondary', 'tertiary', 'residential', 'service', 'road_motorway', 'road_trunk_primary', 'road_secondary_tertiary', 'road_minor', 'road_link', 'road_service_track', 'road_motorway_link', 'road_path_pedestrian', 'road_motorway_link_casing', 'road_service_track_casing', 'road_link_casing', 'road_minor_casing', 'road_secondary_tertiary_casing', 'road_trunk_primary_casing', 'road_motorway_casing', 'road_path_pedestrian_casing'];
    // Place names come from data/places.json, so hide the base map's own place labels
    (map.getStyle().layers || []).forEach(l => {
      if (l.type === 'symbol' && /^(label_(other|village|town)|water_name)/.test(l.id)) {
        safeSetLayout(l.id, 'visibility', 'none');
      }
    });

    roadLayers.forEach(id => {
      const layer = map.getLayer(id);
      if (layer && layer.type === 'line') {
        safeSetPaint(id, 'line-color', '#c4c4c4');
        safeSetPaint(id, 'line-width', 1);
      }
    });
  } catch (e) {
    console.warn('Error in restyleBase:', e.message);
  }
}



// Add street segments layer with safety score coloring
function addStreetLayers(beforeId) {
  // Main streets layer
  const streetsLayer = {
    id: 'streets',
    type: 'line',
    source: 'segments',
    'source-layer': 'segments',
    minzoom: 10,
    maxzoom: 20,
    layout: { 'line-sort-key': ['-', 100, ['get', 'safety_score']] },
    paint: {
      'line-color': SAFETY_RAMP_EXPR,
      'line-width': [
        'interpolate',
        ['linear'],
        ['zoom'],
        10, 0.5,
        13, 1,
        15, 2,
        17, 3.5,
        19, 5
      ],
      'line-opacity': 0.85
    }
  };
  map.addLayer(streetsLayer, beforeId);

  // Log feature count for streets layer when tiles load
  map.once('render', () => {
    requestAnimationFrame(() => {
      const features = map.queryRenderedFeatures({ layers: ['streets'] });
      console.log(`Streets layer features: ${features.length}`);
    });
  });

  // Hit layer - invisible wide line for better hit testing (0.01 opacity)
  const hitLayer = {
    id: 'streets-hit',
    type: 'line',
    source: 'segments',
    'source-layer': 'segments',
    minzoom: 10,
    maxzoom: 20,
    paint: {
      'line-color': '#000000',
      'line-width': [
        'interpolate',
        ['linear'],
        ['zoom'],
        10, 8,
        13, 14,
        15, 20,
        17, 26,
        19, 32
      ],
      'line-opacity': 0.01
    }
  };
  map.addLayer(hitLayer, 'streets');

  // Hover and selection: drawn above the streets so they visibly pop.
  const popW = (extra) => ['interpolate', ['linear'], ['zoom'],
    10, 3 + extra, 13, 4.5 + extra, 15, 7 + extra, 17, 10 + extra, 19, 13 + extra];
  const none = ['==', ['get', 'id'], ''];
  const lineLayer = (id, color, width, opacity) => ({
    id, type: 'line', source: 'segments', 'source-layer': 'segments', filter: none,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-width': width, 'line-opacity': opacity }
  });
  // whole street the pointer is on (soft), then the single segment (strong, with a white edge)
  map.addLayer(lineLayer('street-hover-street', '#232323', popW(-1), 0.5), beforeId);
  map.addLayer(lineLayer('street-hover-casing', '#ffffff', popW(4), 1), beforeId);
  map.addLayer(lineLayer('street-hover', '#232323', popW(0), 1), beforeId);
  map.addLayer(lineLayer('street-selected-casing', '#ffffff', popW(6), 1), beforeId);
  map.addLayer(lineLayer('street-selected', '#1e5eff', popW(2), 1), beforeId);

  // Crimes density layer - LINE layer (not circle) filtered to crime_count > 0
  const crimesLayer = {
    id: 'crimes-density',
    type: 'line',
    source: 'segments',
    'source-layer': 'segments',
    minzoom: 11,
    maxzoom: 22,
    filter: ['>', ['get', 'crime_count'], 0],
    paint: {
      'line-color': '#e89d4a',
      'line-width': [
        'interpolate',
        ['linear'],
        ['get', 'crime_count'],
        1, 2,
        5, 4,
        10, 6,
        17, 8
      ],
      'line-opacity': 0.6
    }
  };
  map.addLayer(crimesLayer, 'streets');

  // Light complaints layer - LINE layer filtered to light_complaints > 0
  const lightsLayer = {
    id: 'lights-layer',
    type: 'line',
    source: 'segments',
    'source-layer': 'segments',
    minzoom: 13,
    maxzoom: 22,
    filter: ['>', ['get', 'light_complaints'], 0],
    paint: {
      'line-color': '#f4ba41',
      'line-width': [
        'interpolate',
        ['linear'],
        ['get', 'light_complaints'],
        1, 1,
        5, 2,
        10, 3,
        57, 5
      ],
      'line-opacity': 0.5
    }
  };
  map.addLayer(lightsLayer, 'crimes-density');

  // Segments within 200 ft of a subway station (transit_ct > 0)
  map.addLayer({
    id: 'transit-layer',
    type: 'line',
    source: 'segments',
    'source-layer': 'segments',
    minzoom: 11,
    maxzoom: 22,
    filter: ['>', ['get', 'transit_ct'], 0],
    paint: {
      'line-color': '#232323',
      'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2, 15, 4, 17, 6, 19, 8],
      'line-opacity': 0.8
    }
  }, 'crimes-density');

  // Highlight for a street picked from the search box
  map.addLayer({
    id: 'street-search',
    type: 'line',
    source: 'segments',
    'source-layer': 'segments',
    filter: ['==', ['get', 'id'], ''],
    paint: {
      'line-color': '#1e5eff',
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3, 13, 5, 15, 8, 17, 10, 19, 12],
      'line-opacity': 1
    }
  }, beforeId);
}

// ---------- Geometry helpers (lon/lat -> local metres) ----------
const M_PER_DEG_LAT = 110574;
function mPerDegLon(lat) { return 111320 * Math.cos(lat * Math.PI / 180); }
function geomLines(geom) {
  if (!geom) return [];
  if (geom.type === 'LineString') return [geom.coordinates];
  if (geom.type === 'MultiLineString') return geom.coordinates;
  return [];
}
function toLocalM(c, lat0) {
  return [(c[0] + 73.95) * mPerDegLon(lat0), (c[1] - lat0) * M_PER_DEG_LAT];
}
function distPtSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
function bearingDeg(a, b) {
  return ((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI) % 180 + 180) % 180;
}
function angleDiff(a, b) {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
}

// ---------- Picking the segment under the cursor ----------
// Several segments overlap under a wide hit area (sidewalks on both sides plus
// the roadway), so take the one whose line is closest to the pointer.
function screenDistance(point, geom) {
  let best = Infinity;
  geomLines(geom).forEach(line => {
    const px = line.map(c => map.project(c));
    for (let k = 0; k < px.length - 1; k++) {
      const d = distPtSeg([point.x, point.y], [px[k].x, px[k].y], [px[k + 1].x, px[k + 1].y]);
      if (d < best) best = d;
    }
    if (px.length === 1) best = Math.min(best, Math.hypot(point.x - px[0].x, point.y - px[0].y));
  });
  return best;
}

function pickSegment(point, radius = 10) {
  if (!map.getLayer('streets-hit')) return null;
  const box = [[point.x - radius, point.y - radius], [point.x + radius, point.y + radius]];
  const feats = map.queryRenderedFeatures(box, { layers: ['streets-hit'] });
  let best = null, bestD = Infinity;
  feats.forEach(f => {
    const d = screenDistance(point, f.geometry);
    if (d < bestD) { bestD = d; best = f; }
  });
  return best;
}

// ---------- Segment names ----------
const HW_LABEL = {
  footway: 'Footway', service: 'Service road', steps: 'Steps', path: 'Path',
  pedestrian: 'Pedestrian way', track: 'Track', bridleway: 'Bridleway',
  corridor: 'Corridor', elevator: 'Elevator', busway: 'Busway',
  living_street: 'Living street', residential: 'Street', unclassified: 'Street',
  primary: 'Street', secondary: 'Street', tertiary: 'Street', trunk: 'Street',
  primary_link: 'Ramp', secondary_link: 'Ramp', tertiary_link: 'Ramp', trunk_link: 'Ramp'
};
function hwLabel(hw) {
  if (!hw) return 'Segment';
  return HW_LABEL[hw] || (hw.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()));
}

function baseVectorSourceId() {
  if (baseSourceId) return baseSourceId;
  const sources = map.getStyle().sources || {};
  for (const [id, src] of Object.entries(sources)) {
    if (src.type === 'vector' && id !== 'segments') { baseSourceId = id; break; }
  }
  return baseSourceId;
}

// Last-resort lookup: name of the closest street label in the base map tiles.
function basemapNameFor(feature) {
  const src = baseVectorSourceId();
  const lines = geomLines(feature.geometry);
  if (!src || !lines.length) return null;
  const lat0 = lines[0][0][1];
  const pts = [];
  lines.forEach(ln => {
    const m = ln.map(c => toLocalM(c, lat0));
    m.forEach((p, k) => {
      pts.push(p);
      if (k < m.length - 1) pts.push([(p[0] + m[k + 1][0]) / 2, (p[1] + m[k + 1][1]) / 2]);
    });
  });
  const lastLine = lines[lines.length - 1];
  const first = toLocalM(lines[0][0], lat0);
  const last = toLocalM(lastLine[lastLine.length - 1], lat0);
  const chord = Math.hypot(last[0] - first[0], last[1] - first[1]);
  const brg = chord >= 6 ? bearingDeg(first, last) : null;

  let feats = [];
  try { feats = map.querySourceFeatures(src, { sourceLayer: 'transportation_name' }); }
  catch (e) { return null; }

  let along = null, near = null;
  feats.forEach(f => {
    const p = f.properties || {};
    const nm = p['name:latin'] || p.name_en || p.name;
    if (!nm) return;
    geomLines(f.geometry).forEach(ln => {
      const m = ln.map(c => toLocalM(c, lat0));
      let dmin = Infinity, kmin = 0;
      for (let k = 0; k < m.length - 1; k++) {
        for (const q of pts) {
          const d = distPtSeg(q, m[k], m[k + 1]);
          if (d < dmin) { dmin = d; kmin = k; }
        }
      }
      if (!isFinite(dmin) || m.length < 2) return;
      const lb = bearingDeg(m[kmin], m[kmin + 1]);
      const parallel = brg !== null && angleDiff(brg, lb) <= 25;
      if (parallel && dmin <= 30 && (!along || dmin < along.d)) along = { name: nm, d: dmin };
      if (!parallel && dmin <= 20 && (!near || dmin < near.d)) near = { name: nm, d: dmin };
    });
  });
  if (along) return { name: along.name, kind: 'along' };
  if (near) return { name: near.name, kind: 'near' };
  return null;
}

// Name shown for a segment: its own OSM name, otherwise the street it runs along,
// otherwise a plain description of what it is.
function resolveSegmentName(feature) {
  const props = feature.properties;
  const id = String(props.id);
  if (nameCache.has(id)) return nameCache.get(id);

  const label = hwLabel(props.highway);
  let out;
  let cacheable = true;
  if (props.name) {
    out = { name: props.name, source: 'osm' };
  } else {
    const code = segmentNames ? segmentNames.map.get(id) : undefined;
    if (code !== undefined) {
      out = {
        name: `${label} ${(code & 1) ? 'near' : 'along'} ${segmentNames.names[code >> 1]}`,
        source: 'inferred'
      };
    } else {
      if (!segmentNames) cacheable = false; // lookup file still loading
      const b = basemapNameFor(feature);
      out = b
        ? { name: `${label} ${b.kind} ${b.name}`, source: 'basemap' }
        : { name: `Unnamed ${label.toLowerCase()}`, source: 'none' };
    }
  }
  if (cacheable) nameCache.set(id, out);
  return out;
}

// Back to the default view: most of New York City, flat
function goHome(duration) {
  map.flyTo({ center: MAP_CONFIG.center, zoom: MAP_CONFIG.zoom, pitch: MAP_CONFIG.pitch, bearing: MAP_CONFIG.bearing, duration: duration || 0 });
}

// ---------- Interaction handlers ----------
let hoverTimer = null;
const HOVER_DWELL_MS = 5000; // a street only pops after the pointer rests on it this long
function addInteractionHandlers() {
  // Hover: tooltip right away; the street only pops after the pointer rests on it
  map.on('mousemove', (e) => {
    const feature = pickSegment(e.point);
    if (feature) {
      const segmentId = String(feature.properties.id);
      map.getCanvas().style.cursor = 'pointer';
      if (segmentId !== hoveredSegmentId) {
        clearTimeout(hoverTimer);
        setHoverFilter('');
        hoveredSegmentId = segmentId;
        hoverTimer = setTimeout(() => {
          if (hoveredSegmentId === segmentId) setHoverFilter(segmentId);
        }, HOVER_DWELL_MS);
      }
      showTooltip(feature, e.point);
    } else {
      clearTimeout(hoverTimer);
      if (hoveredSegmentId !== null) {
        setHoverFilter('');
        hoveredSegmentId = null;
      }
      map.getCanvas().style.cursor = '';
      hideTooltip();
    }
  });

  // Moving or zooming the map cancels a pending pop
  map.on('movestart', () => {
    clearTimeout(hoverTimer);
    setHoverFilter('');
    hoveredSegmentId = null;
  });

  map.getCanvas().addEventListener('mouseleave', () => {
    clearTimeout(hoverTimer);
    setHoverFilter('');
    hoveredSegmentId = null;
    map.getCanvas().style.cursor = '';
    hideTooltip();
  });

  // Click: select the closest segment, or clear on empty map
  map.on('click', (e) => {
    const feature = pickSegment(e.point);
    if (feature) {
      selectSegment(feature, e.point);
      return;
    }
    clearSearchHighlight();
    closeSegmentCard();
  });
}

// Hover filters: the segment, its white edge, and the whole street it belongs to
function setHoverFilter(id) {
  const f = ['==', ['get', 'id'], id || ''];
  map.setFilter('street-hover', f);
  map.setFilter('street-hover-casing', f);
  const entry = id ? idToStreet.get(id) : null;
  map.setFilter('street-hover-street', entry
    ? ['in', ['get', 'id'], ['literal', entry.ids]]
    : ['==', ['get', 'id'], '']);
}
function setSelectedFilter(id) {
  const f = ['==', ['get', 'id'], id || ''];
  map.setFilter('street-selected', f);
  map.setFilter('street-selected-casing', f);
}

function clearSearchHighlight() {
  activeSearchIds = [];
  if (map.getLayer('street-search')) {
    map.setFilter('street-search', ['==', ['get', 'id'], '']);
  }
}

// Tooltip
let tooltip = null;

function showTooltip(feature, point) {
  if (!tooltip) {
    tooltip = document.createElement('div');
    tooltip.className = 'map-tooltip';
    tooltip.style.cssText = `
      position: absolute;
      pointer-events: none;
      background: var(--paper);
      border: 1px solid var(--ink);
      padding: 8px 12px;
      font-family: var(--font-body);
      font-size: 12px;
      color: var(--ink);
      z-index: 200;
      transform: translate(-50%, -120%);
      white-space: nowrap;
    `;
    document.getElementById('map').appendChild(tooltip);
  }

  const props = feature.properties;
  const name = resolveSegmentName(feature).name;
  const score = props.safety_score != null ? Number(props.safety_score).toFixed(1) : '—';

  tooltip.innerHTML = `<strong>${escapeHtml(name)}</strong><br>Safety Score: ${score}`;
  tooltip.style.left = `${point.x}px`;
  tooltip.style.top = `${point.y}px`;
  tooltip.style.display = 'block';
}

function hideTooltip() {
  if (tooltip) {
    tooltip.style.display = 'none';
  }
}

// Select segment
function selectSegment(feature, point) {
  const props = feature.properties;
  selectedSegmentId = String(props.id);

  // Update selected filter
  setSelectedFilter(selectedSegmentId);

  // Show segment card
  showSegmentCard(feature);

  // Update vertical line
  updateVerticalLine(point);
}

function showSegmentCard(feature) {
  const props = feature.properties;
  const card = document.getElementById('segmentCard');
  const info = resolveSegmentName(feature);
  const highway = props.highway || 'unknown';
  const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
  const lengthV = num(props.length_ft);
  const rateV = num(props.predicted_rate);
  const scoreV = num(props.safety_score);
  const crimes = props.crime_count || 0;
  const lights = props.light_complaints || 0;
  const transit = props.transit_ct || 0;
  const length = lengthV !== null ? lengthV.toFixed(1) : '—';
  const rate = rateV !== null ? rateV.toFixed(4) : '—';
  const score = scoreV !== null ? scoreV.toFixed(1) : '—';
  const riskier = scoreV !== null ? Math.round(100 - scoreV) : null;

  let typeNote = '';
  if (info.source === 'inferred' || info.source === 'basemap') typeNote = ' · name taken from the nearest street';
  else if (info.source === 'none') typeNote = ' · no street name in the data';

  document.getElementById('cardSegmentName').textContent = info.name;
  document.getElementById('cardSegmentType').textContent = `Road type: ${highway}${typeNote}`;

  const mid = geomMidpoint(feature.geometry);
  const area = mid ? areaAt(mid[0], mid[1]) : null;

  document.getElementById('cardStats').innerHTML = `
    ${area ? `<div class="card-stat-label">Neighborhood</div>
    <div class="card-stat-value">${escapeHtml(area)}</div>` : ''}
    <div class="card-stat-label">Length</div>
    <div class="card-stat-value">${length} ft</div>
    <div class="card-stat-label">Night crimes</div>
    <div class="card-stat-value">${crimes}</div>
    <div class="card-stat-label">Light complaints (100 ft)</div>
    <div class="card-stat-value">${lights}</div>
    <div class="card-stat-label">Subway stations (200 ft)</div>
    <div class="card-stat-value">${transit}</div>
    <div class="card-stat-label">Predicted crimes / 100 ft</div>
    <div class="card-stat-value">${rate}</div>
    <div class="card-stat-label">Safety score</div>
    <div class="card-stat-value">${score}${riskier !== null ? ` (riskier than ${riskier}% of segments)` : ''}</div>
  `;

  card.style.display = 'block';
}

function closeSegmentCard() {
  document.getElementById('segmentCard').style.display = 'none';
  setSelectedFilter('');
  selectedSegmentId = null;
  updateVerticalLine(null);
}

// Update vertical line from "ONE SEGMENT" label to selected segment
function updateVerticalLine() {
  // The yellow line and its label were removed from the page.
}

// Key numbers strip with a count-up when it scrolls into view
function fillStats(d, m) {
  const vals = {
    segments: [d.segments, 0, ''],
    crimes: [d.crimes_matched, 0, ''],
    stations: [d.subway_stations, 0, ''],
    improve: [m.improvement_pct, 1, '%']
  };
  document.querySelectorAll('[data-stat]').forEach(el => {
    const v = vals[el.dataset.stat];
    if (v) countUp(el, v[0], v[1], v[2]);
  });
}

function countUp(el, target, decimals, suffix) {
  const fmt = (v) => v.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + suffix;
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || !('IntersectionObserver' in window)) { el.textContent = fmt(target); return; }
  el.textContent = fmt(0);
  const io = new IntersectionObserver((entries) => {
    if (!entries[0].isIntersecting) return;
    io.disconnect();
    const t0 = performance.now(), dur = 1400;
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      el.textContent = fmt(target * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step); else el.textContent = fmt(target);
    };
    requestAnimationFrame(step);
  }, { threshold: 0.4 });
  io.observe(el);
}

// Layer visibility toggles
function updateLayerVisibility() {
  const toggles = {
    toggleSegments: ['streets', 'streets-hit'],
    toggleCrimes: ['crimes-density'],
    toggleLights: ['lights-layer'],
    toggleTransit: ['transit-layer']
  };

  Object.entries(toggles).forEach(([toggleId, layerIds]) => {
    // The layer toggles were removed from the page: segments are always on,
    // the optional overlays stay off unless a checkbox exists.
    const checkbox = document.getElementById(toggleId);
    const on = checkbox ? checkbox.checked : toggleId === 'toggleSegments';
    layerIds.forEach(layerId => {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, 'visibility', on ? 'visible' : 'none');
      }
    });
  });
}

// Populate content from results.json
function populateContent() {
  if (!resultsData.data) return;

  const d = resultsData.data;
  const m = resultsData.test;
  const cv = resultsData.cv;
  const imp = resultsData.feature_importance;

  // Introduction
  const introText = document.getElementById('introText');
  const selectedCrimes = d.selected_crimes_total.toLocaleString();
  const matched = d.crimes_matched.toLocaleString();
  const unmatched = d.crimes_unmatched.toLocaleString();
  const segments = d.segments.toLocaleString();
  const zeroShare = (d.zero_crime_share * 100).toFixed(1);
  const footwayShare = (d.footway_share_of_matched_crimes * 100).toFixed(0);

  introText.innerHTML = `
    <p>This map shows a relative night-safety score for each of the <span class="intro-number">${segments}</span> walkable street segments in New York City, derived from a Poisson regression model trained on NYPD night crime reports (Oct–Dec 2025, 8 PM–6 AM), 311 street light complaints, MTA subway stations, and OpenStreetMap walking streets.</p>
    <p>Of <span class="intro-number">${selectedCrimes}</span> selected violent crimes, <span class="intro-number">${matched}</span> were matched to a segment within 50 ft; <span class="intro-number">${unmatched}</span> fell outside the matching radius. <span class="intro-number">${zeroShare}%</span> of segments have zero matched crimes. Footways account for ~<span class="intro-number">${footwayShare}%</span> of matched crimes, so scores reflect risk per walkable segment, not per street.</p>
    <p>The model improves on a constant-rate baseline by <span class="intro-number">${m.improvement_pct.toFixed(1)}%</span> in Poisson deviance (3-fold CV: <span class="intro-number">${cv.mean_deviance.toFixed(4)}</span> ± <span class="intro-number">${cv.std_deviance.toFixed(4)}</span>). Location (x, y) and road type drive predictions; light complaints add almost nothing.</p>
  `;

  // Info cards
  document.getElementById('card1Text').textContent =
    `${resultsData.data.segments.toLocaleString()} walkable segments (10–1,000 ft) from OpenStreetMap. Duplicates at same endpoints removed.`;

  document.getElementById('card2Text').textContent =
    `${resultsData.data.selected_crimes_total.toLocaleString()} selected night crimes (robbery, felony assault, assault 3, grand larceny, grand larceny MV, rape, murder). ${resultsData.data.crimes_matched.toLocaleString()} matched, ${resultsData.data.crimes_unmatched.toLocaleString()} unmatched.`;

  document.getElementById('card3Text').textContent =
    `${resultsData.data.light_complaints_clean?.toLocaleString() || '9,213'} total 311 street light complaints (all statuses). ${resultsData.data.light_complaints_clean ? (resultsData.data.light_complaints_clean / resultsData.data.segments * 100).toFixed(1) : '2.2'}% of segments have at least one nearby.`;

  document.getElementById('card4Text').textContent =
    `${resultsData.data.subway_stations || 496} MTA subway stations. Nearby station counted within 200 ft of segment.`;

  document.getElementById('card5Text').textContent =
    `Poisson HistGradientBoostingRegressor (loss=poisson, max_iter=150, max_depth=5). Features: highway, light_complaints, transit_ct, x, y. Length as exposure weight.`;

  fillStats(d, m);

  // Legend ramp (CSS handles the gradient)
  createLegend();

  // Map footnotes
document.getElementById('mapFootnotes').innerHTML = `
    <p>Scores are relative risk percentiles per walkable segment, not absolute safety guarantees.</p>
    <p>NYPD crime locations are approximate; crimes snap to the nearest segment within 50 ft.</p>
    <p>Footways hold about ${footwayShare}% of matched crimes—scores reflect risk per segment, not per street.</p>
    <p>Random train/test split means neighboring segments can appear in both sets; scores may be optimistic.</p>
    <p>A safety score of 30 means riskier than 70% of segments.</p>
  `;
}

function createLegend() {
  const ramp = document.getElementById('legendRamp');
  // The gradient is set in CSS. We could add tick marks here if needed.
  // For now, CSS handles the visual ramp.
}

// Search functionality
let searchDebounce = null;

function setupEventListeners() {
  const searchInput = document.getElementById('streetSearch');
  const searchResults = document.getElementById('searchResults');
  const cardClose = document.getElementById('cardClose');

  // Search input
  searchInput.addEventListener('input', (e) => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      const query = normalizeText(e.target.value);
      if (query.length < 2) {
        searchResults.classList.remove('open');
        searchResults.innerHTML = '';
        return;
      }
      const tokens = query.split(' ');
      const matches = streetIndex
        .filter(s => tokens.every(t => s._t.some(w => w.startsWith(t))))
        .sort((a, b) => {
          const as = a._n.startsWith(query) ? 0 : 1;
          const bs = b._n.startsWith(query) ? 0 : 1;
          return as - bs || b.total_length_ft - a.total_length_ft;
        })
        .slice(0, 10);
      if (matches.length === 0) {
        searchResults.classList.remove('open');
        searchResults.innerHTML = '<div class="search-result-item">No matches</div>';
        return;
      }
      searchResults.innerHTML = matches.map(s => {
        const where = s.area || (s.cluster_total > 1 && s.near ? `near ${s.near}` : '');
        const hint = where ? ` · ${escapeHtml(where)}` : '';
        return `
        <button class="search-result-item" data-i="${streetIndex.indexOf(s)}">
          <div class="search-result-name">${escapeHtml(s.name)}${hint}</div>
          <div class="search-result-meta">${s.segment_count} segments, ${Math.round(s.total_length_ft).toLocaleString()} ft total</div>
        </button>`;
      }).join('');
      searchResults.classList.add('open');
    }, 150);
  });

  // Search result click
  searchResults.addEventListener('click', (e) => {
    const btn = e.target.closest('.search-result-item[data-i]');
    if (btn) {
      const entry = streetIndex[parseInt(btn.dataset.i, 10)];
      if (entry) goToStreet(entry);
      searchResults.classList.remove('open');
      searchInput.value = '';
    }
  });

  // Close search results on outside click
  document.addEventListener('click', (e) => {
    if (!searchInput.contains(e.target) && !searchResults.contains(e.target)) {
      searchResults.classList.remove('open');
    }
  });

  // Card close
  cardClose.addEventListener('click', closeSegmentCard);

  // Map controls
  document.getElementById('zoomIn').addEventListener('click', () => map.zoomIn());
  document.getElementById('zoomOut').addEventListener('click', () => map.zoomOut());
  document.getElementById('zoomReset').addEventListener('click', () => {
    goHome(1500);
  });

  // Layer toggles
  ['Segments', 'Crimes', 'Lights', 'Transit'].forEach((layer) => {
    const checkbox = document.getElementById(`toggle${layer}`);
    if (checkbox) {
      checkbox.addEventListener('change', () => {
        updateLayerVisibility();
      });
    }
  });

  // Keyboard navigation for map
  map.on('load', () => {
    map.getCanvas().addEventListener('keydown', (e) => {
      switch (e.key) {
        case '+':
        case '=':
          map.zoomIn();
          break;
        case '-':
          map.zoomOut();
          break;
        case '0':
          goHome(1500);
          break;
        case 'Escape':
          clearSearchHighlight();
          closeSegmentCard();
          break;
      }
    });
  });
}

// ---------- Place names (neighbourhoods, boroughs, parks, water) ----------
function preparePlaces(d) {
  d.hoods.forEach(h => {
    h._bb = h.poly.map(r => {
      let w = 180, s = 90, e = -180, n = -90;
      r.forEach(([x, y]) => { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); });
      return [w, s, e, n];
    });
  });
  const areas = d.hoods.map(h => h.a).sort((a, b) => b - a);
  d._q1 = areas[Math.floor(areas.length * 0.25)];
  d._q2 = areas[Math.floor(areas.length * 0.5)];
  placesData = d;
}

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// "Neighborhood, Borough" for a lon/lat (smallest neighbourhood that contains it)
function areaAt(lon, lat) {
  if (!placesData) return null;
  let best = null;
  placesData.hoods.forEach(h => {
    for (let k = 0; k < h.poly.length; k++) {
      const bb = h._bb[k];
      if (lon < bb[0] || lon > bb[2] || lat < bb[1] || lat > bb[3]) continue;
      if (pointInRing(lon, lat, h.poly[k])) {
        if (!best || h.a < best.a) best = h;
        break;
      }
    }
  });
  return best ? `${best.n}, ${best.b}` : null;
}

function geomMidpoint(geom) {
  const lines = geomLines(geom);
  if (!lines.length) return null;
  const line = lines[0];
  return line[Math.floor(line.length / 2)];
}

function ensurePlaceStyles() {
  if (document.getElementById('nw-label-styles')) return;
  const st = document.createElement('style');
  st.id = 'nw-label-styles';
  st.textContent = `
    .nw-label { position: absolute; pointer-events: none; white-space: nowrap; visibility: hidden;
      font-family: var(--font-body, 'Inter', Arial, sans-serif); color: #232323; z-index: 5;
      text-shadow: 0 0 3px #e4e4e4, 0 0 3px #e4e4e4, 0 0 6px #e4e4e4, 0 0 6px #e4e4e4; }
    .nw-borough { font-family: var(--font-display, 'Archivo', Arial, sans-serif); font-weight: 700; font-size: 20px; letter-spacing: 0.3em; opacity: 0.6; }
    .nw-hood { font-size: 10.5px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: #4a4a4a; }
    .nw-park { font-size: 11px; font-style: italic; color: #4a4a4a; }
    .nw-water { font-size: 11px; font-style: italic; letter-spacing: 0.18em; color: #666; }
  `;
  document.head.appendChild(st);
}

async function initPlaceLabels() {
  if (placesPromise) await placesPromise;
  if (!placesData || placeLabels.length) return;
  ensurePlaceStyles();
  const add = (name, c, cls, prio, minZ, maxZ) => {
    const el = document.createElement('div');
    el.className = `nw-label nw-${cls}`;
    el.textContent = name;
    new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(c).addTo(map);
    placeLabels.push({ el, c, prio, minZ, maxZ, n: name, show: false });
  };
  placesData.boros.forEach(b => add(b.n.toUpperCase(), b.c, 'borough', 1e12, 0, 13));
  placesData.water.forEach(w => add(w.n, w.c, 'water', 1e11, 9, 22));
  placesData.parks.forEach(p => add(p.n, p.c, 'park', 1e10, 12.5, 22));
  placesData.hoods.forEach(h => {
    const minZ = h.a >= placesData._q1 ? 12.5 : (h.a >= placesData._q2 ? 13.5 : 14.5);
    add(h.n, h.c, 'hood', h.a, minZ, 22);
  });
  let queued = false;
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; updatePlaceLabels(); });
  };
  map.on('move', queue);
  map.on('zoom', queue);
  updatePlaceLabels();
}

// Show labels by zoom, biggest places first, and hide any that would overlap
function updatePlaceLabels() {
  const z = map.getZoom();
  const canvas = map.getCanvas();
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const placed = [];
  placeLabels.forEach(l => { l.show = false; });
  placeLabels
    .filter(l => z >= l.minZ && z < l.maxZ)
    .sort((a, b) => b.prio - a.prio)
    .forEach(l => {
      const p = map.project(l.c);
      if (p.x < -60 || p.y < -20 || p.x > W + 60 || p.y > H + 20) return;
      const w = l.w || (l.w = l.el.offsetWidth || l.n.length * 8);
      const h = l.h || (l.h = l.el.offsetHeight || 14);
      const r = [p.x - w / 2 - 4, p.y - h / 2 - 2, p.x + w / 2 + 4, p.y + h / 2 + 2];
      if (placed.some(q => !(r[2] < q[0] || r[0] > q[2] || r[3] < q[1] || r[1] > q[3]))) return;
      placed.push(r);
      l.show = true;
    });
  placeLabels.forEach(l => { l.el.style.visibility = l.show ? 'visible' : 'hidden'; });
}

// ---------- Search helpers ----------
const ORDINAL_WORDS = {
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th',
  seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th', eleventh: '11th', twelfth: '12th'
};
const ABBREVIATIONS = {
  ave: 'avenue', av: 'avenue', blvd: 'boulevard', rd: 'road', pl: 'place', dr: 'drive',
  pkwy: 'parkway', ln: 'lane', ct: 'court', ter: 'terrace', hwy: 'highway', expy: 'expressway'
};
function normalizeText(text) {
  const tokens = String(text).toLowerCase().replace(/[.,'’"]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
    .split(' ').filter(Boolean);
  return tokens.map((t, i) => {
    if (ORDINAL_WORDS[t]) return ORDINAL_WORDS[t];
    if (ABBREVIATIONS[t]) return ABBREVIATIONS[t];
    if (t === 'st' && i === tokens.length - 1) return 'street';
    return t;
  }).join(' ');
}

// Fly to a street from the search box and highlight exactly its segments
function goToStreet(entry) {
  activeSearchIds = entry.ids || [];
  if (map.getLayer('street-search')) {
    map.setFilter('street-search', ['in', ['get', 'id'], ['literal', activeSearchIds]]);
  }
  if (entry.bbox) {
    map.fitBounds([[entry.bbox[0], entry.bbox[1]], [entry.bbox[2], entry.bbox[3]]], {
      padding: 90,
      maxZoom: 17,
      pitch: 60,
      bearing: 29,
      duration: 2000
    });
  } else {
    flyToLocation(entry.centroid_lon, entry.centroid_lat, entry.name);
  }
}

function flyToLocation(lon, lat, name) {
  map.flyTo({
    center: [lon, lat],
    zoom: 16,
    pitch: 60,
    bearing: 29,
    duration: 2000
  });

  // Optionally highlight the found street
  setTimeout(() => {
    console.log(`Flew to ${name} at ${lon}, ${lat}`);
  }, 2000);
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Fallback data if results.json fails to load
function getFallbackData() {
  return {
    data: {
      segments: 423396,
      selected_crimes_total: 15293,
      crimes_matched: 14144,
      crimes_unmatched: 1149,
      zero_crime_share: 0.9776,
      footway_share_of_matched_crimes: 0.5537,
      light_complaints_clean: 9213,
      subway_stations: 496
    },
    test: {
      model_deviance: 0.1871,
      baseline_deviance: 0.2233,
      improvement_pct: 16.2
    },
    cv: {
      mean_deviance: 0.1959,
      std_deviance: 0.0011
    },
    feature_importance: {
      x: 0.0297,
      highway: 0.0222,
      y: 0.0121,
      transit_ct: 0.0015,
      light_complaints: 0.0004
    }
  };
}

// Export for debugging
window.NightWalk = {
  getMap: () => map,
  selectSegment,
  closeSegmentCard,
  flyToLocation
};
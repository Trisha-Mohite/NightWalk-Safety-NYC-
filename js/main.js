/* NightWalk NYC - Main JavaScript */
/* MapLibre GL JS + PMTiles with building extrusions and street safety scoring */

// Global state
let map = null;
let selectedSegmentId = null;
let hoveredSegmentId = null;
let sketchViewActive = false;
let streetIndex = [];
let resultsData = {};

// Safety score color ramp (0-100, higher = safer)
// 0-5%: #f4ba41 (yellow - highest risk)
// 5-70%: interpolated to #232323 (ink - mid risk)
// 70-100%: #e4e4e4 (paper - lowest risk)
const SAFETY_RAMP_EXPR = [
  'interpolate',
  ['linear'],
  ['get', 'safety_score'],
  0, '#f4ba41',
  5, '#f4ba41',
  70, '#232323',
  100, '#e4e4e4'
];

// Map configuration
const MAP_CONFIG = {
  center: [-73.9857, 40.7484], // Midtown Manhattan (Empire State)
  zoom: 15.3,
  pitch: 60,
  bearing: 29,
  minZoom: 8,
  maxZoom: 19
};

// Sketch view pins (positions on the ref-midtown-aerial.png image)
const SKETCH_PINS = [
  { name: 'Empire State Building', x: '44%', y: '36%', lat: 40.7484, lon: -73.9857 },
  { name: 'Chrysler Building', x: '52%', y: '28%', lat: 40.7516, lon: -73.9754 },
  { name: 'One World Trade Center', x: '24%', y: '14%', lat: 40.7127, lon: -74.0134 },
  { name: 'Grand Central Terminal', x: '48%', y: '43%', lat: 40.7527, lon: -73.9772 },
  { name: 'Times Square', x: '56%', y: '49%', lat: 40.7580, lon: -73.9855 }
];

// Base style URL
const BASE_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const PM_URL = 'pmtiles://' + new URL('tiles/segments.pmtiles', location.href).href;

// Global flag to track setupSketchView call
window.setupSketchViewCalled = false;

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
    console.log('Data loaded:', resultsData.data.segments, 'segments,', streetIndex.length, 'street names');
  } catch (e) {
    console.error('Failed to load data:', e);
    resultsData = getFallbackData();
  }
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
      setupSketchView();
      updateLayerVisibility();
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

  // Hover layer - filter for hovered segment, color #f4ba41, wider than streets
  const hoverLayer = {
    id: 'street-hover',
    type: 'line',
    source: 'segments',
    'source-layer': 'segments',
    filter: ['==', ['get', 'id'], ''],
    paint: {
      'line-color': '#f4ba41',
      'line-width': [
        'interpolate',
        ['linear'],
        ['zoom'],
        10, 3,
        13, 4,
        15, 6,
        17, 8,
        19, 10
      ],
      'line-opacity': 1
    }
  };
  map.addLayer(hoverLayer, 'streets-hit');

  // Selected layer - same style, separate filter
  const selectedLayer = {
    id: 'street-selected',
    type: 'line',
    source: 'segments',
    'source-layer': 'segments',
    filter: ['==', ['get', 'id'], ''],
    paint: {
      'line-color': '#f4ba41',
      'line-width': [
        'interpolate',
        ['linear'],
        ['zoom'],
        10, 3,
        13, 4,
        15, 6,
        17, 8,
        19, 10
      ],
      'line-opacity': 1
    }
  };
  map.addLayer(selectedLayer, 'street-hover');

  // Crimes density layer - LINE layer (not circle) filtered to crime_count > 0
  const crimesLayer = {
    id: 'crimes-density',
    type: 'line',
    source: 'segments',
    'source-layer': 'segments',
    minzoom: 11,
    maxzoom: 16,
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
    maxzoom: 16,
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
}

// Interaction handlers
function addInteractionHandlers() {
  const hitLayerId = 'streets-hit';

  // Hover effect on streets (use hit layer for better hit testing)
  map.on('mousemove', hitLayerId, (e) => {
    if (e.features.length > 0) {
      const feature = e.features[0];
      const segmentId = feature.properties.id;

      map.getCanvas().style.cursor = 'pointer';

      // Update hover filter
      map.setFilter('street-hover', ['==', ['get', 'id'], segmentId]);
      hoveredSegmentId = segmentId;

      showTooltip(feature, e.point);
    } else {
      // Clear hover filter
      map.setFilter('street-hover', ['==', ['get', 'id'], '']);
      hoveredSegmentId = null;
      map.getCanvas().style.cursor = '';
      hideTooltip();
    }
  });

// Use a general click handler and filter by layer
  map.on('click', (e) => {
    console.log('CLICK', e.features ? e.features.length : 0, e.features ? e.features.map(f => f.layer?.id) : []);
    // Check if click hit the streets-hit layer
    const hitFeatures = e.features ? e.features.filter(f => f.layer && f.layer.id === 'streets-hit') : [];
    if (hitFeatures.length > 0) {
      console.log('HIT STREETS-HIT');
      selectSegment(hitFeatures[0], e.point);
      return;
    }

    // Check other layers
    const crimeFeatures = e.features ? e.features.filter(f => f.layer && f.layer.id === 'crimes-density') : [];
    if (crimeFeatures.length > 0) {
      selectSegment(crimeFeatures[0], e.point);
      return;
    }

    const lightFeatures = e.features ? e.features.filter(f => f.layer && f.layer.id === 'lights-layer') : [];
    if (lightFeatures.length > 0) {
      selectSegment(lightFeatures[0], e.point);
      return;
    }

    // Close card on background click
    const card = document.getElementById('segmentCard');
    if (card.style.display !== 'none' && !card.contains(e.originalEvent.target)) {
      const streetFeatures = map.queryRenderedFeatures(e.point, { layers: ['streets-hit'] });
      if (streetFeatures.length === 0) {
        closeSegmentCard();
      }
    }
  });

  // Hover effect on streets (use hit layer for better hit testing)
  map.on('mousemove', 'streets-hit', (e) => {
    if (e.features.length > 0) {
      const feature = e.features[0];
      const segmentId = feature.properties.id;

      map.getCanvas().style.cursor = 'pointer';

      // Update hover filter
      if (hoveredSegmentId !== null && hoveredSegmentId !== segmentId) {
        map.setFeatureState(
          { source: map.getSource('segments') ? 'segments' : 'streets-geojson', sourceLayer: map.getSource('segments') ? 'segments' : undefined, id: hoveredSegmentId },
          { hover: false }
        );
      }

      map.setFeatureState(
        { source: map.getSource('segments') ? 'segments' : 'streets-geojson', sourceLayer: map.getSource('segments') ? 'segments' : undefined, id: segmentId },
        { hover: true }
      );
      hoveredSegmentId = segmentId;

      showTooltip(feature, e.point);
    } else {
      // Clear hover filter
      if (hoveredSegmentId !== null) {
        map.setFeatureState(
          { source: map.getSource('segments') ? 'segments' : 'streets-geojson', sourceLayer: map.getSource('segments') ? 'segments' : undefined, id: hoveredSegmentId },
          { hover: false }
        );
        hoveredSegmentId = null;
      }
      map.getCanvas().style.cursor = '';
      hideTooltip();
    }
  });

  map.on('mouseleave', 'streets-hit', () => {
    map.setFilter('street-hover', ['==', ['get', 'id'], '']);
    hoveredSegmentId = null;
    map.getCanvas().style.cursor = '';
    hideTooltip();
  });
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
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--ink);
      z-index: 200;
      transform: translate(-50%, -120%);
      white-space: nowrap;
      box-shadow: 2px 2px 0 rgba(35,35,35,0.1);
    `;
    document.getElementById('map').appendChild(tooltip);
  }

  const props = feature.properties;
  const name = props.name || 'Unnamed';
  const score = props.safety_score ? props.safety_score.toFixed(1) : '—';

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
  selectedSegmentId = props.id;

  // Update selected filter
  map.setFilter('street-selected', ['==', ['get', 'id'], selectedSegmentId]);

  // Show segment card
  showSegmentCard(props);

  // Update vertical line
  updateVerticalLine(point);
}

function showSegmentCard(props) {
  const card = document.getElementById('segmentCard');
  const name = props.name || 'Unnamed segment';
  const highway = props.highway || 'unknown';
  const length = props.length_ft ? props.length_ft.toFixed(1) : '—';
  const crimes = props.crime_count || 0;
  const lights = props.light_complaints || 0;
  const transit = props.transit_ct || 0;
  const rate = props.predicted_rate ? props.predicted_rate.toFixed(4) : '—';
  const score = props.safety_score ? props.safety_score.toFixed(1) : '—';
  const percentile = Math.round(100 - score);

  document.getElementById('cardSegmentName').textContent = name;
  document.getElementById('cardSegmentType').textContent = `Road type: ${highway}`;

  document.getElementById('cardStats').innerHTML = `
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
    <div class="card-stat-value">${score} (${Math.round(100 - score)}th percentile)</div>
  `;

  card.style.display = 'block';
}

function closeSegmentCard() {
  document.getElementById('segmentCard').style.display = 'none';
  map.setFilter('street-selected', ['==', ['get', 'id'], '']);
  selectedSegmentId = null;
  updateVerticalLine(null);
}

// Update vertical line from "ONE SEGMENT" label to selected segment
function updateVerticalLine(point) {
  const line = document.getElementById('verticalLine');
  const label = document.getElementById('oneSegmentLabel');

  if (point && label && !sketchViewActive) {
    const mapRect = document.getElementById('map').getBoundingClientRect();
    const labelRect = label.getBoundingClientRect();

    // Calculate line height from bottom of label to the map point
    const lineTop = labelRect.bottom;
    const lineBottom = mapRect.top + point.y;
    const lineHeight = Math.max(0, lineBottom - lineTop);

    line.style.height = `${lineHeight}px`;
    line.style.width = '2px';
  } else {
    line.style.height = '0';
  }
}

// Setup sketch view toggle
function setupSketchView() {
  window.setupSketchViewCalled = true;
  console.log('setupSketchView called');

  const toggle = document.getElementById('sketchToggle');
  const overlay = document.getElementById('sketchOverlay');
  const mapEl = document.getElementById('map');

  console.log('setupSketchView: toggle=', toggle, 'overlay=', overlay);

  // Create sketch pins
  createSketchPins();

  toggle.addEventListener('click', () => {
    sketchViewActive = !sketchViewActive;
    overlay.dataset.active = sketchViewActive;

    if (sketchViewActive) {
      overlay.style.display = 'flex';
      mapEl.style.filter = 'blur(2px) brightness(0.7)';
      toggle.setAttribute('aria-pressed', 'true');
      toggle.querySelector('.sketch-toggle-text').textContent = 'Map View';
      // Hide vertical line in sketch view
      document.getElementById('verticalLine').style.height = '0';
    } else {
      overlay.style.display = 'none';
      mapEl.style.filter = 'none';
      toggle.setAttribute('aria-pressed', 'false');
      toggle.querySelector('.sketch-toggle-text').textContent = 'Sketch View';
      // Restore vertical line if segment selected
      if (selectedSegmentId) {
        // Recompute vertical line
        const features = map.queryRenderedFeatures({ layers: ['street-selected'] });
        if (features.length > 0) {
          const center = map.getCanvas().getBoundingClientRect();
          // Get screen coordinates of selected segment
          const coords = map.project(features[0].geometry.coordinates[0]);
          updateVerticalLine(coords);
        }
      }
    }
  });
}

function createSketchPins() {
  const pinsContainer = document.getElementById('sketchPins');
  pinsContainer.innerHTML = '';

  SKETCH_PINS.forEach((lm, index) => {
    const pin = document.createElement('div');
    pin.className = 'sketch-pin';
    pin.style.left = lm.x;
    pin.style.top = lm.y;
    pin.dataset.label = lm.name;
    pin.title = lm.name;
    pin.setAttribute('aria-label', lm.name);
    pin.innerHTML = `<span class="pin-number">${index + 1}</span>`;
    pin.addEventListener('click', () => {
      // Fly to the actual location on the map
      if (!sketchViewActive) return;
      const toggle = document.getElementById('sketchToggle');
      toggle.click(); // Switch to map view
      setTimeout(() => {
        map.flyTo({
          center: [lm.lon, lm.lat],
          zoom: 17,
          pitch: 60,
          bearing: 29,
          duration: 1500
        });
      }, 300);
    });
    pinsContainer.appendChild(pin);
  });
}

// Layer visibility toggles
function updateLayerVisibility() {
  const toggles = {
    toggleSegments: 'streets',
    toggleCrimes: 'crimes-density',
    toggleLights: 'lights-layer'
  };

  Object.entries(toggles).forEach(([toggleId, layerId]) => {
    const checkbox = document.getElementById(toggleId);
    if (checkbox && map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, 'visibility', checkbox.checked ? 'visible' : 'none');
    }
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
      const query = e.target.value.toLowerCase().trim();
      if (query.length < 2) {
        searchResults.classList.remove('open');
        searchResults.innerHTML = '';
        return;
      }
      const matches = streetIndex
        .filter(s => s.name.toLowerCase().includes(query))
        .slice(0, 10);
      if (matches.length === 0) {
        searchResults.classList.remove('open');
        searchResults.innerHTML = '<div class="search-result-item">No matches</div>';
        return;
      }
      searchResults.innerHTML = matches.map(s => `
        <button class="search-result-item" data-lon="${s.centroid_lon}" data-lat="${s.centroid_lat}" data-name="${escapeHtml(s.name)}">
          <div class="search-result-name">${escapeHtml(s.name)}</div>
          <div class="search-result-meta">${s.segment_count} segments, ${s.total_length_ft.toLocaleString()} ft total</div>
        </button>
      `).join('');
      searchResults.classList.add('open');
    }, 150);
  });

  // Search result click
  searchResults.addEventListener('click', (e) => {
    const btn = e.target.closest('.search-result-item[data-lon]');
    if (btn) {
      const lon = parseFloat(btn.dataset.lon);
      const lat = parseFloat(btn.dataset.lat);
      const name = btn.dataset.name;
      flyToLocation(lon, lat, name);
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
    map.flyTo({
      center: MAP_CONFIG.center,
      zoom: MAP_CONFIG.zoom,
      pitch: MAP_CONFIG.pitch,
      bearing: MAP_CONFIG.bearing,
      duration: 1500
    });
  });

  // Layer toggles
  ['Segments', 'Crimes', 'Lights'].forEach((layer) => {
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
          map.flyTo({
            center: MAP_CONFIG.center,
            zoom: MAP_CONFIG.zoom,
            pitch: MAP_CONFIG.pitch,
            bearing: MAP_CONFIG.bearing
          });
          break;
        case 'Escape':
          closeSegmentCard();
          break;
      }
    });
  });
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
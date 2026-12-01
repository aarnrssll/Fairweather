// Radar map: NOAA/NWS radar for the lower 48 states, RainViewer everywhere else.
// Uses Leaflet (vendor/leaflet, loaded as a classic script → window.L) over CARTO base tiles.
// The inline map is fixed in place so the page scrolls normally; "Full screen" makes it draggable.

import { fmtTime, timeAgo } from './format.js';

const CONUS = { s: 24, n: 50, w: -125.5, e: -66 };
const NOAA_WMS = 'https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/ows';
const RV_INDEX = 'https://api.rainviewer.com/public/weather-maps.json';
const STEP = 10 * 60 * 1000; // one frame every 10 minutes
const FRAMES = 13; // 2 hours
const FRAME_MS = 550;
const HOLD_MS = 1800;
const OPACITY = 0.8;

const ICONS = {
  play: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/></svg>',
  expand: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
};

let inst = null;

export function radarSource(place) {
  const { lat, lon } = place;
  return lat >= CONUS.s && lat <= CONUS.n && lon >= CONUS.w && lon <= CONUS.e ? 'noaa' : 'rainviewer';
}

/**
 * Put the radar into `el`. If the same place is already showing, the existing map is moved
 * over (no reload); otherwise a new map is built.
 */
export function mountRadar(el, place, tz) {
  const id = `${place.lat.toFixed(3)},${place.lon.toFixed(3)}`;
  if (inst && inst.id === id && !inst.failed) {
    inst.tz = tz;
    el.appendChild(inst.root);
    inst.map.invalidateSize();
    return inst;
  }
  destroyRadar();
  if (!window.L) {
    el.innerHTML = '<p class="radar-msg">The radar map couldn’t load.</p>';
    return null;
  }
  inst = createRadar(el, place, tz, id);
  return inst;
}

export function destroyRadar() {
  if (!inst) return;
  inst.destroy();
  inst = null;
}

function createRadar(el, place, tz, id) {
  const L = window.L;
  const source = radarSource(place);
  const root = document.createElement('div');
  root.className = 'radar';
  root.innerHTML = `
    <div class="radar-map" role="region" aria-label="Radar map"></div>
    <div class="radar-bar">
      <button class="icon-btn radar-play" type="button" aria-label="Play radar loop" disabled>${ICONS.play}</button>
      <input class="radar-slider" type="range" min="0" max="0" value="0" step="1" aria-label="Radar time" disabled>
      <span class="radar-time" aria-live="polite">Loading…</span>
      <button class="icon-btn radar-expand" type="button" aria-label="Full screen radar">${ICONS.expand}</button>
    </div>
    <div class="radar-legend" aria-hidden="true"><span>Light</span><span class="radar-scale radar-scale-${source}"></span><span>Heavy</span></div>
    <p class="radar-msg" hidden></p>`;
  el.appendChild(root);

  const mapEl = root.querySelector('.radar-map');
  const playBtn = root.querySelector('.radar-play');
  const slider = root.querySelector('.radar-slider');
  const timeEl = root.querySelector('.radar-time');
  const expandBtn = root.querySelector('.radar-expand');
  const msg = root.querySelector('.radar-msg');

  const map = L.map(mapEl, {
    center: [place.lat, place.lon],
    zoom: 7,
    minZoom: 3,
    maxZoom: 10, // radar has no extra detail beyond this; more zoom only costs memory
    zoomControl: true,
    attributionControl: true,
    dragging: false,
    touchZoom: false,
    scrollWheelZoom: false,
    doubleClickZoom: false,
    boxZoom: false,
    keyboard: false,
    tap: false,
  });
  map.attributionControl.setPrefix(false);
  map.createPane('radar').style.zIndex = 350;
  const labelsPane = map.createPane('labels');
  labelsPane.style.zIndex = 450;
  labelsPane.style.pointerEvents = 'none';

  // OpenStreetMap standard tiles (free, no key; credit required). In dark mode the base map is
  // darkened with a CSS filter (.radar-base), which leaves the radar colors untouched.
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    keepBuffer: 1,
    updateWhenZooming: false,
    className: 'radar-base',
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  // Dark when the app's colors are dark: a dark theme, or "Automatic" with the phone in dark mode.
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)');
  const onScheme = () => root.classList.toggle('is-dark', getComputedStyle(document.documentElement).colorScheme.includes('dark'));
  onScheme();
  dark?.addEventListener?.('change', onScheme);
  window.addEventListener('themechange', onScheme);

  L.circleMarker([place.lat, place.lon], {
    radius: 6, color: '#ffffff', weight: 2, fillColor: '#1b64be', fillOpacity: 1, pane: 'labels', interactive: false,
  }).addTo(map);

  // ---- Frames ----
  // Memory matters on iPhone: at most two radar layers are ever on the map, the frame being
  // shown and (while playing) the next one loading in the background. Others are removed so
  // their images can be freed.
  let frames = []; // { time, make() }
  let index = 0;
  let playing = false;
  let timer = null;
  let shown = null; // { i, layer }
  let preloaded = null; // { i, layer, ready }

  function addLayer(i) {
    const layer = frames[i].make();
    layer.setOpacity(0);
    layer.addTo(map);
    return layer;
  }

  function dropPreloaded() {
    preloaded?.layer.remove();
    preloaded = null;
  }

  function show(i) {
    index = i;
    let layer;
    if (preloaded?.i === i) { layer = preloaded.layer; preloaded = null; }
    else if (shown?.i === i) layer = shown.layer;
    else layer = addLayer(i);
    layer.setOpacity(OPACITY);
    if (shown && shown.layer !== layer) shown.layer.remove();
    shown = { i, layer };
    if (preloaded && preloaded.i === i) preloaded = null;
    slider.value = String(i);
    const t = frames[i].time;
    const latest = i === frames.length - 1;
    timeEl.textContent = `${fmtTime(t, api.tz)}${latest ? ' · latest' : ` · ${timeAgo(t)}`}`;
  }

  /** Start loading frame i in the background (hidden), replacing any earlier preload. */
  function preload(i) {
    if (preloaded?.i === i || shown?.i === i) return;
    dropPreloaded();
    const layer = addLayer(i);
    const p = { i, layer, ready: false };
    layer.once('load', () => { p.ready = true; });
    preloaded = p;
  }

  function step() {
    const next = (index + 1) % frames.length;
    let done = false;
    const go = () => {
      if (done || !playing) return;
      done = true;
      show(next);
      preload((next + 1) % frames.length);
      timer = setTimeout(step, next === frames.length - 1 ? HOLD_MS : FRAME_MS);
    };
    // Wait for the next frame's images (up to 1.5 s) so the loop doesn't flash empty frames.
    if (preloaded?.i === next && !preloaded.ready) {
      preloaded.layer.once('load', go);
      timer = setTimeout(go, 1500);
    } else {
      go();
    }
  }
  function play() {
    if (!frames.length) return;
    playing = true;
    preload((index + 1) % frames.length);
    playBtn.innerHTML = ICONS.pause;
    playBtn.setAttribute('aria-label', 'Pause radar loop');
    clearTimeout(timer);
    timer = setTimeout(step, index === frames.length - 1 ? 400 : FRAME_MS);
  }
  function pause() {
    playing = false;
    clearTimeout(timer);
    dropPreloaded();
    playBtn.innerHTML = ICONS.play;
    playBtn.setAttribute('aria-label', 'Play radar loop');
  }

  // Zooming reloads every radar layer on the map, so pause the loop and keep just the shown frame.
  map.on('zoomstart', () => { if (playing) pause(); else dropPreloaded(); });

  playBtn.addEventListener('click', () => (playing ? pause() : play()));
  slider.addEventListener('input', () => { pause(); show(Number(slider.value)); });

  const onVisibility = () => { if (document.hidden && playing) pause(); };
  document.addEventListener('visibilitychange', onVisibility);

  // ---- Full screen ----
  const interactions = ['dragging', 'touchZoom', 'scrollWheelZoom', 'doubleClickZoom', 'keyboard'];
  function setFull(on) {
    root.classList.toggle('is-full', on);
    document.body.classList.toggle('radar-full', on);
    interactions.forEach((h) => map[h][on ? 'enable' : 'disable']());
    expandBtn.innerHTML = on ? ICONS.close : ICONS.expand;
    expandBtn.setAttribute('aria-label', on ? 'Close full screen radar' : 'Full screen radar');
    map.invalidateSize();
    if (!on) map.setView([place.lat, place.lon], 7);
  }
  expandBtn.addEventListener('click', () => setFull(!root.classList.contains('is-full')));
  const onKey = (e) => { if (e.key === 'Escape' && root.classList.contains('is-full')) setFull(false); };
  document.addEventListener('keydown', onKey);

  // ---- Load the frame list ----
  (source === 'noaa' ? noaaFrames() : rainviewerFrames())
    .then((list) => {
      if (!list.length) throw new Error('no frames');
      frames = list;
      slider.max = String(frames.length - 1);
      slider.disabled = false;
      playBtn.disabled = false;
      show(frames.length - 1);
    })
    .catch(() => {
      api.failed = true;
      timeEl.textContent = '';
      msg.hidden = false;
      msg.textContent = navigator.onLine === false
        ? 'Radar needs an internet connection.'
        : 'Radar isn’t available right now. Try again later.';
    });

  const api = {
    id,
    source,
    failed: false,
    tz,
    root,
    map,
    get frames() { return frames; },
    get index() { return index; },
    /** Radar layers currently on the map (at most 2). */
    get radarLayerCount() { let n = 0; map.eachLayer((l) => { if (l.options?.pane === 'radar') n++; }); return n; },
    get playing() { return playing; },
    play, pause, show, setFull,
    destroy() {
      pause();
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('keydown', onKey);
      dark?.removeEventListener?.('change', onScheme);
      window.removeEventListener('themechange', onScheme);
      document.body.classList.remove('radar-full');
      map.remove();
      root.remove();
    },
  };
  return api;
}

async function getWithTimeout(url, ms, as = 'json') {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return as === 'json' ? await res.json() : await res.text();
  } finally {
    clearTimeout(t);
  }
}

/** NOAA/NWS MRMS base reflectivity (WMS with a time dimension, ~2-minute updates). */
async function noaaFrames() {
  let times = [];
  try {
    const xml = await getWithTimeout(`${NOAA_WMS}?service=WMS&request=GetCapabilities&version=1.3.0`, 10000, 'text');
    const m = /<Dimension[^>]*name="time"[^>]*>([^<]+)<\/Dimension>/.exec(xml);
    if (m) times = m[1].split(',').map((s) => Date.parse(s.trim())).filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
  } catch (e) {
    // No connection: give up (the map can't load either). Other failures: use computed times.
    if (navigator.onLine === false || e instanceof TypeError) throw e;
  }

  let picked;
  if (times.length) {
    // Latest frame, then the nearest available frame every 10 minutes back.
    const latest = times[times.length - 1];
    const set = new Set();
    for (let k = FRAMES - 1; k >= 0; k--) {
      const target = latest - k * STEP;
      let best = times[0];
      for (const t of times) if (Math.abs(t - target) < Math.abs(best - target)) best = t;
      set.add(best);
    }
    picked = [...set].sort((a, b) => a - b);
  } else {
    // The server returns the nearest frame to any requested time.
    const latest = Math.floor((Date.now() - 4 * 60e3) / 120000) * 120000;
    picked = Array.from({ length: FRAMES }, (_, k) => latest - (FRAMES - 1 - k) * STEP);
  }
  return picked.map((time) => ({
    time,
    make: () => window.L.tileLayer.wms(NOAA_WMS, {
      layers: 'conus_bref_qcd',
      format: 'image/png',
      transparent: true,
      version: '1.3.0',
      time: new Date(time).toISOString(),
      tileSize: 256, // smaller images: much less memory per zoom step on iPhone
      keepBuffer: 1,
      updateWhenZooming: false,
      pane: 'radar',
      attribution: 'Radar: <a href="https://www.weather.gov/">NOAA/NWS</a>',
    }),
  }));
}

/** RainViewer: free for personal use with credit; past 2 hours, zoom up to 7. */
async function rainviewerFrames() {
  const data = await getWithTimeout(RV_INDEX, 10000);
  const past = data?.radar?.past || [];
  return past.map((f) => ({
    time: f.time * 1000,
    make: () => window.L.tileLayer(`${data.host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`, {
      maxNativeZoom: 7,
      maxZoom: 10,
      keepBuffer: 1,
      updateWhenZooming: false,
      pane: 'radar',
      attribution: 'Radar: <a href="https://www.rainviewer.com/">RainViewer</a>',
    }),
  }));
}

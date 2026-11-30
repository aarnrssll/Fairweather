// Current location, favorites, last viewed place, cached weather — all stored on the phone.

import { US_STATES } from './sources/openmeteo.js';
import { normalizeUnits } from './format.js';
import { fetchJson } from './sources/openmeteo.js';
import { getPoint } from './sources/nws.js';

const K = {
  favorites: 'wx.favorites',
  last: 'wx.last',
  current: 'wx.currentPlace',
  units: 'wx.units',
  layout: 'wx.layout',
  data: 'wx.data.',
};

function read(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : JSON.parse(v);
  } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}
function remove(key) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

export function placeId(p) {
  return `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;
}

/** Short label: "Georgetown, CO" in the US, "London, United Kingdom" elsewhere. */
export function placeLabel(p) {
  if (!p) return '';
  const region = p.countryCode === 'US' ? (US_STATES[p.admin1] || p.admin1) : (p.country || p.admin1);
  return region ? `${p.name}, ${region}` : p.name;
}
export function placeSubtitle(p) {
  if (!p) return '';
  return [p.admin1, p.countryCode === 'US' ? 'US' : p.country].filter(Boolean).join(', ');
}

// ---- Favorites ----
export function getFavorites() {
  const list = read(K.favorites, []);
  return Array.isArray(list) ? list.filter((p) => p && typeof p.lat === 'number') : [];
}
function saveFavorites(list) { write(K.favorites, list); }
export function isFavorite(p) {
  if (!p) return false;
  const id = placeId(p);
  return getFavorites().some((f) => placeId(f) === id);
}
export function addFavorite(p) {
  const list = getFavorites();
  if (list.some((f) => placeId(f) === placeId(p))) return list;
  const clean = pickPlace(p);
  list.push(clean);
  saveFavorites(list);
  return list;
}
export function removeFavorite(p) {
  const id = placeId(p);
  const list = getFavorites().filter((f) => placeId(f) !== id);
  saveFavorites(list);
  return list;
}
export function moveFavorite(p, delta) {
  const list = getFavorites();
  const i = list.findIndex((f) => placeId(f) === placeId(p));
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return list;
  [list[i], list[j]] = [list[j], list[i]];
  saveFavorites(list);
  return list;
}

function pickPlace(p) {
  return {
    name: p.name, admin1: p.admin1 || '', country: p.country || '', countryCode: p.countryCode || '',
    lat: p.lat, lon: p.lon, elevation: p.elevation ?? null,
  };
}

// ---- Last viewed: { type: 'current' } or { type: 'place', place } ----
export function getLast() { return read(K.last, null); }
export function setLast(sel) {
  write(K.last, sel.type === 'current' ? { type: 'current' } : { type: 'place', place: pickPlace(sel.place) });
}

export function getTheme() {
  const t = read('wx.theme', 'auto');
  return ['auto', 'light', 'dark'].includes(t) ? t : 'auto';
}
export function setTheme(t) { write('wx.theme', t); }

export function getUnits() {
  const saved = read(K.units, null);
  const units = normalizeUnits(saved);
  // Save the cleaned-up value, so settings from older versions are stored in today's format.
  if (JSON.stringify(saved) !== JSON.stringify(units)) write(K.units, units);
  return units;
}
export function setUnits(u) { write(K.units, normalizeUnits(u)); }

// ---- Main-screen layout: order and visibility of sections and condition tiles ----
export const SECTIONS = [['radar', 'Radar'], ['graph', 'Forecast graph'], ['daily', '7-day forecast']];
// Third value: shown by default. New graphs start switched off.
export const GRAPHS = [
  ['temp', 'Temperature'], ['precip', 'Precipitation & clouds'], ['wind', 'Wind'], ['pressure', 'Pressure'],
  ['humidity', 'Humidity', false], ['uv', 'UV index', false],
];
export const GRAPH_EXTRAS = [['feels', 'Feels like on the Temperature graph'], ['pop', 'Chance of precipitation on the Precipitation graph']];
export const GRAPH_DAYS = [1, 2, 3, 5, 7, 10, 14];
const DEFAULT_GRAPH_DAYS = 7;
export const TILES = [['wind', 'Wind'], ['humidity', 'Humidity'], ['pressure', 'Pressure'], ['aqi', 'Air quality'], ['uv', 'UV index'], ['sun', 'Sunrise & sunset']];

function normalizeList(list, known) {
  const ids = known.map(([id]) => id);
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (item && ids.includes(item.id) && !out.some((x) => x.id === item.id)) out.push({ id: item.id, visible: item.visible !== false });
  }
  for (const [id, , shown] of known) if (!out.some((x) => x.id === id)) out.push({ id, visible: shown !== false });
  return out;
}
function normalizeLayout(l = {}) {
  return {
    sections: normalizeList(l.sections, SECTIONS),
    tiles: normalizeList(l.tiles, TILES),
    graphs: normalizeList(l.graphs, GRAPHS),
    graphDays: GRAPH_DAYS.includes(l.graphDays) ? l.graphDays : DEFAULT_GRAPH_DAYS,
    graphExtras: Object.fromEntries(GRAPH_EXTRAS.map(([id]) => [id, l.graphExtras?.[id] === true])),
  };
}
export function defaultLayout() { return normalizeLayout(); }
export function getLayout() { return normalizeLayout(read(K.layout, null) || {}); }
export function setLayout(l) { write(K.layout, normalizeLayout(l)); }

export function getSavedCurrentPlace() { return read(K.current, null); }

// ---- Cached weather, so the app opens instantly and works offline ----
export function getCachedWeather(p) { return read(K.data + placeId(p), null); }
export function setCachedWeather(p, model) {
  if (write(K.data + placeId(p), model)) return;
  // Storage full: drop other cached places, then try once more.
  try {
    const keep = new Set([K.data + placeId(p)]);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(K.data) && !keep.has(k)) remove(k);
    }
  } catch { /* ignore */ }
  write(K.data + placeId(p), model);
}

// ---- Current location ----
export class LocationError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function getPosition() {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new LocationError('unsupported', 'This browser can’t share your location.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(pos.coords),
      (err) => {
        if (err.code === 1) reject(new LocationError('denied', 'Location access is turned off.'));
        else if (err.code === 3) reject(new LocationError('timeout', 'Finding your location took too long.'));
        else reject(new LocationError('unavailable', 'Your location isn’t available right now.'));
      },
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 10 * 60 * 1000 },
    );
  });
}

/** Ask the phone for its location and work out a place name. */
export async function locate() {
  const coords = await getPosition();
  const lat = coords.latitude;
  const lon = coords.longitude;
  const place = {
    name: null, admin1: '', country: '', countryCode: '', lat, lon,
    elevation: coords.altitude ?? null, isCurrent: true,
  };
  // US: NWS gives the nearest town. Elsewhere: BigDataCloud's free client-side lookup.
  try {
    const pt = await getPoint(lat, lon);
    if (pt?.city) {
      const stateName = Object.keys(US_STATES).find((k) => US_STATES[k] === pt.state) || pt.state;
      Object.assign(place, { name: pt.city, admin1: stateName, country: 'United States', countryCode: 'US' });
    }
  } catch { /* fall through */ }
  if (!place.name) {
    try {
      const p = new URLSearchParams({ latitude: lat.toFixed(4), longitude: lon.toFixed(4), localityLanguage: 'en' });
      const r = await fetchJson(`https://api.bigdatacloud.net/data/reverse-geocode-client?${p}`, { timeout: 6000 });
      const name = r.city || r.locality || r.principalSubdivision;
      if (name) {
        Object.assign(place, {
          name, admin1: r.principalSubdivision || '', country: shortCountry(r.countryName, r.countryCode),
          countryCode: r.countryCode || '',
        });
      }
    } catch { /* fall through */ }
  }
  if (!place.name) place.name = `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
  // Altitude from the phone is often missing or rough; let the forecast use its own terrain data.
  place.elevation = null;
  write(K.current, place);
  return place;
}

function shortCountry(name, code) {
  const short = { GB: 'United Kingdom', US: 'United States', RU: 'Russia', KR: 'South Korea', IR: 'Iran' };
  return short[code] || (name || '').replace(/\s*\(the\)$/i, '');
}

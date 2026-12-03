// User settings: units, appearance and the main-screen layout, plus the settings version.
//
// Settings are saved under their own keys (the early script in index.html reads 'wx.theme'
// directly to avoid a flash of the wrong colors).
//
// ---- Changing what's saved ----
// When a change needs settings already saved on phones to be updated (for example a new tile or
// graph that saved layouts should get, or a renamed option), raise SETTINGS_VERSION and add a step
// to MIGRATIONS under the new number. Steps run once, in order, the next time the app starts.
// A fresh install has nothing to upgrade and is simply stamped with the current version.

import { read, write, remove } from './storage.js';
import { UNIT_PRESETS } from './format.js';

const K = { version: 'wx.settingsVersion', units: 'wx.units', theme: 'wx.theme', layout: 'wx.layout', graphHint: 'wx.graphHintSeen', graphDetails: 'wx.graphDetails' };

export const SETTINGS_VERSION = 4;

/**
 * Upgrade steps, keyed by the version they upgrade *to*. Each receives the saved settings
 * { units, theme, layout } (a value is null when that setting was never saved) and returns them.
 * Example for a new tile:
 *   2: (s) => { s.layout?.tiles.push({ id: 'dewpoint', visible: true }); return s; },
 */
export const MIGRATIONS = {
  // 2: the "Pressure change (3 h)" graph was added; saved layouts get it, switched off.
  2: (s) => {
    if (s.layout?.graphs && !s.layout.graphs.some((g) => g.id === 'ptrend')) s.layout.graphs.push({ id: 'ptrend', visible: false });
    return s;
  },
  // 3: snow and mountain conditions: "Snow depth" and "Freezing level" graphs and a "Snow" tile, switched off.
  3: (s) => {
    const add = (list, id) => { if (list && !list.some((x) => x.id === id)) list.push({ id, visible: false }); };
    add(s.layout?.graphs, 'snowdepth');
    add(s.layout?.graphs, 'freeze');
    add(s.layout?.tiles, 'snow');
    return s;
  },
  // 4: the graph shows at most 10 days (it used to offer 14).
  4: (s) => {
    if (s.layout && s.layout.graphDays > GRAPH_DAYS_MAX) s.layout.graphDays = GRAPH_DAYS_MAX;
    return s;
  },
};

/** Apply the steps after `from` up to `to`. Pure, so it can be tested with sample steps. */
export function migrate(saved, from, to = SETTINGS_VERSION, steps = MIGRATIONS) {
  let s = saved;
  for (let v = from + 1; v <= to; v++) if (steps[v]) s = steps[v](s);
  return s;
}

/** Run once at startup, before any setting is read. */
export function runMigrations() {
  const from = read(K.version, null);
  if (from === SETTINGS_VERSION) return;
  if (from != null && from < SETTINGS_VERSION) {
    const s = migrate({ units: read(K.units, null), theme: read(K.theme, null), layout: read(K.layout, null) }, from);
    for (const k of ['units', 'theme', 'layout']) if (s[k] != null) write(K[k], s[k]);
  }
  write(K.version, SETTINGS_VERSION);
}

// ---- One-time hint on the forecast graph ----
export function graphHintSeen() { return read(K.graphHint, false) === true; }
export function setGraphHintSeen() { write(K.graphHint, true); }

// ---- The graph's details (the hour's values) open or closed: closed unless it was left open ----
export function graphDetailsOpen() { return read(K.graphDetails, false) === true; }
export function setGraphDetailsOpen(open) { if (open) write(K.graphDetails, true); else remove(K.graphDetails); }

// ---- Appearance: 'auto' | 'light' | 'dark' ----
export function getTheme() { return read(K.theme, 'auto'); }
export function setTheme(t) { write(K.theme, t); }

// ---- Units: { temp, wind, precip, pressure } ----
export function getUnits() { return read(K.units, null) || { ...UNIT_PRESETS.us }; }
export function setUnits(u) { write(K.units, u); }

// ---- Main-screen layout: order and visibility of sections, condition tiles and graphs ----
export const SECTIONS = [['daily', 'Next 7 days'], ['graph', 'Forecast graph'], ['radar', 'Radar']];
// Third value: shown by default. New graphs and tiles start switched off.
export const GRAPHS = [
  ['temp', 'Temperature'], ['precip', 'Precipitation & clouds'], ['wind', 'Wind'], ['pressure', 'Pressure'],
  ['humidity', 'Humidity', false], ['uv', 'UV index', false], ['ptrend', 'Pressure change (3 h)', false],
  ['snowdepth', 'Snow depth', false], ['freeze', 'Freezing level', false],
];
// A saved layout without a key (e.g. one saved before 'band' existed) counts as off.
export const GRAPH_EXTRAS = [
  ['feels', 'Feels like on the Temperature graph'],
  ['dew', 'Dew point on the Temperature graph'],
  ['pop', 'Chance of precipitation on the Precipitation graph'],
  ['band', 'Range of model runs on the Temperature graph'],
  ['bandPressure', 'Range of model runs on the Pressure graph'],
  ['bandGusts', 'Range of model runs on the Wind graph (gusts)'],
];
// The graph's time period: 1 to 10 days (the finest ensemble forecasts reach 10 days, and a longer graph is mostly guesswork).
export const GRAPH_DAYS_MIN = 1;
export const GRAPH_DAYS_MAX = 10;
const DEFAULT_GRAPH_DAYS = 7;
export const TILES = [['wind', 'Wind'], ['humidity', 'Humidity'], ['pressure', 'Pressure'], ['aqi', 'Air quality'], ['uv', 'UV index'], ['sun', 'Sunrise & sunset'],
  ['snow', 'Snow', false]];

const defaults = (known) => known.map(([id, , shown]) => ({ id, visible: shown !== false }));
export function defaultLayout() {
  return {
    sections: defaults(SECTIONS),
    tiles: defaults(TILES),
    graphs: defaults(GRAPHS),
    graphDays: DEFAULT_GRAPH_DAYS,
    graphExtras: Object.fromEntries(GRAPH_EXTRAS.map(([id]) => [id, false])),
  };
}
export function getLayout() {
  const l = read(K.layout, null) || defaultLayout();
  // Keep the time period a whole number within range, whatever was saved.
  const d = Math.round(Number(l.graphDays));
  l.graphDays = Number.isFinite(d) ? Math.min(GRAPH_DAYS_MAX, Math.max(GRAPH_DAYS_MIN, d)) : DEFAULT_GRAPH_DAYS;
  return l;
}
export function setLayout(l) { write(K.layout, l); }

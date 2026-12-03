// Forecast confidence: how much the runs of a weather ensemble disagree.
//
// A weather model is run many times from slightly different starting points (an "ensemble"). When the runs
// agree the forecast is trustworthy; when they scatter it isn't. Open-Meteo serves the GFS ensemble (31 runs,
// 10 days), the same model family as the forecast line in the US. For each hour and each variable we keep how
// far the 10th and 90th percentiles lie from the runs' median (offsets), so the graph can draw a band around
// the line it already shows (the line comes from Open-Meteo's blend of models and can differ from any one
// ensemble). Temperature, pressure and wind gusts can have a band; each variable costs about 3 requests.

import { fetchJson } from './sources/openmeteo.js';
import { convPressure, convWind } from './format.js';

const ENSEMBLE = 'https://ensemble-api.open-meteo.com/v1/ensemble';
export const ENSEMBLE_MODEL = 'gfs025';
export const SPREAD_DAYS = 10;
export const SPREAD_MAX_AGE_MS = 6 * 3600 * 1000; // the ensemble is updated about every 6 hours
const MIN_RUNS = 10; // fewer valid runs than this for an hour: no band for it
const REQUEST_TIMEOUT_MS = 10000;

export const TEMP = 'temperature_2m';
export const PRESSURE = 'pressure_msl';
export const GUSTS = 'wind_gusts_10m';

/**
 * Which ensemble variables the current layout needs: a range's switch is on (Settings › Forecast graph) and
 * the graph panel it belongs to is showing.
 */
export function spreadVariablesNeeded(layout) {
  const on = layout?.graphExtras || {};
  const shown = (id) => !!layout?.graphs?.some((g) => g.id === id && g.visible);
  if (!layout?.sections?.some((s) => s.id === 'graph' && s.visible)) return [];
  const need = [];
  if (on.band && shown('temp')) need.push(TEMP);
  if (on.bandPressure && shown('pressure')) need.push(PRESSURE);
  if (on.bandGusts && shown('wind')) need.push(GUSTS);
  return need;
}

export function spreadUrl(place, variables = [TEMP]) {
  const p = new URLSearchParams({
    latitude: place.lat.toFixed(4),
    longitude: place.lon.toFixed(4),
    hourly: variables.join(','),
    models: ENSEMBLE_MODEL,
    timezone: 'auto',
    timeformat: 'unixtime',
    forecast_days: String(SPREAD_DAYS),
  });
  if (place.elevation != null) p.set('elevation', String(Math.round(place.elevation))); // same altitude as the forecast
  return `${ENSEMBLE}?${p}`;
}

/** One request (no retry) for all the variables. Resolves to the spread, or throws if there was nothing usable. */
export async function getSpread(place, variables = [TEMP]) {
  const spread = spreadFromEnsemble(await fetchJson(spreadUrl(place, variables), { timeout: REQUEST_TIMEOUT_MS }), variables);
  if (!spread) throw new Error('No usable ensemble runs');
  return spread;
}

/** The p-th percentile (0–1) of an ascending list, by linear interpolation. */
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const frac = at - lo;
  return lo + 1 >= sorted.length ? sorted[lo] : sorted[lo] * (1 - frac) + sorted[lo + 1] * frac;
}

const round1 = (v) => Math.round(v * 10) / 10;

/**
 * Turn an ensemble response (hourly.time plus one array per run and variable: `temperature_2m` for the control
 * run and `temperature_2m_member01`…) into { time (ms), vars: { [variable]: { lo, hi } }, fetchedAt, members,
 * model }. `lo` and `hi` are offsets from the runs' median, in the variable's own unit, null for an hour with
 * fewer than 10 usable runs. Returns null when no variable has any usable hour.
 */
export function spreadFromEnsemble(json, variables = [TEMP], now = Date.now()) {
  const h = json?.hourly;
  if (!h || !Array.isArray(h.time)) return null;
  const vars = {};
  let usable = false;
  let members = 0;
  for (const v of variables) {
    const keys = Object.keys(h).filter((k) => k === v || (k.startsWith(`${v}_member`) && /^\d+$/.test(k.slice(v.length + 7))));
    members = Math.max(members, keys.length);
    const lo = [];
    const hi = [];
    for (let i = 0; i < h.time.length; i++) {
      const runs = keys.map((k) => h[k]?.[i]).filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
      if (runs.length < MIN_RUNS) { lo.push(null); hi.push(null); continue; }
      const median = percentile(runs, 0.5);
      lo.push(round1(percentile(runs, 0.1) - median));
      hi.push(round1(percentile(runs, 0.9) - median));
      usable = true;
    }
    vars[v] = { lo, hi };
  }
  return usable ? { time: h.time.map((t) => t * 1000), vars, fetchedAt: now, members, model: ENSEMBLE_MODEL } : null;
}

/** The offsets for one variable; also reads the older saved shape ({ time, lo, hi }: temperature only). */
export function spreadVar(spread, name) {
  if (!spread) return null;
  if (spread.vars) return spread.vars[name] || null;
  return name === TEMP && Array.isArray(spread.lo) ? { lo: spread.lo, hi: spread.hi } : null;
}

/** Whether a saved spread has all of these variables. */
export function spreadHas(spread, names) {
  return names.every((n) => !!spreadVar(spread, n));
}

/** A temperature difference in display units: °F degrees are 9/5 of °C degrees (no +32, which is for temperatures). */
export function deltaToUnit(deltaC, units) {
  return units.temp === 'F' ? (deltaC * 9) / 5 : deltaC;
}

/** A difference of the given variable in display units. Pressure and wind are plain scale factors. */
export function deltaFor(variable, delta, units) {
  if (variable === PRESSURE) return convPressure(delta, units);
  if (variable === GUSTS) return convWind(delta, units);
  return deltaToUnit(delta, units);
}

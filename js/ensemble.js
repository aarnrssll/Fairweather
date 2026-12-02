// Forecast confidence: how much the runs of a weather ensemble disagree about the temperature.
//
// A weather model is run many times from slightly different starting points (an "ensemble"). When the runs
// agree the forecast is trustworthy; when they scatter it isn't. Open-Meteo serves the GFS ensemble (31 runs,
// 10 days), the same model family as the forecast line in the US. For each hour we keep how far the 10th and
// 90th percentiles lie from the runs' median (offsets in °C), so the graph can draw a band around the line
// it already shows (the line comes from Open-Meteo's blend of models and can differ from any one ensemble).

import { fetchJson } from './sources/openmeteo.js';

const ENSEMBLE = 'https://ensemble-api.open-meteo.com/v1/ensemble';
export const ENSEMBLE_MODEL = 'gfs025';
export const SPREAD_DAYS = 10;
export const SPREAD_MAX_AGE_MS = 6 * 3600 * 1000; // the ensemble is updated about every 6 hours
const MIN_RUNS = 10; // fewer valid runs than this for an hour: no band for it
const REQUEST_TIMEOUT_MS = 10000;

export function spreadUrl(place) {
  const p = new URLSearchParams({
    latitude: place.lat.toFixed(4),
    longitude: place.lon.toFixed(4),
    hourly: 'temperature_2m',
    models: ENSEMBLE_MODEL,
    timezone: 'auto',
    timeformat: 'unixtime',
    forecast_days: String(SPREAD_DAYS),
  });
  if (place.elevation != null) p.set('elevation', String(Math.round(place.elevation))); // same altitude as the forecast
  return `${ENSEMBLE}?${p}`;
}

/** One request (no retry). Resolves to the spread, or throws if the service didn't answer or sent no usable runs. */
export async function getSpread(place) {
  const spread = spreadFromEnsemble(await fetchJson(spreadUrl(place), { timeout: REQUEST_TIMEOUT_MS }));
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
 * Turn an ensemble response (hourly.time plus one temperature_2m array per run: `temperature_2m` for the
 * control run and `temperature_2m_member01`…) into { time (ms), lo, hi (°C offsets from the median), fetchedAt,
 * members, model }, or null when no hour has enough runs.
 */
export function spreadFromEnsemble(json, now = Date.now()) {
  const h = json?.hourly;
  if (!h || !Array.isArray(h.time)) return null;
  const keys = Object.keys(h).filter((k) => /^temperature_2m(_member\d+)?$/.test(k));
  const time = [];
  const lo = [];
  const hi = [];
  for (let i = 0; i < h.time.length; i++) {
    const runs = keys.map((k) => h[k]?.[i]).filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
    if (runs.length < MIN_RUNS) continue;
    const median = percentile(runs, 0.5);
    time.push(h.time[i] * 1000);
    lo.push(round1(percentile(runs, 0.1) - median));
    hi.push(round1(percentile(runs, 0.9) - median));
  }
  return time.length ? { time, lo, hi, fetchedAt: now, members: keys.length, model: ENSEMBLE_MODEL } : null;
}

/** A temperature difference in display units: °F degrees are 9/5 of °C degrees (no +32, which is for temperatures). */
export function deltaToUnit(deltaC, units) {
  return units.temp === 'F' ? (deltaC * 9) / 5 : deltaC;
}

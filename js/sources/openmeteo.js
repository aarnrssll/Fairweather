// Open-Meteo: forecast, air quality, geocoding. Free for non-commercial use, no key.
// Data © Open-Meteo.com, CC BY 4.0.
// Everything is requested in metric with Unix timestamps; the app converts for display.

import { recordSuccess, recordFailure } from '../connection-log.js';

const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const AIR = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const GEO = 'https://geocoding-api.open-meteo.com/v1/search';

export const HOURLY_VARS = [
  'temperature_2m', 'apparent_temperature', 'relative_humidity_2m', 'dew_point_2m', 'uv_index', 'precipitation', 'rain', 'showers', 'snowfall', 'precipitation_probability',
  'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high',
  'wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m', 'pressure_msl', 'weather_code', 'is_day',
  'snow_depth', 'freezing_level_height',
];
// Every 15 minutes, for "rain in the next 2 hours". 4 hours ahead, so saved data still covers 2 hours for a while.
export const MINUTELY_VARS = ['precipitation', 'rain', 'snowfall'];
const MINUTELY_AHEAD = 16;
const CURRENT_VARS = [
  'temperature_2m', 'apparent_temperature', 'relative_humidity_2m', 'weather_code', 'is_day',
  'wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m', 'pressure_msl', 'precipitation',
];
const DAILY_VARS = [
  'weather_code', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_probability_max',
  'precipitation_sum', 'snowfall_sum', 'sunrise', 'sunset', 'uv_index_max', 'moon_phase',
];

/**
 * Fetch JSON with a timeout. Errors carry `kind` so callers can tell what went wrong:
 * 'timeout' (no answer in time), 'network' (the request itself failed: offline, blocked, DNS…)
 * or 'http' (the service answered with an error; `status` holds the code). Errors without `kind`
 * come from our own code, never from the network.
 */
export async function fetchJson(url, { timeout = 10000, headers } = {}) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout);
  let res;
  try {
    res = await fetch(url, { signal: ctrl.signal, headers });
  } catch (e) {
    const err = new Error(timedOut ? `No answer from ${new URL(url).host} in ${timeout / 1000} s` : `Couldn't reach ${new URL(url).host}`);
    err.kind = timedOut ? 'timeout' : 'network';
    err.cause = e;
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} for ${new URL(url).host}`);
    err.kind = 'http';
    err.status = res.status;
    throw err;
  }
  try {
    return await res.json();
  } catch (e) {
    const err = new Error(`Unreadable answer from ${new URL(url).host}`);
    err.kind = 'network'; // a cut-off or garbled response
    err.cause = e;
    throw err;
  }
}

/** The service didn't answer usefully (as opposed to a bug in our code). */
export function isUnavailable(e) {
  return e?.kind === 'timeout' || e?.kind === 'network' || (e?.kind === 'http' && (e.status === 429 || e.status >= 500));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function forecastUrl(place, days = 7) {
  const p = new URLSearchParams({
    latitude: place.lat.toFixed(4),
    longitude: place.lon.toFixed(4),
    timezone: 'auto',
    timeformat: 'unixtime',
    past_days: '1',
    forecast_days: String(Math.min(MAX_FORECAST_DAYS, Math.max(7, days))),
    current: CURRENT_VARS.join(','),
    hourly: HOURLY_VARS.join(','),
    daily: DAILY_VARS.join(','),
    minutely_15: MINUTELY_VARS.join(','),
    forecast_minutely_15: String(MINUTELY_AHEAD),
  });
  if (place.elevation != null) p.set('elevation', String(Math.round(place.elevation)));
  return `${FORECAST}?${p}`;
}

const MAX_FORECAST_DAYS = 10; // the graph shows at most 10 days (GRAPH_DAYS_MAX in settings.js)
const FORECAST_TIMEOUT_MS = 12000;
const RETRY_DELAY_MS = 1500;

/**
 * The forecast, with one quick retry: if the first try fails fast (network error, 429, 5xx),
 * wait 1.5 s and try again. A full timeout isn't retried, so a backup source isn't held up.
 */
export async function getForecast(place, days = 7) {
  const url = forecastUrl(place, days);
  const started = Date.now();
  try {
    return await logged(url);
  } catch (e) {
    if (!isUnavailable(e) || e.kind === 'timeout' || Date.now() - started > 4000) throw e;
    await sleep(RETRY_DELAY_MS);
    return logged(url);
  }
}

/** One forecast request, noted in the connection log (Settings › About) whether it worked or not. */
async function logged(url) {
  const t = Date.now();
  try {
    const data = await fetchJson(url, { timeout: FORECAST_TIMEOUT_MS });
    recordSuccess();
    return data;
  } catch (e) {
    recordFailure(e, Date.now() - t);
    throw e;
  }
}

export async function getAirQuality(place) {
  const p = new URLSearchParams({
    latitude: place.lat.toFixed(4),
    longitude: place.lon.toFixed(4),
    current: 'us_aqi,pm2_5',
    timezone: 'auto',
  });
  return fetchJson(`${AIR}?${p}`, { timeout: 8000 });
}

/** Current temperature and code for several places in one request (for the favorites list). */
export async function getCurrentMany(places) {
  if (!places.length) return [];
  const p = new URLSearchParams({
    latitude: places.map((x) => x.lat.toFixed(4)).join(','),
    longitude: places.map((x) => x.lon.toFixed(4)).join(','),
    current: 'temperature_2m,weather_code,is_day',
    timezone: 'auto',
  });
  const data = await fetchJson(`${FORECAST}?${p}`, { timeout: 8000 });
  return Array.isArray(data) ? data : [data];
}

/** Search places by name, "City, ST" or postal code. */
export async function searchPlaces(query) {
  const q = query.trim();
  if (q.length < 2) return [];
  // The API matches on the name only; keep a trailing ", State" to rank results.
  const [name, ...rest] = q.split(',');
  const hint = rest.join(',').trim().toLowerCase();
  const p = new URLSearchParams({ name: name.trim(), count: '15', language: 'en', format: 'json' });
  const data = await fetchJson(`${GEO}?${p}`, { timeout: 8000 });
  let results = (data.results || []).map((r) => ({
    name: r.name,
    admin1: r.admin1 || '',
    country: r.country || '',
    countryCode: r.country_code || '',
    lat: r.latitude,
    lon: r.longitude,
    elevation: r.elevation ?? null,
    timezone: r.timezone || null,
  }));
  if (hint) {
    const score = (r) => {
      const a = r.admin1.toLowerCase();
      const abbr = US_STATES[r.admin1] ? US_STATES[r.admin1].toLowerCase() : '';
      const c = r.country.toLowerCase();
      const cc = r.countryCode.toLowerCase();
      return (a.startsWith(hint) || abbr === hint || c.startsWith(hint) || cc === hint) ? 0 : 1;
    };
    results = results.map((r, i) => [score(r), i, r]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).map((x) => x[2]);
  }
  return results.slice(0, 10);
}

export const US_STATES = {
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT',
  Delaware: 'DE', 'District of Columbia': 'DC', Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL',
  Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD',
  Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO', Montana: 'MT',
  Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY',
  'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA',
  'Rhode Island': 'RI', 'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT',
  Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY',
  'Puerto Rico': 'PR',
};

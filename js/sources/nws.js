// National Weather Service (NOAA) API — US only, free, no key.
// Browsers can't set a custom User-Agent, so requests send only an Accept header
// (which keeps them "simple" cross-site requests); Safari's own User-Agent goes along.

import { fetchJson } from './openmeteo.js';

const BASE = 'https://api.weather.gov';
const HEADERS = { Accept: 'application/geo+json' };
const TIMEOUT = 8000;
const POINTS_KEY = 'wx.nwsPoints';
const MAX_STATION_KM = 30;

function loadPointsCache() {
  try { return JSON.parse(localStorage.getItem(POINTS_KEY) || '{}'); } catch { return {}; }
}
function savePointsCache(cache) {
  try {
    const keys = Object.keys(cache);
    if (keys.length > 30) for (const k of keys.slice(0, keys.length - 30)) delete cache[k];
    localStorage.setItem(POINTS_KEY, JSON.stringify(cache));
  } catch { /* storage full or blocked: fine, just refetch next time */ }
}

const get = (url) => fetchJson(url, { headers: HEADERS, timeout: TIMEOUT });

/**
 * Look up the forecast office grid for a point. Cached on the phone because it doesn't change.
 * Resolves to null when the point is outside NWS coverage (HTTP 404).
 */
export async function getPoint(lat, lon) {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cache = loadPointsCache();
  if (cache[key]) return cache[key].none ? null : cache[key];
  let data;
  try {
    data = await get(`${BASE}/points/${key}`);
  } catch (e) {
    if (e.status === 404) { // not a US location; remember that
      cache[key] = { none: true };
      savePointsCache(cache);
      return null;
    }
    throw e;
  }
  const p = data.properties;
  const rel = p.relativeLocation?.properties || {};
  const point = {
    forecast: p.forecast,
    grid: p.forecastGridData,
    stations: p.observationStations,
    timeZone: p.timeZone,
    city: rel.city || null,
    state: rel.state || null,
  };
  cache[key] = point;
  savePointsCache(cache);
  return point;
}

/**
 * Detailed hourly forecast data for the backup forecast (see js/nws-backup.js).
 * Points saved before `grid` was stored get it from the forecast URL.
 */
export async function getGridpoint(point) {
  const url = point.grid || point.forecast.replace(/\/forecast$/, '');
  const data = await fetchJson(url, { headers: HEADERS, timeout: 15000 });
  return data.properties;
}

export async function getForecastPeriods(point) {
  const data = await get(point.forecast);
  return (data.properties?.periods || []).map((x) => ({
    name: x.name,
    start: Date.parse(x.startTime),
    dateKey: x.startTime.slice(0, 10), // local date of the place
    isDaytime: x.isDaytime,
    temperature: x.temperature,
    temperatureUnit: x.temperatureUnit,
    shortForecast: x.shortForecast,
    detailedForecast: x.detailedForecast,
  }));
}

/** Distance between two points, in kilometers. */
export function km(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

/** Latest observation from the nearest station, or null if none is close enough. */
export async function getLatestObservation(point, lat, lon) {
  const st = await get(`${point.stations}?limit=3`);
  const feature = (st.features || [])[0];
  if (!feature) return null;
  const [slon, slat] = feature.geometry?.coordinates || [];
  const distanceKm = slat != null ? km(lat, lon, slat, slon) : null;
  if (distanceKm != null && distanceKm > MAX_STATION_KM) return null;
  const obs = await get(`${feature.id}/observations/latest`);
  const o = obs.properties || {};
  const v = (q) => (q && q.value != null ? q.value : null);
  return {
    stationName: feature.properties?.name || feature.properties?.stationIdentifier,
    stationId: feature.properties?.stationIdentifier || null,
    distanceKm,
    time: Date.parse(o.timestamp),
    text: o.textDescription || '',
    tempC: v(o.temperature),
    feelsC: v(o.heatIndex) ?? v(o.windChill),
    humidity: v(o.relativeHumidity),
    windKmh: v(o.windSpeed),
    gustKmh: v(o.windGust),
    windDir: v(o.windDirection),
  };
}

export async function getAlerts(lat, lon) {
  const data = await get(`${BASE}/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`);
  const order = { Extreme: 0, Severe: 1, Moderate: 2, Minor: 3, Unknown: 4 };
  return (data.features || [])
    .map((f) => f.properties)
    .map((a) => ({
      id: a.id,
      event: a.event,
      headline: a.headline || a.event,
      severity: a.severity || 'Unknown',
      description: a.description || '',
      instruction: a.instruction || '',
      ends: Date.parse(a.ends || a.expires) || null,
      sender: a.senderName || 'National Weather Service',
    }))
    .sort((a, b) => (order[a.severity] ?? 4) - (order[b.severity] ?? 4));
}

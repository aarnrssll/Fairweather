// Combines Open-Meteo and NWS into one data model. Values are metric (°C, km/h, mm, cm, hPa).

import * as om from './sources/openmeteo.js';
import * as nws from './sources/nws.js';
import { dayKey, nwsTextKind, codeKind, codeText } from './format.js';
import { buildBackupModel } from './nws-backup.js';

const OBS_MAX_AGE_MS = 90 * 60 * 1000;

async function settle(promise) {
  try { return { ok: true, value: await promise }; } catch (error) { return { ok: false, error }; }
}

/**
 * Fetch everything for a place. Open-Meteo is the main source; if it doesn't answer (timeout,
 * network failure, 429/5xx) and the place is covered by NWS, the NWS forecast is used instead
 * (model.backup = true). Otherwise the Open-Meteo error is thrown (it carries `kind`).
 */
export async function loadWeather(place, { days = 7, why = 'screen' } = {}) {
  const forecastP = settle(om.getForecast(place, days, { why }));
  const aqP = settle(om.getAirQuality(place));
  const nwsP = settle(loadNws(place));

  const fc = await forecastP;
  if (fc.ok) {
    const [aq, nwsRes] = await Promise.all([aqP, nwsP]);
    return buildModel(place, fc.value, aq.ok ? aq.value : null, nwsRes);
  }
  if (!om.isUnavailable(fc.error)) throw fc.error;
  const nwsRes = await nwsP;
  if (nwsRes.ok && nwsRes.value.covered) {
    try {
      const grid = await nws.getGridpoint(nwsRes.value.point);
      return buildBackupModel(place, grid, nwsRes.value);
    } catch { /* the backup failed too: report the main service's error */ }
  }
  throw fc.error;
}

async function loadNws(place) {
  const point = await nws.getPoint(place.lat, place.lon);
  if (!point) return { covered: false };
  const [periods, obs, alerts] = await Promise.all([
    settle(nws.getForecastPeriods(point)),
    settle(nws.getLatestObservation(point, place.lat, place.lon)),
    settle(nws.getAlerts(place.lat, place.lon)),
  ]);
  return {
    covered: true,
    point,
    periods: periods.ok ? periods.value : null,
    obs: obs.ok ? obs.value : null,
    alerts: alerts.ok ? alerts.value : null,
    partial: !periods.ok || !obs.ok || !alerts.ok,
  };
}

export function buildModel(place, f, aq, nwsRes, now = Date.now()) {
  const tz = f.timezone;
  const h = f.hourly;
  const toMs = (s) => s * 1000;

  // Hourly arrays (include yesterday so the 3-hour pressure trend always has history).
  const hourly = {
    time: h.time.map(toMs),
    temp: h.temperature_2m,
    feels: h.apparent_temperature,
    humidity: h.relative_humidity_2m,
    dew: h.dew_point_2m,
    uv: h.uv_index,
    precip: h.precipitation,
    rain: h.rain,
    showers: h.showers,
    snowfall: h.snowfall, // cm of snow
    // Water-equivalent snow (mm) = total minus liquid parts.
    snowWater: h.precipitation.map((p, i) => Math.max(0, (p ?? 0) - (h.rain[i] ?? 0) - (h.showers[i] ?? 0))),
    pop: h.precipitation_probability,
    cloudLow: h.cloud_cover_low,
    cloudMid: h.cloud_cover_mid,
    cloudHigh: h.cloud_cover_high,
    wind: h.wind_speed_10m,
    gust: h.wind_gusts_10m,
    windDir: h.wind_direction_10m,
    pressure: h.pressure_msl,
    code: h.weather_code,
    isDay: h.is_day,
    snowDepth: (h.snow_depth || []).map((v) => (v == null ? null : v * 100)), // m → cm
    freezeLevel: h.freezing_level_height || [], // m above sea level
  };

  // Every 15 minutes, a few hours ahead (precipitation and rain in mm, snowfall in cm).
  const q = f.minutely_15;
  const minutely = q?.time?.length
    ? { time: q.time.map(toMs), precip: q.precipitation, rain: q.rain, snow: q.snowfall }
    : null;

  const d = f.daily;
  const nwsCovered = nwsRes?.ok && nwsRes.value.covered;
  const nwsData = nwsCovered ? nwsRes.value : null;
  const periodsByDay = {};
  for (const p of nwsData?.periods || []) (periodsByDay[p.dateKey] ||= []).push(p);

  const daily = d.time.map((t, i) => {
    const ms = toMs(t) + 12 * 3600 * 1000; // midday avoids DST edge cases for the date key
    const key = dayKey(ms, tz);
    return {
      key,
      date: toMs(t),
      high: d.temperature_2m_max[i],
      low: d.temperature_2m_min[i],
      code: d.weather_code[i],
      pop: d.precipitation_probability_max[i],
      precipSum: d.precipitation_sum[i],
      snowSum: d.snowfall_sum[i],
      sunrise: toMs(d.sunrise[i]),
      sunset: toMs(d.sunset[i]),
      uv: d.uv_index_max[i],
      moonPhase: d.moon_phase[i],
      nws: periodsByDay[key] || null,
    };
  });

  // ---- Current conditions ----
  const c = f.current;
  const pressureTrend = trend(hourly, now);
  let current = {
    source: 'Open-Meteo',
    time: toMs(c.time),
    tempC: c.temperature_2m,
    feelsC: c.apparent_temperature,
    humidity: c.relative_humidity_2m,
    windKmh: c.wind_speed_10m,
    gustKmh: c.wind_gusts_10m,
    windDir: c.wind_direction_10m,
    pressure: c.pressure_msl,
    pressureTrend,
    kind: codeKind(c.weather_code),
    text: codeText(c.weather_code),
    isDay: !!c.is_day,
    station: null,
  };
  const obs = nwsData?.obs;
  if (obs && obs.tempC != null && now - obs.time < OBS_MAX_AGE_MS) {
    const pick = (a, b) => (a != null ? a : b);
    current = {
      ...current,
      source: 'NWS',
      time: obs.time,
      tempC: obs.tempC,
      feelsC: pick(obs.feelsC, obs.tempC),
      humidity: pick(obs.humidity, current.humidity),
      windKmh: pick(obs.windKmh, current.windKmh),
      gustKmh: pick(obs.gustKmh, current.gustKmh),
      windDir: pick(obs.windDir, current.windDir),
      kind: nwsTextKind(obs.text) || current.kind,
      text: obs.text || current.text,
      station: obs.stationName,
      stationId: obs.stationId,
    };
  }

  // Today's entry is index 1 (index 0 is yesterday, from past_days=1).
  const todayKey = dayKey(now, tz);
  const todayIdx = Math.max(0, daily.findIndex((x) => x.key === todayKey));

  let nwsStatus = 'n/a';
  if (nwsCovered) nwsStatus = nwsData.partial ? 'partial' : 'ok';
  else if (nwsRes && !nwsRes.ok) nwsStatus = 'unavailable';

  const placeName = place.name || (nwsData?.point?.city ? `${nwsData.point.city}, ${nwsData.point.state}` : null);

  return {
    place: { ...place, name: placeName || place.name },
    nwsCity: nwsData?.point?.city ? { city: nwsData.point.city, state: nwsData.point.state } : null,
    fetchedAt: now,
    timezone: tz,
    elevation: place.elevation ?? f.elevation,
    current,
    hourly,
    minutely,
    daily,
    todayIdx,
    alerts: nwsData?.alerts || [],
    aq: aq?.current ? { usAqi: aq.current.us_aqi, pm25: aq.current.pm2_5 } : null,
    nwsStatus,
  };
}

/**
 * Adjust a (possibly saved) model to the present moment, without any network:
 * - if the current conditions are older than 90 minutes, use the forecast for this hour instead
 * - recompute which day is "today" and the 3-hour pressure trend
 * - drop alerts that have ended
 */
export function forNow(model, now = Date.now()) {
  const tz = model.timezone;
  const key = dayKey(now, tz);
  const ti = model.daily.findIndex((d) => d.key === key);
  const todayIdx = ti >= 0 ? ti : model.todayIdx;
  const alerts = (model.alerts || []).filter((a) => !a.ends || a.ends > now);
  let current = model.current;
  const H = model.hourly;
  const end = H.time[H.time.length - 1];
  if (now - current.time > OBS_MAX_AGE_MS && now <= end + 3600e3) {
    const i = nowIndex(H, now);
    current = {
      source: 'Forecast',
      time: H.time[i],
      tempC: H.temp[i],
      feelsC: H.feels[i],
      humidity: H.humidity[i],
      windKmh: H.wind[i],
      gustKmh: H.gust[i],
      windDir: H.windDir[i],
      pressure: H.pressure[i],
      pressureTrend: trend(H, now),
      kind: codeKind(H.code[i]),
      text: codeText(H.code[i]),
      isDay: !!H.isDay[i],
      station: null,
    };
  }
  return { ...model, current, todayIdx, alerts };
}

/** Pressure change over the last 3 hours, from the hourly series. */
function trend(hourly, now) {
  const t = hourly.time;
  let i = t.findIndex((x) => x > now) - 1;
  if (i < 0) i = t.length - 1;
  const j = i - 3;
  if (j < 0 || hourly.pressure[i] == null || hourly.pressure[j] == null) return null;
  const change = hourly.pressure[i] - hourly.pressure[j];
  const dir = change > 1 ? 'rising' : change < -1 ? 'falling' : 'steady';
  return { change, dir };
}

/** Index of the hour containing `now`. */
export function nowIndex(hourly, now = Date.now()) {
  const i = hourly.time.findIndex((x) => x > now) - 1;
  return i < 0 ? 0 : i;
}

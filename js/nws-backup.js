// Backup forecast for US places when Open-Meteo doesn't answer: builds the same model as
// buildModel() (js/weather.js) from the National Weather Service gridpoint forecast.
// Not available from NWS: pressure, cloud layers (only total cover), UV and air quality.

import { dayKey, localHour, nwsTextKind, codeKind, codeText } from './format.js';
import { sunTimes } from './sun.js';
import { approxPhase } from './moon.js';

const HOUR = 3600000;

/** Hours in an ISO-8601 duration like "PT2H", "P2DT6H" or "PT45M" (minutes round up to an hour). */
export function durationHours(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(iso || '');
  if (!m) return 1;
  const h = Number(m[1] || 0) * 24 + Number(m[2] || 0) + (Number(m[3] || 0) > 0 ? 1 : 0);
  return Math.max(1, h);
}

/**
 * Expand one gridpoint series ({ values: [{ validTime: "start/duration", value }] }) onto the hourly
 * timeline. `spread` divides a period's total evenly over its hours (for rain and snow amounts).
 */
export function expandSeries(series, time, { spread = false } = {}) {
  const out = new Array(time.length).fill(null);
  if (!series?.values?.length) return out;
  const t0 = time[0];
  for (const { validTime, value } of series.values) {
    if (value == null) continue;
    const [startIso, dur] = validTime.split('/');
    const start = Date.parse(startIso);
    const hours = durationHours(dur);
    for (let k = 0; k < hours; k++) {
      const i = Math.round((start + k * HOUR - t0) / HOUR);
      if (i >= 0 && i < out.length) out[i] = spread ? value / hours : value;
    }
  }
  return out;
}

/** The weather types (e.g. "thunderstorms", "fog") forecast for each hour. */
function expandWeather(series, time) {
  const out = time.map(() => []);
  const t0 = time[0];
  for (const { validTime, value } of series?.values || []) {
    const [startIso, dur] = validTime.split('/');
    const start = Date.parse(startIso);
    const types = (value || []).map((v) => v?.weather).filter(Boolean);
    for (let k = 0; k < durationHours(dur); k++) {
      const i = Math.round((start + k * HOUR - t0) / HOUR);
      if (i >= 0 && i < out.length) out[i] = types;
    }
  }
  return out;
}

/** Walk back to the start of the local day (DST-safe: steps whole hours until the local hour is 0). */
function localMidnight(t, tz) {
  let m = Math.floor(t / HOUR) * HOUR;
  for (let n = 0; n < 26 && localHour(m, tz) !== 0; n++) m -= HOUR;
  return m;
}

/** WMO-style code (as used by Open-Meteo) from NWS amounts, sky cover and weather types. */
function codeFor({ rainMm, snowCm, sky, types }) {
  if (types.includes('thunderstorms')) return 95;
  if (snowCm > 0.05) return snowCm >= 1 ? 73 : 71;
  if (types.includes('freezing_rain') || types.includes('freezing_drizzle')) return 66;
  if (rainMm > 0.05) return rainMm >= 1 ? 63 : 61;
  if (types.includes('fog')) return 45;
  if (sky == null) return 3;
  return sky < 25 ? 0 : sky < 70 ? 2 : 3;
}
const SEVERITY = [95, 73, 71, 66, 63, 61, 45, 3, 2, 0];
const worse = (a, b) => (SEVERITY.indexOf(a) <= SEVERITY.indexOf(b) ? a : b);

/**
 * Build the weather model from NWS data. `nwsData` is what loadNws() returns (point, periods,
 * obs, alerts); `grid` is the gridpoint `properties`.
 */
export function buildBackupModel(place, grid, nwsData, now = Date.now()) {
  const tz = nwsData.point.timeZone;
  const starts = (grid.temperature?.values || []).map((v) => Date.parse(v.validTime.split('/')[0]));
  const lastEnd = Math.max(...(grid.temperature?.values || []).map((v) => {
    const [s, d] = v.validTime.split('/');
    return Date.parse(s) + durationHours(d) * HOUR;
  }));
  const first = localMidnight(Math.min(...starts), tz);
  const time = [];
  for (let t = first; t < lastEnd; t += HOUR) time.push(t);

  const temp = expandSeries(grid.temperature, time);
  const qpf = expandSeries(grid.quantitativePrecipitation, time, { spread: true }).map((v) => v ?? 0);
  const snowCm = expandSeries(grid.snowfallAmount, time, { spread: true }).map((v) => (v ?? 0) / 10);
  const sky = expandSeries(grid.skyCover, time);
  const types = expandWeather(grid.weather, time);
  const none = () => time.map(() => null);

  // ---- Days: sun times, day/night per hour ----
  const dayStarts = [];
  for (const t of time) if (localHour(t, tz) === 0) dayStarts.push(t);
  const sunByKey = {};
  for (const d of dayStarts) sunByKey[dayKey(d + 12 * HOUR, tz)] = sunTimes(d + 12 * HOUR, place.lat, place.lon);

  const rain = qpf.map((v, i) => (snowCm[i] > 0 ? 0 : v));
  const snowWater = qpf.map((v, i) => (snowCm[i] > 0 ? v : 0));
  const hourly = {
    time,
    temp,
    feels: expandSeries(grid.apparentTemperature, time),
    humidity: expandSeries(grid.relativeHumidity, time),
    dew: expandSeries(grid.dewpoint, time),
    uv: none(),
    precip: qpf,
    rain,
    showers: time.map(() => 0),
    snowfall: snowCm,
    snowWater,
    pop: expandSeries(grid.probabilityOfPrecipitation, time),
    cloudLow: none(),
    cloudMid: none(),
    cloudHigh: none(),
    cloudTotal: sky,
    wind: expandSeries(grid.windSpeed, time),
    gust: expandSeries(grid.windGust, time),
    windDir: expandSeries(grid.windDirection, time),
    pressure: none(),
    snowDepth: none(),
    freezeLevel: none(),
    code: time.map((_, i) => codeFor({ rainMm: rain[i], snowCm: snowCm[i], sky: sky[i], types: types[i] })),
    isDay: time.map((t) => {
      const s = sunByKey[dayKey(t, tz)];
      return s?.sunrise != null && t >= s.sunrise && t < s.sunset ? 1 : 0;
    }),
  };

  // ---- Daily ----
  const periodsByDay = {};
  for (const p of nwsData.periods || []) (periodsByDay[p.dateKey] ||= []).push(p);
  const daily = dayStarts.map((date) => {
    const key = dayKey(date + 12 * HOUR, tz);
    const idx = time.map((t, i) => [t, i]).filter(([t]) => t >= date && t < date + 24 * HOUR).map(([, i]) => i);
    const vals = (arr) => idx.map((i) => arr[i]).filter((v) => v != null);
    const temps = vals(temp);
    const daytime = idx.filter((i) => { const h = localHour(time[i], tz); return h >= 6 && h < 19; });
    const sun = sunByKey[key] || {};
    return {
      key,
      date,
      high: temps.length ? Math.max(...temps) : null,
      low: temps.length ? Math.min(...temps) : null,
      code: (daytime.length ? daytime : idx).map((i) => hourly.code[i]).reduce(worse, 0),
      pop: vals(hourly.pop).length ? Math.max(...vals(hourly.pop)) : null,
      precipSum: vals(qpf).reduce((a, b) => a + b, 0),
      snowSum: vals(snowCm).reduce((a, b) => a + b, 0),
      sunrise: sun.sunrise ?? null,
      sunset: sun.sunset ?? null,
      uv: null,
      moonPhase: approxPhase(date + 12 * HOUR),
      nws: periodsByDay[key] || null,
    };
  }).filter((d) => d.high != null);

  // ---- Current conditions: a fresh station reading, else the forecast for this hour ----
  const i = Math.max(0, time.findIndex((t) => t > now) - 1);
  let current = {
    source: 'NWS forecast',
    time: time[i],
    tempC: temp[i],
    feelsC: hourly.feels[i],
    humidity: hourly.humidity[i],
    windKmh: hourly.wind[i],
    gustKmh: hourly.gust[i],
    windDir: hourly.windDir[i],
    pressure: null,
    pressureTrend: null,
    kind: codeKind(hourly.code[i]),
    text: codeText(hourly.code[i]),
    isDay: !!hourly.isDay[i],
    station: null,
  };
  const obs = nwsData.obs;
  if (obs && obs.tempC != null && now - obs.time < 90 * 60 * 1000) {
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

  const todayKey = dayKey(now, tz);
  const todayIdx = Math.max(0, daily.findIndex((d) => d.key === todayKey));
  const point = nwsData.point;
  return {
    place: { ...place, name: place.name || (point.city ? `${point.city}, ${point.state}` : place.name) },
    nwsCity: point.city ? { city: point.city, state: point.state } : null,
    fetchedAt: now,
    timezone: tz,
    elevation: place.elevation ?? grid.elevation?.value ?? null,
    current,
    hourly,
    minutely: null, // NWS has no 15-minute forecast
    daily,
    todayIdx,
    alerts: nwsData.alerts || [],
    aq: null,
    nwsStatus: nwsData.partial ? 'partial' : 'ok',
    backup: true, // Open-Meteo didn't answer; this came from NWS
  };
}

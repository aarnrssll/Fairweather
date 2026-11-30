// Units, conversions and text formatting.
// All weather values are stored in metric (°C, km/h, mm, hPa) and converted here for display.

// Units are chosen per measurement in Settings: { temp, wind, precip, pressure }.
export const UNIT_OPTIONS = {
  temp: [['F', '°F'], ['C', '°C']],
  wind: [['mph', 'mph'], ['kmh', 'km/h'], ['ms', 'm/s'], ['kn', 'kn']],
  precip: [['in', 'in'], ['mm', 'mm']],
  pressure: [['inHg', 'inHg'], ['hPa', 'hPa']],
};
export const UNIT_PRESETS = {
  us: { temp: 'F', wind: 'mph', precip: 'in', pressure: 'inHg' },
  metric: { temp: 'C', wind: 'kmh', precip: 'mm', pressure: 'hPa' },
};

/** Make a valid units object from anything (old 'us'/'metric' strings, partial objects, junk). */
export function normalizeUnits(u) {
  if (u === 'metric') return { ...UNIT_PRESETS.metric };
  if (!u || typeof u !== 'object') return { ...UNIT_PRESETS.us };
  const out = {};
  for (const [k, opts] of Object.entries(UNIT_OPTIONS)) {
    out[k] = opts.some(([v]) => v === u[k]) ? u[k] : UNIT_PRESETS.us[k];
  }
  return out;
}

/** Display labels for the chosen units. Snow depth and elevation follow the precipitation choice. */
export function unitLabels(u) {
  const label = (k) => UNIT_OPTIONS[k].find(([v]) => v === u[k])[1];
  return {
    temp: label('temp'), wind: label('wind'), precip: label('precip'), pressure: label('pressure'),
    snow: u.precip === 'in' ? 'in' : 'cm',
    elevation: u.precip === 'in' ? 'ft' : 'm',
  };
}

const ok = (v) => v != null && !Number.isNaN(v);
export function convTemp(c, u) {
  if (!ok(c)) return null;
  return u.temp === 'F' ? c * 9 / 5 + 32 : c;
}
export function convWind(kmh, u) {
  if (!ok(kmh)) return null;
  switch (u.wind) {
    case 'mph': return kmh / 1.609344;
    case 'ms': return kmh / 3.6;
    case 'kn': return kmh / 1.852;
    default: return kmh;
  }
}
export function convPrecip(mm, u) {
  if (!ok(mm)) return null;
  return u.precip === 'in' ? mm / 25.4 : mm;
}
export function convSnow(cm, u) {
  if (!ok(cm)) return null;
  return u.precip === 'in' ? cm / 2.54 : cm;
}
export function convPressure(hpa, u) {
  if (!ok(hpa)) return null;
  return u.pressure === 'inHg' ? hpa * 0.0295299830714 : hpa;
}
export function convElevation(m, u) {
  if (m == null) return null;
  return u.precip === 'in' ? m * 3.28084 : m;
}

export function fmtTemp(c, u, withUnit = false) {
  const v = convTemp(c, u);
  if (v == null) return '–';
  return `${Math.round(v)}°${withUnit ? u.temp : ''}`;
}
export function fmtWind(kmh, u) {
  const v = convWind(kmh, u);
  return v == null ? '–' : `${Math.round(v)} ${unitLabels(u).wind}`;
}
export function fmtPrecip(mm, u) {
  const v = convPrecip(mm, u);
  if (v == null) return '–';
  return u.precip === 'in' ? `${v.toFixed(2)} in` : `${v.toFixed(1)} mm`;
}
export function fmtSnow(cm, u) {
  const v = convSnow(cm, u);
  if (v == null) return '–';
  return `${v.toFixed(1)} ${unitLabels(u).snow}`;
}
export function fmtPressure(hpa, u) {
  const v = convPressure(hpa, u);
  if (v == null) return '–';
  return u.pressure === 'inHg' ? `${v.toFixed(2)} inHg` : `${Math.round(v)} hPa`;
}
export function fmtElevation(m, u) {
  const v = convElevation(m, u);
  if (v == null) return '';
  return `${Math.round(v).toLocaleString('en-US')} ${unitLabels(u).elevation}`;
}

const DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export function compass(deg) {
  if (deg == null || Number.isNaN(deg)) return '';
  return DIRS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
}

export function fmtCoords(lat, lon) {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`;
}

// ---- Time, always shown in the place's own time zone ----
const dtfCache = new Map();
function dtf(tz, opts) {
  const key = tz + JSON.stringify(opts);
  if (!dtfCache.has(key)) {
    let f;
    try { f = new Intl.DateTimeFormat('en-US', { ...opts, timeZone: tz }); }
    catch { f = new Intl.DateTimeFormat('en-US', opts); }
    dtfCache.set(key, f);
  }
  return dtfCache.get(key);
}
export function fmtHour(ms, tz) { return dtf(tz, { hour: 'numeric' }).format(ms); } // "3 PM"
export function fmtTime(ms, tz) { return dtf(tz, { hour: 'numeric', minute: '2-digit' }).format(ms); } // "3:05 PM"
export function fmtWeekday(ms, tz, style = 'short') { return dtf(tz, { weekday: style }).format(ms); }
export function fmtMonthDay(ms, tz) { return dtf(tz, { month: 'numeric', day: 'numeric' }).format(ms); }
export function fmtDateTime(ms, tz) {
  return dtf(tz, { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(ms);
}
/** Local calendar date key "YYYY-MM-DD" in the given zone. */
export function dayKey(ms, tz) {
  const p = dtf(tz, { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms);
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
/** Local hour 0–23 in the given zone. */
export function localHour(ms, tz) {
  const p = dtf(tz, { hour: 'numeric', hourCycle: 'h23' }).formatToParts(ms);
  return Number(p.find((x) => x.type === 'hour').value) % 24;
}

export function timeAgo(ms, now = Date.now()) {
  const min = Math.round((now - ms) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hr ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---- Weather codes (WMO, as used by Open-Meteo) ----
const WMO = {
  0: ['Clear', 'clear'], 1: ['Mainly clear', 'clear'], 2: ['Partly cloudy', 'partly'], 3: ['Overcast', 'cloudy'],
  45: ['Fog', 'fog'], 48: ['Freezing fog', 'fog'],
  51: ['Light drizzle', 'drizzle'], 53: ['Drizzle', 'drizzle'], 55: ['Heavy drizzle', 'drizzle'],
  56: ['Freezing drizzle', 'sleet'], 57: ['Freezing drizzle', 'sleet'],
  61: ['Light rain', 'rain'], 63: ['Rain', 'rain'], 65: ['Heavy rain', 'rain'],
  66: ['Freezing rain', 'sleet'], 67: ['Freezing rain', 'sleet'],
  71: ['Light snow', 'snow'], 73: ['Snow', 'snow'], 75: ['Heavy snow', 'snow'], 77: ['Snow grains', 'snow'],
  80: ['Rain showers', 'rain'], 81: ['Rain showers', 'rain'], 82: ['Heavy rain showers', 'rain'],
  85: ['Snow showers', 'snow'], 86: ['Heavy snow showers', 'snow'],
  95: ['Thunderstorm', 'thunder'], 96: ['Thunderstorm with hail', 'thunder'], 99: ['Thunderstorm with hail', 'thunder'],
};
export function codeText(code) { return (WMO[code] || ['–'])[0]; }
export function codeKind(code) { return (WMO[code] || [null, 'cloudy'])[1]; }

/** Map an NWS text description ("Light Snow and Fog") to an icon kind. */
export function nwsTextKind(text) {
  const t = (text || '').toLowerCase();
  if (!t) return null;
  if (t.includes('thunder')) return 'thunder';
  if (t.includes('freezing') || t.includes('sleet') || t.includes('ice pellets')) return 'sleet';
  if (t.includes('snow')) return 'snow';
  if (t.includes('drizzle')) return 'drizzle';
  if (t.includes('rain') || t.includes('shower')) return 'rain';
  if (t.includes('fog') || t.includes('mist') || t.includes('haze') || t.includes('smoke')) return 'fog';
  if (t.includes('overcast') || t === 'cloudy' || t.includes('mostly cloudy')) return 'cloudy';
  if (t.includes('partly') || t.includes('cloud')) return 'partly';
  if (t.includes('clear') || t.includes('sunny') || t.includes('fair')) return 'clear';
  return null;
}

// ---- Air quality (US AQI) ----
export function aqiCategory(aqi) {
  if (aqi == null) return null;
  if (aqi <= 50) return { label: 'Good', status: 'good' };
  if (aqi <= 100) return { label: 'Moderate', status: 'warning' };
  if (aqi <= 150) return { label: 'Unhealthy for sensitive groups', status: 'serious' };
  if (aqi <= 200) return { label: 'Unhealthy', status: 'critical' };
  if (aqi <= 300) return { label: 'Very unhealthy', status: 'critical' };
  return { label: 'Hazardous', status: 'critical' };
}

export function uvCategory(uv) {
  if (uv == null) return '';
  if (uv < 3) return 'Low';
  if (uv < 6) return 'Moderate';
  if (uv < 8) return 'High';
  if (uv < 11) return 'Very high';
  return 'Extreme';
}

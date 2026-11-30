// Units, conversions and text formatting.
// All weather values are stored in metric (°C, km/h, mm, hPa) and converted here for display.

export const UNIT_SYSTEMS = {
  us: { temp: '°F', wind: 'mph', precip: 'in', pressure: 'inHg', snow: 'in' },
  metric: { temp: '°C', wind: 'km/h', precip: 'mm', pressure: 'hPa', snow: 'cm' },
};

export function convTemp(c, units) {
  if (c == null || Number.isNaN(c)) return null;
  return units === 'us' ? c * 9 / 5 + 32 : c;
}
export function convWind(kmh, units) {
  if (kmh == null || Number.isNaN(kmh)) return null;
  return units === 'us' ? kmh / 1.609344 : kmh;
}
export function convPrecip(mm, units) {
  if (mm == null || Number.isNaN(mm)) return null;
  return units === 'us' ? mm / 25.4 : mm;
}
export function convSnow(cm, units) {
  if (cm == null || Number.isNaN(cm)) return null;
  return units === 'us' ? cm / 2.54 : cm;
}
export function convPressure(hpa, units) {
  if (hpa == null || Number.isNaN(hpa)) return null;
  return units === 'us' ? hpa * 0.0295299830714 : hpa;
}
export function convElevation(m, units) {
  if (m == null) return null;
  return units === 'us' ? m * 3.28084 : m;
}

export function fmtTemp(c, units, withUnit = false) {
  const v = convTemp(c, units);
  if (v == null) return '–';
  return `${Math.round(v)}°${withUnit ? (units === 'us' ? 'F' : 'C') : ''}`;
}
export function fmtWind(kmh, units) {
  const v = convWind(kmh, units);
  return v == null ? '–' : `${Math.round(v)} ${UNIT_SYSTEMS[units].wind}`;
}
export function fmtPrecip(mm, units) {
  const v = convPrecip(mm, units);
  if (v == null) return '–';
  return units === 'us' ? `${v.toFixed(2)} in` : `${v.toFixed(1)} mm`;
}
export function fmtSnow(cm, units) {
  const v = convSnow(cm, units);
  if (v == null) return '–';
  return units === 'us' ? `${v.toFixed(1)} in` : `${v.toFixed(1)} cm`;
}
export function fmtPressure(hpa, units) {
  const v = convPressure(hpa, units);
  if (v == null) return '–';
  return units === 'us' ? `${v.toFixed(2)} inHg` : `${Math.round(v)} hPa`;
}
export function fmtElevation(m, units) {
  const v = convElevation(m, units);
  if (v == null) return '';
  return units === 'us' ? `${Math.round(v).toLocaleString('en-US')} ft` : `${Math.round(v).toLocaleString('en-US')} m`;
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

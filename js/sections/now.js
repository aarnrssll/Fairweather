// Current conditions: one "instrument face" with the temperature over isobar lines (spaced by how fast the
// pressure is changing), the condition, feels like / high / low, and the readouts (the condition tiles).

import { weatherIcon, ICON } from '../icons.js';
import { moonFor } from '../moon.js';
import { nowcast, BANDS } from '../nowcast.js';
import { nowIndex } from '../weather.js';
import {
  fmtTemp, fmtWind, fmtPressure, fmtTime, fmtCoords, fmtElevation, fmtSnow, compass, aqiCategory, uvCategory, escapeHtml, timeAgo,
  convPressure,
} from '../format.js';

/** Current conditions card. `tiles` is the saved tile list (order and visibility). */
export function nowHtml(m, { units: u, tiles }) {
  const c = m.current;
  const today = m.daily[m.todayIdx];
  const trendIcon = c.pressureTrend ? { rising: ICON.arrowUp, falling: ICON.arrowDown, steady: ICON.arrowFlat }[c.pressureTrend.dir] : '';
  const trendText = c.pressureTrend ? { rising: 'Rising', falling: 'Falling', steady: 'Steady' }[c.pressureTrend.dir] : '';
  const aq = m.aq ? aqiCategory(m.aq.usAqi) : null;
  const tile = {
    wind: () => `<span class="tile-label">Wind</span><span class="tile-value">${unitSplit(fmtWind(c.windKmh, u))} ${compass(c.windDir)}</span>${
      gustsMatter(c) ? `<span class="tile-sub">Gusts ${fmtWind(c.gustKmh, u)}</span>` : ''}`,
    humidity: () => `<span class="tile-label">Humidity</span><span class="tile-value">${c.humidity != null ? Math.round(c.humidity) + '%' : '–'}</span>`,
    pressure: () => `<span class="tile-label">Pressure</span><span class="tile-value">${unitSplit(fmtPressure(c.pressure, u))}</span><span class="tile-sub trend">${trendIcon} ${trendText}</span>`,
    aqi: () => `<span class="tile-label">Air quality</span>${aq
      ? `<span class="tile-value">${Math.round(m.aq.usAqi)}</span><span class="tile-sub"><span class="status-dot status-${aq.status}" aria-hidden="true"></span>${aq.label}</span>`
      : '<span class="tile-value">–</span>'}`,
    uv: () => `<span class="tile-label">UV index</span><span class="tile-value">${today?.uv != null ? Math.round(today.uv) : '–'}</span><span class="tile-sub">${uvCategory(today?.uv)}</span>`,
    snow: () => {
      const H = m.hourly;
      const i = nowIndex(H);
      const depth = H.snowDepth?.[i];
      if (depth == null) return '<span class="tile-label">Snow</span><span class="tile-value">–</span>';
      let next24 = 0;
      for (let k = i + 1; k <= i + 24 && k < H.time.length; k++) next24 += H.snowfall[k] ?? 0;
      const freeze = H.freezeLevel?.[i];
      return `<span class="tile-label">Snow</span><span class="tile-value">${unitSplit(fmtSnow(depth, u))}</span>`
        + `<span class="tile-sub tile-wrap">New 24 h: <span class="nowrap">${fmtSnow(next24, u)}</span></span>`
        + (freeze != null ? `<span class="tile-sub tile-wrap">Freezing level <span class="nowrap">${fmtElevation(freeze, u)}</span></span>` : '');
    },
    sun: () => `<span class="tile-label">Sun</span><span class="tile-value tile-small">↑ ${today ? fmtTime(today.sunrise, m.timezone) : '–'}</span><span class="tile-value tile-small">↓ ${today ? fmtTime(today.sunset, m.timezone) : '–'}</span>`,
  };
  const tileIds = tiles.filter((x) => x.visible).map((x) => x.id);
  const tilesHtml = tileIds.length
    ? `<div class="tiles">${tileIds.map((id) => `<div class="tile" data-tile="${id}">${tile[id]()}</div>`).join('')}</div>`
    : '';
  return `
    <div class="now-head">
      ${isobarHtml(m, u)}
      <div class="now-temp">${fmtTemp(c.tempC, u)}</div>
      <div class="now-cond">
        <div class="now-icon">${weatherIcon(c.kind, c.isDay, 52, c.text, c.isDay ? null : moonFor(Date.now(), m))}</div>
        <div class="now-text">${escapeHtml(c.text)}</div>
        <p class="now-sub">Feels like <b>${fmtTemp(c.feelsC, u)}</b></p>
        <p class="now-hilo"><span>High <b>${fmtTemp(today?.high, u)}</b></span><span>Low <b>${fmtTemp(today?.low, u)}</b></span></p>
      </div>
    </div>
    ${nowcastHtml(nowcast(m))}
    ${tilesHtml}
    <div class="now-place">
      <div class="now-source">${escapeHtml(sourceText(m))}</div>
      <div>${fmtCoords(m.place.lat, m.place.lon)}${m.elevation != null ? `, ${fmtElevation(m.elevation, u)}` : ''}</div>
    </div>
    ${nwsNote(m)}`;
}

/**
 * Space between isobars (in the drawing's units) for a 3-hour pressure change in hPa: wide and calm when
 * steady, tight when the pressure is changing fast — the way isobars bunch up around a storm.
 */
export function isobarSpacing(changeHpa) {
  if (changeHpa == null || Number.isNaN(changeHpa)) return 30;
  return Math.max(12, Math.min(34, 34 - Math.abs(changeHpa) * 4));
}

/** Contour lines behind the temperature, as on a pressure map; one carries the current pressure. Decorative. */
export function isobarHtml(m, u) {
  const c = m.current;
  // Wide enough for a desktop panel at 1:1; on a phone the right-hand part shows (xMaxYMid slice).
  const W = 900, Hh = 150;
  const gap = isobarSpacing(c.pressureTrend?.change);
  const lines = [];
  let k = 0;
  for (let y = -30; y < Hh + 40; y += gap, k++) {
    const a = 14 + (k % 3) * 5; // a little variety in each line's bend
    lines.push(`<path d="M-20 ${y.toFixed(1)} C 260 ${(y - a).toFixed(1)}, 560 ${(y + a * 1.6).toFixed(1)}, 920 ${(y - a * 0.4).toFixed(1)}"/>`);
  }
  // Label the line nearest the middle with the current pressure and its unit ("29.69 inHg", "1005 hPa"),
  // right-aligned to the panel's inner edge (the same edge as the readouts), sitting on its line.
  let label = '';
  const p = convPressure(c.pressure, u);
  if (p != null) {
    const mid = Math.round((Hh / 2 + 30) / gap);
    const y = -30 + mid * gap;
    const a = 14 + (mid % 3) * 5;
    const bez = (t, p0, p1, p2, p3) => { const mt = 1 - t; return mt ** 3 * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t ** 3 * p3; };
    const right = W - 18; // the panel's padding
    const cx = right - 30; // about the middle of the label, where it meets the line
    let lo = 0, hi = 1;
    for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (bez(m, -20, 260, 560, 920) < cx) lo = m; else hi = m; }
    const py = bez(lo, y, y - a, y + a * 1.6, y - a * 0.4);
    const num = u.pressure === 'inHg' ? p.toFixed(2) : String(Math.round(p));
    label = `<text class="isobar-label" x="${right}" y="${(py + 4).toFixed(1)}" text-anchor="end">${num}<tspan class="isobar-unit"> ${u.pressure === 'inHg' ? 'inHg' : 'hPa'}</tspan></text>`;
  }
  return `<svg class="now-isobars" viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="xMaxYMid slice" aria-hidden="true" focusable="false" data-gap="${gap}">
      <g class="isobar-lines">${lines.join('')}</g>${label}</svg>`;
}

/** Gusts are worth showing only when they're well above the steady wind (at least 5 mph / 8 km/h). */
export const GUST_MARGIN_KMH = 8;
function gustsMatter(c) {
  return c.gustKmh != null && (c.windKmh == null || c.gustKmh - c.windKmh >= GUST_MARGIN_KMH);
}

/** Where the current conditions come from (Settings › About has the long version). */
export function sourceText(m) {
  const c = m.current;
  if (c.source === 'NWS') return `Station ${c.stationId || c.station}, ${timeAgo(c.time)}`;
  if (c.source === 'Forecast') return 'Forecast for this hour';
  if (c.source === 'NWS forecast') return 'NWS forecast';
  return 'Model estimate';
}

/** Missing NWS data, said next to the source rather than at the bottom of the page. */
function nwsNote(m) {
  if (m.backup) return '';
  if (m.nwsStatus === 'unavailable') return '<div class="now-note">NWS unavailable right now — showing Open-Meteo data only.</div>';
  if (m.nwsStatus === 'partial') return '<div class="now-note">Some NWS data didn’t load — gaps filled from Open-Meteo.</div>';
  return '';
}

/** Rain or snow in the next 2 hours: a line of text and eight 15-minute bars (only when something is near). */
function nowcastHtml(nc) {
  if (!nc) return '';
  const W = 40;
  const H = 28;
  const bars = nc.slots.map((s, k) => {
    const heavy = BANDS[s.snow ? 'snow' : 'rain'][1];
    const h = s.wet ? Math.max(4, Math.min(1, s.mmh / heavy) * H) : 2;
    const cls = !s.wet ? 'nc-dry' : s.snow ? 'nc-snow' : 'nc-rain';
    return `<rect class="nc-bar ${cls}" x="${k * W + 3}" y="${(H - h).toFixed(1)}" width="${W - 6}" height="${h.toFixed(1)}" rx="2"/>`;
  }).join('');
  const labels = ['Now', '30 min', '1 h', '1½ h', '2 h'].map((l) => `<span>${l}</span>`).join('');
  return `<div class="nowcast nowcast-${nc.kind}" role="status">
      <p class="nc-text">${escapeHtml(nc.text)}</p>
      <svg class="nc-chart" viewBox="0 0 ${W * 8} ${H}" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>
      <div class="nc-axis" aria-hidden="true">${labels}</div>
    </div>`;
}

/** "29.88 inHg" → value with a smaller unit, so tiles fit on narrow phones. */
function unitSplit(str) {
  const m = /^(\S+) (.+)$/.exec(str);
  return m ? `${m[1]} <span class="tile-unit">${escapeHtml(m[2])}</span>` : escapeHtml(str);
}

// Current conditions: temperature, condition, feels like, and the condition tiles.

import { weatherIcon, ICON } from '../icons.js';
import { moonFor } from '../moon.js';
import {
  fmtTemp, fmtWind, fmtPressure, fmtTime, fmtCoords, fmtElevation, compass, aqiCategory, uvCategory, escapeHtml,
} from '../format.js';

/** Current conditions card. `tiles` is the saved tile list (order and visibility). */
export function nowHtml(m, { units: u, tiles }) {
  const c = m.current;
  const today = m.daily[m.todayIdx];
  const trendIcon = c.pressureTrend ? { rising: ICON.arrowUp, falling: ICON.arrowDown, steady: ICON.arrowFlat }[c.pressureTrend.dir] : '';
  const trendText = c.pressureTrend ? { rising: 'Rising', falling: 'Falling', steady: 'Steady' }[c.pressureTrend.dir] : '';
  const aq = m.aq ? aqiCategory(m.aq.usAqi) : null;
  const tile = {
    wind: () => `<span class="tile-label">Wind</span><span class="tile-value">${unitSplit(fmtWind(c.windKmh, u))} ${compass(c.windDir)}</span><span class="tile-sub">Gusts ${fmtWind(c.gustKmh, u)}</span>`,
    humidity: () => `<span class="tile-label">Humidity</span><span class="tile-value">${c.humidity != null ? Math.round(c.humidity) + '%' : '–'}</span>`,
    pressure: () => `<span class="tile-label">Pressure</span><span class="tile-value">${unitSplit(fmtPressure(c.pressure, u))}</span><span class="tile-sub trend">${trendIcon} ${trendText}</span>`,
    aqi: () => `<span class="tile-label">Air quality</span>${aq
      ? `<span class="tile-value">${Math.round(m.aq.usAqi)}</span><span class="tile-sub"><span class="status-dot status-${aq.status}" aria-hidden="true"></span>${aq.label}</span>`
      : '<span class="tile-value">–</span>'}`,
    uv: () => `<span class="tile-label">UV index</span><span class="tile-value">${today?.uv != null ? Math.round(today.uv) : '–'}</span><span class="tile-sub">${uvCategory(today?.uv)}</span>`,
    sun: () => `<span class="tile-label">Sun</span><span class="tile-value tile-small">↑ ${today ? fmtTime(today.sunrise, m.timezone) : '–'}</span><span class="tile-value tile-small">↓ ${today ? fmtTime(today.sunset, m.timezone) : '–'}</span>`,
  };
  const tileIds = tiles.filter((x) => x.visible).map((x) => x.id);
  const tilesHtml = tileIds.length
    ? `<div class="tiles">${tileIds.map((id) => `<div class="tile" data-tile="${id}">${tile[id]()}</div>`).join('')}</div>`
    : '';
  return `
    <div class="now-top">
      <div class="now-temp">${fmtTemp(c.tempC, u)}</div>
      <div class="now-icon">${weatherIcon(c.kind, c.isDay, 76, c.text, c.isDay ? null : moonFor(Date.now(), m))}</div>
    </div>
    <div class="now-text">${escapeHtml(c.text)}</div>
    <div class="now-sub">Feels like ${fmtTemp(c.feelsC, u)} · H ${fmtTemp(today?.high, u)} · L ${fmtTemp(today?.low, u)}</div>
    ${tilesHtml}
    <div class="now-place">${fmtCoords(m.place.lat, m.place.lon)}${m.elevation != null ? ` · ${fmtElevation(m.elevation, u)}` : ''}</div>`;
}

/** "29.88 inHg" → value with a smaller unit, so tiles fit on narrow phones. */
function unitSplit(str) {
  const m = /^(\S+) (.+)$/.exec(str);
  return m ? `${m[1]} <span class="tile-unit">${escapeHtml(m[2])}</span>` : escapeHtml(str);
}

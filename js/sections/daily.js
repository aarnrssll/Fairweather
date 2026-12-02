// 7-day forecast: one row per day (expands for the forecast text).

import { weatherIcon, moonIcon, ICON } from '../icons.js';
import { tempColorForUnits } from '../meteogram.js';
import { moonFor, illumination, phaseName } from '../moon.js';
import { fmtTemp, fmtPrecip, fmtWeekday, codeKind, codeText, escapeHtml, convTemp } from '../format.js';

/** The 7-day forecast list. */
export function dailyHtml(m, u) {
  const days = m.daily.slice(m.todayIdx, m.todayIdx + 7);
  const lo = Math.min(...days.map((d) => d.low));
  const hi = Math.max(...days.map((d) => d.high));
  const span = hi - lo || 1;
  return days.map((d, k) => {
    const left = ((d.low - lo) / span) * 100;
    const width = Math.max(4, ((d.high - d.low) / span) * 100);
    const c1 = tempColorForUnits(convTemp(d.low, u), u);
    const c2 = tempColorForUnits(convTemp(d.high, u), u);
    const name = k === 0 ? 'Today' : fmtWeekday(d.date + 12 * 3600e3, m.timezone);
    const mp = moonFor(d.date + 12 * 3600e3, m);
    const moonText = `${phaseName(mp.phase)}, ${Math.round(illumination(mp.phase) * 100)}% lit`;
    const details = d.nws?.length
      ? d.nws.map((p) => `<p><strong>${escapeHtml(p.name)}:</strong> ${escapeHtml(p.detailedForecast)}</p>`).join('') + '<p class="src">National Weather Service</p>'
      : `<p>${escapeHtml(codeText(d.code))}. High ${fmtTemp(d.high, u)}, low ${fmtTemp(d.low, u)}.
          ${d.pop != null ? `Chance of precipitation ${d.pop}%.` : ''} ${d.precipSum > 0 ? `Total ${fmtPrecip(d.precipSum, u)}.` : ''}
          ${d.uv != null ? `UV index ${Math.round(d.uv)}.` : ''}</p><p class="src">Open-Meteo</p>`;
    return `<li class="day">
      <button class="day-row" type="button" aria-expanded="false" aria-controls="day-${k}">
        <span class="day-name">${name}</span>
        <span class="day-icon">${weatherIcon(codeKind(d.code), true, 28, codeText(d.code))}</span>
        <span class="day-pop">${d.pop >= 20 ? `${d.pop}%` : ''}</span>
        <span class="day-moonicon">${moonIcon(mp, 18, `Moon: ${moonText}`)}</span>
        <span class="day-lo">${fmtTemp(d.low, u)}</span>
        <span class="day-bar" aria-hidden="true"><span style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%;background:linear-gradient(90deg,${c1},${c2})"></span></span>
        <span class="day-hi">${fmtTemp(d.high, u)}</span>
        <span class="day-chev" aria-hidden="true">${ICON.chevronDown}</span>
      </button>
      <div class="day-details" id="day-${k}" hidden>${details}</div>
    </li>`;
  }).join('');
}

/** Tapping a day expands or collapses its details. */
export function bindDaily(root) {
  root.querySelectorAll('.day-row').forEach((b) => b.addEventListener('click', () => {
    const open = b.getAttribute('aria-expanded') === 'true';
    b.setAttribute('aria-expanded', String(!open));
    document.getElementById(b.getAttribute('aria-controls')).hidden = open;
  }));
}

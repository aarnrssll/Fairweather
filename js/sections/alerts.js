// Weather alerts: banners at the top of the main screen, and the details dialog.

import { ICON } from '../icons.js';
import { fmtTime, fmtWeekday, escapeHtml } from '../format.js';

function severityClass(sev) {
  return { Extreme: 'critical', Severe: 'critical', Moderate: 'serious', Minor: 'warning' }[sev] || 'warning';
}
export function alertsHtml(m) {
  if (!m.alerts?.length) return '';
  return m.alerts.map((a, i) => `
    <button class="alert alert-${severityClass(a.severity)}" type="button" data-alert="${i}">
      <span class="alert-icon">${ICON.warning}</span>
      <span class="alert-text"><strong>${escapeHtml(a.event)}</strong>
        <span>${a.ends ? `Until ${escapeHtml(fmtWeekday(a.ends, m.timezone))} ${escapeHtml(fmtTime(a.ends, m.timezone))} · ` : ''}${escapeHtml(a.severity)} · Tap for details</span></span>
    </button>`).join('');
}
export function openAlert(a, m) {
  const dlg = document.getElementById('alert-dialog');
  dlg.querySelector('.dlg-body').innerHTML = `
    <h2>${escapeHtml(a.event)}</h2>
    <p class="dlg-meta">${escapeHtml(a.severity)} · ${escapeHtml(a.sender)}${a.ends ? ` · until ${escapeHtml(fmtWeekday(a.ends, m.timezone))} ${escapeHtml(fmtTime(a.ends, m.timezone))}` : ''}</p>
    <p class="dlg-headline">${escapeHtml(a.headline)}</p>
    <div class="dlg-text">${escapeHtml(a.description)}</div>
    ${a.instruction ? `<h3>What to do</h3><div class="dlg-text">${escapeHtml(a.instruction)}</div>` : ''}`;
  dlg.showModal();
}

/** Open an alert's details when its banner is tapped. `getView` returns the current weather view. */
export function bindAlerts(root, getView) {
  root.querySelectorAll('[data-alert]').forEach((b) => b.addEventListener('click', () => {
    const v = getView();
    openAlert(v.alerts[Number(b.dataset.alert)], v);
  }));
}

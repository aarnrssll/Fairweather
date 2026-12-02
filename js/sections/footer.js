// Footer: when the weather was updated, the note when the NWS backup is in use, and the support link.
// (Notes about missing NWS data sit with the current conditions' source line, in now.js.)

import { fmtTime, fmtWeekday, timeAgo, escapeHtml } from '../format.js';

export const SUPPORT_URL = 'https://ko-fi.com/H0F32BLQ93';
const CUP = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 8h12v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 3.5v2M12 3.5v2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

export function footerHtml(m) {
  let note = '';
  if (m.backup) {
    note = '<p class="foot-note backup-note">The main forecast service (Open-Meteo) isn’t responding, so this is the National Weather Service forecast. Pressure, cloud layers, UV and air quality are unavailable until it’s back.</p>';
  }
  return `${note}
    <p>Updated ${timeAgo(m.fetchedAt)} <span class="foot-when">(${escapeHtml(fmtWeekday(m.fetchedAt, m.timezone))} ${escapeHtml(fmtTime(m.fetchedAt, m.timezone))})</span></p>
    <p class="foot-support"><a class="support-link" href="${SUPPORT_URL}" target="_blank" rel="noopener">${CUP} Support Fairweather</a></p>
`;
}

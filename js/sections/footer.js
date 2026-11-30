// Footer: when the weather was updated, and notes when NWS data is missing.

import { fmtTime, fmtWeekday, timeAgo, escapeHtml } from '../format.js';

export function footerHtml(m) {
  let note = '';
  if (m.nwsStatus === 'unavailable') note = '<p class="foot-note">NWS unavailable right now — showing Open-Meteo data only.</p>';
  else if (m.nwsStatus === 'partial') note = '<p class="foot-note">Some NWS data didn’t load — gaps filled from Open-Meteo.</p>';
  return `${note}
    <p>Updated ${timeAgo(m.fetchedAt)} · ${escapeHtml(fmtWeekday(m.fetchedAt, m.timezone))} ${escapeHtml(fmtTime(m.fetchedAt, m.timezone))}</p>
`;
}

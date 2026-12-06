// Footer: when the weather was updated, the note when the NWS backup is in use, and the support and share buttons.
// (Notes about missing NWS data sit with the current conditions' source line, in now.js.)

import { fmtTime, fmtWeekday, timeAgo, escapeHtml } from '../format.js';
import { ICON } from '../icons.js';

export const SUPPORT_URL = 'https://ko-fi.com/H0F32BLQ93';
export const APP_URL = 'https://aarnrssll.github.io/Fairweather/'; // always the public address, whatever address the app was opened from
const SHARE_TITLE = 'Fairweather';
const SHARE_TEXT = 'A free weather app for your iPhone Home Screen';
const SHARE_ICON = ICON.share.replace('width="18" height="18"', 'width="16" height="16"');

/** Whether there is anything to share with: the phone's share sheet, or failing that the clipboard. */
export function canShare() {
  return typeof navigator.share === 'function' || typeof navigator.clipboard?.writeText === 'function';
}

/**
 * Share the app's link. Resolves to 'shared' (share sheet), 'copied' (no share sheet, so the link was copied),
 * 'cancelled' (the sheet was dismissed) or 'failed'.
 */
export async function shareApp() {
  try {
    if (typeof navigator.share === 'function') {
      await navigator.share({ title: SHARE_TITLE, text: SHARE_TEXT, url: APP_URL });
      return 'shared';
    }
    await navigator.clipboard.writeText(APP_URL);
    return 'copied';
  } catch (e) {
    return e?.name === 'AbortError' ? 'cancelled' : 'failed';
  }
}

const CUP = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 8h12v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 3.5v2M12 3.5v2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

export function footerHtml(m) {
  let note = '';
  if (m.backup) {
    note = '<p class="foot-note backup-note">The main forecast service (Open-Meteo) isn’t responding, so this is the National Weather Service forecast. Pressure, cloud layers, UV and air quality are unavailable until it’s back.</p>';
  }
  return `${note}
    <p>Updated ${timeAgo(m.fetchedAt)} <span class="foot-when">(${escapeHtml(fmtWeekday(m.fetchedAt, m.timezone))} ${escapeHtml(fmtTime(m.fetchedAt, m.timezone))})</span></p>
    <p class="foot-support">
      <a class="support-link" href="${SUPPORT_URL}" target="_blank" rel="noopener">${CUP} Support Fairweather</a>
      ${canShare() ? `<button class="support-link share-btn" type="button">${SHARE_ICON} <span class="share-label">Share</span></button>` : ''}
    </p>
`;
}

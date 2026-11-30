// Simple SVG weather icons, drawn for this app. Each returns an <svg> string.
// Kinds: clear, partly, cloudy, fog, drizzle, rain, sleet, snow, thunder.

const SUN = '#f2a600';
const MOON = '#9aa7c7';
const CLOUD_FILL = 'var(--icon-cloud, #dfe5ee)';
const CLOUD_STROKE = 'var(--icon-cloud-stroke, #8592a6)';
const RAIN = '#257de0';
const SNOW = 'var(--icon-snow, #6a7da0)';
const BOLT = '#f2a600';

function sun(cx, cy, r) {
  let rays = '';
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const x1 = cx + Math.cos(a) * (r + 2.5), y1 = cy + Math.sin(a) * (r + 2.5);
    const x2 = cx + Math.cos(a) * (r + 5.5), y2 = cy + Math.sin(a) * (r + 5.5);
    rays += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
  }
  return `<g stroke="${SUN}" stroke-width="2" stroke-linecap="round">${rays}</g><circle cx="${cx}" cy="${cy}" r="${r}" fill="${SUN}"/>`;
}
function moon(cx, cy, r) {
  return `<path d="M${cx + r * 0.35} ${cy - r} a${r} ${r} 0 1 0 ${r * 0.65} ${r * 1.55} a${r * 0.8} ${r * 0.8} 0 1 1 -${r * 0.65} -${r * 1.55}z" fill="${MOON}"/>`;
}
function cloud(dx = 0, dy = 0, s = 1) {
  return `<path transform="translate(${dx} ${dy}) scale(${s})" d="M9 26h17a6 6 0 0 0 .6-12 8 8 0 0 0-15.3-1.6A6.2 6.2 0 0 0 9 26z" fill="${CLOUD_FILL}" stroke="${CLOUD_STROKE}" stroke-width="1.6" stroke-linejoin="round"/>`;
}
function drops(n, color, long = true) {
  let s = '';
  const xs = n === 2 ? [13, 21] : [11, 17, 23];
  for (const x of xs) s += `<line x1="${x}" y1="29" x2="${x - 2}" y2="${long ? 35 : 32}" stroke="${color}" stroke-width="2" stroke-linecap="round"/>`;
  return s;
}
function flakes() {
  let s = '';
  for (const [x, y] of [[12, 32], [18, 35], [24, 32]]) {
    s += `<g stroke="${SNOW}" stroke-width="1.5" stroke-linecap="round"><line x1="${x - 2}" y1="${y}" x2="${x + 2}" y2="${y}"/><line x1="${x - 1}" y1="${y - 1.8}" x2="${x + 1}" y2="${y + 1.8}"/><line x1="${x + 1}" y1="${y - 1.8}" x2="${x - 1}" y2="${y + 1.8}"/></g>`;
  }
  return s;
}

/** Icon markup. `size` in px; `isDay` picks sun or moon variants. */
export function weatherIcon(kind, isDay = true, size = 32, label = '') {
  let body;
  switch (kind) {
    case 'clear':
      body = isDay ? sun(18, 18, 7) : moon(17, 18, 9);
      break;
    case 'partly':
      body = (isDay ? sun(13, 12, 5.5) : moon(13, 11, 7)) + cloud(2, 4, 1);
      break;
    case 'cloudy':
      body = cloud(-1, 0, 1.08);
      break;
    case 'fog':
      body = cloud(0, -3, 1) + `<g stroke="${CLOUD_STROKE}" stroke-width="2" stroke-linecap="round"><line x1="7" y1="28" x2="29" y2="28"/><line x1="10" y1="33" x2="26" y2="33"/></g>`;
      break;
    case 'drizzle':
      body = cloud(0, -3, 1) + drops(2, RAIN, false);
      break;
    case 'rain':
      body = cloud(0, -3, 1) + drops(3, RAIN);
      break;
    case 'sleet':
      body = cloud(0, -3, 1) + `<line x1="13" y1="29" x2="11" y2="35" stroke="${RAIN}" stroke-width="2" stroke-linecap="round"/>` +
        `<g stroke="${SNOW}" stroke-width="1.5" stroke-linecap="round"><line x1="20" y1="32" x2="24" y2="32"/><line x1="21" y1="30.2" x2="23" y2="33.8"/><line x1="23" y1="30.2" x2="21" y2="33.8"/></g>`;
      break;
    case 'snow':
      body = cloud(0, -3, 1) + flakes();
      break;
    case 'thunder':
      body = cloud(0, -3, 1) + `<path d="M19 25l-4 6h4l-2 5 6-7h-4l2-4z" fill="${BOLT}"/>`;
      break;
    default:
      body = cloud(0, 0, 1);
  }
  const a11y = label ? `role="img" aria-label="${label.replace(/"/g, '&quot;')}"` : 'aria-hidden="true"';
  return `<svg class="wx-icon" viewBox="0 0 36 38" width="${size}" height="${size}" ${a11y}>${body}</svg>`;
}

/** Same icon, as a group to place inside a larger SVG at (x, y) top-left. */
export function weatherIconGroup(kind, isDay, x, y, size) {
  const svg = weatherIcon(kind, isDay, size);
  const inner = svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
  const s = size / 36;
  return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${s.toFixed(3)})">${inner}</g>`;
}

// UI glyphs
export const ICON = {
  gear: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.5A7.5 7.5 0 0 0 7 6.5l-2.4-1-2 3.4 2 1.6a7.6 7.6 0 0 0 0 3l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 2.6 1.5l.4 2.5h4l.4-2.5a7.5 7.5 0 0 0 2.6-1.5l2.4 1 2-3.4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  pin: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" fill="currentColor"/></svg>',
  locate: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M21 3 3 10.5l7.5 3L13.5 21z" fill="currentColor"/></svg>',
  star: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  starFilled: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  chevronDown: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  up: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="m6 15 6-6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  down: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  remove: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="var(--critical)"/><path d="M7 12h10" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>',
  warning: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3 2 21h20z" fill="currentColor"/><path d="M12 10v5" stroke="var(--surface-1)" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="18" r="1.2" fill="var(--surface-1)"/></svg>',
  search: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m16 16 4.5 4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  arrowUp: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 3v10M4 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  arrowDown: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 13V3M4 9l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  arrowFlat: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

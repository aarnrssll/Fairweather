// Renders the Fairweather app icon ("Rising graph") to every size the app needs, in the app's
// "Weather instrument" colors: the Sounding panel color with isobar lines, a chart-magenta rising line and the sun.
// Usage: node tools/make-icons.mjs icons   (needs Playwright + Chromium)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const out = process.argv[2];
const rays = (cx, cy, r1, r2, n, w, color) => Array.from({ length: n }, (_, i) => {
  const a = (i * 2 * Math.PI) / n;
  return `<line x1="${(cx + Math.cos(a) * r1).toFixed(1)}" y1="${(cy + Math.sin(a) * r1).toFixed(1)}" x2="${(cx + Math.cos(a) * r2).toFixed(1)}" y2="${(cy + Math.sin(a) * r2).toFixed(1)}" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>`;
}).join('');
const LINE = [[40, 392], [140, 336], [222, 358], [318, 270], [398, 296], [472, 228]];
const C = { panel: '#e2ecf2', contour: '#c3d3de', magenta: '#a1287f', sun: '#f5b200' };
// Isobars, full-bleed like the background (the same curve shape as behind the temperature in the app)
const isobars = () => Array.from({ length: 9 }, (_, k) => {
  const y = -10 + k * 64, a = 26 + (k % 3) * 10;
  return `<path d="M-20 ${y} C 150 ${y - a}, 330 ${y + a * 1.6}, 532 ${y - a * 0.4}" fill="none" stroke="${C.contour}" stroke-width="6"/>`;
}).join('');
// scale: shrink the artwork toward the centre (for the maskable icon's safe zone); background stays full-bleed.
function art(scale = 1) {
  const t = ([x, y]) => [256 + (x - 256) * scale, 256 + (y - 256) * scale];
  const pts = LINE.map(t);
  // extend the shaded area to both edges along the line's end slopes
  const [x0, y0] = pts[0], [x1, y1] = pts[1], [xa, ya] = pts.at(-2), [xn, yn] = pts.at(-1);
  const leftY = y0 - (x0 * (y1 - y0)) / (x1 - x0);
  const rightY = yn + ((512 - xn) * (yn - ya)) / (xn - xa);
  const area = `M0 512 V${leftY.toFixed(1)} ${pts.map(([x, y]) => `L${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')} L512 ${rightY.toFixed(1)} V512Z`;
  const [sx, sy] = t([340, 190]);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
    <rect width="512" height="512" fill="${C.panel}"/>${isobars()}
    ${rays(sx, sy, 92 * scale, 120 * scale, 10, 14 * scale, C.sun)}<circle cx="${sx}" cy="${sy}" r="${70 * scale}" fill="${C.sun}"/>
    <path d="${area}" fill="${C.magenta}" fill-opacity="0.10"/>
    <polyline points="${pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')}" fill="none" stroke="${C.magenta}" stroke-width="${26 * scale}" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}
const b = await chromium.launch();
const page = await b.newPage();
for (const [name, size, scale] of [['apple-touch-icon', 180, 1], ['icon-192', 192, 1], ['icon-512', 512, 1], ['icon-maskable-512', 512, 0.8]]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0">${art(scale).replace('width="512" height="512"', `width="${size}" height="${size}"`)}</body></html>`);
  await page.screenshot({ path: `${out}/${name}.png` });
}
await b.close();
console.log('ok');

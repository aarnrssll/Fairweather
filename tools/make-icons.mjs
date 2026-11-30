// Renders the Fairweather app icon ("Rising graph") to every size the app needs.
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
    <defs><linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6fb4ec"/><stop offset="1" stop-color="#0a5a94"/></linearGradient></defs>
    <rect width="512" height="512" fill="url(#a)"/>
    ${rays(sx, sy, 92 * scale, 124 * scale, 10, 16 * scale, '#ffc533')}<circle cx="${sx}" cy="${sy}" r="${72 * scale}" fill="#ffc533"/>
    <path d="${area}" fill="#ffffff" fill-opacity="0.18"/>
    <polyline points="${pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')}" fill="none" stroke="#fff" stroke-width="${24 * scale}" stroke-linecap="round" stroke-linejoin="round"/>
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

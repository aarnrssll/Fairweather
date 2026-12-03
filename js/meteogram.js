// Multi-panel forecast graph (meteogram): temperature, precipitation + cloud cover, wind, pressure.
// Hand-drawn SVG on one shared time axis. The plot scrolls sideways; the y-axis column and panel
// titles stay put. Tap (or hover with a mouse) to read every value for an hour.

import {
  convTemp, convWind, convPrecip, convPressure, convSnow, convElevation, fmtElevation, unitLabels,
  fmtHour, fmtWeekday, fmtMonthDay, localHour, compass, codeKind, escapeHtml,
  fmtTemp, fmtWind, fmtPrecip, fmtPressure, fmtSnow, uvCategory,
} from './format.js';
import { weatherIconGroup, ICON } from './icons.js';
import { deltaFor, spreadVar, TEMP, PRESSURE, GUSTS } from './ensemble.js';
import { moonFor } from './moon.js';

const AXIS_MIN = 20; // the axis column is as wide as its widest label (measured), within these bounds
const AXIS_MAX = 56;
const AXIS_GAP = 4; // space between the labels and the plot
const HEADER_H = 40;
const TITLE_H = 20;
const BOTTOM_H = 24;
const KEY_H = 14; // second title line holding a key (Precipitation)
const FIT_MIN = 0.6; // full screen: plot areas never shrink below 60% of their normal height…
const FIT_MAX = 1.8; // …or grow past 180%
const HOUR = 3600 * 1000;

let uid = 0;
const f1 = (v) => (Math.round(v * 10) / 10).toString();

// Temperature fill: blue (cold) ↔ neutral (mild, ~50°F) ↔ orange/red (hot). Stops in °F.
const TEMP_STOPS = [
  [-10, [14, 61, 126]], [10, [35, 112, 205]], [32, [132, 185, 243]], [50, [226, 228, 232]],
  [65, [249, 201, 168]], [80, [244, 114, 48]], [100, [193, 58, 31]],
];
function tempColor(f) {
  if (f <= TEMP_STOPS[0][0]) return rgb(TEMP_STOPS[0][1]);
  for (let i = 1; i < TEMP_STOPS.length; i++) {
    const [t1, c1] = TEMP_STOPS[i];
    const [t0, c0] = TEMP_STOPS[i - 1];
    if (f <= t1) {
      const k = (f - t0) / (t1 - t0);
      return rgb(c0.map((v, j) => v + (c1[j] - v) * k));
    }
  }
  return rgb(TEMP_STOPS[TEMP_STOPS.length - 1][1]);
}
const rgb = (c) => `rgb(${c.map((v) => Math.round(v)).join(',')})`;

/** Color for a temperature already in display units. */
export function tempColorForUnits(v, units) {
  return tempColor(units.temp === 'F' ? v : v * 9 / 5 + 32);
}

function niceStep(range, target) {
  const raw = range / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}
function niceDomain(min, max, target, { floorZero = false, minRange = 0 } = {}) {
  if (floorZero) min = 0;
  if (max - min < minRange) {
    const mid = (max + min) / 2;
    min = floorZero ? 0 : mid - minRange / 2;
    max = floorZero ? Math.max(max, minRange) : mid + minRange / 2;
  }
  const step = niceStep(max - min || 1, target);
  const lo = floorZero ? 0 : Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 1e6; v += step) ticks.push(Math.round(v / step) * step);
  return { lo, hi: hi === lo ? lo + step : hi, ticks, step };
}

// Axis label widths are measured on the real text, in the page (the labels use tabular figures and web fonts, which a
// canvas measurement ignores): the axis column is then exactly as wide as its widest label.
const FALLBACK_LABEL_PX = 6.5;
function widestLabel(root, items) {
  try {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:absolute;visibility:hidden;width:0;height:0;overflow:visible';
    for (const { text, cls } of items) {
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('class', `mg-tick${cls}`);
      t.textContent = text;
      svg.appendChild(t);
    }
    root.appendChild(svg);
    const widths = [...svg.querySelectorAll('text')].map((t) => t.getBBox().width);
    svg.remove();
    const widest = Math.max(0, ...widths);
    if (widest > 0) return widest;
  } catch { /* fall through */ }
  return Math.max(0, ...items.map((i) => i.text.length * FALLBACK_LABEL_PX));
}

function linePath(xs, ys) {
  let d = '';
  let pen = false;
  for (let i = 0; i < xs.length; i++) {
    if (ys[i] == null || Number.isNaN(ys[i])) { pen = false; continue; }
    d += `${pen ? 'L' : 'M'}${f1(xs[i])} ${f1(ys[i])}`;
    pen = true;
  }
  return d;
}

/** Bar with rounded top corners and square base. */
function barPath(x, yTop, w, yBase, r) {
  const h = yBase - yTop;
  r = Math.min(r, w / 2, h);
  if (h <= 0) return '';
  return `M${f1(x)} ${f1(yBase)}V${f1(yTop + r)}Q${f1(x)} ${f1(yTop)} ${f1(x + r)} ${f1(yTop)}H${f1(x + w - r)}Q${f1(x + w)} ${f1(yTop)} ${f1(x + w)} ${f1(yTop + r)}V${f1(yBase)}Z`;
}

function starPath(cx, cy, r) {
  let d = '';
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.45 : r;
    d += `${i ? 'L' : 'M'}${f1(cx + Math.cos(a) * rr)} ${f1(cy + Math.sin(a) * rr)}`;
  }
  return `${d}Z`;
}

/**
 * Render into `root`. Returns a controller with select(index) and destroy().
 * `model` is the combined weather model; `units` is { temp, wind, precip, pressure } (see format.js).
 */
export const GRAPH_PANELS = ['temp', 'precip', 'wind', 'pressure'];

/**
 * Options: `panels` — which graphs to draw, in order (temp, precip, wind, pressure, humidity, uv);
 * `days` — how many days to show, starting at midnight today;
 * `extras` — { feels: dashed feels-like line on Temperature, pop: chance-of-precipitation row on Precipitation };
 * `fitHeight` — full screen: stretch or shrink the plot areas so the graph fills this many pixels (titles, icon
 *   rows and gaps keep their size). Limited to FIT_MIN–FIT_MAX of the normal size; beyond that it scrolls;
 * `detailsOpen` / `onDetails(open)` — whether the selected hour's values show under the hour row, and a callback
 *   for when that row is tapped.
 */
export function renderMeteogram(root, model, units, { now = Date.now(), panels: order = GRAPH_PANELS, days = 7, extras = {}, fitHeight = null, detailsOpen = false, onDetails = null } = {}) {
  const id = `mg${++uid}`;
  const tz = model.timezone;
  const U = unitLabels(units);
  const H = model.hourly;

  // Window: from local midnight today to the end of the forecast.
  const start = model.daily[model.todayIdx]?.date ?? H.time[0];
  const i0 = Math.max(0, H.time.findIndex((t) => t >= start));
  const idx = [];
  for (let i = i0; i < H.time.length && idx.length < days * 24; i++) idx.push(i);
  const N = idx.length;
  const t0 = H.time[i0];

  const containerW = Math.max(300, root.clientWidth || 360);
  // About 2 days per screen on a phone in portrait, more when wider; a short period fits on one screen.
  const hoursVisible = Math.min(containerW < 600 ? 48 : containerW < 900 ? 72 : 120, Math.max(N - 1, 1));
  // The horizontal scale (pxh, W, x) is set once the axis labels are known, since the axis column is sized to them.

  // ---- Panel layout ----
  // Cloud cover comes in three layers (Open-Meteo) or as one total (NWS backup).
  const layered = !!H.cloudLow?.some((v) => v != null);
  // Plot heights (in px at normal size) are scaled by `fit`; everything else keeps its size.
  const PLOT_H = { temp: 118, precip: 66, wind: 80, pressure: 72, humidity: 64, uv: 60, ptrend: 64, snowdepth: 60, freeze: 64 };
  // The Temperature title's legend (Feels like, Dew point, Range of model runs) goes on a second line when it has two or more entries.
  const tempKey = (extras.feels ? 1 : 0) + (extras.dew ? 1 : 0) + (extras.band && spreadVar(model.spread, TEMP) ? 1 : 0) >= 2;
  const DEFS = {
    temp: (yy, h) => { const k = tempKey ? KEY_H : 0; return { iconTop: yy + k, plotTop: yy + k + 26, bottom: yy + k + 26 + h }; },
    precip: (yy, h) => {
      const strip = ((layered ? 3 : 1) + (extras.pop ? 1 : 0)) * 11; // optional "chance" row above the cloud rows
      const k = KEY_H; // the key sits on a second title line (it doesn't fit beside the title on a phone)
      return { cloudTop: yy + k, cloudRow: 11, plotTop: yy + k + strip + 6, bottom: yy + k + strip + 6 + h };
    },
    wind: (yy, h) => ({ arrowTop: yy, plotTop: yy + 20, bottom: yy + 20 + h }),
    pressure: (yy, h) => ({ plotTop: yy, bottom: yy + h }),
    humidity: (yy, h) => ({ plotTop: yy + 4, bottom: yy + 4 + h }),
    uv: (yy, h) => ({ plotTop: yy + 4, bottom: yy + 4 + h }),
    ptrend: (yy, h) => ({ plotTop: yy + 4, bottom: yy + 4 + h }),
    snowdepth: (yy, h) => ({ labelTop: yy, plotTop: yy + 16, bottom: yy + 16 + h }), // a row for each day's new snow
    freeze: (yy, h) => ({ plotTop: yy + 4, bottom: yy + 4 + h }),
  };
  const keys = [...new Set(order)].filter((k) => DEFS[k]);
  const layout = (fit) => {
    const out = { panels: [], P: {}, fit };
    let yy = HEADER_H;
    for (const key of keys) {
      const p = { key, top: yy, titleTop: yy, ...DEFS[key](yy + TITLE_H, Math.round(PLOT_H[key] * fit)) };
      yy = p.bottom + 10;
      out.panels.push(p);
      out.P[key] = p;
    }
    out.totalH = yy - 10 + BOTTOM_H;
    return out;
  };
  let L = layout(1);
  if (fitHeight && keys.length) {
    const plots = keys.reduce((sum, k) => sum + PLOT_H[k], 0);
    const fit = Math.min(FIT_MAX, Math.max(FIT_MIN, 1 + (fitHeight - L.totalH) / plots));
    L = layout(fit);
  }
  const { panels, P } = L;
  const pT = P.temp || null;
  const pP = P.precip || null;
  const pW = P.wind || null;
  const pB = P.pressure || null;
  const pH = P.humidity || null;
  const pU = P.uv || null;
  const pR = P.ptrend || null;
  const pS = P.snowdepth || null;
  const pF = P.freeze || null;
  const totalH = L.totalH;
  if (!panels.length) {
    root.innerHTML = '<p class="mg-empty">All graphs are turned off. You can turn them on in Settings.</p>';
    return { select() {}, selected: 0, pxPerHour: containerW / hoursVisible, hours: N, destroy() { root.innerHTML = ''; } };
  }

  // ---- Values in display units ----
  const temp = idx.map((i) => convTemp(H.temp[i], units));
  const rain = idx.map((i) => convPrecip(H.rain[i] ?? 0, units));
  const showers = idx.map((i) => convPrecip(H.showers[i] ?? 0, units));
  const snowW = idx.map((i) => convPrecip(H.snowWater[i] ?? 0, units));
  const wind = idx.map((i) => convWind(H.wind[i], units));
  const gust = idx.map((i) => convWind(H.gust[i], units));
  const press = idx.map((i) => convPressure(H.pressure[i], units));
  const feels = idx.map((i) => convTemp(H.feels[i], units));
  const dew = idx.map((i) => convTemp(H.dew?.[i], units));
  const hum = idx.map((i) => H.humidity[i]);
  const uvv = idx.map((i) => H.uv[i]);
  const valid = (a) => a.filter((v) => v != null && !Number.isNaN(v));

  // Confidence bands ("Range of model runs"): the line plus and minus how far the ensemble's 10th and 90th
  // percentiles lie from its median, in the hours the ensemble covers. For temperature, pressure and gusts.
  const spreadAt = model.spread ? new Map(model.spread.time.map((t, j) => [t, j])) : null;
  const makeBand = (variable, line, floor = null) => {
    const sv = spreadVar(model.spread, variable);
    const lo = [];
    const hi = [];
    idx.forEach((i, k) => {
      const j = sv ? spreadAt.get(H.time[i]) : undefined;
      const a = j == null ? null : sv.lo[j];
      const b = j == null ? null : sv.hi[j];
      if (a == null || b == null || line[k] == null) { lo.push(null); hi.push(null); return; }
      const l = line[k] + deltaFor(variable, a, units);
      lo.push(floor == null ? l : Math.max(floor, l));
      hi.push(line[k] + deltaFor(variable, b, units));
    });
    return { lo, hi, has: lo.some((v) => v != null) };
  };
  const bT = extras.band && pT ? makeBand(TEMP, temp) : null;
  const bP = extras.bandPressure && pB ? makeBand(PRESSURE, press) : null;
  const bG = extras.bandGusts && pW ? makeBand(GUSTS, gust, 0) : null; // a gust can't be below 0
  const bandValues = (b) => (b?.has ? [...valid(b.lo), ...valid(b.hi)] : []);

  // Scales
  const tv = [...valid(temp), ...(extras.feels ? valid(feels) : []), ...(extras.dew ? valid(dew) : []), ...bandValues(bT)];
  const tSpan = Math.max(...tv) - Math.min(...tv);
  const tD = niceDomain(Math.min(...tv) - tSpan * 0.08, Math.max(...tv) + tSpan * 0.15, 4, { minRange: units.temp === 'F' ? 20 : 10 });
  const yT = (v) => pT.bottom - ((v - tD.lo) / (tD.hi - tD.lo)) * (pT.bottom - pT.plotTop);

  const pTotal = rain.map((r, k) => r + showers[k] + snowW[k]);
  const pD = niceDomain(0, Math.max(...pTotal), 3, { floorZero: true, minRange: units.precip === 'in' ? 0.1 : 2.5 });
  const yP = (v) => pP.bottom - (v / pD.hi) * (pP.bottom - pP.plotTop);

  const wD = niceDomain(0, Math.max(...valid(gust), ...valid(wind), ...bandValues(bG), 1), 3, { floorZero: true, minRange: { mph: 20, kmh: 30, ms: 10, kn: 20 }[units.wind] || 20 });
  const yW = (v) => pW.bottom - (v / wD.hi) * (pW.bottom - pW.plotTop);

  const bv = valid(press).length ? [...valid(press), ...bandValues(bP)] : [units.pressure === 'inHg' ? 29.9 : 1013];
  // Fitted to the data with fine steps (0.1 inHg / 2 hPa where they fit, at most 5 steps), so changes show
  // instead of a flat line at the edge of a wide scale.
  const bD = (() => {
    const inHgP = units.pressure === 'inHg';
    let lo = Math.min(...bv), hi = Math.max(...bv);
    const minRange = inHgP ? 0.3 : 10;
    if (hi - lo < minRange) { const mid = (hi + lo) / 2; lo = mid - minRange / 2; hi = mid + minRange / 2; }
    for (const step of inHgP ? [0.1, 0.2, 0.5, 1] : [2, 5, 10, 20, 50]) {
      const a = Math.floor(lo / step + 1e-9) * step, b = Math.ceil(hi / step - 1e-9) * step;
      if ((b - a) / step <= 5 + 1e-9) {
        const ticks = [];
        for (let v = a; v <= b + step / 1e6; v += step) ticks.push(Math.round(v / step) * step);
        return { lo: a, hi: b, ticks, step };
      }
    }
    return niceDomain(lo, hi, 3);
  })();
  const yB = (v) => pB.bottom - ((v - bD.lo) / (bD.hi - bD.lo)) * (pB.bottom - pB.plotTop);

  const hTicks = [0, 50, 100];
  const yH = (v) => pH.bottom - (v / 100) * (pH.bottom - pH.plotTop);

  // UV: scale to at least 11 (start of "Extreme"); ticks at the category boundaries.
  const uHi = Math.max(11, Math.ceil(Math.max(0, ...valid(uvv))));
  const uTicks = [0, 3, 6, 8, 11].filter((v) => v <= uHi);
  const yU = (v) => pU.bottom - (v / uHi) * (pU.bottom - pU.plotTop);

  // Pressure change over the previous 3 hours (the standard "pressure tendency"), in display units.
  // Uses the full hourly series, which starts a day earlier, so every shown hour has a value.
  const inHg = units.pressure === 'inHg';
  const toUnit = (hpa) => (inHg ? hpa * 0.0295299830714 : hpa);
  const ptrHpa = idx.map((i) => (i >= 3 && H.pressure[i] != null && H.pressure[i - 3] != null ? H.pressure[i] - H.pressure[i - 3] : null));
  const ptr = ptrHpa.map((v) => (v == null ? null : toUnit(v)));
  const STEADY_HPA = 1; // same threshold as the Rising/Steady/Falling label on the pressure tile
  const FAST_HPA = 6; // the usual "rising/falling rapidly" mark
  // Scale: symmetric, at least ±0.1 inHg / ±3 hPa, and never more than 2 labels each side of zero
  // (the panel is short), so bigger changes get a bigger step rather than more labels.
  const ptrMax = Math.max(0, ...ptr.map((v) => Math.abs(v ?? 0))) * 1.1;
  const steps = inHg ? [0.1, 0.2, 0.3, 0.5, 1, 2] : [3, 6, 10, 15, 30, 60];
  const rStep = steps.find((s) => ptrMax <= 2 * s) ?? steps.at(-1);
  const rLim = Math.max(1, Math.ceil(ptrMax / rStep - 1e-9)) * rStep;
  const rTicks = [];
  for (let v = -rLim; v <= rLim + rStep / 1e6; v += rStep) rTicks.push(Math.round(v / rStep) * rStep);
  const yR = (v) => (pR.plotTop + pR.bottom) / 2 - (v / rLim) * ((pR.bottom - pR.plotTop) / 2);
  const ptrLabel = (hpa) => (Math.abs(hpa) < STEADY_HPA ? 'Steady' : `${hpa > 0 ? 'Rising' : 'Falling'}${Math.abs(hpa) >= FAST_HPA ? ' fast' : ''}`);
  const fmtDelta = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${inHg ? Math.abs(v).toFixed(2) : Math.abs(v).toFixed(1)}`;

  // Snow depth on the ground (in or cm) and the freezing level (ft or m), with the place's own elevation.
  const snowD = idx.map((i) => convSnow(H.snowDepth?.[i], units));
  const sD = niceDomain(0, Math.max(0, ...valid(snowD)), 3, { floorZero: true, minRange: units.precip === 'in' ? 4 : 10 });
  const yS = (v) => pS.bottom - (v / sD.hi) * (pS.bottom - pS.plotTop);
  const frz = idx.map((i) => convElevation(H.freezeLevel?.[i], units));
  const elev = convElevation(model.elevation, units);
  const fv = [...valid(frz), ...(elev != null ? [elev] : [])];
  const fD = niceDomain(Math.min(...(fv.length ? fv : [0])), Math.max(...(fv.length ? fv : [1000])), 3, { minRange: units.precip === 'in' ? 3000 : 1000 });
  const yF = (v) => pF.bottom - ((v - fD.lo) / (fD.hi - fD.lo)) * (pF.bottom - pF.plotTop);

  // ---- Axis labels: built first, so the axis column can be exactly as wide as the widest one ----
  const ticksOf = [];
  const axisLabels = (ticks, yf, fmt) => ticks.forEach((v) => ticksOf.push({ text: String(fmt(v)), y: yf(v) + 3.5 }));
  if (pT) axisLabels(tD.ticks, yT, (v) => `${Math.round(v)}°`);
  if (pP) axisLabels(pD.ticks, yP, (v) => (v === 0 ? '0' : units.precip === 'in' ? (v >= 1 ? v.toFixed(1) : v.toFixed(2).replace(/^0/, '')) : (v % 1 ? v.toFixed(1) : v)));
  if (pW) axisLabels(wD.ticks, yW, (v) => Math.round(v));
  if (pB) axisLabels(bD.ticks, yB, (v) => (units.pressure === 'inHg' ? v.toFixed(bD.step < 0.1 ? 2 : 1) : Math.round(v)));
  if (pH) axisLabels(hTicks, yH, (v) => `${v}%`);
  if (pU) axisLabels(uTicks, yU, (v) => v);
  if (pS) axisLabels(sD.ticks, yS, (v) => (v % 1 ? v.toFixed(1) : v));
  if (pF) axisLabels(fD.ticks, yF, (v) => Math.round(v).toLocaleString('en-US'));
  if (pR) axisLabels(rTicks, yR, (v) => (v === 0 ? '0' : `${v > 0 ? '+' : '−'}${inHg ? Math.abs(v).toFixed(1) : Math.abs(v)}`));
  const cloudLabels = pP ? [...(extras.pop ? ['Chance'] : []), ...(layered ? ['High', 'Mid', 'Low'] : ['Cloud'])]
    .map((text, r) => ({ text, y: pP.cloudTop + r * pP.cloudRow + 8.5, cls: ' mg-cloud-label' })) : [];
  const widest = widestLabel(root, [...ticksOf.map((t) => ({ text: t.text, cls: '' })), ...cloudLabels.map((t) => ({ text: t.text, cls: ' mg-cloud-label' }))]);
  const axisW = Math.ceil(Math.min(AXIS_MAX, Math.max(AXIS_MIN, widest + AXIS_GAP)));

  const visibleW = containerW - axisW;
  const pxh = Math.max(4, visibleW / hoursVisible);
  const W = Math.ceil((N - 1) * pxh) + 1; // hour k sits at k * pxh, so the last hour is at (N - 1) * pxh
  const x = (t) => ((t - t0) / HOUR) * pxh;
  const xi = (k) => k * pxh; // position of hour k (k is the index within the window)
  const xs = idx.map((_, k) => xi(k));

  // ---- Build the plot SVG ----
  let g = '';
  const end = t0 + N * HOUR;

  // Top of a panel's drawing area, below its title (icon row, cloud rows, arrows or the plot itself)
  const bandTop = (p) => ({ temp: p.iconTop, precip: p.cloudTop, wind: p.arrowTop, snowdepth: p.labelTop }[p.key] ?? p.plotTop);

  // Daytime shading in each panel
  for (const d of model.daily) {
    if (d.sunset < t0 || d.sunrise > end) continue;
    const xa = Math.max(0, x(d.sunrise));
    const xb = Math.min(W, x(d.sunset));
    for (const p of panels) {
      const top = bandTop(p);
      g += `<rect class="mg-day" x="${f1(xa)}" y="${top}" width="${f1(xb - xa)}" height="${p.bottom - top}"/>`;
    }
  }

  // Horizontal gridlines
  const grid = (p, ticks, yf) => ticks.map((v) => `<line class="mg-grid" x1="0" x2="${W}" y1="${f1(yf(v))}" y2="${f1(yf(v))}"/>`).join('');
  if (pT) g += grid(pT, tD.ticks, yT);
  if (pP) g += grid(pP, pD.ticks, yP);
  if (pW) g += grid(pW, wD.ticks, yW);
  if (pB) g += grid(pB, bD.ticks, yB);
  if (pH) g += grid(pH, hTicks, yH);
  if (pU) g += grid(pU, uTicks, yU);
  if (pR) g += grid(pR, rTicks.filter((v) => v !== 0), yR);
  if (pS) g += grid(pS, sD.ticks, yS);
  if (pF) g += grid(pF, fD.ticks, yF);
  // Freezing line, slightly stronger
  const freeze = units.temp === 'F' ? 32 : 0;
  if (pT && freeze > tD.lo && freeze < tD.hi) g += `<line class="mg-freeze" x1="0" x2="${W}" y1="${f1(yT(freeze))}" y2="${f1(yT(freeze))}"/>`;

  // Midnight separators + day header
  const dayStarts = model.daily.filter((d) => d.date >= t0 - 1 && d.date < end);
  for (const d of dayStarts) {
    const xd = x(d.date);
    if (xd > 0.5) g += `<line class="mg-day-sep" x1="${f1(xd)}" x2="${f1(xd)}" y1="${HEADER_H - 6}" y2="${totalH - BOTTOM_H}"/>`;
    // Day labels stick to the left edge while their day is in view (positioned on scroll).
    const isToday = d.key === model.daily[model.todayIdx]?.key;
    const x0 = Math.max(0, xd), x1 = Math.min(W, x(d.date + 24 * HOUR));
    g += `<g class="mg-dayhdr" data-x0="${f1(x0)}" data-x1="${f1(x1)}" transform="translate(${f1(x0 + 6)} 0)">
      <text class="mg-dayname${isToday ? ' is-today' : ''}" x="0" y="16">${isToday ? 'Today' : fmtWeekday(d.date + 12 * HOUR, tz, 'long')}</text>
      <text class="mg-daydate" x="0" y="31">${fmtMonthDay(d.date + 12 * HOUR, tz)}</text></g>`;
  }

  // Hour labels along the bottom
  for (let k = 0; k < N; k++) {
    const t = H.time[idx[k]];
    const hr = localHour(t, tz);
    const step = pxh * 6 >= 34 ? 6 : 12;
    if (hr % step === 0) {
      const label = hr === 0 ? fmtWeekday(t, tz) : fmtHour(t, tz).replace(' ', '').toLowerCase();
      g += `<text class="mg-hour" x="${f1(x(t))}" y="${totalH - 8}" text-anchor="middle">${label}</text>`;
    }
  }

  // A band is one shape per run of consecutive hours: along the top edge, then back along the bottom edge.
  const bandShapes = (b, yf) => {
    let out = '';
    for (let k = 0; k < N; k++) {
      if (b.hi[k] == null) continue;
      let e = k;
      while (e + 1 < N && b.hi[e + 1] != null) e++;
      const top = [], bottom = [];
      for (let m = k; m <= e; m++) { top.push(`${f1(xs[m])} ${f1(yf(b.hi[m]))}`); bottom.push(`${f1(xs[m])} ${f1(yf(b.lo[m]))}`); }
      out += `<path class="mg-band" d="M${top.join('L')}L${bottom.reverse().join('L')}Z"/>`;
      k = e;
    }
    return out;
  };

  if (pT) {
    // ---- Temperature ----
    const tLine = linePath(xs, temp.map((v) => (v == null ? null : yT(v))));
    const gradId = `${id}-tg`;
    let stops = '';
    for (let s = 0; s <= 20; s++) {
      const v = tD.lo + ((tD.hi - tD.lo) * s) / 20;
      const vf = units.temp === 'F' ? v : v * 9 / 5 + 32;
      stops += `<stop offset="${(s / 20).toFixed(3)}" stop-color="${tempColor(vf)}"/>`;
    }
    g += `<defs><linearGradient id="${gradId}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${pT.bottom}" y2="${pT.plotTop}">${stops}</linearGradient></defs>`;
    if (tLine) {
      const firstX = xs[0], lastX = xs[xs.length - 1];
      g += `<path class="mg-temp-fill" d="${tLine}L${f1(lastX)} ${pT.bottom}L${f1(firstX)} ${pT.bottom}Z" fill="url(#${gradId})"/>`;
    }
    if (bT?.has) g += bandShapes(bT, yT);
    if (tLine) g += `<path class="mg-line mg-temp-line" d="${tLine}"/>`;
    if (extras.feels) {
      const fLine = linePath(xs, feels.map((v) => (v == null ? null : yT(v))));
      if (fLine) g += `<path class="mg-line mg-feels" d="${fLine}"/>`;
    }
    if (extras.dew) {
      const dLine = linePath(xs, dew.map((v) => (v == null ? null : yT(v))));
      if (dLine) g += `<path class="mg-line mg-dew" d="${dLine}"/>`;
    }
    // Daily high / low labels
    for (const d of dayStarts) {
      let hiK = -1, loK = -1;
      for (let k = 0; k < N; k++) {
        const t = H.time[idx[k]];
        if (t < d.date || t >= d.date + 24 * HOUR || temp[k] == null) continue;
        if (hiK < 0 || temp[k] > temp[hiK]) hiK = k;
        if (loK < 0 || temp[k] < temp[loK]) loK = k;
      }
      const clampX = (v) => Math.min(Math.max(v, 12), W - 12);
      // The numbers are the day's high and low from the daily forecast, the same as the 7-day list;
      // they sit at the hours with the highest and lowest hourly temperature.
      const dHi = d.high != null ? convTemp(d.high, units) : temp[hiK];
      const dLo = d.low != null ? convTemp(d.low, units) : temp[loK];
      if (hiK >= 0) g += `<text class="mg-hilo mg-hi" x="${f1(clampX(xs[hiK]))}" y="${f1(yT(temp[hiK]) - 7)}" text-anchor="middle">${Math.round(dHi)}</text>`;
      if (loK >= 0 && loK !== hiK) g += `<text class="mg-hilo mg-lo" x="${f1(clampX(xs[loK]))}" y="${f1(yT(temp[loK]) + 16)}" text-anchor="middle">${Math.round(dLo)}</text>`;
    }
    // Weather icons
    const iconEvery = pxh * 3 >= 24 ? 3 : 6;
    for (let k = 0; k < N; k++) {
      const i = idx[k];
      const hr = localHour(H.time[i], tz);
      if (hr % iconEvery !== Math.floor(iconEvery / 2)) continue;
      const size = 22;
      g += weatherIconGroup(codeKind(H.code[i]), !!H.isDay[i], xs[k] - size / 2, pT.iconTop + 1, size, H.isDay[i] ? null : moonFor(H.time[i], model));
    }
  }

  if (pP) {
    // ---- Clouds (three rows) ----
    const cloudRows = layered ? ['cloudHigh', 'cloudMid', 'cloudLow'] : ['cloudTotal'];
    const rows = (extras.pop ? ['pop', ...cloudRows] : cloudRows).map((k, r) => [k, r]);
    for (const [key, r] of rows) {
      const yy = pP.cloudTop + r * pP.cloudRow;
      for (let k = 0; k < N; k++) {
        const c = H[key][idx[k]];
        if (!c || c < 5) continue;
        g += `<rect class="${key === 'pop' ? 'mg-pop' : 'mg-cloud'}" x="${f1((k - 0.5) * pxh)}" y="${yy}" width="${f1(pxh + 0.3)}" height="${pP.cloudRow - 1}" fill-opacity="${(0.12 + (c / 100) * 0.78).toFixed(2)}"/>`;
      }
    }
    // ---- Precipitation bars (stacked: rain, showers, snow) ----
    const barW = Math.max(1.5, pxh - 2);
    let lastStarX = -99;
    for (let k = 0; k < N; k++) {
      const segs = [['rain', rain[k]], ['showers', showers[k]], ['snow', snowW[k]]].filter((s) => s[1] > 0.0001);
      if (!segs.length) continue;
      // Precipitation is the total for the hour *ending* at this time, so draw it in the slot before.
      const bx = (k - 1) * pxh + 1;
      let base = pP.bottom;
      segs.forEach(([cls, v], si) => {
        const hpx = (v / pD.hi) * (pP.bottom - pP.plotTop);
        const top = base - hpx;
        const isTop = si === segs.length - 1;
        g += isTop
          ? `<path class="mg-bar mg-${cls}" d="${barPath(bx, top, barW, base, 2)}"/>`
          : `<rect class="mg-bar mg-${cls}" x="${f1(bx)}" y="${f1(top)}" width="${f1(barW)}" height="${f1(hpx)}"/>`;
        base = top - (hpx > 2.5 ? 2 : 0); // 2px surface gap between segments
      });
      if (snowW[k] > 0 && bx - lastStarX > 9) {
        g += `<path class="mg-star" d="${starPath(bx + barW / 2, Math.max(pP.plotTop + 4, base - 5), 3.6)}"/>`;
        lastStarX = bx;
      }
    }
  }

  if (pW) {
    // ---- Wind ----
    if (bG?.has) g += bandShapes(bG, yW);
    g += `<path class="mg-line mg-gust" d="${linePath(xs, gust.map((v) => (v == null ? null : yW(v))))}"/>`;
    g += `<path class="mg-line mg-wind" d="${linePath(xs, wind.map((v) => (v == null ? null : yW(v))))}"/>`;
    const arrowEvery = pxh * 3 >= 18 ? 3 : 6;
    for (let k = 0; k < N; k++) {
      const i = idx[k];
      if (localHour(H.time[i], tz) % arrowEvery !== 0 || H.windDir[i] == null) continue;
      const cx = xs[k], cy = pW.arrowTop + 9;
      // Arrow points the way the wind is blowing (direction reported is where it comes from).
      g += `<path class="mg-arrow" transform="translate(${f1(cx)} ${cy}) rotate(${Math.round(H.windDir[i] + 180)})" d="M0 -7L3.5 1H0.9V7H-0.9V1H-3.5Z"/>`;
    }
  }

  if (pB) {
    // ---- Pressure ----
    if (bP?.has) g += bandShapes(bP, yB);
    g += `<path class="mg-line mg-press" d="${linePath(xs, press.map((v) => (v == null ? null : yB(v))))}"/>`;
  }

  if (pH) {
    // ---- Humidity ----
    g += `<path class="mg-line mg-humidity" d="${linePath(xs, hum.map((v) => (v == null ? null : yH(v))))}"/>`;
  }

  if (pU) {
    // ---- UV index: faint category bands, then the line ----
    const bands = [[0, 3, 'good'], [3, 6, 'warning'], [6, 8, 'serious'], [8, 11, 'critical'], [11, uHi, 'extreme']];
    for (const [lo, hi, cls] of bands) {
      if (hi <= lo) continue;
      g += `<rect class="mg-uvband mg-uv-${cls}" x="0" y="${f1(yU(hi))}" width="${W}" height="${f1(yU(lo) - yU(hi))}"/>`;
    }
    g += `<path class="mg-line mg-uv" d="${linePath(xs, uvv.map((v) => (v == null ? null : yU(v))))}"/>`;
  }

  if (pR) {
    // ---- Pressure change (3 h): steady band, zero line, bars up (rising) or down (falling) ----
    const s = toUnit(STEADY_HPA);
    g += `<rect class="mg-steady-band" x="0" y="${f1(yR(s))}" width="${W}" height="${f1(yR(-s) - yR(s))}"/>`;
    g += `<line class="mg-zero" x1="0" x2="${W}" y1="${f1(yR(0))}" y2="${f1(yR(0))}"/>`;
    const bw = Math.max(1.5, pxh - 2);
    for (let k = 0; k < N; k++) {
      const v = ptr[k];
      if (v == null || Math.abs(v) < 1e-9) continue;
      const cls = Math.abs(ptrHpa[k]) < STEADY_HPA ? 'mg-ptr-steady' : v > 0 ? 'mg-ptr-up' : 'mg-ptr-down';
      const x0 = xs[k] - bw / 2;
      const y0 = yR(0);
      const y1 = yR(v);
      // Rounded end away from the zero line, square at the zero line
      const top = Math.min(y0, y1), h = Math.abs(y1 - y0);
      const r = Math.min(2, bw / 2, h);
      const d = v > 0
        ? `M${f1(x0)} ${f1(y0)}V${f1(top + r)}Q${f1(x0)} ${f1(top)} ${f1(x0 + r)} ${f1(top)}H${f1(x0 + bw - r)}Q${f1(x0 + bw)} ${f1(top)} ${f1(x0 + bw)} ${f1(top + r)}V${f1(y0)}Z`
        : `M${f1(x0)} ${f1(y0)}V${f1(y1 - r)}Q${f1(x0)} ${f1(y1)} ${f1(x0 + r)} ${f1(y1)}H${f1(x0 + bw - r)}Q${f1(x0 + bw)} ${f1(y1)} ${f1(x0 + bw)} ${f1(y1 - r)}V${f1(y0)}Z`;
      g += `<path class="mg-bar mg-ptr ${cls}" data-k="${k}" d="${d}"/>`;
    }
  }

  if (pS) {
    // ---- Snow depth: shaded area, and each day's new snow above it ----
    const sLine = linePath(xs, snowD.map((v) => (v == null ? null : yS(v))));
    if (sLine) {
      g += `<path class="mg-snowdepth-fill" d="${sLine}L${f1(xs[xs.length - 1])} ${pS.bottom}L${f1(xs[0])} ${pS.bottom}Z"/>`;
      g += `<path class="mg-line mg-snowdepth" d="${sLine}"/>`;
    }
    for (const d of dayStarts) {
      const v = convSnow(d.snowSum, units);
      if (!(v >= 0.05)) continue;
      const xa = Math.max(0, x(d.date)), xb = Math.min(W, x(d.date + 24 * HOUR));
      if (xb - xa < 30) continue;
      const label = `+${v >= 10 ? Math.round(v) : v.toFixed(1)} ${U.snow}`;
      g += `<text class="mg-newsnow" x="${f1((xa + xb) / 2)}" y="${pS.labelTop + 11}" text-anchor="middle">${label}</text>`;
    }
  }

  if (pF) {
    // ---- Freezing level, with a dashed line at the place's own elevation ----
    if (elev != null) g += `<line class="mg-elev" x1="0" x2="${W}" y1="${f1(yF(elev))}" y2="${f1(yF(elev))}"/>`;
    g += `<path class="mg-line mg-freezelvl" d="${linePath(xs, frz.map((v) => (v == null ? null : yF(v))))}"/>`;
  }

  // Now marker: one segment per panel, so it doesn't run through the panel titles
  if (now >= t0 && now <= end) {
    const xn = x(now);
    for (const p of panels) g += `<line class="mg-now" x1="${f1(xn)}" x2="${f1(xn)}" y1="${bandTop(p)}" y2="${p.bottom}"/>`;
  }

  // Selection (crosshair + markers), positioned by select(); the crosshair is also drawn per panel
  g += `<g class="mg-sel" id="${id}-sel">
    ${panels.map((p) => `<line class="mg-cross" x1="0" x2="0" y1="${bandTop(p)}" y2="${p.bottom}"/>`).join('')}
    <circle class="mg-dot mg-dot-temp" r="4.5"/><circle class="mg-dot mg-dot-wind" r="4.5"/>
    <circle class="mg-dot mg-dot-gust" r="4.5"/><circle class="mg-dot mg-dot-press" r="4.5"/>
    <circle class="mg-dot mg-dot-feels" r="4.5"/><circle class="mg-dot mg-dot-dew" r="4.5"/><circle class="mg-dot mg-dot-hum" r="4.5"/><circle class="mg-dot mg-dot-uv" r="4.5"/>
    <circle class="mg-dot mg-dot-snowd" r="4.5"/><circle class="mg-dot mg-dot-frz" r="4.5"/>
  </g>`;

  // ---- Axis column (labels right-aligned against the plot; the widest one starts at the column's left edge) ----
  const a = [...ticksOf, ...cloudLabels].map((t) => `<text class="mg-tick${t.cls || ''}" x="${axisW - AXIS_GAP}" y="${f1(t.y)}" text-anchor="end">${t.text}</text>`).join('');

  // ---- Titles with legends (HTML, fixed over the scroll area) ----
  const sw = (cls) => `<span class="mg-sw ${cls}" aria-hidden="true"></span>`;
  const tempLegend = [
    extras.feels ? `${sw('sw-line sw-temp')}Temp ${sw('sw-line sw-feels')}Feels like` : '',
    extras.dew ? `${sw('sw-line sw-dew')}Dew point` : '',
    bT?.has ? `${sw('sw-band')}Range of model runs` : '',
  ].filter(Boolean).join(' ');
  const titleHtml = {
    temp: `Temperature (${U.temp})${tempLegend ? (tempKey ? `<span class="mg-key">${tempLegend}</span>` : ` <span class="mg-leg">${tempLegend}</span>`) : ''}`,
    precip: `Precip (${U.precip}/h)<span class="mg-key">${sw('sw-rain')}Rain ${sw('sw-showers')}Showers ${sw('sw-snow')}Snow <span class="mg-star-key" aria-hidden="true">★</span><span class="sr-only">(a star marks hours with snow)</span> ${sw('sw-cloud')}Cloud cover</span>`,
    wind: `Wind (${U.wind}) <span class="mg-leg">${sw('sw-line sw-wind')}Speed ${sw('sw-line sw-gust')}Gusts${bG?.has ? ` ${sw('sw-band')}Gust range` : ''}</span>`,
    pressure: `Pressure (${U.pressure})${bP?.has ? ` <span class="mg-leg">${sw('sw-band')}Range of model runs</span>` : ''}`,
    humidity: 'Humidity (%)',
    uv: 'UV index <span class="mg-leg">Bands: Low 0–2 up to Extreme 11+</span>',
    ptrend: `Pressure change, 3 h (${U.pressure}) <span class="mg-leg">${sw('sw-rise')}Rising ${sw('sw-fall')}Falling</span>`,
    snowdepth: `Snow depth (${U.snow}) <span class="mg-leg">+ new snow each day</span>`,
    freeze: `Freezing level (${U.elevation})${elev != null ? ` <span class="mg-leg">${sw('sw-line sw-elev')}This place ${fmtElevation(model.elevation, units)}</span>` : ''}`,
  };
  // In display order, so screen readers read them top to bottom.
  const titles = panels.map((p) => `<div class="mg-title${p.key === 'precip' || (p.key === 'temp' && tempKey) ? ' mg-title-2' : ''}" style="top:${p.titleTop}px;left:${axisW + 4}px">${titleHtml[p.key]}</div>`).join('');

  root.innerHTML = `
    <div class="mg-readout" id="${id}-readout" aria-live="polite">
      <button class="ro-toggle" type="button" aria-expanded="${detailsOpen}" aria-controls="${id}-ro-grid">
        <span class="ro-time"></span><span class="ro-label">Details</span><span class="ro-chev" aria-hidden="true">${ICON.chevronDown}</span>
      </button>
      <div class="ro-grid" id="${id}-ro-grid"${detailsOpen ? '' : ' hidden'}></div>
    </div>
    <div class="mg" style="height:${totalH}px">
      <svg class="mg-axis" width="${axisW}" height="${totalH}" aria-hidden="true">${a}</svg>
      <div class="mg-scroll hscroll" id="${id}-scroll" tabindex="0" role="img"
        aria-label="Forecast graph for the next ${Math.round(N / 24)} days. Use left and right arrow keys to read values for each hour.">
        <svg class="mg-plot" id="${id}-plot" width="${W}" height="${totalH}">${g}</svg>
      </div>
      ${titles}
      <div class="mg-fade" aria-hidden="true"></div>
    </div>`;

  const scroller = root.querySelector(`#${id}-scroll`);
  const plot = root.querySelector(`#${id}-plot`);
  const sel = root.querySelector(`#${id}-sel`);
  const readout = root.querySelector(`#${id}-readout`);
  const nowK = Math.max(0, Math.min(N - 1, Math.floor((now - t0) / HOUR)));
  let current = nowK;

  function setDot(cls, k, v, yf) {
    const el = sel.querySelector(cls);
    if (v == null) { el.setAttribute('visibility', 'hidden'); return; }
    el.setAttribute('visibility', 'visible');
    el.setAttribute('cx', f1(xs[k]));
    el.setAttribute('cy', f1(yf(v)));
  }

  // At "Now", show the current conditions (the same values as the tiles); other hours are forecast.
  const cur = model.current;
  const pick = (c, h) => (c != null ? c : h);

  function select(k) {
    k = Math.max(0, Math.min(N - 1, k));
    current = k;
    const i = idx[k];
    const c = k === nowK && cur ? cur : null;
    const v = {
      temp: pick(c?.tempC, H.temp[i]), feels: pick(c?.feelsC, H.feels[i]), wind: pick(c?.windKmh, H.wind[i]),
      gust: pick(c?.gustKmh, H.gust[i]), dir: pick(c?.windDir, H.windDir[i]), pressure: pick(c?.pressure, H.pressure[i]),
      humidity: pick(c?.humidity, H.humidity[i]),
    };
    const cx = xs[k];
    for (const line of sel.querySelectorAll('.mg-cross')) {
      line.setAttribute('x1', f1(cx));
      line.setAttribute('x2', f1(cx));
    }
    setDot('.mg-dot-temp', k, pT ? convTemp(v.temp, units) : null, yT);
    setDot('.mg-dot-wind', k, pW ? convWind(v.wind, units) : null, yW);
    setDot('.mg-dot-gust', k, pW ? convWind(v.gust, units) : null, yW);
    setDot('.mg-dot-press', k, pB ? convPressure(v.pressure, units) : null, yB);
    setDot('.mg-dot-feels', k, pT && extras.feels ? convTemp(v.feels, units) : null, yT);
    setDot('.mg-dot-dew', k, pT && extras.dew ? dew[k] : null, yT);
    setDot('.mg-dot-hum', k, pH ? v.humidity : null, yH);
    setDot('.mg-dot-uv', k, pU ? uvv[k] : null, yU);
    setDot('.mg-dot-snowd', k, pS ? snowD[k] : null, yS);
    setDot('.mg-dot-frz', k, pF ? frz[k] : null, yF);

    const t = H.time[i];
    const total = (H.precip[i] ?? 0);
    const snowCm = H.snowfall[i] ?? 0;
    const isNow = k === nowK;
    // Only values for graphs that are switched on, in the same order as the graphs.
    const item = (label, value) => `<span><em>${label}</em>${value}</span>`;
    const dewInTemp = extras.dew && !!pT; // the dew point is read under Temp when it's drawn there, else under Humidity
    const pressureText = (x) => (units.pressure === 'inHg' ? x.toFixed(2) : String(Math.round(x)));
    const groups = {
      temp: () => item('Temp', fmtTemp(v.temp, units))
        + (extras.feels && v.feels != null ? item('Feels like', fmtTemp(v.feels, units)) : '')
        + (dewInTemp && H.dew?.[i] != null ? item('Dew point', fmtTemp(H.dew[i], units)) : '')
        + (bT?.lo[k] != null ? item('Range', `${Math.round(bT.lo[k])}–${Math.round(bT.hi[k])}°`) : ''),
      precip: () => item('Precip', `${fmtPrecip(total, units)}${extras.pop && H.pop[i] != null ? ` · ${H.pop[i]}%` : ''}`)
        + (snowCm > 0 ? item('Snow', fmtSnow(snowCm, units)) : '')
        + item('Cloud', layered ? `L ${H.cloudLow[i] ?? '–'} · M ${H.cloudMid[i] ?? '–'} · H ${H.cloudHigh[i] ?? '–'}%` : `${H.cloudTotal?.[i] ?? '–'}%`),
      wind: () => item('Wind', `${fmtWind(v.wind, units)} ${compass(v.dir)}`) + item('Gusts', fmtWind(v.gust, units))
        + (bG?.lo[k] != null ? item('Gust range', `${Math.round(bG.lo[k])}–${Math.round(bG.hi[k])} ${U.wind}`) : ''),
      pressure: () => item('Pressure', fmtPressure(v.pressure, units))
        + (bP?.lo[k] != null ? item('Range', `${pressureText(bP.lo[k])}–${pressureText(bP.hi[k])} ${U.pressure}`) : ''),
      humidity: () => (v.humidity != null ? item('Humidity', `${Math.round(v.humidity)}%`) : '')
        + (!dewInTemp && H.dew[i] != null ? item('Dew point', fmtTemp(H.dew[i], units)) : ''),
      uv: () => (H.uv[i] != null ? item('UV', `${Math.round(H.uv[i])} · ${uvCategory(H.uv[i])}`) : ''),
      snowdepth: () => (H.snowDepth?.[i] != null ? item('Snow depth', fmtSnow(H.snowDepth[i], units)) : ''),
      freeze: () => (H.freezeLevel?.[i] != null ? item('Freezing level', fmtElevation(H.freezeLevel[i], units)) : ''),
      ptrend: () => (ptr[k] != null ? item('Pressure 3 h', `${fmtDelta(ptr[k])} ${U.pressure} · ${ptrLabel(ptrHpa[k])}`) : ''),
    };
    readout.querySelector('.ro-time').innerHTML = `<strong>${isNow ? 'Now' : `${fmtWeekday(t, tz)} ${fmtHour(t, tz)}`}</strong>`;
    readout.querySelector('.ro-grid').innerHTML = panels.map((p) => groups[p.key]()).join('');
  }

  // The hour's values open and close with the row above them.
  const toggle = readout.querySelector('.ro-toggle');
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    readout.querySelector('.ro-grid').hidden = !open;
    onDetails?.(open);
  });

  function kFromEvent(e) {
    const rect = plot.getBoundingClientRect();
    return Math.round((e.clientX - rect.left) / pxh);
  }
  let down = null;
  plot.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  plot.addEventListener('pointerup', (e) => {
    if (down && Math.abs(e.clientX - down.x) < 8 && Math.abs(e.clientY - down.y) < 8) select(kFromEvent(e));
    down = null;
  });
  plot.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') select(kFromEvent(e)); });
  scroller.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      select(current + (e.key === 'ArrowRight' ? 1 : -1));
      const cx = xs[current];
      if (cx < scroller.scrollLeft + 20 || cx > scroller.scrollLeft + scroller.clientWidth - 20) {
        scroller.scrollLeft = cx - scroller.clientWidth / 2;
      }
    }
  });

  const headers = [...plot.querySelectorAll('.mg-dayhdr')].map((el) => ({
    el, x0: Number(el.dataset.x0), x1: Number(el.dataset.x1), w: el.getBBox().width,
  }));
  function placeHeaders() {
    const left = scroller.scrollLeft + 6;
    for (const h of headers) {
      const max = h.x1 - h.w - 6;
      const pos = max < h.x0 + 6 ? h.x0 + 6 : Math.min(Math.max(left, h.x0 + 6), max);
      h.el.setAttribute('transform', `translate(${f1(pos)} 0)`);
    }
  }
  // Fade the right edge while there's more graph to scroll to.
  const fade = root.querySelector('.mg-fade');
  const updateFade = () => { fade.hidden = scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 2; };
  scroller.addEventListener('scroll', () => { placeHeaders(); updateFade(); }, { passive: true });

  select(nowK);
  // Start with "now" near the left edge, a few hours of history visible.
  scroller.scrollLeft = Math.max(0, xs[nowK] - visibleW * 0.12);
  placeHeaders();
  updateFade();

  return {
    select,
    get selected() { return current; },
    get pxPerHour() { return pxh; },
    hours: N,
    fit: L.fit, // plot-height scale (1 unless fitted to a full-screen height)
    /** The confidence band at hour k, in display units: { lo, line, hi }; null when it isn't drawn there. `which`: 'temp', 'pressure' or 'gusts'. */
    bandAt: (k, which = 'temp') => {
      const b = { temp: bT, pressure: bP, gusts: bG }[which];
      const line = { temp, pressure: press, gusts: gust }[which];
      return b && b.lo[k] != null ? { lo: b.lo[k], line: line[k], hi: b.hi[k] } : null;
    },
    hasBand: !!bT?.has,
    bands: { temp: !!bT?.has, pressure: !!bP?.has, gusts: !!bG?.has },
    destroy() { root.innerHTML = ''; },
  };
}

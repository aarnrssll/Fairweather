// End-to-end smoke test. Serves the app locally, emulates an iPhone, and replays recorded
// API responses from tests/fixtures (no network needed).
//   node tests/smoke.mjs            run all checks
//   SHOTS=dir node tests/smoke.mjs  also save screenshots to dir

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, mkdtempSync, cpSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(ROOT, 'tests', 'fixtures');
const PORT = 8765;
const BASE = `http://localhost:${PORT}/`;
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const fx = (name) => JSON.parse(readFileSync(path.join(FIX, name), 'utf8'));
const omUS = fx('om-forecast-us.json');
const NOW = (omUS.current.time + 10 * 60) * 1000; // a few minutes after the US recording

const GEORGETOWN = { name: 'Georgetown', admin1: 'Colorado', country: 'United States', countryCode: 'US', lat: 39.7061, lon: -105.6975, elevation: 2597 };
const LONDON = { name: 'London', admin1: 'England', country: 'United Kingdom', countryCode: 'GB', lat: 51.5074, lon: -0.1278, elevation: 25 };

const ALERT = {
  features: [{
    properties: {
      id: 'test-alert', event: 'Winter Storm Warning', headline: 'Winter Storm Warning issued for the Front Range mountains',
      severity: 'Severe', description: 'Heavy snow expected. Total snow accumulations of 8 to 14 inches.',
      instruction: 'If you must travel, keep an extra flashlight, food, and water in your vehicle.',
      ends: new Date(NOW + 30 * 3600e3).toISOString(), senderName: 'NWS Boulder CO',
    },
  }],
};

let failures = 0;
let passes = 0;
function check(cond, msg) {
  if (cond) { passes++; console.log(`  ✓ ${msg}`); } else { failures++; console.log(`  ✗ ${msg}`); }
}

// ---------- Network replay ----------
async function routes(context, opt = {}) {
  const json = (route, body, status = 200) => route.fulfill({
    status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body),
  });
  const gate = (route) => {
    if (opt.offline?.value) { route.abort('internetdisconnected'); return true; }
    return false;
  };
  await context.route(/api\.open-meteo\.com\/v1\/forecast/, (route) => {
    if (gate(route)) return;
    const u = new URL(route.request().url());
    if (opt.seenDays && u.searchParams.get('hourly')) opt.seenDays.push(Number(u.searchParams.get('forecast_days')));
    // Open-Meteo trouble: down (no answer), failing once then fine, or answering with garbage
    if (opt.omDown?.value === 429) return json(route, { error: true, reason: 'Too many requests' }, 429);
    if (opt.omDown?.value) return route.abort(opt.omDown.value === 'timeout' ? 'timedout' : 'failed');
    if (opt.omStall?.remaining > 0 && u.searchParams.get('hourly')) { opt.omStall.remaining--; return; } // never answers: the app times out
    if (opt.omFlaky?.remaining > 0 && u.searchParams.get('hourly')) { opt.omFlaky.remaining--; return route.abort('failed'); }
    if (opt.omBad && u.searchParams.get('hourly')) return json(route, {});
    const lats = u.searchParams.get('latitude').split(',').map(Number);
    if (!u.searchParams.get('hourly')) {
      // favorites list: current conditions for several places
      const arr = lats.map((lat) => ({ current: (lat > 45 ? fx('om-forecast-uk.json') : omUS).current }));
      return json(route, lats.length === 1 ? arr[0] : arr);
    }
    if (opt.rainSoon && lats[0] < 45) {
      // Dry now, then rain from about 30 minutes ahead (each 15-minute value covers the 15 minutes before it)
      const f = JSON.parse(JSON.stringify(omUS));
      const q = f.minutely_15;
      const wet = q.time.map((t) => (t - 900) * 1000 >= NOW + 30 * 60 * 1000);
      q.precipitation = wet.map((w) => (w ? 0.8 : 0));
      q.rain = wet.map((w) => (w ? 0.8 : 0));
      q.snowfall = wet.map(() => 0);
      return json(route, f);
    }
    return json(route, lats[0] > 45 ? fx('om-forecast-uk.json') : omUS);
  });
  await context.route(/air-quality-api\.open-meteo\.com/, (route) => {
    if (gate(route)) return;
    const lat = Number(new URL(route.request().url()).searchParams.get('latitude'));
    return json(route, fx(lat > 45 ? 'om-air-uk.json' : 'om-air-us.json'));
  });
  // Ensemble (the confidence band): 31 runs spread around the recorded forecast, wider the further ahead.
  // opt.ensSeen collects each request's parameters; opt.ens = 429 | 'network' makes it fail; opt.ensDelay(lat) slows it.
  await context.route(/ensemble-api\.open-meteo\.com/, async (route) => {
    if (gate(route)) return;
    const u = new URL(route.request().url());
    opt.ensSeen?.push({ ...Object.fromEntries(u.searchParams), at: Date.now() });
    const lat = Number(u.searchParams.get('latitude'));
    if (opt.ensDelay) await new Promise((r) => setTimeout(r, opt.ensDelay(lat)));
    if (opt.ens === 429) return json(route, { error: true, reason: 'Too many requests' }, 429);
    if (opt.ens === 'network') return route.abort('failed');
    const f = lat > 45 ? fx('om-forecast-uk.json') : omUS;
    const scale = lat > 45 ? 3 : 1; // London's runs spread three times as wide, so tests can tell the places apart
    const hourly = { time: f.hourly.time };
    // How the runs spread, by variable, as a function of lead time in hours (temperature °C, pressure hPa, gusts km/h)
    const spreadOf = { temperature_2m: (lead) => 0.3 + 0.05 * lead, pressure_msl: (lead) => 0.2 + 0.03 * lead, wind_gusts_10m: (lead) => 1 + 0.1 * lead };
    for (const name of (u.searchParams.get('hourly') || '').split(',')) {
      if (!spreadOf[name] || !f.hourly[name]) continue;
      for (let m = 0; m <= 30; m++) {
        const z = ((m - 15) / 15) * 1.6;
        hourly[m === 0 ? name : `${name}_member${String(m).padStart(2, '0')}`] = f.hourly.time.map((t, i) => {
          const lead = Math.max(0, (t * 1000 - NOW) / 3600e3);
          const v = f.hourly[name][i] + z * scale * spreadOf[name](lead);
          return Math.round((name === 'wind_gusts_10m' ? Math.max(0, v) : v) * 10) / 10;
        });
      }
    }
    return json(route, { latitude: lat, longitude: 0, elevation: 0, utc_offset_seconds: f.utc_offset_seconds, timezone: f.timezone, hourly });
  });
  await context.route(/geocoding-api\.open-meteo\.com/, (route) => gate(route) || json(route, fx('geo-georgetown.json')));
  await context.route(/api\.bigdatacloud\.net/, (route) => gate(route) || json(route, fx('bdc-london.json')));
  // Radar: frame lists from fixtures, every map/radar tile is a transparent pixel.
  const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const png = (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: PIXEL });
  await context.route(/tile\.openstreetmap\.org|tilecache\.rainviewer\.com/, (route) => gate(route) || png(route));
  await context.route(/opengeo\.ncep\.noaa\.gov/, (route) => {
    if (gate(route)) return;
    if (/GetCapabilities/i.test(route.request().url())) {
      return route.fulfill({ status: 200, contentType: 'text/xml', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(path.join(FIX, 'noaa-radar-capabilities.xml'), 'utf8') });
    }
    return png(route);
  });
  await context.route(/api\.rainviewer\.com/, (route) => gate(route) || json(route, fx('rainviewer-maps.json')));
  await context.route(/api\.weather\.gov/, (route) => {
    if (gate(route)) return;
    if (opt.nwsOut?.value) return route.abort('failed'); // NWS gone too: not even a backup forecast
    if (opt.nwsDown) return json(route, { title: 'Unexpected Problem' }, 500);
    const u = new URL(route.request().url());
    const p = u.pathname;
    if (opt.probeDown?.value && p === '/points/38.9,-77.0') return route.abort('failed'); // the connection log's "is the internet up?" check
    if (p.startsWith('/points/')) {
      const lat = Number(p.split('/')[2].split(',')[0]);
      return lat > 45 ? json(route, { title: 'Data Unavailable For Requested Point' }, 404) : json(route, fx('nws-points.json'));
    }
    if (p.endsWith('/forecast')) return json(route, fx('nws-forecast.json'));
    if (/^\/gridpoints\/[^/]+\/[^/]+$/.test(p)) return json(route, shiftedGrid());
    if (p.endsWith('/stations')) {
      const st = fx('nws-stations.json');
      if (opt.nearStation) st.features[0].geometry.coordinates = [-105.70, 39.72];
      return json(route, st);
    }
    if (p.endsWith('/observations/latest')) {
      const o = fx('nws-observation.json');
      o.properties.timestamp = new Date(NOW - 20 * 60e3).toISOString();
      return json(route, o);
    }
    if (p.startsWith('/alerts/active')) return json(route, opt.alert ? ALERT : { features: [] });
    return json(route, { title: 'not mocked' }, 404);
  });
}

/** The NWS gridpoint fixture with its times moved to start at the test clock's UTC midnight. */
function shiftedGrid() {
  const g = fx('nws-gridpoint.json');
  const first = Date.parse(g.properties.temperature.values[0].validTime.split('/')[0]);
  const target = Math.floor(NOW / 86400000) * 86400000;
  const delta = target - first;
  for (const series of Object.values(g.properties)) {
    for (const v of series?.values || []) {
      const [start, dur] = v.validTime.split('/');
      v.validTime = `${new Date(Date.parse(start) + delta).toISOString().replace('.000Z', '+00:00')}/${dur}`;
    }
  }
  return g;
}

async function newPage(browser, { seed, geo, colorScheme = 'light', sw = false, device, viewport, ...opt } = {}) {
  const context = await browser.newContext({
    ...(device ? devices[device] : devices['iPhone 13']),
    ...(viewport ? { viewport } : {}),
    colorScheme,
    serviceWorkers: sw ? 'allow' : 'block',
  });
  await context.clock.install({ time: NOW });
  await routes(context, opt);
  // Geolocation: 'ok' returns Georgetown, 'denied' fails like a user who said no.
  await context.addInitScript(({ geo, lat, lon }) => {
    if (!geo) return;
    const fake = {
      getCurrentPosition(ok, err) {
        setTimeout(() => {
          if (geo === 'denied') err({ code: 1, message: 'User denied Geolocation' });
          else ok({ coords: { latitude: lat, longitude: lon, altitude: null, accuracy: 30 }, timestamp: Date.now() });
        }, 20);
      },
      watchPosition() { return 0; }, clearWatch() {},
    };
    Object.defineProperty(navigator, 'geolocation', { value: fake, configurable: true });
  }, { geo, lat: GEORGETOWN.lat, lon: GEORGETOWN.lon });
  if (seed) {
    await context.addInitScript((s) => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      for (const [k, v] of Object.entries(s)) localStorage.setItem(k, JSON.stringify(v));
    }, seed);
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    // Mocked 404/500 responses make the browser log "Failed to load resource"; that's expected.
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  return { context, page, errors };
}

const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };
const text = (page, sel) => page.locator(sel).first().innerText();
const loaded = (page) => page.waitForSelector('.now-temp', { timeout: 10000 });
/** Open the graph's details (the hour's values) if they're closed; the choice is remembered, so it stays open. */
const openDetails = async (page) => {
  await page.evaluate(() => { const b = document.querySelector('#graph .ro-toggle'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); });
};
/**
 * Wait until the status line contains `part`. The app briefly shows "Updating…" while it tries to
 * refresh, so reading the status right after a reload or a switch can catch that instead.
 */
const statusSays = (page, part) => page.waitForFunction(
  (p) => document.querySelector('#status .status')?.textContent.includes(p), part, { timeout: 10000 },
).then(() => true, () => false);
/** Open Settings, read the About section, close Settings again. */
async function about(page) {
  await page.click('#settings-btn');
  await page.waitForSelector('#settings.is-open');
  const t = await page.locator('#about').innerText();
  await page.click('#settings-done');
  await page.waitForSelector('#settings', { state: 'hidden' });
  return t;
}

async function main() {
  const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 700));
  const browser = await chromium.launch();
  try {
    // 0. Every app script is in the service worker's offline list (so new files aren't forgotten)
    console.log('Offline file list');
    {
      const sw = readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
      const scripts = ['js', 'js/sections', 'js/sources'].flatMap((d) => readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.js')).map((f) => `./${d}/${f}`));
      const missing = scripts.filter((f) => !sw.includes(`'${f}'`));
      check(missing.length === 0, `service worker lists every app script${missing.length ? ` (missing: ${missing.join(', ')})` : ` (${scripts.length} files)`}`);
      check(/keys\.filter\(\(k\) => k\.startsWith\('wx-'\) && k !== VERSION\)/.test(sw), 'service worker deletes only its own old caches (other apps share aarnrssll.github.io)');
    }

    // 1. US place: NWS + Open-Meteo, alert, nearby fresh station
    console.log('US place (NWS + Open-Meteo)');
    {
      const seenDays = [];
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, alert: true, nearStation: true, seenDays });
      await page.goto(BASE);
      await loaded(page);
      await page.waitForFunction(() => window.__wx.state.model?.nwsStatus === 'ok');
      check((await text(page, '.loc-name')) === 'Georgetown, CO', 'header shows "Georgetown, CO"');
      check((await text(page, '.alert')).includes('Winter Storm Warning'), 'alert banner shown');
      await page.click('.alert');
      check((await text(page, '#alert-dialog')).includes('What to do'), 'alert details open with instructions');
      await page.click('#alert-dialog .dlg-close');
      const ab = await about(page);
      check(ab.includes('Observed at Granby') && ab.includes('Current conditions · Georgetown, CO'), 'About says current conditions come from the NWS station');
      const stationId = fx('nws-stations.json').features[0].properties.stationIdentifier;
      const src = await text(page, '.now-source');
      check(new RegExp(`^Station ${stationId}, (just now|\\d+ min ago)$`).test(src), `the main screen says where "now" comes from (${src})`);
      // Sheets must cover the radar map (its layers use z-index up to 1000)
      await page.locator('.radar-card').scrollIntoViewIfNeeded();
      await page.click('#settings-btn');
      await page.waitForTimeout(300);
      const covered = await page.evaluate(() => {
        const r = document.querySelector('.radar-map').getBoundingClientRect();
        const el = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + r.height / 2, innerHeight - 20));
        return !!el?.closest('#settings');
      });
      check(covered, 'Settings sheet covers the radar map');
      await page.click('#settings-done');
      await page.waitForSelector('#settings', { state: 'hidden' });
      const obsText = fx('nws-observation.json').properties.textDescription;
      check((await text(page, '.now-text')) === obsText, `condition text from NWS observation (${obsText})`);
      check(await page.locator('.mg-title').count() === 4, 'graph has 4 panels');
      check((await text(page, '.graph-card')).includes('Pressure (inHg)'), 'pressure panel in inHg');
      for (const cls of ['mg-rain', 'mg-showers', 'mg-snow', 'mg-star', 'mg-cloud', 'mg-arrow', 'mg-press', 'mg-temp-fill', 'mg-day', 'mg-now']) {
        check(await page.locator(`.mg-plot .${cls}`).count() > 0, `graph draws .${cls}`);
      }
      check(await page.locator('.mg-plot .wx-icon, .mg-plot g[transform*="scale"]').count() > 10, 'graph draws weather icons');
      const scroll = await page.evaluate(() => {
        const s = document.querySelector('.mg-scroll');
        const before = s.scrollLeft;
        s.scrollLeft = before + 300;
        return { wide: s.scrollWidth > s.clientWidth * 2, moved: s.scrollLeft > before };
      });
      check(scroll.wide && scroll.moved, 'graph scrolls sideways');
      // Tap 30 hours into the window and compare the readout with the data
      const exp = await page.evaluate(() => {
        const { state } = window.__wx;
        const g = state.graph;
        const m = state.model;
        const start = m.daily[m.todayIdx].date;
        const i0 = m.hourly.time.findIndex((t) => t >= start);
        const plot = document.querySelector('.mg-plot').getBoundingClientRect();
        const scr = document.querySelector('.mg-scroll');
        scr.scrollLeft = g.pxPerHour * 30 - 100;
        return { i: i0 + 30, xOff: g.pxPerHour * 30, tempC: m.hourly.temp[i0 + 30], pressure: m.hourly.pressure[i0 + 30] };
      });
      await page.locator('.graph-card').scrollIntoViewIfNeeded();
      await page.evaluate((x) => { document.querySelector('.mg-scroll').scrollLeft = x - 100; }, exp.xOff);
      const box = await page.locator('.mg-plot').boundingBox();
      await page.mouse.click(box.x + exp.xOff, box.y + 120);
      await page.waitForTimeout(100);
      await openDetails(page);
      const ro = await text(page, '.mg-readout');
      const expTemp = `${Math.round(exp.tempC * 9 / 5 + 32)}°`;
      const expP = `${(exp.pressure * 0.0295299830714).toFixed(2)} inHg`;
      check(ro.includes(expTemp) && ro.includes(expP), `tapping the graph shows that hour's values (${expTemp}, ${expP})${ro.includes(expTemp) && ro.includes(expP) ? '' : ` — got: ${ro.replace(/\s+/g, ' ')}`}`);
      await page.click('.day-row >> nth=0');
      check((await text(page, '.day-details >> nth=0')).includes('National Weather Service'), 'day details use NWS forecast text');
      // ---- Moon ----
      check(await page.locator('[data-tile="moon"]').count() === 0, 'there is no Moon tile');
      check(await page.locator('.day-moonicon').count() === 7, '7-day list shows a moon for each day');
      const dayMoons = await page.$$eval('.day-moonicon svg', (els) => els.map((e) => e.getAttribute('aria-label')));
      check(dayMoons.every((l) => /^Moon: (Waxing|Waning|Full|New|First|Last)[a-z ]*, \d+% lit$/.test(l)) && !dayMoons.join(' ').match(/↑|rise|set/i),
        `each day's moon has its phase and % lit, without rise/set times (${dayMoons[0]} … ${dayMoons[6]})`);
      check(!(await text(page, '.day-details >> nth=0')).includes('Moon') && await page.locator('.day-details .moon-icon').count() === 0, 'expanded day details have no moon line');
      const dayPhases = await page.$$eval('.day-moonicon .moon', (els) => els.map((e) => Number(e.dataset.phase)));
      const fixturePhases = omUS.daily.moon_phase.slice(1, 8);
      check(dayPhases.every((p, k) => Math.abs(p - fixturePhases[k]) < 0.005), `day moons match Open-Meteo's phases (${dayPhases.map((p) => p.toFixed(2)).join(', ')})`);
      const nightMoons = await page.$$eval('#graph .mg-plot .moon', (els) => els.map((e) => Number(e.dataset.phase)));
      // Each night's phase is within a day's worth of motion (≈0.034) of the recorded daily phases, and moves forward
      // (wrapping from new moon, 1 → 0).
      const nearDaily = (p) => omUS.daily.moon_phase.some((d) => Math.min(Math.abs(p - d), 1 - Math.abs(p - d)) < 0.06);
      check(nightMoons.length > 0 && nightMoons.every(nearDaily) && nightMoons.every((p, k) => k === 0 || p >= nightMoons[k - 1] - 0.001 || (nightMoons[k - 1] > 0.9 && p < 0.1)),
        `night icons on the graph use the actual phase (${nightMoons.length} moons, ${nightMoons[0]?.toFixed(2)} → ${nightMoons.at(-1)?.toFixed(2)})`);
      const flip = await page.evaluate(async () => {
        const { moonIcon } = await import('./js/icons.js');
        const sweep = (svg) => svg.match(/A10 10 0 0 (\d)/)[1];
        return { north: sweep(moonIcon({ phase: 0.3, south: false })), south: sweep(moonIcon({ phase: 0.3, south: true })) };
      });
      check(flip.north === '1' && flip.south === '0', 'the lit side flips for the southern hemisphere');
      check(ab.includes('Open-Meteo.com') && ab.includes('CC BY 4.0') && ab.includes('National Weather Service') && ab.includes('RainViewer') && ab.includes('OpenStreetMap'), 'About credits all data sources');
      check(ab.includes('Aaron Russell') && ab.includes('MIT License') && ab.includes('Barlow') && (await page.locator('#about-license a').getAttribute('href')).endsWith('/blob/main/LICENSE'), 'About names the license and the font credit');
      check(/Fairweather\s+App version \S+/.test(ab) && !ab.includes('Forecasts from the National Weather Service'), 'About shows the app name and version, without the old data sources line');
      check(!(await text(page, '.foot')).includes('App version') && !(await text(page, '.foot')).includes('Weather data by'), 'version and credits are no longer in the footer');
      const support = await page.evaluate(() => {
        const a = document.querySelector('.foot .support-link');
        return a && { text: a.textContent.trim(), href: a.href, target: a.target, last: document.querySelector('#content').lastElementChild.contains(a) };
      });
      check(support?.text === 'Support Fairweather' && support.href === 'https://ko-fi.com/H0F32BLQ93' && support.target === '_blank' && support.last,
        'a "Support Fairweather" link to Ko-fi sits at the bottom of the main screen');
      check(!(await page.locator('#content').innerText()).includes('Next 48 hours') && await page.locator('.hourly').count() === 0, 'no "Next 48 hours" card');
      await shot(page, 'us-light');
      // Radar (NOAA for the lower 48)
      await page.waitForFunction(() => !document.querySelector('.radar-play')?.disabled);
      check((await text(page, '.leaflet-control-attribution')).includes('NOAA/NWS'), 'radar uses NOAA/NWS for a US place, with credit');
      check(await page.locator('.radar-scale-noaa').count() === 1, 'radar legend matches NOAA colors');
      const r0 = await page.evaluate(() => ({ max: Number(document.querySelector('.radar-slider').max), label: document.querySelector('.radar-time').textContent }));
      check(r0.max >= 10 && r0.label.includes('latest'), `radar has ${r0.max + 1} frames and starts on the latest`);
      await page.locator('.radar-card').scrollIntoViewIfNeeded();
      await page.click('.radar-play');
      await page.waitForTimeout(1300);
      const r1 = await text(page, '.radar-time');
      check(r1 !== r0.label, `radar loop plays (${r0.label} → ${r1})`);
      await page.click('.radar-play');
      await page.locator('.radar-slider').fill('3');
      check(!(await text(page, '.radar-time')).includes('latest'), 'radar slider picks an earlier frame');
      await page.click('.radar-expand');
      check(await page.locator('.radar.is-full').count() === 1 && await page.evaluate(() => document.body.classList.contains('radar-full')), 'radar opens full screen');
      const placeBefore = await text(page, '.loc-name');
      await page.evaluate(() => {
        const el = document.querySelector('.radar-map');
        const mk = (x) => new Touch({ identifier: 3, target: el, clientX: x, clientY: 300 });
        el.dispatchEvent(new TouchEvent('touchstart', { touches: [mk(300)], bubbles: true }));
        el.dispatchEvent(new TouchEvent('touchmove', { touches: [mk(100)], bubbles: true }));
        el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [mk(100)], bubbles: true }));
      });
      await page.waitForTimeout(150);
      check((await text(page, '.loc-name')) === placeBefore, 'dragging the full-screen map doesn’t switch places');
      await shot(page, 'radar-full');
      await page.keyboard.press('Escape');
      check(await page.locator('.radar.is-full').count() === 0, 'Escape closes full-screen radar');
      // Memory on iPhone: never more than two radar layers, and zooming pauses the loop
      await page.click('.radar-play');
      await page.waitForTimeout(1600);
      const during = await page.evaluate(() => window.__wx.state.radar.radarLayerCount);
      check(during <= 2, `while the loop plays, at most 2 radar layers are on the map (${during})`);
      const zoomed = await page.evaluate(async () => {
        const r = window.__wx.state.radar;
        for (const z of [8, 9, 10, 9, 8, 7]) { r.map.setZoom(z, { animate: false }); await new Promise((res) => setTimeout(res, 60)); }
        await new Promise((res) => setTimeout(res, 400));
        return {
          playing: r.playing, layers: r.radarLayerCount,
          imgs: document.querySelectorAll('.leaflet-radar-pane img').length, maxZoom: r.map.getMaxZoom(),
        };
      });
      check(!zoomed.playing && zoomed.layers === 1 && zoomed.imgs < 40,
        `rapid zooming pauses the loop and keeps one radar layer (${zoomed.layers} layer, ${zoomed.imgs} images)`);
      check(zoomed.maxZoom === 10, `radar zoom is capped at 10 (${zoomed.maxZoom})`);
      await page.evaluate(() => { window.__radarNode = document.querySelector('.radar'); });
      // ---- Settings: units per measurement ----
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      check(await page.locator('#units-list .setting-row').count() === 4, 'Settings lists 4 unit choices');
      check(await page.locator('[data-preset="us"].is-on').count() === 1, 'US preset is selected by default');
      await page.click('[data-unit="temp"][data-value="C"]');
      const expC = await page.evaluate(() => `${Math.round(window.__wx.state.view.current.tempC)}°`);
      check((await text(page, '.now-temp')) === expC, `temperature switches to °C on its own (${expC})`);
      check((await text(page, '.graph-card')).includes('Temperature (°C)') && (await text(page, '.graph-card')).includes('Pressure (inHg)'), 'other units stay as they were (pressure still inHg)');
      check(await page.locator('[data-preset].is-on').count() === 0, 'no preset highlighted for a mixed choice');
      await page.click('[data-unit="wind"][data-value="ms"]');
      check((await text(page, '[data-tile="wind"]')).includes('m/s') && (await text(page, '.graph-card')).includes('Wind (m/s)'), 'wind can be shown in m/s');
      await page.click('[data-unit="wind"][data-value="kn"]');
      check((await text(page, '[data-tile="wind"]')).includes('kn'), 'wind can be shown in knots');
      await page.click('[data-preset="metric"]');
      check((await text(page, '.graph-card')).includes('Pressure (hPa)') && (await text(page, '.graph-card')).includes('Wind (km/h)'), 'Metric preset switches every unit');
      await openDetails(page);
      check((await text(page, '.mg-readout')).includes('hPa'), 'graph readout follows units');
      check(await page.evaluate(() => document.querySelector('.radar') === window.__radarNode), 'radar map is kept (not reloaded) when switching units');
      check(await page.locator('[data-preset="metric"][aria-pressed="true"]').count() === 1, 'Metric preset shows as selected');

      // ---- Settings: main-screen sections ----
      const sectionOrder = () => page.$$eval('#content [data-section]', (els) => els.map((e) => e.dataset.section).join(','));
      check((await sectionOrder()) === 'daily,graph,radar', 'default section order: 7-day, graph, radar');
      await page.click('#sections-list [data-id="radar"][data-move="-1"]');
      await page.click('#sections-list [data-id="radar"][data-move="-1"]');
      check((await sectionOrder()) === 'radar,daily,graph', `sections can be reordered (${await sectionOrder()})`);
      await page.click('#sections-list label:has(input[data-id="radar"])');
      check((await sectionOrder()) === 'daily,graph' && await page.locator('.radar').count() === 0, 'a section can be hidden (radar removed)');
      // ---- Settings: condition tiles ----
      const tileOrder = () => page.$$eval('#content [data-tile]', (els) => els.map((e) => e.dataset.tile).join(','));
      check((await tileOrder()) === 'wind,humidity,pressure,aqi,uv,sun', 'default tile order');
      await page.click('#tiles-list label:has(input[data-id="humidity"])');
      for (let k = 0; k < 5; k++) await page.click('#tiles-list [data-id="sun"][data-move="-1"]').catch(() => {});
      check((await tileOrder()) === 'sun,wind,pressure,aqi,uv', `tiles can be hidden and reordered (${await tileOrder()})`);
      // ---- Settings: forecast graph order, visibility and time period ----
      const graphTitles = () => page.$$eval('#graph .mg-title', (els) => els.map((e) => e.firstChild.textContent.split(' (')[0].trim()).join(','));
      check((await graphTitles()) === 'Temperature,Precip,Wind,Pressure', 'default graph order');
      for (let k = 0; k < 3; k++) await page.click('#graphs-list [data-id="pressure"][data-move="-1"]');
      await page.click('#graphs-list label:has(input[data-id="wind"])');
      check((await graphTitles()) === 'Pressure,Temperature,Precip' && await page.locator('#graph .mg-wind').count() === 0,
        `graphs can be reordered and hidden (${await graphTitles()})`);
      const roLabels = () => page.$$eval('#graph .mg-readout .ro-grid em', (els) => els.map((e) => e.textContent));
      const roValue = (label) => page.$$eval('#graph .mg-readout .ro-grid span', (els, l) => els.find((e) => e.querySelector('em')?.textContent === l)?.textContent.slice(l.length) ?? null, label);
      const labels1 = await roLabels();
      check(!labels1.includes('Wind') && !labels1.includes('Gusts') && labels1.slice(0, 3).join(',') === 'Pressure,Temp,Precip',
        `readout leaves out hidden graphs and follows graph order (${labels1.join(', ')})`);
      check(!(await roValue('Precip')).includes('%') && !labels1.includes('Feels like') && !labels1.includes('Humidity') && !labels1.includes('UV'),
        'readout leaves out rain chance, feels like, humidity and UV while they are off');
      const graphInfo = () => page.evaluate(() => {
        const sc = document.querySelector('#graph .mg-scroll');
        return { hours: window.__wx.state.graph.hours, fits: sc.scrollWidth <= sc.clientWidth + 2 };
      });
      check((await graphInfo()).hours === 168, 'graph shows 7 days by default');
      // The time period is a slider from 1 to 10 days; the graph changes when it's let go
      const setDays = (d) => page.locator('#graph-days').fill(String(d));
      const sl = await page.evaluate(() => { const e = document.querySelector('#graph-days'); return { type: e.type, min: e.min, max: e.max, step: e.step, value: e.value, label: document.querySelector('#graph-days-value').textContent, text: e.getAttribute('aria-valuetext') }; });
      check(sl.type === 'range' && sl.min === '1' && sl.max === '10' && sl.step === '1' && sl.value === '7' && sl.label === '7 days' && sl.text === '7 days',
        `the time period is a slider from 1 to 10 days, set to 7 days (${JSON.stringify(sl)})`);
      const dragged = await page.evaluate(() => {
        const e = document.querySelector('#graph-days');
        e.value = '4'; e.dispatchEvent(new Event('input', { bubbles: true })); // dragging: the label follows, the graph waits
        return { label: document.querySelector('#graph-days-value').textContent, hours: window.__wx.state.graph.hours };
      });
      check(dragged.label === '4 days' && dragged.hours === 168, `while dragging, the label follows the thumb ("${dragged.label}") and the graph waits (${dragged.hours} h)`);
      await page.evaluate(() => document.querySelector('#graph-days').dispatchEvent(new Event('change', { bubbles: true })));
      check((await graphInfo()).hours === 96, 'letting go applies it: 4 days = 96 hours');
      await setDays(2);
      const g2 = await graphInfo();
      check(g2.hours === 48 && g2.fits, `2-day period: 48 hours that fit on one screen (${g2.hours} h)`);
      await setDays(1);
      check((await graphInfo()).hours === 24 && (await text(page, '#graph-days-value')) === '1 day', '1-day period: 24 hours, labelled "1 day"');
      seenDays.length = 0;
      await setDays(10);
      await page.waitForFunction(() => !window.__wx.state.loading);
      check(seenDays.includes(10) && Math.max(...seenDays) === 10, `the longest period, 10 days, fetches 10 days of forecast and no more (requested ${seenDays.join(', ') || 'nothing'})`);
      // The recorded test forecast holds 7 days whatever is asked, so the graph is as long as the data, up to 240 hours.
      const haveHours = () => page.evaluate(() => { const v = window.__wx.state.view, start = v.daily[v.todayIdx].date; return v.hourly.time.filter((t) => t >= start).length; });
      const ten = await graphInfo();
      check(ten.hours === Math.min(240, await haveHours()) && (await text(page, '#graph-days-value')) === '10 days', `10 days is labelled "10 days" and shows as much as the data holds, up to 240 hours (${ten.hours} h)`);
      await setDays(3);
      for (const id of ['pressure', 'temp', 'precip']) await page.click(`#graphs-list label:has(input[data-id="${id}"])`);
      check((await text(page, '#graph')).includes('All graphs are turned off'), 'turning off every graph explains how to get them back');
      for (const id of ['pressure', 'temp', 'precip']) await page.click(`#graphs-list label:has(input[data-id="${id}"])`);
      // New graphs (off by default) and extras
      check(!(await graphTitles()).includes('Humidity') && !(await graphTitles()).includes('UV'), 'humidity and UV graphs start switched off');
      await page.click('#graphs-list label:has(input[data-id="humidity"])');
      await page.click('#graphs-list label:has(input[data-id="uv"])');
      check((await graphTitles()) === 'Pressure,Temperature,Precip,Humidity,UV index', `humidity and UV graphs can be turned on (${await graphTitles()})`);
      check(await page.locator('#graph .mg-humidity').count() === 1 && await page.locator('#graph .mg-uv').count() === 1 && await page.locator('#graph .mg-uvband').count() >= 4,
        'humidity line, UV line and UV category bands are drawn');
      const roExtra = await page.evaluate(() => { window.__wx.state.graph.select(14); return document.querySelector('#graph .mg-readout').textContent.replace(/\s+/g, ' '); });
      check(/Humidity\s?\d+%/.test(roExtra) && /Dew point\s?-?\d+°/.test(roExtra) && /UV\s?\d+ · \w+/.test(roExtra), `tapping shows humidity, dew point and UV (${roExtra.match(/Humidity.*$/)?.[0]})`);
      check(await page.locator('#graph .mg-feels').count() === 0 && await page.locator('#graph .mg-pop').count() === 0, 'feels-like and chance-of-precipitation start switched off');
      await page.click('#graph-extras label:has(input[data-extra="feels"])');
      await page.click('#graph-extras label:has(input[data-extra="pop"])');
      check(await page.locator('#graph .mg-feels').count() === 1 && (await text(page, '#graph')).includes('Feels like'), 'feels-like line appears on the Temperature graph, with a legend');
      const labels2 = await roLabels();
      check(labels2.includes('Feels like') && /\d+%/.test(await roValue('Precip')) && labels2.includes('Humidity') && labels2.includes('UV'),
        `readout adds feels like, rain chance, humidity and UV once they are on (${labels2.join(', ')})`);
      await setDays(7);
      const popInfo = await page.evaluate(() => {
        const m = window.__wx.state.view;
        const start = m.daily[m.todayIdx].date;
        const i0 = m.hourly.time.findIndex((t) => t >= start);
        const expected = m.hourly.pop.slice(i0, i0 + window.__wx.state.graph.hours).filter((v) => v >= 5).length;
        return {
          rects: document.querySelectorAll('#graph .mg-pop').length, expected,
          labels: [...document.querySelectorAll('#graph .mg-cloud-label')].map((e) => e.textContent),
        };
      });
      check(popInfo.expected > 0 && popInfo.rects === popInfo.expected && popInfo.labels[0] === 'Chance',
        `chance-of-precipitation row appears on the Precipitation graph (${popInfo.rects} of ${popInfo.expected} likely hours shaded; rows ${popInfo.labels.join('/')})`);
      await setDays(3);
      await page.click('#graph-extras label:has(input[data-extra="feels"])');
      await page.click('#graph-extras label:has(input[data-extra="pop"])');
      await page.click('#graphs-list label:has(input[data-id="humidity"])');
      await page.click('#graphs-list label:has(input[data-id="uv"])');
      // Pressure change (3 h)
      check(!(await graphTitles()).includes('Pressure change'), 'the Pressure change graph starts switched off');
      await page.click('#graphs-list label:has(input[data-id="ptrend"])');
      check((await graphTitles()).includes('Pressure change, 3 h'), `the Pressure change graph can be turned on (${await graphTitles()})`);
      const ptr = await page.evaluate(() => {
        const m = window.__wx.state.view;
        const P = m.hourly.pressure;
        const start = m.daily[m.todayIdx].date;
        const i0 = m.hourly.time.findIndex((t) => t >= start);
        const bars = [...document.querySelectorAll('#graph .mg-ptr')];
        const wrong = bars.filter((b) => {
          const k = Number(b.dataset.k);
          const d = P[i0 + k] - P[i0 + k - 3];
          const want = Math.abs(d) < 1 ? 'mg-ptr-steady' : d > 0 ? 'mg-ptr-up' : 'mg-ptr-down';
          return !b.classList.contains(want);
        }).length;
        const ks = bars.map((b) => Number(b.dataset.k));
        const k = ks.find((x) => Math.abs(P[i0 + x] - P[i0 + x - 3]) >= 1) ?? ks[0];
        window.__wx.state.graph.select(k);
        const d = P[i0 + k] - P[i0 + k - 3];
        return {
          bars: bars.length, wrong, d,
          up: bars.filter((b) => b.classList.contains('mg-ptr-up')).length,
          down: bars.filter((b) => b.classList.contains('mg-ptr-down')).length,
          readout: document.querySelector('#graph .mg-readout').textContent.replace(/\s+/g, ' '),
        };
      });
      check(ptr.bars > 0 && ptr.wrong === 0, `each bar matches the 3-hour change in the data (${ptr.bars} bars: ${ptr.up} rising, ${ptr.down} falling)`);
      const want = (Math.abs(ptr.d) < 1 ? 'Steady' : ptr.d > 0 ? 'Rising' : 'Falling');
      check(ptr.readout.includes('Pressure 3 h') && ptr.readout.includes('hPa') && ptr.readout.includes(want),
        `tapping shows the signed change and its label (${ptr.readout.match(/Pressure 3 h.*$/)?.[0]})`);
      check((await graphTitles()).includes('Pressure change, 3 h') && (await text(page, '#graph')).includes('Pressure change, 3 h (hPa)'), 'its title follows the pressure unit (hPa)');
      // Scale with big changes, in both units: a deep storm (pressure swinging ±20 hPa in 3 hours)
      const big = await page.evaluate(async () => {
        const { renderMeteogram } = await import('./js/meteogram.js');
        const v = window.__wx.state.view;
        const out = {};
        for (const [name, amp] of [['calm', 0.5], ['storm', 20]]) {
          const model = { ...v, hourly: { ...v.hourly, pressure: v.hourly.pressure.map((_, i) => 1000 + amp * Math.sin(i / 3)) } };
          for (const pressure of ['inHg', 'hPa']) {
            const div = document.createElement('div');
            document.body.append(div);
            renderMeteogram(div, model, { ...window.__wx.state.units, pressure }, { panels: ['ptrend'], days: 3 });
            const ys = [...div.querySelectorAll('.mg-tick')].map((t) => Number(t.getAttribute('y'))).sort((a, b) => a - b);
            out[`${name} ${pressure}`] = {
              labels: [...div.querySelectorAll('.mg-tick')].map((t) => t.textContent).join(' '),
              n: ys.length, gap: Math.min(...ys.slice(1).map((y, i) => y - ys[i])),
            };
            div.remove();
          }
        }
        return out;
      });
      for (const [k, r] of Object.entries(big)) {
        check(r.n >= 3 && r.n <= 5 && r.gap >= 14, `${k}: the Pressure change scale has at most 5 well-spaced labels (${r.labels}; ${r.gap.toFixed(0)} px apart)`);
      }
      await page.click('#graphs-list label:has(input[data-id="ptrend"])');
      await openDetails(page);
      check(!(await page.locator('#graph .mg-readout').innerText()).includes('Pressure 3 h'), 'its readout entry goes away when the graph is off');
      await shot(page, 'settings');
      await page.click('#settings-done');
      // Settings are remembered
      await page.reload();
      await loaded(page);
      check((await sectionOrder()) === 'daily,graph' && (await tileOrder()) === 'sun,wind,pressure,aqi,uv' && (await text(page, '.graph-card')).includes('Pressure (hPa)')
        && (await graphTitles()) === 'Pressure,Temperature,Precip' && (await graphInfo()).hours === 72,
        'settings are remembered after reopening the app');
      await page.click('#settings-btn');
      await page.click('#settings-reset');
      check((await sectionOrder()) === 'daily,graph,radar' && (await tileOrder()) === 'wind,humidity,pressure,aqi,uv,sun'
        && (await graphTitles()) === 'Temperature,Precip,Wind,Pressure' && (await graphInfo()).hours === 168, 'Reset restores the default layout');
      check(await page.locator('.radar').count() === 1, 'radar comes back when shown again');
      await page.click('[data-preset="us"]');
      await page.click('#settings-done');
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();
    }

    // 1b. US place with only a distant, old station → Open-Meteo current conditions
    console.log('US place, no nearby station');
    {
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } } });
      await page.goto(BASE);
      await loaded(page);
      await page.waitForFunction(() => window.__wx.state.model?.nwsStatus);
      check((await about(page)).includes('Model estimate (Open-Meteo)'), 'falls back to Open-Meteo for current conditions (shown in About)');
      check(await page.locator('.alert').count() === 0, 'no alert banner when there are no alerts');
      check(errors.length === 0, 'no page errors');
      await context.close();
    }

    // 2. Non-US place
    console.log('Non-US place (Open-Meteo only)');
    {
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: LONDON }, 'wx.units': { temp: 'C', wind: 'kmh', precip: 'mm', pressure: 'hPa' },
        // Saved by the previous version (settings version 1), before the Pressure change graph existed
        'wx.settingsVersion': 1,
        'wx.layout': {
          sections: [{ id: 'daily', visible: true }, { id: 'graph', visible: true }, { id: 'radar', visible: true }],
          tiles: [{ id: 'wind', visible: true }, { id: 'humidity', visible: false }, { id: 'pressure', visible: true }, { id: 'aqi', visible: true }, { id: 'uv', visible: true }, { id: 'sun', visible: true }],
          graphs: [{ id: 'temp', visible: true }, { id: 'precip', visible: true }, { id: 'wind', visible: true }, { id: 'pressure', visible: true }, { id: 'humidity', visible: false }, { id: 'uv', visible: false }],
          graphDays: 3, graphExtras: { feels: false, pop: false },
        } } });
      await page.goto(BASE);
      await loaded(page);
      await page.waitForFunction(() => window.__wx.state.model);
      check((await text(page, '.loc-name')) === 'London, United Kingdom', 'header shows "London, United Kingdom"');
      check((await text(page, '.graph-card')).includes('Temperature (°C)') && (await text(page, '.graph-card')).includes('Pressure (hPa)'), 'saved Metric units are used');
      check((await about(page)).includes('Model estimate (Open-Meteo)'), 'current conditions from Open-Meteo (shown in About)');
      check(!(await text(page, '.foot')).includes('unavailable'), 'no "NWS unavailable" note outside the US');
      check(await page.locator('.mg-title').count() === 4, 'graph still has 4 panels');
      const up = await page.evaluate(() => ({ v: JSON.parse(localStorage.getItem('wx.settingsVersion')), l: JSON.parse(localStorage.getItem('wx.layout')) }));
      const ids = (list) => list.map((x) => `${x.id}${x.visible ? '' : '(off)'}`).join(',');
      check(up.v === 4
        && ids(up.l.graphs) === 'temp,precip,wind,pressure,humidity(off),uv(off),ptrend(off),snowdepth(off),freeze(off)'
        && ids(up.l.tiles) === 'wind,humidity(off),pressure,aqi,uv,sun,snow(off)'
        && up.l.graphDays === 3,
        `settings saved by an older version are upgraded: new graphs and tiles are listed (off), everything else is kept (${ids(up.l.graphs)} | ${ids(up.l.tiles)})`);
      await page.waitForFunction(() => !document.querySelector('.radar-play')?.disabled);
      check((await text(page, '.leaflet-control-attribution')).includes('RainViewer'), 'radar uses RainViewer outside the US, with credit');
      check(errors.length === 0, 'no page errors');
      await context.close();
    }

    // 3. NWS down
    console.log('NWS unavailable');
    {
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, nwsDown: true });
      await page.goto(BASE);
      await loaded(page);
      await page.waitForFunction(() => window.__wx.state.model);
      check((await text(page, '.now .now-note')).includes('NWS unavailable') && !(await text(page, '.foot')).includes('NWS unavailable'), 'shows the "NWS unavailable" note next to the source line, not at the bottom');
      check((await text(page, '.now-source')) === 'Model estimate', 'without NWS, the source line says "Model estimate"');
      check((await about(page)).includes('Model estimate (Open-Meteo)'), 'still shows Open-Meteo data');
      check(errors.length === 0, 'no page errors');
      await context.close();
    }

    // 4. Locations: current location (granted), search, favorites, swipe, reopen
    console.log('Locations');
    {
      const { page, errors, context } = await newPage(browser, { geo: 'ok' });
      await page.goto(BASE);
      await page.waitForSelector('#welcome-locate');
      await shot(page, 'welcome');
      check((await text(page, '.welcome h1')) === 'Fairweather', 'welcome screen says Fairweather');
      check((await text(page, '.welcome p')) === 'The forecast, without the subscription.', 'welcome screen shows the tagline');
      await page.click('#welcome-install');
      await page.waitForSelector('#install-dialog[open]');
      const steps = await page.$$eval('#install-dialog .install-steps li', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
      check(steps.length === 4 && steps[1].includes('Share') && steps[2].includes('Add to Home Screen') && steps[3].includes('Add'),
        `"How to add to Home Screen" opens step-by-step instructions (${steps.length} steps)`);
      await shot(page, 'install-steps');
      await page.click('#install-dialog .dlg-close');
      check(await page.locator('#install-dialog[open]').count() === 0, 'the instructions close');
      const ver = await page.evaluate(async () => ({
        saved: JSON.parse(localStorage.getItem('wx.settingsVersion')),
        current: (await import('./js/settings.js')).SETTINGS_VERSION,
      }));
      check(ver.saved === ver.current, `a fresh install is stamped with the settings version (${ver.saved})`);
      const mig = await page.evaluate(async () => {
        const { migrate } = await import('./js/settings.js');
        const steps = {
          2: (s) => { s.layout.tiles.push({ id: 'dewpoint', visible: true }); return s; },
          3: (s) => { s.theme = s.theme === 'night' ? 'dark' : s.theme; return s; },
        };
        const saved = { units: null, theme: 'night', layout: { tiles: [{ id: 'wind', visible: true }] } };
        const from1 = migrate(structuredClone(saved), 1, 3, steps);
        const from2 = migrate(structuredClone(saved), 2, 3, steps);
        return { tiles1: from1.layout.tiles.map((t) => t.id).join(','), theme1: from1.theme, tiles2: from2.layout.tiles.map((t) => t.id).join(','), theme2: from2.theme };
      });
      check(mig.tiles1 === 'wind,dewpoint' && mig.theme1 === 'dark' && mig.tiles2 === 'wind' && mig.theme2 === 'dark',
        'settings upgrade steps run in order, and only the ones after the saved version');
      const days = await page.evaluate(async () => {
        const { MIGRATIONS, migrate } = await import('./js/settings.js');
        const run = (graphDays) => migrate({ units: null, theme: null, layout: { graphDays, graphs: [], tiles: [] } }, 3, 4, MIGRATIONS).layout.graphDays;
        return { was14: run(14), was10: run(10), was7: run(7), noLayout: migrate({ units: null, theme: null, layout: null }, 3, 4, MIGRATIONS).layout };
      });
      check(days.was14 === 10 && days.was10 === 10 && days.was7 === 7 && days.noLayout === null, `the upgrade caps a saved 14-day graph at 10 days and leaves shorter ones alone (${days.was14}, ${days.was10}, ${days.was7})`);
      await page.click('#welcome-locate');
      await loaded(page);
      check((await text(page, '.loc-name')) === 'Georgetown, CO', 'current location named from NWS (Georgetown, CO)');
      {
        const star = () => page.evaluate(() => {
          const b = document.querySelector('#fav-btn');
          return { shown: !b.hidden, on: b.classList.contains('is-on'), pressed: b.getAttribute('aria-pressed'),
            favs: JSON.parse(localStorage.getItem('wx.favorites') || '[]'), sel: window.__wx.state.selection.type,
            lat: window.__wx.state.selection.place.lat, dots: document.querySelectorAll('#pager .dot').length };
        });
        // Move the phone north by `deg` and use the current location again (0.009° is about 1 km).
        const moveBy = async (deg) => {
          const lat = GEORGETOWN.lat + deg;
          await page.evaluate(([la, lo]) => {
            navigator.geolocation.getCurrentPosition = (ok) => ok({ coords: { latitude: la, longitude: lo, altitude: null, accuracy: 30 }, timestamp: Date.now() });
          }, [lat, GEORGETOWN.lon]);
          await page.click('#loc-btn');
          await page.waitForSelector('#sheet.is-open');
          await page.click('#current-row');
          await page.waitForSelector('#sheet', { state: 'hidden' });
          await page.waitForFunction((la) => window.__wx.state.selection.place.lat === la && !window.__wx.state.loading, lat);
        };
        const s0 = await star();
        check(s0.shown && !s0.on && s0.pressed === 'false' && s0.favs.length === 0, 'the star shows, empty, on the current location');
        await shot(page, 'star-current-empty');
        await page.click('#fav-btn');
        const s1 = await star();
        check(s1.on && s1.pressed === 'true' && s1.favs.length === 1 && s1.favs[0].name === 'Georgetown' && s1.favs[0].admin1 === 'Colorado'
          && s1.favs[0].lat === GEORGETOWN.lat && s1.favs[0].lon === GEORGETOWN.lon && !('isCurrent' in s1.favs[0]), 'tapping it saves the place you’re at as a favorite');
        check(s1.sel === 'current' && s1.dots === 2, 'you stay on the current location, and the favorite joins the pager');
        await shot(page, 'star-current-filled');
        await moveBy(0.045);
        const s2 = await star();
        check(!s2.on && s2.favs.length === 1 && s2.favs[0].lat === GEORGETOWN.lat, 'about 5 km away the star is empty and the favorite hasn’t moved');
        await moveBy(0.003);
        const s3 = await star();
        check(s3.on && s3.lat !== GEORGETOWN.lat, 'back within a few hundred meters the star is filled');
        await page.click('#fav-btn');
        const s4 = await star();
        check(!s4.on && s4.favs.length === 0 && s4.dots === 0, 'tapping the filled star removes that favorite');
        await moveBy(0);
        const near = await page.evaluate(async (g) => {
          const { favoriteNear } = await import('./js/places.js');
          const at = (deg) => ({ ...g, name: String(deg), lat: g.lat + deg });
          const find = (favs) => { localStorage.setItem('wx.favorites', JSON.stringify(favs)); return favoriteNear(g)?.name ?? null; };
          const out = { km1: find([at(0.009)]), km5: find([at(0.045)]), nearest: find([at(0.014), at(0.005), at(0.01)]), none: find([]) };
          localStorage.removeItem('wx.favorites');
          return out;
        }, GEORGETOWN);
        check(near.km1 === '0.009' && near.km5 === null && near.nearest === '0.005' && near.none === null, 'a favorite counts as “here” within 2 km, and the nearest one wins');
      }

      await page.click('#loc-btn');
      await page.waitForSelector('.sheet.is-open');
      await page.fill('#search-input', 'Georgetown');
      await page.waitForSelector('#search-results .row');
      const subs = await page.locator('#search-results .row-sub').allInnerTexts();
      check(subs.length >= 5 && new Set(subs).size === subs.length, `search lists same-name towns with distinct regions (${subs.slice(0, 3).join(' / ')} …)`);
      await page.click('#search-results .row >> nth=1 >> .star-btn');
      await page.click('#search-results .row >> nth=2 >> .star-btn');
      await page.click('#search-results .row >> nth=3 >> .star-btn');
      const favNames = async () => page.locator('#fav-list .row-sub').allInnerTexts();
      const f1 = await favNames();
      check(f1.length === 3, `three favorites added (${f1.join(' / ')})`);
      const allTemps = await page.waitForFunction(() => document.querySelectorAll('#fav-list .row-temp').length === 3, null, { timeout: 8000 }).then(() => true, () => false);
      check(allTemps, 'favorites show current temperatures');
      await page.click('#fav-edit');
      await page.click('#fav-list li >> nth=0 >> [data-act="down"]');
      const f2 = await favNames();
      check(f2[0] === f1[1] && f2[1] === f1[0], 'reorder moves a favorite down');
      await page.click('#fav-list li >> nth=2 >> [data-act="remove"]');
      const f3 = await favNames();
      check(f3.length === 2 && !f3.includes(f1[2]), 'remove deletes a favorite');
      await page.click('#fav-edit');
      await shot(page, 'locations-sheet');
      await page.click('#fav-list li >> nth=0 >> .row-main');
      await page.waitForSelector('.sheet', { state: 'hidden' });
      await page.waitForFunction(() => window.__wx.state.model?.place?.admin1 && !window.__wx.state.loading);
      const picked = await text(page, '.loc-name');
      check(picked.startsWith('Georgetown, ') && picked !== 'Georgetown, CO', `tapping a favorite opens it (${picked})`);
      check(await page.locator('#fav-btn.is-on').count() === 1, 'star is filled for a favorite');
      check(await page.locator('#pager .dot').count() === 3, 'pager shows current location + 2 favorites');

      // Swipe left with a synthetic touch gesture
      const before = await text(page, '.loc-name');
      await page.evaluate(() => {
        const el = document.querySelector('.now');
        const mk = (x) => new Touch({ identifier: 1, target: el, clientX: x, clientY: 300 });
        el.dispatchEvent(new TouchEvent('touchstart', { touches: [mk(300)], bubbles: true }));
        el.dispatchEvent(new TouchEvent('touchmove', { touches: [mk(150)], bubbles: true }));
        el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [mk(150)], bubbles: true }));
      });
      await page.waitForTimeout(200);
      const after = await text(page, '.loc-name');
      check(after !== before, `swiping moves to the next place (${before} → ${after})`);
      // Swipe inside the graph scrolls the graph instead of switching place
      await page.evaluate(() => {
        const el = document.querySelector('.mg-scroll');
        const mk = (x) => new Touch({ identifier: 2, target: el, clientX: x, clientY: 300 });
        el.dispatchEvent(new TouchEvent('touchstart', { touches: [mk(300)], bubbles: true }));
        el.dispatchEvent(new TouchEvent('touchmove', { touches: [mk(100)], bubbles: true }));
        el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [mk(100)], bubbles: true }));
      });
      await page.waitForTimeout(200);
      check((await text(page, '.loc-name')) === after, 'swiping inside the graph doesn’t switch places');

      await page.reload();
      await loaded(page);
      check((await text(page, '.loc-name')) === after, `reopens on the last viewed place (${after})`);
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();
    }

    // 5. Location denied
    console.log('Location permission denied');
    {
      const { page, errors, context } = await newPage(browser, { geo: 'denied' });
      await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true })); // opened from the Home Screen
      await page.goto(BASE);
      await page.waitForSelector('#welcome-locate');
      check(await page.locator('#welcome-install').count() === 0, 'no Home Screen instructions when already opened from the Home Screen');
      await page.click('#welcome-locate');
      await page.waitForSelector('#welcome-error:not([hidden])');
      check((await text(page, '#welcome-error')).includes('Location access is off'), 'welcome screen explains how to turn location on');
      await page.click('#welcome-search');
      await page.click('#current-row');
      await page.waitForSelector('#loc-error:not([hidden])');
      check((await text(page, '#loc-error')).includes('Safari Websites'), 'locations sheet explains the Settings path');
      check(errors.length === 0, 'no page errors');
      await context.close();
    }

    // 6. No connection: saved data for the current place and favorites, with the service worker
    console.log('No connection (saved data)');
    {
      const offline = { value: false };
      const { page, errors, context } = await newPage(browser, {
        seed: { 'wx.last': { type: 'place', place: GEORGETOWN }, 'wx.favorites': [GEORGETOWN, LONDON] },
        sw: true, offline, nearStation: true,
      });
      await page.goto(BASE);
      await loaded(page);
      await page.evaluate(() => navigator.serviceWorker.ready);
      // Favorites are saved in the background after the first load
      await page.waitForFunction(() => !!localStorage.getItem('wx.data.51.507,-0.128'), null, { timeout: 15000 });
      check(true, 'a favorite not yet opened (London) is saved in the background');
      await page.reload(); // now controlled by the service worker
      await loaded(page);
      check(await page.evaluate(() => !!navigator.serviceWorker.controller), 'service worker controls the page');

      // Three hours later, with no connection
      offline.value = true;
      await context.setOffline(true);
      await context.clock.setSystemTime(NOW + 3 * 3600e3);
      await page.reload();
      await loaded(page);
      await statusSays(page, 'No connection');
      check((await text(page, '.status')).includes('No connection · showing weather saved 3 hr ago'), `status explains it's saved data (${await text(page, '.status')})`);
      check((await about(page)).includes('Forecast for this hour'), 'current conditions switch to the forecast for this hour when the saved reading is old');
      const nowT = await page.evaluate(() => {
        const v = window.__wx.state.view;
        const H = v.hourly;
        const i = H.time.findIndex((t) => t > Date.now()) - 1;
        return { shown: v.current.tempC, expected: H.temp[i] };
      });
      check(nowT.shown === nowT.expected, 'that temperature matches the saved hourly forecast');
      check(await page.locator('.mg-title').count() === 4, 'graph still draws with no connection');
      await page.waitForSelector('.radar-msg:not([hidden])');
      check((await text(page, '.radar-msg')).includes('needs an internet connection'), 'radar says it needs a connection');

      // Swipe to the favorite that was saved in the background
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(() => document.querySelector('.loc-name')?.textContent.startsWith('London'));
      await loaded(page);
      check(await page.locator('.now-temp').count() === 1 && await statusSays(page, 'No connection'), 'the background-saved favorite opens with no connection');

      // Locations list shows temperatures from saved data
      await page.click('#loc-btn');
      await page.waitForSelector('.sheet.is-open');
      await page.waitForSelector('#fav-list .row-temp');
      check(await page.locator('#fav-list .row-temp').count() === 2, 'Locations list shows saved temperatures with no connection');
      await page.click('#sheet-done');

      // Back online: updates and the radar loads again
      offline.value = false;
      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.waitForFunction(() => !document.querySelector('.status') || !document.querySelector('.status').textContent.includes('No connection'), null, { timeout: 10000 });
      await page.waitForFunction(() => document.querySelector('.radar-play') && !document.querySelector('.radar-play').disabled, null, { timeout: 10000 });
      check(true, 'back online: forecast updates and the radar loads again');
      const real = errors.filter((e) => !/Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(e));
      check(real.length === 0, `no page errors${real.length ? `: ${real.join(' | ')}` : ''}`);
      await context.close();
    }

    // 6a. The forecast service (Open-Meteo) doesn't answer
    console.log('Forecast service not answering');
    {
      // Calculations used by the backup
      const { page: p0, context: c0 } = await newPage(browser, {});
      await p0.goto(BASE);
      const calc = await p0.evaluate(async ({ us, uk }) => {
        const { sunTimes } = await import('./js/sun.js');
        const { durationHours } = await import('./js/nws-backup.js');
        const worst = (f, lat, lon) => Math.max(...f.daily.time.map((t, i) => {
          const s = sunTimes(t * 1000 + 12 * 3600e3, lat, lon);
          return Math.max(Math.abs(s.sunrise / 1000 - f.daily.sunrise[i]), Math.abs(s.sunset / 1000 - f.daily.sunset[i])) / 60;
        }));
        return {
          sunUS: worst(us, 39.7061, -105.6975), sunUK: worst(uk, 51.5074, -0.1278),
          dur: ['PT1H', 'PT2H', 'P2DT6H', 'PT45M', 'P1D'].map(durationHours).join(','),
        };
      }, { us: omUS, uk: fx('om-forecast-uk.json') });
      check(calc.sunUS < 3 && calc.sunUK < 3, `computed sunrise/sunset match Open-Meteo's within 3 min (worst ${calc.sunUS.toFixed(1)} / ${calc.sunUK.toFixed(1)} min)`);
      check(calc.dur === '1,2,54,1,24', `NWS time spans are read correctly (${calc.dur})`);
      await c0.close();

      // US place: the NWS backup takes over, then Open-Meteo comes back
      const omDown = { value: 'network' };
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN },
        // Pressure change graph switched on: it should still be left out, since NWS has no pressure
        'wx.layout': {
          sections: [{ id: 'daily', visible: true }, { id: 'graph', visible: true }, { id: 'radar', visible: true }],
          tiles: ['wind', 'humidity', 'pressure', 'aqi', 'uv', 'sun', 'snow'].map((id) => ({ id, visible: true })),
          graphs: ['temp', 'precip', 'wind', 'pressure', 'ptrend', 'snowdepth', 'freeze'].map((id) => ({ id, visible: true })),
          graphDays: 7, graphExtras: { feels: false, pop: false },
        } }, omDown, nearStation: true, alert: true });
      await page.goto(BASE);
      await loaded(page);
      await page.waitForFunction(() => window.__wx.state.model && !window.__wx.state.loading);
      const b = await page.evaluate(() => {
        const v = window.__wx.state.view;
        const today = v.daily[v.todayIdx];
        return { backup: v.model?.backup ?? window.__wx.state.model.backup, rise: today.sunrise, set: today.sunset };
      });
      check(b.backup === true, 'a US place falls back to the National Weather Service forecast');
      check((await text(page, '.foot')).includes('National Weather Service forecast') && !(await page.locator('#content').innerText()).includes('No connection'),
        'the footer explains the backup, and nothing says "No connection"');
      const titles = await page.$$eval('#graph .mg-title', (els) => els.map((e) => e.firstChild.textContent.split(' (')[0].trim()).join(','));
      check(titles === 'Temperature,Precip,Wind', `the graph keeps what NWS provides and leaves out pressure, pressure change, snow depth and freezing level (${titles})`);
      check(await page.locator('.now .nowcast').count() === 0 && (await text(page, '[data-tile="snow"]')).includes('–'), 'no rain note (NWS has no 15-minute data), and the Snow tile shows "–"');
      check(await page.locator('.now .isobar-lines path').count() >= 4 && Number(await page.locator('.now .now-isobars').getAttribute('data-gap')) === 30, 'without pressure data the isobars are evenly spaced');
      const cloudRows = await page.$$eval('#graph .mg-cloud-label', (els) => els.map((e) => e.textContent).join(','));
      check(cloudRows === 'Cloud' && await page.locator('#graph .mg-cloud').count() > 0, `clouds show as one "Cloud" row (${cloudRows})`);
      check(await page.locator('.day').count() === 7 && /^-?\d+°$/.test(await text(page, '.now-temp')), '7-day list and current temperature are shown');
      check((await text(page, '[data-tile="pressure"]')).includes('–') && (await text(page, '[data-tile="aqi"]')).includes('–'), 'pressure and air quality show as unavailable');
      const sunTile = await text(page, '[data-tile="sun"]');
      check(/\d{1,2}:\d{2}\s?AM/.test(sunTile) && /\d{1,2}:\d{2}\s?PM/.test(sunTile) && b.rise < b.set, `sunrise and sunset are still shown (${sunTile.replace(/\s+/g, ' ')})`);
      check(await page.locator('.alert').count() === 1, 'NWS alerts still show');
      check((await about(page)).includes('Open-Meteo isn’t responding'), 'About explains where the forecast came from');
      await shot(page, 'nws-backup');
      // Open-Meteo answers again
      omDown.value = false;
      await page.evaluate(() => window.__wx.refresh());
      await page.waitForFunction(() => window.__wx.state.model && !window.__wx.state.model.backup && !window.__wx.state.loading, null, { timeout: 10000 }).catch(() => {});
      check(await page.evaluate(() => !window.__wx.state.model.backup) && !(await text(page, '.foot')).includes('National Weather Service forecast')
        && (await page.$$eval('#graph .mg-title', (els) => els.length)) === 7 && (await text(page, '#graph')).includes('Pressure change, 3 h') && (await text(page, '#graph')).includes('Freezing level'),
        'when Open-Meteo answers again, the full forecast comes back (with pressure, pressure change and the snow graphs)');
      const real = errors.filter((e) => !/Failed to load resource/.test(e));
      check(real.length === 0, `no page errors${real.length ? `: ${real.join(' | ')}` : ''}`);
      await context.close();
    }
    {
      // Open-Meteo fails once, then answers: the quick retry gets the normal forecast
      const omFlaky = { remaining: 1 };
      const seenDays = [];
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, omFlaky, seenDays });
      await page.goto(BASE);
      await loaded(page);
      await page.waitForFunction(() => window.__wx.state.model && !window.__wx.state.loading);
      check(await page.evaluate(() => !window.__wx.state.model.backup) && seenDays.length === 2, `a failed first try is retried and the normal forecast loads (${seenDays.length} tries)`);
      check(errors.filter((e) => !/Failed to load resource/.test(e)).length === 0, 'no page errors');
      await context.close();
    }
    {
      // Outside the US there's no backup: accurate message, then saved weather
      const omDown = { value: 'timeout' };
      const { page, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: LONDON } }, omDown });
      await page.goto(BASE);
      await page.waitForFunction(() => { const p = document.querySelector('.empty p'); return p && !p.textContent.startsWith('Loading'); }, null, { timeout: 30000 });
      const msg = await text(page, '.empty p');
      check(msg.includes('Couldn’t reach the forecast service') && !msg.includes('No connection'), `outside the US with nothing saved: "Couldn't reach the forecast service" (${msg.slice(0, 50)}…)`);
      omDown.value = false;
      await page.reload();
      await loaded(page);
      omDown.value = 'network';
      await page.reload();
      await loaded(page);
      check(await statusSays(page, 'Forecast service not responding'), `with saved weather: "Forecast service not responding · showing weather saved…"`);
      await context.close();
    }
    {
      // A broken answer (a code error, not a network one) is never called "No connection"
      const { page, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: LONDON } }, omBad: true });
      await page.goto(BASE);
      await page.waitForFunction(() => { const p = document.querySelector('.empty p'); return p && !p.textContent.startsWith('Loading'); }, null, { timeout: 30000 });
      const msg = await text(page, '.empty p');
      check(msg.startsWith('Couldn’t load the forecast'), `an unreadable forecast says "Couldn't load the forecast" (${msg.slice(0, 40)}…)`);
      await context.close();
    }

    // 6b. Updates: a new deploy reaches an installed app without reinstalling.
    // Builds a site folder the way the deploy workflow does, serves it, then "deploys" a new version.
    console.log('App updates');
    {
      const site = mkdtempSync(path.join(tmpdir(), 'wx-site-'));
      const deploy = (build) => {
        for (const f of ['index.html', 'styles.css', 'manifest.webmanifest', 'sw.js', 'js', 'icons', 'vendor']) {
          cpSync(path.join(ROOT, f), path.join(site, f), { recursive: true });
        }
        for (const f of ['sw.js', 'js/version.js']) {
          const fp = path.join(site, f);
          writeFileSync(fp, readFileSync(fp, 'utf8').replaceAll('__BUILD__', build));
        }
      };
      deploy('aaa111');
      const PORT2 = PORT + 3;
      const server2 = spawn('python3', ['-m', 'http.server', String(PORT2), '--bind', '127.0.0.1'], { cwd: site, stdio: 'ignore' });
      await new Promise((r) => setTimeout(r, 700));
      const BASE2 = `http://localhost:${PORT2}/`;
      try {
        const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, sw: true });
        await page.goto(BASE2);
        await loaded(page);
        await page.evaluate(() => navigator.serviceWorker.ready);
        await page.reload();
        await loaded(page);
        check((await about(page)).includes('App version aaa111'), 'About shows the app version');
        // Deploy a new version, then bring the app back to the foreground.
        deploy('bbb222');
        const reloaded = page.waitForEvent('load', { timeout: 15000 }).then(() => true, () => false);
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        check(await reloaded, 'app reloads itself when a new version is installed');
        await loaded(page);
        check((await about(page)).includes('App version bbb222'), 'the new version is running');
        const cacheNames = await page.evaluate(() => caches.keys());
        check(cacheNames.length === 1 && cacheNames[0] === 'wx-bbb222', `old saved app files are cleared (${cacheNames.join(', ')})`);
        // Offline after the update: the new version opens from the saved copy
        await context.setOffline(true);
        await page.reload();
        await loaded(page);
        check((await about(page)).includes('App version bbb222'), 'offline, the updated version opens from the saved copy');
        const real = errors.filter((e) => !/Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(e));
        check(real.length === 0, `no page errors${real.length ? `: ${real.join(' | ')}` : ''}`);
        await context.close();
      } finally {
        server2.kill();
        rmSync(site, { recursive: true, force: true });
      }
    }

    // Rain in the next 2 hours (15-minute forecast)
    console.log('Rain in the next 2 hours');
    {
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, rainSoon: true });
      await page.goto(BASE);
      await loaded(page);
      // The logic, with made-up 15-minute data: slot j covers [start + 15j min, start + 15(j+1) min), starting 5 min ago.
      const cases = await page.evaluate(async () => {
        const { nowcast } = await import('./js/nowcast.js');
        const now = Date.now();
        const Q = 15 * 60 * 1000;
        const mk = (mm, { snow = [] } = {}) => {
          const time = Array.from({ length: 16 }, (_, j) => now - 5 * 60 * 1000 + (j + 1) * Q);
          const precip = time.map((_, j) => mm[j] ?? 0);
          return { minutely: { time, precip, rain: precip.map((v, j) => (snow.includes(j) ? 0 : v)), snow: precip.map((v, j) => (snow.includes(j) ? v * 1.4 : 0)) } };
        };
        const r = (m, t = now) => nowcast(m, t)?.text ?? null;
        return {
          dry: r(mk([])),
          starting: r(mk([0, 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5])),
          stopping: r(mk([1, 1, 1])),
          ongoing: r(mk(Array(8).fill(2.5))),
          brief: r(mk([0, 0.3, 0.3, 0.3])),
          snow: r(mk(Array(8).fill(0.3), { snow: [0, 1, 2, 3, 4, 5, 6, 7] })),
          mix: r(mk([0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3], { snow: [0, 1, 2, 3] })),
          drizzle: r(mk([0.05, 0.05, 0.05])),
          stale: r(mk(Array(16).fill(1)), now + 13 * Q),
          none: r({ minutely: null }),
        };
      });
      check(cases.dry === null && cases.drizzle === null && cases.none === null, 'nothing is shown when it stays dry (under 0.1 mm per 15 min), or without 15-minute data');
      check(cases.starting === 'Light rain starting in about 25 min', `rain due soon: "${cases.starting}"`);
      check(cases.stopping === 'Rain, stopping in about 40 min', `rain now that stops: "${cases.stopping}"`);
      check(cases.ongoing === 'Heavy rain for at least the next 2 hours', `rain all 2 hours: "${cases.ongoing}"`);
      check(cases.brief === 'Light rain starting in about 10 min, lasting about 45 min', `a short shower: "${cases.brief}"`);
      check(cases.snow === 'Snow for at least the next 2 hours' && cases.mix === 'Rain and snow for at least the next 2 hours', `snow, and rain mixed with snow: "${cases.snow}" / "${cases.mix}"`);
      check(cases.stale === null, 'nothing is shown when saved data no longer covers the next hour');

      // On screen
      const nc = await page.evaluate(async () => {
        const { nowcast } = await import('./js/nowcast.js');
        const want = nowcast(window.__wx.state.view, Date.now());
        const el = document.querySelector('.now .nowcast');
        return {
          want: want?.text, text: el?.querySelector('.nc-text')?.textContent,
          bars: el ? el.querySelectorAll('.nc-bar').length : 0,
          rain: el ? el.querySelectorAll('.nc-rain').length : 0, dry: el ? el.querySelectorAll('.nc-dry').length : 0,
          axis: el?.querySelector('.nc-axis')?.textContent.replace(/\s+/g, ' '),
        };
      });
      check(nc.text && nc.text === nc.want && /^Rain starting in about 3\d min$/.test(nc.text), `the current-conditions card says rain is coming ("${nc.text}")`);
      check(nc.bars === 8 && nc.rain > 0 && nc.dry > 0 && nc.rain + nc.dry === 8 && nc.axis.includes('Now') && nc.axis.includes('2 h'), `with eight 15-minute bars (${nc.dry} dry, then ${nc.rain} rain) from Now to 2 h`);
      if (SHOTS) await page.locator('.now').screenshot({ path: path.join(SHOTS, 'nowcast.png') });
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();
    }

    // Snow and mountain conditions
    console.log('Snow and mountain conditions');
    {
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } } });
      await page.goto(BASE);
      await loaded(page);
      check(await page.locator('.now .nowcast').count() === 0, 'on a dry day there is no rain note');
      check(await page.locator('[data-tile="snow"]').count() === 0, 'the Snow tile starts switched off');
      await page.click('#settings-btn');
      await page.click('#tiles-list label:has(input[data-id="snow"])');
      await page.click('#graphs-list label:has(input[data-id="snowdepth"])');
      await page.click('#graphs-list label:has(input[data-id="freeze"])');
      const expect = () => page.evaluate(async () => {
        const { nowIndex } = await import('./js/weather.js');
        const { fmtSnow, fmtElevation } = await import('./js/format.js');
        const v = window.__wx.state.view, u = window.__wx.state.units, H = v.hourly;
        const i = nowIndex(H);
        let n = 0;
        for (let k = i + 1; k <= i + 24 && k < H.time.length; k++) n += H.snowfall[k] ?? 0;
        return {
          depth: fmtSnow(H.snowDepth[i], u), next: fmtSnow(n, u), freeze: fmtElevation(H.freezeLevel[i], u), elev: fmtElevation(v.elevation, u),
          tile: document.querySelector('[data-tile="snow"]').innerText.replace(/\s+/g, ' '),
          titles: [...document.querySelectorAll('#graph .mg-title')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
          newSnow: [...document.querySelectorAll('#graph .mg-newsnow')].map((e) => e.textContent),
          snowDays: v.daily.filter((d) => d.snowSum > 0.1 && d.date >= v.daily[v.todayIdx].date && d.date < v.daily[v.todayIdx].date + 7 * 864e5).length,
          elevLine: document.querySelectorAll('#graph .mg-elev').length,
        };
      });
      const us = await expect();
      const [n1, u1] = us.depth.split(' ');
      check(us.tile.includes(`${n1} ${u1}`) && us.tile.includes(`New 24 h: ${us.next}`) && us.tile.includes(`Freezing level ${us.freeze}`), `Snow tile: depth, new snow in 24 h and freezing level (${us.tile})`);
      check(us.titles.some((t) => t.startsWith('Snow depth (in)')) && us.titles.some((t) => t.startsWith('Freezing level (ft)') && t.includes(`This place ${us.elev}`)) && us.elevLine === 1,
        `Snow depth and Freezing level graphs, with a dashed line at this place's elevation (${us.elev})`);
      check(us.newSnow.length > 0 && us.newSnow.length <= us.snowDays && us.newSnow.every((t) => /^\+\d+(\.\d)? in$/.test(t)), `each snowy day shows its new snow (${us.newSnow.join(', ')})`);
      await openDetails(page);
      const ro = await page.evaluate(() => { window.__wx.state.graph.select(30); return document.querySelector('#graph .mg-readout').innerText.replace(/\s+/g, ' '); });
      check(ro.includes('Snow depth') && ro.includes('Freezing level'), 'tapping the graph reads snow depth and freezing level');
      await shot(page, 'snow');
      await page.click('[data-preset="metric"]');
      const mt = await expect();
      check(mt.tile.includes(`New 24 h: ${mt.next}`) && mt.next.endsWith(' cm') && mt.freeze.endsWith(' m') && mt.titles.some((t) => t.startsWith('Snow depth (cm)')) && mt.titles.some((t) => t.startsWith('Freezing level (m)')),
        `metric units: cm and m (${mt.tile})`);
      await page.click('#graphs-list label:has(input[data-id="snowdepth"])');
      await page.click('#graphs-list label:has(input[data-id="freeze"])');
      const ro2 = await page.evaluate(() => document.querySelector('#graph .mg-readout').innerText);
      check(!ro2.includes('Snow depth') && !ro2.includes('Freezing level'), 'their readout entries go away when the graphs are off');
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();
    }

    // Fixes from the design critique (Dec 2026)
    console.log('Design critique fixes');
    {
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, nearStation: true });
      await page.goto(BASE);
      await loaded(page);
      await page.waitForFunction(() => window.__wx.state.model?.nwsStatus === 'ok');
      // #1 The same numbers everywhere
      const nums = await page.evaluate(async () => {
        const { convTemp } = await import('./js/format.js');
        const v = window.__wx.state.view, u = window.__wx.state.units;
        const days = v.daily.slice(v.todayIdx, v.todayIdx + 7);
        const r = (c) => String(Math.round(convTemp(c, u)));
        const list = [...document.querySelectorAll('.day')].map((d) => [d.querySelector('.day-hi').textContent.replace('°', ''), d.querySelector('.day-lo').textContent.replace('°', '')]);
        const graphHi = [...document.querySelectorAll('#graph .mg-hi')].map((e) => e.textContent);
        const graphLo = [...document.querySelectorAll('#graph .mg-lo')].map((e) => e.textContent);
        return {
          listOk: list.every(([hi, lo], k) => hi === r(days[k].high) && lo === r(days[k].low)),
          graphOk: graphHi.length >= 6 && graphHi.every((t) => days.some((d) => r(d.high) === t)) && graphHi.every((t, k) => t === r(days[k].high)),
          loOk: graphLo.every((t) => days.some((d) => r(d.low) === t)),
          graphHi: graphHi.join(' '), listHi: list.map((x) => x[0]).join(' '),
        };
      });
      check(nums.listOk && nums.graphOk && nums.loOk, `the graph's daily highs and lows are the 7-day list's numbers (graph ${nums.graphHi} · list ${nums.listHi})`);
      const nowRo = await page.evaluate(async () => {
        const { fmtWind, fmtTemp, compass } = await import('./js/format.js');
        const { nowIndex } = await import('./js/weather.js');
        const v = window.__wx.state.view, u = window.__wx.state.units, c = v.current;
        const ro = () => document.querySelector('#graph .mg-readout').textContent.replace(/\s+/g, '');
        const atNow = ro();
        const g = window.__wx.state.graph;
        const i0 = v.hourly.time.findIndex((t) => t >= v.daily[v.todayIdx].date);
        const k = g.selected + 5;
        g.select(k);
        const H = v.hourly, i = i0 + k;
        return {
          atNow, later: ro(), source: c.source,
          wantNow: [`Temp ${fmtTemp(c.tempC, u)}`, `Wind ${fmtWind(c.windKmh, u)} ${compass(c.windDir)}`, `Gusts ${fmtWind(c.gustKmh, u)}`],
          wantLater: [`Temp ${fmtTemp(H.temp[i], u)}`, `Wind ${fmtWind(H.wind[i], u)} ${compass(H.windDir[i])}`],
          tile: document.querySelector('.now-temp').textContent,
        };
      });
      const ns = (x) => x.replace(/\s+/g, '');
      check(nowRo.source === 'NWS' && nowRo.wantNow.every((w) => nowRo.atNow.includes(ns(w))) && nowRo.atNow.includes(`Temp${nowRo.tile}`),
        `at "Now" the graph reads the same station values as the tiles (${nowRo.wantNow.join(', ')})`);
      check(nowRo.wantLater.every((w) => nowRo.later.includes(ns(w))), `other hours read the forecast (${nowRo.wantLater.join(', ')})`);
      // #2 Hidden taps
      const chev = await page.evaluate(() => ({ rows: document.querySelectorAll('.day').length, chevs: document.querySelectorAll('.day-row .day-chev svg').length }));
      check(chev.rows === 7 && chev.chevs === 7, 'every 7-day row has a chevron');
      await page.click('.day-row >> nth=1');
      await page.waitForTimeout(350); // let the chevron finish turning
      const turned = await page.evaluate(() => getComputedStyle(document.querySelectorAll('.day-chev')[1]).transform);
      check(turned !== 'none' && (await page.locator('.day-row >> nth=1').getAttribute('aria-expanded')) === 'true', `its chevron turns when the day opens (${turned})`);
      const fade = () => page.evaluate(() => !document.querySelector('#graph .mg-fade').hidden);
      check(await fade(), 'the graph fades at the right edge while there is more to scroll to');
      await page.evaluate(() => { const sc = document.querySelector('#graph .mg-scroll'); sc.scrollLeft = sc.scrollWidth; });
      await page.waitForTimeout(150);
      check(!(await fade()), 'the fade goes away at the end of the graph');
      check(await page.locator('#graph-tip').isVisible() && (await text(page, '#graph-tip')).includes('Tap the graph'), 'a hint explains tapping and swiping the graph on first visit');
      await page.locator('#graph .mg-scroll').click({ position: { x: 60, y: 200 } });
      check(!(await page.locator('#graph-tip').isVisible()), 'the hint goes away after the first tap on the graph');
      // #3 Graph labels
      const gl = await page.evaluate(() => {
        const titles = [...document.querySelectorAll('#graph .mg-title')].map((e) => ({ text: e.textContent, top: parseFloat(e.style.top), h: e.offsetHeight }));
        const key = document.querySelector('#graph .mg-key');
        const keyFits = !!key && key.scrollWidth <= key.clientWidth + 1;
        const pr = titles.find((t) => t.text.startsWith('Precip')), next = titles[titles.indexOf(pr) + 1];
        const ticks = [...document.querySelectorAll('#graph .mg-axis .mg-tick')].map((t) => ({ text: t.textContent, y: Number(t.getAttribute('y')) }));
        const precipTicks = ticks.filter((t) => t.y > pr.top && t.y < next.top && !/High|Mid|Low|Cloud|Chance/.test(t.text)).map((t) => t.text);
        const nowLines = [...document.querySelectorAll('#graph .mg-now')].map((l) => [Number(l.getAttribute('y1')), Number(l.getAttribute('y2'))]);
        const crossesTitle = nowLines.some(([a, b]) => titles.some((t) => a < t.top + t.h && b > t.top));
        // Pressure line's vertical spread vs the pressure axis
        const pt = titles.find((t) => t.text.startsWith('Pressure (')), pn = titles[titles.indexOf(pt) + 1];
        const pTicks = ticks.filter((t) => t.y > pt.top && (!pn || t.y < pn.top)).map((t) => t.y);
        const ys = [...document.querySelector('#graph .mg-press').getAttribute('d').matchAll(/[ML][\d.]+ ([\d.]+)/g)].map((m) => Number(m[1]));
        return {
          key: pr.text, keyFits, precipTicks: precipTicks.join(' '), panels: titles.length, nowLines: nowLines.length, crossesTitle,
          spread: (Math.max(...ys) - Math.min(...ys)) / (Math.max(...pTicks) - Math.min(...pTicks)),
        };
      });
      check(gl.key.includes('Cloud cover') && gl.key.includes('★') && gl.keyFits, `the precipitation key explains cloud cover and the snow star, and fits on a phone (${gl.key.replace(/\s+/g, ' ')})`);
      check(gl.precipTicks.split(' ')[0] === '0', `the precipitation axis starts at 0 (${gl.precipTicks})`);
      check(gl.spread >= 0.5, `the pressure scale fits the data: the line uses ${Math.round(gl.spread * 100)}% of the panel height`);
      check(gl.nowLines === gl.panels && !gl.crossesTitle, `the "now" line is drawn in each of the ${gl.panels} panels and never through a title`);
      // #5 Source of "now", and #6 gusts only when they matter
      check(/^Station KGNB, /.test(await text(page, '.now-source')), 'the source line names the NWS station');
      const gusts = await page.evaluate(async () => {
        const { nowHtml } = await import('./js/sections/now.js');
        const v = window.__wx.state.view, u = window.__wx.state.units, tiles = [{ id: 'wind', visible: true }];
        const tile = (wind, gust) => { const d = document.createElement('div'); d.innerHTML = nowHtml({ ...v, current: { ...v.current, windKmh: wind, gustKmh: gust } }, { units: u, tiles }); return d.querySelector('[data-tile="wind"]').textContent; };
        return { close: tile(10, 16), far: tile(10, 30) };
      });
      check(!gusts.close.includes('Gusts') && gusts.far.includes('Gusts'), 'gusts show only when they are at least 5 mph (8 km/h) above the wind');
      // #7 Radar controls
      await page.locator('.radar-card').scrollIntoViewIfNeeded();
      check(!(await page.locator('.radar .leaflet-control-zoom').isVisible()), 'the inline radar has no +/− buttons');
      const sizes = await page.$$eval('.radar-play, .radar-expand', (els) => els.map((e) => [e.offsetWidth, e.offsetHeight]));
      check(sizes.every(([w, h]) => w >= 44 && h >= 44), `radar buttons are at least 44×44 px (${sizes.map((x) => x.join('×')).join(', ')})`);
      await page.locator('.radar-map').click({ position: { x: 150, y: 120 } });
      check(await page.locator('.radar.is-full').count() === 1, 'tapping the inline map opens the radar full screen');
      const zoom = await page.$$eval('.radar .leaflet-control-zoom a', (els) => els.map((e) => [e.offsetWidth, e.offsetHeight]));
      check(zoom.length === 2 && zoom.every(([w, h]) => w >= 44 && h >= 44), `full screen has +/− at 44 px (${zoom.map((x) => x.join('×')).join(', ')})`);
      await page.keyboard.press('Escape');
      await page.reload();
      await loaded(page);
      check(!(await page.locator('#graph-tip').isVisible()), 'the graph hint stays gone after a reload');
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();
    }
    {
      // #4 Install steps for each platform, and #8 the desktop header
      const steps = {};
      for (const [name, device, viewport] of [['iPhone', 'iPhone 13'], ['Android', 'Pixel 7'], ['desktop', 'Desktop Chrome', { width: 1440, height: 900 }]]) {
        const { page, errors, context } = await newPage(browser, { device, viewport });
        await page.goto(BASE);
        await page.waitForSelector('#welcome-install');
        const link = await text(page, '#welcome-install');
        await page.click('#welcome-install');
        steps[name] = { link, body: await text(page, '#install-dialog'), errors };
        if (name === 'desktop') {
          await page.keyboard.press('Escape');
          await page.evaluate(() => { localStorage.setItem('wx.last', JSON.stringify({ type: 'place', place: { name: 'Georgetown', admin1: 'Colorado', country: 'United States', countryCode: 'US', lat: 39.7061, lon: -105.6975, elevation: 2597 } })); });
          await page.reload();
          await loaded(page);
          steps.header = await page.evaluate(() => {
            const card = document.querySelector('.now.panel').getBoundingClientRect();
            const name = document.querySelector('.loc-name').getBoundingClientRect();
            const gear = document.querySelector('#settings-btn').getBoundingClientRect();
            return { left: Math.round(name.left - card.left), right: Math.round(card.right - gear.right) };
          });
        }
        await context.close();
      }
      check(steps.iPhone.body.includes('Safari') && steps.iPhone.body.includes('Add to Home Screen'), 'iPhone visitors get the Safari steps');
      check(steps.Android.body.includes('Chrome') && steps.Android.body.includes('⋮') && !steps.Android.body.includes('Safari') && steps.Android.link.includes('Home Screen'), 'Android visitors get the Chrome steps, with no mention of Safari');
      check(steps.desktop.body.includes('Install Fairweather') && steps.desktop.body.includes('address bar') && !steps.desktop.body.includes('iPhone') && steps.desktop.link.includes('this computer'), 'desktop visitors get the Chrome/Edge install steps');
      check(Math.abs(steps.header.left) <= 2 && steps.header.right >= -2 && steps.header.right <= 6, `at 1440 px the header lines up with the content column (place name ${steps.header.left} px, gear ${steps.header.right} px from the column's edges)`);
      const errs = Object.values(steps).flatMap((x) => x.errors || []);
      check(errs.length === 0, `no page errors${errs.length ? `: ${errs.join(' | ')}` : ''}`);
    }
    {
      // Install steps in Settings: for this device, the same steps as the welcome dialog, and none once installed
      const got = {};
      for (const [name, device, viewport] of [['iPhone', 'iPhone 13'], ['Android', 'Pixel 7'], ['desktop', 'Desktop Chrome', { width: 1440, height: 900 }]]) {
        const { page, errors, context } = await newPage(browser, { device, viewport });
        await page.goto(BASE);
        await page.waitForSelector('#welcome-install');
        await page.click('#settings-btn');
        await page.waitForSelector('#settings.is-open');
        const fold = await page.evaluate(() => {
          const b = document.querySelector('.install-toggle');
          const vis = (el) => !!el && el.offsetParent !== null;
          return { expanded: b.getAttribute('aria-expanded'), title: vis(b.querySelector('.row-title')), steps: vis(document.querySelector('#install-steps')), chev: !!b.querySelector('.conn-chev svg'), h: b.offsetHeight };
        });
        got[name] = { fold };
        await page.click('.install-toggle');
        await page.waitForTimeout(300);
        got[name].open = await page.evaluate(() => ({ expanded: document.querySelector('.install-toggle').getAttribute('aria-expanded'), steps: document.querySelector('#install-steps').offsetParent !== null, turn: getComputedStyle(document.querySelector('.install-toggle .conn-chev')).transform }));
        const inSettings = await page.$$eval('#install-section .install-steps li', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
        Object.assign(got[name], { body: await text(page, '#install-section'), inSettings, heading: await page.locator('#install-section h3').innerText(), errors });
        if (name === 'iPhone') {
          const above = await page.evaluate(() => document.querySelector('#install-section').getBoundingClientRect().top < document.querySelector('#about').getBoundingClientRect().top);
          await page.focus('.install-toggle');
          await page.keyboard.press('Enter');
          got.iPhone.enter = await page.getAttribute('.install-toggle', 'aria-expanded');
          await page.click('.install-toggle'); // open again, then leave Settings and come back
          await page.click('#settings-done');
          await page.waitForSelector('#settings', { state: 'hidden' });
          await page.click('#settings-btn');
          await page.waitForSelector('#settings.is-open');
          got.iPhone.reopened = await page.getAttribute('.install-toggle', 'aria-expanded');
          await page.click('#settings-done');
          await page.waitForSelector('#settings', { state: 'hidden' });
          await page.click('#welcome-install');
          const inDialog = await page.$$eval('#install-dialog .install-steps li', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
          got.iPhone.same = JSON.stringify(inDialog) === JSON.stringify(inSettings) && inDialog.length === 4;
          got.iPhone.above = above;
        }
        await context.close();
      }
      check(Object.values(got).every((g) => g.fold.expanded === 'false' && g.fold.title && !g.fold.steps && g.fold.chev && g.fold.h >= 44), 'the install steps are folded away by default: only the title and a chevron show');
      check(Object.values(got).every((g) => g.open.expanded === 'true' && g.open.steps && g.open.turn !== 'none'), 'tapping the row shows the steps and turns the chevron');
      check(got.iPhone.heading === 'Install' && got.iPhone.body.includes('Safari') && got.iPhone.body.includes('Add to Home Screen') && got.iPhone.body.includes('Open as Web App'), 'Settings shows the Safari install steps on an iPhone');
      check(got.iPhone.enter === 'false' && got.iPhone.reopened === 'false', 'Enter folds the steps away again, and reopening Settings starts folded away');
      check(got.iPhone.same && got.iPhone.above, 'they are the same steps as the welcome dialog, and sit above About');
      check(got.Android.body.includes('Chrome') && got.Android.body.includes('⋮') && !got.Android.body.includes('Safari'), 'Settings shows the Chrome steps on Android');
      check(got.desktop.body.includes('Install Fairweather') && got.desktop.body.includes('address bar') && !got.desktop.body.includes('iPhone'), 'Settings shows the Chrome/Edge steps on a computer');
      {
        const { page, errors, context } = await newPage(browser, {});
        await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true })); // opened from the Home Screen
        await page.goto(BASE);
        await page.waitForSelector('#welcome-locate');
        await page.click('#settings-btn');
        await page.waitForSelector('#settings.is-open');
        check(await page.locator('#install-section').innerText() === '' && await page.locator('#install-section h3').count() === 0, 'no install steps in Settings when already opened from the Home Screen');
        const errs2 = [...errors, ...Object.values(got).flatMap((x) => x.errors || [])];
        check(errs2.length === 0, `no page errors${errs2.length ? `: ${errs2.join(' | ')}` : ''}`);
        await context.close();
      }
    }

    // Share button next to Support
    console.log('Share button');
    {
      const PUBLIC = 'https://aarnrssll.github.io/Fairweather/';
      const scenarios = {
        sheet: () => { window.__shared = []; Object.defineProperty(navigator, 'share', { value: async (d) => { window.__shared.push(d); }, configurable: true }); },
        cancel: () => { Object.defineProperty(navigator, 'share', { value: async () => { throw new DOMException('cancelled', 'AbortError'); }, configurable: true }); },
        clip: () => { window.__copied = []; Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); } }, configurable: true }); },
        none: () => { Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }); },
      };
      const got = {};
      for (const [name, init] of Object.entries(scenarios)) {
        const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, nearStation: true });
        await page.addInitScript(init);
        await page.goto(BASE);
        await loaded(page);
        const btn = page.locator('.foot .share-btn');
        got[name] = { errors, count: await btn.count() };
        if (got[name].count) {
          got[name].row = await page.evaluate(() => {
            const a = document.querySelector('.foot .support-link:not(.share-btn)').getBoundingClientRect();
            const b = document.querySelector('.foot .share-btn').getBoundingClientRect();
            return { sameRow: Math.abs(a.top - b.top) < 2, h: Math.round(b.height), hSupport: Math.round(a.height), last: document.querySelector('#content').lastElementChild.contains(document.querySelector('.share-btn')) };
          });
          got[name].before = (await btn.innerText()).trim();
          await btn.click();
          await page.waitForTimeout(50);
          got[name].after = (await btn.innerText()).trim();
          got[name].shared = await page.evaluate(() => window.__shared || null);
          got[name].copied = await page.evaluate(() => window.__copied || null);
          if (name === 'clip') {
            await page.clock.fastForward(2500);
            got[name].later = (await btn.innerText()).trim();
          }
          if (name === 'sheet') await shot(page, 'share-footer');
        }
        await context.close();
      }
      const s = got.sheet;
      check(s.count === 1 && s.before === 'Share' && s.row.sameRow && s.row.h === s.row.hSupport && s.row.last, 'a Share button sits beside the Support button, the same size, at the bottom of the main screen');
      check(s.shared?.length === 1 && s.shared[0].url === PUBLIC && s.shared[0].title === 'Fairweather' && /free weather app/i.test(s.shared[0].text) && s.after === 'Share', 'Share opens the share sheet with the app name, a line about it and the public link');
      check(got.cancel.count === 1 && got.cancel.after === 'Share', 'dismissing the share sheet shows nothing');
      check(got.clip.count === 1 && got.clip.copied?.[0] === PUBLIC && got.clip.after === 'Link copied' && got.clip.later === 'Share', 'with no share sheet, Share copies the link and says so for a moment');
      check(got.none.count === 0, 'with no share sheet and no clipboard there is no Share button');
      const errsS = Object.values(got).flatMap((x) => x.errors);
      check(errsS.length === 0, `no page errors${errsS.length ? `: ${errsS.join(' | ')}` : ''}`);
    }

    // The "Weather instrument" design
    console.log('Weather instrument design');
    {
      const fontFiles = readdirSync(path.join(ROOT, 'vendor/fonts')).filter((f) => f.endsWith('.woff2'));
      const swText = readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
      check(fontFiles.length === 5 && fontFiles.every((f) => swText.includes(`'./vendor/fonts/${f}'`)), `the app's fonts are saved for offline use (${fontFiles.length} files)`);
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, nearStation: true });
      await page.goto(BASE);
      await loaded(page);
      const look = await page.evaluate(async () => {
        await document.fonts.ready;
        const fam = (sel) => getComputedStyle(document.querySelector(sel)).fontFamily;
        const upper = [...document.querySelectorAll('body *')].filter((e) => getComputedStyle(e).textTransform === 'uppercase').map((e) => e.className || e.tagName);
        return {
          fonts: document.fonts.check('500 104px "Barlow Condensed"') && document.fonts.check('400 16px "Barlow"'),
          tempFont: fam('.now-temp'), bodyFont: fam('body'),
          upper: upper.slice(0, 5), headings: [...document.querySelectorAll('.section > h2, .section .card-head h2')].map((h) => h.textContent),
          dots: (document.querySelector('.now').textContent + document.querySelector('.foot').textContent).includes('·'),
          cards: document.querySelectorAll('.card').length,
          tiles: [...document.querySelectorAll('.now [data-tile]')].map((t) => t.dataset.tile).join(','),
        };
      });
      check(look.fonts && look.tempFont.startsWith('"Barlow Condensed"') && look.bodyFont.startsWith('Barlow'), `Barlow for text and Barlow Condensed for the big numbers are loaded (${look.tempFont.split(',')[0]})`);
      const axis = await page.evaluate(() => {
        const svg = document.querySelector('#graph .mg-axis').getBoundingClientRect();
        const ticks = [...document.querySelectorAll('#graph .mg-axis .mg-tick')];
        const fam = (sel) => getComputedStyle(document.querySelector(sel)).fontFamily;
        return { tick: fam('#graph .mg-tick'), hour: fam('#graph .mg-hour'), hilo: fam('#graph .mg-hilo'), fits: ticks.every((t) => t.getBoundingClientRect().left >= svg.left - 0.5), width: Math.round(svg.width) };
      });
      check(axis.tick.startsWith('"Barlow Condensed"') && axis.hour.startsWith('"Barlow Condensed"') && axis.hilo.startsWith('"Barlow Condensed"'), `the graph's numbers use Barlow Condensed (${axis.tick.split(',')[0]})`);
      check(axis.fits, `every y-axis label fits inside the axis column (${axis.width} px wide)`);
      check(look.upper.length === 0, `nothing is set in ALL CAPS${look.upper.length ? ` (${look.upper.join(', ')})` : ''}`);
      check(look.headings.join(',') === 'Next 7 days,Forecast graph,Radar' && look.cards === 0, `sections have sentence-case headings and no card boxes (${look.headings.join(', ')})`);
      check(!look.dots, 'no "·" strings in the current conditions or the footer');
      check(look.tiles === 'wind,humidity,pressure,aqi,uv,sun', `the readouts follow the tile settings (${look.tiles})`);
      // Contrast of the text colors, in both themes
      const contrast = await page.evaluate(() => {
        const rgb = (hex) => { const n = parseInt(hex.trim().slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
        const lum = (c) => { const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
        const out = {};
        for (const theme of ['light', 'dark']) {
          document.documentElement.dataset.theme = theme;
          const v = (n) => getComputedStyle(document.documentElement).getPropertyValue(n);
          const pairs = [['--text-primary', '--page'], ['--text-secondary', '--page'], ['--text-primary', '--surface-2'], ['--text-secondary', '--surface-2'], ['--accent', '--page'], ['--on-accent', '--accent']];
          out[theme] = pairs.map(([f, b]) => [`${f} on ${b}`, Math.round(ratio(v(f), v(b)) * 10) / 10]);
        }
        delete document.documentElement.dataset.theme;
        return out;
      });
      for (const [theme, pairs] of Object.entries(contrast)) {
        const low = pairs.filter(([, r]) => r < 4.5);
        check(low.length === 0, `${theme === 'light' ? 'Ocean' : 'Midnight'}: every text color reaches 4.5:1 (lowest ${Math.min(...pairs.map(([, r]) => r))}:1)${low.length ? ` — ${low.map((x) => x.join(' ')).join(', ')}` : ''}`);
      }
      // Isobars behind the temperature
      const iso = await page.evaluate(async () => {
        const { isobarSpacing } = await import('./js/sections/now.js');
        const v = window.__wx.state.view;
        const svg = document.querySelector('.now .now-isobars');
        return {
          hidden: svg.getAttribute('aria-hidden') === 'true', lines: svg.querySelectorAll('.isobar-lines path').length,
          text: svg.querySelectorAll('text').length,
          gap: Number(svg.dataset.gap), wantGap: isobarSpacing(v.current.pressureTrend?.change),
          steady: isobarSpacing(0.3), fast: isobarSpacing(6), none: isobarSpacing(null),
        };
      });
      check(iso.hidden && iso.lines >= 4 && iso.text === 0, `isobars run behind the temperature, without a label, hidden from screen readers (${iso.lines} lines)`);
      check(iso.gap === iso.wantGap && iso.fast < iso.steady && iso.fast >= 12 && iso.steady <= 34, `their spacing follows the 3-hour pressure change: wide when steady (${iso.steady}), tight when fast (${iso.fast})`);
      await shot(page, 'instrument');
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();
    }

    // Forecast confidence band: "Range of model runs" on the Temperature graph
    console.log('Forecast confidence band');
    {
      const layoutWith = (band, more = {}, shown = ['temp']) => ({
        sections: [{ id: 'daily', visible: true }, { id: 'graph', visible: true }, { id: 'radar', visible: false }],
        tiles: ['wind', 'humidity', 'pressure', 'aqi', 'uv', 'sun', 'snow'].map((id) => ({ id, visible: id !== 'snow' })),
        graphs: ['temp', 'precip', 'wind', 'pressure', 'humidity', 'uv', 'ptrend', 'snowdepth', 'freeze'].map((id) => ({ id, visible: shown.includes(id) })),
        graphDays: 7, graphExtras: { feels: false, pop: false, band, ...more },
      });
      const waitFor = async (fn, ms = 8000) => { for (let t = 0; t < ms && !(await fn()); t += 100) await new Promise((r) => setTimeout(r, 100)); };
      const ensSeen = [];
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN }, 'wx.layout': layoutWith(false) }, ensSeen });
      await page.goto(BASE);
      await loaded(page);
      await page.waitForTimeout(600);
      check(ensSeen.length === 0 && await page.locator('#graph .mg-band').count() === 0, 'by default nothing is requested from the ensemble service and no band is drawn');

      // The maths, on a real recorded response and on made-up runs
      const pure = await page.evaluate(async (real) => {
        const E = await import('./js/ensemble.js');
        const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
        const runs = (n, f) => ({ hourly: { time: [0, 3600], ...Object.fromEntries(Array.from({ length: n }, (_, i) => [i === 0 ? 'temperature_2m' : `temperature_2m_member${String(i).padStart(2, '0')}`, [f(i), f(i)]])) } });
        const T = 'temperature_2m';
        const sp = E.spreadFromEnsemble(real, [T], 123);
        const tv = sp.vars[T];
        const width = tv.hi.map((h, i) => h - tv.lo[i]);
        const ten = E.spreadFromEnsemble(runs(10, (i) => i));
        return {
          n: sp.time.length, members: sp.members, model: sp.model, fetchedAt: sp.fetchedAt,
          straddles: tv.lo.every((v, i) => v <= 0 && tv.hi[i] >= 0 && Math.abs(v) < 30 && tv.hi[i] < 30), early: mean(width.slice(0, 24)), later: mean(width.slice(48)),
          pct: [E.percentile([1, 2, 3, 4, 5], 0.5), E.percentile([1, 2, 3, 4], 0.5), E.percentile([0, 10], 0.1)],
          few: E.spreadFromEnsemble(runs(9, (i) => i)), ten: [ten.vars[T].lo[0], ten.vars[T].hi[0]],
          unitF: E.deltaToUnit(5, { temp: 'F' }), unitC: E.deltaToUnit(5, { temp: 'C' }),
          bad: [E.spreadFromEnsemble(null), E.spreadFromEnsemble({ hourly: { time: [0] } })],
          url: E.spreadUrl({ lat: 39.7061, lon: -105.6975, elevation: 2597 }),
        };
      }, fx('om-ensemble-gfs025.json'));
      check(pure.n === 72 && pure.members === 31 && pure.model === 'gfs025' && pure.fetchedAt === 123 && pure.straddles,
        `a real recorded ensemble response becomes a compact spread: 72 hours from ${pure.members} runs, the low edge below the median and the high edge above`);
      check(pure.later > pure.early, `the real spread is wider later than at the start (${pure.early.toFixed(1)} → ${pure.later.toFixed(1)} °C wide)`);
      check(pure.pct.join() === '3,2.5,1' && pure.few === null && pure.ten.join() === '-3.6,3.6' && pure.bad.every((x) => x === null),
        'percentiles interpolate; an hour with fewer than 10 runs is left out; empty answers give nothing');
      check(pure.unitF === 9 && pure.unitC === 5, 'a temperature difference converts to °F as ×9/5, without the +32');
      check(pure.url.startsWith('https://ensemble-api.open-meteo.com/v1/ensemble?') && pure.url.includes('hourly=temperature_2m') && pure.url.includes('models=gfs025') && pure.url.includes('forecast_days=10') && pure.url.includes('elevation=2597'),
        'the request asks only for temperature from the GFS ensemble, 10 days, at the place’s altitude');

      // Switch it on in Settings
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      check((await page.locator('#graph-extras input[data-extra="band"]').isChecked()) === false && (await text(page, '#graph-extras')).includes('Range of model runs'), 'Settings offers "Range of model runs", switched off');
      await page.click('#graph-extras label:has(input[data-extra="band"])');
      await page.click('#settings-done');
      await page.waitForFunction(() => document.querySelector('#graph .mg-band'), null, { timeout: 10000 });
      check(ensSeen.length === 1 && ensSeen[0].hourly === 'temperature_2m' && ensSeen[0].models === 'gfs025' && ensSeen[0].forecast_days === '10' && ensSeen[0].timeformat === 'unixtime' && ensSeen[0].elevation === '2597',
        `switching it on makes one request (${ensSeen.length}) for temperature, the GFS ensemble and 10 days, at the place’s altitude`);
      const b = await page.evaluate(() => {
        const g = window.__wx.state.graph;
        const rows = [];
        for (let k = 0; k < g.hours; k++) { const r = g.bandAt(k); if (r) rows.push({ k, ...r }); }
        const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
        const width = (from, to) => mean(rows.filter((r) => r.k >= from && r.k < to).map((r) => r.hi - r.lo));
        const ticks = [...document.querySelectorAll('#graph .mg-axis .mg-tick')].map((t) => parseFloat(t.textContent)).filter(Number.isFinite);
        return {
          hours: g.hours, covered: rows.length, around: rows.every((r) => r.lo < r.line && r.line < r.hi), day1: width(24, 48), day6: width(144, 168),
          topTick: Math.max(...ticks), bottomTick: Math.min(...ticks), maxHi: Math.max(...rows.map((r) => r.hi)), minLo: Math.min(...rows.map((r) => r.lo)),
          title: document.querySelector('#graph .mg-title').textContent.replace(/\s+/g, ' '), paths: document.querySelectorAll('#graph .mg-band').length,
        };
      });
      check(b.covered === b.hours && b.around, `the band covers every hour of the graph (${b.covered} of ${b.hours}), and at each hour the line is between its edges`);
      check(b.day6 > 2 * b.day1, `it is narrow tomorrow and wide later in the week (${b.day1.toFixed(1)}° → ${b.day6.toFixed(1)}° wide)`);
      check(b.topTick >= b.maxHi && b.bottomTick <= b.minLo, `the temperature scale grows to include the band (${b.bottomTick}° to ${b.topTick}° for a band of ${b.minLo.toFixed(0)}° to ${b.maxHi.toFixed(0)}°)`);
      check(b.title.includes('Range of model runs') && b.paths === 1, `the legend names it ("${b.title}")`);
      const ro = await page.evaluate(() => {
        const g = window.__wx.state.graph;
        g.select(30);
        const r = g.bandAt(30);
        return { text: document.querySelector('#graph .mg-readout').textContent.replace(/\s+/g, ''), want: `Range${Math.round(r.lo)}–${Math.round(r.hi)}°` };
      });
      check(ro.text.includes(ro.want), `tapping an hour reads its range (${ro.want})`);
      // Metric: the same band, in °C degrees (a °F difference is ×1.8 of a °C difference)
      const widthAt = () => page.evaluate(() => { const r = window.__wx.state.graph.bandAt(100); return r.hi - r.lo; });
      const wF = await widthAt();
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      await page.click('[data-preset="metric"]');
      await page.click('#settings-done');
      const wC = await widthAt();
      check(Math.abs(wF / wC - 1.8) < 0.01, `in metric the band is the same size in °C (${wF.toFixed(1)}°F wide = ${wC.toFixed(1)}°C wide)`);
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      await page.click('[data-preset="us"]');
      await page.click('#settings-done');

      // Saved with the forecast, and fetched at most every 6 hours
      const saved = await page.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('wx.data.')); return JSON.parse(localStorage.getItem(k)).spread?.members; });
      check(saved === 31, 'the spread is saved with the forecast');
      await page.evaluate(() => window.__wx.refresh());
      await page.waitForFunction(() => !window.__wx.state.loading);
      await page.waitForTimeout(400);
      check(ensSeen.length === 1 && await page.locator('#graph .mg-band').count() === 1, `refreshing the forecast keeps the band and makes no new request (${ensSeen.length} so far)`);
      await page.evaluate(() => { window.__wx.state.model.spread.fetchedAt -= 7 * 3600e3; });
      await page.evaluate(() => window.__wx.refresh());
      await waitFor(() => ensSeen.length >= 2);
      check(ensSeen.length === 2, `once the saved spread is over 6 hours old, the next refresh fetches it again (${ensSeen.length} requests)`);
      await page.reload();
      await loaded(page);
      check(await page.locator('#graph .mg-band').count() === 1 && ensSeen.length === 2, 'after a restart the saved spread draws the band straight away, without a request');
      // Switching it off removes the band and the legend
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      await page.click('#graph-extras label:has(input[data-extra="band"])');
      await page.click('#settings-done');
      check(await page.locator('#graph .mg-band').count() === 0 && !(await text(page, '#graph .mg-title')).includes('Range of model runs') && !(await page.evaluate(() => document.querySelector('#graph .mg-readout').textContent.includes('Range'))), 'switched off again: no band, legend or range reading');
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();

      // The service says "too many requests": the graph is as before, with no band and no message
      {
        const seen = [];
        const r = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN }, 'wx.layout': layoutWith(true) }, ensSeen: seen, ens: 429 });
        await r.page.goto(BASE);
        await loaded(r.page);
        await waitFor(() => seen.length >= 1);
        await r.page.waitForTimeout(600);
        check(seen.length >= 1 && await r.page.locator('#graph .mg-band').count() === 0 && (await text(r.page, '#graph')).includes('Temperature') && !(await text(r.page, '#graph .mg-title')).includes('Range of model runs') && !(await r.page.locator('.empty, .status').allInnerTexts()).join(' ').match(/range|ensemble/i),
          'when the ensemble service answers 429, the graph is as before: no band, no legend, no message');
        check(r.errors.length === 0, `no page errors${r.errors.length ? `: ${r.errors.join(' | ')}` : ''}`);
        await r.context.close();
      }
      // The NWS backup has no ensemble: nothing is requested or drawn
      {
        const seen = [];
        const r = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN }, 'wx.layout': layoutWith(true, { dew: true, bandPressure: true, bandGusts: true }, ['temp', 'wind']) }, ensSeen: seen, omDown: { value: 'network' } });
        await r.page.goto(BASE);
        await loaded(r.page);
        await r.page.waitForFunction(() => window.__wx.state.model?.backup && !window.__wx.state.loading);
        await r.page.waitForTimeout(600);
        check(seen.length === 0 && await r.page.locator('#graph .mg-band').count() === 0, 'while the NWS backup is showing, no ensemble request is made and no band is drawn');
        check(await r.page.locator('#graph .mg-dew').count() === 1, 'the dew point line still draws in the NWS backup (NWS has dew points)');
        await r.context.close();
      }
      // An answer that arrives after you've moved to another place is ignored
      {
        const seen = [];
        const r = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN }, 'wx.favorites': [GEORGETOWN, LONDON], 'wx.layout': layoutWith(true) }, ensSeen: seen, ensDelay: (lat) => (lat > 45 ? 4000 : 700) });
        await r.page.goto(BASE);
        await loaded(r.page);
        await waitFor(() => seen.length >= 1);
        await r.page.evaluate((place) => window.__wx.select({ type: 'place', place }), LONDON);
        await r.page.waitForFunction(() => window.__wx.state.model?.place?.lat > 45 && !window.__wx.state.loading, null, { timeout: 15000 });
        await r.page.waitForTimeout(1800); // Georgetown's answer (700 ms after its request) is in by now; London's is not
        const mid = await r.page.evaluate(() => ({ spread: !!window.__wx.state.model.spread, band: !!document.querySelector('#graph .mg-band') }));
        check(!mid.spread && !mid.band, 'a late answer for the place you left is ignored');
        await r.page.waitForFunction(() => window.__wx.state.model?.spread, null, { timeout: 12000 });
        const own = await r.page.evaluate(() => Math.max(...window.__wx.state.model.spread.vars.temperature_2m.hi.filter((v) => v != null)));
        check(own > 20 && seen.length === 2, `London then gets its own spread (${own.toFixed(0)}° at most above the median; ${seen.length} requests in all)`);
        await r.context.close();
      }
    }

    // Pressure and gust ranges, and the dew point line
    console.log('Pressure and gust ranges, dew point');
    {
      const layout = (extras = {}, shown = ['temp', 'wind', 'pressure']) => ({
        sections: [{ id: 'daily', visible: true }, { id: 'graph', visible: true }, { id: 'radar', visible: false }],
        tiles: ['wind', 'humidity', 'pressure', 'aqi', 'uv', 'sun', 'snow'].map((id) => ({ id, visible: id !== 'snow' })),
        graphs: ['temp', 'precip', 'wind', 'pressure', 'humidity', 'uv', 'ptrend', 'snowdepth', 'freeze'].map((id) => ({ id, visible: shown.includes(id) })),
        graphDays: 7, graphExtras: { feels: false, pop: false, band: false, bandPressure: false, bandGusts: false, dew: false, ...extras },
      });
      const waitFor = async (fn, ms = 8000) => { for (let t = 0; t < ms && !(await fn()); t += 100) await new Promise((r) => setTimeout(r, 100)); };
      const flip = async (page, extra) => {
        await page.click('#settings-btn');
        await page.waitForSelector('#settings.is-open');
        await page.click(`#graph-extras label:has(input[data-extra="${extra}"])`);
        await page.click('#settings-done');
      };
      const ensSeen = [];
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN }, 'wx.layout': layout() }, ensSeen });
      await page.goto(BASE);
      await loaded(page);
      await page.waitForTimeout(500);
      check(ensSeen.length === 0 && await page.locator('#graph .mg-dew').count() === 0 && await page.locator('#graph .mg-band').count() === 0, 'by default: no dew point line, no bands and no ensemble request');
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      const switches = await page.evaluate(() => {
        const labels = [...document.querySelectorAll('#graph-extras label')].map((l) => l.textContent.replace(/\s+/g, ' ').trim());
        return { labels, on: [...document.querySelectorAll('#graph-extras input')].filter((i) => i.checked).length };
      });
      await page.click('#settings-done');
      check(['Dew point on the Temperature graph', 'Range of model runs on the Pressure graph', 'Range of model runs on the Wind graph (gusts)'].every((l) => switches.labels.includes(l)) && switches.on === 0,
        `Settings offers the dew point and the pressure and gust ranges, all switched off (${switches.labels.length} extras)`);

      // The maths, on the real recorded response and on made-up data
      const pure = await page.evaluate(async (real) => {
        const E = await import('./js/ensemble.js');
        const names = ['temperature_2m', 'pressure_msl', 'wind_gusts_10m'];
        const sp = E.spreadFromEnsemble(real, names, 5);
        const old = { time: [0], lo: [-1], hi: [1] }; // a spread saved before several variables were supported
        const lay = { sections: [{ id: 'graph', visible: true }], graphs: [{ id: 'temp', visible: true }, { id: 'wind', visible: true }, { id: 'pressure', visible: false }], graphExtras: { band: true, bandPressure: true, bandGusts: true } };
        return {
          members: sp.members,
          vars: names.map((n) => ({ n, len: sp.vars[n].lo.length, nulls: sp.vars[n].lo.filter((x) => x == null).length, ok: sp.vars[n].lo.every((x, i) => x <= 0 && sp.vars[n].hi[i] >= 0) })),
          old: [E.spreadVar(old, 'temperature_2m')?.lo[0], E.spreadVar(old, 'pressure_msl'), E.spreadHas(old, ['temperature_2m']), E.spreadHas(old, ['temperature_2m', 'pressure_msl'])],
          need: [E.spreadVariablesNeeded(lay).join(), E.spreadVariablesNeeded({ ...lay, sections: [{ id: 'graph', visible: false }] }).join(), E.spreadVariablesNeeded({ ...lay, graphExtras: {} }).join()],
          deltas: [E.deltaFor('pressure_msl', 10, { pressure: 'inHg' }), E.deltaFor('pressure_msl', 10, { pressure: 'hPa' }), E.deltaFor('wind_gusts_10m', 16.09344, { wind: 'mph' }), E.deltaFor('wind_gusts_10m', 10, { wind: 'kmh' }), E.deltaFor('temperature_2m', 5, { temp: 'F' })],
          url: E.spreadUrl({ lat: 39.7, lon: -105.7 }, names),
        };
      }, fx('om-ensemble-gfs025.json'));
      check(pure.members === 31 && pure.vars.every((v) => v.len === 72 && v.nulls === 0 && v.ok), `the real recorded response gives temperature, pressure and gust spreads for 72 hours from ${pure.members} runs, each straddling its median`);
      check(JSON.stringify(pure.old) === '[-1,null,true,false]', 'a spread saved before several variables were supported still reads as the temperature range');
      check(pure.need.join(' | ') === 'temperature_2m,wind_gusts_10m |  | ', `only the ranges that are switched on and whose graph is showing are needed (${pure.need.join(' | ')})`);
      check(Math.abs(pure.deltas[0] - 0.29530) < 0.0005 && pure.deltas[1] === 10 && Math.abs(pure.deltas[2] - 10) < 1e-6 && pure.deltas[3] === 10 && pure.deltas[4] === 9, `differences convert by variable: 10 hPa = ${pure.deltas[0].toFixed(3)} inHg, 16.09 km/h = ${pure.deltas[2].toFixed(1)} mph, 5 °C = ${pure.deltas[4]} °F`);
      check(new URL(pure.url).searchParams.get('hourly') === 'temperature_2m,pressure_msl,wind_gusts_10m', 'one request asks for all the variables');

      // Dew point: a dotted line on the Temperature graph
      await flip(page, 'dew');
      const dew = await page.evaluate(async () => {
        const { fmtTemp } = await import('./js/format.js');
        const v = window.__wx.state.view, u = window.__wx.state.units, H = v.hourly;
        const start = v.daily[v.todayIdx].date;
        const i0 = H.time.findIndex((t) => t >= start);
        const g = window.__wx.state.graph;
        g.select(30);
        const tempTicks = [...document.querySelectorAll('#graph .mg-axis .mg-tick')].map((t) => t.textContent).filter((t) => t.endsWith('°')).map(parseFloat);
        const dewF = Array.from({ length: g.hours }, (_, k) => (H.dew[i0 + k] * 9) / 5 + 32);
        return {
          readout: document.querySelector('#graph .mg-readout').textContent.replace(/\s+/g, ''), want: `Dewpoint${fmtTemp(H.dew[i0 + 30], u)}`.replace(/\s+/g, ''),
          bottom: Math.min(...tempTicks), minDew: Math.min(...dewF), legend: document.querySelector('#graph .mg-title').textContent.replace(/\s+/g, ' '),
          keyLines: document.querySelectorAll('#graph .mg-title .mg-key').length,
        };
      });
      check(await page.locator('#graph .mg-dew').count() === 1 && dew.legend.includes('Dew point') && ensSeen.length === 0, `switching on the dew point draws its line and legend, with no ensemble request ("${dew.legend}")`);
      check(dew.readout.includes(dew.want), `tapping an hour reads its dew point (${dew.want})`);
      check(dew.bottom <= dew.minDew, `the temperature scale grows to include it (down to ${dew.bottom}° for a lowest dew point of ${dew.minDew.toFixed(0)}°)`);
      check(dew.keyLines === 0, 'a single legend entry stays on the title line');
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      await page.click('#graphs-list label:has(input[data-id="humidity"])');
      await page.click('#settings-done');
      const both = await page.evaluate(() => { window.__wx.state.graph.select(30); return (document.querySelector('#graph .mg-readout').textContent.match(/Dew point/g) || []).length; });
      check(both === 1, 'with the Humidity graph also on, the dew point is read once, not twice');
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      await page.click('#graphs-list label:has(input[data-id="humidity"])');
      await page.click('#settings-done');

      // The ranges: one request per change, always for exactly the variables that are needed
      await flip(page, 'band');
      await waitFor(() => ensSeen.length >= 1);
      const reqs = [ensSeen[0]?.hourly];
      await flip(page, 'bandPressure');
      await waitFor(() => ensSeen.length >= 2);
      reqs.push(ensSeen[1]?.hourly);
      await flip(page, 'bandGusts');
      await waitFor(() => ensSeen.length >= 3);
      reqs.push(ensSeen[2]?.hourly);
      await page.waitForFunction(() => document.querySelectorAll('#graph .mg-band').length >= 3, null, { timeout: 8000 });
      check(ensSeen.length === 3 && reqs.join(' | ') === 'temperature_2m | temperature_2m,pressure_msl | temperature_2m,pressure_msl,wind_gusts_10m', `each range switched on makes ONE request for everything needed (${reqs.join(' | ')})`);
      const key = await page.evaluate(() => ({ lines: document.querySelectorAll('#graph .mg-title .mg-key').length, text: document.querySelector('#graph .mg-title .mg-key')?.textContent.replace(/\s+/g, ' ') }));
      check(key.lines === 1 && key.text.includes('Dew point') && key.text.includes('Range of model runs'), `the Temperature legend moves to a second line when it has two entries ("${key.text}")`);

      const shape = await page.evaluate(() => {
        const g = window.__wx.state.graph;
        const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
        const out = {};
        for (const which of ['pressure', 'gusts']) {
          const rows = [];
          for (let k = 0; k < g.hours; k++) { const r = g.bandAt(k, which); if (r) rows.push({ k, ...r }); }
          const width = (a, b) => mean(rows.filter((r) => r.k >= a && r.k < b).map((r) => r.hi - r.lo));
          out[which] = { covered: rows.length, around: rows.every((r) => r.lo <= r.line && r.line <= r.hi), strict: rows.every((r) => r.lo < r.line && r.line < r.hi), minLo: Math.min(...rows.map((r) => r.lo)), maxHi: Math.max(...rows.map((r) => r.hi)), day1: width(24, 48), day6: width(144, 168) };
        }
        g.select(30);
        const pr = g.bandAt(30, 'pressure'), gu = g.bandAt(30, 'gusts');
        const pTicks = [...document.querySelectorAll('#graph .mg-axis .mg-tick')].map((t) => t.textContent).filter((t) => /^\d+\.\d+$/.test(t)).map(parseFloat);
        return {
          ...out, hours: g.hours, pTop: Math.max(...pTicks), pBottom: Math.min(...pTicks),
          readout: document.querySelector('#graph .mg-readout').textContent.replace(/\s+/g, ''),
          wantP: `Range${pr.lo.toFixed(2)}–${pr.hi.toFixed(2)}inHg`, wantG: `Gustrange${Math.round(gu.lo)}–${Math.round(gu.hi)}mph`,
          titles: [...document.querySelectorAll('#graph .mg-title')].map((t) => t.textContent.replace(/\s+/g, ' ')),
        };
      });
      check(shape.pressure.covered === shape.hours && shape.pressure.strict, `the pressure band covers every hour and wraps the pressure line (${shape.pressure.covered} of ${shape.hours} h)`);
      check(shape.pressure.day6 > 2 * shape.pressure.day1, `it is narrow tomorrow and wide later in the week (${shape.pressure.day1.toFixed(2)} → ${shape.pressure.day6.toFixed(2)} inHg wide)`);
      check(shape.pTop >= shape.pressure.maxHi && shape.pBottom <= shape.pressure.minLo, `the pressure scale grows to include it (${shape.pBottom} to ${shape.pTop} inHg)`);
      check(shape.readout.includes(shape.wantP) && shape.titles.some((t) => t.startsWith('Pressure') && t.includes('Range of model runs')), `the pressure legend and tap readout carry it (${shape.wantP})`);
      check(shape.gusts.covered === shape.hours && shape.gusts.around && shape.gusts.minLo >= 0, `the gust band covers every hour, wraps the gust line and never goes below 0 (lowest edge ${shape.gusts.minLo.toFixed(1)} mph)`);
      check(shape.gusts.day6 > 2 * shape.gusts.day1, `the gust band is narrow tomorrow and wide later (${shape.gusts.day1.toFixed(1)} → ${shape.gusts.day6.toFixed(1)} mph wide)`);
      check(shape.readout.includes(shape.wantG) && shape.titles.some((t) => t.startsWith('Wind') && t.includes('Gust range')), `the wind legend and tap readout carry it (${shape.wantG})`);

      // Metric: the same bands in hPa and km/h
      const widths = () => page.evaluate(() => { const g = window.__wx.state.graph; const p = g.bandAt(100, 'pressure'), q = g.bandAt(100, 'gusts'); return [p.hi - p.lo, q.hi - q.lo]; });
      const [pIn, gMph] = await widths();
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      await page.click('[data-preset="metric"]');
      await page.click('#settings-done');
      const [pHpa, gKmh] = await widths();
      check(Math.abs(pHpa / pIn - 33.8639) < 0.02 && Math.abs(gKmh / gMph - 1.609344) < 0.01, `in metric the bands are the same size in hPa and km/h (${pIn.toFixed(2)} inHg = ${pHpa.toFixed(1)} hPa; ${gMph.toFixed(1)} mph = ${gKmh.toFixed(1)} km/h)`);
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      await page.click('[data-preset="us"]');
      await page.click('#settings-done');

      // Covered and fresh: no new request, even after a range is switched off; only what is still needed is asked for later
      await page.evaluate(() => window.__wx.refresh());
      await page.waitForFunction(() => !window.__wx.state.loading);
      await flip(page, 'bandPressure');
      await page.evaluate(() => window.__wx.refresh());
      await page.waitForFunction(() => !window.__wx.state.loading);
      await page.waitForTimeout(400);
      check(ensSeen.length === 3, `a refresh, or switching a range off, makes no new request while the saved spread covers it (${ensSeen.length} requests)`);
      await page.evaluate(() => { window.__wx.state.model.spread.fetchedAt -= 7 * 3600e3; });
      await page.evaluate(() => window.__wx.refresh());
      await waitFor(() => ensSeen.length >= 4);
      check(ensSeen.length === 4 && ensSeen[3].hourly === 'temperature_2m,wind_gusts_10m', `after 6 hours it asks only for the ranges still switched on (${ensSeen[3]?.hourly})`);
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();

      // A range is only fetched while its graph is showing
      for (const [extras, shown, want] of [[{ bandPressure: true, bandGusts: true }, ['temp'], null], [{ band: true, bandPressure: true }, ['temp', 'wind'], 'temperature_2m']]) {
        const seen = [];
        const r = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN }, 'wx.layout': layout(extras, shown) }, ensSeen: seen });
        await r.page.goto(BASE);
        await loaded(r.page);
        await r.page.waitForTimeout(want ? 2500 : 1200);
        check(want === null ? seen.length === 0 : seen.length === 1 && seen[0].hourly === want,
          want === null ? 'ranges for graphs that are hidden are not requested' : `only the range whose graph is showing is requested (${seen[0]?.hourly})`);
        await r.context.close();
      }
    }

    // A phone with a saved 14-day graph (the old maximum)
    console.log('Saved 14-day graph');
    {
      const seenDays = [];
      const { page, errors, context } = await newPage(browser, { seenDays, seed: { 'wx.last': { type: 'place', place: GEORGETOWN }, 'wx.settingsVersion': 3,
        'wx.layout': { sections: [{ id: 'daily', visible: true }, { id: 'graph', visible: true }, { id: 'radar', visible: true }],
          tiles: ['wind', 'humidity', 'pressure', 'aqi', 'uv', 'sun', 'snow'].map((id) => ({ id, visible: id !== 'snow' })),
          graphs: ['temp', 'precip', 'wind', 'pressure', 'humidity', 'uv', 'ptrend', 'snowdepth', 'freeze'].map((id) => ({ id, visible: ['temp', 'precip', 'wind', 'pressure'].includes(id) })),
          graphDays: 14, graphExtras: { feels: false, pop: false } } } });
      await page.goto(BASE);
      await loaded(page);
      const r = await page.evaluate(() => ({ v: JSON.parse(localStorage.getItem('wx.settingsVersion')), days: JSON.parse(localStorage.getItem('wx.layout')).graphDays, setting: window.__wx.state.layout.graphDays }));
      check(r.v === 4 && r.days === 10 && r.setting === 10, `a saved 14-day graph becomes a 10-day graph (version ${r.v}, ${r.days} days)`);
      check(seenDays.length > 0 && Math.max(...seenDays) === 10, `it asks Open-Meteo for 10 days, not 14 or 16 (requested ${seenDays.join(', ')})`);
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      check((await page.locator('#graph-days').inputValue()) === '10' && (await text(page, '#graph-days-value')) === '10 days', 'Settings shows the slider at 10 days');
      await shot(page, 'time-period-slider');
      await page.click('#settings-done');
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();
    }

    // Open-Meteo connection log in Settings › About
    console.log('Open-Meteo connection log');
    {
      const omDown = { value: 'network' };
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, omDown, nearStation: true });
      await page.goto(BASE);
      await loaded(page);
      await page.waitForFunction(() => window.__wx.state.model?.backup);
      // (textContent: the failures are folded away until the row is opened; the checks below read everything)
      const row = () => page.evaluate(() => document.querySelector('#about-connection')?.textContent.replace(/\s+/g, ' ').trim() ?? '');
      await about(page);
      let r = await row();
      check(/^Open-Meteo connection 2 of 2 forecast requests failed in the last 7 days/.test(r) && (r.match(/couldn’t connect/g) || []).length === 2,
        `About lists Open-Meteo failures: a failed request and its quick retry (${r})`);
      omDown.value = 429;
      await page.evaluate(() => window.__wx.refresh());
      await page.waitForFunction(() => !window.__wx.state.loading);
      await about(page);
      r = await row();
      check(r.includes('too many requests (429)') && r.includes('4 of 4'), `a rate limit shows as "too many requests (429)" (${r.slice(0, 90)}…)`);
      omDown.value = false;
      await page.evaluate(() => window.__wx.refresh());
      await page.waitForFunction(() => window.__wx.state.model && !window.__wx.state.model.backup && !window.__wx.state.loading, null, { timeout: 10000 });
      await about(page);
      check((await row()).includes('4 of 5 forecast requests failed'), 'a request that works is counted too');
      // Wording, limits and privacy, with made-up failures
      const unit = await page.evaluate(async () => {
        const L = await import('./js/connection-log.js');
        const now = Date.now(), DAY = 864e5;
        L.clearLog();
        const words = [
          L.describeFailure({ kind: 'timeout', ms: 12000 }), L.describeFailure({ kind: 'network', online: false }),
          L.describeFailure({ kind: 'http', status: 503 }), L.describeFailure({ kind: 'other' }),
        ];
        L.recordFailure({ kind: 'timeout' }, 12000, now - 8 * DAY); // too old: dropped
        for (let i = 0; i < 12; i++) L.recordFailure({ kind: 'network' }, 300, now - i * 1000);
        L.recordSuccess(now);
        const s = L.summary(now);
        const stored = localStorage.getItem('wx.omFailures');
        const keys = [...new Set(JSON.parse(stored).recent.flatMap((f) => Object.keys(f)))].sort().join(',');
        L.clearLog();
        return { words, recent: s.recent.length, failures: s.failures, requests: s.requests, keys, coords: /39\.7|105\.6|Georgetown/.test(stored), cleared: L.summary(now).requests };
      });
      check(unit.words.join(' | ') === 'no answer in 12 s | the phone was offline | server error (503) | unreadable answer', `failures are described in plain words (${unit.words.join(' | ')})`);
      check(unit.recent === 10 && unit.failures === 12 && unit.requests === 13, `the log keeps the last 10 failures from the past 7 days and counts every request (${unit.failures} of ${unit.requests})`);
      check(unit.keys === 'kind,ms,online,status,t' && !unit.coords, `only times and error types are stored, no places (${unit.keys})`);
      // Clear
      omDown.value = 'network';
      await page.evaluate(() => window.__wx.refresh());
      await page.waitForFunction(() => !window.__wx.state.loading);
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      await page.click('.conn-toggle');
      await page.click('#about-clear-log');
      check((await row()).includes('No problems in the last 7 days') && await page.locator('#about-clear-log').count() === 0 && await page.locator('.conn-toggle').count() === 0, 'Clear empties the list');
      await page.click('#settings-done');
      const real = errors.filter((e) => !/Failed to load resource/.test(e));
      check(real.length === 0, `no page errors${real.length ? `: ${real.join(' | ')}` : ''}`);
      await context.close();
    }

    // A stalled forecast is retried; the log says when and how it failed; the failure list folds away
    console.log('Open-Meteo retry and log notes');
    {
      // Run the page's clock forward until the app has a forecast (its timers: the 6 s limit, then the 1.5 s pause)
      const skipAhead = async (context, page, done) => {
        for (let i = 0; i < 40 && !(await page.evaluate(done)); i++) { await context.clock.fastForward(2000); await page.waitForTimeout(100); }
      };
      const logEntries = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('wx.omFailures') || '{}'));
      const have = (key) => `() => (localStorage.getItem('wx.omFailures') || '').includes('${key}')`;
      // 1. One stall, then an answer: the retry gets the forecast and nothing goes wrong on screen
      {
        const omStall = { remaining: 1 };
        const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, omStall, nearStation: true });
        await page.goto(BASE);
        await skipAhead(context, page, () => !!window.__wx.state.model && !window.__wx.state.loading);
        const st = await page.evaluate(() => ({ backup: !!window.__wx.state.model.backup, offline: window.__wx.state.offline, error: window.__wx.state.error }));
        check(!st.backup && !st.offline && !st.error && omStall.remaining === 0, 'a stalled forecast is retried and the retry gets the real forecast (no backup, no error)');
        await page.waitForFunction(have('"net":"ok"'), null, { timeout: 8000 });
        const l1 = await logEntries(page);
        const day = Object.values(l1.days)[0];
        const f = l1.recent[0];
        check(l1.recent.length === 1 && day.ok === 1 && day.fail === 1 && f.kind === 'timeout' && f.attempt === 1 && f.why === 'screen' && f.ms >= 6000 && f.ms < 7000, `the log has the stalled first try and the answered retry (${JSON.stringify(f)})`);
        check(f.sinceOpen < 20 && f.net === 'ok', `the failure is noted as right after opening, with the rest of the internet reachable (sinceOpen ${f.sinceOpen}, net ${f.net})`);
        await page.click('#settings-btn');
        await page.waitForSelector('#settings.is-open');
        await page.click('.conn-toggle');
        const txt = (await text(page, '#about-failures')).replace(/\s+/g, ' ');
        check(/no answer in 6 s · first try · right after opening the app · other sites were reachable/.test(txt), `About spells it out (${txt})`);
        check(errors.filter((e) => !/Failed to load resource/.test(e)).length === 0, 'no page errors');
        await context.close();
      }
      // 2. Stalls twice: the backup forecast (as before), both tries logged, no internet noted when the check fails too
      {
        const omStall = { remaining: 99 };
        const probeDown = { value: true };
        const { page, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, omStall, probeDown, nearStation: true });
        await page.goto(BASE);
        await skipAhead(context, page, () => !!window.__wx.state.model?.backup);
        await page.waitForFunction(() => JSON.parse(localStorage.getItem('wx.omFailures') || '{}').recent?.length === 2, null, { timeout: 8000 });
        await page.waitForFunction(have('"net":"down"'), null, { timeout: 8000 });
        const l2 = await logEntries(page);
        check(l2.recent.map((f) => f.attempt).join() === '1,2' && l2.recent.every((f) => f.kind === 'timeout' && f.net === 'down'), 'both tries are logged (first try, retry); with the internet check failing too it says so');
        check(await page.evaluate(() => window.__wx.state.model.backup === true), 'after two stalls the NWS backup forecast is shown, as before');
        await about(page);
        const both = await page.evaluate(() => document.querySelector('#about-failures').textContent.replace(/\s+/g, ' '));
        check(both.includes('first try') && both.includes('retry') && both.includes('no internet at that moment'), `About lists both tries and "no internet at that moment" (${both.trim().slice(0, 100)}…)`);
        await context.close();
      }
      // 3. Offline: no internet check is made, and the log says the phone was offline
      {
        const offline = { value: false };
        const { page, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, offline, nearStation: true });
        await page.goto(BASE);
        await loaded(page);
        offline.value = true;
        await context.setOffline(true);
        await page.evaluate(() => window.__wx.refresh());
        await skipAhead(context, page, () => !window.__wx.state.loading);
        await page.waitForTimeout(600);
        const l3 = await logEntries(page);
        check(l3.recent.length === 2 && l3.recent.every((f) => f.online === false && f.net === undefined), `offline: failures say the phone was offline, and no internet check is made`);
        await context.close();
      }
      // 4. Labels and counts, with made-up entries, on a page with no failures
      {
        const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, nearStation: true });
        await page.goto(BASE);
        await loaded(page);
        const u = await page.evaluate(async () => {
          const L = await import('./js/connection-log.js');
          const now = Date.now();
          L.clearLog();
          const notes = {
            old: L.failureNotes({ kind: 'timeout', ms: 12000 }), soon: L.failureNotes({ attempt: 2, sinceOpen: 5, why: 'saving', net: 'ok' }), late: L.failureNotes({ attempt: 1, sinceOpen: 300, net: 'down' }),
          };
          L.recordSuccess(now, 5000); L.recordSuccess(now, 100); L.recordSuccess(now, 4000);
          const slow = L.summary(now).slow;
          return { notes, slow, since: L.secondsSinceOpen(Date.now() + 90000) >= 90 };
        });
        check(u.notes.old.length === 0 && u.notes.soon.join() === 'retry,background save of another place,right after opening the app,other sites were reachable' && u.notes.late.join() === 'first try,no internet at that moment',
          `notes: old entries have none; new ones list the try, the background save, right after opening and the internet check (${u.notes.soon.join(' | ')} / ${u.notes.late.join(' | ')})`);
        check(u.slow === 2 && u.since, 'answers of 4 s or more are counted as slow; seconds since opening are measured');
        await page.click('#settings-btn');
        await page.waitForSelector('#settings.is-open');
        const noFail = await text(page, '#about-connection');
        check(noFail.includes('No failures in the last 7 days · 2 slow answers (over 4 s)') && await page.locator('.conn-toggle').count() === 0, `with no failures there's no chevron, and slow answers are still reported (${noFail.replace(/\s+/g, ' ')})`);
        await page.click('#settings-done');
        await context.close();
      }
      // 5. The failure list folds away: closed by default, a chevron opens it
      {
        const omDown = { value: 'network' };
        const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, omDown, nearStation: true });
        await page.goto(BASE);
        await loaded(page);
        await page.waitForFunction(() => window.__wx.state.model?.backup);
        // A background save asks with why 'saving', and the log says so
        await page.evaluate(async () => {
          const om = await import('./js/sources/openmeteo.js');
          try { await om.getForecast({ lat: 51.5, lon: -0.1 }, 7, { why: 'saving' }); } catch { /* expected */ }
        });
        const saving = (await logEntries(page)).recent.filter((f) => f.why === 'saving').length;
        check(saving === 2, `a background save is labelled in the log (${saving} entries)`);
        await page.click('#settings-btn');
        await page.waitForSelector('#settings.is-open');
        const f0 = await page.evaluate(() => {
          const b = document.querySelector('.conn-toggle');
          const vis = (el) => !!el && el.offsetParent !== null;
          return {
            expanded: b.getAttribute('aria-expanded'), summary: vis(b.querySelector('.row-sub')), list: vis(document.querySelector('#about-failures')),
            clear: vis(document.querySelector('#about-clear-log')), chev: !!b.querySelector('.conn-chev svg'), h: b.offsetHeight,
            summaryText: b.querySelector('.row-sub').textContent,
          };
        });
        check(f0.expanded === 'false' && f0.summary && !f0.list && !f0.clear && f0.chev && f0.h >= 44, `the failures are folded away by default: only the summary and a chevron show (${f0.summaryText})`);
        await page.click('.conn-toggle');
        await page.waitForTimeout(300);
        const f1 = await page.evaluate(() => {
          const b = document.querySelector('.conn-toggle');
          return { expanded: b.getAttribute('aria-expanded'), list: document.querySelector('#about-failures li')?.offsetParent !== null, clear: document.querySelector('#about-clear-log').offsetParent !== null, turn: getComputedStyle(b.querySelector('.conn-chev')).transform };
        });
        check(f1.expanded === 'true' && f1.list && f1.clear && f1.turn !== 'none', 'tapping the row shows the failures and Clear, and turns the chevron');
        await page.focus('.conn-toggle');
        await page.keyboard.press('Enter');
        check(await page.getAttribute('.conn-toggle', 'aria-expanded') === 'false' && !(await page.locator('#about-failures').isVisible()), 'Enter on the row folds them away again');
        await page.click('.conn-toggle');
        await page.click('#settings-done');
        await page.waitForSelector('#settings', { state: 'hidden' });
        await page.click('#settings-btn');
        await page.waitForSelector('#settings.is-open');
        check(await page.getAttribute('.conn-toggle', 'aria-expanded') === 'false', 'reopening Settings starts folded away again');
        check(errors.filter((e) => !/Failed to load resource/.test(e)).length === 0, 'no page errors');
        await context.close();
      }
    }

    // While the NWS backup shows, Open-Meteo is rechecked after 15 s, 45 s, then every 2 minutes
    console.log('Backup rechecks');
    {
      const setup = async (extra = {}) => {
        const omDown = { value: 'network' };
        const seenDays = [];
        const r = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, omDown, seenDays, nearStation: true, ...extra });
        await r.page.goto(BASE);
        await loaded(r.page);
        await r.page.waitForFunction(() => window.__wx.state.model?.backup && !window.__wx.state.loading, null, { timeout: 15000 });
        const settle = async () => {
          await r.page.waitForTimeout(150);
          await r.page.waitForFunction(() => !window.__wx.state.loading, null, { timeout: 15000 });
        };
        // Move the page's clock; resolves with how many forecast loads (2 requests each while Open-Meteo is down) started
        const ahead = async (ms) => {
          const before = seenDays.length;
          await r.context.clock.fastForward(ms);
          await settle();
          return (seenDays.length - before) / 2;
        };
        return { ...r, omDown, seenDays, ahead, settle };
      };
      // 1. The schedule, and recovery
      {
        const { page, errors, context, omDown, seenDays, ahead } = await setup();
        const loads = [];
        loads.push(await ahead(14000)); loads.push(await ahead(2000)); // 15 s
        loads.push(await ahead(44000)); loads.push(await ahead(2000)); // then 45 s
        loads.push(await ahead(119000)); loads.push(await ahead(2000)); // then 2 minutes
        loads.push(await ahead(60000)); loads.push(await ahead(61000)); // and again 2 minutes
        check(loads.join() === '0,1,0,1,0,1,0,1', `rechecks come after 15 s, 45 s, then every 2 minutes (loads per step: ${loads.join(' ')})`);
        omDown.value = false;
        const rec = await ahead(121000);
        const back = await page.evaluate(() => !window.__wx.state.model.backup);
        check(back, 'when Open-Meteo answers at a recheck, the real forecast replaces the backup');
        const n = seenDays.length;
        await context.clock.fastForward(600000);
        await page.waitForTimeout(300);
        check(seenDays.length === n, 'and the rechecks stop');
        check(errors.filter((e) => !/Failed to load resource/.test(e)).length === 0, 'no page errors');
        await context.close();
      }
      // 2. Pull to refresh, a new place, and coming back to the app start the 15-second step over
      {
        const { page, context, ahead, settle } = await setup();
        await ahead(16000); await ahead(46000); // now waiting 2 minutes
        await page.evaluate(() => window.__wx.refresh());
        await settle();
        const pull = [await ahead(14000), await ahead(2000)];
        check(pull.join() === '0,1', `pull to refresh restarts the schedule at 15 s (${pull.join(' ')})`);
        await ahead(46000); // 2-minute step again
        await page.evaluate((p) => window.__wx.select({ type: 'place', place: p }), GEORGETOWN);
        await page.waitForFunction(() => window.__wx.state.model?.backup && !window.__wx.state.loading, null, { timeout: 15000 });
        const sw = [await ahead(14000), await ahead(2000)];
        check(sw.join() === '0,1', `switching places restarts it at 15 s (${sw.join(' ')})`);
        // Back in the app: sooner than the 45 s step that is pending
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        const vis = [await ahead(14000), await ahead(2000)];
        check(vis.join() === '0,1', `coming back to the app restarts it at 15 s (${vis.join(' ')})`);
        await context.close();
      }
      // 3. A hidden page makes no requests; it rechecks once it's showing again
      {
        const { page, context, ahead } = await setup();
        await page.evaluate(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true }));
        const hidden = [await ahead(16000), await ahead(130000)];
        await page.evaluate(() => Object.defineProperty(document, 'hidden', { value: false, configurable: true }));
        const shown = await ahead(20000);
        check(hidden.join() === '0,0' && shown === 1, `a hidden page makes no requests (${hidden.join(' ')}), then it rechecks (${shown})`);
        await context.close();
      }
      // 4. Even NWS gone: the schedule goes on, the screen stays calm, and it recovers
      {
        const nwsOut = { value: false };
        const { page, errors, context, omDown, ahead } = await setup({ nwsOut });
        nwsOut.value = true;
        const gone = [await ahead(16000), await ahead(46000), await ahead(121000)];
        const calm = await page.evaluate(() => ({ temp: !!document.querySelector('.now-temp'), error: window.__wx.state.error, offline: window.__wx.state.offline, backup: !!window.__wx.state.model.backup }));
        check(gone.join() === '1,1,1' && calm.temp && !calm.error && calm.offline && calm.backup, `with NWS gone too, the rechecks continue and the saved backup stays on screen (${gone.join(' ')})`);
        nwsOut.value = false; omDown.value = false;
        await ahead(121000);
        check(await page.evaluate(() => !window.__wx.state.model.backup && !window.__wx.state.offline), 'when they answer again, the real forecast is back');
        check(errors.filter((e) => !/Failed to load resource/.test(e)).length === 0, 'no page errors');
        await context.close();
      }
    }

    // Full-screen graph, following the phone's rotation
    console.log('Collapsible graph details');
    {
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } } });
      await page.goto(BASE);
      await loaded(page);
      const row = () => page.evaluate(() => {
        const b = document.querySelector('#graph .ro-toggle');
        const grid = document.querySelector('#graph .ro-grid');
        return {
          expanded: b?.getAttribute('aria-expanded'), controls: b?.getAttribute('aria-controls') === grid?.id,
          gridShown: !!grid && grid.offsetParent !== null && grid.textContent.trim().length > 0,
          time: document.querySelector('#graph .ro-time')?.textContent.trim(),
          chevron: !!b?.querySelector('.ro-chev svg'), chevTurn: b ? getComputedStyle(b.querySelector('.ro-chev')).transform : null,
          saved: localStorage.getItem('wx.graphDetails'), roH: document.querySelector('#graph .mg-readout').offsetHeight,
          height: b?.offsetHeight,
        };
      });
      const c0 = await row();
      check(c0.expanded === 'false' && !c0.gridShown && c0.chevron && c0.controls && c0.saved === null, 'the graph details are closed by default, with a chevron');
      check(c0.time === 'Now' && c0.height >= 44, `the closed row still names the hour and is a full-size tap target (${c0.time}, ${c0.height} px)`);
      await page.evaluate(() => window.__wx.state.graph.select(30));
      const c1 = await row();
      check(c1.time !== 'Now' && !c1.gridShown, `picking an hour on the graph changes the row's hour while closed (${c1.time})`);
      await shot(page, 'graph-details-closed');
      await page.click('#graph .ro-toggle');
      await page.waitForTimeout(300);
      const o0 = await row();
      check(o0.expanded === 'true' && o0.gridShown && o0.chevTurn !== 'none' && o0.saved === 'true', 'tapping the row opens the values and turns the chevron');
      const vals = await text(page, '#graph .ro-grid');
      check(/Temp/.test(vals) && /°/.test(vals) && /inHg/.test(vals) && o0.roH > c1.roH, `the values for that hour show above the graph (${vals.replace(/\s+/g, ' ').slice(0, 60)}…)`);
      await shot(page, 'graph-details-open');
      // It stays open through a redraw (units) and a reload
      await page.click('#settings-btn');
      await page.click('[data-preset="metric"]');
      await page.click('#settings-done');
      const o1 = await row();
      check(o1.expanded === 'true' && (await text(page, '#graph .ro-grid')).includes('hPa'), 'it stays open when the graph is redrawn (units changed)');
      await page.reload();
      await loaded(page);
      check((await row()).expanded === 'true', 'it is still open after reopening the app');
      // Keyboard: Enter on the focused row closes it
      await page.focus('#graph .ro-toggle');
      await page.keyboard.press('Enter');
      const k0 = await row();
      check(k0.expanded === 'false' && !k0.gridShown && k0.saved === null, 'Enter on the row closes it, and that is remembered');
      await page.reload();
      await loaded(page);
      check((await row()).expanded === 'false', 'it is still closed after reopening the app');
      // Reset layout to default closes it again
      await page.click('#graph .ro-toggle');
      check((await row()).saved === 'true', 'open again');
      await page.click('#settings-btn');
      await page.click('#settings-reset');
      await page.click('#settings-done');
      const r0 = await row();
      check(r0.expanded === 'false' && r0.saved === null, '“Reset layout to default” closes it');
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();
    }
    {
      // A saved "open" is respected; anything that isn't exactly true counts as closed
      for (const [value, want] of [[true, 'true'], ['yes', 'false'], [1, 'false']]) {
        const { page, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN }, 'wx.graphDetails': value } });
        await page.goto(BASE);
        await loaded(page);
        const e = await page.getAttribute('#graph .ro-toggle', 'aria-expanded');
        check(e === want, `a saved ${JSON.stringify(value)} opens it: ${want === 'true'} (${e})`);
        await context.close();
      }
    }
    {
      // Full screen: the closed row leaves the graph more room, and opening or closing refits it
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN }, 'wx.graphHintSeen': true } });
      await page.goto(BASE);
      await loaded(page);
      await page.click('.graph-expand');
      const fs = () => page.evaluate(() => {
        const el = document.getElementById('graph');
        return {
          full: document.body.classList.contains('graph-full'), fit: window.__wx.state.graph.fit,
          fills: Math.abs(el.scrollHeight - el.clientHeight) <= 2, roH: document.querySelector('#graph .mg-readout').offsetHeight,
          open: document.querySelector('#graph .ro-toggle').getAttribute('aria-expanded'),
        };
      });
      const closedFs = await fs();
      await page.click('#graph .ro-toggle');
      await page.waitForTimeout(150);
      const openFs = await fs();
      check(closedFs.full && openFs.full && closedFs.open === 'false' && openFs.open === 'true', 'opening the details in full screen keeps it full screen');
      check(closedFs.fills && openFs.fills, `the graph fills the screen with the details closed (×${closedFs.fit.toFixed(2)}) and open (×${openFs.fit.toFixed(2)})`);
      check(openFs.roH > closedFs.roH && closedFs.fit >= openFs.fit, `closed, the row takes less room (${closedFs.roH} → ${openFs.roH} px) and the graph is at least as tall`);
      await page.click('#graph .ro-toggle');
      await page.waitForTimeout(150);
      const again = await fs();
      check(again.open === 'false' && Math.abs(again.fit - closedFs.fit) < 0.01, 'closing it again refits the graph');
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();
    }

    console.log('Full-screen graph');
    {
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN }, 'wx.favorites': [GEORGETOWN, LONDON] } });
      await page.goto(BASE);
      await loaded(page);
      const g = () => page.evaluate(() => {
        const el = document.getElementById('graph');
        const card = document.querySelector('.graph-card').getBoundingClientRect();
        const sc = el.querySelector('.mg-scroll');
        const st = window.__wx.state.graph;
        return {
          full: document.querySelector('.graph-card').classList.contains('is-full') && document.body.classList.contains('graph-full'),
          covers: Math.round(card.left) === 0 && Math.round(card.top) === 0 && Math.round(card.width) === innerWidth && Math.round(card.height) === innerHeight,
          fit: st.fit, pxh: st.pxPerHour, selected: st.selected,
          hoursAcross: sc.clientWidth / st.pxPerHour, firstHour: sc.scrollLeft / st.pxPerHour,
          mgH: el.querySelector('.mg').offsetHeight, scrolls: el.scrollHeight > el.clientHeight + 1,
          fills: Math.abs(el.scrollHeight - el.clientHeight) <= 2,
          hint: /Turn your phone|Orientation Lock/.test(document.querySelector('.graph-card').innerText),
          label: document.querySelector('.graph-expand').getAttribute('aria-label'),
        };
      });
      const inline = await g();
      check(!inline.full && inline.fit === 1 && inline.label === 'Full screen graph', 'the graph starts on the main screen at its normal size, with a Full screen button');
      await page.click('.graph-expand');
      const port = await g();
      check(port.full && port.covers && port.label === 'Close full screen graph', 'the button opens the graph full screen, covering the page');
      check(port.fills && port.fit !== 1, `in portrait the panels are fitted to the screen height (×${port.fit.toFixed(2)})`);
      check(!port.hint, 'no "turn your phone" text is shown in full screen');
      // Pick an hour and scroll a bit, then "rotate"
      await page.evaluate(() => { window.__wx.state.graph.select(30); document.querySelector('#graph .mg-scroll').scrollLeft = 20 * window.__wx.state.graph.pxPerHour; });
      const before = await g();
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForFunction((pxh) => window.__wx.state.graph.pxPerHour !== pxh, before.pxh, { timeout: 5000 }).catch(() => {});
      const land = await g();
      check(land.full && land.covers, 'turned sideways, it stays full screen');
      check(Math.round(land.hoursAcross) >= 66 && Math.round(land.hoursAcross) <= 72, `turned sideways, the graph redraws wider (${Math.round(before.hoursAcross)} → ${Math.round(land.hoursAcross)} hours across)`);
      check(land.fit < port.fit && land.fit >= 0.6 && land.scrolls && !land.hint, `turned sideways, panels shrink (×${land.fit.toFixed(2)}) and scroll up and down for the rest`);
      check(land.selected === 30 && Math.abs(land.firstHour - before.firstHour) < 1, `the selected hour and the part in view are kept (hour ${land.selected}, from hour ${land.firstHour.toFixed(1)})`);
      await shot(page, 'graph-full-landscape');
      await page.setViewportSize({ width: 390, height: 664 });
      await page.waitForFunction((pxh) => window.__wx.state.graph.pxPerHour !== pxh, land.pxh, { timeout: 5000 }).catch(() => {});
      check(Math.abs((await g()).fit - port.fit) < 0.01, 'turned back upright, it fits the portrait screen again');
      // No place swiping or refresh pulls while full screen; a background refresh keeps it open
      const placeBefore = await text(page, '.loc-name');
      await page.evaluate(() => {
        const el = document.querySelector('.graph-card .mg-readout');
        const mk = (x) => new Touch({ identifier: 4, target: el, clientX: x, clientY: 200 });
        el.dispatchEvent(new TouchEvent('touchstart', { touches: [mk(300)], bubbles: true }));
        el.dispatchEvent(new TouchEvent('touchmove', { touches: [mk(100)], bubbles: true }));
        el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [mk(100)], bubbles: true }));
      });
      await page.waitForTimeout(200);
      check((await text(page, '.loc-name')) === placeBefore, 'swiping in the full-screen graph doesn’t switch places');
      await page.evaluate(() => window.__wx.refresh());
      await page.waitForFunction(() => !window.__wx.state.loading);
      check((await g()).full, 'a refresh while open keeps the graph full screen');
      await shot(page, 'graph-full');
      await page.keyboard.press('Escape');
      const closed = await g();
      check(!closed.full && closed.fit === 1 && closed.mgH === inline.mgH, 'Escape closes it, and the main-screen graph is back to its normal size');
      await page.click('.graph-expand');
      await page.click('.graph-expand');
      check(!(await g()).full, 'the ✕ button closes it too');
      check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
      await context.close();
    }

    // 7. Dark mode screenshot + manifest/icons
    console.log('Dark mode, manifest, icons');
    {
      const { page, errors, context } = await newPage(browser, { seed: { 'wx.last': { type: 'place', place: GEORGETOWN } }, colorScheme: 'dark', alert: true });
      await page.goto(BASE);
      await loaded(page);
      const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      check(bg === 'rgb(12, 21, 34)', 'dark mode page background (Midnight)');
      await shot(page, 'us-dark');
      // ---- Appearance: Automatic / Light (Ocean) / Dark (Midnight) ----
      const bodyBg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      check((await bodyBg()) === 'rgb(12, 21, 34)', 'Automatic with the phone in dark mode uses the Midnight colors');
      await page.click('#settings-btn');
      await page.waitForSelector('#settings.is-open');
      const opts = await page.$$eval('#theme-grid .theme-opt', (els) => els.map((e) => e.textContent.trim()));
      check(opts.join(',') === 'Automatic,Light,Dark' && await page.locator('#theme-grid [data-theme-id="auto"].is-on').count() === 1,
        `Appearance offers Automatic, Light and Dark (${opts.join(', ')})`);
      await page.click('[data-theme-id="light"]');
      check((await bodyBg()) === 'rgb(243, 247, 249)', 'Light uses the Ocean colors, even with the phone in dark mode');
      check(await page.evaluate(() => document.querySelector('meta[name="theme-color"]').content) === '#f3f7f9', 'status bar color follows Light');
      check(await page.locator('.radar.is-dark').count() === 0, 'radar map is light in Light');
      await page.click('[data-theme-id="dark"]');
      check((await bodyBg()) === 'rgb(12, 21, 34)' && await page.locator('.radar.is-dark').count() === 1, 'Dark uses the Midnight colors and darkens the radar map');
      const chip = await page.evaluate(() => { const c = document.querySelector('[data-preset].is-on'); return c ? getComputedStyle(c).color : null; });
      check(chip === 'rgb(12, 21, 34)', 'buttons on the light chart-blue accent (Midnight) use dark text');
      await page.click('#settings-done');
      await page.reload();
      await loaded(page);
      check(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'appearance is remembered after reopening the app');
      await page.click('#settings-btn');
      await page.click('[data-theme-id="auto"]');
      check(!(await page.evaluate(() => document.documentElement.dataset.theme)), 'Automatic follows the phone again');
      await page.click('#settings-done');
      const man = await page.evaluate(async () => (await fetch('manifest.webmanifest')).json());
      check(man.display === 'standalone' && man.icons.length === 3, 'manifest is standalone with icons');
      check(man.name === 'Fairweather' && man.short_name === 'Fairweather' && await page.title() === 'Fairweather'
        && await page.evaluate(() => document.querySelector('meta[name="apple-mobile-web-app-title"]').content) === 'Fairweather',
        'the app is named Fairweather (manifest, Home Screen label, page title)');
      for (const src of ['icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png']) {
        const ok = await page.evaluate(async (s) => (await fetch(s)).ok, src);
        check(ok, `${src} loads`);
      }
      check(errors.length === 0, 'no page errors');
      await context.close();
    }
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });

// App shell: picks a place, loads weather, renders every section, handles gestures.

import * as places from './places.js';
import { loadWeather, forNow } from './weather.js';
import { renderMeteogram, tempColorForUnits } from './meteogram.js';
import { mountRadar, destroyRadar } from './radar.js';
import { createSettingsSheet } from './settings-sheet.js';
import { BUILD } from './version.js';
import { THEMES } from './themes.js';
import { moonFor, illumination, phaseName } from './moon.js';
import { createLocationsSheet } from './locations-sheet.js';
import { weatherIcon, moonIcon, ICON } from './icons.js';
import {
  fmtTemp, fmtWind, fmtPressure, fmtPrecip, fmtTime, fmtWeekday, fmtCoords, fmtElevation,
  compass, codeKind, codeText, aqiCategory, uvCategory, timeAgo, escapeHtml, convTemp,
} from './format.js';

const STALE_MS = 10 * 60 * 1000;
const SAVE_FRESH_MS = 30 * 60 * 1000; // background-saved forecasts are refreshed when older than this
const $ = (s) => document.querySelector(s);

const state = {
  units: places.getUnits(), // { temp, wind, precip, pressure }
  layout: places.getLayout(), // order/visibility of sections and condition tiles
  selection: null, // { type: 'current' | 'place', place }
  model: null,
  offline: false, // showing saved data because the last update failed
  offlineReason: null, // 'network' (no connection) or 'error' (a service failed)
  view: null, // the model adjusted to the present moment (see forNow)
  error: null,
  loading: false,
  seq: 0,
  graph: null,
};

const sheet = createLocationsSheet({
  onSelect: (sel) => select(sel),
  onFavoritesChanged: () => { renderHeader(); renderPager(); setTimeout(saveOthers, 500); },
  getUnits: () => state.units,
  getSelection: () => state.selection,
});

// ---- Color theme ----
const themeMetas = [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => [m, m.content]);
function applyTheme(id) {
  const theme = THEMES.find((t) => t.id === id) || THEMES[0];
  if (theme.id === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme.id;
  // Status bar color: the theme's page color, or the original light/dark pair for Automatic.
  for (const [m, original] of themeMetas) m.content = theme.id === 'auto' ? original : theme.page;
  window.dispatchEvent(new Event('themechange'));
}
applyTheme(places.getTheme());

const settings = createSettingsSheet({
  getTheme: () => places.getTheme(),
  setTheme: (id) => { places.setTheme(id); applyTheme(id); },
  getUnits: () => state.units,
  setUnits: (u) => { places.setUnits(u); state.units = places.getUnits(); render(); },
  getLayout: () => places.getLayout(),
  setLayout: (l) => {
    places.setLayout(l);
    state.layout = places.getLayout();
    render();
    // A longer graph period than the saved forecast covers: fetch more days.
    if (state.model && forecastDays(state.model) < state.layout.graphDays) load();
  },
  getAbout,
});

/** Days of forecast in a model from today on (it also holds yesterday). */
function forecastDays(model) {
  return Math.max(0, (model?.daily?.length || 1) - 1);
}

/** Facts for Settings → About: version, and where the current conditions come from. */
function getAbout() {
  const v = state.view;
  const info = { build: BUILD, place: null, source: null };
  if (!v || !state.selection) return info;
  const c = v.current;
  info.place = places.placeLabel(state.selection.place);
  info.source = c.source === 'NWS'
    ? `Observed at ${c.station}, ${timeAgo(c.time)} (National Weather Service)`
    : c.source === 'Forecast'
      ? `Forecast for this hour, from weather saved ${timeAgo(v.fetchedAt)} (Open-Meteo)`
      : 'Model estimate (Open-Meteo)';
  return info;
}

// ---------------- Selection & loading ----------------

function select(sel, { refresh = true } = {}) {
  state.selection = sel;
  places.setLast(sel);
  state.error = null;
  state.offline = false;
  const cached = places.getCachedWeather(sel.place);
  state.model = cached && cached.version === 1 ? cached : null;
  render();
  if (refresh) load();
}

async function load() {
  const sel = state.selection;
  if (!sel) return;
  const seq = ++state.seq;
  state.loading = true;
  renderStatus();
  try {
    const model = await loadWeather(sel.place, { days: state.layout.graphDays });
    if (seq !== state.seq) return;
    // A current-location place gets its name from the lookup; keep it.
    if (sel.type === 'current' && sel.place.name) model.place.name = sel.place.name;
    state.model = model;
    state.offline = false;
    state.error = null;
    places.setCachedWeather(sel.place, model);
    setTimeout(saveOthers, 1500);
  } catch (e) {
    if (seq !== state.seq) return;
    const network = navigator.onLine === false || e.name === 'TypeError' || e.name === 'AbortError';
    state.offlineReason = network ? 'network' : 'error';
    if (state.model) state.offline = true;
    else state.error = network ? 'No connection, and there’s no saved forecast for this place yet. It will load when you’re back online.' : 'Couldn’t load the forecast. Pull down to try again.';
  } finally {
    if (seq === state.seq) {
      state.loading = false;
      render();
    }
  }
}

/**
 * Save forecasts for the other places (current location and favorites) in the background,
 * so they're available with no connection. Skips places saved in the last 30 minutes.
 */
let saving = false;
async function saveOthers() {
  if (saving || navigator.onLine === false) return;
  saving = true;
  try {
    const selId = state.selection ? places.placeId(state.selection.place) : null;
    for (const { place } of pagerList()) {
      if (places.placeId(place) === selId) continue;
      const saved = places.getCachedWeather(place);
      if (saved && saved.version === 1 && Date.now() - saved.fetchedAt < SAVE_FRESH_MS && forecastDays(saved) >= state.layout.graphDays) continue;
      try {
        const model = await loadWeather(place, { days: state.layout.graphDays });
        if (place.isCurrent && place.name) model.place.name = place.name;
        places.setCachedWeather(place, model);
      } catch {
        if (navigator.onLine === false) break;
      }
    }
  } finally {
    saving = false;
  }
}

async function refreshCurrentLocation() {
  try {
    const place = await places.locate();
    if (state.selection?.type === 'current') {
      const moved = places.placeId(place) !== places.placeId(state.selection.place);
      state.selection = { type: 'current', place };
      if (moved) select(state.selection);
      else load();
    }
  } catch (e) {
    // Keep showing the last known location; just refresh its forecast.
    if (state.selection?.type === 'current') load();
  }
}

// ---------------- Rendering ----------------

function render() {
  renderHeader();
  renderPager();
  renderStatus();
  const main = $('#content');
  if (!state.selection) {
    main.innerHTML = welcomeHtml();
    main.querySelector('#welcome-locate').addEventListener('click', startWithLocation);
    main.querySelector('#welcome-search').addEventListener('click', () => sheet.open());
    return;
  }
  if (!state.model) {
    main.innerHTML = state.error
      ? `<div class="empty"><p>${escapeHtml(state.error)}</p><button class="btn" id="retry" type="button">Try again</button></div>`
      : `<div class="empty"><div class="spinner" aria-hidden="true"></div><p>Loading forecast…</p></div>`;
    main.querySelector('#retry')?.addEventListener('click', load);
    return;
  }
  const m = forNow(state.model);
  state.view = m;
  const sectionHtml = {
    radar: () => `<section class="card radar-card" data-section="radar" aria-labelledby="radar-h">
      <h2 id="radar-h">Radar</h2>
      <div id="radar"></div>
    </section>`,
    graph: () => `<section class="card graph-card" data-section="graph" aria-labelledby="graph-h">
      <h2 id="graph-h">Forecast graph</h2>
      <div id="graph"></div>
    </section>`,
    daily: () => `<section class="card" data-section="daily" aria-labelledby="daily-h">
      <h2 id="daily-h">7-day forecast</h2>
      <ul class="daily">${dailyHtml(m)}</ul>
    </section>`,
  };
  const shown = state.layout.sections.filter((x) => x.visible).map((x) => x.id);
  main.innerHTML = `
    <section id="alerts" aria-label="Weather alerts">${alertsHtml(m)}</section>
    <section class="card now" aria-label="Current conditions">${nowHtml(m)}</section>
    ${shown.map((id) => sectionHtml[id]()).join('')}
    <footer class="foot">${footerHtml(m)}</footer>`;
  if (shown.includes('graph')) drawGraph();
  if (shown.includes('radar')) mountRadar(document.getElementById('radar'), m.place, m.timezone);
  else destroyRadar();
  bindContent(main);
}

function drawGraph() {
  const el = document.getElementById('graph');
  if (!el || !state.model) return;
  const prevScroll = el.querySelector('.mg-scroll')?.scrollLeft;
  state.graph = renderMeteogram(el, forNow(state.model), state.units, {
    panels: state.layout.graphs.filter((x) => x.visible).map((x) => x.id),
    days: state.layout.graphDays,
    extras: state.layout.graphExtras,
  });
  if (prevScroll != null) el.querySelector('.mg-scroll').scrollLeft = prevScroll;
}

function renderHeader() {
  const sel = state.selection;
  const btn = $('#loc-btn');
  const name = sel ? places.placeLabel(sel.place) : 'Choose a place';
  btn.querySelector('.loc-name').textContent = name || 'Current location';
  btn.querySelector('.loc-pin').innerHTML = sel?.type === 'current' ? ICON.locate : '';
  const fav = $('#fav-btn');
  if (!sel || sel.type === 'current') {
    fav.hidden = true;
  } else {
    fav.hidden = false;
    const on = places.isFavorite(sel.place);
    fav.innerHTML = on ? ICON.starFilled : ICON.star;
    fav.classList.toggle('is-on', on);
    fav.setAttribute('aria-pressed', String(on));
    fav.setAttribute('aria-label', on ? 'Remove from favorites' : 'Add to favorites');
  }
}

function pagerList() {
  const list = [];
  const cur = places.getSavedCurrentPlace();
  if (cur) list.push({ type: 'current', place: cur });
  for (const f of places.getFavorites()) list.push({ type: 'place', place: f });
  return list;
}
function pagerIndex(list) {
  const sel = state.selection;
  if (!sel) return -1;
  if (sel.type === 'current') return list.findIndex((x) => x.type === 'current');
  return list.findIndex((x) => x.type === 'place' && places.placeId(x.place) === places.placeId(sel.place));
}
function renderPager() {
  const list = pagerList();
  const i = pagerIndex(list);
  const el = $('#pager');
  if (list.length < 2) { el.innerHTML = ''; return; }
  el.innerHTML = list.map((x, k) => `<span class="dot${k === i ? ' is-on' : ''}${x.type === 'current' ? ' is-loc' : ''}"></span>`).join('');
  el.setAttribute('aria-label', i >= 0 ? `Place ${i + 1} of ${list.length}. Swipe to change.` : `${list.length} saved places. Swipe to change.`);
}

function renderStatus() {
  const el = $('#status');
  const m = state.model;
  let html = '';
  if (state.offline && m) {
    const why = state.offlineReason === 'network' ? 'No connection' : 'Couldn’t update';
    html = `<div class="status">${why} · showing weather saved ${timeAgo(m.fetchedAt)}</div>`;
  }
  else if (state.loading && m) html = '<div class="status is-quiet">Updating…</div>';
  el.innerHTML = html;
}

function welcomeHtml() {
  return `<div class="welcome">
    <div class="welcome-icon">${weatherIcon('partly', true, 72)}</div>
    <h1>Weather</h1>
    <p>Forecasts from the National Weather Service and Open-Meteo.</p>
    <button class="btn" id="welcome-locate" type="button">${ICON.locate} Use my location</button>
    <button class="btn btn-secondary" id="welcome-search" type="button">${ICON.search} Search for a place</button>
    <p class="welcome-error" id="welcome-error" hidden></p>
  </div>`;
}

async function startWithLocation() {
  const btn = document.getElementById('welcome-locate');
  btn.disabled = true;
  btn.lastChild.textContent = ' Finding your location…';
  try {
    const place = await places.locate();
    select({ type: 'current', place });
  } catch (e) {
    btn.disabled = false;
    btn.lastChild.textContent = ' Use my location';
    const err = document.getElementById('welcome-error');
    err.hidden = false;
    err.textContent = e.code === 'denied'
      ? 'Location access is off. Turn it on in Settings → Privacy & Security → Location Services → Safari Websites, or search for a place instead.'
      : `${e.message || 'Couldn’t find your location.'} You can search for a place instead.`;
  }
}

// ---- Alerts ----
function severityClass(sev) {
  return { Extreme: 'critical', Severe: 'critical', Moderate: 'serious', Minor: 'warning' }[sev] || 'warning';
}
function alertsHtml(m) {
  if (!m.alerts?.length) return '';
  return m.alerts.map((a, i) => `
    <button class="alert alert-${severityClass(a.severity)}" type="button" data-alert="${i}">
      <span class="alert-icon">${ICON.warning}</span>
      <span class="alert-text"><strong>${escapeHtml(a.event)}</strong>
        <span>${a.ends ? `Until ${escapeHtml(fmtWeekday(a.ends, m.timezone))} ${escapeHtml(fmtTime(a.ends, m.timezone))} · ` : ''}${escapeHtml(a.severity)} · Tap for details</span></span>
    </button>`).join('');
}
function openAlert(a, m) {
  const dlg = $('#alert-dialog');
  dlg.querySelector('.dlg-body').innerHTML = `
    <h2>${escapeHtml(a.event)}</h2>
    <p class="dlg-meta">${escapeHtml(a.severity)} · ${escapeHtml(a.sender)}${a.ends ? ` · until ${escapeHtml(fmtWeekday(a.ends, m.timezone))} ${escapeHtml(fmtTime(a.ends, m.timezone))}` : ''}</p>
    <p class="dlg-headline">${escapeHtml(a.headline)}</p>
    <div class="dlg-text">${escapeHtml(a.description)}</div>
    ${a.instruction ? `<h3>What to do</h3><div class="dlg-text">${escapeHtml(a.instruction)}</div>` : ''}`;
  dlg.showModal();
}

// ---- Current conditions ----
function nowHtml(m) {
  const c = m.current;
  const today = m.daily[m.todayIdx];
  const u = state.units;
  const trendIcon = c.pressureTrend ? { rising: ICON.arrowUp, falling: ICON.arrowDown, steady: ICON.arrowFlat }[c.pressureTrend.dir] : '';
  const trendText = c.pressureTrend ? { rising: 'Rising', falling: 'Falling', steady: 'Steady' }[c.pressureTrend.dir] : '';
  const aq = m.aq ? aqiCategory(m.aq.usAqi) : null;
  const tile = {
    wind: () => `<span class="tile-label">Wind</span><span class="tile-value">${unitSplit(fmtWind(c.windKmh, u))} ${compass(c.windDir)}</span><span class="tile-sub">Gusts ${fmtWind(c.gustKmh, u)}</span>`,
    humidity: () => `<span class="tile-label">Humidity</span><span class="tile-value">${c.humidity != null ? Math.round(c.humidity) + '%' : '–'}</span>`,
    pressure: () => `<span class="tile-label">Pressure</span><span class="tile-value">${unitSplit(fmtPressure(c.pressure, u))}</span><span class="tile-sub trend">${trendIcon} ${trendText}</span>`,
    aqi: () => `<span class="tile-label">Air quality</span>${aq
      ? `<span class="tile-value">${Math.round(m.aq.usAqi)}</span><span class="tile-sub"><span class="status-dot status-${aq.status}" aria-hidden="true"></span>${aq.label}</span>`
      : '<span class="tile-value">–</span>'}`,
    uv: () => `<span class="tile-label">UV index</span><span class="tile-value">${today?.uv != null ? Math.round(today.uv) : '–'}</span><span class="tile-sub">${uvCategory(today?.uv)}</span>`,
    moon: () => {
      const mp = moonFor(Date.now(), m);
      const pct = Math.round(illumination(mp.phase) * 100);
      const time = (t) => (t ? fmtTime(t, m.timezone) : '–');
      return `<span class="tile-label">Moon</span>
        <span class="tile-value tile-moon">${moonIcon(mp, 22)} ${pct}% <span class="tile-unit">lit</span></span>
        <span class="tile-sub">${phaseName(mp.phase)}</span>
        <span class="tile-sub">↑ ${time(today?.moonrise)}</span>
        <span class="tile-sub">↓ ${time(today?.moonset)}</span>`;
    },
    sun: () => `<span class="tile-label">Sun</span><span class="tile-value tile-small">↑ ${today ? fmtTime(today.sunrise, m.timezone) : '–'}</span><span class="tile-value tile-small">↓ ${today ? fmtTime(today.sunset, m.timezone) : '–'}</span>`,
  };
  const tileIds = state.layout.tiles.filter((x) => x.visible).map((x) => x.id);
  const tilesHtml = tileIds.length
    ? `<div class="tiles">${tileIds.map((id) => `<div class="tile" data-tile="${id}">${tile[id]()}</div>`).join('')}</div>`
    : '';
  return `
    <div class="now-top">
      <div class="now-temp">${fmtTemp(c.tempC, u)}</div>
      <div class="now-icon">${weatherIcon(c.kind, c.isDay, 76, c.text, c.isDay ? null : moonFor(Date.now(), m))}</div>
    </div>
    <div class="now-text">${escapeHtml(c.text)}</div>
    <div class="now-sub">Feels like ${fmtTemp(c.feelsC, u)} · H ${fmtTemp(today?.high, u)} · L ${fmtTemp(today?.low, u)}</div>
    ${tilesHtml}
    <div class="now-place">${fmtCoords(m.place.lat, m.place.lon)}${m.elevation != null ? ` · ${fmtElevation(m.elevation, u)}` : ''}</div>`;
}

/** "29.88 inHg" → value with a smaller unit, so tiles fit on narrow phones. */
function unitSplit(str) {
  const m = /^(\S+) (.+)$/.exec(str);
  return m ? `${m[1]} <span class="tile-unit">${escapeHtml(m[2])}</span>` : escapeHtml(str);
}

// ---- Daily ----
function dailyHtml(m) {
  const days = m.daily.slice(m.todayIdx, m.todayIdx + 7);
  const lo = Math.min(...days.map((d) => d.low));
  const hi = Math.max(...days.map((d) => d.high));
  const span = hi - lo || 1;
  const u = state.units;
  return days.map((d, k) => {
    const left = ((d.low - lo) / span) * 100;
    const width = Math.max(4, ((d.high - d.low) / span) * 100);
    const c1 = tempColorForUnits(convTemp(d.low, u), u);
    const c2 = tempColorForUnits(convTemp(d.high, u), u);
    const name = k === 0 ? 'Today' : fmtWeekday(d.date + 12 * 3600e3, m.timezone);
    const mp = moonFor(d.date + 12 * 3600e3, m);
    const moonText = `${phaseName(mp.phase)}, ${Math.round(illumination(mp.phase) * 100)}% lit`;
    const details = d.nws?.length
      ? d.nws.map((p) => `<p><strong>${escapeHtml(p.name)}:</strong> ${escapeHtml(p.detailedForecast)}</p>`).join('') + `<p class="day-moon">${moonIcon(mp, 18)} Moon: ${moonText}</p>` + '<p class="src">National Weather Service</p>'
      : `<p>${escapeHtml(codeText(d.code))}. High ${fmtTemp(d.high, u)}, low ${fmtTemp(d.low, u)}.
          ${d.pop != null ? `Chance of precipitation ${d.pop}%.` : ''} ${d.precipSum > 0 ? `Total ${fmtPrecip(d.precipSum, u)}.` : ''}
          ${d.uv != null ? `UV index ${Math.round(d.uv)}.` : ''}</p><p class="day-moon">${moonIcon(mp, 18)} Moon: ${moonText}</p><p class="src">Open-Meteo</p>`;
    return `<li class="day">
      <button class="day-row" type="button" aria-expanded="false" aria-controls="day-${k}">
        <span class="day-name">${name}</span>
        <span class="day-icon">${weatherIcon(codeKind(d.code), true, 28, codeText(d.code))}</span>
        <span class="day-pop">${d.pop >= 20 ? `${d.pop}%` : ''}</span>
        <span class="day-moonicon">${moonIcon(mp, 18, `Moon: ${moonText}`)}</span>
        <span class="day-lo">${fmtTemp(d.low, u)}</span>
        <span class="day-bar" aria-hidden="true"><span style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%;background:linear-gradient(90deg,${c1},${c2})"></span></span>
        <span class="day-hi">${fmtTemp(d.high, u)}</span>
      </button>
      <div class="day-details" id="day-${k}" hidden>${details}</div>
    </li>`;
  }).join('');
}

function footerHtml(m) {
  let note = '';
  if (m.nwsStatus === 'unavailable') note = '<p class="foot-note">NWS unavailable right now — showing Open-Meteo data only.</p>';
  else if (m.nwsStatus === 'partial') note = '<p class="foot-note">Some NWS data didn’t load — gaps filled from Open-Meteo.</p>';
  return `${note}
    <p>Updated ${timeAgo(m.fetchedAt)} · ${escapeHtml(fmtWeekday(m.fetchedAt, m.timezone))} ${escapeHtml(fmtTime(m.fetchedAt, m.timezone))}</p>
`;
}

function bindContent(main) {
  main.querySelectorAll('[data-alert]').forEach((b) => b.addEventListener('click', () => openAlert(state.view.alerts[Number(b.dataset.alert)], state.view)));
  main.querySelectorAll('.day-row').forEach((b) => b.addEventListener('click', () => {
    const open = b.getAttribute('aria-expanded') === 'true';
    b.setAttribute('aria-expanded', String(!open));
    document.getElementById(b.getAttribute('aria-controls')).hidden = open;
  }));
}

// ---------------- Header controls ----------------

$('#loc-btn').addEventListener('click', () => sheet.open());
$('#fav-btn').addEventListener('click', () => {
  const sel = state.selection;
  if (!sel || sel.type === 'current') return;
  if (places.isFavorite(sel.place)) places.removeFavorite(sel.place); else places.addFavorite(sel.place);
  renderHeader();
  renderPager();
});
$('#settings-btn').addEventListener('click', () => settings.open());
$('#alert-dialog').addEventListener('click', (e) => {
  if (e.target.matches('#alert-dialog, .dlg-close')) $('#alert-dialog').close();
});

// ---------------- Gestures: swipe between places, pull to refresh ----------------

let touch = null;
document.addEventListener('touchstart', (e) => {
  if (document.body.classList.contains('sheet-open') || document.body.classList.contains('radar-full') || e.touches.length !== 1) { touch = null; return; }
  const t = e.touches[0];
  touch = {
    x: t.clientX, y: t.clientY, dx: 0, dy: 0,
    inHScroll: !!e.target.closest('.hscroll'),
    atTop: window.scrollY <= 0,
  };
}, { passive: true });
document.addEventListener('touchmove', (e) => {
  if (!touch) return;
  const t = e.touches[0];
  touch.dx = t.clientX - touch.x;
  touch.dy = t.clientY - touch.y;
  if (touch.atTop && touch.dy > 0 && Math.abs(touch.dy) > Math.abs(touch.dx) && state.selection) {
    const pull = Math.min(90, touch.dy * 0.5);
    $('#ptr').style.transform = `translateY(${pull}px)`;
    $('#ptr').classList.toggle('is-ready', pull >= 45);
    $('#ptr').style.opacity = String(Math.min(1, pull / 45));
  }
}, { passive: true });
document.addEventListener('touchend', () => {
  if (!touch) return;
  const { dx, dy, inHScroll, atTop } = touch;
  touch = null;
  const ptr = $('#ptr');
  const ready = ptr.classList.contains('is-ready');
  ptr.style.transform = '';
  ptr.style.opacity = '';
  ptr.classList.remove('is-ready');
  if (atTop && ready) { refresh(); return; }
  if (!inHScroll && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) swipe(dx < 0 ? 1 : -1);
});

function swipe(dir) {
  const list = pagerList();
  if (list.length < 2) return;
  let i = pagerIndex(list);
  i = i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
  const main = $('#content');
  main.classList.remove('slide-left', 'slide-right');
  void main.offsetWidth;
  main.classList.add(dir > 0 ? 'slide-left' : 'slide-right');
  select(list[i]);
  if (list[i].type === 'current') refreshCurrentLocation();
}

function refresh() {
  if (!state.selection) return;
  if (state.selection.type === 'current') refreshCurrentLocation();
  else load();
}

// Keyboard: left/right arrows switch places when not inside a scroller.
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, .hscroll, dialog, .radar') || document.body.classList.contains('sheet-open') || document.body.classList.contains('radar-full')) return;
  if (e.key === 'ArrowRight') swipe(1);
  if (e.key === 'ArrowLeft') swipe(-1);
});

// ---------------- Lifecycle ----------------

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.model && Date.now() - state.model.fetchedAt > STALE_MS) refresh();
});
window.addEventListener('online', () => { if (state.offline) refresh(); });

let resizeTimer;
let lastWidth = window.innerWidth;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (window.innerWidth !== lastWidth) { lastWidth = window.innerWidth; drawGraph(); }
  }, 150);
});

// Keep "updated X ago" fresh
setInterval(() => { if (state.model && !document.hidden) renderStatus(); }, 60000);

function start() {
  const last = places.getLast();
  if (last?.type === 'place' && last.place) {
    select({ type: 'place', place: last.place });
  } else if (last?.type === 'current') {
    const saved = places.getSavedCurrentPlace();
    if (saved) {
      select({ type: 'current', place: saved }, { refresh: false });
      refreshCurrentLocation();
    } else {
      render();
    }
  } else {
    render();
  }
}
start();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // When a new version's service worker takes over, reload once so the new files are used.
  // (Skipped on the very first install, when there's nothing old to replace.)
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    // Home Screen apps on iPhone often resume instead of relaunching, so check for a new
    // version every time the app comes back to the foreground, and hourly while open.
    const check = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, 60 * 60 * 1000);
  }).catch(() => {});
}

// For tests and debugging
window.__wx = { state, select, refresh };

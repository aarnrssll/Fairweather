// App shell: state, choosing a place, loading weather, drawing the main screen.
// Sections live in js/sections/, settings in js/settings.js, gestures in js/gestures.js.

import * as settings from './settings.js';
import * as places from './places.js';
import { getCachedWeather, setCachedWeather } from './cache.js';
import { loadWeather, forNow } from './weather.js';
import { renderMeteogram } from './meteogram.js';
import { getSpread, spreadHas, spreadVariablesNeeded, SPREAD_MAX_AGE_MS } from './ensemble.js';
import { mountRadar, destroyRadar } from './radar.js';
import { createSettingsSheet } from './settings-sheet.js';
import { createLocationsSheet } from './locations-sheet.js';
import { applyTheme } from './theme.js';
import { setupGestures } from './gestures.js';
import { watchForUpdates } from './updates.js';
import { isInstalled, showInstallSteps, installLinkText } from './install.js';
import { BUILD } from './version.js';
import { weatherIcon, ICON } from './icons.js';
import { timeAgo, escapeHtml } from './format.js';
import { alertsHtml, bindAlerts } from './sections/alerts.js';
import { nowHtml } from './sections/now.js';
import { dailyHtml, bindDaily } from './sections/daily.js';
import { footerHtml, shareApp } from './sections/footer.js';

settings.runMigrations(); // before any setting is read

const STALE_MS = 10 * 60 * 1000;
const SAVE_FRESH_MS = 30 * 60 * 1000; // background-saved forecasts are refreshed when older than this
const $ = (s) => document.querySelector(s);

const state = {
  units: settings.getUnits(), // { temp, wind, precip, pressure }
  layout: settings.getLayout(), // order/visibility of sections and condition tiles
  selection: null, // { type: 'current' | 'place', place }
  model: null,
  offline: false, // showing saved data because the last update failed
  offlineReason: null, // 'offline' (phone has no connection), 'unreachable' (service didn't answer) or 'error'
  view: null, // the model adjusted to the present moment (see forNow)
  error: null,
  loading: false,
  seq: 0,
  graph: null,
  graphFull: false, // forecast graph shown full screen
};

const sheet = createLocationsSheet({
  onSelect: (sel) => select(sel),
  onFavoritesChanged: () => { renderHeader(); renderPager(); setTimeout(saveOthers, 500); },
  getUnits: () => state.units,
  getSelection: () => state.selection,
});

applyTheme(settings.getTheme());

const settingsSheet = createSettingsSheet({
  getTheme: () => settings.getTheme(),
  setTheme: (id) => { settings.setTheme(id); applyTheme(id); },
  getUnits: () => state.units,
  setUnits: (u) => { settings.setUnits(u); state.units = settings.getUnits(); render(); },
  getLayout: () => settings.getLayout(),
  setLayout: (l) => {
    settings.setLayout(l);
    state.layout = settings.getLayout();
    render();
    // A longer graph period than the saved forecast covers: fetch more days.
    if (state.model && forecastDays(state.model) < state.layout.graphDays) load();
    ensureSpread(); // switching "Range of model runs" on fetches it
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
  const provider = v.backup ? 'National Weather Service' : 'Open-Meteo';
  info.source = c.source === 'NWS'
    ? `Observed at ${c.station}, ${timeAgo(c.time)} (National Weather Service)`
    : c.source === 'Forecast'
      ? `Forecast for this hour, from weather saved ${timeAgo(v.fetchedAt)} (${provider})`
      : c.source === 'NWS forecast'
        ? 'Forecast for this hour (National Weather Service)'
        : 'Model estimate (Open-Meteo)';
  if (v.backup) info.source += '. Open-Meteo isn’t responding, so the NWS forecast is shown.';
  return info;
}

// ---------------- Selection & loading ----------------

function select(sel, { refresh = true } = {}) {
  resetUpgrade(); // a new place starts the backup recheck schedule over
  state.selection = sel;
  places.setLast(sel);
  state.error = null;
  state.offline = false;
  const cached = getCachedWeather(sel.place);
  state.model = cached || null;
  render();
  if (refresh) load();
  else ensureSpread();
}

/**
 * The confidence bands' data: how much the runs of a weather ensemble disagree, from Open-Meteo's ensemble
 * service (js/ensemble.js). Only for the ranges that are switched on (Temperature, Pressure, Wind gusts) while
 * their graph is showing, all in ONE request (each variable costs about 3 requests), at most once every 6
 * hours per place, and only for the place on screen. A failure is ignored: the band just isn't drawn. It's
 * saved with the forecast, so it also works with no connection.
 */
let spreadFor = null; // the place a spread request is in flight for
async function ensureSpread() {
  const m = state.model;
  const sel = state.selection;
  if (!m || !sel || m.backup || navigator.onLine === false) return;
  const need = spreadVariablesNeeded(state.layout);
  if (!need.length) return;
  if (m.spread && spreadHas(m.spread, need) && Date.now() - m.spread.fetchedAt < SPREAD_MAX_AGE_MS) return;
  const id = places.placeId(sel.place);
  if (spreadFor === id) return;
  spreadFor = id;
  try {
    const spread = await getSpread(sel.place, need);
    const now = state.model;
    // Ignore the answer if you've gone to another place meanwhile.
    if (!now || !state.selection || places.placeId(state.selection.place) !== id) return;
    now.spread = spread;
    setCachedWeather(state.selection.place, now);
    drawGraph();
  } catch { /* no band this time */ } finally {
    if (spreadFor === id) spreadFor = null;
  }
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
    // Keep the confidence band's data (it's fetched separately) while the new forecast replaces the old.
    if (state.model?.spread) model.spread = state.model.spread;
    state.model = model;
    state.offline = false;
    state.error = null;
    setCachedWeather(sel.place, model);
    setTimeout(saveOthers, 1500);
    scheduleUpgrade(model);
    ensureSpread();
  } catch (e) {
    if (seq !== state.seq) return;
    // Only the phone being offline counts as "no connection". A service that didn't answer is
    // reported as such; anything else (including a bug in the app) is a plain load error.
    const reason = navigator.onLine === false ? 'offline'
      : (e.kind === 'timeout' || e.kind === 'network' || (e.kind === 'http' && (e.status === 429 || e.status >= 500))) ? 'unreachable'
        : 'error';
    state.offlineReason = reason;
    if (state.model) state.offline = true;
    if (state.model?.backup) scheduleUpgrade(state.model); // a failed recheck doesn't end the schedule
    if (!state.model) state.error = {
      offline: 'No connection, and there’s no saved forecast for this place yet. It will load when you’re back online.',
      unreachable: 'Couldn’t reach the forecast service. It may be busy, or blocked on this network. Pull down to try again.',
      error: 'Couldn’t load the forecast. Pull down to try again.',
    }[reason];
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
      const saved = getCachedWeather(place);
      if (saved && Date.now() - saved.fetchedAt < SAVE_FRESH_MS && forecastDays(saved) >= state.layout.graphDays) continue;
      try {
        const model = await loadWeather(place, { days: state.layout.graphDays, why: 'saving' });
        if (place.isCurrent && place.name) model.place.name = place.name;
        setCachedWeather(place, model);
      } catch {
        if (navigator.onLine === false) break;
      }
    }
  } finally {
    saving = false;
  }
}

/**
 * While the backup (NWS) forecast is showing, try Open-Meteo again (while the app is on screen) and switch
 * back once it answers: after 15 s, after 45 s more, then every 2 minutes. A short outage clears quickly; a
 * long one settles at the slow pace. Pull to refresh, a new place, or coming back to the app starts over.
 */
const UPGRADE_DELAYS_MS = [15 * 1000, 45 * 1000, 2 * 60 * 1000]; // the last one repeats
let upgradeTimer = null;
let upgradeTries = 0;
function resetUpgrade() {
  clearTimeout(upgradeTimer);
  upgradeTries = 0;
}
function scheduleUpgrade(model) {
  clearTimeout(upgradeTimer);
  if (!model?.backup) { upgradeTries = 0; return; }
  upgradeTimer = setTimeout(() => {
    if (state.model?.backup && !document.hidden && !state.loading) { upgradeTries++; load(); }
    else scheduleUpgrade(state.model);
  }, UPGRADE_DELAYS_MS[Math.min(upgradeTries, UPGRADE_DELAYS_MS.length - 1)]);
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
    main.querySelector('#welcome-install')?.addEventListener('click', showInstallSteps);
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
    radar: () => `<section class="section radar-card" data-section="radar" aria-labelledby="radar-h">
      <h2 id="radar-h">Radar</h2>
      <div id="radar"></div>
    </section>`,
    graph: () => `<section class="section graph-card${state.graphFull ? ' is-full' : ''}" data-section="graph" aria-labelledby="graph-h">
      <div class="card-head">
        <h2 id="graph-h">Forecast graph</h2>
        <button class="icon-btn graph-expand" type="button"></button>
      </div>
      <p class="graph-tip" id="graph-tip"${settings.graphHintSeen() ? ' hidden' : ''}>Tap the graph to pick an hour, open Details for its values, or swipe for more days.</p>
      <div id="graph"></div>
    </section>`,
    daily: () => `<section class="section" data-section="daily" aria-labelledby="daily-h">
      <h2 id="daily-h">Next 7 days</h2>
      <ul class="daily">${dailyHtml(m, state.units)}</ul>
    </section>`,
  };
  const shown = state.layout.sections.filter((x) => x.visible).map((x) => x.id);
  main.innerHTML = `
    <section id="alerts" aria-label="Weather alerts">${alertsHtml(m)}</section>
    <section class="now panel" aria-label="Current conditions">${nowHtml(m, { units: state.units, tiles: state.layout.tiles })}</section>
    ${shown.map((id) => sectionHtml[id]()).join('')}
    <footer class="foot">${footerHtml(m)}</footer>`;
  const shareBtn = main.querySelector('.share-btn');
  shareBtn?.addEventListener('click', async () => {
    const label = shareBtn.querySelector('.share-label');
    const result = await shareApp();
    if (result === 'copied' || result === 'failed') {
      label.textContent = result === 'copied' ? 'Link copied' : 'Couldn’t share';
      setTimeout(() => { label.textContent = 'Share'; }, 2000);
    }
  });
  if (shown.includes('graph')) {
    main.querySelector('.graph-expand').addEventListener('click', () => setGraphFull(!state.graphFull));
    // The hint goes away for good after the first tap or scroll on the graph.
    const tip = main.querySelector('#graph-tip');
    if (!tip.hidden) {
      const graphEl = main.querySelector('#graph');
      // A swipe starts with a pointerdown too; wheel covers trackpads. (Not 'scroll': the app scrolls the graph itself.)
      // Only on the plot: hiding the hint moves the page, and that must not happen under a tap on the Details row.
      const seen = (e) => {
        if (!e.target.closest('.mg-scroll')) return;
        tip.hidden = true;
        settings.setGraphHintSeen();
        graphEl.removeEventListener('pointerdown', seen);
        graphEl.removeEventListener('wheel', seen);
      };
      graphEl.addEventListener('pointerdown', seen);
      graphEl.addEventListener('wheel', seen, { passive: true });
    }
    setGraphFull(state.graphFull, { redraw: false });
    drawGraph();
  } else {
    setGraphFull(false, { redraw: false });
  }
  if (shown.includes('radar')) state.radar = mountRadar(document.getElementById('radar'), m.place, m.timezone);
  else { destroyRadar(); state.radar = null; }
  bindAlerts(main, () => state.view);
  bindDaily(main);
}

function drawGraph() {
  const el = document.getElementById('graph');
  if (!el || !state.model) return;
  // Keep the hour in view and the selected hour across redraws (the width of an hour changes on rotation).
  const prev = el.querySelector('.mg-scroll') && state.graph?.pxPerHour
    ? { hour: el.querySelector('.mg-scroll').scrollLeft / state.graph.pxPerHour, selected: state.graph.selected }
    : null;
  const H = state.model.hourly;
  const has = (arr) => !!arr?.some((v) => v != null);
  // Leave out graphs with no data (e.g. pressure and UV while the backup forecast is showing).
  const hasData = {
    pressure: has(H.pressure), ptrend: has(H.pressure), uv: has(H.uv), humidity: has(H.humidity),
    snowdepth: has(H.snowDepth), freeze: has(H.freezeLevel),
  };
  const draw = (fitHeight) => renderMeteogram(el, forNow(state.model), state.units, {
    panels: state.layout.graphs.filter((x) => x.visible && hasData[x.id] !== false).map((x) => x.id),
    days: state.layout.graphDays,
    extras: state.layout.graphExtras,
    fitHeight,
    detailsOpen: settings.graphDetailsOpen(),
    onDetails: (open) => {
      settings.setGraphDetailsOpen(open);
      const tip = document.getElementById('graph-tip');
      if (tip && !tip.hidden) { tip.hidden = true; settings.setGraphHintSeen(); } // opening Details is what the hint pointed to
      if (state.graphFull) drawGraph(); // full screen fits the graph under the row, so it refits
    },
  });
  // Full screen: fill the space under the readout (measured after a first draw, since its height varies).
  const readoutH = () => el.querySelector('.mg-readout')?.offsetHeight ?? 0;
  if (state.graphFull) {
    const guess = settings.graphDetailsOpen() ? 90 : 48; // the readout's height; measured below and corrected if off
    state.graph = draw(el.clientHeight - guess);
    if (Math.abs(readoutH() - guess) > 2) state.graph = draw(el.clientHeight - readoutH());
  } else {
    state.graph = draw(null);
  }
  if (prev) {
    if (prev.selected != null && prev.selected < state.graph.hours) state.graph.select(prev.selected);
    const sc = el.querySelector('.mg-scroll');
    if (sc) sc.scrollLeft = prev.hour * state.graph.pxPerHour;
  }
}

// ---- Full-screen graph (follows the phone's rotation) ----
function setGraphFull(on, { redraw = true } = {}) {
  state.graphFull = on;
  document.body.classList.toggle('graph-full', on);
  const card = document.querySelector('.graph-card');
  if (!card) return;
  card.classList.toggle('is-full', on);
  const btn = card.querySelector('.graph-expand');
  btn.innerHTML = on ? ICON.close : ICON.expand;
  btn.setAttribute('aria-label', on ? 'Close full screen graph' : 'Full screen graph');
  if (redraw) {
    drawGraph();
    if (!on) card.scrollIntoView({ block: 'nearest' });
  }
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.graphFull) setGraphFull(false); });

/** The favorite the header's star stands for: the place on screen, or for Current location one saved close by. */
function selectedFavorite() {
  const sel = state.selection;
  if (!sel) return null;
  if (sel.type === 'current') return places.favoriteNear(sel.place);
  return places.isFavorite(sel.place) ? sel.place : null;
}

function renderHeader() {
  const sel = state.selection;
  const btn = $('#loc-btn');
  const name = sel ? places.placeLabel(sel.place) : 'Choose a place';
  btn.querySelector('.loc-name').textContent = name || 'Current location';
  btn.querySelector('.loc-pin').innerHTML = sel?.type === 'current' ? ICON.locate : '';
  const fav = $('#fav-btn');
  fav.hidden = !sel;
  if (sel) {
    const on = !!selectedFavorite();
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
    const why = { offline: 'No connection', unreachable: 'Forecast service not responding' }[state.offlineReason] || 'Couldn’t update';
    html = `<div class="status">${why} · showing weather saved ${timeAgo(m.fetchedAt)}</div>`;
  }
  else if (state.loading && m) html = '<div class="status is-quiet">Updating…</div>';
  el.innerHTML = html;
}

function welcomeHtml() {
  return `<div class="welcome">
    <img class="welcome-logo" src="icons/icon-192.png" width="88" height="88" alt="">
    <h1>Fairweather</h1>
    <p>The forecast, without the subscription.</p>
    <button class="btn" id="welcome-locate" type="button">${ICON.locate} Use my location</button>
    <button class="btn btn-secondary" id="welcome-search" type="button">${ICON.search} Search for a place</button>
    ${isInstalled() ? '' : `<button class="text-btn welcome-install" id="welcome-install" type="button">${installLinkText()}</button>`}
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

// ---------------- Header controls ----------------

$('#loc-btn').addEventListener('click', () => sheet.open());
$('#fav-btn').addEventListener('click', () => {
  const sel = state.selection;
  if (!sel) return;
  const fav = selectedFavorite();
  // On Current location this saves the spot you're at now, as a favorite that stays put.
  if (fav) places.removeFavorite(fav); else places.addFavorite(sel.place);
  renderHeader();
  renderPager();
});
$('#settings-btn').addEventListener('click', () => settingsSheet.open());
for (const id of ['#alert-dialog', '#install-dialog']) {
  $(id).addEventListener('click', (e) => {
    if (e.target.matches(`${id}, .dlg-close`)) $(id).close(); // tap outside or Close
  });
}

// ---------------- Gestures: swipe between places, pull to refresh ----------------

setupGestures({ onSwipe: swipe, onRefresh: refresh, canRefresh: () => !!state.selection });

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
  resetUpgrade();
  if (state.selection.type === 'current') refreshCurrentLocation();
  else load();
}

// ---------------- Lifecycle ----------------

document.addEventListener('visibilitychange', () => {
  // Back in the app with the backup still showing: recheck Open-Meteo soon (a connection that was waking up may be fine now)
  if (document.visibilityState === 'visible' && state.model?.backup && !state.loading) { upgradeTries = 0; scheduleUpgrade(state.model); }
  if (document.visibilityState === 'visible' && state.model && Date.now() - state.model.fetchedAt > STALE_MS) refresh();
});
window.addEventListener('online', () => { if (state.offline) refresh(); });

let resizeTimer;
let lastWidth = window.innerWidth;
let lastHeight = window.innerHeight;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    // Redraw on a width change (rotation); in full screen also on a height change, since panels fit the height.
    const changed = window.innerWidth !== lastWidth || (state.graphFull && window.innerHeight !== lastHeight);
    lastWidth = window.innerWidth;
    lastHeight = window.innerHeight;
    if (changed) drawGraph();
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
// The graph's axis column is sized to its labels; measure again once the web fonts have loaded.
// (document.fonts.load starts loading the two fonts the labels use, whether or not any text is using them yet.)
if (document.fonts?.load) {
  Promise.all([document.fonts.load('500 12px "Barlow Condensed"'), document.fonts.load('500 9.5px "Barlow"')])
    .then(() => { if (state.model) drawGraph(); }).catch(() => {});
}

watchForUpdates();

// For tests and debugging
window.__wx = { state, select, refresh };

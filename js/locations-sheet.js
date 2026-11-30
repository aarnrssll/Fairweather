// The Locations sheet: current location, search, favorites (add, remove, reorder).

import * as places from './places.js';
import { getCachedWeather } from './cache.js';
import { searchPlaces, getCurrentMany } from './sources/openmeteo.js';
import { weatherIcon, ICON } from './icons.js';
import { codeKind, fmtTemp, escapeHtml } from './format.js';
import { forNow } from './weather.js';
import { moonFor } from './moon.js';

export function createLocationsSheet({ onSelect, onFavoritesChanged, getUnits, getSelection }) {
  const sheet = document.getElementById('sheet');
  const input = sheet.querySelector('#search-input');
  const results = sheet.querySelector('#search-results');
  const currentRow = sheet.querySelector('#current-row');
  const locError = sheet.querySelector('#loc-error');
  const favList = sheet.querySelector('#fav-list');
  const editBtn = sheet.querySelector('#fav-edit');
  const favEmpty = sheet.querySelector('#fav-empty');
  let editing = false;
  let searchTimer = null;
  let searchSeq = 0;
  let lastResults = [];
  const temps = new Map(); // placeId -> { temp, kind, isDay }

  function open() {
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    requestAnimationFrame(() => sheet.classList.add('is-open'));
    editing = false;
    renderCurrent();
    renderFavorites();
    refreshTemps();
  }
  function close() {
    sheet.classList.remove('is-open');
    document.body.classList.remove('sheet-open');
    input.blur();
    setTimeout(() => { sheet.hidden = true; }, 220);
    input.value = '';
    results.innerHTML = '';
    locError.hidden = true;
  }

  sheet.querySelector('#sheet-done').addEventListener('click', close);
  sheet.querySelector('.sheet-backdrop').addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) close(); });

  // ---- Current location ----
  function renderCurrent() {
    const saved = places.getSavedCurrentPlace();
    const sel = getSelection();
    const t = saved ? temps.get(places.placeId(saved)) : null;
    currentRow.classList.toggle('is-selected', sel?.type === 'current');
    currentRow.querySelector('.row-sub').textContent = saved ? places.placeLabel(saved) : 'Use your phone’s location';
    currentRow.querySelector('.row-end').innerHTML = t ? tempBadge(t) : '';
  }
  currentRow.addEventListener('click', async () => {
    locError.hidden = true;
    currentRow.classList.add('is-busy');
    currentRow.querySelector('.row-sub').textContent = 'Finding your location…';
    try {
      const place = await places.locate();
      onSelect({ type: 'current', place });
      close();
    } catch (e) {
      showLocationError(e);
      renderCurrent();
    } finally {
      currentRow.classList.remove('is-busy');
    }
  });

  function showLocationError(e) {
    locError.hidden = false;
    if (e.code === 'denied') {
      locError.innerHTML = `<strong>Location access is off.</strong> To turn it on, open the iPhone <em>Settings</em> app →
        <em>Privacy &amp; Security</em> → <em>Location Services</em> → <em>Safari Websites</em>, and choose
        <em>While Using the App</em>. Or search for a place below.`;
    } else {
      locError.innerHTML = `<strong>${escapeHtml(e.message || 'Couldn’t find your location.')}</strong> Try again, or search for a place below.`;
    }
  }

  // ---- Search ----
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = input.value;
    if (q.trim().length < 2) { results.innerHTML = ''; lastResults = []; return; }
    searchTimer = setTimeout(() => runSearch(q), 300);
  });
  input.form?.addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(searchTimer); runSearch(input.value); });

  async function runSearch(q) {
    const seq = ++searchSeq;
    results.innerHTML = '<li class="row-note">Searching…</li>';
    try {
      const list = await searchPlaces(q);
      if (seq !== searchSeq) return;
      lastResults = list;
      renderResults();
    } catch {
      if (seq !== searchSeq) return;
      results.innerHTML = '<li class="row-note">Search isn’t available right now. Check your connection and try again.</li>';
    }
  }

  function renderResults() {
    if (!lastResults.length) {
      results.innerHTML = '<li class="row-note">No places found. Try a city name, “City, State”, or a ZIP code.</li>';
      return;
    }
    results.innerHTML = lastResults.map((p, i) => {
      const fav = places.isFavorite(p);
      return `<li class="row" data-i="${i}">
        <button class="row-main" type="button" data-act="pick" data-i="${i}">
          <span class="row-title">${escapeHtml(p.name)}</span>
          <span class="row-sub">${escapeHtml(places.placeSubtitle(p))}</span>
        </button>
        <button class="icon-btn star-btn${fav ? ' is-on' : ''}" type="button" data-act="star" data-i="${i}"
          aria-pressed="${fav}" aria-label="${fav ? 'Remove from' : 'Add to'} favorites: ${escapeHtml(places.placeLabel(p))}">
          ${fav ? ICON.starFilled : ICON.star}</button>
      </li>`;
    }).join('');
  }
  results.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const p = lastResults[Number(btn.dataset.i)];
    if (btn.dataset.act === 'pick') {
      onSelect({ type: 'place', place: p });
      close();
    } else {
      if (places.isFavorite(p)) places.removeFavorite(p); else places.addFavorite(p);
      renderResults();
      renderFavorites();
      refreshTemps();
      onFavoritesChanged();
    }
  });

  // ---- Favorites ----
  function renderFavorites() {
    const favs = places.getFavorites();
    favEmpty.hidden = favs.length > 0;
    editBtn.hidden = favs.length === 0;
    if (!favs.length) editing = false;
    editBtn.textContent = editing ? 'Done' : 'Edit';
    favList.classList.toggle('is-editing', editing);
    const sel = getSelection();
    const selId = sel?.type === 'place' ? places.placeId(sel.place) : null;
    favList.innerHTML = favs.map((p, i) => {
      const t = temps.get(places.placeId(p));
      const label = escapeHtml(places.placeLabel(p));
      return `<li class="row${places.placeId(p) === selId ? ' is-selected' : ''}" data-i="${i}">
        ${editing ? `<button class="icon-btn" type="button" data-act="remove" data-i="${i}" aria-label="Remove ${label}">${ICON.remove}</button>` : ''}
        <button class="row-main" type="button" data-act="pick" data-i="${i}" ${editing ? 'tabindex="-1"' : ''}>
          <span class="row-title">${escapeHtml(p.name)}</span>
          <span class="row-sub">${escapeHtml(places.placeSubtitle(p))}</span>
        </button>
        ${editing
          ? `<span class="reorder">
              <button class="icon-btn" type="button" data-act="up" data-i="${i}" aria-label="Move ${label} up" ${i === 0 ? 'disabled' : ''}>${ICON.up}</button>
              <button class="icon-btn" type="button" data-act="down" data-i="${i}" aria-label="Move ${label} down" ${i === favs.length - 1 ? 'disabled' : ''}>${ICON.down}</button>
            </span>`
          : `<span class="row-end">${t ? tempBadge(t) : ''}</span>`}
      </li>`;
    }).join('');
  }
  editBtn.addEventListener('click', () => { editing = !editing; renderFavorites(); });
  favList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const favs = places.getFavorites();
    const p = favs[Number(btn.dataset.i)];
    if (!p) return;
    const act = btn.dataset.act;
    if (act === 'pick' && !editing) {
      onSelect({ type: 'place', place: p });
      close();
      return;
    }
    if (act === 'remove') places.removeFavorite(p);
    if (act === 'up') places.moveFavorite(p, -1);
    if (act === 'down') places.moveFavorite(p, 1);
    renderFavorites();
    if (lastResults.length) renderResults();
    onFavoritesChanged();
  });

  function tempBadge(t) {
    return `${weatherIcon(t.kind, t.isDay, 26, '', t.moon)}<span class="row-temp">${fmtTemp(t.temp, getUnits())}</span>`;
  }

  async function refreshTemps() {
    const list = places.getFavorites();
    const cur = places.getSavedCurrentPlace();
    if (cur) list.unshift(cur);
    if (!list.length) return;
    // Saved forecasts first (works with no connection), then live values when available.
    for (const p of list) {
      const saved = getCachedWeather(p);
      if (!saved) continue;
      try {
        const c = forNow(saved).current;
        temps.set(places.placeId(p), { temp: c.tempC, kind: c.kind, isDay: c.isDay, moon: moonFor(Date.now(), saved, p.lat) });
      } catch { /* ignore a malformed saved entry */ }
    }
    if (!sheet.hidden) { renderCurrent(); renderFavorites(); }
    if (navigator.onLine === false) return;
    try {
      const data = await getCurrentMany(list);
      data.forEach((d, i) => {
        if (d?.current) {
          temps.set(places.placeId(list[i]), {
            temp: d.current.temperature_2m, kind: codeKind(d.current.weather_code), isDay: !!d.current.is_day,
            moon: moonFor(Date.now(), getCachedWeather(list[i]), list[i].lat),
          });
        }
      });
      if (!sheet.hidden) { renderCurrent(); renderFavorites(); }
    } catch { /* temperatures are optional */ }
  }

  return { open, close, showLocationError };
}

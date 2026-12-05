// Settings sheet: units per measurement, and the order and visibility of
// main-screen sections and current-condition tiles. Changes apply immediately.

import { UNIT_OPTIONS, UNIT_PRESETS, escapeHtml, fmtWeekday, fmtTime } from './format.js';
import { summary as connectionSummary, clearLog } from './connection-log.js';
import { SECTIONS, TILES, GRAPHS, GRAPH_DAYS_MIN, GRAPH_DAYS_MAX, GRAPH_EXTRAS, defaultLayout, setGraphDetailsOpen } from './settings.js';
import { ICON } from './icons.js';
import { THEMES } from './themes.js';
import { installSectionHtml } from './install.js';

const UNIT_ROWS = [['temp', 'Temperature'], ['wind', 'Wind'], ['precip', 'Precipitation'], ['pressure', 'Pressure']];
const sameUnits = (a, b) => Object.keys(UNIT_OPTIONS).every((k) => a[k] === b[k]);

export function createSettingsSheet({ getTheme, setTheme, getUnits, setUnits, getLayout, setLayout, getAbout }) {
  const sheet = document.getElementById('settings');
  const unitsList = sheet.querySelector('#units-list');
  const sectionsList = sheet.querySelector('#sections-list');
  const tilesList = sheet.querySelector('#tiles-list');
  const graphsList = sheet.querySelector('#graphs-list');
  const daysSlider = sheet.querySelector('#graph-days');
  const daysValue = sheet.querySelector('#graph-days-value');
  const extrasList = sheet.querySelector('#graph-extras');
  const LISTS = { sections: [sectionsList, SECTIONS], tiles: [tilesList, TILES], graphs: [graphsList, GRAPHS] };
  const presets = sheet.querySelectorAll('[data-preset]');
  const aboutList = sheet.querySelector('#about');
  const themeGrid = sheet.querySelector('#theme-grid');
  let opener = null;

  function open() {
    opener = document.activeElement;
    connectionOpen = false;
    installOpen = false;
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    requestAnimationFrame(() => sheet.classList.add('is-open'));
    render();
    sheet.querySelector('#settings-done').focus({ preventScroll: true });
  }
  function close() {
    sheet.classList.remove('is-open');
    document.body.classList.remove('sheet-open');
    setTimeout(() => { sheet.hidden = true; }, 220);
    opener?.focus?.({ preventScroll: true });
  }
  sheet.querySelector('#settings-done').addEventListener('click', close);
  sheet.querySelector('.sheet-backdrop').addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) close(); });

  function render() {
    renderThemes();
    renderUnits();
    for (const [kind, [el, known]] of Object.entries(LISTS)) renderOrder(el, kind, known);
    renderDays();
    renderExtras();
    renderInstall();
    renderAbout();
  }

  // ---- Install: the steps are folded away until the row is opened (closed each time Settings opens) ----
  let installOpen = false;
  function renderInstall() {
    const box = sheet.querySelector('#install-section');
    box.innerHTML = installSectionHtml(installOpen);
    box.querySelector('.install-toggle')?.addEventListener('click', (e) => {
      installOpen = !installOpen;
      e.currentTarget.setAttribute('aria-expanded', String(installOpen));
      box.querySelector('#install-steps').hidden = !installOpen;
    });
  }

  // ---- About ----
  let connectionOpen = false; // the failure list under "Open-Meteo connection": closed each time Settings opens
  const link = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
  function renderAbout() {
    const a = getAbout();
    aboutList.innerHTML = `
      <li class="about-item">
        <span class="row-title">Fairweather</span>
        <span class="row-sub" id="about-version">App version ${escapeHtml(a.build)}</span>
        <span class="row-sub" id="about-license">© 2026 Aaron Russell · ${link('https://github.com/aarnrssll/Fairweather/blob/main/LICENSE', 'MIT License')}</span>
      </li>
      ${a.source ? `<li class="about-item" id="about-current">
        <span class="row-title">Current conditions · ${escapeHtml(a.place)}</span>
        <span class="row-sub">${escapeHtml(a.source)}</span>
      </li>` : ''}
      ${connectionHtml()}
      <li class="about-item" id="about-credits">
        <span class="row-title">Data sources</span>
        <ul class="about-credits">
          <li>Forecast, graph, air quality and place search: weather data by ${link('https://open-meteo.com/', 'Open-Meteo.com')}
            (${link('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0')})</li>
          <li>US observations, forecast text and alerts: ${link('https://www.weather.gov/', 'National Weather Service')} (NOAA)</li>
          <li>Radar: ${link('https://www.weather.gov/', 'NOAA/NWS')} in the lower 48 states, ${link('https://www.rainviewer.com/', 'RainViewer')} elsewhere</li>
          <li>Map: © ${link('https://www.openstreetmap.org/copyright', 'OpenStreetMap')} contributors, drawn with ${link('https://leafletjs.com/', 'Leaflet')}</li>
          <li>Place names outside the US: ${link('https://www.bigdatacloud.com/', 'BigDataCloud')}</li>
          <li>Type: ${link('https://github.com/jpt/barlow', 'Barlow')} by Jeremy Tribby (${link('https://openfontlicense.org/', 'SIL Open Font License')})</li>
        </ul>
      </li>`;
    aboutList.querySelector('#about-clear-log')?.addEventListener('click', () => { clearLog(); connectionOpen = false; renderAbout(); });
    aboutList.querySelector('.conn-toggle')?.addEventListener('click', (e) => {
      connectionOpen = !connectionOpen;
      e.currentTarget.setAttribute('aria-expanded', String(connectionOpen));
      aboutList.querySelector('#about-failures').hidden = !connectionOpen;
    });
  }

  // How Open-Meteo forecast requests went on this phone over the past week (see js/connection-log.js).
  function connectionHtml() {
    const s = connectionSummary();
    const slow = s.slow ? `${s.slow} slow ${s.slow === 1 ? 'answer' : 'answers'} (over 4 s)` : '';
    const head = s.failures
      ? `${s.failures} of ${s.requests} forecast requests failed in the last 7 days${slow ? ` · ${slow}` : ''}`
      : slow ? `No failures in the last 7 days · ${slow}` : 'No problems in the last 7 days';
    if (!s.recent.length) {
      return `<li class="about-item" id="about-connection">
        <span class="row-title">Open-Meteo connection</span>
        <span class="row-sub">${head}</span>
      </li>`;
    }
    // Times in the phone's own time zone. The list is hidden until the row is opened.
    const list = s.recent.map((f) => `<li>${escapeHtml(fmtWeekday(f.t))} ${escapeHtml(fmtTime(f.t))}: ${escapeHtml(f.text)}</li>`).join('');
    return `<li class="about-item" id="about-connection">
        <button class="conn-toggle" type="button" aria-expanded="${connectionOpen}" aria-controls="about-failures">
          <span class="conn-text"><span class="row-title">Open-Meteo connection</span> <span class="row-sub">${head}</span></span>
          <span class="conn-chev" aria-hidden="true">${ICON.chevronDown}</span>
        </button>
        <div id="about-failures"${connectionOpen ? '' : ' hidden'}>
          <ul class="about-credits about-failures">${list}</ul>
          <button class="text-btn about-clear" type="button" id="about-clear-log">Clear</button>
        </div>
      </li>`;
  }

  // ---- Appearance ----
  function renderThemes() {
    const current = getTheme();
    themeGrid.innerHTML = THEMES.map((t) => {
      const on = t.id === current;
      // Automatic shows half light, half dark.
      const bg = t.id === 'auto' ? `linear-gradient(135deg, ${t.page} 50%, ${t.pageDark} 50%)` : t.page;
      const card = t.id === 'auto' ? `linear-gradient(135deg, ${t.surface} 50%, ${t.surfaceDark} 50%)` : t.surface;
      return `<button type="button" class="theme-opt${on ? ' is-on' : ''}" role="radio" aria-checked="${on}" data-theme-id="${t.id}">
        <span class="theme-swatch" style="background:${bg}" aria-hidden="true">
          <span class="theme-card" style="background:${card}"><span class="theme-dot" style="background:${t.accent}"></span></span>
        </span>
        <span class="theme-name">${escapeHtml(t.name)}</span>
      </button>`;
    }).join('');
  }
  themeGrid.addEventListener('click', (e) => {
    const b = e.target.closest('[data-theme-id]');
    if (!b) return;
    setTheme(b.dataset.themeId);
    renderThemes();
    themeGrid.querySelector('.is-on')?.focus();
  });

  // ---- Units ----
  function renderUnits() {
    const u = getUnits();
    presets.forEach((b) => {
      const on = sameUnits(u, UNIT_PRESETS[b.dataset.preset]);
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    unitsList.innerHTML = UNIT_ROWS.map(([key, label]) => `
      <li class="row setting-row">
        <span class="row-title" id="unit-${key}-label">${label}</span>
        <span class="segmented" role="radiogroup" aria-labelledby="unit-${key}-label">
          ${UNIT_OPTIONS[key].map(([value, text]) => `
            <button type="button" role="radio" aria-checked="${u[key] === value}" class="${u[key] === value ? 'is-on' : ''}"
              data-unit="${key}" data-value="${value}">${escapeHtml(text)}</button>`).join('')}
        </span>
      </li>`).join('');
  }
  unitsList.addEventListener('click', (e) => {
    const b = e.target.closest('[data-unit]');
    if (!b) return;
    setUnits({ ...getUnits(), [b.dataset.unit]: b.dataset.value });
    renderUnits();
  });
  presets.forEach((b) => b.addEventListener('click', () => {
    setUnits({ ...UNIT_PRESETS[b.dataset.preset] });
    renderUnits();
  }));

  // ---- Order and visibility ----
  function renderOrder(listEl, kind, known) {
    const items = getLayout()[kind];
    const names = Object.fromEntries(known);
    listEl.innerHTML = items.map((item, i) => {
      const name = escapeHtml(names[item.id]);
      return `<li class="row setting-row order-row${item.visible ? '' : ' is-hidden'}" data-id="${item.id}">
        <label class="switch-label">
          <input type="checkbox" role="switch" data-kind="${kind}" data-id="${item.id}" ${item.visible ? 'checked' : ''}>
          <span class="switch" aria-hidden="true"></span>
          <span class="row-title">${name}</span>
        </label>
        <span class="reorder">
          <button class="icon-btn" type="button" data-kind="${kind}" data-move="-1" data-id="${item.id}" aria-label="Move ${name} up" ${i === 0 ? 'disabled' : ''}>${ICON.up}</button>
          <button class="icon-btn" type="button" data-kind="${kind}" data-move="1" data-id="${item.id}" aria-label="Move ${name} down" ${i === items.length - 1 ? 'disabled' : ''}>${ICON.down}</button>
        </span>
      </li>`;
    }).join('');
  }
  function onOrderEvent(e) {
    const t = e.target;
    const kind = t.closest('[data-kind]')?.dataset.kind;
    if (!kind) return;
    const layout = getLayout();
    const list = layout[kind];
    if (t.matches('input[type="checkbox"]') && e.type === 'change') {
      list.find((x) => x.id === t.dataset.id).visible = t.checked;
    } else if (e.type === 'click' && t.closest('[data-move]')) {
      const b = t.closest('[data-move]');
      const i = list.findIndex((x) => x.id === b.dataset.id);
      const j = i + Number(b.dataset.move);
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
    } else {
      return;
    }
    setLayout(layout);
    const [listEl, known] = LISTS[kind];
    renderOrder(listEl, kind, known);
    // Keep focus on the moved row's button so repeated taps/keys keep working.
    if (e.type === 'click') {
      const again = listEl.querySelector(`[data-id="${t.closest('[data-move]').dataset.id}"][data-move="${t.closest('[data-move]').dataset.move}"]`);
      (again && !again.disabled ? again : listEl.querySelector(`input[data-id="${t.closest('[data-move]').dataset.id}"]`))?.focus();
    }
  }
  for (const el of [sectionsList, tilesList, graphsList]) {
    el.addEventListener('change', onOrderEvent);
    el.addEventListener('click', onOrderEvent);
  }

  // ---- Graph extras (overlays on existing graphs) ----
  function renderExtras() {
    const ex = getLayout().graphExtras;
    extrasList.innerHTML = GRAPH_EXTRAS.map(([id, label]) => `
      <li class="row setting-row">
        <label class="switch-label">
          <input type="checkbox" role="switch" data-extra="${id}" ${ex[id] ? 'checked' : ''}>
          <span class="switch" aria-hidden="true"></span>
          <span class="row-title extra-title">${escapeHtml(label)}</span>
        </label>
      </li>`).join('');
  }
  extrasList.addEventListener('change', (e) => {
    const id = e.target.dataset.extra;
    if (!id) return;
    const layout = getLayout();
    setLayout({ ...layout, graphExtras: { ...layout.graphExtras, [id]: e.target.checked } });
  });

  // ---- Graph time period ----
  // A slider: the label follows the thumb while dragging; the graph changes when it's let go (or on each key press).
  const daysText = (d) => `${d} ${d === 1 ? 'day' : 'days'}`;
  function showDays(d) {
    daysValue.textContent = daysText(d);
    daysSlider.setAttribute('aria-valuetext', daysText(d));
  }
  function renderDays() {
    daysSlider.min = String(GRAPH_DAYS_MIN);
    daysSlider.max = String(GRAPH_DAYS_MAX);
    daysSlider.value = String(getLayout().graphDays);
    showDays(Number(daysSlider.value));
  }
  daysSlider.addEventListener('input', () => showDays(Number(daysSlider.value)));
  daysSlider.addEventListener('change', () => {
    const d = Number(daysSlider.value);
    showDays(d);
    setLayout({ ...getLayout(), graphDays: d });
  });

  sheet.querySelector('#settings-reset').addEventListener('click', () => {
    setGraphDetailsOpen(false); // before setLayout, which redraws the graph
    setLayout(defaultLayout());
    render();
  });

  return { open, close };
}

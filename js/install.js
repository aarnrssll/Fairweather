// "Add to Home Screen" help on the welcome screen: step-by-step instructions for the visitor's device
// (iPhone/iPad Safari, Android Chrome, or desktop Chrome/Edge). No install button, by choice.
// Not shown when the app is already running from the Home Screen.

import { ICON } from './icons.js';

export function isInstalled() {
  return window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
}

const SHARE_GLYPH = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" class="inline-glyph"><path d="M12 3v12M8 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 11v8h12v-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PLUS_GLYPH = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" class="inline-glyph"><rect x="4" y="4" width="16" height="16" rx="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 8v8M8 12h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

/** 'ios' (iPhone, iPad; iPadOS reports itself as a Mac with a touch screen), 'android' or 'desktop'. */
export function platform(nav = navigator) {
  const ua = nav.userAgent || '';
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return 'desktop';
}

/** The welcome screen's link text. */
export function installLinkText() {
  return platform() === 'desktop' ? 'How to install Fairweather on this computer' : 'How to add Fairweather to your Home Screen';
}

/** The steps for a platform: { title, steps: [html], note }. One source for the welcome dialog and Settings. */
export function installContent(p = platform()) {
  if (p === 'android') {
    return {
      title: 'Add Fairweather to your Home Screen',
      steps: [
        'Open this page in <strong>Chrome</strong>.',
        'Tap the <strong>⋮</strong> menu at the top right.',
        'Tap <strong>Add to Home screen</strong> (on some phones it\'s called <strong>Install app</strong>), then <strong>Install</strong> or <strong>Add</strong>.',
      ],
      note: 'Fairweather then opens full-screen from its own icon, like any other app.',
    };
  }
  if (p === 'desktop') {
    return {
      title: 'Install Fairweather',
      steps: [
        'Open this page in <strong>Chrome</strong> or <strong>Edge</strong>.',
        'Click the install icon at the right end of the address bar, or open the browser menu and choose <strong>Install Fairweather</strong> (in Chrome it may be under <strong>Cast, save, and share</strong>).',
        'Click <strong>Install</strong>.',
      ],
      note: 'Fairweather then opens in its own window. Safari on a Mac: <strong>File › Add to Dock</strong>.',
    };
  }
  return {
    title: 'Add Fairweather to your Home Screen',
    steps: [
      'Open this page in <strong>Safari</strong> on your iPhone or iPad.',
      `Tap the <strong>Share</strong> button ${SHARE_GLYPH}. On newer iPhones it may be inside the <strong>•••</strong> menu next to the address bar.`,
      `Scroll down and tap <strong>Add to Home Screen</strong> ${PLUS_GLYPH}.`,
      'If you see <strong>Open as Web App</strong>, leave it on. Then tap <strong>Add</strong>.',
    ],
    note: 'Fairweather then opens full-screen from its own icon, like any other app.',
  };
}

const stepsHtml = (c) => `<ol class="install-steps">${c.steps.map((x) => `<li>${x}</li>`).join('')}</ol>
    <p class="install-note">${c.note}</p>`;

export function showInstallSteps() {
  const dlg = document.getElementById('install-dialog');
  const c = installContent();
  dlg.querySelector('.dlg-body').innerHTML = `
    <h2>${c.title}</h2>
    ${stepsHtml(c)}`;
  dlg.showModal();
}

/**
 * Settings' Install section for this device, with the steps folded away unless `open`; nothing when the
 * app already runs from the Home Screen.
 */
export function installSectionHtml(open = false) {
  if (isInstalled()) return '';
  const c = installContent();
  return `<div class="list-head"><h3>Install</h3></div>
      <ul class="list" aria-label="Install">
        <li class="about-item install-item">
          <button class="install-toggle" type="button" aria-expanded="${open}" aria-controls="install-steps">
            <span class="conn-text"><span class="row-title">${c.title}</span></span>
            <span class="conn-chev" aria-hidden="true">${ICON.chevronDown}</span>
          </button>
          <div id="install-steps"${open ? '' : ' hidden'}>
            ${stepsHtml(c)}
          </div>
        </li>
      </ul>`;
}

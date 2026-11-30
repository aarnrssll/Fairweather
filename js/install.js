// "Add to Home Screen" help on the welcome screen: step-by-step instructions for iPhone/iPad Safari.
// Not shown when the app is already running from the Home Screen.

export function isInstalled() {
  return window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
}

const SHARE_GLYPH = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" class="inline-glyph"><path d="M12 3v12M8 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 11v8h12v-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PLUS_GLYPH = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" class="inline-glyph"><rect x="4" y="4" width="16" height="16" rx="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 8v8M8 12h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

export function showInstallSteps() {
  const dlg = document.getElementById('install-dialog');
  dlg.querySelector('.dlg-body').innerHTML = `
    <h2>Add Fairweather to your Home Screen</h2>
    <ol class="install-steps">
      <li>Open this page in <strong>Safari</strong> on your iPhone or iPad.</li>
      <li>Tap the <strong>Share</strong> button ${SHARE_GLYPH}. On newer iPhones it may be inside the <strong>•••</strong> menu next to the address bar.</li>
      <li>Scroll down and tap <strong>Add to Home Screen</strong> ${PLUS_GLYPH}.</li>
      <li>If you see <strong>Open as Web App</strong>, leave it on. Then tap <strong>Add</strong>.</li>
    </ol>
    <p class="install-note">Fairweather then opens full-screen from its own icon, like any other app.</p>`;
  dlg.showModal();
}

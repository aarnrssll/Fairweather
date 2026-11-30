// App updates: register the service worker, check for new versions, reload into them.

export function watchForUpdates() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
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

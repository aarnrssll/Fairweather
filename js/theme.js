// Appearance: apply Automatic, Light or Dark to the page and the phone's status bar.

import { THEMES } from './themes.js';

const themeMetas = [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => [m, m.content]);

export function applyTheme(id) {
  const theme = THEMES.find((t) => t.id === id) || THEMES[0];
  if (theme.id === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme.id;
  // Status bar color: the theme's page color, or the original light/dark pair for Automatic.
  for (const [m, original] of themeMetas) m.content = theme.id === 'auto' ? original : theme.page;
  window.dispatchEvent(new Event('themechange')); // the radar map listens for this
}

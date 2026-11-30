// Appearance choices. Light is the "Ocean" palette, Dark is "Midnight" (see styles.css).
// 'auto' follows the phone's light/dark setting.
export const THEMES = [
  { id: 'auto', name: 'Automatic', page: '#eaf2f8', surface: '#ffffff', accent: '#0a6aa6', pageDark: '#0a1120', surfaceDark: '#121b2d' },
  { id: 'light', name: 'Light', page: '#eaf2f8', surface: '#ffffff', accent: '#0a6aa6' },
  { id: 'dark', name: 'Dark', page: '#0a1120', surface: '#121b2d', accent: '#5aa9ff' },
];

// Themes that were removed, mapped to the closest remaining choice.
export const LEGACY_THEMES = { ocean: 'light', forest: 'light', sunset: 'light', midnight: 'dark', graphite: 'dark', dusk: 'dark' };

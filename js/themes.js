// Color themes (styles.css defines their tokens). 'auto' follows the phone's light/dark setting.
export const THEMES = [
  { id: 'auto', name: 'Automatic', mode: null, page: '#f4f6f9', surface: '#ffffff', accent: '#1b64be', pageDark: '#0b0b0b', surfaceDark: '#191919' },
  { id: 'ocean', name: 'Ocean', mode: 'light', page: '#eaf2f8', surface: '#ffffff', accent: '#0a6aa6' },
  { id: 'forest', name: 'Forest', mode: 'light', page: '#eef3ec', surface: '#fbfdf9', accent: '#2e7a4b' },
  { id: 'sunset', name: 'Sunset', mode: 'light', page: '#fbf1e8', surface: '#fffaf5', accent: '#b8501f' },
  { id: 'midnight', name: 'Midnight', mode: 'dark', page: '#0a1120', surface: '#121b2d', accent: '#5aa9ff' },
  { id: 'graphite', name: 'Graphite', mode: 'dark', page: '#000000', surface: '#111111', accent: '#ffb020' },
  { id: 'dusk', name: 'Dusk', mode: 'dark', page: '#140f1c', surface: '#1f1829', accent: '#b69cff' },
];

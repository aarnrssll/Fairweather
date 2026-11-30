// Saved weather for each place, so the app opens instantly and works with no connection.

import { read, write, remove, keysWithPrefix } from './storage.js';
import { placeId } from './places.js';

const PREFIX = 'wx.data.';

export function getCachedWeather(p) { return read(PREFIX + placeId(p), null); }

export function setCachedWeather(p, model) {
  const key = PREFIX + placeId(p);
  if (write(key, model)) return;
  // Storage full: drop the other saved places, then try once more.
  for (const k of keysWithPrefix(PREFIX)) if (k !== key) remove(k);
  write(key, model);
}

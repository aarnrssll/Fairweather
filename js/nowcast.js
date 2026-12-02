// Rain or snow in the next 2 hours, from Open-Meteo's 15-minute forecast (model.minutely).
// Each 15-minute value covers the 15 minutes before its timestamp, like Open-Meteo's hourly sums.

const SLOT_MS = 15 * 60 * 1000;
export const SLOTS = 8; // 2 hours
const MIN_SLOTS = 4; // need at least the next hour, or the saved data is too old to say anything
export const WET_MM = 0.1; // per 15 minutes
// Intensity in mm per hour (water): the usual rain bands; snow uses lower ones, since a little water makes a lot of snow.
export const BANDS = { rain: [2.5, 7.6], snow: [1, 2.5] };

/**
 * Returns null when nothing is falling or due in the next 2 hours (or there's no 15-minute data), else
 * { kind: 'rain' | 'snow' | 'mix', state: 'ongoing' | 'stopping' | 'starting' | 'brief',
 *   minutes, lasting, intensity: 'light' | 'moderate' | 'heavy', text, slots: [{ start, mmh, snow, wet }] }.
 */
export function nowcast(model, now = Date.now()) {
  const q = model?.minutely;
  if (!q?.time?.length) return null;
  const i0 = q.time.findIndex((t) => t > now); // the slot we're in now
  if (i0 < 0 || q.time.length - i0 < MIN_SLOTS) return null;
  const slots = [];
  for (let i = i0; i < q.time.length && slots.length < SLOTS; i++) {
    const mm = q.precip[i] ?? 0;
    const rain = q.rain?.[i] ?? 0;
    const snowWater = Math.max(0, mm - rain);
    slots.push({ start: q.time[i] - SLOT_MS, mmh: mm * 4, snow: snowWater > rain, wet: mm >= WET_MM });
  }
  const firstWet = slots.findIndex((s) => s.wet);
  if (firstWet < 0) return null;

  const until = (t) => Math.max(5, Math.round((t - now) / 60000 / 5) * 5);
  let state;
  let minutes = null;
  let lasting = null;
  let spell; // the slots of the rain/snow we're describing
  if (firstWet === 0) {
    const dry = slots.findIndex((s) => !s.wet);
    if (dry < 0) { state = 'ongoing'; spell = slots; } else { state = 'stopping'; minutes = until(slots[dry].start); spell = slots.slice(0, dry); }
  } else {
    minutes = until(slots[firstWet].start);
    const dry = slots.findIndex((s, k) => k > firstWet && !s.wet);
    if (dry < 0) { state = 'starting'; spell = slots.slice(firstWet); } else { state = 'brief'; lasting = (dry - firstWet) * 15; spell = slots.slice(firstWet, dry); }
  }
  const snowy = spell.filter((s) => s.snow).length;
  const kind = snowy === spell.length ? 'snow' : snowy === 0 ? 'rain' : 'mix';
  const peak = Math.max(...spell.map((s) => s.mmh));
  const [light, heavy] = BANDS[kind === 'rain' ? 'rain' : 'snow'];
  const intensity = peak < light ? 'light' : peak < heavy ? 'moderate' : 'heavy';

  const noun = { rain: 'rain', snow: 'snow', mix: 'rain and snow' }[kind];
  const what = intensity === 'moderate' ? noun : `${intensity} ${noun}`;
  const What = what[0].toUpperCase() + what.slice(1);
  const text = {
    ongoing: `${What} for at least the next 2 hours`,
    stopping: `${What}, stopping in about ${fmtMinutes(minutes)}`,
    starting: `${What} starting in about ${fmtMinutes(minutes)}`,
    brief: `${What} starting in about ${fmtMinutes(minutes)}, lasting about ${fmtMinutes(lasting)}`,
  }[state];
  return { kind, state, minutes, lasting, intensity, text, slots };
}

function fmtMinutes(m) {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

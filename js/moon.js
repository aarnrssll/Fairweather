// Moon phase helpers. Phase is a fraction of the lunar cycle: 0 = new, 0.25 = first quarter,
// 0.5 = full, 0.75 = last quarter. Daily values come from Open-Meteo; between days (and when no
// forecast is saved) we interpolate or fall back to a mean-cycle formula (accurate to about a day).

const SYNODIC_DAYS = 29.530588853;
const DAY = 86400000;
const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);

/** Approximate phase from the average lunar cycle. */
export function approxPhase(t) {
  return ((((t - KNOWN_NEW_MOON) / DAY / SYNODIC_DAYS) % 1) + 1) % 1;
}

/**
 * Phase at time `t`, from the model's daily Open-Meteo values when available. Each daily value is
 * treated as the phase at local noon and blended toward the next day's.
 */
export function moonPhaseAt(t, model) {
  const days = model?.daily;
  if (!days?.length || days[0].moonPhase == null) return approxPhase(t);
  const noon = (d) => d.date + DAY / 2;
  let i = days.findIndex((d) => noon(d) > t) - 1;
  if (i < 0) i = noon(days[0]) > t ? 0 : days.length - 1;
  const a = days[i];
  const b = days[i + 1];
  if (!b || b.moonPhase == null || a.moonPhase == null) {
    const base = a.moonPhase ?? approxPhase(t);
    return (((base + (t - noon(a)) / DAY / SYNODIC_DAYS) % 1) + 1) % 1;
  }
  let pb = b.moonPhase;
  if (pb < a.moonPhase) pb += 1; // wrapped past new moon
  const f = Math.min(1, Math.max(0, (t - noon(a)) / (noon(b) - noon(a))));
  return (a.moonPhase + (pb - a.moonPhase) * f) % 1;
}

/** Fraction of the visible disc that is lit (0–1). */
export function illumination(phase) {
  return (1 - Math.cos(2 * Math.PI * phase)) / 2;
}

/** Phase name; the four main phases cover about a day either side. */
export function phaseName(phase) {
  const p = ((phase % 1) + 1) % 1;
  if (p < 0.0339 || p >= 0.9661) return 'New moon';
  if (p < 0.2161) return 'Waxing crescent';
  if (p < 0.2839) return 'First quarter';
  if (p < 0.4661) return 'Waxing gibbous';
  if (p < 0.5339) return 'Full moon';
  if (p < 0.7161) return 'Waning gibbous';
  if (p < 0.7839) return 'Last quarter';
  return 'Waning crescent';
}

/** The moon as an icon option: { phase, south } (south flips the lit side). */
export function moonFor(t, model, lat) {
  return { phase: moonPhaseAt(t, model), south: (lat ?? model?.place?.lat ?? 0) < 0 };
}

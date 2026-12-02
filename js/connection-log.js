// A small log of how Open-Meteo forecast requests went on this phone, shown in Settings › About, so
// a "the forecast service isn't responding" problem can be told apart: no answer (timeout), couldn't
// connect, too many requests (429) or a server error. Stores only times and error types: no places.

import { read, write, remove } from './storage.js';

const KEY = 'wx.omFailures';
const KEEP_DAYS = 7;
const KEEP_FAILURES = 10;
const DAY = 24 * 3600 * 1000;

const dayKey = (t) => new Date(t).toISOString().slice(0, 10);

function load(now) {
  const s = read(KEY, null);
  const log = s && typeof s === 'object' ? { days: s.days || {}, recent: Array.isArray(s.recent) ? s.recent : [] } : { days: {}, recent: [] };
  // Forget anything older than a week
  const oldest = dayKey(now - (KEEP_DAYS - 1) * DAY);
  for (const k of Object.keys(log.days)) if (k < oldest) delete log.days[k];
  log.recent = log.recent.filter((f) => now - f.t < KEEP_DAYS * DAY).slice(-KEEP_FAILURES);
  return log;
}

function count(log, now, field) {
  const d = (log.days[dayKey(now)] ||= { ok: 0, fail: 0 });
  d[field]++;
}

/** A forecast request that answered. */
export function recordSuccess(now = Date.now()) {
  const log = load(now);
  count(log, now, 'ok');
  write(KEY, log);
}

/** A forecast request that failed: `err` is a fetchJson error (kind/status), `waitedMs` how long it took. */
export function recordFailure(err, waitedMs, now = Date.now()) {
  const log = load(now);
  count(log, now, 'fail');
  log.recent.push({
    t: now,
    kind: err?.kind || 'other',
    status: err?.status ?? null,
    ms: Math.round(waitedMs),
    online: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  });
  log.recent = log.recent.slice(-KEEP_FAILURES);
  write(KEY, log);
}

export function clearLog() { remove(KEY); }

/** What a failure was, in plain words. */
export function describeFailure(f) {
  if (f.kind === 'timeout') return `no answer in ${Math.max(1, Math.round(f.ms / 1000))} s`;
  if (f.kind === 'network') return f.online ? 'couldn’t connect' : 'the phone was offline';
  if (f.kind === 'http') {
    if (f.status === 429) return 'too many requests (429)';
    if (f.status >= 500) return `server error (${f.status})`;
    return `error ${f.status}`;
  }
  return 'unreadable answer';
}

/** { requests, failures, recent: [{ t, text }] (newest first) } for the past week. */
export function summary(now = Date.now()) {
  const log = load(now);
  let ok = 0, fail = 0;
  for (const d of Object.values(log.days)) { ok += d.ok || 0; fail += d.fail || 0; }
  return {
    requests: ok + fail,
    failures: fail,
    recent: log.recent.slice().reverse().map((f) => ({ t: f.t, text: describeFailure(f) })),
  };
}

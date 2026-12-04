// A small log of how Open-Meteo forecast requests went on this phone, shown in Settings › About, so
// a "the forecast service isn't responding" problem can be told apart: no answer (timeout), couldn't
// connect, too many requests (429) or a server error. Stores only times and error types: no places.

import { read, write, remove } from './storage.js';

const KEY = 'wx.omFailures';
const KEEP_DAYS = 7;
const KEEP_FAILURES = 10;
const DAY = 24 * 3600 * 1000;
const SLOW_MS = 4000; // an answer slower than this counts as slow
const REOPEN_S = 20; // a request this soon after the app came to the front counts as "right after opening"

// When the app last came to the front (it also starts here when the page loads).
let openedAt = Date.now();
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') openedAt = Date.now(); });
}
/** Seconds between the app coming to the front and `at` (a request's start). */
export function secondsSinceOpen(at = Date.now()) { return Math.max(0, Math.round((at - openedAt) / 1000)); }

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

/** A forecast request that answered, in `ms` milliseconds (slow ones are counted separately). */
export function recordSuccess(now = Date.now(), ms = 0) {
  const log = load(now);
  count(log, now, 'ok');
  if (ms >= SLOW_MS) log.days[dayKey(now)].slow = (log.days[dayKey(now)].slow || 0) + 1;
  write(KEY, log);
}

/**
 * A forecast request that failed: `err` is a fetchJson error (kind/status), `waitedMs` how long it took.
 * `extra` may hold `attempt` (1 or 2), `why` ('saving' for a background save of another place) and `sinceOpen`
 * (seconds since the app came to the front). Returns the entry's id, for `annotateFailure`.
 */
export function recordFailure(err, waitedMs, now = Date.now(), extra = {}) {
  const log = load(now);
  count(log, now, 'fail');
  const entry = {
    t: now,
    kind: err?.kind || 'other',
    status: err?.status ?? null,
    ms: Math.round(waitedMs),
    online: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  };
  for (const k of ['attempt', 'why', 'sinceOpen']) if (extra[k] != null) entry[k] = extra[k];
  log.recent.push(entry);
  log.recent = log.recent.slice(-KEEP_FAILURES);
  write(KEY, log);
  return now;
}

/** Add what was learned afterwards to a failure (`net`: 'ok' other sites answered, 'down' nothing did). */
export function annotateFailure(id, fields) {
  const log = load(Date.now());
  let changed = false;
  for (const f of log.recent) if (f.t === id) { Object.assign(f, fields); changed = true; }
  if (changed) write(KEY, log);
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

/** Short notes on when and how a failure happened (only what was recorded). */
export function failureNotes(f) {
  const notes = [];
  if (f.attempt === 1) notes.push('first try');
  else if (f.attempt === 2) notes.push('retry');
  if (f.why === 'saving') notes.push('background save of another place');
  if (typeof f.sinceOpen === 'number' && f.sinceOpen <= REOPEN_S) notes.push('right after opening the app');
  if (f.net === 'ok') notes.push('other sites were reachable');
  else if (f.net === 'down') notes.push('no internet at that moment');
  return notes;
}

/** { requests, failures, slow, recent: [{ t, text }] (newest first) } for the past week. */
export function summary(now = Date.now()) {
  const log = load(now);
  let ok = 0, fail = 0, slow = 0;
  for (const d of Object.values(log.days)) { ok += d.ok || 0; fail += d.fail || 0; slow += d.slow || 0; }
  return {
    requests: ok + fail,
    failures: fail,
    slow,
    recent: log.recent.slice().reverse().map((f) => ({ t: f.t, text: [describeFailure(f), ...failureNotes(f)].join(' · ') })),
  };
}

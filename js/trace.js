// Troubleshooting traces, always on. Everything worth knowing when something
// goes wrong on the phone is written here: app start and version, screens,
// toasts, errors, every Bluetooth write and notification, drill uploads,
// robot replies, shots, batch gaps and serve-lab events.
//
// Lines are grouped in trace files. A new file starts each time the app opens
// and each time a robot connection starts, so one connection = one file. The
// Traces screen (Settings → Troubleshooting traces) lists them by date and
// downloads them as text files. Stored in IndexedDB (in memory when there is
// none, e.g. under node), the newest KEEP_FILES files are kept.

const DB_NAME = 'novaplus-trace';
const KEEP_FILES = 25;
const MAX_LINES = 30000; // per file; a runaway loop can't fill the phone
const FLUSH_MS = 1000;
const RECENT = 400;      // lines kept in memory for the live panel

let current = null;      // { id, startedAt, reason, count }
let lastId = 0;          // ids only grow, even after the current file is deleted
let buffer = [];
let flushTimer = null;
let chain = Promise.resolve();
const recent = [];
const listeners = new Set();
const env = {};

// ---------- storage ----------

const hasIdb = typeof indexedDB !== 'undefined';
let dbPromise = null;

const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const txDone = tx => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error); });

function db() {
  dbPromise ??= new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('files', { keyPath: 'id' });
      d.createObjectStore('lines', { autoIncrement: true }).createIndex('f', 'f');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbPromise;
}

const mem = { files: new Map(), lines: [] };

const backend = hasIdb ? {
  async write(files, lines) {
    const d = await db();
    const tx = d.transaction(['files', 'lines'], 'readwrite');
    for (const f of files) tx.objectStore('files').put(f);
    for (const l of lines) tx.objectStore('lines').add(l);
    await txDone(tx);
  },
  async files() {
    const d = await db();
    return reqP(d.transaction('files').objectStore('files').getAll());
  },
  async lines(id) {
    const d = await db();
    return reqP(d.transaction('lines').objectStore('lines').index('f').getAll(IDBKeyRange.only(id)));
  },
  async remove(id) {
    const d = await db();
    const tx = d.transaction(['files', 'lines'], 'readwrite');
    tx.objectStore('files').delete(id);
    const cur = tx.objectStore('lines').index('f').openKeyCursor(IDBKeyRange.only(id));
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c) return;
      tx.objectStore('lines').delete(c.primaryKey);
      c.continue();
    };
    await txDone(tx);
  },
} : {
  async write(files, lines) {
    for (const f of files) mem.files.set(f.id, { ...f });
    mem.lines.push(...lines);
  },
  async files() { return [...mem.files.values()]; },
  async lines(id) { return mem.lines.filter(l => l.f === id); },
  async remove(id) {
    mem.files.delete(id);
    mem.lines = mem.lines.filter(l => l.f !== id);
  },
};

// Every storage call runs in order, after the lines logged before it.
function queue(fn) {
  const p = chain.then(fn);
  chain = p.catch(e => console.warn('trace storage', e));
  return p;
}

export function flush() {
  clearTimeout(flushTimer);
  flushTimer = null;
  const lines = buffer;
  buffer = [];
  const files = current ? [{ ...current, endedAt: Date.now() }] : [];
  if (!lines.length && !files.length) return chain;
  return queue(() => backend.write(files, lines));
}

// ---------- logging ----------

const fmtData = d => {
  if (d === undefined) return '';
  if (typeof d === 'string') return d;
  try {
    return JSON.stringify(d, (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v));
  } catch {
    return String(d);
  }
};

/** Starts a new trace file. `reason` ends up in its name, e.g. "connect". */
export function startTrace(reason) {
  if (current) flush();
  const now = Date.now();
  lastId = Math.max(now, lastId + 1);
  current = { id: lastId, startedAt: now, reason, count: 0 };
  trace('trace', `new trace file: ${reason}`);
  if (Object.keys(env).length) trace('app', 'environment', env);
  flush();
  queue(prune);
  return current.id;
}

/** Adds one line to the current trace file. `cat` is a short tag (ble, drill, app, …). */
export function trace(cat, msg, data) {
  if (!current) startTrace('app');
  const c = current;
  if (c.count >= MAX_LINES) {
    if (c.count++ === MAX_LINES) push({ f: c.id, t: Date.now(), c: 'trace', m: `file full (${MAX_LINES} lines); a new connection starts a new file` });
    return;
  }
  c.count++;
  const extra = fmtData(data);
  push({ f: c.id, t: Date.now(), c: cat, m: extra ? `${msg} ${extra}` : String(msg) });
}

function push(line) {
  buffer.push(line);
  recent.push(line);
  if (recent.length > RECENT) recent.shift();
  for (const fn of listeners) {
    try { fn(line); } catch { /* a broken listener must not stop tracing */ }
  }
  flushTimer ??= setTimeout(flush, FLUSH_MS);
}

/** Adds facts (version, screen, …) logged at the top of every new file. */
export function setEnv(facts) {
  Object.assign(env, facts);
  trace('app', 'environment', facts);
}

/** Live lines, for the on-screen panel. Returns an unsubscribe function. */
export function onLine(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const recentLines = () => [...recent];

// ---------- files ----------

const pad = (n, w = 2) => String(n).padStart(w, '0');
const clock = t => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};
const stamp = t => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
};

/** Short form for the live panel: clock time, tag, message. */
export const formatLive = line => `${clock(line.t)} [${line.c}] ${line.m}`;

export function formatLine(line, startedAt) {
  return `${clock(line.t)} +${((line.t - startedAt) / 1000).toFixed(3)}s [${line.c}] ${line.m}`;
}

/** Trace files, newest first: { id, startedAt, endedAt, reason, count, current }. */
export async function listTraces() {
  await flush();
  const files = await queue(() => backend.files());
  return files
    .map(f => ({ ...f, current: f.id === current?.id }))
    .sort((a, b) => b.id - a.id);
}

export const traceFileName = f => `novaplus-trace-${stamp(f.startedAt)}-${String(f.reason).replace(/[^\w-]+/g, '-')}.txt`;

/** The text of one trace file, with a short header. */
export async function traceText(id) {
  await flush();
  const [files, lines] = await queue(() => Promise.all([backend.files(), backend.lines(id)]));
  const f = files.find(x => x.id === id) ?? { id, startedAt: lines[0]?.t ?? id, reason: '?' };
  return [
    `Nova+ trace · ${f.reason}`,
    `started ${new Date(f.startedAt).toString()} (${new Date(f.startedAt).toISOString()})`,
    `${lines.length} lines · times are local clock and seconds since the file started`,
    '',
    ...lines.map(l => formatLine(l, f.startedAt)),
    '',
  ].join('\n');
}

/** Raw lines of one trace file ({ t, c, m }), for the cloud upload. */
export async function traceLines(id) {
  await flush();
  return queue(() => backend.lines(id));
}

/** Environment facts (version, device, …) logged at the top of each file. */
export const getEnv = () => ({ ...env });

export async function deleteTrace(id) {
  await flush();
  // Deleting the file being recorded: the next line starts a new one.
  if (current?.id === id) current = null;
  buffer = buffer.filter(l => l.f !== id);
  return queue(() => backend.remove(id));
}

async function prune() {
  const files = (await backend.files()).sort((a, b) => b.id - a.id);
  for (const f of files.slice(KEEP_FILES)) await backend.remove(f.id);
}

/** Running version: the service worker cache name (see sw.js). */
export async function appVersion() {
  try {
    const keys = (await caches.keys()).filter(k => k.startsWith('novaplus-'));
    if (keys.length) return keys.sort((a, b) => parseInt(b.split('-v')[1]) - parseInt(a.split('-v')[1]))[0];
  } catch { /* caches unavailable */ }
  return 'not installed for offline use';
}

// Don't lose the last second of lines when the app goes to the background.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  addEventListener('pagehide', () => flush());
}

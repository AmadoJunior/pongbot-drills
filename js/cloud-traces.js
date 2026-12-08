// Cloud copies of the troubleshooting traces (trace.js), so a trace recorded
// on the phone can be downloaded on any signed-in device (Traces screen).
//
// Firestore layout: users/<uid>/traces/<device>-<file id> holds the file's
// details; its chunks/<0000…> documents hold the text, CHUNK_LINES lines
// each (a Firestore document is limited to 1 MiB). New lines are uploaded
// about once a minute and when the app goes to the background; only the
// chunks that changed are rewritten. The newest KEEP_FILES files are kept.
import { cloud, cloudContext } from './cloud.js';
import { listTraces, traceLines, formatLine, traceFileName, getEnv, trace } from './trace.js';

const CHUNK_LINES = 500;
const MAX_LINE = 1800;          // chars; 500 lines stay well under 1 MiB
const KEEP_FILES = 40;
const EVERY_MS = 60000;
const DONE_KEY = 'novaplus.trace.uploaded.v2';
const DEVICE_KEY = 'novaplus.deviceId';

const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

function deviceId() {
  let id = read(DEVICE_KEY, null);
  if (!id) { id = Math.random().toString(36).slice(2, 8); write(DEVICE_KEY, id); }
  return id;
}

/** Short label such as "Android app" or "Windows browser". */
export function deviceLabel() {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows'
    : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'device';
  return `${os} ${matchMedia('(display-mode: standalone)').matches ? 'app' : 'browser'}`;
}

const clip = s => (s.length > MAX_LINE ? `${s.slice(0, MAX_LINE)} … (${s.length} chars, cut)` : s);
const traces = (c, ...path) => c.fb.F.collection(c.fb.db, 'users', c.uid, 'traces', ...path);

let running = false, again = false, failed = false;

/** Uploads new trace lines. Never throws; failures are traced once. */
export async function uploadTraces(c = cloudContext()) {
  if (!c || !navigator.onLine) return;
  if (running) { again = true; return; }
  running = true;
  const { F } = c.fb;
  try {
    const done = read(DONE_KEY, {}); // { fileId: { count, lines } } already uploaded
    const files = await listTraces();
    for (const f of [...files].reverse()) { // oldest first
      if (!f.count || done[f.id]?.count === f.count) continue;
      const lines = await traceLines(f.id);
      const docId = `${deviceId()}-${f.id}`;
      const sent = Math.min(lines.length, done[f.id]?.lines ?? 0);
      // Rewrite from the chunk the new lines start in.
      for (let k = Math.floor(sent / CHUNK_LINES); k * CHUNK_LINES < lines.length; k++) {
        const text = lines.slice(k * CHUNK_LINES, (k + 1) * CHUNK_LINES).map(l => clip(formatLine(l, f.startedAt))).join('\n');
        await F.setDoc(F.doc(traces(c, docId, 'chunks'), String(k).padStart(4, '0')), { text });
      }
      const env = getEnv();
      await F.setDoc(F.doc(traces(c), docId), {
        id: docId, name: traceFileName(f), reason: f.reason, startedAt: f.startedAt, endedAt: f.endedAt ?? f.startedAt,
        lines: lines.length, chunks: Math.ceil(lines.length / CHUNK_LINES),
        device: deviceLabel(), deviceId: deviceId(), version: env.version ?? null, userAgent: env.userAgent ?? navigator.userAgent,
      });
      done[f.id] = { count: f.count, lines: lines.length };
      write(DONE_KEY, done);
    }
    // Forget files that are gone from this device.
    const ids = new Set(files.map(f => String(f.id)));
    write(DONE_KEY, Object.fromEntries(Object.entries(done).filter(([id]) => ids.has(id))));
    failed = false;
  } catch (e) {
    // Traced once per run of failures, so a failing upload doesn't keep
    // adding lines that would need uploading.
    if (!failed) trace('cloud', `trace upload failed: ${e?.code ?? e?.message ?? e}`);
    failed = true;
  } finally {
    running = false;
    if (again) { again = false; setTimeout(() => uploadTraces(), 1000); }
  }
}

/** Cloud trace files from every signed-in device, newest first. */
export async function listCloudTraces() {
  const c = cloudContext();
  if (!c) return null;
  const { F } = c.fb;
  const snap = await F.getDocs(F.query(traces(c), F.orderBy('startedAt', 'desc')));
  return snap.docs.map(d => d.data());
}

/** The text of one cloud trace file, with the same header as a local one. */
export async function cloudTraceText(meta) {
  const c = cloudContext();
  const { F } = c.fb;
  const snap = await F.getDocs(traces(c, meta.id, 'chunks'));
  const body = snap.docs.sort((a, b) => a.id.localeCompare(b.id)).map(d => d.data().text).join('\n');
  return [
    `Nova+ trace · ${meta.reason}`,
    `started ${new Date(meta.startedAt).toString()} (${new Date(meta.startedAt).toISOString()})`,
    `${meta.lines} lines · from ${meta.device} · ${meta.version ?? '?'} · cloud copy`,
    '',
    body,
    '',
  ].join('\n');
}

async function deleteCloudTrace(c, id) {
  const { F } = c.fb;
  const chunks = await F.getDocs(traces(c, id, 'chunks'));
  for (const d of chunks.docs) await F.deleteDoc(d.ref);
  await F.deleteDoc(F.doc(traces(c), id));
}

/** Keeps the newest KEEP_FILES cloud files (all devices together). */
async function pruneCloud() {
  const c = cloudContext();
  if (!c) return;
  try {
    const files = await listCloudTraces();
    for (const f of files.slice(KEEP_FILES)) await deleteCloudTrace(c, f.id);
  } catch (e) {
    trace('cloud', `trace clean-up failed: ${e?.code ?? e?.message ?? e}`);
  }
}

export function startTraceUpload() {
  cloud.addEventListener('signed-in', () => { uploadTraces().then(pruneCloud); });
  setInterval(() => uploadTraces(), EVERY_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') uploadTraces(); });
  addEventListener('online', () => uploadTraces());
}

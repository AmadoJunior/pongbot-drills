import test from 'node:test';
import assert from 'node:assert/strict';

// Browser globals the modules touch at load time.
const mem = new Map();
globalThis.localStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
globalThis.navigator ??= {};
Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
globalThis.matchMedia = () => ({ matches: false });
globalThis.addEventListener ??= () => {};

const { startTrace, trace } = await import('../js/trace.js');
const { uploadTraces } = await import('../js/cloud-traces.js');

// Fake Firestore: paths are joined strings, documents live in a Map.
function fakeCloud() {
  const docs = new Map(), writes = [];
  const F = {
    collection: (_db, ...p) => p.join('/'),
    doc: (col, id) => `${col}/${id}`,
    setDoc: async (path, data) => { docs.set(path, data); writes.push(path); },
  };
  return { c: { fb: { F, db: null }, uid: 'u1' }, docs, writes };
}

test('trace files are uploaded in chunks, and only new lines are sent again', async () => {
  const id = startTrace('connect');
  for (let i = 0; i < 1200; i++) trace('ble', `line ${i}`);
  const { c, docs, writes } = fakeCloud();
  await uploadTraces(c);
  const base = [...docs.keys()].find(k => /^users\/u1\/traces\/[\w]+-\d+$/.test(k) && docs.get(k).reason === 'connect');
  assert.ok(base, 'file details written');
  const meta = docs.get(base);
  assert.equal(meta.chunks, 3);
  assert.equal(meta.lines, 1201); // "new trace file" line + 1200
  const chunks = [0, 1, 2].map(k => docs.get(`${base}/chunks/${String(k).padStart(4, '0')}`).text);
  assert.equal(chunks[0].split('\n').length, 500);
  assert.match(chunks[2], /\[ble\] line 1199$/);

  writes.length = 0;
  await uploadTraces(c);
  assert.deepEqual(writes, [], 'nothing new, nothing written');

  trace('ble', 'one more');
  await uploadTraces(c);
  assert.deepEqual(writes.filter(w => w.startsWith(base)), [`${base}/chunks/0002`, base], 'only the last chunk is rewritten');
  assert.equal(id > 0, true);
});

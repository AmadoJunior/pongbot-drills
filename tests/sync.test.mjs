import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeDrills, toRecord, tombstone } from '../js/core/sync.js';

const drill = (id, updatedAt, name = id) => ({ id, name, device: 'nova', updatedAt, balls: [] });

test('first sign-in uploads every local drill and keeps them', () => {
  const r = mergeDrills([drill('a', 1), drill('b', 2)], {}, []);
  assert.deepEqual(r.push.map(x => x.id), ['a', 'b']);
  assert.equal(r.changed, false);
  assert.deepEqual(r.drills.map(d => d.id), ['a', 'b']);
});

test('drills from another device are added, newest first, and not uploaded back', () => {
  const r = mergeDrills([drill('a', 1)], {}, [toRecord(drill('a', 1)), toRecord(drill('b', 5)), toRecord(drill('c', 9))]);
  assert.deepEqual(r.drills.map(d => d.id), ['c', 'b', 'a']);
  assert.deepEqual(r.push, []);
  assert.equal(r.changed, true);
});

test('newest edit wins in both directions', () => {
  const r = mergeDrills([drill('a', 10, 'local'), drill('b', 1, 'old')], {},
    [toRecord(drill('a', 5, 'cloud')), toRecord(drill('b', 7, 'cloud'))]);
  assert.deepEqual(r.drills.map(d => d.name), ['local', 'cloud']);
  assert.deepEqual(r.push.map(x => x.name), ['local']);
});

test('a delete here is uploaded as a tombstone and the drill does not come back', () => {
  const r = mergeDrills([], { a: 10 }, [toRecord(drill('a', 5))]);
  assert.deepEqual(r.drills, []);
  assert.deepEqual(r.push, [tombstone('a', 10)]);
  const again = mergeDrills([], { a: 10 }, [tombstone('a', 10)]);
  assert.deepEqual(again.push, []);
  assert.equal(again.changed, false);
});

test('a delete on another device removes the drill here', () => {
  const r = mergeDrills([drill('a', 5), drill('b', 5)], {}, [tombstone('a', 8), toRecord(drill('b', 5))]);
  assert.deepEqual(r.drills.map(d => d.id), ['b']);
  assert.deepEqual(r.deleted, { a: 8 });
  assert.deepEqual(r.push, []);
});

test('an edit made after a delete brings the drill back', () => {
  const r = mergeDrills([], { a: 5 }, [toRecord(drill('a', 9, 'edited'))]);
  assert.deepEqual(r.drills.map(d => d.name), ['edited']);
  assert.deepEqual(r.deleted, {});
  const back = mergeDrills([drill('a', 9)], {}, [tombstone('a', 5)]);
  assert.deepEqual(back.push.map(x => x.id), ['a']);
});

test('local tombstones the cloud has never seen are uploaded', () => {
  const r = mergeDrills([], { x: 3 }, []);
  assert.deepEqual(r.push, [tombstone('x', 3)]);
});

test('a merge applied twice changes nothing more', () => {
  const remote = [toRecord(drill('a', 4)), tombstone('b', 6), toRecord(drill('c', 2))];
  const first = mergeDrills([drill('b', 1), drill('c', 3)], { d: 1 }, remote);
  const uploaded = new Map(remote.map(x => [x.id, x]));
  for (const p of first.push) uploaded.set(p.id, p);
  const second = mergeDrills(first.drills, first.deleted, [...uploaded.values()]);
  assert.equal(second.changed, false);
  assert.deepEqual(second.push, []);
});

test('a drill keeps its folder through normalizing and the cloud', async () => {
  const { normalizeDrill, MAX_FOLDER } = await import('../js/core/drills.js');
  const d = normalizeDrill({ id: 'a', name: 'x', device: 'halo', position: 2, folder: '  Footwork  ', balls: [] });
  assert.equal(d.folder, 'Footwork');
  assert.equal(normalizeDrill({ id: 'b', balls: [] }).folder, '', 'no folder by default');
  assert.equal(normalizeDrill({ id: 'c', folder: 'x'.repeat(99), balls: [] }).folder.length, MAX_FOLDER);
  const r = mergeDrills([], {}, [toRecord({ ...d, updatedAt: 5 })]);
  assert.equal(r.drills[0].folder, 'Footwork');
});

test('on a tie the cloud copy wins if it differs (stripped by an older app version)', async () => {
  const { normalizeDrill } = await import('../js/core/drills.js');
  const parse = s => normalizeDrill(JSON.parse(s));
  const full = normalizeDrill({ id: 'a', name: 'x', device: 'halo', position: 2, folder: 'Footwork', balls: [], updatedAt: 7 });
  const stripped = normalizeDrill({ ...full, folder: undefined });
  const r = mergeDrills([stripped], {}, [toRecord(full)], parse);
  assert.equal(r.drills[0].folder, 'Footwork');
  assert.ok(r.changed);
  assert.equal(r.push.length, 0, 'nothing uploaded on a tie');
  // Identical copies stay put, so a snapshot doesn't redraw for nothing.
  const again = mergeDrills(r.drills, {}, [toRecord(full)], parse);
  assert.equal(again.changed, false);
  // An older app's record (no folder field) equals a drill without a folder.
  const old = { ...toRecord(stripped), data: JSON.stringify((({ folder, ...rest }) => rest)(stripped)) };
  assert.equal(mergeDrills([stripped], {}, [old], parse).changed, false);
});

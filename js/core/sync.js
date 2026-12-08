// Merging the drill library with its cloud copy (see cloud.js).
//
// Each drill is synced on its own and the newest change wins, by updatedAt.
// A deleted drill leaves a tombstone ({ id, updatedAt, deleted: true }), both
// in the cloud and on the device, so a delete on one device is not undone by
// another device that still has the drill.

/** Cloud record for a drill or a tombstone. */
export function toRecord(drill) {
  return { id: drill.id, updatedAt: drill.updatedAt, deleted: false, name: drill.name, device: drill.device, data: JSON.stringify(drill) };
}
export const tombstone = (id, updatedAt) => ({ id, updatedAt, deleted: true });

/**
 * local: drills on this device. deleted: { id: deletedAt } tombstones on this
 * device. remote: cloud records. Returns the new local state plus the records
 * to upload, and whether anything local changed.
 */
export function mergeDrills(local, deleted, remote, parse = JSON.parse) {
  const remoteById = new Map(remote.map(r => [r.id, r]));
  const drills = [];
  const seen = new Set();
  const outDeleted = { ...deleted };
  const push = [];
  let changed = false;

  const apply = r => {
    if (r.deleted) {
      outDeleted[r.id] = r.updatedAt;
      return null;
    }
    delete outDeleted[r.id];
    try { return parse(r.data); } catch { return null; }
  };

  for (const d of local) {
    if (seen.has(d.id)) { changed = true; continue; } // duplicate id: keep the first
    seen.add(d.id);
    const r = remoteById.get(d.id);
    if (!r || r.updatedAt < d.updatedAt) {
      push.push(toRecord(d));
      drills.push(d);
    } else if (r.updatedAt > d.updatedAt) {
      const got = apply(r);
      if (got) drills.push(got);
      changed = true;
    } else {
      drills.push(d);
    }
  }

  // Cloud drills this device doesn't have: new ones, or ones it deleted.
  const added = [];
  for (const r of remote) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const gone = deleted[r.id];
    if (gone != null && gone >= r.updatedAt) {
      if (!r.deleted || r.updatedAt < gone) push.push(tombstone(r.id, gone));
      continue;
    }
    if (r.deleted) {
      outDeleted[r.id] = r.updatedAt;
      changed = true;
      continue;
    }
    const got = apply(r);
    if (got) { added.push(got); changed = true; }
  }
  // Tombstones made here that the cloud has never seen.
  for (const [id, at] of Object.entries(deleted)) {
    if (!seen.has(id)) push.push(tombstone(id, at));
  }

  added.sort((a, b) => b.updatedAt - a.updatedAt);
  return { drills: [...added, ...drills], deleted: outDeleted, push, changed };
}

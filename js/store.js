// App state: drill library, editing draft and settings.
import { loadDrills, saveDrills, normalizeDrill } from './core/drills.js';

const SETTINGS_KEY = 'novaplus.settings.v1';
const DELETED_KEY = 'novaplus.drills.deleted.v1'; // { id: deletedAt }, for cloud sync

const loadDeleted = () => { try { return JSON.parse(localStorage.getItem(DELETED_KEY)) ?? {}; } catch { return {}; } };

export const store = {
  drills: loadDrills(),
  deleted: loadDeleted(),
  draft: null,       // drill being edited (deep copy until saved)
  draftDirty: false,
  settings: { countdown: true, countdownSecs: 3, batchBeep: true, device: 'nova', ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') },
  onChange: null,    // set by cloud.js: called after every change made on this device

  get(id) {
    return this.drills.find(d => d.id === id);
  },

  upsert(drill) {
    const d = normalizeDrill({ ...drill, updatedAt: Date.now() });
    const i = this.drills.findIndex(x => x.id === d.id);
    if (i >= 0) this.drills[i] = d; else this.drills.unshift(d);
    delete this.deleted[d.id];
    this._save();
    return d;
  },

  /** Changes some fields (e.g. folder) of several drills at once. */
  update(ids, patch) {
    const now = Date.now();
    this.drills = this.drills.map(d => (ids.includes(d.id) ? normalizeDrill({ ...d, ...patch, updatedAt: now }) : d));
    this._save();
  },

  remove(ids) {
    this.drills = this.drills.filter(d => !ids.includes(d.id));
    const now = Date.now();
    for (const id of ids) this.deleted[id] = now;
    this._save();
  },

  /** New drills (duplicates, imports). A drill whose id is already here replaces it. */
  add(list) {
    const now = Date.now();
    const fresh = list.map(d => ({ ...d, updatedAt: now }));
    const ids = new Set(fresh.map(d => d.id));
    this.drills = [...fresh, ...this.drills.filter(d => !ids.has(d.id))];
    for (const id of ids) delete this.deleted[id];
    this._save();
  },

  /** Replaces the library with a merged copy from the cloud (no onChange). */
  replaceAll(drills, deleted) {
    this.drills = drills.map(normalizeDrill);
    this.deleted = deleted;
    saveDrills(this.drills);
    localStorage.setItem(DELETED_KEY, JSON.stringify(this.deleted));
  },

  _save() {
    saveDrills(this.drills);
    localStorage.setItem(DELETED_KEY, JSON.stringify(this.deleted));
    try { this.onChange?.(); } catch (e) { console.warn('drill sync', e); }
  },

  saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
  },

  startDraft(drill) {
    this.draft = structuredClone(drill);
    this.draftDirty = false;
  },
};

// Custom Drills: the drill library, one tab per robot position. The robot
// is moved by hand, so a session uses the drills of one position. Within a
// tab, drills can be grouped in folders (drill.folder), shown as collapsible
// sections, collapsed until opened.
import { store } from '../../store.js';
import { $, esc, toast, confirmDialog, promptDialog, menu, pressable, pickFile, download } from '../dom.js';
import { drawTopView, traceBall, ballColor } from '../trajectory.js';
import { headLabel } from '../labels.js';
import { segmented } from '../controls.js';
import { DEVICES } from '../../core/devices.js';
import { selectedPosition, setSelectedPosition } from '../position-tab.js';
import { drillHasVariation } from '../../core/scheduler.js';
import { importText, exportJson, normalizeDrill, centerDrill, MAX_FOLDER } from '../../core/drills.js';

// Open folders ("device|position|name"), kept while the app runs so coming
// back from a drill shows the list as it was.
const openFolders = new Set();
const CHEVRON = '<svg class="chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';
const FOLDER_ICON = '<svg class="folder-icon" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

export function render(view, ctx) {
  ctx.setTitle('Custom Drills');
  let selecting = false;
  let pendingFolder = null; // "New folder…": the name, while its drills are picked
  const selected = new Set();
  const stopSelecting = () => { selecting = false; pendingFolder = null; selected.clear(); };

  function paint() {
    // Repainting rebuilds the list, which would jump to the top (e.g. on
    // every tap while selecting): keep the scroll position.
    const y = window.scrollY;
    const device = store.settings.device;
    const dev = DEVICES[device];
    const all = store.drills.filter(d => d.device === device);
    const pos = selectedPosition(device);
    const drills = all.filter(d => d.position === pos);
    // Halo: positions 1-3. Nova (11 positions): the default ones and those in use.
    const order = [...dev.positions.filter(p => p >= dev.defaultPosition), ...dev.positions.filter(p => p < dev.defaultPosition)];
    const shown = dev.positions.length <= 4 ? dev.positions
      : order.filter(p => p >= dev.defaultPosition || p === pos || all.some(d => d.position === p));
    const tabName = p => (device === 'nova' && p === 10 ? 'Standard' : device === 'nova' && p === 11 ? 'Near-Net' : `Pos ${p}`);
    const allSelected = drills.length > 0 && drills.every(d => selected.has(d.id));
    const folders = [...new Set(drills.map(d => d.folder).filter(Boolean))].sort(byName);
    const folderKey = name => `${device}|${pos}|${name}`;
    view.innerHTML = `
      <div class="model-switch" id="model"></div>
      <div class="row-between">
        <div class="tabs" id="tabs">${shown.map(p => {
          const n = all.filter(d => d.position === p).length;
          return `<button data-p="${p}" class="${p === pos ? 'on' : ''}">${esc(tabName(p))}${n ? ` <span class="count">${n}</span>` : ''}</button>`;
        }).join('')}</div>
        ${selecting
          ? `<div class="select-bar">
               <span class="hint">${selected.size} selected</span>
               <button class="btn small ghost" id="all">${allSelected ? 'Deselect all' : 'Select all'}</button>
             </div>`
          : `<div class="top-actions">
               <button class="icon-btn" id="center" aria-label="Center robot head" title="Center robot head">
                 <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="1.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>
               </button>
               <button class="icon-btn" id="settings" aria-label="Settings">
                 <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
               </button>
               <button class="icon-btn" id="more" aria-label="More">
                 <svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>
               </button>
             </div>`}
      </div>
      ${pendingFolder ? `<div class="hint" style="margin:-6px 2px 12px">Pick the drills to put in the new folder “${esc(pendingFolder)}”.</div>` : ''}
      ${drills.length ? '' : all.length
        ? `<div class="empty">No drills for ${esc(tabName(pos))} yet. Tap "Add New" to create one for this position.</div>`
        : `<div class="empty">Looks like you haven't created any drills yet, click "Add New" down below and start creating your own drill.<br><br>
        <span class="hint">Already have drills? Use ··· → Import (official app export, olanga CSV or a backup).</span></div>`}
      <div id="list"></div>
      <div class="bottom-bar">
        ${!selecting ? '<button class="btn" id="add">Add New</button>'
          : pendingFolder
            ? `<button class="btn" id="put" ${selected.size ? '' : 'disabled'}>Add to “${esc(pendingFolder)}”</button>
               <button class="btn small ghost" id="done">Cancel</button>`
            : `<button class="btn ghost" id="dup" ${selected.size ? '' : 'disabled'}>Duplicate</button>
               <button class="btn ghost" id="move" ${selected.size ? '' : 'disabled'}>Folder</button>
               <button class="btn danger" id="del" ${selected.size ? '' : 'disabled'}>Delete</button>
               <button class="btn small ghost" id="done">Done</button>`}
      </div>`;
    const list = $('#list', view);
    for (const name of folders) {
      const inside = drills.filter(d => d.folder === name);
      const open = openFolders.has(folderKey(name));
      const picked = inside.filter(d => selected.has(d.id)).length;
      const box = document.createElement('div');
      box.className = `folder ${open ? 'open' : ''}`;
      box.innerHTML = `
        <div class="folder-head" role="button" aria-expanded="${open}">
          ${CHEVRON}${FOLDER_ICON}
          <span class="folder-name">${esc(name)}</span>
          <span class="count">${selecting && picked ? `${picked}/` : ''}${inside.length}</span>
          ${selecting ? '' : `<button class="icon-btn folder-more" aria-label="Folder options">
            <svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg></button>`}
        </div>
        <div class="folder-body"></div>`;
      list.append(box);
      $('.folder-head', box).addEventListener('click', e => {
        if (e.target.closest('.folder-more')) return folderMenu(name, inside);
        open ? openFolders.delete(folderKey(name)) : openFolders.add(folderKey(name));
        paint();
      });
      if (open) for (const d of inside) drillItem(d, $('.folder-body', box));
    }
    for (const d of drills.filter(x => !x.folder)) drillItem(d, list);

    function drillItem(d, parent) {
      const item = document.createElement('div');
      item.className = 'drill-item';
      const varied = drillHasVariation(d);
      item.innerHTML = `
        ${selecting ? `<div class="check ${selected.has(d.id) ? 'on' : ''}"><svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg></div>` : ''}
        <div class="info">
          <div class="name">${esc(d.name || 'Untitled drill')}</div>
          <div class="meta">
            <span class="chip">${d.balls.length} ball${d.balls.length === 1 ? '' : 's'}</span>
            ${d.device === 'nova' ? `<span class="chip">${esc(headLabel(d.head))}</span>` : ''}
            ${varied ? '<span class="chip accent">± variation</span>' : ''}
          </div>
        </div>
        <canvas></canvas>`;
      parent.append(item);
      drawTopView($('canvas', item), {
        drill: d, cssW: 64, showGrid: false,
        items: d.balls.map((b, i) => ({ trace: traceBall(b, d, 12), color: ballColor(i), emphasis: 0.9 })),
      });
      pressable(item, {
        onTap: () => {
          if (!selecting) return ctx.go(`#/prep/${d.id}`);
          selected.has(d.id) ? selected.delete(d.id) : selected.add(d.id);
          paint();
        },
        onLong: () => { selecting = true; selected.add(d.id); paint(); },
      });
    }

    $('#model', view).append(segmented(Object.values(DEVICES).map(x => ({ value: x.id, label: x.name })), device, v => {
      store.settings.device = v;
      store.saveSettings();
      stopSelecting();
      paint();
    }));
    $('#tabs', view).querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      setSelectedPosition(device, Number(b.dataset.p));
      stopSelecting();
      paint();
    }));
    // Bring the chosen tab into view sideways only (scrollIntoView would also scroll the page).
    const tabs = $('#tabs', view), on = $('#tabs .on', view);
    if (on && (on.offsetLeft < tabs.scrollLeft || on.offsetLeft + on.offsetWidth > tabs.scrollLeft + tabs.clientWidth)) {
      tabs.scrollLeft = on.offsetLeft - 8;
    }
    $('#add', view)?.addEventListener('click', () => ctx.go('#/new/position'));
    $('#done', view)?.addEventListener('click', () => { stopSelecting(); paint(); });
    $('#put', view)?.addEventListener('click', () => {
      moveTo(pendingFolder);
    });
    $('#move', view)?.addEventListener('click', async () => {
      const picked = drills.filter(d => selected.has(d.id));
      const v = await menu([
        ...folders.filter(f => !picked.every(d => d.folder === f)).map(f => ({ value: `f:${f}`, label: `Move to “${f}”` })),
        { value: 'new', label: 'New folder…' },
        ...(picked.some(d => d.folder) ? [{ value: 'out', label: 'Take out of folder' }] : []),
      ]);
      if (v === 'new') {
        const name = await promptDialog('New folder', '', 'Create', { placeholder: 'Folder name', maxLength: MAX_FOLDER });
        if (name) moveTo(name);
      } else if (v === 'out') moveTo('');
      else if (v?.startsWith('f:')) moveTo(v.slice(2));
    });
    $('#all', view)?.addEventListener('click', () => {
      if (allSelected) selected.clear(); else for (const d of drills) selected.add(d.id);
      paint();
    });
    $('#del', view)?.addEventListener('click', async () => {
      if (!await confirmDialog('Delete drills', 'Do you wish to delete these drills?', 'Delete')) return;
      store.remove([...selected]);
      stopSelecting(); paint();
    });
    $('#dup', view)?.addEventListener('click', async () => {
      if (!await confirmDialog('Duplicate drills', 'Do you wish to duplicate these drills?', 'Duplicate')) return;
      const copies = store.drills.filter(d => selected.has(d.id))
        .map(d => normalizeDrill({ ...structuredClone(d), id: undefined, name: (d.name + ' copy').slice(0, 35) }));
      store.add(copies);
      stopSelecting(); paint();
    });
    $('#more', view)?.addEventListener('click', moreMenu);
    $('#settings', view)?.addEventListener('click', () => ctx.go('#/settings'));
    $('#center', view)?.addEventListener('click', () => centerHead(device, pos));
    window.scrollTo(0, y);
  }

  // Shortcut for lining the robot up on a position: serves one ball with the
  // head pointing straight ahead. Asks once, since it serves a ball.
  async function centerHead(device, pos) {
    if (!store.settings.centerOk) {
      const ok = await confirmDialog('Center robot head',
        'Points the head straight ahead (no side aim, no spin, rail centred) and serves ONE ball, which should land straight ahead of the robot. Use it to line the robot up on a position. Keep hands clear of the head.',
        'Center head');
      if (!ok) return;
      store.settings.centerOk = true;
      store.saveSettings();
    }
    if (await ctx.start(centerDrill(device, pos), 'center')) ctx.go('#/serving');
  }

  // Puts the selected drills in a folder ('' = out of any folder) and opens it.
  function moveTo(name) {
    const ids = [...selected];
    store.update(ids, { folder: name });
    const device = store.settings.device;
    if (name) openFolders.add(`${device}|${selectedPosition(device)}|${name}`);
    toast(name ? `${ids.length} drill${ids.length === 1 ? '' : 's'} in “${name}”` : `${ids.length} taken out of the folder`);
    stopSelecting();
    paint();
  }

  async function folderMenu(name, inside) {
    const v = await menu([
      { value: 'select', label: 'Select its drills' },
      { value: 'rename', label: 'Rename folder…' },
      { value: 'remove', label: 'Remove folder (keep the drills)' },
    ]);
    const ids = inside.map(d => d.id);
    const device = store.settings.device, key = n => `${device}|${selectedPosition(device)}|${n}`;
    if (v === 'select') {
      selecting = true;
      for (const id of ids) selected.add(id);
      openFolders.add(key(name));
      paint();
    }
    if (v === 'rename') {
      const to = await promptDialog('Rename folder', name, 'Rename', { maxLength: MAX_FOLDER });
      if (!to || to === name) return;
      store.update(ids, { folder: to });
      if (openFolders.delete(key(name))) openFolders.add(key(to));
      paint();
    }
    if (v === 'remove') {
      if (!await confirmDialog('Remove folder', `The ${ids.length} drill${ids.length === 1 ? '' : 's'} in “${name}” stay in the list, outside any folder.`, 'Remove')) return;
      store.update(ids, { folder: '' });
      openFolders.delete(key(name));
      paint();
    }
  }

  async function moreMenu() {
    const v = await menu([
      { value: 'import', label: 'Import drills…' },
      { value: 'export', label: 'Export all drills (backup)' },
      { value: 'folder', label: 'New folder…' },
      { value: 'select', label: 'Select drills' },
      { value: 'lab', label: 'Serve lab (bounce detection test)' },
    ]);
    if (v === 'select') { selecting = true; paint(); }
    if (v === 'folder') {
      const name = await promptDialog('New folder', '', 'Next', { placeholder: 'Folder name', maxLength: MAX_FOLDER });
      if (!name) return;
      selecting = true; pendingFolder = name; selected.clear();
      paint();
    }
    if (v === 'lab') ctx.go('#/lab');
    if (v === 'export') download(`nova-drills-${new Date().toISOString().slice(0, 10)}.json`, exportJson(store.drills));
    if (v === 'import') {
      const file = await pickFile('.json,.csv,.txt');
      if (!file) return;
      try {
        const drills = importText(await file.text());
        if (!drills.length) return toast('No drills found in that file');
        store.add(drills);
        const count = id => drills.filter(d => d.device === id).length;
        toast(`Imported ${drills.length} drill${drills.length === 1 ? '' : 's'} (${count('nova')} Nova, ${count('halo')} Halo)`, 3500);
        paint();
      } catch (e) {
        toast('Import failed: ' + e.message, 4000);
      }
    }
  }

  paint();
}

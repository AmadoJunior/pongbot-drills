// Settings: serve countdown, shot timing diagnostics and app info.
import { store } from '../../store.js';
import { $, esc, toast, download, confirmDialog } from '../dom.js';
import { paramRow } from '../controls.js';
import { MockRobot } from '../../ble.js';
import { loadTimingSessions, clearTimingSessions } from '../../core/timing.js';
import { appVersion } from '../../trace.js';
import { beep } from '../../audio/beep.js';
import { cloud, cloudState, prepareCloud, signIn, signOut } from '../../cloud.js';

export function render(view, ctx) {
  ctx.setTitle('Settings');
  const s = store.settings;
  view.innerHTML = `
    <div class="card">
      <div class="row-between"><b>Serve Count Down</b><button class="switch ${s.countdown ? 'on' : ''}" id="cd"></button></div>
      <div id="len"></div>
    </div>
    <div class="card">
      <div class="row-between"><b>Beep on new batch</b><button class="switch ${s.batchBeep ? 'on' : ''}" id="bb"></button></div>
      <div class="hint">Drills with ± ranges are sent in batches. A double beep marks each new batch, so you know
        a short pause is coming (on the Halo the robot restarts between batches).</div>
    </div>
    <div class="card" id="cloud"></div>
    <div class="card">
      <h3>Robot</h3>
      <div class="muted">${ctx.robot instanceof MockRobot
        ? 'Simulator mode (opened with ?mock). No robot is used.'
        : 'Connect with the status button at the top right. Requires Chrome or Edge with Bluetooth.'}</div>
    </div>
    <div class="card row-between">
      <div><b>Serve lab</b><div class="hint">Test serve bounce detection and the robot's reaction time.</div></div>
      <button class="btn small ghost" id="lab">Open</button>
    </div>
    <div class="card row-between">
      <div><b>Troubleshooting traces</b><div class="hint">Dated log files of everything sent to and received from the
        robot. Download one to report a problem.</div></div>
      <button class="btn small ghost" id="traces">Open</button>
    </div>
    <div class="card" id="timing"></div>
    <div class="card">
      <div class="row-between"><b>App version</b><button class="btn small ghost" id="update">Check for updates</button></div>
      <div class="hint" id="version" style="margin-top:6px">…</div>
    </div>
    <div class="card hint">Nova+ is a personal controller for the Pongbot Nova S Pro, based on olanga/nova and the
      official app's protocol and ball physics. Drills are stored on this device, and in your cloud copy when signed in.</div>`;

  // Cloud sync. Loading Firebase now lets Sign in open Google's window
  // straight from the tap (a later load would trip the popup blocker).
  prepareCloud();
  const paintCloud = () => {
    const c = cloudState(), el = $('#cloud', view);
    if (!el) return;
    const signedIn = !!c.user && c.status !== 'signed-out';
    const line = {
      off: 'Loading…', loading: 'Loading…', unavailable: '', 'signed-out': '',
      syncing: 'Syncing…', offline: "Offline: changes upload when you're back online.",
      synced: `Up to date${c.lastSync ? ` (${new Date(c.lastSync).toLocaleTimeString()})` : ''}.`, error: '',
    }[c.status] ?? '';
    el.innerHTML = `
      <div class="row-between"><b>Cloud sync</b>
        ${signedIn ? '<button class="btn small ghost" id="cloud-out">Sign out</button>'
          : c.status === 'unavailable' ? '<button class="btn small ghost" id="cloud-retry">Retry</button>'
          : `<button class="btn small" id="cloud-in" ${c.status === 'signed-out' ? '' : 'disabled'}>Sign in with Google</button>`}</div>
      <div class="hint" style="margin-top:6px">${signedIn
        ? `Signed in as <b>${esc(c.user.email ?? c.user.name ?? '')}</b>. Your drills are kept in your cloud copy and on every device you sign in on.`
        : 'Sign in to keep a copy of your drills in the cloud and use and edit them on any device.'}</div>
      ${line ? `<div class="hint">${esc(line)}</div>` : ''}
      ${c.error ? `<div class="hint" style="color:var(--danger,#e5484d)">${esc(c.error)}</div>` : ''}`;
    $('#cloud-in', el)?.addEventListener('click', () => signIn());
    $('#cloud-retry', el)?.addEventListener('click', () => prepareCloud());
    $('#cloud-out', el)?.addEventListener('click', async () => {
      if (!await confirmDialog('Sign out', 'Sign out of cloud sync? Your drills stay on this device.', 'Sign out')) return;
      signOut();
    });
  };
  cloud.addEventListener('change', paintCloud);
  paintCloud();

  $('#lab', view).addEventListener('click', () => ctx.go('#/lab'));
  $('#traces', view).addEventListener('click', () => ctx.go('#/traces'));
  paintVersion();
  $('#update', view).addEventListener('click', checkForUpdate);

  // Which cached version is running, plus screen facts for layout problems
  // on phones (installed app vs browser tab, window vs screen size).
  async function paintVersion() {
    const version = await appVersion();
    const standalone = matchMedia('(display-mode: standalone)').matches;
    $('#version', view).textContent = `${version} · ${standalone ? 'installed app' : 'browser tab'}`
      + ` · window ${innerWidth}×${innerHeight} · screen ${screen.width}×${screen.height}`;
  }

  async function checkForUpdate() {
    const reg = await navigator.serviceWorker?.getRegistration().catch(() => null);
    if (!reg) return toast('Offline support is not active in this browser');
    toast('Checking…');
    try { await reg.update(); } catch { return toast('Could not reach the server'); }
    const next = reg.installing ?? reg.waiting;
    if (!next) return toast('You have the latest version');
    toast('Downloading the new version…', 4000);
    // main.js reloads the app once the new version takes over.
  }
  const len = $('#len', view);
  const paintLen = () => {
    len.innerHTML = '';
    if (s.countdown) len.append(paramRow({ label: 'Count Down Length (s)', value: s.countdownSecs, min: 1, max: 10, step: 1, onChange: v => { s.countdownSecs = v; store.saveSettings(); } }));
  };
  $('#cd', view).addEventListener('click', e => {
    s.countdown = !s.countdown;
    e.currentTarget.classList.toggle('on', s.countdown);
    store.saveSettings();
    paintLen();
  });
  paintLen();
  $('#bb', view).addEventListener('click', e => {
    s.batchBeep = !s.batchBeep;
    e.currentTarget.classList.toggle('on', s.batchBeep);
    store.saveSettings();
    if (s.batchBeep) beep();
  });
  paintTiming();
  return () => cloud.removeEventListener('change', paintCloud);

  function paintTiming() {
    const el = $('#timing', view);
    const sessions = loadTimingSessions();
    const sec = ms => (ms == null ? '–' : `${(ms / 1000).toFixed(2)} s`);
    el.innerHTML = `
      <h3>Shot timing</h3>
      <div class="muted">Measured during drills: the normal spacing between shots, and for drills with ± ranges the
        pause when the next batch is uploaded. The last 10 sessions are kept.</div>
      ${sessions.map(r => `
        <div class="timing-row">
          <b>${esc(r.drill || r.kind)}</b> <span class="hint">${esc(new Date(r.at).toLocaleString())} · ${esc(r.robot ?? r.device)}</span>
          <div>${r.summary.shots} shots · spacing ${sec(r.summary.spacingMs)}${r.varied
            ? ` · batch gap ${sec(r.summary.gapMs)} (${r.summary.batches} measured)` : ' · no batches (fixed drill)'}</div>
        </div>`).join('') || '<div class="hint" style="margin-top:8px">No drills measured yet.</div>'}
      ${sessions.length ? `<div class="row-between" style="margin-top:10px">
        <button class="btn small ghost" id="t-copy">Copy log</button>
        <button class="btn small ghost" id="t-save">Save log</button>
        <button class="btn small danger" id="t-clear">Clear</button></div>` : ''}`;
    const text = () => JSON.stringify({ app: 'novaplus-timing', version: 1, sessions }, null, 1);
    $('#t-copy', el)?.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(text()); toast('Timing log copied'); } catch { toast('Copy failed, use Save log'); }
    });
    $('#t-save', el)?.addEventListener('click', () => download(`novaplus-timing-${new Date().toISOString().slice(0, 10)}.json`, text()));
    $('#t-clear', el)?.addEventListener('click', async () => {
      if (!await confirmDialog('Clear timing', 'Delete the saved shot timing logs?', 'Clear')) return;
      clearTimingSessions();
      paintTiming();
    });
  }
}

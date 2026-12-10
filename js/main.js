// Entry point: robot connection, header and hash router.
import { trace, startTrace, setEnv, appVersion } from './trace.js';
import { mountTracePanel } from './ui/trace-panel.js';
import { createRobot, BleRobot, MockRobot } from './ble.js';
import { Runner } from './runner.js';
import { STATE } from './core/protocol.js';
import { store } from './store.js';
import { cloud, startCloud } from './cloud.js';
import { startTraceUpload } from './cloud-traces.js';
import { $, toast, confirmDialog } from './ui/dom.js';
import { beep, unlockAudio } from './audio/beep.js';
import * as drillsScreen from './ui/screens/drills.js';
import * as positionScreen from './ui/screens/position.js';
import * as headScreen from './ui/screens/head.js';
import * as comboScreen from './ui/screens/combo.js';
import * as ballScreen from './ui/screens/ball.js';
import * as prepScreen from './ui/screens/prep.js';
import * as servingScreen from './ui/screens/serving.js';
import * as settingsScreen from './ui/screens/settings.js';
import * as labScreen from './ui/screens/lab.js';
import * as tracesScreen from './ui/screens/traces.js';

// Tracing starts before anything else so errors during start-up are caught.
startTrace('app opened');
setEnv({
  url: location.href, userAgent: navigator.userAgent,
  standalone: matchMedia('(display-mode: standalone)').matches,
  window: `${innerWidth}x${innerHeight}`, screen: `${screen.width}x${screen.height}`, dpr: devicePixelRatio,
  online: navigator.onLine, bluetooth: 'bluetooth' in navigator,
  bluetoothGetDevices: typeof navigator.bluetooth?.getDevices === 'function',
});
appVersion().then(version => setEnv({ version }));
addEventListener('error', e => trace('error', `${e.message} at ${e.filename}:${e.lineno}:${e.colno}`, e.error?.stack));
addEventListener('unhandledrejection', e => trace('error', `unhandled rejection: ${e.reason?.message ?? e.reason}`, e.reason?.stack));
document.addEventListener('visibilitychange', () => trace('app', `app ${document.visibilityState}`));
addEventListener('online', () => trace('app', 'online'));
addEventListener('offline', () => trace('app', 'offline'));
mountTracePanel();

export const robot = createRobot();
export const runner = new Runner(robot);

// Pattern -> screen. Params come from the hash path.
const routes = [
  [/^#?\/?$/, drillsScreen],
  [/^#\/(new|edit)\/position$/, positionScreen, ['mode']],
  [/^#\/(new|edit)\/head$/, headScreen, ['mode']],
  [/^#\/edit$/, comboScreen],
  [/^#\/edit\/ball\/(\d+)$/, ballScreen, ['index']],
  [/^#\/prep\/([\w]+)$/, prepScreen, ['id']],
  [/^#\/serving$/, servingScreen],
  [/^#\/settings$/, settingsScreen],
  [/^#\/lab$/, labScreen],
  [/^#\/traces$/, tracesScreen],
];

let current = null;

export function go(hash, { replace = false } = {}) {
  if (replace) location.replace(hash); else location.hash = hash;
}

export function back() {
  if (history.length > 1) history.back(); else go('#/', { replace: true });
}

async function render() {
  const hash = location.hash || '#/';
  trace('nav', `screen ${hash}`);
  for (const [re, screen, names = []] of routes) {
    const m = hash.match(re);
    if (!m) continue;
    current?.cleanup?.();
    const params = Object.fromEntries(names.map((n, i) => [n, m[i + 1]]));
    const view = $('#view');
    view.innerHTML = '';
    window.scrollTo(0, 0);
    current = { screen, cleanup: null };
    const ctx = {
      params, robot, runner, go, back, connect, start,
      setTitle: t => { $('#title').textContent = t; },
      setBack: (show, handler) => { backHandler = handler ?? null; $('#btn-back').hidden = !show; },
    };
    ctx.setBack(hash !== '#/');
    current.cleanup = await screen.render(view, ctx);
    return;
  }
  go('#/', { replace: true });
}

let backHandler = null;
$('#btn-back').addEventListener('click', () => (backHandler ? backHandler() : back()));
window.addEventListener('hashchange', render);

function updateConn() {
  const btn = $('#btn-conn'), label = $('#conn-label');
  btn.className = 'conn ' + robot.connection;
  if (robot.connection === 'ready') {
    const busy = runner.active;
    if (busy) btn.classList.add('busy');
    label.textContent = robot.state === STATE.paused ? 'Paused' : busy ? 'In Use' : 'Available';
  } else {
    label.textContent = robot.connection === 'connecting' ? 'Connecting…' : 'Offline';
  }
}

robot.addEventListener('connection', e => {
  updateConn();
  if (e.detail === 'ready') {
    toast(`Connected to ${robot.name}`);
    if (robot.model && robot.model !== store.settings.device) {
      store.settings.device = robot.model;
      store.saveSettings();
      if ((location.hash || '#/') === '#/') render();
    }
  }
  if (e.detail === 'disconnected') toast('Robot disconnected');
});
robot.addEventListener('message', updateConn);
runner.addEventListener('update', updateConn);

// Double beep when a new batch goes out, so the pause after it is expected.
// Sound needs a tap first; every tap keeps the audio unlocked.
document.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
runner.addEventListener('batch', e => {
  trace('drill', `batch ${e.detail.batchNo} sent${store.settings.batchBeep ? ', beep' : ''}`);
  if (store.settings.batchBeep) beep();
});

export async function connect() {
  if (robot.connection === 'connecting') toast('Still connecting to the robot…');
  if (robot.connection !== 'disconnected') return robot.connection === 'ready';
  if (robot instanceof BleRobot && !BleRobot.supported) {
    toast('Web Bluetooth is not available. Use Chrome or Edge on Android/Windows, or open with ?mock to try the simulator.', 5000);
    return false;
  }
  try {
    await robot.connect();
    return true;
  } catch (e) {
    if (e?.name !== 'NotFoundError') toast('Connection failed: ' + (e?.message ?? e));
    return false;
  }
}

/** Connects if needed and starts a session; shows a toast and returns false on failure. */
async function start(drill, kind, ballIndex = 0, opts = {}) {
  if (!await connect()) return false;
  try {
    runner.start(structuredClone(drill), kind, ballIndex, opts);
    return true;
  } catch (e) {
    toast(e.message, 4000);
    return false;
  }
}

$('#btn-conn').addEventListener('click', async () => {
  if (robot.connection === 'ready') {
    if (!runner.active && await confirmDialog('Disconnect', 'Disconnect from the robot?', 'Disconnect')) robot.disconnect();
    return;
  }
  connect();
});

if (robot instanceof MockRobot) document.title += ' (simulator)';
updateConn();
render();

// After a refresh, reopen the robot used last (no chooser needed), unless it
// was disconnected on purpose.
if (robot instanceof BleRobot && BleRobot.remembered) {
  if (BleRobot.canReconnect) {
    toast(`Reconnecting to ${BleRobot.remembered.name}…`);
    robot.reconnect().then(ok => { if (!ok) toast('Could not reconnect. Tap Offline to connect.', 3500); });
  } else {
    trace('ble', 'auto-reconnect unavailable: this browser has no navigator.bluetooth.getDevices()');
  }
}

// Cloud drill sync (Settings → Cloud sync). A change from another device
// redraws the drill list; other screens pick it up when next opened.
startCloud();
startTraceUpload();
cloud.addEventListener('drills', () => { if ((location.hash || '#/') === '#/') render(); });

// Offline support and "Add to Home screen" (see sw.js).
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then(reg => {
    // An installed app is usually resumed, not reloaded, so look for a new
    // version whenever it comes back to the screen.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
    reg.addEventListener('updatefound', () => trace('app', 'new version found, downloading'));
  }).catch(e => trace('app', `service worker not registered: ${e?.message ?? e}`));
  // A new version took over: reload to show it, unless that would cut off a
  // drill or a robot connection (then it shows on the next start).
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    trace('app', 'new version took over');
    if (runner.active || robot.connection !== 'disconnected') {
      toast('App updated. Restart it after this session to see the changes.', 4000);
      return;
    }
    reloading = true;
    location.reload();
  });
}

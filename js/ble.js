// Robot connection over Web Bluetooth, plus a simulated robot for testing
// without hardware (open the app with ?mock, or ?mock=halo).
import {
  SERVICE_ADV, SERVICE, CHAR_WRITE, CHAR_NOTIFY, CMD, STATE, authResponse, parseNotification,
  haloFrame, haloUnframe, HaloDeframer, HALO_CHUNK, assertSendable,
} from './core/protocol.js';
import { deviceFromName } from './core/devices.js';
import { trace, startTrace } from './trace.js';

const HEARTBEAT_MS = 10000;
// The robot used last, so a page refresh can reconnect without the picker.
const LAST_KEY = 'novaplus.lastRobot.v1';
const loadLast = () => { try { return JSON.parse(localStorage.getItem(LAST_KEY)); } catch { return null; } };

const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join(' ');
const OPS = {
  0x07: 'accessInfo', 0x08: 'auth reply', 0x01: 'verified1', 0x02: 'verified2', 0x80: 'control', 0x81: 'drill',
  0x83: 'heartbeat', 0x84: 'modify',
};
const CONTROL = ['wake', 'stop', 'pause', 'resume'];
/** Human name of an outgoing command, for the trace. */
function opName(b) {
  if (b[0] === 0x80) return `control ${CONTROL[b[3]] ?? b[3]}`;
  if (b[0] === 0x81) return `drill (mode ${b[3]}, value ${b[4] | (b[5] << 8)}, random ${b[6]})`;
  return OPS[b[0]] ?? `op 0x${b[0]?.toString(16)}`;
}
const bleTrace = (...a) => trace('ble', a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));

// The old BLE-only log lived in localStorage; traces replace it.
try { localStorage.removeItem('bleLog'); } catch { /* ignore */ }

class RobotBase extends EventTarget {
  constructor() {
    super();
    this.connection = 'disconnected'; // disconnected | connecting | ready
    this.state = null;                // last STATE.* reported by the robot
    this.name = '';
    this.model = null;                // 'nova' | 'halo', from the Bluetooth name
  }

  setConnection(c) {
    if (c !== this.connection) trace('ble', `connection ${this.connection} -> ${c}`);
    this.connection = c;
    this.dispatchEvent(new CustomEvent('connection', { detail: c }));
  }

  #deframer = new HaloDeframer();

  handle(bytes) {
    // The Halo can glue two messages into one notification or split one over
    // two; the Nova sends one bare message per notification.
    let frames = [bytes];
    if (this.model === 'halo') {
      const r = this.#deframer.push(bytes);
      if (r.note) trace('ble', `rx framing: ${r.note}`);
      frames = r.frames;
    }
    for (const f of frames) {
      const msg = parseNotification(f);
      // Progress is traced by the runner with its context; heartbeats are noise.
      if (msg.type !== 'progress' && msg.type !== 'heartbeat') trace('ble', `rx ${msg.type}`, msg);
      if (msg.type === 'status') this.state = msg.state;
      this.dispatchEvent(new CustomEvent('message', { detail: msg }));
    }
  }

  resetFraming() { this.#deframer.reset(); }
}

export class BleRobot extends RobotBase {
  #device = null;
  #write = null;
  #step = 'idle';
  #queue = Promise.resolve();
  #heartbeat = null;
  #linked = false; // true once gatt.connect() succeeded
  #trace = bleTrace;

  static get supported() {
    return 'bluetooth' in navigator;
  }

  /**
   * Can reopen a robot picked before without the chooser (and without a
   * tap): needs navigator.bluetooth.getDevices(). Chrome has it behind
   * chrome://flags/#enable-web-bluetooth-new-permissions-backend on some
   * versions.
   */
  static get canReconnect() {
    return typeof navigator.bluetooth?.getDevices === 'function';
  }

  /** The robot remembered for reconnecting, or null. */
  static get remembered() {
    return loadLast();
  }

  async connect() {
    startTrace('connect');
    this.setConnection('connecting');
    try {
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [SERVICE_ADV] }, { namePrefix: 'NOVA' }, { namePrefix: 'HALO' }],
        optionalServices: [SERVICE],
      });
      await this.#open(device);
    } catch (e) {
      this.#failed(e);
      throw e;
    }
  }

  /**
   * Reconnects to the last robot without the chooser (after a page refresh).
   * Resolves false, quietly, if that isn't possible.
   */
  async reconnect() {
    const last = loadLast();
    if (!last || !BleRobot.canReconnect || this.connection !== 'disconnected') return false;
    startTrace('reconnect');
    let device;
    try {
      device = (await navigator.bluetooth.getDevices()).find(d => d.id === last.id);
    } catch (e) {
      this.#trace('getDevices() threw', e?.message ?? e);
      return false;
    }
    if (!device) {
      this.#trace(`${last.name} is no longer permitted; use Connect to pick it again`);
      localStorage.removeItem(LAST_KEY);
      return false;
    }
    this.#trace('reconnecting to', last.name);
    this.setConnection('connecting');
    try {
      await this.#open(device, 15000);
      return true;
    } catch (e) {
      this.#failed(e);
      return false;
    }
  }

  #failed(e) {
    this.#trace('connect() threw', e?.message ?? e);
    if (this.#linked) this.#device?.gatt?.disconnect();
    this.setConnection('disconnected');
  }

  #listening = new WeakSet();

  async #open(device, budgetMs) {
    this.#device = device;
    this.name = this.#device.name ?? 'Nova S Pro';
    this.model = deviceFromName(this.name);
    this.#trace('chosen', this.name, '->', this.model);
    if (!this.#listening.has(device)) {
      this.#listening.add(device);
      device.addEventListener('gattserverdisconnected', () => { if (device === this.#device) this.#onDisconnect(); });
    }
    const server = await this.#connectGatt(budgetMs);
    const service = await server.getPrimaryService(SERVICE);
    for (const c of await service.getCharacteristics()) {
      if (c.uuid === CHAR_NOTIFY) {
        await c.startNotifications();
        this.#trace('notifications on', CHAR_NOTIFY);
        c.addEventListener('characteristicvaluechanged', e => this.#onNotify(e.target.value));
      }
      if (c.uuid === CHAR_WRITE) this.#write = c;
    }
    if (!this.#write) throw new Error('write characteristic not found');
    this.#step = 'access';
    this.#trace('-> access: sending accessInfo (0x07)');
    await this.send(CMD.accessInfo);
    this.#trace('accessInfo written, awaiting challenge');
  }

  // Android often fails a GATT connect to an ESP32 peripheral within half a
  // second ("Connection attempt failed", status 133). The Halo makes this
  // likelier: while no wireless remote is paired, its hid_task loops a 2s
  // Classic+LE scan on the same radio (re/FINDINGS.md round 8). Retry,
  // resetting the GATT client in between. The official app is just as
  // patient: up to 4 tries with a 10 s timeout each (ble_device_connection
  // .dart), so keep trying for a time budget rather than a few fast tries.
  async #connectGatt(budgetMs = 30000, pauseMs = 1000) {
    const t0 = performance.now();
    for (let i = 1; ; i++) {
      try {
        this.#trace(`gatt connect attempt ${i}`);
        const server = await this.#device.gatt.connect();
        this.#linked = true;
        this.#trace('gatt connected');
        return server;
      } catch (e) {
        this.#trace(`attempt ${i} failed:`, e?.message ?? String(e));
        if (performance.now() - t0 + pauseMs >= budgetMs) throw e;
        try { this.#device.gatt.disconnect(); } catch { /* not connected */ }
        await new Promise(r => setTimeout(r, pauseMs));
      }
    }
  }

  /** Disconnects on purpose: a refresh then no longer reconnects by itself. */
  disconnect() {
    localStorage.removeItem(LAST_KEY);
    this.#device?.gatt?.disconnect();
  }

  send(bytes) {
    let data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    try {
      assertSendable(this.model, data);
    } catch (e) {
      this.#trace('refused to send', opName(data), e.message);
      throw e;
    }
    const name = opName(data), payload = data;
    // The Halo wraps every command in a CRC frame, written in 252-byte chunks.
    const chunks = [];
    if (this.model === 'halo') {
      data = haloFrame(data);
      for (let i = 0; i < data.length; i += HALO_CHUNK) chunks.push(data.slice(i, i + HALO_CHUNK));
    } else {
      chunks.push(data);
    }
    const t0 = performance.now();
    this.#trace(`tx ${name}: ${payload.length} B${chunks.length > 1 ? ` in ${chunks.length} chunks` : ''}`, hex(payload));
    if (!this.#write) this.#trace(`tx ${name} dropped: not connected`);
    let failed = false;
    for (const c of chunks) {
      this.#queue = this.#queue.then(() => this.#write?.writeValue(c)).catch(e => {
        failed = true;
        this.#trace(`BLE write failed (${name})`, e?.message ?? e);
      });
    }
    // Write time (including waiting behind earlier writes) matters for batch
    // gaps; for heartbeats it would only add noise.
    if (payload[0] !== 0x83) {
      this.#queue = this.#queue.then(() => { if (!failed) this.#trace(`tx ${name} written in ${Math.round(performance.now() - t0)} ms`); });
    }
    return this.#queue;
  }

  #onNotify(dv) {
    const raw = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
    this.#trace(`notify @${this.#step}`, hex(raw));
    const bytes = this.#step === 'ready' ? raw : haloUnframe(raw);
    // Handshake: access info -> MD5 reply -> 01 00 00 -> 02 00 00 -> wake.
    switch (this.#step) {
      case 'access': {
        const text = new TextDecoder().decode(bytes);
        if (text.length > 18) {
          this.#step = 'verify';
          this.send(authResponse(text));
        }
        return;
      }
      case 'verify': {
        const msg = parseNotification(bytes);
        if (msg.type === 'verified' && !msg.ok) {
          // Carrying on makes the robot drop the link with a GATT error.
          this.#trace('robot rejected the sign-in (01 08); disconnecting');
          this.disconnect();
          return;
        }
        this.#step = 'info';
        this.send(CMD.verified1);
        return;
      }
      case 'info': this.#step = 'status'; this.send(CMD.verified2); return;
      case 'status':
        this.#step = 'ready';
        this.send(CMD.wake);
        this.#heartbeat = setInterval(() => this.send(CMD.heartbeat), HEARTBEAT_MS);
        try { localStorage.setItem(LAST_KEY, JSON.stringify({ id: this.#device.id, name: this.name })); } catch { /* ignore */ }
        this.setConnection('ready');
        return;
    }
    this.handle(bytes);
  }

  #onDisconnect() {
    this.#trace(`gattserverdisconnected (was @${this.#step})`);
    // A failed connect attempt also fires this; connect() handles that case,
    // and clearing model here would break the Halo framing on a later retry.
    if (!this.#linked) return;
    this.#linked = false;
    clearInterval(this.#heartbeat);
    this.#write = null;
    this.#step = 'idle';
    this.resetFraming();
    this.state = null;
    this.model = null;
    this.setConnection('disconnected');
  }
}

// Simulated robot: fires balls at the programmed frequency and reports
// progress and completion like the real one.
export class MockRobot extends RobotBase {
  #balls = [];
  #mode = 1;
  #modeValue = 1;
  #timer = null;
  #index = 0;
  #group = 0;
  #rep = 0;
  #started = 0;
  #paused = false;
  #ballSize = 24;

  static get supported() {
    return true;
  }

  async connect() {
    startTrace('connect (simulator)');
    this.setConnection('connecting');
    await new Promise(r => setTimeout(r, 400));
    this.model = new URLSearchParams(location.search).get('mock') === 'halo' ? 'halo' : 'nova';
    this.name = `${this.model === 'halo' ? 'Halo' : 'Nova'} S Pro (simulated)`;
    this.state = STATE.standby2;
    this.setConnection('ready');
  }

  disconnect() {
    clearTimeout(this.#timer);
    this.setConnection('disconnected');
  }

  async send(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    assertSendable(this.model, b);
    if (b[0] !== 0x83) trace('ble', `tx ${opName(b)} (simulator): ${b.length} B`, hex(b));
    this.#ballSize = this.model === 'halo' ? 56 : 24;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b[0] === 0x81) {
      this.#mode = b[3];
      this.#modeValue = v.getUint16(4, true);
      this.#balls = this.#readBalls(b, 7);
      this.#index = 0; this.#group = 0; this.#rep = 0; this.#paused = false;
      this.#started = Date.now();
      this.#emit([0, 0x81, 0, 0]);
      this.#emit([0, 2, 3, 0, STATE.active, 1, 0]);
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => this.#fire(), 600);
    } else if (b[0] === 0x84) {
      this.#balls = this.#readBalls(b, 3);
      this.#index %= this.#balls.length;
    } else if (b[0] === 0x80) {
      const c = b[3];
      if (c === 1) { clearTimeout(this.#timer); this.#emit([0, 2, 3, 0, STATE.standby2, 1, 0]); }
      if (c === 2) { this.#paused = true; clearTimeout(this.#timer); this.#emit([0, 2, 3, 0, STATE.paused, 1, 0]); }
      if (c === 3 && this.#paused) { this.#paused = false; this.#emit([0, 2, 3, 0, STATE.active, 1, 0]); this.#fire(); }
      this.#emit([0, 0x80, 0, 0]);
    }
  }

  #readBalls(b, off) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const out = [];
    const n = this.#ballSize, fo = n === 56 ? 20 : 16, ro = n === 56 ? 24 : 20;
    for (let o = off; o + n <= b.length; o += n) {
      // Halo freq is 0-1 (balls/s - 0.5 on the Nova scale).
      const f = v.getFloat32(o + fo, true);
      out.push({ freq: n === 56 ? f + 0.5 : f, reps: v.getUint32(o + ro, true) });
    }
    return out;
  }

  #fire() {
    if (this.#paused || !this.#balls.length) return;
    const ball = this.#balls[this.#index];
    const p = new Uint8Array(10);
    const pv = new DataView(p.buffer);
    p.set(this.model === 'halo' ? [0, 0x0b, 6, 0] : [0, 5, 7, 0]);
    pv.setUint16(4, this.#group + 1, true);
    pv.setUint16(6, Math.floor((Date.now() - this.#started) / 1000), true);
    pv.setUint16(8, this.#index + 1, true);
    this.#emit(p);
    if (++this.#rep >= ball.reps) {
      this.#rep = 0;
      if (++this.#index >= this.#balls.length) { this.#index = 0; this.#group++; }
    }
    const timeUp = this.#mode === 0 && Date.now() - this.#started >= this.#modeValue * 60000;
    const groupsDone = this.#mode === 1 && this.#group >= this.#modeValue;
    const wait = 1000 / Math.max(0.5, ball.freq);
    this.#timer = setTimeout(() => {
      if (timeUp || groupsDone) this.#emit([0, 2, 3, 0, STATE.complete, 1, 0]);
      else this.#fire();
    }, wait);
  }

  #emit(arr) {
    queueMicrotask(() => this.handle(new Uint8Array(arr)));
  }
}

export function createRobot() {
  return new URLSearchParams(location.search).has('mock') ? new MockRobot() : new BleRobot();
}

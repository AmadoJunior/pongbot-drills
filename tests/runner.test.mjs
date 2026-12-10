import test from 'node:test';
import assert from 'node:assert/strict';
import { Runner } from '../js/runner.js';
import { newDrill, newBall } from '../js/core/drills.js';
import { STATE, assertSendable } from '../js/core/protocol.js';

// Minimal browser storage stand-in (the runner saves timing logs).
const store = new Map();
globalThis.localStorage ??= { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };

class FakeRobot extends EventTarget {
  constructor(model) { super(); this.model = model; this.sent = []; }
  send(bytes) { assertSendable(this.model, bytes); this.sent.push([...bytes]); }
  emit(msg) { this.dispatchEvent(new CustomEvent('message', { detail: msg })); }
  shot(ball = 1) { this.emit({ type: 'progress', group: 1, ball, time: 0 }); }
}

const ops = robot => robot.sent.map(p => p[0]);
const ballCount = (p, size) => (p[0] === 0x81 ? (p.length - 7) / size : (p.length - 3) / size);

function variedDrill(device, groups) {
  const d = newDrill(device === 'halo' ? 1 : 10, 2, device);
  d.balls = [newBall(10, 0, device), { ...newBall(10, 0, device), vary: { speed: 1, spin: 0, height: 0, drop: 0, rail: 0, freq: 0 } }];
  d.groups = groups;
  d.mode = 'groups';
  return d;
}

test('Nova: varied drill runs endless and swaps batches with 0x84, never restarting', () => {
  const robot = new FakeRobot('nova');
  const runner = new Runner(robot);
  let finished = null;
  runner.addEventListener('finish', e => { finished = e.detail.reason; });
  runner.start(variedDrill('nova', 25), 'drill');
  // 2 balls per combo -> 10 combos (20 balls) per batch.
  assert.deepEqual(robot.sent[0].slice(0, 7), [0x81, ...robot.sent[0].slice(1, 3), 3, 0, 0, 0], 'endless mode, count 0, no shuffle');
  assert.equal(ballCount(robot.sent[0], 24), 20);
  for (let i = 0; i < 19; i++) robot.shot();
  assert.deepEqual(ops(robot), [0x81], 'nothing sent mid-batch');
  robot.shot(); // last shot of the batch
  assert.deepEqual(ops(robot), [0x81, 0x84]);
  assert.equal(ballCount(robot.sent[1], 24), 20, '0x84 keeps the ball count');
  for (let i = 0; i < 30; i++) robot.shot(); // 25 combos = 50 shots in total
  assert.deepEqual(ops(robot), [0x81, 0x84, 0x84, 0x80], 'stops after the last combo');
  assert.deepEqual(robot.sent.at(-1), [0x80, 1, 0, 1]);
  assert.equal(finished, 'done');
});

test('Nova: varied repetitions count as separate shots for combo progress', () => {
  const robot = new FakeRobot('nova');
  const runner = new Runner(robot);
  const d = variedDrill('nova', 3);
  d.balls[1].reps = 4; // varied ball x4 -> 4 entries; combo = 5 entries
  runner.start(d, 'drill');
  assert.equal(ballCount(robot.sent[0], 24), 20, '4 combos of 5 entries');
  for (let i = 0; i < 14; i++) robot.shot();
  assert.equal(runner.session.cyclesDone, 2);
  robot.shot();
  assert.equal(runner.session, null, 'finished after 3 combos (15 shots)');
});

test('Halo: never sends 0x84; batches restart with 0x81 after complete', () => {
  const robot = new FakeRobot('halo');
  const runner = new Runner(robot);
  runner.start(variedDrill('halo', 25), 'drill');
  assert.deepEqual(ops(robot), [0x81]);
  assert.equal(robot.sent[0][3], 1, 'groups mode, as before');
  // The Halo has 10 ball slots: 2 balls per combo -> 5 combos per batch.
  assert.equal(ballCount(robot.sent[0], 56), 10);
  for (let i = 0; i < 10; i++) robot.shot();
  assert.deepEqual(ops(robot), [0x81], 'waits for complete');
  robot.emit({ type: 'status', state: STATE.complete, code: 1 });
  assert.deepEqual(ops(robot), [0x81, 0x81]);
  assert.equal(ballCount(robot.sent[1], 56), 10);
  runner.stop();
});

test('Halo: a 4-ball combo goes 2 combos (8 balls) per batch', () => {
  const robot = new FakeRobot('halo');
  const d = variedDrill('halo', 25);
  d.balls = [d.balls[1], d.balls[1], d.balls[1], d.balls[1]];
  const runner = new Runner(robot);
  runner.start(d, 'drill');
  assert.equal(ballCount(robot.sent[0], 56), 8);
  runner.stop();
});

test('Halo: a single-ball varied drill packs 10 shots per batch', () => {
  const robot = new FakeRobot('halo');
  const d = variedDrill('halo', 25);
  d.balls = [d.balls[1]];
  const runner = new Runner(robot);
  runner.start(d, 'drill');
  assert.equal(ballCount(robot.sent[0], 56), 10);
  runner.stop();
});

test('Halo: a timed varied drill uploads at most 10 balls', () => {
  const robot = new FakeRobot('halo');
  const d = variedDrill('halo', 1);
  d.mode = 'time';
  d.balls[1].reps = 30;
  const runner = new Runner(robot);
  runner.start(d, 'drill');
  assert.equal(ballCount(robot.sent[0], 56), 10);
  runner.stop();
});

test('Halo: a fixed drill with more than 10 balls is sent in batches of 10', () => {
  const robot = new FakeRobot('halo');
  const d = newDrill(1, 2, 'halo');
  d.balls = Array.from({ length: 15 }, () => newBall(1, 0, 'halo'));
  d.groups = 2;
  const runner = new Runner(robot);
  runner.start(d, 'drill');
  assert.equal(ballCount(robot.sent[0], 56), 10);
  robot.emit({ type: 'status', state: STATE.complete, code: 1 });
  assert.equal(ballCount(robot.sent[1], 56), 5);
  runner.stop();
});

test('Halo: a fixed drill of up to 10 balls is still uploaded once with its combo count', () => {
  const robot = new FakeRobot('halo');
  const d = newDrill(1, 2, 'halo');
  d.balls = Array.from({ length: 3 }, () => newBall(1, 0, 'halo'));
  d.groups = 7;
  const runner = new Runner(robot);
  runner.start(d, 'drill');
  assert.equal(ballCount(robot.sent[0], 56), 3);
  assert.deepEqual(robot.sent[0].slice(3, 6), [1, 7, 0], 'groups mode, 7 combos');
  runner.stop();
});

test('0x84 is refused for the Halo and OTA commands for both robots', () => {
  assert.throws(() => assertSendable('halo', [0x84, 1, 0]), /deletes stored drills/);
  assert.doesNotThrow(() => assertSendable('nova', [0x84, 1, 0]));
  for (const m of ['nova', 'halo']) assert.throws(() => assertSendable(m, [0xc2]), /OTA/);
});

test('out of balls (status code 3000) stops the drill instead of sending the next batch', () => {
  const robot = new FakeRobot('halo');
  const runner = new Runner(robot);
  let finished = null;
  runner.addEventListener('finish', e => { finished = e.detail; });
  runner.start(variedDrill('halo', 25), 'drill');
  for (let i = 0; i < 4; i++) robot.shot();
  // Status bytes 00 02 03 00 <level> b8 0b: the robot may also say "complete".
  robot.emit({ type: 'status', state: STATE.complete, code: 3000 });
  assert.deepEqual(ops(robot), [0x81, 0x80], 'stop, no new batch');
  assert.deepEqual(robot.sent.at(-1), [0x80, 1, 0, 1]);
  assert.equal(finished.reason, 'noBalls');
  assert.equal(finished.code, 3000);
  assert.equal(runner.session, null);
});

test('a jammed ball (code 4002) stops a Nova drill too; ordinary codes do not', () => {
  const robot = new FakeRobot('nova');
  const runner = new Runner(robot);
  let reason = null;
  runner.addEventListener('finish', e => { reason = e.detail.reason; });
  runner.start(variedDrill('nova', 25), 'drill');
  robot.emit({ type: 'status', state: STATE.active, code: 1 });
  assert.ok(runner.session, 'code 1 is a normal status');
  robot.emit({ type: 'status', state: STATE.active, code: 4002 });
  assert.equal(reason, 'jammed');
  assert.deepEqual(ops(robot), [0x81, 0x80]);
});

test('a batch event fires for every batch after the first (Halo restart and Nova 0x84 swap)', () => {
  const halo = new FakeRobot('halo');
  const hr = new Runner(halo);
  const haloBatches = [];
  hr.addEventListener('batch', e => haloBatches.push(e.detail));
  hr.start(variedDrill('halo', 25), 'drill');
  assert.equal(haloBatches.length, 0, 'not for the first upload');
  for (let i = 0; i < 10; i++) halo.shot();
  halo.emit({ type: 'status', state: STATE.complete, code: 1 });
  assert.deepEqual(haloBatches, [{ batchNo: 2, seamless: false }]);
  hr.stop();

  const nova = new FakeRobot('nova');
  const nr = new Runner(nova);
  const novaBatches = [];
  nr.addEventListener('batch', e => novaBatches.push(e.detail));
  nr.start(variedDrill('nova', 25), 'drill');
  for (let i = 0; i < 20; i++) nova.shot();
  assert.deepEqual(novaBatches, [{ batchNo: 2, seamless: true }]);
  nr.stop();
});

test('a fixed drill fires no batch events', () => {
  const robot = new FakeRobot('halo');
  const runner = new Runner(robot);
  let n = 0;
  runner.addEventListener('batch', () => n++);
  const d = variedDrill('halo', 3);
  d.balls = [newBall(10, 0, 'halo')];
  runner.start(d, 'drill');
  robot.emit({ type: 'status', state: STATE.complete, code: 1 });
  assert.equal(n, 0);
});

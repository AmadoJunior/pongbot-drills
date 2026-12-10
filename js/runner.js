// Runs a drill on the robot and reports progress.
//
// Fixed drills are uploaded once with the official mode/count/random header
// and the robot loops them. Drills with variation are fed in batches from
// the scheduler, each batch with freshly rolled shots:
// - Nova, seamless (smee's method, see re/evidence/community_smee_nova.md):
//   the drill runs in endless mode and right after the last shot of a batch
//   the next batch replaces the balls with 0x84, so the wheels keep running.
//   0x84 needs the same number of balls each time, so every batch is the same
//   number of whole combos.
// - Otherwise (Halo, which has no live edit): wait for "complete", then
//   start the next batch with a new 0x81.
// Either way a batch holds only whole combos (scheduler.rollSlots squeezes a
// long combo into one batch), so the pause between batches falls between
// two combos, not in the middle of one, and holds as many whole combos as
// fit (Halo: 10 slots, so a 4-ball combo goes 2 at a time = 8 balls).
import { CMD, MODE, STATE, FAULTS, drillPacket, modifyPacket, packBall } from './core/protocol.js';
import { drillHasVariation, nextBatch, buildCycle, maxBalls } from './core/scheduler.js';
import { rollBall } from './core/variation.js';
import { deviceOf } from './core/devices.js';
import * as timing from './core/timing.js';
import { trace } from './trace.js';

// Compact view of one upload entry for the trace: ball number, repetitions
// and the rolled values actually sent.
const entryInfo = e => ({
  ball: e.ballIndex + 1, reps: e.reps,
  ...Object.fromEntries(Object.entries(e.shot ?? {}).filter(([, v]) => typeof v === 'number')),
});
const STATE_NAME = Object.fromEntries(Object.entries(STATE).map(([k, v]) => [v, k]));

export class Runner extends EventTarget {
  constructor(robot) {
    super();
    this.robot = robot;
    this.session = null;
    robot.addEventListener('message', e => this.#onMessage(e.detail));
    robot.addEventListener('connection', e => {
      if (e.detail !== 'ready' && this.session) this.#finish('disconnected');
    });
  }

  get active() {
    return !!this.session;
  }

  /**
   * kind: 'drill' (uses drill.mode/groups/minutes/sequence),
   * 'ballTest' (one ball served 5 times) or 'comboTest' (2 cycles).
   * With `deferred`, nothing is sent until begin() (used for the countdown).
   */
  start(drill, kind = 'drill', ballIndex = 0, { deferred = false } = {}) {
    if (this.robot.model && drill.device && this.robot.model !== drill.device) {
      throw new Error(`This drill is for the ${deviceOf(drill).name}, but a ${deviceOf(this.robot.model).name} is connected.`);
    }
    if (this.session) this.stop();
    let plan = drill;
    if (kind === 'ballTest') {
      plan = { ...drill, balls: [{ ...drill.balls[ballIndex], reps: 5 }], mode: 'groups', groups: 1, sequence: 'sequential' };
    } else if (kind === 'comboTest') {
      plan = { ...drill, mode: 'groups', groups: 2, sequence: 'sequential' };
    }
    const timed = plan.mode === 'time';
    this.session = {
      drill: plan, kind, timed,
      cyclesTotal: timed ? Infinity : plan.groups,
      timeTotalMs: timed ? plan.minutes * 60000 : 0,
      cyclesDone: 0, elapsedMs: 0, resumedAt: Date.now(), paused: false,
      // A fixed drill with more balls than one upload holds (an imported
      // Halo drill can have 20) is fed in batches like a varied one.
      varied: drillHasVariation(plan) || plan.balls.length > maxBalls(plan), entries: [], batchCycles: 0, pending: [],
      shot: null, shotCount: 0, waiting: true, timing: timing.newTiming(), batchNo: 0,
      seamlessCycles: 0, shotsInBatch: 0, batchShots: 0, cycleEnds: [],
    };
    if (this.session.varied && deviceOf(plan).id === 'nova') {
      // Every combo has the same number of entries (shuffling keeps the count).
      const len = buildCycle(plan).length;
      if (len <= maxBalls(plan)) this.session.seamlessCycles = Math.floor(maxBalls(plan) / len);
    }
    const p = plan;
    trace('drill', `start ${kind}: "${p.name ?? ''}"`, {
      device: p.device, robot: this.robot.model, position: p.position, mode: p.mode, groups: p.groups, minutes: p.minutes,
      sequence: p.sequence, balls: p.balls.length, varied: drillHasVariation(p), batched: this.session.varied,
      maxBalls: maxBalls(p), seamlessCycles: this.session.seamlessCycles, deferred,
    });
    trace('drill', 'balls', p.balls);
    this.session.tick = setInterval(() => this.#tick(), 250);
    if (!deferred) this.begin();
    this.#emit();
  }

  begin() {
    const s = this.session;
    if (!s?.waiting) return;
    s.waiting = false;
    trace('drill', 'begin');
    s.resumedAt = Date.now();
    s.timing = timing.newTiming(s.resumedAt);
    if (s.seamlessCycles) this.#sendSeamless();
    else if (s.varied) this.#sendBatch();
    else this.#sendNative();
    this.#emit();
  }

  pause() {
    const s = this.session;
    if (!s || s.paused || s.waiting) return;
    s.elapsedMs += Date.now() - s.resumedAt;
    s.paused = true;
    trace('drill', 'pause');
    timing.onPause(s.timing);
    this.robot.send(CMD.pause);
    this.#emit();
  }

  resume() {
    const s = this.session;
    if (!s || !s.paused) return;
    s.paused = false;
    trace('drill', 'resume');
    s.resumedAt = Date.now();
    this.robot.send(CMD.resume);
    this.#emit();
  }

  stop() {
    if (!this.session) return;
    trace('drill', 'stop pressed');
    if (!this.session.waiting) this.robot.send(CMD.stop);
    this.#finish('stopped');
  }

  elapsed() {
    const s = this.session;
    if (!s || s.waiting) return 0;
    return s.elapsedMs + (s.paused ? 0 : Date.now() - s.resumedAt);
  }

  #sendNative() {
    const d = this.session.drill;
    const balls = d.balls.map(b => packBall(rollBall(b, Math.random, d.device), b.reps, d.device, d.position));
    this.session.entries = d.balls.map((b, i) => ({ ballIndex: i, shot: rollBall(b, Math.random, d.device), reps: b.reps }));
    trace('drill', `upload fixed drill: ${balls.length} balls, ${d.mode === 'time' ? `${d.minutes} min` : `${d.groups} combos`}, ${d.sequence}`,
      this.session.entries.map(entryInfo));
    const packet = d.mode === 'time'
      ? drillPacket(balls, MODE.minutes, d.minutes, d.sequence === 'random')
      : drillPacket(balls, MODE.groups, d.groups, d.sequence === 'random');
    this.robot.send(packet);
  }

  #sendBatch() {
    const s = this.session;
    const left = s.cyclesTotal - s.cyclesDone;
    const batch = nextBatch(s.drill, left, Math.random, s.pending);
    s.entries = batch.entries;
    s.batchCycles = batch.cycles;
    s.pending = batch.rest;
    const d = s.drill;
    const sinceComplete = s.timing.completeAt == null || s.batchNo === 0 ? '' : `, ${Date.now() - s.timing.completeAt} ms after complete`;
    trace('drill', `batch ${s.batchNo + 1} upload: ${batch.entries.length} balls, ${batch.entries.reduce((a, e) => a + e.reps, 0)} shots, `
      + `${batch.cycles} whole combos, ${s.pending.length} entries still pending, ${s.cyclesDone} combos done${sinceComplete}`,
    batch.entries.map(entryInfo));
    this.robot.send(drillPacket(batch.entries.map(e => packBall(e.shot, e.reps, d.device, d.position)), MODE.groups, 1, false));
    const first = s.batchNo++ === 0;
    timing.onBatchSent(s.timing, Date.now(), first);
    if (!first) this.#batchEvent(false);
  }

  // Every batch after the first (the app beeps, so the pause is expected).
  #batchEvent(seamless) {
    this.dispatchEvent(new CustomEvent('batch', { detail: { batchNo: this.session.batchNo, seamless } }));
  }

  // Next batch of whole combos: started with 0x81 (endless) the first time,
  // then swapped in with 0x84. Records where each combo ends, in shots.
  #sendSeamless() {
    const s = this.session;
    const d = s.drill;
    const entries = [];
    s.cycleEnds = [];
    let shots = 0;
    for (let c = 0; c < s.seamlessCycles; c++) {
      for (const e of buildCycle(d)) {
        entries.push(e);
        shots += e.reps;
      }
      s.cycleEnds.push(shots);
    }
    s.entries = entries;
    s.batchShots = shots;
    s.shotsInBatch = 0;
    const balls = entries.map(e => packBall(e.shot, e.reps, d.device, d.position));
    trace('drill', `seamless batch ${s.batchNo + 1} (${s.batchNo === 0 ? '0x81 endless' : '0x84 swap'}): ${entries.length} balls, `
      + `${shots} shots, ${s.seamlessCycles} combos, ${s.cyclesDone} combos done`, entries.map(entryInfo));
    const first = s.batchNo++ === 0;
    this.robot.send(first ? drillPacket(balls, MODE.endless, 0, false) : modifyPacket(balls));
    timing.onBatchSent(s.timing, Date.now(), first);
    if (!first) this.#batchEvent(true);
  }

  #onSeamlessShot() {
    const s = this.session;
    s.shotsInBatch++;
    while (s.cycleEnds.length && s.shotsInBatch >= s.cycleEnds[0]) {
      s.cycleEnds.shift();
      s.cyclesDone++;
    }
    if (!s.timed && s.cyclesDone >= s.cyclesTotal) {
      this.robot.send(CMD.stop);
      return this.#finish('done');
    }
    // The last shot of the batch just fired: swap in the next one before the
    // robot loops back to its first ball.
    if (s.shotsInBatch >= s.batchShots) this.#sendSeamless();
  }

  #onMessage(msg) {
    const s = this.session;
    if (!s) return;
    const gaps = s.timing.gaps.length;
    if (!s.waiting) timing.onMessage(s.timing, msg);
    if (msg.type === 'progress') {
      trace('drill', `shot ${s.shotCount + 1}: ball ${msg.ball}, group ${msg.group}, robot time ${msg.time}s, combos done ${s.cyclesDone}`
        + (s.paused ? ' (while paused)' : s.waiting ? ' (before begin)' : ''));
    } else if (msg.type !== 'heartbeat') {
      trace('drill', `robot ${msg.type}${msg.type === 'status' ? ` ${STATE_NAME[msg.state] ?? msg.state}` : ''}`, msg);
    }
    if (s.timing.gaps.length > gaps) {
      const spacing = timing.summarize(s.timing).spacingMs;
      trace('drill', `batch gap ${s.timing.gaps.at(-1).gapMs} ms between shots (normal spacing ${spacing ?? '?'} ms)`, s.timing.gaps.at(-1));
    }
    const fault = msg.type === 'status' ? FAULTS[msg.code] : null;
    if (fault) {
      // Out of balls or jammed: stop instead of feeding the next batch
      // (the robot would otherwise keep trying), as the official app does.
      trace('drill', `robot fault ${msg.code} (${fault}): stopping`);
      this.robot.send(CMD.stop);
      this.#finish(fault, { code: msg.code });
    } else if (msg.type === 'drillAck' && !msg.ok) {
      this.#finish('rejected');
    } else if (msg.type === 'progress' && s.seamlessCycles) {
      const entry = s.entries[msg.ball - 1];
      if (entry) {
        s.shot = entry;
        s.shotCount++;
      }
      this.#onSeamlessShot();
      this.#emit();
    } else if (msg.type === 'progress') {
      if (!s.varied) s.cyclesDone = Math.max(0, msg.group - 1);
      const entry = s.entries[msg.ball - 1];
      if (entry) {
        s.shot = entry;
        s.shotCount++;
      }
      this.#emit();
    } else if (msg.type === 'status' && msg.state === STATE.complete) {
      if (!s.varied || s.seamlessCycles) return this.#finish('done');
      timing.onComplete(s.timing);
      trace('drill', `batch complete, ${s.timing.lastShotAt == null ? 'no shot yet' : `${Date.now() - s.timing.lastShotAt} ms after the last shot`}`);
      s.cyclesDone += s.batchCycles;
      const timeUp = s.timed && this.elapsed() >= s.timeTotalMs;
      if (!s.pending.length && (timeUp || s.cyclesDone >= s.cyclesTotal)) return this.#finish('done');
      this.#sendBatch();
      this.#emit();
    }
  }

  #tick() {
    const s = this.session;
    if (!s) return;
    if (s.timed && s.varied && !s.paused && !s.waiting && this.elapsed() >= s.timeTotalMs) {
      trace('drill', 'time is up');
      this.robot.send(CMD.stop);
      return this.#finish('done');
    }
    this.dispatchEvent(new CustomEvent('tick'));
  }

  #finish(reason, extra = {}) {
    const s = this.session;
    if (!s) return;
    clearInterval(s.tick);
    this.session = null;
    trace('drill', `finish: ${reason} after ${s.shotCount} shots, ${s.cyclesDone} combos, ${Math.round(this.#elapsedOf(s) / 1000)} s`,
      timing.summarize(s.timing));
    if (s.timing.log.some(m => m.type === 'progress')) {
      timing.saveTimingSession({
        at: new Date().toISOString(), device: s.drill.device, robot: this.robot.name ?? null,
        drill: s.drill.name, kind: s.kind, varied: s.varied, reason,
        summary: timing.summarize(s.timing), gaps: s.timing.gaps, log: s.timing.log,
      });
    }
    this.dispatchEvent(new CustomEvent('finish', { detail: { reason, drill: s.drill, kind: s.kind, ...extra } }));
    this.#emit();
  }

  #elapsedOf(s) {
    return s.waiting ? 0 : s.elapsedMs + (s.paused ? 0 : Date.now() - s.resumedAt);
  }

  #emit() {
    this.dispatchEvent(new CustomEvent('update'));
  }
}

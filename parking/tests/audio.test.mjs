// Tests for the parking sensor sound, driven through a fake AudioContext that
// records every node, start and stop time and gain automation.
// Run: node --test parking/tests/audio.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../sim.js';
import { TONE_DIST, sensorLayout, readSensors, beepPattern } from '../sensors.js';
import { createBeeper } from '../audio.js';

const LAYOUT = sensorLayout(S.normalizeCar(S.DEFAULT_CAR));
const SENSOR = Object.fromEntries(LAYOUT.map((s) => [s.id, s]));
const FRONT_HZ = 1250;
const REAR_HZ = 950;
const BEEP = 0.07;
const EPS = 1e-9;

// ------------------------------------------------------------- the fake

// An AudioParam that keeps its automation events and can tell its value at
// any time, so a test can look at the curve the beeper drew.
class FakeParam {
  constructor(ctx, value) {
    this.ctx = ctx;
    this.base = value;
    this.events = [];
    this.log = [];
  }
  get value() {
    return this.valueAt(this.ctx.currentTime);
  }
  set value(v) {
    this.base = v;
    this.log.push(['value', v]);
  }
  add(e) {
    for (const k of ['v', 't']) if (!Number.isFinite(e[k])) throw new TypeError(`non-finite ${k}`);
    let i = this.events.length;
    while (i > 0 && this.events[i - 1].t > e.t) i--;
    this.events.splice(i, 0, e);
    this.log.push([e.type, e.v, e.t]);
  }
  setValueAtTime(v, t) {
    this.add({ type: 'set', v, t });
  }
  linearRampToValueAtTime(v, t) {
    this.add({ type: 'linear', v, t });
  }
  setTargetAtTime(v, t, tc) {
    this.add({ type: 'target', v, t, tc });
  }
  cancelScheduledValues(t) {
    this.events = this.events.filter((e) => e.t < t);
    this.log.push(['cancel', t]);
  }
  valueAt(T) {
    let v = this.base;
    let tPrev = 0;
    let target = null;
    const settle = (t) => target.v + (target.from - target.v) * Math.exp(-(t - target.t) / target.tc);
    for (const e of this.events) {
      if (e.t > T) {
        if (e.type === 'linear') {
          const from = target ? settle(tPrev) : v;
          return from + ((e.v - from) * (T - tPrev)) / (e.t - tPrev);
        }
        break;
      }
      if (target) {
        v = settle(e.t);
        target = null;
      }
      if (e.type === 'target') target = { v: e.v, t: e.t, tc: e.tc, from: v };
      else v = e.v;
      tPrev = e.t;
    }
    return target ? settle(T) : v;
  }
  // the latest value this parameter is heading for
  get goal() {
    return this.events.length ? this.events[this.events.length - 1].v : this.base;
  }
}

class FakeNode {
  constructor(ctx, kind) {
    this.ctx = ctx;
    this.kind = kind;
    this.outputs = [];
    this.wired = []; // every connection ever made, kept after a disconnect
    this.disconnected = false;
    ctx.nodes.push(this);
  }
  connect(n) {
    this.outputs.push(n);
    this.wired.push(n);
    return n;
  }
  disconnect() {
    this.outputs = [];
    this.disconnected = true;
  }
}

class FakeOscillator extends FakeNode {
  constructor(ctx) {
    super(ctx, 'osc');
    this.type = 'sine';
    this.frequency = new FakeParam(ctx, 440);
    this.startAt = null;
    this.stopAt = null;
    this.stops = 0;
    this.onended = null;
    this.ended = false;
  }
  start(t = 0) {
    if (this.startAt !== null) throw new Error('InvalidStateError: started twice');
    this.startAt = t;
  }
  stop(t = 0) {
    if (this.startAt === null) throw new Error('InvalidStateError: not started');
    this.stopAt = t;
    this.stops++;
  }
}

// A fake AudioContext class. options: panner (has createStereoPanner),
// state (at creation), noEnded (never fires 'ended'), fail (constructor throws).
function fakeAudio(options = {}) {
  const o = { panner: true, state: 'running', noEnded: false, fail: false, ...options };
  const made = [];
  class FakeAudioContext {
    constructor() {
      if (o.fail) throw new Error('NotAllowedError');
      this.currentTime = 0;
      this.state = o.state;
      this.nodes = [];
      this.calls = [];
      this.destination = new FakeNode(this, 'destination');
      made.push(this);
    }
    createGain() {
      const n = new FakeNode(this, 'gain');
      n.gain = new FakeParam(this, 1);
      return n;
    }
    createOscillator() {
      return new FakeOscillator(this);
    }
    resume() {
      this.calls.push('resume');
      if (this.state !== 'closed') this.state = 'running';
      return Promise.resolve();
    }
    suspend() {
      this.calls.push('suspend');
      if (this.state !== 'closed') this.state = 'suspended';
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
    // the audio clock moves only while running, as a real one does
    advance(dt) {
      if (this.state === 'running') this.currentTime += dt;
      if (o.noEnded) return;
      for (const n of this.nodes) {
        if (n.kind !== 'osc' || n.ended || n.stopAt === null || n.stopAt > this.currentTime) continue;
        n.ended = true;
        if (n.onended) n.onended({ target: n });
      }
    }
    // what the tests look at
    get oscillators() {
      return this.nodes.filter((n) => n.kind === 'osc');
    }
    get tone() {
      return this.oscillators[0];
    }
    get toneGain() {
      return this.tone.outputs[0];
    }
    // beeps that sound: every oscillator but the tone, less those called off
    get beeps() {
      return this.oscillators.slice(1).filter((n) => !(n.stopAt !== null && n.stopAt <= n.startAt));
    }
    get master() {
      return this.nodes.find((n) => n.kind === 'gain' && n.outputs.includes(this.destination));
    }
    get panner() {
      return this.nodes.find((n) => n.kind === 'panner');
    }
  }
  if (o.panner) {
    FakeAudioContext.prototype.createStereoPanner = function () {
      const n = new FakeNode(this, 'panner');
      n.pan = new FakeParam(this, 0);
      return n;
    };
  }
  return { Ctx: FakeAudioContext, made, options: o };
}

// ------------------------------------------------------------- helpers

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function near(actual, expected, tol, label) {
  if (!(Math.abs(actual - expected) <= tol)) assert.fail(`${label}: got ${actual}, want ${expected} (tolerance ${tol})`);
}

// A sensor reading like readSensors gives, with the listed distances and
// nothing in range elsewhere.
function reading(dists = {}) {
  const sensors = LAYOUT.map((s) => {
    const dist = s.id in dists ? dists[s.id] : Infinity;
    return { id: s.id, group: s.group, dist, hit: dist < Infinity ? { x: 0, y: 0 } : null, range: s.range, pan: s.pan };
  });
  const nearest = (group) => {
    let best = { dist: Infinity, id: null };
    for (const s of sensors) if (s.group === group && s.dist < best.dist) best = { dist: s.dist, id: s.id };
    return best;
  };
  return { sensors, front: nearest('front'), rear: nearest('rear') };
}

const interval = (id, dist) => beepPattern(dist, SENSOR[id].range).interval;

// A beeper on a fake context, unlocked.
function setup(options) {
  const fake = fakeAudio(options);
  const beeper = createBeeper({ AudioContextClass: fake.Ctx });
  beeper.unlock();
  return { fake, beeper, ctx: fake.made[0] };
}

// Calls update once per frame for the given seconds of audio time (or of
// frames, while the clock stands still); frame() gives each frame's length.
function drive(beeper, ctx, r, gear, seconds, frame = () => 1 / 60) {
  let elapsed = 0;
  while (elapsed < seconds - 1e-12) {
    beeper.update(r, gear);
    const dt = frame();
    ctx.advance(dt);
    elapsed += dt;
  }
}

const onsets = (ctx, from = -Infinity, to = Infinity) =>
  ctx.beeps
    .map((n) => n.startAt)
    .filter((t) => t >= from && t < to)
    .sort((a, b) => a - b);

function spacing(list) {
  const out = [];
  for (let i = 1; i < list.length; i++) out.push(list[i] - list[i - 1]);
  return out;
}

// Largest jump of a parameter between samples step apart over [t0, t1].
function maxStep(param, t0, t1, step = 0.0001) {
  let worst = 0;
  let prev = param.valueAt(t0);
  for (let t = t0 + step; t <= t1; t += step) {
    const v = param.valueAt(t);
    worst = Math.max(worst, Math.abs(v - prev));
    prev = v;
  }
  return worst;
}

// ------------------------------------------------------------- tests

test('nothing is made before unlock, and unlock makes one context', () => {
  const fake = fakeAudio();
  const beeper = createBeeper({ AudioContextClass: fake.Ctx });
  const r = reading({ RCL: 0.5 });
  for (let i = 0; i < 100; i++) beeper.update(r, -1);
  beeper.setVolume(0.8);
  beeper.setEnabled(false);
  beeper.setEnabled(true);
  beeper.suspend();
  beeper.resume();
  beeper.update(reading({ RCL: 0.1 }), -1);
  assert.equal(fake.made.length, 0, 'no context before unlock');
  const st = beeper.state;
  assert.equal(st.supported, true);
  assert.equal(st.unlocked, false);
  assert.equal(st.beeps, 0);
  assert.equal(st.toneOn, false);
  // the state already says what the sensors call for
  assert.equal(st.mode, 'tone');
  assert.equal(st.group, 'rear');
  beeper.unlock();
  beeper.unlock();
  assert.equal(fake.made.length, 1, 'one context, however often unlocked');
  assert.equal(beeper.state.unlocked, true);
  const ctx = fake.made[0];
  // the graph: master into the speakers, panner into master, the tone at zero gain
  near(ctx.master.gain.base, 0.35 * 0.8 * 0.8, EPS, 'master follows volume squared');
  assert.ok(ctx.panner.outputs.includes(ctx.master), 'panner feeds master');
  assert.equal(ctx.oscillators.length, 1, 'only the tone oscillator so far');
  assert.equal(ctx.tone.startAt, 0, 'the tone runs from the start');
  assert.equal(ctx.toneGain.gain.valueAt(0), 0, 'silently');
  assert.ok(ctx.toneGain.outputs.includes(ctx.panner), 'tone goes through the panner');
});

test('without Web Audio every call is a harmless no-op', () => {
  for (const beeper of [createBeeper({ AudioContextClass: null }), createBeeper()]) {
    beeper.unlock();
    beeper.update(reading({ RCL: 0.4 }), -1);
    beeper.setVolume(1);
    beeper.setEnabled(false);
    beeper.suspend();
    beeper.resume();
    beeper.unlock();
    assert.equal(beeper.state.supported, false);
    assert.equal(beeper.state.unlocked, false);
    assert.equal(beeper.state.beeps, 0);
  }
});

test('at a fixed distance the beeps come exactly one interval apart, however the frames arrive', () => {
  const cases = [
    ['RCL', 0.9, -1],
    ['RCR', 0.4, -1],
    ['RL', 0.45, -1],
    ['FCR', 0.75, 1],
    ['FL', 0.5, 1],
  ];
  const r = mulberry32(3);
  const frames = [() => 1 / 60, () => 1 / 120, () => 0.008 + 0.092 * r(), () => 0.1];
  for (const [id, dist, gear] of cases) {
    for (const frame of frames) {
      const { beeper, ctx } = setup();
      const rd = reading({ [id]: dist });
      const want = interval(id, dist);
      let latest = 0;
      // look-ahead: nothing is scheduled much further ahead than about 100 ms
      for (let i = 0; i < 400; i++) {
        beeper.update(rd, gear);
        const last = onsets(ctx).at(-1);
        if (last !== undefined) latest = Math.max(latest, last - ctx.currentTime);
        ctx.advance(frame());
        if (ctx.currentTime > 6) break;
      }
      assert.ok(latest <= 0.15 + EPS, `scheduled ${latest} s ahead`);
      const on = onsets(ctx);
      const label = `${id} at ${dist} m`;
      assert.ok(on.length >= Math.floor((ctx.currentTime - 0.2) / want), `${label}: ${on.length} beeps in ${ctx.currentTime} s`);
      assert.ok(on[0] <= 0.03 + EPS, `${label}: the first beep comes at once (${on[0]})`);
      for (const d of spacing(on)) near(d, want, EPS, `${label} spacing`);
      for (const n of ctx.beeps) {
        assert.equal(n.frequency.base, gear > 0 ? FRONT_HZ : REAR_HZ, `${label} pitch`);
        assert.ok(n.stopAt >= n.startAt + BEEP && n.stopAt <= n.startAt + BEEP + 0.01, `${label} beep length`);
      }
      const st = beeper.state;
      assert.equal(st.mode, 'beep');
      assert.equal(st.sensor, id);
      near(st.interval, want, EPS, `${label} state interval`);
      assert.equal(st.beeps, on.length, `${label} beeps counted`);
    }
  }
});

test('each beep is a short enveloped note: up from silence and back, no steps', () => {
  const { beeper, ctx } = setup();
  drive(beeper, ctx, reading({ RCL: 0.7 }), -1, 2);
  assert.ok(ctx.beeps.length >= 3);
  for (const osc of ctx.beeps) {
    const env = osc.wired[0];
    const g = env.gain;
    const t = osc.startAt;
    assert.deepEqual(env.wired, [ctx.panner], 'beep goes through the panner');
    near(g.valueAt(t), 0, EPS, 'silent at the onset');
    near(g.valueAt(t + 0.0025), 0.5, 1e-6, 'halfway up after 2.5 ms');
    near(g.valueAt(t + 0.035), 1, EPS, 'full in the middle');
    near(g.valueAt(t + BEEP), 0, EPS, 'silent at the end');
    assert.ok(g.valueAt(osc.stopAt) === 0, 'stops only once silent');
    assert.ok(maxStep(g, t - 0.001, t + BEEP + 0.001) <= 0.0201, 'ramps of at least 5 ms');
  }
});

test('a shorter interval takes effect at once; a longer one from the latest beep', () => {
  const r = mulberry32(11);
  let catchUp = 0;
  for (let k = 0; k < 40; k++) {
    const { beeper, ctx } = setup();
    const far = reading({ RCR: 1.2 });
    const close = reading({ RCR: 0.5 });
    const slow = interval('RCR', 1.2);
    const fast = interval('RCR', 0.5);
    drive(beeper, ctx, far, -1, 0.5 + 2 * r());
    const switchAt = ctx.currentTime;
    const last = onsets(ctx).at(-1);
    drive(beeper, ctx, close, -1, 1.5);
    const after = onsets(ctx, last + EPS);
    // no later than the latest beep plus the new interval, unless that time
    // has already passed: then as soon as a note can safely start
    const due = Math.max(last + fast, switchAt + 0.03);
    assert.ok(after[0] <= due + EPS, `next beep ${after[0] - last} s after the last, want <= ${due - last}`);
    near(after[0], due, EPS, 'as soon as the new interval allows');
    if (last + fast > switchAt + 0.03) catchUp++;
    for (const d of spacing([last, ...after]).slice(1)) near(d, fast, EPS, 'then the new spacing');
    // and back out: the next beep follows the latest by the longer interval
    const last2 = onsets(ctx).at(-1);
    drive(beeper, ctx, far, -1, 2);
    const after2 = onsets(ctx, last2 + EPS);
    near(after2[0], last2 + slow, EPS, 'longer interval from the latest beep');
  }
  assert.ok(catchUp >= 5, `the new interval ran from the latest beep in ${catchUp} cases`);
});

test('the tone: on below TONE_DIST, steady while it lasts, ramped off, then beeps again', () => {
  const { beeper, ctx } = setup();
  const g = () => ctx.toneGain.gain;
  drive(beeper, ctx, reading({ RCL: 0.5 }), -1, 1);
  // go on until a beep is scheduled but has not started
  while (!(onsets(ctx).at(-1) > ctx.currentTime + 0.01)) drive(beeper, ctx, reading({ RCL: 0.5 }), -1, 1 / 60);
  const pending = ctx.beeps.at(-1);
  const toneAt = ctx.currentTime;
  drive(beeper, ctx, reading({ RCL: TONE_DIST - 0.05 }), -1, 2);
  let st = beeper.state;
  assert.equal(st.mode, 'tone');
  assert.equal(st.toneOn, true);
  assert.equal(st.interval, 0);
  // no beep starts after the tone came on: the pending one was called off
  assert.ok(pending.stopAt <= pending.startAt, 'pending beep stopped before it started');
  assert.ok(pending.disconnected, 'and released');
  assert.equal(onsets(ctx, toneAt + EPS).length, 0, 'beeps called off');
  // one oscillator for the whole tone, at the rear pitch, never restarted
  assert.equal(ctx.tone.stops, 0);
  assert.equal(ctx.tone.frequency.valueAt(ctx.currentTime), REAR_HZ);
  // up within 25 ms, then steady at its level for as long as it lasts: no gap
  for (let t = toneAt + 0.025; t < ctx.currentTime; t += 0.001) near(g().valueAt(t), 0.8, EPS, `tone level at ${t}`);
  const offAt = ctx.currentTime;
  drive(beeper, ctx, reading({ RCL: 0.4 }), -1, 1);
  st = beeper.state;
  assert.equal(st.mode, 'beep');
  assert.equal(st.toneOn, false);
  near(g().valueAt(offAt + 0.03), 0, EPS, 'off within 30 ms');
  // never a step in the tone's level, on or off (ramps of at least 5 ms)
  assert.ok(maxStep(g(), 0, ctx.currentTime) <= (0.8 / 0.005) * 0.0001 + EPS, 'no click');
  // the beeps pick up one interval after the tone went quiet: no long silence
  const first = onsets(ctx, offAt)[0];
  const fast = interval('RCL', 0.4);
  assert.ok(first >= offAt && first <= offAt + 0.03 + fast, `first beep ${first - offAt} s after the tone`);
  assert.ok(g().valueAt(first) === 0, 'the tone is quiet before the beeps come back');
  for (const d of spacing(onsets(ctx, offAt))) near(d, fast, EPS, 'beep spacing after the tone');
});

test('the tone goes quiet by itself when the updates stop with the page still shown', async () => {
  const { beeper, ctx } = setup();
  const g = () => ctx.toneGain.gain;
  drive(beeper, ctx, reading({ RCL: 0.1 }), -1, 0.5);
  assert.equal(beeper.state.toneOn, true);
  near(g().valueAt(ctx.currentTime + 0.03), 0.8, EPS, 'the tone sounds');
  // frames go on arriving: the tone holds
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    drive(beeper, ctx, reading({ RCL: 0.1 }), -1, 1 / 60);
  }
  assert.equal(beeper.state.toneOn, true, 'held while updates come');
  // no more frames (a frame scrolled out of view), the pedal let go unseen
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(beeper.state.toneOn, false, 'the tone stopped by itself');
  near(g().valueAt(ctx.currentTime + 0.03), 0, EPS, 'ramped off');
  assert.ok(maxStep(g(), 0, ctx.currentTime + 0.05) <= (0.8 / 0.005) * 0.0001 + EPS, 'no click');
  // the frames come back: the tone comes back as the sensors still call for it
  drive(beeper, ctx, reading({ RCL: 0.1 }), -1, 0.1);
  assert.equal(beeper.state.toneOn, true, 'on again');
});

test('the tone flickering on and off frame by frame never clicks and never drifts', () => {
  const { beeper, ctx } = setup();
  const on = reading({ FCL: 0.2 });
  const off = reading({ FCL: 0.35 });
  for (let i = 0; i < 300; i++) {
    beeper.update(i % 2 ? on : off, 1);
    ctx.advance(0.008);
  }
  beeper.update(off, 1);
  ctx.advance(0.1);
  const g = ctx.toneGain.gain;
  assert.ok(maxStep(g, 0, ctx.currentTime) <= (0.8 / 0.005) * 0.0001 + EPS, 'no click');
  near(g.valueAt(ctx.currentTime), 0, EPS, 'quiet once it stays off');
  const pending = g.events.filter((e) => e.t > ctx.currentTime);
  assert.equal(pending.length, 0, 'nothing left queued');
});

test('the gear picks the sensors: front on D, rear on R, silent in neutral', () => {
  const { beeper, ctx } = setup();
  const r = reading({ FCL: 0.5, RR: 0.45 });
  drive(beeper, ctx, r, 1, 1.5);
  let st = beeper.state;
  assert.equal(st.group, 'front');
  assert.equal(st.sensor, 'FCL');
  near(st.interval, interval('FCL', 0.5), EPS, 'front interval');
  const dAt = onsets(ctx);
  assert.ok(dAt.length >= 4);
  for (const n of ctx.beeps) assert.equal(n.frequency.base, FRONT_HZ);
  for (const d of spacing(dAt)) near(d, interval('FCL', 0.5), EPS, 'front spacing');

  const rAt = ctx.currentTime;
  drive(beeper, ctx, r, -1, 1.5);
  st = beeper.state;
  assert.equal(st.group, 'rear');
  assert.equal(st.sensor, 'RR');
  const rear = ctx.beeps.filter((n) => n.startAt > rAt);
  assert.ok(rear.length >= 3);
  for (const n of rear) assert.equal(n.frequency.base, REAR_HZ);
  for (const d of spacing(onsets(ctx, rAt + EPS))) near(d, interval('RR', 0.45), EPS, 'rear spacing');

  const nAt = ctx.currentTime;
  drive(beeper, ctx, r, 0, 1.5);
  st = beeper.state;
  assert.equal(st.group, null);
  assert.equal(st.mode, 'off');
  assert.equal(onsets(ctx, nAt + EPS).length, 0, 'nothing after shifting to neutral');

  // the tone takes the pitch of its end of the car
  drive(beeper, ctx, reading({ FCR: 0.1, RCR: 0.1 }), 1, 0.5);
  assert.equal(ctx.tone.frequency.valueAt(ctx.currentTime), FRONT_HZ);
  drive(beeper, ctx, reading({ FCR: 0.1, RCR: 0.1 }), -1, 0.5);
  assert.equal(ctx.tone.frequency.valueAt(ctx.currentTime), REAR_HZ);
  assert.equal(beeper.state.toneOn, true);
  drive(beeper, ctx, reading({ FCR: 0.1, RCR: 0.1 }), 0, 0.5);
  assert.equal(beeper.state.toneOn, false);
  near(ctx.toneGain.gain.valueAt(ctx.currentTime), 0, EPS, 'tone off in neutral');
});

test('the most urgent sensor of the group sounds, not merely the nearest', () => {
  const { beeper, ctx } = setup();
  // RL is nearer, but at the far end of its short range; RCL is further but
  // well inside its long one, so it calls for the faster beat
  const r = reading({ RL: 0.5, RCL: 0.55 });
  assert.equal(r.rear.id, 'RL');
  assert.ok(interval('RCL', 0.55) < interval('RL', 0.5));
  drive(beeper, ctx, r, -1, 2);
  assert.equal(beeper.state.sensor, 'RCL');
  for (const d of spacing(onsets(ctx))) near(d, interval('RCL', 0.55), EPS, 'spacing');
  // readings without ranges, or with only the nearest of each group, still work
  const bare = { sensors: [{ id: 'RCL', group: 'rear', dist: 0.6, hit: null }] };
  drive(beeper, ctx, bare, -1, 0.2);
  near(beeper.state.interval, interval('RCL', 0.6), EPS, 'range from the layout');
  drive(beeper, ctx, { rear: { dist: 0.7, id: 'RCR' }, front: { dist: Infinity, id: null } }, -1, 0.2);
  near(beeper.state.interval, interval('RCR', 0.7), EPS, 'nearest only');
  assert.equal(beeper.state.sensor, 'RCR');
});

test('disabled or at volume 0: silence; back on: beeps again', () => {
  const { beeper, ctx } = setup();
  const r = reading({ RCL: 0.6 });
  drive(beeper, ctx, r, -1, 1);
  beeper.setEnabled(false);
  const offAt = ctx.currentTime;
  assert.equal(beeper.state.mode, 'off');
  drive(beeper, ctx, r, -1, 2);
  assert.equal(onsets(ctx, offAt + EPS).length, 0, 'no beeps while disabled');
  assert.equal(ctx.master.gain.goal, 0, 'master heads for silence');
  assert.ok(ctx.master.gain.valueAt(offAt + 0.1) < 0.01, 'and gets there quickly');
  assert.equal(beeper.state.mode, 'off');
  assert.equal(beeper.state.enabled, false);

  beeper.setEnabled(true);
  const onAt = ctx.currentTime;
  drive(beeper, ctx, r, -1, 1);
  assert.ok(onsets(ctx, onAt).length >= 2, 'beeps again');
  near(ctx.master.gain.goal, 0.35 * 0.6 * 0.6, EPS, 'master back at the default volume');

  beeper.setVolume(0);
  const zeroAt = ctx.currentTime;
  drive(beeper, ctx, r, -1, 1);
  assert.equal(onsets(ctx, zeroAt + EPS).length, 0, 'no beeps at volume 0');
  assert.equal(beeper.state.mode, 'off');
  assert.equal(ctx.master.gain.goal, 0);

  beeper.setVolume(0.5);
  near(ctx.master.gain.goal, 0.35 * 0.25, EPS, 'master = 0.35 volume squared');
  beeper.setVolume(7);
  assert.equal(beeper.state.volume, 1);
  beeper.setVolume('0.3');
  assert.equal(beeper.state.volume, 0.3);
  beeper.setVolume(NaN);
  beeper.setVolume(undefined);
  assert.equal(beeper.state.volume, 0.3);
  // the master gain glides: no step at any change
  assert.ok(maxStep(ctx.master.gain, 0, ctx.currentTime + 0.2) < 0.02, 'master never jumps');

  // disabling during the tone ramps it off
  beeper.setVolume(0.6);
  drive(beeper, ctx, reading({ RCL: 0.1 }), -1, 0.5);
  assert.equal(beeper.state.toneOn, true);
  const at = ctx.currentTime;
  beeper.setEnabled(false);
  assert.equal(beeper.state.toneOn, false);
  drive(beeper, ctx, reading({ RCL: 0.1 }), -1, 0.5);
  near(ctx.toneGain.gain.valueAt(at + 0.03), 0, EPS, 'tone off');
  assert.ok(maxStep(ctx.toneGain.gain, 0, ctx.currentTime) <= (0.8 / 0.005) * 0.0001 + EPS, 'no click');
});

test('stereo: a left sensor pans left (negative), a right one right', () => {
  const cases = [
    ['RL', -1, -0.8],
    ['RR', -1, 0.8],
    ['RCL', -1, -0.8 * Math.abs(SENSOR.RCL.pan)],
    ['RCR', -1, 0.8 * Math.abs(SENSOR.RCR.pan)],
    ['FL', 1, -0.8],
    ['FR', 1, 0.8],
  ];
  for (const [id, gear, pan] of cases) {
    const { beeper, ctx } = setup();
    drive(beeper, ctx, reading({ [id]: 0.45 }), gear, 0.5);
    near(beeper.state.pan, pan, EPS, `${id} state pan`);
    near(ctx.panner.pan.goal, pan, EPS, `${id} panner`);
    assert.equal(Math.sign(ctx.panner.pan.valueAt(ctx.currentTime)), Math.sign(pan), `${id} side`);
  }
  // without a StereoPannerNode the notes go straight to the master gain
  const { beeper, ctx } = setup({ panner: false });
  drive(beeper, ctx, reading({ RL: 0.45 }), -1, 1);
  assert.ok(ctx.beeps.length >= 1, 'still beeps');
  assert.ok(
    ctx.beeps.every((n) => n.wired[0].wired[0] === ctx.master),
    'into the master gain'
  );
  assert.ok(ctx.toneGain.outputs.includes(ctx.master));
  near(beeper.state.pan, -0.8, EPS, 'state still says where it would be');
});

test('stereo: sensors that tie sound from between them, not from the first', () => {
  // the whole rear bumper against a wall square behind: all four in the tone
  const { beeper, ctx } = setup();
  drive(beeper, ctx, reading({ RL: 0.1, RCL: 0.1, RCR: 0.1, RR: 0.1 }), -1, 0.5);
  assert.equal(beeper.state.mode, 'tone');
  near(beeper.state.pan, 0, 1e-9, 'centred');
  // the left half only: from the left, between its two sensors
  const b2 = setup();
  drive(b2.beeper, b2.ctx, reading({ RL: 0.1, RCL: 0.105 }), -1, 0.5);
  near(b2.beeper.state.pan, (0.8 * (SENSOR.RL.pan + SENSOR.RCL.pan)) / 2, 1e-9, 'between RL and RCL');
  // one clearly nearer than the rest: from that one alone
  const b3 = setup();
  drive(b3.beeper, b3.ctx, reading({ RL: 0.05, RCL: 0.2, RCR: 0.2, RR: 0.2 }), -1, 0.5);
  near(b3.beeper.state.pan, 0.8 * SENSOR.RL.pan, 1e-9, 'the nearest');
});

test('suspend and resume: nothing is scheduled while the page is hidden', async () => {
  const { beeper, ctx } = setup();
  const r = reading({ RCR: 0.8 });
  drive(beeper, ctx, r, -1, 1);
  const before = ctx.beeps.length;
  beeper.suspend();
  assert.deepEqual(ctx.calls, ['suspend']);
  assert.equal(ctx.state, 'suspended');
  assert.equal(beeper.state.running, false);
  for (let i = 0; i < 100; i++) {
    beeper.update(r, -1);
    ctx.advance(1 / 60);
  }
  assert.ok(ctx.beeps.length <= before, 'nothing new while hidden');
  // the tone does not come on while hidden either
  for (let i = 0; i < 10; i++) beeper.update(reading({ RCR: 0.1 }), -1);
  assert.equal(beeper.state.toneOn, false);
  beeper.resume();
  assert.deepEqual(ctx.calls, ['suspend', 'resume']);
  const resumedAt = ctx.currentTime;
  drive(beeper, ctx, r, -1, 1.5);
  const after = onsets(ctx, resumedAt);
  assert.ok(after.length >= 3, 'beeps again after resume');
  for (const d of spacing(after)) near(d, interval('RCR', 0.8), EPS, 'spacing after resume');
  assert.equal(beeper.state.running, true);
});

test('a context that starts suspended (autoplay rules) waits for the gesture that resumes it', () => {
  const fake = fakeAudio({ state: 'suspended' });
  const beeper = createBeeper({ AudioContextClass: fake.Ctx });
  // unlock outside a gesture: the browser keeps the context suspended
  beeper.unlock();
  const ctx = fake.made[0];
  ctx.state = 'suspended';
  const r = reading({ FCL: 0.5 });
  for (let i = 0; i < 60; i++) {
    beeper.update(r, 1);
    ctx.advance(1 / 60);
  }
  assert.equal(ctx.beeps.length, 0, 'nothing while suspended');
  assert.equal(beeper.state.running, false);
  beeper.unlock(); // in a gesture
  assert.equal(ctx.state, 'running');
  assert.equal(fake.made.length, 1, 'the same context');
  drive(beeper, ctx, r, 1, 1);
  assert.ok(ctx.beeps.length >= 2);
});

test('uneven frames, stalls and bursts of frames: no burst of beeps, the rhythm resumes', () => {
  const r = mulberry32(21);
  const { beeper, ctx } = setup();
  const rd = reading({ RCL: 0.35 });
  const want = interval('RCL', 0.35);
  drive(beeper, ctx, rd, -1, 1, () => 0.008 + 0.092 * r());
  // a stall: the audio clock runs on, the page sends no frames
  const stallAt = ctx.currentTime;
  ctx.advance(0.75);
  const resumeAt = ctx.currentTime;
  drive(beeper, ctx, rd, -1, 1, () => 0.008 + 0.092 * r());
  // many updates within one frame change nothing
  for (let i = 0; i < 50; i++) beeper.update(rd, -1);
  const on = onsets(ctx);
  for (const d of spacing(on)) assert.ok(d >= want - EPS, `two beeps ${d} s apart, closer than ${want}`);
  const gap = onsets(ctx, stallAt + 0.15, resumeAt);
  assert.equal(gap.length, 0, 'nothing could be scheduled during the stall');
  const first = onsets(ctx, resumeAt)[0];
  near(first, resumeAt + 0.03, EPS, 'the first beep after a stall comes as soon as it safely can');
  for (const d of spacing(onsets(ctx, resumeAt))) near(d, want, EPS, 'then the rhythm');
});

test('nodes are released: every beep is stopped and disconnected once it has sounded', () => {
  for (const noEnded of [false, true]) {
    const { beeper, ctx } = setup({ noEnded });
    const rng = mulberry32(8);
    for (let k = 0; k < 40; k++) {
      const id = ['RL', 'RCL', 'RCR', 'RR', 'FL', 'FCL', 'FCR', 'FR'][k % 8];
      const gear = id[0] === 'F' ? 1 : -1;
      drive(beeper, ctx, reading({ [id]: 0.15 + 0.5 * rng() }), k % 5 === 4 ? 0 : gear, 0.1 + 0.4 * rng());
    }
    drive(beeper, ctx, reading(), 0, 1);
    const all = ctx.oscillators.slice(1);
    assert.ok(all.length > 20, `${all.length} beeps`);
    for (const osc of all) {
      assert.ok(osc.stopAt !== null, 'stopped');
      assert.ok(osc.disconnected && osc.outputs.length === 0, 'oscillator disconnected');
      const env = osc.wired[0];
      assert.ok(env.disconnected && env.outputs.length === 0, 'its envelope disconnected');
    }
    const live = ctx.nodes.filter((n) => !n.disconnected && n.kind !== 'destination');
    assert.equal(live.length, ctx.panner ? 4 : 3, `only master, panner, tone and its gain stay (${noEnded ? 'no ended events' : 'ended events'})`);
    assert.equal(beeper.state.voices, 0);
  }
});

test('never throws: closed, failing, missing and broken audio, garbage readings', async () => {
  const rejections = [];
  const onRejection = (e) => rejections.push(e);
  process.on('unhandledRejection', onRejection);
  try {
    // a constructor that throws, then works at a later gesture
    const fake = fakeAudio({ fail: true });
    const beeper = createBeeper({ AudioContextClass: fake.Ctx });
    beeper.unlock();
    beeper.update(reading({ RCL: 0.5 }), -1);
    assert.equal(beeper.state.unlocked, false);
    fake.options.fail = false;
    beeper.unlock();
    assert.equal(beeper.state.unlocked, true);

    // closed under us: quiet until the next gesture makes a new one
    const ctx = fake.made[0];
    drive(beeper, ctx, reading({ RCL: 0.5 }), -1, 0.5);
    ctx.state = 'closed';
    beeper.update(reading({ RCL: 0.5 }), -1);
    assert.equal(beeper.state.unlocked, false);
    beeper.unlock();
    assert.equal(fake.made.length, 2, 'a fresh context');
    const ctx2 = fake.made[1];
    drive(beeper, ctx2, reading({ RCL: 0.5 }), -1, 1);
    assert.ok(ctx2.beeps.length >= 2, 'beeps on the fresh context');

    // promises that reject, methods that throw, a clock that is not a number
    const bad = fakeAudio({ state: 'suspended' });
    bad.Ctx.prototype.resume = () => Promise.reject(new Error('NotAllowedError'));
    bad.Ctx.prototype.suspend = () => Promise.reject(new Error('InvalidStateError'));
    const b2 = createBeeper({ AudioContextClass: bad.Ctx });
    b2.unlock();
    b2.suspend();
    b2.resume();
    const c = bad.made[0];
    c.state = 'running';
    c.createOscillator = () => {
      throw new Error('broken');
    };
    b2.update(reading({ RCL: 0.5 }), -1);
    b2.update(reading({ RCL: 0.1 }), -1);
    c.currentTime = NaN;
    b2.update(reading({ RCL: 0.5 }), -1);
    b2.setVolume(0.2);
    b2.setEnabled(false);

    // a context whose node factory fails while building
    const half = fakeAudio();
    half.Ctx.prototype.createGain = () => {
      throw new Error('no gain');
    };
    const b3 = createBeeper({ AudioContextClass: half.Ctx });
    b3.unlock();
    b3.update(reading({ RCL: 0.5 }), -1);
    assert.equal(b3.state.unlocked, false);

    // garbage in
    const { beeper: b4, ctx: c4 } = setup();
    for (const r of [
      null,
      undefined,
      7,
      'x',
      {},
      { sensors: 'x' },
      { sensors: [null, { group: 'rear', dist: 'a' }, { id: 'RCL', group: 'rear', dist: NaN }] },
      { rear: null },
      { rear: { id: 'ZZ', dist: 0.4 } },
    ]) {
      for (const gear of [-1, 0, 1, NaN, 'R', undefined]) b4.update(r, gear);
    }
    c4.advance(1);
    assert.ok(['off', 'beep'].includes(b4.state.mode));
    // a reading from an unknown sensor still beeps, with its group's centre range
    drive(b4, c4, { rear: { id: 'ZZ', dist: 0.6 } }, -1, 0.5);
    near(b4.state.interval, beepPattern(0.6, 1.5).interval, EPS, 'unknown sensor');

    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(rejections, [], 'no unhandled rejections');
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});

test('with the real sensors: reversing to the lane end, the beeps quicken into a tone', () => {
  const car = S.normalizeCar(S.DEFAULT_CAR);
  const world = S.buildWorld(S.START_GARAGE, car);
  const state = S.createState(world);
  const layout = sensorLayout(car);
  const { beeper, ctx } = setup();
  const dt = 1 / 60;
  const intervals = [];
  for (let i = 0; i < 600 && !(state.v === 0 && i > 10); i++) {
    for (let k = 0; k < 2; k++) S.stepSim(state, world, car, { throttle: -0.4, steer: 0 }, dt / 2);
    beeper.update(readSensors(world, car, state, layout), -1);
    if (beeper.state.mode === 'beep') intervals.push(beeper.state.interval);
    ctx.advance(dt);
  }
  // stopped against the end with reverse still selected
  drive(beeper, ctx, readSensors(world, car, state, layout), -1, 0.5);
  assert.equal(beeper.state.mode, 'tone');
  assert.equal(beeper.state.toneOn, true);
  assert.ok(intervals.length > 30, 'beeped on the way');
  for (let i = 1; i < intervals.length; i++) assert.ok(intervals[i] <= intervals[i - 1] + EPS, 'the interval only shortens');
  const on = onsets(ctx);
  const gaps = spacing(on);
  for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i] <= gaps[i - 1] + EPS, `beep gaps only shorten (${gaps[i - 1]} then ${gaps[i]})`);
  assert.ok(gaps[0] > 0.5 && gaps.at(-1) < 0.25, `from ${gaps[0]} to ${gaps.at(-1)} s`);
  assert.ok(intervals.at(-1) < 0.15, `last interval ${intervals.at(-1)} s`);
});

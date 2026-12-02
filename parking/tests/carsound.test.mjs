// Tests for the car sounds: the pure model (engine, brakes, steering) driven
// by a small stand-in for the simulation, and the audio graph on the fake
// AudioContext shared with the parking sensor tests.
// Run: node --test parking/tests/carsound.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../sim.js';
import { carSoundModel, carSoundInit, createCarSounds } from '../carsound.js';
import { createBeeper } from '../audio.js';
import { fakeAudio, maxStep, mulberry32 } from './fake-audio.mjs';

const DEG = Math.PI / 180;
const CAR = S.normalizeCar(S.DEFAULT_CAR);
const BASE = { maxSpeed: S.DEFAULTS.maxSpeed, steerRate: S.DEFAULTS.steerRate, brakeDecel: S.DEFAULTS.brake, accel: S.DEFAULTS.accel, maxSteer: CAR.maxSteer };
const FRAME = 1 / 60;
const STEP = 1 / 120; // the sim's fixed step
const EPS = 1e-9;
const LEVELS = ['load', 'engine', 'reverse', 'hiss', 'squeal', 'pump', 'scrub', 'floorSqueal', 'thump', 'bump'];
const PITCHES = ['rpm', 'reversePitch', 'squealPitch', 'pumpPitch', 'floorPitch'];

function near(actual, expected, tol, label) {
  if (!(Math.abs(actual - expected) <= tol)) assert.fail(`${label}: got ${actual}, want ${expected} (tolerance ${tol})`);
}

const approach = (x, t, d) => (x < t ? Math.min(t, x + d) : Math.max(t, x - d));

// The speed and steering rules of stepSim, without a world: enough to drive
// the model the way the page does, several sim steps per frame.
function driver(opts = {}) {
  const P = { ...BASE, ...opts };
  const car = { v: 0, steer: 0 };
  let model = carSoundInit(opts.seed ?? 1);
  let acc = 0;
  const frames = [];
  const api = {
    car,
    P,
    get model() {
      return model;
    },
    // hold the pedal and the wheel for some seconds; extra goes into the input
    hold(seconds, throttle, steerTarget = car.steer, extra = {}) {
      const out = [];
      for (let t = 0; t < seconds - 1e-9; t += FRAME) {
        acc += FRAME;
        while (acc >= STEP - 1e-12) {
          acc -= STEP;
          car.steer = approach(car.steer, Math.max(-P.maxSteer, Math.min(P.maxSteer, steerTarget)), P.steerRate * STEP);
          const vt = throttle * P.maxSpeed;
          let v = car.v;
          if (v !== 0 && (vt === 0 || vt > 0 !== v > 0)) v = approach(v, 0, P.brakeDecel * STEP);
          else if (Math.abs(vt) < Math.abs(v)) v = approach(v, vt, P.brakeDecel * STEP);
          else v = approach(v, vt, P.accel * STEP);
          car.v = v;
        }
        model = carSoundModel(model, { ...P, v: car.v, steer: car.steer, throttle, steerTarget, active: true, ...extra }, FRAME);
        out.push({ ...model, v: car.v, steer: car.steer });
      }
      frames.push(...out);
      return out;
    },
    // one frame with its own input, the car as it stands
    frame(input, dt = FRAME) {
      model = carSoundModel(model, { ...P, v: car.v, steer: car.steer, throttle: 0, steerTarget: car.steer, active: true, ...input }, dt);
      return model;
    },
    frames,
  };
  return api;
}

const maxOf = (frames, key) => frames.reduce((m, f) => Math.max(m, f[key]), 0);
const sumOf = (frames, key) => frames.reduce((m, f) => m + f[key], 0);

function inRange(m, label) {
  for (const k of LEVELS) {
    assert.ok(Number.isFinite(m[k]), `${label}: ${k} finite (${m[k]})`);
    assert.ok(m[k] >= 0 && m[k] <= 1, `${label}: ${k} in 0..1 (${m[k]})`);
  }
  for (const k of PITCHES) assert.ok(Number.isFinite(m[k]) && m[k] > 0 && m[k] < 20000, `${label}: ${k} a pitch (${m[k]})`);
  for (const [k, v] of Object.entries(m)) if (typeof v === 'number') assert.ok(Number.isFinite(v), `${label}: ${k} finite (${v})`);
}

// ------------------------------------------------------------- the model

test('rpm rises with the speed: idle standing, the top in first gear at maxSpeed, the same backwards', () => {
  const rpms = [];
  for (const share of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
    for (const dir of [1, -1]) {
      const d = driver();
      d.hold(2, dir * share);
      const m = d.model;
      near(Math.abs(d.car.v), share * BASE.maxSpeed, 1e-9, 'steady speed');
      if (dir > 0) rpms.push(m.rpm);
      else near(m.rpm, rpms.at(-1), 1, `reverse at ${share} turns the engine as fast`);
    }
  }
  for (let i = 1; i < rpms.length; i++) assert.ok(rpms[i] > rpms[i - 1] + 100, `rpm ${rpms[i]} above ${rpms[i - 1]}`);
  near(rpms[0], 800, 1, 'idle');
  near(rpms.at(-1), 1800, 5, 'top speed');
  // the top follows the top speed the user sets
  const fast = driver({ maxSpeed: 4 });
  fast.hold(3, 1);
  near(fast.model.rpm, 1800, 5, 'top speed raised');
});

test('the load: high while pulling away, a cruise share at speed, nothing coasting or braking', () => {
  const d = driver();
  d.hold(1, 0);
  assert.equal(d.model.load, 0, 'idle');
  const pull = d.hold(0.35, 1);
  assert.ok(maxOf(pull, 'load') > 0.8, `pulling away: ${maxOf(pull, 'load')}`);
  // a short rpm blip as it pulls away: more than the speed alone asks for
  const blip = pull.some((f) => f.rpm > 800 + 1000 * (Math.abs(f.v) / BASE.maxSpeed) + 120);
  assert.ok(blip, 'rpm blips above the speed while pulling hard from rest');
  d.hold(1.5, 1);
  near(d.model.load, 0.3, 0.02, 'cruising at the top speed');
  assert.ok(d.model.engine > 0.55 && d.model.engine < 0.9, `engine level at cruise ${d.model.engine}`);
  // let go: the load drops at once while the rpm falls with the speed
  const off = d.hold(0.1, 0);
  assert.ok(off[5].load < 0.05, `load ${off[5].load} after 0.1 s off the pedal`);
  assert.ok(off.at(-1).rpm > 1400, 'the rpm follows the speed down, not the pedal');
  const rest = d.hold(1, 0);
  assert.ok(maxOf(rest, 'load') < 0.05);
  // the other pedal brakes: no load until the car has stopped and goes the other way
  const e = driver();
  e.hold(1.5, 1);
  const brake = e.hold(0.4, -1).filter((f) => f.v > 0.05);
  assert.ok(brake.length > 5);
  assert.ok(brake.slice(4).every((f) => f.load < 0.05), 'braking with the other pedal: no load');
  const back = e.hold(0.4, -1);
  assert.ok(back.at(-1).v < 0 && back.at(-1).load > 0.7, 'then pulling away backwards');
});

test('hiss and squeal: silent at a steady speed and standing; the hiss follows the braking', () => {
  const d = driver();
  for (const [s, thr] of [[2, 0], [2, 1], [2, -0.5], [2, 0.3]]) {
    d.hold(s, thr);
    const steady = d.hold(1, thr);
    assert.equal(maxOf(steady, 'hiss'), 0, `no hiss holding ${thr}`);
    assert.equal(maxOf(steady, 'squeal'), 0, `no squeal holding ${thr}`);
  }
  const e = driver();
  e.hold(1.5, 1);
  const stop = e.hold(0.6, 0);
  assert.ok(maxOf(stop, 'hiss') > 0.5, `brake hiss ${maxOf(stop, 'hiss')}`);
  // stronger when braking from faster
  const slow = driver();
  slow.hold(1.5, 0.4);
  assert.ok(maxOf(slow.hold(0.6, 0), 'hiss') < maxOf(stop, 'hiss') * 0.8, 'less hiss from a lower speed');
  assert.equal(e.hold(1, 0).at(-1).hiss, 0, 'gone once standing');
});

test('the brake squeal: only in the last part of a stop, once per stop, capped, its pitch picked per stop', () => {
  const pitches = new Set();
  const d = driver({ seed: 3 });
  for (let k = 0; k < 6; k++) {
    d.hold(1.5, k % 2 ? -1 : 1);
    const stop = d.hold(1, 0);
    const on = stop.filter((f) => f.squeal > 0.01);
    assert.ok(on.length > 0, `stop ${k} squeals`);
    const first = stop.find((f) => f.squeal > 0.01);
    assert.ok(Math.abs(first.v) < 0.4 + EPS, `starts below 0.4 m/s (${first.v})`);
    // on for no more than ~0.4 s, and only once
    const i0 = stop.indexOf(first);
    const i1 = stop.findLastIndex((f) => f.squeal > 0.01);
    assert.ok((i1 - i0 + 1) * FRAME <= 0.45, `squeal lasts ${(i1 - i0 + 1) * FRAME} s`);
    assert.equal(on.length, i1 - i0 + 1, 'one burst');
    pitches.add(Math.round(first.squealPitch));
    assert.ok(first.squealPitch >= 2500 && first.squealPitch <= 3200, `pitch ${first.squealPitch}`);
  }
  assert.ok(pitches.size >= 4, `pitches vary by stop: ${[...pitches]}`);
  // a long, gentle stop: still capped
  const g = driver({ brakeDecel: 0.4 });
  g.hold(2, 1);
  const long = g.hold(4, 0);
  const n = long.filter((f) => f.squeal > 0.01).length;
  assert.ok(n > 0 && n * FRAME <= 0.45, `capped on a slow stop: ${n * FRAME} s`);
  // braking from speed to a lower speed without stopping, above 0.4 m/s: none
  const h = driver();
  h.hold(1.5, 1);
  assert.equal(maxOf(h.hold(1, 0.5), 'squeal'), 0, 'slowing from 1.5 to 0.75 m/s');
  // a creeping stop (never above 0.3 m/s): none
  const c = driver();
  c.hold(0.1, 1);
  assert.ok(c.car.v < 0.3);
  assert.equal(maxOf(c.hold(1, 0), 'squeal'), 0, 'creeping stop');
});

test('the brake squeal is faint after a tap of the pedal, full after a stop from the top speed', () => {
  // the same seed: the same squeal drawn for the first stop of each
  const full = driver({ seed: 5 });
  full.hold(1.5, 1);
  const loud = maxOf(full.hold(1, 0), 'squeal');
  const tap = driver({ seed: 5 });
  tap.hold(0.15, 1);
  assert.ok(tap.car.v > 0.3 && tap.car.v < 0.4, `a tap of ${tap.car.v} m/s`);
  const faint = maxOf(tap.hold(1, 0), 'squeal');
  assert.ok(faint > 0.05, `a tap still squeals a little: ${faint}`);
  assert.ok(faint < 0.6 * loud, `the tap's squeal ${faint} well below the full stop's ${loud}`);
});

test('one settle thump per stop from 0.3 m/s or more, none for creeping stops', () => {
  const d = driver();
  let thumps = 0;
  // peaks of 1.5, 1.5, 0.225, 0.25 and 0.45 m/s
  for (const [pedal, seconds] of [[1, 1.5], [-1, 1.5], [0.15, 2], [1, 0.1], [-0.3, 2]]) {
    d.hold(seconds, pedal);
    const peak = Math.abs(d.car.v);
    const stop = d.hold(1, 0);
    const n = stop.filter((f) => f.thump > 0).length;
    assert.equal(n, peak >= 0.3 ? 1 : 0, `stop from ${peak.toFixed(2)} m/s: ${n} thumps`);
    if (n) {
      const f = stop.find((x) => x.thump > 0);
      assert.equal(f.v, 0, 'as the car comes to rest');
      assert.ok(f.thump >= 0.35 && f.thump <= 1);
    }
    thumps += n;
  }
  assert.equal(thumps, 3);
  // straight from forward into reverse: the stop on the way through counts
  const r = driver();
  r.hold(1.5, 1);
  const through = r.hold(1.5, -1);
  assert.equal(through.filter((f) => f.thump > 0).length, 1, 'through rest into reverse');
});

test('a bump plays its one-shot by speed, and the stop it makes does not thump or squeal', () => {
  const d = driver();
  d.hold(1.5, 1);
  // the wall stops the car within the step
  const v = d.car.v;
  d.car.v = 0;
  const m = d.frame({ throttle: 1, bump: true, bumpSpeed: v });
  near(m.bump, 1, 1e-9, 'full speed bump');
  assert.equal(m.thump, 0);
  const after = d.hold(1, 0);
  assert.equal(maxOf(after, 'thump') + maxOf(after, 'squeal') + maxOf(after, 'bump'), 0, 'nothing more');
  // a soft touch is quieter, never silent
  const e = driver();
  e.hold(0.1, -1);
  e.car.v = 0;
  const soft = e.frame({ throttle: -1, bump: true, bumpSpeed: 0.05 });
  assert.ok(soft.bump > 0.25 && soft.bump < 0.4, `soft bump ${soft.bump}`);
  // even in a frame that brings no time
  const f = driver();
  assert.ok(f.frame({ bump: true, bumpSpeed: 1 }, 0).bump > 0);
});

test('pump and scrub: nothing while the wheel stands, more the faster it turns, scrub most standing', () => {
  const d = driver();
  d.hold(1, 0, 10 * DEG);
  const still = d.hold(1, 0, 10 * DEG);
  assert.equal(maxOf(still, 'pump') + maxOf(still, 'scrub'), 0, 'standing, wheel still');
  const straight = driver();
  straight.hold(2, 1, 0);
  const cruise = straight.hold(1, 1, 0);
  assert.equal(maxOf(cruise, 'pump') + maxOf(cruise, 'scrub'), 0, 'driving straight');
  // turning the wheel at a share of its full rate, standing
  const at = (share, pedal = 0) => {
    // the sim turns the wheel slower; the model knows the full rate
    const e = driver({ steerRate: BASE.steerRate * share });
    e.hold(2, pedal, 0);
    const turn = e.hold(0.4, pedal, CAR.maxSteer, { steerRate: BASE.steerRate });
    return turn.at(-1);
  };
  const quarter = at(0.25);
  const half = at(0.5);
  const full = at(1);
  assert.ok(quarter.pump > 0.1 && half.pump > quarter.pump && full.pump > half.pump, `pump ${quarter.pump} < ${half.pump} < ${full.pump}`);
  assert.ok(quarter.scrub > 0.1 && half.scrub > quarter.scrub && full.scrub > half.scrub, `scrub ${quarter.scrub} < ${half.scrub} < ${full.scrub}`);
  near(full.scrub, 1, 0.05, 'full rate standing');
  // the same turn at the top speed scrubs ~0.35 as much
  const moving = at(1, 1);
  near(moving.scrub / full.scrub, 0.35, 0.05, 'scrub moving over standing');
  assert.ok(moving.pump < full.pump, 'dry steering loads the pump most');
  near(full.pumpPitch, 420, 5, 'pump pitch at the full rate');
  assert.ok(quarter.pumpPitch < half.pumpPitch && half.pumpPitch < full.pumpPitch, 'pitch rises with the rate');
  // the wheel turned back to centre: both stop
  const e = driver();
  e.hold(1, 0, 20 * DEG);
  const back = e.hold(2, 0, 20 * DEG);
  assert.equal(back.at(-1).pump + back.at(-1).scrub, 0);
});

test('against the full lock the pump note rises, then eases off', () => {
  const d = driver();
  const turn = d.hold(CAR.maxSteer / BASE.steerRate - 0.05, 0, CAR.maxSteer);
  const turning = turn.at(-1);
  assert.ok(Math.abs(d.car.steer) < CAR.maxSteer);
  const lock = d.hold(0.3, 0, CAR.maxSteer);
  near(d.car.steer, CAR.maxSteer, EPS, 'at the lock');
  const top = Math.max(...lock.map((f) => f.pumpPitch));
  assert.ok(top > turning.pumpPitch * 1.3, `relief pitch ${top} over ${turning.pumpPitch}`);
  assert.ok(lock.at(-1).pump > 0.3, 'still heard against the lock');
  const later = d.hold(2, 0, CAR.maxSteer);
  assert.ok(later.at(-1).pump < 0.02, `eases off: ${later.at(-1).pump}`);
  // the wheel let go at the lock (the target stays there): no new relief note
  const e = driver();
  e.hold(2, 0, -CAR.maxSteer);
  const rest = e.hold(2, 0, e.car.steer);
  assert.ok(rest.at(-1).pump < 0.02);
  // put at the lock (an undo) rather than turned there: none
  const f = driver();
  f.car.steer = CAR.maxSteer;
  f.frame({ jumped: true, steerTarget: CAR.maxSteer });
  const put = f.hold(1, 0, CAR.maxSteer);
  assert.equal(maxOf(put, 'pump'), 0, 'no relief note for a wheel put on the lock');
});

test('the floor squeak needs both the lock and speed', () => {
  const case_ = (lockShare, pedal) => {
    const d = driver();
    d.hold(2, 0, lockShare * CAR.maxSteer);
    d.hold(2, pedal, lockShare * CAR.maxSteer);
    return d.hold(1, pedal, lockShare * CAR.maxSteer).at(-1).floorSqueal;
  };
  assert.equal(case_(1, 0), 0, 'at the lock, standing');
  assert.equal(case_(0, 1), 0, 'straight, at speed');
  assert.equal(case_(0.6, 1), 0, '60% lock, at speed');
  const full = case_(1, 1);
  const most = case_(0.9, 1);
  const slow = case_(1, 0.3);
  assert.ok(full > 0.9, `full lock at the top speed: ${full}`);
  assert.ok(most > 0.2 && most < full, `90% lock: ${most}`);
  assert.ok(slow > 0.1 && slow < full * 0.5, `full lock, slow: ${slow}`);
});

test('the reverse gear whines only going backwards, higher the faster', () => {
  const d = driver();
  assert.equal(maxOf(d.hold(2, 1), 'reverse'), 0, 'forward');
  assert.equal(maxOf(d.hold(1, 0), 'reverse'), 0, 'standing');
  const slow = d.hold(2, -0.3).at(-1);
  const fast = d.hold(2, -1).at(-1);
  assert.ok(slow.reverse > 0.2 && fast.reverse > slow.reverse, `whine ${slow.reverse} < ${fast.reverse}`);
  near(fast.reversePitch, 1300, 1, 'top pitch');
  assert.ok(slow.reversePitch > 500 && slow.reversePitch < fast.reversePitch);
  const stopped = d.hold(1, 0).at(-1);
  assert.equal(stopped.reverse, 0, 'gone once stopped');
});

test('at the end of a run the engine idles down and fades out, and comes back for the next', () => {
  const d = driver();
  d.hold(1.5, 1);
  const end = [];
  for (let i = 0; i < 180; i++) end.push(d.frame({ throttle: 1, done: true, active: false, v: d.car.v }));
  assert.equal(maxOf(end, 'thump') + maxOf(end, 'hiss') + maxOf(end, 'squeal'), 0, 'no stop sounds at the finish');
  assert.ok(end[4].load < 0.05, 'off the load at once');
  assert.ok(end[20].rpm < 1300, 'idles down');
  assert.ok(end[30].engine > 0.4, 'still running at first');
  assert.equal(end.at(-1).engine, 0, 'faded out after ~2 s');
  assert.ok(end.findIndex((m) => m.engine === 0) * FRAME > 1.8, 'over about 1.5 s after a short idle');
  d.car.v = 0;
  const back = d.hold(1, 0);
  near(back.at(-1).engine, 0.55, 0.01, 'running again in the new run');
  // while the sim is not stepping (not active), it only idles
  const e = driver();
  e.hold(1, 0);
  const idle = [];
  for (let i = 0; i < 60; i++) idle.push(e.frame({ active: false, steer: (i * DEG) / 2 }));
  assert.equal(maxOf(idle, 'pump') + maxOf(idle, 'scrub') + maxOf(idle, 'hiss'), 0);
  near(idle.at(-1).engine, 0.55, 0.01, 'idling');
});

test('a car put somewhere (restart, undo) makes no stop or steering sounds', () => {
  const d = driver();
  d.hold(1.5, 1, 0);
  d.car.v = 0;
  d.car.steer = 25 * DEG;
  const frames = [d.frame({})];
  frames.push(...d.hold(1, 0, 25 * DEG));
  for (const k of ['thump', 'hiss', 'squeal', 'pump', 'scrub']) assert.ok(maxOf(frames, k) < 0.05, `${k}: ${maxOf(frames, k)}`);
  // and with the page saying so, even for a small jump
  const e = driver();
  e.hold(0.25, 1);
  e.car.v = 0;
  const said = [e.frame({ jumped: true }), ...e.hold(0.5, 0)];
  assert.equal(maxOf(said, 'thump'), 0);
  // a fast watch pace or time scale: the page tells the pace, the sounds stay
  const f = driver({ steerRate: BASE.steerRate * 4, accel: BASE.accel * 4, brakeDecel: BASE.brakeDecel * 4 });
  const pace = { pace: 4, steerRate: BASE.steerRate, accel: BASE.accel, brakeDecel: BASE.brakeDecel };
  f.hold(1, 1, 0, pace);
  const stop = f.hold(0.5, 0, 0, pace);
  assert.equal(stop.filter((m) => m.thump > 0).length, 1, 'stops still thump at 4x');
  const steer = f.hold(0.3, 0, CAR.maxSteer, pace);
  assert.ok(maxOf(steer, 'scrub') > 0.5, 'and steering still scrubs');
});

test('a stop the sim ends within a frame (the autopilot at the end of a move) settles and squeals as any, at any frame rate', () => {
  // The sim stops the car where a move's travel ends: the last few tenths of
  // a m/s go within one step. The page says the car was not put anywhere.
  for (const hz of [30, 60, 90, 144]) {
    for (const pace of [1, 2]) {
      const h = 1 / hz;
      const label = `${hz} Hz, pace ${pace}`;
      const input = (v, throttle) => ({ ...BASE, v, steer: 0, throttle, steerTarget: 0, active: true, pace, jumped: false });
      let m = carSoundModel(carSoundInit(1), { ...input(0, 0), jumped: true }, h);
      let v = 0;
      for (let t = 0; t < 2; t += h) {
        v = Math.min(BASE.maxSpeed, v + BASE.accel * h * pace);
        m = carSoundModel(m, input(v, 1), h);
      }
      const stop = [];
      let drop = 0;
      while (v > 0) {
        const next = v - BASE.brakeDecel * h * pace;
        drop = next < 0.3 ? v : v - next;
        v = next < 0.3 ? 0 : next;
        m = carSoundModel(m, input(v, 0.2), h);
        stop.push({ ...m, v });
      }
      for (let t = 0; t < 0.6; t += h) {
        m = carSoundModel(m, input(0, 0), h);
        stop.push({ ...m, v: 0 });
      }
      assert.ok(drop >= 0.3, `${label}: the last frame drops ${drop} m/s`);
      const thumps = stop.filter((f) => f.thump > 0);
      assert.equal(thumps.length, 1, `${label}: ${thumps.length} thumps`);
      assert.equal(thumps[0].v, 0, `${label}: at rest`);
      // the squeal, where a frame saw the car below its speed (at 1x, always)
      if (pace > 1 && !stop.some((f) => f.v > 0 && f.v < 0.4)) continue;
      const on = stop.filter((f) => f.squealOn).length * h;
      assert.ok(on >= 0.13 && on <= 0.4, `${label}: the squeal held ${on.toFixed(3)} s`);
    }
  }
});

test('every output stays finite and in range for garbage input', () => {
  const r = mulberry32(99);
  const junk = [NaN, Infinity, -Infinity, 1e308, -1e308, 0, -0, undefined, null, 'x', {}, [], true, 1e-300, -5, 5, 0.5];
  const pick = () => (r() < 0.6 ? junk[Math.floor(r() * junk.length)] : (r() - 0.5) * 10 ** Math.floor(r() * 8));
  let m = carSoundInit(5);
  for (let i = 0; i < 20000; i++) {
    const input = {};
    for (const k of ['v', 'throttle', 'steer', 'steerTarget', 'maxSteer', 'maxSpeed', 'steerRate', 'brakeDecel', 'accel', 'bumpSpeed', 'pace', 'duck']) if (r() < 0.8) input[k] = pick();
    for (const k of ['active', 'done', 'bump', 'jumped']) if (r() < 0.3) input[k] = r() < 0.5 ? pick() : r() < 0.5;
    const dt = pick();
    m = carSoundModel(i % 997 === 0 ? (r() < 0.5 ? null : { rpm: NaN, seed: 'x', load: Infinity }) : m, r() < 0.02 ? pick() : input, dt);
    inRange(m, `frame ${i}`);
  }
  // huge and garbage dt is clamped: one frame of a minute is one frame of 0.1 s
  const a = carSoundModel(carSoundInit(1), { ...BASE, v: 0, throttle: 1 }, 1e9);
  const b = carSoundModel(carSoundInit(1), { ...BASE, v: 0, throttle: 1 }, 0.1);
  assert.deepEqual(a, b);
  const c = carSoundModel(b, { ...BASE, v: 1, throttle: 1 }, NaN);
  assert.equal(c.t, b.t, 'NaN dt: no time passes');
  assert.equal(c.rpm, b.rpm);
});

test('the model is deterministic for a seed', () => {
  const run = (seed) => {
    const d = driver({ seed });
    for (let k = 0; k < 8; k++) {
      d.hold(1.2, k % 2 ? -1 : 1, k % 3 ? CAR.maxSteer : -CAR.maxSteer);
      d.hold(0.8, 0);
    }
    return d.frames;
  };
  assert.deepEqual(run(7), run(7));
  const p7 = run(7).map((f) => f.squealPitch);
  const p8 = run(8).map((f) => f.squealPitch);
  assert.notDeepEqual(p7, p8, 'another seed, other squeals');
});

// ------------------------------------------------------------- the sound

// A car-sound player on a fake context the test controls.
function setup(options = {}) {
  const fake = fakeAudio(options);
  const holder = { ctx: null };
  const car = createCarSounds({ getContext: () => holder.ctx });
  const ctx = new fake.Ctx();
  return { fake, car, holder, ctx, open: () => (holder.ctx = ctx) };
}

// Calls update once per frame for some seconds of audio time, with now in ms.
function play(car, ctx, seconds, input, clock) {
  for (let t = 0; t < seconds - 1e-9; t += FRAME) {
    clock.ms += FRAME * 1000;
    car.update(typeof input === 'function' ? input(clock.ms / 1000) : input, clock.ms);
    ctx.advance(FRAME);
  }
}

const sources = (ctx) => ctx.nodes.filter((n) => n.source);
const masterOf = (ctx) => ctx.nodes.find((n) => n.kind === 'gain' && n.outputs.includes(ctx.destination));

// A drive for the graph: pull away, stop, steer, back up, with bumps.
function scripted(P = BASE) {
  const sim = driver(P);
  return (k) => {
    const phase = Math.floor(k / 90) % 8;
    const pedal = [1, 0, -1, 0, 1, 0, 0, -0.4][phase];
    const steer = [0, 0, CAR.maxSteer, CAR.maxSteer, -CAR.maxSteer, 0, CAR.maxSteer, 0][phase];
    sim.hold(FRAME, pedal, steer);
    return { ...P, v: sim.car.v, steer: sim.car.steer, throttle: pedal, steerTarget: steer, active: true, duck: phase === 7 ? 1 : 0 };
  };
}

test('nothing is made before there is a context; the model already runs', () => {
  const { car, ctx, open, fake } = setup();
  const clock = { ms: 0 };
  const next = scripted();
  for (let k = 0; k < 200; k++) {
    car.update(next(k), (clock.ms += 1000 * FRAME));
    if (k % 50 === 0) car.event('bump', 1);
  }
  car.setVolume(0.8);
  car.setEnabled(false);
  car.setEnabled(true);
  car.suspend();
  car.resume();
  assert.equal(ctx.nodes.length, 1, 'only the fake destination exists');
  assert.equal(fake.made.length, 1, 'and no other context was made');
  const st = car.state;
  assert.equal(st.nodes, 0);
  assert.equal(st.running, false);
  assert.ok(st.rpm > 800 && st.load > 0, `the model runs: ${st.rpm} rpm, load ${st.load}`);
  assert.ok(st.thumps + st.bumps > 0, 'and counts its one-shots');
  open();
  car.update(next(200), (clock.ms += 1000 * FRAME));
  assert.ok(car.state.nodes > 20, `graph built: ${car.state.nodes} nodes`);
  assert.equal(masterOf(ctx).gain.base, 0, 'the master starts silent and glides up');
  assert.ok(sources(ctx).every((s) => s.startAt !== null && s.stopAt === null), 'the voices run all along');
});

test('without a context every call is a harmless no-op', () => {
  for (const car of [createCarSounds(), createCarSounds({ getContext: () => null }), createCarSounds({ getContext: 5 })]) {
    car.update({ ...BASE, v: 1, throttle: 1 });
    car.event('bump', 1);
    car.event('nonsense');
    car.setVolume(1);
    car.setEnabled(false);
    car.suspend();
    car.resume();
    car.update();
    assert.equal(car.state.nodes, 0);
    assert.equal(car.state.running, false);
  }
});

test('the graph moves to a new context and lets the old one go', () => {
  const fake = fakeAudio();
  const a = new fake.Ctx();
  const b = new fake.Ctx();
  let current = a;
  const car = createCarSounds({ getContext: () => current });
  const clock = { ms: 0 };
  play(car, a, 1, { ...BASE, v: 0.5, throttle: 1 }, clock);
  const built = car.state.nodes;
  assert.ok(a.live.length >= built - 1, 'built on the first');
  current = b;
  play(car, b, 1, { ...BASE, v: 0.5, throttle: 1 }, clock);
  assert.equal(a.live.length, 0, 'every node of the old context disconnected');
  assert.ok(sources(a).every((s) => s.stopAt !== null), 'and every voice stopped');
  assert.equal(car.state.nodes, built, 'the same graph on the new one');
  assert.ok(b.live.length >= built - 1);
  // the context closes under it: dropped, then nothing until a new one comes
  b.state = 'closed';
  play(car, b, 0.5, { ...BASE }, clock);
  assert.equal(car.state.nodes, 0);
  assert.equal(b.live.length, 0);
  const c = new fake.Ctx();
  current = c;
  play(car, c, 0.2, { ...BASE }, clock);
  assert.equal(car.state.nodes, built, 'rebuilt on the next one');
});

test('the beeper lends its context: one context for the page', () => {
  const fake = fakeAudio();
  const beeper = createBeeper({ AudioContextClass: fake.Ctx });
  assert.equal(beeper.context, null, 'none before the first gesture');
  const car = createCarSounds({ getContext: () => beeper.context });
  car.update({ ...BASE }, 0);
  assert.equal(car.state.nodes, 0);
  beeper.unlock();
  const ctx = fake.made[0];
  assert.equal(beeper.context, ctx);
  car.update({ ...BASE }, 16);
  assert.equal(fake.made.length, 1, 'still one context');
  assert.ok(car.state.nodes > 20);
  const carMaster = ctx.nodes.filter((n) => n.kind === 'gain' && n.outputs.includes(ctx.destination));
  assert.equal(carMaster.length, 2, "its own master next to the beeper's, both into the speakers");
  ctx.close();
  assert.equal(beeper.context, null, 'a closed context is no context');
  car.update({ ...BASE }, 32);
  assert.equal(car.state.nodes, 0);
});

test('master: volume squared, ramped to zero when disabled, ducked under the tone', () => {
  const { car, ctx, open } = setup();
  open();
  const clock = { ms: 0 };
  car.setVolume(0.8);
  play(car, ctx, 0.5, { ...BASE }, clock);
  const m = masterOf(ctx).gain;
  near(m.goal, 0.22 * 0.64, EPS, 'volume squared');
  near(m.valueAt(ctx.currentTime), 0.22 * 0.64, 1e-4, 'reached');
  car.setVolume(0.5);
  near(m.goal, 0.22 * 0.25, EPS, 'follows the volume at once');
  play(car, ctx, 0.3, { ...BASE, duck: 1 }, clock);
  near(m.goal, 0.22 * 0.25 * 0.6, EPS, 'ducked by 40% under the tone');
  play(car, ctx, 0.3, { ...BASE, duck: 0.5 }, clock);
  near(m.goal, 0.22 * 0.25 * 0.8, EPS, 'part ducked');
  play(car, ctx, 0.3, { ...BASE, duck: 'loud' }, clock);
  near(m.goal, 0.22 * 0.25, EPS, 'junk duck is none');
  const offAt = ctx.currentTime;
  car.setEnabled(false);
  assert.equal(car.state.master, 0);
  play(car, ctx, 0.3, { ...BASE, v: 1, throttle: 1 }, clock);
  assert.equal(m.goal, 0, 'disabled: silent');
  assert.ok(m.valueAt(offAt + 0.2) < 1e-4, 'within 0.2 s');
  assert.ok(maxStep(m, 0, ctx.currentTime) < 0.003, 'never a step');
  car.setEnabled(true);
  play(car, ctx, 0.3, { ...BASE }, clock);
  const again = masterOf(ctx).gain;
  near(again.goal, 0.22 * 0.25, EPS, 'on again');
  assert.ok(maxStep(again, 0, ctx.currentTime) < 0.003, 'up from silence, never a step');
});

test('turned off or to volume 0, the graph goes once its master has faded, and comes back when turned on', () => {
  const { car, ctx, open } = setup();
  open();
  const made = { buffers: 0 };
  const createBuffer = ctx.createBuffer.bind(ctx);
  ctx.createBuffer = (...a) => (made.buffers++, createBuffer(...a));
  const clock = { ms: 0 };
  car.setVolume(1);
  const drive = scripted();
  const next = (i) => ({ ...drive(i), duck: 0 });
  let k = 0;
  play(car, ctx, 1, () => next(k++), clock);
  const base = car.state.nodes;
  assert.ok(base > 20 && made.buffers === 2, `${base} nodes, ${made.buffers} noise buffers`);
  for (const turnOff of [() => car.setEnabled(false), () => car.setVolume(0)]) {
    const m = masterOf(ctx).gain;
    const offAt = ctx.currentTime;
    turnOff();
    assert.equal(car.state.master, 0);
    // kept while the master glides to silence, then let go
    let goneAt = null;
    for (let i = 0; i < 30 && goneAt === null; i++) {
      play(car, ctx, FRAME, () => next(k++), clock);
      if (car.state.nodes === 0) goneAt = ctx.currentTime;
    }
    assert.ok(goneAt !== null, 'the graph was kept while off');
    assert.ok(goneAt - offAt >= 0.2 - EPS && goneAt - offAt < 0.25, `let go ${(goneAt - offAt).toFixed(3)} s after`);
    assert.ok(m.valueAt(goneAt - FRAME) < 1e-3, `the master at ${m.valueAt(goneAt - FRAME)} when it went`);
    assert.ok(maxStep(m, offAt, goneAt) < 0.003, 'faded, never a step');
    assert.equal(ctx.live.length, 0, 'every node disconnected');
    assert.ok(sources(ctx).every((s) => s.stopAt !== null), 'every voice stopped');
    // nothing is made or run while off; the model still runs
    const count = ctx.nodes.length;
    car.event('bump', 1);
    play(car, ctx, 2, () => next(k++), clock);
    assert.equal(ctx.nodes.length, count, 'nothing made while off');
    assert.equal(car.state.nodes, 0);
    assert.ok(car.state.rpm > 0 && car.state.running === false);
    // on again: built at once, from silence, on the same noise
    car.setEnabled(true);
    car.setVolume(0.5);
    assert.equal(car.state.nodes, base, 'built again');
    const again = masterOf(ctx).gain;
    assert.notEqual(again, m);
    assert.equal(again.base, 0, 'the master starts silent');
    const onAt = ctx.currentTime;
    play(car, ctx, 0.3, () => next(k++), clock);
    near(again.valueAt(ctx.currentTime), 0.22 * 0.25, 1e-3, 'and glides up');
    assert.ok(maxStep(again, onAt, ctx.currentTime) < 0.003, 'never a step');
    assert.equal(made.buffers, 2, 'the noise is made once');
    car.setVolume(1);
    play(car, ctx, 0.3, () => next(k++), clock);
  }
  // off and on again within the fade: the graph stays, and only the master moves
  const m = masterOf(ctx).gain;
  const count = ctx.nodes.length;
  car.setEnabled(false);
  play(car, ctx, 0.1, () => next(k++), clock);
  car.setEnabled(true);
  play(car, ctx, 0.5, () => next(k++), clock);
  assert.equal(masterOf(ctx).gain, m, 'the same graph');
  assert.ok(ctx.nodes.slice(count).every((n) => !n.wired.includes(ctx.destination) && (!n.source || n.stopAt !== null)), 'nothing new but one-shots');
  near(m.goal, 0.22, EPS, 'back up');
  // turned off while the context rests: kept until it has run long enough to fade
  ctx.suspend();
  car.setEnabled(false);
  play(car, ctx, 1, () => next(k++), clock);
  assert.ok(car.state.nodes >= base && masterOf(ctx).gain === m, 'kept while the context rests');
  ctx.resume();
  play(car, ctx, 0.3, () => next(k++), clock);
  assert.equal(car.state.nodes, 0, 'let go once it ran');
  assert.ok(maxStep(m, 0, ctx.currentTime) < 0.003, 'never a step');
});

test('every level glides: no steps in any continuous voice over a whole drive', () => {
  const { car, ctx, open } = setup();
  open();
  const clock = { ms: 0 };
  car.setVolume(1);
  const next = scripted();
  let k = 0;
  play(car, ctx, 12, () => next(k++), clock);
  const gains = ctx.nodes.filter((n) => n.kind === 'gain' && n.gain.events.length > 0 && !n.wired.some((w) => w === ctx.destination));
  assert.ok(gains.length > 8);
  for (const g of gains) {
    if (g.gain.log.some((e) => e[0] === 'linear')) continue; // a one-shot's envelope, below
    assert.ok(g.gain.events.every((e) => e.type === 'target' && e.tc >= 0.004), 'glides only');
    assert.ok(maxStep(g.gain, 0, ctx.currentTime, 0.0005) < 0.05, 'no step');
  }
  // the frequencies glide too
  for (const o of ctx.nodes.filter((n) => n.kind === 'osc' && n.stopAt === null)) assert.ok(o.frequency.events.every((e) => e.type === 'target'));
});

test('one-shots rise from silence and fall back to it, start ahead of the clock, and are released', () => {
  for (const noEnded of [false, true]) {
    const { car, ctx, open } = setup({ noEnded });
    open();
    const clock = { ms: 0 };
    const d = driver();
    const feed = (pedal, seconds, extra = {}) => {
      for (const f of d.hold(seconds, pedal)) {
        clock.ms += FRAME * 1000;
        car.update({ ...BASE, v: f.v, steer: f.steer, throttle: pedal, steerTarget: f.steer, active: true, ...extra }, clock.ms);
        ctx.advance(FRAME);
      }
    };
    feed(0, 0.5);
    const base = car.state.nodes;
    const before = ctx.nodes.length;
    feed(1, 1.5);
    feed(0, 1);
    assert.equal(car.state.thumps, 1, 'one thump');
    d.car.v = 0;
    car.event('bump', 1.2);
    feed(0, 1);
    assert.equal(car.state.bumps, 1, 'one bump');
    const shots = ctx.nodes.slice(before);
    assert.ok(shots.length >= 8, `${shots.length} one-shot nodes`);
    for (const env of shots.filter((n) => n.kind === 'gain')) {
      const g = env.gain;
      const t0 = g.events[0].t;
      const t1 = g.events.at(-1).t;
      assert.equal(g.valueAt(t0), 0, 'from silence');
      assert.equal(g.valueAt(t1), 0, 'back to silence');
      assert.ok(g.valueAt(t0 + 0.004) > 0);
      // the attacks are 1-4 ms: steps of a tenth of a millisecond stay small
      const peak = Math.max(...g.events.map((e) => e.v));
      assert.ok(maxStep(g, t0 - 0.001, t1 + 0.001, 0.0001) <= peak * 0.11, 'no step');
    }
    for (const s of shots.filter((n) => n.source)) {
      assert.ok(s.startAt > 0, 'scheduled');
      assert.ok(s.stopAt > s.startAt && s.stopAt - s.startAt < 0.4, 'short');
      assert.ok(s.disconnected, 'released');
    }
    assert.ok(shots.every((n) => n.disconnected), 'every one-shot node released');
    assert.equal(car.state.nodes, base, 'back to the base graph');
    assert.equal(car.state.voices, 0);
  }
});

test('ten minutes of driving: the node count stays flat', () => {
  for (const noEnded of [false, true]) {
    const { car, ctx, open } = setup({ noEnded });
    open();
    const clock = { ms: 0 };
    const next = scripted();
    let k = 0;
    let base = 0;
    let most = 0;
    const r = mulberry32(4);
    for (let i = 0; i < 60 * 60 * 10; i++) {
      const input = next(k++);
      if (r() < 0.004) car.event('bump', r() * 1.5);
      clock.ms += FRAME * 1000;
      car.update(input, clock.ms);
      ctx.advance(FRAME);
      if (i === 60) base = car.state.nodes;
      most = Math.max(most, car.state.nodes);
    }
    const st = car.state;
    assert.ok(st.thumps > 50 && st.bumps > 100, `${st.thumps} thumps, ${st.bumps} bumps`);
    assert.ok(most <= base + 20, `at most ${most} nodes of ${base}`);
    ctx.advance(1);
    car.update(next(k++), (clock.ms += 1000));
    ctx.advance(1);
    car.update(next(k++), (clock.ms += 1000));
    assert.equal(car.state.nodes, base, 'all one-shots released');
    assert.equal(ctx.live.length, base, 'and disconnected in the context');
  }
});

test('a suspended context (no gesture yet, or the page hidden) is left alone', () => {
  const { car, ctx, open } = setup({ state: 'suspended' });
  open();
  const clock = { ms: 0 };
  const next = scripted();
  let k = 0;
  play(car, ctx, 3, () => next(k++), clock);
  car.event('bump', 1);
  play(car, ctx, 0.1, () => next(k++), clock);
  assert.ok(car.state.nodes > 20, 'built');
  assert.equal(car.state.running, false);
  const automated = ctx.nodes.filter((n) => n.gain && n.gain.events.length > 0);
  assert.equal(automated.length, 0, 'nothing scheduled on a stopped clock');
  assert.equal(ctx.nodes.filter((n) => n.source && n.startAt > 0).length, 0, 'no one-shots piled up');
  ctx.resume();
  play(car, ctx, 0.2, () => next(k++), clock);
  assert.equal(car.state.running, true);
  assert.ok(masterOf(ctx).gain.goal > 0, 'levels applied once it runs');
  // hidden: the master glides to silence, back when shown
  car.suspend();
  assert.equal(masterOf(ctx).gain.goal, 0);
  assert.equal(car.state.running, false);
  ctx.suspend();
  play(car, ctx, 0.5, () => next(k++), clock);
  car.resume();
  ctx.resume();
  play(car, ctx, 0.2, () => next(k++), clock);
  assert.ok(masterOf(ctx).gain.goal > 0, 'back');
});

test('hidden and shown: the car starts again silent and fades in, never from where the fade on hiding stopped', () => {
  const { car, ctx, open } = setup();
  open();
  const clock = { ms: 0 };
  car.setVolume(1);
  play(car, ctx, 0.5, { ...BASE }, clock);
  const m = masterOf(ctx).gain;
  near(m.valueAt(ctx.currentTime), 0.22, 1e-3, 'playing');
  // the context rests before the fade on hiding has played
  car.suspend();
  ctx.suspend();
  const at = ctx.currentTime;
  assert.ok(m.valueAt(at) > 0.2, 'the fade had not played');
  // shown: the car first, then the context runs again
  car.resume();
  assert.equal(m.valueAt(at), 0, 'silent where the context goes on');
  ctx.resume();
  play(car, ctx, 0.3, { ...BASE }, clock);
  near(m.valueAt(ctx.currentTime), 0.22, 1e-3, 'faded in');
  assert.ok(maxStep(m, at, ctx.currentTime) < 0.003, 'from silence, never a step');
  // shown again before the context rested: on from where the fade is
  const t0 = ctx.currentTime;
  car.suspend();
  ctx.advance(0.05);
  const logged = m.log.length;
  car.resume();
  play(car, ctx, 0.3, { ...BASE }, clock);
  assert.ok(!m.log.slice(logged).some((e) => e[0] === 'cancel' || e[0] === 'set'), 'nothing pinned while it runs');
  assert.ok(m.valueAt(t0 + 0.05) > 0.03 && m.valueAt(t0 + 0.05) < 0.1, 'the fade played');
  near(m.valueAt(ctx.currentTime), 0.22, 1e-3, 'back up');
  assert.ok(maxStep(m, t0, ctx.currentTime) < 0.003, 'never a step');
});

test('never throws: failing contexts, broken nodes, garbage calls', async () => {
  const rejections = [];
  const onRejection = (e) => rejections.push(e);
  process.on('unhandledRejection', onRejection);
  try {
    const throwing = createCarSounds({
      getContext: () => {
        throw new Error('no');
      },
    });
    throwing.update({ ...BASE, v: 1 });
    assert.equal(throwing.state.nodes, 0);
    // a context whose nodes cannot be made: given up on, no half graph left
    const fake = fakeAudio();
    const ctx = new fake.Ctx();
    let calls = 0;
    ctx.createBiquadFilter = () => {
      if (++calls > 3) throw new Error('NotSupportedError');
      return fake.Ctx.prototype.createBiquadFilter.call(ctx);
    };
    const car = createCarSounds({ getContext: () => ctx });
    for (let i = 0; i < 10; i++) car.update({ ...BASE, v: 1, throttle: 1 }, i * 16);
    assert.equal(car.state.nodes, 0);
    assert.equal(ctx.live.length, 0, 'the half-built graph let go');
    assert.equal(calls, 4, 'tried once');
    // automation that throws mid-drive
    const { car: c2, ctx: x2, open } = setup();
    open();
    const clock = { ms: 0 };
    play(c2, x2, 0.2, { ...BASE }, clock);
    for (const n of x2.nodes) if (n.gain) n.gain.setTargetAtTime = () => { throw new Error('broken'); };
    play(c2, x2, 0.5, { ...BASE, v: 1, throttle: 1 }, clock);
    c2.event('bump', 1);
    play(c2, x2, 0.1, { ...BASE }, clock);
    c2.setVolume(0.3);
    c2.setEnabled(false);
    c2.suspend();
    c2.resume();
    for (const junk of [undefined, null, 5, 'x', [], { v: NaN, throttle: Infinity }]) c2.update(junk, NaN);
    c2.event();
    c2.event('bump', NaN);
    c2.event('bump', -Infinity);
    c2.setVolume('loud');
    c2.setVolume(NaN);
    assert.equal(c2.state.volume, 0.3);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(rejections, []);
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});

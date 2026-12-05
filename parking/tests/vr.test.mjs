// Tests for VR mode's session and controls: the seat anchor, what the
// controllers mean (vr-input.js), and the session from the press on the
// button to the way out (vr.js), against a small stand-in headset written
// here. No browser and no headset: what the headset shows is tested in
// acceptance.mjs, against tests/fake-xr.js.
// Run: node --test parking/tests/vr.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../sim.js';
import * as F from '../fpv-math.js';
import * as I from '../vr-input.js';
import * as V from '../vr-math.js';
import { createVr } from '../vr.js';

const { DEG } = S;
const CAR = S.normalizeCar(S.CAR_PRESETS[1]); // the compact
const EYE = F.eyeLocal(CAR, 'left');

function near(actual, expected, tol, label) {
  if (!(Math.abs(actual - expected) <= tol)) assert.fail(`${label}: got ${actual}, want ${expected} (tolerance ${tol})`);
}

// ------------------------------------------------------------ small maths
// Column-major 4 x 4 matrices in plain arrays (doubles).

const mul = (a, b) => {
  const m = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) m[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return m;
};
const apply = (m, p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
// the inverse of a turn and a move
const invRigid = (a) => {
  const m = new Array(16).fill(0);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] = a[r * 4 + c];
  for (let r = 0; r < 3; r++) m[12 + r] = -(m[r] * a[12] + m[4 + r] * a[13] + m[8 + r] * a[14]);
  m[15] = 1;
  return m;
};
// a head turned by yaw to the left (about +y), then looking up by pitch
const quat = (yaw = 0, pitch = 0) => {
  const cy = Math.cos(yaw / 2);
  const sy = Math.sin(yaw / 2);
  const cp = Math.cos(pitch / 2);
  const sp = Math.sin(pitch / 2);
  return { x: cy * sp, y: sy * cp, z: -sy * sp, w: cy * cp };
};
const matFrom = (p, q) => {
  const { x, y, z, w } = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
    p[0], p[1], p[2], 1,
  ];
};
const point = (p) => ({ x: p[0], y: p[1], z: p[2], w: 1 });

// ---------------------------------------------------------------- the seat

test('heading: the turn of the head over the floor, left positive, whatever its pitch', () => {
  near(I.heading(quat(0, 0)), 0, 1e-12, 'looking along -z');
  near(I.heading(quat(90 * DEG, 0)), 90 * DEG, 1e-12, 'turned left looks along -x');
  near(I.heading(quat(-45 * DEG, 0)), -45 * DEG, 1e-12, 'turned right');
  for (const yaw of [-170, -60, 20, 130]) {
    for (const pitch of [-60, -30, 0, 25, 70]) near(I.heading(quat(yaw * DEG, pitch * DEG)), yaw * DEG, 1e-9, `yaw ${yaw} pitch ${pitch}`);
  }
  // a tilt of the head to the side does not turn it
  const roll = { x: 0, y: 0, z: Math.sin(15 * DEG), w: Math.cos(15 * DEG) };
  near(I.heading(roll), 0, 1e-12, 'rolled 30 degrees');
});

test('heading: a head looking nearly straight up or down keeps the heading before', () => {
  near(I.heading(quat(40 * DEG, 88 * DEG), 0.3), 0.3, 0, 'looking up');
  near(I.heading(quat(40 * DEG, -89 * DEG), -1), -1, 0, 'looking down');
  near(I.heading(quat(40 * DEG, 80 * DEG), 0.3), 40 * DEG, 1e-9, 'at 80 degrees it still has one');
  assert.equal(I.heading({ x: NaN, y: 0, z: 0, w: 1 }, 0.7), 0.7, 'a broken orientation changes nothing');
});

test('anchorOf: the head where it is, all three axes, and its heading only', () => {
  const a = I.anchorOf({ x: 0.4, y: 1.65, z: -2 }, quat(-100 * DEG, -30 * DEG));
  assert.deepEqual(a.h0, [0.4, 1.65, -2]);
  near(a.psi0, -100 * DEG, 1e-9, 'heading');
  near(I.anchorOf({ x: 0, y: 0, z: 0 }, quat(10 * DEG, 89 * DEG), 0.5).psi0, 0.5, 0, 'pitched too far: the heading before');
});

test('refToCar: the spec\'s numbers', () => {
  // pose (1, 2, 30 degrees), compact car, left seat, anchor (0.1, 1.2, -0.3) at 20 degrees
  const pose = { x: 1, y: 2, th: 30 * DEG };
  const h0 = [0.1, 1.2, -0.3];
  const psi0 = 20 * DEG;
  const m = I.refToCar(new Array(16), h0, psi0, EYE);
  const world = [3.8977, 4.1291, 1.1555];
  const xr = [-0.584, 1.2, -2.1794];
  const inCar = apply(m, xr);
  // 2 m ahead of the driver's eye
  near(inCar[0], EYE.x + 2, 2e-4, 'ahead');
  near(inCar[1], EYE.y, 2e-4, 'not to the side');
  near(inCar[2], EYE.z, 2e-4, 'at eye height');
  const Mcar = F.modelMatrix(pose.x, pose.y, 0, pose.th);
  const back = apply(Mcar, inCar);
  for (let i = 0; i < 3; i++) near(back[i], world[i], 2e-4, `world ${'xyz'[i]}`);
  // which is (0, 0, -2) from the anchored head
  const head = matFrom(h0, quat(psi0, 0));
  const fromHead = apply(invRigid(head), xr);
  near(fromHead[0], 0, 2e-4, 'head x');
  near(fromHead[1], 0, 2e-4, 'head y');
  near(fromHead[2], -2, 2e-4, 'head z');
  // and with the head where it was anchored, the whole chain is the flat view's matrix with no pitch
  const chain = mul(invRigid(head), mul(invRigid(m), invRigid(Array.from(Mcar))));
  const flat = F.viewMatrix(F.eyePose(CAR, pose, 'left'), pose.th, 0);
  for (let i = 0; i < 16; i++) near(chain[i], flat[i], 1e-6, `view matrix [${i}]`);
});

test('the whole chain, from the head that takes the seat to the renderer\'s view matrix: the spec\'s numbers', () => {
  // The seat as vr-input.js anchors it from a head pose, then the matrices
  // as fpv.js builds them with vr-math.js: pose (1, 2, 30 degrees), compact
  // car, left seat, the head at (0.1, 1.2, -0.3) turned 20 degrees left,
  // and looking down as well, which must not tip the world.
  const pose = { x: 1, y: 2, th: 30 * DEG };
  const h0 = [0.1, 1.2, -0.3];
  const psi0 = 20 * DEG;
  const seat = I.createSeat();
  assert.equal(seat.head(point(h0), quat(psi0, -25 * DEG), false, 1000), true);
  assert.equal(seat.state, 'provisional');
  assert.equal(seat.take(), true);
  near(seat.psi0, psi0, 1e-12, 'the anchor\'s heading');
  const refToCar = seat.toCar(new Float32Array(16), EYE);
  // vr-math's own matrix for the same anchor agrees with it
  const own = V.refToCar(V.mat4(), h0, psi0, EYE);
  for (let i = 0; i < 16; i++) near(refToCar[i], own[i], 1e-6, `refToCar [${i}]`);
  // the renderer: car matrix, then eye -> world for an eye at the anchor looking level, then its inverse
  const carMatrix = V.modelInto(V.mat4(), pose.x, pose.y, 0, pose.th);
  const eyeToRef = Float32Array.from(matFrom(h0, quat(psi0, 0)));
  const eyeToWorld = V.eyeToWorld(V.mat4(), carMatrix, refToCar, eyeToRef);
  const view = V.mat4();
  assert.ok(V.invertInto(view, eyeToWorld), 'the chain can be inverted');
  // the spec's point: 2 m ahead of the driver's eye
  const world = [3.8977, 4.1291, 1.1555];
  const seen = apply(view, world);
  near(seen[0], 0, 2e-4, 'eye x');
  near(seen[1], 0, 2e-4, 'eye y');
  near(seen[2], -2, 2e-4, 'eye z');
  // where that is in the headset's space
  const inRef = apply(V.xrFromWorld(V.mat4(), pose, h0, psi0, EYE), world);
  const xr = [-0.584, 1.2, -2.1794];
  for (let i = 0; i < 3; i++) near(inRef[i], xr[i], 2e-4, `reference space ${'xyz'[i]}`);
  // the eye is the flat view's, and so is the whole matrix (the flat view's with no pitch)
  const flatEye = F.eyePose(CAR, pose, 'left');
  near(eyeToWorld[12], flatEye.x, 1e-6, 'the eye in the world, x');
  near(eyeToWorld[13], flatEye.y, 1e-6, 'y');
  near(eyeToWorld[14], flatEye.z, 1e-6, 'z');
  const flat = F.viewMatrix(flatEye, pose.th, 0);
  for (let i = 0; i < 16; i++) near(view[i], flat[i], 1e-6, `view matrix [${i}]`);
});

test('refToCar: the anchored head sits at the eye and looks along the car, for both seats and any anchor', () => {
  for (const seat of ['left', 'right']) {
    const e = F.eyeLocal(CAR, seat);
    for (const [h0, psi0] of [[[0, 0, 0], 0], [[1.5, 1.7, -3], 115 * DEG], [[-2, 0.9, 0.4], -70 * DEG]]) {
      const m = I.refToCar(new Float32Array(16), h0, psi0, e);
      const at = apply(m, h0);
      near(at[0], e.x, 1e-5, `${seat} eye x`);
      near(at[1], e.y, 1e-5, `${seat} eye y`);
      near(at[2], e.z, 1e-5, `${seat} eye z`);
      const head = matFrom(h0, quat(psi0, 0));
      const ahead = apply(m, apply(head, [0, 0, -1]));
      near(ahead[0], e.x + 1, 1e-5, 'the head\'s -z is the car\'s +x');
      const left = apply(m, apply(head, [-1, 0, 0]));
      near(left[1], e.y + 1, 1e-5, 'its -x is the car\'s +y');
      const up = apply(m, apply(head, [0, 1, 0]));
      near(up[2], e.z + 1, 1e-5, 'its +y is the car\'s +z');
      assert.equal(m[15], 1);
    }
  }
});

test('headYaw: how far the head is turned in the car, for the pan of the beeps', () => {
  near(I.headYaw(quat(20 * DEG, 0), 20 * DEG), 0, 1e-12, 'as anchored');
  near(I.headYaw(quat(110 * DEG, -10 * DEG), 20 * DEG), 90 * DEG, 1e-9, 'looking left out of the window');
  near(I.headYaw(quat(-170 * DEG, 0), 170 * DEG), 20 * DEG, 1e-9, 'across the wrap');
  near(Math.cos(I.headYaw(quat(200 * DEG, 0), 20 * DEG)), -1, 1e-9, 'looking back: the pan is turned over');
});

test('createSeat: the first pose gives a provisional anchor, take() the real one', () => {
  const seat = I.createSeat();
  assert.equal(seat.state, 'none');
  assert.equal(seat.take(), false, 'no pose yet, no seat');
  assert.equal(seat.head(null, null, false, 0), false);
  assert.equal(seat.head(point([0, NaN, 0]), quat(0, 0), false, 0), false, 'a broken position is no pose');
  assert.equal(seat.state, 'none');
  // standing, turned away
  assert.equal(seat.head(point([0.3, 1.7, 0.2]), quat(150 * DEG, -20 * DEG), false, 14), true);
  assert.equal(seat.state, 'provisional');
  assert.deepEqual(seat.h0, [0.3, 1.7, 0.2]);
  near(seat.psi0, 150 * DEG, 1e-9, 'provisional heading');
  // the head moves on: the anchor does not follow it
  seat.head(point([0.1, 1.2, -0.3]), quat(20 * DEG, 0), false, 28);
  assert.deepEqual(seat.h0, [0.3, 1.7, 0.2]);
  near(seat.yaw, -130 * DEG, 1e-9, 'the head\'s yaw from the anchor');
  assert.equal(seat.take(), true);
  assert.equal(seat.state, 'taken');
  assert.deepEqual(seat.h0, [0.1, 1.2, -0.3]);
  near(seat.psi0, 20 * DEG, 1e-9, 'seat heading');
  assert.equal(seat.yaw, 0);
  assert.equal(seat.count, 2);
  // recentred: the next pose anchors provisionally again
  seat.loosen();
  seat.head(point([0, 0, 0]), quat(0, 0), false, 42);
  assert.equal(seat.state, 'provisional');
  assert.deepEqual(seat.h0, [0, 0, 0]);
  const m = seat.toCar(new Array(16), EYE);
  assert.deepEqual(apply(m, [0, 0, 0]), [EYE.x, EYE.y, EYE.z]);
});

test('createSeat: a guessed position never anchors, unless two seconds pass without a tracked one', () => {
  const seat = I.createSeat();
  const p = point([0, 1.5, 0]);
  assert.equal(seat.head(p, quat(0, 0), true, 1000), false);
  assert.equal(seat.state, 'none', 'no provisional anchor from a guess');
  assert.equal(seat.head(p, quat(0, 0), true, 2990), false);
  assert.equal(seat.take(), false);
  assert.equal(seat.head(p, quat(0, 0), true, 3000), true, 'two seconds on, it is all there is');
  assert.equal(seat.state, 'provisional');
  // a tracked pose, then a guess again: the two seconds count from the tracked one
  assert.equal(seat.head(p, quat(0, 0), false, 3100), true);
  assert.equal(seat.head(point([5, 5, 5]), quat(1, 0), true, 3200), false);
  assert.equal(seat.take(), false, 'the seat is not taken at a guessed place');
  assert.equal(seat.head(point([5, 5, 5]), quat(1, 0), true, 5099), false);
  assert.equal(seat.head(point([5, 5, 5]), quat(1, 0), true, 5100), true);
  // a new session starts the count again
  seat.reset();
  assert.equal(seat.state, 'none');
  assert.equal(seat.head(p, quat(0, 0), true, 9000), false);
});

// ------------------------------------------------------------ controllers

const button = (value = 0) => ({ pressed: value > 0.25, touched: value > 0, value });
const gamepad = (n = 6) => ({ mapping: 'xr-standard', buttons: Array.from({ length: n }, () => button()), axes: [0, 0, 0, 0] });

test('which input sources are controllers: by hand and layout, never by their place in the list', () => {
  const left = { handedness: 'left', gamepad: gamepad() };
  const right = { handedness: 'right', gamepad: gamepad() };
  const gaze = { handedness: 'none', gamepad: gamepad() };
  const pinch = { handedness: 'right', gamepad: gamepad(1) }; // a tracked hand: a pinch and nothing else
  const odd = { handedness: 'left', gamepad: { ...gamepad(), mapping: '' } };
  const bare = { handedness: 'left', gamepad: null };
  assert.equal(I.isController(left), true);
  assert.equal(I.isController({ handedness: 'right', gamepad: gamepad(4) }), true, 'four buttons are enough');
  for (const s of [gaze, pinch, odd, bare, null, undefined, {}]) assert.equal(I.isController(s), false);
  let got = I.pickControllers([right, left]);
  assert.equal(got.left, left);
  assert.equal(got.right, right);
  got = I.pickControllers([gaze, pinch, odd, bare, right]);
  assert.equal(got.left, null, 'neither the odd one nor the bare one is a left controller');
  assert.equal(got.right, right, 'the pinching hand comes first in the list and is passed over');
  got = I.pickControllers([]);
  assert.deepEqual(got, { left: null, right: null });
  assert.deepEqual(I.pickControllers(null), { left: null, right: null });
  // the same holder is filled again
  const out = { left: left, right: right };
  assert.equal(I.pickControllers([left], out), out);
  assert.equal(out.right, null);
});

test('readPad: the xr-standard places, and what is missing reads as released', () => {
  const g = gamepad();
  g.buttons[0] = button(0.8);
  g.buttons[1] = button(0.4);
  g.buttons[3] = button(1);
  g.buttons[4] = button(1);
  g.axes = [0, 0, -0.6, 0.3];
  const pad = I.readPad(g);
  assert.equal(pad.trigger, 0.8);
  assert.equal(pad.squeeze, 0.4);
  assert.equal(pad.click, true);
  assert.equal(pad.ax, true);
  assert.equal(pad.by, false);
  assert.equal(pad.x, -0.6);
  assert.equal(pad.y, 0.3);
  // four buttons, short axes, holes in them
  const small = { mapping: 'xr-standard', buttons: [button(0), button(0), button(0), button(0)], axes: [0, 0] };
  const p2 = I.readPad(small, pad);
  assert.equal(p2, pad, 'the same pad is filled again');
  assert.deepEqual([p2.trigger, p2.squeeze, p2.click, p2.ax, p2.by, p2.x, p2.y], [0, 0, false, false, false, 0, 0]);
  const holes = gamepad();
  holes.axes = [0, 0, undefined, NaN];
  assert.deepEqual([I.readPad(holes).x, I.readPad(holes).y], [0, 0]);
  // a trigger that only says pressed counts as pulled
  const digital = gamepad();
  digital.buttons[0] = { pressed: true, touched: true, value: 0 };
  assert.equal(I.readPad(digital).trigger, 1);
  assert.deepEqual(I.readPad(null).trigger, 0);
});

test('triggerThrottle: a dead zone, then a square', () => {
  assert.equal(I.triggerThrottle(0), 0);
  assert.equal(I.triggerThrottle(0.11), 0, 'a resting finger');
  assert.equal(I.triggerThrottle(0.12), 0);
  near(I.triggerThrottle(0.5), ((0.5 - 0.12) / 0.88) ** 2, 1e-12, 'half a pull');
  assert.ok(I.triggerThrottle(0.5) < 0.2, 'half a pull is a crawl');
  near(I.triggerThrottle(1), 1, 1e-12, 'a full pull');
  assert.equal(I.triggerThrottle(1.4), 1);
  assert.equal(I.triggerThrottle(NaN), 0);
  let last = 0;
  for (let t = 0.12; t <= 1; t += 0.01) {
    const v = I.triggerThrottle(t);
    assert.ok(v >= last, 'never falls as the trigger is pulled');
    last = v;
  }
});

test('stickSteer: a dead zone, then in proportion, left positive', () => {
  assert.equal(I.stickSteer(0), 0);
  assert.equal(I.stickSteer(0.2), 0);
  assert.equal(I.stickSteer(-0.2), 0);
  near(I.stickSteer(-0.6), 0.5, 1e-12, 'the stick to the left steers left');
  near(I.stickSteer(0.6), -0.5, 1e-12, 'to the right');
  near(I.stickSteer(-1), 1, 1e-12, 'full left');
  near(I.stickSteer(1), -1, 1e-12, 'full right');
  assert.equal(I.stickSteer(NaN), 0);
});

// ---------------------------------------------------------- the machine

// A steering wheel made up for these tests, tilted like a car's: its hub
// ahead of and below the driver's eye, its column raked 25 degrees, so the
// rim's top leans away from the driver.
const RAKE = 25 * DEG;
const WHEEL = {
  hub: [EYE.x + 0.34, EYE.y, EYE.z - 0.39],
  axis: [-Math.cos(RAKE), 0, Math.sin(RAKE)], // up the column, towards the driver
  up: [Math.sin(RAKE), 0, Math.cos(RAKE)], // from the hub to 12 o'clock
  radius: 0.185,
};
// A point by the clock, in the car frame: at the angle theta from 12 o'clock,
// counter-clockwise as the driver sees it, r metres from the hub, lifted off
// the wheel's plane towards the driver. 9 o'clock is on the driver's left,
// the car's +y.
function wheelPoint(theta, r = WHEEL.radius, lift = 0) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return [0, 1, 2].map((i) => WHEEL.hub[i] + r * (c * WHEEL.up[i] + s * (i === 1 ? 1 : 0)) + lift * WHEEL.axis[i]);
}
const oClock = (hours) => -hours * 30 * DEG; // 3 o'clock is on the right

// One machine and what it is fed. step() is a frame; past() takes the seat,
// so that the card is down and the controls drive.
function bench(o = {}) {
  const m = I.createInput();
  const io = {
    now: 1000, visible: true, left: I.newPad(), right: I.newPad(), headUsable: true, seatKey: false,
    busy: false, rest: true, steer: 0, maxSteer: CAR.maxSteer, grab: true, wheel: WHEEL, reading: null, gear: 0,
  };
  const events = [];
  const pulses = [];
  m.start();
  const step = (ms = 14) => {
    io.now += ms;
    const out = m.update(io);
    events.push(...out.events);
    pulses.push(...out.pulses.map((p) => ({ ...p })));
    return out;
  };
  // frames 14 ms apart, as a headset shows them, for ms
  const run = (ms) => {
    for (let t = 0; t < ms; t += 14) step(Math.min(14, ms - t));
    return m.out;
  };
  const b = { m, io, out: m.out, events, pulses, step, run };
  b.past = () => {
    step();
    io.right.trigger = 1;
    step();
    io.right.trigger = 0;
    step();
    assert.equal(m.out.card, '', 'the seat is taken');
    events.length = 0;
    pulses.length = 0;
    return b;
  };
  // a hand at a point of the car frame
  b.put = (side, p) => {
    io[side].pos = p.slice();
    io[side].tracked = true;
  };
  if (o.past !== false) b.past();
  return b;
}

test('triggers: the right one drives forward, the left one back, by the curve', () => {
  const b = bench();
  b.io.right.trigger = 0.1;
  assert.equal(b.step().throttle, 0, 'inside the dead zone');
  assert.deepEqual(b.events, []);
  b.io.right.trigger = 0.5;
  near(b.step().throttle, I.triggerThrottle(0.5), 1e-12, 'forward');
  assert.deepEqual(b.events, ['drive'], 'passing the dead zone takes the car, once');
  b.io.right.trigger = 1;
  assert.equal(b.step().throttle, 1);
  b.io.right.trigger = 0;
  assert.equal(b.step().throttle, 0);
  b.io.left.trigger = 0.5;
  near(b.step().throttle, -I.triggerThrottle(0.5), 1e-12, 'reverse');
  b.io.left.trigger = 1;
  assert.equal(b.step().throttle, -1);
  assert.deepEqual(b.events, ['drive', 'drive']);
});

test('triggers: both pulled are the brakes', () => {
  const b = bench();
  b.io.right.trigger = 1;
  assert.equal(b.step().throttle, 1);
  b.io.left.trigger = 0.6;
  assert.equal(b.step().throttle, 0, 'both pulled');
  b.io.left.trigger = 0.05;
  assert.equal(b.step().throttle, 1, 'one let go: the other drives again');
  b.io.right.trigger = 0;
  b.io.left.trigger = 0;
  b.step();
  // both at once, from nothing
  b.io.right.trigger = 0.9;
  b.io.left.trigger = 0.9;
  assert.equal(b.step().throttle, 0);
});

test('triggers: one counts only once it has been let go', () => {
  // held as the session starts and as the card closes
  const b = bench({ past: false });
  b.io.left.trigger = 1;
  b.io.right.trigger = 1;
  for (let i = 0; i < 10; i++) b.step();
  assert.equal(b.out.card, 'seat', 'triggers held from before the session take no seat');
  b.io.right.trigger = 0;
  b.step();
  b.io.right.trigger = 1;
  b.step();
  assert.equal(b.out.card, '', 'let go and pulled: the seat');
  assert.equal(b.out.throttle, 0, 'the pull that took the seat does not drive');
  for (let i = 0; i < 20; i++) assert.equal(b.step().throttle, 0, 'nor while it stays pulled, nor does the left one held all along');
  b.io.left.trigger = 0;
  b.io.right.trigger = 0;
  b.step();
  b.io.right.trigger = 1;
  assert.equal(b.step().throttle, 1, 'let go and pulled again, it drives');

  // release(): after a restart, an undo, a solve or a watch
  b.m.release();
  assert.equal(b.out.throttle, 0, 'at once');
  for (let i = 0; i < 20; i++) assert.equal(b.step().throttle, 0, 'a trigger held across a restart does not drive');
  b.io.right.trigger = 0.05;
  b.step();
  b.io.right.trigger = 1;
  assert.equal(b.step().throttle, 1);
});

test('triggers: taking the car from the autopilot or a search needs a deeper pull', () => {
  const b = bench();
  b.io.busy = true;
  b.io.rest = false;
  b.io.right.trigger = 0.2;
  assert.equal(b.step().throttle, 0, 'past the dead zone, short of taking over');
  b.io.right.trigger = 0.3;
  assert.equal(b.step().throttle, 0);
  assert.deepEqual(b.events, [], 'the autopilot keeps the car');
  b.io.right.trigger = 0.31;
  near(b.step().throttle, I.triggerThrottle(0.31), 1e-12, 'over 0.3');
  assert.deepEqual(b.events, ['drive']);
  // the page stops the autopilot; the trigger keeps driving, also when eased off
  b.io.busy = false;
  b.io.right.trigger = 0.2;
  near(b.step().throttle, I.triggerThrottle(0.2), 1e-12, 'eased off, still driving');
  assert.deepEqual(b.events, ['drive']);
});

test('triggers: a finger resting on one while the autopilot drives does not drive off when it stops', () => {
  const b = bench();
  b.io.busy = true;
  b.io.left.trigger = 0.2;
  b.step();
  b.step();
  b.io.busy = false; // the plan arrives, or the autopilot is done
  for (let i = 0; i < 10; i++) assert.equal(b.step().throttle, 0);
  assert.deepEqual(b.events, []);
  b.io.left.trigger = 0;
  b.step();
  b.io.left.trigger = 0.2;
  near(b.step().throttle, -I.triggerThrottle(0.2), 1e-12, 'let go and pulled again');
});

test('stick: turns the wheel at its share of the rate, the larger push of the two hands', () => {
  const b = bench();
  b.io.left.x = -0.1;
  assert.equal(b.step().stick, 0, 'inside the dead zone');
  assert.deepEqual(b.events, []);
  b.io.left.x = -0.6;
  near(b.step().stick, 0.5, 1e-12, 'left stick to the left');
  assert.deepEqual(b.events, ['steer'], 'starting to steer takes the wheel from the autopilot, once');
  b.step();
  assert.deepEqual(b.events, ['steer']);
  b.io.right.x = 1;
  near(b.step().stick, -1, 1e-12, 'the right hand pushes harder, the other way');
  b.io.right.x = 0.3;
  near(b.step().stick, 0.5, 1e-12, 'and less hard');
  b.io.left.x = 0;
  b.io.right.x = 0;
  assert.equal(b.step().stick, 0, 'let go, it asks for nothing: the wheel stays where it is');
  b.io.right.x = 0.9;
  b.step();
  assert.deepEqual(b.events, ['steer', 'steer'], 'and starting again says so again');
  // a hand alone
  b.io.left = null;
  near(b.step().stick, I.stickSteer(0.9), 1e-12, 'one controller is enough to steer');
});

test('stick click: centres the wheel, only with the stick inside its dead zone', () => {
  const b = bench();
  b.io.right.click = true;
  b.step();
  assert.deepEqual(b.events, ['centre']);
  b.step();
  b.step();
  assert.deepEqual(b.events, ['centre'], 'once a press');
  b.io.right.click = false;
  b.step();
  // pushed over, a click is taken for an accident
  b.io.left.x = -0.9;
  b.step();
  b.io.left.click = true;
  b.step();
  assert.deepEqual(b.events, ['centre', 'steer']);
  b.io.left.click = false;
  b.io.left.x = 0.15;
  b.step();
  b.io.left.click = true;
  b.step();
  assert.deepEqual(b.events, ['centre', 'steer', 'centre'], 'either hand, at 0.15');
});

test('a controller seen for the first time gives no presses', () => {
  const b = bench();
  // both go away, and come back with everything held down
  b.io.left = null;
  b.io.right = null;
  b.step();
  const held = () => Object.assign(I.newPad(), { trigger: 1, squeeze: 1, click: true, ax: true, by: true, tracked: true, pos: wheelPoint(0) });
  b.io.left = held();
  b.io.right = held();
  for (let i = 0; i < 60; i++) b.step();
  assert.deepEqual(b.events, [], 'no undo, no restart, no solve, no card, no centring');
  assert.equal(b.out.card, '');
  assert.equal(b.out.throttle, 0);
  assert.equal(b.out.grab, false);
  assert.equal(b.out.hold, 0);
  // the same when the headset hands out a new source for the same hand
  const c = bench();
  c.step();
  c.io.left = Object.assign(held(), { fresh: true });
  c.io.right = Object.assign(held(), { fresh: true });
  c.step();
  c.io.left.fresh = false;
  c.io.right.fresh = false;
  for (let i = 0; i < 60; i++) c.step();
  assert.deepEqual(c.events, []);
  assert.equal(c.out.grab, false);
});

test('A held 0.6 s undoes, B held restarts; a tap does neither', () => {
  const b = bench();
  b.io.right.ax = true;
  let out = b.step(14);
  assert.equal(out.holdFor, 'undo');
  assert.equal(out.hold, 0, 'the ring starts empty');
  out = b.run(300);
  near(out.hold, 0.5, 1e-9, 'half way');
  out = b.run(290);
  assert.deepEqual(b.events, [], 'not yet');
  assert.ok(out.hold > 0.95 && out.hold < 1);
  out = b.step(14);
  assert.deepEqual(b.events, ['undo']);
  assert.equal(out.hold, 1);
  assert.deepEqual(b.pulses, [{ hand: 'right', value: 0.5, ms: 40 }], 'felt in the hand that held');
  for (let i = 0; i < 100; i++) b.step();
  assert.deepEqual(b.events, ['undo'], 'once, however long it stays down');
  b.io.right.ax = false;
  assert.equal(b.step().hold, 0);
  assert.equal(b.out.holdFor, '');

  // a tap
  b.io.right.by = true;
  b.step();
  assert.equal(b.out.holdFor, 'restart');
  b.run(500);
  assert.ok(b.out.hold > 0.8);
  b.io.right.by = false;
  b.step();
  assert.equal(b.out.hold, 0);
  for (let i = 0; i < 100; i++) b.step();
  assert.deepEqual(b.events, ['undo']);

  // B all the way
  b.io.right.by = true;
  b.step();
  for (let i = 0; i < 43; i++) b.step(14);
  assert.deepEqual(b.events, ['undo', 'restart']);
  // the page's restart calls release(): B still down does not start over
  b.m.release();
  assert.equal(b.out.hold, 0);
  for (let i = 0; i < 100; i++) b.step();
  assert.deepEqual(b.events, ['undo', 'restart']);
});

test('holds: two short presses do not add up, and a stalled frame does not finish one', () => {
  const b = bench();
  for (let i = 0; i < 3; i++) {
    b.io.right.ax = true;
    b.step();
    b.run(400);
    b.io.right.ax = false;
    b.step();
  }
  assert.deepEqual(b.events, []);
  // a frame five seconds late counts as one slow frame
  b.io.right.by = true;
  b.step();
  b.step(5000);
  assert.deepEqual(b.events, []);
  assert.ok(b.out.hold < 0.2);
  // the other button pressed during a hold changes nothing
  b.io.right.ax = true;
  b.step();
  assert.equal(b.out.holdFor, 'restart');
  // from one button to the other between two frames: the new one's hold starts
  const c = bench();
  c.io.right.ax = true;
  c.step();
  c.run(200);
  c.io.right.ax = false;
  c.io.right.by = true;
  c.step();
  assert.equal(c.out.holdFor, 'restart');
  assert.equal(c.out.hold, 0, 'from nothing');
  c.run(620);
  assert.deepEqual(c.events, ['restart']);
});

test('X: stops what runs by itself; at rest with no trigger pulled it solves or watches', () => {
  const b = bench();
  b.io.left.ax = true;
  b.step();
  assert.deepEqual(b.events, ['solveOrWatch'], 'at rest');
  b.io.left.ax = false;
  b.step(500);

  // the search or the autopilot runs: X stops it, whatever the car does
  b.io.busy = true;
  b.io.rest = false;
  b.io.right.trigger = 0.2;
  b.io.left.ax = true;
  b.step();
  assert.deepEqual(b.events, ['solveOrWatch', 'stop']);
  b.io.left.ax = false;
  b.io.right.trigger = 0;
  b.io.busy = false;
  b.step(500);

  // the car still rolls: nothing
  b.io.rest = false;
  b.io.left.ax = true;
  b.step();
  b.io.left.ax = false;
  b.step();
  assert.deepEqual(b.events, ['solveOrWatch', 'stop']);

  // at rest, a trigger pulled (the car is about to move): nothing
  b.io.rest = true;
  for (const side of ['left', 'right']) {
    b.io[side].trigger = 0.2;
    b.step();
    b.io.left.ax = true;
    b.step();
    b.io.left.ax = false;
    b.io[side].trigger = 0;
    b.step();
  }
  assert.deepEqual(b.events.filter((e) => e !== 'drive'), ['solveOrWatch', 'stop']);
  // the right hand's A is not X
  b.io.right.ax = true;
  b.step();
  b.io.right.ax = false;
  b.step();
  assert.deepEqual(b.events.filter((e) => e !== 'drive'), ['solveOrWatch', 'stop']);
});

test('X: deaf for 0.4 s after it acted', () => {
  const b = bench();
  const tap = (after) => {
    b.io.left.ax = true;
    b.step(after);
    b.io.left.ax = false;
    b.step(14);
  };
  tap(14);
  assert.deepEqual(b.events, ['solveOrWatch']);
  b.io.busy = true; // the search it started
  tap(200); // 214 ms after
  assert.deepEqual(b.events, ['solveOrWatch'], 'a second press right after does not cancel the search');
  tap(100); // 328 ms
  assert.deepEqual(b.events, ['solveOrWatch']);
  tap(100); // 442 ms
  assert.deepEqual(b.events, ['solveOrWatch', 'stop']);
  // a press that did nothing starts no pause
  b.io.busy = false;
  b.io.rest = false;
  b.step(1000);
  tap(14);
  b.io.rest = true;
  tap(14);
  assert.deepEqual(b.events, ['solveOrWatch', 'stop', 'solveOrWatch']);
});

// ----------------------------------------------- the wheel in the hands

// Squeezes a hand shut at a point, and says whether it took the wheel.
function grabAt(b, side, p) {
  b.put(side, p);
  b.io[side].squeeze = 0;
  b.step();
  b.io[side].squeeze = 1;
  b.step();
  return b.out.hands[side].grabbing;
}
// Moves a holding hand round the hub, a degree or so a frame.
function sweep(b, side, from, to, r = WHEEL.radius) {
  const n = Math.max(1, Math.ceil(Math.abs(to - from) / DEG));
  for (let i = 1; i <= n; i++) {
    b.put(side, wheelPoint(from + ((to - from) * i) / n, r));
    b.step();
  }
}

test('onWheel: angles by the clock as the driver sees them, whichever way the axis points', () => {
  const at = (p, wheel = WHEEL) => I.onWheel(wheel, p);
  near(at(wheelPoint(0)).theta, 0, 1e-12, '12 o\'clock');
  near(at(wheelPoint(0)).rho, WHEEL.radius, 1e-12, 'on the rim');
  near(at(wheelPoint(0)).away, 0, 1e-12, 'on the rim');
  near(at(wheelPoint(oClock(9))).theta, 90 * DEG, 1e-12, '9 o\'clock is a quarter turn to the left');
  near(at(wheelPoint(oClock(3))).theta, -90 * DEG, 1e-12, '3 o\'clock');
  near(Math.abs(at(wheelPoint(oClock(6))).theta), 180 * DEG, 1e-9, '6 o\'clock');
  // the points really are where a driver would look for them
  assert.ok(wheelPoint(oClock(9))[1] > WHEEL.hub[1] + 0.18, '9 o\'clock is on the car\'s left');
  assert.ok(wheelPoint(0)[2] > WHEEL.hub[2] + 0.16 && wheelPoint(0)[0] > WHEEL.hub[0] + 0.07, '12 o\'clock is up, and leans away');
  near(at(WHEEL.hub).rho, 0, 1e-12, 'the hub');
  near(at(wheelPoint(0.3, 0.1, 0.07)).rho, 0.1, 1e-12, 'distance within the plane, not along the column');
  near(at(wheelPoint(0.3, WHEEL.radius, 0.07)).away, 0.07, 1e-12, 'off the rim along the column');
  near(at(wheelPoint(0.3, WHEEL.radius + 0.04, 0.03)).away, 0.05, 1e-12, 'off the rim both ways');
  const flipped = { ...WHEEL, axis: WHEEL.axis.map((v) => -v) };
  near(at(wheelPoint(oClock(9)), flipped).theta, 90 * DEG, 1e-12, 'axis pointing into the dashboard: 9 o\'clock is still on the left');
  // long vectors and an up that is not quite square to the column
  const rough = { ...WHEEL, axis: WHEEL.axis.map((v) => 3 * v), up: [WHEEL.up[0] + 0.2 * WHEEL.axis[0], 0, WHEEL.up[2] + 0.2 * WHEEL.axis[2]].map((v) => 2 * v) };
  near(at(wheelPoint(oClock(10)), rough).theta, 60 * DEG, 1e-9, 'made square and to length');
});

test('grab: from 12 towards 9 o\'clock steers left', () => {
  const b = bench();
  assert.equal(grabAt(b, 'right', wheelPoint(0)), true);
  assert.equal(b.out.grab, true);
  near(b.out.steerTarget, 0, 1e-12, 'taken where it stands');
  assert.deepEqual(b.events, ['steer'], 'a grab takes the wheel from the autopilot');
  assert.deepEqual(b.pulses, [{ hand: 'right', value: 0.3, ms: 20 }], 'and is felt in that hand');
  sweep(b, 'right', 0, oClock(9) + 360 * DEG);
  near(b.out.wheel, 90, 1e-6, 'a quarter turn to the left');
  assert.ok(b.out.steerTarget > 0, 'a positive steering angle is to the left');
  near(b.out.steerTarget, (90 / 270) * CAR.maxSteer, 1e-9, 'a third of the lock');
  near(b.out.hands.right.theta, 90 * DEG, 1e-9, 'the hand is drawn at 9 o\'clock');
  // and back past 12 to 3 o'clock steers right
  sweep(b, 'right', 90 * DEG, -90 * DEG);
  near(b.out.wheel, -90, 1e-6, 'a quarter turn to the right');
  near(b.out.steerTarget, -(90 / 270) * CAR.maxSteer, 1e-9, 'steers right');
});

test('grab: a full circle is 360 degrees', () => {
  const b = bench();
  b.io.steer = (-180 / 270) * CAR.maxSteer; // the wheel half a turn to the right
  assert.equal(grabAt(b, 'left', wheelPoint(0)), true);
  near(b.out.wheel, -180, 1e-9, 'taken where it stands');
  sweep(b, 'left', 0, 360 * DEG);
  near(b.out.wheel, 180, 1e-6, 'once round the hub, counter-clockwise');
  near(b.out.steerTarget, (180 / 270) * CAR.maxSteer, 1e-9, 'two thirds of the lock to the left');
});

test('grab: two hands together equal one', () => {
  const one = bench();
  grabAt(one, 'right', wheelPoint(oClock(2)));
  sweep(one, 'right', oClock(2), oClock(2) + 40 * DEG);
  const two = bench();
  assert.equal(grabAt(two, 'left', wheelPoint(oClock(10))), true);
  assert.equal(grabAt(two, 'right', wheelPoint(oClock(2))), true);
  for (let i = 1; i <= 40; i++) {
    two.put('left', wheelPoint(oClock(10) + i * DEG));
    two.put('right', wheelPoint(oClock(2) + i * DEG));
    two.step();
  }
  near(one.out.wheel, 40, 1e-6, 'one hand');
  near(two.out.wheel, 40, 1e-6, 'two hands');
  near(two.out.steerTarget, one.out.steerTarget, 1e-9, 'the same steering');
  // one hand still, the other moving: they pull against each other, and the wheel goes half way
  two.put('right', wheelPoint(oClock(2) + 50 * DEG));
  two.step();
  near(two.out.wheel, 45, 1e-6, 'half of one hand\'s ten degrees');
});

test('grab: a hand passing the hub adds nothing', () => {
  const b = bench();
  grabAt(b, 'right', wheelPoint(0));
  // straight down the wheel, from 12 through the hub to 6 o'clock
  for (let r = WHEEL.radius; r >= -WHEEL.radius; r -= 0.005) {
    b.put('right', wheelPoint(0, r));
    b.step();
  }
  assert.equal(b.out.grab, true, 'still holding');
  near(b.out.wheel, 0, 1e-9, 'the wheel has not turned');
  // and on from 6 o'clock it turns again as it should
  sweep(b, 'right', 180 * DEG, 210 * DEG);
  near(b.out.wheel, 30, 1e-6, 'the angle is picked up on the far side');
  // a pass a centimetre beside the hub adds little, where the angle swings by half a turn
  const c = bench();
  grabAt(c, 'right', wheelPoint(0));
  for (let r = WHEEL.radius; r >= -WHEEL.radius; r -= 0.005) {
    const p = wheelPoint(0, r);
    p[1] += 0.01;
    c.put('right', p);
    c.step();
  }
  assert.ok(Math.abs(c.out.wheel) < 20, `near the hub: ${c.out.wheel}`);
});

test('grab: hand over hand reaches the lock, and stops there', () => {
  const b = bench();
  const sides = ['right', 'left'];
  let turns = 0;
  for (let pass = 0; pass < 3; pass++) {
    const hand = sides[pass % 2];
    const other = sides[(pass + 1) % 2];
    // this hand takes the wheel at 2 o'clock while the other still holds it
    assert.equal(grabAt(b, hand, wheelPoint(oClock(2))), true, `pass ${pass}`);
    b.io[other].squeeze = 0;
    b.step();
    assert.equal(b.out.hands[other].grabbing, false);
    assert.equal(b.out.grab, true, 'the wheel never leaves the hands');
    sweep(b, hand, oClock(2), oClock(10) + 360 * DEG); // down to 10 o'clock: 120 degrees to the left
    turns += 120;
    near(b.out.wheel, Math.min(270, turns), 1e-6, `after pass ${pass}`);
  }
  assert.equal(b.out.wheel, 270, 'the lock: 1.5 turns from the middle');
  near(b.out.steerTarget, CAR.maxSteer, 1e-12, 'full left');
  assert.deepEqual(b.pulses.filter((p) => p.value === 0.5), [{ hand: 'right', value: 0.5, ms: 30 }], 'reaching the lock is felt, once, in the hand that holds');
  // pulling on does nothing more; turning back comes off the lock at once
  sweep(b, 'right', oClock(10), oClock(9));
  assert.equal(b.out.wheel, 270);
  sweep(b, 'right', oClock(9), oClock(10));
  near(b.out.wheel, 240, 1e-6, 'back off the lock');
});

test('grab: starts only at the rim, on its upper 240 degrees', () => {
  const tries = [
    ['12 o\'clock', wheelPoint(0), true],
    ['3 o\'clock', wheelPoint(oClock(3)), true],
    ['9 o\'clock', wheelPoint(oClock(9)), true],
    ['just above 4 o\'clock', wheelPoint(-117 * DEG), true],
    ['just above 8 o\'clock', wheelPoint(117 * DEG), true],
    ['just below 4 o\'clock', wheelPoint(-123 * DEG), false],
    ['just below 8 o\'clock', wheelPoint(123 * DEG), false],
    ['6 o\'clock, over the lap', wheelPoint(180 * DEG), false],
    ['5 cm outside the rim', wheelPoint(0.5, WHEEL.radius + 0.05), true],
    ['5 cm inside it', wheelPoint(0.5, WHEEL.radius - 0.05), true],
    ['5 cm towards the driver', wheelPoint(0.5, WHEEL.radius, 0.05), true],
    ['7 cm outside the rim', wheelPoint(0.5, WHEEL.radius + 0.07), false],
    ['7 cm inside it', wheelPoint(0.5, WHEEL.radius - 0.07), false],
    ['7 cm towards the driver', wheelPoint(0.5, WHEEL.radius, 0.07), false],
    ['7 cm behind the wheel', wheelPoint(0.5, WHEEL.radius, -0.07), false],
    ['the hub', WHEEL.hub, false],
    ['a hand on the thigh', [EYE.x + 0.25, EYE.y - 0.15, EYE.z - 0.6], false],
  ];
  for (const [label, p, want] of tries) {
    for (const side of ['left', 'right']) {
      const b = bench();
      assert.equal(grabAt(b, side, p), want, `${label}, ${side} hand`);
      assert.equal(b.out.grab, want, label);
      assert.deepEqual(b.events, want ? ['steer'] : [], label);
    }
  }
});

test('grab: the rim shows when a hand could take it', () => {
  const b = bench();
  b.put('right', wheelPoint(0.4));
  assert.equal(b.step().hands.right.nearRim, true, 'at the rim, hand open');
  assert.equal(b.out.hands.left.nearRim, false);
  near(b.out.hands.right.theta, 0.4, 1e-9, 'and where');
  b.put('right', wheelPoint(180 * DEG));
  assert.equal(b.step().hands.right.nearRim, false, 'at the bottom');
  b.put('right', wheelPoint(0.4));
  b.io.right.squeeze = 1;
  assert.equal(b.step().hands.right.nearRim, false, 'it has hold of it now');
  assert.equal(b.out.hands.right.grabbing, true);
  b.io.grab = false;
  assert.equal(b.step().hands.right.grabbing, false, 'the option switched off drops it');
  assert.equal(b.out.hands.right.nearRim, false);
});

test('grab: a squeeze already held grabs nothing', () => {
  const b = bench();
  b.put('right', [EYE.x + 0.3, EYE.y - 0.3, EYE.z - 0.1]); // in the air
  b.io.right.squeeze = 1;
  b.step();
  // the closed hand is moved onto the rim
  b.put('right', wheelPoint(0));
  for (let i = 0; i < 10; i++) b.step();
  assert.equal(b.out.grab, false);
  // half open is not open: it has to come under 0.3
  b.io.right.squeeze = 0.4;
  b.step();
  b.io.right.squeeze = 1;
  b.step();
  assert.equal(b.out.grab, false);
  b.io.right.squeeze = 0.29;
  b.step();
  b.io.right.squeeze = 0.59;
  b.step();
  assert.equal(b.out.grab, false, 'not yet past 0.6');
  b.io.right.squeeze = 0.61;
  b.step();
  assert.equal(b.out.grab, true);
});

test('grab: a hold ends when the hand opens, never by distance', () => {
  const b = bench();
  grabAt(b, 'right', wheelPoint(0));
  // the hand wanders half a metre off, still closed, a degree a frame
  sweep(b, 'right', 0, 30 * DEG, 0.6);
  assert.equal(b.out.grab, true, 'still holding');
  near(b.out.wheel, 30, 1e-6, 'and still turning the wheel by its angle');
  b.io.right.squeeze = 0.35;
  assert.equal(b.step().grab, true, 'easing off is not letting go');
  b.io.right.squeeze = 0.29;
  assert.equal(b.step().grab, false, 'under 0.3 it is');
  near(b.out.steerTarget, (30 / 270) * CAR.maxSteer, 1e-9, 'the wheel is left where it was');
  // squeezing again out there does not take it back
  b.io.right.squeeze = 1;
  assert.equal(b.step().grab, false);
});

test('grab: a jump is capped at 20 degrees a frame, and a lost or guessed pose turns nothing', () => {
  const b = bench();
  grabAt(b, 'right', wheelPoint(0));
  b.put('right', wheelPoint(90 * DEG));
  b.step();
  near(b.out.wheel, 20, 1e-9, 'a quarter turn in one frame counts as 20 degrees');
  b.step();
  near(b.out.wheel, 20, 1e-9, 'and is not made up for after');
  b.put('right', wheelPoint(90 * DEG - 170 * DEG));
  b.step();
  near(b.out.wheel, 0, 1e-9, 'the same the other way');

  // tracking lost: the pose is a guess, then gone, then back somewhere else
  const c = bench();
  grabAt(c, 'left', wheelPoint(0));
  sweep(c, 'left', 0, 10 * DEG);
  c.io.left.tracked = false;
  c.io.left.pos = wheelPoint(25 * DEG);
  c.step();
  c.step();
  near(c.out.wheel, 10, 1e-6, 'a guessed pose turns nothing');
  assert.equal(c.out.grab, true, 'and does not end the hold');
  c.put('left', wheelPoint(25 * DEG));
  c.step();
  near(c.out.wheel, 10, 1e-6, 'nor does the first real one after it');
  sweep(c, 'left', 25 * DEG, 30 * DEG);
  near(c.out.wheel, 15, 1e-6, 'from there on it turns again');
});

test('grab: the wheel is taken at the car\'s steering angle, and never past a lock', () => {
  const b = bench();
  b.io.steer = 0.5 * CAR.maxSteer;
  grabAt(b, 'right', wheelPoint(0));
  near(b.out.wheel, 135, 1e-9, 'half the lock is half of 270 degrees');
  near(b.out.steerTarget, 0.5 * CAR.maxSteer, 1e-12, 'nothing moves at the grab');
  // the car's own angle changing under the hand (the sim catching up) does not move the held wheel
  b.io.steer = 0.2 * CAR.maxSteer;
  b.step();
  near(b.out.wheel, 135, 1e-9, 'held');
  // at the right lock already: pulling further right does nothing, and is not felt as arriving
  const c = bench();
  c.io.steer = -CAR.maxSteer;
  grabAt(c, 'left', wheelPoint(0));
  assert.equal(c.out.wheel, -270);
  sweep(c, 'left', 0, -40 * DEG);
  assert.equal(c.out.wheel, -270);
  near(c.out.steerTarget, -CAR.maxSteer, 1e-12, 'the right lock');
  assert.deepEqual(c.pulses.filter((p) => p.ms === 30), []);
  // a steering angle beyond the lock (a car changed under way) is taken as the lock
  const d = bench();
  d.io.steer = 3 * CAR.maxSteer;
  grabAt(d, 'left', wheelPoint(0));
  assert.equal(d.out.wheel, 270);
});

test('grab: off by the option, without a wheel, and for a hand that is not tracked', () => {
  for (const change of [(io) => (io.grab = false), (io) => (io.wheel = null), (io) => (io.maxSteer = 0)]) {
    const b = bench();
    change(b.io);
    assert.equal(grabAt(b, 'right', wheelPoint(0)), false);
    assert.equal(b.out.hands.right.nearRim, false);
  }
  const b = bench();
  b.io.right.pos = wheelPoint(0);
  b.io.right.tracked = false;
  b.io.right.squeeze = 1;
  b.step();
  assert.equal(b.out.grab, false, 'a guessed position takes no wheel');
});

test('grab: while a hand holds the wheel the stick is ignored, and so are that hand\'s buttons', () => {
  const b = bench();
  grabAt(b, 'right', wheelPoint(oClock(2)));
  b.events.length = 0;
  b.io.left.x = -1;
  b.io.right.x = 1;
  assert.equal(b.step().stick, 0, 'the stick');
  b.io.left.click = true;
  b.step();
  assert.deepEqual(b.events, [], 'its click');
  // A and B are under the thumb of the hand that grips hard
  b.io.right.ax = true;
  b.io.right.by = true;
  for (let i = 0; i < 60; i++) b.step();
  assert.deepEqual(b.events, []);
  assert.equal(b.out.hold, 0);
  // the other hand's buttons work
  b.io.left.ax = true;
  b.step();
  assert.deepEqual(b.events, ['solveOrWatch']);
  // letting go of the wheel with A still down starts no undo
  b.io.right.squeeze = 0;
  b.io.left.x = 0;
  b.io.right.x = 0;
  for (let i = 0; i < 60; i++) b.step();
  assert.deepEqual(b.events, ['solveOrWatch']);
  // the left hand on the wheel: X and Y are ignored
  const c = bench();
  grabAt(c, 'left', wheelPoint(oClock(10)));
  c.events.length = 0;
  c.io.left.ax = true;
  c.io.left.by = true;
  for (let i = 0; i < 10; i++) c.step();
  assert.deepEqual(c.events, []);
  assert.equal(c.out.card, '', 'no card');
  // a hold that had begun is dropped when its hand takes the wheel
  const d = bench();
  d.io.right.by = true;
  d.step();
  d.run(300);
  assert.ok(d.out.hold > 0.4);
  d.put('right', wheelPoint(0));
  d.io.right.squeeze = 1;
  d.step();
  assert.equal(d.out.hold, 0);
  for (let i = 0; i < 60; i++) d.step();
  assert.deepEqual(d.events.filter((e) => e !== 'steer'), []);
});

test('grab: dropped by a lost controller and by release()', () => {
  const b = bench();
  grabAt(b, 'right', wheelPoint(0));
  grabAt(b, 'left', wheelPoint(oClock(10)));
  b.io.right = null; // it fell asleep, or was put down
  assert.equal(b.step().grab, true, 'the other hand still holds');
  assert.equal(b.out.hands.right.grabbing, false);
  b.io.left = null;
  assert.equal(b.step().grab, false);
  // back, still squeezed: nothing is grabbed
  b.io.left = Object.assign(I.newPad(), { squeeze: 1, tracked: true, pos: wheelPoint(oClock(10)) });
  for (let i = 0; i < 5; i++) b.step();
  assert.equal(b.out.grab, false);

  const c = bench();
  grabAt(c, 'right', wheelPoint(0));
  c.m.release(); // the page centred the wheel, or restarted
  assert.equal(c.out.grab, false, 'at once');
  assert.equal(c.out.hands.right.grabbing, false);
  sweep(c, 'right', 0, 20 * DEG);
  assert.equal(c.out.grab, false, 'the hand still closed turns nothing');
  assert.equal(grabAt(c, 'right', wheelPoint(20 * DEG)), true, 'opened and closed again, it has the wheel');

  // release('wheel'): the grab only; a trigger that drives goes on driving
  const d = bench();
  d.io.left.trigger = 1;
  d.io.right.by = true;
  d.step();
  d.run(200);
  grabAt(d, 'left', wheelPoint(0));
  assert.equal(d.out.throttle, -1);
  d.m.release('wheel');
  assert.equal(d.out.grab, false);
  assert.equal(d.out.hands.left.grabbing, false);
  assert.equal(d.out.throttle, -1, 'still reversing');
  assert.equal(d.step().throttle, -1);
  assert.equal(d.out.grab, false);
  assert.ok(d.out.hold > 0.3, 'and a button on its way is not forgotten');
});

// ------------------------------------------------------------- the card

test('card: the session opens with it, and the car waits', () => {
  const b = bench({ past: false });
  assert.equal(b.out.card, 'seat', 'up before the first frame');
  assert.equal(b.out.paused, true);
  b.step();
  assert.equal(b.out.card, 'seat');
  assert.equal(b.out.paused, true, 'the car is braked and the autopilot waits');
  // nothing drives while it is up
  b.io.left.x = -1;
  b.io.right.click = true;
  b.io.left.ax = true; // X
  b.io.left.by = true; // Y
  b.put('right', wheelPoint(0));
  b.io.right.squeeze = 1;
  for (let i = 0; i < 60; i++) b.step();
  assert.deepEqual(b.events, [], 'no steering, no centring, no solving, no grab');
  assert.equal(b.out.stick, 0);
  assert.equal(b.out.grab, false);
  assert.equal(b.out.throttle, 0);
  assert.equal(b.out.card, 'seat');
});

test('card: A is the sound, B the way out, a tap each; no undo and no restart', () => {
  const b = bench({ past: false });
  b.step();
  b.io.right.ax = true;
  b.step();
  assert.deepEqual(b.events, ['sound']);
  for (let i = 0; i < 60; i++) b.step();
  assert.deepEqual(b.events, ['sound'], 'held, it is still one press, and no undo');
  assert.equal(b.out.hold, 0);
  b.io.right.ax = false;
  b.step();
  b.io.right.ax = true;
  b.step();
  assert.deepEqual(b.events, ['sound', 'sound'], 'and back on');
  b.io.right.ax = false;
  b.io.right.by = true;
  b.step();
  assert.deepEqual(b.events, ['sound', 'sound', 'leave']);
  for (let i = 0; i < 60; i++) b.step();
  assert.deepEqual(b.events, ['sound', 'sound', 'leave'], 'no restart');
  // the left hand's X and Y are not A and B
  const c = bench({ past: false });
  c.step();
  c.io.left.ax = true;
  c.io.left.by = true;
  c.step();
  assert.deepEqual(c.events, []);
});

test('card: a trigger, let go and pulled past half way, takes the seat; then it has to be let go to drive', () => {
  for (const side of ['left', 'right']) {
    const b = bench({ past: false });
    b.step();
    b.io[side].trigger = 0.5;
    b.step();
    assert.equal(b.out.card, 'seat', 'half way is not enough');
    b.io[side].trigger = 0.51;
    const out = b.step();
    assert.deepEqual(b.events, ['seat']);
    assert.equal(out.card, '');
    assert.equal(out.paused, false);
    assert.equal(out.throttle, 0);
    b.step();
    assert.deepEqual(b.events, ['seat'], 'no "drive" from the pull that took the seat');
    // A held since the card does not turn into an undo
    b.io.right.ax = true;
    b.step();
  }
  // A pressed on the card and kept down, then the seat: no undo
  const b = bench({ past: false });
  b.step();
  b.io.right.ax = true;
  b.step();
  b.io.left.trigger = 1;
  b.step();
  for (let i = 0; i < 60; i++) b.step();
  assert.deepEqual(b.events, ['sound', 'seat']);
});

test('card: the seat is taken only at a head pose that can be trusted', () => {
  const b = bench({ past: false });
  b.io.headUsable = false; // tracking is lost
  b.step();
  b.io.right.trigger = 1;
  for (let i = 0; i < 10; i++) b.step();
  assert.equal(b.out.card, 'seat');
  assert.deepEqual(b.events, []);
  b.io.headUsable = true; // it is back, the trigger still pulled
  b.step();
  assert.deepEqual(b.events, ['seat']);
});

test('card: Y brings it back at any time, and everything is let go', () => {
  const b = bench();
  b.io.right.trigger = 1;
  b.step();
  grabAt(b, 'right', wheelPoint(0));
  assert.equal(b.out.throttle, 1);
  assert.equal(b.out.grab, true);
  b.io.left.by = true;
  const out = b.step();
  assert.equal(out.card, 'seat');
  assert.equal(out.paused, true);
  assert.equal(out.throttle, 0, 'the car is braked');
  assert.equal(out.grab, false, 'the wheel is let go');
  b.io.left.by = false;
  for (let i = 0; i < 10; i++) b.step();
  assert.equal(b.out.card, 'seat', 'the trigger still pulled from driving does not take the seat');
  b.io.right.trigger = 0;
  b.step();
  b.io.right.trigger = 1;
  b.step();
  assert.equal(b.out.card, '', 'let go and pulled, it does');
  // showCard(): the same from the page's side (the space was recentred, the headset put back on)
  b.io.right.trigger = 0;
  b.step();
  b.m.showCard();
  assert.equal(b.out.card, 'seat');
  assert.equal(b.out.paused, true);
  assert.equal(b.step().card, 'seat');
});

test('card: without two controllers it asks for them, and no trigger takes the seat', () => {
  const b = bench({ past: false });
  b.io.left = null;
  b.io.right = null;
  b.step(14);
  assert.equal(b.out.card, 'seat', 'controllers turn up a moment after the session starts: no flash of the other text');
  b.step(900);
  assert.equal(b.out.card, 'seat');
  b.step(100);
  assert.equal(b.out.card, 'controllers', 'a second on, it asks');
  assert.equal(b.out.paused, true);
  // one is picked up: still not enough, and its trigger takes no seat
  b.io.right = I.newPad();
  b.step();
  assert.equal(b.out.card, 'controllers');
  b.io.right.trigger = 1;
  for (let i = 0; i < 10; i++) b.step();
  assert.equal(b.out.card, 'controllers');
  assert.deepEqual(b.events, []);
  // B on the one that is there still leaves
  b.io.right.by = true;
  b.step();
  assert.deepEqual(b.events, ['leave']);
  b.io.right.by = false;
  // the second one: the seat card, and the trigger held all along counts (it was let go before)
  b.io.left = I.newPad();
  b.io.right.trigger = 0;
  b.step();
  assert.equal(b.out.card, 'seat');
  b.io.right.trigger = 1;
  b.step();
  assert.equal(b.out.card, '');
  // a controller put down while driving brings up no card by itself
  b.io.right = null;
  b.run(3000);
  assert.equal(b.out.card, '', 'the autopilot may be watched with the controllers in the lap');
  assert.equal(b.out.paused, false);
  // Y then shows the card that asks for them
  b.io.left.by = true;
  b.step();
  assert.equal(b.out.card, 'controllers');
});

test('card: the keyboard takes the seat too, with or without controllers', () => {
  const b = bench({ past: false });
  b.io.left = null;
  b.io.right = null;
  b.run(1100);
  assert.equal(b.out.card, 'controllers');
  b.io.seatKey = true;
  b.io.headUsable = false;
  b.step();
  assert.equal(b.out.card, 'controllers', 'not without a head pose');
  b.io.headUsable = true;
  b.step();
  assert.deepEqual(b.events, ['seat']);
  assert.equal(b.out.card, '');
  assert.equal(b.out.paused, false, 'the keys drive from here');
});

test('card: the words', () => {
  const seat = I.cardText('seat');
  assert.equal(seat.text, 'Sit as you will drive, look straight ahead, then pull a trigger to take the seat.');
  assert.equal(seat.foot, 'While this card is up: A sound on/off, B leave VR.');
  assert.equal(seat.legend, true);
  const none = I.cardText('controllers');
  assert.equal(none.text, 'This needs two VR controllers. Pick them up, or leave VR with the headset’s menu button.');
  assert.equal(none.legend, false);
  const rows = I.legend();
  assert.match(rows[0].control, /^Thumbstick/, 'the stick comes first');
  assert.deepEqual(rows.map((r) => r.action), ['Steer', 'Centre the wheel', 'Forward', 'Reverse', 'Grab and turn the wheel', 'Undo', 'Restart', 'Solve, watch, stop', 'This card']);
  assert.deepEqual(I.legend(false).map((r) => r.action), ['Steer', 'Centre the wheel', 'Forward', 'Reverse', 'Undo', 'Restart', 'Solve, watch, stop', 'This card'], 'no grab row with the option off');
  for (const r of rows) assert.ok(['left', 'right', 'both'].includes(r.hand));
  assert.equal(rows.find((r) => r.action === 'Forward').hand, 'right');
  assert.equal(rows.find((r) => r.action === 'Reverse').hand, 'left');
});

// -------------------------------------------------------- not visible

test('a blurred session: everything reads as released, and nothing was pressed when it comes back', () => {
  const b = bench();
  b.io.right.trigger = 1;
  b.io.left.x = -1;
  grabAt(b, 'left', wheelPoint(oClock(10)));
  b.io.right.by = true;
  b.step();
  b.run(200);
  assert.equal(b.out.throttle, 1);
  assert.equal(b.out.grab, true);
  assert.ok(b.out.hold > 0);
  b.events.length = 0;
  // the system menu comes up; the controllers freeze as they were
  b.io.visible = false;
  let out = b.step();
  assert.equal(out.throttle, 0);
  assert.equal(out.stick, 0);
  assert.equal(out.grab, false, 'the wheel is dropped');
  assert.equal(out.hold, 0);
  assert.equal(out.paused, true, 'the autopilot waits');
  assert.equal(out.card, '', 'the card stays down');
  for (let i = 0; i < 100; i++) out = b.step();
  assert.deepEqual(b.events, [], 'B frozen down for a second and a half restarts nothing');
  // back
  b.io.visible = true;
  out = b.step();
  assert.equal(out.paused, false);
  for (let i = 0; i < 100; i++) out = b.step();
  assert.equal(out.throttle, 0, 'the trigger has to be let go first');
  assert.equal(out.grab, false, 'the squeeze too');
  assert.deepEqual(b.events, ['steer'], 'only the stick, still pushed over, steers on');
  near(out.stick, 1, 1e-12, 'the stick is a level, not a press');
  b.io.right.trigger = 0;
  b.step();
  b.io.right.trigger = 1;
  assert.equal(b.step().throttle, 1);
});

test('blur(): the page hears of it before a frame does', () => {
  const b = bench();
  b.io.right.trigger = 1;
  b.step();
  assert.equal(b.out.throttle, 1);
  b.m.blur(); // the headset is taken off: no more frames
  assert.equal(b.out.throttle, 0);
  assert.equal(b.out.paused, true);
  // with the card up it stays up
  const c = bench({ past: false });
  c.step();
  c.io.visible = false;
  c.step();
  assert.equal(c.out.card, 'seat');
  assert.equal(c.out.paused, true);
});

test('start and stop: nothing reads as held outside a session', () => {
  const m = I.createInput();
  const io = { now: 0, visible: true, left: Object.assign(I.newPad(), { trigger: 1 }), right: Object.assign(I.newPad(), { trigger: 1, ax: true }) };
  let out = m.update(io);
  assert.deepEqual([out.throttle, out.stick, out.grab, out.card, out.paused, out.hold], [0, 0, false, '', false, 0], 'before any session');
  m.showCard();
  assert.equal(out.card, '', 'no card without a session');
  const b = bench();
  b.io.right.trigger = 1;
  b.io.left.x = 1;
  grabAt(b, 'left', wheelPoint(0));
  b.m.stop();
  out = b.out;
  assert.deepEqual([out.throttle, out.stick, out.grab, out.card, out.paused, out.hold, out.steerTarget, out.wheel], [0, 0, false, '', false, 0, 0, 0]);
  assert.deepEqual(b.step().events, [], 'and updates do nothing');
  assert.equal(out.throttle, 0);
  // the next session starts from nothing, with the card
  b.m.start();
  assert.equal(b.out.card, 'seat');
  b.step();
  assert.equal(b.out.throttle, 0, 'the trigger held over from the last session does not count');
  assert.equal(b.out.card, 'seat');
});

// ------------------------------------------------------------- haptics

test('pulsesFor: the buzzes of section 8', () => {
  assert.deepEqual(I.pulsesFor('bump', 0), [{ hand: 'left', value: 0.4, ms: 100 }, { hand: 'right', value: 0.4, ms: 100 }]);
  near(I.pulsesFor('bump', 0.5)[0].value, 0.7, 1e-12, 'half the top speed');
  assert.equal(I.pulsesFor('bump', 1)[1].value, 1);
  assert.equal(I.pulsesFor('bump', 7)[0].value, 1, 'never over 1');
  assert.equal(I.pulsesFor('bump', undefined)[0].value, 0.4);
  assert.deepEqual(I.pulsesFor('grab', 'left'), [{ hand: 'left', value: 0.3, ms: 20 }]);
  assert.deepEqual(I.pulsesFor('lock', 'right'), [{ hand: 'right', value: 0.5, ms: 30 }]);
  assert.deepEqual(I.pulsesFor('tone', 'left'), [{ hand: 'left', value: 0.4, ms: 60 }]);
  assert.deepEqual(I.pulsesFor('hold', 'right'), [{ hand: 'right', value: 0.5, ms: 40 }]);
  assert.deepEqual(I.pulsesFor('found'), [{ hand: 'left', value: 0.5, ms: 40 }, { hand: 'right', value: 0.5, ms: 40 }]);
  assert.deepEqual(I.pulsesFor('nothing'), []);
  const list = [];
  assert.equal(I.pulsesFor('grab', 'left', list), list, 'added to the list given');
  I.pulsesFor('found', null, list);
  assert.equal(list.length, 3);
});

const sensor = (id, dist) => ({ id, group: id[0] === 'F' ? 'front' : 'rear', dist, range: id.length === 2 ? 0.6 : id[0] === 'F' ? 1.0 : 1.5 });
const readingOf = (dists) => ({ sensors: F.SENSOR_IDS.map((id) => sensor(id, dists[id] === undefined ? Infinity : dists[id])) });

test('toneSides: which side has a sensor in its steady tone, of the bumper that sounds', () => {
  assert.deepEqual(I.toneSides(readingOf({ FL: 0.2 }), 1), { left: true, right: false });
  assert.deepEqual(I.toneSides(readingOf({ FCR: 0.3 }), 1), { left: false, right: true }, 'at 30 cm the tone begins');
  assert.deepEqual(I.toneSides(readingOf({ FCR: 0.31 }), 1), { left: false, right: false });
  assert.deepEqual(I.toneSides(readingOf({ FL: 0.1, FR: 0.1 }), 1), { left: true, right: true });
  assert.deepEqual(I.toneSides(readingOf({ FL: 0.1 }), -1), { left: false, right: false }, 'reversing, the front is silent');
  assert.deepEqual(I.toneSides(readingOf({ RCL: 0.25, FR: 0.1 }), -1), { left: true, right: false });
  assert.deepEqual(I.toneSides(readingOf({ FL: 0.1, RR: 0.1 }), 0), { left: false, right: false }, 'in neutral nothing sounds');
  assert.deepEqual(I.toneSides(null, 1), { left: false, right: false });
  assert.deepEqual(I.toneSides({}, 1), { left: false, right: false });
});

test('a sensor entering its steady tone is felt once, in the hand on that side', () => {
  const b = bench();
  b.io.gear = 1;
  b.io.reading = readingOf({ FL: 0.5 });
  b.step();
  b.io.reading = readingOf({ FL: 0.3 });
  b.step();
  assert.deepEqual(b.pulses, [{ hand: 'left', value: 0.4, ms: 60 }]);
  b.io.reading = readingOf({ FL: 0.1 });
  for (let i = 0; i < 30; i++) b.step();
  assert.equal(b.pulses.length, 1, 'once');
  b.io.reading = readingOf({ FL: 0.1, FR: 0.2 });
  b.step();
  assert.deepEqual(b.pulses[1], { hand: 'right', value: 0.4, ms: 60 });
  // out and in again is news again
  b.io.reading = readingOf({ FR: 0.2 });
  b.step();
  b.io.reading = readingOf({ FL: 0.2, FR: 0.2 });
  b.step();
  assert.equal(b.pulses.length, 3);
  // a session that starts with the bumper against the wall does not open with a buzz
  const c = bench({ past: false });
  c.io.gear = -1;
  c.io.reading = readingOf({ RL: 0.1, RR: 0.1 });
  for (let i = 0; i < 5; i++) c.step();
  c.past();
  for (let i = 0; i < 5; i++) c.step();
  assert.deepEqual(c.pulses, []);
});

// ------------------------------------------------------- the session
// A stand-in for what vr.js is given: the headset (xr and Layer), the
// renderer, and the page (tick, fill, actions, onChange, getDrive).

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
// lets every promise and timer that is due run
const settle = async (turns = 4) => {
  for (let i = 0; i < turns; i++) await new Promise((r) => setTimeout(r, 0));
};

// o.hold: steps that wait until the test lets them go (gates[step].resolve()).
// o.fail: steps that fail. Steps: 'session', 'compatible', 'space' (they are
// waited for), 'layer', 'renderState', 'begin' (they throw).
// o.swallowEnd: the session never fires its 'end' event.
function rig(o = {}) {
  const log = [];
  const hold = new Set(o.hold || []);
  const fail = o.fail instanceof Set ? o.fail : new Set(o.fail || []);
  const gates = {};
  const refuse = (what) => new DOMException(`${what} refused`, 'NotSupportedError');
  const step = async (name, value) => {
    const d = deferred();
    gates[name] = d;
    if (!hold.has(name)) d.resolve();
    await d.promise;
    if (fail.has(name)) throw refuse(name);
    return typeof value === 'function' ? value() : value;
  };

  class Session extends EventTarget {
    constructor() {
      super();
      this.ended = false;
      this.queue = [];
      this.visibilityState = 'visible';
      this.inputSources = [];
      this.space = new EventTarget();
      this.renderState = null;
      this.late = 0; // frames asked for after the end
      this.endCalls = 0;
    }
    updateRenderState(init) {
      if (fail.has('renderState')) throw refuse('renderState');
      log.push('updateRenderState');
      this.renderState = init;
    }
    requestReferenceSpace(type) {
      log.push(`requestReferenceSpace ${type}`);
      return step('space', this.space);
    }
    requestAnimationFrame(callback) {
      if (this.ended) {
        this.late++;
        return 0;
      }
      this.queue.push(callback);
      return this.queue.length;
    }
    end() {
      this.endCalls++;
      if (this.ended) return Promise.reject(new DOMException('the session has ended', 'InvalidStateError'));
      return this.shutdown();
    }
    // as the headset's own menu ends it; the event comes a moment later
    shutdown() {
      this.ended = true;
      this.queue = [];
      return new Promise((resolve) => {
        setTimeout(() => {
          if (!o.swallowEnd) this.dispatchEvent(new Event('end'));
          resolve();
        }, 0);
      });
    }
    see(state) {
      this.visibilityState = state;
      this.dispatchEvent(new Event('visibilitychange'));
    }
  }

  const layers = [];
  class Layer {
    constructor(session, gl, init) {
      if (fail.has('layer')) throw refuse('layer');
      log.push('Layer');
      this.session = session;
      this.gl = gl;
      this.init = init;
      this.fixedFoveation = 1;
      this.framebuffer = { of: 'the headset' };
      layers.push(this);
    }
    getViewport(view) {
      return { x: view.index * 640, y: 0, width: 640, height: 700 };
    }
  }

  const sessions = [];
  const asked = [];
  const xr = {
    supportAsked: 0,
    isSessionSupported(mode) {
      xr.supportAsked++;
      if (o.support === 'throw') throw refuse('support');
      if (o.support === 'reject') return Promise.reject(new DOMException('not allowed in this document', 'SecurityError'));
      return Promise.resolve(mode === 'immersive-vr' && o.support !== false);
    },
    requestSession(...args) {
      asked.push(args);
      log.push('requestSession');
      return step('session', () => {
        const s = new Session();
        sessions.push(s);
        return s;
      });
    },
  };

  const gl = {
    makeXRCompatible() {
      log.push('makeXRCompatible');
      if (o.onCompatible) o.onCompatible(renderer);
      return step('compatible');
    },
  };
  const renderer = {
    supported: true,
    gl,
    canvas: new EventTarget(),
    lost: false,
    frames: [], // what xrDraw was handed
    xrBegin() {
      log.push('xrBegin');
      if (fail.has('begin')) throw new Error('begin refused');
    },
    xrDraw(f) {
      log.push('xrDraw');
      renderer.f = f;
      renderer.frames.push({ views: f.views.length, card: f.hud.card, hold: f.hud.hold });
      if (o.drawThrows) throw new Error('draw broke');
      return { drawn: true, stencil: 8 };
    },
    xrEnd() {
      log.push('xrEnd');
    },
  };

  const page = {
    ticks: 0,
    fills: 0,
    calls: [],
    changes: [],
    drive: { busy: false, rest: true, steer: 0, grab: true, wheel: WHEEL, reading: null, gear: 0 },
    tickThrows: 0, // frames whose tick throws
    onTick: null,
  };
  const note = (name) => (arg) => {
    page.calls.push(arg === undefined ? name : `${name} ${arg}`);
    if (o.releaseOn && o.releaseOn.includes(name)) vr.release();
  };
  const actions = {};
  for (const name of ['takeControl', 'undo', 'restart', 'solveOrWatch', 'stop', 'centre', 'toggleSound']) actions[name] = note(name);
  const vr = createVr({
    xr: 'xr' in o ? o.xr : xr,
    Layer: 'Layer' in o ? o.Layer : Layer,
    renderer: 'renderer' in o ? o.renderer : renderer,
    getCar: () => CAR,
    getSeat: () => o.seat || 'left',
    tick(now) {
      page.ticks++;
      page.now = now;
      if (page.onTick) page.onTick();
      if (page.tickThrows > 0) {
        page.tickThrows--;
        throw new Error('tick broke');
      }
    },
    fill(f) {
      page.fills++;
      f.model.now = page.now;
    },
    actions,
    onChange() {
      page.changes.push(vr.notice ? `${vr.state}: ${vr.notice}` : vr.state);
    },
    getDrive: () => page.drive,
  });

  const r = { vr, xr, Layer, renderer, gl, page, log, gates, sessions, layers, asked };
  // the head and the hands the next frames show
  r.head = { position: [0, 0, 0], q: quat(0, 0), emulated: false };
  r.hands = {};
  // adds a controller to the latest session
  r.pick = (side) => {
    const c = {
      handedness: side,
      gripSpace: { grip: { position: [side === 'left' ? -0.2 : 0.2, -0.3, -0.3] } },
      gamepad: {
        ...gamepad(),
        hapticActuators: [
          {
            pulse(value, ms) {
              r.pulses.push({ hand: side, value, ms });
              return Promise.resolve(true);
            },
          },
        ],
      },
    };
    r.hands[side] = c;
    const s = sessions[sessions.length - 1];
    s.inputSources = [...s.inputSources, c];
    return c;
  };
  r.pulses = [];
  r.press = (side, index, value) => {
    r.hands[side].gamepad.buttons[index] = button(value);
  };
  // One frame of the headset for a session: its queued callbacks run with a
  // frame whose matrices are spoiled as soon as it is over.
  r.show = (s = sessions[sessions.length - 1]) => {
    const handed = [];
    const give = (m) => {
      const copy = new Float32Array(m);
      handed.push(copy);
      return copy;
    };
    const head = r.head;
    const frame = {
      getViewerPose(space) {
        assert.equal(space, s.space, 'poses are asked for in the session\'s own space');
        if (!head) return null;
        const hm = matFrom(head.position, head.q);
        const offsets = head.offsets || [-0.0315, 0.0315];
        return {
          emulatedPosition: !!head.emulated,
          transform: { position: point(head.position), orientation: head.q },
          views: offsets.map((dx, index) => ({
            index,
            get projectionMatrix() {
              return give(F.perspective(1.6, 0.9, 0.05, 400).map((v, i) => (i === 8 ? (index ? 0.1 : -0.1) : v)));
            },
            transform: {
              get matrix() {
                return give(mul(hm, matFrom([dx, 0, 0], quat(0, 0))));
              },
            },
          })),
        };
      },
      getPose(space, base) {
        assert.equal(base, s.space);
        const g = space.grip;
        if (!g || s.visibilityState !== 'visible') return null;
        return {
          emulatedPosition: !!g.emulated,
          transform: {
            get matrix() {
              return give(matFrom(g.position, g.q || quat(0, 0)));
            },
          },
        };
      },
    };
    const list = s.queue;
    s.queue = [];
    for (const callback of list) callback(performance.now(), frame);
    for (const m of handed) m.fill(NaN);
    return list.length;
  };
  // presses the button and waits until the session runs
  r.enter = async () => {
    vr.toggle();
    await settle();
    assert.equal(vr.state, 'on');
    return sessions[sessions.length - 1];
  };
  // enters, picks up both controllers and takes the seat
  r.drive = async () => {
    const s = await r.enter();
    r.pick('left');
    r.pick('right');
    r.show();
    r.press('right', 0, 1);
    r.show();
    r.press('right', 0, 0);
    r.show();
    assert.equal(vr.input.card, '');
    page.calls.length = 0;
    r.pulses.length = 0;
    return s;
  };
  return r;
}

// A grip position in the reference space for a point of the car frame, with
// the seat anchored at the origin looking along -z.
const refPoint = (p) => [-(p[1] - EYE.y), p[2] - EYE.z, -(p[0] - EYE.x)];

test('supported: true only when everything is there, and it never rejects', async () => {
  assert.equal(await rig().vr.supported, true);
  assert.equal(await rig({ support: false }).vr.supported, false, 'the browser says no');
  assert.equal(await rig({ support: 'reject' }).vr.supported, false, 'asking is refused (a frame without the permission)');
  assert.equal(await rig({ support: 'throw' }).vr.supported, false);
  assert.equal(await rig({ xr: null }).vr.supported, false, 'no WebXR');
  assert.equal(await rig({ xr: {} }).vr.supported, false);
  assert.equal(await rig({ Layer: null }).vr.supported, false, 'no XRWebGLLayer');
  const noGL = rig({ renderer: { supported: false } });
  assert.equal(await noGL.vr.supported, false, 'no WebGL: the driver\'s view cannot draw');
  assert.equal(noGL.xr.supportAsked, 0);
  assert.equal(await rig({ renderer: null }).vr.supported, false);
  // without a renderer nothing breaks either
  assert.equal(rig({ renderer: null }).vr.state, 'off');
});

test('supported: a headset switched on or taken away after the page loaded is asked about again', async () => {
  let answer = false;
  let asked = 0;
  const xr = new EventTarget();
  xr.isSessionSupported = () => {
    asked++;
    return Promise.resolve(answer);
  };
  const said = [];
  const renderer = { supported: true, gl: {}, canvas: new EventTarget(), lost: false };
  const vr = createVr({ xr, Layer: class {}, renderer, onSupport: (ok) => said.push(ok) });
  assert.equal(await vr.supported, false);
  assert.equal(asked, 1);
  answer = true;
  xr.dispatchEvent(new Event('devicechange'));
  await settle();
  assert.deepEqual(said, [true], 'switched on');
  // two changes at once: only the answer to the later one counts
  answer = false;
  xr.dispatchEvent(new Event('devicechange'));
  xr.dispatchEvent(new Event('devicechange'));
  await settle();
  assert.deepEqual(said, [true, false], 'taken away');
  assert.equal(asked, 4);
  // an answer that is refused is a no, and nothing is thrown
  xr.isSessionSupported = () => Promise.reject(new DOMException('no', 'SecurityError'));
  xr.dispatchEvent(new Event('devicechange'));
  await settle();
  assert.deepEqual(said, [true, false, false]);
  // without WebGL the system is not listened to at all
  const quiet = new EventTarget();
  let heard = 0;
  quiet.isSessionSupported = () => {
    heard++;
    return Promise.resolve(true);
  };
  createVr({ xr: quiet, Layer: class {}, renderer: { supported: false }, onSupport: () => heard++ });
  quiet.dispatchEvent(new Event('devicechange'));
  await settle();
  assert.equal(heard, 0);
});

test('supported: why Enter VR shows or not is kept, a step and words', async () => {
  const renderer = { supported: true, gl: {}, canvas: new EventTarget(), lost: false };
  const make = (o) => createVr({ Layer: class {}, renderer, ...o });
  const yes = { isSessionSupported: () => Promise.resolve(true) };
  const no = { isSessionSupported: () => Promise.resolve(false) };
  const a = make({ xr: yes });
  assert.equal(a.support.step, 'asking', 'before the answer');
  await a.supported;
  const told = a.support;
  assert.equal(told.step, 'ok');
  assert.equal(told.detail, 'the headset can show an immersive VR session');
  assert.equal(told.history.length, 1);
  assert.equal(told.history[0].by, 'load');
  assert.equal(told.history[0].ok, true);
  assert.ok(told.history[0].at >= 0);
  told.history.push({});
  assert.equal(a.support.history.length, 1, 'the history handed out is a copy');
  assert.equal(a.info().support.step, 'ok');
  const b = make({ xr: no });
  await b.supported;
  assert.equal(b.support.step, 'headset');
  assert.match(b.support.detail, /cannot show an immersive VR session/);
  const c = make({ xr: { isSessionSupported: () => Promise.reject(new DOMException('nope', 'SecurityError')) } });
  assert.equal(await c.supported, false);
  assert.equal(c.support.step, 'error');
  assert.match(c.support.detail, /SecurityError|nope/);
  const d = make({ xr: { isSessionSupported: () => { throw new Error('thrown'); } } });
  assert.equal(await d.supported, false);
  assert.equal(d.support.step, 'error');
  const e = createVr({ xr: yes, Layer: class {}, renderer: { supported: false } });
  await e.supported;
  assert.equal(e.support.step, 'webgl');
  const f = make({ xr: null });
  await f.supported;
  assert.equal(f.support.step, 'webxr');
  const g = createVr({ xr: yes, Layer: null, renderer });
  const keep = globalThis.XRWebGLLayer;
  delete globalThis.XRWebGLLayer;
  await g.supported;
  if (keep !== undefined) globalThis.XRWebGLLayer = keep;
  // Layer null and no browser class: the layer step, decided at creation
  assert.equal(g.support.step, 'layer');
});

test('supported: a headset that never answers is reported after the wait, and the page is told', async () => {
  const renderer = { supported: true, gl: {}, canvas: new EventTarget(), lost: false };
  let notes = 0;
  const v = createVr({ xr: { isSessionSupported: () => new Promise(() => {}) }, Layer: class {}, renderer, supportWait: 20, onNote: () => notes++ });
  assert.equal(v.support.step, 'asking');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(v.support.step, 'silent');
  assert.match(v.support.detail, /has not answered after 0\.02 s|has not answered after/);
  assert.ok(notes >= 1, 'the page was not told');
  // an answer that comes later still counts
  let late;
  const w = createVr({ xr: { isSessionSupported: () => new Promise((r) => (late = r)) }, Layer: class {}, renderer, supportWait: 10, onNote: () => notes++ });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(w.support.step, 'silent');
  late(true);
  assert.equal(await w.supported, true);
  assert.equal(w.support.step, 'ok');
  // an onNote that throws does not stop the check
  const x = createVr({ xr: { isSessionSupported: () => Promise.resolve(false) }, Layer: class {}, renderer, onNote: () => { throw new Error('page'); } });
  const was = globalThis.reportError;
  let reported = 0;
  globalThis.reportError = () => reported++;
  try {
    assert.equal(await x.supported, false);
    await settle();
  } finally {
    globalThis.reportError = was;
  }
  assert.equal(x.support.step, 'headset');
  assert.equal(reported, 1);
});

test('supported: a failed question is told without its trailing full stop', async () => {
  const renderer = { supported: true, gl: {}, canvas: new EventTarget(), lost: false };
  const v = createVr({ xr: { isSessionSupported: () => Promise.reject(new Error('The headset is asleep.  ')) }, Layer: class {}, renderer });
  await v.supported;
  assert.equal(v.support.step, 'error');
  assert.match(v.support.detail, /The headset is asleep$/);
});

test('supported: a headset that said no while the page loaded is asked once more, at the first press on the page', async (t) => {
  // the page's window, as far as presses go
  const win = new EventTarget();
  globalThis.addEventListener = win.addEventListener.bind(win);
  globalThis.removeEventListener = win.removeEventListener.bind(win);
  t.after(() => {
    delete globalThis.addEventListener;
    delete globalThis.removeEventListener;
  });
  let answer = false;
  let asked = 0;
  const xr = new EventTarget();
  xr.isSessionSupported = () => {
    asked++;
    return Promise.resolve(answer);
  };
  const said = [];
  const renderer = { supported: true, gl: {}, canvas: new EventTarget(), lost: false };
  const vr = createVr({ xr, Layer: class {}, renderer, onSupport: (ok) => said.push(ok) });
  assert.equal(await vr.supported, false);
  await settle();
  answer = true; // the headset is ready now
  win.dispatchEvent(new Event('pointerdown'));
  await settle();
  assert.equal(asked, 2, 'asked again at the first press');
  assert.deepEqual(said, [true]);
  assert.equal(vr.support.step, 'ok');
  win.dispatchEvent(new Event('pointerdown'));
  win.dispatchEvent(new Event('keydown'));
  await settle();
  assert.equal(asked, 2, 'once only');
  // a key counts as a press too; a headset that said yes at once is not asked again
  const v2 = createVr({ xr, Layer: class {}, renderer, onSupport: (ok) => said.push(ok) });
  assert.equal(await v2.supported, true);
  await settle();
  win.dispatchEvent(new Event('keydown'));
  await settle();
  assert.equal(asked, 3);
  answer = false;
  const v3 = createVr({ xr, Layer: class {}, renderer, onSupport: (ok) => said.push(ok) });
  assert.equal(await v3.supported, false);
  await settle();
  win.dispatchEvent(new Event('keydown'));
  await settle();
  assert.equal(asked, 5, 'a key is a press as well');
  assert.deepEqual(said, [true, false]);
  // a devicechange already asked again: the press does not ask a third time
  const v4 = createVr({ xr, Layer: class {}, renderer, onSupport: (ok) => said.push(ok) });
  assert.equal(await v4.supported, false);
  await settle();
  xr.dispatchEvent(new Event('devicechange'));
  await settle();
  const before = asked;
  win.dispatchEvent(new Event('pointerdown'));
  await settle();
  assert.equal(asked, before, 'asked by the devicechange, not by the press as well');
});

test('supported: in a frame where the permission policy says no, WebXR is not touched at all; at the top of a tab the policy is not asked', async (t) => {
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let touched = 0;
  // shown inside a frame: the frame's window is not the top one
  globalThis.window = { top: {}, self: {} };
  t.after(() => delete globalThis.window);
  let allowed = false;
  const asked = [];
  const system = { isSessionSupported: () => Promise.resolve(true) };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    get: () => ({
      get xr() {
        touched++;
        return system;
      },
    }),
  });
  globalThis.document = {
    featurePolicy: {
      allowsFeature(name) {
        asked.push(name);
        return allowed;
      },
    },
  };
  t.after(() => {
    delete globalThis.document;
    if (nav) Object.defineProperty(globalThis, 'navigator', nav);
    else delete globalThis.navigator;
  });
  // xr left out: vr.js looks for navigator.xr itself, and only when it needs it
  const a = rig({ xr: undefined });
  assert.equal(await a.vr.supported, false);
  assert.deepEqual(asked, ['xr-spatial-tracking']);
  assert.equal(touched, 0, 'navigator.xr was never read');
  assert.equal(a.vr.support.step, 'frame');
  // the same policy answer at the top of a tab: not asked, and the headset is
  // (a browser that answers the policy wrongly cannot hide the button)
  const self = {};
  globalThis.window = { top: self, self };
  const top = rig({ xr: undefined });
  assert.equal(await top.vr.supported, true, 'at the top of a tab: asked, and supported');
  assert.deepEqual(asked, ['xr-spatial-tracking'], 'the policy was asked at the top of a tab');
  assert.equal(touched, 1);
  assert.equal(top.vr.support.step, 'ok');
  // a frame whose parent cannot even be compared counts as a frame
  globalThis.window = {
    self,
    get top() {
      throw new Error('blocked');
    },
  };
  assert.equal(await rig({ xr: undefined }).vr.supported, false);
  assert.equal(touched, 1);
  globalThis.window = { top: {}, self: {} };
  touched = 0;
  allowed = true;
  const b = rig({ xr: undefined });
  assert.equal(await b.vr.supported, true, 'allowed: asked, and supported');
  assert.equal(touched, 1);
  // no featurePolicy at all (Firefox, Safari): asked as well
  globalThis.document = {};
  assert.equal(await rig({ xr: undefined }).vr.supported, true);
  // the press uses the same navigator.xr, and the browser's own layer class
  const c = rig({ xr: undefined, Layer: undefined });
  assert.equal(await c.vr.supported, false, 'no XRWebGLLayer in this browser');
  globalThis.XRWebGLLayer = c.Layer;
  t.after(() => delete globalThis.XRWebGLLayer);
  const d = rig({ xr: undefined, Layer: undefined });
  assert.equal(await d.vr.supported, true);
  system.requestSession = (...args) => d.xr.requestSession(...args);
  d.vr.toggle();
  await settle();
  assert.equal(d.vr.state, 'on');
  assert.equal(c.layers.length, 1, 'a layer of the class the browser has');
  delete system.requestSession;
  d.vr.toggle();
  await settle();
  d.vr.toggle(); // no requestSession there: a failed start, not an error thrown at the press
  await settle();
  assert.equal(d.vr.state, 'off');
  assert.equal(d.vr.notice, 'VR did not start: the headset did not open a session.');
});

test('entering: the steps in order, with what each is given', async () => {
  const r = rig();
  assert.equal(r.vr.state, 'off');
  assert.equal(r.vr.input.card, '');
  r.vr.toggle();
  assert.equal(r.vr.state, 'entering', 'at once');
  assert.deepEqual(r.asked, [['immersive-vr']], 'the session is asked for inside the press, with no optional features');
  assert.deepEqual(r.page.changes, ['entering']);
  await settle();
  assert.equal(r.vr.state, 'on');
  assert.deepEqual(r.log, ['requestSession', 'makeXRCompatible', 'Layer', 'updateRenderState', 'requestReferenceSpace local', 'xrBegin']);
  const s = r.sessions[0];
  const layer = r.layers[0];
  assert.equal(layer.session, s);
  assert.equal(layer.gl, r.gl);
  assert.deepEqual(layer.init, { antialias: true, depth: true, stencil: true, alpha: false });
  assert.equal(layer.fixedFoveation, 0, 'no foveation: there is text to read');
  assert.deepEqual(s.renderState, { baseLayer: layer, depthNear: 0.05, depthFar: 400 });
  assert.equal(s.queue.length, 1, 'one frame is asked for');
  assert.deepEqual(r.page.changes, ['entering', 'on']);
  assert.equal(r.vr.visibility, 'visible');
  assert.equal(r.vr.notice, '');
  assert.equal(r.vr.input.card, 'seat', 'the card is up');
  assert.equal(r.vr.input.paused, true);
  assert.equal(r.page.ticks, 0, 'nothing runs before the headset\'s first frame');
});

test('a layer without the foveation property is left alone', async () => {
  class Plain {
    constructor() {
      this.framebuffer = {};
    }
    getViewport() {
      return { x: 0, y: 0, width: 10, height: 10 };
    }
  }
  const r = rig({ Layer: Plain });
  await r.enter();
  assert.equal(r.vr.state, 'on');
  r.show();
  assert.equal('fixedFoveation' in r.renderer.f, false);
});

test('a second press while starting is ignored, at every step', async () => {
  for (const step of ['session', 'compatible', 'space']) {
    const r = rig({ hold: [step] });
    r.vr.toggle();
    r.vr.toggle();
    await settle();
    r.vr.toggle();
    assert.equal(r.vr.state, 'entering', step);
    assert.equal(r.asked.length, 1, `${step}: one session asked for`);
    r.gates[step].resolve();
    await settle();
    assert.equal(r.vr.state, 'on', step);
    assert.equal(r.asked.length, 1);
    assert.equal(r.sessions[0].endCalls, 0, 'and the presses did not end it');
    assert.deepEqual(r.page.changes, ['entering', 'on']);
  }
});

test('the session ending during each wait of the start', async () => {
  // while the context is made compatible
  let r = rig({ hold: ['compatible'] });
  r.vr.toggle();
  await settle();
  r.sessions[0].shutdown();
  await settle();
  assert.equal(r.vr.state, 'off', 'back at once, the wait still open');
  assert.equal(r.vr.notice, 'VR ended before it started.');
  r.gates.compatible.resolve();
  await settle();
  assert.equal(r.vr.state, 'off');
  assert.deepEqual(r.log, ['requestSession', 'makeXRCompatible'], 'no layer is made for a session that is over');
  assert.equal(r.sessions[0].endCalls, 0, 'and it is not ended a second time');
  assert.deepEqual(r.page.changes, ['entering', 'off: VR ended before it started.']);

  // while the reference space is asked for, the end heard before the answer
  r = rig({ hold: ['space'] });
  r.vr.toggle();
  await settle();
  r.sessions[0].shutdown();
  await settle();
  assert.equal(r.vr.state, 'off');
  r.gates.space.resolve();
  await settle();
  assert.equal(r.vr.state, 'off');
  assert.equal(r.log.includes('xrBegin'), false, 'the renderer never heard of it');
  assert.deepEqual(r.page.changes, ['entering', 'off: VR ended before it started.']);

  // ... and the answer coming first, the end right behind it: on for a moment, then off
  r = rig({ hold: ['space'] });
  r.vr.toggle();
  await settle();
  r.sessions[0].shutdown();
  r.gates.space.resolve();
  await settle();
  assert.equal(r.vr.state, 'off');
  assert.deepEqual(r.log.slice(-2), ['xrBegin', 'xrEnd'], 'what was begun is ended');
  assert.deepEqual(r.page.changes, ['entering', 'on', `off: Left VR. The run is as you left it.`]);
  assert.equal(r.sessions[0].late, 1, 'the frame asked of the ended session never comes');
  assert.equal(r.page.ticks, 0);

  // while the lost context is waited for
  const o = { onCompatible: (renderer) => (renderer.lost = true) };
  r = rig(o);
  r.vr.toggle();
  await settle();
  assert.equal(r.vr.state, 'entering', 'waiting for the context');
  r.sessions[0].shutdown();
  await settle();
  assert.equal(r.vr.state, 'off');
  r.renderer.lost = false;
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(r.vr.state, 'off');
  assert.equal(r.layers.length, 0);

  // each of them can be entered again
  o.onCompatible = null;
  r.vr.toggle();
  await settle();
  assert.equal(r.vr.state, 'on');
});

test('each step of the start failing: the session is ended, the page is back, a note says why', async () => {
  const cases = [
    ['session', 'VR did not start: the headset did not open a session.'],
    ['compatible', 'VR did not start: the graphics could not be made ready for the headset.'],
    ['layer', 'VR did not start: the headset’s picture could not be set up.'],
    ['renderState', 'VR did not start: the headset’s picture could not be set up.'],
    ['space', 'VR did not start: the headset gave no tracking space.'],
    ['begin', 'VR did not start: the driver’s view could not start.'],
  ];
  for (const [step, text] of cases) {
    const r = rig({ fail: [step] });
    r.vr.toggle();
    await settle();
    assert.equal(r.vr.state, 'off', step);
    assert.equal(r.vr.notice, text);
    assert.deepEqual(r.page.changes, ['entering', `off: ${text}`], `${step}: the page hears of each change once`);
    assert.match(r.vr.info().lastError, /refused/, `${step}: the error itself is kept for the hook`);
    if (step === 'session') assert.equal(r.sessions.length, 0);
    else {
      assert.equal(r.sessions[0].ended, true, `${step}: its own session is ended`);
      assert.equal(r.sessions[0].endCalls, 1);
    }
    assert.equal(r.log.includes('xrEnd'), step === 'begin', `${step}: the renderer is put back only if it was begun`);
    assert.equal(r.vr.input.card, '');
    assert.equal(r.vr.input.paused, false, 'the keys drive');
    assert.equal(r.page.ticks, 0);
  }
});

test('a failed start waits for its session to be over before the button is back', async () => {
  const r = rig({ fail: ['layer'] });
  r.vr.toggle();
  // let the steps run, but not the end event's own turn
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(r.sessions[0].ended, true, 'end() was called');
  assert.equal(r.vr.state, 'entering', 'not off before the session says it has ended');
  r.vr.toggle();
  assert.equal(r.asked.length, 1, 'so a press now cannot ask for a second session too early');
  await settle();
  assert.equal(r.vr.state, 'off');
});

test('a failed start whose session never says it has ended gives up waiting after a second', async () => {
  const r = rig({ fail: ['space'] });
  r.vr.toggle();
  await settle();
  const s = r.sessions[0];
  assert.equal(r.vr.state, 'off', 'the usual case: the end is heard at once');
  // the same with a session that swallows its end
  const q = rig({ fail: ['space'], swallowEnd: true });
  const t0 = performance.now();
  q.vr.toggle();
  await settle();
  assert.equal(q.sessions[0].endCalls, 1);
  assert.equal(q.vr.state, 'entering');
  while (q.vr.state === 'entering' && performance.now() - t0 < 3000) await new Promise((done) => setTimeout(done, 20));
  assert.equal(q.vr.state, 'off');
  assert.ok(performance.now() - t0 >= 990, 'after a second');
  assert.equal(q.vr.notice, 'VR did not start: the headset gave no tracking space.');
  assert.equal(s.endCalls, 1);
});

test('a context without makeXRCompatible (made compatible from the start) is taken as it is', async () => {
  const r = rig();
  delete r.gl.makeXRCompatible;
  await r.enter();
  assert.deepEqual(r.log, ['requestSession', 'Layer', 'updateRenderState', 'requestReferenceSpace local', 'xrBegin']);
});

test('after a failed start, the next press starts cleanly', async () => {
  const fail = new Set(['compatible']);
  const r = rig({ fail });
  r.vr.toggle();
  await settle();
  assert.equal(r.vr.state, 'off');
  fail.clear();
  r.vr.toggle();
  assert.equal(r.vr.notice, '', 'the note goes with the new press');
  await settle();
  assert.equal(r.vr.state, 'on');
  assert.equal(r.sessions.length, 2);
  assert.equal(r.sessions[1].ended, false);
  r.show();
  assert.equal(r.page.ticks, 1);
});

test('pressing again while on ends the session; the state changes when it says it has ended', async () => {
  const r = rig();
  const s = await r.enter();
  r.show();
  r.vr.toggle();
  assert.equal(s.endCalls, 1);
  assert.equal(r.vr.state, 'on', 'not before the end event');
  r.vr.toggle(); // a second press while it ends: end() refuses, nobody hears of it
  await settle();
  assert.equal(r.vr.state, 'off');
  assert.equal(r.vr.notice, 'Left VR. The run is as you left it.');
  assert.equal(r.vr.visibility, null);
  assert.deepEqual(r.log.slice(-2), ['xrDraw', 'xrEnd']);
  assert.equal(r.log.filter((l) => l === 'xrEnd').length, 1);
  assert.deepEqual(r.page.changes, ['entering', 'on', 'off: Left VR. The run is as you left it.']);
});

test('the headset ending the session: the same way back', async () => {
  const r = rig();
  const s = await r.enter();
  r.pick('left');
  r.pick('right');
  r.show();
  r.press('right', 0, 1);
  r.show();
  s.shutdown();
  await settle();
  assert.equal(r.vr.state, 'off');
  assert.equal(r.vr.notice, 'Left VR. The run is as you left it.');
  assert.deepEqual([r.vr.input.throttle, r.vr.input.stick, r.vr.input.grab, r.vr.input.card, r.vr.input.paused, r.vr.input.yaw], [0, 0, false, '', false, 0], 'controller input is released');
  assert.equal(s.endCalls, 0);
  // an end heard twice changes nothing more, also once the next session runs
  const changes = r.page.changes.length;
  s.dispatchEvent(new Event('end'));
  assert.equal(r.page.changes.length, changes);
  assert.equal(r.vr.notice, 'Left VR. The run is as you left it.');
  await r.enter();
  s.dispatchEvent(new Event('end'));
  assert.equal(r.vr.state, 'on');
  assert.equal(r.log.filter((l) => l === 'xrEnd').length, 1);
});

test('a session that never delivers a frame', async () => {
  const r = rig();
  const s = await r.enter();
  await settle(10);
  assert.equal(r.vr.state, 'on', 'it waits: the headset may not be on the head');
  assert.equal(r.page.ticks, 0);
  assert.equal(s.queue.length, 1, 'one frame asked for, not more');
  assert.equal(r.vr.info().frames, 0);
  r.vr.toggle();
  await settle();
  assert.equal(r.vr.state, 'off');
  assert.equal(r.log.filter((l) => l === 'xrEnd').length, 1);
});

test('a frame: asked for again first, then the input, the simulation, the picture', async () => {
  const r = rig();
  const s = await r.enter();
  const order = [];
  r.page.onTick = () => order.push(`tick with ${s.queue.length} frame asked for`);
  const draw = r.renderer.xrDraw;
  r.renderer.xrDraw = (f) => {
    order.push(`draw after ${r.page.fills} fill`);
    return draw(f);
  };
  assert.equal(r.show(), 1);
  assert.deepEqual(order, ['tick with 1 frame asked for', 'draw after 1 fill']);
  assert.equal(s.queue.length, 1);
  for (let i = 0; i < 9; i++) assert.equal(r.show(), 1, 'one callback a frame');
  assert.equal(r.page.ticks, 10);
  assert.equal(r.page.fills, 10);
  assert.equal(r.vr.info().frames, 10);
  assert.equal(r.vr.info().drawn, 10);
  assert.equal(r.vr.info().stencil, 8);
  assert.ok(Math.abs(r.page.now - performance.now()) < 1000, 'tick is given the page\'s own clock');
});

test('a frame: each view is copied, however many there are', async () => {
  const r = rig();
  await r.enter();
  r.head = { position: [0.2, 1.6, -0.4], q: quat(30 * DEG, -10 * DEG) };
  r.show();
  const f = r.renderer.f;
  assert.equal(f.framebuffer, r.layers[0].framebuffer);
  assert.equal(f.views.length, 2);
  assert.deepEqual([f.views[0].x, f.views[0].y, f.views[0].w, f.views[0].h], [0, 0, 640, 700]);
  assert.deepEqual([f.views[1].x, f.views[1].y, f.views[1].w, f.views[1].h], [640, 0, 640, 700]);
  const hm = matFrom(r.head.position, r.head.q);
  for (let i = 0; i < 2; i++) {
    const v = f.views[i];
    assert.ok(v.projection instanceof Float32Array && v.eyeToRef instanceof Float32Array);
    // the frame's own arrays are spoiled by now: these are copies
    const want = mul(hm, matFrom([i ? 0.0315 : -0.0315, 0, 0], quat(0, 0)));
    for (let k = 0; k < 16; k++) near(v.eyeToRef[k], want[k], 1e-6, `view ${i} eyeToRef[${k}]`);
    const proj = F.perspective(1.6, 0.9, 0.05, 400);
    for (let k = 0; k < 16; k++) near(v.projection[k], k === 8 ? (i ? 0.1 : -0.1) : proj[k], 1e-6, `view ${i} projection[${k}], unchanged`);
  }
  const first = f.views[0];
  r.show();
  assert.equal(r.renderer.f, f, 'the same object every frame');
  assert.equal(f.views[0], first, 'and the same views');
  // one view (a flat headset), then three
  r.head = { ...r.head, offsets: [0] };
  r.show();
  assert.equal(f.views.length, 1);
  r.head = { ...r.head, offsets: [-0.03, 0.03, 0] };
  r.show();
  assert.equal(f.views.length, 3);
  assert.equal(f.views[2].x, 1280);
  assert.equal(r.renderer.frames[r.renderer.frames.length - 1].views, 3);
  // f has every field the renderer is promised
  assert.deepEqual(Object.keys(f).sort(), ['fade', 'framebuffer', 'hands', 'hud', 'model', 'refToCar', 'views']);
  assert.deepEqual(Object.keys(f.model).sort(), ['done', 'gear', 'now', 'pose', 'reading', 'state', 'steer']);
  assert.deepEqual(Object.keys(f.hud).sort(), ['auto', 'bumps', 'card', 'clearText', 'clearZone', 'debug', 'gear', 'hold', 'holdFor', 'lamp', 'legend', 'map', 'moves', 'out', 'progress', 'result', 'status', 'timeText', 'turnedDeg']);
  assert.deepEqual(f.hands.map((h) => h.handedness), ['left', 'right']);
});

test('no viewer pose: the simulation goes on, nothing is drawn', async () => {
  const r = rig();
  await r.enter();
  r.show();
  r.head = null; // tracking lost
  for (let i = 0; i < 5; i++) r.show();
  assert.equal(r.page.ticks, 6);
  assert.equal(r.page.fills, 1);
  assert.equal(r.log.filter((l) => l === 'xrDraw').length, 1);
  assert.equal(r.vr.state, 'on');
  r.head = { position: [0, 0, 0], q: quat(0, 0) };
  r.show();
  assert.equal(r.log.filter((l) => l === 'xrDraw').length, 2);
  // a lost context: no drawing either, while the session is being ended
  r.renderer.lost = true;
  r.show();
  assert.equal(r.log.filter((l) => l === 'xrDraw').length, 2);
});

test('the seat: the first pose puts the driver\'s eye at the head; a trigger anchors it for good', async (t) => {
  let ms = 50000;
  t.mock.method(performance, 'now', () => ms);
  for (const seat of ['left', 'right']) {
    const r = rig({ seat });
    const e = F.eyeLocal(CAR, seat);
    await r.enter();
    r.pick('left');
    r.pick('right');
    // the user stands, turned well away from where the headset's space looks
    r.head = { position: [0.5, 1.7, 0.3], q: quat(140 * DEG, -15 * DEG) };
    ms += 14;
    r.show();
    const f = r.renderer.f;
    let info = r.vr.info();
    assert.equal(info.anchor.state, 'provisional');
    assert.deepEqual(info.anchor.h0, [0.5, 1.7, 0.3]);
    let at = apply(f.refToCar, r.head.position);
    for (let i = 0; i < 3; i++) near(at[i], [e.x, e.y, e.z][i], 1e-5, `${seat}: the head is at the driver\'s eye`);
    assert.equal(r.vr.input.anchoredAt, ms, 'the page is told when, for the dip of the view');
    assert.ok(r.renderer.frames[0].card, 'and the card is handed to the renderer');
    assert.equal(r.renderer.frames[0].card.kind, 'seat');
    // they sit down and look ahead; the anchor waits for the trigger
    r.head = { position: [0.1, 1.2, -0.3], q: quat(20 * DEG, 0) };
    ms += 14;
    r.show();
    assert.deepEqual(r.vr.info().anchor.h0, [0.5, 1.7, 0.3]);
    near(r.vr.input.yaw, -120 * DEG, 1e-6, 'the head\'s yaw from the anchor');
    r.press('right', 0, 1);
    ms += 14;
    r.show();
    info = r.vr.info();
    assert.equal(info.anchor.state, 'taken');
    assert.deepEqual(info.anchor.h0, [0.1, 1.2, -0.3].map(Math.fround).map((v, i) => [0.1, 1.2, -0.3][i]));
    near(info.anchor.psi0, 20 * DEG, 1e-9, 'heading');
    assert.equal(info.card, '');
    assert.equal(r.vr.input.anchoredAt, ms);
    assert.equal(r.vr.input.yaw, 0);
    // the frame the seat is taken in is already drawn from it
    at = apply(f.refToCar, [0.1, 1.2, -0.3]);
    for (let i = 0; i < 3; i++) near(at[i], [e.x, e.y, e.z][i], 1e-5, `${seat}: the seat`);
    const ahead = apply(f.refToCar, apply(matFrom(r.head.position, r.head.q), [0, 0, -2]));
    near(ahead[0], e.x + 2, 1e-5, 'looking ahead is looking along the car');
    near(ahead[1], e.y, 1e-5, 'not to a side');
    assert.equal(r.renderer.frames[r.renderer.frames.length - 1].card, null, 'the card is gone from that frame on');
    assert.equal(r.vr.input.throttle, 0, 'and the pull does not drive');
  }
});

test('the seat: a guessed head position is drawn from but not anchored to', async (t) => {
  let ms = 1000;
  t.mock.method(performance, 'now', () => ms);
  const r = rig();
  await r.enter();
  r.head = { position: [3, 1, 3], q: quat(1, 0), emulated: true };
  for (let i = 0; i < 10; i++) {
    ms += 100;
    r.show();
  }
  assert.equal(r.vr.info().anchor.state, 'none');
  assert.equal(r.page.ticks, 10);
  assert.equal(r.page.fills, 0, 'nothing to draw from yet');
  // tracking arrives
  r.head = { position: [0, 1.2, 0], q: quat(0, 0), emulated: false };
  ms += 14;
  r.show();
  assert.equal(r.vr.info().anchor.state, 'provisional');
  assert.equal(r.page.fills, 1);
  // and is lost again: still drawn, from the anchor there is
  r.head = { position: [0, 1.2, 0], q: quat(0.5, 0), emulated: true };
  ms += 14;
  r.show();
  assert.equal(r.page.fills, 2);
  assert.deepEqual(r.vr.info().anchor.h0, [0, 1.2, 0]);
  // a trigger now takes no seat
  r.pick('left');
  r.pick('right');
  ms += 14;
  r.show();
  r.press('left', 0, 1);
  ms += 14;
  r.show();
  assert.equal(r.vr.input.card, 'seat');
  // a headset that only ever guesses: two seconds on, that is the seat
  ms += 2000;
  r.show();
  assert.equal(r.vr.input.card, '');
  assert.equal(r.vr.info().anchor.state, 'taken');
});

test('controls reach the page: the stick, the triggers, the buttons', async (t) => {
  let ms = 1000;
  t.mock.method(performance, 'now', () => ms);
  const r = rig();
  await r.drive();
  const frame = (dt = 14) => {
    ms += dt;
    r.show();
  };
  r.hands.left.gamepad.axes[2] = -1;
  frame();
  assert.deepEqual(r.page.calls, ['takeControl false']);
  assert.equal(r.vr.input.stick, 1);
  r.hands.left.gamepad.axes[2] = undefined; // a hole in the axes reads as the middle
  r.press('right', 0, 1);
  frame();
  assert.deepEqual(r.page.calls, ['takeControl false', 'takeControl true']);
  assert.equal(r.vr.input.throttle, 1);
  assert.equal(r.vr.input.stick, 0);
  r.press('left', 0, 0.7);
  frame();
  assert.equal(r.vr.input.throttle, 0, 'both triggers: the brakes');
  r.press('left', 0, 0);
  r.press('right', 0, 0);
  r.press('left', 3, 1);
  frame();
  assert.equal(r.page.calls.pop(), 'centre');
  r.press('left', 3, 0);
  // A, held
  r.press('right', 4, 1);
  frame();
  for (let i = 0; i < 3; i++) frame(100);
  near(r.renderer.frames[r.renderer.frames.length - 1].hold, 0.5, 1e-9, 'the ring is handed to the renderer');
  assert.equal(r.vr.input.holdFor, 'undo');
  for (let i = 0; i < 4; i++) frame(100);
  assert.equal(r.page.calls.pop(), 'undo');
  r.press('right', 4, 0);
  // B, held
  r.press('right', 5, 1);
  for (let i = 0; i < 8; i++) frame(100);
  assert.equal(r.page.calls.pop(), 'restart');
  r.press('right', 5, 0);
  // X
  r.press('left', 4, 1);
  frame();
  assert.equal(r.page.calls.pop(), 'solveOrWatch');
  r.press('left', 4, 0);
  r.page.drive.busy = true;
  frame(500);
  r.press('left', 4, 1);
  frame();
  assert.equal(r.page.calls.pop(), 'stop');
  assert.deepEqual(r.page.calls, ['takeControl false', 'takeControl true', 'takeControl true'], 'and nothing else was called');
  // Y, then A and B on the card
  r.press('left', 5, 1);
  frame();
  assert.equal(r.vr.input.card, 'seat');
  assert.equal(r.vr.input.paused, true);
  r.press('right', 4, 1);
  frame();
  assert.equal(r.page.calls.pop(), 'toggleSound');
  assert.equal(r.sessions[0].endCalls, 0);
  r.press('right', 5, 1);
  frame();
  assert.equal(r.sessions[0].endCalls, 1, 'B on the card leaves VR');
  assert.equal(r.vr.state, 'on', 'the state changes when the session has ended, not in a frame');
  await settle();
  assert.equal(r.vr.state, 'off');
  assert.equal(r.vr.notice, 'Left VR. The run is as you left it.');
});

test('a trigger held across a restart does not drive: the page\'s release() from inside its own action', async (t) => {
  let ms = 1000;
  t.mock.method(performance, 'now', () => ms);
  const r = rig({ releaseOn: ['restart', 'solveOrWatch'] });
  await r.drive();
  const frame = (dt = 14) => {
    ms += dt;
    r.show();
  };
  r.press('right', 0, 1);
  frame();
  assert.equal(r.vr.input.throttle, 1);
  r.press('right', 5, 1); // B
  let seenByTick = [];
  r.page.onTick = () => seenByTick.push(r.vr.input.throttle);
  for (let i = 0; i < 50; i++) frame(14);
  assert.ok(r.page.calls.includes('restart'));
  const at = seenByTick.indexOf(0);
  assert.equal(at, 43, 'driving until the hold is done');
  assert.ok(seenByTick.slice(at).every((v) => v === 0), 'from the very frame of the restart the simulation sees no throttle');
  r.press('right', 5, 0);
  r.press('right', 0, 0);
  frame();
  r.press('right', 0, 1);
  frame();
  assert.equal(r.vr.input.throttle, 1, 'let go and pulled again');
  // vr.release() from outside a frame (a key on the keyboard restarts)
  r.vr.release();
  assert.equal(r.vr.input.throttle, 0);
  frame();
  assert.equal(r.vr.input.throttle, 0);
  // vr.release('wheel') leaves a driving trigger alone
  r.press('right', 0, 0);
  frame();
  r.press('right', 0, 1);
  frame();
  r.vr.release('wheel');
  frame();
  assert.equal(r.vr.input.throttle, 1);
});

test('the wheel through the session: grips are taken into the car, the hands are handed to the renderer', async () => {
  const r = rig();
  await r.drive();
  const f = r.renderer.f;
  const grip = r.hands.right.gripSpace.grip;
  grip.position = refPoint(wheelPoint(0));
  r.show();
  assert.equal(f.hands[1].nearRim, true, 'the rim lights up');
  assert.equal(f.hands[0].nearRim, false);
  assert.ok(f.hands[1].gripToRef instanceof Float32Array);
  for (let i = 0; i < 3; i++) near(f.hands[1].gripToRef[12 + i], grip.position[i], 1e-6, 'the grip pose, copied');
  r.press('right', 1, 1);
  r.show();
  assert.equal(f.hands[1].grabbing, true);
  assert.equal(r.vr.input.grab, true);
  assert.deepEqual(r.page.calls, ['takeControl false']);
  assert.deepEqual(r.pulses, [{ hand: 'right', value: 0.3, ms: 20 }], 'the grab is felt');
  for (let d = 1; d <= 45; d++) {
    grip.position = refPoint(wheelPoint(d * DEG));
    r.show();
  }
  near(r.vr.input.wheel, 45, 1e-3, 'an eighth of a turn to the left');
  near(r.vr.input.steerTarget, (45 / 270) * CAR.maxSteer, 1e-5, 'steers left');
  near(f.hands[1].theta, 45 * DEG, 1e-4, 'the hand is drawn there');
  assert.equal(r.vr.info().wheel, r.vr.input.wheel);
  // the option off: the page says so through getDrive
  r.page.drive.grab = false;
  r.show();
  assert.equal(r.vr.input.grab, false);
  // a controller put down: its hand is no longer drawn
  r.sessions[0].inputSources = [r.hands.left];
  r.show();
  assert.equal(f.hands[1].gripToRef, null);
  assert.equal(r.vr.info().controllers, 1);
  // one whose pose is not known
  r.hands.left.gripSpace.grip = null;
  r.show();
  assert.equal(f.hands[0].gripToRef, null);
});

test('haptics: sent to the controllers that have them, and a failing one breaks nothing', async () => {
  const r = rig();
  await r.drive();
  r.vr.buzz('bump', 0.5);
  r.vr.buzz('found');
  r.vr.buzz('grab', 'left'); // not the page's to send
  assert.deepEqual(r.pulses, [], 'sent with the next frame');
  r.show();
  assert.equal(r.pulses.length, 4);
  near(r.pulses[0].value, 0.7, 1e-12, 'a bump at half the top speed');
  assert.deepEqual([r.pulses[0].hand, r.pulses[0].ms, r.pulses[1].hand], ['left', 100, 'right']);
  assert.deepEqual(r.pulses.slice(2), [{ hand: 'left', value: 0.5, ms: 40 }, { hand: 'right', value: 0.5, ms: 40 }]);
  r.show();
  assert.equal(r.pulses.length, 4, 'once');
  assert.equal(r.vr.info().pulses, 4);
  // no actuators, an actuator that throws, one whose promise rejects
  delete r.hands.left.gamepad.hapticActuators;
  r.hands.right.gamepad.hapticActuators = [
    {
      pulse() {
        throw new Error('no');
      },
    },
  ];
  r.vr.buzz('bump', 1);
  r.show();
  r.hands.right.gamepad.hapticActuators = [{ pulse: () => Promise.reject(new Error('no')) }];
  r.vr.buzz('bump', 1);
  r.show();
  r.hands.right.gamepad.hapticActuators = [{}];
  r.vr.buzz('bump', 1);
  r.show();
  await settle();
  assert.equal(r.vr.state, 'on');
  assert.equal(r.vr.info().lastError, '');
  // outside a session nothing is kept for later
  r.vr.toggle();
  await settle();
  r.vr.buzz('bump', 1);
  r.hands = {};
  await r.drive();
  r.show();
  assert.deepEqual(r.pulses, []);
});

test('three frames in a row that throw end the session, with the error on the status line', async () => {
  const r = rig();
  const s = await r.enter();
  r.page.tickThrows = 2;
  r.show();
  r.show();
  assert.equal(s.queue.length, 1, 'a frame that throws does not stop the loop');
  assert.equal(r.vr.info().lastError, 'tick broke');
  r.show(); // a good one: the count starts again
  r.page.tickThrows = 2;
  r.show();
  r.show();
  r.show();
  assert.equal(s.endCalls, 0, 'two, a good one, two: not three in a row');
  r.page.tickThrows = 5;
  r.show();
  r.show();
  assert.equal(s.endCalls, 0);
  r.show();
  assert.equal(s.endCalls, 1, 'the third ends it');
  assert.equal(r.vr.state, 'on');
  await settle();
  assert.equal(r.vr.state, 'off');
  assert.equal(r.vr.notice, 'VR stopped after an error: tick broke');
  assert.equal(r.vr.info().lastError, 'tick broke');
  assert.equal(r.log.filter((l) => l === 'xrEnd').length, 1);
  // the same for a renderer that throws, and the page can go in again after
  const d = rig({ drawThrows: true });
  await d.enter();
  for (let i = 0; i < 3; i++) d.show();
  await settle();
  assert.equal(d.vr.state, 'off');
  assert.equal(d.vr.notice, 'VR stopped after an error: draw broke');
  d.vr.toggle();
  await settle();
  assert.equal(d.vr.state, 'on');
  assert.equal(d.vr.notice, '');
});

test('entering again in the same page: a new session from nothing', async () => {
  const r = rig();
  await r.drive();
  r.press('right', 0, 1);
  r.show();
  r.show();
  assert.equal(r.vr.input.throttle, 1);
  assert.equal(r.vr.info().frames, 5);
  r.vr.toggle();
  await settle();
  assert.equal(r.vr.state, 'off');
  assert.equal(r.vr.input.throttle, 0);
  r.vr.toggle();
  await settle();
  assert.equal(r.vr.state, 'on');
  assert.equal(r.sessions.length, 2);
  assert.equal(r.layers.length, 2);
  assert.equal(r.layers[1].session, r.sessions[1]);
  const info = r.vr.info();
  assert.equal(info.frames, 0);
  assert.equal(info.card, 'seat', 'the card again');
  assert.equal(info.anchor.state, 'none', 'and a seat to take');
  assert.equal(r.vr.notice, '');
  // the old session's callbacks do nothing any more
  assert.equal(r.show(r.sessions[0]), 0);
  r.hands = {};
  r.head = { position: [1, 1, 1], q: quat(0, 0) };
  r.pick('left');
  r.pick('right');
  r.press('right', 0, 1); // still pulled from the session before
  r.show(r.sessions[1]);
  r.show(r.sessions[1]);
  assert.equal(r.vr.input.card, 'seat');
  assert.deepEqual(r.vr.info().anchor.h0, [1, 1, 1]);
  assert.deepEqual(r.log.filter((l) => l === 'xrBegin' || l === 'xrEnd'), ['xrBegin', 'xrEnd', 'xrBegin']);
  assert.deepEqual(r.page.changes, ['entering', 'on', 'off: Left VR. The run is as you left it.', 'entering', 'on']);
});

test('context loss: while on it ends the session', async () => {
  const r = rig();
  const s = await r.enter();
  r.show();
  r.renderer.lost = true;
  r.renderer.canvas.dispatchEvent(new Event('webglcontextlost'));
  assert.equal(s.endCalls, 1);
  await settle();
  assert.equal(r.vr.state, 'off');
  assert.equal(r.vr.notice, 'VR stopped: the graphics context was lost.');
  // while off it is none of this module's business
  r.renderer.canvas.dispatchEvent(new Event('webglcontextlost'));
  await settle();
  assert.equal(r.vr.state, 'off');
  assert.equal(s.endCalls, 1);
});

test('context loss: while starting it is waited out', async () => {
  // as on a computer with two graphics cards: making the context compatible
  // loses it, and the call returns before the renderer has rebuilt itself
  const r = rig({
    onCompatible(renderer) {
      renderer.lost = true;
      renderer.canvas.dispatchEvent(new Event('webglcontextlost'));
      setTimeout(() => (renderer.lost = false), 80);
    },
  });
  r.vr.toggle();
  await settle();
  assert.equal(r.vr.state, 'entering');
  assert.equal(r.layers.length, 0, 'no layer on a context that is not back');
  assert.equal(r.sessions[0].endCalls, 0, 'and the loss did not end the session');
  await new Promise((done) => setTimeout(done, 150));
  assert.equal(r.vr.state, 'on');
  assert.equal(r.layers.length, 1);
  r.show();
  assert.equal(r.page.ticks, 1);
});

test('context loss: one that does not come back in two seconds fails the start', async () => {
  const r = rig({ onCompatible: (renderer) => (renderer.lost = true) });
  const t0 = performance.now();
  r.vr.toggle();
  await new Promise((done) => setTimeout(done, 1900));
  assert.equal(r.vr.state, 'entering', 'still waiting at 1.9 s');
  while (r.vr.state === 'entering' && performance.now() - t0 < 4000) await new Promise((done) => setTimeout(done, 20));
  const took = performance.now() - t0;
  assert.equal(r.vr.state, 'off');
  assert.ok(took >= 1990 && took < 2600, `gave up after ${Math.round(took)} ms`);
  assert.equal(r.vr.notice, 'VR did not start: the graphics context did not come back.');
  assert.equal(r.sessions[0].ended, true);
  assert.equal(r.layers.length, 0);
});

test('visibility: blurred, the controls read as released; back, the triggers have to be let go', async () => {
  const r = rig();
  const s = await r.drive();
  r.press('right', 0, 1);
  r.hands.left.gamepad.axes[2] = 1;
  r.show();
  assert.equal(r.vr.input.throttle, 1);
  assert.equal(r.vr.input.stick, -1);
  const changes = r.page.changes.length;
  s.see('visible-blurred');
  assert.equal(r.vr.input.throttle, 0, 'at once, before any frame');
  assert.equal(r.vr.input.stick, 0);
  assert.equal(r.vr.input.paused, true, 'the autopilot waits');
  assert.equal(r.vr.visibility, 'visible-blurred');
  assert.equal(r.page.changes.length, changes + 1, 'the page is told');
  r.show();
  r.show();
  assert.equal(r.vr.input.throttle, 0);
  assert.equal(r.page.fills, 6, 'frames that come are still drawn');
  assert.equal(r.renderer.f.hands[1].gripToRef, null, 'without the hands');
  s.see('visible');
  assert.equal(r.vr.input.card, '', 'no card after the system menu');
  r.show();
  assert.equal(r.vr.input.paused, false);
  r.show();
  assert.equal(r.vr.input.throttle, 0, 'the trigger was held all along: it has to be let go');
  assert.equal(r.vr.input.stick, -1, 'the stick steers on');
  r.press('right', 0, 0);
  r.show();
  r.press('right', 0, 1);
  r.show();
  assert.equal(r.vr.input.throttle, 1);
  // a headset that changes the state without the event
  s.visibilityState = 'visible-blurred';
  r.show();
  assert.equal(r.vr.visibility, 'visible-blurred');
  assert.equal(r.vr.input.throttle, 0);
});

test('visibility: hidden and back brings the card, and a new provisional seat', async () => {
  const r = rig();
  const s = await r.drive();
  assert.equal(r.vr.info().anchor.state, 'taken');
  s.see('hidden'); // the headset is taken off: no frames
  assert.equal(r.vr.visibility, 'hidden');
  assert.equal(r.vr.input.paused, true);
  s.see('visible');
  assert.equal(r.vr.input.card, 'seat');
  assert.equal(r.vr.input.paused, true);
  // put back on somewhere else
  r.head = { position: [2, 1.5, 1], q: quat(-60 * DEG, 0) };
  r.show();
  const info = r.vr.info();
  assert.equal(info.anchor.state, 'provisional');
  assert.deepEqual(info.anchor.h0, [2, 1.5, 1]);
  assert.ok(r.renderer.frames[r.renderer.frames.length - 1].card);
});

test('visibility: hidden and back by way of visible-blurred brings the card too, and a new provisional seat', async () => {
  const r = rig();
  const s = await r.drive();
  assert.equal(r.vr.info().anchor.state, 'taken');
  s.see('hidden'); // the headset is taken off
  // put back on somewhere else: the picture shows a moment before the input is handed back
  r.head = { position: [2, 1.5, 1], q: quat(-60 * DEG, 0) };
  s.see('visible-blurred');
  r.show();
  assert.equal(r.vr.input.paused, true);
  assert.equal(r.vr.info().anchor.state, 'taken', 'nothing anchored while blurred');
  s.see('visible');
  assert.equal(r.vr.input.card, 'seat');
  assert.equal(r.vr.input.paused, true);
  r.show();
  const info = r.vr.info();
  assert.equal(info.anchor.state, 'provisional');
  assert.deepEqual(info.anchor.h0, [2, 1.5, 1]);
  // the seat taken again, the system menu after that is the menu only
  r.press('right', 0, 0);
  r.show();
  r.press('right', 0, 1);
  r.show();
  assert.equal(r.vr.input.card, '');
  assert.equal(r.vr.info().anchor.state, 'taken');
  s.see('visible-blurred');
  s.see('visible');
  assert.equal(r.vr.input.card, '', 'no card after the system menu');
  assert.equal(r.vr.info().anchor.state, 'taken');
  // nor in a new session, whatever the old one saw last
  s.see('hidden');
  r.vr.toggle();
  await settle();
  const s2 = await r.drive();
  s2.see('visible-blurred');
  s2.see('visible');
  assert.equal(r.vr.input.card, '', 'a new session: the menu only');
});

test('the reference space recentred: the card, and a new provisional seat', async () => {
  const r = rig();
  const s = await r.drive();
  s.space.dispatchEvent(new Event('reset'));
  assert.equal(r.vr.input.card, 'seat');
  assert.equal(r.vr.input.paused, true);
  r.head = { position: [0, 0, 0], q: quat(0, 0) };
  r.show();
  assert.equal(r.vr.info().anchor.state, 'provisional');
  // Y brings the card up too, and keeps the seat where it is until the trigger
  r.press('right', 0, 1);
  r.show();
  r.press('right', 0, 0);
  r.show();
  assert.equal(r.vr.info().anchor.state, 'taken');
  r.head = { position: [0.2, 0.1, 0], q: quat(0, 0) };
  r.press('left', 5, 1);
  r.show();
  assert.equal(r.vr.input.card, 'seat');
  assert.deepEqual(r.vr.info().anchor.h0, [0, 0, 0], 'no jump for a look at the card');
  // an old session's space says nothing to a new one
  r.vr.toggle();
  await settle();
  await r.drive();
  s.space.dispatchEvent(new Event('reset'));
  s.see('hidden');
  assert.equal(r.vr.input.card, '');
  assert.equal(r.vr.visibility, 'visible');
});

test('seat(): the keyboard takes the seat at the next frame, only while the card is up', async () => {
  const r = rig();
  await r.enter();
  r.head = { position: [0.3, 1.1, 0.2], q: quat(0.4, 0) };
  r.show();
  r.vr.seat();
  assert.equal(r.vr.input.card, 'seat', 'poses are only there in a frame');
  r.show();
  assert.equal(r.vr.input.card, '');
  assert.equal(r.vr.info().anchor.state, 'taken');
  assert.equal(r.vr.input.paused, false);
  // with the card down, and outside a session, it does nothing
  r.head = { position: [5, 5, 5], q: quat(0, 0) };
  r.vr.seat();
  r.show();
  assert.deepEqual(r.vr.info().anchor.h0.map((v) => Math.round(v * 10) / 10), [0.3, 1.1, 0.2]);
  r.vr.toggle();
  await settle();
  r.vr.seat();
  r.vr.release();
  assert.equal(r.vr.state, 'off');
});

test('the card without controllers asks for them', async (t) => {
  let ms = 1000;
  t.mock.method(performance, 'now', () => ms);
  const r = rig();
  await r.enter();
  r.show();
  assert.equal(r.renderer.frames[0].card.kind, 'seat');
  ms += 1500;
  r.show();
  assert.equal(r.vr.input.card, 'controllers');
  assert.match(r.renderer.frames[1].card.text, /^This needs two VR controllers/);
  // a tracked hand that pinches is no controller
  const s = r.sessions[0];
  s.inputSources = [{ handedness: 'right', gripSpace: {}, gamepad: { ...gamepad(1), buttons: [button(1)] } }, { handedness: 'left', gripSpace: {}, gamepad: { ...gamepad(1), buttons: [button(1)] } }];
  ms += 14;
  r.show();
  assert.equal(r.vr.input.card, 'controllers');
  assert.equal(r.vr.info().controllers, 0);
  s.inputSources = [];
  r.pick('right');
  r.pick('left');
  ms += 14;
  r.show();
  assert.equal(r.vr.input.card, 'seat');
  assert.equal(r.vr.info().controllers, 2);
});

test('the page\'s own callback throwing leaves the state whole, and is still heard', async (t) => {
  const r = rig();
  let thrown = 0;
  const loud = [];
  // node has no reportError: there the error goes to the console
  t.mock.method(console, 'error', (e) => loud.push(e.message));
  const vr = createVr({
    xr: r.xr,
    Layer: r.Layer,
    renderer: r.renderer,
    getCar: () => CAR,
    getSeat: () => 'left',
    tick() {},
    fill() {},
    actions: {},
    onChange() {
      thrown++;
      throw new Error('page broke');
    },
  });
  vr.toggle();
  await settle();
  assert.equal(vr.state, 'on');
  assert.equal(thrown, 2);
  vr.toggle();
  await settle();
  assert.equal(vr.state, 'off');
  assert.deepEqual(loud, ['page broke', 'page broke', 'page broke']);
  assert.equal(vr.info().lastError, 'page broke');
  // nothing given for actions, onChange and getDrive: frames still run
  const bare = createVr({ xr: r.xr, Layer: r.Layer, renderer: r.renderer, getCar: () => CAR, getSeat: () => 'right', tick() {}, fill() {} });
  bare.toggle();
  await settle();
  assert.equal(bare.state, 'on');
  r.show();
  r.show();
  assert.equal(bare.info().lastError, '');
  assert.equal(bare.info().frames, 2);
});

// The hand-over between the window's loop and the session's, as the page
// will have it: the window's callback runs always and does its work unless
// the state is 'on'; the session's does its work when it is. On a standalone
// headset the window's frames stop while a session exists.
test('the two loops: one body a frame, whatever the order of events', async () => {
  for (const standalone of [true, false]) {
    for (const [name, script, o] of [
      ['enter, three frames, end', ['', 'press', '', '', '', 'end', '', '']],
      ['ended in the frame it was entered', ['', 'press end', '', '']],
      ['ended during the waits', ['', 'press', 'end', 'go', '', ''], { hold: ['space'] }],
      ['the end racing the last wait', ['', 'press', 'end go', '', ''], { hold: ['space'] }],
      ['enter, end, enter again at once', ['', 'press', '', 'end', 'press', '', 'end', '']],
      ['a session that never starts', ['', 'press', '', '', ''], { hold: ['compatible'] }],
      ['left by the button', ['', 'press', '', 'press', '', '']],
    ]) {
      const r = rig(o);
      const label = `${standalone ? 'standalone' : 'tethered'}: ${name}`;
      let bodies = [];
      r.page.onTick = () => bodies.push('X');
      const win = [];
      const raf = (cb) => win.push(cb);
      const frame = () => {
        raf(frame);
        if (r.vr.state === 'on') return;
        bodies.push('W');
      };
      raf(frame);
      const out = [];
      for (const events of script) {
        bodies = [];
        for (const e of events.split(' ').filter(Boolean)) {
          const s = r.sessions[r.sessions.length - 1];
          if (e === 'press') r.vr.toggle();
          else if (e === 'end') s.shutdown();
          else if (e === 'go') for (const g of Object.values(r.gates)) g.resolve();
          if (e === 'press') for (let i = 0; i < 30; i++) await Promise.resolve(); // the steps of the start, not the end's own turn
        }
        await settle();
        const s = r.sessions[r.sessions.length - 1];
        const running = !!s && !s.ended;
        if (!(standalone && running)) for (const cb of win.splice(0)) cb();
        if (running) r.show(s);
        assert.ok(bodies.length <= 1, `${label}: ${bodies.join('+')} in one frame`);
        assert.equal(win.length, 1, `${label}: one window callback pending`);
        if (bodies[0] === 'X') assert.equal(r.vr.state, 'on', label);
        out.push(bodies[0] || '-');
      }
      assert.equal(out[0], 'W', `${label}: the window's loop runs before`);
      assert.equal(out[out.length - 1], name === 'a session that never starts' && standalone ? '-' : 'W', `${label}: and after (${out.join(' ')})`);
      if (name === 'enter, three frames, end') assert.deepEqual(out, ['W', 'X', 'X', 'X', 'X', 'W', 'W', 'W'], label);
      if (name === 'ended during the waits') assert.equal(out.includes('X'), false, `${label}: the session's loop never ran`);
      for (const s of r.sessions) if (s.ended) assert.equal(r.show(s), 0, `${label}: nothing runs for an ended session`);
    }
  }
});

test('info(): what the test hook and the debug lines read', async (t) => {
  let ms = 1000;
  t.mock.method(performance, 'now', () => ms);
  const r = rig();
  let info = r.vr.info();
  assert.deepEqual(
    { state: info.state, visibility: info.visibility, frames: info.frames, card: info.card, lastError: info.lastError, stencil: info.stencil },
    { state: 'off', visibility: null, frames: 0, card: '', lastError: '', stencil: null },
  );
  await r.drive();
  // 72 frames a second for two seconds, one of them late
  for (let i = 0; i < 144; i++) {
    ms += i === 100 ? 40 : 1000 / 72;
    r.show();
  }
  info = r.vr.info();
  assert.equal(info.state, 'on');
  assert.equal(info.frames, 147);
  assert.equal(info.drawn, 147);
  assert.ok(info.fps > 65 && info.fps < 75, `frame rate ${info.fps}`);
  near(info.slowest, 40, 1e-6, 'the slowest frame of the last full second');
  assert.equal(info.anchor.state, 'taken');
  assert.equal(info.controllers, 2);
  assert.deepEqual(Object.keys(info.input).sort(), ['anchoredAt', 'card', 'grab', 'hold', 'holdFor', 'paused', 'steerTarget', 'stick', 'throttle', 'wheel', 'yaw']);
  // a copy: the hook cannot reach into the live input
  info.input.throttle = 1;
  assert.equal(r.vr.input.throttle, 0);
  for (let i = 0; i < 80; i++) {
    ms += 1000 / 72;
    r.show();
  }
  assert.ok(r.vr.info().slowest < 15, 'and a second later it is forgotten');
});

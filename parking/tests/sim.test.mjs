// Tests for the simulation kernel.
// Run: node --test parking/tests/sim.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../sim.js';

const { DEG, LIMITS, MIN_OVERHANG, MAX_OBSTACLES, START_GAP, LANE_TAIL, GOAL_TOL, DEFAULTS, CAR_PRESETS, GARAGE_PRESETS } = S;

const DT = 1 / 120;
const DTS = [DT, 0.1, 0.5];
const TOUCH = 0.003; // "a few millimetres"
const CLIP = 0.005; // deepest overlap a step may pass through without stopping
const CONTACT_RESET = 0.05; // movement after which a new touch is a new bump

// Seeded random numbers and scene builders.

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const uni = (r, lo, hi) => lo + (hi - lo) * r();
const pick = (r, list) => list[Math.floor(r() * list.length)];
const byId = (list, id) => list.find((p) => p.id === id);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function near(actual, expected, tol, label) {
  if (!(Math.abs(actual - expected) <= tol)) assert.fail(`${label}: got ${actual}, want ${expected} (tolerance ${tol})`);
}

function randomPose(r, span = 20) {
  return { x: uni(r, -span, span), y: uni(r, -span, span), th: uni(r, -7, 7) };
}

// Steering angles: mostly ordinary, some tiny, some exactly straight.
function randomSteer(r) {
  const t = r();
  if (t < 0.05) return 0;
  if (t < 0.35) return (r() < 0.5 ? -1 : 1) * 10 ** uni(r, -13, -1);
  return uni(r, -60, 60) * DEG;
}

function randomCar(r, withMargin = true) {
  const base =
    r() < 0.5
      ? pick(r, CAR_PRESETS)
      : { length: uni(r, 2, 12), width: uni(r, 1, 3), wheelbase: uni(r, 1, 11.8), frontOverhang: uni(r, 0.1, 5), maxSteerDeg: uni(r, 5, 60) };
  return S.normalizeCar({ ...base, margin: withMargin && r() < 0.5 ? uni(r, 0, 0.5) : 0 });
}

function randomObstacle(r, width, depth) {
  return { kind: pick(r, ['pillar', 'car', 'box']), x: uni(r, -width / 2, width / 2), y: uni(r, 0, depth), w: uni(r, 0.1, 3), h: uni(r, 0.1, 5), rot: uni(r, -180, 180) };
}

function randomGarage(r, maxObstacles = 5) {
  const width = uni(r, 2, 16);
  const depth = uni(r, 2, 16);
  const doorWidth = r() < 0.1 ? width : uni(r, 1, width);
  const t = r();
  const doorOffset = t < 0.15 ? 99 : t < 0.3 ? -99 : (uni(r, -1, 1) * (width - doorWidth)) / 2;
  const obstacles = [];
  const n = Math.floor(r() * (maxObstacles + 1));
  for (let i = 0; i < n; i++) obstacles.push(randomObstacle(r, width, depth));
  return S.normalizeGarage({ width, depth, doorWidth, doorOffset, obstacles });
}

function scene(garage, carSpec = S.DEFAULT_CAR) {
  const car = S.normalizeCar(carSpec);
  const world = S.buildWorld(garage, car);
  return { car, world, g: world.garage, state: S.createState(world) };
}

// The pose that puts the middle of the body at (x, y).
function poseWithBodyAt(car, x, y, th) {
  const ahead = (car.wheelbase + car.frontOverhang - car.rearOverhang) / 2;
  return { x: x - ahead * Math.cos(th), y: y - ahead * Math.sin(th), th };
}

function place(state, x, y, th) {
  state.x = x;
  state.y = y;
  state.th = th;
  return state;
}

// Reference geometry, written without the kernel.

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Body rectangle, counter-clockwise, from the car frame: rear-axle origin,
// +x forward, +y left.
function bodyRect(pose, car, grow = 0) {
  const f = car.wheelbase + car.frontOverhang + grow;
  const b = car.rearOverhang + grow;
  const h = car.width / 2 + grow;
  const c = Math.cos(pose.th);
  const s = Math.sin(pose.th);
  return [
    [f, h],
    [-b, h],
    [-b, -h],
    [f, -h],
  ].map(([lx, ly]) => [pose.x + lx * c - ly * s, pose.y + lx * s + ly * c]);
}

function obstacleCorners(o) {
  const a = (o.rot * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([sx, sy]) => {
    const lx = (sx * o.w) / 2;
    const ly = (sy * o.h) / 2;
    return [o.x + lx * c - ly * s, o.y + lx * s + ly * c];
  });
}

// The world's boundary from the garage dimensions alone.
function outline(g, car) {
  const hw = g.width / 2;
  const d = g.depth;
  const x0 = g.doorOffset - g.doorWidth / 2;
  const x1 = g.doorOffset + g.doorWidth / 2;
  const end = -(START_GAP + car.length + LANE_TAIL);
  const edges = [
    { a: [-hw, 0], b: [-hw, d], kind: 'wall' },
    { a: [-hw, d], b: [hw, d], kind: 'wall' },
    { a: [hw, d], b: [hw, 0], kind: 'wall' },
    { a: [-hw, 0], b: [x0, 0], kind: 'wall' },
    { a: [x1, 0], b: [hw, 0], kind: 'wall' },
    { a: [x0, 0], b: [x0, end], kind: 'lane' },
    { a: [x1, 0], b: [x1, end], kind: 'lane' },
    { a: [x0, end], b: [x1, end], kind: 'end' },
  ].filter((e) => dist(e.a, e.b) > 1e-9);
  return { hw, d, x0, x1, end, edges };
}

function edgeNormals(poly) {
  const out = [];
  const n = poly.length === 2 ? 1 : poly.length;
  for (let i = 0; i < n; i++) {
    const e = sub(poly[(i + 1) % poly.length], poly[i]);
    const l = Math.hypot(e[0], e[1]);
    out.push([e[1] / l, -e[0] / l]);
  }
  return out;
}

function span(poly, n) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of poly) {
    const v = dot(p, n);
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

// Separating-axis test for two convex shapes (a segment is a 2-point shape).
// Returns the widest gap over all axes: > 0 apart, < 0 overlapping.
function separation(A, B) {
  let best = -Infinity;
  for (const n of [...edgeNormals(A), ...edgeNormals(B)]) {
    const [a0, a1] = span(A, n);
    const [b0, b1] = span(B, n);
    best = Math.max(best, a0 - b1, b0 - a1);
  }
  return best;
}

// sep <= 0: the grown body touches a wall, the lane end or an obstacle.
// inside: the body centre is in the garage or the lane. With no wall crossed
// the body is wholly inside or wholly outside, so the centre decides.
function refCollision(g, car, pose, extra = 0, skipEnd = false) {
  const o = outline(g, car);
  const rect = bodyRect(pose, car, car.margin + extra);
  let sep = Infinity;
  for (const e of o.edges) {
    if (skipEnd && e.kind === 'end') continue;
    sep = Math.min(sep, separation(rect, [e.a, e.b]));
  }
  for (const ob of g.obstacles) sep = Math.min(sep, separation(rect, obstacleCorners(ob)));
  const cx = (rect[0][0] + rect[2][0]) / 2;
  const cy = (rect[0][1] + rect[2][1]) / 2;
  const inGarage = Math.abs(cx) <= o.hw && cy >= 0 && cy <= o.d;
  const inLane = cx >= o.x0 && cx <= o.x1 && cy <= 0 && (skipEnd || cy >= o.end);
  return { sep, inside: inGarage || inLane, hit: sep <= 0 || !(inGarage || inLane) };
}

function pointSegDist(p, a, b) {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 > 0 ? clamp(dot(sub(p, a), ab) / l2, 0, 1) : 0;
  return Math.hypot(p[0] - a[0] - t * ab[0], p[1] - a[1] - t * ab[1]);
}

function segSegDist(p, q, a, b) {
  const d1 = cross(sub(b, a), sub(p, a));
  const d2 = cross(sub(b, a), sub(q, a));
  const d3 = cross(sub(q, p), sub(a, p));
  const d4 = cross(sub(q, p), sub(b, p));
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  return Math.min(pointSegDist(p, a, b), pointSegDist(q, a, b), pointSegDist(a, p, q), pointSegDist(b, p, q));
}

// tol > 0 accepts points up to tol outside a counter-clockwise polygon.
function pointInConvex(p, poly, tol = 0) {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const e = sub(poly[(i + 1) % poly.length], a);
    if (cross(e, sub(p, a)) < -tol * Math.hypot(e[0], e[1])) return false;
  }
  return true;
}

function pointOutlineDist(p, poly) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) best = Math.min(best, pointSegDist(p, poly[i], poly[(i + 1) % poly.length]));
  return best;
}

function polySegDist(poly, a, b) {
  if (pointInConvex(a, poly) || pointInConvex(b, poly)) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) best = Math.min(best, segSegDist(poly[i], poly[(i + 1) % poly.length], a, b));
  return best;
}

// Brute-force distance from the bare body to the walls (not the lane end) and
// to the obstacles as solid shapes.
function refClearance(g, car, pose) {
  const rect = bodyRect(pose, car);
  const found = [];
  let overlap = Infinity;
  for (const e of outline(g, car).edges) {
    if (e.kind === 'end') continue;
    found.push({ kind: e.kind, d: polySegDist(rect, e.a, e.b) });
    overlap = Math.min(overlap, separation(rect, [e.a, e.b]));
  }
  for (const ob of g.obstacles) {
    const poly = obstacleCorners(ob);
    let d = rect.some((p) => pointInConvex(p, poly)) ? 0 : Infinity;
    for (let i = 0; i < 4; i++) d = Math.min(d, polySegDist(rect, poly[i], poly[(i + 1) % 4]));
    found.push({ kind: 'obstacle', d });
    overlap = Math.min(overlap, separation(rect, poly));
  }
  const best = Math.min(...found.map((f) => f.d));
  return { dist: best, sep: overlap, kinds: new Set(found.filter((f) => f.d <= best + 1e-9).map((f) => f.kind)) };
}

function refEndDistance(g, car, pose) {
  const o = outline(g, car);
  return polySegDist(bodyRect(pose, car), [o.x0, o.end], [o.x1, o.end]);
}

// The bicycle model, integrated numerically: x' = cos th, y' = sin th,
// th' = tan(steer) / wheelbase per metre driven.
function rk4(pose, steer, ds, wb, n = 2000) {
  const k = Math.tan(steer) / wb;
  const f = (q) => [Math.cos(q[2]), Math.sin(q[2]), k];
  const add = (q, dq, s) => [q[0] + s * dq[0], q[1] + s * dq[1], q[2] + s * dq[2]];
  const h = ds / n;
  let q = [pose.x, pose.y, pose.th];
  for (let i = 0; i < n; i++) {
    const k1 = f(q);
    const k2 = f(add(q, k1, h / 2));
    const k3 = f(add(q, k2, h / 2));
    const k4 = f(add(q, k3, h));
    q = q.map((v, j) => v + (h / 6) * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j]));
  }
  return { x: q[0], y: q[1], th: q[2] };
}

// Closed form of the same arc, written with the chord so it is exact for any
// curvature. Used to check what a simulation step did.
function arc(pose, steer, ds, wb) {
  const dth = (ds * Math.tan(steer)) / wb;
  const half = dth / 2;
  const chord = half === 0 ? ds : (ds * Math.sin(half)) / half;
  return { x: pose.x + chord * Math.cos(pose.th + half), y: pose.y + chord * Math.sin(pose.th + half), th: pose.th + dth };
}

// How far the fastest point of the grown body moves per metre of rear axle.
function reach(car, steer) {
  const k = Math.abs(Math.tan(steer)) / car.wheelbase;
  const far = Math.max(car.wheelbase + car.frontOverhang, car.rearOverhang) + car.margin;
  return Math.hypot(1 + k * (car.width / 2 + car.margin), k * far);
}

// stepPose and angles.

test('stepPose agrees with RK4 integration of the bicycle model', () => {
  const r = mulberry32(1);
  for (let i = 0; i < 400; i++) {
    const pose = randomPose(r);
    const wb = uni(r, 1, 11.8);
    const steer = randomSteer(r);
    const ds = uni(r, -10, 10);
    const got = S.stepPose(pose, steer, ds, wb);
    const want = rk4(pose, steer, ds, wb);
    const label = `steer ${steer} ds ${ds} wheelbase ${wb}`;
    near(got.x, want.x, 1e-9, `x, ${label}`);
    near(got.y, want.y, 1e-9, `y, ${label}`);
    near(got.th, want.th, 1e-9, `th, ${label}`);
  }
});

test('stepPose: ds then -ds returns to the start', () => {
  const r = mulberry32(2);
  for (let i = 0; i < 5000; i++) {
    const pose = randomPose(r);
    const wb = uni(r, 1, 11.8);
    const steer = randomSteer(r);
    const ds = uni(r, -10, 10);
    const back = S.stepPose(S.stepPose(pose, steer, ds, wb), steer, -ds, wb);
    const label = `steer ${steer} ds ${ds} wheelbase ${wb}`;
    near(back.x, pose.x, 1e-9, `x, ${label}`);
    near(back.y, pose.y, 1e-9, `y, ${label}`);
    near(back.th, pose.th, 1e-12, `th, ${label}`);
  }
});

test('stepPose: ds1 then ds2 equals ds1 + ds2', () => {
  const r = mulberry32(3);
  for (let i = 0; i < 5000; i++) {
    const pose = randomPose(r);
    const wb = uni(r, 1, 11.8);
    const steer = randomSteer(r);
    const ds1 = uni(r, -6, 6);
    const ds2 = r() < 0.3 ? uni(r, -0.02, 0.02) : uni(r, -6, 6);
    const two = S.stepPose(S.stepPose(pose, steer, ds1, wb), steer, ds2, wb);
    const one = S.stepPose(pose, steer, ds1 + ds2, wb);
    const label = `steer ${steer} ds1 ${ds1} ds2 ${ds2} wheelbase ${wb}`;
    near(two.x, one.x, 1e-9, `x, ${label}`);
    near(two.y, one.y, 1e-9, `y, ${label}`);
    near(two.th, one.th, 1e-12, `th, ${label}`);
  }
});

test('stepPose is continuous through steer = 0', () => {
  const r = mulberry32(4);
  for (const wb of [1, 2.62, 11.8]) {
    for (const ds of [0.0125, -0.0125, 1, -1, 10, -10]) {
      const pose = randomPose(r);
      const straight = S.stepPose(pose, 0, ds, wb);
      near(straight.x, pose.x + ds * Math.cos(pose.th), 1e-12, 'straight x');
      near(straight.y, pose.y + ds * Math.sin(pose.th), 1e-12, 'straight y');
      assert.equal(straight.th, pose.th);
      for (let e = -15; e <= -2; e += 0.125) {
        for (const sign of [1, -1]) {
          const steer = sign * 10 ** e;
          const p = S.stepPose(pose, steer, ds, wb);
          const k = Math.tan(steer) / wb;
          // an arc of curvature k leaves the straight line by at most k ds^2 / 2
          const bound = (Math.abs(k) * ds * ds) / 2;
          const off = Math.hypot(p.x - straight.x, p.y - straight.y);
          if (!(off <= bound * (1 + 1e-6) + 1e-12)) assert.fail(`steer ${steer} ds ${ds} wheelbase ${wb}: ${off} m from the straight step, bound ${bound}`);
          near(p.th, pose.th + ds * k, 1e-12, 'th');
        }
      }
    }
  }
});

test('stepPose: steering left turns counter-clockwise when driving forward', () => {
  const p = { x: 0, y: 0, th: 0 };
  assert.ok(S.stepPose(p, 0.3, 1, 2.6).th > 0);
  assert.ok(S.stepPose(p, 0.3, 1, 2.6).y > 0);
  assert.ok(S.stepPose(p, 0.3, -1, 2.6).th < 0);
  assert.ok(S.stepPose(p, -0.3, 1, 2.6).th < 0);
  assert.deepEqual(S.stepPose(p, 0.3, 0, 2.6), p);
});

test('arcPoses returns n + 1 evenly spaced poses', () => {
  const r = mulberry32(5);
  for (let i = 0; i < 200; i++) {
    const pose = randomPose(r);
    const steer = randomSteer(r);
    const ds = uni(r, -8, 8);
    const n = 1 + Math.floor(r() * 12);
    const poses = S.arcPoses(pose, steer, 2.7, ds, n);
    assert.equal(poses.length, n + 1);
    for (let j = 0; j <= n; j++) {
      const want = arc(pose, steer, (ds * j) / n, 2.7);
      near(poses[j].x, want.x, 1e-9, 'x');
      near(poses[j].y, want.y, 1e-9, 'y');
      near(poses[j].th, want.th, 1e-12, 'th');
    }
  }
  assert.equal(S.arcPoses({ x: 0, y: 0, th: 0 }, 0, 2.7, 1, 0).length, 2);
});

test('angleDiff is the smallest signed difference', () => {
  const r = mulberry32(6);
  for (let i = 0; i < 2000; i++) {
    const a = uni(r, -30, 30);
    const b = uni(r, -30, 30);
    const d = S.angleDiff(a, b);
    assert.ok(d > -Math.PI - 1e-12 && d <= Math.PI + 1e-12);
    const turns = (a - b - d) / (2 * Math.PI);
    near(turns, Math.round(turns), 1e-9, 'whole turns');
  }
  assert.equal(S.angleDiff(1, 1), 0);
  near(S.angleDiff(Math.PI, 0), Math.PI, 1e-15, 'pi');
});

// Normalisation.

const GARBAGE = [
  NaN,
  Infinity,
  -Infinity,
  0,
  -0,
  -1,
  -1e9,
  1e-320,
  1e30,
  1e308,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  null,
  undefined,
  '',
  'abc',
  '3.5',
  '-2',
  '1e999',
  '4m',
  ' 7 ',
  true,
  false,
  {},
  [],
  [1, 2],
  () => 1,
  Symbol('s'),
  10n,
  { valueOf: () => 3 },
];

function garbageRecord(r, fields) {
  const out = {};
  for (const f of fields) {
    const t = r();
    if (t < 0.15) continue;
    out[f] = t < 0.55 ? pick(r, GARBAGE) : uni(r, -5, 60);
  }
  return out;
}

const CAR_FIELDS = ['length', 'width', 'wheelbase', 'frontOverhang', 'maxSteerDeg', 'margin'];
const GARAGE_FIELDS = ['width', 'depth', 'doorWidth', 'doorOffset'];
const OBSTACLE_FIELDS = ['kind', 'x', 'y', 'w', 'h', 'rot'];

function inRange(v, [lo, hi], label) {
  if (!(v >= lo && v <= hi)) assert.fail(`${label} = ${v} is outside [${lo}, ${hi}]`);
}

function assertCarValid(c, label) {
  for (const k of [...CAR_FIELDS, 'rearOverhang', 'maxSteer', 'track']) {
    if (!(typeof c[k] === 'number' && Number.isFinite(c[k]))) assert.fail(`${label}: ${k} = ${String(c[k])}`);
  }
  for (const k of CAR_FIELDS) inRange(c[k], LIMITS.car[k], `${label}: ${k}`);
  near(c.rearOverhang + c.wheelbase + c.frontOverhang, c.length, 1e-3, `${label}: overhangs + wheelbase`);
  assert.ok(c.frontOverhang >= MIN_OVERHANG - 1e-3, `${label}: front overhang ${c.frontOverhang}`);
  assert.ok(c.rearOverhang >= MIN_OVERHANG - 1e-3, `${label}: rear overhang ${c.rearOverhang}`);
  near(c.maxSteer, c.maxSteerDeg * DEG, 1e-12, `${label}: maxSteer`);
  assert.ok(c.track > 0 && c.track <= c.width, `${label}: track ${c.track}`);
}

function assertGarageValid(g, label) {
  for (const k of GARAGE_FIELDS) {
    if (!(typeof g[k] === 'number' && Number.isFinite(g[k]))) assert.fail(`${label}: ${k} = ${String(g[k])}`);
  }
  inRange(g.width, LIMITS.garage.width, `${label}: width`);
  inRange(g.depth, LIMITS.garage.depth, `${label}: depth`);
  inRange(g.doorWidth, [LIMITS.garage.doorWidth[0], g.width], `${label}: doorWidth`);
  const over = Math.abs(g.doorOffset) + g.doorWidth / 2 - g.width / 2;
  if (!(over <= 1e-9)) assert.fail(`${label}: the door sticks out of the wall by ${over} m (${JSON.stringify(g)})`);
  assert.ok(Array.isArray(g.obstacles), `${label}: obstacles is not an array`);
  assert.ok(g.obstacles.length <= MAX_OBSTACLES, `${label}: ${g.obstacles.length} obstacles`);
  for (const o of g.obstacles) {
    assert.equal(typeof o.kind, 'string');
    for (const k of ['x', 'y', 'w', 'h', 'rot']) {
      if (!(typeof o[k] === 'number' && Number.isFinite(o[k]))) assert.fail(`${label}: obstacle ${k} = ${String(o[k])}`);
    }
    // positions are rounded to 0.1 mm after clamping to the garage
    inRange(o.x, [-g.width / 2 - 5.001e-5, g.width / 2 + 5.001e-5], `${label}: obstacle x`);
    inRange(o.y, [0, g.depth], `${label}: obstacle y`);
    inRange(o.w, LIMITS.obstacle.size, `${label}: obstacle w`);
    inRange(o.h, LIMITS.obstacle.size, `${label}: obstacle h`);
    for (const v of S.obstaclePoly(o)) assert.ok(Number.isFinite(v), `${label}: obstacle corner ${v} (rot ${o.rot})`);
  }
}

test('normalizeCar: presets and defaults come out unchanged and complete', () => {
  for (const p of CAR_PRESETS) {
    const c = S.normalizeCar(p);
    assertCarValid(c, p.id);
    for (const k of ['length', 'width', 'wheelbase', 'frontOverhang', 'maxSteerDeg']) assert.equal(c[k], p[k], `${p.id}.${k}`);
    assert.equal(c.margin, 0);
  }
  const d = S.normalizeCar();
  assertCarValid(d, 'default');
  assert.equal(d.length, S.DEFAULT_CAR.length);
  assert.deepEqual(S.normalizeCar({}), d);
});

test('normalizeCar: garbage in, a valid car out', () => {
  const r = mulberry32(10);
  for (let i = 0; i < 4000; i++) {
    const input = garbageRecord(r, CAR_FIELDS);
    let c;
    try {
      c = S.normalizeCar(input);
    } catch (e) {
      assert.fail(`threw ${e.message} for a car with fields ${Object.keys(input)}`);
    }
    assertCarValid(c, `case ${i}`);
    assert.deepEqual(S.normalizeCar(c), c, `case ${i}: not idempotent`);
  }
});

test('normalizeCar: every field alone at its extremes', () => {
  for (const f of CAR_FIELDS) {
    for (const v of GARBAGE) {
      const c = S.normalizeCar({ [f]: v });
      assertCarValid(c, `${f} = ${String(v)}`);
      assert.deepEqual(S.normalizeCar(c), c);
    }
  }
  // the longest car with the shortest wheelbase: overhangs stay within limits
  assertCarValid(S.normalizeCar({ length: 12, wheelbase: 1 }), 'long overhangs');
  assertCarValid(S.normalizeCar({ length: 12, wheelbase: 1, frontOverhang: 99 }), 'long front overhang');
  assertCarValid(S.normalizeCar({ length: 2, wheelbase: 11.8, frontOverhang: 5 }), 'short car');
});

test('normalizeCar and normalizeGarage accept a non-object argument', () => {
  for (const v of [null, undefined, 0, 7, NaN, '', 'abc', true, false, () => 1, Symbol('s'), 10n, [], [1, 2, 3]]) {
    let c;
    let g;
    try {
      c = S.normalizeCar(v);
      g = S.normalizeGarage(v);
    } catch (e) {
      assert.fail(`threw ${e.message} for ${String(v)}`);
    }
    assertCarValid(c, String(v));
    assertGarageValid(g, String(v));
    const w = S.buildWorld(v, v);
    assert.equal(w.startBlocked, false);
  }
  assert.deepEqual(S.normalizeCar(null), S.normalizeCar({}));
  assert.deepEqual(S.normalizeGarage(null), S.normalizeGarage({}));
});

test('normalizeGarage: presets come out unchanged', () => {
  for (const p of GARAGE_PRESETS) {
    const g = S.normalizeGarage(p);
    assertGarageValid(g, p.id);
    for (const k of GARAGE_FIELDS) assert.equal(g[k], p[k], `${p.id}.${k}`);
    assert.deepEqual(g.obstacles, p.obstacles);
  }
  assertGarageValid(S.normalizeGarage(), 'default');
});

test('normalizeGarage: garbage in, a valid garage out', () => {
  const r = mulberry32(11);
  for (let i = 0; i < 3000; i++) {
    const input = garbageRecord(r, GARAGE_FIELDS);
    const t = r();
    if (t < 0.2) input.obstacles = pick(r, GARBAGE);
    else if (t < 0.9) {
      const n = Math.floor(r() * (r() < 0.2 ? 60 : 8));
      input.obstacles = [];
      for (let k = 0; k < n; k++) input.obstacles.push(r() < 0.25 ? pick(r, GARBAGE) : garbageRecord(r, OBSTACLE_FIELDS));
    }
    let g;
    try {
      g = S.normalizeGarage(input);
    } catch (e) {
      assert.fail(`case ${i}: threw ${e.message}`);
    }
    assertGarageValid(g, `case ${i}`);
    assert.deepEqual(S.normalizeGarage(g), g, `case ${i}: not idempotent`);

    // a world built from it has no NaN either
    const world = S.buildWorld(input, garbageRecord(r, CAR_FIELDS));
    for (const w of world.walls) for (const k of ['ax', 'ay', 'bx', 'by']) assert.ok(Number.isFinite(w[k]));
    for (const o of world.obstacles) for (const v of o.poly) assert.ok(Number.isFinite(v));
    for (const k of ['x', 'y', 'th']) assert.ok(Number.isFinite(world.start[k]));
    assert.equal(typeof world.startBlocked, 'boolean');
  }
});

test('normalizeGarage: every field alone at its extremes', () => {
  for (const f of GARAGE_FIELDS) {
    for (const v of GARBAGE) {
      const g = S.normalizeGarage({ [f]: v });
      assertGarageValid(g, `${f} = ${String(v)}`);
      assert.deepEqual(S.normalizeGarage(g), g);
    }
  }
  for (const f of OBSTACLE_FIELDS) {
    for (const v of GARBAGE) {
      const g = S.normalizeGarage({ obstacles: [{ [f]: v }] });
      assert.equal(g.obstacles.length, 1);
      assertGarageValid(g, `obstacle ${f} = ${String(v)}`);
      assert.deepEqual(S.normalizeGarage(g), g);
      assert.equal(typeof S.buildWorld(g, {}).startBlocked, 'boolean');
    }
  }
});

test('normalizeGarage: the door always lies within the front wall', () => {
  const r = mulberry32(12);
  for (let i = 0; i < 50000; i++) {
    // dimensions on the 0.1 mm grid, where rounding the offset matters most
    const width = 2 + Math.round(r() * 480000) / 1e4;
    const doorWidth = 1 + Math.round(r() * (width - 1) * 1e4) / 1e4;
    const g = S.normalizeGarage({ width, doorWidth, doorOffset: pick(r, [99, -99, uni(r, -30, 30)]) });
    assertGarageValid(g, `case ${i}`);
    assert.deepEqual(S.normalizeGarage(g), g, `case ${i}: not idempotent`);
  }
  const full = S.normalizeGarage({ width: 5, doorWidth: 99, doorOffset: 3 });
  assert.equal(full.doorWidth, 5);
  assert.equal(full.doorOffset, 0);
  const flush = S.normalizeGarage({ width: 6, doorWidth: 2.6, doorOffset: 99 });
  assert.equal(flush.doorOffset, 1.7);
});

test('normalizeGarage: the obstacle list is capped and cleaned', () => {
  const many = [];
  for (let i = 0; i < 100; i++) many.push({ kind: 'pillar', x: i, y: i, w: 0.4, h: 0.4, rot: i });
  assert.equal(S.normalizeGarage({ obstacles: many }).obstacles.length, MAX_OBSTACLES);
  for (const bad of ['abc', 7, { length: 3 }, null, true]) assert.deepEqual(S.normalizeGarage({ obstacles: bad }).obstacles, []);
  const g = S.normalizeGarage({ width: 6, depth: 5, obstacles: [null, 5, 'x', { x: 99, y: -4, w: 0, h: 1e9, rot: '30', kind: 9 }, { kind: 'pillar' }] });
  assert.deepEqual(g.obstacles, [
    { kind: 'box', x: 3, y: 0, w: 0.1, h: 12, rot: 30 },
    { kind: 'pillar', x: 0, y: 2.5, w: 0.4, h: 0.4, rot: 0 },
  ]);
});

test('normalizeGarage: any rotation keeps the obstacle where it was', () => {
  const r = mulberry32(13);
  const same = (a, b) => a.every((p) => b.some((q) => dist(p, q) < 1e-4));
  for (let i = 0; i < 2000; i++) {
    const rot = r() < 0.5 ? uni(r, -720, 720) : uni(r, -1e6, 1e6);
    const o = { kind: 'box', x: 1, y: 3, w: uni(r, 0.1, 3), h: uni(r, 0.1, 5), rot };
    const g = S.normalizeGarage({ width: 10, depth: 10, obstacles: [o] });
    const poly = S.obstaclePoly(g.obstacles[0]);
    const got = [0, 2, 4, 6].map((k) => [poly[k], poly[k + 1]]);
    // a rectangle maps onto itself after half a turn, so compare corner sets
    if (!same(got, obstacleCorners(o))) assert.fail(`rot ${rot} became ${g.obstacles[0].rot}`);
  }
  for (const rot of [1e308, -1e308, Number.MAX_VALUE, 1e300, 360, -360, 359.99996]) {
    const g = S.normalizeGarage({ obstacles: [{ rot }] });
    assertGarageValid(g, `rot ${rot}`);
    assert.deepEqual(S.normalizeGarage(g), g, `rot ${rot}: not idempotent`);
  }
});

test('obstaclePoly and carCorners match the documented frames', () => {
  const r = mulberry32(14);
  for (let i = 0; i < 500; i++) {
    const o = randomObstacle(r, 10, 10);
    const poly = S.obstaclePoly(o);
    assert.equal(poly.length, 8);
    const want = obstacleCorners(o);
    for (let k = 0; k < 4; k++) assert.ok(want.some((p) => dist(p, [poly[2 * k], poly[2 * k + 1]]) < 1e-12));

    const car = randomCar(r);
    const pose = randomPose(r);
    const m = r() < 0.5 ? 0 : uni(r, 0, 0.5);
    const [fl, rl, rr, fr] = bodyRect(pose, car, m);
    const got = S.carCorners(pose, car, m);
    assert.equal(got.length, 4);
    [fl, fr, rr, rl].forEach((p, k) => assert.ok(dist(p, [got[k].x, got[k].y]) < 1e-12, `corner ${k}`));
  }
});

// Turn geometry.

test('turnInfo matches the car turning on full lock', () => {
  const r = mulberry32(20);
  for (let i = 0; i < 300; i++) {
    const car = randomCar(r);
    const t = S.turnInfo(car);
    near(t.rMin, car.wheelbase / Math.tan(car.maxSteer), 1e-9, 'rMin');
    // drive a full-lock left turn and measure from the turning centre
    const centre = [0, t.rMin];
    let outerFront = 0;
    let outerRear = 0;
    let inner = Infinity;
    for (const p of S.arcPoses({ x: 0, y: 0, th: 0 }, car.maxSteer, car.wheelbase, 3, 6)) {
      const [fl, rl, rr, fr] = bodyRect(p, car);
      outerFront = Math.max(outerFront, dist(fr, centre));
      outerRear = Math.max(outerRear, dist(rr, centre));
      inner = Math.min(inner, pointSegDist(centre, fl, rl));
      near(dist([p.x, p.y], centre), t.rMin, 1e-9, 'rear axle radius');
    }
    near(t.rOuterFront, outerFront, 1e-9, 'rOuterFront');
    near(t.rOuterRear, outerRear, 1e-9, 'rOuterRear');
    near(t.rInner, t.rMin > car.width / 2 ? inner : 0, 1e-9, 'rInner');
    near(t.wallToWall, 2 * Math.max(outerFront, outerRear), 1e-9, 'wallToWall');
    near(t.sweptWidth, Math.max(outerFront, outerRear) - t.rInner, 1e-9, 'sweptWidth');
    near(t.curbToCurb, 2 * Math.hypot(t.rMin + car.width / 2, car.wheelbase), 1e-9, 'curbToCurb');
    assert.ok(t.curbToCurb <= t.wallToWall + 1e-9);
  }
  // a raw preset works as well as a normalised car
  assert.deepEqual(S.turnInfo(CAR_PRESETS[0]), S.turnInfo(S.normalizeCar(CAR_PRESETS[0])));
});

test('turnInfo and steerFromTurningCircle are inverses', () => {
  const r = mulberry32(21);
  const [lo, hi] = LIMITS.car.maxSteerDeg;
  for (let i = 0; i < 2000; i++) {
    const car = randomCar(r);
    near(S.steerFromTurningCircle(S.turnInfo(car).curbToCurb, car), car.maxSteerDeg, 1e-8, 'steer -> circle -> steer');

    const withSteer = (deg) => ({ ...car, maxSteerDeg: deg, maxSteer: deg * DEG });
    const d = uni(r, 2, 80);
    const deg = S.steerFromTurningCircle(d, car);
    assert.ok(deg >= lo && deg <= hi, `steer ${deg}`);
    const back = S.turnInfo(withSteer(deg)).curbToCurb;
    if (deg > lo && deg < hi) near(back, d, 1e-8, 'circle -> steer -> circle');
    else if (deg === hi) assert.ok(back >= d - 1e-9, 'a tighter circle than full lock allows gives full lock');
    else assert.ok(back <= d + 1e-9, 'a wider circle than the smallest lock gives the smallest lock');
    // a wider circle never needs more lock
    assert.ok(S.steerFromTurningCircle(d + uni(r, 0, 10), car) <= deg + 1e-12);
  }
  for (const v of GARBAGE) {
    const deg = S.steerFromTurningCircle(v, S.normalizeCar({}));
    assert.ok(deg >= lo && deg <= hi, `steer ${deg} for ${String(v)}`);
  }
});

test('wheelAngles are Ackermann-consistent, antisymmetric and continuous at 0', () => {
  const r = mulberry32(22);
  for (let i = 0; i < 3000; i++) {
    const car = randomCar(r);
    const steer = r() < 0.2 ? (r() < 0.5 ? -1 : 1) * 10 ** uni(r, -12, -2) : uni(r, -1, 1) * car.maxSteer;
    if (steer === 0) continue;
    const a = S.wheelAngles(steer, car);
    // both wheel axes pass through the turning centre on the rear-axle line
    const centre = [0, car.wheelbase / Math.tan(steer)];
    for (const [angle, side] of [
      [a.left, 1],
      [a.right, -1],
    ]) {
      const wheel = [car.wheelbase, (side * car.track) / 2];
      const toCentre = sub(centre, wheel);
      const axis = [-Math.sin(angle), Math.cos(angle)];
      const miss = Math.abs(cross(toCentre, axis));
      if (!(miss <= 1e-9 * Math.max(1, Math.hypot(toCentre[0], toCentre[1])))) assert.fail(`steer ${steer}: wheel axis misses the turning centre by ${miss}`);
      assert.equal(Math.sign(angle), Math.sign(steer));
    }
    const innerAngle = steer > 0 ? a.left : a.right;
    const outerAngle = steer > 0 ? a.right : a.left;
    assert.ok(Math.abs(innerAngle) >= Math.abs(steer) - 1e-15 && Math.abs(outerAngle) <= Math.abs(steer) + 1e-15, `steer ${steer}`);

    const b = S.wheelAngles(-steer, car);
    near(b.left, -a.right, 1e-12, 'antisymmetry');
    near(b.right, -a.left, 1e-12, 'antisymmetry');
  }
  const car = S.normalizeCar({});
  assert.deepEqual(S.wheelAngles(0, car), { left: 0, right: 0 });
  for (let e = -12; e <= -1; e += 0.25) {
    for (const sign of [1, -1]) {
      const s = sign * 10 ** e;
      const a = S.wheelAngles(s, car);
      const bound = (2 * car.track * s * s) / car.wheelbase + 1e-15;
      assert.ok(Math.abs(a.left - s) <= bound && Math.abs(a.right - s) <= bound, `steer ${s}: ${a.left}, ${a.right}`);
    }
  }
});

// World building.

function assertClosedBoundary(world, car, label) {
  const g = world.garage;
  const o = outline(g, car);
  const walls = world.walls;
  const ends = [];
  walls.forEach((w, i) => ends.push({ i, p: [w.ax, w.ay], q: [w.bx, w.by] }, { i, p: [w.bx, w.by], q: [w.ax, w.ay] }));
  // every wall end meets exactly one end of another wall
  for (const e of ends) {
    const mates = ends.filter((f) => f.i !== e.i && dist(f.p, e.p) <= 1e-9);
    if (mates.length !== 1) assert.fail(`${label}: wall end ${e.p} meets ${mates.length} other walls (${JSON.stringify(g)})`);
  }
  // and following them visits every wall once: one loop
  let at = ends[0];
  let seen = 0;
  do {
    seen++;
    at = ends.find((f) => f.i !== at.i && dist(f.p, at.q) <= 1e-9);
  } while (at.i !== 0 && seen <= walls.length);
  assert.equal(seen, walls.length, `${label}: the walls form more than one loop`);

  // the loop is the outline of garage + lane, with the right kinds
  let length = 0;
  let area = 0;
  at = ends[0];
  for (let k = 0; k < walls.length; k++) {
    const w = walls[at.i];
    const a = [w.ax, w.ay];
    const b = [w.bx, w.by];
    const on = o.edges.filter((e) => pointSegDist(a, e.a, e.b) <= 1e-9 && pointSegDist(b, e.a, e.b) <= 1e-9);
    if (on.length !== 1 || on[0].kind !== w.kind) assert.fail(`${label}: wall ${JSON.stringify(w)} is not part of the outline`);
    length += dist(a, b);
    area += cross(at.p, at.q) / 2;
    at = ends.find((f) => f.i !== at.i && dist(f.p, at.q) <= 1e-9);
  }
  near(length, o.edges.reduce((s, e) => s + dist(e.a, e.b), 0), 1e-9, `${label}: boundary length`);
  near(Math.abs(area), g.width * g.depth + g.doorWidth * world.laneLen, 1e-6, `${label}: enclosed area`);
  assert.equal(walls.filter((w) => w.kind === 'end').length, 1);
}

test('buildWorld: the walls form one closed boundary of garage + lane', () => {
  const r = mulberry32(30);
  for (const p of GARAGE_PRESETS) for (const c of CAR_PRESETS) assertClosedBoundary(S.buildWorld(p, c), S.normalizeCar(c), `${p.id}/${c.id}`);
  for (let i = 0; i < 3000; i++) {
    const car = randomCar(r);
    const g = randomGarage(r, 0);
    assertClosedBoundary(S.buildWorld(g, car), car, `case ${i}`);
  }
  // sizes on the 0.1 mm grid with the door pushed against a side wall
  for (let i = 0; i < 3000; i++) {
    const width = 2 + Math.round(r() * 200000) / 1e4;
    const doorWidth = 1 + Math.round(r() * (width - 1) * 1e4) / 1e4;
    const car = S.normalizeCar({});
    assertClosedBoundary(S.buildWorld({ width, doorWidth, doorOffset: r() < 0.5 ? 99 : -99 }, car), car, `grid case ${i}`);
  }
});

test('buildWorld: door, lane, bounds and start pose follow the garage and the car', () => {
  const r = mulberry32(31);
  for (let i = 0; i < 500; i++) {
    const car = randomCar(r);
    const g = randomGarage(r);
    const world = S.buildWorld(g, car);
    assert.deepEqual(world.garage, g);
    near(world.door.x0, g.doorOffset - g.doorWidth / 2, 1e-12, 'door.x0');
    near(world.door.x1, g.doorOffset + g.doorWidth / 2, 1e-12, 'door.x1');
    assert.equal(world.door.cx, g.doorOffset);
    assert.equal(world.door.width, g.doorWidth);
    near(world.laneLen, START_GAP + car.length + LANE_TAIL, 1e-9, 'laneLen');
    assert.deepEqual(world.bounds, { minX: -g.width / 2, maxX: g.width / 2, minY: -world.laneLen, maxY: g.depth });
    assert.equal(world.start.x, g.doorOffset);
    assert.equal(world.start.th, Math.PI / 2);
    const [fl, rl, rr, fr] = bodyRect(world.start, car);
    near(fl[1], -START_GAP, 1e-9, 'front bumper to door');
    near(fr[1], -START_GAP, 1e-9, 'front bumper to door');
    near(rl[1] + world.laneLen, LANE_TAIL, 1e-3, 'lane behind the rear bumper');
    near((rl[0] + rr[0]) / 2, g.doorOffset, 1e-9, 'centred in the door');
    assert.equal(world.obstacles.length, g.obstacles.length);
    world.obstacles.forEach((o, k) => assert.deepEqual(o.poly, S.obstaclePoly(g.obstacles[k])));

    const state = S.createState(world);
    assert.deepEqual(state, {
      x: world.start.x,
      y: world.start.y,
      th: world.start.th,
      steer: 0,
      v: 0,
      t: 0,
      dist: 0,
      moves: 0,
      lastDir: 0,
      bumps: 0,
      contact: false,
      sinceBump: 0,
      entered: false,
      backedOut: false,
      done: false,
      result: null,
    });
  }
});

test('buildWorld: the start is free for every preset garage and car', () => {
  for (const p of GARAGE_PRESETS) {
    for (const c of CAR_PRESETS) {
      const car = S.normalizeCar(c);
      const world = S.buildWorld(p, car);
      assert.equal(world.startBlocked, false, `${p.id}/${c.id}`);
      const ref = refCollision(world.garage, car, world.start);
      assert.ok(!ref.hit && ref.sep > 0.2, `${p.id}/${c.id}: only ${ref.sep} m free around the start`);
    }
  }
});

test('buildWorld: the start is blocked exactly when the car does not fit the door', () => {
  assert.equal(S.buildWorld({ width: 6, doorWidth: 2.6 }, { width: 3 }).startBlocked, true);
  assert.equal(S.buildWorld({ width: 6, doorWidth: 2.6 }, { width: 2.6 }).startBlocked, true);
  assert.equal(S.buildWorld({ width: 6, doorWidth: 2.6 }, { width: 2.0, margin: 0.35 }).startBlocked, true);
  assert.equal(S.buildWorld({ width: 6, doorWidth: 2.6 }, { width: 2.0, margin: 0.25 }).startBlocked, false);
  assert.equal(S.buildWorld({ width: 6, doorWidth: 2.6 }, { width: 2.0, margin: 0.5 }).startBlocked, true);
  assert.equal(S.buildWorld({ width: 6, doorWidth: 3.2 }, { width: 2.0, margin: 0.5 }).startBlocked, false);
  const r = mulberry32(32);
  for (let i = 0; i < 3000; i++) {
    const car = randomCar(r);
    const g = randomGarage(r, 0);
    const room = g.doorWidth - car.width - 2 * car.margin;
    if (Math.abs(room) < 1e-6) continue;
    assert.equal(S.buildWorld(g, car).startBlocked, room < 0, `door ${g.doorWidth}, car ${car.width} + 2 x ${car.margin}`);
  }
  // an obstacle standing in the lane blocks the start too
  assert.equal(S.buildWorld({ obstacles: [{ kind: 'box', x: 0, y: 0, w: 1, h: 12, rot: 0 }] }, {}).startBlocked, true);
});

test('buildWorld: full-width door and door flush against a side wall', () => {
  const car = S.normalizeCar({});
  const full = S.buildWorld({ width: 5, depth: 6, doorWidth: 5 }, car);
  assert.equal(full.walls.length, 6);
  assert.equal(full.walls.filter((w) => w.kind === 'wall').length, 3);
  assert.equal(full.startBlocked, false);
  assertClosedBoundary(full, car, 'full-width door');

  for (const side of [1, -1]) {
    const world = S.buildWorld({ width: 6, depth: 6, doorWidth: 2.6, doorOffset: side * 99 }, car);
    assert.equal(world.garage.doorOffset, side * 1.7);
    assert.equal(world.walls.length, 7);
    assert.equal(world.walls.filter((w) => w.kind === 'wall').length, 4);
    assert.equal(world.startBlocked, false);
    assertClosedBoundary(world, car, 'flush door');
    // the door post on the open side is the side wall itself
    const slack = (2.6 - car.width) / 2;
    const through = { x: world.start.x, y: -1, th: Math.PI / 2 };
    assert.equal(S.collides(world, car, through), false);
    assert.equal(S.collides(world, car, { ...through, x: through.x + side * (slack - 0.01) }), false);
    assert.equal(S.collides(world, car, { ...through, x: through.x + side * (slack + 0.01) }), true);
    assert.equal(S.collides(world, car, { ...through, y: 2, x: through.x + side * (slack + 0.01) }), true);
  }
});

// Collision test.

// With the lane end left out, the lane has no walls below it. Poses that reach
// sideways out of the lane's strip down there have no defined answer.
function leavesLaneBelowEnd(g, car, pose, extra) {
  const o = outline(g, car);
  const rect = bodyRect(pose, car, car.margin + extra);
  const far = 1e3;
  const left = [[o.x0 - far, o.end - far], [o.x0, o.end - far], [o.x0, o.end], [o.x0 - far, o.end]];
  const right = [[o.x1, o.end - far], [o.x1 + far, o.end - far], [o.x1 + far, o.end], [o.x1, o.end]];
  return separation(rect, left) < 1e-7 || separation(rect, right) < 1e-7;
}

test('collides matches a separating-axis reference', () => {
  const r = mulberry32(40);
  let hits = 0;
  let frees = 0;
  for (let i = 0; i < 1600; i++) {
    const car = randomCar(r);
    const g = randomGarage(r);
    const world = S.buildWorld(g, car);
    const b = world.bounds;
    for (let k = 0; k < 25; k++) {
      const pose = { x: uni(r, b.minX - 2, b.maxX + 2), y: uni(r, b.minY - 2, b.maxY + 2), th: uni(r, -7, 7) };
      const extra = r() < 0.5 ? 0 : uni(r, -0.05, 0.5);
      const skipEnd = r() < 0.3;
      const ref = refCollision(g, car, pose, extra, skipEnd);
      if (Math.abs(ref.sep) < 1e-7) continue;
      if (skipEnd && leavesLaneBelowEnd(g, car, pose, extra)) continue;
      const got = S.collides(world, car, pose, extra, skipEnd);
      if (got !== ref.hit) {
        assert.fail(`collides = ${got}, reference = ${ref.hit} (gap ${ref.sep}, inside ${ref.inside})\n${JSON.stringify({ g, car, pose, extra, skipEnd })}`);
      }
      if (got) hits++;
      else frees++;
    }
  }
  assert.ok(hits > 5000 && frees > 2000, `unbalanced sample: ${hits} hits, ${frees} free`);
});

test('collides: default arguments mean no extra margin and a solid lane end', () => {
  const r = mulberry32(41);
  for (let i = 0; i < 300; i++) {
    const car = randomCar(r);
    const world = S.buildWorld(randomGarage(r), car);
    const b = world.bounds;
    const pose = { x: uni(r, b.minX, b.maxX), y: uni(r, b.minY, b.maxY), th: uni(r, -7, 7) };
    assert.equal(S.collides(world, car, pose), S.collides(world, car, pose, 0, false));
  }
});

test('collides: growing the margin never frees a colliding pose', () => {
  const r = mulberry32(42);
  for (let i = 0; i < 800; i++) {
    const base = randomCar(r, false);
    const g = randomGarage(r);
    const world = S.buildWorld(g, base);
    const b = world.bounds;
    for (let k = 0; k < 25; k++) {
      const pose = { x: uni(r, b.minX - 1, b.maxX + 1), y: uni(r, b.minY - 1, b.maxY + 1), th: uni(r, -7, 7) };
      const skipEnd = r() < 0.3;
      const levels = [-0.05, 0, uni(r, 0, 0.5), uni(r, 0, 0.5), uni(r, 0, 0.5), 0.5].sort((x, y) => x - y);
      let hit = false;
      for (const extra of levels) {
        const now = S.collides(world, base, pose, extra, skipEnd);
        if (hit && !now) assert.fail(`free again at extra ${extra}: ${JSON.stringify({ g, car: base, pose, skipEnd })}`);
        hit = now;
      }
      // car.margin and the extra argument add up
      const m = uni(r, 0, 0.5);
      const withMargin = { ...base, margin: m };
      const e = uni(r, -0.05, 0.3);
      assert.equal(S.collides(world, withMargin, pose, e, skipEnd), S.collides(world, base, pose, m + e, skipEnd));
    }
  }
});

test('collides: a car wholly inside an obstacle collides', () => {
  const r = mulberry32(43);
  for (let i = 0; i < 500; i++) {
    const car = randomCar(r);
    const rot = uni(r, -180, 180);
    const world = S.buildWorld({ width: 50, depth: 50, doorWidth: 3, obstacles: [{ kind: 'box', x: 0, y: 25, w: 12, h: 12, rot }] }, car);
    // short cars only, so the whole body is inside the 12 m box
    if (Math.hypot(car.length, car.width) + 3 * car.margin > 10) continue;
    const pose = poseWithBodyAt(car, uni(r, -0.5, 0.5), 25 + uni(r, -0.5, 0.5), uni(r, -7, 7));
    const poly = obstacleCorners(world.garage.obstacles[0]);
    assert.ok(bodyRect(pose, car, car.margin).every((p) => pointInConvex(p, poly)));
    assert.equal(S.collides(world, car, pose), true);
    assert.equal(S.collides(world, car, pose, 0, true), true);
  }
});

test('collides: a pose outside the world collides', () => {
  const r = mulberry32(44);
  for (let i = 0; i < 300; i++) {
    const car = randomCar(r);
    const g = randomGarage(r, 0);
    const world = S.buildWorld(g, car);
    const b = world.bounds;
    const far = 8 + car.length;
    const th = uni(r, -7, 7);
    const outside = [
      { x: b.minX - far, y: uni(r, b.minY, b.maxY) },
      { x: b.maxX + far, y: uni(r, b.minY, b.maxY) },
      { x: uni(r, b.minX, b.maxX), y: b.maxY + far },
      { x: uni(r, b.minX, b.maxX), y: b.minY - far },
      { x: 1e6, y: 1e6 },
      { x: -1e9, y: 3 },
    ];
    for (const p of outside) {
      assert.equal(S.collides(world, car, { ...p, th }), true, `outside at ${p.x}, ${p.y}`);
      if (p.y > b.minY) assert.equal(S.collides(world, car, { ...p, th }, 0, true), true);
    }
    // beside the lane, below the front wall
    const gap = b.maxX - world.door.x1;
    if (gap > car.length + car.width + 2 && world.laneLen > car.length + car.width + 2) {
      const p = { x: world.door.x1 + gap / 2, y: -world.laneLen / 2, th };
      assert.equal(refCollision(g, car, p).sep > 0, true);
      assert.equal(S.collides(world, car, p), true, 'beside the lane');
      assert.equal(S.collides(world, car, p, 0, true), true, 'beside the lane, skipEnd');
    }
  }
  const car = S.normalizeCar({});
  const world = S.buildWorld({}, car);
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.equal(S.collides(world, car, { x: bad, y: 1, th: 0 }), true);
    assert.equal(S.collides(world, car, { x: 0, y: bad, th: 0 }), true);
  }
});

test('collides: skipEnd opens the lane end and nothing else', () => {
  const car = S.normalizeCar({});
  const world = S.buildWorld({}, car);
  const up = Math.PI / 2;
  const below = { x: 0, y: -world.laneLen - 10, th: up };
  assert.equal(S.collides(world, car, below), true);
  assert.equal(S.collides(world, car, below, 0, true), false);
  const across = { x: 0, y: -world.laneLen, th: up };
  assert.equal(S.collides(world, car, across), true);
  assert.equal(S.collides(world, car, across, 0, true), false);
  // rear bumper past the end line, body side through a lane wall above it
  const askew = { x: 0.5, y: -world.laneLen + 0.5, th: up };
  assert.equal(S.collides(world, car, { ...askew, x: 0 }, 0, true), false);
  assert.equal(S.collides(world, car, askew, 0, true), true, 'the lane walls stay solid');
});

// Clearance.

function assertClearance(g, car, world, pose) {
  const ref = refClearance(g, car, pose);
  const got = S.clearance(world, car, pose);
  const where = () => `\n${JSON.stringify({ g, car, pose, got, ref: ref.dist })}`;
  if (ref.dist === 0 ? ref.sep > -1e-7 : ref.dist < 1e-7) return false;
  if (ref.dist === 0) {
    if (got.dist !== 0) assert.fail(`touching or overlapping, but clearance is ${got.dist}${where()}`);
  } else {
    if (!(got.dist > 0)) assert.fail(`apart by ${ref.dist}, but clearance is ${got.dist}${where()}`);
    near(got.dist, ref.dist, 1e-9, `clearance${where()}`);
  }
  if (!ref.kinds.has(got.kind)) assert.fail(`closest is ${got.kind}, reference says ${[...ref.kinds]}${where()}`);

  const c = [got.cx, got.cy];
  const o = [got.ox, got.oy];
  near(dist(c, o), got.dist, 1e-9, `distance between the closest points${where()}`);
  const rect = bodyRect(pose, car);
  if (got.dist > 0) {
    if (!(pointOutlineDist(c, rect) <= 1e-9)) assert.fail(`the car point is ${pointOutlineDist(c, rect)} m off the body outline${where()}`);
  } else if (!pointInConvex(c, rect, 1e-9)) {
    assert.fail(`the car point is ${pointOutlineDist(c, rect)} m outside the body${where()}`);
  }
  let off = Infinity;
  if (got.kind === 'obstacle') {
    for (const ob of g.obstacles) {
      const poly = obstacleCorners(ob);
      off = Math.min(off, pointOutlineDist(o, poly));
      if (got.dist === 0 && pointInConvex(o, poly)) off = 0;
    }
  } else {
    for (const e of outline(g, car).edges) if (e.kind === got.kind) off = Math.min(off, pointSegDist(o, e.a, e.b));
  }
  if (!(off <= 1e-9)) assert.fail(`the other point is ${off} m off the nearest ${got.kind}${where()}`);
  return true;
}

test('clearance matches a brute-force minimum distance', () => {
  const r = mulberry32(50);
  let apart = 0;
  let touching = 0;
  let compared = 0;
  for (let i = 0; i < 1200; i++) {
    const car = randomCar(r);
    const g = randomGarage(r);
    const world = S.buildWorld(g, car);
    const b = world.bounds;
    for (let k = 0; k < 25; k++) {
      const pose = { x: uni(r, b.minX - 1, b.maxX + 1), y: uni(r, b.minY - 1, b.maxY + 1), th: uni(r, -7, 7) };
      if (!assertClearance(g, car, world, pose)) continue;
      const got = S.clearance(world, car, pose);
      if (got.dist > 0) apart++;
      else touching++;
      // inside the world, zero means exactly that the bare body collides
      const bare = { ...car, margin: 0 };
      if (refCollision(g, bare, pose, 0, true).inside && !leavesLaneBelowEnd(g, bare, pose, 0)) {
        assert.equal(S.collides(world, bare, pose, 0, true), got.dist === 0, JSON.stringify({ g, car, pose }));
        compared++;
      }
    }
  }
  assert.ok(apart > 2000 && touching > 5000 && compared > 5000, `unbalanced sample: ${apart} apart, ${touching} touching, ${compared} inside the world`);
});

test('clearance in roomy garages: free poses, bare body, lane end ignored', () => {
  const r = mulberry32(51);
  let checked = 0;
  for (let i = 0; i < 400; i++) {
    const car = randomCar(r);
    const width = uni(r, 8, 30);
    const depth = uni(r, 8, 30);
    const obstacles = [];
    for (let k = Math.floor(r() * 4); k > 0; k--) obstacles.push(randomObstacle(r, width, depth));
    const g = S.normalizeGarage({ width, depth, doorWidth: uni(r, 3, 8), doorOffset: uni(r, -3, 3), obstacles });
    const world = S.buildWorld(g, car);
    for (let k = 0; k < 20; k++) {
      const inLane = { x: g.doorOffset + uni(r, -0.3, 0.3), y: uni(r, -world.laneLen, 0), th: Math.PI / 2 + uni(r, -0.2, 0.2) };
      const pose = r() < 0.2 ? inLane : { x: uni(r, -width / 2, width / 2), y: uni(r, 0, depth), th: uni(r, -7, 7) };
      if (assertClearance(g, car, world, pose)) checked++;
      // the margin does not change the reading
      assert.deepEqual(S.clearance(world, { ...car, margin: 0.5 }, pose), S.clearance(world, { ...car, margin: 0 }, pose));
    }
  }
  assert.ok(checked > 6000);

  // straight in the lane: the lane walls are closest, the end line is ignored
  const car = S.normalizeCar({});
  const world = S.buildWorld({}, car);
  const start = S.clearance(world, car, world.start);
  near(start.dist, (2.6 - car.width) / 2, 1e-9, 'lane wall to body side');
  assert.equal(start.kind, 'lane');
  const low = S.clearance(world, car, { ...world.start, y: -world.laneLen + 0.01 });
  near(low.dist, (2.6 - car.width) / 2, 1e-9, 'rear bumper across the end line');
  // nose 12 cm from the back wall
  const nose = S.clearance(world, car, { x: 0, y: 6 - 0.12 - car.wheelbase - car.frontOverhang, th: Math.PI / 2 });
  near(nose.dist, 0.12, 1e-9, 'nose to back wall');
  assert.equal(nose.kind, 'wall');
  near(nose.oy, 6, 1e-9, 'closest wall point');
  near(nose.cy, 5.88, 1e-9, 'closest car point');
});

test('clearance is 0 for a car wholly inside an obstacle', () => {
  const r = mulberry32(52);
  let checked = 0;
  for (let i = 0; i < 200; i++) {
    const car = randomCar(r);
    if (Math.hypot(car.length, car.width) > 10) continue;
    checked++;
    const world = S.buildWorld({ width: 50, depth: 50, doorWidth: 3, obstacles: [{ kind: 'box', x: 0, y: 25, w: 12, h: 12, rot: uni(r, -180, 180) }] }, car);
    const pose = poseWithBodyAt(car, uni(r, -0.5, 0.5), 25 + uni(r, -0.5, 0.5), uni(r, -7, 7));
    assert.ok(bodyRect(pose, car).every((p) => pointInConvex(p, obstacleCorners(world.garage.obstacles[0]))));
    const got = S.clearance(world, car, pose);
    assert.equal(got.dist, 0);
    assert.equal(got.kind, 'obstacle');
    assertClearance(world.garage, car, world, pose);
  }
  assert.ok(checked > 100);
});

// Pose status and goal pose.

test('poseStatus and isGoalPose follow the body corners and the heading', () => {
  const r = mulberry32(60);
  for (let i = 0; i < 5000; i++) {
    const car = randomCar(r);
    const pose = { x: uni(r, -10, 10), y: uni(r, -car.length - 1, car.length + 1), th: uni(r, -10, 10) };
    const ys = bodyRect(pose, car).map((p) => p[1]);
    const st = S.poseStatus(car, pose);
    assert.equal(st.inside, Math.min(...ys) > 0);
    assert.equal(st.outside, Math.max(...ys) < 0);
    near(st.outward, Math.cos(S.angleDiff(pose.th, -Math.PI / 2)), 1e-12, 'outward');
    const off = Math.abs(S.angleDiff(pose.th, -Math.PI / 2));
    if (Math.abs(off - GOAL_TOL) > 1e-9) assert.equal(S.isGoalPose(car, pose), Math.max(...ys) < 0 && off < GOAL_TOL);
    const tol = uni(r, 0.01, 1.5);
    if (Math.abs(off - tol) > 1e-9) assert.equal(S.isGoalPose(car, pose, tol), Math.max(...ys) < 0 && off < tol);
  }
  near(GOAL_TOL, 30 * DEG, 1e-15, 'GOAL_TOL');
});

// stepSim: one checked step, and random drives built from it.

function makeRun(sc, label) {
  return { ...sc, label, steps: 0, moves: sc.state.moves, lastDir: sc.state.lastDir, entered: sc.state.entered, lastTouch: null, touchKnown: true };
}

// One simulation step with every invariant checked against the pose history
// and the reference geometry.
function checkedStep(run, input, dt) {
  const { g, car, world, state } = run;
  const before = { ...state };
  const ev = S.stepSim(state, world, car, input, dt);
  run.steps++;
  const fail = (msg) =>
    assert.fail(
      `${run.label}, step ${run.steps}: ${msg}\ninput ${JSON.stringify(input)} dt ${dt}\n` +
        `before ${JSON.stringify(before)}\nafter  ${JSON.stringify(state)}\nev ${JSON.stringify(ev)}`
    );

  for (const [k, v] of Object.entries(state)) if (typeof v === 'number' && !Number.isFinite(v)) fail(`${k} is ${v}`);

  // steering: within the lock, towards the target, at the steering rate
  const maxSpeed = input.maxSpeed ?? DEFAULTS.maxSpeed;
  const rate = input.steerRate ?? DEFAULTS.steerRate;
  const target = clamp(input.steer, -car.maxSteer, car.maxSteer);
  const turned = state.steer - before.steer;
  if (Math.abs(state.steer) > car.maxSteer) fail('steering beyond the lock');
  if (Math.abs(turned) > rate * dt + 1e-12) fail('steering changed faster than steerRate');
  if (turned * (target - before.steer) < 0 || Math.abs(target - state.steer) > Math.abs(target - before.steer)) fail('steering moved away from its target');
  if (state.steer !== target && Math.abs(Math.abs(turned) - rate * dt) > 1e-12) fail('steering moved slower than steerRate');

  if (Math.abs(state.v) > maxSpeed + 1e-12) fail(`speed ${state.v} above maxSpeed ${maxSpeed}`);

  // motion: an arc of the bicycle model with the steering angle after slewing
  const d = state.dist - before.dist;
  if (d < 0) fail('dist decreased');
  const dx = state.x - before.x;
  const dy = state.y - before.y;
  const shifted = dx !== 0 || dy !== 0 || state.th !== before.th;
  if (ev.moved !== shifted || ev.moved !== d > 0) fail('ev.moved, the pose and dist disagree');
  let dir = 0;
  if (ev.moved) {
    const mid = (before.th + state.th) / 2;
    dir = dx * Math.cos(mid) + dy * Math.sin(mid) > 0 ? 1 : -1;
    const want = arc(before, state.steer, dir * d, car.wheelbase);
    if (Math.hypot(want.x - state.x, want.y - state.y) > 1e-9 || Math.abs(want.th - state.th) > 1e-9) fail('the step is not an arc of the bicycle model');
  }

  // moves: runs of one direction, counted from the pose history
  const fresh = ev.moved && dir !== run.lastDir;
  if (fresh) {
    run.lastDir = dir;
    run.moves++;
  }
  if (ev.newMove !== fresh) fail('ev.newMove disagrees with the pose history');
  if (state.moves !== run.moves || state.lastDir !== run.lastDir) fail(`moves ${state.moves} (lastDir ${state.lastDir}), the pose history says ${run.moves} (${run.lastDir})`);
  if (Math.abs(state.t - (before.t + (state.moves > 0 ? dt : 0))) > 1e-9) fail('t did not advance by dt after the first movement');

  // never in a wall
  if (S.collides(world, car, state)) fail('the step ends in a colliding pose');
  const ref = refCollision(g, car, state);
  if (!ref.inside || ref.sep < -1e-9) fail(`reference: the step ends in a colliding pose (gap ${ref.sep})`);

  // and never through one: sample the driven arc every millimetre
  if (ev.moved) {
    const n = Math.ceil((d * reach(car, state.steer)) / 0.001);
    for (let j = 1; j < n; j++) {
      const p = arc(before, state.steer, (dir * d * j) / n, car.wheelbase);
      if (S.collides(world, car, p, -CLIP - 1e-6)) fail(`passed more than ${CLIP * 1000} mm into something at ${JSON.stringify(p)}`);
    }
  }

  // bumps
  if (state.bumps - before.bumps !== (ev.bump ? 1 : 0)) fail('bumps and ev.bump disagree');
  if (ev.bump && !(state.v === 0 && state.contact && ev.bumpSpeed >= 0 && ev.bumpSpeed <= maxSpeed + 1e-12)) fail('a bump must stop the car and report its speed');
  if (!ev.bump && ev.bumpSpeed !== 0) fail('bumpSpeed without a bump');
  const throttle = clamp(input.throttle, -1, 1);
  if (ev.bump || (state.v === 0 && !state.done && (before.v !== 0 || throttle !== 0))) {
    // a grown body touches with a corner up to sqrt(2) margins from the bare one
    const grown = Math.SQRT2 * car.margin;
    const solid = refClearance(g, car, state).dist;
    const end = refEndDistance(g, car, state);
    const nearSolid = solid <= grown + TOUCH;
    const nearEnd = end <= grown + TOUCH;
    if (ev.bump && !nearSolid) fail(`bump counted ${solid} m away from the nearest wall or obstacle`);
    const since = run.lastTouch === null ? Infinity : state.dist - run.lastTouch;
    if (ev.bump && run.touchKnown && since < CONTACT_RESET - 1e-9) fail(`new bump only ${since} m after the last touch`);
    // the car pushed on and did not brake, so only an obstruction stops it
    const blocked = throttle !== 0 && maxSpeed > 0 && input.limit == null && before.v * throttle >= 0;
    if (blocked && !nearSolid && !nearEnd) fail('stopped with nothing in the way');
    if (blocked && nearEnd && solid > grown + 0.02) {
      if (ev.bump) fail('the lane end counted as a bump');
    } else if (blocked && nearSolid && end > grown + 0.02) {
      if (since > CONTACT_RESET + 1e-9 && !ev.bump) fail(`hit a wall or obstacle after ${since} m without a bump`);
      run.lastTouch = state.dist;
      run.touchKnown = true;
    } else if (ev.bump) {
      run.lastTouch = state.dist;
      run.touchKnown = true;
    } else if (solid <= grown + 0.02) {
      // may or may not have touched
      run.lastTouch = state.dist;
      run.touchKnown = false;
    }
  }

  // goal
  const ys = bodyRect(state, car).map((p) => p[1]);
  const allIn = ys.every((y) => y > 0);
  const allOut = ys.every((y) => y < 0);
  const outward = -Math.sin(state.th);
  if (allIn) run.entered = true;
  if (state.entered !== run.entered) fail('entered must be set once the whole body is inside, and only then');
  const goal = allOut && outward >= Math.cos(GOAL_TOL);
  if (state.done !== goal || ev.success !== goal) fail('done must be set exactly when the body is out and the nose points out');
  if (goal ? !(state.result === 'success' && state.v === 0) : state.result !== null) fail('result and done disagree');
  if (state.backedOut !== (!goal && allOut && run.entered && outward < 0)) fail('backedOut');
  return ev;
}

function randomInput(r, car) {
  const t = r();
  const throttle = t < 0.38 ? 1 : t < 0.76 ? -1 : t < 0.84 ? 0 : uni(r, -1, 1);
  const s = r();
  const steer = s < 0.25 ? car.maxSteer : s < 0.5 ? -car.maxSteer : s < 0.62 ? 0 : uni(r, -1.3, 1.3) * car.maxSteer;
  return { throttle, steer };
}

function placeInside(r, sc) {
  for (let i = 0; i < 400; i++) {
    place(sc.state, uni(r, -sc.g.width / 2, sc.g.width / 2), uni(r, 0, sc.g.depth), uni(r, 0, 2 * Math.PI));
    if (!S.collides(sc.world, sc.car, sc.state, 0.05)) return true;
  }
  return false;
}

function assertFinishedRunIsFrozen(r, sc) {
  const frozen = { ...sc.state };
  for (let i = 0; i < 50; i++) {
    const ev = S.stepSim(sc.state, sc.world, sc.car, randomInput(r, sc.car), pick(r, DTS));
    assert.deepEqual(ev, { moved: false, newMove: false, bump: false, bumpSpeed: 0, success: false });
    assert.deepEqual(sc.state, frozen);
  }
}

// Drives with random inputs held for random times. Returns the run.
function randomDrive(r, sc, dt, steps, label, base = {}) {
  const run = makeRun(sc, label);
  let input = null;
  let hold = 0;
  for (let i = 0; i < steps; i++) {
    if (hold-- <= 0) {
      input = { ...base, ...randomInput(r, sc.car) };
      hold = Math.ceil(uni(r, 0.2, 4) / dt);
    }
    checkedStep(run, input, dt);
    if (sc.state.done) {
      assertFinishedRunIsFrozen(r, sc);
      break;
    }
  }
  return run;
}

const PILLAR_YARD = {
  width: 9,
  depth: 7,
  doorWidth: 3.2,
  doorOffset: 1.5,
  obstacles: [
    { kind: 'pillar', x: -2, y: 3, w: 0.3, h: 0.3, rot: 30 },
    { kind: 'box', x: 2.6, y: 5.2, w: 1.2, h: 0.6, rot: -20 },
    { kind: 'pillar', x: 0.4, y: 2.4, w: 0.1, h: 0.1, rot: 45 },
    { kind: 'car', x: -3.4, y: 5, w: 1.8, h: 4.2, rot: 8 },
  ],
};

const BIG_HALL = {
  width: 30,
  depth: 30,
  doorWidth: 4,
  obstacles: [
    { kind: 'pillar', x: 6, y: 9, w: 0.1, h: 0.1, rot: 20 },
    { kind: 'pillar', x: -7, y: 14, w: 0.4, h: 0.4, rot: 0 },
    { kind: 'box', x: 3, y: 22, w: 3, h: 0.1, rot: 50 },
  ],
};

// The longest car on the shortest wheelbase: its tail swings 19 times as far as the rear axle moves.
const LONG_TAIL = { length: 12, width: 1, wheelbase: 1, frontOverhang: 0.1, maxSteerDeg: 60 };

function driveScenes(r) {
  const scenes = [
    ['double/compact', scene(byId(GARAGE_PRESETS, 'double'), byId(CAR_PRESETS, 'compact'))],
    ['hall/city + margin', scene(byId(GARAGE_PRESETS, 'hall'), { ...byId(CAR_PRESETS, 'city'), margin: 0.1 })],
    ['narrow/sedan', scene(byId(GARAGE_PRESETS, 'narrow'), byId(CAR_PRESETS, 'sedan'))],
    ['side-door/pickup + margin', scene(byId(GARAGE_PRESETS, 'side-door'), { ...byId(CAR_PRESETS, 'pickup'), margin: 0.05 })],
    ['pillar yard/suv + margin', scene(PILLAR_YARD, { ...byId(CAR_PRESETS, 'suv'), margin: 0.25 })],
    ['pillar yard/city', scene(PILLAR_YARD, byId(CAR_PRESETS, 'city'))],
    ['big hall/long tail', scene(BIG_HALL, LONG_TAIL)],
  ];
  while (scenes.length < 12) {
    const car = randomCar(r);
    const width = uni(r, 4, 12);
    const depth = uni(r, 4, 12);
    const doorWidth = Math.min(width, car.width + 2 * car.margin + uni(r, 0.3, 2));
    const obstacles = [];
    for (let k = Math.floor(r() * 5); k > 0; k--) obstacles.push({ ...randomObstacle(r, width, depth), w: uni(r, 0.1, 1.2), h: uni(r, 0.1, 1.2), y: uni(r, 1.5, depth) });
    const sc = scene({ width, depth, doorWidth, doorOffset: uni(r, -3, 3), obstacles }, car);
    if (!sc.world.startBlocked) scenes.push([`random ${scenes.length}`, sc]);
  }
  return scenes;
}

for (const [dt, steps, seed] of [
  [DT, 5000, 70],
  [0.1, 1500, 71],
  [0.5, 600, 72],
]) {
  test(`stepSim invariants under random drives, dt = ${dt.toFixed(4)} s`, () => {
    const r = mulberry32(seed);
    let bumps = 0;
    let moves = 0;
    let n = 0;
    for (const [label, sc] of driveScenes(r)) {
      assert.equal(sc.world.startBlocked, false, label);
      for (const from of ['lane', 'inside']) {
        sc.state = S.createState(sc.world);
        if (from === 'inside' && !placeInside(r, sc)) continue;
        // a faster car for some runs
        const base = n++ % 3 === 2 ? { maxSpeed: 4 } : {};
        const run = randomDrive(r, sc, dt, steps, `${label} from the ${from}`, base);
        bumps += sc.state.bumps;
        moves += run.moves;
      }
    }
    assert.ok(bumps > 100 && moves > 100, `the drives should bump and reverse a lot: ${bumps} bumps, ${moves} moves`);
  });
}

// stepSim: single behaviours.

function holdFor(run, input, dt, seconds) {
  for (let i = Math.ceil(seconds / dt); i > 0; i--) checkedStep(run, input, dt);
}

// Drives a set distance with input.limit, the way the autopilot does.
function driveExactly(run, dir, metres, dt) {
  const from = run.state.dist;
  for (let i = 0; i < 100000; i++) {
    const left = metres - (run.state.dist - from);
    if (left <= 1e-12 && run.state.v === 0) return;
    checkedStep(run, { throttle: dir, steer: 0, limit: Math.max(0, left) }, dt);
  }
  assert.fail('never arrived');
}

test('stepSim: holding the throttle into a wall is one bump, a few millimetres short', () => {
  for (const dt of DTS) {
    for (const margin of [0, 0.2]) {
      const run = makeRun(scene({ width: 6, depth: 6, doorWidth: 2.6 }, { ...S.DEFAULT_CAR, margin }), `dt ${dt} margin ${margin}`);
      const { car, state } = run;
      let events = 0;
      for (let i = Math.ceil(12 / dt); i > 0; i--) if (checkedStep(run, { throttle: 1, steer: 0 }, dt).bump) events++;
      assert.equal(state.bumps, 1, run.label);
      assert.equal(events, 1, run.label);
      assert.equal(state.contact, true);
      assert.equal(state.v, 0);
      assert.equal(state.moves, 1);
      const gap = 6 - (state.y + car.wheelbase + car.frontOverhang) - margin;
      assert.ok(gap > -1e-9 && gap < TOUCH, `${run.label}: stopped ${gap} m from the wall`);
      near(state.x, 0, 1e-12, 'x');
      near(state.th, Math.PI / 2, 1e-12, 'th');
      near(S.clearance(run.world, car, state).dist, gap + margin, 1e-9, 'clearance');
    }
  }
});

test('stepSim: backing away 5 cm and touching again is a second bump', () => {
  for (const dt of DTS) {
    const run = makeRun(scene({ width: 6, depth: 6, doorWidth: 2.6 }), `dt ${dt}`);
    const { state } = run;
    holdFor(run, { throttle: 1, steer: 0 }, dt, 12);
    assert.equal(state.bumps, 1);

    // 2 cm away and back: still the same contact
    for (let k = 0; k < 3; k++) {
      driveExactly(run, -1, 0.02, dt);
      assert.equal(state.contact, true, `dt ${dt}: contact after backing 2 cm`);
      holdFor(run, { throttle: 1, steer: 0 }, dt, 3);
      assert.equal(state.bumps, 1, `dt ${dt}: touching again after 2 cm`);
    }
    // 6 cm away: a new bump
    driveExactly(run, -1, 0.06, dt);
    assert.equal(state.contact, false, `dt ${dt}: contact after backing 6 cm`);
    holdFor(run, { throttle: 1, steer: 0 }, dt, 3);
    assert.equal(state.bumps, 2, `dt ${dt}: touching again after 6 cm`);

    // backing away under throttle, far more than 5 cm
    holdFor(run, { throttle: -1, steer: 0 }, dt, 1);
    holdFor(run, { throttle: 1, steer: 0 }, dt, 6);
    assert.equal(state.bumps, 3, `dt ${dt}: touching again after backing away`);
  }
});

test('stepSim: every trip of more than 5 cm between two obstacles is a new bump', () => {
  // the car sits between two boxes with `slack` metres to spare
  const slot = (slack) => {
    const car = S.normalizeCar({});
    const boxes = [
      { kind: 'box', x: 0, y: 6, w: 4, h: 1, rot: 0 },
      { kind: 'box', x: 0, y: 7 + car.length + slack, w: 4, h: 1, rot: 0 },
    ];
    const sc = scene({ width: 10, depth: 20, doorWidth: 3, obstacles: boxes }, car);
    place(sc.state, 0, 6.5 + car.rearOverhang + slack / 2, Math.PI / 2);
    return sc;
  };
  for (const dt of DTS) {
    const wide = makeRun(slot(0.32), `dt ${dt}, 32 cm slot`);
    for (let leg = 1; leg <= 6; leg++) {
      holdFor(wide, { throttle: leg % 2 ? 1 : -1, steer: 0 }, dt, 2.5);
      assert.equal(wide.state.bumps, leg, `${wide.label}: bumps after ${leg} trips`);
    }
    assert.equal(wide.state.moves, 6);

    const tight = makeRun(slot(0.03), `dt ${dt}, 3 cm slot`);
    for (let leg = 1; leg <= 6; leg++) holdFor(tight, { throttle: leg % 2 ? 1 : -1, steer: 0 }, dt, 2.5);
    assert.equal(tight.state.bumps, 1, `${tight.label}: never 5 cm clear of the last touch`);
  }
});

test('stepSim: the lane end stops the car without a bump', () => {
  for (const dt of DTS) {
    for (const margin of [0, 0.3]) {
      const run = makeRun(scene({}, { ...S.DEFAULT_CAR, margin }), `dt ${dt} margin ${margin}`);
      const { car, state, world } = run;
      holdFor(run, { throttle: -1, steer: 0 }, dt, 10);
      assert.equal(state.bumps, 0);
      assert.equal(state.contact, false);
      assert.equal(state.v, 0);
      assert.equal(state.moves, 1);
      const gap = state.y - car.rearOverhang - margin + world.laneLen;
      assert.ok(gap > -1e-9 && gap < TOUCH, `${run.label}: stopped ${gap} m from the lane end`);
      // and it can drive off again
      holdFor(run, { throttle: 1, steer: 0 }, dt, 1);
      assert.ok(state.y > -world.laneLen + car.rearOverhang + 0.3);
      assert.equal(state.bumps, 0);
    }
  }
});

test('stepSim: backing into the lane at an angle bumps only on a lane wall', () => {
  const r = mulberry32(73);
  let endStops = 0;
  let wallStops = 0;
  for (let i = 0; i < 900; i++) {
    const dt = DTS[i % 3];
    const sc = scene({ width: 8, depth: 6, doorWidth: uni(r, 2.2, 3.8) }, S.DEFAULT_CAR);
    const run = makeRun(sc, `case ${i}, dt ${dt}`);
    const input = { throttle: -1, steer: uni(r, -1, 1) * sc.car.maxSteer, steerRate: Infinity };
    for (let k = Math.ceil(8 / dt); k > 0 && !(sc.state.v === 0 && sc.state.dist > 0); k--) checkedStep(run, input, dt);
    if (sc.state.bumps) wallStops++;
    else endStops++;
  }
  assert.ok(endStops > 100 && wallStops > 100, `${endStops} stops at the end, ${wallStops} on a wall`);
});

test('stepSim: stopped by the lane end a few millimetres from a lane wall is no bump', () => {
  const car = S.normalizeCar({});
  const tilt = 40 * DEG;
  const back = { throttle: -1, steer: 0 };
  for (const dt of DTS) {
    // twelve start heights, so the stop falls anywhere between two collision checks
    for (let k = 0; k < 12; k++) {
      const y0 = -1.9 - 0.0237 * k;
      // where the end line stops the car when the lane has room to spare
      const wide = scene({ width: 12, depth: 6, doorWidth: 10 }, car);
      place(wide.state, 0, y0, Math.PI / 2 + tilt);
      assert.equal(S.collides(wide.world, car, wide.state), false);
      for (let i = Math.ceil(10 / dt); i > 0; i--) S.stepSim(wide.state, wide.world, car, back, dt);
      assert.equal(wide.state.bumps, 0);
      const reachX = Math.max(...bodyRect(wide.state, car).map((p) => p[0]));

      for (const [gap, bumps] of [
        [0.004, 0],
        [-0.004, 1],
      ]) {
        // the same drive with the right lane wall 4 mm beyond or 4 mm short of that
        const x1 = reachX + gap;
        const sc = scene({ width: 12, depth: 6, doorWidth: x1 + 4, doorOffset: (x1 - 4) / 2 }, car);
        near(sc.world.door.x1, x1, 1.01e-4, 'right lane wall');
        place(sc.state, 0, y0, Math.PI / 2 + tilt);
        const run = makeRun(sc, `dt ${dt}, start ${y0}, wall ${gap * 1000} mm`);
        for (let i = Math.ceil(10 / dt); i > 0; i--) checkedStep(run, back, dt);
        assert.equal(sc.state.bumps, bumps, run.label);
        assert.equal(sc.state.v, 0);
        const wall = refClearance(sc.g, car, sc.state).dist;
        const end = refEndDistance(sc.g, car, sc.state);
        if (bumps) assert.ok(wall < TOUCH && end > TOUCH, `${run.label}: wall ${wall}, end ${end}`);
        else assert.ok(end < TOUCH && wall > TOUCH && wall < 0.005, `${run.label}: wall ${wall}, end ${end}`);
      }
    }
  }
});

test('stepSim: a trip to the lane end and back is movement away from the last contact', () => {
  const car = S.normalizeCar({});
  const slack = 0.04;
  for (const dt of DTS) {
    // a box across the lane leaves the car 4 cm between it and the lane end
    const sc = scene({ obstacles: [{ kind: 'box', x: 0, y: 0, w: 1, h: 4 - 2 * slack, rot: 0 }] }, car);
    place(sc.state, 0, -sc.world.laneLen + car.rearOverhang + slack / 2, Math.PI / 2);
    assert.equal(S.collides(sc.world, car, sc.state), false);
    const run = makeRun(sc, `dt ${dt}`);
    for (let trip = 1; trip <= 5; trip++) {
      // 2 cm to the box the first time, then 4 cm back and 4 cm forth
      holdFor(run, { throttle: 1, steer: 0 }, dt, 2);
      assert.equal(sc.state.bumps, trip, `${run.label}: bumps after touching the box ${trip} times`);
      holdFor(run, { throttle: -1, steer: 0 }, dt, 2);
      assert.equal(sc.state.bumps, trip, `${run.label}: the lane end is no bump`);
    }
  }
});

test('stepSim: a coarse step does not jump over a thin pillar', () => {
  // 6 m per step straight at a 10 cm pillar
  for (const [w, h, rot] of [
    [0.1, 0.1, 0],
    [0.1, 0.1, 45],
    [3, 0.1, 0],
  ]) {
    const run = makeRun(scene({ width: 6, depth: 14, doorWidth: 2.6, obstacles: [{ kind: 'pillar', x: 0.3, y: 7, w, h, rot }] }), `pillar ${w} x ${h} at ${rot} deg`);
    const { car, state } = run;
    const nearest = Math.min(...obstacleCorners(run.g.obstacles[0]).map((p) => p[1]));
    for (let i = 0; i < 8; i++) checkedStep(run, { throttle: 1, steer: 0, maxSpeed: 12, accel: 100 }, 0.5);
    const nose = state.y + car.wheelbase + car.frontOverhang;
    assert.ok(nose < nearest + 1e-9 && nose > nearest - TOUCH, `${run.label}: nose at ${nose}, pillar from ${nearest}`);
    assert.equal(state.bumps, 1);
  }
});

test('stepSim: a swinging corner does not pass through a pillar', () => {
  const r = mulberry32(74);
  let bumped = 0;
  let passed = 0;
  for (const spec of [S.DEFAULT_CAR, LONG_TAIL, { ...byId(CAR_PRESETS, 'pickup'), maxSteerDeg: 45, margin: 0.1 }]) {
    const car = S.normalizeCar(spec);
    const t = S.turnInfo(car);
    const outer = Math.max(t.rOuterFront, t.rOuterRear) + Math.SQRT2 * car.margin;
    for (const dt of DTS) {
      for (let i = 0; i < 90; i++) {
        // a pillar where the outermost corner sweeps on a full-lock left turn:
        // some well inside or outside its path, most just grazed by it
        const radius = outer + (i < 30 ? uni(r, -0.1, 0.25) : uni(r, 0.02, 0.07));
        const angle = uni(r, 0, 2 * Math.PI);
        const pillar = { kind: 'pillar', x: -t.rMin + radius * Math.cos(angle), y: 25 + radius * Math.sin(angle), w: 0.1, h: 0.1, rot: uni(r, 0, 90) };
        const sc = scene({ width: 50, depth: 50, doorWidth: 4, obstacles: [pillar] }, car);
        place(sc.state, 0, 25, Math.PI / 2);
        sc.state.steer = car.maxSteer;
        if (S.collides(sc.world, car, sc.state)) continue;
        const run = makeRun(sc, `length ${car.length}, dt ${dt}, pillar ${JSON.stringify(pillar)}`);
        const lap = 2.1 * Math.PI * t.rMin;
        while (sc.state.dist < lap && !sc.state.bumps) checkedStep(run, { throttle: 1, steer: car.maxSteer }, dt);
        if (sc.state.bumps) bumped++;
        else passed++;
      }
    }
  }
  assert.ok(bumped > 100 && passed > 50, `${bumped} runs hit the pillar, ${passed} cleared it`);
});

test('stepSim: input.limit stops exactly at the distance with v = 0', () => {
  for (const dt of DTS) {
    for (const metres of [0.0004, 0.05, 1, 3.2137]) {
      for (const dir of [1, -1]) {
        const sc = scene({ width: 30, depth: 30, doorWidth: 3 });
        place(sc.state, 1, 15, Math.PI / 2);
        const run = makeRun(sc, `dt ${dt}, ${metres} m, dir ${dir}`);
        driveExactly(run, dir, metres, dt);
        near(sc.state.dist, metres, 1e-12, `${run.label}: dist`);
        near(sc.state.y, 15 + dir * metres, 1e-12, `${run.label}: y`);
        assert.equal(sc.state.v, 0);
        assert.equal(sc.state.moves, 1);
        assert.equal(sc.state.bumps, 0);
      }
    }
  }
  // an arc of a given length ends where the closed form says
  const sc = scene({ width: 30, depth: 30, doorWidth: 3 });
  place(sc.state, 0, 15, 0.3);
  const from = { x: 0, y: 15, th: 0.3 };
  const run = makeRun(sc, 'arc');
  const steer = 0.4;
  holdFor(run, { throttle: 0, steer }, DT, 2);
  assert.equal(sc.state.steer, steer);
  for (let i = 0; i < 5000 && !(sc.state.dist > 0 && sc.state.v === 0); i++) checkedStep(run, { throttle: -1, steer, limit: Math.max(0, 2.5 - sc.state.dist) }, DT);
  const want = arc(from, steer, -2.5, sc.car.wheelbase);
  near(sc.state.x, want.x, 1e-9, 'arc x');
  near(sc.state.y, want.y, 1e-9, 'arc y');
  near(sc.state.th, want.th, 1e-9, 'arc th');
});

test('stepSim: limit 0 stops the car on the spot', () => {
  const sc = scene({ width: 30, depth: 30, doorWidth: 3 });
  place(sc.state, 0, 10, Math.PI / 2);
  const run = makeRun(sc, 'limit 0');
  holdFor(run, { throttle: 1, steer: 0 }, DT, 2);
  assert.equal(sc.state.v, DEFAULTS.maxSpeed);
  const at = { ...sc.state };
  const ev = checkedStep(run, { throttle: 1, steer: 0, limit: 0 }, DT);
  assert.equal(ev.moved, false);
  assert.equal(sc.state.v, 0);
  assert.deepEqual([sc.state.x, sc.state.y, sc.state.th, sc.state.dist], [at.x, at.y, at.th, at.dist]);
});

test('stepSim: a limit of Infinity is no limit', () => {
  const a = scene({});
  const b = scene({});
  for (let i = 0; i < 400; i++) {
    const input = { throttle: i < 250 ? 1 : -1, steer: 0.2 };
    S.stepSim(a.state, a.world, a.car, input, DT);
    S.stepSim(b.state, b.world, b.car, { ...input, limit: Infinity }, DT);
    assert.deepEqual(b.state, a.state);
  }
  assert.ok(a.state.dist > 1);
});

test('stepSim: garbage input fields never corrupt the state', () => {
  const r = mulberry32(75);
  const sc = scene(PILLAR_YARD, byId(CAR_PRESETS, 'city'));
  const { car, world } = sc;
  let state = sc.state;
  let travelled = 0;
  for (let i = 0; i < 20000; i++) {
    const input = {};
    for (const f of ['throttle', 'steer', 'maxSpeed', 'steerRate', 'accel', 'brake', 'limit']) {
      const t = r();
      if (t < 0.5) continue;
      input[f] = t < 0.8 ? pick(r, GARBAGE) : uni(r, -3, 3);
    }
    // keep the car moving in between
    if (r() < 0.5) {
      input.throttle = pick(r, [1, -1]);
      delete input.limit;
    }
    const before = { ...state };
    const label = () => `step ${i}, input {${Object.entries(input).map(([k, v]) => `${k}: ${String(v)}`)}}`;
    try {
      S.stepSim(state, world, car, input, pick(r, DTS));
    } catch (e) {
      assert.fail(`threw ${e.message} at ${label()}`);
    }
    for (const [k, v] of Object.entries(state)) if (typeof v === 'number' && !Number.isFinite(v)) assert.fail(`${k} is ${v} at ${label()}`);
    assert.ok(Math.abs(state.steer) <= car.maxSteer, label());
    assert.ok(state.dist >= before.dist && state.bumps >= before.bumps && state.moves >= before.moves && state.t >= before.t, label());
    if (S.collides(world, car, state)) assert.fail(`in a wall at ${label()}`);
    travelled += state.dist - before.dist;
    if (state.done) state = S.createState(world);
  }
  assert.ok(travelled > 100, `only ${travelled} m driven`);
});

test('stepSim: a copy of the state continues exactly like the original', () => {
  const r = mulberry32(76);
  const sc = scene(PILLAR_YARD, byId(CAR_PRESETS, 'compact'));
  const { car, world, state } = sc;
  const inputs = [];
  let input = null;
  for (let i = 0; i < 3000; i++) {
    if (i % 40 === 0) input = randomInput(r, car);
    inputs.push(input);
  }
  for (let i = 0; i < 1500; i++) S.stepSim(state, world, car, inputs[i], DT);
  const copy = JSON.parse(JSON.stringify(state));
  assert.deepEqual(copy, state, 'the state is plain data');
  for (let i = 1500; i < 3000; i++) {
    // another world in between must not leak into this run
    if (i % 500 === 0) S.clearance(S.buildWorld({ width: 3 }, {}), car, { x: 0, y: 0, th: 1 });
    const a = S.stepSim(state, world, car, inputs[i], DT);
    const b = S.stepSim(copy, world, car, inputs[i], DT);
    assert.deepEqual(b, a);
    assert.deepEqual(copy, state);
  }
  assert.ok(state.moves > 3 && state.dist > 5);
});

test('stepSim: speed follows the throttle within maxSpeed, accel and brake', () => {
  const sc = scene({ width: 40, depth: 40, doorWidth: 3 });
  place(sc.state, 0, 5, Math.PI / 2);
  const run = makeRun(sc, 'speed');
  const { state } = run;
  checkedStep(run, { throttle: 1, steer: 0 }, DT);
  near(state.v, DEFAULTS.accel * DT, 1e-12, 'first step');
  holdFor(run, { throttle: 1, steer: 0 }, DT, 2);
  assert.equal(state.v, DEFAULTS.maxSpeed);
  checkedStep(run, { throttle: 0.5, steer: 0 }, DT);
  near(state.v, DEFAULTS.maxSpeed - DEFAULTS.brake * DT, 1e-12, 'slowing to half throttle');
  holdFor(run, { throttle: 0.5, steer: 0 }, DT, 1);
  near(state.v, DEFAULTS.maxSpeed / 2, 1e-12, 'half throttle');
  checkedStep(run, { throttle: -1, steer: 0 }, DT);
  near(state.v, DEFAULTS.maxSpeed / 2 - DEFAULTS.brake * DT, 1e-12, 'braking before reversing');
  holdFor(run, { throttle: -1, steer: 0 }, DT, 3);
  assert.equal(state.v, -DEFAULTS.maxSpeed);
  assert.equal(state.moves, 2);
  holdFor(run, { throttle: 0, steer: 0 }, DT, 1);
  assert.equal(state.v, 0);
  holdFor(run, { throttle: 1, steer: 0, maxSpeed: 0.4, accel: 1, brake: 1 }, DT, 2);
  near(state.v, 0.4, 1e-12, 'custom maxSpeed');
  assert.equal(state.moves, 3);
});

test('stepSim: the wheel turns at rest and does not move the car', () => {
  const sc = scene({});
  const run = makeRun(sc, 'steering at rest');
  const start = { ...sc.state };
  holdFor(run, { throttle: 0, steer: 99 }, DT, 0.4);
  near(sc.state.steer, DEFAULTS.steerRate * 0.4, 1e-9, 'steer after 0.4 s');
  holdFor(run, { throttle: 0, steer: 99 }, DT, 3);
  assert.equal(sc.state.steer, sc.car.maxSteer);
  holdFor(run, { throttle: 0, steer: -99, steerRate: Infinity }, DT, DT);
  assert.equal(sc.state.steer, -sc.car.maxSteer);
  assert.deepEqual({ ...sc.state, steer: 0 }, start, 'only the steering angle changed, the clock has not started');
});

test('stepSim: dt of 0, negative, NaN or infinite changes nothing', () => {
  const sc = scene({});
  const run = makeRun(sc, 'bad dt');
  for (const prepare of [() => {}, () => holdFor(run, { throttle: 1, steer: 0.3 }, DT, 1)]) {
    prepare();
    const frozen = { ...sc.state };
    for (const dt of [0, -0, -1, -DT, NaN, -Infinity, Infinity, undefined, null, 'abc']) {
      const ev = S.stepSim(sc.state, sc.world, sc.car, { throttle: -1, steer: -0.5, limit: 1 }, dt);
      assert.deepEqual(ev, { moved: false, newMove: false, bump: false, bumpSpeed: 0, success: false }, `dt ${dt}`);
      assert.deepEqual(sc.state, frozen, `dt ${dt}`);
    }
  }
});

// Goal logic.

test('goal: not successful at the start, and not for standing or steering there', () => {
  const r = mulberry32(80);
  for (const p of GARAGE_PRESETS) {
    for (const c of CAR_PRESETS) {
      const sc = scene(p, c);
      assert.equal(S.isGoalPose(sc.car, sc.world.start), false);
      const run = makeRun(sc, `${p.id}/${c.id}`);
      for (let i = 0; i < 20; i++) checkedStep(run, { throttle: 0, steer: uni(r, -1, 1) }, DT);
      assert.equal(sc.state.done, false);
      assert.equal(sc.state.result, null);
      assert.equal(sc.state.backedOut, false);
      assert.equal(sc.state.entered, false);
    }
  }
});

test('goal: reversing back out sets backedOut and is never a success', () => {
  for (const dt of DTS) {
    const sc = scene({});
    const run = makeRun(sc, `dt ${dt}`);
    const { car, state } = sc;
    // nose in only: not entered, so backing out is nothing special
    driveExactly(run, 1, 2, dt);
    assert.equal(state.entered, false);
    holdFor(run, { throttle: -1, steer: 0 }, dt, 6);
    assert.equal(state.backedOut, false);
    assert.equal(state.done, false);

    // all the way in
    while (state.y - car.rearOverhang <= 0.05) checkedStep(run, { throttle: 1, steer: 0 }, dt);
    assert.equal(state.entered, true);
    assert.equal(state.backedOut, false);
    // and straight back out
    let sawBackedOut = false;
    for (let i = Math.ceil(10 / dt); i > 0; i--) {
      checkedStep(run, { throttle: -1, steer: 0 }, dt);
      const out = state.y + car.wheelbase + car.frontOverhang < 0;
      assert.equal(state.backedOut, out);
      sawBackedOut = sawBackedOut || out;
      assert.equal(state.done, false);
    }
    assert.ok(sawBackedOut);
    assert.equal(state.result, null);
    // nosing back in clears it
    holdFor(run, { throttle: 1, steer: 0 }, dt, 2);
    assert.equal(state.backedOut, false);
    assert.equal(state.entered, true);
  }
});

test('goal: drive in, U-turn, drive out succeeds once the whole body is out', () => {
  for (const dt of [DT, 0.02, 0.1]) {
    const sc = scene({ width: 20, depth: 20, doorWidth: 3 });
    const { car, state, world } = sc;
    const R = S.turnInfo(car).rMin;
    // in 1 m past the door line, a quarter turn right, three quarters left,
    // which ends on the door axis nose-out, then straight out
    const segments = [
      { dir: 1, steer: 0, dist: -world.start.y + 1 },
      { dir: 1, steer: -car.maxSteer, dist: (R * Math.PI) / 2 },
      { dir: 1, steer: car.maxSteer, dist: (R * 3 * Math.PI) / 2 },
      { dir: 1, steer: 0, dist: 30 },
    ];
    const ap = S.createAutopilot(segments, car);
    const run = makeRun(sc, `dt ${dt}`);
    let successes = 0;
    let enteredAt = null;
    let last = null;
    for (let i = 0; i < 100000 && !state.done; i++) {
      last = { ...state };
      const ev = checkedStep(run, S.autopilotInput(ap, state), dt);
      if (ev.success) successes++;
      if (state.entered && enteredAt === null) enteredAt = state.y - car.rearOverhang;
    }
    assert.equal(state.done, true, `dt ${dt}`);
    assert.equal(state.result, 'success');
    assert.equal(successes, 1);
    assert.equal(state.v, 0);
    assert.equal(state.bumps, 0);
    assert.equal(state.moves, 1);
    assert.equal(state.entered, true);
    assert.equal(state.backedOut, false);
    // entered was set by the first step that had the rear bumper past the door
    assert.ok(enteredAt > 0 && enteredAt < DEFAULTS.maxSpeed * dt + 1e-9, `entered ${enteredAt} m in`);
    // half a turn, back on the door axis
    near(state.th - world.start.th, Math.PI, 1e-9, 'total turn');
    near(state.x, 0, 1e-8, 'x');
    // success came with the step that took the rear bumper across the door line
    const rearBefore = last.y + car.rearOverhang;
    const rearAfter = state.y + car.rearOverhang;
    assert.ok(rearBefore >= 0 && rearAfter < 0, `rear bumper went from ${rearBefore} to ${rearAfter}`);
    assert.ok(S.isGoalPose(car, state) && !S.isGoalPose(car, last));
    assertFinishedRunIsFrozen(mulberry32(81), sc);
  }
});

test('goal: the nose must point out within GOAL_TOL', () => {
  for (const dt of DTS) {
    for (const [offDeg, wins] of [
      [0, true],
      [29.5, true],
      [-29.5, true],
      [30.5, false],
      [-30.5, false],
      [90, false],
      [180, false],
    ]) {
      // a door as wide as the garage, so any angle fits through
      const sc = scene({ width: 40, depth: 12, doorWidth: 40 });
      place(sc.state, 0, 6, -Math.PI / 2 + offDeg * DEG + (offDeg === 180 ? 0 : 4 * Math.PI));
      const run = makeRun(sc, `dt ${dt}, ${offDeg} deg off`);
      const throttle = offDeg === 180 ? -1 : 1;
      for (let i = Math.ceil(20 / dt); i > 0 && !sc.state.done; i--) checkedStep(run, { throttle, steer: 0 }, dt);
      assert.equal(sc.state.done, wins, run.label);
      assert.equal(sc.state.result, wins ? 'success' : null, run.label);
      if (offDeg === 180) assert.equal(sc.state.backedOut, true);
      else assert.equal(sc.state.backedOut, false);
    }
  }
});

// Autopilot.

function directionRuns(segments) {
  let runs = 0;
  let last = 0;
  for (const s of segments) {
    if (s.dir !== last) runs++;
    last = s.dir;
  }
  return runs;
}

// Replays segments from the state's pose and checks every step on the way.
function replay(sc, segments, dt, opts, label) {
  const { car, state, world } = sc;
  const ap = S.createAutopilot(segments, car);
  let pose = { x: state.x, y: state.y, th: state.th };
  for (const s of ap.segments) pose = S.stepPose(pose, s.steer, s.dir * s.dist, car.wheelbase);
  const total = ap.segments.reduce((sum, s) => sum + s.dist, 0);
  let steps = 0;
  while (!ap.done) {
    if (steps++ > 200000) assert.fail(`${label}: the autopilot never finished`);
    const input = S.autopilotInput(ap, state, opts);
    const seg = ap.segments[ap.index];
    const wheelOff = seg ? Math.abs(state.steer - seg.steer) > 1e-9 : false;
    const ev = S.stepSim(state, world, car, input, dt);
    if (ev.moved) {
      if (!seg || wheelOff || state.steer !== seg.steer) assert.fail(`${label}: moved with the wheel at ${state.steer}, segment ${JSON.stringify(seg)}`);
      if (Math.sign(state.v || input.throttle) !== seg.dir) assert.fail(`${label}: moved against the segment's direction`);
    }
    if (ev.bump) assert.fail(`${label}: bumped`);
  }
  const where = `${label}\nsegments ${JSON.stringify(ap.segments)}`;
  near(state.x, pose.x, 1e-9, `x, ${where}`);
  near(state.y, pose.y, 1e-9, `y, ${where}`);
  near(state.th, pose.th, 1e-9, `th, ${where}`);
  near(state.dist, total, 1e-9, `dist, ${where}`);
  assert.equal(state.v, 0);
  assert.equal(state.moves, directionRuns(ap.segments), `moves, ${where}`);
  assert.equal(state.bumps, 0);
  return ap;
}

test('autopilot replays random segment lists exactly', () => {
  const r = mulberry32(90);
  let runs = 0;
  while (runs < 150) {
    const car = r() < 0.7 ? S.normalizeCar(pick(r, CAR_PRESETS)) : randomCar(r, false);
    const sc = scene({ width: 50, depth: 50, doorWidth: 3 }, car);
    place(sc.state, uni(r, -3, 3), 25 + uni(r, -3, 3), uni(r, -7, 7));
    const segments = [];
    for (let k = 1 + Math.floor(r() * 6); k > 0; k--) {
      const t = r();
      const steer = t < 0.2 ? 0 : t < 0.5 ? pick(r, [-1, 1]) * car.maxSteer : t < 0.65 ? pick(r, [-1, 1]) * 10 ** uni(r, -9, -3) : uni(r, -1, 1) * car.maxSteer;
      const d = r();
      segments.push({ dir: pick(r, [1, -1]), steer, dist: d < 0.15 ? 10 ** uni(r, -6, -2) : uni(r, 0.02, 2.5) });
    }
    // only collision-free lists
    let pose = { x: sc.state.x, y: sc.state.y, th: sc.state.th };
    let free = true;
    for (const s of segments) {
      for (const p of S.arcPoses(pose, s.steer, car.wheelbase, s.dir * s.dist, 60)) free = free && !S.collides(sc.world, car, p, 0.05);
      pose = S.stepPose(pose, s.steer, s.dir * s.dist, car.wheelbase);
    }
    if (!free) continue;
    runs++;
    const dt = pick(r, [DT, DT, 1 / 60, 0.05]);
    const opts = r() < 0.3 ? { maxSpeed: uni(r, 0.3, 4) } : {};
    replay(sc, segments, dt, opts, `run ${runs}, dt ${dt}`);
  }
});

test('autopilot: segments one float step short of a full simulation step still end exactly', () => {
  const car = S.normalizeCar({});
  for (const steps of [1, 2, 3, 5, 9]) {
    for (const short of [1e-12, 5e-10, 9.9e-10]) {
      // how far the car gets in `steps` steps of free acceleration
      const probe = scene({ width: 50, depth: 50, doorWidth: 3 }, car);
      place(probe.state, 0, 25, 0);
      for (let i = 0; i < steps; i++) S.stepSim(probe.state, probe.world, car, { throttle: 1, steer: 0 }, DT);
      const sc = scene({ width: 50, depth: 50, doorWidth: 3 }, car);
      place(sc.state, 0, 25, 0);
      replay(sc, [{ dir: 1, steer: 0, dist: probe.state.dist + short }, { dir: -1, steer: 0.3, dist: 1 }], DT, {}, `${steps} steps + ${short}`);
    }
  }
});

test('autopilot: stops, turns the wheel at rest, then drives', () => {
  const sc = scene({ width: 50, depth: 50, doorWidth: 3 });
  const { car, state, world } = sc;
  place(state, 0, 25, 0);
  const ap = S.createAutopilot([{ dir: 1, steer: 0, dist: 2 }, { dir: 1, steer: 0.5, dist: 1 }, null, { dir: -1, steer: 99, dist: 1e-12 }, { dir: -3, steer: -99, dist: 1.5 }], car);
  assert.deepEqual(ap.segments, [
    { dir: 1, steer: 0, dist: 2 },
    { dir: 1, steer: 0.5, dist: 1 },
    { dir: -1, steer: -car.maxSteer, dist: 1.5 },
  ]);
  assert.equal(ap.done, false);
  const phases = [];
  for (let i = 0; i < 20000 && !ap.done; i++) {
    const input = S.autopilotInput(ap, state);
    const index = ap.index;
    const ev = S.stepSim(state, world, car, input, DT);
    const phase = `${index}${ev.moved ? 'drive' : 'rest'}`;
    if (phases[phases.length - 1] !== phase) phases.push(phase);
    if (!ev.moved && state.v !== 0) assert.fail('rolling without moving');
  }
  assert.equal(ap.done, true);
  // the wheel is straight at the start, so segment 0 drives at once; the
  // others wait for the wheel
  assert.deepEqual(phases, ['0drive', '1rest', '1drive', '2rest', '2drive', '3rest']);
  assert.equal(state.moves, 2);
  near(state.dist, 4.5, 1e-9, 'dist');
  // once done it asks for nothing
  assert.deepEqual(S.autopilotInput(ap, state, { maxSpeed: 2 }), { maxSpeed: 2, throttle: 0, steer: state.steer });

  for (const empty of [[], null, undefined, [{ dir: 1, steer: 0, dist: 0 }]]) {
    const idle = S.createAutopilot(empty, car);
    assert.equal(idle.done, true);
    assert.deepEqual(S.autopilotInput(idle, state), { throttle: 0, steer: state.steer });
  }
});

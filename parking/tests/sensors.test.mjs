// Tests for the parking sensors.
// Run: node --test parking/tests/sensors.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../sim.js';
import { TONE_DIST, sensorLayout, readSensors, beepPattern, activeGroup } from '../sensors.js';

const { DEG, CAR_PRESETS } = S;
const IDS = ['FL', 'FCL', 'FCR', 'FR', 'RL', 'RCL', 'RCR', 'RR'];
const MIRROR = { FL: 'FR', FCL: 'FCR', RL: 'RR', RCL: 'RCR' };
const EPS = 1e-9;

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

const uni = (r, lo, hi) => lo + (hi - lo) * r();
const pick = (r, list) => list[Math.floor(r() * list.length)];

function near(actual, expected, tol, label) {
  if (expected === Infinity) {
    if (actual !== Infinity) assert.fail(`${label}: got ${actual}, want Infinity`);
    return;
  }
  if (!(Math.abs(actual - expected) <= tol)) assert.fail(`${label}: got ${actual}, want ${expected} (tolerance ${tol})`);
}

const compact = () => S.normalizeCar(S.DEFAULT_CAR);
const byId = (reading, id) => reading.sensors.find((s) => s.id === id);
const layoutById = (car, id) => sensorLayout(car).find((s) => s.id === id);
const front = (car) => car.wheelbase + car.frontOverhang;
const unit = (a) => ({ x: Math.cos(a), y: Math.sin(a) });

// A sensor's point and aim in the world.
function sensorWorld(car, pose, id) {
  const s = layoutById(car, id);
  const c = Math.cos(pose.th);
  const n = Math.sin(pose.th);
  return { x: pose.x + s.x * c - s.y * n, y: pose.y + s.x * n + s.y * c, dir: pose.th + s.dir, half: s.half, range: s.range };
}

// A hand-made world: walls as [ax, ay, bx, by] (kind 'wall' unless given),
// obstacles as polygons (flat corner lists) or rectangles.
function makeWorld(walls = [], obstacles = []) {
  return {
    walls: walls.map(([ax, ay, bx, by, kind = 'wall']) => ({ ax, ay, bx, by, kind })),
    obstacles: obstacles.map((o) => (Array.isArray(o) ? { kind: 'pillar', poly: o } : { ...o, poly: S.obstaclePoly(o) })),
  };
}

// A quadrilateral seen from the point p between the bearings a1 < a2 (world
// radians) and the distances r1 < r2. It lies wholly inside that wedge, and
// its nearest point to p is the middle of its near side, at r1 * cos((a2 - a1) / 2).
function wedgeQuad(p, a1, a2, r1, r2) {
  const at = (a, r) => [p.x + r * Math.cos(a), p.y + r * Math.sin(a)];
  return [...at(a1, r1), ...at(a1, r2), ...at(a2, r2), ...at(a2, r1)];
}

function pointSegDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx - px, ay + t * dy - py);
}

function segmentsOf(world) {
  const out = world.walls.map((w) => [w.ax, w.ay, w.bx, w.by]);
  for (const o of world.obstacles) {
    const p = o.poly;
    for (let k = 0, j = p.length - 2; k < p.length; j = k, k += 2) out.push([p[j], p[j + 1], p[k], p[k + 1]]);
  }
  return out;
}

// A sensor's near field, in the car frame: straight out of its own stretch
// of bumper (halfway to its neighbours, and out to the body's corner) up to
// its range. face is the bumper's x; ahead, whether it faces +x.
function nearField(car, id) {
  const L = sensorLayout(car);
  const s = L.find((o) => o.id === id);
  const mates = L.filter((o) => o.group === s.group && o.id !== id);
  const lo = Math.max(-car.width / 2, ...mates.filter((o) => o.y < s.y).map((o) => (o.y + s.y) / 2));
  const hi = Math.min(car.width / 2, ...mates.filter((o) => o.y > s.y).map((o) => (o.y + s.y) / 2));
  const ahead = s.group === 'front';
  return { x0: ahead ? s.x : s.x - s.range, x1: ahead ? s.x + s.range : s.x, lo, hi, ahead, face: s.x };
}

// A world point in the car frame.
function toCar(pose, x, y) {
  const c = Math.cos(pose.th);
  const n = Math.sin(pose.th);
  const rx = x - pose.x;
  const ry = y - pose.y;
  return { x: rx * c + ry * n, y: ry * c - rx * n };
}

// The gap along the car's axis from the bumper to the nearest part of any of
// the world segments inside the sensor's near field; Infinity when none is.
// Exact: each segment is cut to the field's box by solving for where it
// crosses each of its four sides.
function nearGap(car, pose, id, segs) {
  const f = nearField(car, id);
  let best = Infinity;
  for (const [ax, ay, bx, by] of segs) {
    const a = toCar(pose, ax, ay);
    const b = toCar(pose, bx, by);
    let t0 = 0;
    let t1 = 1;
    let empty = false;
    for (const [u, v, min, max] of [
      [a.x, b.x, f.x0, f.x1],
      [a.y, b.y, f.lo, f.hi],
    ]) {
      if (u === v) {
        if (u < min || u > max) empty = true;
        continue;
      }
      const ta = (min - u) / (v - u);
      const tb = (max - u) / (v - u);
      t0 = Math.max(t0, Math.min(ta, tb));
      t1 = Math.min(t1, Math.max(ta, tb));
    }
    if (empty || t0 > t1) continue;
    const x0 = a.x + t0 * (b.x - a.x);
    const x1 = a.x + t1 * (b.x - a.x);
    best = Math.min(best, Math.max(0, f.ahead ? Math.min(x0, x1) - f.face : f.face - Math.max(x0, x1)));
  }
  return best;
}

// Brute force: the least measure(qx, qy) over many points sampled along every
// segment, only where it passes within radius of the point p. Returns it and
// the sample spacing near it.
function sampleNearest(segs, p, radius, measure) {
  let best = Infinity;
  let spacing = 0;
  for (const [ax, ay, bx, by] of segs) {
    const dx = bx - ax;
    const dy = by - ay;
    const fx = ax - p.x;
    const fy = ay - p.y;
    const a = dx * dx + dy * dy;
    const b = 2 * (fx * dx + fy * dy);
    const c = fx * fx + fy * fy - radius * radius;
    const disc = b * b - 4 * a * c;
    if (a === 0 || disc < 0) continue;
    const t0 = Math.max(0, (-b - Math.sqrt(disc)) / (2 * a));
    const t1 = Math.min(1, (-b + Math.sqrt(disc)) / (2 * a));
    if (t0 > t1) continue;
    const N = 600;
    const step = ((t1 - t0) * Math.sqrt(a)) / N;
    for (let i = 0; i <= N; i++) {
      const t = t0 + ((t1 - t0) * i) / N;
      const m = measure(ax + t * dx, ay + t * dy);
      if (m < best) {
        best = m;
        spacing = step;
      }
    }
  }
  return { dist: best, spacing };
}

// The nearest sampled point inside the cone.
function bruteSensor(segs, sp) {
  return sampleNearest(segs, sp, sp.range, (qx, qy) => {
    const d = Math.hypot(qx - sp.x, qy - sp.y);
    if (d > sp.range) return Infinity;
    return Math.abs(S.angleDiff(Math.atan2(qy - sp.y, qx - sp.x), sp.dir)) <= sp.half ? d : Infinity;
  });
}

// The least sampled gap inside the near field. Along a segment the gap
// changes no faster than the distance walked, so the spacing bounds its error.
function bruteNear(segs, car, pose, id) {
  const f = nearField(car, id);
  const s = layoutById(car, id);
  const sp = sensorWorld(car, pose, id);
  const radius = Math.hypot(s.range, Math.max(Math.abs(f.lo - s.y), Math.abs(f.hi - s.y))) + 1e-6;
  return sampleNearest(segs, sp, radius, (qx, qy) => {
    const q = toCar(pose, qx, qy);
    if (q.x < f.x0 || q.x > f.x1 || q.y < f.lo || q.y > f.hi) return Infinity;
    return f.ahead ? q.x - f.face : f.face - q.x;
  });
}

function randomWorld(r) {
  const width = uni(r, 3, 14);
  const depth = uni(r, 3, 12);
  const doorWidth = uni(r, 1.5, width);
  const doorOffset = (uni(r, -1, 1) * (width - doorWidth)) / 2;
  const obstacles = [];
  const n = Math.floor(r() * 9);
  for (let i = 0; i < n; i++) {
    obstacles.push({
      kind: pick(r, ['pillar', 'car', 'box']),
      x: uni(r, -width / 2, width / 2),
      y: uni(r, 0, depth),
      w: uni(r, 0.1, 2),
      h: uni(r, 0.1, 3),
      rot: uni(r, -180, 180),
    });
  }
  const car = S.normalizeCar(pick(r, CAR_PRESETS));
  return { car, world: S.buildWorld({ width, depth, doorWidth, doorOffset, obstacles }, car) };
}

// --------------------------------------------------------------- layout

test('sensorLayout: eight sensors in a fixed order, on the bumpers, mirror-symmetric, for every car preset', () => {
  for (const preset of CAR_PRESETS) {
    const car = S.normalizeCar(preset);
    const L = sensorLayout(car);
    const label = preset.id;
    assert.deepEqual(
      L.map((s) => s.id),
      IDS,
      label
    );
    const w = car.width;
    for (const s of L) {
      const isFront = s.id[0] === 'F';
      const corner = s.id.length === 2;
      assert.equal(s.group, isFront ? 'front' : 'rear', `${label} ${s.id} group`);
      // on the bumper face
      near(s.x, isFront ? front(car) : -car.rearOverhang, EPS, `${label} ${s.id} x`);
      // centre sensors at about 0.17 of the width, corners at about 0.42; left is +y
      const share = Math.abs(s.y) / w;
      if (corner) assert.ok(share > 0.38 && share < 0.46, `${label} ${s.id} corner offset ${share}`);
      else assert.ok(share > 0.14 && share < 0.2, `${label} ${s.id} centre offset ${share}`);
      const left = s.id.endsWith('L');
      assert.equal(s.y > 0, left, `${label} ${s.id} side`);
      // aim: straight out at the centre, 40-50 degrees outwards at the corners
      const axis = isFront ? 0 : Math.PI;
      const turn = S.angleDiff(s.dir, axis);
      if (corner) {
        assert.ok(Math.abs(turn) >= 40 * DEG - EPS && Math.abs(turn) <= 50 * DEG + EPS, `${label} ${s.id} corner turn ${turn / DEG}`);
        // outwards: towards the sensor's own side
        const lateral = Math.sin(s.dir);
        assert.equal(lateral > 0, left, `${label} ${s.id} turns outwards`);
        assert.ok(s.half >= 22 * DEG && s.half <= 28 * DEG, `${label} ${s.id} half-angle`);
      } else {
        near(turn, 0, EPS, `${label} ${s.id} straight out`);
        assert.ok(s.half >= 30 * DEG && s.half <= 35 * DEG, `${label} ${s.id} half-angle`);
      }
      // every cone looks out of the bumper, never along or into the body
      assert.ok(Math.abs(turn) + s.half < 90 * DEG, `${label} ${s.id} cone faces out`);
      const range = isFront ? (corner ? 0.6 : 1.0) : corner ? 0.6 : 1.5;
      assert.equal(s.range, range, `${label} ${s.id} range`);
      // stereo: left sensors on the left, corners further out than centres
      assert.ok(s.pan >= -1 && s.pan <= 1, `${label} ${s.id} pan range`);
      assert.equal(s.pan < 0, left, `${label} ${s.id} pan side`);
      if (corner) assert.equal(Math.abs(s.pan), 1, `${label} ${s.id} corner pan`);
      else assert.ok(Math.abs(s.pan) > 0.2 && Math.abs(s.pan) < 0.8, `${label} ${s.id} centre pan`);
    }
    // left to right within each bumper
    assert.ok(L[0].y > L[1].y && L[1].y > L[2].y && L[2].y > L[3].y, `${label} front order`);
    assert.ok(L[4].y > L[5].y && L[5].y > L[6].y && L[6].y > L[7].y, `${label} rear order`);
    for (const [l, r] of Object.entries(MIRROR)) {
      const a = L.find((s) => s.id === l);
      const b = L.find((s) => s.id === r);
      near(a.x, b.x, EPS, `${label} ${l}/${r} x`);
      near(a.y, -b.y, EPS, `${label} ${l}/${r} y`);
      near(S.angleDiff(a.dir, -b.dir), 0, EPS, `${label} ${l}/${r} dir`);
      assert.equal(a.half, b.half, `${label} ${l}/${r} half`);
      assert.equal(a.range, b.range, `${label} ${l}/${r} range`);
      near(a.pan, -b.pan, EPS, `${label} ${l}/${r} pan`);
    }
  }
});

test('sensorLayout takes a car spec as well as a normalised car', () => {
  for (const preset of CAR_PRESETS) assert.deepEqual(sensorLayout(preset), sensorLayout(S.normalizeCar(preset)), preset.id);
  assert.equal(sensorLayout({}).length, 8);
});

// ------------------------------------------------------ hand-made scenes

test('a wall straight ahead reads its distance at the centre sensors, and at the corners through their near field', () => {
  const car = compact();
  const pose = { x: 0.4, y: -1, th: Math.PI / 2 }; // facing +y
  const bumper = pose.y + front(car);
  for (const d of [0.05, 0.2, TONE_DIST, 0.5, 0.58, 0.75, 0.9, 0.999]) {
    const world = makeWorld([[-10, bumper + d, 10, bumper + d]]);
    const r = readSensors(world, car, pose);
    near(byId(r, 'FCL').dist, d, EPS, `FCL at ${d}`);
    near(byId(r, 'FCR').dist, d, EPS, `FCR at ${d}`);
    // the cone alone would first meet the wall along its edge, further off
    for (const id of ['FL', 'FR']) near(byId(r, id).dist, d <= 0.6 ? d : Infinity, EPS, `${id} at ${d}`);
    for (const id of ['RL', 'RCL', 'RCR', 'RR']) near(byId(r, id).dist, Infinity, 0, `${id} sees nothing ahead`);
    // the centre sensors' nearest point is straight ahead of them
    for (const id of ['FCL', 'FCR']) {
      const sp = sensorWorld(car, pose, id);
      near(byId(r, id).hit.x, sp.x, EPS, `${id} hit x`);
      near(byId(r, id).hit.y, bumper + d, EPS, `${id} hit y`);
    }
    near(r.front.dist, d, EPS, `front nearest at ${d}`);
    assert.ok(['FL', 'FCL', 'FCR', 'FR'].includes(r.front.id), r.front.id);
    assert.deepEqual(r.rear, { dist: Infinity, id: null });
  }
  // concrete numbers for one case: the compact car's corner sensors look 40
  // degrees out with a 25 degree half-angle, so through the cone alone the
  // wall is 0.5 / cos 15 away, past the range of 0.6 m for a wall 0.58 m ahead
  near(0.58 / Math.cos(15 * DEG), 0.6004601846, 1e-9, 'hand-computed');
  const r = readSensors(makeWorld([[-10, bumper + 0.58, 10, bumper + 0.58]]), car, pose);
  near(byId(r, 'FL').dist, 0.58, 1e-9, 'FL reads the gap, not the cone edge');
});

test('a wall straight behind reads at the rear sensors only, up to their range', () => {
  const car = compact();
  const pose = { x: -0.3, y: 2, th: Math.PI / 2 };
  const bumper = pose.y - car.rearOverhang;
  for (const d of [0.01, 0.25, 0.4, 0.59, 0.61, 1.2, 1.4999]) {
    const r = readSensors(makeWorld([[-10, bumper - d, 10, bumper - d, 'end']]), car, pose);
    near(byId(r, 'RCL').dist, d, EPS, `RCL at ${d}`);
    near(byId(r, 'RCR').dist, d, EPS, `RCR at ${d}`);
    near(byId(r, 'RL').dist, d <= 0.6 ? d : Infinity, EPS, `RL at ${d}`);
    near(byId(r, 'RR').dist, d <= 0.6 ? d : Infinity, EPS, `RR at ${d}`);
    for (const id of ['FL', 'FCL', 'FCR', 'FR']) assert.equal(byId(r, id).dist, Infinity, `${id} at ${d}`);
    near(r.rear.dist, d, EPS, `rear nearest at ${d}`);
  }
});

test('out of range reads Infinity, just in range reads the distance', () => {
  const car = compact();
  const pose = { x: 0, y: 0, th: 0 }; // facing +x
  const xf = front(car);
  const xr = -car.rearOverhang;
  const at = (walls) => readSensors(makeWorld(walls), car, pose);
  near(byId(at([[xf + 1.0 - 1e-6, -5, xf + 1.0 - 1e-6, 5]]), 'FCL').dist, 1.0 - 1e-6, 1e-12, 'front centre just in');
  assert.equal(byId(at([[xf + 1.0 + 1e-6, -5, xf + 1.0 + 1e-6, 5]]), 'FCL').dist, Infinity, 'front centre just out');
  near(byId(at([[xr - 1.5 + 1e-6, -5, xr - 1.5 + 1e-6, 5]]), 'RCR').dist, 1.5 - 1e-6, 1e-12, 'rear centre just in');
  assert.equal(byId(at([[xr - 1.5 - 1e-6, -5, xr - 1.5 - 1e-6, 5]]), 'RCR').dist, Infinity, 'rear centre just out');
  const empty = readSensors(makeWorld(), car, pose);
  for (const s of empty.sensors) {
    assert.equal(s.dist, Infinity, s.id);
    assert.equal(s.hit, null, s.id);
  }
  assert.deepEqual(empty.front, { dist: Infinity, id: null });
  assert.deepEqual(empty.rear, { dist: Infinity, id: null });
});

test('a pillar off to one side: seen inside a corner cone, not just outside it', () => {
  const car = compact();
  for (const th of [Math.PI / 2, 37 * DEG, -2.5]) {
    const pose = { x: 1.1, y: -0.6, th };
    for (const id of ['FL', 'FR', 'RL', 'RR']) {
      const sp = sensorWorld(car, pose, id);
      // the cone's outer edge (away from the car) and its inner one
      const outer = sp.dir + Math.sign(S.angleDiff(sp.dir, pose.th + (id[0] === 'F' ? 0 : Math.PI))) * sp.half;
      const inner = 2 * sp.dir - outer;
      const label = `${id} at heading ${(th / DEG).toFixed(0)}`;
      // wholly inside, 1-3 degrees in from the outer edge, out of the near field
      {
        const [a1, a2] = outer > sp.dir ? [outer - 3 * DEG, outer - 1 * DEG] : [outer + 1 * DEG, outer + 3 * DEG];
        const world = makeWorld([], [wedgeQuad(sp, a1, a2, 0.4, 0.55)]);
        assert.equal(nearGap(car, pose, id, segmentsOf(world)), Infinity, `${label} the case is out of the near field`);
        const r = readSensors(world, car, pose);
        near(byId(r, id).dist, 0.4 * Math.cos((a2 - a1) / 2), 1e-9, `${label} inside`);
        const hit = byId(r, id).hit;
        near(Math.hypot(hit.x - sp.x, hit.y - sp.y), byId(r, id).dist, 1e-9, `${label} hit distance`);
      }
      // wholly inside, 1-3 degrees in from the inner edge: the cone sees it,
      // unless the near field, straight ahead of the bumper, has it nearer
      {
        const [a1, a2] = inner > sp.dir ? [inner - 3 * DEG, inner - 1 * DEG] : [inner + 1 * DEG, inner + 3 * DEG];
        const world = makeWorld([], [wedgeQuad(sp, a1, a2, 0.4, 0.55)]);
        const gap = nearGap(car, pose, id, segmentsOf(world));
        assert.ok(gap < 0.4, `${label} the case reaches into the near field (${gap})`);
        near(byId(readSensors(world, car, pose), id).dist, Math.min(gap, 0.4 * Math.cos((a2 - a1) / 2)), 1e-9, `${label} inside, inner edge`);
      }
      // wholly outside, half a degree beyond the outer edge: unseen
      {
        const [a1, a2] = outer > sp.dir ? [outer + 0.5 * DEG, outer + 6 * DEG] : [outer - 6 * DEG, outer - 0.5 * DEG];
        const r = readSensors(makeWorld([], [wedgeQuad(sp, a1, a2, 0.3, 0.5)]), car, pose);
        assert.equal(byId(r, id).dist, Infinity, `${label} outside`);
      }
      // half a degree beyond the inner edge, the cone misses it; it is in
      // front of the bumper, though, and the near field has it
      {
        const [a1, a2] = inner > sp.dir ? [inner + 0.5 * DEG, inner + 6 * DEG] : [inner - 6 * DEG, inner - 0.5 * DEG];
        const world = makeWorld([], [wedgeQuad(sp, a1, a2, 0.3, 0.5)]);
        const gap = nearGap(car, pose, id, segmentsOf(world));
        assert.ok(gap < 0.3, `${label} the case is in the near field (${gap})`);
        near(byId(readSensors(world, car, pose), id).dist, gap, 1e-9, `${label} beyond the inner edge`);
      }
      // inside the cone but beyond the range
      const r = readSensors(makeWorld([], [wedgeQuad(sp, sp.dir - 5 * DEG, sp.dir + 5 * DEG, 0.61, 0.8)]), car, pose);
      assert.equal(byId(r, id).dist, Infinity, `${label} beyond range`);
    }
  }
});

test('a square pillar off the front-left corner: its near corner, or the cone edge when the corner is outside', () => {
  const car = compact();
  const pose = { x: 0, y: 0, th: 0 }; // car frame = world frame
  const fl = layoutById(car, 'FL');
  const outer = fl.dir + fl.half; // 65 degrees
  // near corner V at 50 degrees, 0.45 m away; the pillar extends forward and
  // left of V, so V is its nearest point
  {
    const vx = fl.x + 0.45 * Math.cos(50 * DEG);
    const vy = fl.y + 0.45 * Math.sin(50 * DEG);
    const r = readSensors(makeWorld([], [{ kind: 'pillar', x: vx + 0.2, y: vy + 0.2, w: 0.4, h: 0.4, rot: 0 }]), car, pose);
    near(byId(r, 'FL').dist, 0.45, 1e-9, 'corner inside');
    near(byId(r, 'FL').hit.x, vx, 1e-9, 'hit x');
    near(byId(r, 'FL').hit.y, vy, 1e-9, 'hit y');
    for (const id of ['FCL', 'FCR', 'FR']) assert.equal(byId(r, id).dist, Infinity, id);
  }
  // near corner at 67 degrees, outside the cone; the pillar's near side runs
  // forward into the cone, which first meets it on its 65 degree edge
  {
    const vx = fl.x + 0.45 * Math.cos(67 * DEG);
    const vy = fl.y + 0.45 * Math.sin(67 * DEG);
    const r = readSensors(makeWorld([], [{ kind: 'pillar', x: vx + 0.2, y: vy + 0.2, w: 0.4, h: 0.4, rot: 0 }]), car, pose);
    const want = (vy - fl.y) / Math.sin(outer);
    near(want, 0.4570491, 1e-6, 'hand-computed: 0.45 sin 67 / sin 65');
    near(byId(r, 'FL').dist, want, 1e-9, 'side edge through the cone');
    near(byId(r, 'FL').hit.y, vy, 1e-9, 'on the near side');
  }
  // the same corner, but the pillar extends left and back from it: wholly outside
  {
    const vx = fl.x + 0.45 * Math.cos(66 * DEG);
    const vy = fl.y + 0.45 * Math.sin(66 * DEG);
    const r = readSensors(makeWorld([], [{ kind: 'pillar', x: vx - 0.2, y: vy + 0.2, w: 0.4, h: 0.4, rot: 0 }]), car, pose);
    for (const s of r.sensors) assert.equal(s.dist, Infinity, s.id);
  }
});

test('the lane end while reversing from the start pose of the opening garage', () => {
  const car = compact();
  const world = S.buildWorld(S.START_GARAGE, car);
  const start = world.start;
  const endY = -world.laneLen;
  const rl = layoutById(car, 'RL');
  // At the start the lane end is LANE_TAIL behind the bumper, at the very
  // edge of the rear centre sensors' range; the kerbs are just out of reach
  // of the corner sensors (hand-computed: (1.3 - 0.42 * 1.79) / sin 65 > 0.6).
  {
    const r = readSensors(world, car, start);
    const kerb = (world.door.width / 2 - 0.42 * car.width) / Math.sin(Math.abs(S.angleDiff(rl.dir, Math.PI)) + rl.half);
    near(kerb, 0.604872, 1e-6, 'kerb distance along the corner cone edge');
    for (const id of ['RL', 'RR', 'FL', 'FR', 'FCL', 'FCR']) assert.equal(byId(r, id).dist, Infinity, `${id} at the start`);
    for (const id of ['RCL', 'RCR']) {
      const d = byId(r, id).dist;
      assert.ok(d === Infinity || Math.abs(d - S.LANE_TAIL) < 1e-9, `${id} at the start: ${d}`);
    }
  }
  // reversing straight: the centre sensors read the gap to the end exactly
  let prev = Infinity;
  for (const s of [0.1, 0.25, 0.5, 0.9, 1.2, 1.3, 1.45, 1.495]) {
    const pose = S.stepPose(start, 0, -s, car.wheelbase);
    const r = readSensors(world, car, pose);
    const gap = S.LANE_TAIL - s;
    for (const id of ['RCL', 'RCR']) {
      near(byId(r, id).dist, gap, 1e-9, `${id} after ${s} m`);
      near(byId(r, id).hit.y, endY, 1e-9, `${id} sees the end line`);
    }
    // the corners, through their near field, once the end is within their range
    for (const id of ['RL', 'RR']) near(byId(r, id).dist, gap <= 0.6 + 1e-9 ? gap : Infinity, 1e-9, `${id} after ${s} m`);
    near(r.rear.dist, gap, 1e-9, `rear nearest after ${s} m`);
    assert.ok(['RL', 'RCL', 'RCR', 'RR'].includes(r.rear.id), r.rear.id);
    assert.ok(r.rear.dist < prev, 'falls as the car reverses');
    prev = r.rear.dist;
    assert.deepEqual(r.front, { dist: Infinity, id: null }, `nothing ahead after ${s} m`);
  }
  // reverse with the kernel until the car stops at the end: the bumper rests
  // on it, so every rear sensor reads 0, and the readings fell all the way
  const state = S.createState(world);
  let last = Infinity;
  for (let i = 0; i < 2000; i++) {
    S.stepSim(state, world, car, { throttle: -1, steer: 0 }, 1 / 120);
    const r = readSensors(world, car, state);
    assert.ok(r.rear.dist <= last + 1e-12, `rear reading never rises (${r.rear.dist} after ${last})`);
    last = r.rear.dist;
  }
  const r = readSensors(world, car, state);
  assert.equal(state.v, 0, 'stopped');
  for (const id of ['RL', 'RCL', 'RCR', 'RR']) {
    assert.equal(byId(r, id).dist, 0, `${id} touching`);
    near(byId(r, id).hit.y, endY, 1e-6, `${id} contact on the end line`);
  }
  assert.equal(r.rear.dist, 0);
  assert.equal(beepPattern(r.rear.dist, 1.5).mode, 'tone');
});

test('a car at a 37 degree heading: a rotated obstacle face-on, and a level wall seen along the cone edges', () => {
  const car = compact();
  const th = 37 * DEG;
  const pose = { x: 1.3, y: -0.7, th };
  const u = unit(th);
  const xf = front(car);
  const nose = { x: pose.x + xf * u.x, y: pose.y + xf * u.y };
  // a long block across the car's path, its face square to the heading, 0.45 m
  // ahead: the centre sensors see it straight ahead, the corners in their near field
  {
    const d = 0.45;
    const block = { kind: 'box', x: nose.x + (d + 0.15) * u.x, y: nose.y + (d + 0.15) * u.y, w: 3, h: 0.3, rot: 37 + 90 };
    const r = readSensors(makeWorld([], [block]), car, pose);
    for (const id of ['FL', 'FCL', 'FCR', 'FR']) near(byId(r, id).dist, d, 1e-9, id);
    for (const id of ['RL', 'RCL', 'RCR', 'RR']) assert.equal(byId(r, id).dist, Infinity, id);
  }
  // A level wall (world y = c) ahead and to the left. Square to it is 90
  // degrees; FCL looks 37 +- 32 degrees, so it first sees the wall along its
  // 69 degree edge. FL looks 37 + 15..65 = 52..102 degrees: square on. FR
  // looks -28..22 degrees: along its 22 degree edge. Seen at a slant from
  // the bumper, the wall is further off along the car's axis than through
  // the cones, so here the near fields do not decide.
  {
    const fcl = sensorWorld(car, pose, 'FCL');
    const flw = sensorWorld(car, pose, 'FL');
    const frw = sensorWorld(car, pose, 'FR');
    const fcr = sensorWorld(car, pose, 'FCR');
    const c = fcl.y + 0.7;
    const world = makeWorld([[-20, c, 20, c]]);
    const segs = segmentsOf(world);
    const r = readSensors(world, car, pose);
    const fclWant = 0.7 / Math.sin(69 * DEG);
    near(fclWant, 0.7498015, 1e-6, 'hand-computed');
    assert.ok(nearGap(car, pose, 'FCL', segs) > fclWant, 'the cone sees FCL nearer than its near field');
    near(byId(r, 'FCL').dist, fclWant, 1e-9, 'FCL along its 69 degree edge');
    const fclHit = byId(r, 'FCL').hit;
    near(S.angleDiff(Math.atan2(fclHit.y - fcl.y, fclHit.x - fcl.x), 69 * DEG), 0, 1e-9, 'FCL hit on the edge');
    const fcrWant = (c - fcr.y) / Math.sin(69 * DEG);
    near(byId(r, 'FCR').dist, Math.min(fcrWant <= 1 ? fcrWant : Infinity, nearGap(car, pose, 'FCR', segs)), 1e-9, 'FCR');
    const flWant = c - flw.y;
    assert.ok(flWant < 0.6, 'the case is in range');
    assert.ok(nearGap(car, pose, 'FL', segs) > flWant, 'the cone sees FL nearer than its near field');
    near(byId(r, 'FL').dist, flWant, 1e-9, 'FL square on');
    const frWant = (c - frw.y) / Math.sin(22 * DEG);
    near(byId(r, 'FR').dist, Math.min(frWant <= 0.6 ? frWant : Infinity, nearGap(car, pose, 'FR', segs)), 1e-9, 'FR');
  }
});

test('a body touching a wall reads 0; a hair away reads the gap', () => {
  const car = compact();
  for (const th of [Math.PI / 2, 37 * DEG]) {
    const pose = { x: 0.2, y: 0.3, th };
    const u = unit(th);
    const n = unit(th + Math.PI / 2);
    const xf = front(car);
    // a long wall square to the heading at signed distance d from the front bumper
    const wallAt = (d) => {
      const cx = pose.x + (xf + d) * u.x;
      const cy = pose.y + (xf + d) * u.y;
      return makeWorld([[cx - 5 * n.x, cy - 5 * n.y, cx + 5 * n.x, cy + 5 * n.y]]);
    };
    for (const d of [0, 1e-12, -1e-12, 0.0005, -0.0005, -0.002, -0.05]) {
      const r = readSensors(wallAt(d), car, pose);
      for (const id of ['FL', 'FCL', 'FCR', 'FR']) assert.equal(byId(r, id).dist, 0, `${id} with the wall at ${d}`);
      // the contact is on the sensor's own stretch of bumper
      const sp = sensorWorld(car, pose, 'FCL');
      const hit = byId(r, 'FCL').hit;
      assert.ok(Math.hypot(hit.x - sp.x, hit.y - sp.y) < 0.06, 'contact next to the sensor');
      assert.deepEqual(r.front, { dist: 0, id: 'FL' });
    }
    const gap = 0.002;
    const r = readSensors(wallAt(gap), car, pose);
    for (const id of ['FL', 'FCL', 'FCR', 'FR']) near(byId(r, id).dist, gap, 1e-12, `${id} a hair away`);
  }
  // an obstacle dropped onto the bumper, or right over a sensor
  const pose = { x: 0, y: 0, th: 0 };
  const fcl = layoutById(car, 'FCL');
  const over = readSensors(makeWorld([], [{ kind: 'box', x: fcl.x, y: fcl.y, w: 0.3, h: 0.1, rot: 0 }]), car, pose);
  assert.equal(byId(over, 'FCL').dist, 0, 'box across the bumper');
  const across = readSensors(makeWorld([], [{ kind: 'box', x: fcl.x, y: fcl.y, w: 3, h: 0.5, rot: 0 }]), car, pose);
  assert.equal(byId(across, 'FCL').dist, 0, 'long box through the bumper');
  // the whole nose inside a box: no edge crosses the bumper, yet it touches
  const buried = readSensors(makeWorld([], [{ kind: 'box', x: fcl.x, y: 0, w: 1, h: 4, rot: 0 }]), car, pose);
  for (const id of ['FL', 'FCL', 'FCR', 'FR']) {
    assert.equal(byId(buried, id).dist, 0, `${id} inside a box`);
    const s = layoutById(car, id);
    assert.deepEqual(byId(buried, id).hit, { x: s.x, y: s.y }, `${id} contact at the sensor`);
  }
  // a wall along the car's side, clear of it, is no contact: the corner
  // sensor sees it through its cone
  const side = car.width / 2 + 0.01;
  const along = readSensors(makeWorld([[-3, side, 6, side]]), car, pose);
  const flw = layoutById(car, 'FL');
  near(byId(along, 'FL').dist, (side - flw.y) / Math.sin(flw.dir + flw.half), 1e-12, 'side wall seen along the outer cone edge');
});

test('every kind of surface counts: garage wall, lane kerb, lane end and obstacle edges', () => {
  const car = compact();
  const pose = { x: 0, y: 0, th: Math.PI / 2 };
  const ahead = pose.y + front(car) + 0.4;
  for (const kind of ['wall', 'lane', 'end']) {
    const r = readSensors(makeWorld([[-3, ahead, 3, ahead, kind]]), car, pose);
    near(r.front.dist, 0.4, 1e-12, kind);
  }
  const r = readSensors(makeWorld([], [{ kind: 'car', x: 0, y: ahead + 2.2, w: 1.8, h: 4.4, rot: 0 }]), car, pose);
  near(r.front.dist, 0.4, 1e-12, 'parked car');
});

test('a thin post anywhere across the car\'s path is heard all the way to the bumper', () => {
  // The cones alone leave wedges unwatched at the bumper face: on the centre
  // line, and between a centre and a corner sensor. A post 10 cm across in
  // one of them would fall silent in the last 30-40 cm.
  for (const preset of CAR_PRESETS) {
    const car = S.normalizeCar(preset);
    const pose = { x: 0, y: 0, th: 0 }; // car frame = world frame
    for (const end of ['front', 'rear']) {
      const face = end === 'front' ? front(car) : -car.rearOverhang;
      const out = end === 'front' ? 1 : -1;
      for (let k = 0; k <= 40; k++) {
        const across = (k / 40 - 0.5) * (car.width - 0.1); // the post's centre, across the car
        for (const gap of [0.59, 0.45, 0.31, 0.29, 0.2, 0.1, 0.02]) {
          const post = { kind: 'pillar', x: face + out * (gap + 0.05), y: across, w: 0.1, h: 0.1, rot: 0 };
          const r = readSensors(makeWorld([], [post]), car, pose);
          const label = `${preset.id} ${end} post ${across.toFixed(2)} m across, ${gap} m off`;
          near(r[end].dist, gap, 1e-9, label);
          if (gap <= TONE_DIST) assert.equal(beepPattern(r[end].dist, byId(r, r[end].id).range).mode, 'tone', label);
        }
      }
    }
  }
  // reversing straight onto a bollard in the middle of the lane: the reading
  // falls all the way, and the tone comes before the bumper meets it
  const car = compact();
  const world = S.buildWorld({ ...S.START_GARAGE, obstacles: [] }, car);
  const bumper = world.start.y - car.rearOverhang;
  world.obstacles.push({ kind: 'pillar', x: 0, y: bumper - 1.0, w: 0.1, h: 0.1, rot: 0, poly: S.obstaclePoly({ x: 0, y: bumper - 1.0, w: 0.1, h: 0.1, rot: 0 }) });
  const state = S.createState(world);
  let last = Infinity;
  let toneBeforeContact = false;
  for (let i = 0; i < 600 && !S.collides(world, car, state); i++) {
    const r = readSensors(world, car, state);
    assert.ok(r.rear.dist <= last + 1e-9, `the rear reading rose from ${last} to ${r.rear.dist}`);
    last = r.rear.dist;
    if (r.rear.dist > 0 && r.rear.dist <= TONE_DIST) toneBeforeContact = true;
    S.stepSim(state, world, car, { throttle: -0.3, steer: 0 }, 1 / 120);
  }
  assert.ok(last < 0.02, `the bollard read ${last} m off when the car stopped`);
  assert.ok(toneBeforeContact, 'no tone before the bumper met the bollard');
});

// ------------------------------------------------------ properties

test('readSensors matches a brute-force sampling of every cone and near field', () => {
  const r = mulberry32(17);
  let checked = 0;
  let seen = 0;
  for (let n = 0; n < 240; n++) {
    const { car, world } = randomWorld(r);
    const b = world.bounds;
    // a pose clear of everything, so the contact rule plays no part
    let pose = null;
    for (let k = 0; k < 50 && !pose; k++) {
      const p = { x: uni(r, b.minX - 1, b.maxX + 1), y: uni(r, b.minY, b.maxY), th: uni(r, -Math.PI, Math.PI) };
      if (S.clearance(world, car, p).dist > 0.01 && !S.collides(world, car, p)) pose = p;
    }
    if (!pose) continue;
    const reading = readSensors(world, car, pose);
    const segs = segmentsOf(world);
    for (const s of reading.sensors) {
      const sp = sensorWorld(car, pose, s.id);
      const cone = bruteSensor(segs, sp);
      const field = bruteNear(segs, car, pose, s.id);
      const brute = field.dist < cone.dist ? field : cone;
      const label = `case ${n} ${s.id}`;
      // never misses: nothing sampled inside the cone or the near field is nearer than the reading
      assert.ok(s.dist <= brute.dist + 1e-9, `${label}: read ${s.dist}, sampled ${brute.dist}`);
      if (brute.dist < Infinity) assert.ok(s.dist >= brute.dist - brute.spacing - 1e-9, `${label}: read ${s.dist} below sampled ${brute.dist}`);
      if (s.dist < Infinity) {
        // never reports what is outside the cone, the near field or the range,
        // and the hit is on a surface: in the cone at the distance read, or in
        // the near field at the gap read
        assert.ok(s.dist <= sp.range, `${label}: beyond range`);
        const off = Math.abs(S.angleDiff(Math.atan2(s.hit.y - sp.y, s.hit.x - sp.x), sp.dir));
        const inCone = off <= sp.half + 1e-9 && Math.abs(Math.hypot(s.hit.x - sp.x, s.hit.y - sp.y) - s.dist) <= 1e-9;
        const f = nearField(car, s.id);
        const q = toCar(pose, s.hit.x, s.hit.y);
        const inField =
          q.x >= f.x0 - 1e-9 && q.x <= f.x1 + 1e-9 && q.y >= f.lo - 1e-9 && q.y <= f.hi + 1e-9 && Math.abs((f.ahead ? q.x - f.face : f.face - q.x) - s.dist) <= 1e-9;
        assert.ok(inCone || inField, `${label}: hit ${off / DEG} degrees off the axis, at ${JSON.stringify(q)}, for a reading of ${s.dist}`);
        const onSurface = Math.min(...segs.map(([ax, ay, bx, by]) => pointSegDist(s.hit.x, s.hit.y, ax, ay, bx, by)));
        assert.ok(onSurface < 1e-9, `${label}: hit ${onSurface} off every surface`);
        seen++;
      } else assert.equal(s.hit, null, label);
      checked++;
    }
  }
  assert.ok(checked > 1000, `checked ${checked}`);
  assert.ok(seen > 100, `saw something ${seen} times`);
});

test('nearest per group: dist and id of the nearest, first in order on ties, null when none', () => {
  const r = mulberry32(5);
  let seen = 0;
  for (let n = 0; n < 300; n++) {
    const { car, world } = randomWorld(r);
    const b = world.bounds;
    const pose = { x: uni(r, b.minX, b.maxX), y: uni(r, b.minY, b.maxY), th: uni(r, -4, 4) };
    const reading = readSensors(world, car, pose);
    assert.deepEqual(
      reading.sensors.map((s) => s.id),
      IDS
    );
    for (const group of ['front', 'rear']) {
      const mine = reading.sensors.filter((s) => s.group === group);
      const min = Math.min(...mine.map((s) => s.dist));
      assert.equal(reading[group].dist, min, `${group} dist`);
      assert.equal(reading[group].id, min === Infinity ? null : mine.find((s) => s.dist === min).id, `${group} id`);
    }
    for (const s of reading.sensors) {
      assert.equal(s.hit === null, s.dist === Infinity, `${s.id} hit iff in range`);
      assert.ok(s.dist >= 0, `${s.id} non-negative`);
      const L = layoutById(car, s.id);
      assert.equal(s.range, L.range);
      assert.equal(s.pan, L.pan);
    }
    if (reading.front.id || reading.rear.id) seen++;
  }
  // a hand-made tie: one wall at the same distance ahead of both centre sensors
  const car = compact();
  const pose = { x: 0, y: 0, th: 0 };
  const x = front(car) + 0.7;
  const tie = readSensors(makeWorld([[x, -0.4, x, 0.4]]), car, pose);
  assert.equal(byId(tie, 'FCL').dist, byId(tie, 'FCR').dist);
  assert.equal(tie.front.id, 'FCL', 'first in order wins a tie');
  assert.ok(seen > 30, `something in range in ${seen} cases`);
});

test('readSensors uses the layout it is given', () => {
  const car = compact();
  const pose = { x: 0, y: 0, th: 0 };
  const x = front(car) + 0.5;
  const world = makeWorld([[x, -3, x, 3]]);
  const layout = sensorLayout(car).map((s) => ({ ...s, range: 0.4 }));
  assert.equal(readSensors(world, car, pose, layout).front.dist, Infinity, 'shorter range');
  near(readSensors(world, car, pose).front.dist, 0.5, 1e-12, 'default layout');
});

test('readSensors is cheap enough to run every frame', (t) => {
  const r = mulberry32(99);
  const car = S.normalizeCar(S.DEFAULT_CAR);
  const obstacles = [];
  for (let i = 0; i < S.MAX_OBSTACLES; i++)
    obstacles.push({ kind: 'box', x: uni(r, -5, 5), y: uni(r, 0.5, 7.5), w: uni(r, 0.2, 1), h: uni(r, 0.2, 1), rot: uni(r, 0, 90) });
  const world = S.buildWorld({ width: 12, depth: 8, doorWidth: 3, doorOffset: 0, obstacles }, car);
  assert.equal(world.obstacles.length, 24);
  const poses = [];
  for (let i = 0; i < 64; i++) poses.push({ x: uni(r, -4, 4), y: uni(r, -3, 6), th: uni(r, -3, 3) });
  const layout = sensorLayout(car);
  const N = 10000;
  let sink = 0;
  for (let i = 0; i < 2000; i++) sink += readSensors(world, car, poses[i & 63], layout).front.dist; // warm up
  let t0 = performance.now();
  for (let i = 0; i < N; i++) sink += readSensors(world, car, poses[i & 63], layout).front.dist;
  const withLayout = ((performance.now() - t0) * 1000) / N;
  t0 = performance.now();
  for (let i = 0; i < N; i++) sink += readSensors(world, car, poses[i & 63]).rear.dist;
  const withDefault = ((performance.now() - t0) * 1000) / N;
  t.diagnostic(`readSensors, 24 obstacles: ${withLayout.toFixed(1)} µs/call with a layout, ${withDefault.toFixed(1)} µs/call making its own`);
  assert.ok(!Number.isNaN(sink));
  assert.ok(withLayout < 200 && withDefault < 200, `${withLayout} / ${withDefault} µs per call`);
});

// ------------------------------------------------------- beep pattern

test('beepPattern: boundaries of off, beep and tone', () => {
  for (const range of [0.6, 1.0, 1.5]) {
    for (const d of [range, range + 1e-9, range + 1, Infinity, NaN]) {
      assert.deepEqual(beepPattern(d, range), { mode: 'off', interval: Infinity, zone: 0 }, `${d} of ${range}`);
    }
    const edge = beepPattern(range - 1e-9, range);
    assert.equal(edge.mode, 'beep');
    near(edge.interval, 0.75, 1e-6, `slowest at the edge of ${range}`);
    assert.equal(edge.zone, range > 0.6 ? 1 : 2);
    for (const d of [TONE_DIST, 0.2, 0, -0.1]) assert.deepEqual(beepPattern(d, range), { mode: 'tone', interval: 0, zone: 3 }, `${d} of ${range}`);
    const fast = beepPattern(TONE_DIST + 1e-9, range);
    assert.equal(fast.mode, 'beep');
    near(fast.interval, 0.12, 1e-6, `fastest just beyond the tone, range ${range}`);
    assert.equal(fast.zone, 2);
  }
  // linear in between
  near(beepPattern(0.9, 1.5).interval, 0.12 + 0.63 * 0.5, 1e-12, 'halfway');
  near(beepPattern(0.45, 0.6).interval, 0.12 + 0.63 * 0.5, 1e-12, 'halfway, corner');
  // zones
  assert.equal(beepPattern(0.59, 1.5).zone, 2);
  assert.equal(beepPattern(0.6, 1.5).zone, 1);
  assert.equal(beepPattern(1.2, 1.5).zone, 1);
  // no range, no sensor
  for (const range of [0, -1, NaN, undefined, Infinity]) assert.equal(beepPattern(0.5, range).mode, 'off', String(range));
});

test('beepPattern: the interval never shortens and the zone never rises as the distance grows', () => {
  for (const range of [0.6, 1.0, 1.5]) {
    let prev = beepPattern(-0.1, range);
    const order = ['tone', 'beep', 'off'];
    for (let d = -0.1; d <= 2.0001; d += 0.0005) {
      const p = beepPattern(d, range);
      assert.ok(p.interval >= prev.interval, `interval at ${d} of ${range}`);
      assert.ok(p.zone <= prev.zone, `zone at ${d} of ${range}`);
      assert.ok(order.indexOf(p.mode) >= order.indexOf(prev.mode), `mode at ${d} of ${range}`);
      prev = p;
    }
  }
});

test('activeGroup follows the gear', () => {
  assert.equal(activeGroup(1), 'front');
  assert.equal(activeGroup(0.3), 'front');
  assert.equal(activeGroup(-1), 'rear');
  assert.equal(activeGroup(-0.01), 'rear');
  for (const g of [0, -0, NaN, undefined, null]) assert.equal(activeGroup(g), null, String(g));
});

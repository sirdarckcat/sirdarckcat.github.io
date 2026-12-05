// Tests for the headset view's geometry: the chain from the head to the
// world, the mirrors as convex glass, the sky's directions, the box a mirror's
// picture is kept to, the guide lines and the steering wheel's frame; and for
// the cockpit: where the screens and the lamps are (vr-math.js), the shapes
// of the wheel, the seats, the hands and the housings (vr-mesh.js), and what
// the screens say and how large (vr-screen.js).
// Run: node --test parking/tests/vr-math.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../sim.js';
import * as F from '../fpv-math.js';
import * as V from '../vr-math.js';
import * as M from '../vr-mesh.js';
import * as SC from '../vr-screen.js';

const { DEG } = S;
const CARS = S.CAR_PRESETS.map((p) => ({ id: p.id, car: S.normalizeCar(p) }));
const COMPACT = CARS[1].car;
const SEATS = ['left', 'right'];

function near(actual, expected, tol, label) {
  if (!(Math.abs(actual - expected) <= tol)) assert.fail(`${label}: got ${actual}, want ${expected} (tolerance ${tol})`);
}
function nearAll(actual, expected, tol, label) {
  assert.equal(actual.length, expected.length, `${label}: length`);
  for (let i = 0; i < expected.length; i++) near(actual[i], expected[i], tol, `${label} [${i}]`);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// plain vectors, and matrices worked the slow way, to check the helpers against
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => scale(a, 1 / len(a));
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b)))));
// a matrix times (x, y, z, w), all four entries
const xf = (m, p) => {
  const [x, y, z, w = 1] = p;
  return [m[0] * x + m[4] * y + m[8] * z + m[12] * w, m[1] * x + m[5] * y + m[9] * z + m[13] * w, m[2] * x + m[6] * y + m[10] * z + m[14] * w, m[3] * x + m[7] * y + m[11] * z + m[15] * w];
};
const dehom = (h) => [h[0] / h[3], h[1] / h[3], h[2] / h[3]];
const slowMul = (a, b) => {
  const m = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) m[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return m;
};
const IDENT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
// an off-centre frustum from the tangents of its four half-angles
function frustum(tl, tr, tb, tt, n, f) {
  const l = -tl * n, r = tr * n, b = -tb * n, t = tt * n;
  const m = new Array(16).fill(0);
  m[0] = (2 * n) / (r - l);
  m[5] = (2 * n) / (t - b);
  m[8] = (r + l) / (r - l);
  m[9] = (t + b) / (t - b);
  m[10] = (f + n) / (n - f);
  m[11] = -1;
  m[14] = (2 * f * n) / (n - f);
  return m;
}
// a head's matrix (its frame -> world) from a forward direction, a rough up and a roll
function headMatrix(E, towards, roll = 0) {
  const fwd = unit(towards);
  let right = unit(cross(fwd, [0, 0, 1]));
  let up = cross(right, fwd);
  const c = Math.cos(roll), s = Math.sin(roll);
  [right, up] = [add(scale(right, c), scale(up, s)), add(scale(up, c), scale(right, -s))];
  return V.frameInto(new Float64Array(16), right, up, scale(fwd, -1), E);
}

// ------------------------------------------------------------- matrices

test('matrix helpers: products as F.mul, in place too; inverses; a turn and a move as F.modelMatrix', () => {
  const rnd = mulberry32(7);
  for (let n = 0; n < 50; n++) {
    const a = Array.from({ length: 16 }, () => rnd() * 4 - 2);
    const b = Array.from({ length: 16 }, () => rnd() * 4 - 2);
    const want = slowMul(a, b);
    nearAll(V.mulInto(new Float64Array(16), a, b), want, 1e-12, 'a . b');
    const a2 = Float64Array.from(a);
    nearAll(V.mulInto(a2, a2, b), want, 1e-12, 'a . b into a');
    const b2 = Float64Array.from(b);
    nearAll(V.mulInto(b2, a, b2), want, 1e-12, 'a . b into b');
    const inv = V.invertInto(new Float64Array(16), a);
    assert.ok(inv, 'a random matrix has an inverse');
    nearAll(slowMul(a, inv), IDENT, 1e-8, 'a . inverse(a)');
    const a3 = Float64Array.from(a);
    nearAll(V.invertInto(a3, a3), inv, 1e-12, 'inverted in place');
  }
  const kept = new Float64Array(16).fill(7);
  assert.equal(V.invertInto(kept, new Array(16).fill(1)), null, 'no inverse: null');
  assert.ok(kept.every((x) => x === 7), 'and the target is left alone');
  nearAll(V.modelInto(new Float64Array(16), 1.5, -2, 0.3, 0.7), F.modelMatrix(1.5, -2, 0.3, 0.7), 1e-6, 'modelInto');
  nearAll(V.translateInto(new Float64Array(16), 1, 2, 3), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1], 0, 'translateInto');
  nearAll(V.pointInto([0, 0, 0], V.modelInto(new Float64Array(16), 1, 2, 3, Math.PI / 2), 1, 0, 0), [1, 3, 3], 1e-12, 'pointInto');
  nearAll(V.copy(new Float64Array(16), IDENT), V.mat4(), 0, 'copy and mat4');
});

// ------------------------------------------------------------- the chain

test('the basis: the car\'s forward is the headset\'s -z, its left -x, its up +y', () => {
  nearAll(xf(V.CAR_TO_XR, [1, 0, 0, 0]).slice(0, 3), [0, 0, -1], 0, 'forward');
  nearAll(xf(V.CAR_TO_XR, [0, 1, 0, 0]).slice(0, 3), [-1, 0, 0], 0, 'left');
  nearAll(xf(V.CAR_TO_XR, [0, 0, 1, 0]).slice(0, 3), [0, 1, 0], 0, 'up');
  nearAll(slowMul(V.CAR_TO_XR, V.XR_TO_CAR), IDENT, 0, 'and back');
});

test('the chain: the spec\'s test vector', () => {
  const pose = { x: 1, y: 2, th: 30 * DEG };
  const e = F.eyeLocal(COMPACT, 'left');
  const h0 = [0.1, 1.2, -0.3];
  const psi0 = 20 * DEG;
  const M = V.xrFromWorld(new Float64Array(16), pose, h0, psi0, e);
  // a point 2 m ahead of the design eye
  const Mcar = F.modelMatrix(pose.x, pose.y, 0, pose.th);
  const ahead = dehom(xf(Mcar, [e.x + 2, e.y, e.z, 1]));
  nearAll(ahead, [3.8977, 4.1291, 1.1555], 5e-5, 'the world point');
  const inRef = dehom(xf(M, [3.8977, 4.1291, 1.1555, 1]));
  nearAll(inRef, [-0.584, 1.2, -2.1794], 1e-4, 'in the reference space');
  // the anchored head: at h0, turned psi0 to the left
  const head = V.seatAnchor(new Float64Array(16), h0, psi0);
  const fromHead = dehom(xf(V.invertInto(new Float64Array(16), head), [...dehom(xf(M, [...ahead, 1])), 1]));
  nearAll(fromHead, [0, 0, -2], 1e-6, 'from the anchored head');
  // there the chain is the flat view's own view matrix, without its pitch
  const view = slowMul(V.invertInto(new Float64Array(16), head), M);
  nearAll(view, F.viewMatrix(F.eyePose(COMPACT, pose, 'left'), pose.th, 0), 1e-6, 'the view matrix');
});

test('the chain: refToCar is what the renderer is handed, and gives each eye its place in the world', () => {
  const rnd = mulberry32(11);
  for (const { id, car } of CARS) {
    for (const seat of SEATS) {
      const pose = { x: rnd() * 6 - 3, y: rnd() * 6, th: rnd() * 7 - 3.5 };
      const h0 = [rnd() - 0.5, rnd() * 2, rnd() - 0.5];
      const psi0 = rnd() * 7 - 3.5;
      const e = F.eyeLocal(car, seat);
      const label = `${id}, ${seat} seat`;
      const refToCar = V.refToCar(new Float64Array(16), h0, psi0, e);
      nearAll(slowMul(refToCar, V.carToRef(new Float64Array(16), h0, psi0, e)), IDENT, 1e-9, `${label}: refToCar undoes carToRef`);
      const Mcar = V.modelInto(new Float64Array(16), pose.x, pose.y, 0, pose.th);
      nearAll(slowMul(V.xrFromWorld(new Float64Array(16), pose, h0, psi0, e), slowMul(Mcar, refToCar)), IDENT, 1e-9, `${label}: xrFromWorld undoes Mcar . refToCar`);
      // an eye 31.5 mm to the left of the anchored head: 31.5 mm to the car's left of the design eye
      const eyeToRef = slowMul(V.seatAnchor(new Float64Array(16), h0, psi0), V.translateInto(new Float64Array(16), -0.0315, 0, 0));
      const toWorld = V.eyeToWorld(new Float64Array(16), Mcar, refToCar, eyeToRef);
      nearAll([toWorld[12], toWorld[13], toWorld[14]], dehom(xf(Mcar, [e.x, e.y + 0.0315, e.z, 1])), 1e-9, `${label}: the left eye in the world`);
      // and it looks along the car: its -z is the car's forward
      nearAll(xf(toWorld, [0, 0, -1, 0]).slice(0, 3), [Math.cos(pose.th), Math.sin(pose.th), 0], 1e-9, `${label}: looking along the car`);
      nearAll(xf(toWorld, [0, 1, 0, 0]).slice(0, 3), [0, 0, 1], 1e-9, `${label}: the world stays level`);
    }
  }
});

// ------------------------------------------------------------- mirrors

test('the convex map is the mirror equation; flat at k = 0; its own inverse; turns winding round', () => {
  for (const f of [0.28, 0.5, 0.66]) {
    const C = V.convexInto(new Float64Array(16), 1 / f);
    for (const p of [[0.3, -0.2, 0.1], [1, 2, 5], [-4, 1, 40], [10, -3, 400], [0.05, 0.02, 0.001]]) {
      const so = p[2];
      const si = 1 / (-1 / f - 1 / so); // 1/so + 1/si = 1/(-f): behind the glass
      const m = -si / so;
      nearAll(dehom(xf(C, p)), [m * p[0], m * p[1], si], 1e-12, `f = ${f}, object at ${p}`);
      assert.ok(si < 0 && si > -f, 'the image lies behind the glass, short of the focus');
      assert.ok(m > 0 && m < 1, 'upright and smaller');
    }
    nearAll(slowMul(C, C), IDENT, 1e-12, 'twice is nothing');
    nearAll(dehom(xf(C, [0.1, -0.03, 0, 1])), [0.1, -0.03, 0], 0, 'the glass itself stays put');
  }
  nearAll(dehom(xf(V.convexInto(new Float64Array(16), 0), [1, 2, 5, 1])), [1, 2, -5], 0, 'k = 0: a plane mirror');
  // a triangle counter-clockwise seen from +z, far enough to stay in front of the eye's side: clockwise after
  const C = V.convexInto(new Float64Array(16), 2);
  const tri = [[0, 0, 1], [1, 0, 1], [0, 1, 1]].map((p) => dehom(xf(C, [...p, 1])));
  const before = cross(sub([1, 0, 1], [0, 0, 1]), sub([0, 1, 1], [0, 0, 1]))[2];
  const after = cross(sub(tri[1], tri[0]), sub(tri[2], tri[0]))[2];
  assert.ok(before > 0 && after > 0, 'seen from the same side the triangle keeps its turn');
  // but it now lies behind the glass and is looked at through it, from z > 0: from there the map is a flip in z
  assert.ok(tri.every((p) => p[2] < 0), 'behind the glass');
});

test('the whole mirror matrix: a plane glass is the reflection; points of the glass stay; the determinant is negative', () => {
  const G = [1.0, 4.1, 0.95];
  const n = unit([0.3, -0.8, 0.2]);
  const T = V.mirrorFrame(new Float64Array(16), G, n);
  const Ti = V.invertInto(new Float64Array(16), T);
  const { ex, ey } = V.mirrorAxes(n);
  near(dot(ex, n), 0, 1e-12, 'ex in the glass');
  near(ex[2], 0, 1e-12, 'ex level');
  nearAll(cross(ex, ey), n, 1e-12, 'ex, ey, n right-handed');
  assert.ok(ey[2] > 0, 'ey up the glass');
  const flat = V.mirrorMatrix(new Float64Array(16), T, Ti, 0);
  const rnd = mulberry32(3);
  for (let i = 0; i < 20; i++) {
    const p = [rnd() * 10 - 5, rnd() * 10 - 5, rnd() * 3];
    const want = sub(p, scale(n, 2 * dot(sub(p, G), n)));
    nearAll(dehom(xf(flat, [...p, 1])), want, 1e-9, 'a plane mirror reflects');
  }
  const M = V.mirrorMatrix(new Float64Array(16), T, Ti, 2.15);
  for (const [x, y] of [[0.1, 0.05], [-0.12, 0.07], [0, 0]]) {
    const q = add(add(G, scale(ex, x)), scale(ey, y));
    nearAll(dehom(xf(M, [...q, 1])), q, 1e-9, 'a point of the glass stays');
  }
  nearAll(slowMul(M, M), IDENT, 1e-9, 'twice is nothing');
  // the image of a far point in front lies behind the glass, within a focal length of it
  const far = add(G, add(scale(n, 30), scale(ex, 4)));
  const img = dehom(xf(M, [...far, 1]));
  const depth = dot(sub(img, G), n);
  assert.ok(depth < 0 && depth > -1 / 2.15, `image depth ${depth}`);
});

test('glass: where the spec puts it, facing the driver, for every preset and seat', () => {
  for (const { id, car } of CARS) {
    const sh = F.carShape(car);
    nearAll(V.glassCentre(car, 'rear'), [sh.headerX - 0.12, 0, sh.height - 0.17], 1e-12, `${id}: interior`);
    nearAll(V.glassCentre(car, 'left'), [sh.mirrorX, sh.halfW + 0.15, sh.mirrorZ], 1e-12, `${id}: left door`);
    nearAll(V.glassCentre(car, 'right'), [sh.mirrorX, -(sh.halfW + 0.15), sh.mirrorZ], 1e-12, `${id}: right door`);
    for (const seat of SEATS) {
      const e = F.eyeLocal(car, seat);
      const E = [e.x, e.y, e.z];
      const set = V.mirrorSetup(car, seat);
      for (const key of V.MIRROR_KEYS) {
        const m = set[key];
        const label = `${id}, ${seat} seat, ${key}`;
        assert.equal(m.id, { rear: 1, left: 2, right: 3 }[key], `${label}: id`);
        nearAll([m.w, m.h], key === 'rear' ? [0.25, 0.07] : [0.24, 0.15], 0, `${label}: size`);
        near(len(m.n), 1, 1e-12, `${label}: unit normal`);
        assert.ok(V.facesGlass(m.n, m.G, E), `${label}: the eye is on the reflecting side`);
        assert.ok(m.n[0] < 0, `${label}: the glass faces back`);
        nearAll(xf(m.T, [0, 0, 0, 1]).slice(0, 3), m.G, 1e-12, `${label}: the frame's origin`);
        nearAll(xf(m.T, [0, 0, 1, 0]).slice(0, 3), m.n, 1e-12, `${label}: the frame's z`);
        // inboard: towards the middle of the car along ex
        if (key !== 'rear') {
          const inner = add(m.G, scale(m.ex, m.inboard * 0.05));
          assert.ok(Math.abs(inner[1]) < Math.abs(m.G[1]), `${label}: inboard is towards the car`);
        } else assert.equal(m.inboard, 0, `${label}: no inboard side`);
      }
    }
  }
});

// The spec's focal lengths, per preset: interior, driver's door, far door.
const FOCAL = { city: [0.66, 0.53, 0.32], compact: [0.54, 0.53, 0.3], sedan: [0.5, 0.53, 0.3], suv: [0.43, 0.53, 0.28], van: [0.43, 0.53, 0.28], pickup: [0.41, 0.53, 0.28] };

test('curvature: the focal lengths of the presets, both seats; right-hand drive is the mirror image', () => {
  for (const { id, car } of CARS) {
    const L = V.mirrorSetup(car, 'left');
    const R = V.mirrorSetup(car, 'right');
    const [rear, driver, far] = FOCAL[id];
    near(1 / L.rear.k, rear, 0.006, `${id}: interior`);
    near(1 / L.left.k, driver, 0.006, `${id}: driver's door`);
    near(1 / L.right.k, far, 0.006, `${id}: far door`);
    assert.ok(1 / L.rear.k >= 0.405 && 1 / L.rear.k <= 0.665, `${id}: interior within 0.41 - 0.66 m`);
    assert.ok(1 / L.right.k >= 0.275 && 1 / L.right.k <= 0.325, `${id}: far door within 0.28 - 0.32 m`);
    near(R.right.k, L.left.k, 1e-12, `${id}: driver's door, either seat`);
    near(R.left.k, L.right.k, 1e-12, `${id}: far door, either seat`);
    near(R.rear.k, L.rear.k, 1e-12, `${id}: interior, either seat`);
    nearAll(R.right.n, [L.left.n[0], -L.left.n[1], L.left.n[2]], 1e-12, `${id}: the normals mirror`);
    nearAll(R.rear.n, [L.rear.n[0], -L.rear.n[1], L.rear.n[2]], 1e-12, `${id}: the interior normal mirrors`);
  }
});

// The eye's image in a mirror, and the ray it throws back through a point of the glass.
function thrown(m, E, q) {
  const T = m.T;
  const M = V.mirrorMatrix(new Float64Array(16), T, V.invertInto(new Float64Array(16), T), m.k);
  const image = dehom(xf(M, [...E, 1]));
  return unit(sub(q, image));
}

test('aim: from the design eye the centre of each glass shows the rig\'s direction, its width the rig\'s field', () => {
  for (const { id, car } of CARS) {
    for (const seat of SEATS) {
      const e = F.eyeLocal(car, seat);
      const E = [e.x, e.y, e.z];
      const rig = F.mirrorRig(car, { x: 0, y: 0, th: 0 }, seat);
      const set = V.mirrorSetup(car, seat);
      for (const key of V.MIRROR_KEYS) {
        const m = set[key];
        const label = `${id}, ${seat} seat, ${key}`;
        const c = F.cameraBasis(rig[key].yaw, rig[key].pitch).f;
        nearAll(m.c, c, 1e-12, `${label}: the rig's direction is kept`);
        // the law of reflection at the glass centre
        const i = unit(sub(m.G, E));
        nearAll(sub(i, scale(m.n, 2 * dot(i, m.n))), c, 1e-9, `${label}: reflected at the centre`);
        // and through the convex map
        near(angle(thrown(m, E, m.G), c) / DEG, 0, 1e-5, `${label}: the centre ray, degrees off`);
        const left = add(m.G, scale(m.ex, m.w / 2));
        const right = sub(m.G, scale(m.ex, m.w / 2));
        near(angle(thrown(m, E, left), thrown(m, E, right)), rig[key].hfov, 1e-9, `${label}: the field across the glass`);
        // what a plane glass of this size would show is far less
        const flat = { ...m, k: 0 };
        assert.ok(angle(thrown(flat, E, left), thrown(flat, E, right)) < rig[key].hfov * 0.75, `${label}: a plane mirror shows less`);
        assert.ok(m.k > 0, `${label}: convex`);
      }
    }
  }
});

test('mirrorCurve: never concave, and a plane mirror where the glass is wide enough already', () => {
  const E = [0, 0, 0.3];
  const G = [0, 0, 0];
  const n = [0, 0, 1];
  // 0.3 m away, half-width 0.3: a plane glass shows 90 degrees
  near(V.mirrorCurve(E, G, n, 0.3, 90 * DEG).k, 0, 1e-12, 'just wide enough');
  assert.equal(V.mirrorCurve(E, G, n, 0.3, 60 * DEG).k, 0, 'wider than needed: still plane');
  assert.ok(V.mirrorCurve(E, G, n, 0.3, 120 * DEG).k > 0, 'narrower: convex');
});

test('the dip: in reverse the door mirrors look 8 degrees further down, the interior mirror as before', () => {
  for (const { id, car } of CARS) {
    for (const seat of SEATS) {
      const e = F.eyeLocal(car, seat);
      const E = [e.x, e.y, e.z];
      const plain = V.mirrorSetup(car, seat);
      const dipped = V.mirrorSetup(car, seat, { reversing: true, dip: true });
      const off = V.mirrorSetup(car, seat, { reversing: true, dip: false });
      const rig = F.mirrorRig(car, { x: 0, y: 0, th: 0 }, seat, { reversing: true, dip: true });
      for (const key of ['left', 'right']) {
        const label = `${id}, ${seat} seat, ${key}`;
        const a = thrown(plain[key], E, plain[key].G);
        const b = thrown(dipped[key], E, dipped[key].G);
        near((Math.asin(a[2]) - Math.asin(b[2])) / DEG, 8, 1e-6, `${label}: dip of the centre ray`);
        near((Math.atan2(b[1], b[0]) - Math.atan2(a[1], a[0])) / DEG, 0, 1e-6, `${label}: no turn sideways`);
        near(angle(b, F.cameraBasis(rig[key].yaw, rig[key].pitch).f) / DEG, 0, 1e-5, `${label}: the dipped rig's direction`);
        const moved = angle(plain[key].n, dipped[key].n) / DEG;
        assert.ok(moved > 4 && moved < 6, `${label}: the glass tilts ${moved} degrees`);
        const left = add(dipped[key].G, scale(dipped[key].ex, 0.12));
        const right = sub(dipped[key].G, scale(dipped[key].ex, 0.12));
        near(angle(thrown(dipped[key], E, left), thrown(dipped[key], E, right)), rig[key].hfov, 1e-9, `${label}: the field is kept`);
        nearAll(dipped[key].G, plain[key].G, 0, `${label}: the glass stays where it is`);
        nearAll(off[key].n, plain[key].n, 0, `${label}: no dip when the option is off`);
        near(off[key].k, plain[key].k, 0, `${label}: nor a new curvature`);
      }
      nearAll(dipped.rear.n, plain.rear.n, 0, `${id}, ${seat} seat: the interior mirror does not dip`);
      near(dipped.rear.k, plain.rear.k, 0, `${id}, ${seat} seat: nor changes its curvature`);
    }
  }
});

// ------------------------------------------------------------- the sky

test('sky vectors: every pixel\'s direction on an off-centre frustum, against unprojecting it', () => {
  const E = [1.2, 3.4, 1.16];
  const head = headMatrix(E, [-0.4, 0.8, -0.2], 0.1);
  const view = V.invertInto(new Float64Array(16), head);
  const P = frustum(Math.tan(52 * DEG), Math.tan(42 * DEG), Math.tan(53 * DEG), Math.tan(44 * DEG), 0.05, 400);
  const iPV = V.invertInto(new Float64Array(16), slowMul(P, view));
  const sky = V.skyVectors(V.skySlot(), view, P);
  let worst = 0;
  for (let i = -5; i <= 5; i++) {
    for (let j = -5; j <= 5; j++) {
      const x = i / 5;
      const y = j / 5;
      const truth = sub(dehom(xf(iPV, [x, y, 1, 1])), dehom(xf(iPV, [x, y, -1, 1])));
      const got = [0, 1, 2].map((a) => sky.f[a] + x * sky.tan[0] * sky.r[a] + y * sky.tan[1] * sky.u[a]);
      worst = Math.max(worst, angle(truth, got) / DEG);
      assert.ok(dot(truth, got) > 0, 'the same way round');
    }
  }
  assert.ok(worst < 1e-5, `worst error ${worst} degrees`);
  // the flat view's way (forward, right and up with symmetric tangents) is the same thing on a centred frustum
  const cam = { x: 1, y: 2, z: 1.1 };
  const yaw = 0.7;
  const pitch = -0.12;
  const Pc = F.perspective(1.1, 1.6, 0.05, 400);
  const s2 = V.skyVectors(V.skySlot(), F.viewMatrix(cam, yaw, pitch), Pc);
  const basis = F.cameraBasis(yaw, pitch);
  nearAll(s2.f, basis.f, 1e-6, 'centred: forward');
  nearAll(s2.r, basis.r, 1e-6, 'centred: right');
  nearAll(s2.u, basis.u, 1e-6, 'centred: up');
  nearAll(s2.tan, [Math.tan(0.55) * 1.6, Math.tan(0.55)], 1e-6, 'centred: tangents');
});

test('sky vectors inside a convex mirror: the ray the glass throws back, for every pixel on the glass', () => {
  const E = [1.2, 3.4, 1.16];
  const head = headMatrix(E, [-0.4, 0.8, -0.2], -0.07);
  const view = V.invertInto(new Float64Array(16), head);
  const P = frustum(Math.tan(52 * DEG), Math.tan(42 * DEG), Math.tan(53 * DEG), Math.tan(44 * DEG), 0.05, 400);
  const sky = V.skyVectors(V.skySlot(), view, P);
  for (const k of [0, 1.5, 2.15, 3.5]) {
    const G = [1.0, 4.1, 0.95];
    const n = unit(sub(add(E, [0.3, 0.2, 0.1]), G));
    const T = V.mirrorFrame(new Float64Array(16), G, n);
    const Ti = V.invertInto(new Float64Array(16), T);
    const { ex, ey } = V.mirrorAxes(n);
    const Em = dehom(xf(Ti, [...E, 1]));
    const inMirror = V.skyInMirror(V.skySlot(), sky, ex, ey, n, Em[0], Em[1], Em[2], k);
    nearAll(inMirror.tan, [1, 1], 0, 'the tangents are folded into the vectors');
    const image = dehom(xf(V.mirrorMatrix(new Float64Array(16), T, Ti, k), [...E, 1]));
    let worst = 0;
    let count = 0;
    for (let i = -40; i <= 40; i++) {
      for (let j = -40; j <= 40; j++) {
        const x = i / 40;
        const y = j / 40;
        const d = [0, 1, 2].map((a) => sky.f[a] + x * sky.tan[0] * sky.r[a] + y * sky.tan[1] * sky.u[a]);
        const dm = xf(Ti, [...d, 0]);
        if (dm[2] >= 0) continue; // not looking at the glass's plane
        const t = -Em[2] / dm[2];
        const q = [Em[0] + t * dm[0], Em[1] + t * dm[1]];
        if (Math.abs(q[0]) > 0.12 || Math.abs(q[1]) > 0.075) continue; // off the glass
        const Q = dehom(xf(T, [q[0], q[1], 0, 1]));
        const truth = sub(Q, image);
        const got = [0, 1, 2].map((a) => inMirror.f[a] + x * inMirror.r[a] + y * inMirror.u[a]);
        worst = Math.max(worst, angle(truth, got) / DEG);
        assert.ok(dot(truth, got) > 0, 'the same way round');
        count++;
      }
    }
    assert.ok(count > 20, `k = ${k}: ${count} pixels on the glass`);
    assert.ok(worst < 1e-5, `k = ${k}: worst error ${worst} degrees`);
  }
});

// ------------------------------------------------------------- the glass box

test('glass box: the pixels a mirror\'s picture is kept to', () => {
  // an eye at the origin looking along +x (as a car heading 0 would), 90 degrees wide and high
  const view = F.viewMatrix([0, 0, 0], 0, 0);
  const P = F.perspective(90 * DEG, 1, 0.05, 400);
  const PV = slowMul(P, view);
  const vp = { x: 200, y: 0, w: 100, h: 100 };
  const box = { x: 0, y: 0, w: 0, h: 0 };
  // a glass 2 m ahead facing the eye: its x runs to the eye's left, its y up
  const glass = (G) => V.mirrorFrame(new Float64Array(16), G, [-1, 0, 0]);
  assert.equal(V.glassBox(box, PV, glass([2, 0, 0]), 0.5, 0.25, vp), true, 'straight ahead: seen');
  // half-width 0.5 at 2 m is a quarter of the half-view: 12.5 px either side of the middle, 6.25 up and down
  assert.deepEqual(box, { x: 200 + 37 - 1, y: 43 - 1, w: 63 - 37 + 2, h: 57 - 43 + 2 }, 'the corners\' rectangle, a pixel wider all round');
  assert.equal(V.glassBox(box, PV, glass([-2, 0, 0]), 0.5, 0.25, vp), false, 'behind the eye');
  assert.equal(V.glassBox(box, PV, glass([2, 5, 0]), 0.5, 0.25, vp), false, 'off to the left');
  assert.equal(V.glassBox(box, PV, glass([2, 0, -5]), 0.5, 0.25, vp), false, 'below the view');
  assert.equal(V.glassBox(box, PV, glass([500, 0, 0]), 0.5, 0.25, vp), false, 'beyond the far plane');
  assert.equal(V.glassBox(box, PV, glass([2, 2, 0]), 0.5, 0.25, vp), true, 'half off the left edge: seen');
  assert.deepEqual(box, { x: 200, y: 42, w: 14, h: 16 }, 'and cut to the viewport');
  assert.equal(V.glassBox(box, PV, glass([0.04, 0, 0]), 0.5, 0.25, vp), false, 'wholly nearer than the near plane');
  // a glass the eye is almost in: one edge behind the near plane
  const skew = V.mirrorFrame(new Float64Array(16), [0.3, 0, 0], unit([-1, 1, 0]));
  assert.equal(V.glassBox(box, PV, skew, 0.5, 0.25, vp), true, 'reaching past the eye: seen');
  assert.deepEqual(box, { x: 200, y: 0, w: 100, h: 100 }, 'and given the whole viewport');
  // a viewport elsewhere moves the box with it
  assert.equal(V.glassBox(box, PV, glass([2, 0, 0]), 0.5, 0.25, { x: 0, y: 50, w: 100, h: 100 }), true);
  assert.deepEqual(box, { x: 36, y: 92, w: 28, h: 16 }, 'another viewport');
});

test('facesGlass: only from the reflecting side, and not from within a centimetre of its plane', () => {
  const G = [1, 2, 3];
  const n = unit([1, 1, 0]);
  assert.equal(V.facesGlass(n, G, add(G, scale(n, 0.5))), true);
  assert.equal(V.facesGlass(n, G, add(G, scale(n, -0.5))), false);
  assert.equal(V.facesGlass(n, G, add(G, scale(n, 0.009))), false);
  assert.equal(V.facesGlass(n, G, add(add(G, scale(n, 0.011)), [0, 0, 4])), true);
});

// ------------------------------------------------------------- guides

// The flat view's guide lines in the world, built here the way fpv.js builds
// them, as quads of four corners.
function worldGuides(car, state, gear) {
  const quads = [];
  const hw = car.width / 2;
  const steps = 36;
  for (const dir of [1, -1]) {
    if ((dir > 0 && gear < 0) || (dir < 0 && gear > 0)) continue;
    const poses = S.arcPoses(state, state.steer, car.wheelbase, dir * 3, steps);
    const lead = dir > 0 ? car.wheelbase + car.frontOverhang : -car.rearOverhang;
    for (const side of [1, -1]) {
      const pts = poses.map((p) => [p.x + lead * Math.cos(p.th) - side * hw * Math.sin(p.th), p.y + lead * Math.sin(p.th) + side * hw * Math.cos(p.th)]);
      const nrm = pts.map((p, i) => {
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(steps, i + 1)];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [(-(b[1] - a[1]) / l) * (0.045 / 2), ((b[0] - a[0]) / l) * (0.045 / 2)];
      });
      for (let i = 0; i < steps; i++) {
        const s = (3 * (i + 0.5)) / steps;
        if (dir < 0 && s % 0.45 > 0.3) continue;
        const a = pts[i], b = pts[i + 1], na = nrm[i], nb = nrm[i + 1];
        quads.push({ dir, corners: [[a[0] - na[0], a[1] - na[1]], [b[0] - nb[0], b[1] - nb[1]], [b[0] + nb[0], b[1] + nb[1]], [a[0] + na[0], a[1] + na[1]]] });
      }
    }
  }
  return quads;
}

test('guides in the car frame: the flat view\'s ribbons, for a car at the origin', () => {
  const FWD = [0.1, 0.2, 0.9];
  const REV = [0.7, 0.1, 0.6];
  const buf = new Float32Array(V.GUIDE_FLOATS);
  assert.equal(V.GUIDE_FLOATS, 2 * 2 * 36 * 6 * 10, 'room for both directions');
  for (const { id, car } of CARS) {
    for (const steer of [0, 0.2, -car.maxSteer, car.maxSteer, 1e-12]) {
      for (const gear of [1, 0, -1]) {
        const label = `${id}, steer ${steer}, gear ${gear}`;
        buf.fill(NaN);
        const count = V.fillGuides(buf, car, steer, gear, FWD, REV);
        const pose = { x: 1.5, y: -2, th: 0.8, steer };
        const want = worldGuides(car, pose, gear);
        assert.equal(count, want.length * 6, `${label}: vertices`);
        assert.ok(count * 10 <= buf.length, `${label}: fits`);
        const M = F.modelMatrix(pose.x, pose.y, 0, pose.th);
        for (let q = 0; q < want.length; q++) {
          const v = (i) => Array.from(buf.subarray((q * 6 + i) * 10, (q * 6 + i) * 10 + 10));
          const tri1 = [v(0), v(1), v(2)];
          const tri2 = [v(3), v(4), v(5)];
          for (const t of [tri1, tri2]) {
            const n = cross(sub(t[1], t[0]), sub(t[2], t[0]));
            assert.ok(n[2] > 0, `${label}: counter-clockwise seen from above`);
            for (const p of t) {
              near(p[2], 0.016, 1e-7, `${label}: height`);
              nearAll(p.slice(3, 6), [0, 0, 1], 0, `${label}: normal`);
              nearAll(p.slice(6, 9), want[q].dir > 0 ? FWD : REV, 1e-7, `${label}: colour`);
              near(p[9], 0.55, 1e-7, `${label}: glow`);
            }
          }
          // the same four corners, once moved to where the car stands
          const got = [...tri1, ...tri2].map((p) => dehom(xf(M, [p[0], p[1], p[2], 1])));
          for (const c of want[q].corners) {
            const d = Math.min(...got.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1])));
            assert.ok(d < 2e-6, `${label}: quad ${q} corner ${c} is ${d} m off`);
          }
        }
      }
    }
  }
  assert.equal(V.fillGuides(buf, COMPACT, 0, 1, FWD, REV), 2 * 36 * 6, 'forward: two unbroken ribbons');
  assert.ok(V.fillGuides(buf, COMPACT, 0, -1, FWD, REV) < 2 * 36 * 6, 'backward: dashes');
});

// ------------------------------------------------------------- the wheel

test('wheel frame: hub, column and rim from the design eye, for every preset and seat', () => {
  for (const { id, car } of CARS) {
    for (const seat of SEATS) {
      const e = F.eyeLocal(car, seat);
      const w = V.wheelFrame(car, seat);
      const label = `${id}, ${seat} seat`;
      nearAll(w.hub, [e.x + 0.34, e.y, e.z - 0.39], 1e-12, `${label}: hub`);
      near(w.radius, 0.185, 0, `${label}: rim 0.37 m across`);
      near(w.tube, 0.03, 0, `${label}: tube`);
      for (const a of [w.axis, w.up, w.left]) near(len(a), 1, 1e-12, `${label}: unit axes`);
      nearAll(cross(w.up, w.left), w.axis, 1e-12, `${label}: up, left, axis right-handed`);
      // raked 25 degrees: the column rises towards the driver
      near(Math.asin(w.axis[2]) / DEG, 25, 1e-9, `${label}: rake`);
      assert.ok(w.axis[0] < 0, `${label}: the column points back at the driver`);
      assert.ok(dot(w.axis, sub([e.x, e.y, e.z], w.hub)) > 0, `${label}: the eye is on the driver's side of the wheel`);
      // 12 o'clock is up and away, 9 o'clock to the driver's left
      nearAll(V.wheelRim(w, 0), add(w.hub, [0.185 * Math.sin(25 * DEG), 0, 0.185 * Math.cos(25 * DEG)]), 1e-12, `${label}: 12 o'clock`);
      nearAll(V.wheelRim(w, 90 * DEG), add(w.hub, [0, 0.185, 0]), 1e-12, `${label}: 9 o'clock`);
      nearAll(V.wheelRim(w, -90 * DEG), add(w.hub, [0, -0.185, 0]), 1e-12, `${label}: 3 o'clock`);
      for (const deg of [0, 30, 90, 150, -45, -120, 179]) {
        const p = V.wheelPolar(w, V.wheelRim(w, deg * DEG));
        near(p.theta / DEG, deg, 1e-9, `${label}: angle at ${deg}`);
        near(p.rho, 0.185, 1e-12, `${label}: radius at ${deg}`);
        near(p.off, 0, 1e-12, `${label}: in the plane at ${deg}`);
      }
      // a hand 10 cm towards the driver from 9 o'clock reads the same angle
      const hand = V.wheelPolar(w, add(V.wheelRim(w, 90 * DEG), scale(w.axis, 0.1)));
      near(hand.theta / DEG, 90, 1e-9, `${label}: off the plane, same angle`);
      near(hand.off, 0.1, 1e-12, `${label}: off the plane`);
      near(V.wheelPolar(w, add(w.hub, scale(w.axis, 0.2))).rho, 0, 1e-12, `${label}: on the column`);
      // the rim clears the eye line: its top is well below the eye
      assert.ok(V.wheelRim(w, 0)[2] < e.z - 0.15, `${label}: the rim's top is below the eye`);
    }
  }
});

test('wheel turn: a turn and a half lock to lock, counter-clockwise for left', () => {
  const car = COMPACT;
  near(V.wheelTurn(car.maxSteer, car.maxSteer) / DEG, 270, 1e-9, 'full left lock');
  near(V.wheelTurn(-car.maxSteer, car.maxSteer) / DEG, -270, 1e-9, 'full right lock');
  near(V.wheelTurn(car.maxSteer / 3, car.maxSteer) / DEG, 90, 1e-9, 'a third of the lock');
  near(V.wheelTurn(2 * car.maxSteer, car.maxSteer) / DEG, 270, 1e-9, 'held at the lock');
  assert.equal(V.wheelTurn(0.2, 0), 0, 'a car that cannot steer');
  const w = V.wheelFrame(car, 'left');
  // the marker at 12 o'clock is the wheel's own x: turned a quarter to the left it points at 9 o'clock
  const at = (turn) => dehom(xf(V.wheelMatrix(new Float64Array(16), w, turn), [w.radius, 0, 0, 1]));
  nearAll(at(0), V.wheelRim(w, 0), 1e-12, 'marker at rest');
  nearAll(at(90 * DEG), V.wheelRim(w, 90 * DEG), 1e-12, 'marker a quarter turn left');
  nearAll(at(-200 * DEG), V.wheelRim(w, -200 * DEG), 1e-12, 'marker past half a turn right');
  const M = V.wheelMatrix(new Float64Array(16), w, 0.4);
  nearAll(xf(M, [0, 0, 1, 0]).slice(0, 3), w.axis, 1e-12, 'the wheel\'s z is the column');
  nearAll(xf(M, [0, 0, 0, 1]).slice(0, 3), w.hub, 1e-12, 'its origin the hub');
});

// ------------------------------------------------------------- the screens

const eyeOf = (car, seat) => {
  const e = F.eyeLocal(car, seat);
  return [e.x, e.y, e.z];
};
// a point of a screen: u across from the reader's left, v up, both 0..1
const onScreen = (sf, u, v) => add(sf.c, add(scale(sf.ex, (u - 0.5) * sf.w), scale(sf.ey, (v - 0.5) * sf.h)));

test('screens: the display, the card and the sign are where the spec puts them, facing the design eye', () => {
  const want = { display: [[0.62, 0, -0.226], 0.28, 0.14, [1024, 512]], card: [[1, 0, 0], 0.72, 0.36, [1024, 512]], sign: [[4.5, 0, 0.2], 2.4, 1.2, [1024, 512]] };
  for (const { id, car } of CARS) {
    for (const seat of SEATS) {
      const E = eyeOf(car, seat);
      for (const key of Object.keys(want)) {
        const [at, w, h, px] = want[key];
        const sf = V.screenFrame(car, seat, key);
        const label = `${id}, ${seat} seat, ${key}`;
        nearAll(sf.c, add(E, at), 1e-12, `${label}: centre`);
        assert.deepEqual([sf.w, sf.h, sf.px], [w, h, px], `${label}: size and canvas`);
        near(sf.dist, len(at), 1e-12, `${label}: distance`);
        nearAll(sf.n, unit(sub(E, sf.c)), 1e-12, `${label}: faces the eye`);
        near(sf.ex[2], 0, 1e-12, `${label}: level`);
        // from the eye, ex is to the right (the car's -y) and ey up
        assert.ok(sf.ex[1] < -0.99 && sf.ey[2] > 0.9, `${label}: the reader's right and up`);
        nearAll(cross(sf.ex, sf.ey), sf.n, 1e-12, `${label}: right-handed`);
        nearAll(xf(sf.T, [0, 0, 0, 1]).slice(0, 3), sf.c, 1e-12, `${label}: T's origin`);
        nearAll(xf(sf.T, [0.1, 0.2, 0.3, 1]).slice(0, 3), add(sf.c, add(scale(sf.ex, 0.1), add(scale(sf.ey, 0.2), scale(sf.n, 0.3)))), 1e-12, `${label}: T's axes`);
      }
      // the display: 0.66 m away, 24 by 12 degrees, its lower edge over the dashboard
      const d = V.screenFrame(car, seat, 'display');
      near(d.dist, 0.66, 0.001, `${id}: display distance`);
      near(V.visualAngle(d.w, d.dist) / DEG, 24, 0.3, `${id}: display width in degrees`);
      assert.ok(onScreen(d, 0.5, 0)[2] > V.dashTop(car, d.c[0]) + 0.01, `${id}, ${seat}: the display's foot is over the dashboard`);
    }
    // right-hand drive is the mirror image
    const l = V.screenFrame(car, 'left', 'map');
    const r = V.screenFrame(car, 'right', 'map');
    nearAll(r.c, [l.c[0], -l.c[1], l.c[2]], 1e-12, `${id}: plan screen mirrored`);
    nearAll(r.n, [l.n[0], -l.n[1], l.n[2]], 1e-12, `${id}: its facing mirrored`);
  }
});

test('the plan screen: on the dashboard\'s centre line, its foot just over the dashboard, turned to the eye, not too near', () => {
  for (const { id, car } of CARS) {
    const sh = F.carShape(car);
    for (const seat of SEATS) {
      const E = eyeOf(car, seat);
      const sf = V.screenFrame(car, seat, 'map');
      const label = `${id}, ${seat} seat`;
      near(sf.c[1], 0, 0, `${label}: on the centre line`);
      near(sf.c[0], sh.dashX + 0.12, 1e-12, `${label}: 12 cm behind the dashboard's near edge`);
      nearAll(sf.n, unit(sub(E, sf.c)), 1e-12, `${label}: faces the eye`);
      assert.deepEqual([sf.w, sf.h, sf.px], [0.24, 0.24, [512, 512]], `${label}: size and canvas`);
      // each lower corner 1 to 3 cm over the dashboard under it, every corner over the dashboard
      for (const u of [0, 1]) {
        const p = onScreen(sf, u, 0);
        const over = p[2] - V.dashTop(car, p[0]);
        assert.ok(over >= 0.0119 && over < 0.03, `${label}: lower corner ${over.toFixed(4)} m over the dashboard`);
        for (const v of [0, 1]) {
          const q = onScreen(sf, u, v);
          assert.ok(q[0] > sh.dashX && q[0] < sh.cowlX && Math.abs(q[1]) < sh.halfW - 0.06, `${label}: corner over the dashboard`);
        }
      }
      assert.ok(sf.dist > 0.6 && sf.dist < 0.9, `${label}: ${sf.dist.toFixed(3)} m from the eye`);
    }
  }
  near(V.dashTop(COMPACT, F.carShape(COMPACT).dashX), F.carShape(COMPACT).belt - 0.04, 1e-12, 'the dashboard\'s near edge');
  near(V.dashTop(COMPACT, F.carShape(COMPACT).cowlX + 1), F.carShape(COMPACT).belt - 0.01, 1e-12, 'and its far edge, held beyond');
});

test('visual angle: 21 mm at a metre is 1.2 degrees', () => {
  near(V.visualAngle(0.02095, 1) / DEG, 1.2, 0.001, '21 mm at 1 m');
  near(V.visualAngle(0.28, 0.66) / DEG, 23.95, 0.01, 'the display\'s width');
});

// ------------------------------------------------------------- the lamps

test('lamps: about 1.5 degrees from the design eye; a door mirror\'s up its inner edge, clear of the car\'s side; the interior mirror\'s in a row under the glass', () => {
  for (const { id, car } of CARS) {
    const halfW = F.carShape(car).halfW;
    for (const seat of SEATS) {
      const E = eyeOf(car, seat);
      const set = V.mirrorSetup(car, seat);
      const dipped = V.mirrorSetup(car, seat, { reversing: true, dip: true });
      for (const key of V.MIRROR_KEYS) {
        const m = set[key];
        const L = V.lampLayout(car, seat, m);
        const label = `${id}, ${seat} seat, ${key}`;
        const dist = len(sub(E, m.G));
        const wide = V.visualAngle(L.w, dist) / DEG;
        const tall = V.visualAngle(L.h, dist) / DEG;
        assert.ok(wide > 1.25 && wide < 1.55 && tall > 1.25 && tall < 1.6, `${label}: ${wide.toFixed(2)} by ${tall.toFixed(2)} degrees`);
        assert.ok(L.w >= V.LAMP_SIZE[0] && L.w <= V.LAMP_SIZE[1] && L.h <= V.LAMP_SIZE[1], `${label}: within the sizes allowed`);
        assert.equal(L.spots.length, 3, `${label}: three lamps`);
        if (key === 'rear') {
          // a row, left to right, under the glass, not overlapping
          for (let i = 0; i < 3; i++) {
            assert.ok(L.spots[i][1] + L.h / 2 < -m.h / 2, `${label}: lamp ${i} under the glass`);
            if (i) assert.ok(L.spots[i][0] - L.spots[i - 1][0] > L.w, `${label}: lamps apart`);
          }
          near(L.spots[1][0], 0, 0, `${label}: the middle lamp under the glass's middle`);
          continue;
        }
        const side = key === 'left' ? 1 : -1;
        for (let i = 0; i < 3; i++) {
          // beside the glass on the side of the car, from the bottom up
          assert.ok(L.spots[i][0] * m.inboard - L.w / 2 > m.w / 2, `${label}: lamp ${i} beside the glass, inboard`);
          if (i) assert.ok(L.spots[i][1] - L.spots[i - 1][1] > L.h, `${label}: lamps apart, upwards`);
          assert.ok(Math.abs(L.spots[i][1]) + L.h / 2 <= m.h / 2 + 0.012, `${label}: within the housing's height`);
        }
        // every corner of the strip is outside the plane of the car's side, looking ahead and dipped
        for (const spec of [m, dipped[key]]) {
          for (const x of [L.strip.x0, L.strip.x1]) {
            for (const y of [-(m.h / 2 + 0.012), m.h / 2 + 0.012]) {
              const p = add(spec.G, add(scale(spec.ex, x), scale(spec.ey, y)));
              assert.ok(side * p[1] > halfW + 0.001, `${label}: the strip stays ${(side * p[1] - halfW).toFixed(4)} m outside the car's side`);
            }
          }
        }
        assert.ok(L.room > 0.03 && L.room < 0.06, `${label}: room beside the glass ${L.room.toFixed(3)} m`);
      }
    }
  }
});

test('lamp zones: the bumper that sounds, each mirror its own side, the interior mirror either', () => {
  const out = { rear: 9, left: 9, right: 9 };
  //             FL FCL FCR FR RL RCL RCR RR
  const zones = [1, 0, 0, 3, 2, 0, 1, 0];
  assert.deepEqual(V.lampZones(out, zones, 1), { rear: 3, left: 1, right: 3 }, 'forward: the front bumper');
  assert.deepEqual(V.lampZones(out, zones, -1), { rear: 2, left: 2, right: 1 }, 'reverse: the rear bumper');
  assert.deepEqual(V.lampZones(out, zones, 0), { rear: 0, left: 0, right: 0 }, 'at rest: none');
  assert.deepEqual(V.lampZones(out, [0, 2, 0, 0, 0, 0, 0, 0], 0.3), { rear: 2, left: 2, right: 0 }, 'a centre sensor counts for its side');
  assert.deepEqual(V.lampZones(out, [0, 0, 0, 0, 0, 0, 0, 0], -1), { rear: 0, left: 0, right: 0 }, 'nothing near');
});

// ------------------------------------------------------------- the cockpit's meshes

const PAINT = new Proxy({}, { get: (_, name) => (name === 'paint' ? [1, 0.5, 0] : [0.4, 0.4, 0.4]) });
const STRIDE = M.STRIDE;
const vertices = (mesh) => {
  const out = [];
  for (let i = 0; i < mesh.length; i += STRIDE) out.push({ p: [mesh[i], mesh[i + 1], mesh[i + 2]], n: [mesh[i + 3], mesh[i + 4], mesh[i + 5]], c: [mesh[i + 6], mesh[i + 7], mesh[i + 8]], glow: mesh[i + 9] });
  return out;
};
// a mesh is whole triangles of finite numbers, each with the flat normal of its own corners
function wellFormed(mesh, label) {
  assert.ok(mesh.length > 0 && mesh.length % (3 * STRIDE) === 0, `${label}: whole triangles`);
  for (const v of mesh) assert.ok(Number.isFinite(v), `${label}: finite`);
  const vs = vertices(mesh);
  for (let i = 0; i < vs.length; i += 3) {
    const n = unit(cross(sub(vs[i + 1].p, vs[i].p), sub(vs[i + 2].p, vs[i].p)));
    for (let k = 0; k < 3; k++) nearAll(vs[i + k].n, n, 1e-9, `${label}: triangle ${i / 3} normal`);
  }
  return vs;
}

test('steering wheel: a rim 0.37 m across in a 3 cm tube, three spokes and a hub inside it, a marker at 12 o\'clock', () => {
  const w = M.steeringWheel(PAINT);
  const rim = wellFormed(w.rim, 'rim');
  const rest = wellFormed(w.rest, 'rest');
  assert.equal(rim.length, 24 * 6 * 6, 'rim: 24 stretches of 6 flats');
  for (const v of rim) {
    // on the tube's surface: 1.5 cm from the rim's circle
    const away = Math.hypot(Math.hypot(v.p[0], v.p[1]) - 0.185, v.p[2]);
    near(away, 0.015, 1e-12, 'rim: on the tube');
    // the face looks away from the tube's middle line
    const mid = scale(unit([v.p[0], v.p[1], 0]), 0.185);
    assert.ok(dot(v.n, sub(v.p, mid)) > 0, 'rim: faces outward');
  }
  const marker = rest.filter((v) => v.c[0] === 1 && v.c[1] === 0.5);
  assert.ok(marker.length > 0, 'a marker in the paint colour');
  for (const v of marker) {
    assert.ok(v.p[0] > 0.16 && Math.abs(Math.atan2(v.p[1], v.p[0])) <= M.WHEEL_MARK + 1e-9, 'marker: at 12 o\'clock (the wheel\'s x)');
    assert.ok(Math.hypot(Math.hypot(v.p[0], v.p[1]) - 0.185, v.p[2]) > 0.015, 'marker: proud of the rim');
    assert.ok(v.glow > 0.5, 'marker: bright');
  }
  for (const v of rest.filter((q) => !(q.c[0] === 1 && q.c[1] === 0.5))) {
    assert.ok(Math.hypot(v.p[0], v.p[1]) < 0.185, 'spokes and hub: inside the rim\'s circle');
    assert.ok(v.p[2] <= 0.008 + 1e-12 && v.p[2] >= -0.02 - 1e-12, 'spokes and hub: thin');
  }
  // spokes reach towards 3, 9 and 6 o'clock and none towards 12: the display over the rim stays in the clear
  const far = rest.filter((q) => !(q.c[0] === 1 && q.c[1] === 0.5) && Math.hypot(q.p[0], q.p[1]) > 0.15);
  assert.ok(far.some((q) => q.p[1] > 0.15) && far.some((q) => q.p[1] < -0.15) && far.some((q) => q.p[0] < -0.15), 'spokes to 9, 3 and 6 o\'clock');
  assert.ok(!far.some((q) => q.p[0] > 0.1), 'no spoke to 12 o\'clock');
});

test('hands: a ball 8 cm across, 80 flat faces looking outward', () => {
  const b = wellFormed(M.ball([0.2, 0.4, 0.6], 0.45), 'ball');
  assert.equal(b.length, 80 * 3, '80 faces');
  for (const v of b) {
    near(len(v.p), 0.04, 1e-12, 'on the ball');
    assert.ok(dot(v.n, v.p) > 0, 'faces outward');
    assert.deepEqual([v.c, v.glow], [[0.2, 0.4, 0.6], 0.45], 'its colour and glow');
  }
  near(len(vertices(M.ball([1, 1, 1], 0, 0.1))[0].p), 0.1, 1e-12, 'any radius');
});

test('cabin: the column runs from the hub into the dashboard; two seats on the floor, their backs ending at the shoulders', () => {
  for (const { id, car } of CARS) {
    const sh = F.carShape(car);
    for (const seat of SEATS) {
      const label = `${id}, ${seat} seat`;
      const E = eyeOf(car, seat);
      const w = V.wheelFrame(car, seat);
      wellFormed(M.cabin(car, seat, PAINT), `${label}: cabin`);
      const col = wellFormed(M.column([], car, seat, PAINT), `${label}: column`);
      let lo = Infinity;
      let hi = -Infinity;
      for (const v of col) {
        // along the column's line, within its 3 cm radius
        const d = sub(v.p, w.hub);
        const along = dot(d, w.axis);
        near(len(sub(d, scale(w.axis, along))), 0.03, 1e-9, `${label}: column radius`);
        lo = Math.min(lo, along);
        hi = Math.max(hi, along);
      }
      assert.ok(hi < 0 && hi > -0.03, `${label}: the column starts just behind the hub`);
      const end = add(w.hub, scale(w.axis, lo));
      assert.ok(end[0] > sh.dashX + 0.03 && end[0] < sh.cowlX && end[2] < V.dashTop(car, end[0]) - 0.03 && end[2] > 0.45 + 0.03, `${label}: and ends inside the dashboard`);

      const plan = M.seatPlan(car, seat);
      assert.equal(plan.length, 2, `${label}: two seats`);
      near(plan[0].y, E[1], 0, `${label}: the driver's under the eye`);
      near(plan[1].y, -E[1], 0, `${label}: the passenger's across`);
      const st = wellFormed(M.seats([], car, seat, PAINT), `${label}: seats`);
      for (const v of st) {
        assert.ok(v.p[2] >= sh.floorZ - 1e-12 && v.p[2] <= E[2] - 0.2, `${label}: between the floor and the shoulders`);
        assert.ok(Math.abs(v.p[1]) <= sh.halfW - 0.06 - 0.02 + 1e-12, `${label}: clear of the doors`);
        assert.ok(v.p[0] > sh.deckX && v.p[0] < sh.dashX, `${label}: between the boot and the dashboard`);
        // nothing of a seat where the driver's own trunk and legs are not: none ahead of the wheel's hub
        assert.ok(v.p[0] < w.hub[0], `${label}: behind the wheel`);
      }
    }
  }
  // a car a metre wide has room for the driver only; none where the cabin is too short
  const narrow = S.normalizeCar({ length: 4, width: 1.0 });
  assert.equal(M.seatPlan(narrow, 'left').length, 1, 'a single seat in a narrow car');
  wellFormed(M.cabin(narrow, 'left', PAINT), 'narrow cabin');
  for (const odd of [{ length: 2, width: 1 }, { length: 12, width: 3 }, { length: 2.2, width: 3, wheelbase: 1.2 }]) {
    const car = S.normalizeCar(odd);
    for (const seat of SEATS) {
      wellFormed(M.cabin(car, seat, PAINT), `odd car ${JSON.stringify(odd)}`);
      wellFormed(M.screenCase([], car, V.screenFrame(car, seat, 'map'), PAINT), 'its plan screen\'s case');
      for (const key of V.MIRROR_KEYS) {
        const m = V.mirrorSetup(car, seat)[key];
        const L = V.lampLayout(car, seat, m);
        wellFormed(M.housing(m, L, PAINT), 'its housings');
        assert.ok(L.w >= V.LAMP_SIZE[0] && L.h > 0, 'its lamps');
      }
    }
  }
});

test('screen cases: an edge round the picture, behind its plane, on a foot that reaches into the dashboard', () => {
  for (const { id, car } of CARS) {
    for (const seat of SEATS) {
      for (const key of ['display', 'map']) {
        const sf = V.screenFrame(car, seat, key);
        const vs = wellFormed(M.screenCase([], car, sf, PAINT), `${id} ${key} case`);
        let low = Infinity;
        for (const v of vs) {
          const d = sub(v.p, sf.c);
          assert.ok(dot(d, sf.n) <= -M.CASE.gap + 1e-9, `${id} ${seat} ${key}: wholly behind the picture`);
          assert.ok(Math.abs(dot(d, sf.ex)) <= sf.w / 2 + M.CASE.side + 1e-9, `${id} ${seat} ${key}: no wider than the picture and its edge`);
          low = Math.min(low, v.p[2] - V.dashTop(car, v.p[0]));
        }
        assert.ok(low < -0.005 && low > -0.03, `${id} ${seat} ${key}: the foot ends ${(-low).toFixed(3)} m inside the dashboard`);
      }
    }
  }
});

test('mirror housings: the glass left free, the lamps on the housing\'s face, a door mirror\'s arm reaching the car', () => {
  for (const { id, car } of CARS) {
    for (const seat of SEATS) {
      const set = V.mirrorSetup(car, seat);
      for (const key of V.MIRROR_KEYS) {
        const m = set[key];
        const L = V.lampLayout(car, seat, m);
        const label = `${id}, ${seat} seat, ${key}`;
        const hs = wellFormed(M.housing(m, L, PAINT), `${label}: housing`);
        const lq = wellFormed(M.lampQuads(L, PAINT), `${label}: lamps`);
        assert.equal(lq.length, 18, `${label}: three squares`);
        const a = m.w / 2;
        const b = m.h / 2;
        // nothing of the housing in front of the glass, inside its rectangle
        for (let i = 0; i < hs.length; i += 3) {
          const c = scale(add(add(hs[i].p, hs[i + 1].p), hs[i + 2].p), 1 / 3);
          assert.ok(!(Math.abs(c[0]) < a - 1e-6 && Math.abs(c[1]) < b - 1e-6 && c[2] > 1e-6), `${label}: the glass is not covered`);
          for (let k = 0; k < 3; k++) assert.ok(hs[i + k].p[2] <= M.LIP + 1e-12, `${label}: nothing prouder than the lip`);
        }
        // each lamp: on its spot, facing as the glass, a millimetre proud of the housing, beside the glass
        for (let i = 0; i < 3; i++) {
          const q = lq.slice(i * 6, i * 6 + 6);
          const c = scale(q.reduce((acc, v) => add(acc, v.p), [0, 0, 0]), 1 / 6);
          nearAll(c.slice(0, 2), L.spots[i], 1e-9, `${label}: lamp ${i} on its spot`);
          for (const v of q) {
            nearAll(v.n, [0, 0, 1], 1e-12, `${label}: lamp ${i} faces as the glass`);
            near(v.p[2], M.LIP + 0.001, 1e-12, `${label}: lamp ${i} proud of the housing`);
            assert.ok(Math.abs(v.p[0]) >= a || Math.abs(v.p[1]) >= b, `${label}: lamp ${i} off the glass`);
            assert.ok(v.p[0] >= L.strip.x0 - 1e-12 && v.p[0] <= L.strip.x1 + 1e-12 && v.p[1] >= L.strip.y0 - 1e-12 && v.p[1] <= L.strip.y1 + 1e-12, `${label}: lamp ${i} on its strip`);
          }
        }
        const xs = hs.map((v) => v.p[0] * (m.inboard || 1));
        if (key === 'rear') {
          // a stem up from its top
          assert.ok(Math.max(...hs.map((v) => v.p[1])) > b + 0.08, `${label}: a stem`);
        } else {
          // the arm ends 2.5 cm inside the plane of the car's side
          near(Math.max(...xs), a + L.room + M.ARM_IN, 1e-9, `${label}: the arm reaches into the car's side`);
        }
      }
    }
  }
});

// ------------------------------------------------------------- what the screens say

// A 2D context that only takes notes: every text drawn, with its size and place.
function recorder() {
  const texts = [];
  const sizeOf = (font) => parseFloat(/(\d+(?:\.\d+)?)px/.exec(font)[1]);
  const g = {
    font: '10px sans-serif', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: 'left', textBaseline: 'alphabetic', globalAlpha: 1,
    // half an em a letter: wider than the faces the page uses
    measureText: (s) => ({ width: String(s).length * sizeOf(g.font) * 0.5 }),
    fillText: (text, x, y, maxWidth) => texts.push({ text: String(text), x, y, maxWidth, px: sizeOf(g.font), fill: g.fillStyle, align: g.textAlign }),
  };
  const shapes = [];
  for (const name of ['setTransform', 'fillRect', 'strokeRect', 'beginPath', 'moveTo', 'lineTo', 'arcTo', 'arc', 'closePath', 'fill', 'stroke', 'save', 'restore', 'clip']) g[name] = (...a) => shapes.push({ name, a, fill: g.fillStyle, stroke: g.strokeStyle });
  return { g, texts, shapes };
}
const HUD = {
  status: 'Inside. Now turn the car around.', lamp: 'go', gear: 1, auto: false, turnedDeg: 112.4, clearText: '42 cm', clearZone: 2,
  moves: 4, bumps: 0, timeText: '1:23', progress: null, hold: 0, result: null, card: null, legend: null, map: true, debug: null,
};
const LEGEND = [
  { hand: 'both', control: 'Thumbstick left or right', action: 'Steer' },
  { hand: 'both', control: 'Thumbstick click', action: 'Centre the wheel' },
  { hand: 'right', control: 'Right trigger', action: 'Forward' },
  { hand: 'left', control: 'Left trigger', action: 'Reverse' },
  { hand: 'both', control: 'Squeeze at the wheel rim', action: 'Grab and turn the wheel' },
  { hand: 'right', control: 'Hold A', action: 'Undo' },
  { hand: 'right', control: 'Hold B', action: 'Restart' },
  { hand: 'left', control: 'X', action: 'Solve, watch, stop' },
  { hand: 'left', control: 'Y', action: 'This card' },
];
const SEAT_CARD = { kind: 'seat', text: 'Sit as you will drive, look straight ahead, then pull a trigger to take the seat.', foot: 'While this card is up: A sound on/off, B leave VR.', legend: true };
const LONE_CARD = { kind: 'controllers', text: 'This needs two VR controllers. Pick them up, or leave VR with the headset’s menu button.', foot: '', legend: false };
const said = (texts) => texts.map((t) => t.text).join(' | ');

test('wrapping: words into lines no wider than the room, the last one cut with an ellipsis', () => {
  const measure = (s) => s.length;
  assert.deepEqual(SC.wrapLines(measure, 'one two three four', 9), ['one two', 'three', 'four']);
  assert.deepEqual(SC.wrapLines(measure, 'one two three four', 9, 2), ['one two', 'three fo…'], 'cut where the room ends');
  assert.deepEqual(SC.wrapLines(measure, 'one two three four five six', 9, 2), ['one two', 'three fo…']);
  assert.deepEqual(SC.wrapLines(measure, 'one two three', 9, 1), ['one two…']);
  assert.deepEqual(SC.wrapLines(measure, '  spaced   out  ', 20), ['spaced out']);
  assert.deepEqual(SC.wrapLines(measure, 'averyverylongword x', 5), ['averyverylongword', 'x'], 'a word is never broken');
  assert.deepEqual(SC.wrapLines(measure, '', 5), []);
  assert.deepEqual(SC.wrapLines(measure, null, 5), []);
  for (const line of SC.wrapLines(measure, 'the quick brown fox jumps over the lazy dog again and again', 12, 3)) assert.ok(line.length <= 12, line);
  // a figure stays with the word after it, its unit most of all
  assert.deepEqual(SC.wrapLines(measure, 'moves, 18.5 m, 0 bumps', 12), ['moves,', '18.5 m,', '0 bumps'], 'a figure stays with its unit');
  assert.deepEqual(SC.wrapLines(measure, 'in about 5 s.', 10), ['in about', '5 s.']);
  assert.deepEqual(SC.wrapLines(measure, 'found 1,234 positions', 12), ['found', '1,234 positions']);
  // but a figure that ends a sentence is a word as any other
  assert.deepEqual(SC.wrapLines(measure, 'move 1 of 5. Any input', 9), ['move 1 of', '5. Any', 'input']);
});

test('the driver display: the status, the gear, the turn, the clearance and the run, none under 52 px', () => {
  const r = recorder();
  SC.paintDisplay(r.g, HUD);
  const all = said(r.texts);
  for (const want of ['Inside. Now turn the car around.', 'R', 'N', 'D', 'Forward', '112°', 'of 180°', '42', 'cm', 'clearance', '4 moves, 0 bumps, 1:23']) assert.ok(r.texts.some((t) => t.text === want), `shows "${want}" (has: ${all})`);
  for (const t of r.texts) {
    assert.ok(t.px >= 52, `"${t.text}" at ${t.px} px`);
    assert.ok(t.x >= 0 && t.x <= 1024 && t.y >= t.px * 0.6 && t.y <= 510, `"${t.text}" on the canvas at ${t.x}, ${t.y}`);
  }
  const by = (text) => r.texts.find((t) => t.text === text);
  // the gear in use is lit in its colour, the others are off; the big figures are 126 px
  assert.equal(by('D').fill, SC.THEME.fwd);
  assert.equal(by('R').fill, SC.THEME.off);
  assert.equal(by('N').fill, SC.THEME.off);
  for (const big of ['R', 'N', 'D', '112°', '42']) assert.equal(by(big).px, 126, `${big} at 126 px`);
  assert.equal(by('42').fill, SC.THEME.warn, 'the clearance in its zone\'s colour');
  // where the spec puts them: the gear left, the turn in the middle, the clearance right; the status on top, the run at the bottom
  assert.ok(by('R').x < 330 && by('D').x < 330 && by('112°').x >= 350 && by('112°').x < 680 && by('42').x >= 700);
  assert.ok(by('Inside. Now turn the car around.').y < 176 && by('112°').y > 190 && by('112°').y < 440 && by('4 moves, 0 bumps, 1:23').y > 452);
  // no ring while nothing is held
  assert.ok(!r.shapes.some((s) => s.name === 'arc'), 'no ring');

  // reverse, the autopilot, contact, a long distance, one move
  const r2 = recorder();
  SC.paintDisplay(r2.g, { ...HUD, gear: -1, auto: true, clearText: '12.5 m', clearZone: 0, moves: 1, bumps: 2, turnedDeg: 180, lamp: 'contact' });
  const by2 = (text) => r2.texts.find((t) => t.text === text);
  assert.equal(by2('R').fill, SC.THEME.rev);
  assert.equal(by2('D').fill, SC.THEME.off);
  assert.ok(by2('Autopilot'), 'says the autopilot drives');
  assert.ok(by2('180°') && by2('180°').fill === SC.THEME.ok, 'the half turn made');
  // 171° counts as pointing out, as the page's dial has it: green, the bar
  // short of full until the run is done, then full
  const bar = (r) => r.shapes.filter((s) => s.name === 'fillRect' && s.a[0] === 350 && s.a[1] === 396).pop();
  const r4 = recorder();
  SC.paintDisplay(r4.g, { ...HUD, turnedDeg: 171, out: false });
  assert.equal(r4.texts.find((t) => t.text === '171°').fill, SC.THEME.ink, 'not pointing out: plain');
  assert.ok(bar(r4).a[2] < 330 && bar(r4).fill === SC.THEME.ink);
  const r5 = recorder();
  SC.paintDisplay(r5.g, { ...HUD, turnedDeg: 171, out: true });
  assert.equal(r5.texts.find((t) => t.text === '171°').fill, SC.THEME.ok, 'pointing out: green');
  assert.ok(bar(r5).a[2] < 330 && bar(r5).fill === SC.THEME.ok);
  const r6 = recorder();
  SC.paintDisplay(r6.g, { ...HUD, turnedDeg: 171, out: true, result: { moves: 4, bumps: 0, timeText: '1:23' } });
  assert.equal(r6.texts.find((t) => t.text === '171°').fill, SC.THEME.ok);
  assert.ok(bar(r6).a[2] === 330 && bar(r6).fill === SC.THEME.ok, 'the run done: the bar full');
  // a whole turn made, pointing in again: not out, whatever the figure
  const r7 = recorder();
  SC.paintDisplay(r7.g, { ...HUD, turnedDeg: 360, out: false });
  assert.equal(r7.texts.find((t) => t.text === '360°').fill, SC.THEME.ink);
  assert.ok(by2('1 move, 2 bumps, 1:23'));
  assert.equal(by2('12.5').fill, SC.THEME.ink, 'nothing near: plain');
  assert.ok(by2('12.5').px >= 52 && by2('12.5').px <= 126 && by2('m'), 'a long distance still fits, no smaller than the rest');
  assert.ok(r2.shapes.some((s) => s.name === 'fillRect' && s.fill === SC.THEME.contact), 'the lamp\'s colour beside the status');
  // nothing in range
  const r3 = recorder();
  SC.paintDisplay(r3.g, { ...HUD, gear: 0, clearText: '', clearZone: 0 });
  assert.ok(r3.texts.some((t) => t.text === '–') && r3.texts.some((t) => t.text === 'Stopped') && r3.texts.find((t) => t.text === 'N').fill === SC.THEME.ink);
  // a hud with nothing in it paints without throwing
  SC.paintDisplay(recorder().g, {});
});

test('the driver display: a long status takes three lines at most; a search shows its count and how to stop it', () => {
  const long = 'This car cannot turn around in a 4.20 m wide garage: 6.24 m corner to corner with its margin.';
  const r = recorder();
  SC.paintDisplay(r.g, { ...HUD, status: `${long} ${long}` });
  const lines = r.texts.filter((t) => t.y < 176);
  assert.equal(lines.length, 3, 'three lines');
  assert.ok(lines[2].text.endsWith('…'), 'the third cut short');
  for (const l of lines) assert.ok(l.text.length * 26 <= 1024 - 46, 'each within the display');
  assert.equal(SC.statusText({ status: 'Looking for a way to turn around…', progress: 1234567 }), 'Looking for a way to turn around… 1,234,567 tried. X cancels.');
  assert.equal(SC.statusText({ status: 'Looking…', progress: '12 tried.' }), 'Looking… 12 tried. X cancels.');
  assert.equal(SC.statusText({ status: 'Looking…', progress: 0 }), 'Looking… 0 tried. X cancels.');
  assert.equal(SC.statusText({ status: 'Ready.', progress: null }), 'Ready.');
  assert.equal(SC.statusText({}), '');
  const r2 = recorder();
  SC.paintDisplay(r2.g, { ...HUD, status: 'Looking for a way to turn around…', progress: 4321 });
  assert.ok(said(r2.texts).includes('4,321 tried. X cancels.'), said(r2.texts));
});

test('the driver display: a ring fills while A or B is held, and says what for', () => {
  assert.deepEqual([0, 0.02, 0.5, 1, 3, -1, NaN, undefined].map(SC.holdStep), [0, 0, 12, 24, 24, 0, 0, 0]);
  const arcs = (hud) => {
    const r = recorder();
    SC.paintDisplay(r.g, hud);
    return { arcs: r.shapes.filter((s) => s.name === 'arc'), texts: r.texts };
  };
  const half = arcs({ ...HUD, hold: 0.5, holdFor: 'undo' });
  assert.equal(half.arcs.length, 2, 'a track and what has filled');
  near(half.arcs[1].a[4] - half.arcs[1].a[3], Math.PI, 1e-9, 'half way: half the ring');
  assert.ok(half.texts.some((t) => t.text === 'Undo' && t.px >= 52), 'says Undo');
  const full = arcs({ ...HUD, hold: 1, holdFor: 'restart' });
  near(full.arcs[1].a[4] - full.arcs[1].a[3], 2 * Math.PI, 1e-9, 'held long enough: the whole ring');
  assert.equal(full.arcs[1].stroke, SC.THEME.ok);
  assert.ok(full.texts.some((t) => t.text === 'Restart'));
  // without a word for it the ring stands in the middle
  const bare = arcs({ ...HUD, hold: 0.25 });
  assert.ok(bare.arcs[0].a[0] > half.arcs[0].a[0] + 80, 'in the middle of its panel');
  assert.ok(!bare.texts.some((t) => t.text === 'Undo' || t.text === 'Restart'));
});

test('the card: what to do, the legend with the stick first and each hand\'s rows under it, the foot; none under 36 px', () => {
  const r = recorder();
  SC.paintCard(r.g, SEAT_CARD, LEGEND);
  const all = said(r.texts);
  // the words, wrapped, in order
  const top = r.texts.filter((t) => t.px === SC.CARD.text).map((t) => t.text).join(' ');
  assert.equal(top, SEAT_CARD.text);
  assert.ok(r.texts.some((t) => t.text === SEAT_CARD.foot), 'the foot');
  for (const row of LEGEND) {
    const head = r.texts.find((t) => t.text === `${row.control}:`);
    const what = r.texts.find((t) => t.text === row.action);
    assert.ok(head && what, `row "${row.control}" (has: ${all})`);
    assert.equal(head.y, what.y, `${row.control}: on one line`);
    assert.ok(what.x > head.x, `${row.control}: what it does after it`);
    // a hand's rows on its side of the card, in its colour
    if (row.hand === 'left') assert.ok(head.x < 512 && head.fill === SC.THEME.left, `${row.control}: on the left, in the left hand's colour`);
    if (row.hand === 'right') assert.ok(head.x >= 512 && head.fill === SC.THEME.right, `${row.control}: on the right, in the right hand's colour`);
    if (row.hand === 'both') assert.ok(head.x < 200 && head.fill === SC.THEME.ink, `${row.control}: across the card`);
  }
  assert.ok(r.texts.some((t) => t.text === 'Left hand' && t.fill === SC.THEME.left) && r.texts.some((t) => t.text === 'Right hand' && t.fill === SC.THEME.right), 'the hands named in their colours');
  // the stick first: its row above every other row
  const yOf = (control) => r.texts.find((t) => t.text === `${control}:`).y;
  for (const row of LEGEND.slice(1)) assert.ok(yOf('Thumbstick left or right') < yOf(row.control), `the stick before ${row.control}`);
  // no line on another: baselines of different lines at least 40 px apart, all on the card
  const ys = [...new Set(r.texts.map((t) => t.y))].sort((a, b) => a - b);
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] - ys[i - 1] >= 40, `lines ${ys[i - 1]} and ${ys[i]} apart`);
  for (const t of r.texts) {
    assert.ok(t.px >= 36, `"${t.text}" at ${t.px} px`);
    assert.ok(t.y >= t.px * 0.6 && t.y <= 505 && t.x >= 0 && t.x < 1024, `"${t.text}" on the card at ${t.x}, ${t.y}`);
    if (t.maxWidth !== undefined) assert.ok(t.x + (t.align === 'center' ? t.maxWidth / 2 : t.maxWidth) <= 1024, `"${t.text}" kept within the card`);
  }
  // without the grab row: one line fewer, still in order
  const r2 = recorder();
  SC.paintCard(r2.g, SEAT_CARD, LEGEND.filter((x) => !x.control.startsWith('Squeeze')));
  assert.ok(!said(r2.texts).includes('Squeeze') && r2.texts.some((t) => t.text === 'Hold B:'));
});

test('the card without controllers: its words alone, large, no legend', () => {
  const r = recorder();
  SC.paintCard(r.g, LONE_CARD, LEGEND);
  assert.equal(r.texts.map((t) => t.text).join(' '), LONE_CARD.text);
  for (const t of r.texts) {
    assert.equal(t.px, SC.CARD.alone);
    assert.equal(t.align, 'center');
    assert.ok(t.y > 60 && t.y < 470, `"${t.text}" on the card`);
  }
  // nothing handed: nothing thrown; a gap in the legend is passed over
  SC.paintCard(recorder().g, null, null);
  SC.paintCard(recorder().g, { text: 'Only words', legend: true }, []);
  const gap = recorder();
  SC.paintCard(gap.g, SEAT_CARD, [null, LEGEND[0], undefined, LEGEND[3]]);
  assert.ok(gap.texts.some((t) => t.text === 'Steer') && gap.texts.some((t) => t.text === 'Reverse'));
});

test('the sign: "Turned around", the run\'s figures, what to do next', () => {
  const r = recorder();
  SC.paintSign(r.g, { moves: 5, bumps: 1, timeText: '0:42' });
  assert.deepEqual(r.texts.map((t) => [t.text, t.px]), [['Turned around', 100], ['5 moves, 1 bump, 0:42', 54], ['Hold B to drive again. X: watch the autopilot', 47]]);
  for (const t of r.texts) assert.ok(t.align === 'center' && t.x === 512 && t.y > 100 && t.y < 470);
  assert.equal(SC.resultText('7 moves, 0 bumps, 2:05'), '7 moves, 0 bumps, 2:05', 'a line handed as it is');
  assert.equal(SC.resultText({ moves: 1, bumps: 0, timeText: '0:09' }), '1 move, 0 bumps, 0:09');
  assert.equal(SC.resultText(null), '');
  SC.paintSign(recorder().g, true);
  // after a run by hand no plan is left, and X finds one first
  const r2 = recorder();
  SC.paintSign(r2.g, { moves: 5, bumps: 1, timeText: '0:42', plan: false });
  assert.equal(r2.texts[2].text, 'Hold B to drive again. X: find a way');
  const r3 = recorder();
  SC.paintSign(r3.g, { moves: 5, bumps: 1, timeText: '0:42', plan: true });
  assert.equal(r3.texts[2].text, 'Hold B to drive again. X: watch the autopilot');
});

test('the plan screen: the plan above, the debug lines below at 42 px, wrapped; without the plan they take the screen', () => {
  assert.deepEqual(SC.debugLines(null), []);
  assert.deepEqual(SC.debugLines(''), []);
  assert.deepEqual(SC.debugLines('72 fps\nslowest 14 ms\n'), ['72 fps', 'slowest 14 ms']);
  assert.deepEqual(SC.debugLines(['a', '', 5]), ['a', '5']);
  assert.deepEqual(SC.planSplit(true, 0), { map: { x: 0, y: 0, w: 512, h: 512 }, text: null, rows: 0 });
  assert.deepEqual(SC.planSplit(false, 0), { map: null, text: null, rows: 0 });
  const both = SC.planSplit(true, 4);
  assert.equal(both.rows, 4);
  assert.equal(both.map.h + both.text.h, 512);
  assert.ok(both.map.h >= 256, 'the plan keeps at least half');
  assert.equal(SC.planSplit(true, 40).rows, 5, 'five lines at most under the plan');
  const alone = SC.planSplit(false, 4);
  assert.equal(alone.map, null);
  assert.deepEqual(alone.text, { x: 0, y: 0, w: 512, h: 512 });
  assert.ok(alone.rows >= 10);

  const lines = ['72 fps', 'slowest 14.2 ms', 'stencil 8', 'last error: TypeError: something was not a function, in a long message that goes on'];
  for (const split of [SC.planSplit(true, lines.length), SC.planSplit(false, lines.length)]) {
    const r = recorder();
    SC.paintDebug(r.g, lines, split.text, split.rows);
    assert.ok(r.texts.length >= 4 && r.texts.length <= split.rows, `${r.texts.length} lines in ${split.rows} rows`);
    assert.equal(r.texts[0].text, '72 fps');
    for (const t of r.texts) {
      assert.equal(t.px, 42);
      assert.ok(t.text.length * 21 <= split.text.w - 24, `"${t.text}" fits across`);
      assert.ok(t.y - 34 >= split.text.y && t.y <= split.text.y + split.text.h, `"${t.text}" within its box`);
    }
  }
});

test('every text is at least 1.2 degrees high from the design eye, wherever on its screen, and none nearer than 0.5 m: all presets, both seats', () => {
  const texts = {};
  const collect = (key, paint) => {
    const r = recorder();
    paint(r.g);
    texts[key] = (texts[key] || []).concat(r.texts);
  };
  const busy = { ...HUD, status: 'This car cannot turn around in a 4.20 m wide garage: 6.24 m corner to corner with its margin.', progress: 1234567, hold: 0.5, holdFor: 'restart', auto: true, clearText: '1.25 m' };
  collect('display', (g) => SC.paintDisplay(g, HUD));
  collect('display', (g) => SC.paintDisplay(g, busy));
  collect('card', (g) => SC.paintCard(g, SEAT_CARD, LEGEND));
  collect('card', (g) => SC.paintCard(g, LONE_CARD, null));
  collect('sign', (g) => SC.paintSign(g, { moves: 5, bumps: 0, timeText: '0:42' }));
  const lines = ['72 fps', 'slowest 14.2 ms', 'stencil 8', 'last error: none'];
  for (const map of [true, false]) {
    const split = SC.planSplit(map, lines.length);
    collect('map', (g) => SC.paintDebug(g, lines, split.text, split.rows));
  }
  for (const { id, car } of CARS) {
    for (const seat of SEATS) {
      const E = eyeOf(car, seat);
      for (const key of V.SCREEN_KEYS) {
        const sf = V.screenFrame(car, seat, key);
        // the farthest point of the screen from the eye: no text on it is seen smaller than from there
        let far = 0;
        let nearest = Infinity;
        for (const u of [0, 0.5, 1]) for (const v of [0, 0.5, 1]) {
          const d = len(sub(onScreen(sf, u, v), E));
          far = Math.max(far, d);
          nearest = Math.min(nearest, d);
        }
        assert.ok(nearest >= 0.5, `${id}, ${seat} seat, ${key}: ${nearest.toFixed(3)} m away at its nearest`);
        assert.ok(texts[key].length > 0, `${key} has text`);
        for (const t of texts[key]) {
          const deg = V.visualAngle((t.px * sf.w) / sf.px[0], far) / DEG;
          assert.ok(deg >= 1.2, `${id}, ${seat} seat, ${key}: "${t.text}" at ${t.px} px is ${deg.toFixed(3)} degrees`);
        }
      }
    }
  }
});

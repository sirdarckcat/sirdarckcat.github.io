// The headset view: the geometry the renderer, the session code and their
// tests share. Pure functions, no DOM and no WebXR objects. Units: metres and
// radians.
//
// Frames. The world and the car frame are those of fpv-math.js (car: origin
// on the floor under the middle of the rear axle, +x forward, +y left, z up).
// A headset's reference space has x to the right, y up and -z ahead. The
// mirror frame of a glass has its origin at the glass's centre, x along its
// width (level), y up the glass and z out of the reflecting side.
//
// Matrices are 4 x 4 in column-major order and compose right to left, as
// F.mul. The helpers here write into an array handed to them instead of
// making a new one, so that a frame can be drawn without leaving garbage.
import * as F from './fpv-math.js';

const DEG = Math.PI / 180;

// ---------------------------------------------------------------- matrices

export function identity(out) {
  for (let i = 0; i < 16; i++) out[i] = i % 5 ? 0 : 1;
  return out;
}

export const mat4 = () => identity(new Float64Array(16));

export function copy(out, m) {
  for (let i = 0; i < 16; i++) out[i] = m[i];
  return out;
}

// out = a . b. `out` may be `a` or `b`.
export function mulInto(out, a, b) {
  const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7];
  const a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11], a12 = a[12], a13 = a[13], a14 = a[14], a15 = a[15];
  for (let c = 0; c < 16; c += 4) {
    const b0 = b[c], b1 = b[c + 1], b2 = b[c + 2], b3 = b[c + 3];
    out[c] = a0 * b0 + a4 * b1 + a8 * b2 + a12 * b3;
    out[c + 1] = a1 * b0 + a5 * b1 + a9 * b2 + a13 * b3;
    out[c + 2] = a2 * b0 + a6 * b1 + a10 * b2 + a14 * b3;
    out[c + 3] = a3 * b0 + a7 * b1 + a11 * b2 + a15 * b3;
  }
  return out;
}

// The inverse of any 4 x 4 matrix, by cofactors. `out` may be `m`. Returns
// null (and leaves `out` alone) when there is none.
export function invertInto(out, m) {
  const a0 = m[0], a1 = m[1], a2 = m[2], a3 = m[3], a4 = m[4], a5 = m[5], a6 = m[6], a7 = m[7];
  const a8 = m[8], a9 = m[9], a10 = m[10], a11 = m[11], a12 = m[12], a13 = m[13], a14 = m[14], a15 = m[15];
  const b00 = a0 * a5 - a1 * a4, b01 = a0 * a6 - a2 * a4, b02 = a0 * a7 - a3 * a4;
  const b03 = a1 * a6 - a2 * a5, b04 = a1 * a7 - a3 * a5, b05 = a2 * a7 - a3 * a6;
  const b06 = a8 * a13 - a9 * a12, b07 = a8 * a14 - a10 * a12, b08 = a8 * a15 - a11 * a12;
  const b09 = a9 * a14 - a10 * a13, b10 = a9 * a15 - a11 * a13, b11 = a10 * a15 - a11 * a14;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det || !Number.isFinite(det)) return null;
  const d = 1 / det;
  out[0] = (a5 * b11 - a6 * b10 + a7 * b09) * d;
  out[1] = (a2 * b10 - a1 * b11 - a3 * b09) * d;
  out[2] = (a13 * b05 - a14 * b04 + a15 * b03) * d;
  out[3] = (a10 * b04 - a9 * b05 - a11 * b03) * d;
  out[4] = (a6 * b08 - a4 * b11 - a7 * b07) * d;
  out[5] = (a0 * b11 - a2 * b08 + a3 * b07) * d;
  out[6] = (a14 * b02 - a12 * b05 - a15 * b01) * d;
  out[7] = (a8 * b05 - a10 * b02 + a11 * b01) * d;
  out[8] = (a4 * b10 - a5 * b08 + a7 * b06) * d;
  out[9] = (a1 * b08 - a0 * b10 - a3 * b06) * d;
  out[10] = (a12 * b04 - a13 * b02 + a15 * b00) * d;
  out[11] = (a9 * b02 - a8 * b04 - a11 * b00) * d;
  out[12] = (a5 * b07 - a4 * b09 - a6 * b06) * d;
  out[13] = (a0 * b09 - a1 * b07 + a2 * b06) * d;
  out[14] = (a13 * b01 - a12 * b03 - a14 * b00) * d;
  out[15] = (a8 * b03 - a9 * b01 + a10 * b00) * d;
  return out;
}

export function translateInto(out, x, y, z) {
  identity(out);
  out[12] = x;
  out[13] = y;
  out[14] = z;
  return out;
}

// As F.modelMatrix: turned by yaw about z, then moved to (x, y, z).
export function modelInto(out, x, y, z, yaw) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  identity(out);
  out[0] = c;
  out[1] = s;
  out[4] = -s;
  out[5] = c;
  out[12] = x;
  out[13] = y;
  out[14] = z;
  return out;
}

// A frame's axes (ex, ey, ez) and its origin o as the matrix from that frame
// to the one the axes are given in.
export function frameInto(out, ex, ey, ez, o) {
  out[0] = ex[0];
  out[1] = ex[1];
  out[2] = ex[2];
  out[3] = 0;
  out[4] = ey[0];
  out[5] = ey[1];
  out[6] = ey[2];
  out[7] = 0;
  out[8] = ez[0];
  out[9] = ez[1];
  out[10] = ez[2];
  out[11] = 0;
  out[12] = o[0];
  out[13] = o[1];
  out[14] = o[2];
  out[15] = 1;
  return out;
}

// A point through a matrix whose last row is (0, 0, 0, 1). `out` has three entries.
export function pointInto(out, m, x, y, z) {
  out[0] = m[0] * x + m[4] * y + m[8] * z + m[12];
  out[1] = m[1] * x + m[5] * y + m[9] * z + m[13];
  out[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  return out;
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

// ---------------------------------------------------------------- the seat

// The car frame in a headset's axes: car x (forward) is -z, car y (left) is
// -x, car z (up) is y.
// (Typed arrays like every matrix here, so that the helpers above meet one
// kind of array and stay fast: read them, do not write to them.)
export const CAR_TO_XR = new Float64Array([0, 0, -1, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
export const XR_TO_CAR = new Float64Array([0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1]);

// The seat anchor A = T(h0) . Ry(psi0): where the head was (h0, in the
// reference space) and which way it faced (psi0, a turn to the left about +y)
// when the seat was taken. It maps the seat's own frame (headset axes, origin
// at the design eye point, -z along the car) into the reference space.
export function seatAnchor(out, h0, psi0) {
  const c = Math.cos(psi0);
  const s = Math.sin(psi0);
  identity(out);
  out[0] = c;
  out[2] = -s;
  out[8] = s;
  out[10] = c;
  out[12] = h0[0];
  out[13] = h0[1];
  out[14] = h0[2];
  return out;
}

const scratchA = new Float64Array(16);
const scratchB = new Float64Array(16);

// Car frame -> reference space: A . B . T(-e), with e the design eye point in
// the car frame ({ x, y, z } as F.eyeLocal gives it, or an array).
export function carToRef(out, h0, psi0, eye) {
  const ex = Array.isArray(eye) ? eye[0] : eye.x;
  const ey = Array.isArray(eye) ? eye[1] : eye.y;
  const ez = Array.isArray(eye) ? eye[2] : eye.z;
  seatAnchor(scratchA, h0, psi0);
  mulInto(scratchA, scratchA, CAR_TO_XR);
  return mulInto(out, scratchA, translateInto(scratchB, -ex, -ey, -ez));
}

// Reference space -> car frame, the renderer's f.refToCar: the inverse of the above.
export function refToCar(out, h0, psi0, eye) {
  return invertInto(out, carToRef(out, h0, psi0, eye));
}

// World -> reference space for a car at `pose`: A . B . T(-e) . inverse(Mcar).
export function xrFromWorld(out, pose, h0, psi0, eye) {
  carToRef(out, h0, psi0, eye);
  invertInto(scratchB, modelInto(scratchB, pose.x, pose.y, 0, pose.th));
  return mulInto(out, out, scratchB);
}

// An eye's own frame -> world: Mcar . refToCar . eyeToRef. Its last column is
// the eye in the world; its inverse is the view matrix.
export function eyeToWorld(out, carMatrix, refToCarMatrix, eyeToRef) {
  mulInto(out, carMatrix, refToCarMatrix);
  return mulInto(out, out, eyeToRef);
}

// ---------------------------------------------------------------- mirrors

export const MIRROR_KEYS = ['rear', 'left', 'right'];
export const MIRROR_ID = { rear: 1, left: 2, right: 3 }; // as kept in the stencil
export const GLASS_SIZE = { rear: [0.25, 0.07], left: [0.24, 0.15], right: [0.24, 0.15] }; // width, height
export const DOOR_GLASS_OUT = 0.15; // glass centre outboard of the body side

// The centre of a mirror's glass in the car frame. The door mirrors sit
// further out than the flat view's cameras, or the glass would cut into the
// body.
export function glassCentre(car, key) {
  const sh = F.carShape(car);
  if (key === 'rear') return [sh.headerX - 0.12, 0, sh.height - 0.17];
  return [sh.mirrorX, (key === 'left' ? 1 : -1) * (sh.halfW + DOOR_GLASS_OUT), sh.mirrorZ];
}

// The glass's normal that shows the eye E, looking at the glass centre G, the
// direction c: the bisector of the way to the eye and c.
export function mirrorAim(E, G, c) {
  const r = [E[0] - G[0], E[1] - G[1], E[2] - G[2]];
  const d = Math.hypot(r[0], r[1], r[2]);
  return unit([r[0] / d + c[0], r[1] / d + c[1], r[2] / d + c[2]]);
}

// The axes of a glass with normal n: x level along its width, y up it.
export function mirrorAxes(n) {
  const ex = unit(cross([0, 0, 1], n));
  return { ex, ey: cross(n, ex) };
}

// The curvature k = 1 / f of the convex glass that shows the eye E a field
// `hfov` wide (the whole angle between its left and right edges) across a
// glass of half-width a. D is how far behind the glass centre the eye's image
// then lies. Never concave: k is 0, a plane mirror, at the least.
export function mirrorCurve(E, G, n, a, hfov) {
  const { ex } = mirrorAxes(n);
  const r = [E[0] - G[0], E[1] - G[1], E[2] - G[2]];
  const d = Math.hypot(r[0], r[1], r[2]);
  const cosT = dot(r, n) / d;
  const sx = dot(r, ex) / d;
  const cx = Math.sqrt(1 - sx * sx);
  const cot = 1 / Math.tan(hfov);
  const D = a * (cx * cot + Math.sqrt(cx * cx * cot * cot + 1));
  const k = Math.max(0, (d - D) / (D * d * cosT));
  return { k, D, d, cosT, cx };
}

// Mirror frame -> the frame G and n are given in.
export function mirrorFrame(out, G, n) {
  const { ex, ey } = mirrorAxes(n);
  return frameInto(out, ex, ey, n, G);
}

// The convex glass in its own frame, as a projective map:
// (x, y, z, 1) -> (x, y, -z, 1 + k z). k = 0 is a plane mirror. It is its
// own inverse and turns every triangle's winding round.
export function convexInto(out, k) {
  identity(out);
  out[10] = -1;
  out[11] = k;
  return out;
}

// The whole mirror: T . C(k) . inverse(T), for T from the mirror frame to the
// world (or to the car). Ti is T's inverse.
export function mirrorMatrix(out, T, Ti, k) {
  mulInto(out, T, convexInto(scratchA, k));
  return mulInto(out, out, Ti);
}

const ORIGIN = { x: 0, y: 0, th: 0 };

// The three mirrors of a car in the car frame, aimed and curved so that from
// the design eye each shows what the flat view's mirror camera shows: the
// same central direction, the same field across its width. In reverse with
// the dip option the camera's direction carries the dip, and so do these.
// Each: { key, id, G, n, ex, ey, w, h, k, c, hfov, inboard, T } with T from
// the mirror frame to the car frame, and inboard +1 or -1: the side of the
// glass (along ex) nearer the middle of the car, 0 for the interior mirror.
export function mirrorSetup(car, seat = 'left', { reversing = false, dip = true } = {}) {
  const e = F.eyeLocal(car, seat);
  const E = [e.x, e.y, e.z];
  const rig = F.mirrorRig(car, ORIGIN, seat, { reversing, dip });
  const out = {};
  for (const key of MIRROR_KEYS) {
    const cam = rig[key];
    const c = F.cameraBasis(cam.yaw, cam.pitch).f;
    const G = glassCentre(car, key);
    const [w, h] = GLASS_SIZE[key];
    const n = mirrorAim(E, G, c);
    const { ex, ey } = mirrorAxes(n);
    const { k } = mirrorCurve(E, G, n, w / 2, cam.hfov);
    const side = key === 'left' ? 1 : key === 'right' ? -1 : 0;
    out[key] = {
      key,
      id: MIRROR_ID[key],
      G,
      n,
      ex,
      ey,
      w,
      h,
      k,
      c,
      hfov: cam.hfov,
      inboard: side ? (ex[1] * side < 0 ? 1 : -1) : 0,
      T: frameInto(new Float64Array(16), ex, ey, n, G),
    };
  }
  return out;
}

// Whether an eye is on the reflecting side of a glass, by more than a centimetre.
export function facesGlass(n, G, eye) {
  return n[0] * (eye[0] - G[0]) + n[1] * (eye[1] - G[1]) + n[2] * (eye[2] - G[2]) > 0.01;
}

const corner = new Float64Array(16); // four clip-space corners

// Where a glass of half-size (a, b) lies in a view: false when its four
// corners are all outside one side of the view, or nothing of it is left.
// Otherwise `out` gets the pixels to keep the mirror's picture to, { x, y, w,
// h } with y up as GL counts: the corners' bounding rectangle grown by a
// pixel and cut to the viewport, or the whole viewport when a corner is
// nearer than `near`. viewProj is the view's projection times its view
// matrix, T the mirror frame -> world, vp the viewport { x, y, w, h }.
export function glassBox(out, viewProj, T, a, b, vp, near = F.NEAR) {
  for (let i = 0; i < 4; i++) {
    const x = i === 0 || i === 3 ? -a : a;
    const y = i < 2 ? -b : b;
    const wx = T[0] * x + T[4] * y + T[12];
    const wy = T[1] * x + T[5] * y + T[13];
    const wz = T[2] * x + T[6] * y + T[14];
    for (let r = 0; r < 4; r++) corner[i * 4 + r] = viewProj[r] * wx + viewProj[4 + r] * wy + viewProj[8 + r] * wz + viewProj[12 + r];
  }
  // outside one of the six sides with all four corners: nothing to see
  for (let axis = 0; axis < 3; axis++) {
    let below = 0;
    let above = 0;
    for (let i = 0; i < 4; i++) {
      if (corner[i * 4 + axis] < -corner[i * 4 + 3]) below++;
      if (corner[i * 4 + axis] > corner[i * 4 + 3]) above++;
    }
    if (below === 4 || above === 4) return false;
  }
  let x0 = vp.x;
  let y0 = vp.y;
  let x1 = vp.x + vp.w;
  let y1 = vp.y + vp.h;
  let close = false;
  for (let i = 0; i < 4; i++) if (!(corner[i * 4 + 3] > near)) close = true;
  if (!close) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < 4; i++) {
      const w = corner[i * 4 + 3];
      const px = vp.x + (corner[i * 4] / w / 2 + 0.5) * vp.w;
      const py = vp.y + (corner[i * 4 + 1] / w / 2 + 0.5) * vp.h;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    x0 = Math.max(x0, Math.floor(minX) - 1);
    x1 = Math.min(x1, Math.ceil(maxX) + 1);
    y0 = Math.max(y0, Math.floor(minY) - 1);
    y1 = Math.min(y1, Math.ceil(maxY) + 1);
  }
  if (!(x1 > x0) || !(y1 > y0)) return false;
  // whole pixels
  out.x = x0 | 0;
  out.y = y0 | 0;
  out.w = (x1 - x0) | 0;
  out.h = (y1 - y0) | 0;
  return true;
}

// ---------------------------------------------------------------- the sky

// The sky shader draws one triangle over the view and gives each pixel the
// direction vDir = f + x tan[0] r + y tan[1] u, for x and y from -1 to 1
// across the view. A slot holds those four uniforms.
export const skySlot = () => ({ r: new Float64Array(3), u: new Float64Array(3), f: new Float64Array(3), tan: new Float64Array(2) });

// The sky's directions for a view matrix V (world -> eye) and any projection
// P, off-centre ones included (a headset's are).
export function skyVectors(out, V, P) {
  const tx = 1 / P[0];
  const ty = 1 / P[5];
  const ox = P[8] * tx;
  const oy = P[9] * ty;
  for (let i = 0; i < 3; i++) {
    const rx = V[i * 4];
    const ry = V[i * 4 + 1];
    const rz = V[i * 4 + 2];
    out.r[i] = rx;
    out.u[i] = ry;
    out.f[i] = -rz + ox * rx + oy * ry;
  }
  out.tan[0] = tx;
  out.tan[1] = ty;
  return out;
}

// The same inside a mirror: where each pixel's ray goes once the glass has
// thrown it back. `sky` is the view's slot; ex, ey and n are the glass's axes
// in the world, (px, py, pz) the eye in the mirror frame, k the curvature.
// Each of the view's three vectors is mapped by Rm . D . transpose(Rm), with
// Rm = [ex ey n] and D = [[1 + k pz, 0, -k px], [0, 1 + k pz, -k py], [0, 0, -1]].
export function skyInMirror(out, sky, ex, ey, n, px, py, pz, k) {
  const s = 1 + k * pz;
  thrownBack(out.r, sky.r, sky.tan[0], ex, ey, n, s, k * px, k * py);
  thrownBack(out.u, sky.u, sky.tan[1], ex, ey, n, s, k * px, k * py);
  thrownBack(out.f, sky.f, 1, ex, ey, n, s, k * px, k * py);
  out.tan[0] = 1;
  out.tan[1] = 1;
  return out;
}

function thrownBack(to, from, scale, ex, ey, n, s, kx, ky) {
  const x = (from[0] * ex[0] + from[1] * ex[1] + from[2] * ex[2]) * scale;
  const y = (from[0] * ey[0] + from[1] * ey[1] + from[2] * ey[2]) * scale;
  const z = (from[0] * n[0] + from[1] * n[1] + from[2] * n[2]) * scale;
  const mx = s * x - kx * z;
  const my = s * y - ky * z;
  to[0] = ex[0] * mx + ey[0] * my - n[0] * z;
  to[1] = ex[1] * mx + ey[1] * my - n[1] * z;
  to[2] = ex[2] * mx + ey[2] * my - n[2] * z;
}

// ---------------------------------------------------------------- guides

export const GUIDE_LEN = 3; // metres of guide line from the corners
export const GUIDE_W = 0.045;
export const GUIDE_Z = 0.016; // over the floor
export const GUIDE_GLOW = 0.55;
const GUIDE_STEPS = 36;
const STRIDE = 10; // floats per vertex, as the renderer's meshes: position, normal, colour, glow
export const GUIDE_FLOATS = 2 * 2 * GUIDE_STEPS * 6 * STRIDE; // both directions, both sides

const gx = new Float64Array(GUIDE_STEPS + 1);
const gy = new Float64Array(GUIDE_STEPS + 1);
const gnx = new Float64Array(GUIDE_STEPS + 1);
const gny = new Float64Array(GUIDE_STEPS + 1);
const gq = new Float64Array(8);
const UP = [0, 1, 2, 0, 2, 3]; // corners of a quad as two triangles, one way round
const DOWN = [0, 2, 1, 0, 3, 2]; // and the other

// The guide lines in the car frame, written into `buf` (GUIDE_FLOATS long, in
// the renderer's vertex format): the paths of the leading corners along the
// steering arc, forward from the nose in colour `fwd`, backward (in dashes)
// from the tail in colour `rev`. Only the gear's direction is drawn; both in
// neutral. The same ribbons as the flat view builds in the world, for a car
// at the origin. Returns the number of vertices written.
export function fillGuides(buf, car, steer, gear, fwd, rev) {
  let at = 0;
  const hw = car.width / 2;
  const k = Math.tan(steer) / car.wheelbase;
  for (let d = 0; d < 2; d++) {
    const dir = d ? -1 : 1;
    if ((dir > 0 && gear < 0) || (dir < 0 && gear > 0)) continue;
    const lead = dir > 0 ? car.wheelbase + car.frontOverhang : -car.rearOverhang;
    const col = dir > 0 ? fwd : rev;
    for (let s = 0; s < 2; s++) {
      const side = s ? -1 : 1;
      for (let i = 0; i <= GUIDE_STEPS; i++) {
        // as sim.js's stepPose, from the origin
        const ds = (dir * GUIDE_LEN * i) / GUIDE_STEPS;
        const th = ds * k;
        const half = th / 2;
        const chord = Math.abs(half) < 1e-9 ? ds : (ds * Math.sin(half)) / half;
        const c = Math.cos(th);
        const sn = Math.sin(th);
        gx[i] = chord * Math.cos(half) + lead * c - side * hw * sn;
        gy[i] = chord * Math.sin(half) + lead * sn + side * hw * c;
      }
      for (let i = 0; i <= GUIDE_STEPS; i++) {
        const a = Math.max(0, i - 1);
        const b = Math.min(GUIDE_STEPS, i + 1);
        const dx = gx[b] - gx[a];
        const dy = gy[b] - gy[a];
        const l = Math.sqrt(dx * dx + dy * dy) || 1;
        gnx[i] = (-dy / l) * (GUIDE_W / 2);
        gny[i] = (dx / l) * (GUIDE_W / 2);
      }
      for (let i = 0; i < GUIDE_STEPS; i++) {
        // backwards in dashes of 30 cm, as the plan draws it
        const along = (GUIDE_LEN * (i + 0.5)) / GUIDE_STEPS;
        if (dir < 0 && along % 0.45 > 0.3) continue;
        // the four corners of this stretch of ribbon
        gq[0] = gx[i] - gnx[i];
        gq[1] = gy[i] - gny[i];
        gq[2] = gx[i + 1] - gnx[i + 1];
        gq[3] = gy[i + 1] - gny[i + 1];
        gq[4] = gx[i + 1] + gnx[i + 1];
        gq[5] = gy[i + 1] + gny[i + 1];
        gq[6] = gx[i] + gnx[i];
        gq[7] = gy[i] + gny[i];
        // two triangles, counter-clockwise seen from above whichever way the ribbon runs
        const up = (gq[2] - gq[0]) * (gq[5] - gq[1]) - (gq[3] - gq[1]) * (gq[4] - gq[0]) >= 0;
        const order = up ? UP : DOWN;
        for (let v = 0; v < 6; v++) {
          const c = order[v] * 2;
          buf[at] = gq[c];
          buf[at + 1] = gq[c + 1];
          buf[at + 2] = GUIDE_Z;
          buf[at + 3] = 0;
          buf[at + 4] = 0;
          buf[at + 5] = 1;
          buf[at + 6] = col[0];
          buf[at + 7] = col[1];
          buf[at + 8] = col[2];
          buf[at + 9] = GUIDE_GLOW;
          at += STRIDE;
        }
      }
    }
  }
  return at / STRIDE;
}

// ---------------------------------------------------------------- the wheel

// The steering wheel, from the design eye point: hub 0.34 m ahead and 0.39 m
// below, column raked 25 degrees, rim 0.37 m across with a 3 cm tube, a turn
// and a half from lock to lock.
export const WHEEL = { ahead: 0.34, below: 0.39, rake: 25 * DEG, radius: 0.185, tube: 0.03, lock: 270 * DEG };

// Where the steering wheel is in the car frame: its hub, its axis (the
// column, towards the driver), and the two directions that span its plane,
// `up` towards 12 o'clock and `left` towards 9 o'clock as the driver sees
// them. Shared by the drawing and by the hand that grabs the rim.
export function wheelFrame(car, seat = 'left') {
  const e = F.eyeLocal(car, seat);
  const c = Math.cos(WHEEL.rake);
  const s = Math.sin(WHEEL.rake);
  return {
    hub: [e.x + WHEEL.ahead, e.y, e.z - WHEEL.below],
    axis: [-c, 0, s],
    up: [s, 0, c],
    left: [0, 1, 0],
    radius: WHEEL.radius,
    tube: WHEEL.tube,
  };
}

// A point of the car frame against the wheel: rho, how far from the hub it
// is within the wheel's plane; theta, its angle there from 12 o'clock,
// counter-clockwise as the driver sees it (9 o'clock is +90 degrees); off,
// how far it is out of the plane, towards the driver.
export function wheelPolar(frame, p) {
  const v = [p[0] - frame.hub[0], p[1] - frame.hub[1], p[2] - frame.hub[2]];
  const u = dot(v, frame.up);
  const l = dot(v, frame.left);
  return { rho: Math.hypot(u, l), theta: Math.atan2(l, u), off: dot(v, frame.axis) };
}

// The point of the rim at an angle, in the car frame.
export function wheelRim(frame, theta) {
  const c = frame.radius * Math.cos(theta);
  const s = frame.radius * Math.sin(theta);
  return [frame.hub[0] + c * frame.up[0] + s * frame.left[0], frame.hub[1] + c * frame.up[1] + s * frame.left[1], frame.hub[2] + c * frame.up[2] + s * frame.left[2]];
}

// How far the wheel is turned for a steering angle of the road wheels:
// positive is left, counter-clockwise as the driver sees it.
export function wheelTurn(steer, maxSteer) {
  return maxSteer > 0 ? (Math.max(-1, Math.min(1, steer / maxSteer)) * WHEEL.lock) : 0;
}

// The wheel's own frame -> car frame, turned by `turn`: its x towards 12
// o'clock, y towards 9 o'clock, z along the column towards the driver.
export function wheelMatrix(out, frame, turn) {
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  const { up, left, axis, hub } = frame;
  for (let i = 0; i < 3; i++) {
    out[i] = c * up[i] + s * left[i];
    out[4 + i] = -s * up[i] + c * left[i];
    out[8 + i] = axis[i];
    out[12 + i] = hub[i];
  }
  out[3] = 0;
  out[7] = 0;
  out[11] = 0;
  out[15] = 1;
  return out;
}

// ---------------------------------------------------------------- the screens

// What the driver reads in the headset, each a flat picture on a rectangle
// fixed in the car and turned to face the design eye point. w, h: its size in
// metres; px: the canvas it is drawn on; at: its centre from the design eye
// point as (forward, left, up). The plan screen has no `at`: it stands on the
// dashboard, on the car's centre line, `inDash` behind the dashboard's near
// edge, its foot `lift` over the dashboard's top.
export const SCREEN_KEYS = ['card', 'sign', 'display', 'map'];
export const SCREENS = {
  display: { w: 0.28, h: 0.14, px: [1024, 512], at: [0.62, 0, -0.226] },
  map: { w: 0.24, h: 0.24, px: [512, 512], inDash: 0.12, lift: 0.012 },
  card: { w: 0.72, h: 0.36, px: [1024, 512], at: [1.0, 0, 0] },
  sign: { w: 2.4, h: 1.2, px: [1024, 512], at: [4.5, 0, 0.2] },
};

// The height of the dashboard's top at a station x along the car: it rises a
// little from its near edge to the windscreen (as fpv.js builds it).
export function dashTop(car, x) {
  const sh = F.carShape(car);
  const t = Math.max(0, Math.min(1, (x - sh.dashX) / (sh.cowlX - sh.dashX)));
  return sh.belt - 0.04 + 0.03 * t;
}

// Where a screen is in the car frame: { key, c (its centre), n (out of its
// face, towards the design eye), ex (the reader's right), ey (up the
// screen), w, h, px, dist (from the design eye to its centre), T (the
// screen's own frame, x right, y up, z out of the face, to the car frame) }.
export function screenFrame(car, seat, key) {
  const s = SCREENS[key];
  const e = F.eyeLocal(car, seat);
  const E = [e.x, e.y, e.z];
  let c;
  let n;
  let axes;
  const face = () => {
    n = unit([E[0] - c[0], E[1] - c[1], E[2] - c[2]]);
    axes = mirrorAxes(n);
  };
  if (s.at) {
    c = [E[0] + s.at[0], E[1] + s.at[1], E[2] + s.at[2]];
    face();
  } else {
    // the plan screen: its lower edge is level; the further of its two lower
    // corners decides how high the dashboard is under it. The centre's
    // height and the screen's lean depend on each other: a few rounds settle it.
    const sh = F.carShape(car);
    c = [sh.dashX + s.inDash, 0, dashTop(car, sh.dashX + s.inDash) + s.lift + s.h / 2];
    for (let i = 0; i < 6; i++) {
      face();
      const far = c[0] + Math.abs(axes.ex[0]) * (s.w / 2) - axes.ey[0] * (s.h / 2);
      c[2] = dashTop(car, far) + s.lift + axes.ey[2] * (s.h / 2);
    }
    face();
  }
  return {
    key,
    c,
    n,
    ex: axes.ex,
    ey: axes.ey,
    w: s.w,
    h: s.h,
    px: s.px,
    dist: Math.hypot(E[0] - c[0], E[1] - c[1], E[2] - c[2]),
    T: frameInto(new Float64Array(16), axes.ex, axes.ey, n, c),
  };
}

// The visual angle (radians) of a length seen square-on from a distance: a
// line of text `size` high, `dist` away.
export function visualAngle(size, dist) {
  return 2 * Math.atan(size / (2 * dist));
}

// ---------------------------------------------------------------- the lamps

// Three lamps on each mirror housing tell what the parking sensors find while
// the driver looks at that mirror: on a door mirror up the inner edge of the
// glass, under the interior mirror in a row. Each is about 1.5 degrees across
// from the design eye point. A door mirror's lamps are no wider than the room
// between the glass and the car's side allows.
export const LAMP_ANGLE = 1.5 * DEG;
export const LAMP_SIZE = [0.012, 0.045]; // the least and the most, metres
const LAMP_IN = 0.002; // between the glass's edge and a lamp
const LAMP_OUT = 0.003; // between a lamp and the housing's edge
const LAMP_CLEAR = 0.006; // kept between the housing and the car's side: the glass tips a little in reverse
const DOOR_RIM = 0.012; // a door mirror's housing reaches this far past its glass, above and below

// Where the lamps of a mirror are, in the mirror's own frame (as mirrorSetup
// gives it): { w, h (of one lamp, along the glass's width and height), gap,
// spots: three centres [x, y], the first to light first, strip: { x0, y0,
// x1, y1 } the stretch of housing that carries them, room: on a door mirror,
// how far the car's side is from the glass's inner edge along the glass }.
// spec: a mirror of mirrorSetup, not dipped.
export function lampLayout(car, seat, spec) {
  const e = F.eyeLocal(car, seat);
  const d = Math.hypot(e.x - spec.G[0], e.y - spec.G[1], e.z - spec.G[2]);
  const a = spec.w / 2;
  const b = spec.h / 2;
  const size = Math.max(LAMP_SIZE[0], Math.min(LAMP_SIZE[1], d * Math.tan(LAMP_ANGLE)));
  if (!spec.inboard) {
    // a row under the glass, filling from the driver's left
    const gap = size * 0.4;
    const y = -(b + LAMP_IN + size / 2);
    return {
      w: size,
      h: size,
      gap,
      room: Infinity,
      spots: [[-(size + gap), y], [0, y], [size + gap, y]],
      strip: { x0: -(1.5 * size + gap + LAMP_OUT), y0: -(b + LAMP_IN + size + LAMP_OUT), x1: 1.5 * size + gap + LAMP_OUT, y1: -b },
    };
  }
  const s = spec.inboard;
  const side = spec.G[1] > 0 ? 1 : -1;
  const halfW = F.carShape(car).halfW;
  // Along the glass's width, from its inner edge to the plane of the car's
  // side. The glass leans, so the housing's upper and lower edge are not as
  // far from the car as its middle: the nearest of them counts.
  const roomAt = (y) => (side * halfW - spec.G[1] - spec.ey[1] * y) / (spec.ex[1] * s) - a;
  const room = Math.min(roomAt(-(b + DOOR_RIM)), roomAt(0), roomAt(b + DOOR_RIM));
  const w = Math.max(LAMP_SIZE[0], Math.min(size, room - LAMP_IN - LAMP_OUT - LAMP_CLEAR));
  const h = Math.min(size, (2 * (b + DOOR_RIM - LAMP_OUT)) / 3.5);
  const gap = h * 0.25;
  const x = s * (a + LAMP_IN + w / 2);
  const xa = s * a;
  const xb = s * (a + LAMP_IN + w + LAMP_OUT);
  return {
    w,
    h,
    gap,
    room,
    spots: [[x, -(h + gap)], [x, 0], [x, h + gap]],
    strip: { x0: Math.min(xa, xb), y0: -(1.5 * h + gap + LAMP_OUT), x1: Math.max(xa, xb), y1: 1.5 * h + gap + LAMP_OUT },
  };
}

// How many lamps each mirror lights, 0 to 3, written into out { rear, left,
// right }: the zone (as F.sensorZone) of the nearest thing the sensors of the
// sounding bumper find on that mirror's side; the interior mirror takes
// either side. The front bumper sounds driving forward, the rear one in
// reverse, neither at rest. zones: the eight sensors' zones in the order of
// F.SENSOR_IDS (front left to right, then rear left to right).
export function lampZones(out, zones, gear) {
  out.rear = 0;
  out.left = 0;
  out.right = 0;
  const first = gear > 0 ? 0 : gear < 0 ? 4 : -1;
  if (first < 0) return out;
  out.left = Math.max(zones[first] | 0, zones[first + 1] | 0);
  out.right = Math.max(zones[first + 2] | 0, zones[first + 3] | 0);
  out.rear = Math.max(out.left, out.right);
  return out;
}

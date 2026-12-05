// The driver's view: the geometry the renderer and its tests share. Pure
// functions, no DOM. Units: metres, radians, CSS pixels for the overlay.
//
// World frame as in sim.js, with z up. Car frame: origin at the centre of the
// rear axle, +x forward, +y left, z up. Matrices are 4 x 4 in column-major
// order, the way WebGL takes them.
import { DEG, clamp } from './sim.js';

export const WALL_HEIGHT = 2.4;
export const LANE_WALL_HEIGHT = 0.9;
export const END_BARRIER_HEIGHT = 0.6;
export const LINTEL_HEIGHT = 2.1; // underside of the beam over the door
export const WALL_THICK = 0.2; // as drawn in the plan
export const LANE_WALL_THICK = 0.08;

export const EYE_PITCH = -7 * DEG; // looking ahead, a little down at the road
export const LOOK_YAW = 120 * DEG; // farthest the head turns either way
export const LOOK_PITCH = 35 * DEG;
export const GLANCE = 70 * DEG; // a glance over the shoulder while Q or E is held
export const NEAR = 0.05;
export const FAR = 400;

const VIEW_HFOV = 86 * DEG; // wanted across a landscape view
const VIEW_VFOV = [48 * DEG, 75 * DEG]; // and the vertical range it may have

// ---------------------------------------------------------------- the car

export function carHeight(car) {
  return clamp(0.62 + 0.45 * car.width, 1.35, 2.1);
}

// The body the driver sits in, as stations along the car and heights. The
// cabin is open: a hood ahead, a boot deck behind, doors along the sides,
// pillars up to a roof. Every station keeps its order however odd the car:
// rear < deck < roofRear <= bPillar < eye < header < cowl < front.
export function carShape(car) {
  const height = carHeight(car);
  const front = car.wheelbase + car.frontOverhang;
  const rear = -car.rearOverhang;
  const len = front - rear;
  const halfW = car.width / 2;
  const sill = 0.2;
  // top of the doors and of the hood at the windscreen: 0.8 - 0.96 m for the
  // presets, so the eye sits about 0.3 m over the cowl as in a real car
  const belt = 0.85 * height - 0.35;
  const eyeX = front - clamp(0.45 * len, 1.6, 2.6);
  // windscreen: from its base (the cowl) far ahead of the driver, raked back
  // to a header just ahead of the driver's head
  const cowlX = Math.min(eyeX + clamp(0.22 * len, 0.75, 1.1), front - 0.4);
  const headerX = eyeX + 0.42;
  const room = eyeX - rear; // at least 0.4 m
  const deckX = rear + Math.min(clamp(0.07 * len, 0.18, 0.6), 0.2 * room);
  const roofRearX = Math.min(deckX + clamp(0.12 * len, 0.35, 0.8), rear + 0.6 * room);
  const bPillarX = Math.max(roofRearX, eyeX - Math.min(0.3, 0.3 * room));
  return {
    height,
    front,
    rear,
    halfW,
    sill,
    belt,
    noseZ: belt - 0.09, // the hood drops towards the bumper: the driver sees its top, not the bumper
    eyeX,
    cowlX,
    headerX,
    dashX: Math.max(eyeX + 0.4, cowlX - 0.55),
    bPillarX,
    roofRearX,
    deckX,
    floorZ: 0.32,
    roofZ: height,
    roofThick: 0.07,
    wheelR: clamp(0.3 + 0.02 * (len - 4), 0.26, 0.45),
    wheelW: clamp(0.11 * car.width, 0.12, 0.24),
    mirrorX: eyeX + 0.6,
    mirrorZ: belt + 0.08,
  };
}

// The driver's eye in the car frame. 'left' is a left-hand-drive car: the
// driver sits on the left, at +y.
export function eyeLocal(car, seat = 'left') {
  const sh = carShape(car);
  const side = seat === 'right' ? -1 : 1;
  return { x: sh.eyeX, y: side * Math.max(0, car.width / 2 - 0.5), z: sh.height - 0.27 };
}

function toWorld(pose, x, y, z) {
  const c = Math.cos(pose.th);
  const s = Math.sin(pose.th);
  return { x: pose.x + x * c - y * s, y: pose.y + x * s + y * c, z };
}

export function eyePose(car, pose, seat = 'left') {
  const e = eyeLocal(car, seat);
  const p = toWorld(pose, e.x, e.y, e.z);
  return { x: p.x, y: p.y, z: p.z, yaw: pose.th };
}

// ---------------------------------------------------------------- mirrors

const REAR_HFOV = 46 * DEG;
const DRIVER_SIDE_HFOV = 33 * DEG;
const PASSENGER_SIDE_HFOV = 35 * DEG; // wider, like the convex glass on that side
const DOOR_PITCH = -4 * DEG;
const DIP = 8 * DEG;
const MIRROR_OUT = 0.05; // camera outboard of the body side
const FLANK_SHARE = 0.18; // of a door mirror's width taken by the car's own flank

// A camera per mirror, looking back. The renderer flips each image left to
// right, as a mirror does. A door mirror is turned out (about 10 degrees) just
// so far that the car's own flank fills a sixth of its image at the inner
// edge, as a driver sets it.
export function mirrorRig(car, pose, seat = 'left', { reversing = false, dip = true } = {}) {
  const sh = carShape(car);
  const back = pose.th + Math.PI;
  const dipped = reversing && dip ? DIP : 0;
  const r = toWorld(pose, sh.headerX - 0.12, 0, sh.height - 0.17);
  const rear = { x: r.x, y: r.y, z: r.z, yaw: back, pitch: -3.5 * DEG, hfov: REAR_HFOV };
  const door = (side) => {
    const driver = (seat === 'right' ? -1 : 1) === side;
    const hfov = driver ? DRIVER_SIDE_HFOV : PASSENGER_SIDE_HFOV;
    // how far inside the camera's axis the flank's rear end lies, before the turn
    const lean = Math.atan2(MIRROR_OUT, sh.mirrorX - sh.rear);
    const out = clamp(Math.atan(Math.tan(hfov / 2) * (1 - 2 * FLANK_SHARE)) - lean, 6 * DEG, 15 * DEG);
    const p = toWorld(pose, sh.mirrorX, side * (sh.halfW + MIRROR_OUT), sh.mirrorZ);
    // left (+y) turns out with a smaller yaw, right with a larger
    return { x: p.x, y: p.y, z: p.z, yaw: back - side * out, pitch: DOOR_PITCH - dipped, hfov };
  };
  return { rear, left: door(1), right: door(-1) };
}

// ---------------------------------------------------------------- matrices

// Vertical field of view of the main view for a width / height ratio: about
// 86 degrees across a landscape view, kept within a sensible vertical range.
export function viewFov(aspect) {
  const a = aspect > 0 ? aspect : 1;
  return clamp(2 * Math.atan(Math.tan(VIEW_HFOV / 2) / a), VIEW_VFOV[0], VIEW_VFOV[1]);
}

export function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

// The camera's axes in the world: forward, right and up.
export function cameraBasis(yaw, pitch) {
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  return {
    f: [cp * cy, cp * sy, sp],
    r: [sy, -cy, 0],
    u: [-cy * sp, -sy * sp, cp],
  };
}

// World to camera: the eye looks along yaw (counter-clockwise from +x) and
// pitch (up from level), world z up.
export function viewMatrix(eye, yaw, pitch) {
  const ex = Array.isArray(eye) ? eye[0] : eye.x;
  const ey = Array.isArray(eye) ? eye[1] : eye.y;
  const ez = Array.isArray(eye) ? eye[2] : eye.z;
  const { f, r, u } = cameraBasis(yaw, pitch);
  const m = new Float32Array(16);
  m[0] = r[0];
  m[4] = r[1];
  m[8] = r[2];
  m[1] = u[0];
  m[5] = u[1];
  m[9] = u[2];
  m[2] = -f[0];
  m[6] = -f[1];
  m[10] = -f[2];
  m[12] = -(r[0] * ex + r[1] * ey + r[2] * ez);
  m[13] = -(u[0] * ex + u[1] * ey + u[2] * ez);
  m[14] = f[0] * ex + f[1] * ey + f[2] * ez;
  m[15] = 1;
  return m;
}

// Car frame to world: turned by yaw about z, then moved to (x, y, z).
export function modelMatrix(x, y, z, yaw) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const m = new Float32Array(16);
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  m[10] = 1;
  m[12] = x;
  m[13] = y;
  m[14] = z;
  m[15] = 1;
  return m;
}

export function mul(a, b) {
  const m = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      m[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return m;
}

// A world point through a view-projection matrix: normalised device
// coordinates, or null when it lies behind the eye.
export function project(m, p) {
  const x = p[0];
  const y = p[1];
  const z = p[2];
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (!(w > 1e-9)) return null;
  return [
    (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
    (m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
    (m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
  ];
}

// ---------------------------------------------------------------- sensors

// What the sensor display needs to know of the eight parking sensors. The
// readings come from sensors.js; these are only for drawing them.
export const SENSOR_IDS = ['FL', 'FCL', 'FCR', 'FR', 'RL', 'RCL', 'RCR', 'RR'];
export const SENSOR_RANGE = { FL: 0.6, FCL: 1.0, FCR: 1.0, FR: 0.6, RL: 0.6, RCL: 1.5, RCR: 1.5, RR: 0.6 };
const TONE = 0.3; // below this the beep is a steady tone
const NEAR_ZONE = 0.6;

// 0 nothing in range, 1 far, 2 near, 3 very near (the steady tone).
export function sensorZone(dist, range) {
  if (!(dist < range)) return 0;
  if (dist <= TONE) return 3;
  return dist < NEAR_ZONE ? 2 : 1;
}

// Where a sensor sits on the bumper (car frame) and where it looks.
export function sensorSpot(car, id) {
  const front = id[0] === 'F';
  const x = front ? car.wheelbase + car.frontOverhang : -car.rearOverhang;
  const corner = id.length === 2;
  const left = id[id.length - 1] === 'L';
  const y = (left ? 1 : -1) * (corner ? 0.42 : 0.17) * car.width;
  const turn = corner ? 40 * DEG : 0; // as sensors.js aims them
  const dir = front ? (left ? turn : -turn) : left ? Math.PI - turn : -Math.PI + turn;
  return { x, y, dir };
}

// ---------------------------------------------------------------- overlay

const EDGE = 6; // px kept clear along the view's edges
const GAP = 6; // px between two boxes
const REAR_ASPECT = 2.9;
const SIDE_ASPECT = 1.45;
const PDC_ASPECT = 0.74;
const MAP_ASPECT = 0.8;
const REAR_MIN = 76;
const SIDE_MIN = 64;
const PDC_MIN = 50;
const MAP_MIN = 72;
const NOTE = { w: 240, h: 110 }; // the most of the free room handed out for the success note

// The housing's rim around a mirror's glass.
export function mirrorGlass(r) {
  const b = mirrorRim(r);
  return { x: r.x + b, y: r.y + b, w: r.w - 2 * b, h: r.h - 2 * b };
}

export function mirrorRim(r) {
  return clamp(Math.round(Math.min(r.w, r.h) * 0.07), 3, 10);
}

// Corner radii of a mirror housing [top-left, top-right, bottom-right,
// bottom-left]: a door mirror is rounder on its outer side. None is over 2.8
// rims, so the glass's square corners, where its picture is drawn, stay
// inside the rounded housing.
export function mirrorRadii(r, key) {
  const big = Math.min(0.34 * r.h, 2.8 * mirrorRim(r));
  const small = big * 0.45;
  if (key === 'left') return [big, small, small, big * 0.8];
  if (key === 'right') return [small, big, big * 0.8, small];
  const k = Math.min(0.3 * r.h, 2.8 * mirrorRim(r));
  return [k, k, k, k];
}

const box = (x, y, w, h) => ({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
const acrossOf = (a, b) => a.x < b.x + b.w + GAP && b.x < a.x + a.w + GAP;
const meets = (a, b) => acrossOf(a, b) && a.y < b.y + b.h + GAP && b.y < a.y + a.h + GAP;

// One try at a scale k: null when something does not fit.
function place(w, h, R, k, withMap, withMirrors) {
  const u = Math.min(w, h * 1.6); // the width a landscape view of this height would have
  const out = { rear: null, left: null, right: null, map: null, pdc: null };

  const ph = Math.max(PDC_MIN, Math.min(0.18 * h, 0.3 * w, 124) * k);
  const pw = Math.round(ph * PDC_ASPECT);
  out.pdc = box((w - pw) / 2, h - EDGE - Math.round(ph), pw, ph);

  if (withMap) {
    // never below MAP_MIN, which a phone's view would cut it to before
    // anything else had shrunk: whether it fits is up to the checks below
    const mw = Math.max(MAP_MIN, Math.min(0.2 * u, 0.3 * h, 184) * k);
    out.map = box(EDGE, EDGE, mw, mw / MAP_ASPECT);
  }

  if (withMirrors) {
    const rw = Math.round(Math.max(REAR_MIN, Math.min(0.26 * u, 460) * k));
    const rear = box((w - rw) / 2, EDGE, rw, rw / REAR_ASPECT);
    // under the page's buttons when they are in the way
    if (R && meets(rear, R)) rear.y = R.y + R.h + GAP;
    out.rear = rear;

    const sw = Math.max(SIDE_MIN, Math.min(0.17 * u, 280) * k);
    const sh = sw / SIDE_ASPECT;
    const left = box(EDGE, 0, sw, sh);
    const right = box(w - EDGE - left.w, 0, left.w, sh);
    if (left.x + left.w + GAP > right.x) return null;
    // both at one height, below the horizon, clear of what is above and below them
    let lo = EDGE;
    let hi = h - EDGE - left.h;
    for (const side of [left, right]) {
      for (const b of [out.map, R, rear]) if (b && acrossOf(side, b)) lo = Math.max(lo, b.y + b.h + GAP);
      if (acrossOf(side, out.pdc)) hi = Math.min(hi, out.pdc.y - GAP - left.h);
    }
    if (lo > hi) return null;
    left.y = right.y = Math.round(clamp(0.6 * h - left.h / 2, lo, hi));
    out.left = left;
    out.right = right;
  }

  const list = [out.rear, out.left, out.right, out.map, out.pdc, R].filter(Boolean);
  for (const b of list) {
    if (b === R) continue;
    if (b.x < EDGE || b.y < EDGE || b.x + b.w > w - EDGE || b.y + b.h > h - EDGE) return null;
  }
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (meets(list[i], list[j])) return null;
  return out;
}

// The largest stretch of the view clear of every box, cut down to a size for
// the success note, as near the middle of the view as it can be. Null when
// not even the note's smallest form (76 x 37 or 107 x 24 px) fits.
function freeRoom(w, h, boxes) {
  const xs = [EDGE, w - EDGE];
  const ys = [EDGE, h - EDGE];
  for (const b of boxes) {
    xs.push(b.x - GAP, b.x + b.w + GAP);
    ys.push(b.y - GAP, b.y + b.h + GAP);
  }
  const ux = [...new Set(xs.filter((x) => x >= EDGE && x <= w - EDGE))].sort((a, b) => a - b);
  const uy = [...new Set(ys.filter((y) => y >= EDGE && y <= h - EDGE))].sort((a, b) => a - b);
  const cx = w / 2;
  const cy = 0.45 * h;
  // the note's room cut from a stretch, as near the middle as the stretch allows
  const trim = (r) => {
    const fw = Math.min(r.w, NOTE.w);
    const fh = Math.min(r.h, NOTE.h);
    return {
      x: Math.round(clamp(cx - fw / 2, r.x, r.x + r.w - fw)),
      y: Math.round(clamp(cy - fh / 2, r.y, r.y + r.h - fh)),
      w: Math.floor(fw),
      h: Math.floor(fh),
    };
  };
  let best = null;
  let bestWorth = 0;
  let bestDist = Infinity;
  for (let i = 0; i < ux.length; i++) {
    for (let j = i + 1; j < ux.length; j++) {
      const x0 = ux[i];
      const x1 = ux[j];
      for (let k = 0; k < uy.length; k++) {
        for (let l = k + 1; l < uy.length; l++) {
          const r = { x: x0, y: uy[k], w: x1 - x0, h: uy[l] - uy[k] };
          if (!((r.w >= 107 && r.h >= 24) || (r.w >= 76 && r.h >= 37))) continue;
          const worth = Math.min(r.w, NOTE.w) * Math.min(r.h, NOTE.h);
          if (worth < bestWorth) continue;
          let clear = true;
          for (const b of boxes) {
            if (r.x < b.x + b.w && b.x < r.x + r.w && r.y < b.y + b.h && b.y < r.y + r.h) {
              clear = false;
              break;
            }
          }
          if (!clear) continue;
          const t = trim(r);
          const dist = Math.hypot(t.x + t.w / 2 - cx, t.y + t.h / 2 - cy);
          if (worth > bestWorth || dist < bestDist) {
            best = t;
            bestWorth = worth;
            bestDist = dist;
          }
        }
      }
    }
  }
  return best;
}

const SCALES = [1, 0.92, 0.85, 0.78, 0.72, 0.66, 0.6];
const ALL_SCALES = SCALES.concat([0.5, 0.42, 0.35, 0.28, 0.2, 0.1]);

// Where the overlay's boxes go on a view of w x h CSS px:
// { rear, left, right (mirror housings), map (null when off or no room), pdc
//   (the sensor display), free (room for the success note, or null) }.
// opts: { map = true, mirrors = true, reserve = {w, h} } where reserve is a
// box in the top-right corner kept free for the page's own buttons. Every box
// stays 6 px inside the view and clear of the others. On a small view they
// shrink, then the map goes, then the door mirrors shrink to 64 px.
export function overlayLayout(w, h, opts = {}) {
  const vw = Math.max(0, Math.floor(w) || 0);
  const vh = Math.max(0, Math.floor(h) || 0);
  const rs = opts.reserve || {};
  const rw = Math.min(vw, Math.max(0, Math.ceil(rs.w) || 0));
  const rh = Math.min(vh, Math.max(0, Math.ceil(rs.h) || 0));
  const R = rw > 0 && rh > 0 ? { x: vw - rw, y: 0, w: rw, h: rh } : null;
  const withMap = opts.map !== false;
  const withMirrors = opts.mirrors !== false;
  let out = null;
  if (withMap) for (let i = 0; !out && i < SCALES.length; i++) out = place(vw, vh, R, SCALES[i], true, withMirrors);
  // without the map the rest may take their full size again
  for (let i = 0; !out && i < ALL_SCALES.length; i++) out = place(vw, vh, R, ALL_SCALES[i], false, withMirrors);
  // a view smaller than anything this was made for: what still fits
  if (!out) out = place(vw, vh, R, 0.1, false, false) || { rear: null, left: null, right: null, map: null, pdc: null };
  const boxes = [out.rear, out.left, out.right, out.map, out.pdc, R].filter(Boolean);
  out.free = freeRoom(vw, vh, boxes);
  out.reserve = R;
  return out;
}

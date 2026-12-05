// The headset view: the cockpit's own parts as meshes. The steering wheel on
// its column, the seats, the cases of the screens, the hands, and the mirror
// housings with their lamps. Pure functions, no DOM and no WebGL.
//
// A mesh is a flat list of numbers in the renderer's vertex format (fpv.js):
// position, normal, colour, glow, ten numbers a vertex, three vertices a
// triangle, counter-clockwise seen from outside. Faces are flat: a face's
// normal comes from its corners. `C` is the renderer's palette: colours as
// [r, g, b] from 0 to 1, by name.
import * as F from './fpv-math.js';
import * as V from './vr-math.js';

export const STRIDE = 10;
export const HAND_R = 0.04; // a hand is a ball 8 cm across
export const LIP = 0.003; // a mirror housing's edge stands this far proud of its glass
export const HOUSING = {
  rear: { rim: 0.008, deep: 0.028, taper: 0.9 },
  left: { rim: 0.012, deep: 0.07, taper: 0.8 },
  right: { rim: 0.012, deep: 0.07, taper: 0.8 },
};
export const CASE = { side: 0.006, top: 0.004, deep: 0.02, gap: 0.002 }; // round a screen, and behind it
export const SEAT = { below: 0.7, shoulder: 0.22, half: 0.23, ahead: 0.3, behind: 0.1, thick: 0.1, lean: 0.14 };
export const ARM_IN = 0.025; // a door mirror's arm ends this far inside the plane of the car's side

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
function unit(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

// ---------------------------------------------------------------- faces
// The same few shapes the renderer builds its world from.

function tri(m, a, b, c, col, glow = 0) {
  const n = unit(cross(sub(b, a), sub(c, a)));
  for (const p of [a, b, c]) m.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], glow);
}

function quad(m, a, b, c, d, col, glow = 0) {
  const n = unit(cross(sub(c, a), sub(d, b)));
  for (const p of [a, b, c, a, c, d]) m.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], glow);
}

// A flat convex polygon, turned to face `out`.
function facing(m, pts, out, col, glow = 0) {
  const n = cross(sub(pts[1], pts[0]), sub(pts[2], pts[0]));
  const list = dot(n, out) < 0 ? pts.slice().reverse() : pts;
  for (let i = 1; i + 1 < list.length; i++) tri(m, list[0], list[i], list[i + 1], col, glow);
}

const FACES = [
  [0, 3, 2, 1, 'bottom'],
  [4, 5, 6, 7, 'top'],
  [0, 1, 5, 4, 'ny'],
  [1, 2, 6, 5, 'px'],
  [2, 3, 7, 6, 'py'],
  [3, 0, 4, 7, 'nx'],
];

// Six faces from eight corners: 0-3 the bottom, counter-clockwise seen from
// above, 4-7 the top above them. `paint` is a colour, an object of colours by
// face (bottom, top, nx, px, ny, py, side) or a function of the face's name;
// a face without a colour is left out.
function hexa(m, c, paint, glow = 0) {
  for (const [a, b, d, e, name] of FACES) {
    let col = paint;
    if (typeof paint === 'function') col = paint(name);
    else if (!Array.isArray(paint)) col = paint[name] || paint.side;
    if (!col) continue;
    quad(m, c[a], c[b], c[d], c[e], col, glow);
  }
}

function box(m, x0, y0, z0, x1, y1, z1, paint, glow = 0) {
  hexa(m, [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], paint, glow);
}

// A mesh built in a frame of its own, moved into another by the matrix T
// (4 x 4, column-major, a turn and a shift). Appended to `m`.
function moved(m, part, T) {
  for (let i = 0; i < part.length; i += STRIDE) {
    const x = part[i];
    const y = part[i + 1];
    const z = part[i + 2];
    const nx = part[i + 3];
    const ny = part[i + 4];
    const nz = part[i + 5];
    m.push(
      T[0] * x + T[4] * y + T[8] * z + T[12],
      T[1] * x + T[5] * y + T[9] * z + T[13],
      T[2] * x + T[6] * y + T[10] * z + T[14],
      T[0] * nx + T[4] * ny + T[8] * nz,
      T[1] * nx + T[5] * ny + T[9] * nz,
      T[2] * nx + T[6] * ny + T[10] * nz,
      part[i + 6],
      part[i + 7],
      part[i + 8],
      part[i + 9]
    );
  }
  return m;
}

// A straight bar of `sides` flats round the z axis, from z0 to z1, closed at both ends.
function prism(m, radius, z0, z1, sides, paint, turn = 0) {
  const at = (i, z) => {
    const a = turn + (2 * Math.PI * i) / sides;
    return [radius * Math.cos(a), radius * Math.sin(a), z];
  };
  const low = [];
  const high = [];
  for (let i = 0; i < sides; i++) {
    low.push(at(i, z0));
    high.push(at(i, z1));
    const mid = turn + (2 * Math.PI * (i + 0.5)) / sides;
    facing(m, [at(i, z0), at(i + 1, z0), at(i + 1, z1), at(i, z1)], [Math.cos(mid), Math.sin(mid), 0], paint.side);
  }
  if (paint.top) facing(m, high, [0, 0, 1], paint.top);
  if (paint.bottom) facing(m, low, [0, 0, -1], paint.bottom);
}

// ---------------------------------------------------------------- the wheel

const RIM_STEPS = 24;
const TUBE_SIDES = 6;
export const WHEEL_MARK = 7 * (Math.PI / 180); // the marker at 12 o'clock reaches this far either way

// A stretch of a ring round the z axis: the circle of radius R, in a tube of radius r.
function ring(m, R, r, a0, a1, steps, col, glow = 0) {
  const at = (a, b) => [(R + r * Math.cos(b)) * Math.cos(a), (R + r * Math.cos(b)) * Math.sin(a), r * Math.sin(b)];
  for (let i = 0; i < steps; i++) {
    const p = a0 + ((a1 - a0) * i) / steps;
    const q = a0 + ((a1 - a0) * (i + 1)) / steps;
    for (let j = 0; j < TUBE_SIDES; j++) {
      const s = (2 * Math.PI * j) / TUBE_SIDES;
      const t = (2 * Math.PI * (j + 1)) / TUBE_SIDES;
      const am = (p + q) / 2;
      const bm = (s + t) / 2;
      facing(m, [at(p, s), at(q, s), at(q, t), at(p, t)], [Math.cos(bm) * Math.cos(am), Math.cos(bm) * Math.sin(am), Math.sin(bm)], col, glow);
    }
  }
}

// The steering wheel in its own frame (V.wheelMatrix puts it in the car): x
// towards 12 o'clock, y towards 9 o'clock, z along the column towards the
// driver, the rim's circle in z = 0 round the origin. Two meshes: the rim,
// which the renderer lights up when a hand may take it, and the rest: three
// spokes, the hub, and a bright marker at 12 o'clock that shows how far the
// wheel is turned.
export function steeringWheel(C) {
  const R = V.WHEEL.radius;
  const r = V.WHEEL.tube / 2;
  // lighter than the dashboard behind it, or the rim would not show against it
  const grip = mix(C.tyre, C.glint, 0.3);
  const metal = mix(C.trim, C.glint, 0.42);
  const pad = mix(C.trim, C.glint, 0.2);
  const rim = [];
  ring(rim, R, r, 0, 2 * Math.PI, RIM_STEPS, grip);
  const rest = [];
  ring(rest, R, r * 1.12, -WHEEL_MARK, WHEEL_MARK, 2, C.paint, 0.7);
  // spokes to 3, 9 and 6 o'clock, a little behind the rim's plane
  for (const a of [-Math.PI / 2, Math.PI / 2, Math.PI]) {
    const u = [Math.cos(a), Math.sin(a), 0];
    const v = [-Math.sin(a), Math.cos(a), 0];
    const at = (along, across, z) => [u[0] * along + v[0] * across, u[1] * along + v[1] * across, z];
    const r0 = 0.03;
    const r1 = R - 0.004;
    const z0 = -0.012;
    const z1 = -0.001;
    hexa(rest, [at(r0, -0.026, z0), at(r1, -0.017, z0), at(r1, 0.017, z0), at(r0, 0.026, z0), at(r0, -0.026, z1), at(r1, -0.017, z1), at(r1, 0.017, z1), at(r0, 0.026, z1)], metal);
  }
  prism(rest, 0.048, -0.02, 0.008, 8, { side: pad, top: mix(pad, C.glint, 0.1), bottom: pad }, Math.PI / 8);
  return { rim, rest };
}

// ---------------------------------------------------------------- the cabin

// What stands still in the cockpit, in the car frame: the steering column
// from the wheel's hub into the dashboard, the driver's and the passenger's
// seat, and the case of the driver display.
export function cabin(car, seat, C) {
  const m = [];
  column(m, car, seat, C);
  seats(m, car, seat, C);
  screenCase(m, car, V.screenFrame(car, seat, 'display'), C);
  return m;
}

// The steering column: from just behind the hub, down its rake, to four
// centimetres inside the dashboard. Appended to `m`, in the car frame.
export function column(m, car, seat, C) {
  const sh = F.carShape(car);
  const frame = V.wheelFrame(car, seat);
  const rake = Math.hypot(frame.axis[0], frame.axis[1]) || 1;
  const reach = Math.max(0.05, (sh.dashX + 0.04 - frame.hub[0]) / rake);
  const part = [];
  const dark = mix(C.trim, C.glint, 0.1);
  prism(part, 0.03, -reach, -0.018, 6, { side: dark, top: dark });
  return moved(m, part, V.wheelMatrix(new Float64Array(16), frame, 0));
}

// Where the two seats are, for a car and its driver's side: null when the
// cabin is too short for one. Each seat: { y (its centre line), half (its
// half width), top (of the cushion), z0 (its underside: the floor it stands
// on), x0, x1 (the cushion's back and front), shoulder (the backrest's top),
// back (the backrest's rearmost x) }.
export function seatPlan(car, seat) {
  const sh = F.carShape(car);
  const e = F.eyeLocal(car, seat);
  const inner = sh.halfW - 0.06; // the doors' inner faces
  const half = Math.min(SEAT.half, inner - 0.02 - Math.abs(e.y));
  const top = Math.max(sh.floorZ + 0.04, e.z - SEAT.below);
  const shoulder = e.z - SEAT.shoulder;
  // the backrest leans back from the cushion to the shoulders
  const back = e.x - SEAT.behind - SEAT.lean - SEAT.thick;
  if (half < 0.12 || back < sh.deckX + 0.03 || shoulder < top + 0.15) return null;
  const one = (y) => ({ y, half, top, z0: sh.floorZ, x0: e.x - SEAT.behind - 0.05, x1: Math.min(e.x + SEAT.ahead, sh.dashX - 0.02), shoulder, back });
  const list = [one(e.y)];
  // the passenger's, where the car is wide enough for two
  if (Math.abs(e.y) >= half + 0.02) list.push(one(-e.y));
  return list;
}

// The seats: a cushion and a backrest each. Appended to `m`, in the car frame.
export function seats(m, car, seat, C) {
  const plan = seatPlan(car, seat);
  if (!plan) return m;
  const e = F.eyeLocal(car, seat);
  const cloth = mix(C.trim, C.liner, 0.3);
  const side = mix(C.trim, C.liner, 0.12);
  const paint = { top: cloth, px: cloth, side, bottom: side };
  for (const s of plan) {
    const y0 = s.y - s.half;
    const y1 = s.y + s.half;
    // the cushion, a little higher at its front
    hexa(m, [[s.x0, y0, s.z0], [s.x1, y0, s.z0], [s.x1, y1, s.z0], [s.x0, y1, s.z0], [s.x0, y0, s.top], [s.x1, y0, s.top + 0.02], [s.x1, y1, s.top + 0.02], [s.x0, y1, s.top]], paint);
    // the backrest, from the cushion up to the shoulders, leaning back
    const foot = e.x - SEAT.behind;
    const head = foot - SEAT.lean;
    hexa(m, [[foot - SEAT.thick, y0 + 0.02, s.top], [foot, y0 + 0.02, s.top], [foot, y1 - 0.02, s.top], [foot - SEAT.thick, y1 - 0.02, s.top], [head - SEAT.thick, y0 + 0.04, s.shoulder], [head, y0 + 0.04, s.shoulder], [head, y1 - 0.04, s.shoulder], [head - SEAT.thick, y1 - 0.04, s.shoulder]], paint);
  }
  return m;
}

// The case of a screen that stands on the dashboard (V.screenFrame): a thin
// box behind the picture, showing as an edge round it, on a foot that goes
// down into the dashboard's top. Appended to `m`, in the car frame.
export function screenCase(m, car, sf, C) {
  const part = [];
  const a = sf.w / 2 + CASE.side;
  const top = sf.h / 2 + CASE.top;
  const bottom = -(sf.h / 2 + CASE.side);
  const edge = mix(C.mirror, C.glint, 0.1);
  const paint = { top: edge, side: C.mirror };
  box(part, -a, bottom, -CASE.gap - CASE.deep, a, top, -CASE.gap, paint);
  // the foot: down the screen's own slope until it is a centimetre inside the dashboard
  const low = sf.c[2] + sf.ey[2] * bottom; // the height of the case's lower edge
  const need = (low - (V.dashTop(car, sf.c[0]) - 0.012)) / Math.max(0.3, sf.ey[2]);
  if (need > 0.004) box(part, -Math.min(0.05, a), bottom - need, -CASE.gap - CASE.deep, Math.min(0.05, a), bottom, -CASE.gap - 0.004, C.mirror);
  return moved(m, part, sf.T);
}

// ---------------------------------------------------------------- the hands

// A hand: a ball of 80 flat faces round the origin.
export function ball(colour, glow = 0, radius = HAND_R) {
  const t = (1 + Math.sqrt(5)) / 2;
  const corners = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(unit);
  const faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const m = [];
  const on = (p) => [p[0] * radius, p[1] * radius, p[2] * radius];
  const face = (a, b, c) => facing(m, [on(a), on(b), on(c)], [a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]], colour, glow);
  for (const [i, j, k] of faces) {
    const a = corners[i];
    const b = corners[j];
    const c = corners[k];
    const ab = unit(mix(a, b, 0.5));
    const bc = unit(mix(b, c, 0.5));
    const ca = unit(mix(c, a, 0.5));
    face(a, ab, ca);
    face(b, bc, ab);
    face(c, ca, bc);
    face(ab, bc, ca);
  }
  return m;
}

// ---------------------------------------------------------------- mirrors

// A mirror's housing in the mirror's own frame: the glass lies in z = 0 and
// looks along +z; the shell reaches back from it. Beside the glass it carries
// the lamps' strip (V.lampLayout). A door mirror's has an arm to the door, the
// interior one a stem up to the roof. It turns with the glass when the
// mirror dips. spec: the mirror, as V.mirrorSetup gives it.
export function housing(spec, lamps, C) {
  const out = [];
  const { rim, deep, taper } = HOUSING[spec.key];
  const a = spec.w / 2;
  const b = spec.h / 2;
  const door = spec.key !== 'rear';
  // the front's outline: the rim round the glass, and the lamps beside it
  const x0 = Math.min(-(a + rim), lamps.strip.x0);
  const x1 = Math.max(a + rim, lamps.strip.x1);
  const y0 = Math.min(-(b + rim), lamps.strip.y0);
  const y1 = Math.max(b + rim, lamps.strip.y1);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const bx = (x) => cx + (x - cx) * taper;
  const by = (y) => cy + (y - cy) * taper;
  const cap = door ? C.car : C.mirror; // the cap in the car's colour, as on most cars
  const edge = mix(C.mirror, C.glint, 0.06);
  hexa(out, [[bx(x0), by(y0), -deep], [bx(x1), by(y0), -deep], [bx(x1), by(y1), -deep], [bx(x0), by(y1), -deep], [x0, y0, LIP], [x1, y0, LIP], [x1, y1, LIP], [x0, y1, LIP]], (name) => (name === 'top' ? null : cap));
  // the edge round the glass, and its inner sides down to the glass
  const strip = (ax, ay, px, py) => quad(out, [ax, ay, LIP], [px, ay, LIP], [px, py, LIP], [ax, py, LIP], edge);
  strip(x0, y0, x1, -b);
  strip(x0, b, x1, y1);
  strip(x0, -b, -a, b);
  strip(a, -b, x1, b);
  facing(out, [[-a, -b, 0], [a, -b, 0], [a, -b, LIP], [-a, -b, LIP]], [0, 1, 0], edge);
  facing(out, [[-a, b, 0], [a, b, 0], [a, b, LIP], [-a, b, LIP]], [0, -1, 0], edge);
  facing(out, [[-a, -b, 0], [-a, b, 0], [-a, b, LIP], [-a, -b, LIP]], [1, 0, 0], edge);
  facing(out, [[a, -b, 0], [a, b, 0], [a, b, LIP], [a, -b, LIP]], [-1, 0, 0], edge);
  if (door) {
    // from inside the shell to a little way past the plane of the car's side
    const s = spec.inboard;
    const from = s * (Math.max(Math.abs(x0), Math.abs(x1)) - 0.03);
    const to = s * (a + lamps.room + ARM_IN);
    box(out, Math.min(from, to), -0.045, -deep + 0.012, Math.max(from, to), 0.015, -0.01, C.mirror);
  } else box(out, -0.014, y1 - 0.006, -deep + 0.004, 0.014, y1 + 0.085, -0.006, C.mirror);
  return out;
}

// The three lamps of a housing, dark: one square each, six vertices, in the
// order they light (V.lampLayout). The renderer draws the lit ones in the
// zone's colour instead.
export function lampQuads(lamps, C) {
  const out = [];
  const off = mix(C.mirror, C.glint, 0.16);
  const w = lamps.w / 2;
  const h = lamps.h / 2;
  const z = LIP + 0.001;
  for (const [x, y] of lamps.spots) quad(out, [x - w, y - h, z], [x + w, y - h, z], [x + w, y + h, z], [x - w, y + h, z], off);
  return out;
}

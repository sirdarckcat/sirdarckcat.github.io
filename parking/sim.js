// Parking turn-around simulator: simulation kernel.
// Pure functions, no DOM. Units: metres, radians, seconds.
//
// World frame: x to the right, y "into" the garage. The garage interior is the
// rectangle [-W/2, W/2] x [0, D]. The door is a gap in the wall y = 0. The
// approach lane has the door's width and runs from y = 0 down to y = -laneLen,
// where an end line closes the world.
//
// Car frame: origin at the centre of the rear axle, +x forward, +y left.
// A pose is {x, y, th}: rear-axle centre and heading, counter-clockwise from
// world +x. A steering angle > 0 steers left: the car turns counter-clockwise
// when it drives forward. Steering angles are those of the single virtual
// front wheel of the kinematic bicycle model.

export const DEG = Math.PI / 180;

export const START_GAP = 0.5; // front bumper to door line at the start
export const LANE_TAIL = 1.5; // lane left behind the rear bumper at the start
export const GOAL_TOL = 30 * DEG; // how far from "straight out" still counts
export const MIN_OVERHANG = 0.1;
export const MAX_OBSTACLES = 24;
const CONTACT_RESET = 0.05; // metres to move before a new touch counts as a new bump
const CRAWL = 0.05; // slowest approach speed when a travel limit is set
const MAX_SLICE = 0.01; // farthest any point of the body moves between two collision checks

export const DEFAULTS = {
  maxSpeed: 1.5, // m/s, manoeuvring pace
  steerRate: 45 * DEG, // rad/s at the road wheel
  accel: 2.5, // m/s^2
  brake: 5.0, // m/s^2
};

export const LIMITS = {
  garage: {
    width: [2, 50],
    depth: [2, 50],
    doorWidth: [1, 50],
  },
  car: {
    length: [2, 12],
    width: [1, 3],
    wheelbase: [1, 11.8],
    frontOverhang: [MIN_OVERHANG, 5],
    maxSteerDeg: [5, 60],
    margin: [0, 0.5],
  },
  obstacle: { size: [0.1, 12] },
};

export const CAR_PRESETS = [
  { id: 'city', name: 'City car', length: 3.6, width: 1.65, wheelbase: 2.35, frontOverhang: 0.7, maxSteerDeg: 36 },
  { id: 'compact', name: 'Compact hatchback', length: 4.28, width: 1.79, wheelbase: 2.62, frontOverhang: 0.88, maxSteerDeg: 34 },
  { id: 'sedan', name: 'Mid-size sedan', length: 4.8, width: 1.85, wheelbase: 2.85, frontOverhang: 0.95, maxSteerDeg: 34 },
  { id: 'suv', name: 'Large SUV', length: 5.0, width: 2.0, wheelbase: 2.95, frontOverhang: 0.95, maxSteerDeg: 34 },
  { id: 'van', name: 'Delivery van', length: 5.4, width: 2.0, wheelbase: 3.3, frontOverhang: 0.95, maxSteerDeg: 35 },
  { id: 'pickup', name: 'Full-size pickup', length: 5.9, width: 2.05, wheelbase: 3.7, frontOverhang: 0.98, maxSteerDeg: 35 },
];

export const GARAGE_PRESETS = [
  { id: 'double', name: 'Double garage', width: 6.0, depth: 6.0, doorWidth: 2.6, doorOffset: 0, obstacles: [] },
  { id: 'triple', name: 'Triple garage', width: 9.0, depth: 6.0, doorWidth: 2.6, doorOffset: 0, obstacles: [] },
  { id: 'yard', name: 'Courtyard', width: 9.0, depth: 8.0, doorWidth: 3.0, doorOffset: 0, obstacles: [] },
  { id: 'side-door', name: 'Side-door garage', width: 7.5, depth: 5.5, doorWidth: 2.5, doorOffset: -2.5, obstacles: [] },
  {
    id: 'hall',
    name: 'Hall with pillars',
    width: 12.0,
    depth: 8.0,
    doorWidth: 3.0,
    doorOffset: -3.5,
    obstacles: [
      { kind: 'pillar', x: -1.5, y: 4.0, w: 0.4, h: 0.4, rot: 0 },
      { kind: 'pillar', x: 3.0, y: 4.0, w: 0.4, h: 0.4, rot: 0 },
      { kind: 'car', x: 4.9, y: 2.3, w: 1.8, h: 4.4, rot: 0 },
    ],
  },
  { id: 'narrow', name: 'Long narrow garage', width: 4.2, depth: 9.0, doorWidth: 2.5, doorOffset: 0, obstacles: [] },
];

export const DEFAULT_CAR = CAR_PRESETS[1];
export const DEFAULT_GARAGE = GARAGE_PRESETS[0];
// The garage the page opens with: roomy enough for a five-point turn in the default car.
export const START_GARAGE = GARAGE_PRESETS[1];

// ---------------------------------------------------------------- helpers

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function num(v, fallback) {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

function r4(v) {
  return Math.round(v * 1e4) / 1e4;
}

function approach(v, target, maxDelta) {
  if (v < target) return Math.min(target, v + maxDelta);
  if (v > target) return Math.max(target, v - maxDelta);
  return v;
}

// Smallest signed difference a - b, in (-PI, PI].
export function angleDiff(a, b) {
  let d = (a - b) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  else if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

// ---------------------------------------------------------- normalisation

// Returns a complete, self-consistent car: every field finite and in range,
// plus derived fields (rearOverhang, maxSteer in radians, track). Idempotent.
export function normalizeCar(car = {}) {
  if (!car || typeof car !== 'object') car = {};
  const L = LIMITS.car;
  const length = r4(clamp(num(car.length, DEFAULT_CAR.length), L.length[0], L.length[1]));
  const width = r4(clamp(num(car.width, DEFAULT_CAR.width), L.width[0], L.width[1]));
  const wheelbase = r4(clamp(num(car.wheelbase, 0.61 * length), L.wheelbase[0], length - 2 * MIN_OVERHANG));
  const frontOverhang = r4(
    clamp(
      num(car.frontOverhang, 0.45 * (length - wheelbase)),
      MIN_OVERHANG,
      Math.max(MIN_OVERHANG, Math.min(L.frontOverhang[1], length - wheelbase - MIN_OVERHANG))
    )
  );
  const maxSteerDeg = r4(clamp(num(car.maxSteerDeg, DEFAULT_CAR.maxSteerDeg), L.maxSteerDeg[0], L.maxSteerDeg[1]));
  const margin = r4(clamp(num(car.margin, 0), L.margin[0], L.margin[1]));
  return {
    length,
    width,
    wheelbase,
    frontOverhang,
    maxSteerDeg,
    margin,
    rearOverhang: r4(length - wheelbase - frontOverhang),
    maxSteer: maxSteerDeg * DEG,
    track: Math.max(0.6 * width, width - 0.25),
  };
}

function isNormalCar(car) {
  return car && typeof car.rearOverhang === 'number' && typeof car.maxSteer === 'number' && typeof car.track === 'number';
}

function normalizeObstacle(o, hw, depth) {
  const S = LIMITS.obstacle.size;
  return {
    kind: typeof o.kind === 'string' ? o.kind : 'box',
    x: r4(clamp(num(o.x, 0), -hw, hw)),
    y: r4(clamp(num(o.y, depth / 2), 0, depth)),
    w: r4(clamp(num(o.w, 0.4), S[0], S[1])),
    h: r4(clamp(num(o.h, 0.4), S[0], S[1])),
    // whole turns are dropped, so a huge angle cannot overflow
    rot: r4(num(o.rot, 0) % 360) % 360,
  };
}

// Returns a complete, self-consistent garage. doorOffset is the x of the door
// centre (0 = centred). Obstacles are rectangles {kind, x, y, w, h, rot}:
// centre (x, y), size w along x and h along y before rotating by rot degrees.
// Idempotent.
export function normalizeGarage(garage = {}) {
  if (!garage || typeof garage !== 'object') garage = {};
  const L = LIMITS.garage;
  const width = r4(clamp(num(garage.width, DEFAULT_GARAGE.width), L.width[0], L.width[1]));
  const depth = r4(clamp(num(garage.depth, DEFAULT_GARAGE.depth), L.depth[0], L.depth[1]));
  const doorWidth = r4(clamp(num(garage.doorWidth, DEFAULT_GARAGE.doorWidth), L.doorWidth[0], width));
  // rounded down to the 0.1 mm grid, so the rounded offset keeps the door in the wall
  const maxOffset = Math.max(0, Math.floor((width - doorWidth) * 5e3 + 1e-6) / 1e4);
  const doorOffset = r4(clamp(num(garage.doorOffset, 0), -maxOffset, maxOffset));
  const list = Array.isArray(garage.obstacles) ? garage.obstacles.slice(0, MAX_OBSTACLES) : [];
  const obstacles = list.filter((o) => o && typeof o === 'object').map((o) => normalizeObstacle(o, width / 2, depth));
  return { width, depth, doorWidth, doorOffset, obstacles };
}

// Corner points of an obstacle rectangle as a flat array [x0, y0, x1, y1, ...].
export function obstaclePoly(o) {
  const c = Math.cos(o.rot * DEG);
  const s = Math.sin(o.rot * DEG);
  const hw = o.w / 2;
  const hh = o.h / 2;
  const pts = [-hw, -hh, hw, -hh, hw, hh, -hw, hh];
  const out = new Array(8);
  for (let i = 0; i < 8; i += 2) {
    out[i] = o.x + pts[i] * c - pts[i + 1] * s;
    out[i + 1] = o.y + pts[i] * s + pts[i + 1] * c;
  }
  return out;
}

// ------------------------------------------------------------ turn geometry

// Radii of the tightest turn, measured from the turning centre.
// rMin: rear-axle centre. rInner: the innermost body point. rOuterFront: the
// outer front body corner (half the wall-to-wall turning circle).
export function turnInfo(car) {
  const c = isNormalCar(car) ? car : normalizeCar(car);
  const rMin = c.wheelbase / Math.tan(c.maxSteer);
  const hw = c.width / 2;
  const rOuterFront = Math.hypot(rMin + hw, c.wheelbase + c.frontOverhang);
  const rOuterRear = Math.hypot(rMin + hw, c.rearOverhang);
  const rInner = Math.max(0, rMin - hw);
  return {
    rMin,
    rInner,
    rOuterFront,
    rOuterRear,
    curbToCurb: 2 * Math.hypot(rMin + hw, c.wheelbase),
    wallToWall: 2 * Math.max(rOuterFront, rOuterRear),
    sweptWidth: Math.max(rOuterFront, rOuterRear) - rInner,
  };
}

// Largest steering angle (degrees) that gives a kerb-to-kerb turning circle of
// the given diameter. Inverse of turnInfo(car).curbToCurb; result is clamped
// to the allowed steering range.
export function steerFromTurningCircle(diameter, car) {
  const c = isNormalCar(car) ? car : normalizeCar(car);
  const L = LIMITS.car.maxSteerDeg;
  const rc = num(diameter, 0) / 2;
  if (!(rc > c.wheelbase)) return L[1];
  const rMin = Math.sqrt(rc * rc - c.wheelbase * c.wheelbase) - c.width / 2;
  if (!(rMin > 0)) return L[1];
  return clamp(Math.atan2(c.wheelbase, rMin) / DEG, L[0], L[1]);
}

// Ackermann angles of the two front wheels for a bicycle-model steering angle.
export function wheelAngles(steer, car) {
  if (Math.abs(steer) < 1e-6) return { left: steer, right: steer };
  const r = car.wheelbase / Math.tan(steer); // signed: > 0 turns left
  const h = car.track / 2;
  if (r > 0) return { left: Math.atan2(car.wheelbase, r - h), right: Math.atan2(car.wheelbase, r + h) };
  return { left: -Math.atan2(car.wheelbase, h - r), right: -Math.atan2(car.wheelbase, -h - r) };
}

// --------------------------------------------------------------- kinematics

// Moves the rear axle a signed distance ds along the circular arc set by the
// steering angle. Exact for the kinematic bicycle model. The heading is not
// wrapped.
export function stepPose(pose, steer, ds, wheelbase) {
  const k = Math.tan(steer) / wheelbase;
  const dth = ds * k;
  // The arc as its chord: no cancellation, however small the curvature.
  const half = dth / 2;
  const chord = Math.abs(half) < 1e-9 ? ds : (ds * Math.sin(half)) / half;
  const mid = pose.th + half;
  return { x: pose.x + chord * Math.cos(mid), y: pose.y + chord * Math.sin(mid), th: pose.th + dth };
}

// n + 1 poses evenly spaced along the arc from pose to stepPose(pose, steer, ds).
export function arcPoses(pose, steer, wheelbase, ds, n) {
  const out = [];
  const count = Math.max(1, n | 0);
  for (let i = 0; i <= count; i++) out.push(stepPose(pose, steer, (ds * i) / count, wheelbase));
  return out;
}

// Body corners in world coordinates: [front-left, front-right, rear-right,
// rear-left], each {x, y}. margin grows the rectangle on every side.
export function carCorners(pose, car, margin = 0) {
  const c = Math.cos(pose.th);
  const s = Math.sin(pose.th);
  const xf = car.wheelbase + car.frontOverhang + margin;
  const xr = -car.rearOverhang - margin;
  const yl = car.width / 2 + margin;
  const p = (lx, ly) => ({ x: pose.x + lx * c - ly * s, y: pose.y + lx * s + ly * c });
  return [p(xf, yl), p(xf, -yl), p(xr, -yl), p(xr, yl)];
}

// ----------------------------------------------------------------- world

// Builds the static world for a garage and a car. The car matters because the
// lane length and the start pose depend on its size.
export function buildWorld(garage, car) {
  const g = normalizeGarage(garage);
  const c = isNormalCar(car) ? car : normalizeCar(car);
  const hw = g.width / 2;
  const d = g.depth;
  const x0 = g.doorOffset - g.doorWidth / 2;
  const x1 = g.doorOffset + g.doorWidth / 2;
  const laneLen = r4(START_GAP + c.length + LANE_TAIL);
  const walls = [];
  const add = (ax, ay, bx, by, kind) => {
    if (Math.hypot(bx - ax, by - ay) > 1e-6) walls.push({ ax, ay, bx, by, kind });
  };
  add(-hw, 0, -hw, d, 'wall');
  add(-hw, d, hw, d, 'wall');
  add(hw, d, hw, 0, 'wall');
  add(-hw, 0, x0, 0, 'wall');
  add(x1, 0, hw, 0, 'wall');
  add(x0, 0, x0, -laneLen, 'lane');
  add(x1, 0, x1, -laneLen, 'lane');
  add(x0, -laneLen, x1, -laneLen, 'end');
  const world = {
    garage: g,
    walls,
    obstacles: g.obstacles.map((o) => ({ ...o, poly: obstaclePoly(o) })),
    door: { x0, x1, cx: g.doorOffset, width: g.doorWidth },
    laneLen,
    bounds: { minX: -hw, maxX: hw, minY: -laneLen, maxY: d },
    start: { x: g.doorOffset, y: -(START_GAP + c.wheelbase + c.frontOverhang), th: Math.PI / 2 },
    startBlocked: false,
  };
  world.startBlocked = collides(world, c, world.start);
  return world;
}

// Where the last segment that hit a box runs through it: the middle of the
// clipped stretch, as a share of the segment from a to b.
let clipMid = 0;

// Liang-Barsky clip of a segment against an axis-aligned box. Touching counts.
function segHitsBox(ax, ay, bx, by, minX, minY, maxX, maxY) {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  for (let i = 0; i < 4; i++) {
    let p;
    let q;
    if (i === 0) {
      p = -dx;
      q = ax - minX;
    } else if (i === 1) {
      p = dx;
      q = maxX - ax;
    } else if (i === 2) {
      p = -dy;
      q = ay - minY;
    } else {
      p = dy;
      q = maxY - ay;
    }
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  clipMid = (t0 + t1) / 2;
  return true;
}

function pointInPoly(px, py, poly) {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = poly[i];
    const yi = poly[i + 1];
    const xj = poly[j];
    const yj = poly[j + 1];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inFreeRegion(world, x, y, skipEnd) {
  const b = world.bounds;
  const e = 1e-9;
  if (y >= 0) return y <= b.maxY + e && x >= b.minX - e && x <= b.maxX + e;
  return (skipEnd || y >= b.minY - e) && x >= world.door.x0 - e && x <= world.door.x1 + e;
}

// True when the car body, grown by car.margin + extra on every side, touches
// or crosses a wall, the lane end or an obstacle, or has left the world.
// skipEnd leaves the lane end line out, to tell a real wall from the edge of
// the world.
export function collides(world, car, pose, extra = 0, skipEnd = false) {
  const m = car.margin + extra;
  const minX = -car.rearOverhang - m;
  const maxX = car.wheelbase + car.frontOverhang + m;
  const maxY = car.width / 2 + m;
  const minY = -maxY;
  const c = Math.cos(pose.th);
  const s = Math.sin(pose.th);
  const px = pose.x;
  const py = pose.y;
  const walls = world.walls;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (skipEnd && w.kind === 'end') continue;
    const ax = w.ax - px;
    const ay = w.ay - py;
    const bx = w.bx - px;
    const by = w.by - py;
    if (segHitsBox(ax * c + ay * s, ay * c - ax * s, bx * c + by * s, by * c - bx * s, minX, minY, maxX, maxY)) return true;
  }
  const obstacles = world.obstacles;
  for (let i = 0; i < obstacles.length; i++) {
    const poly = obstacles[i].poly;
    const n = poly.length;
    for (let k = 0, j = n - 2; k < n; j = k, k += 2) {
      const ax = poly[j] - px;
      const ay = poly[j + 1] - py;
      const bx = poly[k] - px;
      const by = poly[k + 1] - py;
      if (segHitsBox(ax * c + ay * s, ay * c - ax * s, bx * c + by * s, by * c - bx * s, minX, minY, maxX, maxY)) return true;
    }
    if (pointInPoly(px, py, poly)) return true;
  }
  return !inFreeRegion(world, px, py, skipEnd);
}

function pointSegClosest(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0;
  return { x: ax + t * dx, y: ay + t * dy };
}

// Closest approach between the bare car body (no margin) and the nearest wall
// or obstacle, ignoring the lane end line. Returns the distance (0 when
// touching or overlapping), the closest point on the car (cx, cy) and on the
// surroundings (ox, oy), and what was closest ('wall', 'lane' or 'obstacle').
export function clearance(world, car, pose) {
  const minX = -car.rearOverhang;
  const maxX = car.wheelbase + car.frontOverhang;
  const maxY = car.width / 2;
  const minY = -maxY;
  const c = Math.cos(pose.th);
  const s = Math.sin(pose.th);
  const best = { dist: Infinity, cx: pose.x, cy: pose.y, ox: pose.x, oy: pose.y, kind: null };
  let bcx = 0;
  let bcy = 0;
  let box = 0;
  let boy = 0;
  const consider = (d, lcx, lcy, lox, loy, kind) => {
    if (d < best.dist) {
      best.dist = d;
      best.kind = kind;
      bcx = lcx;
      bcy = lcy;
      box = lox;
      boy = loy;
    }
  };
  const corners = [minX, minY, maxX, minY, maxX, maxY, minX, maxY];
  const test = (wax, way, wbx, wby, kind) => {
    const ax0 = wax - pose.x;
    const ay0 = way - pose.y;
    const bx0 = wbx - pose.x;
    const by0 = wby - pose.y;
    const ax = ax0 * c + ay0 * s;
    const ay = ay0 * c - ax0 * s;
    const bx = bx0 * c + by0 * s;
    const by = by0 * c - bx0 * s;
    if (segHitsBox(ax, ay, bx, by, minX, minY, maxX, maxY)) {
      // a point of the wall that is inside the body
      const qx = ax + clipMid * (bx - ax);
      const qy = ay + clipMid * (by - ay);
      consider(0, qx, qy, qx, qy, kind);
      return;
    }
    for (let e = 0; e < 2; e++) {
      const qx = e === 0 ? ax : bx;
      const qy = e === 0 ? ay : by;
      const cxp = clamp(qx, minX, maxX);
      const cyp = clamp(qy, minY, maxY);
      consider(Math.hypot(qx - cxp, qy - cyp), cxp, cyp, qx, qy, kind);
    }
    for (let k = 0; k < 8; k += 2) {
      const q = pointSegClosest(corners[k], corners[k + 1], ax, ay, bx, by);
      consider(Math.hypot(q.x - corners[k], q.y - corners[k + 1]), corners[k], corners[k + 1], q.x, q.y, kind);
    }
  };
  for (const w of world.walls) if (w.kind !== 'end') test(w.ax, w.ay, w.bx, w.by, w.kind);
  for (const o of world.obstacles) {
    const poly = o.poly;
    for (let k = 0, j = poly.length - 2; k < poly.length; j = k, k += 2) test(poly[j], poly[j + 1], poly[k], poly[k + 1], 'obstacle');
    // a body wholly inside an obstacle crosses none of its edges
    if (pointInPoly(pose.x, pose.y, poly)) consider(0, 0, 0, 0, 0, 'obstacle');
  }
  if (best.kind !== null) {
    best.cx = pose.x + bcx * c - bcy * s;
    best.cy = pose.y + bcx * s + bcy * c;
    best.ox = pose.x + box * c - boy * s;
    best.oy = pose.y + box * s + boy * c;
  }
  return best;
}

// Where the body is relative to the door line y = 0, and how squarely it
// points out of the door (outward = 1 means straight out, -1 straight in).
export function poseStatus(car, pose) {
  const c = Math.cos(pose.th);
  const s = Math.sin(pose.th);
  const xf = car.wheelbase + car.frontOverhang;
  const xr = -car.rearOverhang;
  const hw = car.width / 2;
  const y1 = pose.y + xf * s + hw * c;
  const y2 = pose.y + xf * s - hw * c;
  const y3 = pose.y + xr * s - hw * c;
  const y4 = pose.y + xr * s + hw * c;
  const lo = Math.min(y1, y2, y3, y4);
  const hi = Math.max(y1, y2, y3, y4);
  return { inside: lo > 0, outside: hi < 0, outward: -s };
}

// The goal: the whole body is back outside the door and the nose points out.
export function isGoalPose(car, pose, tol = GOAL_TOL) {
  const st = poseStatus(car, pose);
  return st.outside && st.outward >= Math.cos(tol);
}

// ------------------------------------------------------------ simulation

// A fresh run: the car waits in the lane, nose towards the door. The state is
// a flat object, so {...state} is a complete snapshot.
export function createState(world) {
  const s = world.start;
  return {
    x: s.x,
    y: s.y,
    th: s.th, // unwrapped, so th - world.start.th is the total turn so far
    steer: 0, // road-wheel angle, rad
    v: 0, // signed speed of the rear axle, m/s
    t: 0, // seconds since the first movement
    dist: 0, // metres driven
    moves: 0, // stretches of driving in one direction (direction changes + 1)
    lastDir: 0, // direction of the latest movement: 1, -1, or 0 before any
    bumps: 0,
    contact: false, // resting against something after a bump
    sinceBump: 0,
    entered: false, // the whole body has been inside the garage
    backedOut: false, // back in the lane, but still facing in
    done: false,
    result: null, // 'success' once done
  };
}

// Advances the run by dt seconds.
// input: {
//   throttle  -1..1, share of maxSpeed; > 0 forward, < 0 reverse, 0 brakes
//   steer     wanted steering angle, rad; clamped to the car's lock
//   maxSpeed, steerRate, accel, brake   optional, see DEFAULTS
//   limit     optional: metres the car may still travel; it slows down and
//             stops exactly there
// }
// The steering moves towards the wanted angle at steerRate, also at rest.
// A step that would hit something is cut short just before contact and stops
// the car. Hitting a wall or an obstacle counts a bump; the lane end does not.
// Returns what happened in this step.
export function stepSim(state, world, car, input, dt) {
  const ev = { moved: false, newMove: false, bump: false, bumpSpeed: 0, success: false };
  if (state.done || !(dt > 0 && dt < Infinity)) return ev;
  const maxSpeed = Math.max(0, num(input.maxSpeed, DEFAULTS.maxSpeed));
  const steerRate = input.steerRate === Infinity ? Infinity : Math.max(0, num(input.steerRate, DEFAULTS.steerRate));
  const accel = Math.max(0.01, num(input.accel, DEFAULTS.accel));
  const brake = Math.max(0.01, num(input.brake, DEFAULTS.brake));

  const target = clamp(num(input.steer, 0), -car.maxSteer, car.maxSteer);
  state.steer = steerRate === Infinity ? target : approach(state.steer, target, steerRate * dt);

  let vt = clamp(num(input.throttle, 0), -1, 1) * maxSpeed;
  const limited = input.limit !== undefined && input.limit !== null && input.limit !== Infinity;
  let limit = Infinity;
  if (limited) {
    limit = Math.max(0, num(input.limit, 0));
    const cap = limit > 0 ? Math.max(CRAWL, Math.sqrt(2 * brake * limit)) : 0;
    vt = clamp(vt, -cap, cap);
  }
  let v = state.v;
  if (v !== 0 && (vt === 0 || vt > 0 !== v > 0)) v = approach(v, 0, brake * dt);
  else if (Math.abs(vt) < Math.abs(v)) v = approach(v, vt, brake * dt);
  else v = approach(v, vt, accel * dt);

  let ds = v * dt;
  if (limited && Math.abs(ds) >= limit) {
    ds = Math.sign(ds) * limit;
    v = 0;
  }
  if (ds !== 0) {
    // Check the step in slices so a long step cannot jump over something thin.
    // On an arc the far corners travel further than the rear axle: swing is
    // the fastest body point's travel per metre of rear axle.
    const wb = car.wheelbase;
    const k = Math.tan(state.steer) / wb;
    const far = Math.max(wb + car.frontOverhang, car.rearOverhang) + car.margin;
    const swing = Math.hypot(1 + Math.abs(k) * (car.width / 2 + car.margin), k * far);
    const slices = Math.max(1, Math.ceil((Math.abs(ds) * swing) / MAX_SLICE));
    let applied = ds;
    let hit = false;
    let solid = false;
    let lo = 0;
    let hi = 1;
    for (let i = 1; i <= slices; i++) {
      if (collides(world, car, stepPose(state, state.steer, (ds * i) / slices, wb))) {
        hit = true;
        lo = (i - 1) / slices;
        hi = i / slices;
        break;
      }
    }
    if (hit) {
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (collides(world, car, stepPose(state, state.steer, ds * mid, wb))) hi = mid;
        else lo = mid;
      }
      applied = ds * lo;
      // solid is false when the first thing in the way is the lane end
      solid = collides(world, car, stepPose(state, state.steer, ds * hi, wb), 0, true);
      if (solid) {
        // the way driven in this step counts towards leaving the last contact
        if (!state.contact || state.sinceBump + Math.abs(applied) >= CONTACT_RESET) {
          state.bumps++;
          ev.bump = true;
          ev.bumpSpeed = Math.abs(v);
        }
        state.contact = true;
        state.sinceBump = 0;
      }
      v = 0;
    }
    const next = applied !== 0 ? stepPose(state, state.steer, applied, wb) : null;
    const d = Math.abs(applied);
    if (next && d > 1e-9) {
      state.x = next.x;
      state.y = next.y;
      state.th = next.th;
      state.dist += d;
      ev.moved = true;
      const dir = applied > 0 ? 1 : -1;
      if (dir !== state.lastDir) {
        state.lastDir = dir;
        state.moves++;
        ev.newMove = true;
      }
      if (state.contact && !solid) {
        state.sinceBump += d;
        if (state.sinceBump >= CONTACT_RESET) state.contact = false;
      }
    }
  }
  state.v = v;
  if (state.moves > 0) state.t += dt;

  const st = poseStatus(car, state);
  if (st.inside) state.entered = true;
  state.backedOut = false;
  if (st.outside) {
    if (st.outward >= Math.cos(GOAL_TOL)) {
      state.done = true;
      state.result = 'success';
      state.v = 0;
      ev.success = true;
    } else if (state.entered && st.outward < 0) {
      state.backedOut = true;
    }
  }
  return ev;
}

// ------------------------------------------------------------- autopilot

// Drives a list of segments [{dir: 1 | -1, steer: rad, dist: metres > 0}] the
// way a careful driver would: stop, turn the wheel to the segment's angle,
// drive exactly its distance, stop. Because the wheel only turns at rest, the
// car follows the planned arcs exactly.
export function createAutopilot(segments, car) {
  const list = (segments || [])
    .filter((s) => s && s.dist > 1e-9)
    .map((s) => ({ dir: s.dir < 0 ? -1 : 1, steer: clamp(s.steer, -car.maxSteer, car.maxSteer), dist: s.dist }));
  return { segments: list, index: 0, remaining: list.length ? list[0].dist : 0, lastDist: null, done: list.length === 0 };
}

// Call once before every stepSim; returns the input for that step. Extra
// fields in opts (maxSpeed, steerRate, ...) are passed through.
export function autopilotInput(ap, state, opts = {}) {
  const idle = { ...opts, throttle: 0, steer: state.steer };
  if (ap.done) return idle;
  if (ap.lastDist !== null) ap.remaining -= state.dist - ap.lastDist;
  ap.lastDist = state.dist;
  if (ap.remaining <= 1e-9) {
    // still rolling within a nanometre of the end: stop here, do not coast on
    if (state.v !== 0) return { ...idle, limit: 0 };
    ap.index++;
    if (ap.index >= ap.segments.length) {
      ap.done = true;
      return idle;
    }
    ap.remaining = ap.segments[ap.index].dist;
  }
  const seg = ap.segments[ap.index];
  if (state.v === 0 && Math.abs(state.steer - seg.steer) > 1e-9) return { ...opts, throttle: 0, steer: seg.steer };
  return { ...opts, throttle: seg.dir, steer: seg.steer, limit: ap.remaining };
}

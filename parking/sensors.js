// Parking sensors: four in each bumper. Each looks out of the bumper through a
// cone, and straight out of its own stretch of bumper, and reports how far
// away the nearest surface there is: garage walls, lane kerbs, the lane end
// and the edges of obstacles.
// Pure functions, no DOM. Units: metres, radians, seconds.
//
// Sensor positions and aims are in the car frame (origin at the rear-axle
// centre, +x forward, +y left), like everything else in sim.js.
import { DEG, normalizeCar } from './sim.js';

export const TONE_DIST = 0.3; // metres: below this the beep becomes a steady tone

const CENTRE_Y = 0.17; // offsets from the centre line, as shares of the car's width
const CORNER_Y = 0.42;
// Corner sensors look this far outwards. At 40 degrees the outer edge of their
// cones just misses the kerbs of the opening lane for the default car, so it
// waits there in silence; a wider car, or one off the middle of the lane,
// hears them.
const CORNER_TURN = 40 * DEG;
const CENTRE_HALF = 32 * DEG; // half-angles of the detection cones
const CORNER_HALF = 25 * DEG;
const RANGE = { front: { centre: 1.0, corner: 0.6 }, rear: { centre: 1.5, corner: 0.6 } };
// A surface this close in front of a sensor's own stretch of bumper touches
// it and reads 0, whatever the cone says: a bumper resting flat on a wall
// would otherwise miss the wall by rounding, or read it a few millimetres off.
const TOUCH = 1e-3;
// A surface this far behind that stretch of bumper, inside the body, has gone
// through it (an obstacle dropped onto the car): it reads 0 too, where the
// cone, which only looks outwards, would not see it at all.
const BURIED = 0.1;
const BEEP_FAST = 0.12; // s between beeps at TONE_DIST
const BEEP_SLOW = 0.75; // s between beeps at the edge of the range
const NEAR = 0.6; // below this a beep is in the near zone

// The eight sensors in a fixed order: front left to right, then rear left to
// right. pan places each in the stereo image: -1 the car's left, +1 its right.
export function sensorLayout(car) {
  const c = car && typeof car.rearOverhang === 'number' ? car : normalizeCar(car);
  const xf = c.wheelbase + c.frontOverhang;
  const xr = -c.rearOverhang;
  const yc = CENTRE_Y * c.width;
  const yk = CORNER_Y * c.width;
  // the centre sensors sit nearer the middle of the stereo image, as they do of the bumper
  const pc = CENTRE_Y / CORNER_Y;
  const s = (id, group, x, y, dir, half, range, pan) => ({ id, group, x, y, dir, half, range, pan });
  return [
    s('FL', 'front', xf, yk, CORNER_TURN, CORNER_HALF, RANGE.front.corner, -1),
    s('FCL', 'front', xf, yc, 0, CENTRE_HALF, RANGE.front.centre, -pc),
    s('FCR', 'front', xf, -yc, 0, CENTRE_HALF, RANGE.front.centre, pc),
    s('FR', 'front', xf, -yk, -CORNER_TURN, CORNER_HALF, RANGE.front.corner, 1),
    s('RL', 'rear', xr, yk, Math.PI - CORNER_TURN, CORNER_HALF, RANGE.rear.corner, -1),
    s('RCL', 'rear', xr, yc, Math.PI, CENTRE_HALF, RANGE.rear.centre, -pc),
    s('RCR', 'rear', xr, -yc, Math.PI, CENTRE_HALF, RANGE.rear.centre, pc),
    s('RR', 'rear', xr, -yk, CORNER_TURN - Math.PI, CORNER_HALF, RANGE.rear.corner, 1),
  ];
}

// Where the last box clip kept the segment, as shares of it from a to b.
let clipT0 = 0;
let clipT1 = 1;

// Liang-Barsky clip of the segment a + t * d, t in [0, 1], against an
// axis-aligned box. Touching counts.
function clipBox(ax, ay, dx, dy, minX, minY, maxX, maxY) {
  let t0 = 0;
  let t1 = 1;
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
  clipT0 = t0;
  clipT1 = t1;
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

// Is angle a within [from, from + span], all modulo a full turn?
function within(a, from, span) {
  const d = (((a - from) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return d <= span;
}

// The surroundings in the car frame, as flat [ax, ay, bx, by] quadruples;
// kept between calls rather than made anew every frame.
let segBuf = new Float64Array(4 * 128);

// What each sensor sees from the given pose. A sensor reads the distance from
// its point on the bumper to the nearest point of any wall segment (garage
// walls, lane kerbs and the lane end alike) or obstacle edge that lies inside
// its cone and within its range; Infinity when there is none. The cone is
// clipped exactly (segment against the wedge, then the closest point of what
// is left), so a surface anywhere inside it is found and nothing outside it is
// reported. The sensor also sees its near field, straight out of its own
// stretch of bumper (the bumper from halfway to its neighbours out to the
// body's corner) up to its range: a surface there reads its gap to the bumper
// along the car's axis, if that is nearer. Together the eight stretches cover
// the whole bumper, so whatever lies in the car's path is heard until it
// touches. A surface touching or crossing that stretch of bumper (TOUCH in
// front of it, BURIED behind it) reads 0, even where it lies outside the cone.
// Returns { sensors: [{ id, group, dist, hit, range, pan }], front, rear }:
// sensors in the order of the layout; hit is the nearest point seen, in world
// coordinates, or null; front and rear are the nearest reading of each group,
// { dist, id } (id null when nothing is in range; the first sensor in order
// on a tie).
export function readSensors(world, car, pose, layout = sensorLayout(car)) {
  const cs = Math.cos(pose.th);
  const sn = Math.sin(pose.th);
  const ox = pose.x;
  const oy = pose.y;
  const walls = (world && world.walls) || [];
  const obstacles = (world && world.obstacles) || [];

  let count = walls.length;
  for (let i = 0; i < obstacles.length; i++) count += obstacles[i].poly.length >> 1;
  if (segBuf.length < 4 * count) segBuf = new Float64Array(8 * count);
  const seg = segBuf;
  let n = 0;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const ax = w.ax - ox;
    const ay = w.ay - oy;
    const bx = w.bx - ox;
    const by = w.by - oy;
    seg[n++] = ax * cs + ay * sn;
    seg[n++] = ay * cs - ax * sn;
    seg[n++] = bx * cs + by * sn;
    seg[n++] = by * cs - bx * sn;
  }
  for (let i = 0; i < obstacles.length; i++) {
    const poly = obstacles[i].poly;
    for (let k = 0, j = poly.length - 2; k < poly.length; j = k, k += 2) {
      const ax = poly[j] - ox;
      const ay = poly[j + 1] - oy;
      const bx = poly[k] - ox;
      const by = poly[k + 1] - oy;
      seg[n++] = ax * cs + ay * sn;
      seg[n++] = ay * cs - ax * sn;
      seg[n++] = bx * cs + by * sn;
      seg[n++] = by * cs - bx * sn;
    }
  }

  const halfWidth = car.width / 2;
  const sensors = new Array(layout.length);
  const front = { dist: Infinity, id: null };
  const rear = { dist: Infinity, id: null };

  for (let i = 0; i < layout.length; i++) {
    const sen = layout[i];
    const sx = sen.x;
    const sy = sen.y;
    const range = sen.range;
    // The sensor's own stretch of bumper reaches halfway to its neighbours,
    // and to the body's corner on the outside.
    let lo = -halfWidth;
    let hi = halfWidth;
    for (let j = 0; j < layout.length; j++) {
      const o = layout[j];
      if (j === i || o.group !== sen.group) continue;
      if (o.y > sy) hi = Math.min(hi, (o.y + sy) / 2);
      else if (o.y < sy) lo = Math.max(lo, (o.y + sy) / 2);
    }
    // which way the bumper faces: +x at the front, -x at the rear
    const ahead = Math.cos(sen.dir) >= 0;
    const bx0 = ahead ? sx - BURIED : sx - TOUCH;
    const bx1 = ahead ? sx + TOUCH : sx + BURIED;
    const a1 = sen.dir - sen.half;
    const a2 = sen.dir + sen.half;
    const e1x = Math.cos(a1);
    const e1y = Math.sin(a1);
    const e2x = Math.cos(a2);
    const e2y = Math.sin(a2);
    // The near field: straight out of the sensor's own stretch of bumper, up
    // to its range. The cones leave wedges uncovered at the bumper face (on
    // the centre line, and between a centre and a corner sensor), and a thin
    // post in one would fall silent just before the bumper met it.
    const cx0 = ahead ? sx : sx - range;
    const cx1 = ahead ? sx + range : sx;
    // Bounding box of the cone's sector, the near field and the stretch of
    // bumper: anything wholly outside it cannot be seen.
    let minX = Math.min(bx0, cx0, sx + range * e1x, sx + range * e2x);
    let maxX = Math.max(bx1, cx1, sx + range * e1x, sx + range * e2x);
    let minY = Math.min(lo, sy + range * e1y, sy + range * e2y);
    let maxY = Math.max(hi, sy + range * e1y, sy + range * e2y);
    if (within(0, a1, a2 - a1)) maxX = Math.max(maxX, sx + range);
    if (within(Math.PI, a1, a2 - a1)) minX = Math.min(minX, sx - range);
    if (within(Math.PI / 2, a1, a2 - a1)) maxY = Math.max(maxY, sy + range);
    if (within(-Math.PI / 2, a1, a2 - a1)) minY = Math.min(minY, sy - range);

    let best = Infinity;
    let hx = 0;
    let hy = 0;
    for (let k = 0; k < n; k += 4) {
      const ax = seg[k];
      const ay = seg[k + 1];
      const bx = seg[k + 2];
      const by = seg[k + 3];
      if ((ax < minX && bx < minX) || (ax > maxX && bx > maxX) || (ay < minY && by < minY) || (ay > maxY && by > maxY)) continue;
      const dx = bx - ax;
      const dy = by - ay;
      const rx = ax - sx;
      const ry = ay - sy;
      const len2 = dx * dx + dy * dy;
      const foot = len2 > 0 ? -(rx * dx + ry * dy) / len2 : 0; // closest point of the whole line

      if (clipBox(ax, ay, dx, dy, bx0, lo, bx1, hi)) {
        // touching the bumper: nothing can be nearer
        const t = foot < clipT0 ? clipT0 : foot > clipT1 ? clipT1 : foot;
        best = 0;
        hx = ax + t * dx;
        hy = ay + t * dy;
        break;
      }

      if (clipBox(ax, ay, dx, dy, cx0, lo, cx1, hi)) {
        // In the near field the gap is the one along the bumper's axis, as a
        // flat wall square ahead reads. The hit is the end nearest the
        // bumper; on a surface square to the axis, the point nearest the sensor.
        const x0 = ax + clipT0 * dx;
        const x1 = ax + clipT1 * dx;
        const g = ahead ? Math.min(x0, x1) - sx : sx - Math.max(x0, x1);
        if (g < best) {
          let t = ahead === x0 <= x1 ? clipT0 : clipT1;
          if (Math.abs(x1 - x0) < 1e-9) t = foot < clipT0 ? clipT0 : foot > clipT1 ? clipT1 : foot;
          best = Math.max(0, g);
          hx = ax + t * dx;
          hy = ay + t * dy;
        }
      }

      // Keep the part of the segment inside the wedge: left of the edge at
      // a1 and right of the edge at a2 (cross products >= 0; the cone is
      // narrower than a half-turn, so the two half-planes make the cone).
      let t0 = 0;
      let t1 = 1;
      let fa = e1x * ry - e1y * rx;
      let fd = e1x * dy - e1y * dx;
      if (fd === 0) {
        if (fa < 0) continue;
      } else {
        const t = -fa / fd;
        if (fd > 0) {
          if (t > t0) t0 = t;
        } else if (t < t1) t1 = t;
      }
      fa = rx * e2y - ry * e2x;
      fd = dx * e2y - dy * e2x;
      if (fd === 0) {
        if (fa < 0) continue;
      } else {
        const t = -fa / fd;
        if (fd > 0) {
          if (t > t0) t0 = t;
        } else if (t < t1) t1 = t;
      }
      if (t0 > t1) continue;
      // The kept part is a segment, so its point nearest the sensor is the
      // nearest point seen; if that is out of range, all of it is.
      const t = foot < t0 ? t0 : foot > t1 ? t1 : foot;
      const qx = ax + t * dx;
      const qy = ay + t * dy;
      const d = Math.sqrt((qx - sx) * (qx - sx) + (qy - sy) * (qy - sy));
      if (d < best && d <= range) {
        best = d;
        hx = qx;
        hy = qy;
      }
    }

    if (best > 0) {
      // a sensor buried inside an obstacle crosses none of its edges
      const wx = ox + sx * cs - sy * sn;
      const wy = oy + sx * sn + sy * cs;
      for (let j = 0; j < obstacles.length; j++) {
        if (pointInPoly(wx, wy, obstacles[j].poly)) {
          best = 0;
          hx = sx;
          hy = sy;
          break;
        }
      }
    }

    const hit = best < Infinity ? { x: ox + hx * cs - hy * sn, y: oy + hx * sn + hy * cs } : null;
    sensors[i] = { id: sen.id, group: sen.group, dist: best, hit, range, pan: sen.pan };
    if (sen.group === 'front' && best < front.dist) {
      front.dist = best;
      front.id = sen.id;
    } else if (sen.group === 'rear' && best < rear.dist) {
      rear.dist = best;
      rear.id = sen.id;
    }
  }
  return { sensors, front, rear };
}

// How a sensor reading sounds. Beeps come faster as the distance falls, from
// one every BEEP_SLOW seconds at the edge of the range to one every BEEP_FAST
// at TONE_DIST; closer than that the beep is a steady tone. zone: 0 nothing
// in range, 1 far, 2 near (below 0.6 m), 3 tone. A range that is not a
// positive, finite number has nothing in range.
export function beepPattern(dist, range) {
  if (!(dist < range) || !(range > 0) || range === Infinity) return { mode: 'off', interval: Infinity, zone: 0 };
  if (dist <= TONE_DIST) return { mode: 'tone', interval: 0, zone: 3 };
  const share = (dist - TONE_DIST) / (range - TONE_DIST);
  return { mode: 'beep', interval: BEEP_FAST + (BEEP_SLOW - BEEP_FAST) * share, zone: dist < NEAR ? 2 : 1 };
}

// Which sensors listen in a gear: the front ones driving forward, the rear
// ones reversing, none in neutral.
export function activeGroup(gear) {
  return gear > 0 ? 'front' : gear < 0 ? 'rear' : null;
}

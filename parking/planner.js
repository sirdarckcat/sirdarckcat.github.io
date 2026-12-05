// Parking turn-around simulator: solver.
// Finds drive segments that turn the car around inside the garage and bring
// it back out of the door nose-first.
//
// Hybrid A* over (x, y, heading, direction of travel) with short arc
// primitives. A primitive that would hit something is cut just before the
// contact, so a move can run right up to a wall. Dubins run-outs to the door
// finish the last move exactly. The cost is the number of moves first, then
// metres. A coarse grid is tried first; if it is searched out without a
// solution, or the solution takes many moves, the search runs again on a
// finer grid. The moves of the plan are then smoothed where one steady arc
// or a Dubins path does the same job.
//
// Every pose of every piece is checked at steps short enough that, with the
// clearance kept around the body, nothing can be touched between two checks
// either. That is what makes a plan safe to replay through stepSim.
//
//   createPlanner(world, car, start, opts) -> planner
//     planner.step(budget = 2000)  expands up to budget nodes; returns the status
//     planner.status    'running' | 'found' | 'failed'
//     planner.expanded  nodes expanded so far, over all passes
//     planner.reason    after 'failed': 'blocked-start' | 'exhausted' | 'limit'
//     planner.result    after 'found': { segments, moves, length, poses }
//   solve(world, car, start, opts) -> result | null
//   opts: clearance (m, default 0.03), maxExpansions (default 600000)

import { collides, isGoalPose, GOAL_TOL, DEG } from './sim.js';

const TWO_PI = 2 * Math.PI;
const HALF_PI = Math.PI / 2;

const DEFAULT_CLEARANCE = 0.03; // metres kept free around the body, on top of car.margin
const DEFAULT_MAX_EXPANSIONS = 600000;
const MAX_SUBSTEP = 0.05; // longest stretch between two collision checks
const MIN_SUBSTEP = 0.005; // not finer than this: under some 5 mm of clearance a touch between checks is possible
const POSE_SPACING = 0.1; // spacing of result.poses
const PLAN_TOL = GOAL_TOL - 10 * DEG; // the plan ends squarer to the door than the sim asks
const GOAL_BACK = 0.03; // and this far past the door line
const MOVE_COST = 100; // metres a change of direction is worth: moves first, then length
const MAX_STATES = 8e6; // cap on the closed table; the grid gets coarser above it
const MAX_NODES = 1 << 21; // cap on the nodes held in one pass
const ESCAPE_REACH = 1.0; // metres a start pressed against something may use to get clear
const ESCAPE_FLOOR = 1e-7; // smallest advance of such a start, metres

// Search grids, coarse to fine. A primitive is two cells long. Tight garages
// are won by fine heading bins much more than by small cells.
const PASSES = [
  { cell: 0.25, headings: 48 },
  { cell: 0.2, headings: 144 },
  { cell: 0.15, headings: 288 },
  { cell: 0.1, headings: 288 },
  { cell: 0.07, headings: 576 },
];
// A solution with this many moves or more is searched for again on a finer
// grid, as long as the expected work stays within REFINE_BASE +
// REFINE_PER_MOVE * moves expansions.
const REFINE_FROM = 4;
const REFINE_BASE = 30000;
const REFINE_PER_MOVE = 8000;
const REFINE_GAIN = 0.25; // metres a refined plan has to save to count
// Once a plan with the fewest possible moves is known, the search for a
// shorter one with as many moves goes on for PATIENCE_MIN expansions or
// PATIENCE_SHARE of the pass so far, whichever is more.
const PATIENCE_MIN = 500;
const PATIENCE_SHARE = 0.25;
const SHOT_BACKOFF = 12; // run-outs that keep failing are tried from every 12th node at the least
// straight runs tried before or after a Dubins path when a move is polished, metres
const LEADS = [0, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 8];

const STEER_FRACTIONS = [1, 0.5, 0, -0.5, -1];
const ESCAPE_FRACTIONS = [0, 1, -1, 0.5, -0.5, 0.75, -0.75, 0.25, -0.25];
// steering of the three pieces of the Dubins words LSL RSR LSR RSL RLR LRL
const WORDS = [
  [1, 0, 1],
  [-1, 0, -1],
  [1, 0, -1],
  [-1, 0, 1],
  [-1, 1, -1],
  [1, -1, 1],
];

function finite(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function mod2pi(a) {
  const r = a % TWO_PI;
  return r < 0 ? r + TWO_PI : r;
}

export function createPlanner(world, car, start, opts = {}) {
  const clearance = Math.max(0, finite(opts.clearance, DEFAULT_CLEARANCE));
  const maxExpansions = Math.max(1, Math.floor(finite(opts.maxExpansions, DEFAULT_MAX_EXPANSIONS)));
  const planner = { status: 'running', expanded: 0, reason: null, result: null, step };

  const startPose = { x: +start.x, y: +start.y, th: +start.th };
  const probe = { x: 0, y: 0, th: 0 };

  // ---------------------------------------------------------- geometry
  const wb = car.wheelbase;
  const xf = wb + car.frontOverhang;
  const xr = -car.rearOverhang;
  const hw = car.width / 2;
  const grow = car.margin + clearance;
  const gxf = xf + grow;
  const gxr = xr - grow;
  const ghw = hw + grow;
  const reach = Math.max(gxf, -gxr);
  const kMax = Math.tan(car.maxSteer) / wb;
  const rMin = 1 / kMax;
  const bodyMid = (gxf + gxr) / 2;
  const bodyHalf = (gxf - gxr) / 2;
  const bodyRadius = Math.hypot(bodyHalf, ghw);
  // the rear axle is never closer than this to a wall
  const inset = Math.min(ghw, -gxr, gxf);

  const bMinX = world.bounds.minX;
  const bMaxX = world.bounds.maxX;
  const bMinY = world.bounds.minY;
  const bMaxY = world.bounds.maxY;
  const doorX0 = world.door.x0;
  const doorX1 = world.door.x1;

  // Obstacles as oriented boxes, for a separating-axis test: centre, the
  // direction of one side, half sizes, and a reach beyond which nothing can
  // touch. A shape that is not a rectangle gets a negative half size and is
  // left to collides().
  const nObs = world.obstacles.length;
  const obsX = new Float64Array(nObs);
  const obsY = new Float64Array(nObs);
  const obsC = new Float64Array(nObs);
  const obsS = new Float64Array(nObs);
  const obsW = new Float64Array(nObs);
  const obsH = new Float64Array(nObs);
  const obsR = new Float64Array(nObs);
  for (let i = 0; i < nObs; i++) {
    const poly = world.obstacles[i].poly;
    const count = poly.length / 2;
    let cx = 0;
    let cy = 0;
    for (let j = 0; j < poly.length; j += 2) {
      cx += poly[j] / count;
      cy += poly[j + 1] / count;
    }
    let far = 0;
    for (let j = 0; j < poly.length; j += 2) far = Math.max(far, Math.hypot(poly[j] - cx, poly[j + 1] - cy));
    obsX[i] = cx;
    obsY[i] = cy;
    obsR[i] = far + bodyRadius + 1e-6;
    obsC[i] = 1;
    obsW[i] = -1;
    if (count !== 4) continue;
    const ux = poly[2] - poly[0];
    const uy = poly[3] - poly[1];
    const vx = poly[6] - poly[0];
    const vy = poly[7] - poly[1];
    const w = Math.hypot(ux, uy);
    const h = Math.hypot(vx, vy);
    const square = Math.abs(ux * vx + uy * vy) <= 1e-9 * w * h;
    const closed = Math.hypot(poly[0] + ux + vx - poly[4], poly[1] + uy + vy - poly[5]) <= 1e-9 * (w + h);
    if (!(w > 0 && h > 0 && square && closed)) continue;
    obsC[i] = ux / w;
    obsS[i] = uy / w;
    obsW[i] = w / 2;
    obsH[i] = h / 2;
  }

  // How far a body point moves per metre the rear axle travels, at most.
  function sway(k) {
    const a = Math.abs(k);
    return Math.hypot(1 + a * ghw, a * reach);
  }

  // Spacing of collision checks on an arc: half a step may not move any body
  // point further than the clearance.
  function subStep(k) {
    const s = (1.8 * clearance) / sway(k);
    return s > MAX_SUBSTEP ? MAX_SUBSTEP : s < MIN_SUBSTEP ? MIN_SUBSTEP : s;
  }

  // A sim step can fall anywhere between two checked poses. These widen the
  // sim's goal test by that much.
  const looseY = Math.max(0.9 * clearance, (MIN_SUBSTEP * sway(kMax)) / 2) + 1e-4;
  const cosLoose = Math.cos(GOAL_TOL + (MAX_SUBSTEP * kMax) / 2 + 1e-4);
  const cosTol = Math.cos(PLAN_TOL);
  const goalY = xr * cosTol - GOAL_BACK; // the rear axle is at least this far out at the goal

  const steerVals = STEER_FRACTIONS.map((f) => (f === 0 ? 0 : f * car.maxSteer));
  const nSteer = steerVals.length;
  const curv = new Float64Array(nSteer);
  for (let i = 0; i < nSteer; i++) curv[i] = Math.tan(steerVals[i]) / wb;

  // Result of arc(): x, y, heading, and the heading's sine and cosine.
  const out = new Float64Array(5);
  let trustShapes = true;

  // Moves a pose a signed distance along an arc of curvature k. The arc is
  // taken as its chord, like stepPose in sim.js.
  function arc(x, y, th, k, ds) {
    const dth = ds * k;
    const half = dth / 2;
    const chord = half < 1e-9 && half > -1e-9 ? ds : (ds * Math.sin(half)) / half;
    const mid = th + half;
    const end = th + dth;
    out[0] = x + chord * Math.cos(mid);
    out[1] = y + chord * Math.sin(mid);
    out[2] = end;
    out[3] = Math.sin(end);
    out[4] = Math.cos(end);
  }

  // True when the body is clear of the block x <= 0, y <= 0 by more than a
  // nanometre along one of its own axes: body centre (px, py), heading
  // (ux, uy), side direction (wx, wy).
  function clearOfBlock(px, py, ux, uy, wx, wy) {
    if (ux * uy >= 0) {
      const d = ux * px + uy * py;
      if ((ux + uy >= 0 ? d : -d) - bodyHalf > 1e-9) return true;
    }
    if (wx * wy >= 0) {
      const d = wx * px + wy * py;
      if ((wx + wy >= 0 ? d : -d) - ghw > 1e-9) return true;
    }
    return false;
  }

  // True when the body, grown by margin + clearance, touches nothing; s and c
  // are the heading's sine and cosine. This is collides() rebuilt from the
  // shape of the world, without its loops: a box for the garage, the two
  // blocks beside the lane, boxes for the obstacles. Within a nanometre of
  // touching it already says no. See checkShapes().
  function free(x, y, th, s, c) {
    if (!trustShapes) {
      probe.x = x;
      probe.y = y;
      probe.th = th;
      return !collides(world, car, probe, clearance);
    }
    const fx = gxf * c;
    const fy = gxf * s;
    const rx = gxr * c;
    const ry = gxr * s;
    const sx = ghw * s;
    const sy = ghw * c;
    const ax = sx < 0 ? -sx : sx;
    const ay = sy < 0 ? -sy : sy;
    const loX = x + (fx < rx ? fx : rx) - ax;
    const hiX = x + (fx > rx ? fx : rx) + ax;
    const loY = y + (fy < ry ? fy : ry) - ay;
    const hiY = y + (fy > ry ? fy : ry) + ay;
    // the outer walls and the end of the lane
    if (loX <= bMinX + 1e-9 || hiX >= bMaxX - 1e-9 || hiY >= bMaxY - 1e-9 || loY <= bMinY + 1e-9) return false;
    const cx = x + bodyMid * c;
    const cy = y + bodyMid * s;
    if (loY <= 1e-9) {
      // reaching below the door line: stay out of the blocks beside the lane
      if (loX <= doorX0 + 1e-9 && !clearOfBlock(cx - doorX0, cy, c, s, -s, c)) return false;
      if (hiX >= doorX1 - 1e-9 && !clearOfBlock(doorX1 - cx, cy, -c, s, s, c)) return false;
    }
    let odd = false;
    for (let i = 0; i < nObs; i++) {
      const dx = obsX[i] - cx;
      const dy = obsY[i] - cy;
      if (dx * dx + dy * dy > obsR[i] * obsR[i]) continue;
      const w = obsW[i];
      if (w < 0) {
        odd = true;
        continue;
      }
      // separating axes: the two of the car, then the two of the obstacle
      const oc = obsC[i];
      const os = obsS[i];
      const h = obsH[i];
      const uu = c * oc + s * os;
      const uv = c * os - s * oc;
      const auu = uu < 0 ? -uu : uu;
      const auv = uv < 0 ? -uv : uv;
      let d = dx * c + dy * s;
      if ((d < 0 ? -d : d) > bodyHalf + w * auu + h * auv + 1e-9) continue;
      d = dy * c - dx * s;
      if ((d < 0 ? -d : d) > ghw + w * auv + h * auu + 1e-9) continue;
      d = dx * oc + dy * os;
      if ((d < 0 ? -d : d) > w + bodyHalf * auu + ghw * auv + 1e-9) continue;
      d = dy * oc - dx * os;
      if ((d < 0 ? -d : d) > h + bodyHalf * auv + ghw * auu + 1e-9) continue;
      return false;
    }
    if (!odd) return true;
    probe.x = x;
    probe.y = y;
    probe.th = th;
    return !collides(world, car, probe, clearance);
  }

  // free() has to give the sim's answer. It is tried against collides() on a
  // fixed set of poses, half of them around the door; if the two disagree
  // anywhere, collides() is used throughout.
  function checkShapes() {
    let seed = 20240229;
    const next = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return seed / 0x80000000;
    };
    for (let i = 0; i < 240; i++) {
      const door = i % 2 === 0;
      const x = door ? world.door.cx + (next() - 0.5) * (doorX1 - doorX0 + 2) : bMinX + next() * (bMaxX - bMinX);
      const y = door ? (next() - 0.5) * 2 * reach : bMinY + next() * (bMaxY - bMinY);
      const th = next() * TWO_PI;
      const mine = free(x, y, th, Math.sin(th), Math.cos(th));
      probe.x = x;
      probe.y = y;
      probe.th = th;
      if (mine === collides(world, car, probe, clearance)) {
        trustShapes = false;
        return;
      }
    }
  }

  // Highest point of the bare body.
  function topY(y, s, c) {
    const a = xf * s;
    const b = xr * s;
    return y + (a > b ? a : b) + hw * (c < 0 ? -c : c);
  }

  // The plan's own goal: clearly outside, clearly nose-out.
  function isGoal(y, s, c) {
    return -s >= cosTol && topY(y, s, c) < -GOAL_BACK;
  }

  // The sim could call this pose, or one next to it, a success. Such poses
  // are only allowed on the last forward move, so the sim never ends the run
  // before the plan does.
  function nearGoal(y, s, c) {
    return y < looseY && -s >= cosLoose && topY(y, s, c) < looseY;
  }

  function heuristic(x, y, th, dir) {
    const dx = x < doorX0 ? doorX0 - x : x > doorX1 ? x - doorX1 : 0;
    const dy = y > goalY ? y - goalY : 0;
    const hd = Math.sqrt(dx * dx + dy * dy);
    let dth = (th + HALF_PI) % TWO_PI;
    if (dth > Math.PI) dth -= TWO_PI;
    else if (dth < -Math.PI) dth += TWO_PI;
    if (dth < 0) dth = -dth;
    const ht = dth > PLAN_TOL ? (dth - PLAN_TOL) * rMin : 0;
    // the last move is forward, so a car that is reversing has to stop once more
    return (hd > ht ? hd : ht) + (dir < 0 ? MOVE_COST : 0);
  }

  // What the autopilot's stop to turn the wheel costs, in metres.
  function steerCost(from, to, sameDir) {
    if (from === to) return 0;
    const turn = Math.abs(to - from) / car.maxSteer;
    return sameDir ? 0.25 + 0.25 * turn : 0.1 * turn;
  }

  // ------------------------------------------------------------- nodes
  let cap = 1 << 14;
  let nx = new Float64Array(cap);
  let ny = new Float64Array(cap);
  let nth = new Float64Array(cap);
  let ng = new Float64Array(cap);
  let nsteer = new Float64Array(cap);
  let ndist = new Float64Array(cap);
  let nparent = new Int32Array(cap);
  let nkey = new Int32Array(cap);
  let nshot = new Int32Array(cap);
  let ndir = new Int8Array(cap);
  let nflag = new Uint8Array(cap); // 1: the last forward move has begun, 2: goal
  let nodeCount = 0;
  let outOfNodes = false;
  let shots = [];

  function growNodes() {
    const size = cap * 2;
    const f64 = (a) => {
      const b = new Float64Array(size);
      b.set(a);
      return b;
    };
    const i32 = (a) => {
      const b = new Int32Array(size);
      b.set(a);
      return b;
    };
    nx = f64(nx);
    ny = f64(ny);
    nth = f64(nth);
    ng = f64(ng);
    nsteer = f64(nsteer);
    ndist = f64(ndist);
    nparent = i32(nparent);
    nkey = i32(nkey);
    nshot = i32(nshot);
    const d = new Int8Array(size);
    d.set(ndir);
    ndir = d;
    const fl = new Uint8Array(size);
    fl.set(nflag);
    nflag = fl;
    cap = size;
  }

  function newNode(x, y, th, g, parent, dir, steer, dist, key, flag) {
    if (nodeCount === cap) {
      if (cap >= MAX_NODES) {
        outOfNodes = true;
        return -1;
      }
      growNodes();
    }
    const n = nodeCount++;
    nx[n] = x;
    ny[n] = y;
    nth[n] = th;
    ng[n] = g;
    nparent[n] = parent;
    ndir[n] = dir;
    nsteer[n] = steer;
    ndist[n] = dist;
    nkey[n] = key;
    nshot[n] = -1;
    nflag[n] = flag;
    return n;
  }

  // Binary min-heap of node indices keyed by f.
  let heapCap = 1 << 14;
  let heapF = new Float64Array(heapCap);
  let heapN = new Int32Array(heapCap);
  let heapSize = 0;

  function heapPush(f, n) {
    if (heapSize === heapCap) {
      heapCap *= 2;
      const hf = new Float64Array(heapCap);
      hf.set(heapF);
      heapF = hf;
      const hn = new Int32Array(heapCap);
      hn.set(heapN);
      heapN = hn;
    }
    let i = heapSize++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p] <= f) break;
      heapF[i] = heapF[p];
      heapN[i] = heapN[p];
      i = p;
    }
    heapF[i] = f;
    heapN[i] = n;
  }

  function heapPop() {
    const top = heapN[0];
    const size = --heapSize;
    if (size > 0) {
      const f = heapF[size];
      const n = heapN[size];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= size) break;
        if (c + 1 < size && heapF[c + 1] < heapF[c]) c++;
        if (heapF[c] >= f) break;
        heapF[i] = heapF[c];
        heapN[i] = heapN[c];
        i = c;
      }
      heapF[i] = f;
      heapN[i] = n;
    }
    return top;
  }

  // ----------------------------------------------------------- the grid
  // Cells cover only where the rear axle can be: the garage less a strip
  // along its walls, and the door's width below that.
  let pass = -1;
  let cell = 0;
  let invCell = 0;
  let gridNy = 0;
  let rowStart = null;
  let rowCount = null;
  let rowBase = null;
  let nHead = 0;
  let invBin = 0;
  let stepLen = 0;
  let bestG = null; // cheapest cost seen per grid state; -1 once expanded
  // Primitives of a pass: per steering angle and direction, the pose after
  // each checked sub-step, in the frame of the pose the primitive starts at.
  const nSub = new Int32Array(nSteer);
  const tabOff = new Int32Array(nSteer * 2);
  let tabX = null;
  let tabY = null;
  let tabC = null;
  let tabS = null;
  let tabA = null;
  const search = {
    bestGoal: Infinity, // cheapest goal on the heap
    bestGoalNode: -1,
    goalAt: 0, // expansions when the first goal of the pass turned up
    pruneAt: Infinity, // paths that cannot beat the plan already held are dropped
    passStart: 0,
    refineStop: Infinity,
    shotEvery: 1, // run-outs are tried from every so many nodes; grows while they fail
    shotWait: 0,
  };
  let incumbent = null; // the plan held so far
  let incumbentCost = Infinity;

  // Column ranges per row for a cell size; returns the number of cells.
  function layout(size, fill) {
    const inv = 1 / size;
    const rows = Math.floor((bMaxY - bMinY) * inv) + 1;
    const lo = Math.max(0, Math.floor(inset * inv));
    const hi = Math.floor((bMaxX - inset - bMinX) * inv);
    const doorLo = Math.max(0, Math.floor((doorX0 - bMinX) * inv));
    const doorHi = Math.floor((doorX1 - bMinX) * inv);
    let total = 0;
    for (let r = 0; r < rows; r++) {
      const top = bMinY + (r + 1) * size;
      const a = top > inset ? Math.min(lo, doorLo) : doorLo;
      const b = top > inset ? Math.max(hi, doorHi) : doorHi;
      const count = Math.max(0, b - a + 1);
      if (fill) {
        rowStart[r] = a;
        rowCount[r] = count;
        rowBase[r] = total;
      }
      total += count;
    }
    return total;
  }

  // Cell size of a pass, grown if the table would get too large.
  function cellOf(index) {
    const p = PASSES[index];
    let size = p.cell;
    for (let i = 0; i < 30 && layout(size, false) * p.headings * 2 > MAX_STATES; i++) size *= 1.1;
    return size;
  }

  function keyOf(x, y, th, di) {
    const iy = Math.floor((y - bMinY) * invCell);
    if (iy < 0 || iy >= gridNy) return -1;
    const ix = Math.floor((x - bMinX) * invCell) - rowStart[iy];
    if (ix < 0 || ix >= rowCount[iy]) return -1;
    let t = th % TWO_PI;
    if (t < 0) t += TWO_PI;
    let it = Math.floor(t * invBin + 0.5);
    if (it >= nHead) it -= nHead;
    return ((rowBase[iy] + ix) * nHead + it) * 2 + di;
  }

  function addNode(x, y, th, g, parent, dir, steer, dist, key, flag) {
    if (key < 0) return;
    const gf = Math.fround(g);
    if (!(gf < bestG[key])) return;
    const h = heuristic(x, y, th, dir);
    if (g + h >= search.pruneAt) return;
    const n = newNode(x, y, th, g, parent, dir, steer, dist, key, flag);
    if (n < 0) return;
    bestG[key] = gf;
    heapPush(g + h, n);
  }

  function addGoal(x, y, th, g, parent, dir, steer, dist, shot) {
    if (g >= search.pruneAt) return;
    const n = newNode(x, y, th, g, parent, dir, steer, dist, -1, 2);
    if (n < 0) return;
    nshot[n] = shot;
    if (search.bestGoal === Infinity) search.goalAt = planner.expanded;
    if (g < search.bestGoal) {
      search.bestGoal = g;
      search.bestGoalNode = n;
    }
    heapPush(g, n);
  }

  function expand(n) {
    const x = nx[n];
    const y = ny[n];
    const th = nth[n];
    const sinT = Math.sin(th);
    const cosT = Math.cos(th);
    const g = ng[n];
    const d0 = ndir[n];
    const s0 = nsteer[n];
    const committed = nflag[n] === 1;
    const pruneAt = search.pruneAt;
    for (let di = 0; di < 2; di++) {
      const dir = di === 0 ? 1 : -1;
      if (committed && dir < 0) continue;
      const turned = d0 !== 0 && dir !== d0;
      const base = g + (turned ? MOVE_COST : 0);
      if (base + (dir < 0 ? MOVE_COST : 0) >= pruneAt) continue;
      for (let si = 0; si < nSteer; si++) {
        const steer = steerVals[si];
        const from = d0 === 0 ? base : base + steerCost(s0, steer, !turned);
        const count = nSub[si];
        const off = tabOff[si * 2 + di];
        let t = off + count;
        const ex = x + tabX[t] * cosT - tabY[t] * sinT;
        const ey = y + tabX[t] * sinT + tabY[t] * cosT;
        const eth = th + tabA[t];
        const gEnd = from + stepLen;
        const key = keyOf(ex, ey, eth, di);
        // Nothing to gain where a cheaper path already ends; a blocked
        // primitive is still rolled out, since it stops somewhere else.
        if (
          key >= 0 &&
          !(Math.fround(gEnd) < bestG[key]) &&
          free(ex, ey, eth, sinT * tabC[t] + cosT * tabS[t], cosT * tabC[t] - sinT * tabS[t])
        ) {
          continue;
        }
        let j = 1;
        let inBand = committed;
        let goal = false;
        let px = x;
        let py = y;
        let pth = th;
        for (; j <= count; j++) {
          t = off + j;
          px = x + tabX[t] * cosT - tabY[t] * sinT;
          py = y + tabX[t] * sinT + tabY[t] * cosT;
          pth = th + tabA[t];
          const ps = sinT * tabC[t] + cosT * tabS[t];
          const pc = cosT * tabC[t] - sinT * tabS[t];
          if (!free(px, py, pth, ps, pc)) break;
          if (nearGoal(py, ps, pc)) {
            if (dir < 0) break;
            inBand = true;
            if (isGoal(py, ps, pc)) {
              goal = true;
              break;
            }
          } else if (inBand) break;
        }
        const sub = stepLen / count;
        if (goal) {
          addGoal(px, py, pth, from + j * sub, n, dir, steer, j * sub, -1);
          continue;
        }
        const flag = inBand ? 1 : 0;
        if (j > count) {
          addNode(ex, ey, eth, gEnd, n, dir, steer, stepLen, key, flag);
        } else if (j > 1) {
          t = off + j - 1;
          px = x + tabX[t] * cosT - tabY[t] * sinT;
          py = y + tabX[t] * sinT + tabY[t] * cosT;
          pth = th + tabA[t];
          const dist = (j - 1) * sub;
          addNode(px, py, pth, from + dist, n, dir, steer, dist, keyOf(px, py, pth, di), flag);
        }
      }
    }
  }

  // ------------------------------------------------------ Dubins paths
  // Poses on the door's centre line, nose out, from which the car can drive
  // straight out. A run-out is a forward Dubins path to one of them.
  const exits = [];
  const wordLen = new Float64Array(6);
  const wordT = new Float64Array(6);
  const wordP = new Float64Array(6);
  const wordQ = new Float64Array(6);
  // A candidate path: straight lead-in, three Dubins pieces, straight tail.
  const pieceSteer = new Float64Array(5);
  const pieceDist = new Float64Array(5);
  let bandSeen = false;

  // True when every checked pose along the arc from a pose is free. spacing 0
  // checks as finely as a primitive, Infinity only the end. band 1: once
  // near the goal the path may not leave again; band 2: it may not come near
  // the goal at all. Leaves the end pose in out.
  function arcFree(x, y, th, k, dist, spacing, band) {
    const count = Math.max(1, Math.ceil(dist / (spacing > 0 ? spacing : subStep(k))));
    for (let j = 1; j <= count; j++) {
      arc(x, y, th, k, (dist * j) / count);
      if (!free(out[0], out[1], out[2], out[3], out[4])) return false;
      if (band === 0) continue;
      if (nearGoal(out[1], out[3], out[4])) {
        if (band === 2) return false;
        bandSeen = true;
      } else if (bandSeen) return false;
    }
    return true;
  }

  function setPieces(w, lead, tail) {
    const word = WORDS[w];
    pieceSteer[0] = 0;
    pieceDist[0] = lead;
    pieceSteer[1] = word[0] * car.maxSteer;
    pieceDist[1] = wordT[w] * rMin;
    pieceSteer[2] = word[1] * car.maxSteer;
    pieceDist[2] = wordP[w] * rMin;
    pieceSteer[3] = word[2] * car.maxSteer;
    pieceDist[3] = wordQ[w] * rMin;
    pieceSteer[4] = 0;
    pieceDist[4] = tail;
  }

  // Metres and steering stops of the pieces. known: the car arrives with
  // steering angle prev; sameDir: and driving forward.
  function piecesCost(prev, known, sameDir) {
    let cost = 0;
    for (let i = 0; i < 5; i++) {
      if (pieceDist[i] <= 1e-9) continue;
      cost += pieceDist[i];
      if (known) cost += steerCost(prev, pieceSteer[i], sameDir);
      known = true;
      sameDir = true;
      prev = pieceSteer[i];
    }
    return cost;
  }

  // Checks the pieces from a pose; leaves the end pose in out.
  function piecesFree(x, y, th, spacing, band) {
    bandSeen = false;
    let px = x;
    let py = y;
    let pth = th;
    for (let i = 0; i < 5; i++) {
      if (pieceDist[i] <= 1e-9) continue;
      if (!arcFree(px, py, pth, Math.tan(pieceSteer[i]) / wb, pieceDist[i], spacing, band)) return false;
      px = out[0];
      py = out[1];
      pth = out[2];
    }
    return true;
  }

  // Cheapest checks first: where the pieces meet, then a coarse walk.
  function piecesClear(x, y, th, band) {
    return piecesFree(x, y, th, Infinity, 0) && piecesFree(x, y, th, 0.3, 0) && piecesFree(x, y, th, 0, band);
  }

  function takePieces() {
    const list = [];
    for (let i = 0; i < 5; i++) if (pieceDist[i] > 1e-9) list.push({ dir: 1, steer: pieceSteer[i], dist: pieceDist[i] });
    return list;
  }

  // Shortest Dubins word not tried yet, or -1.
  function nextWord() {
    let w = -1;
    for (let i = 0; i < 6; i++) if (wordLen[i] < Infinity && (w < 0 || wordLen[i] < wordLen[w])) w = i;
    return w;
  }

  function setupExits() {
    const cx = world.door.cx;
    for (const y of [xf + 0.25, 0.5 * xf, 0]) {
      if (!free(cx, y, -HALF_PI, Math.sin(-HALF_PI), Math.cos(-HALF_PI))) continue;
      const runout = y - xr + GOAL_BACK + 0.02; // until the tail is clearly past the door line
      bandSeen = false;
      if (!arcFree(cx, y, -HALF_PI, 0, runout, 0, 1)) continue;
      if (!isGoal(out[1], out[3], out[4])) continue;
      exits.push({ x: cx, y, runout });
    }
  }

  // Lengths, in turning radii, of the six Dubins words from pose 0 to pose 1.
  function dubins(x0, y0, th0, x1, y1, th1) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const d = Math.hypot(dx, dy) * kMax;
    const phi = Math.atan2(dy, dx);
    const a = mod2pi(th0 - phi);
    const b = mod2pi(th1 - phi);
    const sa = Math.sin(a);
    const sb = Math.sin(b);
    const ca = Math.cos(a);
    const cb = Math.cos(b);
    const cab = Math.cos(a - b);
    wordLen.fill(Infinity);
    let sq = 2 + d * d - 2 * cab + 2 * d * (sa - sb);
    if (sq >= 0) {
      const t = Math.atan2(cb - ca, d + sa - sb);
      wordT[0] = mod2pi(-a + t);
      wordP[0] = Math.sqrt(sq);
      wordQ[0] = mod2pi(b - t);
      wordLen[0] = wordT[0] + wordP[0] + wordQ[0];
    }
    sq = 2 + d * d - 2 * cab + 2 * d * (sb - sa);
    if (sq >= 0) {
      const t = Math.atan2(ca - cb, d - sa + sb);
      wordT[1] = mod2pi(a - t);
      wordP[1] = Math.sqrt(sq);
      wordQ[1] = mod2pi(-b + t);
      wordLen[1] = wordT[1] + wordP[1] + wordQ[1];
    }
    sq = -2 + d * d + 2 * cab + 2 * d * (sa + sb);
    if (sq >= 0) {
      const p = Math.sqrt(sq);
      const t = Math.atan2(-ca - cb, d + sa + sb) - Math.atan2(-2, p);
      wordT[2] = mod2pi(-a + t);
      wordP[2] = p;
      wordQ[2] = mod2pi(-b + t);
      wordLen[2] = wordT[2] + wordP[2] + wordQ[2];
    }
    sq = -2 + d * d + 2 * cab - 2 * d * (sa + sb);
    if (sq >= 0) {
      const p = Math.sqrt(sq);
      const t = Math.atan2(ca + cb, d - sa - sb) - Math.atan2(2, p);
      wordT[3] = mod2pi(a - t);
      wordP[3] = p;
      wordQ[3] = mod2pi(b - t);
      wordLen[3] = wordT[3] + wordP[3] + wordQ[3];
    }
    let m = (6 - d * d + 2 * cab + 2 * d * (sa - sb)) / 8;
    if (m <= 1 && m >= -1) {
      const p = mod2pi(TWO_PI - Math.acos(m));
      const t = mod2pi(a - Math.atan2(ca - cb, d - sa + sb) + p / 2);
      wordT[4] = t;
      wordP[4] = p;
      wordQ[4] = mod2pi(a - b - t + p);
      wordLen[4] = wordT[4] + wordP[4] + wordQ[4];
    }
    m = (6 - d * d + 2 * cab + 2 * d * (sb - sa)) / 8;
    if (m <= 1 && m >= -1) {
      const p = mod2pi(TWO_PI - Math.acos(m));
      const t = mod2pi(-a - Math.atan2(ca - cb, d + sa - sb) + p / 2);
      wordT[5] = t;
      wordP[5] = p;
      wordQ[5] = mod2pi(b - a - t + p);
      wordLen[5] = wordT[5] + wordP[5] + wordQ[5];
    }
  }

  // Tries run-outs from node n. Returns 1 when one is free, 0 when all were
  // blocked, -1 when none could beat the best goal so far.
  function tryShots(n) {
    const x = nx[n];
    const y = ny[n];
    const th = nth[n];
    const d0 = ndir[n];
    const base = ng[n] + (d0 < 0 ? MOVE_COST : 0);
    const limit = search.bestGoal < search.pruneAt ? search.bestGoal : search.pruneAt;
    let outcome = -1;
    for (let e = 0; e < exits.length; e++) {
      const exit = exits[e];
      const ex = exit.x - x;
      const ey = exit.y - y;
      if (base + Math.sqrt(ex * ex + ey * ey) + exit.runout >= limit) continue;
      dubins(x, y, th, exit.x, exit.y, -HALF_PI);
      for (let tries = 0; tries < 2; tries++) {
        const w = nextWord();
        if (w < 0) break;
        const total = wordLen[w] * rMin + exit.runout;
        wordLen[w] = Infinity;
        if (base + total >= limit) break;
        setPieces(w, 0, exit.runout);
        const cost = base + piecesCost(nsteer[n], d0 !== 0, d0 > 0);
        if (cost >= limit) continue;
        outcome = 0;
        if (!piecesClear(x, y, th, 1) || !isGoal(out[1], out[3], out[4])) continue;
        shots.push(takePieces());
        addGoal(out[0], out[1], out[2], cost, n, 1, 0, 0, shots.length - 1);
        return 1;
      }
    }
    return outcome;
  }

  // ------------------------------------------------------------ polishing
  // A move found on the grid is a string of short arcs at a few fixed
  // steering angles. Where one steady arc between the same two poses, or a
  // Dubins path, with straight runs before and after, is free and cheaper,
  // it takes their place: fewer stops to turn the wheel, usually fewer metres.

  // Sets the pieces to straight, one arc, straight from pose a to pose b.
  // share 1 makes the arc as wide as the two poses allow, 0 as tight as the
  // car can turn. False when no single arc joins them.
  function setArc(ax, ay, ath, bx, by, bth, share) {
    let turn = (bth - ath) % TWO_PI;
    if (turn > Math.PI) turn -= TWO_PI;
    else if (turn <= -Math.PI) turn += TWO_PI;
    const size = Math.abs(turn);
    if (size < 1e-3 || size > Math.PI - 1e-3) return false;
    const st = Math.sin(turn);
    const dx = bx - ax;
    const dy = by - ay;
    // distances from a and from b to where their heading lines cross
    const a0 = (dx * Math.sin(bth) - dy * Math.cos(bth)) / st;
    const b0 = (Math.cos(ath) * dy - Math.sin(ath) * dx) / st;
    const tan = Math.tan(size / 2);
    const tMin = rMin * tan;
    const tMax = Math.min(a0, b0);
    if (!(tMax >= tMin)) return false;
    const t = tMin + share * (tMax - tMin);
    const radius = t / tan;
    pieceSteer.fill(0);
    pieceDist.fill(0);
    pieceDist[0] = a0 - t;
    pieceSteer[1] = Math.sign(turn) * Math.min(car.maxSteer, Math.atan(wb / radius));
    pieceDist[1] = (wb / Math.tan(Math.abs(pieceSteer[1]))) * size;
    pieceDist[4] = b0 - t;
    return true;
  }

  // Takes the pieces now set if they are cheaper than the candidate held,
  // free from pose a, and end at pose e. The candidate knows the steering
  // angles of the pieces around it (null: none), which cost a stop too.
  function consider(cand, ax, ay, ath, ex, ey, eth, band) {
    let cost = 0;
    let prev = cand.before;
    for (let i = 0; i < 5; i++) {
      if (pieceDist[i] <= 1e-9) continue;
      cost += pieceDist[i];
      if (prev !== null) cost += steerCost(prev, pieceSteer[i], true);
      prev = pieceSteer[i];
    }
    if (prev !== null && cand.after !== null) cost += steerCost(prev, cand.after, true);
    if (cost >= cand.cost || !piecesClear(ax, ay, ath, band)) return;
    if (Math.hypot(out[0] - ex, out[1] - ey) > 1e-6 || Math.abs(Math.sin((out[2] - eth) / 2)) > 1e-6) return;
    cand.cost = cost;
    cand.list = takePieces();
  }

  // Looks for a cheaper free forward path from pose a to pose e. With
  // runout > 0 the Dubins paths aim at the pose that far before e and run
  // straight from there.
  function connect(cand, ax, ay, ath, ex, ey, eth, band, runout) {
    for (let share = 1; share >= 0; share -= 0.5) {
      if (setArc(ax, ay, ath, ex, ey, eth, share)) consider(cand, ax, ay, ath, ex, ey, eth, band);
    }
    const ca = Math.cos(ath);
    const sa = Math.sin(ath);
    const ce = Math.cos(eth);
    const se = Math.sin(eth);
    const span = Math.hypot(ex - ax, ey - ay);
    const variants = runout > 0 ? LEADS.length : 2 * LEADS.length - 1;
    for (let v = 0; v < variants; v++) {
      const lead = v < LEADS.length ? LEADS[v] : 0;
      const tail = runout > 0 ? runout : v < LEADS.length ? 0 : LEADS[v - LEADS.length + 1];
      if (lead + tail > span) continue;
      dubins(ax + lead * ca, ay + lead * sa, ath, ex - tail * ce, ey - tail * se, eth);
      for (let tries = 0; tries < 2; tries++) {
        const w = nextWord();
        if (w < 0) break;
        const total = wordLen[w] * rMin + lead + tail;
        wordLen[w] = Infinity;
        if (total >= cand.cost) break;
        setPieces(w, lead, tail);
        consider(cand, ax, ay, ath, ex, ey, eth, band);
      }
    }
  }

  // Metres and steering stops of pieces from..to of a move, counting the
  // stops against the pieces around them.
  function windowCost(move, from, to) {
    let cost = 0;
    for (let i = from; i < to; i++) {
      cost += move[i].dist;
      if (i > 0) cost += steerCost(move[i - 1].steer, move[i].steer, true);
    }
    if (to < move.length) cost += steerCost(move[to - 1].steer, move[to].steer, true);
    return cost;
  }

  // Polishes one move: pieces [{steer, dist}] driven in direction dir from a
  // pose. Stretches of two or more pieces are replaced, longest first, as
  // long as that makes the move cheaper. The first `fixed` pieces stay.
  function polishMove(move, x, y, th, dir, last, fixed) {
    for (let round = 0; round < 6 && move.length > 1; round++) {
      const n = move.length;
      const px = [x];
      const py = [y];
      const pth = [th];
      for (let i = 0; i < n; i++) {
        arc(px[i], py[i], pth[i], Math.tan(move[i].steer) / wb, dir * move[i].dist);
        px.push(out[0]);
        py.push(out[1]);
        pth.push(out[2]);
      }
      let done = false;
      for (let size = n; size > 1 && !done; size--) {
        for (let a = fixed; a + size <= n && !done; a++) {
          const b = a + size;
          const before = a > 0 ? move[a - 1].steer : null;
          const after = b < n ? move[b].steer : null;
          const cand = { cost: windowCost(move, a, b) - 0.05, list: null, before, after };
          if (dir > 0) {
            // only the end of the last move may be near the goal
            const ending = last && b === n;
            if (ending && nearGoal(py[a], Math.sin(pth[a]), Math.cos(pth[a]))) continue;
            connect(cand, px[a], py[a], pth[a], px[b], py[b], pth[b], ending ? 1 : 2, 0);
            // and it may end anywhere on the door's centre line
            if (ending)
              for (const exit of exits) connect(cand, px[a], py[a], pth[a], exit.x, exit.y - exit.runout, -HALF_PI, 1, exit.runout);
          } else {
            // the same stretch driven forward from its far end
            cand.before = after;
            cand.after = before;
            connect(cand, px[b], py[b], pth[b], px[a], py[a], pth[a], 2, 0);
            if (cand.list) cand.list.reverse();
          }
          if (!cand.list) continue;
          move.splice(a, size, ...cand.list);
          done = true;
        }
      }
      if (!done) break;
      for (let i = move.length - 1; i > 0; i--) {
        if (move[i].steer !== move[i - 1].steer) continue;
        move[i - 1].dist += move[i].dist;
        move.splice(i, 1);
      }
    }
    return move;
  }

  // Goes through the plan move by move. The poses where the car changes
  // direction stay where they are, so the moves after a polished one still fit.
  function polish(parts) {
    const result = [];
    let x = startPose.x;
    let y = startPose.y;
    let th = startPose.th;
    let i = 0;
    while (i < parts.length) {
      const dir = parts[i].dir;
      let j = i;
      while (j < parts.length && parts[j].dir === dir) j++;
      const pieces = parts.slice(i, j).map((p) => ({ steer: p.steer, dist: p.dist }));
      // The way clear of a start pressed against something was checked in its
      // own way; a path is only checked from a pose with the full clearance.
      const fixed = i === 0 && seeds ? 1 : 0;
      for (const p of polishMove(pieces, x, y, th, dir, j === parts.length, fixed)) {
        result.push({ dir, steer: p.steer, dist: p.dist });
        arc(x, y, th, Math.tan(p.steer) / wb, dir * p.dist);
        x = out[0];
        y = out[1];
        th = out[2];
      }
      i = j;
    }
    return result;
  }

  // ------------------------------------------------------ start handling
  // Largest extra clearance (up to the planning clearance) the pose has, or
  // -1 when it collides outright.
  function freeExtra(x, y, th) {
    probe.x = x;
    probe.y = y;
    probe.th = th;
    if (collides(world, car, probe, 0)) return -1;
    if (!collides(world, car, probe, clearance)) return clearance;
    let lo = 0;
    let hi = clearance;
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2;
      if (collides(world, car, probe, mid)) hi = mid;
      else lo = mid;
    }
    return lo;
  }

  // A start closer to something than the planning clearance (a car resting
  // against a wall after a bump) first has to get clear. Each candidate arc
  // is advanced by no more than the room measured at the pose before, so it
  // cannot touch anything in between. Returns the poses where the normal
  // clearance is reached.
  function escapeSeeds(room) {
    const found = [];
    const lowStart = nearGoal(startPose.y, Math.sin(startPose.th), Math.cos(startPose.th));
    for (let di = 0; di < 2; di++) {
      const dir = di === 0 ? -1 : 1;
      if (lowStart && dir < 0) continue;
      for (const f of ESCAPE_FRACTIONS) {
        const steer = f === 0 ? 0 : f * car.maxSteer;
        const k = Math.tan(steer) / wb;
        const rate = sway(k);
        let s = 0;
        let e = room;
        let band = lowStart;
        for (let i = 0; i < 800; i++) {
          s += Math.max((0.8 * e) / rate, ESCAPE_FLOOR);
          if (s > ESCAPE_REACH) break;
          arc(startPose.x, startPose.y, startPose.th, k, dir * s);
          const px = out[0];
          const py = out[1];
          const pth = out[2];
          const ps = out[3];
          const pc = out[4];
          e = freeExtra(px, py, pth);
          if (e < 0) break;
          if (nearGoal(py, ps, pc)) {
            if (dir < 0) break;
            band = true;
          } else if (band) break;
          if (e >= clearance) {
            found.push({ x: px, y: py, th: pth, dir, steer, dist: s, band, goal: band && isGoal(py, ps, pc) });
            break;
          }
        }
      }
    }
    return found;
  }

  // The body's extent across the garage has to fit at every heading on the
  // way round. False when no way of turning from the start heading to the
  // goal heading fits.
  function canTurn() {
    const len = gxf - gxr;
    const wid = 2 * ghw;
    const room = bMaxX - bMinX;
    if (room > Math.hypot(len, wid)) return true;
    const stepA = 0.1 * DEG;
    for (let sign = -1; sign <= 1; sign += 2) {
      let ok = true;
      for (let a = 0; a <= TWO_PI; a += stepA) {
        const th = startPose.th + sign * a;
        if (len * Math.abs(Math.cos(th)) + wid * Math.abs(Math.sin(th)) >= room) {
          ok = false;
          break;
        }
        if (-Math.sin(th) >= cosTol) break;
      }
      if (ok) return true;
    }
    return false;
  }

  // -------------------------------------------------------------- result
  // Joins neighbouring pieces with the same direction and steering angle.
  function merge(parts) {
    const segments = [];
    for (const p of parts) {
      if (!(p.dist > 1e-9)) continue;
      const last = segments[segments.length - 1];
      if (last && last.dir === p.dir && last.steer === p.steer) last.dist += p.dist;
      else segments.push({ dir: p.dir < 0 ? -1 : 1, steer: p.steer === 0 ? 0 : p.steer, dist: p.dist });
    }
    return segments;
  }

  // The result for a list of segments, or null if it does not hold up: the
  // path has to pass the sim's own collision test and end in the sim's goal.
  function assemble(segments) {
    const poses = [{ x: startPose.x, y: startPose.y, th: startPose.th }];
    let px = startPose.x;
    let py = startPose.y;
    let pth = startPose.th;
    let moves = 0;
    let length = 0;
    let cost = 0;
    let lastDir = 0;
    let lastSteer = 0;
    for (const seg of segments) {
      const k = Math.tan(seg.steer) / wb;
      const checks = Math.max(1, Math.ceil((2 * seg.dist) / subStep(k)));
      for (let i = 1; i <= checks; i++) {
        arc(px, py, pth, k, (seg.dir * seg.dist * i) / checks);
        probe.x = out[0];
        probe.y = out[1];
        probe.th = out[2];
        if (collides(world, car, probe, 0)) return null;
      }
      const count = Math.max(1, Math.ceil(seg.dist / POSE_SPACING));
      for (let i = 1; i <= count; i++) {
        arc(px, py, pth, k, (seg.dir * seg.dist * i) / count);
        poses.push({ x: out[0], y: out[1], th: out[2] });
      }
      px = out[0];
      py = out[1];
      pth = out[2];
      length += seg.dist;
      cost += seg.dist;
      if (seg.dir !== lastDir) {
        if (lastDir !== 0) cost += MOVE_COST + steerCost(lastSteer, seg.steer, false);
        moves++;
        lastDir = seg.dir;
      } else {
        cost += steerCost(lastSteer, seg.steer, true);
      }
      lastSteer = seg.steer;
    }
    if (!isGoalPose(car, poses[poses.length - 1])) return null;
    return { result: { segments, moves, length, poses }, cost };
  }

  function buildResult(goalNode) {
    const parts = [];
    for (let n = goalNode; n > 0; n = nparent[n]) {
      if (nshot[n] >= 0) {
        const segs = shots[nshot[n]];
        for (let i = segs.length - 1; i >= 0; i--) parts.push(segs[i]);
      } else {
        parts.push({ dir: ndir[n], steer: nsteer[n], dist: ndist[n] });
      }
    }
    const raw = merge(parts.reverse());
    return assemble(merge(polish(raw))) || assemble(raw);
  }

  // -------------------------------------------------------------- passes
  let seeds = null; // escape poses, when the start is pressed against something
  let startFlag = 0;

  function beginPass(index) {
    pass = index;
    search.passStart = planner.expanded;
    search.bestGoal = Infinity;
    search.bestGoalNode = -1;
    search.shotEvery = 1;
    search.shotWait = 0;
    nHead = PASSES[index].headings;
    cell = cellOf(index);
    invCell = 1 / cell;
    invBin = nHead / TWO_PI;
    gridNy = Math.floor((bMaxY - bMinY) * invCell) + 1;
    rowStart = new Int32Array(gridNy);
    rowCount = new Int32Array(gridNy);
    rowBase = new Int32Array(gridNy);
    const cells = layout(cell, true);
    bestG = new Float32Array(cells * nHead * 2).fill(Infinity);

    stepLen = 2 * cell;
    let entries = 0;
    for (let si = 0; si < nSteer; si++) {
      nSub[si] = Math.max(1, Math.ceil(stepLen / subStep(curv[si]) - 1e-9));
      tabOff[si * 2] = entries;
      tabOff[si * 2 + 1] = entries + nSub[si] + 1;
      entries += 2 * (nSub[si] + 1);
    }
    tabX = new Float64Array(entries);
    tabY = new Float64Array(entries);
    tabC = new Float64Array(entries);
    tabS = new Float64Array(entries);
    tabA = new Float64Array(entries);
    for (let si = 0; si < nSteer; si++) {
      const k = curv[si];
      for (let di = 0; di < 2; di++) {
        for (let j = 0; j <= nSub[si]; j++) {
          const t = tabOff[si * 2 + di] + j;
          const ds = ((di === 0 ? 1 : -1) * stepLen * j) / nSub[si];
          const dth = ds * k;
          const sh = Math.sin(dth / 2);
          tabA[t] = dth;
          tabC[t] = Math.cos(dth);
          tabS[t] = Math.sin(dth);
          tabX[t] = dth === 0 ? ds : tabS[t] / k;
          tabY[t] = dth === 0 ? 0 : (2 * sh * sh) / k;
        }
      }
    }

    nodeCount = 0;
    outOfNodes = false;
    heapSize = 0;
    shots = [];
    const root = newNode(startPose.x, startPose.y, startPose.th, 0, -1, 0, 0, 0, -1, startFlag);
    if (!seeds) {
      heapPush(0, root);
      return;
    }
    for (const s of seeds) {
      if (s.goal) addGoal(s.x, s.y, s.th, s.dist, root, s.dir, s.steer, s.dist, -1);
      else addNode(s.x, s.y, s.th, s.dist, root, s.dir, s.steer, s.dist, keyOf(s.x, s.y, s.th, s.dir > 0 ? 0 : 1), s.band ? 1 : 0);
    }
  }

  function finish(status, reason) {
    planner.status = status;
    planner.reason = reason;
    if (status === 'found') planner.result = incumbent;
    // let go of the search's memory
    bestG = rowStart = rowCount = rowBase = null;
    tabX = tabY = tabC = tabS = tabA = null;
    nx = ny = nth = ng = nsteer = ndist = nparent = nkey = nshot = ndir = nflag = null;
    heapF = heapN = null;
    shots = null;
    heapSize = 0;
    nodeCount = 0;
  }

  // Expansions a later pass is expected to take, going by this one.
  function expectedWork(index) {
    const size = cellOf(index);
    const ratio = ((cell * cell) / (size * size)) * (PASSES[index].headings / nHead);
    return Math.max(planner.expanded - search.passStart, 500) * ratio;
  }

  // Takes a plan found at search cost g. Returns the pass that should have a
  // go at beating it, or -1. The grid after the next is taken when it fits
  // the budget twice over.
  function keep(built, g) {
    if (incumbent && built.cost >= incumbentCost) return -1;
    const fewer = !incumbent || built.result.moves < incumbent.moves;
    incumbent = built.result;
    incumbentCost = built.cost;
    const moves = incumbent.moves;
    if (!fewer || moves < REFINE_FROM) return -1;
    const room = Math.min(maxExpansions, REFINE_BASE + REFINE_PER_MOVE * moves) - planner.expanded;
    let next = -1;
    if (pass + 2 < PASSES.length && expectedWork(pass + 2) <= room / 2) next = pass + 2;
    else if (pass + 1 < PASSES.length && expectedWork(pass + 1) <= room) next = pass + 1;
    if (next < 0) return -1;
    search.pruneAt = g - REFINE_GAIN;
    search.refineStop = planner.expanded + 2 * expectedWork(next) + 10000;
    return next;
  }

  // Ends the pass with the plan that goal node n stands for. False when the
  // plan did not hold up and the search has to go on.
  function settle(n) {
    const built = buildResult(n);
    if (!built) {
      if (n === search.bestGoalNode) {
        search.bestGoal = Infinity;
        search.bestGoalNode = -1;
      }
      return false;
    }
    const next = keep(built, ng[n]);
    if (next < 0) finish('found', null);
    else beginPass(next);
    return true;
  }

  function init() {
    checkShapes();
    if (collides(world, car, startPose, 0)) return finish('failed', 'blocked-start');
    if (isGoalPose(car, startPose)) {
      incumbent = { segments: [], moves: 0, length: 0, poses: [{ ...startPose }] };
      return finish('found', null);
    }
    // the car cannot be in the lane, so it cannot leave
    if (doorX1 - doorX0 <= 2 * ghw) return finish('failed', 'exhausted');
    if (!canTurn()) return finish('failed', 'exhausted');
    startFlag = nearGoal(startPose.y, Math.sin(startPose.th), Math.cos(startPose.th)) ? 1 : 0;
    const room = freeExtra(startPose.x, startPose.y, startPose.th);
    if (room < clearance) {
      seeds = escapeSeeds(room);
      if (seeds.length === 0) return finish('failed', 'exhausted');
    }
    setupExits();
    beginPass(0);
  }

  function step(budget = 2000) {
    if (planner.status !== 'running') return planner.status;
    let left = Math.max(1, Math.floor(finite(budget, 2000)));
    while (left > 0 && planner.status === 'running') {
      if (heapSize === 0) {
        // searched out: a plan already held stands, otherwise try a finer grid
        if (incumbent) finish('found', null);
        else if (pass + 1 >= PASSES.length) finish('failed', 'exhausted');
        else beginPass(pass + 1);
        continue;
      }
      const f = heapF[0];
      const n = heapPop();
      if (nflag[n] === 2) {
        settle(n);
        continue;
      }
      const key = nkey[n];
      if (key >= 0) {
        if (bestG[key] !== Math.fround(ng[n])) continue;
        bestG[key] = -1;
      }
      if (planner.expanded >= maxExpansions || outOfNodes || planner.expanded >= search.refineStop) {
        // out of budget: the best plan seen so far has to do
        if (search.bestGoalNode >= 0 && settle(search.bestGoalNode)) continue;
        if (incumbent) finish('found', null);
        else finish('failed', 'limit');
        continue;
      }
      // Everything still open takes at least as many moves as the best goal
      // found, so only its length can still be beaten: stop looking after a while.
      if (search.bestGoalNode >= 0 && Math.floor(f / MOVE_COST) >= Math.floor(search.bestGoal / MOVE_COST)) {
        const patience = Math.max(PATIENCE_MIN, PATIENCE_SHARE * (search.goalAt - search.passStart));
        if (planner.expanded - search.goalAt >= patience && settle(search.bestGoalNode)) continue;
      }
      planner.expanded++;
      left--;
      expand(n);
      if (exits.length > 0 && ++search.shotWait >= search.shotEvery) {
        search.shotWait = 0;
        const got = tryShots(n);
        if (got > 0) search.shotEvery = 1;
        else if (got === 0 && search.shotEvery < SHOT_BACKOFF) search.shotEvery++;
      }
    }
    return planner.status;
  }

  init();
  return planner;
}

export function solve(world, car, start, opts = {}) {
  const planner = createPlanner(world, car, start, opts);
  while (planner.step(20000) === 'running');
  return planner.status === 'found' ? planner.result : null;
}

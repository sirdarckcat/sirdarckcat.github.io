// Unit tests for the solver. Run with: node --test parking/tests/planner.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../sim.js';
import { createPlanner, solve } from '../planner.js';

const DT = 1 / 120;

// ------------------------------------------------------------- helpers

// Seeded random numbers in [0, 1), so every run sees the same cases.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function setup(garage, carSpec) {
  const car = S.normalizeCar(carSpec);
  return { car, world: S.buildWorld(garage, car) };
}

function plan(world, car, start, opts) {
  const planner = createPlanner(world, car, start, opts);
  const t0 = performance.now();
  let calls = 0;
  while (planner.step(5000) === 'running') calls++;
  return { planner, ms: performance.now() - t0, calls };
}

// Drives the segments through the sim from a pose, the way the page does.
function replay(world, car, start, segments, steer = 0) {
  const state = S.createState(world);
  state.x = start.x;
  state.y = start.y;
  state.th = start.th;
  state.steer = steer;
  const ap = S.createAutopilot(segments, car);
  let rest = 0;
  for (let i = 0; i < 3000000 && !state.done; i++) {
    S.stepSim(state, world, car, S.autopilotInput(ap, state), DT);
    if (ap.done && state.v === 0 && ++rest > 5) break;
  }
  return state;
}

// Everything the spec promises about a result, including the replay.
function checkPlan(world, car, start, result, label, steer = 0) {
  const { segments, poses } = result;
  assert.ok(Array.isArray(segments) && Array.isArray(poses), `${label}: shape`);
  let moves = 0;
  let length = 0;
  let lastDir = 0;
  let end = { x: start.x, y: start.y, th: start.th };
  segments.forEach((seg, i) => {
    assert.ok(seg.dir === 1 || seg.dir === -1, `${label}: dir of segment ${i}`);
    assert.ok(Number.isFinite(seg.dist) && seg.dist > 0, `${label}: dist of segment ${i}`);
    assert.ok(Number.isFinite(seg.steer) && Math.abs(seg.steer) <= car.maxSteer, `${label}: steer of segment ${i} within the lock`);
    if (i > 0) {
      const prev = segments[i - 1];
      assert.ok(prev.dir !== seg.dir || prev.steer !== seg.steer, `${label}: segments ${i - 1} and ${i} should have been merged`);
    }
    if (seg.dir !== lastDir) {
      moves++;
      lastDir = seg.dir;
    }
    length += seg.dist;
    end = S.stepPose(end, seg.steer, seg.dir * seg.dist, car.wheelbase);
  });
  assert.equal(result.moves, moves, `${label}: moves`);
  assert.ok(Math.abs(result.length - length) < 1e-9, `${label}: length`);

  assert.deepEqual(poses[0], { x: start.x, y: start.y, th: start.th }, `${label}: first pose is the start`);
  const last = poses[poses.length - 1];
  assert.ok(
    Math.hypot(last.x - end.x, last.y - end.y) < 1e-6 && Math.abs(last.th - end.th) < 1e-6,
    `${label}: last pose is the end of the segments`,
  );
  assert.ok(S.isGoalPose(car, last), `${label}: last pose is a goal pose`);
  for (let i = 0; i < poses.length; i++) {
    if (i > 0)
      assert.ok(Math.hypot(poses[i].x - poses[i - 1].x, poses[i].y - poses[i - 1].y) <= 0.1 + 1e-9, `${label}: pose spacing at ${i}`);
    assert.ok(!S.collides(world, car, poses[i]), `${label}: pose ${i} collides`);
  }

  const state = replay(world, car, start, segments, steer);
  assert.ok(
    state.done && state.result === 'success',
    `${label}: replay did not reach success (${JSON.stringify({ x: state.x, y: state.y, th: state.th })})`,
  );
  assert.equal(state.bumps, 0, `${label}: replay bumped`);
  assert.equal(state.moves, result.moves, `${label}: replay took a different number of moves`);
}

function randomCase(r) {
  const car = S.normalizeCar({
    length: 2.6 + r() * 3.8,
    width: 1.4 + r() * 0.8,
    maxSteerDeg: 24 + r() * 26,
    margin: r() < 0.5 ? 0 : r() * 0.2,
  });
  const kind = r();
  const scale = kind < 0.45 ? 1.15 + r() * 0.5 : kind < 0.8 ? 1.5 + r() * 1.5 : 3 + r() * 4;
  const width = Math.max(2.2, car.length * scale * (0.8 + r() * 0.5));
  const depth = Math.max(2.2, car.length * scale * (0.8 + r() * 0.5));
  const doorWidth = Math.min(width, car.width + 2 * car.margin + 0.1 + r() * r() * 2.5);
  const doorOffset = (r() - 0.5) * (width - doorWidth) * (r() < 0.3 ? 0 : 1);
  const obstacles = [];
  const count = r() < 0.5 ? 0 : 1 + Math.floor(r() * 3);
  for (let i = 0; i < count; i++) {
    const pillar = r() < 0.5;
    obstacles.push({
      kind: pillar ? 'pillar' : 'box',
      x: (r() - 0.5) * width,
      y: r() * depth,
      w: pillar ? 0.3 + r() * 0.3 : 0.5 + r() * 1.5,
      h: pillar ? 0.3 + r() * 0.3 : 0.5 + r() * 1.5,
      rot: r() < 0.5 ? 0 : r() * 90,
    });
  }
  return { car, world: S.buildWorld({ width, depth, doorWidth, doorOffset, obstacles }, car) };
}

// Where a careless driver ends up: random throttle and steering, bumps included.
function drivenStart(world, car, r) {
  const state = S.createState(world);
  let throttle = 1;
  let steer = 0;
  const steps = 200 + Math.floor(r() * 2500);
  for (let i = 0; i < steps && !state.done; i++) {
    if (i % 60 === 0) {
      const q = r();
      throttle = q < 0.55 ? 1 : q < 0.9 ? -1 : 0;
      if (state.y < -1 && state.th > 0) throttle = 1;
      steer = (r() * 2 - 1) * car.maxSteer;
    }
    S.stepSim(state, world, car, { throttle, steer }, DT);
  }
  for (let i = 0; i < 600 && state.v !== 0; i++) S.stepSim(state, world, car, { throttle: 0, steer }, DT);
  return state;
}

function randomFreePose(world, car, r) {
  const b = world.bounds;
  for (let i = 0; i < 400; i++) {
    const pose = { x: b.minX + r() * (b.maxX - b.minX), y: r() * b.maxY, th: (r() * 2 - 1) * 3 * Math.PI };
    if (!S.collides(world, car, pose)) return pose;
  }
  return null;
}

// ---------------------------------------------------------------- tests

test('default garage and car: found quickly, in a sensible number of moves', () => {
  const { car, world } = setup(S.DEFAULT_GARAGE, S.DEFAULT_CAR);
  const { planner, ms } = plan(world, car, world.start);
  assert.equal(planner.status, 'found');
  assert.equal(planner.reason, null);
  const r = planner.result;
  checkPlan(world, car, world.start, r, 'default');
  // a 4.28 m car with an 11 m turning circle in a 6 x 6 m box: about a 13-point turn
  assert.ok(r.moves >= 3 && r.moves <= 15, `moves = ${r.moves}`);
  assert.ok(r.length > 10 && r.length < 35, `length = ${r.length}`);
  assert.ok(planner.expanded < 150000, `expanded = ${planner.expanded}`);
  assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
});

test('every garage preset with every car preset is found or failed, and found plans replay', () => {
  const found = [];
  for (const g of S.GARAGE_PRESETS) {
    for (const c of S.CAR_PRESETS) {
      const { car, world } = setup(g, c);
      const { planner, ms } = plan(world, car, world.start);
      const label = `${g.id}/${c.id}`;
      assert.ok(planner.status === 'found' || planner.status === 'failed', `${label}: status ${planner.status}`);
      assert.ok(ms < 5000, `${label}: took ${ms.toFixed(0)} ms`);
      if (planner.status === 'found') {
        checkPlan(world, car, world.start, planner.result, label);
        found.push(label);
      } else {
        assert.ok(['exhausted', 'limit'].includes(planner.reason), `${label}: reason ${planner.reason}`);
        assert.equal(planner.result, null, `${label}: result`);
      }
    }
  }
  for (const label of ['double/city', 'double/compact', 'yard/compact', 'yard/pickup', 'side-door/compact', 'hall/sedan', 'narrow/city']) {
    assert.ok(found.includes(label), `${label} should be solvable`);
  }
  // wider than the garage when diagonal: cannot turn at all
  for (const label of ['double/pickup', 'narrow/compact', 'narrow/pickup']) assert.ok(!found.includes(label), `${label} should fail`);
});

test('roomy garages are solved in one or three moves', () => {
  const big = setup({ width: 20, depth: 20, doorWidth: 3 }, S.DEFAULT_CAR);
  const a = plan(big.world, big.car, big.world.start);
  assert.equal(a.planner.status, 'found');
  assert.equal(a.planner.result.moves, 1);
  checkPlan(big.world, big.car, big.world.start, a.planner.result, '20 x 20');

  const yard = setup(
    S.GARAGE_PRESETS.find((g) => g.id === 'yard'),
    S.DEFAULT_CAR,
  );
  const b = plan(yard.world, yard.car, yard.world.start);
  assert.equal(b.planner.status, 'found');
  assert.equal(b.planner.result.moves, 3);
  checkPlan(yard.world, yard.car, yard.world.start, b.planner.result, 'yard');
});

test('tight garages that need many short shuffles are solved', () => {
  const cases = [
    ['compact in 5.2 x 5.2', { width: 5.2, depth: 5.2, doorWidth: 2.6 }, S.DEFAULT_CAR],
    ['suv in 6 x 6', S.DEFAULT_GARAGE, S.CAR_PRESETS.find((c) => c.id === 'suv')],
    ['sedan in 6 x 6', S.DEFAULT_GARAGE, S.CAR_PRESETS.find((c) => c.id === 'sedan')],
  ];
  for (const [label, g, c] of cases) {
    const { car, world } = setup(g, c);
    const { planner, ms } = plan(world, car, world.start);
    assert.equal(planner.status, 'found', label);
    assert.ok(planner.result.moves > 15, `${label}: moves = ${planner.result.moves}`);
    assert.ok(ms < 5000, `${label}: took ${ms.toFixed(0)} ms`);
    checkPlan(world, car, world.start, planner.result, label);
  }
});

test('a narrow door is threaded both ways', () => {
  // 4 cm to spare on each side, 1 cm more than the clearance the plan keeps
  const { car, world } = setup({ width: 9, depth: 8, doorWidth: 1.87 }, S.DEFAULT_CAR);
  const { planner } = plan(world, car, world.start);
  assert.equal(planner.status, 'found');
  checkPlan(world, car, world.start, planner.result, 'narrow door');
});

test('impossible cases fail fast', () => {
  // narrower than the car's diagonal
  let s = setup({ width: 3, depth: 5.2, doorWidth: 2.5 }, S.DEFAULT_CAR);
  let p = plan(s.world, s.car, s.world.start);
  assert.equal(p.planner.status, 'failed');
  assert.equal(p.planner.reason, 'exhausted');
  assert.equal(p.planner.result, null);
  assert.ok(p.ms < 1000, `narrow garage took ${p.ms.toFixed(0)} ms`);
  assert.equal(solve(s.world, s.car, s.world.start), null);

  // door narrower than the car: the start itself is in the lane walls
  s = setup({ width: 6, depth: 6, doorWidth: 1.5 }, S.DEFAULT_CAR);
  assert.equal(s.world.startBlocked, true);
  p = plan(s.world, s.car, s.world.start);
  assert.equal(p.planner.status, 'failed');
  assert.equal(p.planner.reason, 'blocked-start');
  assert.equal(p.planner.expanded, 0);
  assert.ok(p.ms < 200);

  // door wide enough for the car, but not with the clearance the plan keeps
  s = setup({ width: 6, depth: 6, doorWidth: 1.83 }, S.DEFAULT_CAR);
  assert.equal(s.world.startBlocked, false);
  p = plan(s.world, s.car, s.world.start);
  assert.equal(p.planner.status, 'failed');
  assert.equal(p.planner.reason, 'exhausted');
  assert.ok(p.ms < 200);

  // start inside an obstacle
  s = setup({ width: 6, depth: 6, doorWidth: 2.6, obstacles: [{ kind: 'box', x: 0, y: 3, w: 1, h: 1, rot: 0 }] }, S.DEFAULT_CAR);
  p = plan(s.world, s.car, { x: 0, y: 2, th: Math.PI / 2 });
  assert.equal(p.planner.status, 'failed');
  assert.equal(p.planner.reason, 'blocked-start');

  // a box across the doorway: the reachable space is searched out
  s = setup({ width: 6, depth: 6, doorWidth: 2.6, obstacles: [{ kind: 'box', x: 0, y: 1.5, w: 3, h: 0.4, rot: 0 }] }, S.DEFAULT_CAR);
  p = plan(s.world, s.car, s.world.start);
  assert.equal(p.planner.status, 'failed');
  assert.equal(p.planner.reason, 'exhausted');
  assert.ok(p.ms < 5000, `blocked doorway took ${p.ms.toFixed(0)} ms`);
});

test('the expansion cap ends the search with reason "limit"', () => {
  const { car, world } = setup(
    S.DEFAULT_GARAGE,
    S.CAR_PRESETS.find((c) => c.id === 'suv'),
  );
  const planner = createPlanner(world, car, world.start, { maxExpansions: 3000 });
  let calls = 0;
  while (planner.step(1000) === 'running') calls++;
  assert.equal(planner.status, 'failed');
  assert.equal(planner.reason, 'limit');
  assert.equal(planner.result, null);
  assert.equal(planner.expanded, 3000);
  assert.ok(calls <= 4);
});

test('a larger cap, as the page passes it, finds the plan that lies just past the default one', () => {
  const { car, world } = setup(
    S.GARAGE_PRESETS.find((g) => g.id === 'triple'),
    S.CAR_PRESETS.find((c) => c.id === 'pickup'),
  );
  const short = plan(world, car, world.start);
  assert.equal(short.planner.status, 'failed');
  assert.equal(short.planner.reason, 'limit');
  const long = plan(world, car, world.start, { maxExpansions: 2000000 });
  assert.equal(long.planner.status, 'found', `not found within 2,000,000 expansions (${long.planner.reason})`);
  assert.ok(long.planner.expanded > short.planner.expanded && long.planner.expanded < 2000000);
  checkPlan(world, car, world.start, long.planner.result, 'triple garage, pickup');
});

test('a smaller budget gives a rougher plan, not a broken one', () => {
  const { car, world } = setup(S.DEFAULT_GARAGE, S.DEFAULT_CAR);
  const full = solve(world, car, world.start);
  const quick = createPlanner(world, car, world.start, { maxExpansions: 8000 });
  while (quick.step() === 'running');
  assert.equal(quick.status, 'found');
  assert.ok(quick.expanded <= 8000);
  checkPlan(world, car, world.start, quick.result, 'small budget');
  assert.ok(quick.result.moves >= full.moves, `${quick.result.moves} moves with a small budget, ${full.moves} with the full one`);
});

test('a start that already is a goal pose needs no driving', () => {
  const { car, world } = setup(S.DEFAULT_GARAGE, S.DEFAULT_CAR);
  const start = { x: 0, y: -2, th: -Math.PI / 2 };
  const planner = createPlanner(world, car, start);
  assert.equal(planner.status, 'found');
  assert.deepEqual(planner.result.segments, []);
  assert.equal(planner.result.moves, 0);
  assert.equal(planner.result.length, 0);
  assert.deepEqual(planner.result.poses, [start]);
  assert.equal(planner.step(), 'found');
  assert.equal(planner.expanded, 0);
  const state = replay(world, car, start, planner.result.segments);
  assert.ok(state.done && state.result === 'success');
});

test('step() works in slices: running until done, expanded grows, then the status stays', () => {
  const { car, world } = setup(S.DEFAULT_GARAGE, S.DEFAULT_CAR);
  const planner = createPlanner(world, car, world.start);
  assert.equal(planner.status, 'running');
  assert.equal(planner.expanded, 0);
  assert.equal(planner.result, null);
  let last = 0;
  let calls = 0;
  for (;;) {
    const status = planner.step(700);
    calls++;
    assert.equal(status, planner.status);
    assert.ok(planner.expanded >= last && planner.expanded <= last + 700, 'at most the budget per call');
    if (status !== 'running') break;
    assert.equal(planner.expanded, last + 700, 'a running call uses its whole budget');
    assert.equal(planner.result, null);
    last = planner.expanded;
  }
  assert.ok(calls > 10);
  assert.equal(planner.status, 'found');
  const expanded = planner.expanded;
  assert.equal(planner.step(700), 'found');
  assert.equal(planner.step(), 'found');
  assert.equal(planner.expanded, expanded);

  // the default budget
  const other = createPlanner(world, car, world.start);
  assert.equal(other.step(), 'running');
  assert.equal(other.expanded, 2000);
  assert.equal(other.step(1), 'running');
  assert.equal(other.expanded, 2001);
});

test('the same input gives the same plan, whatever the slicing', () => {
  const { car, world } = setup(S.DEFAULT_GARAGE, S.DEFAULT_CAR);
  const a = createPlanner(world, car, world.start);
  while (a.step(5000) === 'running');
  const b = createPlanner(world, car, world.start);
  while (b.step(137) === 'running');
  assert.equal(a.expanded, b.expanded);
  assert.deepEqual(a.result, b.result);
  assert.deepEqual(solve(world, car, world.start), a.result);

  const hall = setup(
    S.GARAGE_PRESETS.find((g) => g.id === 'hall'),
    S.DEFAULT_CAR,
  );
  assert.deepEqual(solve(hall.world, hall.car, hall.world.start), solve(hall.world, hall.car, hall.world.start));
});

test('options: clearance is kept, an unwrapped start heading is fine', () => {
  const { car, world } = setup(
    S.GARAGE_PRESETS.find((g) => g.id === 'yard'),
    S.DEFAULT_CAR,
  );
  const wide = solve(world, car, world.start, { clearance: 0.15 });
  assert.ok(wide);
  checkPlan(world, car, world.start, wide, 'clearance 0.15');
  // between two checked poses the body may come a little closer than the clearance
  for (const pose of wide.poses) assert.ok(!S.collides(world, car, pose, 0.1), 'pose closer than 10 cm');

  const turned = { x: world.start.x, y: world.start.y, th: world.start.th + 4 * Math.PI };
  const r = solve(world, car, turned);
  assert.ok(r);
  checkPlan(world, car, turned, r, 'unwrapped heading');
  assert.ok(Math.abs(r.poses[1].th - turned.th) < 1, 'poses carry on from the heading given');
});

test('walls the solver does not expect are respected all the same', () => {
  // a partition across the middle of the garage, with a gap on the right
  const { car, world } = setup({ width: 9, depth: 9, doorWidth: 3 }, S.DEFAULT_CAR);
  world.walls.push({ ax: -4.5, ay: 5.2, bx: 1.5, by: 5.2, kind: 'wall' });
  const open = setup({ width: 9, depth: 9, doorWidth: 3 }, S.DEFAULT_CAR);
  const { planner } = plan(world, car, world.start);
  assert.equal(planner.status, 'found');
  checkPlan(world, car, world.start, planner.result, 'partition');
  const free = solve(open.world, open.car, open.world.start);
  assert.ok(planner.result.moves >= free.moves, 'the partition cannot make it easier');

  // a stub of wall too small to be noticed up front still must not be driven through
  const stub = setup({ width: 9, depth: 9, doorWidth: 3 }, S.DEFAULT_CAR);
  stub.world.walls.push({ ax: 1.2, ay: 4.6, bx: 1.25, by: 4.6, kind: 'wall' });
  const r = solve(stub.world, stub.car, stub.world.start);
  if (r) checkPlan(stub.world, stub.car, stub.world.start, r, 'stub');
});

test('from a car resting against a wall after a bump', () => {
  const { car, world } = setup(S.DEFAULT_GARAGE, S.DEFAULT_CAR);
  const drives = [
    ['nose on the back wall', [[1, 0, 2000]]],
    [
      'corner on a side wall',
      [
        [1, 0, 420],
        [1, car.maxSteer, 1500],
      ],
    ],
    [
      'tail on the back wall',
      [
        [1, 0, 420],
        [1, car.maxSteer, 300],
        [-1, -car.maxSteer, 1500],
      ],
    ],
    [
      'scraping along a side wall',
      [
        [1, 0, 400],
        [1, -car.maxSteer, 260],
        [1, car.maxSteer * 0.6, 1500],
      ],
    ],
  ];
  for (const [label, legs] of drives) {
    const state = S.createState(world);
    for (const [throttle, steer, steps] of legs) {
      for (let i = 0; i < steps; i++) S.stepSim(state, world, car, { throttle, steer }, DT);
    }
    for (let i = 0; i < 600 && state.v !== 0; i++) S.stepSim(state, world, car, { throttle: 0, steer: state.steer }, DT);
    assert.ok(state.bumps > 0, `${label}: the drive should have bumped`);
    const start = { x: state.x, y: state.y, th: state.th };
    assert.ok(!S.collides(world, car, start));
    assert.ok(S.collides(world, car, start, 0.001), `${label}: should be resting within a millimetre of the wall`);
    const { planner } = plan(world, car, start);
    assert.equal(planner.status, 'found', label);
    checkPlan(world, car, start, planner.result, label, state.steer);
  }
});

test('fuzz: random garages, cars, doors, obstacles and margins from the lane', () => {
  let found = 0;
  let failed = 0;
  for (let i = 0; i < 160; i++) {
    const r = rng(7000 + i);
    const { car, world } = randomCase(r);
    const planner = createPlanner(world, car, world.start, { maxExpansions: 40000 });
    while (planner.step(4000) === 'running');
    const label = `fuzz ${7000 + i}`;
    if (planner.status === 'found') {
      found++;
      checkPlan(world, car, world.start, planner.result, label);
    } else {
      failed++;
      assert.equal(planner.status, 'failed', label);
      assert.ok(['blocked-start', 'exhausted', 'limit'].includes(planner.reason), `${label}: reason ${planner.reason}`);
      assert.equal(planner.reason === 'blocked-start', world.startBlocked, `${label}: blocked-start`);
      assert.ok(planner.expanded <= 40000, `${label}: expanded`);
    }
  }
  assert.ok(found >= 80, `only ${found} of 160 found`);
  assert.ok(failed >= 10, `only ${failed} of 160 failed`);
});

test('fuzz: starts from the middle of a manoeuvre', () => {
  let found = 0;
  let pressed = 0;
  for (let i = 0; i < 90; i++) {
    const r = rng(9000 + i);
    const { car, world } = randomCase(r);
    if (world.startBlocked) continue;
    const starts = [];
    const driven = drivenStart(world, car, r);
    if (!driven.done) starts.push(['driven', { x: driven.x, y: driven.y, th: driven.th }, driven.steer]);
    const loose = randomFreePose(world, car, r);
    if (loose) starts.push(['free', loose, 0]);
    for (const [kind, start, steer] of starts) {
      const label = `fuzz ${9000 + i} ${kind}`;
      const planner = createPlanner(world, car, start, { maxExpansions: 40000 });
      while (planner.step(4000) === 'running');
      if (planner.status !== 'found') {
        assert.ok(['exhausted', 'limit'].includes(planner.reason), `${label}: reason ${planner.reason}`);
        continue;
      }
      found++;
      if (S.collides(world, car, start, 0.03)) pressed++;
      checkPlan(world, car, start, planner.result, label, steer);
    }
  }
  assert.ok(found >= 90, `only ${found} found`);
  assert.ok(pressed >= 5, `only ${pressed} plans from a start closer than the clearance`);
});

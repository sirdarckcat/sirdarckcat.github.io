// Parking turn-around simulator: the page. Runs the kernel at a fixed step,
// reads the driver's hands (keys, pedals, steering slider) and drives the
// instruments, the plan view and the solver.
import * as S from './sim.js';
import { createPlanner } from './planner.js';
import { createScene } from './scene.js';
import { createPanels } from './panels.js';
import { loadStored, saveStored, readHash, writeHash, encodeHash, currentHash } from './store.js';
import { fmtTime, lengthParts, plural, onMedia } from './util.js';

const DT = 1 / 120;
const MAX_STEPS = 2400; // per frame; beyond this the simulation drops time instead of stalling
const SEARCH_SLICE_MS = 8;
const GARAGE_KEYS = ['width', 'depth', 'doorWidth', 'doorOffset'];
const CAR_KEYS = ['length', 'width', 'wheelbase', 'frontOverhang', 'maxSteerDeg', 'margin'];
const COS_TOL = Math.cos(S.GOAL_TOL);

const $ = (id) => document.getElementById(id);
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));

// ------------------------------------------------------------- model

const opts = { maxSpeed: S.DEFAULTS.maxSpeed, watchSpeed: 1, autoCentre: false, guides: true, trail: true, grid: true, orient: 'bottom' };
let garage = S.normalizeGarage(S.START_GARAGE);
let car = S.normalizeCar(S.DEFAULT_CAR);

function setOptionValue(key, value) {
  if (key === 'maxSpeed') {
    const v = Number(value);
    if (Number.isFinite(v)) opts.maxSpeed = Math.round(S.clamp(v, 0.2, 4) * 100) / 100;
  } else if (key === 'watchSpeed') {
    if ([1, 2, 4].includes(Number(value))) opts.watchSpeed = Number(value);
  } else if (key === 'orient') {
    opts.orient = value === 'left' ? 'left' : 'bottom';
  } else if (key in opts) {
    opts[key] = !!value;
  }
}

let staleLink = false;
{
  const stored = loadStored();
  if (stored) {
    if (stored.garage) garage = S.normalizeGarage(stored.garage);
    if (stored.car) car = S.normalizeCar(stored.car);
    if (stored.opts && typeof stored.opts === 'object') for (const k of Object.keys(opts)) if (k in stored.opts) setOptionValue(k, stored.opts[k]);
  }
  // A link wins over what is stored, unless it is the address this page was
  // still showing when it last saved: then the stored settings are newer.
  const link = readHash();
  staleLink = !!stored && typeof stored.link === 'string' && stored.link === currentHash();
  if (link && !staleLink) {
    if (link.garage) garage = S.normalizeGarage(link.garage);
    if (link.car) car = S.normalizeCar(link.car);
  }
}

let world = S.buildWorld(garage, car);
garage = world.garage;
let state = S.createState(world);

// the run so far: one snapshot per move for undo, and the bump marks
const run = { history: [], marks: [], flashes: [] };
let plan = null; // a solver result and the state it was made for
let search = null; // a solver run in progress
let playback = null; // the autopilot driving the plan
let notice = ''; // a message that stays until the driver moves on
let noticeLamp = 'idle';
let noticeHold = 0; // time until which driving does not wipe the message
let lamp = 'idle'; // state shown by the lamp beside the status line
let finishedBy = 'you';
let selected = -1; // obstacle picked for editing
let timeScale = 1;
let sceneDirty = true;

// the driver's inputs: what holds each control, by key code or pointer
const held = { fwd: new Set(), rev: new Set(), left: new Set(), right: new Set() };
let steerTarget = 0; // rad; where the steering slider sits
let keySteer = false; // a steering key is turning the wheel
let nudge = null; // the least a tap on a steering key turns the wheel
let sliderDrag = null;

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const touchFirst = window.matchMedia('(hover: none)').matches;

// ----------------------------------------------------------- elements

const el = {
  app: $('app'),
  statusbar: $('statusbar'),
  status: $('status'),
  lamp: $('status-lamp'),
  progress: $('solve-progress'),
  undo: $('btn-undo'),
  reset: $('btn-reset'),
  solve: $('btn-solve'),
  solveLabel: $('btn-solve-label'),
  solveIdle: $('btn-solve-idle'),
  solveBusy: $('btn-solve-busy'),
  play: $('btn-play'),
  playLabel: $('btn-play-label'),
  playIdle: $('btn-play-idle'),
  playBusy: $('btn-play-busy'),
  result: $('result'),
  gear: $('hud-gear'),
  gearText: $('hud-gear-text'),
  auto: $('hud-auto'),
  speed: $('hud-speed'),
  kmh: $('hud-kmh'),
  turnCell: $('hud-turn-cell'),
  turn: $('hud-turn'),
  turnBar: $('turn-bar-fill'),
  dialFill: $('dial-fill'),
  dialNeedle: $('dial-needle'),
  clearCell: $('hud-clear-cell'),
  clear: $('hud-clear'),
  clearUnit: $('hud-clear-unit'),
  moves: $('hud-moves'),
  dist: $('hud-dist'),
  bumpsCell: $('hud-bumps-cell'),
  bumps: $('hud-bumps'),
  time: $('hud-time'),
  steer: $('steer'),
  knob: $('steer-knob'),
  fill: $('steer-fill'),
  ticks: $('steer-ticks'),
  wheel: $('wheel-rot'),
  angle: $('steer-angle'),
  dir: $('steer-dir'),
  forward: $('btn-forward'),
  reverse: $('btn-reverse'),
  centre: $('btn-center'),
  canvas: $('view'),
};

const scene = createScene(el.canvas, () => {
  drawScene(performance.now());
  placeStamp();
});
scene.setGrid(opts.grid);
scene.setOrient(opts.orient);
scene.setWorld(world, car);
el.app.classList.toggle('plan-left', opts.orient === 'left');

// ------------------------------------------------------- run control

function dropPlan() {
  if (!plan) return;
  plan = null;
  scene.setPlan(null);
  sceneDirty = true;
}

function stopPlayback() {
  if (!playback) return;
  const p = playback;
  playback = null;
  steerTarget = state.steer;
  sceneDirty = true;
  p.resolve();
}

function endSearch(reason, text, lampKind) {
  const s = search;
  search = null;
  notice = text;
  noticeLamp = lampKind;
  noticeHold = 0;
  s.resolve({ status: 'failed', reason, expanded: s.planner ? s.planner.expanded : 0 });
}

function cancelSearch() {
  if (search) endSearch('cancelled', 'Search cancelled.', 'idle');
}

// Back to the lane. A plan made from the start pose survives when keepPlan is set.
function restart(keepPlan) {
  stopPlayback();
  cancelSearch();
  state = S.createState(world);
  run.history.length = 0;
  run.marks.length = 0;
  run.flashes.length = 0;
  scene.trailReset();
  steerTarget = 0;
  nudge = null;
  notice = '';
  acc = 0;
  if (plan && !(keepPlan && plan.fromStart)) dropPlan();
  sceneDirty = true;
}

function runMark() {
  return { historyLen: run.history.length, trail: scene.trailMark(), marksLen: run.marks.length };
}

function truncateRun(mark) {
  run.history.length = Math.min(run.history.length, mark.historyLen);
  run.marks.length = Math.min(run.marks.length, mark.marksLen);
  run.flashes.length = 0;
  scene.trailCut(mark.trail);
}

// Back to the moment just before the latest move began.
function undo() {
  stopPlayback();
  cancelSearch();
  const h = run.history.pop();
  if (!h) return;
  state = h.state;
  truncateRun({ ...h.mark, historyLen: run.history.length });
  steerTarget = state.steer;
  nudge = null;
  notice = '';
  // a plan stays only while the car is still somewhere on its own playback
  if (plan && run.history.length < plan.mark.historyLen) dropPlan();
  sceneDirty = true;
}

// Any driving input hands the car back to the driver.
function takeControl(driving) {
  if (playback) {
    stopPlayback();
    notice = 'You have the car. The autopilot let go.';
    noticeLamp = 'idle';
    // long enough to be read when the takeover is a press on a pedal
    noticeHold = performance.now() + 2500;
  }
  if (driving && search) cancelSearch();
}

// ------------------------------------------------------------ config

// origin: the form control the change was typed into, if any. Every other
// field that has the caret is left as it is.
function applyConfig(partial, origin = null) {
  if (partial && partial.garage) {
    const next = { ...garage };
    for (const k of GARAGE_KEYS) if (partial.garage[k] !== undefined) next[k] = partial.garage[k];
    if (Array.isArray(partial.garage.obstacles)) next.obstacles = partial.garage.obstacles;
    garage = S.normalizeGarage(next);
  }
  if (partial && partial.car) {
    const next = pick(car, CAR_KEYS);
    for (const k of CAR_KEYS) if (partial.car[k] !== undefined) next[k] = partial.car[k];
    car = S.normalizeCar(next);
  }
  world = S.buildWorld(garage, car);
  garage = world.garage;
  if (selected >= garage.obstacles.length) selected = -1;
  restart(false);
  scene.setWorld(world, car);
  clearAt.x = NaN;
  syncSteerScale();
  panels.sync(origin);
  schedulePersist();
}

// Saves the settings and puts them in the address. A page on its way out
// cannot count on the address change, so it notes the address it leaves.
let persistTimer = 0;
function persist(leaving = false) {
  clearTimeout(persistTimer);
  persistTimer = 0;
  const before = currentHash();
  writeHash(garage, car);
  saveStored({ v: 1, garage, car: pick(car, CAR_KEYS), opts, link: leaving ? before : currentHash() });
}
function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persist, 300);
}

function applyOrient() {
  scene.setOrient(opts.orient);
  el.app.classList.toggle('plan-left', opts.orient === 'left');
}

const app = {
  get garage() {
    return garage;
  },
  get car() {
    return car;
  },
  get selected() {
    return selected;
  },
  opts,
  applyConfig,
  setOption(key, value) {
    setOptionValue(key, value);
    if (key === 'grid') scene.setGrid(opts.grid);
    if (key === 'orient') applyOrient();
    sceneDirty = true;
    placeStamp();
    schedulePersist();
  },
  select(i) {
    selected = i;
    panels.syncObstacles(null);
    sceneDirty = true;
  },
  handBack,
};
const panels = createPanels(app);

// ------------------------------------------------------------ solver

function solve() {
  if (search) return search.promise;
  stopPlayback();
  if (state.done) restart(false);
  dropPlan();
  notice = '';
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  search = { planner: null, budget: 64, resolve, promise };
  return promise;
}

function failureText(reason, expanded) {
  if (reason === 'blocked-start') return world.startBlocked ? blockedText() : 'No plan: the car is touching something where it stands. Back it off first.';
  if (reason === 'error') return 'The search broke off with an error. Change a dimension a little and try again.';
  if (reason === 'limit') return `No turn-around found. The search stopped after ${expanded.toLocaleString('en-US')} positions; a longer manoeuvre may still exist.`;
  if (garage.obstacles.length) return 'No turn-around found around these obstacles. Every position the car can reach was tried.';
  return 'No turn-around found for these dimensions. Every position the car can reach was tried.';
}

// Runs the search for a few milliseconds; called once per frame.
function searchSlice() {
  if (!search) return;
  if (!search.planner && state.v !== 0) return; // plan from where the car comes to rest
  let status;
  try {
    if (!search.planner) search.planner = createPlanner(world, car, { x: state.x, y: state.y, th: state.th });
    const planner = search.planner;
    const t0 = performance.now();
    let t = t0;
    status = planner.status;
    // bites sized so that one of them stays within a few milliseconds
    while (status === 'running' && t - t0 < SEARCH_SLICE_MS) {
      status = planner.step(search.budget);
      const t1 = performance.now();
      if (t1 - t > 3) search.budget = Math.max(16, search.budget >> 1);
      else if (t1 - t < 1) search.budget = Math.min(2000, search.budget * 2);
      t = t1;
    }
  } catch (err) {
    console.error(err);
    endSearch('error', failureText('error', 0), 'warn');
    return;
  }
  if (status === 'running') return;
  const planner = search.planner;
  if (status !== 'found') {
    endSearch(planner.reason, failureText(planner.reason, planner.expanded), 'warn');
    return;
  }
  const s = search;
  search = null;
  const result = planner.result;
  // which move each segment belongs to, for the playback readout
  const segMove = [];
  let move = -1;
  let dir = 0;
  for (const seg of result.segments) {
    if (seg.dir !== dir) {
      dir = seg.dir;
      move++;
    }
    segMove.push(move);
  }
  plan = { result, segMove, snapshot: { ...state }, mark: runMark(), fromStart: state.moves === 0 && state.dist === 0 };
  scene.setPlan(result, state);
  sceneDirty = true;
  s.resolve({ status: 'found', moves: result.moves, length: result.length, expanded: planner.expanded });
}

const atPlanStart = () => plan && state.x === plan.snapshot.x && state.y === plan.snapshot.y && state.th === plan.snapshot.th;

function play() {
  if (playback) return playback.promise;
  if (!plan) return Promise.resolve();
  cancelSearch();
  if (!atPlanStart() || state.v !== 0) state = { ...plan.snapshot };
  truncateRun(plan.mark);
  // when the plan carries on in the direction of the last move, no new move
  // starts here: keep a snapshot anyway, so undo can return to this point
  const first = plan.result.segments[0];
  if (first && first.dir === state.lastDir) run.history.push({ state: { ...state, v: 0 }, mark: runMark() });
  notice = '';
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  playback = { ap: S.createAutopilot(plan.result.segments, car), opts: { maxSpeed: opts.maxSpeed }, resolve, promise };
  sceneDirty = true;
  return promise;
}

// -------------------------------------------------------- simulation

const before = {};
const manual = { throttle: 0, steer: 0, maxSpeed: opts.maxSpeed };
let bumpFlashUntil = 0;

// The pedals are dead while the car cannot leave its start, and once it is out.
const driveLocked = () => world.startBlocked || state.done;
const throttleInput = () => (driveLocked() ? 0 : (held.fwd.size ? 1 : 0) - (held.rev.size ? 1 : 0));

function steerInput() {
  const k = (held.left.size ? 1 : 0) - (held.right.size ? 1 : 0);
  if (k !== 0) return k * car.maxSteer;
  // both keys at once: the wheel waits where it is
  return keySteer ? state.steer : steerTarget;
}

// The last steering key is up: the wheel stays where it is, or springs back.
function settleSteering() {
  if (!keySteer || held.left.size || held.right.size) return;
  keySteer = false;
  if (opts.autoCentre && !sliderDrag) steerTarget = 0;
  else if (nudge) steerTarget = nudge.dir > 0 ? Math.max(state.steer, nudge.floor) : Math.min(state.steer, nudge.floor);
  else steerTarget = state.steer;
  nudge = null;
}

function step() {
  let input;
  if (playback) {
    playback.opts.maxSpeed = opts.maxSpeed;
    input = S.autopilotInput(playback.ap, state, playback.opts);
  } else {
    manual.throttle = search ? 0 : throttleInput();
    manual.steer = steerInput();
    manual.maxSpeed = opts.maxSpeed;
    input = manual;
  }
  Object.assign(before, state);
  const ev = S.stepSim(state, world, car, input, DT);
  if (ev.newMove) {
    run.history.push({ state: { ...before, v: 0 }, mark: runMark() });
    scene.trailBegin(before.x, before.y, state.lastDir);
  }
  if (ev.moved) {
    scene.trailTo(state.x, state.y);
    if (!playback && manual.throttle !== 0) {
      // driving by hand makes a plan stale
      if (plan) dropPlan();
      if (notice && performance.now() >= noticeHold) notice = '';
    }
  }
  if (ev.bump) {
    const c = S.clearance(world, car, state);
    if (c.kind !== null) {
      run.marks.push({ x: c.ox, y: c.oy });
      if (!reduceMotion.matches) run.flashes.push({ x: c.ox, y: c.oy, t0: performance.now() });
    }
    bumpFlashUntil = performance.now() + 450;
    // a short buzz in the hand, where the device has one
    if (touchFirst && navigator.vibrate && navigator.userActivation && navigator.userActivation.hasBeenActive) {
      try {
        navigator.vibrate(30);
      } catch {
        // not allowed here
      }
    }
  }
  if (ev.success) finishedBy = playback ? 'autopilot' : 'you';
  if (playback) {
    steerTarget = state.steer;
    if (state.done || (playback.ap.done && state.v === 0)) {
      if (!state.done) {
        notice = 'The autopilot stopped short of the door.';
        noticeLamp = 'warn';
        noticeHold = 0;
      }
      stopPlayback();
    }
  }
}

// ------------------------------------------------------- instruments

const memo = {};
function changed(key, value) {
  if (memo[key] === value) return false;
  memo[key] = value;
  return true;
}
function setText(key, node, text) {
  if (changed(key, text)) node.textContent = text;
}

let clear = null;
const clearAt = { x: NaN, y: NaN, th: NaN };
function updateClearance() {
  if (state.x === clearAt.x && state.y === clearAt.y && state.th === clearAt.th) return;
  clearAt.x = state.x;
  clearAt.y = state.y;
  clearAt.th = state.th;
  clear = S.clearance(world, car, state);
}

// the knob stops short of the ends, where the L and R letters sit
const KNOB_INSET = 43;
let steerHalf = 100; // px from the middle of the steering track to its end
new ResizeObserver(() => {
  steerHalf = Math.max(10, el.steer.clientWidth / 2 - KNOB_INSET);
  memo.knob = NaN;
}).observe(el.steer);

// Steering lock on the slider: its range and a tick every ten degrees.
function syncSteerScale() {
  if (!changed('lock', car.maxSteerDeg)) return;
  const lock = car.maxSteerDeg;
  el.steer.setAttribute('aria-valuemin', String(-lock));
  el.steer.setAttribute('aria-valuemax', String(lock));
  el.angle.min = String(-lock);
  el.angle.max = String(lock);
  el.ticks.textContent = '';
  for (let d = -Math.floor(lock / 10) * 10; d <= lock; d += 10) {
    const i = document.createElement('i');
    i.style.left = `${50 + (d / lock) * 50}%`;
    if (d === 0) i.className = 'is-zero';
    el.ticks.append(i);
  }
  memo.ang = NaN;
}

function blockedText() {
  const need = car.width + 2 * car.margin;
  if (need >= world.door.width) {
    return `The car does not fit: ${need.toFixed(2)} m${car.margin ? ' with its margin' : ''} against a ${world.door.width.toFixed(2)} m door. Widen the door or narrow the car.`;
  }
  return 'Something blocks the car where it starts. Move it away from the door.';
}

const readyText = touchFirst ? 'Drive in, turn around inside, leave nose-first.' : 'Drive in, turn around inside, leave nose-first. Arrow keys or W A S D drive and steer.';

function runNumbers() {
  return `${plural(state.moves, 'move')}, ${state.dist.toFixed(1)} m, ${plural(state.bumps, 'bump')}, ${fmtTime(state.t)}`;
}

// The status line in plain words; also sets the lamp beside it.
function statusText() {
  const say = (kind, text) => {
    lamp = kind;
    return text;
  };
  if (state.done) return say('ok', finishedBy === 'autopilot' ? `Turned around by the autopilot: ${runNumbers()}. Restart to try it yourself.` : `Out nose-first. ${runNumbers()}. Restart to go again.`);
  if (search) return say('busy', 'Looking for a way to turn around…');
  if (playback) return say('auto', `Autopilot driving, move ${Math.max(1, planMove() + 1)} of ${plan.result.moves}. Any driving input takes over.`);
  if (world.startBlocked) return say('contact', blockedText());
  if (notice) return say(noticeLamp, notice);
  if (atPlanStart()) return say('go', `Found a way: ${plural(plan.result.moves, 'move')}, ${plan.result.length.toFixed(1)} m. Press Watch to see it driven.`);
  if (state.contact) {
    const what = clear && clear.kind === 'obstacle' ? 'an obstacle' : clear && clear.kind === 'lane' ? 'the side of the lane' : 'the wall';
    return say('contact', `${car.margin > 0 ? 'The safety margin touches' : 'Touching'} ${what}. Back off and try another angle.`);
  }
  if (state.backedOut) return say('warn', 'You backed out. Turn around inside and leave nose-first.');
  if (state.dist === 0) return say('idle', readyText);
  if (-Math.sin(state.th) >= COS_TOL) return say('ok', 'Facing the door. Drive out to finish.');
  if (!state.entered) return say('go', 'Driving in. Get the whole car through the door.');
  return say('go', 'Inside. Now turn the car around.');
}

function planMove() {
  if (!playback || !plan) return -1;
  const seg = plan.segMove;
  return seg.length ? seg[Math.min(playback.ap.index, seg.length - 1)] : -1;
}

// Sets the success mark on bare ground beside the lane, clear of the plan.
function placeStamp() {
  const node = el.result;
  if (node.hidden) return;
  const spot = scene.freeSpot();
  if (!spot) return;
  // where the ground is short of room: first the title alone, then smaller
  const figures = $('result-run');
  figures.hidden = false;
  node.classList.remove('is-small');
  node.classList.toggle('is-narrow', spot.w < 170);
  node.style.maxWidth = `${Math.max(96, Math.floor(spot.w))}px`;
  if (node.offsetHeight > spot.h) figures.hidden = true;
  if (node.offsetHeight > spot.h) node.classList.add('is-small');
  const w = node.offsetWidth;
  const h = node.offsetHeight;
  const x = S.clamp(spot.x + (spot.w - w) / 2, 4, Math.max(4, el.canvas.clientWidth - w - 4));
  const y = S.clamp(spot.y + (spot.h - h) / 2, 4, Math.max(4, el.canvas.clientHeight - h - 4));
  node.style.left = `${Math.round(x)}px`;
  node.style.top = `${Math.round(y)}px`;
}

function updateHud(now) {
  // the pedals light up under a foot, and under the autopilot's
  const thr = playback ? Math.sign(state.v) : throttleInput();
  const gear = gearNow();
  if (changed('gear', gear)) {
    el.gear.dataset.gear = gear > 0 ? 'd' : gear < 0 ? 'r' : 'n';
    el.gearText.textContent = gear > 0 ? 'Forward' : gear < 0 ? 'Reverse' : 'Stopped';
  }
  if (changed('auto', !!playback)) el.auto.hidden = !playback;

  const v = Math.abs(state.v);
  setText('speed', el.speed, v.toFixed(2));
  setText('kmh', el.kmh, (v * 3.6).toFixed(1));

  const turned = Math.abs(state.th - world.start.th) / S.DEG;
  setText('turn', el.turn, `${Math.round(turned)}°`);
  const shownTurn = Math.round(Math.min(180, turned) * 2) / 2;
  if (changed('turnBar', shownTurn)) {
    el.turnBar.style.transform = `scaleX(${shownTurn / 180})`;
    el.dialFill.style.strokeDasharray = `${shownTurn} 180`;
    el.dialNeedle.setAttribute('transform', `rotate(${shownTurn} 110 106)`);
  }
  if (changed('out', -Math.sin(state.th) >= COS_TOL)) el.turnCell.classList.toggle('is-out', memo.out);

  const dist = clear && clear.kind !== null ? clear.dist : Infinity;
  const parts = lengthParts(dist);
  setText('clear', el.clear, parts.value);
  setText('clearUnit', el.clearUnit, parts.unit);
  const level = dist < 0.05 ? 'contact' : dist < 0.3 ? 'warn' : 'ok';
  if (changed('clearLevel', level)) el.clearCell.dataset.level = level;
  const bars = dist < 0.05 ? 5 : dist < 0.3 ? 4 : dist < 0.6 ? 3 : dist < 1 ? 2 : dist < 1.5 ? 1 : 0; // like a parking sensor
  if (changed('bars', bars)) el.clearCell.dataset.bars = String(bars);

  setText('moves', el.moves, String(state.moves));
  setText('dist', el.dist, state.dist.toFixed(state.dist < 999.95 ? 1 : 0));
  setText('bumps', el.bumps, String(state.bumps));
  setText('time', el.time, fmtTime(state.t));
  if (changed('hasBumps', state.bumps > 0)) el.bumpsCell.classList.toggle('has-bumps', state.bumps > 0);
  if (changed('bumpFlash', now < bumpFlashUntil)) el.bumpsCell.classList.toggle('is-flash', now < bumpFlashUntil);

  // steering: the knob sits at the wanted angle, the bar and the wheel show the real one
  const lock = car.maxSteer;
  const shown = keySteer || playback ? state.steer : steerTarget;
  const kx = Math.round((-shown / lock) * steerHalf * 2) / 2;
  if (changed('knob', kx)) el.knob.style.transform = `translate3d(${kx}px, 0, 0)`;
  const ua = Math.round((-state.steer / lock) * 400) / 400;
  if (changed('fill', ua)) {
    el.fill.style.transform = `scaleX(${ua})`;
    el.wheel.setAttribute('transform', `rotate(${ua * 120} 50 50)`);
  }
  const real = Math.round((-state.steer / S.DEG) * 10) / 10 || 0;
  if (changed('ang', real)) {
    const abs = Math.abs(real);
    const side = abs < 0.05 ? 'straight' : real < 0 ? 'left' : 'right';
    el.dir.textContent = abs >= car.maxSteerDeg - 0.05 ? `full ${side}` : side;
  }
  // the angle field is left alone while someone types in it
  if (document.activeElement !== el.angle && changed('angField', real)) el.angle.value = real.toFixed(1);
  const want = Math.round((-shown / S.DEG) * 10) / 10 || 0;
  if (changed('aria', want)) {
    const abs = Math.abs(want);
    el.steer.setAttribute('aria-valuenow', String(want));
    el.steer.setAttribute('aria-valuetext', abs < 0.05 ? 'straight' : `${abs.toFixed(1)} degrees ${want < 0 ? 'left' : 'right'}`);
  }

  if (changed('pedalF', thr > 0)) el.forward.classList.toggle('is-held', thr > 0);
  if (changed('pedalR', thr < 0)) el.reverse.classList.toggle('is-held', thr < 0);
  if (changed('locked', driveLocked())) {
    el.forward.setAttribute('aria-disabled', String(memo.locked));
    el.reverse.setAttribute('aria-disabled', String(memo.locked));
  }
  if (changed('undo', run.history.length === 0)) el.undo.disabled = run.history.length === 0;
  if (changed('canPlay', !!plan || !!playback)) el.play.disabled = !(plan || playback);
  if (changed('playing', !!playback)) {
    el.play.classList.toggle('is-busy', !!playback);
    el.playIdle.toggleAttribute('hidden', !!playback);
    el.playBusy.toggleAttribute('hidden', !playback);
    el.playLabel.textContent = playback ? 'Stop' : 'Watch';
  }
  if (changed('searching', !!search)) {
    el.solve.classList.toggle('is-busy', !!search);
    el.solveIdle.toggleAttribute('hidden', !!search);
    el.solveBusy.toggleAttribute('hidden', !search);
    el.solveLabel.textContent = search ? 'Cancel' : 'Solve';
    el.progress.hidden = !search;
  }
  if (search) setText('progress', el.progress, `${(search.planner ? search.planner.expanded : 0).toLocaleString('en-US')} tried`);

  setText('status', el.status, statusText());
  if (changed('lamp', lamp)) {
    el.lamp.dataset.state = lamp;
    el.statusbar.dataset.tone = lamp === 'ok' || lamp === 'warn' || lamp === 'contact' ? lamp : 'plain';
  }
  if (changed('done', state.done)) {
    el.result.hidden = !state.done;
    if (state.done) {
      $('result-moves').textContent = plural(state.moves, 'move');
      $('result-dist').textContent = `${state.dist.toFixed(1)} m`;
      $('result-bumps').textContent = plural(state.bumps, 'bump');
      $('result-time').textContent = fmtTime(state.t);
      placeStamp();
    }
  }
}

// ------------------------------------------------------------- frame

const model = { state, guides: true, trail: true, marks: run.marks, flashes: run.flashes, clear: null, selected: -1, playing: false, atPlanStart: false, planMove: -1, gear: 0, touching: false, now: 0 };
const drawn = { x: NaN, y: NaN, th: NaN, steer: NaN, gear: 0, touching: false, planMove: -1 };

function drawScene(now) {
  updateClearance();
  model.state = state;
  // a fresh plan has the plan view to itself until the driver touches the wheel
  model.guides = opts.guides && !playback && !world.startBlocked && !(atPlanStart() && state.steer === plan.snapshot.steer);
  model.trail = opts.trail;
  model.clear = clear;
  model.selected = selected;
  model.planMove = planMove();
  model.playing = !!playback;
  model.atPlanStart = !!atPlanStart();
  model.gear = gearNow();
  model.touching = touchingNow();
  model.now = now;
  scene.draw(model);
  drawn.x = state.x;
  drawn.y = state.y;
  drawn.th = state.th;
  drawn.steer = state.steer;
  drawn.gear = model.gear;
  drawn.touching = model.touching;
  drawn.planMove = model.planMove;
  sceneDirty = false;
}

const gearNow = () => (playback ? Math.sign(state.v) : throttleInput() || Math.sign(state.v));
const touchingNow = () => state.contact || world.startBlocked;

let lastFrame = performance.now();
let acc = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const real = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000)); // capped: a stalled tab does not fast-forward
  lastFrame = now;
  acc += real * timeScale * (playback ? opts.watchSpeed : 1);
  let n = Math.floor(acc / DT);
  acc -= n * DT;
  if (n > MAX_STEPS) n = MAX_STEPS;
  for (let i = 0; i < n; i++) step();
  searchSlice();

  updateClearance();
  updateHud(now);
  while (run.flashes.length && now - run.flashes[0].t0 > 600) run.flashes.shift();
  if (
    sceneDirty || run.flashes.length || state.x !== drawn.x || state.y !== drawn.y || state.th !== drawn.th || state.steer !== drawn.steer ||
    gearNow() !== drawn.gear || touchingNow() !== drawn.touching || planMove() !== drawn.planMove
  ) {
    drawScene(now);
  }
}

// ------------------------------------------------------------- input

let pointerLast = false;
window.addEventListener('pointerdown', () => (pointerLast = true), true);
window.addEventListener('keydown', () => (pointerLast = false), true);

// After a click or tap on a control, give the keyboard back to driving.
function handBack(node) {
  if (pointerLast && node && node.blur) node.blur();
}

const isField = (t) => t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement || (t && t.isContentEditable);

// A press on a driving control ends typing: the field with the caret
// commits, as if it had been left.
function commitField() {
  const a = document.activeElement;
  if (isField(a)) a.blur();
}

const KEYS = {
  ArrowUp: 'fwd', KeyW: 'fwd', ArrowDown: 'rev', KeyS: 'rev',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
  KeyC: 'centre', Space: 'centre', KeyR: 'restart', KeyU: 'undo', Backspace: 'undo', Delete: 'remove', Escape: 'stop',
};
const KEY_NAMES = { w: 'KeyW', a: 'KeyA', s: 'KeyS', d: 'KeyD', c: 'KeyC', r: 'KeyR', u: 'KeyU', ' ': 'Space' };

// One name per physical key, so two keys for the same action are held apart.
const keyId = (e) => e.code || KEY_NAMES[String(e.key).toLowerCase()] || e.key;

function centreWheel() {
  takeControl(false);
  steerTarget = 0;
  nudge = null;
}

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (isField(t)) {
    if (e.key === 'Escape') t.blur();
    return;
  }
  const onButton = t instanceof Element && t.closest('button, summary');
  // Space and Enter belong to a focused button; on a pedal they hold it down
  if (onButton && (e.code === 'Space' || e.code === 'Enter')) {
    const set = onButton === el.forward ? held.fwd : onButton === el.reverse ? held.rev : null;
    if (set) {
      e.preventDefault();
      if (!e.repeat && !driveLocked()) {
        takeControl(true);
        set.add('button');
      }
    }
    return;
  }
  if (t === el.steer && (e.key === 'Home' || e.key === 'End' || e.key === 'PageUp' || e.key === 'PageDown')) {
    e.preventDefault();
    takeControl(false);
    nudge = null;
    if (e.key === 'Home') steerTarget = car.maxSteer;
    else if (e.key === 'End') steerTarget = -car.maxSteer;
    else steerTarget = S.clamp(steerTarget + (e.key === 'PageUp' ? -5 : 5) * S.DEG, -car.maxSteer, car.maxSteer);
    return;
  }
  const id = keyId(e);
  const action = KEYS[id];
  if (!action) return;
  e.preventDefault();
  if (e.repeat) return;
  if (action === 'fwd' || action === 'rev') {
    if (driveLocked()) return;
    takeControl(true);
    held[action].add(id);
  } else if (action === 'left' || action === 'right') {
    takeControl(false);
    if (!keySteer) {
      // a tap turns the wheel by a degree at least; holding sweeps it
      const dir = action === 'left' ? 1 : -1;
      nudge = { dir, floor: S.clamp(state.steer + dir * S.DEG, -car.maxSteer, car.maxSteer) };
    }
    keySteer = true;
    held[action].add(id);
  } else if (action === 'centre') centreWheel();
  else if (action === 'restart') restart(true);
  else if (action === 'undo') undo();
  else if (action === 'remove') panels.removeSelected();
  else if (action === 'stop') {
    // whatever is running on its own, else the obstacle selection
    if (search) cancelSearch();
    else if (playback) stopPlayback();
    else if (selected >= 0) app.select(-1);
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space' || e.code === 'Enter') {
    held.fwd.delete('button');
    held.rev.delete('button');
  }
  const id = keyId(e);
  for (const set of Object.values(held)) set.delete(id);
  settleSteering();
});

function releaseAll() {
  for (const set of Object.values(held)) set.clear();
  nudge = null;
  settleSteering();
}
window.addEventListener('blur', releaseAll);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  releaseAll();
  // a hidden page may never be shown again: save what is pending
  if (persistTimer) persist(true);
});

// pedals: held with fingers or the mouse, as long as any pointer is down on them
function bindPedal(node, set) {
  const release = (e) => set.delete(`pointer ${e.pointerId}`);
  node.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    commitField();
    try {
      node.setPointerCapture(e.pointerId);
    } catch {
      // the pointer may already be gone
    }
    if (driveLocked()) return;
    takeControl(true);
    set.add(`pointer ${e.pointerId}`);
  });
  node.addEventListener('pointerup', release);
  node.addEventListener('pointercancel', release);
  node.addEventListener('lostpointercapture', release);
  node.addEventListener('contextmenu', (e) => e.preventDefault());
  node.addEventListener('blur', () => set.delete('button'));
}
bindPedal(el.forward, held.fwd);
bindPedal(el.reverse, held.rev);

// steering slider: drag left to steer left; the angle stays when released
function steerFromPointer(clientX) {
  const u = S.clamp((clientX - sliderDrag.grab - sliderDrag.centre) / sliderDrag.half, -1, 1);
  let target = -u * car.maxSteer;
  if (Math.abs(target) < 0.8 * S.DEG) target = 0; // a detent at straight ahead
  steerTarget = target;
  nudge = null;
}
function endSliderDrag(e) {
  if (!sliderDrag || e.pointerId !== sliderDrag.id) return;
  sliderDrag = null;
  el.steer.classList.remove('is-held');
  if (opts.autoCentre) steerTarget = 0;
}
el.steer.addEventListener('pointerdown', (e) => {
  if (e.button > 0 || sliderDrag) return;
  e.preventDefault();
  commitField();
  takeControl(false);
  const r = el.steer.getBoundingClientRect();
  const half = Math.max(10, r.width / 2 - KNOB_INSET);
  const centre = r.left + r.width / 2;
  const shown = keySteer ? state.steer : steerTarget;
  const knobX = centre + (-shown / car.maxSteer) * half;
  // grabbing the knob keeps the offset, pressing elsewhere jumps to that angle
  sliderDrag = { id: e.pointerId, half, centre, grab: Math.abs(e.clientX - knobX) <= 28 ? e.clientX - knobX : 0 };
  try {
    el.steer.setPointerCapture(e.pointerId);
  } catch {
    // the pointer may already be gone
  }
  el.steer.classList.add('is-held');
  steerFromPointer(e.clientX);
});
el.steer.addEventListener('pointermove', (e) => {
  if (sliderDrag && e.pointerId === sliderDrag.id) steerFromPointer(e.clientX);
});
el.steer.addEventListener('pointerup', endSliderDrag);
el.steer.addEventListener('pointercancel', endSliderDrag);
el.steer.addEventListener('lostpointercapture', endSliderDrag);
el.steer.addEventListener('contextmenu', (e) => e.preventDefault());

el.angle.addEventListener('change', () => {
  const v = parseFloat(el.angle.value);
  if (Number.isFinite(v)) {
    takeControl(false);
    steerTarget = S.clamp(-v * S.DEG, -car.maxSteer, car.maxSteer);
    nudge = null;
  }
  // what was typed gives way to the angle the wheel will really take
  el.angle.value = (-steerTarget / S.DEG || 0).toFixed(1);
});
el.angle.addEventListener('blur', () => {
  memo.angField = NaN;
});

function onClick(node, fn) {
  node.addEventListener('click', () => {
    fn();
    handBack(node);
  });
}
onClick(el.centre, centreWheel);
onClick(el.undo, undo);
onClick(el.reset, () => restart(true));
onClick(el.solve, () => {
  if (search) cancelSearch();
  else solve();
});
onClick(el.play, () => {
  if (playback) stopPlayback();
  else play();
});

// obstacles: pick and drag them in the plan
let drag = null;
el.canvas.addEventListener('pointerdown', (e) => {
  if (e.button > 0 || drag) return;
  const i = scene.pick(e.clientX, e.clientY);
  if (i < 0) {
    if (selected >= 0) app.select(-1);
    return;
  }
  app.select(i);
  const p = scene.toWorld(e.clientX, e.clientY);
  const o = garage.obstacles[i];
  drag = { id: e.pointerId, i, dx: o.x - p.x, dy: o.y - p.y, x0: e.clientX, y0: e.clientY, moved: false };
  try {
    el.canvas.setPointerCapture(e.pointerId);
  } catch {
    // the pointer may already be gone
  }
  el.canvas.style.cursor = 'grabbing';
});
el.canvas.addEventListener('pointermove', (e) => {
  if (!drag) {
    if (e.pointerType === 'mouse' && changed('hover', scene.pick(e.clientX, e.clientY) >= 0)) el.canvas.style.cursor = memo.hover ? 'grab' : '';
    return;
  }
  if (e.pointerId !== drag.id) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 3) return;
  drag.moved = true;
  const o = garage.obstacles[drag.i];
  if (!o) return;
  const p = scene.toWorld(e.clientX, e.clientY);
  const snap = (v) => Math.round(v / 0.05) * 0.05;
  const x = S.clamp(snap(p.x + drag.dx), -garage.width / 2, garage.width / 2);
  const y = S.clamp(snap(p.y + drag.dy), 0, garage.depth);
  // a move within the same snap step changes nothing, and restarts nothing
  if (Math.abs(x - o.x) < 1e-6 && Math.abs(y - o.y) < 1e-6) return;
  applyConfig({ garage: { obstacles: garage.obstacles.map((q, j) => (j === drag.i ? { ...q, x, y } : q)) } });
});
function endDrag(e) {
  if (!drag || e.pointerId !== drag.id) return;
  drag = null;
  el.canvas.style.cursor = memo.hover ? 'grab' : '';
}
el.canvas.addEventListener('pointerup', endDrag);
el.canvas.addEventListener('pointercancel', endDrag);
el.canvas.addEventListener('lostpointercapture', endDrag);
// a touch that lands on an obstacle drags it instead of scrolling the page
el.canvas.addEventListener(
  'touchstart',
  (e) => {
    const t = e.changedTouches[0];
    if (t && scene.pick(t.clientX, t.clientY) >= 0) e.preventDefault();
  },
  { passive: false }
);

// --------------------------------------------------- theme, link, hook

function retheme() {
  scene.readTheme();
  sceneDirty = true;
}
onMedia('(prefers-color-scheme: dark)', retheme);
new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
if (document.fonts) {
  // the plan's lettering is measured, so draw again once the fonts are in
  if (document.fonts.ready) document.fonts.ready.then(retheme);
  if (document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', retheme);
}

window.addEventListener('hashchange', () => {
  const link = readHash();
  if (!link) return;
  let same = false;
  try {
    same = location.hash === '#' + encodeHash(garage, car);
  } catch {
    same = false;
  }
  if (!same) applyConfig(link);
});
window.addEventListener('pagehide', () => {
  if (persistTimer) persist(true);
});

{
  const ticks = $('dial-ticks');
  let d = '';
  for (let a = 0; a <= 180; a += 30) {
    const c = Math.cos(a * S.DEG);
    const s = Math.sin(a * S.DEG);
    d += `<path d="M${(110 - 66 * c).toFixed(1)} ${(106 - 66 * s).toFixed(1)}L${(110 - 73 * c).toFixed(1)} ${(106 - 73 * s).toFixed(1)}"/>`;
  }
  ticks.innerHTML = d;
}

window.__parking = {
  get state() {
    return state;
  },
  get world() {
    return world;
  },
  get car() {
    return car;
  },
  setConfig(config) {
    const c = config || {};
    applyConfig({ garage: c.garage, car: c.car });
  },
  reset() {
    restart(true);
  },
  setTimeScale(k) {
    const v = Number(k);
    timeScale = Number.isFinite(v) && v > 0 ? Math.min(v, 64) : 1;
  },
  solve,
  play,
};

syncSteerScale();
panels.sync(null);
// the address still shows what the page had before its last save: bring it up to date
if (staleLink && currentHash() !== '#' + encodeHash(garage, car)) persist();
requestAnimationFrame(frame);

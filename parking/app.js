// Parking turn-around simulator: the page. Runs the kernel at a fixed step,
// reads the driver's hands (keys, pedals, steering slider) and drives the
// instruments, the plan view or the driver's view, the parking sensors and
// the solver.
import * as S from './sim.js';
import { createPlanner } from './planner.js';
import { createScene } from './scene.js';
import { createFpv } from './fpv.js';
import { createVr } from './vr.js';
import { wheelFrame } from './vr-math.js';
import { readSensors, sensorLayout } from './sensors.js';
import { createBeeper } from './audio.js';
import { createCarSounds } from './carsound.js';
import { createPanels } from './panels.js';
import { loadStored, saveStored, readHash, writeHash, encodeHash, currentHash } from './store.js';
import { fmtTime, fmtLength, lengthParts, plural, onMedia } from './util.js';

const DT = 1 / 120;
const MAX_STEPS = 2400; // per frame; beyond this the simulation drops time instead of stalling
const SEARCH_SLICE_MS = 8;
const VR_SLICE_MS = 3; // in a headset, where a frame has 11 to 14 ms for everything
const VR_HUD_MS = 250; // the page's own instruments are brought up to date this often while nobody can see them
const VR_FADE_MS = 300; // the dip to the fog colour when the car or the seat is put somewhere
const SEARCH_CAP = 2000000; // positions the solver may try; some preset pairs need more than its own default
const SOLVER_CLEARANCE = 0.03; // metres the solver keeps free around the body, on top of the margin
const GARAGE_KEYS = ['width', 'depth', 'doorWidth', 'doorOffset'];
const CAR_KEYS = ['length', 'width', 'wheelbase', 'frontOverhang', 'maxSteerDeg', 'margin'];
const COS_TOL = Math.cos(S.GOAL_TOL);

const $ = (id) => document.getElementById(id);
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));

// ------------------------------------------------------------- model

// Saved with the set-up on this device, never put in the link: how the page
// is shown and heard is the visitor's own business.
const opts = {
  maxSpeed: S.DEFAULTS.maxSpeed, watchSpeed: 1, autoCentre: false, guides: true, trail: true, grid: true, orient: 'bottom',
  view: 'plan', seat: 'left', mirrors: true, dip: true, map: true,
  vrGrab: true, // in a headset, a squeeze at the rim takes the steering wheel
  // sound: all of it (the button and M), beeps: the parking sensors, carSounds: the engine, brakes and steering
  sound: true, volume: 0.6, beeps: true, carSounds: true,
};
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
  } else if (key === 'view') {
    opts.view = value === 'driver' ? 'driver' : 'plan';
  } else if (key === 'seat') {
    opts.seat = value === 'right' ? 'right' : 'left';
  } else if (key === 'volume') {
    // a share of full volume, in whole per cent
    const v = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
    if (Number.isFinite(v)) opts.volume = Math.round(S.clamp(v, 0, 1) * 100) / 100;
  } else if (key in opts) {
    opts[key] = !!value;
  }
}

let staleLink = false;
let hadStored = false;
{
  const stored = loadStored();
  hadStored = !!stored;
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
// What was asked for, before the kernel fitted it to the other dimensions: a
// value that had to give way comes back when the one in its way is put back.
const want = { garage: { ...garage }, car: pick(car, CAR_KEYS) };
let doorBlocked = startBlockedByDoor();
let state = S.createState(world);

// True when the car cannot even stand in the lane: it is the door that is too
// narrow, whatever else is in the garage.
function startBlockedByDoor() {
  return world.startBlocked && (!garage.obstacles.length || S.buildWorld({ ...garage, obstacles: [] }, car).startBlocked);
}

// the run so far: one snapshot per move for undo, and the bump marks; `before`
// is the run a restart has just wiped, which one undo can bring back
const run = { history: [], marks: [], flashes: [], before: null };
let plan = null; // a solver result and the state it was made for
let search = null; // a solver run in progress
let playback = null; // the autopilot driving the plan
let parked = null; // an autopilot paused part-way through the plan, and where it left the car
let notice = ''; // a message that stays until the driver moves on
let noticeLamp = 'idle';
let noticeHold = 0; // time until which driving does not wipe the message
const BACK_TEXT = 'Back at the start. Undo brings the last run back.'; // the note after a restart that can be undone
// Why VR has just ended or did not start. For a few seconds it has the status
// line whatever else is there (a finished run, a search, the autopilot),
// until something new happens on the page (vrNoteKey: hudKey() as it was).
let vrNote = '';
let vrNoteLamp = 'idle';
let vrNoteUntil = 0;
let vrNoteKey = -1;
const VR_NOTE_MS = 5000;
let lamp = 'idle'; // state shown by the lamp beside the status line
let finishedBy = 'you';
let selected = -1; // obstacle picked for editing
let timeScale = 1;
// For the car sounds: the pedal and the steering the latest step used (the
// driver's or the autopilot's), the hardest bump of this frame's steps, and
// whether the car was put somewhere since the last frame (restart, undo, a
// new set-up, a plan played from its start), which must make no sound.
const stepInput = { throttle: 0, steer: 0 };
let frameBump = null;
let carPut = false;
let sceneDirty = true;
let stampAt = ''; // the driver's view's room for the success sign, where the sign was last put
let fpvGuides = true; // guide lines in the driver's view
let inHeadset = false; // a VR session is on: the page's own pictures stand still meanwhile

// the driver's inputs: what holds each control, by key code or pointer
const held = { fwd: new Set(), rev: new Set(), left: new Set(), right: new Set() };
const glanceKeys = { left: new Set(), right: new Set() }; // Q and E, held to look over a shoulder
let glanceNow = 0;
let steerTarget = 0; // rad; where the steering slider sits
let keySteer = false; // a steering key is turning the wheel, or a headset controller's thumbstick
let stickSteer = false; // ... the thumbstick, in the latest step
let wheelHeld = false; // a hand held the steering wheel in a headset, in the latest step
let nudge = null; // the least a tap on a steering key turns the wheel
let sliderDrag = null;
let drag = null; // an obstacle being dragged in the plan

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
  peek: $('tab-drive-peek'),
  forward: $('btn-forward'),
  reverse: $('btn-reverse'),
  centre: $('btn-center'),
  scene: $('scene'),
  canvas: $('view'),
  fpv: $('fpv'),
  tools: $('scene-tools'),
  view: $('btn-view'),
  viewLabel: $('btn-view-label'),
  viewSeat: $('btn-view-seat'),
  viewPlan: $('btn-view-plan'),
  sound: $('btn-sound'),
  vr: $('btn-vr'),
  vrLabel: $('btn-vr-label'),
  vrNote: $('vr-note'),
  vrGrab: $('vr-grab-switch'),
  vrCheck: $('vr-check'),
};

const scene = createScene(el.canvas, () => {
  drawScene(performance.now());
  placeStamp();
});
scene.setGrid(opts.grid);
scene.setOrient(opts.orient);
scene.setWorld(world, car);
el.app.classList.toggle('plan-left', opts.orient === 'left');

// The driver's view: made once, as each one is a WebGL context of its own.
// Without WebGL it says so (supported is false) and the plan stays.
const fpv = createFpv(el.fpv);
let view = 'plan'; // what the scene shows: the view asked for, where it can be drawn
fpv.setWorld(world, car);
fpv.setOptions({ seat: opts.seat, mirrors: opts.mirrors, dip: opts.dip, map: opts.map, grid: opts.grid, guides: opts.guides });
fpv.setActive(false);

// VR: a headset's session (vr.js), drawn by the driver's view's renderer and
// driven by the frame loop below. The functions it is handed are in the VR
// section further down.
const vr = createVr({
  renderer: fpv,
  getCar: () => car,
  getSeat: () => opts.seat,
  tick: xrTick,
  fill: fillXr,
  getDrive: xrDrive,
  onChange: onVrChange,
  // asked again when a headset is plugged in, switched on or taken away
  // after the page loaded: the button follows, once no session runs or starts
  onSupport: (ok) => {
    vrSupport = ok;
    if (vr.state === 'off' && ok !== vrShown) showVrButton(ok);
    showSupport();
  },
  // why the button is there or not has changed (vr.js never calls it while loading)
  onNote: () => showSupport(),
  // what the controllers can ask for, each as its key or button does it
  actions: {
    takeControl: (driving) => {
      if (!(driving && driveLocked())) takeControl(driving);
    },
    undo,
    restart: () => restart(true, true),
    solveOrWatch: () => {
      if (plan) play();
      else solve();
    },
    stop: stopRunning,
    centre: centreWheel,
    toggleSound,
  },
});
let vrShown = false; // the Enter VR button is there: a headset can be used
let vrSupport = null; // what the headset said when last asked again (null: not asked again since the page loaded)
const vrDebug = new URLSearchParams(location.search).has('vrdebug'); // frame figures on the headset's plan screen

// The parking sensors, read again whenever the car or the world moves, and
// their sound. Nothing is heard before the first press or key: browsers
// only let a page start sound from one.
let sensorSpots = sensorLayout(car);
let reading = null;
const readAt = { x: NaN, y: NaN, th: NaN, world: null };
const beeper = createBeeper();
// The engine, the brakes and the steering play on the beeper's context: one
// for the page, so the press that starts the beeps starts them too.
const carSound = createCarSounds({ getContext: () => beeper.context });
// Is any sound wanted? Then a press may start it.
const wantSound = () => opts.sound && (opts.beeps || opts.carSounds);

// ------------------------------------------------------- run control

function dropPlan() {
  parked = null;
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

// Stop and Escape: the autopilot brakes on its arc and waits there, so that
// Watch can carry on from that point.
function pausePlayback() {
  if (playback) playback.pausing = true;
}

// A paused autopilot can go on only while the car still stands where it left it.
const canResume = () => !!parked && parked.plan === plan && state.x === parked.x && state.y === parked.y && state.th === parked.th && state.v === 0;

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

// Back to the lane. A plan made from the start pose survives when keepPlan is
// set. A restart asked for by hand (byHand) can be undone until the car moves;
// asked for again at the untouched start, it keeps the run saved the first time.
function restart(keepPlan, byHand = false) {
  stopPlayback();
  cancelSearch();
  // a trigger still pulled in a headset has to be let go first, as a pedal has
  vr.release();
  parked = null;
  if (byHand && state.dist > 0) run.before = { state: { ...state, v: 0 }, history: run.history.slice(), marks: run.marks.slice(), trail: scene.trailSave() };
  else if (!byHand) run.before = null;
  state = S.createState(world);
  carPut = true;
  run.history.length = 0;
  run.marks.length = 0;
  run.flashes.length = 0;
  scene.trailReset();
  steerTarget = 0;
  nudge = null;
  notice = '';
  acc = 0;
  if (plan && !(keepPlan && plan.fromStart)) dropPlan();
  if (run.before) {
    notice = BACK_TEXT;
    noticeLamp = 'idle';
    noticeHold = 0;
  }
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

// Back to the moment just before the latest move began; right after a
// restart, back to the run it wiped. With nothing to go back to, a paused
// autopilot stays paused.
function undo() {
  stopPlayback();
  cancelSearch();
  vr.release();
  const h = run.history.pop();
  if (!h) {
    const b = run.before;
    if (!b) return;
    parked = null;
    run.before = null;
    state = b.state;
    carPut = true;
    run.history.push(...b.history);
    run.marks.push(...b.marks);
    scene.trailRestore(b.trail);
    steerTarget = state.steer;
    nudge = null;
    notice = '';
    sceneDirty = true;
    return;
  }
  parked = null;
  state = h.state;
  carPut = true;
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
    const next = { ...want.garage };
    const named = GARAGE_KEYS.filter((k) => partial.garage[k] !== undefined);
    for (const k of named) next[k] = partial.garage[k];
    if (Array.isArray(partial.garage.obstacles)) {
      // lists are built from the fitted obstacles: one that was left alone keeps the place asked for it
      next.obstacles = partial.garage.obstacles.map((o) => want.garage.obstacles[garage.obstacles.indexOf(o)] || o);
      // a list that changes under a drag, other than by the drag itself, ends it
      if (drag && origin !== el.canvas) dropDrag();
    }
    garage = S.normalizeGarage(next);
    // what this edit names is kept as fitted, so an entry out of range does not pull at later edits
    for (const k of named) next[k] = garage[k];
    if (next.obstacles.length !== garage.obstacles.length) next.obstacles = garage.obstacles;
    want.garage = next;
  }
  if (partial && partial.car) {
    const next = { ...want.car };
    const named = CAR_KEYS.filter((k) => partial.car[k] !== undefined);
    for (const k of named) next[k] = partial.car[k];
    car = S.normalizeCar(next);
    for (const k of named) next[k] = car[k];
    want.car = next;
  }
  world = S.buildWorld(garage, car);
  // the same obstacles in the same order, so the list asked for still lines up with it
  garage = world.garage;
  doorBlocked = startBlockedByDoor();
  if (selected >= garage.obstacles.length) selected = -1;
  restart(false);
  scene.setWorld(world, car);
  fpv.setWorld(world, car);
  sensorSpots = sensorLayout(car);
  readAt.world = null;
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

// Shows the view asked for in opts.view, where it can be drawn. The plan is
// not drawn while hidden, and its obstacles cannot be dragged.
function applyView() {
  const next = opts.view === 'driver' && fpv.supported ? 'driver' : 'plan';
  if (next !== view) {
    view = next;
    const driver = view === 'driver';
    el.fpv.hidden = !driver;
    el.canvas.hidden = driver;
    fpv.setActive(driver);
    if (driver) drawFpv(performance.now());
    if (driver && drag) dropDrag();
    // a glance held over from before ends with the view it was for
    glanceKeys.left.clear();
    glanceKeys.right.clear();
    syncGlance();
    sceneDirty = true;
    stampAt = '';
  }
  const driver = view === 'driver';
  // named for where it goes, as its text says, so that the name holds the
  // words on it ("Plan", "Driver") for speech input; no pressed state, which
  // would contradict a text that changes
  el.view.setAttribute('aria-label', driver ? 'Plan view' : 'Driver’s view');
  el.viewLabel.textContent = driver ? 'Plan' : 'Driver';
  el.viewSeat.toggleAttribute('hidden', driver);
  el.viewPlan.toggleAttribute('hidden', !driver);
  if (fpv.supported) el.view.title = driver ? 'Plan view (V)' : 'Driver’s view (V)';
  placeStamp();
}

function setView(v) {
  setOptionValue('view', v);
  applyView();
  schedulePersist();
}

function toggleView() {
  if (fpv.supported) setView(view === 'driver' ? 'plan' : 'driver');
}

// The Sound switch (the button, M) mutes all of it; the two below it each
// one part, and the volume is for both.
function applySound() {
  beeper.setEnabled(opts.sound && opts.beeps);
  beeper.setVolume(opts.volume);
  carSound.setEnabled(opts.sound && opts.carSounds);
  carSound.setVolume(opts.volume);
  el.sound.setAttribute('aria-pressed', String(opts.sound));
}

// From the button or M, both a press: sound can start right here.
function toggleSound() {
  setOptionValue('sound', !opts.sound);
  applySound();
  if (wantSound()) beeper.unlock();
  panels.syncOptions(null);
  schedulePersist();
}

// The corner the scene's buttons take, in CSS px from the scene's top right,
// set out in a row or, narrower, in a column. The plan keeps clear the one
// that leaves it larger, and the driver's view keeps clear the same.
let toolsCorners = [];
let toolsShape = -1; // which of them the buttons take: 0 the row, 1 the column
function measureTools() {
  const s = el.scene.getBoundingClientRect();
  if (!s.width || !el.tools.getBoundingClientRect().width) return; // not laid out
  const corner = () => {
    const t = el.tools.getBoundingClientRect();
    return { w: Math.ceil(s.left + el.scene.clientLeft + el.scene.clientWidth - t.left), h: Math.ceil(t.bottom - s.top - el.scene.clientTop) };
  };
  // both shapes, measured without a paint in between
  const column = el.tools.classList.contains('is-column');
  el.tools.classList.remove('is-column');
  const row = corner();
  el.tools.classList.add('is-column');
  const col = corner();
  el.tools.classList.toggle('is-column', column);
  toolsCorners = [row, col];
  if (scene.setReserve(toolsCorners)) {
    sceneDirty = true;
    toolsShape = -1; // the driver's view takes the new corner too
  }
  shapeTools();
}

// The buttons take the shape the plan made room for. It changes with the
// plan's own fit: a new garage, the other orientation, a new size.
function shapeTools() {
  const k = Math.max(0, scene.reserveChoice());
  if (k === toolsShape || !toolsCorners[k]) return;
  toolsShape = k;
  el.tools.classList.toggle('is-column', k === 1);
  fpv.setOptions({ reserve: toolsCorners[k] });
  stampAt = '';
  placeStamp();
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
  get doorBlocked() {
    return doorBlocked;
  },
  // the last thing the person used was a pointer, not a key
  get byPointer() {
    return pointerLast;
  },
  opts,
  applyConfig,
  setOption(key, value) {
    setOptionValue(key, value);
    if (key === 'grid') scene.setGrid(opts.grid);
    if (key === 'orient') applyOrient();
    if (key === 'seat' || key === 'mirrors' || key === 'dip' || key === 'map' || key === 'grid') fpv.setOptions({ [key]: opts[key] });
    const sound = key === 'sound' || key === 'beeps' || key === 'carSounds';
    if (sound || key === 'volume') applySound();
    // turned on with a press: sound can start right here
    if (sound && opts[key] && wantSound()) beeper.unlock();
    if (key === 'view') applyView();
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
  // a pedal still held has to be pressed again: driving on would throw the plan away as it arrives
  held.fwd.clear();
  held.rev.clear();
  vr.release();
  if (state.done) restart(false);
  dropPlan();
  notice = '';
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  search = { planner: null, budget: 64, resolve, promise };
  return promise;
}

// Why no plan came out, claiming no more than is known: a car too long to
// swing round between the side walls is a proof, a door the solver will not
// thread is its own caution, and a grid search that ran dry is only that.
// Each stays within the two lines the status bar has room for on a phone
// (some 95 characters), so that a new message does not move the plan.
function failureText(reason, expanded) {
  if (reason === 'blocked-start') return world.startBlocked ? blockedText() : 'No plan: the car is touching something where it stands. Back it off first.';
  if (reason === 'error') return 'The search broke off with an error. Change a dimension a little and try again.';
  if (reason === 'limit') return `No turn-around found in ${expanded.toLocaleString('en-US')} positions tried; a longer manoeuvre may still exist.`;
  const m = car.margin;
  const diagonal = Math.hypot(car.length + 2 * m, car.width + 2 * m);
  if (diagonal >= garage.width) {
    return `This car cannot turn around in a ${garage.width.toFixed(2)} m wide garage: ${diagonal.toFixed(2)} m corner to corner${m ? ' with its margin' : ''}.`;
  }
  if (expanded === 0) {
    const keeps = `${Math.round(SOLVER_CLEARANCE * 100)} cm`;
    const spare = (world.door.width - car.width) / 2 - m;
    if (spare <= SOLVER_CLEARANCE + 1e-9) {
      const cm = Math.max(0, Math.floor(spare * 1000 + 1e-6) / 10);
      return `No plan: the solver keeps ${keeps} clear; this door has ${cm} cm a side${m ? ' past the margin' : ''}. Try by hand.`;
    }
    return `No plan: the solver keeps ${keeps} clear, and there is no room for that here. Try it by hand.`;
  }
  return `No turn-around found for these dimensions${garage.obstacles.length ? ' and obstacles' : ''}. A very tight one can be missed.`;
}

// What the autopilot will really cover, and how long it takes at this top
// speed: one dry run of the plan. The plan itself runs on a little past the
// point where the run ends in success.
function planFigures() {
  if (plan.figures && plan.figures.maxSpeed === opts.maxSpeed) return plan.figures;
  const s = { ...plan.snapshot };
  const ap = S.createAutopilot(plan.result.segments, car);
  const input = { maxSpeed: opts.maxSpeed };
  let n = 0;
  while (!s.done && !(ap.done && s.v === 0) && n < 1e7) {
    S.stepSim(s, world, car, S.autopilotInput(ap, s, input), DT);
    n++;
  }
  plan.figures = { maxSpeed: opts.maxSpeed, dist: s.dist - plan.snapshot.dist, time: n * DT };
  return plan.figures;
}

// The plan in a line: its moves, the metres really driven, and how long the
// playback lasts at the pace chosen ("40 s", "4 min").
function foundText() {
  const f = planFigures();
  // in a headset the autopilot keeps to real time, and X is its button
  const inVr = vr.state === 'on';
  const t = f.time / (inVr ? 1 : opts.watchSpeed);
  const lasts = t < 90 ? `${Math.max(5, Math.round(t / 5) * 5)} s` : `${Math.round(t / 60)} min`;
  const hint = !inVr && t >= 120 && opts.watchSpeed < 4 ? '; Options has a faster pace' : '';
  return `Found a way: ${plural(plan.result.moves, 'move')}, ${f.dist.toFixed(1)} m. ${inVr ? 'X' : 'Watch'} drives it in about ${lasts}${hint}.`;
}

// Runs the search for a few milliseconds (`ms`); called once per frame.
function searchSlice(ms) {
  if (!search) return;
  if (!search.planner && state.v !== 0) return; // plan from where the car comes to rest
  let status;
  try {
    if (!search.planner) search.planner = createPlanner(world, car, { x: state.x, y: state.y, th: state.th }, { maxExpansions: SEARCH_CAP });
    const planner = search.planner;
    const t0 = performance.now();
    let t = t0;
    status = planner.status;
    // bites sized so that one of them stays well within the slice (3 ms of 8)
    const long = (ms * 3) / 8;
    while (status === 'running' && t - t0 < ms) {
      status = planner.step(search.budget);
      const t1 = performance.now();
      if (t1 - t > long) search.budget = Math.max(16, search.budget >> 1);
      else if (t1 - t < long / 3) search.budget = Math.min(2000, search.budget * 2);
      t = t1;
    }
    loop.slice = t - t0;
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
  vr.buzz('found');
  s.resolve({ status: 'found', moves: result.moves, length: result.length, expanded: planner.expanded });
}

const atPlanStart = () => plan && state.x === plan.snapshot.x && state.y === plan.snapshot.y && state.th === plan.snapshot.th;

function play() {
  if (playback) return playback.promise;
  if (!plan) return Promise.resolve();
  cancelSearch();
  vr.release();
  // a paused autopilot carries on where it stopped; otherwise from the plan's start
  const ap = canResume() ? parked.ap : null;
  parked = null;
  if (!ap) {
    if (!atPlanStart() || state.v !== 0) {
      state = { ...plan.snapshot };
      carPut = true;
    }
    truncateRun(plan.mark);
    // when the plan carries on in the direction of the last move, no new move
    // starts here: keep a snapshot anyway, so undo can return to this point
    const first = plan.result.segments[0];
    if (first && first.dir === state.lastDir) run.history.push({ state: { ...state, v: 0 }, mark: runMark() });
  }
  notice = '';
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  playback = { ap: ap || S.createAutopilot(plan.result.segments, car), opts: { maxSpeed: opts.maxSpeed }, pausing: false, resolve, promise };
  sceneDirty = true;
  return promise;
}

// -------------------------------------------------------- simulation

const before = {};
const manual = { throttle: 0, steer: 0, maxSpeed: opts.maxSpeed };
let bumpFlashUntil = 0;

// The pedals are dead while the car cannot leave its start, and once it is out.
const driveLocked = () => world.startBlocked || state.done;
// The keys and pedals, and in a headset the two triggers, which pull by
// degrees (vr.input.throttle, 0 outside a session). Nothing while the
// headset's card is up or its picture is not shown: the car is braked.
function throttleInput() {
  if (driveLocked() || vr.input.paused) return 0;
  return S.clamp((held.fwd.size ? 1 : 0) - (held.rev.size ? 1 : 0) + vr.input.throttle, -1, 1);
}

function steerInput() {
  const k = (held.left.size ? 1 : 0) - (held.right.size ? 1 : 0);
  if (k !== 0) return k * car.maxSteer;
  const hands = vr.input;
  if (hands.grab) {
    // a hand on the wheel in a headset: the wheel goes where it is held
    if (stickSteer) endStick();
    steerTarget = hands.steerTarget;
    nudge = null;
    wheelHeld = true;
    return steerTarget;
  }
  if (wheelHeld) {
    // let go: it stays where it was left, or springs back
    wheelHeld = false;
    if (opts.autoCentre && !sliderDrag) steerTarget = 0;
  }
  if (hands.stick !== 0) {
    // a thumbstick turns the wheel at its share of the steering rate, as a steering key does at all of it
    stickSteer = true;
    keySteer = true;
    nudge = null;
    return S.clamp(state.steer + hands.stick * S.DEFAULTS.steerRate * DT, -car.maxSteer, car.maxSteer);
  }
  if (stickSteer) endStick();
  // both keys at once: the wheel waits where it is
  return keySteer ? state.steer : steerTarget;
}

// The thumbstick is back in the middle: as when the last steering key is up.
function endStick() {
  stickSteer = false;
  settleSteering();
}

// The last steering key is up: the wheel stays where it is, or springs back.
function settleSteering() {
  if (!keySteer || held.left.size || held.right.size || vr.input.stick !== 0) return;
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
    // pausing: brake where the car is, on the arc and within what the segment has left;
    // so too while a headset shows its card or is not worn, and then it drives on after
    if (playback.pausing || vr.input.paused) input.throttle = 0;
  } else {
    manual.throttle = search ? 0 : throttleInput();
    manual.steer = steerInput();
    manual.maxSpeed = opts.maxSpeed;
    input = manual;
  }
  Object.assign(before, state);
  const ev = S.stepSim(state, world, car, input, DT);
  stepInput.throttle = input.throttle;
  stepInput.steer = input.steer;
  if (ev.newMove) {
    run.before = null;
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
    frameBump = Math.max(frameBump || 0, ev.bumpSpeed || 0);
    // a touch is news: it takes the status line from any note still standing there
    if (!playback) notice = '';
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
    } else if (playback.pausing && state.v === 0) {
      parked = { ap: playback.ap, plan, x: state.x, y: state.y, th: state.th, move: planMove() };
      notice = `Autopilot paused in move ${Math.max(1, parked.move + 1)} of ${plan.result.moves}. Resume carries on from here.`;
      noticeLamp = 'go';
      noticeHold = 0;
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

let statusNow = ''; // the status line as it was last worded, for the headset's display too
let clear = null;
const clearAt = { x: NaN, y: NaN, th: NaN };
function updateClearance() {
  if (state.x === clearAt.x && state.y === clearAt.y && state.th === clearAt.th) return;
  clearAt.x = state.x;
  clearAt.y = state.y;
  clearAt.th = state.th;
  clear = S.clearance(world, car, state);
}

function updateSensors() {
  if (state.x === readAt.x && state.y === readAt.y && state.th === readAt.th && readAt.world === world) return;
  readAt.x = state.x;
  readAt.y = state.y;
  readAt.th = state.th;
  readAt.world = world;
  reading = readSensors(world, car, state, sensorSpots);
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
  // the field counts in tenths of a degree from its lower end, so the ends are whole tenths
  const edge = Math.ceil(lock * 10 - 1e-9) / 10;
  el.angle.min = String(-edge);
  el.angle.max = String(edge);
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
  if (!doorBlocked) return 'Something blocks the car where it starts. Move it away from the door.';
  const need = (car.width + 2 * car.margin).toFixed(2);
  const door = world.door.width.toFixed(2);
  if (!car.margin) return `The car does not fit: ${need} m against a ${door} m door. Widen the door or narrow the car.`;
  // the margin is the way out only when the bare car would pass
  const cure = car.width < world.door.width ? 'Widen the door or cut the margin.' : 'Widen the door or narrow the car.';
  return `The car does not fit: ${need} m with safety margin, door ${door} m. ${cure}`;
}

// The keys reach the page only while it has the keyboard, which a page shown
// inside another one gets with the first click.
function hasKeyboard() {
  try {
    return document.hasFocus();
  } catch {
    return true;
  }
}

function readyText() {
  const task = 'Drive in, turn around inside, leave nose-first.';
  // in a headset this is read on the car's display, with the controllers in the hands
  if (vr.state === 'on') return `${task} The right trigger drives, the left one reverses.`;
  const more = vrShown ? ' Enter VR puts you in the driver’s seat.' : '';
  if (touchFirst) return task + more;
  if (!hasKeyboard()) return `${task} Click here, then use the arrow keys or W A S D.${more}`;
  return `${task} Arrow keys or W A S D drive and steer.${more}`;
}

// With the nose pointing out: true when the body, carried straight on along
// its centre line, passes between the door posts.
function linedUp() {
  if (state.y <= 0) return true;
  const out = -Math.sin(state.th);
  const x = state.x + (state.y * Math.cos(state.th)) / out;
  const half = (car.width / 2 + car.margin) / out;
  return x - half >= world.door.x0 && x + half <= world.door.x1;
}

function runNumbers() {
  return `${plural(state.moves, 'move')}, ${state.dist.toFixed(1)} m, ${plural(state.bumps, 'bump')}, ${fmtTime(state.t)}`;
}

// A note that names a button is worded for where it is read, whenever that
// is: on the page, or on the car's display in a headset, which has no Undo
// or Resume button (A, held, and X are those there).
function worded(text) {
  if (vr.state !== 'on') return text;
  if (text === BACK_TEXT) return 'Back at the start. Hold A to bring the last run back.';
  return text.replace(/ Resume carries on from here\.$/, ' X carries on from here.');
}

// The status line in plain words; also sets the lamp beside it.
function statusText() {
  const say = (kind, text) => {
    lamp = kind;
    return text;
  };
  if (vrNote && performance.now() < vrNoteUntil && hudKey() === vrNoteKey) return say(vrNoteLamp, vrNote);
  if (state.done) {
    // in a headset B, held, is the restart; after a run by hand no plan is
    // left, and X finds one first
    const inVr = vr.state === 'on';
    if (finishedBy === 'autopilot') return say('ok', `Turned around by the autopilot: ${runNumbers()}. ${inVr ? 'Hold B' : 'Restart'} to try it yourself.`);
    return say('ok', `Out nose-first. ${runNumbers()}. ${inVr ? 'Hold B to go again, or X to find a way.' : 'Restart to go again.'}`);
  }
  if (search) return say('busy', 'Looking for a way to turn around…');
  if (playback) return say('auto', `Autopilot driving, move ${Math.max(1, planMove() + 1)} of ${plan.result.moves}. Any driving input takes over.`);
  if (world.startBlocked) return say('contact', blockedText());
  if (notice) return say(noticeLamp, worded(notice));
  if (atPlanStart()) return say('go', foundText());
  if (state.contact) {
    const what = clear && clear.kind === 'obstacle' ? 'an obstacle' : clear && clear.kind === 'lane' ? 'the side of the lane' : 'the wall';
    return say('contact', `${car.margin > 0 ? 'The safety margin touches' : 'Touching'} ${what}. Back off and try another angle.`);
  }
  if (state.backedOut) return say('warn', 'You backed out. Turn around inside and leave nose-first.');
  if (state.dist === 0) return say('idle', readyText());
  if (-Math.sin(state.th) >= COS_TOL) return linedUp() ? say('ok', 'Facing the door. Drive out to finish.') : say('go', 'Pointing out. Line the car up with the door.');
  if (!state.entered) return say('go', 'Driving in. Get the whole car through the door.');
  return say('go', 'Inside. Now turn the car around.');
}

// The move of the plan the autopilot is in, driving or paused; -1 otherwise.
function planMove() {
  const ap = playback ? playback.ap : canResume() ? parked.ap : null;
  if (!ap || !plan) return -1;
  const seg = plan.segMove;
  return seg.length ? seg[Math.min(ap.index, seg.length - 1)] : -1;
}

// Sets the success mark on bare ground beside the lane, clear of the plan;
// in the driver's view, where it covers no mirror, inset or display. Where
// there is no such room it is left out: the status line has the result.
function placeStamp() {
  const node = el.result;
  if (node.hidden || inHeadset) return;
  const driver = view === 'driver';
  const spot = driver ? fpv.freeSpot() : scene.freeSpot();
  const room = driver ? el.fpv : el.canvas;
  node.style.visibility = spot ? '' : 'hidden';
  if (!spot) return;
  // where the ground is short of room: first the title alone, then smaller;
  // a strip too narrow for the title at full size gets the small one at once
  const tight = spot.w < 96;
  const figures = $('result-run');
  figures.hidden = false;
  node.classList.remove('is-small');
  node.classList.toggle('is-narrow', spot.w < 170);
  node.style.maxWidth = `${Math.max(76, Math.floor(spot.w))}px`;
  if (tight || node.offsetHeight > spot.h) figures.hidden = true;
  if (tight || node.offsetHeight > spot.h) node.classList.add('is-small');
  const w = node.offsetWidth;
  const h = node.offsetHeight;
  const x = S.clamp(spot.x + (spot.w - w) / 2, 4, Math.max(4, room.clientWidth - w - 4));
  const y = S.clamp(spot.y + (spot.h - h) / 2, 4, Math.max(4, room.clientHeight - h - 4));
  node.style.left = `${Math.round(x)}px`;
  node.style.top = `${Math.round(y)}px`;
}

function updateHud(now) {
  loop.hud++;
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

  // steering: the knob sits at the wanted angle, the bar and the wheel show the real one.
  // Once the run is over the wheel no longer follows, so the knob stays with it.
  const lock = car.maxSteer;
  const shown = keySteer || playback || state.done ? state.steer : steerTarget;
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
    // the same on the Drive tab, which is all of the steering that shows while another sheet is open
    el.peek.textContent = abs < 0.05 ? 'straight' : `${abs.toFixed(1)}° ${side}`;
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
  if (changed('undo', run.history.length === 0 && !run.before)) el.undo.disabled = memo.undo;
  if (changed('canPlay', !!plan || !!playback)) el.play.disabled = !(plan || playback);
  if (changed('playing', !!playback)) {
    el.play.classList.toggle('is-busy', !!playback);
    el.playIdle.toggleAttribute('hidden', !!playback);
    el.playBusy.toggleAttribute('hidden', !playback);
  }
  const playText = playback ? 'Stop' : canResume() ? 'Resume' : 'Watch';
  if (changed('playText', playText)) {
    el.playLabel.textContent = playText;
    el.play.title = playback ? 'Stop the autopilot where it is (Esc)' : playText === 'Resume' ? 'Let the autopilot carry on from here' : 'Watch the autopilot drive the plan (Esc stops it)';
  }
  if (changed('searching', !!search)) {
    el.solve.classList.toggle('is-busy', !!search);
    el.solveIdle.toggleAttribute('hidden', !!search);
    el.solveBusy.toggleAttribute('hidden', !search);
    el.solveLabel.textContent = search ? 'Cancel' : 'Solve';
    el.progress.hidden = !search;
  }
  if (search) setText('progress', el.progress, `${(search.planner ? search.planner.expanded : 0).toLocaleString('en-US')} tried`);

  statusNow = statusText();
  setText('status', el.status, statusNow);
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

const model = { state, guides: true, trail: true, marks: run.marks, flashes: run.flashes, clear: null, selected: -1, playing: false, atPlanStart: false, planMove: -1, gear: 0, touching: false, reading: null, now: 0 };
const drawn = { x: NaN, y: NaN, th: NaN, steer: NaN, gear: 0, touching: false, planMove: -1 };

function drawScene(now) {
  // the plan is not drawn while the driver's view is shown; it is again when it comes back
  if (view !== 'plan') {
    sceneDirty = true;
    return;
  }
  updateClearance();
  updateSensors();
  model.state = state;
  // a fresh plan has the plan view to itself until the driver touches the wheel
  model.guides = opts.guides && !playback && !world.startBlocked && !(atPlanStart() && state.steer === plan.snapshot.steer);
  model.trail = opts.trail;
  model.clear = clear;
  model.selected = selected;
  model.planMove = planMove();
  model.playing = !!playback;
  // the plan's next move is marked before it is driven: at its start, and while it is paused
  model.atPlanStart = !!atPlanStart() || canResume();
  model.gear = gearNow();
  model.touching = touchingNow();
  model.reading = reading;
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

// the sign only: a trigger pulled by degrees must not make the gear flicker
const gearNow = () => (playback ? Math.sign(state.v) : Math.sign(throttleInput()) || Math.sign(state.v));
const touchingNow = () => state.contact || world.startBlocked;

// The driver's view draws only what has changed since its last frame, so it
// is handed the live state every frame.
const fpvModel = { state, gear: 0, reading: null, done: false, now: 0 };
// Guide lines in the driver's view and in a headset as in the plan, which
// has them off while the autopilot drives.
function syncGuides() {
  const guides = opts.guides && !playback && !world.startBlocked;
  if (guides === fpvGuides) return;
  fpvGuides = guides;
  fpv.setOptions({ guides });
}
function drawFpv(now) {
  syncGuides();
  fpvModel.state = state;
  fpvModel.gear = gearNow();
  fpvModel.reading = reading;
  fpvModel.done = state.done;
  fpvModel.now = now;
  fpv.draw(fpvModel);
  // the room for the success sign moves with the view's layout
  if (!el.result.hidden) {
    const f = fpv.freeSpot();
    const at = f ? `${f.x} ${f.y} ${f.w} ${f.h}` : 'none';
    if (at !== stampAt) {
      stampAt = at;
      placeStamp();
    }
  }
}

let lastFrame = performance.now();
let acc = 0;

// The car sounds follow what the steps of this frame did.
const carInput = {
  v: 0, throttle: 0, steer: 0, steerTarget: 0, maxSteer: 0, maxSpeed: 0,
  steerRate: S.DEFAULTS.steerRate, brakeDecel: S.DEFAULTS.brake, accel: S.DEFAULTS.accel,
  active: true, done: false, duck: 0, pace: 1, jumped: false,
};
function updateCarSound(now, pace) {
  if (frameBump !== null) {
    carSound.event('bump', frameBump);
    // and felt in the hands, in a headset
    vr.buzz('bump', frameBump / opts.maxSpeed);
  }
  frameBump = null;
  carInput.v = state.v;
  carInput.throttle = stepInput.throttle;
  carInput.steer = state.steer;
  carInput.steerTarget = stepInput.steer;
  carInput.maxSteer = car.maxSteer;
  carInput.maxSpeed = opts.maxSpeed;
  // The sim keeps stepping while the solver searches (it first brakes the car
  // to rest, and the wheel still turns), so the sounds follow it; the pedal is
  // held at 0 then, so the engine idles. Once out, it idles down and fades.
  carInput.active = !state.done;
  carInput.done = state.done;
  // a step back while the sensor tone holds, so the warning cuts through
  carInput.duck = beeper.state.toneOn ? 1 : 0;
  carInput.pace = pace;
  carInput.jumped = carPut;
  carPut = false;
  carSound.update(carInput, now);
}

// For the test hook: how many frames each loop has run (the window's, and a
// headset session's), the longest wait between two frames in the last full
// second, the simulated time (s), how often the instruments were brought up
// to date (updateHud), and how long the latest slice of a search took (ms).
const loop = { window: 0, xr: 0, slowest: 0, t0: 0, last: 0, max: 0, sim: 0, hud: 0, slice: 0 };
let hudAt = -Infinity; // when the instruments were last brought up to date
let hudWas = -1; // and what was running then (hudKey)
let putAt = -Infinity; // when the car was last put somewhere
let unstepped = false; // ... and no step has run since: stepInput is still of before

// What changes the status line at once: a search, the autopilot, a plan, a
// touch, the end of the run, a note. In a headset the instruments are only
// brought up to date now and then, and when one of these changes.
let noteWas = '';
let notes = 0;
function hudKey() {
  if (notice !== noteWas) {
    noteWas = notice;
    notes++;
  }
  return (search ? 1 : 0) | (playback ? 2 : 0) | (plan ? 4 : 0) | (state.done ? 8 : 0) | (state.contact ? 16 : 0) | (parked ? 32 : 0) | (notes << 6);
}

// One frame of everything but the drawing: the simulation, the solver, the
// sensors, the sound and the instruments. The window's frames call it, and
// a headset's while a session is on (xrTick), never both.
function tick(now) {
  const inVr = vr.state === 'on';
  if (loop.last) loop.max = Math.max(loop.max, now - loop.last);
  loop.last = now;
  if (now - loop.t0 >= 1000) {
    loop.slowest = loop.max;
    loop.max = 0;
    loop.t0 = now;
  }
  const real = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000)); // capped: a stalled tab does not fast-forward
  lastFrame = now;
  // In a headset the autopilot keeps to real time: a garage that swings past
  // faster than a car turns is hard on the stomach.
  const pace = timeScale * (playback && !inVr ? opts.watchSpeed : 1);
  acc += real * pace;
  let n = Math.floor(acc / DT);
  acc -= n * DT;
  if (n > MAX_STEPS) n = MAX_STEPS;
  for (let i = 0; i < n; i++) step();
  loop.sim += n * DT;
  // a headset's frame is short, and one that comes late is felt
  searchSlice(inVr ? VR_SLICE_MS : SEARCH_SLICE_MS);

  updateClearance();
  updateSensors();
  // in a headset a beep stays on the car's side when the driver looks back
  beeper.update(reading, gearNow(), inVr ? Math.cos(vr.input.yaw) : 1);
  if (carPut) {
    putAt = now;
    unstepped = true;
  }
  if (n > 0) unstepped = false;
  updateCarSound(now, pace);
  // nobody sees the page's instruments from inside a headset: four times a second will do
  const key = hudKey();
  if (!inVr || now - hudAt >= VR_HUD_MS || key !== hudWas) {
    hudAt = now;
    hudWas = key;
    updateHud(now);
  }
  while (run.flashes.length && now - run.flashes[0].t0 > 600) run.flashes.shift();
}

// What the page shows of it: the plan, or the driver's view.
function drawFlat(now) {
  shapeTools();
  if (view === 'driver') drawFpv(now);
  else if (
    sceneDirty || run.flashes.length || state.x !== drawn.x || state.y !== drawn.y || state.th !== drawn.th || state.steer !== drawn.steer ||
    gearNow() !== drawn.gear || touchingNow() !== drawn.touching || planMove() !== drawn.planMove
  ) {
    drawScene(now);
  }
}

// The window's frames. They are asked for all along; while a headset session
// is on its own frames do the work (xrTick), and these pass.
function frame(now) {
  requestAnimationFrame(frame);
  if (vr.state === 'on') return;
  loop.window++;
  tick(now);
  drawFlat(now);
}

// ---------------------------------------------------------------- VR

// A frame of the headset: vr.js calls this once for each, after it has read
// the controllers and before it asks for the picture (fillXr).
function xrTick(now) {
  loop.xr++;
  tick(now);
}

// What the controllers' rules need to know of the run, read once a frame.
const drive = { busy: false, rest: true, steer: 0, grab: true, wheel: null, reading: null, gear: 0 };
let wheelCar = null;
let wheelSeat = '';
function xrDrive() {
  if (car !== wheelCar || opts.seat !== wheelSeat) {
    // where the steering wheel is, for a hand that reaches for it
    wheelCar = car;
    wheelSeat = opts.seat;
    drive.wheel = wheelFrame(car, opts.seat);
  }
  drive.busy = !!(search || playback);
  drive.rest = state.v === 0;
  drive.steer = state.steer;
  drive.grab = opts.vrGrab;
  drive.reading = reading;
  drive.gear = gearNow();
  return drive;
}

// X in a headset, and Escape: whatever is running on its own stops.
function stopRunning() {
  if (search) cancelSearch();
  else if (playback) pausePlayback();
}

const xrPose = { x: 0, y: 0, th: 0 }; // the car as the headset draws it
let xrSteer = 0;
let xrFade = 0;
let xrAt = 0; // the time of the frame they were worked out for
const xrHud = { cm: NaN, clearText: '', second: -1, timeText: '0:00', result: { moves: 0, bumps: 0, timeText: '0:00', plan: true }, debug: [], debugAt: -Infinity };

// What the headset is to draw in this frame: the car, the dip of the view
// and what the screens in the car say. f is the renderer's one object
// (fpv.js lists its fields above xrDraw); vr.js has filled in the eyes, the
// seat, the hands and the card.
function fillXr(f) {
  const now = lastFrame;
  xrAt = now;
  // The simulation steps 120 times a second and a headset shows 72 or 90
  // frames, so its frames hold one step and two in turn: drawn as it stands,
  // the car would move in a stutter. It is drawn carried on by the time the
  // steps have not used up yet, and so is the steering. At rest that is the
  // state itself.
  const lead = state.v * acc;
  if (lead !== 0) {
    const p = S.stepPose(state, state.steer, lead, car.wheelbase);
    xrPose.x = p.x;
    xrPose.y = p.y;
    xrPose.th = p.th;
  } else {
    xrPose.x = state.x;
    xrPose.y = state.y;
    xrPose.th = state.th;
  }
  xrSteer = state.steer;
  if (!state.done && !unstepped) {
    // A key or a hand on the wheel aims at an angle the wheel turns to at the
    // full rate. A stick aims only one step ahead each time: it is carried on
    // towards the lock it is pushed to, at its share of the rate.
    const stick = stickSteer ? vr.input.stick : 0;
    const turn = S.DEFAULTS.steerRate * acc * (stick ? Math.abs(stick) : 1);
    const target = stick ? Math.sign(stick) * car.maxSteer : stepInput.steer;
    xrSteer += S.clamp(S.clamp(target, -car.maxSteer, car.maxSteer) - xrSteer, -turn, turn);
  }
  syncGuides();
  const m = f.model;
  m.state = state;
  m.pose = xrPose;
  m.steer = xrSteer;
  m.gear = gearNow();
  m.reading = reading;
  m.done = state.done;
  m.now = now;

  // The view is at the fog colour in the frame the car is put somewhere
  // (restart, undo, a plan played from its start) or the seat is taken, and
  // comes back over a third of a second: a jump of the whole world is not shown.
  const since = now - Math.max(putAt, vr.input.anchoredAt);
  xrFade = since < VR_FADE_MS ? 1 - Math.max(0, since) / VR_FADE_MS : 0;
  f.fade = xrFade;

  // the screens: the status line as the page has it, and the instruments
  const h = f.hud;
  h.status = statusNow;
  h.lamp = lamp;
  h.progress = search ? (search.planner ? search.planner.expanded : 0) : null;
  h.gear = m.gear;
  h.auto = !!playback;
  h.turnedDeg = Math.abs(state.th - world.start.th) / S.DEG;
  h.out = -Math.sin(state.th) >= COS_TOL; // as the page's dial: pointing out, within the goal's tolerance
  const dist = clear && clear.kind !== null ? clear.dist : Infinity;
  const cm = Number.isFinite(dist) ? Math.round(dist * 100) : -1;
  if (cm !== xrHud.cm) {
    xrHud.cm = cm;
    xrHud.clearText = cm < 0 ? '' : fmtLength(dist);
  }
  h.clearText = xrHud.clearText;
  // as the page's own gauge: red in touch, amber within 30 cm, green from where its first bar lights
  h.clearZone = dist < 0.05 ? 3 : dist < 0.3 ? 2 : dist < 1.5 ? 1 : 0;
  h.moves = state.moves;
  h.bumps = state.bumps;
  const second = Math.floor(state.t);
  if (second !== xrHud.second) {
    xrHud.second = second;
    xrHud.timeText = fmtTime(state.t);
  }
  h.timeText = xrHud.timeText;
  if (state.done) {
    const r = xrHud.result;
    r.moves = state.moves;
    r.bumps = state.bumps;
    r.timeText = xrHud.timeText;
    r.plan = !!plan; // one left to watch: after a run by hand there is none
    h.result = r;
  } else h.result = null;
  h.map = opts.map;
  if (vrDebug && now - xrHud.debugAt >= VR_HUD_MS) {
    // with ?vrdebug in the address: how the frames are coming, on the plan screen
    xrHud.debugAt = now;
    const i = vr.info();
    const d = xrHud.debug;
    d[0] = `${Math.round(i.fps)} fps`;
    d[1] = `slowest ${Math.round(i.slowest)} ms`;
    d[2] = `stencil ${i.stencil}`;
    d[3] = i.lastError ? `error: ${i.lastError}` : 'no error';
  }
  h.debug = vrDebug ? xrHud.debug : null;
}

// The sound rests while nobody can see or hear the page: with the document
// hidden, or, while a headset session is on, with the headset taken off. The
// shared context rests a moment after the car's sounds, whose fade plays
// first (a hidden page's timers may run late, which only rests it later).
let soundRest = 0;
function setSeen(seen) {
  clearTimeout(soundRest);
  if (seen) {
    // the car first, so that it starts silent and fades in
    carSound.resume();
    beeper.resume();
    return;
  }
  carSound.suspend();
  soundRest = setTimeout(() => beeper.suspend(), 150);
  releaseAll();
  // a hidden page may never be shown again: save what is pending
  if (persistTimer) persist(true);
}
// While a session is on, the sound follows the session, not the document:
// some headsets count the page as hidden for as long as they show the session.
const seenNow = () => (vr.state === 'on' ? vr.visibility !== 'hidden' : !document.hidden);

// The Enter VR button: what it says, and the note over the scene while the
// picture is in the headset.
function syncVr() {
  const s = vr.state;
  el.vrLabel.textContent = s === 'on' ? 'Exit VR' : s === 'entering' ? 'Starting VR…' : 'Enter VR';
  if (s === 'entering') el.vr.setAttribute('aria-disabled', 'true');
  else el.vr.removeAttribute('aria-disabled');
  el.vr.title = s === 'on' ? 'Leave the headset’s view' : s === 'entering' ? '' : 'Drive from the seat in a VR headset';
  el.vrNote.hidden = s !== 'on';
  showSupport();
}

// With ?vrdebug in the address: a line on the page says why Enter VR is
// there or not (vr.js keeps the step that decided, and the headset's answers
// so far), for a headset where the button does not come. Without it the line
// shows only in a frame that may not use a headset (as claude.ai shows the
// page) in a headset's own browser, to say where VR does work.
const HEADSET_BROWSER = /OculusBrowser|Quest|Pico|Wolvic|Mobile VR/i; // a hint only, never to decide what the page can do
const PAGE_HOME = 'https://sirdarckcat.github.io/parking/';
function showSupport() {
  if (!el.vrCheck) return;
  const s = vr.support;
  const hint = !vrDebug && s.step === 'frame' && HEADSET_BROWSER.test(navigator.userAgent || '');
  if (!vrDebug && !hint) {
    el.vrCheck.hidden = true;
    return;
  }
  const answers = s.history.length ? ' Answers: ' + s.history.map((h) => `${h.by} ${h.ok ? 'yes' : h.step === 'error' ? 'error' : 'no'} at ${(h.at / 1000).toFixed(1)} s`).join(', ') + '.' : '';
  if (hint) {
    el.vrCheck.textContent = 'To drive in VR, open the simulator in a tab of its own: ';
    const a = document.createElement('a');
    a.href = PAGE_HOME;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = PAGE_HOME.replace(/^https:\/\//, '');
    el.vrCheck.append(a);
  } else if (s.step === 'ok') el.vrCheck.textContent = `VR check: ready, ${s.detail}.${answers}`;
  else if (s.step === 'asking') el.vrCheck.textContent = `VR check: ${s.detail}…${answers}`;
  else el.vrCheck.textContent = `VR check: no Enter VR button, because ${s.detail}.${answers}`;
  el.vrCheck.dataset.step = s.step;
  el.vrCheck.hidden = vr.state !== 'off';
}

// The session has started, ended, failed to start, or its headset was put on
// or taken off (vr.js calls this).
function onVrChange() {
  const now = performance.now();
  inHeadset = vr.state === 'on';
  // the loops change hands here: neither counts the other's time
  lastFrame = now;
  loop.last = 0;
  syncVr();
  setSeen(seenNow());
  if (vr.state === 'on') {
    // the car's display shows the status line: a note about the last session
    // or a failed start would stand there in place of what to do now
    if (notice && notice === vrNote) notice = '';
    vrNote = '';
    return;
  }
  if (vr.state !== 'off') return;
  // a headset switched on or taken away while a session ran or started
  if (vrSupport !== null && vrSupport !== vrShown) showVrButton(vrSupport);
  // back on the page: everything it shows is brought up to date and drawn again
  if (vr.notice) {
    vrNote = vr.notice;
    vrNoteLamp = /^Left VR/.test(vrNote) ? 'idle' : 'warn';
    vrNoteUntil = now + VR_NOTE_MS;
    // where nothing else has the line, the note stays on it as any other
    // does; over a finished run, a search or the autopilot it is there for
    // a few seconds only, and not at all once the search has ended
    if (!state.done && !search && !playback) {
      notice = vrNote;
      noticeLamp = vrNoteLamp;
      noticeHold = now + 2500;
    }
    vrNoteKey = hudKey();
  }
  sceneDirty = true;
  stampAt = '';
  hudAt = now;
  updateHud(now);
  placeStamp();
}

// ------------------------------------------------------------- input

let pointerLast = false;
window.addEventListener(
  'pointerdown',
  () => {
    pointerLast = true;
    // the first press is where sound may start
    if (wantSound()) beeper.unlock();
    // Shown inside another page, this one has the keyboard only once it is
    // focused, and a press on a pedal or the steering slider does not do that
    // by itself (they prevent the default). No effect where it has it already.
    try {
      window.focus();
    } catch {
      // not allowed here
    }
  },
  true
);
window.addEventListener(
  'keydown',
  () => {
    pointerLast = false;
    if (wantSound()) beeper.unlock();
  },
  true
);
// A touch lets a page start sound only as the finger lifts, not as it lands,
// so unlock there as well: otherwise a first touch that holds a pedal would
// leave the sound locked until a later press.
for (const type of ['pointerup', 'touchend']) {
  window.addEventListener(
    type,
    () => {
      if (wantSound()) beeper.unlock();
    },
    true
  );
}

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

// A key that types a Latin letter does what the legend says for that letter,
// wherever the layout puts it. Other keys go by their place on the keyboard:
// the arrows, and W A S D where those places type something else. C, R and U
// go by place only on a keyboard without Latin letters, so that no key with
// another letter on it restarts the run; that holds for every letter of the
// Latin script, the ones outside a to z (ı, é, ß) included. V, M, Q and E
// (the view, the sound, a glance left or right) go the same way. By place
// means a key that types a letter of another script (or a vowel sign, as
// Thai and Hindi keys do): a punctuation key in one of those places on a
// Latin layout (AZERTY has a comma where QWERTY has M) does nothing. A glance
// gives way to W A S D by place, so that AZERTY's Q (in the place of A) and
// Dvorak's E (in the place of D) still steer.
const LETTERS = { w: 'fwd', s: 'rev', a: 'left', d: 'right', c: 'centre', r: 'restart', u: 'undo', v: 'view', m: 'sound', q: 'glanceLeft', e: 'glanceRight' };
const KEYS = {
  ArrowUp: 'fwd', KeyW: 'fwd', ArrowDown: 'rev', KeyS: 'rev',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
  Space: 'centre', Backspace: 'undo', Delete: 'remove', Escape: 'stop',
};
const PLACES = { KeyC: 'centre', KeyR: 'restart', KeyU: 'undo', KeyV: 'view', KeyM: 'sound', KeyQ: 'glanceLeft', KeyE: 'glanceRight' };
const KEY_NAMES = { w: 'KeyW', a: 'KeyA', s: 'KeyS', d: 'KeyD', c: 'KeyC', r: 'KeyR', u: 'KeyU', v: 'KeyV', m: 'KeyM', q: 'KeyQ', e: 'KeyE', ' ': 'Space' };

// One name per physical key, so two keys for the same action are held apart.
const keyId = (e) => e.code || KEY_NAMES[String(e.key).toLowerCase()] || e.key;

const LATIN_LETTER = /^\p{Script=Latin}$/u;
const LETTER_OR_SIGN = /^[\p{L}\p{M}]$/u;

function keyAction(e, id) {
  const key = String(e.key);
  const latin = LATIN_LETTER.test(key);
  const letter = latin ? LETTERS[key.toLowerCase()] : null;
  if ((letter === 'glanceLeft' || letter === 'glanceRight') && KEYS[id]) return KEYS[id];
  return letter || KEYS[id] || (!latin && LETTER_OR_SIGN.test(key) && PLACES[id]) || null;
}

function centreWheel() {
  takeControl(false);
  // a hand on the wheel in a headset lets go of it; a trigger that is driving drives on
  vr.release('wheel');
  wheelHeld = false;
  steerTarget = 0;
  nudge = null;
}

// Q and E turn the driver's head while held; both at once look ahead.
function syncGlance() {
  const dir = view === 'driver' ? (glanceKeys.right.size ? 1 : 0) - (glanceKeys.left.size ? 1 : 0) : 0;
  if (dir === glanceNow) return;
  glanceNow = dir;
  fpv.setGlance(dir);
}

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (isField(t)) {
    if (e.key === 'Escape') {
      // leave the field as it was: what is half typed is not applied
      panels.sync(t);
      panels.syncOptions(t);
      if (t === el.angle) el.angle.value = (-state.steer / S.DEG || 0).toFixed(1);
      t.blur();
    } else if (e.key === 'Enter' && t instanceof HTMLInputElement && t.type === 'number') {
      // done with this number: leaving the field applies it, and the keys drive again
      t.blur();
    }
    return;
  }
  // with a headset on and its card up, Space and Enter take the seat, as a trigger does
  if (vr.state === 'on' && vr.input.card && (e.code === 'Space' || e.code === 'Enter')) {
    e.preventDefault();
    if (!e.repeat) vr.seat();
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
  const action = keyAction(e, id);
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
    } else {
      // a second steering key joins: this is no tap any more
      nudge = null;
    }
    keySteer = true;
    held[action].add(id);
  } else if (action === 'glanceLeft' || action === 'glanceRight') {
    if (view !== 'driver') return;
    glanceKeys[action === 'glanceLeft' ? 'left' : 'right'].add(id);
    syncGlance();
  } else if (action === 'view') toggleView();
  else if (action === 'sound') toggleSound();
  else if (action === 'centre') centreWheel();
  else if (action === 'restart') restart(true, true);
  else if (action === 'undo') undo();
  else if (action === 'remove') panels.removeSelected();
  else if (action === 'stop') {
    // whatever is running on its own, else the obstacle selection
    if (search || playback) stopRunning();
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
  glanceKeys.left.delete(id);
  glanceKeys.right.delete(id);
  syncGlance();
});

function releaseAll() {
  for (const set of Object.values(held)) set.clear();
  nudge = null;
  settleSteering();
  glanceKeys.left.clear();
  glanceKeys.right.clear();
  syncGlance();
}
// the keys only: what a headset's controllers hold is not kept in `held`
window.addEventListener('blur', releaseAll);
document.addEventListener('visibilitychange', () => setSeen(seenNow()));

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
onClick(el.reset, () => restart(true, true));
onClick(el.solve, () => {
  if (search) cancelSearch();
  else solve();
});
onClick(el.play, () => {
  if (playback) pausePlayback();
  else play();
});
onClick(el.view, toggleView);
onClick(el.sound, toggleSound);
el.vr.addEventListener('click', () => {
  // the request for the session comes first: a browser grants it only to the press itself
  vr.toggle();
  // sound may start here whatever its switch says: it can be turned on from inside the headset
  beeper.unlock();
  // the keyboard goes back to driving: Space and Enter take the seat
  el.vr.blur();
});

// obstacles: pick and drag them in the plan
el.canvas.addEventListener('pointerdown', (e) => {
  if (e.button > 0 || drag) return;
  // a value still being typed belongs to the obstacle picked now, not to the one picked next
  commitField();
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
  applyConfig({ garage: { obstacles: garage.obstacles.map((q, j) => (j === drag.i ? { ...q, x, y } : q)) } }, el.canvas);
});
function dropDrag() {
  drag = null;
  el.canvas.style.cursor = memo.hover ? 'grab' : '';
}
function endDrag(e) {
  if (drag && e.pointerId === drag.id) dropDrag();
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
  fpv.readTheme();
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
    restart(true, true);
  },
  setTimeScale(k) {
    const v = Number(k);
    timeScale = Number.isFinite(v) && v > 0 ? Math.min(v, 64) : 1;
  },
  solve,
  play,
  // the latest parking sensor reading, what the sound is doing, and the driver's view
  get sensors() {
    return reading;
  },
  get audio() {
    return beeper.state;
  },
  // and what the engine, brakes and steering are doing
  get carAudio() {
    return carSound.state;
  },
  get fpv() {
    return fpv.info();
  },
  get opts() {
    return { ...opts };
  },
  setView,
  // the headset: the session, the seat and the controllers (vr.js's info),
  // whether the button shows, the car as it was last drawn for the eyes (and
  // the time of that frame), and what the renderer drew (fpv.js's xrInfo)
  get vr() {
    const x = fpv.xrInfo();
    return { ...vr.info(), shown: vrShown, debug: vrDebug, pose: { ...xrPose }, steer: xrSteer, fade: xrFade, at: xrAt, mirrors: x.mirrors, screens: x.screens, lamps: x.lamps, portals: x.portals, xr: x };
  },
  // frames run by the window's loop and by a headset session's, and the
  // longest wait between two of them in the last full second (ms); the
  // simulated time (s); how often the instruments were brought up to date;
  // how long the latest slice of a search took (ms)
  get loop() {
    return { window: loop.window, xr: loop.xr, slowest: loop.slowest, sim: loop.sim, hud: loop.hud, slice: loop.slice };
  },
};

if (!fpv.supported) {
  el.view.setAttribute('aria-disabled', 'true');
  el.view.title = 'Driver’s view: this browser cannot draw it (no WebGL)';
  $('fpv-note').textContent = 'This browser cannot draw the driver’s view: it has no WebGL. The plan and the parking sensors work as before.';
} else if (touchFirst) {
  // the keys of the note are of no use here
  $('fpv-note').textContent = 'The button at the top right of the plan switches to the view from the seat. Drag the view to look around, and tap it twice to look ahead again.';
}
// Enter VR shows only where a headset can be used: with WebGL, WebXR allowed
// in this document, and a headset that says it can show an immersive session.
function showVrButton(ok) {
  vrShown = ok;
  el.vr.hidden = !ok;
  el.vrGrab.hidden = !ok;
  syncVr();
}
vr.supported.then((ok) => {
  if (ok && vrSupport === null) showVrButton(true);
  showSupport();
});
showSupport();
new ResizeObserver(measureTools).observe(el.tools);
new ResizeObserver(measureTools).observe(el.scene);
measureTools();
applyView();
applySound();
updateSensors();
syncSteerScale();
panels.sync(null);
// the address still shows what the page had before its last save: bring it up to date
if (staleLink && currentHash() !== '#' + encodeHash(garage, car)) persist();
// a visit that brought its own saved set-up: the address becomes a link to it,
// so that copying it shares what is on screen (nothing is saved by this)
else if (hadStored) writeHash(garage, car);
requestAnimationFrame(frame);

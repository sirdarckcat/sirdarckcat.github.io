// Car sounds through Web Audio: the engine, the brakes and the steering, all
// synthesised (no samples), and kept quiet: a modern car manoeuvring in a
// garage, with the parking sensor beeps always clearly on top.
//
// Two layers. carSoundModel() is pure: it turns what the simulation does each
// frame (speed, pedal, steering) into levels and pitches, and can be tested
// without audio. createCarSounds() plays those through a graph on the page's
// one AudioContext (the beeper's), there while the car sounds are on: the
// continuous voices run all along at zero gain and only their levels move, by
// short glides, never steps, so nothing clicks. Short one-shots (the settle
// after a stop, a bump) are nodes made for the occasion and released after.
import { DEFAULTS } from './sim.js';

const DEG = Math.PI / 180;

// ------------------------------------------------------------- the model

const MAX_DT = 0.1; // s, the longest frame the model takes
const MIN_DT = 1e-4; // s, shorter is no time at all (rates from it would be noise)
const SMOOTH = 0.05; // s, time constant of the speed and steering rates
// The sim steps at a fixed rate and a frame brings 0, 1 or several steps, so
// a change within a frame may be up to one step longer than the frame. A car
// put somewhere (restart, undo) makes no sound: the page says when it puts
// it; for a caller that does not, a change far beyond what the sim can do in
// a frame is taken for one.
const STEP_SLACK = 0.02; // s
const JUMP_MARGIN = 1.25;

const IDLE_RPM = 800;
const TOP_RPM = 1800; // at maxSpeed, in first gear or reverse
const BLIP_RPM = 320; // extra while pulling away hard
const CRUISE_LOAD = 0.3; // holding speed on the flat
const IDLE_LEVEL = 0.55; // engine level standing, of 1 at full load
const DONE_HOLD = 0.6; // s the engine idles on once the run is over
const DONE_FADE = 1.5; // s, then it fades out over this
const START_FADE = 0.5; // s, and comes back over this

const WHINE_LOW = 500; // Hz, reverse gear whine creeping
const WHINE_HIGH = 1300; // Hz, at maxSpeed

const SQUEAL_SPEED = 0.4; // m/s, brakes squeal only below this
const SQUEAL_EFFORT = 0.3; // of the full brake
const SQUEAL_MIN = 0.14; // s, once started it lasts at least this
const SQUEAL_MAX = 0.32; // s, and never longer (the release adds ~0.1 s)
const SQUEAL_LOW = 2500; // Hz, pitch picked per stop in this range
const SQUEAL_HIGH = 3200;
const STOP_SPEED = 0.3; // m/s, stops from this fast settle with a thump

const PUMP_LOW = 300; // Hz, power steering pump turning slowly
const PUMP_HIGH = 420; // Hz, at the full steering rate
const RELIEF = 0.4; // pump pitch rise against the lock
const LOCK_TOL = 0.3 * DEG;
const PUSH_HOLD = 0.3; // s the relief note holds against the lock
const PUSH_FADE = 0.3; // s, then eases off (the driver lets the wheel be)
const FLOOR_LOCK = 0.7; // of full lock, where the floor starts to squeak
const FLOOR_LOW = 900; // Hz
const FLOOR_HIGH = 1200;

const FALLBACK = {
  maxSpeed: DEFAULTS.maxSpeed,
  steerRate: DEFAULTS.steerRate,
  brakeDecel: DEFAULTS.brake,
  accel: DEFAULTS.accel,
  maxSteer: 34 * DEG,
};

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const finite = (x, fallback) => (typeof x === 'number' && Number.isFinite(x) ? x : fallback);
const positive = (x, fallback) => (typeof x === 'number' && x > 0 && x < Infinity ? x : fallback);
const unit = (x) => clamp(finite(x, 0), 0, 1);

// One step of a seeded generator: [a number in 0..1, the next seed].
function draw(seed) {
  const a = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(a ^ (a >>> 15), a | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, a];
}

// A one-pole glide towards target with separate rise and fall times.
function follow(from, target, dt, rise, fall) {
  const tau = target > from ? rise : fall;
  return from + (target - from) * (1 - Math.exp(-dt / tau));
}

// The state before the first frame.
export function carSoundInit(seed = 1) {
  return {
    seed: seed >>> 0,
    fresh: true, // no frame seen yet: the first one sets v and steer
    t: 0,
    v: 0,
    steer: 0,
    acc: 0, // m/s^2, smoothed change of |v|
    rate: 0, // rad/s, smoothed steering rate
    rpm: IDLE_RPM,
    load: 0,
    on: 1, // the engine running: 0 once faded out at the end of a run
    doneT: 0,
    engine: IDLE_LEVEL,
    reverse: 0,
    reversePitch: WHINE_LOW,
    hiss: 0,
    squeal: 0,
    squealPitch: (SQUEAL_LOW + SQUEAL_HIGH) / 2,
    squealK: 0, // this stop's squeal level
    squealT: 0,
    squealOn: false,
    travel: 0, // counts the car's stops: each travel from rest to rest squeals at most once
    squealFor: -1, // the travel the latest squeal belonged to
    stopPeak: 0, // fastest |v| since the car last stood
    braked: false,
    collided: false,
    pump: 0,
    pumpPitch: PUMP_LOW,
    push: 0,
    relief: 0, // the pump's pitch rise against the lock, 0..1
    pushT: 0,
    pushing: false,
    scrub: 0,
    floorSqueal: 0,
    floorPitch: FLOOR_LOW,
    thump: 0,
    bump: 0,
  };
}

// The numbers of a state that may be garbage, repaired.
function repair(prev) {
  const base = carSoundInit(prev && Number.isFinite(prev.seed) ? prev.seed : 1);
  if (!prev || typeof prev !== 'object') return base;
  const out = { ...base };
  for (const k of Object.keys(base)) {
    const b = base[k];
    const p = prev[k];
    if (typeof b === 'number') out[k] = typeof p === 'number' && Number.isFinite(p) ? p : b;
    else if (typeof b === 'boolean') out[k] = typeof p === 'boolean' ? p : b;
  }
  out.seed = out.seed >>> 0;
  return out;
}

// carSoundModel(prev, input, dt) -> next. prev is the state the last call
// returned (or null to start); dt the real seconds since then. See the input
// fields in createCarSounds().
export function carSoundModel(prev, input, dt) {
  const p = repair(prev);
  const n = { ...p, thump: 0, bump: 0 };
  const inp = input && typeof input === 'object' ? input : {};
  const h = typeof dt === 'number' && dt >= MIN_DT ? Math.min(dt, MAX_DT) : 0;

  const maxSpeed = positive(inp.maxSpeed, FALLBACK.maxSpeed);
  const steerRate = positive(inp.steerRate, FALLBACK.steerRate);
  const brakeDecel = positive(inp.brakeDecel, FALLBACK.brakeDecel);
  const accel = positive(inp.accel, FALLBACK.accel);
  const maxSteer = clamp(positive(inp.maxSteer, FALLBACK.maxSteer), 1 * DEG, 89 * DEG);
  const pace = positive(inp.pace, 0); // sim seconds per real second, when known
  const done = inp.done === true;
  const active = inp.active !== false && !done;
  const v = clamp(finite(inp.v, p.v), -100, 100);
  const steer = clamp(finite(inp.steer, p.steer), -Math.PI, Math.PI);
  const throttle = clamp(finite(inp.throttle, 0), -1, 1);
  const target = finite(inp.steerTarget, NaN);

  // a bump is news even in a frame that brings no time
  const bumped = !!inp.bump && active;
  if (bumped) {
    const speed = Math.abs(finite(inp.bumpSpeed, 0));
    n.bump = clamp(0.3 + (0.7 * speed) / maxSpeed, 0.3, 1);
    n.collided = true;
    n.squealOn = false;
    n.squealFor = n.travel;
  }
  if (h === 0) return n;
  n.t = p.t + h;
  const k = 1 - Math.exp(-h / SMOOTH);

  // the rates of change, unless the car was put somewhere
  let dv = 0;
  let ds = 0;
  let jumped = p.fresh || inp.jumped === true;
  if (!p.fresh) {
    const slack = (Math.max(1, pace || 4) * h + STEP_SLACK) * JUMP_MARGIN;
    dv = Math.abs(v) - Math.abs(p.v);
    ds = steer - p.steer;
    if (Math.abs(ds) > steerRate * slack + 1e-3 || inp.jumped === true) ds = 0;
    // Only a caller that does not say is second-guessed from the speed: the
    // sim's own stops may drop the last few tenths of a m/s within a frame
    // (the autopilot's, at the end of each move), and those settle as any.
    const told = typeof inp.jumped === 'boolean';
    if (told ? inp.jumped : !bumped && Math.abs(dv) > Math.max(brakeDecel, accel) * slack + 0.02) {
      dv = 0;
      jumped = true;
    }
  }
  const scale = pace > 0 ? pace : 1; // rates per second of sim time
  n.acc = clamp(p.acc + (dv / h / scale - p.acc) * k, -1e3, 1e3);
  n.rate = clamp(p.rate + (ds / h / scale - p.rate) * k, -1e3, 1e3);
  n.v = v;
  n.steer = steer;
  n.fresh = false;

  const speed = active ? Math.abs(v) : 0;
  const share = Math.min(speed / maxSpeed, 1.25);
  const share1 = Math.min(share, 1);
  const moving = speed > 1e-3;
  const wasMoving = Math.abs(p.v) > 1e-3;
  const flipped = p.v * v < 0;
  const decel = Math.max(0, -n.acc);
  // a stop over within one frame (a fast pace) still counts as braking
  const rawDecel = !jumped && !bumped && wasMoving ? Math.max(0, -dv / h / scale) : 0;
  const effort = active ? clamp(Math.max(decel, moving ? 0 : rawDecel) / brakeDecel, 0, 1) : 0;
  const braking = active && (moving || wasMoving) && effort > 0.1;

  // --- engine
  const pedal = active && Math.abs(throttle) > 0.02;
  const sameWay = speed < 0.02 || Math.sign(throttle) === Math.sign(v);
  const pulling = pedal && sameWay && effort <= 0.15;
  const accShare = clamp(n.acc / accel, 0, 1);
  const loadTarget = pulling ? CRUISE_LOAD + (1 - CRUISE_LOAD) * accShare : 0;
  n.load = clamp(follow(p.load, loadTarget, h, 0.06, 0.025), 0, 1);
  const blip = pulling ? BLIP_RPM * accShare * Math.max(0, 1 - share / 0.7) : 0;
  const rpmTarget = IDLE_RPM + (TOP_RPM - IDLE_RPM) * share + blip;
  n.rpm = clamp(follow(p.rpm, rpmTarget, h, 0.05, 0.1), IDLE_RPM * 0.5, TOP_RPM * 1.6);
  if (done) n.doneT = p.doneT + h;
  else n.doneT = 0;
  const onTarget = done && n.doneT > DONE_HOLD ? 0 : 1;
  n.on = onTarget < p.on ? Math.max(onTarget, p.on - h / DONE_FADE) : Math.min(onTarget, p.on + h / START_FADE);
  n.engine = clamp((IDLE_LEVEL + (1 - IDLE_LEVEL) * n.load) * n.on, 0, 1);
  const backing = active && v < -1e-3;
  n.reverse = clamp(follow(p.reverse, backing ? Math.pow(share1, 0.6) : 0, h, 0.04, 0.05), 0, 1);
  n.reversePitch = WHINE_LOW + (WHINE_HIGH - WHINE_LOW) * Math.min(share, 1.2);

  // --- brakes
  const brakeSpeed = Math.min(1, Math.max(speed, active ? Math.abs(p.v) : 0) / maxSpeed);
  n.hiss = clamp(follow(p.hiss, braking ? effort * Math.pow(brakeSpeed, 0.75) : 0, h, 0.015, 0.04), 0, 1);

  if (!active || jumped) {
    // a fresh start: no stop under way
    n.stopPeak = 0;
    n.braked = false;
    n.collided = bumped;
    n.squealOn = false;
    n.travel = (p.travel + 1) % 1e9;
  }
  if (active && (moving || wasMoving)) {
    n.stopPeak = Math.max(n.stopPeak, Math.abs(p.v), speed);
    if (effort > 0.2) n.braked = true;
  }
  if (active && !jumped && ((!moving && wasMoving) || flipped)) {
    // at rest (or through rest into the other way within the frame)
    if (n.stopPeak >= STOP_SPEED && n.braked && !n.collided) n.thump = clamp(n.stopPeak / maxSpeed, 0.35, 1);
    n.stopPeak = flipped ? speed : 0;
    n.braked = false;
    n.collided = false;
    n.travel = (n.travel + 1) % 1e9;
  }

  const squealWanted = braking && moving && effort >= SQUEAL_EFFORT && speed < SQUEAL_SPEED && n.stopPeak >= STOP_SPEED && !n.collided && n.squealFor !== n.travel;
  if (squealWanted && !n.squealOn) {
    let r;
    [r, n.seed] = draw(n.seed);
    n.squealPitch = SQUEAL_LOW + (SQUEAL_HIGH - SQUEAL_LOW) * r;
    [r, n.seed] = draw(n.seed);
    // a stop from speed squeals out loud, a tap of the pedal while inching only
    // faintly: parking is many short stops, and a full squeal at each grates
    n.squealK = (0.5 + 0.5 * r) * (0.35 + 0.65 * Math.min(1, n.stopPeak / maxSpeed));
    n.squealOn = true;
    n.squealFor = n.travel;
    n.squealT = 0;
  } else if (n.squealOn) {
    n.squealT = p.squealT + h;
    if (n.squealT >= SQUEAL_MAX || (!squealWanted && n.squealT >= SQUEAL_MIN)) n.squealOn = false;
  }
  n.squeal = clamp(follow(p.squeal, n.squealOn ? n.squealK : 0, h, 0.012, 0.035), 0, 1);

  // --- steering
  const rateShare = active ? clamp(Math.abs(n.rate) / steerRate, 0, 1) : 0;
  const atLock = Math.abs(steer) >= maxSteer - LOCK_TOL;
  const toLock = Number.isFinite(target) && Math.sign(target) === Math.sign(steer) && Math.abs(target) >= maxSteer - LOCK_TOL;
  // against the lock: only when the wheel got there by turning, not when the
  // car was put there with it on lock
  n.pushing = active && atLock && toLock && (p.pushing || rateShare > 0.2);
  n.pushT = n.pushing ? (p.pushing ? p.pushT + h : 0) : 0;
  const pushTarget = n.pushing ? (n.pushT < PUSH_HOLD ? 1 : Math.exp(-(n.pushT - PUSH_HOLD) / PUSH_FADE)) : 0;
  n.push = clamp(follow(p.push, pushTarget, h, 0.04, 0.08), 0, 1);
  // the relief valve's note holds its pitch while it fades
  n.relief = clamp(follow(p.relief, n.pushing ? 1 : 0, h, 0.04, 0.04), 0, 1);
  const pumpStand = 1 - 0.4 * share1; // dry steering loads the pump most
  const pumpTarget = Math.max(Math.pow(rateShare, 0.8), 0.6 * pushTarget) * pumpStand;
  n.pump = clamp(follow(p.pump, pumpTarget, h, 0.03, 0.08), 0, 1);
  n.pumpPitch = (PUMP_LOW + (PUMP_HIGH - PUMP_LOW) * Math.max(rateShare, n.relief)) * (1 + RELIEF * n.relief);
  const scrubStand = 1 - 0.65 * share1; // tyres twisting on the spot scrub most
  n.scrub = clamp(follow(p.scrub, rateShare * scrubStand, h, 0.02, 0.05), 0, 1);
  const lockShare = Math.min(1, Math.abs(steer) / maxSteer);
  const over = clamp((lockShare - FLOOR_LOCK) / (1 - FLOOR_LOCK), 0, 1);
  n.floorSqueal = clamp(follow(p.floorSqueal, active && moving ? over * over * share1 : 0, h, 0.08, 0.1), 0, 1);
  n.floorPitch = FLOOR_LOW + (FLOOR_HIGH - FLOOR_LOW) * share1;

  // what has all but faded is gone (60 dB down: the audio glides the rest)
  for (const key of ['hiss', 'squeal', 'scrub', 'pump', 'floorSqueal', 'reverse', 'push', 'relief', 'load']) if (n[key] < 1e-3) n[key] = 0;
  return n;
}

// ------------------------------------------------------------- the sound

const CUTOFF_IDLE = 300; // Hz, the engine's low-pass standing
const CUTOFF_FULL = 1400; // Hz, at full load
const MASTER = 0.22; // master gain at full volume, of the beeper's 0.35; follows volume squared
const DUCK = 0.4; // share taken off while the sensor tone sounds
const LEAD = 0.025; // s, one-shots start this far ahead: an attack already past would click
const SEED = 0x2f6e2b1;

// Levels of each voice at 1, before the master gain.
const LEVEL = {
  engine: 0.6,
  intake: 0.07,
  whine: 0.03,
  hiss: 0.42,
  squeal: 0.04,
  pump: 0.07,
  scrub: 0.45,
  floor: 0.05,
  thump: 0.3,
  click: 0.05,
  bump: 0.5,
  bumpNoise: 0.9,
};

// Glide time constants, s.
const GLIDE = { level: 0.025, pitch: 0.03, cutoff: 0.04, master: 0.03 };
// The levels hold until an update says otherwise. Should the updates stop with
// the page still shown (a page embedded in another gets no animation frames
// while scrolled out of view), the car goes quiet after this long, as the
// beeper's tone does, and comes back with the next update.
const STALL = 250; // ms
// Switched off, or at volume 0, the graph goes once the master has had this
// long to glide to silence (sooner would click), so nothing runs for a voice
// nobody hears; it is built again when turned back on.
const OFF_AFTER = 0.2; // s

function attempt(fn) {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

function now() {
  const g = typeof globalThis === 'object' ? globalThis : {};
  return g.performance && typeof g.performance.now === 'function' ? g.performance.now() : Date.now();
}

function defaultSupported() {
  const g = typeof globalThis === 'object' ? globalThis : {};
  return typeof (g.AudioContext || g.webkitAudioContext) === 'function';
}

// The same generator as draw(), as a function that keeps its own seed: the
// noise buffers take a few hundred thousand numbers.
function generator(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Noise buffers, seeded so every run sounds the same.
function whiteNoise(ctx, seconds, seed) {
  const rate = ctx.sampleRate || 44100;
  const buf = ctx.createBuffer(1, Math.round(rate * seconds), rate);
  const d = buf.getChannelData(0);
  const random = generator(seed);
  for (let i = 0; i < d.length; i++) d[i] = 2 * random() - 1;
  return buf;
}

// Tyre scrub: noise in irregular grains, rubber gripping and slipping on
// concrete, a few dozen times a second. The grains wrap round the end of the
// buffer, so it loops without a seam.
function grainNoise(ctx, seconds, seed) {
  const rate = ctx.sampleRate || 44100;
  const len = Math.round(rate * seconds);
  const buf = ctx.createBuffer(1, len, rate);
  const d = buf.getChannelData(0);
  const env = new Float32Array(len);
  const random = generator(seed);
  let at = 0;
  while (at < len) {
    const amp = 0.35 + 0.65 * random();
    const decay = (0.004 + 0.012 * random()) * rate;
    const attack = 0.0015 * rate;
    const span = Math.round(attack + 6 * decay);
    for (let j = 0; j < span; j++) {
      const e = j < attack ? j / attack : Math.exp(-(j - attack) / decay);
      env[(at + j) % len] += amp * e;
    }
    at += Math.round((0.008 + 0.03 * random()) * rate);
  }
  let peak = 0;
  for (let i = 0; i < len; i++) {
    d[i] = (2 * random() - 1) * (0.2 + env[i]);
    peak = Math.max(peak, Math.abs(d[i]));
  }
  for (let i = 0; i < len; i++) d[i] /= peak || 1;
  return buf;
}

// createCarSounds({ getContext }) -> { setEnabled, setVolume, update, event,
// suspend, resume, state }.
//
// getContext() returns the page's AudioContext (the beeper's, beeper.context)
// or null; the graph is built on it once it exists and rebuilt should it
// change, while the car sounds are on (and let go a moment after they are
// turned off). Without one every call is a no-op for the sound, but the model
// runs and state reports what would sound.
//
// update(input, now) once per frame, after the sim has stepped; now is the
// frame's time in ms (performance.now() if left out). input:
//   v           signed speed, m/s (sim state.v)
//   throttle    the pedal input the last step used, -1..1
//   steer       road-wheel angle, rad (sim state.steer)
//   steerTarget the angle the driver asks for, rad
//   maxSteer    the car's lock, rad
//   maxSpeed    m/s, the sim's top speed
//   steerRate   rad/s at the road wheel
//   brakeDecel  m/s^2, the sim's brake deceleration
//   accel       optional, m/s^2, the sim's acceleration
//   active      false while the sim is not stepping: idle only
//   done        true once the run is over: the engine idles down, fades out
//   duck        0..1, 1 while the sensor tone sounds: the car steps back
//   pace        optional, sim seconds per real second (watch pace, time scale)
//   jumped      true when the car was put somewhere this frame, false when
//               not; left out, a jump in speed is taken for one
//   bump, bumpSpeed  optional, as event('bump', bumpSpeed)
// event('bump', speed): the sim reported a bump at speed m/s (ev.bumpSpeed);
// it sounds with the next update.
// state: { supported, running, enabled, volume, duck, master, rpm, load,
// engine, hiss, squeal, pump, pumpPitch, scrub, floorSqueal, reverse (the
// model's levels, 0..1), thumps, bumps (one-shots fired while enabled),
// voices (one-shots sounding), nodes (in the graph now) }.
export function createCarSounds({ getContext } = {}) {
  const get = typeof getContext === 'function' ? getContext : () => null;

  let model = carSoundInit(SEED);
  let ctx = null;
  let failed = null; // a context the graph could not be built on
  let g = null; // the graph's nodes
  let noise = null; // the noise buffers, kept for a rebuild: { rate, white, grain }
  let offAt = null; // the context's time when the car went quiet by its switch or the volume
  let voices = []; // one-shots sounding: { nodes, end }
  let applied = {}; // the latest value sent to each parameter
  let wasLive = false;
  let lastNow = null;
  let pending = null; // a bump reported since the last update

  let enabled = true;
  let volume = 0.6;
  let hidden = false;
  let stalled = false; // no update for a while: quiet until the next
  let watchdog = 0;
  let duck = 0;
  let thumps = 0;
  let bumps = 0;

  const masterLevel = () => (enabled && !hidden && !stalled ? MASTER * volume * volume * (1 - DUCK * duck) : 0);
  const audible = () => enabled && !hidden && volume > 0;
  const runs = () => !!ctx && (ctx.state === 'running' || ctx.state === undefined);
  const live = () => runs() && !hidden;

  function teardown() {
    const nodes = g ? g.all : [];
    for (const v of voices) nodes.push(...v.nodes);
    for (const node of nodes) {
      if (typeof node.stop === 'function') attempt(() => node.stop());
      attempt(() => node.disconnect());
      if ('onended' in node) node.onended = null;
    }
    g = null;
    ctx = null;
    voices = [];
    applied = {};
    wasLive = false;
    offAt = null;
  }

  function build(c, all) {
    const add = (node) => {
      all.push(node);
      return node;
    };
    const gain = (value) => {
      const n = add(c.createGain());
      n.gain.value = value;
      return n;
    };
    const filter = (type, freq, q) => {
      const n = add(c.createBiquadFilter());
      n.type = type;
      n.frequency.value = freq;
      n.Q.value = q;
      return n;
    };
    const osc = (type, freq) => {
      const n = add(c.createOscillator());
      n.type = type;
      n.frequency.value = freq;
      return n;
    };
    const loop = (buffer) => {
      const n = add(c.createBufferSource());
      n.buffer = buffer;
      n.loop = true;
      return n;
    };
    const t = c.currentTime;
    const graph = { all };
    // master, with a gentle high-pass that keeps sub-audio rumble out of
    // small speakers
    graph.master = gain(0);
    graph.master.connect(c.destination);
    graph.bus = filter('highpass', 40, 0.7);
    graph.bus.connect(graph.master);
    const rate = c.sampleRate || 44100;
    if (!noise || noise.rate !== rate) noise = { rate, white: whiteNoise(c, 2.3, SEED ^ 0x51ed), grain: grainNoise(c, 3.1, SEED ^ 0x7a11) };
    graph.noise = noise.white;
    graph.grain = noise.grain;

    // Engine: the firing frequency and its double, slightly detuned, and a
    // sine an octave below, through two low-passes whose cutoff rises with the
    // load. The firing pulses vary from cycle to cycle: a slow random wobble
    // and the half-order sine shake the level a little.
    const f = IDLE_RPM / 30;
    graph.firing = osc('sawtooth', f);
    graph.firing.detune.value = -6;
    graph.double = osc('sawtooth', 2 * f);
    graph.double.detune.value = 7;
    graph.sub = osc('sine', f / 2);
    const firingGain = gain(0.45);
    const doubleGain = gain(0.35);
    const subGain = gain(0.1);
    graph.cutoff1 = filter('lowpass', CUTOFF_IDLE, 1.1);
    graph.cutoff2 = filter('lowpass', CUTOFF_IDLE * 1.5, 0.6);
    graph.shake = gain(1);
    graph.engine = gain(0);
    graph.firing.connect(firingGain);
    graph.double.connect(doubleGain);
    firingGain.connect(graph.cutoff1);
    doubleGain.connect(graph.cutoff1);
    // less of the lowest octaves: on headphones they rumble, on small
    // speakers they are lost, and either way they take the headroom
    const shelf = add(c.createBiquadFilter());
    shelf.type = 'lowshelf';
    shelf.frequency.value = 100;
    shelf.gain.value = -9;
    // The filtered sawtooth is a train of sharp pulses, peaky for its
    // loudness: two all-passes smear each pulse a little in time (the
    // spectrum stays), so the engine sits lower under the beeps' peaks.
    const smear1 = filter('allpass', 220, 0.6);
    const smear2 = filter('allpass', 700, 0.6);
    graph.cutoff1.connect(graph.cutoff2);
    graph.cutoff2.connect(shelf);
    shelf.connect(smear1);
    smear1.connect(smear2);
    smear2.connect(graph.shake);
    graph.sub.connect(subGain);
    subGain.connect(graph.shake);
    graph.shake.connect(graph.engine);
    graph.engine.connect(graph.bus);
    const halfOrder = gain(0.1);
    graph.sub.connect(halfOrder);
    halfOrder.connect(graph.shake.gain);
    graph.noiseSrc = loop(graph.noise);
    const wobble = filter('lowpass', 18, 0.7);
    const wobbleDepth = gain(3);
    graph.noiseSrc.connect(wobble);
    wobble.connect(wobbleDepth);
    wobbleDepth.connect(graph.shake.gain);
    // intake roar under load
    graph.intakeBand = filter('bandpass', 400, 0.9);
    const intakeLow = filter('lowpass', 1500, 0.6);
    graph.intake = gain(0);
    graph.noiseSrc.connect(graph.intakeBand);
    graph.intakeBand.connect(intakeLow);
    intakeLow.connect(graph.intake);
    graph.intake.connect(graph.bus);

    // reverse gear whine
    graph.whineOsc = osc('sine', WHINE_LOW);
    graph.whine = gain(0);
    graph.whineOsc.connect(graph.whine);
    graph.whine.connect(graph.bus);

    // brake friction hiss
    const hissLow = filter('lowpass', 1100, 0.5);
    const hissHigh = filter('highpass', 220, 0.5);
    graph.hiss = gain(0);
    graph.noiseSrc.connect(hissLow);
    hissLow.connect(hissHigh);
    hissHigh.connect(graph.hiss);
    graph.hiss.connect(graph.bus);

    // brake squeal: a thin tone with a little vibrato
    graph.squealOsc = osc('sine', model.squealPitch);
    const squealLfo = osc('sine', 6.3);
    const squealDepth = gain(14);
    squealLfo.connect(squealDepth);
    squealDepth.connect(graph.squealOsc.frequency);
    graph.squeal = gain(0);
    graph.squealOsc.connect(graph.squeal);
    graph.squeal.connect(graph.bus);

    // power steering pump: a hum and its second harmonic
    graph.pumpOsc = osc('sine', PUMP_LOW);
    graph.pumpOsc2 = osc('sine', 2 * PUMP_LOW);
    const pump2 = gain(0.35);
    graph.pump = gain(0);
    graph.pumpOsc.connect(graph.pump);
    graph.pumpOsc2.connect(pump2);
    pump2.connect(graph.pump);
    graph.pump.connect(graph.bus);

    // tyre scrub
    graph.grainSrc = loop(graph.grain);
    const scrubBand = filter('bandpass', 1250, 0.8);
    const scrubHigh = filter('highpass', 600, 0.5);
    const scrubLow = filter('lowpass', 2600, 0.5);
    graph.scrub = gain(0);
    graph.grainSrc.connect(scrubBand);
    scrubBand.connect(scrubHigh);
    scrubHigh.connect(scrubLow);
    scrubLow.connect(graph.scrub);
    graph.scrub.connect(graph.bus);

    // the painted floor's squeak at full lock: a wavering tone that comes
    // and goes
    graph.floorOsc = osc('triangle', FLOOR_LOW);
    const floorLfo = osc('sine', 4.4);
    const floorDepth = gain(20);
    floorLfo.connect(floorDepth);
    floorDepth.connect(graph.floorOsc.frequency);
    const floorTone = filter('lowpass', 1800, 0.7);
    const floorWave = gain(0.55);
    const floorAmLfo = osc('sine', 1.3);
    const floorAmDepth = gain(0.45);
    floorAmLfo.connect(floorAmDepth);
    floorAmDepth.connect(floorWave.gain);
    graph.floor = gain(0);
    graph.floorOsc.connect(floorTone);
    floorTone.connect(floorWave);
    floorWave.connect(graph.floor);
    graph.floor.connect(graph.bus);

    for (const s of [graph.firing, graph.double, graph.sub, graph.whineOsc, squealLfo, graph.squealOsc, graph.pumpOsc, graph.pumpOsc2, graph.floorOsc, floorLfo, floorAmLfo]) s.start(t);
    graph.noiseSrc.start(t);
    graph.grainSrc.start(t, 1.7);
    return graph;
  }

  // The page's context, followed: built on a new one, dropped with a closed
  // one; and let go a moment after the car sounds are turned off.
  function sync() {
    let c = null;
    try {
      c = get() || null;
    } catch {
      c = null;
    }
    if (c && c.state === 'closed') c = null;
    const wanted = enabled && volume > 0;
    if (c && c === ctx) {
      if (wanted) {
        offAt = null;
        return;
      }
      // turned off: kept while the master glides to silence (the clock
      // stands still while the context does not run)
      if (!live()) return;
      if (offAt === null) offAt = c.currentTime;
      if (!(c.currentTime - offAt >= OFF_AFTER)) return;
    }
    teardown();
    if (!c || c === failed || !wanted) return;
    const all = [];
    try {
      g = build(c, all);
      ctx = c;
      failed = null;
    } catch {
      // half a graph is no graph: let it go, and do not try this one again
      g = { all };
      teardown();
      failed = c;
    }
  }

  // A parameter glides to value; small changes are let be.
  function glide(key, param, value, tc, t) {
    const last = applied[key];
    if (last !== undefined && (value === last || (value !== 0 && last !== 0 && Math.abs(value - last) <= Math.abs(last) * 0.002))) return;
    param.setTargetAtTime(value, t, tc);
    applied[key] = value;
  }

  function applyMaster() {
    if (!g || !live()) return;
    attempt(() => glide('master', g.master.gain, masterLevel(), GLIDE.master, ctx.currentTime));
  }

  function apply(t) {
    const m = model;
    const f = m.rpm / 30; // firing frequency of a four-cylinder engine
    const L = GLIDE.level;
    glide('master', g.master.gain, masterLevel(), GLIDE.master, t);
    glide('firing', g.firing.frequency, f, GLIDE.pitch, t);
    glide('double', g.double.frequency, 2 * f, GLIDE.pitch, t);
    glide('sub', g.sub.frequency, f / 2, GLIDE.pitch, t);
    const cutoff = CUTOFF_IDLE + (CUTOFF_FULL - CUTOFF_IDLE) * m.load;
    glide('cutoff1', g.cutoff1.frequency, cutoff, GLIDE.cutoff, t);
    glide('cutoff2', g.cutoff2.frequency, cutoff * (1.5 - 0.3 * m.load), GLIDE.cutoff, t);
    glide('engine', g.engine.gain, LEVEL.engine * m.engine, L, t);
    glide('intakeBand', g.intakeBand.frequency, 350 + 900 * m.load, GLIDE.cutoff, t);
    glide('intake', g.intake.gain, LEVEL.intake * Math.pow(m.load, 1.5) * m.on, L, t);
    glide('whineOsc', g.whineOsc.frequency, m.reversePitch, GLIDE.pitch, t);
    glide('whine', g.whine.gain, LEVEL.whine * m.reverse, L, t);
    glide('hiss', g.hiss.gain, LEVEL.hiss * m.hiss, 0.015, t);
    // a new stop's squeal takes its pitch while still silent
    glide('squealOsc', g.squealOsc.frequency, m.squealPitch, 0.005, t);
    glide('squeal', g.squeal.gain, LEVEL.squeal * m.squeal, 0.012, t);
    glide('pumpOsc', g.pumpOsc.frequency, m.pumpPitch, GLIDE.pitch, t);
    glide('pumpOsc2', g.pumpOsc2.frequency, 2 * m.pumpPitch, GLIDE.pitch, t);
    glide('pump', g.pump.gain, LEVEL.pump * m.pump, L, t);
    glide('scrub', g.scrub.gain, LEVEL.scrub * m.scrub, 0.015, t);
    glide('floorOsc', g.floorOsc.frequency, m.floorPitch, GLIDE.pitch, t);
    glide('floor', g.floor.gain, LEVEL.floor * m.floorSqueal, 0.04, t);
  }

  function release(v) {
    const i = voices.indexOf(v);
    if (i >= 0) voices.splice(i, 1);
    for (const node of v.nodes) {
      attempt(() => node.disconnect());
      if ('onended' in node) node.onended = null;
    }
  }

  // Releases one-shots whose end the browser never reported.
  function sweep(t) {
    for (const v of voices.slice()) if (v.end + 0.5 < t) release(v);
  }

  // Up from silence to peak, down by an exponential decay, the last few ms
  // a straight line to silence.
  function envelope(param, at, peak, attack, length) {
    param.value = 0;
    param.setValueAtTime(0, at);
    param.linearRampToValueAtTime(peak, at + attack);
    param.exponentialRampToValueAtTime(peak * 0.002, at + length - 0.004);
    param.linearRampToValueAtTime(0, at + length);
  }

  let noiseOffset = 0;
  function burst(at, length, peak, attack, cutoff) {
    const src = ctx.createBufferSource();
    src.buffer = g.noise;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = cutoff;
    lp.Q.value = 0.7;
    const env = ctx.createGain();
    envelope(env.gain, at, peak, attack, length);
    src.connect(lp);
    lp.connect(env);
    env.connect(g.bus);
    noiseOffset = (noiseOffset + 0.37) % 1.8;
    src.start(at, noiseOffset);
    src.stop(at + length + 0.005);
    return [src, lp, env];
  }

  function thud(at, length, peak, attack, f0, f1) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = f0;
    osc.frequency.setValueAtTime(f0, at);
    osc.frequency.exponentialRampToValueAtTime(f1, at + length * 0.7);
    const env = ctx.createGain();
    envelope(env.gain, at, peak, attack, length);
    osc.connect(env);
    env.connect(g.bus);
    osc.start(at);
    osc.stop(at + length + 0.005);
    return [osc, env];
  }

  function oneShot(parts, end) {
    const nodes = parts.flat();
    const sources = nodes.filter((n) => typeof n.stop === 'function');
    const v = { nodes, end };
    voices.push(v);
    let left = sources.length;
    for (const s of sources) {
      s.onended = () => {
        left--;
        if (left <= 0) release(v);
      };
    }
  }

  // the suspension settling as the car comes to rest
  function playThump(t, s) {
    const at = t + LEAD;
    const length = 0.2;
    oneShot([thud(at, length, LEVEL.thump * s, 0.004, 70, 52), burst(at, 0.03, LEVEL.click * s, 0.001, 2400)], at + length);
  }

  // touching a wall: a dull thud
  function playBump(t, s) {
    const at = t + LEAD;
    const length = 0.3;
    oneShot([thud(at, length, LEVEL.bump * s, 0.003, 85, 45), burst(at, 0.12, LEVEL.bumpNoise * s, 0.002, 900 + 600 * s)], at + length);
  }

  function stall() {
    stalled = true;
    applyMaster();
  }

  function update(input, time) {
    try {
      stalled = false;
      clearTimeout(watchdog);
      const src = input && typeof input === 'object' ? input : {};
      const t = typeof time === 'number' && Number.isFinite(time) ? time : now();
      const dt = lastNow === null ? 0 : (t - lastNow) / 1000;
      lastNow = t;
      duck = unit(src.duck);
      let inp = src;
      if (pending) {
        inp = { ...src, bump: true, bumpSpeed: Math.max(pending.speed, Math.abs(finite(src.bumpSpeed, 0))) };
        pending = null;
      }
      model = carSoundModel(model, inp, dt);
      if (audible()) {
        if (model.thump > 0) thumps++;
        if (model.bump > 0) bumps++;
      }
      sync();
      if (!ctx) return;
      watchdog = setTimeout(stall, STALL);
      const at = ctx.currentTime;
      if (!Number.isFinite(at)) return;
      sweep(at);
      if (!live()) {
        wasLive = false;
        return;
      }
      if (!wasLive) {
        // running again (or for the first time): every level from where it is
        applied = {};
        wasLive = true;
      }
      apply(at);
      if (audible()) {
        if (model.thump > 0) attempt(() => playThump(at, model.thump));
        if (model.bump > 0) attempt(() => playBump(at, model.bump));
      }
    } catch {
      // sound is a nicety: a failing audio stack must not stop the page
    }
  }

  function event(name, strength) {
    try {
      if (name !== 'bump') return;
      const speed = Math.abs(finite(Number(strength), 0));
      pending = { speed: Math.max(pending ? pending.speed : 0, Math.min(speed, 100)) };
    } catch {
      // as above
    }
  }

  function setEnabled(on) {
    enabled = !!on;
    attempt(() => {
      sync();
      applyMaster();
    });
  }

  function setVolume(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return;
    volume = Math.max(0, Math.min(1, n));
    attempt(() => {
      sync();
      applyMaster();
    });
  }

  // The page is hidden: fade out; the beeper rests the shared context (the
  // page gives the fade a moment to play first).
  function suspend() {
    hidden = true;
    pending = null;
    clearTimeout(watchdog);
    attempt(() => g && ctx && glide('master', g.master.gain, 0, GLIDE.master, ctx.currentTime));
  }

  function resume() {
    hidden = false;
    lastNow = null;
    // A context still at rest starts again silent: the fade on hiding may not
    // have played before it stopped, and would go on from where it was.
    attempt(() => {
      if (!g || runs()) return;
      g.master.gain.cancelScheduledValues(0);
      g.master.gain.setValueAtTime(0, ctx.currentTime);
      applied.master = 0;
    });
    // the levels come back with the next update, once the context runs
    wasLive = false;
  }

  return {
    setEnabled,
    setVolume,
    update,
    event,
    suspend,
    resume,
    get state() {
      const m = model;
      let nodes = 0;
      if (g) nodes += g.all.length;
      for (const v of voices) nodes += v.nodes.length;
      return {
        supported: !!ctx || defaultSupported(),
        running: live(),
        enabled,
        volume,
        duck,
        master: masterLevel(),
        rpm: m.rpm,
        load: m.load,
        engine: m.engine,
        hiss: m.hiss,
        squeal: m.squeal,
        pump: m.pump,
        pumpPitch: m.pumpPitch,
        scrub: m.scrub,
        floorSqueal: m.floorSqueal,
        reverse: m.reverse,
        thumps,
        bumps,
        voices: voices.length,
        nodes,
      };
    },
  };
}

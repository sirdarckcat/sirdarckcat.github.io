// Parking sensor sound through Web Audio: short beeps that come faster as the
// nearest surface closes in, and a steady tone in the last 30 cm. The front
// sensors sound while driving forward, the rear ones while reversing.
//
// Beeps are scheduled a little ahead on the audio clock (a look-ahead
// scheduler), so their rhythm stays even however unevenly the page's frames
// arrive: update() only has to run once per frame. Every change of level is a
// short ramp, never a step, so nothing clicks.
import { activeGroup, beepPattern, sensorLayout } from './sensors.js';

// Beeps are scheduled this far ahead of the audio clock: longer than the
// slowest frame (100 ms) plus LEAD, so frames that slow keep the rhythm exact.
const LOOKAHEAD = 0.14;
// The soonest a new note may start: the clock the page sees lags the one
// that renders, and a note whose attack is already past would click.
const LEAD = 0.03;
const BEEP = 0.07; // s, one beep
const ATTACK = 0.005;
const RELEASE = 0.01;
const RAMP_DELAY = 0.01; // the tone's ramps start this far ahead, for the same reason as LEAD
const RAMP = 0.012; // s, tone on and off
const PITCH = { front: 1250, rear: 950 }; // Hz: front and rear tell themselves apart
const WAVE = 'triangle'; // softer than a square, brighter than a sine
const TONE_LEVEL = 0.8; // a steady tone sounds louder than beeps at the same level
const PAN_SCALE = 0.8; // never quite in one ear
const MASTER = 0.35; // master gain at full volume; it follows volume squared, closer to how loudness is heard
const SMOOTH = 0.015; // s, time constant of master gain and pan changes
// The tone holds until an update says otherwise. Should the updates stop with
// the page still shown (a page embedded in another gets no animation frames
// while scrolled out of view or hidden), it goes quiet after this long by
// itself, as the beeps, scheduled only a little ahead, do.
const TONE_WATCHDOG = 250; // ms

// Range and stereo place of each sensor, for readings that do not carry them.
const KNOWN = Object.fromEntries(sensorLayout({}).map((s) => [s.id, s]));
const FALLBACK = { front: { range: 1.0, pan: 0 }, rear: { range: 1.5, pan: 0 } };

function defaultContextClass() {
  const g = typeof globalThis === 'object' ? globalThis : {};
  return g.AudioContext || g.webkitAudioContext || null;
}

function attempt(fn) {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

// A promise from the audio API that may reject (blocked by autoplay rules,
// context closed): nobody needs to hear about it.
function quietly(p) {
  if (p && typeof p.catch === 'function') p.catch(() => {});
}

// The sensor of the group whose pattern is most urgent (the shortest
// interval; the nearest of equals). With every sensor's pattern scaled to its
// own range, the nearest is not always the most urgent: a corner sensor at
// the end of its short range beeps slowly while a centre one may already beep
// fast. Sensors that call for the same pattern at the same distance (the
// whole bumper against a wall square behind) sound from the middle of them,
// not from whichever comes first.
const TIE_DIST = 0.01; // m
function pickSensor(reading, group) {
  let best = null;
  const seen = [];
  const consider = (id, dist, range, pan) => {
    const p = beepPattern(dist, range);
    if (p.mode === 'off') return;
    seen.push({ dist, pan, interval: p.interval });
    if (!best || p.interval < best.pattern.interval || (p.interval === best.pattern.interval && dist < best.dist)) {
      best = { id, dist, pan, pattern: p };
    }
  };
  const fallback = (id) => KNOWN[id] || FALLBACK[group];
  if (Array.isArray(reading.sensors)) {
    for (const s of reading.sensors) {
      if (!s || s.group !== group) continue;
      const known = fallback(s.id);
      consider(s.id, s.dist, Number.isFinite(s.range) ? s.range : known.range, Number.isFinite(s.pan) ? s.pan : known.pan);
    }
  } else if (reading[group] && reading[group].id != null) {
    // only the nearest of each group is known
    const near = reading[group];
    const known = fallback(near.id);
    consider(near.id, near.dist, known.range, known.pan);
  }
  if (best) {
    const ties = seen.filter((s) => s.interval === best.pattern.interval && s.dist - best.dist <= TIE_DIST);
    best.pan = ties.reduce((sum, s) => sum + (Number(s.pan) || 0), 0) / ties.length;
  }
  return best;
}

// The beeper. AudioContextClass defaults to the browser's; when there is none
// every call is a no-op and state.supported is false. Nothing is created
// before unlock(), which must run in a user gesture (autoplay rules).
export function createBeeper({ AudioContextClass } = {}) {
  const Ctx = AudioContextClass === undefined ? defaultContextClass() : AudioContextClass;
  const supported = typeof Ctx === 'function';

  let ctx = null;
  let master = null;
  let bus = null; // where notes go: the stereo panner, or the master gain without one
  let panner = null;
  let toneOsc = null;
  let toneGain = null;
  let voices = []; // beeps scheduled or sounding: { osc, env, at }

  let enabled = true;
  let volume = 0.6;
  let hidden = false;
  let mode = 'off';
  let interval = Infinity;
  let group = null;
  let pan = 0;
  let sensor = null;
  let dist = Infinity;
  let beeps = 0;
  let toneOn = false;
  let tonePitch = 0;
  let beepPitch = 0;
  let appliedPan = 0;
  let lastAt = -Infinity; // onset of the latest beep scheduled
  let toneLevel = 0; // where the tone's latest ramp ends
  let toneBefore = 0; // and where it starts
  let toneRampStart = 0;
  let toneRampEnd = 0;
  let watchdog = 0;

  const masterLevel = () => (enabled ? MASTER * volume * volume : 0);
  const live = () => !!ctx && !hidden && (ctx.state === 'running' || ctx.state === undefined);

  function drop() {
    ctx = null;
    master = null;
    bus = null;
    panner = null;
    toneOsc = null;
    toneGain = null;
    voices = [];
    toneOn = false;
    tonePitch = 0;
    beepPitch = 0;
    lastAt = -Infinity;
    toneLevel = 0;
    toneBefore = 0;
    toneRampStart = 0;
    toneRampEnd = 0;
  }

  function build() {
    const c = new Ctx();
    ctx = c;
    try {
      master = c.createGain();
      master.gain.value = masterLevel();
      master.connect(c.destination);
      bus = master;
      if (typeof c.createStereoPanner === 'function') {
        // without one the sound simply stays in the middle
        attempt(() => {
          const p = c.createStereoPanner();
          p.pan.value = 0;
          p.connect(master);
          panner = p;
          bus = p;
        });
      }
      appliedPan = 0;
      // The steady tone is one oscillator that runs all along at zero gain.
      // Starting it inside the gesture also unlocks audio where a sound must
      // start there (iOS).
      toneGain = c.createGain();
      toneGain.gain.value = 0;
      toneGain.connect(bus);
      toneOsc = c.createOscillator();
      toneOsc.type = WAVE;
      toneOsc.frequency.value = PITCH.rear;
      tonePitch = PITCH.rear;
      toneOsc.connect(toneGain);
      toneOsc.start();
    } catch {
      quietly(attempt(() => c.close()));
      drop();
    }
  }

  // The tone's level changes only by ramps appended after the one before, so
  // the level each starts from is known and no running ramp is ever cut off
  // (cancelling a ramp under way makes the level jump back: a click).
  function toneTo(value, t) {
    const g = toneGain.gain;
    if (value === toneLevel) return;
    let start;
    if (toneRampStart > t + 0.005) {
      // the latest ramp has not begun: take it back, keeping the level it started from
      g.cancelScheduledValues(toneRampStart + RAMP / 2);
      toneLevel = toneBefore;
      if (value === toneLevel) return;
      start = toneRampStart;
    } else {
      start = Math.max(t + RAMP_DELAY, toneRampEnd);
      g.setValueAtTime(toneLevel, start);
    }
    g.linearRampToValueAtTime(value, start + RAMP);
    toneBefore = toneLevel;
    toneLevel = value;
    toneRampStart = start;
    toneRampEnd = start + RAMP;
  }

  function release(v) {
    const i = voices.indexOf(v);
    if (i >= 0) voices.splice(i, 1);
    attempt(() => v.osc.disconnect());
    attempt(() => v.env.disconnect());
    v.osc.onended = null;
  }

  function scheduleBeep(at, pitch) {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = WAVE;
    osc.frequency.value = pitch;
    const g = env.gain;
    g.value = 0;
    g.setValueAtTime(0, at);
    g.linearRampToValueAtTime(1, at + ATTACK);
    g.setValueAtTime(1, at + BEEP - RELEASE);
    g.linearRampToValueAtTime(0, at + BEEP);
    osc.connect(env);
    env.connect(bus);
    const v = { osc, env, at };
    voices.push(v);
    osc.onended = () => release(v);
    osc.start(at);
    osc.stop(at + BEEP + 0.005);
    beeps++;
    lastAt = at;
  }

  // Calls off the beeps that have not started yet; the ones sounding finish.
  function cancelPending(t) {
    let kept = -Infinity;
    for (const v of voices.slice()) {
      if (v.at > t) {
        // stopping where it starts: it never sounds, and still ends
        attempt(() => v.osc.stop(v.at));
        release(v);
        beeps--;
      } else if (v.at > kept) kept = v.at;
    }
    if (lastAt > t) lastAt = kept > -Infinity ? kept : t;
  }

  // Releases voices whose end the browser never reported.
  function sweep(t) {
    for (const v of voices.slice()) if (v.at + BEEP + 0.5 < t) release(v);
  }

  function toneDown(t) {
    if (!toneOn) return;
    toneTo(0, t);
    toneOn = false;
  }

  function silence() {
    mode = 'off';
    interval = Infinity;
    if (!ctx) return;
    attempt(() => {
      const t = ctx.currentTime;
      cancelPending(t);
      toneDown(t);
    });
  }

  function applyMaster() {
    if (!master) return;
    attempt(() => master.gain.setTargetAtTime(masterLevel(), ctx.currentTime, SMOOTH));
  }

  function unlock() {
    if (!supported) return;
    try {
      if (ctx && ctx.state === 'closed') drop();
      if (!ctx) build();
      if (ctx && !hidden && ctx.state !== 'running' && typeof ctx.resume === 'function') quietly(ctx.resume());
    } catch {
      // a context that cannot be made now may be made at the next gesture
      drop();
    }
  }

  // turn: what the pan is multiplied by, for a listener who is not facing the
  // way the car does (the cosine of a headset's yaw in the car: looking back,
  // the car's left is on the right). 1 when left out.
  function update(reading, gear, turn = 1) {
    try {
      group = activeGroup(gear);
      const best = group && reading && typeof reading === 'object' ? pickSensor(reading, group) : null;
      const want = enabled && volume > 0 && best ? best.pattern.mode : 'off';
      mode = want;
      interval = want === 'off' ? Infinity : best.pattern.interval;
      sensor = want === 'off' ? null : best.id;
      dist = want === 'off' ? Infinity : best.dist;
      if (want !== 'off') pan = Math.max(-1, Math.min(1, Number(best.pan) || 0)) * PAN_SCALE * (Number.isFinite(turn) ? Math.max(-1, Math.min(1, turn)) : 1);

      if (!ctx) return;
      if (ctx.state === 'closed') {
        // closed under us (the browser may do that): wait for the next gesture
        drop();
        return;
      }
      const t = ctx.currentTime;
      if (!Number.isFinite(t)) return;
      sweep(t);
      const playing = live();
      const pitch = PITCH[group] || PITCH.rear;

      if (playing && want !== 'off' && panner && Math.abs(pan - appliedPan) > 1e-3) {
        // glide while anything sounds; while all is quiet a jump cannot
        // click, and the next note starts in the right place
        const quiet = voices.length === 0 && toneLevel === 0 && t >= toneRampEnd;
        if (quiet) panner.pan.setValueAtTime(pan, t);
        else panner.pan.setTargetAtTime(pan, t, SMOOTH);
        appliedPan = pan;
      }

      if (want === 'tone' && playing) {
        cancelPending(t);
        if (pitch !== tonePitch) {
          // an oscillator keeps its phase through a change of frequency: no click
          toneOsc.frequency.setValueAtTime(pitch, t);
          tonePitch = pitch;
        }
        if (!toneOn) {
          toneTo(TONE_LEVEL, t);
          toneOn = true;
        }
        clearTimeout(watchdog);
        watchdog = setTimeout(() => attempt(() => ctx && toneDown(ctx.currentTime)), TONE_WATCHDOG);
        return;
      }
      if (toneOn) {
        toneDown(t);
        // the beeps that follow keep their rhythm from where the tone ended
        lastAt = Math.max(lastAt, toneRampStart);
      }
      if (want !== 'beep' || !playing) {
        cancelPending(t);
        return;
      }
      if (pitch !== beepPitch) {
        // the other end of the car: its beeps start afresh
        cancelPending(t);
        beepPitch = pitch;
      }
      const step = Math.max(interval, BEEP + 0.03);
      // The next beep follows the latest by the interval as it is now, so a
      // shorter one takes effect at once; a beep that would start too soon
      // (a stall, a fresh start) starts as soon as it safely can.
      let next = lastAt + step;
      if (next < t + LEAD) next = t + LEAD;
      while (next < t + LOOKAHEAD) {
        scheduleBeep(next, pitch);
        next += step;
      }
    } catch {
      // sound is a nicety: a failing audio stack must not stop the page
    }
  }

  function setEnabled(on) {
    enabled = !!on;
    applyMaster();
    if (!enabled) silence();
  }

  function setVolume(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return;
    volume = Math.max(0, Math.min(1, n));
    applyMaster();
    if (volume === 0) silence();
  }

  // The page is hidden: let the audio hardware rest.
  function suspend() {
    hidden = true;
    if (!ctx) return;
    attempt(() => {
      const t = ctx.currentTime;
      cancelPending(t);
      toneDown(t);
      if (ctx.state !== 'closed' && typeof ctx.suspend === 'function') quietly(ctx.suspend());
    });
  }

  function resume() {
    hidden = false;
    if (!ctx) return;
    attempt(() => {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') quietly(ctx.resume());
    });
  }

  return {
    unlock,
    setEnabled,
    setVolume,
    update,
    suspend,
    resume,
    // The context the beeps play on, or null before the first unlock and once
    // it has closed. The car sounds share it: one context for the page, so
    // one gesture starts all sound.
    get context() {
      return ctx && ctx.state !== 'closed' ? ctx : null;
    },
    get state() {
      const open = !!ctx && ctx.state !== 'closed';
      return {
        supported,
        unlocked: open,
        running: open && live(),
        enabled,
        volume,
        mode,
        interval,
        group,
        pan,
        sensor,
        dist,
        beeps,
        toneOn,
        voices: voices.length,
      };
    },
  };
}

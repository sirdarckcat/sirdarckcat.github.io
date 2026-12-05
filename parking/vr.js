// VR mode: the headset's session, from the press on Enter VR to the way out.
// This module asks for the session, hands the renderer one plain object a
// frame (the eyes, the seat, the hands) and turns what the controllers do
// into the page's own actions. It draws nothing and makes no GL calls: the
// renderer (fpv.js) does that. What the head and the controllers mean is
// worked out in vr-input.js; this module only reads them.
//
// Two loops take turns. The window's own loop (app.js) runs unless the state
// here is 'on'; then the session's loop below runs instead, once per frame of
// the headset. The state changes in two places only: commit(), at the end of
// a successful start, and finish(), on the session's 'end' event.
import * as F from './fpv-math.js';
import * as I from './vr-input.js';

const RESTORE_MS = 2000; // how long a context lost while starting is waited for
const CLOSE_MS = 1000; // how long a failed start waits for its session to end
const LEFT = 'Left VR. The run is as you left it.';
// what went wrong while starting, by the step it happened in
const WHY = {
  session: 'the headset did not open a session',
  compatible: 'the graphics could not be made ready for the headset',
  restore: 'the graphics context did not come back',
  layer: 'the headset’s picture could not be set up',
  space: 'the headset gave no tracking space',
  start: 'the driver’s view could not start',
};

const message = (e) => {
  if (!e || !e.message) return String(e);
  return e.name && e.name !== 'Error' ? `${e.name}: ${e.message}` : String(e.message);
};
const listen = (target, type, fn) => {
  if (target && typeof target.addEventListener === 'function') target.addEventListener(type, fn);
};

// createVr({ xr, Layer, renderer, getCar, getSeat, tick, fill, actions, onChange, getDrive, onSupport })
//   xr        the XRSystem; navigator.xr when left out (looked up late, see allowed())
//   Layer     the XRWebGLLayer class; the browser's own when left out
//   renderer  createFpv()'s result: supported, gl, canvas, lost, xrBegin(), xrDraw(f), xrEnd()
//   getCar(), getSeat()   the car (as sim.js normalises it) and 'left' or 'right'
//   tick(now) one frame of the simulation, sound and instruments, without drawing
//   fill(f)   writes f.model, f.fade and f.hud for the frame about to be drawn
//   actions   { takeControl(driving), undo(), restart(), solveOrWatch(), stop(), centre(), toggleSound() }
//   onChange() something the page shows has changed: state, visibility or notice
//   onSupport(ok)  the XRSystem was asked again (its headsets changed: one
//             plugged in or switched on after the page loaded, or taken
//             away; or a second try at the first press): whether a headset
//             can show an immersive session now
//   onNote()  support (why the button is there or not) has changed; never
//             called while createVr runs
//   supportWait  ms to wait for the headset's answer before support says it
//             has not answered (5000; 0 never)
//   getDrive() what the controls need to know of the run, read once a frame:
//             { busy, rest, steer, grab, wheel, reading, gear } as createInput's update() takes them
//
// Returns { supported, state, visibility, notice, input, toggle(),
//           release(only), seat(), buzz(kind, share), info() }; each is
//           described where it is defined below.
export function createVr({ xr, Layer, renderer, getCar, getSeat, tick, fill, actions, onChange, getDrive, onSupport, onNote, supportWait = 5000 } = {}) {
  let state = 'off'; // 'off', 'entering' or 'on'
  let session = null; // the session while 'on'
  let layer = null;
  let ref = null; // its 'local' reference space
  let visibility = null; // the session's: 'visible', 'visible-blurred' or 'hidden'
  let wasHidden = false; // it has been 'hidden' since it was last 'visible': the headset was off
  let notice = ''; // for the status line, after the latest change
  let stopNote = ''; // why a running session is being ended
  let lastError = '';
  let fails = 0; // frames in a row that threw
  let seatKey = false; // the keyboard asked for the seat
  let anchors = 0;
  let frames = 0;
  let drawn = 0;
  let stencil = null;
  let sent = 0;
  const pace = { t0: 0, n: 0, max: 0, last: 0, fps: 0, slowest: 0 };

  const seat = I.createSeat();
  const machine = I.createInput();
  // What the page reads of the controllers: the result of vr-input's
  // createInput, the same object for good, all zero unless a session is on.
  // Two things of the seat ride along: the head's yaw in the car (rad,
  // positive to the left) and when the seat was last anchored (ms, 0 never).
  const input = machine.out;
  input.yaw = 0;
  input.anchoredAt = 0;

  // The one object the renderer is handed every frame. This module fills
  // framebuffer, views, refToCar and hands; model, fade and hud are fill()'s,
  // with hud.card, hud.legend, hud.hold and hud.holdFor put there first as
  // vr-input has them.
  const hand = (handedness) => ({ handedness, gripToRef: null, nearRim: false, grabbing: false, theta: 0 });
  const f = {
    framebuffer: null,
    views: [],
    refToCar: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    hands: [hand('left'), hand('right')],
    model: { state: null, pose: null, steer: 0, gear: 0, reading: null, done: false, now: 0 },
    fade: 0,
    hud: {
      status: '', lamp: 'idle', gear: 0, auto: false, turnedDeg: 0, out: false, clearText: '', clearZone: 0, moves: 0, bumps: 0, timeText: '',
      progress: null, hold: 0, holdFor: '', result: null, card: null, legend: null, map: false, debug: null,
    },
  };
  const pool = []; // the views, kept between frames
  const grips = [new Float32Array(16), new Float32Array(16)];
  const pads = { left: I.newPad(), right: I.newPad() };
  const picked = { left: null, right: null }; // this frame's controllers
  const known = { left: null, right: null }; // and the frame before's
  const io = {
    now: 0, visible: true, left: null, right: null, headUsable: false, seatKey: false,
    busy: false, rest: true, steer: 0, maxSteer: 0, grab: false, wheel: null, reading: null, gear: 0,
  };
  const todo = [];
  const queue = []; // pulses the page asked for
  const cards = { seat: I.cardText('seat'), controllers: I.cardText('controllers') };
  const legends = { grab: I.legend(true), plain: I.legend(false) };

  const clock = () => performance.now();
  // navigator.xr is looked up only when it is needed, never while loading
  const system = () => (xr !== undefined ? xr : globalThis.navigator ? globalThis.navigator.xr : undefined);

  // An error out of the page's own callback must not leave this module half
  // way through a change of state. It is not hidden either: it is reported
  // as any uncaught error is.
  function changed() {
    if (typeof onChange !== 'function') return;
    try {
      onChange();
    } catch (e) {
      lastError = message(e);
      if (typeof globalThis.reportError === 'function') globalThis.reportError(e);
      else console.error(e);
    }
  }

  // Why the button is there or not, for ?vrdebug and the check page: the step
  // that decided, in words, and the headset's answers so far (when, asked
  // why, yes or no), kept so that "no at first, yes later" is not lost.
  // step: 'asking' (no answer yet), 'silent' (no answer after supportWait),
  // 'ok', 'webgl', 'frame', 'webxr', 'layer', 'headset' (it said no) or 'error'.
  const support = { step: 'asking', detail: 'waiting for the headset to answer', history: [], errorName: '' };
  const born = clock();
  // the page hears of a new step a moment later, never while createVr runs
  const told = () =>
    Promise.resolve().then(() => {
      if (typeof onNote !== 'function') return;
      try {
        onNote();
      } catch (e) {
        if (typeof globalThis.reportError === 'function') globalThis.reportError(e);
      }
    });
  const refuse = (step, detail) => {
    support.step = step;
    support.detail = detail;
    return null;
  };
  const plain = (e) => message(e).replace(/[.\s]+$/, ''); // a browser's message may end in its own full stop

  // Whether this document is shown inside a frame. Only there can a
  // permission policy keep WebXR from it (claude.ai shows the page so); a
  // page at the top of its tab may always ask. So the policy is asked only
  // in a frame: a browser that answers it wrongly cannot hide the button
  // from a page that may use a headset.
  function framed() {
    try {
      const w = globalThis.window;
      return !!w && w.top !== w.self;
    } catch {
      return true; // the frame's parent could not even be compared
    }
  }

  // The XRSystem, where a headset may be asked about at all; null otherwise.
  // In a frame whose permission policy forbids WebXR (one that was not
  // given "xr-spatial-tracking"), asking would make the browser log an error
  // the page cannot catch, so there navigator.xr is not even looked at. At
  // the top of a tab the policy is not consulted: a server that forbade
  // WebXR there by a Permissions-Policy header would see the browser log
  // that it was asked (GitHub Pages sends no such header).
  function allowed() {
    try {
      if (!renderer || renderer.supported === false || !renderer.gl) return refuse('webgl', 'the driver’s view could not start WebGL (no context, or its shaders failed)');
      if (framed()) {
        const doc = globalThis.document;
        const policy = doc && doc.featurePolicy;
        if (policy && typeof policy.allowsFeature === 'function' && !policy.allowsFeature('xr-spatial-tracking')) {
          return refuse('frame', 'the page is shown in a frame that may not use a headset; open it in a tab of its own');
        }
      }
      const sys = system();
      if (!sys || typeof sys.isSessionSupported !== 'function') {
        return refuse('webxr', globalThis.isSecureContext === false ? 'WebXR needs the page to come over https' : 'this browser has no WebXR (navigator.xr)');
      }
      if (typeof (Layer || globalThis.XRWebGLLayer) !== 'function') return refuse('layer', 'this browser has no XRWebGLLayer');
      return sys;
    } catch (e) {
      return refuse('error', 'the check failed: ' + plain(e));
    }
  }
  // Whether the button may show: a headset can show an immersive session.
  // Never rejects. Notes the answer in support; by says why it was asked
  // ('load', 'press', 'visible' or 'devicechange').
  function ask(sys, by) {
    let settled = false;
    let timer = 0;
    const answer = (ok, e) => {
      settled = true;
      if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
      support.errorName = e ? String((e && e.name) || 'Error') : '';
      if (ok) refuse('ok', 'the headset can show an immersive VR session');
      else if (e) refuse('error', 'asking the headset failed: ' + plain(e));
      else refuse('headset', "the browser says it cannot show an immersive VR session (isSessionSupported('immersive-vr') is false)");
      support.history.push({ at: Math.round(clock() - born), by, ok, step: support.step });
      if (support.history.length > 8) support.history.shift();
      told();
      return ok;
    };
    // a browser that never answers leaves the button away: say so after a while
    if (supportWait > 0 && typeof setTimeout === 'function') {
      timer = setTimeout(() => {
        if (settled || support.step !== 'asking') return;
        refuse('silent', `the headset has not answered after ${Math.round(supportWait / 1000)} s (isSessionSupported('immersive-vr') has not settled)`);
        told();
      }, supportWait);
    }
    try {
      return Promise.resolve(sys.isSessionSupported('immersive-vr')).then(
        (ok) => answer(ok === true),
        (e) => answer(false, e),
      );
    } catch (e) {
      return Promise.resolve(answer(false, e));
    }
  }
  const xrSystem = allowed();
  const supported = xrSystem ? ask(xrSystem, 'load') : Promise.resolve(false);
  // Asked again, as a headset plugged in or taken away, or a second try:
  // only the answer to the latest question counts.
  let asked = 0;
  function askAgain(by) {
    const n = ++asked;
    if (support.step !== 'ok') refuse('asking', 'waiting for the headset to answer again');
    ask(xrSystem, by).then((ok) => {
      if (n === asked && typeof onSupport === 'function') onSupport(ok);
    });
  }
  // On a computer the headset may be plugged in or switched on after the page
  // has loaded, or taken away: the XRSystem says so, and it is asked again.
  listen(xrSystem, 'devicechange', () => askAgain('devicechange'));
  // A headset that said no while the page loaded is asked once more at the
  // first press on the page, or when the page comes back into view: a browser
  // may not have its headset ready that early, or the page may have been
  // opened in the background. Once only, so a computer without one is not
  // asked over and over; and not after the browser refused the question
  // itself (a SecurityError: the policy forbids it, and asking again would
  // only log that again).
  if (xrSystem && typeof globalThis.addEventListener === 'function') {
    supported.then((ok) => {
      if (ok || support.errorName === 'SecurityError') return;
      const doc = globalThis.document;
      const types = ['pointerdown', 'keydown'];
      const off = () => {
        for (const type of types) globalThis.removeEventListener(type, onPress, true);
        if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onShown);
      };
      const again = (by) => {
        off();
        if (asked === 0 && support.step !== 'ok') askAgain(by);
      };
      const onPress = () => again('press');
      const onShown = () => {
        if (doc.visibilityState === 'visible') again('visible');
      };
      for (const type of types) globalThis.addEventListener(type, onPress, true);
      if (doc && typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', onShown);
    });
  }

  // ------------------------------------------------- entering and leaving

  function leave(s) {
    try {
      const p = s.end();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      // it has ended already
    }
  }

  // The button. The session request comes first: it needs the user's press.
  function toggle() {
    if (state === 'entering') return;
    if (state === 'on') {
      // the state changes when the session says it has ended
      leave(session);
      return;
    }
    let asked;
    try {
      asked = system().requestSession('immersive-vr');
    } catch (e) {
      asked = Promise.reject(e);
    }
    state = 'entering';
    notice = '';
    enter(asked).catch((e) => {
      // nothing in enter() should get here; if something does, the button must not stay dead
      lastError = message(e);
      if (state !== 'entering') return;
      state = 'off';
      notice = 'VR did not start.';
      changed();
    });
    changed();
  }

  // One attempt to start. Its session may end at any moment (the user takes
  // the headset off, the browser gives up): after every wait it looks whether
  // that has happened, and then leaves everything to ended().
  async function enter(asked) {
    const a = { session: null, ended: false, closed: false, failing: false, begun: false, wake: null };
    let step = 'session';
    try {
      const s = await asked;
      a.session = s;
      s.addEventListener('end', () => ended(a));
      step = 'compatible';
      const gl = renderer.gl;
      if (gl && typeof gl.makeXRCompatible === 'function') await gl.makeXRCompatible();
      if (a.ended) return;
      // On a computer with two graphics cards that call loses the context and
      // brings it back, and may return before the renderer has rebuilt itself.
      if (renderer.lost) {
        step = 'restore';
        await restored(a);
        if (a.ended) return;
        if (renderer.lost) throw new Error('the context was lost and not restored');
      }
      step = 'layer';
      const Made = Layer || globalThis.XRWebGLLayer;
      const made = new Made(s, renderer.gl, { antialias: true, depth: true, stencil: true, alpha: false });
      if (made.fixedFoveation != null) made.fixedFoveation = 0;
      s.updateRenderState({ baseLayer: made, depthNear: 0.05, depthFar: 400 });
      step = 'space';
      const space = await s.requestReferenceSpace('local');
      if (a.ended) return;
      step = 'start';
      if (renderer.lost) throw new Error('the context was lost');
      commit(a, made, space);
    } catch (e) {
      if (a.ended || a.closed) return;
      await fail(a, step, e);
    }
  }

  function restored(a) {
    return new Promise((resolve) => {
      const until = clock() + RESTORE_MS;
      const look = () => {
        if (a.ended || !renderer.lost || clock() >= until) resolve();
        else setTimeout(look, 20);
      };
      look();
    });
  }

  // A step of the start failed: its own session, if it has one, is ended and
  // waited for, then the page is as it was, with a note for the status line.
  async function fail(a, step, e) {
    lastError = message(e);
    const text = `VR did not start: ${WHY[step]}.`;
    const s = a.session;
    if (s && session === s) {
      // it had started after all: the way out is the session's end
      if (!stopNote) stopNote = text;
      leave(s);
      return;
    }
    a.failing = true;
    if (a.begun) {
      try {
        renderer.xrEnd();
      } catch {
        // the renderer never got going
      }
    }
    if (s && !a.ended) {
      let timer = 0;
      const gone = new Promise((resolve) => {
        a.wake = resolve;
        timer = setTimeout(resolve, CLOSE_MS);
      });
      leave(s);
      await gone;
      clearTimeout(timer);
    }
    if (a.closed) return;
    a.closed = true;
    state = 'off';
    notice = text;
    changed();
  }

  // The session's 'end' event: from the button, the card, the headset's own
  // menu, or the headset going away.
  function ended(a) {
    a.ended = true;
    if (a.wake) a.wake();
    if (a.closed || a.failing) return;
    if (session === a.session) {
      a.closed = true;
      finish();
      return;
    }
    // it ended while starting
    a.closed = true;
    state = 'off';
    notice = 'VR ended before it started.';
    changed();
  }

  // The end of a successful start. Nothing waits in here.
  function commit(a, made, space) {
    const s = a.session;
    a.begun = true;
    renderer.xrBegin();
    layer = made;
    ref = space;
    state = 'on';
    session = s;
    visibility = s.visibilityState || 'visible';
    wasHidden = false;
    notice = '';
    stopNote = '';
    fails = 0;
    frames = 0;
    drawn = 0;
    pace.t0 = pace.n = pace.max = pace.last = pace.fps = pace.slowest = 0;
    seatKey = false;
    queue.length = 0;
    known.left = known.right = null;
    seat.reset();
    anchors = seat.count;
    machine.start();
    input.yaw = 0;
    input.anchoredAt = 0;
    listen(s, 'visibilitychange', () => seen(s));
    // the user recentred: where the seat was anchored means nothing any more
    listen(space, 'reset', () => {
      if (session !== s) return;
      machine.showCard();
      seat.loosen();
    });
    const onFrame = (time, frame) => {
      if (session !== s) return;
      s.requestAnimationFrame(onFrame); // first, so that a frame that throws does not stop the loop
      try {
        body(s, frame);
        fails = 0;
      } catch (e) {
        lastError = message(e);
        if (++fails === 3) {
          if (!stopNote) stopNote = `VR stopped after an error: ${lastError}`;
          leave(s);
        }
      }
    };
    s.requestAnimationFrame(onFrame);
    changed();
  }

  function finish() {
    try {
      renderer.xrEnd();
    } catch (e) {
      lastError = message(e);
    }
    machine.stop();
    seat.reset();
    input.yaw = 0;
    input.anchoredAt = 0;
    state = 'off';
    session = null;
    layer = null;
    ref = null;
    visibility = null;
    wasHidden = false;
    f.framebuffer = null;
    f.views.length = 0;
    f.hands[0].gripToRef = f.hands[1].gripToRef = null;
    picked.left = picked.right = null;
    io.left = io.right = null;
    queue.length = 0;
    notice = stopNote || LEFT;
    stopNote = '';
    changed();
  }

  // The session's visibility changed: the system menu came up over the
  // picture ('visible-blurred'), or the headset was taken off ('hidden'). A
  // headset put back on may come back by way of 'visible-blurred' (the
  // picture shows a moment before the input is handed back): it still
  // counts as having been off.
  function seen(s) {
    if (session !== s) return;
    const was = visibility;
    visibility = s.visibilityState || 'visible';
    if (visibility === was) return;
    if (visibility === 'hidden') wasHidden = true;
    if (visibility !== 'visible') machine.blur();
    else if (wasHidden) {
      // back on the head, perhaps somewhere else: the seat is taken anew
      wasHidden = false;
      machine.showCard();
      seat.loosen();
    } else machine.release();
    changed();
  }

  // A context lost while a session runs ends it. One lost while starting is
  // waited out in enter().
  listen(renderer && renderer.canvas, 'webglcontextlost', () => {
    if (state !== 'on' || !session) return;
    if (!stopNote) stopNote = 'VR stopped: the graphics context was lost.';
    leave(session);
  });

  // ------------------------------------------------------------ a frame

  let eye = null; // the driver's eye in the car frame, for the car and seat below
  let eyeCar = null;
  let eyeSeat = '';
  let eyeKey = NaN;
  function eyeOf(car, side) {
    const key = car.width + 3 * car.wheelbase + 7 * car.frontOverhang + 13 * car.rearOverhang;
    if (car !== eyeCar || side !== eyeSeat || key !== eyeKey) {
      eye = F.eyeLocal(car, side);
      eyeCar = car;
      eyeSeat = side;
      eyeKey = key;
    }
    return eye;
  }

  const newView = () => ({ x: 0, y: 0, w: 0, h: 0, projection: new Float32Array(16), eyeToRef: new Float32Array(16) });

  // A frame's views are only good during its callback: what the renderer
  // needs of them is copied. However many there are, and whatever eye each is.
  function copyViews(views) {
    let n = 0;
    const count = views ? views.length : 0;
    for (let i = 0; i < count; i++) {
      const view = views[i];
      const port = layer.getViewport(view);
      if (!port || !(port.width > 0) || !(port.height > 0)) continue;
      const v = pool[n] || (pool[n] = newView());
      v.x = port.x;
      v.y = port.y;
      v.w = port.width;
      v.h = port.height;
      v.projection.set(view.projectionMatrix);
      v.eyeToRef.set(view.transform.matrix);
      f.views[n++] = v;
    }
    f.views.length = n;
    f.framebuffer = layer.framebuffer;
    return n;
  }

  // The controllers of this frame: their buttons, and where each grip is.
  function readHands(s, frame, visible) {
    I.pickControllers(visible ? s.inputSources : null, picked);
    const m = f.refToCar;
    for (let i = 0; i < 2; i++) {
      const side = I.SIDES[i];
      const source = picked[side];
      const pad = pads[side];
      f.hands[i].gripToRef = null;
      io[side] = null;
      if (!source) {
        known[side] = null;
        continue;
      }
      I.readPad(source.gamepad, pad);
      pad.fresh = source !== known[side];
      known[side] = source;
      pad.tracked = false;
      const pose = source.gripSpace ? frame.getPose(source.gripSpace, ref) : null;
      if (pose) {
        const g = grips[i];
        g.set(pose.transform.matrix);
        f.hands[i].gripToRef = g;
        const x = g[12];
        const y = g[13];
        const z = g[14];
        pad.pos[0] = m[0] * x + m[4] * y + m[8] * z + m[12];
        pad.pos[1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        pad.pos[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
        // a guessed position turns no wheel; nor does any before there is a seat
        pad.tracked = pose.emulatedPosition !== true && seat.state !== 'none';
      }
      io[side] = pad;
    }
  }

  const call = (name, arg) => {
    const fn = actions && actions[name];
    if (typeof fn === 'function') fn(arg);
  };
  function act(s, what) {
    if (what === 'drive') call('takeControl', true);
    else if (what === 'steer') call('takeControl', false);
    else if (what === 'sound') call('toggleSound');
    else if (what === 'leave') leave(s);
    else if (what === 'seat') seat.take();
    else call(what); // undo, restart, stop, solveOrWatch, centre
  }

  // Haptics, where a controller has them. Nobody needs to hear of one that failed.
  function pulse(p) {
    const source = picked[p.hand];
    const g = source && source.gamepad;
    const actuator = g && g.hapticActuators && g.hapticActuators[0];
    if (!actuator || typeof actuator.pulse !== 'function') return;
    try {
      const done = actuator.pulse(p.value, p.ms);
      if (done && typeof done.catch === 'function') done.catch(() => {});
      sent++;
    } catch {
      // not allowed, or gone
    }
  }

  function body(s, frame) {
    const now = clock();
    if (pace.last) pace.max = Math.max(pace.max, now - pace.last);
    else pace.t0 = now;
    pace.last = now;
    pace.n++;
    if (now - pace.t0 >= 1000) {
      pace.fps = ((pace.n - 1) * 1000) / (now - pace.t0);
      pace.slowest = pace.max;
      pace.t0 = now;
      pace.n = 1;
      pace.max = 0;
    }
    frames++;
    if ((s.visibilityState || 'visible') !== visibility) seen(s);
    const visible = visibility === 'visible';

    // the head and the eyes
    const pose = frame.getViewerPose(ref);
    let eyes = 0;
    if (pose) {
      const t = pose.transform;
      seat.head(t.position, t.orientation, pose.emulatedPosition === true, now);
      eyes = copyViews(pose.views);
      input.yaw = seat.yaw;
    } else {
      seat.head(null, null, false, now);
      f.views.length = 0;
    }
    const car = getCar();
    const e = eyeOf(car, getSeat());
    seat.toCar(f.refToCar, e);

    // the controllers, and what they ask for
    readHands(s, frame, visible);
    const d = typeof getDrive === 'function' ? getDrive() : null;
    io.now = now;
    io.visible = visible;
    io.headUsable = seat.usable;
    io.seatKey = seatKey;
    seatKey = false;
    io.busy = !!(d && d.busy);
    io.rest = d ? d.rest !== false : true;
    io.steer = d ? Number(d.steer) || 0 : 0;
    io.maxSteer = car.maxSteer;
    io.grab = !!(d && d.grab);
    io.wheel = (d && d.wheel) || null;
    io.reading = (d && d.reading) || null;
    io.gear = (d && d.gear) || 0;
    machine.update(io);
    for (let i = 0; i < 2; i++) {
      const h = input.hands[I.SIDES[i]];
      f.hands[i].nearRim = h.nearRim;
      f.hands[i].grabbing = h.grabbing;
      f.hands[i].theta = h.theta;
    }
    // the page's actions may come back in here (release()): they are handed a copy
    const n = input.events.length;
    for (let i = 0; i < n; i++) todo[i] = input.events[i];
    for (let i = 0; i < n; i++) act(s, todo[i]);
    if (seat.count !== anchors) {
      // the seat was anchored in this frame: the view is from there at once
      anchors = seat.count;
      input.anchoredAt = now;
      input.yaw = seat.yaw;
      seat.toCar(f.refToCar, e);
    }

    tick(now);

    // Without a pose (tracking lost) nothing is drawn: the simulation and
    // the sound have gone on above. Nor before there is a seat to draw from.
    if (eyes > 0 && seat.state !== 'none' && !renderer.lost) {
      f.hud.card = input.card ? cards[input.card] : null;
      f.hud.legend = io.grab ? legends.grab : legends.plain;
      f.hud.hold = input.hold;
      f.hud.holdFor = input.holdFor;
      fill(f);
      const r = renderer.xrDraw(f);
      if (r) {
        if (r.drawn) drawn++;
        if (r.stencil !== undefined) stencil = r.stencil;
      }
    }

    for (let i = 0; i < input.pulses.length; i++) pulse(input.pulses[i]);
    for (let i = 0; i < queue.length; i++) pulse(queue[i]);
    queue.length = 0;
  }

  // ------------------------------------------------------- for the page

  // Any grab is dropped and each trigger is ignored until it is let go: after
  // a restart, an undo, a solve or a watch. release('wheel') drops the grab
  // only, for when the page moves the wheel under the hands and the car may
  // drive on.
  function release(only) {
    machine.release(only);
  }

  // The keyboard's way to take the seat while the card is up (a computer
  // with a headset): at the head's pose of the next frame.
  function takeSeat() {
    if (state === 'on' && input.card) seatKey = true;
  }

  // A buzz in both hands for something the page saw happen: 'bump' with the
  // speed of the touch as a share of the top speed, or 'found' for a plan.
  function buzz(kind, share) {
    if (state !== 'on' || (kind !== 'bump' && kind !== 'found')) return;
    I.pulsesFor(kind, share, queue);
  }

  // For the test hook and the debug lines.
  function info() {
    return {
      state,
      visibility,
      notice,
      lastError,
      support: { step: support.step, detail: support.detail, history: support.history.map((h) => ({ ...h })) },
      frames, // bodies of the session's loop since it started
      drawn,
      stencil, // as the renderer reported it
      fps: pace.fps,
      slowest: pace.slowest, // ms, the longest gap between two frames in the last full second
      anchor: { state: seat.state, h0: seat.h0.slice(), psi0: seat.psi0 },
      card: input.card,
      wheel: input.wheel,
      controllers: (io.left ? 1 : 0) + (io.right ? 1 : 0),
      pulses: sent,
      input: {
        throttle: input.throttle,
        stick: input.stick,
        grab: input.grab,
        steerTarget: input.steerTarget,
        wheel: input.wheel,
        card: input.card,
        paused: input.paused,
        hold: input.hold,
        holdFor: input.holdFor,
        yaw: input.yaw,
        anchoredAt: input.anchoredAt,
      },
    };
  }

  return {
    supported,
    // { step, detail }: why Enter VR shows or not, as last asked
    get support() {
      return { step: support.step, detail: support.detail, history: support.history.map((h) => ({ ...h })) };
    },
    get state() {
      return state;
    },
    get visibility() {
      return visibility;
    },
    get notice() {
      return notice;
    },
    input,
    toggle,
    release,
    seat: takeSeat,
    buzz,
    info,
  };
}

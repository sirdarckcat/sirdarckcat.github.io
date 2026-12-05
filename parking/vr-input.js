// VR mode: what the head and the two controllers mean. Pure functions and
// small state machines, no DOM and no WebXR objects: vr.js reads the headset
// and hands plain numbers to these. Units: metres, radians, milliseconds.
//
// Two frames meet here. The headset's reference space has x to the right, y
// up and -z ahead, with its origin wherever the user last recentred. The car
// frame is the one of sim.js and fpv-math.js: origin on the floor under the
// centre of the rear axle, +x forward, +y left, z up. Matrices are 4 x 4 in
// column-major order.
import { DEG, clamp, angleDiff } from './sim.js';
import { sensorZone } from './fpv-math.js';

export const SIDES = ['left', 'right'];

export const TRIGGER_DEAD = 0.12; // a trigger under this is released: a resting finger reads above zero
export const TAKEOVER = 0.3; // a pull this deep takes the car from the autopilot or stops a search
export const SEAT_PULL = 0.5; // ... and this deep takes the seat while the card is up
export const STICK_DEAD = 0.2;
export const SQUEEZE_ON = 0.6; // a squeeze starts rising past this
export const SQUEEZE_OFF = 0.3; // and is let go under this
export const HOLD_MS = 600; // how long A and B are held before they act
export const X_PAUSE_MS = 400; // X is deaf this long after it acted
export const GRAB_REACH = 0.06; // m from the rim's circle within which a squeeze takes hold
export const GRAB_ARC = 120 * DEG; // ... and how far from 12 o'clock, either way
export const GRAB_HUB = 0.05; // m from the hub under which a hand's angle means nothing
export const GRAB_STEP = 20 * DEG; // the most one frame turns the wheel
export const WHEEL_LOCK = 270 * DEG; // the steering wheel's travel either way: 1.5 turns lock to lock
export const EMULATED_MS = 2000; // a guessed head position anchors the seat only after this long without a tracked one
export const LACK_MS = 1000; // controllers turn up a moment after the session: the card waits this long before it asks for them
const STALL_MS = 100; // the most one frame counts towards a hold

// ---------------------------------------------------------------- the seat

// Which way a head faces over the floor, from its orientation (x, y, z, w):
// the turn of its forward direction about +y, 0 looking along -z, positive to
// the left. A head looking nearly straight up or down has no heading to
// speak of: the one before is kept.
export function heading(q, prev = 0) {
  const s = 2 * (q.x * q.z + q.w * q.y);
  const c = 1 - 2 * (q.x * q.x + q.y * q.y);
  if (!Number.isFinite(s) || !Number.isFinite(c)) return prev;
  if (Math.abs(s) < 0.1 && Math.abs(c) < 0.1) return prev;
  return Math.atan2(s, c);
}

// The seat anchor from a head pose: where the head is (all three axes: the
// height is anchored too, everyone sits at the design eye point) and its
// heading. Never its pitch or roll: the world stays level.
export function anchorOf(position, orientation, prev = 0) {
  return { h0: [position.x, position.y, position.z], psi0: heading(orientation, prev) };
}

// Reference space to car frame for a seat anchored at h0 with heading psi0,
// where e is the driver's eye in the car frame (F.eyeLocal): a head at h0
// facing psi0 sits at e and looks along the car's +x. This is the inverse of
// T(h0) Ry(psi0) B T(-e), with B taking the car's x to -z, y to -x and z to
// +y. Writes into out and returns it.
export function refToCar(out, h0, psi0, e) {
  const s = Math.sin(psi0);
  const c = Math.cos(psi0);
  out[0] = -s;
  out[1] = -c;
  out[2] = 0;
  out[3] = 0;
  out[4] = 0;
  out[5] = 0;
  out[6] = 1;
  out[7] = 0;
  out[8] = -c;
  out[9] = s;
  out[10] = 0;
  out[11] = 0;
  out[12] = e.x + h0[0] * s + h0[2] * c;
  out[13] = e.y + h0[0] * c - h0[2] * s;
  out[14] = e.z - h0[1];
  out[15] = 1;
  return out;
}

// How far the head is turned in the car: 0 looking ahead, positive to the
// left. The beeps' pan is multiplied by its cosine.
export function headYaw(orientation, psi0, prev = psi0) {
  return angleDiff(heading(orientation, prev), psi0);
}

// The seat through a session. head() is told the viewer's pose every frame;
// the first pose that can be trusted gives a provisional anchor, so that the
// card is in front of the user wherever they stand, and take() anchors the
// seat for good at the pose of that frame.
//
// A headset that has lost tracking goes on reporting its last position, and
// says so (emulated). Such a pose is never used for an anchor, unless
// EMULATED_MS pass without a tracked one: a headset that never tracks its
// position has nothing better to offer.
export function createSeat() {
  let start = null; // ms, the first frame
  let tracked = 0; // ms, the latest tracked pose
  let psi = 0; // the head's heading now
  const at = [0, 0, 0]; // the head now
  const seat = {
    state: 'none', // 'none', 'provisional' or 'taken'
    h0: [0, 0, 0],
    psi0: 0,
    yaw: 0, // the head's yaw in the car now
    usable: false, // this frame's pose may anchor the seat
    count: 0, // times the seat was anchored
    reset() {
      start = null;
      psi = 0;
      seat.state = 'none';
      seat.h0[0] = seat.h0[1] = seat.h0[2] = 0;
      seat.psi0 = 0;
      seat.yaw = 0;
      seat.usable = false;
    },
    // position and orientation as the headset gives them ({ x, y, z } and
    // { x, y, z, w }), or null when it gives no pose
    head(position, orientation, emulated, now) {
      if (start === null) {
        start = now;
        tracked = now;
      }
      seat.usable = false;
      if (!position || !orientation || !Number.isFinite(position.x + position.y + position.z)) return false;
      psi = heading(orientation, psi);
      at[0] = position.x;
      at[1] = position.y;
      at[2] = position.z;
      if (!emulated) tracked = now;
      seat.usable = !emulated || now - tracked >= EMULATED_MS;
      if (seat.usable && seat.state === 'none') anchor('provisional');
      seat.yaw = angleDiff(psi, seat.psi0);
      return seat.usable;
    },
    // the seat is where the head is in this frame; false when this frame has no pose to trust
    take() {
      if (!seat.usable) return false;
      anchor('taken');
      return true;
    },
    // the anchor no longer holds (the space was recentred, the headset was
    // off): the next pose gives a provisional one again
    loosen() {
      seat.state = 'none';
    },
    toCar(out, e) {
      return refToCar(out, seat.h0, seat.psi0, e);
    },
  };
  function anchor(state) {
    seat.h0[0] = at[0];
    seat.h0[1] = at[1];
    seat.h0[2] = at[2];
    seat.psi0 = psi;
    seat.yaw = 0;
    seat.state = state;
    seat.count++;
  }
  return seat;
}

// ---------------------------------------------------------- controllers

// An input source counts as a controller when it says which hand holds it
// and has the standard layout with at least a trigger, a squeeze and a
// thumbstick. A tracked hand, a gaze pointer or a phone's screen do not: a
// pinch never drives.
export function isController(source) {
  const g = source && source.gamepad;
  return !!g && (source.handedness === 'left' || source.handedness === 'right') && g.mapping === 'xr-standard' && !!g.buttons && g.buttons.length >= 4;
}

// The controller of each hand among a session's input sources, by what each
// source says of itself, never by its place in the list.
export function pickControllers(sources, out = { left: null, right: null }) {
  out.left = null;
  out.right = null;
  const n = sources ? sources.length || 0 : 0;
  for (let i = 0; i < n; i++) {
    const s = sources[i];
    if (isController(s) && !out[s.handedness]) out[s.handedness] = s;
  }
  return out;
}

// One controller in one frame, as plain numbers.
export function newPad() {
  return {
    trigger: 0, // 0..1
    squeeze: 0, // 0..1
    x: 0, // thumbstick: -1 is left
    y: 0, // -1 is pushed away
    click: false, // the thumbstick pressed in
    ax: false, // A on the right hand, X on the left
    by: false, // B on the right hand, Y on the left
    fresh: false, // this source was not there in the frame before
    tracked: false, // pos is a real position: not missing, not a guess
    pos: [0, 0, 0], // the grip in the car frame
  };
}

const analog = (b) => {
  if (!b) return 0;
  const v = Number(b.value);
  if (v > 0) return v > 1 ? 1 : v;
  return b.pressed ? 1 : 0;
};
const down = (b) => !!b && (b.pressed === true || b.value > 0.5);

// Reads a gamepad of the xr-standard layout: buttons 0 trigger, 1 squeeze,
// 3 thumbstick, 4 A or X, 5 B or Y; axes 2 and 3 the thumbstick. What a
// controller does not have reads as released.
export function readPad(gamepad, pad = newPad()) {
  const b = (gamepad && gamepad.buttons) || [];
  const a = (gamepad && gamepad.axes) || [];
  pad.trigger = analog(b[0]);
  pad.squeeze = analog(b[1]);
  pad.click = down(b[3]);
  pad.ax = down(b[4]);
  pad.by = down(b[5]);
  pad.x = clamp(a[2] || 0, -1, 1);
  pad.y = clamp(a[3] || 0, -1, 1);
  return pad;
}

// Share of the top speed a trigger asks for: nothing inside its dead zone,
// then a square, so that half a pull is a crawl.
export function triggerThrottle(t) {
  if (!(t > TRIGGER_DEAD)) return 0;
  const u = (Math.min(t, 1) - TRIGGER_DEAD) / (1 - TRIGGER_DEAD);
  return u * u;
}

// Share of the steering rate a thumbstick asks for, positive to the left
// (the stick's own x is negative there).
export function stickSteer(x) {
  const m = Math.abs(x);
  if (!(m > STICK_DEAD)) return 0;
  return -Math.sign(x) * Math.min(1, (m - STICK_DEAD) / (1 - STICK_DEAD));
}

// ------------------------------------------------------------ the wheel

// Where a point is on the steering wheel. wheel is the wheel's frame in the
// car frame: { hub: [x, y, z], axis: [x, y, z] along the column (either
// way), up: [x, y, z] from the hub towards 12 o'clock, radius of the rim's
// circle }. Gives rho, the distance from the hub within the wheel's plane;
// theta, the angle there from 12 o'clock, counter-clockwise as the driver
// sees it (9 o'clock is +90 degrees); and away, the distance to the nearest
// point of the rim's circle.
const basis = { a: [0, 0, 0], u: [0, 0, 0], s: [0, 0, 0] };
export function onWheel(wheel, p, out = { rho: 0, theta: 0, away: 0 }) {
  const { a, u, s } = basis;
  const al = Math.hypot(wheel.axis[0], wheel.axis[1], wheel.axis[2]) || 1;
  for (let i = 0; i < 3; i++) a[i] = wheel.axis[i] / al;
  // up, squared to the column
  const k = wheel.up[0] * a[0] + wheel.up[1] * a[1] + wheel.up[2] * a[2];
  for (let i = 0; i < 3; i++) u[i] = wheel.up[i] - k * a[i];
  const ul = Math.hypot(u[0], u[1], u[2]) || 1;
  for (let i = 0; i < 3; i++) u[i] /= ul;
  // 9 o'clock: on the car's left, whichever way the axis points
  s[0] = a[1] * u[2] - a[2] * u[1];
  s[1] = a[2] * u[0] - a[0] * u[2];
  s[2] = a[0] * u[1] - a[1] * u[0];
  if (s[1] < 0) for (let i = 0; i < 3; i++) s[i] = -s[i];
  const vx = p[0] - wheel.hub[0];
  const vy = p[1] - wheel.hub[1];
  const vz = p[2] - wheel.hub[2];
  const off = vx * a[0] + vy * a[1] + vz * a[2];
  const top = vx * u[0] + vy * u[1] + vz * u[2];
  const left = vx * s[0] + vy * s[1] + vz * s[2];
  out.rho = Math.hypot(top, left);
  out.theta = Math.atan2(left, top);
  out.away = Math.hypot(out.rho - wheel.radius, off);
  return out;
}

// ------------------------------------------------------------- haptics

// Whether the parking sensors on each side have something in their steady
// tone zone: those of the bumper that is sounding, the front one driving
// forward, the rear one reversing. reading as sensors.js gives it.
export function toneSides(reading, gear, out = { left: false, right: false }) {
  out.left = false;
  out.right = false;
  const group = gear > 0 ? 'front' : gear < 0 ? 'rear' : null;
  const list = group && reading && reading.sensors;
  if (!list) return out;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.group !== group || sensorZone(s.dist, s.range) !== 3) continue;
    const id = String(s.id);
    if (id[id.length - 1] === 'L') out.left = true;
    else out.right = true;
  }
  return out;
}

// The buzz in the hands for something that happened, added to out as
// { hand, value 0..1, ms }:
//   'bump'  arg: the speed of the touch as a share of the top speed; both hands
//   'found' a plan was found; both hands
//   'grab'  arg: the hand that took the wheel
//   'lock'  arg: a hand that holds the wheel as it reaches a lock
//   'tone'  arg: the side where a sensor's steady tone began
//   'hold'  arg: the hand whose held button has acted
export function pulsesFor(kind, arg, out = []) {
  const both = (value, ms) => out.push({ hand: 'left', value, ms }, { hand: 'right', value, ms });
  if (kind === 'bump') both(0.4 + 0.6 * clamp(Number(arg) || 0, 0, 1), 100);
  else if (kind === 'found') both(0.5, 40);
  else if (kind === 'grab') out.push({ hand: arg, value: 0.3, ms: 20 });
  else if (kind === 'lock') out.push({ hand: arg, value: 0.5, ms: 30 });
  else if (kind === 'tone') out.push({ hand: arg, value: 0.4, ms: 60 });
  else if (kind === 'hold') out.push({ hand: arg, value: 0.5, ms: 40 });
  return out;
}

// ------------------------------------------------------------- the card

// What the controls do, for the card: the stick first, as the surest way to
// steer. hand says whose colour a row takes.
export function legend(grab = true) {
  const rows = [
    { hand: 'both', control: 'Thumbstick left or right', action: 'Steer' },
    { hand: 'both', control: 'Thumbstick click', action: 'Centre the wheel' },
    { hand: 'right', control: 'Right trigger', action: 'Forward' },
    { hand: 'left', control: 'Left trigger', action: 'Reverse' },
  ];
  if (grab) rows.push({ hand: 'both', control: 'Squeeze at the wheel rim', action: 'Grab and turn the wheel' });
  rows.push(
    { hand: 'right', control: 'Hold A', action: 'Undo' },
    { hand: 'right', control: 'Hold B', action: 'Restart' },
    { hand: 'left', control: 'X', action: 'Solve, watch, stop' },
    { hand: 'left', control: 'Y', action: 'This card' },
  );
  return rows;
}

// The card's words. kind: 'seat' while the seat is to be taken, 'controllers'
// while two controllers are not there.
export function cardText(kind) {
  if (kind === 'controllers') {
    return { kind, text: 'This needs two VR controllers. Pick them up, or leave VR with the headset’s menu button.', foot: '', legend: false };
  }
  return {
    kind: 'seat',
    text: 'Sit as you will drive, look straight ahead, then pull a trigger to take the seat.',
    foot: 'While this card is up: A sound on/off, B leave VR.',
    legend: true,
  };
}

// ------------------------------------------------------------ the input

// The two controllers through a session, one update() a frame.
//
//   start()    a session begins: the card is up
//   stop()     it is over: everything reads as released
//   update(io) -> the result below; io is what this frame has:
//     { now,            ms
//       visible,        the session is shown and has the user's input
//       left, right,    a pad (newPad, readPad) or null for a hand without a controller
//       headUsable,     the head's pose of this frame may anchor the seat
//       seatKey,        the keyboard asked for the seat
//       busy,           a search or the autopilot is running
//       rest,           the car stands still
//       steer,          the car's steering angle now, rad, positive to the left
//       maxSteer,       its lock, rad
//       grab,           the wheel may be grabbed (the option)
//       wheel,          the wheel's frame (onWheel), or null
//       reading, gear } the parking sensors and the gear, for the buzz of a steady tone
//   release()  any grab is dropped and each trigger is ignored until it is let
//              go; release('wheel') drops the grab and leaves the triggers be
//   showCard() the card comes up again
//   blur()     the session lost the user's input: everything reads as released
//
// The result is one object, the same every frame:
//   throttle     -1..1: the right trigger forward, the left one reverse
//   stick        -1..1: share of the steering rate, positive to the left
//   grab         a hand holds the wheel; then
//   steerTarget  is where the wheel is held, rad, positive to the left
//   wheel        the held wheel's angle, degrees, positive to the left
//   card         '' when the card is down, else 'seat' or 'controllers'
//   paused       the car is to be braked and the autopilot to wait: the card is up or the session is not shown
//   hold         0..1, how far a held A or B has come, and holdFor: 'undo', 'restart' or ''
//   hands        { left, right }: { nearRim, grabbing, theta }
//   events       what happened in this frame, in order: 'drive' (a trigger
//                took the car), 'steer' (the stick or a grab began to steer),
//                'undo', 'restart', 'stop', 'solveOrWatch', 'centre',
//                'sound', 'leave', 'seat'
//   pulses       { hand, value, ms } to send to the controllers
export function createInput() {
  const newHand = () => ({
    seen: false, // its controller was there in the frame before
    armed: false, // its trigger has been let go since it last had to be
    live: false, // its trigger drives
    squeezed: false,
    sqEdge: false,
    click: false,
    clickEdge: false,
    ax: false,
    axEdge: false,
    by: false,
    byEdge: false,
    holding: false, // it holds the wheel
    angle: null, // its angle on the wheel in the frame before, or null when that was not known
    shown: 0, // the angle to draw it at
    rho: 0,
    theta: 0,
    reach: false, // near enough to the rim, on its upper part, to take hold
    at: false, // rho and theta are known in this frame
  });
  const hands = { left: newHand(), right: newHand() };
  const out = {
    throttle: 0,
    stick: 0,
    grab: false,
    steerTarget: 0,
    wheel: 0,
    card: '',
    paused: false,
    hold: 0,
    holdFor: '',
    hands: { left: { nearRim: false, grabbing: false, theta: 0 }, right: { nearRim: false, grabbing: false, theta: 0 } },
    events: [],
    pulses: [],
  };
  const polar = { rho: 0, theta: 0, away: 0 };
  const sides = { left: false, right: false };
  const tone = { seen: false, left: false, right: false };
  const hold = { which: '', t: 0, done: false };
  let on = false;
  let card = false;
  let kind = 'seat';
  let wheel = 0; // rad, the held wheel
  let last = null; // ms, the frame before
  let lack = null; // ms, since when two controllers are not there
  let xUntil = 0; // ms, X is deaf until then
  let wasBusy = false;
  let stickOn = false;

  function cancelHold() {
    hold.which = '';
    hold.t = 0;
    hold.done = false;
    out.hold = 0;
    out.holdFor = '';
  }

  function still() {
    out.throttle = 0;
    out.stick = 0;
    out.grab = false;
    for (const side of SIDES) {
      out.hands[side].nearRim = false;
      out.hands[side].grabbing = false;
    }
  }

  function release(only) {
    for (const side of SIDES) {
      const h = hands[side];
      h.holding = false;
      out.hands[side].grabbing = false;
      if (only === 'wheel') continue;
      h.armed = false;
      h.live = false;
    }
    out.grab = false;
    if (only === 'wheel') return;
    cancelHold();
    out.throttle = 0;
  }

  function blur() {
    release();
    for (const side of SIDES) hands[side].seen = false;
    stickOn = false;
    still();
    if (on) out.paused = true;
  }

  function showCard() {
    if (!on) return;
    card = true;
    release();
    stickOn = false;
    still();
    out.card = kind;
    out.paused = true;
  }

  function clear() {
    for (const side of SIDES) Object.assign(hands[side], newHand());
    cancelHold();
    still();
    out.steerTarget = 0;
    out.wheel = 0;
    out.events.length = 0;
    out.pulses.length = 0;
    tone.seen = false;
    wheel = 0;
    last = null;
    lack = null;
    xUntil = 0;
    wasBusy = false;
    stickOn = false;
    kind = 'seat';
  }

  function start() {
    clear();
    on = true;
    card = true;
    out.card = kind;
    out.paused = true;
  }

  function stop() {
    clear();
    on = false;
    card = false;
    out.card = '';
    out.paused = false;
  }

  // What is new on a hand since the frame before. A controller seen for the
  // first time has nothing new: what is held down on it was not pressed now.
  function see(h, pad) {
    h.sqEdge = h.clickEdge = h.axEdge = h.byEdge = false;
    if (!pad) {
      h.seen = false;
      h.holding = false;
      h.armed = false;
      h.live = false;
      return;
    }
    if (!h.seen || pad.fresh) {
      h.seen = true;
      h.holding = false;
      h.armed = false;
      h.live = false;
      h.angle = null;
      h.squeezed = pad.squeeze >= SQUEEZE_OFF;
      h.click = pad.click;
      h.ax = pad.ax;
      h.by = pad.by;
      return;
    }
    if (h.squeezed) {
      if (pad.squeeze < SQUEEZE_OFF) h.squeezed = false;
    } else if (pad.squeeze > SQUEEZE_ON) {
      h.squeezed = true;
      h.sqEdge = true;
    }
    h.clickEdge = pad.click && !h.click;
    h.axEdge = pad.ax && !h.ax;
    h.byEdge = pad.by && !h.by;
    h.click = pad.click;
    h.ax = pad.ax;
    h.by = pad.by;
  }

  // The steady tone of a sensor beginning on one side, felt in that hand.
  function watchTone(io, felt) {
    toneSides(io.reading, io.gear, sides);
    if (tone.seen && felt) {
      for (const side of SIDES) if (sides[side] && !tone[side] && io[side]) pulsesFor('tone', side, out.pulses);
    }
    tone.seen = true;
    tone.left = sides.left;
    tone.right = sides.right;
  }

  function update(io) {
    const ev = out.events;
    ev.length = 0;
    out.pulses.length = 0;
    if (!on) return out;
    const now = io.now;
    const dt = last === null ? 0 : clamp(now - last, 0, STALL_MS);
    last = now;
    if (io.visible === false) {
      blur();
      return out;
    }
    const count = (io.left ? 1 : 0) + (io.right ? 1 : 0);
    if (count === 2) lack = null;
    else if (lack === null) lack = now;
    kind = count === 2 || now - lack < LACK_MS ? 'seat' : 'controllers';
    for (const side of SIDES) see(hands[side], io[side]);
    const L = hands.left;
    const R = hands.right;

    if (card) {
      // The card is up: the car waits. A is the sound, B the way out, and a
      // trigger, let go and then pulled, takes the seat.
      let pull = false;
      for (const side of SIDES) {
        const pad = io[side];
        if (!pad) continue;
        if (pad.trigger < TRIGGER_DEAD) hands[side].armed = true;
        else if (hands[side].armed && pad.trigger > SEAT_PULL) pull = true;
      }
      if (io.right) {
        if (R.axEdge) ev.push('sound');
        if (R.byEdge) ev.push('leave');
      }
      still();
      watchTone(io, false);
      if (((pull && count === 2) || io.seatKey) && io.headUsable) {
        card = false;
        release(); // the trigger that took the seat has to be let go before it drives
        ev.push('seat');
      }
      out.card = card ? kind : '';
      out.paused = card;
      return out;
    }

    // Y brings the card back
    if (io.left && L.byEdge && !L.holding) {
      showCard();
      watchTone(io, false);
      return out;
    }
    out.card = '';
    out.paused = false;

    // ---- the wheel in the hands
    const canGrab = io.grab === true && !!io.wheel && io.maxSteer > 0;
    for (const side of SIDES) {
      const h = hands[side];
      const pad = io[side];
      h.at = false;
      h.reach = false;
      if (pad && pad.tracked && canGrab) {
        onWheel(io.wheel, pad.pos, polar);
        h.at = true;
        h.rho = polar.rho;
        h.theta = polar.theta;
        h.reach = polar.away <= GRAB_REACH && Math.abs(polar.theta) <= GRAB_ARC;
      }
      // a hold ends when the squeeze is let go; never by distance
      if (h.holding && (!canGrab || !h.squeezed)) h.holding = false;
    }
    for (const side of SIDES) {
      const h = hands[side];
      if (h.holding || !h.sqEdge || !h.reach) continue;
      // the wheel is taken where it stands
      if (!L.holding && !R.holding) wheel = clamp(io.steer / io.maxSteer || 0, -1, 1) * WHEEL_LOCK;
      h.holding = true;
      h.angle = h.theta;
      h.shown = h.theta;
      ev.push('steer');
      pulsesFor('grab', side, out.pulses);
    }
    let n = 0;
    let sum = 0;
    for (const side of SIDES) {
      const h = hands[side];
      if (!h.holding) continue;
      let d = 0;
      if (h.at && h.rho >= GRAB_HUB) {
        // a hand whose angle was not known a frame ago (it passed the hub, or its pose was lost) turns nothing
        if (h.angle !== null) d = clamp(angleDiff(h.theta, h.angle), -GRAB_STEP, GRAB_STEP);
        h.angle = h.theta;
        h.shown = h.theta;
      } else {
        h.angle = null;
      }
      sum += d;
      n++;
    }
    if (n > 0) {
      const before = wheel;
      wheel = clamp(wheel + sum / n, -WHEEL_LOCK, WHEEL_LOCK);
      if (Math.abs(wheel) >= WHEEL_LOCK && Math.abs(before) < WHEEL_LOCK) {
        for (const side of SIDES) if (hands[side].holding) pulsesFor('lock', side, out.pulses);
      }
      out.grab = true;
      out.steerTarget = (wheel / WHEEL_LOCK) * io.maxSteer;
      out.wheel = wheel / DEG;
    } else {
      out.grab = false;
    }
    for (const side of SIDES) {
      const h = hands[side];
      const o = out.hands[side];
      o.grabbing = h.holding;
      o.nearRim = canGrab && !h.holding && !h.squeezed && h.reach;
      o.theta = h.holding ? h.shown : h.at ? h.theta : 0;
    }

    // ---- the stick: the larger push of the two hands; not while a hand holds the wheel
    let stick = 0;
    if (!out.grab) {
      const xl = io.left ? io.left.x : 0;
      const xr = io.right ? io.right.x : 0;
      stick = stickSteer(Math.abs(xl) >= Math.abs(xr) ? xl : xr);
      if (stick !== 0 && !stickOn) ev.push('steer');
      // a click centres the wheel, unless the stick is pushed over: pushing hard clicks it by accident
      for (const side of SIDES) {
        if (io[side] && hands[side].clickEdge && Math.abs(io[side].x) <= STICK_DEAD) {
          ev.push('centre');
          break;
        }
      }
    }
    stickOn = stick !== 0;
    out.stick = stick;

    // ---- the triggers
    const busy = !!io.busy;
    const fell = wasBusy && !busy;
    wasBusy = busy;
    let fwd = 0;
    let rev = 0;
    let pulled = 0;
    for (const side of SIDES) {
      const h = hands[side];
      const pad = io[side];
      if (!pad) continue;
      const t = pad.trigger;
      if (t < TRIGGER_DEAD) {
        h.armed = true;
        h.live = false;
        continue;
      }
      if (t > TRIGGER_DEAD) pulled++;
      // a finger resting on a trigger while the autopilot drove or the search ran does not drive off when that ends
      if (fell && !h.live) h.armed = false;
      if (!h.live && h.armed && t > (busy ? TAKEOVER : TRIGGER_DEAD)) {
        h.live = true;
        ev.push('drive');
      }
      if (h.live) {
        if (side === 'right') fwd = triggerThrottle(t);
        else rev = triggerThrottle(t);
      }
    }
    // both pulled: the brakes
    out.throttle = pulled === 2 ? 0 : fwd - rev;

    // ---- A and B, held: undo and restart. Not on a hand that holds the wheel.
    if (!io.right || R.holding) cancelHold();
    else {
      if (hold.which && !(hold.which === 'undo' ? io.right.ax : io.right.by)) cancelHold();
      if (!hold.which) {
        if (R.axEdge) hold.which = 'undo';
        else if (R.byEdge) hold.which = 'restart';
      } else if (!hold.done) {
        hold.t += dt;
        if (hold.t >= HOLD_MS) {
          hold.done = true;
          ev.push(hold.which);
          pulsesFor('hold', 'right', out.pulses);
        }
      }
    }
    out.holdFor = hold.which;
    out.hold = hold.which ? (hold.done ? 1 : hold.t / HOLD_MS) : 0;

    // ---- X: stops what runs by itself; with the car at rest and no trigger pulled, solves or watches
    if (io.left && L.axEdge && !L.holding && now >= xUntil) {
      const released = (!io.left || io.left.trigger < TRIGGER_DEAD) && (!io.right || io.right.trigger < TRIGGER_DEAD);
      const act = busy ? 'stop' : io.rest && released ? 'solveOrWatch' : '';
      if (act) {
        ev.push(act);
        xUntil = now + X_PAUSE_MS;
      }
    }

    watchTone(io, true);
    return out;
  }

  return { out, start, stop, update, release, showCard, blur };
}

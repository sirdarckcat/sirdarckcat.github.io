// Web MIDI input: the keys of every connected MIDI keyboard, reported as they go down and up.
//
// Nothing is asked of the browser until openMidiInput() is called, since asking shows a
// permission prompt. A browser without Web MIDI and a refused permission are ordinary outcomes,
// reported through onState, never thrown.

const STATUS_KIND = 0xf0; // the high four bits of a status byte say what the message is, the low four its channel
const NOTE_OFF = 0x80;
const NOTE_ON = 0x90;
const NOTE_MESSAGE_BYTES = 3; // status, key, velocity
const FULL_VELOCITY = 127;
const UNNAMED_INPUT = 'MIDI input';
// The names a refusal comes under: the user's or the browser's own no, and a permissions policy
// that keeps MIDI from the page (which is also what older browsers called the user's no).
const REFUSALS = ['NotAllowedError', 'SecurityError'];

const nowSeconds = () => performance.now() / 1000;

// A port's promise may reject (the device is busy, or already gone): there is nothing to do about it.
function quietly(promise) {
  if (promise && typeof promise.catch === 'function') promise.catch(() => {});
}

/**
 * Opens every MIDI input the browser knows and reports the keys played on them.
 *
 * @param {object} [handlers]
 * @param {(midi: number, velocity: number, isOn: boolean, timeSeconds: number) => void} [handlers.onNote]
 *   called for every key that goes down (`isOn` true, `velocity` above 0 and up to 1) or comes
 *   up (`isOn` false, `velocity` 0), on any input and any channel. A note-on message with
 *   velocity 0 is a key coming up, as MIDI has it. `timeSeconds` is when the message was
 *   received: on the clock of `performance.now()` (seconds since the page's time origin), which
 *   is not the clock of an AudioContext, unless `clock` gives another. Every other kind of
 *   message (pedals, wheels, timing clock, system exclusive) is ignored.
 * @param {(state: { supported: boolean, granted: boolean, inputs: string[] }) => void} [handlers.onState]
 *   called once when the outcome of asking is known, and again whenever the list of connected
 *   inputs changes (a keyboard plugged in or removed). `supported` is false when MIDI cannot be
 *   had here at all: the browser has no Web MIDI (as on a page that is not served securely), or
 *   the platform under it has none or could not start it. `granted` is false when access was
 *   refused, by the user or by a permissions policy. `inputs` holds the names of the connected
 *   inputs.
 * @param {() => number} [handlers.clock]  reads, in seconds, the clock `timeSeconds` is wanted on,
 *   for instance `() => audioContext.currentTime`. It is read when a message is handled, and the
 *   time the message has waited since it was received is taken off the reading.
 * @returns {Promise<{ close: () => void }>} resolves once the outcome is known, never rejects.
 *   `close()` stops listening on every input and to changes of the device list; from the moment
 *   it is called no handler is called again. It may be called more than once, and is there
 *   (doing nothing) when access was not granted.
 *
 * Inputs connected later are listened to as they appear. When an input goes away with keys still
 * down, those keys are reported as released, so that no note is left hanging.
 */
export async function openMidiInput({ onNote, onState, clock } = {}) {
  let closed = false;
  const note = (...args) => {
    if (!closed && typeof onNote === 'function') onNote(...args);
  };
  const state = (value) => {
    if (!closed && typeof onState === 'function') onState(value);
  };
  const inert = { close() {} };
  const hasClock = typeof clock === 'function';
  const present = () => (hasClock ? clock() : nowSeconds());
  // When a message was received. The browser stamps it in milliseconds on the clock of
  // performance.now(); one that carries no stamp is taken as received now.
  function receivedAt(event) {
    if (!(event.timeStamp > 0)) return present();
    const stamped = event.timeStamp / 1000;
    if (!hasClock) return stamped;
    // a stamp ahead of the page's clock (the two are read apart) is no reason to tell the future
    return clock() - Math.max(0, nowSeconds() - stamped);
  }

  const nav = globalThis.navigator;
  if (!nav || typeof nav.requestMIDIAccess !== 'function') {
    state({ supported: false, granted: false, inputs: [] });
    return inert;
  }
  let access;
  try {
    // no system exclusive: note messages are all this needs, and the prompt asks for less
    access = await nav.requestMIDIAccess({ sysex: false });
  } catch (error) {
    // Where access is refused, there is MIDI to be had. Any other failure is no matter of
    // permission: the browser has the API, but the platform under it has no MIDI or could not
    // start it.
    const refused = Boolean(error) && REFUSALS.includes(error.name);
    state({ supported: refused, granted: false, inputs: [] });
    return inert;
  }

  const listening = new Map(); // input -> { listener, down: the keys held on it }
  let reported = null; // the list of names last passed to onState, as JSON

  function listen(input) {
    const down = new Set();
    const listener = (event) => {
      const data = event.data;
      if (!data || data.length < NOTE_MESSAGE_BYTES) return;
      const kind = data[0] & STATUS_KIND;
      if (kind !== NOTE_ON && kind !== NOTE_OFF) return;
      const [, midi, velocity] = data;
      const isOn = kind === NOTE_ON && velocity > 0;
      if (isOn) down.add(midi);
      else down.delete(midi);
      note(midi, isOn ? velocity / FULL_VELOCITY : 0, isOn, receivedAt(event));
    };
    listening.set(input, { listener, down });
    input.addEventListener('midimessage', listener);
    // A port delivers nothing until it is open, and only assigning onmidimessage opens one unasked.
    quietly(input.open());
  }

  // Stops listening to an input; returns the keys that were down on it.
  function forget(input) {
    const { listener, down } = listening.get(input);
    listening.delete(input);
    input.removeEventListener('midimessage', listener);
    return [...down];
  }

  // Brings the listeners in line with the inputs that are connected now, and says so when the
  // list has changed. Runs on every state change of any port, most of which change nothing here.
  // All the bookkeeping comes before the first handler is called: a handler may call close().
  function sync() {
    const connected = [...access.inputs.values()].filter((input) => input.state !== 'disconnected');
    for (const input of connected) if (!listening.has(input)) listen(input);
    const gone = [...listening.keys()].filter((input) => !connected.includes(input));
    const hanging = gone.flatMap(forget);
    const inputs = connected.map((input) => input.name || input.manufacturer || UNNAMED_INPUT);
    const list = JSON.stringify(inputs);
    const changed = list !== reported;
    reported = list;

    const time = present();
    for (const midi of hanging) note(midi, 0, false, time);
    if (changed) state({ supported: true, granted: true, inputs });
  }

  access.addEventListener('statechange', sync);
  sync();

  return {
    close() {
      closed = true;
      access.removeEventListener('statechange', sync);
      for (const input of [...listening.keys()]) {
        forget(input);
        quietly(input.close());
      }
    },
  };
}

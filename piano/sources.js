// The three ways notes reach the app, behind one small interface: the microphone (mic.js and the engine behind
// it), a MIDI keyboard (midi-in.js into matcher.js) and the keys on the screen ('key' actions into matcher.js).
//
//   source = { kind, start(), stop(), pause(), resume(), setTarget(target), setOptions(options), getProfile(), state }
//   events out: onEvent(event)   the protocol of the engine and the matcher: match, wrong, unclear, progress, hear
//   state out:  onState(state)   { status, error, warnings, device }, a new frozen object whenever one of them changes
//
// One clock for all of them and for the practice session: the audio context's. The microphone's events are
// stamped on it by mic.js; MIDI messages and screen keys are stamped by reading it. From every source a `match`
// or `wrong` event carries `onsetTime`, when the key was struck, and `time`, when the event was handed over, so
// that the difference is how late the news is.
//
// The exact sources send `hear` events too, made up from the keys that are down, so that the page shows "what the
// app hears" the same way whichever source is in use.

import { createNoteMatcher } from './matcher.js';
import { createMicInput as realMicInput } from './mic.js';
import { openMidiInput as realMidiInput } from './midi-in.js';
import { midiTrouble, noKeyboardWarning } from './words.js';

const NO_WARNINGS = Object.freeze([]);
const OFF = Object.freeze({ status: 'off', error: null, warnings: NO_WARNINGS, device: '' });
const DEFAULT_VELOCITY = 0.7; // of a screen key that does not say how hard it was struck: the synth's own default
// The level a `hear` event made up from keys reports for a key struck at full velocity, in dBFS. Only there so
// that a level meter moves; nothing depends on it.
const FULL_LEVEL = -12;
const SILENCE = -120;

const sameList = (a, b) => a.length === b.length && a.every((item, i) => item === b[i]);

// Holds a source's state and tells the page when it has changed.
function createReporter(onState) {
  let state = OFF;
  return {
    get state() {
      return state;
    },
    set(patch) {
      const next = { ...state, ...patch };
      const same = next.status === state.status && next.error === state.error && next.device === state.device;
      if (same && sameList(next.warnings, state.warnings)) return;
      state = Object.freeze(next);
      onState(state);
    },
  };
}

// What a MIDI keyboard and the screen keys have in common: keys that go down and up at known times, judged by
// the exact matcher.
function createNoteSource({ kind, clock, octaves, onEvent, onNote, report }) {
  const matcher = createNoteMatcher({ octaveTolerant: Boolean(octaves) });
  const down = new Map(); // key -> velocity, for the picture of what is heard
  let paused = false;

  function hear(time) {
    const notes = [...down].map(([midi, strength]) => ({ midi, strength })).sort((a, b) => b.strength - a.strength || a.midi - b.midi);
    const level = notes.length ? Math.round(FULL_LEVEL + 20 * Math.log10(Math.max(notes[0].strength, 0.01))) : SILENCE;
    onEvent({ type: 'hear', time, level, notes });
  }

  return {
    kind,
    // A key went down or came up. `time` is on the page's clock; left out, the clock is read.
    note(midi, velocity, isOn, time) {
      if (!Number.isInteger(midi) || midi < 0 || midi > 127) return;
      const at = Number.isFinite(time) ? time : clock();
      const strength = isOn ? Math.min(1, velocity > 0 ? velocity : DEFAULT_VELOCITY) : 0;
      if (isOn) down.set(midi, strength);
      else if (!down.delete(midi)) return; // a release without a strike says nothing
      if (onNote) onNote(midi, strength, isOn, at);
      hear(at);
      if (paused) return;
      // The matcher stamps what it finds with the moment of the strike. To whoever listens, an event's `time` is
      // when it was reported and `onsetTime` when the key was struck: a MIDI message can sit behind a busy page
      // for tens of milliseconds, and the session takes exactly that wait off the timing of the strike.
      const reported = Math.max(at, clock());
      for (const event of isOn ? matcher.noteOn(midi, at) : matcher.noteOff(midi, at)) {
        onEvent(Number.isFinite(event.onsetTime) ? { ...event, time: Math.max(event.onsetTime, reported) } : event);
      }
    },
    pause() {
      if (paused) return;
      paused = true;
      if (report.state.status === 'listening') report.set({ status: 'paused' });
    },
    resume() {
      if (!paused) return;
      paused = false;
      matcher.reset(); // what was struck during the pause counts for nothing
      if (report.state.status === 'paused') report.set({ status: 'listening' });
    },
    // The status to show once the source is up, the pause taken into account.
    up: () => (paused ? 'paused' : 'listening'),
    // Every key comes up: the device went away, or the source was stopped with keys down.
    release() {
      const at = clock();
      for (const midi of [...down.keys()]) {
        down.delete(midi);
        if (onNote) onNote(midi, 0, false, at);
      }
      matcher.reset();
    },
    setTarget: (target) => matcher.setTarget(target || null),
    setOptions(options) {
      if (options && typeof options.octaveTolerant === 'boolean') matcher.setOptions({ octaveTolerant: options.octaveTolerant });
    },
    getProfile: () => Promise.resolve(null),
  };
}

/**
 * The keys on the screen (and the letter rows of a computer keyboard) as a source of notes.
 *
 * @param {object} options
 * @param {() => number} options.clock  reads the page's clock, in seconds (the audio context's)
 * @param {boolean} [options.octaves=false]  accept the right note in another octave
 * @param {(event: object) => void} options.onEvent  receives match, wrong, progress and hear events
 * @param {(state: object) => void} options.onState  receives the state whenever it changes
 * @param {(midi: number, velocity: number, isOn: boolean, time: number) => void} [options.onNote]  every key as it
 *   goes down and comes up, for sounding it
 * @returns {object} a source (see the top of this file) with one method more:
 *   `key(midi, down, velocity)` reports a key of the screen going down or coming up; `velocity` (0 to 1) may be
 *   left out. `start()` resolves at once with the state, status 'listening': there is nothing to ask for.
 *   `pause()` stops judging what is played (the keys still sound) and `resume()` takes it up with nothing counted.
 *   `getProfile()` resolves with null.
 */
export function createKeysSource({ clock, octaves = false, onEvent, onState, onNote }) {
  const report = createReporter(onState);
  const notes = createNoteSource({ kind: 'keys', clock, octaves, onEvent, onNote, report });
  return {
    kind: 'keys',
    start() {
      report.set({ status: notes.up(), error: null });
      return Promise.resolve(report.state);
    },
    stop() {
      notes.release();
      report.set(OFF);
    },
    key(midi, isDown, velocity) {
      if (report.state.status === 'off') return;
      notes.note(midi, velocity, Boolean(isDown), clock());
    },
    pause: notes.pause,
    resume: notes.resume,
    setTarget: notes.setTarget,
    setOptions: notes.setOptions,
    getProfile: notes.getProfile,
    get state() {
      return report.state;
    },
  };
}

/**
 * A MIDI keyboard as a source of notes.
 *
 * @param {object} options
 * @param {() => number} options.clock  reads the page's clock, in seconds (the audio context's)
 * @param {boolean} [options.octaves=false]
 * @param {(event: object) => void} options.onEvent
 * @param {(state: object) => void} options.onState
 * @param {(midi: number, velocity: number, isOn: boolean, time: number) => void} [options.onNote]
 * @param {Function} [options.openMidiInput]  for tests: a stand-in for midi-in.js's openMidiInput
 * @returns {object} a source. `start()` asks the browser for its MIDI inputs (which may show a prompt) and
 *   resolves with the state once the answer is known: status 'listening' with the names of the keyboards in
 *   `device` (and the warning 'no-midi-keyboard' while none is connected: one plugged in later is used at once),
 *   or status 'error' with `error.code` 'midi-unsupported' (this browser has no Web MIDI) or 'midi-refused'.
 *   It never rejects. `stop()` lets go of the inputs.
 */
export function createMidiSource({ clock, octaves = false, onEvent, onState, onNote, openMidiInput = realMidiInput }) {
  const report = createReporter(onState);
  const notes = createNoteSource({ kind: 'midi', clock, octaves, onEvent, onNote, report });
  let run = 0; // numbers the starts, so that an answer that comes after stop() is not taken for the present one
  let handle = null;
  let starting = null;

  function onMidiState(mine, midi) {
    if (mine !== run) return;
    if (!midi.supported || !midi.granted) {
      const error = midiTrouble(midi.supported ? 'midi-refused' : 'midi-unsupported');
      report.set({ status: 'error', error, warnings: NO_WARNINGS, device: '' });
      return;
    }
    const inputs = Array.isArray(midi.inputs) ? midi.inputs : [];
    const warnings = inputs.length ? NO_WARNINGS : [noKeyboardWarning()];
    report.set({ status: notes.up(), error: null, device: inputs.join(', '), warnings });
  }

  return {
    kind: 'midi',
    start() {
      if (starting) return starting;
      if (handle) return Promise.resolve(report.state);
      const mine = ++run;
      report.set({ status: 'starting', error: null });
      const onNote = (midi, velocity, isOn, time) => mine === run && notes.note(midi, velocity, isOn, time);
      const opened = Promise.resolve()
        .then(() => openMidiInput({ onNote, onState: (midi) => onMidiState(mine, midi), clock }))
        .catch(() => {
          onMidiState(mine, { supported: false, granted: false, inputs: [] });
          return null;
        });
      starting = opened.then((opening) => {
        // Stopped meanwhile, or refused: nothing is held, and a later start() asks again.
        if (mine !== run || report.state.status === 'error') {
          if (opening) opening.close();
          if (mine === run) starting = null;
          return report.state;
        }
        starting = null;
        handle = opening;
        return report.state;
      });
      return starting;
    },
    stop() {
      run += 1;
      starting = null;
      if (handle) handle.close();
      handle = null;
      notes.release();
      report.set(OFF);
    },
    pause: notes.pause,
    resume: notes.resume,
    setTarget: notes.setTarget,
    setOptions: notes.setOptions,
    getProfile: notes.getProfile,
    get state() {
      return report.state;
    },
  };
}

// `target` with some of its properties replaced. Its methods are called on the target itself: the browser's own
// objects refuse to be called on anything else.
function standingFor(target, replaced) {
  return new Proxy(target, {
    get(real, name) {
      if (Object.hasOwn(replaced, name)) return replaced[name];
      const value = real[name];
      return typeof value === 'function' ? value.bind(real) : value;
    },
  });
}

const STATUS_OF_MIC = {
  idle: 'off', starting: 'starting', listening: 'listening', paused: 'paused', recovering: 'recovering', error: 'error',
};

/**
 * The microphone as a source of notes: mic.js and the engine behind it.
 *
 * @param {object} options
 * @param {AudioContext} options.audioContext  the page's one context, made inside the tap that starts this
 * @param {boolean} [options.octaves=false]
 * @param {object | null} [options.profile]  what the engine's getProfile() returned on an earlier visit
 * @param {(event: object) => void} options.onEvent  the engine's events, with their times on the context's clock
 * @param {(state: object) => void} options.onState
 * @param {Function} [options.createMicInput]  for tests: a stand-in for mic.js's createMicInput
 * @param {object} [options.urls]  for tests: mic.js's own `urls` (another engine file)
 * @param {object} [options.env]  for tests: mic.js's own `env` (navigator.mediaDevices.getUserMedia, Worker ...)
 * @returns {object} a source with three things more:
 *   `start()` MUST be called from a tap: it asks for the microphone before it first waits. It resolves with the
 *   state reached, 'listening' or 'error' (`error` is mic.js's: code, message, hint, detail), and never rejects.
 *   `getProfile()` resolves with the engine's profile, or null.
 *   `devices()` resolves with the microphones there are to choose from, `[{ id, label, selected }]`: empty when
 *   the browser names fewer than two (it names none before the microphone was allowed).
 *   `choose(id)` picks one of them for every stream asked for from now on; the caller restarts the source.
 */
export function createMicSource(options) {
  const { audioContext, octaves = false, profile = null, onEvent, onState, createMicInput = realMicInput, urls, env } = options;
  const report = createReporter(onState);
  const lookup = (name) => (env && name in env ? env[name] : globalThis[name]);
  const media = () => (lookup('navigator') || {}).mediaDevices;
  let chosen = ''; // the device the player picked; '' leaves the choice to the browser

  // mic.js asks for "the microphone". Which one that is, is the player's to say: the request passes through here
  // and takes the chosen device along, as a wish and not a demand, so that a device that has gone is no error.
  // Everything else mic.js may ever read from the navigator is the browser's own, untouched.
  function navigatorForMic() {
    const real = lookup('navigator');
    const devices = real && real.mediaDevices;
    if (!devices || typeof devices.getUserMedia !== 'function') return real;
    const getUserMedia = (constraints) => {
      const audio = constraints && typeof constraints.audio === 'object' ? constraints.audio : {};
      return devices.getUserMedia(chosen ? { ...constraints, audio: { ...audio, deviceId: chosen } } : constraints);
    };
    return standingFor(real, { mediaDevices: standingFor(devices, { getUserMedia }) });
  }

  const mic = createMicInput({
    onEvent,
    onState: (state) => {
      const status = STATUS_OF_MIC[state.status] || 'off';
      report.set({ status, error: state.error, warnings: state.warnings, device: state.deviceLabel || '' });
    },
    audioContext,
    engineOptions: { octaveTolerant: Boolean(octaves), profile: profile || null },
    urls: urls || {},
    env: { ...(env || {}), navigator: navigatorForMic() },
  });

  return {
    kind: 'mic',
    start: () => mic.start().then(() => report.state),
    stop: () => mic.stop(),
    pause: () => mic.pause(),
    resume: () => mic.resume(),
    setTarget: (target) => mic.setTarget(target || null),
    setOptions(next) {
      if (next && typeof next.octaveTolerant === 'boolean') mic.setOptions({ octaveTolerant: next.octaveTolerant });
    },
    getProfile: () => Promise.resolve(mic.getProfile()).catch(() => null),
    async devices() {
      try {
        const all = await media().enumerateDevices();
        // 'communications' is a second name some systems give to one of the microphones already in the list.
        const named = (device) => device.kind === 'audioinput' && device.deviceId && device.label;
        const inputs = all.filter((device) => named(device) && device.deviceId !== 'communications');
        if (inputs.length < 2) return [];
        const current =
          inputs.find((device) => device.deviceId === chosen) ||
          inputs.find((device) => device.label === report.state.device) ||
          inputs.find((device) => device.deviceId === 'default') ||
          inputs[0];
        return inputs.map((device) => ({ id: device.deviceId, label: device.label, selected: device === current }));
      } catch {
        return []; // no list, no choice
      }
    },
    choose(id) {
      chosen = typeof id === 'string' ? id : '';
    },
    get state() {
      return report.state;
    },
  };
}

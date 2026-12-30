// The three ways notes reach the app, behind one small interface: the microphone (mic.js and the engine behind
// it), a MIDI keyboard (midi-in.js into matcher.js) and the keys on the screen ('key' actions into matcher.js).
//
//   source = { kind, start(), stop(), pause(), resume(), setTarget(target), setOptions(options), record(on), getProfile(), state }
//   events out: onEvent(event)   the protocol of the engine and the matcher: match, wrong, unclear, progress, hear
//   state out:  onState(state)   { status, error, warnings, device }, a new frozen object whenever one of them changes
//
// What is played can be kept, to be heard again. The exact sources tell every key and the pedal as they go down and up
// (onNote, onPedal), always. The microphone gives its sound (onTape), and only while record(true) is on.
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
    record() {}, // what is played is told by onNote as it is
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
    record: notes.record,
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
 * @param {(isDown: boolean, time: number) => void} [options.onPedal]  the sustain pedal, as it goes down and comes up
 * @param {Function} [options.openMidiInput]  for tests: a stand-in for midi-in.js's openMidiInput
 * @returns {object} a source. `start()` asks the browser for its MIDI inputs (which may show a prompt) and
 *   resolves with the state once the answer is known: status 'listening' with the names of the keyboards in
 *   `device` (and the warning 'no-midi-keyboard' while none is connected: one plugged in later is used at once),
 *   or status 'error' with `error.code` 'midi-unsupported' (this browser has no Web MIDI) or 'midi-refused'.
 *   It never rejects. `stop()` lets go of the inputs; keys and a pedal that are still down come up.
 */
export function createMidiSource({ clock, octaves = false, onEvent, onState, onNote, onPedal, openMidiInput = realMidiInput }) {
  const report = createReporter(onState);
  const notes = createNoteSource({ kind: 'midi', clock, octaves, onEvent, onNote, report });
  let run = 0; // numbers the starts, so that an answer that comes after stop() is not taken for the present one
  let handle = null;
  let starting = null;
  let pedalDown = false;

  function pedal(isDown, time) {
    pedalDown = isDown;
    if (onPedal) onPedal(isDown, time);
  }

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
      const handlers = {
        onNote: (midi, velocity, isOn, time) => mine === run && notes.note(midi, velocity, isOn, time),
        onPedal: (isDown, time) => mine === run && pedal(isDown, time),
        onState: (midi) => onMidiState(mine, midi),
        clock,
      };
      const opened = Promise.resolve()
        .then(() => openMidiInput(handlers))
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
      if (pedalDown) pedal(false, clock());
      report.set(OFF);
    },
    pause: notes.pause,
    resume: notes.resume,
    setTarget: notes.setTarget,
    setOptions: notes.setOptions,
    record: notes.record,
    getProfile: notes.getProfile,
    get state() {
      return report.state;
    },
  };
}

const STATUS_OF_MIC = {
  idle: 'off', starting: 'starting', listening: 'listening', paused: 'paused', recovering: 'recovering', error: 'error',
};

// Which of mic.js's warnings are passed on: all, but 'blocks-lost' only when it is about something the player misses. mic.js
// counts every hole in the sound and warns for ten seconds after each; to the player that says that other apps keep the
// machine too busy. Two kinds of holes are not of that kind, and cost nothing:
// - The one that is counted when the system gives the microphone back, after a call or once the page is on the screen again.
//   As long as that lasted 'interrupted' was up, and there is no more to tell.
// - One that falls into a time in which nothing is judged, because play is paused or has not begun.
// To be asked at every state of mic.js; `judging`: whether the engine has a target.
function createLossRule() {
  let counted = 0; // the holes there have been
  let expected = 0; // those to come because the microphone was given back
  let held = false; // the system has the microphone
  let missed = false; // one of the holes that the warning is about matters
  return ({ status, warnings, lostBlocks = 0 }, judging) => {
    const has = (code) => warnings.some((warning) => warning.code === code);
    if (status === 'starting') expected = 0;
    if (held && !has('interrupted') && status !== 'paused') expected += 1; // while it is paused mic.js counts none
    held = has('interrupted');
    const holes = Math.max(0, lostBlocks - counted);
    const excused = Math.min(holes, expected);
    counted = lostBlocks;
    expected -= excused;
    // The warning comes a moment before the count that belongs to it.
    const warned = has('blocks-lost');
    missed = warned && (missed || (judging && holes > excused));
    return warned && !missed ? Object.freeze(warnings.filter((warning) => warning.code !== 'blocks-lost')) : warnings;
  };
}

/**
 * The microphone as a source of notes: mic.js and the engine behind it.
 *
 * @param {object} options
 * @param {AudioContext} options.audioContext  the page's one context, made inside the tap that starts this
 * @param {boolean} [options.octaves=false]
 * @param {object | null} [options.profile]  what the engine's getProfile() returned on an earlier visit
 * @param {(event: object) => void} options.onEvent  the engine's events, with their times on the context's clock
 * @param {(state: object) => void} options.onState
 * @param {(chunk: import('./tape.js').TapeChunk) => void} [options.onTape]  the sound, a second or so at a time, while
 *   `record(true)` is on. Its frames are the context's
 * @param {Function} [options.createMicInput]  for tests: a stand-in for mic.js's createMicInput
 * @param {object} [options.urls]  for tests: mic.js's own `urls` (another engine file)
 * @param {object} [options.env]  for tests: mic.js's own `env` (navigator.mediaDevices.getUserMedia, Worker ...)
 * @returns {object} a source with four things more:
 *   `start()` MUST be called from a tap: it asks for the microphone before it first waits. It resolves with the
 *   state reached, 'listening' or 'error' (`error` is mic.js's: code, message, hint, detail), and never rejects.
 *   `getProfile()` resolves with the engine's profile, or null.
 *   `record(on)` has the sound written down from now on, or no longer (what is begun still comes). It is remembered over
 *   stop() and start(). Up to a second of the last sound can be lost with stop().
 *   `devices()` resolves with the microphones there are to choose from, `[{ id, label, selected }]`: empty when
 *   the browser names fewer than two (it names none before the microphone was allowed). `selected` is the one in
 *   use, which is not the one picked when that has gone.
 *   `choose(id)` picks one of them for every stream asked for from now on; the caller restarts the source.
 */
export function createMicSource(options) {
  const { audioContext, octaves = false, profile = null, onEvent, onState, onTape, createMicInput = realMicInput, urls, env } = options;
  const report = createReporter(onState);
  const warningsOf = createLossRule();
  let target = null;
  const mic = createMicInput({
    onEvent,
    onState: (state) => {
      const status = STATUS_OF_MIC[state.status] || 'off';
      report.set({ status, error: state.error, warnings: warningsOf(state, target !== null), device: state.deviceLabel || '' });
    },
    onTape,
    audioContext,
    engineOptions: { octaveTolerant: Boolean(octaves), profile: profile || null },
    urls: urls || {},
    env: env || {},
  });

  return {
    kind: 'mic',
    start: () => mic.start().then(() => report.state),
    stop: () => mic.stop(),
    pause: () => mic.pause(),
    resume: () => mic.resume(),
    setTarget(next) {
      target = next || null;
      mic.setTarget(target);
    },
    setOptions(next) {
      if (next && typeof next.octaveTolerant === 'boolean') mic.setOptions({ octaveTolerant: next.octaveTolerant });
    },
    record: (on) => mic.record(on),
    getProfile: () => Promise.resolve(mic.getProfile()).catch(() => null),
    async devices() {
      try {
        const { navigator } = env && 'navigator' in env ? env : globalThis;
        const all = await navigator.mediaDevices.enumerateDevices();
        // 'communications' is a second name some systems give to one of the microphones already in the list.
        const named = (device) => device.kind === 'audioinput' && device.deviceId && device.label;
        const inputs = all.filter((device) => named(device) && device.deviceId !== 'communications');
        if (inputs.length < 2) return [];
        const current =
          inputs.find((device) => device.deviceId === mic.state.deviceId) ||
          inputs.find((device) => device.label === report.state.device) ||
          inputs.find((device) => device.deviceId === 'default') ||
          inputs[0];
        return inputs.map((device) => ({ id: device.deviceId, label: device.label, selected: device === current }));
      } catch {
        return []; // no list, no choice
      }
    },
    choose: (id) => mic.setDevice(id),
    get state() {
      return report.state;
    },
  };
}

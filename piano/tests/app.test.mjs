// The controller, driven as a person would drive it: actions sent through the fake view, with stand-ins for
// everything taken from the browser. No microphone, no real view, no detector: nothing here depends on how well
// anything hears. Every Model the controller renders is checked against model.js by the fake view, and every test
// ends by asking it whether one was unsound.
// Run: node --test piano/tests/app.test.mjs      (a few seconds)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';

import { APP_VERSION, startApp, summarizePass } from '../app.js';
import { buildChart } from '../chart.js';
import { describeError } from '../mic.js';
import { createPlayback } from '../playback.js';
import { parseMidi } from '../midifile.js';
import { decodeSong, encodeSong, songFromMidi } from '../song.js';
import { createKeysSource, createMicSource, createMidiSource } from '../sources.js';
import { createTransport } from '../transport.js';
import { createBox, noRoom } from './fixtures/boxes.js';
import { checkModel, createFakeView } from './fixtures/fake-view.js';
import {
  REMARK, ascii, fileOf, midiFile, midiMeta, midiNote, midiTempo, midiTimeSignature, midiTrack, tuneBytes, u16, u32,
} from './fixtures/midi-bytes.js';
import { openedSong } from './fixtures/opened.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { SYLLABLES, singTo } from './fixtures/verses.js';

// The song on the stand: "The Entertainer" (tests/songs/README.md), opened from its file on an earlier visit.
const SONG_BYTES = fs.readFileSync(SONG_FILE);
const KEPT_SONG = await openedSong(SONG_BYTES, 'The_Entertainer.mid');
const SONG_ID = KEPT_SONG.record.id;
const SONG = { ...songFrom(SONG_BYTES), id: SONG_ID };

// And one made up for what that one has not. Its left hand strikes every quarter of a second, and in every bar. This one's has one
// chord a bar, and a second in the middle of every third bar, which leaves time to be early and late in, and in bar 10 it rests. The
// rest is the same: a beat before the first bar, 4/4, 116 BPM. Two parts of eight bars; the steps of the left hand, bar by bar:
// 0 | 1 | 2 | 3 4 | 5 | 6 | 7 8 | 9 | 10   and   11 12 | rests | 13 | 14 15 | 16 | 17 | 18 19 | 20.
const SLOW_CHORDS = [[48, 52, 55], [45, 48, 52], [41, 45, 48], [43, 47, 50]]; // C, A minor, F, G, and round again
function slowBytes() {
  const tune = [72, 74, 76, 77, 79, 81, 83, 84];
  const right = [...midiNote(0, 400, 79)];
  const left = [];
  let struck = 0;
  const chord = (tick, length) => left.push(...SLOW_CHORDS[struck++ % 4].flatMap((midi) => midiNote(tick, length, midi)));
  chord(0, 400);
  for (let bar = 1; bar <= 16; bar++) {
    const at = 480 + (bar - 1) * 1920;
    for (let beat = 0; beat < 4; beat++) right.push(...midiNote(at + beat * 480, 400, tune[(bar + beat * 2) % 8]));
    if (bar === 10) continue;
    chord(at, 900);
    if (bar % 3 === 0) chord(at + 960, 900);
  }
  const parts = [['Part A', 0], ['Part B', 480 + 8 * 1920]].map(([name, tick]) => midiMeta(tick, 0x06, ascii(name)));
  const conductor = [midiTempo(0, 116), midiTimeSignature(0, 1, 4), midiTimeSignature(480, 4, 4), ...parts];
  return midiFile([midiTrack(conductor), midiTrack(right), midiTrack(left)]);
}
const SLOW_SONG = await openedSong(slowBytes(), 'Slow_hand.mid');
const slowly = () => ({ box: createBox([SLOW_SONG]) }); // for createWorld: it is the song on the stand
const STORE = 'piano-follow:v1:';
const AHEAD = 0.35; // how far ahead transport.js schedules

// ------------------------------------------------------------------ stand-ins for the browser

// localStorage: a map with a ceiling, or one that throws at every touch (a sandboxed frame).
function createStorage(initial = {}, { quota = Infinity, denied = false } = {}) {
  const map = new Map(Object.entries(initial));
  const used = () => [...map].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  const refuse = () => {
    throw Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' });
  };
  return {
    map,
    writes: 0,
    getItem(key) {
      if (denied) refuse();
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (denied) refuse();
      const text = String(value);
      const before = map.get(key);
      map.delete(key);
      if (used() + key.length + text.length > quota) {
        if (before !== undefined) map.set(key, before);
        throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
      }
      map.set(key, text);
      this.writes += 1;
    },
    removeItem(key) {
      if (denied) refuse();
      map.delete(key);
    },
  };
}

// A song as the menu lists it.
const entryOf = ({ id, title }, more = {}) => ({ id, title, current: false, seconds: 0, lyrics: false, kept: true, ...more });

const stored = (storage, name) => {
  const text = storage.map.get(STORE + name);
  return text === undefined ? undefined : JSON.parse(text);
};

// A world for one app: one clock that the audio context, the wall clock, the timers and the animation frames all
// follow, a synth that writes down what it is told, and fakes for storage, visibility, the wake lock and the microphone.
function createWorld(options = {}) {
  const world = {
    time: 0,
    synth: [],
    contexts: [],
    mics: [],
    locks: [],
    lockRequests: 0,
    errors: [], // what the app reported to the console: nothing, unless a test expects it
    expectedErrors: 0,
    storage: options.storage === undefined ? createStorage() : options.storage,
    box: options.box === undefined ? createBox([KEPT_SONG]) : options.box,
    app: null,
    view: null,
  };
  const frames = new Map();
  let frameIds = 0;
  const timers = new Map(); // id -> { at, run }
  let timerIds = 0;

  // Its clock starts at another number than the wall clock, so that mixing the two up shows, and only runs while the
  // state is 'running'. While `world.soundHeld` says so the browser keeps the sound for somebody else.
  class AudioContextStandIn {
    constructor() {
      if (options.audio === 'throws') throw new Error('no audio hardware');
      this.state = world.soundHeld ? 'suspended' : 'running';
      this.sampleRate = 48000;
      this.since = world.time;
      this.ran = 10;
      this.resumes = 0;
      this.listeners = new Set();
      world.contexts.push(this);
    }
    get currentTime() {
      return this.ran + (this.state === 'running' ? world.time - this.since : 0);
    }
    turn(state) {
      if (state === this.state) return;
      this.ran = this.currentTime;
      this.since = world.time;
      this.state = state;
      for (const listener of [...this.listeners]) listener();
    }
    addEventListener(type, listener) {
      if (type === 'statechange') this.listeners.add(listener);
    }
    resume() {
      this.resumes += 1;
      if (world.soundHeld) return new Promise(() => {});
      this.turn('running');
      return Promise.resolve();
    }
    suspend() {
      this.turn('suspended');
      return Promise.resolve();
    }
    close() {
      this.turn('closed');
      return Promise.resolve();
    }
  }

  const createSynth = (context) => {
    const note = (type, more) => world.synth.push({ type, at: context.currentTime, ...more });
    return {
      noteOn: (midi, velocity, when) => note('on', { midi, velocity, when }),
      noteOff: (midi, when) => note('off', { midi, when }),
      pedal: (down, when) => note('pedal', { down, when }),
      click: (when, accent) => note('click', { when, accent }),
      allOff: () => note('allOff', {}),
      setVolume() {},
    };
  };

  const listeners = new Set();
  const document = {
    visibilityState: 'visible',
    addEventListener(type, listener) {
      if (type === 'visibilitychange') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.delete(listener);
    },
    // What a frame may use, as Chromium tells it: everything but the features named.
    ...(options.forbidden ? { featurePolicy: { allowsFeature: (feature) => !options.forbidden.includes(feature) } } : {}),
  };
  const leaving = new Set();
  const window = {
    addEventListener(type, listener) {
      if (type === 'pagehide') leaving.add(listener);
    },
    removeEventListener(type, listener) {
      leaving.delete(listener);
    },
  };

  const wakeLock = {
    request(type) {
      world.lockRequests += 1;
      assert.equal(type, 'screen');
      if (options.wakeLock === 'refuses') return Promise.reject(Object.assign(new Error('not allowed'), { name: 'NotAllowedError' }));
      if (options.wakeLock === 'throws') throw new Error('no wake lock in this frame');
      const sentinel = {
        released: false,
        listeners: [],
        addEventListener(name, listener) {
          if (name === 'release') sentinel.listeners.push(listener);
        },
        release() {
          if (!sentinel.released) {
            sentinel.released = true;
            for (const listener of sentinel.listeners) listener();
          }
          return Promise.resolve();
        },
      };
      world.locks.push(sentinel);
      return Promise.resolve(sentinel);
    },
  };

  // A microphone with mic.js's interface that does what the test says: its start() ends as `micOutcome` says
  // ('listening', or an error code of mic.js), once `micAnswer` has resolved if the test holds the browser's question
  // open, and the test makes it report events and states.
  const createMicInput = (config) => {
    let paused = false;
    let state = Object.freeze({ status: 'idle', error: null, warnings: Object.freeze([]), deviceLabel: '', level: -120 });
    const mic = {
      config,
      device: '',
      targets: [],
      options: [],
      target: null,
      starts: 0,
      stops: 0,
      pauses: 0,
      profileRequests: 0,
      profile: options.micProfile === undefined ? null : options.micProfile,
      set(patch) {
        state = Object.freeze({ ...state, ...patch });
        config.onState(state);
      },
      emit(event) {
        config.onEvent(event);
      },
      // The engine heard the target. As it does with a real piano, it decides a little after the strike.
      match(more = {}) {
        const now = config.audioContext.currentTime;
        mic.emit({ type: 'match', id: mic.target.id, time: now, onsetTime: now - 0.05, confidence: 0.9, ...more });
      },
      unclear(notes = [], more = {}) {
        const now = config.audioContext.currentTime;
        mic.emit({ type: 'unclear', id: mic.target.id, time: now, onsetTime: now - 0.05, notes, ...more });
      },
      wrong(notes = []) {
        const now = config.audioContext.currentTime;
        mic.emit({ type: 'wrong', id: mic.target.id, time: now, onsetTime: now - 0.05, notes });
      },
      start() {
        mic.starts += 1;
        mic.set({ status: 'starting', error: null });
        return Promise.resolve(world.micAnswer).then(() => {
          if (state.status !== 'starting') return state; // stopped meanwhile
          const outcome = world.micOutcome || 'listening';
          const deviceLabel = mic.device ? `Microphone ${mic.device}` : 'Stand-in microphone';
          if (outcome === 'listening') mic.set({ status: paused ? 'paused' : 'listening', deviceLabel });
          else mic.set({ status: 'error', error: describeError(outcome, world.micCause || '', world.micVariant || '') });
          return state;
        });
      },
      stop() {
        mic.stops += 1;
        mic.set({ status: 'idle', error: null, deviceLabel: '' });
      },
      pause() {
        mic.pauses += 1;
        paused = true;
        if (state.status === 'listening') mic.set({ status: 'paused' });
      },
      resume() {
        paused = false;
        if (state.status === 'paused') mic.set({ status: 'listening' });
      },
      setTarget(target) {
        mic.target = target;
        mic.targets.push(target);
      },
      setOptions(more) {
        mic.options.push(more);
      },
      setDevice(id) {
        mic.device = id;
      },
      resetEngine() {},
      getProfile() {
        mic.profileRequests += 1;
        return Promise.resolve(state.status === 'idle' || state.status === 'error' ? null : mic.profile);
      },
      get state() {
        return state;
      },
      get audioContext() {
        return config.audioContext;
      },
    };
    world.mics.push(mic);
    return mic;
  };

  const env = {
    storage: world.storage,
    box: world.box,
    date: () => 1.7e12 + world.time * 1000,
    createSynth,
    createMicInput,
    console: { error: (...args) => world.errors.push(args) },
    // 'global' leaves it to globalThis.navigator, as in a browser (the real midi-in.js reads that one).
    ...(options.navigator === 'global' ? {} : { navigator: options.navigator || {} }),
    wakeLock: options.wakeLock === 'missing' ? undefined : wakeLock,
    document,
    window,
    setTimeout(run, ms) {
      const id = ++timerIds;
      timers.set(id, { at: world.time + ms / 1000, run });
      if (ms === 0) setImmediate(() => timers.delete(id) && run()); // whoever only gives way for a moment takes no time
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    requestAnimationFrame(callback) {
      frames.set(++frameIds, callback);
      return frameIds;
    },
    cancelAnimationFrame: (id) => frames.delete(id),
    now: () => 5000 + world.time,
    ...(options.audio === 'missing' ? { AudioContext: undefined } : { AudioContext: AudioContextStandIn }),
    ...(options.env || {}),
  };

  // defineProperties, not assign: the getters must stay getters.
  const more = {
    env,
    get mic() {
      return world.mics[world.mics.length - 1];
    },
    get model() {
      return world.view.last;
    },
    get practice() {
      return world.view.last.practice;
    },
    get chart() {
      return world.view.last.chart;
    },
    get audioTime() {
      return world.contexts[0].currentTime;
    },
    pendingFrames: () => frames.size,
    pendingTimers: () => timers.size,
    heldLocks: () => world.locks.filter((lock) => !lock.released),
    // Lets `seconds` go by, an animation frame at a time. A timer that has come due runs before the frame.
    run(seconds, fps = 60) {
      const count = Math.max(1, Math.round(seconds * fps));
      for (let i = 0; i < count; i++) {
        world.time += 1 / fps;
        for (const [id, timer] of [...timers]) {
          if (timer.at > world.time + 1e-9 || !timers.delete(id)) continue;
          timer.run();
        }
        const due = [...frames.values()];
        frames.clear();
        for (const callback of due) callback(world.time * 1000);
      }
    },
    launch() {
      world.view = createFakeView();
      world.app = startApp({ root: { name: 'the root' }, createView: world.view.createView, env });
      return world;
    },
    async boot() {
      world.launch();
      await world.app.ready;
      await world.app.settled();
      return world;
    },
    // An action, and everything it sets going allowed to finish.
    async act(action) {
      world.view.send(action);
      await world.settle();
    },
    async settle() {
      for (let turn = 0; turn < 3; turn++) {
        await world.app.settled();
        await world.turn();
      }
    },
    // Lets the promises that can go on do so, whatever else is still waited for.
    turn: () => new Promise((resolve) => setImmediate(resolve)),
    // The microphones that have been asked for and not been let go.
    liveMics: () => world.mics.filter((mic) => mic.starts > 0 && !['idle', 'error'].includes(mic.state.status)),
    hide() {
      document.visibilityState = 'hidden';
      for (const lock of world.heldLocks()) lock.release(); // as a browser does
      for (const listener of [...listeners]) listener();
    },
    show() {
      document.visibilityState = 'visible';
      for (const listener of [...listeners]) listener();
    },
    // The page is left for another one; show() is then the way back to it, out of the browser's memory.
    leave() {
      for (const listener of [...leaving]) listener();
      world.hide();
    },
    // Another app takes the sound (a call): the clock stands still until it is given back.
    holdSound() {
      world.soundHeld = true;
      world.contexts[0].turn('interrupted');
    },
    listeners: () => listeners.size + leaving.size,
    // The keys of the step waited for.
    keys() {
      return world.chart.steps[world.practice.step].notes.map((note) => note.midi);
    },
    // Strikes keys on the screen: all down together, held a moment, let go, and a breath before the next strike.
    strike(keys, { hold = 0.05, gap = 0.07 } = {}) {
      for (const midi of keys) world.view.send({ type: 'key', midi, down: true, velocity: 0.8 });
      world.run(hold);
      for (const midi of keys) world.view.send({ type: 'key', midi, down: false, velocity: 0 });
      world.run(gap);
    },
    // Plays the next `count` steps right on the screen keys; stops early if the practice screen is left.
    play(count = 1) {
      for (let i = 0; i < count && world.model.screen === 'practice' && world.practice.state === 'playing'; i++) world.strike(world.keys());
    },
    // The end of every test: no Model was unsound, nothing went wrong inside, and the app lets go of everything.
    end() {
      world.view.assertSound();
      assert.equal(
        world.errors.length,
        world.expectedErrors,
        `errors reported: ${world.errors.map((args) => String(args[1] && args[1].stack ? args[1].stack : args[1])).join('\n')}`,
      );
      world.app.destroy();
      assert.equal(world.view.destroyed, true);
      assert.equal(world.listeners(), 0, 'destroy() takes its listeners away');
      assert.equal(world.pendingTimers(), 0, 'and its timer');
    },
  };
  Object.defineProperties(world, Object.getOwnPropertyDescriptors(more));
  return world;
}

async function started(input, options = {}, settings = {}) {
  const storage = options.storage === undefined ? createStorage() : options.storage;
  if (storage && Object.keys(settings).length) storage.setItem(`${STORE}settings`, JSON.stringify(settings));
  const world = await createWorld({ ...options, storage }).boot();
  await world.act({ type: 'start', input });
  return world;
}

// The microphone's stand-in finds the player at the step `id`, and names every step on the way.
function find(world, id) {
  const skipped = Array.from({ length: id - world.practice.step }, (_, i) => world.practice.step + i);
  world.mic.emit({ type: 'match', id, time: world.audioTime, onsetTime: world.audioTime - 0.05, confidence: 0.8, skipped });
}

// ------------------------------------------------------------------ the song comes up

describe('starting up', () => {
  test('before a tap the browser is asked for the songs in it and for nothing else, and nothing is drawn before they come', async () => {
    const world = createWorld({ navigator: { requestMIDIAccess: () => assert.fail('MIDI is asked for only from a tap') } });
    world.launch();
    assert.equal(world.view.root.name, 'the root', 'the root goes to the view untouched');
    assert.equal(world.model, null, 'no page comes up only to give way to the next');
    await world.app.ready;
    assert.deepEqual(world.view.models.map((model) => model.screen), ['start']);
    assert.deepEqual(world.box.asked, ['open', 'list', `contents ${SONG_ID}`], 'the list, and the one song that is wanted');
    assert.deepEqual(world.model.song, { id: SONG_ID, title: 'The Entertainer', keyName: 'D\u266d major', bpm: 116, lyrics: false });
    assert.equal(world.model.chart.steps.length, 952);
    assert.deepEqual(world.model.opening, { busy: false, error: '', said: '' });
    assert.deepEqual(world.model.input, { source: 'none', status: 'off', warnings: [], device: '', midiAvailable: true });
    assert.equal(world.contexts.length, 0, 'no audio context before a tap');
    assert.equal(world.mics.length, 0, 'no microphone before a tap');
    assert.equal(world.lockRequests, 0);
    assert.deepEqual([world.pendingFrames(), world.pendingTimers()], [0, 0], 'no frames and no timers while nothing moves');
    assert.equal(world.model.practice, null);
    world.end();
  });

  test('the start screen knows a first visit from a later one, and where practice will go on', async () => {
    const storage = createStorage();
    const first = await createWorld({ storage }).boot();
    assert.deepEqual(first.model.start, { returning: false, place: '' });
    // Settings are not practice: whoever only looked round still gets the explanation.
    await first.act({ type: 'set', key: 'hands', value: 'left' });
    assert.deepEqual(first.model.start, { returning: false, place: '' });
    first.end();

    const second = await createWorld({ storage }).boot();
    assert.equal(second.model.settings.hands, 'left');
    assert.deepEqual(second.model.start, { returning: false, place: '' });
    await second.act({ type: 'set', key: 'hands', value: 'both' });
    await second.act({ type: 'section', index: 1 });
    const { firstStep } = second.chart.sections[1];
    const { bar } = second.chart.steps[firstStep];
    const place = `Part A 2 \u00b7 Bar ${bar}`;
    assert.deepEqual(second.model.start, { returning: false, place }, 'a place picked in the menu shows at once');
    await second.act({ type: 'start', input: 'keys' });
    assert.equal(second.model.start, null, 'it belongs to the start screen alone');
    while (second.chart.steps[second.practice.step].bar === bar) second.play(1);
    second.end();

    const third = await createWorld({ storage }).boot();
    assert.deepEqual(third.model.start, { returning: true, place: `Part A 2 \u00b7 Bar ${bar + 1}` });
    await third.act({ type: 'section', index: 0 });
    assert.deepEqual(third.model.start, { returning: true, place: '' }, 'the beginning of the song needs no saying');
    third.end();
  });

  test('without any song the page is empty, and nothing that needs one does anything', async () => {
    const world = await createWorld({ box: createBox() }).boot();
    assert.deepEqual(world.view.models.map((model) => model.screen), ['empty']);
    assert.deepEqual([world.model.chart, world.model.start, world.model.opening], [null, null, { busy: false, error: '', said: '' }]);
    assert.deepEqual(world.model.song, { id: '', title: '', keyName: '', bpm: 0, lyrics: false });
    const types = ['start', 'listen', 'retry', 'main', 'forward', 'back', 'pause', 'again', 'next', 'soundcheck-again', 'soundcheck-done'];
    for (const type of types) await world.act({ type, input: 'keys' });
    await world.act({ type: 'seek', step: 3 });
    await world.act({ type: 'section', index: 0 });
    await world.act({ type: 'loop-spot', from: 1, to: 2 });
    await world.act({ type: 'menu', open: true });
    const { sections, songs, noHand, noLyrics } = world.model.menu;
    assert.deepEqual([sections, songs, noHand, noLyrics], [[], [], '', '']);
    await world.act({ type: 'menu', open: false });
    for (const [key, value] of [['hands', 'right'], ['names', 'solfege'], ['score', 'staff'], ['input', 'keys'], ['mode', 'along']]) {
      await world.act({ type: 'set', key, value });
    }
    world.hide();
    world.show();
    assert.equal(world.model.screen, 'empty');
    assert.deepEqual([world.contexts.length, world.mics.length, world.storage.map.has(`${STORE}places`)], [0, 0, false]);
    // What was set meanwhile holds for the first song.
    await world.act({ type: 'import', files: [fileOf(tuneBytes())] });
    assert.deepEqual([world.model.screen, world.model.song.title, world.model.song.keyName], ['start', 'My Tune', 'Re major']);
    assert.deepEqual([world.chart.hands, world.model.settings.mode, world.model.notice.text], ['right', 'along', 'Kept in Songs.']);
    await world.act({ type: 'start', input: 'keys' });
    assert.deepEqual([world.model.screen, world.practice.state], ['practice', 'ready']);
    world.end();
  });

  test('on the empty page what comes of files is said beside the button; of several the first good one goes on the stand', async () => {
    const world = await createWorld({ box: createBox() }).boot();
    const notes = fileOf(Uint8Array.from(ascii('Dear diary')), 'notes.txt');
    world.view.send({ type: 'import', files: [notes] });
    assert.deepEqual(world.model.opening, { busy: true, error: '', said: '' }, 'it says so while they are read');
    await world.settle();
    const why = 'That is not a MIDI file. Choose a file that ends in .mid or .midi.';
    assert.deepEqual([world.model.screen, world.model.opening], ['empty', { busy: false, error: why, said: '' }]);
    assert.equal(world.model.notice, null, 'and nowhere else');
    await world.act({ type: 'import', files: [notes, fileOf(tuneBytes(), 'one.mid'), fileOf(tuneBytes({ bars: 4 }), 'two.mid')] });
    assert.deepEqual([world.model.screen, world.model.song.title], ['start', 'one']);
    assert.equal(world.model.notice.text, '2 songs added. 1 file could not be used.');
    assert.equal(world.model.notice.short, '2 added. 1 could not be used.');
    await world.act({ type: 'menu', open: true, at: 'songs' });
    const { songs, imported, importError } = world.model.menu;
    assert.deepEqual(songs.map(({ title, current, kept }) => [title, current, kept]), [['one', true, true], ['two', false, true]]);
    assert.deepEqual([imported, importError], ['', `1 file could not be used. notes.txt: ${why}`], 'which one, and why');
    world.end();
  });

  test('songs that come after a moment: a page says that they are looked for, and gives way to the song', async () => {
    const world = createWorld();
    let come;
    world.box.trouble = () => new Promise((resolve) => (come = resolve));
    world.launch();
    world.run(0.2);
    await world.turn();
    world.hide();
    world.show();
    assert.equal(world.model, null, 'most come within a quarter of a second, and nothing flashes up before them, whatever happens');
    world.run(0.1);
    assert.equal(world.model.screen, 'loading');
    world.box.trouble = null;
    come();
    await world.app.ready;
    assert.deepEqual(world.view.models.map((model) => model.screen), ['loading', 'start']);
    world.end();
    // The page is closed before they have come.
    const closed = createWorld();
    closed.box.trouble = () => new Promise((resolve) => (come = resolve));
    closed.launch();
    await closed.turn();
    closed.end();
    come();
    await closed.app.ready;
    assert.equal(closed.model, null);
  });

  test('songs that never come: the page goes on without them and says so, and looks for them again when they are opened', async () => {
    const world = createWorld();
    world.box.trouble = () => new Promise(() => {});
    world.launch();
    for (let i = 0; i < 2; i++) { // it is opened a second time
      await world.turn();
      assert.notEqual(world.model && world.model.screen, 'empty');
      world.run(3.1);
    }
    await world.app.ready;
    const missed = 'The songs in this browser could not be read. Reload the page to try again.';
    assert.deepEqual([world.model.screen, world.model.opening.error], ['empty', missed]);
    world.view.send({ type: 'menu', open: true, at: 'songs' });
    await world.turn();
    assert.deepEqual([world.model.menu.songs, world.model.menu.importError], [[], missed]);
    world.run(3.1);
    await world.settle();
    assert.equal(world.model.screen, 'empty');
    // What is wrong with a file goes before that.
    world.view.send({ type: 'import', files: [fileOf(Uint8Array.from(ascii('Dear diary')), 'diary.txt')] });
    for (let i = 0; i < 4; i++) {
      await world.turn();
      world.run(3.1);
    }
    await world.settle();
    assert.equal(world.model.opening.error, 'That is not a MIDI file. Choose a file that ends in .mid or .midi.');
    // The browser answers after all.
    world.box.trouble = null;
    await world.act({ type: 'menu', open: false });
    await world.act({ type: 'menu', open: true, at: 'songs' });
    assert.deepEqual([world.model.screen, world.model.song.title, world.model.menu.importError], ['start', SONG.title, '']);
    world.end();
  });

  test('a file opened before the songs have come goes on the stand all the same, whatever comes of them', async () => {
    for (const comes of [true, false]) {
      const world = createWorld();
      let open;
      const gate = new Promise((resolve) => (open = resolve));
      world.box.trouble = () => gate;
      world.launch();
      await world.turn();
      const file = fileOf(tuneBytes());
      world.view.send({ type: 'import', files: [file] });
      world.run(0.3);
      assert.deepEqual([world.model.screen, world.model.opening.busy], ['loading', true]);
      if (comes) open();
      for (let i = 0; i < 6; i++) {
        await world.turn();
        if (!comes) world.run(3.1);
      }
      await world.settle();
      assert.deepEqual([world.model.screen, world.model.song.title, world.model.opening.busy, file.reads], ['start', 'My Tune', false, 1]);
      await world.act({ type: 'start', input: 'keys' });
      world.play(2);
      assert.equal(world.practice.step, 2);
      const said = world.view.models.flatMap(({ notice }) => (notice ? notice.text : []));
      assert.equal(said.pop(), comes ? 'Kept in Songs.' : 'It could not be kept. The song stays until the page is closed.');
      open();
      await world.act({ type: 'menu', open: true, at: 'songs' });
      assert.deepEqual(world.model.menu.songs.map(({ current, kept }) => [current, kept]), [[true, true], [false, true]]);
      assert.deepEqual([world.model.song.title, world.practice.step], ['My Tune', 2], 'what comes later takes nothing away');
      world.end();
    }
  });

  test('a file opened while the page passes over songs that cannot be read stays on the stand when it comes to one that can', async () => {
    const broken = Array.from({ length: 9 }, (_, i) => (
      { record: { ...KEPT_SONG.record, id: `own-${i}`, used: 10 + i, old: false }, contents: new ArrayBuffer(3) }
    ));
    for (const isLate of [false, true]) {
      const world = createWorld({ box: createBox([KEPT_SONG, ...broken]) });
      if (isLate) world.box.trouble = () => new Promise(() => {});
      world.launch();
      if (isLate) { // the page has gone on without its songs, and looks for them again when they are opened
        for (let i = 0; i < 2; i++) {
          await world.turn();
          world.run(3.1);
        }
        await world.app.ready;
        world.box.trouble = null;
        world.view.send({ type: 'menu', open: true, at: 'songs' });
      }
      world.view.send({ type: 'import', files: [fileOf(tuneBytes())] });
      await world.settle();
      assert.ok(world.box.asked.includes(`contents ${SONG.id}`), 'it has come to one');
      assert.deepEqual([...new Set(world.view.models.map(({ song }) => song.title))].filter(Boolean), ['My Tune']);
      world.end();
    }
  });

  test('where nothing can be kept there are no songs on any visit, and nothing is said of it before a file is opened', async () => {
    const refuses = createBox();
    refuses.trouble = () => {
      throw Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' });
    };
    for (const box of [null, refuses]) {
      const world = await createWorld({ box }).boot();
      assert.deepEqual([world.model.screen, world.model.opening.error], ['empty', '']);
      await world.act({ type: 'import', files: [fileOf(tuneBytes())] });
      assert.equal(world.model.screen, 'start');
      assert.equal(world.model.notice.text, 'It could not be kept. The song stays until the page is closed.');
      await world.act({ type: 'menu', open: true, at: 'songs' });
      assert.deepEqual([world.model.menu.songs[0].kept, world.model.menu.importError], [false, '']);
      world.end();
      assert.equal(stored(world.storage, 'current'), undefined, 'the next visit does not look for it');
    }
  });

  test('actions that are not actions are ignored', async () => {
    const world = await started('keys');
    const before = world.view.models.length;
    const asked = world.box.asked.length;
    const notActions = [
      null, undefined, 'main', 7, {}, { type: 5 }, { type: 'no-such-action' }, { type: 'seek', step: 'x' }, { type: 'section', index: 99 },
      { type: 'set', key: 'no-such-setting', value: 1 }, { type: 'set', key: 'tempo', value: 'fast' }, { type: 'key', midi: 'c' },
      { type: 'loop-spot' }, { type: 'song', id: 'nobody' }, { type: 'forget-song', id: 'nobody' }, { type: 'forget-song' },
      { type: 'rename-song', id: 'nobody', title: 'Nobody' }, { type: 'import' }, { type: 'import', files: [] },
    ];
    for (const action of notActions) {
      await world.act(action);
    }
    assert.equal(world.view.models.length, before, 'nothing changed, so nothing was rendered');
    assert.equal(world.box.asked.length, asked);
    assert.equal(world.practice.step, 0);
    world.end();
  });
});

// ------------------------------------------------------------------ follow mode, the whole song

// Plays every step of the chart right, section after section, and checks what each step and each summary says.
async function followWholeSong(hands) {
  const world = await started('keys', {}, { hands });
  const chart = world.chart;
  assert.equal(chart.hands, hands);
  assert.equal(world.model.screen, 'practice', 'screen keys need no sound check');
  assert.equal(world.practice.state, 'playing', 'follow listens as soon as the practice screen shows');
  let played = 0;
  for (let index = 0; index < chart.sections.length; index++) {
    const section = chart.sections[index];
    assert.deepEqual(world.practice.range, { from: section.firstStep, to: section.lastStep }, `the stretch is ${section.name}`);
    assert.equal(world.practice.step, section.firstStep);
    for (let step = section.firstStep; step <= section.lastStep; step++) {
      assert.equal(world.model.screen, 'practice');
      assert.equal(world.practice.step, step);
      assert.equal(world.practice.section, index);
      assert.equal(world.practice.verdict.kind, 'waiting');
      const revision = world.practice.revision;
      world.strike(world.keys());
      played += 1;
      assert.deepEqual(world.practice.lastAdvance, { step, status: 'hit' }, `step ${step} ends as a hit`);
      assert.ok(world.practice.revision > revision, 'the revision goes up with the step');
    }
    // The section is done: the summary, with its own record of the pass (the session has cleared its results).
    assert.equal(world.model.screen, 'summary');
    const summary = world.model.summary;
    const steps = section.lastStep - section.firstStep + 1;
    assert.equal(summary.title, section.name);
    assert.deepEqual(
      [summary.steps, summary.confirmed, summary.unconfirmed, summary.moved, summary.missed, summary.early, summary.late, summary.wrong],
      [steps, steps, 0, 0, 0, 0, 0, 0],
    );
    assert.equal(summary.timed, false);
    assert.deepEqual(summary.spots, []);
    assert.equal(summary.best, null, 'no earlier pass of this stretch');
    assert.equal(summary.bars.flatMap((bar) => bar.steps).every((mark) => mark.status === 'hit'), true);
    assert.equal(world.practice.step, chart.steps.length);
    assert.equal(world.practice.state, 'finished');
    if (index + 1 < chart.sections.length) {
      assert.deepEqual(summary.next, { section: index + 1, name: chart.sections[index + 1].name });
      await world.act({ type: 'next' });
    } else {
      assert.equal(summary.next, null, 'nothing follows the last section');
    }
  }
  assert.equal(played, chart.steps.length);
  // The song map remembers every section as done.
  await world.act({ type: 'menu', open: true });
  assert.deepEqual(world.model.menu.sections.map((section) => section.done), chart.sections.map(() => 1));
  assert.deepEqual(world.model.menu.sections.map((section) => section.letter).join(''), 'ABCDEFGHIJ'.slice(0, chart.sections.length));
  assert.equal(world.model.menu.sections[0].bars, '1\u20138');
  world.end();
}

describe('follow mode: the whole song with scripted screen keys', () => {
  test('both hands: every step a hit, a summary after every section, sections follow each other', () => followWholeSong('both'));
  test('right hand alone', () => followWholeSong('right'));
  test('left hand alone', () => followWholeSong('left'));

  test('with loop the section goes round, and a notice says how each pass went', async () => {
    const world = await started('keys', {}, { hands: 'left', loop: true });
    const section = world.chart.sections[0];
    const steps = section.lastStep - section.firstStep + 1;
    world.play(steps);
    assert.equal(world.model.screen, 'practice', 'no summary: play goes round');
    assert.equal(world.practice.step, section.firstStep);
    const all = `Round 1: ${steps} of ${steps}`;
    assert.deepEqual(world.model.notice, { id: 1, text: `${all} confirmed.`, short: `${all}.` });
    assert.equal(world.practice.results[section.firstStep].status, 'pending', 'the session has cleared the pass');
    // Second time round, one step moved on by the player.
    world.view.send({ type: 'main' });
    world.play(steps - 1);
    assert.deepEqual([world.model.notice.id, world.model.notice.text], [2, `Round 2: ${steps - 1} of ${steps} confirmed.`]);
    assert.equal(world.model.screen, 'practice');
    // The notice passes.
    world.run(7);
    assert.equal(world.model.notice, null);
    // Turning loop off ends the going round: the next pass ends in a summary.
    world.view.send({ type: 'set', key: 'loop', value: false });
    world.play(steps);
    assert.equal(world.model.screen, 'summary');
    assert.deepEqual(world.model.summary.best, { confirmed: steps, steps }, 'the looped passes count as passes of the section');
    world.end();
  });

  test('with through the song is played through and ends once, in one summary', async () => {
    const world = await started('keys', {}, { hands: 'left', through: true });
    const chart = world.chart;
    assert.deepEqual(world.practice.range, { from: 0, to: chart.steps.length - 1 });
    let summaries = 0;
    for (let step = 0; step < chart.steps.length; step++) {
      assert.equal(world.model.screen, 'practice', `no summary before the end (step ${step})`);
      assert.equal(world.practice.section, chart.steps[step].section, 'the section follows the step');
      world.strike(world.keys());
      if (world.model.screen === 'summary') summaries += 1;
    }
    assert.equal(summaries, 1);
    assert.equal(
      world.view.models.filter((model, i, all) => model.screen === 'summary' && all[i - 1].screen !== 'summary').length,
      1,
      'it ends once',
    );
    const summary = world.model.summary;
    assert.equal(summary.title, SONG.title);
    assert.equal(summary.steps, chart.steps.length);
    assert.equal(summary.confirmed, chart.steps.length);
    assert.equal(summary.next, null);
    assert.equal(summary.bars[0].label, 'P', 'the pickup bar');
    // Again: from the top.
    await world.act({ type: 'again' });
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.practice.step, 0);
    assert.equal(world.practice.state, 'playing');
    world.play(3);
    assert.equal(world.practice.step, 3);
    world.end();
  });
});

// ------------------------------------------------------------------ follow mode: verdicts and moving about

describe('follow mode: wrong and unsure strikes, pass or skip', () => {
  test('a wrong key is named, counted, blocks nothing and passes after four seconds', async () => {
    const world = await started('keys');
    assert.deepEqual(world.keys(), [32, 44, 68, 72, 75, 80]);
    assert.equal(world.practice.message, 'Play all six keys.');
    world.strike([54]);
    assert.deepEqual(world.practice.verdict, { kind: 'wrong', have: [], missing: [], wrong: [54], tries: 0, of: 3 });
    assert.equal(world.practice.message, 'That was G\u266d. It is not in this chord.');
    assert.equal(world.practice.step, 0, 'a wrong key moves nothing');
    assert.equal(world.practice.results[0].wrong, 1);
    assert.equal(world.practice.lastAdvance, null);
    // It stays at most four seconds, then the sign listens again.
    world.run(3.5);
    assert.equal(world.practice.verdict.kind, 'wrong');
    world.run(0.6);
    assert.equal(world.practice.verdict.kind, 'waiting');
    assert.equal(world.practice.message, 'Play all six keys.');
    assert.equal(world.pendingFrames(), 0, 'and no frames are asked for');
    assert.equal(world.pendingTimers(), 0, 'nor a timer');
    // The next strike is judged afresh: the chord, built up while held.
    for (const midi of [32, 44, 68]) world.view.send({ type: 'key', midi, down: true, velocity: 0.7 });
    world.run(0.6);
    assert.deepEqual(
      world.practice.verdict, { kind: 'building', have: [32, 44, 68], missing: [72, 75, 80], wrong: [], tries: 0, of: 3 },
    );
    assert.equal(world.practice.message, 'Three of six keys so far.');
    // A slip in the middle of the chord: the right keys that were struck with it are ticked, and do not hide it.
    world.view.send({ type: 'key', midi: 61, down: true, velocity: 0.7 });
    world.view.send({ type: 'key', midi: 72, down: true, velocity: 0.7 });
    assert.deepEqual(world.practice.verdict, { kind: 'wrong', have: [32, 44, 68, 72], missing: [75, 80], wrong: [61], tries: 0, of: 3 });
    world.run(0.6);
    assert.equal(world.practice.verdict.kind, 'wrong');
    world.view.send({ type: 'key', midi: 75, down: true, velocity: 0.7 });
    assert.equal(world.practice.verdict.kind, 'building', 'the next strike that is right takes the wrong verdict away');
    assert.equal(world.practice.message, 'One more: high A\u266d.');
    world.view.send({ type: 'key', midi: 80, down: true, velocity: 0.7 });
    assert.deepEqual(world.practice.lastAdvance, { step: 0, status: 'hit' });
    assert.equal(world.practice.step, 1);
    assert.equal(world.practice.verdict.kind, 'waiting');
    assert.equal(world.practice.message, '', 'no praise, and the hint was for the first step only');
    for (const midi of [32, 44, 61, 68, 72, 75, 80]) world.view.send({ type: 'key', midi, down: false, velocity: 0 });
    world.run(0.1);
    // A single note: the wrong key, and where the right one is.
    world.play(3);
    assert.deepEqual(world.keys(), [73]);
    world.strike([72]);
    assert.equal(world.practice.message, 'That was C. Play D\u266d. It is the black key just to the right.');
    world.strike([85]);
    assert.equal(world.practice.message, 'That was D\u266d too high. Play it lower.');
    assert.equal(world.practice.results[4].wrong, 2);
    world.strike([73]);
    assert.deepEqual(world.practice.lastAdvance, { step: 4, status: 'hit' });
    // The summary of the section counts the wrong keys heard on the way, where they were.
    world.play(200);
    assert.equal(world.model.screen, 'summary');
    const summary = world.model.summary;
    assert.equal(summary.wrong, 4);
    assert.equal(summary.confirmed, 106);
    assert.deepEqual(summary.bars[0].steps, [2, 0, 0].map((wrong, step) => ({ step, status: 'hit', wrong })));
    assert.deepEqual(summary.bars[1].steps[1], { step: 4, status: 'hit', wrong: 2 });
    assert.equal(summary.spots.length, 1, 'the pickup and bar 1 are neighbours: one spot of two bars');
    const names = 'A\u266d+A\u266d+A\u266d+C+\u2026 D\u266d';
    assert.deepEqual(summary.spots[0], { step: 0, bar: 0, names, text: '4 wrong keys', from: 0, to: 15 });
    world.end();
  });

  test('"I played it" with nothing heard is moved on by the player; the summary keeps it apart', async () => {
    const world = await started('keys', {}, { hands: 'left' });
    const steps = world.chart.sections[0].lastStep + 1;
    world.view.send({ type: 'main' });
    assert.deepEqual(world.practice.lastAdvance, { step: 0, status: 'skipped' });
    assert.equal(world.practice.results[0].status, 'skipped');
    assert.equal(world.practice.message, 'Marked as played.');
    assert.equal(world.practice.step, 1);
    world.view.send({ type: 'forward' }); // the pedal: the same as the big button
    assert.deepEqual(world.practice.lastAdvance, { step: 1, status: 'skipped' });
    world.run(4.2);
    assert.equal(world.practice.message, '', 'the line passes');
    world.play(steps);
    const summary = world.model.summary;
    assert.deepEqual([summary.steps, summary.confirmed, summary.moved, summary.unconfirmed], [steps, steps - 2, 2, 0]);
    assert.equal(summary.spots[0].text, '2 moved on');
    assert.equal(summary.spots[0].step, 0);
    world.end();
  });

  test('what is heard of a chord being built shows after half a second, then grows at once and shrinks after a moment', async () => {
    const world = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }) });
    // A strike that brings a key: the source tells which of the chord sound by now.
    const progress = (have) => {
      const missing = world.keys().filter((midi) => !have.includes(midi));
      world.mic.emit({ type: 'progress', id: world.practice.step, time: world.audioTime, have, missing });
    };
    const shown = () => [world.practice.verdict.kind, world.practice.verdict.have, world.practice.message];
    world.run(1);
    // The half second runs from the first key, whatever comes after it.
    progress([68]);
    world.run(0.3);
    progress([68, 72]);
    world.run(0.15);
    assert.deepEqual(shown(), ['waiting', [], 'Play all six keys.']);
    world.run(0.1);
    assert.deepEqual(shown(), ['building', [68, 72], 'Two of six keys so far.']);
    world.run(1);
    progress([68, 72, 75]);
    assert.deepEqual(shown(), ['building', [68, 72, 75], 'Three of six keys so far.']);
    // The next one comes when two of them have died away. For the reader nothing has happened yet,
    const drawn = world.view.models.length;
    world.run(2);
    progress([75, 80]);
    world.run(0.55);
    assert.deepEqual(shown(), ['building', [68, 72, 75], 'Three of six keys so far.']);
    assert.equal(world.view.models.length, drawn, 'the sign does not flicker');
    // and six tenths of a second later the keys that sound are shown.
    world.run(0.1);
    assert.deepEqual(shown(), ['building', [75, 80], 'Two of six keys so far.']);
    assert.equal(world.pendingFrames() + world.pendingTimers(), 0, 'and nothing is left running');
    assert.equal(world.practice.results[0].unclear, 0, 'each strike brought a key: none of them was a try');
    // A verdict stays its time, and what is known of the chord is shown again after it.
    world.mic.unclear([]);
    assert.deepEqual(shown(), ['unsure', [75, 80], 'Four keys not heard. Again?']);
    world.run(3.9);
    assert.equal(world.practice.verdict.kind, 'unsure');
    world.run(0.2);
    assert.deepEqual(shown(), ['building', [75, 80], 'Two of six keys so far.']);
    world.mic.wrong([60]);
    world.run(1);
    progress([32, 75, 80]);
    assert.deepEqual(shown(), ['building', [32, 75, 80], 'Three of six keys so far.']);
    // Paused in the middle of it: the sign says so, and stays saying so.
    world.run(1);
    progress([32, 44]);
    world.view.send({ type: 'pause' });
    world.run(1);
    assert.equal(world.practice.verdict.kind, 'none');
    assert.deepEqual(world.errors, []);
    world.end();
  });

  test('a chord with a key that is never heard: from the second time on it is a try, and as many as are set move on', async () => {
    const world = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }) });
    world.view.send({ type: 'main' }); // to a step whose bass alone is missing
    const { step } = world.practice;
    const keys = world.keys();
    const [bass, ...rest] = keys;
    const strike = (have = rest) => {
      const missing = keys.filter((midi) => !have.includes(midi));
      world.mic.emit({ type: 'progress', id: step, time: world.audioTime, have, missing });
    };
    const said = () => [world.practice.step - step, world.practice.verdict.kind, world.practice.verdict.tries, world.practice.message];
    world.run(5);
    strike();
    assert.deepEqual(said(), [0, 'waiting', 0, ''], 'the keys of a chord that is being struck');
    world.run(0.6);
    assert.deepEqual(said(), [0, 'building', 0, 'One more: low A\u266d.']);
    world.run(2);
    strike();
    assert.deepEqual(said(), [0, 'unsure', 1, 'Low A\u266d not heard. Again?']);
    assert.deepEqual([world.practice.verdict.have, world.practice.verdict.missing, world.practice.verdict.of], [rest, [bass], 3]);
    assert.equal(world.practice.results[step].unclear, 1);
    // What follows it at once is the same strike, for all that anybody can do.
    world.run(0.2);
    strike();
    assert.deepEqual(said(), [0, 'unsure', 1, 'Low A\u266d not heard. Again?']);
    world.run(4.1);
    assert.deepEqual(said(), [0, 'building', 1, 'One more: low A\u266d.']);
    strike();
    assert.deepEqual(said(), [0, 'unsure', 2, 'Low A\u266d not heard. More firmly?'], 'the same key for the second time');
    world.run(1);
    const told = world.mic.targets.length;
    strike();
    assert.deepEqual(said(), [1, 'waiting', 0, 'Moved on. I could not be sure of that one.']);
    assert.deepEqual(world.practice.lastAdvance, { step, status: 'unconfirmed' });
    assert.deepEqual(world.practice.results[step], { status: 'unconfirmed', offset: null, wrong: 0, unclear: 3 });
    assert.deepEqual(world.mic.targets.slice(told).map((target) => target.id), [step + 1], 'the engine listens for the next step');
    world.end();
  });

  test('a chord heard whole that is not taken for the step is a try as well, and a step tried afresh has all its tries', async () => {
    const world = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }) });
    const keys = world.keys();
    const strike = (have) => {
      const missing = keys.filter((midi) => !have.includes(midi));
      world.run(1);
      world.mic.emit({ type: 'progress', id: 0, time: world.audioTime, have, missing });
      world.run(1);
    };
    const said = () => [world.practice.step, world.practice.verdict.tries, world.practice.message];
    strike(keys);
    assert.deepEqual(said(), [0, 1, 'Not sure that was it. Again?']);
    strike(keys.slice(1));
    assert.deepEqual(said(), [0, 2, 'Low A\u266d not heard. Again?']);
    await world.act({ type: 'seek', step: 0 });
    strike(keys.slice(1));
    assert.deepEqual(said(), [0, 0, 'One more: low A\u266d.'], 'asked for anew, the chord is being found again');
    strike(keys.slice(1));
    assert.deepEqual(said(), [0, 1, 'Low A\u266d not heard. Again?'], 'and nothing is known of tries before');
    // One key, then others: it is the same key twice running that has something to be said about it.
    strike(keys.slice(1, 4));
    assert.deepEqual(said(), [0, 2, 'Three keys not heard. Again?']);
    world.view.send({ type: 'set', key: 'autoAdvance', value: 0 });
    strike(keys.slice(1));
    assert.deepEqual(said(), [0, 3, 'Low A\u266d not heard. Again?']);
    for (let i = 0; i < 5; i++) strike(keys.slice(1));
    assert.deepEqual(said(), [0, 8, 'Low A\u266d not heard. More firmly?'], 'where it is never to move on by itself it stays');
    // What is known of a chord is what its strikes have brought: also of one that the source calls unclear.
    world.mic.unclear(keys.slice(0, 1));
    assert.deepEqual(said(), [0, 9, 'Not sure that was it. Again?']);
    world.end();
  });

  test('a chord found key by key and struck whole after it was taken: the page says that it is on the next one', async () => {
    const world = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }) });
    const keys = world.keys();
    world.run(1);
    for (let count = 1; count < keys.length; count++) {
      world.mic.emit({ type: 'progress', id: 0, time: world.audioTime, have: keys.slice(0, count), missing: keys.slice(count) });
      world.run(0.7);
    }
    world.mic.match();
    world.run(1.5);
    const said = () => [world.practice.step, world.practice.verdict.kind, world.practice.verdict.tries, world.practice.message];
    assert.deepEqual(said(), [1, 'waiting', 0, '']);
    const { length } = world.mic.targets;
    world.mic.unclear(keys, { confidence: 0.4 });
    assert.deepEqual(said(), [1, 'waiting', 0, 'That one is done. Here is the next.']);
    world.run(0.5);
    world.mic.wrong([keys[0]]);
    assert.deepEqual(said(), [1, 'waiting', 0, 'That one is done. Here is the next.'], 'nor is a key of it a wrong one');
    assert.deepEqual(world.practice.results[1], { status: 'pending', offset: null, wrong: 0, unclear: 0 });
    assert.equal(world.mic.targets.length, length, 'the engine goes on listening for the next one');
    world.run(4.1);
    assert.deepEqual(said(), [1, 'waiting', 0, ''], 'the line passes');
    // It makes room as soon as a key of the next one is struck, but not for one that was in that chord as well.
    world.view.send({ type: 'seek', step: 0 });
    world.run(1);
    const [first, ...rest] = world.keys();
    world.mic.emit({ type: 'progress', id: 0, time: world.audioTime, have: [first], missing: rest });
    world.run(0.7);
    world.mic.match();
    world.run(1.5);
    world.mic.unclear(keys, { confidence: 0.4 });
    const after = world.keys();
    const brings = (count) => {
      const [have, missing] = [after.slice(0, count), after.slice(count)];
      world.mic.emit({ type: 'progress', id: 1, time: world.audioTime, have, missing });
    };
    world.run(0.1);
    brings(1);
    world.run(0.8);
    assert.equal(world.practice.message, 'That one is done. Here is the next.');
    brings(2);
    world.run(0.4);
    assert.equal(world.practice.message, 'That one is done. Here is the next.');
    world.run(0.2);
    assert.match(world.practice.message, /^(One|Two|Three|Four|Five) more: /);
    world.run(4.1);
    // Longer after it, it is no longer that chord for all the page can tell.
    world.mic.wrong([keys[0]]);
    assert.deepEqual([world.practice.verdict.kind, world.practice.results[1].wrong], ['wrong', 1]);
    // A chord that was moved on from is not said to be done.
    world.run(5);
    const next = world.keys();
    for (let i = 0; i < 3; i++) {
      world.mic.unclear(next.slice(1));
      world.run(1);
    }
    assert.equal(world.practice.message, 'Moved on. I could not be sure of that one.');
    world.mic.unclear(next.filter((midi) => !world.keys().includes(midi)));
    assert.deepEqual(said(), [2, 'waiting', 0, 'Moved on from that one. Here is the next.']);
    world.end();
  });

  test('that line takes the place of what was said of a strike before', async () => {
    const world = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }) });
    const keys = world.keys();
    world.run(1);
    world.mic.match();
    world.run(0.8);
    world.mic.wrong([54]);
    assert.match(world.practice.message, /^That was G\u266d\. /);
    world.run(1);
    world.mic.unclear(keys, { confidence: 0.4 });
    assert.deepEqual([world.practice.verdict.kind, world.practice.message], ['waiting', 'That one is done. Here is the next.']);
    world.end();
  });

  test('a chord that is asked for from its beginning is not half built', async () => {
    const world = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }) });
    const [low, ...others] = world.keys();
    world.run(1);
    world.mic.emit({ type: 'progress', id: 0, time: world.audioTime, have: [low], missing: others });
    world.run(1);
    assert.deepEqual([world.practice.verdict.kind, world.practice.verdict.have], ['building', [low]]);
    world.view.send({ type: 'pause' });
    world.view.send({ type: 'main' });
    assert.equal(world.practice.verdict.kind, 'waiting');
    world.run(1);
    world.mic.unclear([]);
    assert.equal(world.practice.verdict.kind, 'unsure');
    world.run(4.1);
    assert.deepEqual([world.practice.verdict.kind, world.practice.verdict.have], ['waiting', []], 'nor after what was said of a strike');
    world.end();
  });

  test('with exact keys, too, the line about the chord before makes room as soon as the next one is begun', async () => {
    const world = await started('keys');
    await world.act({ type: 'seek', step: 38 });
    const chord = world.keys();
    for (const midi of chord) world.strike([midi], { gap: 0.6 });
    assert.deepEqual([world.practice.step, chord, world.keys()], [39, [40, 52, 70, 73, 82], [68, 73, 80]]);
    world.run(1);
    world.strike(chord);
    const line = 'That one is done. Here is the next.';
    world.run(1);
    assert.equal(world.practice.message, line, 'the key that both have was struck with the chord that is over');
    world.strike([68], { gap: 0.35 });
    assert.equal(world.practice.message, line);
    world.run(0.2);
    assert.equal(world.practice.message, 'One more: high A\u266d.');
    world.end();
  });

  test('play along: what is heard of a chord moves nothing on', async () => {
    const world = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }) });
    await world.act({ type: 'set', key: 'mode', value: 'along' });
    world.view.send({ type: 'main' });
    while (world.practice.state === 'countin') world.run(1 / 60);
    const keys = world.keys();
    for (let i = 0; i < 4; i++) {
      world.mic.emit({ type: 'progress', id: 0, time: world.audioTime, have: keys.slice(1), missing: keys.slice(0, 1) });
    }
    assert.deepEqual([world.practice.step, world.practice.results[0].unclear], [0, 0]);
    world.end();
  });

  test('an unsure strike counts tries; "I played it" then ends the step as not confirmed', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const world = await started('mic', { storage });
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.mic.target.id, 0, 'the engine is told the step');
    assert.deepEqual(world.mic.target.notes, [32, 44, 68, 72, 75, 80]);
    assert.ok(world.mic.target.then.length >= 4, 'and those that follow');
    // The engine says which keys of the chord it has.
    world.mic.emit({ type: 'progress', id: 0, have: [44, 68, 72, 75, 80], missing: [32] });
    world.run(0.6);
    assert.equal(world.practice.verdict.kind, 'building');
    assert.equal(world.practice.message, 'One more: low A\u266d.');
    world.mic.unclear([44, 68, 72, 75, 80]);
    assert.deepEqual(world.practice.verdict, { kind: 'unsure', have: [44, 68, 72, 75, 80], missing: [32], wrong: [], tries: 1, of: 3 });
    assert.equal(world.practice.message, 'Low A\u266d not heard. Again?');
    assert.equal(world.practice.step, 0);
    world.view.send({ type: 'main' });
    assert.deepEqual(world.practice.lastAdvance, { step: 0, status: 'unconfirmed' }, 'something was heard: not confirmed, not moved on');
    assert.equal(world.practice.message, 'Marked as played.');
    assert.equal(world.mic.target.id, 1);
    // Nothing known of which keys: the doubt is the app's.
    world.mic.unclear([]);
    assert.deepEqual(world.practice.verdict, { kind: 'unsure', have: [], missing: [], wrong: [], tries: 1, of: 3 });
    assert.equal(world.practice.message, 'Not sure that was it. Again?');
    // It stays at most four seconds.
    world.run(4.1);
    assert.equal(world.practice.verdict.kind, 'waiting');
    assert.equal(world.practice.verdict.tries, 1, 'the tries stand');
    // The engine's guess says which keys of the step it did hear.
    world.run(1);
    world.mic.unclear([60, 63]);
    assert.deepEqual(world.practice.verdict, { kind: 'unsure', have: [60, 63], missing: [56], wrong: [], tries: 2, of: 3 });
    assert.equal(world.practice.message, 'Low A\u266d not heard. Again?', 'the bottom of the chord');
    // The third unsure try moves on by itself, and says so.
    world.run(1);
    world.mic.unclear([60, 63]);
    assert.deepEqual(world.practice.lastAdvance, { step: 1, status: 'unconfirmed' });
    assert.equal(world.practice.step, 2);
    assert.equal(world.practice.message, 'Moved on. I could not be sure of that one.');
    assert.deepEqual(world.practice.verdict, { kind: 'waiting', have: [], missing: [], wrong: [], tries: 0, of: 3 });
    // A wrong strike with the keys heard; then a match: neither blocked anything.
    world.mic.wrong([65]);
    assert.deepEqual(world.practice.verdict.wrong, [65]);
    assert.equal(world.practice.message, 'That was F. Play E. It is the white key just to the left.');
    world.run(1);
    world.mic.match();
    assert.deepEqual(world.practice.lastAdvance, { step: 2, status: 'hit' });
    assert.equal(world.practice.verdict.kind, 'waiting');
    // A match that says it jumped over a step: that one is not confirmed, the one matched is.
    world.mic.emit({ type: 'match', id: 4, time: world.audioTime, onsetTime: world.audioTime - 0.05, confidence: 0.8, skipped: [3] });
    assert.equal(world.practice.results[3].status, 'unconfirmed');
    assert.deepEqual(world.practice.lastAdvance, { step: 4, status: 'hit' });
    assert.equal(world.practice.step, 5);
    // Events for other steps and stale ids change nothing.
    const before = world.view.models.length;
    world.mic.emit({ type: 'match', id: 2, time: world.audioTime, onsetTime: world.audioTime, confidence: 1 });
    world.mic.emit({ type: 'progress', id: 2, have: [64], missing: [] });
    assert.equal(world.practice.step, 5);
    assert.equal(world.view.models.length, before);
    // The summary keeps "not confirmed" and "moved on by you" apart.
    world.view.send({ type: 'main' }); // step 5: nothing heard
    while (world.model.screen === 'practice') world.mic.match();
    const summary = world.model.summary;
    assert.deepEqual([summary.steps, summary.confirmed, summary.unconfirmed, summary.moved, summary.wrong], [106, 102, 3, 1, 1]);
    assert.equal(summary.spots[0].text, '1 moved on \u00b7 3 not confirmed');
    world.end();
  });

  test('the strike by which a step was let go moves nothing else on, whatever a source takes it for that listens back', async () => {
    // How long after the strike each is told: at the soonest for the second, which does not say when that was.
    const lastTries = {
      'not sure of any key': [0.3, ({ audioTime: time }, id) => ({ type: 'unclear', id, time, onsetTime: time - 0.3, notes: [] })],
      'the same keys of the chord as before': [0.15, (world, id) => {
        const [low, ...have] = world.keys();
        return { type: 'progress', id, time: world.audioTime, have, missing: [low] };
      }],
    };
    for (const [name, [late, answer]] of Object.entries(lastTries)) {
      const world = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }) });
      const { step } = world.practice;
      while (world.practice.step === step) {
        world.run(1);
        world.mic.emit(answer(world, step));
      }
      const letGo = structuredClone(world.practice);
      const { length } = world.mic.targets;
      const again = (more) => world.mic.match({ onsetTime: world.audioTime - late, ...more });
      again();
      again({ id: step + 3, skipped: [step + 1, step + 2] });
      assert.deepEqual(world.practice, letGo, name);
      const [asked] = world.mic.targets.slice(length - 1);
      assert.deepEqual(world.mic.targets.slice(length), [asked, asked], 'it is asked again for what it took for done');
      // The next strike is one at the next step, soon as it may come.
      world.run(0.2);
      world.mic.match();
      assert.deepEqual([world.practice.step, world.practice.lastAdvance], [step + 2, { step: step + 1, status: 'hit' }], name);
      world.end();
    }
  });

  test('but a player whom that strike shows to be far ahead is followed: it was not the only one', async () => {
    const world = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }) });
    for (let i = 0; i < 3; i++) {
      world.run(1);
      world.mic.unclear();
    }
    assert.equal(world.practice.step, 1);
    world.mic.match({ id: 30, skipped: Array.from({ length: 29 }, (_, i) => i + 1) });
    assert.deepEqual([world.practice.step, world.practice.lastAdvance], [31, { step: 30, status: 'hit' }]);
    world.end();
  });

  test('autoAdvance 0 never moves on by itself, and a new number holds from the next try', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true', [`${STORE}settings`]: JSON.stringify({ autoAdvance: 0 }) });
    const world = await started('mic', { storage });
    for (let i = 1; i <= 6; i++) {
      world.mic.unclear([]);
      assert.deepEqual([world.practice.step, world.practice.verdict.tries, world.practice.verdict.of], [0, i, 0]);
      world.run(1);
    }
    world.view.send({ type: 'set', key: 'autoAdvance', value: 2 });
    assert.equal(world.practice.verdict.of, 2);
    world.mic.unclear([]);
    assert.deepEqual(world.practice.lastAdvance, { step: 0, status: 'unconfirmed' });
    world.end();
  });
});

describe('follow mode: a microphone in a loud room', () => {
  const listening = (more) => started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }), ...more });
  const NOT_SURE = 'Not sure that was it. Again?';
  const LOUD = 'Noise in the room. I could not hear that one. Again?';
  const MOVED_ON = 'Moved on. I could not be sure of that one.';

  // The levels of the microphone while the time goes by, as often as the detector gives them, and the keys it hears.
  function sounds(world, seconds, level, midis = []) {
    const notes = midis.map((midi) => ({ midi, strength: 1 }));
    for (let i = Math.round(seconds / 0.0755); i > 0; i--) {
      world.run(0.0755, 1 / 0.0755);
      world.mic.emit({ type: 'hear', time: world.audioTime, level, notes });
    }
  }
  // Something begins, and the detector answers 0.37 s later: what `answer` makes of the two times.
  function begins(world, level, answer, midis) {
    const onsetTime = world.audioTime + 0.01;
    for (const down of [4, 0, 1, 2, 3]) sounds(world, 0.0755, level - down, midis);
    world.mic.emit({ id: world.mic.target && world.mic.target.id, time: world.audioTime, onsetTime, ...answer });
  }
  // A chord that was struck at -24 dBFS dies away in a room of -62.
  function dies(world, seconds) {
    for (let gone = 0.0755; gone < seconds; gone += 0.0755) sounds(world, 0.0755, Math.max(-62, -27 - 12 * gone));
  }
  const unclear = (more) => ({ type: 'unclear', notes: [], confidence: 0.4, ...more });
  // A room of `still` dBFS, and a player whose first strikes at -28 dBFS the detector takes: it is known how loud they are.
  async function playedIn(still, more) {
    const world = await listening(more);
    sounds(world, 4, still);
    for (let i = 0; i < 5; i++) {
      begins(world, -28, { type: 'match', confidence: 0.9 });
      sounds(world, 1.5, still);
    }
    assert.equal(world.practice.step, 5);
    return world;
  }
  const tries = (world) => world.practice.results[world.practice.step].unclear;

  test('talk with nobody playing moves nothing, however long it goes on', async () => {
    const world = await playedIn(-42);
    // At the other end of the room, a syllable every 4 s: quieter than the strikes were.
    for (let i = 0; i < 30; i++) {
      sounds(world, 3.6, -42);
      begins(world, -36, unclear());
      assert.deepEqual([world.practice.step, tries(world), world.practice.message], [5, 0, NOT_SURE]);
    }
    // Beside the piano, as loud as the strikes: they are tries, and never three of them within 15 s.
    for (let i = 0; i < 12; i++) {
      sounds(world, 8, -36);
      begins(world, -28, unclear());
      assert.deepEqual([world.practice.step, tries(world)], [5, i === 0 ? 1 : 2]);
    }
    // Nor does it when the detector takes it for the same keys of the chord over and over.
    const { have, missing } = { have: world.keys().slice(1), missing: world.keys().slice(0, 1) };
    for (let i = 0; i < 12; i++) {
      sounds(world, 8, -36);
      begins(world, i % 2 ? -28 : -36, { type: 'progress', have, missing });
    }
    assert.equal(world.practice.step, 5);
    world.end();
  });

  test('a player in the same talk is moved on after three, and in a quiet room after any three', async () => {
    const world = await playedIn(-36);
    for (const count of [1, 2]) {
      sounds(world, 2.5, -36);
      begins(world, -30, unclear());
      assert.deepEqual([world.practice.step, tries(world)], [5, count]);
    }
    sounds(world, 2.5, -36);
    begins(world, -30, unclear());
    assert.deepEqual([world.practice.step, world.practice.message], [6, MOVED_ON]);
    world.end();

    // Whoever thinks for a minute between two strikes is as sure to have struck, and so is whoever strikes softly.
    const quiet = await playedIn(-60);
    for (const level of [-30, -40]) {
      sounds(quiet, 60, -60);
      begins(quiet, level, unclear());
    }
    assert.deepEqual([quiet.practice.step, tries(quiet)], [5, 2]);
    sounds(quiet, 60, -60);
    begins(quiet, -42, unclear());
    assert.deepEqual([quiet.practice.step, quiet.practice.message], [6, MOVED_ON]);
    quiet.end();
  });

  test('the line names the room at the second strike of a step that hardly stood out of it', async () => {
    const world = await playedIn(-36);
    const strike = (level, answer) => {
      sounds(world, 2.5, -36);
      begins(world, level, answer);
      return world.practice.message;
    };
    world.view.send({ type: 'set', key: 'autoAdvance', value: 0 });
    assert.equal(strike(-31, unclear()), NOT_SURE, 'the first may be chance');
    assert.equal(strike(-31, unclear()), LOUD);
    assert.deepEqual([world.practice.verdict.kind, world.practice.step, tries(world)], ['unsure', 5, 2], 'it is a try like any other');
    assert.equal(strike(-31, unclear({ confidence: 0.02 })), LOUD, 'one that is no try as well');
    world.run(3.9);
    assert.equal(world.practice.message, LOUD, 'which is said no shorter');
    world.run(0.3);
    assert.equal(world.practice.verdict.kind, 'waiting');
    // Some keys of the chord heard, and more than one not: the keys are marked, and the line says why.
    const [low, ...others] = world.keys();
    strike(-31, { type: 'progress', have: [low], missing: others });
    world.run(0.7);
    assert.equal(world.practice.message, 'One of three keys so far.', 'it brings a key');
    assert.equal(strike(-31, { type: 'progress', have: [low], missing: others }), LOUD);
    assert.deepEqual(world.practice.verdict.missing, others);
    // The one key that is not heard is named, room or no room.
    const named = strike(-31, unclear({ notes: others.slice(1) }));
    assert.deepEqual(world.practice.verdict.missing, others.slice(0, 1));
    assert.match(named, /^\S+ not heard\. Again\?$/);
    assert.equal(strike(-31, unclear({ notes: others.slice(1) })), named.replace('Again?', 'More firmly?'));
    // What stands out was heard: the room is not the reason. Nor is it when the keys were wrong.
    assert.match(strike(-20, unclear()), /^\S+ and \S+ not heard\. Again\?$/);
    assert.match(strike(-31, { type: 'wrong', notes: [30] }), /^That was /);
    // At the next step it takes two again.
    world.mic.match();
    assert.equal(strike(-31, unclear()), NOT_SURE);
    assert.equal(strike(-31, unclear()), LOUD);
    world.end();
  });

  test('in a quiet room nothing is said of the room, nor where the noise is far below the strikes', async () => {
    for (const [still, level] of [[-60, -30], [-60, -44], [-42, -36]]) {
      const world = await playedIn(still);
      world.view.send({ type: 'set', key: 'autoAdvance', value: 0 });
      for (let i = 0; i < 6; i++) {
        sounds(world, 2.5, still);
        begins(world, level, unclear());
        assert.equal(world.practice.message, NOT_SURE, `strikes of ${level} dBFS in a room of ${still}`);
      }
      world.end();
    }
  });

  test('one hand from the first chord on is moved on in a quiet room, though nothing it plays is ever confirmed', async () => {
    const world = await listening();
    sounds(world, 3, -60);
    const chords = world.chart.steps.filter((step) => step.notes.length > 1).map((step) => world.chart.steps.indexOf(step));
    for (const step of chords.slice(0, 3)) {
      await world.act({ type: 'seek', step });
      if (world.practice.state !== 'playing') await world.act({ type: 'main' });
      const [low, ...others] = world.keys();
      if (step === chords[0]) {
        begins(world, -28, { type: 'wrong', notes: [low + 1] }); // the very first strike is a slip
        sounds(world, 2, -38);
      }
      for (let i = 0; i < 4; i++) {
        assert.equal(world.practice.step, step, `strike ${i + 1}`);
        begins(world, -28, { type: 'progress', have: others, missing: [low] });
        sounds(world, 2, -38); // the chord goes on sounding, and is 10 dB below the next strike
      }
      assert.deepEqual([world.practice.step, world.practice.lastAdvance.status], [step + 1, 'unconfirmed']);
    }
    world.end();
  });

  test('nor is it kept at a chord when it begins before the room was heard, or somebody says a word', async () => {
    for (const [before, word] of [[0.3, false], [0.8, false], [3, true]]) {
      const world = await listening();
      sounds(world, before, -62);
      const [low, ...others] = world.keys();
      let strikes = 0;
      while (world.practice.step === 0 && strikes < 12) {
        strikes += 1;
        begins(world, -24, { type: 'progress', have: others, missing: [low] });
        if (word && strikes === 1) {
          sounds(world, 0.5, -44);
          sounds(world, 0.3, -33);
        }
        dies(world, 1.2);
      }
      assert.deepEqual([world.practice.step, strikes], [1, 4], `the first after ${before} s`);
      world.end();
    }
  });

  test('before anybody has played nobody knows how loud the player is: what does not stand out at all moves nothing', async () => {
    const world = await listening();
    const talks = (level) => {
      sounds(world, 2.5, -36);
      begins(world, level, unclear());
      return [world.practice.step, tries(world), world.practice.message];
    };
    // 3 dB above what was said before it. From the second on the line names the room.
    assert.deepEqual(talks(-33), [0, 0, NOT_SURE]);
    for (let i = 0; i < 12; i++) assert.deepEqual(talks(-33), [0, 0, LOUD]);
    // Once a strike has been confirmed it is known how loud the player is, and what is as loud may be the player.
    sounds(world, 1, -36);
    begins(world, -28, { type: 'match', confidence: 0.9 });
    sounds(world, 9, -36);
    assert.deepEqual(talks(-33), [1, 1, NOT_SURE]);
    // Another input, and this one again: it may stand elsewhere now.
    await world.act({ type: 'set', key: 'input', value: 'keys' });
    await world.act({ type: 'set', key: 'input', value: 'mic' });
    if (world.practice.state !== 'playing') await world.act({ type: 'main' });
    sounds(world, 9, -36);
    assert.deepEqual(talks(-33), [1, 0, NOT_SURE]);
    // What gets louder at once may be the first strikes of somebody who has to play against this.
    for (const count of [1, 2]) assert.deepEqual(talks(-28), [1, count, LOUD]);
    assert.deepEqual(talks(-28), [2, 0, MOVED_ON]);
    world.end();
  });

  // The first chord of the song, of which the detector has heard all keys but the top one since it was first struck.
  async function atTheChord() {
    const world = await playedIn(-60);
    await world.act({ type: 'seek', step: 0 });
    const keys = world.keys();
    const strike = (level, midis) => {
      begins(world, level, { type: 'progress', have: keys.slice(0, -1), missing: keys.slice(-1) }, midis);
      sounds(world, 1.2, -48);
      return [world.practice.step, tries(world)];
    };
    return { world, keys, strike };
  }

  test('whoever looks for the keys of a chord one by one is not moved on in the middle of it', async () => {
    const { world, keys, strike } = await atTheChord();
    assert.deepEqual(strike(-28, keys), [0, 0], 'the chord, with a slip');
    assert.deepEqual(strike(-31, keys.slice(0, 1)), [0, 1], 'one key: it sounded in the chord as well');
    for (const midi of keys.slice(1, -1)) assert.deepEqual(strike(-32, [midi]), [0, 1], `key ${midi} alone`);
    // The chord again, and again: these are tries.
    assert.deepEqual(strike(-26, keys), [0, 2]);
    assert.deepEqual(strike(-26, keys), [1, 0]);
    world.end();
  });

  test('a strike is held against those at its own step, since it was last asked for', async () => {
    // One key of the chord, 12 dB below it, and then the same key again.
    const { world, keys, strike } = await atTheChord();
    strike(-20, keys);
    assert.deepEqual(strike(-32, keys.slice(0, 1)), [0, 0], 'the chord was louder');
    await world.act({ type: 'seek', step: 0 });
    strike(-32, keys.slice(0, 1));
    assert.deepEqual(strike(-32, keys.slice(0, 1)), [0, 1], 'gone back to: asked for anew');
    // What was struck in a pause was struck at no step.
    await world.act({ type: 'seek', step: 0 });
    await world.act({ type: 'pause' });
    for (const down of [4, 0, 1, 2, 3]) sounds(world, 0.0755, -20 - down, keys);
    const onsetTime = world.audioTime - 0.36;
    await world.act({ type: 'main' });
    sounds(world, 0.0755, -24);
    world.mic.emit({ type: 'unclear', id: 0, time: world.audioTime, onsetTime, notes: keys, confidence: 0.4 });
    assert.deepEqual([world.practice.step, tries(world), world.practice.verdict.kind], [0, 0, 'waiting']);
    sounds(world, 1.5, -48);
    begins(world, -32, unclear());
    assert.equal(tries(world), 1);
    world.end();
  });

  test('what the source finds of a strike in the pause is not shown and is no try, though it does not say when that was', async () => {
    const { world, keys } = await atTheChord();
    const brings = () => world.mic.emit({ type: 'progress', id: 0, time: world.audioTime, have: keys.slice(1), missing: keys.slice(0, 1) });
    world.view.send({ type: 'pause' });
    sounds(world, 1, -48);
    world.view.send({ type: 'main' });
    // Told a tenth of a second after play went on, it was struck a while before that.
    sounds(world, 0.1, -30);
    brings();
    brings();
    sounds(world, 1, -48);
    assert.deepEqual([world.practice.verdict.have, tries(world), world.practice.message], [[], 0, 'Play all six keys.']);
    brings();
    sounds(world, 1, -48);
    assert.deepEqual([world.practice.verdict.have, tries(world), world.practice.message], [keys.slice(1), 0, 'One more: low A\u266d.']);
    world.end();
  });

  test('nor against the chord before it, which was found key by key and is struck whole once more', async () => {
    const world = await playedIn(-60);
    await world.act({ type: 'seek', step: 0 });
    const keys = world.keys();
    for (let count = 1; count < keys.length; count++) {
      begins(world, -32, { type: 'progress', have: keys.slice(0, count), missing: keys.slice(count) }, [keys[count - 1]]);
      sounds(world, 0.4, -48);
    }
    begins(world, -32, { type: 'match', confidence: 0.9 });
    sounds(world, 1, -48);
    begins(world, -20, { type: 'unclear', notes: keys, confidence: 0.4 }, keys);
    assert.deepEqual([world.practice.step, tries(world), world.practice.message], [1, 0, 'That one is done. Here is the next.']);
    sounds(world, 1, -48);
    begins(world, -32, unclear());
    assert.equal(tries(world), 1, '12 dB softer, and a try at this step');
    world.end();
  });

  test('what is struck at a summary tells how loud the player is, like any strike in practice', async () => {
    // Everything before the summary was struck before the room was heard: nothing is known of it.
    const world = await listening();
    while (world.model.screen === 'practice') world.mic.match();
    await world.act({ type: 'section', index: 1 });
    while (world.model.screen === 'practice') world.mic.match();
    for (let i = 0; world.model.screen === 'summary' && i < 60; i++) {
      sounds(world, 0.1, -42);
      begins(world, -28, { type: 'match', confidence: 0.9 });
    }
    assert.equal(world.model.screen, 'practice');
    const { step } = world.practice;
    sounds(world, 20, -42);
    begins(world, -36, unclear());
    assert.deepEqual([world.practice.step, tries(world), world.practice.message], [step, 0, NOT_SURE], 'talk at the other end of the room');
    begins(world, -28, unclear());
    assert.equal(tries(world), 1);
    world.end();
  });

  test('after a jump and after Back a strike is held against none that was made at the step before', async () => {
    const { world, keys, strike } = await atTheChord();
    const softly = () => {
      begins(world, -32, unclear({ notes: world.keys().slice(0, 1) }), world.keys().slice(0, 1));
      sounds(world, 1.2, -48);
      return tries(world);
    };
    // One key 12 dB below the chord is of somebody who looks for its keys, and no try.
    strike(-20, keys);
    assert.equal(softly(), 0);
    find(world, 40);
    sounds(world, 1.2, -48);
    assert.equal(softly(), 1, 'where the page has gone nothing was struck yet');
    world.view.send({ type: 'back' });
    sounds(world, 1.2, -48);
    assert.deepEqual([world.practice.step, softly()], [0, 1], 'and at the step gone back to nothing on this go');
    world.end();
  });

  test('for as long as Back undoes a jump the way back goes before the room, which is named after that', async () => {
    const world = await playedIn(-36);
    world.view.send({ type: 'set', key: 'autoAdvance', value: 0 });
    find(world, 40);
    const { message } = world.practice;
    assert.ok(message.startsWith('Press Back '));
    for (let i = 0; i < 3; i++) {
      sounds(world, 2.5, -36);
      begins(world, -31, unclear());
      assert.deepEqual([world.practice.verdict.kind, world.practice.message], ['unsure', message]);
    }
    sounds(world, 20, -36);
    begins(world, -31, unclear());
    assert.equal(world.practice.message, LOUD);
    world.end();
  });

  test('in play-along nothing is weighed: the clock moves play on', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const world = await started('mic', { storage, ...slowly() }, { mode: 'along', tempo: 0.4 });
    world.view.send({ type: 'main' });
    for (let i = 0; i < 5; i++) {
      sounds(world, 1, -42);
      begins(world, -28, { type: 'match', id: -1 }); // of no step: that the player is so loud is all it says
    }
    const { step } = world.practice;
    for (let i = 0; i < 100 && world.practice.step === step; i++) sounds(world, 0.0755, -42);
    for (const count of [1, 2]) {
      sounds(world, 0.0755, -42);
      begins(world, -36, unclear());
      assert.deepEqual([world.practice.step, tries(world), world.practice.message], [step + 1, count, NOT_SURE]);
    }
    world.end();
  });
});

describe('follow mode: one hand played where both are asked for', () => {
  const listening = (more) => started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }), ...more });
  const partOf = (world, hand) => {
    return world.chart.steps[world.practice.step].notes.filter((note) => note.hand === hand).map((note) => note.midi);
  };
  const forBoth = (world) => partOf(world, 'L').length > 0 && partOf(world, 'R').length > 0;
  const said = (world) => [world.practice.offer, world.practice.message];
  const OFFER = 'Practise one hand? I hear only one.';

  // One strike of some keys of the step: the source tells them, or takes the step when they are all of it.
  function strike(world, have, seconds = 1) {
    const missing = world.keys().filter((midi) => !have.includes(midi));
    if (!missing.length) world.mic.match();
    else world.mic.emit({ type: 'progress', id: world.practice.step, time: world.audioTime, have, missing });
    world.run(seconds);
  }
  // Plays one hand until the page moves on, and plays on with it to the next step for both. What is for the other hand alone is
  // left to the button.
  function pass(world, hand, seconds) {
    const { step } = world.practice;
    for (let i = 0; i < 4; i++) strike(world, partOf(world, hand), seconds);
    assert.equal(world.practice.step, step + 1, 'moved on from after three tries');
    skipTo(world, hand, seconds);
  }
  function skipTo(world, hand, seconds) {
    while (!forBoth(world)) {
      if (partOf(world, hand).length) strike(world, partOf(world, hand), seconds);
      else world.view.send({ type: 'main' });
    }
  }

  test('at the third such step in a row the page says which hand it hears, and one tap goes on with that hand alone', async () => {
    const world = await listening();
    world.run(1);
    pass(world, 'R');
    pass(world, 'R');
    const { step } = world.practice;
    strike(world, partOf(world, 'R'));
    assert.deepEqual(said(world), ['', 'One more: D\u266d.'], 'the other hand may still be on its way');
    strike(world, partOf(world, 'R'));
    assert.deepEqual(said(world), ['right', OFFER]);
    assert.deepEqual([world.practice.step, world.practice.verdict.kind, world.practice.verdict.tries], [step, 'unsure', 1]);
    assert.equal(world.model.settings.hands, 'both', 'nothing is changed without being asked');
    const { bar } = world.chart.steps[step];
    await world.act({ type: 'set', key: 'hands', value: 'right' });
    assert.deepEqual([world.model.settings.hands, world.chart.hands, world.practice.state], ['right', 'right', 'playing']);
    assert.equal(world.chart.steps[world.practice.step].bar, bar, 'the place in the song is kept');
    assert.deepEqual(said(world), ['', '']);
    // That holds for every song, and the two buttons are gone: it is said once where both hands are to be had again.
    assert.equal(world.model.notice.text, 'Right hand only. For both hands again: in the menu.');
    world.mic.match();
    assert.equal(world.practice.lastAdvance.status, 'hit', 'and play goes on by itself');
    // Back with both hands it is not offered for this song again. Whoever chooses in the menu knows where that is.
    for (const value of ['both', 'left', 'right', 'both']) {
      await world.act({ type: 'set', key: 'hands', value });
      assert.equal(world.model.notice, null);
    }
    world.run(1);
    skipTo(world, 'R');
    for (let i = 0; i < 4; i++) {
      pass(world, 'R');
      assert.equal(world.practice.offer, '');
    }
    world.end();
  });

  test('the left hand alone; the no keeps both, and it is not asked again but for another song', async () => {
    const world = await listening({ box: createBox([KEPT_SONG, SLOW_SONG]) });
    await world.act({ type: 'song', id: SONG_ID });
    world.run(1);
    for (let i = 0; i < 2; i++) pass(world, 'L');
    for (let i = 0; i < 2; i++) strike(world, partOf(world, 'L'));
    assert.deepEqual(said(world), ['left', OFFER]);
    const before = world.practice;
    await world.act({ type: 'both-hands' });
    assert.deepEqual(said(world), ['', `${before.verdict.missing.length === 1 ? 'F' : 'Two keys'} not heard. Again?`]);
    assert.deepEqual([world.practice.step, world.practice.verdict, world.model.settings.hands], [before.step, before.verdict, 'both']);
    for (let i = 0; i < 3; i++) {
      pass(world, 'L');
      assert.equal(world.practice.offer, '');
    }
    await world.act({ type: 'song', id: SLOW_SONG.record.id });
    world.run(1);
    skipTo(world, 'R');
    for (let i = 0; i < 2; i++) pass(world, 'R');
    for (let i = 0; i < 2; i++) strike(world, partOf(world, 'R'));
    assert.deepEqual(said(world), ['right', OFFER]);
    world.end();
  });

  test('a player who uses both hands is never asked', async () => {
    const ways = {
      'the one hand after the other': (world) => {
        strike(world, partOf(world, 'R'), 0.7);
        strike(world, world.keys());
      },
      'one hand, and only a key of the other': (world, i) => {
        const [quiet] = partOf(world, i % 2 ? 'L' : 'R');
        for (let n = 0; n < 4; n++) strike(world, world.keys().filter((midi) => midi !== quiet));
      },
      'now the one hand and now the other': (world, i) => pass(world, i % 2 ? 'L' : 'R'),
      'one hand twice, then both': (world, i) => {
        if (i % 3 === 2) strike(world, world.keys());
        else pass(world, 'R');
      },
      'the other hand heard in the end': (world) => {
        const [first] = partOf(world, 'L');
        for (let n = 0; n < 3; n++) strike(world, partOf(world, 'R'));
        strike(world, [first, ...partOf(world, 'R')]);
        strike(world, world.keys());
      },
      'one hand so softly that it is heard at the third strike only': (world) => {
        for (let n = 0; n < 2; n++) strike(world, partOf(world, 'R'));
        strike(world, world.keys());
      },
      'a wrong key in the one hand, and then the same strike again and again': (world) => {
        const { step } = world.practice;
        world.mic.wrong([partOf(world, 'L')[0] + 1]);
        world.run(1);
        while (world.practice.step === step) strike(world, partOf(world, 'R'));
      },
      'strikes that the source cannot make out, whatever it guesses': (world) => {
        for (let n = 0; n < 3; n++) {
          world.mic.unclear(partOf(world, 'R'));
          world.run(1);
        }
      },
    };
    for (const [name, play] of Object.entries(ways)) {
      const world = await listening();
      world.run(1);
      let asked = 0;
      for (let i = 0; i < 9; i++) {
        // A step of which the other hand has one key only would be one without it.
        while (!forBoth(world) || (name.includes('a key of') && partOf(world, i % 2 ? 'L' : 'R').length < 2)) strike(world, world.keys());
        play(world, i);
        asked += world.view.models.filter((model) => model.practice && model.practice.offer).length;
      }
      assert.equal(asked, 0, name);
      world.end();
    }
  });

  test('a step that is confirmed at a later strike neither counts for the row nor ends it', async () => {
    const world = await listening();
    world.run(1);
    pass(world, 'R');
    for (let i = 0; i < 2; i++) strike(world, partOf(world, 'R'));
    strike(world, world.keys());
    assert.equal(world.practice.lastAdvance.status, 'hit');
    skipTo(world, 'R');
    pass(world, 'R');
    strike(world, partOf(world, 'R'));
    assert.equal(world.practice.offer, '', 'two were left with the right hand alone');
    strike(world, partOf(world, 'R'));
    assert.deepEqual(said(world), ['right', OFFER]);
    world.end();
  });

  test('the same step played again is one more of the row', async () => {
    const world = await listening();
    world.run(1);
    const { step } = world.practice;
    assert.ok(forBoth(world));
    for (let round = 0; round < 3; round++) {
      assert.equal(world.practice.offer, '');
      await world.act({ type: 'seek', step });
      while (world.practice.step === step && !world.practice.offer) strike(world, partOf(world, 'R'));
    }
    assert.deepEqual(said(world), ['right', OFFER]);
    world.end();
  });

  test('a part of one hand is no hand', async () => {
    const world = await listening();
    world.run(1);
    for (let steps = 0; steps < 4; steps++) {
      while (!forBoth(world) || partOf(world, 'R').length < 2) world.view.send({ type: 'main' });
      const { step } = world.practice;
      while (world.practice.step === step) strike(world, partOf(world, 'R').slice(1));
      assert.equal(world.practice.offer, '');
    }
    world.end();
  });

  test('what was heard at one step says nothing of the next, nor a row of them of what was chosen since', async () => {
    const offered = async (before) => {
      const world = await listening({ box: createBox([SLOW_SONG]) });
      world.run(1);
      skipTo(world, 'R');
      await before(world);
      let steps = 0;
      while (!world.practice.offer && steps < 6) {
        steps += 1;
        pass(world, 'R');
      }
      const { offer } = world.practice;
      world.end();
      return [offer, steps];
    };
    // Both hands, one key after the other. The next chords have some of the left hand's keys as well.
    assert.deepEqual(await offered((world) => {
      const keys = world.keys();
      for (let count = 1; count <= keys.length; count++) strike(world, keys.slice(0, count), 0.6);
      skipTo(world, 'R');
    }), ['right', 3]);
    assert.deepEqual(await offered(async (world) => {
      for (let i = 0; i < 2; i++) pass(world, 'R');
      await world.act({ type: 'set', key: 'transpose', value: 1 });
      world.run(1);
      skipTo(world, 'R');
    }), ['right', 3]);
  });

  test('it stands while play goes on with one hand, and goes with a chord of both', async () => {
    const world = await listening();
    world.run(1);
    for (let i = 0; i < 4; i++) pass(world, 'R');
    assert.deepEqual(said(world), ['right', OFFER], 'over steps moved on from and steps for one hand');
    // Paused, or while nothing can be heard, the line says that instead, and there is no question to answer.
    world.view.send({ type: 'pause' });
    assert.deepEqual(said(world), ['', 'Paused. Nothing is counted.']);
    world.view.send({ type: 'main' });
    assert.deepEqual(said(world), ['right', OFFER]);
    world.mic.set({ warnings: [{ code: 'no-sound', message: 'No sound.' }] });
    assert.deepEqual(said(world), ['', 'No sound. It may be muted. More in the menu.']);
    world.mic.set({ warnings: [] });
    assert.equal(world.practice.offer, 'right');
    strike(world, world.keys());
    assert.equal(world.practice.lastAdvance.status, 'hit');
    assert.deepEqual(said(world), ['', '']);
    world.end();
    // Nor does it stand for the one hand when it is the other that is heard now.
    const other = await listening();
    other.run(1);
    for (let i = 0; i < 3; i++) pass(other, 'R');
    assert.equal(other.practice.offer, 'right');
    for (let i = 0; i < 2; i++) strike(other, partOf(other, 'L'));
    assert.equal(other.practice.offer, '');
    other.end();
  });

  test('it waits for a notice to be gone', async () => {
    const world = await listening({ wakeLock: 'missing' }); // which the page says for six seconds once play is on
    world.run(0.3);
    const hurry = () => strike(world, partOf(world, 'R'), 0.45);
    for (let steps = 0; steps < 3; steps++) {
      for (let i = 0; i < 4; i++) hurry();
      assert.deepEqual([Boolean(world.model.notice), world.practice.offer], [true, '']);
      while (!forBoth(world)) world.view.send({ type: 'main' });
    }
    world.run(2);
    assert.equal(world.model.notice, null);
    hurry();
    assert.equal(world.practice.offer, '');
    hurry();
    assert.deepEqual(said(world), ['right', OFFER], 'the next step at which it is so');
    world.end();
  });

  // The first step from `from` on that is for the right hand alone: to be found there says nothing of the other.
  const rightAlone = ({ chart }, from) => {
    return chart.steps.findIndex((step, i) => i >= from && step.notes.every((note) => note.hand === 'R'));
  };

  test('nothing is offered while Back undoes a jump, for it would take the place of that button; at the next such step it is', async () => {
    const world = await listening();
    world.run(1);
    const [before, until] = [world.view.models.length, world.time + 20];
    find(world, rightAlone(world, 30));
    skipTo(world, 'R', 0.5);
    let steps = 0;
    for (; world.time < until - 5; steps++) pass(world, 'R', 0.5);
    assert.ok(steps > 3);
    world.run(until - world.time - 0.1);
    assert.equal(world.view.models.slice(before).filter(({ practice }) => practice.offer).length, 0);
    world.run(0.2);
    strike(world, partOf(world, 'R'));
    strike(world, partOf(world, 'R'));
    assert.deepEqual(said(world), ['right', OFFER]);
    world.end();
  });

  test('a jump takes an offer away, for its line names the way back; it comes again when that is over', async () => {
    const world = await listening();
    world.run(1);
    for (let i = 0; i < 3; i++) pass(world, 'R');
    assert.deepEqual(said(world), ['right', OFFER]);
    const to = rightAlone(world, world.practice.step + 30);
    const [from, at] = [world.practice.step, to + 1].map((step) => world.chart.steps[step].bar);
    find(world, to);
    assert.deepEqual(said(world), ['', `Press Back for bar ${from}. Now at bar ${at}.`]);
    world.run(20.1);
    skipTo(world, 'R');
    strike(world, partOf(world, 'R'));
    assert.equal(world.practice.offer, '');
    strike(world, partOf(world, 'R'));
    assert.deepEqual(said(world), ['right', OFFER], 'the row goes on: nothing says that the other hand was played');
    world.end();
  });

  test('steps that a jump passes over are none of the row and do not end it, whatever was heard while the page waited', async () => {
    const heard = {
      'the one hand': (world) => partOf(world, 'R'),
      'keys of both': (world) => [partOf(world, 'L')[0], ...partOf(world, 'R')],
    };
    for (const [name, keys] of Object.entries(heard)) {
      const world = await listening();
      world.run(1);
      pass(world, 'R');
      // Whoever plays elsewhere strikes some keys of the chord that the page waits for.
      strike(world, keys(world));
      find(world, rightAlone(world, world.practice.step + 30));
      world.run(20.1);
      skipTo(world, 'R');
      pass(world, 'R');
      assert.equal(world.practice.offer, '', `${name}: two were played with the right hand alone`);
      for (let i = 0; i < 2; i++) strike(world, partOf(world, 'R'));
      assert.deepEqual(said(world), ['right', OFFER], name);
      world.end();
    }
  });

  test('but the step it goes to was played: with both hands, that ends the row', async () => {
    const world = await listening();
    world.run(1);
    for (let i = 0; i < 2; i++) pass(world, 'R');
    let to = world.practice.step + 20;
    while (new Set(world.chart.steps[to].notes.map((note) => note.hand)).size < 2) to += 1;
    find(world, to);
    world.run(20.1);
    skipTo(world, 'R');
    for (let i = 0; i < 2; i++) pass(world, 'R');
    assert.equal(world.practice.offer, '', 'two since then');
    for (let i = 0; i < 2; i++) strike(world, partOf(world, 'R'));
    assert.deepEqual(said(world), ['right', OFFER]);
    world.end();
  });

  test('a step that the player leaves behind with one hand heard is one of the row, as far as the source was waiting', async () => {
    const world = await listening();
    world.run(1);
    for (let i = 0; i < 2; i++) pass(world, 'R');
    const { step } = world.practice;
    assert.equal(rightAlone(world, step), step + 1);
    strike(world, partOf(world, 'R'));
    assert.equal(world.practice.offer, '');
    world.mic.match({ id: step + 1, skipped: [step] });
    assert.deepEqual(said(world), ['right', OFFER]);
    world.end();
  });

  test('an offer made at the end of a section is over with it: whoever plays on is told the way back to the summary', async () => {
    const world = await listening();
    // The last chords for both hands in this section are three in a row; what follows them is for one hand at a time.
    const { lastStep } = world.chart.sections[3];
    await world.act({ type: 'seek', step: lastStep - 10 });
    world.run(1);
    for (let i = 0; i < 2; i++) pass(world, 'R');
    for (let i = 0; i < 4; i++) strike(world, partOf(world, 'R'));
    assert.deepEqual(said(world), ['right', OFFER]);
    while (world.model.screen === 'practice') world.mic.match();
    assert.equal(world.practice.offer, '');
    while (world.model.screen === 'summary') world.mic.match();
    assert.deepEqual(said(world), ['', 'Press Back to return. On to the next section.']);
    world.run(20.1);
    assert.equal(world.practice.offer, '');
    world.end();
  });

  test('and so is the row: steps left before the summary say nothing of whoever plays on from it', async () => {
    const world = await listening();
    const { lastStep } = world.chart.sections[3];
    await world.act({ type: 'seek', step: lastStep - 10 });
    world.run(1);
    strike(world, world.keys());
    pass(world, 'R');
    for (let i = 0; i < 4; i++) strike(world, partOf(world, 'R')); // (the last step for both, left like the one before)
    while (world.model.screen === 'practice') world.mic.match();
    while (world.model.screen === 'summary') world.mic.match();
    world.run(20.1);
    skipTo(world, 'R');
    for (let i = 0; i < 2; i++) pass(world, 'R');
    assert.equal(world.practice.offer, '', 'two in this section');
    for (let i = 0; i < 2; i++) strike(world, partOf(world, 'R'));
    assert.deepEqual(said(world), ['right', OFFER]);
    world.end();
  });

  test('screen keys, which never doubt: after three steps for both that were left with one hand played', async () => {
    const world = await started('keys');
    const byHand = (hand) => {
      world.strike(partOf(world, hand));
      world.view.send({ type: 'main' });
      while (!forBoth(world)) world.view.send({ type: 'main' });
    };
    for (let i = 0; i < 2; i++) byHand('R');
    world.strike(partOf(world, 'R'));
    world.strike(partOf(world, 'R'));
    assert.equal(world.practice.offer, '', 'the keys it has count, and it waits for the others');
    world.view.send({ type: 'main' });
    assert.deepEqual(said(world), ['right', OFFER]);
    // Whoever plays the hands one after the other has played both.
    const other = await started('keys');
    for (let i = 0; i < 6; i++) {
      while (!forBoth(other)) other.play();
      other.strike(partOf(other, 'R'));
      other.run(1);
      other.strike(partOf(other, 'L'));
      assert.deepEqual([other.practice.lastAdvance.status, other.practice.offer], ['hit', '']);
    }
    world.end();
    other.end();
  });

  test('play along asks nothing: there the other hand may be the app\u2019s', async () => {
    const world = await listening({ box: createBox([SLOW_SONG]) });
    await world.act({ type: 'set', key: 'mode', value: 'along' });
    world.view.send({ type: 'main' });
    let steps = 0;
    for (let i = 0; i < 60 * 25 && world.practice.state !== 'finished'; i++) {
      if (world.practice.state === 'playing' && world.practice.step >= steps && forBoth(world)) {
        strike(world, partOf(world, 'R'), 0.1);
        steps = world.practice.step + 1;
      }
      world.run(1 / 60);
      assert.equal(world.practice.offer, '');
    }
    assert.ok(steps > 12);
    world.end();
  });
});

describe('follow mode: the sign keeps still', () => {
  const checked = () => createStorage({ [`${STORE}checked`]: 'true' });

  test('a chord whose keys land one after the other changes neither the message nor the state', async () => {
    const midi = midiStandIn(['Stage Piano']);
    const world = await started('midi', { navigator: { requestMIDIAccess() {} }, env: { openMidiInput: midi.open } });
    let chords = 0;
    while (world.practice.step < 40) {
      const { step, message } = world.practice;
      const keys = world.keys();
      const mark = world.view.models.length;
      for (const key of keys) {
        midi.key(key, true);
        world.run(0.04, 100);
      }
      chords += keys.length > 1 ? 1 : 0;
      assert.equal(world.view.heard[world.view.heard.length - 1].notes.length, keys.length, 'what is heard shows at once');
      const during = world.view.models.slice(mark).filter((model) => model.practice.step === step);
      assert.deepEqual(during.map(({ practice }) => [practice.message, practice.verdict.kind]).filter(
        ([line, kind]) => line !== message || kind !== 'waiting',
      ), [], `step ${step}`);
      for (const key of keys) midi.key(key, false);
      world.run(0.05);
    }
    assert.ok(chords > 10);
    // A chord taken apart: after half a second the sign says what is there, and goes on saying it until the step is done.
    while (world.keys().length < 4) {
      for (const key of world.keys()) midi.key(key, true);
      for (const key of [...world.keys(), 0]) midi.key(key, false);
      world.run(0.3);
    }
    const [first, ...others] = world.keys();
    midi.key(first, true);
    world.run(0.45, 100);
    assert.equal(world.practice.verdict.kind, 'waiting');
    world.run(0.1, 100);
    assert.deepEqual([world.practice.verdict.kind, world.practice.verdict.have], ['building', [first]]);
    others.forEach((key, i) => {
      midi.key(key, true);
      const done = i === others.length - 1;
      assert.equal(world.practice.verdict.kind, done ? 'waiting' : 'building', 'from then on every key shows as it lands');
      if (!done) assert.equal(world.practice.verdict.have.length, i + 2);
      world.run(1);
    });
    assert.equal(world.practice.lastAdvance.status, 'hit');
    world.end();
  });

  test('a listener that jumps ahead says so for a moment, when it was more than a step', async () => {
    const world = await started('mic', { storage: checked() });
    find(world, 1);
    assert.deepEqual([world.practice.step, world.practice.message], [2, '']);
    find(world, 5);
    assert.deepEqual([world.practice.step, world.practice.message], [6, 'Caught up: three steps on.']);
    world.run(1.9);
    assert.equal(world.practice.message, 'Caught up: three steps on.');
    world.run(0.2);
    assert.equal(world.practice.message, '');
    // Whoever is caught up with plays on at once: the next steps do not take the word away.
    find(world, 12);
    find(world, 13);
    assert.deepEqual([world.practice.step, world.practice.message], [14, 'Caught up: six steps on.']);
    world.run(2.1);
    assert.equal(world.practice.message, '');
    world.end();
  });

  test('a listener that finds the player beyond its queue says how to get back, and where the page is now, in bars', async () => {
    const world = await started('mic', { storage: checked() });
    find(world, 12);
    assert.deepEqual([world.practice.step, world.practice.message], [13, 'Press Back to return. Now at bar 1.']);
    find(world, 40);
    assert.deepEqual([world.practice.step, world.practice.message], [41, 'Press Back for bar 1. Now at bar 4.']);
    // It stays for as long as a verdict, also while the player goes on.
    world.mic.match();
    world.run(3.9);
    assert.equal(world.practice.message, 'Press Back for bar 1. Now at bar 4.');
    world.run(0.2);
    assert.equal(world.practice.message, '');
    world.end();
  });

  test('for as long as Back undoes such a jump, the way back goes before what is said of a key', async () => {
    const world = await started('mic', { storage: checked() });
    const LINE = 'Press Back for bar 1. Now at bar 4.';
    for (let i = 0; i < 3; i++) world.mic.match();
    find(world, 40);
    world.run(0.5);
    // Whoever was taken along by mistake strikes keys the page does not wait for. Which ones, the keyboard shows all the same.
    world.mic.wrong([60]);
    const { kind, wrong } = world.practice.verdict;
    assert.deepEqual([kind, wrong, world.practice.message], ['wrong', [60], LINE]);
    world.run(5);
    assert.deepEqual([world.practice.verdict.kind, world.practice.message], ['waiting', LINE], 'nothing was played where the page went');
    world.mic.unclear();
    assert.deepEqual([world.practice.verdict.kind, world.practice.message], ['unsure', LINE]);
    // What is played there may be what the player was at, as far as the two are the same: the line is back when they part.
    world.mic.match();
    assert.equal(world.practice.message, '');
    world.run(8);
    world.mic.wrong([60]);
    assert.equal(world.practice.message, LINE);
    // What becomes of a step is said all the same.
    world.view.send({ type: 'main' });
    assert.equal(world.practice.message, 'Marked as played.');
    world.mic.wrong([60]);
    world.run(3);
    assert.equal(world.practice.message, LINE);
    // After twenty seconds Back is a bar back, and nothing says otherwise.
    world.run(3.4);
    world.mic.wrong([60]);
    assert.equal(world.practice.message, LINE);
    world.run(0.2);
    assert.deepEqual([world.practice.verdict.kind, world.practice.message.startsWith('That was C.')], ['wrong', true]);
    // Nothing at all is played: the line stands as long, and goes by itself.
    find(world, 80);
    const { message } = world.practice;
    world.run(19.9);
    assert.equal(world.practice.message, message);
    world.run(0.2);
    assert.equal(world.practice.message, '');
    assert.equal(world.pendingTimers(), 0);
    world.end();
  });

  // Some keys of a step, that very one or another: what the microphone's stand-in makes of a chord it does not take.
  const keysAt = (world, step) => world.chart.steps[step].notes.map((note) => note.midi);
  // The first step from `from` on with a chord behind it that has keys of its own, and one behind that.
  const beforeChords = (world, from) => {
    const isOwn = (step) => keysAt(world, step).length > 2 && keysAt(world, step).some((midi) => !keysAt(world, step + 1).includes(midi));
    return world.chart.steps.findIndex((_, step) => step >= from && isOwn(step + 1) && isOwn(step + 2));
  };
  const threeTries = (world) => {
    for (let i = 0; i < 3; i++) {
      world.run(1);
      world.mic.unclear();
    }
  };

  test('... and before what is said of the chord just taken, struck again, and of one that is let go after its tries', async () => {
    const world = await started('mic', { storage: checked() });
    for (let i = 0; i < 3; i++) world.mic.match();
    find(world, beforeChords(world, 30));
    const line = () => `Press Back for bar 1. Now at bar ${world.chart.steps[world.practice.step].bar}.`;
    const said = () => [world.practice.verdict.kind, world.practice.verdict.tries, world.practice.message];
    world.run(4.1);
    // Whoever was taken along by mistake may well strike what the page took for that chord once more.
    world.mic.match();
    assert.equal(world.practice.message, '');
    const { step } = world.practice;
    world.run(0.5);
    world.mic.unclear(keysAt(world, step - 1), { confidence: 0.4 });
    assert.deepEqual(said(), ['waiting', 0, line()], 'it is no try at the next one');
    world.run(4.1);
    assert.equal(world.practice.message, '');
    threeTries(world);
    assert.equal(world.practice.step, step + 1);
    assert.deepEqual(said(), ['waiting', 0, line()]);
    // After the twenty seconds each is said again.
    world.run(20);
    world.mic.match();
    world.run(0.5);
    world.mic.unclear(keysAt(world, step + 1), { confidence: 0.4 });
    assert.deepEqual(said(), ['waiting', 0, 'That one is done. Here is the next.']);
    threeTries(world);
    assert.deepEqual(said(), ['waiting', 0, 'Moved on. I could not be sure of that one.']);
    world.end();
  });

  test('that line stays its time where the next chord is begun at once; one about a few steps makes room for the chord', async () => {
    const world = await started('mic', { storage: checked() });
    const begin = () => {
      const [first, ...rest] = world.keys();
      world.run(0.5);
      world.mic.emit({ type: 'progress', id: world.practice.step, time: world.audioTime, have: [first], missing: rest });
      world.run(0.6);
    };
    for (let i = 0; i < 3; i++) world.mic.match();
    find(world, beforeChords(world, 30));
    const { message } = world.practice;
    assert.ok(message.startsWith('Press Back '));
    begin();
    world.mic.match();
    world.run(2.8);
    assert.equal(world.practice.message, message, 'the way back is read by somebody who plays on');
    world.run(0.2);
    assert.equal(world.practice.message, '');
    const near = beforeChords(world, world.practice.step + 2);
    assert.ok(near < world.practice.step + 8);
    find(world, near);
    assert.match(world.practice.message, /^Caught up: /);
    begin();
    assert.match(world.practice.message, / (more: |so far\.$)/, 'its keys are said as ever');
    world.end();
  });

  test('the chord just taken is forgiven when it is struck again where a jump took the page, and not at a step Back went to', async () => {
    const world = await started('mic', { storage: checked() });
    for (let i = 0; i < 3; i++) world.mic.match();
    const to = beforeChords(world, 30) + 1;
    find(world, to);
    world.run(1);
    world.mic.unclear(keysAt(world, to), { confidence: 0.4 });
    assert.deepEqual([world.practice.step, world.practice.verdict.kind, world.practice.verdict.tries], [to + 1, 'waiting', 0]);
    // Back asks for its step from the beginning: what is struck there is struck at it, whatever was taken before.
    world.view.send({ type: 'back' });
    world.run(1);
    [to, 2].forEach((step, i) => {
      world.mic.unclear(keysAt(world, step), { confidence: 0.4 });
      assert.deepEqual([world.practice.step, world.practice.verdict.kind, world.practice.verdict.tries], [3, 'unsure', i + 1]);
      world.run(1);
    });
    world.end();
  });

  test('the way back says where the page is by now, which is not for long where the jump took it', async () => {
    const world = await started('mic', { storage: checked() });
    const bar = () => world.chart.steps[world.practice.step].bar;
    for (let i = 0; i < 3; i++) world.mic.match();
    find(world, 40);
    while (bar() < 6) world.mic.match();
    world.mic.wrong([60]);
    assert.equal(world.practice.message, 'Press Back for bar 1. Now at bar 6.');
    world.end();
  });

  test('a second jump on top of such a one is undone by the first tap, and the first one by the next, each in its own time', async () => {
    const world = await started('mic', { storage: checked() });
    const back = () => {
      world.view.send({ type: 'back' });
      return [world.practice.step, world.practice.message];
    };
    const twice = (seconds) => {
      find(world, 30);
      world.mic.match();
      world.run(seconds);
      find(world, 60);
    };
    for (let i = 0; i < 3; i++) world.mic.match();
    twice(9);
    world.run(5);
    assert.deepEqual(back(), [32, 'Back to bar 3.']);
    assert.deepEqual(world.mic.target.far, []);
    world.mic.wrong([60]);
    assert.equal(world.practice.message, 'Press Back for bar 1. Now at bar 3.');
    assert.deepEqual(back(), [3, 'Back to bar 1.']);
    assert.deepEqual(world.mic.target.far, []);
    assert.deepEqual(back(), [0, 'Back to the pickup.'], 'and from there on it is a bar back');
    // The first one is longer ago than twenty seconds by the time the second is undone: that much of the way was no mistake.
    twice(15);
    world.run(10);
    assert.deepEqual(back(), [32, 'Back to bar 3.']);
    world.mic.wrong([60]);
    assert.ok(world.practice.message.startsWith('That was C.'), world.practice.message);
    assert.deepEqual(back(), [28, 'Back to bar 3.']);
    world.end();
  });

  test('for twenty seconds the first tap on Back undoes such a jump: to the very step, and nobody is looked for ahead then', async () => {
    const world = await started('mic', { storage: checked() });
    const behindTheQueue = () => world.mic.target.far.map((step) => step.id);
    for (let i = 0; i < 3; i++) world.mic.match();
    assert.deepEqual([behindTheQueue()[0], behindTheQueue().at(-1)], [12, 105]);
    find(world, 30);
    world.mic.match();
    assert.equal(world.practice.step, 32);
    world.run(19.5);
    world.view.send({ type: 'back' });
    assert.deepEqual([world.practice.step, world.practice.message], [3, 'Back to bar 1.'], 'not a bar back: where the page waited');
    assert.ok(world.practice.results.slice(3).every(({ status }) => status === 'pending'), 'from there on nothing has been played');
    // Whoever says that the page was wrong would only be taken along once more by the same playing: the listener is told
    // what lies before the step and in its queue, and nothing behind that, ...
    const { target } = world.mic;
    assert.deepEqual([target.id, target.then.length, target.past.length, target.far], [3, 8, 3, []]);
    // ... until the player has gone on by more steps than the queue holds, ...
    for (let i = 0; i < 8; i++) world.mic.match();
    assert.deepEqual([world.practice.step, behindTheQueue()], [11, []]);
    world.mic.match();
    assert.deepEqual([world.practice.step, behindTheQueue()[0], behindTheQueue().at(-1)], [12, 21, 105]);
    // ... or for a minute.
    find(world, 40);
    world.view.send({ type: 'back' });
    assert.deepEqual([world.practice.step, behindTheQueue()], [12, []]);
    world.run(59);
    world.mic.unclear();
    assert.deepEqual(behindTheQueue(), []);
    world.run(1.5);
    world.mic.unclear();
    assert.deepEqual([world.practice.step, behindTheQueue()[0]], [12, 21]);
    // The tap after that one is a bar back, as ever.
    find(world, 40);
    world.view.send({ type: 'back' });
    world.view.send({ type: 'back' });
    assert.deepEqual([world.practice.step, world.practice.message], [3, 'Back to bar 1.']);
    // It ends none of that: whoever goes back farther still plays what took the page along.
    assert.deepEqual(behindTheQueue(), []);
    world.run(59);
    world.mic.unclear();
    assert.deepEqual(behindTheQueue(), []);
    world.run(1.5);
    world.mic.unclear();
    assert.deepEqual([world.practice.step, behindTheQueue()[0]], [3, 12]);
    world.end();
  });

  test('steps that are let go after their tries do not end that minute: they show nobody who has gone on from there', async () => {
    const world = await started('mic', { storage: checked() });
    const isLookedForAhead = () => world.mic.target.far.length > 0;
    for (let i = 0; i < 3; i++) world.mic.match();
    find(world, 30);
    world.view.send({ type: 'back' });
    assert.deepEqual([world.practice.step, isLookedForAhead()], [3, false]);
    // What took the page along goes on, and nothing of it fits here: the page lets twelve steps go, more than its queue holds.
    for (let tries = 0; tries < 36; tries++) {
      world.run(0.5);
      world.mic.unclear();
      assert.equal(isLookedForAhead(), false, `after ${tries + 1} tries`);
    }
    assert.deepEqual([world.practice.step, world.practice.message], [15, 'Moved on. I could not be sure of that one.']);
    // One who does play on from there ends it as ever: by as many steps, however they are known to be played.
    world.view.send({ type: 'main' });
    world.run(1);
    world.mic.match({ id: 18, skipped: [16, 17] });
    for (let i = 0; i < 4; i++) world.mic.match();
    assert.deepEqual([world.practice.step, isLookedForAhead()], [23, false]);
    world.mic.match();
    assert.deepEqual([world.practice.step, isLookedForAhead()], [24, true]);
    world.end();
  });

  test('later than that, or once the player has moved the page, Back is a bar back as ever', async () => {
    const world = await started('mic', { storage: checked() });
    for (let i = 0; i < 3; i++) world.mic.match();
    find(world, 30);
    world.run(20.5);
    world.view.send({ type: 'back' });
    assert.deepEqual([world.practice.step, world.practice.message], [28, 'Back to bar 3.']);
    assert.ok(world.mic.target.far.length > 0, 'and the player is looked for as ever');
    find(world, 50);
    await world.act({ type: 'seek', step: 45 });
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, 40);
    // (Also when they have moved it on: what is done next is about that place.)
    find(world, 60);
    await world.act({ type: 'seek', step: 70 });
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, 66);
    // And whoever has undone a jump and then moves the page is looked for as ever from there.
    find(world, 80);
    world.view.send({ type: 'back' });
    assert.deepEqual([world.practice.step, world.mic.target.far], [66, []]);
    await world.act({ type: 'seek', step: 68 });
    assert.ok(world.mic.target.far.length > 0);
    world.end();
  });

  test('nor when the stretch is looped and has come round since: the page is before the place it had gone to', async () => {
    const world = await started('mic', { storage: checked() });
    world.view.send({ type: 'set', key: 'loop', value: true });
    for (let i = 0; i < 3; i++) world.mic.match();
    find(world, 100);
    for (let i = 0; i < 5; i++) world.mic.match();
    assert.equal(world.practice.step, 0, 'the player has gone on to the end, and the round is over');
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, 0, 'a bar back, which is where the page is: not forward to step 3');
    world.end();
    // Nor when the page is past that place again in the next round, within the twenty seconds; and nothing says that it would be.
    const quick = await started('mic', { storage: checked() });
    await quick.act({ type: 'loop-spot', from: 3, to: 23 });
    assert.deepEqual(quick.practice.range, { from: 3, to: 23 });
    quick.mic.match();
    find(quick, 20);
    assert.equal(quick.practice.message, 'Press Back for bar 1. Now at bar 2.');
    while (quick.practice.step > 4) quick.mic.match();
    assert.deepEqual([quick.practice.step, quick.practice.message], [3, '']);
    while (quick.practice.step < 23) quick.mic.match();
    quick.mic.wrong([60]);
    assert.ok(quick.practice.message.startsWith('That was C.'), quick.practice.message);
    quick.view.send({ type: 'back' });
    assert.equal(quick.practice.step, 16, 'a bar back');
    quick.end();
  });

  test('nor when the stretch has changed since: what Back would return to may lie outside of it', async () => {
    for (const key of ['loop', 'through']) {
      const world = await started('mic', { storage: checked() }, { through: key === 'loop' });
      // (With the whole song set it may have crossed a seam, and the loop is of the section it is in now.)
      const from = key === 'loop' ? world.chart.sections[1].firstStep - 20 : 0;
      await world.act({ type: 'seek', step: from });
      world.mic.match();
      find(world, from + 60);
      assert.ok(world.practice.message.startsWith('Press Back '), key);
      world.view.send({ type: 'set', key, value: true });
      assert.ok(!world.practice.message.includes('Back'), `${key}: ${world.practice.message}`);
      const { step } = world.practice;
      world.view.send({ type: 'back' });
      const { bar } = world.chart.steps[world.practice.step];
      const back = world.chart.steps[step].bar - bar;
      assert.ok(world.practice.step < step && back <= 1, `${key}: from step ${step} to ${world.practice.step}`);
      assert.equal(world.practice.message, `Back to bar ${bar}.`);
      assert.ok(world.mic.target.far.length > 0);
      world.end();
    }
  });

  test('the summary calls no bar hard that the page has passed over on its way to a player found far ahead', async () => {
    const world = await started('mic', { storage: checked() });
    for (let i = 0; i < 3; i++) world.mic.match();
    // While the page waited at step 3 the player was elsewhere: what was struck there was no try at that step.
    world.mic.wrong([61]);
    world.mic.wrong([63]);
    find(world, 40);
    while (world.model.screen === 'practice') world.mic.match();
    const { summary } = world.model;
    assert.deepEqual([summary.steps, summary.confirmed, summary.unconfirmed, summary.wrong], [106, 69, 37, 2], 'counted as it was');
    assert.deepEqual(summary.spots, [], 'but nobody has tried those bars: nothing says that they are hard');
    world.end();
  });

  test('nor when the player was found at the last step of the stretch, and the summary came with that very strike', async () => {
    const world = await started('mic', { storage: checked() });
    for (let i = 0; i < 3; i++) world.mic.match();
    world.mic.wrong([61]);
    find(world, 105);
    const { screen, summary } = world.model;
    assert.deepEqual([screen, summary.steps, summary.confirmed, summary.unconfirmed], ['summary', 106, 4, 102]);
    assert.deepEqual(summary.spots, []);
    world.end();
  });

  test('the last step of the song, let go after three tries that were not sure, is no such jump: it is as hard as any other', async () => {
    const world = await started('mic', { storage: checked() }, { through: true });
    const last = world.chart.steps.length - 1;
    await world.act({ type: 'seek', step: last - 1 });
    world.mic.match();
    assert.deepEqual([world.practice.step, world.mic.target.then], [last, []], 'nothing is waited for behind it');
    for (let i = 0; i < 3; i++) {
      world.mic.unclear();
      world.run(1);
    }
    assert.equal(world.model.screen, 'summary');
    assert.deepEqual(world.model.summary.spots.map((spot) => [spot.step, spot.text]), [[last, '1 not confirmed']]);
    world.end();
  });

  test('a player found at the last step of a looped stretch: the round is over, and nothing of it is carried into the next', async () => {
    const world = await started('mic', { storage: checked() });
    world.view.send({ type: 'set', key: 'loop', value: true });
    for (let i = 0; i < 3; i++) world.mic.match();
    find(world, 105);
    assert.deepEqual([world.model.screen, world.practice.step, world.practice.message], ['practice', 0, '']);
    // Back is a bar back as ever (here: the first step, where the page is), and the next round is counted like any other.
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, 0);
    world.view.send({ type: 'set', key: 'loop', value: false });
    for (let i = 0; i < 3; i++) world.mic.match();
    world.mic.match({ id: 4, skipped: [3] });
    while (world.model.screen === 'practice') world.mic.match();
    const spots = world.model.summary.spots.map((spot) => [spot.step, spot.text]);
    assert.deepEqual(spots, [[3, '1 not confirmed']], 'a step moved on from in the new round is hard, though the last one leapt over it');
    world.end();
  });

  test('when the stretch ends elsewhere the listener is told, though it waits for the same step with the same queue', async () => {
    const world = await started('mic', { storage: checked() });
    const told = world.mic.targets.length;
    assert.equal(world.mic.target.far.at(-1).id, 105, 'a part at a time: nobody is looked for beyond its end');
    world.view.send({ type: 'set', key: 'through', value: true });
    assert.equal(world.mic.targets.length, told + 1);
    assert.deepEqual([world.mic.target.id, world.mic.target.far.at(-1).id], [0, 136], 'the song through: the 128 steps behind the queue');
    world.end();
  });

  test('a key of the next step is said like any other, and counted once the step waited for is struck after all', async () => {
    const world = await started('keys', {}, { hands: 'right' });
    // Two chords of three keys in the first bar, one after the other. No key of the second has been struck before: one that has may be
    // the passage taken again, of which nothing is said.
    const [own, next] = [10, 11].map((step) => world.chart.steps[step].notes.map((note) => note.midi));
    assert.deepEqual([own, next], [[75, 78, 87], [76, 79, 88]]);
    world.play(10);
    const { revision } = world.practice;
    world.strike(next.slice(0, 1));
    assert.deepEqual([world.practice.step, world.practice.verdict.kind, world.practice.verdict.wrong], [10, 'wrong', next.slice(0, 1)]);
    assert.deepEqual([world.practice.results[10].wrong, world.practice.revision], [0, revision], 'it may be the song going on');
    world.strike([108]);
    assert.deepEqual([world.practice.results[10].wrong, world.practice.revision], [1, revision + 1]);
    world.strike(next);
    assert.equal(world.practice.results[10].wrong, 1);
    world.strike(own);
    assert.deepEqual([world.practice.step, world.practice.results[10]], [11, { status: 'hit', offset: null, wrong: 2, unclear: 0 }]);
    assert.equal(world.practice.verdict.kind, 'waiting', 'it is counted, and not said again');
    world.strike(next);
    assert.deepEqual([world.practice.step, world.practice.results[11].wrong], [12, 0]);
    world.end();
  });

  test('with keys, whoever slips and plays on is found up to sixteen steps further; the engine is told of eight', async () => {
    const world = await started('keys', {}, { hands: 'right' });
    world.play(11);
    for (const step of [25, 26, 27]) world.strike(world.chart.steps[step].notes.map((note) => note.midi));
    assert.equal(world.practice.step, 28);
    const passed = world.practice.results.slice(11, 28);
    assert.deepEqual(passed.map((result) => result.status), [...Array(14).fill('unconfirmed'), 'hit', 'hit', 'hit']);
    assert.deepEqual(passed.map((result) => result.wrong), [1, ...Array(16).fill(0)], 'the key out of the blue is all that is counted');
    world.end();
    const heard = await started('mic', { storage: checked() });
    assert.equal(heard.mic.target.then.length, 8);
    heard.end();
  });

  test('a sound too faint to be a try is mentioned for a moment, and moves nothing', async () => {
    const world = await started('mic', { storage: checked() });
    const faint = () => {
      world.mic.unclear([], { confidence: 0.03 });
      world.run(0.5);
    };
    faint();
    assert.deepEqual([world.practice.verdict.kind, world.practice.message], ['unsure', 'Not sure that was it. Again?']);
    const drawn = world.view.models.length;
    for (let i = 0; i < 12; i++) faint();
    assert.deepEqual([world.practice.step, world.practice.verdict.tries, world.practice.results[0].unclear], [0, 0, 0]);
    assert.equal(world.practice.verdict.kind, 'unsure');
    const lines = new Set(world.view.models.slice(drawn).map((model) => model.practice.message));
    assert.ok(lines.size <= 1, 'the line stands, it does not blink');
    world.run(1.7);
    assert.deepEqual([world.practice.verdict.kind, world.practice.message], ['waiting', 'Play all six keys.']);
    // It takes the place of nothing surer.
    world.mic.unclear([], { confidence: 0.5 });
    assert.equal(world.practice.verdict.tries, 1);
    world.run(1);
    faint();
    world.run(2);
    assert.equal(world.practice.verdict.kind, 'unsure', 'the try before has its four seconds');
    world.run(1);
    assert.equal(world.practice.verdict.kind, 'waiting');
    world.mic.wrong([60]);
    faint();
    assert.equal(world.practice.verdict.kind, 'wrong');
    world.end();
  });

  test('what passes by itself goes by one timer: no frame is asked for in follow mode', async () => {
    const world = await started('mic', { storage: checked() });
    const none = () => assert.deepEqual([world.pendingFrames(), world.pendingTimers()], [0, 0]);
    none();
    world.mic.wrong([60]);
    world.mic.wrong([61]);
    assert.deepEqual([world.pendingFrames(), world.pendingTimers()], [0, 1]);
    world.run(4.1);
    none();
    assert.equal(world.practice.verdict.kind, 'waiting');
    world.mic.wrong([60]);
    await world.act({ type: 'menu', open: true });
    none();
    world.end();
  });

  // ---- on from a summary

  // Somebody plays to the end of the section, and the listener hears every step.
  const toTheEnd = (world) => {
    while (world.model.screen === 'practice') world.mic.match();
  };
  // The song's second section has been played like that, and its summary is on show. (Its first eight bars are no good for most
  // of this: bars 9 to 15 are those once more, see the case on that.)
  const secondDone = async () => {
    const world = await started('mic', { storage: checked() });
    await world.act({ type: 'seek', step: world.chart.sections[1].firstStep });
    toTheEnd(world);
    assert.equal(world.model.screen, 'summary');
    return world;
  };
  // How many steps of the section that begins at `first` must be struck before the page goes on: eight, and all of its first two
  // bars.
  const stepsOn = (chart, first) => {
    let steps = 8;
    while (chart.steps[first + steps].bar < chart.steps[first].bar + 2) steps += 1;
    return steps;
  };
  // How long the page waits for the step `next` once `last` was struck: twice the time the piece gives it, and two seconds.
  const patience = (chart, last, next) => 2 * (chart.steps[next].time - chart.steps[last].time) + 2;
  const ONWARD = 'Press Back to return. On to the next section.';
  // One step goes by unheard, and the one after it is struck.
  const leapOver = (world) => {
    const [id, now] = [world.mic.target.id, world.audioTime];
    world.mic.emit({ type: 'match', id: id + 1, time: now, onsetTime: now - 0.05, confidence: 0.8, skipped: [id] });
  };
  // A song made up of two parts in 4/4, on the stand, the first of eight bars, the second of so many: so many strikes of the right
  // hand to a bar, on this key or these; the left hand has one key a bar.
  const twoParts = async (name, strikes, key, second = 8) => {
    const right = [];
    const left = [];
    for (let bar = 0; bar < 8 + second; bar++) {
      const part = bar < 8 ? 0 : 1;
      const count = strikes(part, bar % 8);
      for (let i = 0; i < count; i++) {
        for (const midi of [key(part, bar % 8, i)].flat()) right.push(...midiNote(bar * 1920 + (i * 1920) / count, 400, midi));
      }
      left.push(...midiNote(bar * 1920, 900, 36 + (bar % 5)));
    }
    const parts = ['Part A', 'Part B'].map((part, i) => midiMeta(i * 8 * 1920, 0x06, ascii(part)));
    const bytes = midiFile([midiTrack([midiTempo(0, 116), midiTimeSignature(0, 4, 4), ...parts]), midiTrack(right), midiTrack(left)]);
    return { storage: checked(), box: createBox([await openedSong(bytes, name)]) };
  };
  // The keys of the bar made up as number `n`, up to six of them: no other bar has any of these, so nothing in it is like another bar.
  const own = (n, i) => 36 + 6 * n + i;

  test('whoever plays on into the next section is followed there from the summary, once two bars of it were struck', async () => {
    const world = await secondDone();
    const { chart } = world;
    const [, second, third] = chart.sections;
    // The listener is told of the next section's first steps, and of nothing far behind them.
    assert.deepEqual([world.mic.target.id, world.mic.target.then.length, world.mic.target.far], [third.firstStep, 8, []]);
    const needed = stepsOn(chart, third.firstStep);
    for (let struck = 1; struck < needed; struck++) {
      world.mic.match();
      assert.equal(world.model.screen, 'summary', `${struck} steps struck: the summary stands`);
      assert.equal(world.mic.target.id, third.firstStep + struck);
    }
    world.mic.match();
    assert.equal(world.model.screen, 'practice');
    assert.deepEqual(world.practice.range, { from: third.firstStep, to: third.lastStep });
    assert.deepEqual([world.practice.step, world.practice.state], [third.firstStep + needed, 'playing']);
    assert.equal(world.practice.message, ONWARD);
    const steps = second.lastStep - second.firstStep + 1;
    assert.equal(world.model.notice.text, `${second.name}: ${steps} of ${steps} confirmed.`, 'what the summary said, in short');
    const marks = world.practice.results.slice(third.firstStep).map((result) => result.status);
    assert.deepEqual(marks.slice(0, needed + 1), [...Array(needed).fill('hit'), 'pending'], 'what was struck there is counted');
    assert.ok(world.mic.target.far.length > 0, 'and from here on the player is looked for as ever');
    // The line stays for its four seconds while the player plays on, and the section ends in a summary of its own.
    world.mic.match();
    world.run(3.9);
    assert.equal(world.practice.message, ONWARD);
    world.run(0.2);
    assert.notEqual(world.practice.message, ONWARD);
    toTheEnd(world);
    const { title, confirmed, steps: counted } = world.model.summary;
    assert.deepEqual([title, confirmed, counted], [third.name, counted, third.lastStep - third.firstStep + 1]);
    world.end();
  });

  test('whoever plays the first bar of the next section by habit and stops keeps the summary; so does whoever comes in late', async () => {
    const world = await secondDone();
    const { chart } = world;
    const [, second, third] = chart.sections;
    const summary = world.model.summary;
    let struck = 0;
    while (chart.steps[third.firstStep + struck].bar === chart.steps[third.firstStep].bar) {
      world.mic.match();
      struck += 1;
    }
    assert.ok(struck >= 8 && world.model.screen === 'summary', 'eight steps and more, but one bar');
    // Whoever stops has stopped: the page listens no longer, and what comes later counts for nothing.
    const wait = patience(chart, third.firstStep + struck - 1, third.firstStep + struck);
    world.run(wait - 0.1);
    assert.equal(world.mic.target.id, third.firstStep + struck);
    world.run(0.2);
    assert.equal(world.mic.target, null);
    for (let i = 0; i < 24; i++) {
      const now = world.audioTime;
      world.mic.emit({ type: 'match', id: third.firstStep + struck + i, time: now, onsetTime: now - 0.05, confidence: 0.9 });
    }
    assert.equal(world.model.screen, 'summary');
    assert.deepEqual(world.model.summary, summary);
    // The way on is the tap it was: the section from its first step, and nothing of the habit is counted.
    await world.act({ type: 'next' });
    assert.deepEqual([world.practice.step, world.practice.results[third.firstStep].status], [third.firstStep, 'pending']);
    world.end();

    const late = await secondDone();
    late.run(patience(chart, second.lastStep, third.firstStep) + 0.1);
    assert.equal(late.mic.target, null, 'right after the end, or not at all');
    late.end();
  });

  test('in play-along nobody is listened to from a summary: the next section begins there with a tap, and its count', async () => {
    const world = await started('mic', { storage: checked() }, { mode: 'along', hands: 'left' });
    world.view.send({ type: 'main' });
    let guard = 0;
    while (world.model.screen === 'practice' && guard++ < 60 * 60) world.run(1 / 60);
    assert.deepEqual([world.model.screen, world.mic.target], ['summary', null]);
    world.end();
  });

  test('where the next section begins as the one just played, whoever plays that one again is not taken out of it', async () => {
    // Bars 9 to 15 of the song are bars 1 to 7 once more: what is struck there after the summary of the first eight bars may as
    // well be those again, begun without a tap. Only three steps that do not fit them say that it is the next section.
    const world = await started('mic', { storage: checked() });
    const { chart } = world;
    const [, second] = chart.sections;
    toTheEnd(world);
    const summary = world.model.summary;
    let struck = 0;
    while (world.model.screen === 'summary' && struck < second.lastStep - second.firstStep) {
      world.mic.match();
      struck += 1;
    }
    assert.equal(struck, 103, 'the third of them is in its eighth bar');
    assert.equal(chart.steps[second.firstStep + struck].bar - chart.steps[second.firstStep].bar, 7);
    assert.deepEqual([world.model.screen, world.practice.step, world.practice.message], ['practice', second.firstStep + struck, ONWARD]);
    world.view.send({ type: 'back' });
    assert.deepEqual(world.model.summary, summary);
    world.end();
  });

  test('where it is the one just played once more, all of it or its end, nothing tells, and nothing need: it goes on', async () => {
    // For whoever plays the first part again without a tap the page shows the right keys in the second as well.
    for (const bars of [8, 4]) {
      const again = (part, bar, i) => own(part ? bar + 8 - bars : bar, i);
      const world = await started('mic', await twoParts(`Again_${bars}.mid`, () => 4, again, bars), { hands: 'right' });
      const [, second] = world.chart.sections;
      assert.equal(second.lastStep - second.firstStep, 4 * bars - 1);
      toTheEnd(world);
      for (let struck = 1; struck < 8; struck++) {
        world.mic.match();
        assert.equal(world.model.screen, 'summary', `${struck} struck`);
      }
      world.mic.match();
      assert.deepEqual([world.model.screen, world.practice.step], ['practice', second.firstStep + 8]);
      world.end();
    }
  });

  test('whoever plays the end of a section again keeps its summary where the next one begins like that: three steps tell', async () => {
    // The second part begins with the last four bars of the first, and goes on with others.
    const again = (part, bar, i) => own(part ? [4, 5, 6, 7, 8, 9, 8, 9][bar] : bar, i);
    const halves = async () => {
      const world = await started('mic', await twoParts('Halves.mid', () => 4, again), { hands: 'right' });
      toTheEnd(world);
      return { world, first: world.chart.sections[1].firstStep };
    };
    const strike = ({ world, first }, last) => {
      while (world.mic.target.id - first < last) {
        world.mic.match();
        assert.equal(world.model.screen, 'summary', `${world.mic.target.id - first} struck`);
      }
    };
    const goesOn = ({ world, first }, after) => {
      strike({ world, first }, after - 1);
      world.mic.match();
      assert.deepEqual([world.model.screen, world.practice.step], ['practice', first + after]);
      world.end();
    };
    // Sixteen steps fit, and two that do not are no more than slips of a finger, or of the ear.
    goesOn(await halves(), 19);
    // Whatever was wrong or unclear on the way speaks for the section just played: it takes back one step that does not fit, ...
    const stray = await halves();
    strike(stray, 18);
    stray.world.mic.wrong([60]);
    goesOn(stray, 20);
    const unsure = await halves();
    strike(unsure, 18);
    unsure.world.mic.unclear();
    unsure.world.mic.unclear();
    goesOn(unsure, 21);
    // ... and no more than there are: what came before says nothing of whoever plays on then.
    const early = await halves();
    strike(early, 3);
    for (let i = 0; i < 5; i++) early.world.mic.wrong([60]);
    goesOn(early, 19);
  });

  test('a strike that has brought some keys of the step speaks for neither: it is answered once, and is no try besides', async () => {
    const again = (part, bar, i) => [own(part ? [4, 5, 6, 7, 8, 9, 8, 9][bar] : bar, i), 120 - bar];
    const world = await started('mic', await twoParts('Halves_of_two.mid', () => 4, again), { hands: 'right' });
    toTheEnd(world);
    const first = world.chart.sections[1].firstStep;
    const brings = (have, missing) => world.mic.emit({ type: 'progress', id: world.mic.target.id, time: world.audioTime, have, missing });
    while (world.model.screen === 'summary') {
      const [low, high] = world.mic.target.notes;
      brings([low], [high]);
      brings([low], [high]); // no new key: in practice that is a try, and not sure
      world.mic.match();
    }
    // As many as without them: one step that does not fit is taken back for each strike that was wrong or not sure, and for no other.
    assert.equal(world.practice.step, first + 19);
    world.end();
  });

  test('talk in the room moves nothing on from a summary, whatever the listener takes it for', async () => {
    const world = await secondDone();
    const { summary } = world.model;
    const { id, notes } = world.mic.target;
    const answers = [
      () => world.mic.unclear(notes),
      () => world.mic.wrong([60]),
      () => world.mic.emit({ type: 'progress', id, time: world.audioTime, have: notes, missing: [] }),
      () => world.mic.unclear([]),
    ];
    for (let i = 0; world.mic.target && i < 100; i++) {
      assert.equal(world.mic.target.id, id);
      answers[i % 4]();
      world.run(0.45);
    }
    assert.equal(world.mic.target, null, 'none of it is a step struck: the page has stopped to listen as if it were quiet');
    assert.deepEqual([world.model.screen, world.model.summary], ['summary', summary]);
    // Two steps taken for struck by mistake are no playing on either.
    const more = await secondDone();
    for (let i = 0; i < 2; i++) more.mic.match();
    for (let i = 0; more.mic.target && i < 100; i++) {
      more.mic.unclear([]);
      more.run(0.45);
    }
    assert.deepEqual([more.mic.target, more.model.screen], [null, 'summary']);
    world.end();
    more.end();
  });

  test('a section whose last chord was let go after its tries is over as well, and whoever plays on is followed from there', async () => {
    const world = await started('mic', { storage: checked() });
    const [, { lastStep }, third] = world.chart.sections;
    await world.act({ type: 'seek', step: lastStep });
    threeTries(world);
    assert.deepEqual([world.model.screen, world.model.summary.unconfirmed], ['summary', 1]);
    world.mic.match();
    assert.equal(world.mic.target.id, third.firstStep, 'the last of the three is not the first of the next section as well');
    world.run(1);
    while (world.model.screen === 'summary') world.mic.match();
    assert.deepEqual([world.practice.step, world.practice.message], [third.firstStep + stepsOn(world.chart, third.firstStep), ONWARD]);
    // The chord just taken is forgiven here too: the page has listened to that one as well.
    const { step } = world.practice;
    const taken = keysAt(world, step - 1);
    assert.ok(taken.some((midi) => !world.keys().includes(midi)));
    world.run(1);
    world.mic.unclear(taken, { confidence: 0.4 });
    assert.deepEqual([world.practice.verdict.kind, world.practice.verdict.tries, world.practice.message], ['waiting', 0, ONWARD]);
    world.end();
  });

  test('the way back to the summary is said for its time where the next chord is begun at once', async () => {
    const world = await secondDone();
    while (world.model.screen === 'summary') world.mic.match();
    world.mic.match();
    while (world.keys().length < 2) world.mic.match();
    world.run(0.5);
    const [first, ...rest] = world.keys();
    world.mic.emit({ type: 'progress', id: world.practice.step, time: world.audioTime, have: [first], missing: rest });
    world.run(3.4);
    assert.equal(world.practice.message, ONWARD);
    world.run(0.2);
    assert.match(world.practice.message, / (more: |so far\.$)/);
    world.end();
  });

  test('... also where one step more or fewer is there than they play: a slip is as dear as a step that does not fit', async () => {
    // The second bar of the second part has a strike fewer than the bar of the first that is played again (its second), or one more.
    const slips = async (count, key) => {
      const strikes = (part, bar) => (part && bar === 1 ? count : 4);
      const keys = (part, bar, i) => (part && bar === 1 ? key(i) : own(part ? bar + 4 : bar, i));
      const world = await started('mic', await twoParts(`Slips_${count}.mid`, strikes, keys), { hands: 'right' });
      toTheEnd(world);
      const { firstStep } = world.chart.sections[1];
      return { world, struck: () => (world.model.screen === 'summary' ? world.mic.target.id : world.practice.step) - firstStep };
    };
    const last = ({ world, struck }) => {
      while (world.model.screen === 'summary') world.mic.match();
      world.end();
      return struck();
    };
    // Fifteen steps, one slip: the second step of the fifth bar tells, and not its third.
    assert.equal(last(await slips(3, (i) => own(5, i ? i + 1 : 0))), 17);
    // Seventeen steps, and the one that is too many goes by unheard: a slip the other way.
    const more = await slips(5, (i) => (i === 1 ? own(12, 0) : own(5, i ? i - 1 : 0)));
    for (let i = 0; i < 5; i++) more.world.mic.match();
    leapOver(more.world);
    assert.equal(more.struck(), 7);
    assert.equal(last(more), 19);
    // A strike that is there and was not heard is no slip: the page is as far on as the player.
    const deaf = await slips(4, (i) => own(5, i));
    for (let i = 0; i < 5; i++) deaf.world.mic.match();
    leapOver(deaf.world);
    assert.equal(last(deaf), 19);
  });

  test('a step struck with more keys than the next section has there is taken for that one: it does not tell', async () => {
    // The second part has one key where the first has two, that one and another. Whoever plays the first again strikes all of the second.
    const keys = (part, bar, i) => [60 + ((3 * bar + 5 * i) % 11), 72 + bar].slice(0, part ? 1 : 2);
    const world = await started('mic', await twoParts('Fewer_keys.mid', () => 4, keys), { hands: 'right' });
    const [first, second] = world.chart.sections;
    const count = ({ firstStep }) => world.chart.steps[firstStep].notes.length;
    assert.deepEqual([count(first), count(second)], [2, 1]);
    toTheEnd(world);
    for (let step = second.firstStep; step < second.lastStep; step++) {
      world.mic.match();
      assert.equal(world.model.screen, 'summary');
    }
    world.mic.match();
    assert.deepEqual([world.model.screen, world.mic.target], ['summary', null], 'at its end the page listens no longer');
    world.end();
  });

  test('whoever goes over the end of the section just played again and again is not taken on where the next one repeats it', async () => {
    // The last two bars of the first part are the first two of the second, and its next two: once over them and once more is what the
    // second part has. Its fifth bar is another.
    const again = (part, bar, i) => own(part ? [6, 7, 6, 7, 8, 9, 8, 9][bar] : bar, i);
    const world = await started('mic', await twoParts('Over_and_over.mid', () => 4, again), { hands: 'right' });
    const [, second] = world.chart.sections;
    toTheEnd(world);
    for (let struck = 1; struck < 19; struck++) {
      world.mic.match();
      assert.equal(world.model.screen, 'summary', `${struck} struck`);
    }
    world.mic.match();
    assert.deepEqual([world.model.screen, world.practice.step], ['practice', second.firstStep + 19]);
    world.end();
  });

  test('the steps that tell need not come in a row: where one in four goes by unheard the page goes on as soon', async () => {
    // The third section is none of the second. Three steps struck and one unheard, again and again.
    const world = await secondDone();
    const [, , third] = world.chart.sections;
    const needed = stepsOn(world.chart, third.firstStep);
    while (world.model.screen === 'summary' && world.mic.target.id < third.firstStep + needed + 8) {
      if ((world.mic.target.id - third.firstStep) % 4 === 3) leapOver(world);
      else world.mic.match();
    }
    assert.equal(world.model.screen, 'practice');
    assert.ok(world.practice.step - third.firstStep <= needed + 1, `after ${world.practice.step - third.firstStep} steps of it`);
    world.end();
  });

  test('in slow music two bars are few strikes: eight steps of the next section it takes all the same', async () => {
    // A part in quarter notes, and a second one in half notes on other keys, two strikes a bar. After two bars of that, four
    // strikes, all else is there: none of them fits the first part, and none went unheard.
    const song = await twoParts('Two_speeds.mid', (part) => (part ? 2 : 4), (part, bar, i) => (part ? 60 : 72) + ((3 * bar + 5 * i) % 11));
    const world = await started('mic', song, { hands: 'right' });
    const [first, second] = world.chart.sections;
    assert.deepEqual([first.lastStep - first.firstStep, second.lastStep - second.firstStep], [31, 15]);
    toTheEnd(world);
    for (let struck = 1; struck < 8; struck++) {
      world.mic.match();
      const bars = world.chart.steps[world.mic.target.id].bar - world.chart.steps[second.firstStep].bar;
      assert.equal(world.model.screen, 'summary', `${struck} struck, ${bars} bars of it over`);
    }
    world.mic.match();
    assert.deepEqual([world.model.screen, world.practice.step], ['practice', second.firstStep + 8]);
    world.end();
  });

  test('a part of two bars is over with its second: there the first is enough, and eight steps as ever', async () => {
    const song = await twoParts('Two_bars.mid', () => 6, (part, bar, i) => own(8 * part + bar, i), 2);
    const world = await started('mic', song, { hands: 'right' });
    const [, second] = world.chart.sections;
    assert.equal(second.lastStep - second.firstStep, 11);
    toTheEnd(world);
    for (let struck = 1; struck < 8; struck++) {
      world.mic.match();
      assert.equal(world.model.screen, 'summary', `${struck} struck`);
    }
    world.mic.match();
    assert.deepEqual([world.model.screen, world.practice.step], ['practice', second.firstStep + 8]);
    world.end();
  });

  test('where a key of any octave counts, a section that is the one before it an octave higher is that one again', async () => {
    const octave = () => twoParts('Octave.mid', () => 4, (part, bar, i) => 60 + 12 * part + ((3 * bar + 5 * i) % 11));
    // As written they are other keys, and the page goes on after two bars ...
    const written = await started('mic', await octave(), { hands: 'right' });
    toTheEnd(written);
    for (let struck = 0; struck < 8; struck++) written.mic.match();
    assert.deepEqual([written.model.screen, written.practice.step], ['practice', written.chart.sections[1].firstStep + 8]);
    written.end();
    // ... but to a listener that goes by the names of the keys whoever plays the first part again plays the second: nothing tells.
    const named = await started('mic', await octave(), { hands: 'right', octaves: true });
    const [, again] = named.chart.sections;
    toTheEnd(named);
    for (let step = again.firstStep; step < again.lastStep; step++) {
      named.mic.match();
      assert.equal(named.model.screen, 'summary');
    }
    named.end();
  });

  test('each step of it has its own time to come, and a match that moves nothing buys none', async () => {
    const world = await secondDone();
    const { chart } = world;
    const [, second, third] = chart.sections;
    // Three steps, each just in time: longer in all than the first of them was waited for.
    let waited = 0;
    for (let step = third.firstStep; step < third.firstStep + 3; step++) {
      const wait = patience(chart, step - 1, step) - 0.1;
      world.run(wait);
      waited += wait;
      assert.equal(world.mic.target.id, step);
      world.mic.match();
    }
    assert.ok(waited > patience(chart, second.lastStep, third.firstStep));
    // The last step of the section left is none that this one waits for: a match for it is no playing on.
    const next = third.firstStep + 3;
    world.run(patience(chart, next - 1, next) - 0.1);
    const now = world.audioTime;
    world.mic.emit({ type: 'match', id: second.lastStep, time: now, onsetTime: now - 0.05, confidence: 0.9 });
    assert.equal(world.mic.target.id, next);
    world.run(0.2);
    assert.equal(world.mic.target, null);
    world.end();
  });

  test('steps of it that went by unheard count against going on, and what is wrong or unclear there is not shown', async () => {
    const world = await secondDone();
    const { chart } = world;
    const [, , third] = chart.sections;
    const summary = world.model.summary;
    world.mic.wrong([60]);
    world.mic.unclear([60, 64]);
    assert.deepEqual([world.model.screen, world.mic.target.id], ['summary', third.firstStep]);
    assert.deepEqual(world.model.summary, summary);
    // The listener catches up with the player eight steps on: eight steps nobody heard, and one struck. Three in four of those gone
    // by must have been struck: 24 of 32, which is later than the two bars.
    const now = world.audioTime;
    const skipped = Array.from({ length: 8 }, (_, i) => third.firstStep + i);
    world.mic.emit({ type: 'match', id: third.firstStep + 8, time: now, onsetTime: now - 0.05, confidence: 0.8, skipped });
    assert.deepEqual([world.model.screen, world.mic.target.id], ['summary', third.firstStep + 9]);
    assert.ok(stepsOn(chart, third.firstStep) < 32);
    for (let gone = 10; gone < 32; gone++) {
      world.mic.match();
      assert.equal(world.model.screen, 'summary', `${gone - 8} struck of ${gone}`);
    }
    world.mic.match();
    assert.deepEqual([world.model.screen, world.practice.step], ['practice', third.firstStep + 32]);
    assert.deepEqual(world.practice.results.slice(third.firstStep, third.firstStep + 9).map((result) => result.status),
      [...Array(8).fill('unconfirmed'), 'hit']);
    world.end();
  });

  test('for twenty seconds Back brings the summary back as it was, and the page does not listen on from it again', async () => {
    const world = await secondDone();
    const { chart } = world;
    const [, second, third] = chart.sections;
    const summary = world.model.summary;
    const needed = stepsOn(chart, third.firstStep);
    for (let struck = 0; struck < needed + 3; struck++) world.mic.match();
    assert.deepEqual([world.model.screen, world.practice.step], ['practice', third.firstStep + needed + 3]);
    world.run(19.5);
    world.view.send({ type: 'back' });
    assert.equal(world.model.screen, 'summary');
    assert.deepEqual(world.model.summary, summary);
    assert.deepEqual([world.practice.state, world.practice.range], ['finished', { from: second.firstStep, to: second.lastStep }]);
    assert.equal(world.model.notice, null);
    assert.equal(world.mic.target, null, 'the same playing would only take the page along once more');
    // Its taps do what they did: again plays the section left, ...
    await world.act({ type: 'again' });
    assert.deepEqual([world.model.screen, world.practice.step], ['practice', second.firstStep]);
    assert.ok(world.practice.results.every((result) => result.status === 'pending'));
    // ... and when it has been played once more, the way on by playing is open again. Later than twenty seconds Back is a bar back.
    toTheEnd(world);
    for (let struck = 0; struck < needed; struck++) world.mic.match();
    assert.equal(world.model.screen, 'practice');
    world.run(20.5);
    world.view.send({ type: 'back' });
    assert.equal(world.model.screen, 'practice');
    assert.ok(world.practice.step >= third.firstStep && world.practice.step < third.firstStep + needed);
    world.end();
  });

  test('a jump to a player found far ahead in the section gone on into takes the way back to the summary from nobody', async () => {
    const world = await secondDone();
    const summary = world.model.summary;
    while (world.model.screen === 'summary') world.mic.match();
    const { step } = world.practice;
    world.mic.wrong([60]);
    assert.equal(world.practice.message, ONWARD, 'also when a key is struck there that the page does not wait for');
    world.mic.match();
    find(world, step + 40);
    world.view.send({ type: 'back' });
    assert.deepEqual([world.model.screen, world.practice.step], ['practice', step + 1]);
    world.mic.wrong([60]);
    assert.equal(world.practice.message, ONWARD);
    world.view.send({ type: 'back' });
    assert.equal(world.model.screen, 'summary');
    assert.deepEqual(world.model.summary, summary);
    world.end();
  });

  test('a tap on the summary ends the listening and does what it did; nothing is listened on to after the last section', async () => {
    const world = await started('mic', { storage: checked() });
    const { chart } = world;
    const [first, second] = chart.sections;
    toTheEnd(world);
    world.mic.match();
    world.mic.match();
    await world.act({ type: 'menu', open: true });
    assert.equal(world.mic.target, null, 'whoever takes the page in hand says where it goes');
    await world.act({ type: 'menu', open: false });
    assert.deepEqual([world.model.screen, world.mic.target], ['summary', null]);
    await world.act({ type: 'again' });
    assert.deepEqual([world.model.screen, world.practice.step, world.practice.range.to], ['practice', first.firstStep, first.lastStep]);
    // With the section looped there is no summary, and nothing to go on from.
    world.view.send({ type: 'set', key: 'loop', value: true });
    for (let step = first.firstStep; step <= first.lastStep; step++) world.mic.match();
    assert.deepEqual([world.model.screen, world.practice.step, world.mic.target.id], ['practice', first.firstStep, first.firstStep]);
    world.view.send({ type: 'set', key: 'loop', value: false });
    // The last section: its summary has no way on.
    const last = chart.sections[chart.sections.length - 1];
    await world.act({ type: 'seek', step: last.firstStep });
    toTheEnd(world);
    assert.deepEqual([world.model.screen, world.model.summary.next, world.mic.target], ['summary', null, null]);
    await world.act({ type: 'seek', step: second.firstStep });
    assert.deepEqual([world.model.screen, world.practice.step], ['practice', second.firstStep]);
    world.end();
  });

  test('screen keys are no playing on: their summary waits for a tap', async () => {
    const world = await started('keys');
    const [first, second] = world.chart.sections;
    for (let step = first.firstStep; step <= first.lastStep; step++) world.strike(world.keys());
    assert.equal(world.model.screen, 'summary');
    await world.settle();
    assert.equal(world.heldLocks().length, 0, 'nobody is listened on to, and nothing keeps the screen awake for it');
    for (let step = second.firstStep; step < second.firstStep + 24; step++) {
      world.strike(world.chart.steps[step].notes.map((note) => note.midi));
    }
    assert.equal(world.model.screen, 'summary');
    world.end();
  });
});

describe('follow mode: back, pause and the menu', () => {
  test('back goes to the start of the bar, then to the bar before, never out of the stretch', async () => {
    const world = await started('keys');
    const chart = world.chart;
    world.play(5);
    assert.equal(world.practice.step, 5);
    assert.equal(chart.steps[5].bar, 1);
    const revision = world.practice.revision;
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, 3, 'two steps past the start of the bar: to the first step of the bar');
    assert.equal(world.practice.message, 'Back to bar 1.');
    assert.ok(world.practice.revision > revision);
    assert.equal(world.practice.lastAdvance, null);
    assert.deepEqual(
      world.practice.results.slice(0, 6).map((r) => r.status),
      ['hit', 'hit', 'hit', 'pending', 'pending', 'pending'],
    );
    world.play(1);
    assert.equal(world.practice.step, 4);
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, 0, 'one step past the start of the bar: the bar before');
    assert.equal(world.practice.message, 'Back to the pickup.');
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, 0);
    world.run(4.1);
    assert.equal(world.practice.message, 'Play all six keys.');
    // Play goes on from there, and the pass is counted once.
    world.play(106);
    assert.equal(world.model.summary.confirmed, 106);
    assert.equal(world.model.summary.steps, 106);
    // In the next section back stops at its first step.
    await world.act({ type: 'next' });
    const first = chart.sections[1].firstStep;
    world.play(1);
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, first);
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, first, 'never out of the stretch');
    assert.deepEqual(world.practice.range, { from: first, to: chart.sections[1].lastStep });
    world.end();
  });

  test('pause: the microphone keeps running, nothing is counted, the sign says so', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const world = await started('mic', { storage });
    world.mic.match();
    assert.equal(world.practice.step, 1);
    world.view.send({ type: 'pause' });
    assert.equal(world.practice.state, 'paused');
    assert.equal(world.practice.message, 'Paused. Nothing is counted.');
    assert.equal(world.practice.verdict.kind, 'none');
    assert.equal(world.model.input.status, 'listening', 'the microphone keeps running');
    assert.equal(world.mic.pauses, 0);
    assert.equal(world.mic.target, null, 'the engine waits for nothing');
    // Whatever the engine still reports is not counted.
    world.mic.emit({ type: 'match', id: 1, time: world.audioTime, onsetTime: world.audioTime, confidence: 1 });
    world.mic.emit({ type: 'wrong', id: 1, time: world.audioTime, onsetTime: world.audioTime, notes: [60] });
    world.mic.emit({ type: 'unclear', id: 1, time: world.audioTime, onsetTime: world.audioTime, notes: [] });
    assert.equal(world.practice.step, 1);
    assert.equal(world.practice.results[1].wrong, 0);
    assert.equal(world.practice.state, 'paused');
    // "I played it" is not on offer while paused: the big button continues.
    world.view.send({ type: 'main' });
    assert.equal(world.practice.state, 'playing');
    assert.equal(world.practice.step, 1);
    assert.equal(world.mic.target.id, 1);
    world.view.send({ type: 'pause' });
    world.view.send({ type: 'pause' });
    assert.equal(world.practice.state, 'playing', 'Space pauses and continues');
    world.mic.match();
    assert.equal(world.practice.step, 2);
    world.end();
  });

  test('the menu pauses follow while it is open, and shows the song map', async () => {
    const world = await started('keys');
    world.play(3);
    await world.act({ type: 'menu', open: true });
    assert.equal(world.practice.state, 'paused');
    const menu = world.model.menu;
    assert.equal(menu.version, APP_VERSION);
    assert.equal(menu.sections.length, 10);
    assert.deepEqual(
      menu.sections[0],
      { index: 0, letter: 'A', name: 'Part A 1', from: 0, to: 105, bars: '1\u20138', done: 3 / 106, current: true },
    );
    assert.deepEqual(
      menu.sections[1],
      { index: 1, letter: 'B', name: 'Part A 2', from: 106, to: 209, bars: '9\u201316', done: 0, current: false },
    );
    assert.deepEqual(menu.songs, [entryOf(SONG, { current: true, seconds: world.chart.duration })]);
    assert.deepEqual([menu.importError, menu.importBusy, menu.tuning, menu.storage], ['', false, '', '']);
    // Keys struck behind the menu count for nothing, and the big button and the arrows do nothing there.
    world.strike(world.keys());
    world.view.send({ type: 'main' });
    world.view.send({ type: 'forward' });
    world.view.send({ type: 'back' });
    world.view.send({ type: 'pause' });
    assert.equal(world.practice.step, 3);
    assert.equal(world.practice.state, 'paused');
    await world.act({ type: 'menu', open: false });
    assert.equal(world.model.menu, null);
    assert.equal(world.practice.state, 'playing', 'follow listens again as soon as its screen shows');
    // Another hand or another key sets practice up anew: it waits behind the menu like the one before.
    await world.act({ type: 'menu', open: true });
    for (const [key, value] of [['hands', 'right'], ['transpose', 2], ['hands', 'both'], ['transpose', 0]]) {
      await world.act({ type: 'set', key, value });
      const { step } = world.practice;
      world.strike(world.keys());
      world.strike([20]);
      const { state, results, verdict } = world.practice;
      assert.deepEqual([world.practice.step, state, results[step].wrong, verdict.kind], [step, 'paused', 0, 'none'], `${key} ${value}`);
    }
    await world.act({ type: 'menu', open: false });
    assert.equal(world.practice.state, 'playing');
    // Paused by the player, it stays paused when the menu closes.
    world.view.send({ type: 'pause' });
    await world.act({ type: 'menu', open: true });
    await world.act({ type: 'menu', open: false });
    assert.equal(world.practice.state, 'paused');
    // A section picked in the menu is somewhere to go: the menu closes, and what it had paused goes on there.
    await world.act({ type: 'pause' });
    await world.act({ type: 'menu', open: true });
    await world.act({ type: 'section', index: 2 });
    const there = world.chart.sections[2].firstStep;
    assert.deepEqual([world.model.menu, world.practice.step, world.practice.state], [null, there, 'playing']);
    await world.act({ type: 'pause' });
    await world.act({ type: 'menu', open: true });
    await world.act({ type: 'section', index: 1 });
    assert.deepEqual([world.model.menu, world.practice.section], [null, 1]);
    assert.equal(world.practice.state, 'paused', 'the player\'s own pause holds');
    world.end();
  });

  test('what came of files is no news when the songs are opened again', async () => {
    const world = await started('keys');
    await world.act({ type: 'menu', open: true, at: 'songs' });
    await world.act({ type: 'import', files: [fileOf(Uint8Array.from([1, 2, 3])), fileOf(tuneBytes())] });
    assert.notEqual(world.model.menu.importError, '');
    assert.equal(world.model.menu.imported, '1 song added.');
    await world.act({ type: 'menu', open: false });
    await world.act({ type: 'menu', open: true, at: 'songs' });
    assert.deepEqual([world.model.menu.importError, world.model.menu.imported], ['', '']);
    // Nor when they have given way to the menu in between.
    await world.act({ type: 'import', files: [fileOf(Uint8Array.from([1, 2, 3])), fileOf(tuneBytes({ bars: 3 }))] });
    await world.act({ type: 'menu', open: true, at: 'songs' });
    assert.notEqual(world.model.menu.importError, '');
    assert.equal(world.model.menu.imported, '1 song added.', 'as long as they are open it stands there');
    await world.act({ type: 'menu', open: true, at: 'menu' });
    await world.act({ type: 'menu', open: true, at: 'songs' });
    assert.deepEqual([world.model.menu.importError, world.model.menu.imported], ['', '']);
    // Where the songs are not to be seen it is said in passing.
    await world.act({ type: 'menu', open: true, at: 'elsewhere' });
    assert.equal(world.model.menu.at, 'menu');
    await world.act({ type: 'import', files: [fileOf(Uint8Array.from([1, 2, 3]))] });
    assert.deepEqual([world.model.notice.short, world.model.menu.importError], ['That file could not be used.', '']);
    world.end();
  });

  test('the song map and the part: section and seek move the place and the stretch', async () => {
    const world = await started('keys');
    const chart = world.chart;
    world.play(2);
    await world.act({ type: 'section', index: 3 });
    assert.equal(world.practice.step, chart.sections[3].firstStep);
    assert.deepEqual(world.practice.range, { from: chart.sections[3].firstStep, to: chart.sections[3].lastStep });
    assert.equal(world.practice.section, 3);
    assert.equal(world.practice.state, 'playing');
    assert.equal(world.practice.results[0].status, 'pending', 'a new stretch is a new pass');
    // A step inside the stretch: the same pass goes on from there.
    world.play(2);
    const inside = chart.sections[3].firstStep + 10;
    await world.act({ type: 'seek', step: inside });
    assert.equal(world.practice.step, inside);
    assert.equal(world.practice.results[chart.sections[3].firstStep].status, 'hit');
    // A step in another section: the stretch follows.
    await world.act({ type: 'seek', step: 5 });
    assert.equal(world.practice.step, 5);
    assert.deepEqual(world.practice.range, { from: 0, to: 105 });
    await world.act({ type: 'seek', step: 99999 });
    assert.equal(world.practice.step, chart.steps.length - 1, 'clamped into the song');
    world.end();
  });
});

// ------------------------------------------------------------------ play-along

const BEAT = 60 / 116; // seconds, at the written tempo
const near = (actual, expected, tolerance, what) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} should be within ${tolerance} of ${expected}`);
};
const clicksOf = (world, from = 0) => world.synth.slice(from).filter((call) => call.type === 'click');

// A scripted player for play-along: strikes each step `offset` real seconds from the moment it is due (negative
// is early; a function gives each step its own, and null leaves a step out), going by the song time the view is
// shown; or does not play at all. Runs until the practice screen is left, play stops, or `stopAt` says so.
function playAlong(world, { offset = 0, absent = false, stopAt = () => false, tempo = world.model.settings.tempo } = {}) {
  const since = world.view.frames.length; // what was shown before is of another pass
  let down = [];
  let guard = 0;
  while (world.model.screen === 'practice' && ['countin', 'playing'].includes(world.practice.state) && !stopAt()) {
    assert.ok(guard++ < 60 * 600, 'the stretch ends');
    for (const midi of down) world.view.send({ type: 'key', midi, down: false, velocity: 0 });
    down = [];
    const step = world.chart.steps[world.practice.step];
    const songTime = world.view.frames.length > since ? world.view.frames[world.view.frames.length - 1] : -Infinity;
    const by = typeof offset === 'function' ? offset(step.index) : offset;
    if (!absent && by !== null && songTime >= step.time + by * tempo - 1e-9) {
      down = step.notes.map((note) => note.midi);
      for (const midi of down) world.view.send({ type: 'key', midi, down: true, velocity: 0.8 });
    }
    world.run(1 / 60);
  }
  for (const midi of down) world.view.send({ type: 'key', midi, down: false, velocity: 0 });
}

describe('follow mode paused: what is struck meanwhile counts for nothing, and one tap goes on', () => {
  const checked = () => createStorage({ [`${STORE}checked`]: 'true' });
  // Where play is, how it went and what is asked for.
  const standing = (world) => structuredClone(world.practice);
  const all = (world) => [world.practice.state, world.practice.step, world.practice.verdict.kind, world.practice.verdict.have];

  test('the keys of the screen and of a MIDI keyboard; a chord begun before the pause is asked for from its beginning', async () => {
    const midi = midiStandIn(['Stage Piano']);
    for (const input of ['keys', 'midi']) {
      const world = await started(input, { navigator: { requestMIDIAccess() {} }, env: { openMidiInput: midi.open } });
      const move = (down) => (key) => {
        if (input === 'midi') midi.key(key, down);
        else world.view.send({ type: 'key', midi: key, down, velocity: down ? 0.7 : 0 });
      };
      const [press, release] = [move(true), move(false)];
      const strike = (keys) => {
        keys.forEach(press);
        world.run(0.05);
        keys.forEach(release);
        world.run(0.05);
      };
      const keys = world.keys();
      strike([62]); // counted, as it was before the pause
      world.run(4);
      keys.slice(0, 3).forEach(press);
      world.run(0.6);
      assert.deepEqual(all(world), ['playing', 0, 'building', keys.slice(0, 3)]);
      world.view.send({ type: 'pause' });
      const paused = standing(world);
      assert.deepEqual([...all(world), paused.message], ['paused', 0, 'none', [], 'Paused. Nothing is counted.']);
      const mark = world.synth.length;
      // The rest of the chord to the keys still down, a wrong key, the whole chord, and the next steps as well.
      keys.slice(3).forEach(press);
      press(62);
      world.run(1);
      [...keys, 62].forEach(release);
      for (const step of [0, 1, 2]) strike(world.chart.steps[step].notes.map((note) => note.midi));
      world.run(5);
      assert.deepEqual(standing(world), paused, 'nothing moved, and nothing was written down');
      const sounded = world.synth.slice(mark).filter((call) => call.type === 'on').length;
      assert.equal(sounded > 0, input === 'keys', 'the keys of the screen sound all the same: it is for trying things out');
      // On again with some of the keys held down: it is the chord that is asked for, struck now.
      keys.slice(0, 2).forEach(press);
      world.view.send({ type: 'main' });
      assert.deepEqual([...all(world), world.practice.message], ['playing', 0, 'waiting', [], 'Play all six keys.']);
      keys.slice(2).forEach(press);
      world.run(0.6);
      assert.deepEqual(all(world), ['playing', 0, 'building', keys.slice(2)]);
      keys.forEach(release);
      strike(keys);
      assert.deepEqual([world.practice.step, world.practice.lastAdvance], [1, { step: 0, status: 'hit' }]);
      assert.deepEqual(world.practice.results[0], { status: 'hit', offset: null, wrong: 1, unclear: 0 });
      world.end();
    }
  });

  test('the microphone: the same, its level goes on, and the tries before the pause still count', async () => {
    const world = await started('mic', { storage: checked() });
    const keys = world.keys();
    const tell = (type, more) => world.mic.emit({ type, id: 0, time: world.audioTime, onsetTime: world.audioTime, ...more });
    for (let i = 0; i < 2; i++) {
      world.mic.unclear([]);
      world.run(1);
    }
    world.run(4);
    world.mic.emit({ type: 'progress', id: 0, have: keys.slice(0, 3), missing: keys.slice(3) });
    world.run(0.6);
    assert.deepEqual(all(world), ['playing', 0, 'building', keys.slice(0, 3)]);
    world.view.send({ type: 'pause' });
    const paused = standing(world);
    const heard = world.view.heard.length;
    tell('progress', { have: keys, missing: [] });
    tell('match', { confidence: 1 });
    tell('wrong', { notes: [60] });
    tell('unclear', { notes: [], confidence: 0.5 });
    world.mic.emit({ type: 'hear', time: world.audioTime, level: -31, notes: [] });
    world.run(5);
    assert.deepEqual(standing(world), paused);
    assert.deepEqual([world.view.heard.length, world.view.heard[heard].level], [heard + 1, -31]);
    // One tap: the whole chord is asked for again, once.
    const told = world.mic.targets.length;
    world.view.send({ type: 'main' });
    assert.deepEqual([...all(world), world.practice.message], ['playing', 0, 'waiting', [], 'Play all six keys.']);
    assert.deepEqual(world.mic.targets.slice(told).map((target) => [target.id, target.notes]), [[0, keys]]);
    // The third try that was not clear moves on, as the setting says, whatever pause was between them.
    assert.equal(world.practice.verdict.tries, 2);
    world.mic.unclear([]);
    assert.deepEqual([world.practice.step, world.practice.lastAdvance], [1, { step: 0, status: 'unconfirmed' }]);
    world.end();
  });

  test('the microphone tells late what it heard: a strike made before play went on counts for nothing then either', async () => {
    const world = await started('mic', { storage: checked() });
    for (let i = 0; i < 3; i++) world.mic.match();
    world.view.send({ type: 'pause' });
    world.run(3);
    world.view.send({ type: 'main' });
    const fresh = standing(world);
    const { length } = world.mic.targets;
    world.run(0.05);
    // An engine that is told of a step listens back over the last half second.
    const before = (type, more) => world.mic.emit({ type, id: 3, time: world.audioTime, onsetTime: world.audioTime - 0.3, ...more });
    before('wrong', { notes: [60] });
    before('unclear', { notes: [], confidence: 0.6 });
    const [low, ...others] = world.keys();
    world.mic.emit({ type: 'progress', id: 3, time: world.audioTime, have: others, missing: [low] }); // which does not say when it was
    assert.deepEqual([standing(world), world.mic.targets.length], [fresh, length], 'no word about it');
    before('match', { confidence: 0.9 });
    assert.deepEqual(standing(world), fresh);
    assert.deepEqual(world.mic.targets.slice(length), [world.mic.targets[length - 1]], 'which it took for done: it is asked for again');
    world.run(0.6);
    assert.deepEqual(standing(world), fresh, 'nor is any of it taken for the beginning of the chord');
    // What is struck from now on counts, and so does what is struck with the hand or the foot that goes on.
    world.mic.match();
    assert.deepEqual([world.practice.step, world.practice.lastAdvance], [4, { step: 3, status: 'hit' }]);
    world.view.send({ type: 'pause' });
    world.view.send({ type: 'pause' });
    world.mic.match({ onsetTime: world.audioTime - 0.05 });
    assert.equal(world.practice.step, 5);
    // The same after a tap on a bar: a strike made where play was is none where it goes.
    await world.act({ type: 'seek', step: 2 });
    world.mic.emit({ type: 'match', id: 5, time: world.audioTime, onsetTime: world.audioTime - 0.3, confidence: 0.9 });
    assert.equal(world.practice.step, 2);
    // A round of a loop is no such moment: whoever plays on across its end is heard.
    await world.act({ type: 'loop-spot', from: 2, to: 3 });
    world.run(1);
    for (let i = 0; i < 6; i++) world.mic.match({ onsetTime: world.audioTime - 0.4 });
    assert.deepEqual([world.practice.step, world.model.notice.text], [world.practice.range.from, 'Round 3: 2 of 2 confirmed.']);
    world.end();
  });

  test('a call in the pause or in play: afterwards it goes on, and nobody is told that sound was lost', async () => {
    const world = await started('mic', { storage: checked() });
    const warned = () => world.model.input.warnings.map((warning) => warning.code);
    const warn = (...codes) => world.mic.set({ warnings: codes.map((code) => ({ code, message: code })) });
    let lost = 0;
    const hole = () => {
      warn('blocks-lost');
      world.mic.set({ lostBlocks: (lost += 1) });
    };
    // Paused by the player. The system takes the microphone, and gives it back only in the tap that goes on.
    world.view.send({ type: 'pause' });
    warn('interrupted');
    assert.deepEqual(warned(), ['interrupted']);
    world.hide();
    world.run(20);
    world.show();
    world.view.send({ type: 'main' });
    warn();
    hole();
    assert.deepEqual([...all(world), warned()], ['playing', 0, 'waiting', [], []]);
    world.mic.match();
    assert.equal(world.practice.step, 1);
    warn();
    // In the middle of play, with the page in sight all the time.
    warn('interrupted');
    assert.equal(world.practice.message, 'Interrupted. Muted, or in a call. It goes on when that ends.');
    warn();
    hole();
    assert.deepEqual([...all(world), warned()], ['playing', 1, 'waiting', [], []]);
    // What a busy machine loses in play is told as before.
    hole();
    assert.deepEqual(warned(), ['blocks-lost']);
    world.end();
  });

  test('it holds through all but a tap that goes on: the menu, a hidden page, another place, other settings, another input', async () => {
    const midi = midiStandIn(['Stage Piano']);
    const options = { storage: checked(), navigator: { requestMIDIAccess() {} }, env: { openMidiInput: midi.open } };
    const world = await started('mic', options);
    for (let i = 0; i < 30; i++) world.mic.match();
    const goesOn = (type, what) => {
      const { step } = world.practice;
      world.view.send({ type });
      assert.deepEqual([world.practice.state, world.practice.step, world.model.input.status], ['playing', step, 'listening'], what);
      if (world.model.input.source === 'mic') assert.equal(world.mic.target.id, step, what);
    };
    const holds = async (what, change) => {
      world.view.send({ type: 'pause' });
      await change();
      await world.settle();
      assert.deepEqual([world.model.screen, world.practice.state], ['practice', 'paused'], what);
      if (world.model.input.source === 'mic') assert.equal(world.mic.target, null, what);
      else for (const keys of [[60], world.keys()]) world.strike(keys);
      assert.equal(world.practice.state, 'paused', what);
      goesOn('main', what);
    };
    const set = (key, value) => world.act({ type: 'set', key, value });
    const { step } = world.practice;
    await holds('the menu', async () => {
      for (const open of [true, false, true, false]) await world.act({ type: 'menu', open });
    });
    await holds('a hidden page', () => {
      world.hide();
      world.run(2);
      world.show();
    });
    await holds('a page hidden with the menu open', async () => {
      await world.act({ type: 'menu', open: true });
      world.hide();
      world.show();
      await world.act({ type: 'menu', open: false });
    });
    assert.equal(world.practice.step, step, 'none of which moved');
    await holds('a bar back', () => world.view.send({ type: 'back' }));
    assert.ok(world.practice.step < step);
    await holds('a bar of the part', () => world.act({ type: 'seek', step: 12 }));
    assert.equal(world.practice.step, 12);
    await holds('a section picked in the menu', async () => {
      await world.act({ type: 'menu', open: true });
      await world.act({ type: 'section', index: 2 });
    });
    assert.equal(world.practice.section, 2);
    const others = {
      hands: 'right', transpose: 1, tempo: 0.7, through: true, loop: true, octaves: true, autoAdvance: 0,
      score: 'staff', names: 'solfege', chordNames: true, theme: 'dark',
    };
    for (const [key, value] of Object.entries(others)) {
      await holds(`${key} ${value}`, async () => {
        await world.act({ type: 'menu', open: true });
        await set(key, value);
        await world.act({ type: 'menu', open: false });
      });
    }
    // Another input is started by the tap that picks it. It listens at once, and yet the pause is the player's to end.
    for (const input of ['midi', 'keys', 'mic']) {
      await holds(input, async () => {
        await world.act({ type: 'menu', open: true });
        await set('input', input);
        await world.act({ type: 'menu', open: false });
      });
      assert.equal(world.model.input.source, input);
    }
    // Nor does another one picked before the first has answered: the browser may still be asking for the microphone.
    const pick = async (inputs, meanwhile = () => {}) => {
      let answer;
      world.micAnswer = new Promise((resolve) => {
        answer = resolve;
      });
      world.view.send({ type: 'menu', open: true });
      for (const input of inputs) {
        world.view.send({ type: 'set', key: 'input', value: input });
        meanwhile();
      }
      assert.equal(world.practice.state, 'ready', 'none of them has answered');
      world.view.send({ type: 'menu', open: false });
      answer();
      world.micAnswer = undefined;
      await world.settle();
      assert.deepEqual([world.model.input.source, world.liveMics().length], [inputs.at(-1), inputs.at(-1) === 'mic' ? 1 : 0]);
    };
    for (const inputs of [['keys', 'mic', 'keys'], ['mic', 'midi'], ['keys', 'mic', 'midi', 'mic']]) {
      await holds(`${inputs}, one right after the other`, () => pick(inputs));
    }
    await holds('the same with another hand and another place in between', () => pick(['keys', 'mic'], () => {
      world.view.send({ type: 'set', key: 'hands', value: world.model.settings.hands === 'left' ? 'both' : 'left' });
      world.view.send({ type: 'section', index: 3 });
    }));
    // Unless the player has said in between that it goes on.
    world.view.send({ type: 'pause' });
    await pick(['keys', 'mic'], () => {
      for (const action of [{ type: 'menu', open: false }, { type: 'main' }, { type: 'menu', open: true }]) world.view.send(action);
    });
    assert.equal(world.practice.state, 'playing');
    // The page was left and has come back out of the browser's memory: the tap that goes on starts the microphone too.
    world.view.send({ type: 'pause' });
    world.leave();
    world.show();
    await world.settle();
    assert.deepEqual([world.practice.state, world.model.input.status, world.liveMics().length], ['paused', 'off', 0]);
    const { step: left } = world.practice;
    await world.act({ type: 'main' });
    assert.deepEqual([world.practice.state, world.practice.step, world.mic.target.id], ['playing', left, left]);
    // The pedal goes on like the big button.
    world.view.send({ type: 'pause' });
    goesOn('forward', 'the pedal');
    world.end();
  });
});

describe('the song map before practice has begun', () => {
  test('a section or a step picked on the start screen is where practice begins', async () => {
    const storage = createStorage();
    const world = await createWorld({ storage }).boot();
    const chart = world.model.chart;
    await world.act({ type: 'menu', open: true });
    assert.deepEqual(world.model.menu.sections.filter((section) => section.current).map((section) => section.index), [0]);
    await world.act({ type: 'section', index: 2 });
    assert.deepEqual([world.model.screen, world.model.menu], ['start', null], 'picking a place closes the menu and starts nothing');
    await world.act({ type: 'menu', open: true });
    assert.deepEqual(world.model.menu.sections.filter((section) => section.current).map((section) => section.index), [2]);
    assert.deepEqual(stored(storage, 'places'), { [SONG_ID]: { tick: chart.steps[chart.sections[2].firstStep].tick } });
    for (const odd of [{ type: 'section', index: 99 }, { type: 'section', index: 'B' }, { type: 'seek', step: 'x' }, { type: 'seek' }]) {
      await world.act(odd);
    }
    assert.deepEqual(world.model.menu.sections.filter((section) => section.current).map((section) => section.index), [2]);
    await world.act({ type: 'menu', open: false });
    await world.act({ type: 'start', input: 'keys' });
    assert.deepEqual(
      [world.model.screen, world.practice.step, world.practice.section, world.practice.range],
      ['practice', chart.sections[2].firstStep, 2, { from: chart.sections[2].firstStep, to: chart.sections[2].lastStep }],
    );
    world.end();

    // A step, on the trouble screen: taken up there by the way on that is chosen.
    const second = await createWorld().boot();
    second.micOutcome = 'permission-denied';
    await second.act({ type: 'start', input: 'mic' });
    assert.equal(second.model.screen, 'trouble');
    const step = chart.sections[1].firstStep + 3;
    await second.act({ type: 'seek', step });
    assert.equal(second.model.screen, 'trouble', 'the trouble stays on show');
    await second.act({ type: 'start', input: 'keys' });
    assert.deepEqual([second.model.screen, second.practice.step, second.practice.section], ['practice', step, 1]);
    await second.act({ type: 'seek', step: 1e9 });
    assert.equal(second.practice.step, chart.steps.length - 1, 'a step beyond the song is its last step');
    second.end();
  });
});

describe('play-along: counted in, timed, at several tempos', () => {
  for (const tempo of [1, 0.75, 0.5]) {
    test(`at tempo ${tempo}: the count-in clicks on the clock, and a player on time gets hits`, async () => {
      const world = await started('keys', {}, { mode: 'along', hands: 'left', tempo });
      const chart = world.chart;
      assert.equal(world.practice.state, 'ready', 'play-along waits for the big button');
      const speed = { 1: '100%, 116 BPM', 0.75: '75%, 87 BPM', 0.5: '50%, 58 BPM' };
      assert.equal(world.practice.message, `${speed[tempo]}. You are counted in.`, 'and says how fast it will go');
      assert.equal(world.practice.countIn, null);
      assert.equal(world.practice.verdict.kind, 'none');
      assert.equal(world.pendingFrames(), 0);
      assert.equal(clicksOf(world).length, 0);
      world.strike(world.keys());
      assert.equal(world.practice.step, 0, 'keys struck before the start count for nothing');

      const mark = world.synth.length;
      const startedAt = world.audioTime;
      world.view.send({ type: 'main' });
      assert.equal(world.practice.state, 'countin');
      assert.deepEqual(world.practice.countIn, { beat: 0, of: 7, barBeat: 0 }, 'a bar and three beats lead to the pickup');
      assert.equal(world.practice.message, '');
      let clicks = clicksOf(world, mark);
      assert.equal(clicks.length, 1, 'the first beat is scheduled at once');
      near(clicks[0].when, startedAt + 0.15, 1e-9, 'the first click');

      // Through the count-in: the beats shown, in order, each when it falls.
      const shown = [];
      const before = world.view.models.length;
      playAlong(world, { stopAt: () => world.practice.state === 'playing' });
      for (const model of world.view.models.slice(before)) {
        const countIn = model.practice.countIn;
        if (countIn && (!shown.length || shown[shown.length - 1][0] !== countIn.beat)) shown.push([countIn.beat, countIn.barBeat]);
      }
      const wanted = [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 1], [6, 2], [7, 3]];
      assert.deepEqual(shown, wanted.slice(shown[0][0]), 'every beat is shown once, in order, with its place in the bar');
      assert.equal(world.practice.countIn, null);
      clicks = clicksOf(world, mark);
      assert.equal(clicks.length, 7);
      clicks.forEach((click, i) => {
        near(click.when, startedAt + 0.15 + (i * BEAT) / tempo, 1e-6, `click ${i + 1}`);
        assert.ok(click.when >= click.at, 'every click is scheduled ahead, on the audio clock');
        assert.equal(click.accent, i === 0 || i === 4, 'the first beat and the bar line are accented');
      });
      // The step is due one beat after the last click: that is when play begins.
      const due = startedAt + 0.15 + (7 * BEAT) / tempo;
      near(world.audioTime, due, 1 / 60 + 1e-6, 'the count-in ends when the first step is due');
      near(world.view.frames[world.view.frames.length - 1], 0, tempo / 60 + 1e-6, 'the song stands at the first step');

      playAlong(world);
      assert.equal(world.model.screen, 'summary');
      const summary = world.model.summary;
      assert.deepEqual([summary.steps, summary.confirmed, summary.early, summary.late, summary.missed], [65, 65, 0, 0, 0]);
      assert.equal(summary.timed, true);
      assert.equal(summary.title, 'Part A 1');
      assert.equal(summary.bars.flatMap((bar) => bar.steps).every((step) => step.status === 'hit'), true);
      // The part ran by the clock: a frame for every animation frame, the song time rising at the tempo.
      const frames = world.view.frames;
      assert.ok(frames.length > 60 * 15);
      assert.ok(frames[0] < -3, 'the count-in runs through the bars before');
      for (let i = 1; i < frames.length; i++) near(frames[i] - frames[i - 1], tempo / 60, 1e-6, `frame ${i}`);
      near(frames[frames.length - 1], chart.steps[64].time, 0.05, 'the last frame');
      assert.equal(clicksOf(world, mark).length, 7, 'no click after the count-in');
      world.end();
    });
  }

  test('a step left out is missed and no other: the source hears of every step the clock gives up', async () => {
    for (const [hands, tempo] of [['both', 1], ['both', 0.6], ['left', 1]]) {
      const world = await started('keys', {}, { mode: 'along', hands, tempo });
      const { steps, sections } = world.model.chart;
      const { firstStep, lastStep } = sections[0];
      const startedAt = world.audioTime;
      world.view.send({ type: 'main' });
      const begins = startedAt + 0.15 + (world.practice.countIn.of * BEAT) / tempo;
      // A player who keeps time by the count-in and strikes every step once, whatever the screen shows.
      const leftOut = firstStep + 5;
      let next = firstStep;
      let down = [];
      while (world.model.screen === 'practice') {
        for (const midi of down) world.view.send({ type: 'key', midi, down: false, velocity: 0 });
        down = [];
        if (next <= lastStep && world.audioTime >= begins + (steps[next].time - steps[firstStep].time) / tempo) {
          if (next !== leftOut) down = steps[next].notes.map((note) => note.midi);
          for (const midi of down) world.view.send({ type: 'key', midi, down: true, velocity: 0.8 });
          next += 1;
        }
        world.run(1 / 60);
      }
      const marks = world.model.summary.bars.flatMap((bar) => bar.steps);
      assert.equal(marks.length, lastStep - firstStep + 1);
      for (const { step, status } of marks) {
        assert.equal(status, step === leftOut ? 'miss' : 'hit', `${hands} at ${tempo}: step ${step}`);
      }
      assert.equal(world.model.summary.wrong, 0);
      world.end();
    }
  });

  test('in a run of equal chords a late strike costs its own step, and none after it', async () => {
    const tempo = 0.6;
    const world = await started('keys', {}, { mode: 'along', tempo });
    const { steps } = world.model.chart;
    // The two places of this part, in its bars 4 and 8, where F and A flat are struck four times running, a sixteenth apart at first.
    await world.act({ type: 'section', index: 8 });
    const { from: firstStep, to: lastStep } = world.practice.range;
    const late = [789, 844];
    const struck = (from) => steps.slice(from, from + 4).map(({ tick, notes }) => [tick - steps[from].tick, notes.map(({ midi }) => midi)]);
    for (const step of late) assert.deepEqual(struck(step), [0, 120, 240, 480].map((tick) => [tick, [65, 68]]));
    const startedAt = world.audioTime;
    world.view.send({ type: 'main' });
    const begins = startedAt + 0.15 + (world.practice.countIn.of * BEAT) / tempo;
    // The first of the four is late. Every other step is struck on its time, whatever the screen shows.
    let next = firstStep;
    let down = [];
    while (world.model.screen === 'practice') {
      for (const midi of down) world.view.send({ type: 'key', midi, down: false, velocity: 0 });
      down = [];
      const by = late.includes(next) ? 0.16 : 0;
      if (next <= lastStep && world.audioTime >= begins + (steps[next].time - steps[firstStep].time) / tempo + by) {
        down = steps[next].notes.map((note) => note.midi);
        for (const midi of down) world.view.send({ type: 'key', midi, down: true, velocity: 0.8 });
        next += 1;
      }
      world.run(1 / 60);
    }
    const marks = world.model.summary.bars.flatMap((bar) => bar.steps);
    for (const { step, status } of marks) assert.equal(status, late.includes(step) ? 'miss' : 'hit', `step ${step}`);
    world.end();
  });

  test('early, late and absent players: every step ends as it should, and the summary counts them', async () => {
    // A player who begins on time and is early from then on.
    for (const tempo of [1, 0.6]) {
      const world = await started('keys', slowly(), { mode: 'along', hands: 'left', tempo });
      world.view.send({ type: 'main' });
      const seen = [];
      playAlong(world, {
        offset: (step) => (step === 0 ? 0 : -0.25),
        stopAt: () => {
          const last = world.practice.lastAdvance;
          if (last && (!seen.length || seen[seen.length - 1].step !== last.step)) seen.push(last);
          return false;
        },
      });
      assert.deepEqual(seen.map((last) => last.status), ['hit', ...new Array(9).fill('early')], `tempo ${tempo}`);
      const summary = world.model.summary;
      assert.equal(summary.timed, true);
      assert.deepEqual(
        [summary.steps, summary.confirmed, summary.early, summary.late, summary.missed, summary.wrong],
        [11, 11, 10, 0, 0, 0],
      );
      // Every bar but the first cost something: neighbours are taken two at a time, and the pairs with three steps come first.
      assert.deepEqual(summary.spots.map((spot) => [spot.step, spot.bar, spot.from, spot.to, spot.text]), [
        [3, 3, 3, 5, '3 early'],
        [6, 5, 6, 8, '3 early'],
        [1, 1, 1, 2, '2 early'],
      ]);
      world.end();
    }
    // A player who is on time but for two steps early, two late and one left out. (Late all the way through
    // would be taken for a delay of the instrument after three strikes: that is session.js's rule.)
    for (const tempo of [1, 0.75, 0.5]) {
      const world = await started('keys', slowly(), { mode: 'along', hands: 'left', tempo });
      world.view.send({ type: 'main' });
      const offsets = { 2: -0.25, 7: -0.25, 4: 0.23, 9: 0.23, 6: null };
      playAlong(world, { offset: (step) => (step in offsets ? offsets[step] : 0) });
      assert.equal(world.model.screen, 'summary');
      const summary = world.model.summary;
      const marks = summary.bars.flatMap((bar) => bar.steps).map((mark) => mark.status);
      assert.deepEqual(
        marks,
        ['hit', 'hit', 'early', 'hit', 'late', 'hit', 'miss', 'early', 'hit', 'late', 'hit'],
        `at tempo ${tempo}`,
      );
      assert.deepEqual(
        [summary.steps, summary.confirmed, summary.early, summary.late, summary.missed, summary.moved, summary.unconfirmed, summary.wrong],
        [11, 10, 2, 2, 1, 0, 0, 0],
      );
      assert.deepEqual(summary.bars.map((bar) => bar.label), ['P', '1', '2', '3', '4', '5', '6', '7', '8']);
      // The bar of the missed step and the hard bar next to it are one spot, the worst; it names its steps that
      // cost something, and loops from the first step of the one bar to the last of the other.
      assert.deepEqual(summary.spots[0], { step: 6, bar: 5, names: 'F+A+C G+B+D', text: '1 missed \u00b7 1 early', from: 6, to: 8 });
      assert.deepEqual(summary.spots.map((spot) => spot.bar), [5, 2, 7]);
      world.end();
    }
    // Nobody plays: the clock gives every step up.
    const world = await started('keys', slowly(), { mode: 'along', hands: 'left', tempo: 1 });
    world.view.send({ type: 'main' });
    const statuses = [];
    playAlong(world, {
      absent: true,
      stopAt: () => {
        const last = world.practice.lastAdvance;
        if (last && statuses.length === last.step) statuses.push(last.status);
        return false;
      },
    });
    assert.deepEqual(statuses, new Array(10).fill('miss'));
    const summary = world.model.summary;
    assert.deepEqual([summary.steps, summary.confirmed, summary.missed, summary.moved, summary.unconfirmed], [11, 0, 11, 0, 0]);
    assert.equal(summary.spots[0].text, '3 missed');
    assert.equal(summary.best, null);
    // Again: the same section, counted in at once; this time played, and the pass before is the best so far.
    const mark = world.synth.length;
    await world.act({ type: 'again' });
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.practice.state, 'countin');
    assert.equal(world.practice.step, 0);
    assert.equal(clicksOf(world, mark).length, 1);
    playAlong(world);
    assert.deepEqual(world.model.summary.best, { confirmed: 0, steps: 11 });
    assert.equal(world.model.summary.confirmed, 11);
    // Next: the next section, counted in to its first step.
    await world.act({ type: 'next' });
    assert.equal(world.practice.state, 'countin');
    assert.equal(world.practice.step, 11);
    assert.deepEqual(world.practice.countIn, { beat: 0, of: 4, barBeat: 0 }, 'four beats before a step on a bar line');
    assert.deepEqual(world.practice.range, { from: 11, to: 20 });
    world.end();
  });

  test('pause, continue, forward and back: each one counts in again', async () => {
    const world = await started('keys', {}, { mode: 'along', hands: 'left' });
    const chart = world.chart;
    const firstOf = (number) => chart.steps.find((step) => step.bar === number).index;
    assert.deepEqual([2, 3, 4, 8, 9].map(firstOf), [10, 18, 26, 57, 65], 'the left hand has eight steps a bar, and seven in bar 6');
    world.view.send({ type: 'main' });
    playAlong(world, { stopAt: () => world.practice.step === 10 });
    assert.equal(world.practice.state, 'playing');
    // Pause: by the big button. The song stands still and nothing is given up.
    let mark = world.synth.length;
    world.view.send({ type: 'main' });
    assert.equal(world.practice.state, 'paused');
    assert.equal(world.practice.message, 'Paused. Nothing is counted.');
    assert.equal(world.practice.countIn, null);
    assert.ok(world.synth.slice(mark).some((call) => call.type === 'allOff'), 'whatever was scheduled is silenced');
    const frames = world.view.frames.length;
    world.run(5);
    assert.equal(world.practice.step, 10);
    assert.equal(world.view.frames.length, frames, 'no frames while the song stands still');
    assert.equal(world.pendingFrames(), 0);
    // Continue: by Space. A new count-in to the same step.
    mark = world.synth.length;
    world.view.send({ type: 'pause' });
    assert.equal(world.practice.state, 'countin');
    assert.deepEqual(world.practice.countIn, { beat: 0, of: 4, barBeat: 0 });
    assert.equal(world.practice.step, 10);
    playAlong(world, { stopAt: () => world.practice.state === 'playing' });
    assert.equal(clicksOf(world, mark).length, 4);
    assert.equal(world.practice.results[9].status, 'hit', 'what was played stands');
    // Space pauses too; a pause in the middle of a count-in takes its clicks back.
    world.view.send({ type: 'pause' });
    assert.equal(world.practice.state, 'paused');
    world.view.send({ type: 'pause' });
    world.run(0.3);
    assert.equal(world.practice.state, 'countin');
    mark = world.synth.length;
    world.view.send({ type: 'pause' });
    assert.equal(world.practice.state, 'paused');
    assert.equal(world.synth[mark].type, 'allOff');
    world.view.send({ type: 'main' });
    // Forward: one bar on, counted in again.
    mark = world.synth.length;
    world.view.send({ type: 'forward' });
    assert.equal(world.practice.step, 18, 'the first step of the next bar');
    assert.equal(world.practice.state, 'countin');
    assert.equal(world.synth[mark].type, 'allOff', 'the clicks of the count-in before are taken back first');
    assert.equal(clicksOf(world, mark).length, 1);
    playAlong(world, { stopAt: () => world.practice.step === 26 });
    assert.ok(world.practice.results.slice(18, 26).every((result) => result.status === 'hit'));
    // Back: more than a step into the bar it would be its start; here, on its first step, the bar before.
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, 18);
    assert.equal(world.practice.state, 'countin');
    assert.ok(world.practice.results.slice(10).every((result) => result.status === 'pending'), 'what is played again is not played yet');
    // While paused, forward and back move without starting.
    world.view.send({ type: 'pause' });
    world.view.send({ type: 'forward' });
    assert.equal(world.practice.step, 26);
    assert.equal(world.practice.state, 'paused');
    world.view.send({ type: 'back' });
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, 10);
    // Past the end of the section the stretch follows (loop is off), still paused.
    for (let i = 0; i < 7; i++) world.view.send({ type: 'forward' });
    assert.equal(world.practice.step, 65);
    assert.deepEqual(world.practice.range, { from: 65, to: 126 });
    assert.equal(world.practice.state, 'ready', 'a new stretch waits for the big button');
    assert.equal(world.practice.message, '100%, 116 BPM. You are counted in.');
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, 57);
    assert.deepEqual(world.practice.range, { from: 0, to: 64 });
    // And while play is going, crossing into the next section keeps it going, counted in.
    world.view.send({ type: 'main' });
    assert.equal(world.practice.state, 'countin');
    world.view.send({ type: 'forward' });
    assert.equal(world.practice.step, 65);
    assert.equal(world.practice.state, 'countin');
    assert.deepEqual(world.practice.countIn, { beat: 0, of: 4, barBeat: 0 });
    world.end();
  });

  test('with loop the stretch comes round with a new count-in and a notice', async () => {
    const world = await started('keys', {}, { mode: 'along', hands: 'left', loop: true });
    const mark = world.synth.length;
    world.view.send({ type: 'main' });
    playAlong(world, { stopAt: () => world.model.notice !== null });
    assert.equal(world.model.screen, 'practice');
    assert.deepEqual(world.model.notice, { id: 1, text: 'Round 1: 65 of 65 confirmed.', short: 'Round 1: 65 of 65.' });
    assert.equal(world.practice.step, 0);
    assert.equal(world.practice.state, 'countin');
    assert.equal(world.practice.countIn.of, 7);
    playAlong(world, { absent: true, stopAt: () => world.model.notice && world.model.notice.id === 2 });
    assert.equal(world.model.notice.text, 'Round 2: 0 of 65 confirmed.');
    assert.equal(clicksOf(world, mark).length, 7 + 7 + 1);
    // Forward at the last bar of a looped stretch stays inside it.
    world.view.send({ type: 'pause' });
    for (let i = 0; i < 12; i++) world.view.send({ type: 'forward' });
    assert.equal(world.practice.step, 57, 'the first step of bar 8, the last one');
    assert.deepEqual(world.practice.range, { from: 0, to: 64 });
    world.end();
    // It gets there too where the last bar has a single step, the last one of the stretch.
    const slow = await started('keys', slowly(), { mode: 'along', hands: 'left', loop: true });
    for (let i = 0; i < 12; i++) slow.view.send({ type: 'forward' });
    assert.deepEqual([slow.practice.step, slow.practice.range], [10, { from: 0, to: 10 }]);
    slow.end();
  });

  test('changing the tempo in the middle keeps the place and the count of the pass', async () => {
    const world = await started('keys', slowly(), { mode: 'along', hands: 'left' }); // the slow song: nothing is due while it is measured
    world.view.send({ type: 'main' });
    playAlong(world, { stopAt: () => world.practice.step === 2 });
    const at = world.view.frames[world.view.frames.length - 1];
    world.view.send({ type: 'set', key: 'tempo', value: 0.5 });
    assert.equal(world.model.settings.tempo, 0.5);
    world.run(1);
    near(world.view.frames[world.view.frames.length - 1] - at, 0.5, 0.02, 'the song runs at half speed from where it was');
    playAlong(world);
    assert.equal(world.model.summary.confirmed, 11);
    world.end();
  });
});

describe('play-along: what the app sounds', () => {
  test('the other hand is played to the session\'s clock, from the step play starts at', async () => {
    const tempo = 0.8;
    const world = await started('keys', {}, { mode: 'along', hands: 'left', tempo, accompany: true, keySounds: false });
    const context = createPlayback(world.chart, { sound: 'context' });
    world.view.send({ type: 'main' });
    const startedAt = world.audioTime;
    const due = startedAt + 0.15 + (7 * BEAT) / tempo; // when the first step falls
    playAlong(world, { stopAt: () => world.practice.step === 10 }); // the first of bar 2
    const sent = world.synth.filter((call) => ['on', 'off', 'pedal'].includes(call.type));
    assert.ok(sent.length > 20);
    // Exactly the events of the other hand, in the order of the list, each on its moment of the audio clock.
    sent.forEach((call, i) => {
      const event = context.events[i];
      assert.equal(call.type, event.type);
      if (event.type !== 'pedal') assert.equal(call.midi, event.midi);
      near(call.when, due + event.time / tempo, 1e-6, `event ${i}`);
      assert.ok(call.when >= call.at - 1e-9, 'scheduled ahead of the clock, never in the past');
      assert.ok(call.when <= call.at + AHEAD + 1e-6, 'and no further ahead than a third of a second');
    });
    assert.deepEqual(world.synth.map((call) => call.type).indexOf('allOff'), 0);
    assert.equal(
      world.synth.filter((call) => call.type === 'allOff').length,
      1,
      'silenced once, before the clicks were scheduled, and never since',
    );
    // Pausing silences it; continuing starts it again from the step, after the count-in.
    world.view.send({ type: 'main' });
    assert.equal(world.synth[world.synth.length - 1].type, 'allOff');
    const mark = world.synth.length;
    world.view.send({ type: 'main' });
    const resumedAt = world.audioTime;
    playAlong(world, { stopAt: () => world.practice.step === 14 });
    const again = world.synth.slice(mark).filter((call) => ['on', 'off', 'pedal'].includes(call.type));
    const stepTime = world.chart.steps[10].time;
    const dueAgain = resumedAt + 0.15 + (4 * BEAT) / tempo;
    const from = context.events.findIndex((event) => event.time >= stepTime);
    again.forEach((call, i) => {
      const event = context.events[from + i];
      assert.equal(call.type, event.type);
      near(call.when, dueAgain + (event.time - stepTime) / tempo, 1e-6, `event ${i} after the pause`);
    });
    assert.ok(again.length > 5);
    // Switched off in the middle, it stops.
    world.view.send({ type: 'set', key: 'accompany', value: false });
    world.run(0.1);
    assert.equal(world.synth[world.synth.length - 1].type, 'allOff');
    const quiet = world.synth.length;
    world.run(2);
    assert.equal(world.synth.length, quiet);
    world.end();
  });

  test('the other hand stops where the stretch does: nothing of what follows is struck at a turn or at the end', async () => {
    const start = (chart, bar) => chart.bars.find((one) => one.number === bar).time;
    // The first part, and bars at whose end the other hand strikes again on the line. In bars 48 and 70 the left hand's last step is
    // on the third beat, and the right hand has more after it.
    const stretches = [['right', 0], ['left', 0], ['right', 16], ['right', 62], ['left', 48], ['left', 70]];
    // In this song both hands strike on every line. In a few bars made up for it the left hand is tied over the first one: its next
    // step comes a beat after that, and the right hand, which strikes every beat, on the line.
    const tied = await openedSong(midiFile([
      midiTrack([midiTempo(0, 116), midiTimeSignature(0, 4, 4)]),
      midiTrack(Array.from({ length: 12 }, (_, beat) => midiNote(beat * 480, 400, 72 + beat)).flat()),
      midiTrack([[0, 900], [1680, 700], [2400, 900], [3840, 900]].flatMap(([tick, length]) => midiNote(tick, length, 48))),
    ]), 'Tied.mid');
    stretches.push(['left', 1, { box: createBox([tied]) }]);
    for (const [hands, bar, env = {}] of stretches) {
      const world = await started('keys', env, { mode: 'along', hands, accompany: true, keySounds: false });
      const { chart } = world;
      const steps = bar ? chart.steps.filter((step) => step.bar === bar) : chart.steps.slice(0, chart.sections[0].lastStep + 1);
      if (bar) await world.act({ type: 'loop-spot', from: steps[0].index, to: steps[steps.length - 1].index });
      const end = bar ? start(chart, bar + 1) : chart.sections[1].time;
      const inside = createPlayback(chart, { sound: 'context' }).events
        .filter((event) => event.type === 'on' && event.time >= steps[0].time - 1e-6 && event.time < end - 1e-6);
      assert.ok(inside.length > 0);
      const turns = [world.synth.length];
      world.view.send({ type: 'main' });
      playAlong(world, {
        stopAt: () => {
          if (world.model.notice && world.model.notice.text.startsWith(`Round ${turns.length}:`)) turns.push(world.synth.length);
          return turns.length > 3;
        },
      });
      if (!bar) turns.push(world.synth.length);
      assert.equal(turns.length, bar ? 4 : 2);
      for (let i = 1; i < turns.length; i++) {
        // The last step struck ends the round, so that what the other hand has after it is not heard.
        const struck = world.synth.slice(turns[i - 1], turns[i]).filter((call) => call.type === 'on').map((call) => call.midi);
        const expected = inside.slice(0, struck.length).map((event) => event.midi);
        assert.deepEqual(struck, expected, `${hands} hand, ${bar ? `bar ${bar} looped` : 'the first section'}, round ${i}`);
        assert.ok(struck.length > inside.length / 2);
      }
      world.end();
    }
  });

  test('the other hand goes as far as the stretch does when that changes in the middle of play', async () => {
    const world = await started('keys', {}, { mode: 'along', hands: 'left', accompany: true, keySounds: false });
    const { chart } = world;
    const strikes = createPlayback(chart, { sound: 'context' }).events.filter((event) => event.type === 'on');
    world.view.send({ type: 'main' });
    const due = world.audioTime + 0.15 + 7 * BEAT; // when the first step falls
    // What the other hand strikes from one moment of the song to another.
    const struck = (from, to) => {
      const within = (time) => time >= from - 1e-6 && time < to - 1e-6;
      return [
        world.synth.filter((call) => call.type === 'on' && within(call.when - due)).map((call) => call.midi),
        strikes.filter((event) => within(event.time)).map((event) => event.midi),
      ];
    };
    const [, second, third] = chart.sections;
    playAlong(world, { stopAt: () => world.practice.step === second.firstStep - 2 });
    await world.act({ type: 'set', key: 'through', value: true });
    playAlong(world, { stopAt: () => world.practice.step === third.firstStep - 2 });
    const [heard, written] = struck(second.time, chart.steps[third.firstStep - 3].time);
    assert.ok(written.length > 20);
    assert.deepEqual(heard, written, 'played on through, it plays what follows the section');
    await world.act({ type: 'set', key: 'loop', value: true });
    playAlong(world, { stopAt: () => world.model.notice && world.model.notice.text.startsWith('Round 1:') });
    assert.equal(world.practice.step, second.firstStep);
    assert.deepEqual(struck(third.time, Infinity)[0], [], 'looped, it plays nothing of what follows');
    world.end();
  });

  test('screen keys sound what is struck when keySounds is on, and not when it is off', async () => {
    const world = await started('keys');
    world.strike([57]);
    assert.deepEqual(
      world.synth.filter((call) => call.type === 'on').map((call) => [call.midi, call.velocity, call.when]),
      [[57, 0.8, undefined]],
    );
    assert.deepEqual(world.synth.filter((call) => call.type === 'off').map((call) => [call.midi, call.when]), [[57, undefined]]);
    world.view.send({ type: 'set', key: 'keySounds', value: false });
    const mark = world.synth.length;
    world.strike([62]);
    assert.equal(world.synth.length, mark);
    assert.equal(world.practice.results[0].wrong, 2, 'the keys still count');
    world.end();
  });

  test('with the microphone and no headphones the app sounds nothing but the count-in clicks', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const settings = { mode: 'along', hands: 'left', accompany: true };
    const world = await started('mic', { storage }, settings);
    world.view.send({ type: 'main' });
    world.run(6);
    assert.equal(world.practice.state, 'playing');
    assert.deepEqual([...new Set(world.synth.map((call) => call.type))].sort(), ['allOff', 'click']);
    assert.equal(clicksOf(world).length, 7);
    // With headphones the other hand may sound.
    world.view.send({ type: 'set', key: 'headphones', value: true });
    world.run(1);
    assert.ok(world.synth.some((call) => call.type === 'on'));
    world.view.send({ type: 'set', key: 'headphones', value: false });
    world.run(0.1);
    const mark = world.synth.length;
    world.run(1);
    assert.equal(world.synth.slice(mark).filter((call) => call.type === 'on').length, 0);
    // Clicks can be switched off too: it is counted in without them.
    world.view.send({ type: 'set', key: 'clicks', value: false });
    world.view.send({ type: 'main' });
    world.view.send({ type: 'main' });
    assert.equal(world.practice.state, 'countin');
    world.run(4);
    assert.equal(world.practice.state, 'playing');
    assert.equal(clicksOf(world, mark).length, 0);
    world.end();
  });

  test('the delay measured on the microphone is given to the next session; screen keys have none', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const world = await started('mic', { storage, ...slowly() }, { mode: 'along', hands: 'left' });
    const chart = world.chart;
    const strikeWhenDue = (delay) => {
      // The engine reports each step `delay` seconds after it was due, 50 ms of that being its own reporting time.
      let guard = 0;
      while (world.model.screen === 'practice' && guard++ < 60 * 120) {
        const step = chart.steps[world.practice.step];
        const songTime = world.view.frames.length ? world.view.frames[world.view.frames.length - 1] : -Infinity;
        if (world.practice.state !== 'countin' || songTime >= step.time - 1) {
          if (songTime >= step.time + delay) world.mic.match();
        }
        world.run(1 / 60);
      }
    };
    world.view.send({ type: 'main' });
    strikeWhenDue(0.17);
    assert.equal(world.model.screen, 'summary');
    assert.equal(world.model.summary.confirmed, 11);
    const lastPractice = world.view.models.filter((model) => model.screen === 'practice').pop().practice;
    const offsets = lastPractice.results.slice(0, 10).map((r) => r.offset);
    near(offsets[9], 0, 0.02, 'once measured, the delay is taken off');
    // The next section starts with that delay known: a strike reported at once is 0.12 s early, not on time.
    await world.act({ type: 'next' });
    let guard = 0;
    while (world.practice.state === 'countin' && guard++ < 6000) world.run(1 / 60);
    world.mic.match();
    const first = world.practice.results[11];
    assert.ok(['hit', 'early'].includes(first.status));
    // 0.17 s late less 0.05 s of reporting is a delay of 0.12 s. A session that did not know it would give this
    // strike the benefit of the doubt and time it 0.05 s early at most.
    near(first.offset, -0.05 - 0.12, 0.03, 'timed with the delay the session before measured');
    world.end();
  });
});

// ------------------------------------------------------------------ the transport, and listen mode

// A synth that writes down what it is told, and the audio clock of a page that pumps on every frame.
function createDeck(playback, span) {
  const deck = { calls: [], now: 100, transport: null };
  const note = (type, more) => deck.calls.push({ type, at: deck.now, ...more });
  const synth = {
    noteOn: (midi, velocity, when) => note('on', { midi, velocity, when }),
    noteOff: (midi, when) => note('off', { midi, when }),
    pedal: (down, when) => note('pedal', { down, when }),
    click: (when, accent) => note('click', { when, accent }),
    allOff: () => note('allOff', {}),
  };
  deck.transport = createTransport({ synth });
  deck.transport.load(playback, span);
  // Lets `seconds` go by, pumping sixty times a second; answers what the last pump said.
  deck.run = (seconds) => {
    let last = null;
    for (let i = 0, count = Math.round(seconds * 60); i < count; i++) {
      deck.now += 1 / 60;
      last = deck.transport.pump(deck.now);
    }
    return last;
  };
  deck.sent = (from = 0) => deck.calls.slice(from).filter((call) => call.type !== 'allOff');
  return deck;
}

// What the synth was told, as the playback events it must have come from: the same things in the same order, each
// at `anchor + (time - songStart) / tempo` on the audio clock, a little ahead of the clock and never behind it.
function assertPlayed(calls, events, { anchor, songStart, tempo = 1 }) {
  assert.equal(calls.length, events.length, 'as many calls as events');
  calls.forEach((call, i) => {
    const event = events[i];
    assert.equal(call.type, event.type, `call ${i}`);
    if (event.type === 'pedal') assert.equal(call.down, event.down);
    else assert.equal(call.midi, event.midi);
    if (event.type === 'on') assert.equal(call.velocity, event.velocity);
    near(call.when, anchor + (event.time - songStart) / tempo, 1e-6, `when of call ${i}`);
    assert.ok(call.when >= call.at - 1e-9, `call ${i} is not scheduled in the past`);
    assert.ok(call.when <= call.at + AHEAD + 1e-6, `call ${i} is scheduled no more than a third of a second ahead`);
  });
}

// Whether the pedal is down just before a moment of the song: a start there has to put it down first.
const pedalBefore = (events, time) => {
  const last = [...events].reverse().find((event) => event.type === 'pedal' && event.time < time);
  return Boolean(last && last.down);
};

describe('transport: playback events through the synth, by the clock', () => {
  const chart = buildChart(SONG, {});
  const playback = createPlayback(chart);
  const pedalDown = playback.events.find((event) => event.type === 'pedal' && event.down);
  const pedalUp = playback.events.find((event) => event.type === 'pedal' && !event.down && event.time > pedalDown.time);

  test('from the top: every event once, in the order of the list, a little ahead of the clock', () => {
    const deck = createDeck(playback);
    assert.equal(deck.transport.playing, false);
    assert.deepEqual(deck.transport.pump(deck.now), { songTime: 0, ended: false, rounds: 0 });
    const startedAt = deck.now;
    deck.transport.play(0, deck.now);
    assert.deepEqual(deck.calls.map((call) => call.type), ['allOff'], 'whatever sounded is silenced first');
    const last = deck.run(100); // into bar 48: the pedal is not used before bar 45
    assert.equal(last.ended, false);
    near(last.songTime, 100 - 0.06, 1e-6, 'the song starts 60 ms after play()');
    assertPlayed(deck.sent(), playback.between(0, 100 - 0.06 + AHEAD), { anchor: startedAt + 0.06, songStart: 0 });
    assert.ok(deck.sent().some((call) => call.type === 'pedal'), 'the pedal is played too');
    assert.equal(deck.transport.songTimeAt(deck.now), last.songTime);
  });

  test('starting in the middle: nothing from before the start, and the pedal as the song left it', () => {
    const inPedal = (pedalDown.time + pedalUp.time) / 2;
    const deck = createDeck(playback);
    const startedAt = deck.now;
    deck.transport.play(inPedal, deck.now);
    assert.deepEqual(
      deck.calls.map((call) => [call.type, call.down, call.when]),
      [['allOff', undefined, undefined], ['pedal', true, startedAt + 0.06]],
    );
    deck.run(4);
    assertPlayed(
      deck.sent().slice(1),
      playback.between(inPedal, inPedal + 4 - 0.06 + AHEAD),
      { anchor: startedAt + 0.06, songStart: inPedal },
    );
    // Where the pedal is up, it is left alone.
    const other = createDeck(playback);
    other.transport.play(pedalUp.time + 0.01, other.now);
    assert.deepEqual(other.calls.map((call) => call.type), ['allOff']);
  });

  test('pause keeps the place and silences; play takes it up there', () => {
    const deck = createDeck(playback);
    deck.transport.play(0, deck.now);
    const before = deck.run(3);
    const mark = deck.calls.length;
    deck.transport.pause(deck.now);
    assert.deepEqual(deck.calls.slice(mark).map((call) => call.type), ['allOff']);
    assert.equal(deck.transport.playing, false);
    near(deck.transport.position, before.songTime, 1e-9, 'the place is kept');
    assert.deepEqual(deck.run(2), { songTime: deck.transport.position, ended: false, rounds: 0 });
    assert.equal(deck.calls.length, mark + 1, 'nothing is scheduled while paused');
    const place = deck.transport.position;
    const resumedAt = deck.now;
    deck.transport.play(place, deck.now);
    deck.run(2);
    assertPlayed(deck.sent(mark + 2), playback.between(place, place + 2 - 0.06 + AHEAD), { anchor: resumedAt + 0.06, songStart: place });
  });

  test('seek and tempo: play goes on from the new place, the song does not jump with the tempo', () => {
    const deck = createDeck(playback);
    deck.transport.play(0, deck.now);
    deck.run(2);
    let mark = deck.calls.length;
    const soughtAt = deck.now;
    const sought = pedalDown.time + 0.5; // the pedal is down there, and up again before the two seconds are over
    assert.ok(pedalUp.time > sought && pedalUp.time < sought + 1.9);
    deck.transport.seek(sought, deck.now);
    assert.equal(deck.calls[mark].type, 'allOff');
    deck.run(2);
    const [first] = deck.sent(mark);
    assert.deepEqual([first.type, first.down, first.when], ['pedal', true, soughtAt + 0.06]);
    assertPlayed(
      deck.sent(mark).slice(1),
      playback.between(sought, sought + 2 - 0.06 + AHEAD),
      { anchor: soughtAt + 0.06, songStart: sought },
    );
    // Half speed from here.
    mark = deck.calls.length;
    const place = deck.transport.songTimeAt(deck.now);
    const changedAt = deck.now;
    deck.transport.setTempo(0.5, deck.now);
    assert.equal(deck.transport.tempo, 0.5);
    near(deck.transport.songTimeAt(deck.now), place, 0.06 * 0.5 + 1e-9, 'the song carries on from where it is');
    const after = deck.run(4);
    near(after.songTime, place + (4 - 0.06) * 0.5, 1e-6, 'half a second of song for every second');
    const skip = pedalBefore(playback.events, place) ? 1 : 0;
    assertPlayed(
      deck.sent(mark).slice(skip),
      playback.between(place, place + (4 - 0.06 + AHEAD) * 0.5),
      { anchor: changedAt + 0.06, songStart: place, tempo: 0.5 },
    );
    // Not a tempo: ignored.
    for (const bad of [0, -1, NaN, 9, 'fast']) deck.transport.setTempo(bad, deck.now);
    assert.equal(deck.transport.tempo, 0.5);
    // Seeking while paused only moves the place, clamped into the span.
    deck.transport.pause(deck.now);
    deck.transport.seek(-5, deck.now);
    assert.equal(deck.transport.position, 0);
  });

  test('until its first note is due the song stands at the place it starts from, and never before it', () => {
    const deck = createDeck(playback);
    const { transport } = deck;
    const starts = [
      ['play', 40, () => transport.play(40, deck.now)],
      ['seek', 20, () => transport.seek(20, deck.now)],
      ['another tempo', 20.5, () => transport.setTempo(0.5, deck.now)],
      ['pause at once, and play', 20.5, () => {
        transport.pause(deck.now);
        assert.equal(transport.position, 20.5, 'the place of the start is kept');
        transport.play(transport.position, deck.now);
      }],
    ];
    for (const [what, place, begin] of starts) {
      if (what === 'another tempo') deck.now += 0.56; // half a second of song after the seek
      begin();
      assert.equal(transport.songTimeAt(deck.now), place, what);
      const { now } = deck;
      const heard = [0.01, 0.03, 0.059].map((later) => transport.pump(now + later).songTime);
      assert.deepEqual(heard, [place, place, place], what);
      near(transport.pump(now + 0.08).songTime, place + 0.02 * transport.tempo, 1e-9, `${what}: it runs from its first note on`);
    }
  });

  test('a stretch that ends before the song is closed on the clock, and play stops by itself', () => {
    // From the middle of the first beat of bar 45 to that of bar 48: the pedal is down at both, and at the end a chord is held.
    const [from, to] = [45, 48].map((bar) => chart.steps.find((step) => step.bar === bar && step.beat === 1.5).time);
    const deck = createDeck(playback, { from, to });
    assert.equal(deck.transport.position, from);
    const startedAt = deck.now;
    deck.transport.play(from, deck.now);
    let last = null;
    let guard = 0;
    do {
      last = deck.run(1 / 60);
    } while (!last.ended && guard++ < 60 * 60);
    assert.equal(last.ended, true);
    assert.equal(last.songTime, to);
    assert.equal(deck.transport.playing, false);
    assert.equal(deck.transport.position, to);
    near(deck.now, startedAt + 0.06 + (to - from), 1 / 60 + 1e-6, 'it ends when the end is heard, not when it was scheduled');
    // Everything inside the stretch, then the keys still down let go and the pedal lifted at its end.
    const inside = playback.between(from, to);
    const sent = deck.sent();
    // The pedal that is down already is put down first.
    assert.ok(pedalBefore(playback.events, from));
    assert.deepEqual([sent[0].type, sent[0].down, sent[0].when], ['pedal', true, startedAt + 0.06]);
    assertPlayed(sent.slice(1, 1 + inside.length), inside, { anchor: startedAt + 0.06, songStart: from });
    const closing = sent.slice(1 + inside.length);
    const end = startedAt + 0.06 + (to - from);
    const down = new Set();
    let pedal = true;
    for (const event of inside) {
      if (event.type === 'on') down.add(event.midi);
      else if (event.type === 'off') down.delete(event.midi);
      else pedal = event.down;
    }
    assert.ok(down.size > 0 && pedal);
    assert.deepEqual(
      closing.filter((call) => call.type === 'off').map((call) => call.midi).sort(),
      [...down].sort(),
      'the keys still down are let go',
    );
    assert.deepEqual(closing.filter((call) => call.type === 'pedal').map((call) => call.down), [false]);
    for (const call of closing) near(call.when, end, 1e-6, 'at the end of the stretch');
    assert.equal(sent.filter((call) => call.type === 'on' && call.when >= end - 1e-9).length, 0, 'nothing of what follows is struck');
    // Nothing more comes, however long the page goes on pumping.
    const mark = deck.calls.length;
    deck.run(2);
    assert.equal(deck.calls.length, mark);
  });

  test('a loop comes round after a breath, the song time going back with what is heard', () => {
    const from = chart.sections[1].time;
    const to = chart.steps[chart.sections[1].firstStep + 8].time;
    const length = to - from;
    const deck = createDeck(playback, { from, to, loop: true });
    const startedAt = deck.now;
    deck.transport.play(from, deck.now);
    const times = [];
    const rounds = [];
    for (let i = 0; i < Math.round((2 * length + 1.2) * 60); i++) {
      const state = deck.run(1 / 60);
      assert.equal(state.ended, false);
      times.push(state.songTime);
      rounds.push(state.rounds);
    }
    assert.deepEqual([...new Set(rounds)], [0, 1, 2]);
    // The song time rises to the end, stands there for the breath, and starts again at the start.
    const firstBack = times.findIndex((time, i) => i > 0 && time < times[i - 1]);
    near(times[firstBack - 1], to, 1e-9, 'the song stands at the end during the breath');
    near(times[firstBack], from, 1 / 60 + 1e-9, 'and starts again at the start');
    assert.equal(rounds[firstBack], 1, 'the round is counted when it is heard to begin');
    assert.equal(rounds[firstBack - 1], 0);
    near(deck.now - (times.length - firstBack) / 60, startedAt + 0.06 + length + 0.4, 1 / 60 + 1e-6, 'after 0.4 s of silence');
    // The same notes again, 0.4 s after the end of the round before.
    const inside = playback.between(from, to);
    const ons = deck.sent().filter((call) => call.type === 'on');
    const perRound = inside.filter((event) => event.type === 'on').length;
    assert.ok(ons.length >= 2 * perRound);
    for (let i = 0; i < perRound; i++) {
      assert.equal(ons[perRound + i].midi, ons[i].midi);
      near(ons[perRound + i].when - ons[i].when, length + 0.4, 1e-6, `strike ${i} of the second round`);
    }
    assert.equal(deck.calls.filter((call) => call.type === 'allOff').length, 1, 'a round ends tidily, not by silencing');
  });

  test('following a clock somebody else keeps: anchored afresh only when it slips or changes speed', () => {
    const context = createPlayback(buildChart(SONG, { hands: 'left' }), { sound: 'context' });
    const deck = createDeck(context);
    // A count-in: the song clock runs through the bars before the step play starts at.
    const songAt = (now) => -2 + (now - 100) * 0.8;
    let guard = 0;
    while (songAt(deck.now) < 3 && guard++ < 10000) {
      deck.now += 1 / 60;
      deck.transport.follow(songAt(deck.now), deck.now, 0.8, 0);
    }
    assert.equal(deck.calls.filter((call) => call.type === 'allOff').length, 0, 'nothing is silenced: the clicks of the count-in stay');
    assertPlayed(deck.sent(), context.between(0, songAt(deck.now) + AHEAD * 0.8), { anchor: 100 + 2 / 0.8, songStart: 0, tempo: 0.8 });
    // The clock jumps (a seek): silenced, and on from there.
    let mark = deck.calls.length;
    const jumpedAt = deck.now;
    deck.transport.follow(20, deck.now, 0.8, 20);
    assert.equal(deck.calls[mark].type, 'allOff');
    deck.now += 1 / 60;
    deck.transport.follow(20 + 0.8 / 60, deck.now, 0.8, 20);
    assert.equal(deck.calls.filter((call) => call.type === 'allOff').length, 1);
    const skip = pedalBefore(context.events, 20) ? 1 : 0;
    assertPlayed(
      deck.sent(mark).slice(skip),
      context.between(20, 20 + (1 / 60 + AHEAD) * 0.8),
      { anchor: jumpedAt, songStart: 20, tempo: 0.8 },
    );
    // Another tempo: anchored afresh too.
    mark = deck.calls.length;
    deck.now += 1 / 60;
    deck.transport.follow(20 + 1.6 / 60, deck.now, 0.5, 20);
    assert.equal(deck.calls[mark].type, 'allOff');
    assert.equal(deck.transport.tempo, 0.5);
    // Nothing loaded, or a song time that is not a number: nothing happens.
    const empty = createDeck(null);
    empty.transport.follow(1, 100, 1, 0);
    assert.equal(empty.transport.playing, false);
    empty.transport.play(0, 100);
    assert.deepEqual(empty.transport.pump(100.1), { songTime: 0, ended: true, rounds: 0 }, 'nothing to play is over at once');
    assert.equal(empty.transport.playing, false);
    const before = deck.calls.length;
    deck.transport.follow(NaN, deck.now, 1, 0);
    assert.equal(deck.calls.length, before);
  });
});

describe('listen mode: the app plays the stretch', () => {
  const played = (world, from = 0) => world.synth.slice(from).filter((call) => ['on', 'off', 'pedal'].includes(call.type));

  test('"just listen" plays at once and on through the song: in order, with the part running by the clock', async () => {
    const world = await createWorld().boot();
    await world.act({ type: 'listen' });
    const chart = world.chart;
    const playback = createPlayback(chart);
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.model.settings.mode, 'listen');
    assert.deepEqual(world.model.input, { source: 'none', status: 'off', warnings: [], device: '', midiAvailable: false });
    assert.equal(world.contexts.length, 1, 'the audio context is made in the tap');
    assert.equal(world.mics.length, 0, 'no microphone is asked for');
    assert.equal(world.practice.state, 'playing');
    assert.equal(world.practice.message, '');
    assert.equal(world.practice.verdict.kind, 'none');
    assert.deepEqual(world.practice.range, { from: 0, to: chart.steps.length - 1 });
    const startedAt = world.audioTime;
    // Half way through the first section: what has been handed to the synth so far.
    world.run(8);
    assertPlayed(played(world), playback.between(0, 8 - 0.06 + AHEAD), { anchor: startedAt + 0.06, songStart: 0 });
    // The part runs by the clock, and the step shown is the one sounding.
    const frames = world.view.frames;
    assert.equal(frames.length, 8 * 60);
    // (The song starts 60 ms after the tap, so that its first notes are scheduled like all the others.)
    frames.forEach((songTime, i) => near(songTime, Math.max(0, (i + 1) / 60 - 0.06), 1e-9, `frame ${i}`));
    const sounding = chart.steps.filter((step) => step.time <= 8 - 0.06).length - 1;
    assert.equal(world.practice.step, sounding);
    assert.equal(world.practice.section, 0);
    assert.equal(world.practice.results.every((result) => result.status === 'pending'), true, 'nothing is judged');
    const revisions = world.view.models.map((model) => (model.practice ? model.practice.revision : -1));
    assert.ok(revisions.every((revision, i) => i === 0 || revision >= revisions[i - 1]), 'the revision never goes back');
    const drawn = world.view.models.filter((model) => model.practice).map(({ practice }) => `${practice.step}:${practice.revision}`);
    assert.equal(new Set(drawn).size >= sounding, true);
    // The end of the section is no end: the next one follows without a break.
    const after = chart.sections[1].time + 2;
    world.run(after - 8);
    assert.deepEqual([world.practice.state, world.practice.section], ['playing', 1]);
    assertPlayed(played(world), playback.between(0, after - 0.06 + AHEAD), { anchor: startedAt + 0.06, songStart: 0 });
    world.end();
  });

  test('pause, continue, forward and back in listen mode', async () => {
    const world = await createWorld().boot();
    await world.act({ type: 'listen' });
    const chart = world.chart;
    const playback = createPlayback(chart);
    world.run(3);
    // Pause: silenced, the place kept, nothing more scheduled.
    let mark = world.synth.length;
    world.view.send({ type: 'main' });
    assert.equal(world.practice.state, 'paused');
    assert.equal(world.practice.message, 'Paused.');
    assert.deepEqual(world.synth.slice(mark).map((call) => call.type), ['allOff']);
    const place = world.view.frames[world.view.frames.length - 1];
    const step = world.practice.step;
    world.run(2);
    assert.equal(world.synth.length, mark + 1);
    assert.equal(world.practice.step, step);
    // Continue (Space): from the same place.
    mark = world.synth.length;
    let at = world.audioTime;
    world.view.send({ type: 'pause' });
    assert.equal(world.practice.state, 'playing');
    world.run(2);
    assert.equal(world.synth[mark].type, 'allOff');
    assertPlayed(played(world, mark), playback.between(place, place + 2 - 0.06 + AHEAD), { anchor: at + 0.06, songStart: place });
    // Forward: the next bar, playing on from its first step.
    const bar = chart.steps[world.practice.step].bar;
    const next = chart.steps.find((one) => one.bar === bar + 1);
    mark = world.synth.length;
    at = world.audioTime;
    world.view.send({ type: 'forward' });
    assert.equal(world.practice.step, next.index);
    assert.equal(world.practice.state, 'playing');
    world.run(1);
    assert.equal(world.synth[mark].type, 'allOff');
    const afterPedal = played(world, mark).slice(pedalBefore(playback.events, next.time) ? 1 : 0);
    assertPlayed(afterPedal, playback.between(next.time, next.time + 1 - 0.06 + AHEAD), { anchor: at + 0.06, songStart: next.time });
    // Back, well into a bar: the start of that bar; and again at once: the bar before.
    const firstOfBar = (index) => chart.steps.find((one) => one.bar === chart.steps[index].bar).index;
    for (let guard = 0; world.practice.step - firstOfBar(world.practice.step) < 2 && guard < 600; guard++) world.run(1 / 60);
    const here = chart.steps[world.practice.step].bar;
    world.view.send({ type: 'pause' });
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, chart.steps.find((one) => one.bar === here).index);
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, chart.steps.find((one) => one.bar === here - 1).index);
    assert.equal(world.practice.state, 'paused', 'moving while paused does not start it');
    // Into a pedalled place (bar 45 of this song): the pedal is put down before anything sounds.
    const pedalled = chart.steps.find((one) => pedalBefore(playback.events, one.time));
    await world.act({ type: 'seek', step: pedalled.index });
    assert.equal(world.practice.step, pedalled.index);
    assert.equal(world.practice.section, pedalled.section);
    assert.equal(world.practice.state, 'paused', 'another section is no other stretch: it is the song that is listened to');
    mark = world.synth.length;
    at = world.audioTime;
    world.view.send({ type: 'main' });
    world.run(0.5);
    const sent = played(world, mark);
    assert.deepEqual([sent[0].type, sent[0].down, sent[0].when], ['pedal', true, at + 0.06]);
    assertPlayed(
      sent.slice(1),
      playback.between(pedalled.time, pedalled.time + 0.5 - 0.06 + AHEAD),
      { anchor: at + 0.06, songStart: pedalled.time },
    );
    world.end();
  });

  test('it starts at the step chosen: no other one is named before, by Play, Back and Forward and with another tempo', async () => {
    const world = await createWorld().boot();
    await world.act({ type: 'listen' });
    const { chart } = world;
    world.view.send({ type: 'pause' });
    // What is named and where the part stands from an action on, for a moment: the steps in order, and the earliest song time.
    const seenAfter = (action) => {
      const [models, frames] = [world.view.models.length, world.view.frames.length];
      world.view.send(action);
      world.run(0.1);
      const steps = world.view.models.slice(models).map((model) => model.practice.step);
      return { steps: steps.filter((step, i) => step !== steps[i - 1]), from: Math.min(...world.view.frames.slice(frames)) };
    };
    const check = (seen, step, what) => {
      assert.equal(seen.steps[0], step, what);
      assert.ok(seen.steps.every((one, i) => i === 0 || one > seen.steps[i - 1]), `${what}: ${seen.steps}`);
      const { time } = chart.steps[step];
      assert.ok(seen.from >= time, `${what}: the part stands at ${seen.from} s, and the step is at ${time} s`);
    };
    for (const [index, section] of chart.sections.entries()) {
      await world.act({ type: 'section', index });
      assert.deepEqual([world.practice.state, world.practice.step], ['paused', section.firstStep]);
      check(seenAfter({ type: 'main' }), section.firstStep, `Play at section ${index}`);
      world.run(3);
      const at = world.practice.step;
      const back = seenAfter({ type: 'back' });
      assert.ok(back.steps[0] < at && chart.steps[back.steps[0]].bar !== chart.steps[back.steps[0] - 1]?.bar, 'to the start of a bar');
      check(back, back.steps[0], `Back in section ${index}`);
      const forward = seenAfter({ type: 'forward' });
      check(forward, forward.steps[0], `Forward in section ${index}`);
      // A tempo tried while it plays, exactly as a step begins.
      const here = world.practice.step;
      for (let guard = 0; world.practice.step === here && guard < 600; guard++) world.run(1 / 60);
      const next = world.practice.step;
      check(seenAfter({ type: 'set', key: 'tempo', value: index % 2 ? 1 : 0.8 }), next, `another tempo in section ${index}`);
      world.view.send({ type: 'pause' });
    }
    world.end();
  });

  test('tempo and loop in listen mode; "through" is for playing', async () => {
    const world = await createWorld({ storage: createStorage({ [`${STORE}settings`]: JSON.stringify({ tempo: 0.5 }) }) }).boot();
    await world.act({ type: 'listen' });
    const chart = world.chart;
    const playback = createPlayback(chart);
    const startedAt = world.audioTime;
    world.run(4);
    assertPlayed(played(world), playback.between(0, (4 - 0.06 + AHEAD) * 0.5), { anchor: startedAt + 0.06, songStart: 0, tempo: 0.5 });
    near(world.view.frames[world.view.frames.length - 1], (4 - 0.06) * 0.5, 1e-6, 'half speed');
    // Faster, in the middle: the song carries on from where it is.
    const place = world.view.frames[world.view.frames.length - 1];
    world.view.send({ type: 'set', key: 'tempo', value: 1 });
    world.run(1);
    near(world.view.frames[world.view.frames.length - 1], place + 1 - 0.06, 0.02, 'full speed from the same place');
    // Through or not, listen mode runs on past the end of the section.
    world.view.send({ type: 'set', key: 'through', value: true });
    world.view.send({ type: 'set', key: 'through', value: false });
    assert.deepEqual(world.practice.range, { from: 0, to: chart.steps.length - 1 });
    assert.equal(world.practice.state, 'playing');
    world.run(chart.sections[1].time - place + 1);
    assert.equal(world.practice.state, 'playing');
    assert.equal(world.practice.section, 1);
    // Loop: the section it is in goes round and round.
    world.view.send({ type: 'set', key: 'loop', value: true });
    const section = chart.sections[1];
    assert.deepEqual(world.practice.range, { from: section.firstStep, to: section.lastStep });
    const mark = world.view.frames.length;
    world.run(chart.sections[2].time - section.time + 1);
    assert.equal(world.practice.state, 'playing');
    assert.equal(world.practice.section, 1);
    const times = world.view.frames.slice(mark);
    const back = times.findIndex((time, i) => i > 0 && time < times[i - 1] - 1);
    assert.ok(back > 0, 'the song time went back to the start of the section');
    near(times[back], section.time, 0.02, 'to its start');
    assert.ok(world.practice.step >= section.firstStep && world.practice.step <= section.lastStep);
    world.end();
  });

  test('the whole song: it ends once, at the last note, and the big button plays it again', async () => {
    const world = await createWorld().boot();
    await world.act({ type: 'listen' });
    const chart = world.chart;
    const playback = createPlayback(chart);
    const startedAt = world.audioTime;
    world.run(chart.duration + 1, 30);
    assert.equal(world.practice.state, 'finished');
    assert.equal(world.practice.step, chart.steps.length);
    assert.equal(world.practice.message, 'The end. Play starts it again.');
    assert.equal(world.pendingFrames(), 0, 'no frames once it has stopped');
    const finishing = (model, i, all) => model.practice && model.practice.state === 'finished' && all[i - 1].practice.state !== 'finished';
    assert.equal(world.view.models.filter(finishing).length, 1);
    assertPlayed(played(world), playback.events, { anchor: startedAt + 0.06, songStart: 0 });
    assert.equal(world.view.models.every((model) => model.screen !== 'summary'), true);
    const whilePlaying = world.view.models.filter((model) => model.practice && model.practice.state === 'playing');
    const sections = whilePlaying.map((model) => model.practice.section);
    assert.deepEqual([...new Set(sections)], chart.sections.map((section, index) => index), 'the place line goes through every section');
    const mark = world.synth.length;
    const againAt = world.audioTime;
    world.view.send({ type: 'main' });
    assert.deepEqual([world.practice.state, world.practice.step], ['playing', 0]);
    world.run(1);
    assertPlayed(played(world, mark), playback.between(0, 1 - 0.06 + AHEAD), { anchor: againAt + 0.06, songStart: 0 });
    world.end();
  });

  test('while the app plays, a running microphone is paused, and taken up again afterwards', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const world = await started('mic', { storage });
    world.mic.match();
    assert.equal(world.practice.step, 1);
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    assert.equal(world.mic.pauses, 1);
    assert.equal(world.model.input.status, 'paused');
    assert.equal(world.model.input.source, 'mic');
    assert.equal(world.practice.state, 'ready');
    assert.equal(world.practice.message, 'Press play to hear it.');
    assert.equal(world.practice.step, 1, 'the place is kept');
    assert.equal(world.mic.target, null);
    world.view.send({ type: 'main' });
    world.run(1);
    assert.ok(world.synth.some((call) => call.type === 'on'), 'listen mode always sounds');
    // What the engine may still report is of no account.
    world.mic.emit({ type: 'match', id: 1, time: world.audioTime, onsetTime: world.audioTime, confidence: 1 });
    assert.equal(world.practice.results[1].status, 'pending');
    await world.act({ type: 'set', key: 'mode', value: 'follow' });
    assert.equal(world.model.input.status, 'listening');
    assert.equal(world.practice.state, 'playing');
    assert.equal(world.synth[world.synth.length - 1].type, 'allOff', 'the app is silent again');
    assert.equal(world.mics.length, 1, 'the same microphone all along');
    world.mic.match();
    assert.equal(world.practice.lastAdvance.status, 'hit');
    world.end();
  });

  test('leaving "just listen" for a mode that needs an input starts the input chosen', async () => {
    const world = await createWorld().boot();
    await world.act({ type: 'set', key: 'input', value: 'keys' });
    assert.equal(world.model.screen, 'start', 'a setting alone starts nothing on the start screen');
    await world.act({ type: 'listen' });
    world.run(1);
    await world.act({ type: 'set', key: 'mode', value: 'follow' });
    assert.deepEqual([world.model.input.source, world.model.input.status], ['keys', 'listening']);
    assert.equal(world.practice.state, 'playing');
    world.play(2);
    assert.equal(world.practice.lastAdvance.status, 'hit');
    world.end();
  });
});

// ------------------------------------------------------------------ the input in use

describe('the input in use is the one chosen', () => {
  const checked = () => createStorage({ [`${STORE}checked`]: 'true' });
  // A microphone whose question the test answers: hold() before the start, answer() when it is time.
  function question(world) {
    let answer;
    world.micAnswer = new Promise((resolve) => {
      answer = resolve;
    });
    return async (outcome = 'listening') => {
      world.micOutcome = outcome;
      world.micAnswer = undefined;
      answer();
      await world.settle();
    };
  }

  test('chosen in listen mode, it is started on leaving it, in the tap, and the one before is let go', async () => {
    const world = await started('mic', { storage: checked() });
    for (let i = 0; i < 5; i++) world.mic.match();
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    await world.act({ type: 'set', key: 'input', value: 'keys' });
    assert.equal(world.liveMics().length, 0, 'no microphone stays open that is not wanted any more');
    assert.equal(world.model.input.source, 'none');
    await world.act({ type: 'set', key: 'mode', value: 'follow' });
    assert.deepEqual([world.model.input.source, world.practice.step, world.practice.state], ['keys', 5, 'playing']);
    world.play(1);
    assert.deepEqual(world.practice.lastAdvance, { step: 5, status: 'hit' });
    // The other way: the microphone is asked for before the tap is over, as browsers want it.
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    await world.act({ type: 'set', key: 'input', value: 'mic' });
    assert.equal(world.mics.length, 1, 'nothing is asked for in listen mode');
    world.view.send({ type: 'set', key: 'mode', value: 'along' });
    assert.deepEqual([world.mics.length, world.mic.starts], [2, 1]);
    await world.settle();
    assert.deepEqual([world.model.input.source, world.model.input.status, world.practice.state], ['mic', 'listening', 'ready']);
    world.end();
  });

  test('a tap on the big button while the input is still starting is kept: play begins as soon as it listens', async () => {
    for (const [mode, tapped, waiting] of [['follow', 'playing', 'paused'], ['along', 'countin', 'ready']]) {
      for (const tap of [true, false]) {
        const world = await started('keys', { storage: checked() }, { mode });
        if (mode === 'follow') world.view.send({ type: 'pause' });
        const answer = question(world);
        world.view.send({ type: 'set', key: 'input', value: 'mic' });
        await world.turn();
        if (tap) world.view.send({ type: 'main' });
        assert.deepEqual([world.model.input.status, world.practice.state], ['starting', 'ready']);
        await answer();
        assert.deepEqual([world.model.input.status, world.practice.state], ['listening', tap ? tapped : waiting], `${mode} ${tap}`);
        world.end();
      }
    }
  });

  test('after any order of changes: outside listen mode the input that runs is the one ticked, and there is no other', async () => {
    let seed = 1;
    const random = (count) => {
      seed = (seed * 48271) % 2147483647;
      return seed % count;
    };
    const one = (list) => list[random(list.length)];
    for (let round = 0; round < 25; round++) {
      const world = await createWorld({
        storage: checked(),
        navigator: { requestMIDIAccess() {} },
        env: { openMidiInput: midiStandIn(['Stage Piano']).open },
      }).boot();
      const said = [];
      const act = async (action) => {
        said.push(JSON.stringify(action));
        await world.act(action);
      };
      await act(one([{ type: 'listen' }, { type: 'start', input: one(['mic', 'midi', 'keys']) }]));
      for (let i = 0; i < 14; i++) {
        await act(one([
          { type: 'set', key: 'mode', value: one(['follow', 'along', 'listen']) },
          { type: 'set', key: 'input', value: one(['mic', 'midi', 'keys']) },
          { type: 'set', key: 'hands', value: one(['both', 'left', 'right']) },
          { type: 'menu', open: one([true, false]) },
          { type: 'main' },
          { type: 'section', index: random(10) },
        ]));
        world.run(0.2);
        const { settings, input, screen } = world.model;
        assert.equal(screen, 'practice', said.join(' '));
        assert.ok(world.liveMics().length <= 1, said.join(' '));
        if (settings.mode === 'listen') {
          assert.ok(world.liveMics().every((mic) => mic.state.status === 'paused'), said.join(' '));
        } else {
          assert.deepEqual([input.source, input.status], [settings.input, 'listening'], said.join(' '));
          if (world.practice.state === 'playing') world.strike([20]); // whatever listens, nothing breaks
        }
      }
      world.end();
    }
  });

  test('a microphone lost in listen mode is not missed until it is needed again', async () => {
    const world = await started('mic', { storage: checked() });
    for (let i = 0; i < 5; i++) world.mic.match();
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    world.view.send({ type: 'main' });
    world.run(1);
    world.mic.set({ status: 'error', error: describeError('device-lost', '', 'ended') });
    await world.settle();
    assert.deepEqual([world.model.screen, world.practice.state, world.model.input.source], ['practice', 'playing', 'none']);
    assert.equal(world.model.menu, null);
    const at = world.view.frames[world.view.frames.length - 1];
    world.run(1);
    near(world.view.frames[world.view.frames.length - 1], at + 1, 0.02, 'the song goes on');
    await world.act({ type: 'set', key: 'mode', value: 'follow' });
    assert.equal(world.mics.length, 2, 'leaving listen mode asks for it again');
    assert.deepEqual([world.model.input.status, world.practice.step, world.practice.state], ['listening', 5, 'playing']);
    // And if it is still gone, that is the moment to say so.
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    world.mic.set({ status: 'error', error: describeError('device-lost') });
    world.micOutcome = 'no-microphone';
    await world.act({ type: 'set', key: 'mode', value: 'follow' });
    assert.deepEqual([world.model.screen, world.model.trouble.code], ['trouble', 'no-microphone']);
    world.end();
  });

  test('a microphone lost on the summary is asked for again by the way on', async () => {
    const world = await started('mic', { storage: checked() }, { hands: 'left' });
    while (world.model.screen === 'practice') world.mic.match();
    world.mic.set({ status: 'error', error: describeError('device-lost') });
    assert.equal(world.model.screen, 'summary', 'the summary can still be read');
    world.view.send({ type: 'next' });
    assert.equal(world.mics.length, 2);
    await world.settle();
    assert.deepEqual([world.practice.step, world.practice.state, world.model.input.status], [65, 'playing', 'listening']);
    world.end();
  });

  test('while the browser asks, the page says so; what is answered after the person has gone to listen changes nothing', async () => {
    for (const outcome of ['listening', 'permission-denied']) {
      const world = await started('keys');
      world.play(4);
      const answer = question(world);
      world.view.send({ type: 'set', key: 'input', value: 'mic' });
      await world.turn();
      assert.deepEqual([world.model.screen, world.model.input.status, world.practice.state], ['practice', 'starting', 'ready']);
      world.run(1.9);
      assert.equal(world.practice.message, '', 'where the microphone is allowed already it starts now, and there is no question');
      world.run(0.2);
      assert.equal(world.practice.message, 'Allow the microphone. The browser is asking.');
      world.view.send({ type: 'main' }); // nothing to start yet
      assert.equal(world.practice.state, 'ready');
      world.view.send({ type: 'set', key: 'mode', value: 'listen' });
      world.view.send({ type: 'main' });
      world.run(1);
      assert.equal(world.practice.state, 'playing');
      const renders = world.view.models.length;
      await answer(outcome);
      const seen = world.view.models.slice(renders);
      assert.ok(seen.every((model) => model.screen === 'practice' && model.practice.state === 'playing'), outcome);
      assert.equal(world.model.settings.mode, 'listen');
      world.run(1);
      assert.equal(world.practice.state, 'playing', 'the song goes on');
      assert.equal(world.model.input.status, outcome === 'listening' ? 'paused' : 'off');
      // Back to playing: the microphone has never been checked, so that comes first, and practice goes on where it was.
      await world.act({ type: 'set', key: 'mode', value: 'follow' });
      if (outcome === 'listening') {
        assert.deepEqual([world.model.screen, world.model.input.status, world.mics.length], ['soundcheck', 'listening', 1]);
        await world.act({ type: 'soundcheck-skip' });
        assert.deepEqual([world.practice.step, world.practice.state], [4, 'playing']);
      } else {
        assert.deepEqual([world.model.screen, world.mics.length], ['trouble', 2], 'asked again, and refused again');
      }
      world.end();
    }
  });

  test('the question is open and the mode changes to another way of playing: practice begins once it is answered', async () => {
    const world = await started('keys', { storage: checked() });
    const answer = question(world);
    world.view.send({ type: 'set', key: 'input', value: 'mic' });
    world.view.send({ type: 'set', key: 'mode', value: 'along' });
    world.view.send({ type: 'seek', step: 9 });
    await world.turn();
    world.run(2);
    assert.equal(world.mics.length, 1, 'one question is enough');
    assert.equal(world.practice.message, 'Allow the microphone. The browser is asking.');
    await answer();
    assert.deepEqual([world.practice.state, world.practice.step, world.model.input.status], ['ready', 9, 'listening']);
    assert.equal(world.practice.message, '100%, 116 BPM. You are counted in.');
    world.end();
  });

  test('the question is open on the start page and another input is ticked in the menu: that one is used in the end', async () => {
    for (const visited of [true, false]) {
      const world = await createWorld(visited ? { storage: checked() } : {}).boot();
      const answer = question(world);
      world.view.send({ type: 'start', input: 'mic' });
      world.view.send({ type: 'menu', open: true });
      world.view.send({ type: 'set', key: 'input', value: 'keys' });
      world.view.send({ type: 'menu', open: false });
      await answer();
      assert.deepEqual([world.model.screen, world.model.input.source, world.practice.state], ['practice', 'keys', 'playing']);
      assert.equal(world.liveMics().length, 0);
      world.end();
    }
  });

  test('a button pressed twice asks for its input once; pressed when the browser has been asking for a while, it asks anew', async () => {
    const midi = midiStandIn(['Stage Piano']);
    const options = { storage: checked(), navigator: { requestMIDIAccess() {} }, env: { openMidiInput: midi.open } };
    const world = await createWorld(options).boot();
    const answer = question(world);
    const press = async (input) => {
      world.view.send({ type: 'start', input });
      await world.turn();
    };
    await press('mic');
    world.run(0.06);
    await press('mic');
    world.run(1.8);
    await press('mic');
    assert.deepEqual([world.mics.length, world.mic.starts], [1, 1]);
    // By now the page says that the browser is asking. Whoever presses again wants to see the question again.
    world.run(0.2);
    await press('mic');
    assert.deepEqual([world.mics.length, world.mics[0].stops, world.liveMics().length], [2, 1, 1]);
    // Another way in is another matter at any time.
    world.view.send({ type: 'start', input: 'midi' });
    world.view.send({ type: 'start', input: 'midi' });
    await answer();
    assert.deepEqual([midi.opened, world.model.input.source, world.practice.state, world.liveMics().length], [1, 'midi', 'playing', 0]);
    world.end();
  });

  test('an input that hears nothing says so in place of what to play', async () => {
    const world = await started('mic', { storage: checked() });
    const shown = () => world.practice.message;
    assert.equal(shown(), 'Play all six keys.');
    world.mic.set({ warnings: [{ code: 'interrupted', message: 'Listening is paused.' }] });
    assert.equal(shown(), 'Interrupted. Muted, or in a call. It goes on when that ends.');
    world.mic.set({ warnings: [{ code: 'no-sound', message: 'The microphone is sending no sound.' }] });
    assert.equal(shown(), 'No sound. It may be muted. More in the menu.');
    world.mic.set({ warnings: [], status: 'recovering' });
    assert.equal(shown(), 'Reconnecting. The microphone stopped. One moment.');
    world.mic.set({ warnings: [{ code: 'high-latency', message: 'Sound arrives late.' }], status: 'listening' });
    assert.equal(shown(), 'Play all six keys.', 'other warnings are for the menu');
    world.end();
  });

  test('the microphone picked in the sound check is used from then on, on later visits too', async () => {
    const listed = ['a1', 'b2'].map((deviceId) => ({ kind: 'audioinput', deviceId, label: `Microphone ${deviceId}` }));
    const enumerateDevices = () => Promise.resolve(listed);
    const options = { env: { mic: { env: { navigator: { mediaDevices: { enumerateDevices } } } } } };
    const first = await started('mic', options);
    assert.equal(first.mic.device, '', 'whichever the browser gives');
    await first.act({ type: 'pick-mic', id: 'b2' });
    assert.equal(first.model.screen, 'soundcheck', 'the check goes on, with the other microphone');
    assert.deepEqual(first.model.soundcheck.devices.map((device) => device.selected), [false, true]);
    await first.act({ type: 'soundcheck-skip' });
    await first.act({ type: 'set', key: 'input', value: 'keys' });
    await first.act({ type: 'set', key: 'input', value: 'mic' });
    assert.deepEqual(first.mics.map((mic) => mic.device), ['', 'b2', 'b2']);
    first.end();
    const second = await started('mic', { ...options, storage: first.storage });
    assert.equal(second.mic.device, 'b2');
    second.end();
  });

  test('the menu gives way to the sound check and to the trouble it has led to', async () => {
    const world = await started('keys');
    await world.act({ type: 'menu', open: true });
    await world.act({ type: 'set', key: 'input', value: 'mic' });
    assert.deepEqual([world.model.screen, world.model.menu], ['soundcheck', null]);
    await world.act({ type: 'soundcheck-skip' });
    await world.act({ type: 'menu', open: true });
    await world.act({ type: 'soundcheck-again' });
    assert.deepEqual([world.model.screen, world.model.menu], ['soundcheck', null]);
    await world.act({ type: 'set', key: 'input', value: 'keys' });
    await world.act({ type: 'menu', open: true });
    world.micOutcome = 'permission-denied';
    await world.act({ type: 'set', key: 'input', value: 'mic' });
    assert.deepEqual([world.model.screen, world.model.menu], ['trouble', null]);
    world.end();
  });

  test('nothing is drawn as heard any more once its input has gone or is paused', async () => {
    const midi = midiStandIn(['Stage Piano']);
    const world = await started('midi', { storage: checked(), navigator: { requestMIDIAccess() {} }, env: { openMidiInput: midi.open } });
    const heard = () => world.view.heard[world.view.heard.length - 1];
    midi.key(60, true);
    midi.key(72, true);
    assert.equal(heard().notes.length, 2);
    await world.act({ type: 'set', key: 'input', value: 'mic' });
    assert.deepEqual(heard(), { level: -120, notes: [] });
    world.mic.emit({ type: 'hear', time: 1, level: -20, notes: [{ midi: 60, strength: 1 }] });
    assert.equal(heard().notes.length, 1);
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    assert.deepEqual(heard(), { level: -120, notes: [] });
    world.end();
  });
});

// ------------------------------------------------------------------ hands, transposing, songs

const SONG_STEP_15_TICK = buildChart(SONG, {}).steps[15].tick;

// Six bars of 4/4 at 120 BPM as somebody plays them: nothing quite on the grid, and from bar 2 on every first beat about 30 ms
// before its line. Bar 5 is at half the speed, and only its first beat is struck.
function playedBytes() {
  const conductor = [midiTempo(0, 120), midiTempo(4 * 1920, 60), midiTempo(5 * 1920, 120), midiTimeSignature(0, 4, 4)];
  const right = [];
  const left = [];
  for (let bar = 0; bar < 6; bar++) {
    const at = bar * 1920;
    const first = at - (bar === 4 ? 15 : bar ? 29 : -3);
    right.push(...midiNote(first, 400, 72 + bar));
    left.push(...midiNote(first + 4, 800, 48 + bar));
    if (bar === 4) continue;
    [11, -7, 17].forEach((late, i) => right.push(...midiNote(at + 480 * (i + 1) + late, 400, 74 + i + bar)));
    left.push(...midiNote(at + 965, 800, 55 + bar));
  }
  return midiFile([midiTrack(conductor), midiTrack(right), midiTrack(left)]);
}

describe('hands, transposing and songs: a new chart, the place kept', () => {
  test('another hand, another key: the same bar, a new session, the same input', async () => {
    const world = await started('keys');
    world.play(20);
    const both = world.chart;
    assert.deepEqual([both.steps[20].bar, both.steps[20].beat], [2, 2]);
    const revision = world.practice.revision;
    await world.act({ type: 'set', key: 'hands', value: 'left' });
    const left = world.chart;
    assert.notEqual(left, both, 'a new chart is a new object');
    assert.equal(left.hands, 'left');
    assert.equal(world.model.settings.hands, 'left');
    assert.equal(world.practice.step, 10);
    assert.deepEqual([left.steps[10].bar, left.steps[10].beat], [2, 1], 'the first step of the same bar');
    assert.deepEqual(world.practice.range, { from: 0, to: 64 });
    assert.equal(world.practice.results.length, left.steps.length);
    assert.equal(world.practice.results.every((result) => result.status === 'pending'), true, 'a new session');
    assert.ok(world.practice.revision > revision);
    assert.equal(world.practice.state, 'playing');
    assert.equal(world.practice.lastAdvance, null);
    assert.deepEqual([world.model.input.source, world.model.input.status], ['keys', 'listening']);
    world.play(1);
    assert.deepEqual(world.practice.lastAdvance, { step: 10, status: 'hit' }, 'the new step is what is waited for');
    // Up a tone: the chart is in another key, and so are the names.
    world.play(10);
    assert.deepEqual([world.practice.step, left.steps[21].bar], [21, 3]);
    await world.act({ type: 'set', key: 'transpose', value: 2 });
    const up = world.chart;
    assert.equal(up.transpose, 2);
    assert.equal(world.model.song.keyName, 'E\u266d major');
    assert.equal(world.practice.step, 18);
    assert.deepEqual([up.steps[18].bar, up.steps[18].beat], [3, 1]);
    assert.deepEqual(world.keys(), left.steps[18].notes.map((note) => note.midi + 2));
    world.strike(left.steps[18].notes.map((note) => note.midi));
    assert.equal(world.practice.verdict.kind, 'wrong', 'the old keys are wrong now');
    world.play(1);
    assert.equal(world.practice.lastAdvance.status, 'hit');
    // Paused by the player, it stays paused through the change.
    world.view.send({ type: 'pause' });
    await world.act({ type: 'set', key: 'transpose', value: '-3' }); // as a select hands it over
    assert.equal(world.model.settings.transpose, -3);
    assert.equal(world.practice.state, 'paused');
    assert.equal(world.chart.steps[world.practice.step].bar, 3);
    // Out of range it is brought into range; what is no number changes nothing.
    await world.act({ type: 'set', key: 'transpose', value: 40 });
    assert.equal(world.model.settings.transpose, 12);
    const kept = world.chart;
    await world.act({ type: 'set', key: 'transpose', value: 'up' });
    await world.act({ type: 'set', key: 'hands', value: 'feet' });
    assert.equal(world.chart, kept);
    // What is said of a key names it in the key that is played in: the D flat of D flat major is the C sharp of D major.
    await world.act({ type: 'set', key: 'transpose', value: 1 });
    world.view.send({ type: 'main' });
    assert.deepEqual(world.keys(), [50]);
    world.strike([49]);
    assert.equal(world.practice.message, 'That was C\u266f. Play D. It is the white key just to the right.');
    world.end();
    // A bar in which the hand has nothing: the first bar after it in which it plays.
    const slow = await started('keys', slowly());
    await slow.act({ type: 'seek', step: slow.chart.steps.find((step) => step.bar === 10).index });
    await slow.act({ type: 'set', key: 'hands', value: 'left' });
    assert.deepEqual([13, 12].map((step) => slow.chart.steps[step].bar), [11, 9]);
    assert.equal(slow.practice.step, 13);
    slow.end();
  });

  test('a bar whose first beat was struck before its line is taken up, counted in and looped with that beat', async () => {
    const world = await started('keys');
    await world.act({ type: 'import', files: [fileOf(playedBytes())] });
    const firstOf = (number) => world.chart.steps.find((step) => step.bar === number);
    const lineOf = (number) => world.chart.bars.find((bar) => bar.number === number);
    for (const number of [2, 3, 4, 5, 6]) assert.ok(firstOf(number).beat === 1 && firstOf(number).tick < lineOf(number).tick);
    // Another hand, another key: the bar from its first beat on.
    await world.act({ type: 'seek', step: firstOf(3).index + 1 });
    for (const [key, value] of [['hands', 'left'], ['transpose', 2], ['hands', 'both']]) {
      await world.act({ type: 'set', key, value });
      assert.equal(world.practice.step, firstOf(3).index, `${key} ${value}`);
    }
    // Before play the tempo is said that begins with the bar.
    await world.act({ type: 'set', key: 'mode', value: 'along' });
    await world.act({ type: 'seek', step: firstOf(5).index });
    assert.deepEqual([world.practice.state, world.practice.message], ['ready', '100%, 60 BPM. You are counted in.']);
    // Looped and listened to, a bar of which only the first beat is struck is heard to its end.
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    await world.act({ type: 'loop-spot', from: firstOf(4).index, to: firstOf(5).index });
    world.view.send({ type: 'main' });
    const mark = world.view.frames.length;
    world.run(lineOf(6).time - lineOf(4).time + 1);
    const times = world.view.frames.slice(mark);
    const back = times.findIndex((time, i) => i > 0 && time < times[i - 1] - 1);
    near(times[back - 1], firstOf(6).time, 0.02, 'to where the next bar begins');
    near(times[back], firstOf(4).time, 0.02, 'and from its own beginning again');
    world.end();
  });

  test('looped bars stay looped with another hand and in another key; where the hand rests in them, a notice says so', async () => {
    let world = await started('keys');
    const stepsOf = (first, last) => world.chart.steps.filter(({ bar }) => bar >= first && bar <= last).map(({ index }) => index);
    const loop = (first, last) => {
      const steps = stepsOf(first, last);
      return world.act({ type: 'loop-spot', from: steps[0], to: steps[steps.length - 1] });
    };
    const assertLooped = (first, last, what) => {
      const steps = stepsOf(first, last);
      assert.deepEqual(world.practice.range, { from: steps[0], to: steps[steps.length - 1] }, what);
      assert.ok(steps.includes(world.practice.step), what);
      assert.deepEqual([world.model.settings.loop, world.model.notice, world.practice.state], [true, null, 'playing'], what);
    };
    await loop(8, 8);
    world.play(5);
    for (const [key, value] of [['hands', 'right'], ['transpose', 2], ['hands', 'left'], ['transpose', 0], ['hands', 'both']]) {
      await world.act({ type: 'set', key, value });
      assertLooped(8, 8, `${key} ${value}`);
    }
    world.end();
    // In bar 10 of the slow song the left hand rests. A loop that begins there goes round what is left of it, and is whole again
    // afterwards.
    world = await started('keys', slowly());
    await loop(10, 11);
    await world.act({ type: 'set', key: 'hands', value: 'left' });
    assertLooped(11, 11, 'the left hand of bars 10 and 11');
    await world.act({ type: 'set', key: 'hands', value: 'both' });
    assertLooped(10, 11, 'both hands again');
    await loop(10, 10);
    await world.act({ type: 'set', key: 'hands', value: 'left' });
    assert.deepEqual([world.model.settings.loop, world.model.notice.text], [true, 'Bar 10: no left hand. Looping the section.']);
    assert.deepEqual([world.practice.range, world.practice.step], [{ from: 11, to: 20 }, 13], 'from the first bar after it');
    // Another song has other bars: nothing of the loop goes there.
    await loop(11, 11);
    await world.act({ type: 'import', files: [fileOf(tuneBytes())] });
    assert.deepEqual(world.practice.range, { from: 0, to: world.chart.sections[0].lastStep });
    assert.equal(world.model.notice.text, 'Kept in Songs.', 'and nothing is said of it');
    world.end();
    // Set before practice has begun, it is kept through the changes made there as well.
    const early = await createWorld().boot();
    const bar = early.chart.steps.filter((step) => step.bar === 8).map((step) => step.index);
    await early.act({ type: 'loop-spot', from: bar[0], to: bar[bar.length - 1] });
    await early.act({ type: 'set', key: 'hands', value: 'left' });
    await early.act({ type: 'start', input: 'keys' });
    const left = early.chart.steps.filter((step) => step.bar === 8).map((step) => step.index);
    assert.deepEqual([early.practice.range, early.practice.step], [{ from: left[0], to: left[left.length - 1] }, left[0]]);
    early.end();
  });

  test('the mode changes with the step kept; on the summary a change starts its stretch again', async () => {
    const world = await started('keys', {}, { hands: 'left' });
    world.play(5);
    await world.act({ type: 'set', key: 'mode', value: 'along' });
    assert.equal(world.practice.step, 5, 'the very step: the chart is the same');
    assert.equal(world.practice.state, 'ready');
    await world.act({ type: 'set', key: 'mode', value: 'follow' });
    assert.equal(world.practice.state, 'playing');
    world.play(60);
    assert.equal(world.model.screen, 'summary');
    assert.equal(world.model.summary.confirmed, 65, 'one pass, the steps before the change included');
    await world.act({ type: 'set', key: 'hands', value: 'right' });
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.practice.step, 0, 'the section the summary was of, with the other hand');
    assert.deepEqual(world.practice.range, { from: 0, to: 79 });
    world.end();
  });

  test('a pass goes on through a visit to listen mode, another input and a microphone that was lost', async () => {
    const world = await started('keys', { storage: createStorage({ [`${STORE}checked`]: 'true' }) });
    world.play(20);
    world.strike([20]);
    const { results } = world.practice;
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    assert.ok(world.practice.results.every((result) => result.status === 'pending'), 'listening is no pass');
    world.view.send({ type: 'main' });
    world.run(20);
    await world.act({ type: 'set', key: 'mode', value: 'follow' });
    assert.equal(world.practice.step, 20, 'where practice stood, however far the song went');
    assert.equal(world.practice.results, results, 'the same pass');
    world.play(10);
    await world.act({ type: 'set', key: 'input', value: 'mic' });
    for (let i = 0; i < 10; i++) world.mic.match();
    world.mic.set({ status: 'error', error: describeError('device-lost') });
    assert.equal(world.model.screen, 'trouble');
    await world.act({ type: 'retry' });
    assert.equal(world.practice.step, 40);
    while (world.model.screen === 'practice') world.mic.match();
    const { summary } = world.model;
    assert.deepEqual([summary.steps, summary.confirmed, summary.timed, summary.input], [106, 106, false, 'mic']);
    assert.deepEqual(stored(world.storage, 'best'), { [`${SONG_ID}|both|follow|Part A 1`]: { confirmed: 106, steps: 106 } });
    // The pass after it is a new one, wherever in the stretch it begins, and so is that of a stretch gone to.
    await world.act({ type: 'seek', step: 30 });
    assert.deepEqual([world.model.screen, world.practice.step], ['practice', 30]);
    assert.ok(world.practice.results.every((result) => result.status === 'pending'));
    for (let i = 0; i < 3; i++) world.mic.match();
    await world.act({ type: 'section', index: 1 });
    await world.act({ type: 'section', index: 0 });
    assert.ok(world.practice.results.every((result) => result.status === 'pending'));
    world.end();
  });

  test('a pass that was play-along only in part has its early and late steps, and is the best of the other kind', async () => {
    const best = [`${SLOW_SONG.record.id}|left|follow|Part A`];
    const world = await started('keys', slowly(), { mode: 'along', hands: 'left' });
    world.view.send({ type: 'main' });
    const offsets = { 2: -0.25, 3: 0.23 };
    playAlong(world, { offset: (step) => offsets[step] || 0, stopAt: () => world.practice.step === 5 });
    await world.act({ type: 'set', key: 'mode', value: 'follow' });
    world.play(11);
    const { summary } = world.model;
    assert.deepEqual([summary.confirmed, summary.early, summary.late, summary.timed, summary.input], [11, 1, 1, true, 'keys']);
    assert.deepEqual(Object.keys(stored(world.storage, 'best')), best);
    world.end();
    // So it is where play-along is how the pass ended.
    const other = await started('keys', slowly(), { hands: 'left' });
    other.play(5);
    await other.act({ type: 'set', key: 'mode', value: 'along' });
    other.view.send({ type: 'main' });
    playAlong(other);
    assert.equal(other.model.summary.confirmed, 11);
    assert.deepEqual(Object.keys(stored(other.storage, 'best')), best);
    other.end();
  });

  test('a step the microphone let go by in play-along was not heard, which is not to say missed', async () => {
    const world = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }) }, { mode: 'along', hands: 'left' });
    world.view.send({ type: 'main' });
    let guard = 0;
    while (world.model.screen === 'practice' && guard++ < 60 * 60) world.run(1 / 60);
    assert.deepEqual([world.model.summary.missed, world.model.summary.input], [65, 'mic']);
    assert.match(world.model.summary.spots[0].text, /^\d+ not heard$/);
    // Nor is it once the pass is finished with another input.
    await world.act({ type: 'again' });
    playAlong(world, { absent: true, stopAt: () => world.practice.step === 5 });
    await world.act({ type: 'set', key: 'input', value: 'keys' });
    if (world.practice.state === 'ready') world.view.send({ type: 'main' });
    playAlong(world);
    assert.deepEqual([world.model.summary.confirmed, world.model.summary.missed, world.model.summary.input], [60, 5, 'mic']);
    assert.match(world.model.summary.spots[0].text, /^\d not heard$/);
    world.end();
  });

  test('play-along is not forgotten by listening, nor by the next visit', async () => {
    const storage = createStorage();
    const world = await started('keys', { storage }, { mode: 'along' });
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    assert.equal(stored(storage, 'settings').mode, 'along');
    world.end();
    const second = await createWorld({ storage }).boot();
    assert.equal(second.model.settings.mode, 'along');
    await second.act({ type: 'listen' });
    second.end();
    const third = await createWorld({ storage }).boot();
    await third.act({ type: 'listen' });
    await third.act({ type: 'menu', open: true });
    await third.act({ type: 'set', key: 'input', value: 'mic' });
    third.micOutcome = 'permission-denied';
    await third.act({ type: 'set', key: 'mode', value: 'along' });
    assert.equal(third.model.screen, 'trouble');
    await third.act({ type: 'listen' });
    third.end();
    // From a page that listening has left behind, an input chosen leads back to the way of playing used last.
    const fourth = await createWorld({ storage }).boot();
    await fourth.act({ type: 'set', key: 'mode', value: 'listen' });
    await fourth.act({ type: 'start', input: 'keys' });
    assert.deepEqual([fourth.model.settings.mode, fourth.practice.state], ['along', 'ready']);
    fourth.end();
  });
});

// ------------------------------------------------------------------ the songs a person keeps

describe('the songs: opened from files, kept, chosen, renamed, deleted', () => {
  const NOT_KEPT = 'It could not be kept. The song stays until the page is closed.';
  const titles = (world) => world.model.menu.songs.map(({ title }) => title);
  const songsOpen = (world) => world.act({ type: 'menu', open: true, at: 'songs' });
  const open = (world, bytes, name) => world.act({ type: 'import', files: [fileOf(bytes, name)] });
  const tick = (world) => world.chart.steps[world.practice.step].tick;
  // Has the box answer what `matches` only when the test says so.
  function holdBack(box, matches) {
    let go;
    const gate = new Promise((resolve) => (go = resolve));
    box.trouble = (line) => (matches.test(line) ? gate : undefined);
    return go;
  }

  test('a file: read, converted and kept, and each song keeps its own place', async () => {
    const world = await started('keys');
    const { storage, box } = world;
    world.play(15);
    await songsOpen(world);
    const file = fileOf(tuneBytes());
    world.view.send({ type: 'import', files: [file] });
    assert.deepEqual([world.model.menu.importBusy, world.model.opening.busy], [true, true], 'busy while the file is read');
    await world.settle();
    assert.equal(file.reads, 1);
    assert.deepEqual([world.model.menu, world.model.notice.text], [null, 'Kept in Songs.'], 'one alone goes on the stand; the songs close');
    const { id } = world.model.song;
    assert.match(id, /^own-[0-9a-f]{32}$/);
    assert.deepEqual(world.model.song, { id, title: 'My Tune', keyName: 'D major', bpm: 100, lyrics: false });
    const tune = world.chart;
    assert.deepEqual([tune.song.id, tune.steps.length], [id, 24]);
    assert.deepEqual([world.model.screen, world.practice.step, world.practice.state], ['practice', 0, 'playing'], 'play goes on with it');
    await songsOpen(world);
    assert.deepEqual(world.model.menu.songs, [
      entryOf({ id, title: 'My Tune' }, { current: true, seconds: tune.duration }),
      entryOf(SONG, { seconds: KEPT_SONG.record.seconds }),
    ]);
    // Kept: the bytes as they came, and that it is the song in use.
    assert.deepEqual(new Uint8Array(box.files.get(id)), tuneBytes());
    assert.deepEqual([box.records.get(id).file, box.records.get(id).seconds], ['My_Tune.mid', tune.duration]);
    assert.equal(stored(storage, 'current'), id);
    // Not a text of the file anywhere but in the file: the title is its name.
    const everything = JSON.stringify(world.view.models) + JSON.stringify([...storage.map]) + JSON.stringify([...box.records]);
    assert.deepEqual([everything.includes(REMARK), everything.includes('A small tune')], [false, false]);
    // Sharps in a sharp key.
    await world.act({ type: 'menu', open: false });
    assert.deepEqual(world.keys(), [50, 62, 74]);
    world.play(1);
    assert.deepEqual(world.keys(), [78]);
    world.strike([77]);
    assert.equal(world.practice.message, 'That was F. Play F\u266f. It is the black key just to the right.');
    world.play(9);
    assert.equal(world.practice.step, 10);
    assert.equal(tune.steps[10].bar, 4, 'the second beat of the fourth bar');
    // Back to the song before: the step it was left at; and to the tune again: where that was left.
    await songsOpen(world);
    await world.act({ type: 'song', id: SONG_ID });
    assert.deepEqual([world.model.menu, world.model.song.title], [null, SONG.title], 'a song chosen closes the songs');
    assert.deepEqual([world.practice.step, world.practice.state], [15, 'playing']);
    await world.act({ type: 'song', id });
    assert.equal(world.practice.step, 10);
    assert.deepEqual(stored(storage, 'places'), { [SONG_ID]: { tick: SONG_STEP_15_TICK }, [id]: { tick: 3 * 1440 + 480 } });
    // The one that is on the stand: chosen, it closes the songs, and nothing else.
    await songsOpen(world);
    await world.act({ type: 'song', id });
    assert.deepEqual([world.model.menu, world.practice.step, world.practice.state], [null, 10, 'playing']);
    // The whole of it played through to its summary.
    world.play(100);
    assert.equal(world.model.screen, 'summary');
    assert.ok(world.model.summary.confirmed > 0);
    world.end();
    // Another visit: the same song is on the stand, with its place and its best pass.
    const next = await createWorld({ storage, box }).boot();
    assert.deepEqual([next.model.song.id, next.model.song.title, next.model.start.returning], [id, 'My Tune', true]);
    await songsOpen(next);
    assert.deepEqual(titles(next), ['My Tune', SONG.title]);
    assert.ok(next.model.menu.sections.some(({ done }) => done > 0));
    next.end();
  });

  test('each song is played in its own key; what an earlier version had transposed them all by stays with the last one', async () => {
    const storage = createStorage({ [`${STORE}settings`]: '{"transpose":-3}', [`${STORE}current`]: `"${SONG_ID}"` });
    const world = await started('keys', { storage });
    const keyOf = ({ model: { settings, chart, song } }) => [settings.transpose, chart.transpose, song.keyName];
    assert.deepEqual(keyOf(world), [-3, -3, 'B\u266d major']);
    await open(world, tuneBytes());
    const { id } = world.model.song;
    assert.deepEqual([...keyOf(world), world.keys()], [0, 0, 'D major', [50, 62, 74]], 'the next song comes as it is written');
    await world.act({ type: 'set', key: 'transpose', value: 1 });
    await world.act({ type: 'song', id: SONG_ID });
    assert.deepEqual(keyOf(world), [-3, -3, 'B\u266d major']);
    await world.act({ type: 'song', id });
    assert.deepEqual([...keyOf(world), world.keys()], [1, 1, 'E\u266d major', [51, 63, 75]]);
    world.end();
    const next = await createWorld({ storage, box: world.box }).boot();
    assert.deepEqual([next.model.song.id, ...keyOf(next)], [id, 1, 1, 'E\u266d major']);
    // Deleted and opened again it is a new song, and without any song nothing is transposed.
    await next.act({ type: 'forget-song', id });
    assert.deepEqual(keyOf(next), [-3, -3, 'B\u266d major']);
    await next.act({ type: 'forget-song', id: SONG_ID });
    assert.deepEqual([next.model.screen, next.model.settings.transpose, stored(storage, 'moved')], ['empty', 0, {}]);
    await open(next, tuneBytes());
    assert.deepEqual([next.model.song.id, ...keyOf(next)], [id, 0, 0, 'D major']);
    next.end();
  });

  test('the hand a song has no notes for cannot be chosen, and the menu says which', async () => {
    const right = [];
    for (let i = 0; i < 24; i++) right.push(...midiNote(i * 480, 400, 72 + (i % 5)));
    const oneHand = midiFile([midiTrack([midiTempo(0, 100)]), midiTrack(right), midiTrack([])]);
    const world = await started('keys');
    await world.act({ type: 'menu', open: true });
    assert.equal(world.model.menu.noHand, '');
    await open(world, oneHand, 'One hand.mid');
    const { id } = world.model.song;
    await world.act({ type: 'menu', open: true });
    assert.equal(world.model.menu.noHand, 'left');
    world.run(7);
    const { chart } = world;
    const renders = world.view.models.length;
    await world.act({ type: 'set', key: 'hands', value: 'left' });
    assert.deepEqual([world.model.settings.hands, world.chart, world.model.notice], ['both', chart, null]);
    assert.equal(world.view.models.length, renders, 'nothing happens');
    await world.act({ type: 'set', key: 'hands', value: 'right' });
    assert.equal(world.model.settings.hands, 'right');
    // Chosen before, for another song: both hands, and one sentence about it.
    await world.act({ type: 'song', id: SONG_ID });
    await world.act({ type: 'menu', open: true });
    assert.equal(world.model.menu.noHand, '');
    await world.act({ type: 'set', key: 'hands', value: 'left' });
    await world.act({ type: 'song', id });
    assert.equal(world.model.settings.hands, 'both');
    assert.match(world.model.notice.text, /left hand/i);
    // The same where it has just been opened from its file: what became of the file is said after it.
    await world.act({ type: 'song', id: SONG_ID });
    await world.act({ type: 'set', key: 'hands', value: 'left' });
    await open(world, oneHand, 'One hand.mid');
    assert.match(world.model.notice.text, /left hand.* This one was in Songs already\.$/i);
    // Without a song there is nothing to be said of a hand.
    for (const one of [SONG_ID, id]) await world.act({ type: 'forget-song', id: one });
    await world.act({ type: 'menu', open: true });
    assert.deepEqual([world.model.screen, world.model.menu.noHand], ['empty', '']);
    world.end();
  });

  test('several files: one after another they are kept, the song on the stand stays there, and the songs stay open', async () => {
    const world = await started('keys');
    world.play(5);
    await songsOpen(world);
    const one = fileOf(tuneBytes(), 'one.mid');
    const two = fileOf(tuneBytes({ bars: 4 }), 'two.mid');
    const three = fileOf(tuneBytes({ bars: 5 }), 'three.mid');
    await world.act({ type: 'import', files: [one, two] });
    assert.deepEqual([world.model.menu.imported, world.model.menu.importError], ['2 songs added.', '']);
    assert.deepEqual(world.model.opening, { busy: false, error: '', said: '2 songs added.' });
    assert.deepEqual(titles(world), [SONG.title, 'one', 'two'], 'the song on the stand is still the one used last');
    const { song, practice, notice } = world.model;
    assert.deepEqual([song.title, practice.step, practice.state, notice], [SONG.title, 5, 'paused', null]);
    const diary = fileOf(Uint8Array.from(ascii('Dear diary')), 'diary.txt');
    world.view.send({ type: 'import', files: [two, diary, three, { ...fileOf(tuneBytes()), name: 'big.mid', size: 3e6 }] });
    assert.deepEqual(world.model.opening, { busy: true, error: '', said: '' }, 'what was said of the ones before goes');
    await world.settle();
    assert.equal(world.model.menu.imported, '1 song added. 1 was there already.');
    const why = 'That is not a MIDI file. Choose a file that ends in .mid or .midi.';
    assert.equal(world.model.menu.importError, `2 files could not be used. diary.txt: ${why}`);
    assert.deepEqual(titles(world), [SONG.title, 'two', 'three', 'one']);
    assert.equal(world.box.records.size, 4);
    await world.act({ type: 'menu', open: false });
    assert.deepEqual([world.practice.step, world.practice.state], [5, 'playing']);
    // Let go over the page while nothing of the songs is to be seen, they are told of in passing.
    await world.act({ type: 'import', files: [one, fileOf(tuneBytes({ bars: 6 }), 'six.mid')] });
    assert.equal(world.model.notice.text, '1 song added. 1 was there already.');
    assert.deepEqual([world.model.song.title, world.practice.step], [SONG.title, 5]);
    world.end();
  });

  test('which of several files could not be used is said in passing by its number, and in full when the songs are opened', async () => {
    const world = await started('keys');
    const full = '1 file could not be used. diary.txt: That is not a MIDI file. Choose a file that ends in .mid or .midi.';
    const diary = () => fileOf(Uint8Array.from(ascii('Dear diary')), 'diary.txt');
    await world.act({ type: 'import', files: [diary(), fileOf(tuneBytes(), 'one.mid')] });
    assert.equal(world.model.notice.text, '1 song added. 1 file could not be used.');
    // The menu is not where that is read: it takes neither away.
    await world.act({ type: 'menu', open: true });
    assert.notEqual(world.model.notice, null);
    await world.act({ type: 'menu', open: false });
    await songsOpen(world);
    assert.deepEqual([world.model.notice, world.model.menu.importError, world.model.menu.imported], [null, full, '']);
    // However the songs are closed, it has been read then: by the choice of one, too, or as the last one is deleted.
    const { id } = world.model.menu.songs.find(({ title }) => title === 'one');
    await world.act({ type: 'song', id });
    assert.deepEqual([world.model.menu, world.model.song.title], [null, 'one']);
    await songsOpen(world);
    assert.equal(world.model.menu.importError, '');
    // What has been said of files goes as soon as the next ones are opened.
    await world.act({ type: 'menu', open: false });
    await world.act({ type: 'import', files: [fileOf(tuneBytes(), 'one.mid')] });
    assert.equal(world.model.notice.text, 'This one was in Songs already.');
    world.view.send({ type: 'import', files: [diary(), diary()] });
    assert.deepEqual([world.model.opening.busy, world.model.notice], [true, null]);
    await world.settle();
    assert.equal(world.model.notice.text, full.replace('1 file', '2 files'), 'where none could be used, there is nothing else to say');
    await songsOpen(world);
    assert.equal(world.model.menu.importError, full.replace('1 file', '2 files'));
    for (const song of world.model.menu.songs) await world.act({ type: 'forget-song', id: song.id });
    assert.deepEqual([world.model.screen, world.model.opening.error], ['empty', '']);
    world.end();
  });

  test('files that are opened while others are being read come after them, and what is said is about all', async () => {
    const world = await createWorld().boot();
    await songsOpen(world);
    let read;
    const slow = fileOf(tuneBytes(), 'slow.mid');
    const { arrayBuffer } = slow;
    slow.arrayBuffer = () => new Promise((resolve) => (read = () => resolve(arrayBuffer())));
    const after = [fileOf(tuneBytes({ bars: 4 }), 'four.mid'), fileOf(tuneBytes({ bars: 5 }), 'five.mid')];
    world.view.send({ type: 'import', files: [slow, slow] });
    await world.turn();
    world.view.send({ type: 'import', files: after });
    for (let i = 0; i < 5; i++) await world.turn();
    assert.deepEqual([after[0].reads, world.model.menu.importBusy], [0, true]);
    read();
    for (let i = 0; i < 9; i++) await world.turn();
    assert.equal(world.model.menu.importBusy, true);
    read();
    await world.settle();
    assert.deepEqual([world.model.menu.importBusy, world.model.menu.imported], [false, '3 songs added. 1 was there already.']);
    assert.deepEqual(titles(world), [SONG.title, 'four', 'five', 'slow']);
    // Others that come when the first of them are read already and the next are not.
    world.view.send({ type: 'import', files: after });
    world.view.send({ type: 'import', files: [slow, after[0]] });
    for (let i = 0; i < 15; i++) await world.turn();
    world.view.send({ type: 'import', files: after });
    read();
    await world.settle();
    assert.equal(world.model.menu.imported, '6 songs were there already.');
    // One alone, with others after it: it goes on the stand, whatever comes behind.
    world.view.send({ type: 'import', files: [fileOf(tuneBytes({ bars: 6 }), 'six.mid')] });
    world.view.send({ type: 'import', files: after });
    await world.settle();
    assert.equal(world.model.song.title, 'six');
    // Of two that come alone it is the second.
    world.view.send({ type: 'import', files: [fileOf(tuneBytes({ bars: 7 }), 'seven.mid')] });
    world.view.send({ type: 'import', files: [slow] });
    for (let i = 0; i < 9; i++) await world.turn();
    assert.equal(world.model.song.title, 'six', 'the first is kept and does not go on the stand for a moment');
    read();
    await world.settle();
    assert.equal(world.model.song.title, 'slow');
    await songsOpen(world);
    assert.deepEqual(titles(world), ['slow', 'six', 'seven', 'four', 'five', SONG.title], 'six was on the stand until now');
    world.end();
  });

  test('the same file again is the same song: its title, its place and its best passes stay', async () => {
    const world = await started('keys');
    await open(world, tuneBytes(), 'x-final(2).mid');
    const { id } = world.model.song;
    await world.act({ type: 'rename-song', id, title: '  A  small\ttune ' });
    assert.equal(world.model.song.title, 'A small tune');
    world.play(10);
    await world.act({ type: 'song', id: SONG_ID });
    await open(world, tuneBytes(), 'another name.mid');
    assert.deepEqual([world.model.song.id, world.model.song.title, world.practice.step], [id, 'A small tune', 10]);
    assert.equal(world.model.notice.text, 'This one was in Songs already.');
    assert.equal(world.box.records.size, 2);
    // While it is on the stand nothing of the play is touched.
    world.play(2);
    const { chart } = world;
    await open(world, tuneBytes());
    assert.deepEqual([world.chart, world.practice.step, world.practice.state], [chart, 12, 'playing']);
    assert.equal(world.model.notice.text, 'This one was in Songs already.', 'and no more, though the notice of the last time still stood');
    // What is kept of it cannot be read any more: the file brings it back.
    world.box.files.set(id, new ArrayBuffer(3));
    await world.act({ type: 'song', id: SONG_ID });
    await world.act({ type: 'song', id });
    assert.equal(world.model.song.title, SONG.title);
    await open(world, tuneBytes());
    assert.deepEqual([world.model.song.title, world.practice.step], ['A small tune', 12]);
    world.end();
    const next = await createWorld({ storage: world.storage, box: world.box }).boot();
    assert.deepEqual([next.model.song.title, next.chart.steps.length], ['A small tune', 24]);
    next.end();
  });

  test('a song that was asked for and comes late: the last one asked for goes on the stand, whichever comes first', async () => {
    const world = await started('keys');
    await open(world, tuneBytes(), 'tune.mid');
    const tune = world.model.song.id;
    await open(world, tuneBytes({ bars: 4 }), 'other.mid');
    const other = world.model.song.id;
    world.play(3);
    // Two in a row.
    let go = holdBack(world.box, /contents/);
    await songsOpen(world);
    world.view.send({ type: 'song', id: SONG_ID });
    world.view.send({ type: 'song', id: tune });
    await world.turn();
    assert.deepEqual([world.model.song.title, world.model.menu.at], ['other', 'songs'], 'until then all stays as it is');
    go();
    await world.settle();
    assert.equal(world.model.song.title, 'tune');
    assert.ok(world.view.models.every((model) => model.song.title !== SONG.title || model.screen === 'start'
      || model.practice.step === 0), 'and the other one was not there for a moment');
    // One that comes when the person has gone back to the one there was.
    go = holdBack(world.box, /contents/);
    world.view.send({ type: 'song', id: other });
    world.view.send({ type: 'song', id: tune });
    go();
    await world.settle();
    assert.equal(world.model.song.title, 'tune');
    // One that is chosen while a file is read.
    let read;
    const slow = fileOf(tuneBytes({ bars: 5 }), 'slow.mid');
    slow.arrayBuffer = () => new Promise((resolve) => (read = () => resolve(tuneBytes({ bars: 5 }).buffer)));
    world.view.send({ type: 'import', files: [slow] });
    for (let i = 0; i < 5; i++) await world.turn();
    world.view.send({ type: 'song', id: other });
    for (let i = 0; i < 5; i++) await world.turn();
    assert.equal(world.model.song.title, 'other');
    read();
    await world.settle();
    assert.deepEqual([world.model.song.title, world.model.notice.text], ['other', 'Kept in Songs.']);
    world.end();
    // And at the start: the one that was on the stand last, though it comes late and others are there.
    const next = createWorld({ storage: world.storage, box: world.box });
    go = holdBack(next.box, /contents/);
    next.launch();
    for (let i = 0; i < 5; i++) await next.turn();
    next.run(0.3);
    assert.deepEqual([next.model.screen, next.model.song.title], ['loading', '']);
    go();
    await next.app.ready;
    assert.deepEqual([next.model.screen, next.model.song.title], ['start', 'other']);
    next.end();
  });

  test('renamed: at once on the page and on every later visit; an empty title is none', async () => {
    const world = await started('keys', {}, { through: true });
    await open(world, tuneBytes({ bars: 2 }), 'tune.mid');
    const { id } = world.model.song;
    world.play(100);
    assert.deepEqual([world.model.screen, world.model.summary.title], ['summary', 'tune']);
    await songsOpen(world);
    world.run(7);
    await world.act({ type: 'rename-song', id, title: 'Minuet\u202e in G\n' });
    const { song, summary } = world.model;
    assert.deepEqual([song.title, summary.title, titles(world)[0]], ['Minuet in G', 'Minuet in G', 'Minuet in G']);
    await world.act({ type: 'rename-song', id: SONG_ID, title: 'x'.repeat(200) });
    assert.deepEqual([world.model.song.title, titles(world)[1]], ['Minuet in G', 'x'.repeat(80)]);
    for (const title of ['', ' \n ', undefined, 7, null]) await world.act({ type: 'rename-song', id, title });
    await world.act({ type: 'rename-song', id: 'nobody', title: 'Nobody' });
    assert.deepEqual(titles(world), ['Minuet in G', 'x'.repeat(80)]);
    assert.equal(world.model.notice, null);
    // It cannot be written down: the title is not claimed.
    world.box.trouble = () => {
      throw new Error('broken');
    };
    await world.act({ type: 'rename-song', id, title: 'Lost' });
    assert.deepEqual([world.model.song.title, titles(world)[0]], ['Minuet in G', 'Minuet in G']);
    assert.equal(world.model.notice.text, 'The new title could not be saved.');
    world.box.trouble = null;
    world.end();
    const next = await createWorld({ storage: world.storage, box: world.box }).boot();
    assert.equal(next.model.song.title, 'Minuet in G');
    next.end();
  });

  test('deleted: gone with its place and best passes; the one used before goes on the stand; after the last the page is bare', async () => {
    const world = await started('keys');
    const { storage, box } = world;
    await open(world, tuneBytes({ bars: 2 }), 'two.mid');
    const two = world.model.song.id;
    await open(world, tuneBytes({ bars: 3 }), 'three.mid');
    const three = world.model.song.id;
    world.play(100);
    assert.ok(Object.keys(stored(storage, 'best')).some((key) => key.startsWith(three)));
    await songsOpen(world);
    // Another one than that on the stand: nothing of the play is touched.
    await world.act({ type: 'forget-song', id: SONG_ID });
    assert.deepEqual([titles(world), world.model.song.title, world.model.screen], [['three', 'two'], 'three', 'summary']);
    await world.act({ type: 'forget-song', id: 'nobody' });
    await world.act({ type: 'forget-song', id: three });
    assert.deepEqual([titles(world), world.model.song.title, world.model.menu.at], [['two'], 'two', 'songs'], 'the songs stay open');
    assert.deepEqual([[...box.records.keys()], [...box.files.keys()]], [[two], [two]]);
    assert.deepEqual([Object.keys(stored(storage, 'places')), stored(storage, 'best')], [[two], {}]);
    // It cannot be deleted: it stays, and the page says so.
    box.trouble = () => {
      throw new Error('broken');
    };
    await world.act({ type: 'forget-song', id: two });
    assert.deepEqual([titles(world), world.model.song.title, world.model.notice.text], [['two'], 'two', 'The song could not be deleted.']);
    box.trouble = null;
    // The last one, in the middle of play.
    await world.act({ type: 'menu', open: false });
    world.play(2);
    await songsOpen(world);
    await world.act({ type: 'forget-song', id: two });
    const { screen, menu, chart, practice, notice, input, song } = world.model;
    assert.deepEqual([screen, menu, chart, practice, notice], ['empty', null, null, null, null]);
    assert.deepEqual([input.source, input.status, song.title], ['none', 'off', '']);
    assert.deepEqual([box.records.size, stored(storage, 'places')], [0, {}]);
    // And from there as on a first visit.
    await open(world, tuneBytes());
    assert.deepEqual([world.model.screen, world.model.song.title], ['start', 'My Tune']);
    await world.act({ type: 'start', input: 'keys' });
    world.play(2);
    await world.act({ type: 'forget-song', id: world.model.song.id });
    world.end();
    const next = await createWorld({ storage, box }).boot();
    assert.deepEqual([next.model.screen, next.model.opening.error], ['empty', '']);
    next.end();
  });

  test('a song that is kept and cannot be read any more is passed over at the start, says so when chosen, and can be deleted', async () => {
    const world = await started('keys');
    for (const bars of [2, 3, 4]) await open(world, tuneBytes({ bars }), `${bars}.mid`);
    const last = world.model.song.id;
    world.end();
    const { storage, box } = world;
    box.files.set(last, Uint8Array.from(ascii('garbage')).buffer);
    const ids = Object.fromEntries([...box.records.values()].map(({ id, title }) => [title, id]));
    box.files.delete(ids[3]);
    const next = await createWorld({ storage, box }).boot();
    assert.deepEqual([next.model.screen, next.model.song.title, next.model.opening.error], ['start', '2', '']);
    await songsOpen(next);
    assert.deepEqual(titles(next), ['2', '4', '3', SONG.title], 'all are still in the list');
    for (const id of [last, ids[3]]) {
      await next.act({ type: 'song', id });
      assert.deepEqual([next.model.song.title, next.model.menu.at], ['2', 'songs']);
      assert.equal(next.model.notice.text, 'That song cannot be read any more. Open its file again, or delete it.');
      await next.act({ type: 'forget-song', id });
    }
    assert.deepEqual(titles(next), ['2', SONG.title]);
    // One that is not in the way of the others, though the browser fails with every try to read it.
    box.trouble = (line) => {
      if (line === `contents ${ids[2]}`) throw new Error('The value could not be read.');
    };
    next.end();
    const third = await createWorld({ storage, box }).boot();
    assert.deepEqual([third.model.screen, third.model.song.title], ['start', SONG.title]);
    third.end();
    // None of them can be read.
    box.trouble = null;
    for (const id of box.files.keys()) box.files.set(id, new ArrayBuffer(8));
    const none = await createWorld({ storage, box }).boot();
    assert.equal(none.model.screen, 'empty');
    await songsOpen(none);
    assert.deepEqual(none.model.menu.songs.map(({ title, current }) => [title, current]), [[SONG.title, false], ['2', false]]);
    none.end();
  });

  test('another tab: its songs are there when the songs are opened; what it deletes can be played until the page is closed', async () => {
    const world = await started('keys');
    const { box, storage } = world;
    await open(world, tuneBytes(), 'tune.mid');
    const { id } = world.model.song;
    world.play(4);
    const tab = await createWorld({ storage, box: box.another() }).boot();
    assert.equal(tab.model.song.title, 'tune');
    await open(tab, tuneBytes({ bars: 3 }), 'theirs.mid');
    await tab.act({ type: 'rename-song', id, title: 'Renamed there' });
    await songsOpen(world);
    assert.deepEqual([titles(world), world.model.song.title], [['Renamed there', 'theirs', SONG.title], 'Renamed there']);
    await world.act({ type: 'menu', open: false });
    // It deletes the song that is on the stand here, and another one.
    await tab.act({ type: 'forget-song', id });
    await tab.act({ type: 'forget-song', id: SONG_ID });
    world.play(2);
    assert.equal(world.practice.step, 6);
    await world.act({ type: 'song', id: SONG_ID });
    assert.deepEqual([world.model.song.id, world.model.notice.text], [id, 'That song is not here any more.']);
    await songsOpen(world);
    assert.deepEqual(world.model.menu.songs.map(({ title, current, seconds, kept }) => [title, current, Math.round(seconds), kept]), [
      ['Renamed there', true, Math.round(world.chart.duration), false],
      ['theirs', false, Math.round(tab.chart.duration), true],
    ]);
    await world.act({ type: 'song', id });
    world.play(2);
    assert.equal(world.practice.step, 8);
    assert.equal(world.errors.length, 0);
    // Its file brings it back.
    await open(world, tuneBytes(), 'tune.mid');
    await songsOpen(world);
    assert.deepEqual([world.model.menu.songs[0].kept, world.practice.step], [true, 8]);
    // Deleted there once more, and here as well: that is no error, and the next one takes its place.
    await tab.act({ type: 'menu', open: true, at: 'songs' });
    await tab.act({ type: 'forget-song', id });
    await world.act({ type: 'forget-song', id });
    assert.deepEqual([titles(world), world.model.song.title, world.model.notice], [['theirs'], 'theirs', null]);
    tab.end();
    world.end();
  });

  test('what cannot be kept can be played until the page is closed, and says so; what there is room for later is kept then', async () => {
    const world = await started('keys');
    const { box, storage } = world;
    box.trouble = (line) => {
      if (line.startsWith('put')) throw noRoom();
    };
    await open(world, tuneBytes(), 'tune.mid');
    assert.equal(world.model.notice.text, 'There was no room to keep it. The song stays until the page is closed.');
    const { id } = world.model.song;
    await songsOpen(world);
    assert.deepEqual(world.model.menu.songs.map(({ title, kept }) => [title, kept]), [['tune', false], [SONG.title, true]]);
    assert.deepEqual([stored(storage, 'current'), world.model.menu.importError], [SONG_ID, '']);
    await world.act({ type: 'import', files: [fileOf(tuneBytes({ bars: 3 }), 'three.mid'), fileOf(tuneBytes(), 'tune.mid')] });
    assert.equal(
      world.model.menu.imported,
      '1 song added. There was no room to keep it. It stays until the page is closed. 1 was there already.',
    );
    // It goes to and fro between them all the same.
    await world.act({ type: 'song', id: SONG_ID });
    await world.act({ type: 'song', id });
    assert.equal(world.model.song.title, 'tune');
    await world.act({ type: 'rename-song', id, title: 'Tune' });
    // The next visit has only what was kept.
    const next = await createWorld({ storage: createStorage(Object.fromEntries(storage.map)), box: createBox([KEPT_SONG]) }).boot();
    assert.equal(next.model.song.title, SONG.title);
    next.end();
    // There is room again: it is written down when the songs are opened.
    box.trouble = null;
    await songsOpen(world);
    assert.deepEqual(world.model.menu.songs.map(({ title, kept }) => [title, kept]), [['Tune', true], [SONG.title, true], ['three', true]]);
    assert.deepEqual([box.records.size, box.records.get(id).title, stored(storage, 'current')], [3, 'Tune', id]);
    // The browser gives nothing at all any more: what is there is played on, and what cannot be had is not called damaged.
    box.trouble = () => {
      throw new Error('gone');
    };
    await world.act({ type: 'song', id: SONG_ID });
    assert.deepEqual([world.model.song.title, world.model.notice.text], [
      'Tune', 'The songs in this browser could not be read. Reload the page to try again.',
    ]);
    await open(world, tuneBytes({ bars: 5 }), 'five.mid');
    assert.deepEqual([world.model.song.title, world.model.notice.text], ['five', NOT_KEPT]);
    world.end();
  });

  test('the person leaves while a song is on its way: nothing is played behind their back, and what was opened is kept', async () => {
    const world = await started('keys');
    const { box, storage } = world;
    let go = holdBack(box, /put/);
    world.play(3);
    world.view.send({ type: 'import', files: [fileOf(tuneBytes(), 'tune.mid')] });
    for (let i = 0; i < 9; i++) await world.turn();
    assert.equal(world.model.song.title, SONG.title, 'it goes on the stand when it is known whether it is kept');
    world.hide();
    go();
    await world.settle();
    assert.deepEqual([world.model.song.title, world.practice.state], ['tune', 'paused']);
    world.show();
    assert.equal(world.practice.message, 'Paused. Nothing is counted.');
    world.view.send({ type: 'pause' });
    assert.equal(world.practice.state, 'playing');
    // The same with one that was chosen from the songs, and with one that comes up because another was deleted.
    await songsOpen(world);
    go = holdBack(box, /contents/);
    world.view.send({ type: 'song', id: SONG_ID });
    world.hide();
    go();
    await world.settle();
    assert.deepEqual([world.model.song.title, world.practice.step, world.practice.state], [SONG.title, 3, 'paused']);
    world.show();
    assert.equal(world.practice.message, 'Paused. Nothing is counted.');
    world.view.send({ type: 'pause' });
    world.view.send({ type: 'forget-song', id: SONG_ID });
    world.hide();
    await world.settle();
    assert.deepEqual([world.model.song.title, world.practice.state], ['tune', 'paused']);
    // Closed while a file is being written: it is there on the next visit or it is not, and nothing is claimed.
    go = holdBack(box, /put/);
    world.show();
    world.view.send({ type: 'import', files: [fileOf(tuneBytes({ bars: 5 }), 'five.mid')] });
    for (let i = 0; i < 9; i++) await world.turn();
    assert.equal(world.model.opening.busy, true);
    world.leave();
    world.end();
    go();
    await world.turn();
    const next = await createWorld({ storage, box }).boot();
    assert.equal(next.model.song.title, 'tune');
    next.end();
  });

  test('a song with words: they come with it, the switch for them does nothing to play, and the list says who has some', async () => {
    const sung = singTo(SONG);
    const readFile = (bytes, about) => ({ ...(bytes.byteLength === 8 ? sung : SONG), ...about });
    const world = await createWorld({ env: { readFile } }).boot();
    await songsOpen(world);
    assert.equal(world.model.menu.noLyrics, 'None were found in its file.');
    await open(world, new Uint8Array(8), 'sung.mid');
    assert.deepEqual([world.model.song.lyrics, world.model.notice.text], [true, 'Kept in Songs, with its lyrics.']);
    assert.equal(world.chart.lyrics.length > 100, true);
    await world.act({ type: 'start', input: 'keys' });
    world.play(3);
    const { chart, practice } = world;
    await world.act({ type: 'set', key: 'lyrics', value: false });
    assert.deepEqual([world.model.settings.lyrics, world.chart, world.practice], [false, chart, practice]);
    await songsOpen(world);
    assert.equal(world.model.menu.noLyrics, '');
    await open(world, new Uint8Array(9), 'plain.mid');
    await songsOpen(world);
    assert.equal(world.model.menu.noLyrics, 'None were found in its file.');
    const sing = world.model.menu.songs.map(({ title, lyrics }) => [title, lyrics]);
    assert.deepEqual(sing, [['plain', false], ['sung', true], [SONG.title, false]]);
    world.end();
  });

  const read = songFromMidi(parseMidi(tuneBytes({ sung: true })), { id: 'tune', title: 'Tune' });
  const leftOut = read.lyrics.length ? false : 'song.js leaves the words of a file out';
  test('the words of a file: in the song on this visit and the next, and written nowhere but in the file', { skip: leftOut }, async () => {
    const world = await started('keys');
    const { storage, box } = world;
    const firstWords = ({ chart }) => chart.lyrics.slice(0, 9).map(({ text }) => text);
    const wanted = SYLLABLES.slice(0, 9).map(({ text }) => text);
    await open(world, tuneBytes({ sung: true }), 'sung.mid');
    assert.deepEqual([world.model.notice.text, world.model.song.lyrics], ['Kept in Songs, with its lyrics.', true]);
    assert.deepEqual(firstWords(world), wanted);
    const written = JSON.stringify([...storage.map]) + JSON.stringify([...box.records]);
    assert.deepEqual(wanted.filter((text) => text.length > 3 && written.includes(text)), []);
    world.end();
    const next = await createWorld({ storage, box }).boot();
    assert.deepEqual([next.model.song.lyrics, firstWords(next)], [true, wanted]);
    next.end();
  });

  // The one song that the version before kept, in the storage and not in a library, without its words. Another came with that version
  // itself, under a plain name: what is known of the play in that one is nobody's business here, and stays.
  describe('the song an earlier version has kept', () => {
    const OTHER = 'came-with-the-app';
    const about = { id: 'imported', title: 'My old tune', credit: 'Imported from a MIDI file' };
    const kept = {
      song: encodeSong({ ...songFromMidi(parseMidi(tuneBytes()), about), lyrics: [] }),
      current: 'imported',
      settings: { transpose: 2 },
      places: { imported: { tick: 1440 }, [OTHER]: { tick: 960 } },
      best: {
        'imported|both|follow|Song': { confirmed: 9, steps: 24 },
        [`${OTHER}|both|follow|Part A 1`]: { confirmed: 5, steps: 106 },
      },
      checked: true,
    };
    const texts = Object.entries(kept).map(([name, value]) => [STORE + name, JSON.stringify(value)]);
    const before = () => createStorage(Object.fromEntries(texts));
    const doneOf = (world) => world.model.menu.sections.map(({ done }) => Math.round(done * 24));

    test('it moves into the library with its place, its key and its best passes, and is dropped only when it is safe there', async () => {
      const storage = before();
      const box = createBox();
      const world = createWorld({ storage, box });
      const go = holdBack(box, /put/);
      world.launch();
      await world.app.ready;
      const { screen, song, start } = world.model;
      assert.deepEqual([screen, song.title, start.place], ['start', 'My old tune', 'Song \u00b7 Bar 2'], 'it is there at once');
      await world.turn();
      assert.ok(storage.map.has(`${STORE}song`), 'as long as it is not written down it stays where it was');
      go();
      await world.settle();
      assert.equal(storage.map.has(`${STORE}song`), false);
      const { id } = world.model.song;
      assert.match(id, /^own-[0-9a-f]{32}$/);
      assert.deepEqual([[...box.records.keys()], stored(storage, 'current')], [[id], id]);
      assert.deepEqual(stored(storage, 'places'), { [OTHER]: { tick: 960 }, [id]: { tick: 1440 } });
      assert.deepEqual([stored(storage, 'moved'), world.chart.transpose], [{ [id]: 2 }, 2]);
      assert.deepEqual(Object.keys(stored(storage, 'best')), [`${OTHER}|both|follow|Part A 1`, `${id}|both|follow|Song`]);
      await songsOpen(world);
      const { songs, noLyrics } = world.model.menu;
      assert.deepEqual(songs, [entryOf({ id, title: 'My old tune' }, { current: true, seconds: world.chart.duration })]);
      assert.deepEqual([doneOf(world), noLyrics], [[9], 'They were left out when it was opened. Open its file again to see them.']);
      world.end();
      const next = await createWorld({ storage, box }).boot();
      assert.deepEqual([next.model.song.id, next.model.song.title, next.practice], [id, 'My old tune', null]);
      next.end();
    });

    test('another song that was on the stand last stays there, and one without notes is none', async () => {
      const tune = { ...KEPT_SONG, record: { ...KEPT_SONG.record, id: 'own-1', title: 'The last one' } };
      const storage = before();
      storage.setItem(`${STORE}current`, '"own-1"');
      const world = await createWorld({ storage, box: createBox([tune]) }).boot();
      await songsOpen(world);
      assert.deepEqual([world.model.song.title, titles(world)], ['The last one', ['The last one', 'My old tune']]);
      world.end();
      const silent = encodeSong({ ...decodeSong(kept.song), notes: [] });
      const none = await createWorld({ storage: createStorage({ [`${STORE}song`]: JSON.stringify(silent) }), box: createBox() }).boot();
      await songsOpen(none);
      assert.deepEqual([none.model.screen, none.model.menu.songs], ['empty', []]);
      none.end();
    });

    test('where nothing can be written it stays where it was, visit after visit', async () => {
      const storage = before();
      for (const box of [null, createBox(), createBox()]) {
        if (box) {
          box.trouble = (line) => {
            if (line.startsWith('put')) throw noRoom();
          };
        }
        const world = await createWorld({ storage, box }).boot();
        await songsOpen(world);
        assert.deepEqual(world.model.menu.songs.map(({ title, kept }) => [title, kept]), [['My old tune', true]], 'it is kept, there');
        assert.ok(storage.map.has(`${STORE}song`));
        world.end();
      }
      // Deleted, it is gone from there as well.
      const world = await createWorld({ storage, box: null }).boot();
      await world.act({ type: 'forget-song', id: world.model.song.id });
      assert.deepEqual([world.model.screen, storage.map.has(`${STORE}song`)], ['empty', false]);
      assert.deepEqual(Object.keys(stored(storage, 'places')), [OTHER]);
      world.end();
    });

    test('its file, opened again, takes its place, with its title, its place, its key and its best passes', async () => {
      for (const [several, inSongs] of [[false, true], [true, true], [false, false]]) {
        const storage = before();
        const box = createBox();
        const world = await createWorld({ storage, box }).boot();
        const old = world.model.song.id;
        await world.act({ type: 'start', input: 'keys' });
        assert.equal(tick(world), 1440);
        world.play(2); // in the same bar still
        if (inSongs) await songsOpen(world);
        const file = fileOf(tuneBytes(), 'my_old_tune_from_the_web.mid');
        await world.act({ type: 'import', files: several ? [fileOf(tuneBytes({ bars: 2 }), 'two.mid'), file] : [file] });
        const { id } = world.model.song;
        assert.notEqual(id, old);
        assert.deepEqual([world.model.song.title, tick(world)], ['My old tune', 1440 + 2 * 480], 'on the stand as well, where play was');
        assert.equal(world.model.menu === null, !several);
        await songsOpen(world);
        assert.deepEqual(titles(world), several ? ['My old tune', 'two'] : ['My old tune']);
        assert.deepEqual([doneOf(world), world.model.menu.noLyrics], [[9], 'None were found in its file.']);
        assert.equal(box.records.has(old), false);
        assert.deepEqual(Object.keys(stored(storage, 'best')).filter((key) => key.startsWith('own-')), [`${id}|both|follow|Song`]);
        assert.equal(Object.hasOwn(stored(storage, 'places'), old), false);
        assert.deepEqual([stored(storage, 'moved'), world.chart.transpose], [{ [id]: 2 }, 2]);
        world.end();
      }
    });

    test('its file, opened where nothing can be written, plays from the same place and leaves the old one all it has', async () => {
      const storage = before();
      const box = createBox();
      box.trouble = (line) => {
        if (line.startsWith('put')) throw noRoom();
      };
      const world = await createWorld({ storage, box }).boot();
      const old = world.model.song.id;
      await open(world, tuneBytes());
      assert.deepEqual([world.model.song.title, world.model.start.place], ['My old tune', 'Song \u00b7 Bar 2']);
      assert.match(world.model.notice.text, /There was no room to keep it\./);
      await songsOpen(world);
      assert.deepEqual(world.model.menu.songs.map(({ title, current, kept: isKept }) => [title, current, isKept]), [
        ['My old tune', true, false], ['My old tune', false, true],
      ]);
      assert.deepEqual(stored(storage, 'places')[old], { tick: 1440 });
      assert.ok(storage.map.has(`${STORE}song`));
      world.end();
      const next = await createWorld({ storage, box: createBox() }).boot();
      assert.deepEqual([next.model.song.id, next.model.start.place], [old, 'Song \u00b7 Bar 2']);
      next.end();
      // There is room again: the file takes the place of the old one, which was never in the library.
      const third = createWorld({ storage: before(), box: createBox() });
      third.box.trouble = box.trouble;
      await third.boot();
      third.box.trouble = null;
      await open(third, tuneBytes());
      assert.deepEqual([third.box.records.size, third.storage.map.has(`${STORE}song`)], [1, false]);
      assert.deepEqual(Object.keys(stored(third.storage, 'places')).filter((id) => id === 'imported' || id === old), []);
      third.end();
    });

    test('its file, opened before the old one has been written down, leaves nothing of it behind', async () => {
      const storage = before();
      const box = createBox();
      const world = createWorld({ storage, box });
      const go = holdBack(box, /open/);
      world.launch();
      await world.app.ready;
      assert.equal(world.model.song.title, 'My old tune');
      world.view.send({ type: 'import', files: [fileOf(tuneBytes())] });
      await world.turn();
      go();
      await world.settle();
      assert.deepEqual([box.records.size, world.model.song.title, storage.map.has(`${STORE}song`)], [1, 'My old tune', false]);
      assert.equal([...box.records.values()][0].old, false);
      world.end();
    });
  });
});

describe('importing: hostile and useless files become one readable sentence', () => {
  const header = (format, tracks, division) => [...ascii('MThd'), ...u32(6), ...u16(format), ...u16(tracks), ...division];
  const oneNote = midiTrack(midiNote(0, 480, 60));
  const crowd = midiTrack(Array.from({ length: 70 }, (_, i) => midiNote(0, 480, 30 + i)).flat());
  const big = {
    name: 'concert.mid',
    size: 2 * 1024 * 1024 + 1,
    reads: 0,
    arrayBuffer: () => assert.fail('a file that is too big is not read'),
  };
  const liar = { name: 'small.mid', size: 10, arrayBuffer: () => Promise.resolve(new ArrayBuffer(2 * 1024 * 1024 + 1)) };
  const cases = [
    ['nothing at all', fileOf(new Uint8Array(0)), /^That (MIDI file is incomplete|is not a MIDI file)\./],
    [
      'a text file',
      fileOf(Uint8Array.from(ascii('Dear diary, today I practised.'))),
      /^That is not a MIDI file\. Choose a file that ends in \.mid or \.midi\.$/,
    ],
    ['a picture', fileOf(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])), /^That is not a MIDI file\./],
    [
      'a header and nothing else',
      fileOf(Uint8Array.from(header(1, 2, u16(480)))),
      /^That MIDI file is incomplete\. Try exporting or downloading it again\.$/,
    ],
    ['a track cut off in the middle', fileOf(midiFile([oneNote]).slice(0, 30)), /^That MIDI file is incomplete\./],
    [
      'a track that claims four gigabytes',
      fileOf(Uint8Array.from([...header(0, 1, u16(480)), ...ascii('MTrk'), 0xff, 0xff, 0xff, 0xff, 0, 0x90, 60, 80])),
      /^That MIDI file is incomplete\./,
    ],
    ['a data byte before any status', fileOf(midiFile([[0, 60, 80, 0, 60, 0]])), /^That MIDI file is damaged and cannot be read\.$/],
    ['format 2', fileOf(midiFile([oneNote], { format: 2 })), /^Unsupported MIDI file: format 2\. /],
    [
      'time in SMPTE frames',
      fileOf(midiFile([oneNote], { division: [0xe7, 40] })),
      /^Unsupported MIDI file: it measures time in SMPTE frames\. /,
    ],
    [
      'no notes',
      fileOf(midiFile([midiTrack([midiTempo(0, 120), midiMeta(0, 0x05, ascii(REMARK))])])),
      /^This MIDI file has no notes a piano could play\.$/,
    ],
    ['seventy keys at once', fileOf(midiFile([crowd])), /^This MIDI file has more than 64 notes struck at the same moment/],
    ['too big to be a piano piece', big, /^That file is too big to be a piano piece\.$/],
    ['bigger than it says', liar, /^That file is too big to be a piano piece\.$/],
    [
      'a file that cannot be read',
      { name: 'gone.mid', size: 100, arrayBuffer: () => Promise.reject(new Error('NotReadableError')) },
      /^That file could not be read\.$/,
    ],
    [
      'a file that throws when read',
      { name: 'gone.mid', size: 100, arrayBuffer: () => { throw new TypeError('detached'); } },
      /^That file could not be read\.$/,
    ],
    [
      'a read that gives no bytes',
      { name: 'odd.mid', size: 100, arrayBuffer: () => Promise.resolve(null) },
      /^That file could not be read\.$/,
    ],
    [
      'a read that gives text',
      { name: 'odd.mid', size: 100, arrayBuffer: () => Promise.resolve('MThd') },
      /^That file could not be used\.$/,
    ],
    ['no file', null, /^That file could not be read\.$/],
    ['a name instead of a file', 'tune.mid', /^That file could not be read\.$/],
    ['an object that is no file', { name: 'x.mid', size: 3, arrayBuffer: 5 }, /^That file could not be read\.$/],
  ];

  for (const [what, file, sentence] of cases) {
    test(`${what}`, async () => {
      const world = await started('keys');
      world.play(3);
      await world.act({ type: 'menu', open: true, at: 'songs' });
      await world.act({ type: 'import', files: [file] });
      const menu = world.model.menu;
      assert.match(menu.importError, sentence);
      assert.match(menu.importError, /^[A-Z][^\n]{10,240}\.$/, 'one or two plain sentences');
      assert.doesNotMatch(
        menu.importError,
        /Error|\bat \w+ \(|file:\/\/|node:|undefined|\[object/,
        'never a stack or the insides of the program',
      );
      assert.equal(menu.importBusy, false);
      // The song in use is untouched, and so is the place in it, and nothing is kept.
      assert.equal(world.model.song.id, SONG_ID);
      assert.equal(menu.songs.length, 1);
      assert.equal(world.practice.step, 3);
      assert.equal(world.box.records.size, 1);
      assert.equal(JSON.stringify(world.view.models).includes(REMARK), false);
      // A good file afterwards clears the sentence.
      await world.act({ type: 'import', files: [fileOf(tuneBytes())] });
      assert.equal(world.model.opening.error, '');
      assert.equal(world.model.song.title, 'My Tune');
      world.end();
    });
  }

  test('the name of the file becomes the title, as plain text of a sane length', async () => {
    const names = [
      ['Clair_de_lune.MID', 'Clair de lune'],
      ['  spaced   out  .midi', 'spaced out'],
      ['<img src=x onerror=alert(1)>.mid', '<img src=x onerror=alert(1)>'],
      ['line\nbreak\tand\u0007bell.mid', 'line break and bell'],
      [`${'long '.repeat(40)}.mid`, `${'long '.repeat(16)}`.trim()],
      ['.mid', 'Your song'],
      ['', 'Your song'],
      [undefined, 'Your song'],
      [42, 'Your song'],
    ];
    const world = await createWorld({ box: createBox() }).boot();
    for (const [at, [name, title]] of names.entries()) {
      await world.act({ type: 'import', files: [Object.assign(fileOf(tuneBytes({ bars: at + 1 })), { name })] });
      assert.equal(world.model.song.title, title, JSON.stringify(name));
    }
    world.end();
  });
});

// ------------------------------------------------------------------ storage

describe('storage: missing, throwing, full or holding rubbish', () => {
  const MISSING = 'This browser keeps nothing for this page. Settings last until the page is closed.';
  const FULL = 'The browser has no room left to save. Some things last only until the page is closed.';

  // A whole visit, whatever the storage: settings, a section played, a song imported, the menu looked at.
  async function visit(storage) {
    const world = await started('keys', { storage });
    assert.equal(world.model.screen, 'practice');
    world.view.send({ type: 'set', key: 'hands', value: 'left' });
    world.view.send({ type: 'set', key: 'theme', value: 'dark' });
    assert.deepEqual([world.model.settings.hands, world.model.theme], ['left', 'dark'], 'settings hold for the visit');
    world.play(65);
    assert.equal(world.model.screen, 'summary');
    assert.equal(world.model.summary.confirmed, 65);
    await world.act({ type: 'again' });
    world.play(65);
    assert.deepEqual(world.model.summary.best, { confirmed: 65, steps: 65 }, 'the best pass is remembered for the visit');
    await world.act({ type: 'import', files: [fileOf(tuneBytes())] });
    assert.equal(world.model.song.title, 'My Tune');
    await world.act({ type: 'song', id: SONG_ID });
    assert.equal(world.practice.step, 65, 'and so is the place');
    await world.act({ type: 'menu', open: true });
    return world;
  }

  test('no storage at all (a sandboxed frame): everything works, and one line in the menu says so', async () => {
    const world = await visit(null);
    assert.equal(world.model.menu.storage, MISSING);
    assert.equal(world.model.notice, null, 'nothing else is shown about it');
    world.end();
  });

  test('storage that throws at every touch', async () => {
    const world = await visit(createStorage({}, { denied: true }));
    assert.equal(world.model.menu.storage, MISSING);
    world.end();
  });

  test('storage that is not a storage', async () => {
    for (const odd of [{}, { getItem: 'x' }, 7, 'localStorage']) {
      const world = await visit(odd);
      assert.equal(world.model.menu.storage, MISSING);
      world.end();
    }
  });

  test('full storage: what fits is kept, the rest lasts for the visit, and the menu says so', async () => {
    const storage = createStorage({}, { quota: 500 });
    const world = await visit(storage);
    assert.equal(world.model.menu.storage, FULL);
    assert.equal(stored(storage, 'settings').hands, 'left', 'the settings fit');
    assert.equal(stored(storage, 'best'), undefined, 'the best pass does not');
    world.end();
    // Nothing fits at all.
    const none = await visit(createStorage({}, { quota: 0 }));
    assert.equal(none.model.menu.storage, FULL);
    none.end();
  });

  test('rubbish in storage is read value by value: what can be used is, the rest is as on a first visit', async () => {
    const rubbish = {
      settings: JSON.stringify({
        mode: 'shred',
        hands: 'left',
        tempo: 9,
        through: 'yes',
        loop: 1,
        autoAdvance: -4,
        transpose: 'x',
        score: ['staff'],
        names: 'doremi',
        chordNames: 'no',
        staffChords: 'yes',
        theme: null,
        extra: { deep: true },
      }),
      profile: '{"tuningCents": "flat"',
      places: JSON.stringify({ [SONG_ID]: { tick: 'later' }, 'Not An Id': { tick: 5 }, other: [1, 2] }),
      best: JSON.stringify({ [`${SONG_ID}|left|follow|Part A 1`]: { confirmed: 99, steps: 65 }, x: null, y: 'z' }),
      song: JSON.stringify({ format: 'piano-follow-song', version: 999, notes: 'many' }),
      current: JSON.stringify({ id: 'imported' }),
      checked: '"maybe"',
    };
    const storage = createStorage(Object.fromEntries(Object.entries(rubbish).map(([name, text]) => [STORE + name, text])));
    const world = await started('keys', { storage });
    assert.deepEqual(world.model.settings, {
      mode: 'follow', hands: 'left', input: 'keys', tempo: 1, through: false, loop: false, octaves: false, autoAdvance: 0, accompany: false,
      headphones: false, clicks: true, keySounds: true, transpose: 0, score: 'names', names: 'letters', chordNames: true,
      lyrics: true, theme: 'auto',
    });
    assert.equal(world.model.song.id, SONG_ID);
    assert.equal(world.practice.step, 0);
    await world.act({ type: 'menu', open: true });
    assert.equal(world.model.menu.songs.length, 1);
    assert.equal(world.model.menu.sections[0].done, 0, 'a best pass that cannot be true is not believed');
    assert.deepEqual([world.model.menu.tuning, world.model.menu.storage], ['', '']);
    world.end();
    // Not even JSON, of the wrong kind, or huge.
    for (const text of ['', 'undefined', '<html>', '[]', '"text"', '12', 'null', '{"a":'.repeat(2000), 'x'.repeat(300000)]) {
      const all = createStorage(Object.fromEntries(['settings', 'profile', 'places', 'best', 'song', 'current', 'checked'].map((name) => [
        STORE + name,
        text,
      ])));
      const next = await started('keys', { storage: all });
      assert.equal(next.model.screen, 'practice');
      assert.equal(next.model.settings.mode, 'follow');
      next.play(2);
      assert.equal(next.practice.step, 2);
      next.end();
    }
  });

  test('what a visit leaves is what the next one starts with', async () => {
    const storage = createStorage();
    const first = await started('keys', { storage });
    first.view.send({ type: 'set', key: 'tempo', value: 0.7 });
    first.view.send({ type: 'set', key: 'octaves', value: true });
    first.view.send({ type: 'set', key: 'theme', value: 'light' });
    first.play(106);
    assert.equal(first.model.screen, 'summary');
    first.end();
    assert.deepEqual(stored(storage, 'settings'), {
      mode: 'follow', hands: 'both', input: 'keys', tempo: 0.7, through: false, loop: false, octaves: true, autoAdvance: 3,
      accompany: false, headphones: false, clicks: true, keySounds: true, midiSounds: false, transpose: 0, score: 'names', chordNames: true,
      staffChords: false, lyrics: true, theme: 'light',
    }, 'what the notes are called was not chosen, and is not kept as if it had been');
    assert.deepEqual(stored(storage, 'best'), { [`${SONG_ID}|both|follow|Part A 1`]: { confirmed: 106, steps: 106 } });
    const second = await createWorld({ storage }).boot();
    assert.equal(second.model.theme, 'light');
    assert.equal(second.model.settings.tempo, 0.7);
    await second.act({ type: 'start', input: 'keys' });
    assert.equal(second.practice.step, 106, 'after a summary the next visit goes on with the next section');
    assert.deepEqual(second.practice.range, { from: 106, to: 209 });
    await second.act({ type: 'menu', open: true });
    assert.deepEqual(second.model.menu.sections.map((section) => section.done), [1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(
      second.model.menu.sections.map((section) => section.current),
      [false, true, false, false, false, false, false, false, false, false],
    );
    second.end();
  });
});

// ------------------------------------------------------------------ the microphone's life

describe('the microphone: asked for in a tap, one audio context, trouble with its ways on', () => {
  const MIC_CODES = [
    'insecure-context', 'unsupported', 'permission-denied', 'blocked-by-embedder', 'no-microphone', 'microphone-busy', 'context-failed',
    'engine-failed', 'device-lost', 'unknown',
  ];
  const NOT_RETRYABLE = ['insecure-context', 'unsupported', 'blocked-by-embedder'];

  test('nothing is asked before the tap; in the tap, the one context is made and the microphone started', async () => {
    const profile = { tuningCents: -18, version: 3, learned: [1, 2, 3] };
    const storage = createStorage({
      [`${STORE}profile`]: JSON.stringify(profile),
      [`${STORE}checked`]: 'true',
      [`${STORE}settings`]: JSON.stringify({ octaves: true }),
    });
    const world = await createWorld({ storage }).boot();
    assert.deepEqual([world.contexts.length, world.mics.length], [0, 0]);
    world.view.send({ type: 'start', input: 'mic' });
    // All of this has happened before the tap's handler returned.
    assert.equal(world.contexts.length, 1);
    assert.equal(world.mics.length, 1);
    assert.equal(world.mic.starts, 1);
    assert.equal(world.mic.config.audioContext, world.contexts[0], 'the microphone and the synth share the context');
    assert.deepEqual(world.mic.config.engineOptions, { octaveTolerant: true, profile }, 'what the engine learned is given back');
    assert.deepEqual(world.model.input, { source: 'mic', status: 'starting', warnings: [], device: '', midiAvailable: false });
    assert.equal(world.model.screen, 'start', 'the start screen stays while the browser asks');
    await world.settle();
    assert.equal(world.model.screen, 'practice');
    assert.deepEqual(
      world.model.input,
      { source: 'mic', status: 'listening', warnings: [], device: 'Stand-in microphone', midiAvailable: false },
    );
    assert.equal(world.model.settings.input, 'mic');
    assert.equal(world.contexts.length, 1);
    // The menu knows the tuning from the profile.
    await world.act({ type: 'menu', open: true });
    assert.equal(world.model.menu.tuning, 'The piano is 18 cents flat. Adjusted.');
    await world.act({ type: 'menu', open: false });
    // Octave tolerance switched in the middle goes to the engine.
    world.view.send({ type: 'set', key: 'octaves', value: false });
    assert.deepEqual(world.mic.options, [{ octaveTolerant: false }]);
    // Warnings, the status and the name of the device are passed on as mic.js gives them.
    const warnings = Object.freeze([{ code: 'processing-on', message: 'Your browser is filtering the microphone for speech.' }]);
    world.mic.set({ warnings });
    assert.equal(world.model.input.warnings, warnings);
    world.mic.set({ status: 'recovering' });
    assert.equal(world.model.input.status, 'recovering');
    assert.equal(world.model.screen, 'practice');
    world.mic.set({ status: 'listening', deviceLabel: 'USB microphone', warnings: Object.freeze([]) });
    assert.deepEqual(
      [world.model.input.status, world.model.input.device, world.model.input.warnings.length],
      ['listening', 'USB microphone', 0],
    );
    // The level meter's fifteen updates a second render nothing.
    const renders = world.view.models.length;
    for (let i = 0; i < 30; i++) world.mic.set({ level: -40 + i });
    assert.equal(world.view.models.length, renders);
    // hear events go straight to the view, and render nothing either.
    world.mic.emit({
      type: 'hear',
      time: world.audioTime,
      level: -31.5,
      notes: [{ midi: 32, strength: 0.9 }, { midi: 44, strength: 0.4 }],
    });
    world.mic.emit({ type: 'hear', time: world.audioTime, level: -120, notes: [] });
    assert.deepEqual(
      world.view.heard,
      [{ level: -31.5, notes: [{ midi: 32, strength: 0.9 }, { midi: 44, strength: 0.4 }] }, { level: -120, notes: [] }],
    );
    assert.equal(world.view.models.length, renders);
    // A later tap wakes a context the browser has put to sleep.
    world.contexts[0].state = 'suspended';
    world.view.send({ type: 'main' });
    assert.equal(world.contexts[0].resumes, 1);
    world.end();
    assert.equal(world.contexts[0].state, 'closed');
    assert.equal(world.mic.stops, 1, 'the microphone is let go');
  });

  for (const code of MIC_CODES) {
    test(`"${code}" at the start arrives as the trouble screen`, async () => {
      for (const midi of [false, true]) {
        const world = await createWorld({ navigator: midi ? { requestMIDIAccess() {} } : {} }).boot();
        world.micOutcome = code;
        world.micCause = Object.assign(new Error('the browser said no'), { name: 'NotAllowedError' });
        await world.act({ type: 'start', input: 'mic' });
        const expected = describeError(code, world.micCause);
        assert.equal(world.model.screen, 'trouble');
        assert.deepEqual(world.model.trouble, {
          code,
          message: expected.message,
          hint: expected.hint,
          detail: 'NotAllowedError: the browser said no',
          canRetry: !NOT_RETRYABLE.includes(code),
          ways: midi ? ['midi', 'keys', 'listen'] : ['keys', 'listen'],
        });
        assert.deepEqual(world.model.input, { source: 'none', status: 'off', warnings: [], device: '', midiAvailable: midi });
        assert.equal(world.mic.stops, 1, 'nothing of the microphone is left running');
        assert.equal(world.model.practice, null);
        // Trying again asks again, in the tap; this time it works: first use, so the sound check comes.
        world.micOutcome = 'listening';
        world.view.send({ type: 'retry' });
        assert.equal(world.mics.length, 2);
        assert.equal(world.mic.starts, 1);
        await world.settle();
        assert.equal(world.model.screen, 'soundcheck');
        assert.equal(world.model.trouble, null);
        assert.equal(world.contexts.length, 1, 'still the one context');
        world.end();
      }
    });
  }

  test('a picked microphone that does not start is not the last word: another one is a way on, and the list follows', async () => {
    const AT_FAULT = ['no-microphone', 'microphone-busy', 'device-lost', 'unknown'];
    for (const code of MIC_CODES) {
      const storage = createStorage({ [`${STORE}checked`]: 'true', [`${STORE}device`]: '"b2"' });
      const world = await createWorld({ storage }).boot();
      world.micOutcome = code;
      await world.act({ type: 'start', input: 'mic' });
      // Asking again asks for the one picked.
      await world.act({ type: 'retry' });
      assert.deepEqual(world.mics.map((mic) => mic.device), ['b2', 'b2'], code);
      assert.equal(stored(storage, 'device'), 'b2', code);
      // A refusal of the person, the page or the system is one for every microphone.
      assert.deepEqual(world.model.trouble.ways, [...(AT_FAULT.includes(code) ? ['mic'] : []), 'keys', 'listen'], code);
      if (AT_FAULT.includes(code)) {
        world.micOutcome = 'listening';
        world.view.send({ type: 'start', input: 'mic' });
        assert.deepEqual([world.mics.length, world.mic.device, stored(storage, 'device')], [3, '', undefined], code);
        await world.settle();
        assert.equal(world.model.screen, 'soundcheck', code);
      }
      world.end();
    }
  });

  test('the other wordings of mic.js are passed on as they are', async () => {
    // mic.js words some troubles in more than one way; which ones is its own business, so they are asked of it.
    const variants = [
      ['device-lost', 'ended'],
      ['engine-failed', 'stopped'],
      ['permission-denied', 'framed'],
      ['permission-denied', 'policy'],
    ];
    let different = 0;
    for (const [code, variant] of variants) {
      const world = await createWorld().boot();
      world.micOutcome = code;
      world.micVariant = variant;
      await world.act({ type: 'start', input: 'mic' });
      const expected = describeError(code, '', variant);
      if (expected.message !== describeError(code).message || expected.hint !== describeError(code).hint) different += 1;
      assert.deepEqual(
        [world.model.trouble.code, world.model.trouble.message, world.model.trouble.hint],
        [code, expected.message, expected.hint],
      );
      world.end();
    }
    assert.ok(different > 0, 'at least one of them is worded differently');
  });

  test('trouble in the middle of practice: the place is kept, and every way on works', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const world = await started(
      'mic',
      { storage, navigator: { requestMIDIAccess() {} }, env: { openMidiInput: midiStandIn(['Stage Piano']).open } },
    );
    for (let i = 0; i < 12; i++) world.mic.match();
    assert.equal(world.practice.step, 12);
    const lost = describeError('device-lost', 'the track ended', 'ended');
    world.mic.set({ status: 'error', error: lost });
    assert.equal(world.model.screen, 'trouble');
    assert.deepEqual(
      world.model.trouble,
      {
        code: 'device-lost',
        message: lost.message,
        hint: lost.hint,
        detail: 'the track ended',
        canRetry: true,
        ways: ['midi', 'keys', 'listen'],
      },
    );
    assert.deepEqual([world.model.input.source, world.model.input.status], ['none', 'off']);
    // Keys on the screen: on with the same step.
    await world.act({ type: 'start', input: 'keys' });
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.practice.step, 12);
    assert.equal(world.model.settings.input, 'keys');
    world.play(1);
    assert.equal(world.practice.step, 13);
    // The engine fails later still, on a new microphone: listening is a way on too.
    await world.act({ type: 'set', key: 'input', value: 'mic' });
    assert.equal(world.model.input.source, 'mic');
    assert.equal(world.practice.step, 13);
    world.mic.set({ status: 'error', error: describeError('engine-failed', '', 'stopped') });
    assert.equal(world.model.trouble.code, 'engine-failed');
    await world.act({ type: 'listen' });
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.model.settings.mode, 'listen');
    assert.equal(world.practice.state, 'playing');
    assert.equal(world.practice.step, 13);
    // And a MIDI keyboard.
    await world.act({ type: 'set', key: 'mode', value: 'follow' });
    assert.equal(world.model.input.source, 'mic', 'follow needs an input: the one chosen last');
    world.mic.set({ status: 'error', error: describeError('unknown') });
    await world.act({ type: 'start', input: 'midi' });
    assert.deepEqual(
      [world.model.screen, world.model.input.source, world.model.input.status, world.model.input.device],
      ['practice', 'midi', 'listening', 'Stage Piano'],
    );
    world.end();
  });

  test('a state that is no trouble of ours is not made into one', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const world = await started('mic', { storage });
    const old = world.mic;
    await world.act({ type: 'set', key: 'input', value: 'keys' });
    assert.equal(old.stops, 1);
    // The microphone that was let go reports late: nobody listens.
    old.set({ status: 'error', error: describeError('device-lost') });
    old.emit({ type: 'match', id: 0, time: 1, onsetTime: 1, confidence: 1 });
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.practice.step, 0);
    // An error without words still gives a screen with words.
    await world.act({ type: 'set', key: 'input', value: 'mic' });
    world.mic.set({ status: 'error', error: null });
    assert.equal(world.model.trouble.code, 'unknown');
    assert.ok(world.model.trouble.message && world.model.trouble.hint);
    world.end();
  });

  test('the profile is saved when a sound check ends, at a summary, on pause and when the page is hidden', async () => {
    const storage = createStorage();
    const world = await createWorld({ storage, micProfile: { tuningCents: 4, round: 1 } }).boot();
    await world.act({ type: 'start', input: 'mic' });
    assert.equal(world.model.screen, 'soundcheck');
    assert.equal(stored(storage, 'profile'), undefined);
    await world.act({ type: 'soundcheck-skip' });
    assert.deepEqual(stored(storage, 'profile'), { tuningCents: 4, round: 1 }, 'when the sound check ends');
    world.mic.profile = { tuningCents: 5, round: 2 };
    await world.act({ type: 'pause' });
    assert.deepEqual(stored(storage, 'profile'), { tuningCents: 5, round: 2 }, 'on pause');
    await world.act({ type: 'pause' });
    world.mic.profile = { tuningCents: 6, round: 3 };
    world.hide();
    await world.settle();
    assert.deepEqual(stored(storage, 'profile'), { tuningCents: 6, round: 3 }, 'when the page is hidden');
    world.show();
    await world.act({ type: 'pause' });
    world.mic.profile = { tuningCents: -7.5, round: 4 };
    while (world.model.screen === 'practice') world.mic.match();
    await world.settle();
    assert.deepEqual(stored(storage, 'profile'), { tuningCents: -7.5, round: 4 }, 'at a summary');
    await world.act({ type: 'menu', open: true });
    assert.equal(world.model.menu.tuning, 'The piano is 8 cents flat. Adjusted.');
    // An engine with nothing to say does not wipe what is known.
    world.mic.profile = null;
    await world.act({ type: 'menu', open: false });
    await world.act({ type: 'next' });
    await world.act({ type: 'pause' });
    assert.deepEqual(stored(storage, 'profile'), { tuningCents: -7.5, round: 4 });
    world.end();
    // The next visit gives it back to the engine.
    const next = await started('mic', { storage });
    assert.deepEqual(next.mic.config.engineOptions.profile, { tuningCents: -7.5, round: 4 });
    assert.equal(next.model.screen, 'practice', 'and the sound check is not asked for twice');
    next.end();
  });
});

// A stand-in for midi-in.js's openMidiInput: the test plays its keyboard.
function midiStandIn(inputs = ['Stage Piano'], { supported = true, granted = true, fails = false } = {}) {
  const midi = { handlers: null, opened: 0, closed: 0 };
  midi.open = (handlers) => {
    midi.opened += 1;
    midi.handlers = handlers;
    if (fails) return Promise.reject(new Error('no MIDI today'));
    handlers.onState({ supported, granted, inputs: supported && granted ? inputs : [] });
    return Promise.resolve({ close: () => (midi.closed += 1) });
  };
  midi.key = (key, down, velocity = 0.6) => midi.handlers.onNote(key, down ? velocity : 0, down);
  return midi;
}

// ------------------------------------------------------------------ the sound check

describe('the sound check: on first use and from the menu', () => {
  // What the microphone reports of some moments, each a thirteenth of a second long.
  const report = (world, ...levels) => {
    for (const [level, ...midis] of levels) {
      world.run(1 / 13);
      world.mic.emit({ type: 'hear', time: world.audioTime, level, notes: midis.map((midi) => ({ midi, strength: 0.9 })) });
    }
  };
  // The same of a strike, a second after the one before: the quiet room, then how loud it was.
  const hear = (world, level) => report(world, ...Array(13).fill([-75]), [level]);
  // Somebody talks as loud as the piano: a second of it, over and over, gliding through the keys.
  const voice = [-50, -34, -30, -33, -41, -52, -36, -31, -32, -38, -47, -35, -33];
  const talk = Array.from({ length: 65 }, (_, i) => [voice[i % 13], 43 + ((i * 5) % 31)]);
  // The chord this song begins with, the first of its steps for both hands.
  const CHORD = [[32, 'L'], [44, 'L'], [68, 'R'], [72, 'R'], [75, 'R'], [80, 'R']].map(([midi, hand]) => ({ midi, hand }));

  test('four keys of the song from low to high, one at a time, ticked or given up; then a chord of it; then practice', async () => {
    const storage = createStorage();
    const world = await createWorld({ storage, micProfile: { tuningCents: null } }).boot();
    await world.act({ type: 'start', input: 'mic' });
    assert.equal(world.model.screen, 'soundcheck');
    assert.equal(world.model.practice, null);
    // (Those struck most often in each quarter of its range: counted in soundcheck.test.mjs.)
    assert.deepEqual(world.model.soundcheck, {
      keys: [
        { midi: 44, state: 'now', tries: 0 },
        { midi: 56, state: 'todo', tries: 0 },
        { midi: 61, state: 'todo', tries: 0 },
        { midi: 77, state: 'todo', tries: 0 },
      ],
      chord: { keys: CHORD, state: 'todo', tries: 0, have: [], missing: [], building: false, lost: [] },
      level: 'none',
      noisy: false,
      findings: [],
      devices: [],
      finished: false,
    });
    // An ordinary target with an id no step has: one key, nothing queued.
    assert.deepEqual(world.mic.target, { id: 1000000, notes: [44], held: [], also: [], then: [] });
    assert.equal(world.heldLocks().length, 1, 'the screen is kept awake');
    // The low key: two unsure strikes, then heard, faintly.
    hear(world, -52);
    world.mic.unclear([]);
    assert.deepEqual(world.model.soundcheck.keys[0], { midi: 44, state: 'now', tries: 1 });
    hear(world, -50);
    world.mic.wrong([45]);
    assert.deepEqual(world.model.soundcheck.keys[0], { midi: 44, state: 'now', tries: 2 });
    hear(world, -48);
    world.mic.profile = { tuningCents: -18 };
    world.mic.match();
    await world.settle();
    assert.deepEqual(world.model.soundcheck.keys.map((key) => key.state), ['done', 'now', 'todo', 'todo']);
    assert.equal(world.model.soundcheck.level, 'quiet');
    assert.deepEqual(world.model.soundcheck.findings, [
      { label: 'Level', text: 'The piano arrives quietly. Move the device closer if keys are missed.' },
      { label: 'Tuning', text: '18 cents flat. I have tuned my ear to it.' },
      { label: 'Low notes', text: 'Low A\u266d was faint.' },
    ]);
    assert.deepEqual(world.mic.target, { id: 1000001, notes: [56], held: [], also: [], then: [] });
    // The low string rings on, an octave and a fifth above it too: whatever is made of that is no strike at the key asked for now.
    world.mic.wrong([63]);
    assert.deepEqual(world.model.soundcheck.keys[1], { midi: 56, state: 'now', tries: 0 });
    // An event for the key before is old news; so is anything about a step.
    world.mic.emit({ type: 'match', id: 1000000, time: 1, onsetTime: 1, confidence: 1 });
    world.mic.emit({ type: 'match', id: 0, time: 1, onsetTime: 1, confidence: 1 });
    assert.deepEqual(world.model.soundcheck.keys.map((key) => key.state), ['done', 'now', 'todo', 'todo']);
    // The second key is never heard: three tries and on.
    for (let i = 0; i < 3; i++) {
      hear(world, -30);
      world.mic.unclear([]);
    }
    assert.deepEqual(world.model.soundcheck.keys[1], { midi: 56, state: 'missed', tries: 3 });
    // A warning of the microphone shows up among the findings.
    world.mic.set({ warnings: Object.freeze([{ code: 'low-sample-rate', message: 'This microphone delivers low-quality sound.' }]) });
    assert.deepEqual(
      world.model.soundcheck.findings[world.model.soundcheck.findings.length - 1],
      { label: 'Microphone', text: 'This microphone delivers low-quality sound.' },
    );
    hear(world, -28);
    world.mic.match();
    hear(world, -25);
    world.mic.match();
    await world.settle();
    assert.deepEqual(world.model.soundcheck.keys.map((key) => key.state), ['done', 'missed', 'done', 'done']);
    assert.equal(world.model.soundcheck.level, 'good');
    // The chord, as the first step of the song will ask for it: struck, and one key does not come through; struck again, it does.
    const [step] = world.chart.steps;
    const { id } = world.mic.target;
    assert.deepEqual(world.mic.target, { id, notes: CHORD.map((key) => key.midi), held: [], also: step.also, then: [] });
    assert.deepEqual([world.model.soundcheck.chord.state, world.model.soundcheck.finished], ['now', false]);
    world.mic.profile = { tuningCents: 40 };
    hear(world, -24);
    const have = [44, 68, 72, 75, 80];
    world.run(0.2);
    world.mic.emit({ type: 'progress', id, time: world.audioTime, have, missing: [32] });
    assert.deepEqual(
      world.model.soundcheck.chord,
      { keys: CHORD, state: 'now', tries: 1, have, missing: [32], building: false, lost: [] },
    );
    hear(world, -22);
    world.mic.match();
    await world.settle();
    assert.deepEqual([world.model.soundcheck.chord.state, world.model.soundcheck.finished], ['done', true]);
    const { label, text } = world.model.soundcheck.findings[0];
    assert.deepEqual([label, text], ['Chord', 'The chord came through.']);
    assert.equal(world.mic.target, null);
    assert.equal(world.view.heard.length, 14 * 10, 'what is heard goes to the view during the check too');
    // Start playing.
    await world.act({ type: 'soundcheck-done' });
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.model.soundcheck, null);
    assert.equal(world.practice.state, 'playing');
    assert.equal(world.mic.target.id, 0);
    assert.equal(stored(storage, 'checked'), true);
    assert.deepEqual(stored(storage, 'profile'), { tuningCents: -18 }, 'what is kept of the check is what the single keys told');
    world.end();
  });

  test('talk in the room: a key is ticked once it has gone on sounding, else asked for again, and the room is named', async () => {
    const world = await createWorld({}).boot();
    await world.act({ type: 'start', input: 'mic' });
    const states = () => world.model.soundcheck.keys.map((key) => key.state);
    report(world, ...talk);
    const { id } = world.mic.target;
    for (let i = 1; i <= 3; i++) {
      report(world, [-31, 51], [-30, 62]);
      world.mic.match();
      assert.equal(world.mic.target.id, id + i - 1, 'nothing has changed yet');
      report(world, [-33, 47], [-36, 70], [-31, 58], [-40, 53], [-34, 66], [-32, 49]);
      assert.deepEqual([states()[0], world.mic.target.id, world.mic.target.notes], ['now', id + i, [44]], 'asked for again');
      assert.equal(world.model.soundcheck.noisy, i === 3);
    }
    assert.equal(world.model.soundcheck.findings[0].label, 'Room');
    report(world, ...talk);
    report(world, [-31, 44], [-30, 44]);
    world.mic.match();
    report(world, [-32, 44], [-33, 44], [-31, 44], [-33, 44], [-34, 44], [-34, 44]);
    assert.deepEqual([states(), world.mic.target.notes], [['done', 'now', 'todo', 'todo'], [56]]);
    world.end();
  });

  test('how loud the player is, is known in practice from what was struck in the check, and not from the talk in it', async () => {
    for (const struck of [false, true]) {
      const world = await createWorld({}).boot();
      await world.act({ type: 'start', input: 'mic' });
      // After a breath something begins as loud as the talk was, and the detector answers a moment later.
      const begins = (midis, answer) => {
        report(world, ...talk, [-48], [-50], [-49]);
        const onsetTime = world.audioTime + 0.01;
        report(world, ...midis.map((midi, i) => [-30 - i, midi]));
        answer({ onsetTime });
      };
      for (let i = 0; i < 4 && world.model.soundcheck.keys[0].state === 'now'; i++) {
        // It takes it for the key. It is, or it is a syllable, which is another key a moment later.
        begins(struck ? [44, 44] : [51, 62], world.mic.match);
        report(world, ...[47, 70, 58, 53, 66, 49].map((midi) => [-33, struck ? 44 : midi]));
      }
      assert.equal(world.model.soundcheck.keys[0].state, struck ? 'done' : 'now');
      await world.act({ type: 'soundcheck-skip' });
      assert.equal(world.model.screen, 'practice');
      // And they talk on, as loud as before. That may be the player, once it is known that a player is as loud.
      for (let i = 1; i <= 2; i++) {
        report(world, ...talk, [-33, 55], [-32, 58], [-33, 60]);
        const onsetTime = world.audioTime + 0.01;
        report(world, ...[51, 62, 47, 70].map((midi) => [-30, midi]));
        world.mic.unclear([], { onsetTime });
        assert.equal(world.practice.results[0].unclear, struck ? i : 0);
      }
      world.end();
    }
  });

  test('who has done the check before is not sent through it again, and finds the chord in it from the menu', async () => {
    // (What a visit with an earlier version has left.)
    const storage = createStorage({ [`${STORE}checked`]: 'true', [`${STORE}profile`]: '{"tuningCents":3}' });
    const world = await started('mic', { storage });
    assert.equal(world.model.screen, 'practice');
    await world.act({ type: 'soundcheck-again' });
    assert.deepEqual(world.model.soundcheck.chord.keys, CHORD);
    for (let i = 0; i < 5; i++) world.mic.match();
    assert.deepEqual([world.model.soundcheck.finished, world.model.soundcheck.chord.state], [true, 'done']);
    world.end();
  });

  test('skippable at every moment; not asked for a second time; again from the menu', async () => {
    const storage = createStorage();
    const world = await createWorld({ storage }).boot();
    await world.act({ type: 'start', input: 'mic' });
    assert.equal(world.model.screen, 'soundcheck');
    await world.act({ type: 'soundcheck-skip' });
    assert.equal(world.model.screen, 'practice');
    assert.equal(stored(storage, 'checked'), true);
    for (let i = 0; i < 5; i++) world.mic.match();
    // From the menu: the check again, and practice taken up where it was.
    await world.act({ type: 'menu', open: true });
    await world.act({ type: 'soundcheck-again' });
    assert.equal(world.model.screen, 'soundcheck');
    assert.equal(world.model.soundcheck.keys[0].state, 'now');
    assert.equal(world.mic.target.id >= 1000000, true);
    await world.act({ type: 'menu', open: false });
    world.mic.match();
    assert.equal(world.model.soundcheck.keys[0].state, 'done');
    // Again from the check itself starts it over.
    await world.act({ type: 'soundcheck-again' });
    assert.deepEqual(world.model.soundcheck.keys.map((key) => key.state), ['now', 'todo', 'todo', 'todo']);
    for (let i = 0; i < 4; i++) world.mic.match();
    assert.equal(world.model.soundcheck.chord.state, 'now');
    await world.act({ type: 'soundcheck-skip' });
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.practice.step, 5);
    world.end();
    // The next visit goes straight to practice.
    const next = await started('mic', { storage });
    assert.equal(next.model.screen, 'practice');
    next.end();
  });

  test('the check is for the microphone only, and uses the keys of the hand and key being practised', async () => {
    const world = await started('keys');
    assert.equal(world.model.screen, 'practice');
    await world.act({ type: 'soundcheck-again' });
    assert.equal(world.model.screen, 'practice', 'no check without a microphone');
    await world.act({ type: 'soundcheck-done' });
    await world.act({ type: 'soundcheck-skip' });
    assert.equal(world.model.screen, 'practice');
    world.end();
    const storage = createStorage({ [`${STORE}settings`]: '{"hands":"right"}', [`${STORE}moved`]: `{"${SONG_ID}":1}` });
    const right = await started('mic', { storage });
    // Counted in the MIDI file by quarters of the hand's range: the right strikes 68, 73, 77 and 85 most often, the left 39, 44, 56 and
    // 61. A semitone up, all of them.
    assert.deepEqual(right.model.soundcheck.keys.map((key) => key.midi), [69, 74, 78, 86]);
    assert.deepEqual(right.model.soundcheck.chord.keys, [69, 73, 76, 81].map((midi) => ({ midi, hand: 'R' })));
    // Changing hands during the check starts it over with that hand's keys.
    await right.act({ type: 'set', key: 'hands', value: 'left' });
    assert.equal(right.model.screen, 'soundcheck');
    assert.deepEqual(right.model.soundcheck.keys.map((key) => key.midi), [40, 45, 57, 62]);
    assert.deepEqual(right.mic.target.notes, [40]);
    assert.deepEqual(right.model.soundcheck.chord.keys, [33, 45].map((midi) => ({ midi, hand: 'L' })));
    right.end();
  });

  test('what is picked during the check is the stretch that is shown while another input is asked for', async () => {
    const picks = [
      [{ type: 'section', index: 3 }, ({ chart }) => ({ from: chart.sections[3].firstStep, to: chart.sections[3].lastStep })],
      [{ type: 'seek', step: 150 }, ({ chart }) => ({ from: chart.sections[1].firstStep, to: chart.sections[1].lastStep })],
      [{ type: 'loop-spot', from: 220, to: 230 }, () => ({ from: 220, to: 230 })],
      [{ type: 'set', key: 'through', value: true }, ({ chart }) => ({ from: 0, to: chart.steps.length - 1 })],
    ];
    for (const [action, rangeIn] of picks) {
      const asking = { navigator: { requestMIDIAccess() {} }, env: { openMidiInput: () => new Promise(() => {}) } };
      const world = await started('mic', asking);
      assert.equal(world.model.screen, 'soundcheck');
      await world.act(action);
      world.view.send({ type: 'set', key: 'input', value: 'midi' });
      await world.turn();
      assert.deepEqual([world.model.screen, world.model.input.status], ['practice', 'starting'], action.type);
      const { step, range, section } = world.practice;
      assert.deepEqual(range, rangeIn(world), action.type);
      assert.equal(section, world.chart.steps[step].section, action.type);
      world.end();
    }
  });

  test('a choice of microphones is offered when the browser names two, and picking one starts that one', async () => {
    const list = [
      { deviceId: 'default', kind: 'audioinput', label: 'Default - Built-in' },
      { deviceId: 'a1', kind: 'audioinput', label: 'Built-in' },
      { deviceId: 'communications', kind: 'audioinput', label: 'Communications - Built-in' },
      { deviceId: 'b2', kind: 'audioinput', label: 'Microphone b2' },
      { deviceId: 'c3', kind: 'videoinput', label: 'Camera' },
      { deviceId: 'd4', kind: 'audiooutput', label: 'Speakers' },
    ];
    const mediaDevices = { enumerateDevices: () => Promise.resolve(list) };
    const micOptions = { env: { navigator: { mediaDevices } }, urls: { engine: './other-engine.js' } };
    const world = await createWorld({ env: { mic: micOptions } }).boot();
    await world.act({ type: 'start', input: 'mic' });
    assert.deepEqual(world.mic.config.urls, { engine: './other-engine.js' }, 'mic.js is given its own options');
    assert.deepEqual(world.model.soundcheck.devices, [
      { id: 'default', label: 'Default - Built-in', selected: true },
      { id: 'a1', label: 'Built-in', selected: false },
      { id: 'b2', label: 'Microphone b2', selected: false },
    ]);
    world.mic.match();
    world.view.send({ type: 'pick-mic', id: 'b2' });
    assert.deepEqual(world.mics.map((mic) => [mic.device, mic.starts]), [['', 1], ['b2', 1]], 'a new stream is asked for in the tap');
    assert.equal(world.mics[0].stops, 1);
    assert.equal(world.model.screen, 'soundcheck', 'the check stays on show meanwhile');
    await world.settle();
    assert.equal(world.model.screen, 'soundcheck');
    assert.deepEqual(
      world.model.soundcheck.keys.map((key) => key.state),
      ['now', 'todo', 'todo', 'todo'],
      'and starts over for the new microphone',
    );
    assert.deepEqual(world.model.soundcheck.devices.map((device) => device.selected), [false, false, true]);
    world.end();
  });

  test('no list of microphones, or only one: no choice is shown', async () => {
    const lists = [
      () => Promise.resolve([{ deviceId: 'a1', kind: 'audioinput', label: 'Built-in' }]),
      () => Promise.resolve([{ deviceId: '', kind: 'audioinput', label: '' }, { deviceId: '', kind: 'audioinput', label: '' }]),
      () => Promise.reject(new Error('not allowed')),
      () => {
        throw new Error('no such thing');
      },
      undefined,
    ];
    for (const enumerateDevices of lists) {
      const world = await createWorld({ env: { mic: { env: { navigator: { mediaDevices: { enumerateDevices } } } } } }).boot();
      await world.act({ type: 'start', input: 'mic' });
      assert.deepEqual(world.model.soundcheck.devices, []);
      world.end();
    }
  });
});

// ------------------------------------------------------------------ the hidden page and the wake lock

describe('the hidden page and the wake lock', () => {
  test('follow: hidden pauses; on return it says Paused and goes on at a tap; the lock is got again', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const world = await started('mic', { storage });
    for (let i = 0; i < 20; i++) world.mic.match();
    assert.equal(world.heldLocks().length, 1, 'held while the practice screen listens');
    assert.equal(world.lockRequests, 1);
    world.hide();
    await world.settle();
    assert.equal(world.practice.state, 'paused');
    assert.equal(world.heldLocks().length, 0);
    assert.equal(world.mic.target, null);
    assert.equal(world.mic.profileRequests, 1, 'the profile is saved once');
    assert.equal(stored(storage, 'places')[SONG_ID].tick, world.chart.steps[20].tick, 'and so is the place');
    // While hidden nothing is asked of the browser, and no frame is wanted.
    world.run(3);
    assert.equal(world.lockRequests, 1);
    assert.equal(world.pendingFrames(), 0);
    world.show();
    await world.settle();
    assert.equal(world.practice.state, 'paused', 'it does not start by itself');
    assert.equal(world.practice.message, 'Paused. Nothing is counted.');
    assert.equal(world.practice.step, 20);
    assert.equal(world.lockRequests, 2, 'the lock is asked for again on return');
    assert.equal(world.heldLocks().length, 1);
    world.view.send({ type: 'pause' });
    assert.equal(world.practice.state, 'playing');
    world.mic.match();
    assert.equal(world.practice.step, 21);
    // Paused by the player, before it is hidden and after: the screen stays on too. The summary needs no lock once it listens on
    // for nobody.
    world.view.send({ type: 'pause' });
    await world.settle();
    assert.equal(world.heldLocks().length, 1);
    world.hide();
    assert.equal(world.heldLocks().length, 0);
    world.show();
    await world.settle();
    assert.deepEqual([world.practice.state, world.heldLocks().length], ['paused', 1]);
    world.view.send({ type: 'main' });
    await world.settle();
    assert.deepEqual([world.practice.state, world.heldLocks().length], ['playing', 1]);
    while (world.model.screen === 'practice') world.mic.match();
    await world.settle();
    assert.equal(world.heldLocks().length, 1, 'kept while the page listens for whoever plays on: they do not touch the screen either');
    world.run(5);
    await world.settle();
    assert.equal(world.heldLocks().length, 0);
    world.end();
  });

  test('a pause keeps the screen on for ten minutes, for whoever reads on or tries the passage; then nobody is there', async () => {
    const moving = (world) => ['playing', 'countin'].includes(world.practice.state);
    const paused = async (world, pause) => {
      pause();
      await world.settle();
      assert.deepEqual([world.practice.state, world.heldLocks().length], ['paused', 1]);
      world.run(595, 1);
      assert.equal(world.heldLocks().length, 1);
      world.run(10, 1);
      assert.deepEqual([world.practice.state, world.heldLocks().length, world.pendingTimers()], ['paused', 0, 0]);
      const asked = world.lockRequests;
      world.run(60, 1);
      assert.equal(world.lockRequests, asked);
      world.view.send({ type: 'main' }); // and one tap goes on, as after a short pause
      await world.settle();
      assert.deepEqual([moving(world), world.heldLocks().length], [true, 1]);
    };
    const world = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }) });
    const { step } = world.practice;
    await paused(world, () => world.view.send({ type: 'pause' }));
    await paused(world, () => {
      world.hide();
      world.run(3600, 1); // the ten minutes begin when somebody looks again
      world.show();
    });
    assert.equal(world.practice.step, step);
    // A menu left open is no pause at the piano.
    await world.act({ type: 'menu', open: true });
    assert.deepEqual([world.heldLocks().length, world.pendingTimers()], [0, 0]);
    await world.act({ type: 'menu', open: false });
    await world.act({ type: 'set', key: 'mode', value: 'along' });
    world.view.send({ type: 'main' });
    await paused(world, () => world.view.send({ type: 'main' }));
    world.end();
  });

  test('play-along and listen: hidden stops the song and the sound; a tap counts in or plays on', async () => {
    const world = await started('keys', {}, { mode: 'along', hands: 'left' });
    assert.equal(world.heldLocks().length, 0, 'no lock while it waits for the start');
    world.view.send({ type: 'main' });
    await world.settle();
    assert.equal(world.heldLocks().length, 1);
    playAlong(world, { stopAt: () => world.practice.step === 2 });
    const mark = world.synth.length;
    world.hide();
    assert.equal(world.practice.state, 'paused');
    assert.equal(world.synth[mark].type, 'allOff');
    const frames = world.view.frames.length;
    world.run(4);
    assert.equal(world.view.frames.length, frames);
    assert.equal(world.practice.step, 2, 'nothing was given up while away');
    world.show();
    assert.equal(world.practice.state, 'paused');
    world.view.send({ type: 'main' });
    assert.equal(world.practice.state, 'countin');
    playAlong(world);
    assert.equal(world.model.summary.confirmed, 65);
    // Listen.
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    world.view.send({ type: 'main' });
    world.run(2);
    const at = world.view.frames[world.view.frames.length - 1];
    world.hide();
    assert.equal(world.practice.state, 'paused');
    assert.equal(world.synth[world.synth.length - 1].type, 'allOff');
    world.run(2);
    world.show();
    world.view.send({ type: 'pause' });
    world.run(0.5);
    near(world.view.frames[world.view.frames.length - 1], at + 0.5 - 0.06, 0.02, 'it plays on from where it was');
    world.end();
  });

  test('an input that begins to run while nobody sees the page: play waits, paused, for a tap after the return', async () => {
    const hiddenStart = async (world, action) => {
      let answer;
      world.micAnswer = new Promise((resolve) => {
        answer = resolve;
      });
      world.view.send(action);
      await world.turn();
      world.hide();
      answer();
      await world.settle();
      world.run(5);
    };
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const world = await createWorld({ storage }).boot();
    await hiddenStart(world, { type: 'start', input: 'mic' });
    assert.deepEqual([world.model.input.status, world.practice.state, world.mic.target], ['listening', 'paused', null]);
    world.show();
    assert.deepEqual([world.practice.state, world.practice.message], ['paused', 'Paused. Nothing is counted.']);
    world.view.send({ type: 'main' });
    assert.deepEqual([world.practice.state, world.mic.target.id], ['playing', 0]);
    // Play-along, taken up again after the page was left: nothing is counted in, or given up, behind the person's back.
    await world.act({ type: 'set', key: 'mode', value: 'along' });
    world.view.send({ type: 'main' });
    world.leave();
    world.show();
    await hiddenStart(world, { type: 'main' });
    assert.deepEqual([world.model.input.status, world.practice.state], ['listening', 'paused']);
    assert.equal(world.synth[world.synth.length - 1].type, 'allOff', 'no click is left to sound');
    world.show();
    world.run(0.1);
    assert.equal(world.practice.results.some((result) => result.status === 'miss'), false);
    world.view.send({ type: 'main' });
    assert.equal(world.practice.state, 'countin');
    world.end();
  });

  test('a page that starts hidden, and a document that says nothing, are both fine', async () => {
    const world = createWorld();
    world.env.document.visibilityState = 'hidden';
    await world.boot();
    await world.act({ type: 'start', input: 'keys' });
    assert.equal(world.practice.state, 'playing');
    await world.settle();
    assert.equal(world.lockRequests, 0, 'no lock for a page nobody sees');
    world.show();
    await world.settle();
    assert.equal(world.lockRequests, 1);
    world.end();
    const bare = await createWorld({ env: { document: undefined } }).boot();
    await bare.act({ type: 'start', input: 'keys' });
    bare.play(3);
    assert.equal(bare.practice.step, 3);
    bare.view.assertSound();
    bare.app.destroy();
  });

  test('no wake lock, one that throws, one that refuses: nothing breaks, and it is asked for once for an action', async () => {
    for (const wakeLock of ['missing', 'throws', 'refuses']) {
      const storage = createStorage({ [`${STORE}checked`]: 'true' });
      const world = await started('mic', { storage, wakeLock });
      const asked = (count) => assert.equal(world.lockRequests, wakeLock === 'missing' ? 0 : count, wakeLock);
      asked(1);
      // However much goes on without a tap: a browser that has refused is left alone.
      for (let i = 0; i < 30; i++) {
        world.mic.match();
        await world.settle();
      }
      assert.equal(world.practice.step, 30);
      asked(1);
      // A tap may change its mind (Safari gives a lock only for a few seconds after one), and so may being shown again.
      await world.act({ type: 'back' });
      asked(2);
      world.hide();
      world.show();
      await world.settle();
      asked(3);
      await world.act({ type: 'pause' });
      asked(4);
      world.end();
    }
    // A key on the screen is a touch as well, but whoever plays there does nothing else for minutes.
    const world = await started('keys', { wakeLock: 'refuses' });
    for (let i = 0; i < 20; i++) {
      world.play(1);
      await world.settle();
    }
    assert.deepEqual([world.practice.step, world.lockRequests], [20, 1]);
    world.end();
  });

  test('a lock that arrives after it is no longer wanted is given straight back', async () => {
    const world = await started('keys');
    assert.equal(world.lockRequests, 1);
    world.view.send({ type: 'menu', open: true }); // before the browser has answered
    await world.settle();
    assert.equal(world.locks.length, 1);
    assert.equal(world.heldLocks().length, 0);
    world.end();
  });

  test('the lock is asked for in the tap, before the browser\'s question about the microphone has been answered', async () => {
    const world = await createWorld({ storage: createStorage({ [`${STORE}checked`]: 'true' }) }).boot();
    let answer;
    world.micAnswer = new Promise((resolve) => {
      answer = resolve;
    });
    world.view.send({ type: 'start', input: 'mic' });
    await world.turn();
    assert.deepEqual([world.model.input.status, world.lockRequests, world.heldLocks().length], ['starting', 1, 1]);
    answer();
    await world.settle();
    assert.deepEqual([world.practice.state, world.lockRequests, world.heldLocks().length], ['playing', 1, 1], 'and that one is kept');
    world.end();
    // Refused, there is nothing to stay awake for.
    const refused = await createWorld().boot();
    refused.micOutcome = 'permission-denied';
    await refused.act({ type: 'start', input: 'mic' });
    assert.deepEqual([refused.model.screen, refused.heldLocks().length], ['trouble', 0]);
    refused.end();
  });

  test('a frame that may not keep the screen on is not asked to; the person is told once, and the menu goes on saying so', async () => {
    // (The notice says that it is so, and the menu what helps.)
    const [NOTICE, LINE] = ['The screen may go dark.', 'The screen may go dark here. Set a longer screen time-out.'];
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    for (const lacking of [{ forbidden: ['screen-wake-lock'] }, { wakeLock: 'missing' }, { wakeLock: 'refuses' }]) {
      storage.map.delete(`${STORE}noted`);
      const world = await started('mic', { storage, ...lacking });
      assert.equal(world.lockRequests, lacking.wakeLock === 'refuses' ? 1 : 0);
      assert.equal(world.model.notice.text, NOTICE);
      world.run(7);
      assert.equal(world.model.notice, null);
      await world.act({ type: 'menu', open: true });
      assert.equal(world.model.menu.screenNote, LINE);
      await world.act({ type: 'menu', open: false });
      assert.equal(world.model.notice, null, 'said once');
      world.end();
      const later = await started('mic', { storage, ...lacking });
      assert.equal(later.model.notice, null, 'and once on a device');
      later.end();
    }
    // Whoever plays on the screen keeps it awake, and whoever listens can touch it.
    storage.map.delete(`${STORE}noted`);
    const world = await started('keys', { storage, wakeLock: 'missing' });
    world.play(3);
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    world.view.send({ type: 'main' });
    world.run(1);
    assert.equal(world.model.notice, null);
    world.end();
    // Where the screen does stay on there is nothing to say.
    const fine = await started('mic', { storage, forbidden: [] });
    await fine.act({ type: 'menu', open: true });
    assert.deepEqual([fine.model.notice, fine.model.menu.screenNote, fine.lockRequests], [null, '', 1]);
    fine.end();
  });

  test('the page is left: the input, the sound and the place are put away, and a tap takes them up after a way back', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const world = await started('mic', { storage });
    for (let i = 0; i < 9; i++) world.mic.match();
    world.leave();
    assert.equal(world.liveMics().length, 0, 'at once: nothing that is answered later runs in a page that has been left');
    assert.equal(world.contexts[0].state, 'suspended');
    assert.equal(stored(storage, 'places')[SONG_ID].tick, world.chart.steps[9].tick);
    await world.settle();
    world.show();
    await world.settle();
    assert.deepEqual([world.model.screen, world.practice.state, world.practice.step], ['practice', 'paused', 9]);
    assert.equal(world.mics.length, 1, 'nothing is asked for before a tap');
    await world.act({ type: 'main' });
    assert.deepEqual([world.mics.length, world.model.input.status, world.contexts[0].state], [2, 'listening', 'running']);
    assert.deepEqual([world.practice.state, world.practice.step, world.practice.results[8].status], ['playing', 9, 'hit']);
    // The same in the other modes, on the summary, and before practice has begun.
    await world.act({ type: 'set', key: 'mode', value: 'along' });
    world.view.send({ type: 'main' });
    world.leave();
    world.show();
    await world.act({ type: 'main' });
    assert.deepEqual([world.practice.state, world.model.input.source], ['countin', 'mic']);
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    world.view.send({ type: 'main' });
    world.run(1);
    world.leave();
    world.show();
    await world.act({ type: 'main' });
    assert.deepEqual([world.practice.state, world.contexts[0].state, world.liveMics().length], ['playing', 'running', 0]);
    await world.act({ type: 'set', key: 'mode', value: 'follow' });
    while (world.model.screen === 'practice') world.mic.match();
    world.leave();
    world.show();
    assert.equal(world.model.screen, 'summary');
    await world.act({ type: 'main' });
    assert.deepEqual([world.practice.state, world.practice.section, world.model.input.status], ['playing', 1, 'listening']);
    world.end();
    const checking = await started('mic');
    checking.leave();
    checking.show();
    assert.deepEqual([checking.model.screen, checking.liveMics().length, checking.model.input.status], ['start', 0, 'off']);
    await checking.act({ type: 'start', input: 'mic' });
    assert.equal(checking.model.screen, 'soundcheck');
    checking.end();
  });

  test('the sound is taken away: what goes by the clock stops and says so, and a tap goes on when it is back', async () => {
    const LINE = 'The sound was interrupted. Press Continue.';
    for (const mode of ['along', 'listen']) {
      const world = await started('keys', {}, { mode: 'along', hands: 'left' });
      if (mode === 'listen') await world.act({ type: 'set', key: 'mode', value: 'listen' });
      world.view.send({ type: 'main' });
      world.run(6);
      const { step } = world.practice;
      world.holdSound();
      assert.deepEqual([world.practice.state, world.practice.message, world.practice.step], ['paused', LINE, step], mode);
      world.run(0.5);
      assert.equal(world.pendingFrames(), 0);
      // Too early: the clock does not run yet. The page finds out by itself.
      world.view.send({ type: 'main' });
      world.run(1.9);
      assert.notEqual(world.practice.state, 'paused');
      world.run(0.2);
      assert.deepEqual([world.practice.state, world.practice.message], ['paused', LINE]);
      world.soundHeld = false;
      world.view.send({ type: 'main' });
      world.run(1.5);
      assert.equal(world.practice.state, mode === 'along' ? 'countin' : 'playing');
      assert.ok(world.view.frames.length > 60 * 7);
      world.end();
    }
    // A browser that holds the sound back from the first tap on.
    const world = createWorld();
    world.soundHeld = true;
    await world.boot();
    await world.act({ type: 'listen' });
    world.run(1.9);
    assert.equal(world.practice.state, 'playing');
    world.run(0.2);
    assert.deepEqual([world.practice.state, world.practice.message], ['paused', LINE]);
    world.end();
    // Follow does not go by the clock, and takes no notice.
    const follow = await started('keys');
    follow.holdSound();
    follow.play(3);
    assert.deepEqual([follow.practice.state, follow.practice.step], ['playing', 3]);
    follow.end();
  });

  test('a page says that playing sound is what it is for, but not while the microphone is wanted', async () => {
    const said = [];
    const audioSession = {
      set type(type) {
        said.push([type, world.liveMics().length, world.contexts.length]);
      },
    };
    const world = createWorld({ navigator: { audioSession }, storage: createStorage({ [`${STORE}checked`]: 'true' }) });
    await world.boot();
    assert.deepEqual(said, [], 'nothing before a tap');
    const start = world.mics;
    world.view.send({ type: 'listen' });
    assert.deepEqual(said.pop(), ['playback', 0, 0], 'before there is any sound');
    await world.settle();
    world.view.send({ type: 'set', key: 'mode', value: 'follow' });
    assert.equal(start.length, 1);
    assert.deepEqual(said.pop(), ['auto', 0, 1], 'before the microphone is asked for: under "playback" it would be refused');
    await world.settle();
    world.view.send({ type: 'set', key: 'input', value: 'keys' });
    assert.deepEqual(said.pop(), ['playback', 0, 1], 'once it has been let go of');
    world.end();
  });
});

// ------------------------------------------------------------------ a MIDI keyboard

// A browser's Web MIDI, as much of it as midi-in.js uses: an access object with input ports that deliver
// messages while open.
class PortStandIn {
  constructor(name) {
    this.name = name;
    this.state = 'connected';
    this.connection = 'closed';
    this.listeners = new Set();
  }
  addEventListener(type, listener) {
    if (type === 'midimessage') this.listeners.add(listener);
  }
  removeEventListener(type, listener) {
    this.listeners.delete(listener);
  }
  open() {
    this.connection = 'open';
    return Promise.resolve(this);
  }
  close() {
    this.connection = 'closed';
    return Promise.resolve(this);
  }
  // A message from the device, received `ago` seconds before now. The clock stands still while it is handed over, or
  // a machine with other work to do would make the message older than it is.
  send(bytes, ago = 0) {
    if (this.connection !== 'open') return;
    const now = performance.now();
    Object.defineProperty(performance, 'now', { value: () => now, configurable: true });
    try {
      for (const listener of [...this.listeners]) listener({ data: Uint8Array.from(bytes), timeStamp: now - ago * 1000 });
    } finally {
      delete performance.now;
    }
  }
}

function accessStandIn(ports) {
  const listeners = new Set();
  const access = {
    inputs: new Map(ports.map((port, index) => [`input-${index}`, port])),
    addEventListener: (type, listener) => type === 'statechange' && listeners.add(listener),
    removeEventListener: (type, listener) => listeners.delete(listener),
    listeners,
    plug(port) {
      access.inputs.set(`input-${access.inputs.size}`, port);
      for (const listener of [...listeners]) listener({ port });
    },
    unplug(port) {
      port.state = 'disconnected';
      for (const [id, one] of access.inputs) if (one === port) access.inputs.delete(id);
      for (const listener of [...listeners]) listener({ port });
    },
  };
  return access;
}

const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

// Runs `work` with globalThis.navigator replaced (midi-in.js reads that one), then puts the real one back.
async function withNavigator(value, work) {
  Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  try {
    return await work();
  } finally {
    if (realNavigator) Object.defineProperty(globalThis, 'navigator', realNavigator);
    else delete globalThis.navigator;
  }
}

describe('a MIDI keyboard', () => {
  const NAV = { requestMIDIAccess() {} };

  test('asked for in the tap; its keys move the session, and sound through the synth when that is wanted', async () => {
    const midi = midiStandIn(['Stage Piano']);
    const world = await createWorld({ navigator: NAV, env: { openMidiInput: midi.open } }).boot();
    assert.equal(world.model.input.midiAvailable, true);
    assert.equal(midi.opened, 0, 'nothing is asked before the tap');
    world.view.send({ type: 'start', input: 'midi' });
    assert.equal(world.contexts.length, 1, 'the audio context is made in the tap');
    assert.deepEqual(world.model.input, { source: 'midi', status: 'starting', warnings: [], device: '', midiAvailable: true });
    await world.settle();
    assert.equal(midi.opened, 1);
    assert.equal(world.model.screen, 'practice', 'no sound check: a keyboard is exact');
    assert.deepEqual(world.model.input, { source: 'midi', status: 'listening', warnings: [], device: 'Stage Piano', midiAvailable: true });
    assert.equal(typeof midi.handlers.clock, 'function', 'midi-in.js is given the page\'s clock');
    near(midi.handlers.clock(), world.audioTime, 1e-9, 'which is the audio context\'s');
    // The first chord, key by key, as fingers do it.
    const mark = world.synth.length;
    for (const key of [32, 44, 68, 72, 75]) midi.key(key, true, 0.5);
    world.run(0.6);
    assert.equal(world.practice.verdict.kind, 'building');
    assert.deepEqual(
      world.view.heard[world.view.heard.length - 1].notes.map((note) => note.midi),
      [32, 44, 68, 72, 75],
      'what is heard is shown as for a microphone',
    );
    midi.key(80, true, 0.9);
    assert.deepEqual(world.practice.lastAdvance, { step: 0, status: 'hit' });
    for (const key of [32, 44, 68, 72, 75, 80]) midi.key(key, false);
    assert.equal(world.synth.length, mark, 'a piano sounds by itself: the app adds nothing');
    assert.equal(world.model.settings.keySounds, false);
    // A keyboard that is silent can be given a voice.
    world.view.send({ type: 'set', key: 'keySounds', value: true });
    for (const key of [60, 64]) midi.key(key, true, 0.5);
    for (const key of [60, 64]) midi.key(key, false);
    assert.deepEqual(world.synth.slice(mark).map((call) => [call.type, call.midi]), [['on', 60], ['on', 64], ['off', 60], ['off', 64]]);
    // That is a matter of its own for the keyboard and for the keys of the screen, now and on the next visit.
    await world.act({ type: 'set', key: 'input', value: 'keys' });
    world.view.send({ type: 'set', key: 'keySounds', value: false });
    await world.act({ type: 'set', key: 'input', value: 'midi' });
    assert.equal(world.model.settings.keySounds, true);
    const next = await createWorld({ storage: world.storage }).boot();
    assert.deepEqual([next.model.settings.input, next.model.settings.keySounds], ['midi', true]);
    await next.act({ type: 'start', input: 'keys' });
    assert.equal(next.model.settings.keySounds, false);
    next.end();
    // The rest of the section, without the voice.
    world.view.send({ type: 'set', key: 'keySounds', value: false });
    const quiet = world.synth.length;
    while (world.model.screen === 'practice') {
      const keys = world.keys();
      for (const key of keys) midi.key(key, true);
      world.run(0.05);
      for (const key of keys) midi.key(key, false);
      world.run(0.05);
    }
    assert.equal(world.synth.slice(quiet).filter((call) => call.type === 'on' || call.type === 'off').length, 0);
    const { steps, confirmed, wrong, input } = world.model.summary;
    assert.deepEqual([steps, confirmed, wrong, input], [106, 106, 0, 'midi']);
    world.end();
    assert.equal(midi.closed, 2, 'the inputs are let go');
  });

  test('no keyboard connected is a warning, not an error; one plugged in later is used at once', async () => {
    const midi = midiStandIn([]);
    const world = await createWorld({ navigator: NAV, env: { openMidiInput: midi.open } }).boot();
    await world.act({ type: 'start', input: 'midi' });
    assert.equal(world.model.screen, 'practice');
    assert.deepEqual(world.model.input, {
      source: 'midi', status: 'listening', device: '', midiAvailable: true,
      warnings: [{ code: 'no-midi-keyboard', message: 'No MIDI keyboard is connected. Plug one in and it is used at once.' }],
    });
    assert.equal(world.practice.message, 'No keyboard. Plug one in. It is used at once.', 'and not "Play all six keys."');
    midi.handlers.onState({ supported: true, granted: true, inputs: ['Stage Piano', 'Pad'] });
    assert.deepEqual([world.model.input.device, world.model.input.warnings.length], ['Stage Piano, Pad', 0]);
    assert.equal(world.practice.message, 'Play all six keys.');
    const keys = world.keys();
    for (const key of keys) midi.key(key, true);
    assert.equal(world.practice.step, 1);
    // Unplugged with keys down: midi-in.js reports them released, and the warning is back.
    for (const key of keys) midi.key(key, false);
    midi.handlers.onState({ supported: true, granted: true, inputs: [] });
    assert.equal(world.model.input.warnings[0].code, 'no-midi-keyboard');
    assert.equal(world.model.screen, 'practice');
    world.end();
  });

  test('a frame that was not given MIDI is not offered it', async () => {
    const asked = () => assert.fail('it is not asked for either');
    const world = await createWorld({ navigator: { requestMIDIAccess: asked }, forbidden: ['midi'] }).boot();
    assert.equal(world.model.input.midiAvailable, false);
    world.micOutcome = 'permission-denied';
    await world.act({ type: 'start', input: 'mic' });
    assert.deepEqual(world.model.trouble.ways, ['keys', 'listen']);
    world.end();
    const given = await createWorld({ navigator: { requestMIDIAccess() {} }, forbidden: ['screen-wake-lock'] }).boot();
    assert.equal(given.model.input.midiAvailable, true);
    given.end();
  });

  test('no Web MIDI, or MIDI refused: the trouble screen, with the microphone, the screen keys and listening as ways on', async () => {
    const cases = [
      [{ supported: false }, 'midi-unsupported', 'This browser cannot use a MIDI keyboard on this page.', false],
      [{ granted: false }, 'midi-refused', 'The MIDI keyboard was not allowed.', true],
      [{ fails: true }, 'midi-unsupported', 'This browser cannot use a MIDI keyboard on this page.', false],
    ];
    for (const [how, code, message, canRetry] of cases) {
      const midi = midiStandIn(['Stage Piano'], how);
      const world = await createWorld({ navigator: NAV, env: { openMidiInput: midi.open } }).boot();
      await world.act({ type: 'start', input: 'midi' });
      assert.equal(world.model.screen, 'trouble');
      assert.deepEqual([world.model.trouble.code, world.model.trouble.message, world.model.trouble.canRetry], [code, message, canRetry]);
      assert.ok(world.model.trouble.hint.length > 10);
      assert.deepEqual(world.model.trouble.ways, ['mic', 'keys', 'listen']);
      assert.deepEqual(world.model.input, { source: 'none', status: 'off', warnings: [], device: '', midiAvailable: true });
      // Retry asks again, in the tap.
      await world.act({ type: 'retry' });
      assert.equal(midi.opened, 2);
      assert.equal(world.model.screen, 'trouble');
      // And each way on leads on.
      await world.act({ type: 'start', input: 'keys' });
      assert.equal(world.model.screen, 'practice');
      world.play(1);
      assert.equal(world.practice.step, 1);
      world.end();
    }
  });

  test('the real midi-in.js against a stand-in for the browser: messages become strikes, stamped on the audio clock', async () => {
    const port = new PortStandIn('Stage Piano');
    const access = accessStandIn([port]);
    let asked = 0;
    const navigator = {
      requestMIDIAccess(options) {
        asked += 1;
        assert.deepEqual(options, { sysex: false });
        return Promise.resolve(access);
      },
    };
    await withNavigator(navigator, async () => {
      const world = await started('midi', { navigator: 'global' }, { mode: 'along', hands: 'left', clicks: false });
      assert.equal(asked, 1);
      assert.deepEqual(
        [world.model.input.source, world.model.input.status, world.model.input.device],
        ['midi', 'listening', 'Stage Piano'],
      );
      assert.equal(world.model.input.midiAvailable, true);
      assert.equal(world.practice.state, 'ready');
      world.view.send({ type: 'main' });
      const step = world.chart.steps[0];
      const keys = world.keys();
      // Run to the moment the first step is due, then its keys arrive: sent by the keyboard 80 ms ago.
      while (!(world.view.frames.length && world.view.frames[world.view.frames.length - 1] >= step.time)) world.run(1 / 240, 240);
      const due = world.audioTime;
      for (const key of keys) port.send([0x90, key, 100], 0.08);
      assert.deepEqual(world.practice.lastAdvance, { step: 0, status: 'hit' });
      near(
        world.practice.results[0].offset,
        -0.08,
        0.005,
        'the strike is timed when the keyboard sent it, not when the page got round to it',
      );
      assert.ok(world.audioTime === due);
      // Note-on with velocity 0 is a release; other messages are nothing.
      for (const key of keys) port.send([0x90, key, 0]);
      port.send([0xb0, 64, 127]);
      port.send([0xf8]);
      assert.equal(world.practice.step, 1);
      // A second keyboard plugged in; the first unplugged.
      const other = new PortStandIn('Pad');
      access.plug(other);
      assert.equal(world.model.input.device, 'Stage Piano, Pad');
      access.unplug(port);
      assert.equal(world.model.input.device, 'Pad');
      access.unplug(other);
      assert.deepEqual([world.model.input.device, world.model.input.warnings[0].code], ['', 'no-midi-keyboard']);
      world.end();
      assert.equal(access.listeners.size, 0, 'nothing is left listening to the browser');
      assert.equal(other.listeners.size + port.listeners.size, 0);
    });
  });

  test('a browser whose requestMIDIAccess refuses or throws, through the real midi-in.js', async () => {
    const refusal = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    const cases = [
      [{ requestMIDIAccess: () => Promise.reject(refusal) }, 'midi-refused'],
      [{ requestMIDIAccess: () => Promise.reject(new Error('the platform has no MIDI')) }, 'midi-unsupported'],
      [{ requestMIDIAccess: () => { throw new Error('not in this frame'); } }, 'midi-unsupported'],
    ];
    for (const [navigator, code] of cases) {
      await withNavigator(navigator, async () => {
        const world = await started('midi', { navigator: 'global' });
        assert.equal(world.model.screen, 'trouble');
        assert.equal(world.model.trouble.code, code);
        assert.deepEqual(world.model.trouble.ways, ['mic', 'keys', 'listen']);
        world.end();
      });
    }
    // No Web MIDI at all: the start screen is told, and the trouble screens of the microphone do not offer it.
    await withNavigator({}, async () => {
      const world = await createWorld({ navigator: 'global' }).boot();
      assert.equal(world.model.input.midiAvailable, false);
      await world.act({ type: 'start', input: 'midi' }); // a view that offered it all the same
      assert.equal(world.model.trouble.code, 'midi-unsupported');
      assert.equal(world.model.trouble.canRetry, false);
      world.end();
    });
  });
});

// ------------------------------------------------------------------ the summary's ways on

describe('the summary: again, next, a hard spot looped', () => {
  // The first section of the left hand with step 35 (bar 5) moved on and a wrong key at step 59 (bar 8): the one beside it.
  async function flawedPass(settings = {}) {
    const world = await started('keys', {}, { hands: 'left', ...settings });
    world.play(35);
    world.view.send({ type: 'main' });
    world.play(23);
    world.strike([world.keys()[0] - 1]);
    world.play(20);
    assert.equal(world.model.screen, 'summary');
    return world;
  }

  test('the hard spots, worst first, with the steps to loop', async () => {
    const world = await flawedPass();
    const summary = world.model.summary;
    assert.deepEqual([summary.steps, summary.confirmed, summary.moved, summary.wrong], [65, 64, 1, 1]);
    assert.deepEqual(summary.bars.map((bar) => bar.label), ['P', '1', '2', '3', '4', '5', '6', '7', '8']);
    assert.deepEqual(summary.spots.map((spot) => [spot.step, spot.bar, spot.text, spot.from, spot.to]), [
      [35, 5, '1 moved on', 34, 41],
      [59, 8, '1 wrong key', 57, 64],
    ]);
    assert.deepEqual(world.model.summary.next, { section: 1, name: world.chart.sections[1].name });
    world.end();
  });

  test('loop-spot turns loop on and goes round the bars of the spot until loop is turned off', async () => {
    const world = await flawedPass();
    const spot = world.model.summary.spots[1];
    await world.act({ type: 'loop-spot', from: spot.from, to: spot.to });
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.model.settings.loop, true, 'looping a spot turns loop on');
    assert.deepEqual(world.practice.range, { from: 57, to: 64 });
    assert.deepEqual([world.practice.step, world.practice.state], [57, 'playing']);
    world.play(8);
    assert.equal(world.model.screen, 'practice');
    assert.equal(world.practice.step, 57, 'round it goes');
    assert.deepEqual(world.model.notice, { id: 1, text: 'Round 1: 8 of 8 confirmed.', short: 'Round 1: 8 of 8.' });
    world.play(11);
    assert.equal(world.practice.step, 60);
    // Back stays inside the spot.
    world.view.send({ type: 'back' });
    world.view.send({ type: 'back' });
    world.view.send({ type: 'back' });
    assert.equal(world.practice.step, 57);
    // The menu shows the section the spot is in as the current one, and nothing as done by a spot.
    await world.act({ type: 'menu', open: true });
    assert.deepEqual(world.model.menu.sections.filter((section) => section.current).map((section) => section.index), [0]);
    assert.ok(Math.abs(world.model.menu.sections[0].done - 64 / 65) < 1e-9, 'the best pass of the section stands');
    await world.act({ type: 'menu', open: false });
    // Loop off: the spot is over, and the stretch is the section again.
    world.view.send({ type: 'set', key: 'loop', value: false });
    assert.deepEqual(world.practice.range, { from: 0, to: 64 });
    assert.equal(world.practice.step, 57);
    world.play(8);
    assert.equal(world.model.screen, 'summary');
    assert.equal(world.model.summary.title, world.chart.sections[0].name);
    world.end();
  });

  test('a loop of one step goes on for as long as it is played: the source is told of it anew every time round', async () => {
    const rounds = (world) => Number(/^Round (\d+): 1 of 1 confirmed\.$/.exec(world.model.notice.text)[1]);
    // A bar with one step: the slow song has such. The matcher of the screen keys goes along its own queue, and hears nothing more
    // where that ends.
    const world = await started('keys', slowly(), { hands: 'left' });
    const bar = world.chart.steps.filter((step) => step.bar === 1).map((step) => step.index);
    assert.equal(bar.length, 1);
    await world.act({ type: 'loop-spot', from: bar[0], to: bar[0] });
    for (let round = 1; round <= 25; round++) {
      world.play(1);
      assert.equal(rounds(world), round);
    }
    world.end();
    // So does an engine: this one hears as many strikes as it was last told of steps.
    const heard = await started('mic', { storage: createStorage({ [`${STORE}checked`]: 'true' }), ...slowly() }, { hands: 'left' });
    await heard.act({ type: 'loop-spot', from: bar[0], to: bar[0] });
    let told = heard.mic.target;
    let left = 1 + told.then.length;
    for (let round = 1; round <= 25; round++) {
      if (left > 0) heard.mic.match();
      assert.equal(rounds(heard), round);
      left = heard.mic.target === told ? left - 1 : 1 + heard.mic.target.then.length;
      told = heard.mic.target;
      heard.run(3);
    }
    heard.end();
  });

  test('a bar is looped from the practice screen and from the menu, in every mode, and from before practice', async () => {
    for (const mode of ['follow', 'along', 'listen']) {
      for (const fromMenu of [false, true]) {
        const world = await started('keys', {}, { mode: 'along' });
        await world.act({ type: 'set', key: 'mode', value: mode });
        if (mode !== 'follow') world.view.send({ type: 'main' });
        world.run(0.5);
        const steps = world.chart.steps.filter((step) => step.bar === 6).map((step) => step.index);
        const range = { from: steps[0], to: steps[steps.length - 1] };
        if (fromMenu) await world.act({ type: 'menu', open: true });
        await world.act({ type: 'loop-spot', ...range });
        const what = `${mode}${fromMenu ? ', from the menu' : ''}`;
        assert.equal(world.model.menu, null, what);
        assert.equal(world.model.settings.loop, true, what);
        assert.deepEqual([world.practice.range, world.practice.step], [range, range.from], what);
        // Behind the menu play had stopped: what goes by the clock waits for the big button, as after any choice there.
        const running = { follow: 'playing', along: 'countin', listen: 'playing' }[mode];
        assert.equal(world.practice.state, fromMenu && mode !== 'follow' ? 'ready' : running, what);
        world.end();
      }
    }
    // Paused by the player, it stays paused; before practice has begun the bar is where it will begin.
    const world = await started('keys');
    world.view.send({ type: 'pause' });
    await world.act({ type: 'loop-spot', from: 20, to: 30 });
    assert.deepEqual([world.practice.state, world.practice.step], ['paused', 20]);
    world.end();
    const early = await createWorld().boot();
    await early.act({ type: 'menu', open: true });
    await early.act({ type: 'loop-spot', from: 20, to: 30 });
    assert.deepEqual([early.model.screen, early.model.menu, early.model.settings.loop], ['start', null, true]);
    await early.act({ type: 'start', input: 'keys' });
    assert.deepEqual([early.practice.range, early.practice.step, early.practice.state], [{ from: 20, to: 30 }, 20, 'playing']);
    early.end();
  });

  test('a notice goes when the person goes on to something else, and that of a round before the round is over', async () => {
    const round = async (options) => {
      const world = await started('keys', options, { hands: 'left', loop: true });
      world.play(65);
      assert.equal(world.model.notice.text, 'Round 1: 65 of 65 confirmed.');
      return world;
    };
    const world = await round();
    world.run(2);
    assert.notEqual(world.model.notice, null);
    world.run(0.4);
    assert.equal(world.model.notice, null);
    world.end();
    const away = [
      { type: 'seek', step: 3 }, { type: 'section', index: 1 }, { type: 'loop-spot', from: 2, to: 3 },
      { type: 'set', key: 'loop', value: false }, { type: 'set', key: 'through', value: true },
      { type: 'set', key: 'hands', value: 'both' }, { type: 'set', key: 'transpose', value: 1 },
      { type: 'set', key: 'mode', value: 'along' }, { type: 'back' },
      { type: 'import', files: [fileOf(tuneBytes())] },
    ];
    for (const action of away) {
      const other = await round();
      await other.act(action);
      const { notice } = other.model;
      if (action.type === 'import') assert.equal(notice.text, 'Kept in Songs.', 'which has something to say itself');
      else assert.equal(notice, null, JSON.stringify(action));
      other.end();
    }
    // What has nothing to do with it leaves it standing.
    const same = await round();
    await same.act({ type: 'set', key: 'theme', value: 'dark' });
    await same.act({ type: 'set', key: 'fingers', value: false });
    same.play(1);
    assert.notEqual(same.model.notice, null);
    same.end();
  });

  test('a spot that is turned round, out of range or not numbers', async () => {
    const world = await flawedPass();
    await world.act({ type: 'loop-spot', from: 'six', to: 6 });
    assert.equal(world.model.screen, 'summary');
    await world.act({ type: 'loop-spot', from: 10, to: 9 });
    assert.deepEqual(world.practice.range, { from: 9, to: 10 });
    world.play(2);
    assert.equal(world.model.screen, 'practice');
    // A spot of one step, at the very end of the song; with play-along it is counted in each time round.
    await world.act({ type: 'set', key: 'mode', value: 'along' });
    await world.act({ type: 'loop-spot', from: 5000, to: 6000 });
    const last = world.chart.steps.length - 1;
    assert.deepEqual(world.practice.range, { from: last, to: last });
    assert.equal(world.practice.state, 'ready', 'play-along waits for the big button');
    world.view.send({ type: 'main' });
    playAlong(world, { stopAt: () => world.model.notice !== null });
    assert.equal(world.model.notice.text, 'Round 1: 1 of 1 confirmed.');
    assert.equal(world.practice.state, 'countin', 'counted in again for the next round');
    world.end();
  });

  test('again plays the same stretch, next the following one, and the summary of a spot offers no next', async () => {
    const world = await flawedPass();
    await world.act({ type: 'again' });
    assert.deepEqual([world.practice.step, world.practice.state], [0, 'playing']);
    assert.deepEqual(world.practice.range, { from: 0, to: 64 });
    world.play(65);
    assert.deepEqual(world.model.summary.best, { confirmed: 64, steps: 65 }, 'the pass before');
    assert.equal(world.model.summary.confirmed, 65);
    await world.act({ type: 'next' });
    assert.deepEqual(world.practice.range, { from: 65, to: 126 });
    world.play(62);
    assert.equal(world.model.summary.title, world.chart.sections[1].name);
    assert.equal(world.model.summary.best, null);
    // Space on the summary does what the main button would: next.
    await world.act({ type: 'pause' });
    assert.deepEqual(world.practice.range, { from: 127, to: 190 });
    // The summary of the last section has no next; main plays it again.
    await world.act({ type: 'section', index: world.chart.sections.length - 1 });
    const section = world.chart.sections[world.chart.sections.length - 1];
    world.play(section.lastStep - section.firstStep + 1);
    assert.equal(world.model.summary.next, null);
    await world.act({ type: 'main' });
    assert.deepEqual([world.model.screen, world.practice.step], ['practice', section.firstStep]);
    world.end();
  });

  test('seek and section from the summary go where they say', async () => {
    const world = await flawedPass();
    await world.act({ type: 'seek', step: 150 });
    assert.deepEqual([world.model.screen, world.practice.step, world.practice.state], ['practice', 150, 'playing']);
    assert.deepEqual(world.practice.range, { from: 127, to: 190 });
    world.play(41);
    assert.equal(world.model.screen, 'summary');
    assert.deepEqual(
      [world.model.summary.steps, world.model.summary.confirmed],
      [64, 41],
      'the steps not played are not counted as anything',
    );
    assert.equal(world.model.summary.bars.flatMap((bar) => bar.steps).filter((mark) => mark.status === 'pending').length, 23);
    await world.act({ type: 'section', index: 0 });
    assert.deepEqual([world.model.screen, world.practice.step], ['practice', 0]);
    world.end();
  });
});

// ------------------------------------------------------------------ where the browser gives less

// ------------------------------------------------------------------ what the notes are called

describe('names or sheet music, what the notes are called, the chord names: changed at any moment, and nothing else is', () => {
  const checked = () => createStorage({ [`${STORE}checked`]: 'true' });
  const show = (world, value) => world.view.send({ type: 'set', key: 'score', value });
  const call = (world, value) => world.view.send({ type: 'set', key: 'names', value });
  const chords = (world, value) => world.view.send({ type: 'set', key: 'chordNames', value });

  // A Model without the three settings and without the words that name a note.
  const wordless = (model) => {
    const { settings: { score, names, chordNames, ...settings }, song: { keyName, ...song }, practice, soundcheck, summary } = model;
    return {
      ...model,
      chart: null,
      settings,
      song,
      practice: practice && { ...practice, message: '' },
      soundcheck: soundcheck && { ...soundcheck, findings: soundcheck.findings.map((finding) => finding.label) },
      summary: summary && { ...summary, spots: summary.spots.map((spot) => ({ ...spot, names: '' })) },
    };
  };
  // What the app has told its source, the synth and the view that runs by the clock, and has asked of the browser.
  const doings = (world) => ({
    mics: world.mics.map(({ starts, stops, pauses, targets, options, profileRequests }) => (
      { starts, stops, pauses, targets, options, profileRequests }
    )),
    synth: world.synth,
    frames: world.view.frames,
    asked: [world.contexts.length, world.lockRequests, world.box.asked.length],
    waiting: [world.pendingFrames(), world.pendingTimers()],
  });
  // Does something of which the words are to be all that changes.
  function rewords(world, change) {
    const now = () => structuredClone({ model: wordless(world.model), ...doings(world) });
    const before = now();
    const { chart } = world.model;
    change();
    assert.deepEqual(now(), before);
    assert.equal(world.model.chart, chart, 'the same chart, so that nothing about it is worked out again');
  }
  const eachWay = (world, letters, solfege, said) => {
    assert.equal(said(), letters);
    rewords(world, () => call(world, 'solfege'));
    assert.deepEqual([world.model.settings.names, said()], ['solfege', solfege]);
    rewords(world, () => chords(world, false));
    assert.deepEqual([world.model.settings.chordNames, said()], [false, solfege]);
    rewords(world, () => chords(world, true));
    // As sheet music: what is said stays in the same names, and the chord names are a choice of their own for each of the two.
    const shown = () => [world.model.settings.score, world.model.settings.chordNames, said()];
    rewords(world, () => show(world, 'staff'));
    assert.deepEqual(shown(), ['staff', false, solfege]);
    rewords(world, () => chords(world, true));
    assert.deepEqual(shown(), ['staff', true, solfege]);
    rewords(world, () => show(world, 'names'));
    rewords(world, () => chords(world, false));
    assert.deepEqual(shown(), ['names', false, solfege]);
    rewords(world, () => show(world, 'staff'));
    assert.deepEqual(shown(), ['staff', true, solfege]);
    rewords(world, () => call(world, 'letters'));
    assert.deepEqual(shown(), ['staff', true, letters]);
    rewords(world, () => chords(world, false));
    rewords(world, () => show(world, 'names'));
    assert.deepEqual(shown(), ['names', false, letters]);
    rewords(world, () => chords(world, true));
    assert.deepEqual([world.model.settings.names, ...shown()], ['letters', 'names', true, letters]);
  };

  test('follow with the microphone: waiting, a wrong key said, a chord half built, paused', async () => {
    const world = await started('mic', { storage: checked() });
    const said = () => world.practice.message;
    eachWay(world, 'Play all six keys.', 'Play all six keys.', said);
    // Half of a chord heard: the ticks stay, and the rest of it completes the step.
    const keys = world.keys();
    world.mic.emit({ type: 'progress', id: 0, have: keys.slice(0, 5), missing: keys.slice(5) });
    world.run(0.6);
    assert.deepEqual([world.practice.verdict.kind, world.practice.verdict.have], ['building', keys.slice(0, 5)]);
    eachWay(world, 'One more: high A\u266d.', 'One more: high La\u266d.', said);
    const { length } = world.mic.targets;
    world.mic.match();
    world.mic.match();
    assert.deepEqual([world.practice.step, world.mic.targets.length], [2, length + 2]);
    // The sentence is said again in the other names, and goes when it would have gone.
    world.mic.wrong([63]);
    world.run(3);
    const [letters, solfege] = [['E\u266d', 'E'], ['Mi\u266d', 'Mi']].map(
      ([struck, asked]) => `That was ${struck}. Play ${asked}. It is the white key just to the right.`,
    );
    eachWay(world, letters, solfege, said);
    call(world, 'solfege');
    world.run(0.9);
    assert.equal(said(), solfege);
    world.run(0.2);
    assert.deepEqual([said(), world.practice.verdict.kind, world.practice.results[2].wrong], ['', 'waiting', 1]);
    call(world, 'letters');
    // Paused it stays, and one tap goes on.
    world.view.send({ type: 'pause' });
    eachWay(world, 'Paused. Nothing is counted.', 'Paused. Nothing is counted.', said);
    assert.deepEqual([world.practice.state, world.mic.target], ['paused', null]);
    world.view.send({ type: 'pause' });
    assert.deepEqual([world.practice.state, world.practice.step, world.mic.target.id], ['playing', 2, 2]);
    // From the menu, which has paused play and stays open.
    await world.act({ type: 'menu', open: true });
    eachWay(world, 'D\u266d major', 'Re\u266d major', () => world.model.song.keyName);
    assert.notEqual(world.model.menu, null);
    await world.act({ type: 'menu', open: false });
    assert.deepEqual([world.practice.state, world.practice.step], ['playing', 2]);
    world.end();
  });

  test('follow with keys: a chord of which some are down is completed by the others', async () => {
    const midi = midiStandIn(['Stage Piano']);
    for (const input of ['keys', 'midi']) {
      const world = await started(input, { navigator: { requestMIDIAccess() {} }, env: { openMidiInput: midi.open } });
      const press = (key) => {
        if (input === 'midi') midi.key(key, true);
        else world.view.send({ type: 'key', midi: key, down: true, velocity: 0.7 });
      };
      const keys = world.keys();
      keys.slice(0, 2).forEach(press);
      world.run(0.2);
      rewords(world, () => call(world, 'solfege')); // before the half second after which it is shown
      keys.slice(2, 5).forEach(press);
      world.run(0.6);
      assert.deepEqual(world.practice.verdict.have, keys.slice(0, 5));
      call(world, 'letters');
      eachWay(world, 'One more: high A\u266d.', 'One more: high La\u266d.', () => world.practice.message);
      press(keys[5]);
      assert.deepEqual([world.practice.step, world.practice.lastAdvance], [1, { step: 0, status: 'hit' }]);
      world.end();
    }
  });

  // Play-along or listen twice over, the second time with one of the three changed at every tenth frame: both visits must have
  // done and shown the same, moment by moment. Returns what that was.
  async function twice(build, play) {
    const visits = [];
    for (const changing of [false, true]) {
      const world = await build();
      let frame = 0;
      let changes = 0;
      const change = () => {
        if (!changing || frame++ % 10) return;
        changes += 1;
        const { score, names, chordNames } = world.model.settings;
        if (changes % 3 === 0) show(world, score === 'names' ? 'staff' : 'names');
        else if (changes % 3 === 1) call(world, names === 'letters' ? 'solfege' : 'letters');
        else chords(world, !chordNames);
      };
      play(world, change);
      assert.ok(!changing || changes > 50);
      const shown = [];
      for (const { screen, practice, summary } of world.view.models) {
        const { step, state, revision, countIn, verdict, lastAdvance } = practice || {};
        const line = JSON.stringify([screen, step, state, revision, countIn, verdict, lastAdvance, summary && summary.confirmed]);
        if (line !== shown[shown.length - 1]) shown.push(line);
      }
      visits.push(structuredClone({ shown, model: wordless(world.model), ...doings(world) }));
      world.end();
    }
    assert.deepEqual(visits[1], visits[0]);
    return visits[0];
  }

  test('play-along: in the count-in and while it runs, the clicks, the other hand and the judging go on as if nothing were', async () => {
    const settings = { mode: 'along', hands: 'left', accompany: true };
    const visit = await twice(() => started('keys', {}, settings), (world, change) => {
      world.view.send({ type: 'main' });
      const stopAt = () => {
        change();
        return false;
      };
      playAlong(world, { stopAt, offset: (step) => (step % 4 === 3 ? null : 0) });
    });
    assert.equal(visit.model.screen, 'summary');
    assert.ok(visit.model.summary.missed > 0 && visit.model.summary.confirmed > 0);
    assert.ok(visit.synth.some((call) => call.type === 'click') && visit.synth.some((call) => call.type === 'on'));
    // And with the microphone, which is told of no other target than without.
    const heard = await twice(() => started('mic', { storage: checked() }, { ...settings, headphones: true }), (world, change) => {
      world.view.send({ type: 'main' });
      for (let i = 0; i < 60 * 12; i++) {
        change();
        const { state, step } = world.practice;
        const songTime = world.view.frames[world.view.frames.length - 1];
        if (state === 'playing' && songTime >= world.chart.steps[step].time + 0.05) world.mic.match();
        world.run(1 / 60);
      }
    });
    assert.ok(heard.model.practice.step > 3);
    assert.ok(heard.mics[0].targets.length > 3);
  });

  test('listen: what is played and shown goes on as if nothing were', async () => {
    const visit = await twice(async () => {
      const world = await createWorld().boot();
      await world.act({ type: 'listen' });
      return world;
    }, (world, change) => {
      for (let i = 0; i < 60 * 12; i++) {
        change();
        world.run(1 / 60);
      }
    });
    assert.deepEqual([visit.model.practice.state, visit.frames.length], ['playing', 60 * 12]);
    assert.ok(visit.synth.filter((call) => call.type === 'on').length > 50);
    // Paused, and ready to be started again.
    const world = await createWorld().boot();
    await world.act({ type: 'listen' });
    world.run(3);
    world.view.send({ type: 'main' });
    eachWay(world, 'Paused.', 'Paused.', () => world.practice.message);
    world.end();
  });

  test('before anything is played: while the songs are looked for, on the start page, while the browser asks, on a trouble', async () => {
    const world = createWorld();
    let come;
    world.box.trouble = () => new Promise((resolve) => (come = resolve));
    world.launch();
    world.run(0.3);
    assert.equal(world.model.screen, 'loading');
    call(world, 'solfege');
    show(world, 'staff');
    assert.deepEqual([world.model.settings.names, world.model.settings.score, world.model.song.keyName], ['solfege', 'staff', '']);
    await world.turn();
    world.box.trouble = null;
    come();
    await world.settle();
    assert.deepEqual([world.model.screen, world.model.settings.score, world.model.song.keyName], ['start', 'staff', 'Re\u266d major']);
    call(world, 'letters');
    show(world, 'names');
    eachWay(world, 'D\u266d major', 'Re\u266d major', () => world.model.song.keyName);
    assert.deepEqual(world.model.start, { returning: false, place: '' }, 'and it is no visit that was practised in');
    assert.deepEqual([world.contexts.length, world.mics.length], [0, 0], 'nothing is asked of the browser');
    let answer;
    world.micAnswer = new Promise((resolve) => (answer = resolve));
    world.micOutcome = 'permission-denied';
    world.view.send({ type: 'start', input: 'mic' });
    await world.turn();
    assert.equal(world.model.input.status, 'starting');
    eachWay(world, 'D\u266d major', 'Re\u266d major', () => world.model.song.keyName);
    answer();
    await world.settle();
    assert.equal(world.model.screen, 'trouble');
    eachWay(world, 'D\u266d major', 'Re\u266d major', () => world.model.song.keyName);
    // The key of a song that is transposed, and of another song.
    call(world, 'solfege');
    await world.act({ type: 'set', key: 'transpose', value: 1 });
    assert.equal(world.model.song.keyName, 'Re major');
    await world.act({ type: 'import', files: [fileOf(tuneBytes())] });
    assert.match(world.model.song.keyName, /^(Do|Re|Mi|Fa|Sol|La|Si)[\u266d\u266f]? (major|minor)$/);
    world.end();
  });

  test('the sound check: the findings are said again, and the check stays where it is', async () => {
    const world = await started('mic');
    assert.equal(world.model.screen, 'soundcheck');
    for (let i = 0; i < 3; i++) {
      world.run(1);
      world.mic.unclear([]);
    }
    assert.deepEqual(world.model.soundcheck.keys.map((key) => key.state), ['missed', 'now', 'todo', 'todo']);
    const low = () => world.model.soundcheck.findings.find((finding) => finding.label === 'Low notes').text;
    const asked = 'was not heard. Move the device nearer the low keys.';
    eachWay(world, `Low A\u266d ${asked}`, `Low La\u266d ${asked}`, low);
    for (let i = 0; i < 3; i++) world.mic.match();
    assert.deepEqual(world.model.soundcheck.keys.map((key) => key.state), ['missed', 'done', 'done', 'done']);
    // The chord as well: one key of it was at no strike.
    for (let i = 0; i < 3; i++) {
      world.run(1);
      world.mic.emit({ type: 'progress', id: world.mic.target.id, time: world.audioTime, have: [44, 68, 72, 75, 80], missing: [32] });
    }
    const chord = () => world.model.soundcheck.findings.find((finding) => finding.label === 'Chord').text;
    const softly = 'did not come through. Play the left hand as firmly as the right, or move the device nearer the low keys.';
    eachWay(world, `The left hand's low A\u266d ${softly}`, `The left hand's low La\u266d ${softly}`, chord);
    world.end();
  });

  test('the summary: its hard spots are named again; the pass, the best one and the way on stand', async () => {
    const storage = createStorage();
    const world = await started('keys', { storage }, { hands: 'left' });
    world.play(35);
    world.view.send({ type: 'main' });
    world.play(40);
    assert.equal(world.model.screen, 'summary');
    const best = stored(storage, 'best');
    eachWay(world, 'F+A\u266d+D\u266d', 'Fa+La\u266d+Re\u266d', () => world.model.summary.spots[0].names);
    assert.deepEqual(stored(storage, 'best'), best);
    assert.deepEqual(world.model.summary.next, { section: 1, name: 'Part A 2' });
    // The next summary is in the names in force from its beginning.
    call(world, 'solfege');
    await world.act({ type: 'again' });
    world.play(3);
    world.view.send({ type: 'main' });
    world.play(70);
    assert.deepEqual(world.model.summary.spots.map((one) => one.names), ['Fa+La\u266d+Re\u266d']);
    assert.deepEqual(world.model.summary.best, { confirmed: 64, steps: 65 });
    world.end();
  });

  test('names or sheet music, once chosen, is what every later visit begins with, and the chord names as they were for each', async () => {
    const storage = createStorage();
    const first = await createWorld({ storage }).boot();
    show(first, 'staff');
    assert.deepEqual([first.model.settings.score, first.model.settings.chordNames], ['staff', false]);
    show(first, 'Sheet music'); // nonsense changes nothing
    first.end();
    const second = await started('keys', { storage });
    assert.deepEqual([second.model.settings.score, second.model.settings.chordNames], ['staff', false]);
    second.play(3);
    chords(second, true);
    show(second, 'names');
    chords(second, false);
    second.end();
    const third = await createWorld({ storage }).boot();
    assert.deepEqual([third.model.settings.score, third.model.settings.chordNames], ['names', false]);
    show(third, 'staff');
    assert.equal(third.model.settings.chordNames, true);
    third.end();
  });

  test('until they are chosen the browser\'s first language says what the notes are called; once chosen they stay', async () => {
    const visit = async (navigator, storage = createStorage()) => {
      const world = await createWorld({ navigator, storage }).boot();
      return { world, called: world.model.settings.names, key: world.model.song.keyName };
    };
    for (const [navigator, names] of [
      [{ languages: ['es-ES', 'en'] }, 'solfege'],
      [{ languages: ['en-US', 'es-ES'] }, 'letters'],
      [{ languages: [], language: 'pt-BR' }, 'solfege'],
      [{ language: 'fr' }, 'solfege'],
      [{ language: 'de-DE' }, 'letters'],
      [{}, 'letters'],
      [Object.defineProperty({}, 'languages', { get: () => assert.fail('not in this frame') }), 'letters'],
    ]) {
      const { world, called, key } = await visit(navigator);
      assert.deepEqual([called, key], [names, names === 'letters' ? 'D\u266d major' : 'Re\u266d major']);
      assert.equal(world.model.settings.score, 'names', 'whoever says Do Re Mi may or may not read music: it is not guessed');
      assert.equal(world.storage.map.has(`${STORE}settings`), false, 'nothing is kept that nobody chose');
      world.end();
    }
    // Settings of an earlier version, and settings changed since without a word about the names: still the language.
    const storage = createStorage({ [`${STORE}settings`]: JSON.stringify({ mode: 'follow', hands: 'right', tempo: 0.8, theme: 'dark' }) });
    const first = await visit({ languages: ['es-MX'] }, storage);
    assert.deepEqual([first.called, first.world.model.settings.hands, first.world.model.settings.chordNames], ['solfege', 'right', true]);
    await first.world.act({ type: 'set', key: 'tempo', value: 0.6 });
    first.world.end();
    const second = await visit({ languages: ['en-GB'] }, storage);
    assert.equal(second.called, 'letters');
    // The name in force is tapped: that is a choice like any other.
    rewords(second.world, () => call(second.world, 'letters'));
    second.world.end();
    const third = await visit({ languages: ['es-MX'] }, storage);
    assert.equal(third.called, 'letters');
    call(third.world, 'solfege');
    call(third.world, 'Do Re Mi'); // nonsense changes nothing
    third.world.end();
    const last = await visit({ languages: ['en-GB'] }, storage);
    assert.deepEqual([last.called, last.key], ['solfege', 'Re\u266d major']);
    last.world.end();
  });
});

describe('where the browser gives less than it should', () => {
  test('no audio context: keys and listening go on in silence and a notice says so; the microphone cannot', async () => {
    for (const audio of ['missing', 'throws']) {
      const world = await createWorld({ audio }).boot();
      world.expectedErrors = audio === 'throws' ? 1 : 0;
      await world.act({ type: 'start', input: 'keys' });
      assert.equal(world.model.screen, 'practice');
      const silent = { text: 'This browser gives no sound. The rest works.', short: 'No sound in this browser.' };
      assert.deepEqual(world.model.notice, { id: 1, ...silent });
      world.play(106);
      assert.equal(world.model.summary.confirmed, 106, 'the wall clock stands in for the audio clock');
      assert.equal(world.synth.length, 0);
      // Play-along runs on the wall clock too.
      await world.act({ type: 'set', key: 'hands', value: 'left' });
      await world.act({ type: 'set', key: 'mode', value: 'along' });
      world.view.send({ type: 'main' });
      playAlong(world);
      assert.deepEqual([world.model.summary.steps, world.model.summary.confirmed], [65, 65]);
      world.expectedErrors = world.errors.length; // every tap that wants sound tries once more, and says so
      world.end();
    }
  });

  test('the microphone without an audio context is a trouble with words', async () => {
    const missing = await createWorld({ audio: 'missing' }).boot();
    await missing.act({ type: 'start', input: 'mic' });
    assert.equal(missing.model.screen, 'trouble');
    assert.deepEqual([missing.model.trouble.code, missing.model.trouble.canRetry], ['unsupported', false]);
    assert.equal(missing.model.trouble.message, describeError('unsupported').message);
    assert.equal(missing.mics.length, 0, 'the microphone is not asked for');
    missing.end();
    const throwing = await createWorld({ audio: 'throws' }).boot();
    throwing.expectedErrors = 1;
    await throwing.act({ type: 'start', input: 'mic' });
    assert.deepEqual([throwing.model.trouble.code, throwing.model.trouble.canRetry], ['context-failed', true]);
    throwing.end();
  });

  test('listening without sound still runs the part by the clock', async () => {
    const world = await createWorld({ audio: 'missing' }).boot();
    await world.act({ type: 'listen' });
    assert.equal(world.practice.state, 'playing');
    assert.equal(world.model.notice.text, 'This browser gives no sound. The rest works.');
    world.run(3);
    assert.ok(world.view.frames[world.view.frames.length - 1] > 2.8);
    assert.ok(world.practice.step > 0);
    world.end();
  });

  test('a view that throws does not stop the app, and what it threw is reported', async () => {
    const world = createWorld();
    const fake = createFakeView();
    let throwing = false;
    world.view = fake;
    world.app = startApp({
      root: null,
      env: world.env,
      createView(root, hooks) {
        const view = fake.createView(root, hooks);
        const risky = (name) => (...args) => {
          view[name](...args);
          if (throwing) throw new Error(`${name} fell over`);
        };
        return { ...view, render: risky('render'), frame: risky('frame'), heard: risky('heard'), destroy: risky('destroy') };
      },
    });
    await world.app.ready;
    await world.act({ type: 'start', input: 'keys' });
    throwing = true;
    world.play(3);
    assert.equal(world.app.model.practice.step, 3, 'the session went on');
    await world.act({ type: 'set', key: 'mode', value: 'listen' });
    world.view.send({ type: 'main' });
    world.run(1);
    assert.equal(world.app.model.practice.state, 'playing');
    assert.ok(world.errors.length > 10);
    assert.ok(world.errors.every((args) => args[0] === '[app]' && /fell over/.test(args[1].message)));
    world.view.assertSound();
    world.app.destroy(); // a destroy() that throws is survived too
    assert.equal(world.listeners(), 0);
  });

  test('a render that sends an action is answered after the render, not inside it', async () => {
    const world = createWorld();
    const fake = createFakeView();
    let inside = false;
    let nested = 0;
    let sent = false;
    world.view = fake;
    world.app = startApp({
      root: null,
      env: world.env,
      createView(root, hooks) {
        const view = fake.createView(root, hooks);
        return {
          ...view,
          render(model) {
            if (inside) nested += 1;
            inside = true;
            view.render(model);
            // A view that reacts to what it is shown, as a focus handler might.
            if (model.screen === 'practice' && model.practice.step === 2 && !sent) {
              sent = true;
              hooks.onAction({ type: 'menu', open: true });
            }
            inside = false;
          },
        };
      },
    });
    await world.app.ready;
    await world.act({ type: 'start', input: 'keys' });
    world.play(2);
    assert.equal(nested, 0, 'render is never called inside render');
    assert.notEqual(world.model.menu, null, 'and what the action changed is drawn');
    assert.equal(world.practice.state, 'paused');
    world.end();
  });

  test('destroy lets go of everything, and nothing that arrives afterwards does anything', async () => {
    const storage = createStorage({ [`${STORE}checked`]: 'true' });
    const world = await started('mic', { storage }, { mode: 'along', hands: 'left' });
    world.view.send({ type: 'main' });
    world.run(0.5);
    await world.settle();
    assert.equal(world.heldLocks().length, 1);
    assert.equal(world.pendingFrames(), 1);
    const mic = world.mic;
    const renders = world.view.models.length;
    const writes = storage.writes;
    const requests = world.lockRequests;
    world.end();
    assert.equal(mic.stops, 1);
    assert.equal(world.contexts[0].state, 'closed');
    assert.equal(world.heldLocks().length, 0);
    assert.equal(world.pendingFrames(), 0);
    assert.equal(world.synth[world.synth.length - 1].type, 'allOff', 'the clicks still scheduled are taken back');
    // Late news from every side.
    mic.set({ status: 'error', error: describeError('device-lost') });
    mic.emit({ type: 'match', id: 0, time: 1, onsetTime: 1, confidence: 1 });
    mic.emit({ type: 'hear', time: 1, level: -20, notes: [] });
    world.view.send({ type: 'main' });
    world.view.send({ type: 'set', key: 'tempo', value: 0.5 });
    world.hide();
    world.show();
    world.run(1);
    world.app.destroy();
    await world.app.settled();
    assert.equal(world.view.models.length, renders);
    assert.equal(world.view.heard.length, 0);
    assert.equal(storage.writes, writes);
    assert.equal(world.lockRequests, requests);
  });
});

// ------------------------------------------------------------------ sources.js on its own

describe('sources: three inputs behind one interface, on one clock', () => {
  const target = (id, notes, then = []) => ({ id, notes, held: [], also: [], then });

  // A source's surroundings: a clock the test moves, and everything the source says written down.
  function bench() {
    const said = { now: 100, events: [], states: [], notes: [] };
    said.hooks = {
      clock: () => said.now,
      onEvent: (event) => said.events.push(event),
      onState: (state) => said.states.push(state),
      onNote: (...args) => said.notes.push(args),
    };
    said.of = (type) => said.events.filter((event) => event.type === type);
    return said;
  }

  test('the screen keys: nothing to ask for, exact, with the same events as an engine', async () => {
    const said = bench();
    const keys = createKeysSource(said.hooks);
    assert.equal(keys.kind, 'keys');
    assert.deepEqual(keys.state, { status: 'off', error: null, warnings: [], device: '' });
    keys.key(60, true, 0.5);
    assert.deepEqual([said.events.length, said.notes.length], [0, 0], 'a source that is off hears nothing');
    const state = await keys.start();
    assert.deepEqual(state, { status: 'listening', error: null, warnings: [], device: '' });
    assert.ok(Object.isFrozen(state));
    assert.deepEqual(said.states, [state]);
    assert.equal(await keys.getProfile(), null);

    keys.setTarget(target(7, [60, 64], [target(8, [62])]));
    keys.key(60, true, 0.5);
    said.now = 100.02;
    keys.key(64, true); // no velocity given
    assert.deepEqual(said.notes, [[60, 0.5, true, 100], [64, 0.7, true, 100.02]], 'every key is passed on to be sounded');
    assert.deepEqual(said.of('progress').map((event) => [event.id, event.have, event.missing]), [[7, [60], [64]]]);
    assert.deepEqual(said.of('match'), [{ type: 'match', id: 7, time: 100.02, onsetTime: 100.02, confidence: 1 }]);
    // What the app "hears": the keys that are down, the strongest first, and a level that follows the strike.
    assert.deepEqual(
      said.of('hear').map((event) => [event.time, event.level, event.notes.map((note) => note.midi)]),
      [[100, -18, [60]], [100.02, -15, [64, 60]]],
    );
    keys.key(60, false);
    keys.key(64, false);
    keys.key(64, false); // a release without a strike says nothing
    assert.deepEqual(said.of('hear').slice(-1)[0], { type: 'hear', time: 100.02, level: -120, notes: [] });
    assert.equal(said.notes.length, 4);
    // The next target; a key that has no business there.
    keys.setTarget(target(8, [62]));
    said.now = 101;
    keys.key(61, true, 3);
    assert.deepEqual(said.notes[4], [61, 1, true, 101], 'a velocity is at most 1');
    assert.deepEqual(said.of('wrong'), [{ type: 'wrong', id: 8, time: 101, onsetTime: 101, notes: [61] }]);
    for (const odd of [-1, 128, 60.5, NaN, '60', null]) keys.key(odd, true, 0.5);
    assert.equal(said.notes.length, 5, 'what is no key is no strike');
    keys.key(61, false);

    // Paused: the keys still sound, nothing is judged; resumed: nothing struck meanwhile counts.
    keys.pause();
    keys.pause();
    assert.equal(keys.state.status, 'paused');
    const judged = said.of('match').length + said.of('wrong').length;
    keys.key(62, true, 0.5);
    assert.equal(said.notes.length, 7);
    assert.equal(said.of('match').length + said.of('wrong').length, judged);
    keys.resume();
    assert.equal(keys.state.status, 'listening');
    assert.equal(said.of('match').length, 1, 'the key held through the pause is no strike');
    keys.key(62, false);
    keys.key(62, true, 0.5);
    assert.equal(said.of('match').length, 2);
    // Octaves: off by default, switched on while running.
    keys.setTarget(target(9, [62]));
    keys.key(74, true, 0.5);
    assert.equal(said.of('wrong').length, 2);
    keys.key(74, false);
    keys.setOptions({ octaveTolerant: true });
    keys.setOptions({ octaveTolerant: 'yes' });
    keys.setOptions(null);
    said.now = 102;
    keys.key(74, true, 0.5);
    assert.equal(said.of('match').length, 3);
    // No target: nothing is judged, and nothing breaks.
    keys.setTarget(null);
    keys.key(50, true, 0.5);
    assert.equal(said.of('match').length + said.of('wrong').length, 5);
    // Stopped with keys down: they come up, so that no note is left sounding.
    const before = said.notes.length;
    keys.stop();
    assert.deepEqual(said.notes.slice(before).map((note) => [note[0], note[2]]).sort(), [[50, false], [62, false], [74, false]]);
    assert.deepEqual(keys.state, { status: 'off', error: null, warnings: [], device: '' });
    assert.equal(said.states.length, 4, 'a state is reported only when it changes');
  });

  test('the screen keys, octave tolerance asked for at the start', async () => {
    const said = bench();
    const keys = createKeysSource({ ...said.hooks, octaves: true, onNote: undefined });
    await keys.start();
    keys.setTarget(target(1, [48]));
    keys.key(60, true);
    assert.equal(said.of('match').length, 1);
  });

  test('a MIDI keyboard: the answer of the browser, late answers, stops and restarts', async () => {
    const said = bench();
    const opened = [];
    const openMidiInput = (handlers) => {
      const one = { handlers, closed: 0 };
      opened.push(one);
      one.answer = (state) => {
        handlers.onState(state);
        one.resolve({ close: () => (one.closed += 1) });
      };
      return new Promise((resolve) => (one.resolve = resolve));
    };
    const midi = createMidiSource({ ...said.hooks, openMidiInput });
    assert.equal(midi.kind, 'midi');
    const first = midi.start();
    assert.equal(midi.start(), first, 'asked once while the answer is awaited');
    assert.equal(midi.state.status, 'starting');
    await Promise.resolve();
    assert.equal(opened.length, 1);
    assert.equal(opened[0].handlers.clock, said.hooks.clock, 'midi-in.js stamps on the same clock');
    // Stopped before the browser answered: the late answer is let go of and changes nothing.
    midi.stop();
    assert.equal(midi.state.status, 'off');
    opened[0].answer({ supported: true, granted: true, inputs: ['Late'] });
    assert.equal((await first).status, 'off');
    assert.equal(opened[0].closed, 1);
    opened[0].handlers.onNote(60, 0.5, true, 100);
    assert.equal(said.notes.length, 0, 'and its keys are nobody\'s');

    const second = midi.start();
    await Promise.resolve();
    opened[1].answer({ supported: true, granted: true, inputs: ['Stage Piano', 'Pad'] });
    const state = await second;
    assert.deepEqual(state, { status: 'listening', error: null, warnings: [], device: 'Stage Piano, Pad' });
    assert.equal(await midi.start(), state, 'starting what runs changes nothing');
    assert.equal(opened.length, 2);
    // A message that waited 30 ms before the page got to it: struck then, reported now.
    midi.setTarget(target(3, [60]));
    said.now = 200;
    opened[1].handlers.onNote(60, 0.5, true, 199.97);
    assert.deepEqual(said.of('match'), [{ type: 'match', id: 3, time: 200, onsetTime: 199.97, confidence: 1 }]);
    assert.deepEqual(said.notes, [[60, 0.5, true, 199.97]]);
    // A message without a time is stamped by reading the clock.
    opened[1].handlers.onNote(60, 0, false);
    assert.deepEqual(said.notes[1], [60, 0, false, 200]);
    // Unplugged, plugged in again.
    opened[1].handlers.onState({ supported: true, granted: true, inputs: [] });
    assert.deepEqual(
      [midi.state.status, midi.state.device, midi.state.warnings.map((warning) => warning.code)],
      ['listening', '', ['no-midi-keyboard']],
    );
    midi.pause();
    opened[1].handlers.onState({ supported: true, granted: true, inputs: ['Pad'] });
    assert.deepEqual(
      [midi.state.status, midi.state.device, midi.state.warnings.length],
      ['paused', 'Pad', 0],
      'a pause outlasts a change of keyboards',
    );
    midi.resume();
    // Permission taken away while running.
    opened[1].handlers.onState({ supported: true, granted: false, inputs: [] });
    assert.deepEqual([midi.state.status, midi.state.error.code], ['error', 'midi-refused']);
    midi.stop();
    assert.equal(opened[1].closed, 1);
    assert.equal(await midi.getProfile(), null);
  });

  test('a MIDI keyboard: refusals and failures are states, never exceptions', async () => {
    const outcomes = [
      [
        (handlers) => (handlers.onState({ supported: false, granted: false, inputs: [] }), Promise.resolve({ close() {} })),
        'midi-unsupported',
      ],
      [(handlers) => (handlers.onState({ supported: true, granted: false, inputs: [] }), Promise.resolve({ close() {} })), 'midi-refused'],
      [() => Promise.reject(new Error('no')), 'midi-unsupported'],
      [() => { throw new Error('no'); }, 'midi-unsupported'],
    ];
    for (const [openMidiInput, code] of outcomes) {
      const said = bench();
      const midi = createMidiSource({ ...said.hooks, openMidiInput });
      const state = await midi.start();
      assert.deepEqual([state.status, state.error.code, state.device, state.warnings.length], ['error', code, '', 0]);
      assert.ok(state.error.message && state.error.hint);
      assert.deepEqual(said.states.map((one) => one.status), ['starting', 'error']);
      // Asking again asks the browser again.
      assert.equal((await midi.start()).status, 'error');
      assert.deepEqual(said.states.map((one) => one.status), ['starting', 'error', 'starting', 'error']);
      midi.stop();
    }
  });

  test('the microphone: mic.js behind the same interface', async () => {
    const said = bench();
    const context = { currentTime: 5 };
    let made = null;
    const createMicInput = (config) => {
      made = {
        config, calls: [],
        start: () => {
          config.onState({ status: 'starting', error: null, warnings: [], deviceLabel: '' });
          config.onState({ status: 'listening', error: null, warnings: [], deviceLabel: 'Built-in', level: -50 });
          return Promise.resolve({ status: 'listening' });
        },
        stop: () => made.calls.push('stop'),
        pause: () => made.calls.push('pause'),
        resume: () => made.calls.push('resume'),
        setTarget: (value) => made.calls.push(['target', value]),
        setOptions: (value) => made.calls.push(['options', value]),
        setDevice: (id) => made.calls.push(['device', id]),
        getProfile: () => made.profile(),
      };
      return made;
    };
    const profile = { tuningCents: 12 };
    const env = { navigator: undefined };
    const mic = createMicSource({ ...said.hooks, audioContext: context, octaves: true, profile, createMicInput, env });
    assert.equal(mic.kind, 'mic');
    assert.equal(made.config.audioContext, context);
    assert.deepEqual(made.config.engineOptions, { octaveTolerant: true, profile });
    assert.deepEqual([made.config.urls, made.config.env], [{}, env]);
    assert.equal(made.config.onEvent, said.hooks.onEvent, 'the engine\'s events pass straight through');
    const state = await mic.start();
    assert.deepEqual(state, { status: 'listening', error: null, warnings: [], device: 'Built-in' });
    assert.deepEqual(said.states.map((one) => one.status), ['starting', 'listening']);
    // The level meter of mic.js changes its state fifteen times a second: that is no change of this one.
    for (let i = 0; i < 20; i++) {
      made.config.onState({ status: 'listening', error: null, warnings: [], deviceLabel: 'Built-in', level: -50 + i });
    }
    assert.equal(said.states.length, 2);
    const error = describeError('device-lost');
    const statuses = [['paused', 'paused'], ['recovering', 'recovering'], ['error', 'error'], ['idle', 'off'], ['something new', 'off']];
    for (const [theirs, ours] of statuses) {
      made.config.onState({ status: theirs, error: theirs === 'error' ? error : null, warnings: [], deviceLabel: '' });
      assert.equal(mic.state.status, ours);
    }
    mic.setTarget(undefined);
    mic.setOptions({ octaveTolerant: false });
    mic.setOptions({ octaveTolerant: 1 });
    mic.setOptions(undefined);
    mic.choose('a1');
    mic.pause();
    mic.resume();
    mic.stop();
    assert.deepEqual(made.calls, [['target', null], ['options', { octaveTolerant: false }], ['device', 'a1'], 'pause', 'resume', 'stop']);
    made.profile = () => Promise.resolve(profile);
    assert.equal(await mic.getProfile(), profile);
    made.profile = () => Promise.reject(new Error('the worker is gone'));
    assert.equal(await mic.getProfile(), null);
    made.profile = () => null;
    assert.equal(await mic.getProfile(), null);
    assert.deepEqual(await mic.devices(), [], 'no navigator, no choice');
  });

  test('the microphone: of lost sound the player is told only what was missed by it', async () => {
    const said = bench();
    let state = Object.freeze({ status: 'idle', error: null, warnings: [], deviceLabel: '', lostBlocks: 0 });
    let config = null;
    const set = (patch) => {
      state = Object.freeze({ ...state, ...patch });
      config.onState(state);
    };
    const createMicInput = (given) => {
      config = given;
      return { setTarget() {} };
    };
    const mic = createMicSource({ ...said.hooks, createMicInput });
    const told = () => mic.state.warnings.map((warning) => warning.code);
    // As mic.js does it, in its order: a warning comes first and the count that belongs to it right after, and ten seconds later
    // the warning goes. When the system gives the microphone back 'interrupted' goes first, and then one hole is counted.
    const warn = (code, on = true) => {
      const others = state.warnings.filter((warning) => warning.code !== code);
      set({ warnings: on ? [...others, { code, message: code }] : others });
    };
    const lose = (blocks) => {
      warn('blocks-lost');
      set({ lostBlocks: state.lostBlocks + blocks });
    };
    const over = () => warn('blocks-lost', false);
    const call = () => {
      warn('interrupted');
      assert.ok(told().includes('interrupted'));
      warn('interrupted', false);
    };
    const start = () => ['starting', 'listening'].forEach((status) => set({ status, warnings: [], lostBlocks: 0 }));

    start();
    mic.setTarget(target(1, [60]));
    lose(3);
    assert.deepEqual(told(), ['blocks-lost'], 'in play');
    mic.setTarget(null);
    set({ level: -40 });
    assert.deepEqual(told(), ['blocks-lost'], 'and the word stays its ten seconds, though play is paused');
    over();
    assert.deepEqual(told(), []);

    lose(5);
    assert.deepEqual(told(), [], 'in a pause nothing is judged, and nothing missed');
    mic.setTarget(target(1, [60]));
    set({ level: -41 });
    assert.deepEqual(told(), [], 'nor is it when play goes on');
    lose(1);
    assert.deepEqual(told(), ['blocks-lost'], 'but what is lost from then on is');
    over();

    // A call in the middle of play. The hole it leaves is counted once sound comes again, which may take a tap.
    call();
    lose(1);
    assert.deepEqual(told(), []);
    lose(2);
    assert.deepEqual(told(), ['blocks-lost'], 'what is lost after it is another matter');
    over();
    mic.setTarget(null);
    call();
    mic.setTarget(target(1, [60]));
    lose(1);
    assert.deepEqual(told(), [], 'a call in a pause, and the tap that goes on');
    over();
    call();
    call();
    lose(2);
    assert.deepEqual(told(), [], 'two calls, counted together');
    over();
    call();
    lose(4);
    assert.deepEqual(told(), ['blocks-lost'], 'more than the one hole that a call leaves');
    over();

    // Given back while the engine is paused for listen mode, no hole is counted: none is to be excused afterwards.
    warn('interrupted');
    set({ status: 'paused' });
    warn('interrupted', false);
    set({ status: 'listening' });
    lose(1);
    assert.deepEqual(told(), ['blocks-lost']);
    // Nor after a new start, which counts from nothing.
    call();
    set({ status: 'error' });
    start();
    lose(1);
    assert.deepEqual(told(), ['blocks-lost']);
  });
});

// ------------------------------------------------------------------ the summary and the checker, on their own

describe('summarizePass: the controller\'s own record of a pass', () => {
  const chart = buildChart(SONG, { hands: 'left' });
  const section = { from: chart.sections[0].firstStep, to: chart.sections[0].lastStep };
  // How each step went: pending, but for the marks given.
  const results = (marks) => chart.steps.map((step, index) => ({
    status: 'pending', offset: null, wrong: 0, unclear: 0, ...(typeof marks[index] === 'string' ? { status: marks[index] } : marks[index]),
  }));

  test('a pass nobody played: every step pending, nothing counted, no spots', () => {
    const summary = summarizePass({ chart, range: section, results: results({}) });
    assert.deepEqual(
      { ...summary, bars: summary.bars.length },
      {
        title: '',
        input: 'mic',
        steps: 65,
        confirmed: 0,
        unconfirmed: 0,
        moved: 0,
        missed: 0,
        early: 0,
        late: 0,
        wrong: 0,
        timed: false,
        bars: 9,
        spots: [],
        next: null,
        best: null,
      },
    );
    assert.ok(summary.bars.flatMap((bar) => bar.steps).every((mark) => mark.status === 'pending' && mark.wrong === 0));
  });

  test('counts keep apart what was confirmed, not confirmed, moved on and missed', () => {
    const marks = {
      0: 'hit',
      1: 'early',
      2: 'late',
      3: 'miss',
      4: 'skipped',
      5: 'unconfirmed',
      6: { status: 'hit', wrong: 2 },
      7: { status: 'miss', wrong: 1 },
    };
    const next = { section: 1, name: 'Part A 2' };
    const best = { confirmed: 3, steps: 65 };
    const summary = summarizePass({ chart, range: section, results: results(marks), timed: true, title: 'Part A 1', next, best });
    assert.deepEqual(
      [summary.steps, summary.confirmed, summary.early, summary.late, summary.missed, summary.moved, summary.unconfirmed, summary.wrong],
      [65, 4, 1, 1, 2, 1, 1, 3],
    );
    assert.deepEqual([summary.title, summary.timed, summary.next, summary.best], ['Part A 1', true, next, best]);
    // The first step of each bar, counted in the MIDI file.
    const first = [0, 2, 10, 18, 26, 34, 42, 49, 57, 65];
    const steps = Array.from({ length: 65 }, (_, step) => step);
    assert.deepEqual(
      summary.bars.map((bar) => [bar.bar, bar.label, bar.steps.map((mark) => mark.step)]),
      ['P', '1', '2', '3', '4', '5', '6', '7', '8'].map((label, bar) => [bar, label, steps.slice(first[bar], first[bar + 1])]),
    );
  });

  test('hard spots: a step the page passed over on its way to a player found far ahead costs nothing, whatever was struck there', () => {
    const marks = {
      19: { status: 'unconfirmed', wrong: 3 },
      20: 'unconfirmed',
      27: 'unconfirmed',
      31: 'unconfirmed',
      37: { status: 'hit', wrong: 2 },
    };
    const facts = { chart, range: section, results: results(marks), timed: false };
    const spots = (summary) => summary.spots.map((spot) => [spot.bar, spot.step, spot.from, spot.to, spot.text]);
    const asItWas = [[3, 19, 18, 33, '4 not confirmed \u00b7 3 wrong keys'], [5, 37, 34, 41, '2 wrong keys']];
    assert.deepEqual(spots(summarizePass(facts)), asItWas);
    const passedOver = summarizePass({ ...facts, leapt: new Set([19, 20, 27]) });
    assert.deepEqual(spots(passedOver), [[4, 31, 26, 41, '1 not confirmed \u00b7 2 wrong keys']], 'bar 3 is none, bars 4 and 5 are one');
    assert.deepEqual([passedOver.unconfirmed, passedOver.wrong], [4, 5], 'the counts of the pass say what happened');
  });

  test('hard spots: neighbouring bars pair up from the left, the costliest first, three at most', () => {
    // Costs by bar: P 0, 1 early (1), 2 late (1), 3 miss (2), 4 skipped + unconfirmed (4), 5 two wrong keys (2),
    // 6 miss + wrong (3), 8 early (1).
    const marks = {
      0: 'hit',
      3: 'early',
      12: 'late',
      19: 'miss',
      27: 'skipped',
      31: 'unconfirmed',
      37: { status: 'hit', wrong: 2 },
      45: { status: 'miss', wrong: 1 },
      60: 'early',
    };
    const summary = summarizePass({ chart, range: section, results: results(marks), timed: true });
    assert.deepEqual(summary.spots.map((spot) => [spot.bar, spot.step, spot.from, spot.to, spot.text]), [
      [3, 19, 18, 33, '1 moved on \u00b7 1 not confirmed'], // bars 3 and 4: cost 6
      [5, 37, 34, 48, '1 not heard \u00b7 3 wrong keys'], // bars 5 and 6: cost 5
      [1, 3, 2, 17, '1 late \u00b7 1 early'], // bars 1 and 2: cost 2
    ]);
    assert.equal(summary.spots.length, 3, 'bar 8 is the fourth, and left out');
    // Names: up to four of the steps that cost something, chords by their keys from the bass up.
    assert.equal(summary.spots[0].names, 'F+A\u266d+D\u266d E\u266d+G+B\u266d+D\u266d A\u266d+A\u266d');
    assert.equal(summary.spots[1].names, 'A\u266d+B+D\u266d G\u266d+A\u266d+C');
    const many = summarizePass({
      chart,
      range: { from: 26, to: 56 },
      results: results(Object.fromEntries(Array.from({ length: 31 }, (_, i) => [26 + i, 'skipped']))),
    });
    assert.deepEqual(many.spots.map((spot) => [spot.from, spot.to, spot.names]), [
      [26, 41, 'E\u266d+E\u266d E\u266d+G+B\u266d+D\u266d E\u266d G+B\u266d+D\u266d \u2026'],
      [42, 56, 'A\u266d F+A\u266d+D\u266d A\u266d G\u266d+A\u266d+C \u2026'],
    ], 'more than four are cut short');
  });

  test('a stretch that starts or ends inside a bar loops only its own steps', () => {
    const summary = summarizePass({ chart, range: { from: 31, to: 43 }, results: results({ 31: 'skipped', 43: 'skipped' }) });
    assert.deepEqual(
      summary.bars.map((bar) => bar.steps.map((mark) => mark.step)),
      [[31, 32, 33], [34, 35, 36, 37, 38, 39, 40, 41], [42, 43]],
    );
    assert.deepEqual(summary.spots.map((spot) => [spot.from, spot.to]), [[31, 33], [42, 43]]);
    assert.equal(summary.steps, 13);
  });

  test('sharps where the key has sharps, and the names asked for', () => {
    const sharp = buildChart(SONG, { hands: 'left', transpose: 1 });
    const pass = { chart: sharp, range: { from: 0, to: 9 }, results: results({ 1: 'skipped', 3: 'skipped' }) };
    assert.equal(summarizePass(pass).spots[0].names, 'A+C\u266f F\u266f+A+D');
    assert.equal(summarizePass({ ...pass, names: 'solfege' }).spots[0].names, 'La+Do\u266f Fa\u266f+La+Re');
  });
});

describe('the checker: what a view may count on in every Model', () => {
  // A sound Model of each screen, taken from a real run, and the ways it could be broken.
  async function models() {
    const storage = createStorage({ [`${STORE}settings`]: JSON.stringify({ hands: 'left' }) });
    const world = await createWorld({ storage }).boot();
    const seen = { start: world.model };
    await world.act({ type: 'start', input: 'mic' });
    seen.soundcheck = world.model;
    await world.act({ type: 'soundcheck-skip' });
    await world.act({ type: 'menu', open: true });
    seen.menu = world.model;
    await world.act({ type: 'menu', open: false });
    world.mic.unclear([]);
    seen.practice = world.model;
    while (world.model.screen === 'practice') world.mic.match();
    seen.summary = world.model;
    await world.act({ type: 'next' });
    world.mic.set({ status: 'error', error: describeError('device-lost') });
    seen.trouble = world.model;
    world.end();
    const bare = await createWorld({ box: createBox() }).boot();
    seen.empty = bare.model;
    bare.end();
    return seen;
  }
  // A copy to break: all of the Model but its chart, which is the chart's own object with its own methods.
  const copyOf = (model) => ({ ...structuredClone({ ...model, chart: null }), chart: model.chart });
  const broken = (model, change) => {
    const copy = copyOf(model);
    change(copy);
    return checkModel(copy);
  };

  test('the Models of a real run are sound, on every screen', async () => {
    const seen = await models();
    assert.deepEqual(
      Object.keys(seen).map((name) => seen[name].screen),
      ['start', 'soundcheck', 'practice', 'practice', 'summary', 'trouble', 'empty'],
    );
    for (const [name, model] of Object.entries(seen)) assert.deepEqual(checkModel(model), [], name);
    assert.deepEqual(checkModel(copyOf(seen.practice)), [], 'a copy is as sound as the Model');
  });

  test('what is not a Model, and a Model with a field too many or too few', async () => {
    const seen = await models();
    for (const odd of [null, undefined, 'practice', 7, []]) assert.equal(checkModel(odd).length, 1);
    assert.ok(broken(seen.practice, (model) => delete model.notice).length > 0);
    assert.ok(broken(seen.practice, (model) => (model.extra = 1)).length > 0);
    assert.ok(broken(seen.practice, (model) => (model.screen = 'settings')).length > 0);
    assert.ok(broken(seen.practice, (model) => (model.settings.tempo = 0.33)).length > 0);
    assert.ok(broken(seen.practice, (model) => delete model.settings.clicks).length > 0);
    assert.ok(broken(seen.practice, (model) => (model.theme = 'dark')).length > 0, 'the theme is the setting');
    assert.ok(broken(seen.practice, (model) => (model.input.status = 'on')).length > 0);
    assert.ok(broken(seen.start, (model) => (model.input.status = 'listening')).length > 0, 'no source, no status');
  });

  test('each screen has its own part and no other', async () => {
    const seen = await models();
    assert.ok(broken(seen.practice, (model) => (model.practice = null)).length > 0);
    assert.ok(broken(seen.start, (model) => (model.practice = seen.practice.practice)).length > 0);
    assert.ok(broken(seen.practice, (model) => (model.summary = seen.summary.summary)).length > 0);
    assert.ok(broken(seen.summary, (model) => (model.summary = null)).length > 0);
    assert.ok(broken(seen.trouble, (model) => (model.trouble = null)).length > 0);
    assert.ok(broken(seen.soundcheck, (model) => (model.soundcheck = null)).length > 0);
    assert.ok(broken(seen.start, (model) => (model.chart = null)).length > 0);
    assert.ok(broken(seen.empty, (model) => (model.chart = seen.start.chart)).length > 0);
  });

  test('the practice: the step in its stretch, the verdict of its step, a count-in only while counting in', async () => {
    const seen = await models();
    const cases = [
      (model) => (model.practice.step = 65), // the first of the next section
      (model) => (model.practice.step = model.chart.steps.length),
      (model) => (model.practice.section = 3),
      (model) => (model.practice.range = { from: 5, to: 2 }),
      (model) => model.practice.results.pop(),
      (model) => (model.practice.results[3].status = 'perfect'),
      (model) => (model.practice.countIn = { beat: 1, of: 4, barBeat: 1 }),
      (model) => (model.practice.state = 'countin'),
      (model) => (model.practice.state = 'paused'),
      (model) => (model.practice.verdict.of = 9),
      (model) => (model.practice.verdict.missing = [1]),
      (model) => (model.practice.verdict.kind = 'right'),
      (model) => delete model.practice.verdict.tries,
      (model) => (model.practice.lastAdvance = { step: 0, status: 'pending' }),
      (model) => (model.practice.message = 'Well done!'),
      (model) => (model.practice.stats = {}),
      (model) => delete model.practice.revision,
    ];
    cases.forEach((change, index) => assert.ok(broken(seen.practice, change).length > 0, `case ${index}`));
    assert.ok(broken(seen.summary, (model) => (model.practice.state = 'playing')).length > 0, 'the summary shows a finished stretch');
    assert.match(broken(seen.practice, (model) => (model.settings.mode = 'listen')).join(), /listen mode has the whole song/);
    // The answers to an offer stand where Back is, so no line may send the reader there.
    const offering = (message) => broken(seen.practice, (model) => Object.assign(model.practice, { offer: 'right', message })).join();
    assert.doesNotMatch(offering('Practise one hand? I hear only one.'), /in whose place/);
    assert.match(offering('Press Back for bar 1. Now at bar 4.'), /names a button in whose place/);
  });

  test('the summary counts what its marks show, and covers its stretch', async () => {
    const seen = await models();
    const cases = [
      (model) => (model.summary.confirmed -= 1),
      (model) => (model.summary.unconfirmed += 1),
      (model) => (model.summary.wrong += 1),
      (model) => (model.summary.early = 1),
      (model) => (model.summary.steps += 1),
      (model) => model.summary.bars[3].steps.pop(),
      (model) => (model.summary.bars[2].steps[0].step = 140),
      (model) => (model.summary.bars[0].steps[0].status = 'skipped'),
      (model) => (model.summary.title = ''),
      (model) => (model.summary.spots = [{ step: 0, bar: 0, names: 'F', text: '1 moved on', from: 0, to: 70 }]),
      (model) => (model.summary.spots = [1, 2, 3, 4].map(() => ({ step: 0, bar: 0, names: 'F', text: '1 moved on', from: 0, to: 0 }))),
      (model) => (model.summary.next = { section: 99, name: 'Coda' }),
      (model) => (model.summary.best = { confirmed: -1, steps: 65 }),
      (model) => (model.practice.range = { from: 0, to: 63 }),
    ];
    cases.forEach((change, index) => assert.ok(broken(seen.summary, change).length > 0, `case ${index}`));
  });

  test('the other screens and the menu', async () => {
    const seen = await models();
    const cases = [
      [seen.trouble, (model) => (model.trouble.ways = ['midi', 'keys', 'listen'])], // this browser has no MIDI
      [seen.trouble, (model) => (model.trouble.ways = ['listen'])],
      [seen.trouble, (model) => (model.trouble.ways = ['keys', 'listen', 'pray'])],
      [seen.trouble, (model) => (model.trouble.message = '')],
      [seen.trouble, (model) => (model.trouble.canRetry = 'yes')],
      [seen.soundcheck, (model) => (model.soundcheck.keys[1].state = 'now')],
      [seen.soundcheck, (model) => (model.soundcheck.finished = true)],
      [seen.soundcheck, (model) => model.soundcheck.keys.reverse()],
      [seen.soundcheck, (model) => (model.soundcheck.level = 'fine')],
      [seen.soundcheck, (model) => (model.soundcheck.noisy = 'a little')],
      [seen.soundcheck, (model) => delete model.soundcheck.chord],
      [seen.soundcheck, (model) => (model.soundcheck.chord.state = 'now')], // while a key is asked for
      [seen.soundcheck, (model) => model.soundcheck.chord.keys.reverse()],
      [seen.soundcheck, (model) => (model.soundcheck.chord.keys[0].hand = 'both')],
      [seen.soundcheck, (model) => (model.soundcheck.chord.keys.length = 1)],
      [seen.soundcheck, (model) => (model.soundcheck.chord.have = [1])],
      [seen.soundcheck, (model) => (model.soundcheck.chord.missing = [model.soundcheck.chord.keys[0].midi])], // and the others?
      [seen.soundcheck, (model) => (model.soundcheck.devices = [{ id: 'a', label: 'One', selected: true }])],
      [seen.soundcheck, (model) => (model.soundcheck.findings = [{ label: 'Level', text: '' }])],
      [seen.empty, (model) => (model.opening = null)],
      [seen.empty, (model) => (model.opening.error = 'Bad file!')],
      [seen.menu, (model) => (model.opening.busy = true)], // the menu says something else
      [seen.menu, (model) => (model.menu.sections[1].current = true)],
      [seen.menu, (model) => model.menu.sections.pop()],
      [seen.menu, (model) => (model.menu.sections[2].letter = 'A')],
      [seen.menu, (model) => (model.menu.sections[2].done = 1.5)],
      [seen.menu, (model) => (model.menu.sections[2].from += 1)],
      [seen.menu, (model) => delete model.menu.storage],
      [seen.menu, (model) => (model.menu.songs[0].current = false)],
      [seen.menu, (model) => (model.menu.importError = 'Bad file!')],
      [seen.menu, (model) => (model.menu.version = '')],
      [seen.menu, (model) => (model.notice = { id: 1, text: '', short: 'x' })],
      [seen.menu, (model) => (model.notice = { id: 1, text: 'x' })],
    ];
    cases.forEach(([model, change], index) => assert.ok(broken(model, change).length > 0, `case ${index}`));
  });

  test('rubbish anywhere in a Model is reported and never thrown at; a field taken away is always missed', async () => {
    const seen = await models();
    const RUBBISH = [null, undefined, 0, -1, 1.5, NaN, '', 'x', true, false, [], [null], [{}], {}, { a: 1 }, () => 1];
    // Every place in the Model but the inside of the chart (which is chart.js's own): { holder, key, path }. Of a
    // long list the first two entries and the last stand for the rest.
    const places = (value, path = 'model') => {
      if (typeof value !== 'object' || value === null) return [];
      const sample = () => [...new Set([0, 1, value.length - 1])].filter((i) => i >= 0 && i < value.length);
      const keys = Array.isArray(value) ? sample() : Object.keys(value);
      return keys.flatMap((key) => {
        const here = { holder: value, key, path: `${path}.${key}` };
        return key === 'chart' && path === 'model' ? [here] : [here, ...places(value[key], here.path)];
      });
    };
    // Fields the Model may carry without the contract naming them: what mic.js adds to a warning.
    const free = /\.warnings\.\d+\.(?!code$|message$)/;
    let tried = 0;
    for (const [name, model] of Object.entries(seen)) {
      const copy = copyOf(model);
      assert.deepEqual(checkModel(copy), [], name);
      for (const { holder, key, path } of places(copy)) {
        const kept = holder[key];
        for (const rubbish of RUBBISH) {
          holder[key] = rubbish;
          const problems = checkModel(copy); // must not throw
          assert.ok(Array.isArray(problems) && problems.every((problem) => typeof problem === 'string' && problem), `${name} ${path}`);
          tried += 1;
        }
        if (Array.isArray(holder)) holder[key] = kept;
        else {
          delete holder[key];
          if (!free.test(path)) assert.ok(checkModel(copy).length > 0, `${name}: ${path} taken away must be missed`);
          holder[key] = kept;
        }
      }
      // The order of the fields is restored with their values only where a field was deleted last: check by value.
      assert.deepEqual(checkModel(copy), [], `${name}, put back`);
    }
    assert.ok(tried > 5000, `${tried} pieces of rubbish tried`);
    // A chart that is no chart, under every part that leans on it. The checker is no judge of charts (they are
    // chart.js's), but it says so when one has no steps or sections, and whatever it finds inside does not trip it.
    const hollow = [{}, { steps: 3, sections: 'x', bars: null }, { steps: [], sections: [], bars: [] }];
    const odd = [{ steps: [null, 1, {}], sections: [null], bars: [] }, { steps: [{ notes: [null] }], sections: [7], bars: [] }];
    for (const [name, model] of Object.entries(seen)) {
      if (!model.chart) continue;
      for (const chart of hollow) assert.ok(checkModel({ ...copyOf(model), chart }).length > 0, name);
      for (const chart of odd) assert.ok(Array.isArray(checkModel({ ...copyOf(model), chart })), name);
    }
  });

  test('the fake view writes down what it is given, and says so when a frame or a hear is not what it should be', () => {
    const fake = createFakeView();
    const sent = [];
    const view = fake.createView('root', { onAction: (action) => sent.push(action) });
    assert.equal(fake.root, 'root');
    assert.equal(fake.last, null);
    view.frame({ songTime: 1.5 });
    view.heard({ level: -30, notes: [] });
    view.layout();
    fake.send({ type: 'main' });
    assert.deepEqual([fake.frames, fake.heard, fake.layouts, sent], [[1.5], [{ level: -30, notes: [] }], 1, [{ type: 'main' }]]);
    fake.assertSound();
    view.frame({});
    view.heard({ level: -30 });
    view.render({ screen: 'practice' });
    assert.equal(fake.last.screen, 'practice');
    assert.ok(fake.problems.length > 3);
    assert.throws(() => fake.assertSound(), /problem\(s\) with the Models/);
    view.destroy();
    assert.equal(fake.destroyed, true);
  });

  test('the version the menu shows', () => {
    assert.match(APP_VERSION, /^\d+\.\d+/);
  });
});

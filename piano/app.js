// app.js: the controller. It owns all state (settings, song, chart, practice session, input source, synth) and
// turns everything that happens (the engine's events, a MIDI keyboard, screen keys, the person's taps, the clock)
// into a Model for the view to draw. It never touches the DOM: the view is handed plain data and reports what the
// person does as actions (ui-build.md, sections 1 and 2).
//
//   sources.js (microphone | MIDI keyboard | screen keys) --events--> here --view.render(model)--> view
//        ^---------------- setTarget(session.target()) ---------------'  <--onAction(action)-----'
//
// Three things keep it honest:
// - One clock. Sources, session, synth and transport all read the audio context's; it is made inside the tap that
//   starts the first input, and never replaced. Only the lapse of a passing line or notice goes by the wall clock,
//   which also runs while a browser holds the audio back.
// - One way in. Every entry point (an action, an event of the source, a frame, a promise that settled) runs inside
//   `enter`, which renders at most once when it is done and never lets an exception out to the caller.
// - Nothing happens at import, and nothing is asked of the browser before a tap asks for it.

import { buildChart } from './chart.js';
import { describeError } from './mic.js';
import { parseMidi } from './midifile.js';
import { createPlayback } from './playback.js';
import { createSession } from './session.js';
import { decodeSong, songFromMidi } from './song.js';
import { createKeysSource, createMicSource, createMidiSource } from './sources.js';
import { SOUND_CHECK_FIRST_ID, createSoundCheck, soundCheckKeys, soundCheckView } from './soundcheck.js';
import { cleanSetting, createStore } from './store.js';
import { createSynth as realSynth } from './synth.js';
import { createTransport } from './transport.js';
import {
  backLine, barLabel, barsSpan, barsTitle, buildingLine, emptyHandNotice, failedWords, flatsFor, importErrorLine, keyLabel,
  keyTitle, movedOnLine, placeTitle, retryHint, roundNotice, sectionLetter, silentNotice, spotText, stateLine, storageLine,
  titleFromFileName, tuningLine, unsureLine, waitingLine, wrongLine,
} from './words.js';

/** The version the menu shows. */
export const APP_VERSION = '1.0';

const BUILT_IN_SONG = './songs/where-is-my-husband.json';
const IMPORTED_ID = 'imported'; // the one imported song always goes by this id
const VERDICT_SECONDS = 4; // how long a wrong or unsure verdict, or a passing line of the sign, stays
const FADING_SECONDS = 0.6; // how long keys of a chord half built stay on show once they are no longer heard
const NOTICE_SECONDS = 6;
// A MIDI file of a piano piece is tens of kilobytes. Reading is refused beyond this before a byte is parsed, so
// that a file chosen by mistake (a recording, a video) cannot stall the page. Two megabytes is also the size up
// to which song.js has been measured to refuse or convert whatever a file holds in bounded time and memory.
const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
// Troubles that asking again cannot cure: the page itself has to be opened another way.
const NOT_RETRYABLE = ['insecure-context', 'unsupported', 'blocked-by-embedder', 'midi-unsupported'];
const NOT_GOT = ['skipped', 'unconfirmed', 'miss'];
const SPOT_BARS = 2; // a hard spot is looped as one bar or two: more is a section, not a spot
const SPOTS = 3;
const SPOT_STEPS_NAMED = 4;
const CHORD_KEYS_NAMED = 4;
const EPSILON = 1e-6;

const NULL_SYNTH = Object.freeze({ noteOn() {}, noteOff() {}, pedal() {}, click() {}, allOff() {}, setVolume() {} });
const ZERO_STATS = Object.freeze({
  hits: 0, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 0, streak: 0, bestStreak: 0, accuracy: 1,
});
const NO_SONG = Object.freeze({ id: '', title: '', artist: '', keyName: '', bpm: 0, builtIn: true });

const clampInt = (value, lo, hi) => Math.min(hi, Math.max(lo, Math.round(value)));

// The name of a step for the list of hard spots: its key, or its keys from the bass up.
function stepName(step, flats) {
  const keys = step.notes.map((note) => note.midi);
  const names = keys.slice(0, CHORD_KEYS_NAMED).map((midi) => keyLabel(midi, flats));
  return names.join('+') + (keys.length > CHORD_KEYS_NAMED ? '+\u2026' : '');
}

/**
 * Makes the summary of one pass over a stretch from the controller's own record of it (ui-build.md, SummaryView).
 * Pure.
 *
 * @param {object} facts
 * @param {object} facts.chart  the Chart the pass was played on
 * @param {{ from: number, to: number }} facts.range  first and last step of the stretch
 * @param {Map<number, { status: string, wrong: number }>} facts.record  how each step ended and the wrong keys heard
 *   at it; steps not in it were not played ('pending', no wrong keys)
 * @param {boolean} [facts.timed=false]  play-along: early, late and missed mean something
 * @param {string} [facts.title='']
 * @param {{ section: number, name: string } | null} [facts.next=null]
 * @param {{ confirmed: number, steps: number } | null} [facts.best=null]  the best earlier pass
 * @returns {object} a SummaryView. `confirmed` counts 'hit', 'early' and 'late'; `moved` is 'skipped'; `missed` is
 *   'miss'; `wrong` adds up the wrong keys. `bars` holds every step of the stretch bar by bar, the label of a
 *   pickup bar being 'P'. `spots` are the bars that cost most, worst first and at most three: neighbouring hard
 *   bars count as one spot of two bars; a step not got (moved on, not confirmed, missed) costs 2, a step early or
 *   late 1, and every wrong key 1. Each spot names the first of its steps that cost something (`step`, `bar`),
 *   up to four of them by their keys (`names`), what happened (`text`) and the steps to loop: `from` the first
 *   step of its first bar to `to` the last step of its last.
 */
export function summarizePass({ chart, range, record, timed = false, title = '', next = null, best = null }) {
  const flats = flatsFor(chart.song.key);
  const counts = { confirmed: 0, unconfirmed: 0, moved: 0, missed: 0, early: 0, late: 0, wrong: 0 };
  const tally = (into, status, wrong) => {
    if (status === 'hit' || status === 'early' || status === 'late') into.confirmed += 1;
    if (status === 'early') into.early += 1;
    if (status === 'late') into.late += 1;
    if (status === 'unconfirmed') into.unconfirmed += 1;
    if (status === 'skipped') into.moved += 1;
    if (status === 'miss') into.missed += 1;
    into.wrong += wrong;
  };
  const costOf = (mark) => (NOT_GOT.includes(mark.status) ? 2 : mark.status === 'early' || mark.status === 'late' ? 1 : 0) + mark.wrong;
  const bars = [];
  for (let index = range.from; index <= range.to; index++) {
    const step = chart.steps[index];
    const entry = record.get(index);
    const mark = { step: index, status: entry ? entry.status : 'pending', wrong: entry ? entry.wrong : 0 };
    tally(counts, mark.status, mark.wrong);
    if (!bars.length || bars[bars.length - 1].bar !== step.bar) bars.push({ bar: step.bar, label: barLabel(step.bar), steps: [] });
    bars[bars.length - 1].steps.push(mark);
  }
  const groups = [];
  bars.forEach((bar, at) => {
    const cost = bar.steps.reduce((sum, mark) => sum + costOf(mark), 0);
    if (!cost) return;
    const last = groups[groups.length - 1];
    if (last && last.to === at - 1 && last.to - last.from + 1 < SPOT_BARS) Object.assign(last, { to: at, cost: last.cost + cost });
    else groups.push({ from: at, to: at, cost });
  });
  groups.sort((a, b) => b.cost - a.cost || a.from - b.from);
  const spots = groups.slice(0, SPOTS).map((group) => {
    const marks = bars.slice(group.from, group.to + 1).flatMap((bar) => bar.steps);
    const hard = marks.filter((mark) => costOf(mark) > 0);
    const spot = { confirmed: 0, unconfirmed: 0, moved: 0, missed: 0, early: 0, late: 0, wrong: 0 };
    for (const mark of marks) tally(spot, mark.status, mark.wrong);
    const names = hard.slice(0, SPOT_STEPS_NAMED).map((mark) => stepName(chart.steps[mark.step], flats));
    return {
      step: hard[0].step,
      bar: chart.steps[hard[0].step].bar,
      names: names.join(' ') + (hard.length > SPOT_STEPS_NAMED ? ' \u2026' : ''),
      text: spotText(spot),
      from: marks[0].step,
      to: marks[marks.length - 1].step,
    };
  });
  return { title, steps: range.to - range.from + 1, ...counts, timed, bars, spots, next, best };
}

/**
 * Starts the app: makes the view, loads the song and from then on answers the view's actions.
 *
 * @param {object} options
 * @param {*} options.root  handed to `createView` untouched (the element the view draws in)
 * @param {(root: *, hooks: { onAction: (action: object) => void }) => object} options.createView  makes the view of
 *   ui-build.md 1.1: `render(model)`, `frame({ songTime })`, `heard({ level, notes })`, `layout()`, `destroy()`.
 *   Every Model handed to `render` fills every field of ui-build.md 1.2; `practice` is non-null exactly on the
 *   'practice' and 'summary' screens, `soundcheck`, `summary`, `trouble` and `failed` exactly on their own screen,
 *   and `chart` is null only on 'loading' and 'failed'.
 * @param {object} [options.env]  for tests: stand-ins for what is taken from the browser. Each is looked up here
 *   before globalThis, and none is touched before it is needed:
 *   - `fetch(url)`: loads the built-in song; must resolve with `{ ok, json() }`
 *   - `songUrl`: where that song is (default: songs/where-is-my-husband.json next to this file)
 *   - `storage`: a localStorage-like object, or null for none (default: localStorage, if reading it does not throw)
 *   - `AudioContext`: the constructor of the one audio context (default: AudioContext or webkitAudioContext)
 *   - `createSynth(audioContext)`: default synth.js
 *   - `createMicInput(config)`: default mic.js; `mic: { env, urls }` are passed on to it as its own `env` (through
 *     which getUserMedia, Worker and the rest are replaced) and `urls` (another engine file)
 *   - `openMidiInput(handlers)`: default midi-in.js, which reads navigator.requestMIDIAccess itself
 *   - `navigator`: asked whether `requestMIDIAccess` exists and for `wakeLock` (default: globalThis.navigator)
 *   - `wakeLock`: `{ request('screen') }` (default: navigator.wakeLock)
 *   - `document`: `visibilityState` and add/removeEventListener for 'visibilitychange'
 *   - `requestAnimationFrame`, `cancelAnimationFrame`
 *   - `now()`: seconds on a wall clock (default: performance.now() / 1000); it times the lapse of passing lines
 *     and stands in for the audio clock where the browser gives no audio context
 *   - `console`: `{ error }`, where an exception caught inside the app or thrown by the view is reported
 * @returns {{ model: object, dispatch: (action: object) => void, ready: Promise<void>,
 *   settled: () => Promise<void>, destroy: () => void }}
 *   `model` is the Model rendered last. `dispatch` is the `onAction` the view was given. `ready` resolves when the
 *   song has been loaded or has failed to. `settled()` resolves once nothing asynchronous is pending (a source
 *   starting, a file being read, a profile being fetched). `destroy()` lets go of everything: the source, the audio
 *   context, the wake lock, every listener, and the view.
 */
export function startApp({ root, createView, env = {} }) {
  const pick = (name, fallback) => (env && name in env ? env[name] : fallback());
  const safely = (read) => {
    try {
      return read();
    } catch {
      return undefined; // a sandboxed frame throws on things other pages simply have
    }
  };
  const nav = pick('navigator', () => safely(() => globalThis.navigator));
  const doc = pick('document', () => safely(() => globalThis.document));
  const wakeLock = pick('wakeLock', () => safely(() => nav && nav.wakeLock));
  const fetchSong = pick('fetch', () => (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null));
  const raf = pick('requestAnimationFrame', () => {
    if (typeof globalThis.requestAnimationFrame === 'function') return globalThis.requestAnimationFrame.bind(globalThis);
    return (run) => setTimeout(run, 16);
  });
  const caf = pick('cancelAnimationFrame', () => {
    return typeof globalThis.cancelAnimationFrame === 'function' ? globalThis.cancelAnimationFrame.bind(globalThis) : clearTimeout;
  });
  const wall = pick('now', () => () => globalThis.performance.now() / 1000);
  const makeSynth = pick('createSynth', () => realSynth);
  const store = createStore(pick('storage', () => safely(() => globalThis.localStorage) || null));
  const midiAvailable = Boolean(safely(() => nav && typeof nav.requestMIDIAccess === 'function'));

  // ---------------------------------------------------------------- state

  let destroyed = false;
  let settings = store.settings;
  let screen = 'loading';
  let builtIn = null; // the app's own song, once loaded
  // The person's own song, if one is stored that can still be played.
  let imported = store.song && safely(() => buildChart(store.song).steps.length) ? store.song : null;
  let song = null; // the one in use
  let chart = null;
  let songInfo = NO_SONG;
  let flats = true;
  let playbacks = {}; // sound -> the chart's playback, laid out when first wanted
  let pendingResults = []; // what `results` is while there is no session: every step pending
  let failed = null;
  let menuOpen = false;
  let importError = '';
  let importBusy = false;
  let notice = null;
  let noticeCount = 0;
  let noticeUntil = Infinity;

  let audio = null; // the one AudioContext
  let synth = NULL_SYNTH;
  let transport = createTransport({ synth });
  let loaded = ''; // which playback the transport holds: 'all' (listen), 'context' (the other hand) or ''
  const clock = () => (audio ? audio.currentTime : wall());

  let source = null;
  let input = { source: 'none', status: 'off', warnings: [], device: '', midiAvailable };
  let starting = null; // the source whose start() has not answered yet
  let afterStart = ''; // 'check' when the sound check is to follow the start whatever the store says
  let failedKind = ''; // the input the trouble screen is about
  let trouble = null;
  let devices = [];
  let micDevice = ''; // the microphone the player picked, for every start from then on
  let pushed = null; // what the source was last told to wait for
  let micLatency = null; // the delay an earlier play-along session measured on the microphone
  let tuning = store.profile && Number.isFinite(store.profile.tuningCents) ? store.profile.tuningCents : null;

  let session = null;
  let epoch = 0; // goes up with every new session or chart: step ids only mean something within one
  let playState = 'ready';
  let pausedBy = ''; // 'player', 'menu' or 'hidden'
  let place = 0; // the step to take practice up at when there is no session to ask
  let range = { from: 0, to: 0 };
  let spot = null; // { from, to } while a hard spot is looped
  const record = new Map(); // step -> { status, wrong }: the pass, which the session forgets when it comes round
  let revision = 0;
  let verdict = { kind: 'none', have: [], missing: [], wrong: [], tries: 0, of: 0 };
  let verdictUntil = Infinity;
  let progress = null; // the source's latest word on the chord being built: { step, have, missing }
  let flash = null; // a passing line of the sign: { text, until }
  let lastAdvance = null;
  let countIn = null;
  let beats = []; // count-in beats announced and still to fall
  let playFrom = 0; // the step play was last started, resumed or moved to: where its count-in leads
  let listenStep = 0;
  let summary = null;
  let savedBar = -1; // the bar the stored place was last written for
  let check = null;
  let checkView = null;
  let checkIds = SOUND_CHECK_FIRST_ID; // the first target id no sound check of this visit has used

  let lock = null;
  let locking = false;
  let lockRefused = false;
  let frameId = null;
  let depth = 0;
  let dirty = true;
  let rendering = false;
  let model = null;
  const pending = new Set();

  const view = createView(root, { onAction: (action) => dispatch(action) });

  // ---------------------------------------------------------------- plumbing

  const touch = () => {
    dirty = true;
  };
  // What went wrong inside the app or the view is logged and survived: a page that plays on beats one that stops.
  const logger = pick('console', () => safely(() => globalThis.console));
  const complain = (error) => safely(() => logger.error('[app]', error));

  function enter(work) {
    if (destroyed) return undefined;
    depth += 1;
    try {
      return work();
    } catch (error) {
      complain(error);
      return undefined;
    } finally {
      depth -= 1;
      if (depth === 0) flush();
    }
  }

  // Keeps count of what is still going on, so that settled() can wait for it; whatever it ends in is the work's own.
  function track(promise) {
    const tracked = Promise.resolve(promise).then(
      () => pending.delete(tracked),
      (error) => {
        pending.delete(tracked);
        complain(error);
      },
    );
    pending.add(tracked);
  }

  const visible = () => !doc || doc.visibilityState !== 'hidden';
  const onPractice = () => screen === 'practice' || screen === 'summary';
  const lastStep = () => chart.steps.length - 1;
  const clampStep = (step) => (Number.isFinite(step) ? clampInt(step, 0, lastStep()) : 0);
  const along = () => settings.mode === 'along';
  const moving = () => playState === 'playing' || playState === 'countin';
  // The step play is at: the session's, the one sounding in listen mode, or the place kept for later.
  const position = () => {
    if (session) return Math.min(session.state.position, lastStep());
    return settings.mode === 'listen' && screen === 'practice' ? listenStep : place;
  };
  // Where practice is taken up when something about it changes (hands, mode, input): where play is, or, on the
  // summary, at the start of the stretch the summary is of.
  const here = () => (screen === 'summary' ? range.from : position());

  function showNotice(text) {
    notice = { id: ++noticeCount, text };
    noticeUntil = wall() + NOTICE_SECONDS;
    touch();
  }

  function setSetting(key, value) {
    settings = store.setSettings({ ...settings, [key]: value });
    touch();
  }

  // ---------------------------------------------------------------- the Model

  function verdictOf(kind, more = {}) {
    verdict = { kind, have: more.have || [], missing: more.missing || [], wrong: more.wrong || [], tries: 0, of: 0 };
    verdictUntil = kind === 'wrong' || kind === 'unsure' ? wall() + VERDICT_SECONDS : Infinity;
    touch();
  }

  // What the app makes of the current step when nothing passing is on show: a chord half built, or plain waiting.
  function settleVerdict() {
    if (!session || !moving()) verdictOf('none');
    else if (progress && progress.step === session.state.position && progress.have.length) verdictOf('building', progress);
    else verdictOf('waiting');
  }

  function messageNow() {
    if (playState === 'finished' || playState === 'paused' || playState === 'ready') return stateLine(settings.mode, playState);
    if (!session) return '';
    const step = chart.steps[position()];
    const keys = step.notes.map((note) => note.midi);
    if (verdict.kind === 'wrong') return wrongLine({ wrong: verdict.wrong, keys, flats });
    if (verdict.kind === 'unsure') return unsureLine({ missing: verdict.missing, keys, flats });
    if (flash) return flash.text;
    if (verdict.kind === 'building') return buildingLine({ have: verdict.have, missing: verdict.missing, keys, flats });
    if (playState === 'countin') return '';
    // The hint that a chord wants all its keys is for the very start of a stretch, before anything has gone by.
    return waitingLine({ keys, first: step.index === range.from && lastAdvance === null });
  }

  function practiceModel() {
    const finished = playState === 'finished';
    const at = position();
    const tries = session && !finished ? session.state.results[at].unclear : 0;
    const of = settings.autoAdvance;
    if (verdict.tries !== tries || verdict.of !== of) verdict = { ...verdict, tries, of };
    return {
      revision,
      step: finished ? chart.steps.length : at,
      results: session ? session.state.results : pendingResults,
      range,
      section: chart.steps[finished ? range.to : at].section,
      state: playState,
      countIn,
      verdict,
      lastAdvance,
      message: messageNow(),
      stats: session ? session.state.stats : ZERO_STATS,
    };
  }

  // For the start page: whether the person has practised here before, and the place practice will begin at when
  // that is not the beginning of the song.
  function startModel() {
    const step = chart.steps[place];
    return { returning: store.returning, place: place === 0 ? '' : placeTitle(chart.sections[step.section].name, step.bar) };
  }

  const bestKey = (name) => `${song.id}|${settings.hands}|${along() ? 'along' : 'follow'}|${name}`;

  function menuModel() {
    // On the summary the section just played is the current one, though the place kept is already the next.
    const current = !chart ? -1 : chart.steps[screen === 'summary' ? range.to : position()].section;
    const confirmedNow = [...record.values()].filter((entry) => ['hit', 'early', 'late'].includes(entry.status)).length;
    const sections = !chart ? [] : chart.sections.map((section, index) => {
      const steps = section.lastStep - section.firstStep + 1;
      const best = store.best(bestKey(section.name));
      let done = best && best.steps > 0 ? best.confirmed / best.steps : 0;
      const beingPlayed = index === current && range.from === section.firstStep && range.to === section.lastStep;
      if (beingPlayed) done = Math.max(done, confirmedNow / steps);
      return {
        index,
        letter: sectionLetter(index),
        name: section.name,
        from: section.firstStep,
        to: section.lastStep,
        bars: barsSpan(section.firstBar, section.lastBar),
        done: Math.min(1, done),
        current: index === current,
      };
    });
    const songs = [builtIn, imported]
      .filter(Boolean)
      .map((one) => ({ id: one.id, title: one.title, builtIn: one === builtIn, current: one === song }));
    const storage = storageLine(store.status);
    return { sections, importError, importBusy, songs, tuning: tuningLine(tuning), version: APP_VERSION, storage };
  }

  function buildModel() {
    if (screen === 'soundcheck' && check && !checkView) {
      checkView = soundCheckView(check.state, { tuningCents: tuning, warnings: input.warnings, devices, flats });
    }
    return {
      screen,
      theme: settings.theme,
      song: songInfo,
      chart,
      settings,
      input,
      start: screen === 'start' ? startModel() : null,
      practice: onPractice() && chart ? practiceModel() : null,
      soundcheck: screen === 'soundcheck' ? checkView : null,
      summary: screen === 'summary' ? summary : null,
      trouble: screen === 'trouble' ? trouble : null,
      failed: screen === 'failed' ? failed : null,
      menu: menuOpen ? menuModel() : null,
      notice,
    };
  }

  function flush() {
    if (destroyed) return;
    updateWakeLock();
    scheduleFrame();
    // A render may itself make the view send an action; what that changes is drawn here, not inside it.
    for (let turn = 0; dirty && !rendering && turn < 4; turn++) {
      dirty = false;
      rendering = true;
      try {
        model = buildModel();
        view.render(model);
      } catch (error) {
        complain(error);
      } finally {
        rendering = false;
      }
    }
  }

  // ---------------------------------------------------------------- wake lock, visibility, frames

  function updateWakeLock() {
    const listening = screen === 'practice' && (moving() || (playState === 'paused' && pausedBy === 'hidden'));
    const want = visible() && (listening || screen === 'soundcheck');
    if (want && !lock && !locking && !lockRefused && wakeLock && typeof wakeLock.request === 'function') {
      locking = true;
      // A frame without the right throws or refuses; either way the screen is the device's own business then.
      Promise.resolve()
        .then(() => wakeLock.request('screen'))
        .then(
          (sentinel) => {
            locking = false;
            if (!sentinel) return;
            lock = sentinel;
            // The browser takes the lock back when the page is hidden; it is asked for again on return.
            if (typeof sentinel.addEventListener === 'function') {
              sentinel.addEventListener('release', () => {
                if (lock === sentinel) lock = null;
              });
            }
            if (!destroyed) updateWakeLock();
            else dropLock();
          },
          () => {
            locking = false;
            lockRefused = true;
          },
        );
    } else if (!want && lock) {
      dropLock();
    }
  }

  function dropLock() {
    const held = lock;
    lock = null;
    if (!held) return;
    try {
      const released = held.release();
      if (released && released.catch) released.catch(() => {});
    } catch {
      // it was gone already
    }
  }

  function onVisibility() {
    enter(() => {
      if (visible()) {
        lockRefused = false; // a refusal may have been for a page that was not showing
        touch();
        return;
      }
      if (pausePlay('hidden')) return; // which saved the profile and the place
      saveProfile();
      savePlace(true);
    });
  }

  function needFrames() {
    if (destroyed || !visible()) return false;
    if (screen === 'practice' && (playState === 'countin' || (playState === 'playing' && settings.mode !== 'follow'))) return true;
    return verdictUntil < Infinity || flash !== null || noticeUntil < Infinity;
  }

  function scheduleFrame() {
    if (frameId === null && needFrames()) frameId = raf(() => onFrame());
  }

  function showFrame(songTime) {
    try {
      view.frame({ songTime });
    } catch (error) {
      complain(error);
    }
  }

  function onFrame() {
    frameId = null;
    enter(() => {
      const now = clock();
      if (screen === 'practice' && session && along() && moving()) {
        onSessionEvents(session.tick(now), now);
        if (session && screen === 'practice' && moving()) {
          while (beats.length && beats[0].time <= now) {
            const beat = beats.shift();
            countIn = { beat: beat.beat, of: beat.of, barBeat: beat.barBeat };
            touch();
          }
          // The count-in is over when the song reaches the step it led to, and not before: a strike that takes
          // that step early does not stop the session counting, nor its clicks.
          const due = chart.steps[playFrom].time;
          if (playState === 'countin' && session.state.songTime >= due - EPSILON) {
            playState = 'playing';
            countIn = null;
            beats = [];
            touch();
          }
          accompany(now, due);
          showFrame(session.state.songTime);
        }
      } else if (screen === 'practice' && !session && settings.mode === 'listen' && playState === 'playing') {
        const { songTime, ended } = transport.pump(now);
        const sounding = stepSounding(songTime);
        if (sounding !== listenStep) {
          listenStep = sounding;
          revision += 1;
          savePlace(false);
          touch();
        }
        showFrame(songTime);
        if (ended) {
          playState = 'finished';
          touch();
        }
      }
      const at = wall();
      if (verdictUntil <= at) settleVerdict();
      if (flash && flash.until <= at) {
        flash = null;
        touch();
      }
      if (noticeUntil <= at) {
        notice = null;
        noticeUntil = Infinity;
        touch();
      }
    });
  }

  // ---------------------------------------------------------------- sound

  // The one audio context. It can only be made inside a tap, so only the taps that start an input or listening
  // make it; every other tap merely wakes one the browser has put to sleep.
  function ensureAudio(create) {
    if (!audio && create) {
      const AudioContextClass = pick('AudioContext', () => safely(() => globalThis.AudioContext || globalThis.webkitAudioContext));
      try {
        const made = AudioContextClass ? new AudioContextClass() : null;
        if (made) {
          synth = makeSynth(made);
          transport = createTransport({ synth });
          loaded = '';
          audio = made;
        }
      } catch (error) {
        // No sound this time; the next tap that wants some tries again.
        complain(error);
        audio = null;
        synth = NULL_SYNTH;
      }
    }
    if (audio && audio.state !== 'running' && audio.state !== 'closed') {
      try {
        const resumed = audio.resume();
        if (resumed && resumed.catch) resumed.catch(() => {});
      } catch {
        // it stays asleep until the next tap
      }
    }
    return audio;
  }

  // While the microphone listens without headphones the app's own sound would be heard as playing.
  const maySound = () => input.source !== 'mic' || settings.headphones;

  function silence() {
    transport.stop();
    loaded = '';
    synth.allOff(); // the clicks of a count-in that is no longer wanted, and whatever still rings
  }

  function playbackOf(sound) {
    if (!playbacks[sound]) playbacks[sound] = createPlayback(chart, { sound });
    return playbacks[sound];
  }

  // Play-along: the other hand, kept to the session's song clock.
  function accompany(now, due) {
    const wanted = settings.accompany && maySound() && chart.hands !== 'both';
    if (!wanted) {
      if (loaded === 'context') {
        transport.stop();
        loaded = '';
      }
      return;
    }
    if (loaded !== 'context') {
      transport.load(playbackOf('context'));
      loaded = 'context';
    }
    transport.follow(session.state.songTime, now, session.state.tempoScale, due);
  }

  function onNote(midi, velocity, isOn) {
    if (!settings.keySounds) return;
    if (isOn) synth.noteOn(midi, velocity);
    else synth.noteOff(midi);
  }

  // ---------------------------------------------------------------- the song and its chart

  // The first step at or after a tick; the last step when there is none.
  function stepAtTick(tick) {
    const found = chart.steps.findIndex((step) => step.tick >= tick);
    return found < 0 ? lastStep() : found;
  }

  // The tick of the bar line of the bar a step is in: the same place in every chart of the song.
  function barTick(step) {
    const number = chart.steps[step].bar;
    const bar = chart.bars.find((one) => one.number === number);
    return bar ? bar.tick : chart.steps[step].tick;
  }

  // Builds the chart of the song in use for the hands and transposition chosen, and takes the place up at `tick`.
  function rebuildChart(tick) {
    let next = buildChart(song, { hands: settings.hands, transpose: settings.transpose });
    if (!next.steps.length && settings.hands !== 'both') {
      showNotice(emptyHandNotice(settings.hands));
      setSetting('hands', 'both');
      next = buildChart(song, { hands: 'both', transpose: settings.transpose });
    }
    chart = next;
    epoch += 1;
    playbacks = {};
    flats = flatsFor(chart.song.key);
    pendingResults = chart.steps.map(() => ({ status: 'pending', offset: null, wrong: 0, unclear: 0 }));
    const first = chart.song.tempo && chart.song.tempo[0] ? chart.song.tempo[0].bpm : 120;
    const own = song === builtIn;
    songInfo = {
      id: song.id,
      title: song.title,
      artist: own ? (song.artist ? `${song.artist}, arranged for piano` : 'Arranged for piano') : 'From your MIDI file',
      keyName: keyTitle(chart.song.key),
      bpm: Math.round(first),
      builtIn: own,
    };
    spot = null;
    place = stepAtTick(tick);
    range = stretchOf(place);
    record.clear();
    lastAdvance = null;
    summary = null;
    savedBar = -1;
    revision += 1;
    touch();
  }

  function useSong(next) {
    const stay = heldByPlayer();
    if (song && song.id !== next.id) savePlace(true); // each song keeps its own place
    endPractice();
    song = next;
    store.setCurrent(song.id);
    const kept = store.place(song.id);
    rebuildChart(kept ? kept.tick : 0);
    if (onPractice()) {
      screen = 'practice';
      setup(place, { stay });
    } else if (screen === 'soundcheck') {
      startCheck();
    }
  }

  function loadSong() {
    screen = 'loading';
    failed = null;
    touch();
    const url = pick('songUrl', () => new URL(BUILT_IN_SONG, import.meta.url).href);
    const loading = Promise.resolve()
      .then(() => fetchSong(url))
      .then((response) => {
        if (!response || !response.ok) throw new Error('the song file did not arrive');
        return response.json();
      })
      .then((data) => decodeSong(data))
      .then(
        (decoded) => decoded,
        () => null,
      )
      .then((decoded) => {
        enter(() => {
          builtIn = decoded && safely(() => buildChart(decoded).steps.length) ? decoded : null;
          // A song the person brought still plays when the app's own cannot be fetched.
          const wanted = imported && (store.current === imported.id || !builtIn) ? imported : builtIn;
          if (!wanted) {
            screen = 'failed';
            failed = failedWords();
            touch();
            return;
          }
          screen = 'start';
          useSong(wanted);
        });
      });
    track(loading);
    return loading;
  }

  // ---------------------------------------------------------------- the stretch and the pass

  // The stretch a step is practised in: the looped spot, the whole song, or its section.
  function stretchOf(step) {
    if (spot && settings.loop && step >= spot.from && step <= spot.to) return { from: spot.from, to: spot.to };
    spot = null;
    if (settings.through && !settings.loop) return { from: 0, to: lastStep() };
    const section = chart.sections[chart.steps[step].section];
    return { from: section.firstStep, to: section.lastStep };
  }

  // What the session is told to go round: nothing when the song is played through, which it then ends by itself.
  const sessionLoop = () => (settings.through && !settings.loop && !spot ? null : { from: range.from, to: range.to });

  function stretchTitle() {
    if (spot) return barsTitle(chart.steps[range.from].bar, chart.steps[range.to].bar);
    if (range.from === 0 && range.to === lastStep() && settings.through && !settings.loop) return song.title;
    return chart.sections[chart.steps[range.from].section].name;
  }

  const noteOf = (step) => {
    if (!record.has(step)) record.set(step, { status: 'pending', wrong: 0 });
    return record.get(step);
  };

  function forgetFrom(step) {
    for (const key of [...record.keys()]) if (key >= step) record.delete(key);
  }

  function savePlace(always) {
    if (!chart || !song || screen === 'summary') return; // the summary has stored where the next visit goes on
    const step = chart.steps[position()];
    if (!always && step.bar === savedBar) return;
    savedBar = step.bar;
    store.setPlace(song.id, step.tick);
  }

  function saveProfile() {
    if (!source || source.kind !== 'mic') return;
    track(
      source.getProfile().then((profile) => {
        if (!profile || destroyed) return;
        enter(() => {
          store.setProfile(profile);
          const cents = Number.isFinite(profile.tuningCents) ? profile.tuningCents : null;
          if (cents !== tuning) {
            tuning = cents;
            checkView = null;
            touch();
          }
        });
      }),
    );
  }

  function pushTarget() {
    if (!source) return;
    const target = screen === 'soundcheck' && check ? check.target() : screen === 'practice' && session ? session.target() : null;
    const key = target ? `${epoch}:${target.id}:${target.notes.join()}:${target.then.map((next) => next.id).join()}` : '';
    if (key === pushed) return;
    pushed = key;
    source.setTarget(target);
  }

  // ---------------------------------------------------------------- practice: sessions

  // Lets go of the session or the playing that is going on; the place is kept.
  function endPractice() {
    if (chart && screen !== 'summary') place = position();
    const measured = session && session.state.mode === 'tempo' && session.state.latencyKnown;
    if (measured && input.source === 'mic') micLatency = session.state.latency;
    if (session || loaded || transport.playing) silence();
    session = null;
    playState = 'ready';
    pausedBy = '';
    countIn = null;
    beats = [];
    progress = null;
    flash = null;
    verdictOf('none');
    pushTarget();
  }

  // Play has just been started, resumed, moved or brought round: in play-along a count-in leads to the step. What
  // still sounds is silenced first, before the session's next events put the clicks of that count-in on the
  // clock: silencing takes scheduled clicks with it.
  function lead() {
    playFrom = session.state.position;
    progress = null;
    verdictOf('waiting');
    if (!along()) {
      playState = 'playing';
      return;
    }
    silence();
    playState = 'countin';
    countIn = { beat: 0, of: 0, barBeat: 0 }; // `of` comes with the first beat announced, within a frame
    beats = [];
  }

  // The same, and the first beat announced at once, so that its click gets all the notice there is.
  function go(now) {
    lead();
    if (along()) onSessionEvents(session.tick(now), now);
  }

  function startPlay() {
    const now = clock();
    pausedBy = '';
    if (session) {
      if (session.state.paused) session.resume(now);
      else session.start(now);
      go(now);
      pushTarget();
    } else if (settings.mode === 'listen') {
      if (playState === 'finished' || transport.position >= listenSpan().to - EPSILON) {
        // It was heard to the end: the big button plays the stretch again.
        transport.seek(listenSpan().from, now);
        listenStep = range.from;
        revision += 1;
      }
      transport.play(transport.position, now);
      playState = 'playing';
    }
    touch();
  }

  function pausePlay(by) {
    if (screen !== 'practice' || !moving()) return false;
    const now = clock();
    if (session) {
      session.pause(now);
      silence();
    } else {
      transport.pause(now);
    }
    playState = 'paused';
    pausedBy = by;
    countIn = null;
    beats = [];
    flash = null;
    verdictOf('none');
    pushTarget();
    saveProfile();
    savePlace(true);
    touch();
    return true;
  }

  // Sets practice up at a step for the mode, hands and stretch in force. Follow listens at once; play-along and
  // listen wait for the big button unless `run` says the tap that led here was the start.
  function setup(step, { run = false, stay = false } = {}) {
    endPractice();
    const at = clampStep(step);
    range = stretchOf(at);
    record.clear();
    lastAdvance = null;
    summary = null;
    epoch += 1;
    revision += 1;
    place = at;
    listenStep = at;
    if (settings.mode === 'listen') {
      transport.load(playbackOf('all'), listenSpan());
      loaded = 'all';
      transport.setTempo(settings.tempo, clock());
      if (at !== range.from) transport.seek(chart.steps[at].time, clock());
      if (run) startPlay();
    } else {
      const known = input.source === 'mic' ? (micLatency === null ? {} : { latency: micLatency }) : { latency: 0 };
      session = createSession(chart, {
        mode: along() ? 'tempo' : 'wait',
        loop: sessionLoop(),
        tempoScale: settings.tempo,
        startStep: at,
        autoAdvance: settings.autoAdvance,
        ...known,
      });
      if (!along() || run) startPlay();
      // Follow always listens, but not behind an open menu and not when the player had paused it.
      if (moving() && (menuOpen || stay)) pausePlay(stay ? 'player' : 'menu');
    }
    pushTarget();
    savePlace(true);
    touch();
  }

  // Whether a new set-up should stay paused because the player (or the hidden page) had paused the one before.
  const heldByPlayer = () => playState === 'paused' && (pausedBy === 'player' || pausedBy === 'hidden');

  function finish() {
    const title = stretchTitle();
    const whole = !spot && settings.through && !settings.loop;
    const index = chart.steps[range.to].section;
    const more = !whole && !spot && index + 1 < chart.sections.length;
    const following = more ? { section: index + 1, name: chart.sections[index + 1].name } : null;
    const key = bestKey(whole ? '*' : title);
    const pass = summarizePass({ chart, range, record, timed: along(), title, next: following, best: spot ? null : store.best(key) });
    if (!spot) store.setBest(key, { confirmed: pass.confirmed, steps: pass.steps });
    return pass;
  }

  function showSummary(pass) {
    summary = pass;
    silence();
    playState = 'finished';
    pausedBy = '';
    countIn = null;
    beats = [];
    flash = null;
    verdictOf('none');
    screen = 'summary';
    revision += 1;
    // The next visit starts where this one would go on.
    place = pass.next ? chart.sections[pass.next.section].firstStep : range.from;
    store.setPlace(song.id, chart.steps[place].tick);
    savedBar = -1;
    pushTarget();
    saveProfile();
    touch();
  }

  function onSessionEvents(events, now) {
    if (!events.length) return; // most frames and many strikes change nothing: nothing is drawn for them
    for (const event of events) {
      if (event.type === 'advance' || event.type === 'miss') {
        const status = event.type === 'miss' ? 'miss' : event.status;
        noteOf(event.step).status = status;
        lastAdvance = { step: event.step, status };
        progress = null;
        // Moved on by the app after unsure tries: said once, so that the step is not thought to be confirmed.
        const line = movedOnLine(status, false);
        flash = line ? { text: line, until: wall() + VERDICT_SECONDS } : null;
        verdictOf('waiting');
        revision += 1;
        savePlace(false);
      } else if (event.type === 'wrong') {
        noteOf(event.step).wrong += 1;
        revision += 1;
        if (event.step === session.state.position) {
          const built = progress && progress.step === event.step ? progress : {};
          verdictOf('wrong', { ...built, wrong: Array.isArray(event.notes) ? [...event.notes] : [] });
        }
      } else if (event.type === 'unclear') {
        revision += 1;
        if (event.step === session.state.position) verdictOf('unsure', heardOf(event));
      } else if (event.type === 'countin') {
        if (settings.clicks) synth.click(event.time, event.downbeat);
        if (countIn && countIn.of === 0) countIn = { beat: 0, of: event.of, barBeat: 0 };
        beats.push({ beat: event.beat, of: event.of, barBeat: event.barBeat, time: event.time });
      } else if (event.type === 'loop') {
        const pass = finish();
        if (!settings.loop) {
          // The stretch is done: the session is held where it came round to, and the summary takes over.
          session.pause(now);
          showSummary(pass);
          return;
        }
        showNotice(roundNotice({ pass: event.pass, confirmed: pass.confirmed, steps: pass.steps }));
        record.clear();
        revision += 1;
        lead();
      } else if (event.type === 'done') {
        showSummary(finish());
        return;
      }
    }
    // The source is told at once, whoever moved play on. A step the clock gave up is news to it: were it left
    // listening for that one, it would take what is struck next for wrong, and every step after for missed.
    pushTarget();
    touch();
  }

  // What is known of the keys of the step after an unsure strike: what the source reported of the chord being
  // built, or else what can be read from its guess at the keys it heard.
  function heardOf(event) {
    if (progress && progress.step === event.step) return { have: progress.have, missing: progress.missing };
    const keys = chart.steps[event.step].notes.map((note) => note.midi);
    const guess = Array.isArray(event.notes) ? event.notes : [];
    const have = keys.filter((midi) => guess.includes(midi));
    return have.length ? { have, missing: keys.filter((midi) => !guess.includes(midi)) } : {};
  }

  function onProgress(event) {
    if (!moving() || event.id !== session.state.position) return;
    const listed = (list) => (Array.isArray(list) ? [...list] : []);
    progress = { step: event.id, have: listed(event.have), missing: listed(event.missing) };
    // The keys of a chord fade one after the other, and one that is hardly heard any more comes and goes. What is
    // shown grows at once and shrinks after a moment, or it would flicker; a wrong or unsure verdict has its time.
    if (progress.have.length >= Math.max(1, verdict.have.length)) settleVerdict();
    else if (verdict.kind === 'building') verdictUntil = Math.min(verdictUntil, wall() + FADING_SECONDS);
  }

  // "I played it": the step ends as not confirmed when the app heard something it could not make out on this go,
  // and as moved on by the player when it heard nothing at all.
  function playedIt() {
    const now = clock();
    const at = session.state.position;
    const heard = session.state.results[at].unclear > 0;
    const events = heard ? session.pass(now) : session.skip(now);
    onSessionEvents(events, now);
    if (screen === 'practice' && lastAdvance && lastAdvance.step === at) {
      flash = { text: movedOnLine(lastAdvance.status, true), until: wall() + VERDICT_SECONDS };
    }
  }

  // ---------------------------------------------------------------- practice: moving about

  // The first step of the bar before or after the one a step is in. Going back stops at the start of the bar the
  // step is in when play is more than one step into it.
  function barMove(step, direction) {
    const bar = chart.steps[step].bar;
    let first = step;
    while (first > 0 && chart.steps[first - 1].bar === bar) first -= 1;
    if (direction > 0) {
      let next = step;
      while (next < lastStep() && chart.steps[next].bar === bar) next += 1;
      return chart.steps[next].bar === bar ? step : next;
    }
    if (step - first > 1 || first === 0) return first;
    let before = first - 1;
    while (before > 0 && chart.steps[before - 1].bar === chart.steps[before].bar) before -= 1;
    return before;
  }

  // Moves play to a step. Inside the stretch the session is told; outside it the stretch follows (or, while a
  // stretch is looped and `within` is set, play stays inside).
  function moveTo(step, { within = false, run = false } = {}) {
    let to = clampStep(step);
    if (within) to = Math.min(range.to, Math.max(range.from, to));
    if (screen !== 'practice' || to < range.from || to > range.to || (!session && settings.mode !== 'listen')) {
      const stay = screen === 'practice' && heldByPlayer();
      const going = screen === 'practice' && moving() && settings.mode !== 'follow';
      if (to < range.from || to > range.to) spot = null;
      screen = 'practice';
      setup(to, { run: run || going, stay });
      return;
    }
    const now = clock();
    if (session) {
      session.seek(to, now);
      forgetFrom(to);
      lastAdvance = null;
      flash = null;
      revision += 1;
      if (moving()) go(now);
      pushTarget();
    } else {
      transport.seek(to === range.from ? listenSpan().from : chart.steps[to].time, now);
      if (playState === 'finished') playState = 'paused';
      listenStep = to;
      revision += 1;
    }
    place = to;
    savePlace(true);
    touch();
  }

  // A place picked on the song map, the part or the summary. Before practice has begun (the start screen, the
  // sound check, a trouble) it is only kept: practice begins there once an input listens.
  function goTo(step) {
    if (onPractice()) {
      moveTo(step);
      return;
    }
    place = clampStep(step);
    spot = null;
    savePlace(true);
    touch();
  }

  function goBack() {
    const at = position();
    const to = Math.max(range.from, barMove(at, -1));
    if (settings.mode === 'follow') {
      moveTo(to, { within: true });
      if (moving()) flash = { text: backLine(chart.steps[to].bar), until: wall() + VERDICT_SECONDS };
      return;
    }
    // Play-along and listen: a bar back, into the section before when the stretch is not being looped.
    moveTo(settings.loop ? to : barMove(at, -1), { within: settings.loop });
  }

  function goForward() {
    const at = position();
    const to = barMove(at, 1);
    if (settings.loop && to > range.to) return;
    if (to === at) return; // the last bar of the song
    moveTo(to, { within: settings.loop });
  }

  // ---------------------------------------------------------------- practice: listen mode

  // The stretch in song time: from its first step (or from where its section begins, when that is earlier) to the
  // step after its last; the last stretch of a song has no end but the song's.
  function listenSpan() {
    const first = chart.steps[range.from];
    const section = chart.sections[first.section];
    const from = range.from === 0 ? 0 : range.from === section.firstStep ? Math.min(section.time, first.time) : first.time;
    const events = playbackOf('all').events;
    const songEnd = Math.max(chart.duration, events.length ? events[events.length - 1].time : 0) + 0.001;
    let to = Infinity;
    if (range.to < lastStep()) {
      const after = chart.steps[range.to + 1];
      const next = chart.sections[after.section];
      to = after.index === next.firstStep && next.time > chart.steps[range.to].time ? Math.min(after.time, next.time) : after.time;
    } else if (settings.loop) {
      to = songEnd;
    }
    return { from, to, loop: settings.loop };
  }

  // The step that is sounding at a moment of the song: the last one struck, within the stretch.
  function stepSounding(songTime) {
    return Math.min(range.to, Math.max(range.from, chart.stepAt(songTime + 1e-4) - 1));
  }

  // The stretch changed under listen mode (through, loop): the same place, the new span.
  function relisten() {
    const now = clock();
    const was = playState;
    const at = transport.songTimeAt(now);
    transport.load(playbackOf('all'), listenSpan());
    loaded = 'all';
    transport.setTempo(settings.tempo, now);
    transport.seek(at, now);
    if (was === 'playing') transport.play(transport.position, now);
  }

  // ---------------------------------------------------------------- input sources

  function closeSource() {
    const old = source;
    source = null;
    starting = null;
    pushed = null;
    devices = [];
    if (old) old.stop();
    input = { source: 'none', status: 'off', warnings: [], device: '', midiAvailable };
    touch();
  }

  function showTrouble(error, kind) {
    endPractice();
    closeSource();
    dropCheck();
    failedKind = kind;
    const others = kind === 'midi' ? ['mic', 'keys', 'listen'] : ['midi', 'keys', 'listen'];
    const ways = others.filter((way) => way !== 'midi' || midiAvailable);
    trouble = {
      code: String(error.code || 'unknown'),
      message: String(error.message || ''),
      hint: retryHint(error.hint),
      detail: String(error.detail || ''),
      canRetry: !NOT_RETRYABLE.includes(error.code),
      ways,
    };
    screen = 'trouble';
    touch();
  }

  function onSourceState(from, state) {
    if (from !== source) return;
    enter(() => {
      const next = { source: from.kind, status: state.status, warnings: state.warnings, device: state.device, midiAvailable };
      const changed = next.status !== input.status || next.warnings !== input.warnings || next.device !== input.device;
      if (!changed) return;
      if (next.warnings !== input.warnings) checkView = null;
      input = next;
      touch();
      // An error while starting is reported by start() itself, once, with everything else it has to say.
      if (state.status === 'error' && starting !== from) showTrouble(state.error || describeError('unknown'), from.kind);
    });
  }

  function onSourceEvent(from, event) {
    if (from !== source || !event || destroyed) return;
    if (event.type === 'hear') {
      if (check) check.handle(event);
      try {
        view.heard({ level: Number.isFinite(event.level) ? event.level : -120, notes: Array.isArray(event.notes) ? event.notes : [] });
      } catch (error) {
        complain(error);
      }
      return;
    }
    enter(() => {
      if (screen === 'soundcheck' && check) {
        if (!check.handle(event)) return;
        checkView = null;
        pushTarget();
        saveProfile(); // the tuning shows as soon as the engine has measured it
        touch();
        return;
      }
      if (screen !== 'practice' || !session) return;
      if (event.type === 'progress') {
        onProgress(event);
        return;
      }
      const now = clock();
      onSessionEvents(session.handle(event, now), now);
    });
  }

  // Lets go of the sound check there is; its ids are not used again.
  function dropCheck() {
    if (check) checkIds = check.nextId;
    check = null;
    checkView = null;
  }

  function startCheck() {
    endPractice();
    dropCheck();
    check = createSoundCheck({ keys: soundCheckKeys(chart), firstId: checkIds });
    screen = 'soundcheck';
    pushTarget();
    refreshDevices();
    touch();
  }

  function endCheck() {
    store.setChecked(true);
    saveProfile();
    dropCheck();
    enterPractice();
  }

  function refreshDevices() {
    const from = source;
    if (!from || from.kind !== 'mic') return;
    track(
      from.devices().then((list) => {
        if (from !== source) return;
        enter(() => {
          devices = list;
          checkView = null;
          touch();
        });
      }),
    );
  }

  // Listen mode always sounds, so a microphone that is running is paused for it, and taken up again afterwards.
  function quietMic(quiet) {
    if (!source || source.kind !== 'mic') return;
    if (quiet) source.pause();
    else source.resume();
  }

  function enterPractice() {
    screen = 'practice';
    quietMic(settings.mode === 'listen');
    setup(place, {});
  }

  // Starts an input. Always the direct result of a tap: the audio context is made and the microphone asked for
  // before anything here waits.
  function begin(kind) {
    // Another microphone picked during the sound check: the check stays on show while that one starts.
    const checking = kind === 'mic' && afterStart === 'check' && screen === 'soundcheck' && check !== null;
    if (screen === 'summary') place = range.from; // the stretch it is the summary of, with the new input
    endPractice();
    closeSource();
    if (!checking) dropCheck();
    trouble = null;
    const context = ensureAudio(true);
    screen = checking ? 'soundcheck' : onPractice() || screen === 'soundcheck' ? 'practice' : 'start';
    if (kind === 'mic' && !context) {
      const missing = !pick('AudioContext', () => safely(() => globalThis.AudioContext || globalThis.webkitAudioContext));
      const cause = missing ? 'no AudioContext' : 'the AudioContext could not be made';
      showTrouble(describeError(missing ? 'unsupported' : 'context-failed', cause), 'mic');
      return;
    }
    if (!context) showNotice(silentNotice());
    const hooks = {
      clock,
      octaves: settings.octaves,
      onEvent: (event) => onSourceEvent(made, event),
      onState: (state) => onSourceState(made, state),
      onNote,
    };
    const micOptions = env.mic || {};
    const micHooks = { ...hooks, audioContext: context, profile: store.profile, createMicInput: env.createMicInput };
    const made =
      kind === 'mic'
        ? createMicSource({ ...micHooks, urls: micOptions.urls, env: micOptions.env })
        : kind === 'midi'
          ? createMidiSource({ ...hooks, openMidiInput: env.openMidiInput })
          : createKeysSource(hooks);
    source = made;
    starting = made;
    if (kind === 'mic' && micDevice) made.choose(micDevice);
    input = { source: kind, status: 'starting', warnings: [], device: '', midiAvailable };
    touch();
    track(
      made.start().then((state) => {
        if (made !== source) return;
        enter(() => {
          starting = null;
          if (state.status === 'error') {
            showTrouble(state.error || describeError('unknown'), kind);
            return;
          }
          const checkFirst = kind === 'mic' && (afterStart === 'check' || !store.checked);
          afterStart = '';
          if (checkFirst) startCheck();
          else enterPractice();
        });
      }),
    );
  }

  // ---------------------------------------------------------------- importing a song

  function importFile(file) {
    if (importBusy) return;
    const refuse = (error) => {
      importBusy = false;
      importError = importErrorLine(error);
      touch();
    };
    importError = '';
    touch();
    if (!file || typeof file.arrayBuffer !== 'function') {
      refuse('unreadable');
      return;
    }
    if (file.size > IMPORT_MAX_BYTES) {
      refuse('too-large');
      return;
    }
    importBusy = true;
    const take = (buffer) => {
      if (!buffer || buffer.byteLength > IMPORT_MAX_BYTES) {
        refuse(buffer ? 'too-large' : 'unreadable');
        return;
      }
      let next;
      try {
        const naming = { id: IMPORTED_ID, title: titleFromFileName(file.name), credit: 'Imported from a MIDI file' };
        next = songFromMidi(parseMidi(buffer), naming);
        if (!buildChart(next).steps.length) throw new Error('This MIDI file has no notes a piano could play.');
      } catch (error) {
        refuse(error);
        return;
      }
      importBusy = false;
      store.forget(IMPORTED_ID); // the place and the best passes of the song this one replaces
      store.setSong(next);
      imported = next;
      useSong(next);
      touch();
    };
    let reading;
    try {
      reading = Promise.resolve(file.arrayBuffer());
    } catch (error) {
      reading = Promise.reject(error);
    }
    track(
      reading.then(
        (buffer) => enter(() => take(buffer)),
        () => enter(() => refuse('unreadable')),
      ),
    );
  }

  function forgetSong(id) {
    if (!imported || imported.id !== id) return;
    const inUse = song === imported;
    imported = null;
    store.setSong(null);
    touch();
    if (inUse && builtIn) useSong(builtIn);
    store.forget(id); // after the change of song, which keeps the place of the song it leaves
    if (!inUse || builtIn) return;
    // Nothing is left to play: back to where a song is loaded.
    endPractice();
    closeSource();
    chart = null;
    song = null;
    songInfo = NO_SONG;
    loadSong();
  }

  // ---------------------------------------------------------------- settings

  function onSet(key, raw) {
    const value = cleanSetting(key, raw);
    if (value === undefined || value === settings[key]) return;
    setSetting(key, value);
    if (!chart) return;
    const now = clock();
    if (key === 'octaves') {
      if (source) source.setOptions({ octaveTolerant: value });
    } else if (key === 'autoAdvance') {
      if (session) session.setAutoAdvance(value);
    } else if (key === 'tempo') {
      if (session) session.setTempoScale(value, now);
      else if (loaded === 'all') transport.setTempo(value, now);
    } else if (key === 'through' || key === 'loop') {
      if (screen !== 'practice') return;
      range = stretchOf(position());
      revision += 1;
      if (session) session.setLoop(sessionLoop(), now);
      else if (loaded === 'all') relisten();
    } else if (key === 'hands' || key === 'transpose') {
      const stay = heldByPlayer();
      const tick = barTick(here());
      const was = screen;
      endPractice();
      rebuildChart(tick);
      if (was === 'practice' || was === 'summary') {
        screen = 'practice';
        setup(place, { stay });
      } else if (was === 'soundcheck') {
        startCheck();
      }
    } else if (key === 'mode') {
      if (!onPractice()) return;
      const stay = heldByPlayer();
      const at = here();
      endPractice();
      if (value !== 'listen' && !source) {
        place = at;
        begin(settings.input); // "just listen" had no input: now one is needed, and this tap can ask for it
        return;
      }
      screen = 'practice';
      quietMic(value === 'listen');
      setup(at, { stay });
    } else if (key === 'input') {
      if (screen !== 'start' && screen !== 'loading' && screen !== 'failed' && settings.mode !== 'listen') begin(value);
    }
  }

  // ---------------------------------------------------------------- actions

  function onMain() {
    if (screen === 'summary') {
      if (summary && summary.next) onNext();
      else onAgain();
      return;
    }
    if (screen !== 'practice') return;
    ensureAudio(false);
    if (playState === 'paused' || playState === 'ready' || playState === 'finished') {
      if (session && session.state.done) setup(range.from, { run: true });
      else startPlay();
    } else if (settings.mode === 'follow') {
      playedIt();
    } else {
      pausePlay('player');
    }
  }

  function onPause() {
    if (screen === 'practice' && moving()) pausePlay('player');
    else onMain();
  }

  function onAgain() {
    if (!onPractice()) return;
    ensureAudio(false);
    screen = 'practice';
    setup(range.from, { run: true });
  }

  function onNext() {
    if (screen !== 'summary' || !summary || !summary.next) return;
    ensureAudio(false);
    spot = null;
    screen = 'practice';
    setup(chart.sections[summary.next.section].firstStep, { run: true });
  }

  function onLoopSpot(from, to) {
    if (!onPractice() || !Number.isFinite(from) || !Number.isFinite(to)) return;
    ensureAudio(false);
    const first = clampStep(Math.min(from, to));
    spot = { from: first, to: clampStep(Math.max(from, to)) };
    if (!settings.loop) setSetting('loop', true);
    screen = 'practice';
    setup(first, { run: true });
  }

  function onMenu(open) {
    const next = Boolean(open);
    if (next === menuOpen) return;
    menuOpen = next;
    touch();
    if (screen !== 'practice') return;
    if (menuOpen) {
      pausePlay('menu');
    } else if (playState === 'paused' && pausedBy === 'menu' && settings.mode === 'follow') {
      startPlay(); // follow listens whenever its screen shows; play-along and listen wait for the big button
    }
  }

  function dispatch(action) {
    if (!action || typeof action !== 'object' || typeof action.type !== 'string') return;
    enter(() => {
      const hasChart = Boolean(chart);
      switch (action.type) {
        case 'start':
          if (!hasChart || !['mic', 'midi', 'keys'].includes(action.input)) return;
          setSetting('input', action.input);
          if (settings.mode === 'listen') setSetting('mode', 'follow'); // choosing an input is choosing to play
          begin(action.input);
          break;
        case 'listen':
          if (!hasChart) return;
          endPractice();
          closeSource();
          if (!ensureAudio(true)) showNotice(silentNotice());
          trouble = null;
          dropCheck();
          setSetting('mode', 'listen');
          screen = 'practice';
          setup(place, { run: true });
          break;
        case 'retry':
          if (screen === 'failed') loadSong();
          else if (screen === 'trouble' && hasChart) begin(failedKind || settings.input);
          break;
        case 'soundcheck-skip':
        case 'soundcheck-done':
          if (screen === 'soundcheck') endCheck();
          break;
        case 'soundcheck-again':
          if (hasChart && source && source.kind === 'mic' && starting !== source && input.status !== 'error') {
            if (input.status === 'paused') source.resume();
            startCheck();
          }
          break;
        case 'pick-mic':
          if (hasChart && source && source.kind === 'mic' && typeof action.id === 'string') {
            micDevice = action.id;
            afterStart = screen === 'soundcheck' ? 'check' : '';
            begin('mic'); // a new stream, from the microphone chosen
          }
          break;
        case 'main':
          if (!menuOpen) onMain();
          break;
        case 'forward':
          if (menuOpen || screen !== 'practice') return;
          if (settings.mode === 'follow') onMain();
          else goForward();
          break;
        case 'back':
          if (!menuOpen && screen === 'practice') goBack();
          break;
        case 'pause':
          if (!menuOpen) onPause();
          break;
        case 'menu':
          onMenu(action.open);
          break;
        case 'set':
          onSet(action.key, action.value);
          break;
        case 'seek':
          if (hasChart && Number.isFinite(action.step)) goTo(action.step);
          break;
        case 'section':
          if (hasChart && Number.isInteger(action.index) && chart.sections[action.index]) {
            spot = null;
            goTo(chart.sections[action.index].firstStep);
            onMenu(false); // "tap a section to go there": one tap is enough, the menu must not stay in front of it
          }
          break;
        case 'again':
          onAgain();
          break;
        case 'next':
          onNext();
          break;
        case 'loop-spot':
          onLoopSpot(action.from, action.to);
          break;
        case 'import':
          importFile(action.file);
          break;
        case 'song': {
          const next = [builtIn, imported].find((one) => one && one.id === action.id);
          if (next && next !== song) useSong(next);
          break;
        }
        case 'forget-song':
          forgetSong(action.id);
          break;
        case 'key':
          if (source && source.kind === 'keys' && Number.isInteger(action.midi)) {
            source.key(action.midi, Boolean(action.down), action.velocity);
          }
          break;
        default:
          break;
      }
    });
  }

  // ---------------------------------------------------------------- start

  if (doc && typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', onVisibility);
  const ready = loadSong();
  enter(() => touch());

  return {
    get model() {
      return model;
    },
    dispatch,
    ready,
    async settled() {
      while (pending.size) await Promise.all([...pending]);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true; // from here on nothing is drawn, and nothing that still arrives is answered
      try {
        endPractice();
        closeSource();
      } catch (error) {
        complain(error);
      }
      if (frameId !== null) caf(frameId);
      frameId = null;
      dropLock();
      if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibility);
      if (audio && typeof audio.close === 'function' && audio.state !== 'closed') {
        try {
          const closed = audio.close();
          if (closed && closed.catch) closed.catch(() => {});
        } catch {
          // already closed
        }
      }
      safely(() => view.destroy());
    },
  };
}

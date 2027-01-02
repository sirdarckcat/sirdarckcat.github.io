// app.js: the controller. It owns all state (settings, song, chart, practice session, input source, synth) and
// turns everything that happens (the engine's events, a MIDI keyboard, screen keys, the person's taps, the clock)
// into a Model for the view to draw. It never touches the DOM: the view is handed plain data and reports what the
// person does as actions (both are written down in model.js).
//
//   sources.js (microphone | MIDI keyboard | screen keys) --events--> here --view.render(model)--> view
//        ^---------------- setTarget(session.target()) ---------------'  <--onAction(action)-----'
//
// Four things keep it honest:
// - One clock. Sources, session, synth and transport all read the audio context's; it is made inside the tap that
//   starts the first input, and never replaced. What passes by itself (a verdict, a line, a notice) goes by the wall
//   clock, which also runs while a browser holds the audio back.
// - One way in. Every entry point (an action, an event of the source, a frame, a timer, a promise that settled) runs
//   inside `enter`, which renders at most once when it is done and never lets an exception out to the caller.
// - One input. Outside listen mode the source that runs is the one the settings name: `setup` starts it if it is not.
// - Nothing happens at import, and nothing is asked of the browser before a tap asks for it.
//
// What is played can be heard again (take.js keeps it, recorder.js has it written down in the browser, replay.js plays it):
// - It is kept in one place, `flush`, which sees everything that happens and all that is shown. The sources add what was struck
//   and heard, each thing with its time.
// - A replay lies over all the rest, which stands still beneath it: practice that is not going on, its summary or, for a recording
//   of the list, any other page. Closed it leaves no trace. It meets the rest in four places: `buildModel` lays what was shown then
//   over the Model, `dispatch` asks first what an action means to it, a frame is its own while it plays, and whatever takes practice
//   away or sets it up anew (`endPractice`) closes it. Besides, whatever stops play pauses it, and what would mix now with then asks
//   whether one is open: what is heard, kept or said of now, and an input that is lost or begins to listen meanwhile (`takeUp`).

import { buildChart } from './chart.js';
import { createHost } from './host.js';
import { createLibrary, indexedBox } from './library.js';
import { createLoudness } from './loudness.js';
import { describeError } from './mic.js';
import { createOffline } from './offline.js';
import { createPlayback } from './playback.js';
import { createRecorder } from './recorder.js';
import { indexedTakesBox } from './recordings.js';
import { createReplay } from './replay.js';
import { createSession } from './session.js';
import { createKeysSource, createMicSource, createMidiSource } from './sources.js';
import { SOUND_CHECK_FIRST_ID, createSoundCheck, soundCheckChord, soundCheckKeys, soundCheckView } from './soundcheck.js';
import { cleanSetting, createStore } from './store.js';
import { createSynth as realSynth } from './synth.js';
import { RINGS_ON, createTakes, readTake, secondsOf } from './take.js';
import { createTransport } from './transport.js';
import { rehearsalLetter } from './view-data.js';
import {
  addedLine, askingLine, backLine, barLabel, barsSpan, barsTitle, caughtUpLine, cleanTitle, copiedNotice, darkLine, darkNotice,
  deafLine, emptyBarsNotice, emptyHandNotice, fingersNotice, fullOfNamesNotice, keyLabel, keyTitle, missedLine, movedOnLine,
  namesFor, noiseLine, noLyricsLine, oneHandLine, oneHandNotice, openedNotice, placeTitle, recordingNotice, refusedLine,
  repeatLine, roundNotice, silentNotice, spotText, stateLine, storageLine, takesNoteLine, tuningLine, unheardNotice,
  unopenedNotice, unsavedNotice, verdictLine,
} from './words.js';

/** The version the menu shows. */
export const APP_VERSION = '1.6';

const OLD_ID = 'imported'; // what an earlier version, which kept one song and not in a library, has called that
const VERDICT_SECONDS = 4; // how long a wrong or unsure verdict, or a passing line of the sign, stays
const GLANCE_SECONDS = 2; // the same for what is only mentioned: a sound too faint to count as a try, a jump ahead
// The keys of one chord never land at one instant. Until this long after the first of them the chord is being struck;
// after it, it is being built, and the page begins to say what is there and what is missing.
const BUILDING_SECONDS = 0.5;
const FADING_SECONDS = 0.6; // how long keys of a chord half built stay on show once they are no longer heard
// The detector does not say when a strike was made that was some of the keys of a chord. It is as late with that as with
// all it is not sure of: 0.15 to 0.4 s, by how low the keys are.
const PROGRESS_LATE = 0.25;
const DROWNED_STRIKES = 2; // strikes at a step that the room was too loud for, before the line names the room
const ONE_HAND_STEPS = 3; // steps for both hands in a row of which only one is heard, before that one is offered alone
const NOTICE_SECONDS = 6;
const ROUND_SECONDS = 2.5; // the notice of a round: a looped bar takes no longer than that at full tempo
const CLOCK_SECONDS = 2; // how long the audio clock may take to begin to run: opening a wireless headphone is not done at once
const ASKING_SECONDS = 2; // an input allowed already has started by then, on a slow phone too: one that has not waits for an answer
const WITH_THE_TAP = 0.1; // s: what was struck so shortly before play went on was struck with the tap or the pedal that did it
const PAUSED_AWAKE_SECONDS = 600; // how long a pause keeps the screen on, for whoever tries the passage or reads on meanwhile
const READING_SECONDS = 0.3; // how long the reading of a recording may take before the page says that it is being read
const BLANK_SECONDS = 0.25; // how long nothing is drawn after the start, so that no page comes up only to give way to the next
// Troubles that asking again cannot cure: the page itself has to be opened another way.
const NOT_RETRYABLE = ['insecure-context', 'unsupported', 'blocked-by-embedder', 'midi-unsupported', 'host-never', 'host-late'];
// Troubles of the one microphone that was picked: another may well do. The rest are the same for all of them.
const PICK_AT_FAULT = ['no-microphone', 'microphone-busy', 'device-lost', 'unknown'];
const CONFIRMED = ['hit', 'early', 'late'];
const NOT_GOT = ['skipped', 'unconfirmed', 'miss'];
const KEYS_AHEAD = 16; // steps a matcher of exact keys is told of: a player who slipped and played on is found no further away
const SPOT_BARS = 2; // a hard spot is looped as one bar or two: more is a section, not a spot
const SPOTS = 3;
const SPOT_STEPS_NAMED = 4;
const CHORD_KEYS_NAMED = 4;
const EPSILON = 1e-6;
const SILENCE = -120; // dBFS
// The settings that only change what is seen: a replay stays open under them. And what begins something else, and ends it.
const LOOKS = ['score', 'names', 'chordNames', 'lyrics', 'fingers', 'theme'];
const ENDS_REPLAY = ['start', 'listen', 'song', 'loop-spot', 'soundcheck-again'];

const NULL_SYNTH = Object.freeze({ noteOn() {}, noteOff() {}, pedal() {}, click() {}, allOff() {}, setVolume() {} });
const NO_SONG = Object.freeze({ id: '', title: '', keyName: '', bpm: 0, lyrics: false });

const clampInt = (value, lo, hi) => Math.min(hi, Math.max(lo, Math.round(value)));
const untouched = () => ({ status: 'pending', offset: null, wrong: 0, unclear: 0 }); // a step nobody has played yet
const NOT_ONE_HAND = Object.freeze({ hand: '', steps: 0, at: -1 }); // nothing speaks for a player who uses one hand only
const keysOf = (step) => step.notes.map((note) => note.midi);

// The name of a step for the list of hard spots: its key, or its keys from the bass up.
function stepName(step, naming) {
  const keys = keysOf(step);
  const names = keys.slice(0, CHORD_KEYS_NAMED).map((midi) => keyLabel(midi, naming));
  return names.join('+') + (keys.length > CHORD_KEYS_NAMED ? '+\u2026' : '');
}

/**
 * Makes the summary of one pass over a stretch from the controller's own record of it. Pure.
 *
 * @param {object} facts
 * @param {import('./chart.js').Chart} facts.chart  the chart the pass was played on
 * @param {{ from: number, to: number }} facts.range  first and last step of the stretch
 * @param {import('./model.js').Result[]} facts.results  how each step of the chart went
 * @param {'mic' | 'midi' | 'keys'} [facts.input='mic']  what the pass was judged by
 * @param {boolean} [facts.timed=false]  play-along. A pass with a step early, late or missed in it is timed all the same
 * @param {string} [facts.title='']
 * @param {{ section: number, name: string } | null} [facts.next=null]
 * @param {{ confirmed: number, steps: number } | null} [facts.best=null]  the best earlier pass
 * @param {'letters' | 'solfege'} [facts.names='letters']  what the notes are called
 * @returns {import('./model.js').SummaryView} `confirmed` counts 'hit', 'early' and 'late'; `moved` is 'skipped'; `missed` is
 *   'miss'; `wrong` adds up the wrong keys. `bars` holds every step of the stretch bar by bar, the label of a
 *   pickup bar being 'P'. `spots` are the bars that cost most, worst first and at most three: neighbouring hard
 *   bars count as one spot of two bars; a step not got (moved on, not confirmed, missed) costs 2, a step early or
 *   late 1, and every wrong key 1. Each spot names the first of its steps that cost something (`step`, `bar`),
 *   up to four of them by their keys (`names`), what happened (`text`) and the steps to loop: `from` the first
 *   step of its first bar to `to` the last step of its last. `replay` and `takes` are 0: whoever has kept what was played puts them in.
 */
export function summarizePass(facts) {
  const { chart, range, results, input = 'mic', timed = false, title = '', next = null, best = null, names = 'letters' } = facts;
  const naming = { key: chart.song.key, names };
  const counts = { confirmed: 0, unconfirmed: 0, moved: 0, missed: 0, early: 0, late: 0, wrong: 0 };
  const tally = (into, status, wrong) => {
    if (CONFIRMED.includes(status)) into.confirmed += 1;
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
    const mark = { step: index, status: results[index].status, wrong: results[index].wrong };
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
    const named = hard.slice(0, SPOT_STEPS_NAMED).map((mark) => stepName(chart.steps[mark.step], naming));
    return {
      step: hard[0].step,
      bar: chart.steps[hard[0].step].bar,
      names: named.join(' ') + (hard.length > SPOT_STEPS_NAMED ? ' \u2026' : ''),
      text: spotText(spot, input),
      from: marks[0].step,
      to: marks[marks.length - 1].step,
    };
  });
  const clocked = timed || counts.early + counts.late + counts.missed > 0;
  return { title, input, steps: range.to - range.from + 1, ...counts, timed: clocked, bars, spots, next, best, replay: 0, takes: 0 };
}

/**
 * Starts the app: makes the view, puts the song on the stand that was there last, and from then on answers the view's actions.
 *
 * @param {object} options
 * @param {*} options.root  handed to `createView` untouched (the element the view draws in)
 * @param {(root: *, hooks: { onAction: (action: import('./model.js').Action) => void }) => import('./model.js').View}
 *   options.createView  makes the view. Every Model handed to its `render` is as model.js describes it
 * @param {object} [options.env]  for tests: stand-ins for what is taken from the browser. Each is looked up here
 *   before globalThis, and none is touched before it is needed:
 *   - `storage`: a localStorage-like object, or null for none (default: localStorage, if reading it does not throw)
 *   - `indexedDB`: where the person's songs and recordings are kept, or null for nowhere (default: indexedDB, if reading it does not
 *     throw)
 *   - `box`: something else to keep the songs in (library.js Box); `takesBox`: the same for the recordings (recordings.js Box)
 *   - `readFile(bytes, about)`: makes a song of the bytes of a file, as library.js does by itself
 *   - `date()`: the time in milliseconds since 1970 (default: Date.now)
 *   - `AudioContext`: the constructor of the one audio context (default: AudioContext or webkitAudioContext)
 *   - `createSynth(audioContext)`: default synth.js
 *   - `createMicInput(config)`: default mic.js; `mic: { env, urls }` are passed on to it as its own `env` (through
 *     which getUserMedia, Worker and the rest are replaced) and `urls` (another engine file)
 *   - `openMidiInput(handlers)`: default midi-in.js, which reads navigator.requestMIDIAccess itself
 *   - `navigator`: asked for its language, whether `requestMIDIAccess` exists, for `wakeLock` and `audioSession`, and what
 *     `storage.estimate()` says of the room there is (default: globalThis.navigator)
 *   - `wakeLock`: `{ request('screen') }` (default: navigator.wakeLock)
 *   - `document`: `visibilityState`, add/removeEventListener for 'visibilitychange', and the policy that says what
 *     a page in a frame may use (`permissionsPolicy` or `featurePolicy`), where there is one
 *   - `window`: add/removeEventListener for 'pagehide', and for 'storage', which says that another page has written something,
 *     and what the page needs as an app of the device (offline.js)
 *   - `requestAnimationFrame`, `cancelAnimationFrame`, `setTimeout`, `clearTimeout`
 *   - `now()`: seconds on a wall clock (default: performance.now() / 1000); it times the lapse of passing lines
 *     and stands in for the audio clock where the browser gives no audio context
 *   - `console`: `{ error }`, where an exception caught inside the app or thrown by the view is reported
 * @returns {{ model: import('./model.js').Model, dispatch: (action: import('./model.js').Action) => void,
 *   ready: Promise<void>, settled: () => Promise<void>, destroy: () => void }}
 *   `model` is the Model rendered last, null until there is one. `dispatch` is the `onAction` the view was given. `ready`
 *   resolves when the page has a song on the stand, or has found out that there is none. `settled()` resolves once nothing
 *   asynchronous is pending (a source starting, a file being read, a profile being fetched). `destroy()` lets go of
 *   everything: the source, the audio context, the wake lock, the library, every listener, and the view.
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
  const win = pick('window', () => safely(() => globalThis.window));
  const wakeLock = pick('wakeLock', () => safely(() => nav && nav.wakeLock));
  const later = pick('setTimeout', () => globalThis.setTimeout.bind(globalThis));
  const cancelLater = pick('clearTimeout', () => globalThis.clearTimeout.bind(globalThis));
  const raf = pick('requestAnimationFrame', () => {
    if (typeof globalThis.requestAnimationFrame === 'function') return globalThis.requestAnimationFrame.bind(globalThis);
    return (run) => later(run, 16);
  });
  const caf = pick('cancelAnimationFrame', () => {
    return typeof globalThis.cancelAnimationFrame === 'function' ? globalThis.cancelAnimationFrame.bind(globalThis) : cancelLater;
  });
  const wall = pick('now', () => () => globalThis.performance.now() / 1000);
  const makeSynth = pick('createSynth', () => realSynth);
  const date = pick('date', () => Date.now);
  const language = safely(() => (nav.languages && nav.languages[0]) || nav.language);
  const store = createStore(pick('storage', () => safely(() => globalThis.localStorage) || null), { names: namesFor(language) });
  const factory = pick('indexedDB', () => safely(() => globalThis.indexedDB));
  const library = createLibrary({
    box: pick('box', () => indexedBox(factory)),
    later,
    cancelLater,
    date,
    read: pick('readFile', () => undefined),
  });
  const recorder = createRecorder({
    box: pick('takesBox', () => indexedTakesBox(factory)),
    estimate: safely(() => nav.storage.estimate.bind(nav.storage)),
    date,
    wall,
    later,
    cancelLater,
    enter: (work) => enter(work),
    track: (promise) => track(promise),
    onChange: () => enter(touch),
  });
  // Whether this document may use a feature. A page in a frame may not have been given it, and to ask for it all the
  // same only puts an error on the console. Where the browser does not tell, it is found out by asking.
  const permitted = (feature) => safely(() => (doc.permissionsPolicy || doc.featurePolicy).allowsFeature(feature)) !== false;
  const midiAvailable = Boolean(safely(() => nav && typeof nav.requestMIDIAccess === 'function')) && permitted('midi');
  const canLock = Boolean(safely(() => typeof wakeLock.request === 'function')) && permitted('screen-wake-lock');
  const host = createHost({ win, doc, later, cancelLater, now: wall, onChange: () => enter(touch) });
  const offline = createOffline({ win, doc, date, isGuest: host.there, onChange: () => enter(onOffline) });

  // ---------------------------------------------------------------- state

  let destroyed = false;
  let settings = store.settings;
  let screen = 'loading';
  let isEarly = true; // nothing has been drawn yet, and for a moment nothing is but the page the library leads to
  let earlyId = null; // the timer that ends that moment
  let isTold = !host.there; // the page around this one, if there is one that has a say, has said how things stand with the microphone
  let isUsed = false; // the person has pressed something on this visit
  let song = null; // the one on the stand
  let oldSong = ''; // the id in the library of the song an earlier version has kept, as long as the storage has to keep it as well
  let wishes = 0; // how many songs have been asked for: of two that are on their way the last one goes on the stand
  let noHand = ''; // the hand the song has no notes for
  let chart = null;
  let songInfo = NO_SONG;
  // How keys are called, in every sentence that names one of this chart, or of another.
  const naming = (of = chart) => ({ key: of.song.key, names: settings.names });
  let playbacks = {}; // sound -> the chart's playback, laid out when first wanted
  let blank = []; // an untouched result for every step of the chart: what there is to show before and beside a pass
  let menuOpen = false;
  let menuAt = 'menu'; // which sheet that is: the menu, 'songs' or 'takes'
  let reading = 0; // how many times files have been opened that are not read yet
  let taken = []; // what has become of the files since nothing was being read (library.js Taken)
  let importError = '';
  let imported = '';
  let notice = null;
  let noticeCount = 0;
  let noticeUntil = Infinity;

  let audio = null; // the one AudioContext
  let synth = NULL_SYNTH;
  let transport = createTransport({ synth });
  let loaded = ''; // which playback the transport holds: 'all' (listen), 'context' (the other hand) or ''
  const clock = () => (audio ? audio.currentTime : wall());
  let clockFrom = 0; // what the clock said when play by it was started,
  let clockDue = Infinity; // and when, on the wall, it must have moved on from that

  let source = null;
  const loudness = createLoudness(); // tells which of the microphone's answers can have been strikes, by how loud it was
  let input = { source: 'none', status: 'off', warnings: [], device: '', midiAvailable };
  let starting = null; // the source whose start() has not answered yet
  let onceListening = {}; // and how practice begins as soon as it listens: `run` and `stay` of setup
  let isWaiting = false; // it listens, but something is being heard again: practice begins when that is over
  let askingAt = Infinity; // while it may still start by itself: when the browser's question is brought up
  let checkNext = false; // the sound check is to follow the start whatever the store says
  let failedKind = ''; // the input the trouble screen is about
  let trouble = null;
  let devices = [];
  let pushed = null; // what the source was last told to wait for
  let moves = 0; // how many steps play has gone through: a loop of one step asks for the same again, and is to be told again
  let micLatency = null; // the delay an earlier play-along session measured on the microphone
  let tuning = store.profile && Number.isFinite(store.profile.tuningCents) ? store.profile.tuningCents : null;

  let session = null;
  let epoch = 0; // goes up with every new session or chart: step ids only mean something within one
  let playState = 'ready';
  let pausedBy = ''; // 'player', 'menu', 'hidden' or 'sound': who or what stopped play
  let place = 0; // the step to take practice up at when there is no session to ask
  let range = { from: 0, to: 0 };
  let spot = null; // { bars: [first, last], from, to } while a bar or a few are looped: their first and last step in this chart
  // How the steps of a stretch have gone: { range, results, timed, unheard, over }. The app keeps its own record because
  // a session forgets a round when the next begins, and ends with every change of input or mode, or when the microphone
  // is lost; the pass goes on. `timed`: all of it was play-along. `unheard`: the microphone missed a step of it.
  let pass = null;
  let revision = 0;
  let verdict = { kind: 'none', have: [], missing: [], wrong: [], tries: 0, of: 0 };
  let verdictUntil = Infinity;
  let progress = null; // the source's latest word on the chord being built: { step, have, missing }
  let lacked = null; // the key that was all the last try at the step was without
  let stillLacks = false; // whether the verdict is about a try that was without the same key as the one before
  let drowned = 0; // strikes on this go at the step that were not made out and hardly stood out of a loud room
  let tooLoud = false; // whether the line says so: not at the first of them
  const brought = new Set(); // every key of the step that the source has named on this go at it
  let oneHanded = NOT_ONE_HAND; // the hand that was all that was heard at so many steps for both in a row, `at` the present one too
  let offer = ''; // the hand it is offered to practise alone
  const offered = new Set(); // the songs of this visit for which that has been offered
  let buildingAt = Infinity; // when a chord begun but not complete will be shown as being built
  let flash = null; // a passing line of the sign, about what is over: { text, until, since }, the first in wall(), the last in clock()
  let lastAdvance = null;
  let countIn = null;
  let beats = []; // count-in beats announced and still to fall
  let playFrom = 0; // the step play was last started, resumed or moved to: where its count-in leads
  let playSince = -Infinity; // and when that was, by the clock: what was struck before it is no playing
  let sleepAt = -Infinity; // on the wall: until then a pause keeps the screen on
  let listenStep = 0;
  let summary = null;
  let passed = null; // the facts of the pass counted last, from which its summary is made (summarizePass)
  let savedBar = -1; // the bar the stored place was last written for
  let check = null;
  let checkView = null;
  let checkIds = SOUND_CHECK_FIRST_ID; // the first target id no sound check of this visit has used

  let takes = settings.replay ? createTakes() : null; // what was played; null where it is not to be kept
  let spoiled = null; // the pass in which something went wrong with that: no more of it is kept
  let taping = null; // the source that has been told to give its sound
  let struckAt = null; // when the key was struck that all this is about, while an event of the source is being answered
  let ringsUntil = -Infinity; // on the wall: how long the last chord of a stretch may still ring out
  // What is being heard again: { take, player, of, seconds, state, at, page, heard, id, begun, fromList }. `of`: the chart it was played
  // on. `id` and `begun` as in model.js Replay. `fromList`: it was opened there, and leads back to it.
  let replay = null;
  let beingRead = null; // the recording that is being read to be heard: { id, lateAt, isLate }
  const isNewcomer = !store.returning; // nobody has practised here before this visit
  let toldOfNames = false; // that there is no room but for those with a name has been said in this visit

  let lock = null;
  let locking = false;
  let lockRefused = false; // since the last action but a key of the piano
  let dark = !canLock; // as far as is known the screen cannot be kept awake here
  let frameId = null;
  let lapseId = null; // the timer for the next thing that passes by itself,
  let lapseAt = Infinity; // and when that is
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
  const listening = () => settings.mode === 'listen' && screen === 'practice';
  const moving = () => playState === 'playing' || playState === 'countin';
  const movingByClock = () => screen === 'practice' && moving() && settings.mode !== 'follow';
  // The step play is at: the session's, the one sounding in listen mode, or the place kept for later.
  const position = () => {
    if (session) return Math.min(session.state.position, lastStep());
    return listening() ? listenStep : place;
  };
  // The step practice is taken up at when something about it changes: where play is; the start of the stretch on its
  // summary; and in listen mode where practice stood before it, or where the person has gone to since. What merely
  // sounds on moves nobody's place.
  const here = () => (screen === 'summary' ? range.from : session ? position() : place);

  // `words`: words.js NoticeWords
  function showNotice(words, seconds = NOTICE_SECONDS) {
    notice = { id: ++noticeCount, ...words };
    noticeUntil = wall() + seconds;
    touch();
  }

  // A notice is about what has just been going on: it goes when the person goes on to something else.
  function dropNotice() {
    if (!notice) return;
    notice = null;
    noticeUntil = Infinity;
    touch();
  }

  function setSetting(key, value) {
    settings = store.setSetting(key, value);
    touch();
  }

  // ---------------------------------------------------------------- the Model

  function verdictOf(kind, more = {}, seconds = VERDICT_SECONDS) {
    verdict = { kind, have: more.have || [], missing: more.missing || [], wrong: more.wrong || [], tries: 0, of: 0 };
    verdictUntil = kind === 'wrong' || kind === 'unsure' ? wall() + seconds : Infinity;
    buildingAt = Infinity;
    stillLacks = false;
    tooLoud = false;
    touch();
  }

  const passingLine = (text, seconds = VERDICT_SECONDS) => ({ text, until: wall() + seconds, since: clock() });

  // What the app makes of the current step when nothing passing is on show: a chord half built, or plain waiting.
  function settleVerdict() {
    if (!session || !moving()) verdictOf('none');
    else if (progress && progress.step === session.state.position && progress.have.length) verdictOf('building', progress);
    else verdictOf('waiting');
  }

  // Why nothing that is played can be heard at the moment, in the words of the sign; '' while it can.
  function deafNow() {
    return deafLine(input.status) || input.warnings.map((warning) => deafLine(warning.code)).find(Boolean) || '';
  }

  function messageNow() {
    if (playState === 'finished' || playState === 'paused') return stateLine(settings.mode, playState, { cut: pausedBy === 'sound' });
    if (settings.mode !== 'listen') {
      if (starting) return askingAt === Infinity ? askingLine(input.source, input.source === 'mic' && host.say === 'asks') : '';
      if (playState !== 'countin' && deafNow()) return deafNow();
    }
    if (playState === 'ready') return stateLine(settings.mode, playState, { tempo: settings.tempo, bpm: bpmAt(position()) });
    if (!session) return '';
    if (offer) return oneHandLine();
    if (verdict.kind === 'unsure' && tooLoud) return noiseLine();
    if (verdict.kind !== 'wrong' && verdict.kind !== 'unsure') {
      if (flash) return flash.text;
      if (playState === 'countin' && verdict.kind !== 'building') return '';
    }
    return lineOf({ step: position(), range, verdict, lastAdvance, still: stillLacks });
  }

  // What the sign says of a step by itself, for this page or for one of then, on the chart of then.
  function lineOf({ step, range: { from }, verdict: made, lastAdvance: before, still }, of = chart) {
    const keys = keysOf(of.steps[Math.min(step, of.steps.length - 1)]);
    // The hint that a chord wants all its keys is for the very start of a stretch, before anything has gone by.
    return verdictLine({ verdict: made, keys, first: step === from && before === null, still, naming: naming(of) });
  }

  // The beats a minute from a step on, at the tempo set. What is struck before the line of its bar has those of its bar.
  function bpmAt(step) {
    const from = Math.max(chart.steps[step].tick, barTick(step));
    const before = (chart.song.tempo || []).filter((one) => one.tick <= from);
    return Math.round((before.length ? before[before.length - 1].bpm : songInfo.bpm) * settings.tempo);
  }

  // The hand it is offered to practise alone, while the line that asks is there to be read.
  const asking = () => (playState === 'playing' && !deafNow() ? offer : '');

  function practiceModel() {
    const finished = playState === 'finished';
    const at = position();
    const results = pass && !listening() ? pass.results : blank;
    const tries = finished ? 0 : results[at].unclear;
    const of = settings.autoAdvance;
    if (verdict.tries !== tries || verdict.of !== of) verdict = { ...verdict, tries, of };
    return {
      revision,
      step: finished ? chart.steps.length : at,
      results,
      range,
      section: chart.steps[finished ? range.to : at].section,
      state: playState,
      countIn,
      verdict,
      lastAdvance,
      offer: asking(),
      message: messageNow(),
    };
  }

  // For the start page: whether the person has practised here before, and the place practice will begin at when
  // that is not the beginning of the song.
  function startModel() {
    const step = chart.steps[place];
    const where = place === 0 ? '' : placeTitle(chart.sections[step.section].name, step.bar);
    return { returning: store.returning, place: where, host: host.say };
  }

  const bestKey = (name, timed, hands = settings.hands) => `${song.id}|${hands}|${timed ? 'along' : 'follow'}|${name}`;

  // The map of the song on a chart, with the best passes of these hands in this mode.
  function sectionsOf(of, { hands, mode }, current) {
    return of.sections.map((section, index) => {
      const best = store.best(bestKey(section.name, mode === 'along', hands));
      return {
        index,
        letter: rehearsalLetter(index),
        name: section.name,
        from: section.firstStep,
        to: section.lastStep,
        bars: barsSpan(section.firstBar, section.lastBar),
        done: best && best.steps > 0 ? Math.min(1, best.confirmed / best.steps) : 0,
        current: index === current,
      };
    });
  }

  function sectionsNow() {
    // On the summary the section just played is the current one, though the place kept is already the next.
    const current = chart.steps[screen === 'summary' ? range.to : position()].section;
    const played = pass ? pass.results.slice(range.from, range.to + 1) : [];
    const confirmedNow = played.filter((result) => CONFIRMED.includes(result.status)).length;
    return sectionsOf(chart, settings, current).map((section) => {
      const beingPlayed = section.current && range.from === section.from && range.to === section.to;
      return beingPlayed ? { ...section, done: Math.max(section.done, confirmedNow / (section.to - section.from + 1)) } : section;
    });
  }

  function menuModel() {
    const opening = openingModel();
    return {
      at: menuAt, sections: chart ? sectionsNow() : [], noHand, noLyrics: noLyricsNow(), importError: opening.error, imported: opening.said,
      importBusy: opening.busy, songs: songsModel(), tuning: tuningLine(tuning), version: APP_VERSION,
      storage: storageLine(store.status), screenNote: dark ? darkLine() : '', app: offline.state, replay: secondsKept(),
      ...takesModel(),
    };
  }

  // What the list of recordings shows.
  function takesModel() {
    const list = song ? recorder.list(song.id) : [];
    const isLate = beingRead !== null && beingRead.isLate && list.some(({ id }) => id === beingRead.id);
    return {
      takes: list, room: recorder.room, takesNote: settings.replay ? takesNoteLine(recorder.why, recorder.older) : '',
      reading: isLate ? beingRead.id : '', now: date(),
    };
  }

  // The summary, with what there is to hear again. Another object only when it says something else.
  function summaryModel() {
    const [seconds, count] = [secondsKept(), recorder.countWith(song.id, pass)];
    if (summary.replay !== seconds || summary.takes !== count) summary = { ...summary, replay: seconds, takes: count };
    return summary;
  }

  // Why the song on the stand has no words to show; '' where it has some.
  function noLyricsNow() {
    if (!song || songInfo.lyrics) return '';
    const entry = listed(song.id);
    return noLyricsLine(Boolean(entry && entry.old));
  }

  // What comes of files, and of what is kept of earlier ones, for wherever that is said.
  function openingModel() {
    return { busy: reading > 0, error: importError || (library.missed ? missedLine() : ''), said: imported };
  }

  // The song on the stand is always the one used last, also while others are being added.
  function songsModel() {
    const counts = recorder.counts();
    const songs = library.songs.map(({ old, ...entry }) => (
      { ...entry, current: isOnStand(entry.id), takes: counts.get(entry.id) || 0 }
    ));
    if (!song) return songs;
    // Another tab may have deleted it. Here it can be played for as long as it stays on the stand.
    const gone = {
      id: song.id, title: song.title, current: true, seconds: chart.duration, lyrics: songInfo.lyrics, kept: false,
      takes: counts.get(song.id) || 0,
    };
    return [songs.find((one) => one.current) || gone, ...songs.filter((one) => !one.current)];
  }

  function buildModel() {
    if (screen === 'soundcheck' && check && !checkView) {
      checkView = soundCheckView(check.state, { tuningCents: tuning, warnings: input.warnings, devices, naming: naming() });
    }
    const now = {
      screen,
      theme: settings.theme,
      song: songInfo,
      chart,
      settings,
      input,
      start: screen === 'start' ? startModel() : null,
      practice: onPractice() && chart ? practiceModel() : null,
      soundcheck: screen === 'soundcheck' ? checkView : null,
      summary: screen === 'summary' ? summaryModel() : null,
      trouble: screen === 'trouble' ? trouble : null,
      replay: null,
      recording: !settings.replay ? 'off' : recorder.keeps ? 'device' : 'page',
      opening: openingModel(),
      menu: menuOpen ? menuModel() : null,
      notice,
    };
    return replay ? asOfThen(now) : now;
  }

  function flush() {
    if (destroyed || (isEarly && (screen === 'loading' || !isTold))) return;
    if (isWaiting && !replay) {
      enter(endWait); // after which all this is done
      return;
    }
    keepUp();
    updateWakeLock();
    tellOnce();
    scheduleFrame();
    scheduleLapse();
    // A render may itself make the view send an action; what that changes is drawn here, not inside it.
    for (let turn = 0; dirty && !rendering && turn < 4; turn++) {
      dirty = false;
      rendering = true;
      try {
        model = buildModel();
        if (model.practice && !replay) keep(() => keepPage(model));
        view.render(model);
      } catch (error) {
        complain(error);
      } finally {
        rendering = false;
      }
    }
    struckAt = null;
  }

  // ---------------------------------------------------------------- what is played is kept

  // All that keeps what is played goes through here. What goes wrong in it ends the recording that is being made, and never the
  // playing; the next pass is recorded again.
  function keep(work) {
    if (!takes) return undefined;
    try {
      return work();
    } catch (error) {
      complain(error);
      recorder.fail();
      takes = createTakes();
      spoiled = pass;
      return undefined;
    }
  }

  const isKept = () => takes !== null && pass !== spoiled;
  // Somebody plays and is followed. While the clock stands, because the browser holds the sound back, nothing has a time.
  const followed = () => isKept() && screen === 'practice' && moving() && Boolean(source && session && audio && audio.state === 'running');
  const ringsOut = () => isKept() && screen === 'summary' && !menuOpen && !replay && visible() && wall() < ringsUntil;

  // What the list says of what is being played, beside what the take says of itself.
  const aboutTake = () => ({
    song: song.id, input: source.kind, mode: settings.mode, hands: chart.hands, tempo: settings.tempo, transpose: chart.transpose,
    title: stretchTitle(),
  });

  // At the end of whatever happens: somebody is being followed now, or nobody is.
  function keepUp() {
    const now = clock();
    let isNew = false;
    if (followed()) {
      const about = { pass, input: source.kind, mode: settings.mode, rate: audio.sampleRate };
      isNew = keep(() => {
        const isAnother = takes.follow(about, now);
        recorder.follow(takes.current, aboutTake(), chart.steps, pass);
        return isAnother;
      });
    } else if (!ringsOut()) {
      ringsUntil = -Infinity; // what has been cut off is not taken up again
      keep(() => {
        takes.rest(now);
        recorder.rest(now, pass);
      });
    }
    keep(() => recorder.ask(now));
    const before = taping;
    taping = followed() || ringsOut() ? source : null;
    if (taping === before && !isNew) return; // a take that follows another at once has a sound of its own from its beginning
    if (before) safely(() => before.record(false)); // which may give the rest of the sound at once, and so lead here again
    if (taping) keep(() => taping.record(true));
  }

  // What a strike has brought about is kept for the moment of the strike. The line of the sign is kept only where it is another
  // than the verdict says by itself: that one is said again in the names in use then. That the input hears nothing is not kept:
  // said again it would be taken for news. Nor is what the person was asked: nobody can answer it any more.
  function keepPage({ practice, settings: { tempo, loop } }) {
    const said = practice.message;
    const isDeaf = said !== '' && said === deafNow();
    const isLeftOut = isDeaf || practice.offer !== '' || said === lineOf(practice);
    takes.show(struckAt ?? clock(), { ...practice, message: isLeftOut ? null : said, tempo, loop });
  }

  function keepStrike(time) {
    if (!Number.isFinite(time)) return;
    struckAt = time;
    keep(() => takes.struck(time));
  }

  // A second or so of what the microphone hears.
  function onTape(chunk) {
    enter(() => {
      keep(() => takes.sound(chunk));
      if (menuOpen || screen === 'summary') touch(); // they say how long it is
    });
  }

  // How many seconds there are to hear again, where they can be.
  function secondsKept() {
    const isFree = onPractice() && !moving() && !starting;
    return (isFree && keep(() => secondsOf(takes.best))) || 0;
  }

  // The steps that what was played is of are there no longer.
  function dropTakes() {
    const now = clock();
    keep(() => {
      takes.rest(now);
      recorder.close(now);
      takes.clear();
    });
  }

  // On: what is played from now on is recorded. Off: nothing is, and what is not in the list yet goes.
  function switchRecording(isOn) {
    takes = isOn ? createTakes() : null;
    spoiled = null;
    if (!isOn) recorder.stop();
  }

  // The switch is one for all pages that are open. Turned off on another it does here what it does there: nothing more is recorded,
  // and what is only in memory goes, also when it is just being heard.
  function heedSwitch() {
    const was = settings.replay;
    settings = store.look();
    if (settings.replay === was) return;
    if (was) closeReplay();
    switchRecording(settings.replay);
    touch();
  }

  // What the recorder has done shows where its list is open, or how many there are is said.
  const showAfter = (done) => track(done.then(() => enter(() => {
    if (menuOpen || screen === 'summary') touch();
  })));

  // Another tab may have made or deleted recordings, and what could not be read or ended before may be by now.
  const lookAtTakes = () => showAfter(recorder.refresh());

  // What is said once, to whom it is news, where nothing else is being said.
  function tellOnce() {
    if (isNewcomer && !store.recordingNoted && (onPractice() || screen === 'soundcheck')) store.setRecordingNoted(true); // just read
    if (notice || asking() || menuOpen || replay || starting || !onPractice()) return;
    if (moving()) {
      const hasFingers = () => chart.steps[position()].notes.some(({ finger }) => finger > 0);
      if (listening() || store.fingersNoted || !settings.fingers || settings.score !== 'names' || !hasFingers()) return;
      store.setFingersNoted(true);
      showNotice(fingersNotice());
    } else if (ringsOut()) {
      return; // the hands are still on the last keys
    } else if (!store.recordingNoted && recorder.keeps && secondsKept()) {
      store.setRecordingNoted(true);
      showNotice(recordingNotice());
    } else if (!toldOfNames && settings.replay && recorder.why === 'named') {
      toldOfNames = true;
      showNotice(fullOfNamesNotice());
    }
  }

  // ---------------------------------------------------------------- wake lock, visibility, frames, timers

  // The screen is not to go dark on somebody who has paused and still sits there. But they may also have gone away.
  const awakeInPause = () => heldByPlayer() && wall() < sleepAt;

  // Keeps the screen on while somebody plays without touching it. Safari gives the first lock only for a few seconds
  // after a tap, so it is asked for as soon as an input is started and not when the browser's question about that input
  // has been answered; and once refused, it is asked for again with the next tap that is no key of the piano.
  function updateWakeLock() {
    const playing = replaying() || (screen === 'practice' && (moving() || awakeInPause()));
    if (!visible() || !(playing || screen === 'soundcheck' || starting)) {
      dropLock();
      return;
    }
    if (lock || locking) return;
    if (canLock && !lockRefused) {
      askForLock();
      return;
    }
    // Said once on a device, and to somebody who has both hands on the keys; the menu says it for as long as it is so.
    const handsBusy = moving() && !listening() && (input.source === 'mic' || input.source === 'midi');
    if (handsBusy && screen === 'practice' && !store.noted && !notice) {
      store.setNoted(true);
      showNotice(darkNotice());
    }
  }

  function askForLock() {
    const settle = (sentinel, refused) => {
      locking = false;
      lock = sentinel;
      lockRefused = refused;
      if (destroyed) dropLock();
      enter(() => {
        if (dark !== refused) touch(); // the menu shows which
        dark = refused;
      });
    };
    locking = true;
    Promise.resolve()
      .then(() => wakeLock.request('screen'))
      .then(
        (sentinel) => {
          // The browser takes the lock back when the page is hidden; it is asked for again on return.
          sentinel.addEventListener('release', () => {
            if (lock === sentinel) lock = null;
          });
          settle(sentinel, false);
        },
        () => settle(null, true),
      );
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

  // Nobody looks at the page any more: play stops, and what is worth keeping is kept.
  function putAway() {
    stopReading();
    pauseReplay();
    if (pausePlay('hidden')) return; // which has saved the profile and the place
    saveProfile();
    savePlace(true);
  }

  function onVisibility() {
    enter(() => {
      if (!visible()) {
        putAway();
        return;
      }
      lockRefused = false; // a refusal may have been for a page that was not showing
      sleepAt = wall() + PAUSED_AWAKE_SECONDS;
      heedSwitch(); // out of the browser's memory nobody has told it
      lookAtTakes();
      touch();
    });
  }

  const onStorage = () => enter(heedSwitch);

  // The page is left, perhaps only into the browser's memory, from which it may come back just as it was: no
  // microphone and no sound may go on in there. The next tap on the big button starts the input again (startPlay).
  function onPageHide() {
    enter(() => {
      putAway();
      closeSource();
      ringsUntil = -Infinity; // (the page still counts as visible)
      if (screen === 'soundcheck') {
        dropCheck();
        screen = 'start';
      }
      if (audio) audio.suspend().catch(() => {});
    });
    enter(() => keep(() => recorder.leave())); // which has been told by now that nobody is followed any more
  }

  function scheduleFrame() {
    if (frameId === null && visible() && (replaying() || movingByClock())) frameId = raf(() => onFrame());
  }

  // One timer for all that passes by itself, set for whatever comes first.
  function scheduleLapse() {
    const dozing = awakeInPause() ? sleepAt : Infinity;
    const ringing = ringsOut() ? ringsUntil : Infinity;
    const readingLate = beingRead && !beingRead.isLate ? beingRead.lateAt : Infinity;
    const passing = [
      verdictUntil, buildingAt, askingAt, clockDue, noticeUntil, dozing, ringing, readingLate, recorder.due, flash ? flash.until : Infinity,
    ];
    const next = visible() ? Math.min(...passing) : Infinity;
    if (next === lapseAt) return;
    if (lapseId !== null) cancelLater(lapseId);
    lapseAt = next;
    lapseId = next === Infinity ? null : later(onLapse, Math.max(0, Math.ceil((next - wall()) * 1000)));
  }

  function onLapse() {
    lapseId = null;
    lapseAt = Infinity;
    enter(() => {
      const at = wall();
      if (verdictUntil <= at || buildingAt <= at) settleVerdict();
      if (flash && flash.until <= at) {
        flash = null;
        touch();
      }
      if (noticeUntil <= at) dropNotice();
      if (askingAt <= at) {
        askingAt = Infinity;
        touch();
      }
      if (clockDue <= at) {
        clockDue = Infinity;
        if (clock() <= clockFrom) stopWithSound();
      }
      if (beingRead && !beingRead.isLate && beingRead.lateAt <= at) {
        beingRead.isLate = true;
        touch();
      }
    });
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
      if (replay) {
        runReplay(now);
      } else if (screen === 'practice' && session && along() && moving()) {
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
          const { songTime, tempoScale } = session.state;
          keep(() => takes.song(now, songTime, tempoScale));
          showFrame(songTime);
        }
      } else if (listening() && playState === 'playing') {
        const { songTime, ended } = transport.pump(now);
        const sounding = stepSounding(songTime);
        if (sounding !== listenStep) {
          listenStep = sounding;
          revision += 1;
          touch();
        }
        showFrame(songTime);
        if (ended) {
          playState = 'finished';
          touch();
        }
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
          audio.addEventListener('statechange', onSoundState);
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

  // A call, or another app that wants the sound, stops the clock, and with it everything that moves by it.
  function onSoundState() {
    enter(() => {
      if (audio.state !== 'running') stopWithSound();
    });
  }

  function stopWithSound() {
    pauseReplay();
    if (movingByClock()) pausePlay('sound');
  }

  // On an iPhone with the ring switch on silent a page is heard only if it says that playing sound is what it is for.
  // While it says so it may not record.
  function announceSound(type) {
    safely(() => {
      if (nav.audioSession) nav.audioSession.type = type;
    });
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
      // Only to the end of the stretch: the synth is handed the notes ahead of time, and the session goes round or ends
      // a little after the last step, when what follows the stretch would already have begun to sound.
      transport.load(playbackOf('context'), { to: stretchEnd() });
      loaded = 'context';
    }
    transport.follow(session.state.songTime, now, session.state.tempoScale, due);
  }

  function onNote(midi, velocity, isOn, time) {
    keep(() => takes.key(time, midi, velocity, isOn));
    if (!settings.keySounds) return;
    if (isOn) synth.noteOn(midi, velocity);
    else synth.noteOff(midi);
  }

  function onPedal(isDown, time) {
    keep(() => takes.pedal(time, isDown));
    if (replaying()) return; // which moves it as it was moved then
    if (settings.keySounds || !isDown) synth.pedal(isDown); // up it goes also where the keys have been silenced meanwhile
  }

  // ---------------------------------------------------------------- the song and its chart

  // The first step at or after a tick; the last step when there is none. The tick of a bar line stands for the whole bar, whose
  // first beat may have been struck before it.
  function stepAtTick(tick) {
    const bar = chart.bars.find((one) => one.tick === tick);
    const found = chart.steps.findIndex((step) => (bar ? step.bar >= bar.number : step.tick >= tick));
    return found < 0 ? lastStep() : found;
  }

  // The tick of the bar line of the bar a step is in: the same place in every chart of the song.
  function barTick(step) {
    const number = chart.steps[step].bar;
    const bar = chart.bars.find((one) => one.number === number);
    return bar ? bar.tick : chart.steps[step].tick;
  }

  // What the page says of the song, on a chart of it.
  function infoOf(of) {
    const first = of.song.tempo && of.song.tempo[0] ? of.song.tempo[0].bpm : 120;
    return {
      id: song.id,
      title: song.title,
      keyName: keyTitle(of.song.key, settings.names),
      bpm: Math.round(first),
      lyrics: of.lyrics.length > 0,
    };
  }

  // Builds the chart of the song in use for the hands and transposition chosen, and takes the place up at `tick`. The
  // looped bars, [first, last], stay looped as long as these hands have something to play in them.
  function rebuildChart(tick, looped = null) {
    let next = buildChart(song, { hands: settings.hands, transpose: settings.transpose });
    if (!next.steps.length && settings.hands !== 'both') {
      showNotice(emptyHandNotice(settings.hands));
      setSetting('hands', 'both');
      next = buildChart(song, { hands: 'both', transpose: settings.transpose });
    }
    chart = next;
    epoch += 1;
    dropTakes();
    playbacks = {};
    blank = chart.steps.map(untouched);
    songInfo = infoOf(chart);
    const inLoop = looped ? chart.steps.filter(({ bar }) => bar >= looped[0] && bar <= looped[1]) : [];
    spot = inLoop.length ? { bars: looped, from: inLoop[0].index, to: inLoop[inLoop.length - 1].index } : null;
    if (looped && !spot) showNotice(emptyBarsNotice(settings.hands, ...looped));
    place = stepAtTick(tick);
    if (spot && (place < spot.from || place > spot.to)) place = spot.from;
    range = stretchOf(place);
    pass = null;
    lastAdvance = null;
    summary = null;
    savedBar = -1;
    revision += 1;
    touch();
  }

  // ---------------------------------------------------------------- the songs: the stand and the library

  const listed = (id) => library.songs.find((one) => one.id === id);
  const isOnStand = (id) => song !== null && song.id === id;

  // Goes on when the library has done what it was asked for.
  function afterwards(asked, goOn) {
    const done = asked.then((answer) => enter(() => {
      touch();
      goOn(answer);
      followList();
      if (!visible()) putAway(); // the person has left meanwhile: nothing is played behind their back
    }));
    track(done);
    return done;
  }

  // The song on the stand has the title of the list, whichever tab has given it that, and the next visit begins with it, if it
  // is there then.
  function followList() {
    const entry = song && listed(song.id);
    if (!entry) return;
    if (entry.kept) store.setCurrent(song.id);
    const { title } = entry;
    if (title === song.title) return;
    if (summary && passed.title === song.title) {
      passed = { ...passed, title };
      summary = summed();
    }
    song = { ...song, title };
    songInfo = { ...songInfo, title };
  }

  function useSong(next) {
    const stay = heldByPlayer();
    if (song && song.id !== next.id) {
      savePlace(true); // each song keeps its own place
      track(library.use(song.id)); // until now: others may have been added since it was put here
    }
    endPractice();
    stopReading(); // of a recording of the song before
    dropNotice();
    song = next;
    track(library.use(song.id));
    const hands = new Set(song.notes.map((note) => note.hand));
    noHand = !hands.has('L') ? 'left' : !hands.has('R') ? 'right' : '';
    settings = store.use(song.id); // each song has its own transposition
    const left = store.place(song.id);
    rebuildChart(left ? left.tick : 0);
    if (onPractice()) {
      screen = 'practice';
      setup(place, { stay });
    } else if (screen === 'soundcheck') {
      startCheck();
    } else if (screen === 'loading' || screen === 'empty') {
      screen = 'start';
    }
  }

  // Puts a song on the stand that was asked for. That closes the songs, and play goes on with it as it did with the one before.
  function putOnStand(next) {
    dropNotice();
    if (isOnStand(next.id)) {
      onMenu(false);
      return;
    }
    shutSheet();
    useSong(next);
  }

  // The last song is gone: the page is what it was on the first visit. (What was played of it, and the sound check for it, go
  // when the next one comes up.)
  function clearStand() {
    endPractice();
    closeSource();
    dropNotice();
    settings = store.use('');
    dropTakes();
    song = null;
    chart = null;
    songInfo = NO_SONG;
    noHand = '';
    shutSheet();
    screen = 'empty';
  }

  // What the page begins with: the song that was on the stand last, or else the one used last before it.
  function openFirst() {
    if (store.song && store.song.notes.length) {
      oldSong = library.adopt(store.song);
      store.carry(OLD_ID, oldSong);
      if (store.current === OLD_ID) store.setCurrent(oldSong);
    }
    earlyId = later(() => enter(() => {
      isEarly = false;
    }), BLANK_SECONDS * 1000);
    showAfter(recorder.begin());
    if (host.there) track(host.ready.then(() => enter(onTold)));
    return afterwards(library.begin(store.current), (first) => {
      if (isTold) cancelLater(earlyId);
      if (oldSong) lookAgain(); // which writes it into the library
      if (song) return; // a file has been opened meanwhile
      if (first) useSong(first);
      else if (screen === 'loading') screen = 'empty';
    });
  }

  // Where there is no microphone to be had, that is the first thing said, once: before a file is opened here that would have to be
  // opened again where the page can listen. An answer that comes late still takes the place of the first page, as long as nobody has
  // begun to use that.
  function onTold() {
    isTold = true;
    if (screen !== 'loading') cancelLater(earlyId);
    touch();
    if (!isUsed && host.say === 'never' && !store.stays) showTrouble(host.never(), 'mic', ['stay']);
  }

  // As long as nothing has been pressed, a new version can take the place of this one: the page looks no different for it. Later
  // on it waits, and the menu says so.
  function onOffline() {
    if (!isUsed) offline.take();
    if (menuOpen) touch();
  }

  // Reads the library again: another tab may have changed it, and what could not be read or written before may be by now.
  function lookAgain() {
    const looking = library.refresh().then(() => (song ? null : library.openLast()));
    afterwards(looking, (first) => {
      if (oldSong && library.holds(oldSong)) dropOldSong();
      if (first && !song) useSong(first);
    });
  }

  // The library has it safely, or the person does not want it any more.
  function dropOldSong() {
    store.dropSong();
    store.forget(OLD_ID);
    oldSong = '';
  }

  function chooseSong(id) {
    if (!listed(id) && !isOnStand(id)) return;
    const wish = ++wishes;
    if (isOnStand(id)) {
      onMenu(false);
      return;
    }
    afterwards(library.open(id), (next) => {
      if (wish !== wishes) return;
      if (next) putOnStand(next);
      else showNotice(unopenedNotice(library.missed ? 'missed' : listed(id) ? 'unreadable' : 'gone'));
    });
  }

  function renameSong(id, text) {
    const title = cleanTitle(text);
    if (!title || !(listed(id) || isOnStand(id))) return;
    afterwards(library.rename(id, title), (done) => {
      if (!done) showNotice(unsavedNotice('title'));
    });
  }

  // Deletes a song, with all that is kept of it. On the stand it gives way to the one used last before it.
  function forgetSong(id) {
    if (!listed(id) && !isOnStand(id)) return;
    const deleting = library.forget(id).then(async (done) => ({ done, next: done && isOnStand(id) ? await library.openLast() : null }));
    afterwards(deleting, ({ done, next }) => {
      if (!done) {
        showNotice(unsavedNotice('deleted'));
        return;
      }
      if (id === oldSong) dropOldSong();
      if (isOnStand(id) && next) useSong(next);
      else if (isOnStand(id)) clearStand();
      store.forget(id); // after the change of song, which keeps the place of the one it leaves
      showAfter(recorder.forgetSong(id));
    });
  }

  // ---------------------------------------------------------------- the songs: files

  // Has the library read files and keep them. A song that finds no room there gets that of recordings, as far as these may go.
  async function takeFiles(files) {
    const { taken: now, song: first } = await library.take(files);
    for (const [i, one] of now.entries()) {
      if (!one.full || !(await recorder.makeRoom(2 * files[i].size))) continue;
      await library.refresh(); // which tries once more to write it down
      const entry = listed(one.id);
      if (entry && entry.kept) Object.assign(one, { kept: true, full: false });
    }
    return { taken: now, song: first };
  }

  // Reads files and keeps them. One that was opened alone goes on the stand, and of several the first where there is nothing
  // yet. Files that are opened while others are being read come after those.
  function openFiles(files) {
    if (!files.length) return;
    const wish = files.length === 1 ? ++wishes : null;
    dropNotice();
    if (!reading) taken = [];
    reading += 1;
    importError = '';
    imported = '';
    touch();
    const opening = takeFiles(files).then(async ({ taken: now, song: first }) => {
      // One of them may be the file of the old song. It takes the place of that, on the stand as well.
      const heir = now.find(({ instead }) => instead && isOnStand(instead));
      return { now, heir, first: heir ? await library.open(heir.id) : first };
    });
    afterwards(opening, ({ now, heir, first }) => {
      reading -= 1;
      taken.push(...now);
      if (heir) savePlace(true); // which is then handed on
      for (const { instead, id } of now) if (instead) store.carry(instead, id);
      const goesUp = first !== null && (Boolean(heir) || !song || wish === wishes);
      if (goesUp && song && files.length > 1) useSong(first); // the songs stay open
      else if (goesUp) putOnStand(first);
      for (const { instead, id } of now) if (instead && !listed(instead)) dropReplaced(instead, id);
      tellOfFiles(now, goesUp);
    });
  }

  function dropReplaced(id, heir) {
    if (id === oldSong) dropOldSong();
    store.forget(id);
    showAfter(recorder.moveSong(id, heir));
  }

  // Says what has become of files: beside the button where that is to be seen, and elsewhere in passing. Which of several could
  // not be used stands beside the button then, too, for when the songs are opened: in passing they are only counted.
  function tellOfFiles(now, goesUp) {
    const beside = !song || (menuOpen && menuAt === 'songs');
    if (beside || taken.length > 1) importError = refusedLine(taken);
    if (beside) {
      imported = addedLine(taken);
      return;
    }
    const words = openedNotice(now);
    // What the song itself gave cause to say when it went on the stand (that a hand has nothing to play) is not lost over it.
    showNotice(goesUp && notice ? { text: `${notice.text} ${words.text}`, short: notice.short } : words);
  }

  // ---------------------------------------------------------------- the stretch and the pass

  // The stretch a step is practised in: the looped spot, the whole song, or its section. Listen mode ends with the song.
  function stretchOf(step) {
    if (spot && settings.loop && step >= spot.from && step <= spot.to) return { from: spot.from, to: spot.to };
    spot = null;
    if ((settings.through || settings.mode === 'listen') && !settings.loop) return { from: 0, to: lastStep() };
    const section = chart.sections[chart.steps[step].section];
    return { from: section.firstStep, to: section.lastStep };
  }

  // Where the stretch ends in song time: at the step after its last, or before it where the next section begins, or for
  // a spot the next bar. The last stretch has no end but the song's.
  function stretchEnd() {
    if (range.to === lastStep()) return Infinity;
    const last = chart.steps[range.to];
    const after = chart.steps[range.to + 1];
    const line = spot ? chart.bars.find((bar) => bar.number > last.bar) : chart.sections[after.section];
    return line && line.tick > last.tick ? Math.min(after.time, line.time) : after.time;
  }

  // What the session is told to go round: nothing when the song is played through, which it then ends by itself.
  const sessionLoop = () => (settings.through && !settings.loop && !spot ? null : { from: range.from, to: range.to });

  function stretchTitle() {
    if (spot) return barsTitle(chart.steps[range.from].bar, chart.steps[range.to].bar);
    if (range.from === 0 && range.to === lastStep() && settings.through && !settings.loop) return song.title;
    return chart.sections[chart.steps[range.from].section].name;
  }

  // From a step on the pass is to be played again. Changed in place: another array would be another pass.
  function forgetFrom(step) {
    for (const result of pass.results.slice(step)) Object.assign(result, untouched());
    revision += 1;
  }

  function savePlace(always) {
    if (!chart || !song || screen === 'summary') return; // the summary has stored where the next visit goes on
    const step = chart.steps[here()];
    if (!always && step.bar === savedBar) return;
    savedBar = step.bar;
    store.setPlace(song.id, step.tick);
  }

  function saveProfile() {
    if (!source || source.kind !== 'mic' || (check && !check.learning)) return;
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
    const key = target ? `${epoch}:${moves}:${target.id}:${target.then.map((next) => next.id).join()}` : '';
    if (key === pushed) return;
    pushed = key;
    source.setTarget(target);
  }

  // ---------------------------------------------------------------- practice: sessions

  // Lets go of the session or the playing that is going on; the place is kept. A replay of it is over.
  function endPractice() {
    closeReplay();
    if (screen !== 'summary') place = here();
    const measured = session && session.state.mode === 'tempo' && session.state.latencyKnown;
    if (measured && input.source === 'mic') micLatency = session.state.latency;
    if (session || loaded || transport.playing) silence();
    session = null;
    playState = 'ready';
    pausedBy = '';
    countIn = null;
    beats = [];
    askAfresh();
    oneHanded = NOT_ONE_HAND;
    offer = '';
    flash = null;
    verdictOf('none');
    pushTarget();
  }

  // A step is asked for from its beginning: what was heard at one before says nothing of it.
  function askAfresh() {
    progress = null;
    lacked = null;
    drowned = 0;
    brought.clear();
    loudness.afresh();
  }

  // Play has just been started, resumed, moved or brought round: in play-along a count-in leads to the step. What
  // still sounds is silenced first, before the session's next events put the clicks of that count-in on the
  // clock: silencing takes scheduled clicks with it.
  function lead() {
    playFrom = session.state.position;
    askAfresh();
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

  // The same by the person's own doing, and the first beat announced at once, so that its click gets all the notice there is.
  function go(now) {
    playSince = now;
    lead();
    if (along()) onSessionEvents(session.tick(now), now);
  }

  function startPlay() {
    if (!source && settings.mode !== 'listen') {
      setup(here(), { run: true }); // the input was let go of when the page was left: this tap starts it again
      return;
    }
    if (starting && settings.mode !== 'listen') {
      onceListening = { run: true }; // no tap is lost on an input that is not ready yet
      return;
    }
    const now = clock();
    pausedBy = '';
    if (settings.mode !== 'follow') {
      clockFrom = now;
      clockDue = wall() + CLOCK_SECONDS;
    }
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
    sleepAt = wall() + PAUSED_AWAKE_SECONDS;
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
  // listen wait for the big button unless `run` says the tap that led here was the start. To play it takes the input
  // of the settings: another one, or none, is replaced by it first, and practice is set up again once it runs.
  function setup(step, { run = false, stay = false } = {}) {
    endPractice();
    const at = clampStep(step);
    range = stretchOf(at);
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
    } else if (!source || source.kind !== settings.input) {
      begin(settings.input, { run, stay });
      return;
    } else if (!starting) {
      // The pass goes on from here, unless it is over or was of another stretch.
      const goesOn = pass && !pass.over && at >= pass.range.from && at <= pass.range.to;
      if (!goesOn) pass = { results: chart.steps.map(untouched), timed: true, unheard: false, over: false };
      Object.assign(pass, { range, timed: pass.timed && along() });
      forgetFrom(at);
      const measured = micLatency === null ? {} : { latency: micLatency };
      session = createSession(chart, {
        mode: along() ? 'tempo' : 'wait',
        loop: sessionLoop(),
        tempoScale: settings.tempo,
        startStep: at,
        autoAdvance: settings.autoAdvance,
        ...(input.source === 'mic' ? measured : { latency: 0, lookahead: KEYS_AHEAD }),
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

  // Counts the pass that has come to its end, and keeps it if it is the best one.
  function finish() {
    keep(() => takes.end());
    const title = stretchTitle();
    const whole = !spot && settings.through && !settings.loop;
    const index = chart.steps[range.to].section;
    const more = !whole && !spot && index + 1 < chart.sections.length;
    const next = more ? { section: index + 1, name: chart.sections[index + 1].name } : null;
    const key = bestKey(whole ? '*' : title, pass.timed);
    const best = spot ? null : store.best(key);
    const judge = pass.unheard ? 'mic' : settings.input;
    passed = { chart, range, results: pass.results, input: judge, timed: along(), title, next, best };
    const counted = summed();
    if (!spot) store.setBest(key, { confirmed: counted.confirmed, steps: counted.steps });
    return counted;
  }

  const summed = () => summarizePass({ ...passed, names: settings.names });

  function showSummary(counted) {
    summary = counted;
    pass.over = true;
    ringsUntil = wall() + RINGS_ON;
    keep(() => takes.ring(struckAt ?? clock()));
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
    place = counted.next ? chart.sections[counted.next.section].firstStep : range.from;
    store.setPlace(song.id, chart.steps[place].tick);
    savedBar = -1;
    pushTarget();
    saveProfile();
    touch();
  }

  // `inNoise`: whether what they follow from is a strike that hardly stood out of a loud room.
  function onSessionEvents(events, now, inNoise = false) {
    if (!events.length) return; // most frames and many strikes change nothing: nothing is drawn for them
    let jumped = 0; // steps gone by unconfirmed at one blow: the source has caught up with a player who had moved on
    for (const event of events) {
      if (event.type === 'advance' || event.type === 'miss') {
        const status = event.type === 'miss' ? 'miss' : event.status;
        Object.assign(pass.results[event.step], { status, offset: event.type === 'miss' ? null : event.offset });
        if (status === 'miss' && settings.input === 'mic') pass.unheard = true;
        if (status === 'unconfirmed') jumped += 1;
        lastAdvance = { step: event.step, status };
        moves += 1;
        watchHands(event.step, status);
        askAfresh();
        oneHanded = { ...oneHanded, at: -1 };
        // Moved on by the app after unsure tries: said once, so that the step is not thought to be confirmed.
        const line = movedOnLine(status, false);
        flash = line ? passingLine(line) : null;
        verdictOf('waiting');
        revision += 1;
        savePlace(false);
      } else if (event.type === 'wrong') {
        // Not counted yet: it may be the player going on with the song. It is said at once all the same, for the page
        // stays. If the step is then struck after all, the session counts it, just before it moves on.
        if (event.counted !== false) {
          pass.results[event.step].wrong += 1;
          revision += 1;
        }
        if (event.step === session.state.position) {
          const built = progress && progress.step === event.step ? progress : {};
          verdictOf('wrong', { ...built, wrong: Array.isArray(event.notes) ? [...event.notes] : [] });
        }
      } else if (event.type === 'again') {
        moves += 1; // the source has gone on to the next step: it is given this one once more
      } else if (event.type === 'unclear') {
        onUnclear(event, inNoise);
      } else if (event.type === 'repeat') {
        // The chord that is done, struck once more by somebody who found it key by key: the page has gone on, and says so. It
        // was no strike at this step.
        loudness.afresh();
        settleVerdict();
        flash = passingLine(repeatLine(event.status));
      } else if (event.type === 'countin') {
        if (settings.clicks) synth.click(event.time, event.downbeat);
        if (countIn && countIn.of === 0) countIn = { beat: 0, of: event.of, barBeat: 0 };
        beats.push({ beat: event.beat, of: event.of, barBeat: event.barBeat, time: event.time });
      } else if (event.type === 'loop') {
        const counted = finish();
        if (!settings.loop) {
          // The stretch is done: the session is held where it came round to, and the summary takes over.
          session.pause(now);
          showSummary(counted);
          return;
        }
        showNotice(roundNotice({ pass: event.pass, confirmed: counted.confirmed, steps: counted.steps }), ROUND_SECONDS);
        forgetFrom(range.from);
        Object.assign(pass, { timed: along(), unheard: false });
        lead();
      } else if (event.type === 'done') {
        showSummary(finish());
        return;
      }
    }
    if (jumped > 1 && !along()) flash = passingLine(caughtUpLine(jumped), GLANCE_SECONDS);
    // The source is told at once, whoever moved play on. A step the clock gave up is news to it: were it left
    // listening for that one, it would take what is struck next for wrong, and every step after for missed.
    pushTarget();
    touch();
  }

  // A strike the source could not make out, or one that brought nothing new of its chord. One that is no try (too unlikely,
  // or too soon after the last one) is only mentioned for a moment, and takes the place of nothing that is surer. `inNoise`: it
  // hardly stood out of a loud room. The first like that may be chance; from the second on the room is the reason, and the line
  // says so, but for where it can name the one key that was not heard.
  function onUnclear(event, inNoise) {
    if (inNoise) drowned += 1;
    const isTry = event.counted !== false;
    if (isTry) {
      pass.results[event.step].unclear = event.tries;
      revision += 1;
    }
    if (event.step !== session.state.position || (!isTry && verdict.kind === 'wrong')) return;
    if (isTry || verdict.kind !== 'unsure') verdictOf('unsure', heardOf(event), isTry ? VERDICT_SECONDS : GLANCE_SECONDS);
    else verdictUntil = Math.max(verdictUntil, wall() + GLANCE_SECONDS);
    const lacks = verdict.missing.length === 1 ? verdict.missing[0] : null;
    if (inNoise && lacks === null && drowned >= DROWNED_STRIKES) {
      tooLoud = true;
      verdictUntil = wall() + VERDICT_SECONDS;
    }
    if (!isTry) return;
    stillLacks = lacks !== null && lacks === lacked;
    lacked = lacks;
    watchHands(event.step);
  }

  // What is known of the keys of the step after an unsure strike: what the source reported of the chord being
  // built, and what can be read from its guess at the keys it heard.
  function heardOf(event) {
    const built = progress && progress.step === event.step ? progress.have : [];
    const heard = [...built, ...(Array.isArray(event.notes) ? event.notes : [])];
    const keys = keysOf(chart.steps[event.step]);
    const have = keys.filter((midi) => heard.includes(midi));
    return have.length ? { have, missing: keys.filter((midi) => !heard.includes(midi)) } : {};
  }

  function onProgress(event) {
    if (!moving() || event.id !== session.state.position) return;
    const listed = (list) => (Array.isArray(list) ? [...list] : []);
    progress = { step: event.id, have: listed(event.have), missing: listed(event.missing) };
    for (const midi of progress.have) brought.add(midi);
    const count = progress.have.length;
    const at = wall();
    // The player is at this step now: what was said of the one before has been read, and makes room for what there is to say here.
    // But for a key that is told of right after that: it was struck with the chord that is over, and is one of this one too.
    if (flash && count && clock() > flash.since + PROGRESS_LATE) flash.until = Math.min(flash.until, at + BUILDING_SECONDS);
    if (verdict.kind === 'wrong' && at < verdictUntil - VERDICT_SECONDS + BUILDING_SECONDS) {
      // The right keys of the chord that had the wrong one in it: they are ticked, and what was said of that one stays.
      verdict = { ...verdict, have: progress.have, missing: progress.missing };
      touch();
    } else if (!verdict.have.length) {
      // The first keys of a chord. The others are most likely on their way: nothing is said, and nothing flickers.
      buildingAt = count ? Math.min(buildingAt, at + BUILDING_SECONDS) : Infinity;
    } else if (count >= verdict.have.length) {
      settleVerdict();
    } else if (verdict.kind === 'building') {
      // By microphone the keys of a chord fade one after the other, and one that is hardly heard any more comes and
      // goes. What is shown grows at once and shrinks after a moment, or it would flicker.
      verdictUntil = Math.min(verdictUntil, at + FADING_SECONDS);
    }
  }

  // Whoever plays one hand where both are asked for has every such step refused, and to be asked again and again does not say
  // why. It shows in the keys the source names: the whole part of the one hand, and nothing of the other, not even a key that is
  // wrong. A step counts as soon as a strike at it was a try, for a hand may only have come before the other, or when it is left
  // without being confirmed; the third in a row makes the offer. One that is confirmed after all does not count, for the other hand
  // may be too soft to be heard each time, or not have played at all. One step confirmed at the first go, or left with other keys
  // missing, and there is no row. `status`: how the step has ended, '' while it is played.
  function watchHands(at, status = '') {
    const { notes } = chart.steps[at];
    if (along() || notes.every((note) => note.hand === notes[0].hand)) return;
    const [first] = notes.filter((note) => brought.has(note.midi));
    const alone = Boolean(first) && !pass.results[at].wrong
      && notes.every((note) => brought.has(note.midi) === (note.hand === first.hand));
    const counted = oneHanded.at === at;
    if (status === 'hit' && alone && counted) {
      oneHanded = { ...oneHanded, steps: oneHanded.steps - 1 };
    } else if (status === 'hit' || (status && first && !alone)) {
      oneHanded = NOT_ONE_HAND;
      offer = '';
    } else if (alone && !counted) {
      const more = oneHanded.hand === first.hand;
      oneHanded = { hand: first.hand, steps: more ? oneHanded.steps + 1 : 1, at };
      if (!more) offer = '';
      if (oneHanded.steps < ONE_HAND_STEPS || notice || offered.has(song.id)) return;
      offered.add(song.id);
      offer = first.hand === 'R' ? 'right' : 'left';
    }
  }

  // "I played it": the step ends as not confirmed when the app heard something it could not make out on this go,
  // and as moved on by the player when it heard nothing at all.
  function playedIt() {
    const now = clock();
    const at = session.state.position;
    const heard = pass.results[at].unclear > 0;
    const events = heard ? session.pass(now) : session.skip(now);
    onSessionEvents(events, now);
    if (screen === 'practice' && lastAdvance && lastAdvance.step === at) {
      flash = passingLine(movedOnLine(lastAdvance.status, true));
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
  function moveTo(step, { within = false } = {}) {
    let to = clampStep(step);
    if (within) to = Math.min(range.to, Math.max(range.from, to));
    dropNotice();
    const next = stretchOf(to);
    const same = next.from === range.from && next.to === range.to;
    if (screen !== 'practice' || !same || (!session && settings.mode !== 'listen')) {
      const stay = screen === 'practice' && heldByPlayer();
      const run = movingByClock();
      screen = 'practice';
      setup(to, { run, stay });
      return;
    }
    const now = clock();
    if (session) {
      session.seek(to, now);
      forgetFrom(to);
      lastAdvance = null;
      flash = null;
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
      if (moving()) flash = passingLine(backLine(chart.steps[to].bar));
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

  // The stretch in song time: from its first step, or from where its section begins when that is earlier, to its end.
  function listenSpan() {
    const first = chart.steps[range.from];
    const section = chart.sections[first.section];
    const from = range.from === 0 ? 0 : range.from === section.firstStep ? Math.min(section.time, first.time) : first.time;
    let to = stretchEnd();
    if (settings.loop && to === Infinity) {
      const events = playbackOf('all').events;
      to = Math.max(chart.duration, events[events.length - 1].time) + 0.001; // only what has an end can go round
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

  // What is heard changes many times a second: it goes straight to the view, past the Model.
  function showHeard(level, notes) {
    try {
      view.heard({ level, notes });
    } catch (error) {
      complain(error);
    }
  }

  function closeSource() {
    const old = source;
    source = null;
    loudness.reset();
    starting = null;
    isWaiting = false;
    askingAt = Infinity;
    pushed = null;
    devices = [];
    if (old) old.stop();
    if (old && !destroyed) showHeard(SILENCE, []); // or the keys that were down would stay down on the picture
    input = { source: 'none', status: 'off', warnings: [], device: '', midiAvailable };
    announceSound('playback');
    touch();
  }

  // An input that does not start, or stops working. Where nothing is being played it is not missed, and nothing is
  // said: play starts it again (setup).
  function failSource(error, kind) {
    if (!listening() && screen !== 'summary' && !replay) {
      showTrouble(error, kind);
      return;
    }
    closeSource();
    if (screen !== 'soundcheck') return;
    dropCheck(); // a replay lies over it, and beneath that there is nothing to check any more
    screen = 'start';
  }

  // The ways to go on without the input that is in trouble.
  function waysPast(error, kind) {
    const ways = ['keys', 'listen'];
    if (kind !== 'midi' && midiAvailable) ways.unshift('midi');
    if (kind === 'midi' || (store.device && PICK_AT_FAULT.includes(error.code))) ways.unshift('mic');
    return ways;
  }

  function showTrouble(error, kind, ways = waysPast(error, kind)) {
    endPractice();
    closeSource();
    dropCheck();
    shutSheet();
    failedKind = kind;
    trouble = {
      code: String(error.code || 'unknown'),
      message: String(error.message || ''),
      hint: String(error.hint || ''),
      detail: String(error.detail || ''),
      canRetry: !NOT_RETRYABLE.includes(error.code),
      fix: error.fix || '',
      link: error.link || '',
      ways,
    };
    screen = 'trouble';
    touch();
  }

  // Leaves the trouble page for the one a visit begins with.
  function toFirstPage() {
    trouble = null;
    screen = song ? 'start' : 'empty';
    touch();
  }

  // What is switched on in the permissions of the page around loads this one again, as a rule. Until then, or where that does not
  // happen, the first page says how to go on.
  function openPermissions() {
    const at = trouble;
    track(host.openPermissions().then((error) => enter(() => {
      if (trouble !== at) return; // the person has gone on meanwhile
      if (error) showTrouble(error, failedKind);
      else if (host.say === 'allowed') toFirstPage();
    })));
  }

  function copyLink() {
    track(host.copyLink().then((done) => enter(() => showNotice(copiedNotice(done)))));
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
      if (state.status === 'error' && starting !== from) failSource(state.error || describeError('unknown'), from.kind);
    });
  }

  // While something is heard again, what the source hears is nobody's: it is not of then, and what has stopped for it, a pass or a
  // sound check with all it remembers of the sound, is to be found as it was.
  function onSourceEvent(from, event) {
    if (from !== source || !event || destroyed || replay) return;
    if (event.type === 'hear') {
      const level = Number.isFinite(event.level) ? event.level : SILENCE;
      const notes = Array.isArray(event.notes) ? event.notes : [];
      if (from.kind === 'mic') loudness.hear(event.time, event.level, notes); // the others make up a level, for the meter to move
      if (check && check.handle(event)) enter(showCheck);
      keep(() => takes.hear(event.time, { level, notes }));
      showHeard(level, notes);
      return;
    }
    enter(() => {
      if (screen === 'soundcheck' && check) {
        if (check.handle(event)) showCheck();
        return;
      }
      loudness.answer(event);
      if (screen !== 'practice' || !session) return;
      // In play-along the clock moves play on: some keys of a chord are shown there, and what an answer was to matters to nobody.
      if (along() && event.type === 'progress') {
        keepStrike(event.time - PROGRESS_LATE);
        onProgress(event);
        return;
      }
      const asked = chart.steps[event.id]; // none for an answer that comes late from the sound check
      const weighed = along() ? event : loudness.weigh(event, asked ? keysOf(asked) : []);
      const told = event.type === 'progress' ? { ...weighed, onsetTime: event.time - PROGRESS_LATE } : weighed;
      if (moving() && told.onsetTime < playSince - WITH_THE_TAP) {
        passOver(told);
        return;
      }
      keepStrike(told.onsetTime);
      if (told.type === 'progress') onProgress(told);
      const now = clock();
      onSessionEvents(session.handle(told, now), now, told.drowned);
    });
  }

  // A detector that is given a new step listens back over the last half second, since in play most steps reach it late. Given
  // one because play goes on, it finds what was struck in the pause. That was no playing: nothing is said of it, and the step
  // the detector takes for done is asked for once more, from its beginning.
  function passOver(event) {
    loudness.afresh();
    if (event.type !== 'match') return;
    progress = null;
    settleVerdict();
    pushed = null;
    pushTarget();
  }

  // The sound check has got on.
  function showCheck() {
    checkView = null;
    pushTarget();
    saveProfile(); // the tuning shows as soon as the engine has measured it
    touch();
  }

  // Lets go of the sound check there is; its ids are not used again.
  function dropCheck() {
    if (check) checkIds = check.nextId;
    check = null;
    checkView = null;
  }

  function startCheck() {
    endPractice();
    isWaiting = false;
    dropCheck();
    checkNext = false;
    shutSheet();
    check = createSoundCheck({
      keys: soundCheckKeys(chart),
      chord: soundCheckChord(chart),
      firstId: checkIds,
      onStrike: loudness.answer, // a strike here tells how loud the player is; talk that was taken for a key does not
    });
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
    if (quiet) {
      source.pause();
      showHeard(SILENCE, []);
    } else {
      source.resume();
    }
  }

  // On to practice at the place kept, by way of the sound check when that is due.
  function enterPractice({ run = false, stay = false } = {}) {
    const micRuns = source && source.kind === 'mic' && settings.input === 'mic' && !starting;
    if (micRuns && !listening() && (checkNext || !store.checked)) {
      quietMic(false);
      startCheck();
      return;
    }
    screen = 'practice';
    quietMic(settings.mode === 'listen');
    setup(place, { run, stay });
  }

  // On with the input that listens now. Nobody is interrupted who went to listen while the browser asked, or hears a recording:
  // leaving listen mode takes the input up, and so does the end of the replay (`flush`).
  function takeUp() {
    isWaiting = replay !== null;
    if (replay || listening()) quietMic(true);
    else enterPractice(onceListening);
  }

  // The replay is over. The sheet that is open by now stays open, though a sound check that is due shuts it.
  function endWait() {
    const sheet = menuOpen ? menuAt : '';
    takeUp();
    if (sheet && !menuOpen) onMenu(true, sheet);
  }

  // An input chosen is a choice to play: listen mode is left for the mode that was in use before it.
  function choose(kind) {
    setSetting('input', kind);
    if (settings.mode === 'listen') setSetting('mode', store.playMode);
    begin(kind);
  }

  // Starts a source, and says what has come of it. The page around this one may have to do with it that the microphone was refused.
  async function outcome(made) {
    if (made.kind !== 'mic') return made.start();
    host.asking();
    const state = await made.start();
    if (state.status === 'error') return { ...state, error: await host.explain(state.error || describeError('unknown')) };
    if (state.status !== 'off') host.answered(); // it is off when it was stopped before there was an answer: the page is loaded again
    return state;
  }

  // Starts an input. Always the direct result of a tap: the audio context is made and the microphone asked for
  // before anything here waits. `run` and `stay` are for the practice it leads to.
  function begin(kind, { run = false, stay = false } = {}) {
    // Another microphone picked during the sound check: the check stays on show while that one starts.
    const checking = kind === 'mic' && checkNext && screen === 'soundcheck' && check !== null;
    const seen = visible();
    if (screen === 'summary') place = range.from; // the stretch it is the summary of, with the new input
    endPractice();
    // The practice screen shows its stretch while the browser asks, and during the sound check another place may have been picked.
    range = stretchOf(place);
    closeSource();
    if (!checking) dropCheck();
    trouble = null;
    if (kind === 'mic') announceSound('auto');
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
    const micHooks = { ...hooks, onTape, audioContext: context, profile: store.profile, createMicInput: env.createMicInput };
    const made =
      kind === 'mic'
        ? createMicSource({ ...micHooks, urls: micOptions.urls, env: micOptions.env })
        : kind === 'midi'
          ? createMidiSource({ ...hooks, onPedal, openMidiInput: env.openMidiInput })
          : createKeysSource(hooks);
    source = made;
    starting = made;
    onceListening = { run, stay };
    askingAt = wall() + ASKING_SECONDS;
    if (kind === 'mic' && store.device) made.choose(store.device);
    input = { source: kind, status: 'starting', warnings: [], device: '', midiAvailable };
    touch();
    track(
      outcome(made).then((state) => {
        if (made !== source) return;
        enter(() => {
          starting = null;
          askingAt = Infinity;
          if (state.status === 'error') failSource(state.error || describeError('unknown'), kind);
          else takeUp();
          if (seen && !visible()) putAway(); // the person has left meanwhile: nothing is played behind their back
        });
      }),
    );
  }

  // ---------------------------------------------------------------- settings

  function onSet(key, raw) {
    const value = cleanSetting(key, raw);
    if (value === undefined) return;
    if (value === settings[key]) {
      // The names in force may be there because of the browser's language. Tapped, they are the person's choice, and stay.
      if (key === 'names') store.setSetting(key, value);
      return;
    }
    if (key === 'hands' && value === noHand) return;
    const { mode } = settings;
    setSetting(key, value);
    if (key === 'replay') switchRecording(value);
    if (!chart) return;
    const now = clock();
    if (key === 'names') {
      // Play is left alone. What names a note is said again: here what is kept, by the next render all the rest.
      songInfo = { ...songInfo, keyName: keyTitle(chart.song.key, value) };
      checkView = null;
      if (summary) summary = summed();
    } else if (key === 'octaves') {
      if (source) source.setOptions({ octaveTolerant: value });
    } else if (key === 'autoAdvance') {
      if (session) session.setAutoAdvance(value);
    } else if (key === 'tempo') {
      if (session) session.setTempoScale(value, now);
      else if (loaded === 'all') transport.setTempo(value, now);
    } else if (key === 'through' || key === 'loop') {
      if (screen !== 'practice') return;
      dropNotice();
      range = stretchOf(position());
      revision += 1;
      if (session) {
        pass.range = range;
        session.setLoop(sessionLoop(), now);
        if (loaded) transport.stop(); // the other hand is loaded to the end of a stretch
        loaded = '';
      } else if (loaded === 'all') {
        relisten();
      }
    } else if (key === 'hands' || key === 'transpose') {
      const stay = heldByPlayer();
      const tick = barTick(screen === 'summary' ? range.from : position());
      const looped = spot && settings.loop ? spot.bars : null;
      const was = screen;
      const taken = value === asking(); // the hand that was offered
      endPractice();
      dropNotice();
      rebuildChart(tick, looped);
      if (was === 'practice' || was === 'summary') {
        screen = 'practice';
        setup(place, { stay });
        if (taken) showNotice(oneHandNotice(value));
      } else if (was === 'soundcheck') {
        startCheck();
      }
    } else if (key === 'mode') {
      if (!onPractice()) return;
      const stay = mode !== 'listen' && heldByPlayer();
      const at = here();
      endPractice();
      dropNotice();
      place = at;
      enterPractice({ stay });
    } else if (key === 'input') {
      // In listen mode nothing is played: the input chosen is started on leaving it, and the other one is let go.
      if (settings.mode !== 'listen' && screen !== 'start') {
        // The player's pause outlasts any number of changes, also one made while the input chosen before is still starting.
        begin(value, { stay: heldByPlayer() || Boolean(starting && onceListening.stay) });
      } else if (listening()) {
        closeSource();
      }
    }
  }

  // ---------------------------------------------------------------- a replay

  const replaying = () => replay !== null && replay.state === 'playing';

  // Hears again what was just played, over the practice that has stopped or its summary, and begins at once.
  function openReplay() {
    if (!secondsKept()) return;
    if (!replay || replay.id) {
      closeReplay();
      const best = keep(() => {
        takes.rest(clock()); // the last chord may still be ringing out
        return takes.best;
      });
      if (!best || !layReplay(best, chart, { id: '', begun: 0, fromList: false })) {
        dropBest();
        return;
      }
    }
    beginReplay();
  }

  // Hears a recording of the list, from every page on which the list opens. One that is not in memory is read first: the sheet stays
  // open meanwhile, and whatever else the person does puts an end to that. The sound comes only of a tap, and so before the reading.
  function openTake(id) {
    const entry = song && recorder.list(song.id).find((one) => one.id === id);
    if (!entry || moving()) return;
    if (!ensureAudio(true)) {
      showNotice(silentNotice());
      return;
    }
    const { hands, transpose, at: begun } = entry;
    const of = chart.hands === hands && chart.transpose === transpose ? chart : buildChart(song, { hands, transpose });
    const about = { id, begun, fromList: menuOpen && menuAt === 'takes' };
    const hear = (take) => {
      closeReplay(); // the one over which the list was opened
      if (layReplay(take, of, about)) beginReplay();
      else showNotice(unheardNotice('unreadable'));
    };
    const held = recorder.held(id);
    if (held) {
      hear(held);
      return;
    }
    const asked = { id, lateAt: wall() + READING_SECONDS, isLate: false };
    beingRead = asked;
    afterwards(recorder.read(id, of.steps), (take) => {
      if (beingRead !== asked) return;
      beingRead = null;
      if (typeof take === 'string') showNotice(unheardNotice(take));
      else hear(take);
    });
  }

  // Whoever does something else, or goes away, is not waiting for a recording any more.
  function stopReading() {
    if (!beingRead) return;
    beingRead = null;
    touch();
  }

  // Lays a take over the page, on the chart it was played on. Returns whether it can be heard.
  function layReplay(made, of, about) {
    try {
      const take = readTake(made, of.steps);
      const seconds = secondsOf(made);
      if (!seconds) return false;
      const player = createReplay({ take, audio, synth });
      replay = { ...about, take, player, of, seconds, state: 'paused', at: 0, page: null, heard: null };
    } catch (error) {
      complain(error);
      return false;
    }
    if (!starting) quietMic(true);
    if (!source || source.kind !== 'mic') announceSound('playback');
    if (playState === 'paused') pausedBy = 'player'; // to be found so, whatever had paused it
    touch();
    return true;
  }

  function beginReplay() {
    dropNotice();
    shutSheet();
    playReplay(replay.take.opensAt);
  }

  // What was just played cannot be heard, or is not to be heard any more, and is offered no longer.
  function dropBest() {
    keep(() => takes.clear());
    touch();
  }

  // Back to where it was opened from.
  function closeReplay() {
    if (!replay) return;
    const { player } = replay;
    replay = null;
    player.stop();
    clockDue = Infinity;
    if (!destroyed) showHeard(SILENCE, []);
    if (!starting) quietMic(settings.mode === 'listen' && screen !== 'soundcheck');
    sleepAt = wall() + PAUSED_AWAKE_SECONDS;
    touch();
  }

  // The same by the person's own doing: one that was opened from the list leads back to it.
  function leaveReplay() {
    if (!replay) return;
    const { fromList } = replay;
    closeReplay();
    if (fromList) onMenu(true, 'takes');
  }

  // Has the player do something, and returns its answer. The replay of a take that cannot be played is over.
  function withPlayer(work) {
    const { player, id } = replay;
    try {
      return work(player);
    } catch (error) {
      complain(error);
      if (id) {
        leaveReplay();
        showNotice(unheardNotice('unreadable'));
      } else {
        closeReplay();
        dropBest();
      }
      return undefined;
    }
  }

  function playReplay(at) {
    ensureAudio(false);
    const now = clock();
    clockFrom = now;
    clockDue = wall() + CLOCK_SECONDS;
    replay.state = 'playing';
    withPlayer((player) => player.play(at, now));
    if (!replay) return;
    showMoment(at);
    touch();
  }

  function pauseReplay() {
    if (!replaying()) return;
    replay.player.pause(clock());
    stillReplay('paused');
    showMoment(replay.player.position);
  }

  // It does not play any more: nothing is heard, now or then.
  function stillReplay(state) {
    replay.state = state;
    replay.heard = null;
    showHeard(SILENCE, []);
    touch();
  }

  function moveReplay(at) {
    withPlayer((player) => player.seek(at, clock()));
    if (!replay) return;
    if (replay.state === 'finished') stillReplay('paused');
    showMoment(at);
  }

  function finishReplay() {
    const { seconds } = replay.take;
    withPlayer((player) => {
      player.pause(clock());
      player.seek(seconds, clock());
    });
    if (!replay) return;
    stillReplay('finished');
    showMoment(seconds);
  }

  function runReplay(now) {
    const heard = withPlayer((player) => player.pump(now));
    if (!replay) return;
    if (heard.ended) stillReplay('finished');
    showMoment(heard.at);
  }

  // Shows a moment of the replay: what changes with every frame straight to the view, the rest by the Model where it is another.
  function showMoment(at) {
    const { take } = replay;
    const page = take.page(at);
    if (page !== replay.page || Math.floor(at) !== Math.floor(replay.at)) touch();
    Object.assign(replay, { at, page });
    const songTime = take.songTime(at);
    if (songTime !== null) showFrame(songTime);
    if (!replaying()) return;
    const heard = take.heard(at);
    if (heard !== replay.heard) showHeard(heard.level, heard.notes);
    replay.heard = heard;
  }

  // The settings a replay is seen with: those in force, but for how it was played.
  function settingsOfThen() {
    const { take, of: { hands, transpose }, page: { tempo, loop } } = replay;
    return Object.freeze({ ...settings, hands, transpose, mode: take.mode, tempo, loop });
  }

  // The Model while a replay is open: what the page showed then, laid over what it would show now.
  function asOfThen(now) {
    const { take, of, page, state, at, seconds, id, begun } = replay;
    const { tempo, loop, message, ...practice } = page;
    const then = settingsOfThen();
    const counts = state === 'playing' && practice.countIn !== null;
    const { section } = practice;
    const sections = () => (id
      ? sectionsOf(of, then, section)
      : now.menu.sections.map((one) => ({ ...one, current: one.index === section })));
    return {
      ...now,
      screen: 'practice',
      song: id ? infoOf(of) : now.song,
      chart: of,
      settings: then,
      start: null,
      practice: {
        ...practice, state: counts ? 'countin' : state, countIn: counts ? practice.countIn : null, offer: '',
        message: message ?? lineOf(practice, of),
      },
      soundcheck: null,
      summary: null,
      trouble: null,
      replay: {
        at: state === 'finished' ? seconds : Math.min(seconds, Math.floor(at)), seconds, input: take.input, id, begun,
      },
      menu: now.menu && { ...now.menu, sections: sections() },
    };
  }

  // Whether an action begins something else than the replay that is open: that is closed first.
  function endsReplay(action) {
    const { type, key, value, files } = action;
    if (type === 'import') return Array.from(files || []).length === 1;
    if (type === 'forget-takes' && !replay.id) return chosenTakes(action).length > 0; // the pass that rests goes with them
    if (type === 'forget-take' || type === 'forget-takes') return chosenTakes(action).includes(replay.id || idOfBest());
    if (type !== 'set') return ENDS_REPLAY.includes(type);
    const wanted = LOOKS.includes(key) ? undefined : cleanSetting(key, value);
    return wanted !== undefined && !(wanted === settings[key] && wanted === settingsOfThen()[key]);
  }

  // What an action means to the replay that is open. Returns whether it was meant for that.
  function steerReplay({ type, step, index }) {
    const { take, of, state, at } = replay;
    if (type === 'main' || type === 'pause') {
      if (menuOpen) return true;
      if (replaying()) pauseReplay();
      else playReplay(state === 'finished' ? take.opensAt : at);
    } else if (type === 'back' || type === 'forward') {
      if (menuOpen) return true;
      const there = take.toBar(type === 'back' ? -1 : 1, at);
      if (there !== at) moveReplay(there);
      else if (type === 'forward' && state !== 'finished') finishReplay(); // the last bar has only its end before it
    } else if (type === 'seek') {
      if (Number.isFinite(step)) moveReplay(take.toStep(clampInt(step, 0, of.steps.length - 1), at));
    } else if (type === 'section') {
      if (!Number.isInteger(index) || !of.sections[index]) return true;
      moveReplay(take.toStep(of.sections[index].firstStep, at));
      onMenu(false);
    } else {
      return ['again', 'next', 'both-hands'].includes(type); // which are of the summary, or answer practice: neither shows
    }
    return true;
  }

  // ---------------------------------------------------------------- the list of recordings

  const idOfBest = () => (takes ? recorder.idOf(takes.best) : '');

  // The recordings an action is about, of those that are in the list.
  function chosenTakes({ type, id, all }) {
    if (type === 'forget-take') return recorder.ids().filter((one) => one === id);
    return all ? recorder.ids() : song ? recorder.list(song.id).map((one) => one.id) : [];
  }

  function renameTake(id, name) {
    if (!song || !recorder.list(song.id).some((one) => one.id === id && one.kept)) return;
    afterwards(recorder.rename(id, cleanTitle(name)), (done) => {
      if (!done) showNotice(unsavedNotice('name'));
    });
  }

  function forgetTakes(action) {
    const ids = chosenTakes(action);
    if (!ids.length) return;
    const isOne = action.type === 'forget-take';
    const whose = action.all ? '' : song && song.id;
    afterwards(isOne ? recorder.forget(ids) : recorder.forget(ids, whose), (done) => {
      if (!done) showNotice(unsavedNotice(isOne ? 'take' : 'takes'));
      else if (!isOne || ids.includes(idOfBest())) dropBest(); // what is deleted is not in memory either, nor a pass that rests
    });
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
    if (!moving()) startPlay();
    else if (settings.mode === 'follow') playedIt();
    else pausePlay('player');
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

  // A bar or two to be practised round and round, picked on the summary, on the practice screen or in the menu.
  function onLoopSpot(from, to) {
    if (!chart || !Number.isFinite(from) || !Number.isFinite(to)) return;
    const run = screen === 'summary' || movingByClock();
    const stay = heldByPlayer();
    dropNotice();
    setSetting('loop', true);
    const [first, last] = [clampStep(Math.min(from, to)), clampStep(Math.max(from, to))];
    spot = { bars: [chart.steps[first].bar, chart.steps[last].bar], from: first, to: last };
    if (onPractice()) {
      ensureAudio(false);
      screen = 'practice';
      setup(spot.from, { run, stay });
    } else {
      place = spot.from; // practice begins there once an input listens
      savePlace(true);
    }
    onMenu(false);
  }

  // The steps of a spot on this chart. One that was picked while another chart was on show is all there is in its bars.
  function spotHere({ from, to }, of) {
    if (of === chart || !of.steps[from] || !of.steps[to]) return [from, to];
    const bars = [of.steps[from].bar, of.steps[to].bar].sort((a, b) => a - b);
    const inBars = chart.steps.filter(({ bar }) => bar >= bars[0] && bar <= bars[1]);
    if (!inBars.length) showNotice(emptyBarsNotice(settings.hands, ...bars));
    return inBars.length ? [inBars[0].index, inBars[inBars.length - 1].index] : [];
  }

  // Once the songs have been looked at, what has become of files is no news.
  function leaveSongs() {
    if (!menuOpen || menuAt !== 'songs') return;
    importError = '';
    imported = '';
  }

  function shutSheet() {
    leaveSongs();
    stopReading();
    menuOpen = false;
  }

  function onMenu(open, at) {
    const next = Boolean(open);
    if (next) {
      if (at !== 'songs') leaveSongs(); // they give way to the menu
      menuAt = at === 'songs' || (at === 'takes' && chart) ? at : 'menu';
      if (menuAt !== 'menu') dropNotice(); // it would lie over the list
      touch();
      lookAgain();
      lookAtTakes();
    }
    if (next === menuOpen) return;
    if (next) menuOpen = true;
    else shutSheet();
    touch();
    if (menuOpen) pauseReplay();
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
      isUsed = true;
      if (action.type !== 'key') lockRefused = false; // whoever plays on the screen would ask for the lock at every key
      if (action.type !== 'key' || action.down) stopReading();
      const onShow = replay ? replay.of : chart; // the steps an action names are those of this chart
      if (replay && endsReplay(action)) closeReplay();
      else if (replay && steerReplay(action)) return;
      switch (action.type) {
        case 'start':
          if (!hasChart || !['mic', 'midi', 'keys'].includes(action.input)) break;
          // Pressed twice. Once the page has said that the browser is asking, a press brings its question up again.
          if (starting && starting.kind === action.input && askingAt !== Infinity) break;
          if (screen === 'trouble' && failedKind === 'mic' && action.input === 'mic') {
            store.setDevice(''); // another one than the one picked: the browser's choice, and then the list
            checkNext = true;
          }
          choose(action.input);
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
          if (screen === 'trouble') choose(failedKind);
          break;
        case 'permissions':
          if (screen === 'trouble' && trouble.fix === 'permissions') openPermissions();
          break;
        case 'copy-link':
          if (screen === 'trouble' && trouble.fix === 'copy') copyLink();
          break;
        case 'stay':
          if (screen !== 'trouble' || !trouble.ways.includes('stay')) break;
          store.setStays(true);
          dropNotice();
          toFirstPage();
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
          if (screen === 'soundcheck' && typeof action.id === 'string') {
            store.setDevice(action.id);
            checkNext = true;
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
          onMenu(action.open, action.at);
          break;
        case 'set':
          onSet(action.key, action.value);
          break;
        case 'install':
          track(offline.install());
          break;
        case 'update':
          offline.take(true);
          break;
        case 'both-hands':
          offer = '';
          touch();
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
          onLoopSpot(...spotHere(action, onShow));
          break;
        case 'replay':
          if (!action.open) leaveReplay();
          else if (action.id) openTake(action.id);
          else openReplay();
          break;
        case 'rename-take':
          renameTake(action.id, action.name);
          break;
        case 'forget-take':
        case 'forget-takes':
          forgetTakes(action);
          break;
        case 'import':
          openFiles(Array.from(action.files || []));
          break;
        case 'song':
          chooseSong(action.id);
          break;
        case 'rename-song':
          renameSong(action.id, action.title);
          break;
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
  if (win) {
    win.addEventListener('pagehide', onPageHide);
    win.addEventListener('storage', onStorage);
  }
  const ready = openFirst();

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
      cancelLater(earlyId);
      if (frameId !== null) caf(frameId);
      if (lapseId !== null) cancelLater(lapseId);
      library.destroy();
      recorder.destroy();
      offline.destroy();
      dropLock();
      if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibility);
      if (win) {
        win.removeEventListener('pagehide', onPageHide);
        win.removeEventListener('storage', onStorage);
      }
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

// mic.js: gets the microphone's raw sound to the note-detection engine and the engine's events back to the page,
// and tells the page truthfully what state the microphone is in.
//
//   getUserMedia (voice processing off) -> MediaStreamAudioSourceNode -> AudioWorkletNode (capture-worklet.js)
//     -> blocks of 1024 frames, each stamped with the AudioContext frame it starts at
//     -> engine-worker.js (a module Worker that runs engine.js) -> events -> here -> the page
//
// Every browser gets the best route it can do, and `state.path` names the one in use:
//   'worklet-worker'   blocks go straight from the audio thread to the Worker; a busy page delays nothing
//   'worklet-relay'    that direct line did not work: the page passes the blocks on (late while it is busy, never lost)
//   'worklet-main'     no usable Worker: the engine runs on the page's own thread
//   'script-worker', 'script-main'   no usable AudioWorklet: a ScriptProcessorNode, which loses sound while the page
//                      is busy; what is lost is counted in `state.lostBlocks` (all but the three milliseconds that
//                      a browser's node drops now and then without a sign). On 'script-main' it is the engine that keeps
//                      the page busy: when it is too slow, most of the sound is lost before it can fall behind, so the
//                      warning is 'blocks-lost' and not 'cannot-keep-up', and `state.cpu` reads too low. Even an engine
//                      that is fast enough can get stuck in such losses after one long stop, since the zeros that fill a
//                      hole cost the page's thread as much as the sound would have. That is left as it is: only a browser
//                      with neither AudioWorklet nor Worker gets here.
//
// While record() is on, the sound itself comes to the page too, written down in little room by tape.js beside the engine
// (in the Worker, where there is one), on the same clock as the events. The page asks for that and keeps it, or not.
//
// Nothing here plays sound, and the capture graph is never connected to the speakers (a ScriptProcessorNode only
// runs when connected, so that one goes through a gain of zero). Nothing depends on how loud the input is.
// The Worker and the worklet are plain files next to this one: no blob URLs, no inline code, so a page with the
// content security policy default-src 'self' can use it.
//
// To follow what happens on a phone, read the console: every change of status, every fallback, every recovery and
// every exception from the engine is logged with the prefix [mic].

import { createEngineHost } from './engine-worker.js';

// Voice processing (echo cancelling, noise suppression, automatic gain) is made for speech and eats held piano
// notes. Plain values only: `exact` would turn "slightly wrong" into "no microphone", and a sample rate or channel
// count here makes Chromium choose its processed path.
const RAW_AUDIO = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, voiceIsolation: false };

const WORKER_MS = 3000; // a Worker that has not said that it runs by then cannot be used: the page's thread takes over
const ENGINE_MS = 20000; // the engine gets this long to load and start, in the Worker or on the page's thread
const MODULE_MS = 5000; // the worklet's file gets this long once all else is ready; then the ScriptProcessorNode is used
const PERSON_MS = 500; // nobody reads the browser's question and answers it in less: refused sooner is refused unasked
const ASK_MS = 5000; // a second request for the microphone, the permission being given, gets this long to answer
const HANDSHAKE_MS = 1000; // the direct line from the worklet to the Worker gets this long to prove itself
const FLOW_MS = 5000; // the first sound gets this long once all is connected; then 'listening' is said of a silent microphone
const TICK_MS = 500; // the watchdog's period, and the step in which every wait counts its time
const QUIET_MS = 2000; // no audio blocks for this long while listening: get a new stream
const STUCK_MS = 6000; // audio flows but the engine has said nothing for this long: it is stuck
const RECOVER_TRIES = 3; // new streams to try before giving up
const RECOVER_MS = 2000; // each one gets this long to deliver sound
const RETRY_MS = 600; // pause between two tries
const OPEN_S = 1.5; // seconds. A browser that takes longer than this to hand out a stream is asking the player.
const RESUME_MS = 1500; // a microphone the system gave back gets this long before its silence is judged
const PATIENCE_S = 2; // seconds of zeros before the next new stream, besides twice the time that the last one took to bring sound
const REST_S = 30; // the same for a microphone that has come back to sound by itself: longer than a rest in the music
const PROOF_S = 1.5; // seconds of sound without a gap that a new stream has to send before its silence counts
const MUTED_S = 10; // seconds of zeros before the warning, for a microphone that sends them in every rest: it may be muted after all
const PROFILE_MS = 3000; // getProfile() gives up after this
const LOSS_NOTE_MS = 10000; // 'blocks-lost' and 'cannot-keep-up' go away this long after the last sign of them
const SLOW_S = 1; // seconds. An engine further behind the microphone than this cannot keep up.
const LOW_RATE = 32000; // Hz. Below this the sound is that of a hands-free headset.
const SCRIPT_SIZE = 4096; // frames per ScriptProcessorNode buffer
const SCRIPT_DELAY = 2; // buffers between the first frame of a ScriptProcessorNode's input and its playbackTime
const TAPE_DRIFT_S = 0.02; // seconds. On a 'script-' route a chunk of the tape may lie so far beside the clock of the events.

const IDLE = {
  status: 'idle',
  error: null,
  warnings: Object.freeze([]),
  path: '',
  sampleRate: 0,
  deviceId: '',
  deviceLabel: '',
  processing: null,
  level: -120,
  silent: false,
  lostBlocks: 0,
  latency: 0,
  cpu: 0,
};

// What to tell the player: [message, hint]. Plain sentences; the technical detail goes to the console and to
// `error.detail`. A hint says what to do and names no button, since what the button is called is the page's business.
// A key with a slash is a variant of the code before the slash.
const ERRORS = {
  'insecure-context': ['The microphone only works on a secure page.', 'Open this page with https:// at the start of its address.'],
  unsupported: [
    'This browser cannot use the microphone on this page.',
    'Open the page in Safari, Chrome or Firefox. If you got here from inside another app, open the link in your normal browser.',
  ],
  'permission-denied': [
    'The microphone was not allowed.',
    'Try again and choose Allow. If nothing asks you, allow the microphone for this site in the browser (the icon beside the ' +
      'address), and for the browser in the privacy settings of your device.',
  ],
  'permission-denied/unasked': [
    'The browser refused the microphone without asking you.',
    'Allow the microphone for this site (the icon beside the address), and for the browser in the privacy settings of your ' +
      'device. If this page is open inside another app, open it in Safari or Chrome instead.',
  ],
  'permission-denied/framed': [
    'The microphone was not allowed.',
    'Try again and choose Allow. If nothing asks you, open this page in its own tab: the page it is shown inside may not ' +
      'let it use the microphone.',
  ],
  'permission-denied/policy': [
    'This site does not let this page use the microphone.',
    'That is a setting of the site itself, so allowing the microphone in your browser cannot help. Please tell the people who ' +
      'run the site.',
  ],
  'blocked-by-embedder': [
    'This page is shown inside another page that does not let it use the microphone.',
    'Open this page in its own tab.',
  ],
  'no-microphone': ['No microphone was found.', 'Connect a microphone or switch it on, then try again.'],
  'microphone-busy': [
    'The microphone could not be started.',
    'Another app may be using it, for example a call or a recorder. Close that app, then try again.',
  ],
  'context-failed': ['Sound could not be started in this tab.', 'Try again. If that does not help, reload the page.'],
  'engine-failed': [
    'The part of this app that recognises notes could not be started.',
    'Reload the page. If it keeps happening, update your browser or try another one.',
  ],
  'engine-failed/stopped': [
    'The part of this app that recognises notes stopped working.',
    'Try again. If it keeps happening, reload the page.',
  ],
  'device-lost': [
    'The microphone stopped sending sound.',
    'Make sure that it is connected and switched on, then try again. If that does not help, reload the page.',
  ],
  'device-lost/ended': ['The microphone was disconnected.', 'Connect it, then try again.'],
  unknown: ['Something went wrong with the microphone.', 'Try again. If it keeps failing, reload the page.'],
};

const WARNINGS = {
  'processing-on':
    'Your browser is filtering the microphone for speech. Held notes may fade and be missed. ' +
    'Another browser or microphone may work better.',
  'low-sample-rate':
    'This microphone delivers low-quality sound, as a phone headset does. Chords may be missed. ' +
    'Use the microphone built into your device if you can.',
  'lossy-path': 'This browser needs an older way of listening. Notes can be missed while the page is busy.',
  'main-thread-engine': 'In this browser, listening shares its work with the screen. It may react late while the screen is busy.',
  'blocks-lost': 'Some sound from the microphone was lost on the way. If notes are being missed, close other tabs and apps.',
  'no-sound': 'The microphone is sending no sound. It may be muted by a switch on the device or the headset, or in your sound settings.',
  interrupted: 'Listening is paused while the microphone is muted (by a key or in your sound settings) or used by a call or another app.',
  'cannot-keep-up': 'This device cannot keep up with the microphone: notes are noticed late or missed. Close other tabs and apps.',
};

/**
 * The error object of `state.error` for a code.
 *
 * @param {string} code  one of the error codes listed at createMicInput(); anything else is reported as 'unknown'
 * @param {*} [cause]  the exception or the reason behind it; its text becomes `detail`
 * @param {string} [variant]  picks another wording for the same code ('ended' for device-lost, 'stopped' for
 *   engine-failed, 'unasked', 'framed' and 'policy' for permission-denied)
 * @returns {{ code: string, message: string, hint: string, detail: string }}  message says what happened and hint what
 *   to do about it, both in plain sentences for the player; detail is for the console and for bug reports
 */
export function describeError(code, cause = '', variant = '') {
  const known = Object.prototype.hasOwnProperty.call(ERRORS, code) && !code.includes('/') ? code : 'unknown';
  const [message, hint] = ERRORS[`${known}/${variant}`] || ERRORS[known];
  const detail = cause && cause.name && cause.message !== undefined ? `${cause.name}: ${cause.message}` : String(cause || '');
  return Object.freeze({ code: known, message, hint, detail });
}

/**
 * The error code for an exception from getUserMedia().
 *
 * @param {*} error  what getUserMedia rejected with
 * @param {boolean} [framed=false]  whether the page is in a frame that was not given the microphone. Then that is the
 *   trouble, whatever the exception says: Chromium looks for a microphone first, and would only complain that there is none.
 * @returns {string} 'permission-denied', 'blocked-by-embedder', 'no-microphone', 'microphone-busy', 'unsupported' or 'unknown'
 */
export function micErrorCode(error, framed = false) {
  if (framed) return 'blocked-by-embedder';
  const name = error && error.name;
  // A refusal by the user, by the system and by a policy all come under the same two names.
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'permission-denied';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'no-microphone';
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'microphone-busy';
  // Chromium inside an app that has nobody to ask.
  if (name === 'NotSupportedError') return 'unsupported';
  return 'unknown';
}

/**
 * What the browser says about voice processing on a microphone track.
 *
 * @param {object} [settings]  track.getSettings()
 * @returns {{ echoCancellation: boolean | null, noiseSuppression: boolean | null, autoGainControl: boolean | null }}
 *   true: on; false: off; null: the browser does not say (Safari says nothing about the last two)
 */
export function processingOf(settings) {
  const s = settings || {};
  // Chromium reports echoCancellation as false, true or 'remote-only': anything but false is on.
  const on = (key) => (key in s ? s[key] !== false : null);
  return { echoCancellation: on('echoCancellation'), noiseSuppression: on('noiseSuppression'), autoGainControl: on('autoGainControl') };
}

/**
 * An engine event with its times moved from the engine's clock to the AudioContext's.
 *
 * @param {object} event  as the engine made it; not changed
 * @param {number} frame0  the context frame at which the engine's clock read zero
 * @param {number} sampleRate
 * @returns {object} a copy whose `time` and `onsetTime`, where present, are in audioContext.currentTime units
 */
export function toContextTime(event, frame0, sampleRate) {
  const out = { ...event };
  if (typeof out.time === 'number') out.time += frame0 / sampleRate;
  if (typeof out.onsetTime === 'number') out.onsetTime += frame0 / sampleRate;
  return out;
}

/**
 * Decides which buffers of a ScriptProcessorNode to trust and which frame number each one gets.
 *
 * The node runs on the page's thread. After the page was busy, the buffers that queued up arrive in a burst and are
 * stale, repeated or half overwritten (measured in Chromium), and nothing in the event says so. So a buffer that
 * comes more than half a buffer late or early is dropped together with the next one, as is the very first, and the
 * frame numbers of the buffers that pass show the hole.
 *
 * The numbers start from `playbackTime`, which runs two buffers ahead of the first input frame, and then count on:
 * playbackTime itself jitters by a few hundred frames. A node can also lose a render quantum without any sign
 * (Chromium's does when an AudioWorklet runs in the same context, and now and then without one). That cannot be
 * placed, so it leaves no hole in the numbers and is not counted as lost; it shows as playbackTime running away
 * from them, and `slip()` follows that.
 *
 * @param {number} size  frames per buffer
 * @param {number} sampleRate
 * @returns {{ accept: (wallMs: number, playbackTime: number) => number, slip: () => number }}
 *   accept(): call for every audioprocess event with the time it arrived (milliseconds) and its playbackTime. Answers
 *   the frame number of the buffer's first sample, or -1 for a buffer that must be dropped.
 *   slip(): the frames to add to those numbers to get context frames: the average over the last eight buffers or so.
 */
export function createScriptPacer(size, sampleRate) {
  const bufferMs = (size / sampleRate) * 1000;
  let next = -1; // the number of the next buffer if nothing is dropped
  let lastWall = -Infinity;
  let broken = false; // buffers were dropped since the last one that passed
  let skip = 0; // buffers still to drop after a late one
  let slip = 0;
  let count = 0; // buffers that went into `slip`
  function accept(wallMs, playbackTime) {
    const since = wallMs - lastWall;
    lastWall = wallMs;
    if (since > 1.5 * bufferMs || since < 0.5 * bufferMs) {
      broken = true;
      skip = 1;
      return -1;
    }
    if (skip > 0) {
      skip--;
      return -1;
    }
    const clock = Math.max(0, Math.round(playbackTime * sampleRate) - SCRIPT_DELAY * size);
    if (next < 0 || broken) {
      next = next < 0 ? clock : Math.max(clock, next + size); // after a drop at least one whole buffer is missing
      slip = 0;
      count = 0;
    }
    // A plain average at first, so that the jitter of the one buffer the numbers started from is soon evened out.
    count = Math.min(count + 1, 8);
    slip += (clock - next - slip) / count;
    broken = false;
    const frame = next;
    next += size;
    return frame;
  }
  return { accept, slip: () => Math.round(slip) };
}

const worklets = new WeakMap(); // AudioContext -> the promise of its capture module: a context loads it once. null: that failed

/**
 * Creates the microphone input. Nothing is asked of the browser before start().
 *
 * @param {object} [config]
 * @param {(event: object) => void} [config.onEvent]  receives the engine's events (match, wrong, unclear, progress,
 *   hear) with `time` and `onsetTime` converted to audioContext.currentTime units, so the page can compare them with
 *   its own scheduling. The conversion uses the frame stamps of the audio blocks: an event's time is the moment that
 *   sound entered the AudioContext, exact to the sample on the worklet routes and to a few milliseconds on the
 *   'script-' routes. No event arrives after stop() or pause() has returned.
 * @param {(state: object) => void} [config.onState]  called on every change of `state`
 * @param {(chunk: import('./tape.js').TapeChunk) => void} [config.onTape]  receives the microphone's sound while record()
 *   is on, about a second at a time, written down as tape.js does and to be read with its soundOf(). `frame` counts the
 *   frames of the AudioContext, so the sound lies on the clock of the events: exactly on the worklet routes, to some
 *   milliseconds on the 'script-' routes. No chunk arrives after stop() has returned.
 * @param {AudioContext} [config.audioContext]  a context to use (the one the page's synth plays on). It is resumed
 *   whenever it is not running while listening, and never closed. Without it a context is made inside start() and
 *   closed by stop().
 * @param {object} [config.engineOptions]  passed to createEngine() besides sampleRate: { octaveTolerant, profile }.
 *   Must survive postMessage.
 * @param {{ engine?: string, worker?: string, worklet?: string }} [config.urls]  for tests: other files to load,
 *   named as seen from the page. The defaults are engine.js, engine-worker.js and capture-worklet.js next to this file.
 * @param {object} [config.env]  for tests: stand-ins for browser globals, looked up here before globalThis
 *   (navigator, AudioContext, AudioWorkletNode, Worker, MessageChannel, document, isSecureContext, top, self,
 *   location, performance, console, setTimeout, clearTimeout, setInterval, clearInterval)
 * @returns {{
 *   start: () => Promise<object>, stop: () => void, pause: () => void, resume: () => void,
 *   setTarget: (target: object | null) => void, setOptions: (options: object) => void, resetEngine: () => void,
 *   setDevice: (id: string) => void, record: (on: boolean) => void, getProfile: () => Promise<object | null>,
 *   state: object, audioContext: AudioContext | null }}
 *
 * - `start()` MUST be called from a tap or a click: it makes the AudioContext and asks for the microphone before it
 *   first waits for anything. It loads the engine, builds the graph and resolves with the state that this start
 *   reached: 'listening' or 'error', 'paused' if pause() came first, 'idle' if stop() did. 'listening' means that
 *   sound arrives; a microphone that sends nothing but exact zeros is given five seconds and then announced as
 *   'listening' with `silent` true. It never rejects, and it always ends: a file that does not arrive is given up
 *   after some seconds (the engine after twenty, with 'engine-failed'); only the browser's question to the player may
 *   take as long as the player likes. Called again while starting it returns the same promise; called while
 *   listening it changes nothing, except that it asks a context that is not running to resume (see 'interrupted').
 * - `stop()` releases the microphone (the browser's recording sign goes off) and the Worker, and closes the context
 *   if this module made it. The state goes back to 'idle'. start() works again afterwards. What the engine learned
 *   goes with it: call getProfile() first.
 * - `pause()` and `resume()` stop and restart feeding the engine without letting go of the microphone (status
 *   'paused', level -120). After a pause of half a second or more the engine starts afresh with the current target.
 * - `setTarget(target | null)` goes to the engine at once. The latest target is remembered and given again to every
 *   engine that starts and after every reset, so it may be set before start(). Plain data only, of which a copy is
 *   taken: for anything that postMessage could not send (a function in it, an element of the page) this throws a
 *   TypeError, on every route and also while idle, and the target from before stays.
 * - `setOptions(options)` is engine.setOptions(); the options are remembered like the target, and refused like it.
 * - `resetEngine()` is engine.reset(): it forgets what it heard, keeps what it learned about the piano, and gets the
 *   current target again.
 * - `setDevice(id)` names the microphone to ask for from the next stream on, by its deviceId. Every request demands that
 *   one and no other (Chromium takes no notice of a mere wish). When the browser finds no such device, it is asked again
 *   at once and chooses for itself: `state.deviceId` and `state.deviceLabel` say what it gave. A device that is there and
 *   cannot be started is an error like any other. '' leaves the choice to the browser, and so does anything that is not a
 *   string. The id is kept, also over stop(), for every start() and every recovery. The stream that is running stays as
 *   it is: to change over at once, call stop() and start().
 * - `record(on)` has the sound written down from now on, or no longer: then what is begun still arrives. It is remembered
 *   like the target, for every engine that starts, and it takes no notice of pause(). Off at first; while it is off nothing
 *   is written. stop() ends the tape: where the engine runs in a Worker, up to a second of the last sound is lost with it.
 *   Should anything go wrong with the tape, no more chunks come, and the listening goes on.
 * - `getProfile()` resolves with engine.getProfile(), or null when no engine is running or it does not answer.
 * - `audioContext` is the context in use, null while this module has none.
 * - `state` is a frozen object, replaced on every change:
 *     status       'idle' | 'starting' | 'listening' | 'paused' | 'recovering' | 'error'
 *     error        null, or { code, message, hint, detail }: message and hint are plain sentences for the player
 *     warnings     [{ code, message }]: things that still work but may hurt detection
 *     path         '' or the route in use, see the top of this file
 *     sampleRate   of the audio the engine receives
 *     deviceId     of the microphone in use, by which setDevice() knows it ('' when the browser does not say)
 *     deviceLabel  of the microphone in use ('' when the browser hides it)
 *     processing   null, or { echoCancellation, noiseSuppression, autoGainControl }: what the browser says is still
 *                  on after it was asked to switch it off (true, false, or null where it does not say)
 *     level        dBFS of the input, from the engine's hear events, about 15 times a second
 *     silent       true after more than a second of exact digital zeros: no signal at all, not a quiet room (unless
 *                  the microphone itself turns a quiet room into zeros)
 *     lostBlocks   audio blocks known to be lost since start
 *     latency      seconds: the engine's own decision delay (engine.latency)
 *     cpu          the share of real time the engine needed lately (0.05: a twentieth of one processor; above 1 it
 *                  falls behind)
 *   Error codes: 'insecure-context', 'unsupported' (no getUserMedia or one that answers so, no AudioContext, no way to read
 *   audio),
 *   'permission-denied' (by the player, the system or the site's own policy), 'blocked-by-embedder' (the page is in
 *   a frame that was not given the microphone, or in one whose sandbox leaves it no origin to give it to),
 *   'no-microphone', 'microphone-busy', 'context-failed', 'engine-failed' (engine.js could not be loaded, threw when
 *   created, kept throwing, or stopped answering), 'device-lost' (the microphone went away or nothing arrives from it
 *   any more, and three new streams did not bring it back), 'unknown'. After an error everything is released; start()
 *   again.
 *   Warning codes: 'processing-on' (the browser could not be told to switch voice processing off), 'low-sample-rate'
 *   (below 32 kHz, typical of a Bluetooth headset), 'lossy-path' (a 'script-' route), 'main-thread-engine' (a '-main'
 *   route), 'blocks-lost' (for ten seconds after a loss), 'no-sound' (while `silent` is true and a new stream is no
 *   cure; with a microphone that is known to send zeros whenever the room is quiet, only after ten seconds of them),
 *   'interrupted' (while the system holds the microphone back: somebody else uses it, or the player muted it by its key
 *   or in the sound settings, which looks the same from here), 'cannot-keep-up' (the engine needs about as long for the
 *   sound as the sound lasts, or longer, and is more than a second behind; at two seconds, what it has not taken yet is
 *   dropped and counted in lostBlocks, so it does not put itself much further behind than that. What a busy page holds
 *   up on the routes that go through the page comes on top: it is late, not lost, and has no part in this warning, as
 *   long as the engine makes up for it within a few seconds).
 * - Recovery: when the track ends, when no audio arrives for two seconds, or when a microphone that was heard sends
 *   exact zeros for longer than the next point allows, the status is 'recovering' while a new stream is put on the same
 *   context and engine. The engine keeps its target. A new stream that is alive but silent stays ('listening',
 *   `silent`, the warning 'no-sound'): it may be muted by a switch. A refusal by the browser ends the recovery at once
 *   with 'permission-denied'. A hidden page waits until it is visible again, since a browser only gives a stream to a
 *   visible page.
 * - How long exact zeros are put up with: a stream that has died sends them until it is replaced, but some microphones
 *   send them whenever the room is quiet, and a new stream at every rest would cost the note that ends the rest. So the
 *   first time it is one second. From then on it is two seconds and twice the time that the new stream took to bring
 *   sound, about three seconds in all, so that the microphone can show which kind it is: once sound has come back by
 *   itself after more than a second of zeros, which a dead stream never does, it is thirty seconds. Time in which no
 *   stream could come, since the page was hidden or the browser asked the player, is not counted. The silence of a new
 *   stream counts when it has been heard for about a second and a half before. All this begins again after a recovery
 *   for one of the other two reasons, and when the system has given the microphone back.
 * - While the system holds the microphone back (it muted the track, for a call, for Siri or because the player pressed
 *   the mute key, or it stopped the context), the status stays what it is and the warning 'interrupted' is up. Nothing
 *   is judged and nothing is asked for until that ends; then the engine starts afresh and the hole is counted in
 *   lostBlocks (not while paused). The context is asked to resume twice a second. Where a browser wants a tap for that,
 *   the page can offer one that calls start().
 */
export function createMicInput(config = {}) {
  const { onEvent = () => {}, onState = () => {}, onTape = () => {} } = config;
  const { audioContext = null, engineOptions = {}, urls = {}, env = null } = config;
  const g = (name) => (env && name in env ? env[name] : globalThis[name]);
  const now = () => g('performance').now();
  const log = (...words) => g('console').info('[mic]', ...words);
  // A file named in `urls` is looked for from the page's address, as a link in the page would be.
  const page = (g('location') || {}).href || import.meta.url;
  const urlOf = (name, file) => (urls[name] ? new URL(urls[name], page) : new URL(file, import.meta.url)).href;
  const url = {
    engine: urlOf('engine', './engine.js'),
    worker: urlOf('worker', './engine-worker.js'),
    worklet: urlOf('worklet', './capture-worklet.js'),
  };

  let state = Object.freeze({ ...IDLE });
  let session = null; // everything one start() built; null while idle and after an error
  let starting = null; // the promise of the start() in progress
  let target = null; // the latest target: every engine that starts gets it
  let options = null; // the same for setOptions()
  let device = ''; // the deviceId to ask for; '': whichever microphone the browser gives
  let recording = false; // whether the sound is wanted: every engine's host that starts is told
  let requests = 0; // numbers the getProfile() requests

  // Returns the state it made: by the time onState has returned, the page may have changed it again.
  function set(patch) {
    if (Object.keys(patch).every((key) => Object.is(state[key], patch[key]))) return state;
    const before = state.status;
    const made = (state = Object.freeze({ ...state, ...patch }));
    if (made.status !== before) log('status', made.status, made.path, made.error ? `${made.error.code} (${made.error.detail})` : '');
    try {
      onState(made);
    } catch (error) {
      g('console').error('[mic] onState threw', error);
    }
    return made;
  }

  // The page may call stop() from inside onState or onEvent. What a session that is over still has to say is dropped.
  const put = (s, patch) => {
    if (s === session) set(patch);
  };

  function warn(s, code, on = true) {
    const has = state.warnings.some((w) => w.code === code);
    if (on && !has) put(s, { warnings: Object.freeze([...state.warnings, Object.freeze({ code, message: WARNINGS[code] })]) });
    else if (!on && has) put(s, { warnings: Object.freeze(state.warnings.filter((w) => w.code !== code)) });
  }

  // Resolves with what `arm` hands to its first callback, or with `late` once `ms` have gone by without that or the
  // session is over: stop() ends every wait, so that no timer outlives its session.
  // The time is counted in steps of half a second, and a step counts as half a second however late its timer
  // comes: a page that was frozen or busy finds its answers waiting in the queue, and must get to look at them
  // before it gives a verdict. The second callback of `arm` starts the count again, with another limit.
  const within = (s, ms, late, arm) =>
    new Promise((resolve) => {
      if (s !== session) {
        resolve(late);
        return;
      }
      let left = ms;
      let timer = 0;
      const end = (value) => {
        g('clearTimeout')(timer);
        s.waits.delete(giveUp);
        resolve(value);
      };
      const giveUp = () => end(late);
      const step = () => {
        const slice = Math.min(left, TICK_MS);
        timer = g('setTimeout')(() => {
          left -= slice;
          if (left > 0) step();
          else giveUp();
        }, slice);
      };
      step();
      s.waits.add(giveUp);
      arm(end, (more) => {
        left = more;
      });
    });
  // What a promise settles with, for promises that may never settle (a file that does not arrive, a browser that
  // does not answer): after `ms`, and when the session ends first, this rejects with `late`.
  const settled = (s, ms, late, promise) =>
    within(s, ms, null, (done) => {
      promise.then(
        (value) => done(() => value),
        (error) => done(() => Promise.reject(error)),
      );
    }).then((outcome) => (outcome ? outcome() : Promise.reject(new Error(late))));
  const problem = (code, cause, variant) => Object.assign(new Error(code), { code, cause, variant });
  const statusOf = (s) => (!s.running ? 'starting' : s.recovering ? 'recovering' : s.paused ? 'paused' : 'listening');
  const hidden = () => {
    const doc = g('document');
    return Boolean(doc) && doc.visibilityState === 'hidden';
  };
  const stopStream = (stream) => stream.getTracks().forEach((track) => track.stop());
  const settingsOf = (track) => (track && track.getSettings ? track.getSettings() : {});
  // Whether the browser says that voice processing is still on, although it was asked to switch it off.
  const processed = (settings) => Object.keys(RAW_AUDIO).some((key) => key in settings && settings[key] !== false);
  // Listens for as long as the session lasts.
  const listen = (s, to, name, handler) => {
    if (!to || !to.addEventListener) return;
    to.addEventListener(name, handler);
    s.undo.push(() => to.removeEventListener(name, handler));
  };

  // A context that is not running delivers nothing. Never awaited: without a tap resume() can stay pending for ever.
  function wake(ctx) {
    if (ctx.state === 'running' || ctx.state === 'closed') return;
    try {
      const resumed = ctx.resume();
      if (resumed && resumed.catch) resumed.catch(() => {});
    } catch (error) {
      log('the audio context would not resume:', String(error));
    }
  }

  // Names a refusal by getUserMedia: [code, variant]. The player, the system, the site's own policy and a page
  // around this one all refuse with the same exception. Only Chromium says whether a policy did (featurePolicy);
  // where the browser does not say, nobody is blamed, and the hint names the page around this one as a possibility.
  // `waited`: ms that the answer took.
  function refusal(error, waited = Infinity) {
    let framed = false; // shown inside another page ...
    let foreign = false; // ... of another site: its allow attribute decides, and cannot be read from inside
    let allowed = null; // what the policy says about the microphone here; null: the browser does not tell
    try {
      const top = g('top');
      framed = Boolean(top) && top !== g('self');
      const policy = (g('document') || {}).featurePolicy;
      if (policy && policy.allowsFeature) allowed = Boolean(policy.allowsFeature('microphone'));
      foreign = framed && !top.location.href; // reading it throws in a frame of another site
    } catch (error2) {
      foreign = framed;
    }
    // A sandbox without allow-same-origin leaves the page no origin that a permission could be given to. Chromium refuses
    // it the microphone and asks nobody, even where the frame's allow attribute grants it.
    const opaque = Boolean(error) && error.name === 'SecurityError' && (g('self') || {}).origin === 'null';
    const code = micErrorCode(error, opaque || (framed && allowed === false));
    if (code !== 'permission-denied') return [code, ''];
    if (allowed === false) return [code, 'policy'];
    if (allowed === null && foreign) return [code, 'framed'];
    return [code, waited < PERSON_MS ? 'unasked' : ''];
  }

  const send = (s, message, transfer) => {
    if (s.worker) s.worker.postMessage(message, transfer || []);
    else if (s.host) s.host.handle(message);
  };

  // What the page gives us for the engine, copied as postMessage copies it. What cannot be copied is refused here, on
  // every route alike and also while nothing runs: remembered, it would make every later start fail. Browsers from
  // before 2022 do not have structuredClone(); there postMessage has the last word, as it had before.
  function copyOf(value, name) {
    const clone = g('structuredClone');
    try {
      return clone ? clone(value) : value;
    } catch (error) {
      throw new TypeError(`${name}: only plain data can be sent to the engine (${(error && error.message) || error})`);
    }
  }

  // ---------------------------------------------------------------- the engine's side

  // Hands a chunk of the tape on. On a 'script-' route its frame is put right as the times of the events are. That figure
  // is an average and wavers by some frames from chunk to chunk. Chunks that follow each other must not come apart by that,
  // or a hole would be heard every second: they all get the figure of the first, until it has become too wrong.
  function passTape(s, { frame, step, count, peak, data }) {
    const slip = s.pacer ? s.pacer.slip() : 0;
    if (frame !== s.tapeEnd || Math.abs(slip - s.tapeSlip) > TAPE_DRIFT_S * s.ctx.sampleRate) s.tapeSlip = slip;
    s.tapeEnd = frame + count * step;
    try {
      onTape({ frame: frame + s.tapeSlip, step, count, peak, data });
    } catch (error) {
      g('console').error('[mic] onTape threw', error);
    }
  }

  function onEngine(s, m) {
    if (s !== session) return;
    if (m.type === 'events') {
      // What was on its way when the page called stop() or pause() is dropped: no event comes after those.
      const over = () => s !== session || s.paused;
      for (const raw of m.events) {
        if (over()) return;
        const event = toContextTime(raw, m.frame0 + (s.pacer ? s.pacer.slip() : 0), s.ctx.sampleRate);
        if (event.type === 'hear') put(s, { level: Number.isFinite(event.level) ? Math.round(event.level * 10) / 10 : -120 });
        if (over()) return;
        try {
          onEvent(event);
        } catch (error) {
          g('console').error('[mic] onEvent threw', error);
        }
      }
    } else if (m.type === 'stats') {
      s.statsAt = now();
      if (m.lostBlocks > state.lostBlocks) {
        s.lossAt = now();
        log('audio blocks lost so far:', m.lostBlocks);
        warn(s, 'blocks-lost');
      }
      if (m.lag > SLOW_S) {
        if (now() - s.slowAt > LOSS_NOTE_MS) log('the engine cannot keep up: it is', m.lag.toFixed(1), 's behind the microphone');
        s.slowAt = now();
        warn(s, 'cannot-keep-up');
      }
      const wasSilent = state.silent;
      put(s, { lostBlocks: m.lostBlocks, silent: m.silent, latency: m.latency, cpu: Math.round(m.cpu * 100) / 100 });
      const rate = s.ctx.sampleRate;
      if (m.zeroFrames > 0) s.zerosAt = m.frame;
      else if (!s.sound && m.frame - s.zerosAt > PROOF_S * rate) {
        s.sound = true;
        // The new stream may only have waited for the end of a rest, as the old one would have. The next rest like it is
        // over before patience is, and shows that this microphone needs no new stream. (If the rest was over before the
        // page was seen again, the new stream took no time at all.)
        const took = Math.max(0, s.zerosAt - s.renewedAt) / rate;
        if (s.renewedAt) s.patience = Math.min(REST_S, Math.max(s.patience, PATIENCE_S + 2 * took));
        s.renewedAt = 0;
      }
      for (const check of [...s.waiting]) check(m);
      // Silence is judged while nothing else explains it: not while the system holds the microphone back, and not in
      // the first moment after. A new stream is the cure for one that worked and went dead. One that was never heard is
      // silent in its own right, muted by a switch or slow to wake up: it stays, with a warning. And one that comes back
      // to sound by itself is not dead: it sends exact zeros whenever the room is quiet, and is left alone for as long
      // as a rest may last. A new stream at every rest would cost the player the note that ends it.
      const judged = s.running && !s.held && now() - s.freeAt > RESUME_MS;
      if (judged && s.sound && !s.recovering) {
        if (wasSilent && !m.silent) s.patience = REST_S;
        else if (m.silent && m.zeroFrames > s.patience * rate) {
          s.renewedAt = m.frame; // and not the page's time, which is ahead of what an engine that is behind has to say
          recover(s, 'silent');
        }
      }
      // Nor is the player told in every rest of such a microphone that it may be muted.
      const resting = s.patience === REST_S && m.zeroFrames < MUTED_S * rate;
      warn(s, 'no-sound', judged && m.silent && !s.recovering && !resting);
    } else if (m.type === 'tape') {
      passTape(s, m);
    } else if (m.type === 'loading') {
      if (s.alive) s.alive();
    } else if (m.type === 'ready') {
      put(s, { latency: m.latency });
      if (s.up) s.up('');
    } else if (m.type === 'direct') {
      if (s.direct) s.direct(true);
    } else if (m.type === 'profile') {
      const done = s.profiles.get(m.requestId);
      s.profiles.delete(m.requestId);
      if (done) done(m.profile);
    } else if (m.type === 'error') {
      g('console').warn('[mic] engine trouble:', m.code, m.message, m.fatal ? '(giving up)' : '(the engine was reset)');
      if (s.up) s.up(m.message || m.code || 'error');
      else if (m.fatal) fail(s, 'engine-failed', m.message, 'stopped');
    }
  }

  // Starts the engine: in a Worker where that works, on the page's own thread otherwise. Throws 'engine-failed'.
  async function loadEngine(s) {
    const sampleRate = s.ctx.sampleRate;
    const init = { type: 'init', sampleRate, engineUrl: url.engine, engineOptions };
    const W = g('Worker');
    const MC = g('MessageChannel');
    const noAnswer = 'the Worker did not answer';
    let why = 'this browser has no Worker';
    if (W) {
      // A Worker says 'loading' as soon as it runs. One that says nothing cannot be used: its file is blocked,
      // missing or does not arrive. One that runs gets the time it takes to load the engine: the page's thread
      // could only load the same file once more, and would stand still meanwhile if it is the engine that is slow.
      let runs = false;
      why = await within(s, WORKER_MS, noAnswer, (done, more) => {
        s.up = done;
        s.alive = () => {
          runs = true;
          more(ENGINE_MS);
        };
        try {
          const channel = MC ? new MC() : null; // one end for the Worker now, the other for the worklet later
          const worker = (s.worker = new W(url.worker, { type: 'module' }));
          worker.onmessage = (e) => onEngine(s, e.data || {});
          // A file that is blocked, missing or not understood shows up here and nowhere else.
          worker.onerror = (e) => {
            if (e && e.preventDefault) e.preventDefault();
            onEngine(s, { type: 'error', code: 'worker', message: (e && e.message) || 'the Worker could not run', fatal: true });
          };
          worker.postMessage(channel ? { ...init, port: channel.port2 } : init, channel ? [channel.port2] : []);
          s.port = channel ? channel.port1 : null;
        } catch (error) {
          done(String(error));
        }
      });
      s.up = s.alive = null;
      if (s !== session) return;
      if (runs && why === noAnswer) throw problem('engine-failed', `the engine did not load within ${ENGINE_MS / 1000} s`);
      if (why) {
        if (s.worker) s.worker.terminate();
        s.worker = null;
        s.port = null;
      }
    }
    if (why) {
      log('the engine runs on the page\'s own thread:', why);
      try {
        const { createEngine } = await settled(s, ENGINE_MS, `the engine did not load within ${ENGINE_MS / 1000} s`, import(url.engine));
        if (s !== session) return;
        s.host = createEngineHost({ createEngine, sampleRate, engineOptions, post: (m) => onEngine(s, m) });
      } catch (error) {
        throw problem('engine-failed', error);
      }
      put(s, { latency: s.host.latency });
      warn(s, 'main-thread-engine');
    }
    s.ready = true;
    if (target) send(s, { type: 'target', target });
    if (options) send(s, { type: 'options', options });
    if (s.paused) send(s, { type: 'pause' });
    if (recording) send(s, { type: 'tape', on: true });
  }

  // ---------------------------------------------------------------- the microphone's side

  // Asks for the microphone. This calls getUserMedia before it waits for anything, so a caller inside a tap asks inside the tap.
  async function openMic(s) {
    const ask = (audio) => g('navigator').mediaDevices.getUserMedia({ audio });
    // A microphone that was picked is demanded: Chromium takes no notice of a wish and gives its default device, which may
    // be the one that does not work. Only a browser that finds no such device is left the choice.
    let audio = device ? { ...RAW_AUDIO, deviceId: { exact: device } } : { ...RAW_AUDIO };
    let first;
    try {
      first = await ask(audio);
    } catch (error) {
      if (s !== session || !audio.deviceId || micErrorCode(error) !== 'no-microphone') throw error;
      log('the microphone that was picked is not there, asking for any:', String(error));
      audio = { ...RAW_AUDIO };
      first = await ask(audio);
    }
    if (s !== session || !processed(settingsOf(first.getAudioTracks()[0]))) return first;
    // applyConstraints() cannot switch processing off on a live track, so the microphone is asked for once more.
    // The first stream is kept until the second is there: a microphone that works is not given away for one that
    // may not come (the device not free again yet, or a browser that asks the player again once the stream is
    // gone, and nobody answers).
    const second = ask(audio);
    try {
      const stream = await settled(s, ASK_MS, 'the browser did not answer', second);
      stopStream(first);
      return stream;
    } catch (error) {
      second.then(stopStream, () => {}); // should it still come, nobody is waiting for it
      if (s === session) log('asking again for a microphone without voice processing failed:', String(error));
      return first;
    }
  }

  // Puts a stream on the context. Also used to recover: context, capture node and frame numbers stay as they are.
  function attach(s, stream) {
    const track = stream.getAudioTracks()[0];
    s.stream = stream;
    s.track = track;
    track.addEventListener('ended', () => {
      if (s.track === track) recover(s, 'ended'); // not fired by our own stop()
    });
    // The system takes the microphone away for a call or for Siri by muting the track, and unmutes it afterwards.
    // A microphone that the player muted, by its key or in the sound settings, can look the same.
    track.addEventListener('mute', () => watch(s));
    track.addEventListener('unmute', () => watch(s));
    s.source = s.ctx.createMediaStreamSource(stream); // kept: a source nobody holds has been collected by browsers
    if (s.node) s.source.connect(s.node);
    const settings = settingsOf(track);
    put(s, {
      sampleRate: s.ctx.sampleRate,
      deviceId: settings.deviceId || '',
      deviceLabel: track.label || '',
      processing: Object.freeze(processingOf(settings)),
    });
    warn(s, 'processing-on', processed(settings));
    warn(s, 'low-sample-rate', Math.min(s.ctx.sampleRate, settings.sampleRate || Infinity) < LOW_RATE);
    log('microphone:', track.label || '(no name)', JSON.stringify(settings));
  }

  function release(s) {
    if (s.source) s.source.disconnect();
    if (s.stream) stopStream(s.stream); // this is what turns the browser's recording sign off
    s.source = null;
    s.stream = null;
    s.track = null;
  }

  // Every message of the capture node is a sign of life: the context renders, whatever becomes of the sound.
  function onCapture(s, m) {
    if (s !== session) return;
    s.captureAt = now();
    s.signs++;
    if (m.type === 'audio') send(s, m, [m.samples.buffer]);
  }

  // Loads the worklet's file into a context. Chromium remembers for as long as the context lives what became of an
  // address: a file that failed fails again at once, without a request, and one that hangs keeps the next request for
  // it waiting. So only the first request has the plain address, which hosts and caches know best; every later one has
  // an address that was never used before. One that fails is followed by a second at once: most often it is the network
  // that failed, for a moment, and the older route would be the player's for the whole session.
  function addWorklet(ctx) {
    if (!ctx.audioWorklet || !g('AudioWorkletNode')) return Promise.reject(new Error('this browser has no AudioWorklet'));
    if (worklets.get(ctx)) return worklets.get(ctx);
    const again = () => {
      const address = new URL(url.worklet);
      address.searchParams.set('retry', Math.random());
      return ctx.audioWorklet.addModule(address.href);
    };
    const module = worklets.has(ctx) ? again() : ctx.audioWorklet.addModule(url.worklet).catch((error) => {
      if (worklets.get(ctx) !== module) throw error; // it took too long: nobody waits for it any more
      log('the worklet\'s file did not load, asking once more:', String(error));
      return again();
    });
    worklets.set(ctx, module);
    module.then(
      () => worklets.set(ctx, module), // too late for its own start perhaps, but there for the next one
      () => {
        if (worklets.get(ctx) === module) worklets.set(ctx, null);
      },
    );
    return module;
  }

  // Builds the node that turns the microphone into stamped blocks: the worklet, or the ScriptProcessorNode.
  async function buildCapture(s, module) {
    const AWN = g('AudioWorkletNode');
    try {
      await settled(s, MODULE_MS, `the worklet's file did not arrive within ${MODULE_MS / 1000} s`, module);
      const node = (s.node = new AWN(s.ctx, 'capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] }));
      node.port.onmessage = (e) => onCapture(s, e.data || {});
      // A processor that throws is retired by the browser and delivers nothing more. That is not a microphone
      // that went away: the ScriptProcessorNode takes over, with the stream that is there.
      node.onprocessorerror = () => {
        if (s !== session || s.node !== node) return;
        try {
          if (s.source) s.source.disconnect();
          toScript(s, 'the capture processor stopped with an error');
          if (s.source) s.source.connect(s.node);
        } catch (error) {
          fail(s, error.code || 'unknown', error.cause || error);
        }
      };
      let direct = false;
      if (s.worker && s.port) {
        // The worklet says hello to the Worker through the port; the Worker tells us it arrived. Handing a port to
        // a worklet has been broken in a browser before, so no proof within a second means: relay.
        direct = await within(s, HANDSHAKE_MS, false, (done) => {
          s.direct = done;
          try {
            node.port.postMessage({ type: 'port', port: s.port }, [s.port]);
          } catch (error) {
            log('the direct line to the Worker cannot be used:', String(error));
            done(false);
          }
        });
        s.direct = null;
      }
      if (s !== session || s.node !== node) return; // stopped, or the processor died meanwhile
      node.port.postMessage({ type: 'start', direct });
      put(s, { path: s.worker ? (direct ? 'worklet-worker' : 'worklet-relay') : 'worklet-main' });
    } catch (error) {
      if (s !== session) return;
      worklets.set(s.ctx, null); // whatever went wrong: the next start asks for the file again
      toScript(s, String(error));
    }
    if (s === session) s.source.connect(s.node); // deliberately not connected to the speakers
  }

  // Takes a capture node out of use.
  function drop(node) {
    try {
      if (node.port) {
        node.port.postMessage({ type: 'stop' }); // or the processor lives as long as a context we do not close
        node.port.onmessage = null;
        node.onprocessorerror = null; // Chromium keeps the nodes of a closed context, and with them what they refer to
      } else node.onaudioprocess = null;
      node.disconnect();
    } catch (error) {
      log('while letting go:', String(error));
    }
  }

  // The ScriptProcessorNode takes over: at start when there is no worklet, later when the worklet's processor died.
  function toScript(s, why) {
    log('no AudioWorklet, using a ScriptProcessorNode:', why);
    if (s.node) drop(s.node);
    try {
      buildScript(s);
    } catch (error) {
      throw problem('unsupported', error);
    }
    put(s, { path: s.worker ? 'script-worker' : 'script-main' });
    warn(s, 'lossy-path');
  }

  function buildScript(s) {
    const ctx = s.ctx;
    const node = ctx.createScriptProcessor(SCRIPT_SIZE, 2, 1);
    const pacer = (s.pacer = createScriptPacer(SCRIPT_SIZE, ctx.sampleRate));
    let pick = 0;
    node.onaudioprocess = (ev) => {
      if (s !== session) return;
      const frame = pacer.accept(now(), ev.playbackTime);
      if (frame < 0) {
        onCapture(s, { type: 'alive' }); // the microphone is alive, whatever becomes of this buffer
        s.statsAt = now(); // nothing in it for the engine, so the engine owes no answer for it
        return;
      }
      let x = ev.inputBuffer.getChannelData(pick);
      if (ev.inputBuffer.numberOfChannels > 1) {
        // One channel, never a mix; the other one only when this one is dead (see capture-worklet.js).
        const y = ev.inputBuffer.getChannelData(1 - pick);
        let ex = 0;
        let ey = 0;
        for (let i = 0; i < x.length; i += 4) {
          ex += x[i] * x[i];
          ey += y[i] * y[i];
        }
        if (ex < ey * 1e-4) {
          pick = 1 - pick;
          x = y;
        }
      }
      // A copy of the samples: the browser reuses its buffer.
      onCapture(s, { type: 'audio', frame, samples: new Float32Array(x), sent: Date.now() });
    };
    s.mute = ctx.createGain(); // the node only runs when it leads to the speakers, so it does, through silence
    s.mute.gain.value = 0;
    node.connect(s.mute);
    s.mute.connect(ctx.destination);
    s.node = node;
  }

  // ---------------------------------------------------------------- start, watch, recover, stop

  // Resolves true when a stats message passes `test`, false after `ms`.
  const heard = (s, ms, test) =>
    within(s, ms, false, (done) => {
      const check = (m) => {
        if (!test(m)) return;
        s.waiting.delete(check);
        done(true);
      };
      s.waiting.add(check);
    });

  async function begin(s) {
    // Everything down to the first await runs inside the tap that called start().
    if (g('isSecureContext') === false) throw problem('insecure-context');
    const AC = g('AudioContext') || g('webkitAudioContext');
    const media = (g('navigator') || {}).mediaDevices;
    if (!media || !media.getUserMedia) throw problem('unsupported', 'no navigator.mediaDevices.getUserMedia');
    if (!audioContext && !AC) throw problem('unsupported', 'no AudioContext');
    try {
      s.ctx = audioContext || new AC(); // default sample rate: a rate of our choosing breaks capture in some browsers
    } catch (error) {
      throw problem('context-failed', error);
    }
    // A closed context takes a stream without complaint (Chromium) and then never delivers anything.
    if (s.ctx.state === 'closed') throw problem('context-failed', 'the audio context that was passed in is closed');
    s.owned = !audioContext;
    wake(s.ctx);
    const askedAt = now();
    const mic = openMic(s);
    const engine = loadEngine(s); // meanwhile the Worker fetches the engine
    engine.catch(() => {}); // looked at below; not an unhandled rejection if the microphone fails first
    const module = addWorklet(s.ctx);
    module.catch(() => {});
    listen(s, s.ctx, 'statechange', () => watch(s));
    // Chromium, after it had frozen the page: the context stood still meanwhile, and no frame number shows it.
    listen(s, g('document'), 'resume', () => resync(s));

    let stream;
    try {
      stream = await mic;
    } catch (error) {
      const [code, variant] = refusal(error, now() - askedAt);
      throw problem(code, error, variant);
    }
    if (s !== session) {
      stopStream(stream); // stop() came while the browser was asking
      return;
    }
    try {
      attach(s, stream);
    } catch (error) {
      throw problem('context-failed', error);
    }
    await engine;
    if (s !== session) return;
    await buildCapture(s, module);
    if (s !== session) return;
    // 'listening' says that sound arrives. A microphone that sends nothing but exact zeros gets these seconds to
    // wake up (a headset that changes its mode takes two or three) and is then announced as what it is: silent.
    // A page too busy to pass anything on to the engine still knows that its capture node runs. (The engine's
    // word and the node's come from different threads: either may be the first, and each alone is proof.)
    const sound = await heard(s, FLOW_MS, (m) => m.zeroFrames === 0);
    if (s !== session) return;
    if (!sound && !s.signs) throw problem('context-failed', `no audio arrived; the context is ${s.ctx.state}`);
    s.sound = sound;
    s.running = true;
    s.captureAt = s.statsAt = s.tickAt = now();
    s.timer = g('setInterval')(() => tick(s), TICK_MS);
    put(s, { status: statusOf(s) });
  }

  // Looks whether the system holds the microphone back: it muted the track (a call, Siri, another app, or the player's
  // own mute key) or stopped the context. No new stream can change that, and it ends without one, so like a hidden
  // page it is no reason for a verdict.
  function watch(s) {
    if (s !== session || !s.running) return;
    const muted = Boolean(s.track && s.track.muted && s.track.readyState !== 'ended');
    const held = muted || s.ctx.state === 'suspended' || s.ctx.state === 'interrupted';
    if (held) wake(s.ctx);
    if (held === s.held) return;
    s.held = held;
    if (held) log('the system holds the microphone back: the track is', muted ? 'muted' : 'live', 'and the context', s.ctx.state);
    else log('the system gave the microphone back');
    if (held) put(s, { level: -120 });
    warn(s, 'interrupted', held);
    if (!held) resync(s);
  }

  // Sound went missing where no frame number shows it, because the context stood still: the engine starts afresh
  // and the hole is counted, unless the engine was paused. The microphone gets a moment before the watchdog and the
  // silence rule judge it again; if it is silent then, it gets a new stream as soon as the first time.
  function resync(s) {
    if (s !== session || !s.running) return;
    send(s, { type: 'reset', lost: true });
    s.captureAt = s.statsAt = s.freeAt = now();
    s.patience = s.renewedAt = 0;
  }

  // The watchdog. Driven by a timer, which a busy, frozen or hidden page delays: such a page knows nothing about
  // the last seconds, so it gives no verdict on them and looks again half a second later.
  function tick(s) {
    const t = now();
    watch(s);
    const waiting = hidden() || s.held; // nothing can be expected of the microphone
    const stale = waiting || t - s.tickAt > 3 * TICK_MS;
    s.tickAt = t;
    if (stale) s.captureAt = s.statsAt = t;
    if (s.seen && !waiting) {
      s.seen(); // a recovery was waiting for the page to be visible and the microphone to be free
      s.seen = null;
    }
    if (t - s.lossAt > LOSS_NOTE_MS) warn(s, 'blocks-lost', false);
    if (t - s.slowAt > LOSS_NOTE_MS) warn(s, 'cannot-keep-up', false);
    if (s.recovering || s.held) return;
    if (s.track && s.track.readyState === 'ended') recover(s, 'ended');
    else if (t - s.captureAt > QUIET_MS) recover(s, 'stalled');
    else if (t - s.statsAt > STUCK_MS) fail(s, 'engine-failed', 'audio flows but the engine does not answer', 'stopped');
  }

  // Puts a new stream on the same context and engine. why: 'ended' | 'silent' | 'stalled'.
  async function recover(s, why) {
    if (s !== session || !s.running || s.recovering) return;
    s.recovering = true;
    log('recovering, because the microphone', why === 'ended' ? 'went away' : why === 'silent' ? 'sends exact zeros' : 'sends nothing');
    put(s, { status: statusOf(s) });
    let cause = why;
    let waited = 0; // seconds in which no stream could come: the page was hidden, or the browser asked the player
    for (let attempt = 1; attempt <= RECOVER_TRIES; attempt++) {
      if (attempt > 1) await within(s, RETRY_MS, null, () => {});
      const ready = s.ctx.currentTime;
      // A browser only gives a stream to a visible page, and none while the system holds the microphone back;
      // the watchdog says when both are over.
      if (s === session && (hidden() || s.held)) await new Promise((resolve) => (s.seen = resolve));
      if (s !== session) return;
      const asked = s.ctx.currentTime;
      waited += asked - ready;
      try {
        release(s);
        wake(s.ctx);
        const stream = await openMic(s).finally(() => (waited += Math.max(0, s.ctx.currentTime - asked - OPEN_S)));
        if (s !== session) {
          stopStream(stream);
          return;
        }
        const from = s.ctx.currentTime * s.ctx.sampleRate;
        const signs = s.signs;
        attach(s, stream);
        const sound = await heard(s, RECOVER_MS, (m) => m.frame > from && m.zeroFrames === 0);
        if (s !== session) return;
        // A live microphone on a context that runs is all a new stream can give. One that is silent stays: it may
        // be muted by a switch or slow to wake up, and the next one would be no different. So does one whose sound
        // a busy page did not pass on to the engine: the capture node's signs of life show that the context runs.
        if (sound || (s.signs > signs && s.track && s.track.readyState !== 'ended')) {
          s.recovering = false;
          s.sound = sound && why !== 'silent'; // after a silence it has to be heard for a while
          if (why !== 'silent') s.patience = s.renewedAt = 0; // it may be another microphone: what the last one was like is over
          else if (s.renewedAt) s.renewedAt += waited * s.ctx.sampleRate; // that time does not show how long its rests are
          s.captureAt = s.statsAt = now();
          put(s, { status: statusOf(s) });
          return;
        }
        log(`try ${attempt}: nothing arrives from the new stream`);
      } catch (error) {
        if (s !== session) return;
        const [code, variant] = refusal(error);
        if (code === 'permission-denied' || code === 'blocked-by-embedder') {
          fail(s, code, error, variant); // asking again would only put the question to the player again
          return;
        }
        cause = error;
        log(`try ${attempt}: no new stream:`, String(error));
      }
    }
    fail(s, 'device-lost', cause, why === 'ended' ? 'ended' : '');
  }

  function teardown(s) {
    g('clearInterval')(s.timer);
    if (s.seen) s.seen();
    try {
      for (const undo of s.undo) undo();
      release(s);
      if (s.node) drop(s.node);
      if (s.mute) s.mute.disconnect();
    } catch (error) {
      log('while letting go:', String(error));
    }
    if (s.worker) s.worker.terminate();
    for (const giveUp of [...s.waits]) giveUp(); // getProfile() answers null, and whoever else waits sees that it is over
    if (s.owned && s.ctx && s.ctx.state !== 'closed') s.ctx.close().catch(() => {});
  }

  // The end of a session, by stop() or by an error: everything is let go, and the promise of its start() gets the
  // state that this leaves, whatever the page makes of it from inside onState.
  function end(s, patch) {
    if (s.host) send(s, { type: 'tape', on: false }); // on the page's own thread the last of the sound can still be had
    if (s !== session) return; // the page answered that with stop()
    session = null;
    starting = null;
    teardown(s);
    s.over(set(patch));
  }

  function fail(s, code, cause, variant) {
    if (s === session) end(s, { status: 'error', error: describeError(code, cause, variant), level: -120, silent: false });
  }

  function start() {
    if (starting) return starting;
    if (session) {
      wake(session.ctx); // inside a tap, which is what some browsers want before a context the system stopped may run again
      return Promise.resolve(state);
    }
    const s = (session = {
      ctx: audioContext, owned: false, stream: null, track: null, source: null, node: null, mute: null, pacer: null,
      worker: null, host: null, port: null, ready: false, running: false, paused: false, recovering: false, held: false,
      sound: false, patience: 0, renewedAt: 0, zerosAt: 0, up: null, alive: null, direct: null, seen: null, over: null, undo: [],
      waiting: new Set(), waits: new Set(), profiles: new Map(),
      signs: 0, captureAt: 0, statsAt: 0, tickAt: 0, lossAt: 0, slowAt: -Infinity, freeAt: -Infinity, timer: 0,
      tapeEnd: -1, tapeSlip: 0,
    });
    // Resolved by end() too: stop() ends the wait at once, also while the browser is still asking the player.
    // Set before the first onState, so that a start() from inside it gets this promise and not a second session.
    const done = (starting = new Promise((resolve) => (s.over = resolve)));
    set({ ...IDLE, status: 'starting' });
    if (s !== session) return done; // the page answered 'starting' with stop()
    begin(s).then(
      () => {
        if (s !== session) return;
        starting = null;
        s.over(state);
      },
      (error) => fail(s, error.code || 'unknown', error.cause || error, error.variant),
    );
    return done;
  }

  function stop() {
    if (session) end(session, { ...IDLE });
    else set({ ...IDLE });
  }

  function pause(on = true) {
    const s = session;
    if (!s) return;
    s.paused = on;
    if (s.ready) send(s, { type: on ? 'pause' : 'resume' });
    const patch = on ? { level: -120 } : {}; // nothing is heard while paused
    if (s.running) patch.status = statusOf(s);
    put(s, patch);
  }

  return {
    start,
    stop,
    pause: () => pause(true),
    resume: () => pause(false),
    setTarget(next) {
      target = copyOf(next, 'setTarget()') || null;
      if (session && session.ready) send(session, { type: 'target', target });
    },
    setOptions(more) {
      const added = copyOf(more, 'setOptions()');
      options = { ...options, ...added };
      if (session && session.ready) send(session, { type: 'options', options: added });
    },
    resetEngine() {
      if (session && session.ready) send(session, { type: 'reset' });
    },
    setDevice(id) {
      device = typeof id === 'string' ? id : '';
    },
    record(on) {
      recording = Boolean(on);
      if (session && session.ready) send(session, { type: 'tape', on: recording });
    },
    getProfile() {
      const s = session;
      if (!s || !s.ready) return Promise.resolve(null);
      const requestId = ++requests;
      return within(s, PROFILE_MS, null, (done) => {
        s.profiles.set(requestId, done);
        send(s, { type: 'profile', requestId });
      });
    },
    get state() {
      return state;
    },
    get audioContext() {
      return session ? session.ctx : audioContext;
    },
  };
}

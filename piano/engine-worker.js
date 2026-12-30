// engine-worker.js: runs the note-detection engine (engine.js) away from the page's thread. mic.js is its only
// client: it starts this file as a module Worker, and imports createEngineHost() from it to run the engine on the
// page's own thread where a Worker cannot be used.
//
// The engine knows nothing about microphones. The host in this file gives it consecutive audio and keeps account:
// - Audio arrives in blocks stamped with the AudioContext frame they start at. A hole shorter than half a second
//   is fed as zeros, so the engine's clock stays continuous. A longer hole, or a block from the past, sets the
//   engine back to zero and gives it its target again. Every hole is counted in `lostBlocks`.
// - Engine event times are seconds of audio since the engine's time zero. Each batch of events goes out with
//   `frame0`, the context frame of that zero, so mic.js can turn them into AudioContext times.
// - An exception from the engine never gets out of here: it is counted, reported, and the engine is reset.
//   Five of them within ten seconds of audio end the session ({ type: 'error', fatal: true }). What the engine
//   hands back is not trusted either: only events with a type go on, and a result that cannot be sent counts as
//   an exception.
// - More than a second of exact zeros is reported as `silent`: a live microphone always has some noise.
// - While mic.js wants it, the sound is written down as well (tape.js): every block as it arrives, before the engine
//   sees it, and also when the engine is paused or never gets it. The engine and its times know nothing of that, and
//   trouble with the tape ends the tape and nothing else.
// - An engine that is slower than the audio is not fed for ever later: see dropping() below.
//
// Messages in (to the Worker; `audio` and `hello` also arrive over the port that leads to the capture worklet):
//   { type: 'init', sampleRate, engineUrl, engineOptions, port? }   must come first; port: the worklet's direct line
//   { type: 'audio', frame, samples, sent }   samples: Float32Array, one channel; sent: Date.now() when the block was
//                                          finished, so that the host can tell how long it has been waiting
//   { type: 'hello' }                      the worklet testing its direct line; answered with { type: 'direct' }
//   { type: 'target', target } | { type: 'options', options } | { type: 'pause' } | { type: 'resume' }
//   { type: 'reset', lost? }               lost: sound went missing where the frame numbers do not show it (the
//                                          context stood still); it is counted as one lost block, except while paused
//   { type: 'profile', requestId }
//   { type: 'tape', on }                   the sound is to be written down from the next block on (true), or no longer
//                                          (false): then what is begun goes out at once
// Messages out:
//   { type: 'loading' }                    the answer to init, before the engine is fetched: this file runs
//   { type: 'ready', latency }
//   { type: 'direct' }                     the worklet's direct line works
//   { type: 'events', events, frame0 }     events as the engine made them
//   { type: 'stats', frame, lostBlocks, silent, zeroFrames, failures, cpu, lag, latency }   four times a second,
//                                          and at once when `silent` or `lostBlocks` changes or sound follows a
//                                          block of zeros. frame: the context frame the audio has reached;
//                                          zeroFrames: length of the run of exact zeros at that point; failures:
//                                          exceptions from the engine so far; cpu: engine time per second of
//                                          audio since the last stats; lag: seconds the engine is behind the audio
//                                          because it is too slow (what else holds a block up is not in it, unless the
//                                          engine does not make up for it within seconds), as it took a block: the
//                                          least since the last stats, since one says nothing
//   { type: 'profile', requestId, profile }
//   { type: 'tape', frame, step, count, peak, data }   a second or so of the sound: a TapeChunk, see tape.js. The buffer
//                                          of `data` is given away with it
//   { type: 'error', code, message, count, fatal }   code: 'engine-load' (fatal, instead of 'ready') or 'engine-threw'

import { createTapeWriter } from './tape.js';

const GAP_LIMIT = 0.5; // seconds. A shorter hole is fed as zeros; a longer one restarts the engine's clock.
const SILENT_AFTER = 1; // seconds of exact zeros after which the input counts as dead
const STATS_EVERY = 0.25; // seconds of audio between two stats messages
const MAX_FAILURES = 5; // this many exceptions from the engine ...
const FAILURE_WINDOW = 10; // ... within this many seconds of audio end the session
const MAX_LATENCY = 5; // seconds. No decision delay is longer; what engine.latency says is kept within 0 and this.
const BEHIND = 2; // seconds. An engine further behind the audio than this is not fed again ...
const CAUGHT_UP = 0.2; // ... until it is no further behind than this
const STRETCH = 3000; // milliseconds. An engine that had no fresh block in one of these, and none since, is behind.

/**
 * Creates the engine and feeds it. Pure logic: no Worker, no DOM, so it runs in a Worker, on a page and in Node.
 *
 * @param {object} options
 * @param {Function} options.createEngine  the export of engine.js; called once, with { ...engineOptions, sampleRate }.
 *   When it throws, or returns something that is no engine, this function throws.
 * @param {number} options.sampleRate  of the audio that will arrive
 * @param {object} [options.engineOptions]  { octaveTolerant, profile }
 * @param {(message: object, transfer?: ArrayBuffer[]) => void} options.post  receives the "messages out" listed at the top
 *   of this file, and with a chunk of the tape the buffer that is given away
 * @param {() => number} [options.now]  a millisecond clock, to measure what the engine costs
 * @param {() => number} [options.date]  the clock of the `sent` stamps. The audio thread has no other one than Date.
 * @returns {{ handle: (message: object) => void, latency: number }}  handle() takes the "messages in" except init
 */
export function createEngineHost({
  createEngine, sampleRate, engineOptions = {}, post, now = () => performance.now(), date = () => Date.now(),
}) {
  const engine = createEngine({ ...engineOptions, sampleRate });
  if (!engine || typeof engine.process !== 'function') throw new TypeError('createEngine() did not return an engine');
  let target = null; // the latest target, given to the engine again after every reset
  let frame0 = -1; // context frame at which the engine's clock reads zero (-1: the first frame it is fed)
  let expected = -1; // context frame that would continue the audio fed so far (-1: nothing fed yet)
  let reached = 0; // context frame after the last block received, fed or not
  let paused = false;
  let dead = false; // the engine failed for good
  let excused = false; // the engine was paused in the present hole: only what it had dropped as well is a loss
  let dropped = 0; // blocks of the present hole that were dropped because the engine was behind
  let lostBlocks = 0;
  let lostTold = 0; // lostBlocks in the last stats message
  let zeroFrames = 0; // length of the current run of exact zeros
  let silent = false;
  let failures = []; // `reached` at each recent exception
  let failed = 0; // exceptions since the start
  let statsAt = -Infinity; // `reached` at the last stats message
  let busy = 0; // milliseconds spent in engine.process() since then
  let fed = 0; // frames fed since then
  let lag = 0; // seconds the engine is behind the audio, because blocks took it longer than they last
  let least = Infinity; // the smallest `lag` with which a block was taken since the last stats message
  let drop = false; // the engine is too far behind: blocks are dropped until it has caught up
  let youngest = 0; // the smallest age of a block in the present stretch, in seconds ...
  let before = 0; // ... and in the one before it; zero at first: nothing is known yet
  let turned = -Infinity; // date() when the present stretch began
  let tape = null; // writes the sound down, while that is wanted

  const latency = () => {
    const seconds = Number(engine.latency);
    return Number.isFinite(seconds) ? Math.min(Math.max(seconds, 0), MAX_LATENCY) : 0;
  };

  // An exception from the engine: count and report it. Returns true when it was one too many.
  function count(error, fatal) {
    failures = failures.filter((at) => reached - at < FAILURE_WINDOW * sampleRate);
    failures.push(reached);
    failed++;
    dead = dead || fatal || failures.length >= MAX_FAILURES;
    post({ type: 'error', code: 'engine-threw', message: String((error && error.message) || error), count: failed, fatal: dead });
    return dead;
  }

  // The engine back at zero, its clock at context frame `at`, its target as before.
  function restart(at) {
    frame0 = at;
    try {
      engine.reset();
    } catch (error) {
      count(error, true); // an engine that cannot even reset is in no known state
      return;
    }
    try {
      engine.setTarget(target);
    } catch (error) {
      count(error, false); // it goes on listening without a target; restarting again would loop
    }
  }

  function guard(call) {
    if (dead) return undefined;
    try {
      return call();
    } catch (error) {
      if (!count(error, false)) restart(expected);
      return undefined;
    }
  }

  function run(samples) {
    const started = now();
    const made = guard(() => engine.process(samples));
    const took = now() - started;
    busy += took;
    fed += samples.length;
    lag = Math.max(0, lag + took / 1000 - samples.length / sampleRate); // behind by what the block cost beyond its length
    // The page gets events and nothing else, whatever the engine hands back. What cannot be sent (an event that
    // holds a function) fails inside the guard, like an exception from the engine.
    const events = Array.isArray(made) ? made.filter((event) => event && typeof event.type === 'string') : [];
    if (events.length) guard(() => post({ type: 'events', events, frame0 }));
  }

  function feed(frame, samples) {
    const gap = expected < 0 ? 0 : frame - expected;
    if (gap !== 0) {
      lostBlocks += excused ? dropped : Math.max(1, Math.round(Math.abs(gap) / Math.max(1, samples.length)));
      if (gap < 0 || gap >= GAP_LIMIT * sampleRate) restart(frame);
      else {
        expected = frame; // where the clock stands if the engine fails on the zeros
        run(new Float32Array(gap));
      }
    }
    excused = false;
    dropped = 0;
    if (frame0 < 0) frame0 = frame;
    expected = frame + samples.length;
    run(samples);
  }

  // An engine that needs longer for a block than the block lasts falls further behind with every block, and what
  // it says comes later and later. Once it is two seconds behind, however slow it is, the blocks that follow are
  // dropped until it has caught up; feed() then finds the hole, counts it and restarts the engine. An engine that
  // was held up once for less than that catches up by itself and loses nothing.
  // `lag` is only a sum of what the blocks cost, and their age sets it right in both directions:
  // - When the computer sleeps while the engine is in the middle of a block, the whole night goes into the sum, although
  //   no sound has piled up. But the engine is never further behind than the block in hand is old.
  // - The moments between two blocks are not in the sum, and an engine that needs nearly as long as the sound lasts
  //   falls behind by them alone, seconds within minutes. One old block proves nothing, a busy page may have held it
  //   up. But an engine that had no fresh block for three to six seconds is as far behind as the youngest was old.
  // While blocks are dropped the age is all that counts: that ends when the sound is fresh.
  // So the delay is bounded, however slow the engine is: two seconds and what one block costs it, plus about half a
  // second where each of those moments takes a millisecond, or a second and a half where it takes five.
  function dropping(sent) {
    if (sent !== undefined) {
      const at = date();
      const age = Math.max(0, at - sent) / 1000; // below zero when somebody has set the clock back
      if (Math.abs(at - turned) >= STRETCH) {
        before = youngest;
        youngest = Infinity;
        turned = at;
      }
      youngest = Math.min(youngest, age);
      const floor = Math.min(youngest, before);
      lag = drop ? age : Math.min(Math.max(lag, floor > CAUGHT_UP ? floor : 0), age);
    }
    if (lag > BEHIND) drop = true;
    else if (lag < CAUGHT_UP) drop = false;
    return drop;
  }

  function stats() {
    statsAt = reached;
    lostTold = lostBlocks;
    const cpu = fed ? busy / 1000 / (fed / sampleRate) : 0;
    post({ type: 'stats', frame: reached, lostBlocks, silent, zeroFrames, failures: failed, cpu, lag: least, latency: latency() });
    busy = 0;
    fed = 0;
    least = Infinity;
  }

  // Trouble with the tape (no memory, perhaps) ends it: nothing more is written down until that is asked for again.
  function toTape(call) {
    try {
      call();
    } catch {
      tape = null;
    }
  }

  function record(on) {
    const giveAway = (chunk) => post({ type: 'tape', ...chunk }, [chunk.data.buffer]);
    if (on && !tape) toTape(() => (tape = createTapeWriter({ sampleRate, post: giveAway })));
    if (!on && tape) toTape(() => tape.end());
    if (!on) tape = null;
  }

  function block(frame, samples, sent) {
    if (tape) toTape(() => tape.block(frame, samples));
    reached = frame + samples.length;
    let zeros = true;
    for (let i = 0; i < samples.length; i++) {
      if (samples[i] !== 0) {
        zeros = false;
        break;
      }
    }
    const back = !zeros && zeroFrames > 0; // sound after zeros: a start or a recovery may be waiting for just that
    zeroFrames = zeros ? zeroFrames + samples.length : 0;
    const was = silent;
    silent = zeroFrames > SILENT_AFTER * sampleRate;
    const late = dropping(sent);
    if (paused || dead) excused = true;
    else if (late) dropped++;
    const held = late || paused || dead;
    least = Math.min(least, lag); // as the block is taken: after it, one that took long would count as much as one that is late
    if (held) lag = Math.max(0, lag - samples.length / sampleRate); // not fed: it costs no time
    else feed(frame, samples);
    if (silent !== was || back || lostBlocks !== lostTold || reached - statsAt >= STATS_EVERY * sampleRate) stats();
  }

  function handle(m) {
    if (m.type === 'audio') block(m.frame, m.samples, m.sent);
    else if (m.type === 'target') {
      target = m.target || null;
      guard(() => engine.setTarget(target));
    } else if (m.type === 'options') guard(() => engine.setOptions(m.options || {}));
    else if (m.type === 'reset') {
      if (m.lost && !paused) lostBlocks++; // what a paused engine misses is not a loss
      if (!dead) restart(expected);
    } else if (m.type === 'pause') paused = true;
    else if (m.type === 'resume') paused = false;
    else if (m.type === 'tape') record(m.on);
    else if (m.type === 'profile') {
      // Always answered, or the page waits three seconds: with null when the engine threw, and when what it made
      // cannot be sent.
      const sent = guard(() => {
        const profile = engine.getProfile();
        post({ type: 'profile', requestId: m.requestId, profile: profile === undefined ? null : profile });
        return true;
      });
      if (!sent) post({ type: 'profile', requestId: m.requestId, profile: null });
    }
  }

  return {
    handle,
    get latency() {
      return latency();
    },
  };
}

/**
 * Serves one engine to mic.js over a Worker's message channel: waits for `init`, says `loading`, imports the
 * engine, answers `ready`, then hands every message to a host. Called below with the Worker's global scope; takes
 * any object with `postMessage` and `onmessage`, so tests can drive it without a Worker.
 *
 * @param {{ postMessage: (message: object, transfer?: ArrayBuffer[]) => void, onmessage: Function | null }} scope
 */
export function serveEngine(scope) {
  let host = null;
  const early = []; // messages that arrived while the engine was loading
  const pass = (m) => {
    if (!host) early.push(m);
    else if (m.type === 'hello') scope.postMessage({ type: 'direct' });
    else host.handle(m);
  };
  scope.onmessage = async (e) => {
    const m = e.data || {};
    if (m.type !== 'init') {
      pass(m);
      return;
    }
    // Proof that this file runs, before anything that can take long: mic.js waits a few seconds for a Worker
    // that says nothing, and much longer for one that is loading the engine.
    scope.postMessage({ type: 'loading' });
    try {
      const { createEngine } = await import(m.engineUrl);
      const post = (out, transfer = []) => scope.postMessage(out, transfer);
      host = createEngineHost({ createEngine, sampleRate: m.sampleRate, engineOptions: m.engineOptions, post });
    } catch (error) {
      scope.postMessage({ type: 'error', code: 'engine-load', message: String((error && error.message) || error), count: 1, fatal: true });
      return;
    }
    if (m.port) m.port.onmessage = (ev) => pass(ev.data || {});
    scope.postMessage({ type: 'ready', latency: host.latency });
    for (const waiting of early.splice(0)) pass(waiting);
  };
}

// As a Worker, serve. Imported by a page or by a test, only export.
if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope) serveEngine(globalThis);

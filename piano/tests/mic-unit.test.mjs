// Tests for the microphone capture that need no browser: the pure parts of mic.js, the engine host in
// engine-worker.js, the capture processor in capture-worklet.js, and mic.js as a whole against stand-ins for the
// browser (a clock that only moves when the test says so, an audio graph that renders on demand, a Worker that runs
// the real engine-worker.js code with the stub engine).
// Run: node --test piano/tests/mic-unit.test.mjs
// What only a browser can show (real audio, real threads, the content security policy) is in mic.test.mjs.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createMicInput, createScriptPacer, describeError, micErrorCode, processingOf, toContextTime } from '../mic.js';
import { createEngineHost, serveEngine } from '../engine-worker.js';
import { createEngine as createRealEngine } from '../engine.js';
import { soundOf } from '../tape.js';
import { createEngine as createStub, rampPosition } from './fixtures/stub-engine.js';

const RATE = 44100;
const STUB_URL = new URL('./fixtures/stub-engine.js', import.meta.url).href;
// Engine files with a fault, made on the spot: one whose createEngine() returns nothing, one that never finishes loading.
const moduleUrl = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const NO_ENGINE_URL = moduleUrl('export const createEngine = () => undefined;');
const NEVER_URL = moduleUrl('await new Promise(() => {}); export const createEngine = () => ({});');
let gates = 0;
/** An engine file that takes its time: the stub engine, loaded only once the test calls `open()`. */
function slowEngine() {
  const key = `micUnitTestGate${++gates}`;
  let open;
  globalThis[key] = new Promise((resolve) => (open = resolve));
  return { url: moduleUrl(`await globalThis.${key}; export { createEngine } from ${JSON.stringify(STUB_URL)};`), open };
}
/** An engine file that calls `inside()` in the middle of every process(): the stub engine, and whatever happens to it there. */
function engineWith(inside) {
  const key = `micUnitTestInside${++gates}`;
  globalThis[key] = inside;
  return moduleUrl(`import { createEngine as stub } from ${JSON.stringify(STUB_URL)};
    export const createEngine = (options) => {
      const engine = stub(options);
      return { ...engine, process: (samples) => { globalThis.${key}(); return engine.process(samples); } };
    };`);
}

// ------------------------------------------------------------- signals

const QUIET = 1 / 32768; // one step of a 16-bit sample: a room, not a dead microphone
const BURST_FRAMES = 441;
/** A signal with a 10 ms burst of 0.5 starting at each of the given frames, and the faintest noise elsewhere. */
const bursts = (starts) => (n) => (starts.some((s) => n >= s && n < s + BURST_FRAMES) ? 0.5 : n % 2 ? QUIET : -QUIET);
const ramp = (n) => -(1 + (n % 22050)) / 32768;
const tone = (n) => 0.3 * Math.sin((2 * Math.PI * 440 * n) / RATE);
const block = (signal, from, length = 1024) => Float32Array.from({ length }, (_, i) => signal(from + i));
const chord = (id) => ({ id, notes: [60 + (id % 12)], held: [] });
const targetFor = (id) => ({ ...chord(id), then: [1, 2, 3, 4].map((k) => chord(id + k)) });

// ------------------------------------------------------------- pure parts of mic.js

describe('messages for the player', () => {
  const codes = ['insecure-context', 'unsupported', 'permission-denied', 'blocked-by-embedder', 'no-microphone', 'microphone-busy',
    'context-failed', 'engine-failed', 'device-lost', 'unknown'];
  const variants = [
    ['device-lost', 'ended'], ['engine-failed', 'stopped'], ['permission-denied', 'unasked'], ['permission-denied', 'framed'],
    ['permission-denied', 'policy'],
  ];
  const sentence = /^[A-Z][^<>{}]*[.]$/;

  test('every error code, and every variant of one, has a message and a hint in whole sentences', () => {
    for (const [code, variant] of [...codes.map((each) => [each, '']), ...variants]) {
      const error = describeError(code, '', variant);
      assert.equal(error.code, code);
      assert.match(error.message, sentence, code);
      assert.match(error.hint, sentence, code);
      assert.ok(Object.isFrozen(error));
      // Nothing a player cannot act on: no error names, no code words.
      const jargon = /Error|undefined|null|getUserMedia|AudioContext|Worker|worklet/;
      for (const text of [error.message, error.hint]) assert.doesNotMatch(text, jargon, code);
    }
  });

  test('every code has a message of its own and a hint of its own, and the variants have their own words', () => {
    // A page may show the message without the hint: 'microphone-busy' and 'unknown' once said the same.
    for (const part of ['message', 'hint']) {
      const texts = codes.map((code) => describeError(code)[part]);
      assert.equal(new Set(texts).size, codes.length, `two codes share a ${part}: ${texts.join(' | ')}`);
    }
    for (const [code, variant] of variants) {
      const plain = describeError(code);
      const other = describeError(code, '', variant);
      assert.ok(other.message !== plain.message || other.hint !== plain.hint, `${code}/${variant}`);
    }
    assert.equal(describeError('device-lost', '', 'no such variant').message, describeError('device-lost').message);
    // A refusal that pressing Allow cannot cure does not tell the player to press Allow.
    assert.match(describeError('permission-denied').hint, /choose Allow/);
    assert.match(describeError('permission-denied', '', 'framed').hint, /choose Allow.*own tab/);
    assert.doesNotMatch(describeError('permission-denied', '', 'policy').hint, /choose Allow|try again/i);
  });

  test('no error names a button: what the buttons are called is the page\'s business', () => {
    for (const [code, variant] of [...codes.map((each) => [each, '']), ...variants]) {
      const { message, hint } = describeError(code, '', variant);
      for (const text of [message, hint]) {
        assert.doesNotMatch(text, /\b(press|click|tap|button)/i, `${code} ${variant}`);
        assert.doesNotMatch(text, /\bStart\b/, `${code} ${variant}`);
      }
    }
  });

  test('an unknown code is reported as unknown, and the cause is kept as detail', () => {
    assert.equal(describeError('no-such-code').code, 'unknown');
    assert.equal(describeError('device-lost/ended').code, 'unknown');
    assert.equal(describeError('toString').code, 'unknown');
    const cause = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    assert.equal(describeError('permission-denied', cause).detail, 'NotAllowedError: Permission denied');
    assert.equal(describeError('engine-failed', 'boom').detail, 'boom');
    assert.equal(describeError('unknown').detail, '');
  });

  test('getUserMedia failures map to codes', () => {
    const named = (name) => Object.assign(new Error('x'), { name });
    assert.equal(micErrorCode(named('NotAllowedError')), 'permission-denied');
    assert.equal(micErrorCode(named('SecurityError')), 'permission-denied');
    assert.equal(micErrorCode(named('NotAllowedError'), true), 'blocked-by-embedder');
    assert.equal(micErrorCode(named('SecurityError'), true), 'blocked-by-embedder');
    assert.equal(micErrorCode(named('NotFoundError'), true), 'blocked-by-embedder', 'a microphone would not help there');
    assert.equal(micErrorCode(named('NotFoundError')), 'no-microphone');
    assert.equal(micErrorCode(named('OverconstrainedError')), 'no-microphone');
    assert.equal(micErrorCode(named('NotReadableError')), 'microphone-busy');
    assert.equal(micErrorCode(named('AbortError')), 'microphone-busy');
    assert.equal(micErrorCode(named('NotSupportedError')), 'unsupported');
    assert.equal(micErrorCode(named('NotSupportedError'), true), 'blocked-by-embedder');
    assert.equal(micErrorCode(new TypeError('x')), 'unknown');
    assert.equal(micErrorCode(undefined), 'unknown');
    assert.equal(micErrorCode('text'), 'unknown');
  });
});

describe('what the browser says about voice processing', () => {
  test('on, off and not reported', () => {
    assert.deepEqual(processingOf({ echoCancellation: false, noiseSuppression: false, autoGainControl: false }),
      { echoCancellation: false, noiseSuppression: false, autoGainControl: false });
    assert.deepEqual(processingOf({ echoCancellation: true, noiseSuppression: true, autoGainControl: true }),
      { echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    // Safari reports echoCancellation only; Chromium may say 'remote-only'.
    const remote = processingOf({ echoCancellation: 'remote-only' });
    assert.deepEqual(remote, { echoCancellation: true, noiseSuppression: null, autoGainControl: null });
    assert.deepEqual(processingOf(undefined), { echoCancellation: null, noiseSuppression: null, autoGainControl: null });
  });
});

describe('the clock', () => {
  test('time and onsetTime move from the engine clock to the context clock', () => {
    const event = { type: 'match', id: 3, time: 1.5, onsetTime: 1.25, confidence: 0.9 };
    const out = toContextTime(event, 88200, RATE);
    assert.deepEqual(out, { type: 'match', id: 3, time: 3.5, onsetTime: 3.25, confidence: 0.9 });
    assert.deepEqual(event, { type: 'match', id: 3, time: 1.5, onsetTime: 1.25, confidence: 0.9 }, 'the engine event is not changed');
  });

  test('events without times pass unchanged, and frame 0 changes nothing', () => {
    const progress = { type: 'progress', id: 1, have: [60], missing: [64] };
    assert.deepEqual(toContextTime(progress, 123456, RATE), progress);
    assert.notEqual(toContextTime(progress, 123456, RATE), progress);
    const hear = { type: 'hear', time: 2, level: -30, notes: [] };
    assert.deepEqual(toContextTime(hear, 0, 48000), hear);
  });

  test('a sample keeps its place to the sample: frame / sampleRate', () => {
    // An onset 1000 frames into an engine whose time zero is context frame 7168 happened at context frame 8168.
    for (const rate of [16000, 44100, 48000, 96000]) {
      const out = toContextTime({ type: 'match', onsetTime: 1000 / rate, time: 2323 / rate }, 7168, rate);
      assert.ok(Math.abs(out.onsetTime - 8168 / rate) < 1e-12);
      assert.ok(Math.abs(out.time - 9491 / rate) < 1e-12);
    }
  });
});

describe('the ScriptProcessorNode pacer', () => {
  const SIZE = 4096;
  const MS = (SIZE / RATE) * 1000;
  // Event k of an undisturbed node: it arrives when its buffer is full, and playbackTime is two buffers past its first frame.
  const onTime = (pacer, k, firstFrame = 0) => pacer.accept(k * MS, (firstFrame + (k + 2) * SIZE) / RATE);

  test('drops the first two buffers, then numbers the rest by the context frame they start at', () => {
    const pacer = createScriptPacer(SIZE, RATE);
    assert.equal(onTime(pacer, 0), -1);
    assert.equal(onTime(pacer, 1), -1);
    assert.equal(onTime(pacer, 2), 2 * SIZE);
    assert.equal(onTime(pacer, 3), 3 * SIZE);
    assert.equal(onTime(pacer, 4), 4 * SIZE);
    assert.equal(pacer.slip(), 0);
  });

  test('jitter in playbackTime does not disturb the numbering', () => {
    const pacer = createScriptPacer(SIZE, RATE);
    const frames = [];
    for (let k = 0; k < 40; k++) frames.push(pacer.accept(k * MS + (k % 3) * 3, ((k + 2) * SIZE + [0, -128, -256, 128][k % 4]) / RATE));
    const passed = frames.filter((f) => f >= 0);
    assert.equal(passed.length, 38);
    for (let i = 1; i < passed.length; i++) assert.equal(passed[i] - passed[i - 1], SIZE);
    assert.ok(Math.abs(pacer.slip()) <= 256, `slip ${pacer.slip()}`);
  });

  test('a late buffer is dropped with the one after it, and the numbers show the hole', () => {
    const pacer = createScriptPacer(SIZE, RATE);
    for (let k = 0; k < 6; k++) onTime(pacer, k);
    // The page was busy for 400 ms: events 6 to 9 arrive together at the time of event 10.
    const late = 10 * MS;
    assert.equal(pacer.accept(late, (8 * SIZE) / RATE), -1, 'late');
    assert.equal(pacer.accept(late + 0.1, (9 * SIZE) / RATE), -1, 'in a burst');
    assert.equal(pacer.accept(late + 0.2, (10 * SIZE) / RATE), -1, 'in a burst');
    assert.equal(pacer.accept(late + 0.3, (11 * SIZE) / RATE), -1, 'in a burst');
    assert.equal(onTime(pacer, 11), -1, 'the first one on time after a drop is not trusted either');
    const next = onTime(pacer, 12);
    assert.equal(next, 12 * SIZE);
    assert.ok(next - 6 * SIZE >= SIZE, 'at least one buffer is missing');
    assert.equal(onTime(pacer, 13), 13 * SIZE);
  });

  test('after a drop the hole is at least one buffer even if the clock says less', () => {
    const pacer = createScriptPacer(SIZE, RATE);
    for (let k = 0; k < 4; k++) onTime(pacer, k); // passes 2 and 3
    assert.equal(pacer.accept(4 * MS + 2 * MS, 0), -1);
    assert.equal(pacer.accept(7 * MS, 0), -1);
    assert.equal(pacer.accept(8 * MS, (4 * SIZE) / RATE), 5 * SIZE, 'the clock claims frame 2 * SIZE; the numbering moves on by a buffer');
  });

  test('after a drop the numbers start from the clock again, and slip() from nothing', () => {
    const pacer = createScriptPacer(SIZE, RATE);
    const ahead = 1024; // the node lost quanta early on: its clock runs ahead of the numbers by this much
    for (let k = 0; k < 3; k++) onTime(pacer, k);
    for (let k = 3; k < 60; k++) assert.equal(pacer.accept(k * MS, ((k + 2) * SIZE + ahead) / RATE), k * SIZE);
    assert.ok(Math.abs(pacer.slip() - ahead) <= 2, `slip ${pacer.slip()}`);
    assert.equal(pacer.accept(64 * MS, (62 * SIZE + ahead) / RATE), -1, 'late');
    assert.equal(pacer.accept(65 * MS, (67 * SIZE + ahead) / RATE), -1, 'the one after');
    assert.equal(pacer.accept(66 * MS, (68 * SIZE + ahead) / RATE), 66 * SIZE + ahead, 'the clock is taken at its word');
    assert.equal(pacer.slip(), 0);
  });

  test('quanta lost inside the browser leave no hole, and slip() follows the clock', () => {
    const pacer = createScriptPacer(SIZE, RATE);
    let lost = 0;
    let last = -1;
    for (let k = 0; k < 400; k++) {
      if (k > 50 && k % 40 === 0) lost += 128; // the node skipped a quantum: the same buffers, later on the clock
      const frame = pacer.accept(k * MS, ((k + 2) * SIZE + lost) / RATE);
      if (frame < 0) continue;
      if (last >= 0) assert.equal(frame - last, SIZE);
      last = frame;
    }
    assert.ok(lost >= 1024);
    assert.ok(Math.abs(pacer.slip() - lost) <= 128, `slip ${pacer.slip()} for ${lost} lost frames`);
  });

  test('frame numbers are never negative', () => {
    const pacer = createScriptPacer(SIZE, RATE);
    pacer.accept(0, 0);
    pacer.accept(MS, 0);
    assert.equal(pacer.accept(2 * MS, SIZE / RATE), 0);
  });
});

// ------------------------------------------------------------- the engine host

/** A host around the stub engine, with everything it posts collected by type. `refuse` may throw for what cannot be sent. */
function makeHost({ sampleRate = RATE, engineOptions = {}, createEngine = createStub, clock = { ms: 0 }, refuse = () => {} } = {}) {
  const posted = [];
  const given = []; // the buffers that were given away with the messages
  let engine = null; // the engine itself, for what the host does not pass on
  const create = (options) => (engine = createEngine(options));
  const post = (m, transfer = []) => {
    refuse(m);
    posted.push(m);
    given.push(...transfer);
  };
  const host = createEngineHost({ createEngine: create, sampleRate, engineOptions, post, now: () => clock.ms });
  const of = (type) => posted.filter((m) => m.type === type);
  const timed = (m) => m.events.map((e) => ({ ...toContextTime(e, m.frame0, sampleRate), frame0: m.frame0 }));
  const events = (type) => of('events').flatMap(timed).filter((e) => !type || e.type === type);
  const profile = () => {
    host.handle({ type: 'profile', requestId: 'p' });
    return of('profile').pop().profile.stub;
  };
  /** Feeds `count` consecutive blocks of `signal` (a function of the context frame), the first one starting at `from`. */
  const feed = (signal, from, count, length = 1024) => {
    for (let i = 0; i < count; i++) {
      const frame = from + i * length;
      host.handle({ type: 'audio', frame, samples: block(signal, frame, length) });
    }
    return from + count * length;
  };
  const stats = () => of('stats').pop();
  return { host, posted, given, of, events, profile, feed, stats, clock, engine: () => engine };
}

describe('engine host: consecutive audio', () => {
  test('the engine gets every sample once and in order, whatever the block sizes', () => {
    const h = makeHost();
    let at = 7168; // Chromium's first block does not start at frame 0
    for (const length of [1024, 1024, 128, 4096, 441, 1024, 1, 0, 2048]) at = h.feed(ramp, at, 1, length);
    const p = h.profile();
    assert.equal(p.frames, at - 7168);
    assert.deepEqual(p.ramp, {
      valid: at - 7168, lost: 0, repeated: 0, breaks: 0, stray: 0, nonZero: 0, lastStrayAt: -1,
      first: rampPosition(ramp(7168)), last: rampPosition(ramp(at - 1)), runs: [], jumps: [],
    });
    assert.equal(h.stats().lostBlocks, 0);
  });

  test('event times are context times: the first block sets the engine\'s time zero', () => {
    const h = makeHost();
    h.host.handle({ type: 'target', target: targetFor(0) });
    const strikes = [7168 + 5000, 7168 + 30000];
    h.feed(bursts(strikes), 7168, 40);
    const matches = h.events('match');
    assert.deepEqual(matches.map((m) => m.id), [0, 1]);
    assert.deepEqual(matches.map((m) => m.frame0), [7168, 7168]);
    matches.forEach((m, i) => {
      assert.ok(Math.abs(m.onsetTime - strikes[i] / RATE) < 1e-9, `onset ${m.onsetTime} for a strike at ${strikes[i] / RATE}`);
      assert.ok(m.time > m.onsetTime && m.time - m.onsetTime < 0.05);
    });
    const hears = h.events('hear');
    assert.ok(hears.length >= 13, 'about 15 hear events a second');
    assert.ok(hears.every((e) => e.time > 7168 / RATE));
  });

  test('stats come with the first block, then four times a second', () => {
    const h = makeHost();
    h.feed(bursts([]), 0, 1);
    assert.equal(h.of('stats').length, 1);
    h.feed(bursts([]), 1024, 43 * 2 - 1); // two seconds in all
    assert.ok(h.of('stats').length >= 8 && h.of('stats').length <= 9, `${h.of('stats').length} stats in two seconds`);
    const s = h.stats();
    assert.deepEqual(Object.keys(s).sort(), ['cpu', 'failures', 'frame', 'lag', 'latency', 'lostBlocks', 'silent', 'type', 'zeroFrames']);
    assert.equal(s.lag, 0);
    assert.equal(s.lostBlocks, 0);
    assert.equal(s.silent, false);
    assert.equal(s.zeroFrames, 0);
    assert.equal(s.failures, 0);
    assert.equal(s.latency, 0.03);
    assert.ok(s.frame > 86 * 1024 - 0.25 * RATE - 1024 && s.frame <= 86 * 1024);
  });

  test('cpu is engine time per second of audio', () => {
    const clock = { ms: 0 };
    const slow = (options) => {
      const engine = createStub(options);
      return { ...engine, process: (samples) => { clock.ms += 5; return engine.process(samples); } };
    };
    const h = makeHost({ createEngine: slow, clock });
    h.feed(bursts([]), 0, 44); // 5 ms for every 23.2 ms block
    const cpu = h.stats().cpu;
    assert.ok(Math.abs(cpu - 5 / (1024 / 44.1)) < 0.01, `cpu ${cpu}`);
  });

  test('createEngine gets the sample rate and the options, and its exception is passed on', () => {
    const h = makeHost({ sampleRate: 48000, engineOptions: { octaveTolerant: true, profile: { tuning: 3 } } });
    const p = h.profile();
    assert.equal(p.sampleRate, 48000);
    assert.equal(p.octaveTolerant, true);
    assert.deepEqual(p.profile, { tuning: 3 });
    assert.equal(h.host.latency, 0.03);
    assert.throws(() => makeHost({ engineOptions: { profile: { stub: { throwAtCreate: true } } } }), /told to throw at creation/);
  });

  test('target, options, reset and profile reach the engine', () => {
    const h = makeHost();
    h.host.handle({ type: 'target', target: targetFor(5) });
    h.host.handle({ type: 'options', options: { octaveTolerant: true } });
    let p = h.profile();
    assert.equal(p.target, 5);
    assert.deepEqual(p.queue, [6, 7, 8, 9]);
    assert.deepEqual(p.options, [{ octaveTolerant: true }]);
    h.host.handle({ type: 'target', target: null });
    assert.equal(h.profile().target, null);
    h.host.handle({ type: 'profile', requestId: 17 });
    assert.equal(h.of('profile').pop().requestId, 17);
    p = h.profile();
    assert.equal(p.resets, 0);
  });
});

describe('engine host: holes in the audio', () => {
  test('a hole shorter than half a second is fed as zeros: the clock stays continuous and the loss is counted', () => {
    const h = makeHost();
    h.host.handle({ type: 'target', target: targetFor(0) });
    const strike = 60000;
    let at = h.feed(bursts([strike]), 0, 10);
    at += 3 * 1024; // three blocks never arrive
    h.feed(bursts([strike]), at, 60);
    const p = h.profile();
    assert.equal(p.resets, 0);
    assert.equal(p.frames, 73 * 1024, 'the engine was given zeros for the missing frames');
    assert.equal(p.blockSizes[3072], 1);
    const holes = makeHost();
    holes.feed(ramp, 0, 10);
    holes.feed(ramp, 13 * 1024, 10);
    const report = holes.profile().ramp;
    assert.deepEqual(report.runs, [{ at: 10240, count: 3072 }], 'the stub sees the zeros');
    assert.deepEqual(report.jumps, [{ at: 13312, jump: 3072, fill: 3072 }], 'in place of exactly the samples that are missing');
    assert.deepEqual([report.lost, report.repeated, report.stray, report.nonZero], [3072, 0, 3072, 0]);
    assert.equal(h.stats().lostBlocks, 3);
    const [match] = h.events('match');
    assert.equal(match.frame0, 0);
    assert.ok(Math.abs(match.onsetTime - strike / RATE) < 1e-9);
  });

  test('a hole of a fraction of a block counts as one lost block', () => {
    const h = makeHost();
    h.feed(ramp, 0, 4);
    h.feed(ramp, 4 * 1024 + 640, 4); // seen once in Chromium after suspend() and resume()
    assert.equal(h.stats().lostBlocks, 1);
    assert.equal(h.profile().blockSizes[640], 1);
  });

  test('a hole of half a second or more restarts the engine: clock re-based, target given again', () => {
    const h = makeHost();
    h.host.handle({ type: 'target', target: targetFor(3) });
    let at = h.feed(bursts([]), 0, 10);
    at += 22 * 1024; // 0.51 s
    const strike = at + 20000;
    h.feed(bursts([strike]), at, 40);
    const p = h.profile();
    assert.equal(p.resets, 1);
    assert.equal(p.targets, 2, 'the target was set, and set again after the reset');
    assert.equal(p.clock, (40 * 1024) / RATE, 'the engine clock restarted with the block after the hole');
    assert.equal(h.stats().lostBlocks, 22);
    const [match] = h.events('match');
    assert.equal(match.id, 3);
    assert.equal(match.frame0, at);
    assert.ok(Math.abs(match.onsetTime - strike / RATE) < 1e-9);
  });

  test('just under half a second is still bridged', () => {
    const h = makeHost();
    const at = h.feed(bursts([]), 0, 2);
    h.feed(bursts([]), at + 22049, 1);
    assert.equal(h.profile().resets, 0);
    const h2 = makeHost();
    h2.feed(bursts([]), 0, 2);
    h2.feed(bursts([]), at + 22050, 1);
    assert.equal(h2.profile().resets, 1);
  });

  test('a block from the past restarts the engine there and is counted', () => {
    const h = makeHost();
    h.host.handle({ type: 'target', target: targetFor(0) });
    h.feed(bursts([]), 100000, 5);
    const strike = 50000 + 3000;
    h.feed(bursts([strike]), 50000, 20);
    assert.equal(h.profile().resets, 1);
    assert.ok(h.stats().lostBlocks >= 1);
    const [match] = h.events('match');
    assert.equal(match.frame0, 50000);
    assert.ok(Math.abs(match.onsetTime - strike / RATE) < 1e-9);
  });

  test('reset with `lost`: sound went missing where no frame number shows it; it is counted and told with the next block', () => {
    const h = makeHost();
    h.host.handle({ type: 'target', target: targetFor(6) });
    let at = h.feed(bursts([]), 0, 12);
    const before = h.of('stats').length;
    h.host.handle({ type: 'reset', lost: true });
    const strike = at + 5000;
    at = h.feed(bursts([strike]), at, 1);
    assert.equal(h.of('stats').length, before + 1, 'not a quarter of a second later');
    assert.equal(h.stats().lostBlocks, 1);
    h.feed(bursts([strike]), at, 10);
    const p = h.profile();
    assert.equal(p.resets, 1);
    assert.equal(p.target, 7, 'the engine got its target again and matched the strike');
    const [match] = h.events('match');
    assert.equal(match.frame0, 12 * 1024, 'its clock starts where the audio goes on');
    assert.ok(Math.abs(match.onsetTime - strike / RATE) < 1e-9);
    h.host.handle({ type: 'reset' }); // what resetEngine() sends: not a loss
    h.feed(bursts([]), at + 10240, 12);
    assert.equal(h.stats().lostBlocks, 1);
    assert.equal(h.profile().resets, 2);
  });

  test('events made before a restart keep the clock they were made on', () => {
    const h = makeHost();
    h.host.handle({ type: 'target', target: targetFor(0) });
    const first = 4000;
    let at = h.feed(bursts([first]), 0, 10);
    at += 50 * 1024;
    const second = at + 4000;
    h.feed(bursts([first, second]), at, 10);
    const matches = h.events('match');
    assert.deepEqual(matches.map((m) => m.frame0), [0, at]);
    assert.ok(Math.abs(matches[0].onsetTime - first / RATE) < 1e-9);
    assert.ok(Math.abs(matches[1].onsetTime - second / RATE) < 1e-9);
    assert.deepEqual(matches.map((m) => m.id), [0, 0], 'after the restart the engine is on the target it was told last');
  });
});

describe('engine host: pause and resume', () => {
  test('a paused engine is not fed, and the hole is not a loss', () => {
    const h = makeHost();
    h.host.handle({ type: 'target', target: targetFor(0) });
    let at = h.feed(bursts([]), 0, 5);
    h.host.handle({ type: 'pause' });
    at = h.feed(bursts([at + 100]), at, 5); // a strike while paused: not heard
    assert.equal(h.profile().frames, 5 * 1024);
    h.host.handle({ type: 'resume' });
    const strike = at + 3000;
    h.feed(bursts([strike]), at, 10);
    const p = h.profile();
    assert.equal(p.resets, 0, 'a pause shorter than half a second is bridged');
    assert.equal(p.frames, 20 * 1024);
    assert.equal(h.stats().lostBlocks, 0);
    const matches = h.events('match');
    assert.equal(matches.length, 1);
    assert.ok(Math.abs(matches[0].onsetTime - strike / RATE) < 1e-9);
  });

  test('after a long pause the engine starts afresh with its target and a re-based clock', () => {
    const h = makeHost();
    h.host.handle({ type: 'target', target: targetFor(7) });
    let at = h.feed(bursts([]), 0, 5);
    h.host.handle({ type: 'pause' });
    at = h.feed(bursts([]), at, 100);
    h.host.handle({ type: 'target', target: targetFor(8) }); // a new target while paused
    h.host.handle({ type: 'resume' });
    const strike = at + 3000;
    h.feed(bursts([strike]), at, 10);
    const p = h.profile();
    assert.equal(p.resets, 1);
    assert.equal(h.stats().lostBlocks, 0);
    const [match] = h.events('match');
    assert.equal(match.id, 8);
    assert.equal(match.frame0, at);
    assert.ok(Math.abs(match.onsetTime - strike / RATE) < 1e-9);
  });

  test('stats keep coming while paused, so the page knows the microphone is alive', () => {
    const h = makeHost();
    h.feed(bursts([]), 0, 2);
    h.host.handle({ type: 'pause' });
    const before = h.of('stats').length;
    h.feed(bursts([]), 2048, 43);
    assert.ok(h.of('stats').length >= before + 3);
  });

  test('a real loss while not paused is still counted after a pause', () => {
    const h = makeHost();
    let at = h.feed(bursts([]), 0, 5);
    h.host.handle({ type: 'pause' });
    at = h.feed(bursts([]), at, 5);
    h.host.handle({ type: 'resume' });
    at = h.feed(bursts([]), at, 5);
    h.feed(bursts([]), at + 2048, 5);
    assert.equal(h.stats().lostBlocks, 2);
  });

  test('reset with `lost` while paused counts nothing: nobody was listening to what went missing', () => {
    const h = makeHost();
    let at = h.feed(bursts([]), 0, 5);
    h.host.handle({ type: 'pause' });
    h.host.handle({ type: 'reset', lost: true });
    at = h.feed(bursts([]), at, 5);
    h.host.handle({ type: 'resume' });
    at = h.feed(bursts([]), at, 5);
    assert.equal(h.stats().lostBlocks, 0);
    h.host.handle({ type: 'reset', lost: true });
    h.feed(bursts([]), at, 1);
    assert.equal(h.stats().lostBlocks, 1, 'and after the pause it counts again');
  });
});

describe('engine host: silence', () => {
  const zeros = () => 0;

  test('more than a second of exact zeros is silent, reported at once, and ends with the first sample that is not zero', () => {
    const h = makeHost();
    let at = h.feed(bursts([]), 0, 10);
    at = h.feed(zeros, at, 43); // 44032 frames: not yet more than a second
    assert.equal(h.stats().silent, false);
    assert.ok(h.stats().zeroFrames > 0);
    const before = h.of('stats').length;
    at = h.feed(zeros, at, 1);
    assert.equal(h.of('stats').length, before + 1, 'the change is reported with the block that makes it');
    assert.equal(h.stats().silent, true);
    assert.equal(h.stats().zeroFrames, 44 * 1024);
    at = h.feed(zeros, at, 20);
    assert.equal(h.stats().silent, true);
    const again = h.of('stats').length;
    h.feed(bursts([]), at, 1);
    assert.equal(h.of('stats').length, again + 1);
    assert.equal(h.stats().silent, false);
    assert.equal(h.stats().zeroFrames, 0);
  });

  test('the first sound after zeros is told at once, also before the zeros counted as silence', () => {
    const h = makeHost();
    let at = h.feed(zeros, 0, 5); // a microphone that wakes up
    assert.ok(h.stats().zeroFrames > 0);
    const before = h.of('stats').length;
    at = h.feed(bursts([]), at, 1);
    assert.equal(h.of('stats').length, before + 1, 'a start or a recovery may be waiting for just this');
    assert.equal(h.stats().zeroFrames, 0);
    assert.equal(h.stats().silent, false);
    h.feed(bursts([]), at, 5);
    assert.equal(h.of('stats').length, before + 1, 'and then at the usual pace again');
  });

  test('a quiet room is not silence, and neither is a single zero block', () => {
    const h = makeHost();
    let at = h.feed(bursts([]), 0, 200);
    assert.equal(h.stats().silent, false);
    at = h.feed(zeros, at, 1);
    at = h.feed((n) => (n % 1024 === 1023 ? QUIET : 0), at, 100); // one sample in a thousand is not zero
    assert.equal(h.stats().silent, false);
    assert.equal(h.stats().zeroFrames, 0);
  });

  test('silence is watched while paused as well', () => {
    const h = makeHost();
    h.host.handle({ type: 'pause' });
    h.feed(zeros, 0, 45);
    assert.equal(h.stats().silent, true);
  });

  test('the zeros are still fed: the engine hears a dead microphone as digital silence', () => {
    const h = makeHost();
    h.feed(zeros, 0, 50);
    assert.equal(h.profile().frames, 50 * 1024);
    assert.ok(h.events('hear').every((e) => e.level === -120));
  });
});

describe('engine host: an engine that throws', () => {
  const steer = (h, stub) => h.host.handle({ type: 'options', options: { stub } });

  test('an exception in process() is reported, the engine is reset and gets its target again', () => {
    const h = makeHost();
    h.host.handle({ type: 'target', target: targetFor(4) });
    let at = h.feed(bursts([]), 0, 5);
    steer(h, { throwInProcess: 1 });
    at = h.feed(bursts([]), at, 1); // this block is lost to the engine
    const [error] = h.of('error');
    assert.deepEqual({ ...error, message: '' }, { type: 'error', code: 'engine-threw', message: '', count: 1, fatal: false });
    assert.match(error.message, /told to throw in process/);
    const strike = at + 5000;
    h.feed(bursts([strike]), at, 20);
    const p = h.profile();
    assert.equal(p.resets, 1);
    assert.equal(p.target, 5, 'the target was given again, matched, and the engine moved on');
    assert.equal(h.stats().failures, 1);
    assert.equal(h.stats().lostBlocks, 0);
    const [match] = h.events('match');
    assert.equal(match.id, 4);
    assert.equal(match.frame0, at, 'the clock restarts with the block after the one that failed');
    assert.ok(Math.abs(match.onsetTime - strike / RATE) < 1e-9);
  });

  test('five exceptions within ten seconds of audio are fatal, and the engine is left alone afterwards', () => {
    const h = makeHost();
    let at = h.feed(bursts([]), 0, 5);
    steer(h, { throwInProcess: Infinity });
    at = h.feed(bursts([]), at, 10);
    const errors = h.of('error');
    assert.equal(errors.length, 5);
    assert.deepEqual(errors.map((e) => e.fatal), [false, false, false, false, true]);
    assert.deepEqual(errors.map((e) => e.count), [1, 2, 3, 4, 5]);
    const told = () => h.engine().getProfile().stub;
    const { calls, resets } = told();
    assert.equal(resets, 4);
    h.feed(bursts([]), at, 10);
    h.host.handle({ type: 'target', target: targetFor(1) });
    h.host.handle({ type: 'reset' });
    h.host.handle({ type: 'profile', requestId: 3 });
    assert.equal(told().calls, calls, 'no more calls of process()');
    assert.equal(told().resets, resets);
    assert.equal(told().lastTarget, null);
    assert.deepEqual(h.of('profile').pop(), { type: 'profile', requestId: 3, profile: null });
    assert.equal(h.of('error').length, 5, 'and no more complaints');
    const stats = h.of('stats').length;
    h.feed(bursts([]), at + 10240, 43);
    assert.ok(h.of('stats').length > stats, 'the page still hears that audio arrives');
  });

  test('exceptions further apart never add up', () => {
    const h = makeHost();
    let at = 0;
    for (let i = 0; i < 12; i++) {
      steer(h, { throwInProcess: 1 });
      at = h.feed(bursts([]), at, 130); // three seconds between two exceptions: at most four in any ten seconds
    }
    assert.equal(h.of('error').length, 12);
    assert.ok(h.of('error').every((e) => !e.fatal));
    assert.equal(h.profile().resets, 12);
  });

  test('an exception while the hole before a block is filled does not shift the clock', () => {
    const h = makeHost();
    h.host.handle({ type: 'target', target: targetFor(0) });
    let at = h.feed(bursts([]), 0, 5);
    at += 2048;
    steer(h, { throwInProcess: 1 }); // the zeros for the hole make it throw
    const strike = at + 300;
    h.feed(bursts([strike]), at, 10);
    const [match] = h.events('match');
    assert.equal(match.frame0, at);
    assert.ok(Math.abs(match.onsetTime - strike / RATE) < 1e-9);
  });

  test('an exception in setTarget is counted and does not loop; the engine goes on without a target', () => {
    const h = makeHost();
    steer(h, { throwInSetTarget: Infinity });
    h.host.handle({ type: 'target', target: targetFor(0) });
    assert.equal(h.of('error').length, 2, 'once for the call, once when the target is given again after the reset');
    assert.ok(h.of('error').every((e) => !e.fatal));
    h.feed(bursts([3000]), 0, 10);
    assert.equal(h.events('match').length, 0);
    assert.ok(h.events('hear').length > 0, 'still listening');
  });

  test('an engine that cannot reset is given up at once', () => {
    const h = makeHost();
    steer(h, { throwInProcess: 1, throwInReset: 1 });
    h.feed(bursts([]), 0, 3);
    assert.deepEqual(h.of('error').map((e) => e.fatal), [false, true]);
  });

  test('an exception in getProfile answers null', () => {
    const h = makeHost();
    steer(h, { throwInGetProfile: 1 });
    h.host.handle({ type: 'profile', requestId: 9 });
    assert.deepEqual(h.of('profile').pop(), { type: 'profile', requestId: 9, profile: null });
    assert.equal(h.of('error').length, 1);
  });

  test('a latency that is not a number is reported as 0', () => {
    const odd = (options) => ({ ...createStub(options), latency: 'soon' });
    const h = makeHost({ createEngine: odd });
    assert.equal(h.host.latency, 0);
    h.feed(bursts([]), 0, 1);
    assert.equal(h.stats().latency, 0);
  });
});

describe('engine host: an engine that hands back rubbish', () => {
  /** The stub engine with some of its parts replaced. */
  const odd = (parts) => (options) => ({ ...createStub(options), ...parts });
  /** A host whose messages must survive what postMessage does to them, as in a Worker. */
  function strictHost(parts) {
    const posted = [];
    const post = (message) => posted.push(structuredClone(message)); // throws for a function, as postMessage does
    const host = createEngineHost({ createEngine: odd(parts), sampleRate: RATE, post, now: () => 0 });
    const feed = (count) => {
      for (let i = 0; i < count; i++) host.handle({ type: 'audio', frame: i * 1024, samples: block(bursts([]), i * 1024) });
    };
    return { host, posted, feed, of: (type) => posted.filter((m) => m.type === type) };
  }

  test('createEngine() that returns no engine: the host throws, as when createEngine() itself throws', () => {
    for (const made of [undefined, null, 7, 'engine', {}, { process: 'no function' }]) {
      assert.throws(() => makeHost({ createEngine: () => made }), /did not return an engine/, String(made));
    }
  });

  test('only events with a type go on to the page, whatever process() returns', () => {
    for (const made of [undefined, null, 7, 'abc', { length: 3 }, { type: 'hear' }, [null, undefined, 'a', 3, [], {}, { type: 5 }]]) {
      const h = makeHost({ createEngine: odd({ process: () => made }) });
      h.feed(bursts([]), 0, 5);
      assert.deepEqual(h.of('events'), [], JSON.stringify(made));
      assert.deepEqual(h.of('error'), [], 'rubbish is not an exception');
      assert.equal(h.of('stats').length, 1, 'and the audio is still accounted for');
    }
    const hear = { type: 'hear', time: 0, level: -30, notes: [] };
    const h = makeHost({ createEngine: odd({ process: () => [null, hear, 'x', { time: 1 }] }) });
    h.feed(bursts([]), 0, 1);
    assert.deepEqual(h.of('events'), [{ type: 'events', events: [hear], frame0: 0 }]);
  });

  test('an event that cannot be sent counts as an exception of the engine: reported, reset, and fatal when it keeps coming', () => {
    let held = 1; // calls of process() that still hand back an event with a function in it
    const hear = { type: 'hear', time: 0, level: -30, notes: [] };
    const h = strictHost({ process: () => (held-- > 0 ? [{ ...hear, oops: () => {} }] : [hear]) });
    h.feed(3);
    assert.equal(h.of('events').length, 2, 'the two batches that could be sent');
    const [error] = h.of('error');
    assert.deepEqual({ ...error, message: '' }, { type: 'error', code: 'engine-threw', message: '', count: 1, fatal: false });
    assert.match(error.message, /could not be cloned/);
    held = Infinity;
    h.feed(10);
    assert.deepEqual(h.of('error').map((e) => e.fatal), [false, false, false, false, true]);
    assert.equal(h.of('events').length, 2);
  });

  test('a profile that cannot be sent, or is undefined, answers null instead of leaving the page waiting', () => {
    const h = strictHost({ getProfile: () => () => {} });
    h.host.handle({ type: 'profile', requestId: 4 });
    assert.deepEqual(h.of('profile'), [{ type: 'profile', requestId: 4, profile: null }]);
    assert.equal(h.of('error').length, 1);
    const none = strictHost({ getProfile: () => undefined });
    none.host.handle({ type: 'profile', requestId: 5 });
    assert.deepEqual(none.posted, [{ type: 'profile', requestId: 5, profile: null }]);
  });

  test('latency is kept between 0 and 5 seconds', () => {
    for (const [says, is] of [[-5, 0], [1e308, 5], [7, 5], [Infinity, 0], [NaN, 0], [null, 0], ['0.25', 0.25], [0.03, 0.03]]) {
      const h = makeHost({ createEngine: odd({ latency: says }) });
      assert.equal(h.host.latency, is, `engine.latency ${says}`);
      h.feed(bursts([]), 0, 1);
      assert.equal(h.stats().latency, is);
    }
  });
});

describe('engine host: an engine that cannot keep up', () => {
  const BLOCK = 1024 / RATE; // seconds
  /** A host whose engine needs `cost()` milliseconds for every block, on a clock that only the engine moves. */
  function slowHost(cost) {
    const clock = { ms: 0 };
    const slow = (options) => {
      const engine = createStub(options);
      return { ...engine, process: (samples) => { clock.ms += cost(); return engine.process(samples); } };
    };
    return makeHost({ createEngine: slow, clock });
  }

  test('lag is how far the engine is behind the audio; one that was held up once catches up and loses nothing', () => {
    let cost = 5;
    const h = slowHost(() => cost);
    let at = h.feed(bursts([]), 0, 43);
    assert.equal(h.stats().lag, 0, 'faster than the audio: never behind');
    cost = 1500; // one block takes a second and a half
    at = h.feed(bursts([]), at, 1);
    cost = 5;
    at = h.feed(bursts([]), at, 1);
    assert.equal(h.stats().frame, at, 'these stats went out right after the slow block');
    assert.equal(h.stats().lag, 0, 'it is the least since the stats before: one long call alone says nothing yet');
    at = h.feed(bursts([]), at, 21);
    const since = h.stats().frame / 1024 - 45; // blocks done after the slow one, when the last one before these stats was taken
    const behind = 1.5 - BLOCK - since * (BLOCK - 0.005); // every one of them made up 18 ms
    assert.ok(since >= 10 && Math.abs(h.stats().lag - behind) < 1e-9, `lag ${h.stats().lag}, expected ${behind}`);
    at = h.feed(bursts([]), at, 120);
    assert.equal(h.stats().lag, 0);
    assert.equal(h.stats().lostBlocks, 0);
    assert.equal(h.profile().resets, 0);
    assert.equal(h.profile().frames, at, 'every block was fed');
  });

  test('two seconds behind: blocks are dropped until it has caught up, and the loss is counted', () => {
    const h = slowHost(() => 35); // 35 ms for every 23.2 ms of audio: it can do two thirds of the work
    h.host.handle({ type: 'target', target: targetFor(2) });
    let at = h.feed(bursts([]), 0, 170);
    assert.ok(Math.abs(h.stats().cpu - 0.035 / BLOCK) < 0.01, `cpu ${h.stats().cpu}`);
    assert.ok(h.stats().lag > 1.8 && h.stats().lag < 2.1, `lag ${h.stats().lag}`);
    assert.equal(h.stats().lostBlocks, 0);
    assert.equal(h.profile().frames, at, 'so far it was given everything, ever later');
    // From here on what arrives is dropped, until the engine is less than a fifth of a second behind.
    const stats = h.of('stats').length;
    at = h.feed(bursts([]), at, 60);
    assert.equal(h.profile().frames, 170 * 1024, 'nothing is fed meanwhile');
    assert.ok(h.of('stats').length >= stats + 5, 'the page still hears that audio arrives');
    assert.ok(h.stats().lag < 1 && h.stats().lag > 0.2, `lag ${h.stats().lag}`);
    const strike = at + 30 * 1024 + 100;
    at = h.feed(bursts([strike]), at, 60);
    const p = h.profile();
    const dropped = h.stats().lostBlocks;
    assert.ok(dropped >= 70 && dropped <= 90, `${dropped} blocks dropped`);
    assert.equal(p.frames, (230 + 60 - dropped) * 1024);
    assert.equal(p.resets, 1, 'the hole is longer than half a second: the engine starts afresh');
    const [match] = h.events('match');
    assert.equal(match.id, 2, 'with its target');
    assert.equal(match.frame0, (170 + dropped) * 1024);
    assert.ok(Math.abs(match.onsetTime - strike / RATE) < 1e-9, 'and its clock at the right place');
    // And so on: it never gets more than two seconds and one block behind, however long this lasts.
    h.feed(bursts([]), at, 43 * 60);
    const lags = h.of('stats').map((s) => s.lag);
    assert.ok(Math.max(...lags) < 2.05, `at most ${Math.max(...lags)} s behind`);
    const share = h.stats().lostBlocks / (290 + 43 * 60);
    assert.ok(share > 0.25 && share < 0.4, `${(share * 100).toFixed(0)} % of the audio was dropped`);
  });

  test('however slow the engine is, it is never more than two seconds and one block behind', () => {
    for (const cost of [60, 250, 1000]) { // milliseconds for a block: up to forty times too slow
      const h = slowHost(() => cost);
      const seconds = h.feed(bursts([]), 0, 43 * 30) / RATE;
      const worst = Math.max(...h.of('stats').map((s) => s.lag));
      assert.ok(worst > 1.5 && worst <= 2 + cost / 1000, `${cost} ms per block: at most ${worst} s behind`);
      // It is given what it can do in the time, and no more: the rest is dropped.
      const can = seconds / (cost / 1000);
      const fed = h.profile().frames / 1024;
      assert.ok(fed > 0.9 * can && fed <= can + 2000 / cost + 1, `${cost} ms per block: fed ${fed} blocks, it can do ${can}`);
    }
  });

  test('a paused engine costs nothing and falls no further behind', () => {
    const h = slowHost(() => 35);
    let at = h.feed(bursts([]), 0, 100);
    const lag = h.stats().lag;
    assert.ok(lag > 1);
    h.host.handle({ type: 'pause' });
    at = h.feed(bursts([]), at, 100);
    assert.equal(h.stats().lag, 0, 'the audio it does not get is audio it is not behind on');
    assert.equal(h.stats().lostBlocks, 0);
  });
});

describe('engine host: a computer that sleeps, clocks that jump, and an engine that is too slow all the while', () => {
  const B = (1024 / RATE) * 1000; // milliseconds of audio in a block

  /**
   * The audio thread and the engine's thread on one clock that this function drives, in milliseconds that the machine has
   * been running. Block k is sent when its sound is over, at (k + 1) * B; it waits until the engine is done with the ones
   * before it, takes `between` to be handed over, which the host cannot measure, and costs the engine `cost(k)`.
   * The clocks the host reads can do more than the machine: `stops` are [at, ms]: the whole machine stands still for so long, and
   * all its clocks go on. `jumps` and `set` are the same for performance.now() alone and for Date alone.
   * `frames` is the size of a block, for which B then stands; `pause` is [from, to]: the player pauses before the one block and
   * resumes before the other. `held` are [at, ms] too: a busy page passes on what is sent in that time only at its end.
   */
  function world({ seconds, cost, between = 0, stops = [], jumps = [], set = [], frames = 1024, pause = [], held = [] }) {
    const B = (frames / RATE) * 1000;
    let time = 0;
    const sum = (list, at) => list.reduce((ms, [from, more]) => ms + (from < at ? more : 0), 0);
    const date = (at) => 1.7e12 + Math.floor(at + sum(stops, at) + sum(set, at)); // whole milliseconds, as Date has them
    const posted = []; // with `behind`: how long after the last sample of the block in hand it was, in milliseconds
    const fed = []; // { k, late }: the blocks the engine got, and how long after its last sample it was done with each
    let k = 0;
    let resets = 0;
    const engine = {
      latency: 0,
      process: (samples) => {
        time += cost(k);
        if (samples[0]) fed.push({ k, late: time - (k + 1) * B, at: time }); // not the zeros in place of a lost block
        return [];
      },
      setTarget: () => {}, setOptions: () => {}, getProfile: () => null,
      reset: () => resets++,
    };
    const host = createEngineHost({
      createEngine: () => engine, sampleRate: RATE, post: (m) => posted.push({ ...m, behind: time - (k + 1) * B }),
      now: () => time + sum(stops, time) + sum(jumps, time), date: () => date(time),
    });
    const samples = new Float32Array(frames).fill(0.01);
    const blocks = Math.floor((seconds * 1000) / B);
    for (k = 0; k < blocks; k++) {
      const sent = (k + 1) * B;
      time = Math.max(time, held.reduce((at, [from, ms]) => (at > from && at < from + ms ? from + ms : at), sent)) + between;
      if (k === pause[0]) host.handle({ type: 'pause' });
      if (k === pause[1]) host.handle({ type: 'resume' });
      host.handle({ type: 'audio', frame: k * frames, samples, sent: date(sent) });
    }
    const stats = posted.filter((m) => m.type === 'stats');
    const most = (list, of) => list.reduce((max, each, i) => Math.max(max, of(each, i)), 0);
    return {
      resets,
      deaf: most(fed, (each, i) => (i + 1 < fed.length ? fed[i + 1].at : time) - each.at), // the longest time without a block, to the end
      late: (from = 0, to = Infinity) => most(fed.filter((each) => each.k >= from && each.k < to), (each) => each.late),
      holes: fed.filter((each, i) => i > 0 && each.k - fed[i - 1].k > 1).length,
      lost: fed[fed.length - 1].k + 1 - fed.length, // up to the last block that was fed: the host counts a hole when it is over
      told: stats[stats.length - 1].lostBlocks,
      lag: most(stats, (s) => s.lag),
      unsaid: most(stats, (s) => s.behind / 1000 - s.lag), // seconds that the engine was further behind than the stats said
    };
  }
  const inside = (k, ms) => (k + 1) * B + ms; // so many milliseconds after block k was sent

  test('the computer sleeps while the engine is in the middle of a block: it hears the very next one', () => {
    for (const cost of [5, 20]) {
      for (const stop of [1000, 10000, 3600000]) {
        for (let k = 200; k < 212; k++) { // at any distance from the next stats
          const w = world({ seconds: 20, cost: () => cost, stops: [[inside(k, cost / 2), stop]] });
          const what = `${cost} ms a block, ${stop} ms of sleep in block ${k}`;
          assert.ok(w.deaf < 2 * B, `${what}: the engine got nothing for ${w.deaf} ms`);
          assert.deepEqual([w.lost, w.told, w.resets], [0, 0, 0], what);
          assert.equal(w.lag, 0, `${what}: nothing is said about an engine that cannot keep up`);
        }
      }
    }
  });

  test('a block that was on its way when the computer fell asleep is dropped as too old, and that is all', () => {
    // Block 200 takes 40 ms, so block 201 is waiting when everything stops.
    for (let k = 200; k < 212; k++) {
      const cost = (n) => (n === k ? 40 : 5);
      const w = world({ seconds: 20, cost, stops: [[inside(k, 30), 10000]] });
      assert.deepEqual([w.lost, w.told, w.resets], [1, 1, 0]);
      assert.ok(w.deaf < 3 * B, `the engine got nothing for ${w.deaf} ms`);
      assert.ok(w.lag < 0.1, `lag ${w.lag}`);
      const nap = world({ seconds: 20, cost, stops: [[inside(k, 30), 1500]] });
      assert.deepEqual([nap.lost, nap.told, nap.resets], [0, 0, 0], 'after less than two seconds not even that one');
    }
  });

  test('a stop between two blocks loses nothing, also when the next one is on its way already', () => {
    for (const cost of [5, 20]) {
      for (const stop of [1000, 10000, 3600000]) {
        const idle = world({ seconds: 20, cost: () => cost, stops: [[inside(200, cost + 1), stop]] });
        const waiting = world({ seconds: 20, cost: () => cost, between: 2, stops: [[inside(200, 1), stop]] });
        for (const w of [idle, waiting]) assert.deepEqual([w.lost, w.told, w.resets, w.lag], [0, 0, 0, 0], `${cost} ms, ${stop} ms`);
      }
    }
  });

  test('several stops in a row do not add up', () => {
    for (const stop of [900, 1900, 10000]) {
      const blocks = [200, 201, 202, 203, 205, 208, 212, 230, 231, 232, 300, 301];
      const w = world({ seconds: 20, cost: () => 20, stops: blocks.map((k) => [inside(k, 10), stop]) });
      assert.ok(w.deaf < 2 * B, `${blocks.length} stops of ${stop} ms: the engine got nothing for ${w.deaf} ms`);
      assert.deepEqual([w.lost, w.told, w.resets, w.lag], [0, 0, 0, 0]);
    }
    // The ScriptProcessorNode's blocks last four times as long: three calls in a row are all there is between two stats.
    for (let k = 50; k < 56; k++) {
      const stops = [k, k + 1, k + 2, k + 3].map((n) => [4 * inside(n, 0) + 10, 1500]);
      const w = world({ seconds: 20, frames: 4096, cost: () => 20, stops });
      assert.ok(w.deaf < 8 * B, `the engine got nothing for ${w.deaf} ms`);
      assert.deepEqual([w.lost, w.told, w.resets, w.lag], [0, 0, 0, 0], 'not one of them was late when the engine took it');
    }
  });

  test('the computer sleeps in the middle of a block, and the player pauses: no word of an engine that cannot keep up', () => {
    for (let k = 200; k < 212; k++) {
      const w = world({ seconds: 20, cost: () => 20, stops: [[inside(k, 10), 3600000]], pause: [k + 1, k + 200] });
      assert.equal(w.lag, 0);
      assert.deepEqual([w.told, w.resets], [0, 1], 'what a pause leaves out is not lost, and after one the engine starts afresh');
      assert.ok(w.deaf < 201 * B, 'after the pause it hears at once');
    }
  });

  test('one clock jumps an hour and the other does not: nobody goes deaf', () => {
    const HOUR = 3600000;
    for (const ms of [5, 20]) {
      for (let k = 200; k < 212; k++) {
        const at = inside(k, ms / 2);
        const [ahead, back] = [[[at, HOUR]], [[at, -HOUR]]];
        for (const clocks of [{ jumps: ahead }, { set: ahead }, { set: back }, { jumps: ahead, set: back }]) {
          const w = world({ seconds: 20, cost: () => ms, ...clocks });
          assert.deepEqual([w.lost, w.told, w.resets, w.lag], [0, 0, 0, 0], JSON.stringify(clocks));
        }
      }
    }
  });

  // How often a block is dropped by an engine that is `times` too slow: it falls 1.8 seconds behind, then as much is dropped.
  const holesIn = (seconds, times) => seconds / (1.8 * (1 / (times - 1) + 1));

  test('an engine that is too slow is never more than two seconds behind, however long it runs, and has no more holes than it must', () => {
    for (const times of [1.05, 1.5, 3, 20]) {
      // A tenth of a millisecond between two blocks is not in the sum of what they cost: after half an hour that makes eight seconds.
      const seconds = 1800;
      const w = world({ seconds, cost: () => times * B, between: 0.1 });
      const what = `${times} times too slow`;
      assert.ok(w.late() < 2000 + 2 * times * B + 300, `${what}: ${w.late()} ms behind`);
      assert.ok(w.late() > 1500, `${what}: ${w.late()} ms: it is not given up early`);
      const holes = holesIn(seconds, times);
      assert.ok(w.holes > 0.8 * holes && w.holes < 1.1 * holes + 1, `${what}: ${w.holes} holes, expected ${holes.toFixed(0)}`);
      assert.equal(w.told, w.lost, what);
      assert.ok(w.lag > 1.5 && w.lag <= 2 + (times * B) / 1000, `${what}: lag ${w.lag}`);
    }
  });

  test('an engine that needs about as long as the sound lasts: the moments between two blocks do not add up either', () => {
    // More than a millisecond for each block that the host cannot see: that alone is three seconds in every minute.
    for (const times of [0.97, 1, 1.02, 1.05, 1.15]) {
      const w = world({ seconds: 600, cost: () => times * B, between: 1.2 });
      const what = `${times} times as long as the sound`;
      assert.ok(w.late() < 2700, `${what}: ${w.late()} ms behind`);
      assert.ok(w.late() > 1500, `${what}: ${w.late()} ms: it is not given up early`);
      assert.ok(w.unsaid < 1, `${what}: ${w.unsaid} s further behind than the page was told`);
      assert.ok(w.lag > 1.5, `${what}: lag ${w.lag}`);
      assert.equal(w.told, w.lost, what);
    }
    const w = world({ seconds: 600, cost: () => 0.94 * B, between: 1.2 });
    assert.deepEqual([w.lost, w.told, w.resets, w.lag], [0, 0, 0, 0], 'one that is just fast enough loses nothing');
  });

  test('sound that a busy page passes on late, and all at once, says nothing about the engine', () => {
    for (const ms of [500, 1900, 4000, 8000]) {
      const w = world({ seconds: 60, cost: () => 0.2 * B, between: 0.1, held: [0, 15000, 30000, 45000].map((at) => [at, ms]) });
      assert.ok(w.late() > ms - B, 'it was late');
      assert.deepEqual([w.lost, w.told, w.resets, w.lag], [0, 0, 0, 0], `held up for ${ms} ms`);
    }
  });

  test('a pause that begins or ends among blocks that are dropped: what was dropped is counted, and the pause is not', () => {
    for (const [times, blocks] of [[1.5, 13], [3, 13], [1.5, 60]]) {
      for (let k = 300; k < 560; k += 7) { // more than once around: hardly behind, two seconds behind, dropping
        const w = world({ seconds: 40, cost: () => times * B, between: 0.1, pause: [k, k + blocks] });
        assert.equal(w.told, w.lost - blocks, `${times} times too slow, a pause of ${blocks} blocks from block ${k} on`);
      }
    }
  });

  test('an engine that is too slow, and the computer sleeps in the middle of a block: only what was waiting is dropped', () => {
    for (let k = 5; k < 400; k += 9) { // hardly behind, well behind, nearly two seconds behind, starting again
      const w = world({ seconds: 60, cost: () => 1.5 * B, between: 0.1, stops: [[inside(k, 10), 3600000]] });
      assert.ok(w.deaf < 5 * B, `asleep in block ${k}: the engine got nothing for ${w.deaf} ms`);
      assert.ok(w.late() < 2200, `asleep in block ${k}: ${w.late()} ms behind`);
      assert.ok(w.holes <= holesIn(60, 1.5) + 2, `asleep in block ${k}: ${w.holes} holes`);
      assert.equal(w.told, w.lost);
    }
  });

  test('an engine that is too slow, and somebody sets the clock: at worst it is once twice as late, then as before', () => {
    const at = 50 * 60 * 1000 + 777;
    const k = Math.floor(at / B);
    for (const hours of [1, -1]) {
      const w = world({ seconds: 6000, cost: () => 1.5 * B, between: 0.1, set: [[at, hours * 3600000]] });
      assert.ok(w.late(0, k - 200) < 2200, `${w.late(0, k - 200)} ms behind before`);
      assert.ok(w.late() < 4300, `${w.late()} ms behind while the old blocks last`);
      assert.ok(w.late(k + 600) < 2200, `${w.late(k + 600)} ms behind afterwards`);
      assert.ok(w.deaf < 5 * B, `the engine got nothing for ${w.deaf} ms`);
    }
  });
});

describe('engine host: the sound written down (the tape)', () => {
  /** How far a piece of the tape is off a signal at most, both beginning at context frame `from`. */
  const off = (sound, signal, from) => sound.reduce((most, value, i) => Math.max(most, Math.abs(value - signal(from + i))), 0);
  const start = (h) => h.host.handle({ type: 'tape', on: true });
  const end = (h) => h.host.handle({ type: 'tape', on: false });

  test('from on to off every block is written down and comes back in chunks of a second. Before and after, nothing', () => {
    const h = makeHost();
    const from = h.feed(tone, 7168, 20);
    assert.equal(h.of('tape').length, 0, 'off at first');
    start(h);
    let at = h.feed(tone, from, 40);
    start(h); // asked for twice, begun once
    at = h.feed(tone, at, 60);
    assert.equal(h.of('tape').length, 2, 'two seconds are over');
    end(h);
    const chunks = h.of('tape');
    assert.equal(chunks.length, 3, 'what was begun comes at once');
    h.feed(tone, at, 60);
    end(h);
    assert.equal(h.of('tape').length, 3);

    for (const chunk of chunks) assert.deepEqual(Object.keys(chunk).sort(), ['count', 'data', 'frame', 'peak', 'step', 'type']);
    assert.ok(chunks.every((chunk, i) => h.given[i] === chunk.data.buffer) && h.given.length === 3, 'the buffers are given away');
    const inside = soundOf(chunks, from + 600, at - 600); // the first and the last hundredth of a second come and go
    assert.ok(off(inside, tone, from + 600) < 1e-4, 'the sound, at the frames it came with');
    assert.ok(soundOf(chunks, 0, from).every((value) => value === 0));
    assert.ok(soundOf(chunks, at, at + 60000).every((value) => value === 0));
    // Once more: another tape.
    start(h);
    const next = h.feed(tone, at + 60 * 1024, 30);
    end(h);
    assert.equal(h.of('tape').length, 4);
    assert.ok(off(soundOf(h.of('tape'), next - 20000, next - 600), tone, next - 20000) < 1e-4);
  });

  test('a hole in the sound is a hole on the tape, however the engine bridges it; sound from the past lies where it says', () => {
    const h = makeHost();
    start(h);
    h.feed(tone, 0, 20);
    h.feed(tone, 24 * 1024, 20); // too short for the engine to notice
    h.feed(tone, 200 * 1024, 20);
    h.feed(tone, 100 * 1024, 20);
    end(h);
    // Each stretch without its first and last millisecond, for which the tape would need what is not there.
    const stretches = [0, 24, 200, 100].map((n) => [n * 1024 + 64, (n + 20) * 1024 - 64]);
    assert.deepEqual(h.of('tape').map(({ frame, count, step }) => [frame, frame + count * step]), stretches);
  });

  test('also while the engine is paused, while it gets nothing because it is too slow, and when it has failed for good', () => {
    const clock = { ms: 0 };
    const slow = (options) => {
      const engine = createStub(options);
      return { ...engine, process: (samples) => { clock.ms += 200; return engine.process(samples); } };
    };
    const broken = (options) => ({ ...createStub(options), process: () => { throw new Error('no'); } });
    const hosts = { paused: makeHost(), 'too slow': makeHost({ createEngine: slow, clock }), failed: makeHost({ createEngine: broken }) };
    hosts.paused.host.handle({ type: 'pause' });
    for (const [what, h] of Object.entries(hosts)) {
      start(h);
      const at = h.feed(tone, 0, 200);
      end(h);
      assert.ok(what === 'failed' ? h.of('error').pop().fatal : h.profile().frames < at / 2, 'the engine was not given all of it');
      assert.ok(off(soundOf(h.of('tape'), 600, at - 600), tone, 600) < 1e-4, `${what}: the sound is there without a hole`);
    }
  });

  test('the engine is given the same and says the same, to the bit, whether the sound is written down or not', () => {
    // Two chords as from a piano, a pause of the engine and a hole in the sound: this time for the real engine.
    const keys = [[0.3, [48, 64, 67]], [1.3, [53, 65, 69]]];
    const piano = (n) => keys.reduce((sum, [at, notes]) => {
      const t = n / RATE - at;
      if (t < 0) return sum;
      const partials = [1, 2, 3, 4, 5].map((k) => [k, 0.08 / k ** 1.5]);
      const string = (note) => partials.reduce((all, [k, size]) =>
        all + size * Math.exp(-t * k) * Math.sin(2 * Math.PI * 440 * 2 ** ((note - 69) / 12) * k * t), 0);
      return sum + Math.min(1, t / 0.003) * notes.reduce((all, note) => all + string(note), 0);
    }, (n % 7) * QUIET);
    const heard = [false, true].map((on) => {
      const h = makeHost({ createEngine: createRealEngine });
      h.host.handle({ type: 'target', target: { id: 1, notes: [48, 64, 67], held: [], then: [{ id: 2, notes: [53, 65, 69], held: [] }] } });
      h.host.handle({ type: 'tape', on });
      let at = h.feed(piano, 7168, 100);
      h.host.handle({ type: 'pause' });
      at = h.feed(piano, at, 10);
      h.host.handle({ type: 'resume' });
      h.feed(piano, at + 3 * 1024, 20);
      assert.equal(h.of('tape').length > 0, on);
      return h.posted.filter((m) => m.type !== 'tape');
    });
    const events = heard[0].filter((m) => m.type === 'events').flatMap((m) => m.events);
    assert.ok(events.filter((event) => event.type === 'match').length === 2 && events.length > 30, 'it hears both chords');
    assert.deepEqual(heard[1], heard[0]);
  });

  test('trouble with the tape ends the tape and nothing else. Asked for again, it begins again', () => {
    let full = false;
    const refuse = (m) => {
      if (full && m.type === 'tape') throw new RangeError('Array buffer allocation failed');
    };
    const h = makeHost({ refuse });
    h.host.handle({ type: 'target', target: targetFor(0) });
    start(h);
    const strikes = [30000, 80000, 130000];
    let at = h.feed(bursts(strikes), 0, 50);
    assert.equal(h.of('tape').length, 1);
    full = true;
    at = h.feed(bursts(strikes), at, 50);
    full = false;
    at = h.feed(bursts(strikes), at, 50);
    assert.equal(h.of('tape').length, 1, 'nothing more is written down');
    assert.deepEqual(h.events('match').map((m) => Math.round(m.onsetTime * RATE)), strikes, 'and every strike is heard');
    assert.deepEqual(h.of('error'), []);
    assert.equal(h.profile().frames, at);
    end(h);
    start(h);
    h.feed(tone, at, 50);
    assert.equal(h.of('tape').length, 2);
  });
});

// ------------------------------------------------------------- stand-ins for the browser

const turn = () => new Promise((resolve) => setImmediate(resolve));
/** Lets promises, message deliveries and module imports that are under way finish. */
async function settle(turns = 3) {
  for (let i = 0; i < turns; i++) await turn();
}
/** Waits, in real time, for something that depends on the disk (a module being imported). */
async function until(check, what = 'the condition') {
  const deadline = Date.now() + 20000;
  for (let i = 0; !check(); i++) {
    if (Date.now() > deadline) throw new Error(`${what} never came true`);
    await (i < 200 ? turn() : new Promise((resolve) => setTimeout(resolve, 2)));
  }
}

/** One end of a message channel: messages posted here arrive, in order and later, at the other end's onmessage. */
class FakePort {
  constructor() {
    this.other = null;
    this.listener = null;
    this.inbox = []; // as a real port: what arrives before anybody listens is kept
    this.closed = false;
    this.broken = false; // a test can make the line dead: messages vanish
    this.sent = [];
  }
  get onmessage() {
    return this.listener;
  }
  set onmessage(fn) {
    this.listener = fn;
    if (fn) for (const data of this.inbox.splice(0)) queueMicrotask(() => this.listener && this.listener({ data }));
  }
  postMessage(data) {
    this.sent.push(data);
    const to = this.other;
    queueMicrotask(() => {
      if (this.closed || this.broken || to.closed) return;
      if (to.listener) to.listener({ data });
      else to.inbox.push(data);
    });
  }
  close() {
    this.closed = true;
  }
}
function fakeChannel() {
  const port1 = new FakePort();
  const port2 = new FakePort();
  port1.other = port2;
  port2.other = port1;
  return { port1, port2 };
}

// capture-worklet.js runs in an AudioWorkletGlobalScope: give it one, and catch the class it registers.
let pendingPort = null;
let CaptureProcessor = null;
globalThis.AudioWorkletProcessor = class {
  constructor() {
    this.port = pendingPort;
  }
};
globalThis.registerProcessor = (name, processor) => {
  if (name === 'capture') CaptureProcessor = processor;
};
globalThis.sampleRate = RATE;
globalThis.currentFrame = 0;
await import('../capture-worklet.js');

/** A capture processor with the page's end of its port, as an AudioWorkletNode would make it. */
function makeProcessor(options) {
  const channel = fakeChannel();
  pendingPort = channel.port2;
  const processor = new CaptureProcessor(options); // listens on channel.port2
  return { processor, port: channel.port1 };
}

/**
 * A browser for mic.js: a clock, timers, a microphone, an audio graph that runs the real capture processor, and a
 * Worker that runs the real serveEngine(). Nothing moves until `run(ms)` is called.
 */
function makeBrowser(setup = {}) {
  const b = {
    ms: 0,
    timers: [],
    logs: [],
    contexts: [],
    workers: [],
    streams: [],
    asked: [], // the constraints of every getUserMedia call
    refuse: null, // an error for getUserMedia to reject with, or a function (callNumber) => error | null
    // true keeps getUserMedia pending, as while the browser asks the player; b.release() lets it go.
    // Or a function (callNumber) => boolean.
    hold: false,
    signal: bursts([]), // what every new stream carries: a function of the frame since the stream started
    // What track.getSettings() says, or a function (callNumber) => that
    settings: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: RATE, channelCount: 1 },
    label: 'Fake microphone',
    resume: 'ok', // what audioContext.resume() does: 'ok' | 'pending' (never settles) | 'rejects'
    worker: 'ok', // 'ok' | 'throws' | 'error-event' | 'mute' (never answers)
    // What becomes of the worklet's file: 'ok' | 'missing' (addModule rejects) | 'pending' (it never arrives, unless the
    // test says so: see b.late) | 'other' (something arrives, but it registers no capture processor).
    // Or a function (number of the address on that context, from 1) => one of these.
    worklet: 'ok',
    late: [], // for every 'pending' file: { arrive, fail }
    directLine: 'ok', // 'ok' | 'dead' (the port between worklet and Worker carries nothing) | 'throws' (it cannot be handed over)
    channels: [],
  };
  let ids = 0;

  class Track {
    constructor(stream) {
      this.kind = 'audio';
      this.label = b.label;
      this.readyState = 'live';
      this.enabled = true;
      this.muted = false;
      this.listeners = {};
      this.settings = { ...(typeof b.settings === 'function' ? b.settings(b.asked.length) : b.settings) };
      this.stream = stream;
    }
    getSettings() {
      return this.settings;
    }
    stop() {
      this.readyState = 'ended'; // as in a browser: no event for our own stop()
    }
    addEventListener(type, fn) {
      (this.listeners[type] = this.listeners[type] || []).push(fn);
    }
    /** The device went away: the browser ends the track and says so. */
    end() {
      this.readyState = 'ended';
      for (const fn of this.listeners.ended || []) fn({ type: 'ended' });
    }
    /** The system takes the microphone away for a while (a call, another app), or gives it back. */
    mute(on = true) {
      this.muted = on;
      for (const fn of this.listeners[on ? 'mute' : 'unmute'] || []) fn({ type: on ? 'mute' : 'unmute' });
    }
  }
  class Stream {
    constructor() {
      this.signal = b.signal;
      this.position = 0;
      this.track = new Track(this);
      b.streams.push(this);
    }
    getTracks() {
      return [this.track];
    }
    getAudioTracks() {
      return [this.track];
    }
  }
  class Node {
    constructor(ctx, kind) {
      this.ctx = ctx;
      this.kind = kind;
      this.to = new Set();
      ctx.nodes.push(this);
    }
    connect(node) {
      this.to.add(node);
      return node;
    }
    disconnect() {
      this.to.clear();
    }
  }
  class Context {
    constructor(options = {}) {
      if (setup.contextThrows) throw new Error('NotSupportedError: no audio hardware');
      this.sampleRate = options.sampleRate || setup.sampleRate || RATE;
      this.state = setup.contextStarts || 'suspended';
      this.frame = 0;
      this.since = b.ms; // the time at which frame 0 was, or would have been, rendered
      this.stalled = false; // a test can make it render nothing while it still says 'running'
      this.listeners = []; // of 'statechange'
      this.nodes = [];
      this.resumes = 0;
      this.closes = 0;
      this.destination = new Node(this, 'destination');
      this.captures = false; // the capture processor is registered
      // As Chromium: a context asks for an address once, and what became of it stays, be it a failure or a request that hangs.
      const modules = new Map();
      const load = (how) => new Promise((resolve, reject) => {
        const arrive = () => {
          this.captures = true;
          resolve();
        };
        const fail = () => reject(named('AbortError', 'Unable to load a worklet\'s module.'));
        if (how === 'ok') arrive();
        else if (how === 'missing') fail();
        else if (how === 'other') resolve();
        else b.late.push({ arrive, fail });
      });
      this.audioWorklet = {
        added: [], // the addresses, as they were asked for
        addModule: (url) => {
          this.audioWorklet.added.push(url);
          if (!modules.has(url)) modules.set(url, load(typeof b.worklet === 'function' ? b.worklet(modules.size + 1) : b.worklet));
          return modules.get(url);
        },
      };
      b.contexts.push(this);
    }
    get currentTime() {
      return this.frame / this.sampleRate;
    }
    addEventListener(type, fn) {
      if (type === 'statechange') this.listeners.push(fn);
    }
    removeEventListener(type, fn) {
      this.listeners = this.listeners.filter((listener) => listener !== fn);
    }
    /** The state changes and the context says so, as a browser does: a moment later. */
    become(state) {
      this.state = state;
      queueMicrotask(() => this.listeners.forEach((fn) => fn({ type: 'statechange' })));
    }
    resume() {
      this.resumes++;
      const refused = Object.assign(new Error('cannot resume'), { name: 'InvalidStateError' });
      if (this.state === 'closed' || b.resume === 'rejects') return Promise.reject(refused);
      if (b.resume === 'pending') return new Promise(() => {});
      if (this.state !== 'running') this.become('running');
      return Promise.resolve();
    }
    /** The context's clock jumps ahead, as Chromium's does when it drops render quanta. */
    skip(frames) {
      this.frame += frames;
      this.since -= (frames / this.sampleRate) * 1000;
    }
    suspend() {
      this.become('suspended');
      return Promise.resolve();
    }
    close() {
      this.closes++;
      this.state = 'closed';
      return Promise.resolve();
    }
    createMediaStreamSource(stream) {
      if (setup.sourceThrows) throw Object.assign(new Error('no source for this stream'), { name: 'InvalidStateError' });
      const node = new Node(this, 'source'); // Chromium makes one even on a closed context
      node.stream = stream;
      return node;
    }
    createGain() {
      const node = new Node(this, 'gain');
      node.gain = { value: 1 };
      return node;
    }
    createScriptProcessor(size, inputs) {
      if (setup.noScriptProcessor) throw new Error('createScriptProcessor is gone');
      const node = new Node(this, 'script');
      // channels: the event's inputBuffer. As in a browser it is the node's own, written over by the next buffer.
      Object.assign(node, { size, inputs, buffer: new Float32Array(size), fill: 0, count: 0, onaudioprocess: null });
      node.channels = [new Float32Array(size), new Float32Array(size)];
      return node;
    }
    /** The samples a source delivers for the next `n` frames: one array per channel. */
    read(source, n) {
      const stream = source.stream;
      const live = stream.track.readyState === 'live' && stream.track.enabled && !stream.track.muted;
      const x = new Float32Array(n);
      if (stream.startFrame === undefined) stream.startFrame = this.frame; // sample n of the stream enters the context at startFrame + n
      if (live) for (let i = 0; i < n; i++) x[i] = stream.signal(stream.position + i);
      stream.position += n; // the device plays on whether anybody listens or not
      return live || !setup.endedTrackHasNoChannels ? [x] : [];
    }
    /** Renders one quantum of 128 frames, as the audio thread would. */
    quantum() {
      const full = []; // ScriptProcessorNode buffers that this quantum completes
      for (const node of this.nodes) {
        if (node.kind !== 'capture' && node.kind !== 'script') continue;
        const source = this.nodes.find((n) => n.kind === 'source' && n.to.has(node));
        const input = source ? this.read(source, 128) : [];
        if (node.kind === 'capture') {
          if (node.retired) continue;
          globalThis.currentFrame = this.frame;
          globalThis.sampleRate = this.sampleRate;
          if (!node.processor.process([input], [[new Float32Array(128)]])) node.retired = true;
        } else if (node.onaudioprocess && [...node.to].some((gain) => gain.to.has(this.destination))) {
          node.buffer.set(input[0] || new Float32Array(128), node.fill);
          node.fill += 128;
          if (node.fill === node.size) {
            node.fill = 0;
            // Two channels, as mic.js asks for; one of them carries nothing.
            const dead = setup.scriptDeadChannel || 0;
            node.channels[dead].fill(0);
            node.channels[1 - dead].set(node.buffer);
            // playbackTime runs two buffers ahead of the buffer's first frame; a test can make it jitter.
            const jitter = setup.scriptJitter ? setup.scriptJitter(node.count) : 0;
            node.count++;
            const playbackTime = (this.frame + 128 + node.size + jitter) / this.sampleRate;
            const event = { playbackTime, inputBuffer: { numberOfChannels: 2, getChannelData: (c) => node.channels[c] } };
            full.push(() => node.onaudioprocess && node.onaudioprocess(event));
          }
        }
      }
      this.frame += 128;
      // The page hears of a buffer after it was recorded, or later still while it is busy.
      for (const deliver of full) {
        if (b.pageBusy) b.queued.push(deliver);
        else deliver();
      }
    }
  }
  class WorkletNode extends Node {
    constructor(ctx, name, options) {
      if (!ctx.captures) throw named('InvalidStateError', `The node name '${name}' is not defined in AudioWorkletGlobalScope.`);
      super(ctx, name);
      const made = makeProcessor(options);
      this.processor = made.processor;
      this.port = made.port;
      this.options = options;
      this.onprocessorerror = null;
      if (setup.processorDies) queueMicrotask(() => this.crash());
      if (setup.signsHeldUp) this.port.other.broken = true; // what the processor says to the page does not arrive
      if (b.directLine === 'throws') {
        const post = this.port.postMessage.bind(this.port);
        this.port.postMessage = (data) => {
          if (data.port) throw Object.assign(new Error('MessagePort object could not be cloned.'), { name: 'DataCloneError' });
          post(data);
        };
      }
    }
    /** The processor throws: the browser retires it and tells the node. */
    crash() {
      this.retired = true;
      if (this.onprocessorerror) this.onprocessorerror({ type: 'processorerror' });
    }
  }
  class FakeWorker {
    constructor(url, options) {
      this.url = url;
      this.options = options;
      this.terminated = false;
      this.onmessage = null;
      this.onerror = null;
      this.received = [];
      if (b.worker === 'throws') throw Object.assign(new Error('Failed to construct Worker'), { name: 'SecurityError' });
      b.workers.push(this);
      this.stuck = false; // a test can make the Worker hang: it hears nothing and says nothing
      const deliver = (data) => !this.terminated && this.onmessage && this.onmessage({ data });
      // What a Worker says to a page that is frozen or busy waits until the page has time again.
      const toPage = (data) => queueMicrotask(() => {
        if (this.terminated || this.stuck) return;
        if (b.frozen || b.pageBusy) b.queued.push(() => deliver(data));
        else deliver(data);
      });
      this.scope = { onmessage: null, postMessage: (message, transfer = []) => toPage(structuredClone(message, { transfer })) };
      const broken = { message: 'Uncaught SyntaxError: Unexpected token export' };
      if (b.worker === 'error-event') queueMicrotask(() => this.onerror && this.onerror(broken));
      else if (b.worker === 'ok') serveEngine(this.scope);
    }
    postMessage(message, transfer = []) {
      // As in a browser: what is sent is copied, or this throws; samples that are transferred are gone from the sender's hands.
      const { samples, port, ...rest } = message;
      const data = structuredClone(rest);
      if (samples) data.samples = structuredClone(samples, { transfer });
      if (port) data.port = port;
      if (!this.terminated) this.received.push(data);
      queueMicrotask(() => !this.terminated && !this.stuck && this.scope.onmessage && this.scope.onmessage({ data }));
    }
    terminate() {
      this.terminated = true;
    }
  }

  b.queued = []; // audioprocess events and messages from the Worker, waiting for a busy or frozen page
  b.pageBusy = false;
  b.frozen = false;
  b.env = {
    isSecureContext: true,
    performance: { now: () => b.ms },
    console: {
      info: (...words) => b.logs.push(words.join(' ')),
      warn: (...words) => b.logs.push(words.join(' ')),
      error: (...words) => b.logs.push(`ERROR ${words.join(' ')}`),
    },
    setTimeout: (fn, ms) => b.timers.push({ id: ++ids, at: b.ms + ms, fn }) && ids,
    clearTimeout: (id) => (b.timers = b.timers.filter((t) => t.id !== id)),
    setInterval: (fn, ms) => b.timers.push({ id: ++ids, at: b.ms + ms, fn, every: ms }) && ids,
    clearInterval: (id) => (b.timers = b.timers.filter((t) => t.id !== id)),
    document: {
      visibilityState: 'visible',
      listeners: {},
      addEventListener(type, fn) {
        (this.listeners[type] = this.listeners[type] || []).push(fn);
      },
      removeEventListener(type, fn) {
        this.listeners[type] = (this.listeners[type] || []).filter((listener) => listener !== fn);
      },
    },
    location: undefined,
    top: undefined,
    self: undefined,
    navigator: {
      mediaDevices: {
        getUserMedia: async (constraints) => {
          b.asked.push(constraints);
          const held = typeof b.hold === 'function' ? b.hold(b.asked.length) : b.hold;
          if (held) await new Promise((resolve) => (b.release = resolve));
          const error = typeof b.refuse === 'function' ? b.refuse(b.asked.length) : b.refuse;
          if (error) throw error;
          return new Stream();
        },
      },
    },
    AudioContext: Context,
    AudioWorkletNode: WorkletNode,
    Worker: FakeWorker,
    MessageChannel: class {
      constructor() {
        Object.assign(this, fakeChannel());
        if (b.directLine === 'dead') this.port1.broken = this.port2.broken = true;
        b.channels.push(this);
      }
    },
    ...setup.env,
  };

  /** Lets `ms` milliseconds pass: audio is rendered, messages are delivered and timers fire, 10 ms at a time. */
  b.run = async (ms) => {
    for (let t = 0; t < ms; t += 10) {
      b.ms += 10;
      if (b.frozen) {
        for (const ctx of b.contexts) ctx.since += 10; // the whole page is stopped, its audio too; only the time goes by
        continue;
      }
      for (const ctx of b.contexts) {
        const renders = ctx.state === 'running' && !ctx.stalled;
        while (renders && ctx.frame < Math.floor(((b.ms - ctx.since) / 1000) * ctx.sampleRate)) ctx.quantum();
        if (!renders) ctx.since = b.ms - (ctx.frame / ctx.sampleRate) * 1000; // a stopped clock does not catch up
      }
      await settle(1);
      // A busy page runs neither timers nor handlers. Here the timers, the audioprocess events and the Worker's
      // messages wait; when the page is free again the timers come first, which is the order that hurts.
      if (b.pageBusy) continue;
      for (const timer of b.timers.filter((x) => x.at <= b.ms).sort((x, y) => x.at - y.at)) {
        if (!b.timers.includes(timer)) continue;
        if (timer.every) timer.at += timer.every;
        else b.timers = b.timers.filter((x) => x !== timer);
        timer.fn();
      }
      for (const fn of b.queued.splice(0)) fn();
      await settle(1);
    }
  };
  /** The document tells its listeners something, as Chromium says 'resume' to a page that was frozen. */
  b.documentEvent = (type) => (b.env.document.listeners[type] || []).forEach((fn) => fn({ type }));
  return b;
}

/**
 * A microphone input in a stand-in browser, with its states and events written down. As a page would, it answers
 * every match by setting the next target.
 * `options` are createMicInput()'s, or a function of the browser that returns them.
 */
function makeMic(setup = {}, options = {}) {
  const b = makeBrowser(setup);
  const states = [];
  const events = [];
  const mic = createMicInput({
    onState: (s) => states.push(s),
    onEvent: (e) => {
      events.push({ ...e, at: mic.audioContext.currentTime });
      if (e.type === 'match') mic.setTarget(targetFor(e.id + 1));
    },
    urls: { engine: STUB_URL },
    env: b.env,
    ...(typeof options === 'function' ? options(b) : options),
  });
  const statuses = () => states.map((s) => s.status).filter((x, i, all) => i === 0 || all[i - 1] !== x);
  const matches = () => events.filter((e) => e.type === 'match');
  /** What the stub engine reports about itself. */
  const profile = async () => {
    const asked = mic.getProfile();
    await settle();
    return (await asked).stub;
  };
  /** start(), and time going by until it has finished or `ms` have passed. */
  const start = async (ms = 1000) => {
    let state = null;
    mic.start().then((reached) => (state = reached));
    await settle(20); // the Worker imports the engine
    for (let t = 0; t < ms && !state; t += 50) await b.run(50);
    await until(() => state, 'the end of start()');
    return state;
  };
  /** The context time at which sample `n` of the stream in use enters the context. */
  const timeOf = (n, stream = b.streams[b.streams.length - 1]) => (stream.startFrame + n) / b.contexts[0].sampleRate;
  return { b, mic, states, events, statuses, matches, profile, start, timeOf };
}

// ------------------------------------------------------------- the capture processor

describe('capture processor', () => {
  /** Runs process() for `quanta` quanta of `signal`, starting at context frame `from`. */
  function render(processor, signal, from, quanta, { channels = 1, size = 128 } = {}) {
    let all = true;
    for (let q = 0; q < quanta; q++) {
      globalThis.currentFrame = from + q * size;
      const start = from + q * size;
      const one = (c) => Float32Array.from({ length: size }, (_x, i) => (Array.isArray(signal) ? signal[c] : signal)(start + i));
      const input = Array.from({ length: channels }, (_, c) => one(c));
      all = processor.process([input], [[new Float32Array(size)]]) && all;
    }
    return all;
  }
  const audio = (port) => port.other.sent.filter((m) => m.type === 'audio');

  test('posts nothing before it is told where to', () => {
    const { processor, port } = makeProcessor();
    assert.equal(render(processor, ramp, 0, 20), true);
    assert.deepEqual(port.other.sent, []);
  });

  test('collects quanta into blocks of 1024 frames stamped with the frame they start at', () => {
    const { processor, port } = makeProcessor();
    processor.command({ type: 'start', direct: false });
    assert.equal(render(processor, ramp, 7168, 8 * 5 + 3), true);
    const blocks = audio(port);
    assert.deepEqual(blocks.map((m) => m.frame), [7168, 8192, 9216, 10240, 11264]);
    for (const m of blocks) {
      assert.ok(m.samples instanceof Float32Array);
      assert.equal(m.samples.length, 1024);
      assert.deepEqual(Array.from(m.samples), Array.from(block(ramp, m.frame)));
    }
    // Every block has its own buffer: the last one is gone with its message.
    assert.equal(new Set(blocks.map((m) => m.samples.buffer)).size, 5);
  });

  test('a block size that the quantum does not divide still gives exact stamps', () => {
    const { processor, port } = makeProcessor({ processorOptions: { blockFrames: 1000 } });
    processor.command({ type: 'start', direct: false });
    render(processor, ramp, 0, 40);
    const blocks = audio(port);
    assert.deepEqual(blocks.map((m) => m.frame), [0, 1000, 2000, 3000, 4000]);
    for (const m of blocks) assert.deepEqual(Array.from(m.samples), Array.from(block(ramp, m.frame, 1000)));
  });

  test('reads the quantum size instead of assuming 128', () => {
    const { processor, port } = makeProcessor();
    processor.command({ type: 'start', direct: false });
    render(processor, ramp, 0, 10, { size: 256 });
    const blocks = audio(port);
    assert.deepEqual(blocks.map((m) => m.frame), [0, 1024]);
    assert.deepEqual(Array.from(blocks[1].samples), Array.from(block(ramp, 1024)));
  });

  test('when the context clock jumps, the half block is dropped and the stamps show the jump', () => {
    const { processor, port } = makeProcessor();
    processor.command({ type: 'start', direct: false });
    render(processor, ramp, 0, 8 + 3); // one block and three quanta
    render(processor, ramp, 5000, 8); // the clock jumped
    render(processor, ramp, 5000 + 1024, 8);
    assert.deepEqual(audio(port).map((m) => m.frame), [0, 5000, 6024]);
    assert.deepEqual(Array.from(audio(port)[1].samples), Array.from(block(ramp, 5000)));
  });

  test('one channel, never a mix: the dead side of a stereo input is not used and does not halve the level', () => {
    const tone = (n) => 0.5 * Math.sin((2 * Math.PI * 441 * n) / RATE);
    for (const [signals, name] of [[[tone, () => 0], 'left only'], [[() => 0, tone], 'right only']]) {
      const { processor, port } = makeProcessor();
      processor.command({ type: 'start', direct: false });
      render(processor, signals, 0, 80, { channels: 2 });
      const blocks = audio(port);
      for (const m of blocks) assert.deepEqual(Array.from(m.samples), Array.from(block(tone, m.frame)), `${name}, block at ${m.frame}`);
    }
  });

  test('two live channels: the first one is used throughout, unmixed', () => {
    const left = (n) => 0.5 * Math.sin((2 * Math.PI * 441 * n) / RATE);
    const right = (n) => 0.1 * Math.sin((2 * Math.PI * 660 * n) / RATE); // 14 dB quieter: alive
    const { processor, port } = makeProcessor();
    processor.command({ type: 'start', direct: false });
    render(processor, [left, right], 0, 160, { channels: 2 });
    for (const m of audio(port)) assert.deepEqual(Array.from(m.samples), Array.from(block(left, m.frame)));
  });

  test('two live channels, the second one louder: still the first, a channel is only left when it is dead', () => {
    const left = (n) => 0.05 * Math.sin((2 * Math.PI * 441 * n) / RATE); // 20 dB quieter than the other: alive
    const right = (n) => 0.5 * Math.sin((2 * Math.PI * 660 * n) / RATE);
    const { processor, port } = makeProcessor();
    processor.command({ type: 'start', direct: false });
    render(processor, [left, right], 0, 160, { channels: 2 });
    assert.equal(audio(port).length, 20);
    for (const m of audio(port)) assert.deepEqual(Array.from(m.samples), Array.from(block(left, m.frame)));
  });

  test('a channel that dies is left for the one that lives', () => {
    const tone = (n) => 0.5 * Math.sin((2 * Math.PI * 441 * n) / RATE);
    const dies = (n) => (n < 20000 ? tone(n) : 0);
    const { processor, port } = makeProcessor();
    processor.command({ type: 'start', direct: false });
    render(processor, [dies, tone], 0, 8 * 80, { channels: 2 });
    const late = audio(port).filter((m) => m.frame > 20000 + 0.6 * RATE);
    assert.ok(late.length > 10);
    for (const m of late) assert.deepEqual(Array.from(m.samples), Array.from(block(tone, m.frame)));
  });

  test('a channel that dies is left within six tenths of a second, at any sample rate and any size of quantum', () => {
    // More than a second of zeros would count as a dead microphone and cost the player a new stream.
    try {
      for (const [rate, size] of [[16000, 128], [8000, 128], [44100, 128], [96000, 128], [48000, 1024]]) {
        globalThis.sampleRate = rate;
        const tone = (n) => 0.5 * Math.sin((2 * Math.PI * 441 * n) / rate);
        const dies = (n) => (n < rate ? tone(n) : 0); // after a second
        const { processor, port } = makeProcessor();
        processor.command({ type: 'start', direct: false });
        render(processor, [dies, tone], 0, Math.ceil((4 * rate) / size), { channels: 2, size });
        const late = audio(port).filter((m) => m.frame > 1.6 * rate);
        assert.ok(late.length >= 15, `${late.length} blocks at ${rate} Hz`);
        for (const m of late) assert.deepEqual(Array.from(m.samples), Array.from(block(tone, m.frame)), `at ${rate} Hz, quanta of ${size}`);
        const early = audio(port).filter((m) => m.frame + 1024 <= rate);
        for (const m of early) assert.deepEqual(Array.from(m.samples), Array.from(block(dies, m.frame)), 'not left while it lives');
      }
    } finally {
      globalThis.sampleRate = RATE;
    }
  });

  test('an input without channels (a microphone that delivers nothing) gives exact zeros, and process() stays true', () => {
    const { processor, port } = makeProcessor();
    processor.command({ type: 'start', direct: false });
    let alive = true;
    for (let q = 0; q < 16; q++) {
      globalThis.currentFrame = q * 128;
      alive = processor.process([[]], [[new Float32Array(128)]]) && alive;
    }
    assert.equal(alive, true);
    assert.equal(audio(port).length, 2);
    assert.ok(audio(port).every((m) => m.samples.every((v) => v === 0)));
    assert.equal(processor.process([], [[new Float32Array(128)]]), true, 'not even an input');
  });

  test('no input right after the clock jumped: zeros, not what was left of the dropped block', () => {
    const { processor, port } = makeProcessor();
    processor.command({ type: 'start', direct: false });
    render(processor, () => 0.5, 0, 5); // five quanta of sound in a block that is then dropped
    for (let q = 0; q < 8; q++) {
      globalThis.currentFrame = 9000 + q * 128;
      processor.process([[]], [[new Float32Array(128)]]);
    }
    const [m] = audio(port);
    assert.equal(m.frame, 9000);
    assert.ok(m.samples.every((v) => v === 0));
  });

  test('with a direct line: hello through it, then the blocks, and a sign of life for the page four times a second', async () => {
    const { processor, port } = makeProcessor();
    const line = fakeChannel();
    const heard = [];
    line.port2.onmessage = (e) => heard.push(e.data);
    processor.command({ type: 'port', port: line.port1 });
    await settle();
    assert.deepEqual(heard, [{ type: 'hello' }]);
    processor.command({ type: 'start', direct: true });
    render(processor, ramp, 0, 8 * 43); // a second
    await settle();
    assert.equal(heard.filter((m) => m.type === 'audio').length, 43);
    assert.deepEqual(audio(port), [], 'no audio for the page');
    const alive = port.other.sent.filter((m) => m.type === 'alive');
    assert.equal(alive.length, 4);
    assert.equal(alive[0].frame, 0);
    assert.ok(alive.every((m, i) => i === 0 || m.frame - alive[i - 1].frame >= RATE / 4));
  });

  test('without a port, start with direct: true still delivers through the node', () => {
    const { processor, port } = makeProcessor();
    processor.command({ type: 'start', direct: true });
    render(processor, ramp, 0, 8);
    assert.equal(audio(port).length, 1);
    assert.equal(port.other.sent.filter((m) => m.type === 'alive').length, 0);
  });

  test('stop: nothing more is posted, the direct line is closed, and the processor may be retired', () => {
    const { processor, port } = makeProcessor();
    const line = fakeChannel();
    processor.command({ type: 'port', port: line.port1 });
    processor.command({ type: 'start', direct: true });
    render(processor, ramp, 0, 16);
    const sent = line.port1.sent.length;
    processor.command({ type: 'stop' });
    assert.equal(render(processor, ramp, 16 * 128, 16), false);
    assert.equal(line.port1.sent.length, sent);
    assert.equal(line.port1.closed, true);
    assert.deepEqual(audio(port), []);
  });

  test('every block says when it was sent, on the one clock that the audio thread has', (t) => {
    let date = 1.7e12;
    t.mock.method(Date, 'now', () => date);
    const { processor, port } = makeProcessor();
    processor.command({ type: 'start', direct: false });
    render(processor, ramp, 0, 15); // one block and seven quanta of the next
    date += 5000; // the computer slept
    render(processor, ramp, 15 * 128, 1);
    assert.deepEqual(audio(port).map((m) => m.sent), [1.7e12, 1.7e12 + 5000], 'the moment it goes out, not the one it began');
  });

  test('the file may come twice in one context, under two addresses: the first processor stays, and nothing throws', async () => {
    const code = readFileSync(new URL('../capture-worklet.js', import.meta.url), 'utf8');
    const evaluate = (address) => import(moduleUrl(`${code}\n// ${address}`)); // once for every address, as a worklet does
    const real = globalThis.registerProcessor;
    const names = new Map();
    let calls = 0;
    globalThis.registerProcessor = (name, processor) => {
      calls += 1;
      if (names.has(name)) throw named('NotSupportedError', `An AudioWorkletProcessor with name "${name}" is already registered.`);
      names.set(name, processor);
    };
    try {
      await evaluate('capture-worklet.js');
      const first = names.get('capture');
      assert.equal(typeof first, 'function');
      await evaluate('capture-worklet.js?retry=1');
      assert.equal(calls, 2);
      assert.equal(names.get('capture'), first);
      globalThis.registerProcessor = () => {
        throw new TypeError('no such thing');
      };
      await assert.rejects(evaluate('capture-worklet.js?retry=2'), TypeError, 'any other exception is not hidden');
    } finally {
      globalThis.registerProcessor = real;
    }
  });

  test('messages reach the processor through its port', async () => {
    const { processor, port } = makeProcessor();
    port.postMessage({ type: 'start', direct: false });
    await settle();
    render(processor, ramp, 0, 8);
    assert.equal(audio(port).length, 1);
  });
});

// ------------------------------------------------------------- the Worker's side

describe('serveEngine', () => {
  function makeScope() {
    const out = [];
    const transfers = []; // what went with each of them
    const scope = { onmessage: null, postMessage: (m, transfer) => out.push(m) && transfers.push(transfer) };
    serveEngine(scope);
    const send = (data) => scope.onmessage({ data });
    return { scope, out, transfers, send, of: (type) => out.filter((m) => m.type === type) };
  }

  test('init loads the engine and answers ready with its latency', async () => {
    const s = makeScope();
    const loaded = s.send({ type: 'init', sampleRate: 48000, engineUrl: STUB_URL, engineOptions: { octaveTolerant: true } });
    assert.deepEqual(s.out, [{ type: 'loading' }], 'said at once, before the engine is fetched: this file runs');
    await loaded;
    assert.deepEqual(s.out, [{ type: 'loading' }, { type: 'ready', latency: 0.03 }]);
    s.send({ type: 'profile', requestId: 1 });
    const { stub } = s.of('profile')[0].profile;
    assert.equal(stub.sampleRate, 48000);
    assert.equal(stub.octaveTolerant, true);
  });

  test('audio in, events out', async () => {
    const s = makeScope();
    await s.send({ type: 'init', sampleRate: RATE, engineUrl: STUB_URL });
    s.send({ type: 'target', target: targetFor(0) });
    for (let i = 0; i < 10; i++) s.send({ type: 'audio', frame: 2048 + i * 1024, samples: block(bursts([5000]), 2048 + i * 1024) });
    const batch = s.of('events').find((m) => m.events.some((e) => e.type === 'match'));
    assert.equal(batch.frame0, 2048);
    const match = batch.events.find((e) => e.type === 'match');
    assert.ok(Math.abs(match.onsetTime - (5000 - 2048) / RATE) < 1e-9, 'as the engine made it: on the engine clock');
    assert.ok(s.of('stats').length >= 1);
  });

  test('the tape: what is written down goes out with its buffer, which is not copied', async () => {
    const s = makeScope();
    await s.send({ type: 'init', sampleRate: RATE, engineUrl: STUB_URL });
    s.send({ type: 'tape', on: true });
    for (let i = 0; i < 60; i++) s.send({ type: 'audio', frame: i * 1024, samples: block(tone, i * 1024) });
    s.send({ type: 'tape', on: false });
    const chunks = s.of('tape');
    assert.deepEqual(chunks.map((chunk) => chunk.frame), [64, 64 + 2 * 22048]);
    s.out.forEach((message, i) => assert.deepEqual(s.transfers[i] || [], message.type === 'tape' ? [message.data.buffer] : []));
  });

  test('what arrives while the engine loads is kept and handled after ready, in order', async () => {
    const s = makeScope();
    const loading = s.send({ type: 'init', sampleRate: RATE, engineUrl: STUB_URL });
    s.send({ type: 'target', target: targetFor(1) });
    s.send({ type: 'target', target: targetFor(2) });
    s.send({ type: 'profile', requestId: 5 });
    assert.deepEqual(s.out, [{ type: 'loading' }]);
    await loading;
    assert.deepEqual(s.out.map((m) => m.type), ['loading', 'ready', 'profile']);
    assert.equal(s.of('profile')[0].profile.stub.target, 2);
    assert.equal(s.of('profile')[0].profile.stub.targets, 2);
  });

  test('a port in init is listened to: hello is answered with direct, audio is fed', async () => {
    const s = makeScope();
    const line = fakeChannel();
    line.port1.postMessage({ type: 'hello' }); // sent before the engine is ready: a port keeps it
    await s.send({ type: 'init', sampleRate: RATE, engineUrl: STUB_URL, port: line.port2 });
    await settle();
    assert.deepEqual(s.out.map((m) => m.type), ['loading', 'ready', 'direct']);
    line.port1.postMessage({ type: 'audio', frame: 0, samples: block(bursts([]), 0) });
    await settle();
    assert.equal(s.of('stats').length, 1);
  });

  test('an engine file that cannot be loaded: a fatal error instead of ready', async () => {
    const s = makeScope();
    await s.send({ type: 'init', sampleRate: RATE, engineUrl: new URL('./fixtures/no-such-engine.js', import.meta.url).href });
    assert.equal(s.out.length, 2);
    assert.deepEqual({ ...s.out[1], message: '' }, { type: 'error', code: 'engine-load', message: '', count: 1, fatal: true });
    assert.match(s.out[1].message, /no-such-engine/);
  });

  test('an engine that throws when created: the same', async () => {
    const s = makeScope();
    await s.send({ type: 'init', sampleRate: RATE, engineUrl: STUB_URL, engineOptions: { profile: { stub: { throwAtCreate: true } } } });
    assert.equal(s.out[1].type, 'error');
    assert.equal(s.out[1].fatal, true);
    assert.match(s.out[1].message, /told to throw at creation/);
  });

  test('a module without createEngine, and one whose createEngine() returns nothing: the same', async () => {
    for (const engineUrl of [new URL('./pw.mjs', import.meta.url).href, NO_ENGINE_URL]) {
      const s = makeScope();
      await s.send({ type: 'init', sampleRate: RATE, engineUrl });
      assert.deepEqual(s.out.map((m) => m.type), ['loading', 'error']);
      assert.equal(s.out[1].code, 'engine-load');
      assert.equal(s.out[1].fatal, true);
    }
  });
});

// ------------------------------------------------------------- mic.js as a whole, in the stand-in browser

const IDLE = {
  status: 'idle', error: null, warnings: [], path: '', sampleRate: 0, deviceId: '', deviceLabel: '', processing: null,
  level: -120, silent: false, lostBlocks: 0, latency: 0, cpu: 0,
};
const RAW = { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, voiceIsolation: false } };
const named = (name, message = 'because') => Object.assign(new Error(message), { name });
const warningCodes = (state) => state.warnings.map((w) => w.code);
const allReleased = (b) => b.streams.every((stream) => stream.track.readyState === 'ended') && b.workers.every((w) => w.terminated);
const SENTENCE = /^[A-Z][^<>{}]*[.]$/;

describe('mic: start, stop, start again', () => {
  test('start() asks for the microphone and wakes the context before it first waits, then reaches listening', async () => {
    const m = makeMic();
    assert.deepEqual(m.mic.state, IDLE);
    assert.equal(m.mic.audioContext, null);
    assert.equal(m.b.asked.length + m.b.contexts.length + m.b.workers.length, 0, 'nothing is asked of the browser before start()');
    const started = m.mic.start();
    // Still inside the tap: a browser gives neither a microphone nor a running context to code that waited first.
    assert.deepEqual(m.b.asked, [RAW]);
    assert.equal(m.b.contexts.length, 1);
    assert.equal(m.b.contexts[0].resumes, 1);
    assert.equal(m.mic.state.status, 'starting');
    assert.equal(m.mic.audioContext, m.b.contexts[0]);
    await settle(20);
    await m.b.run(300);
    const state = await started;
    assert.equal(state, m.states.find((reached) => reached.status === 'listening'), 'start() resolves with the state it reached');
    assert.ok(Object.isFrozen(state) && Object.isFrozen(state.warnings) && Object.isFrozen(state.processing));
    assert.ok(state.cpu >= 0 && state.cpu < 1);
    assert.deepEqual({ ...state, cpu: 0 }, {
      status: 'listening', error: null, warnings: [], path: 'worklet-worker', sampleRate: RATE, deviceId: '',
      deviceLabel: 'Fake microphone', processing: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      level: -120, silent: false, lostBlocks: 0, latency: 0.03, cpu: 0,
    });
    assert.deepEqual(m.statuses(), ['starting', 'listening']);
    assert.equal(m.b.workers.length, 1);
    assert.match(m.b.workers[0].url, /\/piano\/engine-worker\.js$/);
    assert.deepEqual(m.b.workers[0].options, { type: 'module' });
    assert.match(m.b.contexts[0].audioWorklet.added[0], /\/piano\/capture-worklet\.js$/);
    assert.ok(m.b.logs.some((line) => line.startsWith('[mic] status listening')), 'the console tells the story');
  });

  test('the engine file is engine.js next to mic.js unless a test names another', async () => {
    const m = makeMic({}, { urls: {} });
    m.mic.start();
    await settle(5);
    const init = m.b.workers[0].received[0];
    assert.equal(init.type, 'init');
    assert.equal(init.engineUrl, new URL('../engine.js', import.meta.url).href);
    assert.equal(init.sampleRate, RATE);
    m.mic.stop();
  });

  test('nothing is ever connected to the speakers, and the level follows the engine', async () => {
    const m = makeMic();
    await m.start();
    await m.b.run(500);
    const ctx = m.b.contexts[0];
    assert.ok(ctx.nodes.every((node) => !node.to.has(ctx.destination)));
    const capture = ctx.nodes.find((node) => node.kind === 'capture');
    assert.equal(capture.to.size, 0);
    assert.equal(m.mic.state.level, -90.3, 'one step of a 16-bit sample');
    assert.ok(m.events.filter((e) => e.type === 'hear').length >= 5);
  });

  test('start() twice in a row, and again while listening, changes nothing', async () => {
    const m = makeMic();
    const first = m.mic.start();
    const second = m.mic.start();
    assert.equal(second, first);
    await settle(20);
    await m.b.run(300);
    const state = await first;
    assert.equal(state.status, 'listening');
    const third = await m.mic.start();
    assert.equal(third.status, 'listening');
    await m.b.run(300);
    assert.deepEqual(m.statuses(), ['starting', 'listening']);
    assert.equal(m.b.asked.length, 1);
    assert.equal(m.b.workers.length, 1);
    assert.equal(m.b.contexts.length, 1);
    assert.equal(m.b.contexts[0].nodes.filter((node) => node.kind === 'capture').length, 1);
  });

  test('stop() releases the microphone, the Worker and the context, and start() works again', async () => {
    const m = makeMic();
    m.b.signal = bursts([20000]);
    m.mic.setTarget(targetFor(0));
    await m.start();
    await m.b.run(800);
    assert.equal(m.matches().length, 1);
    const [track] = m.b.streams[0].getTracks();
    assert.equal(track.readyState, 'live');
    m.mic.stop();
    assert.equal(track.readyState, 'ended', 'this is what turns the browser\'s recording sign off');
    assert.equal(m.b.workers[0].terminated, true);
    assert.equal(m.b.contexts[0].state, 'closed');
    assert.deepEqual(m.mic.state, IDLE);
    assert.equal(m.mic.audioContext, null);
    const count = m.states.length;
    const heard = m.events.length;
    await m.b.run(3000);
    assert.equal(m.states.length, count, 'nothing more is reported after stop()');
    assert.equal(m.events.length, heard);
    assert.equal(m.b.timers.length, 0, 'no timer is left behind');

    m.mic.setTarget(targetFor(7));
    const again = await m.start();
    assert.equal(again.status, 'listening');
    await m.b.run(800);
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'idle', 'starting', 'listening']);
    assert.equal(m.b.asked.length, 2);
    assert.equal(m.b.contexts.length, 2, 'a context of its own is made anew');
    assert.equal(m.matches().pop().id, 7, 'the new engine has the latest target and hears the new stream');
    m.mic.stop();
    assert.ok(allReleased(m.b));
  });

  test('stop() while idle, and stop() twice, are harmless', async () => {
    const m = makeMic();
    m.mic.stop();
    assert.equal(m.states.length, 0);
    await m.start();
    m.mic.stop();
    m.mic.stop();
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'idle']);
  });

  test('stop() right after start(): the promise resolves at once and the microphone that arrives later is let go', async () => {
    const m = makeMic();
    const started = m.mic.start();
    m.mic.stop();
    const state = await started;
    assert.equal(state.status, 'idle');
    await settle(20);
    await m.b.run(1000);
    assert.deepEqual(m.statuses(), ['starting', 'idle']);
    assert.equal(m.b.streams.length, 1);
    assert.ok(allReleased(m.b));
    assert.equal(m.b.contexts[0].state, 'closed');
  });

  test('a start() from inside the first onState gets the promise of the start that is under way, not a second one', async () => {
    let inner = null;
    const statuses = [];
    const m = makeMic({}, {
      onState: (state) => {
        statuses.push(state.status);
        if (state.status === 'starting' && !inner) inner = m.mic.start();
      },
    });
    const outer = m.mic.start();
    assert.equal(inner, outer);
    await settle(20);
    await m.b.run(300);
    assert.equal((await outer).status, 'listening', 'never the state of a start that is still under way');
    assert.equal(m.b.asked.length, 1);
    assert.equal(m.b.contexts.length, 1);
    assert.deepEqual(statuses.filter((status, i) => status !== statuses[i - 1]), ['starting', 'listening']);
  });

  test('start(), stop() and start() in one go: each promise tells how its own start ended', async () => {
    const m = makeMic();
    const first = m.mic.start();
    m.mic.stop();
    const second = m.mic.start();
    assert.notEqual(second, first);
    assert.equal((await first).status, 'idle');
    await settle(20);
    await m.b.run(300);
    assert.equal((await second).status, 'listening');
    assert.deepEqual(m.statuses(), ['starting', 'idle', 'starting', 'listening']);
    assert.deepEqual(m.b.streams.map((stream) => stream.track.readyState), ['ended', 'live'], 'the first start\'s microphone was let go');
    m.mic.stop();
    assert.ok(allReleased(m.b));
  });

  for (const [when, prepare, wait, options] of [
    ['the browser is still asking for permission', (b) => (b.hold = true), 3000],
    ['the engine is still loading', (b) => (b.worker = 'mute'), 2000],
    ['the engine file does not arrive', (b) => (b.env.Worker = undefined), 3000, { urls: { engine: NEVER_URL } }],
    ['the worklet file does not arrive', (b) => (b.worklet = 'pending'), 3000],
    ['the line from the worklet to the Worker is being tried', (b) => (b.directLine = 'dead'), 500],
    ['the first sound has not arrived yet', (b) => (b.resume = 'pending'), 3000],
  ].map((row) => [...row, {}])) {
    test(`stop() while ${when}`, async () => {
      const m = makeMic({}, options);
      prepare(m.b);
      let state = null;
      m.mic.start().then((reached) => (state = reached));
      await settle(20);
      await m.b.run(wait);
      assert.equal(m.mic.state.status, 'starting', 'still starting');
      m.mic.stop();
      await settle();
      assert.equal(state && state.status, 'idle', 'the promise of start() resolves when stop() is called');
      if (m.b.release) m.b.release(); // the player answers the browser's question after all
      await m.b.run(12000);
      assert.deepEqual(m.statuses(), ['starting', 'idle'], 'what was under way ends without a word');
      assert.ok(allReleased(m.b));
      assert.equal(m.b.contexts[0].state, 'closed');
      assert.equal(m.b.timers.length, 0);

      Object.assign(m.b, { hold: false, worker: 'ok', worklet: 'ok', directLine: 'ok', resume: 'ok' });
      if (options.urls) return; // this input would ask for the same engine file again
      assert.equal((await m.start()).status, 'listening', 'and start() works afterwards');
      assert.equal(m.mic.state.path, 'worklet-worker');
      m.mic.stop();
    });
  }
});

describe('mic: start() always ends', () => {
  test('a worklet file that never arrives: the ScriptProcessorNode takes over after five seconds; the next start asks again', async () => {
    let own;
    const m = makeMic({}, (b) => ({ audioContext: (own = new b.env.AudioContext()) }));
    m.b.worklet = 'pending';
    const state = await m.start(10000);
    assert.equal(state.status, 'listening');
    assert.equal(state.path, 'script-worker');
    assert.deepEqual(warningCodes(state), ['lossy-path']);
    assert.ok(m.b.ms >= 5000 && m.b.ms < 6000, `listening after ${m.b.ms} ms`);
    assert.ok(m.b.logs.some((line) => line.includes('did not arrive within 5 s')));
    m.mic.stop();
    // The request that hangs belongs to the context, which lives on, and Chromium lets the next request for the same
    // address wait behind it (measured). So mic.js asks for another address.
    m.b.worklet = 'ok';
    const since = m.b.ms;
    const again = await m.start();
    assert.equal(again.path, 'worklet-worker');
    assert.ok(m.b.ms - since < 1000, `listening after ${m.b.ms - since} ms`);
    const { added } = own.audioWorklet;
    assert.equal(added.length, 2);
    assert.notEqual(added[0], added[1]);
    m.mic.stop();
    // The first request fails after all: nobody waits for it, and the context has what it needs.
    m.b.late[0].fail();
    await settle();
    assert.equal((await m.start()).path, 'worklet-worker');
    assert.equal(added.length, 2, 'nothing more is asked for');
    m.mic.stop();
    assert.ok(allReleased(m.b));
  });

  test('a worklet file that comes too late for its own start is there for the next one', async () => {
    let own;
    const m = makeMic({}, (b) => ({ audioContext: (own = new b.env.AudioContext()) }));
    m.b.worklet = 'pending';
    assert.equal((await m.start(10000)).path, 'script-worker');
    m.b.late[0].arrive();
    await m.b.run(500);
    assert.equal(m.mic.state.path, 'script-worker', 'a start keeps the route it has');
    m.mic.stop();
    assert.equal((await m.start()).path, 'worklet-worker');
    assert.equal(own.audioWorklet.added.length, 1);
    m.mic.stop();
  });

  for (const worker of ['ok', 'throws']) {
    const where = worker === 'ok' ? 'in the Worker' : 'on the page\'s own thread';
    test(`an engine file that never arrives ${where}: engine-failed after twenty seconds`, async () => {
      const m = makeMic({}, { urls: { engine: NEVER_URL } });
      m.b.worker = worker;
      const state = await m.start(30000);
      assert.equal(state.status, 'error');
      assert.equal(state.error.code, 'engine-failed');
      assert.match(state.error.detail, /did not load within 20 s/);
      assert.match(state.error.hint, SENTENCE);
      assert.ok(m.b.ms >= 20000 && m.b.ms < 21000, `error after ${m.b.ms} ms`);
      assert.equal(m.b.workers.length, worker === 'ok' ? 1 : 0);
      assert.ok(!m.b.logs.some((line) => line.includes('own thread')) || worker === 'throws', 'the file is not asked for a second time');
      assert.ok(allReleased(m.b));
      assert.equal(m.b.timers.length, 0);
    });
  }

  test('a Worker that says it runs gets the time it takes to load the engine: nothing is loaded twice', async () => {
    const engine = slowEngine();
    const m = makeMic({}, { urls: { engine: engine.url } });
    let state = null;
    m.mic.start().then((reached) => (state = reached));
    await settle(20);
    await m.b.run(9000); // longer than a Worker that says nothing would get
    assert.equal(m.mic.state.status, 'starting');
    assert.equal(m.b.workers[0].terminated, false);
    engine.open();
    await until(() => m.mic.state.latency > 0, 'the Worker to say ready');
    for (let t = 0; t < 2000 && !state; t += 50) await m.b.run(50);
    assert.equal(state.status, 'listening');
    assert.equal(state.path, 'worklet-worker');
    assert.deepEqual(state.warnings, []);
    assert.equal(m.b.workers.length, 1);
    m.mic.stop();
  });

  test('a Worker that says nothing is given up after three seconds, one whose file does not run at once', async () => {
    for (const [worker, check] of [['error-event', (ms) => ms < 1000], ['mute', (ms) => ms >= 3000 && ms < 4000]]) {
      const m = makeMic();
      m.b.worker = worker;
      const state = await m.start(10000);
      assert.equal(state.path, 'worklet-main');
      assert.ok(check(m.b.ms), `${worker}: listening after ${m.b.ms} ms`);
      m.mic.stop();
    }
  });

  test('a page that is frozen right after start() looks at what waits for it before it gives a verdict', async () => {
    // The Worker's answer and the time limit for it both wait in the queue; the limit comes first.
    const m = makeMic();
    let state = null;
    m.mic.start().then((reached) => (state = reached));
    m.b.frozen = true;
    await settle(20);
    await m.b.run(9500);
    assert.equal(m.mic.state.status, 'starting');
    m.b.frozen = false;
    for (let t = 0; t < 2000 && !state; t += 50) await m.b.run(50);
    assert.equal(state.status, 'listening');
    assert.equal(state.path, 'worklet-worker', 'the Worker had answered long ago');
    assert.deepEqual(state.warnings, []);
    m.mic.stop();
  });

  test('the engine has the first sound before the page has heard from the capture node: listening, not a dead context', async () => {
    // The two come from different threads. On the direct route the node sends the page a sign of life with its
    // first block, and the Worker's word about that block can overtake it (seen in Chromium, now and then).
    const m = makeMic({ signsHeldUp: true });
    const state = await m.start();
    assert.equal(state.status, 'listening', JSON.stringify(state.error));
    assert.equal(state.path, 'worklet-worker');
    m.mic.stop();
  });

  for (const [route, prepare] of [['worklet-relay', (b) => (b.directLine = 'throws')], ['script-worker', (b) => (b.worklet = 'missing')]]) {
    test(`a page that is frozen while the first sound is awaited (${route}) does not call the context dead`, async () => {
      const m = makeMic();
      prepare(m.b);
      let state = null;
      m.mic.start().then((reached) => (state = reached));
      await settle(20);
      for (let i = 0; i < 2 && m.mic.state.path !== route; i++) await m.b.run(10);
      assert.equal(m.mic.state.path, route, 'everything is built');
      assert.equal(m.mic.state.status, 'starting', 'only the first sound is missing');
      m.b.frozen = true;
      await m.b.run(6500);
      m.b.frozen = false;
      for (let t = 0; t < 2000 && !state; t += 50) await m.b.run(50);
      assert.equal(state.status, 'listening', JSON.stringify(state.error));
      assert.equal(state.path, route);
      m.mic.stop();
    });
  }
});

describe('mic: the audio context', () => {
  test('a context that is passed in is used, resumed, and not closed by stop()', async () => {
    let own;
    const m = makeMic({}, (b) => ({ audioContext: (own = new b.env.AudioContext()) }));
    assert.equal(m.mic.audioContext, own);
    await m.start();
    assert.equal(m.b.contexts.length, 1, 'no second context');
    assert.equal(m.mic.audioContext, own);
    assert.equal(own.state, 'running');
    const capture = own.nodes.find((node) => node.kind === 'capture');
    const source = own.nodes.find((node) => node.kind === 'source');
    assert.ok(source.to.has(capture));
    m.mic.stop();
    assert.equal(own.closes, 0);
    assert.equal(own.state, 'running');
    assert.equal(m.mic.audioContext, own);
    assert.equal(source.to.size, 0, 'the graph is taken apart');
    await m.b.run(100);
    assert.equal(capture.retired, true, 'the capture processor was told to end, or it would live as long as the context');
    assert.ok(allReleased(m.b));

    assert.equal((await m.start()).status, 'listening');
    assert.equal(own.audioWorklet.added.length, 1, 'a context loads the capture module once');
    assert.equal(m.b.contexts.length, 1);
    m.mic.stop();
    assert.equal(own.closes, 0);
  });

  test('a context made by mic.js is closed by stop()', async () => {
    const m = makeMic();
    await m.start();
    const [ctx] = m.b.contexts;
    assert.equal(m.mic.audioContext, ctx);
    m.mic.stop();
    assert.equal(ctx.closes, 1);
    assert.equal(m.mic.audioContext, null);
  });

  test('the audioContext getter is right in every onState call, from starting on', async () => {
    for (const passed of [true, false]) {
      const seen = [];
      let own = null;
      const m = makeMic({}, (b) => ({
        audioContext: passed ? (own = new b.env.AudioContext()) : null,
        onState: (state) => seen.push([state.status, m.mic.audioContext]),
      }));
      await m.start();
      m.mic.stop();
      const [ctx] = m.b.contexts;
      // A context of its own is made right after 'starting' is first announced, inside the same tap.
      const expected = (status, i) => (passed ? own : i === 0 || status === 'idle' ? null : ctx);
      assert.ok(seen.length > 3 && seen.every(([status, context], i) => context === expected(status, i)));
      const statuses = seen.map(([status]) => status).filter((x, i, all) => i === 0 || all[i - 1] !== x);
      assert.deepEqual(statuses, ['starting', 'listening', 'idle']);
    }
  });

  test('a context that is suspended while listening is resumed; the engine starts afresh and the hole is counted', async () => {
    const m = makeMic();
    m.mic.setTarget(targetFor(3));
    await m.start();
    const [ctx] = m.b.contexts;
    ctx.state = 'suspended'; // without a word
    await m.b.run(1200);
    assert.equal(ctx.state, 'running');
    assert.deepEqual(m.statuses(), ['starting', 'listening']);
    assert.equal(m.b.asked.length, 1);
    // The context's frame counter stood still meanwhile: no frame number shows that sound is missing.
    assert.equal(m.mic.state.lostBlocks, 1);
    assert.deepEqual(warningCodes(m.mic.state), ['blocks-lost']);
    const p = await m.profile();
    assert.equal(p.resets, 1, 'two pieces of sound that do not belong together are not handed to the engine as one');
    assert.equal(p.target, 3);
  });
});

describe('mic: every error has a code and words a player can act on', () => {
  const frame = (b, allowed) => {
    const document = { visibilityState: 'visible', featurePolicy: { allowsFeature: () => allowed } };
    return Object.assign(b.env, { top: {}, self: {}, document });
  };
  const refuse = (name, message) => (b) => (b.refuse = named(name, message)); // at once: nobody has been asked
  const sayNo = (b) => {
    b.hold = true;
    b.env.setTimeout(() => b.release(), 900); // the person reads the question, and answers it
    b.refuse = named('NotAllowedError', 'Permission denied');
  };
  const NO_ORIGIN = ['SecurityError', 'Invalid security origin']; // Chromium's answer to a page in a sandbox
  const NONE = [{}, {}];
  // [code, why, prepare(browser), part of the detail, setup, options, variant of the words]
  const cases = [
    ['insecure-context', 'the page is not served over https', (b) => (b.env.isSecureContext = false), ''],
    ['unsupported', 'the browser has no navigator.mediaDevices', (b) => (b.env.navigator = {}), 'getUserMedia'],
    ['unsupported', 'the browser has no getUserMedia', (b) => (b.env.navigator = { mediaDevices: {} }), 'getUserMedia'],
    ['unsupported', 'the browser has one that only says so', refuse('NotSupportedError', 'Not supported'), 'NotSupportedError'],
    ['unsupported', 'the browser has no AudioContext', (b) => (b.env.AudioContext = undefined), 'AudioContext'],
    [
      'unsupported', 'the browser has neither AudioWorklet nor ScriptProcessorNode', (b) => (b.worklet = 'missing'),
      'createScriptProcessor', { noScriptProcessor: true },
    ],
    ['permission-denied', 'the player says no', sayNo, 'NotAllowedError: Permission denied'],
    [
      'permission-denied', 'the browser or the system says no, and nobody has been asked: an earlier no, or a page inside another app',
      refuse('NotAllowedError', 'Permission denied'), 'NotAllowedError: Permission denied', ...NONE, 'unasked',
    ],
    [
      'permission-denied', 'a frame that was given the microphone is refused like any page', (b) => {
        frame(b, true);
        sayNo(b);
      }, 'NotAllowedError',
    ],
    [
      'permission-denied', 'unasked too', (b) => frame(b, true) && refuse('NotAllowedError')(b), 'NotAllowedError', ...NONE, 'unasked',
    ],
    [
      'blocked-by-embedder', 'the page is in a frame without the microphone',
      (b) => frame(b, false) && refuse('NotAllowedError')(b), 'NotAllowedError',
    ],
    [
      'blocked-by-embedder', 'in such a frame a browser that finds no microphone says only that: connecting one would not help',
      (b) => frame(b, false) && refuse('NotFoundError', 'Requested device not found')(b), 'NotFoundError: Requested device not found',
    ],
    [
      'blocked-by-embedder', 'nor would closing the app that uses it',
      (b) => frame(b, false) && refuse('NotReadableError')(b), 'NotReadableError',
    ],
    [
      'no-microphone', 'a frame that was given the microphone, where there is none',
      (b) => frame(b, true) && refuse('NotFoundError')(b), 'NotFoundError',
    ],
    ['blocked-by-embedder', 'a sandboxed frame that was given the microphone, but has no origin that could use it', (b) => {
      frame(b, true).self = { origin: 'null' };
      refuse(...NO_ORIGIN)(b);
    }, 'SecurityError: Invalid security origin'],
    ['blocked-by-embedder', 'the same in a browser that does not say what the frame may do', (b) => {
      Object.assign(b.env, { top: { get location() { throw named('SecurityError'); } }, self: { origin: 'null' } });
      refuse(...NO_ORIGIN)(b);
    }, 'SecurityError'],
    ['permission-denied', 'a player who says no in such a frame has been asked: it is no matter of the sandbox', (b) => {
      frame(b, true).self = { origin: 'null' };
      sayNo(b);
    }, 'NotAllowedError'],
    ['permission-denied', 'a SecurityError on a page that has its origin', (b) => {
      frame(b, true).self = { origin: 'https://example.test' };
      refuse('SecurityError')(b);
    }, 'SecurityError', ...NONE, 'unasked'],
    // Only Chromium says what a frame may do. Elsewhere the player may just as well have said no: nobody is blamed,
    // and the hint names the page around this one as a possibility.
    ['permission-denied', 'a frame of another site, in a browser that does not say what the frame may do', (b) => {
      Object.assign(b.env, { top: { get location() { throw named('SecurityError'); } }, self: {} });
      b.refuse = named('NotAllowedError');
    }, 'NotAllowedError', ...NONE, 'framed'],
    ['permission-denied', 'a frame of the same site, in such a browser, is refused like any page', (b) => {
      Object.assign(b.env, { top: { location: { href: 'https://example.test/' } }, self: {} });
      sayNo(b);
    }, 'NotAllowedError'],
    ['permission-denied', 'the site\'s own policy takes the microphone away: pressing Allow cannot help', (b) => {
      b.env.document = { visibilityState: 'visible', featurePolicy: { allowsFeature: () => false } };
      b.refuse = named('NotAllowedError');
    }, 'NotAllowedError', ...NONE, 'policy'],
    [
      'no-microphone', 'there is no microphone', refuse('NotFoundError', 'Requested device not found'),
      'NotFoundError: Requested device not found',
    ],
    ['microphone-busy', 'the microphone cannot be read', refuse('NotReadableError', 'Could not start audio source'), 'NotReadableError'],
    ['context-failed', 'no AudioContext can be made', () => {}, 'no audio hardware', { contextThrows: true }],
    ['context-failed', 'the context never runs', (b) => (b.resume = 'pending'), 'no audio arrived; the context is suspended'],
    [
      'context-failed', 'the context does not take the stream', () => {},
      'InvalidStateError: no source for this stream', { sourceThrows: true },
    ],
    [
      'engine-failed', 'the engine file is missing', () => {}, 'no-such-engine', {},
      { urls: { engine: new URL('./fixtures/no-such-engine.js', import.meta.url).href } },
    ],
    [
      'engine-failed', 'the engine throws when it is created', () => {}, 'told to throw at creation', {},
      { engineOptions: { profile: { stub: { throwAtCreate: true } } } },
    ],
    ['engine-failed', 'createEngine() returns nothing', () => {}, 'did not return an engine', {}, { urls: { engine: NO_ENGINE_URL } }],
    [
      'engine-failed', 'createEngine() returns nothing, on the page\'s own thread', (b) => (b.env.Worker = undefined),
      'did not return an engine', {}, { urls: { engine: NO_ENGINE_URL } },
    ],
    ['unknown', 'getUserMedia fails in a way nobody knows', (b) => (b.refuse = new TypeError('something new')), 'TypeError: something new'],
  ];
  for (const [code, why, prepare, detail, setup = {}, options = {}, variant = ''] of cases) {
    test(`${code}: ${why}`, async () => {
      const m = makeMic(setup, options);
      prepare(m.b);
      const state = await m.start(6000); // never rejects
      assert.equal(state.status, 'error');
      assert.ok(state === m.mic.state);
      assert.equal(state.error.code, code);
      assert.match(state.error.message, SENTENCE);
      assert.match(state.error.hint, SENTENCE);
      assert.ok(state.error.detail.includes(detail), `detail: ${state.error.detail}`);
      assert.deepEqual(state.error, describeError(code, state.error.detail, variant));
      assert.deepEqual(m.statuses(), ['starting', 'error']);
      assert.ok(allReleased(m.b), 'after an error nothing is held');
      assert.ok(m.b.contexts.every((ctx) => ctx.state === 'closed'));
      assert.equal(m.mic.audioContext, null);
      assert.equal(m.b.timers.filter((timer) => timer.every).length, 0);
      assert.ok(m.b.logs.some((line) => line.includes(`status error`) && line.includes(code)), 'the console names the error');
      if (code === 'insecure-context' || code === 'unsupported') assert.ok(m.b.asked.length <= 1);
    });
  }

  test('a context that was passed in closed: context-failed, and the context is left alone', async () => {
    let own;
    const m = makeMic({}, (b) => ({ audioContext: (own = new b.env.AudioContext()) }));
    own.state = 'closed';
    const state = await m.start();
    assert.equal(state.error.code, 'context-failed');
    assert.match(state.error.detail, /closed/);
    assert.equal(own.closes, 0);
    assert.equal(m.b.asked.length, 0, 'the player is not asked for a microphone that cannot be used');
    assert.ok(allReleased(m.b));
  });

  test('after an error, start() tries again from the beginning', async () => {
    const m = makeMic();
    m.b.refuse = named('NotAllowedError');
    assert.equal((await m.start()).error.code, 'permission-denied');
    m.b.refuse = null;
    const state = await m.start();
    assert.equal(state.status, 'listening');
    assert.equal(state.error, null);
    assert.deepEqual(m.statuses(), ['starting', 'error', 'starting', 'listening']);
  });

  test('a page may call start() again from inside onState', async () => {
    const m = makeMic({}, { onState: (state) => state.status === 'error' && m.b.asked.length < 3 && m.mic.start() });
    m.b.refuse = (call) => (call < 3 ? named('NotReadableError') : null);
    m.mic.start();
    await settle(20);
    await m.b.run(500);
    assert.equal(m.mic.state.status, 'listening');
    assert.equal(m.b.asked.length, 3);
  });
});

describe('mic: fallbacks, each named in state.path', () => {
  const routes = [
    ['worklet-worker', [], 'everything works', () => {}],
    ['worklet-relay', [], 'the browser has no MessageChannel', (b) => (b.env.MessageChannel = undefined)],
    ['worklet-relay', [], 'a port cannot be handed to the worklet', (b) => (b.directLine = 'throws')],
    ['worklet-relay', [], 'the line from the worklet to the Worker stays dead', (b) => (b.directLine = 'dead')],
    ['worklet-main', ['main-thread-engine'], 'the browser has no Worker', (b) => (b.env.Worker = undefined)],
    ['worklet-main', ['main-thread-engine'], 'a Worker cannot be made', (b) => (b.worker = 'throws')],
    ['worklet-main', ['main-thread-engine'], 'the Worker file does not run', (b) => (b.worker = 'error-event')],
    ['worklet-main', ['main-thread-engine'], 'the Worker never answers', (b) => (b.worker = 'mute')],
    ['script-worker', ['lossy-path'], 'the browser has no AudioWorkletNode', (b) => (b.env.AudioWorkletNode = undefined)],
    ['script-worker', ['lossy-path'], 'the worklet file cannot be loaded', (b) => (b.worklet = 'missing')],
    [
      'script-worker', ['lossy-path'], 'the worklet file cannot be loaded and only the second channel is alive',
      (b) => (b.worklet = 'missing'), { scriptDeadChannel: 0 },
    ],
    ['script-main', ['main-thread-engine', 'lossy-path'], 'neither Worker nor AudioWorklet', (b) => {
      b.env.Worker = undefined;
      b.worklet = 'missing';
    }],
  ];
  for (const [path, warnings, why, prepare, setup = {}] of routes) {
    test(`${path}: ${why}`, async () => {
      const m = makeMic(setup);
      prepare(m.b);
      m.b.signal = bursts([30000, 60000]);
      m.mic.setTarget(targetFor(0));
      const state = await m.start(10000);
      assert.equal(state.status, 'listening');
      assert.equal(state.path, path);
      assert.deepEqual(warningCodes(state), warnings);
      for (const warning of state.warnings) assert.match(warning.message, SENTENCE);
      await m.b.run(2000);

      // The strikes are heard, at the time they entered the context, and the page's answers reach the engine.
      assert.deepEqual(m.matches().map((e) => e.id), [0, 1]);
      for (const [i, strike] of [30000, 60000].entries()) {
        const match = m.matches()[i];
        assert.ok(Math.abs(match.onsetTime - m.timeOf(strike)) < 1e-9, `onset ${match.onsetTime}, strike at ${m.timeOf(strike)}`);
        assert.ok(match.time > match.onsetTime && match.time <= match.at, 'decided after the strike and before now');
      }
      assert.equal(m.mic.state.lostBlocks, 0);
      assert.equal(m.mic.state.latency, 0.03);
      assert.equal((await m.profile()).target, 2);

      // Which way did the audio go?
      const worker = m.b.workers.find((w) => !w.terminated);
      const relayed = worker ? worker.received.filter((message) => message.type === 'audio').length : 0;
      const direct = m.b.channels.length ? m.b.channels[0].port1.sent.filter((message) => message.type === 'audio').length : 0;
      if (path === 'worklet-worker') assert.ok(direct > 50 && relayed === 0, 'straight from the worklet to the Worker, and only that way');
      else if (path.endsWith('-main')) assert.ok(!worker, 'no Worker is left running');
      else assert.ok(relayed > 10 && direct === 0, `through the page, and only that way (${relayed} relayed, ${direct} direct)`);
      if (path.startsWith('script')) {
        const ctx = m.b.contexts[0];
        const script = ctx.nodes.find((node) => node.kind === 'script');
        const [gain] = [...script.to];
        assert.equal(gain.gain.value, 0, 'a ScriptProcessorNode must lead to the speakers to run: through silence');
        assert.ok(gain.to.has(ctx.destination));
      }
      m.mic.stop();
      assert.ok(allReleased(m.b));
      assert.deepEqual(m.mic.state, IDLE);
    });
  }

  // Chromium remembers under its address that a worklet file failed, for as long as the context lives. A second request
  // for the same address fails without having been made.
  const WORKLET = new URL('../capture-worklet.js', import.meta.url).href;
  /** A page with a context of its own that lives through several starts, and what becomes of the worklet's file at each request. */
  function onOneContext(worklet, urls = {}) {
    let own;
    const m = makeMic({}, (b) => ({ audioContext: (own = new b.env.AudioContext()), urls: { engine: STUB_URL, ...urls } }));
    m.b.worklet = worklet;
    return { m, added: own.audioWorklet.added };
  }

  test('a worklet file that fails once is asked for again at once, under another address: nothing is lost by it', async () => {
    const { m, added } = onOneContext((n) => (n === 1 ? 'missing' : 'ok'));
    const state = await m.start();
    assert.equal(state.path, 'worklet-worker');
    assert.deepEqual(state.warnings, []);
    assert.equal(added.length, 2);
    assert.equal(added[0], WORKLET, 'the first request has the plain address, which hosts and caches know');
    assert.ok(added[1].startsWith(`${WORKLET}?retry=`), added[1]);
    assert.ok(m.b.logs.some((line) => line.includes('did not load, asking once more')), 'the console says so');
    m.mic.stop();
    assert.equal((await m.start()).path, 'worklet-worker');
    assert.equal(added.length, 2, 'a context loads it once');
    m.mic.stop();
  });

  test('a worklet file that fails twice: the older route for this start; the next one asks for a new address and gets it', async () => {
    const { m, added } = onOneContext((n) => (n <= 3 ? 'missing' : 'ok'));
    const paths = [];
    for (let i = 0; i < 4; i++) {
      paths.push((await m.start()).path);
      m.mic.stop();
    }
    assert.deepEqual(paths, ['script-worker', 'script-worker', 'worklet-worker', 'worklet-worker']);
    assert.equal(added.length, 4, 'two requests at the first start, one at each later one, none once it is there');
    assert.equal(new Set(added).size, 4, `never the same address twice: ${added.join(' ')}`);
    assert.equal(added.filter((address) => address === WORKLET).length, 1);
    assert.ok(added.every((address) => address.split('?')[0] === WORKLET));
  });

  test('something else in place of the worklet file: the next start asks again; a query that was there stays', async () => {
    const address = 'https://example.test/capture.js?v=7';
    const { m, added } = onOneContext((n) => (n === 1 ? 'other' : 'ok'), { worklet: address });
    assert.equal((await m.start()).path, 'script-worker');
    m.mic.stop();
    assert.equal((await m.start()).path, 'worklet-worker');
    m.mic.stop();
    assert.equal(added[0], address);
    assert.ok(added.length === 2 && added[1].startsWith(`${address}&retry=`), added.join(' '));
  });

  test('the ScriptProcessorNode route on a context that stays: stop() takes the graph apart and lets the node go', async () => {
    let own;
    const m = makeMic({}, (b) => ({ audioContext: (own = new b.env.AudioContext()) }));
    m.b.worklet = 'missing';
    await m.start();
    const script = own.nodes.find((node) => node.kind === 'script');
    assert.equal(typeof script.onaudioprocess, 'function');
    m.mic.stop();
    assert.ok(own.nodes.every((node) => node.to.size === 0), 'nothing is connected to anything');
    assert.equal(script.onaudioprocess, null);
    assert.equal(own.closes, 0);
  });

  test('ScriptProcessorNode on a busy page: the stale buffers are dropped, the loss is counted, the clock stays right', async () => {
    const m = makeMic();
    m.b.worklet = 'missing';
    m.b.signal = bursts([30000, 150000]);
    m.mic.setTarget(targetFor(0));
    await m.start();
    await m.b.run(1500);
    assert.equal(m.matches().length, 1);
    m.b.pageBusy = true; // the page computes for 400 ms; the node's events pile up
    await m.b.run(400);
    m.b.pageBusy = false;
    await m.b.run(3000);
    assert.ok(m.mic.state.lostBlocks >= 4, `lostBlocks ${m.mic.state.lostBlocks}`);
    assert.ok(warningCodes(m.mic.state).includes('blocks-lost'));
    assert.equal(m.matches().length, 2);
    assert.ok(Math.abs(m.matches()[1].onsetTime - m.timeOf(150000)) < 1e-9);
    m.mic.stop();
  });
});

describe('mic: a page that stutters on the ScriptProcessorNode route', () => {
  test('every buffer comes late for eight seconds: sound is lost and counted, but nothing is taken for dead', async () => {
    for (const worker of ['ok', 'throws']) {
      const m = makeMic();
      Object.assign(m.b, { worklet: 'missing', worker });
      await m.start();
      await m.b.run(500);
      const before = (await m.profile()).frames;
      for (let t = 0; t < 8000; t += 170) {
        m.b.pageBusy = true; // busy for 150 ms of every 170: no buffer arrives when it should
        await m.b.run(150);
        m.b.pageBusy = false;
        await m.b.run(20);
      }
      assert.ok((await m.profile()).frames - before < RATE, 'next to nothing reached the engine');
      assert.deepEqual(m.statuses(), ['starting', 'listening'], 'no recovery and no error: a new stream or a new engine would not help');
      assert.equal(m.b.asked.length, 1);
      await m.b.run(1000);
      assert.ok(m.mic.state.lostBlocks >= 60, `lostBlocks ${m.mic.state.lostBlocks}`);
      assert.ok(warningCodes(m.mic.state).includes('blocks-lost'));
      assert.equal(m.mic.state.status, 'listening');
      m.mic.stop();
    }
  });
});

describe('mic: the clock on the ScriptProcessorNode route', () => {
  test('playbackTime that jitters: the numbering starts from one buffer, and the average of the next ones sets it right', async () => {
    // The first buffer claims to be 300 frames (7 ms) earlier than it is, the others jitter by 100 frames around the truth.
    const scriptJitter = (index) => (index === 0 ? -300 : index % 2 ? 100 : -100);
    for (const worker of ['ok', 'throws']) {
      const m = makeMic({ scriptJitter });
      Object.assign(m.b, { worklet: 'missing', worker, signal: bursts([150000]) });
      m.mic.setTarget(targetFor(0));
      const state = await m.start();
      assert.equal(state.path, worker === 'ok' ? 'script-worker' : 'script-main');
      await m.b.run(4000);
      assert.equal(m.matches().length, 1);
      const error = (m.matches()[0].onsetTime - m.timeOf(150000)) * RATE;
      assert.ok(Math.abs(error) < 40, `the onset is ${error} frames off; without the average it would be 300`);
      assert.equal(m.mic.state.lostBlocks, 0, 'jitter is not a loss');
      m.mic.stop();
    }
  });
});

describe('mic: recovery', () => {
  /** Listening with target 3, and the next stream carrying a strike at its sample 30000. */
  async function listening(setup) {
    const m = makeMic(setup);
    m.mic.setTarget(targetFor(3));
    await m.start();
    await m.b.run(500);
    m.b.signal = bursts([30000]);
    return m;
  }
  const backToListening = async (m) => {
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'recovering', 'listening']);
    assert.equal(m.b.asked.length, 2, 'one new stream');
    assert.deepEqual(m.b.asked[1], RAW);
    assert.equal(m.b.streams[0].track.readyState, 'ended', 'the old stream is let go');
    assert.equal(m.b.streams[1].track.readyState, 'live');
    assert.equal(m.b.workers.length, 1, 'the same engine');
    assert.equal(m.b.contexts.length, 1, 'the same context');
    await m.b.run(1500);
    assert.deepEqual(m.matches().map((e) => e.id), [3], 'the target is still set');
    assert.ok(Math.abs(m.matches()[0].onsetTime - m.timeOf(30000)) < 1e-9, 'and the clock still right');
    m.mic.stop();
    assert.ok(allReleased(m.b));
  };

  for (const setup of [{}, { endedTrackHasNoChannels: true }]) {
    test(`a track that ends${setup.endedTrackHasNoChannels ? ' (and then delivers nothing at all)' : ''}`, async () => {
      const m = await listening(setup);
      m.b.streams[0].track.end();
      assert.equal(m.mic.state.status, 'recovering');
      await m.b.run(600);
      assert.equal(m.mic.state.status, 'listening');
      await backToListening(m);
    });
  }

  test('a track that ends without telling is found by the watchdog', async () => {
    const m = await listening();
    m.b.streams[0].track.readyState = 'ended';
    await m.b.run(1200);
    await backToListening(m);
  });

  test('a track that ends without telling is noticed within half a second and called disconnected, not muted', async () => {
    const m = await listening();
    m.b.refuse = Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' });
    m.b.streams[0].track.readyState = 'ended';
    await m.b.run(600);
    assert.equal(m.mic.state.status, 'recovering', 'before the second of zeros that would count as a muted microphone');
    await m.b.run(3000);
    assert.equal(m.mic.state.error.code, 'device-lost');
    assert.equal(m.mic.state.error.message, 'The microphone was disconnected.');
  });

  test('the old track saying "ended" after it was replaced changes nothing', async () => {
    const m = await listening();
    m.b.streams[0].track.end();
    await m.b.run(600);
    assert.equal(m.mic.state.status, 'listening');
    m.b.streams[0].track.end(); // the device that was let go finally disappears
    await m.b.run(1000);
    assert.equal(m.b.asked.length, 2, 'the new stream is left alone');
    assert.equal(m.b.streams[1].track.readyState, 'live');
    await backToListening(m);
  });

  test('a stream that turns to exact zeros', async () => {
    const m = await listening();
    m.b.streams[0].track.enabled = false; // what a muted microphone looks like
    await m.b.run(900);
    assert.equal(m.mic.state.status, 'listening', 'under a second of zeros is not yet a dead microphone');
    await m.b.run(600);
    const silent = m.states.find((state) => state.silent);
    assert.ok(silent, 'state.silent was true');
    await m.b.run(300);
    assert.equal(m.mic.state.status, 'listening');
    assert.equal(m.mic.state.silent, false);
    await backToListening(m);
  });

  test('audio that stops arriving although the track is live and the context says it runs', async () => {
    const m = await listening();
    const [ctx] = m.b.contexts;
    ctx.stalled = true; // nothing is rendered any more, and nothing says why
    await m.b.run(1900);
    assert.equal(m.mic.state.status, 'listening', 'two seconds have not passed');
    await m.b.run(700);
    assert.equal(m.mic.state.status, 'recovering');
    await m.b.run(2500);
    assert.equal(m.mic.state.status, 'recovering', 'the first new stream brought nothing');
    ctx.stalled = false;
    await m.b.run(1000);
    assert.equal(m.mic.state.status, 'listening');
    assert.equal(m.b.asked.length, 3, 'the second one did');
    assert.ok(m.b.streams.slice(0, 2).every((stream) => stream.track.readyState === 'ended'));
    await m.b.run(1500);
    assert.deepEqual(m.matches().map((e) => e.id), [3]);
    assert.ok(Math.abs(m.matches()[0].onsetTime - m.timeOf(30000)) < 1e-9);
    m.mic.stop();
  });

  test('after a recovery the watchdog counts from the recovery, not from the trouble before it', async () => {
    const m = await listening();
    const [ctx] = m.b.contexts;
    const capture = ctx.nodes.find((node) => node.kind === 'capture');
    // The audio stops for a while. When it is back, the worklet's signs of life to the page are held up a second
    // longer than its audio to the Worker.
    ctx.stalled = true;
    capture.port.other.broken = true;
    await m.b.run(2600);
    assert.equal(m.mic.state.status, 'recovering');
    ctx.stalled = false;
    for (let t = 0; t < 6000 && m.mic.state.status !== 'listening'; t += 10) await m.b.run(10);
    assert.equal(m.mic.state.status, 'listening');
    const asked = m.b.asked.length;
    await m.b.run(1000);
    capture.port.other.broken = false;
    await m.b.run(3000);
    assert.equal(m.b.asked.length, asked, 'the stream that was just found good is not thrown away');
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'recovering', 'listening']);
    m.mic.stop();
  });

  test('the target survives a recovery during which the engine had to start afresh', async () => {
    const m = await listening();
    m.b.streams[0].track.end();
    m.b.contexts[0].skip(RATE); // a second of audio never arrives
    await m.b.run(600);
    const p = await m.profile();
    assert.equal(p.resets, 1);
    assert.equal(p.target, 3);
    assert.ok(m.mic.state.lostBlocks > 0);
    await backToListening(m);
  });

  test('a target set while recovering is the one the engine holds afterwards', async () => {
    const m = await listening();
    m.b.streams[0].track.end();
    m.mic.setTarget(targetFor(9));
    await m.b.run(2000);
    assert.equal(m.mic.state.status, 'listening');
    assert.deepEqual(m.matches().map((e) => e.id), [9]);
    m.mic.stop();
  });

  test('three new streams that fail: device-lost, with words about the cause', async () => {
    const m = await listening();
    m.b.refuse = named('NotFoundError', 'Requested device not found');
    m.b.streams[0].track.end();
    await m.b.run(2000);
    const state = m.mic.state;
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'recovering', 'error']);
    assert.equal(state.error.code, 'device-lost');
    assert.equal(state.error.message, 'The microphone was disconnected.');
    assert.match(state.error.hint, SENTENCE);
    assert.equal(state.error.detail, 'NotFoundError: Requested device not found');
    assert.equal(m.b.asked.length, 4, 'three tries');
    assert.ok(allReleased(m.b));
    assert.equal(m.b.contexts[0].state, 'closed');
    m.b.refuse = null;
    assert.equal((await m.start()).status, 'listening', 'start() works when the microphone is back');
    m.mic.stop();
  });

  test('a new stream that is silent too stays, with a warning: no second one, and never an error', async () => {
    const m = await listening();
    m.b.signal = () => 0;
    m.b.streams[0].track.enabled = false;
    await m.b.run(1500);
    assert.equal(m.mic.state.status, 'recovering');
    assert.deepEqual(m.mic.state.warnings, [], 'something is being done about it');
    await m.b.run(3000);
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'recovering', 'listening']);
    assert.equal(m.b.asked.length, 2, 'one new stream');
    assert.equal(m.mic.state.silent, true);
    assert.deepEqual(warningCodes(m.mic.state), ['no-sound']);
    assert.match(m.mic.state.warnings[0].message, SENTENCE);
    await m.b.run(30000);
    assert.equal(m.b.asked.length, 2, 'the microphone is muted by a switch, or it is its way: asking again would not change it');
    assert.equal(m.mic.state.status, 'listening');
    assert.equal(m.mic.state.error, null);
    assert.equal(m.b.streams[1].track.readyState, 'live');
    m.b.streams[1].signal = bursts([]); // the player finds the switch
    await m.b.run(300);
    assert.equal(m.mic.state.silent, false);
    assert.deepEqual(m.mic.state.warnings, []);
    m.mic.stop();
  });

  /**
   * Listening to a microphone that sends `sound(t, age, n)` at second t of the context's clock, where its stream number n came
   * `age` seconds before. The browser takes `opens` seconds to hand a stream out (or `opens(n)`), and what the Worker says
   * reaches the page `behind` seconds late, as from an engine that is behind. At 8 kHz, since these sessions are long.
   */
  async function hearing(sound, opens = 0.4, behind = 0) {
    const rate = 8000;
    const m = makeMic({ sampleRate: rate });
    if (behind) {
      m.b.env.Worker = class extends m.b.env.Worker {
        get onmessage() {
          return this.late;
        }
        set onmessage(fn) {
          this.late = fn && ((e) => m.b.env.setTimeout(() => fn(e), behind * 1000));
        }
      };
    }
    const { mediaDevices } = m.b.env.navigator;
    const ask = mediaDevices.getUserMedia;
    mediaDevices.getUserMedia = async (constraints) => {
      const stream = await ask(constraints);
      const n = m.b.streams.indexOf(stream);
      stream.signal = (i) => sound((stream.startFrame + i) / rate, i / rate, n);
      await new Promise((resolve) => m.b.env.setTimeout(resolve, (typeof opens === 'function' ? opens(n) : opens) * 1000));
      return stream;
    };
    m.mic.setTarget(targetFor(1));
    await m.start(15000);
    const until = (t) => m.b.run(t * 1000 - m.b.ms);
    const began = (n) => m.b.streams[n].startFrame / rate;
    return { ...m, until, began };
  }

  test('a stream that goes dead is replaced every time, whether it had sent sound for two seconds or for half a minute', async () => {
    for (const life of [2, 4, 9, 11, 30]) {
      const m = await hearing((t, age) => (age < life ? QUIET : 0));
      await m.until(5 * (life + 4));
      const deaf = m.b.streams.slice(1).map((stream, n) => m.began(n + 1) - m.began(n) - life);
      assert.ok(deaf.length >= 4, `lives of ${life} s: ${deaf.length} new streams`);
      assert.ok(deaf[0] < 2, `lives of ${life} s: the first new stream after ${deaf[0]} s without sound`);
      assert.ok(Math.max(...deaf) < 3.7, `lives of ${life} s: new streams after ${deaf} s without sound`);
      assert.deepEqual([...new Set(m.statuses())], ['starting', 'listening', 'recovering']);
      assert.equal(m.b.streams.filter((stream) => stream.track.readyState === 'live').length, 1);
      m.mic.stop();
      assert.ok(allReleased(m.b));
    }
  });

  /** Phrases of eleven seconds, each begun by a strike, and in the rests between them (in seconds) nothing but exact zeros. */
  async function play(rests, opens, behind) {
    const starts = rests.reduce((all, rest) => [...all, all[all.length - 1] + 11 + rest], [0]);
    const m = await hearing((t) => {
      const since = t - starts.findLast((at) => at <= t);
      return since < 0.01 ? 0.5 : since < 11 ? QUIET : 0;
    }, opens, behind);
    await m.until(starts[starts.length - 1] + 1 + (behind || 0));
    const heard = m.matches().map((e) => e.onsetTime);
    m.missed = starts.slice(1).filter((at) => !heard.some((t) => Math.abs(t - at) < 0.02)).length;
    m.renewed = m.b.asked.length - 1;
    return m;
  }

  test('a microphone that sends zeros whenever the room is quiet costs one new stream and at most one note', async () => {
    for (const [rest, opens] of [[0.9, 0.4], [1.4, 0.4], [2.5, 0.4], [3.2, 0.4], [2.3, 1.5], [3.2, 1.5], [5, 0.1], [12, 0.4], [20, 0.4]]) {
      const m = await play(Array(6).fill(rest), opens);
      const what = `rests of ${rest} s, ${opens} s for a new stream`;
      assert.ok(m.missed <= 1, `${what}: ${m.missed} of 6 first notes were not heard`);
      assert.equal(m.renewed, rest < 1 ? 0 : 1, `${what}: ${m.renewed} new streams`);
      assert.deepEqual(m.statuses(), ['starting', 'listening', ...(m.renewed ? ['recovering', 'listening'] : [])], what);
      m.mic.stop();
    }
    // The player stops to look at the sheet, for any time.
    const m = await play([0.6, 1.8, 7, 0.5, 2.4, 1.2, 4.5, 14, 0.8, 3.1, 20, 1.5, 9, 2.2]);
    assert.ok(m.missed <= 1 && m.renewed <= 2, `${m.missed} of 14 first notes were not heard, ${m.renewed} new streams`);
    m.mic.stop();
  });

  test('the rests of a microphone known for its zeros: the state says silent, but nothing warns before ten seconds of them', async () => {
    const rests = [[11, 12.4], [22, 23.5], [34, 43.5], [55, 67], [78, 80], [91, 126], [127, 130]];
    const m = await hearing((t) => (rests.some(([from, to]) => t > from && t < to) ? 0 : QUIET));
    for (const [from, to, silent, warned] of [
      [23.2, 23.4, true, true], // it is not known yet: this may be a dead stream
      [23.9, 35.0, false, false],
      [35.4, 43.4, true, false],
      [43.9, 56.0, false, false],
      [56.4, 64.9, true, false],
      [65.4, 66.9, true, true], // somebody may have switched it off after all
      [67.4, 79.0, false, false],
      [79.4, 79.9, true, false],
      [124.0, 125.9, true, true], // a long break, in which the stream was replaced
      [128.4, 129.9, true, false], // one second of sound later: it is the microphone that it was
    ]) {
      await m.until(from);
      const first = m.states.length - 1;
      await m.until(to);
      const said = m.states.slice(first).map((x) => [x.silent, warningCodes(x).includes('no-sound')]);
      for (const pair of said) assert.deepEqual(pair, [silent, warned], `between ${from} and ${to} s`);
    }
    assert.equal(m.b.asked.length, 3);
    m.mic.stop();
  });

  test('the same while the engine is behind, as on a slow phone: what it says of a rest comes when the rest is over', async () => {
    for (const behind of [0.6, 1.5, 2.5]) {
      for (const rest of [1.4, 2.5, 5]) {
        const m = await play(Array(6).fill(rest), 0.4, behind);
        const what = `rests of ${rest} s, ${behind} s behind`;
        assert.ok(m.missed <= 1, `${what}: ${m.missed} of 6 first notes were not heard`);
        assert.equal(m.renewed, 1, `${what}: ${m.renewed} new streams`);
        m.mic.stop();
      }
    }
  });

  test('sound that comes back by itself after more than a second of zeros: no dead stream, and patience is half a minute', async () => {
    const silent = (t) => (t > 11 && t < 12.4) || (t > 20 && t < 22) || (t > 30 && t < 58) || (t > 110 && t < 116);
    const m = await hearing((t, _age, n) => (silent(t) || (t > 70 && n < 2) ? 0 : QUIET));
    await m.until(28);
    assert.equal(m.b.asked.length, 2, 'the first rest cost a new stream, the second one ended before patience did');
    await m.until(70);
    assert.equal(m.b.asked.length, 2, 'so a rest of 28 seconds costs none');
    await m.until(99);
    assert.equal(m.mic.state.status, 'listening');
    assert.deepEqual(warningCodes(m.mic.state), ['low-sample-rate', 'no-sound'], 'the page can say meanwhile that nothing is heard');
    await m.until(103);
    assert.equal(m.b.asked.length, 3, 'and should it die after all, it is replaced');
    assert.ok(m.began(2) > 100 && m.began(2) < 101.5, `after ${m.began(2) - 70} s`);
    assert.equal(m.mic.state.silent, false);
    await m.until(117);
    assert.equal(m.b.asked.length, 3, 'a stream that brought sound at once does not make it impatient again');
    m.mic.stop();
  });

  test('a new stream that carries a moment of noise and then nothing is as silent as the old one: no third one', async () => {
    for (const moment of [0.1, 0.6, 1.1]) { // a gate that opens when it is switched on
      const played = (t, n) => t < 11 || (t > 60 && (t < 75 || n > 1)); // nobody plays for most of a minute; later that stream dies
      const m = await hearing((t, age, n) => (played(t, n) || (n > 0 && age < moment) ? QUIET : 0));
      await m.until(59);
      assert.equal(m.b.asked.length, 2, `${moment} s of noise`);
      assert.deepEqual(warningCodes(m.mic.state), ['low-sample-rate', 'no-sound']);
      await m.until(61);
      assert.equal(m.mic.state.silent, false);
      await m.until(107);
      assert.equal(m.b.asked.length, 3, 'however long the first sound took, a dead stream is found out within half a minute');
      m.mic.stop();
    }
  });

  test('a headset that needs seconds until a new stream brings sound is given them, and is replaced when that one dies too', async () => {
    const m = await hearing((t, age, n) => ((n === 0 && t < 11) || (n > 0 && age > 3 && age < 20) ? QUIET : 0));
    await m.until(75);
    const deaf = [1, 2].map((n) => m.began(n + 1) - m.began(n) - 20);
    assert.ok(deaf.every((s) => s > 6 && s < 10), `replaced after ${deaf} s without sound`);
    m.mic.stop();
  });

  test('time in which no new stream could come is not counted: the next one that dies is replaced as soon as any', async () => {
    const away = async (m, seconds, meanwhile = () => {}) => { // the stream dies at 11 s, while the page is hidden
      const doc = m.b.env.document;
      await m.until(10.5);
      doc.visibilityState = 'hidden';
      await meanwhile(m.b.streams[0].track);
      await m.until(11 + seconds);
      assert.equal(m.b.asked.length, 1);
      doc.visibilityState = 'visible';
    };
    const taken = (b) => (call) => (call === 2 ? named('NotReadableError') : null); // by the app that was in front meanwhile
    for (const [what, opens, happen, most] of [
      ['the page was hidden for 3 s', 0.4, (m) => away(m, 3), 4],
      ['the page was hidden for 20 s', 0.4, (m) => away(m, 20), 4],
      ['the page was hidden for 200 s', 0.4, (m) => away(m, 200), 4],
      ['it was hidden for 20 s, and the first try after that failed', 0.4, (m) => (m.b.refuse = taken(m.b)) && away(m, 20), 6],
      ['it was hidden for 20 s, and in that time there was a call', 0.4, (m) => away(m, 20, async (track) => {
        await m.until(15);
        track.mute();
        await m.until(25);
        track.mute(false);
      }), 2],
      ['the browser asked the player, who answered after 12 s', (n) => (n === 1 ? 12 : 0.4), () => {}, 6.5],
    ]) {
      const dies = [11, Infinity, Infinity]; // when each stream goes dead
      const m = await hearing((t, _age, n) => (t < dies[n] ? QUIET : 0), opens);
      await happen(m);
      const replaced = () => m.b.streams.length === 2 && m.mic.state.status === 'listening';
      for (let i = 0; i < 300 && !replaced(); i++) await m.b.run(100);
      assert.ok(replaced(), what);
      dies[1] = m.b.ms / 1000 + 10; // in sight of the player
      await m.until(dies[1] + 8);
      assert.equal(m.b.streams.length, 3, `${what}: no new stream within 8 s`);
      const deaf = m.began(2) - dies[1];
      assert.ok(deaf < most, `${what}: the next stream that died was replaced after ${deaf} s`);
      assert.equal(m.mic.state.silent, false);
      m.mic.stop();
    }
  });

  test('sound that is back before the page is seen again: the new stream took no time, and the next rest has its two seconds', async () => {
    for (const still of [false, true]) { // whether the context stands still while the page is hidden, and does not say so
      const m = await hearing((t) => ((t > 11 && t < 14) || (t > 45 && t < 46.8) ? 0 : QUIET), 0);
      const doc = m.b.env.document;
      await m.until(10.5);
      doc.visibilityState = 'hidden';
      await m.until(15);
      m.b.contexts[0].stalled = still;
      await m.until(31);
      m.b.contexts[0].stalled = false;
      doc.visibilityState = 'visible';
      await m.until(still ? 48 + 16 : 48);
      assert.equal(m.b.asked.length, 2, still ? 'with a context that stood still' : 'with a context that ran on');
      assert.equal(m.mic.state.status, 'listening');
      m.mic.stop();
    }
  });

  test('what was learned about one microphone does not count for the next, nor after the system had it', async () => {
    const gated = (t) => (t > 11 && t < 12.4) || (t > 20 && t < 22); // by the second rest it has shown that zeros are its way
    const unplug = (m) => m.b.streams[1].track.end();
    const call = async (m) => {
      m.b.streams[1].track.mute();
      await m.b.run(3000);
      m.b.streams[1].track.mute(false);
    };
    const late = (age, n) => n === 2 && age < 3; // the next microphone has its first sound after three seconds
    for (const [what, at, happen, silent] of [
      ['it was unplugged', 30, unplug, (t, age, n) => gated(t) || late(age, n)],
      ['it was unplugged in its first rest', 16, unplug, (t, age, n) => (t > 11 && n < 2) || late(age, n)],
      ['a call came and went', 30, call, gated],
      ['a call came as soon as the new stream did', 12.7, call, (t) => t > 11 && t < 12.4],
    ]) {
      let dying = -1; // the number of the stream that goes dead in the end
      const m = await hearing((t, age, n) => (silent(t, age, n) || n === dying ? 0 : QUIET));
      await m.until(at);
      assert.equal(m.b.asked.length, 2, what);
      await happen(m);
      await m.until(40);
      dying = m.b.streams.length - 1;
      await m.b.run(2500);
      assert.equal(m.b.streams.length, dying + 2, `${what}: a new stream after a second of zeros`);
      assert.equal(m.mic.state.status, 'listening');
      assert.equal(m.mic.state.silent, false);
      m.mic.stop();
    }
  });

  test('a microphone that is silent from the start is listened to after five seconds, as it is; no new stream', async () => {
    const m = makeMic();
    m.b.signal = () => 0;
    const state = await m.start(10000);
    assert.equal(state.status, 'listening');
    assert.equal(state.silent, true, 'the state that says listening says silent too');
    assert.ok(m.b.ms >= 5000 && m.b.ms < 6000, `listening after ${m.b.ms} ms`);
    await m.b.run(500);
    assert.deepEqual(warningCodes(m.mic.state), ['no-sound']);
    await m.b.run(20000);
    assert.deepEqual(m.statuses(), ['starting', 'listening']);
    assert.equal(m.b.asked.length, 1, 'it was never heard: a new stream would be no different');
    m.mic.stop();
  });

  test('a microphone that is slow to deliver its first sound: starting until the sound is there, and it is kept', async () => {
    for (const seconds of [1.5, 2.5, 4]) {
      const m = makeMic();
      const room = bursts([]);
      m.b.signal = (n) => (n < seconds * RATE ? 0 : room(n)); // a headset that changes its mode sends zeros meanwhile
      const state = await m.start(10000);
      assert.equal(state.status, 'listening');
      assert.equal(state.silent, false);
      assert.deepEqual(state.warnings, []);
      assert.ok(m.b.ms >= seconds * 1000 && m.b.ms < seconds * 1000 + 300, `listening after ${m.b.ms} ms`);
      await m.b.run(3000);
      assert.equal(m.b.asked.length, 1);
      assert.deepEqual(m.statuses(), ['starting', 'listening']);
      m.mic.stop();
    }
  });

  test('audio that never comes back: device-lost', async () => {
    const m = await listening();
    m.b.contexts[0].stalled = true;
    await m.b.run(12000);
    assert.equal(m.mic.state.error.code, 'device-lost');
    assert.equal(m.mic.state.error.message, 'The microphone stopped sending sound.');
    assert.equal(m.b.asked.length, 4, 'three tries');
    assert.ok(allReleased(m.b));
  });

  test('the browser refuses the new stream: asked once, and the error is the refusal, not a lost microphone', async () => {
    const m = await listening();
    m.b.refuse = named('NotAllowedError', 'Permission denied');
    m.b.streams[0].track.end();
    await m.b.run(300);
    const state = m.mic.state;
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'recovering', 'error']);
    assert.deepEqual(state.error, describeError('permission-denied', m.b.refuse));
    assert.equal(m.b.asked.length, 2, 'asking again would only put the question to the player again');
    assert.ok(allReleased(m.b));
    // The same in a frame that lost the microphone.
    const framed = await listening();
    const says = { visibilityState: 'visible', featurePolicy: { allowsFeature: () => false } };
    Object.assign(framed.b.env, { top: {}, self: {}, document: says });
    framed.b.refuse = named('NotAllowedError');
    framed.b.streams[0].track.end();
    await framed.b.run(300);
    assert.equal(framed.mic.state.error.code, 'blocked-by-embedder');
    assert.equal(framed.b.asked.length, 2);
  });

  test('ScriptProcessorNode route, the track ends while the page is busy nine tenths of the time: the new stream is kept', async () => {
    const m = makeMic();
    m.b.worklet = 'missing';
    m.mic.setTarget(targetFor(3));
    await m.start();
    await m.b.run(1000);
    const busy = async (ms) => {
      for (let t = 0; t < ms; t += 1000) {
        m.b.pageBusy = true;
        await m.b.run(900);
        m.b.pageBusy = false;
        await m.b.run(100);
      }
    };
    await busy(2000);
    m.b.signal = bursts([20 * RATE]);
    m.b.streams[0].track.end();
    await busy(15000);
    // No buffer came through to the engine in all that time, but the node's events show that the microphone runs.
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'recovering', 'listening']);
    assert.equal(m.b.asked.length, 2);
    assert.equal(m.b.streams[1].track.readyState, 'live');
    await m.b.run(8000); // the page is free again
    assert.deepEqual(m.matches().map((e) => e.id), [3]);
    assert.ok(Math.abs(m.matches()[0].onsetTime - m.timeOf(20 * RATE)) < 1e-9);
    assert.equal(m.mic.state.status, 'listening');
    m.mic.stop();
  });

  test('a hidden page waits: a browser gives a stream only to a page that is seen', async () => {
    const m = await listening();
    m.b.env.document.visibilityState = 'hidden';
    m.b.streams[0].track.end();
    await m.b.run(20000);
    assert.equal(m.mic.state.status, 'recovering');
    assert.equal(m.b.asked.length, 1, 'no new stream is asked for while hidden');
    m.b.env.document.visibilityState = 'visible';
    await m.b.run(1200);
    assert.equal(m.mic.state.status, 'listening');
    await backToListening(m);
  });

  test('a hidden page whose audio is held back is not in trouble', async () => {
    const m = await listening();
    m.b.env.document.visibilityState = 'hidden';
    m.b.contexts[0].state = 'suspended';
    m.b.resume = 'rejects';
    await m.b.run(30000);
    assert.deepEqual(m.statuses(), ['starting', 'listening']);
    m.b.env.document.visibilityState = 'visible';
    m.b.resume = 'ok';
    await m.b.run(3000);
    assert.deepEqual(m.statuses(), ['starting', 'listening'], 'back on screen, the context is resumed and all is well');
    assert.equal(m.b.contexts[0].state, 'running');
    assert.equal(m.b.asked.length, 1);
  });

  test('a page that was frozen gives no verdict on the time it missed', async () => {
    const m = await listening();
    m.b.frozen = true;
    await m.b.run(60000);
    m.b.frozen = false;
    await m.b.run(3000);
    assert.deepEqual(m.statuses(), ['starting', 'listening']);
    assert.equal(m.b.asked.length, 1);
  });

  test('after a freeze the browser says resume: the engine starts afresh and the hole is counted', async () => {
    const m = await listening();
    m.b.frozen = true;
    await m.b.run(8000);
    m.b.frozen = false;
    m.b.documentEvent('resume');
    await m.b.run(1000);
    assert.deepEqual(m.statuses(), ['starting', 'listening']);
    assert.equal(m.b.asked.length, 1);
    assert.equal(m.mic.state.lostBlocks, 1, 'the context stood still: no frame number shows the eight seconds');
    assert.deepEqual(warningCodes(m.mic.state), ['blocks-lost']);
    const p = await m.profile();
    assert.equal(p.resets, 1);
    assert.equal(p.target, 3);
    m.mic.stop();
    assert.deepEqual(m.b.env.document.listeners.resume, [], 'stop() takes its listener off the document');
  });

  test('stop() while recovering ends it, and a stream that arrives afterwards is let go', async () => {
    const m = await listening();
    m.b.hold = true;
    m.b.streams[0].track.end();
    await m.b.run(300);
    assert.equal(m.mic.state.status, 'recovering');
    m.mic.stop();
    m.b.release();
    await m.b.run(5000);
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'recovering', 'idle']);
    assert.equal(m.b.streams.length, 2);
    assert.ok(allReleased(m.b));
  });
});

describe('mic: the microphone to ask for', () => {
  const demand = (id) => ({ audio: { ...RAW.audio, deviceId: { exact: id } } });
  const off = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: RATE, channelCount: 1 };
  const on = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, sampleRate: RATE, channelCount: 1 };
  const gone = () => [named('OverconstrainedError', ''), named('NotFoundError', 'Requested device not found')];
  /** Of the devices only `there` can be started, each with its own answer to getSettings(); without a name it is the first. */
  const devices = (b, there) => {
    const picked = (call) => (b.asked[call - 1].audio.deviceId || { exact: there[0] }).exact;
    b.refuse = (call) => (there.includes(picked(call)) ? null : named('OverconstrainedError', ''));
    b.settings = (call) => ({ ...off, deviceId: picked(call) });
  };

  test('setDevice(id) counts from the next stream on: for start() and for a recovery, over stop(), until it is changed', async () => {
    const m = makeMic();
    m.mic.setDevice('usb');
    assert.deepEqual([m.b.asked.length, m.states.length], [0, 0], 'it does nothing by itself');
    m.mic.start();
    assert.deepEqual(m.b.asked, [demand('usb')], 'asked for by name, inside the tap: Chromium takes no notice of a mere wish');
    await m.start();
    m.mic.setDevice('phone');
    await m.b.run(1000);
    assert.equal(m.b.asked.length, 1);
    assert.equal(m.b.streams[0].track.readyState, 'live', 'the stream that is running stays as it is');
    m.b.streams[0].track.end();
    await m.b.run(600);
    assert.deepEqual(m.b.asked.slice(1), [demand('phone')]);
    m.mic.stop();
    await m.start();
    assert.deepEqual(m.b.asked.slice(2), [demand('phone')], 'stop() does not forget it');
    m.mic.setDevice('');
    m.mic.stop();
    await m.start();
    assert.deepEqual(m.b.asked.slice(3), [RAW], 'the browser chooses');
    assert.deepEqual(m.statuses().filter((status) => status === 'error'), []);
    m.mic.stop();
  });

  test('every try of a recovery asks for the microphone that was named last, whatever the recovery is for', async () => {
    for (const trouble of ['silent', 'ended', 'stalled']) {
      const m = makeMic();
      m.mic.setDevice('usb');
      await m.start();
      m.b.refuse = named('NotReadableError', 'Could not start audio source'); // it is being plugged in
      if (trouble === 'silent') m.b.streams[0].track.enabled = false;
      else if (trouble === 'ended') m.b.streams[0].track.end();
      else m.b.contexts[0].stalled = true;
      for (let t = 0; t < 4000 && m.b.asked.length < 2; t += 10) await m.b.run(10);
      m.mic.setDevice('other');
      m.b.refuse = null;
      m.b.contexts[0].stalled = false;
      await m.b.run(1500);
      assert.deepEqual(m.b.asked, [demand('usb'), demand('usb'), demand('other')], trouble);
      assert.equal(m.mic.state.status, 'listening');
      m.mic.stop();
    }
  });

  test('the second request, made when voice processing was on, asks for the same microphone', async () => {
    const m = makeMic();
    m.b.settings = (call) => ({ ...(call === 1 ? on : off), deviceId: 'usb' });
    m.mic.setDevice('usb');
    await m.start();
    assert.deepEqual(m.b.asked, [demand('usb'), demand('usb')]);
    assert.deepEqual(m.b.streams.map((stream) => stream.track.readyState), ['ended', 'live']);
    assert.deepEqual(m.mic.state.warnings, []);
    assert.equal(m.mic.state.deviceId, 'usb');
    m.mic.stop();
    // Where the browser had to choose, the device that is not there is not asked for again.
    for (const error of gone()) {
      const other = makeMic();
      other.b.refuse = (call) => (call === 1 ? error : null);
      other.b.settings = (call) => ({ ...(call === 2 ? on : off), deviceId: 'default' });
      other.mic.setDevice('usb');
      await other.start();
      assert.deepEqual(other.b.asked, [demand('usb'), RAW, RAW]);
      assert.deepEqual(other.mic.state.warnings, []);
      other.mic.stop();
      assert.ok(allReleased(other.b));
    }
  });

  test('the picked microphone works while the browser\'s own choice cannot be started: that one is never asked for', async () => {
    const m = makeMic();
    m.b.refuse = (call) => (m.b.asked[call - 1].audio.deviceId ? null : named('NotReadableError', 'Could not start audio source'));
    m.b.settings = { ...off, deviceId: 'usb' };
    m.mic.setDevice('usb');
    const state = await m.start();
    assert.equal(state.status, 'listening');
    m.b.streams[0].track.end();
    await m.b.run(600);
    assert.deepEqual(m.b.asked, [demand('usb'), demand('usb')]);
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'recovering', 'listening']);
    m.mic.stop();
    assert.ok(allReleased(m.b));
  });

  test('a picked microphone that has gone is no error: the browser is asked again at once, and chooses', async () => {
    for (const error of gone()) {
      const m = makeMic();
      m.b.refuse = (call) => (m.b.asked[call - 1].audio.deviceId ? error : null);
      m.b.settings = { ...off, deviceId: 'default' };
      m.mic.setDevice('usb');
      m.mic.start();
      await settle();
      assert.deepEqual([m.b.ms, m.b.asked], [0, [demand('usb'), RAW]], 'no time has gone by');
      const state = await m.start();
      assert.equal(state.status, 'listening');
      assert.deepEqual([state.error, state.warnings], [null, []]);
      assert.equal(state.deviceId, 'default', 'the state says which one it is');
      m.b.streams[0].track.end();
      await m.b.run(600);
      assert.deepEqual(m.b.asked.slice(2), [demand('usb'), RAW], 'the same at a recovery: it may be there again');
      assert.deepEqual(m.statuses(), ['starting', 'listening', 'recovering', 'listening']);
      m.mic.stop();
      assert.ok(allReleased(m.b));
    }
    // With no microphone at all it is one.
    const m = makeMic();
    m.b.refuse = named('NotFoundError', 'Requested device not found');
    m.mic.setDevice('usb');
    const state = await m.start();
    assert.equal(state.error.code, 'no-microphone');
    assert.deepEqual(m.b.asked, [demand('usb'), RAW]);
  });

  test('any other answer to the request for the picked microphone counts: no other one is asked for in its place', async () => {
    const codes = { NotReadableError: 'microphone-busy', NotAllowedError: 'permission-denied', TypeError: 'unknown' };
    for (const [name, code] of Object.entries(codes)) {
      const m = makeMic();
      m.b.refuse = (call) => (m.b.asked[call - 1].audio.deviceId ? named(name) : null);
      m.mic.setDevice('usb');
      const state = await m.start();
      assert.equal(state.error.code, code);
      assert.deepEqual(m.b.asked, [demand('usb')]);
    }
    // Nor is one after stop(): the browser would show its sign for a recording that nobody wants.
    const m = makeMic();
    m.b.hold = true;
    m.b.refuse = named('OverconstrainedError', '');
    m.mic.setDevice('usb');
    const started = m.mic.start();
    await settle();
    m.mic.stop();
    m.b.release();
    await m.b.run(1000);
    assert.equal((await started).status, 'idle');
    assert.deepEqual(m.b.asked, [demand('usb')]);
  });

  test('state.deviceId is the microphone in use, by the name that setDevice() takes', async () => {
    const m = makeMic();
    devices(m.b, ['built-in', 'usb']);
    assert.equal(m.mic.state.deviceId, '');
    assert.equal((await m.start()).deviceId, 'built-in', 'the one that the browser chose');
    m.mic.setDevice('usb');
    await m.b.run(500);
    assert.equal(m.mic.state.deviceId, 'built-in', 'the stream that is running stays');
    m.b.streams[0].track.end();
    await m.b.run(600);
    assert.equal(m.mic.state.deviceId, 'usb');
    devices(m.b, ['built-in']); // it is unplugged
    m.b.streams[1].track.end();
    await m.b.run(600);
    assert.deepEqual([m.mic.state.status, m.mic.state.deviceId], ['listening', 'built-in']);
    m.mic.stop();
    assert.equal(m.mic.state.deviceId, '');
    // A browser that does not say which device it gave.
    m.b.settings = off;
    m.b.refuse = null;
    assert.equal((await m.start()).deviceId, '');
    m.mic.stop();
  });

  test('what is not a string is no name: the browser chooses', async () => {
    for (const id of [undefined, null, 0, 7, true, {}, ['usb'], { exact: 'usb' }, () => 'usb', '']) {
      const m = makeMic();
      m.mic.setDevice('usb');
      m.mic.setDevice(id);
      await m.start();
      assert.deepEqual(m.b.asked, [RAW], String(id));
      m.mic.stop();
    }
  });
});

describe('mic: the system holds the microphone back (a call, Siri, another app)', () => {
  /** Listening with target 3 to a stream with a strike at each of the given samples. */
  async function listening(strikes = []) {
    const m = makeMic();
    m.b.signal = bursts(strikes);
    m.mic.setTarget(targetFor(3));
    await m.start();
    await m.b.run(500);
    assert.equal(m.mic.state.level, -90.3);
    return m;
  }
  /** What a hold must leave alone, and what it must leave behind when it is over. */
  async function carriedOn(m) {
    assert.deepEqual(m.statuses(), ['starting', 'listening'], 'no recovery and no error');
    assert.equal(m.b.asked.length, 1, 'the stream is kept');
    assert.equal(m.b.streams[0].track.readyState, 'live');
    assert.equal(m.mic.state.lostBlocks, 1, 'the hole is counted');
    assert.deepEqual(warningCodes(m.mic.state), ['blocks-lost']);
    assert.equal(m.mic.state.silent, false);
    const p = await m.profile();
    assert.equal(p.resets, 1, 'the engine starts afresh');
    assert.equal(p.lastTarget.id, 3, 'with its target');
  }

  test('a muted track: nothing is judged and nothing is asked for; a warning says why; it goes on when the track is unmuted', async () => {
    const strike = 30 * RATE;
    const m = await listening([strike]);
    const [track] = m.b.streams[0].getTracks();
    track.mute();
    assert.deepEqual(warningCodes(m.mic.state), ['interrupted']);
    assert.match(m.mic.state.warnings[0].message, SENTENCE);
    assert.equal(m.mic.state.status, 'listening');
    assert.equal(m.mic.state.level, -120, 'nothing is heard meanwhile');
    await m.b.run(20000);
    assert.equal(m.mic.state.silent, true, 'a muted track delivers exact zeros');
    assert.deepEqual(warningCodes(m.mic.state), ['interrupted'], 'and that is not a microphone without sound');
    assert.deepEqual(m.statuses(), ['starting', 'listening']);
    assert.equal(m.b.asked.length, 1);
    track.mute(false);
    assert.ok(!warningCodes(m.mic.state).includes('interrupted'));
    await m.b.run(500);
    await carriedOn(m);
    await m.b.run(12000);
    assert.deepEqual(m.matches().map((e) => e.id), [3]);
    assert.ok(Math.abs(m.matches()[0].onsetTime - m.timeOf(strike)) < 1e-9, 'and its clock is right');
    assert.equal(m.b.asked.length, 1);
    m.mic.stop();
  });

  test('the words for it: one short sentence that is right for a call and for a microphone that the player muted', async () => {
    // Desktop systems mute the track as well when the player presses the mute key or mutes the microphone in the sound settings.
    const m = await listening();
    m.b.streams[0].track.mute();
    const [{ message }] = m.mic.state.warnings;
    assert.match(message, SENTENCE);
    assert.equal(message.match(/[.!?]/g).length, 1, message);
    assert.ok(message.length <= 125, `${message.length} characters`);
    for (const cause of [/ muted /, / key /, / sound settings/, / call /, / another app/]) assert.match(message, cause);
    m.mic.stop();
  });

  for (const state of ['interrupted', 'suspended']) {
    test(`a context that the system has ${state} and that cannot be resumed for a while: the same`, async () => {
      const m = await listening();
      const [ctx] = m.b.contexts;
      m.b.resume = 'rejects';
      ctx.become(state);
      await settle();
      assert.deepEqual(warningCodes(m.mic.state), ['interrupted']);
      assert.equal(m.mic.state.level, -120);
      await m.b.run(20000);
      assert.deepEqual(m.statuses(), ['starting', 'listening']);
      assert.equal(m.b.asked.length, 1);
      assert.ok(ctx.resumes > 20, 'it is asked to resume at every look');
      m.b.resume = 'ok';
      await m.b.run(600);
      assert.equal(ctx.state, 'running');
      await carriedOn(m);
      await m.b.run(15000);
      assert.deepEqual(warningCodes(m.mic.state), [], 'ten seconds later nothing is left of it');
      m.mic.stop();
    });
  }

  test('start() from a tap while the context is stopped asks it to resume, and changes nothing else', async () => {
    // Some browsers let a context that the system stopped run again only from inside a tap.
    const m = await listening();
    const [ctx] = m.b.contexts;
    m.b.resume = 'rejects';
    ctx.become('interrupted');
    await m.b.run(1000);
    const [resumes, states] = [ctx.resumes, m.states.length];
    const state = await m.mic.start();
    assert.equal(ctx.resumes, resumes + 1);
    assert.equal(state, m.mic.state);
    assert.equal(m.states.length, states);
    assert.equal(m.b.asked.length, 1);
    m.mic.stop();
  });

  test('a microphone that stays dead after the system gave it back gets a moment, then one new stream', async () => {
    const m = await listening();
    const [track] = m.b.streams[0].getTracks();
    m.b.signal = bursts([30000]);
    track.mute();
    await m.b.run(5000);
    track.enabled = false; // the capture did not survive the interruption: zeros, though nothing is muted any more
    track.mute(false);
    await m.b.run(1400);
    assert.equal(m.mic.state.status, 'listening', 'a second and a half have not passed');
    assert.equal(m.b.asked.length, 1);
    await m.b.run(1000);
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'recovering', 'listening']);
    assert.equal(m.b.asked.length, 2);
    assert.equal(m.b.streams[0].track.readyState, 'ended');
    await m.b.run(1000);
    assert.deepEqual(m.matches().map((e) => e.id), [3]);
    assert.ok(Math.abs(m.matches()[0].onsetTime - m.timeOf(30000)) < 1e-9);
    m.mic.stop();
  });

  test('a track that ends while the system holds the microphone back is replaced when that is over', async () => {
    const m = await listening();
    const [track] = m.b.streams[0].getTracks();
    track.mute();
    await m.b.run(2000);
    m.b.contexts[0].state = 'interrupted';
    m.b.resume = 'rejects';
    track.end();
    assert.equal(m.mic.state.status, 'recovering');
    await m.b.run(10000);
    assert.equal(m.mic.state.status, 'recovering');
    assert.equal(m.b.asked.length, 1, 'no stream is asked for during a call');
    m.b.resume = 'ok';
    await m.b.run(1500);
    assert.equal(m.mic.state.status, 'listening');
    assert.equal(m.b.asked.length, 2);
    m.mic.stop();
  });
});

describe('mic: a capture processor that dies', () => {
  test('a capture node that is let go holds on to nothing: its handlers are gone, after stop() and after it died', async () => {
    // Chromium keeps the nodes of a closed context. Through a handler they would keep the session, its Worker and all.
    for (const end of [(m) => m.mic.stop(), (m, node) => node.crash()]) {
      const m = makeMic();
      await m.start();
      const node = m.b.contexts[0].nodes.find((each) => each.kind === 'capture');
      assert.equal(typeof node.onprocessorerror, 'function');
      assert.equal(typeof node.port.onmessage, 'function');
      end(m, node);
      assert.equal(node.onprocessorerror, null);
      assert.equal(node.port.onmessage, null);
      m.mic.stop();
    }
  });

  test('while listening: the ScriptProcessorNode takes over with the stream that is there; no microphone is called lost', async () => {
    const strike = 3 * RATE;
    const m = makeMic();
    m.b.signal = bursts([strike]);
    m.mic.setTarget(targetFor(3));
    await m.start();
    await m.b.run(500);
    const [ctx] = m.b.contexts;
    const capture = ctx.nodes.find((node) => node.kind === 'capture');
    capture.crash(); // its process() threw: the browser retires it and fires processorerror
    assert.equal(m.mic.state.path, 'script-worker');
    assert.deepEqual(warningCodes(m.mic.state), ['lossy-path']);
    assert.ok(m.b.logs.some((line) => line.includes('the capture processor stopped with an error')));
    await m.b.run(4000);
    assert.deepEqual(m.statuses(), ['starting', 'listening']);
    assert.equal(m.b.asked.length, 1);
    assert.equal(m.b.streams[0].track.readyState, 'live');
    const source = ctx.nodes.find((node) => node.kind === 'source');
    const script = ctx.nodes.find((node) => node.kind === 'script');
    assert.deepEqual([...source.to], [script], 'the source feeds the new node and no longer the dead one');
    assert.ok(m.mic.state.lostBlocks > 0, 'what was lost in between is counted');
    assert.deepEqual(m.matches().map((e) => e.id), [3], 'and the engine hears on');
    assert.ok(Math.abs(m.matches()[0].onsetTime - m.timeOf(strike)) < 1e-9);
    m.mic.stop();
    assert.ok(allReleased(m.b));
  });

  test('at once (its constructor throws): start() ends on the ScriptProcessorNode route', async () => {
    const m = makeMic({ processorDies: true });
    const state = await m.start(3000);
    assert.equal(state.status, 'listening');
    assert.equal(state.path, 'script-worker');
    assert.deepEqual(warningCodes(state), ['lossy-path']);
    assert.equal(m.b.asked.length, 1);
    m.mic.stop();
  });

  test('and no ScriptProcessorNode either: unsupported', async () => {
    const m = makeMic({ noScriptProcessor: true });
    await m.start();
    m.b.contexts[0].nodes.find((node) => node.kind === 'capture').crash();
    assert.equal(m.mic.state.error.code, 'unsupported');
    assert.ok(allReleased(m.b));
  });
});

describe('mic: an engine in trouble', () => {
  test('one exception in process(): logged, the engine reset, the page keeps listening and hears the next strike', async () => {
    const m = makeMic();
    m.b.signal = bursts([60000]);
    m.mic.setTarget(targetFor(2));
    await m.start();
    await m.b.run(300);
    m.mic.setOptions({ stub: { throwInProcess: 1 } });
    await m.b.run(1700);
    assert.deepEqual(m.statuses(), ['starting', 'listening']);
    assert.ok(m.b.logs.some((line) => line.includes('engine trouble') && line.includes('told to throw in process')));
    const p = await m.profile();
    assert.equal(p.resets, 1);
    assert.deepEqual(m.matches().map((e) => e.id), [2], 'the engine got its target again');
    assert.ok(Math.abs(m.matches()[0].onsetTime - m.timeOf(60000)) < 1e-9, 'and its clock was set right');
    m.mic.stop();
  });

  test('an engine that keeps throwing: engine-failed, everything released', async () => {
    const m = makeMic();
    await m.start();
    m.mic.setOptions({ stub: { throwInProcess: Infinity } });
    await m.b.run(500);
    const state = m.mic.state;
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'error']);
    assert.equal(state.error.code, 'engine-failed');
    assert.equal(state.error.message, 'The part of this app that recognises notes stopped working.');
    assert.match(state.error.hint, SENTENCE);
    assert.match(state.error.detail, /told to throw in process/);
    assert.ok(allReleased(m.b));
    assert.equal((await m.start()).status, 'listening', 'a new start gets a new engine');
    m.mic.stop();
  });

  test('the same with the engine on the page\'s own thread: the page is not taken down', async () => {
    const m = makeMic();
    m.b.env.Worker = undefined;
    await m.start();
    m.mic.setOptions({ stub: { throwInProcess: 2 } });
    await m.b.run(500);
    assert.equal(m.mic.state.status, 'listening');
    m.mic.setOptions({ stub: { throwInProcess: Infinity } });
    await m.b.run(500);
    assert.equal(m.mic.state.error.code, 'engine-failed');
    assert.ok(allReleased(m.b));
  });

  for (const [route, prepare] of [
    ['worklet-worker', () => {}], ['worklet-relay', (b) => (b.directLine = 'throws')], ['worklet-main', (b) => (b.env.Worker = undefined)],
    ['script-worker', (b) => (b.env.AudioWorkletNode = undefined)],
    ['script-main', (b) => Object.assign(b.env, { Worker: undefined, AudioWorkletNode: undefined })],
  ]) {
    test(`the computer sleeps while the engine is in the middle of a block (${route}): it hears on at once`, async (t) => {
      const clocks = { ahead: 0 };
      for (const clock of [Date, performance]) {
        const real = clock.now.bind(clock);
        t.mock.method(clock, 'now', () => real() + clocks.ahead);
      }
      let naps = []; // how long each of the next calls of process() is held up
      const m = makeMic({}, { urls: { engine: engineWith(() => (clocks.ahead += naps.shift() || 0)) } });
      prepare(m.b);
      m.mic.setTarget(targetFor(0));
      assert.equal((await m.start()).path, route);
      await m.b.run(1000);
      for (const sleep of [[3600000], [1500, 1500, 1500], [10000]]) {
        const { frames } = await m.profile();
        naps = sleep;
        await m.b.run(3000);
        assert.equal(naps.length, 0, 'it did sleep');
        const heard = ((await m.profile()).frames - frames) / RATE;
        assert.ok(heard > 2.8 && heard < 3.2, `${sleep} ms of sleep: ${heard.toFixed(2)} s of the next 3 s reached the engine`);
      }
      assert.equal(m.mic.state.lostBlocks, 0);
      assert.ok(!m.states.some((state) => warningCodes(state).includes('cannot-keep-up')), 'and the player is not told off');
      assert.deepEqual(m.statuses(), ['starting', 'listening']);
      m.mic.stop();
    });
  }

  test('an engine that falls behind: a warning while it does and for ten seconds after', async () => {
    const m = makeMic();
    await m.start();
    const [worker] = m.b.workers;
    const stats = { type: 'stats', frame: 0, lostBlocks: 0, silent: false, zeroFrames: 0, failures: 0, cpu: 1.5, latency: 0.03 };
    worker.onmessage({ data: { ...stats, lag: 0.9 } });
    assert.deepEqual(m.mic.state.warnings, [], 'under a second behind is nothing to tell');
    assert.equal(m.mic.state.cpu, 1.5);
    worker.onmessage({ data: { ...stats, lag: 1.2 } });
    assert.deepEqual(warningCodes(m.mic.state), ['cannot-keep-up']);
    assert.match(m.mic.state.warnings[0].message, SENTENCE);
    assert.ok(m.b.logs.some((line) => line.includes('the engine cannot keep up')));
    await m.b.run(9000);
    assert.deepEqual(warningCodes(m.mic.state), ['cannot-keep-up']);
    await m.b.run(1600);
    assert.deepEqual(m.mic.state.warnings, []);
    assert.equal(m.mic.state.status, 'listening');
    m.mic.stop();
  });

  for (const line of ['ok', 'throws']) {
    const route = line === 'ok' ? 'direct' : 'relayed';
    test(`a Worker that hangs while audio flows (${route}): engine-failed after six seconds, not a lost microphone`, async () => {
      const m = makeMic();
      m.b.directLine = line;
      await m.start();
      m.b.workers[0].stuck = true;
      await m.b.run(5500);
      assert.equal(m.mic.state.status, 'listening');
      await m.b.run(1500);
      assert.deepEqual(m.statuses(), ['starting', 'listening', 'error']);
      assert.equal(m.mic.state.error.code, 'engine-failed');
      assert.equal(m.b.asked.length, 1);
      assert.ok(allReleased(m.b));
    });
  }
});

describe('mic: pause and resume', () => {
  test('pause() stops feeding the engine and keeps the microphone; resume() carries on with the current target', async () => {
    const m = makeMic();
    m.b.signal = bursts([22050, 66150, 132300]); // strikes at 0.5, 1.5 and 3 seconds
    m.mic.setTarget(targetFor(0));
    await m.start();
    const t0 = m.b.contexts[0].currentTime;
    const at = async (seconds) => m.b.run(Math.round((seconds - (m.b.contexts[0].currentTime - t0)) * 1000));
    await at(1);
    assert.deepEqual(m.matches().map((e) => e.id), [0]);
    m.mic.pause();
    assert.equal(m.mic.state.status, 'paused');
    const fed = (await m.profile()).frames;
    await at(2.4); // the second strike falls into the pause
    assert.equal((await m.profile()).frames, fed, 'the engine was given nothing');
    assert.equal(m.matches().length, 1);
    assert.equal(m.b.streams[0].track.readyState, 'live', 'the microphone is kept');
    assert.equal(m.b.asked.length, 1);
    m.mic.resume();
    assert.equal(m.mic.state.status, 'listening');
    await at(3.6);
    assert.deepEqual(m.matches().map((e) => e.id), [0, 1], 'the page had answered the first match with target 1');
    assert.ok(Math.abs(m.matches()[1].onsetTime - m.timeOf(132300)) < 1e-9);
    assert.equal((await m.profile()).resets, 1, 'after a long pause the engine starts afresh');
    assert.equal(m.mic.state.lostBlocks, 0, 'a pause is not a loss');
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'paused', 'listening']);
    m.mic.stop();
  });

  test('no event reaches the page after pause() has returned, and the level reads -120 while paused', async () => {
    const seen = [];
    const m = makeMic({}, { onEvent: (event) => seen.push(event.type) });
    await m.start();
    await m.b.run(300);
    assert.equal(m.mic.state.level, -90.3);
    const [worker] = m.b.workers;
    const hear = { type: 'hear', time: 1, level: -20, notes: [] };
    const batch = { type: 'events', frame0: 0, events: [hear, { type: 'match', id: 1, time: 1, onsetTime: 1, confidence: 1 }] };
    m.mic.pause();
    assert.equal(m.mic.state.level, -120);
    const count = seen.length;
    worker.onmessage({ data: batch }); // made before the engine heard of the pause: it was on its way
    await m.b.run(1000);
    assert.equal(seen.length, count);
    assert.equal(m.mic.state.level, -120, 'and the level stays down');
    m.mic.resume();
    worker.onmessage({ data: batch });
    assert.equal(seen.length, count + 2, 'after resume() they flow again');
    assert.equal(m.mic.state.level, -20);
    m.mic.stop();
  });

  test('pause() from inside onEvent: the rest of the batch is dropped', async () => {
    const seen = [];
    const m = makeMic({}, {
      onEvent: (event) => {
        seen.push(event.type);
        if (event.type === 'mark') m.mic.pause();
      },
    });
    await m.start();
    m.mic.setOptions({ stub: { emit: [{ type: 'mark' }, { type: 'mark' }, { type: 'mark' }] } });
    await m.b.run(500);
    assert.equal(m.mic.state.status, 'paused');
    assert.equal(seen.filter((type) => type === 'mark').length, 1);
    assert.equal(seen[seen.length - 1], 'mark', 'and nothing after it');
    m.mic.stop();
  });

  test('pause() twice, resume() twice and resume() without pause change nothing', async () => {
    const m = makeMic();
    await m.start();
    m.mic.resume();
    m.mic.pause();
    m.mic.pause();
    m.mic.resume();
    m.mic.resume();
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'paused', 'listening']);
  });

  test('pause() while starting: start() ends in paused, and the engine is fed nothing until resume()', async () => {
    const m = makeMic();
    let state = null;
    m.mic.start().then((reached) => (state = reached));
    m.mic.pause();
    await settle(20);
    await m.b.run(1000);
    assert.equal(state.status, 'paused');
    assert.deepEqual(m.statuses(), ['starting', 'paused']);
    assert.equal((await m.profile()).frames, 0);
    m.mic.resume();
    await m.b.run(500);
    assert.ok((await m.profile()).frames > 10000);
    assert.equal(m.mic.state.lostBlocks, 0);
  });

  test('pause() while idle is not remembered', async () => {
    const m = makeMic();
    m.mic.pause();
    assert.equal(m.states.length, 0);
    assert.equal((await m.start()).status, 'listening');
  });

  test('pause() while recovering: paused once the microphone is back', async () => {
    const m = makeMic();
    await m.start();
    m.b.streams[0].track.end();
    m.mic.pause();
    assert.equal(m.mic.state.status, 'recovering');
    await m.b.run(800);
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'recovering', 'paused']);
    m.mic.resume();
    assert.equal(m.mic.state.status, 'listening');
  });

  test('a call and a frozen page during a pause: no sound is reported as lost that nobody was listening to', async () => {
    const m = makeMic();
    await m.start();
    m.mic.pause();
    const [track] = m.b.streams[0].getTracks();
    track.mute();
    assert.deepEqual(warningCodes(m.mic.state), ['interrupted']);
    await m.b.run(5000);
    track.mute(false);
    await m.b.run(1000);
    m.b.frozen = true;
    await m.b.run(8000);
    m.b.frozen = false;
    m.b.documentEvent('resume');
    await m.b.run(1000);
    assert.equal(m.mic.state.lostBlocks, 0);
    assert.deepEqual(m.states.flatMap(warningCodes).filter((code) => code !== 'interrupted'), []);
    m.mic.resume();
    await m.b.run(1000);
    assert.equal(m.mic.state.lostBlocks, 0);
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'paused', 'listening']);
    assert.equal(m.b.asked.length, 1);
    m.mic.stop();
  });

  test('a microphone that goes silent while paused is still recovered', async () => {
    const m = makeMic();
    await m.start();
    m.mic.pause();
    m.b.streams[0].track.enabled = false;
    await m.b.run(2000);
    assert.deepEqual(m.statuses(), ['starting', 'listening', 'paused', 'recovering', 'paused']);
    assert.equal(m.b.asked.length, 2);
  });
});

describe('mic: the engine always holds the latest target and options', () => {
  test('a target set before start()', async () => {
    const m = makeMic();
    m.mic.setTarget(targetFor(5));
    await m.start();
    const p = await m.profile();
    assert.deepEqual(p.lastTarget, targetFor(5));
    assert.equal(p.targets, 1);
  });

  test('targets set while starting: the engine gets the last one, once', async () => {
    const m = makeMic();
    m.mic.setTarget(targetFor(5));
    let state = null;
    m.mic.start().then((reached) => (state = reached));
    m.mic.setTarget(targetFor(6));
    m.mic.setTarget(targetFor(7));
    await settle(20);
    await m.b.run(500);
    assert.equal(state.status, 'listening');
    let p = await m.profile();
    assert.equal(p.lastTarget.id, 7);
    assert.equal(p.targets, 1);
    m.mic.setTarget(targetFor(8));
    p = await m.profile();
    assert.equal(p.lastTarget.id, 8);
    assert.equal(p.targets, 2);
  });

  test('a target set at any moment of a start is the one the engine ends up with', async () => {
    for (let turns = 0; turns < 12; turns++) {
      const m = makeMic();
      m.mic.setTarget(targetFor(1));
      let state = null;
      m.mic.start().then((reached) => (state = reached));
      await settle(turns);
      m.mic.setTarget(targetFor(100 + turns));
      await settle(20);
      await m.b.run(300);
      assert.equal(state.status, 'listening');
      assert.equal((await m.profile()).lastTarget.id, 100 + turns);
      m.mic.stop();
    }
  });

  test('a target set while listening goes to the engine at once; null clears it', async () => {
    const m = makeMic();
    await m.start();
    m.mic.setTarget(targetFor(11));
    assert.equal((await m.profile()).target, 11);
    m.mic.setTarget(null);
    assert.equal((await m.profile()).lastTarget, null);
    m.mic.setTarget(undefined);
    assert.equal((await m.profile()).lastTarget, null);
  });

  for (const [where, prepare] of [['in the Worker', () => {}], ['on the page\'s own thread', (b) => (b.env.Worker = undefined)]]) {
    test(`what cannot be sent to the engine is refused at the door, and nothing is spoilt by it (the engine is ${where})`, async () => {
      const m = makeMic();
      prepare(m.b);
      const refused = () => {
        const why = (name) => ({ name: 'TypeError', message: new RegExp(`^${name}\\(\\): only plain data.*could not be cloned`) });
        assert.throws(() => m.mic.setTarget({ ...targetFor(6), draw: () => 1 }), why('setTarget'));
        assert.throws(() => m.mic.setTarget(() => 1), why('setTarget'));
        assert.throws(() => m.mic.setOptions({ octaveTolerant: false, callback: () => 1 }), why('setOptions'));
      };
      const holds = async (what) => {
        const p = await m.profile();
        assert.deepEqual(p.lastTarget, targetFor(5), what);
        assert.equal(p.targets, 1, what);
        assert.deepEqual(p.options, [{ octaveTolerant: true }], what);
      };
      m.mic.setTarget(targetFor(5));
      m.mic.setOptions({ octaveTolerant: true });
      refused(); // while idle
      assert.equal((await m.start()).status, 'listening');
      await holds('the engine has what was set before');
      refused();
      await settle();
      await holds('while listening the same');
      m.mic.stop();
      assert.equal((await m.start()).status, 'listening', 'no later start is spoilt');
      await holds('and it has the same again');
      m.mic.setTarget(null);
      assert.equal((await m.profile()).lastTarget, null, 'null clears it as ever');
      m.mic.stop();
    });

    test(`a copy is taken: what the page does to its own objects afterwards changes nothing (the engine is ${where})`, async () => {
      const m = makeMic();
      prepare(m.b);
      const target = targetFor(5);
      const options = { octaveTolerant: true, list: [1] };
      m.mic.setTarget(target);
      m.mic.setOptions(options);
      const spoil = () => {
        target.notes.push(99);
        target.draw = options.draw = () => 1;
        options.list.push(2);
      };
      spoil();
      assert.equal((await m.start()).status, 'listening');
      const p = await m.profile();
      assert.deepEqual(p.lastTarget, targetFor(5));
      assert.deepEqual(p.options, [{ octaveTolerant: true, list: [1] }]);
      m.mic.stop();
    });
  }

  test('a browser without structuredClone(): targets and options go through as they are', async () => {
    const m = makeMic({ env: { structuredClone: undefined } });
    m.mic.setTarget(targetFor(5));
    m.mic.setOptions({ octaveTolerant: true });
    await m.start();
    const p = await m.profile();
    assert.equal(p.lastTarget.id, 5);
    assert.deepEqual(p.options, [{ octaveTolerant: true }]);
    m.mic.stop();
  });

  test('resetEngine(): the engine forgets what it heard, gets the target again, and its clock is set right', async () => {
    const m = makeMic();
    m.b.signal = bursts([60000]);
    m.mic.setTarget(targetFor(4));
    await m.start();
    await m.b.run(500);
    m.mic.resetEngine();
    const p = await m.profile();
    assert.equal(p.resets, 1);
    assert.equal(p.targets, 2);
    assert.equal(p.target, 4);
    await m.b.run(1500);
    assert.deepEqual(m.matches().map((e) => e.id), [4]);
    assert.ok(Math.abs(m.matches()[0].onsetTime - m.timeOf(60000)) < 1e-9);
    assert.equal(m.mic.state.lostBlocks, 0);
  });

  test('options set before start() reach the engine merged; later ones go through as they are', async () => {
    const m = makeMic();
    m.mic.setOptions({ octaveTolerant: true });
    m.mic.setOptions({ sensitivity: 2 });
    await m.start();
    m.mic.setOptions({ sensitivity: 3 });
    assert.deepEqual((await m.profile()).options, [{ octaveTolerant: true, sensitivity: 2 }, { sensitivity: 3 }]);
    m.mic.stop();
    await m.start();
    assert.deepEqual((await m.profile()).options, [{ octaveTolerant: true, sensitivity: 3 }], 'a new engine gets them all');
  });

  test('engineOptions go to createEngine() with the context\'s sample rate', async () => {
    const m = makeMic({ sampleRate: 48000 }, { engineOptions: { octaveTolerant: true, profile: { tuning: -4 } } });
    const state = await m.start();
    assert.equal(state.sampleRate, 48000);
    const p = await m.profile();
    assert.equal(p.sampleRate, 48000);
    assert.equal(p.octaveTolerant, true);
    assert.deepEqual(p.profile, { tuning: -4 });
  });

  test('getProfile(): null without an engine, the profile with one, null when stop() comes first or no answer comes', async () => {
    const m = makeMic();
    assert.equal(await m.mic.getProfile(), null);
    await m.start();
    const profile = await m.mic.getProfile();
    assert.equal(profile.stub.sampleRate, RATE);
    const late = m.mic.getProfile();
    m.mic.stop();
    assert.equal(await late, null);
    assert.equal(await m.mic.getProfile(), null);

    await m.start();
    m.b.workers[1].stuck = true;
    let answer = 'pending';
    m.mic.getProfile().then((value) => (answer = value));
    await m.b.run(2900);
    assert.equal(answer, 'pending');
    await m.b.run(200);
    assert.equal(answer, null);
    m.mic.stop();
  });
});

describe('mic: warnings', () => {
  test('voice processing that stays on: the stream is asked for once more, then the player is told', async () => {
    const m = makeMic();
    m.b.settings = { echoCancellation: true, noiseSuppression: false, autoGainControl: 'on', sampleRate: 48000 };
    let kept = null; // the first stream, at the moment the second is asked for
    m.b.refuse = (call) => {
      if (call === 2) kept = m.b.streams[0].track.readyState;
      return null;
    };
    const state = await m.start();
    assert.equal(state.status, 'listening');
    assert.deepEqual(m.b.asked, [RAW, RAW]);
    assert.equal(kept, 'live', 'the first stream is kept until the second is there');
    assert.deepEqual(m.b.streams.map((stream) => stream.track.readyState), ['ended', 'live'], 'and let go then');
    assert.deepEqual(state.processing, { echoCancellation: true, noiseSuppression: false, autoGainControl: true });
    assert.deepEqual(warningCodes(state), ['processing-on']);
    assert.match(state.warnings[0].message, SENTENCE);
    assert.ok(Object.isFrozen(state.warnings[0]));
  });

  test('voice processing that is off at the second try: no warning', async () => {
    const m = makeMic();
    m.b.settings = (call) => ({ echoCancellation: call < 2, noiseSuppression: false, autoGainControl: false });
    const state = await m.start();
    assert.equal(m.b.asked.length, 2);
    assert.deepEqual(state.processing, { echoCancellation: false, noiseSuppression: false, autoGainControl: false });
    assert.deepEqual(state.warnings, []);
  });

  test('voice processing stays on and every further request fails: the microphone that worked is used, not lost', async () => {
    const m = makeMic();
    m.b.settings = { echoCancellation: true, noiseSuppression: false, autoGainControl: false, sampleRate: 48000 };
    m.b.refuse = (call) => (call > 1 ? named('NotReadableError', 'Could not start audio source') : null);
    const state = await m.start();
    assert.equal(state.status, 'listening', JSON.stringify(state.error));
    assert.deepEqual(m.b.asked, [RAW, RAW]);
    assert.deepEqual(warningCodes(state), ['processing-on']);
    assert.deepEqual(m.b.streams.map((stream) => stream.track.readyState), ['live']);
    await m.b.run(1000);
    assert.deepEqual(m.statuses(), ['starting', 'listening']);
    m.mic.stop();
    assert.ok(allReleased(m.b));
  });

  test('and when the second request never answers: the first stream is used after five seconds; a late one is let go', async () => {
    const m = makeMic();
    m.b.settings = { echoCancellation: true, noiseSuppression: false, autoGainControl: false, sampleRate: 48000 };
    m.b.hold = (call) => call > 1;
    const state = await m.start(10000);
    assert.equal(state.status, 'listening');
    assert.ok(m.b.ms >= 5000 && m.b.ms < 6000, `listening after ${m.b.ms} ms`);
    assert.equal(m.b.asked.length, 2);
    assert.deepEqual(warningCodes(state), ['processing-on']);
    m.b.release(); // the browser answers the second request after all
    await settle();
    assert.deepEqual(m.b.streams.map((stream) => stream.track.readyState), ['live', 'ended']);
    m.mic.stop();
    assert.ok(allReleased(m.b));
  });

  test('stop() while the second request is under way: both streams are let go', async () => {
    const m = makeMic();
    m.b.settings = { echoCancellation: true, noiseSuppression: false, autoGainControl: false, sampleRate: 48000 };
    m.b.hold = (call) => call > 1;
    let state = null;
    m.mic.start().then((reached) => (state = reached));
    await settle(20);
    await m.b.run(1000);
    assert.equal(m.b.asked.length, 2);
    m.mic.stop();
    await settle();
    assert.equal(state.status, 'idle');
    assert.deepEqual(m.b.streams.map((stream) => stream.track.readyState), ['ended']);
    m.b.release();
    await settle();
    assert.deepEqual(m.b.streams.map((stream) => stream.track.readyState), ['ended', 'ended']);
    assert.equal(m.b.timers.length, 0);
  });

  test('a browser that says nothing about processing: null, no second request, no warning', async () => {
    const m = makeMic();
    m.b.settings = { deviceId: 'x' };
    const state = await m.start();
    assert.equal(m.b.asked.length, 1);
    assert.deepEqual(state.processing, { echoCancellation: null, noiseSuppression: null, autoGainControl: null });
    assert.deepEqual(state.warnings, []);
  });

  test('a low sample rate, of the context or of the microphone', async () => {
    const low = makeMic({ sampleRate: 16000 });
    const state = await low.start();
    assert.equal(state.sampleRate, 16000);
    assert.deepEqual(warningCodes(state), ['low-sample-rate']);
    const headset = makeMic({ sampleRate: 48000 });
    headset.b.settings = { echoCancellation: false, sampleRate: 16000 };
    assert.deepEqual(warningCodes(await headset.start()), ['low-sample-rate']);
    const fine = makeMic({ sampleRate: 32000 });
    assert.deepEqual(warningCodes(await fine.start()), []);
  });

  test('a warning about the microphone goes away when a recovery brings a better one', async () => {
    const m = makeMic();
    m.b.settings = { echoCancellation: false, sampleRate: 8000 };
    assert.deepEqual(warningCodes(await m.start()), ['low-sample-rate']);
    m.b.settings = { echoCancellation: false, sampleRate: 48000 };
    m.b.label = 'Built-in microphone';
    m.b.streams[0].track.end();
    await m.b.run(800);
    assert.equal(m.mic.state.status, 'listening');
    assert.deepEqual(m.mic.state.warnings, []);
    assert.equal(m.mic.state.deviceLabel, 'Built-in microphone');
  });

  test('lost blocks are counted, and the warning about them goes away ten seconds after the last loss', async () => {
    const m = makeMic();
    await m.start();
    await m.b.run(12000);
    m.b.contexts[0].skip(3 * 1024); // the audio clock jumps: the samples in between never existed for us
    await m.b.run(300);
    assert.ok(m.mic.state.lostBlocks >= 3 && m.mic.state.lostBlocks <= 4, `lostBlocks ${m.mic.state.lostBlocks}`);
    assert.deepEqual(warningCodes(m.mic.state), ['blocks-lost']);
    assert.ok(m.b.logs.some((line) => line.includes('audio blocks lost so far')));
    await m.b.run(9000);
    assert.deepEqual(warningCodes(m.mic.state), ['blocks-lost']);
    await m.b.run(1500);
    assert.deepEqual(m.mic.state.warnings, []);
    assert.ok(m.mic.state.lostBlocks >= 3, 'the count stays');
    assert.equal(m.mic.state.status, 'listening');
  });
});

describe('mic: the sound for the page (record)', () => {
  /** makeMic() with every chunk of the tape written down. `prepare` changes the browser before anything runs. */
  function makeTaped({ setup = {}, prepare = () => {}, onTape = () => {}, ...options } = {}) {
    const chunks = [];
    const m = makeMic(setup, {
      ...options,
      onTape: (chunk) => {
        chunks.push(chunk);
        onTape(chunk);
      },
    });
    prepare(m.b);
    return { ...m, chunks };
  }
  /** The context frame at which the burst that is to be about `near` begins on the tape: where the sound passes half its height. */
  function burstOn(chunks, near) {
    const from = near - 2000;
    const at = soundOf(chunks, from, near + 2000).findIndex((value) => value > 0.25);
    return at < 0 ? NaN : from + at;
  }
  /** Whether each chunk but the first of a list begins where the one before it ends. */
  const joined = (chunks) => chunks.slice(1).map((chunk, i) => chunk.frame === chunks[i].frame + chunks[i].count * chunks[i].step);
  /** What the Workers were told about the tape, in order. */
  const askedFor = (b) => b.workers.flatMap((worker) => worker.received.filter((message) => message.type === 'tape').map(({ on }) => on));

  const routes = [
    ['worklet-worker', () => {}],
    ['worklet-relay', (b) => (b.directLine = 'throws')],
    ['worklet-main', (b) => (b.worker = 'throws')],
    ['script-worker', (b) => (b.worklet = 'missing')],
    ['script-main', (b) => Object.assign(b, { worklet: 'missing', worker: 'throws' })],
  ];
  for (const [route, prepare] of routes) {
    test(`${route}: the sound comes in chunks, and lies on the clock of the events`, async () => {
      const m = makeTaped({ prepare });
      const strikes = [40000, 100000, 160000];
      m.b.signal = bursts(strikes);
      m.mic.setTarget(targetFor(0));
      m.mic.record(true); // before there is an engine
      assert.equal((await m.start()).path, route);
      await m.b.run(4000);
      m.mic.record(false);
      await m.b.run(10);
      const count = m.chunks.length;
      assert.ok(count >= 4 && count <= 6, `${count} chunks in four seconds and some`);
      for (const chunk of m.chunks) {
        assert.deepEqual(Object.keys(chunk).sort(), ['count', 'data', 'frame', 'peak', 'step']);
        assert.ok(chunk.data.byteLength > 0, 'its bytes are the page\'s');
      }
      assert.ok(joined(m.chunks).every(Boolean), 'one piece of sound');
      assert.equal(m.matches().length, 3);
      for (const [i, strike] of strikes.entries()) {
        const { onsetTime } = m.matches()[i];
        assert.ok(Math.abs(burstOn(m.chunks, Math.round(m.timeOf(strike) * RATE)) - m.timeOf(strike) * RATE) <= 1, `strike ${i}`);
        assert.ok(Math.abs(burstOn(m.chunks, Math.round(onsetTime * RATE)) - onsetTime * RATE) <= 1, `its event ${i}`);
      }
      await m.b.run(3000);
      assert.equal(m.chunks.length, count, 'nothing after record(false)');
      m.mic.stop();
    });
  }

  test('it is asked for once and holds for every engine that starts, until it is ended', async () => {
    const m = makeTaped();
    await m.start();
    await m.b.run(1500);
    assert.deepEqual(askedFor(m.b), [], 'off at first, and nobody is told anything');
    m.mic.record(true);
    await m.b.run(1500);
    assert.equal(m.chunks.length, 1);
    m.mic.stop();
    assert.equal(m.chunks.length, 1);
    await m.start();
    await m.b.run(2500);
    assert.deepEqual(askedFor(m.b), [true, true], 'the second engine is told as the first was');
    assert.equal(m.chunks.length, 3);
    m.mic.stop();
    m.mic.record(false);
    await m.start();
    await m.b.run(1500);
    assert.deepEqual(askedFor(m.b), [true, true]);
    assert.equal(m.chunks.length, 3);
    m.mic.stop();
  });

  test('a pause is a matter of the engine: the sound is written down as long as it is asked for', async () => {
    const m = makeTaped();
    m.mic.record(true);
    await m.start();
    m.mic.pause();
    await m.b.run(2500);
    assert.equal(m.chunks.length, 2);
    m.mic.record(false);
    await m.b.run(10);
    assert.equal(m.chunks.length, 3, 'also what is begun when it ends in the pause');
    assert.equal(m.mic.state.status, 'paused');
    m.mic.stop();
  });

  test('stop(): from the page\'s own thread the last of the sound comes before it returns, from a Worker nothing comes after', async () => {
    for (const [route, prepare] of routes) {
      const m = makeTaped({ prepare });
      m.b.signal = bursts([60000]); // in the second that is not over when stop() comes
      m.mic.record(true);
      await m.start();
      await m.b.run(1600);
      const before = m.chunks.length;
      m.mic.stop();
      const { length } = m.chunks;
      assert.equal(length, before + (route.endsWith('-main') ? 1 : 0), route);
      const truth = m.timeOf(60000) * RATE;
      if (length > before) assert.ok(Math.abs(burstOn(m.chunks, Math.round(truth)) - truth) <= 1, `${route}: with the last strike`);
      await m.b.run(1000);
      assert.equal(m.chunks.length, length, `${route}: nothing after stop()`);
    }
  });

  test('a clock that jitters (ScriptProcessorNode): the chunks stay one piece of sound, on the clock of the events', async () => {
    // As in the test of the events above, the first buffer claims to be 300 frames early and the others jitter by 100.
    const scriptJitter = (index) => (index === 0 ? -300 : index % 2 ? 100 : -100 + (index % 3) * 20);
    for (const worker of ['ok', 'throws']) {
      const m = makeTaped({ setup: { scriptJitter }, prepare: (b) => Object.assign(b, { worklet: 'missing', worker }) });
      m.b.signal = bursts([150000]);
      m.mic.setTarget(targetFor(0));
      m.mic.record(true);
      await m.start();
      await m.b.run(5000);
      assert.ok(m.chunks.length >= 4);
      assert.ok(joined(m.chunks).every(Boolean), 'no hole between the chunks');
      const truth = m.timeOf(150000) * RATE;
      assert.ok(Math.abs(burstOn(m.chunks, Math.round(truth)) - truth) < 60, `${burstOn(m.chunks, Math.round(truth)) - truth} frames off`);
      assert.ok(Math.abs(burstOn(m.chunks, Math.round(truth)) - m.matches()[0].onsetTime * RATE) < 60, 'and as far off as its event');
      m.mic.stop();
    }
  });

  test('a node that loses a little sound again and again: the tape is set right before it is far off', async () => {
    const lost = (index) => Math.floor(index / 5) * 128; // a quantum in every fifth buffer: 3 ms in half a second
    const m = makeTaped({ setup: { scriptJitter: lost }, prepare: (b) => (b.worklet = 'missing') });
    m.mic.record(true);
    await m.start();
    await m.b.run(20000);
    // What the clock says of the buffer in which each chunk ends, against what the page was told.
    const [first] = m.chunks;
    const wrong = m.chunks.map((chunk, i) => {
      const end = first.frame + (i + 1) * first.count * first.step; // counted on, as the node does
      return end + lost(Math.round(end / 4096)) - (chunk.frame + chunk.count * chunk.step);
    });
    assert.ok(Math.max(...wrong.map(Math.abs)) < 0.03 * RATE, `${wrong} frames off`);
    const seams = joined(m.chunks);
    assert.ok(seams.filter((whole) => !whole).length <= seams.length / 2, `few seams: ${seams}`);
    assert.ok(seams.includes(false), 'it was set right');
    m.mic.stop();
  });

  test('a page that is busy on the ScriptProcessorNode route: what was lost is a hole, and what follows lies right', async () => {
    const m = makeTaped({ prepare: (b) => (b.worklet = 'missing') });
    m.b.signal = bursts([30000, 150000]);
    m.mic.record(true);
    await m.start();
    await m.b.run(1500);
    m.b.pageBusy = true;
    await m.b.run(400);
    m.b.pageBusy = false;
    await m.b.run(3000);
    m.mic.record(false);
    await m.b.run(10);
    assert.equal(joined(m.chunks).filter((whole) => !whole).length, 1);
    for (const strike of [30000, 150000]) {
      const truth = m.timeOf(strike) * RATE;
      assert.ok(Math.abs(burstOn(m.chunks, Math.round(truth)) - truth) <= 1, `${burstOn(m.chunks, Math.round(truth)) - truth} frames off`);
    }
    m.mic.stop();
  });

  test('the microphone goes away and another stream comes: the tape goes on, with silence between them', async () => {
    const m = makeTaped();
    m.mic.record(true);
    await m.start();
    await m.b.run(500);
    m.b.signal = bursts([30000]);
    m.b.streams[0].track.end();
    await m.b.run(3000);
    assert.equal(m.b.streams.length, 2);
    assert.ok(joined(m.chunks).every(Boolean), 'the context has not stood still');
    const truth = m.timeOf(30000) * RATE;
    assert.ok(Math.abs(burstOn(m.chunks, Math.round(truth)) - truth) <= 1);
    m.mic.stop();
  });

  test('a page that throws in onTape: logged, and the listening goes on', async () => {
    for (const worker of ['ok', 'throws']) {
      const m = makeTaped({ prepare: (b) => (b.worker = worker), onTape: () => { throw new Error('page bug in onTape'); } });
      m.b.signal = bursts([30000, 90000]);
      m.mic.setTarget(targetFor(0));
      m.mic.record(true);
      await m.start();
      await m.b.run(2500);
      assert.equal(m.chunks.length, 2, 'and the next chunk is offered again');
      assert.ok(m.b.logs.some((line) => line.startsWith('ERROR [mic] onTape threw')));
      assert.deepEqual(m.matches().map((match) => match.id), [0, 1]);
      assert.equal(m.mic.state.status, 'listening');
      m.mic.stop();
      assert.deepEqual(m.mic.state, IDLE);
    }
  });

  test('stop() and record(false) from inside onTape, also when stop() is what brought the chunk', async () => {
    for (const [route, prepare] of routes) {
      const ended = makeTaped({ prepare, onTape: () => ended.mic.record(false) });
      ended.mic.record(true);
      await ended.start();
      await ended.b.run(2500);
      const { length } = ended.chunks;
      assert.ok(length === 1 || length === 2, `${route}: ${length} chunks, the last of them what was begun when the page said no`);
      assert.ok(joined(ended.chunks).every(Boolean), `${route}: no chunk comes twice`);
      assert.equal(ended.mic.state.status, 'listening');
      ended.mic.stop();

      const stopped = makeTaped({ prepare, onTape: () => stopped.mic.stop() });
      stopped.mic.record(true);
      await stopped.start();
      await stopped.b.run(500);
      if (route.endsWith('-main')) stopped.mic.stop();
      await stopped.b.run(1500);
      assert.equal(stopped.chunks.length, 1, route);
      assert.deepEqual(stopped.mic.state, IDLE);
      assert.ok(allReleased(stopped.b), route);
      assert.equal(stopped.b.timers.length, 0, route);
      assert.deepEqual(stopped.statuses(), ['starting', 'listening', 'idle'], route);
    }
    // The page answers the last of the sound with a new start: that one stands.
    const again = makeTaped({ prepare: (b) => (b.worker = 'throws'), onTape: () => again.mic.stop() || again.mic.start() });
    again.mic.record(true);
    await again.start();
    await again.b.run(500);
    again.mic.stop();
    assert.equal(again.mic.state.status, 'starting');
    await settle(20);
    await again.b.run(500);
    assert.equal(again.mic.state.status, 'listening');
    assert.deepEqual(again.b.streams.map((stream) => stream.track.readyState), ['ended', 'live']);
    again.mic.record(false);
    again.mic.stop();
  });

  test('without onTape, and with an engine that fails: record() harms nothing', async () => {
    const m = makeMic({}, { onTape: undefined });
    m.mic.record(true);
    await m.start();
    await m.b.run(1500);
    m.mic.setOptions({ stub: { throwInProcess: Infinity } });
    await m.b.run(500);
    assert.equal(m.mic.state.error.code, 'engine-failed');
    m.mic.record(true);
    m.mic.record(false);
    assert.ok(allReleased(m.b));
    assert.ok(!m.b.logs.some((line) => line.startsWith('ERROR')), 'nothing threw');
  });
});

describe('mic: a page that calls back in, or throws', () => {
  test('stop() from inside onState', async () => {
    const m = makeMic({}, { onState: (state) => state.status === 'listening' && m.mic.stop() });
    const state = await m.start();
    assert.equal(state.status, 'idle');
    assert.deepEqual(m.mic.state, IDLE);
    await m.b.run(2000);
    assert.ok(allReleased(m.b));
    assert.equal(m.b.timers.length, 0);
  });

  test('stop() from inside onState at the very first state', async () => {
    const m = makeMic({}, { onState: (state) => state.status === 'starting' && m.mic.stop() });
    const state = await m.mic.start();
    assert.equal(state.status, 'idle');
    await settle(20);
    await m.b.run(2000);
    assert.deepEqual(m.mic.state, IDLE);
    assert.equal(m.b.asked.length, 0, 'nothing was begun');
  });

  test('stop() from inside onEvent: no event after it', async () => {
    const seen = [];
    const m = makeMic({}, { onEvent: (event) => seen.push(event.type) && m.mic.stop() });
    await m.start();
    await m.b.run(2000);
    assert.equal(seen.length, 1);
    assert.deepEqual(m.mic.state, IDLE);
    assert.ok(allReleased(m.b));
  });

  // A session with a bit of everything: warnings at the start, matches, lost blocks, a pause, a recovery.
  async function busySession(m) {
    m.b.settings = { echoCancellation: true, noiseSuppression: false, autoGainControl: false, sampleRate: 16000, channelCount: 1 };
    m.b.signal = bursts([20000, 60000]);
    m.mic.setTarget(targetFor(0));
    await m.start();
    await m.b.run(600);
    if (m.b.contexts[0]) m.b.contexts[0].skip(4096); // a hole for a worklet route
    m.b.pageBusy = true; // and one for a ScriptProcessorNode
    await m.b.run(300);
    m.b.pageBusy = false;
    await m.b.run(200);
    m.mic.pause();
    await m.b.run(100);
    m.mic.resume();
    if (m.b.streams.length) m.b.streams[m.b.streams.length - 1].track.end();
    await m.b.run(1200);
  }
  /** Runs busySession() with a page that calls stop() in its `at`-th onState call or onEvent call (counted from 1). */
  async function stoppedAt(kind, at, prepare) {
    const seen = { state: [], event: [], after: 0 };
    let stopped = false;
    const called = (which, value) => {
      if (stopped && which === 'event') seen.after++;
      seen[which].push(value);
      if (which === kind && seen[which].length === at) {
        stopped = true;
        m.mic.stop();
      }
    };
    const m = makeMic({}, {
      onState: (state) => called('state', state),
      onEvent: (event) => {
        if (event.type === 'match') m.mic.setTarget(targetFor(event.id + 1));
        called('event', event);
      },
    });
    prepare(m.b);
    await busySession(m);
    return { m, seen, stopped };
  }
  const routes = [
    ['worklet-worker', () => {}],
    ['script-main', (b) => Object.assign(b, { worklet: 'missing', worker: 'throws' })],
  ];
  for (const [route, prepare] of routes) {
    test(`stop() from inside any onState call at all (${route}): idle is the last word, nothing is left running`, async () => {
      const whole = await stoppedAt('state', Infinity, prepare);
      const statuses = whole.seen.state.map((state) => state.status).filter((x, i, all) => i === 0 || all[i - 1] !== x);
      // The session has a bit of everything.
      assert.deepEqual(statuses, ['starting', 'listening', 'paused', 'listening', 'recovering', 'listening']);
      assert.equal(whole.m.mic.state.path, route);
      assert.ok(whole.m.mic.state.lostBlocks > 0 && whole.m.mic.state.warnings.length >= 3);
      const count = whole.seen.state.length;
      whole.m.mic.stop();
      assert.ok(count > 20, `${count} state changes`);
      for (let at = 1; at <= count; at++) {
        const { m, seen, stopped } = await stoppedAt('state', at, prepare);
        if (!stopped) {
          // How long the engine takes to load is real time, so one session has a few states more than another.
          assert.ok(at > count - 6, `a session with only ${seen.state.length} state changes`);
          m.mic.stop();
          continue;
        }
        const where = `stop() in onState call ${at} (${seen.state[at - 1].status})`;
        assert.equal(seen.state.length, at + 1, `${where}: one more state, and it is`);
        assert.deepEqual(seen.state[at], IDLE, where);
        assert.deepEqual(m.mic.state, IDLE, where);
        assert.equal(seen.after, 0, `${where}: no event after it`);
        assert.ok(allReleased(m.b), where);
        assert.equal(m.b.timers.length, 0, where);
      }
    });
  }

  test('stop() from inside any onEvent call: no event and no state but idle after it', async () => {
    const whole = await stoppedAt('event', Infinity, () => {});
    whole.m.mic.stop();
    const count = whole.seen.event.length;
    assert.ok(count > 30 && whole.seen.event.some((event) => event.type === 'match'));
    for (let at = 1; at <= count - 6; at += 2) {
      const { m, seen } = await stoppedAt('event', at, () => {});
      assert.equal(seen.event.length, at, `stop() in onEvent call ${at}`);
      assert.deepEqual(seen.state[seen.state.length - 1], IDLE);
      assert.deepEqual(m.mic.state, IDLE);
      assert.ok(allReleased(m.b));
      assert.equal(m.b.timers.length, 0);
    }
  });

  test('exceptions from onState and onEvent are logged and change nothing', async () => {
    const seen = [];
    const m = makeMic({}, {
      onState: () => {
        throw new Error('page bug in onState');
      },
      onEvent: (event) => {
        seen.push(event.type);
        throw new Error('page bug in onEvent');
      },
    });
    await m.start();
    await m.b.run(1000);
    assert.equal(m.mic.state.status, 'listening');
    assert.ok(seen.length > 10);
    assert.ok(m.b.logs.some((line) => line.startsWith('ERROR [mic] onState threw')));
    assert.ok(m.b.logs.some((line) => line.startsWith('ERROR [mic] onEvent threw')));
  });

  test('createMicInput() without arguments, and without callbacks, works', async () => {
    assert.deepEqual(createMicInput().state, IDLE);
    const b = makeBrowser();
    const mic = createMicInput({ env: b.env, urls: { engine: STUB_URL } });
    mic.start();
    await settle(20);
    await b.run(500);
    assert.equal(mic.state.status, 'listening');
    mic.stop();
  });
});

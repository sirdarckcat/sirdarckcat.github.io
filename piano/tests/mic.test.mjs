// Browser tests of the microphone capture (mic.js, capture-worklet.js, engine-worker.js): headless Chromium, its
// fake microphone playing WAV files that this test writes into a temporary folder, and the stub engine of
// tests/fixtures in place of the real one.
// Run: node --test piano/tests/mic.test.mjs      (about seven minutes: most of it is audio played in real time)
// The logic that needs no browser is tested in mic-unit.test.mjs.
//
// What Chromium's fake microphone does (measured; the tests rely on it):
// - The file is chosen when the browser starts, so every file here has a browser of its own.
// - It is three microphones: one under the id 'default', which comes when none is asked for by name, and two others with
//   ids that differ from page to page. Each plays the file. A deviceId that is not demanded with `exact` changes nothing.
// - Every getUserMedia() plays the file from the start and loops it. The first 882 frames (sometimes 441) are
//   skipped. A buffer of 441 exact zeros is put in soon after the start, and now and then later, when the capture
//   falls behind; no sample of the file is lost by that. Nothing else is added, provided the file's length is a
//   multiple of 441 frames (otherwise every loop gets padding at the seam). On a crowded machine a buffer of 441
//   frames of the file goes missing now and then, before the sound reaches the AudioContext: whoever counts
//   samples must compare with what the probe on the audio thread saw, not with the file.
// - The AudioContext runs at 44100 Hz here, like the files, so nothing is resampled; the tests insist on that.
// - A ScriptProcessorNode drops render quanta without a sign when an AudioWorklet runs in the same context, and
//   once in a few minutes without one.
// - When a message from the audio thread arrives, the page's audioContext.currentTime is, in one case of ten,
//   still that of the start of the quantum that sent it: 128 frames behind the audio that was already captured.
// - Without --use-fake-ui-for-media-stream nobody can answer the permission question: getUserMedia() fails with
//   NotSupportedError. The browser's permission settings have no effect in the headless shell.
// - track.stop() fires no 'ended' event; a closed AudioContext still takes a stream.
// What it does with a worklet's file: a context keeps what became of an address for as long as it lives. One that
// failed fails again at once, without a request, and one that hangs keeps the next addModule() for it waiting.
//
// Failures that headless Chromium cannot be brought to produce are injected, and each such test says so in its
// name: "(injected)".
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const PIANO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RATE = 44100;
const CLICKS = [0.5, 1.0, 1.75, 2.25, 3.25, 3.75, 4.5, 5.0, 6.0, 6.5, 7.25]; // seconds into clicks.wav, which lasts 8
const CLICKS_SECONDS = 8;
const RAMP_PERIOD = 22050; // as in the stub engine
const SENTENCE = /^[A-Z][^<>{}]*[.]$/;
const RAW = { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, voiceIsolation: false } };
const IDLE = {
  status: 'idle', error: null, warnings: [], path: '', sampleRate: 0, deviceId: '', deviceLabel: '', processing: null,
  level: -120, silent: false, lostBlocks: 0, latency: 0, cpu: 0,
};
const ERROR_CODES = [
  'insecure-context', 'unsupported', 'permission-denied', 'blocked-by-embedder', 'no-microphone', 'microphone-busy',
  'context-failed', 'engine-failed', 'device-lost', 'unknown',
];
const errorsSeen = new Map(); // code -> the words (message and hint) of every such error that a test in this file produced

// ------------------------------------------------------------- the files the tests need

/** Writes a 16-bit PCM WAV file at 44.1 kHz. `sample(n)` gives frame n as an integer, or as one integer per channel. */
function writeWav(file, channels, frames, sample) {
  const data = Buffer.alloc(frames * channels * 2);
  for (let n = 0; n < frames; n++) {
    const value = sample(n);
    for (let c = 0; c < channels; c++) data.writeInt16LE(channels === 1 ? value : value[c], (n * channels + c) * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * channels * 2, 28);
  head.writeUInt16LE(channels * 2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([head, data]));
}

const PAGE_HTML = `<!doctype html>
<meta charset="utf-8">
<title>mic test</title>
<button id="start">start</button>
<script type="module" src="./page.js"></script>
`;

// The page under test. An external file, because the page must also run under default-src 'self'.
const PAGE_JS = `import { createMicInput } from './piano/mic.js';
import { soundOf } from './piano/tape.js';

const T = (window.T = {
  mic: null, started: null, states: [], events: [], tape: [], asked: [], streams: [], bursts: [], probes: [], violations: [],
  lastTarget: null, refuse: null, settings: null, onClick: null, afterStart: null, blocked: [], report: null, soundOf,
});
const WorkletNode = window.AudioWorkletNode; // the probe needs it also when a test takes it away from mic.js
T.Worker = window.Worker; // likewise, for the proof that the content security policy is in force
document.addEventListener('securitypolicyviolation', (e) => T.violations.push(e.violatedDirective + ' ' + e.blockedURI));

// Every request for the microphone and every stream is written down. T.refuse(callNumber) may return an error to
// fail a request with, and T.settings is what the tracks then claim about themselves: the injected failures.
const media = navigator.mediaDevices;
if (media && media.getUserMedia) {
  const real = media.getUserMedia.bind(media);
  media.getUserMedia = async (constraints) => {
    T.asked.push(constraints);
    const error = T.refuse && T.refuse(T.asked.length);
    if (error) throw error;
    const stream = await real(constraints);
    if (T.settings) stream.getAudioTracks()[0].getSettings = () => T.settings;
    T.streams.push(stream);
    return stream;
  };
}

const chord = (id) => ({ id, notes: [60 + (id % 12)], held: [] });
T.targetFor = (id) => ({ ...chord(id), then: [1, 2, 3, 4].map((k) => chord(id + k)) });
T.setTarget = (id) => {
  T.lastTarget = id;
  T.mic.setTarget(id === null ? null : T.targetFor(id));
};
// As a practice page does, this one answers every match with the next target.
T.create = (options = {}) => {
  T.mic = createMicInput({
    onEvent: (event) => {
      T.events.push({ ...event, at: T.mic.audioContext ? T.mic.audioContext.currentTime : -1 });
      if (event.type === 'match') T.setTarget(event.id + 1);
    },
    onState: (state) => T.states.push(state),
    onTape: (chunk) => T.tape.push(chunk),
    urls: { engine: './piano/tests/fixtures/stub-engine.js', ...options.urls },
    engineOptions: options.engineOptions,
    audioContext: options.audioContext,
  });
};
T.statuses = () => T.states.map((state) => state.status).filter((status, i, all) => i === 0 || all[i - 1] !== status);
// What the stub engine says about itself, asked four times a second, for tests that wait on it.
T.watch = () => setInterval(async () => {
  const profile = await T.mic.getProfile();
  if (profile) T.report = profile.stub;
}, 250);
T.matches = () => T.events.filter((event) => event.type === 'match');
T.tracks = () => T.streams.map((stream) => stream.getAudioTracks()[0].readyState);

// A second listener on every microphone source: a processor on the audio thread that reports the context time at
// which each burst of sound arrives, and checks the position ramp as the stub engine does.
T.probe = () => {
  const real = AudioContext.prototype.createMediaStreamSource;
  AudioContext.prototype.createMediaStreamSource = function (stream) {
    const source = real.call(this, stream);
    const ctx = this;
    ctx.probeModule = ctx.probeModule || ctx.audioWorklet.addModule('./probe-worklet.js');
    ctx.probeModule.then(() => {
      const probe = new WorkletNode(ctx, 'probe', { numberOfInputs: 1, numberOfOutputs: 0 });
      probe.port.onmessage = (e) => (e.data.burst ? T.bursts.push(e.data.burst) : probe.answer(e.data.ramp));
      source.connect(probe);
      T.probes.push(probe);
    });
    return source;
  };
};
T.probeRamp = () => new Promise((resolve) => {
  const probe = T.probes[T.probes.length - 1];
  probe.answer = resolve;
  probe.port.postMessage('ramp');
});

// Keeps the page's thread busy for \`ms\` out of every \`every\` milliseconds.
T.block = (ms, every) => setInterval(() => {
  const from = performance.now();
  while (performance.now() - from < ms);
  T.blocked.push(performance.now() - from);
}, every);

document.getElementById('start').addEventListener('click', () => {
  if (T.onClick) T.onClick();
  T.started = T.mic.start();
  if (T.afterStart) T.afterStart();
});
window.pageReady = true;
`;

const PROBE_JS = `// See T.probe in page.js. The burst rule and the ramp are those of tests/fixtures/stub-engine.js.
const PERIOD = ${RAMP_PERIOD};
class Probe extends AudioWorkletProcessor {
  constructor() {
    super();
    this.quiet = Infinity;
    this.heard = 0; // samples so far
    this.last = -1;
    this.fill = 0; // other samples since the last ramp sample
    // firstFrame: the context frame of the first ramp sample; runs: the runs of other samples after it; jumps: the breaks
    this.ramp = { valid: 0, lost: 0, repeated: 0, breaks: 0, stray: 0, firstFrame: -1, runs: [], jumps: [] };
    this.port.onmessage = () => this.port.postMessage({ ramp: this.ramp });
  }
  process(inputs) {
    const x = inputs[0] && inputs[0][0];
    if (!x) return true;
    const ramp = this.ramp;
    for (let i = 0; i < x.length; i++) {
      const size = Math.abs(x[i]);
      if (size >= 0.25 && this.quiet >= 0.05 * sampleRate) {
        // cut: the burst may have begun before this probe listened
        const cut = this.heard < 0.05 * sampleRate;
        this.port.postMessage({ burst: { frame: currentFrame + i, time: currentTime + i / sampleRate, cut } });
      }
      this.quiet = size < 0.25 ? this.quiet + 1 : 0;
      this.heard++;
      const position = -x[i] * 32768 - 1;
      if (!Number.isInteger(position) || position < 0 || position >= PERIOD) {
        if (ramp.valid === 0) continue;
        ramp.stray++;
        if (this.fill === 0 && ramp.runs.length < 200) ramp.runs.push({ frame: currentFrame + i, count: 0 });
        const run = ramp.runs[ramp.runs.length - 1];
        if (run && run.frame + this.fill === currentFrame + i) run.count++;
        this.fill++;
        continue;
      }
      if (this.last >= 0) {
        const step = (position - this.last + PERIOD) % PERIOD;
        if (step !== 1) {
          ramp.breaks++;
          if (step === 0 || step > PERIOD / 2) ramp.repeated += step === 0 ? 1 : PERIOD - step + 1;
          else ramp.lost += step - 1;
          if (ramp.jumps.length < 200) ramp.jumps.push({ frame: currentFrame + i, count: (step - 1 + PERIOD) % PERIOD });
        }
      } else ramp.firstFrame = currentFrame + i;
      this.fill = 0;
      this.last = position;
      ramp.valid++;
    }
    return true;
  }
}
registerProcessor('probe', Probe);
`;

// The stub engine on a computer that falls asleep in the middle of a block: after setOptions({ naps: [ms, ...] }) each of
// the next calls of process() finds that performance.now() has moved on by so much meanwhile. Date does not move here:
// what the host looks at is how old a block is, and in a real sleep Date moves on for the audio thread as well.
const NAP_ENGINE_JS = `import { createEngine as stub } from './piano/tests/fixtures/stub-engine.js';
let ahead = 0;
const now = performance.now.bind(performance);
performance.now = () => now() + ahead;
export function createEngine(options) {
  const engine = stub(options);
  let naps = [];
  return {
    ...engine,
    setOptions(more) {
      if (more.naps) naps = more.naps;
      engine.setOptions(more);
    },
    process(samples) {
      ahead += naps.shift() || 0;
      return engine.process(samples);
    },
    getProfile: () => ({ ...engine.getProfile(), ahead }),
  };
}
`;

const OUTER_HTML = `<!doctype html>
<meta charset="utf-8">
<title>a page that shows the app in a frame</title>
<iframe id="frame" width="400" height="200"></iframe>
`;

/**
 * A static server for the test site that can do what serve.mjs cannot: send extra headers, answer late (an address
 * that ends in ?wait=milliseconds), not answer at all (?hang), and get better: ?bad=404-cut-hang says what becomes of
 * the first three requests for that file (not found, a connection that breaks half-way, no answer), whatever else is in
 * their query; the ones after them are answered as they should be. Listens on 127.0.0.1.
 * `headersFor(url)` returns the headers to add to the answer for that request. `asked` lists what was requested.
 */
function serveWith(root, headersFor) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
  const asked = [];
  const bad = new Map(); // for every file with a ?bad: what is still to come
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    asked.push(url.pathname + url.search);
    const list = url.searchParams.get('bad');
    const key = `${url.pathname} ${list}`;
    if (list && !bad.has(key)) bad.set(key, list.split('-'));
    const fault = list && bad.get(key).shift();
    if (fault === 'hang' || url.searchParams.has('hang')) return; // a file that never arrives
    const file = path.join(root, path.normalize(decodeURIComponent(url.pathname)));
    fs.readFile(file, (error, data) => {
      if (error || !file.startsWith(root + path.sep) || fault === '404') {
        res.writeHead(404, headersFor(url)).end('not found');
        return;
      }
      const type = types[path.extname(file)] || 'application/octet-stream';
      const headers = { 'Content-Type': type, 'Cache-Control': 'no-store', ...headersFor(url) };
      if (fault === 'cut') {
        res.writeHead(200, { ...headers, 'Content-Length': data.length });
        res.write(data.subarray(0, data.length >> 1), () => res.destroy());
        return;
      }
      setTimeout(() => res.destroyed || res.writeHead(200, headers).end(data), Number(url.searchParams.get('wait')) || 0);
    });
  });
  const close = () => new Promise((done) => {
    server.close(done);
    server.closeAllConnections(); // those that were never answered would keep it open
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, asked, close }));
  });
}

let tmp; // the temporary folder: the site and the WAV files
let site; // serve.mjs on the site: http://127.0.0.1:PORT
// serveWith() on the site: every answer carries the content security policy, ?nomic takes the microphone away, and
// ?wait, ?hang and ?bad hold a file back
let special;
const browsers = [];

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'piano-mic-test-'));
  const root = path.join(tmp, 'site');
  fs.mkdirSync(root);
  fs.symlinkSync(PIANO, path.join(root, 'piano'), 'dir');
  fs.writeFileSync(path.join(root, 'page.html'), PAGE_HTML);
  fs.writeFileSync(path.join(root, 'page.js'), PAGE_JS);
  fs.writeFileSync(path.join(root, 'probe-worklet.js'), PROBE_JS);
  fs.writeFileSync(path.join(root, 'outer.html'), OUTER_HTML);
  fs.writeFileSync(path.join(root, 'nap-engine.js'), NAP_ENGINE_JS);
  // The real capture worklet with a fault put in: one throws in process() two seconds after it began to deliver,
  // one in its constructor.
  const worklet = fs.readFileSync(path.join(PIANO, 'capture-worklet.js'), 'utf8');
  const faulty = (file, after, fault) => {
    assert.ok(worklet.includes(after), `capture-worklet.js still has the line ${after.trim()}`);
    fs.writeFileSync(path.join(root, file), worklet.replace(after, `${after}${fault}\n`));
  };
  const twoSeconds = Math.round((2 * RATE) / 128);
  faulty('dying-worklet.js', '    if (!this.sink) return !this.done;\n',
    `    if ((this.calls = (this.calls || 0) + 1) > ${twoSeconds}) throw new Error('capture processor: told to throw in process');`);
  faulty('stillborn-worklet.js', '    super();\n', '    throw new Error(\'capture processor: told to throw at creation\');');

  // Bursts of 10 ms at half of full scale, each starting on an exact frame, over the faintest noise (a room, never
  // exact zeros). 8 s is a multiple of 441 frames.
  const starts = CLICKS.map((seconds) => Math.round(seconds * RATE));
  let seed = 1;
  writeWav(path.join(tmp, 'clicks.wav'), 1, CLICKS_SECONDS * RATE, (n) => {
    const start = starts.find((at) => n >= at && n < at + 441);
    if (start !== undefined) return Math.round(16384 * Math.cos((2 * Math.PI * 1000 * (n - start)) / RATE));
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 16) & 1 ? 1 : -1;
  });
  // Every sample says where in the file it is: frame n is -(1 + n % 22050). Never zero, so zeros are not from the file.
  writeWav(path.join(tmp, 'ramp.wav'), 1, 4 * RAMP_PERIOD, (n) => -(1 + (n % RAMP_PERIOD)));
  // Nothing on the left, a 441 Hz tone at half of full scale (-9 dBFS) on the right.
  writeWav(path.join(tmp, 'right.wav'), 2, RATE, (n) => [0, Math.round(16384 * Math.sin((2 * Math.PI * 441 * n) / RATE))]);

  site = await startServer(root);
  special = await serveWith(root, (url) => ({
    'Content-Security-Policy': "default-src 'self'",
    ...(url.searchParams.has('nomic') ? { 'Permissions-Policy': 'microphone=()' } : {}),
  }));
});

after(async () => {
  await Promise.all(browsers.map((browser) => browser.close().catch(() => {})));
  if (site) await site.close();
  if (special) await special.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

// ------------------------------------------------------------- helpers

/** Chromium with a fake microphone that plays `wav` (a file name in the temporary folder), or with other flags. */
async function launch(wav, args) {
  const file = path.join(tmp, wav || 'none.wav');
  const fake = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${file}`];
  const browser = await chromium.launch({ args: args || [...fake, '--host-resolver-rules=MAP insecure.test 127.0.0.1'] });
  browsers.push(browser);
  return browser;
}

/**
 * Runs `body(page, log)` on a fresh test page and closes it. `log` collects the page's console lines.
 * A test page whose microphone is still open is stopped first, so that the next test finds the fake device free.
 */
async function withPage(browser, body, url = `${site.url}/page.html`) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const log = [];
  page.on('console', (message) => log.push(message.text()));
  page.on('pageerror', (error) => log.push(`PAGE ERROR ${error.message}`));
  try {
    await page.goto(url);
    if (url.includes('/page.html')) await page.waitForFunction(() => window.pageReady, null, { timeout: 30000 });
    await body(page, log);
    assert.deepEqual(log.filter((line) => line.startsWith('PAGE ERROR')), [], 'no uncaught exception on the page');
  } catch (error) {
    // What a person would look at next: the page's console, the state, and what the stub engine was given.
    const seen = await page.evaluate(async () => {
      const profile = window.T && T.mic ? await T.mic.getProfile() : null;
      if (profile && profile.stub) profile.stub.ramp = { ...profile.stub.ramp, runs: undefined, jumps: undefined };
      return JSON.stringify({ state: window.T && T.mic && T.mic.state, engine: profile && profile.stub });
    }).catch(() => '(the page did not answer)');
    error.message += `\n--- console of the page ---\n${log.slice(-40).join('\n')}\n--- state and stub engine ---\n${seen}`;
    throw error;
  } finally {
    await page.evaluate(() => window.T && T.mic && T.mic.stop()).catch(() => {});
    await context.close();
  }
}

/** A real click on the start button: start() runs inside a user gesture. Resolves with the state start() reached. */
async function clickStart(page) {
  await page.click('#start');
  return page.evaluate(() => T.started);
}

/** Creates the input with target 0 and starts it with a click; expects it to listen. */
async function listen(page, options = {}) {
  await page.evaluate((o) => {
    T.create(o);
    T.setTarget(0);
  }, options);
  const state = await clickStart(page);
  assert.equal(state.status, 'listening', JSON.stringify(state.error));
  // The files are checked sample by sample: the browser must not resample them.
  assert.equal(state.sampleRate, RATE, 'these tests need a browser whose audio runs at 44100 Hz, like its fake microphone');
  return state;
}

/** The microphones of the page, as { deviceId, label }: all but the one in use. */
const others = (page) => page.evaluate(async () => {
  const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'audioinput');
  return inputs.filter((device) => device.deviceId !== T.mic.state.deviceId).map(({ deviceId, label }) => ({ deviceId, label }));
});
/** The request that asks for one microphone and no other. */
const demand = (id) => ({ audio: { ...RAW.audio, deviceId: { exact: id } } });

const WAIT = { timeout: 60000, polling: 50 };
const untilMatches = (page, count) => page.waitForFunction((n) => T.matches().length >= n, count, WAIT);
const untilStatus = (page, status) => page.waitForFunction((wanted) => T.mic.state.status === wanted, status, WAIT);
const stubProfile = async (page) => (await page.evaluate(() => T.mic.getProfile())).stub;

/** The time of click i in the looping file, in seconds (i may run past the end of the file). */
const clickTime = (i) => CLICKS[i % CLICKS.length] + CLICKS_SECONDS * Math.floor(i / CLICKS.length);

/**
 * Compares the gaps between consecutive matches with the gaps between the clicks in the file, whichever click the
 * first match was. The fake microphone now and then puts a buffer of zeros, 10 ms, between two samples of the file
 * or leaves a buffer of the file out (see the top of this file), so a gap may be longer or shorter by a few whole
 * buffers. Returns the largest deviation that remains, in seconds. (A block of 1024 frames is 23 ms, so one that
 * went missing in mic.js still shows.)
 * Callers leave out the first match after the engine's audio began (at the start, after a pause, after a reset):
 * its click may have been sounding already, and then its onset is the start of the audio, not of the click.
 */
function spacingError(matches) {
  let best = Infinity;
  for (let first = 0; first < CLICKS.length; first++) {
    let worst = 0;
    for (let i = 1; i < matches.length; i++) {
      const extra = matches[i].onsetTime - matches[i - 1].onsetTime - (clickTime(first + i) - clickTime(first + i - 1));
      const buffers = Math.min(3, Math.max(-3, Math.round(extra * 100)));
      worst = Math.max(worst, Math.abs(extra - buffers / 100));
    }
    best = Math.min(best, worst);
  }
  return best;
}

// How far the time of an event may lie ahead of the audioContext.currentTime that the page reads when it gets the
// event, in seconds. The page's clock only moves on when a render quantum is done, and a block is sent from inside
// its last quantum: in one of ten deliveries the page still read the start of that quantum (measured: 128 frames
// behind, never more). On a 'script-' route the times themselves are only right to some milliseconds.
const AHEAD = { worklet: 128 / RATE + 1e-9, script: 0.015 };

// Ways to take a route away from mic.js, run in the page before the input is created.
const FORCE = {
  none: () => {},
  noMessageChannel: () => (window.MessageChannel = undefined),
  // A browser in which a port that is handed to a worklet arrives dead: the message that carries it vanishes.
  deadLine: () => {
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (message, ...rest) {
      if (!(message && message.type === 'port')) post.call(this, message, ...rest);
    };
  },
  // A browser that refuses to hand a port to a worklet.
  portRefused: () => {
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (message, ...rest) {
      if (message && message.type === 'port') throw new DOMException('A MessagePort could not be cloned.', 'DataCloneError');
      post.call(this, message, ...rest);
    };
  },
  noWorker: () => (window.Worker = undefined),
  noWorklet: () => (window.AudioWorkletNode = undefined),
  noWorkerNoWorklet: () => {
    window.Worker = undefined;
    window.AudioWorkletNode = undefined;
  },
};

// ------------------------------------------------------------- 1. samples arrive complete and in order

describe('1. samples arrive complete and in order', () => {
  let browser;
  before(async () => {
    browser = await launch('ramp.wav');
  });
  after(() => browser.close());

  /**
   * Plays the position ramp into the engine over one route for `seconds` of audio and returns what the stub engine
   * and the probe on the audio thread saw. `busy`: keep the page's thread busy for that many ms out of every second.
   * `probe: false` leaves the probe out: an AudioWorklet in the same context makes Chromium's ScriptProcessorNode
   * drop render quanta (measured), which a browser that needs that route would not suffer.
   */
  async function rampRun(t, { seconds, force = 'none', path: route, busy = 0, probe: probed = true }) {
    let result;
    await withPage(browser, async (page) => {
      await page.evaluate(`(${FORCE[force]})()`);
      if (probed) await page.evaluate(() => T.probe());
      const state = await listen(page);
      assert.equal(state.path, route);
      // A mark from the engine ties its count of samples to the context's clock: sample `mark.sample` is frame `mark.time * RATE`.
      await page.evaluate(() => T.mic.setOptions({ stub: { emit: [{ type: 'mark', time: 0 }] } }));
      await page.waitForFunction(() => T.events.some((event) => event.type === 'mark'), null, WAIT);
      if (busy) await page.evaluate((ms) => T.block(ms, 1000), busy);
      await page.evaluate(() => T.watch());
      const patience = { timeout: seconds * 4000 + 60000, polling: 250 };
      await page.waitForFunction((frames) => T.report && T.report.frames >= frames, seconds * RATE, patience);
      result = await page.evaluate(async () => ({
        engine: (await T.mic.getProfile()).stub,
        probe: T.probes.length ? await T.probeRamp() : null,
        state: T.mic.state,
        mark: T.events.find((event) => event.type === 'mark'),
        blocked: T.blocked,
        statuses: T.statuses(),
      }));
    });
    const { engine, probe, state, blocked } = result;
    const { runs, jumps, ...counts } = engine.ramp;
    const how = busy ? `, page busy ${busy} ms of every second (${blocked.length} times)` : '';
    t.diagnostic(`${route}${how}: ${engine.frames} samples reached the engine; ` +
      `ramp ${JSON.stringify(counts)}; lostBlocks ${state.lostBlocks}; block sizes ${JSON.stringify(engine.blockSizes)}; ` +
      `zeros the engine saw ${JSON.stringify(runs.slice(0, 6))}, breaks ${JSON.stringify(jumps.slice(0, 6))}; ` +
      `probe ${probe ? JSON.stringify({ ...probe, runs: probe.runs.slice(0, 6), jumps: probe.jumps.slice(0, 6) }) : 'not used'}`);
    assert.deepEqual(result.statuses, ['starting', 'listening'], 'no recovery was needed');
    assert.equal(engine.nonFinite, 0);
    assert.equal(engine.ramp.nonZero, 0, 'whatever is not from the file is an exact zero');
    assert.equal(engine.ramp.breaks, jumps.length, 'every break was written down');
    if (busy) {
      assert.ok(blocked.length >= seconds - 3, `the page was busy ${blocked.length} times`);
      assert.ok(blocked.every((ms) => ms >= busy));
    }
    return result;
  }

  /**
   * The engine got every sample that entered the AudioContext, once and in order. The fake microphone itself puts in
   * a buffer of zeros when a stream starts and when its capture falls behind, and may leave out a buffer of the file.
   * Every such place must have entered the context exactly so, at that very frame, as the probe saw it.
   */
  function assertComplete({ engine, probe, state, mark }, seconds) {
    const { valid, runs, jumps } = engine.ramp;
    const frameOf = (index) => Math.round(mark.time * RATE) + index - mark.sample;
    const unseen = (places, seen) => places.filter((one) => !seen.some((other) => other.frame === one.frame && other.count === one.count));
    const breaks = jumps.map((jump) => ({ frame: frameOf(jump.at), count: jump.jump }));
    assert.deepEqual(unseen(breaks, probe.jumps), [], 'samples lost, doubled or out of order that had entered the context in order');
    assert.ok(valid >= 0.95 * seconds * RATE, `${valid} samples of the file arrived`);
    assert.equal(state.lostBlocks, 0);
    assert.deepEqual(Object.keys(engine.blockSizes), ['1024'], 'every block has 1024 frames, and mic.js had no hole to fill');
    const zeros = runs.map((run) => ({ frame: frameOf(run.at), count: run.count })).filter((run) => run.frame > probe.firstFrame);
    assert.deepEqual(unseen(zeros, probe.runs), [], 'zeros that the probe did not see entering the context at that frame');
  }

  /**
   * The ScriptProcessorNode route. Every break in what the engine got must be a hole that mic.js saw, filled with
   * zeros and counted: as many zeros as samples are missing, give or take the jitter of the node's clock (some
   * hundred frames) and the zeros the fake microphone adds by itself (441 at a time). A buffer passed on twice or
   * out of order would be off by a whole buffer, 4096 frames. A break without zeros is a render quantum that the
   * node dropped by itself, which nobody can see from outside; there must be next to none. (Or it is a buffer that
   * the fake microphone left out: a multiple of 441 frames, which mic.js cannot lose.)
   */
  function assertScriptRoute(t, { engine, state }) {
    const half = RAMP_PERIOD / 2;
    const filled = engine.ramp.jumps.filter((hole) => hole.fill > 0);
    const silent = engine.ramp.jumps.filter((hole) => hole.fill === 0 && hole.jump % 441 !== 0);
    const errors = filled.map((hole) => ((((hole.jump - hole.fill) % RAMP_PERIOD) + RAMP_PERIOD + half) % RAMP_PERIOD) - half);
    const dropped = silent.reduce((sum, hole) => sum + hole.jump, 0);
    t.diagnostic(`script route: ${filled.length} holes filled and counted, of ${JSON.stringify(filled.map((hole) => hole.fill))} frames ` +
      `(samples missing minus zeros put in: ${JSON.stringify(errors)}); ${silent.length} breaks without filling (${dropped} frames)`);
    assert.equal(engine.resets, 0, 'no hole was half a second long');
    for (const error of errors) assert.ok(Math.abs(error) <= 2048, `a hole was filled ${error} frames short`);
    for (const hole of silent) {
      assert.ok(hole.jump % 128 === 0 && hole.jump <= 1024, `a break of ${hole.jump} frames is not a dropped quantum or two`);
    }
    assert.ok(dropped <= 0.01 * engine.ramp.valid, `${dropped} frames were lost without a sign`);
    const buffers = filled.reduce((sum, hole) => sum + Math.max(1, Math.round(hole.fill / 4096)), 0);
    assert.equal(state.lostBlocks, buffers, 'lostBlocks counts the buffers of every hole');
    assert.ok(state.warnings.some((warning) => warning.code === 'lossy-path'));
    return filled;
  }

  test('30 seconds straight from the worklet to the Worker: nothing lost or duplicated', { timeout: 240000 }, async (t) => {
    const result = await rampRun(t, { seconds: 30, path: 'worklet-worker' });
    assertComplete(result, 30);
    assert.deepEqual(result.state.warnings, []);
  });

  test('the same while the page is busy for 300 ms out of every second', { timeout: 240000 }, async (t) => {
    assertComplete(await rampRun(t, { seconds: 30, path: 'worklet-worker', busy: 300 }), 30);
  });

  test('relayed through a busy page: late, but nothing lost or duplicated', { timeout: 180000 }, async (t) => {
    assertComplete(await rampRun(t, { seconds: 12, force: 'deadLine', path: 'worklet-relay', busy: 300 }), 12);
  });

  test('engine on the thread of a busy page: nothing lost or duplicated', { timeout: 180000 }, async (t) => {
    assertComplete(await rampRun(t, { seconds: 12, force: 'noWorker', path: 'worklet-main', busy: 300 }), 12);
  });

  test('ScriptProcessorNode on an idle page: nothing twice, nothing out of order, next to nothing lost', { timeout: 180000 }, async (t) => {
    const result = await rampRun(t, { seconds: 12, force: 'noWorklet', path: 'script-worker', probe: false });
    assertScriptRoute(t, result);
    assert.ok(result.engine.ramp.lost <= 0.02 * result.engine.ramp.valid, `${result.engine.ramp.lost} samples lost`);
  });

  test('ScriptProcessorNode on a busy page: sound is lost, every loss is counted, nothing comes twice', { timeout: 180000 }, async (t) => {
    const result = await rampRun(t, { seconds: 12, force: 'noWorklet', path: 'script-worker', busy: 200, probe: false });
    const filled = assertScriptRoute(t, result);
    assert.ok(filled.length >= 5, 'this route loses sound whenever the page is busy');
    assert.ok(result.state.warnings.some((warning) => warning.code === 'blocks-lost'));
  });
});

// ------------------------------------------------------------- 2. the clock

describe('2. the clock: an event carries the time at which its sound entered the AudioContext', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  /**
   * Listens over one route until `count` clicks were matched. Returns, for every match, its onsetTime minus the
   * context time at which the probe on the audio thread saw that burst arrive (audioContext.currentTime of its
   * render quantum plus the sample's place in it), and how long after the onset the page had the event.
   */
  async function clockRun(t, { force = 'none', path: route, count }) {
    let data;
    await withPage(browser, async (page) => {
      await page.evaluate(`(${FORCE[force]})()`);
      await page.evaluate(() => T.probe());
      const state = await listen(page);
      assert.equal(state.path, route);
      // A mark from the engine tells when its audio began: its sample 0 entered the context at mark.time - mark.sample / RATE.
      await page.evaluate(() => T.mic.setOptions({ stub: { emit: [{ type: 'mark', time: 0 }] } }));
      await untilMatches(page, count);
      data = await page.evaluate(() => ({
        matches: T.matches(), bursts: T.bursts, mark: T.events.find((event) => event.type === 'mark'), lostBlocks: T.mic.state.lostBlocks,
      }));
    });
    const began = data.mark.time - data.mark.sample / RATE;
    const rows = [];
    const compared = [];
    for (const match of data.matches) {
      if (match.onsetTime < data.bursts[0].time - 0.1) continue; // the probe was not listening yet
      const away = (candidate) => Math.abs(candidate.time - match.onsetTime);
      const burst = data.bursts.reduce((best, candidate) => (away(candidate) < away(best) ? candidate : best));
      // A click that was already sounding when the probe or the engine got its first audio has no onset to compare:
      // for whoever came late it begins with the first audio.
      if (burst.cut || burst.time < began + 0.05) continue;
      rows.push({ error: match.onsetTime - burst.time, delay: match.at - match.onsetTime, decided: match.time - match.onsetTime });
      compared.push(match);
    }
    assert.ok(rows.length >= count - 2, `${rows.length} matches could be compared with the probe`);
    const worst = Math.max(...rows.map((row) => Math.abs(row.error)));
    const delays = rows.map((row) => row.delay * 1000);
    t.diagnostic(`${route}: ${rows.length} clicks; onsetTime minus the context time of the click on the audio thread: ` +
      `at most ${(worst * 1000).toFixed(4)} ms (${(worst * RATE).toFixed(2)} frames), ` +
      `each: ${JSON.stringify(rows.map((row) => Math.round(row.error * RATE)))} frames; the page had the event ` +
      `${Math.min(...delays).toFixed(0)} to ${Math.max(...delays).toFixed(0)} ms after the click; lostBlocks ${data.lostBlocks}`);
    for (const row of rows) {
      assert.ok(Math.abs(row.decided - 0.03) < 1e-6, 'the stub decides 30 ms of audio after a click, and both times are on the same clock');
      const soonest = 0.03 - AHEAD[route.split('-')[0]];
      assert.ok(row.delay > soonest && row.delay < 2, `the event came ${row.delay} s after the click: after it, and soon`);
    }
    return { worst, matches: compared };
  }

  // Why exact: the worklet stamps every block with the context's own frame counter, the engine counts samples, and
  // mic.js adds the two. Nothing in between measures time.
  for (const [force, route, count] of [['none', 'worklet-worker', 14], ['deadLine', 'worklet-relay', 6], ['noWorker', 'worklet-main', 6]]) {
    test(`${route}: exact to the sample`, { timeout: 120000 }, async (t) => {
      const { worst, matches } = await clockRun(t, { force, path: route, count });
      assert.ok(worst < 1e-6, `off by ${worst * RATE} frames`);
      assert.ok(spacingError(matches) < 1e-6, 'clicks are as far apart on the context clock as in the file, also across its end');
    });
  }

  // Why not exact: a ScriptProcessorNode gives no frame counter, only playbackTime, which jitters by some hundred
  // frames; mic.js averages that out over a few buffers.
  test('script-worker: right to within 15 ms', { timeout: 120000 }, async (t) => {
    const { worst } = await clockRun(t, { force: 'noWorklet', path: 'script-worker', count: 14 });
    assert.ok(worst < 0.015, `off by ${worst * 1000} ms`);
  });
});

// ------------------------------------------------------------- 3. start and stop

describe('3. start, stop, start again', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  test('start() from a click reaches listening; stop() ends the track; start() works again', { timeout: 120000 }, async () => {
    await withPage(browser, async (page, log) => {
      const state = await listen(page);
      assert.ok(state.cpu >= 0 && state.cpu < 1);
      assert.deepEqual({ ...state, cpu: 0, level: 0 }, {
        ...IDLE, status: 'listening', path: 'worklet-worker', sampleRate: RATE, deviceId: 'default',
        deviceLabel: 'Fake Default Audio Input', level: 0, latency: 0.03,
        processing: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      assert.deepEqual(await page.evaluate(() => T.asked), [RAW], 'one request, with voice processing off and nothing else');
      assert.deepEqual(await page.evaluate(() => T.tracks()), ['live']);
      assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening']);
      await untilMatches(page, 2);
      assert.deepEqual(await page.evaluate(() => T.matches().slice(0, 2).map((match) => match.id)), [0, 1]);
      await page.waitForFunction(() => T.mic.state.level > -100 && T.mic.state.level < -3, null, WAIT);

      const context = await page.evaluate(() => {
        T.own = T.mic.audioContext;
        return T.own.state;
      });
      assert.equal(context, 'running');
      await page.evaluate(() => T.mic.stop());
      assert.deepEqual(await page.evaluate(() => T.tracks()), ['ended'], 'the microphone is released');
      assert.deepEqual(await page.evaluate(() => T.mic.state), IDLE);
      assert.equal(await page.evaluate(() => T.mic.audioContext), null);
      await page.waitForFunction(() => T.own.state === 'closed', null, WAIT);
      // Nothing more may arrive after stop(): let half a second pass and look.
      const counts = await page.evaluate(() => [T.events.length, T.states.length, performance.now()]);
      await page.waitForFunction((since) => performance.now() - since > 500, counts[2], WAIT);
      assert.deepEqual(await page.evaluate(() => [T.events.length, T.states.length]), counts.slice(0, 2));

      const target = await page.evaluate(() => T.lastTarget);
      const before = await page.evaluate(() => T.matches().length);
      const again = await clickStart(page);
      assert.equal(again.status, 'listening');
      assert.equal(again.path, 'worklet-worker');
      await untilMatches(page, before + 2);
      assert.deepEqual(await page.evaluate((n) => T.matches().slice(n, n + 2).map((match) => match.id), before), [target, target + 1],
        'the new engine holds the target that was current');
      assert.deepEqual(await page.evaluate(() => T.tracks()), ['ended', 'live']);
      assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening', 'idle', 'starting', 'listening']);
      await page.evaluate(() => T.mic.stop());
      assert.deepEqual(await page.evaluate(() => T.tracks()), ['ended', 'ended']);
      assert.ok(log.some((line) => line.startsWith('[mic] status listening')), 'the console tells what happened');
    });
  });

  test('setDevice() picks the microphone for a recovery and for a start; one that has gone is no error', { timeout: 120000 }, async (t) => {
    await withPage(browser, async (page, log) => {
      const own = await listen(page);
      const inputs = await others(page);
      assert.equal(inputs.length, 2, 'the browser has two more microphones');
      /** The microphone that runs now, from the state and from its own stream, and the requests since the first `n`. */
      const now = (n) => page.evaluate((from) => {
        const live = T.streams.map((stream) => stream.getAudioTracks()[0]).filter((track) => track.readyState === 'live');
        const { status, deviceId, deviceLabel, error, warnings } = T.mic.state;
        return {
          status, deviceId, deviceLabel, error, warnings,
          running: live.map((track) => [track.getSettings().deviceId, track.label]), asked: T.asked.slice(from),
        };
      }, n);
      const listens = ({ deviceId, label }, asked) => ({
        status: 'listening', deviceId, deviceLabel: label, error: null, warnings: [], running: [[deviceId, label]], asked,
      });
      const lose = () => page.evaluate(() => {
        const track = T.streams[T.streams.length - 1].getAudioTracks()[0];
        track.stop();
        track.dispatchEvent(new Event('ended'));
      });
      const back = (n) => page.waitForFunction((count) => T.asked.length >= count && T.mic.state.status === 'listening', n, WAIT);
      const first = { deviceId: own.deviceId, label: own.deviceLabel };

      // The microphone that the browser would choose cannot be started from now on (injected): it is not even asked for.
      await page.evaluate((id) => {
        T.mic.setDevice(id);
        T.refuse = (n) => (T.asked[n - 1].audio.deviceId ? null : new DOMException('Could not start audio source', 'NotReadableError'));
      }, inputs[0].deviceId);
      assert.deepEqual(await now(0), listens(first, [RAW]), 'the stream that is running stays as it is');
      await lose();
      await back(2);
      assert.deepEqual(await now(1), listens(inputs[0], [demand(inputs[0].deviceId)]), 'a recovery');
      await page.evaluate((id) => {
        T.mic.stop();
        T.mic.setDevice(id);
      }, inputs[1].deviceId);
      await clickStart(page);
      assert.deepEqual(await now(2), listens(inputs[1], [demand(inputs[1].deviceId)]), 'a start');

      await page.evaluate(() => {
        T.refuse = null;
        T.mic.setDevice('a device that has gone');
      });
      const fallback = [demand('a device that has gone'), RAW];
      await lose();
      await back(5);
      assert.deepEqual(await now(3), listens(first, fallback), 'gone at a recovery');
      await page.evaluate(() => T.mic.stop());
      await clickStart(page);
      assert.deepEqual(await now(5), listens(first, fallback), 'gone at a start');
      const said = log.filter((line) => line.includes('is not there, asking for any'));
      t.diagnostic(`what the console says of a device that has gone: ${said[0]}`);
      assert.equal(said.length, 2);

      await page.evaluate(() => {
        T.mic.stop();
        T.mic.setDevice('');
      });
      await clickStart(page);
      assert.deepEqual(await now(7), listens(first, [RAW]), '\'\' leaves the choice to the browser');
      assert.ok(!(await page.evaluate(() => T.statuses())).includes('error'));
    });
  });

  test('start() twice in a row, and again while listening, is harmless', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => {
        T.create();
        T.setTarget(0);
        T.afterStart = () => {
          T.second = T.mic.start();
          T.same = T.second === T.started;
        };
      });
      const state = await clickStart(page);
      assert.equal(state.status, 'listening');
      assert.equal(await page.evaluate(() => T.same), true, 'the second call returns the promise of the first');
      assert.equal((await page.evaluate(() => T.mic.start())).status, 'listening');
      await untilMatches(page, 2);
      assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening']);
      assert.equal(await page.evaluate(() => T.asked.length), 1, 'the microphone was asked for once');
      assert.deepEqual(await page.evaluate(() => T.tracks()), ['live']);
    });
  });

  test('stop() during starting is harmless, whenever it comes', { timeout: 240000 }, async (t) => {
    const caught = [];
    // A start takes at least the 23 ms of a first block of audio, so the first of these come during 'starting' on any machine.
    for (const delay of [0, 1, 2, 5, 10, 20, 40, 80, 160]) {
      await withPage(browser, async (page) => {
        await page.evaluate((ms) => {
          T.create();
          T.setTarget(0);
          const stop = () => {
            T.caught = T.mic.state.status;
            T.mic.stop();
          };
          T.afterStart = () => (ms ? setTimeout(stop, ms) : stop());
        }, delay);
        await page.click('#start');
        await page.waitForFunction(() => T.caught, null, WAIT);
        const state = await page.evaluate(() => T.started);
        const status = await page.evaluate(() => T.caught);
        caught.push(status);
        // start() resolves when stop() ends it, with the state of the moment.
        assert.equal(state.status, status === 'starting' ? 'idle' : 'listening');
        // A microphone that the browser hands over after stop() must be let go as well.
        await page.waitForFunction(() => T.streams.length === T.asked.length && T.tracks().every((track) => track === 'ended'), null, WAIT);
        assert.deepEqual(await page.evaluate(() => T.mic.state), IDLE);
        assert.ok(!(await page.evaluate(() => T.statuses())).includes('error'));

        await page.evaluate(() => (T.afterStart = null));
        assert.equal((await clickStart(page)).status, 'listening', 'and start() works afterwards');
        await untilMatches(page, 1);
      });
    }
    t.diagnostic(`stop() came while the status was: ${caught.join(', ')}`);
    assert.ok(caught.filter((status) => status === 'starting').length >= 4, 'several of the stops came during starting');
  });
});

// ------------------------------------------------------------- 4. errors

/** Expects the input to be in the error state `code` once start() is over, with words for the player and nothing held. */
async function expectError(frame, code) {
  const state = await frame.evaluate(async () => {
    const reached = await T.started; // start() never rejects
    return reached.status === 'error' ? reached : T.mic.state; // the error may also have come later
  });
  assert.equal(state.status, 'error');
  assert.equal(state.error.code, code, JSON.stringify(state.error));
  assert.match(state.error.message, SENTENCE);
  assert.match(state.error.hint, SENTENCE);
  assert.deepEqual(await frame.evaluate(() => T.mic.state), state);
  assert.ok((await frame.evaluate(() => T.tracks())).every((track) => track === 'ended'), 'no microphone is left open');
  assert.equal(await frame.evaluate(() => T.mic.audioContext === (T.ctx || null)), true, 'no context of its own is left either');
  errorsSeen.set(code, (errorsSeen.get(code) || new Set()).add(`${state.error.message} ${state.error.hint}`));
  return state;
}

// The summary at the end of this file wants every error code. It can only judge when all of these tests ran.
let errorTestsPlanned = 0;
let errorTestsRun = 0;
/** A test that produces one of the errors. */
function errorTest(name, body) {
  errorTestsPlanned++;
  test(name, { timeout: 120000 }, async (t) => {
    errorTestsRun++;
    await body(t);
  });
}

describe('4. every error code, with a sentence a person can act on', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  errorTest('permission-denied: the site itself takes the microphone away (a Permissions-Policy header)', async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => T.create());
      await page.click('#start');
      const state = await expectError(page, 'permission-denied');
      assert.match(state.error.detail, /NotAllowedError/);
      // No setting of the player's can change this, so the words must not send them looking for one.
      assert.equal(state.error.message, 'This site does not let this page use the microphone.');
      assert.doesNotMatch(state.error.hint, /choose Allow|try again/i);
      assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'error']);
    }, `http://127.0.0.1:${special.port}/page.html?nomic`);
  });

  errorTest('permission-denied: the player says no (injected: nobody can answer the question in a headless browser)', async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => {
        T.create();
        T.refuse = () => new DOMException('Permission denied', 'NotAllowedError');
      });
      await page.click('#start');
      await expectError(page, 'permission-denied');
      // The player allows it after all and presses Start again.
      await page.evaluate(() => (T.refuse = null));
      assert.equal((await clickStart(page)).status, 'listening');
      assert.equal(await page.evaluate(() => T.mic.state.error), null);
    });
  });

  // Only Chromium says what a frame may do (document.featurePolicy). Where a browser does not say, the player may
  // just as well have said no: nobody is blamed, and the hint names the page around this one as a possibility.
  for (const [code, tells] of [['blocked-by-embedder', true], ['permission-denied', false]]) {
    const how = tells ? '' : ', in a browser that does not say what a frame may do (injected: no document.featurePolicy)';
    errorTest(`${code}: the page is shown in a frame of another site without the microphone${how}`, async () => {
      await withPage(browser, async (page) => {
        await page.evaluate((src) => (document.getElementById('frame').src = src), `http://localhost:${site.port}/page.html`);
        const frame = await (await page.waitForSelector('#frame')).contentFrame();
        await frame.waitForFunction(() => window.pageReady, null, WAIT);
        await frame.evaluate((told) => {
          if (!told) Object.defineProperty(document, 'featurePolicy', { value: undefined });
          T.create();
        }, tells);
        await frame.click('#start');
        const state = await expectError(frame, code);
        assert.match(state.error.hint, /own tab/);
      }, `${site.url}/outer.html`);
    });
  }

  // Chromium gives no microphone to a page without an origin of its own, whatever the frame's allow attribute says.
  errorTest('blocked-by-embedder: the page is shown in a sandboxed frame that is said to have the microphone', async () => {
    await withPage(browser, async (page) => {
      await page.evaluate((src) => {
        const frame = document.getElementById('frame');
        frame.allow = 'microphone';
        frame.sandbox = 'allow-scripts';
        frame.src = src;
      }, `http://localhost:${site.port}/page.html`);
      const frame = await (await page.waitForSelector('#frame')).contentFrame();
      await frame.waitForFunction(() => window.pageReady, null, WAIT);
      assert.deepEqual(await frame.evaluate(() => [self.origin, document.featurePolicy.allowsFeature('microphone')]), ['null', true]);
      await frame.evaluate(() => T.create());
      await frame.click('#start');
      const state = await expectError(frame, 'blocked-by-embedder');
      assert.match(state.error.detail, /SecurityError/);
    }, `${site.url}/outer.html`);
  });

  errorTest('insecure-context: the page is served without https', async () => {
    await withPage(browser, async (page) => {
      assert.equal(await page.evaluate(() => window.isSecureContext), false);
      await page.evaluate(() => T.create());
      await page.click('#start');
      const state = await expectError(page, 'insecure-context');
      assert.match(state.error.hint, /https/);
    }, `http://insecure.test:${site.port}/page.html`);
  });

  errorTest('unsupported: no getUserMedia (injected: navigator.mediaDevices taken away)', async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
        T.create();
      });
      await page.click('#start');
      const state = await expectError(page, 'unsupported');
      assert.match(state.error.detail, /getUserMedia/);
    });
  });

  errorTest('unknown: getUserMedia fails in a way that nobody knows (injected: it rejects with a TypeError)', async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => {
        T.create();
        T.refuse = () => new TypeError('something new');
      });
      await page.click('#start');
      const state = await expectError(page, 'unknown');
      assert.match(state.error.detail, /TypeError: something new/);
    });
  });

  errorTest('microphone-busy: the microphone cannot be read (injected: getUserMedia rejects with NotReadableError)', async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => {
        T.create();
        T.refuse = () => new DOMException('Could not start audio source', 'NotReadableError');
      });
      await page.click('#start');
      const state = await expectError(page, 'microphone-busy');
      assert.match(state.error.hint, /Another app/);
    });
  });

  errorTest('context-failed: the audio context that was passed in is closed', async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(async () => {
        T.ctx = new AudioContext();
        await T.ctx.close();
        T.create({ audioContext: T.ctx });
      });
      await page.click('#start');
      await expectError(page, 'context-failed');
      assert.equal(await page.evaluate(() => T.asked.length), 0, 'the player is not asked for a microphone that could not be used');
    });
  });

  errorTest('engine-failed: the engine file is missing', async () => {
    await withPage(browser, async (page, log) => {
      await page.evaluate(() => T.create({ urls: { engine: './piano/tests/fixtures/no-such-engine.js' } }));
      await page.click('#start');
      const state = await expectError(page, 'engine-failed');
      assert.match(state.error.detail, /no-such-engine/);
      assert.match(state.error.hint, /Reload/);
      assert.ok(log.some((line) => line.includes('status error') && line.includes('engine-failed')));
    });
  });

  errorTest('engine-failed: the engine throws when it is created', async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => T.create({ engineOptions: { profile: { stub: { throwAtCreate: true } } } }));
      await page.click('#start');
      const state = await expectError(page, 'engine-failed');
      assert.match(state.error.detail, /told to throw at creation/);
    });
  });

  test('the engine that mic.js loads by default is engine.js next to it', { timeout: 60000 }, async () => {
    await withPage(browser, async (page) => {
      const asked = [];
      page.on('request', (request) => asked.push(new URL(request.url()).pathname));
      const there = fs.existsSync(path.join(PIANO, 'engine.js'));
      // Not the stub this time: no urls at all.
      await page.evaluate(async () => {
        const { createMicInput } = await import('./piano/mic.js');
        T.mic = createMicInput({ onState: (state) => T.states.push(state) });
      });
      await page.click('#start');
      const state = await page.evaluate(() => T.started);
      assert.ok(asked.includes('/piano/engine.js'), `requested: ${asked.filter((name) => name.includes('engine')).join(', ')}`);
      assert.ok(asked.includes('/piano/engine-worker.js'));
      // The real engine is somebody else's work: when it is not there yet, that must be an error with words, not a crash.
      if (!there) assert.equal(state.error && state.error.code, 'engine-failed');
      else assert.ok(['listening', 'error'].includes(state.status));
    });
  });
});

describe('4. errors that need a browser without the fake microphone', () => {
  errorTest('no-microphone: the machine has no microphone', async () => {
    const browser = await launch(null, ['--use-fake-ui-for-media-stream']);
    try {
      await withPage(browser, async (page) => {
        await page.evaluate(() => T.create());
        await page.click('#start');
        const state = await expectError(page, 'no-microphone');
        assert.match(state.error.detail, /NotFoundError/);
        assert.match(state.error.hint, /Connect a microphone/);
      });
      // In a frame that may not use one, connecting one would change nothing.
      await withPage(browser, async (page) => {
        await page.evaluate((src) => (document.getElementById('frame').src = src), `http://localhost:${site.port}/page.html`);
        const frame = await (await page.waitForSelector('#frame')).contentFrame();
        await frame.waitForFunction(() => window.pageReady, null, WAIT);
        await frame.evaluate(() => T.create());
        await frame.click('#start');
        const state = await expectError(frame, 'blocked-by-embedder');
        assert.match(state.error.detail, /NotFoundError/);
      }, `${site.url}/outer.html`);
    } finally {
      await browser.close();
    }
  });

  errorTest('unsupported: getUserMedia is there and says that it is not supported, as inside some apps', async () => {
    const browser = await launch(null, ['--use-fake-device-for-media-stream']);
    try {
      await withPage(browser, async (page) => {
        await page.evaluate(() => T.create());
        await page.click('#start');
        const state = await expectError(page, 'unsupported');
        assert.match(state.error.detail, /NotSupportedError/);
        assert.match(state.error.hint, /normal browser/);
      });
    } finally {
      await browser.close();
    }
  });
});

// ------------------------------------------------------------- 5. recovery

describe('5. recovery', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  /** After `spoil` ran in the page: recovering, then listening on a new stream, with the engine holding the same target. */
  async function recovers(page, spoil, { at = null } = {}) {
    await listen(page);
    await untilMatches(page, 2);
    const context = await page.evaluate(() => (T.ctx = T.mic.audioContext) && T.ctx.state);
    const before = await page.evaluate(`(() => {
      (${spoil})(T.streams[0].getAudioTracks()[0]);
      return { status: T.mic.state.status, target: T.lastTarget, matches: T.matches().length };
    })()`);
    if (at) assert.equal(before.status, at);
    await page.waitForFunction(() => T.statuses().includes('recovering'), null, WAIT);
    await untilStatus(page, 'listening');
    assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening', 'recovering', 'listening']);
    assert.deepEqual(await page.evaluate(() => T.asked), [RAW, RAW], 'one new stream, asked for like the first');
    assert.deepEqual(await page.evaluate(() => T.tracks()), ['ended', 'live'], 'the old stream is let go');
    assert.equal(await page.evaluate(() => T.mic.audioContext === T.ctx && T.ctx.state), context, 'the same context, still running');
    // The file starts again with the new stream. Its first click must match the target that was set before.
    await untilMatches(page, before.matches + 2);
    const ids = await page.evaluate((n) => T.matches().slice(n, n + 2).map((match) => match.id), before.matches);
    assert.deepEqual(ids, [before.target, before.target + 1], 'the target is still set, and the page goes on from there');
    assert.equal(await page.evaluate(() => T.mic.state.silent), false);
    return before;
  }

  test('a track that ends (injected: the ended event of a stopped track)', { timeout: 120000 }, async () => {
    await withPage(browser, async (page, log) => {
      await recovers(page, (track) => {
        track.stop();
        track.dispatchEvent(new Event('ended'));
      }, { at: 'recovering' });
      assert.ok(log.some((line) => line.includes('[mic] recovering')));
    });
  });

  test('a track that ends without a word is found by the watchdog', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await recovers(page, (track) => track.stop(), { at: 'listening' });
    });
  });

  test('a stream that goes to exact zeros', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await recovers(page, (track) => (track.enabled = false), { at: 'listening' });
      const states = await page.evaluate(() => T.states.map((state) => [state.status, state.silent]));
      const silentAt = states.findIndex(([, silent]) => silent);
      assert.ok(silentAt > 0, 'state.silent was true');
      assert.equal(states[silentAt][0], 'listening', 'first the silence is reported');
      assert.equal(states[silentAt + 1][0], 'recovering', 'then the recovery');
    });
  });

  test('a target set while recovering is the one the engine holds afterwards', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await listen(page);
      await untilMatches(page, 1);
      const before = await page.evaluate(() => {
        const [track] = T.streams[0].getAudioTracks();
        track.stop();
        track.dispatchEvent(new Event('ended'));
        T.setTarget(50);
        return T.matches().length;
      });
      await untilStatus(page, 'listening');
      await untilMatches(page, before + 1);
      assert.equal(await page.evaluate((n) => T.matches()[n].id, before), 50);
    });
  });

  errorTest('a microphone that does not come back: device-lost (injected: every new request fails)', async () => {
    await withPage(browser, async (page) => {
      await listen(page);
      await page.evaluate(() => {
        T.refuse = () => new DOMException('Requested device not found', 'NotFoundError');
        const [track] = T.streams[0].getAudioTracks();
        track.stop();
        track.dispatchEvent(new Event('ended'));
      });
      await untilStatus(page, 'error');
      const state = await expectError(page, 'device-lost');
      assert.equal(state.error.message, 'The microphone was disconnected.');
      assert.match(state.error.detail, /NotFoundError/);
      assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening', 'recovering', 'error']);
      assert.equal(await page.evaluate(() => T.asked.length), 4, 'three tries');
    });
  });

  const homes = [['in the Worker', 'none', 'worklet-worker'], ['on the page\'s own thread', 'noWorker', 'worklet-main']];
  for (const [where, force, route] of homes) {
    errorTest(`an engine ${where} that throws in process() is reset, the page keeps running; repeated throws are an error`, async () => {
      await withPage(browser, async (page, log) => {
        await page.evaluate(`(${FORCE[force]})()`);
        assert.equal((await listen(page)).path, route);
        await untilMatches(page, 1);
        const before = await page.evaluate(() => {
          T.watch();
          T.mic.setOptions({ stub: { throwInProcess: 1 } });
          return T.matches().length;
        });
        await page.waitForFunction(() => T.report && T.report.resets === 1, null, WAIT);
        await untilMatches(page, before + 3);
        const ids = await page.evaluate((n) => T.matches().slice(n - 1).map((match) => match.id), before);
        assert.deepEqual(ids, ids.map((id, i) => ids[0] + i), 'the engine got its target again: the matches go on in order');
        assert.ok(spacingError(await page.evaluate((n) => T.matches().slice(n + 1), before)) < 1e-6, 'and its clock was set right again');
        assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening']);
        const told = (line) => line.includes('[mic] engine trouble') && line.includes('told to throw in process');
        assert.ok(log.some(told), 'the exception is in the console');

        await page.evaluate(() => T.mic.setOptions({ stub: { throwInProcess: Infinity } }));
        await untilStatus(page, 'error');
        const state = await expectError(page, 'engine-failed');
        assert.equal(state.error.message, 'The part of this app that recognises notes stopped working.');
        assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening', 'error']);
        // The page is alive, and Start gets a new engine. (It would get the remembered options too: take the order to throw back.)
        const more = await page.evaluate(() => {
          T.mic.setOptions({ stub: { throwInProcess: 0 } });
          return T.matches().length;
        });
        assert.equal((await clickStart(page)).status, 'listening');
        await untilMatches(page, more + 1);
        assert.equal((await stubProfile(page)).resets, 0, 'a fresh engine');
      });
    });
  }
});

// ------------------------------------------------------------- 6. fallbacks

describe('6. fallbacks, each named in state.path', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  const routes = [
    ['worklet-worker', [], 'nothing is taken away', 'none', {}],
    ['worklet-relay', [], 'no direct port: the browser has no MessageChannel', 'noMessageChannel', {}],
    ['worklet-relay', [], 'no direct port: a port handed to the worklet arrives dead', 'deadLine', {}],
    ['worklet-relay', [], 'no direct port: the browser refuses to hand a port to the worklet', 'portRefused', {}],
    ['worklet-main', ['main-thread-engine'], 'no Worker', 'noWorker', {}],
    ['worklet-main', ['main-thread-engine'], 'the Worker file cannot be loaded', 'none', { urls: { worker: './no-such-worker.js' } }],
    ['script-worker', ['lossy-path'], 'no AudioWorklet', 'noWorklet', {}],
    ['script-worker', ['lossy-path'], 'the worklet file cannot be loaded', 'none', { urls: { worklet: './no-such-worklet.js' } }],
    ['script-main', ['main-thread-engine', 'lossy-path'], 'neither Worker nor AudioWorklet', 'noWorkerNoWorklet', {}],
  ];
  for (const [route, warnings, why, force, options] of routes) {
    test(`${route}: ${why}`, { timeout: 120000 }, async (t) => {
      await withPage(browser, async (page) => {
        await page.evaluate(`(${FORCE[force]})()`);
        const state = await listen(page, options);
        assert.equal(state.path, route);
        assert.deepEqual(state.warnings.map((warning) => warning.code), warnings);
        for (const warning of state.warnings) assert.match(warning.message, SENTENCE);
        await untilMatches(page, 5);
        const matches = await page.evaluate(() => T.matches().slice(0, 5));
        assert.deepEqual(matches.map((match) => match.id), [0, 1, 2, 3, 4], 'clicks are heard and the page\'s answers reach the engine');
        const spacing = spacingError(matches.slice(1));
        t.diagnostic(`${route} (${why}): clicks are spaced as in the file to within ${(spacing * 1000).toFixed(3)} ms`);
        assert.ok(spacing < (route.startsWith('script') ? 0.015 : 1e-6));
        for (const match of matches) assert.ok(match.time <= match.at + AHEAD[route.split('-')[0]], 'an event is not from the future');
        const after = await page.evaluate(() => T.mic.state);
        assert.equal(after.status, 'listening');
        if (route.startsWith('worklet')) assert.equal(after.lostBlocks, 0);
        await page.evaluate(() => T.mic.stop());
        assert.deepEqual(await page.evaluate(() => T.tracks()), ['ended']);
        assert.deepEqual(await page.evaluate(() => T.mic.state), IDLE);
      });
    });
  }
});

// ------------------------------------------------------------- 7. content security policy

describe('7. under the content security policy default-src \'self\'', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  for (const [force, route] of [['none', 'worklet-worker'], ['noWorker', 'worklet-main'], ['noWorklet', 'script-worker']]) {
    test(`it listens (${route}) and violates nothing`, { timeout: 120000 }, async () => {
      await withPage(browser, async (page) => {
        const header = await page.evaluate(async () => (await fetch(location.href)).headers.get('content-security-policy'));
        assert.equal(header, "default-src 'self'");
        await page.evaluate(`(${FORCE[force]})()`);
        const state = await listen(page);
        assert.equal(state.path, route);
        await untilMatches(page, 3);
        assert.deepEqual(await page.evaluate(() => T.matches().slice(0, 3).map((match) => match.id)), [0, 1, 2]);
        assert.equal(await page.evaluate(() => T.mic.state.status), 'listening');
        assert.deepEqual(await page.evaluate(() => T.violations), [], 'nothing was refused by the policy');
        await page.evaluate(() => T.mic.stop());

        // The policy is really in force on this page: what it forbids is refused. (From a timer: code that the test
        // runs directly is exempt from the policy's ban on eval.)
        await page.evaluate(() => setTimeout(() => {
          try {
            T.evalSays = String(new Function('return 1')());
          } catch (error) {
            T.evalSays = error.name;
          }
          try {
            T.blobWorker = new T.Worker(URL.createObjectURL(new Blob(['postMessage(1)'], { type: 'text/javascript' })));
          } catch (error) {
            T.blobWorker = error.name;
          }
        }, 0));
        await page.waitForFunction(() => T.evalSays && T.violations.length >= 2, null, WAIT);
        assert.equal(await page.evaluate(() => T.evalSays), 'EvalError');
        const violations = await page.evaluate(() => T.violations);
        assert.ok(violations.some((violation) => violation.includes('blob')), 'a Worker from a blob is refused');
      }, `http://127.0.0.1:${special.port}/page.html`);
    });
  }
});

// ------------------------------------------------------------- 8. whose audio context

describe('8. the audio context', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  test('a context that is passed in is used, and stop() does not close it', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      // As a page with a synth does: the context is made in the tap, and the microphone input is given it.
      await page.evaluate(() => {
        T.onClick = () => {
          if (T.ctx) return;
          T.ctx = new AudioContext();
          T.create({ audioContext: T.ctx });
          T.setTarget(0);
        };
      });
      assert.equal((await clickStart(page)).status, 'listening');
      assert.equal(await page.evaluate(() => T.mic.audioContext === T.ctx), true);
      await untilMatches(page, 2);
      const matches = await page.evaluate(() => T.matches().slice(0, 2));
      // Event times are on the clock of that context.
      for (const match of matches) assert.ok(match.onsetTime > 0 && match.onsetTime < match.at);

      await page.evaluate(() => T.mic.stop());
      assert.deepEqual(await page.evaluate(() => T.tracks()), ['ended']);
      assert.equal(await page.evaluate(() => T.mic.audioContext === T.ctx), true);
      // close() would be under way by now. The context must still be running: its clock goes on.
      const time = await page.evaluate(() => T.ctx.currentTime);
      await page.waitForFunction((since) => T.ctx.currentTime > since + 0.5, time, WAIT);
      assert.equal(await page.evaluate(() => T.ctx.state), 'running');

      assert.equal((await clickStart(page)).status, 'listening', 'and it can be used again');
      await untilMatches(page, 4);
      await page.evaluate(() => T.mic.stop());
      assert.equal(await page.evaluate(() => T.ctx.state), 'running');
      await page.evaluate(() => T.ctx.close());
    });
  });

  test('a suspended context that is passed in is resumed by start()', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      // As when it was made outside any tap, or put to sleep by the page. (This browser lets a context run without
      // a tap, so the test suspends it.)
      const made = await page.evaluate(async () => {
        T.ctx = new AudioContext();
        await T.ctx.suspend();
        T.create({ audioContext: T.ctx });
        T.setTarget(0);
        return T.ctx.state;
      });
      assert.equal(made, 'suspended');
      assert.equal((await clickStart(page)).status, 'listening');
      assert.equal(await page.evaluate(() => T.ctx.state), 'running');
      await untilMatches(page, 1);
      await page.evaluate(() => {
        T.mic.stop();
        return T.ctx.close();
      });
    });
  });

  test('a context that mic.js made is closed by stop()', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await listen(page);
      assert.equal(await page.evaluate(() => (T.own = T.mic.audioContext).state), 'running');
      await page.evaluate(() => T.mic.stop());
      await page.waitForFunction(() => T.own.state === 'closed', null, WAIT);
      assert.equal(await page.evaluate(() => T.mic.audioContext), null);
    });
  });
});

// ------------------------------------------------------------- 9. pause, resume, targets

describe('9. pause, resume, and the latest target', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  test('pause() stops the events and keeps the microphone; resume() carries on', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await listen(page);
      await untilMatches(page, 2);
      const paused = await page.evaluate(() => {
        T.mic.pause();
        return { status: T.mic.state.status, events: T.events.length, target: T.lastTarget, time: T.mic.audioContext.currentTime };
      });
      assert.equal(paused.status, 'paused');
      // Two seconds of sound, with three or four clicks in them, go by unheard.
      await page.waitForFunction((since) => T.mic.audioContext.currentTime > since + 2, paused.time, WAIT);
      const during = await page.evaluate(() => {
        return { events: T.events.length, tracks: T.tracks(), asked: T.asked.length, state: T.mic.state };
      });
      assert.equal(during.events, paused.events, 'no event while paused');
      assert.equal(during.state.level, -120, 'and no level: nothing is heard');
      assert.deepEqual(during.tracks, ['live'], 'the microphone is kept');
      assert.equal(during.asked, 1);
      assert.equal(during.state.status, 'paused');

      assert.equal(await page.evaluate(() => {
        T.mic.resume();
        return T.mic.state.status;
      }), 'listening');
      const matched = await page.evaluate(() => T.matches().length);
      await untilMatches(page, matched + 4);
      const later = await page.evaluate((n) => T.matches().slice(n, n + 4), matched);
      const expected = [0, 1, 2, 3].map((k) => paused.target + k);
      assert.deepEqual(later.map((match) => match.id), expected, 'the engine goes on with the target it had');
      assert.ok(later[0].onsetTime > paused.time + 2, 'nothing from the pause is reported afterwards');
      assert.ok(spacingError(later.slice(1)) < 1e-6, 'and the clock is right after the pause');
      const state = await page.evaluate(() => T.mic.state);
      assert.equal(state.lostBlocks, 0, 'a pause is not a loss');
      assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening', 'paused', 'listening']);
      assert.equal((await stubProfile(page)).resets, 1, 'after a pause of half a second or more the engine starts afresh');
    });
  });

  test('pause() while starting: start() ends in paused, and resume() listens', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => {
        T.create();
        T.setTarget(0);
        T.afterStart = () => T.mic.pause();
      });
      const state = await clickStart(page);
      assert.equal(state.status, 'paused');
      const time = await page.evaluate(() => T.mic.audioContext.currentTime);
      await page.waitForFunction((since) => T.mic.audioContext.currentTime > since + 1, time, WAIT);
      assert.equal(await page.evaluate(() => T.events.length), 0);
      await page.evaluate(() => T.mic.resume());
      await untilMatches(page, 2);
      assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'paused', 'listening']);
      assert.equal(await page.evaluate(() => T.mic.state.lostBlocks), 0);
    });
  });

  test('a target set before start() is the one the engine starts with', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => {
        T.create();
        T.setTarget(5);
      });
      assert.equal((await clickStart(page)).status, 'listening');
      assert.equal((await stubProfile(page)).lastTarget.id, 5);
      await untilMatches(page, 2);
      assert.deepEqual(await page.evaluate(() => T.matches().slice(0, 2).map((match) => match.id)), [5, 6]);
    });
  });

  test('targets set during start(): the engine holds the latest', { timeout: 120000 }, async () => {
    for (const delays of [[0], [0, 10], [0, 40, 90], [0, 20, 70, 140, 220]]) {
      await withPage(browser, async (page) => {
        await page.evaluate((times) => {
          T.create();
          T.setTarget(1);
          T.afterStart = () => times.forEach((ms, i) => (ms ? setTimeout(() => T.setTarget(10 * (i + 1)), ms) : T.setTarget(10)));
        }, delays);
        assert.equal((await clickStart(page)).status, 'listening');
        const latest = 10 * delays.length;
        await page.waitForFunction((id) => T.lastTarget >= id, latest, WAIT);
        // The first click comes half a second into the stream, after all of these.
        await untilMatches(page, 1);
        assert.equal(await page.evaluate(() => T.matches()[0].id), latest);
        assert.ok((await stubProfile(page)).targets <= delays.length + 2);
      });
    }
  });

  test('a target set after a recovery reaches the engine', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await listen(page);
      await untilMatches(page, 1);
      await page.evaluate(() => {
        const [track] = T.streams[0].getAudioTracks();
        track.stop();
        track.dispatchEvent(new Event('ended')); // (injected: a stopped track says nothing by itself)
      });
      await page.waitForFunction(() => T.statuses().join() === 'starting,listening,recovering,listening', null, WAIT);
      const setAt = await page.evaluate(() => {
        T.setTarget(70);
        return T.mic.audioContext.currentTime;
      });
      // A match that was under way may already have moved the page on to 71: never back to what was set before.
      const held = (await stubProfile(page)).lastTarget.id;
      assert.ok(held === 70 || held === 71, `the engine holds target ${held}`);
      await page.waitForFunction((since) => T.matches().some((match) => match.onsetTime > since + 0.1), setAt, WAIT);
      const next = await page.evaluate((since) => T.matches().find((match) => match.onsetTime > since + 0.1), setAt);
      assert.ok(next.id === 70 || next.id === 71, `the next click matched target ${next.id}`);
    });
  });

  for (const force of ['none', 'noWorker']) {
    const where = force === 'none' ? 'in the Worker' : 'on the page\'s own thread';
    test(`what cannot be sent to the engine is refused, and nothing is spoilt (the engine is ${where})`, { timeout: 120000 }, async () => {
      await withPage(browser, async (page) => {
        await page.evaluate(`(${FORCE[force]})()`);
        const refused = async () => {
          const told = await page.evaluate(() => [
            () => T.mic.setTarget({ ...T.targetFor(50), draw: () => 1 }),
            () => T.mic.setTarget({ ...T.targetFor(50), at: document.body }),
            () => T.mic.setOptions({ stub: { busyMs: 1 }, callback: () => 1 }),
          ].map((call) => {
            try {
              call();
              return 'accepted';
            } catch (error) {
              return `${error.name}: ${error.message}`;
            }
          }));
          const words = (name) => new RegExp(`^TypeError: ${name}\\(\\): only plain data can be sent to the engine \\(.+\\)$`);
          for (const [i, name] of ['setTarget', 'setTarget', 'setOptions'].entries()) assert.match(told[i], words(name));
        };
        await page.evaluate(() => {
          T.create();
          T.setTarget(5);
          T.mic.setOptions({ octaveTolerant: true });
        });
        await refused(); // while idle
        assert.equal((await clickStart(page)).status, 'listening');
        await untilMatches(page, 1);
        await refused();
        await untilMatches(page, 3);
        assert.deepEqual(await page.evaluate(() => T.matches().slice(0, 3).map((match) => match.id)), [5, 6, 7]);
        assert.deepEqual((await stubProfile(page)).options, [{ octaveTolerant: true }]);
        await page.evaluate(() => T.mic.stop());
        const state = await clickStart(page);
        assert.equal(state.status, 'listening', JSON.stringify(state.error));
        const held = await stubProfile(page);
        assert.ok(held.lastTarget.id >= 8, `the new engine holds target ${held.lastTarget.id}`);
        assert.deepEqual(held.options, [{ octaveTolerant: true }]);
      });
    });
  }

  test('setTarget(null): the engine listens without matching, until there is a target again', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await listen(page);
      await untilMatches(page, 1);
      const cleared = await page.evaluate(() => {
        T.setTarget(null);
        return { matches: T.matches().length, time: T.mic.audioContext.currentTime };
      });
      await page.waitForFunction((since) => T.mic.audioContext.currentTime > since + 2, cleared.time, WAIT);
      const during = await page.evaluate((since) => {
        const hears = T.events.filter((event) => event.type === 'hear' && event.time > since).length;
        return { matches: T.matches().length, hears };
      }, cleared.time);
      assert.ok(during.matches <= cleared.matches + 1, 'at most the one match that was already on its way');
      assert.ok(during.hears > 20, 'it still hears');
      await page.evaluate(() => T.setTarget(20));
      await untilMatches(page, during.matches + 1);
      assert.equal(await page.evaluate((n) => T.matches()[n].id, during.matches), 20);
    });
  });
});

// ------------------------------------------------------------- 10. start() always ends

describe('10. start() always ends: files that come late or never, a capture processor that dies', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  /** Clicks Start on a page of the server that can hold files back; resolves with the state start() reached and the seconds it took. */
  async function timed(page) {
    const from = Date.now();
    const state = await clickStart(page);
    return { state, seconds: (Date.now() - from) / 1000 };
  }
  const held = (body) => withPage(browser, body, `http://127.0.0.1:${special.port}/page.html`);
  const create = (page, urls) => page.evaluate((files) => {
    T.create({ urls: files });
    T.setTarget(0);
  }, urls);

  /** The input on a context of the page's own: it outlives stop(), and with it what became of the worklet's file. */
  const onOwnContext = (page, worklet) => page.evaluate((file) => {
    T.onClick = () => {
      if (T.ctx) return;
      T.ctx = new AudioContext();
      T.create({ audioContext: T.ctx, urls: { worklet: file } });
      T.setTarget(0);
    };
  }, worklet);
  const askedFor = (part) => special.asked.filter((url) => url.includes(part));

  const LONG = { timeout: 180000 };
  test('a worklet file that never arrives: the ScriptProcessorNode takes over, also at the next Start on that context', LONG, async (t) => {
    await held(async (page) => {
      await onOwnContext(page, './piano/capture-worklet.js?hang');
      for (const round of [1, 2]) {
        const { state, seconds } = await timed(page);
        t.diagnostic(`Start ${round}: ${state.status} on '${state.path}' after ${seconds.toFixed(1)} s`);
        assert.equal(state.status, 'listening', JSON.stringify(state.error));
        assert.equal(state.path, 'script-worker');
        assert.deepEqual(state.warnings.map((warning) => warning.code), ['lossy-path']);
        assert.ok(seconds >= 5 && seconds < 30, `after ${seconds} s`);
        await untilMatches(page, round);
        await page.evaluate(() => T.mic.stop());
      }
      await page.evaluate(() => T.ctx.close());
    });
  });

  for (const [bad, what] of [['404', 'is not found'], ['cut', 'arrives by half']]) {
    test(`a worklet file that ${what} at the first request: asked for again at once, and nothing is lost by it`, LONG, async () => {
      await held(async (page, log) => {
        const address = `/piano/capture-worklet.js?bad=${bad}`;
        await onOwnContext(page, `.${address}`);
        const { state } = await timed(page);
        assert.equal(state.status, 'listening', JSON.stringify(state.error));
        assert.equal(state.path, 'worklet-worker');
        assert.deepEqual(state.warnings, []);
        const asked = askedFor(address);
        assert.equal(asked.length, 2, asked.join(' '));
        assert.equal(asked[0], address, 'the first request has the address as it was given');
        assert.ok(asked[1].startsWith(`${address}&retry=`), asked[1]);
        assert.ok(log.some((line) => line.includes('the worklet\'s file did not load, asking once more')));
        await untilMatches(page, 2);
        // The next Start on this context has the file already.
        await page.evaluate(() => T.mic.stop());
        assert.equal((await timed(page)).state.path, 'worklet-worker');
        assert.equal(askedFor(address).length, 2);
        await page.evaluate(() => T.mic.stop());
        await page.evaluate(() => T.ctx.close());
      });
    });
  }

  test('a worklet file that fails twice, then is good: one Start on the older route, not the whole session', LONG, async (t) => {
    await held(async (page) => {
      const address = '/piano/capture-worklet.js?bad=404-cut';
      await onOwnContext(page, `.${address}`);
      const first = await timed(page);
      assert.equal(first.state.status, 'listening', JSON.stringify(first.state.error));
      assert.equal(first.state.path, 'script-worker');
      assert.deepEqual(first.state.warnings.map((warning) => warning.code), ['lossy-path']);
      await untilMatches(page, 1);
      await page.evaluate(() => T.mic.stop());
      // The file would arrive now. Under the address that failed, this browser does not even ask for it.
      const byHand = await page.evaluate((file) => {
        return T.ctx.audioWorklet.addModule(file).then(() => 'loaded', (error) => error.name);
      }, `.${address}`);
      t.diagnostic(`the same address once more, by hand: ${byHand}; requests so far: ${askedFor(address).length}`);
      const known = askedFor(address).length;
      const next = await timed(page);
      assert.equal(next.state.path, 'worklet-worker');
      assert.deepEqual(next.state.warnings, []);
      const asked = askedFor(address);
      assert.equal(asked.length, known + 1);
      assert.ok(!asked.slice(0, -1).includes(asked[asked.length - 1]), `an address that was not used before: ${asked.join(' ')}`);
      await untilMatches(page, 2);
      await page.evaluate(() => T.mic.stop());
      await page.evaluate(() => T.ctx.close());
    });
  });

  test('a worklet file whose first request hangs: the older route after five seconds, the better one at the next Start', LONG, async () => {
    await held(async (page) => {
      await onOwnContext(page, './piano/capture-worklet.js?bad=hang');
      const first = await timed(page);
      assert.equal(first.state.path, 'script-worker');
      assert.ok(first.seconds >= 5 && first.seconds < 30, `after ${first.seconds} s`);
      await untilMatches(page, 1);
      await page.evaluate(() => T.mic.stop());
      const next = await timed(page);
      assert.equal(next.state.path, 'worklet-worker');
      assert.deepEqual(next.state.warnings, []);
      await untilMatches(page, 2);
      await page.evaluate(() => T.mic.stop());
      await page.evaluate(() => T.ctx.close());
    });
  });

  test('a Worker file that never arrives: the engine runs on the page\'s own thread after three seconds', { timeout: 120000 }, async () => {
    await held(async (page) => {
      await create(page, { worker: './piano/engine-worker.js?hang' });
      const { state, seconds } = await timed(page);
      assert.equal(state.status, 'listening', JSON.stringify(state.error));
      assert.equal(state.path, 'worklet-main');
      assert.ok(seconds >= 3 && seconds < 30, `after ${seconds} s`);
      await untilMatches(page, 1);
    });
  });

  errorTest('engine-failed: the engine file never arrives', async () => {
    await held(async (page) => {
      await create(page, { engine: './piano/tests/fixtures/stub-engine.js?hang' });
      const { seconds } = await timed(page);
      const state = await expectError(page, 'engine-failed');
      assert.match(state.error.detail, /did not load within 20 s/);
      assert.ok(seconds >= 20 && seconds < 60, `after ${seconds} s`);
    });
  });

  test('an engine file that takes nine seconds: the Worker that loads it is waited for, and nothing is loaded twice', LONG, async () => {
    await held(async (page) => {
      await create(page, { engine: './piano/tests/fixtures/stub-engine.js?wait=9000' });
      const { state, seconds } = await timed(page);
      assert.equal(state.status, 'listening', JSON.stringify(state.error));
      assert.equal(state.path, 'worklet-worker');
      assert.deepEqual(state.warnings, [], 'not on the page\'s thread');
      assert.ok(seconds >= 9 && seconds < 40, `after ${seconds} s`);
      assert.equal(special.asked.filter((url) => url.endsWith('stub-engine.js?wait=9000')).length, 1);
      await untilMatches(page, 1);
    });
  });

  test('a capture processor that throws while listening: the ScriptProcessorNode takes over and the microphone stays', LONG, async () => {
    await withPage(browser, async (page, log) => {
      assert.equal((await listen(page, { urls: { worklet: './dying-worklet.js' } })).path, 'worklet-worker');
      await page.waitForFunction(() => T.mic.state.path === 'script-worker', null, WAIT);
      const before = await page.evaluate(() => ({ matches: T.matches().length, target: T.lastTarget }));
      await untilMatches(page, before.matches + 3);
      const seen = await page.evaluate((n) => ({
        state: T.mic.state, statuses: T.statuses(), asked: T.asked.length, tracks: T.tracks(),
        ids: T.matches().slice(n).map((match) => match.id),
      }), before.matches);
      assert.deepEqual(seen.statuses, ['starting', 'listening'], 'not a lost microphone, and not an error');
      assert.equal(seen.asked, 1, 'the stream that was there is used on');
      assert.deepEqual(seen.tracks, ['live']);
      assert.deepEqual(seen.state.warnings.map((warning) => warning.code).filter((code) => code !== 'blocks-lost'), ['lossy-path']);
      assert.deepEqual(seen.ids.slice(0, 3), [0, 1, 2].map((k) => before.target + k), 'the engine and its target are the same');
      assert.ok(log.some((line) => line.includes('the capture processor stopped with an error')));
    });
  });

  test('a capture processor that throws when it is made: start() ends on the ScriptProcessorNode route', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      const state = await listen(page, { urls: { worklet: './stillborn-worklet.js' } });
      assert.equal(state.path, 'script-worker');
      assert.deepEqual(state.warnings.map((warning) => warning.code), ['lossy-path']);
      await untilMatches(page, 2);
      assert.equal(await page.evaluate(() => T.asked.length), 1);
    });
  });
});

// ------------------------------------------------------------- 11. trouble that is nobody's fault

describe('11. while listening: a slow engine, a system that takes the sound away, a microphone without sound', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  const codes = (state) => state.warnings.map((warning) => warning.code);
  /** Waits until the context's clock has moved on by `seconds`. */
  const audioPasses = async (page, seconds) => {
    const since = await page.evaluate(() => T.mic.audioContext.currentTime);
    await page.waitForFunction(([from, more]) => T.mic.audioContext.currentTime > from + more, [since, seconds], WAIT);
  };
  /** How old the newest event was when the page got it, in seconds. */
  const behind = (page) => page.evaluate(() => {
    const event = T.events[T.events.length - 1];
    return event.at - event.time;
  });

  const LONG = { timeout: 180000 };
  test('an engine that needs more time than the sound lasts: what it cannot take is dropped and counted', LONG, async (t) => {
    await withPage(browser, async (page) => {
      await listen(page);
      await page.evaluate(() => T.mic.setOptions({ stub: { busyMs: 35 } })); // for every block of 23 ms
      await page.waitForFunction(() => T.mic.state.lostBlocks > 0, null, WAIT);
      const state = await page.evaluate(() => T.mic.state);
      assert.ok(codes(state).includes('cannot-keep-up') && codes(state).includes('blocks-lost'), codes(state).join());
      assert.ok(state.cpu > 1.2, `cpu ${state.cpu}`);
      assert.equal(state.status, 'listening');
      let worst = 0;
      for (let i = 0; i < 12; i++) {
        await audioPasses(page, 0.5);
        worst = Math.max(worst, await behind(page));
      }
      const dropped = await page.evaluate(() => T.mic.state.lostBlocks);
      t.diagnostic(`six seconds on, ${dropped} blocks were dropped; events came at most ${worst.toFixed(2)} s late`);
      assert.ok(worst < 3.5, `the engine was ${worst} s behind`);
      // The device is free again: the engine catches up.
      await page.evaluate(() => T.mic.setOptions({ stub: { busyMs: 0 } }));
      await page.waitForFunction(() => {
        const event = T.events[T.events.length - 1];
        return event.at - event.time < 0.3;
      }, null, WAIT);
      assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening']);
    });
  });

  // The audio thread slept as well, so nothing has piled up and there is nothing to catch up with. An engine that is taken
  // for one that is hours behind would be deaf for as many hours.
  for (const [route, force] of [['worklet-worker', 'none'], ['worklet-main', 'noWorker'], ['script-worker', 'noWorklet']]) {
    test(`the computer sleeps while the engine is in the middle of a block (injected; ${route}): it hears on at once`, LONG, async (t) => {
      await withPage(browser, async (page) => {
        await page.evaluate(`(${FORCE[force]})()`);
        assert.equal((await listen(page, { urls: { engine: './nap-engine.js' } })).path, route);
        await untilMatches(page, 1);
        for (const naps of [[3600000], [1500, 1500, 1500]]) { // an hour; and short stops in a row, which must not add up
          const [slept, from] = await page.evaluate(async (list) => {
            const { ahead } = await T.mic.getProfile();
            T.mic.setOptions({ naps: list });
            return [ahead, T.mic.audioContext.currentTime];
          }, naps);
          await audioPasses(page, 3);
          const seen = await page.evaluate(async (since) => ({
            ahead: (await T.mic.getProfile()).ahead, hears: T.events.filter((event) => event.type === 'hear' && event.time > since).length,
          }), from);
          assert.equal(seen.ahead - slept, naps.reduce((sum, ms) => sum + ms), 'it did sleep');
          t.diagnostic(`${naps.length} x ${naps[0] / 1000} s of sleep: in the next three seconds ${seen.hears} events 'hear' of 45`);
          assert.ok(seen.hears >= 36, `${seen.hears} events`);
        }
        const heard = await page.evaluate(() => T.matches().length);
        await untilMatches(page, heard + 1);
        assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening']);
        const told = await page.evaluate(() => T.states.flatMap((state) => state.warnings.map((warning) => warning.code)));
        assert.ok(!told.includes('cannot-keep-up'), 'and the player is not told that the device is too slow');
      });
    });
  }

  test('a context that is suspended from outside: resumed, the engine starts afresh, the hole is counted', LONG, async () => {
    await withPage(browser, async (page) => {
      await listen(page);
      await untilMatches(page, 1);
      const before = await page.evaluate(async () => {
        const made = { matches: T.matches().length, target: T.lastTarget };
        await T.mic.audioContext.suspend();
        return made;
      });
      await page.waitForFunction(() => T.mic.audioContext.state === 'running' && T.mic.state.lostBlocks >= 1, null, WAIT);
      await untilMatches(page, before.matches + 2);
      const seen = await page.evaluate((n) => ({
        statuses: T.statuses(), asked: T.asked.length, ids: T.matches().slice(n, n + 2).map((match) => match.id),
        told: T.states.some((state) => state.warnings.some((warning) => warning.code === 'interrupted')), state: T.mic.state,
      }), before.matches);
      assert.deepEqual(seen.statuses, ['starting', 'listening'], 'no recovery');
      assert.equal(seen.asked, 1);
      assert.ok(seen.told, 'the warning was up meanwhile');
      assert.ok(!codes(seen.state).includes('interrupted'), 'and is gone');
      assert.ok(codes(seen.state).includes('blocks-lost'));
      // The context's frame counter stood still, so no frame number shows the hole: the engine is told.
      assert.equal((await stubProfile(page)).resets, 1);
      assert.deepEqual(seen.ids, [before.target, before.target + 1], 'the target is kept');
    });
  });

  test('a track that the system mutes (injected): a warning, no new stream, no error; it goes on afterwards', LONG, async () => {
    await withPage(browser, async (page) => {
      await listen(page);
      await untilMatches(page, 1);
      await page.evaluate(() => {
        const [track] = T.streams[0].getAudioTracks();
        T.mute = (on) => {
          Object.defineProperty(track, 'muted', { value: on, configurable: true });
          track.enabled = !on; // a muted track delivers exact zeros
          track.dispatchEvent(new Event(on ? 'mute' : 'unmute'));
        };
        T.mute(true);
      });
      assert.deepEqual(codes(await page.evaluate(() => T.mic.state)), ['interrupted']);
      await audioPasses(page, 4); // twice what a microphone that went dead would be given
      const during = await page.evaluate(() => {
        return { state: T.mic.state, asked: T.asked.length, matches: T.matches().length, target: T.lastTarget };
      });
      assert.equal(during.state.status, 'listening');
      assert.equal(during.state.silent, true);
      assert.equal(during.state.level, -120);
      assert.deepEqual(codes(during.state), ['interrupted'], 'and that is not a microphone without sound');
      assert.equal(during.asked, 1);
      await page.evaluate(() => T.mute(false));
      await page.waitForFunction(() => T.mic.state.lostBlocks >= 1 && !T.mic.state.silent, null, WAIT);
      await untilMatches(page, during.matches + 2);
      const ids = await page.evaluate((n) => T.matches().slice(n, n + 2).map((match) => match.id), during.matches);
      assert.deepEqual(ids, [during.target, during.target + 1]);
      assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening']);
      assert.deepEqual(await page.evaluate(() => T.tracks()), ['live']);
      assert.ok(!codes(await page.evaluate(() => T.mic.state)).includes('interrupted'));
    });
  });

  test('a microphone that goes dead again and again (injected), after a few seconds of sound: replaced every time', LONG, async (t) => {
    await withPage(browser, async (page) => {
      await listen(page);
      await untilMatches(page, 1);
      for (const nth of [0, 1, 2]) {
        if (nth) await audioPasses(page, 4);
        const from = await page.evaluate((n) => {
          T.streams[n].getAudioTracks()[0].enabled = false; // exact zeros from now on
          return T.mic.audioContext.currentTime;
        }, nth);
        await page.waitForFunction((n) => {
          return T.streams.length === n && T.mic.state.status === 'listening' && !T.mic.state.silent;
        }, nth + 2, WAIT);
        const seconds = await page.evaluate((since) => T.mic.audioContext.currentTime - since, from);
        t.diagnostic(`dead stream ${nth + 1}: replaced and heard again after ${seconds.toFixed(2)} s`);
      }
      const heard = await page.evaluate(() => T.matches().length);
      await untilMatches(page, heard + 2);
      assert.equal(await page.evaluate(() => T.asked.length), 4);
      assert.deepEqual(await page.evaluate(() => T.tracks()), ['ended', 'ended', 'ended', 'live']);
      const again = ['recovering', 'listening'];
      assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening', ...again, ...again, ...again]);
      assert.ok(!codes(await page.evaluate(() => T.mic.state)).includes('no-sound'));
    });
  });

  // The whole room is made on the page (injected), on the audio thread's clock: a strike, eleven seconds of the faintest noise,
  // and exact zeros until the next strike. Every stream that is asked for carries what is to be heard in it at that moment.
  test('a microphone that sends exact zeros whenever the room is quiet: one new stream, at most one missed note', LONG, async (t) => {
    await withPage(browser, async (page) => {
      const rests = [1.6, 1.8, 6]; // seconds
      await page.evaluate((list) => {
        T.onClick = () => { // a context may only run when it is made in a click
          const room = (T.room = new AudioContext());
          const starts = list.reduce((all, rest) => [...all, all[all.length - 1] + 11 + rest], [0.5]);
          T.over = starts[starts.length - 1] + 1;
          const sound = room.createBuffer(1, Math.ceil((T.over + 60) * room.sampleRate), room.sampleRate);
          const x = sound.getChannelData(0);
          for (const start of starts) {
            const from = Math.round(start * room.sampleRate);
            for (let i = 0; i < 11 * room.sampleRate; i++) x[from + i] = i < 441 ? 0.5 : i % 2 ? 1e-4 : -1e-4;
          }
          const player = room.createBufferSource();
          player.buffer = sound;
          player.start();
          T.said = []; // [second in the room, silent, whether 'no-sound' is up], ten times a second
          setInterval(() => {
            const { silent, warnings } = T.mic.state;
            T.said.push([room.currentTime, silent, warnings.some((warning) => warning.code === 'no-sound')]);
          }, 100);
          navigator.mediaDevices.getUserMedia = async (constraints) => {
            T.asked.push(constraints);
            const line = room.createMediaStreamDestination();
            player.connect(line);
            T.streams.push(line.stream);
            return line.stream;
          };
        };
      }, rests);
      await listen(page);
      await page.waitForFunction(() => T.room.currentTime > T.over, null, { ...WAIT, timeout: 150000 });
      const seen = await page.evaluate(() => ({
        matches: T.matches().length, asked: T.asked.length, statuses: T.statuses(), state: T.mic.state,
        last: T.said.filter(([at]) => at > T.over - 1 - 6 && at < T.over - 1), // the rest of six seconds
      }));
      t.diagnostic(`rests of ${rests.join(', ')} s: ${seen.matches} of ${rests.length + 1} strikes heard, ${seen.asked - 1} new stream(s)`);
      assert.equal(seen.asked, 2, 'a rest that ends by itself shows that the stream is not dead');
      assert.ok(seen.matches >= rests.length, `${seen.matches} strikes heard`);
      assert.deepEqual(seen.statuses, ['starting', 'listening', 'recovering', 'listening']);
      assert.ok(seen.last.some(([, silent]) => silent), 'the page can know in a long rest that nothing is heard');
      assert.ok(!seen.last.some(([, , warned]) => warned), 'but is not told of a muted microphone: this one is known for its zeros by now');
      assert.deepEqual([seen.state.silent, codes(seen.state)], [false, []]);
      await page.evaluate(() => T.room.close());
    });
  });

  // A microphone that sends exact zeros (injected: the track is switched off), for `ms` milliseconds or for good.
  const zerosFirst = (page, ms) => page.evaluate((wake) => {
    const real = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await real(constraints);
      const [track] = stream.getAudioTracks();
      track.enabled = false;
      if (wake) setTimeout(() => (track.enabled = true), wake);
      return stream;
    };
    T.create();
    T.setTarget(0);
  }, ms);

  test('a microphone that is slow to deliver its first sound: starting until the sound is there, and it is kept', LONG, async () => {
    await withPage(browser, async (page) => {
      await zerosFirst(page, 2500); // a headset that changes its mode takes two or three seconds
      const from = Date.now();
      const state = await clickStart(page);
      assert.equal(state.status, 'listening', JSON.stringify(state.error));
      assert.equal(state.silent, false, 'listening means that sound arrives');
      assert.deepEqual(state.warnings, []);
      assert.ok(Date.now() - from >= 2500);
      await untilMatches(page, 2);
      assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening']);
      assert.equal(await page.evaluate(() => T.asked.length), 1, 'the microphone that was slow is the one in use');
    });
  });

  test('a microphone that is silent from the start: listening after five seconds, as silent; a warning, no new stream', LONG, async () => {
    await withPage(browser, async (page) => {
      await zerosFirst(page, 0);
      const from = Date.now();
      const state = await clickStart(page);
      assert.equal(state.status, 'listening', JSON.stringify(state.error));
      assert.equal(state.silent, true);
      assert.ok(Date.now() - from >= 5000);
      await page.waitForFunction(() => T.mic.state.warnings.some((warning) => warning.code === 'no-sound'), null, WAIT);
      await audioPasses(page, 4);
      const later = await page.evaluate(() => ({ state: T.mic.state, statuses: T.statuses(), asked: T.asked.length, tracks: T.tracks() }));
      assert.deepEqual(later.statuses, ['starting', 'listening']);
      assert.deepEqual(codes(later.state), ['no-sound']);
      assert.match(later.state.warnings[0].message, SENTENCE);
      assert.equal(later.asked, 1);
      assert.deepEqual(later.tracks, ['live']);
      // The player finds the switch.
      await page.evaluate(() => (T.streams[0].getAudioTracks()[0].enabled = true));
      await untilMatches(page, 1);
      assert.deepEqual(await page.evaluate(() => [T.mic.state.silent, T.mic.state.warnings.length]), [false, 0]);
    });
  });
});

// ------------------------------------------------------------- beyond the eleven points

describe('one input channel, never a mix', () => {
  let browser;
  before(async () => {
    browser = await launch('right.wav');
  });
  after(() => browser.close());

  for (const [force, route] of [['none', 'worklet-worker'], ['noWorklet', 'script-worker']]) {
    const name = `sound on the right channel only (${route}): the level is that of the tone, not half of it, not silence`;
    test(name, { timeout: 120000 }, async (t) => {
      await withPage(browser, async (page) => {
        await page.evaluate(`(${FORCE[force]})()`);
        assert.equal((await listen(page)).path, route);
        await page.waitForFunction(() => T.events.filter((event) => event.type === 'hear').length > 30, null, WAIT);
        const levels = await page.evaluate(() => T.events.filter((event) => event.type === 'hear').slice(-15).map((event) => event.level));
        levels.sort((a, b) => a - b);
        t.diagnostic(`${route}: levels ${levels[0].toFixed(2)} to ${levels[14].toFixed(2)} dBFS for a tone at -9.03`);
        // A mix of both channels would read -15, the dead left channel -120. Each buffer of zeros that the fake
        // microphone puts in (see the top of this file) takes 0.7 dB off the reading it falls into.
        assert.ok(Math.abs(levels[7] + 9.03) < 0.1, `the reading in the middle is ${levels[7]}`);
        assert.ok(levels[0] > -12 && levels[14] < -8.5, `levels ${levels[0]} to ${levels[14]}`);
        assert.equal(await page.evaluate(() => T.mic.state.silent), false);
        assert.deepEqual(await page.evaluate(() => T.statuses()), ['starting', 'listening']);
      });
    });
  }
});

describe('the sound for the page, written down (record)', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  // How far a click may lie from where its event says it was, in frames. On a 'script-' route both are put right by an
  // average that wavers, and the chunks keep the first one they got for as long as it is no more than 20 ms wrong.
  for (const [force, route, within] of [['none', 'worklet-worker', 1], ['noWorklet', 'script-worker', 0.025 * RATE]]) {
    test(`${route}: chunks arrive while it is on, and each click lies on them where its event says`, { timeout: 120000 }, async (t) => {
      await withPage(browser, async (page) => {
        await page.evaluate(`(${FORCE[force]})()`);
        assert.equal((await listen(page)).path, route);
        await untilMatches(page, 2);
        assert.equal(await page.evaluate(() => T.tape.length), 0, 'nothing is written down unasked');
        const before = await page.evaluate(() => T.mic.record(true) || T.matches().length);
        await untilMatches(page, before + 7);
        const { rows, chunks, holes } = await page.evaluate(async (rate) => {
          T.mic.record(false);
          await T.mic.getProfile(); // the answer comes after what was begun of the tape
          const chunks = T.tape.map((chunk) => ({ ...chunk, end: chunk.frame + chunk.count * chunk.step, data: chunk.data.length }));
          const rows = T.matches().map((match) => {
            const near = Math.round(match.onsetTime * rate);
            if (near < chunks[0].frame + 1000 || near > chunks[chunks.length - 1].end - 1000) return null;
            const place = T.soundOf(T.tape, near - 2000, near + 2000).findIndex((value) => value > 0.25);
            return place < 0 ? Infinity : near - 2000 + place - match.onsetTime * rate;
          });
          const holes = chunks.filter((chunk, i) => i && chunk.frame !== chunks[i - 1].end).length;
          return { rows: rows.filter((row) => row !== null), chunks, holes };
        }, RATE);
        const seconds = chunks.reduce((sum, chunk) => sum + (chunk.count * chunk.step) / RATE, 0);
        const bytes = chunks.reduce((sum, chunk) => sum + chunk.data, 0);
        t.diagnostic(`${route}: ${chunks.length} chunks, ${seconds.toFixed(2)} s, ${(bytes / seconds / 1000).toFixed(1)} kB a second, ` +
          `${holes} holes; the clicks lie ${rows.map((row) => row.toFixed(1)).join(', ')} frames beside their events`);
        assert.ok(rows.length >= 5, `${rows.length} clicks could be compared`);
        for (const row of rows) assert.ok(Math.abs(row) <= within, `a click ${row} frames beside its event`);
        assert.ok(bytes / seconds < 25000);
        if (route === 'worklet-worker') assert.equal(holes, 0, 'one piece of sound');
        // It was ended: nothing more comes.
        await untilMatches(page, before + 10);
        assert.equal(await page.evaluate(() => T.tape.length), chunks.length);
      });
    });
  }
});

describe('warnings', () => {
  let browser;
  before(async () => {
    browser = await launch('clicks.wav');
  });
  after(() => browser.close());

  // The stream is asked for once more, and when that does not help either, the player is told.
  test('processing-on: voice processing stays on (injected: the track says so)', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => (T.settings = { echoCancellation: true, noiseSuppression: true, autoGainControl: false }));
      const state = await listen(page);
      assert.deepEqual(state.warnings.map((warning) => warning.code), ['processing-on']);
      assert.match(state.warnings[0].message, SENTENCE);
      assert.deepEqual(state.processing, { echoCancellation: true, noiseSuppression: true, autoGainControl: false });
      assert.deepEqual(await page.evaluate(() => T.asked), [RAW, RAW]);
      assert.deepEqual(await page.evaluate(() => T.tracks()), ['ended', 'live'], 'the first stream was let go before the second was used');
      // With a microphone that was picked, both requests are for that one.
      const [picked] = await others(page);
      await page.evaluate((id) => {
        T.mic.stop();
        T.mic.setDevice(id);
      }, picked.deviceId);
      assert.equal((await clickStart(page)).deviceLabel, picked.label);
      assert.deepEqual(await page.evaluate(() => T.asked.slice(2)), [demand(picked.deviceId), demand(picked.deviceId)]);
      assert.deepEqual(await page.evaluate(() => T.tracks()), ['ended', 'ended', 'ended', 'live']);
    });
  });

  // Asking once more must not cost the player a microphone that works: the first stream is kept until the second
  // is there, and used when it does not come.
  test('processing-on: the second request fails (injected): the microphone that works is used', { timeout: 120000 }, async () => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => {
        T.settings = { echoCancellation: true, noiseSuppression: false, autoGainControl: false };
        T.refuse = (call) => (call > 1 ? new DOMException('Could not start audio source', 'NotReadableError') : null);
      });
      const state = await listen(page);
      assert.deepEqual(state.warnings.map((warning) => warning.code), ['processing-on']);
      await untilMatches(page, 2);
      const later = await page.evaluate(() => ({ statuses: T.statuses(), asked: T.asked.length, tracks: T.tracks() }));
      assert.deepEqual(later, { statuses: ['starting', 'listening'], asked: 2, tracks: ['live'] }, 'the first stream delivers');
    });
  });

  test('low-sample-rate: a context at 16 kHz', { timeout: 120000 }, async (t) => {
    await withPage(browser, async (page) => {
      await page.evaluate(() => {
        T.onClick = () => {
          T.ctx = new AudioContext({ sampleRate: 16000 });
          T.create({ audioContext: T.ctx });
          T.setTarget(0);
        };
      });
      const state = await clickStart(page);
      assert.equal(state.status, 'listening');
      assert.equal(state.sampleRate, 16000);
      assert.deepEqual(state.warnings.map((warning) => warning.code), ['low-sample-rate']);
      assert.equal((await stubProfile(page)).sampleRate, 16000, 'the engine is told the rate of the audio it gets');
      await untilMatches(page, 4);
      const matches = await page.evaluate(() => T.matches().slice(1, 4));
      const spacing = spacingError(matches);
      t.diagnostic(`at 16 kHz: clicks are spaced as in the file to within ${(spacing * 1000).toFixed(3)} ms (one sample is 0.0625 ms)`);
      assert.ok(spacing < 0.001, 'the clock is right at that rate too');
      await page.evaluate(() => {
        T.mic.stop();
        return T.ctx.close();
      });
    });
  });
});

describe('4. (summary)', () => {
  test('every error code was produced by a test above, each with words of its own', (t) => {
    if (errorTestsRun < errorTestsPlanned) {
      t.skip('not all of the tests that produce errors ran');
      return;
    }
    assert.deepEqual([...errorsSeen.keys()].sort(), [...ERROR_CODES].sort());
    const words = [...errorsSeen.values()].flatMap((sentences) => [...sentences]);
    assert.equal(new Set(words).size, words.length, 'no two codes say the same');
    for (const [code, sentences] of errorsSeen) for (const sentence of sentences) t.diagnostic(`${code}: ${sentence}`);
  });
});

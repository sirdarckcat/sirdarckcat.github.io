// Renders the synth in a real browser (Chromium's OfflineAudioContext, through Playwright) and
// examines the samples. synth.test.mjs checks what the synth asks of the audio engine; this
// checks what comes out of one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const SAMPLE_RATE = 44100;
const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let server;
let browser;
let page;

before(async () => {
  server = await startServer(pianoDir);
  browser = await chromium.launch();
  page = await browser.newPage();
  // The synth is a module, so a page of the same origin has to import it. An empty page will do.
  await page.route('**/empty-page', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>synth</title>' }));
  await page.goto(`${server.url}/empty-page`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) await server.close();
});

/**
 * Renders the synth for `seconds` at full volume and returns the samples.
 *
 * @param {number} seconds
 * @param {Array<Array>} calls  what to ask of the synth before rendering starts, each [method, ...arguments]
 * @param {Array<{ at: number, calls: Array<Array> }>} [later]  what to ask once rendering has reached a time, as a page
 *   that plays live would. The engine pauses on a block of 128 samples, so up to 3 ms after `at`.
 * @returns {Promise<Float32Array>}
 */
async function render(seconds, calls, later = []) {
  const base64 = await page.evaluate(
    async ({ seconds, sampleRate, calls, later }) => {
      const { createSynth } = await import('/synth.js');
      const ctx = new OfflineAudioContext(1, Math.round(seconds * sampleRate), sampleRate);
      const synth = createSynth(ctx);
      const ask = (list) => {
        for (const [method, ...args] of list) synth[method](...args);
      };
      ask(calls);
      for (const step of later) {
        ctx.suspend(step.at).then(() => {
          ask(step.calls);
          ctx.resume();
        });
      }
      const rendered = await ctx.startRendering();
      const bytes = new Uint8Array(rendered.getChannelData(0).buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(binary);
    },
    { seconds, sampleRate: SAMPLE_RATE, calls, later }
  );
  const bytes = Buffer.from(base64, 'base64');
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

// ------------------------------------------------------------- measuring

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
const cents = (frequency, reference) => 1200 * Math.log2(frequency / reference);
const db = (ratio) => 20 * Math.log10(ratio);
const at = (seconds) => Math.round(seconds * SAMPLE_RATE);

/** The largest sample, in size, between two times. */
function peak(samples, from = 0, to = Infinity) {
  let highest = 0;
  for (let i = Math.max(0, at(from)); i < Math.min(samples.length, at(to)); i++) highest = Math.max(highest, Math.abs(samples[i]));
  return highest;
}

/** The largest difference between two renderings, sample by sample, between two times. */
function difference(a, b, from = 0, to = Infinity) {
  let largest = 0;
  for (let i = at(from); i < Math.min(a.length, b.length, at(to)); i++) largest = Math.max(largest, Math.abs(a[i] - b[i]));
  return largest;
}

function rms(samples, from, to) {
  let sum = 0;
  for (let i = at(from); i < at(to); i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (at(to) - at(from)));
}

/**
 * How sharply the waveform turns at its sharpest between two times: the largest second
 * difference. A smooth sound has small ones; a click, which is a step in the waveform, has one
 * about as large as the step.
 */
function bend(samples, from, to) {
  let sharpest = 0;
  for (let i = Math.max(2, at(from)); i < Math.min(samples.length, at(to)); i++) {
    sharpest = Math.max(sharpest, Math.abs(samples[i] - 2 * samples[i - 1] + samples[i - 2]));
  }
  return sharpest;
}

// In-place radix-2 FFT of a complex signal given as two arrays.
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const turn = (-2 * Math.PI) / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < size / 2; k++) {
        const cos = Math.cos(turn * k);
        const sin = Math.sin(turn * k);
        const a = start + k;
        const b = a + size / 2;
        const real = re[b] * cos - im[b] * sin;
        const imaginary = re[b] * sin + im[b] * cos;
        re[b] = re[a] - real;
        im[b] = im[a] - imaginary;
        re[a] += real;
        im[a] += imaginary;
      }
    }
  }
}

/**
 * The partials in a stretch of sound: the peaks of its spectrum (Hann window, four times
 * zero-padded, each peak placed by a parabola through its top) as { hz, amplitude }.
 */
function partialsIn(samples, from, length) {
  const size = length * 4;
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  let windowSum = 0;
  for (let i = 0; i < length; i++) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / length);
    re[i] = samples[at(from) + i] * window;
    windowSum += window;
  }
  fft(re, im);
  const level = (bin) => Math.log(Math.hypot(re[bin], im[bin]) + 1e-30);
  const found = [];
  for (let bin = 2; bin < size / 2 - 1; bin++) {
    const [left, top, right] = [level(bin - 1), level(bin), level(bin + 1)];
    if (top <= left || top < right) continue;
    const offset = (0.5 * (left - right)) / (left - 2 * top + right);
    found.push({ hz: ((bin + offset) * SAMPLE_RATE) / size, amplitude: (2 * Math.exp(top - 0.25 * (left - right) * offset)) / windowSum });
  }
  return found;
}
const strongest = (partials) => partials.reduce((a, b) => (b.amplitude > a.amplitude ? b : a));
/** The strongest partial within half a semitone of a frequency. */
const partialNear = (partials, frequency) => strongest(partials.filter((partial) => Math.abs(cents(partial.hz, frequency)) < 50));

const SPECTRUM_FROM = 0.1; // s: past the attack
const SPECTRUM_LENGTH = 65536; // samples: a second and a half, enough to place a bass partial within a fraction of a cent
async function partialsOfKey(midi, velocity = 0.8) {
  return partialsIn(await render(2, [['noteOn', midi, velocity, 0.05]]), SPECTRUM_FROM, SPECTRUM_LENGTH);
}
const KEYS = [21, 27, 33, 45, 60, 69, 77, 89, 101, 108]; // from the lowest key of a piano to the highest

// ------------------------------------------------------------- pitch and tone

test('the strongest partial of a note is one of its two lowest, in tune, and its fundamental is in tune and strong', async () => {
  for (const midi of KEYS) {
    const partials = await partialsOfKey(midi);
    const loudest = strongest(partials);
    const number = Math.round(loudest.hz / hz(midi));
    assert.ok(number === 1 || number === 2, `the strongest partial of key ${midi} is at ${loudest.hz} Hz, its fundamental at ${hz(midi)}`);
    if (midi >= 45) assert.equal(number, 1, `from the tenor up the fundamental is the strongest: key ${midi}`);
    const off = cents(loudest.hz, number * hz(midi));
    assert.ok(Math.abs(off) < 2, `strongest partial of key ${midi}: ${off} cents off`);
    const fundamental = partialNear(partials, hz(midi));
    assert.ok(Math.abs(cents(fundamental.hz, hz(midi))) < 1, `fundamental of key ${midi}: ${cents(fundamental.hz, hz(midi))} cents off`);
    const below = db(fundamental.amplitude / loudest.amplitude);
    assert.ok(below > -6, `fundamental of key ${midi}: ${below} dB against the strongest partial`);
  }
});

test('the upper partials are there, and a little sharp: more so towards the top, as stiffer strings are', async () => {
  for (const midi of KEYS) {
    const partials = await partialsOfKey(midi);
    const fundamental = partialNear(partials, hz(midi));
    const against = (partial) => db(partial.amplitude / fundamental.amplitude);
    const second = partialNear(partials, 2 * hz(midi));
    const sharp = cents(second.hz, 2 * hz(midi));
    // in the top two octaves the strings are stiffer still, and the overtones fainter and sooner gone
    const top = midi >= 90;
    assert.ok(sharp > 0.1 && sharp < (top ? 40 : 10), `second partial of key ${midi}: ${sharp} cents sharp`);
    assert.ok(against(second) > (top ? -45 : -30), `second partial of key ${midi}: ${against(second)} dB against the fundamental`);
    if (midi > 60) continue;
    const seventh = partialNear(partials, 7 * hz(midi));
    const sharper = cents(seventh.hz, 7 * hz(midi));
    assert.ok(sharper > sharp && sharper < 25, `seventh partial of key ${midi}: ${sharper} cents sharp`);
    assert.ok(against(seventh) > -55, `seventh partial of key ${midi}: ${against(seventh)} dB against the fundamental`);
  }
});

test('notes are about equally loud across the keyboard', async () => {
  const levels = [];
  for (const midi of KEYS) levels.push(db(rms(await render(0.5, [['noteOn', midi, 0.8, 0.05]]), 0.05, 0.35)));
  assert.ok(Math.max(...levels) - Math.min(...levels) < 6, `levels in dB, bass to treble: ${levels.map((level) => level.toFixed(1))}`);
  assert.ok(Math.min(...levels) > -45, 'and none is faint');
});

test('a harder strike is louder and brighter', async () => {
  const soft = await render(2, [['noteOn', 48, 0.3, 0.05]]);
  const hard = await render(2, [['noteOn', 48, 1, 0.05]]);
  const louder = db(rms(hard, 0.05, 0.35) / rms(soft, 0.05, 0.35));
  assert.ok(louder > 10 && louder < 22, `full velocity is ${louder} dB above velocity 0.3`);
  // how far a partial of the note stands above its fundamental, in dB
  const overtones = (samples) => {
    const partials = partialsIn(samples, SPECTRUM_FROM, SPECTRUM_LENGTH);
    const fundamental = partialNear(partials, hz(48));
    return (number) => db(partialNear(partials, number * hz(48)).amplitude / fundamental.amplitude);
  };
  const [ofSoft, ofHard] = [overtones(soft), overtones(hard)];
  for (const [number, gained] of [[2, 2], [7, 6]]) {
    const [whenSoft, whenHard] = [ofSoft(number), ofHard(number)];
    const measured = `partial ${number} against the fundamental: ${whenHard} dB struck hard, ${whenSoft} dB struck softly`;
    assert.ok(whenHard > whenSoft + gained, measured);
  }
});

test('a note falls quickly at first and slowly after, and the bass rings for longer than the treble', async () => {
  const fall = (samples, from, to) => db(peak(samples, from, from + 0.03) / peak(samples, to, to + 0.03));
  const middle = await render(2, [['noteOn', 60, 0.8, 0.05]]);
  const early = fall(middle, 0.06, 0.26);
  const late = fall(middle, 1.2, 1.4);
  assert.ok(late > 0.5 && early > 2 * late, `middle C falls ${early} dB in its first fifth of a second and ${late} dB in a later one`);
  const bass = fall(await render(2, [['noteOn', 36, 0.8, 0.05]]), 0.1, 1.5);
  const treble = fall(await render(2, [['noteOn', 84, 0.8, 0.05]]), 0.1, 1.5);
  assert.ok(bass > 3 && bass < 18, `the bass note falls ${bass} dB in 1.4 s`);
  assert.ok(treble > 25, `the treble note falls ${treble} dB in 1.4 s`);
});

test('a note that is never let go dies away to nothing and ends without a click', async () => {
  const samples = await render(2.8, [['noteOn', 96, 1, 0.05]]);
  const loudest = peak(samples);
  assert.equal(peak(samples, 2.4, 2.8), 0, 'it is over, and its oscillators have stopped');
  assert.ok(peak(samples, 1.9, 2) > 0, 'two seconds on it was still running');
  assert.ok(db(peak(samples, 1.9, 2) / loudest) < -55, `by then it had fallen to ${db(peak(samples, 1.9, 2) / loudest)} dB`);
  assert.ok(bend(samples, 0.2, 2.8) < bend(samples, 0.05, 0.2), 'and nowhere on the way does the waveform turn as sharply as at the start');
});

// ------------------------------------------------------------- level

test('a six-note chord at full velocity and full volume is finite and well below full scale', async () => {
  const chords = [
    [36, 48, 55, 60, 64, 72],
    [21, 22, 23, 24, 25, 26],
    [27, 34, 39, 43, 46, 51],
    [24, 36, 48, 60, 72, 84],
    [60, 64, 67, 72, 76, 79],
    [77, 80, 84, 86, 89, 91],
  ];
  for (const chord of chords) {
    const samples = await render(1.5, chord.map((midi) => ['noteOn', midi, 1, 0.05]));
    assert.ok(samples.every(Number.isFinite), `chord ${chord} has samples that are not numbers`);
    const highest = peak(samples);
    assert.ok(highest < 1, `chord ${chord} peaks at ${highest}`);
    assert.ok(highest < 0.8, `chord ${chord} peaks at ${highest}: it should not even reach the limiter`);
    assert.ok(highest > 0.2, `chord ${chord} peaks at ${highest}: it should be clearly heard`);
  }
});

test('what is far too loud is rounded off by the limiter instead of clipping', async () => {
  const pile = [
    ...Array.from({ length: 10 }, () => ['click', 0.1, true]),
    ...Array.from({ length: 30 }, (_, i) => ['noteOn', 30 + 2 * i, 1, 0.1]),
  ];
  const samples = await render(1, [['pedal', true, 0], ...pile]);
  assert.ok(samples.every(Number.isFinite));
  assert.ok(peak(samples) < 1, `ten clicks and thirty notes at once peak at ${peak(samples)}`);
  assert.ok(peak(samples) > 0.9, 'and they are as loud as can be');
});

// ------------------------------------------------------------- letting go and the pedal

test('a released note has fallen 50 dB within half a second', async () => {
  for (const midi of [27, 45, 60, 77, 89]) {
    const samples = await render(1.3, [['noteOn', midi, 0.8, 0.05], ['noteOff', midi, 0.55]]);
    const before = peak(samples, 0.45, 0.55);
    assert.ok(before > 0.005, `key ${midi} is sounding before its release: ${before}`);
    assert.ok(peak(samples, 0.55, 0.57) > before * 0.3, `key ${midi} is faded, not chopped`);
    const after = peak(samples, 1.05, 1.3);
    assert.ok(db(after / before) < -50, `key ${midi} is at ${db(after / before)} dB half a second after its release`);
  }
});

test('with the pedal down a released note rings on as if held, and stops when the pedal comes up', async () => {
  const pedalled = await render(3, [['pedal', true, 0.02], ['noteOn', 60, 0.8, 0.05], ['noteOff', 60, 0.3], ['pedal', false, 2]]);
  const held = await render(3, [['noteOn', 60, 0.8, 0.05]]);
  assert.ok(difference(pedalled, held, 0, 2) < 1e-6, `until the pedal comes up the two differ by ${difference(pedalled, held, 0, 2)}`);
  const before = peak(pedalled, 1.9, 2);
  assert.ok(before > 0.003, `it is still ringing 1.7 s after the key was let go: ${before}`);
  assert.ok(db(peak(pedalled, 2.5, 3) / before) < -50, `half a second after the pedal it is at ${db(peak(pedalled, 2.5, 3) / before)} dB`);

  const unpedalled = await render(3, [['noteOn', 60, 0.8, 0.05], ['noteOff', 60, 0.3]]);
  assert.ok(peak(unpedalled, 1.9, 2) < before / 1000, 'which the same note without the pedal is not');
});

// ------------------------------------------------------------- no clicks

test('a note starts without a click, on a sample or between two', async () => {
  for (const midi of [33, 60, 84]) {
    for (const start of [0.1, 0.1 + 0.37 / SAMPLE_RATE]) {
      const samples = await render(0.4, [['noteOn', midi, 1, start]]);
      assert.equal(peak(samples, 0, start), 0, 'silence until the note starts');
      // while the level rises the waveform turns no more sharply than just after, at full level
      const rising = bend(samples, start - 0.001, start + 0.004);
      const risen = bend(samples, start + 0.004, start + 0.02);
      assert.ok(rising < 1.5 * risen, `key ${midi} at ${start}: ${rising} while rising, ${risen} once risen`);
    }
  }
});

test('a note asked for while the sound is running starts 10 ms on, as cleanly', async () => {
  const samples = await render(0.6, [], [{ at: 0.3, calls: [['noteOn', 60, 1], ['noteOn', 33, 1, 0.1]] }]);
  let first = 0;
  while (samples[first] === 0) first++;
  const start = first / SAMPLE_RATE;
  assert.ok(start > 0.309 && start < 0.315, `the first sound comes at ${start} s`);
  assert.ok(bend(samples, start - 0.001, start + 0.004) < 1.5 * bend(samples, start + 0.004, start + 0.02));
});

test('letting go, striking again, giving up a voice and allOff do not click, when the fade begins or when it ends', async () => {
  // A fade may begin with a corner, where the level starts to fall: the quickest fade of the synth
  // (to a third in 5 ms) turns the waveform there by 1/220 of its height. A click is a step, and
  // turns it by the height of the step.
  const assertSmooth = (samples, time, what) => {
    const before = bend(samples, time - 0.06, time - 0.001);
    const after = bend(samples, time + 0.004, time + 0.03);
    const during = bend(samples, time - 0.001, time + 0.65);
    const allowed = 1.5 * Math.max(before, after) + peak(samples, time - 0.06, time) / 200;
    assert.ok(during < allowed, `${what}: the waveform turns by ${during}, against ${before} before and ${after} after`);
  };
  for (const midi of [33, 60, 84]) {
    assertSmooth(await render(1.2, [['noteOn', midi, 1, 0.1], ['noteOff', midi, 0.5]]), 0.5, `release of key ${midi}`);
    assertSmooth(await render(1.2, [['noteOn', midi, 1, 0.1], ['noteOn', midi, 1, 0.5]]), 0.5, `second strike of key ${midi}`);
  }
  const full = Array.from({ length: 32 }, (_, i) => ['noteOn', 30 + 2 * i, 0.8, 0.1]);
  assertSmooth(await render(1.2, [...full, ['noteOn', 100, 0.8, 0.5]]), 0.5, 'a 33rd note');

  const playing = [['noteOn', 33, 1, 0.1], ['noteOn', 57, 1, 0.1]];
  const stillToCome = [['noteOn', 72, 1, 0.515], ['click', 0.51], ['noteOn', 64, 1, 0.9], ['click', 1.2, true]];
  const allOff = [{ at: 0.5, calls: [['allOff']] }];
  const silenced = await render(1.5, [...playing, ...stillToCome], allOff);
  assertSmooth(silenced, 0.5, 'allOff');
  assert.ok(peak(silenced, 0.4, 0.5) > 0.05, 'there was something to silence');
  assert.equal(peak(silenced, 0.56, 1.5), 0, 'afterwards nothing sounds');
  const heard = difference(silenced, await render(1.5, playing, allOff));
  assert.ok(heard < 1e-6, `what was still to come, even a moment later, is not heard at all: ${heard}`);
});

test('a key struck again takes over from the note before: soon only the new one is left', async () => {
  for (const midi of [33, 60, 84]) {
    const both = await render(1, [['noteOn', midi, 1, 0.1], ['noteOn', midi, 0.6, 0.5]]);
    const second = await render(1, [['noteOn', midi, 0.6, 0.5]]);
    assert.ok(difference(both, second, 0.4, 0.5) > 0.005, `the first note of key ${midi} was still sounding`);
    const left = difference(both, second, 0.56, 1);
    assert.ok(left < 1e-6, `key ${midi}: 60 ms on, ${left} of the first note is left`);
  }
});

// ------------------------------------------------------------- order of calls

test('the audio engine gives the same sound whatever order the calls come in', async () => {
  // a pattern over three octaves, each note let go before its key comes round again, with pedal changes
  const notes = Array.from({ length: 48 }, (_, i) => {
    const on = 0.05 + i * 0.06;
    return { key: 40 + ((i * 7) % 36), on, off: on + 0.1 + (i % 5) * 0.2 };
  });
  const pedal = [[true, 0.4], [false, 1.1], [true, 1.2], [false, 2.3], [true, 2.35], [false, 3.2]];
  const strikes = notes.map((note) => ['noteOn', note.key, 0.5 + (note.key % 5) / 10, note.on]);
  const releases = notes.map((note) => ['noteOff', note.key, note.off]);
  const moves = pedal.map(([down, when]) => ['pedal', down, when]);
  const inOrder = [...strikes, ...releases, ...moves].sort((a, b) => a[a.length - 1] - b[b.length - 1]);
  const backwards = [...moves, ...strikes.slice().reverse(), ...releases.slice().reverse()];
  const noteByNote = [...notes.flatMap((_, i) => [strikes[(i * 11) % 48], releases[(i * 11) % 48]]), ...moves.slice().reverse()];

  const expected = await render(4, inOrder);
  assert.ok(peak(expected) > 0.1);
  for (const [name, calls] of [['backwards', backwards], ['note by note', noteByNote]]) {
    const apart = difference(await render(4, calls), expected);
    assert.ok(apart < 1e-5, `${name}: the sound differs by ${apart}`);
  }
  // and as a page would play it: every quarter of a second, what is due up to 0.35 s ahead
  const when = (call) => call[call.length - 1];
  const blocks = [];
  for (let from = 0.25; from < 4; from += 0.25) {
    blocks.push({ at: from, calls: inOrder.filter((call) => when(call) >= from + 0.1 && when(call) < from + 0.35) });
  }
  const apart = difference(await render(4, inOrder.filter((call) => when(call) < 0.35), blocks), expected);
  assert.ok(apart < 1e-5, `played a little ahead: the sound differs by ${apart}`);
});

// ------------------------------------------------------------- the click

test('the count-in click is a short knock, higher and louder when accented', async () => {
  const samples = await render(1, [['click', 0.1, false], ['click', 0.5, true]]);
  const pitch = (start) => strongest(partialsIn(samples, start + 0.012, 2048)).hz;
  for (const [start, expected] of [[0.1, 1100], [0.5, 1650]]) {
    assert.equal(peak(samples, start - 0.05, start), 0);
    assert.ok(peak(samples, start, start + 0.005) > 0.1, 'it is there at once');
    assert.ok(Math.abs(pitch(start) / expected - 1) < 0.1, `the click at ${start} sounds at ${pitch(start)} Hz`);
    const tail = db(peak(samples, start + 0.1, start + 0.14) / peak(samples, start, start + 0.1));
    assert.ok(tail < -50, `and is gone a tenth of a second later: ${tail} dB`);
    assert.equal(peak(samples, start + 0.14, start + 0.4), 0);
  }
  assert.ok(peak(samples, 0.5, 0.6) > 1.2 * peak(samples, 0.1, 0.2), 'the accent is louder');
  assert.ok(peak(samples, 0.5, 0.6) < 0.5, 'and far from clipping');
});

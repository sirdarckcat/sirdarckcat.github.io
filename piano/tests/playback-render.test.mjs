// Plays The Entertainer through the synth in a real browser (Chromium's OfflineAudioContext, through
// Playwright) and examines the samples. playback.test.mjs checks the events as data; this checks
// that a page which does with them what playback.js says gets the song out of the synth: sound
// at the right moments and of the right keys, the pedal working, each release finding its strike.
// Run with: node --test piano/tests/playback-render.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { buildChart } from '../chart.js';
import { createPlayback } from '../playback.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const SAMPLE_RATE = 44100;
const LEAD = 0.1; // s on the audio clock before the stretch of song begins
const WAKE = 0.25; // s: how often the stand-in for the page wakes up
const AHEAD = 0.5; // s: how far ahead of the clock it hands events to the synth
const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let server;
let browser;
let page;

before(async () => {
  server = await startServer(pianoDir);
  browser = await chromium.launch();
  page = await browser.newPage();
  // The modules have to be imported by a page of the same origin. An empty page will do.
  await page.route('**/empty-page', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>playback</title>' }));
  await page.goto(`${server.url}/empty-page`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) await server.close();
});

// ------------------------------------------------------------- the song, here and in the browser

// The song charted and laid out in Node, to know what the browser should have played.
let known = null;
function committed() {
  if (!known) {
    const song = songFrom(readFileSync(SONG_FILE));
    const chart = buildChart(song);
    known = { song, chart, playback: createPlayback(chart), notes: chart.steps.flatMap((step) => step.notes) };
  }
  return known;
}

/**
 * Plays a stretch of the song in the browser. The page loads the song, charts it for both hands
 * and lays it out with playback.js, hands the events of the stretch to the real synth the way
 * playback.js says to, and renders the sound offline.
 *
 * @param {object} how
 * @param {number} [how.from=0]  where the stretch begins, in seconds of the song; that moment is
 *   at LEAD on the audio clock
 * @param {number} how.seconds  how long the stretch is
 * @param {'ahead' | 'strikes first'} [how.order]  'ahead' (the default) is what a page does:
 *   every quarter of a second it asks `between` for what is due up to half a second ahead of
 *   the clock and hands that on in order. 'strikes first' hands over everything before the
 *   sound starts: all the strikes, then all the releases, then the pedal's moves.
 * @param {boolean} [how.pedal=true]  false leaves the pedal's events out
 * @returns {Promise<{ samples: Float32Array, sent: object[] }>} the sound, and the events in the
 *   order the synth was given them
 */
async function play({ from = 0, seconds, order = 'ahead', pedal = true }) {
  const result = await page.evaluate(
    async (how) => {
      const [{ createSynth }, { buildChart }, { createPlayback }, { SONG_FILE, songFrom }] = await Promise.all(
        ['/synth.js', '/chart.js', '/playback.js', '/tests/fixtures/song.js'].map((module) => import(module)),
      );
      const playback = createPlayback(buildChart(songFrom(await (await fetch(SONG_FILE)).arrayBuffer())));
      const ctx = new OfflineAudioContext(1, Math.round((how.lead + how.seconds) * how.sampleRate), how.sampleRate);
      const synth = createSynth(ctx);
      const sent = [];
      // What playback.js tells a page to do with an event.
      const send = (event) => {
        const when = how.lead + event.time - how.from;
        if (event.type === 'on') synth.noteOn(event.midi, event.velocity, when);
        else if (event.type === 'off') synth.noteOff(event.midi, when);
        else if (how.pedal) synth.pedal(event.down, when);
        else return;
        sent.push(event);
      };
      const end = how.from + how.seconds;
      if (how.order === 'ahead') {
        let upTo = how.from; // the events before this moment of the song have been handed over
        const sendUpTo = (songTime) => {
          const to = Math.min(songTime, end);
          if (!(to > upTo)) return;
          for (const event of playback.between(upTo, to)) send(event);
          upTo = to;
        };
        // the song is at `from - lead + clock` when the clock is at `clock`
        sendUpTo(how.from - how.lead + how.ahead);
        for (let clock = how.wake; clock < how.lead + how.seconds - 0.01; clock += how.wake) {
          ctx.suspend(clock).then(() => {
            sendUpTo(how.from - how.lead + clock + how.ahead);
            ctx.resume();
          });
        }
      } else {
        const events = playback.between(how.from, end);
        for (const type of ['on', 'off', 'pedal']) {
          for (const event of events) if (event.type === type) send(event);
        }
      }
      const rendered = await ctx.startRendering();
      const bytes = new Uint8Array(rendered.getChannelData(0).buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { base64: btoa(binary), sent };
    },
    { from, seconds, order, pedal, lead: LEAD, wake: WAKE, ahead: AHEAD, sampleRate: SAMPLE_RATE },
  );
  const bytes = Buffer.from(result.base64, 'base64');
  return { samples: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4), sent: result.sent };
}

// The first 20 seconds, rendered once for the tests that listen to them.
const OPENING = 20; // s
let opening = null;
const playOpening = () => (opening ??= play({ seconds: OPENING }));

// Two lists of events that must be the same. When they are not, the message says where: a
// stretch of the song is not printed.
function sameEvents(actual, expected, what) {
  const length = Math.max(actual.length, expected.length);
  let differs = -1;
  for (let i = 0; i < length && differs < 0; i++) if (!isDeepStrictEqual(actual[i], expected[i])) differs = i;
  assert.ok(differs < 0, `${what}: ${actual.length} events, ${expected.length} expected; they differ at event ${differs}`);
}

// ------------------------------------------------------------- measuring

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
const cents = (frequency, reference) => 1200 * Math.log2(frequency / reference);
const at = (seconds) => Math.round(seconds * SAMPLE_RATE);
// Where a moment of the song is on the audio clock, for a stretch that begins at `from`.
const clock = (songTime, from = 0) => LEAD + songTime - from;

/** The largest sample, in size, between two times. */
function peak(samples, from = 0, to = Infinity) {
  let highest = 0;
  for (let i = Math.max(0, at(from)); i < Math.min(samples.length, at(to)); i++) highest = Math.max(highest, Math.abs(samples[i]));
  return highest;
}

/** The root mean square of the samples between two times; with `other`, of their difference from it. */
function rms(samples, from, to, other = null) {
  let sum = 0;
  for (let i = at(from); i < at(to); i++) sum += (samples[i] - (other ? other[i] : 0)) ** 2;
  return Math.sqrt(sum / (at(to) - at(from)));
}

/** The largest difference between two renderings, sample by sample, between two times. */
function difference(a, b, from = 0, to = Infinity) {
  let largest = 0;
  for (let i = Math.max(0, at(from)); i < Math.min(a.length, b.length, at(to)); i++) largest = Math.max(largest, Math.abs(a[i] - b[i]));
  return largest;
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
 * The partials in a stretch of sound: the peaks of its spectrum (Hann window, zero-padded to
 * `size`, a power of two; each peak placed by a parabola through its top) as { hz, amplitude }.
 */
function partialsIn(samples, from, length, size) {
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

// ------------------------------------------------------------- the first 20 seconds

test('the first 20 seconds, handed to the synth a little ahead of the clock as a page does, are sound and not silence', async () => {
  const { playback } = committed();
  const { samples, sent } = await playOpening();
  // the windows of the page, each starting where the one before ended, gave the browser's synth every event once
  const due = playback.between(0, OPENING);
  assert.ok(due.length > 200, `the opening has ${due.length} events`);
  sameEvents(sent, due, 'what the synth was given, against the events of those 20 seconds as Node lays them out');

  assert.equal(samples.length, at(LEAD + OPENING));
  assert.ok(samples.every(Number.isFinite), 'a sample is NaN or infinite');
  const loudest = peak(samples);
  // measured: 0.28
  assert.ok(loudest > 0.02 && loudest < 1, `the loudest sample is ${loudest}: between 0.02 (it can be heard) and 1 (it does not clip)`);

  // the song begins at 0 with its pickup chord: nothing before it, and the chord right there
  assert.equal(peak(samples, 0, LEAD), 0, 'something sounds before the song begins');
  const first = samples.findIndex((sample) => sample !== 0) / SAMPLE_RATE;
  assert.ok(first >= LEAD && first < LEAD + 0.001, `the first sound comes ${first - LEAD} s into the song`);
});

test('there is sound in every one of those 20 seconds in which notes play', async () => {
  const { notes } = committed();
  const { samples } = await playOpening();
  // how long the chart has a key down within a stretch: the longest any one note is held in it
  const heldWithin = (from, to) => Math.max(0, ...notes.map((note) => Math.min(to, note.time + note.seconds) - Math.max(from, note.time)));
  const levels = [];
  let playing = 0;
  for (let second = 0; second < OPENING; second++) {
    const level = rms(samples, clock(second), clock(second + 1));
    levels.push(level.toFixed(4));
    if (heldWithin(second, second + 1) < 0.1) continue; // no note to speak of
    playing++;
    // measured: 0.043 in the quietest second, 0.057 in the loudest; a release that rings out is under 0.001
    assert.ok(level > 0.003, `second ${second} of the song has notes in it and a level of ${level}`);
  }
  assert.equal(playing, OPENING, `the song has notes in each of its first ${OPENING} seconds (levels: ${levels.join(' ')})`);
});

test('the strongest partial in the first second of bar 1 belongs to a key the chart has sounding then', async () => {
  const { chart } = committed();
  const { samples } = await playOpening();
  const from = chart.bars.find((bar) => bar.number === 1).time;
  const to = from + 1;
  // by the chart: keys struck in that second or still down in it, and keys the steps in it count as held
  const sounding = new Set();
  for (const step of chart.steps) {
    for (const note of step.notes) if (note.time < to && note.time + note.seconds > from) sounding.add(note.midi);
    if (step.time >= from && step.time < to) for (const midi of step.held) sounding.add(midi);
  }
  assert.ok(sounding.size >= 3 && sounding.size <= 10, `the chart has ${sounding.size} keys sounding in that second`);

  const partials = partialsIn(samples, clock(from), SAMPLE_RATE, 131072);
  const strongest = partials.reduce((a, b) => (b.amplitude > a.amplitude ? b : a));
  // A partial belongs to a key as its fundamental or as its octave, which the synth tunes a
  // little sharp: those are the two that can be a note's strongest (see synth-render.test.mjs).
  const owner = [1, 2]
    .map((number) => ({ number, midi: Math.round(69 + 12 * Math.log2(strongest.hz / number / 440)) }))
    .find(({ number, midi }) => sounding.has(midi) && Math.abs(cents(strongest.hz, number * hz(midi))) < 25);
  // measured: 208.7 Hz, the fundamental of key 56 (A flat 3, 207.65 Hz), which the left hand strikes three times in that second
  assert.ok(
    owner,
    `the strongest partial is at ${strongest.hz} Hz (key ${69 + 12 * Math.log2(strongest.hz / 440)}); `
      + `the chart has keys ${[...sounding].sort((a, b) => a - b)} sounding`,
  );
});

// ------------------------------------------------------------- the pedal, from the middle of the song

test('the pedal\'s events work the synth\'s pedal: notes let go under it ring on until it comes up', async () => {
  const { song, chart, playback, notes } = committed();
  // The first time the pedal goes down is past the opening: start in the bar before it. It comes up for 65 ms and goes down
  // again three times, and after the fourth it stays up for four bars.
  const spans = song.pedal.slice(0, 4).map((span) => [chart.tickToTime(span.down), chart.tickToTime(span.up)]);
  const [down, up] = [spans[0][0], spans[3][1]];
  const from = Math.floor(down);
  const seconds = 11;
  assert.ok(down > OPENING && up + 1.5 < from + seconds, `the pedal goes down at ${down} s and comes up for good at ${up} s`);
  assert.ok(!playback.between(-Infinity, from).some((event) => event.type === 'pedal'), 'the pedal is up where the stretch begins');

  const pedalled = await play({ from, seconds });
  const unpedalled = await play({ from, seconds, pedal: false });
  const due = playback.between(from, from + seconds);
  sameEvents(pedalled.sent, due, 'what the synth was given');
  sameEvents(unpedalled.sent, due.filter((event) => event.type !== 'pedal'), 'what the synth was given without the pedal');
  assert.deepEqual(
    pedalled.sent.filter((event) => event.type === 'pedal').map((event) => [event.time, event.down]),
    spans.flatMap((span) => [[span[0], true], [span[1], false]]),
  );

  const [a, b] = [pedalled.samples, unpedalled.samples];
  const before = difference(a, b, 0, clock(down, from));
  assert.ok(before < 1e-5, `until the pedal goes down the two differ by ${before}`);

  // keys that come up while the pedal is down (in the MIDI file: 125 of them, the first at 91.55 s)
  const releases = notes.map((note) => note.time + note.seconds).filter((release) => release >= down && release < up);
  assert.equal(releases.length, 125, 'keys that come up under the pedal');
  const [start, end] = [clock(Math.min(...releases) + 0.1, from), clock(up, from)];
  const [withPedal, without, apart] = [rms(a, start, end), rms(b, start, end), rms(a, start, end, b)];
  // measured: levels of 0.060 with the pedal and 0.048 without, the difference between the two sounds 0.034
  assert.ok(apart > 0.005, `from the first such release to the pedal coming up the two sounds differ by ${apart} (rms)`);
  assert.ok(withPedal > 1.1 * without, `and with the pedal more is ringing: a level of ${withPedal} against ${without}`);

  // measured: the same to 5e-7 from 0.6 s after the pedal has come up
  const after = difference(a, b, clock(up + 1, from));
  assert.ok(after < 1e-4, `a second after the pedal has come up the two differ by ${after}`);
  assert.ok(peak(a, clock(up + 1, from)) > 0.02, 'and the song goes on');
});

// ------------------------------------------------------------- a key struck again

test('each release finds its own strike even when the synth knows of the next one already: keys struck again sound in full', async () => {
  const { playback } = committed();
  // From 20 s to 24.5 s eleven notes last in the file until the very moment their key is struck again. playback.js lets go of
  // each a millisecond before that.
  const [from, seconds] = [20, 4.5];
  const due = playback.between(from, from + seconds);
  let again = 0; // strikes of a key about a millisecond after its release
  const released = new Map();
  for (const event of due) {
    if (event.type === 'off') released.set(event.midi, event.time);
    else if (event.type === 'on' && event.time - released.get(event.midi) < 0.00105) again++;
  }
  assert.equal(again, 11, 'keys that are struck a millisecond after their release');

  const inOrder = await play({ from, seconds });
  const strikesFirst = await play({ from, seconds, order: 'strikes first' });
  sameEvents(inOrder.sent, due, 'what the synth was given');
  assert.equal(strikesFirst.sent.length, due.length);
  assert.ok(strikesFirst.sent.findLastIndex((event) => event.type === 'on') < strikesFirst.sent.findIndex((event) => event.type === 'off'));
  // Measured: 5e-7. With the releases left where the file has them, on the strikes that follow
  // them, the synth lets go of the new note instead of the old one: the sounds differ by 0.085.
  const apart = difference(inOrder.samples, strikesFirst.samples);
  assert.ok(apart < 1e-5, `told of all the strikes first, the synth plays something else: the sounds differ by ${apart}`);
  assert.ok(peak(inOrder.samples) > 0.05, 'and there is something to hear');
});

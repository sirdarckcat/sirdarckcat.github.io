// Unit tests for synth.js on a stand-in AudioContext: what is built and scheduled, when, and
// along which curves. How the result sounds in a real browser is tested in synth-render.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSynth } from '../synth.js';
import { FakeAudioContext, shape } from './fake-audio.mjs';

const MOMENT = 1e-7; // s: just before or just after a point in time
const SILENT = 1e-3; // a level 60 dB below the loudest note: nothing to hear
const MINUS_50_DB = 10 ** (-50 / 20);

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
const cents = (frequency, reference) => 1200 * Math.log2(frequency / reference);
const db = (ratio) => 20 * Math.log10(ratio);

function near(actual, expected, tolerance, message) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: got ${actual}, expected ${expected} (within ${tolerance})`);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(list, random) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function setup(options) {
  const ctx = new FakeAudioContext(options);
  const synth = createSynth(ctx);
  const limiter = ctx.nodes.find((node) => node.kind === 'shaper');
  const master = ctx.nodes.find((node) => node.outputs.includes(limiter));
  return { ctx, synth, master, limiter };
}

const partials = (wave) => Array.from(wave.real.keys()).filter((k) => wave.real[k] !== 0 || wave.imag[k] !== 0);

// One note as the synth built it: the gain all of it passes through, where the damper acts, and
// its bands, each an oscillator and the gain that shapes its level.
class Note {
  constructor(out, bands) {
    this.out = out;
    this.bands = bands;
  }
  get start() {
    return this.bands[0].oscillator.startTime;
  }
  get stop() {
    return this.bands[0].oscillator.stopTime;
  }
  get sounds() {
    return this.bands[0].oscillator.sounds;
  }
  get fundamental() {
    return this.bands.find((band) => band.lowest === 1);
  }
  get key() {
    return Math.round(69 + 12 * Math.log2(this.fundamental.oscillator.frequency.value / 440));
  }
  /** Its level at a time: 1 is the loudest a note gets. No wave is higher than 1, so the sound is never above this. */
  levelAt(time) {
    if (!this.sounds || time < this.start || time >= this.stop) return 0;
    return this.out.gain.valueAt(time) * this.bands.reduce((sum, band) => sum + band.envelope.gain.valueAt(time), 0);
  }
  /** Its loudest level, and when it is reached. */
  peak() {
    let best = { level: 0, time: this.start };
    for (let i = 0; i <= 500; i++) {
      const time = this.start + i * 1e-4;
      const level = this.levelAt(time);
      if (level > best.level) best = { level, time };
    }
    return best;
  }
  /** Every time at which one of its curves can turn or break. */
  get turns() {
    const params = [this.out.gain, ...this.bands.map((band) => band.envelope.gain)];
    return [this.start, this.stop, ...params.flatMap((param) => param.events.map((event) => event.time))];
  }
}

// A count-in click as the synth built it.
class Knock {
  constructor(oscillator) {
    this.oscillator = oscillator;
    this.envelope = oscillator.wired[0];
  }
  get start() {
    return this.oscillator.startTime;
  }
  get stop() {
    return this.oscillator.stopTime;
  }
  get sounds() {
    return this.oscillator.sounds;
  }
  levelAt(time) {
    if (!this.sounds || time < this.start || time >= this.stop) return 0;
    return this.envelope.gain.valueAt(time);
  }
  get turns() {
    return [this.start, this.stop, ...this.envelope.gain.events.map((event) => event.time)];
  }
}

// Every note built on a context so far, oldest first. Clicks are told apart by their plain triangle wave.
function notesOf(ctx) {
  const byOut = new Map();
  for (const oscillator of ctx.oscillators) {
    if (!oscillator.wave) continue;
    const envelope = oscillator.wired[0];
    const out = envelope.wired[0];
    if (!byOut.has(out)) byOut.set(out, []);
    byOut.get(out).push({ oscillator, envelope, lowest: partials(oscillator.wave)[0] });
  }
  return [...byOut].map(([out, bands]) => new Note(out, bands));
}
const knocksOf = (ctx) => ctx.oscillators.filter((oscillator) => !oscillator.wave).map((oscillator) => new Knock(oscillator));
const soundingNotes = (ctx) => notesOf(ctx).filter((note) => note.sounds);

// What must hold for every note and click whatever was asked of the synth: its level stays
// within bounds, never jumps, and has faded to nothing by the time its oscillators stop.
function assertClean(sound, label, ceiling = 1) {
  if (!sound.sounds) return;
  assert.ok(sound.stop > sound.start, `${label} stops after it starts`);
  for (const time of sound.turns) {
    const before = sound.levelAt(time - MOMENT);
    const after = sound.levelAt(time + MOMENT);
    assert.ok(Math.abs(after - before) < SILENT, `${label} jumps from ${before} to ${after} at ${time}`);
    assert.ok(before <= ceiling + 1e-9 && after <= ceiling + 1e-9, `${label} is louder than ${ceiling} at ${time}`);
    assert.ok(before >= 0 && after >= 0, `${label} has a negative level at ${time}`);
  }
}
function assertAllClean(ctx) {
  for (const note of notesOf(ctx)) {
    for (const { oscillator } of note.bands) {
      assert.equal(oscillator.startTime, note.start, 'the bands of a note start together');
      assert.equal(oscillator.stopTime, note.stop, 'the bands of a note stop together');
    }
    assertClean(note, `note ${note.key} at ${note.start}`);
  }
  for (const knock of knocksOf(ctx)) assertClean(knock, `click at ${knock.start}`, 2);
}

// What a note comes to, whatever calls made it so: its key, when its oscillators run and how its level is drawn.
const outline = (note) =>
  JSON.stringify([note.key, note.start, note.stop, note.out.gain.events, note.bands.map((band) => band.envelope.gain.events)]);
const outlines = (ctx) => soundingNotes(ctx).map(outline).sort();

// One note alone on a new context, struck at `start`, and whatever else `then` asks for.
function single(midi, { velocity = 0.8, start = 1, then } = {}) {
  const made = setup();
  made.synth.noteOn(midi, velocity, start);
  if (then) then(made.synth, made.ctx);
  assertAllClean(made.ctx);
  return { ...made, note: notesOf(made.ctx)[0] };
}

// ------------------------------------------------------------- what is built

test('the synth is a master gain and a limiter in front of the destination, and builds nothing more until a note is asked for', () => {
  const { ctx, master, limiter } = setup();
  assert.deepEqual(ctx.nodes.map((node) => node.kind), ['destination', 'gain', 'shaper']);
  assert.equal(master.outputs.length, 1);
  assert.equal(master.outputs[0], limiter);
  assert.equal(limiter.outputs.length, 1);
  assert.equal(limiter.outputs[0], ctx.destination);
  assert.ok(limiter.curve instanceof Float32Array);
});

test('the sound goes to another destination when one is given', () => {
  const ctx = new FakeAudioContext();
  const bus = ctx.createGain();
  const synth = createSynth(ctx, { destination: bus });
  synth.noteOn(60, 0.8, 1);
  const limiter = ctx.nodes.find((node) => node.kind === 'shaper');
  assert.equal(limiter.outputs.length, 1);
  assert.equal(limiter.outputs[0], bus);
  assert.ok(ctx.nodes.every((node) => !node.outputs.includes(ctx.destination)), 'nothing goes to the context destination');
});

test('a note is three oscillators, a level for each, and one gain for the whole note', () => {
  const { ctx, synth, master } = setup();
  synth.noteOn(60, 0.8, 1);
  const built = ctx.nodes.slice(3);
  assert.equal(built.filter((node) => node.kind === 'oscillator').length, 3);
  assert.equal(built.filter((node) => node.kind === 'gain').length, 4);
  assert.equal(built.length, 7);
  const [note] = notesOf(ctx);
  assert.equal(note.out.outputs.length, 1);
  assert.equal(note.out.outputs[0], master, 'the note goes through the master gain');
  for (const { oscillator, envelope } of note.bands) {
    assert.equal(oscillator.outputs.length, 1);
    assert.equal(oscillator.outputs[0], envelope);
    assert.equal(envelope.outputs.length, 1);
    assert.equal(envelope.outputs[0], note.out);
  }
  assert.deepEqual(note.bands.map((band) => partials(band.oscillator.wave)), [
    [1],
    [2, 3, 4, 5],
    [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
  ]);
});

test('up in the treble, where the top partials would be too high to matter, a note is five nodes', () => {
  for (const [midi, nodes, partialCount] of [[21, 7, 16], [48, 7, 16], [72, 7, 16], [84, 5, 5], [96, 5, 5], [108, 5, 5]]) {
    const { ctx, note } = single(midi);
    assert.equal(ctx.nodes.length - 3, nodes, `nodes for key ${midi}`);
    assert.equal(note.bands.flatMap((band) => partials(band.oscillator.wave)).length, partialCount, `partials of key ${midi}`);
  }
});

test('the fundamental is the pitch of the key, and the upper partials are a little sharp, more so up the treble', () => {
  const sharpness = new Map();
  for (let midi = 21; midi <= 108; midi++) {
    const { note } = single(midi);
    const [fundamental, middle, top] = note.bands;
    near(fundamental.oscillator.frequency.value, hz(midi), hz(midi) * 1e-12, `fundamental of key ${midi}`);
    const middleSharp = cents(middle.oscillator.frequency.value, hz(midi));
    assert.ok(middleSharp > 0 && middleSharp < 40, `partials 2 to 5 of key ${midi} are ${middleSharp} cents sharp`);
    if (top) {
      const topSharp = cents(top.oscillator.frequency.value, hz(midi));
      assert.ok(topSharp > middleSharp && topSharp < 60, `the top partials of key ${midi} are ${topSharp} cents sharp`);
    }
    sharpness.set(midi, middleSharp);
    for (const { oscillator } of note.bands) {
      assert.equal(oscillator.frequency.events.length, 0, 'the pitch does not move');
      assert.equal(oscillator.detune.calls.length, 0);
    }
  }
  assert.ok(sharpness.get(60) < 2, 'middle C is all but harmonic');
  assert.ok(sharpness.get(84) > sharpness.get(60) && sharpness.get(108) > sharpness.get(84));
  assert.ok(sharpness.get(21) > sharpness.get(45), 'the wound strings at the bottom are stiffer again');
});

test('each wave is taken as written, reaches 1 and no more, and starts from nothing on its way up', () => {
  const { note } = single(40);
  assert.equal(note.bands.length, 3);
  for (const { oscillator, lowest } of note.bands) {
    const wave = oscillator.wave;
    assert.equal(wave.disableNormalization, true, 'the browser must not rescale it');
    let highest = 0;
    for (let i = 0; i < 20000; i++) highest = Math.max(highest, Math.abs(wave.at(i / 20000)));
    near(highest, 1, 2e-3, `peak of the wave from partial ${lowest}`);
    // An oscillator starts at the beginning of its wave: a note that starts late, at full level, must not start on a step.
    near(wave.at(0), 0, 1e-6, `start of the wave from partial ${lowest}`);
    assert.ok(wave.at(1e-5) > 0);
  }
});

// ------------------------------------------------------------- when a note starts

test('a note sounds exactly when it is asked for', () => {
  const { ctx, synth } = setup();
  ctx.advance(1);
  synth.noteOn(60, 0.8, 2.5);
  const [note] = notesOf(ctx);
  for (const { oscillator, envelope } of note.bands) {
    assert.equal(oscillator.startTime, 2.5);
    assert.equal(envelope.gain.valueAt(2.4), 0, 'each band is shut until then, should a browser set its oscillator going a sample early');
  }
  assert.equal(note.levelAt(2.5), 0, 'it starts from silence');
  assert.ok(note.levelAt(2.5005) > 0, 'and is on its way at once');
  assertAllClean(ctx);
});

test('a note asked for now, for the past or for no time at all starts 10 ms from now', () => {
  const { ctx, synth } = setup();
  ctx.advance(3);
  synth.noteOn(60, 0.8);
  synth.noteOn(62, 0.8, 1);
  synth.noteOn(64, 0.8, NaN);
  synth.noteOn(65, 0.8, 3);
  synth.noteOn(67, 0.8, 3.004);
  synth.noteOn(69, 0.8, 3.02);
  synth.noteOn(71, 0.8, null);
  const starts = notesOf(ctx).map((note) => note.start);
  for (const start of [starts[0], starts[1], starts[2], starts[3], starts[4], starts[6]]) near(start, 3.01, 1e-12, 'start');
  assert.equal(starts[5], 3.02, 'a note far enough ahead is on time');
  assertAllClean(ctx);
});

test('the attack is quick, and a rise rather than a step', () => {
  for (const midi of [24, 48, 72, 96]) {
    const { note } = single(midi, { velocity: 1 });
    const { level, time } = note.peak();
    const rise = time - note.start;
    assert.ok(rise >= 0.001 && rise <= 0.01, `key ${midi} takes ${rise} s to reach its peak`);
    let steepest = 0;
    for (let t = note.start - 0.001; t < time; t += 1e-4) steepest = Math.max(steepest, note.levelAt(t + 1e-4) - note.levelAt(t));
    assert.ok(steepest < level / 10, `key ${midi} rises by ${steepest} of ${level} within 0.1 ms`);
  }
});

test('no note is louder than 1, the level the headroom is measured against; the bass reaches it, the treble is turned down', () => {
  const levels = [];
  for (let midi = 0; midi <= 127; midi++) {
    const { level } = single(midi, { velocity: 1 }).note.peak();
    assert.ok(level <= 1 + 1e-9, `key ${midi} peaks at ${level}`);
    assert.ok(level >= 0.4, `key ${midi} is far too quiet: ${level}`);
    if (midi > 0) assert.ok(level <= levels[midi - 1] + 1e-9, `key ${midi} is louder than the key below`);
    levels.push(level);
  }
  assert.ok(levels[21] > 0.99, `the bottom of the piano peaks at ${levels[21]}`);
  // a pure high note sounds louder than a low one of the same height
  const tilt = db(levels[108] / levels[21]);
  assert.ok(tilt < -3 && tilt > -9, `the top of the piano is ${tilt} dB below the bottom`);
});

test('a harder strike is louder and brighter', () => {
  for (const midi of [36, 60, 84]) {
    const strikes = [0.2, 0.5, 0.8, 1].map((velocity) => single(midi, { velocity }).note);
    const levels = strikes.map((note) => note.peak().level);
    const brightness = strikes.map((note) => {
      const { level, time } = note.peak();
      const fundamental = note.fundamental.envelope.gain.valueAt(time);
      return (level - fundamental) / fundamental;
    });
    for (let i = 1; i < strikes.length; i++) {
      assert.ok(levels[i] > levels[i - 1], `key ${midi}: levels ${levels}`);
      assert.ok(brightness[i] > brightness[i - 1], `key ${midi}: upper partials against the fundamental ${brightness}`);
    }
    const halfVelocity = db(levels[1] / levels[3]);
    assert.ok(halfVelocity < -6 && halfVelocity > -14, `key ${midi}: half the velocity is ${halfVelocity} dB down`);
  }
});

test('a velocity above 1 counts as 1, and one left out as 0.7', () => {
  assert.equal(outline(single(60, { velocity: 3 }).note), outline(single(60, { velocity: 1 }).note));
  const { ctx, synth } = setup();
  synth.noteOn(60, undefined, 1);
  assert.equal(outline(notesOf(ctx)[0]), outline(single(60, { velocity: 0.7 }).note));
  assert.notEqual(outline(single(60, { velocity: 0.7 }).note), outline(single(60, { velocity: 0.71 }).note));
});

// ------------------------------------------------------------- how a note dies away

test('a held note falls quickly at first and ever more slowly after', () => {
  for (const midi of [30, 45, 60, 75, 90]) {
    const { note } = single(midi);
    const { time } = note.peak();
    // how fast the level is falling, in dB per second, some time after the peak
    const pace = (after) => db(note.levelAt(time + after) / note.levelAt(time + after + 0.001)) / 0.001;
    let last = Infinity;
    for (let after = 0.0005; time + after < note.stop - 0.01; after += 0.005) {
      const now = pace(after);
      assert.ok(now > 0, `key ${midi} is still falling ${after} s after its peak`);
      assert.ok(now <= last + 1e-6, `key ${midi} falls faster ${after} s after its peak (${now} dB/s) than just before (${last})`);
      last = now;
    }
    assert.ok(pace(0.001) > 3 * last, `key ${midi}: from ${pace(0.001)} dB/s at first to ${last} at the end`);
  }
});

test('the bass rings for longer than the treble', () => {
  const fallTimes = [28, 40, 52, 64, 76, 88, 100].map((midi) => {
    const { note } = single(midi);
    const { level, time } = note.peak();
    let after = 0;
    while (note.levelAt(time + after) > level / 100) after += 0.005;
    return after;
  });
  for (let i = 1; i < fallTimes.length; i++) {
    assert.ok(fallTimes[i] < fallTimes[i - 1], `seconds to fall 40 dB, bass to treble: ${fallTimes}`);
  }
  assert.ok(fallTimes[0] > 4 * fallTimes[fallTimes.length - 1]);
  assert.ok(fallTimes[0] > 5 && fallTimes[fallTimes.length - 1] < 2, `${fallTimes}`);
});

test('a note that is never let go ends by itself once it has died away', () => {
  for (const [midi, shortest, longest] of [[21, 15, 30], [60, 5, 15], [108, 1, 3]]) {
    const { note } = single(midi, { velocity: 1 });
    const length = note.stop - note.start;
    assert.ok(length >= shortest && length <= longest, `key ${midi} runs for ${length} s`);
    assert.ok(note.levelAt(note.stop - MOMENT) < SILENT / 2, `key ${midi} stops at level ${note.levelAt(note.stop - MOMENT)}`);
    assert.equal(note.out.gain.events.length, 0, 'nothing is done to it meanwhile');
  }
});

// ------------------------------------------------------------- letting go

test('letting go of a key damps the note within half a second, without a jump', () => {
  for (const midi of [21, 36, 60, 84, 108]) {
    const { note } = single(midi, { then: (synth) => synth.noteOff(midi, 2) });
    const held = single(midi).note;
    assert.equal(note.levelAt(1.9), held.levelAt(1.9), 'until then it sounds as if held');
    near(note.levelAt(2 + MOMENT), held.levelAt(2), SILENT / 10, `level of key ${midi} right at the release`);
    const left = note.levelAt(2.5) / held.levelAt(2);
    assert.ok(left < MINUS_50_DB, `key ${midi} is at ${db(left)} dB half a second on`);
    assert.ok(note.levelAt(2.02) > held.levelAt(2) * 0.3, `key ${midi} is faded, not chopped`);
    assert.ok(note.stop > 2.1 && note.stop <= 2.6, `the oscillators of key ${midi} stop at ${note.stop}`);
  }
});

test('the damper takes longer to stop a bass string than a treble one', () => {
  const left = [28, 52, 76, 100].map((midi) => {
    const { note } = single(midi, { then: (synth) => synth.noteOff(midi, 1.5) });
    return note.out.gain.valueAt(1.6);
  });
  for (let i = 1; i < left.length; i++) assert.ok(left[i] < left[i - 1], `what is left 0.1 s after the release, bass to treble: ${left}`);
});

test('a key let go at once still sounds: the damper waits 40 ms after the strike', () => {
  const { note } = single(60, { then: (synth) => synth.noteOff(60, 1) });
  const held = single(60).note;
  assert.equal(note.peak().level, held.peak().level, 'the strike is heard in full');
  assert.equal(note.out.gain.events.length, 1);
  near(note.out.gain.events[0].time, 1.04, 1e-12, 'the damper falls');
  assert.ok(note.levelAt(1.54) < held.levelAt(1.04) * MINUS_50_DB);
});

test('a key struck and let go in the same breath is let go', () => {
  const { ctx, synth } = setup();
  ctx.advance(2);
  synth.noteOn(60, 0.8);
  synth.noteOff(60);
  const [note] = notesOf(ctx);
  near(note.start, 2.01, 1e-12, 'the note starts');
  assert.equal(note.out.gain.events.length, 1, 'although the release is asked for before the note has started');
  near(note.out.gain.events[0].time, 2.05, 1e-12, 'the damper falls');
  assertAllClean(ctx);
});

test('a release asked for the past, or for no time at all, happens now', () => {
  for (const when of [0.2, undefined, NaN, null]) {
    const { ctx, synth } = setup();
    synth.noteOn(60, 0.8);
    ctx.advance(1);
    synth.noteOff(60, when);
    const [note] = notesOf(ctx);
    assert.deepEqual(note.out.gain.events.map((event) => event.time), [1], `released with ${when}`);
    assertAllClean(ctx);
  }
});

test('letting go of a key that is not sounding does nothing', () => {
  const { ctx, synth } = setup();
  synth.noteOff(60);
  synth.noteOff(60, 5);
  synth.noteOn(84, 0.8, 0.1);
  synth.noteOff(84, 0.2);
  ctx.advance(3); // the note is over and forgotten
  const calls = notesOf(ctx)[0].out.gain.calls.length;
  synth.noteOff(84);
  synth.noteOff(84, 4);
  assert.equal(ctx.nodes.length, 3 + 5);
  assert.equal(notesOf(ctx)[0].out.gain.calls.length, calls);
});

test('a release reaches only a strike at or before its own time', () => {
  const { ctx, synth } = setup();
  synth.noteOn(60, 0.8, 2);
  synth.noteOff(60, 1.9);
  const [note] = notesOf(ctx);
  assert.equal(note.out.gain.events.length, 0, 'the note at 2 is still held');
  synth.noteOff(60, 2);
  assert.equal(note.out.gain.events.length, 1);
  assertAllClean(ctx);
});

test('a second release of the same strike changes nothing', () => {
  const once = single(60, { then: (synth) => synth.noteOff(60, 2) }).note;
  const twice = single(60, {
    then: (synth) => {
      synth.noteOff(60, 2);
      synth.noteOff(60, 1.5);
      synth.noteOff(60, 3);
    },
  }).note;
  assert.equal(outline(twice), outline(once));
});

test('a strike with no velocity is a release', () => {
  for (const velocity of [0, -0.5, NaN, null]) {
    const { ctx, note } = single(60, { then: (synth) => synth.noteOn(60, velocity, 2) });
    assert.equal(ctx.nodes.length, 3 + 7, `velocity ${velocity} builds no note`);
    assert.deepEqual(note.out.gain.events.map((event) => event.time), [2], `velocity ${velocity} lets go of the key`);
  }
});

// ------------------------------------------------------------- the pedal

test('with the pedal down a note that is let go rings on, and is damped when the pedal comes up', () => {
  const { ctx, synth } = setup();
  synth.pedal(true, 0.5);
  synth.noteOn(60, 0.8, 1);
  synth.noteOff(60, 1.5);
  const [note] = notesOf(ctx);
  const held = single(60).note;
  assert.equal(outline(note), outline(held), 'as long as the pedal stays down it is as if the key were held');
  assert.equal(note.levelAt(3), held.levelAt(3));

  synth.pedal(false, 4);
  assert.equal(note.levelAt(3.99), held.levelAt(3.99));
  assert.ok(note.levelAt(4.5) < held.levelAt(4) * MINUS_50_DB, 'damped within half a second of the pedal coming up');
  assert.ok(note.stop <= 4.6);
  assertAllClean(ctx);
});

test('the pedal does not bring back a note the damper has already reached', () => {
  const plain = single(60, { then: (synth) => synth.noteOff(60, 1.5) }).note;
  const scheduled = single(60, {
    then: (synth) => {
      synth.noteOff(60, 1.5);
      synth.pedal(true, 1.6);
    },
  }).note;
  assert.equal(outline(scheduled), outline(plain));

  const { ctx, synth } = setup();
  synth.noteOn(60, 0.8, 1);
  synth.noteOff(60, 1.5);
  ctx.advance(1.55);
  synth.pedal(true);
  assert.equal(outline(notesOf(ctx)[0]), outline(plain), 'nor when it is pressed while the note is dying');
});

test('the pedal changes nothing for a key that stays down', () => {
  const pedalled = single(60, {
    then: (synth) => {
      synth.pedal(true, 1.2);
      synth.pedal(false, 2);
      synth.pedal(true, 2.5);
      synth.pedal(false, 3);
    },
  }).note;
  assert.equal(outline(pedalled), outline(single(60).note));
});

test('everything the pedal holds is damped together when it comes up, and what is let go later, later', () => {
  const { ctx, synth } = setup();
  synth.pedal(true, 0.5);
  synth.noteOn(60, 0.8, 1);
  synth.noteOn(64, 0.8, 1.2);
  synth.noteOn(67, 0.8, 1.4);
  synth.noteOff(60, 1.5);
  synth.noteOff(64, 1.6);
  synth.noteOff(67, 3.5);
  synth.pedal(false, 3);
  const dampers = notesOf(ctx).map((note) => note.out.gain.events.map((event) => event.time));
  assert.deepEqual(dampers, [[3], [3], [3.5]]);
  assertAllClean(ctx);
});

test('pressing the pedal again holds only what is let go from then on', () => {
  const { ctx, synth } = setup();
  for (const [down, when] of [[true, 0.5], [false, 2], [true, 2.2], [false, 4]]) synth.pedal(down, when);
  synth.noteOn(60, 0.8, 1);
  synth.noteOff(60, 1.5); // held until 2; pressing again at 2.2 comes too late for it
  synth.noteOn(64, 0.8, 2.5);
  synth.noteOff(64, 3); // held until 4
  synth.noteOn(67, 0.8, 4.5);
  synth.noteOff(67, 5); // nothing holds it
  synth.noteOn(72, 0.8, 1);
  synth.noteOff(72, 2.1); // let go between the two: nothing holds it
  const dampers = notesOf(ctx).map((note) => note.out.gain.events.map((event) => event.time));
  assert.deepEqual(dampers, [[2], [4], [5], [2.1]]);
  assertAllClean(ctx);
});

test('the pedal may be moved before the notes it holds are asked for, or after', () => {
  const moves = [[true, 0.5], [false, 2], [true, 2.2], [false, 4]];
  const notes = [[60, 1, 1.5], [64, 2.5, 3], [67, 4.5, 5], [72, 1, 2.1], [48, 0.2, 0.4], [52, 0.3, 0.6]];
  const play = (order) => {
    const { ctx, synth } = setup();
    for (const step of order) {
      if (step === 'pedal') for (const [down, when] of moves) synth.pedal(down, when);
      if (step === 'pedal backwards') for (const [down, when] of moves.slice().reverse()) synth.pedal(down, when);
      if (step === 'strikes') for (const [midi, on] of notes) synth.noteOn(midi, 0.8, on);
      if (step === 'releases') for (const [midi, , off] of notes) synth.noteOff(midi, off);
    }
    assertAllClean(ctx);
    return outlines(ctx);
  };
  const expected = play(['pedal', 'strikes', 'releases']);
  assert.deepEqual(play(['strikes', 'releases', 'pedal']), expected);
  assert.deepEqual(play(['strikes', 'pedal backwards', 'releases']), expected);
  assert.deepEqual(play(['pedal backwards', 'strikes', 'releases']), expected);
});

test('a pedal move asked for the past, or for no time at all, happens now', () => {
  for (const when of [0.5, undefined, NaN]) {
    const { ctx, synth } = setup();
    synth.noteOn(60, 0.8);
    ctx.advance(2);
    synth.pedal(true, when);
    synth.noteOff(60, 2.5);
    const [note] = notesOf(ctx);
    assert.equal(note.out.gain.events.length, 0, 'the pedal holds the note');
    ctx.advance(1);
    synth.pedal(false, when);
    assert.deepEqual(note.out.gain.events.map((event) => event.time), [3]);
    assertAllClean(ctx);
  }
});

test('of pedal moves asked for the past, the one asked for last counts', () => {
  const play = (first, second) => {
    const { ctx, synth } = setup();
    ctx.advance(5);
    synth.pedal(first, 5);
    synth.pedal(second, 3);
    synth.noteOn(60, 0.8);
    synth.noteOff(60, 5.5);
    return notesOf(ctx)[0].out.gain.events.map((event) => event.time);
  };
  assert.deepEqual(play(true, false), [5.5], 'the pedal is up: the note is damped as its key comes up');
  assert.deepEqual(play(false, true), [], 'the pedal is down: the note is held');
});

test('a pedal move asked for ahead of time leaves the pedal where it is until then', () => {
  const { ctx, synth } = setup();
  synth.pedal(true);
  synth.noteOn(60, 0.8);
  synth.noteOn(64, 0.8);
  ctx.advance(1);
  synth.pedal(false, 3);
  synth.noteOff(60, 1.5);
  ctx.advance(1);
  synth.pedal(true, 4);
  synth.noteOff(64, 2.5);
  const damperTimes = notesOf(ctx).map((note) => note.out.gain.events.map((event) => event.time));
  assert.deepEqual(damperTimes, [[3], [3]], 'both are held until the pedal comes up');
  assertAllClean(ctx);
});

test('played as it happens, the pedal works the same, however often it moves', () => {
  const { ctx, synth } = setup();
  for (let bar = 0; bar < 200; bar++) {
    const from = ctx.currentTime;
    synth.pedal(true);
    synth.noteOn(60, 0.8);
    synth.noteOn(64, 0.8);
    ctx.advance(0.1);
    synth.noteOff(60);
    ctx.advance(0.3);
    const [low, high] = notesOf(ctx).slice(-2);
    assert.equal(low.out.gain.events.length, 0, 'the pedal holds the first note');
    synth.pedal(false);
    synth.noteOff(64);
    near(low.out.gain.events[0].time, from + 0.4, 1e-9, 'the first note is damped when the pedal comes up');
    near(high.out.gain.events[0].time, from + 0.4, 1e-9, 'the second when its key does');
    ctx.advance(0.9);
  }
  assert.equal(ctx.live.length, 2, 'and nothing is left behind');
  assertAllClean(ctx);
});

// ------------------------------------------------------------- the same key again

test('striking a key that is still sounding takes over from the note before', () => {
  const { ctx, synth } = setup();
  synth.noteOn(60, 0.8, 1);
  synth.noteOn(60, 0.6, 2);
  const [first, second] = notesOf(ctx);
  const alone = single(60).note;
  assert.equal(first.levelAt(1.99), alone.levelAt(1.99));
  assert.ok(first.levelAt(2.003) > alone.levelAt(2) * 0.3, 'the old note is faded, not chopped');
  assert.ok(first.levelAt(2.05) < SILENT, `the old note is at ${first.levelAt(2.05)} 50 ms on`);
  assert.ok(first.stop > 2.02 && first.stop <= 2.06, `the old note stops at ${first.stop}`);
  assert.equal(second.start, 2);
  assert.equal(outline(second), outline(single(60, { velocity: 0.6, start: 2 }).note), 'the new note is a note like any other');
  assertAllClean(ctx);
});

test('the same holds when the earlier strike is asked for last', () => {
  const inOrder = setup();
  inOrder.synth.noteOn(60, 0.8, 1);
  inOrder.synth.noteOn(60, 0.6, 2);
  inOrder.synth.noteOn(60, 0.7, 3);
  const backwards = setup();
  backwards.synth.noteOn(60, 0.7, 3);
  backwards.synth.noteOn(60, 0.8, 1);
  backwards.synth.noteOn(60, 0.6, 2);
  assert.deepEqual(outlines(backwards.ctx), outlines(inOrder.ctx));
  assertAllClean(backwards.ctx);
});

test('a key struck twice for the same moment sounds once', () => {
  const { ctx, synth } = setup();
  synth.noteOn(60, 0.5, 1);
  synth.noteOn(60, 0.9, 1);
  synth.noteOn(72, 0.5);
  synth.noteOn(72, 0.9);
  const later = [single(60, { velocity: 0.9 }), single(72, { velocity: 0.9, start: 0 })].map((made) => outline(made.note));
  assert.deepEqual(outlines(ctx), later.sort(), 'as if only the later call of each pair had been made');
  for (const note of notesOf(ctx).filter((each) => !each.sounds)) {
    for (const { oscillator, envelope } of note.bands) {
      assert.ok(oscillator.disconnected && envelope.disconnected, 'the spare one is let go');
    }
  }
  assert.equal(ctx.live.length, 2 + 7 + 7);
});

test('a release after a second strike lets go of the second', () => {
  const { ctx, synth } = setup();
  synth.noteOn(60, 0.8, 1);
  synth.noteOn(60, 0.8, 2);
  synth.noteOff(60, 3);
  const [first, second] = notesOf(ctx);
  assert.deepEqual(second.out.gain.events.map((event) => event.time), [3]);
  assert.deepEqual(first.out.gain.events.map((event) => event.time), [2], 'the first has only been taken over');
  assertAllClean(ctx);
});

test('a release that comes just after the next strike does not slow the take-over down', () => {
  const { ctx, synth } = setup();
  synth.noteOn(60, 0.8, 1);
  synth.noteOff(60, 2.005);
  synth.noteOn(60, 0.8, 2);
  synth.noteOff(60, 3);
  const [first, second] = notesOf(ctx);
  assert.deepEqual(first.out.gain.events.map((event) => event.time), [2], 'the damper has nothing left to do');
  assert.ok(first.levelAt(first.stop - MOMENT) < SILENT);
  assert.deepEqual(second.out.gain.events.map((event) => event.time), [3]);
  assertAllClean(ctx);
});

// ------------------------------------------------------------- more notes than voices

// 32 different keys struck together at `when`, from key 40 up.
function fullHouse(synth, when, velocity = 0.8) {
  for (let i = 0; i < 32; i++) synth.noteOn(40 + i, velocity, when);
}
const untouched = (note) => note.out.gain.events.length === 0;

test('32 notes sound at once', () => {
  const { ctx, synth } = setup();
  fullHouse(synth, 1);
  assert.equal(soundingNotes(ctx).length, 32);
  assert.ok(notesOf(ctx).every(untouched));
});

test('one more takes the place of the quietest, which fades out quickly', () => {
  const { ctx, synth } = setup();
  for (let i = 0; i < 32; i++) synth.noteOn(40 + i, i === 13 ? 0.2 : 0.9, 1);
  synth.noteOn(90, 0.8, 1.5);
  const notes = notesOf(ctx);
  const given = notes.filter((note) => !untouched(note));
  assert.deepEqual(given.map((note) => note.key), [53], 'the soft one goes');
  const [quiet] = given;
  assert.deepEqual(quiet.out.gain.events.map((event) => event.time), [1.5], 'at the moment the new note starts');
  assert.ok(quiet.levelAt(1.55) < SILENT && quiet.stop <= 1.56);
  assert.equal(notes[32].key, 90);
  assert.equal(notes[32].start, 1.5);
  assertAllClean(ctx);
});

test('of notes struck alike, one that has long been ringing goes before those just struck', () => {
  const { ctx, synth } = setup();
  for (let midi = 44; midi < 76; midi++) synth.noteOn(midi, 0.8, midi === 60 ? 0.2 : 1.4);
  synth.noteOn(30, 0.8, 1.5);
  assert.deepEqual(notesOf(ctx).filter((note) => !untouched(note)).map((note) => note.key), [60]);
  assertAllClean(ctx);
});

test('a note dying under its damper goes before any that is held', () => {
  const { ctx, synth } = setup();
  fullHouse(synth, 1, 0.8);
  synth.noteOff(45, 1.3);
  synth.noteOn(90, 0.8, 1.5);
  const [damped] = notesOf(ctx).filter((note) => note.key === 45);
  assert.deepEqual(damped.out.gain.events.map((event) => event.time), [1.3, 1.5]);
  assert.ok(damped.stop <= 1.56);
  assert.equal(notesOf(ctx).filter((note) => !untouched(note)).length, 1, 'and no other is touched');
  assertAllClean(ctx);
});

test('notes that are over leave their places free', () => {
  const { ctx, synth } = setup();
  for (let i = 0; i < 40; i++) {
    synth.noteOn(40 + i, 0.8, 0.5);
    synth.noteOff(40 + i, 0.6);
  }
  const before = notesOf(ctx).map(outline);
  assert.equal(soundingNotes(ctx).length, 32, 'eight of the forty asked for at once are not even started');
  fullHouse(synth, 2);
  assert.deepEqual(notesOf(ctx).slice(0, 40).map(outline), before, 'by then they are over: nothing more is done to them');
  assert.ok(notesOf(ctx).slice(40).every((note) => note.sounds && untouched(note)));
  assertAllClean(ctx);
});

test('a note that has rung out is no longer a voice: nothing is given up for it', () => {
  const { ctx, synth } = setup();
  synth.noteOn(108, 0.8, 0.1); // never let go, and over by itself soon after two seconds
  for (let i = 0; i < 30; i++) synth.noteOn(40 + i, 0.8, 2.2);
  synth.noteOn(80, 0.001, 2.2); // by far the quietest of them
  synth.noteOn(82, 0.8, 2.2);
  const notes = notesOf(ctx);
  assert.ok(notes[0].stop < 2.2);
  assert.equal(notes.filter((note) => note.sounds).length, 33);
  assert.ok(notes.every(untouched), '31 notes were sounding when the last was struck');
});

test('however many notes are played, hardly more than 32 run at a time, and none is cut off with a click', () => {
  const random = mulberry32(7);
  const { ctx, synth } = setup();
  for (let i = 0; i < 600; i++) {
    synth.noteOn(21 + Math.floor(random() * 88), 0.2 + 0.8 * random());
    ctx.advance(0.005 + 0.06 * random());
  }
  const notes = soundingNotes(ctx);
  for (let time = 0; time < ctx.currentTime; time += 0.01) {
    const running = notes.filter((note) => note.start <= time && time < note.stop).length;
    const justStarted = notes.filter((note) => note.start > time - 0.05 && note.start <= time).length;
    assert.ok(running <= 32 + justStarted, `${running} notes running at ${time}, ${justStarted} of them just started`);
  }
  assert.ok(notes.filter((note) => !untouched(note)).length > 400, 'most of them had to make way');
  assertAllClean(ctx);
});

// ------------------------------------------------------------- everything off

test('allOff fades what is sounding within 50 ms', () => {
  const { ctx, synth } = setup();
  synth.pedal(true);
  synth.noteOn(36, 1);
  synth.noteOn(64, 0.8);
  synth.noteOn(67, 0.8);
  synth.noteOff(67, 0.3);
  ctx.advance(1);
  const before = notesOf(ctx).map((note) => note.levelAt(1 - MOMENT));
  synth.allOff();
  for (const [i, note] of notesOf(ctx).entries()) {
    assert.ok(before[i] > 0.05, 'it was sounding');
    assert.ok(note.levelAt(1.002) > before[i] * 0.3, 'faded, not chopped');
    assert.ok(note.levelAt(1.05) < SILENT);
    assert.ok(note.stop > 1.02 && note.stop <= 1.05);
  }
  assertAllClean(ctx);
  ctx.advance(0.1);
  assert.equal(ctx.live.length, 2, 'and the notes are let go');
});

test('allOff takes away the notes and clicks that have not sounded yet', () => {
  const { ctx, synth } = setup();
  synth.click();
  ctx.advance(0.05);
  synth.noteOn(60, 0.8);
  synth.noteOn(64, 0.8, 0.5);
  synth.noteOn(64, 0.8, 2);
  synth.noteOff(64, 2.5);
  synth.click(0.2);
  synth.click(3, true);
  const [sounding] = knocksOf(ctx);
  const end = sounding.stop;
  synth.allOff();
  assert.ok(notesOf(ctx).every((note) => !note.sounds), 'even the note asked for a moment ago, which has not started');
  assert.deepEqual(knocksOf(ctx).map((knock) => knock.sounds), [true, false, false]);
  assert.equal(sounding.stop, end, 'a click that has begun is left to end: it is short');
  assert.equal(ctx.live.length, 2 + 2, 'what will not sound is let go at once');
  ctx.advance(5);
  assert.equal(ctx.live.length, 2);
  assertAllClean(ctx);
});

test('after allOff the pedal is up, and the synth plays on as before', () => {
  const { ctx, synth } = setup();
  synth.pedal(true);
  synth.pedal(false, 10);
  synth.noteOn(60, 0.8);
  ctx.advance(1);
  synth.allOff();
  ctx.advance(1);
  synth.noteOn(62, 0.7);
  synth.noteOff(62, 2.5);
  const note = notesOf(ctx)[1];
  assert.deepEqual(note.out.gain.events.map((event) => event.time), [2.5], 'nothing holds the new note');
  const alone = setup();
  alone.ctx.advance(2);
  alone.synth.noteOn(62, 0.7);
  alone.synth.noteOff(62, 2.5);
  assert.equal(outline(note), outline(notesOf(alone.ctx)[0]));
  assertAllClean(ctx);
});

test('allOff with nothing sounding, or twice over, is harmless', () => {
  const { ctx, synth } = setup();
  synth.allOff();
  synth.noteOn(60, 0.8);
  ctx.advance(0.5);
  synth.allOff();
  const once = outline(notesOf(ctx)[0]);
  synth.allOff();
  ctx.advance(0.01);
  synth.allOff();
  assert.equal(outline(notesOf(ctx)[0]), once);
  assert.equal(ctx.nodes.length, 3 + 7);
  assertAllClean(ctx);
});

// ------------------------------------------------------------- letting go of nodes

test('a note that is over is taken out of the graph', () => {
  const { ctx, synth } = setup();
  synth.noteOn(84, 0.8, 0.1);
  synth.noteOff(84, 0.2);
  synth.noteOn(60, 0.8, 0.1);
  synth.click(0.1);
  assert.equal(ctx.live.length, 2 + 5 + 7 + 2);
  ctx.advance(1);
  assert.equal(ctx.live.length, 2 + 7, 'the released note and the click are gone');
  ctx.advance(30);
  assert.equal(ctx.live.length, 2, 'and so is the one that rang out');
});

test('where the browser does not say that a note has ended, it is let go when the next one is asked for', () => {
  const { ctx, synth } = setup({ firesEnded: false });
  synth.noteOn(84, 0.8, 0.1);
  synth.noteOff(84, 0.2);
  synth.click(0.1);
  ctx.advance(5);
  assert.equal(ctx.live.length, 2 + 5 + 2);
  synth.noteOn(60, 0.8);
  assert.equal(ctx.live.length, 2 + 2 + 7);
  synth.click();
  assert.equal(ctx.live.length, 2 + 7 + 2);
});

// ------------------------------------------------------------- volume, headroom and the limiter

// What comes out for a steady input level, once the volume has settled.
const output = ({ ctx, master, limiter }, input) => shape(limiter.curve, input * master.gain.valueAt(ctx.currentTime + 10));

test('at full volume, six notes at full velocity stay below full scale', () => {
  const made = setup();
  near(output(made, 1), 0.16, 1e-6, 'one note at its loudest comes out at');
  assert.ok(output(made, 6) < 1);
  const chord = [36, 43, 52, 60, 64, 72];
  for (const midi of chord) made.synth.noteOn(midi, 1, 1);
  const together = notesOf(made.ctx).reduce((sum, note) => sum + note.peak().level, 0);
  assert.ok(together <= 6 && together > 4);
  assert.ok(output(made, together) < 0.96 + 1e-6);
});

test('the limiter leaves moderate levels alone, rounds off what is above, and never lets the output reach full scale', () => {
  const made = setup();
  const { limiter } = made;
  assert.equal(limiter.curve.length % 2, 1, 'a middle point for silence');
  assert.equal(output(made, 0), 0, 'silence stays silence');
  for (const input of [0.001, 0.01, 0.5, 1, 2, 3, 4.99]) near(output(made, input) / input, 0.16, 1e-6, `gain at input ${input}`);
  let last = 0;
  for (let input = 0; input < 200; input += 0.01) {
    const out = output(made, input);
    assert.ok(out >= last, `output falls at input ${input}`);
    assert.ok(out < 0.99, `output ${out} at input ${input}`);
    near(output(made, -input), -out, 1e-9, 'the same for both signs');
    last = out;
  }
  assert.ok(output(made, 1e9) < 0.99 && output(made, 1e9) > 0.9);
  assert.ok(output(made, 8) > output(made, 5.5), 'above the knee the output still rises');
  assert.equal(limiter.oversample, 'none');
});

test('the volume follows the square of the setting and glides there', () => {
  const made = setup();
  const { ctx, synth, master } = made;
  for (const [volume, level] of [[0.5, 0.04], [1, 0.16], [0.25, 0.01], [0, 0]]) {
    ctx.advance(1);
    const before = master.gain.valueAt(ctx.currentTime);
    synth.setVolume(volume);
    near(output(made, 1), level, 1e-6, `one loud note at volume ${volume}`);
    near(master.gain.valueAt(ctx.currentTime + MOMENT), before, 1e-4, 'no jump');
    const soon = master.gain.valueAt(ctx.currentTime + 0.1);
    assert.ok(Math.abs(soon - master.gain.valueAt(ctx.currentTime + 10)) < 1e-3, 'there within a tenth of a second');
  }
});

test('a volume outside 0 to 1 is brought inside, and one that is no number is ignored', () => {
  const loud = setup();
  loud.synth.setVolume(0.3);
  loud.synth.setVolume(7);
  near(output(loud, 1), 0.16, 1e-6, 'volume 7');
  const quiet = setup();
  quiet.synth.setVolume(-2);
  assert.equal(output(quiet, 1), 0);
  for (const value of [NaN, undefined, null, '0.5', Infinity, {}]) {
    const made = setup();
    const calls = made.master.gain.calls.length;
    made.synth.setVolume(value);
    assert.equal(made.master.gain.calls.length, calls, `setVolume(${String(value)})`);
    near(output(made, 1), 0.16, 1e-6, 'still at full volume');
  }
});

// ------------------------------------------------------------- the click

test('a click is one oscillator and one gain, through the master, at the time asked', () => {
  const { ctx, synth, master } = setup();
  synth.click(2);
  assert.deepEqual(ctx.nodes.slice(3).map((node) => node.kind), ['oscillator', 'gain']);
  const [knock] = knocksOf(ctx);
  assert.equal(knock.oscillator.type, 'triangle');
  assert.equal(knock.start, 2);
  assert.equal(knock.envelope.gain.valueAt(1.9), 0, 'shut until then');
  assert.equal(knock.envelope.outputs[0], master, 'so the volume setting applies to it');
  assertAllClean(ctx);
});

test('a click is a short knock: up within 2 ms, gone within 100, and its oscillator stops soon after', () => {
  for (const accent of [false, true]) {
    const { ctx, synth } = setup();
    synth.click(1, accent);
    const [knock] = knocksOf(ctx);
    let peak = 0;
    let peakTime = 0;
    for (let time = 1; time < 1.2; time += 1e-4) {
      if (knock.levelAt(time) > peak) [peak, peakTime] = [knock.levelAt(time), time];
    }
    assert.equal(knock.levelAt(1), 0);
    assert.ok(peakTime - 1 <= 0.002, `peak after ${peakTime - 1} s`);
    assert.ok(knock.levelAt(1.1) < peak / 100);
    assert.ok(knock.stop - 1 > 0.05 && knock.stop - 1 <= 0.2, `it runs for ${knock.stop - 1} s`);
    assert.ok(knock.levelAt(knock.stop - MOMENT) < peak * SILENT, 'and ends in silence');
    assertAllClean(ctx);
  }
});

test('an accented click is higher and louder, and neither can clip', () => {
  const made = setup();
  made.synth.click(1, false);
  made.synth.click(1, true);
  const [plain, accented] = knocksOf(made.ctx);
  const pitch = (knock) => knock.oscillator.frequency.valueAt(1.1);
  const loudness = (knock) => Math.max(...Array.from({ length: 100 }, (_, i) => knock.levelAt(1 + i * 1e-4)));
  assert.ok(pitch(accented) > pitch(plain) * 1.2, `${pitch(accented)} Hz against ${pitch(plain)} Hz`);
  assert.ok(loudness(accented) > loudness(plain) * 1.2);
  for (const knock of [plain, accented]) {
    assert.ok(pitch(knock) > 500 && pitch(knock) < 4000, 'where small speakers are at their best');
    assert.ok(knock.oscillator.frequency.valueAt(1) > pitch(knock), 'it falls onto its pitch, like something struck');
    assert.equal(knock.oscillator.frequency.valueAt(1.05), pitch(knock));
    assert.ok(output(made, loudness(knock)) > 0.1 && output(made, loudness(knock)) < 0.5, 'clear, and far from clipping');
  }
});

test('a click asked for now, for the past or for no time at all comes 10 ms from now', () => {
  const { ctx, synth } = setup();
  ctx.advance(2);
  synth.click();
  synth.click(1);
  synth.click(NaN, true);
  synth.click(2.005);
  synth.click(2.5);
  const starts = knocksOf(ctx).map((knock) => knock.start);
  for (const start of starts.slice(0, 4)) near(start, 2.01, 1e-12, 'start');
  assert.equal(starts[4], 2.5);
  assertAllClean(ctx);
});

// ------------------------------------------------------------- odd requests

test('what is not a key is ignored', () => {
  const { ctx, synth } = setup();
  for (const midi of [NaN, 60.5, -1, 128, '60', null, undefined, Infinity, {}, [60]]) {
    synth.noteOn(midi, 0.8, 1);
    synth.noteOn(midi);
    synth.noteOff(midi, 2);
    synth.noteOff(midi);
  }
  assert.equal(ctx.nodes.length, 3);
});

test('the lowest and the highest key there is can be played', () => {
  for (const midi of [0, 127]) {
    const { note } = single(midi, { velocity: 1, then: (synth) => synth.noteOff(midi, 2) });
    assert.equal(note.key, midi);
    assert.ok(note.sounds && note.peak().level > 0.4);
  }
});

// ------------------------------------------------------------- any order, anything

// A passage on a few keys, each key let go before it is struck again, with pedal changes.
function passage(random) {
  const notes = [];
  const free = new Map(); // key -> when it can be struck again
  for (let i = 0; i < 60; i++) {
    const key = 48 + Math.floor(random() * 16);
    const on = Math.max(0.1 + random() * 8, free.get(key) ?? 0);
    const off = on + 0.01 + random() * 1.2;
    free.set(key, off + 0.005 + random() * 0.1);
    notes.push({ key, velocity: 0.3 + 0.7 * random(), on, off });
  }
  const pedal = [];
  let time = 0.2;
  for (let i = 0; i < 10; i++) {
    time += 0.2 + random() * 1.5;
    pedal.push({ down: i % 2 === 0, time });
  }
  return { notes, pedal };
}

test('a passage sounds the same in whatever order its strikes, releases and pedal moves are asked for', () => {
  const random = mulberry32(99);
  for (let round = 0; round < 25; round++) {
    const { notes, pedal } = passage(random);
    const strike = (note) => (synth) => synth.noteOn(note.key, note.velocity, note.on);
    const release = (note) => (synth) => synth.noteOff(note.key, note.off);
    const move = (change) => (synth) => synth.pedal(change.down, change.time);
    const play = (calls) => {
      const { ctx, synth } = setup();
      for (const call of calls) call(synth);
      assertAllClean(ctx);
      return outlines(ctx);
    };
    // as a sequencer would: everything in order of time
    const timed = [
      ...notes.map((note) => [note.on, strike(note)]),
      ...notes.map((note) => [note.off, release(note)]),
      ...pedal.map((change) => [change.time, move(change)]),
    ].sort((a, b) => a[0] - b[0]);
    const expected = play(timed.map(([, call]) => call));
    assert.equal(expected.length, notes.length);
    // note by note, in any order, the pedal last
    const byNote = shuffled(notes, random).flatMap((note) => [strike(note), release(note)]);
    assert.deepEqual(play([...byNote, ...shuffled(pedal, random).map(move)]), expected, `round ${round}, note by note`);
    // the pedal first, then every strike backwards, then the releases in any order
    const backwards = [...pedal.map(move), ...notes.map(strike).reverse(), ...shuffled(notes, random).map(release)];
    assert.deepEqual(play(backwards), expected, `round ${round}, backwards`);
  }
});

test('whatever is asked, in whatever order, nothing jumps, nothing is scheduled in the past and nothing is left behind', () => {
  const random = mulberry32(2024);
  const pick = (list) => list[Math.floor(random() * list.length)];
  for (let round = 0; round < 60; round++) {
    const { ctx, synth } = setup({ firesEnded: round % 3 !== 0 });
    const keys = Array.from({ length: 2 + Math.floor(random() * 40) }, () => 21 + Math.floor(random() * 88));
    for (let i = 0; i < 200; i++) {
      const now = ctx.currentTime;
      const when = pick([undefined, now, now - random(), now + random() * 0.02, now + random() * 2, NaN]);
      const dice = random();
      if (dice < 0.4) synth.noteOn(pick(keys), pick([random(), random() * 1.3, 1, 0]), when);
      else if (dice < 0.62) synth.noteOff(pick(keys), when);
      else if (dice < 0.74) synth.pedal(random() < 0.5, when);
      else if (dice < 0.79) synth.click(when, random() < 0.5);
      else if (dice < 0.81) synth.allOff();
      else if (dice < 0.83) synth.setVolume(random() * 1.4 - 0.2);
      else ctx.advance(pick([0.001, 0.01, 0.05, 0.3, 1.5]) * random());
    }
    assertAllClean(ctx);
    synth.allOff();
    ctx.advance(60);
    synth.noteOn(60, 0.5);
    synth.click();
    assert.equal(ctx.live.length, 2 + 7 + 2, `round ${round}: nodes left in the graph`);
  }
});

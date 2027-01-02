// Tests of the tape (tape.js): sound written down in little room and read again.
// Run: node --test piano/tests/tape.test.mjs
//
// The sound is made up here: strings that are struck, with the partials and the decay of a piano's, and the noise of a room.
// How the tape does on recordings of real pianos was measured apart from this; the numbers stand at the top of tape.js.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createTapeWriter, soundOf } from '../tape.js';

const dB = (value) => 20 * Math.log10(Math.max(value, 1e-9));
const level = (dBFS) => 10 ** (dBFS / 20);

// ------------------------------------------------------------- sound to write down

/** Numbers from 0 to 1 that look like chance and are the same every time. */
function chance(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x80000000;
  };
}

/** The noise of a room, so loud (rms). */
function room(frames, loud) {
  const next = chance(7);
  return Float32Array.from({ length: frames }, () => (next() + next() + next() - 1.5) * 2 * loud);
}

const sines = (rate, seconds, tones) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, n) =>
  tones.reduce((all, [hertz, size]) => all + size * Math.sin((2 * Math.PI * hertz * n) / rate), 0));

/** Strikes on the strings of a piano: [key, second, how loud, second at which the damper falls]. */
function strings(rate, seconds, strikes) {
  const sound = new Float32Array(Math.round(seconds * rate));
  for (const [key, at, loud, until = seconds] of strikes) {
    for (let partial = 1; partial <= 12; partial++) {
      const hertz = 440 * 2 ** ((key - 69) / 12) * partial * Math.sqrt(1 + 4e-4 * partial * partial);
      if (hertz > Math.min(9000, rate * 0.42)) break;
      // The higher the partial the fainter it is and the sooner it is gone, on short strings more than on long ones.
      const size = (loud * 0.8) / partial ** (key / 30);
      const lasts = (2.5 * 2 ** ((48 - key) / 20)) / (1 + 0.3 * partial);
      const from = Math.round(at * rate);
      for (let n = from; n < Math.min(sound.length, (until + 0.5) * rate); n++) {
        const t = (n - from) / rate;
        const hammer = t < 0.005 ? 0.5 - 0.5 * Math.cos((Math.PI * t) / 0.005) : 1;
        const damper = Math.exp(-Math.max(0, n / rate - until) / 0.05);
        sound[n] += size * hammer * damper * Math.exp(-t / lasts) * Math.sin(2 * Math.PI * hertz * t);
      }
    }
  }
  return sound;
}

const mix = (a, b) => a.map((value, i) => value + b[i]);

// ------------------------------------------------------------- writing it down, and holding the two together

/** Writes stretches [from, to) of a sound down, whose sample 0 is at `frame`, in blocks of these lengths (over and over). */
function write(sound, { rate = 48000, frame = 0, blocks = [1024], stretches = [[0, sound.length]] } = {}) {
  const chunks = [];
  const tape = createTapeWriter({ sampleRate: rate, post: (chunk) => chunks.push(chunk) });
  for (const [from, to] of stretches) {
    for (let at = from, i = 0; at < to; i++) {
      const block = sound.slice(at, Math.min(to, at + blocks[i % blocks.length]));
      tape.block(frame + at, block);
      at += block.length;
    }
  }
  tape.end();
  return chunks;
}

/** What of a sound lies below 9.5 kHz: a filter of this test's own, steeper than any in tape.js. */
function below(sound, rate) {
  const cut = Math.min(9500, rate / 2);
  const half = Math.round(rate * 0.0035);
  const shape = Float64Array.from({ length: 2 * half + 1 }, (_, i) => {
    const t = i - half;
    const sinc = t === 0 ? (2 * cut) / rate : Math.sin((2 * Math.PI * cut * t) / rate) / (Math.PI * t);
    return sinc * (0.42 + 0.5 * Math.cos((Math.PI * t) / half) + 0.08 * Math.cos((2 * Math.PI * t) / half));
  });
  const padded = new Float64Array(sound.length + 2 * half);
  padded.set(sound, half);
  return Float64Array.from({ length: sound.length }, (_, n) => {
    let all = 0;
    for (let i = 0; i < shape.length; i++) all += shape[i] * padded[n + i];
    return all;
  });
}

const rms = (sound, from = 0, to = sound.length) => Math.sqrt(sound.subarray(from, to).reduce((all, v) => all + v * v, 0) / (to - from));
const most = (sound) => sound.reduce((highest, value) => Math.max(highest, Math.abs(value)), 0);
const apart = (a, b) => a.map((value, i) => value - b[i]);

/** For every 50 ms but the first and the last (there the sound comes and goes): how loud it is, and the noise of the tape. */
function noiseOf(sound, back, rate) {
  const real = below(sound, rate);
  const noise = below(apart(back, sound), rate);
  const length = Math.round(rate / 20);
  const list = [];
  for (let from = length; from + 2 * length <= sound.length; from += length) {
    list.push({ at: from / rate, sound: dB(rms(real, from, from + length)), noise: dB(rms(noise, from, from + length)) });
  }
  return list;
}

/** By how many frames `back` comes later than `sound`, a fraction of one too: the shift that explains the most of what is apart. */
function delayOf(sound, back) {
  let up = 0;
  let down = 0;
  for (let n = 1000; n < sound.length - 1000; n++) {
    const slope = (sound[n + 1] - sound[n - 1]) / 2;
    up -= (back[n] - sound[n]) * slope;
    down += slope * slope;
  }
  return up / down;
}

// ------------------------------------------------------------- the tests

describe('tape: what goes in comes out, at its place', () => {
  // The rates that microphones and browsers have, and how many frames of each make one sample.
  const STEPS = { 8000: 1, 16000: 1, 22050: 1, 24000: 1, 32000: 1, 44100: 2, 48000: 2, 88200: 4, 96000: 4, 192000: 8 };
  const RATES = Object.keys(STEPS).map(Number);

  test('at every sample rate: at the frame it was at, to a hundredth of one, and nothing added that anybody hears', () => {
    for (const rate of RATES) {
      const sound = strings(rate, 1.2, [[60, 0.1, 0.3], [79, 0.4, 0.2], [91, 0.7, 0.2], [43, 0.8, 0.2]]);
      const frame = 7168; // where the first block of a browser may well be
      const back = soundOf(write(sound, { rate, frame }), frame, frame + sound.length);
      assert.equal(back.length, sound.length);
      assert.ok(Math.abs(delayOf(sound, back)) < 0.01, `${rate} Hz: ${delayOf(sound, back)} frames late`);
      const under = rate < 16000 ? 45 : 50; // on the telephone nobody counts
      for (const { at, sound: loud, noise } of noiseOf(sound, back, rate)) {
        assert.ok(noise < Math.max(loud - under, -100), `${rate} Hz, at ${at} s: the noise ${noise} dBFS, the sound ${loud}`);
      }
    }
  });

  test('a context at up to 44 kHz is written down as it is, one above that at 22 to 33 kHz; 25 kB a second at the usual rates', () => {
    for (const rate of RATES) {
      const chunks = write(room(3 * rate, 0.01), { rate });
      assert.deepEqual([...new Set(chunks.map((chunk) => chunk.step))], [STEPS[rate]]);
      const bytes = chunks.reduce((all, chunk) => all + chunk.data.length, 0) / 3;
      assert.ok(Math.abs(bytes - (rate / STEPS[rate]) * (33 / 32)) < 60, `${rate} Hz: ${bytes} bytes a second`);
      if (rate !== 32000) assert.ok(bytes <= 25000, `${rate} Hz: ${bytes} bytes a second`);
    }
  });

  test('the same chunks whatever the lengths of the blocks', () => {
    const sound = mix(strings(44100, 2.4, [[50, 0.2, 0.4], [74, 1.1, 0.2]]), room(105840, 0.001));
    const chunks = write(sound, { rate: 44100, frame: 441 });
    for (const blocks of [[128], [441], [4096], [1, 2, 3, 700, 5000], [sound.length]]) {
      assert.deepEqual(write(sound, { rate: 44100, frame: 441, blocks }), chunks, `blocks of ${blocks}`);
    }
  });

  test('a chunk: a second or so that begins where the last one ended, its own bytes, its highest value', () => {
    const sound = strings(48000, 3.5, [[60, 0.2, 0.3], [64, 1.3, 0.6], [67, 2.3, 0.1]]);
    const chunks = write(sound, { frame: 1000 });
    // It begins a millisecond late: the low-pass looks 64 frames back.
    assert.deepEqual(chunks.map(({ frame, step, count }) => [frame, step, count]), [
      [1064, 2, 24000], [49064, 2, 24000], [97064, 2, 24000], [145064, 2, 11936],
    ]);
    assert.equal(new Set(chunks.map((chunk) => chunk.data.buffer)).size, 4);
    for (const chunk of chunks) {
      assert.deepEqual(Object.keys(chunk).sort(), ['count', 'data', 'frame', 'peak', 'step']);
      assert.ok(chunk.data instanceof Uint8Array);
      assert.equal(chunk.data.byteLength, chunk.data.buffer.byteLength, 'the buffer holds nothing else: it is given away');
      const there = most(sound.slice(chunk.frame - 1000, chunk.frame - 1000 + chunk.count * chunk.step));
      assert.ok(Math.abs(chunk.peak - there) < 0.01 * there, `peak ${chunk.peak}, in the sound ${there}`);
    }
    // As the page gets them: copies, over a port.
    assert.deepEqual(soundOf(chunks.map((chunk) => structuredClone(chunk)), 0, 150000), soundOf(chunks, 0, 150000));
  });

  test('pieces that follow each other fit together to the bit, wherever they are cut', () => {
    const rate = 44100;
    const sound = mix(strings(rate, 3, [[48, 0.1, 0.4], [72, 1, 0.2], [55, 2, 0.3]]), room(3 * rate, 0.001));
    const chunks = [...write(sound, { rate }), ...write(sound, { rate, frame: sound.length + 700 })];
    const to = 2 * sound.length + 2000;
    const whole = soundOf(chunks, -300, to);
    const next = chance(3);
    for (let from = -300; from < to;) {
      const until = Math.min(to, from + 1 + Math.floor(next() ** 4 * 90000));
      assert.deepEqual(soundOf(chunks, from, until), whole.slice(from + 300, until + 300), `from ${from} to ${until}`);
      from = until;
    }
  });

  test('a piece needs no more than the chunks around it', () => {
    const chunks = write(strings(48000, 6, [[60, 0, 0.3], [64, 2, 0.3], [67, 4, 0.3]]));
    const all = soundOf(chunks, 2.5 * 48000, 3.5 * 48000);
    assert.deepEqual(soundOf(chunks.slice(1, 5), 2.5 * 48000, 3.5 * 48000), all);
  });
});

describe('tape: what stands on it', () => {
  // A second reader, after the words at the top of tape.js. Where the two do not agree any more, recordings that were stored
  // earlier are spoilt.
  test('the bytes mean what they have always meant', () => {
    const next = chance(11);
    const data = Uint8Array.from({ length: 8 + 64 * 33 }, () => next() * 256);
    const view = new DataView(data.buffer);
    view.setInt32(0, -123456, true);
    view.setInt32(4, 234567, true);
    let [last, before] = [-123456, 234567];
    const samples = [];
    for (let at = 8; at < data.length; at += 33) {
      const unit = Math.round(2 ** ((data[at] & 63) / 4));
      for (let i = 1; i <= 32; i++) {
        const guess = [0, last, 2 * last - before, last - before][data[at] >> 6];
        [last, before] = [guess + view.getInt8(at + i) * unit, last];
        samples.push(Math.fround(last / 2 ** 22));
      }
    }
    const chunk = { frame: 1000, step: 1, count: samples.length, peak: 1, data };
    // (The first and the last 256 samples come and go.)
    assert.deepEqual([...soundOf([chunk], 1256, 1000 + samples.length - 256)], samples.slice(256, -256));
  });
});

describe('tape: holes, starts and ends', () => {
  const TONE = sines(48000, 4, [[220, 0.5]]);
  // How sharply a sound bends from one frame to the next. A click does so far more than a tone.
  const bend = (sound) => most(sound.map((value, i) => (i > 1 ? value - 2 * sound[i - 1] + sound[i - 2] : 0)));
  const silent = (sound) => assert.equal(most(sound), 0, 'silence');
  const frames = (chunks) => chunks.map(({ frame, count, step }) => [frame, frame + count * step]);

  test('nothing is heard where one chunk ends and the next begins', () => {
    const back = soundOf(write(TONE), 600, TONE.length - 600);
    assert.ok(bend(back) < 1.05 * bend(TONE), `${bend(back)}, and the tone alone ${bend(TONE)}`);
  });

  test('a hole ends a chunk and begins another. In it there is silence, around it all is at its place, and nothing clicks', () => {
    for (const hole of [128, 1024, 15000]) {
      const gone = 70 * 1024;
      const again = gone + hole;
      const over = again + 60 * 1024;
      const chunks = write(TONE, { stretches: [[0, gone], [again, over]] });
      assert.deepEqual(frames(chunks), [
        [64, 48064], [48064, gone - 64], [again + 64, again + 48064], [again + 48064, over - 64],
      ]);
      const back = soundOf(chunks, 0, 170000);
      silent(back.slice(gone, again));
      silent(back.slice(over));
      assert.ok(bend(back) < 1.05 * bend(TONE), `it clicks: ${bend(back)}, and the tone alone ${bend(TONE)}`);
      // Some 10 ms from the edges it is what it was.
      for (const [from, to] of [[600, gone - 600], [again + 600, over - 600]]) {
        assert.ok(most(apart(back.slice(from, to), TONE.slice(from, to))) < 0.0001);
      }
    }
  });

  test('sound that begins and ends in the middle of a loud tone does not click either, and nothing comes before or after it', () => {
    for (const rate of [16000, 48000, 96000]) {
      const tone = sines(rate, 1, [[220, 0.5]]);
      const back = soundOf(write(tone, { rate, frame: 5000 }), 0, tone.length + 10000);
      assert.ok(bend(back) < 1.05 * bend(tone), `${rate} Hz: ${bend(back)}, and the tone alone ${bend(tone)}`);
      silent(back.slice(0, 5000));
      silent(back.slice(5000 + tone.length));
    }
  });

  test('a block from the past begins another chunk, there', () => {
    const chunks = write(TONE, { stretches: [[0, 20480], [10240, 30720]] });
    assert.deepEqual(frames(chunks), [[64, 20416], [10304, 30656]]);
    assert.ok(bend(soundOf(chunks, 0, 40000)) < 2.1 * bend(TONE), 'where the two lie over each other they add up, and nothing clicks');
  });

  test('end() gives out what is begun, once. What comes after it begins anew, also when it is the very next sound', () => {
    const chunks = [];
    const tape = createTapeWriter({ sampleRate: 48000, post: (chunk) => chunks.push(chunk) });
    tape.end();
    tape.block(100, new Float32Array(0));
    tape.end();
    tape.block(100, TONE.slice(0, 100));
    tape.end();
    assert.equal(chunks.length, 0, 'nothing there yet that could be read');
    tape.block(100, TONE.slice(100, 30100));
    assert.equal(chunks.length, 0, 'begun, and not full');
    tape.end();
    tape.end();
    assert.deepEqual(frames(chunks), [[164, 30036]]);
    tape.block(30100, TONE.slice(30100, 60100));
    tape.end();
    assert.deepEqual(frames(chunks), [[164, 30036], [30164, 60036]]);
    const back = soundOf(chunks, 0, 70000);
    assert.ok(bend(back) < 1.05 * bend(TONE), `it clicks: ${bend(back)}`);
  });

  test('a chunk that is full when the sound ends leaves no empty one behind', () => {
    assert.deepEqual(write(TONE.slice(0, 96128)).map((chunk) => chunk.count), [24000, 24000]);
  });

  test('silence where there is no chunk', () => {
    assert.deepEqual(soundOf([], 1000, 1500), new Float32Array(500));
    const chunks = write(TONE.slice(0, 48000), { frame: 100000 });
    silent(soundOf(chunks, 0, 90000));
    silent(soundOf(chunks, 150000, 190000));
    assert.equal(soundOf(chunks, 110000, 110000).length, 0);
  });
});

describe('tape: good enough that nobody hears it', () => {
  /** In every 50 ms the noise of the tape is 50 dB under the sound, or well under the noise of the room (`quiet`, dBFS). */
  function check(sound, rate, quiet) {
    const list = noiseOf(sound, soundOf(write(sound, { rate }), 0, sound.length), rate);
    for (const { at, sound: loud, noise } of list) {
      assert.ok(noise < Math.max(loud - 50, quiet - 10), `${rate} Hz, ${at.toFixed(2)} s: the noise ${noise}, the sound ${loud}`);
    }
    return list;
  }

  test('loud and soft, chords and single keys, and the last one dying away in the noise of the room', () => {
    const strikes = [
      [36, 0.1, 0.35, 1.2], [60, 0.1, 0.2, 0.5], [64, 0.1, 0.2, 0.5], [76, 0.5, 0.3, 0.8], [88, 0.8, 0.2, 1.2], [100, 1, 0.25, 1.2],
      [48, 1.4, 0.01, 1.8], [84, 1.8, 0.01, 2],
    ];
    for (const rate of [48000, 44100, 16000]) {
      const list = check(mix(strings(rate, 3, strikes), room(3 * rate, level(-72))), rate, -72);
      assert.ok(list[1].sound > -20 && list[list.length - 1].sound < -70, 'it was loud and is quiet');
    }
  });

  test('a quiet recording is written down as well as a loud one: peaks of -45 dBFS, the room at -90', () => {
    const played = strings(48000, 2.5, [[40, 0.1, 1, 1.4], [67, 0.4, 1, 0.9], [79, 0.9, 0.5, 1.2], [55, 1.4, 0.1]]);
    const loudest = most(played);
    check(mix(played.map((value) => (value / loudest) * level(-45)), room(120000, level(-90))), 48000, -90);
  });

  test('every key, from the lowest to the highest', () => {
    const strikes = Array.from({ length: 88 }, (_, i) => [21 + i, 0.05 + i * 0.05, 0.15, 0.1 + i * 0.05]);
    for (const rate of [48000, 44100]) check(mix(strings(rate, 4.6, strikes), room(4.6 * rate, level(-100))), rate, -100);
  });

  test('what lies too high for the tape is left out, and does not come back as another tone', () => {
    for (const [rate, hertz] of [[48000, 14500], [48000, 20000], [44100, 14000], [96000, 40000]]) {
      const back = soundOf(write(sines(rate, 0.5, [[hertz, 0.5]]), { rate }), 0, rate / 2);
      assert.ok(dB(most(back)) < -70, `${hertz} Hz at ${rate}: ${dB(most(back))} dBFS`);
    }
  });

  test('what lies below 10 kHz comes back as loud as it was', () => {
    for (const rate of [44100, 48000, 96000]) {
      for (const hertz of [30, 1000, 5000, 9900]) {
        const sound = sines(rate, 0.5, [[hertz, 0.25]]);
        const back = soundOf(write(sound, { rate }), 0, sound.length);
        const change = dB(rms(back, rate / 10, rate * 0.4)) - dB(rms(sound, rate / 10, rate * 0.4));
        assert.ok(Math.abs(change) < 0.05, `${hertz} Hz at ${rate}: ${change} dB`);
      }
    }
  });

  test('exact zeros stay exact zeros: a dead microphone makes no sound', () => {
    const sound = new Float32Array(96200);
    sound.set(sines(48000, 0.5, [[300, 0.3]])); // what was before them does not ring on
    const chunks = write(sound);
    assert.equal(most(soundOf(chunks, 24200, 96200)), 0);
    assert.equal(chunks[1].peak, 0);
  });

  test('sound cut off at full scale, and what is no sound at all, spoil nothing after them', () => {
    const sound = sines(48000, 2, [[330, 0.2]]);
    for (let n = 24000; n < 36000; n++) sound[n] = n % 200 < 100 ? 1 : -1; // as hard as it gets
    for (let n = 60000; n < 60010; n++) sound[n] = [NaN, Infinity, -Infinity, 1e30, -1e30][n % 5];
    const chunks = write(sound);
    assert.deepEqual(chunks.map((chunk) => chunk.peak), [1, 1]);
    const back = soundOf(chunks, 0, sound.length);
    assert.ok(back.every((value) => Math.abs(value) < 2), 'nothing beyond what a sound can be');
    // Whatever the low-pass can see of it, there and back, and the rest of a block lie within 200 frames.
    for (const [from, to] of [[600, 23800], [36200, 59800], [60210, 95400]]) {
      assert.ok(most(apart(back.slice(from, to), sound.slice(from, to))) < 0.0001, `from ${from}`);
    }
    // The low-pass rounds the edges of the hard part. Halfway between two of them it is what it was.
    for (let n = 24050; n < 36000; n += 100) assert.ok(Math.abs(back[n] - sound[n]) < 0.03, `at ${n}: ${back[n]}`);
  });
});

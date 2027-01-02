// Tests for replay.js: made-up takes, played on a stand-in for the audio context that keeps every buffer, and the synth replaced
// by a list of what it is told. Run them with `node --test piano/tests/replay.test.mjs`.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createReplay } from '../replay.js';
import { createTapeWriter } from '../tape.js';
import { FakeAudioContext } from './fake-audio.mjs';
import { createPlayer } from './fixtures/player.js';

const RATE = 48000;
const FRAME = 1 / 60; // s between two animation frames

const near = (value, wanted, within = 1e-6, what = '') => {
  assert.ok(Math.abs(value - wanted) <= within, `${what} ${value} is not ${wanted} (within ${within})`);
};
const decibels = (value) => 20 * Math.log10(value);
const peakOf = (samples) => samples.reduce((most, value) => Math.max(most, Math.abs(value)), 0);

// A piano, made up: a tone with a few partials that dies away, of any of twelve pitches.
const tones = [];
function toneOf(k) {
  tones[k] ??= Float32Array.from({ length: 2.5 * RATE }, (_, i) => {
    const t = i / RATE;
    const loudness = 0.5 * Math.min(1, t / 0.004) * Math.exp(-t / 0.5);
    const phase = 2 * Math.PI * 220 * 2 ** (k / 12) * t;
    return loudness * (Math.sin(phase) + Math.sin(2 * phase) / 2 + Math.sin(3 * phase) / 3 + Math.sin(4 * phase) / 4);
  });
  return tones[k];
}

// Each tone sounds until it dies away, or its key comes up after so many seconds. The room is never quite still.
function soundOfStrikes(strikes, seconds, { level, held }) {
  const samples = Float32Array.from({ length: Math.ceil(seconds * RATE) }, (_, i) => 1e-5 * Math.sin(i * i));
  strikes.forEach((time, k) => {
    const from = Math.round(time * RATE);
    const tone = toneOf((k * 7) % 12);
    for (let i = 0; i < tone.length && from + i < samples.length; i++) {
      samples[from + i] += level * tone[i] * Math.exp(-Math.max(0, i / RATE - held) / 0.02);
    }
  });
  return samples;
}

// Somebody has played by microphone: `plan` tells it as the player of the fixture is told. The sound begins at 100 s. At each of
// `knocks`, seconds later than that, something falls on the lid for a tenth of a second.
function recorded(plan, { level = 0.03, held = Infinity, knocks = [] } = {}) {
  const player = createPlayer({ input: 'mic', count: 400 }).play();
  plan(player);
  player.pause();
  const sound = soundOfStrikes(player.struck.map(({ time }) => time - 100), player.now - 100, { level, held });
  for (const time of knocks) {
    for (let i = 0; i < RATE / 10; i++) sound[Math.round(time * RATE) + i] += 0.9 * Math.sin(i / 25) * Math.sin((Math.PI * 10 * i) / RATE);
  }
  const writer = createTapeWriter({ sampleRate: RATE, post: player.takes.sound });
  for (const { from, to } of player.played) {
    const [first, end] = [from, to].map((time) => Math.round((time - 100) * RATE));
    for (let at = first; at < end; at += 1024) writer.block(100 * RATE + at, sound.slice(at, Math.min(end, at + 1024)));
    writer.end();
  }
  return { sound, take: player.read() };
}

function createDeck(take, { now = 500, latency = 0 } = {}) {
  const audio = new FakeAudioContext();
  audio.currentTime = now;
  audio.outputLatency = latency;
  const told = []; // what the synth was told
  const tell = (name) => (...args) => told.push([name, ...args]);
  const synth = { noteOn: tell('on'), noteOff: tell('off'), pedal: tell('pedal'), allOff: () => told.push(['silence', audio.currentTime]) };
  const replay = createReplay({ take, audio, synth });
  const deck = {
    audio,
    told,
    replay,
    // Lets time go by, a frame at a time, and returns what the replay said at the last one.
    run(seconds) {
      let last = null;
      for (const end = audio.currentTime + seconds; audio.currentTime < end - 1e-9; ) {
        audio.advance(Math.min(FRAME, end - audio.currentTime));
        last = replay.pump(audio.currentTime);
      }
      return last;
    },
    get sources() {
      return audio.nodes.filter((node) => node.kind === 'buffer');
    },
  };
  return deck;
}

// What of the sound that was made ought to come out, but for the gain and the ways down and up where something is left out.
function wanted(take, sound) {
  const parts = take.stretches.map(({ from, to }) => sound.slice(Math.round((from - 100) * RATE), Math.round((to - 100) * RATE)));
  const all = new Float32Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

describe('the sound of the microphone', () => {
  test('it is that of then, without the waits, to the sample', () => {
    const { take, sound } = recorded((player) => {
      player.strike(1).strike(0.5).strike(6).strike(0.3).wait(1.5).pause().wait(2).play().strike(0.4).strike(1.7).wait(1.2);
    });
    assert.equal(take.stretches.length, 3);
    const deck = createDeck(take);
    deck.replay.play(0, 500);
    const { at, ended } = deck.run(take.seconds + 0.1);
    assert.deepEqual([at, ended, deck.replay.playing], [take.seconds, false, false]);
    const was = wanted(take, sound);
    const out = deck.audio.render(500.06, 500.06 + take.seconds);
    // The gain is what the two have in common
    let [both, one, other] = [0, 0, 0];
    for (let i = 0; i < out.length; i++) {
      both += out[i] * was[i];
      one += was[i] ** 2;
      other += out[i] ** 2;
    }
    assert.ok(both / Math.sqrt(one * other) > 0.9995, `they go together by ${both / Math.sqrt(one * other)}`);
    const gain = both / one;
    const cuts = take.stretches.flatMap(({ at: begin }) => [begin, begin]).concat(take.seconds);
    let worst = 0;
    for (let i = 0; i < out.length; i++) {
      if (cuts.some((cut) => Math.abs(i / RATE - cut) < 0.021)) continue;
      worst = Math.max(worst, Math.abs(out[i] - gain * was[i]));
    }
    assert.ok(worst < 0.01, `never further off than a hundredth of full scale: ${worst}`);
  });

  test('it goes out in pieces of about a second, a little ahead, each begun where the one before it ends', () => {
    const { take } = recorded((player) => {
      for (let i = 0; i < 12; i++) player.strike(0.9);
      player.strike(9).wait(0.5);
    });
    const deck = createDeck(take);
    deck.replay.play(0, 500);
    let ahead = 0;
    while (deck.replay.playing) {
      deck.run(FRAME);
      const last = deck.sources[deck.sources.length - 1];
      ahead = Math.max(ahead, last.startTime - deck.audio.currentTime);
    }
    assert.ok(ahead <= 0.4 + 1e-9, `handed over ${ahead} s ahead`);
    let end = Math.round(500.06 * RATE);
    for (const source of deck.sources) {
      near(source.startTime * RATE, end, 1e-6);
      assert.equal(source.offset, 0);
      end += source.buffer.length;
    }
    near(end / RATE, 500.06 + take.seconds, 1.5 / RATE);
    const lengths = deck.sources.map((source) => source.buffer.length / RATE);
    assert.ok(Math.max(...lengths) <= 1.5 && lengths.filter((length) => length < 0.5).length === 0, lengths.join());
  });

  test('where something was left out it goes down and comes up again within 20 ms, and so it begins and ends', () => {
    const { take } = recorded((player) => player.strike(1).strike(5).wait(1));
    const deck = createDeck(take);
    deck.replay.play(0, 500);
    deck.run(take.seconds + 0.2);
    const out = deck.audio.render(500.06, 500.06 + take.seconds);
    const around = (time, seconds) => peakOf(out.slice(Math.round((time - seconds) * RATE), Math.round((time + seconds) * RATE)));
    const cut = take.stretches[1].at;
    assert.ok(around(cut, 0.0005) < 0.05 * around(cut, 0.03), 'silence in the middle');
    assert.ok(Math.abs(out[0]) < 1e-3 && Math.abs(out[out.length - 1]) < 1e-3);
  });

  // How loud a take gets that was played so loud, somewhere between two of its seconds.
  function loudestOf(level, { strikes = 12, held, rest = 0, from = 0, to = 6, knocks } = {}) {
    const { take } = recorded((player) => {
      for (let i = 0; i < strikes; i++) player.strike(0.5);
      player.wait(rest);
    }, { level, held, knocks });
    const deck = createDeck(take);
    deck.replay.play(from, 500);
    deck.run(to - from);
    return peakOf(deck.audio.render(500, 500 + to - from));
  }

  test('one gain brings the loudest moments to -4 dBFS, but it is no more than 36 dB', () => {
    near(decibels(loudestOf(0.05)), -4, 0.3);
    near(decibels(loudestOf(0.7)), -4, 0.3, 'and one that is too loud down:');
    const [faint, twice] = [loudestOf(0.0005), loudestOf(0.001)];
    near(twice / faint, 2, 0.05, 'beyond that what is faint stays faint:');
    near(decibels(faint / (0.0005 * loudestOf(1) / 10 ** (-4 / 20))), 36, 1.5);
  });

  test('a knock or two do not keep all the rest low, and are bent where they would clip', () => {
    // Of hundreds of moments the loudest hundredth is left aside, whatever it is; of a dozen up to three, if they are knocks.
    const strikes = 240;
    const much = loudestOf(0.03, { strikes, knocks: [21.2], from: 10, to: 15 });
    near(decibels(much), -4, 1.5);
    const knock = loudestOf(0.03, { strikes, knocks: [21.2], from: 19, to: 23 });
    assert.ok(knock > 0.95 && knock <= Math.fround(0.98), `${knock}`);
    near(decibels(loudestOf(0.03, { knocks: [5.2], to: 4 })), -4, 1.5, 'one of a dozen:');
    near(decibels(loudestOf(0.03, { knocks: [1.7, 3.1, 5.2], to: 1.5 })), -4, 1.5, 'three:');
    near(decibels(loudestOf(0.03, { knocks: [5.2, 5.4], to: 4 })), -4, 1.5, 'one that is two:');
    assert.ok(decibels(loudestOf(0.03, { knocks: [0.8, 1.7, 3.1, 5.2], to: 0.7 })) < -20, 'who knocks again and again is heard knocking');
  });

  test('whoever plays but a short chord or two hears them as loud, and not the room in their place', () => {
    for (const strikes of [1, 2, 3]) {
      for (const held of [0.03, 0.08, 0.2]) {
        near(decibels(loudestOf(0.03, { strikes, held, rest: 2 })), -4, 1.5, `${strikes} held for ${held} s:`);
      }
    }
  });

  test('a pause is silence within 20 ms and without a click; going on takes it up where it was heard', () => {
    const { take } = recorded((player) => {
      for (let i = 0; i < 8; i++) player.strike(0.5);
    });
    const deck = createDeck(take);
    deck.replay.play(0, 500);
    const { at } = deck.run(1.6);
    const paused = deck.audio.currentTime;
    deck.replay.pause(paused);
    assert.deepEqual([deck.replay.playing, deck.replay.position], [false, at]);
    deck.replay.pause(paused + 1); // once more: it stands already
    assert.deepEqual(deck.replay.pump(paused + 1), { at, ended: false });
    const steepest = (samples) => samples.reduce((most, value, i) => Math.max(most, i ? Math.abs(value - samples[i - 1]) : 0), 0);
    assert.equal(peakOf(deck.audio.render(paused + 0.02, paused + 3)), 0);
    const before = deck.audio.render(paused - 0.2, paused);
    assert.ok(steepest(deck.audio.render(paused - 0.001, paused + 0.03)) <= 1.2 * steepest(before), 'no step in it');
    assert.ok(peakOf(deck.audio.render(paused, paused + 0.004)) > 0.5 * peakOf(before.slice(-480)), 'and it was sounding');
    deck.audio.advance(0.03);
    assert.ok(deck.sources.every((node) => node.disconnected), 'what was still to be heard has been stopped, and nothing is left behind');
    assert.ok(deck.sources.some((node) => node.stopTime === Infinity), 'what had been heard was let go of before');

    deck.replay.play(deck.replay.position, deck.audio.currentTime);
    assert.equal(deck.replay.pump(deck.audio.currentTime).at, at, 'until it is heard the page stays');
    near(deck.run(0.5).at, at + 0.44, 1e-6);
  });

  test('a pause is as soft where the page was held up after it had read the clock', () => {
    const { take } = recorded((player) => {
      for (let i = 0; i < 8; i++) player.strike(0.5);
    });
    const deck = createDeck(take);
    deck.replay.play(0, 500);
    deck.run(1.6);
    const read = deck.audio.currentTime;
    deck.audio.advance(0.05);
    deck.replay.pause(read);
    const steepest = (samples) => samples.reduce((most, value, i) => Math.max(most, i ? Math.abs(value - samples[i - 1]) : 0), 0);
    assert.ok(steepest(deck.audio.render(read + 0.045, read + 0.08)) <= 1.2 * steepest(deck.audio.render(read - 0.2, read)), 'no step in it');
    assert.equal(peakOf(deck.audio.render(read + 0.05 + 0.02, read + 3)), 0);
  });

  test('a place gone to is heard within 60 ms, and what was heard before is silent by then', () => {
    const { take } = recorded((player) => {
      for (let i = 0; i < 12; i++) player.strike(0.5);
    });
    const deck = createDeck(take);
    deck.replay.play(0, 500);
    deck.run(1);
    const now = deck.audio.currentTime;
    deck.replay.seek(4, now);
    assert.equal(deck.replay.playing, true);
    assert.equal(peakOf(deck.audio.render(now + 0.02, now + 0.06)), 0);
    near(deck.run(1).at, 4 + 1 - 0.06, 1e-6);
    // From there on it is what it would have been
    const straight = createDeck(take);
    straight.replay.play(0, 500);
    straight.run(6);
    const begun = Math.ceil((now + 0.06) * RATE) / RATE;
    const [a, b] = [deck.audio.render(begun + 0.1, begun + 0.8), straight.audio.render(504.16, 504.86)];
    assert.ok(a.every((value, i) => Math.abs(value - b[i]) < 1e-4));
    // While it is paused only the place is another.
    deck.replay.pause(deck.audio.currentTime);
    const pieces = deck.sources.length;
    deck.replay.seek(2, deck.audio.currentTime);
    assert.deepEqual([deck.replay.playing, deck.replay.position, deck.sources.length], [false, 2, pieces]);
    deck.replay.seek(1e9, deck.audio.currentTime);
    assert.equal(deck.replay.position, take.seconds);
    deck.replay.seek(NaN, deck.audio.currentTime);
    assert.equal(deck.replay.position, 0);
  });

  test('the page shows what is being heard: the delay of the output is taken off', () => {
    const { take } = recorded((player) => {
      for (let i = 0; i < 8; i++) player.strike(0.5);
    });
    const deck = createDeck(take, { latency: 0.15 });
    deck.replay.play(1, 500);
    assert.equal(deck.run(0.2).at, 1);
    near(deck.run(1).at, 1 + 1.2 - 0.06 - 0.15, 1e-6);
    // The browser may think of another one at any time: nothing jumps back.
    deck.audio.outputLatency = 0.4;
    near(deck.run(0.1).at, 1 + 1.2 - 0.06 - 0.15, 1e-6);
    near(deck.run(0.9).at, 1 + 2.2 - 0.06 - 0.4, 1e-6);
    // Where the output does not say, the context's own delay counts; where neither does, none.
    Object.assign(deck.audio, { outputLatency: undefined, baseLatency: 0.05 });
    near(deck.run(0.5).at, 1 + 2.7 - 0.06 - 0.05, 1e-6);
    delete deck.audio.baseLatency;
    near(deck.run(0.1).at, 1 + 2.8 - 0.06, 1e-6);
  });

  test('it ends once, when the last of it has been heard, and can be played again', () => {
    const { take } = recorded((player) => player.strike(1).strike(1).wait(0.5));
    const deck = createDeck(take, { latency: 0.1 });
    deck.replay.play(0, 500);
    assert.equal(deck.run(0.06 + 0.1 + take.seconds - 0.05).ended, false);
    const ends = [];
    for (let i = 0; i < 10; i++) ends.push(deck.run(FRAME));
    assert.equal(ends.filter(({ ended }) => ended).length, 1);
    assert.deepEqual([ends[9], deck.replay.position, deck.replay.playing], [{ at: take.seconds, ended: false }, take.seconds, false]);
    deck.replay.play(0, deck.audio.currentTime);
    assert.ok(deck.run(1).at > 0.5);
    // From its very end there is nothing to hear.
    const pieces = deck.sources.length;
    deck.replay.play(take.seconds, deck.audio.currentTime);
    assert.deepEqual([deck.replay.pump(deck.audio.currentTime + 0.2), deck.sources.length], [{ at: take.seconds, ended: true }, pieces]);
  });

  test('a page that was held up goes on where the clock is, and what is over is not made up for', () => {
    const { take } = recorded((player) => {
      for (let i = 0; i < 12; i++) player.strike(0.5);
    });
    const deck = createDeck(take);
    deck.replay.play(0, 500);
    deck.run(1);
    deck.audio.advance(2.3); // no frame
    near(deck.run(1.5).at, 4.8 - 0.06, 1e-6);
    const straight = createDeck(take);
    straight.replay.play(0, 500);
    straight.run(5);
    const [a, b] = [deck, straight].map(({ audio }) => audio.render(503.5, 504.8));
    assert.ok(peakOf(a) > 0.1 && a.every((value, i) => Math.abs(value - b[i]) < 1e-4));
  });

  test('making a piece takes a moment, which on a slow machine is long: none begins too late, and they join all the same', () => {
    const { take } = recorded((player) => {
      for (let i = 0; i < 12; i++) player.strike(0.5);
    });
    const [slow, quick] = [createDeck(take), createDeck(take)];
    slow.audio.createBuffer = (...about) => {
      slow.audio.advance(0.125);
      return new FakeAudioContext().createBuffer(...about);
    };
    for (const { replay } of [slow, quick]) replay.play(0, 500);
    slow.run(4);
    quick.run(4);
    // It begins as much later as the first of them took.
    const [a, b] = [slow.audio.render(500.125, 504.125), quick.audio.render(500, 504)];
    assert.ok(peakOf(b) > 0.1 && a.every((value, i) => Math.abs(value - b[i]) < 1e-4));
  });

  test('recorded in a context of another rate it is the same sound at the same moments', () => {
    const { take } = recorded((player) => {
      for (let i = 0; i < 6; i++) player.strike(0.5);
      player.strike(5).wait(1);
    });
    const [other, same] = [createDeck(take), createDeck(take)];
    other.audio.sampleRate = 44100;
    const [a, b] = [other, same].map(({ replay, run, audio }) => {
      replay.play(0, 500);
      assert.equal(run(0.06 + take.seconds + FRAME).at, take.seconds);
      const buffers = audio.nodes.filter(({ kind }) => kind === 'buffer');
      return buffers.map(({ startTime, buffer }) => [startTime, buffer.length, buffer.sampleRate]);
    });
    assert.ok(a.length > 3 && a.every(([, , rate]) => rate === RATE));
    assert.deepEqual(a, b);
    const { startTime, buffer } = other.sources.at(-1);
    near(startTime + buffer.length / RATE, 500.06 + take.seconds, 1e-4, 'it lasts as long as it says:');
  });

  test('stopped, it is silent for good', () => {
    const { take } = recorded((player) => player.strike(1).strike(1).wait(1));
    const deck = createDeck(take);
    deck.replay.stop(); // nothing plays
    deck.replay.play(0, 500);
    deck.run(1);
    deck.replay.stop();
    assert.equal(peakOf(deck.audio.render(deck.audio.currentTime + 0.02, deck.audio.currentTime + 5)), 0);
    assert.equal(deck.replay.playing, false);
    assert.equal(deck.told.length, 0, 'the synth has had nothing to do with it');
  });
});

describe('the keys of an exact input', () => {
  // Three chords with the pedal under the first two, one of them held over a long wait.
  function played() {
    const player = createPlayer({ input: 'midi', late: 0 }).play();
    const { takes } = player;
    const chord = (seconds, keys, length) => {
      player.wait(seconds);
      keys.forEach((midi, i) => takes.key(player.now, midi, 0.5 + i / 10, true));
      player.strike();
      player.wait(length);
      for (const midi of keys) takes.key(player.now, midi, 0, false);
    };
    chord(1, [48, 60], 0.5);
    takes.pedal(player.now, true);
    chord(0.5, [50, 62], 0.4);
    takes.pedal(player.wait(0.4).now, false);
    chord(6, [52, 64], 0.5);
    return player.wait(0.5).pause().read();
  }
  const short = (value) => (typeof value === 'number' ? +value.toFixed(3) : value);
  const times = (told) => told.map((call) => call.map(short).join(' '));

  test('they are struck and let go as they were, on the clock without the waits, with the pedal', () => {
    const take = played();
    const deck = createDeck(take);
    deck.replay.play(0, 500);
    deck.run(take.seconds + 0.2);
    const at = (time) => +(500.06 + time).toFixed(3);
    assert.deepEqual(times(deck.told), [
      `pedal false ${at(0)}`, // wherever it is now
      `on 48 0.5 ${at(0.8)}`, `on 60 0.6 ${at(0.8)}`, `off 48 ${at(1.3)}`, `off 60 ${at(1.3)}`, `pedal true ${at(1.3)}`,
      `on 50 0.5 ${at(1.8)}`, `on 62 0.6 ${at(1.8)}`, `off 50 ${at(2.2)}`, `off 62 ${at(2.2)}`, `pedal false ${at(2.6)}`,
      `on 52 0.5 ${at(3.8)}`, `on 64 0.6 ${at(3.8)}`, `off 52 ${at(4.3)}`, `off 64 ${at(4.3)}`,
    ]);
    assert.equal(deck.audio.nodes.length, 1, 'no node but the destination: there is no sound to play');
  });

  test('from the middle: what was struck before is not struck again, and the pedal is where it was', () => {
    const deck = createDeck(played());
    deck.replay.play(1.5, 500);
    deck.run(0.6);
    assert.deepEqual(times(deck.told).slice(0, 2), ['pedal true 500.06', 'on 50 0.5 500.36']);
    deck.told.length = 0;
    deck.replay.seek(1, deck.audio.currentTime);
    assert.deepEqual(times(deck.told).slice(0, 3), ['silence 500.6', 'pedal false 500.66', 'off 48 500.96'], 'silenced first; it is up there');
  });

  test('they are handed over a little ahead, and a pause takes them back', () => {
    const deck = createDeck(played());
    deck.replay.play(0, 500);
    deck.run(0.45);
    assert.deepEqual(times(deck.told), ['pedal false 500.06']);
    deck.run(0.05);
    assert.equal(deck.told.length, 3, '0.36 s before they are due');
    deck.replay.pause(deck.audio.currentTime);
    assert.equal(deck.told[3][0], 'silence');
    deck.run(3);
    assert.equal(deck.told.length, 4);
    deck.replay.play(deck.replay.position, deck.audio.currentTime);
    deck.run(0.5);
    assert.deepEqual(times(deck.told).slice(4), ['pedal false 503.56', 'on 48 0.5 503.92', 'on 60 0.6 503.92']);
  });

  test('the sound of the microphone leaves the synth alone', () => {
    const deck = createDeck(recorded((player) => player.strike(1).wait(1)).take);
    deck.replay.play(0, 500);
    deck.run(0.5);
    deck.replay.seek(1, deck.audio.currentTime);
    deck.replay.pause(deck.audio.currentTime);
    assert.deepEqual(deck.told, []);
  });
});

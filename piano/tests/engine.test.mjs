// The note detector: what it promises to the app, and that it still hears. node --test piano/tests/engine.test.mjs
//
// Everything here is played on a piano made in this file: stiff strings (partials a little above the multiples of the first),
// each falling fast and then slowly, two strings a key that are not quite in tune, the knock of the hammer, a little of a room and
// its noise. The promises are kept or broken on such tones just as on real ones. How well real pianos are heard in real rooms these
// tests cannot say; the last ones only make sure that a change which ruins the hearing does not pass unseen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChart } from '../chart.js';
import { createEngine } from '../engine.js';
import { createSession } from '../session.js';

const FS = 48000;

// The detector catches what fails inside it, reports it here and goes on. In a test that must not pass unseen.
console.error = (error) => {
  throw error;
};

// ------------------------------------------------------------------------------------------------ the piano

function randomFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Adds a sine of `step` radians a sample to `out`; its level follows `loud(sample)`, in straight lines from every 40th to the next. */
function ring(out, step, phase, loud) {
  const turn = 2 * Math.cos(step);
  let [last, before] = [Math.sin(phase - step), Math.sin(phase - 2 * step)];
  for (let i = 0, level = loud(0); i < out.length; i += 40) {
    const slope = (loud(i + 40) - level) / 40;
    for (let j = i; j < Math.min(out.length, i + 40); j++) {
      const now = turn * last - before;
      before = last;
      last = now;
      out[j] += level * now;
      level += slope;
    }
  }
}

const NOTE_SECONDS = 2.6; // how long a key sounds at most
const notes = new Map();
/**
 * The first `seconds` or more of the sound of a key that is struck once: `piano` draws the levels of its partials, `cents` is how far the
 * instrument is off.
 */
function note(midi, seconds, { fs = FS, piano = 1, cents = 0 }) {
  const name = [midi, fs, piano, cents].join();
  const length = Math.round(Math.min(NOTE_SECONDS, seconds) * fs);
  if (notes.get(name)?.length >= length) return notes.get(name);
  const random = randomFrom(piano * 1000 + midi);
  const out = new Float64Array(length);
  const f1 = 440 * 2 ** ((midi - 69 + cents / 100) / 12);
  const stiff = 1.2e-4 * Math.exp(0.0885 * Math.max(0, midi - 48)) * (0.7 + 0.6 * randomFrom(piano)());
  // (the higher the key, the faster its partials fall off; the lowest ones have hardly a first one)
  const dark = 0.8 + 0.4 * randomFrom(piano + 50)() + Math.max(0, midi - 45) / 30;
  for (const string of [0, 0.3 + 0.9 * random()]) {
    for (let n = 1; n <= 14; n++) {
      const f = n * f1 * Math.sqrt((1 + stiff * n * n) / (1 + stiff)) * 2 ** (string / 1200);
      if (f > Math.min(7500, 0.45 * fs)) break;
      const level = (string ? 0.35 : 0.65) * n ** -dark * (0.5 + random()) * (n === 1 ? Math.min(1, 2 ** ((midi - 45) / 6)) : 1);
      const rings = 2.2 * 2 ** ((60 - midi) / 24) / (1 + 0.25 * n);
      const loud = (t) => level * Math.min(1, t / 0.0025) * (0.6 * Math.exp((-6 * t) / rings) + 0.4 * Math.exp((-0.8 * t) / rings));
      ring(out, (2 * Math.PI * f) / fs, 2 * Math.PI * random(), (i) => loud(i / fs));
    }
  }
  // (the hammer: a knock of the board, and some noise)
  for (let i = 0; i < 0.05 * fs; i++) {
    const t = i / fs;
    out[i] += 0.12 * Math.exp(-t / 0.012) * Math.sin(2 * Math.PI * 115 * t) + 0.25 * Math.exp(-t / 0.003) * (2 * random() - 1);
  }
  notes.set(name, out);
  return out;
}

/**
 * A recording of `strikes`, each { midi, time, hold = 0.5, level = 0.1 }: `noise` is the level of the room at rest, `room` how much
 * of the sound comes back from its walls.
 */
function record(strikes, seconds, { fs = FS, piano = 1, cents = 0, noise = 2e-4, room = 0.25, seed = 1 } = {}) {
  const random = randomFrom(seed);
  const audio = new Float32Array(Math.round(seconds * fs));
  for (const { midi, time, hold = 0.5, level = 0.1 } of strikes) {
    const sound = note(midi, hold + 0.25, { fs, piano, cents });
    const [from, damp] = [Math.round(time * fs), Math.round(hold * fs)];
    const fall = Math.exp(-1 / (0.035 * fs));
    let gain = level;
    for (let i = 0; i < sound.length && from + i < audio.length; i++) {
      if (i > damp && (gain *= fall) < 1e-3 * level) break;
      audio[from + i] += gain * sound[i];
    }
  }
  // (the walls: four echoes, each with echoes of its own, 0.35 s until they are quiet)
  const dry = audio.slice();
  for (const s of room > 0 ? [0.0297, 0.0371, 0.0411, 0.0437] : []) {
    const [lag, back] = [Math.round(s * fs), 10 ** ((-3 * s) / 0.35)];
    const echo = new Float32Array(audio.length);
    for (let i = lag; i < audio.length; i++) {
      echo[i] = dry[i - lag] + back * echo[i - lag];
      audio[i] += 0.5 * room * echo[i];
    }
  }
  if (noise > 0) for (let i = 0; i < audio.length; i++) audio[i] += noise * (2 * random() - 1);
  return audio;
}
/** `times` strikes of the same keys, or one of each of `keys` one after the other, `gap` seconds apart. */
const row = (keys, gap, more = {}) => keys.map((midi, i) => ({ midi, time: 0.6 + gap * i, hold: 0.85 * gap, ...more }));
const chord = (keys, time = 0.6, more = {}) => keys.map((midi, i) => ({ midi, time: time + 0.004 * i, hold: 1, ...more }));

// ------------------------------------------------------------------------------------------------ the app

/**
 * Does what the app does: asks for the steps one after another, from step `from` on, those behind each as its queue, and answers every
 * match `answer` seconds later. With `around` it hands over the steps before each and those behind the queue as well, or only these
 * when that is 'ahead'; and of the steps before each only the last `near` as they are, the others as the app tells of steps long
 * gone by: in one list of numbers. At `sought.at` seconds the player takes the app to step `sought.to`. Returns all events.
 */
function practise(audio, steps, options = {}) {
  const { fs = FS, answer = 0.02, block = 1024, queue = 8, from = 0, around = false, engine = createEngine({ sampleRate: fs }) } = options;
  const line = steps.map((step, id) => ({ id, held: [], also: [], ...step }));
  const numbers = ({ time, notes, held, also }) => [time, ...[notes, held, also].flatMap((list) => [list.length, ...list])];
  const before = (i) => {
    const first = Math.max(0, i - (options.near ?? i));
    return { past: line.slice(first, i), ...(first && { old: Float64Array.from(line.slice(0, first).flatMap(numbers)) }) };
  };
  const ask = (i) => {
    const more = around ? { ...(around === 'ahead' ? { past: [] } : before(i)), far: line.slice(i + 1 + queue) } : {};
    engine.setTarget(i < line.length ? { ...line[i], then: line.slice(i + 1, i + 1 + queue), ...more } : null);
  };
  const events = [];
  const answers = options.sought ? [{ due: options.sought.at, step: options.sought.to }] : [];
  ask(from);
  for (let at = 0; at < audio.length; at += block) {
    while (answers.length && answers[0].due <= at / fs) ask(answers.shift().step);
    for (const event of engine.process(audio.subarray(at, Math.min(audio.length, at + block)))) {
      events.push(event);
      if (event.type === 'match') answers.push({ due: event.time + answer, step: line.findIndex(({ id }) => id === event.id) + 1 });
    }
  }
  return events;
}
const keys = (...list) => list.map((midi) => ({ notes: [midi] }));
const of = (type, events) => events.filter((event) => event.type === type);
const matched = (events) => of('match', events).map(({ id }) => id);
const upTo = (n) => Array.from({ length: n }, (_, i) => i);
const near = (time, at, by = 0.035) => assert.ok(Math.abs(time - at) < by, `${time} is not ${at}`);

// ------------------------------------------------------------------------------------------------ which strike counts for which step

test('every key of the range is taken, soon, with the time of its strike, and nothing is said against it', () => {
  const line = Array.from({ length: 63 }, (_, i) => 27 + ((i * 25) % 63)); // (27 to 89, E flat 1 to F 6, in leaps)
  const events = practise(record(row(line, 0.24), 16.1), keys(...line));
  assert.deepEqual(matched(events), upTo(63));
  for (const { id, time, onsetTime, confidence } of of('match', events)) {
    near(onsetTime, 0.6 + 0.24 * id);
    assert.ok(time - onsetTime < (line[id] < 48 ? 0.3 : 0.2), `key ${line[id]} was taken ${time - onsetTime} s after its strike`);
    assert.ok(confidence > 0.5 && confidence <= 1, `${confidence}`);
  }
  assert.deepEqual([of('wrong', events), of('unclear', events), of('progress', events)], [[], [], []]);
});

const CHORDS = [[27, 39], [65, 77], [46, 53, 58], [68, 72, 77], [73, 77, 80, 85], [51, 55, 58, 75], [44, 51, 56, 60, 72],
  [41, 48, 53, 68, 72, 77]];

test('chords of two to six keys are taken once, whether they are struck together or rolled', () => {
  for (const [name, spread, chords] of [['together', 0.004, CHORDS], ['rolled', 0.06, CHORDS.slice(4)]]) {
    const key = (midi, i, j) => ({ midi, time: 0.6 + 0.65 * i + Math.min(0.15, spread * j), hold: 0.5, level: 0.07 });
    const strikes = chords.flatMap((list, i) => list.map((midi, j) => key(midi, i, j)));
    const events = practise(record(strikes, 0.8 + 0.65 * chords.length), chords.map((list) => ({ notes: list })));
    assert.deepEqual(matched(events), upTo(chords.length), name);
    of('match', events).forEach(({ id, onsetTime }) => near(onsetTime, 0.6 + 0.65 * id, 0.045));
    assert.deepEqual(of('wrong', events), [], name);
  }
});

test('a melody over a chord that rings is heard, also where its keys lie on the partials of the chord', () => {
  const bars = [
    { low: [46, 53, 58], tune: [70, 77, 82, 74, 70, 65, 70, 72] },
    { low: [51, 55, 58], tune: [75, 70, 79, 75, 82, 80, 79, 75] },
    { low: [41, 48, 56], tune: [72, 77, 80, 72, 68, 77, 84, 72] },
  ];
  const steps = [];
  const strikes = [];
  let time = 0.6;
  for (const { low, tune } of bars) {
    tune.forEach((midi, i) => {
      steps.push({ notes: i ? [midi] : [...low, midi], held: i ? low : [] });
      if (!i) for (const key of low) strikes.push({ midi: key, time, hold: 2.2, level: 0.1 });
      strikes.push({ midi, time, hold: 0.2, level: 0.09 });
      time += 0.26;
    });
    time += 0.3;
  }
  const events = practise(record(strikes, time + 0.5), steps);
  assert.deepEqual(matched(events), upTo(steps.length));
  assert.deepEqual(of('wrong', events), []);
});

test('one strike is one match: what rings on is none, the same key again 0.13 s later is', () => {
  for (const midi of [45, 57, 69, 81]) {
    const steps = keys(midi, midi, midi);
    assert.deepEqual(matched(practise(record([{ midi, time: 0.6, hold: 2 }], 2.4), steps)), [0], `${midi} rings on`);
    const again = record([0, 0.129, 0.258].map((t) => ({ midi, time: 0.6 + t, hold: t < 0.2 ? 0.1 : 0.6 })), 1.8);
    assert.deepEqual(matched(practise(again, steps)), [0, 1, 2], `${midi} three times`);
  }
});

test('the last of eighteen strikes of one key is taken like the first, alone and over a chord', () => {
  for (const [midi, gap, low] of [[80, 0.129, []], [75, 0.129, [46, 53, 58]], [61, 0.2, [42, 49]]]) {
    const strikes = [...chord(low, 0.6, { hold: 2.5 }), ...row(Array(18).fill(midi), gap)];
    const steps = upTo(18).map((i) => ({ notes: i ? [midi] : [...low, midi], held: i ? low : [] }));
    const events = practise(record(strikes, 1.4 + 18 * gap), steps);
    assert.deepEqual(matched(events), upTo(18), `${midi} every ${gap} s over [${low}]`);
    of('match', events).forEach(({ id, onsetTime }) => near(onsetTime, 0.6 + gap * id));
  }
});

test('a key that is held is not struck again when its strings beat', () => {
  for (const midi of [51, 70]) {
    for (const cents of [2, 4]) {
      const audio = record([{ midi, time: 0.6, hold: 3 }], 2.8);
      record([{ midi, time: 0.6, hold: 3, level: 0.08 }], 2.8, { cents, noise: 0 }).forEach((x, i) => { audio[i] += x; });
      assert.deepEqual(matched(practise(audio, keys(midi, midi, midi))), [0], `${midi}, strings ${cents} cents apart`);
    }
  }
});

test('the app may answer at once, late or not at all: strikes made meanwhile count for the steps they were meant for', () => {
  const line = [60, 64, 67, 72, 67, 64, 60, 55];
  const audio = record(row(line, 0.129), 2.4);
  for (const answer of [0, 0.12, 0.4]) assert.deepEqual(matched(practise(audio, keys(...line), { answer })), upTo(8), `after ${answer} s`);
  assert.deepEqual(matched(practise(audio.subarray(0, 0.95 * FS), keys(60, 64), { queue: 0, answer: 0.12 })), [0, 1]);
  const engine = createEngine({ sampleRate: FS });
  engine.setTarget({ id: 0, notes: [60], then: line.slice(1).concat(Array(9).fill(90)).map((midi, i) => ({ id: i + 1, notes: [midi] })) });
  assert.deepEqual(matched(engine.process(audio)), upTo(8));
});

test('a step asked for a little after its strike is taken, one asked for long after it is not', () => {
  const audio = record([{ midi: 67, time: 0.8, hold: 2 }], 3);
  for (const [asked, ids] of [[0.95, [1]], [1.9, []]]) {
    const engine = createEngine({ sampleRate: FS });
    engine.process(audio.subarray(0, asked * FS));
    engine.setTarget({ id: 1, notes: [67] });
    assert.deepEqual(matched(engine.process(audio.subarray(asked * FS))), ids, `asked ${asked - 0.8} s after it`);
  }
});

test('a strike that was refused is none for the next step either, if that asks for the same key', () => {
  let refused = 0;
  for (const midi of [56, 60, 63, 77]) for (const level of [4e-4, 6e-4]) {
    // (no louder than the room, and a finger brushes the key before it goes down: most of these can not be told for sure)
    const audio = record([{ midi, time: 0.94, level: level / 5 }, { midi, time: 1, level }, { midi, time: 1.7 }], 2.1, { noise: 2e-3 });
    const engine = createEngine({ sampleRate: FS });
    engine.setTarget({ id: 0, notes: [midi] });
    if (matched(engine.process(audio.subarray(0, 1.45 * FS))).length) continue;
    refused++;
    engine.setTarget({ id: 1, notes: [midi] });
    const matches = of('match', engine.process(audio.subarray(1.45 * FS)));
    assert.deepEqual(matched(matches), [1]);
    near(matches[0].onsetTime, 1.7);
  }
  assert.ok(refused >= 3, `${refused} of 8 were refused: this test needs softer strikes`);
});

test('the same step with other keys is another step; so is one that comes round again in a loop', () => {
  const engine = createEngine({ sampleRate: FS });
  const audio = record([{ midi: 60, time: 0.6 }, { midi: 72, time: 1.6 }, { midi: 67, time: 2.6 }, { midi: 67, time: 3.2 }], 4.2);
  const hear = (from, to) => of('match', engine.process(audio.subarray(from * FS, to * FS))).map(({ id }) => id);
  engine.setTarget({ id: 5, notes: [60, 64], then: [{ id: 6, notes: [67] }] });
  assert.deepEqual(hear(0, 1.3), []);
  engine.setTarget({ id: 5, notes: [72], then: [{ id: 5, notes: [67] }, { id: 5, notes: [67] }] });
  assert.deepEqual(hear(1.3, 4.2), [5, 5, 5]);
  // (two steps, six times round)
  const loop = createEngine({ sampleRate: FS });
  const step = (i) => ({ id: i % 2, notes: [i % 2 ? 64 : 57] });
  const round = record(row(upTo(12).map((i) => step(i).notes[0]), 0.3), 4.8);
  let at = 0;
  const ask = () => loop.setTarget({ ...step(at), then: upTo(8).map((i) => step(at + 1 + i)) });
  ask();
  for (let i = 0; i < round.length; i += 1024) {
    for (const { type } of loop.process(round.subarray(i, i + 1024))) {
      if (type !== 'match') continue;
      at++;
      ask();
    }
  }
  assert.equal(at, 12);
});

test('who plays on after a miss is followed; who tries, looks for the key or repeats it is not carried off', () => {
  const steps = keys(60, 64, 67, 72, 76, 79);
  const play = (line, gap = 0.5) => practise(record(row(line, gap), 1.4 + gap * line.length), steps);
  for (const gap of [0.25, 0.5]) {
    const on = play([60, 63, 67, 72, 76], gap); // (the second key is missed)
    assert.deepEqual(matched(on), [0, 2, 3, 4], `every ${gap} s`);
    assert.deepEqual(of('match', on)[1].skipped, [1]);
  }
  assert.deepEqual(matched(play([64, 67, 72])), [1, 2, 3], 'the first one left out');
  assert.deepEqual(matched(play([64, 60])), [0], 'the next key tried once');
  assert.deepEqual(matched(play([62, 61, 59, 60])), [0], 'the key looked for');
  assert.deepEqual(matched(play([60, 60, 60])), [0], 'the key repeated');
  const struck = [[53, 57, 60], [55, 59, 62], [50, 57, 65]];
  const asked = [[53, 56, 61], ...struck.slice(1)];
  const audio = record(struck.flatMap((list, i) => chord(list, 0.6 + 0.7 * i)), 3);
  assert.deepEqual(matched(practise(audio, asked.map((list) => ({ notes: list })))), [1, 2], 'a chord missed, the next two struck');
});

// ------------------------------------------------------------------------------------------------ what is not the step

test('a neighbour, a third, a fifth, an octave or a twelfth is not the key', () => {
  for (const asked of [41, 62, 76]) {
    const line = [1, -1, 2, -2, 4, 7, -7, 12, -12, 19].map((d) => asked + d);
    assert.deepEqual(matched(practise(record(row(line, 0.5), 5.9), keys(asked))), [], `for ${asked}`);
  }
});

test('a wrong key is named', () => {
  const events = practise(record([62, 64, 71, 67].map((midi, i) => ({ midi, time: 0.6 + i })), 4.6), keys(64, 67));
  assert.deepEqual(matched(events), [0, 1]);
  assert.deepEqual(of('wrong', events).map(({ id, notes: [midi] }) => [id, midi]), [[0, 62], [1, 71]]);
});

test('a whole hand on the wrong keys is told so', () => {
  for (const asked of [[48, 52, 55], [53, 57, 60, 65], [58, 61, 65, 70]]) {
    for (const by of [1, -1, 2, -2]) {
      const events = practise(record(chord(asked.map((midi) => midi + by), 0.3), 0.9), [{ notes: asked }]);
      assert.deepEqual([matched(events), of('wrong', events).length], [[], 1], `${asked}, struck ${by} beside`);
      assert.ok(!asked.includes(of('wrong', events)[0].notes[0]));
    }
  }
});

test('... but not what is no mistake: the next step tried early, the other hand, a key of a chord', () => {
  for (const [asked, next] of [[60, 64], [60, 62], [67, 69], [72, 74], [55, 57]]) {
    const ahead = practise(record([{ midi: next, time: 0.6 }], 1.6), keys(asked, next));
    assert.deepEqual([matched(ahead), of('wrong', ahead)], [[], []], `${next} for ${asked}`);
  }
  const other = practise(record([...chord([46, 53, 58]), { midi: 74, time: 1.4 }], 2.4), [{ notes: [74], also: [46, 53, 58] }]);
  assert.deepEqual([matched(other), of('wrong', other)], [[0], []]);
  const first = practise(record([{ midi: 53, time: 0.6 }], 1.8), [{ notes: [46, 53, 62] }]);
  assert.deepEqual([matched(first), of('wrong', first)], [[], []]);
});

test('a chord needs its keys', () => {
  const taken = (asked, struck) => matched(practise(record(chord(struck, 0.3), 0.9), [{ notes: asked }])).length;
  for (const asked of [[48, 55, 64], [44, 51, 60, 67]]) {
    assert.equal(taken(asked, asked), 1, `${asked}`);
    assert.equal(taken(asked, [...asked, asked[0] + 24]), 1, `${asked} and one more`);
    asked.forEach((midi, i) => {
      const rest = asked.filter((key) => key !== midi);
      assert.equal(taken(asked, rest), 0, `${asked} without ${midi}`);
      for (const by of i ? [1, -1] : [1]) assert.equal(taken(asked, [...rest, midi + by]), 0, `${asked} with ${midi + by} for ${midi}`);
    });
  }
  assert.equal(taken([48, 64, 67], Array.from({ length: 14 }, (_, i) => 50 + i)), 0, 'a forearm on the keys between them');
  // (the upper key of an octave has every second partial of the lower one: those must not pass for it, a soft strike of it must)
  for (const asked of [[27, 39], [37, 49], [46, 58], [51, 63]]) {
    assert.equal(taken(asked, asked.slice(1)), 0, `${asked} without ${asked[0]}`);
    const soft = chord(asked).map((strike, i) => ({ ...strike, level: i ? 0.1 : 0.02 }));
    const [match] = of('match', practise(record(soft, 1.5), [{ notes: asked }]));
    assert.ok(match && match.time - 0.6 < 0.24, `${asked}, the first one softer: taken at ${match?.time}`);
  }
  // (a key on the partials of a lower one is hardly missed: such a chord may be taken without it, but with less confidence)
  const sure = (asked, struck) => of('match', practise(record(chord(struck, 0.3), 0.9), [{ notes: asked }]))[0]?.confidence ?? 0;
  for (const asked of [[58, 70], [51, 55, 58, 75]]) {
    const [whole, without] = [sure(asked, asked), sure(asked, asked.slice(0, -1))];
    assert.ok(whole > 0.7 && without < whole - 0.1, `[${asked}] whole ${whole}, without the last key ${without}`);
  }
});

test('a chord may be built key by key, however slowly: each key is told, the last one completes it', () => {
  for (const gap of [0.5, 1.1]) {
    const line = [46, 53, 62];
    const audio = record(line.map((midi, i) => ({ midi, time: 0.6 + gap * i, hold: 4 })), 1.6 + 2 * gap);
    const events = practise(audio, [{ notes: line }, { notes: [60] }]);
    const told = of('progress', events).map(({ have, missing }) => [have, missing]);
    assert.deepEqual(told, [[[46], [53, 62]], [[46, 53], [62]]], `every ${gap} s`);
    assert.deepEqual([matched(events), of('unclear', events), of('wrong', events)], [[0], [], []]);
    near(of('match', events)[0].onsetTime, 0.6 + 2 * gap);
  }
});

test('no strike gets two answers but a match in the end, and an unsure one says how likely it was, within 0.4 s', () => {
  // (as softly as the room is loud: some of these cannot be told)
  const line = [58, 61, 65, 70, 73, 77, 80, 82];
  for (const level of [0.0006, 0.001]) {
    const strikes = [...row(line, 0.6, { level }), ...row(line.map((midi) => midi - 12), 0.6, { level })];
    const events = practise(record(strikes, 5.8, { noise: 0.002 }), line.map((midi) => ({ notes: [midi - 12, midi] })));
    // (who plays on is followed: what was unsure before is then matched after all, together with the steps behind it)
    const soon = events.filter(({ time, onsetTime }) => time - onsetTime < 0.45).map(({ onsetTime }) => onsetTime).sort((a, b) => a - b);
    soon.forEach((t, i) => assert.ok(!i || t - soon[i - 1] > 0.14, `two answers at ${t}`));
    for (const { time, onsetTime, confidence } of of('unclear', events)) {
      assert.ok(confidence >= 0 && confidence <= 1 && time - onsetTime < 0.45, `${confidence}, ${time - onsetTime} s after the strike`);
    }
  }
});

test('silence, noise, knocks, claps, hum, a metronome and a voice match nothing and are called no wrong key', () => {
  const random = randomFrom(3);
  const sounds = {
    silence: () => 0,
    noise: () => 0.05 * (2 * random() - 1),
    claps: (t) => (t % 0.7 < 0.05 ? 0.4 * Math.exp(-(t % 0.7) / 0.008) * (2 * random() - 1) : 0),
    // (knuckles on wood: a few low modes of the board, the higher the shorter)
    knocks: (t) => {
      const u = t % 0.7;
      const ring = (f, tau, level) => level * (Math.exp(-u / tau) + 0.3 * Math.exp(-u / 0.12)) * Math.sin(2 * Math.PI * f * u);
      return 0.1 * (ring(138, 0.055, 1) + ring(317, 0.035, 0.7) + ring(621, 0.018, 0.45)) + 5e-4 * (2 * random() - 1);
    },
    hum: (t) => 0.03 * Math.sin(2 * Math.PI * 50 * t) + 0.02 * Math.sin(2 * Math.PI * 100 * t),
    metronome: (t) => {
      const beep = Math.exp(-(t % 0.5) / 0.006) * Math.sin(2 * Math.PI * (t % 2 < 0.5 ? 1960 : 1480) * t);
      return 0.3 * beep + 3e-4 * (2 * random() - 1);
    },
    // (syllables of 0.3 s, each gliding down by a fifth)
    voice: (t) => {
      const u = t % 0.3;
      const phase = 2 * Math.PI * (260 * u - 145 * u * u);
      let x = 0;
      for (let n = 1; n < 14; n++) x += Math.sin(n * phase) / n;
      return 0.06 * x * Math.min(1, u / 0.04, (0.3 - u) / 0.08);
    },
  };
  for (const [name, sound] of Object.entries(sounds)) {
    // (a voice that passes a single key on its way can be taken for it: it is asked for chords only)
    for (const steps of [[{ notes: [53, 58, 61] }], name === 'voice' ? [{ notes: [34, 46] }] : keys(58, 34)]) {
      const events = practise(Float32Array.from({ length: 1.5 * FS }, (_, i) => sound(i / FS)), steps);
      assert.deepEqual([of('match', events), of('wrong', events)], [[], []], `${name}, asked for ${steps[0].notes}`);
      if (name === 'silence' || name === 'hum') assert.deepEqual(of('unclear', events), [], name);
    }
  }
});

test('a fan or a road is no key, however low the one asked for', () => {
  let taken = 0;
  for (const seed of [20, 29]) {
    const random = randomFrom(seed);
    let low = 0; // (noise as deep as this has its ups and downs just where the partials of low keys are)
    const audio = Float32Array.from({ length: 5 * FS }, () => 0.02 * (low += 0.026 * (2 * random() - 1 - low)));
    for (const midi of [39, 44, 48]) taken += matched(practise(audio, keys(midi, midi))).length;
  }
  assert.ok(taken <= 1, `${taken} keys in half a minute`); // (one in a few minutes does happen)
});

test('noise that comes up while nobody plays is no strike', () => {
  const random = randomFrom(9);
  let unsure = 0;
  for (const [seconds, zeros] of [[0.2, 0.4], [1, 0]]) {
    const audio = Float32Array.from({ length: 3 * FS }, (_, i) => {
      const t = i / FS - zeros;
      const db = -40 - 50 * Math.max(0, 1 - t / seconds) + 20 * Math.min(1, Math.max(0, (t - 1.4) / seconds));
      return t < 0 ? 0 : 10 ** (db / 20) * (2 * random() - 1);
    });
    const events = practise(audio, [{ notes: [46, 53, 58] }, { notes: [70] }]).filter(({ type }) => type !== 'hear');
    unsure += of('unclear', events).length;
    assert.equal(events.length, of('unclear', events).length, `up within ${seconds} s, after ${zeros} s of nothing`);
  }
  assert.ok(unsure <= 1, `${unsure} unsure answers in 6 s of it`); // (three at one step and the app gives it up)
});

// ------------------------------------------------------------------------------------------------ the microphone

test('strings that come back after lost samples are no strike; a strike there is one', () => {
  for (const list of [[70], [53, 58, 61]]) {
    for (const ms of [3, 20, 400]) {
      const audio = record([...chord(list, 0.6, { hold: 1.5 }), ...chord(list, 2.2)], 2.8);
      for (const at of [1, 1.6, 2.2 - ms / 2000]) audio.fill(0, Math.round(at * FS), Math.round((at + ms / 1000) * FS));
      const events = practise(audio, [{ notes: list }, { notes: list }, { notes: list }]);
      assert.deepEqual(matched(events), [0, 1], `[${list}] and holes of ${ms} ms`);
      assert.ok(of('match', events)[1].onsetTime > 1.95);
      assert.deepEqual([of('wrong', events), of('unclear', events)], [[], []], `[${list}] and holes of ${ms} ms`);
    }
  }
});

test('the first note after a rest that a noise gate has made silent is taken at once', () => {
  for (const midi of [39, 58, 73, 85]) {
    const audio = record([{ midi, time: 0.6 }, { midi, time: 2.4 }], 3.2);
    audio.fill(0, 0, Math.round(0.604 * FS)); // (the gate opens 4 ms late)
    audio.fill(0, Math.round(1.3 * FS), Math.round(2.404 * FS));
    const events = practise(audio, keys(midi, midi, midi));
    assert.deepEqual(matched(events), [0, 1], `key ${midi}`);
    near(of('match', events)[1].onsetTime, 2.4, 0.04);
  }
});

test('neither the level, nor a gain that rides up and down, nor the sample rate, nor the size of the blocks matters', () => {
  const line = [60, 67, 52, 72];
  const play = (level, { fs = FS, block, gain = () => 1 } = {}) => {
    const audio = record(row(line, 0.3, { level }), 1.8, { fs, noise: level / 1000 });
    return practise(audio.map((x, i) => Math.max(-1, Math.min(1, x * gain(i / fs)))), keys(...line), { fs, block, answer: 0 });
  };
  const usual = play(0.1);
  assert.deepEqual(matched(usual), upTo(4));
  for (const level of [0.001, 0.8]) assert.deepEqual(matched(play(level)), upTo(4), `level ${level}`);
  assert.deepEqual(matched(play(0.05, { gain: (t) => 10 ** (0.6 * Math.sin(2.5 * t)) })), upTo(4), 'a gain that rides');
  for (const fs of [16000, 44100, 96000]) assert.deepEqual(matched(play(0.1, { fs })), upTo(4), `${fs} Hz`);
  const onsets = (events) => of('match', events).map(({ onsetTime }) => onsetTime);
  for (const block of [128, 16384]) assert.deepEqual(onsets(play(0.1, { block })), onsets(usual), `blocks of ${block}`);
});

test('noise that comes up while somebody plays is soon no hindrance', () => {
  const line = Array.from({ length: 20 }, (_, i) => 55 + ((i * 7) % 24));
  const audio = record(row(line, 0.4), 8.8);
  const random = randomFrom(3);
  for (let i = 3 * FS; i < audio.length; i++) audio[i] += 0.008 * Math.min(1, i / FS - 3) * (2 * random() - 1);
  const events = practise(audio, keys(...line));
  const calm = (id) => id < 6 || id >= 11; // (the noise is up a second after the sixth)
  assert.deepEqual(matched(events).filter(calm), upTo(20).filter(calm));
  for (const { id, onsetTime } of of('match', events)) near(onsetTime, 0.6 + 0.4 * id, 0.045);
});

test('`hear` comes 10 to 20 times a second, whatever is asked for, with the level and what sounds', () => {
  const audio = record([{ midi: 60, time: 0.5, hold: 2 }, { midi: 66, time: 0.5, hold: 2 }], 2);
  audio.fill(0, 0, 0.4 * FS);
  const events = createEngine({ sampleRate: FS }).process(audio);
  assert.ok(events.every(({ type }) => type === 'hear') && events.length >= 20 && events.length <= 40, `${events.length} in 2 s`);
  assert.equal(events[0].level, -120);
  const loud = events.find(({ time }) => time > 0.9);
  assert.ok(loud.level > -40 && loud.level < -10, `${loud.level} dBFS`);
  for (const midi of [60, 66]) assert.ok(loud.notes.slice(0, 4).some((n) => n.midi === midi), JSON.stringify(loud.notes));
  for (const { notes: list } of events) {
    assert.ok(list.length <= 10);
    list.forEach(({ strength }, i) => assert.ok(strength >= 0 && strength <= (i ? list[i - 1].strength : 1), `${strength}`));
  }
});

test('nothing makes it throw, or give a number that is none', () => {
  const random = randomFrom(5);
  const odd = Float32Array.from({ length: 4800 }, (_, i) => [NaN, Infinity, -Infinity, 1e30, 2 * random() - 1][i % 5]);
  const sounds = [odd, new Float32Array(0), undefined, null, 7, ['a', {}, null], new Float32Array(4800)];
  const many = Array.from({ length: 20 }, (_, i) => ({ id: i, notes: [i + 60] }));
  const all = Array.from({ length: 88 }, (_, i) => 21 + i);
  const targets = [undefined, null, 5, {}, { id: 1 }, { id: 1, notes: [] }, { id: 1, notes: ['a', 300, -4] }, { id: 7, notes: all },
    { id: 2, notes: [60], then: 'no' },
    { id: 3, notes: [60, 60, 64], held: null, also: [NaN], then: [null, { id: 4, notes: [62] }, ...many] },
    { id: 5, notes: [60], time: 'now', past: 3, far: 'none' }, { id: 6, notes: [60], time: 0, past: [null], far: [undefined, ...many] }];
  for (const options of [undefined, null, {}, { sampleRate: NaN, profile: { version: 1 }, unknown: true }]) {
    const engine = createEngine(options);
    for (const change of [undefined, null, {}, { unknown: 1 }, { octaveTolerant: 'yes' }]) engine.setOptions(change);
    for (const target of targets) {
      engine.setTarget(target);
      for (const samples of sounds) {
        for (const { time, onsetTime, level, confidence } of engine.process(samples)) {
          assert.ok([time, onsetTime, level, confidence].every((value) => value === undefined || Number.isFinite(value)));
        }
      }
    }
    assert.ok(engine.latency > 0 && engine.latency < 0.3);
  }
  assert.ok(createEngine().process(Float32Array.from({ length: 262144 }, () => 2 * random() - 1)).length > 40, 'five seconds at once');
});

test('reset forgets the sound and the step, sets the clock back, and keeps what is known of the piano', () => {
  const engine = createEngine({ sampleRate: FS });
  const audio = record(row([34, 58, 73, 80], 0.6), 2.9, { cents: -28 });
  assert.deepEqual(matched(practise(audio, keys(34, 58, 73, 80), { engine })), upTo(4));
  engine.setTarget({ id: 9, notes: [80] });
  engine.reset();
  assert.ok(Math.abs(engine.getProfile().tuningCents + 28) < 8, `${engine.getProfile().tuningCents}`);
  const events = engine.process(audio);
  assert.ok(events.every(({ type }) => type === 'hear') && events[0].time < 0.1);
  engine.reset();
  assert.deepEqual(matched(practise(audio, keys(34, 58, 73, 80), { engine })), upTo(4));
});

// ------------------------------------------------------------------------------------------------ the piano it meets

const CHECK = [34, 58, 73, 80]; // the keys that the sound check of the app asks for
const soundCheck = (engine, cents, piano = 1) =>
  matched(practise(record(row(CHECK, 0.6), 2.9, { cents, piano }), keys(...CHECK), { engine, queue: 0 }));

test('a sound check of four keys tells how far the piano is off, up to 45 cents, and nothing else does', () => {
  for (const cents of [-45, 9, 45]) {
    const engine = createEngine({ sampleRate: FS });
    assert.equal(engine.getProfile(), null);
    engine.setTarget({ id: 1, notes: [58] });
    engine.process(record([], 0.5, { noise: 0.05 }));
    assert.equal(engine.getProfile(), null);
    engine.reset();
    assert.deepEqual(soundCheck(engine, cents, 2), upTo(4), `${cents} cents`);
    const { tuningCents, version } = engine.getProfile();
    assert.ok(Number.isFinite(version) && Math.abs(tuningCents - cents) < 8, `${tuningCents} for ${cents} cents`);
  }
});

test('a profile is a first guess: on another piano, or this one tuned, every key of the check is taken; a bad one is ignored', () => {
  const engine = createEngine({ sampleRate: FS });
  soundCheck(engine, -28);
  const text = JSON.stringify(engine.getProfile());
  assert.ok(text.length < 1e5);
  const profile = JSON.parse(text);
  for (const [stored, cents] of [[-28, -28], [40, 0], [-49, 25]]) {
    const later = createEngine({ sampleRate: FS, profile: { ...profile, tuningCents: stored } });
    assert.equal(later.getProfile().tuningCents, stored);
    assert.deepEqual(soundCheck(later, cents), upTo(4), `${stored} stored, ${cents} played`);
    const { tuningCents } = later.getProfile();
    assert.ok(Math.abs(tuningCents - cents) < 8, `${tuningCents} for ${cents} cents, ${stored} stored`);
  }
  const key = (k, level) => ({ midi: 21 + k, seen: k % 2 ? 1e9 : 40, amp: upTo(32).map(level) });
  const absurd = [() => 0, (i) => (i === 31 ? 1 : 0), (i) => (i % 2 ? NaN : -1)]
    .map((level) => ({ ...profile, keys: upTo(88).map((k) => key(k, level)) }));
  for (const none of ['x', { ...profile, version: 99 }, { ...profile, tuningCents: 1e9 }]) {
    assert.equal(createEngine({ sampleRate: FS, profile: none }).getProfile(), null, JSON.stringify(none).slice(0, 80));
  }
  for (const bad of [{ ...profile, keys: 5 }, ...absurd]) {
    assert.deepEqual(soundCheck(createEngine({ sampleRate: FS, profile: bad }), 0), upTo(4), JSON.stringify(bad).slice(0, 80));
  }
});

test('on a piano one to three semitones off a sound check hears the keys that sound', () => {
  for (const off of [-3, -1, 2]) {
    const engine = createEngine({ sampleRate: FS });
    const audio = record(row(CHECK.map((midi) => midi + off), 1, { hold: 0.7 }), 4.4);
    const named = CHECK.map((midi, i) => {
      engine.setTarget({ id: i, notes: [midi] });
      const events = engine.process(audio.subarray(FS * (i ? i + 0.4 : 0), FS * (i + 1.4)));
      assert.deepEqual(matched(events), [], `${midi} asked, ${midi + off} sounds`);
      const said = [...of('wrong', events), ...of('unclear', events)].filter(({ notes: list }) => list.length === 1);
      return said.length === 1 && said[0].notes[0] === midi + off;
    });
    assert.ok(named.filter(Boolean).length >= 3, `${off} semitones off: ${named}`);
  }
});

test('an octave too high or too low counts when that is wanted, from then on', () => {
  const audio = record([{ midi: 57, time: 0.6 }, { midi: 76, time: 1.6 }], 2.8);
  const tolerant = () => createEngine({ sampleRate: FS, octaveTolerant: true });
  assert.deepEqual(matched(practise(audio, keys(69, 64), { engine: tolerant() })), [0, 1]);
  assert.deepEqual(matched(practise(audio, keys(69, 64))), []);
  const high = record(chord([60, 67, 72, 76], 0.6, { level: 0.06 }), 1.8);
  assert.deepEqual(matched(practise(high, [{ notes: [48, 55, 60, 64] }], { engine: tolerant() })), [0]);
  assert.deepEqual(matched(practise(high, [{ notes: [48, 55, 60, 64] }])), []);
  const engine = createEngine({ sampleRate: FS });
  const twice = record([{ midi: 72, time: 0.6 }, { midi: 72, time: 1.6 }], 2.6);
  engine.setTarget({ id: 1, notes: [60] });
  assert.deepEqual(matched(engine.process(twice.subarray(0, 1.4 * FS))), []);
  engine.setOptions({ octaveTolerant: true });
  assert.deepEqual(matched(engine.process(twice.subarray(1.4 * FS))), [1]);
});

// ------------------------------------------------------------------------------------------------ how well it hears

/**
 * Practice drawn at random, in the manner of a song for two hands: chords below, a tune above them, chords of up to six keys. What is
 * played: the steps, with every so many a slip that is put right at the next strike.
 */
function practice(seed, steps, slips) {
  const random = randomFrom(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const scale = [58, 60, 62, 63, 65, 67, 69, 70, 72, 74, 75, 77, 79, 81, 82, 84, 86];
  const [line, strikes, slipped] = [[], [], []];
  let [time, at, held] = [0.7, 8, []];
  for (let i = 0; i < steps; i++) {
    const gap = pick([0.26, 0.35, 0.5, 0.7]);
    const leap = pick([-3, -2, -1, -1, 0, 0, 1, 1, 2, 3]);
    at += scale[at + leap] ? leap : -leap;
    let list = [scale[at]];
    if (i % 4 === 0) {
      const low = pick([34, 39, 41, 46, 48, 51, 53]);
      held = pick([[0], [0, 12], [0, 7, 12], [0, 7, 16], [0, 4, 7]]).map((up) => low + up);
      list = [...new Set([...held, ...list, ...(random() < 0.3 ? [scale[at] - 12] : [])])].sort((a, b) => a - b);
    }
    line.push({ notes: list, held: i % 4 ? held : [] });
    const level = 0.03 + 0.09 * random();
    const strike = (keysOfIt) => keysOfIt.forEach((midi) => {
      const low = i % 4 === 0 && held.includes(midi);
      strikes.push({ midi, time: time + 0.02 * random(), hold: low ? 3 * gap : 0.9 * gap, level: level * (0.75 + 0.5 * random()) });
    });
    if (slips && i % slips === slips - 1) {
      const wrong = pick(list);
      const by = [-2, -1, 1, 2].filter((d) => !list.includes(wrong + d) && !held.includes(wrong + d));
      strike(list.map((midi) => (midi === wrong ? midi + pick(by) : midi)));
      slipped.push({ step: i, time });
      time += Math.max(0.5, gap);
    }
    line[i].time = time;
    strike(list);
    time += gap;
  }
  return { line, strikes, slipped, seconds: time + 0.6 };
}

// ------------------------------------------------------------------------------------------------ gone on without the app

/**
 * Stretches of a piece that `practice` has made, each { from, to } in steps, played one after the other with `rest` seconds between
 * them: `strikes`, `seconds`, and in `at` which step was struck when, as { step, time }.
 */
function stretches({ line, strikes }, list, rest = 0) {
  const played = { strikes: [], at: [], seconds: 0.6 };
  for (const { from, to } of list) {
    const [start, end] = [line[from].time, line[to].time];
    const later = played.seconds - start;
    const within = ({ time }) => time > start - 0.001 && time < end - 0.001;
    played.strikes.push(...strikes.filter(within).map((strike) => ({ ...strike, time: strike.time + later })));
    played.at.push(...line.slice(from, to).map(({ time }, i) => ({ step: from + i, time: time + later })));
    played.seconds += end - start + rest;
  }
  played.seconds += 0.6;
  return played;
}
// Is a match for the step that was struck at its time?
const struckAt = (played) => ({ id, onsetTime }) => played.at.some(({ step, time }) => step === id && Math.abs(onsetTime - time) < 0.06);
const farther = ({ skipped = [] }) => skipped.length > 8; // than the queue reaches

test('a player who has gone on without the app is found again, by what lies behind the queue and when it comes', () => {
  // The app waits at step 3, and somebody plays from step 20 on: faster than is written, or slower.
  const piece = practice(5, 48, 0);
  const played = stretches(piece, [{ from: 20, to: 44 }]);
  const audio = record(played.strikes, played.seconds);
  for (const pace of [1.25, 0.8]) {
    const line = piece.line.map((step) => ({ ...step, time: pace * step.time }));
    const [first, ...rest] = of('match', practise(audio, line, { from: 3, around: true }));
    assert.ok(first && first.id >= 25, `found at step ${first?.id}: it takes six strikes at least`);
    assert.ok(first.id <= 33 && first.time < 6, `found at step ${first.id}: that took ${first.id - 19} strikes, up to ${first.time} s`);
    assert.ok(first.time - first.onsetTime < 1, `found ${first.time - first.onsetTime} s after it was struck`);
    assert.deepEqual(first.skipped, upTo(first.id).slice(3), 'every step on the way is named');
    assert.ok([first, ...rest].every(struckAt(played)));
    assert.ok(rest.length >= 0.85 * (43 - first.id), `and followed from there: ${rest.length} of ${43 - first.id} steps`);
  }
  // When the player takes the app elsewhere after five strikes, these tell nothing any more: it takes six new ones.
  const sought = { at: played.at[5].time - 0.1, to: 12 };
  const [later] = of('match', practise(audio, piece.line, { from: 3, around: true, sought }));
  assert.ok(later && later.id >= 30 && struckAt(played)(later), `found at step ${later?.id}`);
  // Whoever does not say what lies behind the queue, or not for each step when it comes, is told of nothing that lies there.
  const { line } = piece;
  const start = audio.subarray(0, 6 * FS);
  const less = {
    'no list': [line, {}],
    'no times': [line.map(({ time, ...step }) => step), { around: true }],
    'one time missing': [line.map((step, i) => (i === 40 ? { ...step, time: undefined } : step)), { around: true }],
    'no two times': [line.map((step) => ({ ...step, time: 7 })), { around: true }],
    'one step that is none': [line.map((step, i) => (i === 40 ? { ...step, notes: ['c'] } : step)), { around: true }],
  };
  for (const [name, [steps, options]] of Object.entries(less)) {
    assert.deepEqual(of('match', practise(start, steps, { from: 3, ...options })).filter(farther), [], name);
  }
});

test('... but nobody who goes back and plays again is carried off to where the same comes once more', () => {
  // Fourteen steps after a verse, steps 4 to 19, it comes again twice, note for note. The player has come to its end, and goes back.
  const piece = practice(7, 34, 0);
  const { line } = piece;
  const again = line[33].time + 0.5 - line[4].time;
  const later = (by) => line.slice(4, 20).map((step) => ({ ...step, time: step.time + by }));
  const steps = [...line, ...later(again), ...later(again + line[20].time - line[4].time)];
  const played = stretches(piece, [{ from: 4, to: 20 }, { from: 4, to: 20 }, { from: 12, to: 20 }, { from: 8, to: 20 }], 0.4);
  const audio = record(played.strikes, played.seconds);
  const events = practise(audio, steps, { from: 4, around: true });
  assert.deepEqual(matched(events), upTo(20).slice(4), 'the app has come to step 20, and stays there');
  // (It takes the steps gone by to tell. Here a piece begins with what comes again as its steps 44 to 67; the app waits at step 27,
  // and somebody plays that. To an engine that is not told what lies before, this is a player who has gone on.)
  const other = practice(5, 48, 0);
  const verse = stretches(other, [{ from: 20, to: 44 }]);
  const lead = other.line[44].time - other.line[20].time + 0.5;
  const whole = [
    ...other.line.slice(20, 44).map((step) => ({ ...step, time: step.time - other.line[20].time })),
    ...other.line.map((step) => ({ ...step, time: step.time + lead })),
  ];
  const sound = record(verse.strikes, verse.seconds);
  const far = (options) => of('match', practise(sound, whole, { from: 27, ...options })).filter(farther).length;
  assert.deepEqual([far({ around: true }), far({ around: 'ahead' })], [0, 1]);
  // (Told of all but the last three of them in numbers, as of steps long gone by, it knows as well.)
  assert.equal(far({ around: true, near: 3 }), 0);
  // Nor within the queue: steps 22 and 23 are 7 and 8 once more. The player has come to step 20, goes back to step 6, and plays on.
  const third = practice(9, 34, 0);
  const near = third.line.map((step, i) => (i === 22 || i === 23 ? { ...third.line[i - 15], time: step.time } : step));
  const back = stretches(third, [{ from: 3, to: 20 }, { from: 6, to: 12 }], 0.4);
  const twice = record(back.strikes, back.seconds);
  const taken = (options) => matched(practise(twice, near, { from: 3, ...options })).slice(17);
  assert.deepEqual([taken({ around: true }), taken({ around: 'ahead' }).slice(0, 2)], [[], [22, 23]]);
});

test('... and when a key of any octave counts, so is somebody who has gone on and plays an octave higher', () => {
  // Chords of three keys in an even beat; the app waits at step 2, and somebody plays from step 16 on, all of it an octave up.
  const line = Array.from({ length: 48 }, (_, i) => (
    { notes: [43 + ((5 * i) % 12), 55 + ((7 * i) % 11), 65 + ((3 * i) % 13)], time: 0.7 + 0.45 * i }));
  const played = { at: line.slice(16, 44).map(({ time }, i) => ({ step: 16 + i, time: time - line[16].time + 0.6 })) };
  const strikes = played.at.flatMap(({ step, time }) => chord(line[step].notes.map((midi) => midi + 12), time, { hold: 0.3 }));
  const higher = record(strikes, played.at[27].time + 1.2);
  const found = (engine) => of('match', practise(higher, line, { from: 2, around: true, engine })).filter(farther);
  const [first, ...more] = found(createEngine({ sampleRate: FS, octaveTolerant: true }));
  assert.ok(first && first.id >= 21 && first.id <= 40 && struckAt(played)(first), `found at step ${first?.id}`);
  assert.deepEqual(more, [], 'once');
  assert.deepEqual(found(createEngine({ sampleRate: FS })), [], 'as written, these are other keys');
});

test('... nor is anybody who strikes one chord again and again, or plays something else', () => {
  // Far ahead a chord is struck a dozen times, in an even beat.
  const { line } = practice(2, 14, 0);
  const beat = Array.from({ length: 12 }, (_, i) => ({ notes: [55, 59, 62], time: line[13].time + 0.5 + 0.4 * i }));
  const same = beat.flatMap(({ time }) => chord([55, 59, 62], time - beat[0].time + 0.6, { hold: 0.3 }));
  const other = practice(9, 24, 0);
  for (const [strikes, seconds] of [[same, 6], [other.strikes, other.seconds]]) {
    assert.deepEqual(of('match', practise(record(strikes, seconds), [...line, ...beat], { from: 2, around: true })).filter(farther), []);
  }
  // Nor whoever plays the chords that come far ahead with one key of each a third too high. The strikes as a whole fit that place;
  // the members, who have the last word, take none of these chords for its step.
  const chords = Array.from({ length: 48 }, (_, i) => (
    { notes: [43 + ((5 * i) % 12), 55 + ((7 * i) % 11), 67 + ((3 * i) % 13)], time: 0.7 + 0.45 * i }));
  const wrong = chords.slice(16, 32).flatMap(({ notes: [low, middle, high] }, i) => (
    chord([low, middle + 3, high], 0.6 + 0.45 * i, { hold: 0.3 })));
  assert.deepEqual(of('match', practise(record(wrong, 8.4), chords, { from: 1, around: true })).filter(farther), []);
});

test('... and the session goes on from there: it takes the match, and every step on the way for played but not confirmed', () => {
  const piece = practice(6, 48, 0);
  const notes = piece.line.flatMap(({ notes: keys, time }) => keys.map((midi) => (
    { midi, hand: midi < 58 ? 'L' : 'R', tick: Math.round(960 * time), dur: 200 })));
  const session = createSession(buildChart({ ppq: 480, notes }), { mode: 'wait', startStep: 3 });
  const engine = createEngine({ sampleRate: FS });
  const played = stretches(piece, [{ from: 20, to: 44 }]);
  const audio = record(played.strikes, played.seconds);
  session.start(0);
  let asked = null;
  for (let i = 0; i < audio.length; i += 1024) {
    if (session.target().id !== asked) engine.setTarget(session.target());
    asked = session.target().id;
    for (const event of engine.process(audio.subarray(i, i + 1024))) if (event.type !== 'progress') session.handle(event, (i + 1024) / FS);
  }
  const ends = session.state.results.map(({ status }) => status);
  const found = ends.indexOf('hit');
  assert.ok(found >= 25 && found <= 33, `found at step ${found}`);
  assert.deepEqual(new Set(ends.slice(3, found)), new Set(['unconfirmed']));
  assert.ok(ends.slice(found, 44).filter((status) => status === 'hit').length >= 0.85 * (44 - found), `${ends.slice(found, 44)}`);
  assert.equal(session.state.position, 44);
});

test('it hears: nearly every step of a piece is taken at its first strike, and next to no slip, on a small part of one processor', (t) => {
  const count = { steps: 0, taken: 0, slips: 0, passed: 0, blamed: 0 };
  let [cpu, seconds] = [0, 0];
  for (const [piano, cents, noise, room] of [[1, 0, 2e-4, 0.2], [2, -25, 6e-4, 0.5], [3, 15, 1.5e-3, 0.8]]) {
    const { line, strikes, slipped, seconds: long } = practice(piano, 20, 4);
    const audio = record(strikes, long, { piano, cents, noise, room, seed: piano });
    const before = process.cpuUsage();
    const events = practise(audio, line);
    const { user, system } = process.cpuUsage(before);
    cpu += (user + system) / 1e6;
    const at = (time) => ({ onsetTime }) => Math.abs(onsetTime - time) < 0.06;
    const right = (event) => at(line[event.id].time)(event);
    count.steps += line.length;
    count.taken += of('match', events).filter(right).length;
    count.slips += slipped.length;
    count.passed += slipped.filter(({ time }) => of('match', events).some(at(time))).length;
    count.blamed += of('wrong', events).filter(right).length;
    seconds += long;
  }
  t.diagnostic(`${JSON.stringify(count)}, ${(cpu / seconds).toFixed(3)} s of CPU per second of sound`);
  // (a floor somewhat below what it does, all of the steps and none of the slips, so that a change may trade one for another)
  assert.ok(count.taken >= 0.95 * count.steps, `${count.taken} of ${count.steps} steps taken`);
  assert.ok(count.passed <= 0.12 * count.slips, `${count.passed} of ${count.slips} slips taken for the step`);
  assert.ok(count.blamed <= 0.02 * count.steps, `${count.blamed} right strikes called wrong`);
  // (the aim is 0.1 at most; what is measured here also depends on the machine and on what else it has to do)
  assert.ok(cpu < 0.4 * seconds, `${cpu} s of CPU for ${seconds} s of sound`);
});

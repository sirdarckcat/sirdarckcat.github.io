// Unit tests for the chart: the steps to play, bars, sections, timing and targets.
// Run with: node --test piano/tests/chart.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { buildChart, targetFor } from '../chart.js';
import { decodeSong, songBars, soundEnds } from '../song.js';

const BEAT = 480;
const BAR = 4 * BEAT;

// ------------------------------------------------------------- helpers

// A Song at 120 BPM in 4/4 from notes written as [tick, dur, midi, hand].
function makeSong(notes, extra = {}) {
  const list = notes.map(([tick, dur, midi, hand, vel = 80]) => ({ tick, dur, midi, hand, vel }));
  list.sort((a, b) => a.tick - b.tick || a.midi - b.midi || (a.hand === b.hand ? 0 : a.hand === 'L' ? -1 : 1));
  return {
    id: 'test',
    title: 'Test',
    artist: '',
    credit: '',
    ppq: BEAT,
    tempo: [{ tick: 0, bpm: 120 }],
    timeSignatures: [{ tick: 0, num: 4, den: 4 }],
    key: null,
    sections: [{ label: 'Song', tick: 0 }],
    notes: list,
    pedal: [],
    chords: [],
    endTick: Math.max(0, ...list.map((note) => note.tick + note.dur)),
    ...extra,
  };
}

// Times come out of floating-point sums; a billionth of a second is close enough.
const round = (seconds) => Math.round(seconds * 1e9) / 1e9;
const tidyNote = (note) => ({ ...note, time: round(note.time), seconds: round(note.seconds) });
const tidyStep = (step) => ({ ...step, time: round(step.time), notes: step.notes.map(tidyNote) });
const tidySection = (section) => ({ ...section, time: round(section.time) });
const keys = (step) => step.notes.map((note) => note.midi);
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} is not ${expected}`);

// A small seeded generator, so that a failing random case can be run again.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The committed song, decoded. Why a broken file does not decode is not passed on, since the
// reason may quote the file: text of the song must not reach the test output (see the lyrics
// guard in song.test.mjs).
function committedSong() {
  let song = null;
  try {
    song = decodeSong(JSON.parse(readFileSync(new URL('../songs/where-is-my-husband.json', import.meta.url), 'utf8')));
  } catch {
    // Reported just below, without the reason.
  }
  assert.ok(song, 'piano/songs/where-is-my-husband.json is not a valid song file');
  return song;
}

// ------------------------------------------------------------- steps

test('a chart lists the steps to play, with everything about each', () => {
  const song = makeSong(
    [
      [0, BAR, 48, 'L'],
      [0, BAR, 55, 'L'],
      [0, BEAT, 72, 'R'],
      [BEAT, BEAT, 76, 'R'],
      [2 * BEAT, 2 * BEAT, 79, 'R'],
      [BAR, 2 * BEAT, 53, 'L'],
      [BAR, BEAT, 77, 'R'],
    ],
    { sections: [{ label: 'Intro', tick: 0 }], chords: [{ tick: 0, symbol: 'C' }, { tick: BAR, symbol: 'F' }] },
  );
  const chart = buildChart(song);
  assert.equal(chart.song, song);
  assert.equal(chart.hands, 'both');
  assert.equal(chart.transpose, 0);
  assert.deepEqual(chart.steps.map(tidyStep), [
    {
      index: 0,
      tick: 0,
      time: 0,
      notes: [
        { midi: 48, hand: 'L', tick: 0, dur: BAR, time: 0, seconds: 2 },
        { midi: 55, hand: 'L', tick: 0, dur: BAR, time: 0, seconds: 2 },
        { midi: 72, hand: 'R', tick: 0, dur: BEAT, time: 0, seconds: 0.5 },
      ],
      rolled: false,
      held: [],
      also: [],
      bar: 1,
      beat: 1,
      section: 0,
      chord: 'C',
    },
    {
      index: 1,
      tick: BEAT,
      time: 0.5,
      notes: [{ midi: 76, hand: 'R', tick: BEAT, dur: BEAT, time: 0.5, seconds: 0.5 }],
      rolled: false,
      held: [48, 55],
      also: [],
      bar: 1,
      beat: 2,
      section: 0,
      chord: 'C',
    },
    {
      index: 2,
      tick: 2 * BEAT,
      time: 1,
      notes: [{ midi: 79, hand: 'R', tick: 2 * BEAT, dur: 2 * BEAT, time: 1, seconds: 1 }],
      rolled: false,
      held: [48, 55],
      also: [],
      bar: 1,
      beat: 3,
      section: 0,
      chord: 'C',
    },
    {
      index: 3,
      tick: BAR,
      time: 2,
      notes: [
        { midi: 53, hand: 'L', tick: BAR, dur: 2 * BEAT, time: 2, seconds: 1 },
        { midi: 77, hand: 'R', tick: BAR, dur: BEAT, time: 2, seconds: 0.5 },
      ],
      rolled: false,
      held: [],
      also: [],
      bar: 2,
      beat: 1,
      section: 0,
      chord: 'F',
    },
  ]);
  assert.deepEqual(chart.sections, [
    { label: 'Intro', name: 'Intro', tick: 0, time: 0, firstStep: 0, lastStep: 3, firstBar: 1, lastBar: 2 },
  ]);
  assert.deepEqual(chart.bars, [{ number: 1, tick: 0, time: 0, num: 4, den: 4 }, { number: 2, tick: BAR, time: 2, num: 4, den: 4 }]);
  assert.deepEqual(chart.context, []);
  assert.deepEqual(chart.range, { low: 48, high: 79 });
  near(chart.duration, 3, 'duration');
});

test('the beat is counted in the note value of the time signature, and may be fractional', () => {
  const song = makeSong(
    [[0, 100, 60, 'R'], [360, 100, 62, 'R'], [720, 100, 64, 'R'], [1440, 100, 65, 'R'], [1440 + 600, 100, 67, 'R']],
    { timeSignatures: [{ tick: 0, num: 6, den: 8 }] },
  );
  const chart = buildChart(song);
  assert.deepEqual(chart.steps.map((step) => [step.bar, step.beat]), [[1, 1], [1, 2.5], [1, 4], [2, 1], [2, 3.5]]);
  assert.deepEqual(chart.bars.map((bar) => [bar.number, bar.tick, bar.num, bar.den]), [[1, 0, 6, 8], [2, 1440, 6, 8]]);
});

test('the chord of a step is the label in force, null before the first one', () => {
  const song = makeSong(
    [[0, 100, 60, 'R'], [BEAT, 100, 62, 'R'], [BAR - 100, 100, 64, 'R'], [BAR, 100, 65, 'R'], [2 * BAR, 100, 67, 'R']],
    { chords: [{ tick: BEAT, symbol: 'C' }, { tick: BAR, symbol: 'N.C.' }, { tick: BAR + BEAT, symbol: 'F/A' }] },
  );
  assert.deepEqual(buildChart(song).steps.map((step) => step.chord), [null, 'C', 'C', 'N.C.', 'F/A']);
  // A rolled chord is placed where its first note is.
  const rolled = makeSong([[BAR - 10, 100, 60, 'R'], [BAR + 10, 100, 64, 'R']], {
    chords: [{ tick: 0, symbol: 'G' }, { tick: BAR, symbol: 'C' }],
  });
  assert.deepEqual(buildChart(rolled).steps.map((step) => [step.chord, step.bar]), [['G', 1]]);
  assert.deepEqual(buildChart(makeSong([[0, 100, 60, 'R']])).steps.map((step) => step.chord), [null]);
});

// --------------------------------------------------------------- bars

test('a pickup bar is bar 0 and the bars after it count from 1', () => {
  const song = makeSong(
    [[0, 200, 65, 'R'], [240, 200, 67, 'R'], [BEAT, 200, 70, 'R'], [BEAT + 3 * BEAT + 240, 200, 72, 'R'], [BEAT + BAR, 200, 73, 'R']],
    { timeSignatures: [{ tick: 0, num: 1, den: 4 }, { tick: BEAT, num: 4, den: 4 }] },
  );
  const chart = buildChart(song);
  assert.deepEqual(
    chart.bars.map((bar) => [bar.number, bar.tick, bar.num, bar.den]),
    [[0, 0, 1, 4], [1, BEAT, 4, 4], [2, BEAT + BAR, 4, 4]],
  );
  assert.deepEqual(chart.bars.map((bar) => round(bar.time)), [0, 0.5, 2.5]);
  assert.deepEqual(chart.steps.map((step) => [step.bar, step.beat]), [[0, 1], [0, 1.5], [1, 1], [1, 4.5], [2, 1]]);
  assert.deepEqual([chart.sections[0].firstBar, chart.sections[0].lastBar], [0, 2]);
});

test('a pickup can be any bar shorter than the ones that follow', () => {
  const pickupOf = (timeSignatures) =>
    buildChart(makeSong([[0, 100, 60, 'R'], [3 * BAR, 100, 62, 'R']], { timeSignatures })).bars[0].number === 0;
  assert.equal(pickupOf([{ tick: 0, num: 3, den: 8 }, { tick: 720, num: 6, den: 8 }]), true, 'three eighths before 6/8');
  assert.equal(pickupOf([{ tick: 0, num: 2, den: 4 }, { tick: 2 * BEAT, num: 3, den: 4 }]), true, 'two beats before 3/4');
  assert.equal(pickupOf([{ tick: 0, num: 1, den: 8 }, { tick: 240, num: 4, den: 4 }]), true, 'an eighth before 4/4');
});

test('a first bar is not a pickup when it is not shorter, or when its time signature lasts longer than a bar', () => {
  const numbers = (timeSignatures) =>
    buildChart(makeSong([[0, 100, 60, 'R'], [3 * BAR, 100, 62, 'R']], { timeSignatures })).bars.map((bar) => bar.number);
  assert.deepEqual(numbers([{ tick: 0, num: 4, den: 4 }]), [1, 2, 3, 4], 'one time signature');
  assert.deepEqual(numbers([{ tick: 0, num: 4, den: 4 }, { tick: BAR, num: 3, den: 4 }]).slice(0, 3), [1, 2, 3], 'a longer bar first');
  assert.deepEqual(
    numbers([{ tick: 0, num: 4, den: 4 }, { tick: BAR, num: 2, den: 2 }]).slice(0, 3),
    [1, 2, 3],
    'a bar of the same length first',
  );
  assert.deepEqual(
    numbers([{ tick: 0, num: 2, den: 4 }, { tick: 2 * BAR / 2 * 2, num: 4, den: 4 }]).slice(0, 3),
    [1, 2, 3],
    'two bars of 2/4 first',
  );
  assert.deepEqual(
    numbers([{ tick: 0, num: 2, den: 4 }, { tick: BEAT, num: 4, den: 4 }]).slice(0, 3),
    [1, 2, 3],
    'half a bar of 2/4 first',
  );
});

test('a change of time signature starts a new bar', () => {
  const song = makeSong([[0, 100, 60, 'R'], [BAR + 3 * BEAT, 100, 62, 'R'], [BAR + 3 * BEAT + 720, 100, 64, 'R']], {
    timeSignatures: [{ tick: 0, num: 4, den: 4 }, { tick: BAR, num: 3, den: 4 }, { tick: BAR + 3 * BEAT, num: 6, den: 8 }],
  });
  const chart = buildChart(song);
  assert.deepEqual(
    chart.bars.map((bar) => [bar.number, bar.tick, bar.num, bar.den]),
    [[1, 0, 4, 4], [2, BAR, 3, 4], [3, BAR + 3 * BEAT, 6, 8]],
  );
  assert.deepEqual(chart.steps.map((step) => [step.bar, step.beat]), [[1, 1], [3, 1], [3, 4]]);
});

// ------------------------------------------------------ rolled chords

test('a rolled chord is one step', () => {
  const song = makeSong([[0, 960, 58, 'L'], [12, 948, 61, 'L'], [24, 936, 65, 'L'], [0, 240, 77, 'R'], [BEAT, 240, 75, 'R']]);
  const chart = buildChart(song);
  assert.equal(chart.steps.length, 2);
  const [rolled, plain] = chart.steps;
  assert.equal(rolled.rolled, true);
  assert.equal(rolled.tick, 0);
  assert.deepEqual(rolled.notes.map(tidyNote), [
    { midi: 58, hand: 'L', tick: 0, dur: 960, time: 0, seconds: 1 },
    { midi: 61, hand: 'L', tick: 12, dur: 948, time: 0.0125, seconds: 0.9875 },
    { midi: 65, hand: 'L', tick: 24, dur: 936, time: 0.025, seconds: 0.975 },
    { midi: 77, hand: 'R', tick: 0, dur: 240, time: 0, seconds: 0.25 },
  ]);
  assert.equal(plain.rolled, false);
  assert.deepEqual(plain.held, [58, 61, 65]);
});

test('notes within a 64th note of the first onset are merged, later ones are not', () => {
  const onsets = (ticks, ppq = BEAT) => {
    const song = makeSong(ticks.map((tick, i) => [tick, 100, 60 + i, 'R']), { ppq });
    return buildChart(song).steps.map((step) => step.notes.map((note) => note.tick));
  };
  assert.deepEqual(onsets([0, 30]), [[0, 30]], 'exactly a 64th apart');
  assert.deepEqual(onsets([0, 31]), [[0], [31]]);
  assert.deepEqual(onsets([0, 20, 40]), [[0, 20], [40]], 'the window is measured from the first note of the group');
  assert.deepEqual(onsets([0, 20, 40, 60, 80]), [[0, 20], [40, 60], [80]]);
  assert.deepEqual(onsets([100, 100, 100]), [[100, 100, 100]]);
  assert.deepEqual(onsets([0, 6, 7], 96), [[0, 6], [7]], 'the window follows the resolution of the file');
  const chart = buildChart(
    makeSong([[0, 100, 60, 'R'], [100, 100, 62, 'R'], [130, 100, 64, 'L'], [300, 100, 65, 'R'], [300, 100, 67, 'R']]),
  );
  assert.deepEqual(chart.steps.map((step) => step.rolled), [false, true, false], 'only staggered onsets make a step rolled');
  assert.deepEqual(chart.steps.map((step) => step.tick), [0, 100, 300], 'the step is where its first note is');
});

test('a key that occurs twice in a step is one note of it', () => {
  // The same key in both hands at once, and one hand catching a key twice inside a smear.
  const song = makeSong([
    [0, 200, 60, 'L'], [0, 400, 60, 'R'], [0, 300, 64, 'R'], [BEAT, 10, 72, 'R'], [BEAT + 20, 300, 72, 'R'], [BEAT + 20, 300, 76, 'R'],
  ]);
  const chart = buildChart(song);
  assert.deepEqual(chart.steps.map((step) => step.notes.map(({ midi, hand, tick, dur }) => [midi, hand, tick, dur])), [
    [[60, 'L', 0, 400], [64, 'R', 0, 300]],
    [[72, 'R', BEAT, 320], [76, 'R', BEAT + 20, 300]],
  ]);
  assert.deepEqual(targetFor(chart, 0, 0).notes, [60, 64]);
});

// --------------------------------------------------------------- held

test('held lists the keys still down when a step is struck', () => {
  const song = makeSong([
    [0, BAR, 36, 'L'],
    [0, 2 * BEAT, 55, 'L'],
    [BEAT, BEAT, 72, 'R'], // 36 and 55 are down
    [2 * BEAT, BEAT, 74, 'R'], // 55 and 72 are released at this very tick
    [3 * BEAT, 2 * BEAT, 76, 'R'],
    [BAR, BEAT, 48, 'L'], // 36 is released as this is struck; 76 is still down
    [BAR + BEAT, BEAT, 77, 'R'],
  ]);
  const chart = buildChart(song);
  assert.deepEqual(chart.steps.map((step) => [keys(step), step.held]), [
    [[36, 55], []],
    [[72], [36, 55]],
    [[74], [36]],
    [[76], [36]],
    [[48], [76]],
    [[77], []],
  ]);
});

test('held follows the pedal: notes ring until it comes up', () => {
  const notes = [
    [0, 240, 36, 'L'], // released at 240, under the pedal
    [BEAT, 240, 72, 'R'],
    [2 * BEAT, 240, 74, 'R'],
    [1000, 240, 76, 'R'], // struck as the pedal comes up
    [3 * BEAT, 240, 77, 'R'],
  ];
  const withPedal = buildChart(makeSong(notes, { pedal: [{ down: 10, up: 1000 }] }));
  assert.deepEqual(
    withPedal.steps.map((step) => [step.tick, step.held]),
    [[0, []], [480, [36]], [960, [36, 72]], [1000, [74]], [1440, []]],
  );
  const without = buildChart(makeSong(notes));
  assert.deepEqual(without.steps.map((step) => [step.tick, step.held]), [[0, []], [480, []], [960, []], [1000, [74]], [1440, []]]);
});

test('the pedal only catches what sounds while it is down', () => {
  const song = makeSong(
    [
      [0, 100, 40, 'L'], // over before the pedal goes down
      [150, 100, 43, 'L'], // sounding when it goes down at 200
      [300, 100, 47, 'L'], // struck while it is down
      [450, 500, 50, 'L'], // held by the finger past the pedal coming up at 600
      [600, 100, 52, 'L'], // struck as the pedal changes: caught by the second press
      [700, 50, 72, 'R'],
      [1000, 50, 74, 'R'],
      [1200, 50, 76, 'R'],
    ],
    { pedal: [{ down: 200, up: 600 }, { down: 600, up: 1100 }] },
  );
  const chart = buildChart(song);
  assert.deepEqual(chart.steps.map((step) => [step.tick, step.held]), [
    [0, []],
    [150, []],
    [300, [43]],
    [450, [43, 47]],
    [600, [50]],
    [700, [50, 52]],
    [1000, [50, 52, 72]], // the long note was let go under the second press
    [1200, []],
  ]);
});

test('a key struck again is not held, and its earlier note does not linger', () => {
  const song = makeSong([[0, BAR, 48, 'L'], [0, BAR, 55, 'L'], [2 * BEAT, BEAT, 48, 'L'], [3 * BEAT + 100, 100, 72, 'R']]);
  const chart = buildChart(song);
  assert.deepEqual(chart.steps.map((step) => [keys(step), step.held]), [[[48, 55], []], [[48], [55]], [[72], [55]]]);
  // Under the pedal the struck key rings on as one key, not two.
  const pedalled = buildChart({ ...song, pedal: [{ down: 0, up: BAR }] });
  assert.deepEqual(pedalled.steps.map((step) => step.held), [[], [55], [48, 55]]);
});

test('a key struck by both hands at once is held for as long as either holds it', () => {
  for (const [left, right] of [[4 * BEAT, BEAT], [BEAT, 4 * BEAT]]) {
    const song = makeSong([[0, left, 60, 'L'], [0, right, 60, 'R'], [2 * BEAT, BEAT, 67, 'R'], [4 * BEAT, BEAT, 69, 'R']]);
    assert.deepEqual(
      buildChart(song).steps.map((step) => step.held),
      [[], [60], []],
      `held for ${left} ticks by the left hand and ${right} by the right`,
    );
  }
  // Each hand on its own holds the key for as long as it does itself.
  const song = makeSong([[0, 4 * BEAT, 60, 'L'], [0, BEAT, 60, 'R'], [2 * BEAT, BEAT, 67, 'R'], [2 * BEAT, BEAT, 43, 'L']]);
  assert.deepEqual(buildChart(song, { hands: 'left' }).steps.map((step) => step.held), [[], [60]]);
  assert.deepEqual(buildChart(song, { hands: 'right' }).steps.map((step) => step.held), [[], []]);
});

test('held counts only the hands being practised', () => {
  const song = makeSong([[0, BAR, 36, 'L'], [0, BAR, 72, 'R'], [BEAT, BEAT, 76, 'R'], [2 * BEAT, BEAT, 48, 'L']]);
  assert.deepEqual(buildChart(song).steps.map((step) => step.held), [[], [36, 72], [36, 72]]);
  assert.deepEqual(buildChart(song, { hands: 'right' }).steps.map((step) => step.held), [[], [72]]);
  assert.deepEqual(buildChart(song, { hands: 'left' }).steps.map((step) => step.held), [[], [36]]);
});

// -------------------------------------------------------------- hands

test('one hand can be practised with the other as context', () => {
  const song = makeSong([
    [0, BAR, 36, 'L'],
    [0, BEAT, 72, 'R'],
    [BEAT, BEAT, 74, 'R'],
    [2 * BEAT, BEAT, 43, 'L'],
    [2 * BEAT + 12, BEAT, 52, 'L'],
    [3 * BEAT, 3 * BEAT, 76, 'R'],
  ]);
  const both = buildChart(song);
  assert.deepEqual(both.steps.map(keys), [[36, 72], [74], [43, 52], [76]]);
  assert.deepEqual(both.context, []);

  const right = buildChart(song, { hands: 'right' });
  assert.equal(right.hands, 'right');
  assert.deepEqual(right.steps.map(keys), [[72], [74], [76]]);
  assert.deepEqual(right.steps.map((step) => step.index), [0, 1, 2]);
  assert.ok(right.steps.every((step) => step.notes.every((note) => note.hand === 'R')));
  assert.deepEqual(right.context.map(tidyNote), [
    { midi: 36, hand: 'L', tick: 0, dur: BAR, time: 0, seconds: 2 },
    { midi: 43, hand: 'L', tick: 2 * BEAT, dur: BEAT, time: 1, seconds: 0.5 },
    { midi: 52, hand: 'L', tick: 2 * BEAT + 12, dur: BEAT, time: 1.0125, seconds: 0.5 },
  ]);

  const left = buildChart(song, { hands: 'left' });
  assert.deepEqual(left.steps.map(keys), [[36], [43, 52]]);
  assert.deepEqual(left.steps.map((step) => step.rolled), [false, true]);
  assert.deepEqual(left.context.map((note) => [note.midi, note.hand]), [[72, 'R'], [74, 'R'], [76, 'R']]);

  // Range and duration are those of the whole arrangement, whichever hand is practised.
  for (const chart of [both, right, left]) {
    assert.deepEqual(chart.range, { low: 36, high: 76 });
    near(chart.duration, 3, 'duration');
    assert.equal(chart.bars.length, 2);
  }
});

// ----------------------------------------- the keys of the other hand

// What `also` has to list for a step, the slow way: every key the other hand strikes from a 64th
// note before the step before it up to the step after it, and every key the step before it had
// to leave out because it strikes that key itself; without the step's own keys. The lists of a
// chart are worked out together, since each goes by what the one before it left out.
const slowLists = new WeakMap();
function alsoAround(chart, index) {
  if (!slowLists.has(chart)) {
    const spread = chart.song.ppq / 16;
    let leftOut = [];
    const lists = chart.steps.map((step, i) => {
      const from = i > 0 ? chart.steps[i - 1].tick - spread : -Infinity;
      const to = i + 1 < chart.steps.length ? chart.steps[i + 1].tick : Infinity;
      const around = [...chart.context.filter((note) => note.tick >= from && note.tick < to).map((note) => note.midi), ...leftOut];
      const own = keys(step);
      leftOut = around.filter((midi) => own.includes(midi));
      return [...new Set(around.filter((midi) => !own.includes(midi)))].sort((a, b) => a - b);
    });
    slowLists.set(chart, lists);
  }
  return slowLists.get(chart)[index];
}

test('also lists what the other hand strikes around a step, from the step before it to the step after it', () => {
  const song = makeSong([
    [0, BEAT, 72, 'R'],
    [BEAT, BEAT, 74, 'R'],
    [2 * BEAT, BEAT, 76, 'R'],
    [3 * BEAT, BEAT, 77, 'R'],
    [4 * BEAT, BEAT, 79, 'R'],
    [BEAT - 31, 60, 40, 'L'], // more than a 64th note before the second step
    [BEAT - 30, 60, 41, 'L'], // a 64th note before it: as early as a chord struck with it may begin
    [BEAT, 60, 43, 'L'], // with it
    [BEAT + 240, 60, 45, 'L'], // after it
    [2 * BEAT - 1, 60, 47, 'L'], // just before the third step
    [2 * BEAT, 60, 48, 'L'], // with the third step
  ]);
  const chart = buildChart(song, { hands: 'right' });
  assert.deepEqual(chart.steps.map(keys), [[72], [74], [76], [77], [79]]);
  assert.deepEqual(chart.steps.map((step) => step.also), [
    [40, 41], // up to the second step, not what is struck with it
    [40, 41, 43, 45, 47], // from the first step to the third
    [41, 43, 45, 47, 48], // from a 64th note before the second step
    [47, 48], // from a 64th note before the third: what was struck just before it may be its chord
    [], // the other hand has nothing after that
  ]);
  chart.steps.forEach((step, i) => assert.deepEqual(step.also, alsoAround(chart, i), `step ${i}`));
});

test('the first also list starts with the song and the last one goes on to its end', () => {
  const song = makeSong([
    [0, BEAT, 36, 'L'],
    [BEAT, BEAT, 38, 'L'],
    [4 * BEAT, BEAT, 72, 'R'],
    [5 * BEAT, BEAT, 74, 'R'],
    [6 * BEAT, BEAT, 76, 'R'],
    [6 * BEAT + 240, BEAT, 40, 'L'],
    [12 * BEAT, BEAT, 41, 'L'],
  ]);
  const chart = buildChart(song, { hands: 'right' });
  assert.deepEqual(chart.steps.map((step) => step.also), [[36, 38], [], [40, 41]]);
  // With one step there is no step before or after: the list is the whole of the other hand.
  const one = buildChart(
    makeSong([[0, BEAT, 36, 'L'], [BEAT, BEAT, 72, 'R'], [2 * BEAT, BEAT, 38, 'L'], [3 * BEAT, BEAT, 36, 'L']]), { hands: 'right' },
  );
  assert.deepEqual(one.steps.map((step) => step.also), [[36, 38]]);
  // And a hand with nothing to play has no steps to put a list on.
  assert.deepEqual(buildChart(makeSong([[0, BEAT, 36, 'L']]), { hands: 'right' }).steps, []);
});

test('also names each key once, in ascending order, and never one of the step\'s own keys', () => {
  const song = makeSong([
    [0, BEAT, 60, 'L'],
    [0, BEAT, 72, 'R'],
    [BEAT, BEAT, 60, 'R'], // the right hand comes to the key the left hand has around it
    [BEAT, 240, 64, 'L'],
    [BEAT + 120, 120, 55, 'L'],
    [BEAT + 240, 120, 60, 'L'],
    [BEAT + 360, 120, 55, 'L'],
    [2 * BEAT, BEAT, 76, 'R'],
    [2 * BEAT, BEAT, 48, 'L'],
  ]);
  const chart = buildChart(song, { hands: 'right' });
  assert.deepEqual(chart.steps.map(keys), [[72], [60], [76]]);
  assert.deepEqual(chart.steps.map((step) => step.also), [[60], [55, 64], [48, 55, 60, 64]]);
  // The other way round, the left hand's own steps and the right hand around them.
  const left = buildChart(song, { hands: 'left' });
  left.steps.forEach((step, i) => {
    assert.deepEqual(step.also, alsoAround(left, i), `step ${i}`);
    assert.ok(step.also.every((midi) => !keys(step).includes(midi)), `step ${i} lists a key of its own`);
  });
  assert.deepEqual(left.steps.map(keys), [[60], [64], [55], [60], [55], [48]]);
  assert.deepEqual(left.steps.map((step) => step.also), [[72], [60, 72], [60], [], [], [76]]);
});

test('a key that both hands strike around a step is listed by the step after it', () => {
  // The left hand has a C major chord a bar in; the right hand touches the G of that chord just
  // before it. Whoever plays both strikes that G twice, and the second strike may land when the
  // chord is complete and the next step is the one waited for.
  const notes = [
    [0, 400, 36, 'L'],
    [BAR, 400, 48, 'L'],
    [BAR, 400, 52, 'L'],
    [BAR, 400, 55, 'L'],
    [2 * BAR, 400, 41, 'L'],
    [3 * BAR, 400, 43, 'L'],
    [0, 200, 60, 'R'],
    [2 * BEAT, 200, 57, 'R'],
    [BAR - 120, 100, 55, 'R'],
    [BAR, 200, 64, 'R'],
    [BAR + 2 * BEAT, 200, 62, 'R'],
    [2 * BAR, 200, 65, 'R'],
  ];
  const chart = buildChart(makeSong(notes), { hands: 'left' });
  assert.deepEqual(chart.steps.map(keys), [[36], [48, 52, 55], [41], [43]]);
  assert.deepEqual(chart.steps.map((step) => step.also), [
    [55, 57, 60],
    [57, 60, 62, 64], // not the G: the chord strikes it
    [55, 62, 64, 65], // the G, which the right hand struck long before this step's stretch begins
    [65], // and no longer
  ]);
  chart.steps.forEach((step, i) => assert.deepEqual(step.also, alsoAround(chart, i), `step ${i}`));

  // A step that strikes the key again passes it on: the late strike counts for that step, and
  // its own strike of the key is then the one left over.
  const struckAgain = [...notes.filter(([tick]) => tick !== 2 * BAR), [2 * BAR, 400, 55, 'L'], [2 * BAR, 200, 65, 'R']];
  const again = buildChart(makeSong(struckAgain), { hands: 'left' });
  assert.deepEqual(again.steps.map(keys), [[36], [48, 52, 55], [55], [43]]);
  assert.deepEqual(again.steps.map((step) => step.also), [[55, 57, 60], [57, 60, 62, 64], [62, 64, 65], [55, 65]]);
  again.steps.forEach((step, i) => assert.deepEqual(step.also, alsoAround(again, i), `step ${i}, key struck again`));

  // Nothing is passed on from a step that has the key to itself, nor with both hands practised.
  const withoutIt = notes.filter(([tick, , midi, hand]) => !(hand === 'R' && midi === 55 && tick === BAR - 120));
  const alone = buildChart(makeSong(withoutIt), { hands: 'left' });
  assert.deepEqual(alone.steps.map((step) => step.also), [[57, 60], [57, 60, 62, 64], [62, 64, 65], [65]]);
  assert.ok(buildChart(makeSong(notes)).steps.every((step) => step.also.length === 0));
});

test('with both hands practised no step has keys of another hand', () => {
  const song = makeSong([[0, BAR, 36, 'L'], [0, BEAT, 72, 'R'], [BEAT, BEAT, 74, 'R'], [2 * BEAT, BEAT, 43, 'L']]);
  assert.deepEqual(buildChart(song).steps.map((step) => step.also), [[], [], []]);
  assert.deepEqual(buildChart(song, { hands: 'both' }).steps.map((step) => step.also), [[], [], []]);
  assert.deepEqual(buildChart(song, { hands: 'right' }).steps.map((step) => step.also), [[36], [36, 43]]);
  assert.deepEqual(buildChart(song, { hands: 'left' }).steps.map((step) => step.also), [[72, 74], [72, 74]]);
});

test('also follows a rolled chord and a transposition', () => {
  const song = makeSong([
    [0, BEAT, 72, 'R'],
    [BEAT, BEAT, 48, 'L'],
    [BEAT + 20, BEAT, 52, 'L'],
    [BEAT + 30, BEAT, 74, 'R'], // struck with the end of the left hand's roll: one step with it for both hands
    [2 * BEAT, BEAT, 107, 'L'],
    [3 * BEAT, BEAT, 76, 'R'],
  ]);
  const right = buildChart(song, { hands: 'right' });
  assert.deepEqual(
    right.steps.map((step) => [step.tick, step.also]),
    [[0, [48, 52]], [BEAT + 30, [48, 52, 107]], [3 * BEAT, [48, 52, 107]]],
  );
  const up = buildChart(song, { hands: 'right', transpose: 2 });
  // B7 moved up two semitones is off the piano and is left out, as it is left out of the notes.
  assert.deepEqual(up.steps.map((step) => step.also), [[50, 54], [50, 54], [50, 54]]);
  assert.deepEqual(up.context.map((note) => note.midi), [50, 54]);
});

test('options that make no sense are refused', () => {
  const song = makeSong([[0, 100, 60, 'R']]);
  for (const hands of ['R', 'Both', '', null, 1, ['right']]) {
    assert.throws(() => buildChart(song, { hands }), RangeError, `hands ${JSON.stringify(hands)}`);
  }
  for (const transpose of [0.5, NaN, Infinity, '2', null]) {
    assert.throws(() => buildChart(song, { transpose }), RangeError, `transpose ${transpose}`);
  }
  assert.doesNotThrow(() => buildChart(song, {}));
  assert.doesNotThrow(() => buildChart(song, { hands: undefined, transpose: undefined }));
});

// ---------------------------------------------------------- transpose

test('transposing moves every note, the key and the chord symbols', () => {
  const song = makeSong([[0, BAR, 46, 'L'], [0, BAR, 49, 'L'], [0, BEAT, 70, 'R'], [BEAT, BEAT, 73, 'R']], {
    key: { tonic: 'Bb', mode: 'minor', accidentals: -5 },
    chords: [{ tick: 0, symbol: 'Bbm' }, { tick: BEAT, symbol: 'F/A' }, { tick: 2 * BEAT, symbol: 'N.C.' }],
  });
  const untouched = structuredClone(song);

  const up = buildChart(song, { transpose: 2 });
  assert.equal(up.transpose, 2);
  assert.deepEqual(up.steps.map(keys), [[48, 51, 72], [75]]);
  assert.deepEqual(up.steps.map((step) => step.held), [[], [48, 51]]);
  assert.deepEqual(up.steps.map((step) => step.chord), ['Cm', 'G/B']);
  assert.deepEqual(up.song.key, { tonic: 'C', mode: 'minor', accidentals: -3 });
  assert.deepEqual(up.song.chords, [{ tick: 0, symbol: 'Cm' }, { tick: BEAT, symbol: 'G/B' }, { tick: 2 * BEAT, symbol: 'N.C.' }]);
  assert.deepEqual(up.song.notes.map((note) => note.midi), [48, 51, 72, 75]);
  assert.deepEqual(up.range, { low: 48, high: 75 });
  assert.deepEqual(targetFor(up, 0, 0).notes, [48, 51, 72]);
  assert.deepEqual(song, untouched, 'the song itself is left alone');
  assert.notEqual(up.song, song);
  assert.equal(up.song.title, song.title);

  // Sharps when the new key has sharps.
  const sharp = buildChart(song, { transpose: 1 });
  assert.deepEqual(sharp.song.key, { tonic: 'B', mode: 'minor', accidentals: 2 });
  assert.deepEqual(sharp.song.chords.map((chord) => chord.symbol), ['Bm', 'F#/A#', 'N.C.']);
  const down = buildChart(song, { transpose: -3, hands: 'left' });
  assert.deepEqual(down.song.key, { tonic: 'G', mode: 'minor', accidentals: -2 });
  assert.deepEqual(down.steps.map(keys), [[43, 46]]);
  assert.deepEqual(down.context.map((note) => note.midi), [67, 70]);
  assert.deepEqual(down.steps[0].chord, 'Gm');

  const same = buildChart(song, { transpose: 0 });
  assert.equal(same.song, song, 'no transposition, no copy');
  const noKey = buildChart({ ...song, key: null }, { transpose: 1 });
  assert.equal(noKey.song.key, null);
  assert.deepEqual(noKey.song.chords.map((chord) => chord.symbol), ['Bm', 'Gb/Bb', 'N.C.'], 'flats when the key is not known');
});

test('a transposed chart spells its chords for the new key, and a slash bass as a note of its chord', () => {
  // B flat minor: its dominant over the third, its tonic over the fifth and the chord on its sixth degree.
  const song = makeSong([[0, BAR, 45, 'L']], {
    key: { tonic: 'Bb', mode: 'minor', accidentals: -5 },
    chords: [{ tick: 0, symbol: 'F/A' }, { tick: BEAT, symbol: 'Bbm/F' }, { tick: 2 * BEAT, symbol: 'Gb' }],
  });
  const symbols = (transpose) => buildChart(song, { transpose }).song.chords.map((chord) => chord.symbol).join(' ');
  assert.deepEqual([-6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6].map(symbols), [
    'B/D# Em/B C',
    'C/E Fm/C Db',
    'C#/E# F#m/C# D',
    'D/F# Gm/D Eb',
    'D#/G G#m/D# E', // the third of D sharp is F double sharp, which a symbol cannot say
    'E/G# Am/E F',
    'F#/A# Bm/F# G',
    'G/B Cm/G Ab',
    'G#/B# C#m/G# A',
    'A/C# Dm/A Bb',
    'Bb/D Ebm/Bb Cb', // E flat minor has six flats, and its sixth degree is C flat
    'B/D# Em/B C',
  ]);
});

test('notes that a transposition would push off the piano are left out', () => {
  const song = makeSong([[0, BEAT, 21, 'L'], [0, BEAT, 60, 'R'], [BEAT, BEAT, 108, 'R'], [2 * BEAT, BEAT, 22, 'L']]);
  assert.deepEqual(buildChart(song, { transpose: -1 }).steps.map(keys), [[59], [107], [21]]);
  assert.deepEqual(buildChart(song, { transpose: 1 }).steps.map(keys), [[22, 61], [23]]);
  const gone = buildChart(song, { transpose: 200 });
  assert.deepEqual(gone.steps, []);
  assert.deepEqual(gone.range, { low: 60, high: 60 });
  assert.equal(gone.duration, 0);
});

// ----------------------------------------------------------- sections

test('sections get unique names, and know their steps and bars', () => {
  const labels = ['Chorus', 'Verse 1', 'Pre-Chorus', 'Chorus', 'Verse 2', 'Pre-Chorus', 'Chorus', 'Bridge'];
  const song = makeSong(
    labels.flatMap((_, i) => [[i * 2 * BAR, BEAT, 60 + i, 'R'], [i * 2 * BAR + BAR, BEAT, 48 + i, 'L']]),
    { sections: labels.map((label, i) => ({ label, tick: i * 2 * BAR })) },
  );
  const chart = buildChart(song);
  const names = ['Chorus 1', 'Verse 1', 'Pre-Chorus 1', 'Chorus 2', 'Verse 2', 'Pre-Chorus 2', 'Chorus 3', 'Bridge'];
  assert.deepEqual(chart.sections.map((section) => section.name), names);
  assert.deepEqual(chart.sections.map((section) => section.label), labels);
  assert.deepEqual(chart.sections[3], {
    label: 'Chorus', name: 'Chorus 2', tick: 6 * BAR, time: 12, firstStep: 6, lastStep: 7, firstBar: 7, lastBar: 8,
  });
  assert.deepEqual(chart.sections.map((section) => [section.firstStep, section.lastStep]), labels.map((_, i) => [2 * i, 2 * i + 1]));
  assert.deepEqual(chart.sections.map((section) => [section.firstBar, section.lastBar]), labels.map((_, i) => [2 * i + 1, 2 * i + 2]));
  assert.deepEqual(chart.steps.map((step) => step.section), labels.flatMap((_, i) => [i, i]));
});

test('section names stay unique when labels already end in numbers', () => {
  const names = (labels) => {
    const song = makeSong(labels.map((_, i) => [i * BAR, BEAT, 60, 'R']), {
      sections: labels.map((label, i) => ({ label, tick: i * BAR })),
    });
    return buildChart(song).sections.map((section) => section.name);
  };
  assert.deepEqual(names(['Intro', 'Verse', 'Outro']), ['Intro', 'Verse', 'Outro']);
  assert.deepEqual(names(['Verse 1', 'Verse 1', 'Verse 1']), ['Verse 1', 'Verse 1 (2)', 'Verse 1 (3)']);
  assert.deepEqual(names(['Chorus', 'Chorus', 'Chorus 2']), ['Chorus 1', 'Chorus 2', 'Chorus 2 (2)']);
  assert.deepEqual(names(['Chorus 2', 'Chorus', 'Chorus']), ['Chorus 2', 'Chorus 1', 'Chorus (2)']);
  assert.deepEqual(names(['A', 'A', 'A 1', 'A 2', 'A']).length, new Set(names(['A', 'A', 'A 1', 'A 2', 'A'])).size);
});

test('section names follow the rule whatever the labels, also a thousand that are chosen to collide', () => {
  // The rule of ChartSection, the slow way: a name that is taken already gets the first '(n)' that is free.
  const slowNames = (labels) => {
    const turn = new Map();
    const taken = new Set();
    return labels.map((label) => {
      const n = (turn.get(label) ?? 0) + 1;
      turn.set(label, n);
      let name = label;
      if (labels.filter((other) => other === label).length > 1) {
        if (!/\d$/.test(label)) name = `${label} ${n}`;
        else if (n > 1) name = `${label} (${n})`;
      }
      for (let copy = 2; taken.has(name); copy++) name = `${label} (${copy})`;
      taken.add(name);
      return name;
    });
  };
  const names = (labels) => {
    const song = makeSong(labels.map((_, i) => [i * BEAT, BEAT, 60, 'R']), {
      sections: labels.map((label, i) => ({ label, tick: i * BEAT })),
    });
    return buildChart(song).sections.map((section) => section.name);
  };
  const random = rng(7);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const lists = [
    ['A', 'A 2', 'A', 'A (2)', 'A', 'A 2', 'A (2)', 'A 2 (2)', 'A'],
    ['B 1', 'B', 'B', 'B 1', 'B (2)', 'B', 'B 1 (2)', 'B 1'],
    // Every '(n)' taken before the label that will ask for one comes round, again and again.
    [
      ...Array.from({ length: 300 }, (_, i) => `A (${i + 2})`), ...Array.from({ length: 300 }, () => 'A 2'),
      ...Array.from({ length: 400 }, () => 'A'),
    ],
    [...Array.from({ length: 500 }, (_, i) => `Verse 1 (${2 * i})`), ...Array.from({ length: 500 }, () => 'Verse 1')],
    ...Array.from({ length: 30 }, () =>
      Array.from({ length: 40 }, () => pick(['A', 'A 1', 'A 2', 'A (2)', 'A 2 (2)', 'B', 'B 2', 'A (3)'])),
    ),
  ];
  for (const labels of lists) {
    const found = names(labels);
    assert.deepEqual(found, slowNames(labels), `the names of ${labels.length} sections, the first called ${labels[0]}`);
    assert.equal(new Set(found).size, labels.length, 'no name twice');
  }
});

test('sections without steps are left out, and names do not change with the hands', () => {
  const song = makeSong([[0, BEAT, 72, 'R'], [BAR, BEAT, 48, 'L'], [2 * BAR, BEAT, 74, 'R'], [3 * BAR, BEAT, 50, 'L']], {
    sections: [
      { label: 'Chorus', tick: 0 }, { label: 'Chorus', tick: BAR }, { label: 'Chorus', tick: 2 * BAR }, { label: 'Outro', tick: 3 * BAR },
    ],
  });
  const both = buildChart(song);
  assert.deepEqual(both.sections.map((section) => section.name), ['Chorus 1', 'Chorus 2', 'Chorus 3', 'Outro']);
  const right = buildChart(song, { hands: 'right' });
  assert.deepEqual(
    right.sections.map((section) => [section.name, section.firstStep, section.lastStep, section.firstBar, section.lastBar]),
    [['Chorus 1', 0, 0, 1, 1], ['Chorus 3', 1, 1, 3, 3]],
  );
  assert.deepEqual(right.steps.map((step) => step.section), [0, 1]);
  const left = buildChart(song, { hands: 'left' });
  assert.deepEqual(left.sections.map((section) => section.name), ['Chorus 2', 'Outro']);
  assert.deepEqual(left.steps.map((step) => left.sections[step.section].name), ['Chorus 2', 'Outro']);
});

test('what is played before the first section belongs to it', () => {
  const song = makeSong([[0, 200, 65, 'R'], [BEAT, BEAT, 70, 'R'], [BEAT + BAR, BEAT, 72, 'R']], {
    timeSignatures: [{ tick: 0, num: 1, den: 4 }, { tick: BEAT, num: 4, den: 4 }],
    sections: [{ label: 'Verse', tick: BEAT }, { label: 'Chorus', tick: BEAT + BAR }],
  });
  const chart = buildChart(song);
  assert.deepEqual(chart.steps.map((step) => step.section), [0, 0, 1]);
  assert.deepEqual(chart.sections.map(tidySection), [
    { label: 'Verse', name: 'Verse', tick: BEAT, time: 0.5, firstStep: 0, lastStep: 1, firstBar: 0, lastBar: 1 },
    { label: 'Chorus', name: 'Chorus', tick: BEAT + BAR, time: 2.5, firstStep: 2, lastStep: 2, firstBar: 2, lastBar: 2 },
  ]);
});

// --------------------------------------------------------------- time

test('ticks and seconds convert both ways through tempo changes', () => {
  const tempo = [{ tick: 0, bpm: 120 }, { tick: 2 * BEAT, bpm: 60 }, { tick: 4 * BEAT, bpm: 240 }];
  const song = makeSong([[BEAT, 2 * BEAT, 60, 'R'], [3 * BEAT, BEAT, 62, 'R']], { tempo });
  const chart = buildChart(song);
  const pairs = [
    [0, 0], [BEAT, 0.5], [2 * BEAT, 1], [3 * BEAT, 2], [4 * BEAT, 3], [5 * BEAT, 3.25], [100 * BEAT, 27], [-BEAT, -0.5], [720, 0.75],
    [1200, 1.5],
  ];
  for (const [tick, seconds] of pairs) {
    near(chart.tickToTime(tick), seconds, `tickToTime(${tick})`);
    near(chart.timeToTick(seconds), tick, `timeToTick(${seconds})`);
  }
  // A note that lasts across a tempo change is as long as both tempos make it.
  assert.deepEqual(chart.steps.map((step) => [round(step.time), round(step.notes[0].seconds)]), [[0.5, 1.5], [2, 1]]);
  near(chart.duration, 3, 'duration');
  for (let tick = -1000; tick < 5000; tick += 137) near(chart.timeToTick(chart.tickToTime(tick)), tick, `round trip of ${tick}`);
});

test('ticks and seconds convert both ways through thousands of tempo changes', () => {
  const random = rng(11);
  const tempo = [{ tick: 0, bpm: 120 }];
  for (let i = 1; i < 5000; i++) {
    tempo.push({ tick: tempo[i - 1].tick + 1 + Math.floor(random() * 300), bpm: 30 + Math.floor(random() * 2400) / 10 });
  }
  const end = tempo[tempo.length - 1].tick;
  const song = makeSong([[0, end + BAR, 60, 'R'], [end, BEAT, 62, 'R']], { tempo });
  const chart = buildChart(song);
  // The slow way: every stretch of one tempo up to the tick, added up.
  const slowTime = (tick) => {
    let seconds = 0;
    for (let i = 0; i < tempo.length; i++) {
      const from = i === 0 ? -Infinity : tempo[i].tick;
      const to = i + 1 < tempo.length ? tempo[i + 1].tick : Infinity;
      if (tick <= from) break;
      seconds += ((Math.min(tick, to) - Math.max(from, 0)) * 60) / (tempo[i].bpm * BEAT);
    }
    return seconds;
  };
  const close = (actual, expected, label) => {
    assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `${label}: ${actual} is not ${expected}`);
  };
  const ticks = [
    -BEAT, 0, 1, end - 1, end, end + 1, end + 10 * BAR, ...tempo.slice(1, 200).flatMap(({ tick }) => [tick - 1, tick, tick + 0.5]),
  ];
  for (let i = 0; i < 2000; i++) ticks.push(random() * (end + BAR));
  for (const tick of ticks) {
    const seconds = chart.tickToTime(tick);
    close(seconds, tick < 0 ? (tick * 60) / (120 * BEAT) : slowTime(tick), `tickToTime(${tick})`);
    close(chart.timeToTick(seconds), tick, `timeToTick(tickToTime(${tick}))`);
  }
  close(chart.steps[1].time, slowTime(end), 'the time of the last step');
  close(chart.duration, slowTime(end + BAR), 'duration');
  // Time never runs backwards, whatever the tempo does.
  for (let i = 1; i < tempo.length; i++) assert.ok(chart.tickToTime(tempo[i].tick) > chart.tickToTime(tempo[i - 1].tick));
});

test('stepAt finds the first step at or after a time', () => {
  const chart = buildChart(makeSong([[BEAT, 100, 60, 'R'], [2 * BEAT, 100, 62, 'R'], [4 * BEAT, 100, 64, 'R']]));
  assert.deepEqual(chart.steps.map((step) => round(step.time)), [0.5, 1, 2]);
  assert.equal(chart.stepAt(-5), 0);
  assert.equal(chart.stepAt(0), 0);
  assert.equal(chart.stepAt(0.5), 0);
  assert.equal(chart.stepAt(0.5001), 1);
  assert.equal(chart.stepAt(1), 1);
  assert.equal(chart.stepAt(1.5), 2);
  assert.equal(chart.stepAt(2), 2);
  assert.equal(chart.stepAt(2.0001), 3);
  assert.equal(chart.stepAt(1e9), 3);
  chart.steps.forEach((step) => assert.equal(chart.stepAt(step.time), step.index));
  assert.equal(buildChart(makeSong([])).stepAt(0), 0);
});

// ------------------------------------------------------------ targets

test('targetFor gives the keys to strike, the keys ringing and the targets that follow', () => {
  const song = makeSong([
    [0, BAR, 48, 'L'], [0, BEAT, 76, 'R'], [0, BEAT, 72, 'R'], ...[1, 2, 3, 4, 5, 6].map((i) => [i * BEAT, 240, 72 + i, 'R']),
  ]);
  const chart = buildChart(song);
  assert.equal(chart.steps.length, 7);
  assert.deepEqual(targetFor(chart, 0, 4), {
    id: 0,
    notes: [48, 72, 76],
    held: [],
    also: [],
    then: [
      { id: 1, notes: [73], held: [48], also: [] },
      { id: 2, notes: [74], held: [48], also: [] },
      { id: 3, notes: [75], held: [48], also: [] },
      { id: 4, notes: [76], held: [], also: [] },
    ],
  });
  assert.deepEqual(targetFor(chart, 2, 2), {
    id: 2,
    notes: [74],
    held: [48],
    also: [],
    then: [{ id: 3, notes: [75], held: [48], also: [] }, { id: 4, notes: [76], held: [], also: [] }],
  });
  assert.deepEqual(targetFor(chart, 4, 4).then.map((target) => target.id), [5, 6], 'fewer near the end');
  assert.deepEqual(targetFor(chart, 6, 4), { id: 6, notes: [78], held: [], also: [], then: [] });
  assert.deepEqual(targetFor(chart, 0, 0).then, []);
  assert.deepEqual(targetFor(chart, 0, 100).then.length, 6);
  for (const index of [-1, 7, 1.5, NaN, Infinity, undefined, null, '0', '0x']) {
    assert.equal(targetFor(chart, index, 4), null, `step ${index}`);
  }
});

test('a target can be changed without changing the chart', () => {
  const chart = buildChart(makeSong([[0, BAR, 48, 'L'], [BEAT, BEAT, 72, 'R'], [2 * BEAT, BEAT, 74, 'R']]));
  const target = targetFor(chart, 1, 4);
  target.notes.push(99);
  target.held.length = 0;
  target.also.push(2);
  target.then[0].held.push(1);
  target.then[0].also.push(3);
  assert.deepEqual(targetFor(chart, 1, 4), {
    id: 1, notes: [72], held: [48], also: [], then: [{ id: 2, notes: [74], held: [48], also: [] }],
  });
  // The same for the keys of the other hand, which a chart of one hand has.
  const right = buildChart(
    makeSong([[0, BAR, 48, 'L'], [0, BEAT, 72, 'R'], [BEAT, BEAT, 50, 'L'], [BEAT, BEAT, 74, 'R']]), { hands: 'right' },
  );
  const first = targetFor(right, 0, 4);
  first.also.length = 0;
  first.then[0].also.push(1);
  assert.deepEqual(targetFor(right, 0, 4), {
    id: 0, notes: [72], held: [], also: [48], then: [{ id: 1, notes: [74], held: [], also: [48, 50] }],
  });
  assert.deepEqual(right.steps.map((step) => step.also), [[48], [48, 50]]);
});

test('targets carry the keys of the other hand, and none where the chart names none', () => {
  const song = makeSong([
    [0, BEAT, 41, 'L'], [0, BEAT, 72, 'R'], [BEAT, BEAT, 74, 'R'], [BEAT + 240, 240, 43, 'L'], [2 * BEAT, BEAT, 76, 'R'],
    [3 * BEAT, BEAT, 77, 'R'],
  ]);
  const chart = buildChart(song, { hands: 'right' });
  assert.deepEqual(targetFor(chart, 1, 2), {
    id: 1,
    notes: [74],
    held: [],
    also: [41, 43],
    then: [{ id: 2, notes: [76], held: [], also: [43] }, { id: 3, notes: [77], held: [], also: [] }],
  });
  // A chart put together by hand, as tests of other modules do, may have steps without the list.
  const byHand = { steps: [{ index: 0, notes: [{ midi: 60 }], held: [] }, { index: 1, notes: [{ midi: 62 }], held: [60], also: [48] }] };
  assert.deepEqual(targetFor(byHand, 0, 4), {
    id: 0, notes: [60], held: [], also: [], then: [{ id: 1, notes: [62], held: [60], also: [48] }],
  });
});

// ------------------------------------------------- songs made by hand

test('a song written by hand may leave out what it has no use for', () => {
  const chart = buildChart({
    ppq: 96,
    notes: [{ tick: 96, dur: 96, midi: 64, hand: 'R', vel: 90 }, { tick: 0, dur: 96, midi: 60, hand: 'R', vel: 90 }],
  });
  assert.deepEqual(chart.steps.map(tidyStep), [
    {
      index: 0,
      tick: 0,
      time: 0,
      notes: [{ midi: 60, hand: 'R', tick: 0, dur: 96, time: 0, seconds: 0.5 }],
      rolled: false,
      held: [],
      also: [],
      bar: 1,
      beat: 1,
      section: 0,
      chord: null,
    },
    {
      index: 1,
      tick: 96,
      time: 0.5,
      notes: [{ midi: 64, hand: 'R', tick: 96, dur: 96, time: 0.5, seconds: 0.5 }],
      rolled: false,
      held: [],
      also: [],
      bar: 1,
      beat: 2,
      section: 0,
      chord: null,
    },
  ]);
  assert.deepEqual(chart.sections, [{ label: 'Song', name: 'Song', tick: 0, time: 0, firstStep: 0, lastStep: 1, firstBar: 1, lastBar: 1 }]);
  assert.deepEqual(chart.bars, [{ number: 1, tick: 0, time: 0, num: 4, den: 4 }]);
  near(chart.duration, 1, 'duration');
  assert.equal(
    buildChart({ ppq: 96, notes: [{ tick: 0, dur: 96, midi: 60, hand: 'R', vel: 90 }] }, { transpose: 12 }).steps[0].notes[0].midi, 72,
  );
});

test('every step of a random song is what a slow reading of the song makes it', () => {
  const random = rng(20240611);
  const whole = (below) => Math.floor(random() * below);
  const pick = (list) => list[whole(list.length)];
  for (let round = 0; round < 40; round++) {
    const ppq = pick([96, 480]);
    const length = ppq * (8 + whole(120));
    const dense = round % 3 === 0;
    const notes = Array.from({ length: 5 + whole(dense ? 400 : 80) }, () => {
      const tick = dense ? whole(length) : (ppq / 4) * whole((4 * length) / ppq) + pick([0, 0, 0, 1, ppq / 16, ppq / 16 + 1]);
      return [tick, 1 + whole(pick([ppq / 4, ppq, 8 * ppq])), pick([21 + whole(88), 55 + whole(12)]), pick(['L', 'R'])];
    });
    // One strike of a key by one hand at a time: what songFromMidi and decodeSong see to.
    const seen = new Set();
    const distinct = notes.filter(([tick, , midi, hand]) => !seen.has(`${tick} ${midi} ${hand}`) && seen.add(`${tick} ${midi} ${hand}`));
    const starts = (count, grid) => [...new Set(Array.from({ length: count }, () => grid * whole(length / grid)))].sort((a, b) => a - b);
    const pedal = [];
    for (let tick = whole(ppq); tick < length && round % 4 !== 3; ) {
      const up = tick + 1 + whole(pick([ppq, 4 * ppq, 16 * ppq]));
      pedal.push({ down: tick, up });
      tick = up + whole(pick([1, 1, ppq]));
    }
    const song = makeSong(distinct, {
      ppq,
      tempo: [{ tick: 0, bpm: 120 }, ...starts(whole(6), ppq).filter((tick) => tick > 0).map((tick) => ({ tick, bpm: 40 + whole(200) }))],
      timeSignatures: [
        { tick: 0, num: pick([3, 4]), den: 4 },
        ...starts(whole(4), 4 * ppq).filter((tick) => tick > 0).map((tick) => ({ tick, num: pick([2, 3, 4, 6]), den: pick([4, 8]) })),
      ],
      sections: starts(1 + whole(8), ppq).map((tick) => ({ label: pick(['Verse', 'Chorus', 'Verse 2', 'Bridge']), tick })),
      chords: starts(whole(30), ppq).map((tick) => ({ tick, symbol: pick(['C', 'Am', 'F/A', 'G7', 'N.C.']) })),
      pedal,
    });
    song.endTick = Math.max(song.endTick, length, ...pedal.map((span) => span.up));
    for (const hands of ['both', 'right', 'left']) {
      const label = `round ${round}, ${hands}`;
      const chart = buildChart(song, { hands });
      const letters = { both: ['L', 'R'], right: ['R'], left: ['L'] }[hands];
      const selected = song.notes.filter((note) => letters.includes(note.hand));
      const ends = soundEnds(selected, song.pedal);
      // The steps: a note goes with the notes before it while it starts within a 64th note of the first of them.
      const groups = [];
      selected.forEach((note, i) => {
        const group = groups[groups.length - 1];
        if (group && note.tick - group[0].note.tick <= ppq / 16) group.push({ note, end: ends[i] });
        else groups.push([{ note, end: ends[i] }]);
      });
      assert.equal(chart.steps.length, groups.length, label);
      const bars = songBars(song);
      groups.forEach((group, i) => {
        const step = chart.steps[i];
        const where = `${label}, step ${i}`;
        const { tick } = group[0].note;
        assert.equal(step.index, i, where);
        assert.equal(step.tick, tick, where);
        const own = [...new Set(group.map(({ note }) => note.midi))].sort((a, b) => a - b);
        assert.deepEqual(keys(step), own, where);
        assert.equal(step.rolled, group.some(({ note }) => note.tick !== tick), where);
        // Held: every key struck in an earlier step whose latest strike still sounds, but for the step's own.
        const held = new Set();
        for (let midi = 21; midi <= 108; midi++) {
          if (own.includes(midi)) continue;
          for (let j = i - 1; j >= 0; j--) {
            const strikes = groups[j].filter(({ note }) => note.midi === midi);
            if (strikes.length === 0) continue;
            if (Math.max(...strikes.map(({ end }) => end)) > tick) held.add(midi);
            break;
          }
        }
        assert.deepEqual(step.held, [...held].sort((a, b) => a - b), `${where}: held`);
        assert.deepEqual(step.also, alsoAround(chart, i), `${where}: also`);
        const barIndex = bars.findLastIndex((bar) => bar.tick <= tick);
        assert.equal(step.bar, chart.bars[barIndex].number, `${where}: bar`);
        near(step.beat, 1 + ((tick - bars[barIndex].tick) * bars[barIndex].den) / (4 * ppq), `${where}: beat`);
        const section = Math.max(0, song.sections.findLastIndex((entry) => entry.tick <= tick));
        assert.equal(chart.sections[step.section].tick, song.sections[section].tick, `${where}: section`);
        assert.equal(step.chord, song.chords.findLast((entry) => entry.tick <= tick)?.symbol ?? null, `${where}: chord`);
        near(step.time, chart.tickToTime(tick), `${where}: time`);
      });
      chart.sections.forEach((section, i) => {
        const mine = chart.steps.filter((step) => step.section === i);
        assert.deepEqual([section.firstStep, section.lastStep], [mine[0].index, mine[mine.length - 1].index], `${label}, section ${i}`);
      });
    }
  }
});

test('a song without notes gives an empty chart that still works', () => {
  const chart = buildChart(makeSong([], { endTick: 2 * BAR }));
  assert.deepEqual(chart.steps, []);
  assert.deepEqual(chart.sections, []);
  assert.deepEqual(chart.context, []);
  assert.deepEqual(chart.range, { low: 60, high: 60 });
  assert.equal(chart.duration, 0);
  assert.equal(chart.bars.length, 2);
  assert.equal(chart.stepAt(1), 0);
  assert.equal(targetFor(chart, 0, 4), null);
  near(chart.tickToTime(BAR), 2, 'tickToTime');
});

// ------------------------------------------------- the committed song

test('the committed song charts as expected with both hands', () => {
  const song = committedSong();
  const chart = buildChart(song);
  assert.equal(chart.steps.length, 923);
  assert.equal(chart.steps.filter((step) => step.rolled).length, 5, 'rolled chords');
  assert.equal(chart.steps.reduce((count, step) => count + step.notes.length, 0), 1719, 'every note is in a step');
  assert.equal(Math.max(...chart.steps.map((step) => step.notes.length)), 6, 'chords of up to six notes');
  assert.deepEqual(chart.range, { low: 27, high: 89 });
  near(chart.duration, 176399 / 928, 'duration: 928 ticks to the second at 116 BPM');
  assert.deepEqual(chart.context, []);

  assert.deepEqual(chart.bars.map((bar) => bar.number), Array.from({ length: 93 }, (_, i) => i), 'a pickup bar and bars 1 to 92');
  assert.deepEqual(chart.bars[0], { number: 0, tick: 0, time: 0, num: 1, den: 4 });
  assert.deepEqual([chart.bars[1].tick, chart.bars[92].tick], [480, 480 + 91 * 1920]);

  const first = chart.steps[0];
  assert.deepEqual([first.tick, first.bar, first.beat, first.chord, first.rolled], [0, 0, 1, 'F', false]);
  assert.deepEqual(keys(first), [53, 65, 69, 72, 77]);
  const downbeat = chart.steps[1];
  assert.deepEqual([downbeat.tick, downbeat.bar, downbeat.beat, downbeat.chord], [480, 1, 1, 'Bbm']);
  assert.deepEqual(keys(downbeat), [46, 49, 53, 70]);
  assert.deepEqual(chart.steps[2].held, [46, 49, 53], 'the left-hand chord is held under the melody');
  assert.deepEqual(targetFor(chart, 0, 4), {
    id: 0,
    notes: [53, 65, 69, 72, 77],
    held: [],
    also: [],
    then: [1, 2, 3, 4].map((id) => ({ id, notes: keys(chart.steps[id]), held: chart.steps[id].held, also: [] })),
  });
});

test('the last steps of the committed song show the harmony that sounds at each', () => {
  const chart = buildChart(committedSong());
  // A walk up in octaves, E flat, E natural and F, with the melody a fourth above: the chord
  // before it, E flat, is not shown over the E natural.
  assert.deepEqual(chart.steps.filter((step) => step.bar >= 91).map((step) => [step.bar, step.beat, keys(step), step.chord]), [
    [91, 1, [27, 39, 68], 'Eb'],
    [91, 2.5, [28, 40, 69], 'N.C.'],
    [91, 4, [29, 41, 70], 'Bbm/F'],
    [92, 1.5, [70], 'Bbm/F'],
    [92, 2, [29], 'Bbm/F'],
    [92, 3, [34, 46, 61, 65, 70], 'Bbm'],
  ]);
});

test('the steps of the committed song are in order and consistent', () => {
  const song = committedSong();
  for (const hands of ['both', 'right', 'left']) {
    const chart = buildChart(song, { hands });
    chart.steps.forEach((step, i) => {
      assert.equal(step.index, i);
      assert.ok(i === 0 || step.time > chart.steps[i - 1].time, 'times rise');
      assert.ok(step.notes.length >= 1);
      assert.ok(step.notes.every((note, n) => n === 0 || note.midi > step.notes[n - 1].midi), 'keys ascending, each once');
      assert.ok(step.notes.every((note) => note.tick - step.tick >= 0 && note.tick - step.tick <= 30), 'notes within a 64th of the step');
      assert.ok(
        step.held.every((midi, n) => (n === 0 || midi > step.held[n - 1]) && !keys(step).includes(midi)),
        'held ascending, without own keys',
      );
      assert.ok(
        step.also.every((midi, n) => (n === 0 || midi > step.also[n - 1]) && !keys(step).includes(midi)),
        'also ascending, without own keys',
      );
      assert.ok(step.bar >= 0 && step.bar <= 92 && step.beat >= 1 && step.beat < 5);
      assert.ok(chart.sections[step.section].firstStep <= i && i <= chart.sections[step.section].lastStep);
      assert.equal(chart.stepAt(step.time), i);
      near(chart.timeToTick(step.time), step.tick, 'tick of a step');
    });
  }
});

test('the committed song names the keys of the other hand around every step', () => {
  const song = committedSong();
  const both = buildChart(song);
  assert.ok(both.steps.every((step) => Array.isArray(step.also) && step.also.length === 0), 'both hands: a step has keys of another hand');
  const expected = {
    right: { steps: 842, withKeys: 410, keys: 1090, most: 6, first: [53], last: [29, 34, 46], passedOn: [] },
    // Four times the left hand comes to an F that the right hand has just had.
    left: {
      steps: 274,
      withKeys: 257,
      keys: 1035,
      most: 12,
      first: [65, 69, 72, 77],
      last: [61, 65, 70],
      passedOn: [[47, 65], [103, 65], [131, 65], [182, 65]],
    },
  };
  // The keys a step lists that the other hand does not strike around it: those passed on to it
  // by the step before, which strikes them as the other hand does.
  const passedOn = (chart) =>
    chart.steps.flatMap((step, i) => {
      const from = i > 0 ? chart.steps[i - 1].tick - chart.song.ppq / 16 : -Infinity;
      const to = i + 1 < chart.steps.length ? chart.steps[i + 1].tick : Infinity;
      const around = chart.context.filter((note) => note.tick >= from && note.tick < to).map((note) => note.midi);
      return step.also.filter((midi) => !around.includes(midi)).map((midi) => [i, midi]);
    });
  for (const [hands, numbers] of Object.entries(expected)) {
    const chart = buildChart(song, { hands });
    const lists = chart.steps.map((step) => step.also);
    // Compared one by one, so that a difference names the step and not the whole song.
    lists.forEach((list, i) => assert.deepEqual(list, alsoAround(chart, i), `${hands} hand, step ${i}`));
    assert.deepEqual(
      {
        steps: lists.length,
        withKeys: lists.filter((list) => list.length > 0).length,
        keys: lists.reduce((count, list) => count + list.length, 0),
        most: Math.max(...lists.map((list) => list.length)),
        first: lists[0],
        last: lists[lists.length - 1],
        passedOn: passedOn(chart),
      },
      numbers,
      `${hands} hand`,
    );
    // Every key the other hand ever strikes is in the list of some step.
    assert.deepEqual(
      [...new Set(lists.flat())].sort((a, b) => a - b), [...new Set(chart.context.map((note) => note.midi))].sort((a, b) => a - b),
    );
    assert.deepEqual(targetFor(chart, 0, 0).also, numbers.first);
    assert.deepEqual(targetFor(chart, 0, 4).then.map((target) => target.also), lists.slice(1, 5));
  }
});

test('the committed song charts one hand at a time', () => {
  const song = committedSong();
  const right = buildChart(song, { hands: 'right' });
  const left = buildChart(song, { hands: 'left' });
  assert.deepEqual([right.steps.length, right.context.length], [842, 632]);
  assert.deepEqual([left.steps.length, left.context.length], [274, 1087]);
  assert.equal(right.steps.filter((step) => step.rolled).length, 0);
  assert.equal(left.steps.filter((step) => step.rolled).length, 5, 'the rolled chords are in the left hand');
  assert.equal(right.steps.reduce((count, step) => count + step.notes.length, 0), 1087);
  assert.equal(left.steps.reduce((count, step) => count + step.notes.length, 0), 632);
  for (const chart of [right, left]) {
    assert.deepEqual(chart.range, { low: 27, high: 89 });
    near(chart.duration, 176399 / 928, 'duration');
    assert.equal(chart.sections.length, 10);
  }
});

test('the sections of the committed song are named and placed', () => {
  const chart = buildChart(committedSong());
  const names = [
    'Chorus 1', 'Verse 1', 'Pre-Chorus 1', 'Chorus 2', 'Verse 2', 'Pre-Chorus 2', 'Chorus 3', 'Bridge', 'Pre-Chorus 3', 'Chorus 4',
  ];
  // Names come from text in the song file, so a difference is reported without showing them.
  assert.ok(isDeepStrictEqual(chart.sections.map((section) => section.name), names), 'the section names are not as expected');
  assert.deepEqual(chart.sections.map((section) => [section.firstBar, section.lastBar, section.firstStep, section.lastStep]), [
    [0, 9, 0, 70], // Chorus 1
    [10, 17, 71, 169], // Verse 1
    [18, 25, 170, 247], // Pre-Chorus 1
    [26, 34, 248, 327], // Chorus 2
    [35, 42, 328, 428], // Verse 2
    [43, 50, 429, 506], // Pre-Chorus 2
    [51, 59, 507, 587], // Chorus 3
    [60, 72, 588, 754], // Bridge
    [73, 74, 755, 779], // Pre-Chorus 3
    [75, 92, 780, 922], // Chorus 4
  ]);
  near(chart.sections[1].time, 17760 / 928, 'Verse 1 starts');
  chart.sections.forEach((section, i) => {
    assert.equal(chart.steps[section.firstStep].tick, section.tick, 'each section starts with a step on its first beat');
    assert.equal(section.firstStep, i === 0 ? 0 : chart.sections[i - 1].lastStep + 1);
  });
});

test('the committed song can be transposed', () => {
  const song = committedSong();
  const up = buildChart(song, { transpose: 2 });
  assert.deepEqual(up.song.key, { tonic: 'C', mode: 'minor', accidentals: -3 });
  assert.deepEqual(up.song.chords.slice(0, 5).map((chord) => chord.symbol), ['G', 'Cm', 'Eb', 'F', 'G']);
  assert.deepEqual(keys(up.steps[0]), [55, 67, 71, 74, 79]);
  assert.deepEqual(up.range, { low: 29, high: 91 });
  assert.equal(up.steps.length, 923);
  // Seven semitones down the lowest note, E flat 1, is off the keyboard.
  const down = buildChart(song, { transpose: -7 });
  assert.deepEqual(down.song.key, { tonic: 'Eb', mode: 'minor', accidentals: -6 });
  assert.equal(down.song.notes.length, 1718);
  assert.deepEqual(down.range, { low: 21, high: 82 });
  // In that key the chord on the sixth degree, G flat in the song, is C flat.
  const inEFlatMinor = new Set(down.song.chords.map((chord) => chord.symbol));
  assert.ok(inEFlatMinor.has('Cb') && !inEFlatMinor.has('B'), 'the chord on C flat is not written B');
  // Its two chords over a bass that is not the root, F/A and Bbm/F, in D minor and in G minor.
  const slashChords = (transpose) => {
    const symbols = buildChart(song, { transpose }).song.chords.map((chord) => chord.symbol);
    return [...new Set(symbols)].filter((symbol) => symbol.includes('/'));
  };
  assert.deepEqual(slashChords(4), ['A/C#', 'Dm/A']);
  assert.deepEqual(slashChords(-3), ['D/F#', 'Gm/D']);
});

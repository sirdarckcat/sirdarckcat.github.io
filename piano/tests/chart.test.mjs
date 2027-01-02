// Unit tests for the chart: the steps to play, bars, sections, timing and targets.
// Run with: node --test piano/tests/chart.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildChart, inTurn, targetFor, whereStruck } from '../chart.js';
import { createNoteMatcher } from '../matcher.js';
import { createSession } from '../session.js';
import { songBars, soundEnds } from '../song.js';
import { noteName } from '../theory.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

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
        { midi: 48, hand: 'L', tick: 0, dur: BAR, time: 0, seconds: 2, finger: 5 },
        { midi: 55, hand: 'L', tick: 0, dur: BAR, time: 0, seconds: 2, finger: 1 },
        { midi: 72, hand: 'R', tick: 0, dur: BEAT, time: 0, seconds: 0.5, finger: 1 },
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
      notes: [{ midi: 76, hand: 'R', tick: BEAT, dur: BEAT, time: 0.5, seconds: 0.5, finger: 3 }],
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
      notes: [{ midi: 79, hand: 'R', tick: 2 * BEAT, dur: 2 * BEAT, time: 1, seconds: 1, finger: 5 }],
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
        { midi: 53, hand: 'L', tick: BAR, dur: 2 * BEAT, time: 2, seconds: 1, finger: 2 },
        { midi: 77, hand: 'R', tick: BAR, dur: BEAT, time: 2, seconds: 0.5, finger: 4 },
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
  // Keys struck a little before and after a line, off the grid as only hands put them, are a first beat, and that has the chord of its bar.
  const across = makeSong([...[0, 1, 2, 3].map((i) => [i * BEAT, 100, 60, 'R']), [BAR - 10, 100, 60, 'R'], [BAR + 10, 100, 64, 'R']], {
    chords: [{ tick: 0, symbol: 'G' }, { tick: BAR, symbol: 'C' }],
  });
  assert.deepEqual(buildChart(across).steps.slice(4).map((step) => [step.tick, step.chord, step.bar]), [[BAR - 10, 'C', 2]]);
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
    { midi: 58, hand: 'L', tick: 0, dur: 960, time: 0, seconds: 1, finger: 5 },
    { midi: 61, hand: 'L', tick: 12, dur: 948, time: 0.0125, seconds: 0.9875, finger: 3 },
    { midi: 65, hand: 'L', tick: 24, dur: 936, time: 0.025, seconds: 0.975, finger: 1 },
    { midi: 77, hand: 'R', tick: 0, dur: 240, time: 0, seconds: 0.25, finger: 3 },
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

// A run of single notes a few ms off the grid, as somebody plays them: what goes before the notes a test is about, so that the
// song is taken for one that was played. It fills the first bars.
const warmUp = (bars) => Array.from({ length: 16 * bars }, (_, i) => [(BEAT / 4) * i + (i % 2 ? 17 : -13) + 20, 90, 60 + (i % 12), 'R']);

test('in a song somebody has played, keys struck within 55 ms are one step when they are held together', () => {
  const from = 2 * BAR + BEAT;
  const played = (notes) => [...warmUp(2), ...notes.map(([tick, ...rest]) => [from + tick, ...rest])];
  const stepsOf = (notes, extra) => buildChart(makeSong(played(notes), extra)).steps.filter((step) => step.tick >= from)
    .map((step) => step.notes.map((note) => note.tick - from));
  const ms = (n) => Math.round(n * 0.96); // ticks, at 120 BPM
  // A chord of one hand, its keys as far apart as fingers are, and then one of both hands.
  const chord = [[7, 900, 60, 'R'], [7 + ms(25), 880, 64, 'R'], [7 + ms(40), 860, 67, 'R'], [7 + ms(53), 700, 48, 'L']];
  assert.deepEqual(stepsOf(chord), [[7 + ms(53), 7, 7 + ms(25), 7 + ms(40)]], 'one step, its keys from the lowest up');
  assert.deepEqual(stepsOf([[7, 900, 60, 'R'], [7 + ms(60), 880, 64, 'R']]), [[7], [7 + ms(60)]], 'farther apart they are two');
  // A trill: each key is let go for the next one. And a grace note: it is short, or gone when its note comes.
  assert.deepEqual(stepsOf([[7, ms(50), 60, 'R'], [7 + ms(50), ms(50), 62, 'R'], [7 + ms(100), ms(50), 60, 'R']]).length, 3);
  assert.deepEqual(stepsOf([[7, ms(55), 71, 'R'], [7 + ms(45), 900, 72, 'R']]).length, 2);
  // One key that is struck twice is two strikes, also where the other hand has not let go of it yet.
  assert.deepEqual(stepsOf([[7, 900, 60, 'R'], [7 + ms(40), 900, 60, 'L']]).length, 2);
  // How far apart is a matter of time, not of the beat: at half the speed the same ticks are twice as long.
  const pair = [[7, 900, 60, 'R'], [7 + ms(50), 880, 64, 'R']];
  assert.deepEqual(stepsOf(pair), [[7, 7 + ms(50)]]);
  assert.equal(stepsOf(pair, { tempo: [{ tick: 0, bpm: 120 }, { tick: BAR, bpm: 60 }] }).length, 2);
  // The keys of a step are never more than a step may have.
  const crowd = Array.from({ length: 300 }, (_, i) => [3 + Math.floor(i / 50) * 33, 960, 21 + ((i * 7) % 88), i % 2 ? 'L' : 'R']);
  const large = buildChart(makeSong(played(crowd), { tempo: [{ tick: 0, bpm: 1000 }] }));
  assert.ok(large.together(large.song.notes).every((group) => group.length <= 64));
  const wide = Array.from({ length: 80 }, (_, i) => [3 + Math.floor(i / 2) * 10, 960, 21 + i, i % 2 ? 'L' : 'R']);
  const { steps } = buildChart(makeSong(played(wide), { tempo: [{ tick: 0, bpm: 1000 }] }));
  assert.deepEqual(steps.slice(-2).map((step) => step.notes.length), [40, 40], 'more than that in both hands');
});

test('a song that was written keeps to the 64th, also where a few notes are off the grid, and so does one too short to tell', () => {
  const written = Array.from({ length: 40 }, (_, i) => [(BEAT / 4) * i, 100, 60 + (i % 12), 'R']);
  const loose = [[4 * BAR, 900, 60, 'R'], [4 * BAR + 40, 1000, 64, 'R']];
  assert.equal(buildChart(makeSong([...written, ...loose])).steps.length, 42);
  assert.equal(buildChart(makeSong([...warmUp(1), ...loose])).steps.length, 18);
  assert.equal(buildChart(makeSong([...warmUp(2), ...loose])).steps.length, 33, 'with as many notes off the grid it was played');
});

test('in a song somebody has played, the keys of one hand are one step however far the other hand is from them', () => {
  const at = 2 * BAR + BEAT + 9;
  for (const bpm of [60, 90, 120, 180]) {
    const ms = (n) => Math.round((n * BEAT * bpm) / 60000); // ticks
    for (let ahead = 0; ahead <= 120; ahead += 6) {
      for (const [first, second] of [['R', 'L'], ['L', 'R']]) {
        const notes = [[at, 900, 72, first], [at + ms(ahead), 880, 48, second], [at + ms(ahead + 28), 890, 52, second]];
        const { steps } = buildChart(makeSong([...warmUp(2), ...notes], { tempo: [{ tick: 0, bpm }] }));
        const isOne = ms(ahead) <= Math.max(BEAT / 16, ms(55));
        const found = steps.filter((step) => step.tick >= at).map(keys);
        assert.deepEqual(found, isOne ? [[48, 52, 72]] : [[72], [48, 52]], `${first} is ${ahead} ms ahead at ${bpm} BPM`);
      }
    }
  }
});

// A rolled chord as MuseScore 3 puts it into a file: one key after the other, at a pace of its own that is the same at any tempo, and
// all of them are let go together.
function arpeggio(at, inOrder, length, bpm) {
  let apart = 64;
  while (apart * inOrder.length > length) apart = Math.trunc((2 * apart) / 3);
  return inOrder.map((midi, i) => {
    const on = Math.trunc(Math.trunc((1000 * apart * i) / length) * (bpm / 120));
    return [at + Math.trunc((length * on) / 1000), Math.trunc((length * (1000 - on)) / 1000) - 1, midi];
  });
}

const LOW = [[48, 55], [45, 52, 60], [43, 50, 59, 65], [41, 48, 53, 57, 60], [36, 43, 48, 52, 55, 60]];
const HIGH = LOW.map((chord) => chord.map((midi) => midi + 28));

test('a chord that is rolled is one step in a file as programs write it, at any tempo and whichever hand rolls it', () => {
  // Chords of every size, in turn: the left hand rolls under eighths of the right, the right over a held bass, both of them at once, and
  // both one after the other as one long roll. Each is written with the sign and without.
  const pieceOf = (length, bpm, isDown) => {
    const rolled = [];
    const plain = [];
    let at = 0;
    const strike = (hand, list, isRolled) => {
      const low = Math.max(...LOW.flat());
      const handOf = (midi) => hand ?? (midi > low ? 'R' : 'L');
      const inOrder = [...list].sort((a, b) => (isDown ? b - a : a - b));
      const together = list.map((midi) => [at, length - 1, midi]);
      for (const [to, notes] of [[rolled, isRolled ? arpeggio(at, inOrder, length, bpm) : together], [plain, together]]) {
        to.push(...notes.map((note) => [...note, handOf(note[2])]));
      }
    };
    LOW.forEach((low, i) => {
      const high = HIGH[i];
      strike('L', low, true);
      const tune = Array.from({ length: (2 * length) / BEAT }, (_, k) => [at + (k * BEAT) / 2, 200, 96 - k, 'R']);
      rolled.push(...tune);
      plain.push(...tune);
      at += length;
      strike('R', high, true);
      strike('L', [38], false);
      at += length;
      strike('L', low, true);
      strike('R', high, true);
      at += length;
      strike(null, [...low.slice(-3), ...high.slice(0, 3)], length > BEAT);
      at += length;
    });
    return [rolled, plain];
  };
  for (const bpm of [48, 66, 92, 112, 120, 132, 144]) {
    for (const length of [BAR, 2 * BEAT, BEAT]) {
      for (const isDown of [false, true]) {
        const tempo = [{ tick: 0, bpm }];
        const [found, wanted] = pieceOf(length, bpm, isDown).map((notes) => buildChart(makeSong(notes, { tempo })).steps);
        const label = `${bpm} BPM, ${length / BEAT} beats, ${isDown ? 'down' : 'up'}`;
        assert.deepEqual(found.map((step) => [step.tick, keys(step)]), wanted.map((step) => [step.tick, keys(step)]), label);
        assert.equal(found.filter((step) => step.rolled).length, length > BEAT ? 20 : 15, label);
      }
    }
  }
});

test('in a song somebody has played a chord may be rolled as slowly as hands roll', () => {
  const random = rng(7);
  const uneven = (ms) => (random() - 0.5) * ms;
  for (const bpm of [60, 90, 130]) {
    const ticks = (ms) => Math.round((ms * BEAT * bpm) / 60000);
    for (const pace of [20, 40, 60, 80, 90]) {
      // Nearly all chords of the piece are rolled, up or down, by one hand or by both one after the other. A chord fills three beats, and
      // the melody goes on over it.
      const notes = [];
      const wanted = [];
      for (let bar = 0; bar < 16; bar++) {
        const at = bar * BAR + 30;
        const [low, high] = [LOW[1 + (bar % 3)], HIGH[1 + ((bar + 1) % 3)]];
        const hands = [[['L', low]], [['R', high]], [['L', low], ['R', high.slice(0, 3)]], []][bar % 4];
        const chord = hands.flatMap(([hand, list]) => list.map((midi) => [midi, hand]));
        if (bar % 8 > 4) chord.reverse();
        chord.forEach(([midi, hand], i) => {
          const start = at + ticks(pace * i + uneven(0.3 * pace));
          notes.push([start, at + 3 * BEAT + ticks(uneven(50)) - start, midi, hand]);
        });
        if (chord.length === 0) for (const [i, midi] of low.entries()) notes.push([at + ticks(uneven(25)), 3 * BEAT + i, midi, 'L']);
        wanted.push((chord.length ? chord.map(([midi]) => midi) : [...low]).sort((a, b) => a - b));
        notes.push([at + 3 * BEAT + ticks(uneven(25)), 400, 96 + (bar % 5), 'R']);
        wanted.push([96 + (bar % 5)]);
      }
      const chart = buildChart(makeSong(notes, { tempo: [{ tick: 0, bpm }] }));
      assert.deepEqual(chart.steps.map(keys), wanted, `${pace} ms from key to key at ${bpm} BPM`);
    }
  }
});

test('in a song somebody has played an arpeggio that goes on in the other hand is no rolled chord', () => {
  const random = rng(11);
  const [low, high] = [[36, 43, 48, 52], [55, 60, 64, 67]];
  for (const bpm of [60, 90, 130]) {
    const ticks = (ms) => Math.round((ms * BEAT * bpm) / 60000);
    for (const pace of [90, 100, 110]) {
      for (const isDown of [false, true]) {
        // One hand strikes four keys and stays on them while the other one goes on with four more; and in the next bar the first hand
        // rolls the same keys as a chord.
        const [first, second] = isDown ? [[[...high].reverse(), 'R'], [[...low].reverse(), 'L']] : [[low, 'L'], [high, 'R']];
        const notes = warmUp(2);
        const wanted = [];
        for (let bar = 2; bar < 14; bar++) {
          const at = bar * BAR + BEAT + 9;
          const isRoll = bar % 2 > 0;
          const line = [first, ...(isRoll ? [] : [second])].flatMap(([list, hand]) => list.map((midi) => [midi, hand]));
          const end = at + ticks(pace * 8);
          const apart = isRoll ? Math.min(pace, 80) : pace;
          line.forEach(([midi, hand], i) => {
            const start = at + ticks(apart * i + (random() - 0.5) * 0.12 * apart);
            notes.push([start, end - start, midi, hand]);
          });
          if (isRoll) wanted.push(line.map(([midi]) => midi).sort((a, b) => a - b));
          else wanted.push(...line.map(([midi]) => [midi]));
        }
        const { steps } = buildChart(makeSong(notes, { tempo: [{ tick: 0, bpm }] }));
        const found = steps.filter((step) => step.tick >= 2 * BAR + BEAT / 2).map(keys);
        assert.deepEqual(found, wanted, `${pace} ms from key to key at ${bpm} BPM, ${isDown ? 'down' : 'up'}`);
      }
    }
  }
});

test('as long as no hand rolls, the steps of a random song are what a slow reading of the rule makes them', () => {
  const random = rng(20261226);
  const whole = (below) => Math.floor(random() * below);
  let played = 0;
  for (let round = 0; round < 120; round++) {
    const ppq = round % 3 ? 480 : 96;
    const bpm = 40 + whole(160);
    const ticks = (seconds) => (seconds * bpm * ppq) / 60;
    const isLoose = round % 2 === 1;
    // Each hand strikes one or more keys at once, and then nothing for as long as a rolled chord might go on.
    const notes = [];
    for (const [hand, low] of [['L', 30], ['R', 55]]) {
      for (let tick = 0; tick < 24 * ppq; ) {
        const keysAtOnce = new Set(Array.from({ length: 1 + whole(3) }, () => low + whole(40)));
        for (const midi of keysAtOnce) notes.push([tick, 1 + whole(random() < 0.5 ? ppq / 4 : 3 * ppq), midi, hand]);
        tick += Math.ceil(ticks(0.14) + (isLoose ? whole(ppq) : 0));
        if (!isLoose) tick = Math.ceil(tick / (ppq / 4)) * (ppq / 4);
        else if (random() < 0.5) tick = Math.max(tick, notes[whole(notes.length)][0] + whole(ticks(0.08)));
      }
    }
    const song = makeSong(notes, { ppq, tempo: [{ tick: 0, bpm }] });
    const chart = buildChart(song);
    // A note goes with the notes before it while it starts within a 64th note of the first of them.
    let groups = [];
    for (const note of song.notes) {
      const group = groups[groups.length - 1];
      if (group && note.tick - group[0].tick <= ppq / 16) group.push(note);
      else groups.push([note]);
    }
    // Where most notes are off the grid it was played: what follows within 55 ms and is held along with all of them joins them.
    const offGrid = song.notes.filter(({ tick }) => [8, 7, 6, 5].every((part) => {
      const off = tick % (ppq / part);
      return Math.min(off, ppq / part - off) > 1 + 1e-9;
    }));
    if (song.notes.length >= 32 && offGrid.length > 0.4 * song.notes.length) {
      const along = (a, b) => a.midi !== b.midi && Math.min(a.tick + a.dur, b.tick + b.dur) - b.tick >= Math.min(a.dur, b.dur) / 2;
      groups = groups.reduce((made, group) => {
        const [before] = made.slice(-1);
        const close = before && chart.tickToTime(group[0].tick) - chart.tickToTime(before[0].tick) <= 0.055;
        if (close && before.every((a) => group.every((b) => along(a, b)))) before.push(...group);
        else made.push(group);
        return made;
      }, []);
      played += 1;
    }
    assert.deepEqual(chart.together(song.notes), groups, `round ${round}`);
  }
  assert.ok(played > 30 && played < 90, `${played} of 120 songs were played`);
});

test('what a hand strikes one after the other is a step for each key where it is no rolled chord', () => {
  // [what, the ticks from key to key, how long a key is held (null: until the last of the figure is over), the keys]
  const up = [48, 52, 55, 60, 64, 67];
  const figures = [
    ['a run', BEAT / 8, null, [60, 62, 64, 65, 67, 69]],
    ['a broken chord in 32nds, each key let go for the next one', BEAT / 8, BEAT / 8, up],
    ['a broken chord in sixteenths, each key let go for the next one', BEAT / 4, BEAT / 4, up],
    ['a broken chord in sixteenths whose keys stay down', BEAT / 4, null, up],
    ['a broken chord in triplets whose keys stay down', BEAT / 6, null, up.slice(0, 3)],
    ['a broken chord up and down', BEAT / 6, null, [48, 55, 60, 64, 60, 55]],
    ['a trill', BEAT / 8, BEAT / 8, [72, 74, 72, 74, 72, 74]],
    ['a trill whose keys overlap', BEAT / 8, BEAT / 5, [72, 74, 72, 74, 72, 74]],
  ];
  for (const bpm of [60, 90, 120, 140]) {
    const ticks = (ms) => Math.round((ms * BEAT * bpm) / 60000);
    for (const [what, apart, held, list] of figures) {
      // Four times in a file that was written, and as somebody plays it, each key up to 6 ms off.
      for (const isPlayed of [false, true]) {
        const random = rng(bpm);
        const off = () => (isPlayed ? 11 + ticks((random() - 0.5) * 12) : 0);
        const notes = isPlayed ? warmUp(2) : [];
        const from = 3 * BAR;
        for (let time = 0; time < 4; time++) {
          const at = from + 2 * time * BEAT;
          const long = Math.max(BEAT, list.length * apart) - (isPlayed ? 14 : 0);
          list.forEach((midi, i) => notes.push([at + i * apart + off(), held ?? long - i * apart, midi, 'R']));
        }
        const { steps } = buildChart(makeSong(notes, { tempo: [{ tick: 0, bpm }] }));
        const found = steps.filter((step) => step.tick >= from - BEAT).map(keys);
        // By its sound nobody can tell a quicker one from a chord, or from one that is rolled where the keys stay down.
        const isTooQuick = isPlayed && (60000 * apart) / BEAT / bpm < (held ? 60 : 110);
        const single = [0, 1, 2, 3].flatMap(() => list.map((midi) => [midi]));
        if (!isTooQuick) assert.deepEqual(found, single, `${what} at ${bpm} BPM${isPlayed ? ', played' : ''}`);
      }
    }
  }
  // Grace notes: they are gone when the note comes that they lead to.
  const grace = buildChart(makeSong([[0, BEAT, 60, 'R'], [BEAT - 60, 55, 71, 'R'], [BEAT, BEAT, 72, 'R'], [2 * BEAT - 80, 38, 71, 'R'],
    [2 * BEAT - 40, 38, 74, 'R'], [2 * BEAT, BEAT, 72, 'R']]));
  assert.deepEqual(grace.steps.map(keys), [[60], [71], [72], [71], [74], [72]]);
});

test('each note is in one step, however the hands roll into one another', () => {
  const random = rng(11);
  const whole = (below) => Math.floor(random() * below);
  for (let round = 0; round < 300; round++) {
    const notes = [];
    const isLoose = round % 2 === 0;
    for (let at = 0; notes.length < 120; at += isLoose ? whole(400) : (BEAT / 8) * whole(8)) {
      let [midi, hand] = [30 + whole(30), random() < 0.5 ? 'L' : 'R'];
      const [begin, pace, long] = [at, 5 + whole(110), 40 + whole(900)];
      for (let i = whole(9); i >= 0; i--) {
        notes.push([at, Math.max(1, random() < 0.2 ? whole(200) : begin + long - at + whole(30)), midi, hand]);
        at += Math.max(0, pace + whole(20) - 10);
        midi += whole(7);
        if (random() < 0.25) hand = hand === 'L' ? 'R' : 'L';
      }
    }
    const song = makeSong(notes, { tempo: [{ tick: 0, bpm: 60 + whole(120) }] });
    const groups = buildChart(song).together(song.notes);
    const all = groups.flat();
    assert.ok(all.length === song.notes.length && new Set(all).size === all.length, `round ${round}: a note is lost or doubled`);
    const isInOrder = (list, tickOf) => list.every((one, i) => i === 0 || tickOf(one) >= tickOf(list[i - 1]));
    assert.ok(isInOrder(groups, (group) => group[0].tick), `round ${round}: the steps are not in order`);
    assert.ok(groups.every((group) => isInOrder(group, (note) => note.tick)), `round ${round}: the keys of a step are not in order`);
  }
});

test('whoever rolls a chord as slowly as it may be is through with it in Follow, with nothing wrong', () => {
  const at = 2 * BAR + BEAT;
  const apart = Math.round((0.09 * BEAT * 120) / 60);
  const roll = [48, 55, 60, 64].map((midi, i) => [at + i * apart, 2 * BEAT - i * apart, midi, 'L']);
  const chart = buildChart(makeSong([...warmUp(2), [at + 5, 700, 76, 'R'], ...roll, [at + 2 * BEAT + 11, 300, 74, 'R']]));
  const [chord, next] = chart.steps.slice(-2);
  assert.deepEqual([keys(chord), keys(next)], [[48, 55, 60, 64, 76], [74]]);
  const session = createSession(chart, { mode: 'wait' });
  const matcher = createNoteMatcher();
  session.seek(chord.index, 0);
  session.start(0);
  matcher.setTarget(session.target());
  const said = [];
  for (const note of [...chord.notes, ...next.notes].sort((a, b) => a.tick - b.tick)) {
    for (const event of matcher.noteOn(note.midi, note.time)) {
      session.handle(event, note.time);
      said.push([event.type, event.id]);
      if (event.type === 'match') matcher.setTarget(session.target());
    }
  }
  assert.deepEqual(said, [...Array.from({ length: 4 }, () => ['progress', chord.index]), ['match', chord.index], ['match', next.index]]);
});

test('whoever plays along exactly as a file has its rolled chords is in time with every one', () => {
  // Chords of three to six keys over 150 to 375 ms, each on a first beat, and after it the tune.
  const rolls = [[3, 75], [4, 75], [6, 75], [4, 100], [4, 50]];
  const notes = rolls.flatMap(([count, ms], bar) => {
    const at = (bar + 2) * BAR;
    const apart = Math.round((ms * BEAT * 120) / 60000);
    return [
      ...Array.from({ length: count }, (_, i) => [at + i * apart, 2 * BEAT - i * apart, 40 + 5 * i, 'L']),
      [at + 2 * BEAT + 7, 300, 76, 'R'], [at + 3 * BEAT - 9, 300, 74, 'R'],
    ];
  });
  const chart = buildChart(makeSong([...warmUp(2), ...notes]));
  const longest = Math.max(...chart.steps.map((step) => Math.max(...step.notes.map((note) => note.time)) - step.time));
  assert.ok(longest > 0.37, `the longest is one step: ${longest} s`);
  const session = createSession(chart, { mode: 'tempo', countInBeats: 0, latency: 0 });
  const matcher = createNoteMatcher();
  session.start(0);
  const hear = (events, time) => {
    for (const event of events) if (session.handle(event, time).length) matcher.setTarget(session.target());
    if (session.tick(time).length) matcher.setTarget(session.target());
  };
  matcher.setTarget(session.target());
  const strikes = chart.steps.flatMap((step) => step.notes).sort((a, b) => a.time - b.time);
  const start = chart.steps[0].time;
  for (const { midi, time } of strikes) {
    hear([], time - start);
    hear(matcher.noteOn(midi, time - start), time - start);
  }
  const { hits, wrong } = session.state.stats;
  assert.deepEqual([hits, wrong], [chart.steps.length, 0]);
});

// A first beat as somebody plays it: struck `ms` before the line of bar 4, after two bars and before the second beat. Each key as
// [ms, midi, hand, length in ticks].
const LINE = 3 * BAR;
const SECOND_BEAT = [[LINE + BEAT + 11, 300, 62, 'R'], [LINE + BEAT + 14, 300, 50, 'L']];
function aroundLine(keys, { bpm = 120, before = warmUp(2), after = SECOND_BEAT, ...extra } = {}) {
  const struck = keys.map(([ms, midi, hand, dur = 300]) => [LINE - Math.round((ms * BEAT * bpm) / 60000), dur, midi, hand]);
  const { steps, ...chart } = buildChart(makeSong([...before, ...struck, ...after], { tempo: [{ tick: 0, bpm }], ...extra }));
  return { ...chart, steps: steps.filter(({ tick }) => tick > LINE - BEAT && tick < LINE + BEAT) };
}
const placed = ({ steps }) => steps.map(({ bar, beat }) => [bar, Math.round(beat * 100) / 100]);

test('in a song somebody has played a first beat that is struck a little early belongs to its own bar', () => {
  const [early] = aroundLine([[30, 60, 'R']]).steps;
  assert.deepEqual([early.bar, early.beat], [4, 1]);
  assert.deepEqual([early.tick, round(early.time)], [LINE - 29, round((LINE - 29) / (2 * BEAT))], 'and stays when it is struck');
  // How early it may be: a tenth of a beat and 20 ms, at any tempo.
  for (const [bpm, limit] of [[60, 120], [90, 86.7], [120, 70], [180, 53.3]]) {
    assert.deepEqual(placed(aroundLine([[limit - 2, 60, 'R']], { bpm })), [[4, 1]], `${limit - 2} ms before the line at ${bpm} BPM`);
    const [[bar, beat]] = placed(aroundLine([[limit + 2, 60, 'R']], { bpm }));
    assert.ok(bar === 3 && beat > 4.7, `${limit + 2} ms before the line at ${bpm} BPM: bar ${bar}, beat ${beat}`);
  }
  // Struck late it was always in its bar, and is as late as it is.
  assert.deepEqual(placed(aroundLine([[-30, 60, 'R']])), [[4, 1.06]]);
  // However few the notes are, where none of them is on the grid somebody has played them.
  assert.deepEqual(placed(aroundLine([[30, 60, 'R']], { before: [[9, 300, 60, 'R']] })), [[4, 1]]);
});

test('in a song that was written a note on the grid means what it says, and one that is off it is as somebody has struck it', () => {
  // The sheet writes a stray note that is struck 30 ms before a line on the first beat after it, whatever the rest of the song is
  // like, and a step belongs to the bar that it is written in.
  const written = Array.from({ length: 32 }, (_, i) => [(BEAT / 4) * i, 90, 60 + (i % 12), 'R']);
  const after = [[LINE + BEAT, 300, 62, 'R'], [LINE + BEAT, 300, 50, 'L']];
  // Each key as [ticks before the line, midi, hand].
  const around = (keys, bpm = 120) => placed(aroundLine([], {
    before: written, after: [...keys.map(([ticks, midi, hand, dur = 300]) => [LINE - ticks, dur, midi, hand]), ...after], bpm,
  }));
  assert.deepEqual(around([[29, 60, 'R']]), [[4, 1]]);
  for (const [bpm, limit] of [[60, 57], [120, 67], [180, 76]]) {
    assert.deepEqual(around([[limit - 3, 60, 'R']], bpm), [[4, 1]], `${limit - 3} ticks before the line at ${bpm} BPM`);
    assert.equal(around([[limit + 3, 60, 'R']], bpm)[0][0], 3, `${limit + 3} ticks before the line at ${bpm} BPM`);
  }
  // A 32nd, or a part of a triplet, of five or of seven, before the line, or a tick beside it. At this tempo somebody may be as far ahead.
  for (const part of [8, 7, 6, 5]) {
    for (const by of [-0.9, 0, 0.9]) {
      const [[bar, beat]] = around([[Math.round(BEAT / part + by), 60, 'R']], 320);
      assert.ok(bar === 3 && beat > 4.7, `${by} ticks from a ${part}th of a beat: bar ${bar}, beat ${beat}`);
    }
  }
  // One key of a chord on the grid says where all of it is.
  assert.deepEqual(around([[29, 48, 'L'], [0, 72, 'R']]), [[4, 1]], 'the other hand on the line');
  assert.deepEqual(around([[60, 48, 'L'], [31, 72, 'R']])[0][0], 3, 'the other hand a 32nd before it');
});

test('a chord that is rolled up to a first beat belongs to the bar that it leads to', () => {
  // As programs write it: the last key is on the line, and the others come before it. By one hand, or by both.
  for (const apart of [33, 66, 80, 90]) {
    for (const [count, ofLeft] of [[3, 3], [4, 4], [6, 3]]) {
      const by = Math.round((apart * BEAT * 120) / 60000);
      const rolled = (line) => Array.from(
        { length: count }, (_, i) => [line - (count - 1 - i) * by, 2 * BEAT + (count - 1 - i) * by, 40 + 5 * i, i < ofLeft ? 'L' : 'R'],
      );
      const lines = Array.from({ length: 12 }, (_, i) => (i + 1) * BAR);
      const rest = lines.flatMap((line) => [[line + 2 * BEAT, BEAT, 72, 'R'], [line + 3 * BEAT, BEAT / 4, 71, 'R']]);
      const chart = buildChart(makeSong([[0, BEAT, 60, 'R'], ...lines.flatMap(rolled), ...rest]));
      const rolls = chart.steps.filter((step) => step.notes.length > 1);
      const said = rolls.map(({ bar, beat, notes }) => [bar, beat, notes.length]);
      assert.deepEqual(said, lines.map((_, i) => [i + 2, 1, count]), `${count} keys, ${apart} ms apart`);
      assert.ok(rolls.every((step) => step.tick < chart.bars[step.bar - 1].tick), 'each begins before its line');
    }
  }
});

test('a chord that is struck across a bar line belongs to the bar it is meant for', () => {
  const chord = (...ms) => ms.map((at, i) => [at, 48 + 5 * i, i ? 'R' : 'L', 600]);
  assert.deepEqual(placed(aroundLine(chord(20, 10, -5, -15))), [[4, 1]], 'its first key is early');
  assert.deepEqual(placed(aroundLine(chord(100, 60, 40))), [[4, 1]], 'its keys are so early on average');
  assert.deepEqual(placed(aroundLine(chord(110, 80, 70)))[0][0], 3);
  // One that is rolled is where it begins, or where the other hand is that does not roll.
  const rolled = (from, by) => [0, 1, 2, 3].map((i) => [from - i * by, 48 + 7 * i, 'L', 900]);
  assert.deepEqual(placed(aroundLine(rolled(40, 60))), [[4, 1]], 'from a little before the line on');
  assert.deepEqual(placed(aroundLine(rolled(180, 60)))[0][0], 3, 'up to the line');
  assert.deepEqual(placed(aroundLine([...rolled(180, 60), [10, 84, 'R', 600]])), [[4, 1]], 'up to what the other hand strikes on the line');
  // One of which the last key comes so late that it is a step of its own: a hair behind the line, and nearer to it than the rest are.
  const beats = [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11].map((i) => [i * BEAT + (i && [9, -14, 17, -11][i % 4]), BEAT - 60, 48 + (i % 3), 'L']);
  const late = [[-28, 59, 20], [0, 47, 400], [0, 50, 400], [4, 53, 400]].map(([at, midi, dur]) => [2 * BAR + at, dur, midi, 'L']);
  const { steps } = buildChart(makeSong([...beats, ...late]));
  assert.deepEqual(steps.slice(8, 10).map(({ bar, notes }) => [bar, notes.length]), [[3, 3], [3, 1]]);
});

test('what leads to a first beat stays in the bar before it', () => {
  // The last note of a run of sixteenths, and the first beat after it: early as well, on the line, or late.
  for (const beat of [15, 0, -40]) {
    const run = [[310, 57, 'R', 100], [185, 59, 'R', 100], [60, 60, 'R', 40], [beat, 62, 'R']];
    assert.deepEqual(placed(aroundLine(run)).map(([bar]) => bar), [3, 3, 3, 4], `${beat} ms before the line`);
  }
  // What comes only farther from the line than this is the next note, and what the other hand strikes says nothing.
  assert.deepEqual(placed(aroundLine([[30, 60, 'R', 40], [-60, 62, 'R']])).map(([bar]) => bar), [4, 4]);
  assert.deepEqual(placed(aroundLine([[60, 60, 'R', 40], [0, 36, 'L']])).map(([bar]) => bar), [4, 4]);
  // Bars do not go back: what comes after a first beat is in its bar.
  assert.deepEqual(placed(aroundLine([[65, 60, 'R', 20], [30, 36, 'L', 20], [-10, 38, 'L']])).map(([bar]) => bar), [4, 4, 4]);
});

// Small notes before the line of bar 4: `count` of them, `ms` apart, from key 70 up, and what they lead to. The tune before them is in
// eighths, up to the last beat of bar 3.
function smallBefore(count, ms, { bpm = 120, isPlayed = false, hand = 'R', more = [], main = 0, ...extra } = {}) {
  const by = (ms * BEAT * bpm) / 60000;
  const off = isPlayed ? (i) => [7, -11, 13, -9, 11][i % 5] : () => 0;
  const tune = Array.from({ length: 23 }, (_, i) => [Math.max(0, (i * BEAT) / 2 + off(i)), BEAT / 2 - 30, 60 + (i % 5), hand]);
  const small = Array.from({ length: count }, (_, i) => [LINE + main - Math.round((count - i) * by), Math.floor(0.9 * by), 70 + i, hand]);
  const long = [[LINE + main, BEAT - 30, 76, hand], [LINE + BEAT + off(1), BEAT - 30, 74, hand]];
  return buildChart(makeSong([...tune, ...small, ...long, ...more], { tempo: [{ tick: 0, bpm }], ...extra }));
}
const beforeLine = ({ steps }) => steps.filter(({ tick }) => tick > LINE - BEAT / 2 && tick < LINE + BEAT / 2);

test('small notes that lead to a first beat go with it', () => {
  const said = (chart) => beforeLine(chart).map(({ bar, beat }) => [bar, beat]);
  const leading = (count) => Array(count + 1).fill([4, 1]);
  const others = ({ steps }) => steps.filter(({ notes: [{ midi }] }) => midi < 70 || midi > 73).map(({ bar }) => bar);
  for (const isPlayed of [false, true]) {
    // As long as programs make them, at tempi where that is no value.
    for (const [ms, bpm] of [[30, 140], [40, 110], [50, 80], [65, 72], [65, 96]]) {
      for (const count of isPlayed ? [1, 2, 3] : [1, 2, 3, 4]) {
        const chart = smallBefore(count, ms, { bpm, isPlayed });
        const what = `${count} of ${ms} ms at ${bpm} BPM${isPlayed ? ', played' : ''}`;
        assert.deepEqual(said(chart), leading(count), what);
        assert.deepEqual(others(chart), others(smallBefore(0, ms, { bpm, isPlayed })), `${what}: and no others`);
      }
      // In a slow piece they are so close that several are struck together, and are in the bar of what they lead to as well.
      for (const count of [1, 2, 3]) {
        const slow = said(smallBefore(count, ms, { bpm: bpm / 2.5, isPlayed }));
        assert.ok(slow.length <= count && slow.every(([bar]) => bar === 4), `${count} of ${ms} ms at ${bpm / 2.5} BPM: ${slow.join(' ')}`);
      }
    }
  }
  // At this tempo those of MuseScore are nearly as long as a 32nd, and these are nearly sevenths of a beat.
  assert.deepEqual(said(smallBefore(1, 65, { bpm: 108 })), leading(1));
  assert.deepEqual(said(smallBefore(3, 70, { bpm: 120 })), leading(3));
  // They need not end on the line: what they lead to may be ahead of it, or behind.
  for (const main of [-20, 20]) assert.deepEqual(said(smallBefore(1, 60, { main, isPlayed: true })).map(([bar]) => bar), [4, 4]);
  // In one hand or the other, and whichever is practised.
  for (const hand of ['R', 'L']) {
    const other = hand === 'R' ? 'L' : 'R';
    const more = [0, 1, 2, 3, 4].map((bar) => [bar * BAR, BAR - 40, hand === 'R' ? 40 : 84, other]);
    assert.deepEqual(said(smallBefore(2, 50, { hand, more })), leading(2), hand);
    const song = smallBefore(2, 50, { hand, more }).song;
    assert.deepEqual(said(buildChart(song, { hands: hand === 'R' ? 'right' : 'left' })), leading(2), `${hand} alone`);
    // Both hands may have them at once.
    const twice = [...more, [LINE - 48, 43, hand === 'R' ? 38 : 82, other]];
    assert.deepEqual(said(smallBefore(2, 50, { hand, more: twice })), leading(2), `${hand}, and one in the other hand`);
  }
});

test('what a hand strikes one after the other in a step is told from a chord', () => {
  const turns = (keys, late = 1) => (
    inTurn(keys.map(([tick, dur, midi]) => ({ tick, dur, midi })), late).map((notes) => notes.map(({ midi }) => midi))
  );
  assert.deepEqual([turns([]), turns([[7, 20, 60]]), turns([[7, 20, 60], [7, 400, 64]])], [[], [[60]], [[60, 64]]]);
  // Each is let go as the next comes, or a little later: by the time between the two, or by a share of that.
  assert.deepEqual(turns([[0, 20, 60], [20, 15, 62], [40, 20, 64], [40, 400, 69]]), [[60], [62], [64, 69]]);
  for (const [late, longest] of [[1, 40], [0.6, 32]]) {
    assert.deepEqual(turns([[0, longest, 60], [20, 90, 62]], late), [[60], [62]]);
    assert.deepEqual(turns([[0, longest + 1, 60], [20, 90, 62]], late), [[60, 62]]);
  }
  // A chord that is rolled stays one, also where a key in the middle of it is let go at once, and a small note before it is none of it.
  assert.deepEqual(turns([[0, 400, 60], [20, 10, 64], [40, 360, 67]]), [[60, 64, 67]]);
  assert.deepEqual(turns([[20, 400, 48], [40, 380, 55], [0, 18, 57], [60, 360, 64]]), [[57], [48, 55, 64]]);
  // So does one that is so short that its last key comes as the others are let go.
  for (const late of [1, 0.6]) {
    assert.deepEqual(turns([[0, 85, 60], [40, 45, 64], [80, 90, 67]], late), [[60, 64, 67]]);
    assert.deepEqual(turns([[0, 18, 57], [20, 85, 60], [60, 45, 64], [100, 90, 67]], late), [[57], [60, 64, 67]]);
  }
});

test('small notes that lead to a rolled chord go with it', () => {
  // The chord begins on the line, is rolled from there as quickly as MuseScore does it, and all its keys stay down.
  const barsOf = (count, ms, bpm, off) => {
    const ticks = (seconds) => Math.round((seconds * BEAT * bpm) / 60);
    const tune = Array.from({ length: 11 }, (_, i) => [i * BEAT + off * [7, 11, 13, 9][i % 4], BEAT - 60, 48 + (i % 5), 'L']);
    const small = Array.from({ length: count }, (_, i) => [LINE - ticks((ms / 1000) * (count - i)), ticks((0.9 * ms) / 1000), 58 + i, 'L']);
    const chord = [0, 1, 2].map((i) => [LINE + ticks(i / 15), BAR - 40 - ticks(i / 15), 40 + 7 * i, 'L']);
    const { steps } = buildChart(makeSong([...tune, ...small, ...chord], { tempo: [{ tick: 0, bpm }] }));
    return steps.filter(({ tick }) => tick > LINE - BEAT / 2).map(({ bar }) => bar);
  };
  for (const off of [0, 1]) {
    for (const [ms, bpm] of [[50, 60], [60, 60], [65, 60], [65, 72], [65, 96]]) {
      for (const count of [1, 2, 3]) {
        const bars = barsOf(count, ms, bpm, off);
        const what = `${count} of ${ms} ms at ${bpm} BPM${off ? ', played' : ''}`;
        assert.ok(bars.length <= count + 1 && bars.every((bar) => bar === 4), `${what}: ${bars}`);
      }
    }
  }
});

test('a short value stays in its bar, also where it is let go for a chord that its hand rolls up to the bar line', () => {
  // A sixteenth or a third of a beat up to the line, by its place: it has less time, as the chord begins before the line.
  const barsOf = (value, ms, bpm, count, isBefore = true) => {
    const by = Math.round((ms * BEAT * bpm) / 60000);
    const from = isBefore ? LINE - (count - 1) * by : LINE;
    const beats = Array.from({ length: 11 }, (_, i) => [i * BEAT, BEAT, 48 + (i % 5), 'L']);
    const tune = [[LINE - BEAT, BEAT - value, 72, 'R'], [LINE - value, from - LINE + value, 74, 'R']];
    const chord = Array.from({ length: count }, (_, i) => [from + i * by, LINE + BEAT - from - i * by, 60 + 5 * i, 'R']);
    const { steps } = buildChart(makeSong([...beats, ...tune, ...chord], { tempo: [{ tick: 0, bpm }] }), { hands: 'right' });
    return steps.map(({ bar }) => bar);
  };
  for (const [value, ms, bpm, count] of [
    [BEAT / 4, 30, 120, 3], [BEAT / 4, 40, 96, 3], [BEAT / 4, 25, 132, 3], [BEAT / 4, 20, 120, 4], [BEAT / 3, 40, 144, 3],
  ]) {
    assert.deepEqual(barsOf(value, ms, bpm, count), [3, 3, 4], `${value} ticks, ${count} keys ${ms} ms apart, ${bpm} BPM`);
  }
  // Where the chord is rolled from the line on, a value ends with the first key of it, also one that is as long as MuseScore's small notes.
  for (const [value, bpm] of [[BEAT / 8, 115], [BEAT / 6, 154], [BEAT / 4, 231]]) {
    assert.deepEqual(barsOf(value, 40, bpm, 3, false), [3, 3, 4], `${value} ticks before a chord from the line on, ${bpm} BPM`);
  }
});

test('a section that begins with small notes begins with them, and the one before does not end on them', () => {
  const parts = {
    sections: [{ label: 'Part 1', tick: 0 }, { label: 'Part 2', tick: LINE }],
    chords: [{ tick: 0, symbol: 'F' }, { tick: LINE, symbol: 'C' }],
  };
  for (const isPlayed of [false, true]) {
    const { steps, sections } = smallBefore(2, 50, { isPlayed, ...parts });
    const from = steps.findIndex(({ notes: [{ midi }] }) => midi === 70);
    assert.deepEqual(sections.map(({ firstStep, lastStep, firstBar, lastBar }) => [firstStep, lastStep, firstBar, lastBar]),
      [[0, from - 1, 1, 3], [from, steps.length - 1, 4, 4]]);
    const around = steps.slice(from - 1, from + 3).map(({ section, chord }) => `${section} ${chord}`);
    assert.deepEqual(around, ['0 F', '1 C', '1 C', '1 C']);
    assert.ok(steps[from].tick < LINE && steps[from].time < sections[1].time, 'they are struck when they were');
  }
});

test('a value is no small note, however short it is, and stays in its bar', () => {
  const bars = (chart) => beforeLine(chart).map(({ bar }) => bar);
  const written = (notes, bpm) => bars(buildChart(makeSong([
    ...Array.from({ length: 11 }, (_, i) => [i * BEAT, BEAT - 20, 60, 'R']), ...notes, [LINE, BEAT, 72, 'R'], [LINE + BEAT, BEAT, 71, 'R'],
  ], { tempo: [{ tick: 0, bpm }] })));
  // A sixteenth, a 32nd and a sixteenth of a triplet before the line at tempi where it takes 40 to 90 ms, held to its end or let go sooner.
  for (const [ticks, bpm] of [[120, 170], [120, 240], [80, 120], [80, 200], [60, 90], [60, 116], [60, 180]]) {
    for (const count of [1, Math.floor(200 / ticks)]) {
      for (const dur of [ticks, Math.round(0.6 * ticks)]) {
        const run = Array.from({ length: count }, (_, i) => [LINE - (count - i) * ticks, dur, 65 + i, 'R']);
        assert.deepEqual(written(run, bpm), [...Array(count).fill(3), 4], `${count} of ${ticks} ticks at ${bpm} BPM`);
      }
    }
  }
  // Nor is a 32nd that is a little off, as some programs put them, or a sixteenth of which small notes have taken a part.
  for (const off of [-4, -2, 2, 4]) assert.deepEqual(written([[LINE - 60 + off, 60 - off, 69, 'R']], 96), [3, 4], `${off} ticks off`);
  const cut = [[LINE - 120, 78, 67, 'R'], [LINE - 42, 21, 69, 'R'], [LINE - 21, 21, 71, 'R']];
  assert.deepEqual(written(cut, 120), [3, 4, 4]);
  // What is held on for longer while the next key is struck is no small note, and nor are any between which the other hand strikes.
  const one = (dur, more = []) => bars(smallBefore(0, 0, { more: [[LINE - 48, dur, 71, 'R'], ...more] }));
  assert.deepEqual([one(40), one(96), one(98)], [[4, 4], [4, 4], [3, 4]]);
  const two = (...more) => bars(smallBefore(2, 50, { more }));
  assert.deepEqual([two(), two([LINE - 80, 200, 40, 'L'])], [[4, 4, 4], [3, 3, 4]]);
  // Where somebody has played: the last of some quick notes is none.
  const quick = (count) => Array.from({ length: count }, (_, i) => [LINE - 58 * (count - i) + 5, 45, 60 + i, 'R']);
  const played = (count) => bars(buildChart(makeSong([...warmUp(2), ...quick(count), [LINE + 9, BEAT, 72, 'R'], ...SECOND_BEAT])));
  assert.deepEqual([1, 3, 4, 5].map((count) => played(count).slice(-2)), [[4, 4], [4, 4], [3, 4], [3, 4]]);
  // Nor is a short one before every other beat, or every third, which is a rhythm. Where there are fewer of them they are, and count
  // before a line: one for every four beats, and not one more.
  const isBefore = (beats) => Array.from({ length: 24 }, (_, i) => [
    [i * BEAT + 11 - (i % 3) * 9, BEAT - 90, 60, 'R'], ...(i < 23 && beats(i) ? [[(i + 1) * BEAT - 50, 40, 62, 'R']] : []),
  ]).flat();
  const overLine = (beats) => buildChart(makeSong(isBefore(beats))).steps
    .filter(({ bar, tick, notes: [{ midi }] }) => midi === 62 && tick < (bar - 1) * BAR).map(({ bar }) => bar);
  assert.deepEqual([overLine((i) => i % 2 === 1), overLine((i) => i % 3 === 2), overLine((i) => i % 8 === 1)], [[], [], []]);
  assert.deepEqual([overLine((i) => i % 4 === 3), overLine((i) => i % 8 === 3)], [[2, 3, 4, 5, 6], [2, 4, 6]]);
  assert.deepEqual([overLine((i) => i % 4 === 3 || i < 1), overLine((i) => i % 4 === 3 || i < 2)], [[2, 3, 4, 5, 6], []]);
});

test('the end of a tuplet before a bar line is no small notes, also where its first notes are tied or silent', () => {
  // The bars of the last `count` notes, each so many ticks long, before the line of bar 4, and of what is on it. The note before them is
  // held up to them, or ends a beat before the line. A pickup of a sixteenth puts every line beside the beats of the song.
  const bars = (count, ticks, bpm, { pickup = 0, isTied = false } = {}) => {
    const line = pickup + LINE;
    const from = line - 2 * BEAT;
    const places = Array.from({ length: count + 1 }, (_, i) => Math.round(line - (count - i) * ticks));
    const { steps } = buildChart(makeSong([
      ...Array.from({ length: 10 }, (_, i) => [pickup + i * BEAT, BEAT, 60 + (i % 3), 'R']),
      [from, isTied ? places[0] - from : BEAT, 64, 'R'],
      ...places.slice(0, count).map((tick, i) => [tick, places[i + 1] - tick, 65 + i, 'R']),
      [line, BEAT, 72, 'R'], [line + BEAT, BEAT, 71, 'R'],
    ], {
      tempo: [{ tick: 0, bpm }],
      timeSignatures: [...(pickup ? [{ tick: 0, num: 1, den: 16 }] : []), { tick: pickup, num: 4, den: 4 }],
    }));
    return steps.filter(({ tick }) => tick >= places[0] && tick <= line).map(({ bar }) => bar);
  };
  const values = (count) => [...Array(count).fill(3), 4];
  const small = (count) => Array(count + 1).fill(4);
  for (const pickup of [0, BEAT / 4]) {
    const told = (what, bpm) => `${what} at ${bpm} BPM${pickup ? ', after a pickup' : ''}`;
    for (const [part, bpm] of [[5, 140], [5, 160], [5, 220], [7, 100], [7, 130], [7, 160]]) {
      for (const count of [3, 4]) {
        for (const isTied of [true, false]) {
          assert.deepEqual(bars(count, BEAT / part, bpm, { pickup, isTied }), values(count), told(`the last ${count} of ${part}`, bpm));
        }
      }
      // Two that are as long as that are small notes more often.
      assert.deepEqual(bars(2, BEAT / part, bpm, { pickup }), small(2), told(`the last 2 of ${part}`, bpm));
    }
    // So are more than two at the tempi where those of MuseScore are as long as that.
    for (const bpm of [132, 184]) {
      const ticks = (0.065 * bpm * BEAT) / 60;
      for (const count of [3, 4]) assert.deepEqual(bars(count, ticks, bpm, { pickup }), small(count), told(`${count} of 65 ms`, bpm));
    }
    for (const bpm of [112, 130, 150]) {
      for (const count of [1, 3]) assert.deepEqual(bars(count, BEAT / 6, bpm, { pickup }), values(count), told(`${count} of 6`, bpm));
    }
  }
});

test('what begins with a bar begins with its first beat, also where that is struck early', () => {
  const parts = {
    sections: [{ label: 'Part 1', tick: 0 }, { label: 'Part 2', tick: LINE }],
    chords: [{ tick: 0, symbol: 'F' }, { tick: LINE, symbol: 'C' }],
  };
  const { steps, sections } = aroundLine([[30, 60, 'R']], parts);
  assert.deepEqual([steps[0].section, steps[0].chord], [1, 'C']);
  assert.deepEqual(
    sections.map(({ firstStep, lastStep, firstBar, lastBar }) => [firstStep, lastStep, firstBar, lastBar]),
    [[0, steps[0].index - 1, 1, 3], [steps[0].index, steps[0].index + 1, 4, 4]],
  );
  const later = aroundLine([[80, 60, 'R']], parts);
  assert.deepEqual([later.steps[0].section, later.steps[0].chord], [0, 'F'], 'and what is struck before that is in the part before');
});

test('a harmony that begins inside a bar is named over what is struck on its beat, also where that is a little early', () => {
  // The line that `aroundLine` strikes around is the third beat of a bar here, as two beats come before bar 1.
  const inBar = {
    timeSignatures: [{ tick: 0, num: 2, den: 4 }, { tick: 2 * BEAT, num: 4, den: 4 }],
    chords: [{ tick: 0, symbol: 'F' }, { tick: LINE, symbol: 'C' }],
  };
  const named = (keys, extra) => aroundLine(keys, { ...inBar, ...extra }).steps.map(({ chord }) => chord).join(' ');
  // As early as a first beat may be: by a tenth of a beat and 20 ms, at any tempo.
  for (const [bpm, limit] of [[60, 120], [90, 86.7], [120, 70], [180, 53.3]]) {
    assert.equal(named([[limit - 2, 60, 'R']], { bpm }), 'C', `${limit - 2} ms before the beat at ${bpm} BPM`);
    assert.equal(named([[limit + 2, 60, 'R']], { bpm }), 'F', `${limit + 2} ms before the beat at ${bpm} BPM`);
  }
  assert.deepEqual(aroundLine([[30, 60, 'R']], inBar).steps.map(({ bar, beat }) => [bar, round(beat)]), [[3, round(3 - 29 / BEAT)]],
    'its place in the bar stays when it is struck');
  // The hands are apart, and the one that is ahead is farther from the beat than the other: both are on it.
  assert.equal(named([[45, 36, 'L'], [-20, 72, 'R']]), 'C C');
  assert.equal(named([[60, 72, 'R'], [-5, 36, 'L']]), 'C C');
  // The last of a run of sixteenths leads to the beat, whether that is early as well, to the tick, or late. So does a small note.
  for (const beat of [15, 0, -40]) {
    assert.equal(named([[310, 57, 'R', 100], [185, 59, 'R', 100], [60, 60, 'R', 40], [beat, 62, 'R']]), 'F F F C', `${beat} ms before it`);
  }
  assert.equal(named([[50, 71, 'R', 40], [-4, 72, 'R']]), 'F C');
  // A chord that is rolled up to what the other hand strikes on the beat is there, and one that is over before it is not.
  const rolled = (from) => [0, 1, 2, 3].map((i) => [from - 60 * i, 48 + 7 * i, 'L', 900]);
  assert.equal(named([...rolled(180), [10, 84, 'R', 600]]), 'C');
  assert.equal(named([...rolled(300), [-20, 84, 'R', 600]]), 'F C');
  // A name for every beat, each struck up to 30 ms before it or behind it.
  const off = [3, -12, 17, -29, 8, -21, 26, -7];
  const beats = off.map((ticks, i) => [i * BEAT + ticks, BEAT - 40, 60 + i, 'R']);
  const chords = [...'CDEFGABC'].map((symbol, i) => ({ tick: i * BEAT, symbol }));
  assert.equal(buildChart(makeSong(beats, { chords })).steps.map((step) => step.chord).join(''), 'CDEFGABC');
  // In a song that was written what is on the grid means what it says: a 32nd before the beat belongs before it, at any tempo. What is
  // off it is as somebody has struck it.
  const written = Array.from({ length: 32 }, (_, i) => [(BEAT / 4) * i, 90, 60 + (i % 12), 'R']);
  const beside = (ticks, bpm) => named([], { before: written, after: [[LINE - ticks, 300, 60, 'R'], [LINE + BEAT, 300, 62, 'R']], bpm });
  assert.deepEqual([beside(60, 120), beside(60, 300), beside(29, 120), beside(0, 120)], ['F', 'F', 'C', 'C']);
});

test('a key that is let go a little after the last bar line makes no bar of its own', () => {
  const bars = (dur) => buildChart(makeSong([[0, BEAT, 60, 'R'], [3 * BEAT, dur, 64, 'R']])).bars.length;
  assert.deepEqual([BEAT, BEAT + 1, BEAT + BEAT / 4, BEAT + BEAT / 4 + 1].map(bars), [1, 1, 1, 2]);
  assert.equal(buildChart(makeSong([[0, BEAT, 60, 'R'], [BAR, 10, 64, 'R']])).bars.length, 2, 'a strike needs its bar, however short');
  // A first beat struck early needs it as well, and nothing else that comes before the line.
  const last = (ms) => aroundLine([[ms, 60, 'R', 60]], { after: [] });
  assert.deepEqual([last(30).bars.length, ...placed(last(30))], [4, [4, 1]]);
  assert.deepEqual([last(80).bars.length, placed(last(80))[0][0]], [3, 3]);
  // In a song that was written as well, where a good part of it lies after the line. What is let go there, or hardly later, is a short
  // value at the end of the bar.
  const written = (early, dur) => {
    const { bars: { length }, steps } = buildChart(makeSong([[0, BEAT, 60, 'R'], [BEAT, BEAT, 62, 'R'], [BAR - early, dur, 64, 'R']]));
    return [length, steps[2].bar];
  };
  for (const early of [0, 1, 2, 20, 50]) assert.deepEqual(written(early, early + 20), [2, 2], `${early} ticks early`);
  for (const value of [BEAT / 6, BEAT / 8, BEAT / 12, BEAT / 16]) {
    for (const dur of [value, value + 1, 1.2 * value]) assert.deepEqual(written(value, dur), [1, 1], `${value} ticks, held for ${dur}`);
  }
  // One that is no more than a tick before the line is on it, however short.
  assert.deepEqual([written(1, 1), written(2, 1)], [[2, 2], [1, 1]]);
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
    { midi: 36, hand: 'L', tick: 0, dur: BAR, time: 0, seconds: 2, finger: 0 },
    { midi: 43, hand: 'L', tick: 2 * BEAT, dur: BEAT, time: 1, seconds: 0.5, finger: 0 },
    { midi: 52, hand: 'L', tick: 2 * BEAT + 12, dur: BEAT, time: 1.0125, seconds: 0.5, finger: 0 },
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

// ----------------------------------------------------------- fingers

test('every note to play says which finger strikes it, the same whether its hand is practised alone or with the other', () => {
  const song = songFrom(readFileSync(SONG_FILE));
  const both = buildChart(song);
  const fingers = new Map();
  for (const { notes } of both.steps) {
    for (const { hand, tick, midi, finger } of notes) {
      assert.ok(Number.isInteger(finger) && finger >= 1 && finger <= 5, `${hand} ${tick} ${midi} is struck by finger ${finger}`);
      fingers.set(`${hand} ${tick} ${midi}`, finger);
    }
  }
  for (const [hands, letter] of [['right', 'R'], ['left', 'L']]) {
    const alone = buildChart(song, { hands });
    for (const { notes } of alone.steps) {
      for (const { hand, tick, midi, finger } of notes) {
        const name = `${hand} ${tick} ${midi}`;
        // A key that both hands strike at once is one key of the step, and said to be that of one of them.
        if (fingers.has(name)) assert.equal(finger, fingers.get(name), name);
      }
    }
    assert.ok(alone.context.length > 1000);
    assert.ok(alone.context.every(({ hand, finger }) => hand !== letter && finger === 0));
  }
});

test('the fingers are those for the keys that are struck: of the song as it is moved, each key once', () => {
  const scale = [60, 62, 64, 65, 67, 69, 71, 72].map((midi, i) => [i * BEAT / 2, BEAT / 2, midi, 'R']);
  const fingersIn = (chart) => chart.steps.map(({ notes }) => notes.map(({ finger }) => finger).join('')).join(' ');
  assert.equal(fingersIn(buildChart(makeSong(scale))), '1 2 3 1 2 3 4 5');
  assert.equal(fingersIn(buildChart(makeSong(scale), { transpose: 5 })), '1 2 3 4 1 2 3 4'); // F major
  assert.equal(fingersIn(buildChart(makeSong(scale), { transpose: 3 })), '2 1 2 3 4 1 2 3'); // E flat major
  // A key that stands twice in a chord, and one that both hands strike: of the first of them, as everything else in the note.
  const twice = makeSong([
    [0, BEAT, 60, 'R'], [0, 2 * BEAT, 60, 'R'], [0, BEAT, 64, 'R'], [0, BEAT, 67, 'R'],
    [BEAT, BEAT, 60, 'L'], [BEAT, BEAT, 60, 'R'],
  ]);
  const [chord, shared] = buildChart(twice).steps;
  assert.deepEqual(chord.notes.map(({ midi, finger }) => [midi, finger]), [[60, 1], [64, 3], [67, 5]]);
  assert.equal(shared.notes.length, 1);
  const alone = buildChart(twice, { hands: shared.notes[0].hand === 'R' ? 'right' : 'left' });
  assert.equal(shared.notes[0].finger, alone.steps.at(-1).notes[0].finger);
});

test('a song of more than 20000 notes has no fingers, whichever hand is practised and wherever it is moved, and its chart says so', () => {
  const chord = [40, 43, 47, 52, 64, 67, 71, 76]; // four keys for each hand
  const notes = Array.from({ length: 20000 }, (_, i) => [Math.floor(i / 8) * BEAT, BEAT, chord[i % 8], i % 8 < 4 ? 'L' : 'R']);
  const longest = makeSong(notes);
  // One more, and that one is off the piano when the song is moved down.
  const tooLong = makeSong([...notes, [2500 * BEAT, BEAT, 21, 'L']]);
  const fingersIn = ({ steps }) => new Set(steps.flatMap((step) => step.notes.map(({ finger }) => finger)));
  for (const options of [{}, { hands: 'right' }, { hands: 'left' }, { transpose: -1 }]) {
    const [chart, bare] = [buildChart(longest, options), buildChart(tooLong, options)];
    assert.ok(chart.fingered && !fingersIn(chart).has(0), JSON.stringify(options));
    assert.deepEqual([bare.fingered, [...fingersIn(bare)]], [false, [0]], JSON.stringify(options));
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

test('the key of a chart says which degrees the song raises, whichever hands are practised', () => {
  const key = { tonic: 'G', mode: 'major', accidentals: 1 };
  // A bar of G major, one of F sharp major and one of B major. Each key of a chord is struck so many ticks after the one below it.
  const chords = [[67, 71, 74], [66, 70, 73], [66, 71, 75]];
  const struck = (late) => makeSong([
    ...chords.flatMap((chord, bar) => chord.map((midi, i) => [bar * BAR + late * i, BAR / 2, midi, 'R'])),
    [0, BAR, 43, 'L'], [BAR, BAR, 42, 'L'],
  ], { key });
  const song = struck(0);
  const names = (chart) => {
    const nameOf = (midi) => noteName(midi, { key: chart.song.key, octave: false });
    return chart.steps.map((step) => keys(step).map(nameOf).join(' '));
  };
  assert.deepEqual(names(buildChart(song)), ['G G B D', 'F# F# A# C#', 'F# B D#']);
  for (const hands of ['both', 'right', 'left']) assert.deepEqual(buildChart(song, { hands }).song.key, { ...key, raised: [1, 3, 6, 8] });
  assert.deepEqual(song.key, key, 'the song itself has the key it came with');
  assert.deepEqual(names(buildChart(song, { transpose: 7 })), ['D D F# A', 'C# C# F G#', 'C# F# A#'], 'the same degrees in another key');
  assert.deepEqual(buildChart(struck(12)).song.key.raised, [1, 3, 6, 8], 'what is struck together is told as it is for the steps');
  const usual = makeSong([[0, BAR, 67, 'R'], [0, BAR, 70, 'R'], [0, BAR, 74, 'R']], { key });
  assert.equal(buildChart(usual).song, usual, 'where the usual names do nothing is said');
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
  const labels = ['Intro', 'Chorus', 'Verse', 'Chorus', 'Verse', 'Solo 1', 'Bridge', 'Chorus'];
  const song = makeSong(
    labels.flatMap((_, i) => [[i * 2 * BAR, BEAT, 60 + i, 'R'], [i * 2 * BAR + BAR, BEAT, 48 + i, 'L']]),
    { sections: labels.map((label, i) => ({ label, tick: i * 2 * BAR })) },
  );
  const chart = buildChart(song);
  const names = ['Intro', 'Chorus 1', 'Verse 1', 'Chorus 2', 'Verse 2', 'Solo 1', 'Bridge', 'Chorus 3'];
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
      notes: [{ midi: 60, hand: 'R', tick: 0, dur: 96, time: 0, seconds: 0.5, finger: 1 }],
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
      notes: [{ midi: 64, hand: 'R', tick: 96, dur: 96, time: 0.5, seconds: 0.5, finger: 3 }],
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

// Whether step i is meant for a beat after the one it begins in, the slow way, where somebody has played: what is struck by a tenth of a
// beat and 20 ms before one, or less, is meant for it, unless each hand that strikes it is nearer to the beat with its next strike.
function isEarlySlowly({ tickToTime, timeToTick, song: { ppq } }, groups, i, beat) {
  const placeOf = (group) => whereStruck(group, (tick) => tick, tickToTime).place;
  const isNear = (tick) => timeToTick(tickToTime(tick) + 0.02) + ppq / 10 > beat;
  const group = groups[i];
  const last = group[group.length - 1].tick;
  return isNear(last) && isNear(placeOf(group)) && ['L', 'R'].some((hand) => {
    if (group.every((note) => note.hand !== hand)) return false;
    const next = groups.slice(i + 1).find((other) => other.some((note) => note.hand === hand));
    return last >= beat || !next || placeOf(next) - beat >= beat - placeOf(group);
  });
}

// The bar of each step, as its index in `bars`, the slow way: with what is early for the first beat of the next one, where somebody
// `hasPlayed`.
function barsSlowly(chart, groups, bars, hasPlayed) {
  const found = [];
  groups.forEach((group, i) => {
    const bar = Math.max(found[i - 1] ?? 0, bars.findLastIndex(({ tick }) => tick <= group[0].tick));
    const isNext = hasPlayed && bar + 1 < bars.length && isEarlySlowly(chart, groups, i, bars[bar + 1].tick);
    found.push(isNext ? bar + 1 : bar);
  });
  return found;
}

test('every step of a random song is what a slow reading of the song makes it', () => {
  let early = 0;
  let small = 0;
  let ahead = 0;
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
      // The steps are what is struck together (which notes are is told by the tests above), each note once and in order.
      const endOf = new Map(selected.map((note, i) => [note, ends[i]]));
      const groups = chart.together(selected).map((group) => group.map((note) => ({ note, end: endOf.get(note) })));
      const inSteps = groups.flat().map(({ note }) => note);
      assert.ok(inSteps.length === selected.length && new Set(inSteps).size === selected.length, `${label}: a note is lost or doubled`);
      assert.equal(chart.steps.length, groups.length, label);
      const bars = songBars(song);
      // Where the ticks are anywhere somebody has played. The other songs are loose or not, but each is one of the two all through.
      const strikes = chart.together(selected);
      const [plain, played] = [false, true].map((hasPlayed) => barsSlowly(chart, strikes, bars, hasPlayed));
      const isApart = (found) => (step, i) => step.bar !== chart.bars[found[i]].number;
      const isPlain = !dense && chart.steps.filter(isApart(plain)).length <= chart.steps.filter(isApart(played)).length;
      const barOf = isPlain ? plain : played;
      early += barOf.filter((bar, i) => bar !== plain[i]).length;
      // Small notes are in the bar of what follows them, and nothing else is (which are small is told by the tests above).
      for (let i = barOf.length - 2; i >= 0; i--) {
        const [step, next] = chart.steps.slice(i, i + 2);
        if (!isApart(barOf)(step, i) || barOf[i] >= barOf[i + 1] || next.time - step.time > 0.09) continue;
        barOf[i] = barOf[i + 1];
        small += 1;
      }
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
        const bar = bars[barOf[i]];
        const at = Math.max(tick, bar.tick);
        assert.equal(step.bar, chart.bars[barOf[i]].number, `${where}: bar`);
        near(step.beat, 1 + ((at - bar.tick) * bar.den) / (4 * ppq), `${where}: beat`);
        const section = Math.max(0, song.sections.findLastIndex((entry) => entry.tick <= at));
        assert.equal(chart.sections[step.section].tick, song.sections[section].tick, `${where}: section`);
        // A harmony that begins inside a bar begins with what is struck on its beat, by the rule that a bar begins with its first beat.
        const inForce = song.chords.findLast((entry) => entry.tick <= at)?.symbol ?? null;
        const begun = song.chords.findLast((entry) => entry.tick <= at || (!isPlain && isEarlySlowly(chart, strikes, i, entry.tick)));
        assert.equal(step.chord, begun?.symbol ?? null, `${where}: chord`);
        if (step.chord !== inForce) ahead += 1;
        near(step.time, chart.tickToTime(tick), `${where}: time`);
      });
      chart.sections.forEach((section, i) => {
        const mine = chart.steps.filter((step) => step.section === i);
        assert.deepEqual([section.firstStep, section.lastStep], [mine[0].index, mine[mine.length - 1].index], `${label}, section ${i}`);
      });
    }
  }
  assert.ok(early > 50 && small < early / 5, `${early} first beats are early, and ${small} small notes lead to one`);
  assert.ok(ahead > 20, `${ahead} steps have the name of a harmony that begins a little later`);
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

// ------------------------------------------------------- a whole song

// "The Entertainer" (tests/songs/README.md). What is said of it was counted in its MIDI file by a few lines that know nothing of the
// chart: every note of it is on the grid of sixteenths, so a step is what is struck at one tick and nothing else.
const SONG = songFrom(readFileSync(SONG_FILE));

test('a whole song charts as expected with both hands', () => {
  const chart = buildChart(SONG);
  assert.equal(chart.steps.length, 952);
  assert.equal(chart.steps.filter((step) => step.rolled).length, 0, 'rolled chords');
  assert.equal(chart.steps.reduce((count, step) => count + step.notes.length, 0), 2581, 'every note is in a step');
  assert.equal(Math.max(...chart.steps.map((step) => step.notes.length)), 6, 'chords of up to six notes');
  assert.deepEqual(chart.range, { low: 30, high: 91 });
  near(chart.duration, 142320 / 928, 'duration: 928 ticks to the second at 116 BPM');
  assert.deepEqual(chart.context, []);

  assert.deepEqual(chart.bars.map((bar) => bar.number), Array.from({ length: 75 }, (_, i) => i), 'a pickup bar and bars 1 to 74');
  assert.deepEqual(chart.bars[0], { number: 0, tick: 0, time: 0, num: 1, den: 4 });
  assert.deepEqual([chart.bars[1].tick, chart.bars[74].tick], [480, 480 + 73 * 1920]);

  const first = chart.steps[0];
  assert.deepEqual([first.tick, first.bar, first.beat, first.chord, first.rolled], [0, 0, 1, 'Ab', false]);
  assert.deepEqual(keys(first), [32, 44, 68, 72, 75, 80]);
  const downbeat = chart.steps[3];
  assert.deepEqual([downbeat.tick, downbeat.bar, downbeat.beat], [480, 1, 1]);
  assert.deepEqual(keys(downbeat), [49, 65]);
  assert.deepEqual(chart.steps[6].held, [53, 56, 61], 'the left-hand chord is held under the melody');
  assert.deepEqual(targetFor(chart, 0, 4), {
    id: 0,
    notes: [32, 44, 68, 72, 75, 80],
    held: [],
    also: [],
    then: [
      { id: 1, notes: [56, 60, 63], held: [], also: [] },
      { id: 2, notes: [64], held: [56, 60], also: [] },
      { id: 3, notes: [49, 65], held: [], also: [] },
      { id: 4, notes: [73], held: [49], also: [] },
    ],
  });
});

test('the steps of a whole song show the harmony that sounds at each', () => {
  const chart = buildChart(SONG);
  // In bar 7 the bass comes down a step on every beat: D flat, a C flat that only leads on, B flat and A.
  assert.deepEqual(chart.steps.filter((step) => step.bar === 7).map((step) => [step.beat, step.chord]), [
    [1, 'Db'], [1.25, 'Db'], [1.5, 'Db'], [1.75, 'Db'], [2, 'Db'], [2.25, 'Db'], [2.5, 'Db'], [2.75, 'Db'],
    [3, 'Gb'], [3.25, 'Gb'], [3.5, 'Gb'], [3.75, 'Gb'], [4, 'Gbm'], [4.25, 'Gbm'], [4.5, 'Gbm'], [4.75, 'Gbm'],
  ]);
  // The end: the chord on the second degree, the one on the fifth, and home.
  assert.deepEqual(chart.steps.filter((step) => step.bar >= 74).map((step) => [step.bar, step.beat, keys(step), step.chord]), [
    [74, 1, [46, 58, 67, 73], 'Eb7'],
    [74, 1.5, [39, 51, 67, 73], 'Eb7'],
    [74, 2, [44, 56, 66, 72, 77], 'Ab7'],
    [74, 2.25, [66, 72, 75], 'Ab7'],
    [74, 2.5, [48, 60], 'Ab7'],
    [74, 2.75, [65, 68, 73], 'Ab7'],
    [74, 3, [49, 61], 'Db'],
    [74, 3.5, [44, 56], 'Db'],
    [74, 4, [37, 49, 73, 77, 80, 85], 'Db'],
  ]);
});

test('the steps of a whole song are in order and consistent', () => {
  for (const hands of ['both', 'right', 'left']) {
    const chart = buildChart(SONG, { hands });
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
      assert.ok(step.bar >= 0 && step.bar <= 74 && step.beat >= 1 && step.beat < 5);
      assert.ok(chart.sections[step.section].firstStep <= i && i <= chart.sections[step.section].lastStep);
      assert.equal(chart.stepAt(step.time), i);
      near(chart.timeToTick(step.time), step.tick, 'tick of a step');
    });
  }
});

test('a whole song names the keys of the other hand around every step', () => {
  const both = buildChart(SONG);
  assert.ok(both.steps.every((step) => Array.isArray(step.also) && step.also.length === 0), 'both hands: a step has keys of another hand');
  const expected = {
    right: { steps: 774, withKeys: 754, keys: 2238, most: 10, first: [32, 44], last: [37, 44, 49, 56, 61], passedOn: [] },
    // Six times the left hand comes to an F that the right hand has just had.
    left: {
      steps: 569,
      withKeys: 543,
      keys: 2266,
      most: 11,
      first: [68, 72, 75, 80],
      last: [73, 77, 80, 85],
      passedOn: [[131, 65], [147, 65], [163, 65], [195, 65], [211, 65], [227, 65]],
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
    const chart = buildChart(SONG, { hands });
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

test('a whole song charts one hand at a time', () => {
  const right = buildChart(SONG, { hands: 'right' });
  const left = buildChart(SONG, { hands: 'left' });
  assert.deepEqual([right.steps.length, right.context.length], [774, 1208]);
  assert.deepEqual([left.steps.length, left.context.length], [569, 1373]);
  assert.equal(right.steps.reduce((count, step) => count + step.notes.length, 0), 1373);
  assert.equal(left.steps.reduce((count, step) => count + step.notes.length, 0), 1208);
  for (const chart of [right, left]) {
    assert.equal(chart.steps.filter((step) => step.rolled).length, 0, 'rolled chords');
    assert.deepEqual(chart.range, { low: 30, high: 91 });
    near(chart.duration, 142320 / 928, 'duration');
    assert.equal(chart.sections.length, 10);
  }
});

test('the sections of a whole song are named and placed', () => {
  const chart = buildChart(SONG);
  assert.deepEqual(
    chart.sections.map((section) => section.name),
    ['Part A 1', 'Part A 2', 'Part B 1', 'Part B 2', 'Part A 3', 'Trio 1', 'Trio 2', 'Bridge', 'Part C 1', 'Part C 2'],
  );
  assert.deepEqual(chart.sections.map((section) => [section.firstBar, section.lastBar, section.firstStep, section.lastStep]), [
    [0, 8, 0, 105], // Part A 1
    [9, 16, 106, 209], // Part A 2
    [17, 24, 210, 322], // Part B 1
    [25, 32, 323, 434], // Part B 2
    [33, 40, 435, 535], // Part A 3
    [41, 48, 536, 629], // Trio 1
    [49, 56, 630, 718], // Trio 2
    [57, 58, 719, 741], // Bridge
    [59, 66, 742, 847], // Part C 1
    [67, 74, 848, 951], // Part C 2
  ]);
  near(chart.sections[1].time, 15840 / 928, 'Part A 2 starts');
  chart.sections.forEach((section, i) => {
    assert.equal(chart.steps[section.firstStep].tick, section.tick, 'each section starts with a step on its first beat');
    assert.equal(section.firstStep, i === 0 ? 0 : chart.sections[i - 1].lastStep + 1);
  });
});

test('a whole song can be transposed', () => {
  const up = buildChart(SONG, { transpose: 2 });
  // The second note of the song leads to the third of the key: a D sharp in C, where it is mostly printed, and an F sharp here.
  assert.deepEqual(up.song.key, { tonic: 'Eb', mode: 'major', accidentals: -3, raised: [1, 3, 6] });
  // From the third beat of bar 7: Gb Gbm Db Ab Db.
  const after = up.song.chords.filter((chord) => chord.tick >= 480 + 6 * 1920 + 960);
  assert.deepEqual(after.slice(0, 5).map((chord) => chord.symbol), ['Ab', 'Abm', 'Eb', 'Bb', 'Eb']);
  assert.deepEqual(keys(up.steps[0]), [34, 46, 70, 74, 77, 82]);
  assert.deepEqual(up.range, { low: 32, high: 93 });
  assert.equal(up.steps.length, 952);
  // Ten semitones down the lowest note, G flat 1, is off the keyboard. It is struck once, as an octave.
  const down = buildChart(SONG, { transpose: -10 });
  assert.deepEqual(down.song.key, up.song.key);
  assert.equal(down.song.notes.length, 2580);
  assert.deepEqual(down.range, { low: 22, high: 81 });
  assert.equal(down.steps.length, 952);
  // In G flat major the chord on the fourth degree, G flat in the song, is C flat.
  const inGFlat = buildChart(SONG, { transpose: 5 }).song;
  assert.deepEqual(inGFlat.key, { tonic: 'Gb', mode: 'major', accidentals: -6, raised: [1, 3, 6] });
  const symbols = new Set(inGFlat.chords.map((chord) => chord.symbol));
  assert.ok(symbols.has('Cb') && symbols.has('Cbm') && !symbols.has('B'), 'the chord on C flat is not written B');
});

// ------------------------------------------------------------------------------------- lyrics

const sungSong = {
  title: 'Four beats',
  ppq: 480,
  tempo: [{ tick: 0, bpm: 60 }],
  notes: [
    ...[0, 480, 960, 1440].map((tick) => ({ tick, dur: 400, midi: 72, hand: 'R', vel: 80 })),
    ...[0, 960].map((tick) => ({ tick, dur: 900, midi: 48, hand: 'L', vel: 80 })),
  ],
  lyrics: [
    { tick: 0, text: 'slith', joins: true, line: true },
    { tick: 480, text: 'y', joins: false, line: false },
    { tick: 720, text: 'toves', joins: false, line: false },
    { tick: 1430, text: 'did', joins: false, line: true },
  ],
};
const sungIn = (hands) => buildChart(sungSong, { hands }).lyrics.map(({ text, step, on, time }) => [text, step, on, time]);

test('lyrics: each syllable has the step it is sung with, with both hands and with one', () => {
  assert.deepEqual(sungIn('both'), [['slith', 0, true, 0], ['y', 1, true, 1], ['toves', 1, false, 1.5], ['did', 3, true, 1430 / 480]]);
  assert.deepEqual(sungIn('left'), [['slith', 0, true, 0], ['y', 0, false, 1], ['toves', 0, false, 1.5], ['did', 1, false, 1430 / 480]]);
  assert.deepEqual(buildChart(sungSong).lyrics[0], { tick: 0, time: 0, text: 'slith', joins: true, line: true, step: 0, on: true });
});

test('lyrics: a song without words has none, and moved to another key it keeps them', () => {
  assert.deepEqual(buildChart({ ...sungSong, lyrics: undefined }).lyrics, []);
  assert.deepEqual(buildChart(sungSong, { transpose: 3 }).lyrics, buildChart(sungSong).lyrics);
});

test('a key that both hands strike at once has the finger of the hand it is said to be of, whichever that is', () => {
  const song = songFrom(readFileSync(SONG_FILE));
  for (const [from, to, hands] of [['R', 'L', 'right'], ['L', 'R', 'left']]) {
    const own = song.notes.filter(({ hand }) => hand === from);
    const both = buildChart({ ...song, notes: own.flatMap((note) => [note, { ...note, hand: to }]) });
    const alone = buildChart({ ...song, notes: own }, { hands });
    const fingers = ({ steps }) => steps.map(({ notes }) => notes.map(({ finger }) => finger));
    assert.ok(both.steps.every(({ notes }) => notes.every(({ hand }) => hand === from)));
    assert.deepEqual(fingers(both), fingers(alone));
  }
});

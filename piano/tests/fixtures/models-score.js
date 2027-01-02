// Fixtures of the sheet's own (view-score.js): the part as sheet music in every state it has. Opened as
// tests/views.html?fixture=score:<name>; the shots tool takes the same names.
//
// Most are built on the chart of the song with the builders of models.js, like the fixtures there. What that song does not have
// (other metres, clefs that change, notes far above and below the staves, bars full of notes and bars with none) is shown
// with pieces of a few bars that were written for this file, or in a bar that is written into it (a rolled chord, a note held long).
//
// `before` are Models that are shown before the fixture's own: which bars stand where on a sheet that is turned behind the
// player depends on the way there.

import { buildChart } from '../../chart.js';
import { keyFromSignature } from '../../theory.js';

/** The names of the fixtures of this file, in the order they are listed. */
export const SCORE_FIXTURE_NAMES = Object.freeze([
  'first-step', 'due', 'building', 'hand-done', 'wrong', 'wrong-two', 'unsure', 'paused', 'ready', 'count-in', 'along', 'held-over',
  'listen', 'marks', 'turned', 'loop-start', 'loop-end', 'loop-long', 'stretch-end', 'section-done', 'rolled', 'two-voices', 'lowest',
  'song-end', 'finished', 'right-hand', 'left-hand', 'chord-names', 'solfege-chord-names',
  'waltz', 'clefs', 'high', 'dense', 'metres', 'silence', 'signs', 'graces', 'held', 'dotted', 'swing', 'short',
  'fingers', 'fingers-right', 'fingers-left', 'fingers-dense', 'fingers-played', 'fingers-ties', 'fingers-beams', 'fingers-off',
]);

const PPQ = 480;
const KEYS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// The key of a name: 'Bb3', 'F#5'.
function midiOf(name) {
  const [, letter, sign, octave] = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  return 12 * (Number(octave) + 1) + KEYS[letter] + (sign === '#' ? 1 : sign === 'b' ? -1 : 0);
}

/**
 * What a hand plays, written down as text: 'C5:24 r:12 E5+G5:12' are keys and how long they last, in 24ths of a quarter, and `r`
 * where nothing is struck; what is struck short, C5:12', sounds for half of that. Behind a `|` a second voice of the hand begins.
 * @param {'L' | 'R'} hand
 * @param {string} lines
 * @returns {{ notes: Array<{ tick: number, dur: number, midi: number, hand: string, vel: number }>, endTick: number }}  at 480 ticks
 *   a quarter, the first at 0
 */
export function notesOf(hand, lines) {
  const notes = [];
  let endTick = 0;
  for (const line of lines.split('|')) {
    let at = 0;
    for (const token of line.trim().split(/\s+/)) {
      const [, names, units, short] = /^(.+):([\d.]+)('?)$/.exec(token);
      const [tick, dur] = [(at * PPQ) / 24, (Number(units) * PPQ) / (short ? 48 : 24)];
      if (names !== 'r') for (const name of names.split('+')) notes.push({ tick, dur, midi: midiOf(name), hand, vel: 80 });
      at += Number(units);
    }
    endTick = Math.max(endTick, (at * PPQ) / 24);
  }
  return { notes, endTick };
}

/**
 * The chart of a piece written down as text, a line for each hand (see notesOf).
 * @param {{ R: string, L: string, key: [number, boolean], metres?: Array<[number, number, number?]>, parts?: number[],
 *   chords?: Array<[number, string]> }} piece
 *   `key`: the signature (flats below 0) and whether it is minor; `metres`: numerator, denominator and for how many bars, the last
 *   one stays; `parts`: the ticks sections begin at; `chords`: the tick a harmony begins at and its name
 * @returns {import('../../chart.js').Chart}
 */
export function chartOf({ R, L, key, metres = [[4, 4]], parts = [0], chords = [] }, hands = 'both') {
  const both = [notesOf('R', R), notesOf('L', L)];
  const notes = both.flatMap((hand) => hand.notes).sort((a, b) => a.tick - b.tick || a.midi - b.midi);
  const endTick = Math.max(...both.map((hand) => hand.endTick));
  let tick = 0;
  const timeSignatures = metres.map(([num, den, bars = 1]) => {
    const metre = { tick, num, den };
    tick += (bars * num * 4 * PPQ) / den;
    return metre;
  });
  return buildChart({
    id: 'piece', title: 'A piece for looking at', artist: '', credit: '', ppq: PPQ, tempo: [{ tick: 0, bpm: 100 }], timeSignatures,
    key: keyFromSignature(...key), sections: parts.map((start, i) => ({ label: `Part ${i + 1}`, tick: start })), notes, pedal: [],
    chords: chords.map(([start, symbol]) => ({ tick: start, symbol })), endTick,
  }, { hands });
}

const times = (count, text) => Array.from({ length: count }, () => text).join(' ');

/** A bar for the left hand, in 4/4 and with five flats, whose first chord of three is rolled from the bottom. */
export const ROLLED_BAR = 'Ab2:12 F3:12 Ab2:12 Gb3+Ab3+C4:12 Db3:12 F3+Ab3+Db4:12 F3+Ab3+Db4:12 Ab3+C4:12 | r:14 Ab3:10 | r:16 Db4:8';

// How often the left hand of `holding` strikes in each bar behind the pickup.
const STRIKES = [1, 1, 4, 0, 2, 1, 0, 0, 4, 1, 1, 0, 1, 0, 2, 2, 0, 0, 0, 4, 1, 0, 2, 1, 1, 0, 1];

/** The pieces, by the name of their fixture; the last three are for the tests alone. */
export const PIECES = Object.freeze({
  // Three quarters, with a pickup of one, in a key with one sharp.
  waltz: {
    key: [1, false], metres: [[1, 4], [3, 4]], parts: [0, 25 * PPQ],
    R: `D5:24 ${times(4, 'G5:24 B5:12 A5:12 G5:24 F#5:48 E5:24 D5:36 C5:12 B4:12 A4:12 G4:72')}`,
    L: `r:24 ${times(4, 'G3:24 B3+D4:24 B3+D4:24 D3:24 A3+C4:24 A3+C4:24 F#3:24 A3+D4:24 A3+D4:24 G3:24 B3+D4:24 G2:24')}`,
  },
  // Six eighths; the left hand goes up into the treble clef and the right hand down over the bass.
  clefs: {
    key: [-1, true], metres: [[6, 8]],
    R: `${times(2, 'D5:12 F5:12 A5:12 D6:24 C6:12 Bb5:36 A5:36')} ${times(2, 'D3:12 F3:12 A3:12 Bb3:24 G3:12 F3:36 C#3:36')} ` +
      times(2, 'D5:12 F5:12 A5:12 D6:24 C6:12 Bb5:36 A5:36'),
    L: `${times(2, 'D3:36 A2:36 G2:36 A2:36')} ${times(2, 'D2:36 A1:36 G1:36 A1:36')} ` +
      times(2, 'F4:12 A4:12 D5:12 F5:36 G4:12 Bb4:12 D5:12 E5:36'),
  },
  // Both ends of the keyboard at once.
  high: {
    key: [0, false],
    R: `${times(2, 'C5:24 E5:24 G5:24 C6:24')} ${times(8, 'C7:12 E7:12 G7:12 C8:12 B7:12 G7:12 E7:12 C7:12')}`,
    L: `${times(2, 'C3:48 G2:48')} ${times(8, 'C1:48 G1+C1:48')}`,
  },
  // As much as a bar can hold.
  dense: {
    key: [-3, true],
    R: times(4, `${times(8, 'C5:3 D5:3 Eb5:3 F5:3')} ${times(4, 'G5+C6:6 F#5+B5:6 G5+C6:6 Ab5+Db6:6')}`),
    L: times(4, `${times(4, 'C3:6 G3:6 C4:6 Eb4:6')} ${times(8, 'C2+C3:12')}`),
  },
  // Another metre in nearly every bar.
  metres: {
    key: [2, false], metres: [[4, 4], [3, 4], [5, 8], [7, 8], [2, 4], [6, 8], [4, 4]],
    R: 'D5:24 E5:24 F#5:24 G5:24 A5:24 B5:24 A5:24 G5:12 F#5:12 E5:12 D5:12 C#5:12 D5:12 E5:12 F#5:12 G5:12 A5:12 B5:12 C#6:12 D6:48 ' +
      'A5:36 F#5:36 D5:96 E5:96 D5:96',
    L: 'D3:96 A2:72 D3:24 A2:36 D3:36 A2:48 D3:48 D2:72 A2:48 D3:48 A2:96 D3:96',
  },
  // Bars in which one hand rests, or both.
  silence: {
    key: [0, false],
    R: 'C5:24 D5:24 E5:48 r:96 r:96 r:96 E5:24 D5:24 C5:48 r:96 r:96 G5:96 r:96 C5:96',
    L: 'C3:96 r:96 r:96 G2:48 G3:48 C3:96 G2:96 r:96 r:96 r:96 C2+C3:96',
  },
  // Seven sharps, and chords that need signs all the same.
  signs: {
    key: [7, false],
    R: times(6, 'C#5+F5+G#5+C#6:24 D#5+F5+G#5+B5:24 C#5+D#5+E5+G5+A5:24 C5+D5+E5+F5+G5:24'),
    L: times(6, 'C#2+C#3+G#3:48 F#2+A2+C3+D#3+E3:48'),
  },
  // Grace notes: one right behind another note, which is struck by itself, and one after a rest, struck together with its note.
  graces: {
    key: [0, false],
    R: times(4, 'C5:24 D5:24 E5:22 F#5:2 G5:24 E5:24 D5:24 r:23 F#5:1 G5:24'),
    L: times(8, 'C3+G3:96'),
  },
  // Notes that are held while the other hand goes on, or another voice of the same hand.
  held: {
    key: [0, false],
    R: `${times(5, 'C5:24 D5:24 E5:24 F5:24 E4+C5:96 D5:48 E5:48')} | ${times(5, 'r:192 F4:24 G4:24 A4:48')}`,
    L: times(5, 'C3+G3:96 C3:24 E3:24 G3:24 E3:24 A2+E3:72 G2:24'),
  },
  // Dotted notes over a voice in sixteenths, in both hands: where a bar is full the next head begins over the dot, and the ledger line of
  // the next one over the head before it.
  dotted: {
    key: [-3, false], metres: [[3, 4]],
    R: `${times(6, 'Eb5:18 Ab5:6 Eb5:18 Ab5:6 Eb5:18 Ab5:6')} | ` +
      times(6, 'r:6 C5:6 G4:6 C5:6 G4:6 C5:6 G4:6 C5:6 G4:6 C5:6 G4:6 C5:6'),
    L: `${times(6, 'C4:18 Bb3:6 C4:48')} | ${times(6, 'r:6 F3:6 Ab3:6 F3:6 r:6 F3:6 Ab3:6 F3:6 r:6 F3:6 Ab3:6 F3:6')}`,
  },
  // Eighths that are struck short: beside signs and rests, chords with heads on both sides of the stem, leaps over ledger lines, triplets,
  // and over a bass that is held.
  short: {
    key: [1, false],
    R: times(3, "D5:12' r:12 G5:12' G#5:12' A5:12' r:12 C6:12' F#5:12' G5+A5:12' F5+A5:12' E5+G#5:12' D5+F#5:12' C5+Eb5:12' A#4+C#5:12' " +
      "B4:12' G4:12' C4:12' C6:12' B3:12' D6:12' A5:12' D6:12' D4+E4:12' B3:12' G4:8' A4:8' B4:8' C5:8' D5:8' E5:8' D5:24 G5:12' r:12"),
    L: `${times(3, `${times(4, "G2:12' B3+D4:12' D2:12' B3+D4:12'")} ${times(2, "C3:12' A3+C4:12' C2:12' A3+C#4:12'")} ` +
      `${times(2, "r:12 A3+D4:12' r:12 A3+D4:12'")}`)} | ${times(3, 'r:288 D3:48 D2:48')}`,
  },
  // Eighths that swing, as somebody plays them.
  swing: {
    key: [0, false],
    R: times(6, 'C5:15.7 D5:8.3 E5:15.9 F5:8.1 G5:15.6 A5:8.4 G5:24'),
    L: times(6, 'C3:24 G3:24 E3:24 G3:24'),
  },
  // A left hand that holds what it strikes, in the key of the song and behind a pickup like that one's: bars with one chord and bars
  // with none, alone and up to three in a row. (In the song it strikes four times and more in every bar.)
  holding: {
    key: [-5, false], metres: [[1, 4], [4, 4]],
    R: 'Ab4:24',
    L: `Ab2:24 ${STRIKES.map((count) => (count ? times(count, `Db3+Ab3:${96 / count}`) : 'r:96')).join(' ')}`,
  },
  // A chord at the end of bar 5 that is held into bar 6, behind a pickup as well. (No note of the song goes over a bar line.)
  tied: {
    key: [-5, false], metres: [[1, 4], [4, 4]],
    R: `Ab4:24 ${times(19, 'Db5:6 Eb5:6 F5:6 Eb5:6')} F4+Ab4+Db5:72 ${times(18, 'Db5:6 Eb5:6 F5:6 Eb5:6')}`,
    L: `r:24 ${times(20, 'Db3+Ab3:48')}`,
  },
  // The highest thing on the sheet is the head of a note, at the beginning of a bar and in the middle of the next. (In the song it is the
  // flag of a chord.)
  tops: {
    key: [-5, false], chords: [[0, 'Db'], [960, 'Ab7'], [1920, 'Db'], [2880, 'Bbm'], [3840, 'Db'], [4800, 'Ab7'], [5760, 'Db']],
    R: times(7, `F5+F6:24 Db6:6 C6:6 Ab5:6 F5:6 ${times(2, 'Gb5:6 Ab5:6 Gb5:6 Eb5:6')} ` +
      `${times(2, 'F5:6 Ab5:6 Db6:6 Ab5:6')} F5+F6:24 Db6:12 Ab5:12`),
    L: times(7, 'Db3:24 F3+Ab3+Db4:24 Ab2:24 Gb3+Ab3+C4:24 Db3:24 F3+Ab3+Db4:24 Bb2:24 Db3+F3+Bb3:24'),
  },
});

/**
 * @param {object} tools  from fixtureTools() of models.js
 * @returns {Record<string, { model: object, before?: object[], songTime?: number }>}
 */
export function fixtures(tools) {
  const { chart, rewritten, practice, input, stepIn } = tools;
  const both = chart('both');
  const last = both.steps.length - 1;
  const whole = { from: 0, to: last };
  const beat = 60 / 116;
  const model = ({ settings, ...more }) => (
    tools.model({ ...more, settings: { score: 'staff', chordNames: false, fingers: false, ...settings } })
  );
  const along = { mode: 'along' };
  const looped = { loop: true };
  const all = {};

  // The pickup and the first bar in one row: the metre, the letter A over the clef.
  all['first-step'] = { model: model({ practice: practice(both, { step: 0 }) }) };

  // ---- the block of the step that is due: bar 6, beat 1.5, six keys in both hands

  const six = stepIn(both, 6, 2);
  const keysOf = (step, hand) => both.steps[step].notes.filter((note) => note.hand === hand).map((note) => note.midi);
  const [right, left] = [keysOf(six, 'R'), keysOf(six, 'L')];
  const at = (options) => ({ model: model({ practice: practice(both, { step: six, ...options }) }) });
  all.due = at({});
  const heard = [...left.slice(0, 2), right[0]];
  all.building = at({ verdict: { kind: 'building', have: heard, missing: [left[2], ...right.slice(1)] } });
  all['hand-done'] = at({ verdict: { kind: 'building', have: left, missing: right } });
  // A key beside the one that is asked for; and two at once, one on each staff, at a step of the right hand alone.
  all.wrong = at({ marks: { [six]: { wrong: 1 } }, verdict: { kind: 'wrong', wrong: [right[2] - 1] } });
  all['wrong-two'] = at({ step: six + 3, verdict: { kind: 'wrong', wrong: [right[2] - 2, 50] } });
  all.unsure = at({ verdict: { kind: 'unsure', have: left.slice(0, 1), missing: [...left.slice(1), ...right], tries: 1 } });
  all.paused = at({ state: 'paused' });
  const ten = stepIn(both, 10);
  all.ready = { model: model({ settings: along, practice: practice(both, { step: ten, state: 'ready', lastAdvance: null }) }) };

  // ---- by the clock

  const entry = both.sections[1].firstStep;
  all['count-in'] = {
    model: model({
      settings: along,
      practice: practice(both, { step: entry, state: 'countin', countIn: { beat: 2, of: 4, barBeat: 2 }, lastAdvance: null }),
    }),
    songTime: both.steps[entry].time - 2.5 * beat,
  };
  // The line between two notes; behind it one struck early, one late, one that was not heard and one that was late and wrong.
  all.along = {
    model: model({
      settings: along,
      practice: practice(both, {
        step: entry + 6,
        marks: { [entry + 2]: 'early', [entry + 3]: 'late', [entry + 4]: 'miss', [entry + 5]: { status: 'late', wrong: 1 } },
      }),
    }),
    songTime: (both.steps[entry + 5].time + both.steps[entry + 6].time) / 2,
  };
  // The last note of bar 7, as it is written here, is held for three beats: the line runs on to the end of that bar, while what
  // comes next waits in bar 8.
  const held = rewritten({ R: [7, 'F5+F6:6 Db5+Db6:6 Eb5+Eb6:12 F5+F6:72'], L: [7, 'Db3+Db4:24 B2+B3:72'] });
  const next = stepIn(held, 8);
  all['held-over'] = {
    before: [model({ chart: held, settings: along, practice: practice(held, { step: next - 1 }) })],
    model: model({ chart: held, settings: along, practice: practice(held, { step: next }) }),
    songTime: held.steps[next].time - 1.5 * beat,
  };
  all.listen = {
    model: model({
      settings: { mode: 'listen' },
      input: input('none', 'off'),
      practice: practice(both, { step: 120, range: whole, played: 'pending', verdict: { kind: 'none' } }),
    }),
    songTime: both.steps[120].time + 0.1 * beat,
  };

  // ---- what has been played, and the sheet that is turned

  // One of every end a step can have in Follow, with up to five wrong keys on the way.
  const twelve = stepIn(both, 12);
  const ends = [
    'unconfirmed', 'skipped', { status: 'hit', wrong: 1 }, { status: 'hit', wrong: 2 }, { status: 'unconfirmed', wrong: 3 },
    { status: 'skipped', wrong: 5 }, 'unconfirmed', 'skipped',
  ];
  all.marks = {
    model: model({
      practice: practice(both, {
        step: twelve + 9, range: { from: twelve, to: last }, marks: Object.fromEntries(ends.map((mark, i) => [twelve + i, mark])),
      }),
    }),
  };
  // From bar 10 on, three steps into bar 11: where two bars are in sight, the one that has been played makes room for bar 12.
  const way = (settings, range, ...steps) => {
    const models = steps.map((step) => model({ settings, practice: practice(both, { step, range }) }));
    return { before: models.slice(0, -1), model: models[models.length - 1] };
  };
  const eleven = stepIn(both, 11);
  all.turned = way({}, { from: entry, to: last }, stepIn(both, 10), eleven, eleven + 3);

  // A loop of two bars, at its first and its last step; and one of nine bars in its last one, where what comes next is its
  // beginning.
  const spot = { from: twelve, to: stepIn(both, 14) - 1 };
  all['loop-start'] = { model: model({ settings: looped, practice: practice(both, { step: spot.from, range: spot, lastAdvance: null }) }) };
  all['loop-end'] = { model: model({ settings: looped, practice: practice(both, { step: spot.to - 1, range: spot }) }) };
  const long = { from: stepIn(both, 18), to: stepIn(both, 27) - 1 };
  const bars = Array.from({ length: 9 }, (_, i) => stepIn(both, 18 + i, i ? 1 : 0));
  all['loop-long'] = way(looped, long, ...bars, long.to - 1);

  // Two steps before the end of the first section, and behind it: the double line, and the next section in faint ink.
  all['stretch-end'] = { model: model({ practice: practice(both, { step: both.sections[0].lastStep - 1 }) }) };
  const first = { from: 0, to: both.sections[0].lastStep };
  all['section-done'] = { model: model({ practice: practice(both, { step: first.to, range: first, finished: true }) }) };

  // ---- how it is written

  const rolled = rewritten({ L: [10, ROLLED_BAR] });
  all.rolled = { model: model({ chart: rolled, practice: practice(rolled, { step: rolled.steps.findIndex((step) => step.rolled) }) }) };
  // The right hand holds a chord and plays a melody under it.
  all['two-voices'] = { model: model({ practice: practice(both, { step: stepIn(both, 41, 6) }) }) };
  // The lowest notes of the song, in the bar that reaches farthest under the staff.
  all.lowest = { model: model({ practice: practice(both, { step: stepIn(both, 56) }) }) };
  all['song-end'] = { model: model({ practice: practice(both, { step: last - 1 }) }) };
  all.finished = {
    model: model({
      settings: { mode: 'listen', through: true },
      input: input('none', 'off'),
      practice: practice(both, { step: last, range: whole, played: 'pending', finished: true }),
    }),
    songTime: both.duration,
  };
  for (const hand of ['right', 'left']) {
    const one = chart(hand);
    all[`${hand}-hand`] = { model: model({ settings: { hands: hand }, practice: practice(one, { step: stepIn(one, 19, 1) }) }) };
  }
  const thirteen = practice(both, { step: stepIn(both, 13, 3) });
  all['chord-names'] = { model: model({ settings: { chordNames: true }, practice: thirteen }) };
  all['solfege-chord-names'] = { model: model({ settings: { chordNames: true, names: 'solfege' }, practice: thirteen }) };

  // ---- other pieces, each a few steps in

  const steps = {
    waltz: 0, clefs: 30, high: 14, dense: 60, metres: 12, silence: 5, signs: 5, graces: 6, held: 2, dotted: 0, swing: 1, short: 18,
  };
  for (const [name, step] of Object.entries(steps)) {
    const piece = chartOf(PIECES[name]);
    all[name] = { model: model({ chart: piece, practice: practice(piece, { step, range: { from: 0, to: piece.steps.length - 1 } }) }) };
  }

  // ---- the numbers of the fingers, in the windows whose notes leave them room

  const withFingers = (piece, step, settings) => ({
    model: model({
      chart: piece, settings: { fingers: true, hands: piece.hands, ...settings },
      practice: practice(piece, { step, range: { from: 0, to: piece.steps.length - 1 } }),
    }),
  });
  all.fingers = withFingers(both, stepIn(both, 8));
  for (const hand of ['right', 'left']) all[`fingers-${hand}`] = withFingers(chart(hand), stepIn(chart(hand), 8));
  // The two bars with most chords, one after the other: both keys of each have a number.
  const chordsIn = (bar) => both.steps.filter((one) => one.bar === bar || one.bar === bar + 1)
    .flatMap(({ notes }) => ['R', 'L'].map((hand) => notes.filter((note) => note.hand === hand).length)).filter((count) => count > 2).length;
  const fullest = both.bars.map(({ number }) => number).reduce((best, bar) => (chordsIn(bar) > chordsIn(best) ? bar : best));
  all['fingers-dense'] = withFingers(both, stepIn(both, fullest));
  all['fingers-played'] = withFingers(both, stepIn(both, 8, 7));
  const tied = chartOf(PIECES.tied);
  all['fingers-ties'] = withFingers(tied, stepIn(tied, 6));
  const beamed = chartOf(PIECES.dotted);
  all['fingers-beams'] = withFingers(beamed, stepIn(beamed, 2, 3));
  all['fingers-off'] = withFingers(both, stepIn(both, 8), { fingers: false });
  return all;
}

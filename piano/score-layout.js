// How a rectangle becomes a sheet of music: how large the notes are, how many bars stand in a row and how many rows
// under one another. Pure arithmetic, no DOM: view-layout.js asks it while it divides the screen, view-score.js draws
// what it says.
//
// Lengths of music are in staff spaces (1 is the distance of two staff lines), as in engraving.js; everything of a
// ScoreLayout is in CSS px.

import { barNeeds, barReach, engraveHead } from './engraving.js';
import { notate } from './notation.js';
import { BARS_WORTH } from './view-layout.js';

/** @typedef {'R' | 'L'} Hand */

/**
 * What the size of the notes depends on, of one chart: worked out once and kept.
 * @typedef {object} ScoreFacts
 * @property {Hand[]} hands  the staves that are shown: of the hands that are practised, from the top down
 * @property {import('./notation.js').Notation} notation
 * @property {Array<{ firstStep: number, lastStep: number, origin: number }>} bars  the steps that are written in every bar;
 *   `firstStep` is one more than `lastStep`, and the step that comes next, in a bar where nothing is struck. `origin`: where the full
 *   bar begins, in the units of the notation from the beginning of the song: what `at` of its events is counted from
 * @property {Int32Array} barOf  for every step, the index of the bar it is written in
 * @property {Float64Array} placeOf  for every step, where it is written, in those units; never less than the one before
 * @property {number} head  the width of clefs and key signature at the left of a row, in spaces
 * @property {Array<{ wide: number, high: number } | null>} rows  by the number of bars in a row (from 1): the width
 *   its bars and the height its staves need, in spaces, so that nearly all rows of the song are served; what goes beyond that is
 *   drawn smaller
 * @property {Span} usual  what nine bars of ten need, each of the three by itself
 * @property {Span & { wide: number, tight: number, most: Span }} cell  for bars that are turned one by one and share one staff all the
 *   same: the width of a cell, that of the narrowest one in which nothing touches in any bar of the song (`tight`), what nearly every bar
 *   needs, and `most` what serves all of them
 * @property {boolean} pickup  the first bar is only the end of one
 * @property {Numbered | null} fingered  what they need with the numbers of the fingers; null where the chart has none
 */

/**
 * The same with the numbers of the fingers written over and under the staves: `rows`, `usual` and `cell` are as in ScoreFacts, in the same
 * widths and higher. `numbersIn(space)`: those that engraving.js writes in notes of this size, px of a space; the same object for sizes in
 * which they are equally high.
 * @typedef {Pick<ScoreFacts, 'rows' | 'usual' | 'cell'> & { numbersIn: (space: number) => import('./engraving.js').Fingers }} Numbered
 */

/**
 * How much room staves take from the top down, in spaces.
 * @typedef {{ above: number, pitch: number, below: number }} Span  `above` the top line of the first staff, from there to the top line
 *   of the second one (`pitch`, 0 with one staff), and `below` the top line of the last
 */

/**
 * A sheet for one rectangle.
 * @typedef {object} ScoreLayout
 * @property {number} w  the rectangle
 * @property {number} h
 * @property {number} space  px between two staff lines
 * @property {number} rows  the grid of cells, one bar to a cell
 * @property {number} cols
 * @property {'row' | 'bar'} unit  what is turned at once: a row where there are several, else a bar
 * @property {number} head  px the clefs and the key signature take at the left of every row
 * @property {number} cellW  px of a cell
 * @property {number} gutter  px between two cells where bars are turned one by one, else 0: the staff runs on through them, and where
 *   the bar on the right does not go on from the one on the left the edge of what has been turned lies there
 * @property {number} rowH  px of a row, its rail included: what its music needs and a little air. What is left of `h` stands
 * @property {number} gap  between the rows, in px, and as much over the first and under the last
 * @property {number} rail  px at the top of every row for bar number, section letter and chord names
 * @property {number} marks  px under it for the ends of steps; 0 where they have room in the rail, because its one number
 *   stands over the clef
 * @property {number} pad  px kept free at the left and the right of every row
 * @property {number} foot  px kept free under the staves of a row
 * @property {number} number  size of a bar number, px
 * @property {number} chord  size of a chord name, px; 0 when they are not shown
 * @property {number} finger  height of the numbers of the fingers, px; 0 when they are not shown
 * @property {number} worth  0 to 1, for comparing: how well it reads (size against what is liked, bars in sight, bars that are
 *   squeezed)
 */

const ROWS_MOST = 4;
const COLS_MOST = 6;
const RUNS_MOST = 20; // of a very long song so many runs of COLS_MOST bars are measured, spread over it: they say what its rows need
const SPACE_LEAST = 4.5; // px: small from a piano stool, and still better than no part at all for a song whose bars are that full
const SPACE_MOST = 1.25; // notes grow no further than this times the size that is liked
const NEARLY_ALL = 0.95; // the share of rows that stand in the size of the layout; the others are drawn a little smaller
const SQUEEZE = 1.1; // so much narrower than it needs a bar may be, if the signs in it leave room for that
const SQUEEZE_MOST = 1.15; // and so much where there are few that need it
const SQUEEZE_CELL = 1 / 0.7; // and the rare one that needs more than the cells of the others are wide, before its notes are made smaller
const STAFF_PITCH = 6.8; // from the top line of the right hand's staff to that of the left hand's, at the least
const STAFF_CLEAR = 0.6; // between what hangs from the one and what stands up from the other
const AIR = 1.5; // spaces a row takes beyond what nearly all rows need, where there is room
const USUAL_CLEF = { R: 'G', L: 'F' };
const GUTTER = 0.6; // spaces between two bars that are turned one by one
const CELL_LOSS = 2; // px that rounding may take from the cell of one
const LEAN = 0.5; // so many of them the notes of such a bar may reach over what is kept free over them and between the hands
const LEAN_MOST = 0.6; // and a little more where that makes room for one px more between two staff lines
const ASIDE = 1.15; // the notes give up so much of their size at the most for all those bars to stand on one staff
const SMALLER = 0.9; // and so much they keep of it in a loop that needs room for its signs: else a bar fewer stands on the sheet for that
const CHORD_SIZES = [25, 20]; // px: the smaller one only where the notes grow by it
const FINGER_LIKED = 1.4; // spaces: how high the number of a finger is,
const FINGER_LEAST = 9; // and px, at the least, to be read from a piano stool
// Numbers make the notes smaller. A keyboard under the sheet says every finger already: then they are not worth notes that are hard to
// read from there. (With 8 px a tablet held upright had numbers for one song and none for the next, for want of a twentieth of a px.)
// Where the sheet alone can say them the notes give way further, as far as a player who leans forward a little goes along with.
const SPACE_SAID = 7.5; // px, with a keyboard
const SPACE_UNSAID = 6; // and without one

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const total = ({ above, pitch, below }) => above + pitch + below;
// The width a bar can do with where it may be squeezed so much, in spaces: one that is full of signs has less white to give than others.
const squeezed = ({ tight, least }, squeeze) => Math.max(least / squeeze, tight);
const quantile = (list, share) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
};

// How high the numbers are in notes of this size, in spaces. It goes by steps, so that few sizes of them are ever worked out.
const fingerIn = (space) => Math.max(FINGER_LIKED, Math.ceil((20 * FINGER_LEAST) / space - 1e-6) / 20);

const known = new WeakMap(); // chart -> ScoreFacts
const begun = new WeakMap(); // chart -> the work on them, as far as it has come

/**
 * What a chart asks of a sheet.
 * @param {import('./chart.js').Chart | null} chart
 * @returns {ScoreFacts | null} null without a chart; the same object for the same chart. Whoever is the first to ask for one that
 *   cannot be written down is thrown the reason, and everybody after that gets null
 */
export function scoreFacts(chart) {
  if (!chart) return null;
  while (!known.has(chart)) goOn(chart);
  return known.get(chart);
}

/**
 * The same ahead of time and in pieces of a few ms, so that a page that is in use does not stand still for it: the first time
 * it takes some tenths of a second on a slow phone. scoreFacts may be asked at any time; it does at once what is left.
 * @param {import('./chart.js').Chart | null} chart
 * @param {() => Promise<void>} [pause]  what is waited for between two pieces
 * @returns {Promise<ScoreFacts | null>}
 */
export async function prepareFacts(chart, pause = () => new Promise((done) => setTimeout(done, 0))) {
  while (chart && !known.has(chart)) {
    const from = performance.now();
    while (!known.has(chart) && performance.now() - from < 4) goOn(chart);
    await pause();
  }
  return scoreFacts(chart);
}

function goOn(chart) {
  if (!begun.has(chart)) begun.set(chart, readFacts(chart));
  let at = { done: true, value: null };
  try {
    at = begun.get(chart).next();
  } finally {
    if (at.done) {
      known.set(chart, at.value);
      begun.delete(chart);
    }
  }
}

// The runs of bars that are measured, as pairs: the first bar, and the one behind the last.
function runsOf(count) {
  if (count <= RUNS_MOST * COLS_MOST) return [[0, count]];
  return Array.from({ length: RUNS_MOST }, (_, i) => {
    const from = Math.round((i * (count - COLS_MOST)) / (RUNS_MOST - 1));
    return [from, from + COLS_MOST];
  });
}

function* readFacts(chart) {
  const notation = notate(chart);
  yield;
  const { measures, signature } = notation;
  // A staff for each hand that has something to strike: a song for one hand needs no second one full of rests.
  const chosen = chart.hands === 'right' ? ['R'] : chart.hands === 'left' ? ['L'] : ['R', 'L'];
  const struck = chosen.filter((hand) => chart.steps.some(({ notes }) => notes.some((note) => note.hand === hand)));
  const hands = struck.length ? struck : chosen;
  const beside = (i) => ({ previous: measures[i - 1] ?? null, next: measures[i + 1] ?? null });
  const heads = new Map(); // the reach of what stands at the head of a row, by its clefs
  const headOf = (clef) => {
    const key = hands.map((hand) => clef[hand]).join('');
    if (!heads.has(key)) heads.set(key, engraveHead({ clef, signature }, hands).reach);
    return heads.get(key);
  };
  // Where the steps stand goes by what is written: a note that was played a little before the bar line may be written behind it.
  const barOf = new Int32Array(chart.steps.length).fill(-1);
  const placeOf = new Float64Array(chart.steps.length).fill(Infinity);
  const origins = [];
  let origin = 0;
  measures.forEach(({ staves, length }, bar) => {
    for (const { events } of hands.flatMap((hand) => staves[hand].voices)) {
      for (const { step, at } of events) {
        if (step < 0) continue;
        if (barOf[step] < 0) barOf[step] = bar;
        placeOf[step] = Math.min(placeOf[step], origin + at);
      }
    }
    origins.push(origin);
    origin += length;
  });
  for (let i = 0; i < barOf.length; i++) {
    barOf[i] = Math.max(barOf[i], i ? barOf[i - 1] : 0);
    placeOf[i] = Math.max(placeOf[i] < Infinity ? placeOf[i] : 0, i ? placeOf[i - 1] : 0);
  }
  const numbersIn = chart.fingered ? numbersOf(chart, barOf) : null;
  // How far bars reach, in a row and alone, as they are and with the numbers as high as they are in all but the smallest notes.
  const reachesOf = (i, fingers) => ({
    reach: barReach(measures[i], { ...beside(i), fingers }),
    alone: spanOf([readBar(measures, i, hands, { ...byItself(measures, i), fingers }).reach], hands, headOf(USUAL_CLEF)),
  });
  const runs = [];
  for (const [from, to] of runsOf(measures.length)) {
    const run = [];
    for (let i = from; i < to; i++) {
      run.push({
        needs: barNeeds(measures[i], hands, beside(i)), clef: clefsOf(measures[i]), plain: reachesOf(i, null),
        numbered: numbersIn && reachesOf(i, numbersIn(SPACE_SAID)),
      });
      yield;
    }
    runs.push(run);
  }
  const widths = [null];
  for (let cols = 1; cols <= COLS_MOST; cols++) {
    const wide = rowsOf(runs, cols).map((row) => row.reduce((sum, { needs }) => sum + needs.least, 0));
    widths.push(Math.max(quantile(wide, NEARLY_ALL) / SQUEEZE, quantile(wide, 0.8)));
  }
  const all = runs.flat();
  const widest = Math.max(...all.map(({ needs }) => squeezed(needs, SQUEEZE_MOST)));
  const wide = Math.max(widths[1], Math.min(widest, widths[1] * 1.15));
  const tight = Math.max(...all.map(({ needs }) => needs.tight));
  // `kind`: 'plain' or 'numbered'.
  const needsOf = (kind) => {
    const serving = (share) => {
      const of = (key) => quantile(all.map((bar) => bar[kind].alone[key]), share);
      return { above: of('above'), pitch: of('pitch'), below: of('below') };
    };
    const highOf = (row) => total(spanOf(row.map((bar) => bar[kind].reach), hands, headOf(row[0].clef)));
    const rows = widths.map((width, cols) => width && { wide: width, high: quantile(rowsOf(runs, cols).map(highOf), NEARLY_ALL) });
    return { rows, usual: serving(0.9), cell: { wide, tight, ...serving(0.97), most: serving(1) } };
  };
  const bars = [];
  for (let bar = 0, step = 0; bar < measures.length; bar++) {
    const firstStep = step;
    while (step < barOf.length && barOf[step] === bar) step++;
    bars.push({ firstStep, lastStep: step - 1, origin: origins[bar] });
  }
  return {
    hands, notation, bars, barOf, placeOf, head: engraveHead({ clef: USUAL_CLEF, signature }, hands).width, ...needsOf('plain'),
    pickup: measures.length > 1 && measures[0].start > 0, fingered: numbersIn && { ...needsOf('numbered'), numbersIn },
  };
}

// Every row of so many bars that the measured runs have in them; each run is one where it is shorter than that.
const rowsOf = (runs, cols) => runs.flatMap((run) => (
  Array.from({ length: Math.max(1, run.length - cols + 1) }, (_, from) => run.slice(from, from + cols))
));

/**
 * Which of the fingers a chart knows are written, for `numbersIn` of Numbered. Left out is what goes without saying: the inner keys of a
 * chord; what a hand has struck just like that at its step before in the same bar, the same keys, or two and more as far from one another,
 * with the same fingers; and an octave or what is wider, where its outer keys are for 1 and 5. That goes by the music alone, so a note
 * has its number on every sheet and in every place of that, or on none.
 */
function numbersOf({ steps }, barOf) {
  const written = new Map();
  const nameOf = (step, midi) => 128 * step + midi;
  for (const hand of ['R', 'L']) {
    let before = '';
    steps.forEach((step, i) => {
      const notes = step.notes.filter((note) => note.hand === hand); // from the lowest up
      if (!notes.length) return;
      const [low, high] = [notes[0], notes[notes.length - 1]];
      const lowest = notes.length > 1 ? low.midi : 0;
      const shape = `${barOf[i]}|${notes.map(({ midi, finger }) => `${midi - lowest}:${finger}`).join()}`;
      const isAgain = shape === before;
      before = shape;
      const isOctave = high.midi - low.midi >= 12 && low.finger + high.finger === 6 && Math.abs(low.finger - high.finger) === 4;
      if (isAgain || isOctave) return;
      for (const { midi, finger } of new Set([low, high])) written.set(nameOf(i, midi), finger);
    });
  }
  const of = (step, midi) => written.get(nameOf(step, midi)) ?? 0;
  const sizes = new Map(); // how high they are -> what engraving.js is given
  return (space) => {
    const high = fingerIn(space);
    if (!sizes.has(high)) sizes.set(high, { of, high });
    return sizes.get(high);
  };
}

// What bars need on a sheet, with the numbers of the fingers or without.
const needsIn = (facts, { finger }) => (finger ? facts.fingered : facts);

/** @typedef {Partial<Record<Hand, import('./engraving.js').Reach>>} Reaches */

/**
 * What a row needs that holds bars of these reaches.
 * @param {Reaches[]} reaches
 * @param {Hand[]} hands
 * @param {Reaches} head  how far the clefs and the key signature at its left go (engraveHead)
 * @returns {Span}
 */
export function spanOf(reaches, hands, head) {
  const [first] = hands;
  const last = hands[hands.length - 1];
  const most = (value) => Math.max(...[head, ...reaches].map(value));
  const pitch = first === last ? 0 : Math.max(STAFF_PITCH, most((reach) => reach[first].bottom - reach[last].top + STAFF_CLEAR));
  return { above: most((reach) => -reach[first].top), pitch, below: most((reach) => reach[last].bottom) };
}

const clefsOf = ({ staves }) => ({ R: staves.R.clef, L: staves.L.clef });

// What bars of this span need where they lean over what is kept free over them and between the hands. Under them is the edge of the sheet.
const leant = ({ above, pitch, below }, lean) => ({ above: Math.max(0, above - lean), pitch: Math.max(0, pitch - lean), below });

/**
 * The best sheet for exactly this rectangle.
 * @param {number} width  px
 * @param {number} height  px
 * @param {ScoreFacts} facts  scoreFacts(chart)
 * @param {{ like?: number, chordNames?: boolean, fingers?: { sheet: ScoreLayout, said: boolean } | null }} [options]  `like`: the size
 *   that is liked, px of a space. `fingers`: the numbers of the fingers are to stand on the `sheet` that was made for the same rectangle
 *   without them. It keeps its rows and its bars, in smaller notes; `said`: a keyboard beside it says every finger as well
 * @returns {ScoreLayout | null} null when not even one bar can be read in it; the very `sheet` where numbers would make its notes too
 *   small, or where the chart has none
 */
export function scoreFor(width, height, facts, { like = 10, chordNames = false, fingers = null } = {}) {
  if (!facts) return null;
  if (fingers) {
    const { sheet, said } = fingers;
    const { rows, cols } = sheet;
    const one = facts.fingered && gridFor(width, height, facts, { like, chordNames, rows, cols, numbered: true });
    return one && one.space >= (said ? SPACE_SAID : SPACE_UNSAID) ? one : sheet;
  }
  let best = null;
  for (let rows = 1; rows <= ROWS_MOST; rows++) {
    for (let cols = 1; cols <= COLS_MOST; cols++) {
      const one = gridFor(width, height, facts, { like, chordNames, rows, cols });
      if (one && (!best || isBetter(one, best))) best = one;
    }
  }
  return best;
}

// Worth more; or as much, in larger notes; or as large as well, and more of them in sight.
function isBetter(one, other) {
  if (Math.abs(one.worth - other.worth) > 1e-9) return one.worth > other.worth;
  return one.space === other.space ? one.rows * one.cols > other.rows * other.cols : one.space > other.space;
}

// What a row needs whose bars are turned one by one. They share one staff, which a bar that reaches farther would have to leave: beside
// the others its staff lines would stand higher than theirs. So there is room for every bar of the song, unless the notes had to be a
// good deal smaller for that.
function cellsOf({ cell }, cols) {
  const nearly = total(cell);
  const all = Math.max(nearly, total(leant(cell.most, LEAN)));
  return { wide: cols * cell.wide + (cols - 1) * GUTTER, high: all > nearly * ASIDE ? nearly : all, most: all };
}

function gridFor(w, h, facts, { like, chordNames, rows, cols, numbered = false }) {
  const needs = numbered ? facts.fingered : facts;
  const { wide, high, most: highest = high } = rows > 1 ? needs.rows[cols] : cellsOf(needs, cols);
  const pad = clamp(Math.round(w * 0.012), 4, 16);
  const number = clamp(Math.round(like * 1.5), 15, 20);
  const least = Math.floor(h / rows);
  const foot = 3; // the line round the block behind the lowest note has its room there
  const most = Math.min((w - 2 * pad) / (facts.head + wide), like * SPACE_MOST);
  let made = null;
  for (const chord of chordNames ? CHORD_SIZES : [0]) {
    const rail = Math.round(Math.max(number * 1.34, chord * 1.1));
    const marks = cols === 1 && !chord ? 0 : clamp(Math.round(like * 1.4), 14, 18);
    const space = Math.floor(Math.min(most, (least - rail - marks - foot) / high) * 20) / 20;
    if (!(space >= SPACE_LEAST) || (made && space < made.space * 1.03)) continue;
    const head = facts.head * space;
    const gutter = rows > 1 ? 0 : GUTTER * space;
    const rowH = Math.min(least, Math.ceil(rail + marks + foot + (highest + AIR) * space));
    made = {
      w, h, space, rows, cols, unit: rows > 1 ? 'row' : 'bar', head, cellW: (w - 2 * pad - head - (cols - 1) * gutter) / cols, gutter,
      rowH, gap: Math.floor((h - rows * rowH) / (rows + 1)), rail, marks, pad, foot, number, chord,
      finger: numbered ? fingerIn(space) * space : 0, worth: worthOf(space, like, rows * cols),
    };
    if (space >= like) break;
  }
  return made;
}

// How well a sheet reads: what the size is worth, times what the bars in sight are worth.
function worthOf(space, like, bars) {
  const size = clamp((space - 5) / (like - 5), 0, 1);
  return size * BARS_WORTH[Math.min(bars, BARS_WORTH.length - 1)];
}

// ------------------------------------------------------------------------------------- which bars stand where

/**
 * What decides which bars are in sight.
 * @typedef {object} PageRules
 * @property {Array<{ firstStep: number, lastStep: number }>} bars  every bar of the song (ScoreFacts.bars)
 * @property {ArrayLike<number>} barOf  for every step, the index of its bar
 * @property {number} cols  bars in a line
 * @property {number} units  how many lines stand on the sheet and are turned by themselves
 * @property {boolean} [pickup]  the first bar of the song shares its line with one more than the others: it is only the end of one
 * @property {{ from: number, to: number }} range  the steps of the stretch that is practised
 * @property {boolean} loop  it goes round
 * @property {boolean} [leads]  the step is ahead of the clock: in play-along the next one is due as soon as one is struck, and the
 *   line runs on through the bar of that one
 */

/**
 * Bars that stand beside one another and are turned together: `from` and `to` are indices of bars, both included.
 * @typedef {{ from: number, to: number }} Line
 */

/**
 * What the sheet shows.
 * @typedef {object} Page
 * @property {Array<Line | null>} lines  from the top down (with one row: from the left); null behind the end of the song, on a page that
 *   was laid out near it: nothing is ever read to the right of one, or under it
 * @property {Array<'past' | 'now' | 'later'>} when  for each of them: already played, being played, or still to come
 * @property {number} at  the one play is in
 * @property {boolean} still  a loop that has room on the sheet: nothing is turned
 * @property {number[]} cuts  the lines that do not go on from the one before them on the sheet: the edge of what has been turned lies
 *   there, or silent bars have been passed over; none where all of them are read as they stand
 */

const wholeLine = (bar, { cols, pickup = false }) => cols + (pickup && bar === 0 ? 1 : 0);

function lineFrom(bar, rules) {
  const { length } = rules.bars;
  return bar >= length ? null : { from: bar, to: Math.min(length, bar + wholeLine(bar, rules)) - 1 };
}

/**
 * Whether the song ends inside a line, so that there is room behind its last bar.
 * @param {Line} line
 * @param {PageRules} rules
 * @returns {boolean}
 */
export const isShort = ({ from, to }, rules) => to - from + 1 < wholeLine(from, rules);

// The bars behind a line, or, where the loop turns back in it, those the loop begins with.
function lineBehind(line, rules, ends) {
  if (!line) return null;
  const back = rules.loop && line.from <= ends.last && line.to >= ends.last;
  return lineFrom(back ? ends.first : line.to + 1, rules);
}

const isSilent = ({ from, to }, { bars }) => bars[from].firstStep > bars[to].lastStep;

// What is to be read after a line. Lines in which nothing is struck are passed over where they alone would fill what is left of the
// sheet: what is played after them would not be in sight before it is due.
function lineAfter(line, rules, ends) {
  const behind = lineBehind(line, rules, ends);
  let next = behind;
  let passed = 0;
  for (; next && isSilent(next, rules); passed++) next = lineBehind(next, rules, ends);
  return next && passed >= rules.units - 1 ? next : behind;
}

/**
 * The bars of the stretch: the first and the last.
 * @param {{ barOf: ArrayLike<number>, range: { from: number, to: number } }} rules  PageRules, or as much of them
 * @returns {{ first: number, last: number }}
 */
export function endsOf({ barOf, range }) {
  const at = (step) => (barOf.length ? barOf[clamp(step, 0, barOf.length - 1)] : 0);
  return { first: at(range.from), last: at(range.to) };
}

const sameLine = (one, other) => (one === null ? other === null : other !== null && one.from === other.from && one.to === other.to);

// A page laid out anew that begins with a bar. `straight`: on through the song, whatever loop there is.
function laidOut(bar, rules, straight) {
  const ends = endsOf(rules);
  const lines = [lineFrom(bar, rules)];
  while (lines.length < rules.units) {
    const last = lines[lines.length - 1];
    lines.push(straight ? last && lineFrom(last.to + 1, rules) : lineAfter(last, rules, ends));
  }
  return lines;
}

/**
 * The page as it is to be for a step, made from the page before it. Nothing that is being read or still to be read is
 * ever changed: a line is turned only when play has finished its first step behind it.
 *
 * - The place is in sight: the page stays as it is, but for the lines that have been played, once the first step of the
 *   present line is done. They then show what follows the last line in sight, or stay as they are where the song ends with that. Where
 *   a line has only one step they do so as soon as that is due, or what comes next would not be in sight before it is due itself (but
 *   see `leads`).
 * - Play has gone on to the next line and that is not there yet, because the present one had only one step: it comes up as if that
 *   had been done.
 * - Anything else (a section chosen, a step back over the edge of the page): the page begins with the bar of the step.
 * - A loop that has room on the sheet as a whole stands still.
 *
 * @param {Page | null} before  null for a page that is laid out anew
 * @param {number} step  the step play is at; behind the last one of the song when the stretch has been played
 * @param {PageRules} rules
 * @returns {Page} the very same object when nothing changes
 */
export function turnPage(before, step, rules) {
  const { bars, barOf, units, range, loop } = rules;
  const ends = endsOf(rules);
  const bar = step < barOf.length ? barOf[Math.max(0, step)] : ends.last;
  const holds = (line) => line !== null && line.from <= bar && line.to >= bar;
  // In a loop the bar may be in sight behind the closing line as well: the next place in reading order is meant.
  const placeOn = ({ lines, at }) => {
    for (let k = 0; k < units; k++) if (holds(lines[(at + k) % units])) return (at + k) % units;
    return -1;
  };
  // Whether the bar is in the next line in which something is struck.
  const goesOn = (line) => {
    let next = lineAfter(line, rules, ends);
    while (next && !holds(next) && isSilent(next, rules)) next = lineAfter(next, rules, ends);
    return holds(next);
  };

  let page = before;
  const whole = loop && bar >= ends.first && bar <= ends.last ? laidOut(ends.first, rules, true) : null;
  const still = whole !== null && whole.some((line) => line !== null && line.to >= ends.last);
  if (page && still && !whole.every((line, i) => sameLine(line, page.lines[i]))) page = null;
  let at = page ? placeOn(page) : -1;
  if (page && at !== page.at && !still && units > 1 && goesOn(page.lines[page.at])) {
    // The present line has been played, and with it its first step.
    page = readAt(page, page.at, true, rules, ends);
    at = placeOn(page);
  }
  if (at < 0) {
    const lines = still ? whole : laidOut(bar, rules, false);
    at = Math.max(0, lines.findIndex(holds));
    page = { lines, when: [], at, still, cuts: [] };
  }

  let next;
  if (still || !page.lines[at]) {
    next = { lines: page.lines, when: page.lines.map((_, i) => (i < at ? 'past' : i > at ? 'later' : 'now')), at, still, cuts: [] };
  } else {
    const { from, to } = page.lines[at];
    const only = !rules.leads && step >= Math.min(range.to, bars[to].lastStep);
    next = readAt(page, at, only || step > Math.max(range.from, bars[from].firstStep), rules, ends);
  }
  const kept = before && before.at === at && before.still === still
    && next.lines.every((line, i) => line === before.lines[i] && next.when[i] === before.when[i]);
  return kept ? before : next;
}

// The page with play in one of its lines: from there on in reading order, as far as what is there is what follows. The rest has
// been played, and is turned where that is asked for and something follows.
function readAt({ lines: shown }, at, turn, rules, ends) {
  const { units } = rules;
  const lines = [...shown];
  const when = lines.map((_, i) => (i === at ? 'now' : 'past'));
  for (let k = 1; k < units; k++) {
    const i = (at + k) % units;
    const follows = lineAfter(lines[(at + k - 1) % units], rules, ends);
    if (!sameLine(follows, lines[i])) {
      if (!turn || !follows) break; // where the song ends nothing asks for the place of what has been played
      lines[i] = follows;
    }
    when[i] = 'later';
  }
  const cuts = lines.flatMap((line, i) => (i > 0 && !sameLine(lineBehind(lines[i - 1], rules, ends), line) ? [i] : []));
  return { lines, when, at, still: false, cuts };
}

/**
 * The line that is turned next when play goes on from here, so that it can be drawn before it is wanted.
 * @param {Page} page
 * @param {PageRules} rules
 * @returns {{ unit: number, line: Line } | null} null where nothing is going to be turned
 */
export function nextTurn(page, rules) {
  const { units } = rules;
  if (page.still) return null;
  // One that has been played and waits for its turn comes first; else it is the one play is in now.
  const ends = endsOf(rules);
  let k = 1;
  while (k < units && page.when[(page.at + k) % units] !== 'past') k++;
  const unit = (page.at + k) % units;
  const line = lineAfter(page.lines[(page.at + k - 1) % units], rules, ends);
  return line && !sameLine(line, page.lines[unit]) ? { unit, line } : null; // a loop may be in sight as a whole but for its silent bars
}

// ------------------------------------------------------------------------------------- where a line stands

/**
 * A ScoreLayout as it is drawn on one screen.
 * @typedef {ScoreLayout & { grain: number, pickup: boolean, squeeze: number }} Sheet  `grain`: a device px, in CSS px: the space is a whole
 *   number of them, so that all lines of a staff are equally dark and equally far apart. `pickup`: the first bar of the song shares its
 *   line with one more than the others. `squeeze`: so much of what they need the bars of a row can do without before its notes are made
 *   smaller
 */

/**
 * Fits a layout to the px of a screen.
 * @param {ScoreFacts} facts
 * @param {ScoreLayout} layout
 * @param {number} [grain]  1 / devicePixelRatio
 * @returns {Sheet}
 */
export function sheetFor(facts, layout, grain = 1) {
  const alone = layout.unit === 'bar';
  let space = Math.max(1, Math.round(layout.space / grain)) * grain;
  // Not the nearer number of px where some bar would have no room in that, on the staff it shares with the others or in its cell.
  const isTooMuchFor = (hasRoom) => hasRoom(facts, layout, layout.space) && !hasRoom(facts, layout, space);
  if (alone && space > layout.space && [isShared, isCelled].some(isTooMuchFor)) space -= grain;
  const sheet = { ...sized(facts, layout, space), grain, pickup: false, squeeze: SQUEEZE };
  if (facts.pickup) {
    // The pickup and as many bars as every other line has: do they stand in it without being pushed together?
    const least = leastOf(facts, sheet, { from: 0, to: Math.min(facts.bars.length - 1, alone ? 1 : layout.cols) });
    sheet.pickup = least <= (alone ? sheet.cellW : sheet.cellW * layout.cols) / space;
  }
  return sheet;
}

// A layout in notes of another size, with what goes by that. Cells that are drawn by themselves meet on whole CSS px, where browsers
// begin a drawing: else a light seam would run through the staff.
function sized(facts, layout, space) {
  const alone = layout.unit === 'bar';
  const head = alone ? Math.ceil(facts.head * space) : facts.head * space;
  const gutter = alone ? Math.round(GUTTER * space) : 0;
  const wide = (layout.w - 2 * layout.pad - head - (layout.cols - 1) * gutter) / layout.cols;
  return { ...layout, space, head, cellW: alone ? Math.floor(wide) : wide, gutter };
}

// The least room the bars of a line stand in without being pushed together, in spaces.
function leastOf(facts, sheet, line, signs = {}) {
  return readLine(facts, sheet, line, signs).wants.reduce((sum, want) => sum + want.fixed + squeezed(want, SQUEEZE_MOST), 0);
}

/**
 * The sheet for a loop where bars are turned one by one. If all of it has room nothing is turned, and then its bars stand in a row
 * like those of any other sheet and share that by what they need: the signs at its ends take their room from the whole row, not from the
 * one cell each stands in. The bars behind the loop, which nobody plays, follow where it leaves room for them.
 * A longer one goes round: every cell comes to hold the bars with the signs, between two that are being read and cannot make room for them.
 * Where they need it all bars of the loop give up a little of their size alike; if that would be much, there is one cell fewer.
 * @param {ScoreFacts} facts
 * @param {Sheet} sheet
 * @param {{ first: number, last: number }} ends  the bars of the loop
 * @returns {Sheet} the very same where the sheet has rows anyway, or nothing in the loop asks for another one
 */
export function loopSheet(facts, sheet, { first, last }) {
  if (sheet.unit === 'row') return sheet;
  if (last - first >= wholeLine(first, sheet)) {
    const repeat = { from: first, to: last };
    const least = Math.max(...[first, last].map((from) => (
      leastOf(facts, sheet, { from, to: from + wholeLine(from, { cols: 1, pickup: sheet.pickup }) - 1 }, { repeat })
    )));
    const holds = ({ cellW, space }) => cellW >= least * space;
    const fitted = (one) => {
      const smaller = one.space - sheet.grain;
      return holds(one) || smaller < sheet.space / ASIDE ? one : fitted(sized(facts, one, smaller));
    };
    const all = fitted(sheet);
    if (sheet.cols < 3 || (holds(all) && all.space >= SMALLER * sheet.space)) return all;
    return fitted(sized(facts, { ...sheet, cols: sheet.cols - 1 }, sheet.space));
  }
  const head = facts.head * sheet.space;
  const row = { ...sheet, unit: 'row', head, gutter: 0, pickup: false, squeeze: SQUEEZE_MOST };
  const room = (sheet.w - 2 * sheet.pad - head) / sheet.space;
  const fits = (to) => {
    const { wants } = readLine(facts, row, { from: first, to }, { repeat: { from: first, to: last } });
    return wants.reduce((sum, { fixed, least, liked }, i) => sum + fixed + (first + i > last ? least : liked), 0) <= room;
  };
  let to = last;
  while (to - first + 1 < sheet.cols && to + 1 < facts.bars.length && fits(to + 1)) to++;
  const cols = to - first + 1;
  return { ...row, cols, cellW: (sheet.w - 2 * sheet.pad - head) / cols };
}

/**
 * A line in its place, in px from the top left corner of its own box: all of a row, or one cell where bars are turned one by
 * one.
 * @typedef {object} LinePlan
 * @property {number} w  the box
 * @property {number} h
 * @property {number} space  px between two staff lines: that of the sheet, or a little less for a line that needs more room than
 *   nearly all others
 * @property {{ R?: number, L?: number }} tops  where the top line of each staff stands
 * @property {number} head  px of the clefs and the key signature at its left; 0 where they stand by themselves
 * @property {PlannedBar[]} bars  the first one begins behind the head, or behind the gutter
 */

/**
 * @typedef {object} PlannedBar
 * @property {number} index  its place among the measures of the notation
 * @property {number} x  px from the left edge of the line
 * @property {number} w  px
 * @property {number} lead  what the signs at its beginning take from it, a clef and a repeat sign, in spaces
 * @property {number} sign  how much of that is the repeat sign's
 * @property {number} tail  and the line at its end, where it is more than a single one
 * @property {Hand[]} clefs  the staves whose clef is written at its beginning
 * @property {'none' | 'repeat'} open  the line at its beginning
 * @property {'single' | 'double' | 'final' | 'repeat'} close  and at its end
 * @property {import('./engraving.js').Beside} beside  the neighbours engraveBar is to be told
 */

// A bar before the first one: with it as its neighbour a bar writes its metre at its own beginning.
const NOTHING = Object.freeze({
  number: 0, tick: 0, num: 4, den: 4, length: 96, start: 0, newMetre: false,
  staves: { R: { clef: 'G', octave: 0, voices: [] }, L: { clef: 'F', octave: 0, voices: [] } },
});
const OPENS = { none: 0, repeat: 2.3 }; // spaces a sign takes from its bar at the beginning, a block beside its dots and all,
const CLOSES = { single: 0, double: 0.45, final: 0.8, repeat: 2.2 }; // and at the end
const SMALL_CLEF = { size: 0.8, left: 0.35, wide: 2.5 }; // and a small clef, which stands so far from the beginning
const PITCH_MOST = 11; // with room to spare the staves stand this far apart, and no farther

/**
 * The clef a bar that is turned by itself writes at its beginning, small.
 * @param {'G' | 'F'} clef
 * @returns {{ item: import('./engraving.js').Item, reach: import('./engraving.js').Reach }} its `x` is counted from where it begins to
 *   take room
 */
export function smallClef(clef) {
  const { staves: { R: [item] }, reach: { R: { top, bottom } } } = engraveHead({ clef: { R: clef }, signature: 0 }, ['R']);
  const { size, left } = SMALL_CLEF;
  const at = (y) => item.y + (y - item.y) * size;
  return { item: { ...item, x: left, size }, reach: { top: at(top), bottom: at(bottom) } };
}

const byItself = (measures, index) => ({ previous: measures[index].newMetre ? NOTHING : null, next: null });

// What stands at the edges of a bar that is turned by itself. It cannot count on what stands beside it: it writes what is new in it
// at its own beginning. `reach`: how far its ink goes, with that.
function readBar(measures, index, hands, beside) {
  const measure = measures[index];
  const clefs = hands.filter((hand) => {
    const { clef } = measure.staves[hand];
    return clef !== USUAL_CLEF[hand] || (index > 0 && clef !== measures[index - 1].staves[hand].clef);
  });
  const reach = barReach(measure, beside);
  for (const hand of clefs) {
    const { top, bottom } = smallClef(measure.staves[hand].clef).reach;
    reach[hand] = { top: Math.min(reach[hand].top, top), bottom: Math.max(reach[hand].bottom, bottom) };
  }
  return { clefs, beside, reach };
}

// The bars of a line and what each of them asks for: `fixed` for what stands at its ends, which cannot be pushed together, and the rest
// for its notes. `reaches`: how far the ink of each goes, with the numbers of `fingers`.
function readLine({ hands, notation: { measures } }, { unit }, line, { repeat = null, doubles = null, end = -1 }, fingers = null) {
  const bars = [];
  const wants = [];
  const reaches = [];
  const row = measures.slice(line.from, line.to + 1);
  for (let index = line.from; index <= line.to; index++) {
    const measure = measures[index];
    // A row tells at its end what is new in the one below, but not where a loop turns back.
    const last = unit === 'row' && index === line.to && !(repeat && index === repeat.to);
    let beside = {
      previous: index > line.from ? measures[index - 1] : measure.newMetre ? NOTHING : null,
      next: index < line.to || last ? measures[index + 1] ?? null : null,
      last,
      row,
      fingers,
    };
    let clefs = [];
    let reach = null;
    if (unit === 'bar' && index === line.from) ({ clefs, beside, reach } = readBar(measures, index, hands, beside));
    else reach = barReach(measure, beside);
    const open = repeat && index === repeat.from ? 'repeat' : 'none';
    let close = 'single';
    if (repeat && index === repeat.to) close = 'repeat';
    else if (index === measures.length - 1) close = 'final';
    else if (index === end || (doubles && doubles.has(index))) close = 'double';
    const sign = OPENS[open];
    const lead = sign + (clefs.length ? SMALL_CLEF.wide : 0);
    const tail = CLOSES[close];
    bars.push({ index, x: 0, w: 0, lead, sign, tail, clefs, open, close, beside });
    wants.push({ fixed: lead + tail, ...barNeeds(measure, hands, beside), pickup: measure.start > 0 });
    reaches.push(reach);
  }
  return { bars, wants, reaches };
}

// The px a row has for its ink.
const inkOf = ({ rowH, rail, marks, foot }) => rowH - rail - marks - foot;

// Whether all bars that are turned one by one have room on one staff, in notes of this size.
const isShared = (facts, layout, space) => total(leant(needsIn(facts, layout).cell.most, LEAN_MOST)) * space <= inkOf(layout);

// Whether every bar has room in its cell, in notes of this size.
const isCelled = (facts, layout, space) => facts.cell.tight * space <= sized(facts, layout, space).cellW + CELL_LOSS;

// That staff: what is over, between and under it in a row `high` spaces high. It goes by nearly all bars, and as far as there is room by
// those that reach farthest, first as they lean and then as they do not.
function sharedStaff({ cell }, high) {
  const all = leant(cell.most, LEAN_MOST);
  let [low, most] = [all, cell.most];
  if (high < total(all)) [low, most] = [total(cell) < total(all) ? cell : all, all];
  const share = clamp((high - total(low)) / Math.max(1e-6, total(most) - total(low)), 0, 1);
  const between = (key) => low[key] + share * (most[key] - low[key]);
  return { above: between('above'), pitch: between('pitch'), below: between('below') };
}

/**
 * How far below the top of a row's ink its first staff begins, and its second below that, in spaces. They stand where they
 * stand in most rows, and give way as far as this one needs it.
 * @param {ScoreFacts} facts
 * @param {ScoreLayout} layout
 * @param {number} space
 * @param {Span | null} span  what the bars of the row need; null for the usual place
 * @returns {{ above: number, pitch: number }}
 */
function arrange(facts, layout, space, span) {
  const alone = layout.unit === 'bar';
  const high = inkOf(layout) / space;
  const within = (value, low, most) => Math.max(low, Math.min(value, most));
  const needs = needsIn(facts, layout);
  const common = alone ? sharedStaff(needs, high) : needs.usual;
  const spare = high - total(common);
  const pitch = common.pitch && within(common.pitch + 0.5 * spare, common.pitch, Math.max(common.pitch, PITCH_MOST));
  const above = common.above + 0.5 * Math.max(0, high - common.above - pitch - common.below);
  if (!span) return { above, pitch };
  // Before a bar leaves the staff it shares with the others its notes lean a little over the edge of the row.
  const need = leant(span, alone ? LEAN_MOST : 0);
  const own = pitch && within(pitch, need.pitch, Math.max(need.pitch, high - need.above - need.below));
  return { above: within(above, need.above, Math.max(need.above, high - own - need.below)), pitch: own };
}

const topsAt = ({ hands }, layout, space, { above, pitch }) => {
  const top = layout.rail + layout.marks + above * space;
  return Object.fromEntries(hands.map((hand, i) => [hand, top + i * pitch * space]));
};

/**
 * Where the staves stand when no bar asks for anything else: for the clefs that stand by themselves where bars are turned one by
 * one.
 * @param {ScoreFacts} facts
 * @param {Sheet} sheet
 * @returns {{ R?: number, L?: number }} px
 */
export function usualTops(facts, sheet) {
  return topsAt(facts, sheet, sheet.space, arrange(facts, sheet, sheet.space, null));
}

/**
 * Where everything of a line stands.
 *
 * A row is turned as a whole, so its bars share it by what they need, as in print, and its staves stand where its own notes
 * leave the most air. Where bars are turned one by one all cells are equally wide and share one staff, but for a bar that has no room
 * in it.
 *
 * @param {ScoreFacts} facts
 * @param {Sheet} sheet
 * @param {Line} line
 * @param {{ repeat?: { from: number, to: number } | null, doubles?: Set<number> | null, end?: number, cell?: number }} [signs]  `repeat`:
 *   the first and the last bar of a loop; `doubles`: the bars that end with a double line; `end`: the last bar of the stretch; `cell`:
 *   where bars are turned one by one, which cell it is: all but the first (0) have the gutter at their left
 * @returns {LinePlan}
 */
export function planLine(facts, sheet, line, signs = {}) {
  const { hands, notation: { measures, signature } } = facts;
  const alone = sheet.unit === 'bar';
  const numbersFor = (size) => (sheet.finger ? facts.fingered.numbersIn(size) : null);
  let { space } = sheet;
  let fingers = numbersFor(space);
  let { bars, wants, reaches } = readLine(facts, sheet, line, signs, fingers);
  const sum = (field) => wants.reduce((all, want) => all + want[field], 0);
  const gutter = alone && signs.cell ? sheet.gutter : 0;
  const w = alone ? gutter + sheet.cellW : sheet.w - 2 * sheet.pad;
  const clef = alone ? USUAL_CLEF : clefsOf(measures[line.from]);
  const ends = engraveHead({ clef, signature }, hands).reach;
  const ink = inkOf(sheet);
  const squeeze = alone || (sheet.pickup && line.from === 0) ? SQUEEZE_MOST : sheet.squeeze;
  const narrow = (most) => wants.reduce((all, want) => all + squeezed(want, most), 0);
  // Few songs have a bar that has no room in its cell. It would be cut off by the edge of the sheet, or its notes stand on one another.
  const fitsIn = (span) => (alone
    ? Math.min(ink / total(leant(span, LEAN_MOST)), (sheet.cellW + CELL_LOSS) / (sum('fixed') + narrow(SQUEEZE_CELL)))
    : Math.min(ink / total(span), w / (facts.head + sum('fixed') + narrow(squeeze))));
  let span = spanOf(reaches, hands, ends);
  for (;;) {
    const fits = fitsIn(span);
    if (fits < space) space = Math.max(1, Math.floor(fits / sheet.grain)) * sheet.grain;
    // In smaller notes the numbers are as high as they were, and so reach over more spaces.
    const others = numbersFor(space);
    if (others === fingers) break;
    fingers = others;
    ({ bars, wants, reaches } = readLine(facts, sheet, line, signs, fingers));
    span = spanOf(reaches, hands, ends);
  }
  const tops = topsAt(facts, sheet, space, arrange(facts, sheet, space, span));

  // Bars that are missing, as they are at the end of the song alone, leave their share of the row empty, as far as those that are there
  // have no need of it; a pickup takes no more than it likes.
  const head = alone ? 0 : facts.head * space;
  const room = (w - gutter - head) / space - sum('fixed');
  const missing = alone ? 0 : wholeLine(line.from, sheet) - bars.length;
  const share = Math.max(1, Math.min(1 + missing / bars.length, room / sum('least')));
  const [least, liked] = [sum('least') * share, sum('liked') * share];
  const giving = bars.length > 1 ? wants.reduce((all, want) => all + (want.pickup ? 0 : want.liked), 0) * share : liked;
  let x = gutter + head;
  bars.forEach((bar, i) => {
    const want = wants[i];
    let wide;
    if (room >= liked) wide = want.liked + (want.pickup && bars.length > 1 ? 0 : ((room - liked) * want.liked) / giving);
    else if (room >= least) wide = want.least + ((want.liked - want.least) * (room - least)) / (liked - least);
    else wide = (squeezed(want, squeeze) * room) / narrow(squeeze);
    bar.x = x;
    bar.w = (want.fixed + wide) * space;
    x += bar.w;
  });
  return { w, h: sheet.rowH, space, tops, head, bars };
}

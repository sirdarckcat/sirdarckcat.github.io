// Where everything of a bar of written music STANDS. notation.js says what is written, music-glyphs.js has the
// shapes; this puts them on the staves the way good printed music does (the rules are Elaine Gould's, "Behind
// Bars", where she has one), a little bolder and wider than print, because it is read at arm's length.
//
// Pure arithmetic in staff spaces: 1 is the distance of two staff lines. y is measured from the TOP LINE of the
// staff a thing belongs to, downward (the five lines are 0 to 4), x from the left edge of the bar. How large a
// space is, how far the staves stand apart and how wide a bar becomes is for whoever draws.
//
// The work has two halves. What goes up and down (stems, beams, rests, how far the ink reaches) depends on the
// staff alone, never on the width: it is worked out once for a measure and kept, and barReach is true for every
// width. What goes left and right is worked out for the width that is asked for. The numbers of the fingers, where
// they are asked for, are laid over a staff that is finished: nothing moves for them and no bar gets wider.

import { GLYPHS, UNITS, WEIGHTS } from './music-glyphs.js';

/** @typedef {import('./notation.js').Measure} Measure */
/** @typedef {'R' | 'L'} Hand */

/**
 * How far the ink of a staff reaches, in spaces from its top line: `top` is 0 or less, `bottom` 4 or more, by half the
 * thickness of a staff line where nothing goes beyond the five lines.
 * @typedef {{ top: number, bottom: number }} Reach
 */

/**
 * Something to draw, in spaces.
 *
 * A `glyph` is GLYPHS[name] of music-glyphs.js with its origin at x, y, `size` times as large as it is made (its
 * outline is in UNITS to a space). A `line` is as thick as `w` and ends square. A `shape` is SVG path data to be
 * filled.
 *
 * What an item belongs to: `step` is the step of the chart that is struck with it, -1 for what is not struck (rests,
 * notes held on, the hand that is not practised, clefs); `midi` the key, for heads, signs, dots, ties and the numbers of
 * fingers; `at` its place in time, in the units of notation.js from the start of the full bar, null for what belongs to the whole bar;
 * `end` where its value is over, in the same units (where two voices strike at one place, it tells whose a stem is).
 * A beam comes in pieces, one from each stem to the next, so that what has been played can step back: a piece
 * belongs to the note at its left end. The number of a tuplet, with its bracket, is over when all of the tuplet is.
 * @typedef {object} Item
 * @property {'glyph' | 'line' | 'shape'} kind
 * @property {'head' | 'stem' | 'flag' | 'beam' | 'sign' | 'dot' | 'staccato' | 'rest' | 'ledger' | 'tie' | 'roll' | 'clef' | 'key'
 *   | 'metre' | 'tuplet' | 'octave' | 'finger'} role  a `dot` stands beside a note or a rest and makes it longer, a `staccato` is the
 *   dot over or under what is struck short. A `finger` says which one strikes a head, whose step, key and times it has
 * @property {number} step
 * @property {number | null} midi
 * @property {number | null} at
 * @property {number | null} end
 * @property {string} [name]  of a glyph
 * @property {number} [x]
 * @property {number} [y]
 * @property {number} [size]  1; smaller for grace notes, for signs that only remind and for a clef in the middle of a row
 * @property {number} [x1]  of a line
 * @property {number} [y1]
 * @property {number} [x2]
 * @property {number} [y2]
 * @property {number} [w]
 * @property {string} [d]  of a shape
 */

/**
 * How far something reaches, in spaces: `left` and `right` from the left edge of the bar, `top` and `bottom` from the top line
 * of the staff.
 * @typedef {{ left: number, right: number, top: number, bottom: number }} Box
 */

/**
 * A place in time and where it stands, with the step that is struck there.
 *
 * Steps and places do not always go together one by one. A step may have TWO columns, as little as 0.8 spaces apart: what the hands
 * strike almost together is one step for the player, but four notes against five are written side by side, and so is a grace note
 * before its note. Whoever marks a step marks all columns that carry its number. And where each hand strikes a step of its own at
 * one place, there are two columns with the same `x`, the earlier step first.
 * @typedef {object} Column
 * @property {number} at
 * @property {number} x  the middle of the heads on the usual side of their stems
 * @property {number} step  the step struck there, -1 where none is
 * @property {Partial<Record<Hand, Box>>} boxes  how far that which is struck there reaches on each staff: its heads with their signs, the
 *   dots beside them and the wavy line of a rolled chord, but not stems, flags, beams, ledger lines and what stands over or under all of
 *   that. A staff where nothing is struck has none
 */

/**
 * A bar that has been put in its place.
 * @typedef {object} Bar
 * @property {number} width  as asked for
 * @property {number} left  where the bar begins: 0, but for a pickup what is left over before its music. That stays empty, but for a
 *   metre at its beginning
 * @property {number} right  where the bar line behind it is to be drawn: at `width`, but for the last bar of a row that tells of a
 *   new metre. That stands behind the line, with an `x` beyond it, and the staff goes on under it to `width`
 * @property {Column[]} columns  one for every place where a note is struck, a note goes on that is tied to an earlier
 *   one, or a rest is written; ascending. A grace note has a column of its own just before that of the note it belongs
 *   to, with the same `at`. A bar in which nothing is struck still has one, where its first note would stand
 * @property {Partial<Record<Hand, { items: Item[], reach: Reach }>>} staves  for the hands asked for
 */

/**
 * The numbers of the fingers that are written with the notes of a song. They stand over the staff of the right hand and under that of
 * the left.
 * @typedef {object} Fingers
 * @property {(step: number, midi: number) => number} of  the finger that is written with a key that is struck in a step of the chart: 1 to
 *   5, or 0 where none is to be written
 * @property {number} high  how high a number is at the least, in spaces
 */

/**
 * What stands around a bar, and with its notes. All of it may be left out, but barNeeds, barReach and engraveBar have to be told the same.
 * @typedef {object} Beside
 * @property {Measure | null} [previous]  the measure before it in the same row, null at the head of a row, where clef, metre and 8va are
 *   written anew
 * @property {Measure | null} [next]  the measure behind it in the same row, null at the end of a row
 * @property {boolean} [last]  this bar ends its row, and `next` is the first one of the row below. What changes there is announced: the new
 *   metre behind the bar line (see `right` of Bar), the new clef before it
 * @property {Measure[] | null} [row]  all measures of the row in their order, this one among them. With them the line of an 8va is
 *   level over all of its bars; else a bar only knows its neighbours, and the line may rise or fall a little on its way
 * @property {Fingers | null} [fingers]  the numbers of its fingers; null for none. Nothing else moves for them, but an 8va goes on beyond
 *   them. The object must not be changed afterwards (what is worked out is kept for it)
 */

// ------------------------------------------------------------------------------------- measures

const { stem: STEM, beam: BEAM } = WEIGHTS;
const BEAM_PITCH = WEIGHTS.beam + WEIGHTS.beamGap; // from one beam to the next
const HANDS = ['R', 'L'];

const MIDDLE = 2; // the middle line
const BOTTOM = 4; // the lowest
const LINES = { top: -WEIGHTS.staffLine / 2, bottom: BOTTOM + WEIGHTS.staffLine / 2 }; // what the lines alone reach
const TOP_LINE = { G: 10, F: -2 }; // what stands on the top line, in diatonic steps from middle C: F5 and A3
const CLEF = { G: { name: 'gClef', y: 3, signs: 0 }, F: { name: 'fClef', y: 1, signs: 1 } }; // `signs`: how much lower the key stands
// The signs of the key signature in their order, where they stand under a treble clef: F C G D A E B, B E A D G C F.
const SHARPS = [0, 1.5, -0.5, 1, 2.5, 0.5, 2];
const FLATS = [2, 0.5, 2.5, 1, 3, 1.5, 3.5];

const HEADS = { 1: 'noteheadWhole', 2: 'noteheadHalf' }; // everything shorter is black
const FLAGS = [null, 'flag8th', 'flag16th', 'flag32nd'];
const RESTS = { 1: 'restWhole', 2: 'restHalf', 4: 'restQuarter', 8: 'rest8th', 16: 'rest16th', 32: 'rest32nd' };
const SIGNS = {
  flat: 'accidentalFlat',
  natural: 'accidentalNatural',
  sharp: 'accidentalSharp',
  doubleFlat: 'accidentalDoubleFlat',
  doubleSharp: 'accidentalDoubleSharp',
};

const HEAD_WIDTH = GLYPHS.noteheadBlack.box[2] / UNITS;
const DOT_WIDTH = GLYPHS.augmentationDot.box[2] / UNITS;
const GRACE = 0.66; // the size of a grace note
const COURTESY = 0.76; // of a sign that only reminds
const CHANGE = 0.8; // of a clef in the middle of a row

// Stems: how far the tip is from the head it leaves behind, and the least a beam may leave of that.
const STEM_LENGTH = 3.5;
const STEM_WITH_FLAG = 3.25;
const STEM_OVER_TIE = 4.25; // so long that a tie passes between the head and the flag of a stem that goes up
const BEAMED = 3; // from the nearest head to the middle of the outermost beam
const BEAMED_LEAST = 2.5;
const BEAM_CLEAR = 1.3; // from the middle of a head to the innermost beam

// The white between things, in spaces. Between two columns it is the larger of the two that belong to what meets.
const CLEAR = { head: 0.3, sign: 0.28, dot: 0.3, staccato: 0.3, flag: 0.25, ledger: 0.2, stem: 0.25, rest: 0.45, roll: 0.3 };
const CLEAR_MOST = Math.max(...Object.values(CLEAR));
const TIGHT = 0.4; // so much of it is left where a bar is as narrow as it may be
// From the bar line, and to the next one.
const AFTER_BAR = { head: 1, sign: 0.6, dot: 0.6, staccato: 0.6, flag: 0.6, ledger: 0.4, stem: 0.6, rest: 0.9, roll: 0.55 };
const BEFORE_BAR = { head: 0.65, sign: 0.5, dot: 0.5, staccato: 0.5, flag: 0.4, ledger: 0.3, stem: 0.5, rest: 0.65, roll: 0.5 };
const ABOVE = 0.15; // so much between them up and down, and two things do not meet at all
const ABOVE_SMALL_BEAM = 0.4; // the same for a stem that carries the beam of grace notes: that begins or ends with it
const HEAD_PITCH = 1.8; // two notes of one staff never stand closer, whatever they are: even notes stay even
const GRACE_PITCH = 1.3;
const COLUMN_PITCH = 0.8; // two columns of different staves
const SIGN_TO_HEAD = 0.25;
const SIGN_TO_SIGN = 0.18;
const SIGN_TO_LEDGER = 0.12;
const DOT_TO_HEAD = 0.3;
const DOT_TO_DOT = 0.2;
const STACCATO_TO_HEAD = 1; // from the middle of the dot to that of the head under or over it
const STACCATO_TO_STEM = 0.6; // or to the end of the stem, or the edge of the beam there
const LEDGER_LEAST = 0.15; // how far a ledger line goes beyond the head where notes stand close

// A note that is followed after an eighth gets 1 x the factor of the bar in room, one of twice the length 1.4 times
// as much. The factor is what the width decides.
const GROWTH = 0.485;
const FACTOR_LEAST = 2.24;
const FACTOR_LIKED = 2.95;
const END = 0.5; // the last note is followed by no head, so it needs so much less

const roomOf = (units) => (units / 12) ** GROWTH;
const round = (value) => Math.round(value * 1000) / 1000;
const sumOf = (list) => list.reduce((sum, value) => sum + value, 0);

// ------------------------------------------------------------------------------------- the four questions

/**
 * How wide a bar wants to be.
 * @param {Measure} measure  as notate() of notation.js gives it; it must not be changed afterwards (what is worked out
 *   for it is kept)
 * @param {Hand[]} [hands]  the staves that are shown: both, or one
 * @param {Beside} [beside]  its neighbours, as for engraveBar: a change of metre or clef takes room too
 * @returns {{ tight: number, least: number, liked: number }} in spaces: at `least` it reads well, and `liked` is what print would
 *   give it. In less than `tight` its signs come too near to the heads before them, and before long stand on them
 */
export function barNeeds(measure, hands = HANDS, beside = {}) {
  const { bare, ink, least, liked, notice } = columnsOf(measure, hands, beside);
  const more = notice?.width ?? 0;
  const tight = sumOf(ink) + TIGHT * (sumOf(bare) - sumOf(ink));
  return { tight: round(tight + more), least: round(least + more), liked: round(liked + more) };
}

/**
 * How far the ink of a bar reaches over and under its two staves, whatever the width it is given. A clef at the head of
 * the row is not part of the bar: see engraveHead.
 * @param {Measure} measure  as for barNeeds
 * @param {Beside} [beside]  as for engraveBar: the clef of the next bar may stand at the end of this one, and an 8va goes on over it
 *   as high as over its neighbours
 * @returns {{ R: Reach, L: Reach }}
 */
export function barReach(measure, beside = {}) {
  return { R: reachOf(measure, 'R', beside), L: reachOf(measure, 'L', beside) };
}

/**
 * Puts a bar in its place.
 *
 * Both staves share the columns. Longer notes get more room than short ones, though less than in proportion, and
 * the bar fills the width it is given; a pickup only takes what its music asks for, and stands at the right end, while its
 * metre stays at the left one, beside the key. In a width below barNeeds().least first the longer notes give up what they have more
 * than the short ones, and then the white between all things gives way, everywhere the same share of it.
 *
 * Bar lines and staff lines are not among the items. The bar line on either side may be as thick as WEIGHTS.bar, half of
 * it on this bar.
 *
 * With its neighbours the bar writes what changes between two bars where print has it: a new metre at its beginning, the clef
 * of the next bar (small) at its end. The two halves of a tie over the bar line bend the same way, and an 8va goes on over it:
 * its letters stand only where it begins or a row does, its hook where it ends or nothing is known of the next bar.
 *
 * @param {Measure} measure  as for barNeeds
 * @param {{ width: number, hands?: Hand[] } & Beside} options  `width` in spaces; `hands` the staves that are shown; and what stands
 *   around it
 * @returns {Bar}
 */
export function engraveBar(measure, { width, hands = HANDS, ...beside }) {
  const { previous = null, next = null, fingers = null } = beside;
  const spaced = columnsOf(measure, hands, beside);
  const { lead, tail, notice } = spaced;
  const right = notice ? round(width - notice.width) : width;
  const { left, xs } = spread(spaced, right, measure.start > 0);
  const staves = {};
  for (const hand of hands) {
    const layout = staffOf(measure, hand);
    const x = new Map(); // where each place of this staff stands
    spaced.columns.forEach((column, i) => {
      if (column.places[hand]) x.set(column.places[hand], xs[i]);
    });
    const items = lead ? [...lead.items[hand]] : [];
    drawPlaces(layout, x, items);
    drawBeams(layout, x, items);
    drawTies(layout, x, {
      from: left,
      to: right,
      before: previous ? staffOf(previous, hand).ties.filter((tie) => !tie.to) : [],
      after: next ? staffOf(next, hand).ties.filter((tie) => !tie.from) : [],
    }, items);
    drawTuplets(layout, x, items);
    const from = left + (lead?.width ?? 0);
    const to = right - (tail?.items[hand] ? tail.width : 0);
    for (const { event, name, y } of layout.barRests) {
      const [l, , r] = GLYPHS[name].box;
      items.push(glyph('rest', name, (from + to) / 2 - (l + r) / 2 / UNITS, y, 1, event));
    }
    const octave = octaveOf(measure, hand, beside);
    if (octave) drawOctave(octave, octave.begins ? from : left, octave.ends ? to : right, items);
    if (tail?.items[hand]) items.push(moved(tail.items[hand], right));
    if (notice) for (const item of notice.items) items.push(moved(item, right));
    if (fingers) drawNumbers(layout, hand === 'R', fingers, numbersOf(measure, hand, fingers), x, items);
    staves[hand] = { items, reach: reachOf(measure, hand, beside) };
  }
  return { width, left: round(left), right, columns: spaced.columns.flatMap((column, i) => stepsAt(column, xs[i])), staves };
}

// A column as it is told: one for every step that is struck there, as each hand may have its own, with how far it reaches.
function stepsAt({ at, places }, x) {
  const steps = [...new Set(HANDS.map((hand) => places[hand]?.step ?? -1))].filter((step) => step >= 0).sort((a, b) => a - b);
  return (steps.length ? steps : [-1]).map((step) => {
    const boxes = {};
    for (const hand of HANDS) {
      if (!places[hand]?.struck || places[hand].step !== step) continue;
      const { l, t, r, b } = places[hand].struck;
      boxes[hand] = { left: round(x + l), right: round(x + r), top: round(t), bottom: round(b) };
    }
    return { at, x: round(x), step, boxes };
  });
}

/**
 * What stands at the head of a row: clef, key signature and, where it is asked for, the time signature.
 * @param {{ clef: { R?: 'G' | 'F', L?: 'G' | 'F' }, signature: number, metre?: [number, number] | null }} head  the clefs of the first bar
 *   of the row, the signature of the notation (flats are negative), and the metre or null
 * @param {Hand[]} [hands]  the staves that are shown
 * @returns {{ width: number, staves: Partial<Record<Hand, Item[]>>, reach: Partial<Record<Hand, Reach>> }} the bars of the row begin
 *   at `width`
 */
export function engraveHead({ clef, signature, metre = null }, hands = HANDS) {
  const count = Math.min(7, Math.abs(signature));
  const name = signature < 0 ? SIGNS.flat : SIGNS.sharp;
  const pitch = signature < 0 ? 0.92 : 1.06; // flats lean into each other, sharps do not
  const staves = {};
  const reach = {};
  let width = 0;
  const clefAt = 0.45;
  const clefEnd = clefAt + Math.max(...hands.map((hand) => GLYPHS[CLEF[clef[hand]].name].box[2])) / UNITS;
  const keyAt = clefEnd + 0.5;
  const keyEnd = count ? keyAt + (count - 1) * pitch + GLYPHS[name].box[2] / UNITS : clefEnd;
  for (const hand of hands) {
    const { name: clefName, y, signs } = CLEF[clef[hand]];
    const items = [glyph('clef', clefName, clefAt, y)];
    for (let i = 0; i < count; i++) items.push(glyph('key', name, keyAt + i * pitch, (signature < 0 ? FLATS : SHARPS)[i] + signs));
    width = keyEnd + 0.2;
    if (metre) {
      const figures = metreAt(metre, keyEnd + 0.65);
      items.push(...figures.items);
      width = figures.right + 0.2;
    }
    staves[hand] = items;
    const boxes = items.map(({ name: shown, x, y: at }) => boxOf(shown, x, at));
    reach[hand] = {
      top: round(Math.min(LINES.top, ...boxes.map(({ t }) => t))),
      bottom: round(Math.max(LINES.bottom, ...boxes.map(({ b }) => b))),
    };
  }
  return { width: round(width), staves, reach };
}

/**
 * A head by itself, with its sign and its ledger lines: for a key that is not written, a wrong one, say. The middle of the
 * head is at x = 0, to be moved to wherever it is wanted.
 * @param {{ midi: number, line: number, sign?: string | null }} note  as in the notation
 * @param {{ clef: 'G' | 'F', octave?: 0 | 1 | -1 }} staff  the one it is put on
 * @returns {{ items: Item[], left: number, right: number, top: number, bottom: number }} the items and how far their ink goes
 */
export function engraveLooseHead(note, { clef, octave = 0 }) {
  const event = { kind: 'chord', at: null, value: 4, dots: 0, grace: false, rolled: false, step: -1, notes: [note] };
  const chord = chordOf(event, { stems: 'free' }, topLine(clef, octave));
  placeHeads(chord);
  const places = placesOf([chord], []);
  layPlace(places[0], true);
  const items = [];
  drawPlaces({ places }, new Map([[places[0], 0]]), items);
  const boxes = items.map((item) => (item.kind === 'glyph' ? boxOf(item.name, item.x, item.y, item.size)
    : { l: item.x1, r: item.x2, t: item.y1 - item.w / 2, b: item.y1 + item.w / 2 }));
  return {
    items,
    left: round(Math.min(...boxes.map(({ l }) => l))),
    right: round(Math.max(...boxes.map(({ r }) => r))),
    top: round(Math.min(...boxes.map(({ t }) => t))),
    bottom: round(Math.max(...boxes.map(({ b }) => b))),
  };
}

// ------------------------------------------------------------------------------------- items

// `of` is what it belongs to: an event of the notation, or nothing. One that stands in no bar has no place in time.
const endOf = (of) => (of && of.at !== null ? of.at + of.length : null);

function glyph(role, name, x, y, size = 1, of = null, midi = null) {
  const item = { kind: 'glyph', role, name, x: round(x), y: round(y), size };
  return Object.assign(item, { step: of ? of.step : -1, midi, at: of ? of.at : null, end: endOf(of) });
}

function line(role, x1, y1, x2, y2, w, of = null) {
  const item = { kind: 'line', role, x1: round(x1), y1: round(y1), x2: round(x2), y2: round(y2), w: round(w) };
  return Object.assign(item, { step: of ? of.step : -1, midi: null, at: of ? of.at : null, end: endOf(of) });
}

function shape(role, d, of = null, midi = null) {
  return { kind: 'shape', role, d, step: of ? of.step : -1, midi, at: of ? of.at : null, end: endOf(of) };
}

// A copy of a glyph or a line, so far to the right.
function moved(item, dx) {
  if (item.kind === 'glyph') return { ...item, x: round(item.x + dx) };
  return { ...item, x1: round(item.x1 + dx), x2: round(item.x2 + dx) };
}

const point = (x, y) => `${round(x)} ${round(y)}`;
const block = (l, t, r, b) => `M${point(l, t)}L${point(r, t)}L${point(r, b)}L${point(l, b)}Z`;

// How wide and how high the ink of a glyph is.
const widthOf = (name) => (GLYPHS[name].box[2] - GLYPHS[name].box[0]) / UNITS;
const heightOf = (name) => (GLYPHS[name].box[3] - GLYPHS[name].box[1]) / UNITS;

// The box of a glyph where it stands.
function boxOf(name, x, y, size = 1) {
  const [l, t, r, b] = GLYPHS[name].box;
  const scale = size / UNITS;
  return { l: x + l * scale, t: y + t * scale, r: x + r * scale, b: y + b * scale };
}

// The boxes that hold its ink closely.
function boxesOf(name, x, y, size = 1) {
  const { bands } = GLYPHS[name];
  if (!bands) return [boxOf(name, x, y, size)];
  const scale = size / UNITS;
  return bands.map(([l, t, r, b]) => ({ l: x + l * scale, t: y + t * scale, r: x + r * scale, b: y + b * scale }));
}

const levels = (a, b, margin) => a.t - margin < b.b && b.t - margin < a.b; // they stand side by side, not one over the other
const meet = (a, b, margin) => levels(a, b, margin) && a.l - margin < b.r && b.l - margin < a.r;

// ------------------------------------------------------------------------------------- one staff

const laid = new WeakMap(); // measure -> { R, L }: what layStaff made of its staves

function staffOf(measure, hand) {
  let staves = laid.get(measure);
  if (!staves) laid.set(measure, (staves = {}));
  staves[hand] ??= layStaff(measure.staves[hand], measure);
  return staves[hand];
}

const topLine = (clef, octave) => TOP_LINE[clef] + 7 * (octave || 0);

// How far the ink of a staff reaches, the clef of the next bar at its end and the 8va included.
function reachOf(measure, hand, beside) {
  const { next = null, fingers = null } = beside;
  let { top, bottom } = (fingers ? numbersOf(measure, hand, fingers) : staffOf(measure, hand)).reach;
  if (next && next.staves[hand].clef !== measure.staves[hand].clef) {
    const { name, y } = CLEF[next.staves[hand].clef];
    const { t, b } = boxOf(name, 0, y, CHANGE);
    top = Math.min(top, t);
    bottom = Math.max(bottom, b);
  }
  const octave = octaveOf(measure, hand, beside);
  if (octave?.up) top = Math.min(top, Math.min(octave.y1, octave.y2) - OCTAVE_LETTERS - 0.05);
  else if (octave) bottom = Math.max(bottom, Math.max(octave.y1, octave.y2) + 0.05);
  return { top: round(top - 0.001), bottom: round(bottom + 0.001) };
}

/**
 * The 8va over a staff or the 8vb under it, or null: { up, begins, ends, y1, y2 }. It goes on from bar to bar as long as the octave
 * does. `begins`: its letters stand in this bar, `ends`: its hook does; y1 and y2 are the baseline of the letters at the beginning
 * of the bar and at its end. Over all bars it is as far out as the one that needs most, as far as they are known.
 */
function octaveOf(measure, hand, { previous = null, next = null, last = false, row = null, fingers = null }) {
  const octaveIn = (bar) => (fingers ? numbersOf(bar, hand, fingers) : staffOf(bar, hand)).octave;
  const octave = octaveIn(measure);
  if (!octave) return null;
  const { up } = octave;
  const goesOn = (other) => other?.staves[hand].octave === measure.staves[hand].octave;
  const outermost = (bars) => (up ? Math.min : Math.max)(...bars.map((bar) => octaveIn(bar).y));
  const [begins, ends] = [!goesOn(previous), !goesOn(next)];
  const here = row ? row.indexOf(measure) : -1;
  if (here >= 0) {
    let [from, to] = [here, here + 1];
    while (goesOn(row[from - 1])) from--;
    while (goesOn(row[to])) to++;
    const y = outermost(row.slice(from, to));
    return { up, begins, ends, y1: y, y2: y };
  }
  const y1 = begins ? null : outermost([previous, measure]);
  const y2 = ends || last ? null : outermost([measure, next]);
  return { up, begins, ends, y1: y1 ?? y2 ?? octave.y, y2: y2 ?? y1 ?? octave.y };
}

/**
 * Everything about a staff that does not depend on the width.
 *
 * A Place is what stands in one column of this staff: { at, grace, step, chords, inks, boxes, l, r, ledgers, roll, struck }. `inks` are
 * items and `boxes` the room they take ({ l, t, r, b, kind, clear, above }), both with x from the middle of the heads; `l` and `r` are
 * how far the boxes go to the left and to the right; `struck` is the box of what is struck there, or null.
 *
 * A Chord is { event, place, up, size, notes: [{ note, y, side, x }], head, wide, near, far, flags, beam, shift, stemX, foot, tip, stem,
 * right }: `up` is the way its stem goes, `far` and `near` are the heights of the head the stem starts from and of the one it
 * leaves last, `shift` how far it stands aside for the other voice, `right` where its dots end.
 *
 * A Beam is { chords, voice, up, size, den, y1, y2, pieces }, see fitBeam and beamPieces.
 */
function layStaff(staff, { start, length, den }) {
  const top = topLine(staff.clef, staff.octave);
  const seen = staff.voices.filter((voice) => voice.events.some((event) => event.kind === 'chord' || !event.hidden));
  const alone = seen.length < 2;
  const chords = [];
  const silences = []; // the rests, in lists of those that follow one another in a voice
  const barRests = [];
  const beams = [];
  const tuplets = new Map();
  for (const voice of seen) {
    const groups = new Map();
    let silence = null; // the list that goes on
    for (const event of voice.events) {
      if (event.kind === 'chord' || event.hidden) silence = null;
      if (event.kind === 'rest' && event.hidden) continue;
      if (event.tuplet) {
        const id = `${seen.indexOf(voice)} ${event.tuplet.id}`;
        if (!tuplets.has(id)) tuplets.set(id, { num: event.tuplet.num, voice, chords: [], rests: [], events: [] });
        tuplets.get(id).events.push(event);
      }
      if (event.kind === 'rest') {
        if (event.at === start && event.length >= length - start && (event.value === 1 || start === 0)) {
          barRests.push({ event, name: RESTS[1], y: alone ? 1 : voice.stems === 'down' ? 3 : -1 });
        } else {
          if (!silence) silences.push((silence = []));
          silence.push(restOf(event, voice, alone));
        }
        continue;
      }
      const chord = chordOf(event, voice, top);
      chords.push(chord);
      if (!chord.flags || (event.beam < 0 && !event.grace)) continue;
      // Grace notes have beams of their own: those before one note share one, though the notation gives them none.
      const id = event.beam < 0 ? `before ${event.at}` : `${event.beam} ${event.grace}`;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(chord);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      // One by itself is an eighth with a stroke through it, several are sixteenths.
      if (group[0].event.beam < 0) for (const chord of group) chord.flags = Math.max(2, chord.flags);
      beams.push(beamOf(group, voice, den));
    }
  }
  // Rests that stand for both voices, since the other one shows nothing while they last, stand in the middle as in a staff with one.
  const isShared = ({ event, voice }) => seen.every((other) => other === voice || other.events.every((beside) => (
    (beside.kind === 'rest' && beside.hidden) || beside.at >= event.at + event.length || beside.at + beside.length <= event.at
  )));
  if (!alone) {
    for (const silence of silences) {
      if (silence.every(isShared)) for (const rest of silence) rest.y = rest.home -= rest.away;
    }
  }
  for (const chord of chords) placeHeads(chord);
  beams.sort((a, b) => a.size - b.size); // a beam has to be clear of the grace notes under it, so theirs come first

  const rests = silences.flat();
  const places = placesOf(chords, rests);
  for (const place of places) layPlace(place, alone);
  for (const { chords: group, up } of beams) {
    // Until the beam has its height, all of its stems go as far as the one that has to go farthest.
    const end = (up ? Math.min : Math.max)(...group.map(({ tip }) => tip));
    for (const chord of group) chord.tip = end;
  }
  for (const chord of chords) addStem(chord);
  for (const silence of silences) {
    if (!alone) moveTogether(silence, stepBack);
    for (const rest of silence) rest.box = take(rest.place, 'rest', boxOf(rest.name, rest.x, rest.y)); // it may still move up or down
  }
  const natural = beams.length ? naturalPlaces(places) : null;
  for (const beam of beams) fitBeam(beam, natural, places, alone ? [] : rests);
  for (const chord of chords) if (chord.event.short) addStaccato(chord, alone);
  for (const silence of silences) {
    moveTogether(silence, (rest) => {
      if (!alone) stepBack(rest); // the beams may have made a stem longer
      keepOffBeams(rest, beams, natural);
    });
    silence.forEach(addRest);
  }

  const layout = { places, beams, barRests, ties: tiesOf(chords, alone, start, length), tuplets: [], octave: null };
  layout.tuplets = [...tuplets.values()].map((tuplet) => layTuplet(tuplet, chords, places, alone));
  layout.reach = inkOf(layout);
  if (staff.octave) layout.octave = beyond(layout.reach, staff.octave > 0);
  return layout;
}

// Where the letters of an 8va would stand if a bar were alone: see octaveOf. The reach is that of all the rest.
const beyond = ({ top, bottom }, up) => (
  { up, y: up ? Math.min(top - 0.45, -1) : Math.max(bottom + 0.45, BOTTOM + 1) + OCTAVE_LETTERS }
);

// The stem points to the middle of the staff: the head that is farthest from the middle line decides. When two are as
// far, what lies on either side is counted, and when that ties too the stem goes down.
function pointsUp(heights) {
  const above = MIDDLE - Math.min(...heights);
  const below = Math.max(...heights) - MIDDLE;
  if (above !== below) return below > above;
  return heights.reduce((sum, y) => sum + Math.sign(y - MIDDLE), 0) > 0;
}

function chordOf(event, voice, top) {
  const notes = event.notes.map((note) => ({ note, y: (top - note.line) / 2, side: 0, x: 0 }));
  notes.sort((a, b) => b.y - a.y || a.note.midi - b.note.midi);
  const size = event.grace ? GRACE : 1;
  const head = HEADS[event.value] ?? 'noteheadBlack';
  let up = voice.stems === 'up';
  if (voice.stems === 'free') up = event.grace || pointsUp(notes.map(({ y }) => y));
  const flags = event.value >= 8 ? Math.min(FLAGS.length - 1, Math.round(Math.log2(event.value)) - 2) : 0;
  const wide = (GLYPHS[head].box[2] / UNITS) * size;
  return { event, up, size, notes, head, wide, flags, beam: null, place: null, shift: 0, stemX: 0, foot: 0, tip: 0, stem: null, right: 0 };
}

function beamOf(chords, voice, den) {
  const { grace } = chords[0].event;
  let up = voice.stems === 'up';
  if (voice.stems === 'free') up = grace || pointsUp(chords.flatMap(({ notes }) => notes.map(({ y }) => y)));
  const beam = { chords, voice, up, size: grace ? GRACE : 1, den, y1: 0, y2: 0, pieces: [] };
  for (const chord of chords) Object.assign(chord, { up, beam });
  return beam;
}

// Heads a step apart cannot stand one over the other: from the foot of the stem on, every second one of a cluster goes
// to the other side of it. So does the second of two heads on one line (a note and the same note raised).
function placeHeads(chord) {
  const { notes, up, wide } = chord;
  const last = [];
  const from = up ? 0 : notes.length - 1;
  for (let i = from; notes[i]; i += up ? 1 : -1) {
    let side = 0;
    while (last[side] !== undefined && Math.abs(notes[i].note.line - last[side]) < 2) side++;
    last[side] = notes[i].note.line;
    notes[i].side = side;
    notes[i].x = -wide / 2 + (up ? 1 : -1) * side * (wide - (chord.event.value === 1 ? 0.05 : STEM));
  }
  const reach = notes.map(({ y }) => y);
  chord.far = up ? Math.max(...reach) : Math.min(...reach);
  chord.near = up ? Math.min(...reach) : Math.max(...reach);
}

// The chords and rests of a staff by where they stand. Grace notes stand by themselves before the note they belong to.
function placesOf(chords, rests) {
  const places = [];
  const mains = new Map(); // by their place in time
  const placeFor = (event) => {
    let place = event.grace ? null : mains.get(event.at);
    if (!place) {
      const { at, grace } = event;
      place = { at, grace, step: -1, chords: [], inks: [], boxes: [], l: 0, r: 0, ledgers: [], roll: null, struck: null };
      places.push(place);
      if (!event.grace) mains.set(event.at, place);
    }
    if (event.step >= 0) place.step = event.step;
    return place;
  };
  for (const chord of chords) {
    chord.place = placeFor(chord.event);
    chord.place.chords.push(chord);
  }
  for (const rest of rests) rest.place = placeFor(rest.event);
  return places.sort((a, b) => a.at - b.at || b.grace - a.grace);
}

// Where the places under a beam would stand if there were nothing but this staff: only for what has to be the same in
// every width, the height of a beam over the notes in the middle of it.
function naturalPlaces(places) {
  const natural = new Map();
  let x = 0;
  let open = 0; // beams that go on from here
  let since = 0; // the place where the first of them began
  places.forEach((place, i) => {
    if (open) {
      const last = places[i - 1];
      x += Math.max(rod(last, place), last.grace || place.grace ? GRACE_PITCH : FACTOR_LEAST * roomOf(place.at - last.at));
      for (let k = i - 2; k >= since && k > i - 4; k--) {
        // Something may reach over what stands between.
        const from = natural.get(places[k]);
        if (places[k].r - place.l + CLEAR_MOST > x - from) x = Math.max(x, from + rod(places[k], place));
      }
    } else {
      since = i;
    }
    natural.set(place, x);
    for (const { beam } of place.chords) {
      if (beam && beam.chords[0].place === place) open++;
      if (beam && beam.chords[beam.chords.length - 1].place === place) open--;
    }
  });
  return natural;
}

// ------------------------------------------------------------------------------------- one column of a staff

// Marks a box as taken by something of a kind.
function take(place, kind, box) {
  box.kind = kind;
  box.clear = CLEAR[kind];
  box.above = ABOVE;
  place.boxes.push(box);
  if (box.l < place.l) place.l = box.l;
  if (box.r > place.r) place.r = box.r;
  return box;
}

// Heads, signs, dots, ledger lines and rolls of all that is struck at one place of a staff.
function layPlace(place, alone) {
  const { chords } = place;
  if (!chords.length) return;
  chords.sort((a, b) => b.up - a.up);
  chords.forEach((chord, i) => {
    const { up, wide, size } = chord;
    if (i > 0) stepAside(chord, chords.slice(0, i));
    chord.stemX = chord.shift + (up ? wide / 2 - STEM / 2 : -wide / 2 + STEM / 2);
    chord.foot = chord.far + ((up ? -1 : 1) * 42 * size) / UNITS;
    chord.tip = tipOf(chord);
    const tied = chord.notes.some(({ note, y }) => note.tieTo && isAtFlag(chord, y, bendOf(chord, note, y, alone, 'tieTo')));
    if (tied && up) chord.tip = Math.min(chord.tip, chord.near - STEM_OVER_TIE * size);
  });
  const heads = [];
  for (const chord of chords) {
    for (const { note, y, x } of chord.notes) {
      const head = boxOf(chord.head, x, y, chord.size);
      head.y = y;
      head.chord = chord;
      heads.push(head);
      take(place, 'head', head);
      place.inks.push(glyph('head', chord.head, x, y, chord.size, chord.event, note.midi));
    }
  }
  addLedgers(place, heads);
  addSigns(place, heads);
  addDots(place, heads, alone);
  addRoll(place);
  // So far there is nothing but heads and what belongs to them.
  const struck = place.inks.filter(({ step }) => step >= 0).map(({ name, x, y, size }) => boxOf(name, x, y, size));
  if (!struck.length) return;
  if (place.roll?.event.step >= 0) struck.push(place.roll.box);
  place.struck = {
    l: Math.min(...struck.map(({ l }) => l)),
    t: Math.min(...struck.map(({ t }) => t)),
    r: Math.max(...struck.map(({ r }) => r)),
    b: Math.max(...struck.map(({ b }) => b)),
  };
}

// Two voices at one place. They share the column as long as their heads and stems leave each other alone; heads a step
// apart stand side by side with their stems in one line; anything else goes right of the first voice altogether.
function stepAside(chord, others) {
  let shift = 0;
  const behind = (edge) => (shift = Math.max(shift, edge - leftOf(chord)));
  for (const other of others) {
    const gap = other.notes[0].note.line - chord.notes[chord.notes.length - 1].note.line;
    if (other.up === chord.up || gap < 0) {
      behind(rightOf(other) + 0.15);
      if (!other.flags || other.beam) continue;
      const span = { t: chord.notes[chord.notes.length - 1].y - 0.5, b: chord.notes[0].y + 0.5 };
      for (const flag of flagBoxes(other)) if (levels(flag, span, 0.1)) behind(flag.r + 0.15);
    } else if (gap === 0) {
      if (other.head !== chord.head || other.size !== chord.size) behind(rightOf(other) + 0.12);
    } else if (gap === 1) {
      shift = Math.max(shift, other.wide - STEM);
      // One of them may have a head on the far side of its stem, which now lies where the other has one.
      const meets = (a, b) => Math.abs(a.y - b.y) < 1 && Math.abs(a.x - b.x - shift) < other.wide - STEM - 0.01;
      if (other.notes.some((a) => chord.notes.some((b) => meets(a, b)))) behind(rightOf(other) + 0.12);
    }
  }
  chord.shift = shift;
  if (shift) for (const head of chord.notes) head.x += shift;
}
const rightOf = (chord) => Math.max(...chord.notes.map(({ x }) => x)) + chord.wide;
const leftOf = (chord) => Math.min(...chord.notes.map(({ x }) => x));

// Where the stem of a note ends when it has no beam.
function tipOf({ near, up, flags, size }) {
  const out = up ? -1 : 1;
  const beyond = out * (near - MIDDLE); // how far the head already lies on the side the stem goes to
  let length = STEM_LENGTH - Math.min(0.75, Math.max(0, beyond * 0.25)); // pointing away from the staff, it may be shorter
  if (flags) length = Math.max(length, STEM_WITH_FLAG + 0.6 * Math.max(0, flags - 2));
  if (size < 1) return near + out * 3 * size;
  // From the ledger lines a stem comes back to the middle line at least.
  return out * Math.max(out * (near + out * length), out * MIDDLE);
}

// A short line through every head that stands on no line of the staff, and through what lies between it and the staff.
function addLedgers(place, heads) {
  for (const side of [-1, 1]) {
    for (let y = side < 0 ? -1 : BOTTOM + 1; ; y += side) {
      let farthest = null;
      let l = Infinity;
      let r = -Infinity;
      for (const head of heads) {
        if (side * (head.y - y) < 0) continue;
        l = Math.min(l, head.l);
        r = Math.max(r, head.r);
        if (!farthest || side * (head.y - farthest.y) > 0) farthest = head;
      }
      if (!farthest) break;
      const { size, event } = farthest.chord;
      const least = LEDGER_LEAST * size;
      place.ledgers.push({ l, r, y, size, event });
      take(place, 'ledger', { l: l - least, r: r + least, t: y - WEIGHTS.ledger / 2, b: y + WEIGHTS.ledger / 2 });
    }
  }
}

// Signs stand left of the heads, in as few columns as they can without touching: each as far to the right as what
// stands there already lets it. Which one goes first makes the difference, so every order is tried; among equals
// the usual one wins, the highest next to the heads, then the lowest, and so on to the middle.
function addSigns(place, heads) {
  const signs = [];
  for (const { notes, size: full, event } of place.chords) {
    for (const { note, y, x } of notes) {
      const size = full * (note.courtesy ? COURTESY : 1);
      if (note.sign) signs.push({ note, y, x, name: SIGNS[note.sign] ?? SIGNS.natural, size, event });
    }
  }
  if (!signs.length) return;
  signs.sort((a, b) => a.y - b.y || b.x - a.x);
  const usual = [];
  for (let i = 0, j = signs.length - 1; i <= j; i++, j--) usual.push(signs[i], ...(i < j ? [signs[j]] : []));
  // Of two heads on one line (a note and the same note raised) the one farther right has its sign farther right.
  const before = (a, b) => a.y === b.y && a.x > b.x;
  usual.forEach((sign, i) => {
    const k = usual.findIndex((other, at) => at > i && before(other, sign));
    if (k > 0) [usual[i], usual[k]] = [usual[k], sign];
  });
  const reads = (order) => order.every((sign, i) => !order.some((other, at) => at > i && before(other, sign)));
  const walls = [
    ...heads.map((box) => ({ box, gap: SIGN_TO_HEAD })),
    ...place.ledgers.map(({ l, y, size }) => ({
      box: { l: l - WEIGHTS.ledgerOut * size, r: 0, t: y - WEIGHTS.ledger / 2, b: y + WEIGHTS.ledger / 2 },
      gap: SIGN_TO_LEDGER,
    })),
  ];
  if (place.chords.length > 1) {
    // Of two voices, one may have its stem where the signs of the other would stand.
    for (const { event, up, stemX, foot, far } of place.chords) {
      if (event.value === 1) continue;
      const end = up ? far - STEM_LENGTH - 1 : far + STEM_LENGTH + 1;
      walls.push({ box: { l: stemX - STEM / 2, r: 0, t: Math.min(foot, end), b: Math.max(foot, end) }, gap: SIGN_TO_SIGN });
    }
  }
  for (const chord of place.chords) {
    // The stroke through a grace note begins left of a stem that goes down.
    if (chord.size < 1 && !chord.beam && !chord.up) walls.push({ box: slashBox(slashOf(chord)), gap: SIGN_TO_LEDGER });
  }
  let best = null;
  for (const order of usual.length < 5 ? orders(usual) : [usual]) {
    if (!reads(order)) continue;
    const stood = [];
    let width = 0;
    let sum = 0;
    for (const sign of order) {
      let x = Infinity;
      for (const band of boxesOf(sign.name, 0, sign.y, sign.size)) {
        for (const { box, gap } of walls) if (levels(band, box, 0.05)) x = Math.min(x, box.l - gap - band.r);
        for (const other of stood) {
          for (const box of other.boxes) if (levels(band, box, 0.12)) x = Math.min(x, box.l - SIGN_TO_SIGN - band.r);
        }
      }
      // Where ledger lines have pushed one sign out, the others of its column go with it.
      const near = stood.map((other) => other.x).filter((column) => column <= x && column > x - 0.4);
      if (near.length) x = Math.max(...near);
      stood.push({ sign, x, boxes: boxesOf(sign.name, x, sign.y, sign.size) });
      width = Math.max(width, -x);
      sum -= x;
    }
    // Few columns read better than the last tenth of a space: signs an octave apart stand one over the other.
    const cost = new Set(stood.map(({ x }) => Math.round(x * 10))).size + width + sum / 10;
    if (!best || cost < best.cost - 1e-6) best = { cost, stood };
  }
  for (const { sign, x, boxes } of best.stood) {
    place.inks.push(glyph('sign', sign.name, x, sign.y, sign.size, sign.event, sign.note.midi));
    for (const box of boxes) take(place, 'sign', box);
  }
}

// Every order of a short list, its own first.
function orders(list) {
  if (list.length < 2) return [list];
  return list.flatMap((first, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [first, ...rest]));
}

// Dots stand in the spaces, in one column right of all heads: a note on a line has its dot in the space above, or below
// when that is taken, and in the lower of two voices.
function addDots(place, heads, alone) {
  const dotted = place.chords.filter(({ event }) => event.dots > 0);
  if (!dotted.length) return;
  const taken = new Set();
  const dots = [];
  const put = (chord, note, y) => {
    if (!taken.has(y)) dots.push({ chord, note, y });
    taken.add(y);
  };
  for (const chord of dotted) for (const { note, y } of chord.notes) if (y % 1 !== 0) put(chord, note, y);
  for (const chord of dotted) {
    const first = !alone && !chord.up ? 0.5 : -0.5;
    for (const { note, y } of [...chord.notes].reverse()) {
      if (y % 1 !== 0) continue;
      if (!taken.has(y + first)) put(chord, note, y + first);
      else if (!taken.has(y - first)) put(chord, note, y - first);
    }
  }
  let x = Math.max(...heads.map(({ r }) => r)) + DOT_TO_HEAD;
  // A flag may hang where the dot belongs. A stem half a space longer lifts it off, or else the dot goes behind it.
  const half = DOT_WIDTH / 2;
  const wide = DOT_WIDTH + (Math.max(...dotted.map(({ event }) => event.dots)) - 1) * (DOT_WIDTH + DOT_TO_DOT);
  const clash = (chord) => {
    const flag = flagBoxes(chord);
    return dots.some(({ y }) => flag.some((box) => meet(box, { l: x, r: x + wide, t: y - half, b: y + half }, 0.15)));
  };
  for (const chord of place.chords) {
    if (!chord.flags || chord.beam || !chord.up || !clash(chord)) continue;
    const { tip } = chord;
    chord.tip = tip - 0.5;
    if (!clash(chord)) continue;
    chord.tip = tip;
    x = Math.max(...flagBoxes(chord).map(({ r }) => r)) + 0.2;
  }
  for (const { chord, note, y } of dots) {
    for (let i = 0; i < chord.event.dots; i++) {
      const left = x + i * (DOT_WIDTH + DOT_TO_DOT) * chord.size;
      place.inks.push(glyph('dot', 'augmentationDot', left, y, chord.size, chord.event, note.midi));
      take(place, 'dot', boxOf('augmentationDot', left, y, chord.size));
      chord.right = Math.max(chord.right, left + DOT_WIDTH * chord.size);
    }
  }
}

// What is struck short has a dot at the head its stem starts from, on the side away from that. Between two voices there is no room
// for it: there it stands on the outer side, which is that of the stem, at the end of it.
function addStaccato({ event, place, up, far, stemX, stem }, alone) {
  const down = alone ? up : !up;
  const x = (alone ? 0 : stemX) - DOT_WIDTH / 2;
  const from = alone ? far : down ? stem.b : stem.t;
  const y = offLines(from + (down ? 1 : -1) * (alone ? STACCATO_TO_HEAD : STACCATO_TO_STEM), down);
  place.inks.push(glyph('staccato', 'augmentationDot', x, y, 1, event));
  take(place, 'staccato', boxOf('augmentationDot', x, y));
}

// The first height from y on, downward or upward, that is on no line: the middle of a space, in the staff and where ledger lines lead
// to it, and any height once the staff is behind.
function offLines(y, down) {
  const way = down ? 1 : -1;
  const past = way * (y - MIDDLE);
  const halfStaff = BOTTOM - MIDDLE;
  return past >= halfStaff + 0.5 ? y : MIDDLE + way * (Math.ceil(past - 0.5) + 0.5);
}

// Where the flag of a chord hangs: its glyph's origin.
function flagOf({ up, flags, stemX, tip, size }) {
  const name = `${FLAGS[flags]}${up ? 'Up' : 'Down'}`;
  const [, y] = GLYPHS[name][up ? 'stemUp' : 'stemDown'];
  return { name, x: stemX - STEM / 2, y: tip - (y * size) / UNITS };
}
function flagBoxes(chord) {
  const { name, x, y } = flagOf(chord);
  return boxesOf(name, x, y, chord.size);
}

const ROLL_SWING = 0.17; // how far the middle of the wavy line goes to either side
const ROLL_NIB = [0.27, 0.07]; // the pen that draws it: broad, held a little askew

// The line that rolls what is struck at one place, left of everything it has to be clear of.
function addRoll(place) {
  const rolled = place.chords.filter(({ event }) => event.rolled);
  const heights = rolled.flatMap(({ notes }) => notes.map(({ y }) => y));
  if (heights.length < 2) return;
  const t = Math.min(...heights) - 0.55;
  const b = Math.max(...heights) + 0.55;
  let r = Infinity;
  for (const box of place.boxes) if (levels(box, { t, b }, 0.1)) r = Math.min(r, box.l - 0.25);
  for (const { l, y, size } of place.ledgers) if (y < b && y > t) r = Math.min(r, l - WEIGHTS.ledgerOut * size - 0.15);
  const half = ROLL_SWING + ROLL_NIB[0] / 2;
  const box = take(place, 'roll', { l: r - 2 * half, r, t, b });
  place.roll = { x: r - half, t, b, event: rolled[0].event, box };
}

// A wavy line downward from x, t: the path of the pen, down along its right edge and back along its left one.
function wave(x, t, b) {
  const [wide, high] = ROLL_NIB.map((size) => size / 2);
  const count = 2 * Math.max(2, Math.round(b - t)); // half waves
  const long = (b - t - 2 * high) / count;
  const turn = (i) => [x + (i % 2 ? 1 : -1) * ROLL_SWING, t + high + i * long];
  const down = [];
  const up = [];
  for (let i = 0; i < count; i++) {
    const [[x1, y1], [x2, y2]] = [turn(i), turn(i + 1)];
    const pull = 0.38 * long;
    down.push(`C${point(x1 + wide, y1 + pull - high)} ${point(x2 + wide, y2 - pull - high)} ${point(x2 + wide, y2 - high)}`);
    up.unshift(`C${point(x2 - wide, y2 - pull + high)} ${point(x1 - wide, y1 + pull + high)} ${point(x1 - wide, y1 + high)}`);
  }
  const [end, bottom] = turn(count);
  return `M${point(turn(0)[0] + wide, t)}${down.join('')}L${point(end - wide, bottom + high)}${up.join('')}Z`;
}

const SLASH = 0.11; // the weight of the stroke through a grace note

// The stem of a chord and the flag on it. With a beam its end is not known yet: fitBeam sets it, and it is drawn with the beam.
function addStem(chord) {
  const { event, place, stemX, foot, tip, beam, flags, size } = chord;
  if (event.value === 1) return;
  const box = { l: stemX - STEM / 2, r: stemX + STEM / 2, t: Math.min(foot, tip), b: Math.max(foot, tip) };
  take(place, 'stem', box);
  chord.stem = box;
  if (beam && event.grace) box.above = ABOVE_SMALL_BEAM;
  if (beam) return;
  place.inks.push(line('stem', stemX, foot, stemX, tip, STEM * (size < 1 ? 0.8 : 1), event));
  if (!flags) return;
  const { name, x, y } = flagOf(chord);
  place.inks.push(glyph('flag', name, x, y, size, event));
  for (const box of flagBoxes(chord)) take(place, 'flag', box);
  if (size < 1) {
    const slash = slashOf(chord);
    place.inks.push(line('flag', slash.x1, slash.y1, slash.x2, slash.y2, SLASH, event));
    take(place, 'flag', slashBox(slash));
  }
}

// The stroke that says: as short as can be, before the note. It rises through a stem that goes up and falls through one that goes down.
function slashOf({ up, stemX, tip }) {
  const inward = up ? 1 : -1;
  return { x1: stemX - 0.55, y1: tip + inward * 1.25, x2: stemX + 0.8, y2: tip + inward * 0.35 };
}
const slashBox = ({ x1, y1, x2, y2 }) => ({
  l: x1 - SLASH / 2,
  r: x2 + SLASH / 2,
  t: Math.min(y1, y2) - SLASH / 2,
  b: Math.max(y1, y2) + SLASH / 2,
});

// ------------------------------------------------------------------------------------- beams

/**
 * The height of a beam: y1 and y2 are the middle of the outermost beam at the first stem and at the last.
 *
 * Worked out in heights that grow the way the stems go (v), so that both ways are one. The beam follows the notes, but
 * never as steeply as they go; it is level when the ends are, or when a note between them sticks out beyond both. It
 * then goes out until every stem is long enough and everything else at the `places` under it is clear: signs, grace notes, in
 * two voices the heads of the other one and rests of its own (`rests`); a single voice moves its rests instead.
 */
function fitBeam(beam, natural, places, rests) {
  const { chords, up, size } = beam;
  const { grace } = chords[0].event;
  const out = up ? -1 : 1;
  const first = natural.get(chords[0].place) + chords[0].stemX;
  const span = natural.get(chords[chords.length - 1].place) + chords[chords.length - 1].stemX - first;
  const along = chords.map((chord) => (natural.get(chord.place) + chord.stemX - first) / span);
  const heads = chords.map(({ near }) => out * near);
  const rise = slantOf(heads, span) * size;

  beam.pieces = beamPieces(beam);
  // How many beams there are over what stands from l to r, counted from the first stem.
  const beamsOver = (beam.over = (l, r) => {
    let count = 1;
    for (const { from, to, level, left } of beam.pieces) {
      const stub = from === to ? HEAD_WIDTH * size + 0.5 : 0;
      if (along[from] * span - (left ? stub : 0) < r && along[to] * span + (left ? 0 : stub) > l) count = Math.max(count, level + 1);
    }
    return count;
  });

  const least = (flags) => Math.max(BEAMED_LEAST - BEAM / 2, BEAM_CLEAR + (flags - 1) * BEAM_PITCH + BEAM / 2);
  // The note next to the beam decides how far out it is. When the others already have long stems for its sake, it may
  // have a shorter one.
  const outermost = Math.max(...heads.map((v, i) => v - rise * along[i]));
  const spare = heads.reduce((sum, v, i) => sum + outermost - (v - rise * along[i]), 0) / heads.length;
  const away = Math.max(0, Math.min(...heads.map((v) => v - out * MIDDLE))); // the whole group lies on the side the stems go to
  const wanted = BEAMED - Math.min(0.5, spare * 0.35 + away * 0.15);
  const steep = rise / span;
  const aslant = Math.max(0, ((up ? steep : -steep) * HEAD_WIDTH) / 2); // the head stands beside its stem, where the beam may be nearer
  let v = -Infinity;
  // So far out that the beams are clear of a box of the place. `note`: the place of the note that it goes with.
  const clear = (box, place, white, note = place) => {
    const l = natural.get(place) + box.l - first;
    const r = natural.get(place) + box.r - first;
    if (r < 0 || l > span) return;
    const inner = ((beamsOver(l, r) - 1) * BEAM_PITCH + BEAM / 2) * size;
    // In a wider bar it keeps its distance from the note, which is a smaller part of the beam then.
    const at = natural.get(note) - first;
    const height = Math.min(...[l, r, (l + at) / 2, (r + at) / 2].map((x) => steep * Math.min(span, Math.max(0, x))));
    v = Math.max(v, (up ? -box.t : box.b) + white + inner - height);
  };
  chords.forEach((chord, i) => {
    const slope = rise * along[i];
    v = Math.max(v, heads[i] + Math.max(wanted, least(chord.flags) + aslant) * size - slope);
    if (!grace) v = Math.max(v, out * MIDDLE - 0.25 - slope); // from ledger lines the stems come back to the middle of the staff
    for (const box of chord.place.boxes) {
      if (box.kind === 'sign' && i > 0) clear(box, chord.place, 0.22);
      if (box.kind !== 'head' || box.chord !== chord) continue;
      // Of two notes a step apart one stands on the other side of the stem, where there may be more beams.
      if (up ? box.r > chord.stemX + STEM : box.l < chord.stemX - STEM) clear(box, chord.place, 0.52);
    }
  });
  // What else stands under the beam. With grace notes it is nothing: the note that they share their time with comes after them.
  const [start, end] = [chords[0].event.at, chords[chords.length - 1].event.at];
  const under = grace ? [] : places.filter(({ at }) => at >= start && at <= end);
  for (const place of under) {
    if (place.grace) continue;
    for (const box of place.boxes) {
      if (box.kind === 'sign' && place !== chords[0].place) clear(box, place, 0.22);
      else if (box.kind === 'head' && !chords.includes(box.chord)) clear(box, place, 0.55);
    }
  }
  for (const rest of rests) if (rest.voice === beam.voice && isUnder(rest, beam)) clear(boxOf(rest.name, rest.x, rest.y), rest.place, 0.25);
  // Grace notes in the middle of the group have their stems and flags under the beam too, unless they lie beyond it.
  for (const place of under) {
    if (!place.grace || place.at === start) continue;
    const edge = settle(v, rise, out) + steep * (natural.get(place) - first) + BEAM / 2 + 0.35;
    const boxes = place.boxes.filter(({ kind }) => kind !== 'ledger');
    if (boxes.every((box) => (up ? -box.b : box.t) > edge)) continue;
    const note = places.find((other) => other.at === place.at && !other.grace) ?? place;
    for (const box of boxes) clear(box, place, box.kind === 'head' ? 0.35 : 0.25, note);
  }
  if (size === 1) v = settle(v, rise, out);
  beam.y1 = out * v;
  beam.y2 = out * (v + rise);
  chords.forEach((chord, i) => {
    chord.tip = out * (v + rise * along[i]);
    const end = chord.tip + (out * BEAM * size) / 2; // the edge of the beam
    chord.stem.t = Math.min(chord.foot, end);
    chord.stem.b = Math.max(chord.foot, end);
  });
}

// How much farther out the beam is at its end than at its beginning, from the heights of the heads next to it.
function slantOf(heads, span) {
  const first = heads[0];
  const last = heads[heads.length - 1];
  const inner = Math.max(-Infinity, ...heads.slice(1, -1));
  const outer = Math.max(first, last);
  if (first === last || inner > outer) return 0;
  const steps = Math.round(Math.abs(last - first) * 2);
  let rise = [0, 0.25, 0.5, 0.75, 1, 1][steps] ?? 1.25;
  if (inner === outer) {
    // C E C E is a pattern and stays level; C D E E goes up.
    const even = heads.every((v, i) => i === 0 || (last > first ? v >= heads[i - 1] : v <= heads[i - 1]));
    if (!even) return 0;
    rise = Math.min(rise, 0.5);
  }
  rise = Math.min(rise, Math.floor(span * 0.2 * 4) / 4);
  return last > first ? rise : -rise;
}

// A beam sits on a staff line, hangs from it or lies across it, never in the middle of a space, where it would leave
// slivers of white on both sides. It goes farther out for that, by half a space at most.
function settle(v, rise, out) {
  const bad = (y) => y > -0.6 && y < BOTTOM + 0.6 && Math.abs((((y % 1) + 1) % 1) - 0.5) < 0.1;
  const from = Math.ceil(v * 4 - 0.01) / 4;
  for (let more = 0; more < 1; more += 0.25) if (!bad(out * (from + more)) && !bad(out * (from + more + rise))) return from + more;
  return from;
}

// Which beams go from each stem to the next: { from, to, level, left } with from === to for a piece that goes nowhere,
// which points back when `left` is true.
function beamPieces({ chords, den }) {
  const pieces = [];
  const flags = chords.map((chord) => chord.flags);
  for (let level = 0; level < Math.max(...flags); level++) {
    const joined = (i) => Math.min(flags[i] ?? 0, flags[i + 1] ?? 0) > level && !(level > 0 && parted(chords, i, den));
    chords.forEach((chord, i) => {
      if (chord.flags <= level) return;
      if (joined(i)) pieces.push({ from: i, to: i + 1, level, left: false });
      else if (!joined(i - 1)) pieces.push({ from: i, to: i, level, left: pointsBack(chords, i) });
    });
  }
  return pieces;
}

// Where a group is divided for the eye after its note i, one beam goes on and the others stop: between two tuplets, 32nds at
// the eighth, longer groups at the quarter where that is a beat. The six sixteenths of a dotted quarter stay together, and
// no note is cut off alone.
function parted(chords, i, den) {
  const { event } = chords[i];
  const next = chords[i + 1].event;
  if (event.grace) return false; // all of them stand at one time
  if (event.tuplet || next.tuplet) return event.tuplet?.id !== next.tuplet?.id;
  if (!(chords[i - 1]?.flags > 1 && chords[i + 2]?.flags > 1)) return false;
  return Math.max(event.value, next.value) > 16 ? den < 16 && next.at % 12 === 0 : den < 8 && next.at % 24 === 0;
}

// A piece of beam that belongs to one note points to where the note belongs: into the beat it is part of.
function pointsBack(chords, i) {
  if (i === 0) return false;
  if (i === chords.length - 1) return true;
  const { at, value } = chords[i].event;
  return Math.round(at / (96 / value)) % 2 === 1;
}

// ------------------------------------------------------------------------------------- rests

// A rest stands in the middle of the staff; with two voices over or under it, on the side of its own voice (`away`). That is its
// `home`, and y where it is once it has given way to other things.
function restOf(event, voice, alone) {
  const name = RESTS[event.value] ?? RESTS[4];
  const [l, , r] = GLYPHS[name].box;
  const away = alone ? 0 : voice.stems === 'down' ? 1 : -1;
  const home = (event.value === 1 ? 1 : MIDDLE) + away;
  return { event, voice, name, away, x: -(l + r) / 2 / UNITS, home, y: home, place: null, box: null };
}

// Rests that follow one another stay at one height. `move` takes each out of the way of other things, and the one that has to go
// farthest takes the others along.
function moveTogether(rests, move) {
  for (let tries = 0; tries < 12; tries++) {
    rests.forEach(move);
    const ways = rests.map(({ y, home }) => y - home);
    const far = ways.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a));
    for (const rest of rests) rest.y = rest.home + far;
    if (ways.every((way) => way === far)) return;
  }
}

// A rest goes on to the side of its voice until it is clear of the other one.
function stepBack(rest) {
  const { name, x, away, place } = rest;
  const others = place.boxes.filter((box) => box.kind !== 'ledger' && box !== rest.box);
  for (let tries = 0; tries < 12 && others.some((other) => meet(boxOf(name, x, rest.y), other, 0.25)); tries++) rest.y += away;
}

const isUnder = ({ event }, { chords }) => event.at > chords[0].event.at && event.at < chords[chords.length - 1].event.at;

// Under a beam it moves away from the beam; from one of the other voice it goes on to its own side. Where the beam has been fitted
// to this very rest, it is just as far away as it has to be, and a rounding must not make the rest move after all.
function keepOffBeams(rest, beams, natural) {
  const { voice, name, x, away, place } = rest;
  const [l, , r] = GLYPHS[name].box;
  const hair = 0.02;
  for (const beam of beams) {
    if (!isUnder(rest, beam)) continue;
    const { chords, up, y1, y2 } = beam;
    const first = chords[0];
    const last = chords[chords.length - 1];
    const from = natural.get(first.place) + first.stemX;
    const span = natural.get(last.place) + last.stemX - from;
    const steep = (y2 - y1) / span;
    const ends = [l / UNITS + hair, r / UNITS - hair].map((edge) => Math.min(span, Math.max(0, natural.get(place) - from + x + edge)));
    const inward = up ? 1 : -1;
    const outer = -inward * (BEAM / 2 + 0.25);
    const inner = inward * ((beam.over(...ends) - 1) * BEAM_PITCH + BEAM / 2 + 0.25);
    const heights = ends.flatMap((end) => [y1 + steep * end + outer, y1 + steep * end + inner]);
    const taken = { t: Math.min(...heights), b: Math.max(...heights) };
    const way = beam.voice === voice ? inward : away;
    for (let tries = 0; tries < 8 && levels(boxOf(name, x, rest.y), taken, -hair); tries++) rest.y += way;
  }
}

function addRest(rest) {
  const { event, name, x, y, place } = rest;
  const { value } = event;
  const [l, , r] = GLYPHS[name].box;
  place.inks.push(glyph('rest', name, x, y, 1, event));
  Object.assign(rest.box, boxOf(name, x, y));
  if (value <= 2 && (y < 0 || y > BOTTOM)) {
    // It needs a line to hang from or to lie on.
    place.inks.push(line('ledger', x - 0.3, y, x + (r - l) / UNITS + 0.3, y, WEIGHTS.ledger, event));
    take(place, 'ledger', { l: x - 0.3, r: x + (r - l) / UNITS + 0.3, t: y - 0.1, b: y + 0.1 });
  }
  for (let i = 0; i < event.dots; i++) {
    const left = x + r / UNITS + 0.25 + i * (DOT_WIDTH + DOT_TO_DOT);
    const dotY = y - (value === 1 ? -0.5 : 0.5);
    place.inks.push(glyph('dot', 'augmentationDot', left, dotY, 1, event));
    take(place, 'dot', boxOf('augmentationDot', left, dotY));
  }
}

// ------------------------------------------------------------------------------------- ties

const TIE_FROM_HEAD = 0.64; // from the middle of the head to the end of a tie over or under it
const TIE_OVER_DOT = 0.3; // so much farther out it begins where the dot of its note stands in its way, half a space beyond the head
const TIE_HIGHEST = 0.85; // the bow, at most
const TIE_HALF = 0.52; // the bow where it crosses the bar line: the same on both sides

/**
 * The ties of a staff: { from, to, note, y, up, bound } with `from` and `to` chords or null, where the tie comes from the bar
 * before or goes on into the next. It bends away from the stem, in two voices to the side of the voice (`bound`) unless only
 * the other side is free of heads that are struck meanwhile; in a chord the upper ones bend up and the lower ones down.
 */
function tiesOf(chords, alone, start, length) {
  const ties = [];
  const reached = new Set(); // the notes a tie of this bar leads to: a note at its beginning may be tied to a grace note before it
  for (const chord of chords) {
    for (const { note, y } of chord.notes) {
      if (!note.tieTo) continue;
      const end = chord.event.at + chord.event.length;
      let to = null;
      for (const other of chords) {
        if (other.event.at !== end || other.event.grace) continue;
        const goal = other.notes.find((held) => held.note.midi === note.midi && held.note.tieFrom);
        if (!goal) continue;
        to = other;
        reached.add(goal.note);
        break;
      }
      let up = bendOf(chord, note, y, alone, 'tieTo');
      const between = alone ? [] : chords.filter(({ event }) => event.at > chord.event.at && event.at < end);
      const free = (way) => !between.some((other) => isInWay(other, y, way, isBeside(chord, y, to, y, way)));
      if (!free(up) && free(!up)) up = !up;
      ties.push({ from: chord, to, note, y, up, bound: !alone });
    }
  }
  for (const chord of chords) {
    if (chord.event.at > start) continue;
    for (const { note, y } of chord.notes) {
      if (!note.tieFrom || reached.has(note)) continue;
      ties.push({ from: null, to: chord, note, y, up: bendOf(chord, note, y, alone, 'tieFrom'), bound: !alone });
    }
  }
  return ties;
}

// Whether the tie of a note bends up. That of a grace note keeps clear of its stem always: the flag hangs low there.
function bendOf({ event, notes, up: stemUp }, note, y, alone, which) {
  if (!alone && !event.grace) return stemUp;
  if (notes.length === 1) return !stemUp;
  const tied = notes.filter((other) => other.note[which]);
  if (tied.length === 1) return y === notes[0].y ? false : y === notes[notes.length - 1].y ? true : y < MIDDLE;
  const place = tied.findIndex((other) => other.note === note);
  return 2 * place === tied.length - 1 ? !stemUp : 2 * place > tied.length - 1;
}

// Whether a tie begins and ends beside the heads instead of over or under them: between other heads, or where the flag of the
// chord it comes from hangs. Either chord may be null; the heights are those of the tied note in each.
const isBeside = (from, y1, to, y2, up) => (
  (from !== null && (isInner(from, y1, up) || isAtFlag(from, y1, up))) || (to !== null && isInner(to, y2, up))
);

// Whether a tie from y would run into the flag of its chord.
const isAtFlag = ({ flags, beam, up: stemUp, near }, y, up) => flags > 0 && !beam && stemUp === up && Math.abs(y - near) < 1;

// Which way a tie over a bar line bends, told from its two halves: the way it began, unless only the bar it goes to has two voices.
// But not through a flag: that of a stem that goes up hangs right beside the head, where the tie begins.
const bendsUp = (first, second) => (
  second.bound && !first.bound && !(second.up && isAtFlag(first.from, first.y, true)) ? second : first
).up;

// Whether a tie over or under a head at y begins where a dot stands: that of a note on a line is half a space above it, or below.
const isAtDot = ({ place }, y, up) => {
  const beyond = y + (up ? -0.5 : 0.5);
  return place.boxes.some(({ kind, t, b }) => kind === 'dot' && t < beyond && b > beyond);
};

// Whether other heads stand where a tie from y would bend to: of the chord itself, or of another voice close by.
function isInner(chord, y, up) {
  return chord.place.chords.some((other) => other.notes.some((head) => {
    const beyond = up ? y - head.y : head.y - y;
    return beyond > 0 && (other === chord || beyond < 2);
  }));
}

// Whether a tie may bend up (or down): the bar on the other side of its line may have half a one bend the other way.
const mayBend = ({ from, to, up }, way) => !from || !to || up === way;

// How far from the middle of its head a tie goes. It may be 0.3 farther out than usual: to keep off a staff line, or over the dot of a
// note on a line, but never for both.
const tieReach = ({ from, to }) => TIE_FROM_HEAD + (from && to ? TIE_HIGHEST : TIE_HALF) + 0.3 + WEIGHTS.tieMiddle / 2;

// Whether a chord that is struck while a note goes on has a head where the tie of that note, from y, passes.
function isInWay({ notes }, y, up, beside) {
  return notes.some((head) => {
    const beyond = up ? y - head.y : head.y - y;
    return beyond > (beside ? -0.6 : 0) && beyond < 2;
  });
}

// ------------------------------------------------------------------------------------- tuplets, 8va, reach

const TUPLET_SIZE = 0.9;
const OCTAVE_SIZE = 0.8;
const OCTAVE_LETTERS = 1.852 * OCTAVE_SIZE; // how high the letters 8va are
const DASH = 0.65; // of the broken line of an 8va
const DASHES = 1.05; // from one dash to the next, about

// The number over or under a tuplet: at its beam or, when no beam holds it together from its first note to its last, in a
// bracket.
function layTuplet({ num, voice, events }, chords, places, alone) {
  const own = chords.filter(({ event }) => events.includes(event));
  const first = own[0];
  const last = own[own.length - 1];
  const beam = first !== last && first.beam === last.beam ? first.beam : null;
  // Where the beam goes on beyond it, the inner beams show where it begins and ends.
  const plain = beam !== null && (beam.chords.length === own.length || own.every(({ flags }) => flags > 1));
  const whole = plain && first.event === events[0] && last.event === events[events.length - 1];
  const ups = own.filter(({ up }) => up).length;
  const up = whole ? beam.up : alone ? 2 * ups >= own.length : voice.stems !== 'down';
  const out = up ? -1 : 1;
  const there = places.filter(({ at, grace }) => !grace && events.some((event) => event.at === at));
  let edge = up ? 0.4 : BOTTOM - 0.4;
  if (whole) {
    // Over the middle of the beam, or farther out where it is only a part of it and may stand over the high end.
    const rise = Math.abs(beam.y2 - beam.y1);
    edge = (beam.y1 + beam.y2) / 2 + out * (BEAM / 2 + rise * (beam.chords.length === own.length ? 0.16 : 0.5));
  }
  for (const { boxes } of there) {
    for (const { kind, t, b } of boxes) {
      if (whole && kind !== 'staccato') continue; // the dots of two voices stand at their beams too
      edge = up ? Math.min(edge, t) : Math.max(edge, b);
    }
  }
  const height = (375 / UNITS) * TUPLET_SIZE;
  const y = edge + out * (whole ? 0.3 : 0.35) + (up ? 0 : height); // the figures stand on it
  return { up, whole, first, last, name: String(num), y, height, places: there, events, box: { t: y - height, b: y + 0.05 } };
}

// How far up and down all of that goes.
function inkOf({ places, beams, ties, tuplets, barRests }) {
  let { top, bottom } = LINES;
  const take = (t, b) => {
    top = Math.min(top, t);
    bottom = Math.max(bottom, b);
  };
  for (const { boxes } of places) for (const { t, b } of boxes) take(t, b);
  for (const { y1, y2, size } of beams) {
    const beyond = (BEAM / 2) * size + Math.abs(y2 - y1) * STEM; // it goes on to the outer edges of its stems
    take(Math.min(y1, y2) - beyond, Math.max(y1, y2) + beyond);
  }
  for (const tie of ties) {
    const { y } = tie;
    const far = tieReach(tie);
    take(mayBend(tie, true) ? y - far : y, mayBend(tie, false) ? y + far : y);
  }
  for (const { box } of tuplets) take(box.t, box.b);
  for (const { name, y } of barRests) take(boxOf(name, 0, y).t, boxOf(name, 0, y).b);
  return { top, bottom };
}

// ------------------------------------------------------------------------------------- the numbers of the fingers

const FIGURES = [1, 2, 3, 4, 5].map((finger) => `fingering${finger}`);
const FIGURE = Math.min(...FIGURES.map(heightOf)); // the lowest of them: in most notes they come as large as they are wanted,
const FIGURE_WIDEST = Math.max(...FIGURES.map(widthOf)); // and the widest
const FINGER_CLEAR = 0.3; // from a number to what it stands over
const FINGER_BESIDE = 0.12; // and to what it stands beside
const FINGER_TO_FINGER = 0.22; // from one number of a chord to the next
const TIE_AT_HEAD = 1; // from the middle of a head to the outer edge of its tie where that is still over the head
const TIE_RISES = 0.75; // and how far to the side it is over it: as far as its number goes

const numbered = new WeakMap(); // Fingers -> measure -> { R, L }: what layNumbers made of its staves in the narrowest bar

// The numbers of a staff where its notes stand as close as they ever may: nowhere do they reach farther, and as they stand there they
// are clear of everything in a wider bar too.
function numbersOf(measure, hand, fingers) {
  let measures = numbered.get(fingers);
  if (!measures) numbered.set(fingers, (measures = new WeakMap()));
  let staves = measures.get(measure);
  if (!staves) measures.set(measure, (staves = {}));
  if (!staves[hand]) {
    const layout = staffOf(measure, hand);
    const xs = [];
    layout.places.forEach((place, i, all) => xs.push(i ? xs[i - 1] + rod(all[i - 1], place, TIGHT) : 0));
    staves[hand] = layNumbers(layout, hand === 'R', fingers, xs);
    if (layout.octave) staves[hand].octave = beyond(staves[hand].reach, layout.octave.up);
  }
  return staves[hand];
}

/**
 * The numbers of a staff, over it or under it (`up`), where its places stand at `xs`: { at, reach }, how far the staff reaches with them
 * and for every place { inks, boxes, pushed }, whose x are from that.
 *
 * A number stands over the middle of its head, outside of everything at its place, and as near to the staff as that allows. If something
 * at the places beside it would touch it, it goes on until it is clear of that: then it is `pushed`. Those of a chord stand one over the
 * other in the order of its keys. Only those that are pushed in the `narrowest` bar can stand elsewhere in a wider one.
 */
function layNumbers(layout, up, { of, high }, xs, narrowest = null) {
  const size = high / FIGURE;
  const at = layout.places.map((_, i) => (narrowest && !narrowest.at[i].pushed ? narrowest.at[i] : { inks: [], boxes: [], pushed: false }));
  layout.places.forEach((place, i) => {
    if (narrowest && at[i] === narrowest.at[i]) return;
    const heads = numberedHeads(place, up, of);
    if (!heads.length) return;
    const own = at[i];
    const half = (FIGURE_WIDEST / 2) * size + FINGER_BESIDE;
    const across = { l: Math.min(...heads.map(({ x }) => x)) - half, r: Math.max(...heads.map(({ x }) => x)) + half };
    const walls = wallsAt(i, layout, xs, at, up, across);
    let last = -Infinity; // where the number before it ends
    for (const { event, note, x, finger } of heads) {
      const name = `fingering${finger}`;
      const [l, t, r, b] = GLYPHS[name].box.map((value) => (value / UNITS) * size);
      const nearest = outsideOf(walls.inside, x, r - l, last + FINGER_TO_FINGER);
      const from = clearOf(walls.beside, x, r - l, b - t, nearest);
      last = from + b - t;
      const ink = glyph('finger', name, x - (l + r) / 2, up ? -from - b : from - t, size, event, note.midi);
      own.inks.push(ink);
      own.boxes.push(boxOf(name, ink.x, ink.y, size));
      own.pushed ||= from > nearest;
    }
  });
  let { top, bottom } = layout.reach;
  for (const { boxes } of at) {
    for (const { t, b } of boxes) [top, bottom] = [Math.min(top, t), Math.max(bottom, b)];
  }
  return { at, reach: { top, bottom } };
}

// The heads of a place that have a number, from the staff outward. What is tied to a note before it is not struck again.
function numberedHeads({ chords }, up, of) {
  const heads = [];
  for (const { event, notes, wide } of chords) {
    if (event.step < 0) continue;
    for (const { note, x } of notes) {
      const finger = note.tieFrom ? 0 : of(event.step, note.midi);
      if (finger > 0) heads.push({ event, note, x: x + wide / 2, finger });
    }
  }
  return heads.sort((a, b) => (up ? a.note.midi - b.note.midi : b.note.midi - a.note.midi));
}

// Whether a wall stands where a number as wide as this has its middle at `x`.
const isAt = ({ l, r }, x, wide) => l < x + wide / 2 + FINGER_BESIDE && r > x - wide / 2 - FINGER_BESIDE;

// Where a number over `x` begins, outward from `least` on, outside of these walls,
function outsideOf(walls, x, wide, least) {
  let from = least;
  for (const wall of walls) if (isAt(wall, x, wide)) from = Math.max(from, wall.to + FINGER_CLEAR);
  return from;
}

// and where clear of those beside it.
function clearOf(walls, x, wide, high, least) {
  let from = least;
  for (const wall of walls) {
    if (isAt(wall, x, wide) && wall.from < from + high + FINGER_CLEAR && wall.to > from - FINGER_CLEAR) from = wall.to + FINGER_CLEAR;
  }
  return from;
}

/**
 * What the numbers of a place keep off: { inside, beside }, walls { l, r, from, to } whose x is from the middle of its heads and whose
 * heights grow outward, so that over the staff and under it are one. Those beside it come from the staff outward, and are those alone that
 * stand in the way of a number somewhere `across`.
 */
function wallsAt(i, layout, xs, at, up, across) {
  const { places, barRests } = layout;
  const inside = [wallOf({ l: -Infinity, r: Infinity, t: LINES.top, b: LINES.bottom }, up)];
  // The thumb's has room beside a stem and the others have not: they all go beyond it.
  for (const box of places[i].boxes) inside.push(wallOf(box.kind === 'stem' || box.kind === 'flag' ? acrossAll(box) : box, up));
  const beside = barRests.map(({ name, y }) => wallOf(acrossAll(boxOf(name, 0, y)), up));
  for (let k = Math.max(0, i - 3); k < Math.min(places.length, i + 4); k++) {
    if (k === i) continue;
    const dx = xs[k] - xs[i];
    // In a wider bar it is farther away: what ends short of the number now may pass over it there, and what is past it may not.
    const add = ({ l, t, r, b }, more) => {
      const isNear = k < i ? dx + r + more > across.l : dx + l - more < across.r;
      if (isNear) beside.push(wallOf({ l: k < i ? -Infinity : dx + l - more, t, r: k < i ? dx + r + more : Infinity, b }, up));
    };
    for (const box of places[k].boxes) add(box, box.kind === 'ledger' ? WEIGHTS.ledgerOut - LEDGER_LEAST : 0);
    for (const box of at[k].boxes) add(box, 0);
  }
  beamWalls(i, layout, xs, up, inside, beside);
  tieWalls(i, layout, up, inside, beside);
  tupletWalls(i, layout, xs, up, beside);
  return { inside, beside: beside.sort((a, b) => a.from - b.from) };
}

const acrossAll = ({ t, b }) => ({ l: -Infinity, r: Infinity, t, b });
const wallOf = ({ l, t, r, b }, up) => ({ l, r, from: up ? -b : t, to: up ? -t : b });

function beamWalls(i, { places, beams }, xs, up, inside, beside) {
  const out = up ? -1 : 1;
  const across = { l: -Infinity, r: Infinity };
  for (const { chords, up: stemsUp, y1, y2, size, pieces } of beams) {
    const [first, last] = [chords[0], chords[chords.length - 1]];
    const [begins, ends] = [places.indexOf(first.place), places.indexOf(last.place)];
    if (i < begins || i > ends) continue;
    const heights = [out * y1, out * y2];
    const half = (BEAM / 2) * size;
    const own = chords.find(({ place }) => place === places[i]);
    if (own) {
      // The number stands beside the stem, where the beam may be farther out than there. A stem in the middle is nearer to one end of it
      // in some widths than in others.
      const steep = (y2 - y1) / (xs[ends] + last.stemX - xs[begins] - first.stemX);
      const lean = Math.max(0, out * steep * (stemsUp ? -HEAD_WIDTH : HEAD_WIDTH));
      const play = own === first || own === last ? 0 : 0.15 * Math.abs(y2 - y1);
      inside.push({ ...across, from: -Infinity, to: Math.min(Math.max(...heights), out * own.tip + lean + play) + half });
    } else {
      const inner = Math.max(...pieces.map(({ level }) => level)) * BEAM_PITCH * size;
      beside.push({ ...across, from: Math.min(...heights) - inner - half, to: Math.max(...heights) + half });
    }
  }
}

function tieWalls(i, { places, ties }, up, inside, beside) {
  for (const tie of ties) {
    if (!mayBend(tie, up)) continue;
    const { from, to } = tie;
    const [begins, ends] = [from ? places.indexOf(from.place) : -1, to ? places.indexOf(to.place) : places.length];
    if (i < begins || i > ends) continue;
    const y = up ? -tie.y : tie.y;
    const full = { l: -Infinity, r: Infinity, from: y, to: y + tieReach(tie) };
    if (i !== begins && i !== ends) {
      beside.push(full);
      continue;
    }
    // Over its own head it has only begun to rise, or is nearly down; over one that stands beside that it may be at its highest.
    const chord = i === begins ? from : to;
    const middle = chord.notes.find(({ note }) => note.midi === tie.note.midi).x + chord.wide / 2;
    const low = y + TIE_AT_HEAD + (from && isAtDot(from, tie.y, up) ? TIE_OVER_DOT : 0);
    inside.push({ ...full, to: low }, i === begins ? { ...full, l: middle + TIE_RISES } : { ...full, r: middle - TIE_RISES });
  }
}

function tupletWalls(i, { places, tuplets }, xs, up, beside) {
  for (const { box, whole, first, last, name, places: own } of tuplets) {
    const [begins, ends] = [places.indexOf(own[0]), places.indexOf(own[own.length - 1])];
    if (i < begins || i > ends) continue;
    // The number at a beam stands over the middle of that, a bracket over all of it.
    const middle = (xs[begins] + first.stemX + xs[ends] + last.stemX) / 2 - xs[i];
    const half = whole ? tupletWidth(name) / 2 : Infinity;
    beside.push(wallOf({ ...box, l: middle > 0.5 ? middle - half : -Infinity, r: middle < -0.5 ? middle + half : Infinity }, up));
  }
}

// ------------------------------------------------------------------------------------- the columns of both staves

const spacings = new WeakMap(); // measure -> what columnsOf made of it, by the hands shown and by what changes there

/**
 * The columns of a bar and the room between them: { columns: [{ at, grace, places: { R, L } }], least, liked, gaps, pulls, offs, lead }.
 *
 * Gap i is the room before column i, and the last one that before the bar line. It comes to max(gaps[i], factor x pulls[i]) - offs[i]:
 * the room the note at its left asks for, or what is needed for nothing to touch, less what something small (grace notes, the
 * end of the bar) takes of that room. `bare` is what is left of each where the factor is 0, and `ink` how much of that is no white.
 * `lead` is what the bar writes before its first note, `tail` what it writes behind its last one
 * and `notice` what it writes behind its bar line, { items, width } or null; the x of a tail and of a notice count from the bar line,
 * and `least` and `liked` are for what stands before it.
 */
function columnsOf(measure, hands, { previous = null, next = null, last = false }) {
  const newMetre = previous !== null && measure.newMetre;
  const clefs = next ? hands.filter((hand) => next.staves[hand].clef !== measure.staves[hand].clef) : [];
  const metre = last && next?.newMetre ? [next.num, next.den] : null;
  const key = `${hands.join('')} ${newMetre} ${clefs.map((hand) => hand + next.staves[hand].clef).join('')} ${metre?.join('/')}`;
  let kept = spacings.get(measure);
  if (!kept) spacings.set(measure, (kept = new Map()));
  let spaced = kept.get(key);
  if (!spaced) {
    const ends = [newMetre ? leadOf(measure, hands) : null, clefs.length ? tailOf(next, clefs) : null];
    spaced = spaceOut(measure, hands, ...ends);
    spaced.ink = spaceOut(measure, hands, ...ends, 0).bare;
    spaced.notice = metre ? noticeOf(metre) : null;
    kept.set(key, spaced);
  }
  return spaced;
}

// The new metre at the beginning of a bar, the same on every staff.
function leadOf({ num, den }, hands) {
  const { items, right } = metreAt([num, den], 0.75);
  return { items: Object.fromEntries(hands.map((hand) => [hand, items])), width: round(right + 0.4) };
}

// The metre of the row below behind the last bar line of a row, the same on every staff.
function noticeOf(metre) {
  const { items, right } = metreAt(metre, 0.75);
  return { items, width: round(right + 0.5) };
}

// The clefs of the next bar at the end of this one.
function tailOf({ staves }, hands) {
  const items = {};
  let width = 0;
  for (const hand of hands) {
    const { name, y } = CLEF[staves[hand].clef];
    const x = -0.45 - (GLYPHS[name].box[2] / UNITS) * CHANGE;
    items[hand] = glyph('clef', name, x, y, CHANGE);
    width = Math.max(width, -x);
  }
  return { items, width };
}

// The figures of a metre from x on: one number over the other, both in the middle of what the wider one takes.
function metreAt([num, den], x) {
  const rows = [String(num), String(den)].map((text) => [...text].map((digit) => `timeSig${digit}`));
  const widths = rows.map((row) => row.reduce((sum, name) => sum + widthOf(name), 0.12 * (row.length - 1)));
  const most = Math.max(...widths);
  const items = [];
  rows.forEach((row, i) => {
    let left = x + (most - widths[i]) / 2;
    for (const name of row) {
      items.push(glyph('metre', name, left - GLYPHS[name].box[0] / UNITS, 1 + 2 * i));
      left += widthOf(name) + 0.12;
    }
  });
  return { items, right: x + most };
}

// `white`: how much of the white between things is reckoned with, 0 for what the ink alone takes.
function spaceOut(measure, hands, lead, tail, white = 1) {
  const layouts = hands.map((hand) => staffOf(measure, hand));
  const columns = mergedColumns(hands, layouts);
  if (!columns.length || columns[columns.length - 1].grace) columns.push({ at: measure.start, grace: false, places: {} });
  const count = columns.length;
  const { pulls, still } = pullsOf(measure, hands, columns);

  const gaps = new Array(count + 1).fill(0);
  for (let i = 1; i < count; i++) gaps[i] = columns[i - 1].grace || columns[i].grace ? 0.3 : COLUMN_PITCH;
  const from = lead ? lead.width : 0;
  const share = lead ? 0.75 : 1; // the figures of a metre keep less distance than a bar line
  gaps[0] = from;
  // First what stands side by side.
  const own = hands.map((hand) => columns.flatMap(({ places }, i) => (places[hand] ? [i] : []))); // the columns of each staff
  const before = new Array(count).fill(0); // the room from the bar line to each column, and from it to the next
  const after = new Array(count).fill(0);
  hands.forEach((hand, h) => {
    const behind = tail?.items[hand] ? tail.width + 0.45 : 0;
    let last = -1;
    for (const i of own[h]) {
      const place = columns[i].places[hand];
      for (const { kind, l, r } of place.boxes) {
        before[i] = Math.max(before[i], from + white * share * AFTER_BAR[kind] - l);
        after[i] = Math.max(after[i], (behind || white * BEFORE_BAR[kind]) + r);
      }
      if (last === i - 1 && last >= 0) gaps[i] = Math.max(gaps[i], rod(columns[last].places[hand], place, white));
      last = i;
    }
    for (const { from: tied, to } of layouts[h].ties) {
      if (to) continue;
      const i = columns.findIndex(({ places }) => places[hand] === tied.place);
      after[i] = Math.max(after[i], rightEdge(tied.place) + 1.2);
    }
  });
  gaps[0] = before[0] || from + share * AFTER_BAR.head + HEAD_WIDTH / 2;
  gaps[count] = after[count - 1] || HEAD_WIDTH / 2 + BEFORE_BAR.head;

  // Grace notes stand in the room of the note before them.
  const offs = new Array(count + 1).fill(0);
  offs[count] = END;
  for (let i = 1; i < count; i++) {
    for (let k = i; pulls[i] && columns[k].grace; k++) offs[i] += gaps[k + 1];
  }
  for (let i = 0; i <= count; i++) gaps[i] += offs[i];

  // Then what has other columns between it: the gaps from a to b grow together until there is room.
  const part = (a, b, need) => {
    let wanted = need;
    let sum = 0;
    for (let i = a; i <= b; i++) {
      wanted += offs[i];
      sum += gaps[i];
    }
    if (sum >= wanted) return;
    const factor = factorFor(gaps, pulls, a, b, wanted);
    sum = 0;
    for (let i = a; i <= b; i++) sum += gaps[i] = Math.max(gaps[i], factor * pulls[i]);
    if (sum < wanted - 1e-9) gaps[a] += wanted - sum; // nothing in there gives way: the first gap does
  };
  hands.forEach((hand, h) => {
    own[h].forEach((i, k) => {
      const place = columns[i].places[hand];
      if (i > 0) part(0, i, before[i]);
      for (let j = Math.max(0, k - 3); j < k; j++) {
        const a = own[h][j] + 1;
        const other = columns[a - 1].places[hand];
        let room = 0;
        for (let c = a; c <= i; c++) room += gaps[c] - offs[c];
        // Most things do not reach as far as the next but one.
        if (a < i && other.r - place.l + CLEAR_MOST > room) part(a, i, rod(other, place, white));
      }
      if (i < count - 1) part(i + 1, count, after[i]);
    });
    for (const { from: tied, to, y, up } of layouts[h].ties) {
      if (!tied || !to) continue;
      const a = columns.findIndex(({ places }) => places[hand] === tied.place);
      const b = columns.findIndex(({ places }) => places[hand] === to.place);
      part(a + 1, b, isBeside(tied, y, to, y, up) ? rightEdge(tied.place) + 1.35 - leftEdge(to.place) : 2.3);
    }
  });

  const total = (factor) => gaps.reduce((sum, gap, i) => sum + Math.max(gap, factor * pulls[i]) - offs[i], 0);
  return {
    columns,
    gaps,
    pulls,
    offs,
    bare: gaps.map((gap, i) => gap - offs[i]),
    lead,
    tail,
    least: Math.max(total(FACTOR_LEAST), still ? from + 5 : 0),
    liked: Math.max(total(FACTOR_LIKED) + 0.5, still ? from + 9 : 0),
  };
}

// What each gap gets of the slack: a share of the room of the shortest note that sounds through it, as large as the part of
// that note it takes. So the notes of a triplet stay even when the other hand strikes between them. `still`: nothing in the
// bar is shorter than the bar.
function pullsOf({ start, length, staves }, hands, columns) {
  const count = columns.length;
  const shortest = new Array(count).fill(Infinity);
  let still = true;
  for (const hand of hands) {
    for (const { events } of staves[hand].voices) {
      let i = 0;
      for (const event of events) {
        if (event.grace || event.hidden || event.length >= length - start) continue;
        still = false;
        const end = event.at + event.length;
        while (i < count && columns[i].at < event.at) i++;
        for (let k = i; k < count && columns[k].at < end; k++) shortest[k] = Math.min(shortest[k], event.length);
      }
    }
  }
  const pulls = new Array(count + 1).fill(0);
  let next = length;
  for (let i = count - 1; i >= 0; i--) {
    if (columns[i].grace) continue;
    const units = Math.max(0, next - columns[i].at);
    pulls[i + 1] = shortest[i] <= units || shortest[i] === Infinity ? roomOf(units) : (roomOf(shortest[i]) * units) / shortest[i];
    next = columns[i].at;
  }
  return { pulls, still };
}

// The heads' right edge at a place, dots included, and their left edge.
const rightEdge = (place) => Math.max(...place.boxes.filter(({ kind }) => kind === 'head' || kind === 'dot').map(({ r }) => r));
const leftEdge = (place) => Math.min(...place.boxes.filter(({ kind }) => kind === 'head').map(({ l }) => l));

// The places of the staves side by side: what is struck at one time stands in one column. Grace notes of both hands that
// belong to one step do too; those of a hand without steps are counted back from the note they lead to.
function mergedColumns(hands, layouts) {
  const columns = [];
  const next = hands.map(() => 0); // the first place of each staff that stands in no column yet
  const placeAt = (h, at) => {
    const place = layouts[h].places[next[h]];
    return place && place.at === at ? place : null;
  };
  for (;;) {
    const at = Math.min(...layouts.map(({ places }, h) => (next[h] < places.length ? places[next[h]].at : Infinity)));
    if (at === Infinity) return columns;
    if (hands.some((hand, h) => placeAt(h, at)?.grace)) {
      const lists = hands.map((hand, h) => {
        const list = [];
        for (; placeAt(h, at)?.grace; next[h]++) list.push(placeAt(h, at));
        return list;
      });
      columns.push(...graceColumns(at, hands, lists));
    }
    let main = null;
    hands.forEach((hand, h) => {
      const place = placeAt(h, at);
      if (!place) return;
      main ??= { at, grace: false, places: {} };
      main.places[hand] = place;
      next[h]++;
    });
    if (main) columns.push(main);
  }
}

function graceColumns(at, hands, lists) {
  const columns = [];
  while (lists.some((list) => list.length)) {
    const last = lists.map((list) => list[list.length - 1]);
    const step = Math.max(...last.map((place) => place?.step ?? -1));
    const column = { at, grace: true, places: {} };
    last.forEach((place, h) => {
      if (!place || (place.step >= 0 && place.step !== step)) return;
      column.places[hands[h]] = place;
      lists[h].pop();
    });
    columns.unshift(column);
  }
  return columns;
}

// How far the middle of place `b` has to be behind that of place `a`, before it in the same staff, so that nothing of them
// touches and it is plain what belongs to which; with less `white` than all of it they only do not lie on each other.
function rod(a, b, white = 1) {
  let need = 0;
  if (a.chords.length && b.chords.length) need = HEAD_WIDTH + white * ((a.grace || b.grace ? GRACE_PITCH : HEAD_PITCH) - HEAD_WIDTH);
  for (let i = 0; i < a.boxes.length; i++) {
    const p = a.boxes[i];
    for (let k = 0; k < b.boxes.length; k++) {
      const q = b.boxes[k];
      // A sign may lean over the head before it when that is low enough, but not as far as its middle.
      if (levels(p, q, Math.max(p.above, q.above))) need = Math.max(need, p.r - q.l + white * Math.max(p.clear, q.clear));
      else if (q.kind === 'sign') need = Math.max(need, 0.1 - q.l);
    }
  }
  return need;
}

/**
 * The factor at which the gaps `from` to `to` come to `total` together, each being the factor times its pull or its least
 * where that is more; 0 when the least alone is as much.
 */
function factorFor(gaps, pulls, from, to, total) {
  // The gaps that stay at their least are those in which the factor is not enough. It only falls from round to round, so
  // they only become more.
  let factor = Infinity;
  for (;;) {
    let rest = total;
    let pull = 0;
    for (let i = from; i <= to; i++) {
      if (factor * pulls[i] >= gaps[i]) pull += pulls[i];
      else rest -= gaps[i];
    }
    if (pull <= 0) return 0;
    const next = Math.max(0, rest / pull);
    if (next >= factor) return next;
    factor = next;
  }
}

// Where the columns stand in a given width.
function spread(spaced, width, pickup) {
  const { liked, least, lead } = spaced;
  const left = pickup ? Math.max(0, width - liked) : 0;
  const room = width - left;
  // A little of the slack goes between the bar line and the first note.
  const pad = Math.min(0.5, Math.max(0, (room - least) * 0.06));
  const own = sharedOut(spaced, room - pad);
  const xs = [];
  let x = pad;
  for (const gap of own) xs.push((x += gap));
  const from = lead ? lead.width : 0;
  const squeeze = x > room + 1e-6 ? Math.max(0, room - from) / (x - from) : 1; // more than there is room for
  return { left, xs: xs.slice(0, -1).map((at) => left + from + (at - from) * squeeze) };
}

// The gaps of a bar in the room there is for all of them. Where that is not enough for the white in them, that gives way, and the
// same share of it in every gap: what stands close stays as clear of what is beside it as the others. In less than their ink they are
// what that takes.
function sharedOut({ gaps, pulls, offs, bare, ink }, room) {
  const white = sumOf(bare) - sumOf(ink);
  const share = (room - sumOf(ink)) / white;
  if (share < 1) return ink.map((own, i) => own + Math.max(0, share) * (bare[i] - own));
  const factor = factorFor(gaps, pulls, 0, gaps.length - 1, room + sumOf(offs));
  return gaps.map((gap, i) => Math.max(gap, factor * pulls[i]) - offs[i]);
}

// ------------------------------------------------------------------------------------- drawing

function drawPlaces({ places }, x, items) {
  places.forEach((place, i) => {
    const at = x.get(place);
    if (place.ledgers.length) drawLedgers(places, i, x, items);
    for (const ink of place.inks) items.push(moved(ink, at));
    if (place.roll) items.push(shape('roll', wave(at + place.roll.x, place.roll.t, place.roll.b), place.roll.event));
  });
}

// Ledger lines go a little beyond the head, but less where the next thing is near: two notes side by side must not look
// like one long line.
const LEDGER_SEES = 8; // spaces from a head to a place that is too far away for that, whatever signs stand before it
function drawLedgers(places, i, x, items) {
  const at = x.get(places[i]);
  for (const { l, r, y, size, event } of places[i].ledgers) {
    const box = { t: y - WEIGHTS.ledger / 2, b: y + WEIGHTS.ledger / 2 };
    const out = (side) => {
      const edge = side > 0 ? r : l;
      let room = WEIGHTS.ledgerOut * size;
      for (let k = i + side; places[k] && Math.abs(k - i) < 4; k += side) {
        const dx = x.get(places[k]) - at - edge;
        if (side * dx > LEDGER_SEES) break;
        for (const near of places[k].boxes) {
          if (!levels(near, box, 0.05)) continue;
          // The box of a ledger line is as long as the line is at least.
          const white = side * (dx + (side > 0 ? near.l : near.r));
          room = Math.min(room, near.kind === 'ledger' ? (white + LEDGER_LEAST - 0.24) / 2 : white - 0.22);
        }
      }
      return Math.max(LEDGER_LEAST * size, room);
    };
    items.push(line('ledger', at + l - out(-1), y, at + r + out(1), y, WEIGHTS.ledger, event));
  }
}

function drawBeams(layout, x, items) {
  for (const beam of layout.beams) {
    const { chords, up, y1, y2, size } = beam;
    const stems = chords.map((chord) => x.get(chord.place) + chord.stemX);
    const last = stems.length - 1;
    const slope = (y2 - y1) / (stems[last] - stems[0] || 1);
    const height = (at) => y1 + (at - stems[0]) * slope;
    const thick = STEM * (size < 1 ? 0.8 : 1);
    chords.forEach(({ foot, event }, i) => items.push(line('stem', stems[i], foot, stems[i], height(stems[i]), thick, event)));
    for (const { from, to, level, left } of beam.pieces) {
      let a = stems[from] - STEM / 2;
      let b = stems[to] + STEM / 2;
      if (from === to) {
        // As long as a head is wide, but not much more than half way to the next stem.
        const gap = Math.abs(stems[left ? from - 1 : from + 1] - stems[from]);
        let long = Math.min(HEAD_WIDTH * size, gap * 0.55);
        if (up !== left) long = Math.min(long, Math.max(0.6 * size, gap - (HEAD_WIDTH + 0.1) * size)); // nor over the next head
        if (left) a = stems[from] - long;
        else b = stems[from] + long;
      }
      const inward = (up ? 1 : -1) * level * BEAM_PITCH * size;
      const half = (BEAM / 2) * size;
      const [ya, yb] = [height(a) + inward, height(b) + inward];
      const d = `M${point(a, ya - half)}L${point(b, yb - half)}L${point(b, yb + half)}L${point(a, ya + half)}Z`;
      items.push(shape('beam', d, chords[from].event));
    }
  }
}

// `before` and `after` are the other halves of the ties that cross the bar lines, as far as they stand in the same row.
function drawTies(layout, x, { from: start, to: end, before, after }, items) {
  for (const tie of layout.ties) {
    const { from, to, note, y } = tie;
    const half = from && to ? null : (from ? after : before).find((other) => other.note.midi === note.midi);
    const up = half ? bendsUp(from ? tie : half, from ? half : tie) : tie.up;
    const beside = isBeside(from ?? half?.from ?? null, from ? y : half?.y, to ?? half?.to ?? null, to ? y : half?.y, up);
    const out = up ? -1 : 1;
    const x1 = from ? x.get(from.place) + tieBegins(from, up, beside) : start;
    const x2 = to ? x.get(to.place) + tieEnds(to, up, beside) : end;
    // Over a dot a whole one is farther out from end to end, half a one only where it begins: it meets the other half where any does.
    const lift = !beside && from && isAtDot(from, y, up) ? TIE_OVER_DOT : 0;
    const off = beside ? 0.2 : TIE_FROM_HEAD + (to ? lift : 0);
    const path = bow(x1, x2, y + out * off, out, from && to ? 0 : from ? 1 : -1, to ? 0 : lift);
    items.push(shape('tie', path, (from ?? to).event, note.midi));
  }
}

// From the middle of the heads: a tie begins right of its head's middle and ends left of it, or beside all of them; and a
// stem that stands there keeps it off.
function tieBegins({ event, place, up: stemUp, stemX, right, shift }, up, beside) {
  if (beside) return Math.max(rightEdge(place) + 0.12, right + 0.22); // a little farther from a dot, or it looks like its tail
  return stemUp === up && event.value !== 1 ? Math.max(stemX + 0.2, 0.2) : 0.22 + shift;
}
function tieEnds({ event, place, up: stemUp, stemX, shift }, up, beside) {
  if (beside) return leftEdge(place) - 0.12;
  return !stemUp && !up && event.value !== 1 ? stemX - 0.2 : -0.22 + shift;
}

// How high the bow of a tie is, when it would be `high`: its middle does not lie on a staff line, where it could not be seen.
function clearOfLines(y, out, high) {
  const middle = y + out * high;
  const nearest = Math.round(middle);
  const off = middle - nearest;
  if (nearest < 0 || nearest > BOTTOM || Math.abs(off) >= 0.24) return high;
  const outward = out * (nearest + out * 0.24 - y);
  const inward = outward - 0.48;
  return out * off < -0.08 && inward > 0.25 ? inward : outward;
}

/**
 * A tie as path data: a bow from x1 to x2 whose ends are at y, thin at the ends and thick in the middle. `halves`: 0 for a whole
 * one, 1 for the first half of one that goes on beyond x2, -1 for the second half of one that comes from before x1. The two
 * halves are as high where they meet, and level there, however long each is. `lift`: so much farther out a half one begins.
 */
function bow(x1, x2, y, out, halves, lift = 0) {
  const long = Math.max(0.1, x2 - x1);
  const high = clearOfLines(y, out, halves ? TIE_HALF : Math.min(TIE_HIGHEST, 0.26 + 0.075 * long));
  const edge = (thick) => {
    const end = y + out * (lift + thick * (WEIGHTS.tieEnd / 2));
    const top = y + out * (high + thick * (WEIGHTS.tieMiddle / 2));
    if (!halves) {
      const far = end + (top - end) / 0.75; // where the pen would have to aim for the middle to come to the top
      return [[x1, end], [x1 + 0.3 * long, far], [x2 - 0.3 * long, far], [x2, end]];
    }
    // The note that is tied to is the first of its bar, so the second half is always the short one: the bow has its top before the
    // bar line, and goes through that on its way down, as steep on either side.
    const down = out * Math.min(0.28, 0.12 * 0.4 * long);
    const half = [[0, end], [0.25 * long, end + (top - end) * (halves > 0 ? 0.8 : 0.6)], [0.6 * long, top + halves * down], [long, top]];
    return halves > 0 ? half.map(([dx, at]) => [x1 + dx, at]) : half.map(([dx, at]) => [x2 - dx, at]).reverse();
  };
  const [a, b, c, d] = edge(1);
  const [e, f, g, h] = edge(-1);
  const at = ([px, py]) => point(px, py);
  return `M${at(a)}C${at(b)} ${at(c)} ${at(d)}L${at(h)}C${at(g)} ${at(f)} ${at(e)}Z`;
}

// The numbers stand as in the narrowest bar. Those that are pushed out in that may stand nearer to the staff in this width, unless one
// would go beyond the reach, as in a bar that is narrower than it may be.
function drawNumbers(layout, up, fingers, narrowest, x, items) {
  const { places } = layout;
  let { at } = narrowest;
  if (at.some(({ pushed }) => pushed)) {
    const own = layNumbers(layout, up, fingers, places.map((place) => x.get(place)), narrowest);
    if (own.reach.top >= narrowest.reach.top && own.reach.bottom <= narrowest.reach.bottom) ({ at } = own);
  }
  at.forEach(({ inks }, i) => {
    for (const ink of inks) items.push(moved(ink, x.get(places[i])));
  });
}

const digitsOf = (name) => [...name].map((digit) => `tuplet${digit}`);
const tupletWidth = (name) => digitsOf(name).reduce((sum, digit) => sum + widthOf(digit) * TUPLET_SIZE, 0);

function drawTuplets(layout, x, items) {
  for (const { up, whole, first, last, name, y, height, places, events } of layout.tuplets) {
    const digits = digitsOf(name);
    const wide = tupletWidth(name);
    let from;
    let to;
    if (whole) {
      from = x.get(first.place) + first.stemX;
      to = x.get(last.place) + last.stemX;
    } else {
      const [begin, end] = [places[0], places[places.length - 1]];
      from = x.get(begin) + Math.min(-HEAD_WIDTH / 2, ...begin.boxes.filter(({ kind }) => kind === 'head').map(({ l }) => l));
      to = x.get(end) + Math.max(HEAD_WIDTH / 2, ...end.boxes.filter(({ kind }) => kind !== 'ledger').map(({ r }) => r));
    }
    let left = (from + to - wide) / 2;
    const of = { ...events[0], length: endOf(events[events.length - 1]) - events[0].at };
    if (!whole) {
      // On either side of the number a line and a hook towards the notes, where there is room for it.
      const inward = up ? 1 : -1;
      const level = y - height / 2 + inward * 0.1;
      const half = (inward * WEIGHTS.bracket) / 2;
      for (const [outer, near, side] of [[from, left - 0.3, 1], [to, left + wide + 0.3, -1]]) {
        if (side * (near - outer) < 0.3) continue;
        const inner = outer + side * WEIGHTS.bracket;
        const corners = [
          [near, level - half], [outer, level - half], [outer, level + inward * 0.55],
          [inner, level + inward * 0.55], [inner, level + half], [near, level + half],
        ];
        items.push(shape('tuplet', `M${corners.map(([px, py]) => point(px, py)).join('L')}Z`, of));
      }
    }
    for (const digit of digits) {
      items.push(glyph('tuplet', digit, left - (GLYPHS[digit].box[0] / UNITS) * TUPLET_SIZE, y, TUPLET_SIZE, of));
      left += widthOf(digit) * TUPLET_SIZE;
    }
  }
}

// 8va over the bar or 8vb under it: the letters, a broken line from there to the end of the bar, a hook towards the staff.
function drawOctave({ up, begins, ends, y1, y2 }, from, to, items) {
  let start = from;
  if (begins) {
    const name = up ? 'ottavaAlta' : 'ottavaBassaVb';
    items.push(glyph('octave', name, from + 0.5, y1, OCTAVE_SIZE));
    start = from + 0.5 + (GLYPHS[name].box[2] / UNITS) * OCTAVE_SIZE + 0.3;
  }
  const end = ends ? to - 0.4 : to;
  if (end - start < DASH) return;
  const half = WEIGHTS.bracket / 2;
  const level = (x) => y1 + ((y2 - y1) * (x - from)) / (to - from) + (up ? half - OCTAVE_LETTERS : -half);
  // The dashes are moved so that the first one follows the letters and the last one runs into the hook. Where the line crosses a
  // bar line there is half a gap on either side of it.
  const halves = (begins ? 0 : 0.5) + (ends ? 0 : 0.5);
  const long = end - start - DASH * (1 - halves);
  const count = Math.max(0, Math.round(long / DASHES - halves));
  const pitch = count + halves ? long / (count + halves) : 0;
  const last = end - DASH - (ends ? 0 : (pitch - DASH) / 2);
  let d = '';
  for (let i = 0; i <= count; i++) {
    const x = last - i * pitch;
    const y = level(x + DASH / 2);
    d += block(x, y - half, x + DASH, y + half);
  }
  const y = level(end);
  if (ends) d += up ? block(end - 2 * half, y, end, y + 1) : block(end - 2 * half, y - 1, end, y);
  items.push(shape('octave', d));
}

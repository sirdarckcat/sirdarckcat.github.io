// What is written on the staves: turns a chart into bars, voices, note values, ties, rests, signs and
// beams, the way a musician would write the part down. Where all of it stands on the paper is the
// business of engraving.js.
//
// The way there:
// 1. A metre is a tree: the bar falls into halves, the halves into beats, the beats into two or three
//    (buildMetre). How strong a place is, what a value may hide, what a rest may cover and how far a beam
//    goes are all read off that tree.
// 2. A file was either written, on a grid and to the tick, or played by somebody (lookAtGrid). In one that was
//    written, values that a program has cut short are made whole again (heldInFull). Eighths that swing are made
//    even in both (swingOf).
// 3. Whatever is struck goes to a place of the grid that fits its beat best (placeStrikes), and a few quick notes
//    before a longer one to the place of that, as grace notes (putOrnaments, playOrnaments).
// 4. Every key is held up to a place (settleEnds, roundEnds), in one voice, or in two where something is held
//    while something else is struck in the same hand (divide). There is never a third: what would need one is
//    let go sooner, in broken chords in an order of its own (thinOut).
// 5. Bar by bar each voice is cut into values and rests (writeVoice) and beamed (putBeams). What is struck short has a dot there in place
//    of a rest.
// 6. What can only be told by reading on comes last: the signs (putSigns) and the clefs (putClefs).

import { AS_ONE, inTurn, LATE, ORNAMENT, SMALL, whereStruck } from './chart.js';
import { countUpTo, countWhile } from './song.js';
import { keyFromSignature, noteName, raisedDegrees } from './theory.js';

/**
 * Units of a quarter note: a 32nd is 3 of them, a sixteenth 6, an eighth of a triplet 8.
 * @type {number}
 */
export const QUARTER = 24;

/**
 * A head.
 * @typedef {object} Note
 * @property {number} midi  the key
 * @property {number} line  where it stands, in steps of the staff from middle C: C4 is 0, D4 1, B3 -1. It
 *   goes by the letter (a C flat 5 stands at 7, with C5) and by what sounds: in a bar with `octave` 1 the
 *   head is drawn seven steps lower than this, with -1 seven higher
 * @property {null | 'flat' | 'natural' | 'sharp' | 'doubleFlat' | 'doubleSharp'} sign  written before the head
 * @property {boolean} courtesy  the sign only reminds: the note was altered in the bar before or in another octave, or is
 *   so in what is tied over from there
 * @property {boolean} tieFrom  tied to the same key before it: it is held, not struck
 * @property {boolean} tieTo  tied to the same key after it
 */

/**
 * A chord (of one note or more) or a rest.
 * @typedef {object} Event
 * @property {'chord' | 'rest'} kind
 * @property {number} at  units from the start of the full bar
 * @property {number} length  units; 0 for a grace note. In a tuplet of five or seven neither is a whole number,
 *   but the same place is always the same number
 * @property {1 | 2 | 4 | 8 | 16 | 32} value  2 is a half note. A rest that fills a whole bar has 1, whatever the metre
 * @property {0 | 1 | 2} dots  two are never written so far: a tie says the same and is easier to see
 * @property {null | { num: number, den: number, id: number }} tuplet  `num` in the time of `den`; what belongs to one
 *   tuplet has the same `id`, which no other tuplet of the measure has
 * @property {Note[]} notes  of a chord, low to high
 * @property {number} beam  events of a voice with the same number share a beam; -1: a flag, or nothing at all
 * @property {boolean} rolled  its keys are struck one after the other; each hand by itself
 * @property {boolean} grace  a small note before what follows at the same place. Where it is held on from there, its
 *   key follows as a chord of its own, tied to it
 * @property {boolean} short  struck short: a staccato dot. It is held for about half of its value, which is an eighth at most, and is never
 *   tied; the rest that would say the same is not written
 * @property {boolean} hidden  a rest that is there for the sum, not for the eye; it may be one of the voice that leads
 * @property {number} step  index into chart.steps of the step struck here; -1 for what is held, for a rest and for
 *   the hand that is not practised
 */

/**
 * @typedef {object} Voice
 * @property {'up' | 'down' | 'free'} stems  'free' where the voice is alone in its bar
 * @property {Event[]} events  in order; they fill the bar from `start` to `length` exactly
 */

/**
 * @typedef {object} Staff
 * @property {'G' | 'F'} clef
 * @property {0 | 1 | -1} octave  1: the whole bar is written an octave lower than it sounds (8va); -1: an octave higher (8vb)
 * @property {Voice[]} voices  one, or two: the upper one first
 */

/**
 * A bar.
 * @typedef {object} Measure
 * @property {number} number  as in chart.bars
 * @property {number} tick  as in chart.bars
 * @property {number} num  the metre; that of a pickup is the metre of the bar it leads into
 * @property {number} den
 * @property {number} length  units of a full bar
 * @property {number} start  units before the music of a pickup begins, else 0
 * @property {boolean} newMetre  the time signature is written before this bar
 * @property {{ R: Staff, L: Staff }} staves
 */

/**
 * @typedef {object} Notation
 * @property {number} signature  -5: five flats; 5: five sharps
 * @property {number} swing  where the second of two eighths is struck, as a share of the beat, in a piece that swings: 0.67 is two
 *   thirds of it. They are written as even eighths all the same, and only a word at the top can say so. 0: it does not swing
 * @property {Measure[]} measures  one for every bar of chart.bars, in order
 */

// Inside this file a unit has 35 parts. The fifths and the sevenths of a beat are whole numbers then as
// well, and places can be compared. What goes out is divided by it again.
const PARTS = 35;
const THIRTYSECOND = 3 * PARTS;
const SIXTEENTH = 6 * PARTS;
const EIGHTH = 12 * PARTS;
const BEAT = QUARTER * PARTS;
const HALF = 2 * BEAT;
const WHOLE = 4 * BEAT;

const HANDS = ['R', 'L'];

// ---------------------------------------------------------------------------------- metres

// The values a note or a rest can have, by their length in 32nds: [value, dots]. No double dots: a
// second dot is lost at arm's length, and a tie says the same.
const VALUES = new Map([
  [1, [32, 0]], [2, [16, 0]], [3, [16, 1]], [4, [8, 0]], [6, [8, 1]], [8, [4, 0]], [12, [4, 1]], [16, [2, 0]], [24, [2, 1]],
  [32, [1, 0]], [48, [1, 1]],
]);

// How five or seven eighths (or quarters) may fall into groups; the first is what is assumed until the music
// says otherwise. Metres of more parts are put together from threes and twos, or from fours.
const GROUPINGS = {
  short: { 5: [[3, 2], [2, 3]], 7: [[2, 2, 3], [3, 2, 2], [2, 3, 2]] },
  long: { 5: [[3, 2], [2, 3]], 7: [[4, 3], [3, 4]] },
};

const isPowerOfTwo = (n) => (n & (n - 1)) === 0;

// The metre num/den as a tree, and what is read off it. Places are parts from the start of the bar.
// - levels: how weak each 32nd of the bar is: 0 for the bar line, 1 for the middle of a 4/4 bar, 2 for its
//   other beats, 3 for the eighths between them, and so on. The eighths of a beat of three are two levels
//   below their beat, not one, because nothing that is off such a beat may hide the next one.
// - rests: for each 32nd, how long the rests are that may start there, longest first.
// - cells: the eighths of the bar (or what is there of them) as [from, to, spans, third], for placeStrikes: spans are the lengths,
//   from an eighth to a whole note, of what starts there and falls into halves; third is where in it a beat of a quarter has a third
//   of its own: after 8 units in the first half of such a beat, after 4 in the second, 0 where there is no such beat.
// - beams: where a new beam starts; wide: the same for eighths among themselves, or null: by the halves of a bar that has them, and all
//   under one beam in 3/4.
function buildMetre(num, den, groups = null) {
  // A 64th is finer than anything written here: a bar with an odd number of them is a 64th longer on paper.
  if (den > 32) return { ...buildMetre(Math.ceil((num * 32) / den), 32), num, den };
  const length = (num * WHOLE) / den;
  const size = length / THIRTYSECOND;
  const metre = {
    num,
    den,
    length,
    levels: new Uint8Array(size + 1),
    rests: Array.from({ length: size }, () => []),
    cells: [],
    beams: [],
    wide: null,
    written: new Map(),
  };
  const starts = new Map([EIGHTH, BEAT, HALF, WHOLE].map((part) => [part, new Set()]));
  const mark = (at, level) => {
    metre.levels[at / THIRTYSECOND] = level;
  };
  const rest = (from, ticks) => {
    if (VALUES.has(ticks / THIRTYSECOND)) metre.rests[from / THIRTYSECOND].push(ticks);
  };
  const span = (from, to) => starts.get(to - from)?.add(from);
  // Of three quarters, two that follow each other may be filled by a triplet as well.
  const pairs = ([first, second, third]) => {
    span(first[0], second[1]);
    span(second[0], third[1]);
  };

  const halve = (from, to, level, inCell = false) => {
    rest(from, to - from);
    span(from, to);
    const cell = inCell || to - from <= EIGHTH;
    if (cell && !inCell) metre.cells.push([from, to, []]);
    if (to - from <= THIRTYSECOND) return;
    const middle = (from + to) / 2;
    mark(middle, level);
    halve(from, middle, level + 1, cell);
    halve(middle, to, level + 1, cell);
  };
  const thirds = (from, to, level) => {
    const third = (to - from) / 3;
    rest(from, 3 * third);
    rest(from, 2 * third);
    if (third >= BEAT) pairs([0, 1, 2].map((i) => [from + i * third, from + (i + 1) * third]));
    for (let at = from; at < to; at += third) {
      if (at > from) mark(at, level);
      halve(at, at + third, level + 1);
    }
  };
  // Beats that belong together: `inside` fills one of them, `bind` says how more than three fall into groups.
  const group = (beats, level, inside, regular) => {
    const [from] = beats[0];
    const [, to] = beats[beats.length - 1];
    if (regular && (beats.length === 2 || beats.length === 4)) {
      rest(from, to - from);
      if (inside === halve) span(from, to);
    }
    if (inside === halve && beats.length === 3) pairs(beats);
    const parts = [];
    for (let at = 0, sizes = partition(beats.length, groups); at < beats.length; ) {
      const count = sizes.shift();
      parts.push(beats.slice(at, at + count));
      at += count;
    }
    for (const part of parts) {
      if (part !== parts[0]) mark(part[0][0], level);
      if (part.length === 1) inside(part[0][0], part[0][1], level + 1);
      else group(part, level + 1, inside, regular);
    }
  };

  const unit = WHOLE / den;
  const compound = num % 3 === 0 && (num > 3 || den >= 8) && den >= 4;
  const short = den >= 8 && !compound && (!isPowerOfTwo(num) || groups);
  const row = (lengths) => {
    let at = 0;
    return lengths.map((part) => [at, (at += part)]);
  };
  if (compound) {
    const beats = row(new Array(num / 3).fill(3 * unit));
    group(beats, 1, (from, to, level) => thirds(from, to, level + 1), true);
    metre.beams = den === 4 ? quartersOf(length) : beats.map(([from]) => from);
  } else if (short) {
    // Five, seven, eleven eighths: groups of three and two, all of them beats.
    const sizes = groups ?? shortGroups(num);
    const beats = row(sizes.map((count) => count * unit));
    beats.forEach(([from, to], i) => {
      if (i > 0) mark(from, 1);
      if (sizes[i] === 3) thirds(from, to, 3);
      else halve(from, to, 3);
    });
    metre.beams = beats.map(([from]) => from);
  } else {
    // Beats that fall into halves; 4/8 is read as 2/4 is, and 2/8 as one beat of it.
    const beat = den <= 4 ? unit : length % BEAT === 0 ? BEAT : length;
    group(row(new Array(Math.max(1, Math.round(length / beat))).fill(beat)), 1, halve, true);
    metre.beams = quartersOf(length);
    if (starts.get(HALF).size * HALF === length) metre.wide = [...starts.get(HALF)];
    else if (num === 3 && den === 4) metre.wide = [0];
  }
  for (const cell of metre.cells) {
    const [from, , spans] = cell;
    for (const [part, froms] of starts) if (froms.has(from)) spans.push(part);
    cell.push(spans.includes(BEAT) ? 8 * PARTS : starts.get(BEAT).has(from - EIGHTH) ? 4 * PARTS : 0);
  }
  return metre;
}

const quartersOf = (length) => Array.from({ length: Math.ceil(length / BEAT) }, (_, i) => i * BEAT);

// How so many beats fall into groups of beats: four into two and two, seven into four and three.
function partition(count, groups) {
  if (count <= 3) return new Array(count).fill(1);
  if (count === 4) return [2, 2];
  if (groups && groups.reduce((sum, n) => sum + n, 0) === count) return [...groups];
  if (count === 5) return [3, 2];
  if (count === 6) return [3, 3];
  const left = count % 4;
  if (left === 1) return [...new Array((count - 5) / 4).fill(4), 3, 2];
  return [...new Array((count - left) / 4).fill(4), ...(left ? [left] : [])];
}

// Eleven eighths as 3 + 3 + 3 + 2, thirteen as 3 + 3 + 3 + 2 + 2.
function shortGroups(count) {
  if (GROUPINGS.short[count]) return GROUPINGS.short[count][0];
  const twos = count % 3 === 0 ? 0 : count % 3 === 2 ? 1 : 2;
  return [...new Array((count - 2 * twos) / 3).fill(3), ...new Array(twos).fill(2)];
}

// The inside of a tuplet, written out in full values: three eighths for an eighth triplet, as if it
// were a bar of its own. Its places are those of the tuplet times num / den.
function buildTuplet(num, unit) {
  const size = (num * unit) / THIRTYSECOND;
  const metre = { levels: new Uint8Array(size + 1), rests: Array.from({ length: size }, () => []), written: new Map() };
  const halve = (from, to, level) => {
    metre.rests[from / THIRTYSECOND].push(to - from);
    if (to - from <= THIRTYSECOND) return;
    const middle = (from + to) / 2;
    metre.levels[middle / THIRTYSECOND] = level;
    halve(from, middle, level + 1);
    halve(middle, to, level + 1);
  };
  metre.rests[0].push(2 * unit);
  for (let at = 0; at < num * unit; at += unit) {
    if (at > 0) metre.levels[at / THIRTYSECOND] = 1;
    halve(at, at + unit, 2);
  }
  return metre;
}

// ------------------------------------------------------------------ values, ties and rests

// How a note from `from` to `to` is written: a list of [from, to, value, dots], tied together. As few
// values as will do, none of which hides a stronger beat than it may (see price).
function notePieces(metre, from, to) {
  const id = (from / THIRTYSECOND) * 65536 + to / THIRTYSECOND;
  let pieces = metre.written.get(id);
  if (!pieces) {
    pieces = [];
    let at = from / THIRTYSECOND;
    const end = to / THIRTYSECOND;
    // Nothing is longer than a dotted whole note. What is far longer is cut at the strongest place in reach first.
    while (end - at > 64) {
      let cut = at + 1;
      for (let place = at + 1; place <= at + 48; place++) if (metre.levels[place] <= metre.levels[cut]) cut = place;
      pieces.push(...cheapest(metre.levels, at, cut));
      at = cut;
    }
    pieces.push(...cheapest(metre.levels, at, end));
    metre.written.set(id, pieces);
  }
  return pieces;
}

// The best way to cut a note into values, by going through the places it could be cut at. Everything in 32nds.
function cheapest(levels, from, to) {
  const count = to - from;
  const costs = new Float64Array(count + 1).fill(Infinity);
  const cuts = new Int32Array(count + 1);
  costs[0] = 0;
  for (let end = 1; end <= count; end++) {
    for (const length of VALUES.keys()) {
      if (length > end) break;
      if (costs[end - length] === Infinity) continue;
      // Of two ways that are as good otherwise, the one that is tied at the stronger place.
      const seam = end < count ? 0.06 * levels[from + end] : 0;
      const cost = costs[end - length] + price(levels, from + end - length, from + end) + seam;
      if (cost < costs[end] - 1e-9) {
        costs[end] = cost;
        cuts[end] = end - length;
      }
    }
  }
  const pieces = [];
  for (let end = count; end > 0; end = cuts[end]) {
    const start = cuts[end];
    pieces.unshift([(from + start) * THIRTYSECOND, (from + end) * THIRTYSECOND, ...VALUES.get(end - start)]);
  }
  return pieces;
}

// What one value costs: 1, a little more with a dot or when it goes over a beat it does not start on, and
// more than any way around it when it hides what it may not. A value may go over one place that is one level
// stronger than the weaker of its two ends, and over nothing stronger: a quarter between two eighths stays
// whole over the second beat of a bar, but not over its middle, and a quarter that starts on the last
// sixteenth of a beat is cut at the next one.
function price(levels, from, to) {
  const weaker = Math.max(levels[from], levels[to]);
  let hidden = 0;
  let over = false;
  for (let at = from + 1; at < to; at++) {
    const level = levels[at];
    if (level < weaker - 1) return 100;
    if (level < weaker) hidden++;
    if (level < levels[from]) over = true;
  }
  if (hidden > 1) return 100;
  const dotted = !isPowerOfTwo(to - from);
  return 1 + (dotted ? 0.05 : 0) + (over ? 0.3 : 0);
}

// How a silence is written: rests that each fill a part of the bar, never lying across one.
function restPieces(metre, from, to) {
  const pieces = [];
  for (let at = from; at < to; ) {
    const length = metre.rests[at / THIRTYSECOND].find((ticks) => at + ticks <= to);
    pieces.push([at, at + length, ...VALUES.get(length / THIRTYSECOND)]);
    at += length;
  }
  return pieces;
}

// ------------------------------------------------------------------------------------ bars

// The bars as they are written. `origin` is where the bar would start if it were a full one, on a line that all
// places of the piece are on; a pickup starts `start` parts after it.
function layBars(chart, strikes) {
  const { bars, song: { ppq } } = chart;
  const metres = new Map();
  const { usual, own } = groupingsHeard(bars, strikes, ppq);
  const metreOf = (num, den, groups = usual.get(`${num}/${den}`) ?? null) => {
    const id = `${num}/${den} ${groups}`;
    if (!metres.has(id)) metres.set(id, buildMetre(num, den, groups));
    return metres.get(id);
  };
  // A time signature starts a bar wherever it stands. What is left of the bar before it gets the metre it has room for.
  const written = bars.map(({ tick, num, den }, i) => {
    const full = metreOf(num, den, own[i]);
    const ticks = i + 1 < bars.length ? bars[i + 1].tick - tick : Infinity;
    if (ticks >= (num * 4 * ppq) / den) return full;
    const length = Math.max(1, Math.round((ticks * BEAT) / ppq / THIRTYSECOND));
    if (length * THIRTYSECOND >= full.length) return full;
    let parts = length;
    let unit = 32;
    while (parts % 2 === 0 && unit > Math.max(4, den)) {
      parts /= 2;
      unit /= 2;
    }
    return metreOf(parts, unit);
  });
  let end = 0;
  let before = null;
  return bars.map(({ number, tick }, i) => {
    let metre = written[i];
    let start = 0;
    if (i === 0 && number === 0 && written.length > 1 && written[1].length > metre.length) {
      start = written[1].length - metre.length;
      metre = written[1];
    }
    const [origin, from, newMetre] = [end - start, end, metre.num !== before?.num || metre.den !== before.den];
    end = origin + metre.length;
    before = metre;
    return { number, tick, metre, start, origin, from, to: end, newMetre };
  });
}

// How the bars of five and seven are grouped, from what is struck: a group starts where most happens. `usual` tells this by the metre,
// `own` by the bar where it has another one of its own: both hands strike where all of its groups start, and neither where those of the
// usual one do.
function groupingsHeard(bars, strikes, ppq) {
  const heard = new Map();
  const usual = new Map();
  if (!bars.some(({ num }) => num === 5 || num === 7)) return { usual, own: [] };
  let next = 0;
  const struck = bars.map(({ tick, num, den }, i) => {
    const until = i + 1 < bars.length ? bars[i + 1].tick : Infinity;
    const choices = den <= 4 ? GROUPINGS.long[num] : den <= 32 ? GROUPINGS.short[num] : null;
    const id = `${num}/${den}`;
    if (choices && !heard.has(id)) heard.set(id, { choices, weight: new Float64Array(num) });
    const inBar = { R: new Set(), L: new Set() };
    for (; next < strikes.length && strikes[next].tick < until; next++) {
      if (!choices) continue;
      const strike = strikes[next];
      const at = ((strike.tick - tick) * den) / (4 * ppq);
      const nearest = Math.round(at);
      if (Math.abs(at - nearest) > 0.2 || nearest >= num) continue;
      for (const hand of HANDS) if (strike[hand].length) inBar[hand].add(nearest);
      // The left hand has the beat more often than the right.
      heard.get(id).weight[nearest] += (strike.R.length ? 1 : 0) + (strike.L.length ? 1.5 : 0);
    }
    return inBar;
  });
  const startsOf = (sizes) => {
    let at = 0;
    return sizes.slice(0, -1).map((count) => (at += count));
  };
  for (const [id, { choices, weight }] of heard) {
    const score = (sizes) => startsOf(sizes).reduce((sum, at) => sum + weight[at], 0) / (sizes.length - 1);
    let best = choices[0];
    for (const choice of choices) if (score(choice) > 1.15 * score(best)) best = choice;
    usual.set(id, best);
  }
  const own = bars.map(({ num, den }, i) => {
    const id = `${num}/${den}`;
    if (!usual.has(id)) return undefined;
    const fits = (sizes) => HANDS.map((hand) => startsOf(sizes).every((at) => struck[i][hand].has(at)));
    if (fits(usual.get(id)).some(Boolean)) return undefined;
    const others = heard.get(id).choices.filter((sizes) => fits(sizes).every(Boolean));
    return others.length === 1 ? others[0] : undefined;
  });
  return { usual, own };
}

// Where a tick is on the line of all places: a function, not rounded to any grid.
function placeOfTick(frames, ppq) {
  const ticks = Float64Array.from(frames, (frame) => frame.tick);
  const perTick = BEAT / ppq;
  let frame = frames[0];
  let next = 0; // where the bar in hand ends: most of what is asked for is in the bar that was asked for last
  return (tick) => {
    if (tick < frame.tick || tick >= next) {
      const at = Math.max(1, countUpTo(ticks, tick));
      frame = frames[at - 1];
      next = at < ticks.length ? ticks[at] : Infinity;
    }
    return Math.min(frame.from + (tick - frame.tick) * perTick, frame.to);
  };
}

// --------------------------------------------------------------------------------- strikes

// What is struck, in order of time: the steps of the chart and, with one hand practised, what the other hand strikes, put
// together by the rule the chart has for steps. What it strikes at the tick of a step goes with that step, and so does a chord that
// it rolls while that is struck. Each is { tick, step, R, L }: the index of the step or -1, and the keys of each hand, ascending,
// each once.
function gatherStrikes(chart) {
  const { steps, context, together } = chart;
  const strikes = steps.map(({ tick, index, notes }) => {
    const strike = { tick, step: index, R: [], L: [] };
    for (const note of notes) strike[note.hand].push(note);
    return strike;
  });
  if (context.length === 0) return strikes;
  const others = [];
  let at = 0;
  for (const group of together(context)) {
    const [{ tick, hand }] = group;
    const notes = group.length === 1 ? group : keysOnce(group);
    while (at < steps.length && steps[at].tick < tick) at++;
    const isIn = (step) => step !== undefined && (step.tick === tick || (spreadOf(chart, notes) > AS_ONE && step.tick <= lastTick(notes)));
    if (isIn(steps[at]) && (steps[at].tick === tick || !isIn(steps[at + 1]))) strikes[at][hand] = notes;
    else others.push({ tick, step: -1, R: hand === 'R' ? notes : [], L: hand === 'L' ? notes : [] });
  }
  return [...strikes, ...others].sort((a, b) => a.tick - b.tick);
}

// How long it takes to strike some notes, in seconds. A hand takes more than AS_ONE for those of one step only where it rolls them.
const spreadOf = ({ tickToTime }, notes) => (notes.length > 1 ? tickToTime(lastTick(notes)) - tickToTime(firstTick(notes)) : 0);

// The chart takes what is closer than a 64th as struck together. In a file that was written, each hand of a step has the place it was
// written at all the same: in four against five some of it is that close. And so has each key where a hand strikes one after the
// other and lets go of the first as the next comes: those are grace notes, and no chord. A rolled chord is where it begins, or else
// where it ends or the other hand has a chord meanwhile, whichever is on a larger part of the beat (`gridOf` tells of a tick).
function strikesApart(strikes, { hands, steps, bars: [{ number: firstBar }] }, gridOf, barOf) {
  const practised = { both: HANDS, right: ['R'], left: ['L'] }[hands];
  const apart = [];
  for (const strike of strikes) {
    const { tick: first, step, R, L } = strike;
    const isHere = ({ tick }) => tick === first;
    if (R.every(isHere) && L.every(isHere)) {
      apart.push(strike);
      continue;
    }
    const right = inTurn(R, LATE.written);
    const left = inTurn(L, LATE.written);
    // The steps keep their order: what is practised of one is not put in a later bar than the chart counts it to where the next step
    // begins before that place. A small note that leads over the line would come before it.
    const counted = step < 0 ? Infinity : steps[step].bar - firstBar + 1; // as `barOf` counts the bars, from one
    const isLate = (tick) => barOf(tick) > counted && tick > steps[step + 1]?.tick;
    const placeOf = (notes, others, hand) => {
      const [from, to] = [firstTick(notes), lastTick(notes)];
      if (from === to) return from;
      const ticks = [to, ...(others.length ? [firstTick(others), lastTick(others)] : [])];
      const free = practised.includes(hand) ? ticks.filter((tick) => !isLate(tick)) : ticks;
      return free.reduce((best, tick) => (gridOf(tick) > gridOf(best) ? tick : best), from);
    };
    const parts = [...right.map((notes) => ({ tick: placeOf(notes, L, 'R'), step, R: notes, L: [] }))];
    for (const notes of left) {
      const tick = placeOf(notes, R, 'L');
      // A small note and the rolled chord after it may have one place. Each is a strike of its own.
      const same = parts.find((part) => part.tick === tick && part.L.length === 0);
      if (same) same.L = notes;
      else parts.push({ tick, step, R: [], L: notes });
    }
    // The chart counts a step to one bar, by the keys that are practised. What the other hand has in another bar is no part of it.
    const bars = parts.filter((part) => practised.some((hand) => part[hand].length > 0)).map(({ tick }) => barOf(tick));
    apart.push(...parts.map((part) => (bars.includes(barOf(part.tick)) ? part : { ...part, step: -1 })));
  }
  return apart.sort((a, b) => a.tick - b.tick);
}

// The same for a file that was played, where only what a hand strikes in turn is told apart: the hands are never quite together there.
// What the other hand strikes goes with what is closest to it.
function turnsApart(strikes, chart) {
  // A hand does not strike the keys of a chord quite at once, and may let go of the first of a short one as the others come. So what is
  // struck within the time of a chord is one, unless the keys that come last are down more than twice as long: those have a small note
  // before them. A single key that comes last may itself be a small note, after another.
  const turnsOf = (notes) => {
    const turns = inTurn(notes, LATE.played);
    const last = turns.slice(-1).flat();
    const longest = Math.max(...turns.slice(0, -1).flat().map(({ dur }) => dur));
    const isChord = last.length > 1 && spreadOf(chart, notes) <= AS_ONE && last.some(({ dur }) => dur <= 2 * longest);
    return isChord ? [notes] : turns;
  };
  return strikes.flatMap((strike) => {
    const { tick, step, R, L } = strike;
    const turns = { R: turnsOf(R), L: turnsOf(L) };
    const hand = turns.R.length > 1 ? 'R' : 'L';
    if (turns[hand].length < 2) return [strike];
    const other = strike[hand === 'R' ? 'L' : 'R'];
    const parts = turns[hand].map((notes, i) => ({ tick: i ? firstTick(notes) : tick, step, R: [], L: [], [hand]: notes }));
    if (other.length) {
      const farFrom = (part) => Math.abs(firstTick(part[hand]) - firstTick(other));
      const nearest = parts.reduce((best, part) => (farFrom(part) <= farFrom(best) ? part : best));
      nearest[hand === 'R' ? 'L' : 'R'] = other;
    }
    return parts;
  });
}

function firstTick(notes) {
  let first = Infinity;
  for (let i = 0; i < notes.length; i++) if (notes[i].tick < first) first = notes[i].tick;
  return first;
}

function lastTick(notes) {
  let last = -Infinity;
  for (let i = 0; i < notes.length; i++) if (notes[i].tick > last) last = notes[i].tick;
  return last;
}

function keysOnce(notes) {
  const keys = new Map();
  for (const note of notes) {
    const { midi, tick, dur } = note;
    const key = keys.get(midi);
    keys.set(midi, key ? { ...key, dur: Math.max(key.dur, tick + dur - key.tick) } : note);
  }
  return [...keys.values()].sort((a, b) => a.midi - b.midi);
}

// --------------------------------------------------------------------------------- lengths

// Programs that write files often let go of every key after one and the same share of its value, 90 % of it for example. Taken to
// the tick, a whole note would be a half tied to a dotted quarter there. So that share is looked for, in each hand by itself, and
// the lengths are made whole again before anything is written.

// How odd a length is as the value of a note, by its units: nothing at all, or a little for a dot, a triplet or a tie.
const ODDITY = new Map([
  ...[3, 6, 12, 24, 48, 96].map((units) => [units, 0]),
  ...[4, 8, 16, 18, 32, 36, 72, 144].map((units) => [units, 0.3]),
  ...[30, 60, 84, 108, 120, 168, 192].map((units) => [units, 0.6]),
]);
const LENGTHS = Float64Array.from(ODDITY.keys()).sort();
const NO_VALUE = 0.9; // for every other length
const LOOSE = 1; // what is added where nothing is struck at the end of the note
const SENSELESS = NO_VALUE + LOOSE;

// What a key is held for in ticks, taken as `share` of its value, and how odd that is. It is far less odd where the key is held right up
// to one of the `stops`: something its hand strikes, or a bar line.
function wholeLength({ tick, dur }, share, stops, unit) {
  const whole = dur / share;
  const near = Math.max(1, 0.012 * whole);
  let oddity = NO_VALUE;
  let ticks = whole;
  const above = Math.min(countUpTo(LENGTHS, whole / unit), LENGTHS.length - 1);
  for (const units of [LENGTHS[above], LENGTHS[Math.max(0, above - 1)]]) {
    if (Math.abs(units * unit - whole) <= near) [oddity, ticks] = [ODDITY.get(units), units * unit];
  }
  const stop = stops[countUpTo(stops, tick + whole + near) - 1];
  if (stop > tick && stop >= tick + whole - near) return { oddity, isValue: oddity < NO_VALUE, ticks: stop - tick };
  // A dotted eighth is written for the sake of the sixteenth that follows it, not of a rest.
  if (ticks === 18 * unit) oddity = NO_VALUE;
  return { oddity: oddity + LOOSE, isValue: oddity < NO_VALUE, ticks };
}

// The strikes with every key held for its whole value.
const ENOUGH_LENGTHS = 8;
function heldInFull(strikes, { bars, song: { ppq } }) {
  const unit = ppq / QUARTER;
  const last = bars[bars.length - 1];
  const barLines = [...bars.map((bar) => bar.tick), last.tick + (last.num * 4 * ppq) / last.den];
  const stops = {};
  const samples = {};
  for (const hand of HANDS) {
    const own = strikes.filter((strike) => strike[hand].length > 0);
    stops[hand] = Float64Array.from([...own.map((strike) => firstTick(strike[hand])), ...barLines]).sort();
    // What is shorter than a 32nd is a grace note, or has nothing to lose. A chord tells as much as a note does.
    const isTold = ({ dur }, i, chord) => dur >= 3 * unit && chord.findIndex((other) => other.dur === dur) === i;
    const notes = own.flatMap((strike) => strike[hand].filter(isTold));
    const every = Math.ceil(notes.length / 500); // so many are as good as all of them
    const oddityOf = (note) => (share) => wholeLength(note, share, stops[hand], unit).oddity;
    samples[hand] = notes.filter((_, i) => i % every === 0).map(oddityOf).map((oddityWith) => ({ asItIs: oddityWith(1), oddityWith }));
  }
  const sumOf = (oddities) => oddities.reduce((sum, oddity) => sum + oddity, 0);
  const isSenseless = (oddity) => oddity === SENSELESS;
  // The share that a sample tells of: a good part of it makes no sense as it is, and nearly all of that makes most sense with this share.
  const shareOf = (sample) => {
    const odd = sample.filter(({ asItIs }) => isSenseless(asItIs));
    let [best, least] = [1, Infinity];
    if (sample.length < ENOUGH_LENGTHS || odd.length < 0.3 * sample.length) return best;
    for (let percent = 98; percent >= 60; percent--) {
      const oddities = odd.map(({ oddityWith }) => oddityWith(percent / 100));
      const sum = sumOf(oddities);
      if (sum < least - 1e-9 && oddities.filter(isSenseless).length <= 0.2 * odd.length) [best, least] = [percent / 100, sum];
    }
    return best;
  };
  // Whether the share of the other hand does for a hand that tells of none: what ends before anything is struck makes far more sense
  // with it.
  const isShared = (sample, share) => {
    const loose = sample.filter(({ asItIs }) => asItIs >= LOOSE);
    return loose.length > 0 && sumOf(loose.map(({ oddityWith }) => oddityWith(share))) < sumOf(loose.map(({ asItIs }) => asItIs)) / 2;
  };
  const shares = { R: shareOf(samples.R), L: shareOf(samples.L) };
  const either = Math.min(shares.R, shares.L) < 1 ? Math.min(shares.R, shares.L) : shareOf([...samples.R, ...samples.L]);
  if (either === 1) return strikes;
  for (const hand of HANDS) if (shares[hand] === 1 && isShared(samples[hand], either)) shares[hand] = either;
  // Some keys are held in full, among the others: those that make more sense as they are.
  const inFull = (note, share, ends) => {
    const whole = wholeLength(note, share, ends, unit);
    const asItIs = wholeLength(note, 1, ends, unit);
    const isBetter = whole.oddity <= asItIs.oddity && (whole.isValue || !asItIs.isValue);
    return isBetter ? { ...note, dur: Math.round(whole.ticks) } : note;
  };
  const held = (notes, hand) => (shares[hand] < 1 ? notes.map((note) => inFull(note, shares[hand], stops[hand])) : notes);
  return strikes.map((strike) => ({ ...strike, R: held(strike.R, 'R'), L: held(strike.L, 'L') }));
}

// ----------------------------------------------------------------------------------- swing

// Where a piece swings, the second of two eighths comes late, after two thirds of the beat or a little less, and is written as an even
// eighth all the same. One share of the beat is looked for that does for the whole piece: nearly everything that is struck about the
// middle of a beat is close to it, and next to nothing is struck where the second of three or of four would be. Returns null, or the
// share, where a tick is once the eighths are even (placeOf), and how much longer that makes what is about it (stretch).
const SWUNG = [0.55, 0.7];
function swingOf(strikes, frames, placeOf) {
  const inTwos = ({ metre }) => metre.cells.filter(([, , , third]) => third === 8 * PARTS);
  const beats = Float64Array.from(frames.flatMap((frame) => inTwos(frame).map(([from]) => frame.origin + from)));
  // Which beat a place is in, and where in it, from 0 to 1.
  const within = (at) => {
    const beat = countUpTo(beats, at) - 1;
    return [beat, beat < 0 ? 1 : (at - beats[beat]) / BEAT];
  };
  const late = [];
  const others = new Set(); // the beats that have something in their first half, which are written as they are
  let early = 0;
  for (const { tick } of strikes) {
    const [beat, share] = within(placeOf(tick));
    if (share > 0.42 && share < 0.76) late.push(share);
    if (share <= 0.17 || share > 0.42) continue;
    others.add(beat);
    early++;
  }
  const share = late.sort((a, b) => a - b)[late.length >> 1];
  const isSwung = late.length >= 8 && share >= SWUNG[0] && share <= SWUNG[1] && early <= 0.15 * late.length;
  if (!isSwung || late.filter((one) => Math.abs(one - share) < 0.08).length < 0.75 * late.length) return null;
  const isEven = (beat, part) => part >= 1 || others.has(beat);
  return {
    share,
    placeOf: (tick) => {
      const at = placeOf(tick);
      const [beat, part] = within(at);
      if (isEven(beat, part)) return at;
      return beats[beat] + (BEAT / 2) * (part < share ? part / share : 1 + (part - share) / (1 - share));
    },
    stretch: (tick) => {
      const [beat, part] = within(placeOf(tick));
      return isEven(beat, part) ? 1 : 0.5 / (part < share ? share : 1 - share);
    },
  };
}

// ---------------------------------------------------------------------------------- places

// The grids a stretch of music may be read by, from the start of the stretch: `length` of it, at `cost`, with its
// places and what each of those costs. A cost is what the grid has to explain before it is believed, on the scale of
// the misfit below: about the logarithm of how rare it is. Everything binary is one grid; of the others `num` notes
// come in the time of `den`. Where people play, chance looks like a rare grid more often than it is one: `rare` is added to
// the cost there, and `least` strikes have to be there for it. `lonely` is added where a longer triplet explains it as well.
const grid = (length, cost, num, den, places, { rare = 0, least = 1, lonely = 0 } = {}) => ({
  length: length * PARTS,
  cost,
  num,
  den,
  rare,
  least,
  lonely,
  prices: new Map(places.map(([at, price]) => [Math.round(at * PARTS), price])),
});
const binaryPrice = (at, fine) => (at % 24 === 0 ? 0 : at % 12 === 0 ? 0.3 : at % 6 === 0 ? 0.9 : fine);
const binary = (length, fine) => grid(length, 0, 1, 1, Array.from({ length: length / 3 }, (_, i) => [3 * i, binaryPrice(3 * i, fine)]));
const equal = (length, cost, num, den, played) => {
  return grid(length, cost, num, den, Array.from({ length: num }, (_, i) => [(i * length) / num, i ? 0.2 : 0]), played);
};
// Thirds of a stretch. Those of a beat may fall into halves; those of more than a beat may not, or two broken triplets, each in a
// beat of its own, would be read as one that hides the beat between them.
const triplet = (length, cost, played) => {
  const third = length / 3;
  const halves = length > 24 ? [] : [0.5, 1.5, 2.5].map((at) => [at * third, 1.2]);
  return grid(length, cost, 3, 2, [[0, 0], [third, 0.2], [2 * third, 0.2], ...halves], played);
};
const TUPLETS = [
  // A single strike on a third of the beat is a note of a triplet that fills the beat, over plain eighths of the other hand.
  grid(12, 2.6, 3, 2, [[0, 0.3], [4, 0.3], [8, 0.3]], { rare: 1.4, lonely: 1.4 }),
  triplet(24, 2),
  grid(24, 6, 3, 2, Array.from({ length: 12 }, (_, i) => [2 * i, i % 2 ? 1 : i % 4 ? 0.6 : 0.2]), { rare: 1, least: 9 }),
  equal(24, 4.5, 5, 4, { rare: 1, least: 4 }),
  equal(24, 5.5, 7, 4, { rare: 2.5, least: 6 }),
  triplet(48, 3.2, { rare: 0.8 }),
  equal(48, 6, 5, 4, { rare: 1, least: 4 }),
  equal(48, 7, 7, 4, { rare: 2, least: 6 }),
  triplet(96, 5, { rare: 1 }),
];
const MIXED = 1.5; // for two hands that do not go by the same grid
const EMPTY_BEAT = 0.6; // for a tuplet with nothing on its first note
// For two things at one place, the first of which becomes a grace note: in one hand, or one in each hand, which is
// what is left where somebody does not strike quite together.
const GRACE = 2.5;
const GRACE_APART = 0.5;
const REACH = 4 * PARTS; // nothing moves farther than this to its place

// What the two hands go by in a stretch: its length and cost, the grid of each hand, and the places in order: where, and
// what each costs for a strike of the right hand (1), of the left (2) or of both (3).
const way = (R, L) => {
  const at = Float64Array.from(new Set([...R.prices.keys(), ...L.prices.keys()])).sort();
  const pricesR = Float64Array.from(at, (place) => R.prices.get(place) ?? Infinity);
  const pricesL = Float64Array.from(at, (place) => L.prices.get(place) ?? Infinity);
  const prices = [null, pricesR, pricesL, pricesR.map((price, i) => Math.max(price, pricesL[i]))];
  const cost = R === L || R.cost + L.cost === 0 ? R.cost : R.cost + L.cost + MIXED;
  return { length: R.length, cost, lonely: Math.max(R.lonely, L.lonely), R, L, at, prices };
};
// All the ways there are: `plain` by their length, for what falls into halves; `tuplets` by their length, those with a tuplet in one
// hand or in both. `fine` is the price of a 32nd, `extra` what a tuplet costs more than usual, `isPlayed` leaves five against
// three out.
const FINE = 3.2;
function waysOf({ fine = FINE, extra = 0, isPlayed = false } = {}) {
  const dearer = (tuplet) => {
    const { cost, R, L } = tuplet;
    return { ...tuplet, cost: Math.max(0.1, cost + extra + (isPlayed ? Math.max(R.rare, L.rare) : 0)) };
  };
  const plain = (length) => binary(length / PARTS, fine);
  return {
    plain: new Map([THIRTYSECOND, SIXTEENTH, EIGHTH].map((length) => [length, way(plain(length), plain(length))])),
    tuplets: new Map([EIGHTH, BEAT, HALF, WHOLE].map((length) => {
      const tuplets = TUPLETS.filter((tuplet) => tuplet.length === length);
      return [length, tuplets.flatMap((tuplet) => [
        way(tuplet, tuplet),
        way(tuplet, plain(length)),
        way(plain(length), tuplet),
        ...(isPlayed ? [] : tuplets.filter((other) => other !== tuplet).map((other) => way(tuplet, other))),
      ].map(dearer))];
    })),
  };
}
const WRITTEN_WAYS = waysOf();

// How far something is from where it is written, as a cost: the square, as long as it is what the playing is
// expected to be off by; then it grows more slowly, so that one stray note does not bend a whole beat.
const misfit = (off) => (off < 3 ? (off * off) / 2 : 3 * off - 4.5);

// Gives every strike its place, and says which stretches each hand goes through in tuplets. Two steps never get
// the same place unless the grid has no room for them: then the first is a grace note to the second.
function placeStrikes(strikes, frames, timing) {
  const { raw, sides } = timing;
  const places = new Float64Array(strikes.length);
  const tuplets = { R: [], L: [] };
  let { steps } = findWay(frames, timing, strikes.length);
  const beside = timing.exact ? null : besideTuplets(steps);
  if (beside) ({ steps } = findWay(frames, timing, strikes.length, beside));
  for (const { at, first, next, ways } of steps) {
    if (ways === null) {
      for (let i = first; i < next; i++) places[i] = Math.round(raw[i] / THIRTYSECOND) * THIRTYSECOND;
      continue;
    }
    alignStrikes(timing, at, first, next - first, ways, places);
    HANDS.forEach((hand, h) => {
      const { num, den, length } = ways[hand];
      if (num === 1) return;
      let used = false;
      for (let i = first; i < next; i++) if (sides[i] & (h + 1) && (places[i] - at) % THIRTYSECOND !== 0) used = true;
      if (used) tuplets[hand].push({ from: at, to: at + length, num, den });
    });
  }
  return { places, tuplets };
}

// Whoever plays in triplets goes on in triplets, however uneven one of them is. So a tuplet costs that much less where the same hand has
// another one like it right before, and once more where it has one right after. Returned as a function of a place and the ways from there
// on, or null where nothing is played in tuplets.
const BESIDE = 1.2;
function besideTuplets(steps) {
  const found = { R: new Map(), L: new Map() };
  for (const { at, ways } of steps) for (const hand of HANDS) if (ways[hand].num > 1) found[hand].set(at, ways[hand]);
  if (found.R.size + found.L.size === 0) return null;
  const isLike = (one, { num, length }) => one !== undefined && one.num === num && one.length === length;
  return (at, ways) => Math.max(...HANDS.map((hand) => {
    const own = ways[hand];
    return own.num > 1 ? [at - own.length, at + own.length].filter((place) => isLike(found[hand].get(place), own)).length * BESIDE : 0;
  }));
}

// The hands of somebody who plays are never quite together, and now and then one comes so late that a 32nd is the nearest place for it.
// Nobody would write that, or could hear it as a rhythm: both get the stronger of the two places. That is for two strikes that are
// alone at their places, and not for one that the chart counts to the bar before the other's.
const TOGETHER = 0.05; // seconds
function bringTogether({ tickToTime }, strikes, frames, { sides, graces, until }, places) {
  let f = 0;
  for (let i = 1; i < places.length; i++) {
    const [one, other] = [places[i - 1], places[i]];
    if (other - one !== THIRTYSECOND || sides[i] + sides[i - 1] !== 3 || graces[i] || graces[i - 1]) continue;
    if (places[i - 2] === one || places[i + 1] === other || until[i - 1] <= other) continue;
    if (tickToTime(strikes[i].tick) - tickToTime(strikes[i - 1].tick) > TOGETHER) continue;
    while (f + 1 < frames.length && frames[f + 1].from <= one) f++;
    places[i - 1] = places[i] = (one - frames[f].origin) % SIXTEENTH === 0 ? one : other;
  }
}

// The cheapest way through the first `count` strikes: { cost, steps }, with a step for every stretch in which something is
// struck: where it is, its strikes from `first` up to `next`, and the grids (null where all is on the 32nds to the tick).
//
// It goes through the piece eighth by eighth: from each eighth on, every grid that may start there is tried on what is
// struck in it. What is struck just before the end of a stretch may be meant for the start of the next one, so there is a
// way for either. But no bar line goes through a step, whose hands may each have a grid of its own: it is played as one. And none is left
// to the bar after the one that the chart counts it to.
// `beside` tells what a tuplet costs less at a place for what is around it.
const DIVIDED = 1000;
function findWay(frames, timing, count, beside = () => 0) {
  const { raw, steps: stepOf, ways: grids, until } = timing;
  // ahead[n]: the ways to the start of the cell that is n cells on, each with the first strike that has no place yet, what it
  // has cost, and the way before it.
  const ahead = Array.from({ length: 9 }, () => []);
  ahead[0].push({ next: 0, cost: 0, back: null });
  const reach = (cells, state) => {
    const front = ahead[cells];
    const i = front.findIndex((other) => other.next === state.next);
    if (i < 0) front.push(state);
    else if (state.cost < front[i].cost) front[i] = state;
  };
  const isInside = (i) => i > 0 && i < count && stepOf[i] >= 0 && stepOf[i - 1] === stepOf[i]; // a step, which begins before strike i
  let ends = 0; // the first strike at or after the end of the stretch tried last
  const attempt = (state, at, ways, cells, toBarLine, last, extra = 0) => {
    const to = at + ways.length;
    while (ends > 0 && raw[ends - 1] >= to) ends--;
    while (ends < count && raw[ends] < to) ends++;
    const inside = (last ? count : Math.max(ends, state.next)) - state.next;
    const tornAt = (i) => (toBarLine && (isInside(i) || until[i] <= to) ? DIVIDED : 0);
    if (inside === 0) {
      if (ways.cost === 0) reach(cells, tornAt(state.next) ? { ...state, cost: state.cost + DIVIDED } : state);
      return;
    }
    const costs = alignStrikes(timing, at, state.next, inside, ways, null);
    const base = state.cost + ways.cost + extra;
    for (let n = inside; n >= 0; n--) {
      if (costs[n] < Infinity && (!last || n === inside)) {
        const cost = base + costs[n] + tornAt(state.next + n);
        reach(cells, { next: state.next + n, cost, back: state, at, first: state.next, ways });
      }
      // A strike may be left to the next stretch only when it is close to its start.
      if (n > 0 && raw[state.next + n - 1] < to - REACH) break;
    }
  };
  for (let f = 0; f < frames.length; f++) {
    const { metre, origin, start, from: frameFrom, to: frameTo } = frames[f];
    const lastFrame = f === frames.length - 1;
    const [first, next] = timing.exact ? plainStrikes(timing, frameFrom, frameTo, count) : [0, -1];
    const calm = next >= 0 && ahead[0].find((state) => state.next === first);
    if (calm) {
      ahead[0] = [next > first ? { next, cost: calm.cost, back: calm, at: frameFrom, first, ways: null } : calm];
      continue;
    }
    for (const [cellFrom, cellTo, spans, third] of metre.cells) {
      if (cellTo <= start) continue;
      const from = Math.max(cellFrom, start);
      const at = origin + from;
      const front = ahead[0];
      // A pickup may start inside a cell, which leaves three quarters of it.
      const ways = grids.plain.get(cellTo - from) ?? { ...grids.plain.get(EIGHTH), length: cellTo - from };
      for (const state of front) {
        attempt(state, at, ways, 1, cellTo === metre.length, lastFrame && cellTo === metre.length);
        if (from !== cellFrom) continue;
        for (const length of spans) {
          for (const tuplet of grids.tuplets.get(length)) {
            const doubt = doubtOf(timing, state.next, count, at, tuplet, third) - beside(at, tuplet);
            const toBarLine = cellFrom + length === metre.length;
            if (doubt < Infinity) attempt(state, at, tuplet, length / EIGHTH, toBarLine, lastFrame && toBarLine, doubt);
          }
        }
      }
      ahead.shift();
      ahead.push([]);
    }
  }
  const [end] = ahead[0];
  const steps = [];
  for (let state = end; state.back; state = state.back) steps.push(state);
  return { cost: end.cost, steps: steps.reverse() };
}

// The strikes of a bar, from the first up to the one returned with it, if all of them and those around it are on the 32nds to
// the tick, each on its own: then there is nothing to search. Else the second number is -1.
function plainStrikes(timing, from, to, count) {
  const { raw, plain } = timing;
  const placeOf = (i) => Math.round(raw[i] / THIRTYSECOND) * THIRTYSECOND;
  let i = countUpTo(raw, from - REACH);
  let first = -1;
  let next = -1;
  for (; i < count && raw[i] < to + REACH; i++) {
    if (!plain[i]) return [0, -1];
    const place = placeOf(i);
    if (i > 0 && placeOf(i - 1) === place && isApart(timing, i - 1, i)) return [0, -1];
    if (first < 0 && place >= from) first = i;
    if (next < 0 && place >= to) next = i;
  }
  if (i === count && next < 0) next = count;
  if (next < 0) next = i;
  if (first < 0) first = next;
  return [first, next];
}

// Whether two strikes may not have one place: two steps may not, nor two strikes of the hand that is not practised. A step and what
// that hand strikes may, and so may the two hands of one step.
const isApart = ({ sides, steps, unpractised }, i, j) => (
  (steps[i] >= 0 && steps[j] >= 0 && steps[i] !== steps[j]) || (sides[i] & sides[j] & unpractised) !== 0
);

// What speaks against a tuplet from `at` on, beside its cost: Infinity where it cannot be what is played, because too little is struck
// there, by each hand that would play one, or because the plain grid explains it as cheaply; else what it costs more when all it
// has is a strike on a `third` of the beat.
function doubtOf(timing, next, count, at, { length, cost, lonely, R, L }, third) {
  const { exact, raw, plain, sides, graces, nearest, plainCost } = timing;
  let struck = 0;
  let right = 0;
  let left = 0;
  let off = false;
  let sum = 0;
  let before = -1;
  const to = at + length;
  for (let i = next; i < count && raw[i] < to; i++) {
    if (sides[i] === graces[i]) continue;
    if (nearest[i] === before) sum = Infinity;
    before = nearest[i];
    sum += plainCost[i];
    // What is at its end is meant for the next stretch.
    if (raw[i] > at + PARTS && raw[i] < to - PARTS) {
      struck++;
      if (sides[i] & 1) right++;
      if (sides[i] & 2) left++;
      if (!plain[i]) off = true;
    }
  }
  const doubt = lonely && isLonely(timing, next, count, at, R === L ? 3 : R.num > 1 ? 1 : 2, third) ? lonely : 0;
  if (!off || sum <= cost + doubt) return Infinity;
  // The first of the strikes may be missing, and in what was written one is enough: it is on its place to the tick.
  const enough = ({ num, least }, strikes) => num === 1 || strikes >= (exact ? 1 : Math.max(1, least - 1));
  if (R === L) return enough(R, struck) ? doubt : Infinity;
  // The two hands apart: only where both are busy, else it is no more than the same with the other hand silent.
  return right > 0 && left > 0 && enough(R, right) && enough(L, left) ? doubt : Infinity;
}

// Whether the hands in question (1, 2 or 3 for both) strike only once within an eighth, after its start, and that on a third of the beat.
function isLonely({ raw, sides }, next, count, at, hands, third) {
  let found = -1;
  for (let i = next; i < count && raw[i] < at + EIGHTH; i++) {
    if (raw[i] <= at + PARTS || !(sides[i] & hands)) continue;
    if (found >= 0) return false;
    found = i;
  }
  return found >= 0 && third > 0 && Math.abs(raw[found] - at - third) < 2 * PARTS;
}

// Puts `count` strikes from `first` on at the places of a grid that starts at `at`, in order and as cheaply as can be.
// Returns, for every n, what it costs to put n of them there (the rest is left to the next stretch). With `places`, all of
// them are put there and their places written into that list.
let costsOfAlign = new Float64Array(256);
function alignStrikes(timing, at, first, count, ways, places) {
  const { raw, strength, sides, graces } = timing;
  if (costsOfAlign.length <= count) costsOfAlign = new Float64Array(2 * count);
  const costs = costsOfAlign;
  const rows = ways.at.length;
  const from = places ? new Int32Array(rows * (count + 1)).fill(-1) : null;
  for (let n = 1; n <= count; n++) costs[n] = Infinity;
  costs[0] = 0;
  for (let row = 0; row < rows; row++) {
    const place = at + ways.at[row];
    // From the last to the first, so that nothing is put at this place twice.
    for (let n = count - 1; n >= 0; n--) {
      let cost = costs[n];
      if (cost === Infinity) continue;
      for (let i = n; i < count; i++) {
        const strike = first + i;
        const off = Math.abs(raw[strike] - place);
        const price = ways.prices[sides[strike]][row];
        if (off > REACH || price === Infinity) break;
        cost += misfit(off * strength[strike]);
        if (i === n) cost += price;
        // Two that may not have one place have it all the same, if need be: the first is a grace note then.
        for (let other = strike - 1; other >= first + n; other--) {
          if (!isApart(timing, other, strike)) continue;
          if (!graces[other]) cost += sides[other] & sides[strike] ? GRACE : GRACE_APART;
          break;
        }
        if (cost < costs[i + 1]) {
          costs[i + 1] = cost;
          if (from) from[row * (count + 1) + i + 1] = n;
        }
      }
    }
    if (row === 0 && ways.cost > 0) costs[0] = EMPTY_BEAT;
  }
  if (from) {
    let n = count;
    for (let row = rows - 1; row >= 0 && n > 0; row--) {
      const start = from[row * (count + 1) + n];
      if (start < 0) continue;
      while (n > start) places[first + --n] = at + ways.at[row];
    }
  }
  return costs;
}

// What a tick is on, to the tick: 2 for the sixteenths of its bar and the triplets, 1 for half of that, 0 for neither.
const nearnessOf = (ppq) => Math.max(0.6 * (BEAT / ppq), 0.06 * PARTS); // a tick or so: a millisecond at 120 BPM
function gridTest(frames, placeOf, ppq) {
  const near = nearnessOf(ppq);
  const starts = Float64Array.from(frames, (frame) => frame.from);
  return (tick) => {
    const at = placeOf(tick);
    const inBar = at - frames[Math.max(0, countUpTo(starts, at + near) - 1)].origin;
    const isOn = (step) => Math.abs(inBar - Math.round(inBar / step) * step) <= near;
    if (Math.abs(inBar) <= near) return 4;
    if (isOn(BEAT)) return 3;
    return isOn(SIXTEENTH) || isOn(8 * PARTS) ? 2 : isOn(THIRTYSECOND) || isOn(4 * PARTS) ? 1 : 0;
  };
}

// Where the strikes are against the grid, to the tick. `raw` is where each is, not rounded, `plain` whether that is on the 32nds, `onGrid`
// whether it is there or on the parts of a tuplet. `isWritten`: most of them are on the grid, as in a file that was written, not played.
function lookAtGrid(strikes, frames, placeOf, ppq) {
  const count = strikes.length;
  const end = frames[frames.length - 1].to;
  const near = nearnessOf(ppq);
  const raw = new Float64Array(count);
  const onGrid = new Uint8Array(count);
  const plain = new Uint8Array(count);
  const odd = new Uint8Array(count); // on a fifth or a seventh of the beat: 5 or 7
  let f = 0;
  let found = 0;
  for (let i = 0; i < count; i++) {
    raw[i] = Math.min(placeOf(strikes[i].tick), end - 1);
    while (f + 1 < frames.length && frames[f + 1].from <= raw[i] + near) f++;
    const at = Math.max(0, raw[i] - frames[f].origin);
    const isOn = (step) => Math.abs(at - Math.round(at / step) * step) <= near;
    if (isOn(THIRTYSECOND)) plain[i] = onGrid[i] = 1;
    else if (isOn(4 * PARTS)) onGrid[i] = 1;
    else odd[i] = isOn(BEAT / 5) ? 5 : isOn(BEAT / 7) ? 7 : 0;
    found += onGrid[i];
  }
  // One strike on a fifth of a beat is chance; two close together are a quintuplet.
  for (let i = 0; i < count; i++) {
    if (!odd[i]) continue;
    let alike = 0;
    for (let j = i; j >= 0 && raw[i] - raw[j] < BEAT; j--) if (odd[j] === odd[i]) alike++;
    for (let j = i + 1; j < count && raw[j] - raw[i] < BEAT; j++) if (odd[j] === odd[i]) alike++;
    if (alike >= 2) found += onGrid[i] = 1;
  }
  return { raw, plain, onGrid, near, isWritten: found >= (ppq < 96 ? 0.85 : 0.6) * count, isExact: found >= 0.95 * count };
}

// How closely places are to be taken. Returns the grids to look for (`ways`) and of every strike:
// - raw: where it is, not rounded; strength: how much that is to be believed (1 over what it may be off by)
// - plain: whether it is on the 32nds to the tick; nearest, plainCost: the nearest of them, and what it costs to put it there
// - sides: 1 for the right hand, 2 for the left, 3 for both; graces: those of them for which it is a grace note
// - steps: the index of its step, or -1; until: where the bar ends that it is written in at the latest
// and the side of the hand that is not practised, or 0. `exact` says that the file was written.
function timingOf({ hands }, strikes, { exact, ways, fine, raw, plain, strength, graces, until }) {
  const count = strikes.length;
  const sides = new Uint8Array(count);
  const steps = new Int32Array(count);
  const nearest = new Float64Array(count);
  const plainCost = new Float64Array(count);
  strikes.forEach(({ R, L, step }, i) => {
    sides[i] = (R.length ? 1 : 0) + (L.length ? 2 : 0);
    steps[i] = step;
    nearest[i] = Math.round(raw[i] / THIRTYSECOND) * THIRTYSECOND;
    plainCost[i] = misfit(Math.abs(raw[i] - nearest[i]) * strength[i]) + binaryPrice(nearest[i] / PARTS, fine);
  });
  const unpractised = { both: 0, right: 2, left: 1 }[hands];
  return { exact, ways, raw, plain, strength, sides, graces, steps, unpractised, nearest, plainCost, until };
}

// Where the bar begins and ends that the chart counts a strike to (see barsOf there), on the line of all places. Header, sections and loops
// go by that bar, and so every step is written in it. What the hand strikes that is not practised only keeps its turn among the steps.
function barsTold({ steps }, strikes, frames) {
  const bars = strikes.map(({ step }) => (step < 0 ? undefined : frames[steps[step].bar - frames[0].number]));
  const [from, until] = [new Float64Array(bars.length), new Float64Array(bars.length)];
  for (let i = 0; i < bars.length; i++) from[i] = bars[i]?.from ?? from[i - 1] ?? 0;
  for (let i = bars.length - 1; i >= 0; i--) until[i] = bars[i]?.to ?? until[i + 1] ?? Infinity;
  return { from, until };
}

// A file that was written is taken at its word; what is off the grid in it is taken as played by hand.
function timingWritten(chart, strikes, frames, found) {
  const { raw, plain, onGrid } = found;
  const { from, until } = barsTold(chart, strikes, frames);
  const graces = putOrnaments(chart, strikes, frames, { ...found, until });
  raw.forEach((at, i) => { raw[i] = Math.min(Math.max(at, from[i]), until[i] - 1); });
  const strength = Float64Array.from(onGrid, (on) => 1 / ((on ? 0.1 : 1.25) * PARTS));
  return timingOf(chart, strikes, { exact: true, ways: WRITTEN_WAYS, fine: FINE, raw, plain, strength, graces, until });
}

// For one that was played, the habits of the player are found first. They are those of a hand, and grace notes tell nothing of them; but
// what is a grace note depends on how evenly somebody plays. So the habits are found once more where there are any.
function timingPlayed(chart, strikes, frames, placeOf, swing) {
  const { song: { ppq }, tickToTime } = chart;
  const end = frames[frames.length - 1].to;
  // How much of a bar goes by in a second about a strike, and how much of the line of places. These are two things where the piece swings:
  // on one side of a late eighth there is more of the line than on the other, and what counts is on which side a chord is as a whole.
  const even = Float64Array.from(strikes, ({ tick }) => BEAT / (tickToTime(tick + ppq / 2) - tickToTime(tick - ppq / 2)));
  const stretchOf = (notes) => swing?.stretch(notes.reduce((sum, { tick }) => sum + tick, 0) / notes.length) ?? 1;
  const perSecond = even.map((parts, i) => parts * stretchOf([...strikes[i].R, ...strikes[i].L]));
  const mean = (notes) => Math.min(end - 1, notes.reduce((sum, note) => sum + placeOf(note.tick), 0) / notes.length);
  const { from, until } = barsTold(chart, strikes, frames);
  const raw = new Float64Array(strikes.length);
  const rolled = new Uint8Array(strikes.length); // the sides that roll
  strikes.forEach(({ R, L }, i) => {
    const struck = whereStruck([...R, ...L], placeOf, tickToTime);
    rolled[i] = struck.rolled;
    raw[i] = Math.max(i ? raw[i - 1] : 0, from[i], Math.min(end - 1, until[i] - 1, struck.place));
  });
  const habits = (graces, starts) => {
    const heard = [];
    strikes.forEach((strike, i) => HANDS.forEach((hand, h) => {
      const isHeard = strike[hand].length > 0 && !(graces && graces[i] & (h + 1)) && heard.length < 1000; // that many tell enough
      if (!isHeard) return;
      heard.push({ at: rolled[i] & (h + 1) ? raw[i] : mean(strike[hand]), perSecond: even[i] * stretchOf(strike[hand]) });
    }));
    return habitsOf(heard, frames, starts);
  };
  let { spread, fine, extra, sixteenths } = habits(null);
  const graces = playOrnaments(chart, strikes, raw, { placeOf, from, until, perSecond: even, spread, sixteenths, swing });
  if (graces.some(Boolean)) ({ spread, fine, extra } = habits(graces, [spread]));
  const strength = perSecond.map((parts) => 1 / Math.min(Math.max(spread * parts, 0.2 * PARTS), 2.2 * PARTS));
  const plain = new Uint8Array(strikes.length);
  const ways = waysOf({ fine, extra, isPlayed: true });
  return timingOf(chart, strikes, { exact: false, ways, fine, raw, plain, strength, graces, until });
}

// Grace notes are a few strikes of a hand (`most` of them) that follow each other so shortly that no value can be meant (`isShort` says
// whether one leads into another so), before one that is longer. Returned as { first, main }: the first of them and the longer one,
// by their indices. Where the other hand strikes between them, it is something else.
function gracesOf(strikes, hand, most, isShort) {
  const found = [];
  let first = -1; // the first of the short ones in hand
  let last = -1; // the last strike of the hand
  for (let i = 0; i <= strikes.length; i++) {
    if (i < strikes.length && strikes[i][hand].length === 0) continue;
    if (last >= 0 && i < strikes.length && isShort(last, i)) {
      if (first < 0) first = last;
    } else if (first >= 0) {
      let count = 0;
      for (let k = first; k < last; k++) if (strikes[k][hand].length) count++;
      if (count <= most && count === last - first) found.push({ first, main: last });
      first = -1;
    }
    last = i;
  }
  return found;
}

// Programs take the time for grace notes from what is before the beat, or they strike the first of them on it, with the other hand, and
// the note itself is late. Either way they and their note are meant for one place: the one of the two that the other hand has, or
// that is the stronger one of the bar. `graces` is marked with the sides that have them.
function putOrnaments(chart, strikes, frames, { raw, onGrid, near, until }) {
  const { tickToTime } = chart;
  const graces = new Uint8Array(strikes.length);
  const places = raw.slice(); // as they are played, while `raw` gets the places they are meant for
  let f = 0;
  const unitsOf = (i) => {
    while (f > 0 && frames[f].from > raw[i] + near) f--;
    while (f + 1 < frames.length && frames[f + 1].from <= raw[i] + near) f++;
    return (raw[i] - frames[f].origin) / PARTS;
  };
  const priceOf = (i) => (onGrid[i] ? binaryPrice(Math.round(unitsOf(i)), FINE) : Infinity);
  const isClose = (i) => {
    const at = unitsOf(i);
    return [3, 4].some((step) => Math.abs(at - Math.round(at / step) * step) < 0.25);
  };
  const timeFrom = (i, j) => tickToTime(strikes[j].tick) - tickToTime(strikes[i].tick);
  HANDS.forEach((hand, h) => {
    // From one strike of the hand to the next, or to the one before.
    const gapFrom = (i, way = 1) => {
      let k = i + way;
      while (k >= 0 && k < strikes.length && strikes[k][hand].length === 0) k += way;
      return k >= 0 && k < strikes.length ? Math.abs(places[k] - places[i]) : Infinity;
    };
    const isAtPace = (i, j) => Math.abs(timeFrom(i, j) - SMALL) < 0.0015;
    const isLetGo = (i, j) => strikes[i][hand].every(({ tick, dur }) => (
      tick + dur <= strikes[j].tick + LATE.written * (strikes[j].tick - strikes[i].tick)
    ));
    const isShort = (i, j) => {
      if (timeFrom(i, j) > ORNAMENT || !isLetGo(i, j)) return false;
      // A value that is meant has both its ends on the grid, or nearly; what has not is short by the clock, whatever the tempo.
      if (onGrid[i] && onGrid[j]) return raw[j] - raw[i] < THIRTYSECOND - 2 * near;
      return raw[j] - raw[i] < (isClose(i) && isClose(j) && !isAtPace(i, j) ? 2.5 : 5.5) * PARTS;
    };
    // At some tempi MuseScore puts them on the grid as well: at 116 BPM each is a 32nd. But then a longer note begins where only such
    // values lead to, and that is not meant.
    const small = gracesOf(strikes, hand, 3, (i, j) => isAtPace(i, j) && isLetGo(i, j)).filter(({ first, main }) => (
      priceOf(first) < 1 && priceOf(main) > 1 && Math.round(unitsOf(main)) % 8 !== 0 && gapFrom(main) > 1.8 * gapFrom(first)
    ));
    const other = HANDS[1 - h];
    const isJoined = (i) => strikes[i][other].length > 0
      || [strikes[i - 1], strikes[i + 1]].some((one) => one?.step >= 0 && one.step === strikes[i].step && one[other].length > 0);
    // A sixteenth that is held on while they come is the note that they take their time from, and none of them.
    const isBefore = (i, main) => priceOf(i) < 1 && priceOf(main) < Infinity
      && strikes[i][hand].some(({ tick, dur }) => tick + dur > strikes[i + 1].tick + 0.25 * (strikes[i + 1].tick - strikes[i].tick));
    for (const { first: from, main } of [...gracesOf(strikes, hand, 5, isShort), ...small]) {
      let first = isBefore(from, main) ? from + 1 : from;
      // Small notes are all as long as each other: a value before them that is clearly longer is none of them.
      while (main - first > 1 && gapFrom(first) > 1.3 * gapFrom(first + 1)) first++;
      // Where they are as long as 32nds, and what comes before or after them is hardly longer, they are 32nds.
      const long = gapFrom(first);
      if (long >= 2.5 * PARTS && Math.min(gapFrom(first, -1), gapFrom(main)) < 1.5 * long) continue;
      const [withFirst, withMain] = [first, main].map(isJoined);
      if (first === main || main - first > 4 || (withFirst && withMain)) continue;
      if (isOverLine(strikes, first, main, until)) continue;
      const isLate = withFirst || (!withMain && priceOf(first) < priceOf(main));
      const place = isLate ? first : main;
      for (let i = first; i <= main; i++) {
        if (i < main) graces[i] |= h + 1;
        [raw[i], onGrid[i]] = [raw[place], onGrid[place]];
      }
    }
  });
  return graces;
}

// Which small notes are struck before a bar line and lead over it is for the chart to say, which counts them to the bar after it then: no
// others do.
const isOverLine = (strikes, first, main, until) => strikes[main].step >= 0 && until[first] < until[main];

// In a file that was played, there is no grid to tell them by. They are known by standing alone: what comes before them is clearly
// farther away than the notes of a trill are from each other, and what comes after their note is as well. What does so at every turn is
// a rhythm, and so is what the other hand joins twice, or at the first of several. They and their note are where that is struck, and
// where the other hand strikes with them. From one to the next is less than four units, and less still where somebody plays so
// unevenly that a sixteenth might come out as short as that: how likely that is, is a matter of how many `sixteenths` the piece has (as a
// share of all strikes). One that swings has none, as good as, but its late eighths are short as well.
const OFTEN = 0.15;
const SURE = 5; // so many times the spread away is something else for sure
function playOrnaments(chart, strikes, raw, { placeOf, from, until, perSecond, spread, sixteenths, swing }) {
  const { tickToTime } = chart;
  const doubt = Math.min(SURE, 2 * Math.sqrt(1.3 + Math.log(1 + (swing ? 0 : 100 * sixteenths))));
  const graces = new Uint8Array(strikes.length);
  const timeOf = (notes) => {
    if (spreadOf(chart, notes) > AS_ONE) return tickToTime(firstTick(notes));
    return notes.reduce((sum, { tick }) => sum + tickToTime(tick), 0) / notes.length;
  };
  HANDS.forEach((hand, h) => {
    const other = HANDS[1 - h];
    const times = []; // of what this hand strikes
    const rank = new Int32Array(strikes.length); // which of these times is that of a strike
    strikes.forEach((strike, i) => {
      if (strike[hand].length) rank[i] = times.push(timeOf(strike[hand])) - 1;
    });
    const gapAt = (k) => (k > 0 && k < times.length ? times[k] - times[k - 1] : Infinity);
    // How long a step from one strike to the next is, on average from the first to the last of them, as a share of what it may be.
    const shareOf = (first, last) => {
      const most = Math.min(ORNAMENT, (4 * PARTS) / perSecond[first], SIXTEENTH / perSecond[first] - doubt * spread);
      return most > 0 ? (times[rank[last]] - times[rank[first]]) / (most * (rank[last] - rank[first])) : Infinity;
    };
    const isShort = (i, j) => {
      const until = times[rank[j]] + LATE.played * gapAt(rank[j]);
      return shareOf(i, j) < 1.2 && strikes[i][hand].every(({ tick, dur }) => tickToTime(tick + dur) <= until);
    };
    const found = gracesOf(strikes, hand, 3, isShort).filter(({ first, main }) => {
      if (shareOf(first, main) > 1) return false;
      const lateEighth = swing ? ((1 - swing.share) * BEAT) / perSecond[first] - SURE * spread : Infinity;
      if (times[rank[main]] - times[rank[first]] > lateEighth) return false;
      const joined = strikes.slice(first, main + 1).filter((strike) => strike[other].length);
      if (joined.length > 1 || (joined[0] === strikes[first] && main - first > 1)) return false;
      let longest = 0;
      for (let k = rank[first] + 1; k <= rank[main]; k++) longest = Math.max(longest, gapAt(k));
      return Math.min(gapAt(rank[first]), gapAt(rank[main] + 1)) > Math.max(1.8 * longest, 1.4 * ORNAMENT);
    });
    if (found.length > OFTEN * times.length) return;
    for (const { first, main } of found) {
      if (isOverLine(strikes, first, main, until)) continue;
      const chord = strikes.slice(first, main + 1).flatMap((strike) => strike[other]);
      const { place: struck } = whereStruck([...chord, ...strikes[main][hand]], placeOf, tickToTime);
      // Not later than their note was at first: `raw` never goes back.
      const place = Math.max(Math.min(struck, raw[main]), from[main], first ? raw[first - 1] : 0);
      for (let i = first; i <= main; i++) {
        if (i < main) graces[i] |= h + 1;
        raw[i] = place;
      }
    }
  });
  return graces;
}

// The habits of a player: `spread`, how far from its place a strike is as a rule (a standard deviation, in seconds), `fine`, the price
// of a 32nd in this piece, and `extra`, how much more than usual a triplet has to explain: both are dear where there are few. And how
// many of the strikes are `sixteenths`, off the eighths.
//
// Where in its beat every strike is, is taken as a mixture: so many are meant for the eighths, the sixteenths, the 32nds or the
// triplets, and all are off by the same spread. What fits best is found by going back and forth between the two: whose
// each strike is likely to be, and what that makes of the spread and the shares. To put every strike on the nearest place
// instead would always find a small spread and many 32nds.
const KINDS = [
  // What a strike may be meant for: the places of it in a beat of a quarter (the start of the next beat is one of them) and in an
  // eighth of a beat of three, how many different ones that is, and how large its share is as a rule.
  { [BEAT]: [0, 24], [EIGHTH]: [0, 12], count: 1, share: 0.4 },
  { [BEAT]: [12], [EIGHTH]: [], count: 1, share: 0.25 },
  { [BEAT]: [6], [EIGHTH]: [6], count: 1, share: 0.15 },
  { [BEAT]: [18], [EIGHTH]: [], count: 1, share: 0.15 },
  { [BEAT]: [3, 9, 15, 21], [EIGHTH]: [3, 9], count: 4, share: 0.02 },
  { [BEAT]: [8, 16], [EIGHTH]: [4, 8], count: 2, share: 0.03 },
];
// What is known before the first strike is heard counts as much as so many strikes would: of the shares, and of the spread.
const SHARES_GRANTED = 80;
const SPREAD_GRANTED = 12;
const USUAL_SPREAD = 0.015; // seconds
const FAR = 36; // six times the spread, squared: a place that is farther away than that is not the one that was meant
function habitsOf(heard, frames, starts = [0.008, 0.02, 0.035]) {
  const count = heard.length;
  const within = new Float64Array(count); // where in its beat a strike is, in units
  const beats = new Array(count);
  let f = 0;
  heard.forEach(({ at }, i) => {
    while (f > 0 && frames[f].from > at) f--;
    while (f + 1 < frames.length && frames[f + 1].from <= at) f++;
    const { metre, origin } = frames[f];
    beats[i] = metre.cells.some(([, , spans]) => spans.includes(BEAT)) ? BEAT : EIGHTH;
    within[i] = ((at - origin) % beats[i]) / PARTS;
  });
  const chances = new Float64Array(KINDS.length); // that a strike is meant for each of these, and how far off it is then
  const offs = new Float64Array(KINDS.length);
  let best = null;
  for (const start of starts) {
    let spread = start;
    let shares = KINDS.map(({ share }) => share);
    let fit = 0;
    for (let turn = 0; turn < 12; turn++) {
      const sums = KINDS.map(({ share }) => SHARES_GRANTED * share);
      let square = SPREAD_GRANTED * USUAL_SPREAD ** 2;
      fit = -0.5 * SPREAD_GRANTED * (USUAL_SPREAD / spread) ** 2 - SPREAD_GRANTED * Math.log(spread);
      KINDS.forEach(({ share }, k) => {
        fit += SHARES_GRANTED * share * Math.log(shares[k]);
      });
      const variance = spread * spread;
      for (let i = 0; i < count; i++) {
        const unit = heard[i].perSecond / PARTS;
        let all = 1e-6;
        for (let k = 0; k < KINDS.length; k++) {
          const places = KINDS[k][beats[i]];
          chances[k] = 0;
          offs[k] = 0;
          for (let p = 0; p < places.length; p++) {
            const seconds = (within[i] - places[p]) / unit;
            const far = (seconds * seconds) / variance;
            if (far > FAR) continue;
            const chance = (Math.exp(-0.5 * far) * shares[k]) / (KINDS[k].count * spread);
            chances[k] += chance;
            offs[k] += chance * seconds * seconds;
          }
          all += chances[k];
        }
        for (let k = 0; k < KINDS.length; k++) {
          sums[k] += chances[k] / all;
          square += offs[k] / all;
        }
        fit += Math.log(all);
      }
      const total = sums.reduce((sum, value) => sum + value, 0);
      shares = sums.map((sum) => sum / total);
      spread = Math.sqrt(square / (count + SPREAD_GRANTED));
    }
    if (!best || fit > best.fit) best = { fit, spread, shares };
  }
  const { spread, shares } = best;
  const [beatsShare, eighths, second, fourth, fine, triplets] = shares;
  // A triplet has one or two strikes on its own places, a beat that falls into halves about as many off its start.
  const chance = triplets / (triplets + eighths + second + fourth + fine);
  // Of the sixteenths, those that were heard and not only granted.
  const granted = (KINDS[2].share + KINDS[3].share) * SHARES_GRANTED;
  const sixteenths = ((second + fourth) * (count + SHARES_GRANTED) - granted) / Math.max(1, count);
  return {
    spread,
    sixteenths: Math.max(0, sixteenths),
    fine: Math.min(6, Math.max(2, Math.log((beatsShare + eighths) / 2 / (fine / 4)))),
    extra: Math.min(3, Math.max(-1.5, Math.log((1 - chance) / chance) - 2)),
  };
}

// --------------------------------------------------------------------------------- strokes

// What one hand strikes, in order: { at, raw, step, strike, grace, rolled, short, rings, notes }, each note as { midi, end, sounds, free,
// again }: where it is let go, on the line of all places, how long it sounds, whether its end has still to be brought to the grid, and the
// place where the hand strikes the key again, which it cannot be held beyond. `rings` is where the last of them stops to sound. What is
// played sounds on where the pedal is down. `short` is known later (see roundEnds).
function strokesOf(hand, practised, strikes, places, timing, placeOf, isRolled, pedal) {
  const strokes = [];
  const again = new Array(128).fill(null); // where each key is struck next, { raw, at }: it has to come up before that
  // The time that grace notes take from what is before them, which is held through it on paper: from the first of them, and a little
  // before that, to the place they have.
  let taken = null;
  let main = null; // where the note that grace notes belong to is struck
  for (let i = strikes.length - 1; i >= 0; i--) {
    const strike = strikes[i];
    const struck = strike[hand];
    if (struck.length === 0) continue;
    const raw = timing.raw[i];
    const isOrnament = timing.graces[i] & (hand === 'R' ? 1 : 2);
    if (isOrnament) taken = { from: placeOf(firstTick(struck)) - THIRTYSECOND, to: raw };
    else main = placeOf(firstTick(struck));
    const notes = struck.map(({ midi, tick, dur }) => {
      const next = again[midi];
      const letGo = placeOf(tick + dur);
      let end = next ? Math.min(letGo, next.raw) : letGo;
      if (taken && end >= taken.from && end < taken.to) end = taken.to;
      // A small note that is let go by the time its main note is struck is not held into it, wherever on paper that is.
      if (isOrnament && end > raw && end <= main + PARTS) end = raw;
      const sounds = Math.max(end, timing.exact ? letGo : placeOf(pedal(tick + dur))) - raw;
      return { midi, end, sounds, free: true, again: next ? next.at : Infinity };
    });
    for (const { midi } of notes) again[midi] = { raw, at: places[i] };
    // What was let go when this was struck had all of its time.
    if (taken && !isOrnament) taken.from = Math.max(taken.from, raw + PARTS);
    // Of what a hand strikes at one place, the last is written there and the others are grace notes. Two steps of which each hand has
    // one are a chord that somebody has not struck quite together: both are written there.
    let grace = false;
    for (let j = i + 1; j < strikes.length && places[j] === places[i]; j++) if (strikes[j][hand].length > 0) grace = true;
    const rings = placeOf(pedal(struck.reduce((last, { tick, dur }) => Math.max(last, tick + dur), 0)));
    const step = practised ? strike.step : -1;
    strokes.push({ at: places[i], raw, step, strike: i, grace, rolled: isRolled(struck), short: false, rings, notes });
  }
  return strokes.reverse();
}

// When what is let go at a tick stops to sound: at once, or when the pedal comes up.
function pedalOf({ pedal = [] }) {
  const downs = Float64Array.from(pedal, (span) => span.down);
  return (tick) => Math.max(tick, pedal[countUpTo(downs, tick) - 1]?.up ?? 0);
}

// Which chords are rolled. In a file that was written it is every chord whose notes do not start together. When people play,
// no chord does: there it is one that is spread far wider than most, from one end to the other, and wide enough to be heard. In
// both it is each that a hand takes its time for, however many of them there are.
const ROLL = 0.03; // seconds
function rollTest(strikes, chart, { exact }) {
  const { song: { ppq } } = chart;
  const spreads = exact ? new Array(8).fill(0) : []; // a few chords that are rolled do not make it usual in what was written
  for (const { R, L } of strikes) {
    for (const notes of [R, L]) if (notes.length > 1 && spreadOf(chart, notes) <= AS_ONE) spreads.push(lastTick(notes) - firstTick(notes));
  }
  const typical = spreads.length ? spreads.sort((a, b) => a - b)[spreads.length >> 1] : 0;
  const steady = (notes) => {
    const ticks = [...notes].sort((a, b) => a.midi - b.midi).map((note) => note.tick);
    return ticks.every((tick, i) => i === 0 || tick >= ticks[i - 1]) || ticks.every((tick, i) => i === 0 || tick <= ticks[i - 1]);
  };
  return (notes) => {
    const spread = spreadOf(chart, notes);
    if (spread > AS_ONE) return true;
    if (notes.length < 2 || lastTick(notes) - firstTick(notes) <= Math.max(ppq / 100, 4 * typical)) return false;
    return exact && typical === 0 ? true : steady(notes) && (exact || spread > ROLL);
  };
}

// Brings the end of every note to the strike of the same hand that it belongs to, where there is one: a note that ends a
// little before the next strike is written up to it, and one that is let go a little after is not held into it. What ends
// anywhere else stays free until it is known in which voice it is (roundEnds).
function settleEnds(strokes, other, { exact }) {
  const raws = Float64Array.from(strokes, (stroke) => stroke.raw);
  // Less than a sixteenth is no rest and no overlap. By hand, long notes are let go still earlier and later than that.
  const least = 5.5 * PARTS;
  const looseness = (length) => (exact ? least : Math.min(Math.max(least, 0.3 * length), 9 * PARTS));
  const legato = !exact || !areEndsMeant(strokes) ? findLegato(strokes, raws, exact) : [];
  strokes.forEach(({ raw, notes }, i) => {
    for (const keys of letGoTogether(notes)) {
      const { end } = keys[keys.length - 1];
      const slack = looseness(end - raw);
      let next = i + 1;
      if (next < raws.length && raws[next] < end) next = countUpTo(raws, end - 1e-6);
      const over = next - 1 > i ? end - raws[next - 1] : Infinity;
      const gap = next < raws.length ? raws[next] - end : Infinity;
      // Two that are let go together before a rest are held up to there both.
      const isAlongside = over > 3 * PARTS && Math.abs(lastEnd(strokes[next - 1].notes) - end) < over;
      // What a hand holds over an accompaniment it lets go early, as it does all long notes, and not because a key of that comes once more.
      const isAgain = ({ midi }) => strokes.slice(i + 1, next - 1).some((stroke) => stroke.notes.some((note) => note.midi === midi));
      const isHeldOn = !exact && over > 3 * PARTS && (gap < slack || next === raws.length) && strokes[next - 1].notes.every(isAgain);
      let place = null;
      if (legato[i] && next > i + 1) place = strokes[i + 1].at;
      else if (over < slack && over <= gap && !isAlongside && !isHeldOn) place = strokes[next - 1].at;
      else if (gap < slack) place = strokes[next].at;
      for (const note of keys) [note.end, note.free] = [place ?? end, place === null];
    }
    if (notes.length > 1 && notes.some((note) => note.end !== notes[0].end)) settleChord(notes, strokes, other, least);
    // A key that is struck again is let go by then, whatever the others of its chord do.
    for (const note of notes) if (note.end > note.again) [note.end, note.free] = [note.again, false];
  });
}

// The keys of a chord in groups that come up together, within a 32nd, each in the order in which they do: where the last of a group ends,
// all of it does.
function letGoTogether(notes) {
  if (notes.every(({ end }) => end === notes[0].end)) return [notes];
  const groups = [];
  let last = -Infinity;
  for (const note of [...notes].sort((a, b) => a.end - b.end)) {
    if (note.end - last >= THIRTYSECOND) groups.push([]);
    groups[groups.length - 1].push(note);
    last = note.end;
  }
  return groups;
}

// Whether the ends of a hand are as exact as its starts. Programs that put on the grid what was played often move the starts only. What
// is held into another note tells: if it was written so, it ends on the grid.
function areEndsMeant(strokes) {
  let over = 0;
  let meant = 0;
  for (let i = 0; i + 1 < strokes.length; i++) {
    for (const { end } of strokes[i].notes) {
      if (end < strokes[i + 1].raw + PARTS) continue;
      over++;
      if (isOnGrid(end) || isOnGrid(end, 4 * PARTS)) meant++;
    }
  }
  return 2 * meant >= over;
}

// Which strokes are held into the next one because they are played legato, which is no second voice. People do that up to half of the
// next note and more, and all of it where the notes are short. A bass note that is held under what follows it looks much the same,
// but there the other keys of the stroke are let go in time, or every other stroke is held like that and those between are not. With
// exact starts, what is held for nearly all of the next note is meant so, since programs that write files let go a little early, and
// legato is only what happens one time after the other.
function findLegato(strokes, raws, exact) {
  // How much of the next note is over when the last key of a stroke is let go; 0 if that is not, or cannot be, legato.
  const shares = strokes.map(({ notes }, i) => {
    if (i + 1 === strokes.length) return 0;
    const next = raws[i + 1];
    const step = Math.min(1.25 * (next - raws[i]), (raws[i + 2] ?? Infinity) - next);
    const over = lastEnd(notes) - next;
    if (over <= 0 || notes.some(({ end }) => over - Math.max(0, end - next) > 0.5 * step)) return 0;
    return over < (step < 8 * PARTS && !exact ? 1.3 * step : Math.min(0.7 * step, 9 * PARTS)) ? over / step : 0;
  });
  return shares.map((share, i) => {
    if (share === 0) return false;
    const beside = Math.max(shares[i - 1] ?? 0, shares[i + 1] ?? 0);
    const beyond = Math.max(shares[i - 2] ?? 0, shares[i + 2] ?? 0);
    return exact ? beside > 0.05 : beside > 0.2 || share <= 0.5 || beyond <= 0.5;
  });
}

const isOnGrid = (place, step = THIRTYSECOND) => Math.abs(place - Math.round(place / step) * step) < 0.15 * PARTS;

// The keys of a chord that are let go within a sixteenth of one another are let go together. And a key that is let go only
// because the other hand strikes it is written as long as the rest of its chord: that is how it is played, and the key
// sounds on all the same.
function settleChord(notes, own, other, loose) {
  const byEnd = [...notes].sort((a, b) => a.end - b.end);
  for (let from = 0; from < byEnd.length; ) {
    let to = from + 1;
    // What has no strike to end with after one that has is held longer than that.
    const isLonger = (note, other) => note.end - other.end >= loose || (note.free && !other.free);
    while (to < byEnd.length && !isLonger(byEnd[to], byEnd[to - 1])) to++;
    const alike = byEnd.slice(from, to);
    const settled = alike.filter((note) => !note.free);
    const end = settled.length ? settled[settled.length - 1].end : alike.reduce((sum, note) => sum + note.end, 0) / alike.length;
    for (const note of alike) [note.end, note.free] = [end, settled.length === 0];
    from = to;
  }
  const last = byEnd[byEnd.length - 1];
  for (const note of byEnd) {
    if (note.end >= last.end) break;
    // Where the hand itself strikes something then, it is a voice that moves on.
    if (strikesNear(other, note.midi, note.end) && !strikesNear(own, null, note.end)) [note.end, note.free] = [last.end, last.free];
  }
}

function strikesNear(strokes, midi, at) {
  const [from, to] = [at - SIXTEENTH / 2, at + SIXTEENTH / 2];
  for (let i = countWhile(strokes, ({ raw }) => raw <= from); i < strokes.length && strokes[i].raw < to; i++) {
    if (midi === null || strokes[i].notes.some((note) => note.midi === midi)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------- voices

// Where the last of some notes is let go.
function lastEnd(notes) {
  let { end } = notes[0];
  for (let i = 1; i < notes.length; i++) if (notes[i].end > end) ({ end } = notes[i]);
  return end;
}

// Where three things or more are held at once again and again, it is a broken chord whose keys stay down. That is written as a line
// which goes on with every strike, and one note that is held meanwhile: one from a strong place, the bass note as a rule. So every
// other note that takes part in it is let go at the next strike.
function thinOut(strokes, frames) {
  const count = strokes.length;
  const ends = strokes.map(({ notes }) => lastEnd(notes));
  const crowd = new Uint32Array(count + 2); // how many strokes are still held when one comes
  for (let i = 0; i < count; i++) for (let j = i + 1; j < count && strokes[j].at < ends[i]; j++) crowd[j]++;
  const starts = frames.map((frame) => frame.from);
  const levelOf = (i) => {
    const { metre, origin } = frames[countUpTo(starts, strokes[i].at) - 1];
    return metre.levels[(strokes[i].at - origin) / THIRTYSECOND] ?? 9; // a place that only a tuplet has is a weak one
  };
  // Whether it is held over two strikes or more, none of them at a stronger place than its own; one beat may be held over another.
  const mayBeHeld = (i) => {
    const level = levelOf(i);
    const least = level < 3 ? level - 1 : level;
    let j = i + 1;
    for (; j < count && strokes[j].at < ends[i]; j++) if (levelOf(j) < least) return false;
    return j - i > 2;
  };
  // Whether two others are held with it at any time.
  const isCrowded = (i) => {
    if (crowd[i] > 1) return true;
    for (let j = i + 1; j < count && strokes[j].at < ends[i]; j++) if (crowd[j] > 1) return true;
    return false;
  };
  for (let from = 0; from < count; ) {
    let to = from;
    let crowded = 0;
    for (; crowd[to] > 1 || (crowded && crowd[to + 1] > 1); to++) if (crowd[to] > 1) crowded++;
    if (crowded > 1) {
      let first = from;
      while (first > 0 && ends[first - 1] > strokes[from].at) first--;
      let until = -Infinity; // how long the note in hand is held
      for (let i = first; i < to && i + 1 < count; i++) {
        if (strokes[i].at >= until && mayBeHeld(i)) until = ends[i];
        else if (isCrowded(i)) for (const note of strokes[i].notes) letGo(note, strokes[i + 1].at);
      }
    }
    from = Math.max(to, from + 1);
  }
}

function letGo(note, at) {
  if (note.end > at) [note.end, note.free] = [at, false];
}

// Divides what a hand strikes between two voices: the lower notes of a stroke may go to the lower voice, which makes two strokes of
// it. All of them go to the upper one as long as nothing is held while something else is struck.
function divide(strokes) {
  const splits = new Uint8Array(strokes.length); // how many notes of each stroke go to the lower voice
  for (let from = 0; from < strokes.length; ) {
    let to = from + 1;
    let until = lastEnd(strokes[from].notes);
    for (; to < strokes.length && strokes[to].at < until; to++) until = Math.max(until, lastEnd(strokes[to].notes));
    if (to - from > 1) divideRun(strokes, from, to, splits);
    from = to;
  }
  const upper = [];
  const lower = [];
  strokes.forEach((stroke, i) => {
    const { notes } = stroke;
    const split = splits[i];
    if (split === 0) upper.push(stroke);
    else if (split === notes.length) lower.push(stroke);
    else {
      upper.push({ ...stroke, notes: notes.slice(split) });
      lower.push({ ...stroke, notes: notes.slice(0, split) });
    }
  });
  // In a voice, a note is held up to the next one at most.
  for (const voice of [upper, lower]) {
    for (let i = 0; i + 1 < voice.length; i++) {
      const { at } = voice[i + 1];
      if (lastEnd(voice[i].notes) <= at) continue;
      for (const note of voice[i].notes) letGo(note, at);
    }
  }
  return [upper, lower];
}

// Divides strokes that hang together, each holding on into another. The first thing is that as little as possible has to be
// let go too soon: with two voices that is nothing, unless three things are held at once (there is never a third voice).
// Among the ways that are left, those are better that cross less and tear fewer chords apart.
function divideRun(strokes, from, to, splits) {
  let states = [{ lost: 0, cost: 0, up: null, down: null, back: null, split: 0 }];
  for (let i = from; i < to; i++) {
    const { notes } = strokes[i];
    const reached = [];
    for (const state of states) {
      for (let split = 0; split <= notes.length; split++) {
        // Keys that are let go together stay together.
        if (split > 0 && split < notes.length && notes[split - 1].end === notes[split].end) continue;
        reached.push(joined(state, strokes[i], strokes[i - 1], split));
      }
    }
    reached.sort(byCost);
    // Ways that hold the same keys from here on are one way.
    states = [];
    for (const state of reached) {
      if (states.length === 12) break;
      if (!states.some((other) => sameHold(other.up, state.up) && sameHold(other.down, state.down))) states.push(state);
    }
  }
  let state = states.sort(byCost)[0];
  for (let i = to - 1; i >= from; i--) {
    splits[i] = state.split;
    state = state.back;
  }
}

const byCost = (a, b) => a.lost - b.lost || a.cost - b.cost;
const sameHold = (a, b) => a === b || (a !== null && b !== null && a.stroke === b.stroke && a.from === b.from && a.to === b.to);

// The way `state` goes on when the lower `split` notes of a stroke go to the lower voice and the others to the upper one. `before` is
// the stroke before it.
function joined(state, stroke, before, split) {
  const { at, notes } = stroke;
  const up = split < notes.length ? { stroke, from: split, to: notes.length } : state.up;
  const down = split > 0 ? { stroke, from: 0, to: split } : state.down;
  let { lost } = state;
  if (split < notes.length) lost += loss(state.up, up, state.down, before);
  if (split > 0) lost += loss(state.down, down, state.up, before);
  // Two voices are more to read than one, a chord torn in two more than one that is not, and still more one that is not torn
  // where some of its keys are let go before the others: those are tied on. The lower voice by itself is odd.
  const upper = held(up, at);
  const lower = held(down, at);
  let cost = state.cost;
  if (upper.length && lower.length) cost += 0.1;
  if (split > 0 && split < notes.length) cost += 0.2;
  for (let i = 1; i < notes.length; i++) if (i !== split && notes[i].end !== notes[i - 1].end) cost += 0.4;
  if (split === notes.length && upper.length === 0) cost += 0.4;
  let crossed = 0;
  for (const low of upper) for (const high of lower) if (high > low) crossed++;
  if (crossed) cost += 0.4 + (0.8 * crossed) / (upper.length * lower.length);
  return { lost, cost, up, down, back: state, split };
}

// The keys a voice still holds at a place, struck there or before.
function held(hold, at) {
  const keys = [];
  if (!hold) return keys;
  const { stroke, from, to } = hold;
  for (let i = from; i < to; i++) if (stroke.at >= at || stroke.notes[i].end > at) keys.push(stroke.notes[i].midi);
  return keys;
}

function isHeld(hold, at) {
  if (hold) for (let i = hold.from; i < hold.to; i++) if (hold.stroke.notes[i].end > at) return true;
  return false;
}

// How much it is to cut off what a voice holds when `next` is struck in it, while the `other` voice goes on. What was struck just
// before is one note of a line that moves, and the reader takes it for that. What has been held meanwhile is more of a loss: all of
// that counts for every key, and what is left of it, so that it is cut off as late as can be, but from four beats on hardly any more.
// And what is struck should be near what it cuts off. So the bass note of a broken chord is held and the others go on in eighths, even
// if all keys stay down. Nothing is cut off without need: when the other voice is free, or holds no more than the rest of the same
// chord, there is a way without.
function loss(hold, next, other, before) {
  if (!hold) return 0;
  const { at, notes } = next.stroke;
  let most = 0;
  let sum = 0;
  let leap = 16;
  for (let i = hold.from; i < hold.to; i++) {
    const { midi, end } = hold.stroke.notes[i];
    if (end <= at) continue;
    const beats = (end - at) / BEAT;
    const cost = 1 + (hold.stroke === before ? 0.7 : 1) * Math.min(4, beats) + beats / 100;
    if (cost > most) most = cost;
    sum += cost;
    for (let j = next.from; j < next.to; j++) leap = Math.min(leap, Math.abs(notes[j].midi - midi));
  }
  if (most === 0) return 0;
  const needless = !isHeld(other, at) || other.stroke === hold.stroke;
  return (needless ? 100 : 0) + most + 0.25 * (sum - most) + 0.25 * leap;
}

// How much of the time to the next strike may be silent before that is a rest, in what was played. Keys are let go early, by a third of a
// note and more, and everybody does that in a way of their own: it is a little more than this hand does three times in four. What was
// written is taken at its word.
const LEAST_EARLY = 0.2;
const MOST_EARLY = 0.46;
function earlyOf(strokes, { exact }) {
  if (exact) return 0;
  const shares = [];
  for (let i = 0; i + 1 < strokes.length; i++) {
    const silent = (strokes[i + 1].raw - lastEnd(strokes[i].notes)) / (strokes[i + 1].raw - strokes[i].raw);
    // Much less than nothing is a note that is held under others, and says no more than a rest does.
    if (silent > -0.6 && silent < MOST_EARLY) shares.push(silent);
  }
  const usual = shares.length ? shares.sort((a, b) => a - b)[Math.floor(0.75 * shares.length)] : 0;
  return Math.min(MOST_EARLY, Math.max(LEAST_EARLY, 1.25 * usual + 0.06));
}

// Which strokes of a voice are struck short: those that are let go in the middle of an eighth, or of what else is their value. Where a
// rest follows, that says as much by itself (see roundEnds). But a hand holds one key a little longer than the next and means them alike,
// since a passage is played short or it is not: so each stroke goes with most of those around it, unless it is held for nearly all of its
// time. A sixteenth leaves no room for a rest behind it; that it is short is told only where it is written so (see areCutAlike).
const AROUND = 3;
const SHORT = 0.6; // of the value
const NEARLY_SHORT = 0.8;
function struckShort(voice, to, eighthAt) {
  const strokes = voice.map(({ at, grace, notes }, i) => {
    const eighth = eighthAt(at);
    const value = Math.min(eighth, (voice[i + 1]?.at ?? to) - at);
    const share = grace ? 1 : Math.min(1, soundOf(notes) / value);
    return { share, most: value === eighth ? NEARLY_SHORT : 2 * value === eighth ? SHORT : 0 };
  });
  const isShort = ({ share }) => share < SHORT;
  return strokes.map(({ share, most }, i) => {
    if (share >= most) return false;
    const around = strokes.slice(Math.max(0, i - AROUND), i + AROUND + 1);
    return around.filter(isShort).length > around.length / 2;
  });
}

// Whether a program has written what a voice holds for half of a sixteenth or so: then most of it is cut to the same share, to the tick, as
// no hand does it. Exact starts do not tell, since what was played is often put on the grid without its ends.
function areCutAlike(voice, eighthAt) {
  const shares = voice.map(({ at, notes }) => (2 * soundOf(notes)) / eighthAt(at));
  const cut = shares.filter((share) => share < SHORT).sort((a, b) => a - b);
  const usual = cut[cut.length >> 1];
  return cut.filter((share) => Math.abs(share - usual) < 0.01).length > cut.length / 2;
}

const soundOf = (notes) => notes.reduce((most, { sounds }) => Math.max(most, sounds), 0);

// Brings the ends that are still free to the grid: the sixteenths of the beat they are in, or the parts of the tuplet the hand
// has there. An end that is only a little short of a stronger place is written up to it, the longer the note the more:
// programs and people both let go of long notes early. In what was played, the last keys of a stroke that come up `early` are held up to
// the next strike of their voice, or up to the bar line, whatever was struck meanwhile. A beat of silence is a rest in any case, unless
// the pedal is down. What is struck short is a sixteenth, and `short` if it was written to be held for half of that only.
function roundEnds(voice, frames, tuplets, timing, early) {
  const starts = tuplets.map(({ from }) => from);
  const tupletAt = (place) => {
    const tuplet = tuplets[countUpTo(starts, place) - 1];
    return tuplet && place < tuplet.to ? tuplet : null;
  };
  // How long an eighth is at a place: 12 units, 8 in a triplet.
  const eighthAt = (place) => {
    const tuplet = tupletAt(place);
    if (!tuplet) return EIGHTH;
    let part = (tuplet.to - tuplet.from) / tuplet.num;
    while (part > EIGHTH) part /= 2;
    while (part <= SIXTEENTH) part *= 2;
    return part;
  };
  const shorts = struckShort(voice, frames[frames.length - 1].to, eighthAt);
  const cutAlike = timing.exact && areCutAlike(voice, eighthAt);
  // Where a note at `at` ends that has a rest before the next one: a sixteenth before that. In a tuplet it is the last of its own places
  // that leaves as much, or the first there is after the note.
  const beforeRest = (next, at) => {
    const end = next - SIXTEENTH;
    const tuplet = tupletAt(end);
    if (!tuplet) return tupletAt(next - PARTS)?.from ?? end;
    let part = (tuplet.to - tuplet.from) / tuplet.num;
    while (part > SIXTEENTH) part /= 2;
    const placeOf = (count) => tuplet.from + count * part;
    return Math.min(next, placeOf(Math.max(Math.floor((end - tuplet.from) / part), Math.floor((at - tuplet.from) / part) + 1)));
  };
  let f = 0;
  voice.forEach((stroke, i) => {
    const { at, raw, grace, rings, notes } = stroke;
    const next = voice[i + 1]?.at ?? frames[frames.length - 1].to;
    while (f + 1 < frames.length && frames[f + 1].from <= at) f++;
    if (shorts[i]) {
      const sixteenth = eighthAt(at) / 2;
      // From an odd place, as the second 32nd of a beat, it would end where nothing can end.
      if ((at - (tupletAt(at)?.from ?? frames[f].origin)) % sixteenth === 0) {
        for (const note of notes) [note.end, note.free] = [Math.min(note.again, at + sixteenth), false];
        stroke.short = cutAlike && soundOf(notes) < SHORT * sixteenth;
        return;
      }
    }
    if (early && !grace) {
      const last = lastEnd(notes);
      let b = f;
      while (b + 1 < frames.length && frames[b + 1].from < last) b++;
      const { origin, to } = frames[b];
      const until = Math.min(next, to);
      // A rest that begins between two eighths is there after something very short only.
      const isOff = !tupletAt(last) && roundEnd(last - origin, last - raw, frames[b], timing, early) % EIGHTH !== 0;
      const most = Math.min((isOff ? 0.5 : early) * (until - at), rings > until - SIXTEENTH ? Infinity : BEAT);
      if (until > last && until - last < most) {
        for (const note of notes) if (note.end === last) [note.end, note.free] = [Math.min(until, note.again), false];
      }
    }
    for (const note of notes) {
      if (!note.free) continue;
      note.free = false;
      if (note.end <= at) {
        // A short note that was struck early may be let go before the place it has now.
        note.end = grace ? at : at + Math.max(PARTS, note.end - raw);
        if (grace) continue;
      }
      let e = f;
      while (e + 1 < frames.length && frames[e + 1].from < note.end) e++;
      const frame = frames[e];
      const tuplet = tupletAt(note.end);
      let end;
      if (tuplet) {
        end = roundInTuplet(note.end, tuplet, at, timing);
      } else {
        end = frame.origin + roundEnd(note.end - frame.origin, note.end - raw, frame, timing, early);
        if (end < at + SIXTEENTH) end = at - ((at - frame.origin) % SIXTEENTH) + SIXTEENTH;
      }
      // What is left before the next note has to be worth a rest, and is one in what was written if it is a sixteenth.
      const isRest = timing.exact && next - note.end >= SIXTEENTH;
      note.end = Math.min(note.again, next - end >= SIXTEENTH ? end : isRest ? beforeRest(next, at) : next);
    }
  });
}

function roundInTuplet(end, { from, to, num }, at, { exact }) {
  const rounded = (step) => from + Math.round((end - from) / step) * step;
  let step = (to - from) / num;
  while (step > 8 * PARTS) step /= 2;
  if (exact && Math.abs(rounded(step / 2) - end) < 0.15 * PARTS) step /= 2;
  return rounded(step) > at ? rounded(step) : rounded(step) + step;
}

function roundEnd(end, length, { metre, start }, { exact }, early) {
  const nearest = Math.round(end / SIXTEENTH) * SIXTEENTH;
  const late = Math.min(12 * PARTS, Math.max(3 * PARTS, length * Math.max(1 / 8, early / (1 - early))));
  // An end on a 32nd is meant, if the file was written: it moves by no more than that 32nd.
  const meant = exact && isOnGrid(end);
  const last = end + (meant ? 3.5 * PARTS : late);
  let best = nearest;
  let bestCost = Infinity;
  for (let at = nearest - SIXTEENTH; at <= last && at <= metre.length; at += SIXTEENTH) {
    if (at < start || at < end - 3.5 * PARTS) continue;
    const off = Math.abs(at - end);
    if (meant && off < 0.15 * PARTS) return at;
    const weak = 0.25 * Math.min(3, metre.levels[at / THIRTYSECOND]) + (!exact && at % EIGHTH ? 0.75 : 0);
    const cost = off / (at > end ? late : 3 * PARTS) + weak;
    if (cost < bestCost) [best, bestCost] = [at, cost];
  }
  return best;
}

// --------------------------------------------------------------------------------- writing

// What of a voice lies in each bar: for every frame a list of { stroke, from, to, struck }, `struck` where the notes are struck at
// `from` and not held into it. A grace note takes no time; where it is held, a piece that is not struck follows it.
function perBar(voice, frames) {
  const bars = frames.map(() => []);
  let f = 0;
  for (const stroke of voice) {
    const { at, grace, notes } = stroke;
    while (f + 1 < frames.length && frames[f + 1].from <= at) f++;
    if (grace) bars[f].push({ stroke, from: at, to: at, struck: true });
    const end = lastEnd(notes);
    for (let i = f; i < frames.length && Math.max(at, frames[i].from) < end; i++) {
      const from = Math.max(at, frames[i].from);
      bars[i].push({ stroke, from, to: Math.min(end, frames[i].to), struck: i === f && !grace });
    }
  }
  return bars;
}

// The voices of a hand in one bar, from what of each lies in it.
function writeBar(upper, lower, frame, tuplets, spell, ids) {
  if (upper.length === 0 || lower.length === 0 || !overlap(upper, lower)) {
    let all = lower.length ? lower : upper;
    if (upper.length && lower.length) {
      all = [...upper, ...lower].sort((a, b) => a.from - b.from || a.stroke.strike - b.stroke.strike || a.to - b.to);
    }
    return [{ stems: 'free', events: writeVoice(all, frame, tuplets, spell, ids) }];
  }
  // The voice that moves shows its rests; the other one comes and goes.
  const strikes = (segments) => segments.filter((segment) => segment.struck).length;
  const upperLeads = strikes(upper) >= strikes(lower);
  return [
    { stems: 'up', events: writeVoice(upper, frame, tuplets, spell, ids, { other: lower, aside: !upperLeads }) },
    { stems: 'down', events: writeVoice(lower, frame, tuplets, spell, ids, { other: upper, aside: upperLeads }) },
  ];
}

// Whether two voices sound at once anywhere in a bar, or one strikes where the other is held.
function overlap(upper, lower) {
  let j = 0;
  for (const a of upper) {
    while (j < lower.length && lower[j].to <= a.from && lower[j].from < a.from) j++;
    for (let i = j; i < lower.length && lower[i].from <= a.to; i++) {
      const b = lower[i];
      if (a.from < b.to && b.from < a.to) return true;
      // A grace note goes before what starts at its place, but not before what is held into it.
      const [small, large] = a.from === a.to ? [a, b] : [b, a];
      if (small.from === small.to && large.from === small.from && large.to > large.from) {
        if (!large.struck && large.stroke.strike !== small.stroke.strike) return true;
      }
    }
  }
  return false;
}

// One voice of a bar as events, their places from the start of the bar and still in parts. `other` is the second voice, if there is one;
// with `aside` that is the one that leads.
function writeVoice(segments, { origin, metre, start, from: barFrom, to: barTo }, tuplets, spell, ids, { other = [], aside = false } = {}) {
  const events = [];
  if (segments.length === 0 && start === 0) {
    events.push(restEvent([0, metre.length, 1, 0, null], false));
    return inUnits(events);
  }
  const spans = tupletsOf(segments, tuplets, metre, origin).map(({ from, to, num, den }) => {
    const length = to - from;
    // Within a triplet of quarters shorter notes are beamed by its quarters; five or seven in more than a beat go together.
    const part = length <= BEAT ? 0 : num === 3 ? length / 3 : length;
    const mark = { num, den, id: ids.next++ };
    return { from: from - origin, to: to - origin, num, den, part, inside: insideOf(num, length / den), mark };
  });
  // What notePieces or restPieces make of a stretch, each as [from, to, value, dots, tuplet].
  const cut = (piecesOf, from, to) => {
    if (spans.length === 0) return piecesOf(metre, from, to);
    const pieces = [];
    for (let at = from, s = 0; at < to; ) {
      while (s < spans.length && spans[s].to <= at) s++;
      const span = s < spans.length ? spans[s] : null;
      if (span && span.from <= at) {
        const { num, den, inside, mark } = span;
        const end = Math.min(to, span.to);
        for (const [a, b, value, dots] of piecesOf(inside, ((at - span.from) * num) / den, ((end - span.from) * num) / den)) {
          pieces.push([span.from + (a * den) / num, span.from + (b * den) / num, value, dots, mark]);
        }
        at = end;
      } else {
        const end = span ? Math.min(to, span.from) : to;
        pieces.push(...piecesOf(metre, at, end));
        at = end;
      }
    }
    return pieces;
  };

  // What is struck short and has a rest as long as itself behind it becomes one piece of twice the value, wherever the metre has room for
  // that. From an eighth on the rest stays: it says where the hand is free. What is tied, before or after, is not struck short, nor is a
  // chord of which a key is held on, nor what the hand goes on from in its other voice before that rest is over: nothing is silent there.
  // Behind a rest there has to be room for a rest of twice the value as well: strokes that come a sixteenth after every eighth are all
  // written alike.
  const goesOn = (from, to) => other.some((segment) => segment.struck && segment.from >= from && segment.from < to);
  const shortPiece = ({ stroke: { notes, short }, from, to, struck }, next) => {
    if (!struck || (!short && next <= to) || notes.some(({ end }) => end !== to)) return null;
    const [piece, ...more] = cut(notePieces, from - origin, to - origin);
    if (piece[2] < 16 || piece[3] || more.length) return null;
    const rest = next > to ? cut(restPieces, to - origin, next - origin)[0] : null;
    if (rest && rest[2] === piece[2] && !goesOn(to, rest[1] + origin)) {
      const twice = cut(silentTo === from ? restPieces : notePieces, from - origin, rest[1]);
      if (twice.length === 1) return twice[0];
    }
    return short ? piece : null;
  };

  let at = barFrom;
  let silentTo = null; // where the last rest ends
  const silence = (until, last) => {
    if (until <= at) return;
    // In a voice that comes and goes, only a short rest between two of its notes is worth showing. In the one that leads all are, but for
    // a beat or more that the other fills with one chord: the hand plays there, for both of them, and a rest under it would deny that.
    const isShort = until - at < BEAT;
    const isFilled = () => other.some(({ from, to, struck }) => struck && from === at && to === until);
    const hidden = aside ? events.length === 0 || last || !isShort : !isShort && isFilled();
    for (const piece of cut(restPieces, at - origin, until - origin)) events.push(restEvent(piece, hidden));
    at = until;
    silentTo = until;
  };
  for (let i = 0; i < segments.length; i++) {
    const { stroke, from, to, struck } = segments[i];
    const { notes } = stroke;
    silence(from, false);
    if (from === to) {
      const heads = notes.map((note) => headOf(note.midi, spell, false, note.end > from));
      const event = chordEvent([from - origin, from - origin, 8, 0, null], heads);
      event.step = stroke.step;
      event.rolled = stroke.rolled;
      event.grace = true;
      events.push(event);
      continue;
    }
    const short = shortPiece(segments[i], segments[i + 1]?.from ?? barTo);
    let first = struck;
    for (let begin = from; begin < to; ) {
      // Where some keys of a chord are let go before the others, it is written up to there and the others are tied on.
      let end = to;
      let sounding = notes;
      if (notes.length > 1) {
        sounding = notes.filter((note) => note.end > begin);
        for (const note of sounding) if (note.end < end) ({ end } = note);
      }
      for (const piece of short ? [short] : cut(notePieces, begin - origin, end - origin)) {
        const until = piece[1] + origin;
        const isHeld = !first;
        const event = chordEvent(piece, sounding.map((note) => headOf(note.midi, spell, isHeld, note.end > until)));
        // What the pedal holds, or the hand after all, is not heard short: it has the value and no dot.
        event.short = short !== null && soundOf(notes) < NEARLY_SHORT * (short[1] - short[0]);
        if (first) {
          event.step = stroke.step;
          event.rolled = stroke.rolled;
          first = false;
        }
        events.push(event);
      }
      begin = end;
    }
    at = short ? short[1] + origin : to;
  }
  silence(barTo, true);
  for (const { mark } of spans) labelTuplet(mark, events);
  putBeams(events, metre, spans);
  return inUnits(events);
}

// The tuplets of a hand that are tuplets for a voice of it: those in which that voice starts or ends something on a place that only
// the tuplet has. And where it goes through a half or a whole note in three equal parts, that is one triplet and not two with a
// tie between them; so it is when the outer parts fall into halves, as long as one note fills the middle part. The other voice and the
// other hand, which may go by the beat, are why it was not taken for one.
function tupletsOf(segments, tuplets, { cells }, origin) {
  const own = tuplets.filter(({ from, to }) => placesIn(segments, from, to).some((at) => (at - origin) % THIRTYSECOND !== 0));
  if (own.length < 2) return own;
  for (const [cell, , lengths] of cells) {
    for (const length of [WHOLE, HALF]) {
      if (!lengths.includes(length)) continue;
      const from = origin + cell;
      const to = from + length;
      const inside = own.filter((tuplet) => tuplet.from < to && tuplet.to > from);
      if (inside.length < 2 || inside.some((tuplet) => tuplet.num !== 3 || tuplet.from < from || tuplet.to > to)) continue;
      const [second, third] = [from + length / 3, to - length / 3];
      const places = new Set(placesIn(segments, from, to));
      if (!places.has(second) || !places.has(third)) continue;
      if (places.size > 2) {
        const isFilled = segments.some((segment) => segment.from === second && segment.to === third);
        const isSimple = [...places].every((at) => (at <= second || at >= third) && (at - from) % (length / 6) === 0);
        if (!isFilled || !isSimple) continue;
      }
      own.splice(own.indexOf(inside[0]), inside.length, { from, to, num: 3, den: 2 });
    }
  }
  return own;
}

// Where a voice starts or ends something between two places, those left out.
function placesIn(segments, from, to) {
  const places = [];
  for (const segment of segments) {
    if (segment.from >= to || segment.to <= from) continue;
    for (const at of [segment.from, ...segment.stroke.notes.map((note) => note.end)]) if (at > from && at < to) places.push(at);
  }
  return places;
}

const headOf = (midi, spell, tieFrom, tieTo) => ({ midi, line: spell(midi).line, sign: null, courtesy: false, tieFrom, tieTo });
const eventOf = (kind, piece, notes, hidden) => ({
  kind,
  at: piece[0],
  length: piece[1] - piece[0],
  value: piece[2],
  dots: piece[3],
  tuplet: piece[4] ?? null,
  notes,
  beam: -1,
  rolled: false,
  grace: false,
  short: false,
  hidden,
  step: -1,
});
const chordEvent = (piece, notes) => eventOf('chord', piece, notes, false);
const restEvent = (piece, hidden) => eventOf('rest', piece, [], hidden);

const insides = new Map();
function insideOf(num, unit) {
  const id = `${num}:${unit}`;
  if (!insides.has(id)) insides.set(id, buildTuplet(num, unit));
  return insides.get(id);
}

// Six equal notes in a triplet are a sextuplet.
function labelTuplet(mark, events) {
  const inside = events.filter((event) => event.tuplet === mark && !event.grace);
  const { value } = inside[0];
  const { num, den } = mark;
  if (inside.length > num && inside.length % num === 0 && inside.every((event) => event.value === value && event.dots === 0)) {
    mark.num = inside.length;
    mark.den = (inside.length * den) / num;
  }
}

function inUnits(events) {
  for (const event of events) {
    event.at /= PARTS;
    event.length /= PARTS;
  }
  return events;
}

// A beam holds together what belongs to one beat, from the first note of it to the last, and stops at a rest or at a longer
// note. Eighths among themselves go by the half of the bar where the bar has one, and by the bar in 3/4. As soon as there is anything
// shorter among them, the beats have to be seen.
function putBeams(events, { beams, wide, length }, spans) {
  let number = 0;
  let first = 0; // the first note of the beam in hand
  let count = 0; // how many it has
  let group = 0; // what they have in common: the place their beat starts at
  let window = 0;
  let span = 0;
  let part = -1; // which one of the wide groups
  let end = 0; // where it ends
  let isPlain = false;
  const close = (next) => {
    if (count > 1) {
      for (let i = first; i < next; i++) if (!events[i].grace) events[i].beam = number;
      number++;
    }
    count = 0;
  };
  events.forEach((event, i) => {
    if (event.grace) return;
    if (!isBeamed(event)) {
      close(i);
      return;
    }
    const { at } = event;
    while (window + 1 < beams.length && beams[window + 1] <= at) window++;
    while (span < spans.length && spans[span].to <= at) span++;
    if (wide && at >= end) {
      while (part + 1 < wide.length && wide[part + 1] <= at) part++;
      end = part + 1 < wide.length ? wide[part + 1] : length;
      isPlain = onlyEighths(events, i, end);
    }
    let own = isPlain ? wide[part] : beams[window];
    if (span < spans.length && spans[span].from <= at && spans[span].part) {
      const { from, part } = spans[span];
      own = from + Math.floor((at - from) / part) * part;
    }
    if (count > 0 && own !== group) close(i);
    if (count++ === 0) [first, group] = [i, own];
  });
  close(events.length);
}

const isBeamed = ({ kind, value, grace }) => kind === 'chord' && value >= 8 && !grace;

function onlyEighths(events, from, until) {
  for (let i = from; i < events.length && events[i].at < until; i++) {
    const { value, dots, tuplet } = events[i];
    if (isBeamed(events[i]) && (value > 8 || dots > 0 || tuplet)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------- spelling

const LETTERS = 'CDEFGAB';
const NATURAL = [0, 2, 4, 5, 7, 9, 11];
const FLATS = [6, 2, 5, 1, 4, 0, 3]; // the letters in the order a signature flattens them: B E A D G C F
const SIGNS = new Map([[-2, 'doubleFlat'], [-1, 'flat'], [0, 'natural'], [1, 'sharp'], [2, 'doubleSharp']]);

// Where a key stands and what is before it: { line, alter }. It goes by the name the page has for it, but for one thing: noteName
// calls a white key outside the scale by its plain name, and in keys with sharps print keeps the letter of the degree that is raised.
// The leading note of F sharp minor is E sharp, one line below the tonic; as an F it would stand on the line of the tonic,
// and every step from the one to the other would take a new sign.
function speller(key) {
  const signature = signatureOf(key);
  const tonic = 7 * signature + (key?.mode === 'minor' ? 9 : 0);
  const raised = raisedDegrees(key);
  const isRaised = (midi) => signature > 0 && raised.includes((midi - tonic + 120) % 12);
  const known = new Array(128).fill(null);
  return (midi) => {
    let spelled = known[midi];
    if (!spelled) {
      let name = noteName(midi, { key, octave: false });
      if (name === 'F' && isRaised(midi)) name = 'E#';
      if (name === 'C' && isRaised(midi)) name = 'B#';
      const letter = LETTERS.indexOf(name[0]);
      const alter = name.endsWith('b') ? 1 - name.length : name.length - 1;
      // The octave is that of the letter: a C flat is written with the C above it.
      const octave = Math.round((midi - alter - NATURAL[letter]) / 12) - 5;
      spelled = { line: 7 * octave + letter, alter };
      known[midi] = spelled;
    }
    return spelled;
  };
}

// The signature goes by the tonic, as noteName does, so that signs and signature never disagree: a key that it cannot name is
// spelled as C major there, and has no signature here.
function signatureOf(key) {
  if (!key) return 0;
  for (let accidentals = -7; accidentals <= 7; accidentals++) {
    if (keyFromSignature(accidentals, key.mode === 'minor').tonic === key.tonic) return accidentals;
  }
  return 0;
}

/**
 * Where a key is written, and altered how: for whoever puts something on a staff that notate has not written.
 * @param {number} midi
 * @param {{ tonic: string, mode: 'major' | 'minor', raised?: number[] } | null} key  that of the song (chart.song.key); null: as in
 *   C major
 * @returns {{ line: number, alter: number }} the line as in a Note; -1 is a flat, 1 a sharp
 */
export function placeOnStaff(midi, key) {
  return speller(key)(midi);
}

/**
 * A key that is not in the music, as it stands on a staff: one that was struck by mistake, say. A head by itself is read by itself,
 * so what is flat or sharp says so, whatever the signature has; and what is neither gets a natural wherever the signature or a sign
 * before it in the bar would make it something else.
 * @param {number} midi
 * @param {{ key: { tonic: string, mode: 'major' | 'minor' } | null, measure?: Measure | null, hand: 'R' | 'L', at?: number }} place
 *   the key of the song; the bar and the staff it is put on; and where in the bar, in units, signs that come later being of no
 *   concern. Without `at` it stands behind everything
 * @returns {{ midi: number, line: number, sign: Note['sign'] }} as engraveLooseHead of engraving.js takes it
 */
export function strayNote(midi, { key, measure = null, hand, at = Infinity }) {
  const { line, alter } = placeOnStaff(midi, key);
  let said = signedBy(signatureOf(key))[line + LOWEST];
  const chords = measure ? chordsInOrder(measure.staves[hand].voices, at) : [];
  for (const notes of chords) {
    for (const note of notes) if (note.line === line && note.sign) said = note.sign === 'natural' ? 0 : NOTHING;
  }
  return { midi, line, sign: alter || said ? SIGNS.get(alter) : null };
}

// By line, from the lowest key there is to the highest: how a note there is altered (-2 to 2), or one of these.
const LINES = 84;
const LOWEST = 42; // what is added to a line; a multiple of seven, so that the letters stay in step
const NOTHING = 9; // nothing there
const TWO_THINGS = 8; // two signs on one line

// What a signature says of each line.
function signedBy(signature) {
  const own = new Int8Array(LINES);
  for (let i = 0; i < Math.abs(signature); i++) {
    for (let line = signature < 0 ? FLATS[i] : FLATS[6 - i]; line < LINES; line += 7) own[line] = Math.sign(signature);
  }
  return own;
}

// Writes the signs of one staff, bar after bar. A sign holds for its line up to the end of the bar. What was altered in the
// bar before, or is still held from there, and is plain now, gets a sign to remind; so does the same letter in another octave the
// first time that it is plain after it was altered somewhere else.
function putSigns(staves, signature, spell) {
  const own = signedBy(signature);
  let before = new Int8Array(LINES).fill(NOTHING); // the last note on each line in the bar before
  let seen = new Int8Array(LINES); // and in this one
  let lettersBefore = new Int8Array(7).fill(NOTHING); // the same by letters, whatever the octave
  let lettersSeen = new Int8Array(7);
  const inForce = new Int8Array(LINES); // what the signs of this bar say
  for (const { voices } of staves) {
    seen.fill(NOTHING);
    lettersSeen.fill(NOTHING);
    inForce.fill(NOTHING);
    for (const notes of chordsInOrder(voices)) {
      for (let i = 0; i < notes.length; i++) {
        const note = notes[i];
        const line = note.line + LOWEST;
        const letter = line % 7;
        const { alter } = spell(note.midi);
        if (!note.tieFrom) {
          const hasTwin = (i > 0 && notes[i - 1].line === note.line) || (i + 1 < notes.length && notes[i + 1].line === note.line);
          const twice = hasTwin && notes.some((other) => other !== note && other.line === note.line && !other.tieFrom);
          const said = inForce[line];
          const isNew = twice || (said === NOTHING ? own[line] : said) !== alter;
          let wasOther = false;
          if (said === NOTHING) {
            const last = seen[line] === NOTHING ? before[line] : seen[line];
            const other = lettersSeen[letter] === NOTHING ? lettersBefore[letter] : lettersSeen[letter];
            wasOther = (last !== NOTHING && last !== alter) || (other !== NOTHING && other !== alter);
          }
          if (isNew || hasTwin || wasOther) {
            note.sign = SIGNS.get(alter);
            note.courtesy = !isNew;
            inForce[line] = twice ? TWO_THINGS : alter;
          }
        }
        seen[line] = alter;
        lettersSeen[letter] = alter;
      }
    }
    [before, seen] = [seen, before];
    [lettersBefore, lettersSeen] = [lettersSeen, lettersBefore];
  }
}

// The notes of a bar up to a place, chord by chord as they are read: what stands at one place in two voices is one chord, low to high,
// but for grace notes, which come before it.
function chordsInOrder(voices, until = Infinity) {
  const lists = [];
  if (voices.length === 1) {
    voices[0].events.forEach(({ at, notes }) => {
      if (notes.length && !(at >= until)) lists.push(notes);
    });
    return lists;
  }
  const chords = voices.flatMap(({ events }) => events.filter(({ at, notes }) => notes.length && !(at >= until)));
  chords.sort((a, b) => a.at - b.at || b.grace - a.grace);
  chords.forEach(({ at, grace, notes }, i) => {
    const last = i > 0 && !grace && !chords[i - 1].grace && chords[i - 1].at === at;
    if (last) lists.push([...lists.pop(), ...notes].sort((a, b) => a.line - b.line || a.midi - b.midi));
    else lists.push(notes);
  });
  return lists;
}

// ------------------------------------------------------------------------------------ clefs

const CLEFS = [
  { clef: 'G', octave: 0 },
  { clef: 'F', octave: 0 },
  { clef: 'G', octave: 1 },
  { clef: 'F', octave: -1 },
];
const USUAL = { R: 'G', L: 'F' };
const STAFF = { G: [2, 10], F: [-10, -2] }; // the lowest and the highest of its five lines
const MOST_LEDGERS = 4;
const CHANGE = 2.5; // what another clef costs, in the units of clefCost
const TORN = 4; // what it costs more where a note is tied over the bar line, whose halves would stand at two heights
const AWAY = 1.7; // what a bar costs that is not in the usual clef
const OTTAVA = 1.7; // what a bar costs that is written an octave from where it sounds

// Chooses clef and octave for every bar of a hand, by the cheapest way through the piece. More than four ledger lines are
// never worth it; an unusual clef costs a little in every bar, so that it is left again, but less than changing twice for a
// bar or two.
function putClefs(staves, hand) {
  const isUsual = ({ clef, octave }) => clef === USUAL[hand] && octave === 0;
  const usual = CLEFS.find(isUsual);
  const usually = staves.map((staff) => clefCost(staff, usual, hand));
  if (usually.every((cost) => cost <= AWAY)) return;
  const count = CLEFS.length;
  let sums = CLEFS.map((clef) => (isUsual(clef) ? 0 : CHANGE / 2));
  const from = new Int8Array(count * staves.length); // for every bar and clef: the clef before it
  staves.forEach((staff, bar) => {
    let best = 0;
    for (let i = 1; i < count; i++) if (sums[i] < sums[best]) best = i;
    const change = sums[best] + CHANGE + (isTiedInto(staff) ? TORN : 0);
    sums = sums.map((sum, i) => {
      from[bar * count + i] = sum <= change ? i : best;
      return Math.min(sum, change) + (CLEFS[i] === usual ? usually[bar] : clefCost(staff, CLEFS[i], hand));
    });
  });
  let now = sums.indexOf(Math.min(...sums));
  for (let bar = staves.length - 1; bar >= 0; bar--) {
    staves[bar].clef = CLEFS[now].clef;
    staves[bar].octave = CLEFS[now].octave;
    now = from[bar * count + now];
  }
}

const isTiedInto = ({ voices }) => voices.some(({ events }) => events.find(({ grace }) => !grace)?.notes.some(({ tieFrom }) => tieFrom));

// What it costs to write a bar in a clef: nothing in the usual one as long as the notes need no more than a ledger line. Where chords
// stand off the staff altogether, with nothing on it to read them from, each line up to their nearest note counts as well. That
// speaks for the other clef, and never for an 8va.
function clefCost({ voices }, { clef, octave }, hand) {
  const away = (clef === USUAL[hand] ? 0 : AWAY) + (octave ? OTTAVA : 0);
  const [bottom, top] = STAFF[clef];
  const ledgersAt = (line) => (line > top ? (line - top) >> 1 : line < bottom ? (bottom - line) >> 1 : 0);
  let count = 0;
  let most = 0;
  let sum = 0;
  let chords = 0;
  let off = 0;
  for (const { events } of voices) {
    for (const { notes } of events) {
      if (notes.length === 0) continue;
      let nearest = Infinity;
      for (let i = 0; i < notes.length; i++) {
        const { line } = notes[i];
        const sounding = ledgersAt(line);
        const ledgers = octave ? ledgersAt(line - 7 * octave) : sounding;
        if (ledgers > most) most = ledgers;
        if (ledgers > 1) sum += ledgers - 1.5;
        if (sounding < nearest) nearest = sounding;
      }
      count += notes.length;
      chords++;
      off += nearest;
    }
  }
  if (count === 0) return away / 2;
  return away + sum / count + off / chords + (most > MOST_LEDGERS ? 8 + 2 * (most - MOST_LEDGERS) : 0);
}

// ------------------------------------------------------------------------------------- all

/**
 * Turns a chart into what is written on the staves.
 *
 * Right. Read back, the notation gives the chart. The keys of a step are written at its place, each once with `step` set (the
 * other pieces of a tied note and the hand that is not practised have -1). In one hand two steps never get one place, unless the
 * first of them is a grace note. Where each hand has one, they may: that is a chord which somebody has not struck quite together, and
 * both are written there. Every key is held as long as in the chart, within the rounding of the grid: a gap or an overlap of less
 * than a sixteenth is not written, and a note that is let go a little early is written full. What would need a third voice in a
 * hand is let go sooner. Every voice fills its bar exactly.
 *
 * As a musician writes it. Notes are spelled as noteName of theory.js spells them, but for the raised degrees of keys with sharps
 * that it calls F and C, which are E sharp and B sharp in print (see speller). No value hides the middle of a 4/4 bar, or
 * the next beat when it starts off the beat, but for the plain syncopations (see price). Rests do not lie across beats, and
 * a hand that is silent for a bar has one bar rest. Beams go by the beat, eighths alone by the half bar in 4/4 and by the bar in 3/4.
 * Signs hold for the bar; what was altered in the bar before, or in another octave, gets a reminder.
 *
 * Simple. One voice, unless something is held while something else is struck in the same hand. A clef or an 8va is for a whole bar.
 *
 * Time. A file that was written is taken to the tick: sixteenths, 32nds, triplets, quintuplets, septuplets. If it holds every note for
 * the same share of its value, 90 % of it say, that is a habit of the program, and the values are written. One that was played goes to
 * the grid that fits it best, and to triplets only where they fit clearly better; what is held into the next note is legato there, and
 * not a second voice, and what is let go early is no rest. In both, a few very short notes that lead into a longer one are grace notes,
 * and a piece whose eighths swing is written in even ones (see `swing`).
 *
 * @param {import('./chart.js').Chart} chart  as buildChart returns it, for the hands practised, already transposed
 * @returns {Notation}
 */
export function notate(chart) {
  const { song } = chart;
  const together = gatherStrikes(chart);
  const frames = layBars(chart, together);
  let placeOf = placeOfTick(frames, song.ppq);
  const starts = Float64Array.from(frames, (frame) => frame.from);
  const nearLine = nearnessOf(song.ppq);
  const barOf = (tick) => countUpTo(starts, placeOf(tick) + nearLine);
  const apart = strikesApart(together, chart, gridTest(frames, placeOf, song.ppq), barOf);
  let found = lookAtGrid(apart, frames, placeOf, song.ppq);
  const swing = found.isExact ? null : swingOf(apart, frames, placeOf);
  if (swing) {
    placeOf = swing.placeOf;
    found = lookAtGrid(apart, frames, placeOf, song.ppq);
  }
  const strikes = found.isWritten ? heldInFull(apart, chart) : turnsApart(together, chart);
  const timing = found.isWritten ? timingWritten(chart, strikes, frames, found) : timingPlayed(chart, strikes, frames, placeOf, swing);
  const { places, tuplets } = placeStrikes(strikes, frames, timing);
  if (!timing.exact) bringTogether(chart, strikes, frames, timing, places);
  const isRolled = rollTest(strikes, chart, timing);
  const spell = speller(song.key ?? null);
  const signature = signatureOf(song.key);

  const pedal = pedalOf(song);
  const strokes = {};
  for (const hand of HANDS) {
    const practised = chart.hands === 'both' || (chart.hands === 'right') === (hand === 'R');
    strokes[hand] = strokesOf(hand, practised, strikes, places, timing, placeOf, isRolled, pedal);
  }
  const ids = frames.map(() => ({ next: 0 }));
  const staves = {};
  for (const hand of HANDS) {
    const early = earlyOf(strokes[hand], timing);
    settleEnds(strokes[hand], strokes[hand === 'R' ? 'L' : 'R'], timing);
    thinOut(strokes[hand], frames);
    const voices = divide(strokes[hand]);
    for (const voice of voices) roundEnds(voice, frames, tuplets[hand], timing, early);
    const [upper, lower] = voices.map((voice) => perBar(voice, frames));
    let t = 0;
    staves[hand] = frames.map((frame, i) => {
      while (t < tuplets[hand].length && tuplets[hand][t].to <= frame.from) t++;
      const inBar = [];
      for (let j = t; j < tuplets[hand].length && tuplets[hand][j].from < frame.to; j++) inBar.push(tuplets[hand][j]);
      return { clef: hand === 'R' ? 'G' : 'F', octave: 0, voices: writeBar(upper[i], lower[i], frame, inBar, spell, ids[i]) };
    });
    putSigns(staves[hand], signature, spell);
    putClefs(staves[hand], hand);
  }
  return {
    signature,
    swing: swing ? Math.round(100 * swing.share) / 100 : 0,
    measures: frames.map(({ number, tick, metre, start, newMetre }, i) => ({
      number,
      tick,
      num: metre.num,
      den: metre.den,
      length: metre.length / PARTS,
      start: start / PARTS,
      newMetre,
      staves: { R: staves.R[i], L: staves.L[i] },
    })),
  };
}

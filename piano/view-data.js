// What the parts draw, worked out from a Chart once: where every step stands on the time axis of the
// strip, the bar and beat lines, which names are written out and which are "the same again", which keys a
// finger still holds, and which stretch of the keyboard each panel shows at every step.
//
// Everything here is pure: no DOM, no clock. buildDisplay(chart, layout, { names, chordNames }) is called by the
// view when the chart, the layout or the naming changes, never on a step; the parts then only look things up by step
// index. Charts are kept in letters: here is where what is shown gets the names the reader has chosen.

import { isBlackKey, noteName, symbolIn } from './theory.js';
import { nameWidth } from './view-glyphs.js';

/** The lowest and highest key of a piano (A0 and C8) and how many white keys lie between them. */
export const PIANO = Object.freeze({ low: 21, high: 108, white: 52 });

const WHITE_IN_OCTAVE = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
// Where a black key sits between its two white neighbours, as a share of a white key's width: the keys of a
// group of two lean outwards, those of a group of three fan out, as on a real keyboard.
const BLACK_OFFSET = { 1: -0.08, 3: 0.08, 6: -0.12, 8: 0, 10: 0.12 };
const BLACK_WIDTH = 0.58;
const BLACK_HEIGHT = 0.62;
const BEAT_SLOTS = 4; // a slot is a sixteenth note: gaps up to a beat keep their length on the axis
const LONG_GAP_RATE = 0.25; // every sixteenth beyond a beat adds this much of a slot
const SAME_AGAIN_BEATS = 2; // "the same again" is only said of strikes this close together
const LINE_CLEAR = 12; // px from a name in the strip to the first one behind a bar line: the line passes there, with air
const LEAD_SLOTS = 4; // while play is counted in, the first step waits this far after the now-line: a beat of a common bar
const HAIR = 1e-6; // slots: places are rounded to whole px, and what fits to the px must not fall on the wrong side of it
const GIVES_WAY = 1 / 3; // the most a hand's next strike moves over for the names of a chord, as a share of the way to it

/** px a name in the strip leaves free before the next one of its hand, at the least: the keyline of its block and 4 px of air. */
export const NAME_CLEAR = 6;

// What a syllable is given there, as a share of its size: with less a run of them reads as one long word in a glance.
const NAME_AIR = 0.25;

/** Between two names side by side in the strip, as a share of their size. */
export const NAME_GAP = 0.28;

const pitchClass = (midi) => ((Math.round(midi) % 12) + 12) % 12;

/**
 * The white key a key belongs to, counted from A0 = 0 up to C8 = 51. A black key gives the white key
 * below it.
 * @param {number} midi
 * @returns {number}
 */
export function whiteIndex(midi) {
  const key = Math.round(midi);
  return Math.floor(key / 12) * 7 + WHITE_IN_OCTAVE[pitchClass(key)] - 12;
}

/**
 * The white key with a given index: the inverse of whiteIndex for white keys.
 * @param {number} index  0 (A0) to 51 (C8); others give the key that would lie there
 * @returns {number} midi
 */
export function whiteKey(index) {
  const n = Math.round(index) + 12;
  return Math.floor(n / 7) * 12 + [0, 2, 4, 5, 7, 9, 11][((n % 7) + 7) % 7];
}

/**
 * How many white keys a keyboard picture needs to show every key from `low` to `high`: it starts on the
 * white key at or below `low` and ends on the white key at or above `high`.
 * @param {number} low  midi
 * @param {number} high  midi, not below `low`
 * @returns {number}
 */
export function whiteSpan(low, high) {
  return whiteIndex(high) + (isBlackKey(high) ? 1 : 0) - whiteIndex(low) + 1;
}

/**
 * Where a key lies in a keyboard picture, so that everything that draws a keyboard or points at a key
 * agrees: x and width in px from the left edge of the picture, and how far down it reaches.
 * @param {number} midi
 * @param {number} low  index of the first white key of the picture (a window's `low`)
 * @param {number} keyW  width of a white key, px
 * @param {number} [height]  height of the picture; with it the result has `h`
 * @returns {{ x: number, w: number, h: number, black: boolean, centre: number }} `centre` is the x of the
 *   middle of the key, where a flag points and a lamp sits. Keys outside the picture get an x outside it.
 */
export function keyBox(midi, low, keyW, height = 0) {
  const black = isBlackKey(midi);
  const index = whiteIndex(midi) - low;
  if (!black) return { x: index * keyW, w: keyW, h: height, black, centre: (index + 0.5) * keyW };
  const w = BLACK_WIDTH * keyW;
  const centre = (index + 1 + BLACK_OFFSET[pitchClass(midi)]) * keyW;
  return { x: centre - w / 2, w, h: BLACK_HEIGHT * height, black, centre };
}

/**
 * The rehearsal letter of a section: A for the first, B for the second ... Z, then AA, AB ...
 * @param {number} index  from 0
 * @returns {string}
 */
export function rehearsalLetter(index) {
  const letter = (n) => String.fromCharCode(65 + n);
  return index < 26 ? letter(index) : letter(Math.floor(index / 26) - 1) + letter(index % 26);
}

// The section a tick lies in: the last one that starts at or before it, the first for anything earlier.
function sectionAtTick(chart, tick) {
  let found = 0;
  for (let i = 1; i < chart.sections.length; i++) {
    if (chart.sections[i].tick <= tick) found = i;
    else break;
  }
  return found;
}

/**
 * The facts about a chart that the layout depends on (pass them to layoutFor, with `screenKeys` added).
 *
 * `whiteRight`, `whiteLeft` and `whiteBoth` are the white keys a keyboard picture needs to show everything
 * the right hand, the left hand, or both play within one section, for the section that needs most; the hand
 * that is not practised counts too, since its keys are shown as context. `chordRight` and `chordLeft` are
 * the most keys each hand strikes at once. `alone`: one of the hands has not one note in the song; `hands` is
 * then the other one, whatever was asked for.
 *
 * @param {import('./chart.js').Chart | null} chart
 * @returns {{ hands: 'both' | 'right' | 'left', whiteRight: number, whiteLeft: number, whiteBoth: number,
 *   chordRight: number, chordLeft: number, alone: boolean }} for no chart, what layoutFor assumes by default
 */
export function chartFacts(chart) {
  if (!chart || !chart.steps.length) {
    return { hands: chart?.hands ?? 'both', whiteRight: 18, whiteLeft: 20, whiteBoth: 36, chordRight: 4, chordLeft: 3, alone: false };
  }
  const count = chart.sections.length;
  const range = () => Array.from({ length: count }, () => ({ low: Infinity, high: -Infinity }));
  const spans = { R: range(), L: range(), B: range() };
  const chord = { R: 1, L: 1 };
  const widen = (hand, section, midi) => {
    for (const key of [hand, 'B']) {
      const span = spans[key][section];
      if (midi < span.low) span.low = midi;
      if (midi > span.high) span.high = midi;
    }
  };
  for (const step of chart.steps) {
    const struck = { R: 0, L: 0 };
    for (const note of step.notes) {
      widen(note.hand, step.section, note.midi);
      struck[note.hand] += 1;
    }
    chord.R = Math.max(chord.R, struck.R);
    chord.L = Math.max(chord.L, struck.L);
  }
  const together = chart.song.ppq / 16;
  let run = 0;
  let runTick = -Infinity;
  for (const note of chart.context) {
    widen(note.hand, sectionAtTick(chart, note.tick), note.midi);
    run = note.tick - runTick <= together ? run + 1 : 1;
    if (run === 1) runTick = note.tick;
    chord[note.hand] = Math.max(chord[note.hand], run);
  }
  const silent = (span) => span.low > span.high;
  const most = (list) => Math.max(1, ...list.filter((span) => !silent(span)).map((span) => whiteSpan(span.low, span.high)));
  const only = spans.L.every(silent) ? 'right' : spans.R.every(silent) ? 'left' : null;
  return {
    hands: only || chart.hands,
    whiteRight: most(spans.R),
    whiteLeft: most(spans.L),
    whiteBoth: most(spans.B),
    chordRight: chord.R,
    chordLeft: chord.L,
    alone: only !== null,
  };
}

/**
 * What one hand strikes at a step.
 * @typedef {object} HandView
 * @property {number[]} keys  midi, ascending
 * @property {number[]} fingers  which finger strikes each of them, same order: 1 the thumb to 5 the little finger; 0 for none
 * @property {string[]} names  their names in the spelling of the song's key ('Bb', 'F#'; 'Sib', 'Fa#' in solfège), same
 *   order
 * @property {boolean} same  the strip writes a slash instead of the names: the same keys as this hand's
 *   strike before, in the same bar, no more than two beats after it
 * @property {{ index: number, length: number }} run  the run of strikes of the very same keys this one belongs
 *   to (each no more than two beats after the one before, within one section): `length` strikes, this one the
 *   `index`-th from 0. A flag shows the count `length - index` when that is 2 or more ("x5")
 * @property {number} holdTo  where on the axis (slots) the fingers leave these keys: the written end of the
 *   longest of them, or this hand's next strike if that comes first. Never left of the step itself
 */

/**
 * One step, ready to draw.
 * @typedef {object} StepView
 * @property {number} index  the step's index in chart.steps
 * @property {number} x  where it stands on the axis, in slots
 * @property {number} width  width of its widest name, in em of the size names are set at
 * @property {number} bar  bar number, as in the chart
 * @property {number} section  index into the sections
 * @property {string} chord  the harmony in force ('Bbm7/F', or 'Sibm7/Fa' in solfège; '' before the first, and everywhere
 *   when chord names are not shown)
 * @property {HandView | null} R  what the right hand strikes; null when it strikes nothing here
 * @property {HandView | null} L  the same for the left hand
 * @property {{ R: number[], L: number[] }} holds  keys a finger of a practised hand is still on: struck at an
 *   earlier step, written to last more than a 32nd note past this one, and not struck again here. Ascending.
 *   Keys that only ring on in the pedal are not among them
 * @property {Record<number, number>} holdFingers  for every key of `holds` the finger that is still on it, as in HandView
 * @property {number[]} context  keys the hand that is not practised has down at this step: struck with it
 *   (within a 64th) or held over from before. Ascending; always empty when both hands are practised
 */

/**
 * Which stretch of the keyboard a panel shows at every step.
 * @typedef {object} WindowPlan
 * @property {Array<{ low: number, count: number }>} list  the distinct windows in order of first use: `low` is
 *   the index of the first white key shown (see whiteIndex), `count` the panel's `white`
 * @property {Uint16Array} at  for every step, an index into `list`
 */

/**
 * Everything the parts draw from, for one chart and one layout.
 * @typedef {object} Display
 * @property {import('./chart.js').Chart} chart
 * @property {'letters' | 'solfege'} naming  what the notes and the roots of the chords are called in it
 * @property {string[]} names  the name of every key, by midi number, spelled as the song's key asks, in those names
 * @property {StepView[]} steps  one for every step of the chart
 * @property {Float64Array} x  the position of every step on the axis in slots (the same as steps[i].x)
 * @property {number} length  the axis position of the end of the song
 * @property {(time: number) => number} xAt  axis position (slots) of a song time in seconds: steps stand at
 *   their own position and time runs evenly between two steps
 * @property {Array<{ number: number, x: number, tick: number, firstStep: number, lastStep: number }>} bars  every
 *   bar of the song; `firstStep` is greater than `lastStep` for a bar without steps
 * @property {Array<{ x: number }>} beats  the beats inside the bars (2, 3, 4 ...)
 * @property {Array<import('./chart.js').ChartSection & { letter: string, barFrom: number, barTo: number }>} sections
 *   the chart's, with their rehearsal letters; `barFrom` and `barTo` are indices into `bars` (inclusive)
 * @property {Array<{ x: number, hand: 'R' | 'L', keys: number[], holdTo: number }>} contextStrikes  what the hand
 *   that is not practised plays, strike by strike, for the faint lane of the strip; empty when both hands are
 *   practised
 * @property {WindowPlan[]} windows  one for every panel of the layout, in the same order
 */

// ---- the score: everything that does not depend on the layout, made once per chart and naming

const scores = new WeakMap(); // chart -> { letters: score, solfege: score }, each once it was asked for

function scoreOf(chart, naming) {
  let made = scores.get(chart);
  if (!made) scores.set(chart, made = {});
  if (!made[naming]) made[naming] = buildScore(chart, naming);
  return made[naming];
}

function buildScore(chart, naming) {
  const ppq = chart.song.ppq;
  const spelling = { key: chart.song.key ?? null, names: naming, octave: false };
  const names = Array.from({ length: 128 }, (_, midi) => noteName(midi, spelling));
  const stillDown = ppq / 8; // a 32nd note: a key written to end sooner than this after a step is not held at it
  const sameWithin = SAME_AGAIN_BEATS * ppq;

  const views = [];
  const active = []; // notes of practised hands whose keys are down: { midi, hand, finger, end }
  const last = { R: null, L: null }; // each hand's strike before: { step, tick, keys, bar, section, view }
  let chord = '';
  for (const step of chart.steps) {
    if (step.chord) chord = symbolIn(step.chord, naming, spelling.key);
    const struck = new Set(step.notes.map((note) => note.midi));
    const holds = { R: [], L: [] };
    const holdFingers = {};
    for (let i = active.length - 1; i >= 0; i--) {
      const note = active[i];
      if (note.end <= step.tick + stillDown || struck.has(note.midi)) {
        active.splice(i, 1);
      } else {
        holds[note.hand].push(note.midi);
        holdFingers[note.midi] = note.finger;
      }
    }
    holds.R.sort((a, b) => a - b);
    holds.L.sort((a, b) => a - b);

    const { index, bar, section } = step;
    const view = { index, x: 0, width: 0, bar, section, chord, R: null, L: null, holds, holdFingers, context: [] };
    for (const hand of ['R', 'L']) {
      const notes = step.notes.filter((note) => note.hand === hand);
      if (!notes.length) continue;
      const keys = notes.map((note) => note.midi);
      const named = keys.map((key) => names[key]);
      const end = Math.max(...notes.map((note) => note.tick + note.dur));
      const before = last[hand];
      const again =
        before !== null &&
        before.section === step.section &&
        step.tick - before.tick <= sameWithin &&
        before.keys.length === keys.length &&
        before.keys.every((key, i) => key === keys[i]);
      // Every strike of a run shares one counter, because a run's length is only known at its end.
      const shared = again ? before.view.shared : { length: 0 };
      const handView = {
        keys,
        fingers: notes.map((note) => note.finger),
        names: named,
        width: Math.max(...named.map((name) => nameWidth(name))),
        same: again && before.bar === step.bar,
        run: { index: shared.length, length: 0 },
        shared,
        holdTo: 0,
        end,
        next: Infinity,
      };
      shared.length += 1;
      if (before !== null) before.view.next = step.tick;
      view[hand] = handView;
      last[hand] = { tick: step.tick, keys, bar: step.bar, section: step.section, view: handView };
      for (const { midi, finger, tick, dur } of notes) active.push({ midi, hand, finger, end: tick + dur });
      view.width = Math.max(view.width, handView.width);
    }
    views.push(view);
  }
  for (const view of views) {
    for (const hand of ['R', 'L']) {
      if (view[hand]) view[hand].run.length = view[hand].shared.length;
    }
  }

  // The other hand: what it has down at each step, and its strikes for the strip.
  const together = ppq / 16;
  const contextStrikes = [];
  for (const note of chart.context) {
    const strike = contextStrikes[contextStrikes.length - 1];
    if (strike && note.tick - strike.tick <= together && strike.hand === note.hand) {
      if (!strike.keys.includes(note.midi)) strike.keys.push(note.midi);
      strike.end = Math.max(strike.end, note.tick + note.dur);
    } else {
      contextStrikes.push({ tick: note.tick, hand: note.hand, keys: [note.midi], end: note.tick + note.dur });
    }
  }
  for (const strike of contextStrikes) strike.keys.sort((a, b) => a - b);
  if (chart.context.length) {
    let from = 0;
    const notes = chart.context;
    for (const view of views) {
      const tick = chart.steps[view.index].tick;
      // Notes that ended before this step can never matter again: the steps only move on.
      while (from < notes.length && notes[from].tick + notes[from].dur <= tick + stillDown && notes[from].tick < tick - together) from++;
      const down = new Set();
      for (let i = from; i < notes.length && notes[i].tick <= tick + together; i++) {
        if (notes[i].tick + notes[i].dur > tick + stillDown) down.add(notes[i].midi);
      }
      view.context = [...down].sort((a, b) => a - b);
    }
  }

  const bars = chart.bars.map(({ number, tick }) => ({ number, tick, firstStep: chart.steps.length, lastStep: -1 }));
  const barAt = new Map(bars.map((bar, i) => [bar.number, i]));
  for (const step of chart.steps) {
    const bar = bars[barAt.get(step.bar)];
    if (!bar) continue;
    if (step.index < bar.firstStep) bar.firstStep = step.index;
    if (step.index > bar.lastStep) bar.lastStep = step.index;
  }
  // A bar without steps still needs a place among them: it points at the next step, with nothing in it.
  let next = chart.steps.length;
  for (let i = bars.length - 1; i >= 0; i--) {
    if (bars[i].lastStep < 0) {
      bars[i].firstStep = next;
      bars[i].lastStep = next - 1;
    } else {
      next = bars[i].firstStep;
    }
  }
  const sections = chart.sections.map((section, index) => {
    const barFrom = barAt.get(section.firstBar) ?? 0;
    return { ...section, letter: rehearsalLetter(index), barFrom, barTo: barAt.get(section.lastBar) ?? barFrom - 1 };
  });
  return { naming, names, views, contextStrikes, sections, bars };
}

// ---- the axis

/**
 * The rows the names of a strike stand in, in a lane of the strip: one to a row where the lane has the rows for it; the
 * names of a larger chord several to a row, low to high, the lowest row filled first.
 * @param {string[]} names  low to high
 * @param {number} rows  how many the lane has, 1 or more
 * @returns {string[][]} from the top down
 */
export function nameRows(names, rows) {
  const abreast = Math.ceil(names.length / rows);
  const out = [];
  for (let i = 0; i < names.length; i += abreast) out.unshift(names.slice(i, i + abreast));
  return out;
}

/**
 * How wide such rows are.
 * @param {string[][]} rows  from nameRows
 * @param {number} size  of the names, px
 * @returns {number} px, not rounded: the widest row, with NAME_GAP between the names in it
 */
export function rowsWidth(rows, size) {
  const gap = Math.round(size * NAME_GAP);
  return Math.max(0, ...rows.map((row) => row.reduce((sum, name) => sum + nameWidth(name) * size, (row.length - 1) * gap)));
}

/**
 * How far after the now-line the first step waits while play is counted in to it.
 * @param {{ slot: number, ahead: number }} strip  the strip of a Layout
 * @returns {number} px
 */
export function countLead(strip) {
  return Math.round(Math.min(LEAD_SLOTS * strip.slot, strip.ahead / 3));
}

// How many slots a gap of `sixteenths` takes: its own length up to a beat, a quarter of the rest beyond.
const gapSlots = (sixteenths) => (sixteenths <= BEAT_SLOTS ? sixteenths : BEAT_SLOTS + (sixteenths - BEAT_SLOTS) * LONG_GAP_RATE);

// Where the Layout has no strip nobody draws along the axis; it is there all the same, with nothing pushed aside on it.
const NO_STRIP = { gapCap: 8, ahead: Infinity, name: 25, slot: 26, laneR: { rows: 0 }, laneL: { rows: 0 } };

function buildAxis(chart, { naming, views }, strip) {
  const steps = chart.steps;
  const sixteenth = chart.song.ppq / 4;
  const slots = (px) => px / strip.slot;
  // The px a hand's names take at a step: one to a row, or all of them, a larger chord's side by side.
  const wide = (hand, i, abreast) => {
    const view = views[i][hand];
    const rows = (hand === 'R' ? strip.laneR : strip.laneL).rows;
    if (!view || rows < 1) return 0; // a lane without room for names shows a mark
    if (abreast) return Math.ceil(rowsWidth(nameRows(view.names, rows), strip.name));
    // One to a row, a chord with more keys than rows has pips beside a name: they too must end before the next one.
    return Math.ceil(view.width * strip.name) + (naming !== 'letters' && view.names.length > rows ? 1 : 0);
  };
  const aside = (px) => (px > strip.slot ? slots(px) + HAIR : 0); // what fits into a slot asks for nothing
  // A letter leaves about a quarter of its size free in its slot by itself. A syllable is given as much, however large it is.
  const air = naming === 'letters' ? NAME_CLEAR : Math.max(NAME_CLEAR, Math.round(NAME_AIR * strip.name));
  const lead = slots(countLead(strip));
  const gaps = new Float64Array(steps.length); // from the step before, in slots
  const least = new Float64Array(steps.length); // what a gap cannot do without
  const struck = { R: views[0]?.R ? 0 : -1, L: views[0]?.L ? 0 : -1 }; // each hand's strike before
  for (let i = 1; i < steps.length; i++) {
    const [R, L] = [wide('R', i - 1, false), wide('L', i - 1, false)];
    // Two steps never share a slot, and a step after a bar line leaves room for the line. In letters every name fits into
    // its slot; some syllables are wider (Sol and a flat most of all), and those alone push what follows aside.
    least[i] = Math.max(
      steps[i].bar !== steps[i - 1].bar ? Math.max(1.5, aside(Math.max(R, L) + LINE_CLEAR)) : 1,
      views[i].R ? aside(R + air) : 0,
      views[i].L ? aside(L + air) : 0,
    );
    gaps[i] = Math.max(least[i], Math.min(strip.gapCap, gapSlots((steps[i].tick - steps[i - 1].tick) / sixteenth)));
    // The longest gap (gapCap) leaves room for a second step of two names side by side in letters. A chord of more of them, or in
    // syllables, may be twice as wide: the two gaps that lead to it give way, the longer first; and the last one by itself, so that
    // the chord is in sight too while play is counted in to the step before it.
    const room = slots(strip.ahead - Math.max(wide('R', i, true), wide('L', i, true))) - HAIR;
    gaps[i] = Math.max(least[i], Math.min(gaps[i], room - lead));
    if (i > 1 && gaps[i - 1] + gaps[i] > room) {
      gaps[i - 1] = Math.max(least[i - 1], Math.min(gaps[i - 1], Math.max(room / 2, room - gaps[i])));
      gaps[i] = Math.max(least[i], Math.min(gaps[i], room - gaps[i - 1]));
    }
    // A bar line must not run through a name, whichever hand is next: it makes way for the names of a chord that stand side by
    // side. Syllables would often reach a little too far for the next strike of their hand as well, and the strip would have to
    // leave some out: so that strike makes way for them too, within bounds (see GIVES_WAY). In letters it does not, and the line
    // makes way for what the strip has room for. All this as far as the chord that is to come stays in sight. Room for the names
    // comes first: where there is some for them but not for all of the air after them, they have what there is. What makes way
    // for the one hand does for the other as well.
    const line = steps[i].bar !== steps[i - 1].bar;
    const plain = naming === 'letters';
    let more = 0;
    for (const hand of ['R', 'L']) {
      const from = struck[hand];
      const again = Boolean(views[i][hand]);
      if (again) struck[hand] = i;
      if (from < 0 || !(line || (again && !plain))) continue;
      let way = 0;
      for (let k = from + 1; k <= i; k++) way += gaps[k];
      const [need, good] = steps[i].bar !== steps[from].bar ? [LINE_CLEAR, LINE_CLEAR] : [NAME_CLEAR, air];
      const lack = slots(wide(hand, from, true) + need) + HAIR - way;
      let most = Math.min(room - lead - gaps[i], room - gaps[i - 1] - gaps[i]);
      if (!line) most = Math.min(most, way * GIVES_WAY);
      else if (again && plain) most = Math.min(most, slots(LINE_CLEAR - NAME_CLEAR) + 2 * HAIR); // more: a name goes
      if (lack <= most) more = Math.max(more, Math.min(most, lack + slots(good - need)));
    }
    gaps[i] += more;
  }
  const x = new Float64Array(steps.length);
  for (let i = 1; i < steps.length; i++) x[i] = x[i - 1] + gaps[i];
  const ticks = steps.map((step) => step.tick);
  const outside = (sixteenths) => Math.min(strip.gapCap, gapSlots(sixteenths));
  const xAtTick = (tick) => {
    const n = ticks.length;
    if (n === 0) return tick / sixteenth;
    if (tick <= ticks[0]) return x[0] - outside((ticks[0] - tick) / sixteenth);
    if (tick >= ticks[n - 1]) return x[n - 1] + outside((tick - ticks[n - 1]) / sixteenth);
    let low = 0;
    let high = n - 1;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (ticks[middle] <= tick) low = middle;
      else high = middle;
    }
    return x[low] + ((tick - ticks[low]) / (ticks[high] - ticks[low])) * (x[high] - x[low]);
  };
  const last = steps.length - 1;
  const end = last < 0 ? 0 : x[last] + slots(Math.max(wide('R', last, false), wide('L', last, false)) + LINE_CLEAR);
  return { x, xAtTick, end };
}

// ---- the key windows

// How bad it is to move a window just before a step: nothing when the hand has had a beat of rest, more
// the shorter the rest, and most when a finger is still down.
function movePenalty(restSixteenths, held) {
  if (held) return 3;
  if (restSixteenths >= 4) return 0;
  if (restSixteenths >= 2) return 0.25;
  if (restSixteenths >= 1) return 0.5;
  return 1;
}

// The least of a row of values that only grows at its end and is only cut at its start. Of equal ones, the last.
function leastOfRow() {
  const row = []; // those that can still be the least: each less than all that follow it here
  let start = 0;
  return {
    add(at, value) {
      while (row.length > start && row[row.length - 1].value >= value) row.pop();
      row.push({ at, value });
    },
    from(at) {
      while (row[start].at < at) start += 1;
      return row[start];
    },
  };
}

// Plans the windows of one panel. `needs[i]` is { low, high } of the keys the panel must show at step i (low >
// high when it shows none), `rest[i]` the sixteenths its hand has had nothing down before step i, `held[i]`
// whether a finger is still down at step i.
function planWindows(chart, white, needs, rest, held) {
  const steps = chart.steps;
  const count = Math.min(white, PIANO.white);
  const at = new Uint16Array(steps.length);
  const list = [];
  const use = (low, high) => {
    // The stretch stands in the middle of the window where the keyboard allows it.
    const span = whiteSpan(low, high);
    const start = Math.max(0, Math.min(PIANO.white - count, whiteIndex(low) - Math.floor((count - span) / 2)));
    const found = list.findIndex((window) => window.low === start);
    if (found >= 0) return found;
    list.push({ low: start, count });
    return list.length - 1;
  };
  const fits = (low, high) => low > high || whiteSpan(low, high) <= count;

  // Cut every section into the stretches one window can show. Most sections are one stretch.
  const stretches = []; // { from, to, low, high }
  for (const section of chart.sections) {
    const first = section.firstStep;
    const n = section.lastStep - first + 1;
    let low = Infinity;
    let high = -Infinity;
    for (let i = first; i <= section.lastStep; i++) {
      if (needs[i].low < low) low = needs[i].low;
      if (needs[i].high > high) high = needs[i].high;
    }
    if (fits(low, high)) {
      stretches.push({ from: first, to: section.lastStep, low, high });
      continue;
    }
    // The fewest moves that show every step, moving where the hand rests. A stretch that starts at a step costs what
    // the steps before it cost at least, and the move to it. best[j] is the cheapest start for a stretch that ends
    // with step j, among those from which on one window shows it all. One pass does, whatever the length: a song may
    // be a single section of ten thousand steps.
    const best = new Int32Array(n);
    const lows = leastOfRow();
    const highs = leastOfRow(); // as negative numbers: the greatest of them is asked for
    const starts = leastOfRow();
    let least = 0;
    let earliest = 0;
    for (let j = 0; j < n; j++) {
      lows.add(j, needs[first + j].low);
      highs.add(j, -needs[first + j].high);
      starts.add(j, j === 0 ? 0 : least + 1 + movePenalty(rest[first + j], held[first + j]));
      // A step that no window can show whole still has to stand somewhere: alone.
      while (earliest < j && !fits(lows.from(earliest).value, -highs.from(earliest).value)) earliest += 1;
      const start = starts.from(earliest);
      least = start.value;
      best[j] = start.at;
    }
    const cuts = [];
    for (let j = n - 1; j >= 0; j = best[j] - 1) cuts.push(best[j]);
    cuts.reverse();
    for (let c = 0; c < cuts.length; c++) {
      const from = first + cuts[c];
      const to = c + 1 < cuts.length ? first + cuts[c + 1] - 1 : section.lastStep;
      let stretchLow = Infinity;
      let stretchHigh = -Infinity;
      for (let i = from; i <= to; i++) {
        if (needs[i].low < stretchLow) stretchLow = needs[i].low;
        if (needs[i].high > stretchHigh) stretchHigh = needs[i].high;
      }
      if (!fits(stretchLow, stretchHigh)) {
        // One step wider than the window: the top of it is shown, which is where the tune is.
        stretchLow = whiteKey(Math.max(0, whiteIndex(stretchHigh) + (isBlackKey(stretchHigh) ? 1 : 0) - count + 1));
      }
      stretches.push({ from, to, low: stretchLow, high: stretchHigh });
    }
  }

  // Neighbouring stretches that one window can show share it: a window that need not move stays.
  let i = 0;
  while (i < stretches.length) {
    let { low, high } = stretches[i];
    let j = i;
    while (j + 1 < stretches.length) {
      const nextLow = Math.min(low, stretches[j + 1].low);
      const nextHigh = Math.max(high, stretches[j + 1].high);
      if (!fits(nextLow, nextHigh)) break;
      low = nextLow;
      high = nextHigh;
      j += 1;
    }
    const window = low > high ? (list.length ? list.length - 1 : use(60, 60)) : use(low, high);
    for (let k = stretches[i].from; k <= stretches[j].to; k++) at[k] = window;
    i = j + 1;
  }

  if (!list.length) use(60, 60); // nothing to show at all: the keys round middle C

  // A window that has to move does so as early as it can: as soon as the hand has nothing more to show in
  // the old one, so that the new place is in sight while the hand travels.
  for (let k = steps.length - 1; k > 0; k--) {
    if (at[k] !== at[k - 1] && needs[k - 1].low > needs[k - 1].high) at[k - 1] = at[k];
  }
  return { list, at };
}

// What a panel must show at every step, and how long its hand has rested before each.
function panelNeeds(chart, score, panel) {
  const steps = chart.steps;
  const sixteenth = chart.song.ppq / 4;
  const shows = (hand) => panel.hand === 'B' || panel.hand === hand;
  const needs = [];
  const rest = new Float64Array(steps.length);
  const held = new Uint8Array(steps.length);
  let lastEnd = -Infinity; // tick at which the panel's hand let go of its last key
  for (const view of score.views) {
    const step = steps[view.index];
    let low = Infinity;
    let high = -Infinity;
    const take = (keys) => {
      if (!keys.length) return;
      if (keys[0] < low) low = keys[0];
      if (keys[keys.length - 1] > high) high = keys[keys.length - 1];
    };
    let end = -Infinity;
    let holding = false;
    for (const hand of ['R', 'L']) {
      if (!shows(hand)) continue;
      if (view[hand]) {
        take(view[hand].keys);
        end = Math.max(end, view[hand].end);
      }
      take(view.holds[hand]);
      if (view.holds[hand].length) holding = true;
    }
    // The hand that is not practised: its keys belong to the panel that shows that hand.
    if (view.context.length && chart.hands !== 'both' && shows(chart.hands === 'right' ? 'L' : 'R')) take(view.context);
    needs.push({ low, high });
    held[view.index] = holding ? 1 : 0;
    rest[view.index] = lastEnd === -Infinity ? Infinity : (step.tick - lastEnd) / sixteenth;
    if (end > lastEnd) lastEnd = end;
  }
  return { needs, rest, held };
}

/**
 * Works out what the parts draw for a chart in a layout, in the names that were chosen. Call it when one of them changes;
 * it does not look at anything else, and the same chart, layout and options always give the same result.
 *
 * The axis. Steps stand on a time axis measured in slots (a slot is a sixteenth note; the Layout says how
 * many px a slot is). A gap between two steps takes its own length up to a beat; every sixteenth beyond a
 * beat adds a quarter of a slot; no gap takes more than `layout.strip.gapCap` slots, which is how a narrow
 * strip always has the second step ahead in sight; and no gap takes less than one slot (one and a half
 * across a bar line). In letters that is all.
 *
 * Syllables are wider, and what follows them makes way, so that the sixteenths of a run keep the length they have in
 * letters wherever their names allow it. A name that leaves less than a quarter of its size free in a slot pushes the next
 * strike of its hand aside until it does ('Solb' alone is a slot and a quarter wide, 'Re' is not one); a chord whose names
 * stand side by side does so where a third more of the way to that strike is enough for them; and a bar line waits for all
 * the names before it. On the other side the gaps before a wide chord are shorter where it would not be whole in sight from
 * two steps before, or from the step before while play is counted in to that one.
 *
 * The windows. Every panel of the layout shows `panel.white` white keys. A window holds for a whole section
 * wherever the section fits in it, and for as many sections in a row as fit together. A section that is too
 * wide is cut where it costs least: as few moves as can be, each where the panel's hand has rested longest
 * and never, if it can be helped, while a finger is still down. A window that moves does so as soon as its
 * hand has nothing left to show in the old place.
 *
 * @param {import('./chart.js').Chart} chart
 * @param {import('./view-layout.js').Layout} layout  only the `gapCap`, `ahead`, `name` and `slot` of its strip, where it has
 *   one, the `rows` of the lanes, and the `hand` and `white` of its panels are read
 * @param {{ names?: 'letters' | 'solfege', chordNames?: boolean }} [options]  `names` ('letters'): what the notes and the
 *   roots of the chords are called; the layout should have been made for the same. `chordNames` (true): whether the
 *   harmony is shown; without it `chord` is '' at every step
 * @returns {Display}
 */
export function buildDisplay(chart, layout, { names = 'letters', chordNames = true } = {}) {
  const score = scoreOf(chart, names === 'solfege' ? 'solfege' : 'letters');
  const { x, xAtTick, end } = buildAxis(chart, score, layout.strip || NO_STRIP);
  const steps = score.views.map((view, i) => {
    const tick = chart.steps[i].tick;
    const hand = (handView) => {
      if (!handView) return null;
      const until = Math.min(handView.end, handView.next);
      const holdTo = Math.max(x[i], xAtTick(Math.max(tick, until)));
      const { keys, fingers, names: called, same, run } = handView;
      return { keys, fingers, names: called, same, run, holdTo };
    };
    return {
      index: view.index, x: x[i], width: view.width, bar: view.bar, section: view.section, chord: chordNames ? view.chord : '',
      R: hand(view.R), L: hand(view.L), holds: view.holds, holdFingers: view.holdFingers, context: view.context,
    };
  });
  // A bar begins at its line, or with its first step where that is struck a little before the line.
  const bars = score.bars.map((bar) => {
    const first = bar.firstStep <= bar.lastStep ? x[bar.firstStep] : Infinity;
    return { ...bar, x: Math.min(first, xAtTick(bar.tick)) };
  });
  const beats = [];
  chart.bars.forEach((bar) => {
    const beatTicks = (chart.song.ppq * 4) / bar.den;
    for (let beat = 2; beat <= bar.num; beat++) beats.push({ x: xAtTick(bar.tick + (beat - 1) * beatTicks) });
  });
  const contextStrikes = score.contextStrikes.map(({ tick, hand, keys, end }, i, all) => {
    const next = i + 1 < all.length ? all[i + 1].tick : Infinity;
    return { x: xAtTick(tick), hand, keys, holdTo: xAtTick(Math.max(tick, Math.min(end, next))) };
  });
  const windows = layout.panels.map((panel) => {
    const { needs, rest, held } = panelNeeds(chart, score, panel);
    return planWindows(chart, panel.white, needs, rest, held);
  });
  const lastTick = chart.steps.length ? chart.timeToTick(chart.duration) : 0;
  return {
    chart,
    naming: score.naming,
    names: score.names,
    steps,
    x,
    length: chart.steps.length ? Math.max(xAtTick(lastTick), end) : 0,
    xAt: (time) => xAtTick(chart.timeToTick(time)),
    bars,
    beats,
    sections: score.sections,
    contextStrikes,
    windows,
  };
}

/**
 * What decides whether a Display made for one layout is still right for another: the view compares these
 * keys and calls buildDisplay again only when they differ. (The chart and the options are the caller's to compare.)
 * @param {import('./view-layout.js').Layout} layout
 * @returns {string}
 */
export function displayKey(layout) {
  const { gapCap, ahead, name, slot, laneR, laneL } = layout.strip || NO_STRIP;
  const panels = layout.panels.map((panel) => `${panel.hand}${panel.white}`);
  return [gapCap, ahead, name, slot, laneR.rows, laneL.rows, ...panels].join('|');
}

// ---------------------------------------------------------------- the letter rows of a computer keyboard

// Two rows of keys by their place on the board (KeyboardEvent.code), so that they lie the same on every keyboard
// layout. A row plays white keys; black[i], on the row above it, plays the black key just below white[i] where the
// piano has one there. The two keys right of the 0 are missing from the top row: they move the rows.
const LETTER_ROWS = [
  {
    white: ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash'],
    black: ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'],
  },
  {
    white: ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight'],
    black: ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0'],
  },
];
const CODE_LABEL = { Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: '\'', BracketLeft: '[', BracketRight: ']' };

/** How far the letter rows can be moved from where they start, in octaves either way. */
export const LETTER_SHIFT_MAX = 2;

// What a row plays when its first white key is the one with this index: [code, midi] of every key the piano has.
function rowKeys({ white, black }, start) {
  const keys = white.map((code, i) => [code, whiteKey(start + i)]);
  black.forEach((code, i) => {
    const midi = whiteKey(start + i) - 1;
    if (isBlackKey(midi)) keys.push([code, midi]);
  });
  return keys.filter(([, midi]) => midi >= PIANO.low && midi <= PIANO.high);
}

/**
 * Where the two letter rows start in a section: the bottom row among the keys the left hand has there, the top row among
 * the right hand's and never before the bottom row ends; where one hand has all the notes the top row goes on right
 * there. Of all such places the one from which most steps of the section can be played without moving the rows, and of
 * several the one where most often each hand finds all of its keys on its own row. (A left hand that spans three octaves
 * does not fit on ten keys: the steps that are left take a press of a key that moves the rows.)
 * @param {import('./chart.js').Chart} chart
 * @param {number} section  index into chart.sections
 * @returns {[number, number]} the white key (whiteIndex) the bottom row and the top row start on
 */
export function letterStarts(chart, section) {
  const { firstStep, lastStep } = chart.sections[section];
  const hands = { L: [], R: [] };
  const chords = new Map(); // the same few chords come again and again: each is weighed once, with its count
  for (const { notes } of chart.steps.slice(firstStep, lastStep + 1)) {
    const chord = { L: [], R: [], count: 0 };
    for (const { hand, midi } of notes) {
      chord[hand].push(midi);
      hands[hand].push(whiteIndex(midi));
    }
    const key = `${chord.L}|${chord.R}`;
    if (!chords.has(key)) chords.set(key, chord);
    chords.get(key).count += 1;
  }
  const [bottom, top] = LETTER_ROWS;
  const [first, second] = hands.L.length && hands.R.length ? [hands.L, hands.R] : [[...hands.L, ...hands.R], [0]];
  const plays = (row, start) => new Set(rowKeys(row, start).map(([, midi]) => midi));
  const reach = (keys, ...rows) => keys.every((midi) => rows.some((row) => row.has(midi)));
  let best = { reached: -1, apart: -1, starts: [0, 0] };
  for (let low = Math.min(...first); low <= Math.max(...first); low++) {
    const lowKeys = plays(bottom, low);
    const end = low + bottom.white.length;
    for (let high = Math.max(end, Math.min(...second)); high <= Math.max(end, ...second); high++) {
      const highKeys = plays(top, high);
      let reached = 0;
      let apart = 0;
      for (const { L, R, count } of chords.values()) {
        if (reach([...L, ...R], lowKeys, highKeys)) reached += count;
        if (reach(L, lowKeys) && reach(R, highKeys)) apart += count;
      }
      if (reached > best.reached || (reached === best.reached && apart > best.apart)) best = { reached, apart, starts: [low, high] };
    }
  }
  return best.starts;
}

/**
 * The keys of a computer keyboard that play the piano while the screen keys are the input. The bottom letter row (Z to /
 * on a US keyboard) is ten white keys with the black ones on the row above it, the top letter row (Q to ]) twelve with
 * the black ones on the digits. The two keys right of the 0 move both an octave down or up (the view keeps that shift).
 *
 * @param {number} shift  octaves the rows are moved by, -LETTER_SHIFT_MAX to LETTER_SHIFT_MAX
 * @param {[number, number]} starts  from letterStarts
 * @param {Map<string, string>} [printed]  what is printed on a key, by code, where that is known; a US keyboard's
 *   otherwise
 * @returns {{ shift: number, low: number, high: number, byCode: Map<string, number>, byMidi: Map<number, string> }}
 *   `byCode`: KeyboardEvent.code -> midi key. `byMidi`: midi key -> what is printed on that computer key, for writing on
 *   the piano keys; where both rows reach a key, the top row's. `low` and `high`: the lowest and highest key they reach
 */
export function letterKeys(shift, starts, printed = new Map()) {
  const octaves = Math.min(LETTER_SHIFT_MAX, Math.max(-LETTER_SHIFT_MAX, shift));
  const keys = LETTER_ROWS.flatMap((row, i) => rowKeys(row, starts[i] + 7 * octaves));
  const label = (code) => printed.get(code) || CODE_LABEL[code] || code.replace(/^Key|^Digit/, '');
  const midis = keys.map(([, midi]) => midi);
  return {
    shift: octaves,
    low: Math.min(...midis),
    high: Math.max(...midis),
    byCode: new Map(keys),
    byMidi: new Map(keys.map(([code, midi]) => [midi, label(code)])),
  };
}

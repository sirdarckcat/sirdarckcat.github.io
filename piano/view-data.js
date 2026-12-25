// What the parts draw, worked out from a Chart once: where every step stands on the time axis of the
// strip, the bar and beat lines, which names are written out and which are "the same again", which keys a
// finger still holds, and which stretch of the keyboard each panel shows at every step.
//
// Everything here is pure: no DOM, no clock. buildDisplay(chart, layout) is called by the view when the
// chart or the layout changes, never on a step; the parts then only look things up by step index.

import { isBlackKey, keyPrefersFlats, noteName } from './theory.js';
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
 * Every key a picture of `count` white keys starting at white key `low` shows, in order: the white keys and
 * the black keys that lie wholly between two of them.
 * @param {number} low  index of the first white key
 * @param {number} count  number of white keys
 * @returns {number[]} midi numbers, ascending
 */
export function keysIn(low, count) {
  const first = whiteKey(low);
  const last = whiteKey(low + count - 1);
  const keys = [];
  for (let midi = first; midi <= last; midi++) keys.push(midi);
  return keys;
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
 * the most keys each hand strikes at once.
 *
 * @param {import('./chart.js').Chart | null} chart
 * @returns {{ hands: 'both' | 'right' | 'left', whiteRight: number, whiteLeft: number, whiteBoth: number,
 *   chordRight: number, chordLeft: number }} for no chart, what layoutFor assumes by default
 */
export function chartFacts(chart) {
  if (!chart || !chart.steps.length) {
    return { hands: chart?.hands ?? 'both', whiteRight: 18, whiteLeft: 20, whiteBoth: 36, chordRight: 4, chordLeft: 3 };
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
  const most = (list) => Math.max(1, ...list.filter((span) => span.low <= span.high).map((span) => whiteSpan(span.low, span.high)));
  return {
    hands: chart.hands,
    whiteRight: most(spans.R),
    whiteLeft: most(spans.L),
    whiteBoth: most(spans.B),
    chordRight: chord.R,
    chordLeft: chord.L,
  };
}

/**
 * What one hand strikes at a step.
 * @typedef {object} HandView
 * @property {number[]} keys  midi, ascending
 * @property {string[]} names  their names in the spelling of the song's key ('Bb', 'F#'), same order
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
 * @property {string} chord  the harmony in force ('' before the first)
 * @property {HandView | null} R  what the right hand strikes; null when it strikes nothing here
 * @property {HandView | null} L  the same for the left hand
 * @property {{ R: number[], L: number[] }} holds  keys a finger of a practised hand is still on: struck at an
 *   earlier step, written to last more than a 32nd note past this one, and not struck again here. Ascending.
 *   Keys that only ring on in the pedal are not among them
 * @property {number[]} context  keys the hand that is not practised has down at this step: struck with it
 *   (within a 64th) or held over from before. Ascending; always empty when both hands are practised
 */

/**
 * Which stretch of the keyboard a panel shows at every step.
 * @typedef {object} WindowPlan
 * @property {'R' | 'L' | 'B'} hand  the panel's hand, as in the Layout
 * @property {number} white  white keys in a window (the panel's `white`)
 * @property {Array<{ low: number, count: number }>} list  the distinct windows in order of first use: `low` is
 *   the index of the first white key shown (see whiteIndex), `count` is `white`
 * @property {Uint16Array} at  for every step, an index into `list`
 * @property {number} moves  how often the window changes from one step to the next
 * @property {number} movesInside  how many of them a section forced by being wider than the window (the rest
 *   are moves between sections)
 * @property {number} movesHeld  how many fall where the hand still has a key down (it cannot rest there)
 * @property {number} cut  steps with a key that no window of this size can show together with the others
 */

/**
 * Everything the parts draw from, for one chart and one layout.
 * @typedef {object} Display
 * @property {import('./chart.js').Chart} chart
 * @property {boolean} flats  whether names are spelled with flats
 * @property {string[]} names  the name of every key, by midi number
 * @property {StepView[]} steps  one for every step of the chart
 * @property {Float64Array} x  the position of every step on the axis in slots (the same as steps[i].x)
 * @property {number} length  the axis position of the end of the song
 * @property {(time: number) => number} xAt  axis position (slots) of a song time in seconds: steps stand at
 *   their own position and time runs evenly between two steps
 * @property {(tick: number) => number} xAtTick  the same for a tick
 * @property {(from: number, to: number) => [number, number]} stepsBetween  the first and last index of the
 *   steps whose position lies in [from, to] (slots); the first is greater than the last when there is none
 * @property {Array<{ number: number, x: number, tick: number, time: number, firstStep: number, lastStep: number,
 *   section: number }>} bars  every bar of the song; `firstStep` is greater than `lastStep` for a bar without steps
 * @property {Array<{ x: number, bar: number, beat: number }>} beats  the beats inside the bars (2, 3, 4 ...)
 * @property {Array<{ index: number, letter: string, name: string, firstStep: number, lastStep: number,
 *   firstBar: number, lastBar: number, barFrom: number, barTo: number }>} sections  with their rehearsal
 *   letters; `barFrom` and `barTo` are indices into `bars` (inclusive)
 * @property {Array<{ x: number, tick: number, time: number, hand: 'R' | 'L', keys: number[], names: string[],
 *   holdTo: number }>} contextStrikes  what the hand that is not practised plays, strike by strike, for the
 *   faint lane of the strip; empty when both hands are practised
 * @property {WindowPlan[]} windows  one for every panel of the layout, in the same order
 * @property {{ gapCap: number, compressed: number, longestGap: number }} axis  how the axis was made: the cap
 *   on a gap in slots, how many gaps were shortened, and the longest gap in sixteenths
 */

// ---- the score: everything that does not depend on the layout, made once per chart

const scores = new WeakMap();

function scoreOf(chart) {
  let score = scores.get(chart);
  if (!score) {
    score = buildScore(chart);
    scores.set(chart, score);
  }
  return score;
}

function buildScore(chart) {
  const ppq = chart.song.ppq;
  const flats = keyPrefersFlats(chart.song.key ?? null);
  const names = Array.from({ length: 128 }, (_, midi) => noteName(midi, { flats, octave: false }));
  const stillDown = ppq / 8; // a 32nd note: a key written to end sooner than this after a step is not held at it
  const sameWithin = SAME_AGAIN_BEATS * ppq;

  const views = [];
  const active = []; // notes of practised hands whose keys are down: { midi, hand, end }
  const last = { R: null, L: null }; // each hand's strike before: { step, tick, keys, bar, section, view }
  let chord = '';
  for (const step of chart.steps) {
    if (step.chord) chord = step.chord;
    const struck = new Set(step.notes.map((note) => note.midi));
    const holds = { R: [], L: [] };
    for (let i = active.length - 1; i >= 0; i--) {
      const note = active[i];
      if (note.end <= step.tick + stillDown || struck.has(note.midi)) active.splice(i, 1);
      else holds[note.hand].push(note.midi);
    }
    holds.R.sort((a, b) => a - b);
    holds.L.sort((a, b) => a - b);

    const view = { index: step.index, x: 0, width: 0, bar: step.bar, section: step.section, chord, R: null, L: null, holds, context: [] };
    for (const hand of ['R', 'L']) {
      const notes = step.notes.filter((note) => note.hand === hand);
      if (!notes.length) continue;
      const keys = notes.map((note) => note.midi);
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
        names: keys.map((key) => names[key]),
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
      for (const note of notes) active.push({ midi: note.midi, hand, end: note.tick + note.dur });
      view.width = Math.max(view.width, ...handView.names.map((name) => nameWidth(name)));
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
      contextStrikes.push({
        x: 0, tick: note.tick, time: note.time, hand: note.hand, keys: [note.midi], names: [], holdTo: 0, end: note.tick + note.dur,
      });
    }
  }
  for (let i = 0; i < contextStrikes.length; i++) {
    const strike = contextStrikes[i];
    strike.keys.sort((a, b) => a - b);
    strike.names = strike.keys.map((key) => names[key]);
    strike.next = i + 1 < contextStrikes.length ? contextStrikes[i + 1].tick : Infinity;
  }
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

  const sections = chart.sections.map((section, index) => ({
    index,
    letter: rehearsalLetter(index),
    name: section.name,
    firstStep: section.firstStep,
    lastStep: section.lastStep,
    firstBar: section.firstBar,
    lastBar: section.lastBar,
    barFrom: 0,
    barTo: -1,
  }));
  const bars = chart.bars.map((bar) => ({
    number: bar.number, x: 0, tick: bar.tick, time: bar.time, firstStep: 0, lastStep: -1, section: sectionAtTick(chart, bar.tick),
  }));
  const barAt = new Map(bars.map((bar, i) => [bar.number, i]));
  for (const bar of bars) bar.firstStep = chart.steps.length;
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
      bars[i].section = chart.steps[bars[i].firstStep].section;
    }
  }
  for (const section of sections) {
    section.barFrom = barAt.get(section.firstBar) ?? 0;
    section.barTo = barAt.get(section.lastBar) ?? section.barFrom - 1;
  }
  return { flats, names, views, contextStrikes, sections, bars };
}

// ---- the axis

// How many slots a gap of `sixteenths` takes: its own length up to a beat, a quarter of the rest beyond.
const gapSlots = (sixteenths) => (sixteenths <= BEAT_SLOTS ? sixteenths : BEAT_SLOTS + (sixteenths - BEAT_SLOTS) * LONG_GAP_RATE);

function buildAxis(chart, gapCap) {
  const steps = chart.steps;
  const sixteenth = chart.song.ppq / 4;
  const x = new Float64Array(steps.length);
  let compressed = 0;
  let longest = 0;
  for (let i = 1; i < steps.length; i++) {
    const gap = (steps[i].tick - steps[i - 1].tick) / sixteenth;
    // Two steps never share a slot, and a step after a bar line leaves room for the line.
    const least = steps[i].bar !== steps[i - 1].bar ? 1.5 : 1;
    const slots = Math.min(gapCap, Math.max(least, gapSlots(gap)));
    if (slots < gap - 1e-9) compressed += 1;
    if (gap > longest) longest = gap;
    x[i] = x[i - 1] + slots;
  }
  const ticks = steps.map((step) => step.tick);
  const outside = (sixteenths) => Math.min(gapCap, gapSlots(sixteenths));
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
  const stepsBetween = (from, to) => {
    let low = 0;
    let high = x.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (x[middle] < from) low = middle + 1;
      else high = middle;
    }
    const first = low;
    high = x.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (x[middle] <= to) low = middle + 1;
      else high = middle;
    }
    return [first, low - 1];
  };
  return { x, xAtTick, stepsBetween, compressed, longest };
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

// Plans the windows of one panel. `needs[i]` is { low, high } of the keys the panel must show at step i (low >
// high when it shows none), `rest[i]` the sixteenths its hand has had nothing down before step i, `held[i]`
// whether a finger is still down at step i.
function planWindows(chart, hand, white, needs, rest, held) {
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
  let cut = 0;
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
    // The fewest moves that show every step, moving where the hand rests: cost[j] is the least cost of
    // showing the first j steps of the section, and a new stretch may start at any step.
    const cost = new Float64Array(n + 1).fill(Infinity);
    const startOf = new Int32Array(n + 1);
    cost[0] = 0;
    for (let j = 1; j <= n; j++) {
      let stretchLow = Infinity;
      let stretchHigh = -Infinity;
      for (let k = j - 1; k >= 0; k--) {
        const need = needs[first + k];
        if (need.low < stretchLow) stretchLow = need.low;
        if (need.high > stretchHigh) stretchHigh = need.high;
        // A step that no window can show whole still has to stand somewhere: alone.
        if (!fits(stretchLow, stretchHigh) && k < j - 1) break;
        const move = k === 0 ? 0 : 1 + movePenalty(rest[first + k], held[first + k]);
        if (cost[k] + move < cost[j]) {
          cost[j] = cost[k] + move;
          startOf[j] = k;
        }
      }
    }
    const cuts = [];
    for (let j = n; j > 0; j = startOf[j]) cuts.push(startOf[j]);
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
        cut += to - from + 1;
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

  // Counted before the next pass blurs it: how many moves were forced inside a section.
  let movesInside = 0;
  for (let k = 1; k < steps.length; k++) {
    if (at[k] !== at[k - 1] && steps[k].section === steps[k - 1].section) movesInside += 1;
  }

  // A window that has to move does so as early as it can: as soon as the hand has nothing more to show in
  // the old one, so that the new place is in sight while the hand travels.
  for (let k = steps.length - 1; k > 0; k--) {
    if (at[k] !== at[k - 1] && needs[k - 1].low > needs[k - 1].high) at[k - 1] = at[k];
  }

  let moves = 0;
  let movesHeld = 0;
  for (let k = 1; k < steps.length; k++) {
    if (at[k] === at[k - 1]) continue;
    moves += 1;
    if (held[k]) movesHeld += 1;
  }
  return { hand, white: count, list, at, moves, movesInside, movesHeld, cut };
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
 * Works out what the parts draw for a chart in a layout. Call it when either changes; it does not look at
 * anything else, and the same chart and layout always give the same result.
 *
 * The axis. Steps stand on a time axis measured in slots (a slot is a sixteenth note; the Layout says how
 * many px a slot is). A gap between two steps takes its own length up to a beat; every sixteenth beyond a
 * beat adds a quarter of a slot; no gap takes more than `layout.strip.gapCap` slots, which is how a narrow
 * strip always has the second step ahead in sight; and no gap takes less than one slot (one and a half
 * across a bar line).
 *
 * The windows. Every panel of the layout shows `panel.white` white keys. A window holds for a whole section
 * wherever the section fits in it, and for as many sections in a row as fit together. A section that is too
 * wide is cut where it costs least: as few moves as can be, each where the panel's hand has rested longest
 * and never, if it can be helped, while a finger is still down. A window that moves does so as soon as its
 * hand has nothing left to show in the old place.
 *
 * @param {import('./chart.js').Chart} chart
 * @param {import('./view-layout.js').Layout} layout  only `strip.gapCap` and the `hand` and `white` of its
 *   panels are read
 * @returns {Display}
 */
export function buildDisplay(chart, layout) {
  const score = scoreOf(chart);
  const gapCap = layout.strip.gapCap;
  const axis = buildAxis(chart, gapCap);
  const { x, xAtTick } = axis;
  const steps = score.views.map((view, i) => {
    const tick = chart.steps[i].tick;
    const hand = (handView) => {
      if (!handView) return null;
      const until = Math.min(handView.end, handView.next);
      const holdTo = Math.max(x[i], xAtTick(Math.max(tick, until)));
      return { keys: handView.keys, names: handView.names, same: handView.same, run: handView.run, holdTo };
    };
    return {
      index: view.index, x: x[i], width: view.width, bar: view.bar, section: view.section, chord: view.chord,
      R: hand(view.R), L: hand(view.L), holds: view.holds, context: view.context,
    };
  });
  const bars = score.bars.map((bar) => ({ ...bar, x: xAtTick(bar.tick) }));
  const beats = [];
  chart.bars.forEach((bar) => {
    const beatTicks = (chart.song.ppq * 4) / bar.den;
    for (let beat = 2; beat <= bar.num; beat++) beats.push({ x: xAtTick(bar.tick + (beat - 1) * beatTicks), bar: bar.number, beat });
  });
  const contextStrikes = score.contextStrikes.map((strike) => ({
    x: xAtTick(strike.tick),
    tick: strike.tick,
    time: strike.time,
    hand: strike.hand,
    keys: strike.keys,
    names: strike.names,
    holdTo: xAtTick(Math.max(strike.tick, Math.min(strike.end, strike.next))),
  }));
  const windows = layout.panels.map((panel) => {
    const { needs, rest, held } = panelNeeds(chart, score, panel);
    return planWindows(chart, panel.hand, panel.white, needs, rest, held);
  });
  const lastTick = chart.steps.length ? chart.timeToTick(chart.duration) : 0;
  return {
    chart,
    flats: score.flats,
    names: score.names,
    steps,
    x,
    length: chart.steps.length ? xAtTick(lastTick) : 0,
    xAt: (time) => xAtTick(chart.timeToTick(time)),
    xAtTick,
    stepsBetween: axis.stepsBetween,
    bars,
    beats,
    sections: score.sections,
    contextStrikes,
    windows,
    axis: { gapCap, compressed: axis.compressed, longestGap: axis.longest },
  };
}

/**
 * What decides whether a Display made for one layout is still right for another: the view compares these
 * keys and calls buildDisplay again only when they differ.
 * @param {import('./view-layout.js').Layout} layout
 * @returns {string}
 */
export function displayKey(layout) {
  return `${layout.strip.gapCap}|${layout.panels.map((panel) => `${panel.hand}${panel.white}`).join(',')}`;
}

/**
 * How many whole steps are in sight ahead of the step that is due, in a strip of a given layout: the steps
 * after it whose names end before the right edge of the strip.
 * @param {Display} display
 * @param {import('./view-layout.js').Layout['strip']} strip  the layout's strip
 * @param {number} step  index of the step that is due
 * @returns {number}
 */
export function stepsAhead(display, strip, step) {
  const from = display.x[step];
  let count = 0;
  for (let i = step + 1; i < display.steps.length; i++) {
    const right = (display.x[i] - from) * strip.slot + display.steps[i].width * strip.name;
    if (right > strip.ahead) break;
    count += 1;
  }
  return count;
}

// ---------------------------------------------------------------- the letter rows of a computer keyboard

// Two rows of white keys with the keys above them as the black ones, by the place of a key on the board
// (KeyboardEvent.code), so that the rows lie the same on every keyboard layout.
const LETTER_ROWS = [
  {
    base: 48, // C3
    white: ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash'],
    black: { KeyS: 0, KeyD: 1, KeyG: 3, KeyH: 4, KeyJ: 5, KeyL: 7, Semicolon: 8 },
  },
  {
    base: 60, // C4
    white: ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP'],
    black: { Digit2: 0, Digit3: 1, Digit5: 3, Digit6: 4, Digit7: 5, Digit9: 7, Digit0: 8 },
  },
];
const CODE_LABEL = { Comma: ',', Period: '.', Slash: '/', Semicolon: ';' };
const WHITE_STEPS = [0, 2, 4, 5, 7, 9, 11];

/** How far the letter rows can be moved, in octaves either way: from C1 at the bottom to E7 at the top. */
export const LETTER_SHIFT_MAX = 2;

/**
 * The keys of a computer keyboard that play the piano while the screen keys are the input, as the view
 * maps them (ui-build.md, "the letter rows play keys"). The bottom letter row (Z X C V B N M , . /) is ten
 * white keys from C3 with the black keys on the row above it (S D, G H J, L ;); the top letter row (Q to P)
 * is ten white keys from C4 with its black keys on the digits (2 3, 5 6 7, 9 0). The keys "-" and "=" move
 * both rows an octave down or up (the view keeps that shift).
 *
 * @param {number} [shift=0]  octaves the rows are moved by, -2 to 2
 * @returns {{ shift: number, low: number, high: number, byCode: Map<string, number>, byMidi: Map<number, string> }}
 *   `byCode`: KeyboardEvent.code -> midi key. `byMidi`: midi key -> what is printed on that computer key on
 *   a QWERTY board ('Z', ',', '2'), for writing on the piano keys; where both rows reach a key, the top
 *   row's. `low` and `high`: the lowest and highest key the rows reach.
 */
export function letterKeys(shift = 0) {
  const octaves = Math.min(LETTER_SHIFT_MAX, Math.max(-LETTER_SHIFT_MAX, Math.round(Number(shift)) || 0));
  const byCode = new Map();
  const byMidi = new Map();
  const label = (code) => CODE_LABEL[code] || code.replace(/^Key|^Digit/, '');
  for (const row of LETTER_ROWS) {
    const base = row.base + 12 * octaves;
    const whiteAt = (index) => base + 12 * Math.floor(index / 7) + WHITE_STEPS[index % 7];
    row.white.forEach((code, index) => {
      byCode.set(code, whiteAt(index));
      byMidi.set(whiteAt(index), label(code));
    });
    for (const [code, index] of Object.entries(row.black)) {
      byCode.set(code, whiteAt(index) + 1);
      byMidi.set(whiteAt(index) + 1, label(code));
    }
  }
  const keys = [...byMidi.keys()];
  return { shift: octaves, low: Math.min(...keys), high: Math.max(...keys), byCode, byMidi };
}

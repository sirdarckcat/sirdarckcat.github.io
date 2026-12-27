/**
 * view-strip.js: the part strip. The band part, read from left to right against a line that stands still: what comes
 * next, and what became of what was played.
 *
 * createStrip(root, { onAction }) -> { update(state), frame({ songTime }), destroy() }
 * - `root`: an empty element that the view has placed at `layout.strip`. The strip fills it and sets data attributes
 *   on it; the inline style is the view's.
 * - `onAction({ type: 'seek', step })` is all that leaves it: a bar was tapped while play is paused, ready or
 *   finished. `step` is the first of that bar: a bar is a target a finger can hit, a name is not.
 * - `update(state)` shows a state: `state.model` is the Model (./model.js), of which the strip reads `practice`,
 *   `settings` and `input.source`; `state.layout` the Layout (view-layout.js) and `state.display` the Display
 *   (view-data.js). These two are the same objects for as long as nothing in them changes, which is how the strip
 *   knows what it can keep. `practice.results` is one live array: `practice.revision` says when it changed.
 * - `frame({ songTime })` moves the strip to a time of the song, on every animation frame while the clock runs. It
 *   sets transforms and nothing else; only when the clock leaves what is in the document (a seek, a loop that comes
 *   round) does it build the columns there, once, instead of showing an empty sheet until the next update.
 *
 * How it is built. planStrip() turns a Display and a Layout into plain numbers: where every tile, bar line, beat line,
 * rail label and hold bar stands, in px along one axis. createStrip() puts those numbers into the document: one
 * element, the track, holds whatever moves and is moved by one transform; only what lies near the window is in it (a
 * column for each step), so a step costs a few class changes, at most a few new columns, and the transform. Nothing
 * is measured in the document, no timer runs, and no size is decided by a media query.
 *
 * What the player can rely on:
 * - The next strike of each hand is written out in names. Only what repeats it, further on, is a slash.
 * - A chord with more keys than its lane has rows sets its names side by side, low to high, as the flags over the keys
 *   stand. Where the next strike is too near for that, the highest and the lowest name stay, and a pip counts each key
 *   between them that is not named.
 * - One mark of the past is always in sight: where the past zone is too narrow for the place of the step that was
 *   finished last, its mark stands at the left end of the zone, unless a late step needs the room itself. At rest,
 *   whatever would be cut in two by the tag column is taken out of sight, and the names of what has gone by end at the
 *   now-line, however wide they are.
 * - A verdict is told by its shape, a hand by its lane, its letter and its shape; colour only says it again. Nothing is
 *   set under 25 px.
 * - While play is counted in, the first steps stand still in sight, and the strip begins to run in the last beat.
 * - A loop is marked the way a chart marks a repeat, and behind the repeat sign stands its beginning again.
 * - Held, play-along stands at the step that is due, wherever the clock was: that is the step it goes on with.
 *   Listening goes on from where it was held, and the strip stays there, whatever is set in the menu meanwhile.
 * - A bar is as wide as what is played in it, and some are narrower than all their label has to say. There the rail
 *   says less, never smaller: the harmony goes first, then the number; a rehearsal letter stays.
 */

import { countLead, NAME_CLEAR, NAME_GAP, nameRows, rowsWidth } from './view-data.js';
import { CAP_HEIGHT, chordHtml, chordText, iconSvg, NAME_HEIGHT, nameSvg, STATUS_ICON } from './view-glyphs.js';
import { MIN_TEXT, STRIP_LANE_PAD } from './view-layout.js';

const HANDS = ['R', 'L'];
const SEEK_STATES = ['paused', 'ready', 'finished'];

// The drawing, in px. They are tuned against one another: a bar line stands just before its downbeat so that it lies
// under the now-line when that step is due, a hold bar keeps clear of the names on both sides, and so on.
const BAR_LINE = 3; // width of a bar line
const NOW_HALF = 3; // half the width of the now-line
const RING = 5; // what the block of the step that is due adds round its names: RING_FILL of colour and a keyline
const RING_FILL = 3;
const FILL_LEAST = 2; // of the colour on the right of a syllable, whatever is behind it: a flat must not run into the keyline
const LINE_CLEAR = 4; // air between a name and the bar line after it
const TAG_CLEAR = 2; // the least air between the tag column and what stands behind the now-line, at rest
const BEAT_BEFORE = 5; // a beat line stands this far before its beat, so that it never runs through a name
const RAIL_PIN = 4; // where the label that is in force stands, from the left edge
const RAIL_AFTER = 11; // from a bar line to its label: the line, and room for the dots of a repeat sign
const RAIL_BEFORE = 8; // from a label to the bar line after it: the dots of a repeat sign on the other side
const RAIL_GAP = RAIL_BEFORE + RAIL_AFTER; // from a label to the next one: a bar line passes between any two
const RAIL_PART_GAP = 5; // between the parts of one label: letter, number, harmony
const RAIL_BOX_INSET = 8; // a boxed number is this much lower than the rail,
const RAIL_BOX_LEAST = 6; // or this much at least, where a letter in its frame needs the room
const RAIL_BOX_AIR = 6; // what a letter needs besides its own height: the frame of 2 px and a px of air, above and below
const HOLD_AFTER = 7; // from a tile to its hold bar
const HOLD_BEFORE = 19; // a hold bar ends this far before the place where the keys are left
const HOLD_LEAST = 12; // with less than this of it left beside the tag column, at rest, it is no longer shown
const RUN_FROM = 3; // a run is counted from this many strikes on: two are seen at a glance
const COUNT_CLEAR = RING + 1; // from the names to the count of their run: the block of the due step passes between
const COUNT_NEAR = 2; // the least that may lie between them (the count then hides while its step is due)
const PIP_GAP = 3; // between a name and the pips beside it
const PIP_LEAST = 3; // a pip is never smaller than this
const PIP_ROW_GAP = 2; // between two pips
const PIPS_MOST = 4; // more keys than this are not told apart as pips
const CROSSES_MOST = 3; // more wrong keys than this are not told apart as crosses
const CORNER_CROSS = 8; // a cross on the corner of a mark, and how far the row of them stands out at its right:
const CORNER_OUT = 2; // both as in view-strip.css, .st-bad.over
const FOOT = 4; // px under the lanes: the rule that closes the strip
const WINDOW_SLOTS = 4; // slots built beyond the longest gap on each side of what is in sight
const AWAY = 'translate3d(0,-9999px,0)'; // out of sight without a class change (frame may only set transforms)

const GONE = 'dim gone'; // the look of a step behind the now-line that has no verdict (see stepLook)

// The looks of a step, made once: stepLook() runs for every column in sight on every step.
const LOOKS = Object.freeze(
  Object.fromEntries(
    Object.keys(STATUS_ICON).map((status) => [status, [0, 1, 2, 3, 4].map((wrong) => `v s-${status}${wrong ? ` w${wrong}` : ''}`)]),
  ),
);

const laneOf = (strip, hand) => (hand === 'R' ? strip.laneR : strip.laneL);

// The first index of a list sorted by `key` whose value is not below `value` (the length when there is none).
function firstAtLeast(list, key, value) {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle][key] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

// The last index of a list sorted by `key` whose value is not above `value` (-1 when there is none).
function lastAtMost(list, key, value) {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle][key] <= value) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/**
 * The sizes the strip derives from the Layout's: what the Layout does not name is a share of the name size, so
 * that a strip with larger names has heavier hold bars and larger pips too.
 *
 * @param {import('./view-layout.js').Layout['strip']} strip
 * @returns {{ gap: number, hold: number, dot: number, cross: number, count: number, box: number,
 *   mark: { R: number, L: number }, past: number, pin: number }}
 *   px: `gap` between two names side by side; `hold` height of a hold bar; `dot` the mark that stands for a strike
 *   where a lane has no room for names, and for a strike of the hand that is not practised; `cross` one cross of the
 *   wrong-key count (three of them fit between the tag column and the now-line); `count` type size of a run's count
 *   (never under 25); `box` height of a boxed bar number in the rail; `mark` size of a verdict mark in each lane
 *   (`strip.mark`, less where the lane is lower than that); `past` the width of the zone between the tag column and
 *   the now-line; `pin` from the tag column to the mark that is pinned there (so that three crosses centred under it
 *   stay in the zone, with a little air on their left where the zone is wide enough for that)
 */
export function stripSizes(strip) {
  const markIn = (lane) => Math.max(6, Math.min(strip.mark, lane.h - 2));
  const past = Math.max(0, strip.nowX - NOW_HALF - strip.tag);
  const cross = Math.max(8, Math.min(Math.round(strip.mark * 0.5), Math.floor((past - 2) / 3)));
  const pin = Math.max(0, Math.min(Math.floor((past - strip.mark) / 2), Math.ceil((3 * cross + 2 - strip.mark) / 2) + TAG_CLEAR));
  const framed = Math.ceil(strip.label * CAP_HEIGHT) + RAIL_BOX_AIR;
  return {
    gap: Math.round(strip.name * NAME_GAP),
    hold: Math.max(5, Math.round(strip.name * 0.27)),
    dot: Math.max(6, Math.round(strip.name * 0.3)),
    cross,
    count: Math.max(MIN_TEXT, strip.name),
    box: Math.max(1, strip.rail - RAIL_BOX_INSET, Math.min(strip.rail - RAIL_BOX_LEAST, framed)),
    mark: { R: markIn(strip.laneR), L: markIn(strip.laneL) },
    past,
    pin,
  };
}

/**
 * The stretch of keys each hand uses in each section: a strike is placed in its lane by where its keys lie in
 * that stretch, so that the line of the tune can be seen (higher is higher).
 *
 * @param {import('./view-data.js').Display} display
 * @returns {Array<{ R: { low: number, high: number } | null, L: { low: number, high: number } | null }>} one for
 *   every section of `display.sections`; null for a hand that strikes nothing in it
 */
export function pitchSpans(display) {
  const spans = display.sections.map(() => ({ R: null, L: null }));
  for (const step of display.steps) {
    const span = spans[step.section];
    if (!span) continue;
    for (const hand of HANDS) {
      const view = step[hand];
      if (!view || !view.keys.length) continue;
      const low = view.keys[0];
      const high = view.keys[view.keys.length - 1];
      if (!span[hand]) span[hand] = { low, high };
      else {
        if (low < span[hand].low) span[hand].low = low;
        if (high > span[hand].high) span[hand].high = high;
      }
    }
  }
  return spans;
}

/**
 * How far down its lane a strike stands: 0 at the top (the highest keys of the stretch), 1 at the bottom, by
 * the mean of its keys. Half way when the stretch is one key, or unknown.
 *
 * @param {number[]} keys  midi numbers
 * @param {{ low: number, high: number } | null | undefined} span
 * @returns {number} 0 to 1
 */
export function pitchHeight(keys, span) {
  if (!span || !(span.high > span.low) || !keys.length) return 0.5;
  let sum = 0;
  for (const key of keys) sum += key;
  return Math.min(1, Math.max(0, (span.high - sum / keys.length) / (span.high - span.low)));
}

/**
 * What one hand's strike shows in its lane, before it is placed.
 *
 * - `kind` 'names': the names of its keys, in `rows` from the top down. One to a row where the lane has the rows for
 *   it. The names of a larger chord stand several to a row, low to high, the lowest row filled first. Where that would
 *   reach the hand's next tile (`room`) the names that do not fit go, but never the highest nor the lowest (in a lane of
 *   a single row the highest gives way): `more` keys are not named, and `pips` of them (four at most) are counted with
 *   pips of `pip` px beside the lowest name; `tight` when even those come closer to the next tile than they should.
 * - `kind` 'slash': the same keys again (`view.same`): one slash, `big` when it stands for a stack. It has its names
 *   too, for when it is the hand's next strike, and its box is as high as they are, so that it stands level with them.
 * - `kind` 'dot': the lane has no room for names (`lane.rows` 0): one mark of the hand's shape.
 * - `run`: the count to write with the names ("x5": this strike and the ones that repeat it), 0 for none. Never
 *   with a slash or a dot, and only from three strikes on.
 *
 * @param {import('./view-data.js').HandView} view
 * @param {{ y: number, h: number, rows: number, context: boolean }} lane
 * @param {import('./view-layout.js').Layout['strip']} strip
 * @param {number} [room]  px from the left edge of this tile to the left edge of the hand's next one (no limit
 *   when left out)
 * @returns {{ kind: 'names' | 'slash' | 'dot', rows: string[][], more: number, pips: number, pip: number, tight: boolean,
 *   run: number, big: boolean, w: number, h: number, block: number }} `w` and `h` in px: the box the tile takes in its
 *   lane (pips included, the count not); `block` the width of what the block of the due step goes round: all of it but
 *   pips that are `tight`, which stand on its corner
 */
export function tilePlan(view, lane, strip, room = Infinity) {
  const { name, row } = strip;
  const sizes = stripSizes(strip);
  if (lane.rows < 1) {
    const dot = Math.max(4, Math.min(sizes.dot, lane.h - 4));
    return { kind: 'dot', rows: [], more: 0, pips: 0, pip: 0, tight: false, run: 0, big: false, w: dot, h: dot, block: dot };
  }
  const names = view.names;
  const widthOf = (line) => rowsWidth([line], name);
  const fits = (width) => Math.ceil(width) + NAME_CLEAR <= room;
  let rows = nameRows(names, lane.rows);
  if (names.length > lane.rows && !fits(rowsWidth(rows, name))) {
    const ends = [names[0], names[names.length - 1]];
    const over = names.slice(names.length - lane.rows + 1).reverse();
    if (lane.rows > 1) rows = [...over.map((one) => [one]), [names[0]]];
    else rows = [fits(widthOf(ends) + 1) ? ends : [names[0]]]; // a px more: their pips too must end before the next tile
  }
  const widest = Math.ceil(rowsWidth(rows, name));
  const more = names.length - rows.reduce((sum, line) => sum + line.length, 0);
  const pips = Math.min(more, PIPS_MOST);
  let pip = 0;
  let w = widest;
  if (pips) {
    const lowest = widthOf(rows[rows.length - 1]) + PIP_GAP;
    const high = Math.floor((NAME_HEIGHT * name - PIP_ROW_GAP * (pips - 1)) / pips);
    pip = Math.max(PIP_LEAST, Math.min(Math.round(name * 0.28), high, Math.floor(room - NAME_CLEAR - lowest)));
    w = Math.max(widest, Math.ceil(lowest + pip));
  }
  const tight = w > widest && !fits(w);
  const plan = { rows, more, pips, pip, tight, run: 0, big: false, w, h: rows.length * row, block: tight ? widest : w };
  if (view.same) {
    const big = rows.length > 1;
    return { ...plan, kind: 'slash', big, w: Math.max(w, Math.round(name * (big ? 0.56 : 0.44))) };
  }
  const left = view.run.length - view.run.index;
  return { ...plan, kind: 'names', run: left >= RUN_FROM ? left : 0 };
}

/**
 * Where a planned tile stands in its lane, and where its count goes.
 *
 * Names keep `STRIP_LANE_PAD` px of the lane free (half above, half below) and move between its top and its
 * bottom by `height` (see pitchHeight). The count of a run does not move the names (a slash must stay level with
 * them): it goes under them or over them, wherever its capitals have room in the lane, 6 px from the names
 * when that can be (the block of the step that is due then passes between them), 2 px at the least (`runNear`:
 * the count hides while its step is due), and it is left out when the stack fills the lane.
 *
 * @param {{ kind: string, run: number, h: number }} plan  from tilePlan
 * @param {{ y: number, h: number, rows: number }} lane
 * @param {import('./view-layout.js').Layout['strip']} strip
 * @param {number} height  0 (top of the lane) to 1 (bottom)
 * @returns {{ top: number, runAt: '' | 'below' | 'above', runY: number, runNear: boolean }} `top` in px from the top
 *   of the strip; `runY` the middle of the count's capitals, in px from `top` (0 without a count)
 */
export function tilePlace(plan, lane, strip, height) {
  if (plan.kind === 'dot') return { top: Math.round(lane.y + (lane.h - plan.h) / 2), runAt: '', runY: 0, runNear: false };
  const innerTop = lane.y + STRIP_LANE_PAD / 2;
  const innerHeight = lane.h - STRIP_LANE_PAD;
  const top = Math.round(innerTop + height * Math.max(0, innerHeight - plan.h));
  const place = { top, runAt: '', runY: 0, runNear: false };
  if (!plan.run) return place;
  const capitals = CAP_HEIGHT * Math.max(MIN_TEXT, strip.name);
  // What is free under and over the names, a px away from the rules that close the lane.
  const below = lane.y + lane.h - 1 - (top + plan.h);
  const above = top - (lane.y + 1);
  for (const clear of [COUNT_CLEAR, COUNT_NEAR]) {
    const at = below >= capitals + clear ? 'below' : above >= capitals + clear ? 'above' : '';
    if (!at) continue;
    place.runAt = at;
    place.runNear = clear < COUNT_CLEAR;
    place.runY = at === 'below' ? plan.h + clear + capitals / 2 : -clear - capitals / 2;
    break;
  }
  return place;
}

/**
 * How wide a text is in the label face as it is written, small letters and all. An upper bound for the faces the label stack can end
 * in (measured against the plain bold fallback and the narrow faces; the browser test holds the real widths against it): a label that
 * is thought a little too wide is pushed out a little too early, one that is thought too narrow would be overprinted.
 * @param {string} text
 * @returns {number} em of the size it is set at
 */
export function writtenEm(text) {
  let em = 0;
  for (const char of text) {
    if (char === '\u266d') em += 0.37;
    else if (char === '\u266f') em += 0.41;
    else if (char >= '0' && char <= '9') em += 0.5;
    else if ('ijl./|()\' '.includes(char)) em += 0.27;
    else if ('mMwW'.includes(char)) em += 0.8;
    else if (char >= 'a' && char <= 'z') em += 0.54;
    else em += 0.66;
    em += 0.012;
  }
  return em;
}

/**
 * The width a rail label is given, in px, without measuring it: the boxed rehearsal letter, the boxed bar
 * number and the harmony, with the gaps between them. Never less than the label really takes (see writtenEm), so
 * that the label after it can be kept clear of it.
 *
 * @param {{ letter: string, number: number, chord: string }} label  `number` 0 for none (the pickup bar)
 * @param {import('./view-layout.js').Layout['strip']} strip
 * @returns {number}
 */
export function labelWidth(label, strip) {
  const size = strip.label;
  const box = stripSizes(strip).box;
  const boxed = (text) => Math.max(box, writtenEm(text) * size + 0.4 * size);
  const parts = [];
  if (label.letter) parts.push(boxed(label.letter));
  if (label.number) parts.push(boxed(String(label.number)));
  // The accidentals of the root and of the bass are drawn signs (view-glyphs.js chordHtml); the rest is text.
  if (label.chord) parts.push(writtenEm(chordText(label.chord)) * size);
  if (!parts.length) return 0;
  return Math.ceil(parts.reduce((sum, part) => sum + part, 0) + RAIL_PART_GAP * (parts.length - 1));
}

/**
 * The labels of the rail, in the order they pass: one where each bar begins (its rehearsal letter when a
 * section starts there, its number, and the harmony in force), and one where the harmony changes inside a bar
 * (the harmony alone, at its step).
 *
 * This is the whole of what they have to say; where a bar is too short for that, planStrip() writes less.
 *
 * @param {import('./view-data.js').Display} display
 * @returns {Array<{ x: number, bar: number, step: number, letter: string, number: number, chord: string }>}
 *   `x` in slots; `bar` the index into `display.bars` of a label at a bar line, -1 for one inside a bar; `step`
 *   the step it stands at (the bar's first; for a bar without steps, the one that follows it); `number` 0 where
 *   none is written (the pickup bar, and labels inside a bar); labels with nothing to say are left out
 */
export function railLabels(display) {
  const steps = display.steps;
  const letters = new Map();
  for (const section of display.sections) if (section.barTo >= section.barFrom) letters.set(section.barFrom, section.letter);
  const labels = [];
  display.bars.forEach((bar, index) => {
    const filled = bar.firstStep <= bar.lastStep;
    // The harmony at the bar line is the one its first step is played in; an empty bar keeps the one before.
    const from = filled ? steps[bar.firstStep] : steps[Math.min(bar.firstStep, steps.length) - 1];
    const number = bar.number > 0 ? bar.number : 0;
    const letter = letters.get(index) || '';
    const chord = from ? from.chord : '';
    if (letter || number || chord) labels.push({ x: bar.x, bar: index, step: bar.firstStep, letter, number, chord });
    if (!filled) return;
    for (let i = bar.firstStep + 1; i <= bar.lastStep; i++) {
      if (!steps[i].chord || steps[i].chord === steps[i - 1].chord) continue;
      labels.push({ x: steps[i].x, bar: -1, step: i, letter: '', number: 0, chord: steps[i].chord });
    }
  });
  return labels;
}

// The forms the label at a bar line may take, from all of it to the least that still tells the player where he is. The
// harmony goes first (it is not what is played from, and the rail says it again at the next bar), then the number
// beside a rehearsal letter, which always stays. The label goes altogether (null) only where it has no more than its
// number to say of a bar in which nothing is struck (`empty`): the axis squeezes long rests together.
function labelForms(label, empty) {
  const forms = [label];
  if (label.chord && (label.letter || label.number)) forms.push({ ...label, chord: '' });
  if (label.number && label.letter) forms.push({ ...label, number: 0, chord: '' });
  if (empty && !label.letter) forms.push(null);
  return forms;
}

// Gives every label of the rail its place, bar by bar. The labels of a bar (the one at its line, then those where
// the harmony changes inside it) share the room between its line and the next, clear of both and of each other.
// Each stands at its own place; or after the one before it, where that one is long; or before its own place, where
// the next bar line would run through it (a harmony is read before its step is due anyway). Where they do not all
// fit, the label at the line takes a shorter form. Where even the least is too much they stand close together and
// run on into the next bar, whose labels wait for them; a bar that is run over from end to end says nothing but its
// rehearsal letter, so that one long name does not put everything after it over the wrong bars.
function placeLabels(labels, bars, lines, barOf, slot, strip) {
  const placed = [];
  let free = -Infinity; // from where on nothing is written yet
  for (let i = 0, j; i < labels.length; i = j) {
    const k = labels[i].bar >= 0 ? labels[i].bar : barOf[labels[i].step];
    for (j = i + 1; j < labels.length && labels[j].bar < 0 && barOf[labels[j].step] === k; ) j += 1;
    const head = labels[i].bar >= 0 ? labels[i] : null;
    let inside = labels.slice(head ? i + 1 : i, j);
    let forms = head ? labelForms(head, bars[k].firstStep > bars[k].lastStep) : [null];
    if (free > lines[k + 1].px) {
      forms = [head && head.letter ? { ...head, number: 0, chord: '' } : null];
      inside = [];
    }

    const from = Math.max(lines[k].px + RAIL_AFTER, free);
    const to = lines[k + 1].px - RAIL_BEFORE;
    let row = [];
    let width = 0; // of the whole row, standing close together
    for (const form of forms) {
      row = (form ? [form, ...inside] : inside).map(({ x, bar, step, letter, number, chord }) => (
        { px: bar >= 0 ? from : Math.round(x * slot), w: 0, bar, step, letter, number, chord }
      ));
      width = -RAIL_GAP;
      for (const label of row) {
        label.w = labelWidth(label, strip);
        width += label.w + RAIL_GAP;
      }
      if (width <= to - from) break;
    }
    let least = from;
    for (const label of row) {
      label.px = Math.max(label.px, least);
      least = label.px + label.w + RAIL_GAP;
    }
    let most = Math.max(to, from + width);
    for (let n = row.length - 1; n >= 0; n--) {
      row[n].px = Math.min(row[n].px, most - row[n].w);
      most = row[n].px - RAIL_GAP;
    }
    for (const label of row) {
      placed.push(label);
      free = label.px + label.w + RAIL_GAP;
    }
  }
  return placed;
}

/**
 * Everything the strip draws for one Display in one Layout, as plain numbers. `px` is always a distance along
 * the axis of the track, in whole px from the place of axis position 0 (`Math.round(x * strip.slot)` for the left
 * edge of a step's names); the track is then moved so that the right place lies at the now-line (trackOffset).
 * Every list is in the order of its `px`.
 *
 * @param {import('./view-data.js').Display} display
 * @param {import('./view-layout.js').Layout['strip']} strip  the layout's strip
 * @returns {{
 *   tiles: Array<{ px: number, w: number, wide: number, rolled: boolean, R: object | null, L: object | null }>,
 *   barOf: Int32Array,
 *   lines: Array<{ px: number, w: number, x: number, step: number, section: boolean, final: boolean }>,
 *   beats: Array<{ px: number }>,
 *   labels: Array<{ px: number, w: number, bar: number, step: number, letter: string, number: number, chord: string }>,
 *   holds: { R: Array<{ px: number, w: number, y: number, h: number, step: number }>,
 *     L: Array<{ px: number, w: number, y: number, h: number, step: number }> },
 *   reach: { R: number, L: number, context: number },
 *   context: Array<{ px: number, top: number, w: number, h: number, hold: number, hand: 'R' | 'L' }>,
 * }}
 *   - `tiles[i]`: step i. `px` the left edge of its names, `w` the width of its widest tile, `wide` how far right of
 *     `px` anything of it reaches (the count of a run may be wider than its names), `rolled` whether its chords are
 *     rolled, and for each hand that strikes there the tile of tilePlan() (given the room to the hand's
 *     next tile) placed by tilePlace(), with `cy`, its middle from the top of the strip; `over`, how far the colour
 *     of its block reaches beyond it on the right when it is due (3 px, less where the next tile is near, but in
 *     syllables no less than 2); and `runBack`, how many px further left than its names its count begins, to end
 *     before the bar line after it (as few as will do: the block of the step before is close, and where the count
 *     would lie in it there is none).
 *   - `barOf[i]`: the index into `lines` (and `display.bars`) of the bar step i is in.
 *   - `lines[k]`: the bar line that opens bar k of `display.bars`, and after the last bar one more, `final`, where
 *     the song ends. `px` its left edge: a little before the downbeat, moved right where the name before it
 *     needs the room; `w` the px to the next line (0 for the final one); `x` its axis position in slots; `step`
 *     the step a tap on the bar seeks to; `section` true where a section starts (not at the very beginning).
 *   - `beats`: the beat lines.
 *   - `labels`: railLabels() with their places and labelWidth(), 19 px apart at the least and 8 px clear of the
 *     next bar line. `px`: 11 px after its bar line; for one inside a bar at its step, or, where the label before
 *     it or the next bar line leaves no room there, as far beside it as they need. Where the labels of a bar do
 *     not fit into it, the one at its line says less: `chord` is '', then, beside a rehearsal letter, `number` is 0
 *     too. Only a bar in which nothing is struck may be left without a label. What does not fit even so runs on
 *     over the next bar line and the labels after it wait; a bar that is run over from end to end keeps only its
 *     rehearsal letter.
 *   - `holds`: the hold bars of each hand that are long enough to draw: from `px`, `w` long, `h` high, their top
 *     at `y`; `step` the step whose keys are held.
 *   - `reach`: the longest hold bar of each hand and the longest hold of the other hand's strikes, in px: how far
 *     before the window a bar that reaches into it may start.
 *   - `context`: the strikes of the hand that is not practised: a mark at `px`, `top`, `w` wide and `h` high
 *     (taller for more keys), with a line of `hold` px after it for as long as it is held (0 for none).
 */
export function planStrip(display, strip) {
  const { slot, nowGap } = strip;
  const sizes = stripSizes(strip);
  const at = (x) => Math.round(x * slot);
  const spans = pitchSpans(display);
  const steps = display.steps;
  // In letters the slots have a px or more to spare for the colour behind a name. In syllables the axis gives a wide name
  // what it needs and no more, so the block takes its colour from the air that parts it from the next name.
  const fillLeast = display.naming === 'solfege' ? FILL_LEAST : 0;

  // From the last step back, so that every tile knows how far the next one of its hand is.
  const tiles = new Array(steps.length);
  const next = { R: Infinity, L: Infinity };
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    const tile = { px: at(step.x), w: 0, wide: 0, rolled: Boolean(display.chart.steps[i].rolled), R: null, L: null };
    for (const hand of HANDS) {
      const view = step[hand];
      const lane = laneOf(strip, hand);
      if (!view || lane.context) continue;
      const room = next[hand] - tile.px;
      const plan = tilePlan(view, lane, strip, room);
      const place = tilePlace(plan, lane, strip, pitchHeight(view.keys, spans[step.section] && spans[step.section][hand]));
      const over = Math.max(fillLeast, Math.min(RING_FILL, room - plan.block - NAME_CLEAR));
      tile[hand] = { ...plan, ...place, cy: place.top + plan.h / 2, over, runBack: 0 };
      if (plan.w > tile.w) tile.w = plan.w;
      next[hand] = tile.px;
    }
    tiles[i] = tile;
  }

  // Where the names in sight at a step end: its own and those of the last strike of the other hand, which may reach further.
  const reaches = { R: -Infinity, L: -Infinity };
  const ends = tiles.map((tile) => {
    for (const hand of HANDS) if (tile[hand]) reaches[hand] = tile.px + tile[hand].w;
    return Math.max(reaches.R, reaches.L);
  });

  const barOf = new Int32Array(steps.length);
  const starts = new Set(display.sections.filter((section) => section.barTo >= section.barFrom).map((section) => section.barFrom));
  const lines = display.bars.map((bar, index) => {
    for (let i = bar.firstStep; i <= bar.lastStep; i++) barOf[i] = index;
    let px = at(bar.x) - nowGap - 2;
    const before = Math.min(bar.firstStep, tiles.length) - 1;
    if (before >= 0) px = Math.max(px, ends[before] + LINE_CLEAR);
    // Never into the block of its own first step, however wide the names before it are.
    if (bar.firstStep <= bar.lastStep) px = Math.min(px, tiles[bar.firstStep].px - RING - BAR_LINE);
    const step = Math.max(0, Math.min(bar.firstStep, steps.length - 1));
    return { px, w: 0, x: bar.x, step, section: index > 0 && starts.has(index), final: false };
  });
  const lastLine = lines[lines.length - 1];
  const afterNames = tiles.length ? ends[tiles.length - 1] + RING + 1 : 0; // clear of the last block, too
  const end = Math.max(at(display.length) - nowGap - 2, afterNames, lastLine ? lastLine.px + BAR_LINE + LINE_CLEAR : 0);
  lines.push({ px: end, w: 0, x: display.length, step: Math.max(0, steps.length - 1), section: false, final: true });
  // The line of an empty bar never lies behind the next one, however wide the names before the two are.
  for (let k = lines.length - 2; k >= 0; k--) {
    lines[k].px = Math.min(lines[k].px, lines[k + 1].px);
    lines[k].w = lines[k + 1].px - lines[k].px;
  }
  // The count of a run begins further left where it would run into the bar line after it, but not on the names before it, nor in the
  // colour of their block: rather no count than one that nobody can read. The strokes that follow say it too.
  const struck = { R: null, L: null }; // each hand's strike before
  const half = (CAP_HEIGHT * sizes.count) / 2;
  tiles.forEach((tile, i) => {
    tile.wide = tile.w;
    for (const hand of HANDS) {
      const one = tile[hand];
      if (!one) continue;
      const before = struck[hand];
      struck[hand] = tile;
      if (!one.runAt) continue;
      const wide = Math.ceil(writtenEm(`\u00d7${one.run}`) * sizes.count) + 1;
      const room = tile.px - lines[barOf[i]].px - BAR_LINE;
      const back = Math.max(0, Math.min(room, tile.px + wide - lines[barOf[i] + 1].px));
      if (before && tile.px - back < before.px + before[hand].block + before[hand].over) {
        const { top, h } = before[hand];
        const middle = one.top + one.runY;
        if (middle + half > top - RING_FILL && middle - half < top + h + RING_FILL) {
          Object.assign(one, { runAt: '', runY: 0, runNear: false });
          continue;
        }
      }
      one.runBack = back;
      tile.wide = Math.max(tile.wide, wide - back);
    }
  });

  // The last bar is counted out in full, the sheet ends with its last sound: no beat lines after the end.
  const beats = display.beats.filter((beat) => beat.x < display.length).map((beat) => ({ px: at(beat.x) - BEAT_BEFORE }));

  const labels = placeLabels(railLabels(display), display.bars, lines, barOf, slot, strip);

  const holds = { R: [], L: [] };
  const reach = { R: 0, L: 0, context: 0 };
  steps.forEach((step, i) => {
    for (const hand of HANDS) {
      const tile = tiles[i][hand];
      if (!tile) continue;
      const from = tiles[i].px + tile.w + HOLD_AFTER;
      const to = at(step[hand].holdTo) - HOLD_BEFORE;
      // A bar shorter than a slot would only be a stub after a short note: the next name says as much.
      if (to - from < slot) continue;
      const height = Math.min(sizes.hold, Math.max(3, laneOf(strip, hand).h - 6));
      holds[hand].push({ px: from, w: to - from, y: Math.round(tile.cy - height / 2), h: height, step: i });
      if (to - from > reach[hand]) reach[hand] = to - from;
    }
  });

  const context = [];
  const strikes = display.contextStrikes;
  if (strikes.length) {
    const span = { R: null, L: null };
    for (const strike of strikes) {
      const low = strike.keys[0];
      const high = strike.keys[strike.keys.length - 1];
      if (!span[strike.hand]) span[strike.hand] = { low, high };
      else {
        if (low < span[strike.hand].low) span[strike.hand].low = low;
        if (high > span[strike.hand].high) span[strike.hand].high = high;
      }
    }
    for (const strike of strikes) {
      const lane = laneOf(strip, strike.hand);
      const dot = Math.max(4, Math.min(sizes.dot, lane.h - 4));
      const h = Math.max(dot, Math.min(lane.h - 4, dot + 3 * (strike.keys.length - 1)));
      const top = Math.round(lane.y + 2 + pitchHeight(strike.keys, span[strike.hand]) * Math.max(0, lane.h - 4 - h));
      const px = at(strike.x);
      const hold = at(strike.holdTo) - px - dot - HOLD_AFTER;
      context.push({ px, top, w: dot, h, hold: hold >= slot ? hold : 0, hand: strike.hand });
      if (hold > reach.context) reach.context = hold;
    }
  }

  return { tiles, barOf, lines, beats, labels, holds, reach, context };
}

/**
 * The plan of a strip on which a stretch is played round and round. Behind the line that closes the stretch stands its
 * beginning again, once or as often as it takes, and nothing of what comes after it in the song: what is played next
 * is in sight there too, and the strip runs on over the seam without a break.
 *
 * In `tiles` the strikes of the stretch follow its last step again (index `range.to + 1 + n` is step `range.from + n`
 * once more), in `lines` its bars follow the closing line, each with the `step` a tap on it seeks to; `again` marks
 * the lines at which a further round begins. Lists that are looked up by step or bar (`barOf`, `lines`) are the same
 * as before up to the closing line.
 *
 * @param {ReturnType<typeof planStrip>} plan
 * @param {{ from: number, to: number }} range  Model.practice.range
 * @param {import('./view-layout.js').Layout['strip']} strip
 * @param {number} reach  px to fill behind the closing line
 * @returns {ReturnType<typeof planStrip>}
 */
export function planLoop(plan, range, strip, reach) {
  const { slot } = strip;
  const ends = stretchLines(plan, range);
  if (ends.from < 0) return plan;
  const open = plan.lines[ends.from];
  const close = plan.lines[ends.to];
  const round = Math.round((close.x - open.x) * slot);
  const first = plan.tiles[range.from];
  const seam = { ...open, px: Math.min(close.px, first.px + round - RING - BAR_LINE), x: close.x, section: false, again: false };
  const rounds = Math.ceil(reach / Math.max(1, round));
  // The list as far as the closing line, and what of it lies in the stretch once more for every further round.
  const repeated = (list, from, to, change = (one) => one) => {
    const out = list.slice(0, to);
    const once = list.slice(from, to).map((one, i) => change(one, from + i));
    for (let n = 1; n <= rounds; n++) for (const one of once) out.push({ ...one, px: one.px + n * round });
    return out;
  };
  const between = (list) => [firstAtLeast(list, 'px', open.px), firstAtLeast(list, 'px', close.px)];

  const closed = plan.lines.slice(0, ends.to).concat(seam);
  const lines = repeated(closed, ends.from + 1, ends.to + 1, (line, i) => ({ ...line, again: i === ends.to }));
  // A key that is held at the end of the stretch is let go for its beginning.
  const holds = Object.fromEntries(HANDS.map((hand) => {
    const kept = plan.holds[hand].slice(0, between(plan.holds[hand])[1])
      .map((hold) => ({ ...hold, w: Math.min(hold.w, seam.px - LINE_CLEAR - hold.px) })).filter((hold) => hold.w >= slot);
    return [hand, repeated(kept, ...between(kept))];
  }));
  // The line at the seam may stand a few px beside the ones it stands for: left of the line that closed the stretch, or
  // right of the one that opens it. The labels on both sides of it make way, and where one has not the room for that it
  // leaves its harmony out.
  const within = (label, px, to) => {
    const said = px + label.w > to && (label.letter || label.number) ? { ...label, chord: '' } : label;
    return { ...said, px, w: labelWidth(said, strip) };
  };
  const [firstLabel, behind] = between(plan.labels);
  const labels = plan.labels.slice(0, behind);
  if (behind > firstLabel) {
    const label = labels.pop();
    const before = labels[labels.length - 1];
    const least = label.bar >= 0 || !before ? label.px : before.px + before.w + RAIL_GAP;
    const to = seam.px - RAIL_BEFORE;
    labels.push(within(label, Math.max(Math.min(label.px, to - label.w), least), to));
  }
  const late = Math.max(0, seam.px - round - open.px);
  const relabelled = (label, i) => {
    if (label.bar !== ends.from) return { ...label, step: Infinity };
    const next = i + 1 < behind ? labels[i + 1].px - RAIL_GAP : Infinity;
    const line = ends.from + 1 < ends.to ? plan.lines[ends.from + 1].px : seam.px;
    return { ...within(label, label.px + late, Math.min(next, line - RAIL_BEFORE)), step: Infinity };
  };
  return {
    ...plan,
    tiles: repeated(plan.tiles, range.from, range.to + 1),
    lines,
    beats: repeated(plan.beats, ...between(plan.beats)),
    labels: repeated(labels, firstLabel, behind, relabelled),
    holds,
    context: repeated(plan.context, ...between(plan.context)),
  };
}

/**
 * How a step is drawn for a state of play, as the classes of its column:
 * - `'dim'`: outside the stretch that is practised: its names stay, fainter;
 * - `'dim gone'`: the same behind the now-line: before the stretch, or gone by without a verdict (as everything
 *   is that was only listened to);
 * - `'due'`: the step play is at: a filled block in its hand's colour;
 * - `''`: ahead: its names in ink;
 * - `'v s-<status>'` (and ` w<n>` for n wrong keys, at most 4): behind the now-line with a verdict: its mark
 *   stands in place of its names, with the count of wrong keys.
 *
 * @param {{ step: number, range: { from: number, to: number }, results: Array<{ status: string, wrong: number }> }} practice
 *   Model.practice
 * @param {number} index  the step
 * @returns {string}
 */
export function stepLook(practice, index) {
  const range = practice.range;
  if (range && (index < range.from || index > range.to)) return index < practice.step ? GONE : 'dim';
  if (index === practice.step) return 'due';
  if (index > practice.step) return '';
  const result = practice.results[index];
  const looks = result ? LOOKS[result.status] : undefined;
  if (!looks) return GONE;
  return looks[Math.max(0, Math.min(4, result.wrong | 0))];
}

/**
 * Where on the axis the strip stands when it is not moved by the clock: at the step that is due, and, once play
 * has gone past the last step of the stretch, at the line that closes the stretch.
 *
 * @param {import('./view-data.js').Display} display
 * @param {{ lines: Array<{ x: number }>, barOf: Int32Array }} plan  from planStrip
 * @param {{ step: number, range: { from: number, to: number } }} practice
 * @returns {number} slots
 */
export function restPosition(display, plan, practice) {
  const count = display.steps.length;
  if (!count) return 0;
  if (practice.step < count) return display.x[Math.max(0, practice.step)];
  const to = Math.max(0, Math.min(count - 1, practice.range ? practice.range.to : count - 1));
  return plan.lines[plan.barOf[to] + 1].x;
}

/**
 * Whether the past zone has room for the pinned mark beside the block of the step that is due. It has not when that step
 * is late by the clock and has come into the zone itself: the verdict on what was gives way to what is still to be
 * played.
 *
 * @param {import('./view-layout.js').Layout['strip']} strip
 * @param {{ pin: number }} sizes  from stripSizes
 * @param {number} due  px from the left edge of the strip to the names of the step that is due
 * @returns {boolean}
 */
export function pinFits(strip, sizes, due) {
  return due - RING >= strip.tag + sizes.pin + strip.mark;
}

/**
 * Whether play was put somewhere between two renders while nothing runs: at another step, into another run (which
 * has another array of results), or, by a seek to the step it is at already, back to where that step begins. This
 * last one shows only in the revision. While play is held nothing else raises that but a change of the stretch (the
 * loop switched on or off): the range is another object then, and play has not moved.
 *
 * @param {{ step: number, revision: number, range: object, results: Array<object> } | null} before  `model.practice`
 *   of the render before, null when there was none
 * @param {{ step: number, revision: number, range: object, results: Array<object> }} now  `model.practice` of this one
 * @returns {boolean}
 */
export function wasMoved(before, now) {
  if (!before || before.step !== now.step || before.results !== now.results) return true;
  return before.revision !== now.revision && before.range === now.range;
}

/**
 * How far the track is moved so that an axis position lies where the names of the step that is due begin:
 * `strip.nowGap` px after the now-line. Whole px when `whole` is set (the strip at rest: the lettering is sharp),
 * sixteenths of a px otherwise (the strip running by the clock: no step is seen in its motion).
 *
 * @param {import('./view-layout.js').Layout['strip']} strip
 * @param {number} here  axis position in slots
 * @param {boolean} [whole]
 * @returns {number} px: the x of the track's translation
 */
export function trackOffset(strip, here, whole = true) {
  const px = here * strip.slot;
  return strip.nowX + strip.nowGap - (whole ? Math.round(px) : Math.round(px * 16) / 16);
}

/**
 * Which lines mark the stretch that is practised: the bar line it starts at and the line that closes it.
 *
 * @param {{ barOf: Int32Array, lines: object[] }} plan  from planStrip
 * @param {{ from: number, to: number } | null | undefined} range  Model.practice.range
 * @returns {{ from: number, to: number }} indices into `plan.lines`; -1 for both where there is nothing to mark
 */
export function stretchLines(plan, range) {
  const count = plan.barOf.length;
  if (!range || !count) return { from: -1, to: -1 };
  const clamp = (step) => Math.max(0, Math.min(count - 1, step));
  return { from: plan.barOf[clamp(range.from)], to: plan.barOf[clamp(range.to)] + 1 };
}

// For each hand: the index of its next strike from every step on, that step included (-1 after the last one).
function strikesFrom(tiles) {
  return Object.fromEntries(HANDS.map((hand) => {
    const next = new Int32Array(tiles.length + 1).fill(-1);
    for (let i = tiles.length - 1; i >= 0; i--) next[i] = tiles[i][hand] ? i : next[i + 1];
    return [hand, next];
  }));
}

// ---------------------------------------------------------------- markup

const SLASH = '<svg class="st-s" viewBox="0 0 50 100" aria-hidden="true" focusable="false"><path d="M28 0H50L22 100H0Z"/></svg>';
// A chord again: the same slash drawn taller, so it is told from the slash after a single key.
const SLASH_BIG = SLASH.replace('st-s"', 'st-s big" preserveAspectRatio="none"');
const CROSS = iconSvg('cross');
const ICON = Object.freeze(Object.fromEntries(Object.entries(STATUS_ICON).map(([status, icon]) => [status, iconSvg(icon)])));

// The drawn names are the same few strings over and over; they are made once. Hidden from assistive technology:
// the flags over the keys say the same names, and a strip of them in no order would only be noise.
const drawnNames = new Map();
function drawn(name) {
  let html = drawnNames.get(name);
  if (html === undefined) {
    html = nameSvg(name, { label: null });
    drawnNames.set(name, html);
  }
  return html;
}

// The wavy line before a chord that is rolled, as high as its stack.
function waveSvg(height) {
  const h = Math.max(8, Math.round(height));
  let d = 'M4 1';
  for (let y = 1; y + 8 <= h; y += 8) d += 'q4 2 0 4t0 4';
  return `<svg class="st-w" viewBox="0 0 8 ${h}" style="height:${h}px" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
}

function tileHtml(tile, hand, rolled) {
  const head = `<div class="st-t hand-${hand}`;
  if (tile.kind === 'dot') return `${head} dot" style="top:${tile.top}px;width:${tile.w}px;height:${tile.h}px"><i></i></div>`;
  const slash = tile.kind === 'slash';
  const near = tile.tight ? ' tight' : '';
  const pips = tile.pips ? `<span class="st-p${near}" style="--st-pip:${tile.pip}px">${'<i></i>'.repeat(tile.pips)}</span>` : '';
  let inner = slash ? (tile.big ? SLASH_BIG : SLASH) : '';
  tile.rows.forEach((names, i) => {
    const after = i === tile.rows.length - 1 ? pips : '';
    const line = names.map(drawn).join('') + after;
    inner += names.length > 1 || after ? `<div class="st-r">${line}</div>` : line;
  });
  if (rolled && !slash && tile.rows.flat().length + tile.more > 1) inner += waveSvg(tile.h);
  if (tile.runAt) {
    const place = `top:${tile.runY}px;left:${-tile.runBack}px`;
    inner += `<span class="st-x${tile.runNear ? ' near' : ''}" style="${place}"><span class="lbl">\u00d7${tile.run}</span></span>`;
  }
  // The block of the step that is due keeps out of the next tile.
  const over = tile.over < RING_FILL ? `;--st-or:${tile.over}px` : '';
  return `${head}${slash ? ' sl' : ''}" style="top:${tile.top}px;height:${Math.round(tile.h * 100) / 100}px${over}">${inner}</div>`;
}

// Nothing of a song that was imported gets into the markup unescaped: view-data.js makes the letters (A to Z),
// chordHtml escapes, and a bar number is a number.
function labelHtml(label) {
  let html = '';
  if (label.letter) html += `<span class="st-let" translate="no"><span class="lbl">${label.letter}</span></span>`;
  if (label.number) html += `<span class="st-no"><span class="lbl">${label.number}</span></span>`;
  if (label.chord) html += `<span class="lbl sym" translate="no">${chordHtml(label.chord)}</span>`;
  return html;
}

// A verdict mark and, with it, the wrong keys of its step: a cross for each, three at most, and a bar under
// them for more than three. `where` says where the crosses go (see badAt), `back` how many px further left than under the middle.
function markInner(status, wrong, where, back = 0) {
  if (!wrong) return ICON[status] || '';
  const style = where.at === 'over' ? `bottom:${-where.hang}px` : `margin-left:${-back}px`;
  const crosses = CROSS.repeat(Math.min(wrong, CROSSES_MOST));
  return `${ICON[status] || ''}<span class="st-bad ${where.at}${wrong > CROSSES_MOST ? ' many' : ''}" style="${style}">${crosses}</span>`;
}

// ---------------------------------------------------------------- the part

/**
 * Makes the part. The contract is at the head of this file.
 *
 * @param {HTMLElement} root
 * @param {{ onAction: (action: object) => void }} hooks
 * @returns {{ update: (state: { model: object, layout: object, display: object, letters: object | null }) => void,
 *   frame: (time: { songTime: number }) => void, destroy: () => void }}
 */
export function createStrip(root, { onAction }) {
  const doc = root.ownerDocument;
  const make = (parent, cls) => {
    const el = doc.createElement('div');
    el.className = cls;
    parent.append(el);
    return el;
  };

  // Everything of the strip stands in one element, which carries the sizes the CSS needs (root's own style is
  // the view's). Later children lie over earlier ones.
  const all = make(root, 'st');
  all.setAttribute('aria-hidden', 'true');
  const veil = make(all, 'st-veil');
  const laneRule = make(all, 'st-mid');
  // Under what moves, its head too: a block that is late is seen passing the line, and nothing covers its names.
  const nowLine = make(all, 'st-now');
  const nowHead = make(all, 'st-head');
  const track = make(all, 'st-track');
  const layer = {
    lines: make(track, 'st-layer'),
    context: make(track, 'st-layer st-pass'),
    holds: make(track, 'st-layer st-pass'),
    cols: make(track, 'st-layer st-pass'),
    rail: make(track, 'st-layer st-pass'),
  };
  // Over what moves: the sheet behind the labels ends where the rule begins, and on a screen with fractional
  // device px it would take a part of the rule with it.
  const railRule = make(all, 'st-rule');
  const pins = { R: make(all, 'st-pin'), L: make(all, 'st-pin') };
  const tags = make(all, 'st-tags');
  const tag = { R: make(tags, 'st-tag hand-R'), L: make(tags, 'st-tag hand-L') };
  for (const hand of HANDS) tag[hand].innerHTML = `<span class="lbl">${hand}</span><i></i>`;
  make(all, 'st-foot');
  for (const hand of HANDS) pins[hand].style.transform = AWAY;

  let dead = false;
  let layout = null;
  let display = null;
  let strip = null;
  let sizes = null;
  let song = null; // the plan of the Display,
  let plan = null; // and the one that is drawn: the same, or while a stretch is looped the one that goes round
  let practice = null;

  // What is on show, so that an update touches only what changed.
  let shownStep = -1;
  let shownRevision = -1;
  let shownResults = null;
  let shownFrom = -1;
  let shownTo = -1;
  let shownLoop = null;
  let shownRun = '';
  let shownState = '';
  let shownEar = null;
  let canSeek = false;
  let jumped = null;
  let ends = { from: -1, to: -1 };
  let offset = NaN;
  let viewLeft = 0; // px of the axis in sight before the place of the step that is due
  let viewRight = 0; // and after it
  let margin = 0;
  let lead = 0; // px from the now-line to the first step while play is counted in
  const built = { from: 0, to: -1 }; // the stretch of the axis (px) whose columns are in the document

  // Whether the strip stands at a time of the song and not at the step that is due, and that time: the last frame's.
  let byClock = false;
  let clockTime = null;
  let atRest = true; // false only while the clock moves the strip: then nothing but transforms may change

  // The label in force and the mark that is pinned.
  let forced = -1;
  let forcedEl = null;
  let cutEl = null;
  let pinKey = '';
  let pinRec = null;
  let pinStep = -1;
  let pinPx = 0;
  let pinOn = false; // whether the pinned mark is in sight (and the marks at their own place are not)
  let pinFilled = false; // whether the pins show the mark of `pinStep` (they are written only when needed)
  // What is written in the two pins, and whether they stand in sight.
  const pinShows = { R: { cls: 'st-pin', html: '', on: false }, L: { cls: 'st-pin', html: '', on: false } };

  // For each hand and step, its next strike from there on; and the slash that is written out because it is that one.
  let strikes = { R: [], L: [] };
  const told = { R: null, L: null };

  // A stretch [first, last] of one of the plan's lists, as elements under one parent. Two families may share a
  // parent, so each takes out its own elements one by one and never empties the parent.
  function family(parent, build) {
    const recs = new Map();
    let low = 0;
    let high = -1;
    const add = (i) => {
      const rec = build(i);
      recs.set(i, rec);
      parent.append(rec.el);
    };
    const drop = (i) => {
      const rec = recs.get(i);
      if (!rec) return;
      rec.el.remove();
      recs.delete(i);
    };
    const clear = () => {
      for (const rec of recs.values()) rec.el.remove();
      recs.clear();
      low = 0;
      high = -1;
    };
    return {
      recs,
      clear,
      show(first, last) {
        if (last < first) return clear();
        if (first > high || last < low) {
          clear();
          for (let i = first; i <= last; i++) add(i);
        } else {
          for (let i = low; i < first; i++) drop(i);
          for (let i = high; i > last; i--) drop(i);
          for (let i = first; i < low; i++) add(i);
          for (let i = high + 1; i <= last; i++) add(i);
        }
        low = first;
        high = last;
        return undefined;
      },
    };
  }

  const element = (cls, css) => {
    const el = doc.createElement('div');
    el.className = cls;
    el.style.cssText = css;
    return el;
  };

  function barClass(k) {
    const line = plan.lines[k];
    let cls = 'st-bar';
    if (line.final) cls += ' fin';
    if (line.section) cls += ' sec';
    if (shownLoop && k === ends.from) cls += ' rep-a';
    if (k === ends.to) cls += shownLoop ? ' rep-b' : ' end';
    else if (line.again) cls += ' rep-b';
    return cls;
  }

  const cols = family(layer.cols, (i) => {
    const tile = plan.tiles[i];
    const el = element('st-col', `left:${tile.px}px`);
    let html = '';
    for (const hand of HANDS) if (tile[hand]) html += tileHtml(tile[hand], hand, tile.rolled);
    el.innerHTML = html;
    const rec = { el, i, look: '', judged: false, gone: false, reach: 0, out: false, end: 0, marks: null };
    applyLook(rec);
    return rec;
  });
  const bars = family(layer.lines, (k) => {
    const line = plan.lines[k];
    const el = element(barClass(k), `left:${line.px}px;width:${line.w}px`);
    if (line.final) el.innerHTML = '<span class="st-fine lbl">The end</span>';
    else el.dataset.step = String(line.step);
    return { el };
  });
  const beats = family(layer.lines, (i) => ({ el: element('st-beat', `left:${plan.beats[i].px}px`) }));
  const labels = family(layer.rail, (i) => {
    const label = plan.labels[i];
    const el = element('st-lab', `left:${label.px}px`);
    el.innerHTML = labelHtml(label);
    return { el };
  });
  const holdBars = {
    R: family(layer.holds, (i) => ({ el: holdElement('R', plan.holds.R[i]), out: false })),
    L: family(layer.holds, (i) => ({ el: holdElement('L', plan.holds.L[i]), out: false })),
  };
  // A hold bar outside the stretch that is practised is set off like the names it belongs to.
  const holdClass = (hand, hold, out = false) =>
    `st-h hand-${hand}${hold.step < shownFrom || hold.step > shownTo ? ' dim' : ''}${out ? ' out' : ''}`;
  const contextMarks = family(layer.context, (i) => {
    const mark = plan.context[i];
    const held = mark.hold ? `;--st-held:${mark.hold}px` : '';
    return { el: element(`st-c hand-${mark.hand}`, `left:${mark.px}px;top:${mark.top}px;width:${mark.w}px;height:${mark.h}px${held}`) };
  });

  function holdElement(hand, hold) {
    return element(holdClass(hand, hold), `left:${hold.px}px;top:${hold.y}px;width:${hold.w}px;height:${hold.h}px`);
  }

  // Where the crosses of a wrong-key count go: under the mark where the lane has the room, else over it, else on
  // its corner, hanging below it by what the lane has left there (`hang` px, 4 at most).
  function badAt(tile, hand) {
    const lane = laneOf(strip, hand);
    const half = sizes.mark[hand] / 2;
    const need = sizes.cross + 2;
    const under = lane.y + lane.h - (tile.cy + half);
    if (under >= need) return { at: 'below', hang: 0 };
    if (tile.cy - half - lane.y >= need) return { at: 'above', hang: 0 };
    return { at: 'over', hang: Math.max(0, Math.min(4, Math.floor(under - 1))) };
  }

  // How wide the row of crosses of a step is, a px between two.
  const crossRow = (i, cross) => Math.min(CROSSES_MOST, practice.results[i].wrong | 0) * (cross + 1) - 1;

  // How much further left than under the middle of its mark a row of crosses stands: with the strip at rest at the step after
  // it, a sixteenth further on, its end would lie on the now-line.
  function crossesBack(i) {
    const after = plan.tiles[i + 1];
    if (!after) return 0;
    const line = after.px - strip.nowGap - NOW_HALF - 1; // its left edge then, on the track's own axis, and a px of air
    return Math.max(0, Math.ceil(plan.tiles[i].px + crossRow(i, sizes.cross) / 2 - line));
  }

  // How far the verdict of a step reaches to the left of its instant: half its mark, or more where its row of
  // crosses is wider than the mark (they are counted once, on the upper tile: see addMarks).
  function markReach(i) {
    const half = strip.mark / 2;
    if ((practice.results[i].wrong | 0) < 2) return half;
    const hand = plan.tiles[i].R ? 'R' : 'L';
    if (badAt(plan.tiles[i][hand], hand).at !== 'over') return Math.max(half, crossRow(i, sizes.cross) / 2 + crossesBack(i));
    return Math.max(half, crossRow(i, CORNER_CROSS) - CORNER_OUT - sizes.mark[hand] / 2);
  }

  function applyLook(rec) {
    const look = shownLoop && rec.i > shownTo ? '' : stepLook(practice, rec.i); // behind the repeat sign all is still to come
    if (look === rec.look) return;
    rec.look = look;
    rec.judged = look.charCodeAt(0) === 118; // 'v': a verdict
    rec.gone = look === GONE;
    rec.reach = rec.judged ? markReach(rec.i) : 0;
    rec.el.className = `st-col${look ? ` ${look}` : ''}${rec.out ? ' out' : ''}${rec.end ? ' under' : ''}`;
    if (rec.marks) {
      for (const mark of rec.marks) mark.remove();
      rec.marks = null;
    }
  }

  // The verdict of a step, in each lane it strikes in. Written when the column is first seen with it (see dress).
  function addMarks(rec) {
    const result = practice.results[rec.i];
    const tile = plan.tiles[rec.i];
    const away = rec === pinRec && pinOn ? ` style="transform:${AWAY}"` : '';
    let wrong = result.wrong | 0; // counted once, on the upper tile
    let child = rec.el.firstElementChild;
    rec.marks = [];
    for (const hand of HANDS) {
      if (!tile[hand] || !child) continue;
      const inner = markInner(result.status, wrong, wrong ? badAt(tile[hand], hand) : null, wrong ? crossesBack(rec.i) : 0);
      child.insertAdjacentHTML('beforeend', `<span class="st-v"${away}>${inner}</span>`);
      rec.marks.push(child.lastElementChild);
      wrong = 0;
      child = child.nextElementSibling;
    }
  }

  // A slash says "the same again" of a strike that may have gone by already: the next strike of each hand is written out.
  function tell() {
    for (const hand of HANDS) {
      const i = practice.step < strikes[hand].length ? strikes[hand][practice.step] : -1;
      const rec = i >= 0 && plan.tiles[i][hand].kind === 'slash' ? cols.recs.get(i) : undefined;
      const el = rec ? rec.el.children[hand === 'L' && plan.tiles[i].R ? 1 : 0] : null;
      if (el === told[hand]) continue;
      if (told[hand]) told[hand].classList.remove('told');
      if (el) el.classList.add('told');
      told[hand] = el;
    }
  }

  // With the strip at rest, a name or a mark that stands half under the tag column would stay there cut in two:
  // its column is taken out of sight, and so is a hold bar of which only the end would be left. Not while the
  // clock moves the strip: there it simply slides under. In the same way the names of a step that has gone by without a
  // verdict (after a jump, or before the stretch) end at the now-line, as if they went under it: they may be wider than
  // the way to it, and would lie across the line and in what is due. (Once the stretch is played through, the steps after
  // it have the same look, and lie ahead of the line: they are whole.) What was held before the first step is not shown
  // while that is counted in. And every column that is in sight with a verdict gets its marks here: one that is finished
  // straight into hiding (on a phone, most are: the pinned mark stands for them) never needs them.
  function dress(next) {
    const edge = strip.tag + TAG_CLEAR - next; // just right of the tag column, on the track's own axis
    const line = strip.nowX - NOW_HALF - next; // and the left edge of the now-line
    const first = practice.state === 'countin' ? practice.step : 0;
    for (const rec of cols.recs.values()) {
      const tile = plan.tiles[rec.i];
      const out = atRest && tile.px - rec.reach < edge;
      if (out !== rec.out) {
        rec.out = out;
        rec.el.classList.toggle('out', out);
      }
      const end = atRest && rec.gone && tile.px < line && tile.px + tile.wide > line ? line - tile.px : 0;
      if (end !== rec.end) {
        rec.end = end;
        rec.el.classList.toggle('under', end > 0);
        if (end) rec.el.style.setProperty('--st-end', `${end}px`);
      }
      if (rec.judged && !out && !rec.marks) addMarks(rec);
    }
    for (const hand of HANDS) {
      const list = plan.holds[hand];
      for (const [i, rec] of holdBars[hand].recs) {
        const out = list[i].step < first || (atRest && list[i].px + list[i].w + next < strip.tag + HOLD_LEAST);
        if (out !== rec.out) {
          rec.out = out;
          rec.el.classList.toggle('out', out);
        }
      }
    }
  }

  // The mark of the step that was finished last has a second home at the left end of the past zone, for when its
  // own place has gone under the tag column (or its column was taken out of sight for its crosses).
  function setPin() {
    // The step before the one that is due; once the stretch is played through, its last step.
    const before = Math.min(practice.step, shownTo + 1) - 1;
    const found = before >= 0 ? cols.recs.get(before) : undefined;
    const rec = found && found.judged ? found : null;
    const key = rec ? `${before}|${rec.look}` : '';
    if (key !== pinKey || rec !== pinRec) {
      if (pinOn && pinRec.marks) for (const mark of pinRec.marks) mark.style.transform = '';
      pinKey = key;
      pinRec = rec;
      pinStep = before;
      pinOn = false;
      pinFilled = false;
      if (rec) pinPx = plan.tiles[before].px;
    }
    // While the clock runs, a frame may bring the pinned mark out and may not write it: it is written now. At
    // rest it is written when it is shown (scrollTo), which on a wide strip is seldom.
    if (pinRec && !pinFilled && !atRest) fillPin();
  }

  function fillPin() {
    pinFilled = true;
    const result = practice.results[pinStep];
    const tile = plan.tiles[pinStep];
    let wrong = result.wrong | 0;
    for (const hand of HANDS) {
      const el = pins[hand];
      if (!tile[hand]) {
        writePin(hand, 'st-pin', '');
        continue;
      }
      el.style.top = `${Math.round(tile[hand].cy - sizes.mark[hand] / 2)}px`;
      writePin(hand, `st-pin hand-${hand} s-${result.status}`, markInner(result.status, wrong, wrong ? badAt(tile[hand], hand) : null));
      wrong = 0;
    }
  }

  // Most steps end like the one before them, and then the mark that is there only moves: writing it anew would be
  // a fifth of what the whole step costs.
  function writePin(hand, cls, html) {
    const shown = pinShows[hand];
    if (shown.cls !== cls) pins[hand].className = shown.cls = cls;
    if (shown.html !== html) pins[hand].innerHTML = shown.html = html;
  }

  function showPin(hand, on) {
    const shown = pinShows[hand];
    if (shown.on === on) return;
    shown.on = on;
    pins[hand].style.transform = on ? '' : AWAY;
  }

  // Moves the track, and with it the two things that do not simply ride on it: the rail label in force, which
  // stays at the left end of the rail until the next one pushes it out, and the pinned mark.
  function scrollTo(next) {
    if (next !== offset) {
      offset = next;
      track.style.transform = `translate3d(${next}px,0,0)`;
    }
    const list = plan.labels;
    const pin = RAIL_PIN - next; // where the label in force stands, on the track's own axis
    const k = lastAtMost(list, 'px', pin);
    const rec = k >= 0 ? labels.recs.get(k) : undefined;
    if (k !== forced || (rec ? rec.el : null) !== forcedEl) {
      if (forcedEl) forcedEl.style.transform = '';
      if (cutEl) {
        cutEl.classList.remove('cut');
        cutEl = null;
      }
      forced = k;
      forcedEl = rec ? rec.el : null;
    }
    if (forcedEl) {
      const label = list[k];
      const pushed = k + 1 < list.length ? Math.min(pin, list[k + 1].px - label.w - RAIL_GAP) : pin;
      const dx = Math.max(0, pushed - label.px);
      forcedEl.style.transform = dx ? `translate3d(${dx}px,0,0)` : '';
      // At rest a label that is half pushed out by the one that has taken over (its step is due, or gone by)
      // would stand there cut in two for nothing: it is hidden. One that is pushed while its harmony still holds
      // stays, as much of it as there is; what is left of it is its harmony, which is written last. Running by
      // the clock every label simply slides away (and a frame may not change a class).
      const cut = atRest && pushed < pin - 0.5 && list[k + 1].step <= practice.step ? forcedEl : null;
      if (cut !== cutEl) {
        if (cutEl) cutEl.classList.remove('cut');
        if (cut) cut.classList.add('cut');
        cutEl = cut;
      }
    }
    const on = pinRec !== null && (pinRec.out || pinPx - strip.mark / 2 + next < strip.tag + sizes.pin);
    if (on !== pinOn) {
      pinOn = on;
      if (on && !pinFilled) fillPin();
      if (pinRec.marks) for (const mark of pinRec.marks) mark.style.transform = on ? AWAY : '';
    }
    const room = on && (practice.step > shownTo || pinFits(strip, sizes, plan.tiles[practice.step].px + next));
    for (const hand of HANDS) showPin(hand, room && Boolean(plan.tiles[pinStep][hand]));
  }

  // Where the strip stands at a time of the song, in slots; null for a clock that has not run yet. While play is counted
  // in, the clock is a bar or more before the first step: that step waits near the now-line with the next ones behind it,
  // until the clock has come that near itself. In a loop the strip waits at the closing line for the song to come round.
  function placeAt(songTime) {
    let x = songTime === null ? -Infinity : display.xAt(songTime);
    if (practice.state === 'countin') x = Math.max(x, (plan.tiles[practice.step].px - lead) / strip.slot);
    return shownLoop ? Math.min(x, plan.lines[ends.to].x) : x;
  }

  // Brings into the document what lies near an axis position (px), and takes out what no longer does.
  function windowAt(here) {
    const from = here - viewLeft - margin;
    const to = here + viewRight + margin;
    built.from = from;
    built.to = to;
    // A tile reaches right of its place by its own width: one that starts just before the window is still seen.
    cols.show(firstAtLeast(plan.tiles, 'px', from - strip.slot * 2), lastAtMost(plan.tiles, 'px', to));
    bars.show(Math.max(0, lastAtMost(plan.lines, 'px', from)), lastAtMost(plan.lines, 'px', to));
    beats.show(firstAtLeast(plan.beats, 'px', from), lastAtMost(plan.beats, 'px', to));
    // The label in force may have its own place far to the left: it is the last one at or before the pin, for
    // the earliest position this window serves.
    labels.show(Math.max(0, lastAtMost(plan.labels, 'px', from + RAIL_PIN)), lastAtMost(plan.labels, 'px', to));
    for (const hand of HANDS) {
      holdBars[hand].show(firstAtLeast(plan.holds[hand], 'px', from - plan.reach[hand]), lastAtMost(plan.holds[hand], 'px', to));
    }
    contextMarks.show(firstAtLeast(plan.context, 'px', from - plan.reach.context - strip.slot), lastAtMost(plan.context, 'px', to));
  }

  function clearAll() {
    cols.clear();
    bars.clear();
    beats.clear();
    labels.clear();
    holdBars.R.clear();
    holdBars.L.clear();
    contextMarks.clear();
    built.from = 0;
    built.to = -1;
    forced = -1;
    forcedEl = null;
    cutEl = null;
    pinKey = '';
    pinRec = null;
    pinStep = -1;
    pinOn = false;
    pinFilled = false;
    for (const hand of HANDS) {
      showPin(hand, false);
      told[hand] = null;
    }
    shownStep = -1;
    shownRevision = -1;
    shownResults = null;
    shownFrom = -1;
    shownTo = -1;
    shownLoop = null;
    offset = NaN;
  }

  // The pieces that do not move, placed from the Layout.
  function sizeUp() {
    strip = layout.strip;
    sizes = stripSizes(strip);
    const { rail, tag: tagWidth, nowX, w, h } = strip;
    all.style.cssText =
      `--st-h:${h}px;--st-gap:${sizes.gap}px;--st-hold:${sizes.hold}px;--st-dot:${sizes.dot}px;--st-cross:${sizes.cross}px;` +
      `--st-count:${sizes.count}px;--st-box:${sizes.box}px;--st-mark-r:${sizes.mark.R}px;--st-mark-l:${sizes.mark.L}px`;
    const lanes = Math.max(0, h - rail - FOOT);
    veil.style.cssText = `left:${tagWidth}px;top:${rail}px;width:${sizes.past}px;height:${lanes}px`;
    railRule.style.top = `${rail - 2}px`;
    laneRule.style.top = `${strip.laneL.y - 1}px`;
    nowLine.style.cssText = `left:${nowX - NOW_HALF}px;top:${rail}px;height:${Math.max(0, h - rail - 3)}px`;
    nowHead.style.cssText = `left:${nowX}px;top:${rail}px`;
    for (const hand of HANDS) {
      const lane = laneOf(strip, hand);
      // The letter over the shape where the lane is high enough, beside it where it is not, and the shape alone
      // in a lane that is only a band for marks.
      const form = lane.h >= strip.label + 18 ? '' : lane.h >= strip.label ? ' low' : ' tiny';
      tag[hand].className = `st-tag hand-${hand}${lane.context ? ' ctx' : ''}${form}`;
      tag[hand].style.cssText = `top:${lane.y - rail}px;height:${lane.h}px`;
      pins[hand].style.left = `${tagWidth + sizes.pin}px`;
    }
    viewLeft = nowX + strip.nowGap;
    viewRight = w - viewLeft;
    margin = (strip.gapCap + WINDOW_SLOTS) * strip.slot;
    lead = countLead(strip);
  }

  function onClick(event) {
    if (dead || !canSeek || !plan) return;
    const target = event.target;
    const bar = target && typeof target.closest === 'function' ? target.closest('.st-bar') : null;
    if (!bar || !root.contains(bar) || bar.dataset.step === undefined) return;
    onAction({ type: 'seek', step: Number(bar.dataset.step) });
  }
  root.addEventListener('click', onClick);

  return {
    update(state) {
      if (dead || !state || !state.model || !state.model.practice || !state.display || !state.layout) return;
      const settings = state.model.settings || {};
      const last = practice;
      practice = state.model.practice;
      let fresh = false;
      if (state.layout !== layout) {
        layout = state.layout;
        sizeUp();
        fresh = true;
      }
      if (fresh || state.display !== display) {
        display = state.display;
        song = planStrip(display, strip);
        fresh = true;
      }
      const range = practice.range || { from: 0, to: display.steps.length - 1 };
      const loop = Boolean(settings.loop);
      const stretched = range.from !== shownFrom || range.to !== shownTo || loop !== shownLoop;
      if (fresh || (stretched && (loop || shownLoop))) {
        plan = loop ? planLoop(song, range, strip, viewRight + margin) : song;
        strikes = strikesFrom(plan.tiles);
        clearAll();
        fresh = true;
      }
      if (fresh || stretched) {
        shownFrom = range.from;
        shownTo = range.to;
        shownLoop = loop;
        ends = stretchLines(plan, range);
      }

      const clock = settings.mode !== 'follow';
      const running = practice.state === 'playing' || practice.state === 'countin';
      const run = clock ? 'clock' : 'step';
      const turned = run !== shownRun;
      if (turned) {
        shownRun = run;
        clockTime = null;
        root.dataset.run = run;
      }
      if (practice.state !== shownState) {
        shownState = practice.state;
        root.dataset.state = shownState;
        canSeek = SEEK_STATES.includes(shownState);
        root.toggleAttribute('data-seek', canSeek);
      }
      const ear = state.model.input.source === 'mic';
      if (ear !== shownEar) {
        shownEar = ear;
        root.toggleAttribute('data-ear', ear);
      }

      // Where the strip stands: at the step that is due, and by the clock where the last frame put it. Held,
      // listening stays there until play is put elsewhere, and play-along goes back to the step that is due.
      atRest = !(clock && running);
      byClock = clock && !(atRest && settings.mode === 'along');
      if (!byClock || (atRest && wasMoved(last, practice))) clockTime = null;
      const timed = clockTime !== null || practice.state === 'countin';
      const here = timed ? placeAt(clockTime) : restPosition(display, plan, practice);
      const next = trackOffset(strip, here, atRest || clockTime === null);

      // A move further than what was in sight is not slid through: the sheet between is not in the document.
      const jump = fresh || turned || !(Math.abs(next - offset) <= strip.ahead);
      if (jump !== jumped) {
        jumped = jump;
        root.toggleAttribute('data-jump', jump);
      }

      if (stretched && !fresh) {
        for (const [k, rec] of bars.recs) rec.el.className = barClass(k);
        for (const hand of HANDS) {
          for (const [i, rec] of holdBars[hand].recs) rec.el.className = holdClass(hand, plan.holds[hand][i], rec.out);
        }
      }

      windowAt(here * strip.slot);
      // The results are a live array: its revision says that something in it changed. Another array is another
      // run (which may well carry a revision that was seen before).
      const judged = practice.revision !== shownRevision || practice.results !== shownResults;
      if (fresh || stretched || judged || practice.step !== shownStep) {
        shownStep = practice.step;
        shownRevision = practice.revision;
        shownResults = practice.results;
        for (const rec of cols.recs.values()) applyLook(rec);
      }
      tell();
      dress(next);
      setPin();
      scrollTo(next);
    },

    frame(time) {
      if (dead || !plan || !byClock || !time) return;
      const songTime = time.songTime;
      if (typeof songTime !== 'number' || Number.isNaN(songTime)) return;
      clockTime = songTime;
      const here = placeAt(songTime);
      const px = here * strip.slot;
      const next = trackOffset(strip, here, atRest);
      // Only when the clock has left what is in the document (see the head of this file): never in steady play,
      // where every update builds well ahead of the clock.
      const rebuilt = px - viewLeft < built.from || px + viewRight > built.to;
      if (rebuilt) windowAt(px);
      // A frame while nothing runs (a position that is set once, on a page that is paused) is a state at rest.
      if (rebuilt) tell();
      if (rebuilt || atRest) dress(next);
      if (rebuilt) setPin();
      scrollTo(next);
    },

    destroy() {
      if (dead) return;
      dead = true;
      root.removeEventListener('click', onClick);
      root.replaceChildren();
      for (const name of ['data-run', 'data-state', 'data-seek', 'data-ear', 'data-jump']) root.removeAttribute(name);
      layout = null;
      display = null;
      song = null;
      plan = null;
      practice = null;
      shownResults = null;
    },
  };
}

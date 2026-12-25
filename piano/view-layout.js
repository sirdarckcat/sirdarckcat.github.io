// The one place that decides where everything on the practice screen goes and how large it is.
//
// layoutFor(width, height, facts) is pure arithmetic: no DOM, no CSS, no breakpoints anywhere else. The view
// calls it whenever the window or the facts change and hands the result to the parts, as rectangles and as
// custom properties. Names come first: the row a hand's name flags stand in gets its floor before anything
// else is sized, the chart strip takes what is left, and whatever height remains after that is shared out
// until nothing is left over.

import { CAP_HEIGHT, NAME_HEIGHT, nameWidth } from './view-glyphs.js';

/** The smallest window the layout is made for, in CSS px each way. Smaller ones are laid out as this. */
export const MIN_SIDE = 320;

/** A white key is never drawn narrower than this many px: the number of keys shown gives way instead. */
export const MIN_KEY_WIDTH = 14;

/** One keyboard takes the place of two (one per hand) only where its white keys can be this wide. */
export const ONE_KEYBOARD_KEY_WIDTH = 20;
const UPRIGHT = 1.2; // height to width of a window from which there is a keyboard for each hand, however wide it is

/** No control that is used in a passage is smaller than this many px, either way. */
export const MIN_CONTROL = 64;

/** Nothing that is read while playing is set smaller than this (font size in px). */
export const MIN_TEXT = 25;

/**
 * How a name flag is built, so that the layout and the part that draws flags agree on its size: the block
 * round a name set at `size` px is `(nameWidth(name) + 2 * padX) * size + 2 * border` wide and
 * `(NAME_HEIGHT + 2 * padY) * size + 2 * border` high; flags in a row keep `gap` px between them; a badge
 * (tick, question mark, cross, repeat count) may stand `badge` px above the block.
 * @type {Readonly<{ padX: number, padY: number, border: number, gap: number, badge: number }>}
 */
export const FLAG = Object.freeze({ padX: 0.11, padY: 0.1, border: 3, gap: 5, badge: 12 });

/**
 * How names are stacked in the strip: a name of `size` px takes at least `STRIP_ROW * size` px of height in
 * its lane (the Layout says how much: `strip.row`), and a lane has `STRIP_LANE_PAD` px that no name uses.
 */
const STRIP_ROW = 0.8;

/** See STRIP_ROW. */
export const STRIP_LANE_PAD = 6;

/** px over and under the numeral of a count-in, inside its block (keyline included). */
export const COUNT_AIR = 8;

// Capital heights the flags are guaranteed on a phone (see flagFloorFor): 40 px for the names of a chord,
// 44 px for a key that stands alone. As sizes of the drawn names that is 55.6 and 61.2 px.
const CHORD_CAP = 40;
const SINGLE_CAP = 44;
const SINGLE_FLOOR = Math.ceil((SINGLE_CAP / CAP_HEIGHT) * 10) / 10;
const CHORD_FLOOR = Math.ceil((CHORD_CAP / CAP_HEIGHT) * 10) / 10;

// The widest chords the flags are sized for, as em of names plus px of borders and gaps: four keys of one
// hand with three flats among them (B♭ D♭ F A♭), and seven keys of both hands on one keyboard.
const HAND_CHORD = { em: 0.698 + 0.698 + 0.331 + 0.727 + 4 * 2 * FLAG.padX, px: 4 * 2 * FLAG.border + 3 * FLAG.gap };
const BOTH_CHORD = { em: HAND_CHORD.em + 0.698 + 0.698 + 0.331 + 3 * 2 * FLAG.padX, px: 7 * 2 * FLAG.border + 6 * FLAG.gap };
// The largest size (to a tenth of a px) at which a chord fits a row of this width.
const chordFit = (width, chord) => Math.floor(((width - chord.px) / chord.em) * 10) / 10;

const MAX_KEY_WIDTH = 48; // wider keys than this say nothing more: more of them are shown instead
const LONG_KEYS = 7; // a piano's white keys are 6.4 times as long as wide: what a picture adds to this many says nothing
const TWO_OCTAVES = 15; // white keys from a C to the C two octaves up: the least a keyboard shows
const PIANO_WHITE = 52;
const KEY_MARGIN = 2; // white keys shown beyond what the music needs, one at each end, where there is room
const SIDE_MIN_CONTENT = 340; // with the controls in a column at the side, the rest keeps at least this width
const SIGN_LINE_WIDTH = 480; // from this width the sign fits on one line
const BESIDE_WIDTH = 860; // from this width the sign and the controls share the bottom row
const WIDE_SHEET = 720; // from this width the menu is a sheet at the side, not the whole window
const LOW_WINDOW = 520; // under this height a page keeps a one-line footer and scrolls the rest
const NAME_CAP = 44; // names in the strip are never larger than this: beyond it, more of the part is shown instead
const NAME_GOOD = 34; // names with capitals of 24 px, read at arm's length without leaning in: worth a row, and a shorter look ahead
const ROWS_ENOUGH = { both: 5, right: 3, left: 3 }; // rows the lanes keep all the same: a chord of more keys sets some side by side
// Which hand the rows of the strip go to. The names of a chord stand side by side where they have the room, and that is
// where a hand's strikes are far apart: the left hand's nearly always are, so that one row serves it well until the right
// hand has three. Of the hand that is not practised only the marks are shown.
const ROW_ORDER = { both: 'RLRRLLRLRLRL', right: 'RRRRRRL', left: 'LLLLLLR' };
const ROW_LOOSE = 1.25; // a lane with room to spare sets its names up to this far apart (in name sizes) before any is left empty
const TWO_ROWS_UNDER = 600; // under this width the place line needs two rows to show both sets of cells
const SLOT_PER_NAME = 0.96; // a sixteenth note is this many name sizes wide, plus 2 px: two names side by side just clear
const EMPTY_LANE = 12; // height of a lane of the strip that has no room for names: a band for its marks
const CUSHION = 36; // an extra row is only added where this much height is still left for the rest
const COUNT_GAP = 4; // px from that block to what is over it and to what is under it

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/**
 * A rectangle in CSS px, measured from the top left corner of the view.
 * @typedef {{ x: number, y: number, w: number, h: number }} Rect
 */

/**
 * One keyboard picture with the row of name flags above it.
 * @typedef {object} PanelLayout
 * @property {'R' | 'L' | 'B'} hand  whose keys it shows: the right hand, the left hand, or both on one keyboard
 * @property {boolean} context  true for the panel of a hand that is not being practised: its keys are shown
 *   faintly and it has no large flags (`flags.h` is 0, or the height of a row of small names)
 * @property {Rect} rect  the whole panel
 * @property {Rect | null} band  the block at the left that carries the hand's letter and shape; null on one
 *   keyboard for both hands
 * @property {Rect} flags  the row the name flags stand in; its bottom edge is the top of the keys
 * @property {Rect} keys  the keyboard picture: `white` white keys of `keyW` px fill its width exactly
 * @property {Rect} lamps  the row of lamps under the keys (what the microphone hears)
 * @property {Rect | null} locator  a strip under the lamps for showing where the window lies on the whole
 *   keyboard; null where there is no room for it
 * @property {number} white  how many white keys the picture shows, the same for the whole chart
 * @property {number} keyW  width of a white key in px (not rounded): never under 14
 */

/**
 * @typedef {object} StripLayout
 * @property {number} rail  height of the rail along the top (bar numbers and harmony)
 * @property {{ y: number, h: number, rows: number, context: boolean }} laneR  the right hand's lane, measured
 *   from the top of the strip; `rows` is how many names of `name` size can be stacked in it (0: no room for
 *   names, marks only; a chord may well have more keys than that); `context` is true when that hand is not
 *   being practised
 * @property {{ y: number, h: number, rows: number, context: boolean }} laneL  the left hand's lane
 * @property {number} name  size of the drawn names in the strip (25 or more)
 * @property {number} row  height one stacked name takes in a lane: from 0.8 to 1.25 of `name`
 * @property {number} mark  size of the verdict marks in the strip
 * @property {number} label  size of the labels in the rail (25 or more)
 * @property {number} slot  px a sixteenth note takes on the time axis
 * @property {number} tag  width of the column at the left that names the lanes
 * @property {number} nowX  x of the now-line, from the left edge of the strip
 * @property {number} nowGap  px between the now-line and the left edge of the names of the step that is due
 * @property {number} ahead  px from that left edge to the right end of the strip
 * @property {number} gapCap  the most slots the axis gives to the gap between two steps, so that the second
 *   step ahead always fits whole in `ahead` (view-data's buildDisplay takes it from here)
 */

/**
 * @typedef {object} ControlsLayout
 * @property {'row' | 'column'} direction
 * @property {Rect} back  the three buttons, from the top left corner of the view like every rectangle
 * @property {Rect} main
 * @property {Rect} menu
 * @property {boolean} captions  whether Back and Menu have room for a word beside their mark
 * @property {number} label  size of the label on the main button
 */

/**
 * @typedef {object} PageLayout
 * @property {number} pad  space at the left and right of a page's content
 * @property {number} head  size of the heading in the band at the top of a page
 * @property {number} band  height of that band
 * @property {number} button  height of the buttons in the footer (64 in a low window)
 * @property {number} footer  height of the pinned footer: one line of buttons, never more
 * @property {boolean} low  the window is low (a phone on its side): only the footer is pinned, everything
 *   else scrolls
 * @property {1 | 2} columns  how many columns the body of a page may use
 * @property {number} text  size of the running text of a page
 */

/**
 * Everything the parts need to know about the arrangement. All lengths are CSS px; rectangles are whole
 * numbers; place, strip, panels, sign and controls do not overlap and together cover the view.
 * @typedef {object} Layout
 * @property {number} width  the size it was made for (at least 320 each way)
 * @property {number} height
 * @property {number} margin  px kept free at the left and right edge of the content: the keyboards, the lettering of
 *   the place line and of the sign, the count-in and a row of controls all begin and end there
 * @property {'stack' | 'one'} arrangement  'stack': a keyboard for each hand, the right hand's above the left
 *   hand's; 'one': one keyboard for both hands
 * @property {'row' | 'side'} controlsAt  the three controls in a row along the bottom, or in a column down the
 *   right-hand side (a phone on its side)
 * @property {'row' | 'beside'} signAt  the sign has a row of its own, or stands beside the controls in the
 *   bottom row
 * @property {{ hands: 'both' | 'right' | 'left', whiteRight: number, whiteLeft: number, whiteBoth: number,
 *   chordRight: number, chordLeft: number, alone: boolean, screenKeys: boolean }} facts  the facts it was made for, with every
 *   one filled in
 * @property {{ label: number, text: number, small: number }} type  font sizes: `label` for the condensed
 *   capitals (section, bar, state word, buttons), `text` for the message line and other running text read
 *   while playing, `small` for text that is read with the hands free (never used in the practice view)
 * @property {Rect & { rows: 1 | 2, row: number, label: number }} place  the place line. `rows` 2: the section
 *   and the song map above, the bar and the bar cells below, each `row` px high. `rows` 1: all of it on one
 *   line, the cells giving way where the width is short
 * @property {Rect & StripLayout} strip
 * @property {Rect} hands  the area the panels share
 * @property {PanelLayout[]} panels  one ('one') or two ('stack': the right hand first)
 * @property {{ single: number, chord: number, hold: number, wrong: number, min: number, tail: number, row: number }} flag
 *   sizes of the drawn names on the flags (capitals are 0.72 of them): `single` for a key that stands alone in
 *   its panel, `chord` for the keys of a chord (the size at which the widest chord fits the panel; never more
 *   than `single`), `hold` for the bare names of keys still held, `wrong` for the flag of a wrong key, `min`
 *   the least any of them may be reduced to when an unusual chord does not fit (25). `tail` is the height of
 *   the pointer under a flag, `row` the height of the flags row of a practised hand
 * @property {{ lamp: number }} keyboard  `lamp`: height of the lamp row
 * @property {Rect & { lines: 1 | 2, label: number, text: number }} sign  the listening sign; `lines` 2: the
 *   state word above the message line; 1: both on one line
 * @property {Rect & ControlsLayout} controls
 * @property {PageLayout} page  for the screens used with the hands free
 * @property {Rect} menu  where the menu sheet goes: the whole view on a phone, a sheet at the right otherwise
 * @property {Rect} notice  where a passing notice is shown on the practice screen: over the place line, and as
 *   tall as that or as one line of text needs
 * @property {Rect} count  the block a count-in is shown in, in the sign's place and between the margins: high
 *   enough for a numeral as tall as the name on a flag, or as near to that as the place allows. It covers nothing but
 *   the sign and the air over it
 * @property {{ dead: number }} slack  `dead`: the tallest stretch of the view, in px, that says nothing: it is empty, or
 *   it is what keys are longer by than seven times their width
 */

/**
 * The capital height the name flags of a practised hand are guaranteed in a window of this size, in px:
 * 40 on any phone from 360 x 560 upright and from 640 x 340 on its side, and wherever a window is larger
 * than those (for a chord of up to four keys in a hand; a key that stands alone gets 44 or more). In smaller
 * windows the guarantee is only that no name is set under 25 px (capitals of 18).
 * @param {number} width
 * @param {number} height
 * @returns {number}
 */
export function flagFloorFor(width, height) {
  return (width >= 360 && height >= 560) || (width >= 640 && height >= 340) ? CHORD_CAP : MIN_TEXT * CAP_HEIGHT;
}

// Height of the row a flag of this size stands in: the block, its pointer, and room above for a badge.
const tailFor = (size) => clamp(Math.round(size * 0.14), 8, 18);
const flagRow = (size) => Math.ceil(size * (NAME_HEIGHT + 2 * FLAG.padY) + 2 * FLAG.border + tailFor(size) + FLAG.badge);

// The largest flag (to a tenth of a px) that stands in a row of this height: flagRow the other way round.
function flagSizeIn(row) {
  let low = 0;
  let high = 400;
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2;
    if (flagRow(middle) <= row) low = middle;
    else high = middle;
  }
  return Math.floor(low * 10) / 10;
}

// Sizes that depend on the window only. `u` is 1 on a phone held upright and grows slowly with the window;
// it is held down by the height as much as by the width, so that a low window does not get large type.
function scaleFor(W, H) {
  const u = Math.min(W / 390, H / 700);
  const label = clamp(Math.round(32 * u ** 0.36), 28, 48);
  return {
    u,
    label,
    text: clamp(Math.round(25 * u ** 0.2), MIN_TEXT, 32),
    small: clamp(Math.round(19 * u ** 0.2), 17, 24),
    rail: Math.round(label * 1.06),
    tag: W < 360 ? 32 : clamp(Math.round(36 * u ** 0.42), 32, 60),
    control: clamp(Math.round(56 + 12 * u), MIN_CONTROL, 80),
    lamp: clamp(Math.round(11 * Math.sqrt(u)), 8, 14),
  };
}

// One thing in the column of rows, with the heights it can take: `hard` (the least it works at), `min` (the
// least at which every guarantee of the layout holds), `ideal`, `max`, and `grow`, its share of whatever is
// left when everything is at its max.
function item(key, hard, min, ideal, max, grow = 0) {
  const least = Math.max(hard, min);
  const liked = Math.max(least, ideal);
  return { key, hard, min: least, ideal: liked, max: Math.max(liked, max), grow };
}

// Shares a height out among items: everyone at `hard`, then all towards `min` together, then towards
// `ideal`, then towards `max`, and what is still left by `grow`. Returns whole numbers that add up to
// `total` exactly.
function share(items, total) {
  const sum = (field) => items.reduce((all, it) => all + it[field], 0);
  const hard = sum('hard');
  // A window that cannot hold even the hard floors does not exist from 320 x 320 up; should the floors ever
  // be raised past that, everything shrinks alike sooner than leave the view.
  if (total < hard) {
    const sizes = items.map((it) => Math.floor((it.hard * total) / hard));
    sizes[0] += total - sizes.reduce((all, size) => all + size, 0);
    return sizes;
  }
  const sizes = items.map((it) => it.hard);
  let left = total - hard;
  for (const [from, to] of [['hard', 'min'], ['min', 'ideal'], ['ideal', 'max']]) {
    const span = sum(to) - sum(from);
    if (left <= 0 || span <= 0) continue;
    const part = Math.min(1, left / span);
    items.forEach((it, i) => {
      sizes[i] += (it[to] - it[from]) * part;
    });
    left -= span * part;
  }
  const weights = sum('grow');
  if (left > 1e-9 && weights > 0) {
    items.forEach((it, i) => {
      sizes[i] += (left * it.grow) / weights;
    });
  }
  // Whole pixels: round down, then hand the pixels lost to the items that grow, a pixel each in turn.
  const whole = sizes.map((size) => Math.floor(size + 1e-9));
  let spare = total - whole.reduce((all, size) => all + size, 0);
  const takers = items.map((it, i) => i).filter((i) => items[i].grow > 0);
  for (let turn = 0; spare > 0 && takers.length; turn++, spare--) whole[takers[turn % takers.length]] += 1;
  return whole;
}

// How many names each lane of the strip stacks at most, and in which order the rows are handed out (ROW_ORDER).
function laneWants(facts) {
  const other = facts.alone ? 0 : 1;
  const want = {
    R: facts.hands === 'left' ? other : clamp(facts.chordRight, 2, 6),
    L: facts.hands === 'right' ? other : clamp(facts.chordLeft, 2, 6),
  };
  const left = { ...want };
  return { want, order: [...ROW_ORDER[facts.hands]].filter((lane) => left[lane]-- > 0) };
}

// The largest names a strip of this width may use. The second step ahead must fit whole even when both gaps are a
// whole beat; and beyond the now-line a bar and a half stays in sight, or a little more than one where that alone
// lets the names be read at arm's length.
function nameCapFor(stripW, tag) {
  const twoSteps = Math.floor((stripW - tag - 36.5) / (9.25 * SLOT_PER_NAME + 0.73));
  const showing = (sixteenths) => Math.floor(((stripW * 0.78) / sixteenths - 2) / SLOT_PER_NAME);
  return clamp(Math.min(twoSteps, Math.max(showing(22), Math.min(showing(17), NAME_GOOD))), MIN_TEXT, NAME_CAP);
}

// Height a lane needs for `rows` names set `row` px apart; a lane without names keeps a band for its marks.
const laneNeed = (rows, row) => (rows > 0 ? Math.ceil(rows * row) + STRIP_LANE_PAD : EMPTY_LANE);

// The inside of the strip for the height it was given.
function stripFor(stripW, stripH, facts, scale) {
  const { order } = laneWants(facts);
  const rail = scale.rail;
  const room = stripH - rail - 4;
  const tag = scale.tag;
  const cap = nameCapFor(stripW, tag);
  const rowsWith = (count) => {
    const R = order.slice(0, count).filter((lane) => lane === 'R').length;
    return { R, L: count - R };
  };
  // The largest names at which the lanes hold that many rows between them; 0 when not even the smallest do.
  const largest = (count) => {
    const { R, L } = rowsWith(count);
    let size = cap;
    while (size >= MIN_TEXT && laneNeed(R, STRIP_ROW * size) + laneNeed(L, STRIP_ROW * size) > room) size -= 1;
    return size >= MIN_TEXT ? size : 0;
  };
  // A row for every key of the largest chords, if the names can be read then: rows are given up, the last ones first,
  // until the names have a good size, but never more of them than that takes.
  let count = order.length;
  while (count > 1 && (!largest(count) || (count > ROWS_ENOUGH[facts.hands] && largest(count) < Math.min(NAME_GOOD, cap)))) count -= 1;
  const rows = rowsWith(count);
  const name = Math.max(MIN_TEXT, largest(count));
  // Rows move apart before any height is left over.
  const stacked = rows.R + rows.L;
  const loosest = stacked > 0 ? (room - laneNeed(rows.R, 0) - laneNeed(rows.L, 0) - 2) / stacked : 0;
  const row = clamp(loosest, STRIP_ROW * name, ROW_LOOSE * name);
  const needR = laneNeed(rows.R, row);
  const needL = laneNeed(rows.L, row);
  // What the names do not need goes to the lanes in proportion to their rows.
  const spare = Math.max(0, room - needR - needL);
  const laneR = needR + Math.round((spare * (rows.R + 0.5)) / (stacked + 1));
  const laneL = room - laneR;
  const slot = Math.round(name * SLOT_PER_NAME + 2);
  // The now-line stands near the left: one mark of the past is enough, the room belongs to what comes.
  const nowX = Math.round(tag + clamp(0.2 * stripW - 46, 1.25 * slot, 5 * slot));
  const nowGap = 10;
  const ahead = stripW - nowX - nowGap - 4;
  const widest = Math.ceil(1.734 * name) + 4; // two of the widest names there are (A♭) side by side, and the air round them
  return {
    rail,
    laneR: { y: rail, h: laneR, rows: rows.R, context: facts.hands === 'left' },
    laneL: { y: rail + laneR, h: laneL, rows: rows.L, context: facts.hands === 'right' },
    name,
    row: Math.floor(row * 100) / 100,
    mark: Math.round(name * 0.82),
    label: clamp(Math.round(scale.label * 0.84), MIN_TEXT, rail - 4),
    slot,
    tag,
    nowX,
    nowGap,
    ahead,
    gapCap: clamp(Math.floor(((ahead - widest) / (2 * slot)) * 4) / 4, 2, 8),
    slackR: Math.max(0, laneR - needR),
    slackL: Math.max(0, laneL - needL),
  };
}

// The column of rows for one way of arranging the screen: which rows there are and what each can take.
function columnFor(W, H, facts, scale, controlsAt, boards) {
  const { label, text, rail, control, lamp, u } = scale;
  // From 118 px the main button has room for 'I played' on one line, in the widest lettering there is; a px more, and
  // the smallest phone on its side has a white key less.
  const side = controlsAt === 'side' ? clamp(Math.round(W * 0.17), 118, 144) : 0;
  const contentW = W - side;
  const margin = contentW < 600 ? 8 : 16;
  const stack = boards === 2;
  const bandW = stack ? scale.tag : 0;
  const keysX = stack ? bandW + 6 : margin;
  const keysW = contentW - keysX - margin;
  const maxWhite = clamp(Math.floor(keysW / MIN_KEY_WIDTH), 1, PIANO_WHITE);
  const minWhite = Math.min(maxWhite, Math.max(TWO_OCTAVES, Math.ceil(keysW / MAX_KEY_WIDTH)));
  const whiteFor = (hand) => clamp({ R: facts.whiteRight, L: facts.whiteLeft, B: facts.whiteBoth }[hand] + KEY_MARGIN, minWhite, maxWhite);
  const signAt = controlsAt === 'row' && contentW >= BESIDE_WIDTH ? 'beside' : 'row';
  const signLines = signAt === 'row' && controlsAt === 'side' && contentW >= SIGN_LINE_WIDTH ? 1 : 2;
  const hands = stack ? ['R', 'L'] : ['B'];
  const isContext = (hand) => stack && facts.hands !== 'both' && (facts.hands === 'right') !== (hand === 'R');

  const items = [];
  const placeRow = Math.round(label * 1.25);
  items.push(item('place', label + 2, label + 6, placeRow, placeRow + 6));

  // The strip: at its least the first lane stacks two names and the second one (none, when that hand is not
  // practised); at its best every lane stacks the largest chord of its hand, in the smallest names set well apart
  // or in the largest set close, whichever is higher. The flags do not pay for larger names than that.
  const { want } = laneWants(facts);
  const least = STRIP_ROW * MIN_TEXT;
  const full = (row) => laneNeed(want.R, row) + laneNeed(want.L, row) + 2;
  const most = Math.max(ROW_LOOSE * MIN_TEXT, STRIP_ROW * nameCapFor(contentW, scale.tag));
  const leastLanes = facts.hands === 'both' ? laneNeed(2, least) + laneNeed(1, least) : laneNeed(2, least) + EMPTY_LANE;
  const stripBase = rail + 4;
  items.push(item(
    'strip', stripBase + laneNeed(1, least) + EMPTY_LANE, stripBase + leastLanes + 2, stripBase + full(least), stripBase + full(most), 3,
  ));

  // The flags are sized first: their floor is part of `min`, and it is the strip above them that gives way.
  const likedSingle = clamp(0.27 * keysW, SINGLE_FLOOR + 1, Math.max(SINGLE_FLOOR + 1, 0.115 * H));
  const mostSingle = clamp(0.42 * keysW, likedSingle, Math.max(likedSingle, Math.min(150, 0.17 * H)));
  // The hands share the height evenly, so both keyboards are as tall as keys of their mean width ask for.
  const keyW = keysW / (hands.reduce((all, hand) => all + whiteFor(hand), 0) / hands.length);
  for (const hand of hands) {
    const likedKeys = facts.screenKeys ? clamp(4.2 * keyW, 72, Math.max(72, 0.26 * H)) : clamp(3 * keyW, 44, Math.max(48, 0.22 * H));
    const mostKeys = clamp(5.2 * keyW, likedKeys, Math.max(likedKeys, 0.3 * H));
    if (isContext(hand)) items.push(item(`flags${hand}`, 0, 0, 0, 0));
    else items.push(item(`flags${hand}`, flagRow(MIN_TEXT), flagRow(SINGLE_FLOOR), flagRow(likedSingle), flagRow(mostSingle)));
    items.push(item(`keys${hand}`, 30, 40, likedKeys, mostKeys, 2));
    items.push(item(`lamps${hand}`, 6, 6, lamp, lamp));
    items.push(item(`locator${hand}`, 0, 0, 0, 0));
    items.push(item(`gap${hand}`, 0, 2, 6, 10));
  }

  const wordRow = Math.round(label * 1.25);
  const messageRow = Math.round(text * 1.16);
  if (signAt === 'beside') {
    items.push(item('bottom', MIN_CONTROL + 2, MIN_CONTROL + 8, control + 22, 84 + 28));
  } else {
    if (signLines === 1) {
      items.push(item('sign', label + 4, Math.round(label * 1.2) + 4, wordRow + 10, wordRow + 16));
    } else {
      items.push(
        item('sign', label + text + 6, Math.round(label * 1.12) + messageRow + 4, wordRow + messageRow + 12, wordRow + messageRow + 20),
      );
    }
    if (controlsAt === 'row') items.push(item('controls', MIN_CONTROL + 2, MIN_CONTROL + 8, control + 18, 84 + 24));
  }

  // Rows that are there or not, never half there, added in this order while the height can pay for them
  // without taking everything else back to its least: a second row for the place line (the song map above,
  // the bar cells below) where the width cannot hold both on one line; a row of small names over the keyboard
  // of the hand that is not practised; a locator under each keyboard.
  const total = () => items.reduce((all, it) => all + it.min, 0);
  const put = (key, height) => {
    const at = items.findIndex((it) => it.key === key);
    items[at] = item(key, height, height, height, key === 'place' ? height + 6 : height);
  };
  let placeRows = 1;
  if (contentW < TWO_ROWS_UNDER && H - total() >= placeRow + 2 + CUSHION) {
    placeRows = 2;
    put('place', 2 * placeRow + 2);
  }
  const smallRow = Math.ceil(clamp(20 + likedSingle * 0.2, 26, 56) * NAME_HEIGHT) + 22;
  for (const hand of hands) {
    if (isContext(hand) && H - total() >= smallRow + CUSHION) put(`flags${hand}`, smallRow);
  }
  const locator = clamp(Math.round(14 * u), 14, 24);
  if (H - total() >= hands.length * locator + 2 * CUSHION) {
    for (const hand of hands) put(`locator${hand}`, locator);
  }
  const needs = total();
  return {
    controlsAt, boards, side, contentW, margin, bandW, keysX, keysW, whiteFor, isContext, signAt, signLines, hands, items, needs,
    placeRows, placeRow,
  };
}

// Every way a window can be arranged, in the order they are tried. One keyboard where its keys can be 20 px
// wide; else a keyboard for each hand; and where the height cannot hold two with their flags, one keyboard
// with narrower keys. A hand that has the song to itself has one keyboard always. The controls stay in a row
// along the bottom wherever that fits, and go to the side where it does not.
function candidates(W, H, facts, scale) {
  const options = {};
  for (const controlsAt of ['row', 'side']) {
    for (const boards of facts.alone ? [1] : [1, 2]) {
      const column = columnFor(W, H, facts, scale, controlsAt, boards);
      if (controlsAt === 'side' && column.contentW < SIDE_MIN_CONTENT) continue;
      options[`${controlsAt}${boards}`] = column;
    }
  }
  // One keyboard is preferred where its keys are wide enough and its one row of flags can hold the names of
  // both hands at their floor, but not in a window held upright: its keys would be drawn out to fill the height.
  const wide = (column) =>
    column && H < UPRIGHT * W && column.keysW / column.whiteFor('B') >= ONE_KEYBOARD_KEY_WIDTH
    && chordFit(column.keysW, BOTH_CHORD) >= CHORD_FLOOR;
  const order = [];
  if (wide(options.row1)) order.push(options.row1);
  if (wide(options.side1)) order.push(options.side1);
  order.push(options.row2, options.side2, options.row1, options.side1);
  return order.filter(Boolean);
}

const FACT_DEFAULTS = { hands: 'both', whiteRight: 18, whiteLeft: 20, whiteBoth: 36, chordRight: 4, chordLeft: 3 };

function knownFacts(facts) {
  // A count that is not a positive number is not known: the default stands in for it.
  const count = (value, fallback, low, high) => clamp(Number(value) >= 1 ? Math.round(Number(value)) : fallback, low, high);
  return {
    hands: ['both', 'right', 'left'].includes(facts?.hands) ? facts.hands : FACT_DEFAULTS.hands,
    whiteRight: count(facts?.whiteRight, FACT_DEFAULTS.whiteRight, 1, PIANO_WHITE),
    whiteLeft: count(facts?.whiteLeft, FACT_DEFAULTS.whiteLeft, 1, PIANO_WHITE),
    whiteBoth: count(facts?.whiteBoth, FACT_DEFAULTS.whiteBoth, 1, PIANO_WHITE),
    chordRight: count(facts?.chordRight, FACT_DEFAULTS.chordRight, 1, 10),
    chordLeft: count(facts?.chordLeft, FACT_DEFAULTS.chordLeft, 1, 10),
    alone: Boolean(facts?.alone),
    screenKeys: Boolean(facts?.screenKeys),
  };
}

const sizeOf = (value) => Math.max(MIN_SIDE, Math.round(Number(value)) || 0);

/**
 * Decides the arrangement of the practice screen and every size in it for a window.
 *
 * Pure and total: any numbers are accepted, and widths and heights under 320 are laid out as 320. What it
 * guarantees for every window from 320 x 320 up (tests/view-layout.test.mjs holds it to this over every
 * 10 px to 1920 x 1200): no two rectangles overlap and none leaves the view; the flags of a practised
 * hand are at least as large as flagFloorFor(width, height) says, and never under 25 px; no white key is
 * narrower than 14 px, and one keyboard stands in for two only where its keys are 20 px wide or where two
 * do not fit in the height; every control is 64 px or more each way; the place line is always there; no
 * stretch taller than a tenth of the height is left empty (for a hand alone: in a window up to 1000 px high), and
 * no keys are drawn out by more than that to fill it.
 *
 * @param {number} width  of the view, CSS px
 * @param {number} height
 * @param {{ hands?: 'both' | 'right' | 'left', whiteRight?: number, whiteLeft?: number, whiteBoth?: number,
 *   chordRight?: number, chordLeft?: number, alone?: boolean, screenKeys?: boolean }} [facts]  what the layout must know
 *   about the music and the settings, all of it optional (view-data's chartFacts gives all but the last). `hands`: which
 *   hands are practised ('both'). `whiteRight`, `whiteLeft`, `whiteBoth`: how many white keys a keyboard needs
 *   to show the right hand, the left hand, or both, in the section that needs most (18, 20, 36). `chordRight`,
 *   `chordLeft`: the most keys each hand strikes at once (4 and 3), which is how many names the lanes of the
 *   strip stack. `alone`: the other hand has not one note in the song, so it gets no keyboard and no names.
 *   `screenKeys`: the keyboards are played on (input 'keys'), so the keys are made taller.
 * @returns {Layout}
 */
export function layoutFor(width, height, facts = {}) {
  const W = sizeOf(width);
  const H = sizeOf(height);
  const known = knownFacts(facts);
  const scale = scaleFor(W, H);
  const tried = candidates(W, H, known, scale);
  const fitting = tried.filter((option) => option.needs <= H);
  // No arrangement holds every floor (a window smaller than any phone): the one that misses by the least.
  if (!fitting.length) return arranged(W, H, known, scale, tried.reduce((best, option) => (option.needs < best.needs ? option : best)));
  // The first in the order of preference that fills the window; an arrangement that would leave a band of
  // the window empty (one keyboard in a tall window, say) gives way to the next.
  let best = null;
  for (const option of fitting) {
    const layout = arranged(W, H, known, scale, option);
    if (layout.slack.dead <= H / 12) return layout;
    if (!best || layout.slack.dead < best.slack.dead) best = layout;
  }
  return best;
}

// The Layout of one arrangement: shares the height out among its rows and places everything.
function arranged(W, H, known, scale, column) {
  const { contentW, side, margin, items } = column;
  const heights = share(items, H);
  const sized = {};
  const top = {};
  let y = 0;
  items.forEach((it, i) => {
    sized[it.key] = heights[i];
    top[it.key] = y;
    y += heights[i];
  });
  const rect = (x, yy, w, h) => ({ x, y: yy, w, h });

  // ---- the place line
  const place = {
    ...rect(0, top.place, contentW, sized.place),
    rows: column.placeRows,
    row: Math.floor(sized.place / column.placeRows),
    label: scale.label,
  };

  // ---- the strip
  const inside = stripFor(contentW, sized.strip, known, scale);
  const { slackR, slackL, ...stripFields } = inside;
  const strip = { ...rect(0, top.strip, contentW, sized.strip), ...stripFields };

  // ---- the keyboards and their flags
  const panels = column.hands.map((hand) => {
    const flagsH = sized[`flags${hand}`];
    const keysH = sized[`keys${hand}`];
    const lampH = sized[`lamps${hand}`];
    const locatorH = sized[`locator${hand}`];
    const y0 = top[`flags${hand}`];
    const h = flagsH + keysH + lampH + locatorH + sized[`gap${hand}`];
    const white = column.whiteFor(hand);
    return {
      hand,
      context: column.isContext(hand),
      rect: rect(0, y0, contentW, h),
      band: column.bandW ? rect(0, y0, column.bandW, h) : null,
      flags: rect(column.keysX, y0, column.keysW, flagsH),
      keys: rect(column.keysX, y0 + flagsH, column.keysW, keysH),
      lamps: rect(column.keysX, y0 + flagsH + keysH, column.keysW, lampH),
      locator: locatorH > 0 ? rect(column.keysX, y0 + flagsH + keysH + lampH, column.keysW, locatorH) : null,
      white,
      keyW: column.keysW / white,
    };
  });
  const lastPanel = panels[panels.length - 1];
  const hands = rect(0, panels[0].rect.y, contentW, lastPanel.rect.y + lastPanel.rect.h - panels[0].rect.y);

  const practised = panels.filter((panel) => !panel.context);
  const row = Math.min(...practised.map((panel) => panel.flags.h));
  const single = Math.max(MIN_TEXT, flagSizeIn(row));
  const chord = clamp(chordFit(column.keysW, column.boards === 2 || known.alone ? HAND_CHORD : BOTH_CHORD), MIN_TEXT, single);
  const flag = {
    single,
    chord,
    hold: clamp(Math.round(20 + single * 0.2), 26, Math.max(26, Math.min(56, single))),
    wrong: clamp(Math.round(single * 0.72), MIN_TEXT, single),
    min: MIN_TEXT,
    tail: tailFor(single),
    row,
  };

  // ---- the sign and the controls
  let sign;
  let controls;
  if (column.signAt === 'beside') {
    const h = sized.bottom;
    const button = clamp(h - 16, MIN_CONTROL, 84);
    const by = top.bottom + Math.floor((h - button) / 2);
    const captions = contentW >= 1200;
    const sideButton = captions ? Math.round(button * 2.1) : button;
    const mainW = clamp(Math.round(contentW * 0.24), 240, 340);
    const menuX = contentW - margin - sideButton;
    const mainX = menuX - 12 - mainW;
    const backX = mainX - 24 - sideButton;
    controls = {
      ...rect(backX - 12, top.bottom, contentW - backX + 12, h),
      direction: 'row',
      back: rect(backX, by, sideButton, button),
      main: rect(mainX, by, mainW, button),
      menu: rect(menuX, by, sideButton, button),
      captions,
      label: scale.label,
    };
    sign = { ...rect(0, top.bottom, backX - 12, h), lines: 2, label: scale.label, text: scale.text };
  } else {
    sign = { ...rect(0, top.sign, contentW, sized.sign), lines: column.signLines, label: scale.label, text: scale.text };
    if (column.controlsAt === 'row') {
      const h = sized.controls;
      const button = clamp(h - 12, MIN_CONTROL, 84);
      const by = top.controls + Math.floor((h - button) / 2);
      // Back keeps well clear of the main button: a thumb that misses "I played it" must not go back a bar.
      const mainX = margin + button + Math.max(16, Math.round(contentW * 0.05));
      const menuX = contentW - margin - button;
      controls = {
        ...rect(0, top.controls, contentW, h),
        direction: 'row',
        back: rect(margin, by, button, button),
        main: rect(mainX, by, menuX - 10 - mainX, button),
        menu: rect(menuX, by, button, button),
        captions: false,
        label: scale.label,
      };
    } else {
      const inner = side - 16;
      const button = clamp(Math.floor((H - 46) / 3.4), MIN_CONTROL, 76);
      const mainY = 8 + 2 * button + 8 + 14;
      controls = {
        ...rect(contentW, 0, side, H),
        direction: 'column',
        back: rect(contentW + 8, 8, inner, button),
        menu: rect(contentW + 8, 8 + button + 8, inner, button),
        main: rect(contentW + 8, mainY, inner, H - 8 - mainY),
        captions: false,
        label: Math.min(scale.label, 30),
      };
    }
  }

  // ---- the screens used with the hands free, the menu, the passing notice
  const low = H < LOW_WINDOW;
  const head = clamp(Math.round(scale.label * 1.25), 34, 56);
  const pageButton = low ? MIN_CONTROL : scale.control;
  const page = {
    pad: W < 600 ? 16 : W < 900 ? 24 : 40,
    head,
    band: head + (low ? 14 : 26),
    button: pageButton,
    footer: pageButton + (low ? 12 : 26),
    low,
    columns: W >= 900 && H >= 480 ? 2 : 1,
    text: scale.small,
  };
  const sheet = W >= WIDE_SHEET ? clamp(Math.round(W * 0.42), 420, 560) : W;
  const menu = rect(W - sheet, 0, sheet, H);
  // For the few seconds a notice stays, the place can be spared; what comes next in the strip cannot. (A line of
  // text and the notice's keylines; where the place is lower still, they reach a little into the rail.)
  const notice = rect(place.x, place.y, place.w, Math.max(place.h, Math.round(scale.text * 1.16) + 6));
  // The count-in, for as long as it runs, instead of the sign, and up to the last thing drawn over the sign. Where the
  // sign has only one line to give it is a dark band, and the keyline of the block is all the gap it needs.
  const over = lastPanel.band || lastPanel.locator || lastPanel.lamps;
  const gap = sign.lines === 1 ? 0 : COUNT_GAP;
  const countEnd = sign.y + sign.h - gap;
  const countTop = Math.max(over.y + over.h + gap, countEnd - Math.ceil(single * CAP_HEIGHT) - 2 * COUNT_AIR);
  const count = rect(sign.x + margin, countTop, sign.w - 2 * margin, countEnd - countTop);

  // Where nothing is drawn: the part of a flags row above its tallest flag, and the room in the lanes of the
  // strip that no stack of names reaches (names stand in the middle of a lane, so half of it lies between them).
  // Keys drawn out to fill a tall window are no better.
  const flagSlack = Math.max(0, ...practised.map((panel) => panel.flags.h - flagRow(single)));
  const laneSlack = Math.ceil(Math.max(0, slackR) / 2 + Math.max(0, slackL) / 2);
  const keySlack = Math.max(0, ...panels.map((panel) => panel.keys.h - LONG_KEYS * panel.keyW));
  const slack = { dead: Math.max(flagSlack, laneSlack, keySlack, H - y) };

  return {
    width: W,
    height: H,
    margin,
    arrangement: column.boards === 2 ? 'stack' : 'one',
    controlsAt: column.controlsAt,
    signAt: column.signAt,
    facts: known,
    type: { label: scale.label, text: scale.text, small: scale.small },
    place,
    strip,
    hands,
    panels,
    flag,
    keyboard: { lamp: panels[0].lamps.h },
    sign,
    controls,
    page,
    menu,
    notice,
    count,
    slack,
  };
}

/**
 * The size to set the flags of one row at, so that the part that draws them and the layout agree: `single`
 * for one name, `chord` for several, and less than that (never under `flag.min`) for a chord with more or
 * wider names than the layout was sized for, so that the row still holds them side by side.
 * @param {Layout} layout
 * @param {PanelLayout} panel  the panel whose flags row they stand in
 * @param {string[]} names  the names on the flags, as view-data spells them ('Bb', 'F#')
 * @returns {number} size of the drawn names, px
 */
export function flagSizeFor(layout, panel, names) {
  if (names.length <= 1) return layout.flag.single;
  const em = names.reduce((all, name) => all + nameWidth(name) + 2 * FLAG.padX, 0);
  const px = names.length * 2 * FLAG.border + (names.length - 1) * FLAG.gap;
  return clamp(chordFit(panel.flags.w, { em, px }), layout.flag.min, layout.flag.chord);
}

/**
 * The custom properties the view sets on its root element from a Layout: the sizes the style sheets of the
 * parts read, all lengths in px. A size that only a script needs is not here: it is read from the Layout.
 *
 * `--label`, `--text`, `--small` (type sizes) · `--flag-tail` · `--strip-name`, `--strip-row`, `--strip-label`,
 * `--strip-rail`, `--strip-tag` · `--page-pad`, `--page-head`, `--page-band`, `--page-button`, `--page-footer`,
 * `--page-text`.
 * @param {Layout} layout
 * @returns {Record<string, string>} property name to value
 */
export function layoutProperties(layout) {
  const px = (value) => `${Math.round(value * 100) / 100}px`;
  return {
    '--label': px(layout.type.label),
    '--text': px(layout.type.text),
    '--small': px(layout.type.small),
    '--flag-tail': px(layout.flag.tail),
    '--strip-name': px(layout.strip.name),
    '--strip-row': px(layout.strip.row),
    '--strip-label': px(layout.strip.label),
    '--strip-rail': px(layout.strip.rail),
    '--strip-tag': px(layout.strip.tag),
    '--page-pad': px(layout.page.pad),
    '--page-head': px(layout.page.head),
    '--page-band': px(layout.page.band),
    '--page-button': px(layout.page.button),
    '--page-footer': px(layout.page.footer),
    '--page-text': px(layout.page.text),
  };
}

/**
 * A rectangle of the Layout measured from the corner of another, for a part that places things inside its
 * own root element (whose corner is the corner of its rectangle, not of the view).
 * @param {Rect} rect  a rectangle of the Layout, from the corner of the view
 * @param {Rect} parent  the rectangle of the part's root (`layout.hands` for a panel, `layout.controls` for a button)
 * @returns {Rect} the same size, with x and y from the corner of `parent`
 */
export function rectIn(rect, parent) {
  return { x: rect.x - parent.x, y: rect.y - parent.y, w: rect.w, h: rect.h };
}

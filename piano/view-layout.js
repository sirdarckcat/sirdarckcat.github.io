// The one place that decides where everything on the practice screen goes and how large it is.
//
// layoutFor(width, height, facts) is pure arithmetic: no DOM, no CSS, no breakpoints anywhere else. The view
// calls it whenever the window or the facts change and hands the result to the parts, as rectangles and as
// custom properties. Names come first: the row a hand's name flags stand in gets its floor before anything
// else is sized, the chart strip takes what is left, and whatever height remains after that is shared out
// until nothing is left over.
//
// Shown as sheet music, the part comes first instead: the room of the strip and the keyboards together is divided
// anew (withSheet), and everything round it stays where it is. How a sheet fills a rectangle is not known here: the
// function that knows comes with the facts (score-layout.js scoreFor), for the page begins without it (score-load.js).
//
// The words of the song, where they are asked for, get a band under the music (withLyrics; in sheetUnder: withWords). The
// arrangement stays the one the window has without them, as far as that is possible, and whatever has something to spare pays:
// air first, then keys.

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
 * (tick, question mark, cross, repeat count) may stand `badge` px above the block. The names of a chord in
 * syllables may have to do with less air than `padX`: flagPadFor says how much they get.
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

// What a chord takes in a row of flags: em of names and the air beside them, plus px of borders and gaps.
const chordOf = (names, pad = FLAG.padX) => ({
  em: names.reduce((all, name) => all + nameWidth(name) + 2 * pad, 0),
  px: names.length * 2 * FLAG.border + (names.length - 1) * FLAG.gap,
});
// The widest chords the flags are sized for. In letters: four keys of one hand with three flats among them (B♭ D♭ F A♭),
// and seven keys of both hands on one keyboard. Syllables are half as wide again, so there it is the same four keys, and six
// of both hands. What is wider is set smaller (flagSizeFor): see flagFloorFor for how small.
const HAND = { em: 0.698 + 0.698 + 0.331 + 0.727 + 4 * 2 * FLAG.padX, px: 4 * 2 * FLAG.border + 3 * FLAG.gap };
const HAND_CHORD = { letters: HAND, solfege: chordOf(['Sib', 'Reb', 'Fa', 'Lab']) };
const BOTH_CHORD = {
  letters: { em: HAND.em + 0.698 + 0.698 + 0.331 + 3 * 2 * FLAG.padX, px: 7 * 2 * FLAG.border + 6 * FLAG.gap },
  solfege: chordOf(['Mib', 'Solb', 'Do', 'Mib', 'Solb', 'Sib']),
};
/** The least air beside the names of a chord, em (flagPadFor): 3 px on a phone, and the keyline. */
export const TIGHT_PAD = 0.048;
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
const BESIDE_SIGN = 380; // Back, Pause and Menu are as narrow as they may be there while the sign has less than this
const PLAYED_IT = 200; // and in a row of their own while "I played it" has less than its mark and one line need
const SIGN_NAMES = 17; // the width, in sizes of its words, in which the sign names the keys it heard of nine chords in ten
const PLAYED_EM = 4.9; // "I played it" on one line, in sizes of its label
const PLAYED_MOST = 246; // what is held for it there: in a tall window a label larger than 37 px has a smaller mark beside it
const PLAYED_BY = 1.4; // it is by far the largest: at least so many times as wide as each of the others beside the sign
const SIDE_LEAST = 68; // Back, Pause and Menu beside the sign, while they give way for those names
const SIDE_WORDED = 150; // and where they carry their words
const MAX_CONTROL = 84; // the buttons of a row are never higher than this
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
const COUNT_LEAST = Math.ceil(0.75 * SINGLE_FLOOR * CAP_HEIGHT); // px a count-in takes to be nearly as tall as the name on a flag

// With sheet music every way to divide its room is weighed: the worth of the sheet, which is that of the bars in sight
// times that of their size, and what the keyboards add. The sheet pays for keyboards with flags, or with lit keys only,
// but neither with bars nor much with its size; larger notes than it likes and a third row pay for larger flags.
const SPACE_LIKED = 10; // px of a staff space on a phone or a tablet: staves as high as in print, or a little higher
const SPACE_LIKED_WIDE = 12; // and in a window from 1200 px, which stands farther away
export const BARS_WORTH = [0, 0.35, 0.8, 0.87, 0.93, 0.96, 0.98, 0.99, 1]; // by the number of bars in sight,
const BAR_WORTH = 0.002; // and for each one more
const SPACE_WORTH = [[0.5, 0], [0.9, 0.92], [1, 1], [1.25, 1.02]]; // by their size, as a share of the one that is liked
const FLAGS_WORTH = [0.11, 0.145]; // keyboards with flags, at the least height they can be read in and at the one they like
const LIT_WORTH = [0.06, 0.07]; // and without: the keys of the step are lit in them all the same
const PLAYED_WORTH = 0.08; // so much more at the height they like where they are played on
const SPARE_WORTH = 2e-5; // and for each px over it: what neither bars nor larger notes make use of
const PLACE_WORTH = 0.02; // the second row of the place line: on a narrow phone the name of the section goes with it
const SHARED_LOSS = 0.06; // one keyboard with flags for both hands, where there could be one for each
const SPACE_KEPT = 9; // px of a space no keyboard takes from the sheet but one that is played on, nor the second row of the place line
const PHONE_SIDE = 480; // a phone on its side is no higher than this
const FLAG_LEAST = 30; // the names on such flags (capitals of 22 px): rather than smaller ones there are none
const HIGH_STEP = 4; // px between two heights that are tried

// The words of the song stand in a band under the music, as many rows of them as it has room for: one after the other, or two beside
// each other where there is width instead of height.
const LYRIC_SIZE = 27; // px of their type on a phone; it grows with the window,
const LYRIC_SIZE_MOST = 40; // up to this
const LYRIC_ROW = 1.3; // height of a row, in sizes of its type,
const LYRIC_ROW_LEAST = 1.16; // and where every px is needed: accents and descenders just clear the edges
const LYRIC_AIR = 8; // px over and under the rows together,
const LYRIC_AIR_LEAST = 2; // and at the least
const LYRIC_COLUMN = 240; // px a row beside another has at the least: three or four words
const SPACE_LESS = 0.83; // the notes give up no more of their size for a second row of them than this leaves,
const SPACE_STEPS = [0.96, 0.92, 0.88, SPACE_LESS]; // and only so much of the size they like as keeps the bars on the sheet
const PLAYED_LEAST = 72; // and keys that are played on, where they are as high as this without the words, stay so
const WORTH_LEFT = 2 / 3; // of the worth of a sheet: where the words leave it less than this, the controls may stand elsewhere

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
 * @property {Rect} flags  the row the name flags stand in; its bottom edge is the top of the keys. Under a sheet of music
 *   it may be 0 px high: then the keys of the step are only lit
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
 *   step ahead always fits whole in `ahead` (view-data's buildDisplay takes it from here, and gives less before a chord
 *   whose names are wider than those of any in letters)
 */

/**
 * @typedef {object} ControlsLayout
 * @property {'row' | 'column'} direction
 * @property {Rect} back  the buttons, from the top left corner of the view like every rectangle
 * @property {Rect | null} pause  Pause, a button of its own beside the big one (in a column: over it), where the facts ask
 *   for it; null otherwise
 * @property {Rect} main  the big button while Pause stands beside it: "I played it"
 * @property {Rect} whole  the big button in every other state: the room of `pause` and `main` together, so that whoever
 *   has paused goes on with a tap on the same place. Without `pause` the same as `main`
 * @property {Rect} menu
 * @property {boolean} captions  whether Back, Pause and Menu have room for a word beside their mark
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
 * numbers; place, strip or score, lyrics, panels, sign and controls do not overlap and together cover the view.
 * @typedef {object} Layout
 * @property {number} width  the size it was made for (at least 320 each way)
 * @property {number} height
 * @property {number} margin  px kept free at the left and right edge of the content: the keyboards, the lettering of
 *   the place line and of the sign, the count-in and a row of controls all begin and end there
 * @property {'stack' | 'one'} arrangement  'stack': a keyboard for each hand, the right hand's above the left
 *   hand's; 'one': one keyboard for both hands, or, under a sheet of music, for the one that is practised
 * @property {'row' | 'side'} controlsAt  the controls in a row along the bottom, or in a column down the
 *   right-hand side (a phone on its side)
 * @property {'row' | 'beside'} signAt  the sign has a row of its own, or stands beside the controls in the
 *   bottom row
 * @property {{ hands: 'both' | 'right' | 'left', whiteRight: number, whiteLeft: number, whiteBoth: number,
 *   chordRight: number, chordLeft: number, alone: boolean, screenKeys: boolean, names: 'letters' | 'solfege',
 *   pause: boolean, score: 'names' | 'staff', lyrics?: true }} facts  the facts it was made for, with every one filled in; `score`
 *   is 'staff' only where there is a sheet, and `lyrics` is there only where there is a band for the words
 * @property {{ label: number, text: number, small: number }} type  font sizes: `label` for the condensed
 *   capitals (section, bar, state word, buttons), `text` for the message line and other running text read
 *   while playing, `small` for text that is read with the hands free (never used in the practice view)
 * @property {Rect & { rows: 1 | 2, row: number, label: number }} place  the place line. `rows` 2: the section
 *   and the song map above, the bar and the bar cells below, each `row` px high. `rows` 1: all of it on one
 *   line, the cells giving way where the width is short
 * @property {(Rect & StripLayout) | null} strip  null where the part is shown as sheet music
 * @property {(Rect & import('./score-layout.js').ScoreLayout) | null} score  the sheet, as score-layout.js scoreFor fills its
 *   rectangle; null where the strip is shown
 * @property {(Rect & { rows: 1 | 2, cols: 1 | 2, size: number, row: number }) | null} lyrics  the band for the words of the song,
 *   under the strip or the sheet: `rows` lines under one another or two beside each other (`cols`), every one `row` px high and set
 *   in type of `size` px (25 or more); what is left of its height is air. null where they are not asked for, and where not even
 *   one line has room
 * @property {Rect} hands  the area the panels share; 0 px high where there are none
 * @property {PanelLayout[]} panels  one ('one') or two ('stack': the right hand first); none where a sheet of music leaves
 *   no room for one that could be read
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
 *   tall as that or as one line of text needs. It may grow downwards over the strip, but not over a sheet of music
 * @property {Rect} count  the block a count-in is shown in, in the sign's place and between the margins: high
 *   enough for a numeral as tall as the name on a flag (of the Layout with the strip), or as near to that as the place
 *   allows. It covers nothing but the sign and the air over it
 * @property {{ dead: number }} slack  `dead`: the tallest stretch of the view, in px, that says nothing: it is empty, or
 *   it is what keys are longer by than seven times their width
 */

/**
 * The capital height the name flags of a practised hand are guaranteed in a window of this size, in px:
 * 40 on any phone from 360 x 560 upright and from 640 x 340 on its side, and wherever a window is larger
 * than those (for a chord of up to four keys in a hand; a key that stands alone gets 44 or more). In smaller
 * windows the guarantee is only that no name is set under 25 px (capitals of 18). In syllables, whose widths differ more,
 * a chord with four of the widest names (Sol♯ Do♯ Re♯ Sol♯) has 37 px at the least in windows under 385 px wide: there it
 * has given up all the air it can spare (flagPadFor).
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

// How many of the first `count` rows of the strip each lane gets.
function rowsWith(order, count) {
  const R = order.slice(0, count).filter((lane) => lane === 'R').length;
  return { R, L: count - R };
}

// The inside of the strip for the height it was given.
function stripFor(stripW, stripH, facts, scale) {
  const { order } = laneWants(facts);
  const rail = scale.rail;
  const room = stripH - rail - 4;
  const tag = scale.tag;
  const cap = nameCapFor(stripW, tag);
  // The largest names at which the lanes hold that many rows between them; 0 when not even the smallest do.
  const largest = (count) => {
    const { R, L } = rowsWith(order, count);
    let size = cap;
    while (size >= MIN_TEXT && laneNeed(R, STRIP_ROW * size) + laneNeed(L, STRIP_ROW * size) > room) size -= 1;
    return size >= MIN_TEXT ? size : 0;
  };
  // A row for every key of the largest chords, if the names can be read then: rows are given up, the last ones first,
  // until the names have a good size, but never more of them than that takes.
  let count = order.length;
  while (count > 1 && (!largest(count) || (count > ROWS_ENOUGH[facts.hands] && largest(count) < Math.min(NAME_GOOD, cap)))) count -= 1;
  const rows = rowsWith(order, count);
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

// The place line on one row.
function placeItem(label) {
  const row = Math.round(label * 1.25);
  return item('place', label + 2, label + 6, row, row + 6);
}

// The column of rows for one way of arranging the screen: which rows there are and what each can take.
function columnFor(W, H, facts, scale, controlsAt, boards, hands = boards === 2 ? ['R', 'L'] : ['B']) {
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
  const isContext = (hand) => stack && facts.hands !== 'both' && (facts.hands === 'right') !== (hand === 'R');

  const items = [placeItem(label)];
  const placeRow = items[0].ideal;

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
    controlsAt, boards, side, contentW, margin, bandW, keysX, keysW, keyW, whiteFor, isContext, signAt, signLines, hands, items, needs,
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
  const chord = BOTH_CHORD[facts.names];
  const wide = (column) =>
    column && H < UPRIGHT * W && column.keysW / column.whiteFor('B') >= ONE_KEYBOARD_KEY_WIDTH
    && chordFit(column.keysW, chord) >= CHORD_FLOOR;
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
    names: facts?.names === 'solfege' ? 'solfege' : 'letters',
    pause: Boolean(facts?.pause),
    score: 'names', // withSheet says otherwise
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
 * With a sheet of music (`score`, `staff` and `scoreFor` below) the place line, the sign, the controls, the pages and the
 * menu stay as they are, but that the place line may be one row where it has two; the sheet, and the keyboards for which it
 * leaves room, share what the strip and the keyboards had. Two bars are in sight at the least, in notes as large as they are
 * read at arm's length, as far as the window has room for that; keyboards are there where the names on their flags have 30 px,
 * or without flags where the keys that are lit can be told; and where they are played on they are always there. One hand alone
 * on a phone on its side has a second line of its notes before it has a keyboard. Where not even one bar can be read it is the
 * Layout with the strip.
 *
 * With the words of the song (`lyrics`) there is a band for them in every window from 360 x 640 upright and from 640 x 320 on its
 * side (under a sheet from 640 x 340), with one line at the least. In a smaller window there is none where it would leave a sheet one
 * bar, in smaller notes, of several. The arrangement, the width of the keys and every promise above stay; the sheet has smaller notes
 * sooner than fewer bars. The controls stand in their other place only where there is no band else, or on a phone on its side where
 * the notes of a sheet would be too small. A second line is there where it takes no row of names from the strip and no bar from the
 * sheet; beside the first one it takes no more height than that alone. Without the fact no number is another than it was before there
 * were words.
 *
 * @param {number} width  of the view, CSS px
 * @param {number} height
 * @param {{ hands?: 'both' | 'right' | 'left', whiteRight?: number, whiteLeft?: number, whiteBoth?: number,
 *   chordRight?: number, chordLeft?: number, alone?: boolean, screenKeys?: boolean, names?: 'letters' | 'solfege',
 *   pause?: boolean, score?: 'names' | 'staff', staff?: object | null, scoreFor?: Function, chordNames?: boolean,
 *   lyrics?: boolean }} [facts]
 *   what the layout must know about the music and the settings, all of it optional
 *   (view-data's chartFacts gives the first seven). `hands`: which hands are practised ('both').
 *   `whiteRight`, `whiteLeft`, `whiteBoth`: how many white keys a keyboard needs to show the right hand, the left
 *   hand, or both, in the section that needs most (18, 20, 36). `chordRight`,
 *   `chordLeft`: the most keys each hand strikes at once (4 and 3), which is how many names the lanes of the
 *   strip stack. `alone`: the other hand has not one note in the song, so it gets no keyboard and no names.
 *   `screenKeys`: the keyboards are played on (input 'keys'), so the keys are made taller. `names`: what the notes are
 *   called ('letters'); Do Re Mi is wider. `pause`: Pause stands beside the big button (false; in Follow it does).
 *   `score`: 'staff' to have the part as sheet music ('names'); that takes two things of score-layout.js: `staff`, what
 *   scoreFacts says of the chart, and `scoreFor` itself, which says how a sheet fills a rectangle. `chordNames`: whether
 *   the sheet has the names of the chords over it (false). `lyrics`: whether the words of the song are to stand under the
 *   music (false).
 * @returns {Layout}
 */
export function layoutFor(width, height, facts = {}) {
  const W = sizeOf(width);
  const H = sizeOf(height);
  const sheet = facts?.score === 'staff' ? withSheet(W, H, facts) : null;
  if (sheet) return sheet;
  const known = knownFacts(facts);
  const scale = scaleFor(W, H);
  const column = columnThatFits(W, H, known, scale);
  const layout = arranged(W, H, known, scale, column);
  if (!facts?.lyrics) return layout;
  // Another arrangement than without the words only where they have no room else, and a key that stands alone on a flag no larger than
  // those of a chord only where no arrangement has any.
  const others = candidates(W, H, known, scale).filter((option) => option.needs <= H);
  for (const lowest of [SINGLE_FLOOR, CHORD_FLOOR]) {
    for (const option of [column, ...others]) {
      const withWords = withLyrics(W, H, known, scale, option, lowest);
      if (withWords) return withWords;
    }
  }
  return layout;
}

// The arrangement a window gets for the part in the strip.
function columnThatFits(W, H, known, scale) {
  const tried = candidates(W, H, known, scale);
  const fitting = tried.filter((option) => option.needs <= H);
  // No arrangement holds every floor (a window smaller than any phone): the one that misses by the least.
  if (!fitting.length) return tried.reduce((best, option) => (option.needs < best.needs ? option : best));
  // The first in the order of preference that fills the window; an arrangement that would leave a band of
  // the window empty (one keyboard in a tall window, say) gives way to the next.
  let best = null;
  let least = Infinity;
  for (const option of fitting) {
    const { dead } = arranged(W, H, known, scale, option).slack;
    if (dead <= H / 12) return option;
    if (dead < least) [best, least] = [option, dead];
  }
  return best;
}

// ---- with the words of the song

// How the words can stand in a band that is so wide, the best way first. In a low window two lines beside each other come before two
// under one another, and one line alone is always the last.
function lyricWays({ contentW, margin }, H) {
  const ways = [{ rows: 2, cols: 1 }, { rows: 1, cols: 1 }];
  if ((contentW - 2 * margin) / 2 >= LYRIC_COLUMN) ways.splice(H <= PHONE_SIDE ? 0 : 1, 0, { rows: 1, cols: 2 });
  return ways;
}

const lyricSize = ({ u }) => clamp(Math.round(LYRIC_SIZE * u ** 0.45), MIN_TEXT, LYRIC_SIZE_MOST);

// The height of a band with so many lines of words that are liked at this size: the one it likes, and the least.
const bandOf = (rows, size) => ({
  liked: rows * Math.round(LYRIC_ROW * size) + LYRIC_AIR,
  least: rows * Math.ceil(LYRIC_ROW_LEAST * MIN_TEXT) + LYRIC_AIR_LEAST,
});

// What stands in a band of this height.
function lyricsIn(height, { rows, cols }, liked) {
  const row = Math.min(Math.round(LYRIC_ROW * liked), Math.floor((height - LYRIC_AIR_LEAST) / rows));
  return { rows, cols, size: clamp(Math.floor(row / LYRIC_ROW_LEAST), MIN_TEXT, liked), row };
}

// A row of the column by what it is and whose: 'keysR' is 'keys' of 'R'. The rows that both hands have must stay alike.
const kindOf = (key) => key.split(/(?=[RLB]$)/);

// Whole heights that add up to `total` or to a few px less, for rows that all go down together: `steps` has for each of them the height
// it begins with and those it comes to one after the other, and none goes on before all have come as far. null where the last step is
// still too high.
function lowered(items, steps, total) {
  const at = (k) => steps.map((heights) => heights[k]);
  const sum = (heights) => heights.reduce((all, height) => all + height, 0);
  const k = steps[0].findIndex((height, i) => sum(at(i)) <= total);
  if (k < 0) return null;
  const [low, high] = [at(k), at(Math.max(0, k - 1))];
  const part = k > 0 ? (total - sum(low)) / (sum(high) - sum(low)) : 0;
  const heights = low.map((height, i) => Math.floor(height + (high[i] - height) * part + 1e-9));
  for (const kind of new Set(items.map(({ key }) => kindOf(key)[0]))) {
    const alike = items.map((it, i) => i).filter((i) => kindOf(items[i].key)[0] === kind && heights[i] < high[i]);
    if (sum(heights) + alike.length <= total) alike.forEach((i) => { heights[i] += 1; });
  }
  return heights;
}

// The Layout with the strip once more, with a band for the words under it; null where there is no room for one. The other rows of the
// screen pay for it, those first that have something to spare (`stepsOf`), after what can go as a whole (`kept`). `lowest` is the size
// of name the row of flags keeps room for.
function withLyrics(W, H, known, scale, column, lowest) {
  const { strip } = arranged(W, H, known, scale, column);
  const under = column.items.findIndex(({ key }) => key === 'strip') + 1;
  const items = [...column.items.slice(0, under), fixed('lyrics', 0), ...column.items.slice(under)];
  const before = share(items, H);
  const size = lyricSize(scale);

  // What is there or not: the locators go first, then the second row of the place line. Names in the strip go for the only line of
  // words, not for a second one.
  const names = strip.laneR.rows + strip.laneL.rows;
  const kept = [{ names, places: column.placeRows, locators: true }];
  const without = (less) => kept.push({ ...kept[kept.length - 1], ...less });
  without({ locators: false });
  if (column.placeRows === 2) without({ places: 1 });
  const cheap = kept.length;
  for (let count = names - 1; count >= (known.hands === 'both' ? 3 : 2); count--) without({ names: count });

  const { order } = laneWants(known);
  const stripWith = (count, name) => {
    const { R, L } = rowsWith(order, count);
    return strip.rail + 4 + laneNeed(R, STRIP_ROW * name) + laneNeed(L, STRIP_ROW * name);
  };
  const keysEnough = known.screenKeys ? Math.max(72, 3 * column.keyW) : clamp(36 + 0.8 * column.keyW, 44, 76);
  // The height a row has without the words, and how far it goes down for them. At the steps: air goes, and what is more than it
  // likes; keys come down to what is enough; flags to what they like; names in the strip to 25 px; then everything, the band as
  // well, to the least at which each promise holds, and at last, but for flags and names, to the least there is.
  const stepsOf = (it, height, keeps, band) => {
    const [kind, hand] = kindOf(it.key);
    const level = (one) => Array(7).fill(one);
    if (kind === 'lyrics') return [...level(band.liked).slice(2), band.least, band.least];
    if (kind === 'locator') return level(keeps.locators ? height : 0);
    if (kind === 'flags' && column.isContext(hand)) return level(height);
    if (kind === 'flags') return [height, height, height, it.ideal, it.ideal, it.min, flagRow(lowest)];
    // (The sign goes with them: a count-in about as high as the name on a flag stands in its place.)
    if (kind === 'sign') return [height, height, height, it.ideal, it.ideal, it.min, Math.max(it.hard, COUNT_LEAST)];
    if (kind === 'keys') return [height, it.ideal, keysEnough, keysEnough, keysEnough, it.min, it.hard];
    if (kind === 'strip') {
      if (keeps.names < names) return [height, ...level(stripWith(keeps.names, MIN_TEXT)).slice(1)];
      // A strip with more rows than are enough would give one up before its names get smaller than this (stripFor).
      const least = names > ROWS_ENOUGH[known.hands] ? Math.min(strip.name, NAME_GOOD) : MIN_TEXT;
      const [close, small] = [stripWith(names, strip.name), stripWith(names, least)];
      return [height, close, close, close, small, small, small];
    }
    const oneRow = kind === 'place' && keeps.places < column.placeRows;
    const { ideal, min, hard } = oneRow ? placeItem(scale.label) : it;
    return [oneRow ? ideal : height, ideal, ideal, ideal, ideal, min, hard];
  };

  const ways = lyricWays(column, H);
  const attempts = [
    ...ways.flatMap((way) => kept.slice(0, cheap).map((keeps) => ({ way, keeps, deepest: 5 }))),
    ...ways.filter(({ rows }) => rows === 1).flatMap((way) => kept.map((keeps) => ({ way, keeps, deepest: 6 }))),
  ];
  for (const { way, keeps, deepest } of attempts) {
    const band = bandOf(way.rows, size);
    // A height that is less than the one of the next step is not raised by it.
    const steps = items.map((it, i) => stepsOf(it, before[i], keeps, band).slice(0, deepest + 1)
      .map((height, k, all) => Math.min(...all.slice(0, k + 1))));
    const heights = lowered(items, steps, H);
    if (!heights) continue;
    heights[under - 1] += H - heights.reduce((all, height) => all + height, 0);
    return arranged(W, H, { ...known, lyrics: true }, scale, {
      ...column,
      items: items.map((it, i) => fixed(it.key, heights[i])),
      placeRows: keeps.places,
      lyrics: lyricsIn(heights[under], way, size),
    });
  }
  return null;
}

// ---- with sheet music

const fixed = (key, h) => item(key, h, h, h, h);

// A value read off a line through points; it is level before the first and behind the last.
function along(points, x) {
  let i = 1;
  while (i < points.length - 1 && x > points[i][0]) i += 1;
  const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
  return y0 + (y1 - y0) * clamp((x - x0) / (x1 - x0 || 1), 0, 1);
}

// The keyboards that can stand under a sheet, each with flags and without. Where the Layout with the strip has one keyboard
// with keys of a good width it is that one; else one for each hand, or one with narrower keys, which takes half the height;
// and for a hand that is practised alone only its own. `least`: the height under which they cannot be read; `located`: from
// where there is room for a locator; `most`: over which they say nothing more; `worth`: what they are worth, by their height.
function boardsUnder(W, H, known, scale, names) {
  const { screenKeys } = known;
  const column = (boards, hands) => columnFor(W, H, known, scale, names.controlsAt, boards, hands);
  const whole = column(1);
  const wide = whole.keyW >= ONE_KEYBOARD_KEY_WIDTH;
  const single = names.arrangement === 'one';
  let columns = [whole];
  if (!known.alone && !(single && (wide || screenKeys))) {
    if (known.hands !== 'both') columns = [column(1, [known.hands === 'right' ? 'R' : 'L'])];
    else if (screenKeys || !(single || whole.whiteFor('B') >= known.whiteBoth)) columns = [column(2)];
    else columns = [column(2), whole];
  }
  // Keys that are played on are as high as they are without the sheet, if their width asks for that much.
  const played = names.panels.find((panel) => !panel.context).keys.h;
  const name = clamp(0.066 * H, 45, 66); // the size that is liked on a flag
  const locator = clamp(Math.round(14 * scale.u), 14, 24);
  return columns.flatMap((one) => [true, false].map((flags) => {
    const { hands, keyW } = one;
    const flagRows = flags ? [flagRow(screenKeys ? SINGLE_FLOOR : FLAG_LEAST), flagRow(name), flagRow(1.35 * name)] : [0, 0, 0];
    const leastKeys = screenKeys ? 48 : flags ? clamp(1.2 * keyW, 32, 60) : 40;
    const likedKeys = screenKeys ? Math.min(played, Math.max(72, 4.2 * keyW)) : clamp(36 + 0.8 * keyW, 44, 76);
    const mostKeys = clamp(3.5 * keyW, likedKeys, Math.max(likedKeys, 0.2 * H));
    const rows = hands.flatMap((hand) => [
      item(`flags${hand}`, 0, ...flagRows),
      item(`keys${hand}`, 0, leastKeys, likedKeys, mostKeys, 1),
      item(`lamps${hand}`, 0, 6, screenKeys ? 6 : scale.lamp, scale.lamp),
      item(`locator${hand}`, 0, 0, 0, 0),
      item(`gap${hand}`, 0, 2, screenKeys ? 2 : 6, 8),
    ]);
    const sum = (field) => rows.reduce((all, row) => all + row[field], 0);
    const [least, liked] = [sum('min'), sum('ideal')];
    const most = sum('max') + hands.length * (locator + Math.max(0, LONG_KEYS * keyW - mostKeys));
    const loss = flags && one === whole && columns.length > 1 ? SHARED_LOSS : 0;
    const [low, high] = (flags ? FLAGS_WORTH : LIT_WORTH).map((worth) => worth - loss);
    const good = high + (screenKeys ? PLAYED_WORTH : 0);
    return {
      column: one, flags, rows, least, located: liked + hands.length * (locator + 8), most, locator,
      worth: [[least, low], [liked, good], [most, good + (most - liked) * SPARE_WORTH]],
    };
  }));
}

// The Layout with a sheet of music where the strip would be; null where there is none, or no room to read one.
function withSheet(W, H, facts) {
  if (!facts.staff || typeof facts.scoreFor !== 'function') return null;
  const known = knownFacts(facts);
  const scale = scaleFor(W, H);
  const sheetIn = (option) => sheetUnder(W, H, facts, arranged(W, H, known, scale, option));
  const column = columnThatFits(W, H, known, scale);
  const usual = sheetIn(column);
  if (!usual) return null;
  const lines = linesIn(usual);
  if (!facts.lyrics || (lines && !(usual.dear && isOnItsSide(W, H)))) return usual.layout;
  // Another arrangement than without the words only where they have no room else; or where they cost the notes of a phone on its side
  // too much: then with the controls in the other place, if the sheet is worth more so and no line of words goes.
  const others = candidates(W, H, known, scale)
    .filter(({ needs, hands }) => needs <= H && (!lines || hands.length === column.hands.length))
    .map(sheetIn);
  const sung = [usual, ...others].filter((one) => one && linesIn(one) >= Math.max(1, lines));
  return (sung.length ? worthiest(sung) : usual).layout;
}

const isOnItsSide = (W, H) => W > H && H <= PHONE_SIDE;
const isPhoneOrMore = (W, H) => (W >= 360 && H >= 640) || (W >= 640 && H >= 340);
const linesIn = ({ layout: { lyrics } }) => (lyrics ? lyrics.rows * lyrics.cols : 0);
const worthiest = (all) => all.reduce((best, one) => (one.worth > best.worth ? one : best));

// The sheet in the Layout with the strip that `names` is: the Layout with it, what it is worth, and whether the words are too `dear`
// there. The place line, the sign and the controls stay what they are without a sheet, only that the place line may give up its
// second row. Null where there is no room to read one.
function sheetUnder(W, H, { staff, scoreFor, ...facts }, names) {
  const { place, sign, controls } = names;
  const known = { ...names.facts, score: 'staff' };
  const scale = scaleFor(W, H);
  const options = { like: W >= 1200 && H > PHONE_SIDE ? SPACE_LIKED_WIDE : SPACE_LIKED, chordNames: Boolean(facts.chordNames) };
  const sheets = new Map(); // height and liked size -> the sheet in it, or null: the same heights come up with every kind of keyboard
  const sheetOf = (high, like) => {
    const key = `${high} ${like}`;
    if (!sheets.has(key)) sheets.set(key, scoreFor(place.w, high, staff, { ...options, like }));
    return sheets.get(key);
  };
  const barsIn = (score) => (score ? score.rows * score.cols : 0);
  // Where so many `bars` are to stand in it, and the size that is liked leaves room for fewer, that size gives way, no more than it must.
  const sheetIn = (high, bars) => {
    const sheet = sheetOf(high, options.like);
    if (!sheet || barsIn(sheet) >= bars) return sheet;
    const smaller = SPACE_STEPS.map((part) => sheetOf(high, part * options.like));
    return smaller.find((one) => barsIn(one) >= bars) || sheet;
  };
  const barsWorth = (bars) => BARS_WORTH[Math.min(bars, BARS_WORTH.length - 1)] + Math.max(0, bars - BARS_WORTH.length + 1) * BAR_WORTH;

  const lines = place.rows === 2 ? [place.h, place.row] : [place.h];
  const boards = boardsUnder(W, H, known, scale, names);
  // Every way to divide the height that a band for the words of `band` px leaves. So many `bars` are not given up lightly.
  const divisions = (band = 0, bars = 0) => {
    const tried = [];
    const largest = sheetIn(sign.y - band - lines[lines.length - 1], bars);
    if (!largest) return tried;
    // Weighs one division of the height; false where it leaves too little for a sheet, as every lower one does.
    const weigh = (line, high, board) => {
      const score = sheetIn(high, bars);
      if (!score) return false;
      const kept = score.space >= Math.min(SPACE_KEPT, largest.space) && barsIn(score) >= Math.min(2, barsIn(largest));
      if (!kept && !known.screenKeys && (board || line !== lines[lines.length - 1])) return true;
      const room = sign.y - band - line - high; // for the keyboards
      const worth = barsWorth(barsIn(score)) * along(SPACE_WORTH, score.space / options.like)
        + (line === place.h ? PLACE_WORTH : 0) + (board ? along(board.worth, room) : 0);
      tried.push({ worth, line, high, score, board, band, room });
      return true;
    };
    for (const line of lines) {
      const room = sign.y - band - line;
      if (!known.screenKeys) weigh(line, room, null);
      for (const board of boards) {
        let high = Math.floor((room - board.least) / HIGH_STEP) * HIGH_STEP;
        while (high > 0 && weigh(line, high, board)) high -= HIGH_STEP;
      }
    }
    return tried;
  };
  const bestOf = (tried) => {
    const best = worthiest(tried);
    // One hand alone on a phone on its side has one line of its notes over a keyboard with flags, or two lines without. Where the
    // second line is a whole one it wins, over the flags and over the keyboard: it is as much again to read ahead.
    if (known.hands !== 'both' && !known.screenKeys && isOnItsSide(W, H) && best.score.rows === 1) {
      const two = tried.filter((one) => one.score.rows === 2 && one.score.cols >= best.score.cols && one.score.space >= SPACE_KEPT);
      if (two.length) return worthiest(two);
    }
    return best;
  };

  // The rows of the keyboards in so much room: the locators are there where that is enough for them as well.
  const rowsIn = (board, room) => (
    room < board.located ? board.rows : board.rows.map((row) => (row.key.startsWith('locator') ? fixed(row.key, board.locator) : row))
  );

  // The best way with a band for the words. A second line of them is there wherever that takes no bar from the sheet: the keyboards
  // stay what they are if they can, else they are others, most often the same without flags, else they go. One line is there at any
  // price from the size of a phone up; in a smaller window there is none rather than one bar, in smaller notes, of the several there
  // were: nobody reads ahead in that. Where the keyboards go for it and leave more than the notes can use, the words have that.
  const withWords = (plain) => {
    const size = lyricSize(scale);
    const bars = barsIn(plain.score);
    const smallest = SPACE_LESS * Math.min(plain.score.space, options.like);
    const keysIn = ({ board, room }) => (board ? share(rowsIn(board, room), room)[1] : 0);
    const played = known.screenKeys ? Math.min(PLAYED_LEAST, keysIn(plain)) : 0;
    const isLike = ({ board }) => board?.column === plain.board?.column && board?.flags === plain.board?.flags;
    // No height is left over that the words could have.
    const isFull = ({ score, board, room }) => score.gap <= Math.max(plain.score.gap, H / 40) && (!board || room <= board.most + H / 40);
    const isRead = (one) => one.score.space >= smallest && isFull(one) && (!played || keysIn(one) >= played);
    const isWhole = (one) => barsIn(one.score) >= bars && isRead(one);
    const whole = [isLike, ({ board }) => board && plain.board, ({ board }) => !board].map((is) => (one) => is(one) && isWhole(one));
    const less = (one) => isLike(one) && one.score.rows >= plain.score.rows && isRead(one);
    const roomy = ({ score, board }) => !board && barsIn(score) >= bars && score.space >= plain.score.space;
    const isFair = ({ score }) => isPhoneOrMore(W, H) || barsIn(score) >= Math.min(2, bars) || score.space >= plain.score.space;

    const ways = lyricWays(boards[0].column, H);
    const low = ways.filter(({ rows }) => rows === 1);
    const high = ways.filter(({ rows }) => rows === 2);
    const isTight = plain.score.space < SPACE_KEPT; // every px is for the notes then
    const attempts = [
      ...whole.flatMap((isEnough) => ways.slice(0, -1).map((way) => ({ way, isEnough, isTight }))),
      ...whole.map((isEnough) => ({ way: ways[ways.length - 1], isEnough, isTight })),
      ...low.map((way) => ({ way, isEnough: less, isTight })),
      ...[...high, ...low].map((way) => ({ way, isEnough: roomy, isTight: false })),
      ...low.map((way) => ({ way, isEnough: () => true, isTight: true })),
    ];
    const divided = new Map(); // the same heights come up again
    for (const { way, isEnough, isTight: tight } of attempts) {
      const { liked, least } = bandOf(way.rows, size);
      for (let band = tight ? least : liked; band > least - HIGH_STEP; band -= HIGH_STEP) {
        const height = Math.max(band, least);
        if (!divided.has(height)) divided.set(height, divisions(height, bars));
        const enough = divided.get(height).filter((one) => isFair(one) && isEnough(one));
        if (enough.length) return { ...bestOf(enough), lyrics: lyricsIn(height, way, size) };
      }
    }
    return null;
  };

  const without = divisions();
  if (!without.length) return null;
  const plain = bestOf(without);
  const best = (facts.lyrics && withWords(plain)) || plain;
  const { worth, line, high, score, board, band, room, lyrics = null } = best;
  const rows = board ? rowsIn(board, room) : [];
  const heights = share(rows, room);
  const items = [fixed('place', line), fixed('sheet', high), fixed('lyrics', band), ...rows.map((row, i) => fixed(row.key, heights[i]))];
  items.push(fixed(names.signAt === 'beside' ? 'bottom' : 'sign', sign.h));
  if (names.signAt === 'row' && names.controlsAt === 'row') items.push(fixed('controls', controls.h));
  const { column } = board || boards[0];
  const layout = arranged(W, H, lyrics ? { ...known, lyrics: true } : known, scale, {
    ...column, items, hands: board ? column.hands : [], placeRows: line === place.h ? place.rows : 1, lyrics,
    music: { score, numeral: names.flag.single },
  });
  return { layout, worth, dear: worth < WORTH_LEFT * plain.worth };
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

  // ---- the strip, or the sheet of music in its place
  const { music = null } = column;
  const { slackR, slackL, ...stripFields } = music ? { slackR: 0, slackL: 0 } : stripFor(contentW, sized.strip, known, scale);
  const strip = music ? null : { ...rect(0, top.strip, contentW, sized.strip), ...stripFields };
  const score = music ? { ...music.score, ...rect(0, top.sheet, contentW, sized.sheet) } : null;
  const lyrics = column.lyrics ? { ...rect(0, top.lyrics, contentW, sized.lyrics), ...column.lyrics } : null;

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
  const lastPanel = panels[panels.length - 1] || null;
  const last = lyrics || score || strip; // of what is over the keyboards
  const handsY = last.y + last.h;
  const hands = rect(0, handsY, contentW, lastPanel ? lastPanel.rect.y + lastPanel.rect.h - handsY : 0);

  const practised = panels.filter((panel) => !panel.context);
  const row = practised.length ? Math.min(...practised.map((panel) => panel.flags.h)) : 0;
  const single = Math.max(MIN_TEXT, flagSizeIn(row));
  const widest = (column.hands[0] !== 'B' || known.alone ? HAND_CHORD : BOTH_CHORD)[known.names];
  const chord = clamp(chordFit(column.keysW, widest), MIN_TEXT, single);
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
    const button = clamp(h - 16, MIN_CONTROL, MAX_CONTROL);
    const by = top.bottom + Math.floor((h - button) / 2);
    const captions = contentW >= 1200;
    let sideButton = captions ? Math.round(button * 2.1) : button;
    let mainW = clamp(Math.round(contentW * 0.24), 240, 340);
    let gap = 24;
    // Pause takes its room from the sign and from the other buttons. While the sign has less than it takes to name the keys
    // it heard of a chord (after a strike it is not sure of), the buttons are no wider than their marks and words must have.
    // "I played it" gives way first: it has the most to spare, and stays the largest.
    if (known.pause) {
      gap = 20;
      const apart = 24 + 2 * gap + margin;
      const [narrow, wide] = captions ? [SIDE_WORDED, Math.max(SIDE_WORDED, Math.round(button * 1.9))] : [SIDE_LEAST, button];
      const shared = contentW - apart - Math.round(SIGN_NAMES * scale.label);
      const played = clamp(Math.ceil(PLAYED_EM * scale.label) + 64, PLAYED_BY * narrow, PLAYED_MOST);
      mainW = clamp(shared - 3 * wide, played, Math.max(played, clamp(Math.round(contentW * 0.22), 240, 320)));
      const least = captions ? narrow : clamp(Math.floor((contentW - apart - mainW - BESIDE_SIGN) / 3), MIN_CONTROL, narrow);
      sideButton = clamp(Math.floor((shared - mainW) / 3), least, Math.min(wide, Math.floor(mainW / PLAYED_BY)));
    }
    const menuX = contentW - margin - sideButton;
    const mainX = menuX - 12 - mainW;
    const wholeX = known.pause ? mainX - gap - sideButton : mainX;
    const backX = wholeX - gap - sideButton;
    controls = {
      ...rect(backX - 12, top.bottom, contentW - backX + 12, h),
      direction: 'row',
      back: rect(backX, by, sideButton, button),
      pause: known.pause ? rect(wholeX, by, sideButton, button) : null,
      main: rect(mainX, by, mainW, button),
      whole: rect(wholeX, by, menuX - 12 - wholeX, button),
      menu: rect(menuX, by, sideButton, button),
      captions,
      label: scale.label,
    };
    sign = { ...rect(0, top.bottom, backX - 12, h), lines: 2, label: scale.label, text: scale.text };
  } else {
    sign = { ...rect(0, top.sign, contentW, sized.sign), lines: column.signLines, label: scale.label, text: scale.text };
    if (column.controlsAt === 'row') {
      const h = sized.controls;
      const button = clamp(h - 12, MIN_CONTROL, MAX_CONTROL);
      const by = top.controls + Math.floor((h - button) / 2);
      // Back keeps well clear of the main button: a thumb that misses "I played it" must not go back a bar. Pause stands
      // between the two and keeps as clear of both: neither may be struck for it. On a phone the three small buttons are
      // no wider than they must be, "I played it" gets what that leaves.
      const gap = known.pause ? clamp(Math.round(contentW * 0.04), 12, 24) : Math.max(16, Math.round(contentW * 0.05));
      const spare = Math.floor((contentW - 2 * margin - 2 * gap - 10 - PLAYED_IT) / 3);
      const small = known.pause ? clamp(spare, MIN_CONTROL, button) : button;
      const wholeX = margin + small + gap;
      const mainX = known.pause ? wholeX + small + gap : wholeX;
      const menuX = contentW - margin - small;
      controls = {
        ...rect(0, top.controls, contentW, h),
        direction: 'row',
        back: rect(margin, by, small, button),
        pause: known.pause ? rect(wholeX, by, small, button) : null,
        main: rect(mainX, by, menuX - 10 - mainX, button),
        whole: rect(wholeX, by, menuX - 10 - wholeX, button),
        menu: rect(menuX, by, small, button),
        captions: false,
        label: scale.label,
      };
    } else {
      // From the top: Back, Menu, Pause, the big button. Menu has this place in every mode, so that it is found without
      // looking; Pause and the big button lie at the foot, next to each other, since they take turns in `whole`.
      const inner = side - 16;
      const button = known.pause ? clamp(Math.floor((H - 52) / 5), MIN_CONTROL, 76) : clamp(Math.floor((H - 46) / 3.4), MIN_CONTROL, 76);
      const wholeY = 8 + 2 * button + 8 + 14;
      const mainY = known.pause ? wholeY + button + 14 : wholeY;
      controls = {
        ...rect(contentW, 0, side, H),
        direction: 'column',
        back: rect(contentW + 8, 8, inner, button),
        menu: rect(contentW + 8, 8 + button + 8, inner, button),
        pause: known.pause ? rect(contentW + 8, wholeY, inner, button) : null,
        main: rect(contentW + 8, mainY, inner, H - 8 - mainY),
        whole: rect(contentW + 8, wholeY, inner, H - 8 - wholeY),
        captions: false,
        label: Math.min(scale.label, 30),
      };
    }
  }

  controls.replay = replaySeats(controls);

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
  const over = lastPanel ? lastPanel.band || lastPanel.locator || lastPanel.lamps : last;
  const gap = sign.lines === 1 ? 0 : COUNT_GAP;
  const countEnd = sign.y + sign.h - gap;
  const numeral = Math.ceil((music ? music.numeral : single) * CAP_HEIGHT);
  const countTop = Math.max(over.y + over.h + gap, countEnd - numeral - 2 * COUNT_AIR);
  const count = rect(sign.x + margin, countTop, sign.w - 2 * margin, countEnd - countTop);

  // Where nothing is drawn: the part of a flags row above its tallest flag, and the room in the lanes of the
  // strip that no stack of names reaches (names stand in the middle of a lane, so half of it lies between them), or
  // between the rows of a sheet. Keys drawn out to fill a tall window are no better.
  const flagSlack = Math.max(0, ...practised.map((panel) => panel.flags.h - flagRow(single)));
  const laneSlack = Math.ceil(Math.max(0, slackR) / 2 + Math.max(0, slackL) / 2);
  const keySlack = Math.max(0, ...panels.map((panel) => panel.keys.h - LONG_KEYS * panel.keyW));
  const slack = { dead: Math.max(flagSlack, laneSlack, keySlack, score ? score.gap : 0, H - y) };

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
    score,
    lyrics,
    hands,
    panels,
    flag,
    keyboard: { lamp: lastPanel ? lastPanel.lamps.h : scale.lamp },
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
 * The air at each side of the names on the flags of one row, as a share of their size: FLAG.padX. In syllables a chord may
 * be too wide for that: with three sharps among its four names it would have to be set smaller than flagFloorFor says on
 * the narrowest phones. Its flags give up air before size, no more than it takes.
 * @param {Layout} layout
 * @param {PanelLayout} panel  the panel whose flags row they stand in
 * @param {string[]} names  the names on the flags, as view-data spells them
 * @returns {number} em
 */
export function flagPadFor(layout, panel, names) {
  if (layout.facts.names !== 'solfege' || names.length <= 1) return FLAG.padX;
  const { em, px } = chordOf(names, 0);
  // Under a sheet of music the flags may be smaller than that floor. (Sizes are cut to a tenth of a px.)
  const least = Math.min(flagFloorFor(layout.width, layout.height) / CAP_HEIGHT, layout.flag.chord) + 0.1;
  return clamp(((panel.flags.w - px) / least - em) / (2 * names.length), TIGHT_PAD, FLAG.padX);
}

/**
 * The size to set the flags of one row at, so that the part that draws them and the layout agree: `single`
 * for one name, `chord` for several, and less than that (never under `flag.min`) for a chord with more or
 * wider names than the layout was sized for, so that the row still holds them side by side (with the air flagPadFor
 * gives them).
 * @param {Layout} layout
 * @param {PanelLayout} panel  the panel whose flags row they stand in
 * @param {string[]} names  the names on the flags, as view-data spells them ('Bb', 'F#'; 'Sib', 'Fa#')
 * @returns {number} size of the drawn names, px
 */
export function flagSizeFor(layout, panel, names) {
  if (names.length <= 1) return layout.flag.single;
  return clamp(chordFit(panel.flags.w, chordOf(names, flagPadFor(layout, panel, names))), layout.flag.min, layout.flag.chord);
}

// The space between two things in the menu, px, in windows `under` so many px high, and 8 in all others: as much as leaves in
// sight, where the menu opens, both rows that say how the notes are shown and, from 900 px on, the tempo.
const MENU_AIR = [{ under: 560, air: 1 }, { under: 690, air: 2 }, { under: 900, air: 4 }, { under: 980, air: 2 }, { under: 1080, air: 4 }];

/**
 * The custom properties the view sets on its root element from a Layout: the sizes the style sheets of the
 * parts read, all lengths in px. A size that only a script needs is not here: it is read from the Layout.
 *
 * `--label`, `--text`, `--small` (type sizes) · where there is a strip `--strip-name`, `--strip-row`, `--strip-label`,
 * `--strip-rail`, `--strip-tag` · where the words have a band `--lyric-size` and `--lyric-row` · `--page-pad`, `--page-head`,
 * `--page-band`, `--page-button`, `--page-footer`, `--page-text` · `--menu-air`, the space between two things in the menu
 * (MENU_AIR).
 * @param {Layout} layout
 * @returns {Record<string, string>} property name to value
 */
export function layoutProperties(layout) {
  const px = (value) => `${Math.round(value * 100) / 100}px`;
  return {
    '--label': px(layout.type.label),
    '--text': px(layout.type.text),
    '--small': px(layout.type.small),
    ...(layout.strip && {
      '--strip-name': px(layout.strip.name),
      '--strip-row': px(layout.strip.row),
      '--strip-label': px(layout.strip.label),
      '--strip-rail': px(layout.strip.rail),
      '--strip-tag': px(layout.strip.tag),
    }),
    ...(layout.lyrics && { '--lyric-size': px(layout.lyrics.size), '--lyric-row': px(layout.lyrics.row) }),
    '--page-pad': px(layout.page.pad),
    '--page-head': px(layout.page.head),
    '--page-band': px(layout.page.band),
    '--page-button': px(layout.page.button),
    '--page-footer': px(layout.page.footer),
    '--page-text': px(layout.page.text),
    '--menu-air': px((MENU_AIR.find(({ under }) => layout.height < under) || { air: 8 }).air),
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

// PROPOSAL (scratch): the block of the controls seated for a replay: Back, the big button, Forward, Done, Menu, in this order
// along the row or down the column. Where five controls of 64 px do not fit, Back and Forward are left out.
const DONE_W = 70; // "Done" at 25 px in its button
function replaySeats(controls) {
  const { back, menu } = controls;
  const rect = (x, y, w, h) => ({ x, y, w, h });
  const seats = (five, place) => ({ back: place(), main: place(true), forward: place(), done: place(), menu: five ? place() : null });
  if (controls.direction === 'column') {
    const room = controls.h - 16;
    const five = room >= 5 * MIN_CONTROL + 4 * 6;
    const n = five ? 4 : 3;
    const gap = clamp(Math.floor((room - (n + 1) * MIN_CONTROL) / n), 6, 14);
    const small = clamp(Math.floor((room - n * gap) / (n + 1.5)), MIN_CONTROL, 76);
    let y = 8;
    return seats(five, (main) => {
      const h = main ? room - n * (small + gap) : small;
      const at = rect(back.x, y, back.w, h);
      y += h + gap;
      return at;
    });
  }
  const room = menu.x + menu.w - back.x;
  const five = room >= 5 * MIN_CONTROL + 4 * 6;
  const n = five ? 4 : 3;
  const gap = clamp(Math.floor((room - (n + 1) * MIN_CONTROL) / 6), 6, 16);
  const small = clamp(Math.floor((room - n * gap - 200) / n), MIN_CONTROL, back.h);
  const doneW = Math.max(small, Math.min(DONE_W, room - n * (small + gap) - MIN_CONTROL + small));
  let x = back.x;
  let at4 = 0;
  return seats(five, (main) => {
    at4 += 1;
    const done = at4 === 4;
    const w = main ? room - n * (small + gap) - (doneW - small) : done ? doneW : small;
    const at = rect(x, back.y, w, back.h);
    x += w + gap;
    return at;
  });
}

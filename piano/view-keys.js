/**
 * view-keys.js: THE KEYBOARDS. The keyboard pictures, the name flags planted on the keys to strike, the lamps of
 * what is heard, and the keys as an input when the screen keys are chosen. The practice screen is made of it (view.js),
 * and so is every keyboard on a page (view-board.js).
 *
 *   createKeys(root, { onAction }) -> { update({ model, layout, display, letters }), heard({ level, notes }), destroy() }
 *
 * WHAT IT IS GIVEN
 * - `root`: an empty element of the classes `part part-keys`, placed and sized at `layout.hands`. Its corner is the
 *   corner of `layout.hands`; the rectangles of the Layout are measured from the corner of the view (view-layout.js
 *   rectIn turns one into the other). The part owns the children of root and toggles two classes on it: `play` while
 *   the keys are an instrument, `paused` while play is paused. It never sets root's inline style.
 * - `update(state)`, a new object each time:
 *     - `model` (model.js): of it `practice` (step, state, range, verdict), `settings` (mode, loop, fingers), `input` (source,
 *       status) and whether there is a `replay` are read. In a replay `input` is the one it was played on.
 *     - `layout` (view-layout.js), the same object until the window or the facts of the chart change: `hands`, `panels`,
 *       `flag`, `facts`, `type`, and the size of the view. Two panels are the right hand's keyboard over the left's; one
 *       panel, hand 'B', is one keyboard for both.
 *     - `display` (view-data.js), the same object until the chart or the key windows change. `windows[i]` belongs to
 *       `panels[i]`. keyBox says where a key lies in a picture: keys, flags and lamps all take their place from it.
 *     - `letters`: view-data.js letterKeys, once somebody plays on the letter rows of a computer keyboard, a new object
 *       when they move; null otherwise.
 * - `heard({ level, notes })` with every `hear` event of the input, 10 to 20 a second: `notes` is
 *   `[{ midi, strength 0..1 }]`. The lamps stay as the last event left them. They go dark by themselves when a
 *   microphone stops listening, since it then reports nothing more, and when play is paused with a microphone.
 *
 * WHAT IT SENDS
 * Only while `model.input.source` is 'keys' and no replay is open: `{ type: 'key', midi, down: true, velocity }` when a pointer goes
 * down on a key (0.4 to 1, from how near the front edge of the key it was touched), and `{ type: 'key', midi, down: false,
 * velocity: 0 }` when that pointer lifts, is cancelled, or strays more than 10 px beyond its key. Several fingers each
 * have their own key; two on one key are one key down. While Follow or Play along asks for keys, from the count-in on, a
 * finger or a pen that lands within 12 px of one still asked for strikes that one, not the key under it; a mouse strikes
 * what it points at. A key that is down comes up whatever happens to it: when the part is destroyed, or when it is built again or a
 * replay opens (after the update, never from inside it).
 * With another input nothing is sent, and a key that is down when the input changes is let go without a word.
 *
 * WHAT IT DRAWS
 * - Each picture of a keyboard with middle C marked by a wedge, every C named where a key is wide enough ('C4', and in
 *   Do Re Mi 'Do' alone: the number after it differs from country to country), and in the locator (when the Layout has
 *   one) all 88 keys with the window framed, and the other hand's window dashed.
 * - The keys to strike now are the loudest thing in sight: filled in the hand's ink with the hand's shape on them (left
 *   square, right round) and named on a filled flag whose pointer runs into the key. Flags of one row keep the order of
 *   their keys, never overlap, and stand over their keys (planFlags). A flag is at its place at once; only the picture
 *   of the keyboard slides when its window moves.
 * - What is done steps back: a key of the chord that is in keeps its flag as an outline with a tick, and its key is
 *   washed and ticked. While play is paused every flag is an outline.
 * - Not sure (`'unsure'`): the keys in `verdict.missing` dashed, with a question mark.
 * - A wrong key: red with a cross, and named on a red eight-sided flag that stands on the key that was heard, with an
 *   arrow towards the key that was wanted. It is marked once, on the keyboard of the hand that is nearer. All the wrong
 *   flags in sight have one size, and the names of held keys make way for them.
 * - Which finger strikes the key, 1 to 5, when `settings.fingers` asks for it and the chart says it: in the hand's shape on the keys
 *   to strike, to hold and to strike next, which is larger then, and in one at the beginning of every flag to strike, where that
 *   can be as large as on the keys. The numbers are 11 px high at least, and 14 px in a window of 600 px and more each way. On a
 *   key with a tick or a cross, and on the flag of one, there is none.
 * - The number beside a flag: how many times a run still strikes the chord. The one over the flag of a wrong key: how many
 *   more of them there was no room for.
 * - Keys a finger is still on: hatched, with a small bare name over a bar. The keys of the next step: the outline of the
 *   key and of the hand's shape. The hand that is not practised: a pale wash and a thin outline of its shape, its names
 *   small and bare over its own keyboard, none on a shared one.
 * - A tab at the end of the keyboard that the next step lies beyond.
 * - A lamp under every key that is heard, as tall as it is strong, red for a wrong key; a key that no keyboard shows
 *   lights the lamp at the end of the row it lies beyond. None for what a microphone hears while play is paused: it is
 *   not counted, and may be somebody on the telephone. (Struck on a MIDI keyboard or on the screen, a key lights its own.)
 * - With the screen keys, and in a replay of them: which keys are down, under a finger or by `heard`, and, once `letters` are given,
 *   the computer keys that play them, as small key caps that cannot be taken for the names of notes.
 * Hands and verdicts are never told apart by colour alone, and no name read while playing is under 25 px.
 *
 * HOW A STEP IS DRAWN
 * The keys of every panel are built once per Layout and Display (every key any window of the panel shows), and again when caps or
 * the numbers of the fingers come or go, and kept in a map from key number to element; a window is a transform of the strip they
 * stand on. A step changes the classes of the keys that differ, the transforms, names and classes of pooled flags (each keeps its
 * element from step to step), and the points of their pointers. Nothing is measured from the document in update() or heard():
 * every size comes from the Layout, every place from keyBox. (Where root lies in the window is read when the first finger of a
 * chord goes down.)
 *
 * The part never reaches outside root, never listens on the document or the window, never sets the focus and starts no
 * timers. The letter rows of a computer keyboard are the view's, which sends the same actions for them. Its rules are in
 * view-keys.css, every selector under `.part-keys`; tokens and shared classes are in style.css.
 */

import { isBlackKey } from './theory.js';
import { keyBox, PIANO, whiteIndex, whiteKey } from './view-data.js';
import { CAP_HEIGHT, iconSvg, nameSvg, nameWidth, NAME_HEIGHT, spokenName } from './view-glyphs.js';
import { FLAG, flagFloorFor, flagPadFor, flagSizeFor, MIN_TEXT, rectIn, TIGHT_PAD } from './view-layout.js';

const STRIKE_KINDS = new Set(['strike', 'ok', 'miss']);
const isBare = ({ kind }) => kind === 'hold' || kind === 'context'; // a flag that is a name without a block
const KEY_TOP = 4; // px from the top of the keys' rectangle to the top of a key: the keyboard's edge lies over it
// A flag that is a bare name: `padX` at each side of the name, and under it either the bar of a held key
// (`bar` px in all) or the `pad` of a context name.
const BARE = Object.freeze({ padX: 2, bar: 12, pad: 4 });
// The flag of a wrong key, in em of its name: the cross, the gap after it, the padding at each side, the cut of
// its eight corners, and the room kept beside it for the arrow to the wanted key (never under `wayMin` px).
// Its name gives up size for the names beside it down to `share` of theirs (or `least` px), and they give up size for
// it down to `leaves` of what they were; more only where the row is too short.
const WRONG = Object.freeze({
  mark: 0.5, gap: 0.1, padX: 0.2, cut: 0.24, way: 0.42, wayMin: 22, share: 0.45, least: 32, leaves: 0.75,
});
// The number at a flag: its font size is `scale` of the name's (25 to `max` px), and it keeps `gap` px from the block.
// Beside a block a box of `char` em a character plus `pad` em is kept for it.
const COUNT = Object.freeze({ scale: 0.36, max: 40, gap: 6, char: 0.56, pad: 0.3 });
// The least the capitals of a chord may shrink to so that its flags stand over their keys, px.
const CHORD_CAP = 44;
const EDGE_ROOM = 38; // px of a row kept free for the tab that says the keyboard is about to move
const LEAVE = 10; // px a finger may stray beyond the key it is on before the key comes up
const REACH = 12; // px from a finger to a key that is asked for within which the finger means that key: half a fingertip
const HAND_WORD = Object.freeze({ L: 'Left hand', R: 'Right hand' });
const CORNER = 5; // px of the row's end the pointer of a flag ends on when its key lies beyond the window
// The pointer under a flag. Its outline goes from the foot of the block `dip` px into the edge of the keyboard and lies
// under its colour: however flat the pointer leans, the colour is never closed over. The colour starts `join` px up in
// the block's border and runs `over` px on, to its key: flag, pointer and key are one shape.
const TAIL = Object.freeze({ dip: 2, join: 3.2, over: 4 });
const CONTEXT_TAIL = 7; // px: the names of the hand that is not practised stand just over their keys
const BESIDE = 30; // px a key may lie beside its flag: the pointer that leads to it is still a broad one
// Px a pointer may lean for each px it is tall: where the row has the height for it, and where the names have to give up size
// for it (down to capitals of `cap` px).
const LEAN = Object.freeze({ good: 3, most: 5, cap: 40 });
const MARK_CLASS = Object.freeze({
  strike: 's-strike', ok: 's-ok', miss: 's-miss', hold: 's-hold', next: 's-next', wrong: 's-wrong', context: 's-ctx',
});
// The marks whose shape holds the number of the finger. (A tick, a cross and the mark of the other hand stand alone.)
const NUMBERED = new Set(['strike', 'miss', 'next', 'hold']);
// That number, px: how high the numeral is, `least` px or, in a window that is `tablet` px wide and high or more, `large`; and `most`.
// On a flag it is `share` of its shape, and the shape has a ring in the colour of the ground.
const NUMERAL = Object.freeze({ least: 11, large: 14, most: 18, tablet: 600, share: 0.75, ring: 2 });
// How many dashes the dashed outline of a shape has: the angle one of them takes with its gap, by the shape's size.
const dashAngle = (size) => (size < 11 ? 90 : size < 21 ? 45 : 30);
// What is written on a key. A white key this wide, with a clear stretch under the black keys this tall, takes the cap
// of a computer key (`cap` px high) over the hand's shape, and a black key this wide takes one too; the name of a C
// ('C4' or 'Do', 25 px) needs a wider key.
const LABEL = Object.freeze({ white: 22, zone: 37, black: 12.5, octave: 30, cap: 20 });

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round1 = (value) => Math.round(value * 10) / 10;
// A size is set to a tenth of a px, and never above what was asked for: a row that just holds still holds.
const floor1 = (value) => Math.floor(value * 10 + 1e-6) / 10;
const px = (value) => `${Math.round(value * 100) / 100}px`;

/**
 * The non-decreasing list that lies nearest a list of numbers (least sum of squared differences): the pool
 * adjacent violators method. Flags use it to keep the order of their keys while moving as little as they can.
 * @param {number[]} values
 * @returns {number[]} as long as `values`; equal to it where it already never falls
 */
export function isotonic(values) {
  const blocks = []; // runs that were pooled into their mean: { sum, count }
  for (const value of values) {
    let block = { sum: value, count: 1 };
    while (blocks.length && blocks[blocks.length - 1].sum / blocks[blocks.length - 1].count > block.sum / block.count) {
      const before = blocks.pop();
      block = { sum: before.sum + block.sum, count: before.count + block.count };
    }
    blocks.push(block);
  }
  const fit = [];
  for (const block of blocks) for (let i = 0; i < block.count; i++) fit.push(block.sum / block.count);
  return fit;
}

/**
 * Places blocks side by side in a row, each as near the place it wants as the others allow: the order is kept,
 * no two come nearer than `gap` (plus the room each asks for beside it), and the sum of the squared shifts is
 * the least there can be. The row's ends are kept where the blocks fit between them at all; a row that is too
 * full starts at `from` and runs over at the far end.
 * @param {Array<{ at: number, width: number, before?: number, after?: number }>} blocks  in the order they are to
 *   stand in. `at`: the x its middle wants; `width`; `before` and `after`: room kept free at its left and right
 *   (0), inside the row
 * @param {{ from: number, to: number, gap: number }} row  the x of the row's ends and the least distance between
 *   two blocks
 * @returns {number[]} the x of the left edge of every block
 */
export function placeInRow(blocks, { from, to, gap }) {
  const offsets = [];
  const wanted = [];
  let run = 0;
  for (const block of blocks) {
    const before = block.before || 0;
    offsets.push(run + before);
    // Where the whole train would have to start for this block to stand where it wants.
    wanted.push(block.at - block.width / 2 - before - run);
    run += before + block.width + (block.after || 0) + gap;
  }
  const last = Math.max(from, to - (run - gap));
  return isotonic(wanted).map((start, i) => clamp(start, from, last) + offsets[i]);
}

/**
 * The stretch of a key that reaches the top edge of a keyboard picture, where the pointer of its flag ends: the
 * whole width of a black key, and of a white key what its black neighbours leave free.
 * @param {number} midi
 * @param {number} low  index of the first white key of the picture (a window's `low`)
 * @param {number} keyW  width of a white key, px
 * @returns {[number, number]} x of its left and right end, from the left edge of the picture (view-data keyBox)
 */
export function keyTop(midi, low, keyW) {
  const box = keyBox(midi, low, keyW);
  if (box.black) return [box.x, box.x + box.w];
  let from = box.x;
  let to = box.x + box.w;
  if (midi > PIANO.low && isBlackKey(midi - 1)) {
    const left = keyBox(midi - 1, low, keyW);
    from = left.x + left.w;
  }
  if (midi < PIANO.high && isBlackKey(midi + 1)) to = keyBox(midi + 1, low, keyW).x;
  return [from, to];
}

// Which side of a window a key lies beyond: -1 left, 1 right, 0 when the picture shows it whole.
function beyondWindow(midi, low, count) {
  const index = whiteIndex(midi);
  if (index < low) return -1;
  return index + (isBlackKey(midi) ? 1 : 0) > low + count - 1 ? 1 : 0;
}

/**
 * The hand a wrong key is shown with: of the practised hands whose keyboard shows the key (of all of them, when none
 * does), and of these first the ones that have something to strike, the one whose key of this step (to strike, or still
 * held) lies nearest it. A hand that only holds has struck nothing. Between two as near, the left.
 * @param {number} midi  the key that was heard
 * @param {import('./view-data.js').StepView} step
 * @param {Array<'R' | 'L'>} practised  the hands that are practised
 * @param {(hand: 'R' | 'L', midi: number) => boolean} [shows]  whether a hand's keyboard shows a key
 * @returns {'R' | 'L'} the first of them when the step asks nothing of them ('R' when there is none)
 */
export function wrongHand(midi, step, practised, shows = () => true) {
  const able = practised.filter((hand) => shows(hand, midi));
  const near = able.length ? able : practised;
  const striking = near.filter((hand) => step[hand]);
  const hands = striking.length ? striking : near;
  let best = hands[0] || 'R';
  let least = Infinity;
  for (const hand of ['L', 'R']) {
    if (!hands.includes(hand)) continue;
    const keys = [...(step[hand] ? step[hand].keys : []), ...step.holds[hand]];
    for (const key of keys) {
      const distance = Math.abs(key - midi);
      if (distance < least) {
        least = distance;
        best = hand;
      }
    }
  }
  return best;
}

/**
 * What one keyboard marks on its keys at a step.
 *
 * `strike`: to strike now. `ok`: to strike, and already heard (`verdict.have`). `miss`: to strike, and not heard
 * when the app was not sure (`verdict.missing` while `verdict.kind` is 'unsure'). `hold`: a finger is still on
 * it. `next`: struck at the next step. `context`: down in the hand that is not practised. `wrong`: heard, and
 * not wanted (`verdict.wrong` while `verdict.kind` is 'wrong'): marked once, on the keyboard of the hand it is shown
 * with (wrongHand); on another one only when no practised hand's keyboard shows the key. Where a key could be two
 * things the later of this list wins over the earlier: context, next, hold, strike / ok / miss, wrong.
 *
 * @param {object} input
 * @param {import('./view-data.js').StepView | null} input.step  the step that is due; null when nothing is
 *   asked (the stretch is finished): nothing is marked then
 * @param {import('./view-data.js').StepView | null} input.next  the step after it, or null
 * @param {{ kind: string, have?: number[], missing?: number[], wrong?: number[] } | null} input.verdict
 * @param {Array<'R' | 'L'>} input.hands  the hands this keyboard shows (both on one keyboard)
 * @param {Array<'R' | 'L'>} input.practised  the hands that are practised
 * @param {(hand: 'R' | 'L', midi: number) => boolean} [input.shows]  whether a hand's keyboard shows a key
 * @param {boolean} [input.fingers]  whether the fingers are wanted (Model.settings.fingers)
 * @returns {Map<number, { kind: 'strike' | 'ok' | 'miss' | 'hold' | 'next' | 'context' | 'wrong', hand: 'R' | 'L', finger: number }>}
 *   by key number. `finger`: which one strikes the key or is still on it, 1 to 5; 0 for none, for a key that is wrong or the other
 *   hand's, and for all of them when the fingers are not wanted
 */
export function keyMarks({ step, next, verdict, hands, practised, shows = () => true, fingers = true }) {
  const marks = new Map();
  if (!step) return marks;
  const kind = verdict ? verdict.kind : 'none';
  const have = (verdict && verdict.have) || [];
  const missing = kind === 'unsure' ? (verdict && verdict.missing) || [] : [];
  // (A step that is not made by view-data.js, as those of the keyboards on a page, need not say its fingers.)
  const mark = (key, what, hand, finger) => marks.set(key, { kind: what, hand, finger: (fingers && finger) || 0 });
  for (const hand of hands) {
    if (practised.includes(hand)) continue;
    for (const key of step.context) mark(key, 'context', hand);
  }
  const mine = hands.filter((hand) => practised.includes(hand));
  if (next) {
    for (const hand of mine) {
      if (next[hand]) next[hand].keys.forEach((key, i) => mark(key, 'next', hand, next[hand].fingers?.[i]));
    }
  }
  for (const hand of mine) for (const key of step.holds[hand]) mark(key, 'hold', hand, step.holdFingers?.[key]);
  for (const hand of mine) {
    if (!step[hand]) continue;
    step[hand].keys.forEach((key, i) => {
      mark(key, have.includes(key) ? 'ok' : missing.includes(key) ? 'miss' : 'strike', hand, step[hand].fingers?.[i]);
    });
  }
  if (kind === 'wrong') {
    for (const key of verdict.wrong || []) {
      const hand = wrongHand(key, step, practised, shows);
      if (hands.includes(hand) || !shows(hand, key)) mark(key, 'wrong', hand);
    }
  }
  return marks;
}

/**
 * The step that comes after the one that is due, as far as the keyboards show it: the next of the stretch, the
 * first of the stretch again when the stretch is looped, and none at the end of a stretch that is not.
 * @param {{ step: number, range: { from: number, to: number } }} practice  Model.practice
 * @param {number} count  how many steps the chart has
 * @param {boolean} loop  Model.settings.loop
 * @returns {number} a step index, or -1
 */
export function nextStep(practice, count, loop) {
  const at = practice.step;
  const range = practice.range || { from: 0, to: count - 1 };
  if (at < 0 || at >= count) return -1;
  if (at < Math.min(range.to, count - 1)) return at + 1;
  return loop && range.from !== at && range.from >= 0 && range.from < count ? range.from : -1;
}

/**
 * The end of a keyboard picture the next step lies beyond, if it does: which way the picture is about to move.
 * @param {import('./view-data.js').StepView | null} next  the next step
 * @param {Array<'R' | 'L'>} hands  the practised hands the keyboard shows
 * @param {number} low  the window's first white key
 * @param {number} count  its number of white keys
 * @returns {'left' | 'right' | null}
 */
export function edgeSide(next, hands, low, count) {
  if (!next) return null;
  for (const hand of hands) {
    const keys = next[hand] ? next[hand].keys : [];
    if (!keys.length) continue;
    if (beyondWindow(keys[0], low, count) < 0) return 'left';
    if (beyondWindow(keys[keys.length - 1], low, count) > 0) return 'right';
  }
  return null;
}

/**
 * One flag of a row, placed.
 * @typedef {object} FlagPlan
 * @property {string} slot  which pooled element draws it: the hand, a letter for the group ('s' a key to strike,
 *   'h' held, 'w' wrong, 'c' context) and its number in the row from 1 ('Rs1'): the same element from step to
 *   step, so that a step makes none
 * @property {'strike' | 'ok' | 'miss' | 'hold' | 'wrong' | 'context'} kind
 * @property {'R' | 'L'} hand
 * @property {number} midi
 * @property {number} finger  which finger strikes the key, or is on it: as in keyMarks
 * @property {string} name  as view-data spells it ('Bb')
 * @property {number} size  of the drawn name, px
 * @property {number} pad  the air at each side of the name of a key to strike, em (flagPadFor); 0 for the others, whose
 *   blocks never differ
 * @property {number} left  x of the block's left edge, from the left edge of the row
 * @property {number} width  of the block: for a key to strike `(nameWidth + 2 * pad) * size + 2 * FLAG.border`
 * @property {number} height  of the block: `(NAME_HEIGHT + 2 * FLAG.padY) * size + 2 * FLAG.border`; less for a
 *   bare name
 * @property {[number, number]} foot  the stretch of the row's bottom edge its pointer ends on: the top of its key
 *   (keyTop), or the end of the row (beside the tab, where one stands there) when `beyond` is not 0
 * @property {-1 | 0 | 1} beyond  the key lies beyond the left (-1) or the right (1) end of the window
 * @property {number} count  the number at the block: how many times a run still strikes the chord ('\u00d73'), and for a
 *   wrong key how many more of them have no flag ('+2'); 0: none
 * @property {-1 | 0 | 1} countAt  the side of the block that number stands on (0: over it)
 * @property {number} countSize  its font size, px (0: none)
 * @property {-1 | 0 | 1} way  a wrong key: the side the arrow to the wanted key stands on (0: no arrow)
 * @property {number} stand  how far the block stands above the keys, px: the height of its pointer
 * @property {{ box: number, numeral: number, top: number } | null} number  the number of the finger, at the upper left corner of
 *   the block of a key to strike, px: the side of the hand's shape it stands in, how high the numeral is, and where the shape
 *   begins, from the upper edge of the block (above it, so less than 0); null: none
 */

// The stretch of its block's foot a pointer leaves from, px from the block's left edge: between the corners (the cut ones of
// a wrong flag), as near over the key as that allows, and wider than the pointer is at the key.
function rootOf({ kind, size, left, width, foot }) {
  const inset = 7 + (kind === 'wrong' ? WRONG.cut * size : 0);
  const span = Math.max(8, Math.min(width - 2 * inset, Math.max(16, (foot[1] - foot[0]) * 2.4), 48));
  const least = span / 2 + inset;
  const most = width - span / 2 - inset;
  const middle = least <= most ? clamp((foot[0] + foot[1]) / 2 - left, least, most) : width / 2;
  return [middle - span / 2, middle + span / 2];
}

// How far a pointer leans on its way to the key, px.
function leanOf(flag) {
  if (isBare(flag)) return 0;
  const [from, to] = rootOf(flag);
  return Math.abs(flag.left + (from + to - flag.foot[0] - flag.foot[1]) / 2);
}

// From the upper edge of a block to a px over the capitals of its name. Only a flat or a sharp reaches higher, and none stands over
// the beginning of a name.
const clearOf = (size) => FLAG.border + (FLAG.padY + NAME_HEIGHT - CAP_HEIGHT) * size - 1;

// Puts the number of the finger on every flag to strike of a row: over the beginning of the name, as large as leaves the largest
// names there are and the upper edge of the row free. Where that is smaller than the numbers on the keys (`numeral`) none has one.
// (A key that is heard, or doubted, has its verdict at that height, and the number is still on the key.)
function numberFlags(flags, { layout, panel, numeral }) {
  const strikes = flags.filter(({ kind }) => STRIKE_KINDS.has(kind));
  const above = strikes.map(({ stand, height, size }) => panel.flags.h - stand - height + clearOf(size));
  const room = Math.floor(Math.min(FLAG.badge + clearOf(layout.flag.single), ...above)) - 2 * NUMERAL.ring;
  const tall = Math.min(NUMERAL.most, Math.floor(NUMERAL.share * room));
  if (tall < numeral) return;
  const box = Math.ceil(tall / NUMERAL.share) + 2 * NUMERAL.ring;
  for (const flag of strikes) {
    if (flag.kind === 'strike' && flag.finger) flag.number = { box, numeral: tall, top: floor1(clearOf(flag.size) - box) };
  }
}

/**
 * Lays out the flags of one keyboard for one step. Pure arithmetic: the block of every flag is as the Layout
 * counts it (view-layout.js FLAG), so nothing has to be measured.
 *
 * Which marks get a flag: keys to strike, held keys and wrong keys of the hands the panel shows; on the
 * keyboard of a hand that is not practised only its context names, and only where the Layout gives that
 * keyboard a row a 25 px name stands in. The names of the keys to strike are set at
 * flagSizeFor(layout, panel, names) with the air of flagPadFor, held names at `layout.flag.hold`, a wrong key at
 * `layout.flag.wrong`; a flag keeps its size whatever the verdict on its key is. While a wrong key has a flag the held names are left
 * out: their keys are hatched, and one more row of pointers would only cross the red ones.
 *
 * A flag belongs over its key. Where the row holds a chord but its flags would stand beside their keys (at the end of
 * a keyboard, where they can move one way only), the count of a run goes to the other side of the chord, and the
 * chord's names give up size, down to capitals of CHORD_CAP px, until every one of them is over its key again. A row
 * that is too full for its names loses the counts, then the held names, and only then do the names shrink.
 *
 * The flags of wrong keys come into the row that is left, and must not push what is asked for off its keys: they lose
 * their arrows, they shrink, and only those nearest to a wanted key are named, with the number of the others over them
 * (left out only in a row lower than any on a phone). For the last of them the names of the keys to strike shrink too, by
 * a quarter of what they were before at the most, and in a row that is too full as far as the Layout's promise (flagFloorFor);
 * where that is not enough the wrong key goes without a flag (it is still red, crossed and lit).
 *
 * A chord in syllables is often much wider than the keys it is struck on: its outer flags stand far beside theirs, and their
 * pointers lie flat. Then the flags of the row stand higher, as far as its height allows, and where that is not enough the
 * names of the chord give up size once more, down to capitals of LEAN.cap px.
 *
 * @param {object} input
 * @param {import('./view-layout.js').Layout} input.layout
 * @param {import('./view-layout.js').PanelLayout} input.panel
 * @param {number} input.low  the window's first white key
 * @param {Map<number, { kind: string, hand: 'R' | 'L', finger?: number }>} input.marks  from keyMarks, for this panel
 * @param {string[]} input.names  the name of every key by number (Display.names)
 * @param {{ R?: number, L?: number }} [input.counts]  for each hand, how many more times its keys are struck
 *   (`run.length - run.index`); shown from 2
 * @param {'left' | 'right' | null} [input.edge]  the end of the row the tab stands at (edgeSide): flags keep clear
 * @param {number} [input.nudge]  px the picture stands to the right of where the window puts it (it is moved by
 *   whole pixels): added to every place taken from keyBox
 * @param {number} [input.wrongSize]  the size of the wrong flags, when those of the other keyboard have set it
 * @param {number} [input.numeral]  how high the numbers of the fingers are on the keys of this keyboard, px: the flags to strike
 *   have theirs where they can be as large. 0: no flag has one. Nothing else of a flag depends on it
 * @returns {FlagPlan[]} from left to right
 */
export function planFlags({ layout, panel, low, marks, names, counts = {}, edge = null, nudge = 0, wrongSize = Infinity, numeral = 0 }) {
  const rowW = panel.flags.w;
  const { keyW, white } = panel;
  const shows = (hand) => panel.hand === 'B' || panel.hand === hand;
  const items = [];
  for (const [midi, mark] of marks) {
    if (mark.kind === 'next' || !shows(mark.hand) || (mark.kind === 'context') !== Boolean(panel.context)) continue;
    const side = beyondWindow(midi, low, white);
    const centre = keyBox(midi, low, keyW).centre + nudge;
    const order = side * 1e6 + centre; // what lies beyond the window stands at that end of the row
    const { kind, hand, finger = 0 } = mark;
    items.push({ midi, kind, hand, finger, name: names[midi] || '', side, centre, order, way: 0, rank: 0 });
  }
  if (!items.length) return [];
  items.sort((a, b) => a.order - b.order || a.midi - b.midi);
  const strikes = items.filter((item) => STRIKE_KINDS.has(item.kind));
  const wrongs = items.filter((item) => item.kind === 'wrong');
  // The Layout's sizes are taken as they are (its promise is kept to the hair); only a size that had to give way
  // is cut to a tenth of a px.
  const chord = strikes.map((item) => item.name);
  let pad = flagPadFor(layout, panel, chord);
  const sizes = {
    strike: flagSizeFor(layout, panel, chord),
    wrong: Math.min(layout.flag.wrong, wrongSize),
    hold: layout.flag.hold,
    context: floor1(Math.min(layout.flag.hold, (panel.flags.h - layout.flag.tail - BARE.pad - 1) / NAME_HEIGHT)),
  };
  if (panel.context && sizes.context < MIN_TEXT) return [];

  // The arrow of a wrong key stands on the side of the nearest key that is wanted; the wrong key nearest to one is
  // the last to lose its name.
  const away = new Map();
  for (const item of wrongs) {
    const far = (one) => Math.abs(one.midi - item.midi);
    const wanted = strikes.reduce((best, one) => (best && far(best) <= far(one) ? best : one), null);
    item.way = wanted ? Math.sign(wanted.order - item.order) : 0;
    away.set(item, wanted ? far(wanted) : 0);
  }
  [...wrongs].sort((a, b) => away.get(a) - away.get(b)).forEach((item, rank) => {
    item.rank = rank;
  });

  const syllables = layout.facts.names === 'solfege' && !panel.context;
  // `sides`: on which side of its chord the count of a hand stands; `wrongs`: how many wrong keys are named.
  const options = { counts: true, sides: { L: 1, R: 1 }, holds: !wrongs.length, arrows: true, wrongs: 0 };
  const countSize = (size) => clamp(Math.round(size * COUNT.scale), MIN_TEXT, COUNT.max);
  const build = () => {
    const blocks = [];
    for (const item of items) {
      if ((item.kind === 'hold' && !options.holds) || (item.kind === 'wrong' && item.rank >= options.wrongs)) continue;
      const nameW = nameWidth(item.name);
      const at = item.side < 0 ? 0 : item.side > 0 ? rowW : item.centre;
      const block = { item, size: 0, pad: 0, width: 0, height: 0, before: 0, after: 0, count: 0, countAt: 1, countSize: 0, way: 0, at };
      if (isBare(item)) {
        block.size = item.kind === 'hold' ? sizes.hold : sizes.context;
        block.width = nameW * block.size + 2 * BARE.padX;
        block.height = NAME_HEIGHT * block.size + (item.kind === 'hold' ? BARE.bar : BARE.pad);
      } else {
        const wrong = item.kind === 'wrong';
        block.size = wrong ? sizes.wrong : sizes.strike;
        block.pad = wrong ? 0 : pad;
        const em = wrong ? WRONG.mark + WRONG.gap + nameW + 2 * WRONG.padX : nameW + 2 * pad;
        block.width = em * block.size + 2 * FLAG.border;
        block.height = (NAME_HEIGHT + 2 * FLAG.padY) * block.size + 2 * FLAG.border;
        if (wrong && item.way && options.arrows) {
          block.way = item.way;
          const room = Math.max(WRONG.way * block.size, WRONG.wayMin);
          if (item.way < 0) block.before = room;
          else block.after = room;
        }
        const unnamed = wrong && item.rank === 0 ? wrongs.length - options.wrongs : 0;
        const top = block.height + COUNT.gap + CAP_HEIGHT * countSize(block.size);
        if (unnamed && top <= panel.flags.h - layout.flag.tail) {
          Object.assign(block, { count: unnamed, countAt: 0, countSize: countSize(block.size) });
        }
      }
      blocks.push(block);
    }
    // The count of a run stands after the last flag of its hand, or before the first.
    for (const hand of options.counts ? ['L', 'R'] : []) {
      if (!(counts[hand] >= 2)) continue;
      const own = blocks.filter(({ item }) => item.hand === hand && STRIKE_KINDS.has(item.kind));
      if (!own.length) continue;
      const block = options.sides[hand] > 0 ? own[own.length - 1] : own[0];
      Object.assign(block, { count: Math.round(counts[hand]), countAt: options.sides[hand], countSize: countSize(block.size) });
      const room = COUNT.gap + Math.ceil((COUNT.char * (String(block.count).length + 1) + COUNT.pad) * block.countSize);
      if (block.countAt < 0) block.before += room;
      else block.after += room;
    }
    return blocks;
  };
  const row = { from: edge === 'left' ? EDGE_ROOM : 0, to: rowW - (edge === 'right' ? EDGE_ROOM : 0), gap: FLAG.gap };
  // How much wider than the row what is to stand in it is, px. (Only what the arithmetic itself loses is forgiven: a row that is
  // called full is full.)
  const excess = () => {
    const blocks = build();
    const width = blocks.reduce((sum, block) => sum + block.before + block.width + block.after, (blocks.length - 1) * FLAG.gap);
    return width - (row.to - row.from) - 1e-7;
  };
  const over = () => excess() > 0;
  // How far the key to strike that lies farthest outside its flag is from it, px.
  const beside = () => {
    const blocks = build();
    const lefts = placeInRow(blocks, row);
    return blocks.reduce((most, { item, at, width }, i) => (
      STRIKE_KINDS.has(item.kind) && !item.side ? Math.max(most, lefts[i] - at, at - lefts[i] - width) : most
    ), 0);
  };
  // The flags as they stand in the row at the sizes of the moment.
  const stand = () => {
    const blocks = build();
    const lefts = placeInRow(blocks, row);
    const seen = {};
    const flags = blocks.map((block, i) => {
      const { item } = block;
      const group = `${item.hand}${STRIKE_KINDS.has(item.kind) ? 's' : item.kind[0]}`;
      seen[group] = (seen[group] || 0) + 1;
      const top = keyTop(item.midi, low, keyW);
      // A key beyond the window: the pointer ends at that end of the row (beside the tab, where one stands there).
      let foot = [top[0] + nudge, top[1] + nudge];
      if (item.side < 0) foot = [row.from, row.from + CORNER];
      else if (item.side > 0) foot = [row.to - CORNER, row.to];
      return {
        slot: `${group}${seen[group]}`,
        kind: item.kind,
        hand: item.hand,
        midi: item.midi,
        finger: item.finger,
        name: item.name,
        size: block.size,
        pad: block.pad,
        left: lefts[i],
        width: block.width,
        height: block.height,
        foot,
        beyond: item.side,
        count: block.count,
        countAt: block.countAt,
        countSize: block.countSize,
        way: block.way,
        stand: panel.context ? CONTEXT_TAIL : layout.flag.tail,
        number: null,
      };
    });
    if (syllables) {
      // Over a block there is the badge of a key that is heard, or the number of the wrong keys without a flag.
      const over = ({ kind, count, countSize: size }) => (kind === 'wrong' ? count && COUNT.gap + CAP_HEIGHT * size : FLAG.badge);
      const most = Math.floor(panel.flags.h - Math.max(...flags.map((flag) => flag.height + over(flag))));
      const good = Math.ceil(Math.max(...flags.map(leanOf)) / LEAN.good);
      for (const flag of flags) flag.stand = Math.max(flag.stand, Math.min(most, good));
    }
    return flags;
  };
  // Where there is a fault: sets the largest size (to a tenth of a px) at which it is gone, or the least that is allowed.
  const shrink = (key, least, fault = over) => {
    if (!fault()) return;
    let top = sizes[key];
    const low = Math.min(top, least);
    let bottom = low;
    sizes[key] = bottom;
    if (top <= bottom || fault()) return;
    for (let i = 0; i < 9; i++) {
      sizes[key] = (bottom + top) / 2;
      if (fault()) top = sizes[key];
      else bottom = sizes[key];
    }
    sizes[key] = Math.max(low, floor1(bottom));
  };

  if (over()) options.counts = false;
  if (over()) options.holds = false;
  shrink(panel.context ? 'context' : 'strike', layout.flag.min);
  // The smallest names of a chord may still be too wide beside the tab: then they give up air.
  if (strikes.length > 1 && over()) pad = Math.max(TIGHT_PAD, pad - excess() / (2 * strikes.length * sizes.strike));
  if (strikes.length > 1 && beside() > BESIDE) {
    for (const hand of ['L', 'R']) {
      if (!options.counts || !(counts[hand] >= 2)) continue;
      const right = beside();
      options.sides[hand] = -1;
      if (beside() >= right) options.sides[hand] = 1;
    }
    shrink('strike', CHORD_CAP / CAP_HEIGHT, () => beside() > BESIDE);
  }
  if (syllables && strikes.length > 1) {
    shrink('strike', LEAN.cap / CAP_HEIGHT, () => stand().some((flag) => leanOf(flag) > LEAN.most * (flag.stand + TAIL.dip)));
  }

  if (wrongs.length) {
    const { counts: counted } = options;
    const asked = sizes.strike;
    // Without the held names the flags may have had to shrink already, to stand over their keys.
    const right = new Map([...marks].filter(([, mark]) => mark.kind !== 'wrong'));
    const before = planFlags({ layout, panel, low, marks: right, names, counts, edge, nudge }).find((flag) => STRIKE_KINDS.has(flag.kind));
    const full = sizes.wrong;
    const least = Number.isFinite(wrongSize) ? full : Math.max(WRONG.least, WRONG.share * asked);
    // A little farther from their keys than without a wrong key the flags may stand: it is there for a moment only.
    const most = Math.max(BESIDE, beside()) + layout.flag.tail;
    const crowded = () => over() || beside() > most;
    // Sets the flags of `named` wrong keys as large as the row lets them be: whether that is large enough.
    const fits = (named) => {
      Object.assign(options, { wrongs: named, arrows: true });
      sizes.wrong = full;
      if (!crowded()) return true;
      options.arrows = false;
      shrink('wrong', least, crowded);
      return !crowded();
    };
    let named = wrongs.length;
    while (!fits(named) && named > 1) named -= 1;
    if (crowded()) options.counts = false;
    shrink('strike', Math.max(CHORD_CAP / CAP_HEIGHT, WRONG.leaves * (before ? before.size : asked)), crowded);
    shrink('wrong', layout.flag.min);
    shrink('strike', Math.max(layout.flag.min, flagFloorFor(layout.width, layout.height) / CAP_HEIGHT));
    if (over()) {
      Object.assign(options, { wrongs: 0, counts: counted });
      sizes.strike = asked;
    }
  }

  const flags = stand();
  if (numeral) numberFlags(flags, { layout, panel, numeral });
  return flags;
}

/**
 * What a flag says to someone who cannot see it: the hand, the name of the key as it is spoken, the finger that is to
 * strike it, and what is asked of the key or known of it.
 * @param {FlagPlan} flag
 * @returns {string} 'Left hand: D flat, finger 2', 'Right hand: B flat, finger 4, 5 times', 'Left hand: A flat, finger 1, not
 *   heard', all three without the finger where the flag has none; 'Left hand: F, heard', 'Right hand: F, held', 'Wrong key: A',
 *   'Wrong key: A, and 2 more', 'Left hand, not practised: D flat'
 */
export function flagLabel(flag) {
  const name = spokenName(flag.name) || flag.name;
  if (flag.kind === 'wrong') return `Wrong key: ${name}${flag.count ? `, and ${flag.count} more` : ''}`;
  if (flag.kind === 'context') return `${HAND_WORD[flag.hand]}, not practised: ${name}`;
  const isAsked = flag.kind === 'strike' || flag.kind === 'miss';
  const finger = isAsked && flag.finger ? `, finger ${flag.finger}` : '';
  const state = { hold: ', held', ok: ', heard', miss: ', not heard' }[flag.kind] || '';
  return `${HAND_WORD[flag.hand]}: ${name}${finger}${state}${flag.count ? `, ${flag.count} times` : ''}`;
}

/**
 * The pointer under a flag, in px from the bottom left corner of its block (x to the right, y down): for a flag
 * with a block, the corners of the shape that runs from the block down into the key and the line that outlines its
 * sides (and its end, where the key lies beyond the window and the shape stops at the edge of the keyboard); for a
 * bare name, the line from the middle of the name to the key.
 * @param {FlagPlan} flag
 * @returns {{ fill: string, edge: string, stem: [number, number, number, number] | null }} `fill` and `edge` are
 *   SVG point lists ('' for a bare name); `stem` is x1, y1, x2, y2 (null for a block)
 */
export function tailPoints(flag) {
  const reach = flag.stand + TAIL.dip;
  const from = flag.foot[0] - flag.left;
  const to = flag.foot[1] - flag.left;
  if (isBare(flag)) return { fill: '', edge: '', stem: [round1(flag.width / 2), 0, round1((from + to) / 2), reach + 3] };
  const [left, right] = rootOf(flag);
  const share = TAIL.join / (reach + TAIL.join); // how far down its side the foot of the block is
  const at = (x, y) => `${round1(x)},${round1(y)}`;
  const leftStart = at(left + (from - left) * share, 0);
  const rightStart = at(right + (to - right) * share, 0);
  const end = flag.beyond ? '' : ` ${at(to, reach + TAIL.over)} ${at(from, reach + TAIL.over)}`;
  return {
    fill: `${at(left, -TAIL.join)} ${at(right, -TAIL.join)} ${at(to, reach)}${end} ${at(from, reach)}`,
    edge: `${leftStart} ${at(from, reach)} ${at(to, reach)} ${rightStart}`,
    stem: null,
  };
}

/**
 * How tall a lamp is lit, as a share of its full height: a third of it for the faintest sound, all of it for the
 * strongest, and never less than 3 px (or the whole lamp, where that is less).
 * @param {number} strength  0..1
 * @param {number} full  the lamp's full height, px
 * @returns {number} 0..1
 */
export function lampShare(strength, full) {
  if (!(full > 0)) return 1;
  const known = Number.isFinite(strength) ? clamp(strength, 0, 1) : 1;
  return Math.min(1, Math.max(Math.min(3, full), full * (0.35 + 0.65 * known)) / full);
}

/**
 * How hard a key of the screen was struck, from where it was touched: softly at the top of the key, hard at its
 * front edge, as on keys that are levers.
 * @param {number} y  px from the top of the key to the touch
 * @param {number} height  of the key, px
 * @returns {number} 0.4 to 1; 0.8 when the place is not known
 */
export function touchVelocity(y, height) {
  if (!Number.isFinite(y) || !(height > 0)) return 0.8;
  return Math.round((0.4 + 0.6 * clamp(y / height, 0, 1)) * 100) / 100;
}

/**
 * The key a finger on the glass means: of the keys that are asked for, the one nearest the point, when it is not
 * farther than REACH. (On a phone a black key is 2 mm wide and a fingertip 8: what the finger covers is not what
 * decides, but what was asked for.)
 * @param {{ x: number, y: number }} point  px from the top left corner of a keyboard picture
 * @param {Iterable<number>} asked  the keys still asked for
 * @param {{ low: number, keyW: number, keyH: number }} picture  its first white key and the size of a white key, px
 * @returns {number | null} null when no key that is asked for is that near
 */
export function askedNear({ x, y }, asked, { low, keyW, keyH }) {
  let best = null;
  let least = Infinity;
  const off = (value, from, to) => Math.max(from - value, value - to, 0);
  for (const midi of asked) {
    const box = keyBox(midi, low, keyW, keyH);
    // A white key is as wide as it is only in front of the black ones.
    const [from, to] = keyTop(midi, low, keyW);
    const blackH = keyBox(61, 0, keyW, keyH).h;
    const front = box.black ? Infinity : Math.hypot(off(x, box.x, box.x + box.w), off(y, blackH, keyH));
    const distance = Math.min(front, Math.hypot(off(x, from, to), off(y, 0, box.h)));
    if (distance > REACH || distance >= least) continue;
    least = distance;
    best = midi;
  }
  return best;
}

// The marks that hold the number of a finger, on the white and on the black keys of a keyboard, px: how high the numeral is, how
// large the hand's shape round it, and how high the middle of that stands above the front edge of its key. They are the same at every
// step. `white`, `black`: the shapes without a number; `zone`: the stretch of a white key that no black one covers; `capped`:
// whether the cap of a computer key stands there too; `least`: the smallest numeral. On a black key the shape may be wider than
// the key. On a keyboard so low that `zone` has no room for both, as under a sheet of music, the shape on a white key is close
// round its number and may be smaller than without one: a black key then hides a corner of it, not the figure.
function numberedMarks({ keyW, blackW, zone, capped, white, black, least }) {
  const room = Math.min(keyW - 1, zone - (capped ? LABEL.cap + 6 : 1.5));
  const onWhite = clamp(Math.floor(Math.min(0.62 * keyW, room - 4)), Math.min(least, Math.floor(zone)), NUMERAL.most);
  const wanted = Math.max(white.size, Math.min(room, onWhite + (onWhite >= NUMERAL.large ? 8 : 5)));
  const sizeW = Math.min(wanted, Math.max(room, onWhite + 3));
  const atW = capped ? sizeW / 2 + 2 : Math.max(sizeW / 2 + 1, Math.min(white.at, zone - sizeW / 2 - 0.5));
  const onBlack = clamp(Math.floor(Math.min(onWhite, 0.9 * blackW)), least, NUMERAL.most);
  const sizeB = Math.max(black.size, Math.min(keyW - 1, onBlack + (onBlack >= NUMERAL.large ? 6 : 4)));
  return {
    white: { numeral: onWhite, size: sizeW, at: atW },
    black: { numeral: onBlack, size: sizeB, at: Math.max(black.at, sizeB / 2 + 1.5) },
  };
}

const FLAG_HTML =
  `<div class="fh"><div class="fb" role="img"><span class="fm">${iconSvg('cross')}</span><span class="fn"></span></div>` +
  `<span class="fq">${iconSvg('tick', 'i-ok')}${iconSvg('q', 'i-miss')}</span>` +
  '<span class="fx"><b class="lbl"></b></span>' +
  '<span class="ffn" aria-hidden="true"></span>' +
  `<span class="fw">${iconSvg('next')}</span></div>` +
  '<svg class="ft" aria-hidden="true" focusable="false"><polyline class="ts"/><polygon class="tf"/><line class="tl"/></svg>';

/**
 * Makes the keyboards inside `root`: see the head of this file.
 * @param {HTMLElement} root
 * @param {{ onAction: (action: object) => void }} hooks
 * @returns {{ update: (state: { model: object, layout: object, display: object, letters: object | null }) => void,
 *   heard: (event: { level: number, notes: Array<{ midi: number, strength: number }> }) => void, destroy: () => void }}
 */
export function createKeys(root, { onAction }) {
  const doc = root.ownerDocument;
  let layout = null;
  let display = null;
  let letters = null;
  let lettered = false; // the panels were built for keys that carry letters
  let fingered = false; // and for marks and flags with the numbers of the fingers
  let panels = [];
  let shown = ''; // what the panels show: a step, a verdict, the step after
  let screenKeys = false; // the keys are an instrument
  let sounding = false; // they are one, or were when what a replay shows was played: what is heard is what is down
  let lastHeard = [];
  let practisedAll = []; // the hands that are practised, whichever keyboard shows them
  let asking = false; // the step in sight is to be struck, in Follow or Play along: a finger goes to the keys it asks for
  let origin = null; // where root lies in the window, and its scale; read when the first finger of a chord goes down
  let downNow = new Set(); // keys shown as down
  let alive = true;
  let inputWas = ''; // the source and its status at the last update
  let hushed = false; // play is paused with a microphone: what it hears lights nothing
  const held = new Map(); // pointer id -> { midi, el, captured, and where in its key the finger went down }
  const pressed = new Map(); // key -> how many pointers are on it

  const stamp = doc.createElement('template'); // where the markup of a name becomes an element
  const make = (parent, tag, cls) => {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    parent.append(el);
    return el;
  };
  const place = (el, rect) => {
    el.style.left = `${rect.x}px`;
    el.style.top = `${rect.y}px`;
    el.style.width = `${rect.w}px`;
    el.style.height = `${rect.h}px`;
  };

  // ---------------------------------------------------------------- building (once per Layout and Display)

  function buildPanel(panel, index) {
    const plan = display.windows[index];
    const keyW = panel.keyW;
    const from = Math.min(...plan.list.map((window) => window.low));
    const to = Math.max(...plan.list.map((window) => window.low + window.count - 1));
    const inside = (rect) => rectIn(rect, panel.rect);
    const hands = panel.hand === 'B' ? ['L', 'R'] : [panel.hand];
    const practised = hands.filter((hand) => practisedAll.includes(hand));

    const el = make(root, 'div', `kp${panel.hand === 'B' ? '' : ` hand-${panel.hand}`}${panel.context ? ' ctx' : ''}`);
    el.dataset.hand = panel.hand;
    if (layout.score) el.classList.add('with-score');
    place(el, rectIn(panel.rect, layout.hands));

    // What the picture is made of, all of it from the Layout: the keys, the shapes on them, the lamp row.
    const keyH = panel.keys.h - KEY_TOP;
    const black = keyBox(61, 0, keyW, keyH);
    const zone = keyH - black.h; // the stretch of a white key that no black key covers
    let markW = 2 * Math.min(keyW * 0.3, 13);
    let markAtW = Math.min(Math.max(keyW * 0.62, 13), Math.max(markW / 2 + 3, zone - markW / 2 - 1));
    // As wide as leaves the outline of a lit black key (view-keys.css --line) free at both sides.
    const markB = Math.min(2 * Math.max(3.4, black.w * 0.3), black.w - 2 * (1 + Math.min(2, keyW * 0.04)));
    const markAtB = Math.min(Math.max(black.w * 0.72, 8), Math.max(markB / 2 + 2, black.h - markB / 2 - 2));
    const lettersW = lettered && keyW >= LABEL.white && zone >= LABEL.zone;
    const octaves = !lettered && keyW >= LABEL.octave && zone >= LABEL.zone;
    // What the keys are called shows in their names: D is called D in every key a song can have.
    const nameOfC = display.names[62] === 'Re'
      ? () => '<b class="lbl sym">Do</b>'
      : (midi) => `<b class="lbl">C${midi / 12 - 1}</b>`;
    if (lettersW) {
      // The cap stands above the hand's shape, and both in the stretch the black keys leave clear.
      markW = Math.min(markW, zone - LABEL.cap - 9);
      markAtW = markW / 2 + 4;
    }
    const plain = { white: { size: markW, at: markAtW }, black: { size: markB, at: markAtB } };
    const numbers = fingered && numberedMarks({
      ...plain, keyW, zone, blackW: black.w, capped: lettersW,
      least: Math.min(layout.width, layout.height) >= NUMERAL.tablet ? NUMERAL.large : NUMERAL.least,
    });
    // The caps stand over the larger of the two, so that a cap has one place at every step.
    const topOf = (colour) => Math.max(...[plain, numbers || plain].map((marks) => marks[colour].at + marks[colour].size / 2));
    const lettersB = lettersW && black.w >= LABEL.black && black.h >= topOf('black') + LABEL.cap + 10;
    const feltGap = panel.lamps.h >= 10 ? 2 : 1;
    const feltH = Math.max(0, panel.lamps.h - feltGap);
    const lampFull = Math.max(1, feltH - 2);
    const vars = {
      '--kw': px(keyW), '--kh': px(keyH), '--bh': px(black.h),
      '--mw': px(markW), '--mb': px(markB), '--myw': px(markAtW), '--myb': px(markAtB),
      '--daw': `${dashAngle(markW)}deg`, '--dab': `${dashAngle(markB)}deg`,
      '--lw': px(lettersW ? topOf('white') + 3 + LABEL.cap / 2 : markAtW), '--lb': px(topOf('black') + 3 + LABEL.cap / 2),
      '--felt-y': px(panel.keys.h + feltGap), '--felt-h': px(feltH),
      ...(numbers && {
        '--nw': px(numbers.white.size), '--nb': px(numbers.black.size), '--nyw': px(numbers.white.at), '--nyb': px(numbers.black.at),
        '--figw': px(numbers.white.numeral), '--figb': px(numbers.black.numeral),
      }),
    };
    for (const [name, value] of Object.entries(vars)) el.style.setProperty(name, value);

    if (panel.band) {
      const band = make(el, 'div', 'kp-band');
      place(band, inside(panel.band));
      band.setAttribute('role', 'img');
      band.setAttribute('aria-label', `${panel.hand === 'R' ? 'Right' : 'Left'} hand${panel.context ? ', not practised' : ''}`);
      const size = Math.min(layout.type.label, Math.max(MIN_TEXT, panel.band.w - 6));
      // The shape stands under the letter where the block is tall enough for both.
      band.innerHTML = `<span class="lbl" style="--fs:${size}px">${panel.hand}</span>${panel.band.h >= size + 30 ? '<i></i>' : ''}`;
    }
    // Between two keyboards: a rule in the gap the Layout leaves under the upper one.
    const gap = panel.rect.h - panel.flags.h - panel.keys.h - panel.lamps.h - (panel.locator ? panel.locator.h : 0);
    if (index < layout.panels.length - 1 && gap >= 2) {
      const rule = make(el, 'div', 'kp-rule');
      rule.style.height = `${Math.min(3, gap)}px`;
    }

    const keysRect = inside(panel.keys);
    const board = make(el, 'div', 'kp-board');
    // A picture of what the flags and the sign say in words: there is nothing in it to read out.
    board.setAttribute('aria-hidden', 'true');
    place(board, { x: keysRect.x, y: keysRect.y, w: keysRect.w, h: panel.keys.h + panel.lamps.h });
    const slide = make(board, 'div', 'kp-slide');
    const total = (to - from + 1) * keyW;
    slide.style.width = px(total);
    const first = whiteKey(from);
    const last = whiteKey(to);
    let whites = '';
    let blacks = '';
    let lamps = '';
    for (let midi = first; midi <= last; midi++) {
      const box = keyBox(midi, from, keyW, keyH);
      if (box.black) {
        blacks += `<div class="k b" data-midi="${midi}" style="left:${px(box.x)};width:${px(box.w)}"></div>`;
        lamps += `<i class="lamp b" data-lamp="${midi}" style="left:${px(box.x)};width:${px(box.w)}"></i>`;
      } else {
        // A white key reaches one px under its neighbour, so that the line between two keys is one line.
        const octave = octaves && midi % 12 === 0 ? `<span class="kt oct" translate="no">${nameOfC(midi)}</span>` : '';
        const width = px(box.w + (midi === last ? 0 : 1));
        const cls = midi === 60 ? 'k w mc' : 'k w';
        whites += `<div class="${cls}" data-midi="${midi}" style="left:${px(box.x)};width:${width}">${octave}</div>`;
        lamps = `<i class="lamp" data-lamp="${midi}" style="left:${px(box.x + 2.5)};width:${px(box.w - 5)}"></i>${lamps}`;
      }
    }
    slide.innerHTML = `<div class="kp-back" style="height:${panel.keys.h}px"></div><div class="kp-felt"></div>${whites}${blacks}${lamps}`;
    make(board, 'div', 'kp-bar');
    const edgeLamps = { l: make(board, 'i', 'lamp-edge l'), r: make(board, 'i', 'lamp-edge r') };
    const keys = new Map();
    for (const key of slide.querySelectorAll('.k')) {
      keys.set(Number(key.dataset.midi), { el: key, base: key.className, mark: '', down: false });
    }
    const lampOf = new Map();
    for (const lamp of slide.querySelectorAll('.lamp')) lampOf.set(Number(lamp.dataset.lamp), { el: lamp, cls: lamp.className, state: '' });

    const built = {
      panel, hands, practised, plan, from, keyW, keyH, lampFull, lettersW, lettersB,
      slide, keys, lamps: lampOf, edgeLamps, edgeLit: { l: false, r: false }, lit: new Map(),
      low: NaN, shift: 0, nudge: 0, marked: new Map(), asked: new Set(), wrong: new Set(), letterEls: [],
      flagsEl: null, flags: new Map(), edgeEl: null, edge: null, locator: null,
      numeral: numbers ? Math.max(numbers.white.numeral, numbers.black.numeral) : 0,
    };

    if (panel.flags.h > 0) {
      built.flagsEl = make(el, 'div', 'kp-flags');
      place(built.flagsEl, inside(panel.flags));
      built.edgeEl = make(built.flagsEl, 'div', 'kp-edge');
      built.edgeEl.setAttribute('role', 'img');
      built.edgeEl.innerHTML = iconSvg('tri');
      // The flags a step can need are made now, so that a step makes none: a chord of each hand, as many held
      // names, a wrong key or two; and for the hand that is not practised, its chord.
      for (const hand of hands) {
        const chord = hand === 'R' ? layout.facts.chordRight : layout.facts.chordLeft;
        const groups = practised.includes(hand) ? { s: chord, h: chord, w: 2 } : { c: panel.context ? chord : 0 };
        for (const [group, count] of Object.entries(groups)) {
          for (let n = 1; n <= count; n++) makeFlag(built, `${hand}${group}${n}`);
        }
      }
    }

    if (panel.locator) {
      const rect = inside(panel.locator);
      const loc = make(el, 'div', 'kp-loc');
      loc.setAttribute('aria-hidden', 'true');
      place(loc, rect);
      const kw = rect.w / PIANO.white;
      // A low strip gets a lighter frame and underline, so that the keys still show inside the frame.
      const frame = rect.h < 18 ? 2 : 3;
      const under = rect.h < 18 ? 3 : 4;
      const stripH = rect.h - under - 2;
      loc.style.setProperty('--lf', `${frame}px`);
      loc.style.setProperty('--lu', `${under}px`);
      let d = '';
      const blackW = round1(kw * 0.6);
      for (let midi = PIANO.low; midi <= PIANO.high; midi++) {
        if (isBlackKey(midi)) d += `M${round1((whiteIndex(midi) + 1) * kw - kw * 0.3)} 1h${blackW}v${round1(stripH * 0.56)}h${-blackW}z`;
      }
      loc.innerHTML =
        `<svg width="${rect.w}" height="${rect.h}" viewBox="0 0 ${rect.w} ${rect.h}" aria-hidden="true" focusable="false">` +
        `<rect class="loc-w" x="0.75" y="1" width="${rect.w - 1.5}" height="${stripH}"/><path class="loc-b" d="${d}"/></svg>` +
        '<i class="loc-veil l"></i><i class="loc-veil r"></i><i class="loc-other"></i><i class="loc-own"></i><i class="loc-c"></i>';
      const own = loc.querySelector('.loc-own');
      own.style.width = px(panel.white * kw);
      own.style.height = `${stripH + 2}px`;
      for (const veil of loc.querySelectorAll('.loc-veil')) veil.style.height = `${stripH + 2}px`;
      const other = loc.querySelector('.loc-other');
      const otherPanel = layout.panels.length === 2 ? layout.panels[1 - index] : null;
      if (otherPanel) {
        other.style.width = px(otherPanel.white * kw);
        other.style.height = `${stripH}px`;
      } else {
        other.remove();
      }
      loc.querySelector('.loc-c').style.left = px((whiteIndex(60) + 0.5) * kw - 5);
      built.locator = {
        kw, width: rect.w, own, other: otherPanel ? other : null, otherLow: NaN,
        veilL: loc.querySelector('.loc-veil.l'), veilR: loc.querySelector('.loc-veil.r'),
      };
    }
    return built;
  }

  function makeFlag(p, slot) {
    const el = doc.createElement('div');
    el.className = 'fg off';
    el.dataset.slot = slot;
    el.innerHTML = FLAG_HTML;
    p.flagsEl.append(el);
    const node = {
      el, cls: 'fg', off: true, size: 0, pad: 0, name: '', names: new Map(), label: '', x: '', stand: 0, tail: '', count: 0, countSize: 0,
      block: el.querySelector('.fb'), nameEl: el.querySelector('.fn'),
      countEl: el.querySelector('.fx'), countText: el.querySelector('.fx .lbl'), number: '', numberEl: el.querySelector('.ffn'),
      fill: el.querySelector('.tf'), edge: el.querySelector('.ts'), stem: el.querySelector('.tl'),
    };
    p.flags.set(slot, node);
    return node;
  }

  function build() {
    root.replaceChildren();
    origin = null;
    practisedAll = display.chart.hands === 'both' ? ['L', 'R'] : [display.chart.hands === 'right' ? 'R' : 'L'];
    panels = layout.panels.map(buildPanel);
    shown = '';
    downNow = new Set();
    relabel();
    rehold();
  }

  // A finger that was on a key of the old pictures stays on the same key of the new ones. Where that key is no
  // longer drawn, or the finger has gone, the key comes up: after the update, since an action must not be sent
  // from inside one.
  function rehold() {
    const lost = [];
    for (const [pointerId, entry] of held) {
      const p = panels.find((one) => one.keys.has(entry.midi));
      entry.captured = false;
      entry.ox = NaN; // the new key is another size: only lifting the finger lets it go
      entry.el = p ? p.keys.get(entry.midi).el : null;
      try {
        if (entry.el) {
          entry.el.setPointerCapture(pointerId);
          entry.captured = true;
        }
      } catch {
        // The pointer is no longer down.
      }
      if (!entry.captured) lost.push(pointerId);
    }
    letGo(lost, !screenKeys);
  }

  // Lets go of the keys under these pointers, once the update is over.
  function letGo(pointerIds, silent) {
    if (!pointerIds.length) return;
    Promise.resolve().then(() => {
      if (!alive) return;
      for (const pointerId of pointerIds) release(pointerId, silent);
      showDown();
    });
  }

  // The caps of the computer keys, on the keys they play. Made again only when the rows are moved.
  function relabel() {
    for (const p of panels) {
      for (const cap of p.letterEls) cap.remove();
      p.letterEls = [];
      if (!letters || !p.lettersW) continue;
      for (const [midi, text] of letters.byMidi) {
        const key = p.keys.get(midi);
        if (!key || (isBlackKey(midi) && !p.lettersB)) continue;
        const cap = make(key.el, 'span', 'kt let');
        make(cap, 'b').textContent = text;
        p.letterEls.push(cap);
      }
    }
  }

  // ---------------------------------------------------------------- a step

  const classOf = (key) => `${key.base}${key.mark ? ` ${key.mark}` : ''}${key.down ? ' down' : ''}`;

  function markKeys(p, marks) {
    const next = new Map();
    const of = (...kinds) => new Set([...marks].filter(([, mark]) => kinds.includes(mark.kind)).map(([midi]) => midi));
    p.asked = of('strike', 'miss');
    p.wrong = of('wrong');
    for (const [midi, mark] of marks) {
      const key = p.keys.get(midi);
      if (!key) continue;
      const number = mark.finger && NUMBERED.has(mark.kind) ? ` num f${mark.finger}` : '';
      const cls = `on ${MARK_CLASS[mark.kind]} hand-${mark.hand}${number}`;
      next.set(midi, cls);
      if (key.mark === cls) continue;
      key.mark = cls;
      key.el.className = classOf(key);
    }
    for (const midi of p.marked.keys()) {
      if (next.has(midi)) continue;
      const key = p.keys.get(midi);
      key.mark = '';
      key.el.className = classOf(key);
    }
    p.marked = next;
  }

  function drawFlag(node, flag) {
    const counted = flag.count ? ` count-${flag.countAt < 0 ? 'l' : flag.countAt > 0 ? 'r' : 'o'}` : '';
    const way = flag.way ? (flag.way < 0 ? ' way-l' : ' way-r') : '';
    const cls = `fg ${flag.kind} hand-${flag.hand}${counted}${way}${flag.number ? ` num f${flag.finger}` : ''}`;
    if (node.cls !== cls || node.off) {
      node.cls = cls;
      node.off = false;
      node.el.className = cls;
    }
    if (node.size !== flag.size) {
      node.size = flag.size;
      node.el.style.fontSize = `${flag.size}px`;
    }
    if (node.pad !== flag.pad) {
      node.pad = flag.pad;
      node.block.style.setProperty('--pad', `${flag.pad}em`);
    }
    if (node.name !== flag.name) {
      node.name = flag.name;
      // A flag keeps every name it has shown: the next time, the drawing is put back and nothing is parsed.
      let drawn = node.names.get(flag.name);
      if (!drawn) {
        stamp.innerHTML = nameSvg(flag.name, { label: null });
        drawn = stamp.content.firstChild;
        node.names.set(flag.name, drawn);
      }
      if (drawn) node.nameEl.replaceChildren(drawn);
      else node.nameEl.replaceChildren();
    }
    const label = flagLabel(flag);
    if (node.label !== label) {
      node.label = label;
      node.block.setAttribute('aria-label', label);
    }
    const x = `translateX(${px(flag.left)})`;
    if (node.x !== x) {
      node.x = x;
      node.el.style.transform = x;
    }
    if (node.stand !== flag.stand) {
      node.stand = flag.stand;
      node.el.style.setProperty('--stand', px(flag.stand));
    }
    const tail = tailPoints(flag);
    const key = tail.stem ? tail.stem.join(' ') : `${tail.fill}|${tail.edge}`;
    if (node.tail !== key) {
      node.tail = key;
      if (tail.stem) {
        ['x1', 'y1', 'x2', 'y2'].forEach((name, i) => node.stem.setAttribute(name, tail.stem[i]));
      } else {
        node.fill.setAttribute('points', tail.fill);
        node.edge.setAttribute('points', tail.edge);
      }
    }
    if (node.count !== flag.count || node.countSize !== flag.countSize) {
      node.count = flag.count;
      node.countSize = flag.countSize;
      if (flag.count) {
        node.countText.textContent = `${flag.kind === 'wrong' ? '+' : '\u00d7'}${flag.count}`;
        node.countEl.style.setProperty('--fs', `${flag.countSize}px`);
      }
    }
    if (flag.number) {
      const { box, numeral, top } = flag.number;
      const number = `${box} ${numeral} ${top}`;
      // (Which figure it is the class says: that is all that changes at most steps, and cheaper than a new text.)
      if (node.number !== number) {
        node.number = number;
        for (const [name, value] of [['--m', box], ['--fig', numeral], ['--top', top]]) node.numberEl.style.setProperty(name, px(value));
      }
    }
  }

  function drawFlags(p, flags) {
    const used = new Set();
    for (const flag of flags) {
      used.add(flag.slot);
      drawFlag(p.flags.get(flag.slot) || makeFlag(p, flag.slot), flag);
    }
    // A flag that is not wanted keeps what it showed and is only hidden: showing it again costs one class.
    for (const [slot, node] of p.flags) {
      if (used.has(slot) || node.off) continue;
      node.off = true;
      node.el.className = `${node.cls} off`;
    }
  }

  // Moves a panel's picture to a window. The strip moves by whole pixels, so that the lines of the keys stay
  // sharp; `nudge` is what that leaves between the picture and the exact place.
  function moveTo(p, low) {
    if (low === p.low) return false;
    p.low = low;
    const exact = (low - p.from) * p.keyW;
    const shift = Math.round(exact);
    p.shift = shift;
    p.nudge = shift - exact;
    p.slide.style.transform = `translateX(${-shift}px)`;
    if (p.locator) {
      const { kw, width, own, veilL, veilR } = p.locator;
      own.style.transform = `translateX(${px(low * kw)})`;
      veilL.style.transform = `translateX(${px(low * kw - width)})`;
      veilR.style.transform = `translateX(${px((low + p.panel.white) * kw)})`;
    }
    return true;
  }

  function drawStep(model) {
    const practice = model.practice;
    const steps = display.steps;
    const count = steps.length;
    if (!count) return;
    // Behind the last step of a stretch nothing is asked: the keyboards stay as that step left them, unmarked.
    const done = practice.state === 'finished' || practice.step >= count;
    const last = Math.min(done && practice.range ? practice.range.to : count, count - 1);
    const at = clamp(Math.round(practice.step) || 0, 0, Math.max(0, last));
    const verdict = practice.verdict || { kind: 'none', have: [], missing: [], wrong: [] };
    const after = done ? -1 : nextStep({ step: at, range: practice.range }, count, Boolean(model.settings && model.settings.loop));
    const key = `${at}|${done}|${after}|${verdict.kind}|${verdict.have}|${verdict.missing}|${verdict.wrong}`;
    if (key === shown) return;
    shown = key;
    const step = done ? null : steps[at];
    const next = after >= 0 ? steps[after] : null;
    const windows = panels.map((p) => p.plan.list[p.plan.at[at]] || p.plan.list[0]);
    const shows = (hand, midi) => panels.some((p, i) => p.practised.includes(hand) && !beyondWindow(midi, windows[i].low, p.panel.white));
    let moved = false;
    const rows = []; // what stands over each keyboard
    panels.forEach((p, i) => {
      const { low, count: whites } = windows[i];
      if (moveTo(p, low)) moved = true;
      if (p.locator && p.locator.other && windows[1 - i].low !== p.locator.otherLow) {
        p.locator.otherLow = windows[1 - i].low;
        p.locator.other.style.transform = `translateX(${px(p.locator.otherLow * p.locator.kw)})`;
      }
      const marks = keyMarks({ step, next, verdict, hands: p.hands, practised: practisedAll, shows, fingers: fingered });
      markKeys(p, marks);
      if (!p.flagsEl) return;
      const edge = p.panel.context ? null : edgeSide(next, p.practised, low, whites);
      if (edge !== p.edge) {
        p.edge = edge;
        p.edgeEl.className = `kp-edge${edge ? (edge === 'left' ? ' l' : ' r') : ''}`;
        if (edge) p.edgeEl.setAttribute('aria-label', `The next keys are further ${edge}`);
      }
      const counts = {};
      if (step) {
        for (const hand of p.practised) counts[hand] = step[hand] ? step[hand].run.length - step[hand].run.index : 0;
      }
      const { panel, nudge, numeral } = p;
      rows.push({ p, input: { layout, panel, low, marks, names: display.names, counts, edge, nudge, numeral } });
    });
    // Every wrong flag in sight has one size, that of the fuller row: two sizes would look like two kinds of mistake.
    let plans = rows.map(({ input }) => planFlags(input));
    const wrongs = plans.flat().filter((flag) => flag.kind === 'wrong').map((flag) => flag.size);
    const wrongSize = Math.min(...wrongs);
    if (wrongs.some((size) => size > wrongSize)) plans = rows.map(({ input }) => planFlags({ ...input, wrongSize }));
    rows.forEach(({ p }, i) => drawFlags(p, plans[i]));
    // A lamp belongs to a key, and which keyboard shows a key changes with its window; a wrong key's lamp is red.
    if (moved || lastHeard.length) light(lastHeard);
  }

  // ---------------------------------------------------------------- what is heard

  function setLamp(lamp, state, share) {
    if (lamp.state === state) return;
    lamp.state = state;
    lamp.el.className = state ? `${lamp.cls} on${state[0] === 'b' ? ' bad' : ''}` : lamp.cls;
    if (state) lamp.el.style.transform = `scaleY(${share})`;
  }

  function light(notes) {
    const wanted = panels.map(() => new Map());
    const ends = panels.map(() => ({ l: false, r: false }));
    for (const note of notes) {
      const midi = note.midi;
      const wrong = panels.some((p) => p.wrong.has(midi)); // its lamp is red, and lit where the key is red
      let seen = false;
      let nearest = -1;
      let least = Infinity;
      let side = 'l';
      panels.forEach((p, i) => {
        if (!Number.isFinite(p.low)) return;
        const centre = keyBox(midi, p.low, p.keyW).centre;
        const width = p.panel.keys.w;
        if (centre >= 0 && centre <= width && p.lamps.has(midi)) {
          seen = true;
          if (wrong && !p.wrong.has(midi)) return;
          // The share is kept to a twentieth, so that a lamp is not touched for a change nobody sees.
          const share = Math.round(lampShare(note.strength, p.lampFull) * 20) / 20;
          wanted[i].set(midi, { state: `${wrong ? 'b' : 'g'}${share}`, share });
          return;
        }
        const distance = centre < 0 ? -centre : centre - width;
        if (distance < least) {
          least = distance;
          nearest = i;
          side = centre < 0 ? 'l' : 'r';
        }
      });
      if (!seen && nearest >= 0) ends[nearest][side] = true;
    }
    panels.forEach((p, i) => {
      for (const [midi, lamp] of p.lit) {
        if (!wanted[i].has(midi)) setLamp(lamp, '', 0);
      }
      const lit = new Map();
      for (const [midi, want] of wanted[i]) {
        const lamp = p.lamps.get(midi);
        setLamp(lamp, want.state, want.share);
        lit.set(midi, lamp);
      }
      p.lit = lit;
      for (const end of ['l', 'r']) {
        if (p.edgeLit[end] === ends[i][end]) continue;
        p.edgeLit[end] = ends[i][end];
        p.edgeLamps[end].className = `lamp-edge ${end}${ends[i][end] ? ' on' : ''}`;
      }
    });
  }

  // ---------------------------------------------------------------- the keys as an instrument

  function showDown() {
    const next = new Set(pressed.keys());
    // With the screen keys as input what is heard is exactly what is down, the letter rows included.
    if (sounding) for (const note of lastHeard) next.add(note.midi);
    const paint = (midi, on) => {
      for (const p of panels) {
        const key = p.keys.get(midi);
        if (!key || key.down === on) continue;
        key.down = on;
        key.el.className = classOf(key);
      }
    };
    for (const midi of downNow) if (!next.has(midi)) paint(midi, false);
    for (const midi of next) if (!downNow.has(midi)) paint(midi, true);
    downNow = next;
  }

  function release(pointerId, silent) {
    const entry = held.get(pointerId);
    if (!entry) return;
    held.delete(pointerId);
    try {
      if (entry.captured && entry.el && entry.el.hasPointerCapture(pointerId)) entry.el.releasePointerCapture(pointerId);
    } catch {
      // The key is gone, or the pointer is: there is nothing left to let go of.
    }
    const fingers = (pressed.get(entry.midi) || 1) - 1;
    if (fingers > 0) {
      pressed.set(entry.midi, fingers);
      return;
    }
    pressed.delete(entry.midi);
    if (!silent) onAction({ type: 'key', midi: entry.midi, down: false, velocity: 0 });
  }

  function releaseAll(silent) {
    for (const pointerId of [...held.keys()]) release(pointerId, silent);
  }

  // The place of a pointer in a keyboard picture, px from the top left corner of its first key. Reading where root lies
  // makes the browser lay the page out, so it is read once for all the fingers of a chord.
  function pointIn(p, event) {
    if (!origin) {
      const box = root.getBoundingClientRect();
      origin = { x: box.left, y: box.top, scale: box.width / layout.hands.w || 1 };
    }
    const board = rectIn(p.panel.keys, layout.hands);
    return {
      x: (event.clientX - origin.x) / origin.scale - board.x + p.shift,
      y: (event.clientY - origin.y) / origin.scale - board.y - KEY_TOP,
    };
  }

  // What a pointer that goes down strikes: the keyboard, the key, and the place of the point in the keyboard's picture
  // (null while that is not known); null for nothing. That is the key under it; but a finger that lands near a key still
  // asked for, and not down yet, strikes that one (askedNear).
  function struck(event) {
    const el = event.target && event.target.closest ? event.target.closest('.k') : null;
    const under = el ? Number(el.dataset.midi) : NaN;
    const drawn = asking && (event.pointerType === 'touch' || event.pointerType === 'pen');
    const p = panels.find((one) => {
      if (el) return one.keys.has(under) && one.keys.get(under).el === el;
      return drawn && Math.abs(pointIn(one, event).y - one.keyH / 2) <= one.keyH / 2 + REACH;
    });
    if (!p) return null;
    const point = pointIn(p, event);
    if (el) {
      const { x, w, h } = keyBox(under, p.from, p.keyW, p.keyH);
      const sliding = point.x < x - 2 || point.x > x + w + 2 || point.y < -2 || point.y > h + 2;
      if (sliding) return { p, midi: under, point: null }; // the picture is on the way to its place
    }
    const asked = drawn ? [...p.asked].filter((midi) => !pressed.has(midi)) : [];
    const near = askedNear(point, asked, { low: p.from, keyW: p.keyW, keyH: p.keyH });
    if (near === null && !el) return null;
    return { p, midi: near === null ? under : near, point };
  }

  function onPointerDown(event) {
    if (!screenKeys || (event.pointerType === 'mouse' && event.button !== 0)) return;
    if (!held.size) origin = null;
    const hit = struck(event);
    if (!hit) return;
    const { midi, p, point } = hit;
    const { el } = p.keys.get(midi);
    // No text is selected, nothing is dragged, and nothing takes the focus.
    event.preventDefault();
    release(event.pointerId, false);
    let captured = false;
    try {
      el.setPointerCapture(event.pointerId);
      captured = true;
    } catch {
      // Without capture the key comes up when the pointer leaves it (onPointerOut).
    }
    const box = keyBox(midi, p.from, p.keyW, p.keyH);
    held.set(event.pointerId, {
      midi, el, captured, w: box.w, h: box.h, x0: event.clientX, y0: event.clientY,
      // A finger that was drawn to its key from beside it counts as being at its edge.
      ox: point ? clamp(point.x - box.x, 0, box.w) : NaN, oy: point ? clamp(point.y, 0, box.h) : NaN,
    });
    const fingers = pressed.get(midi) || 0;
    pressed.set(midi, fingers + 1);
    if (!fingers) onAction({ type: 'key', midi, down: true, velocity: touchVelocity(point ? point.y : NaN, box.h) });
    showDown();
  }

  // A captured pointer never leaves its key as far as the browser is concerned: where the finger is, is worked
  // out from where it went down and how far it has moved since.
  function onPointerMove(event) {
    const entry = held.get(event.pointerId);
    if (!entry || !Number.isFinite(entry.ox)) return;
    const x = entry.ox + event.clientX - entry.x0;
    const y = entry.oy + event.clientY - entry.y0;
    if (x >= -LEAVE && x <= entry.w + LEAVE && y >= -LEAVE && y <= entry.h + LEAVE) return;
    release(event.pointerId, !screenKeys);
    showDown();
  }

  function onPointerEnd(event) {
    if (!held.has(event.pointerId)) return;
    release(event.pointerId, !screenKeys);
    showDown();
  }

  function onPointerOut(event) {
    const entry = held.get(event.pointerId);
    if (!entry || entry.captured || event.target !== entry.el) return;
    release(event.pointerId, !screenKeys);
    showDown();
  }

  // A long press on a key is a held note, not a wish for a menu.
  function onContextMenu(event) {
    if (screenKeys && event.target && event.target.closest && event.target.closest('.k')) event.preventDefault();
  }

  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('pointermove', onPointerMove);
  root.addEventListener('pointerup', onPointerEnd);
  root.addEventListener('pointercancel', onPointerEnd);
  root.addEventListener('lostpointercapture', onPointerEnd);
  root.addEventListener('pointerout', onPointerOut);
  root.addEventListener('contextmenu', onContextMenu);

  return {
    update(state) {
      const model = state && state.model;
      if (!model || !model.practice || !state.layout || !state.display) return;
      const { source, status } = model.input || { source: 'none', status: 'off' };
      sounding = source === 'keys';
      const playing = sounding && !model.replay;
      if (playing !== screenKeys) {
        screenKeys = playing;
        root.classList.toggle('play', playing);
        // The app is told of the keys that come up because a replay opens. With another input they say nothing, not even that a finger
        // lifted.
        if (model.replay) letGo([...held.keys()], false);
        else if (!playing) releaseAll(true);
      }
      const { state: play } = model.practice;
      asking = (play === 'playing' || play === 'countin') && Boolean(model.settings) && model.settings.mode !== 'listen';
      root.classList.toggle('paused', play === 'paused');
      const wantsLetters = Boolean(state.letters);
      const wantsFingers = Boolean(model.settings && model.settings.fingers);
      const isOther = state.layout !== layout || state.display !== display;
      if (isOther || wantsLetters !== lettered || wantsFingers !== fingered) {
        layout = state.layout;
        display = state.display;
        letters = state.letters || null;
        lettered = wantsLetters;
        fingered = wantsFingers;
        build();
      } else if ((state.letters || null) !== letters) {
        letters = state.letters || null;
        relabel();
      }
      drawStep(model);
      // A microphone that stops listening reports nothing more: what it heard last must not stay lit, nor what it hears
      // while play is paused. (Keys and a MIDI keyboard report every key that goes down or comes up, whatever their status.)
      const struck = source === 'keys' || source === 'midi';
      const stopped = !struck && status !== 'listening' && `${source}|${status}` !== inputWas;
      inputWas = `${source}|${status}`;
      hushed = !struck && play === 'paused';
      if ((stopped || hushed) && lastHeard.length) {
        lastHeard = [];
        light(lastHeard);
      }
      showDown();
    },
    heard(event) {
      const notes = !hushed && event && Array.isArray(event.notes) ? event.notes : [];
      lastHeard = notes.filter((note) => note && Number.isFinite(note.midi));
      if (!panels.length) return;
      light(lastHeard);
      if (sounding) showDown();
    },
    destroy() {
      releaseAll(false);
      alive = false;
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerup', onPointerEnd);
      root.removeEventListener('pointercancel', onPointerEnd);
      root.removeEventListener('lostpointercapture', onPointerEnd);
      root.removeEventListener('pointerout', onPointerOut);
      root.removeEventListener('contextmenu', onContextMenu);
      root.classList.remove('play', 'paused');
      root.replaceChildren();
      panels = [];
      layout = null;
      display = null;
    },
  };
}

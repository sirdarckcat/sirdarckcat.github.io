/**
 * view-board.js: A KEYBOARD ON A PAGE. One keyboard of the practice screen, across the page, with a few keys flagged:
 * the sound check asks for its keys on it, and the start page shows on it what the playing begins with.
 *
 * view-keys.js draws whatever a Layout and a Display tell it to. boardFor makes the two for one keyboard, a few steps and
 * the room a page has, so that keys, flags and lamps are the same drawing on every screen.
 */

import { isBlackKey } from './theory.js';
import { PIANO, whiteIndex } from './view-data.js';
import { NAME_HEIGHT, nameWidth } from './view-glyphs.js';
import { createKeys } from './view-keys.js';
import { FLAG, MIN_TEXT } from './view-layout.js';

const MIDDLE_C = 60;
const KEY_LIKED = 30; // px: view-keys.js writes the octave on white keys of this width
const KEY_LEAST = 14; // px: narrower white keys are lines at arm's length; the practice screen has the same limit
const KEY_SHAPE = 6.5; // a white key is about as many times as long as it is wide
const NAME_MOST = 120; // px: about the size of the names on the practice screen of a large window ...
const NAME_SHARE = 0.25; // ... and of a phone, in widths of the window

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));

// The white keys a set of keys lies on or between, by their index: the first and the last.
function spanOf(keys) {
  const low = Math.min(...keys);
  const high = Math.max(...keys);
  return [whiteIndex(low), whiteIndex(high) + (isBlackKey(high) ? 1 : 0)];
}

/**
 * Which stretch of the piano is in the picture at every step. Middle C, from which a key is counted, is in it with the
 * keys of the step wherever a stretch can hold both, and the picture moves as seldom and as little as that allows.
 * @param {number[][]} sets  for every step the keys that have to be in the picture
 * @param {number} white  how many white keys the picture shows
 * @returns {number[]} for every step the index of the first white key shown (view-data.js whiteIndex)
 */
export function boardWindows(sets, white) {
  const spans = sets.map((keys) => {
    const counted = spanOf([...keys, MIDDLE_C]);
    return counted[1] - counted[0] < white ? counted : spanOf(keys);
  });
  let [from, to] = spans[0];
  for (const [a, b] of spans) {
    if (Math.max(to, b) - Math.min(from, a) >= white) break;
    from = Math.min(from, a);
    to = Math.max(to, b);
  }
  let low = clamp(from - Math.floor((white - 1 - (to - from)) / 2), 0, PIANO.white - white);
  return spans.map(([a, b]) => {
    // A key more than is needed at the end the picture moves to, where there is room for one.
    if (b >= low + white) low = Math.min(a, b - white + 2, PIANO.white - white);
    else if (a < low) low = Math.max(b - white + 1, a - 1, 0);
    return low;
  });
}

// The row a flag stands in, as view-layout.js reckons it for the practice screen: the pointer, the block, a badge over it.
const tailOf = (size) => clamp(Math.round(size * 0.14), 8, 18);
const rowOf = (size) => Math.ceil(size * (NAME_HEIGHT + 2 * FLAG.padY) + 2 * FLAG.border + tailOf(size) + FLAG.badge);

/**
 * The Layout and the Display of one keyboard for a page.
 * @param {object} what
 * @param {number} what.height  px there are for it, its flags and its lamps. It takes no more, and less where its keys
 *   and names have reached their full size
 * @param {'both' | 'right' | 'left'} what.hands  the hands that are asked for something
 * @param {Array<{ L: number[], R: number[], must?: number[] }>} what.asks  for every step the keys each hand is asked for,
 *   from low to high; `must`: those that have to be in the picture where it cannot hold them all (all of them, when left
 *   out); the others are then left out where it does not reach them
 * @param {string[]} what.names  how every key is called (Display.names)
 * @param {Array<Record<number, string>>} [what.ways]  how those keys are called in every way the page has to choose from: it is as
 *   high in each of them, so that what stands under it, the choice itself, does not move
 * @param {boolean} [what.whole]  every key asked for is in the picture, however narrow that makes the keys: a chord that is to be
 *   struck, of both hands on a phone. Else none is narrower than it should be, and those that have no room are left out
 * @param {import('./view-layout.js').Layout} what.view  the Layout of the view: it stands between its margins
 * @returns {{ height: number, layout: object, display: object }} `height`: px it takes; `layout` and `display`: what
 *   view-keys.js reads of a Layout and a Display
 */
export function boardFor({ height, hands, asks, names, ways = [], whole = false, view }) {
  const width = view.width - 2 * view.margin;
  const all = asks.map((ask) => [...ask.L, ...ask.R]);
  const [first, last] = spanOf([...all.flat(), MIDDLE_C]);
  // As many keys as are liked, or as many as hold every key asked for and one more at each end, as far as that leaves
  // each the width it needs.
  const most = whole ? PIANO.white : Math.floor(width / KEY_LEAST);
  const white = clamp(Math.floor(width / KEY_LIKED), Math.min(last - first + 3, most), PIANO.white);
  const keyW = width / white;
  const lows = boardWindows(asks.map(({ must }, i) => {
    const [from, to] = spanOf(all[i]);
    return must && to - from >= white ? must : all[i];
  }), white);
  const steps = asks.map((ask, i) => {
    const part = (hand) => {
      const keys = ask[hand].filter((key) => {
        const [a, b] = spanOf([key]);
        return a >= lows[i] && b < lows[i] + white;
      });
      return keys.length ? { keys, names: keys.map((key) => names[key]), run: { index: 0, length: 1 } } : null;
    };
    return { R: part('R'), L: part('L'), holds: { R: [], L: [] }, context: [] };
  });

  const lamps = clamp(Math.round(height * 0.05), 7, 14);
  const locator = white < PIANO.white && height >= 200 ? clamp(Math.round(height * 0.08), 15, 24) : 0;
  const room = height - lamps - locator;
  const least = Math.round(Math.min(room * 0.4, Math.max(90, keyW * KEY_SHAPE)));
  // The names of a step stand side by side, all of one size.
  const widthAt = (step, size, called) => ['L', 'R']
    .flatMap((hand) => (step[hand] ? step[hand].keys : []))
    .reduce((sum, key) => sum + (nameWidth(called[key]) + 2 * FLAG.padX) * size + 2 * FLAG.border + FLAG.gap, 0);
  const sizeFor = (called) => {
    let size = Math.floor(Math.min(NAME_MOST, width * NAME_SHARE));
    while (size > MIN_TEXT && (rowOf(size) > room - least || steps.some((step) => widthAt(step, size, called) > width))) size -= 1;
    return size;
  };
  const size = sizeFor(names);
  const flags = rowOf(size);
  // What the flags are lower by than they are with shorter names, the keys have.
  const keys = least + Math.max(flags, ...ways.map((called) => rowOf(sizeFor(called)))) - flags;

  const total = flags + keys + lamps + locator;
  const rect = (y, h) => ({ x: view.margin, y, w: width, h });
  const atOnce = (hand) => Math.max(...steps.map((step) => (step[hand] ? step[hand].keys.length : 0)));
  const list = [...new Set(lows)].map((low) => ({ low, count: white }));
  return {
    height: total,
    layout: {
      width: view.width,
      height: view.height,
      type: view.type,
      facts: { chordRight: atOnce('R'), chordLeft: atOnce('L'), names: view.facts.names },
      flag: { single: size, chord: size, hold: MIN_TEXT, wrong: size, min: MIN_TEXT, tail: tailOf(size), row: flags },
      hands: rect(0, total),
      panels: [{
        hand: 'B',
        context: false,
        rect: rect(0, total),
        band: null,
        flags: rect(0, flags),
        keys: rect(flags, keys),
        lamps: rect(flags + keys, lamps),
        locator: locator ? rect(flags + keys + lamps, locator) : null,
        white,
        keyW,
      }],
    },
    display: { chart: { hands }, names, windows: [{ list, at: lows.map((low) => list.findIndex((one) => one.low === low)) }], steps },
  };
}

/**
 * Puts a keyboard into an element of a page. It is there to be looked at: view-keys.js answers a finger only while the
 * screen keys are the input, and then no page shows a keyboard.
 * @param {HTMLElement} box  an empty element
 * @returns {{ show: (board: object, at: { step: number, verdict: object, input: object }) => void,
 *   heard: (event: { level: number, notes: Array<{ midi: number, strength: number }> }) => void, destroy: () => void }}
 *   `show`: a board of boardFor at one of its steps, every key flagged as `verdict` (a Verdict of model.js) has it;
 *   `input` is `model.input`
 */
export function createBoard(box) {
  const el = box.ownerDocument.createElement('div');
  el.className = 'part part-keys';
  box.append(el);
  const keys = createKeys(el, { onAction() {} });
  return {
    show({ height, layout, display }, { step, verdict, input }) {
      box.style.height = `${height}px`;
      const place = { '--x': layout.hands.x, '--y': 0, '--w': layout.hands.w, '--h': height };
      for (const [name, value] of Object.entries(place)) el.style.setProperty(name, `${value}px`);
      // The step is all there is of its stretch: what is asked for next would only draw the eye from it.
      const practice = { step, state: 'playing', range: { from: step, to: step }, verdict };
      keys.update({ model: { practice, settings: { loop: false }, input }, layout, display, letters: null });
    },
    heard: keys.heard,
    destroy: keys.destroy,
  };
}

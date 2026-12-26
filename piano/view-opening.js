/**
 * view-opening.js: THE FIRST BARS ON THE START PAGE. The sheet of the practice screen (view-score.js), low and across the page,
 * with the bars that playing begins with. It stands there when the part is shown as sheet music, in the place where
 * view-board.js otherwise shows the keys they begin with.
 */

import { createScore, scoreFacts, scoreFor, scoreReady, scoreState } from './score-load.js';

const LIKED = 12; // px between two lines of a staff: about what the practice screen has in the windows with room for this
const LEAST = 190; // px: in less than this one bar for both hands has room, and not a few. A lower sheet is one of this height
// made smaller: it is there to be looked at, and nobody plays from it.

const made = new WeakMap(); // chart -> the last sheet with notes that was laid out for it

/**
 * @typedef {object} Opening
 * @property {number} width  of the sheet, px
 * @property {number} height
 * @property {number} scale  what `score` says is drawn, and made smaller by this
 * @property {import('./score-layout.js').ScoreLayout | null} score  null for an empty sheet: the notes are still on their way
 */

/**
 * Lays the first bars out.
 * @param {number} width  px there are for them
 * @param {number} height
 * @param {import('./chart.js').Chart} chart
 * @returns {Opening | null} the same object for the same question; null where not even one bar can be read in so little room,
 *   or where sheet music could not be fetched
 */
export function openingFor(width, height, chart) {
  if (scoreState() === 'failed') return null;
  if (!scoreReady(chart)) return { width, height, scale: 1, score: null };
  let last = made.get(chart);
  if (!last || last.width !== width || last.height !== height) {
    const scale = Math.min(1, height / LEAST);
    const score = scoreFor(Math.ceil(width / scale), Math.max(height, LEAST), scoreFacts(chart), { like: LIKED });
    last = { width, height, scale, score };
    made.set(chart, last);
  }
  return last.score && last;
}

/**
 * Puts the sheet into an element of a page. It is there to be looked at and answers no finger.
 * @param {HTMLElement} box  an empty element
 * @returns {{ show: (sheet: Opening, what: { step: number, display: object, names: 'letters' | 'solfege' }) => void, destroy: () => void }}
 *   `show`: from the bar of `step` on, on which that step is the one to play; `display`: the Display of the song (view-data.js)
 */
export function createOpening(box) {
  const [paper, el] = ['st-sheet', 'part part-score'].map((className) => {
    return Object.assign(box.ownerDocument.createElement('div'), { className });
  });
  paper.append(el);
  box.append(paper);
  const part = createScore(el, { onAction() {} });
  let shown = []; // what the part was last drawn from
  return {
    show(sheet, { step, display, names }) {
      if ([sheet, step, display].every((one, i) => one === shown[i])) return;
      shown = [sheet, step, display];
      const { width, height, scale, score } = sheet;
      const { w, h } = score || { w: width, h: height };
      const place = { '--x': 0, '--y': 0, '--w': w, '--h': h };
      for (const [name, value] of Object.entries(place)) el.style.setProperty(name, `${value}px`);
      el.style.setProperty('--scale', scale);
      box.style.height = `${height}px`;
      if (!score) return;
      const practice = {
        step, state: 'playing', countIn: null, range: { from: step, to: display.steps.length - 1 }, results: [], revision: 0,
        verdict: { kind: 'waiting', have: [], missing: [], wrong: [] },
      };
      const settings = { mode: 'follow', loop: false, names };
      part.update({ model: { practice, settings, input: { source: 'none' } }, layout: sheet, display, letters: null });
    },
    destroy: part.destroy,
  };
}

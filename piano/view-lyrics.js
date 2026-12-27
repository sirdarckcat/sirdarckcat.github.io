// view-lyrics.js: the words of the song, in a band under the music: the line that is sung now and, where the Layout has a place
// for it, the one after it.
//
// What it promises:
// - The syllable that is sung with the step to strike stands on a block of ink, in the colour of the paper. What has been sung is
//   paler, what is to come is in ink. Where nothing is sung with the step a thin upright line stands where it falls between them.
// - The block and the line take no room: no letter moves until a line is done. Then the next one takes the first place, from where
//   it was read ahead, in a short slide. A line that a file has in one event, and that takes more rows than are in sight, goes on
//   through them while it is sung, so that its end is seen too.
// - It goes by steps in Follow and by the clock in play-along and listen, and at rest it stands where the strip does (view-strip.js).
//   While play is counted in, the words wait where they will begin.
// - On a step only classes change, and only those of what the step goes over. Where the rows begin is worked out once for a stretch
//   and a width (lyric-rows.js), and a row is drawn when it comes into sight.
// - The words are anybody's: they come into the document as text and never as markup, in any script and from either side.
// - Nothing is announced: that would talk over the piano. Whoever has the page read out finds the two lines as text.

import { boxRoom, placeAtStep, placeAtTime, rowAt, rowsOf, sungIn } from './lyric-rows.js';
import { wasMoved } from './view-strip.js';

/** @typedef {import('./lyric-rows.js').Row} Row */
/** @typedef {import('./lyric-rows.js').Place} Place */

const COLUMN_GAP = 24; // px between two lines that stand beside each other
const SPARE = 4; // px of a line that no row counts on: a browser may draw a text a little wider than it measures it
const WEIGHT = 700; // of the type, as in view-lyrics.css
const RIGHT_TO_LEFT = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;
const ANY_LETTER = /\p{L}/u;

/**
 * How the pieces of a row look while the words are at a place.
 * @param {Row} row
 * @param {Place} place
 * @returns {string[]}  classes for each piece: 'on', on the block; 'sung'; 'at', with the thin line before it; 'sung end', with that line
 *   behind it, after the last word; '' where it is still to come
 */
export function looksOf({ pieces }, { from, to }) {
  return pieces.map((piece, i) => {
    if (piece.to < from) return from === to && i === pieces.length - 1 ? 'sung end' : 'sung';
    if (piece.from < to) return 'on'; // where nothing is sung now, but the place is within a word that is written in one piece, too
    return from === to && (i === 0 || pieces[i - 1].to < from) ? 'at' : '';
  });
}

/**
 * Makes the part inside `root` (view.js: the element with the class part-lyrics).
 * @param {HTMLElement} root  emptied, and emptied again by destroy
 * @returns {{ update: (state: import('./view.js').PartState) => void, frame: (time: { songTime: number }) => void,
 *   destroy: () => void }}  `update`: nothing is done with a Layout that has no band (`layout.lyrics`). `frame`: on every animation
 *   frame while the song moves by the clock
 */
export function createLyrics(root) {
  const doc = root.ownerDocument;
  const make = (parent, tag, cls) => {
    const el = doc.createElement(tag);
    el.className = cls;
    parent.append(el);
    return el;
  };
  root.replaceChildren();
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Lyrics');
  root.setAttribute('translate', 'no'); // they are sung as they stand, whatever language the page is read in
  const said = [make(root, 'p', 'vh'), make(root, 'p', 'vh')];
  const view = make(root, 'div', 'ly-view');
  view.setAttribute('aria-hidden', 'true');
  const track = make(view, 'div', 'ly-track');

  let dead = false;
  let chart = null;
  let practice = null;
  let stretch = ''; // what is practised, as far as the rows depend on it,
  let sizes = ''; // and the band
  let band = null; // the Layout's `lyrics`
  let sung = null;
  let rows = [];
  let byClock = false;
  let clockTime = null;

  // Lines are counted from the first row of the stretch, and on where a loop begins again. A line is a row, or two that stand beside
  // each other. Drawn are those in sight and the one that has left last: turn -> { el, rows: [{ row, pieces: [{ el, cls, look }] }] }
  let turn = 0;
  let shown = null; // the Place
  const lines = new Map();

  // How wide a text is. The canvas it is measured with is made when it is first asked.
  let pen = null;
  let penSize = 0;
  const measure = (text, size) => {
    pen ||= doc.createElement('canvas').getContext('2d');
    if (penSize !== size) {
      penSize = size;
      pen.font = `${WEIGHT} ${size}px ${doc.defaultView.getComputedStyle(root).fontFamily}`;
    }
    return pen.measureText(text).width;
  };

  // ---------------------------------------------------------------- drawing

  const rowOf = (n) => (sung.loop ? rows[n % rows.length] : rows[n]);
  const wordsOf = ({ pieces }) => pieces.map(({ text, blank }) => (blank ? `${text} ` : text)).join('').trimEnd();

  function drawRow(parent, row) {
    const el = make(parent, 'p', 'ly-row');
    el.dir = 'auto';
    if (row.number !== null) {
      const front = make(el, 'span', 'ly-front');
      front.style.width = `${boxRoom(row.number, band.size)}px`;
      make(make(front, 'span', 'ly-no'), 'span', 'lbl').textContent = String(row.number);
    }
    const turnsRound = RIGHT_TO_LEFT.test(wordsOf(row));
    const pieces = row.pieces.map(({ text, blank }, i) => {
      const begins = i === 0 || row.pieces[i - 1].blank;
      const isLast = i === row.pieces.length - 1;
      const ends = blank || isLast;
      const cls = `ly-s${begins ? ' begins' : ''}${ends ? ' ends' : ''}`;
      const piece = make(el, 'span', cls);
      piece.textContent = text;
      // A word of the other direction begins at its other end. This says where; it moves no letter.
      if (turnsRound && ANY_LETTER.test(text)) piece.style.direction = RIGHT_TO_LEFT.test(text) ? 'rtl' : 'ltr';
      if (blank && !isLast) el.append(' ');
      return { el: piece, cls, look: '' };
    });
    return { row, pieces };
  }

  function drawLine(n) {
    const el = make(track, 'div', 'ly-line');
    el.style.top = `${n * band.row}px`;
    const beside = [];
    for (let i = n; i < n + band.cols && rowOf(i); i++) beside.push(drawRow(el, rowOf(i)));
    lines.set(n, { el, rows: beside });
  }

  function dress({ pieces }, lookOf) {
    pieces.forEach((piece, i) => {
      const look = lookOf(i);
      if (piece.look === look) return;
      piece.look = look;
      piece.el.className = look ? `${piece.cls} ${look}` : piece.cls;
    });
  }

  function clear() {
    lines.clear();
    track.replaceChildren();
    for (const el of said) el.textContent = '';
    turn = 0;
    shown = null;
  }

  // ---------------------------------------------------------------- where the words are

  // Puts a line first. One that `slides` is the next one: the line before it is seen leaving, with all its words sung.
  function setTurn(next, slides) {
    root.toggleAttribute('data-jump', !slides);
    for (const [n, line] of lines) {
      if (slides && n === turn) {
        dress(line.rows[0], () => 'sung');
      } else if (!slides || n < turn) {
        line.el.remove();
        lines.delete(n);
      }
    }
    turn = next;
    for (let n = turn; n < turn + band.rows; n++) if (!lines.has(n) && rowOf(n)) drawLine(n);
    track.style.transform = `translate3d(0, ${-turn * band.row}px, 0)`;
    said.forEach((el, i) => {
      const row = i < band.rows * band.cols ? rowOf(turn + i) : null;
      const number = row && row.number !== null ? `Bar ${row.number}: ` : '';
      el.textContent = row ? number + wordsOf(row) : '';
    });
  }

  function show(place) {
    if (!rows.length) return;
    const index = rowAt(rows, place, band.rows * band.cols);
    const at = turn % rows.length;
    if (shown && shown.from === place.from && shown.to === place.to && index === at) return;
    const next = sung.loop ? (at + 1) % rows.length : at + 1;
    if (!shown || (index !== at && index !== next)) setTurn(index, false);
    else if (index !== at) setTurn(turn + 1, true);
    shown = place;

    // What is sung now can reach into the row after it: a syllable that is wider than a row, or the second of two that are sung together.
    const first = rows[index];
    const reaches = (row) => place.to > place.from && row !== first && row.from >= first.to;
    for (const [n, line] of lines) {
      if (n < turn) continue;
      line.rows.forEach((one, i) => {
        const looks = n + i === turn || reaches(one.row) ? looksOf(one.row, place) : [];
        dress(one, (k) => looks[k] ?? '');
      });
    }
  }

  function placeNow() {
    // Nobody sings while play is counted in: the words wait where they will begin, whatever the clock has to go through until then.
    const isEarly = clockTime === null || clockTime < chart.steps[practice.step]?.time;
    const waits = byClock && practice.state === 'countin' && isEarly;
    if (clockTime !== null && !waits) return placeAtTime(sung, clockTime);
    const place = placeAtStep(sung, practice.step);
    return waits ? { from: place.from, to: place.from, done: 0 } : place;
  }

  return {
    update({ model, layout }) {
      if (dead || !model.practice || !model.chart || !layout.lyrics) return;
      const { settings } = model;
      const last = practice;
      practice = model.practice;

      const loop = Boolean(settings.loop);
      const range = practice.range || { from: 0, to: model.chart.steps.length - 1 };
      const nextStretch = `${range.from} ${range.to} ${loop}`;
      const nextSizes = [...Object.values(layout.lyrics), layout.margin].join(' ');
      const isOther = model.chart !== chart || nextStretch !== stretch;
      if (isOther) {
        chart = model.chart;
        stretch = nextStretch;
        sung = sungIn(chart, range, loop);
      }
      if (isOther || nextSizes !== sizes) {
        sizes = nextSizes;
        band = layout.lyrics;
        clear();
        const width = Math.floor((band.w - 2 * layout.margin - (band.cols - 1) * COLUMN_GAP) / band.cols);
        rows = rowsOf(sung, { width: width - SPARE, size: band.size, measure });
        // Of two lines beside each other the first stands where one begins to read.
        view.dir = 2 * sung.lyrics.filter(({ text }) => RIGHT_TO_LEFT.test(text)).length > sung.lyrics.length ? 'rtl' : 'ltr';
        view.style.top = `${Math.floor((band.h - band.rows * band.row) / 2)}px`;
        view.style.height = `${band.rows * band.row}px`;
        track.style.left = `${layout.margin}px`;
        track.style.right = `${layout.margin}px`;
        root.style.setProperty('--ly-width', `${width}px`);
      }

      // Held, play-along goes back to the step it goes on with, and listening stays where the clock left it.
      const running = practice.state === 'playing' || practice.state === 'countin';
      byClock = settings.mode !== 'follow' && (running || settings.mode !== 'along');
      if (!byClock || (!running && wasMoved(last, practice))) clockTime = null;
      show(placeNow());
    },

    frame(time) {
      if (dead || !sung || !byClock || !time || !Number.isFinite(time.songTime)) return;
      clockTime = time.songTime;
      show(placeNow());
    },

    destroy() {
      if (dead) return;
      dead = true;
      clear();
      root.replaceChildren();
      for (const name of ['role', 'aria-label', 'translate', 'data-jump']) root.removeAttribute(name);
      root.style.removeProperty('--ly-width');
      chart = null;
      practice = null;
      sung = null;
      rows = [];
    },
  };
}

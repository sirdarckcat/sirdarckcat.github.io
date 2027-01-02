/**
 * view-pages.js: THE PAGES. Every screen that is not practice: loading, empty, start, sound check, trouble, summary.
 *
 * WHAT IT IS GIVEN
 * - `root`: an element of the view (view.js), as large as the view, which shows it on these screens and hides it on the
 *   practice screen. The part owns the children of root and may set classes and data- attributes on it.
 * - `update(state)` on every render while one of the pages shows. `state` holds the Model (model.js), the Layout
 *   (view-layout.js; the same object until the window, the chart, the mode or the names of the notes change), the
 *   Display (view-data.js; null on 'loading' and 'empty', where there is no song) and `lack`, a sentence where sheet music
 *   has been chosen and there is none. When that has come or failed the view updates the page that shows.
 * - `heard({ level, notes })` 10 to 20 times a second: the lamps and the level of the sound check.
 * - `onAction(action)` is the only way anything leaves the part. It never asks the browser for anything itself: a
 *   microphone is asked for by the controller, from the tap that is reported here.
 *
 * WHAT IT GUARANTEES
 * - Whoever has no song yet sees one page, and from 360 x 540 upright and 640 x 340 on its side all of it without scrolling: what
 *   this is, one large button that opens MIDI files, what such a file is and how one comes by it, and, wherever there is room for
 *   it, a keyboard with a chord on it as practice will show one (emptyPlan). What comes of the files is said under the button,
 *   which stays where it is.
 * - Every page is a band with its heading, a body that scrolls inside an element of its own, and a pinned footer with one
 *   line of buttons whose labels never wrap (footerPlan). In a low window, a phone on its side, the band scrolls away with
 *   the body and only the footer stays. A page without footer buttons has no footer.
 * - Whoever sits at the piano has no hand free to scroll. In the sound check the sentence that names the key and the
 *   keyboard with the flag on that key stand above the footer in every window from 360 x 540 upright and from 640 x 320 on
 *   its side (checkPlan), and the result takes their place when it comes.
 * - Whether the part is shown by the names of its notes or as sheet music, and what the notes are called, can be chosen before
 *   the first one is played: both choices are in sight on the start page without scrolling, under the key of the song, which
 *   changes with the second of them (picksPlan). That one stands in the sound check as well: in its heading wherever that has
 *   room for it (bandPlan), else under the level and the switch there (checkPlan). The other ways to start are in sight on a phone without scrolling too,
 *   next to the big button of the way chosen last. What the page says of itself gives way to all of them, but not to a
 *   sentence about another way (leadPlan).
 * - Whether what is played is recorded, and where it stays, is said before the microphone is turned on, in the words of words.js
 *   alone, and can be switched off in the sound check, which comes before the first note: right under the level, for which the
 *   keyboard gives way in most windows (checkPlan).
 * - The summary keeps its counts apart, says "not heard" and not "missed" of what a microphone did not catch, and shows
 *   the hardest spots before the part with every step marked. Under the counts, in sight, is the way to hear the pass again and to
 *   the recordings of the song, as long as there are any.
 * - Songs and Menu stand at the end of the band, alike: a mark and its word in a wide window, the mark alone in a narrow one.
 *   They take nothing from the page, and Songs is left out where the heading would have to be smaller for it (bandPlan). On the
 *   start page it always has room.
 * - Sizes come from `layout` alone, never from the window, a media query or the document. Where it matters how wide a
 *   text is, that is reckoned from a table (labelEm, captionEm). What is measured, once a page is drawn, is its foot: which line
 *   the footer would cut in two. It begins under the footer, whole (fold; on the start page leadPlan reckons it), and as long as
 *   the page goes on there a mark on the line of the footer says so (markMore).
 * - A page is built once for its screen and its sizes; after that only the blocks whose content has changed are written
 *   again, and the control or the heading in them that had the focus gets it back. So another choice of names changes
 *   the names and nothing else. `heard` changes classes only.
 * - Nothing is announced but what comes of the files opened on the first page, and there are no timers.
 *
 * Its style sheet is view-pages.css, every selector under `.part-pages`.
 */

import { lettersOf } from './lyric-rows.js';
import { loadScore, scoreSoon } from './score-load.js';
import { NOTE_NAMES, noteName } from './theory.js';
import { boardFor, createBoard } from './view-board.js';
import { iconSvg, STATUS_ICON, textHtml } from './view-glyphs.js';
import { createOpening, openingFor } from './view-opening.js';
import {
  cameHtml, esc, fileHtml, filesOf, inTwo, lab, leadOf, NAMES_TITLE, namesEm, namesHtml, SCORE_TITLE, SCORE_WORDS, scoreHtml,
  sentenceHtml, sentenceName, STAFF_SHAPE, toggle, whereIsKey,
} from './view-text.js';
import { checkedLine, checkNote, chordAsk, INPUT_ABOUT, lengthWords, listOf, placeTitle, RECORDED } from './words.js';

// ---------------------------------------------------------------- pure: how wide a text is

// Advance widths of the label face in em of its size (`--fs`), measured where the system has no condensed face
// and style.css sets a plain bold grotesque at 0.84 of the size instead. The condensed faces the label stack
// names are as wide or narrower, glyph by glyph, to within a few hundredths: LABEL_SLACK covers that.
const LABEL_EM = {
  A: 0.6, B: 0.6, C: 0.62, D: 0.62, E: 0.57, F: 0.54, G: 0.67, H: 0.64, I: 0.27, J: 0.49, K: 0.62, L: 0.53, M: 0.74, N: 0.64, O: 0.67,
  P: 0.58, Q: 0.67, R: 0.62, S: 0.58, T: 0.55, U: 0.63, V: 0.57, W: 0.82, X: 0.58, Y: 0.55, Z: 0.52, ' ': 0.25, '!': 0.29, '.': 0.22,
  ',': 0.22, ':': 0.22, ';': 0.22, "'": 0.2, '\u2019': 0.2, '-': 0.29, '\u2013': 0.43, '\u00b7': 0.25, '/': 0.25, '(': 0.29, ')': 0.29,
  '+': 0.5, '%': 0.76, '&': 0.62, '?': 0.52, '#': 0.48,
};
const LABEL_EM_DIGIT = 0.48;
const LABEL_EM_OTHER = 0.7; // a glyph the table does not know is taken to be wide,
const LABEL_EM_SQUARE = 1; // and one of the Chinese, Japanese or Korean scripts, or an emoji, to be as wide as it is high:
const FIRST_SQUARE = '\u2e80'; // they stand from here on
const NO_ROOM = /[\p{Mn}\p{Me}\u200d]/u; // an accent that is a character by itself stands over the one before it
const LABEL_SLACK = 1.06;
const LABEL_LEAST = 22; // no label of a page is set smaller than this; one that still does not fit is cut with an ellipsis

// Advance widths of the body face in bold, in em: those of Helvetica Bold, which Arial, Liberation Sans, Nimbus
// Sans and FreeSans share. BODY_SLACK covers the faces of the stack that run a little wider (Noto Sans), where a word
// must never lie over its neighbour.
const BODY_EM = {
  a: 0.556, b: 0.611, c: 0.556, d: 0.611, e: 0.556, f: 0.333, g: 0.611, h: 0.611, i: 0.278, j: 0.278, k: 0.556, l: 0.278, m: 0.889,
  n: 0.611, o: 0.611, p: 0.611, q: 0.611, r: 0.389, s: 0.556, t: 0.333, u: 0.611, v: 0.556, w: 0.778, x: 0.556, y: 0.556, z: 0.5,
  ' ': 0.278, '.': 0.278, ',': 0.278, ':': 0.333, '\u266d': 0.5, '\u266f': 0.6,
  A: 0.722, B: 0.722, C: 0.722, D: 0.722, E: 0.667, F: 0.611, G: 0.778, H: 0.722, I: 0.278, J: 0.556, K: 0.722, L: 0.611, M: 0.833,
  N: 0.722, O: 0.778, P: 0.667, Q: 0.778, R: 0.722, S: 0.667, T: 0.611, U: 0.722, V: 0.667, W: 0.944, X: 0.667, Y: 0.667, Z: 0.611,
};
const BODY_EM_OTHER = 0.8; // whatever the table does not hold is taken to be wide
const BODY_SLACK = 1.08;
const REGULAR = 0.94; // a sentence in the regular weight is this much of its width in bold, or a little less

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/**
 * How wide a text is when it is set as a label (the condensed capitals of style.css `.lbl`), in em of the
 * label's size: an upper estimate that holds for every face of the label stack, so that a part can choose a
 * wording and a size that fit without measuring the document. Small letters count as their capitals.
 * @param {string} text
 * @returns {number} em; 0 for an empty text
 */
export function labelEm(text) {
  let em = 0;
  for (const char of String(text).normalize('NFC').toUpperCase()) {
    if (char >= '0' && char <= '9') em += LABEL_EM_DIGIT;
    else if (Object.hasOwn(LABEL_EM, char)) em += LABEL_EM[char];
    else if (!NO_ROOM.test(char)) em += char >= FIRST_SQUARE ? LABEL_EM_SQUARE : LABEL_EM_OTHER;
  }
  return em * LABEL_SLACK;
}

/**
 * How wide a text is when it is set in the body face in bold, in em of its size: an upper estimate for the faces of the
 * body stack.
 * @param {string} text
 * @returns {number} em; 0 for an empty text
 */
export function captionEm(text) {
  let em = 0;
  for (const char of String(text)) em += Object.hasOwn(BODY_EM, char) ? BODY_EM[char] : BODY_EM_OTHER;
  return em * BODY_SLACK;
}

/**
 * How many lines a sentence takes in the body face in bold, in the faces BODY_EM was taken from.
 * @param {string} text
 * @param {number} width  px a line may take
 * @param {number} size  px of the type
 * @returns {number} 1 at least
 */
export function linesOf(text, width, size) {
  let lines = 1;
  let line = '';
  for (const word of text.split(' ')) {
    const longer = line ? `${line} ${word}` : word;
    if (line && (captionEm(longer) / BODY_SLACK) * size > width) {
      lines += 1;
      line = word;
    } else {
      line = longer;
    }
  }
  return lines;
}

/**
 * The size at which a label fits a width: `size` when the text fits at it, otherwise the largest whole number
 * of px at which it does, and never less than `least` (a text too long even for that is cut by the CSS).
 * @param {string} text
 * @param {number} width  px the label may take
 * @param {number} size  px: the size it would like
 * @param {number} [least=22]
 * @returns {number} px
 */
export function labelSize(text, width, size, least = LABEL_LEAST) {
  const em = labelEm(text);
  if (em <= 0) return size;
  return Math.max(Math.min(least, size), Math.min(size, Math.floor(width / em)));
}

/**
 * Breaks a text that is set as a label into lines that fit a width, at the spaces between its words, and where the line is full in
 * a word that is wider than a line, as a whole title is in a script without spaces. A label is one line by its nature (style.css
 * `.lbl`), so a heading that may be long, the title of an imported song, is set as several labels, one a line.
 * @param {string} text
 * @param {number} width  px a line may take
 * @param {number} size  px: the size of the label
 * @param {number} [most=3]  lines at most; what does not fit them stays on the last line, which the CSS cuts
 * @returns {string[]} the lines, none of them empty; no lines for an empty text
 */
export function wrapLabel(text, width, size, most = 3) {
  const lines = [];
  let rest = String(text).normalize('NFC').trim().replace(/\s+/g, ' ');
  while (lines.length < most - 1 && labelEm(rest) * size > width) {
    let full = '';
    let em = 0;
    for (const letter of lettersOf(rest)) {
      em += labelEm(letter);
      if (full && em * size > width) break;
      full += letter;
    }
    // Of that the words that are whole, if there is one.
    const line = rest[full.length] === ' ' ? full : full.replace(/ ?[^ ]*$/, '') || full;
    lines.push(line);
    rest = rest.slice(line.length).trim();
  }
  return rest ? [...lines, rest] : lines;
}

const SUB_SHARE = 0.7; // the second label of a band is this much of the size of the heading
const BUTTON_CHROME = 34; // the padding and the border of a .btn, left and right together
const ICON_ROOM = 38; // a mark of 28 px and the gap beside it
const FOOT_GAP = 10;

/**
 * Chooses the wording and the size of the labels of a footer so that its buttons stand on one line.
 *
 * Every button comes with its forms, the one it would like first: `{ text, icon }`, the mark possibly missing. The
 * forms are tried together. The main button keeps the fullest of its forms that can be made to fit by shortening the
 * others (the others are shortened as little as that takes); only when none of theirs is short enough does the main
 * button take its next form. A set fits when its labels can be set at seven tenths of the size liked or more;
 * it is then set as large as fits. When no set fits, the one that allows the largest labels is taken.
 *
 * @param {Array<{ forms: Array<{ text: string, icon?: string }>, main?: boolean }>} buttons  in the order
 *   they stand; `main` marks the one that matters most (it is shortened last)
 * @param {number} width  px the footer has for its buttons and the gaps between them
 * @param {number} size  px: the label size liked (`layout.type.label`)
 * @param {number} [least=22]
 * @returns {{ size: number, forms: Array<{ text: string, icon: string }>, fits: boolean }} one form for every
 *   button; `fits` false when even the shortest wording is too wide at `least` (the CSS then cuts the labels)
 */
export function footerPlan(buttons, width, size, least = LABEL_LEAST) {
  const lists = buttons.map((button) => button.forms.map((form) => ({ text: form.text, icon: form.icon || '' })));
  let sets = [[]];
  for (const list of lists) sets = sets.flatMap((set) => list.map((form, level) => [...set, level]));
  const weight = (set) => set.reduce((sum, level, at) => sum + level * (buttons[at].main ? 1000 : 1), 0);
  sets.sort((a, b) => weight(a) - weight(b));
  const sizeFor = (set) => {
    let fixed = FOOT_GAP * (set.length - 1);
    let em = 0;
    set.forEach((level, at) => {
      const form = lists[at][level];
      fixed += BUTTON_CHROME + (form.icon ? ICON_ROOM : 0);
      em += labelEm(form.text);
    });
    return Math.floor((width - fixed) / em);
  };
  const enough = Math.max(least, Math.floor(size * 0.7));
  let best = null;
  for (const set of sets) {
    const room = sizeFor(set);
    if (room >= enough) {
      best = { set, room };
      break;
    }
    if (!best || room > best.room) best = { set, room };
  }
  return {
    size: clamp(best.room, Math.min(least, size), size),
    forms: best.set.map((level, at) => lists[at][level]),
    fits: best.room >= Math.min(least, size),
  };
}

// The buttons in the band of a page have room for their words from this width.
const BAND_WORDS = 600;

/**
 * What the word of a button in the band of a page or a sheet takes, beside the button's mark.
 * @param {string} word
 * @param {import('./view-layout.js').Layout['page']} page
 * @returns {number} px
 */
export const wordRoom = (word, { head }) => Math.ceil(labelEm(word) * head * SUB_SHARE) + 10;

const wayRoom = (word, { width, page }) => Math.max(64, page.band) + (width >= BAND_WORDS ? wordRoom(word, page) : 0);

/**
 * The width kept for the Menu button at the end of the band of a page: its mark, and its word where there is room.
 * @param {import('./view-layout.js').Layout} layout
 * @returns {number} px, a little more than the button takes
 */
export const menuRoom = (layout) => wayRoom('Menu', layout);

/**
 * The same for the Songs button, which stands before it.
 * @param {import('./view-layout.js').Layout} layout
 * @returns {number} px
 */
export const songsRoom = (layout) => wayRoom('Songs', layout);

// The choice of the names in the band is as large as the word Menu, with this much space either side of each half and a
// rule before it.
const BAND_NAMES = { size: SUB_SHARE, pad: 14, rule: 3 };
const bandNamesRoom = ({ page }) => Math.ceil(namesEm() * page.head * BAND_NAMES.size) + 4 * BAND_NAMES.pad + 2 * BAND_NAMES.rule;

/**
 * How the band at the top of a page is set: the size of its heading, and whether the second label fits beside
 * it. The heading is set at `layout.page.head` when it fits there, and a sixth smaller at most to make room for the
 * second label; a long one (the name of a section in an imported song) is set smaller, down to 22 px, before it is cut.
 * @param {{ title: string, sub?: string, icon?: boolean, menu?: boolean, songs?: boolean, names?: '' | 'letters' | 'solfege' }} band
 *   `icon`: a mark stands before the heading; `menu`: the Menu button stands at the end; `songs`: and Songs before it, where the
 *   heading has room for that as well; `names`: the choice of what the notes are called does, and this is the one in force
 * @param {import('./view-layout.js').Layout} layout
 * @returns {{ size: number, sub: boolean, songs: boolean, caption: boolean }} `size` px of the heading; `sub` whether the
 *   second label is shown; `songs` whether the Songs button is; `caption` whether the two buttons have room for their words
 */
export function bandPlan({ title, sub = '', icon = false, menu = false, songs = false, names = '' }, layout) {
  const { pad, head } = layout.page;
  const room = layout.width - 2 * pad - (icon ? Math.round(head * 0.9) + 12 : 0) - (menu ? menuRoom(layout) + 12 : 0)
    - (names ? bandNamesRoom(layout) + 12 : 0);
  const both = Math.min(head, Math.floor((room - 16) / (labelEm(title) + labelEm(sub) * SUB_SHARE)));
  const withSub = Boolean(sub) && both >= (head * 5) / 6;
  const size = withSub ? both : labelSize(title, room, head);
  const beside = songs && !withSub && labelEm(title) * size <= room - songsRoom(layout);
  return { size, sub: withSub, songs: beside, caption: menu && layout.width >= BAND_WORDS };
}

// ---------------------------------------------------------------- pure: no song yet

const LEARN = 'Learn a song at the piano';
const LEARN_HOW = 'This page shows which keys to strike, listens to your piano and moves on when they are right.';
const FILE_ASKED = 'What is a MIDI file?';
const FILE_TOLD = [
  { words: 'A MIDI file holds the notes of a song and ends in .mid. Search the web for the title of your song and the word MIDI.' },
  { words: 'Open it with the button or drop it on this page.', drop: true },
  { words: 'It is read here, kept in this browser and sent nowhere.' },
];
const DROP_FROM = 720; // px: nobody drags a file to what is narrower, a phone
// A plain chord, as practice will ask for one: C in the left hand and C E G in the right.
const PLAIN_CHORD = { L: [48], R: [60, 64, 67] };
const CHORD_LEAST = 104; // px: a keyboard with it that is lower than this is no picture of one

// How the first page stands, the best first: the least height of its keyboard, whether everything stands closer, whether what a
// MIDI file is has a heading of its own, and whether the first heading may be smaller than a label to stand on one line.
const EMPTY_FORMS = [
  { board: 150, asked: true },
  { board: 150 },
  { board: 130, tight: true },
  { board: CHORD_LEAST, tight: true, small: true },
  { board: 0 },
  { board: 0, tight: true, small: true },
];

const fileTold = (width) => FILE_TOLD.filter(({ drop }) => !drop || width >= DROP_FROM);

/**
 * How the page stands that somebody sees who has no song yet. All of it is to be in sight. The heading and the keyboard take
 * what the sentences leave, and give way to them together: in a large window the heading is a poster, on a small phone it is as
 * large as any other. Before the keyboard gets too low to be the picture of one, the heading over what a MIDI file is goes,
 * then everything stands closer; and where all that does not help, the keyboard goes.
 *
 * What came of files is said under the button. Its room comes from the keyboard alone, which gets lower or goes: the button and
 * all that is over it stand where they stood.
 * @param {{ error: string, said: string }} opening  `model.opening`
 * @param {import('./view-layout.js').Layout} layout
 * @returns {{ title: { size: number, lines: string[] }, tight: boolean, asked: boolean, board: number, spare: number }} `title`:
 *   the heading, `size` px of it; `tight`: everything stands closer, as it always does in a low window; `asked`: what a MIDI
 *   file is has a heading; `board`: px for the keyboard, 0 for none; `spare`: px that stay free, less than 0 where the page has
 *   to be scrolled
 */
export function emptyPlan({ error, said }, layout) {
  const { low, columns, band, button, text } = layout.page;
  const { label } = layout.type;
  const { beside, lead, ways } = waysPlan(layout);
  const [whole, half] = [labelEm(LEARN), Math.max(...inTwo(LEARN).map(labelEm))];
  const most = Math.floor(Math.min(label * 3.2, lead / half));
  const liked = clamp(Math.round(layout.height * 0.4), CHORD_LEAST, 360);
  const linesAt = (size) => (whole * size <= lead ? [LEARN] : inTwo(LEARN));

  // Every height with the space over it, as view-pages.css sets them.
  const plain = (words, width, size) => linesOf(words, Math.min(width, 54 * CH * size) / REGULAR, size) * size * 1.3;
  const news = (said ? 10 + linesOf(said, lead - 34, text) * text * 1.3 : 0)
    + (error ? 36 + linesOf(error, lead - 72, text) * text * 1.3 : 0);

  const standing = ({ board: wanted, asked = false, tight = false, small = false }) => {
    const room = layout.height - band - (columns === 2 ? 40 : low ? 16 : tight ? 20 : 26);
    const words = (tight ? 6 : 12) + plain(LEARN_HOW, lead, text * (tight ? 1 : 1.15)) + (tight ? 10 : 20) + button;
    const file = (asked ? label * 0.9 : -8)
      + fileTold(layout.width).reduce((sum, one) => sum + 8 + plain(one.words, ways, text * 0.92), 0);
    // What is left at the foot, for a keyboard, when `more` px stand under the button.
    const left = (size, more) => {
      const over = size * (linesAt(size).length * 1.16 - 0.06) + words + more;
      return Math.floor(room - (beside ? Math.max(over, file) : over + (tight ? 12 : 20) + file));
    };
    const least = Math.min(most, small ? Math.max(LABEL_LEAST, Math.floor(lead / whole)) : label);
    const likes = (size) => wanted && wanted + ((liked - wanted) * (size - least)) / Math.max(1, most - least);
    let size = most;
    while (size > least && left(size, 0) < likes(size)) size -= 1;
    const free = left(size, news);
    const board = wanted && free >= CHORD_LEAST ? Math.min(free, liked) : 0;
    return { fits: left(size, 0) >= wanted, plan: { title: { size, lines: linesAt(size) }, tight, asked, board, spare: free - board } };
  };
  const stands = EMPTY_FORMS.filter(({ tight }) => tight || !low).map(standing);
  return (stands.find(({ fits }) => fits) || stands[stands.length - 1]).plan;
}

// ---------------------------------------------------------------- pure: start and trouble

const HANDS_WORDS = { both: 'Both hands', right: 'Right hand', left: 'Left hand' };

/**
 * What the start page offers, from the Model alone.
 * @param {import('./model.js').Model} model
 * @returns {{ main: 'mic' | 'midi' | 'keys', others: Array<'mic' | 'midi' | 'keys' | 'listen'>, returning: boolean,
 *   setup: string[], waiting: '' | 'mic' | 'midi' | 'keys' }}
 *   `main`: the way in of the big button: `settings.input` (the way chosen last), or the microphone when that
 *   one cannot be offered (a MIDI keyboard in a browser without Web MIDI), and never a microphone where the page around
 *   gives none (`start.host` 'never'): that is among the others, and says why. `others`: every other way in, the
 *   microphone first and 'listen' last; a MIDI keyboard only with `input.midiAvailable`. `returning`: they
 *   have practised here before (`start.returning`) and need no explanation. `setup`: the settings the big button
 *   starts with, in words ('Right hand', 'Play along', '70%'); empty on a first visit on which nothing has been
 *   changed yet. `waiting`: the input the browser is being asked for right now (`input.status` 'starting'), or ''.
 */
export function startPlan({ settings, input, start }) {
  const { returning, place, host } = start || { returning: false, place: '', host: '' };
  const can = { mic: true, midi: input.midiAvailable, keys: true };
  const last = can[settings.input] ? settings.input : 'mic';
  const main = last === 'mic' && host === 'never' ? 'keys' : last;
  const others = ['mic', 'midi', 'keys'].filter((way) => can[way] && way !== main);
  others.push('listen');
  // The big button starts an input, and an input after listening means Follow (app.js): 'listen' is no set-up here.
  const along = settings.mode === 'along';
  const setup = [HANDS_WORDS[settings.hands], along ? 'Play along' : 'Follow'];
  if (along && settings.tempo < 1) setup.push(`${Math.round(settings.tempo * 100)}%`);
  if (settings.transpose !== 0) {
    setup.push(`${settings.transpose > 0 ? 'Up' : 'Down'} ${plural(Math.abs(settings.transpose), 'semitone', 'semitones')}`);
  }
  if (settings.through) setup.push('Whole song');
  if (settings.loop) setup.push('Loop');
  const untouched = !place && setup.join() === `${HANDS_WORDS.both},Follow`;
  const waiting = input.status === 'starting' && can[input.source] ? input.source : '';
  return { main, others, returning, setup: untouched && !returning ? [] : setup, waiting };
}

/**
 * The step of the chart that the place named on the start page begins with.
 * @param {string} place  `model.start.place`: 'Verse 1 · Bar 12' (words.js placeTitle); '' is the beginning of the song
 * @param {import('./chart.js').Chart} chart
 * @returns {number} index of a step; 0 for a place the chart does not have
 */
export function openingStep(place, chart) {
  const at = chart.steps.findIndex((step) => placeTitle(chart.sections[step.section].name, step.bar) === place);
  return Math.max(0, at);
}

const WAYS = {
  mic: { icon: 'mic', title: 'Use the microphone', name: 'Microphone' },
  midi: { icon: 'midi', title: 'Use a MIDI keyboard', name: 'MIDI keyboard' },
  keys: { icon: 'keys', title: 'Use the screen keys', name: 'Screen keys' },
  listen: { icon: 'listen', title: 'Just listen', name: 'Just listen' },
  stay: { icon: 'keys', title: 'Stay here', name: 'Stay here', about: 'To play the keys on the screen, or just listen.' },
};
// The way on from a microphone that was picked and does not start: the one the browser chooses.
const ANOTHER_MIC = {
  icon: 'mic',
  title: 'Use another microphone',
  name: 'Another microphone',
  about: 'The one this device normally uses. You can pick from a list next.',
};
const MAIN_FORMS = {
  mic: ['Turn on the microphone', 'Use the microphone', 'Microphone'],
  midi: ['Use the MIDI keyboard', 'MIDI keyboard'],
  keys: ['Use the screen keys', 'Screen keys'],
};

/**
 * How the two blocks of the start page and of the trouble page stand: the lead (the song, or what went wrong)
 * and the other ways in. The style sheet is given the same numbers (as custom properties on the page's own
 * element), so what is reckoned here is what is drawn.
 *
 * They stand side by side where the page has two columns, and also in a low window of 600 px or more (a phone on
 * its side), which has no height to set one under the other.
 *
 * @param {import('./view-layout.js').Layout} layout
 * @returns {{ beside: boolean, gap: number, under: number, lead: number, ways: number, room: number, brief: boolean,
 *   pick: number }} px, whole numbers: `gap` the space between the two side by side and `under` between the two one under
 *   the other, `lead` and `ways` the width of each (the whole width between the margins when they are not side by side),
 *   `room` the height between the band and the footer; `brief`: there is so little of it that a way is a mark with its name
 *   and no sentence; `pick` the height of a line on which something is chosen: less than that of the big button, and enough
 *   for a finger
 */
export function waysPlan(layout) {
  const { pad, low, columns, band, footer, button } = layout.page;
  const content = layout.width - 2 * pad;
  const room = layout.height - band - footer;
  const beside = columns === 2 || (low && layout.width >= 600);
  const gap = columns === 2 ? 56 : 32;
  const lead = beside ? Math.round((content - gap) * 0.55) : content;
  const brief = room < (beside ? 300 : 620);
  const pick = Math.max(48, Math.round(button * 0.74));
  return { beside, gap, under: brief ? 11 : 20, lead, ways: beside ? content - gap - lead : content, room, brief, pick };
}

const THREE_WAYS = 270; // px: in less than this three ways, one of them the microphone, are too tight side by side

/**
 * The same for the start page, which has its two choices to place as well. In a low window whose blocks stand side by side
 * they have a line of their own under both, which stands still over the big button. The ways are shown in what height that
 * leaves, and are given the width for one row of all three.
 * @param {import('./view-layout.js').Layout} layout
 * @returns {ReturnType<typeof waysPlan> & { line: number }} `line`: px of that line with the space over and under it, or 0
 */
export function startWays(layout) {
  const plan = waysPlan(layout);
  if (!layout.page.low || !plan.beside) return { ...plan, line: 0 };
  const line = 2 + 6 + plan.pick + 6;
  const ways = Math.max(plan.ways, THREE_WAYS);
  return { ...plan, line, lead: plan.lead + plan.ways - ways, ways, brief: plan.room - line < 300 };
}

// A line on which something is chosen: the size of the names on its buttons and of the clef, as shares of its height, and in px
// the least space inside a button left and right, that between the clef and its words, between the name of a choice and its
// buttons, and between two choices on one line.
const PICK_NAMES = 0.58;
const PICK_CLEF = 0.74;
const PICK_PAD = 10; // on a phone held upright 6: its buttons are wider than what is on them, or there is no width to spare
const PICK_CLEF_GAP = 7;
const PICK_GAP = 14;
const PICK_APART = 28;
const pickChrome = ({ width }) => 2 * (width < 600 ? 6 : PICK_PAD) + 2 * 3; // that space with the edges of the button

/**
 * How the two choices of the start page stand: how the part is shown, and what the notes are called. Side by side where the
 * width holds them so, and always on a line of their own (startWays). Otherwise one under the other, their buttons in one
 * column and parted at one line. What a choice is about goes on two lines where one is too long, and then the words on the
 * buttons as well.
 * @param {import('./view-layout.js').Layout} layout
 * @param {string} [lack]  why there is no sheet music though it has been chosen: that is said under the two
 * @returns {{ side: boolean, titles: 1 | 2, words: 1 | 2, title: number, word: number, halves: [number, number], said: number }}
 *   `side`: side by side; `titles` and `words`: the lines they are set on; `title` and `word`: their size, px;
 *   `halves`: px of the first and of the second button of both where they stand one under the other; `said`: px of that
 *   sentence, 0 where there is none
 */
export function picksPlan(layout, lack = '') {
  const { pad, text } = layout.page;
  const { lead, line, pick } = startWays(layout);
  const width = line ? layout.width - 2 * pad : lead;
  const em = (said, lines) => Math.max(...(lines === 2 ? inTwo(said) : [said]).map(captionEm));
  const chrome = pickChrome(layout);
  const names = NOTE_NAMES.map((one) => namesEm([one]) * pick * PICK_NAMES + chrome);
  const forms = line ? [[true, 1, 1], [true, 2, 1], [true, 2, 2]] : [[true, 1, 1], [false, 1, 1], [false, 2, 1], [false, 2, 2]];
  const plans = forms.map(([side, titles, words]) => {
    // Two lines have to stand between the edges of the button.
    const word = words === 2 ? Math.min(text, Math.floor((pick - 10) / 2.16)) : text;
    const shown = [0, pick * PICK_CLEF * STAFF_SHAPE + PICK_CLEF_GAP]
      .map((clef, i) => clef + em(Object.values(SCORE_WORDS)[i], words) * word + chrome);
    // Two buttons share the edge between them.
    const halves = [Math.max(names[0], shown[0]), Math.max(names[1], shown[1]) - 3].map(Math.ceil);
    const buttons = side ? names[0] + names[1] + shown[0] + shown[1] - 6 + PICK_GAP + PICK_APART : halves[0] + halves[1];
    const [first, second] = [SCORE_TITLE, NAMES_TITLE].map((about) => em(about, titles));
    const about = side ? first + second : Math.max(first, second);
    const title = Math.min(text, Math.floor((width - PICK_GAP - buttons) / about));
    // That sentence is as wide as they are: on a phone held upright and on a line of their own as wide as there is room.
    const wide = line || layout.width < 600 ? width : (about * title + PICK_GAP + buttons) / BODY_SLACK;
    const said = lack ? linesOf(lack, wide / REGULAR, title) * title * 1.15 : 0;
    return { side, titles, words, title, word, halves, said };
  });
  return plans.find((plan) => plan.title === text) || plans[plans.length - 1];
}

/**
 * How the title of the song is set on the start page: on one line where that does not make it small, otherwise on as
 * many as it takes, three at most. A phone has better uses for its height than a second line. A line less is worth a fifth of the
 * size, and a word is broken only where it would have to be small to stand on one line.
 * @param {string} title
 * @param {import('./view-layout.js').Layout} layout
 * @returns {{ size: number, lines: string[] }} `size` px of the label
 */
export function titlePlan(title, layout) {
  const { lead, brief } = startWays(layout);
  const liked = Math.round(layout.type.label * 1.3);
  const small = Math.max(LABEL_LEAST, liked * (brief || layout.width < 600 ? 0.6 : 0.8));
  // The size at which all of a text stands on one line.
  const whole = (text) => Math.min(liked, Math.floor(lead / labelEm(text)));
  if (whole(title) >= small) return { size: whole(title), lines: [title] };
  const word = Math.min(...title.split(/\s+/).map(whole));
  let size = word >= small ? word : liked;
  const least = Math.max(small, size * 0.8);
  let fewest = Infinity;
  for (let px = size; px >= least; px -= 1) {
    const { length } = wrapLabel(title, lead, px, Infinity);
    if (length < fewest) [fewest, size] = [length, px];
  }
  return { size, lines: wrapLabel(title, lead, size) };
}

/**
 * What the keyboard of the start page may take: the room that the words leave empty in a wide or a tall window.
 * @param {import('./view-layout.js').Layout} layout
 * @param {number} lines  lines of the title of the song
 * @returns {number} px; 0 where there is no room for one
 */
export function firstRoom(layout, lines) {
  const { columns, low, band, footer, text } = layout.page;
  if (low || layout.width < 720) return 0;
  const words = (columns === 2 ? 22 * text : 28 * text + footer) + (lines - 1) * 1.5 * layout.type.label;
  const left = Math.floor(layout.height - band - words);
  return left < 160 ? 0 : Math.min(left, 360);
}

// The other ways in as cards: how many of them stand side by side, and what is on each: with its sentence, or where there
// is no room for that its name alone. `chosen` is the input there is already (settings.input): the microphone as a way on
// from the microphone is another one. `recording` is what becomes of the sound (Model): that is said under the microphone.
function waysCards({ ways, chosen, recording }, plan, layout) {
  const across = plan.brief || (!plan.beside && layout.width >= 720);
  const cols = !across ? 1 : ways.length > 3 || plan.ways < THREE_WAYS ? 2 : ways.length;
  const said = { ...INPUT_ABOUT, mic: RECORDED[recording].mic };
  const cards = ways.map((way) => {
    const { icon, title, name, about = said[way] } = way === 'mic' && way === chosen ? ANOTHER_MIC : WAYS[way];
    return { way, icon, name: cols > 1 ? name : title, about: plan.brief ? '' : about };
  });
  return { cols, cards };
}

// px they take with their heading: an upper estimate, from the measures view-pages.css gives them.
function waysHeight(others, plan, layout) {
  const { text } = layout.page;
  const { cols, cards } = waysCards(others, plan, layout);
  const inner = (plan.ways - 8 * (cols - 1)) / cols - (plan.brief ? 14 : 70); // between its edges, and before the mark at its end
  const tall = cards.map(({ name, about }) => {
    const size = plan.brief ? Math.max(15, text * 0.84) : text * 1.08;
    const named = linesOf(name, inner, size) * size * 1.15;
    return plan.brief ? 48 + named : 23 + named + linesOf(about, inner / REGULAR, text * 0.86) * text * 0.86 * 1.2;
  });
  let height = layout.type.label * 0.9 + text * 0.4;
  for (let i = 0; i < tall.length; i += cols) height += 8 + Math.max(66, ...tall.slice(i, i + cols));
  return height;
}

const WHAT = 'This page listens to your piano.';
const HOW = {
  follow: 'It shows which keys to strike and moves on when they are right.',
  along: 'It shows which keys to strike and marks what was in time.',
};
const LIMITS = 'It may miss a chord: strike it once more and let it ring.';
// 'It' is the page, named in the sentence before. Behind the other ways in that sentence is out of sight.
const onItsOwn = (said) => said.replace(/^It /, 'This page ');
const CH = 0.556; // em: the width of a figure, in which view-pages.css says how long a line may be
const BOARD_LEAST = 130; // px: a keyboard lower than this, with its flags, is no picture of a piano

/**
 * What the start page says beside its buttons, and where. The song with its key, what can be chosen, the place practice
 * goes on from and the other ways in have to be in sight without scrolling. What the page says of itself has the room
 * they leave. Where that is not enough for all of it, it stands closer on a phone: what it does and what becomes of the
 * sound share a paragraph, or the other ways in do without their sentences, or both; then all there is stands closer. Only
 * where that does not help either a sentence goes: its limits first, then what it does, and what becomes of the sound last, for
 * that is what a person wants to know who is asked for a microphone: even the first sentence of the page goes before it. What
 * has gone stands behind the other ways in. A keyboard at the foot of the page gives up a quarter of its height before a
 * sentence goes, and more where that does not help: a page that has one is never scrolled. Where there is none a title that is larger
 * than the headings gives up as much of that as is missing, before the other ways lose their sentences or the page one of its own.
 * @param {import('./model.js').Model} model  `song`, `settings`, `input` and `start` are read
 * @param {import('./view-layout.js').Layout} layout
 * @param {string} [lack]  the sentence under the choices (picksPlan)
 * @returns {{ title: { size: number, lines: string[] }, facts: string, tight: boolean, brief: boolean, what: string,
 *   how: string, sound: string, limits: string, later: { how: string, sound: string, limits: string }, fold: boolean,
 *   board: number, spare: number }}
 *   `title` as titlePlan has it, or smaller; `facts` the line under it: the key of the song and its tempo, and that it has lyrics
 *   where the line holds that as well. `tight`: everything stands closer, as it always does in a low window. `brief`: another way
 *   in is a mark with its name and no sentence (`brief` of startWays, and in more windows than there). What is said in the lead, each
 *   '' where it is not: `what` (the first sentence of the page), `how` (what it does, or that and in short what becomes of the sound, or
 *   the second of them alone), `sound` (what becomes of the sound, as a note) and `limits` (another note); in `later` what is said
 *   behind the other ways. `fold`: there is no room reckoned for that, so it begins under the edge of what is in sight. `board`: px
 *   for the keyboard, 0 for none. `spare`: px that stay free, less than 0 where the window is too low for all that has to be in sight
 */
export function leadPlan(model, layout, lack = '') {
  const { song, settings, recording } = model;
  const { low, columns, band, footer, button, text } = layout.page;
  const { label } = layout.type;
  const plan = startWays(layout);
  const { main, others, returning, setup } = startPlan(model);
  const { lead: width, room } = plan;
  const title = titlePlan(song.title, layout);
  const liked = firstRoom(layout, title.lines.length);
  const tall = title.lines.length * 1.16 - 0.16; // its height, in sizes of its type

  // Every height with the space over it, as view-pages.css sets them.
  const bold = (said, height) => linesOf(said, width, text) * text * height;
  const plain = (said, wide) => linesOf(said, wide / REGULAR, text) * text * 1.3;
  const noteHeight = (note, wide) => (note ? 8 + plain(note, Math.min(wide, 58 * CH * text) - 32) : 0);
  const saidHeight = ({ how, sound, limits }, wide) => (how ? 5 + plain(how, Math.min(wide, 54 * CH * text)) : 0)
    + (sound || limits ? 3 + noteHeight(sound, wide) + noteHeight(limits, wide) : 0);
  const sideOf = (small) => waysHeight({ ways: others, chosen: main, recording }, { ...plan, brief: small }, layout);
  const { side: abreast, said: why } = picksPlan(layout, lack);
  const music = [song.keyName, song.bpm ? `${song.bpm} BPM` : ''].filter(Boolean).join(' \u00b7 ');
  const sung = `${music} \u00b7 with lyrics`;
  const facts = song.lyrics && linesOf(sung, width, text) === 1 ? sung : music;

  // How all that has to be in sight in the lead stands: `tight` as close as it can. With the px it takes, and those there are
  // between the band and the footer, without the space at both ends.
  const standing = (tight) => {
    const named = title.size * tall + (facts ? (tight ? 6 : 9) + bold(facts, 1.25) : 0);
    const below = why ? (tight ? 6 : 8) + why : 0;
    const line = plan.line && plan.line + below;
    const picks = plan.line ? 0 : (tight ? 0 : 2) + (abreast ? 1 : 2) * (plan.pick + (tight ? 6 : 8)) + below;
    const above = tight ? 8 : 14;
    const place = above + label * 0.8 + (tight ? 19 : 25); // the box it stands in
    const goes = setup.length ? (model.start.place ? place : above) + bold(setup.join(' \u00b7 '), 1.3) : 0;
    const height = layout.height - band - line - (columns === 2 ? 40 : footer + (liked ? 26 : line ? 6 : tight ? 12 : 18));
    return { tight, lead: named + picks + goes, height };
  };
  const phone = !low && !plan.beside && !liked;
  const stands = (phone ? [false, true] : [low]).map(standing);
  // Beside the lead of a low window the other ways may have to do without their sentences though it is not that low.
  const small = plan.brief || (plan.line > 0 && sideOf(false) > stands[0].height);

  const first = returning ? '' : WHAT;
  const how = returning ? '' : HOW[settings.mode] || HOW.follow;
  const { long, short } = returning && main !== 'mic' ? { long: '', short: '' } : RECORDED[recording];
  const sound = main === 'mic' ? long : short; // the first speaks of what the microphone hears
  const limits = !returning && room >= 450 ? LIMITS : '';
  const nothing = { how: '', sound: '', limits: '' };
  // One group for as much as can be said, the most first; in a group the same in less and less room, at last under a smaller title.
  const [all, close] = [{ how, sound, limits }, { how: [how, short].filter(Boolean).join(' '), sound: '', limits }];
  const less = [
    [{ ...all, limits: '' }, { ...close, limits: '' }],
    [{ ...nothing, sound }, { ...nothing, how: short }],
    ...(liked ? [] : [[{ ...nothing, what: '', how: short }]]),
    [nothing],
    ...(liked ? [] : [[{ ...nothing, what: '' }]]),
  ];
  // Behind the other ways in is out of sight on a phone: before a sentence goes there, the rest stands closer.
  const closer = (group) => stands.flatMap((stand) => group.map((form) => ({ ...form, brief: true, stand })));
  const groups = phone ? [...(small ? [] : [[all, close]]), ...[[all, close], ...less].map(closer)] : [[all], ...less];
  const larger = liked ? 0 : Math.max(0, title.size - label); // px that the title can give
  const tried = groups.flatMap((group) => [...group, { ...group[group.length - 1], gives: larger }]);
  const forms = tried.map(({ brief = small, what = first, stand = stands[0], gives = 0, ...form }) => {
    const later = { ...nothing };
    if (!form.how.includes(how)) later.how = what === first ? onItsOwn(how) : `${first} ${how}`;
    if (!form.sound && !form.how.includes(short)) later.sound = sound;
    if (!form.limits) later.limits = later.how ? limits : onItsOwn(limits);
    const under = saidHeight(later, plan.ways);
    const behind = under && 14 + under;
    // What has gone need not be in sight; but a keyboard under it would be pushed out of the window with it.
    const over = sideOf(brief) + (liked ? behind : 0);
    const { tight, lead, height } = stand;
    const opens = what ? (tight ? 8 : 13) + whatSize(width, layout) * 1.16 : form.how ? 3 : 0;
    const words = lead - gives * tall + opens + saidHeight(form, width) + (columns === 2 ? 20 + button : 0);
    const need = plan.beside ? Math.max(words, over) : words + (tight ? 8 : plan.under) + over;
    return { tight, brief, what, ...form, later, gives, spare: height - need };
  });
  // The keyboard gives a quarter before a sentence goes, as long as it stays a picture of one.
  const most = Math.max(...forms.map((form) => form.spare));
  const least = !liked || most < BOARD_LEAST ? 0 : Math.min(Math.max(BOARD_LEAST, liked * 0.75), most);
  const { spare, gives, ...said } = forms.find((form) => form.spare >= least) || forms[forms.length - 1];
  const board = least > 0 ? Math.min(liked, Math.floor(spare)) : 0;
  const stays = Math.min(gives, Math.max(0, Math.floor(spare / tall))); // the title gives no more than is missing
  const size = title.size - gives + stays;
  return { title: { ...title, size }, facts, ...said, fold: !liked, board, spare: spare - board - stays * tall };
}

// px: the size of the first sentence of the page, which stands on one line.
const whatSize = (width, layout) => Math.min(layout.type.text, Math.floor(width / captionEm(WHAT)));

// ---------------------------------------------------------------- pure: sound check

/**
 * The level ladder of the sound check: thirteen steps of 5 dB from -65 dBFS up to 0. Its zones are the
 * controller's (soundcheck.js: quiet below -45 dBFS, loud above -10): four steps of QUIET, seven of GOOD, two of LOUD.
 * @type {Readonly<{ steps: number, floor: number, db: number, quiet: number, good: number, loud: number }>}
 */
export const LADDER = Object.freeze({ steps: 13, floor: -65, db: 5, quiet: 4, good: 7, loud: 2 });
const STRIKE_RISE = 3; // steps the level rises by at a strike, and by less while a key rings or the room is loud

/**
 * How many steps of the ladder a level lights.
 * @param {number} level  dBFS, as `heard` gives it; anything that is not a number lights none
 * @returns {number} 0 to 13: -27 dBFS lights 8, anything at or under -65 none, anything over -5 all
 */
export function ladderLit(level) {
  if (!Number.isFinite(level)) return 0;
  return clamp(Math.ceil((level - LADDER.floor) / LADDER.db), 0, LADDER.steps);
}

/**
 * Follows the level from one `heard` to the next, so that its highest step since the last strike can stay marked: what
 * the word under the ladder is judged by has long died away when it is read.
 * @param {{ top: number, dip: number }} was  the highest step of the last strike, and the lowest since; 0 and 0 at first
 * @param {number} lit  the steps lit now (ladderLit)
 * @returns {{ top: number, dip: number }}
 */
export function followStrike(was, lit) {
  if (lit >= was.top || lit - was.dip >= STRIKE_RISE) return { top: lit, dip: lit };
  return { top: was.top, dip: Math.min(was.dip, lit) };
}

/**
 * How tall the findings of a sound check are with their heading, in the columns view-pages.css sets them in once the
 * check is over: an upper estimate.
 * @param {Array<{ label: string, text: string }>} findings
 * @param {import('./view-layout.js').Layout} layout
 * @param {boolean} [bare=false]  without the heading
 * @returns {number} px
 */
export function foundHeight(findings, layout, bare = false) {
  const { pad, text, columns } = layout.page;
  const { type } = layout;
  const content = layout.width - 2 * pad;
  const across = waysPlan(layout).beside ? 2 : 1;
  const width = Math.min(30 * text, ((columns === 2 ? ((content - 56) * 2) / 3 : content) - 32 * (across - 1)) / across);
  const each = findings.map((finding) => {
    const [lead, rest] = leadOf(finding.text);
    const under = rest ? linesOf(rest, width, text) * text * 1.3 : 0;
    return 12 + type.label * 0.72 + 3 + linesOf(lead, width, type.text) * type.text * 1.16 + under;
  });
  let height = bare ? 0 : 18 + type.label * 0.9;
  for (let i = 0; i < each.length; i += across) height += Math.max(...each.slice(i, i + across));
  return Math.ceil(height);
}

/**
 * How the sentence of the sound check is set: as large as the message of the practice screen, or up to a tenth smaller where
 * that saves a line, whose height the keyboard then has.
 * @param {string[]} texts  all it may say
 * @param {import('./view-layout.js').Layout} layout
 * @returns {{ size: number, lines: number }} `size` px; `lines` of the longest of them
 */
export function askPlan(texts, layout) {
  const linesAt = (size) => Math.max(...texts.map((text) => linesOf(text, layout.width - 2 * layout.page.pad, size)));
  let size = layout.type.text;
  const lines = linesAt(Math.ceil(size * 0.9));
  while (linesAt(size) > lines) size -= 1;
  return { size, lines };
}

/**
 * How the sound check shares out the height between the band and the footer. Both hands are at the piano: the sentence
 * that names the key, the keyboard and the level under it have to stand there without scrolling, and so has the result
 * when the check is over, to which the keyboard then gives way.
 * @param {import('./view-layout.js').Layout} layout
 * @param {number} lines  lines of the sentence at its longest
 * @param {number} [found=0]  once the check is over: px of its findings (foundHeight)
 * @param {number} [pick=0]  px of the choice of the names, where that stands under the level and not in the band
 * @param {number} [noted=0]  lines of what stands under the level, where that has something to say that must not be out of sight
 * @param {number} [rec=0]  px of the switch of the recordings and the space over it, where the keyboard gives way to it: in one column,
 *   in a window that is not low
 * @returns {{ said: number, board: number }} px: `said` for the sentence with the space round it; `board` the most the
 *   keyboard may take, 0 where it has to go
 */
export function checkPlan(layout, lines, found = 0, pick = 0, noted = 0, rec = 0) {
  const { band, footer, low, columns } = layout.page;
  const said = Math.ceil(lines * layout.type.text * 1.16) + (low ? 10 : 24);
  const room = layout.height - band - footer - said;
  if (found) return { said, board: room - found < 170 ? 0 : room - found };
  // Under the keyboard the level; in a wide window, which has the height, all else there is to read; in a small one the
  // line under the level whole, or not at all, and the choice of the names under that where the keyboard stays large.
  const read = noted ? 86 + Math.ceil(noted * layout.page.text * 1.3) : 130;
  const all = room - 130 - (pick + 10);
  if (rec) {
    // The switch in sight under the level, and the choice of the names as well where the keyboard stays large.
    const most = [read + rec + (pick ? pick + 16 : 0), read + rec].find((under, at) => room - under >= (at ? 140 : 200));
    if (most) return { said, board: room - most };
  } else if (pick && !low && all >= 200) {
    return { said, board: all };
  }
  const under = noted ? read : room < 380 ? 70 : 130;
  return { said, board: room - (low ? 40 : columns === 2 ? 200 : under) };
}

/**
 * What the sound check says over its keyboard: which key to strike, or the chord, and at the end how many were heard.
 * @param {import('./model.js').SoundCheck} check
 * @param {string} status  `model.input.status`
 * @param {string[]} called  how every key is called (Display.names)
 * @param {import('./words.js').Naming} [naming]
 * @returns {string} 'Now: B♭, the third B♭ below middle C.' · 'Once more: …' · 'Now a chord: …' · 'The microphone is starting.' ·
 *   '3 of 4 keys heard. Not heard: A♭.'
 */
export function checkWords({ keys, chord, finished }, status, called, naming = {}) {
  if (finished) {
    const lost = keys.filter((key) => key.state === 'missed').map((key) => sentenceName(called[key.midi]));
    return checkedLine({ keys: keys.length, lost, chord: chord && chord.state });
  }
  if (status === 'starting') return 'The microphone is starting.';
  if (status === 'recovering') return 'The microphone is coming back.';
  if (chord && chord.state === 'now') return chordAsk({ ...chord, naming });
  const asked = keys.find((key) => key.state === 'now');
  return asked ? askWords(asked, called, naming.names) : '';
}

const askWords = ({ midi, tries }, called, names) => (
  `${tries > 0 ? 'Once more' : 'Now'}: ${sentenceName(called[midi])}, ${whereIsKey(midi, called[midi], names)}.`
);

// What one hand has of the chord, for somebody who does not see it.
function handWords({ keys }, hand, called) {
  const names = keys.filter((key) => key.hand === hand).map((key) => sentenceName(called[key.midi]));
  return names.length ? `${hand === 'L' ? 'left' : 'right'} hand ${listOf(names)}` : '';
}

const KEY_WORDS = { done: 'heard', now: 'asked for now', todo: 'still to come', missed: 'not heard' };
const MIC_STATES = {
  listening: ['tick', 'On'],
  starting: ['ring', 'Starting'],
  recovering: ['ring', 'Coming back'],
  paused: ['pause', 'Paused'],
};

// ---------------------------------------------------------------- pure: trouble

const TROUBLE_TITLES = {
  'insecure-context': 'No microphone here',
  unsupported: 'No microphone here',
  'permission-denied': 'Microphone blocked',
  'blocked-by-embedder': 'Microphone blocked',
  'host-refused': 'Microphone blocked',
  'host-never': 'No microphone here',
  'host-late': 'Reload the page',
  'no-microphone': 'No microphone found',
  'microphone-busy': 'Microphone busy',
  'context-failed': 'Sound did not start',
  'engine-failed': 'Listening trouble',
  'device-lost': 'Microphone lost',
  unknown: 'Microphone trouble',
  'midi-refused': 'MIDI keyboard blocked',
  'midi-unsupported': 'No MIDI here',
};

// What the big button of that page is where it is not to try again (model.js Trouble `fix`).
const FIXES = {
  permissions: { act: 'permissions', words: ['Open the permissions', 'Permissions'] },
  copy: { act: 'copy-link', words: ['Copy the link', 'Copy link'] },
  open: { act: '', words: ['Open in your browser', 'Open in browser', 'Browser'] },
};

/**
 * The heading of the trouble page for an error code of mic.js or host.js (or of the MIDI keyboard), and what it is about.
 * @param {string} code  `trouble.code`
 * @returns {{ title: string, icon: 'micoff' | 'midi', kind: 'mic' | 'midi' }} a code this list does not know is
 *   'Microphone trouble', or 'MIDI keyboard trouble' when it starts with 'midi'
 */
export function troubleHeading(code) {
  const kind = String(code).startsWith('midi') ? 'midi' : 'mic';
  const other = kind === 'midi' ? 'MIDI keyboard trouble' : 'Microphone trouble';
  const title = Object.hasOwn(TROUBLE_TITLES, code) ? TROUBLE_TITLES[code] : other;
  return { title, icon: kind === 'midi' ? 'midi' : 'micoff', kind };
}

// ---------------------------------------------------------------- pure: summary

/**
 * The large counts of a summary, kept apart, in the order they are set.
 *
 * Follow: confirmed, not confirmed, moved on by you (and missed, should the pass have any). Play-along
 * (`summary.timed`): in time (confirmed without the early and the late ones), early, late, missed (and not
 * confirmed and moved on, should it have any). What a microphone missed is 'Not heard': it may well have been
 * played. A MIDI keyboard and the screen keys are read, not heard, and leave no doubt: 'Not confirmed' is then only
 * there when it counts something. With the steps that were never played the counts add up to `summary.steps`.
 *
 * @param {import('./model.js').SummaryView} summary
 * @returns {Array<{ key: string, count: number, icon: string, lines: [string, string] }>} `key` is 'confirmed',
 *   'intime', 'unconfirmed', 'moved', 'early', 'late' or 'missed'; `icon` a key of view-glyphs.js ICONS; `lines` the
 *   two lines of the caption (the second may be '')
 */
export function tallyOf(summary) {
  const { confirmed, unconfirmed, moved, missed, early, late, timed } = summary;
  const byEar = summary.input === 'mic';
  const cell = (key, count, icon, a, b = '') => ({ key, count, icon, lines: [a, b] });
  const doubt = cell('unconfirmed', unconfirmed, STATUS_ICON.unconfirmed, 'Not', 'confirmed');
  const passed = cell('moved', moved, STATUS_ICON.skipped, 'Moved on', 'by you');
  const lost = byEar ? cell('missed', missed, STATUS_ICON.miss, 'Not', 'heard') : cell('missed', missed, STATUS_ICON.miss, 'Missed');
  if (timed) {
    return [
      cell('intime', confirmed - early - late, STATUS_ICON.hit, 'In time'),
      cell('early', early, STATUS_ICON.early, 'Early'),
      cell('late', late, STATUS_ICON.late, 'Late'),
      lost,
      ...(unconfirmed ? [doubt] : []),
      ...(moved ? [passed] : []),
    ];
  }
  return [
    cell('confirmed', confirmed, STATUS_ICON.hit, 'Confirmed', byEar ? 'by ear' : ''),
    ...(byEar || unconfirmed ? [doubt] : []),
    passed,
    ...(missed ? [lost] : []),
  ];
}

/**
 * What the counts mean, in a sentence or three.
 * @param {import('./model.js').SummaryView} summary
 * @returns {{ text: string, unplayed: number }} 'Out of 71 steps. Not confirmed means I could not be sure, never that
 *   you played it wrong.' and how many steps of the stretch were not played at all
 */
export function tallyWords(summary) {
  const { confirmed, unconfirmed, moved, missed, early, late, timed } = summary;
  const byEar = summary.input === 'mic';
  const steps = plural(summary.steps, 'step', 'steps');
  const said = [timed ? `${confirmed} of ${steps} confirmed${byEar ? ' by ear' : ''}.` : `Out of ${steps}.`];
  if (early + late > 0) said.push('Early and late keys were still the right keys.');
  if (byEar && missed) said.push('Not heard means that I did not catch it, never that you did not play it.');
  else if (byEar || unconfirmed) said.push('Not confirmed means I could not be sure, never that you played it wrong.');
  return { text: said.join(' '), unplayed: summary.steps - confirmed - unconfirmed - moved - missed };
}

const TALLY_GAP = 16; // px between two counts of the tally
const TALLY_RULE = 13; // px a count gives to the rule at its left and the space after it
const TALLY_CAPTION_LEAST = 14; // px: no caption is set smaller, whatever the room

/**
 * How the tally of a summary is set: how many of its counts stand in each row, how large their numerals and
 * their captions are, and whether a caption stands under its mark or beside it.
 *
 * The counts stand in as few rows as hold the longest line of a caption in a cell (captionEm), and every row is
 * filled. A caption may be set smaller than liked for that: down to four fifths of the size liked, and
 * never under 14 px (three counts in one row on a phone of 360 px are worth a caption of 16 px for 17). Every
 * count has a rule at its left, which takes 13 px of its cell. The numerals are as large as liked (72 px at
 * most when the counts take more than one row) unless the longest of them would then fill more than 92% of
 * its cell.
 *
 * @param {Array<{ count: number, lines: [string, string] }>} cells  the counts (tallyOf)
 * @param {number} width  px the tally has
 * @param {number} liked  px: the numeral size liked
 * @param {number} caption  px: the caption size liked
 * @returns {{ rows: number[], size: number, caption: number, stacked: boolean }} `rows`: counts in each row, the
 *   fuller rows first; `size`: px of the numerals, a whole number, 40 at least; `caption`: px of the captions, to a
 *   tenth, the size liked at most; `stacked`: the caption stands under its mark
 */
export function tallyPlan(cells, width, liked, caption) {
  const count = cells.length;
  const em = Math.max(...cells.flatMap((cell) => cell.lines.map(captionEm)));
  const least = Math.min(caption, Math.max(TALLY_CAPTION_LEAST, caption * 0.8));
  const roomOf = (columns) => (width - TALLY_GAP * (columns - 1)) / columns - TALLY_RULE;
  let deep = 1;
  while (deep < count && roomOf(Math.ceil(count / deep)) < em * least) deep++;
  const rows = Array.from({ length: deep }, (_, row) => Math.ceil((count - row) / deep));
  const room = roomOf(rows[0]);
  const set = clamp(Math.floor((room / em) * 10) / 10, least, caption);
  const digits = Math.max(...cells.map((one) => String(one.count).length));
  const most = Math.max(40, deep > 1 ? Math.min(liked, 72) : liked);
  const size = Math.round(clamp((room * 0.92) / (digits * LABEL_EM_DIGIT * LABEL_SLACK), 40, most));
  return { rows, size, caption: set, stacked: room < em * set + 34 };
}

/**
 * The widths of the blocks of the summary page, from the Layout: the style sheet is given the same numbers
 * (as custom properties on the page's own element), so what is reckoned here is what is drawn.
 *
 * Under 600 px everything is one column: the counts, what they mean, the hardest spots, the marked part. From 600 px
 * the sentences stand beside the numerals. In a low window, a phone on its side, the hardest spots stand beside the
 * counts instead, and with two columns (`layout.page.columns`) beside the marked part.
 *
 * @param {import('./view-layout.js').Layout} layout
 * @returns {{ gap: number, side: number, tally: number, left: number, part: number }} px, whole numbers:
 *   `gap` the space between two blocks side by side, `side` the width of the sentences beside the numerals (0 when
 *   they stand under them), `tally` the width of the numerals, `left` that of the left one of two columns (all there
 *   is when there is one), `part` the width of the marked part
 */
export function summaryPlan(layout) {
  const { pad, columns, low } = layout.page;
  const content = layout.width - 2 * pad;
  const two = columns === 2;
  const gap = two ? 56 : 32;
  if (low && layout.width >= 600) {
    const left = Math.round((content - gap) * 0.54);
    return { gap, side: 0, tally: left, left, part: content };
  }
  const side = layout.width >= 600 ? clamp(Math.round(content * (two ? 0.36 : 0.42)), 240, 460) : 0;
  const left = two ? Math.round((content - gap) * 0.42) : content;
  return { gap, side, tally: side ? content - gap - side : content, left, part: two ? content - gap - left : content };
}

const PART_BAR = 160; // px a whole bar of the marked part likes to have
const PART_PAD = 12; // px between a bar line and the middle of the first mark that may stand there
const STATUS_ORDER = ['hit', 'early', 'late', 'unconfirmed', 'skipped', 'miss', 'pending'];
const STATUS_WORDS = {
  hit: 'confirmed', early: 'early', late: 'late', miss: 'missed', skipped: 'moved on', unconfirmed: 'not confirmed', pending: 'not played',
};
const statusWord = (status, input) => (status === 'miss' && input === 'mic' ? 'not heard' : STATUS_WORDS[status]);

/**
 * Lays the marked part out: every bar of the stretch in rows, every step on its bar at its beat.
 *
 * A row holds as many whole bars as fit at 160 px a bar (two at least, eight at most); a bar shorter than the
 * longest of the stretch (a pickup) is narrower in proportion, never under a third. Within a bar the marks
 * stand where their steps fall in time and are then moved apart until they no longer cover one another;
 * where a bar has more steps than room, its marks are set smaller (7 px at least) and evenly.
 *
 * @param {import('./model.js').SummaryView} summary
 * @param {import('./chart.js').Chart} chart  the chart the pass was played on
 * @param {number} width  px a row has
 * @returns {{ perRow: number, rows: Array<{ fill: number, cells: Array<{ spot: number, bars: Array<{ bar: number,
 *   label: string, weight: number, step: number, size: number, marks: Array<{ step: number, status: string,
 *   wrong: number, at: number }> }> }> }> }}
 *   `perRow`: whole bars to a row. A row's `cells` are its bars in order, the neighbouring bars of one hard
 *   spot together in one cell (`spot`: index into `summary.spots`, -1 for a bar of none); `fill` is the room
 *   left at the end of a row that is not full, in whole bars. A bar's `weight` is its width in whole bars,
 *   `step` its first step, `size` the px of its marks, and `at` the middle of a mark in percent of the bar's
 *   width.
 */
export function partPlan(summary, chart, width) {
  const perRow = clamp(Math.floor(width / PART_BAR), 2, 8);
  const meters = new Map(chart.bars.map((bar) => [bar.number, bar]));
  const lengthOf = (number) => {
    const meter = meters.get(number);
    return meter ? (meter.num * 4) / meter.den : 4;
  };
  const longest = Math.max(...summary.bars.map((bar) => lengthOf(bar.bar)));
  const spotOf = (bar) => summary.spots.findIndex((spot) => bar.steps[0].step >= spot.from && bar.steps[0].step <= spot.to);
  const base = width < 600 ? 17 : 19;
  const placed = summary.bars.map((bar) => {
    const meter = meters.get(bar.bar);
    const marks = bar.steps.map((mark, at) => {
      const share = meter ? (chart.steps[mark.step].beat - 1) / meter.num : at / bar.steps.length;
      return { step: mark.step, status: mark.status, wrong: mark.wrong, at: clamp(share, 0, 1) };
    });
    const weight = clamp(lengthOf(bar.bar) / longest, 1 / 3, 1);
    return { bar: bar.bar, label: bar.label, weight, step: bar.steps[0].step, size: base, marks, spot: spotOf(bar) };
  });

  // The rows: a short bar rides along with the whole ones.
  const rows = [];
  let row = null;
  let sum = 0;
  for (const bar of placed) {
    if (!row || sum + bar.weight > perRow + 0.4) {
      row = [];
      sum = 0;
      rows.push(row);
    }
    row.push(bar);
    sum += bar.weight;
  }

  return {
    perRow,
    rows: rows.map((list) => {
      const total = list.reduce((all, bar) => all + bar.weight, 0);
      const scale = Math.max(perRow, total);
      const cells = [];
      for (const bar of list) {
        const px = Math.max(48, (width * bar.weight) / scale);
        const room = Math.max(1, px - 2 * PART_PAD);
        const count = bar.marks.length;
        const gap = count > 1 ? Math.min(bar.size + 1, room / (count - 1)) : bar.size + 1;
        bar.size = Math.round(clamp(gap - 0.5, 7, bar.size) * 10) / 10;
        const xs = bar.marks.map((mark) => PART_PAD + mark.at * room);
        for (let i = 1; i < count; i++) xs[i] = Math.max(xs[i], xs[i - 1] + gap);
        if (xs[count - 1] > PART_PAD + room) {
          xs[count - 1] = PART_PAD + room;
          for (let i = count - 2; i >= 0; i--) xs[i] = Math.min(xs[i], xs[i + 1] - gap);
        }
        bar.marks.forEach((mark, i) => {
          mark.at = Math.round((xs[i] / px) * 1000) / 10;
        });
        const last = cells[cells.length - 1];
        const { spot, ...drawn } = bar;
        if (last && spot >= 0 && last.spot === spot) last.bars.push(drawn);
        else cells.push({ spot, bars: [drawn] });
      }
      return { fill: Math.max(0, Math.round((perRow - total) * 100) / 100), cells };
    }),
  };
}

/**
 * What a bar of the marked part holds, in words: for the name of its button.
 * @param {{ label: string, marks: Array<{ status: string, wrong: number }> }} bar  a bar of partPlan
 * @param {'mic' | 'midi' | 'keys'} input  what the pass was judged by
 * @returns {string} 'Bar 8: 9 confirmed, 1 not confirmed, 2 moved on, 1 wrong key' · 'Pickup bar: 1 confirmed'
 */
export function barWords(bar, input) {
  const bits = [];
  for (const status of STATUS_ORDER) {
    const count = bar.marks.filter((mark) => mark.status === status).length;
    if (count) bits.push(`${count} ${statusWord(status, input)}`);
  }
  const wrong = bar.marks.reduce((sum, mark) => sum + mark.wrong, 0);
  if (wrong) bits.push(plural(wrong, 'wrong key', 'wrong keys'));
  return `${bar.label === 'P' ? 'Pickup bar' : `Bar ${bar.label}`}: ${bits.join(', ')}`;
}

// ---------------------------------------------------------------- markup

const PAGE_NAMES = {
  loading: 'Piano', empty: 'Piano', start: 'Piano', soundcheck: 'Sound check', trouble: 'Trouble', summary: 'Summary',
};

function bandHtml(band, layout) {
  const plan = bandPlan(band, layout);
  const way = (act, word, cls) => (
    `<button type="button" class="btn ${cls}" data-act="${act}" data-id="${act}"${plan.caption ? '' : ` aria-label="${word}"`}>` +
    `${iconSvg(act)}${plan.caption ? lab(word) : ''}</button>`
  );
  return (
    `${band.icon ? iconSvg(band.icon, 'pg-mark') : ''}` +
    // The view gives the heading the focus when the page comes up, and put() again when it is written anew.
    `<h1 class="pg-title" data-id="title" tabindex="-1">${lab(band.title, '', plan.size)}</h1>` +
    `${plan.sub ? lab(band.sub, 'pg-sub', Math.round(plan.size * SUB_SHARE)) : ''}` +
    `${plan.songs ? way('songs', 'Songs', 'pg-songs') : ''}${band.menu ? way('menu', 'Menu', 'pg-menu') : ''}` +
    `${band.names ? namesHtml(band.names, 'pg-names') : ''}`
  );
}

// A line of buttons, each in the form footerPlan chose for it. `after`: the mark stands behind the word.
function buttonsHtml(buttons, width, layout) {
  const plan = footerPlan(buttons, width, layout.type.label);
  const row = buttons.map(({ act, cls, id, data = '', after = false, href = '' }, at) => {
    const { text, icon } = plan.forms[at];
    const mark = icon ? iconSvg(icon) : '';
    const word = lab(text);
    const held = after ? word + mark : mark + word;
    if (href) return `<a class="btn ${cls}" href="${esc(href)}" target="_blank" rel="noopener" data-id="${id}">${held}</a>`;
    return `<button type="button" class="btn ${cls}" data-act="${act}" data-id="${id}"${data}>${held}</button>`;
  });
  return `<div class="pg-row" style="--fs:${plan.size}px">${row.join('')}</div>`;
}

const footHtml = (buttons, layout) => (buttons.length ? buttonsHtml(buttons, layout.width - 2 * layout.page.pad, layout) : '');

// Every wording with its mark first, then without it.
const forms = (texts, icon) => texts.flatMap((text) => [{ text, icon }, { text }]);

// The other ways: a card each, with what it is in a sentence, or small ones side by side with a mark and a name; four of
// them two by two.
function waysHtml(heading, others, plan, layout) {
  const { cols, cards } = waysCards(others, plan, layout);
  const card = ({ way, icon, name, about }) => {
    const data = way === 'listen' || way === 'stay' ? `data-act="${way}"` : `data-act="start" data-input="${way}"`;
    const words = `<b>${esc(name)}</b>${about ? `<span>${esc(about)}</span>` : ''}`;
    return `<button type="button" class="btn alt" ${data} data-id="way-${way}">${words}${iconSvg(icon)}</button>`;
  };
  // The heading is of the size view-pages.css gives an h2, and smaller where its column is narrow.
  const size = labelSize(heading, plan.ways, layout.type.label * 0.9);
  return (
    `<h2>${lab(heading, '', size)}</h2>` +
    `<div class="alts${plan.brief ? ' brief' : ''}" style="--alts:${cols}">${cards.map(card).join('')}</div>`
  );
}

// ---- no song yet

const fileToldHtml = (asked, width) => (
  (asked ? `<h2>${lab(FILE_ASKED)}</h2>` : '') +
  fileTold(width).map(({ words, drop }) => `<p${drop ? ' class="em-drop"' : ''}>${words}</p>`).join('')
);

// What the notes are called while there is no song whose key would spell them.
const PLAIN_NAMES = Object.fromEntries(NOTE_NAMES.map((names) => (
  [names, Array.from({ length: 128 }, (_, midi) => noteName(midi, { names, octave: false }))]
)));

// ---- start

const songHtml = ({ title, facts }) => (
  `<h2 class="st-song" style="--fs:${title.size}px">${title.lines.map((line) => lab(line)).join(' ')}</h2>` +
  `${facts ? `<p class="st-facts">${sentenceHtml(facts)}</p>` : ''}`
);

// What a choice is about, beside its values.
const titleHtml = (said, lines = 1) => `<span aria-hidden="true">${lines === 2 ? inTwo(said).join(' <br>') : said}</span>`;

// What can be chosen before the first note is played: what it is about, and its values side by side.
function picksHtml(settings, layout, lack) {
  const { names, score } = settings;
  const { side, titles, words, title, word, halves } = picksPlan(layout, lack);
  const { pick } = startWays(layout);
  const sizes = `--pick:${pick}px;--title:${title}px;--word:${word}px${side ? '' : `;--halves:${halves[0]}fr ${halves[1]}fr`}`;
  return (
    `<div class="st-pick${side ? ' side' : ''}" style="${sizes}">${titleHtml(SCORE_TITLE, titles)}${scoreHtml(score, 'segs', words)}` +
    `${titleHtml(NAMES_TITLE, titles)}${namesHtml(names, 'segs')}${lack ? `<p class="st-lack">${lack}</p>` : ''}</div>`
  );
}

// The names of the notes once more, for the sound check: a line from margin to margin.
function namesPickHtml({ names }, layout) {
  const { pad, text } = layout.page;
  const { pick } = waysPlan(layout);
  const buttons = namesEm() * pick * PICK_NAMES + NOTE_NAMES.length * pickChrome(layout);
  const title = Math.min(text, Math.floor((layout.width - 2 * pad - PICK_GAP - buttons) / captionEm(NAMES_TITLE)));
  return `<div class="st-pick" style="--pick:${pick}px;--title:${title}px">${titleHtml(NAMES_TITLE)}${namesHtml(names, 'segs')}</div>`;
}

const noteHtml = (icon, note) => (note ? `<li>${iconSvg(icon)}<span>${note}</span></li>` : '');
const saidHtml = ({ how = '', sound = '', limits = '' }) => (
  (how ? `<p class="st-how">${how}</p>` : '') +
  (sound || limits ? `<ul class="st-notes">${noteHtml('mic', sound)}${noteHtml('ring', limits)}</ul>` : '')
);

// Where and how practice begins, and what the page is to somebody who has not been here before.
function aboutHtml(model, start, said, layout) {
  const { place } = model.start;
  const { lead: width } = startWays(layout);
  const size = labelSize(place, width - 24, Math.round(layout.type.label * 0.8));
  const where = place ? `<span class="boxed">${lab(place, '', size)}</span> ` : '';
  const setup = start.setup.length
    ? `<p class="st-setup"><span class="vh">It starts with: </span>${where}<b>${start.setup.join(' \u00b7 ')}</b></p>`
    : '';
  const what = said.what ? `<p class="txt st-what" style="font-size:${whatSize(width, layout)}px">${said.what}</p>` : '';
  return setup + what + saidHtml(said);
}

// What the browser is asking for, or the page around this one (host.js): said in the place of the two choices while it does, so that
// nothing else on the page moves. A yes to the latter is not the end of it: the button has to be pressed once more, and that is said too.
function waitingHtml({ waiting, main }, host) {
  const said = (icon, first, next) => `<p class="st-wait">${iconSvg(icon)}<span><b>${first}</b> ${next}</span></p>`;
  if (waiting === 'mic' && host === 'asks') return said('ring', 'Claude is asking.', 'Choose Allow, then press the button once more.');
  if (waiting === 'mic') return said('ring', 'The browser is asking.', 'Choose Allow when it asks for the microphone.');
  if (waiting === 'midi') return said('ring', 'The browser is asking.', 'Choose Allow when it asks for the MIDI keyboard.');
  if (main === 'mic' && host === 'allowed') return said('tick', 'Claude allows it now.', 'Press the button once more.');
  return '';
}

// ---- sound check

function ladderHtml() {
  const zones = ['quiet', 'good', 'loud'].flatMap((zone) => Array.from({ length: LADDER[zone] }, () => zone));
  return `<span class="ladder" aria-hidden="true">${zones.map((zone) => `<i class="${zone}"></i>`).join('')}</span>`;
}

function zonesHtml(level) {
  const zones = ['quiet', 'good', 'loud'].map((zone) => (
    `<span class="zone${level === zone ? ' on' : ''}" style="flex:${LADDER[zone]} 1 0">${lab(zone)}</span>`
  ));
  const said = level === 'none' ? 'nothing heard yet' : level;
  return `<span class="zones" aria-hidden="true">${zones.join('')}</span><span class="vh">${said}</span>`;
}

// What the check found: one line until there is something. `bare`: without its heading, but for who listens to the page.
function findingsHtml({ findings, finished }, bare) {
  if (!findings.length) return `<h2>${lab('Your piano')}</h2><p>${finished ? 'Nothing to report.' : 'Nothing yet.'}</p>`;
  const facts = findings.map((finding) => {
    const [lead, rest] = leadOf(finding.text);
    return `<div><dt>${lab(finding.label)}</dt><dd><b>${sentenceHtml(lead)}</b>${rest ? ` ${sentenceHtml(rest)}` : ''}</dd></div>`;
  });
  const heading = lab(finished ? 'Your piano' : 'Your piano, so far');
  return `<h2${bare ? ' class="vh"' : ''}>${heading}</h2><dl class="facts">${facts.join('')}</dl>`;
}

// The microphone in use by its whole name, and how it is doing in a mark and a word.
function micHtml({ device, status }) {
  const [icon, word] = MIC_STATES[status] || ['micoff', 'Off'];
  return (
    `${iconSvg('mic')}<b>${esc(device || 'Microphone')}</b>` +
    `<span class="pill" data-mic="${status}">${iconSvg(icon)}${lab(word)}</span>`
  );
}

function pickHtml(devices) {
  if (!devices.length) return '';
  const options = devices.map((device) => (
    `<option value="${esc(device.id)}"${device.selected ? ' selected' : ''}>${esc(device.label || 'Microphone')}</option>`
  ));
  return `<label><span>Use another one</span><select data-act="pick-mic" data-id="pick-mic">${options.join('')}</select></label>`;
}

// Whether what is played is recorded: the switch of the menu (view-text.js toggle), with what is true of it now. It says all of it where
// a line is long and the page one column.
const recordedLine = (recording, { width, page }) => (
  RECORDED[recording][width >= 600 && !page.low && page.columns === 1 ? 'long' : 'short']
);

// px it takes, as view-pages.css sets it: its edges and the space in them, its name, and the lines beside the word at its end.
function recHeight(said, { width, page: { pad, text } }) {
  const lines = linesOf(said, (width - 2 * pad - 104) / REGULAR, text * 0.86);
  return Math.ceil(23 + text * 1.08 * 1.15 + lines * text * 0.86 * 1.2);
}

// ---- trouble

function troubleLead(trouble, heading) {
  // Where there is no microphone for any page nothing has gone wrong.
  const fine = trouble.code === 'host-never' ? '' : `<p class="tr-fine">Your ${heading.kind === 'midi' ? 'keyboard' : 'piano'} is fine.</p>`;
  // The address is there to be marked and copied by hand as well. Where it is too long for a line it is parted at a slash.
  const address = esc(trouble.link.replace(/^https:\/\//, '')).replaceAll('/', '/<wbr>');
  const link = trouble.fix === 'copy' ? `<p class="tr-link">${address}</p>` : '';
  return (
    `<p class="txt tr-what">${textHtml(trouble.message)}</p>${fine}` +
    `<h2>${lab('What to do')}</h2><p class="tr-hint">${textHtml(trouble.hint)}</p>${link}`
  );
}

// ---- summary

function tallyHtml(summary, layout) {
  const cells = tallyOf(summary);
  const { low, text } = layout.page;
  const liked = low ? 72 : Math.min(clamp(Math.round(layout.width * 0.13), 96, 190), Math.round(layout.height * 0.24));
  const plan = tallyPlan(cells, summaryPlan(layout).tally, liked, text * 0.9);
  const count = (cell) => (
    `<div class="tc" data-count="${cell.key}" data-value="${cell.count}"><span class="lbl n">${cell.count}</span>` +
    `<span class="c">${iconSvg(cell.icon)}<span>${cell.lines.filter(Boolean).join('<br>')}</span></span></div>`
  );
  const rows = plan.rows.map((many) => (
    `<div class="tally-row" style="--cells:${many}">${cells.splice(0, many).map(count).join('')}</div>`
  ));
  return `<div class="tally${plan.stacked ? ' tight' : ''}" style="--fs:${plan.size}px;--cap:${plan.caption}px">${rows.join('')}</div>`;
}

// What the counts mean.
function countsSaidHtml(summary) {
  const { wrong, best } = summary;
  const { text: said, unplayed } = tallyWords(summary);
  const left = unplayed
    ? ` <span data-count="unplayed" data-value="${unplayed}">${unplayed} ${unplayed === 1 ? 'was' : 'were'} not played.</span>`
    : '';
  const keys = wrong === 1 ? 'wrong key heard on the way. It does' : 'wrong keys heard on the way. They do';
  const wrongline = wrong
    ? `<span class="block bad">${iconSvg('cross')}<span class="lbl">${wrong}</span></span> <span>${keys} not count against you.</span>`
    : 'No wrong keys heard on the way.';
  return (
    `<p>${esc(said)}${left}</p><p class="wrongline">${wrongline}</p>` +
    `${best ? `<p class="sm-best">Best earlier pass: ${best.confirmed} of ${best.steps}.</p>` : ''}`
  );
}

// The pass to be heard again, and the recordings of the song: a button each, where there is any. Two of them have a mark only where
// each is as wide as it is for a wide window.
function hearHtml({ replay, takes }, { page }) {
  const ways = [
    replay > 0 && { act: 'replay', name: 'Hear it again', about: lengthWords(replay), icon: 'listen' },
    takes > 0 && { act: 'takes', name: 'Recordings', about: `${takes} of this song`, icon: 'next' },
  ].filter(Boolean);
  if (!ways.length) return '';
  const marked = ways.length === 1 || (page.columns === 2 && !page.low);
  const buttons = ways.map(({ act, name, about, icon }) => (
    `<button type="button" class="btn alt" data-act="${act}" data-id="${act}"><b>${name}</b><span>${about}</span>` +
    `${marked ? iconSvg(icon) : ''}</button>`
  ));
  return `<div class="alts${marked ? '' : ' plain'}" style="--alts:${ways.length}">${buttons.join('')}</div>`;
}

/**
 * The keys of a stretch as the Model writes them ('D♭+F+A♭ E♭+G …': the steps apart by spaces, the keys of a
 * chord joined by a plus) for innerHTML. A chord is one `<span class="ch">` and stays on one line where the
 * line holds it, with the dots that say there are more; where no line does, it breaks behind a plus (a `<wbr>`)
 * and never between a letter and its sign (view-glyphs.js textHtml sees to that).
 * @param {string} names
 * @returns {string} markup
 */
export function chordsHtml(names) {
  return names
    .split(/ +(?![ \u2026])/)
    .filter(Boolean)
    .map((chord) => `<span class="ch">${chord.match(/[^+]*\+|[^+]+/g).map(textHtml).join('<wbr>')}</span>`)
    .join(' ');
}

function spotsHtml(summary, chart) {
  const heading = `<h2>${lab('Hardest spots')}</h2>`;
  if (!summary.spots.length) return `${heading}<p class="sm-nospots">No bar stood out in this pass.</p>`;
  const no = (step) => (chart.steps[step].bar === 0 ? 'P' : String(chart.steps[step].bar));
  const cards = summary.spots.map((spot, at) => {
    const [first, last] = [no(spot.from), no(spot.to)];
    return (
      `<li><button type="button" class="btn spot" data-act="loop-spot" data-id="spot-${at}" data-from="${spot.from}" ` +
      `data-to="${spot.to}"><span class="bn"><small><span class="vh">Loop </span>${first === last ? 'Bar' : 'Bars'}</small>` +
      `${lab(first === last ? first : `${first}\u2013${last}`)}</span><span class="tx">` +
      `<b class="names" translate="no">${chordsHtml(spot.names)}</b>` + // no words, for a browser that translates the page
      `<span class="d">${textHtml(spot.text)}</span></span>${iconSvg('loop')}</button></li>`
    );
  });
  return `${heading}<ol class="spots">${cards.join('')}</ol>`;
}

// The paths of a shared mark, for drawing inside another svg.
function iconPaths(name) {
  const svg = iconSvg(name);
  return svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>'));
}

// One mark of the marked part: a drawing of 24 units square whose middle stands at `at` percent of the bar and `y` px
// under its top, with a cross over it where a wrong key was heard.
function markSvg({ step, status, wrong, at }, size, y) {
  const drawing = (cls, data, paths, px, top) => (
    `<svg class="${cls}"${data} x="${at}%" y="${top}" width="${px}" height="${px}" viewBox="12 0 24 24" overflow="visible">${paths}</svg>`
  );
  const icon = STATUS_ICON[status];
  const paths = icon ? iconPaths(icon) : '<circle class="o" cx="12" cy="12" r="5"/>';
  const cross = Math.min(size, 11);
  return (
    drawing(`mk ${status}`, ` data-step="${step}" data-status="${status}" data-wrong="${wrong}"`, paths, size, y - size / 2) +
    (wrong ? drawing('wx', '', iconPaths('cross'), cross, y - size / 2 - cross - 2) : '')
  );
}

// px of a bar of the marked part. From the top: its edge, its number, the crosses, and at `marks` the middle of its marks.
const BAR = { height: 64, edge: 3, marks: 47 };

function partHtml(summary, chart, layout) {
  const { input } = summary;
  const plan = partPlan(summary, chart, summaryPlan(layout).part);
  const barHtml = (bar) => (
    `<button type="button" class="mp-bar" data-act="seek" data-step="${bar.step}" data-id="bar-${esc(bar.label)}" data-bar="${bar.bar}" ` +
    `style="flex:${bar.weight} 1 0" aria-label="${esc(barWords(bar, input))}. Go there."><span class="mp-no">${lab(bar.label)}</span>` +
    `<svg class="mp-marks" width="100%" height="${BAR.height - 2 * BAR.edge}" aria-hidden="true" focusable="false">` +
    `${bar.marks.map((mark) => markSvg(mark, bar.size, BAR.marks - BAR.edge)).join('')}</svg></button>`
  );
  const rows = plan.rows.map(({ cells, fill }) => {
    const drawn = cells.map(({ spot, bars }) => (spot < 0
      ? bars.map(barHtml).join('')
      : `<span class="mp-loop" data-spot="${spot}" style="flex:${bars.reduce((sum, bar) => sum + bar.weight, 0)} 1 0">` +
        `${bars.map(barHtml).join('')}<i class="mp-tag">${iconSvg('loop')}</i></span>`));
    return `<div class="mp-row">${drawn.join('')}${fill > 0 ? `<i style="flex:${fill} 1 0"></i>` : ''}</div>`;
  });
  const marks = summary.bars.flatMap((bar) => bar.steps);
  const legend = STATUS_ORDER.filter((status) => marks.some((mark) => mark.status === status)).map((status) => {
    const mark = STATUS_ICON[status] ? iconSvg(STATUS_ICON[status]) : '<i class="none"></i>';
    return `<span class="mk ${status}">${mark}${statusWord(status, input)}</span>`;
  });
  if (marks.some((mark) => mark.wrong)) legend.push(`<span class="wx">${iconSvg('cross')}wrong key</span>`);
  if (summary.spots.length) legend.push(`<span>${iconSvg('loop')}hard spot</span>`);
  return (
    `<h2>${lab('The part, marked')}</h2><div class="mp">${rows.join('')}</div><p class="legend">${legend.join('')}</p>` +
    '<p class="sm-tap">Tap a bar to go there. The menu can loop it.</p>'
  );
}

// ---------------------------------------------------------------- the part

const FOOT_AIR = 16; // px: no more than that under the edge is the air after the last line (view-pages.css .pg-in), nothing to read

// What of a Layout the pages are made from. Another name for the notes or another mode makes another Layout, which is the
// same in this.
const sizesOf = ({ width, height, margin, page, type }) => JSON.stringify([width, height, margin, page, type]);

/**
 * Makes the pages inside `root`: see the head of this file.
 * @param {HTMLElement} root
 * @param {{ onAction: (action: import('./model.js').Action) => void }} hooks
 * @returns {{ update: (state: { model: object, layout: object, display: object | null, lack: string }) => void,
 *   heard: (event: { level: number, notes: Array<{ midi: number, strength: number }> }) => void, destroy: () => void }}
 */
export function createPages(root, { onAction }) {
  const doc = root.ownerDocument;
  const written = new WeakMap(); // element -> the markup it holds
  let page = '';
  let shownLayout = null;
  let shownSizes = '';
  let slots = {};
  let partFor = null; // the summary and the chart the marked part was drawn for
  let board = null; // the keyboard of the page (view-board.js), where it has one
  let boardFrom = null; // what its picture was made from
  let opening = null; // the first bars as sheet music (view-opening.js), where they stand in its place
  let ladder = null; // the steps of the level, how many are lit, and the last strike (followStrike)
  let over = false; // whether the sound check on show is finished
  let fresh = false; // whether a block was written since the lines over the footer were looked at (fold)
  let longer = false; // whether the page was made longer for them

  // Writes a block again only when its markup changed. What had the focus in it, a control or the heading, gets it back.
  function put(el, html) {
    if (written.get(el) === html) return;
    const active = doc.activeElement;
    const held = active && el.contains(active) ? active.dataset.id : '';
    el.innerHTML = html;
    written.set(el, html);
    fresh = true;
    const again = held ? [...el.querySelectorAll('[data-id]')].find((one) => one.dataset.id === held) : null;
    if (again) again.focus({ preventScroll: true });
  }

  // Takes the keyboard, or the bars in its place, off the page.
  function clearPicture() {
    if (board) board.destroy();
    if (opening) opening.destroy();
    board = null;
    boardFrom = null;
    opening = null;
    const box = root.querySelector('.pg-board');
    if (box) box.replaceChildren();
  }

  function build(next, layout) {
    clearPicture();
    page = next;
    partFor = null;
    ladder = null;
    over = false;
    longer = false;
    const { low, columns } = layout.page;
    const sums = summaryPlan(layout);
    const ways = page === 'start' ? startWays(layout) : waysPlan(layout);
    root.dataset.page = page;
    root.classList.remove('pg-done', 'pg-tight', 'pg-fold');
    root.classList.toggle('pg-low', low);
    root.classList.toggle('pg-cols2', columns === 2);
    root.classList.toggle('pg-beside', ways.beside);
    root.classList.toggle('pg-line', Boolean(ways.line));
    root.classList.toggle('pg-narrow', layout.width < 600);
    // The element that scrolls can be reached with Tab, so that the arrow keys scroll it.
    const region = ` tabindex="0" role="region" aria-label="${PAGE_NAMES[page]}"`;
    const two = `--ways-lead:${ways.lead}px;--ways-gap:${ways.gap}px`;
    const slot = (name, tag = 'div', cls = '') => `<${tag}${cls ? ` class="${cls}"` : ''} data-slot="${name}"></${tag}>`;
    // Of what the line before it says. (It has names written in it, which no browser is to translate.)
    const picture = '<div class="pg-board" aria-hidden="true" translate="no"></div>';
    const picks = slot('picks', 'div', 'st-picks');
    // Behind the other ways in: under them where they are a column of their own, else after both blocks, which can then be made
    // as tall as what is in sight of the page (view-pages.css pg-fold).
    const later = slot('later', 'div', 'st-later');
    const aside = columns === 2 && !low;
    const bodies = {
      empty:
        `<div class="pg-in two" style="${two}"><section>${slot('title', 'h2', 'st-song')}<p class="em-how">${LEARN_HOW}</p>` +
        // The field stays while the words on it change: it may have the focus.
        `<label class="btn brass main em-open">${slot('open', 'span', 'em-word')}${fileHtml('main')}</label>` +
        '<div role="status" data-slot="said"></div></section>' +
        `${slot('file', 'section', 'em-file')}</div><section class="st-first">${picture}</section>`,
      start:
        `<div class="pg-in two" style="${two};--ways-under:${ways.under}px">` +
        `<section class="st-lead">${slot('song')}${ways.line ? '' : picks}${slot('about')}` +
        `${slot('go', 'div', 'st-go')}</section><div class="st-side">${slot('ways', 'section')}` +
        `${aside ? later : ''}</div></div>${aside ? '' : later}` +
        `<section class="st-first">${slot('first', 'p', 'vh')}${picture}</section>`,
      soundcheck:
        `${slot('now', 'p', 'txt sc-now')}${slot('keys', 'p', 'vh')}${picture}<div class="sc">` +
        `<div class="sc-play"><div class="sc-level">${lab('Level')}${ladderHtml()}${slot('zones', 'span', 'sc-zones')}</div>` +
        `${slot('note', 'p', 'sc-note')}</div>${slot('rec', 'div', 'sc-rec')}${picks}` +
        `${slot('found', 'section', 'sc-report')}<section class="sc-mic"><h2 class="vh">Microphone</h2>` +
        // The state and the choice are written apart: a word from the microphone (starting, coming back) does not write
        // the list anew, which would close it under the finger.
        `${slot('mic', 'p', 'sc-in')}${slot('pick', 'div', 'sc-pick')}</section></div>`,
      trouble:
        `<div class="pg-in two" style="${two}">${slot('lead', 'section', 'tr-lead')}${slot('ways', 'section', 'tr-ways')}` +
        `${slot('detail', 'p', 'tr-detail')}</div>`,
      summary:
        `<div class="pg-in sm" style="--sm-gap:${sums.gap}px;--sm-side:${sums.side}px;--sm-left:${sums.left}px">` +
        `<section class="sm-counts">${slot('tally')}${slot('hear', 'div', 'sm-hear')}` +
        `${slot('side', 'div', 'sm-side')}</section>${slot('spots', 'section', 'sm-spots')}${slot('part', 'section', 'sm-part')}</div>`,
      loading: '<div class="pg-strip"><p class="txt">Loading your songs.</p></div>',
    };
    root.innerHTML =
      `<div class="pg"><div class="pg-main"${low ? region : ''}>${slot('band', 'header', 'pg-band')}` +
      `<div class="pg-body"${low ? '' : region}>${bodies[page]}</div></div>` +
      `${ways.line ? picks : ''}${slot('foot', 'footer', 'pg-foot')}</div>`;
    slots = {};
    for (const el of root.querySelectorAll('[data-slot]')) slots[el.dataset.slot] = el;
  }

  // Shows a keyboard on the page, made anew only for other keys, names or room.
  function drawBoard({ height, hands, asks, names, ways, whole }, at) {
    const from = JSON.stringify([height, hands, asks]);
    if (!board) board = createBoard(root.querySelector('.pg-board'));
    if (!boardFrom || boardFrom.from !== from || boardFrom.names !== names) {
      boardFrom = { from, names, made: boardFor({ height, hands, asks, names, ways, whole, view: shownLayout }) };
    }
    board.show(boardFrom.made, at);
  }

  // ---- the pages

  function drawEmpty(model, layout) {
    const { opening } = model;
    const { title, tight, asked, board: height } = emptyPlan(opening, layout);
    root.classList.toggle('pg-tight', tight);
    put(slots.band, bandHtml({ title: 'Piano', menu: true }, layout));
    put(slots.title, title.lines.map((line) => lab(line)).join(' '));
    slots.title.style.setProperty('--fs', `${title.size}px`);
    const [word, icon] = opening.busy ? ['Reading MIDI files', 'ring'] : ['Open a MIDI file', 'songs'];
    const { size } = footerPlan([{ forms: forms([word], icon), main: true }], waysPlan(layout).lead, layout.type.label);
    put(slots.open, `${iconSvg(icon)}${lab(word, '', size)}`);
    put(slots.said, `${opening.busy ? '<p class="vh">Reading MIDI files.</p>' : ''}${cameHtml(opening.said, opening.error)}`);
    put(slots.file, fileToldHtml(asked, layout.width));
    root.querySelector('.st-first').hidden = !height;
    if (!height) return;
    const names = PLAIN_NAMES[model.settings.names];
    const verdict = { kind: 'waiting', have: [], missing: [], wrong: [] };
    drawBoard({ height, hands: 'both', asks: [PLAIN_CHORD], names }, { step: 0, verdict, input: model.input });
  }

  function drawStart(model, layout, display, lack) {
    const start = startPlan(model);
    const said = leadPlan(model, layout, lack);
    const plan = { ...startWays(layout), brief: said.brief };
    root.classList.toggle('pg-tight', said.tight);
    root.classList.toggle('pg-fold', said.fold);
    const main = {
      act: 'start',
      id: 'main',
      cls: 'brass main',
      data: ` data-input="${start.main}"`,
      forms: forms(MAIN_FORMS[start.main], WAYS[start.main].icon),
      main: true,
    };
    // In a wide window the big button stands under the words it belongs to, and the foot of the page is the keyboard's.
    const wide = layout.page.columns === 2;
    put(slots.band, bandHtml({ title: 'Piano', menu: true, songs: true }, layout));
    put(slots.song, songHtml(said));
    put(slots.picks, waitingHtml(start, model.start.host) + picksHtml(model.settings, layout, lack));
    put(slots.about, aboutHtml(model, start, said, layout));
    put(slots.go, wide ? buttonsHtml([main], plan.lead, layout) : '');
    const others = { ways: start.others, chosen: start.main, recording: model.recording };
    put(slots.ways, waysHtml(start.main === 'mic' ? 'Or start another way' : 'Other ways in', others, plan, layout));
    // What becomes of the sound comes first there: it is what somebody wants to know before the button.
    const { how, sound, limits } = said.later;
    put(slots.later, saidHtml({ sound }) + saidHtml({ how, limits }));
    put(slots.foot, wide ? '' : footHtml([main], layout));
    scoreSoon(); // the page stands: what it could do without until now

    slots.first.parentElement.hidden = !said.board;
    if (!said.board) return;
    const { score, names, hands } = model.settings;
    const at = openingStep(model.start.place, model.chart);
    const step = display.steps[at];
    const keys = (hand) => (step[hand] ? step[hand].keys : []);
    const say = (hand, name) => (keys(hand).length ? ` ${name} hand ${listOf(step[hand].names.map(sentenceName))}.` : '');
    put(slots.first, sentenceHtml(`It begins with:${say('L', 'left')}${say('R', 'right')}`));
    // The picture shows it as the part will.
    const sheet = score === 'staff' && !lack ? openingFor(layout.width, said.board, model.chart) : null;
    if (sheet ? board : opening) clearPicture();
    if (sheet) {
      if (!opening) opening = createOpening(root.querySelector('.pg-board'));
      opening.show(sheet, { step: at, display, names });
      return;
    }
    const asks = [{ L: keys('L'), R: keys('R') }];
    const verdict = { kind: 'waiting', have: [], missing: [], wrong: [] };
    drawBoard({ height: said.board, hands, asks, names: display.names }, { step: 0, verdict, input: model.input });
  }

  function drawCheck(model, layout, display) {
    const check = model.soundcheck;
    const { keys, chord, finished } = check;
    const { names } = model.settings;
    const called = display.names;
    const { key } = model.chart.song;
    const words = checkWords(check, model.input.status, called, { key, names });
    const midis = keys.map((key) => key.midi);
    const of = (state) => keys.filter((key) => key.state === state).map((key) => key.midi);
    const lost = of('missed');
    const chordNow = Boolean(chord && chord.state === 'now');
    // At the end too the picture is of the chord when that is all there is to tell of.
    const chordShown = chordNow || Boolean(finished && chord && chord.state === 'missed' && !lost.length);
    // Reckoned for every way to call the notes: the choice of the names stays under the finger that has just used it.
    const onShow = chordShown ? chord.keys : keys;
    const calledIn = (way) => Object.fromEntries(onShow.map(({ midi }) => [midi, noteName(midi, { key, octave: false, names: way })]));
    const ways = NOTE_NAMES.map(calledIn);
    // The longest it says of the chord is what it begins with.
    const texts = chordNow
      ? [chordAsk({ ...chord, building: false, tries: 0 })]
      : ways.flatMap((way, i) => keys.map(({ midi }) => askWords({ midi, tries: 1 }, way, NOTE_NAMES[i])));
    const { size, lines } = askPlan(finished ? [words] : texts, layout);
    const heard = keys.filter((key) => key.state === 'done');
    // Names are read here for the first time: the choice stands in the band wherever that holds it beside the heading and
    // the count, and stays when the count goes. On a phone held upright, which has no room for it there, it stands under the
    // level and the switch, and goes with the level.
    const band = (sub, choice) => ({ title: 'Sound check', sub, names: choice ? names : '' });
    const fits = (sub, choice) => bandPlan(band(sub, choice), layout).sub;
    const choice = fits(`${keys.length} of ${keys.length}`, true);
    // What the room is like stands among the findings. Where those are not in sight of the piano it is said in short under the
    // level, and in a low window, where that place is out of sight too, beside the button.
    const { low, columns, pad, text } = layout.page;
    const note = (noisy) => checkNote({ noisy, chord: chordNow });
    const noted = check.noisy && !low && columns === 1 ? linesOf(note(true), layout.width - 2 * pad, text) : 0;
    const found = finished ? foundHeight(check.findings, layout) : 0;
    const sub = recordedLine(model.recording, layout);
    const rec = low || columns === 2 ? 0 : 16 + recHeight(sub, layout);
    const plan = checkPlan(layout, lines, found, choice ? 0 : waysPlan(layout).pick, noted, rec);
    const counts = finished ? [] : [`${heard.length} of ${keys.length} heard`, `${heard.length} of ${keys.length}`];
    put(slots.band, bandHtml(band(counts.find((count) => fits(count, choice)), choice), layout));
    put(slots.now, `<span>${sentenceHtml(words)}</span>`);
    slots.now.style.height = `${plan.said}px`;
    slots.now.style.fontSize = `${size}px`;
    put(slots.rec, toggle('replay', model.settings.replay, 'Record what I play', sub));
    put(slots.picks, choice || finished ? '' : namesPickHtml(model.settings, layout));
    const states = keys.map((key) => `${whereIsKey(key.midi, called[key.midi], names)}: ${KEY_WORDS[key.state]}`);
    if (chordNow) states.push(`The chord: ${['L', 'R'].map((hand) => handWords(chord, hand, called)).filter(Boolean).join(', ')}`);
    put(slots.keys, finished ? '' : sentenceHtml(states.join('. ')));
    put(slots.zones, zonesHtml(check.level));
    put(slots.note, note(noted > 0));
    // In a low window they do without their heading where its line is what they lack to be in sight.
    const room = layout.height - layout.page.band - layout.page.footer - plan.said;
    put(slots.found, findingsHtml(check, low && found > room && foundHeight(check.findings, layout, true) <= room));
    put(slots.mic, micHtml(model.input));
    put(slots.pick, pickHtml(check.devices));

    root.classList.toggle('pg-done', finished);
    root.classList.toggle('sc-bare', !plan.board);
    if (plan.board && chordShown) {
      // As practice shows a chord.
      const [L, R] = ['L', 'R'].map((hand) => chord.keys.filter((one) => one.hand === hand).map((one) => one.midi));
      const { tries, building } = chord;
      const [have, missing] = finished
        ? [[...L, ...R].filter((midi) => !chord.lost.includes(midi)), chord.lost]
        : [chord.have, chord.missing];
      const verdict = { kind: building ? 'building' : tries ? 'unsure' : 'waiting', have, missing, wrong: [] };
      const hands = L.length && R.length ? 'both' : L.length ? 'left' : 'right';
      const shown = { height: plan.board, hands, asks: [{ L, R }], names: called, ways, whole: true };
      drawBoard(shown, { step: 0, verdict, input: model.input });
    } else if (plan.board) {
      // Every key stays flagged once it has been heard or given up, and the one asked for is planted next to them. At the
      // end all are there, and in the picture above all those that were not heard.
      const asks = finished
        ? [{ L: [], R: midis, must: lost.length ? lost : midis.slice(-1) }]
        : midis.map((midi, at) => ({ L: [], R: midis.slice(0, at + 1), must: [midi] }));
      const step = finished ? 0 : keys.findIndex((key) => key.state === 'now');
      const verdict = { kind: 'unsure', have: of('done'), missing: lost, wrong: [] };
      drawBoard({ height: plan.board, hands: 'right', asks, names: called, ways }, { step, verdict, input: model.input });
    }

    const buttons = finished
      ? [
        { act: 'soundcheck-again', id: 'again', cls: '', forms: [{ text: 'Check again' }, { text: 'Again' }] },
        {
          act: 'soundcheck-done', id: 'main', cls: 'brass main', after: true, forms: forms(['Start playing', 'Start'], 'next'), main: true,
        },
      ]
      : [{ act: 'soundcheck-skip', id: 'main', cls: 'skip', forms: [{ text: 'Skip the check' }, { text: 'Skip' }], main: true }];
    const told = low && check.noisy && !finished ? `<p class="sc-note">${note(true)}</p>` : '';
    put(slots.foot, told + footHtml(buttons, layout));
    if (!ladder) ladder = { steps: [...root.querySelectorAll('.ladder i')], lit: 0, strike: { top: 0, dip: 0 } };
    // A microphone that stops listening reports nothing more.
    if (model.input.status !== 'listening') setLevel(-Infinity);
    // The result, and the first key of another go, are at the top of the page.
    if (over !== finished) root.querySelector(low ? '.pg-main' : '.pg-body').scrollTop = 0;
    over = finished;
  }

  // The level of the sound check: the steps it lights, and the highest one of the last strike.
  function setLevel(level) {
    const lit = ladderLit(level);
    const strike = followStrike(ladder.strike, lit);
    if (lit === ladder.lit && strike.top === ladder.strike.top) return;
    ladder.lit = lit;
    ladder.strike = strike;
    ladder.steps.forEach((step, at) => step.classList.toggle('on', at < lit || at === strike.top - 1));
  }

  function drawTrouble(model, layout) {
    const { trouble } = model;
    const heading = troubleHeading(trouble.code);
    put(slots.band, bandHtml({ title: heading.title, icon: heading.icon }, layout));
    put(slots.lead, troubleLead(trouble, heading));
    const others = { ways: trouble.ways, chosen: model.settings.input, recording: model.recording };
    put(slots.ways, waysHtml('Or carry on without it', others, waysPlan(layout), layout));
    put(slots.detail, trouble.detail ? `<span>For a bug report:</span> ${esc(trouble.detail)}` : '');
    const button = trouble.fix ? FIXES[trouble.fix] : trouble.canRetry ? { act: 'retry', words: ['Try again'] } : null;
    const main = button && {
      act: button.act,
      href: trouble.fix === 'open' ? trouble.link : '',
      id: 'main',
      cls: 'main',
      forms: trouble.fix ? button.words.map((text) => ({ text })) : forms(button.words, heading.kind),
      main: true,
    };
    put(slots.foot, footHtml(main ? [main] : [], layout));
  }

  function drawSummary(model, layout) {
    const { summary, chart } = model;
    put(slots.band, bandHtml({ title: summary.title, menu: true, songs: true }, layout));
    // The summary is a new object for every pass and for other names: what was drawn for this one, on this chart, stands.
    if (!partFor || partFor.summary !== summary || partFor.chart !== chart) {
      partFor = { summary, chart };
      put(slots.tally, tallyHtml(summary, layout));
      put(slots.side, countsSaidHtml(summary));
      put(slots.spots, spotsHtml(summary, chart));
      put(slots.part, partHtml(summary, chart, layout));
      slots.part.classList.toggle('exact', summary.input !== 'mic');
    }
    // These two still change when the page stands: the last notes of a pass are recorded after its end, and then it is kept.
    put(slots.hear, hearHtml(summary, layout));
    // With a part to go on to, Again stands aside; without one it is the main button.
    const { next } = summary;
    const again = { act: 'again', id: 'again', cls: next ? '' : 'main', forms: [{ text: 'Again' }], main: !next };
    const onward = next
      ? [{ act: 'next', id: 'main', cls: 'main', after: true, forms: forms([`Next: ${next.name}`, next.name, 'Next'], 'next'), main: true }]
      : [];
    put(slots.foot, footHtml([again, ...onward], layout));
  }

  // ---- the lines over the footer

  const rangeOf = (text) => {
    const range = doc.createRange();
    range.selectNodeContents(text);
    return range;
  };

  // Where the line of a label ends: what its box has under that is for the tails of its capitals (view-pages.css).
  const endOf = (label, boxesOf) => {
    const [{ top, bottom }] = boxesOf(label);
    const under = parseFloat(doc.defaultView.getComputedStyle(label).paddingBottom) / label.offsetHeight;
    return bottom - under * (bottom - top);
  };

  // Where the lines of text are in what scrolls, each with its element. The keyboard and the marked bars are pictures.
  // `air`: the share of the box of a line that is over its letters.
  function linesIn(scroller, boxesOf, air) {
    const lines = [];
    // The names on a button are drawn, in the middle half of its height.
    for (const el of scroller.querySelectorAll('.pick')) {
      for (const { top, bottom } of boxesOf(el)) lines.push({ el, top: (3 * top + bottom) / 4, bottom: (top + 3 * bottom) / 4 });
    }
    const texts = doc.createTreeWalker(scroller, 4); // NodeFilter.SHOW_TEXT
    while (texts.nextNode()) {
      const text = texts.currentNode;
      const el = text.parentElement;
      if (!text.data.trim() || el.closest('.vh, .pg-board, .mp, select')) continue;
      // What stands in a block of its own begins where that does.
      const [block, label] = ['.bad, .pill, .zone .lbl', '.lbl'].map((one) => el.closest(one));
      for (const { top, bottom } of boxesOf(rangeOf(text))) {
        lines.push({
          el,
          top: block ? boxesOf(block)[0].top : top + air * (bottom - top),
          bottom: label ? endOf(label, boxesOf) : bottom,
        });
      }
    }
    return lines;
  }

  // Before anything is scrolled, the footer cuts no line of text in two: one that has no room over it begins under it, whole.
  // To that end the footer grows up to the top of the line (--rise), and its buttons stay where they are: moved down, a line
  // would leave a hole in its paragraph. What stands by itself does move down (pg-under), and leaves the columns beside it alone:
  // a line of the legend, and a spot, a row of bars, the switch of the recordings and the list of microphones where they show too
  // little. They may be cut, since that says that there is more to come, as long as the bars of the spot, the numbers and half the
  // marks of the row, the name of the switch or the words of the list are in sight. Where a line breaks and how tall it is depends on the face that the system has, so
  // this is measured.
  function fold(layout) {
    const scroller = root.querySelector(layout.page.low ? '.pg-main' : '.pg-body');
    const spots = [...scroller.querySelectorAll('.spots > li')];
    const items = [...spots, ...scroller.querySelectorAll('.mp-row, .legend > span, .sc-rec > .btn, .sc-pick:not(:empty)')];
    // Meanwhile this stands at the end, for what is taken back: were the page shorter for a moment, whoever has scrolled to its
    // end would lose the place.
    const probe = scroller.appendChild(doc.createElement('div'));
    probe.style.cssText = `height: ${longer ? 500 : 0}px; overflow: hidden; visibility: hidden; font-size: 100px`;
    slots.foot.style.removeProperty('--rise');
    for (const el of items) {
      el.classList.remove('pg-under');
      el.parentElement.style.removeProperty('--under');
    }
    const [frame] = scroller.getClientRects();
    if (!frame) { // a document that is not shown
      probe.remove();
      return;
    }
    // px from the top of what scrolls. A window smaller than any Layout shows the page smaller (view.js).
    const scale = root.getClientRects()[0].width / layout.width;
    const at = (y) => (y - frame.top) / scale + scroller.scrollTop;
    const boxesOf = (it) => [...it.getClientRects()].map(({ top, bottom }) => ({ top: at(top), bottom: at(bottom) }));
    const room = frame.height / scale;
    const cuts = (y, { top, bottom }) => top < y - 0.5 && bottom > y + 0.5;
    // How far down one of the items has to be in sight.
    const least = (el) => {
      if (el.matches('.mp-row')) return boxesOf(el)[0].top + BAR.marks;
      if (el.matches('.legend > span')) return boxesOf(rangeOf(el)).pop().bottom; // behind its mark, its words
      const [{ top, bottom }] = boxesOf(el.querySelector('.bn .lbl, .mn-t b, select')); // of a switch, its name
      return el.matches('.spots > li') ? bottom : bottom - (bottom - top) / 4; // of the other two, where the words end
    };
    // In many a face the boxes of two lines of a paragraph touch, and their letters do not: where the box of a line is higher
    // than an em, four fifths of that are over the letters. That holds for every common face.
    probe.textContent = 'x';
    const [air] = boxesOf(rangeOf(probe)).map(({ top, bottom }) => 0.8 * (1 - 100 / (bottom - top)));
    probe.textContent = '';

    let edge = room;
    // Every step takes the edge up by a line, or an item down: few are enough. The limit is for a page that does not keep still.
    for (let step = 0; step < 24; step += 1) {
      for (const el of spots) el.classList.remove('pg-cut');
      let lines = linesIn(scroller, boxesOf, air);
      const cut = spots.filter((el) => cuts(edge, boxesOf(el)[0]) &&
        (least(el) > edge || lines.some((line) => el.contains(line.el) && cuts(edge, line))));
      for (const el of cut) el.classList.add('pg-cut');
      if (cut.length) lines = linesIn(scroller, boxesOf, air);
      const little = items.find((el) => cuts(edge, { top: boxesOf(el)[0].top, bottom: least(el) }));
      const first = lines.find((one) => cuts(edge, one));
      if (little) {
        little.parentElement.style.setProperty('--under', `${room - boxesOf(little)[0].top}px`);
        little.classList.add('pg-under'); // of those that stand side by side it is the first, and the others go with it
        edge = room;
      } else if (first) edge = first.top;
      else break;
    }
    // In a low window a numeral can be a third of what is in sight: there it stays cut, for the footer would take too much.
    if (edge < room && !(layout.page.low && edge < room * 0.75)) slots.foot.style.setProperty('--rise', `${room - edge}px`);
    longer = edge < room || Boolean(scroller.querySelector('.pg-under'));
    probe.remove();
  }

  // As long as there is more of the page under what is in sight, a mark hangs from the line there (view-pages.css pg-more): where no
  // line of text is cut, a page looks as if it ended.
  function markMore() {
    const main = root.querySelector('.pg-main');
    const scroller = shownLayout.page.low ? main : root.querySelector('.pg-body');
    const under = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    main.nextElementSibling.classList.toggle('pg-more', under > FOOT_AIR);
  }

  const draw = {
    empty: drawEmpty,
    start: drawStart,
    soundcheck: drawCheck,
    trouble: drawTrouble,
    summary: drawSummary,
    loading: (model, layout) => put(slots.band, bandHtml({ title: 'Piano' }, layout)),
  };

  // ---- what the person does

  function onClick(event) {
    const el = event.target.closest('button[data-act], button[data-set]');
    if (!el) return;
    const data = el.dataset;
    if (data.set === 'score') loadScore(); // at once; and again where it could not be fetched
    if (data.set === 'replay') onAction({ type: 'set', key: 'replay', value: data.value === 'true' });
    else if (data.set) onAction({ type: 'set', key: data.set, value: data.value });
    else if (data.act === 'start') onAction({ type: 'start', input: data.input });
    else if (data.act === 'menu') onAction({ type: 'menu', open: true });
    else if (data.act === 'songs' || data.act === 'takes') onAction({ type: 'menu', open: true, at: data.act });
    else if (data.act === 'replay') onAction({ type: 'replay', open: true });
    else if (data.act === 'seek') onAction({ type: 'seek', step: Number(data.step) });
    else if (data.act === 'loop-spot') onAction({ type: 'loop-spot', from: Number(data.from), to: Number(data.to) });
    else onAction({ type: data.act });
  }

  function onChange({ target }) {
    if (target.dataset.act === 'pick-mic') onAction({ type: 'pick-mic', id: target.value });
    if (target.type !== 'file') return;
    const files = filesOf(target);
    if (files.length) onAction({ type: 'import', files });
  }

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('scroll', markMore, { capture: true, passive: true });

  return {
    update({ model, layout, display, lack }) {
      if (layout !== shownLayout) {
        const sizes = sizesOf(layout);
        if (sizes !== shownSizes) page = '';
        shownLayout = layout;
        shownSizes = sizes;
      }
      if (model.screen !== page) build(model.screen, layout);
      draw[page](model, layout, display, lack);
      if (fresh && page !== 'start') fold(layout);
      if (fresh) markMore();
      fresh = false;
    },
    heard(event) {
      if (board) board.heard(event);
      if (ladder) setLevel(event.level);
    },
    destroy() {
      clearPicture();
      root.removeEventListener('click', onClick);
      root.removeEventListener('change', onChange);
      root.removeEventListener('scroll', markMore, { capture: true });
      root.replaceChildren();
      root.classList.remove('pg-low', 'pg-cols2', 'pg-beside', 'pg-line', 'pg-tight', 'pg-fold', 'pg-narrow', 'pg-done', 'sc-bare');
      delete root.dataset.page;
    },
  };
}

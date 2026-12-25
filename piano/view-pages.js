/**
 * view-pages.js: THE PAGES. Every screen that is used with the hands free: loading, failed, start, sound check,
 * trouble and summary.
 *
 * ---------------------------------------------------------------------------------------------------- contract
 *
 * export function createPages(root, { onAction }) -> { update(state), heard({ level, notes }), destroy() }
 *
 * WHAT IT IS GIVEN
 * - `root`: an empty element the view owns, class `view-screen part-pages`, covering the whole view
 *   (position absolute, inset 0, overflow hidden: a page that is longer than the view scrolls inside an element
 *   of its own, never the document). The view shows root on the screens named above and hides it (the `hidden`
 *   attribute) on the practice screen. The part owns the children of root and may toggle classes and data-
 *   attributes on it; it never sets root's inline style.
 * - `onAction(action)`: the only way anything leaves the part.
 *     start:        `{ type: 'start', input: 'mic' | 'midi' | 'keys' }` (always the direct result of a tap: the
 *                   browser only gives a microphone to a tap), `{ type: 'listen' }`, `{ type: 'menu', open: true }`
 *     sound check:  `{ type: 'soundcheck-skip' }`, `{ type: 'soundcheck-done' }`, `{ type: 'soundcheck-again' }`,
 *                   `{ type: 'pick-mic', id }`
 *     trouble:      `{ type: 'retry' }` (only when `trouble.canRetry`), `{ type: 'start', input }` for 'mic',
 *                   'midi' and 'keys' in `trouble.ways`, `{ type: 'listen' }` for 'listen'
 *     summary:      `{ type: 'again' }`, `{ type: 'next' }` (only when `summary.next`),
 *                   `{ type: 'loop-spot', from, to }`, `{ type: 'seek', step }`, `{ type: 'menu', open: true }`
 *     failed:       `{ type: 'retry' }`
 * - `update(state)` on every render while one of its screens shows (not on the practice screen; when a page
 *   comes back, update is called before it is seen). Synchronous. `state` is a new object each time:
 *     - `model`: the Model of ui-build.md 1.2. `model.screen` says which page. Read `model.song` (title, artist,
 *       keyName, bpm), `model.input` (midiAvailable: offer a MIDI keyboard only then; status 'starting' while
 *       the browser asks), `model.settings`, and the screen's own part: `model.soundcheck` ({ keys: [{ midi,
 *       state: 'done' | 'now' | 'todo' | 'missed', tries }], level: 'none' | 'quiet' | 'good' | 'loud', findings:
 *       [{ label, text }], devices: [{ id, label, selected }] (empty, or two or more), finished }),
 *       `model.trouble` ({ code, message, hint, detail, canRetry, ways }), `model.summary` ({ title, steps,
 *       confirmed, unconfirmed, moved, missed, early, late, wrong, timed, bars: [{ bar, label, steps: [{ step,
 *       status, wrong }] }], spots: [{ step, bar, names, text, from, to }] (at most 3), next: { section, name }
 *       | null, best: { confirmed, steps } | null }), `model.failed` ({ message, hint }), `model.start`
 *       ({ returning, place }: whether the person has practised here before, and where practice will go on, in
 *       words, '' for the beginning of the song).
 *     - `layout`: the Layout (view-layout.js), THE SAME OBJECT until the window or the facts change. For pages:
 *       `layout.width`, `layout.height`, and `layout.page`: `pad` (space left and right), `head` (size of the
 *       heading in the band at the top), `band` (height of that band), `button` (height of the footer's
 *       buttons: 64 in a low window), `footer` (height of the pinned footer: ONE line of buttons, never more),
 *       `low` (true for a phone on its side: only the footer is pinned, everything else scrolls), `columns`
 *       (1 | 2: how many columns the body may use), `text` (size of the running text). `layout.type.label` and
 *       `layout.type.text` are the sizes of labels and of text that must be read from the stool (the sound
 *       check's keys and findings). As custom properties: --page-pad, --page-head, --page-band, --page-button,
 *       --page-footer, --page-text, --label, --text, --small.
 *     - `display`: the Display (view-data.js) when there is a chart, null on 'loading' and 'failed'.
 *       `display.names[midi]` spells a key in the song's key (the sound check's keys), `display.sections`.
 *     - `letters`: not used by the pages.
 * - `heard({ level, notes })` on every `hear` event while one of its screens shows (10 to 20 a second): the
 *   sound check's level meter and the lamps of its keys. Classes, transforms and opacity only.
 *
 * WHAT IT DRAWS (ui.md "Other screens and states"; ui-build.md section 4; the mock-ups are the model)
 * Every page is a band with its heading, a body that scrolls inside an element of its own, and a pinned footer
 * of `layout.page.footer` px with ONE line of buttons whose labels never wrap (their wording and size are chosen
 * to fit: footerPlan). In a low window (`layout.page.low`) the band scrolls away with the body and only the
 * footer stays.
 * - start: the song as the title of a part, what the app does in two sentences, the privacy sentence, the other
 *   ways in (MIDI keyboard where the browser has one, the screen keys, just listen), Menu in the band, and in
 *   the footer the one big button of the way in chosen last (`settings.input`; the microphone on a first
 *   visit). Someone who has been here before gets the short page: the place they stopped at and their set-up
 *   instead of the explanation (startPlan). The microphone is asked for by a tap, never on load.
 * - sound check: three numbered steps. The microphone (its state in a word, the choice of device when `devices`
 *   has any). The keys to play: how many were heard, a chip each with its state by shape and word and a lamp,
 *   the key asked for now said in a sentence, the level as a ladder over its QUIET / GOOD / LOUD zones, and
 *   under that the key shown on a keyboard picture (view-data.js keyBox) with a lamp under every key and the
 *   whole keyboard below it. The findings, each a label and its sentences. Footer: Skip until the check is
 *   finished, then Check again and Start playing. Whoever plays has no hand free to scroll: when the check is
 *   finished the page moves on by itself until the findings are in view (and a phone leaves out the picture and
 *   how to play), and when it begins again back to its top.
 * - trouble: the heading in ink with a mark (never the red of a wrong key), the message, "Your piano is fine.",
 *   the hint, the detail small, the other ways on, and Try again in the footer when `canRetry`.
 * - summary: the counts kept apart as large numerals (confirmed, not confirmed, moved on by you; in play-along
 *   in time, early, late and missed: tallyOf), the wrong keys, the best earlier pass, the marked part (every
 *   step of `summary.bars` on its bar at its beat with the mark of view-glyphs.js STATUS_ICON, wrong keys as
 *   crosses over it, a loop drawn round the bars of every hard spot; a bar is a button that sends 'seek'), up
 *   to three hard spots with their keys (chordsHtml) each a button that loops it, Menu in the band, Again and
 *   Next in the footer.
 * - loading and failed: a line each; failed with its hint and Try again. A screen this part does not know is
 *   drawn as loading.
 *
 * WHAT IT NEVER DOES
 * - Reach outside root, listen on document or window, keep focus after a pointer tap (the view gives it back
 *   to the page; Tab, Enter and Space work on its buttons without help), start timers (it has none).
 *   A control that had the keyboard's focus and is replaced in a redraw gets it back.
 * - Ask the browser for anything (microphone, MIDI, files): it sends an action and the controller asks.
 * - Decide layout with media queries, by reading the window or by measuring the document: `layout` is the only
 *   source of sizes, and where the width of a label matters it is reckoned from a table (labelEm).
 * - Import another part or view.js.
 * - Announce anything (no aria-live: the message line of the sign is the page's only live region), use an
 *   exclamation mark or praise, show a disabled control that cannot be read.
 * - Rebuild what did not change: a page is built once for its screen and layout, and after that only the blocks
 *   whose content changed are written again. `heard` changes classes only.
 *
 * CSS: view-pages.css (shared with view-menu.js), every selector under `.part-pages`.
 *
 * @param {HTMLElement} root
 * @param {{ onAction: (action: object) => void }} hooks
 * @returns {{ update: (state: { model: object, layout: object, display: object | null, letters: object | null }) => void,
 *   heard: (event: { level: number, notes: Array<{ midi: number, strength: number }> }) => void, destroy: () => void }}
 */

import { noteName } from './theory.js';
import { keyBox, keysIn, PIANO, whiteIndex } from './view-data.js';
import { iconSvg, nameSvg, STATUS_ICON, textHtml } from './view-glyphs.js';

// ---------------------------------------------------------------- pure: how wide a label is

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
const LABEL_EM_OTHER = 0.7; // a glyph the table does not know is taken to be wide
const LABEL_SLACK = 1.06;
const LABEL_LEAST = 22; // no label of a page is set smaller than this; one that still does not fit is cut with an ellipsis

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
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
  for (const char of String(text).toUpperCase()) {
    if (char >= '0' && char <= '9') em += LABEL_EM_DIGIT;
    else em += Object.hasOwn(LABEL_EM, char) ? LABEL_EM[char] : LABEL_EM_OTHER;
  }
  return em * LABEL_SLACK;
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
export function fitLabel(text, width, size, least = LABEL_LEAST) {
  const em = labelEm(text);
  if (em <= 0) return size;
  return Math.max(Math.min(least, size), Math.min(size, Math.floor(width / em)));
}

/**
 * Breaks a text that is set as a label into lines that fit a width, at the spaces between its words. A label
 * is one line by its nature (style.css `.lbl`), so a heading that may be long, the title of an imported song,
 * is set as several labels, one a line.
 * @param {string} text
 * @param {number} width  px a line may take
 * @param {number} size  px: the size of the label
 * @param {number} [most=3]  lines at most; what does not fit them stays on the last line, which the CSS cuts
 * @returns {string[]} the lines, none of them empty; no lines for an empty text. A single word wider than the
 *   width is a line of its own (and is cut).
 */
export function wrapLabel(text, width, size, most = 3) {
  const lines = [];
  let line = '';
  for (const word of String(text).trim().split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && labelEm(next) * size > width) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  const limit = Math.max(1, most);
  return lines.length > limit ? [...lines.slice(0, limit - 1), lines.slice(limit - 1).join(' ')] : lines;
}

const BUTTON_CHROME = 34; // the padding and the border of a .btn, left and right together
const ICON_ROOM = 38; // a mark of 28 px and the gap beside it
const FOOT_GAP = 10;

/**
 * Chooses the wording and the size of the labels of a footer so that its buttons stand on one line.
 *
 * Every button comes with its forms, the one it would like first: `{ text, icon }` with either of them
 * possibly missing (a form without text is a button of 64 px with only its mark). The forms are tried
 * together. The main button keeps the fullest of its forms that can be made to fit by shortening the others
 * (the others are shortened as little as that takes); only when none of theirs is short enough does the main
 * button take its next form. A set fits when its labels can be set at seven tenths of the size liked or more;
 * it is then set as large as fits. When no set fits, the one that allows the largest labels is taken.
 *
 * @param {Array<{ forms: Array<{ text?: string, icon?: string }>, main?: boolean }>} buttons  in the order
 *   they stand; `main` marks the one that matters most (it is shortened last)
 * @param {number} width  px the footer has for its buttons and the gaps between them
 * @param {number} size  px: the label size liked (`layout.type.label`)
 * @param {number} [least=22]
 * @returns {{ size: number, forms: Array<{ text: string, icon: string }>, fits: boolean }} one form for every
 *   button; `fits` false when even the shortest wording is too wide at `least` (the CSS then cuts the labels)
 */
export function footerPlan(buttons, width, size, least = LABEL_LEAST) {
  const lists = buttons.map((button) => button.forms.map((form) => ({ text: form.text || '', icon: form.icon || '' })));
  let sets = [[]];
  for (const list of lists) sets = sets.flatMap((set) => list.map((form, level) => [...set, level]));
  const weight = (set) => set.reduce((sum, level, at) => sum + level * (buttons[at].main ? 1000 : 1), 0);
  sets.sort((a, b) => weight(a) - weight(b));
  const sizeFor = (set) => {
    let fixed = FOOT_GAP * (set.length - 1);
    let em = 0;
    set.forEach((level, at) => {
      const form = lists[at][level];
      fixed += form.text ? BUTTON_CHROME + (form.icon ? ICON_ROOM : 0) : 64;
      em += labelEm(form.text);
    });
    return em > 0 ? Math.floor((width - fixed) / em) : fixed <= width ? size : 0;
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

/**
 * How the band at the top of a page is set: the size of its heading, and whether the second label fits beside
 * it. The heading is set at `layout.page.head` when it fits there; a long one (the title of an imported song)
 * is set smaller, down to 22 px, before it is cut.
 * @param {{ title: string, sub?: string, icon?: boolean, menu?: boolean }} band  `icon`: a mark stands before
 *   the heading; `menu`: the Menu button stands at the end
 * @param {object} layout  the Layout
 * @returns {{ size: number, sub: boolean, caption: boolean }} `size` px of the heading; `sub` whether the second
 *   label is shown; `caption` whether the Menu button has room for its word
 */
export function bandPlan({ title, sub = '', icon = false, menu = false }, layout) {
  const { pad, head, band } = layout.page;
  const caption = menu && layout.width >= 600;
  const subSize = Math.round(head * 0.7);
  const menuWidth = menu ? Math.max(64, band) + (caption ? Math.ceil(labelEm('Menu') * subSize) + 10 : 0) + 12 : 0;
  const room = layout.width - 2 * pad - (icon ? Math.round(head * 0.9) + 12 : 0) - menuWidth;
  const subWidth = sub ? labelEm(sub) * subSize + 16 : 0;
  const withSub = Boolean(sub) && labelEm(title) * head + subWidth <= room;
  return { size: withSub ? head : fitLabel(title, room, head), sub: withSub, caption };
}

// ---------------------------------------------------------------- pure: start

const HANDS_WORDS = { both: 'Both hands', right: 'Right hand', left: 'Left hand' };

/**
 * What the start page offers, from the Model alone.
 * @param {object} model  the Model: `start`, `settings` and `input` are read
 * @returns {{ main: 'mic' | 'midi' | 'keys', others: Array<'mic' | 'midi' | 'keys' | 'listen'>, returning: boolean,
 *   setup: string[], waiting: '' | 'mic' | 'midi' | 'keys' }}
 *   `main`: the way in of the big button: `settings.input` (the way chosen last), or the microphone when that
 *   one cannot be offered (a MIDI keyboard in a browser without Web MIDI). `others`: every other way in, the
 *   microphone first and 'listen' last; a MIDI keyboard only with `input.midiAvailable`. `returning`: they
 *   have practised here before (`start.returning`) and need no explanation. `setup`: what the big button starts
 *   with, in words: the place, when that is not the beginning of the song, and the settings ('Verse 1 · Bar 12',
 *   'Right hand', 'Play along', '70%'); empty on a first visit on which nothing has been changed yet. `waiting`:
 *   the input the browser is being asked for right now (`input.status` 'starting'), or ''.
 */
export function startPlan(model) {
  const settings = (model && model.settings) || {};
  const input = (model && model.input) || {};
  const { returning = false, place = '' } = (model && model.start) || {};
  const can = { mic: true, midi: Boolean(input.midiAvailable), keys: true };
  const main = can[settings.input] ? settings.input : 'mic';
  const others = ['mic', 'midi', 'keys'].filter((way) => can[way] && way !== main);
  others.push('listen');
  // The big button starts an input, and an input after listening means Follow (app.js): 'listen' is no set-up here.
  const along = settings.mode === 'along';
  const setup = [HANDS_WORDS[settings.hands] || HANDS_WORDS.both, along ? 'Play along' : 'Follow'];
  if (along && Number.isFinite(settings.tempo) && settings.tempo < 1) setup.push(`${Math.round(settings.tempo * 100)}%`);
  if (Number.isFinite(settings.transpose) && settings.transpose !== 0) {
    setup.push(`${settings.transpose > 0 ? 'Up' : 'Down'} ${plural(Math.abs(settings.transpose), 'semitone', 'semitones')}`);
  }
  if (settings.through) setup.push('Whole song');
  if (settings.loop) setup.push('Loop');
  if (place) setup.unshift(place);
  const untouched = setup.join() === `${HANDS_WORDS.both},Follow`;
  const waiting = input.status === 'starting' && can[input.source] ? input.source : '';
  return { main, others, returning, setup: untouched && !returning ? [] : setup, waiting };
}

const WAYS = {
  mic: { icon: 'mic', title: 'Use the microphone', sub: 'It hears your piano. Nothing is recorded or sent anywhere.' },
  midi: { icon: 'midi', title: 'Use a MIDI keyboard', sub: 'Plug it in. Every key is read exactly.' },
  keys: { icon: 'keys', title: 'Use the screen keys', sub: 'Tap the keys on the screen, or play the letter rows of a computer keyboard.' },
  listen: { icon: 'listen', title: 'Just listen', sub: 'The app plays the song and shows the keys.' },
};
const MAIN_FORMS = {
  mic: ['Turn on the microphone', 'Use the microphone', 'Microphone'],
  midi: ['Use the MIDI keyboard', 'MIDI keyboard'],
  keys: ['Use the screen keys', 'Screen keys'],
};

// ---------------------------------------------------------------- pure: sound check

/**
 * The level ladder of the sound check: thirteen steps of 5 dB from -65 dBFS up to 0. Its zones are the
 * controller's (soundcheck.js: quiet below -45 dBFS, loud above -10), so that the ladder and the word beside it
 * cannot disagree: four steps of QUIET, seven of GOOD, two of LOUD.
 * @type {Readonly<{ steps: number, floor: number, db: number, quiet: number, good: number, loud: number }>}
 */
export const LADDER = Object.freeze({ steps: 13, floor: -65, db: 5, quiet: 4, good: 7, loud: 2 });

/**
 * How many steps of the ladder a level lights.
 * @param {number} level  dBFS, as `heard` gives it; anything that is not a number lights none
 * @returns {number} 0 to 13: -27 dBFS lights 8, anything at or under -65 none, anything over -5 all
 */
export function ladderLit(level) {
  if (!Number.isFinite(level)) return 0;
  return clamp(Math.ceil((level - LADDER.floor) / LADDER.db), 0, LADDER.steps);
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth'];
const MIDDLE_C = 60;

/**
 * Where a key is, counted from middle C, for someone looking for it on a piano.
 * @param {number} midi
 * @param {string} name  the key's name as it is written in a sentence ('B♭')
 * @returns {string} 'middle C' · 'the first B♭ below middle C' (the nearest one) · 'the second D♭ above middle C'
 */
export function whereIsKey(midi, name) {
  const key = Math.round(midi);
  if (key === MIDDLE_C) return 'middle C';
  const octaves = Math.ceil(Math.abs(key - MIDDLE_C) / 12);
  return `the ${ORDINALS[Math.min(octaves, ORDINALS.length) - 1]} ${name} ${key > MIDDLE_C ? 'above' : 'below'} middle C`;
}

/**
 * The stretch of the keyboard the sound check's picture shows: as many white keys as are readable in the
 * width (20 px a key or more, the whole piano at most), with the key that is asked for now in the middle. With
 * no key asked for (the check is finished) the stretch runs from the lowest of the keys upwards.
 * @param {Array<{ midi: number, state: string }>} keys  the sound check's keys
 * @param {number} width  px the picture has
 * @returns {{ low: number, count: number, now: number | null }} `low`: index of the first white key (view-data.js
 *   whiteIndex), `count`: white keys shown, `now`: the key asked for, or null
 */
export function checkWindow(keys, width) {
  const count = clamp(Math.floor(width / 22), 12, PIANO.white);
  const asked = keys.find((key) => key.state === 'now') || null;
  const anchor = asked ? asked.midi : keys.length ? Math.min(...keys.map((key) => key.midi)) : MIDDLE_C;
  const low = clamp(whiteIndex(anchor) - (asked ? Math.floor(count / 2) : 2), 0, PIANO.white - count);
  return { low, count, now: asked ? asked.midi : null };
}

/**
 * How the second step of the sound check is laid out, from the Layout.
 * @param {object} layout  the Layout
 * @returns {{ split: boolean, picture: number }} `split`: the keyboard picture stands beside the keys to play
 *   (a low window that is 600 px wide or more: a phone on its side), not under them; `picture`: px the
 *   picture has, 780 at most
 */
export function checkPlan(layout) {
  const { pad, low, columns } = layout.page;
  const split = low && layout.width >= 600;
  const column = columns === 2 ? Math.floor(layout.width * 0.56) : layout.width;
  const inner = column - 2 * pad;
  return { split, picture: Math.min(780, split ? Math.floor((inner - 24) / 2) : inner) };
}

/**
 * The first sentence of a text and what follows it, so that a finding can be set with its news in bold.
 * @param {string} text
 * @returns {[string, string]} the first sentence with its full stop, and the rest ('' when there is none)
 */
export function leadOf(text) {
  const whole = String(text || '').trim();
  const end = whole.search(/[.?]\s/);
  return end < 0 ? [whole, ''] : [whole.slice(0, end + 1), whole.slice(end + 1).trim()];
}

const CHIP_WORDS = { done: 'Heard', now: 'Now', todo: 'Waiting', missed: 'Not heard' };
const CHIP_ICONS = { done: 'tick', now: 'next', todo: '', missed: 'ring' };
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
  'no-microphone': 'No microphone found',
  'microphone-busy': 'Microphone busy',
  'context-failed': 'Sound did not start',
  'engine-failed': 'Listening trouble',
  'device-lost': 'Microphone lost',
  unknown: 'Microphone trouble',
  'midi-refused': 'MIDI keyboard blocked',
  'midi-unsupported': 'No MIDI here',
};

/**
 * The heading of the trouble page for an error code of mic.js (or of the MIDI keyboard), and what it is about.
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
 * confirmed and moved on, should it have any). Steps of the stretch that were never played come last as 'Not
 * played'. The counts always add up to `summary.steps`.
 *
 * @param {object} summary  a SummaryView
 * @param {boolean} [byEar=true]  whether the microphone was the input. A MIDI keyboard and the screen keys are
 *   read, not heard, and leave no doubt: 'Not confirmed' is then only there when it counts something
 * @returns {Array<{ key: string, count: number, icon: string, lines: [string, string] }>} `key` is 'confirmed',
 *   'intime', 'unconfirmed', 'moved', 'early', 'late', 'missed' or 'unplayed'; `icon` a key of view-glyphs.js
 *   ICONS ('' for 'unplayed'); `lines` the two lines of the caption (the second may be '')
 */
export function tallyOf(summary, byEar = true) {
  const cell = (key, count, icon, a, b = '') => ({ key, count, icon, lines: [a, b] });
  const cells = [];
  const n = (value) => (Number.isFinite(value) ? value : 0);
  if (summary.timed) {
    cells.push(cell('intime', Math.max(0, n(summary.confirmed) - n(summary.early) - n(summary.late)), STATUS_ICON.hit, 'In time'));
    cells.push(cell('early', n(summary.early), STATUS_ICON.early, 'Early'));
    cells.push(cell('late', n(summary.late), STATUS_ICON.late, 'Late'));
    cells.push(cell('missed', n(summary.missed), STATUS_ICON.miss, 'Missed'));
    if (n(summary.unconfirmed)) cells.push(cell('unconfirmed', n(summary.unconfirmed), STATUS_ICON.unconfirmed, 'Not', 'confirmed'));
    if (n(summary.moved)) cells.push(cell('moved', n(summary.moved), STATUS_ICON.skipped, 'Moved on', 'by you'));
  } else {
    cells.push(cell('confirmed', n(summary.confirmed), STATUS_ICON.hit, 'Confirmed', byEar ? 'by ear' : ''));
    if (byEar || n(summary.unconfirmed)) cells.push(cell('unconfirmed', n(summary.unconfirmed), STATUS_ICON.unconfirmed, 'Not', 'confirmed'));
    cells.push(cell('moved', n(summary.moved), STATUS_ICON.skipped, 'Moved on', 'by you'));
    if (n(summary.missed)) cells.push(cell('missed', n(summary.missed), STATUS_ICON.miss, 'Missed'));
  }
  const rest = n(summary.steps) - n(summary.confirmed) - n(summary.unconfirmed) - n(summary.moved) - n(summary.missed);
  if (rest > 0) cells.push(cell('unplayed', rest, '', 'Not', 'played'));
  return cells;
}

const TALLY_GAP = 16; // px between two counts of the tally
const TALLY_RULE = 13; // px a count gives to the rule at its left and the space after it
const TALLY_CAPTION_LEAST = 14; // px: no caption is set smaller, whatever the room

// Advance widths of the body face in bold, in em: those of Helvetica Bold, which Arial, Liberation Sans, Nimbus
// Sans and FreeSans share. BODY_SLACK covers the faces of the stack that run a little wider (Noto Sans).
const BODY_EM = {
  a: 0.556, b: 0.611, c: 0.556, d: 0.611, e: 0.556, f: 0.333, g: 0.611, h: 0.611, i: 0.278, j: 0.278, k: 0.556, l: 0.278, m: 0.889,
  n: 0.611, o: 0.611, p: 0.611, q: 0.611, r: 0.389, s: 0.556, t: 0.333, u: 0.611, v: 0.556, w: 0.778, x: 0.556, y: 0.556, z: 0.5,
  ' ': 0.278,
  A: 0.722, B: 0.722, C: 0.722, D: 0.722, E: 0.667, F: 0.611, G: 0.778, H: 0.722, I: 0.278, J: 0.556, K: 0.722, L: 0.611, M: 0.833,
  N: 0.722,
  O: 0.778, P: 0.667, Q: 0.778, R: 0.722, S: 0.667, T: 0.611, U: 0.722, V: 0.667, W: 0.944, X: 0.667, Y: 0.667, Z: 0.611,
};
const BODY_EM_OTHER = 0.8; // whatever the table does not hold is taken to be wide
const BODY_SLACK = 1.08;

/**
 * How wide a caption is when it is set in the body face in bold, in em of its size: an upper estimate for the
 * faces of the body stack, so that the tally can be laid out without measuring the document.
 * @param {string} text
 * @returns {number} em; 0 for an empty text
 */
export function captionEm(text) {
  let em = 0;
  for (const char of String(text)) em += Object.hasOwn(BODY_EM, char) ? BODY_EM[char] : BODY_EM_OTHER;
  return em * BODY_SLACK;
}

/**
 * How the tally of a summary is set: how many of its counts stand in a row, how large their numerals and
 * their captions are, and whether a caption stands under its mark or beside it.
 *
 * The counts stand in as few rows as hold the longest line of a caption in a cell (captionEm), the rows of
 * equal length. A caption may be set smaller than liked for that: down to four fifths of the size liked, and
 * never under 14 px (three counts in one row on a phone of 360 px are worth a caption of 16 px for 17). Every
 * count has a rule at its left, which takes 13 px of its cell. The numerals are as large as liked (72 px at
 * most when the counts take more than one row) unless the longest of them would then fill more than 92% of
 * its cell.
 *
 * @param {Array<{ count: number, lines: [string, string] }>} cells  the counts (tallyOf)
 * @param {number} width  px the tally has
 * @param {number} liked  px: the numeral size liked
 * @param {number} caption  px: the caption size liked
 * @returns {{ columns: number, size: number, caption: number, stacked: boolean }} `columns`: counts to a row;
 *   `size`: px of the numerals, a whole number, 40 at least; `caption`: px of the captions, to a tenth, the
 *   size liked at most; `stacked`: the caption stands under its mark
 */
export function tallyPlan(cells, width, liked, caption) {
  const count = Math.max(1, cells.length);
  const em = Math.max(0.01, ...cells.map((cell) => Math.max(captionEm(cell.lines[0]), captionEm(cell.lines[1]))));
  const least = Math.min(caption, Math.max(TALLY_CAPTION_LEAST, caption * 0.8));
  const roomOf = (columns) => (width - TALLY_GAP * (columns - 1)) / columns - TALLY_RULE;
  let rows = 1;
  while (rows < count && roomOf(Math.ceil(count / rows)) < em * least) rows++;
  const columns = Math.ceil(count / rows);
  const room = roomOf(columns);
  const set = clamp(Math.floor((room / em) * 10) / 10, least, caption);
  const digits = Math.max(1, ...cells.map((one) => String(one.count).length));
  const most = Math.max(40, rows > 1 ? Math.min(liked, 72) : liked);
  const size = Math.round(clamp((room * 0.92) / (digits * LABEL_EM_DIGIT * LABEL_SLACK), 40, most));
  return { columns, size, caption: set, stacked: room < em * set + 34 };
}

/**
 * How the two blocks of the start page and of the trouble page stand: the lead (the song, or what went wrong)
 * and the other ways in. The style sheet is given the same numbers (as custom properties on the page's own
 * element), so what is reckoned here is what is drawn.
 *
 * They stand side by side where the page has two columns, and also in a low window of 600 px or more (a phone on
 * its side), which has no height to set one under the other.
 *
 * @param {object} layout  the Layout
 * @returns {{ beside: boolean, gap: number, lead: number, ways: number }} px, whole numbers: `gap` the space
 *   between the two side by side, `lead` and `ways` the width of each (the whole width between the margins when
 *   they are not)
 */
export function waysPlan(layout) {
  const { pad, low, columns } = layout.page;
  const content = layout.width - 2 * pad;
  const beside = columns === 2 || (low && layout.width >= 600);
  const gap = columns === 2 ? 56 : 32;
  const lead = beside ? Math.round((content - gap) * 0.55) : content;
  return { beside, gap, lead, ways: beside ? content - gap - lead : content };
}

/**
 * The widths of the blocks of the summary page, from the Layout: the style sheet is given the same numbers
 * (as custom properties on the page's own element), so what is reckoned here is what is drawn.
 *
 * Under 600 px everything is one column. From 600 px the sentences stand beside the numerals; with two
 * columns (`layout.page.columns`) the hardest spots also stand beside the marked part.
 *
 * @param {object} layout  the Layout
 * @returns {{ content: number, gap: number, side: number, tally: number, part: number }} px, whole numbers:
 *   `content` the width between the margins, `gap` the space between two blocks side by side, `side` the
 *   width of the sentences beside the numerals (0 when they stand under them), `tally` the width of the
 *   numerals, `part` the width of the marked part
 */
export function summaryPlan(layout) {
  const content = layout.width - 2 * layout.page.pad;
  const two = layout.page.columns === 2;
  const gap = two ? 56 : 32;
  const side = layout.width >= 600 ? clamp(Math.round(content * 0.36), 240, 460) : 0;
  return { content, gap, side, tally: side ? content - gap - side : content, part: two ? Math.round((content - gap) * 0.58) : content };
}

const PART_BAR = 160; // px a whole bar of the marked part likes to have
const PART_PAD = 9; // px between a bar line and the middle of the first mark that may stand there
const STATUS_WORDS = {
  hit: 'confirmed', early: 'early', late: 'late', miss: 'missed', skipped: 'moved on', unconfirmed: 'not confirmed', pending: 'not played',
};
const STATUS_ORDER = ['hit', 'early', 'late', 'unconfirmed', 'skipped', 'miss', 'pending'];

/**
 * Lays the marked part out: every bar of the stretch in rows, every step on its bar at its beat.
 *
 * A row holds as many whole bars as fit at 160 px a bar (two at least, eight at most); a bar shorter than the
 * longest of the stretch (a pickup) is narrower in proportion, never under a third. Within a bar the marks
 * stand where their steps fall in time and are then moved apart until they no longer cover one another;
 * where a bar has more steps than room, its marks are set smaller (7 px at least) and evenly.
 *
 * @param {object} summary  a SummaryView: `bars` and `spots` are read
 * @param {object | null} chart  the Chart the pass was played on (`steps[i].beat`, `bars[].num` and `.den`);
 *   without it the steps of a bar are spread evenly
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
  const meters = new Map();
  for (const bar of (chart && chart.bars) || []) meters.set(bar.number, bar);
  const lengthOf = (number) => {
    const meter = meters.get(number);
    return meter && meter.num > 0 && meter.den > 0 ? (meter.num * 4) / meter.den : 4;
  };
  const bars = summary.bars || [];
  const longest = Math.max(0.25, ...bars.map((bar) => lengthOf(bar.bar)));
  const spots = summary.spots || [];
  const spotOf = (bar) => {
    const first = bar.steps.length ? bar.steps[0].step : -1;
    return spots.findIndex((spot) => first >= spot.from && first <= spot.to);
  };
  const base = width < 600 ? 13 : 15;
  const placed = bars.map((bar) => {
    const weight = clamp(lengthOf(bar.bar) / longest, 1 / 3, 1);
    const meter = meters.get(bar.bar);
    const count = bar.steps.length;
    const marks = bar.steps.map((mark, at) => {
      const step = chart && chart.steps ? chart.steps[mark.step] : null;
      const share = step && meter && meter.num > 0 ? (step.beat - 1) / meter.num : count > 1 ? at / count : 0;
      return { step: mark.step, status: mark.status, wrong: mark.wrong || 0, at: clamp(share, 0, 1) };
    });
    return { bar: bar.bar, label: String(bar.label), weight, step: count ? bar.steps[0].step : -1, size: base, marks, spot: spotOf(bar) };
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
        if (count && xs[count - 1] > PART_PAD + room) {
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
 * @returns {string} 'Bar 8: 9 confirmed, 1 not confirmed, 2 moved on, 1 wrong key' · 'Pickup bar: 1 confirmed'
 */
export function barWords(bar) {
  const counts = {};
  let wrong = 0;
  for (const mark of bar.marks) {
    counts[mark.status] = (counts[mark.status] || 0) + 1;
    wrong += mark.wrong || 0;
  }
  const bits = STATUS_ORDER.filter((status) => counts[status]).map((status) => `${counts[status]} ${STATUS_WORDS[status]}`);
  for (const status of Object.keys(counts)) if (!STATUS_ORDER.includes(status)) bits.push(`${counts[status]} ${status}`);
  if (wrong) bits.push(plural(wrong, 'wrong key', 'wrong keys'));
  return `${bar.label === 'P' ? 'Pickup bar' : `Bar ${bar.label}`}: ${bits.join(', ') || 'no steps'}`;
}

/**
 * The page this part draws for a screen of the Model.
 * @param {object} model
 * @returns {'start' | 'soundcheck' | 'trouble' | 'summary' | 'failed' | 'loading'} 'loading' for a screen it does
 *   not know, and for one whose own part of the Model is missing
 */
export function pageOf(model) {
  const screen = model && model.screen;
  if (screen === 'start') return 'start';
  if (screen === 'soundcheck' && model.soundcheck) return 'soundcheck';
  if (screen === 'trouble' && model.trouble) return 'trouble';
  if (screen === 'summary' && model.summary) return 'summary';
  if (screen === 'failed' && model.failed) return 'failed';
  return 'loading';
}

// ---------------------------------------------------------------- markup

/**
 * The keys of a stretch as the Model writes them ('D♭+F+A♭ E♭+G …': the steps apart by spaces, the keys of a
 * chord joined by a plus) for innerHTML. A chord is one `<span class="ch">` and stays on one line where the
 * line holds it; where no line does, it breaks behind a plus (a `<wbr>`) and never between a letter and its
 * sign (view-glyphs.js textHtml sees to that).
 * @param {string} names
 * @returns {string} markup
 */
export function chordsHtml(names) {
  return String(names ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((chord) => `<span class="ch">${chord.split(/(?<=\+)/).map(textHtml).join('<wbr>')}</span>`)
    .join(' ');
}

const PAGE_NAMES = {
  start: 'Piano practice', soundcheck: 'Sound check', trouble: 'Trouble', summary: 'Summary', failed: 'Piano practice',
  loading: 'Piano practice',
};
const label = (text, cls = '', size = 0) => (
  `<span class="lbl${cls ? ` ${cls}` : ''}"${size ? ` style="--fs:${size}px"` : ''}>${textHtml(text)}</span>`
);
const sentenceName = (name) => String(name).replace('b', '\u266d').replace('#', '\u266f');

function bandHtml(band, layout) {
  const plan = bandPlan(band, layout);
  const menu = band.menu
    ? `<button type="button" class="btn pg-menu" data-act="menu" data-id="menu"${plan.caption ? '' : ' aria-label="Menu"'}>` +
      `${iconSvg('menu')}${plan.caption ? label('Menu') : ''}</button>`
    : '';
  return (
    `${band.icon ? iconSvg(band.icon, 'pg-mark') : ''}<h1 class="pg-title">${label(band.title, '', plan.size)}</h1>` +
    `${plan.sub ? label(band.sub, 'pg-sub') : ''}${menu}`
  );
}

// One button of a footer: its form as footerPlan chose it. `after`: the mark stands behind the word.
function footButton({ act, id, cls = '', data = '', after = false, say = '' }, form) {
  const mark = form.icon ? iconSvg(form.icon) : '';
  const word = form.text ? label(form.text) : '';
  const name = form.text ? '' : ` aria-label="${esc(say)}"`;
  return (
    `<button type="button" class="btn ${cls}${form.text ? '' : ' bare'}" data-act="${act}" data-id="${id}"${data}${name}>` +
    `${after ? word + mark : mark + word}</button>`
  );
}

function footHtml(buttons, layout) {
  if (!buttons.length) return '';
  const plan = footerPlan(buttons, layout.width - 2 * layout.page.pad, layout.type.label);
  const row = buttons.map((button, at) => footButton(button, plan.forms[at])).join('');
  return `<div class="pg-row" style="--fs:${plan.size}px">${row}</div>`;
}

const forms = (texts, icon, bare = false) => {
  const list = [];
  for (const text of texts) {
    if (icon) list.push({ text, icon });
    list.push({ text });
  }
  if (bare && icon) list.push({ icon });
  return list;
};

function altHtml(way, id) {
  const { icon, title, sub } = WAYS[way];
  const data = way === 'listen' ? 'data-act="listen"' : `data-act="start" data-input="${way}"`;
  return (
    `<button type="button" class="btn alt" ${data} data-id="${id}"><b>${esc(title)}</b><span>${esc(sub)}</span>` +
    `${iconSvg(icon)}</button>`
  );
}

// The heading over the other ways: of the size view-pages.css gives an h2, and smaller where its column is narrow.
const waysHeading = (text, layout) => `<h2>${label(text, '', fitLabel(text, waysPlan(layout).ways, layout.type.label * 0.9))}</h2>`;

// ---- start

const CHIP_CHROME = 24; // the padding and the border of a chip of the set-up, left and right together

function startBody(model, plan, layout) {
  const song = model.song || {};
  const music = [song.keyName, song.bpm ? `${song.bpm} BPM` : ''].filter(Boolean).join(' \u00b7 ');
  const facts = [song.artist, music].filter(Boolean).map((fact) => `<span>${textHtml(fact)}</span>`).join(' ');
  const waiting = plan.waiting === 'mic' || plan.waiting === 'midi'
    ? `<p class="st-wait" data-block>${iconSvg('ring')}<span><b>The browser is asking.</b> Choose Allow when it asks for the ` +
      `${plan.waiting === 'mic' ? 'microphone' : 'MIDI keyboard'}.</span></p>`
    : '';
  const titleSize = Math.round(layout.type.label * 1.3);
  const room = waysPlan(layout).lead;
  const lines = song.title ? wrapLabel(song.title, room, titleSize) : [];
  const title = lines.length
    ? `<h2 class="st-song" style="--fs:${titleSize}px">${lines.map((line) => label(line)).join(' ')}</h2>`
    : '';
  const privacy =
    `<li>${iconSvg('mic')}<span>Your playing is analysed on this device. Nothing is recorded and nothing is sent anywhere.</span></li>`;
  const chipSize = Math.round(layout.type.label * 0.8);
  const chips = plan.setup
    .map((word) => `<span class="boxed">${label(word, '', fitLabel(word, room - CHIP_CHROME, chipSize))}</span>`)
    .join('');
  const setup = chips ? `<p class="st-setup"><span class="vh">It starts with: </span>${chips}</p>` : '';
  const does = model.settings.mode === 'along' ? 'marks what was in time' : 'moves on when they are right';
  const lead = plan.returning
    ? `${setup}<ul class="st-notes">${plan.main === 'mic' ? privacy : ''}</ul>`
    : `${setup}<p class="txt st-what">This page listens to your piano.</p>` +
      `<p class="st-how">It shows which keys to strike, hears them through the microphone, and ${does}. ` +
      'Your hands stay on the piano.</p>' +
      `<ul class="st-notes">${privacy}` +
      `<li>${iconSvg('ring')}<span>A microphone hears well, not perfectly. ` +
      'If it misses a chord, strike it once more and let it ring.</span></li>' +
      `<li>${iconSvg('listen')}<span>The page makes no sound while it listens.</span></li></ul>`;
  return (
    `${waiting}<section class="st-lead" data-block>${title}${facts ? `<p class="st-facts">${facts}</p>` : ''}${lead}</section>` +
    `<section class="st-ways" data-block>${waysHeading(plan.main === 'mic' ? 'Or start another way' : 'Other ways in', layout)}` +
    `<div class="alts">${plan.others.map((way) => altHtml(way, `way-${way}`)).join('')}</div></section>`
  );
}

// ---- sound check

// The state of the microphone, in a word and a mark.
function micStateHtml(model) {
  const input = model.input || {};
  const [icon, word] = MIC_STATES[input.status] || ['micoff', 'Off'];
  return `<span class="pill" data-mic="${esc(input.status || 'off')}">${iconSvg(icon)}${label(word)}</span>`;
}

// The choice of microphone where there is one; else the name of the one in use, if it has one.
function micPickHtml(model) {
  const check = model.soundcheck;
  const input = model.input || {};
  if (check.devices.length) {
    const option = (device) => (
      `<option value="${esc(device.id)}"${device.selected ? ' selected' : ''}>${esc(device.label || 'Microphone')}</option>`
    );
    return (
      '<label class="sc-pick"><span class="vh">Which microphone</span>' +
      `<select data-act="pick-mic" data-id="pick-mic">${check.devices.map((device) => option(device)).join('')}</select></label>`
    );
  }
  return input.device ? `<p class="sc-device">${esc(input.device)}</p>` : '';
}

function chipsHtml(check, names) {
  return check.keys
    .map((key) => {
      const state = Object.hasOwn(CHIP_WORDS, key.state) ? key.state : 'todo';
      const word = state === 'now' && key.tries > 0 ? 'Once more' : CHIP_WORDS[state];
      const mark = CHIP_ICONS[state] ? iconSvg(CHIP_ICONS[state]) : '';
      return (
        `<li class="chip ${state}" data-midi="${key.midi}" data-state="${state}"><span class="chip-box">${mark}` +
        `${nameSvg(names(key.midi))}</span><i class="chip-lamp" data-lamp="${key.midi}"></i>${label(word, 'chip-word')}</li>`
      );
    })
    .join('');
}

function nowHtml(check, names) {
  const asked = check.keys.find((key) => key.state === 'now');
  const heard = check.keys.filter((key) => key.state === 'done').length;
  if (!asked) return check.finished ? textHtml(`${heard} of ${plural(check.keys.length, 'key', 'keys')} heard.`) : '';
  const name = sentenceName(names(asked.midi));
  return textHtml(`${asked.tries > 0 ? 'Once more' : 'Now'}: ${name}, ${whereIsKey(asked.midi, name)}.`);
}

// The keyboard picture: a stretch of keys with a lamp under each, and under it the whole piano with the
// stretch and the keys of the check marked. Drawn in units of a tenth of a white key's width of 10.
function pictureHtml(check, view) {
  const unit = 10;
  const height = 30;
  const state = new Map(check.keys.map((key) => [key.midi, key.state]));
  const shown = keysIn(view.low, view.count);
  const first = shown[0];
  const last = shown[shown.length - 1];
  let whites = '';
  let blacks = '';
  let marks = '';
  let lamps = '';
  for (const midi of shown) {
    const box = keyBox(midi, view.low, unit, height);
    const cls = `k${box.black ? ' b' : ''}${state.has(midi) ? ` ${state.get(midi)}` : ''}`;
    const rect =
      `<rect class="${cls}" data-key="${midi}" x="${box.x.toFixed(2)}" y="0" width="${box.w.toFixed(2)}" height="${box.h.toFixed(2)}"/>`;
    if (box.black) blacks += rect;
    else whites += rect;
    if (state.has(midi)) {
      const y = box.h - 5.2;
      const kind = state.get(midi);
      // The tick is the shared one (24 units square), set small on the key.
      const tick =
        `<path transform="translate(${(box.centre - 2.6).toFixed(2)} ${(y - 2.6).toFixed(2)}) scale(0.2167)" ` +
        'd="M2.4 12.7 6.3 8.8 10 12.4 17.9 3.6 21.8 7.2 10.2 20.2z"/>';
      const shape = kind === 'now'
        ? `<circle cx="${box.centre.toFixed(2)}" cy="${y.toFixed(2)}" r="2.1"/>`
        : kind === 'done'
          ? tick
          : `<circle class="o" cx="${box.centre.toFixed(2)}" cy="${y.toFixed(2)}" r="1.7"/>`;
      marks += `<g class="m ${kind}${box.black ? ' b' : ''}">${shape}</g>`;
    }
    const half = box.black ? 2.2 : 3.6;
    lamps +=
      `<rect class="lamp" data-lamp="${midi}" x="${(box.centre - half).toFixed(2)}" y="${height + 2}" width="${half * 2}" height="4"/>`;
  }
  const width = view.count * unit;
  const keys =
    `<svg class="kb" viewBox="0 0 ${width} ${height + 8}" data-low="${first}" data-high="${last}" aria-hidden="true" focusable="false">` +
    `<rect class="felt" x="0" y="${height}" width="${width}" height="8"/>${whites}${blacks}${marks}${lamps}` +
    `<path class="edge lo" data-lamp="below" d="M0 ${height + 4}l5-3.4v6.8z"/>` +
    `<path class="edge hi" data-lamp="above" d="M${width} ${height + 4}l-5-3.4v6.8z"/></svg>`;

  // The whole piano, 52 white keys: where the stretch above lies, and where the keys of the check are.
  let small = '';
  for (let midi = PIANO.low; midi <= PIANO.high; midi++) {
    const box = keyBox(midi, 0, unit, 10);
    if (box.black) small += `<rect class="b" x="${box.x.toFixed(2)}" y="0" width="${box.w.toFixed(2)}" height="6"/>`;
  }
  let dots = '';
  for (const key of check.keys) {
    const centre = keyBox(key.midi, 0, unit, 10).centre;
    dots += `<rect class="dot ${esc(key.state)}" data-dot="${key.midi}" x="${(centre - 4).toFixed(2)}" y="1" width="8" height="8"/>`;
  }
  const whole =
    `<svg class="loc" viewBox="-2 -3 ${PIANO.white * unit + 4} 16" aria-hidden="true" focusable="false">` +
    `<rect class="bed" x="0" y="0" width="${PIANO.white * unit}" height="10"/>` +
    `${small}<rect class="win" x="${view.low * unit}" y="-1.5" width="${view.count * unit}" height="13"/>${dots}</svg>`;
  return keys + whole;
}

function ladderHtml() {
  let steps = '';
  for (let i = 0; i < LADDER.steps; i++) {
    const zone = i < LADDER.quiet ? 'quiet' : i < LADDER.quiet + LADDER.good ? 'good' : 'loud';
    steps += `<i class="${zone}"></i>`;
  }
  return `<span class="ladder" aria-hidden="true">${steps}</span>`;
}

const LEVEL_WORDS = { none: 'Play a key', quiet: 'Quiet', good: 'Good', loud: 'Loud' };

function zonesHtml(check) {
  const level = Object.hasOwn(LEVEL_WORDS, check.level) ? check.level : 'none';
  const zone = (name, steps) => (
    `<span class="zone ${name}${level === name ? ' on' : ''}" style="flex:${steps} 1 0">${label(LEVEL_WORDS[name])}</span>`
  );
  return (
    `<span class="zones" aria-hidden="true">${zone('quiet', LADDER.quiet)}${zone('good', LADDER.good)}${zone('loud', LADDER.loud)}</span>` +
    `<span class="vh" data-level="${level}">Level: ${level === 'none' ? 'nothing heard yet' : LEVEL_WORDS[level].toLowerCase()}.</span>`
  );
}

function findingsHtml(check) {
  if (!check.findings.length) {
    const none = check.finished ? 'Nothing to report.' : 'Nothing to report yet. What the check finds is written here.';
    return `<p class="sc-none">${none}</p>`;
  }
  return `<dl class="facts">${check.findings
    .map((finding) => {
      const [lead, rest] = leadOf(finding.text);
      const said = `<b>${textHtml(lead)}</b>${rest ? ` ${textHtml(rest)}` : ''}`;
      return `<div class="fact"><dt>${label(finding.label)}</dt><dd>${said}</dd></div>`;
    })
    .join('')}</dl>`;
}

// ---- trouble

function troubleBody(trouble, heading, layout) {
  const fine = heading.kind === 'midi' ? 'Your keyboard is fine.' : 'Your piano is fine.';
  const ways = (trouble.ways || []).filter((way) => Object.hasOwn(WAYS, way));
  const detail = trouble.detail ? `<p class="tr-detail"><span>For a bug report:</span> ${esc(trouble.detail)}</p>` : '';
  return (
    `<section class="tr-lead" data-block><p class="txt tr-what">${textHtml(trouble.message || 'Something went wrong.')}</p>` +
    `<p class="tr-fine">${fine}</p>` +
    `${trouble.hint ? `<h2>${label('What to do')}</h2><p class="tr-hint">${textHtml(trouble.hint)}</p>` : ''}${detail}</section>` +
    (ways.length
      ? `<section class="tr-ways" data-block>${waysHeading('Or carry on without it', layout)}` +
        `<div class="alts">${ways.map((way) => altHtml(way, `way-${way}`)).join('')}</div></section>`
      : '')
  );
}

// ---- summary

function countsHtml(summary, byEar, layout) {
  const cells = tallyOf(summary, byEar);
  const page = layout.page;
  const liked = page.low ? 72 : Math.min(clamp(Math.round(layout.width * 0.13), 96, 190), Math.round(layout.height * 0.24));
  const plan = tallyPlan(cells, summaryPlan(layout).tally, liked, page.text * 0.9);
  const tally = cells
    .map((cell) => {
      const caption = `${esc(cell.lines[0])}${cell.lines[1] ? `<br>${esc(cell.lines[1])}` : ''}`;
      return (
        `<div class="tc" data-count="${cell.key}" data-value="${cell.count}"><span class="lbl n">${cell.count}</span>` +
        `<span class="c">${cell.icon ? iconSvg(cell.icon) : '<i class="none"></i>'}<span>${caption}</span></span></div>`
      );
    })
    .join('');
  const steps = plural(summary.steps, 'step', 'steps');
  const offBeat = summary.early + summary.late > 0 ? ' Early and late keys were still the right keys.' : '';
  const doubt = cells.some((cell) => cell.key === 'unconfirmed')
    ? ' Not confirmed means I could not be sure, never that you played it wrong.'
    : '';
  const of = summary.timed ? `${summary.confirmed} of ${steps} confirmed${byEar ? ' by ear' : ''}.${offBeat}` : `Out of ${steps}.${doubt}`;
  const wrongWords = summary.wrong === 1
    ? 'wrong key heard on the way. It does not count against you.'
    : 'wrong keys heard on the way. They do not count against you.';
  const wrong = summary.wrong > 0
    ? `<p class="wrongline" data-wrong="${summary.wrong}"><span class="block bad x">${iconSvg('cross')}` +
      `<span class="lbl">${summary.wrong}</span></span> <span>${wrongWords}</span></p>`
    : '<p class="wrongline none" data-wrong="0"><span>No wrong keys heard on the way.</span></p>';
  const best = summary.best
    ? `<p class="sm-best">Best earlier pass: ${summary.best.confirmed} of ${summary.best.steps} confirmed.</p>`
    : '';
  const sizes = `--fs:${plan.size}px;--cells:${plan.columns};--cap:${plan.caption}px`;
  return (
    `<div class="tally${plan.stacked ? ' tight' : ''}" style="${sizes}">${tally}</div>` +
    `<div class="sm-side"><p class="sm-of">${esc(of)}</p>${wrong}${best}</div>`
  );
}

const MARK_NAMES = { ...STATUS_ICON };

// One mark of the marked part: a drawing of 24 units square whose middle stands at `at` percent of the bar.
function markSvg(mark, size, y) {
  const name = MARK_NAMES[mark.status];
  const data = `data-step="${mark.step}" data-status="${esc(mark.status)}" data-wrong="${mark.wrong}"`;
  const box = `x="${mark.at}%" y="${y - size / 2}" width="${size}" height="${size}" viewBox="12 0 24 24" overflow="visible"`;
  const drawn = name ? iconPaths(name) : '<circle class="o" cx="12" cy="12" r="5"/>';
  let out = `<svg class="mk ${esc(mark.status)}" ${data} ${box}>${drawn}</svg>`;
  const crosses = Math.min(3, mark.wrong);
  const small = Math.max(7, Math.min(size, 10));
  for (let i = 0; i < crosses; i++) {
    const top = y - size / 2 - 3 - (i + 1) * (small + 1);
    out +=
      `<svg class="wx" x="${mark.at}%" y="${top}" width="${small}" height="${small}" viewBox="12 0 24 24" overflow="visible">` +
      `${iconPaths('cross')}</svg>`;
  }
  return out;
}

// The paths of a shared mark, for drawing inside another svg.
function iconPaths(name) {
  const svg = iconSvg(name);
  return svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>'));
}

function partHtml(summary, chart, layout) {
  const plan = partPlan(summary, chart, summaryPlan(layout).part);
  const height = layout.page.low ? 50 : 58;
  const line = Math.round(height * 0.66);
  const barHtml = (bar, hard) => (
    `<button type="button" class="mp-bar${hard ? ' hard' : ''}" data-act="seek" data-step="${bar.step}" ` +
    `data-id="bar-${esc(bar.label)}" data-bar="${bar.bar}" style="flex:${bar.weight} 1 0" aria-label="${esc(barWords(bar))}. Go there.">` +
    `<svg class="mp-marks" width="100%" height="${height}" aria-hidden="true" focusable="false">` +
    `${bar.marks.map((mark) => markSvg(mark, bar.size, line)).join('')}</svg><span class="mp-no">${label(bar.label)}</span></button>`
  );
  const rows = plan.rows
    .map((row) => {
      const cells = row.cells
        .map((cell) => {
          if (cell.spot < 0) return cell.bars.map((bar) => barHtml(bar, false)).join('');
          const weight = cell.bars.reduce((sum, bar) => sum + bar.weight, 0);
          return (
            `<span class="mp-loop" data-spot="${cell.spot}" style="flex:${weight} 1 0">` +
            `${cell.bars.map((bar) => barHtml(bar, true)).join('')}<i class="mp-tag">${iconSvg('loop')}</i></span>`
          );
        })
        .join('');
      return `<div class="mp-row">${cells}${row.fill > 0 ? `<i class="mp-fill" style="flex:${row.fill} 1 0"></i>` : ''}</div>`;
    })
    .join('');
  const seen = new Set();
  let wrong = false;
  for (const bar of summary.bars) {
    for (const mark of bar.steps) {
      seen.add(mark.status);
      if (mark.wrong) wrong = true;
    }
  }
  const looped = plan.rows.some((row) => row.cells.some((cell) => cell.spot >= 0));
  const legend =
    STATUS_ORDER.filter((status) => seen.has(status))
      .map((status) => `<span>${MARK_NAMES[status] ? iconSvg(MARK_NAMES[status]) : '<i class="none"></i>'}${STATUS_WORDS[status]}</span>`)
      .join('') +
    (wrong ? `<span class="w">${iconSvg('cross')}wrong key</span>` : '') +
    (looped ? `<span class="l">${iconSvg('loop')}hard spot</span>` : '');
  return (
    `<h2>${label('The part, marked')}</h2><div class="mp" style="--mp-h:${height}px">${rows}</div>` +
    `<p class="legend">${legend}</p><p class="sm-tap">Tap a bar to go there.</p>`
  );
}

function spotsHtml(summary, chart) {
  if (!summary.spots.length) return `<h2>${label('Hardest spots')}</h2><p class="sm-nospots">No bar stood out in this pass.</p>`;
  const items = summary.spots
    .map((spot, at) => {
      const steps = chart && chart.steps ? chart.steps : null;
      const first = steps && steps[spot.from] ? steps[spot.from].bar : spot.bar;
      const last = steps && steps[spot.to] ? steps[spot.to].bar : spot.bar;
      const no = (bar) => (bar === 0 ? 'P' : String(bar));
      const bars = first === last ? no(first) : `${no(first)}\u2013${no(last)}`;
      return (
        '<li><button type="button" class="btn spot" data-act="loop-spot" ' +
        `data-from="${spot.from}" data-to="${spot.to}" data-id="spot-${at}">` +
        `<span class="bn"><small><span class="vh">Loop </span>${first === last ? 'Bar' : 'Bars'}</small>${label(bars)}</span>` +
        `<span class="tx"><b class="names">${chordsHtml(spot.names)}</b><span class="d">${textHtml(spot.text)}</span></span>` +
        `${iconSvg('loop')}</button></li>`
      );
    })
    .join('');
  return `<h2>${label('Hardest spots')}</h2><ol class="spots">${items}</ol>`;
}

// ---------------------------------------------------------------- the part

/**
 * Makes the pages inside `root`. The contract is at the head of this file: what it is given, what it draws for
 * every screen, what it sends and what it never does.
 * @param {HTMLElement} root
 * @param {{ onAction: (action: object) => void }} hooks
 * @returns {{ update: (state: { model: object, layout: object, display: object | null, letters: object | null }) => void,
 *   heard: (event: { level: number, notes: Array<{ midi: number, strength: number }> }) => void, destroy: () => void }}
 */
export function createPages(root, { onAction }) {
  const doc = root.ownerDocument;
  const written = new WeakMap(); // element -> the markup it holds
  let page = '';
  let shownLayout = null;
  let slots = {};
  let partFor = null; // the summary, layout and chart the marked part was drawn for
  let live = null; // the sound check's lamps and ladder, for heard()
  let turned = false; // whether the sound check has moved on to its findings

  const send = (action) => onAction(action);

  // Writes a block again only when its markup changed. A control inside it that had the focus gets it back.
  function put(el, html) {
    if (!el || written.get(el) === html) return false;
    const active = doc.activeElement;
    const held = active && active !== el && el.contains(active) && active.dataset ? active.dataset.id || '' : '';
    el.innerHTML = html;
    written.set(el, html);
    if (held) {
      const again = [...el.querySelectorAll('[data-id]')].find((one) => one.dataset.id === held);
      if (again) again.focus({ preventScroll: true });
    }
    return true;
  }

  function build(next, layout) {
    page = next;
    shownLayout = layout;
    partFor = null;
    live = null;
    turned = false;
    const low = layout.page.low;
    const sums = summaryPlan(layout);
    const ways = waysPlan(layout);
    root.dataset.page = page;
    // What only one page sets does not stay behind for the next one.
    root.classList.remove('pg-short', 'pg-done');
    delete root.dataset.kind;
    root.classList.toggle('pg-low', low);
    root.classList.toggle('pg-cols2', layout.page.columns === 2);
    root.classList.toggle('pg-beside', ways.beside);
    root.classList.toggle('pg-narrow', layout.width < 600);
    // The element that scrolls can be reached with Tab, so that the arrow keys scroll it.
    const region = ` tabindex="0" role="region" aria-label="${PAGE_NAMES[page]}"`;
    const waysStyle = ` style="--ways-lead:${ways.lead}px;--ways-gap:${ways.gap}px"`;
    const stepNo = (n) => `<span class="boxno">${label(String(n))}</span>`;
    const bodies = {
      start: `<div class="pg-in st"${waysStyle} data-slot="main"></div>`,
      soundcheck:
        // The state and the choice of microphone are written apart: a word from the microphone (starting, listening,
        // coming back) does not write the list of devices anew, which would close it under the finger.
        `<ol class="bill sc"><li class="sc-mic" data-block><div class="head"><h2>${stepNo(1)}${label('Microphone')}` +
        '<span class="sc-slot" data-slot="mic"></span></h2><span class="sc-slot" data-slot="pick"></span></div></li>' +
        `<li class="sc-keys" data-block><div class="head"><h2>${stepNo(2)}${label('Play these keys')}</h2>` +
        '<span class="lbl sc-count" data-slot="count"></span>' +
        '<p class="sc-note">One at a time, low to high. A lamp lights under each key the app hears.</p></div>' +
        // The level stands over the picture of the keyboard, as in the mock-up: what shows that the app hears anything
        // at all is the last thing to go under the footer of a small phone.
        `<div class="sc-grid${checkPlan(layout).split ? ' split' : ''}"><p class="txt sc-now" data-slot="now"></p>` +
        '<ul class="chips" data-slot="chips"></ul>' +
        `<div class="sc-level"><span class="sc-lvl">${label('Level')}<span class="lbl sc-word" data-slot="word"></span></span>` +
        `${ladderHtml()}<span data-slot="zones" class="sc-zones"></span></div>` +
        '<div class="sc-pic" data-slot="picture"></div></div></li>' +
        `<li class="sc-found" data-block><div class="sc-report"><div class="head"><h2>${stepNo(3)}` +
        '<span class="lbl" data-slot="found-title"></span></h2></div><div data-slot="found"></div></div>' +
        // The promise the start page made is kept in view last: on a phone the keys to play need the room above.
        '<p class="sc-note">The sound is analysed on this device. Nothing is recorded and nothing is sent anywhere.</p></li></ol>',
      trouble: `<div class="pg-in tr"${waysStyle} data-slot="main"></div>`,
      summary:
        `<div class="pg-in sm" style="--sm-gap:${sums.gap}px;--sm-side:${sums.side}px;--sm-part:${sums.part}px">` +
        '<section class="sm-counts" data-slot="counts" data-block></section>' +
        '<section class="sm-part" data-slot="part" data-block></section>' +
        '<section class="sm-spots" data-slot="spots" data-block></section></div>',
      failed: '<div class="pg-in fd" data-slot="main"></div>',
      loading: '<div class="pg-in ld"><p class="txt">Loading the song.</p></div>',
    };
    root.innerHTML =
      `<div class="pg"><div class="pg-main"${low ? region : ''}><header class="pg-band" data-slot="band"></header>` +
      `<div class="pg-body"${low ? '' : region}>${bodies[page]}</div></div><footer class="pg-foot" data-slot="foot"></footer></div>`;
    slots = {};
    for (const el of root.querySelectorAll('[data-slot]')) slots[el.dataset.slot] = el;
  }

  // ---- the pages

  function drawStart(model, layout) {
    const plan = startPlan(model);
    put(slots.band, bandHtml({ title: 'Piano practice', menu: true }, layout));
    put(slots.main, startBody(model, plan, layout));
    root.classList.toggle('pg-short', plan.returning);
    const main = {
      act: 'start', id: 'main', cls: 'brass main-way', data: ` data-input="${plan.main}"`, main: true,
      forms: forms(MAIN_FORMS[plan.main], WAYS[plan.main].icon),
    };
    put(slots.foot, footHtml([main], layout));
  }

  function collectLive() {
    const lamps = new Map();
    for (const el of root.querySelectorAll('[data-lamp]')) {
      const key = el.dataset.lamp;
      if (!lamps.has(key)) lamps.set(key, []);
      lamps.get(key).push(el);
    }
    // A part of the page may be written anew while a key still sounds (the app was not sure: one more try). What
    // is lit is read from what stands, so that the next sound puts out what it should; a lamp that was written
    // anew takes the state of its fellow.
    const lit = new Set();
    for (const [key, els] of lamps) {
      if (!els.some((el) => el.classList.contains('on'))) continue;
      lit.add(key);
      for (const el of els) el.classList.add('on');
    }
    const steps = [...root.querySelectorAll('.ladder i')];
    const kb = root.querySelector('.kb');
    live = {
      lamps,
      lit,
      steps,
      level: steps.filter((el) => el.classList.contains('on')).length,
      low: kb ? Number(kb.dataset.low) : 0,
      high: kb ? Number(kb.dataset.high) : 127,
    };
  }

  // The check is over: the page moves no farther than it takes to see the findings whole, so that how the keys went
  // stays in view above them as far as it can, or to their heading where they are longer than the window. The check
  // begins again: back to the top. How it moves is for the style sheet to say, which knows whether motion is wanted.
  function turn(over) {
    turned = over;
    if (over) root.querySelector('.sc-report').scrollIntoView({ block: 'nearest' });
    else root.querySelector(shownLayout.page.low ? '.pg-main' : '.pg-body').scrollTop = 0;
  }

  function drawCheck(model, layout, display) {
    const check = model.soundcheck;
    const flats = display ? display.flats !== false : true;
    const names = (midi) => (display && display.names && display.names[midi]) || noteName(midi, { flats, octave: false });
    const heard = check.keys.filter((key) => key.state === 'done').length;
    const count = `${heard} of ${check.keys.length} heard`;
    const band = { title: 'Sound check', sub: count };
    put(slots.band, bandHtml(band, layout));
    put(slots.mic, micStateHtml(model));
    put(slots.pick, micPickHtml(model));
    // The count stands in the band where the band has room for it, and beside the step's heading where not.
    put(slots.count, bandPlan(band, layout).sub ? '' : textHtml(count));
    put(slots.now, nowHtml(check, names));
    let redrawn = put(slots.chips, chipsHtml(check, names));
    redrawn = put(slots.picture, pictureHtml(check, checkWindow(check.keys, checkPlan(layout).picture))) || redrawn;
    put(slots.word, textHtml(LEVEL_WORDS[check.level] || LEVEL_WORDS.none));
    put(slots.zones, zonesHtml(check));
    put(slots['found-title'], textHtml(check.finished ? 'Your piano' : 'Your piano, so far'));
    put(slots.found, findingsHtml(check));
    root.classList.toggle('pg-done', Boolean(check.finished));
    const buttons = check.finished
      ? [
        { act: 'soundcheck-again', id: 'again', cls: 'quiet', say: 'Check again', forms: forms(['Check again', 'Again'], 'again', true) },
        { act: 'soundcheck-done', id: 'main', cls: 'brass', after: true, forms: forms(['Start playing', 'Start'], 'next'), main: true },
      ]
      : [{ act: 'soundcheck-skip', id: 'main', cls: 'skip', forms: [{ text: 'Skip the check' }, { text: 'Skip' }], main: true }];
    put(slots.foot, footHtml(buttons, layout));
    if (redrawn || !live) collectLive();
    if (turned !== Boolean(check.finished)) turn(!turned);
  }

  function drawTrouble(model, layout) {
    const trouble = model.trouble;
    const heading = troubleHeading(trouble.code);
    put(slots.band, bandHtml({ title: heading.title, icon: heading.icon }, layout));
    put(slots.main, troubleBody(trouble, heading, layout));
    if (root.dataset.kind !== heading.kind) root.dataset.kind = heading.kind;
    const mark = heading.kind === 'midi' ? 'midi' : 'mic';
    const retry = { act: 'retry', id: 'main', cls: 'main', forms: forms(['Try again'], mark), main: true };
    put(slots.foot, footHtml(trouble.canRetry ? [retry] : [], layout));
  }

  function drawSummary(model, layout) {
    const summary = model.summary;
    put(slots.band, bandHtml({ title: summary.title || 'Summary', sub: plural(summary.steps, 'step', 'steps'), menu: true }, layout));
    // The summary is a new object for every pass: what was drawn for this one (and this chart) stands.
    const chart = model.chart || null;
    if (!partFor || partFor.summary !== summary || partFor.layout !== layout || partFor.chart !== chart) {
      partFor = { summary, layout, chart };
      put(slots.counts, countsHtml(summary, !['midi', 'keys'].includes(model.input.source), layout));
      put(slots.part, partHtml(summary, chart, layout));
      put(slots.spots, spotsHtml(summary, chart));
    }
    // With a part to go on to, Again stands aside (and may shrink to its mark); without one it is the main button.
    const onward = Boolean(summary.next);
    const again = {
      act: 'again', id: 'again', cls: onward ? '' : 'main', say: 'Again', forms: forms(['Again'], 'again', onward), main: !onward,
    };
    const nextForms = onward ? forms([`Next: ${summary.next.name}`, summary.next.name, 'Next'], 'next') : [];
    const next = onward ? [{ act: 'next', id: 'main', cls: 'main', after: true, forms: nextForms, main: true }] : [];
    put(slots.foot, footHtml([again, ...next], layout));
  }

  function drawFailed(model, layout) {
    const failed = model.failed;
    put(slots.band, bandHtml({ title: 'Piano practice' }, layout));
    const hint = failed.hint ? `<p class="fd-hint">${textHtml(failed.hint)}</p>` : '';
    put(slots.main, `<p class="txt fd-what">${textHtml(failed.message || 'The song could not be loaded.')}</p>${hint}`);
    put(slots.foot, footHtml([{ act: 'retry', id: 'main', cls: 'main', forms: forms(['Try again'], 'again'), main: true }], layout));
  }

  function drawLoading(model, layout) {
    put(slots.band, bandHtml({ title: 'Piano practice' }, layout));
    put(slots.foot, '');
  }

  const draw = {
    start: drawStart, soundcheck: drawCheck, trouble: drawTrouble, summary: drawSummary, failed: drawFailed, loading: drawLoading,
  };

  // ---- what the person does

  function onClick(event) {
    const target = event.target;
    const el = target && target.closest ? target.closest('[data-act]') : null;
    if (!el || !root.contains(el) || el.tagName === 'SELECT' || el.getAttribute('aria-disabled') === 'true') return;
    const data = el.dataset;
    if (data.act === 'start') send({ type: 'start', input: data.input });
    else if (data.act === 'menu') send({ type: 'menu', open: true });
    else if (data.act === 'seek') send({ type: 'seek', step: Number(data.step) });
    else if (data.act === 'loop-spot') send({ type: 'loop-spot', from: Number(data.from), to: Number(data.to) });
    else send({ type: data.act });
  }

  function onChange(event) {
    const el = event.target;
    if (el && el.tagName === 'SELECT' && el.dataset.act === 'pick-mic') send({ type: 'pick-mic', id: el.value });
  }

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);

  return {
    update({ model, layout, display }) {
      const next = pageOf(model);
      if (next !== page || layout !== shownLayout) build(next, layout);
      draw[page](model, layout, display);
    },
    heard(event) {
      if (page !== 'soundcheck' || !live || !event) return;
      const level = ladderLit(event.level);
      if (level !== live.level) {
        const from = Math.min(level, live.level);
        const to = Math.max(level, live.level);
        for (let i = from; i < to && i < live.steps.length; i++) live.steps[i].classList.toggle('on', i < level);
        live.level = level;
      }
      const now = new Set();
      for (const note of event.notes || []) {
        if (!note || !Number.isFinite(note.midi)) continue;
        const midi = Math.round(note.midi);
        now.add(String(midi));
        if (midi < live.low) now.add('below');
        if (midi > live.high) now.add('above');
      }
      for (const key of live.lit) {
        if (now.has(key)) continue;
        for (const el of live.lamps.get(key) || []) el.classList.remove('on');
        live.lit.delete(key);
      }
      for (const key of now) {
        if (live.lit.has(key) || !live.lamps.has(key)) continue;
        for (const el of live.lamps.get(key)) el.classList.add('on');
        live.lit.add(key);
      }
    },
    destroy() {
      root.removeEventListener('click', onClick);
      root.removeEventListener('change', onChange);
      root.replaceChildren();
      root.classList.remove('pg-low', 'pg-cols2', 'pg-beside', 'pg-narrow', 'pg-short', 'pg-done');
      delete root.dataset.page;
      delete root.dataset.kind;
      page = '';
      shownLayout = null;
      slots = {};
      live = null;
      partFor = null;
    },
  };
}

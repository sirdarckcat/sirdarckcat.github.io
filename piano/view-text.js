/**
 * view-text.js: what the pages (view-pages.js), the menu (view-menu.js) and the songs (view-songs.js) share: what all do to a
 * text before they show it, the choice of what the notes are called, which stands on the start page, in the sound check and in
 * the menu, that of how the part is shown, which stands on the start page and in the menu, the opening of MIDI files, which
 * stands on the first page and among the songs, what the two sheets are made of, and the switch, which stands in the menu and in
 * the sound check. No function keeps anything.
 */

import { nameIn, NOTE_NAMES, noteName } from './theory.js';
import { iconSvg, keptHtml, nameSvg, nameWidth, sentenceHtml, textHtml } from './view-glyphs.js';

export { keptHtml, sentenceHtml };

/**
 * A text for innerHTML, also inside an attribute in double quotes.
 * @param {unknown} text
 * @returns {string}
 */
export const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * The first sentence of a text and what follows it, so that a finding or an error can be set with its news in bold.
 * @param {string} text
 * @returns {[string, string]} the first sentence with its full stop, and the rest ('' when there is none)
 */
export function leadOf(text) {
  const whole = String(text || '').trim();
  const end = whole.search(/[.?]\s/);
  return end < 0 ? [whole, ''] : [whole.slice(0, end + 1), whole.slice(end + 1).trim()];
}

const MIDDLE_C = 60;
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth'];

/**
 * Where a key is, counted from middle C, for someone looking for it on a piano.
 * @param {number} midi
 * @param {string} name  what the key is called ('Bb', 'F#' or 'B♭'; 'Sib')
 * @param {'letters' | 'solfege'} [names='letters']  what the notes are called (`settings.names`), middle C among them
 * @returns {string} 'middle C' · 'the first B♭ below middle C' (the nearest one) · 'the second Re♭ above middle Do'
 */
export function whereIsKey(midi, name, names = 'letters') {
  const key = Math.round(midi);
  const middle = `middle ${nameIn('C', names)}`;
  if (key === MIDDLE_C) return middle;
  const octaves = Math.ceil(Math.abs(key - MIDDLE_C) / 12);
  const side = key > MIDDLE_C ? 'above' : 'below';
  return `the ${ORDINALS[Math.min(octaves, ORDINALS.length) - 1]} ${sentenceName(name)} ${side} ${middle}`;
}

/**
 * The name of a key, or a chord symbol, as a sentence writes it.
 * @param {string} name  'Bb', 'F#', 'Sib', 'Sibm' or 'B♭'
 * @returns {string} 'B♭', 'F♯', 'Si♭', 'Si♭m'
 */
export function sentenceName(name) {
  return String(name).replace('b', '\u266d').replace('#', '\u266f');
}

/**
 * One of a few values of a setting that stand side by side: a button, pressed when its value is the one in force. Whoever
 * takes its click sends what its data say: `{ type: 'set', key, value }`.
 * @param {string} key  of the setting
 * @param {string} value
 * @param {boolean} on  whether it is the one in force
 * @param {string} inner  markup of what stands on it
 * @param {{ say?: string, cannot?: boolean, kept?: boolean }} [more]  `say`: its name for a screen reader, where what stands
 *   on it is not enough; `cannot`: it cannot be chosen now; `kept`: it holds names, which no browser is to translate
 * @returns {string} markup
 */
export function segment(key, value, on, inner, { say = '', cannot = false, kept = false } = {}) {
  return (
    `<button type="button" class="btn pick" data-id="${key}-${value}" data-set="${key}" data-value="${value}" ` +
    `aria-pressed="${on}"${cannot ? ' aria-disabled="true"' : ''}${kept ? ' translate="no"' : ''}` +
    `${say ? ` aria-label="${esc(say)}"` : ''}>${inner}</button>`
  );
}

/** What the choice of namesHtml is called where it stands beside it, and for a screen reader everywhere. */
export const NAMES_TITLE = 'Note names';

const FIRST_NOTES = [60, 62, 64];

/**
 * The choice of what the notes are called: a group with a button for each way to call them (theory.js NOTE_NAMES). Each
 * shows its first three names, drawn as the flags and the part draw them: what is chosen is what will be read.
 * @param {'letters' | 'solfege'} names  the one in force (`settings.names`)
 * @param {string} cls  the class of the group
 * @returns {string} markup
 */
export function namesHtml(names, cls) {
  const picks = NOTE_NAMES.map((value) => {
    const first = FIRST_NOTES.map((midi) => noteName(midi, { names: value, octave: false }));
    const drawn = first.map((name) => nameSvg(name, { label: null })).join('');
    return segment('names', value, value === names, `<span class="ns">${drawn}</span>`, { say: first.join(' '), kept: true });
  });
  return `<div class="${cls}" role="group" aria-label="${NAMES_TITLE}">${picks.join('')}</div>`;
}

const NAMES_GAP = 0.3; // em between two of the names on a button, as view-pages.css sets it

/**
 * How wide the names on the buttons of namesHtml are, all together with the gaps between those on one button.
 * @param {ReadonlyArray<'letters' | 'solfege'>} [of]  the buttons meant; every one if absent
 * @returns {number} em of the size they are drawn at
 */
export function namesEm(of = NOTE_NAMES) {
  const all = of.flatMap((names) => FIRST_NOTES.map((midi) => noteName(midi, { names, octave: false })));
  return all.reduce((sum, name) => sum + nameWidth(name), 0) + of.length * (FIRST_NOTES.length - 1) * NAMES_GAP;
}

/** What the choice of scoreHtml is called where it stands beside it, and for a screen reader everywhere. */
export const SCORE_TITLE = 'Show';

/**
 * The words on its buttons, by the value of `settings.score` each stands for.
 * @type {Readonly<Record<'names' | 'staff', string>>}
 */
export const SCORE_WORDS = Object.freeze({ names: 'Note names', staff: 'Sheet music' });

/** What stands under it where sheet music has been chosen and could not be fetched (score-load.js), */
export const SCORE_LOST = 'Sheet music could not be loaded. Check the connection, then tap it again, or reload the page.';
/** where the window has no room for one bar of the song, but would have it with its longer side across, */
export const SCORE_TURN = 'This song needs more width for sheet music. Turn the phone on its side.';
/** where it would not have it so either, */
export const SCORE_FULL = 'This song has too many notes to fit here as sheet music.';
/** and where the song cannot be written down. */
export const SCORE_NEVER = 'This song cannot be shown as sheet music.';

// A clef and a note on their five lines, 20 units to a space: whoever reads music knows it without the words beside it.
// Drawn for this one place, because the shapes of the sheet itself (music-glyphs.js) are not there yet when the page opens.
const STAFF = [
  'M0 -2h124v4H0zM0 18h124v4H0zM0 38h124v4H0zM0 58h124v4H0zM0 78h124v4H0z',
  'M45 71l-2-1-3-1-2-1-1-2-1-3 0-3 0-3 2-4 2-3 2-2 2-1 3-1 2 1 4 2 2 3 1 2 1 4 0 3-1 4-2 5-2 4-3 2-4 2-4 0-5-1-5-3-3-3-3' +
    '-4-2-4 0-5-1-5 1-5 2-5 3-6 5-6 5-6 5-6 5-5 5-6 3-6 2-6 1-6-2-6-2-6-3-4-4 0-4 2-2 3-3 5-2 6-1 6 0 6 1 5 1 7 1 9 2 11 2' +
    ' 10 1 11 2 11 1 10 2 9 1 7 1 5-1 5-1 3-2 2-3 1-4 1-3-1-1-1-2-3-1-2-3 2 1 2 2 3 3 3 4 0 5 0 4-2 3-3 2-4 1-6 0-6-2-7-1-8' +
    '-2-10-1-11-2-11-2-11-1-10-1-9-1-7 0-6 0-5 1-5 1-5 2-4 1-3 2-1 1 2 1 5 0 5-1 4-2 5-2 4-4 5-5 5-6 6-5 6-5 7-5 6-2 7-2 7' +
    ' 0 7 2 7 3 6 5 6 6 3 6 2 6 0 6 0 5-1 5-3 5-5 3-5 2-6 0-6-1-6-3-5-5-3-5-3-5-1-5 1-4 2-4 3-3 5-2 5-1 5 1 5 3 4 3 3 3 2 4' +
    ' 0 3 0zM28 100a7 7 0 1 0 14 0a7 7 0 1 0-14 0z',
  'M89 46c-3-5 0-12 7-16 7-4 15-3 18 2s0 12-7 16c-7 4-15 3-18-2zM111 37v-62h4.5v62z',
];
const STAFF_MARK =
  '<svg class="clef" viewBox="0 -30 124 144" aria-hidden="true" focusable="false">' +
  `${STAFF.map((d) => `<path d="${d}"/>`).join('')}</svg>`;

/**
 * The width of the drawn clef and note in heights of theirs.
 * @type {number}
 */
export const STAFF_SHAPE = 124 / 144;

/**
 * The words of a text on two lines about as long. A single word has a line of its own, and there is no other.
 * @param {string} text  one word, or an even number of them
 * @returns {string[]} 'Note' and 'names'
 */
export function inTwo(text) {
  const words = text.split(' ');
  const half = words.length >> 1;
  return half ? [words.slice(0, half).join(' '), words.slice(half).join(' ')] : [text];
}

/**
 * The choice of how the part is shown: a group with a button for the names of the notes and one for sheet music, which has a
 * clef and a note on it.
 * @param {'names' | 'staff'} score  the one in force (`settings.score`)
 * @param {string} cls  the class of the group
 * @param {1 | 2} [lines=1]  on how many lines the words of a button stand
 * @returns {string} markup
 */
export function scoreHtml(score, cls, lines = 1) {
  const picks = Object.entries(SCORE_WORDS).map(([value, words]) => {
    const said = `<span class="wd">${lines === 2 ? inTwo(words).join(' <br>') : words}</span>`;
    return segment('score', value, value === score, value === 'staff' ? STAFF_MARK + said : said);
  });
  return `<div class="${cls}" role="group" aria-label="${SCORE_TITLE}">${picks.join('')}</div>`;
}

/**
 * A label: the condensed bold capitals of style.css `.lbl`.
 * @param {string} text
 * @param {string} [cls]  more classes for it
 * @param {number} [size]  px of its type, where that is not what it stands in says
 * @returns {string} markup
 */
export const lab = (text, cls = '', size = 0) => (
  `<span class="lbl${cls ? ` ${cls}` : ''}"${size ? ` style="--fs:${size}px"` : ''}>${textHtml(text)}</span>`
);

/**
 * A row of a sheet that is a button: its name, a line under it, and something at its end.
 * @param {{ id: string, attrs: string, title: string, sub?: string, tail?: string }} one  `id`: what the control is found by
 *   (`data-id`); `attrs`: its other attributes, with what a click on it means; `title`, `sub`, `tail`: markup
 * @returns {string} markup
 */
export function row({ id, attrs, title, sub = '', tail = '' }) {
  return (
    `<button type="button" class="btn mn-row" data-id="${esc(id)}" ${attrs}>` +
    `<span class="mn-t"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</span>${tail}</button>`
  );
}

/**
 * A switch: a row with its state at the end, as the word On or Off. A click on it means the other one.
 * @param {string} key  the setting it turns; the control is found by `sw-` and this
 * @param {boolean} on
 * @param {string} title  text
 * @param {string} sub  the line under it, markup
 * @param {boolean} [cannot=false]  it cannot be turned now: `sub` says why
 * @returns {string} markup
 */
export function toggle(key, on, title, sub, cannot = false) {
  return row({
    id: `sw-${key}`,
    attrs: `role="switch" aria-checked="${on}" data-set="${key}" data-value="${!on}"${cannot ? ' aria-disabled="true"' : ''}`,
    title: esc(title),
    sub,
    tail: `<span class="mn-state">${lab(on ? 'On' : 'Off')}</span>`,
  });
}

/**
 * The field MIDI files are chosen in, for a label that shows where it is: it is not seen itself. It offers the files that end as
 * MIDI files do, also those with words (.kar) and those wrapped in a RIFF file (.rmi): a browser may hide every other file.
 * @param {string} id  what the control is found by (`data-id`)
 * @returns {string} markup
 */
export const fileHtml = (id) => `<input type="file" class="vh" multiple accept=".mid,.midi,.kar,.rmi" data-id="${id}">`;

/**
 * The files that have been chosen in it. It forgets them, so that choosing the same one again is a change again.
 * @param {HTMLInputElement} field
 * @returns {File[]}
 */
export function filesOf(field) {
  const files = [...field.files];
  field.value = '';
  return files;
}

/**
 * What came of the files chosen last: how many came in, and which could not be used and why.
 * @param {string} said
 * @param {string} error
 * @returns {string} markup; '' where there is nothing to say
 */
export function cameHtml(said, error) {
  const [lead, rest] = leadOf(error);
  return (
    `${said ? `<p class="mn-came">${iconSvg('tick')}<span>${textHtml(said)}</span></p>` : ''}` +
    `${error ? `<p class="mn-err">${iconSvg('cross')}<span><b>${textHtml(lead)}</b> ${textHtml(rest)}</span></p>` : ''}`
  );
}

/**
 * A sheet that opens over a screen: a band with its name and the ways out of it, what scrolls under that, and the place of a
 * passing notice of the app, which the sheet would hide. That is announced politely, and its place is there before it is. Close is
 * where someone starts who has opened the sheet from the keyboard.
 * @param {string} name
 * @param {string} body  markup of what scrolls
 * @param {boolean} [toMenu=false]  whether a way back to the menu stands before Close
 * @returns {string} markup
 */
export function sheetHtml(name, body, toMenu = false) {
  const menu =
    `<button type="button" class="btn mn-way" data-act="menu" data-id="menu" aria-label="Menu">${iconSvg('menu')}${lab('Menu')}</button>`;
  const close =
    '<button type="button" class="btn mn-close" data-act="close" data-id="close" aria-label="Close" data-focus-first>' +
    `${iconSvg('close')}${lab('Close')}</button>`;
  return (
    `<div class="mn"><header class="mn-band"><h2 class="mn-title">${lab(name)}</h2>${toMenu ? menu : ''}${close}</header>` +
    `<div class="mn-body">${body}</div><div role="status"><p class="mn-notice" data-slot="notice"></p></div></div>`
  );
}

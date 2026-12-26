/**
 * view-text.js: what the pages (view-pages.js) and the menu (view-menu.js) share: what both do to a text before they show
 * it, and the choice of what the notes are called, which stands on the start page, in the sound check and in the menu.
 * Pure functions.
 */

import { nameIn, NOTE_NAMES, noteName } from './theory.js';
import { keptHtml, nameSvg, nameWidth, sentenceHtml, textHtml } from './view-glyphs.js';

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
 * @returns {number} em of the size they are drawn at
 */
export function namesEm() {
  const all = NOTE_NAMES.flatMap((names) => FIRST_NOTES.map((midi) => noteName(midi, { names, octave: false })));
  return all.reduce((sum, name) => sum + nameWidth(name), 0) + NOTE_NAMES.length * (FIRST_NOTES.length - 1) * NAMES_GAP;
}

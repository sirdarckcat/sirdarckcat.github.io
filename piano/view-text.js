/**
 * view-text.js: what the pages (view-pages.js) and the menu (view-menu.js) both do to a text before they show it.
 * Pure functions.
 */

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
 * @param {string} name  what the key is called ('Bb', 'F#' or 'B♭')
 * @returns {string} 'middle C' · 'the first B♭ below middle C' (the nearest one) · 'the second D♭ above middle C'
 */
export function whereIsKey(midi, name) {
  const key = Math.round(midi);
  if (key === MIDDLE_C) return 'middle C';
  const octaves = Math.ceil(Math.abs(key - MIDDLE_C) / 12);
  const side = key > MIDDLE_C ? 'above' : 'below';
  return `the ${ORDINALS[Math.min(octaves, ORDINALS.length) - 1]} ${sentenceName(name)} ${side} middle C`;
}

/**
 * The name of a key as a sentence writes it.
 * @param {string} name  'Bb', 'F#' or 'B♭'
 * @returns {string} 'B♭', 'F♯'
 */
export function sentenceName(name) {
  return String(name).replace('b', '\u266d').replace('#', '\u266f');
}

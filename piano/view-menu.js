/**
 * view-menu.js: THE MENU. The sheet that opens over any screen: the song map, the settings, the songs and the
 * import of a MIDI file.
 *
 * ---------------------------------------------------------------------------------------------------- contract
 *
 * export function createMenu(root, { onAction }) -> { update(state), destroy() }
 *
 * WHAT IT IS GIVEN
 * - `root`: an empty element the view owns, class `part part-menu view-menu-sheet`, already placed and sized at
 *   `layout.menu` (the whole view under 720 px of width, a sheet of 420 to 560 px at the right otherwise;
 *   position absolute, overflow hidden: the menu scrolls inside an element of its own). The view has made it
 *   a dialog (`role="dialog"`, `aria-modal="true"`, `aria-label="Menu"`, `tabindex="-1"`) and owns everything
 *   that makes it modal: it shows and hides the sheet and the scrim behind it, makes the rest of the page inert,
 *   moves focus into the sheet when it opens (to the element marked `data-focus-first` when the menu was opened
 *   from the keyboard, to the sheet itself after a tap, so that a key pressed next presses nothing),
 *   keeps Tab and Shift+Tab inside it, closes it on Escape and on a tap on the scrim (by sending the action),
 *   and gives focus back to what had it when the menu closes. The part does none of that. It owns the children
 *   of root and may toggle classes and data- attributes on it; it never sets root's inline style.
 * - `onAction(action)`: the only way anything leaves the part.
 *     `{ type: 'menu', open: false }`                       its own Close button (mark it `data-focus-first`)
 *     `{ type: 'set', key, value }`                         a setting: `key` a key of Settings, `value` of its kind
 *         mode 'follow' | 'along' | 'listen' · hands 'both' | 'right' | 'left' · input 'mic' | 'midi' | 'keys'
 *         tempo 0.4 to 1 in steps of 0.05 · transpose -12 to 12 · autoAdvance 0 to 10 (0: never by itself)
 *         through, loop, octaves, accompany, headphones, clicks, keySounds: true | false
 *         theme 'auto' | 'light' | 'dark'
 *     `{ type: 'section', index }`, `{ type: 'seek', step }`   the song map
 *     `{ type: 'import', file }`                            a File from an <input type="file" accept=".mid,.midi">
 *     `{ type: 'song', id }`, `{ type: 'forget-song', id }`     the songs
 *     `{ type: 'soundcheck-again' }`                        run the sound check (only with the microphone running)
 * - `update(state)` on every render while the menu is open (`model.menu` is not null); never while it is
 *   closed. When it opens, update is called before the sheet is seen. Synchronous. `state` is a new object:
 *     - `model`: the Model of ui-build.md 1.2. `model.menu`: { sections: [{ index, letter, name, from, to, bars
 *       ('1–9'), done (0..1), current }], importError (a sentence, or ''), importBusy, songs: [{ id, title,
 *       builtIn, current }], tuning (a sentence, or ''), version, storage (a sentence, or '') }.
 *       `model.settings` (every setting's value), `model.input` (source, status, midiAvailable: offer the MIDI
 *       keyboard only then; device; warnings), `model.song`, `model.screen` (the song map moves play only on
 *       'practice' and 'summary').
 *     - `layout`: the Layout (view-layout.js), THE SAME OBJECT until the window or the facts change:
 *       `layout.menu` (its rectangle), `layout.page` (`pad`, `head`, `band`, `button`, `text`, `low`), and
 *       `layout.type`. As custom properties: --page-pad, --page-head, --page-band, --page-button, --page-text,
 *       --label, --text, --small.
 *     - `display`: the Display (view-data.js) when there is a chart, else null.
 *     - `letters`: view-data.js letterKeys(shift) while the screen keys are the input, else null: say here how
 *       the letter rows of a computer keyboard play (the bottom letter row Z to / is ten white keys from
 *       `display.names[letters.byCode.get('KeyZ')]`, the row above it has the black keys; Q to P the ten white
 *       keys an octave higher, with the digits as black keys; "-" and "=" move both rows an octave).
 *
 * WHAT IT DRAWS
 * - A band with the heading and the Close button, always in sight; under it everything else, in one column
 *   that scrolls inside an element of its own.
 * - In the order of the piano stool: what to do (follow, play along, listen, each with a line that says what
 *   it is), hands, the song map (the lettered sections: boxed rehearsal letter, name, bars, how much of it has
 *   been confirmed as a filled share and a percentage, the current one marked by `aria-current`, a pointer and
 *   the words "you are here"; each a button that sends 'section'; side by side in a sheet of 520 px or more),
 *   what happens at the end of a section (loop, play on through the song), tempo, the input (with its state,
 *   its device, its warnings, and with the screen keys how the letter rows play), the listening options
 *   (other octaves, move on by itself after n unsure tries), the sound of the app (the other hand, the keys
 *   pressed, the count-in clicks, headphones), transpose, theme, the songs (with "Open a MIDI file", the state
 *   of an import and its error as a sentence beside it), the tuning the app measured and the sound check
 *   again, and the lines on privacy, storage and version.
 * - A choice is a button with `aria-pressed`, a switch a button with `role="switch"` and `aria-checked` and
 *   the word On or Off, a number two buttons round its value in words (stepValue). What cannot be used now
 *   (a limit of a number, the sound check without the microphone) is `aria-disabled`, still readable, and says
 *   why. Every control is 64 px high.
 * - The two settings ui.md also names, key labels and text size, have no key in Settings (ui-build.md 1.2), so
 *   the menu cannot offer them.
 *
 * WHAT IT NEVER DOES
 * - Reach outside root, listen on document or window (Escape and Tab are the view's), start timers (it has
 *   none), or move focus by itself: with one exception, a control that had focus and is replaced in a
 *   redraw gets it back. A block of the menu is written again only when its own content changed.
 * - Read a file, parse anything or store anything: it hands the File to the controller.
 * - Decide layout with media queries, or by reading the window.
 * - Import another part or view.js. It imports view-glyphs.js and theory.js.
 * - Announce anything (no aria-live), use an exclamation mark, or show a control that cannot be read.
 *
 * CSS: view-pages.css (shared with view-pages.js), every selector under `.part-menu`.
 *
 * @param {HTMLElement} root
 * @param {{ onAction: (action: object) => void }} hooks
 * @returns {{ update: (state: { model: object, layout: object, display: object | null, letters: object | null }) => void,
 *   destroy: () => void }}
 */

import { noteName } from './theory.js';
import { iconSvg, textHtml } from './view-glyphs.js';

// ---------------------------------------------------------------- pure: numbers and words

/**
 * The settings that are numbers, with their limits and the step of one press (ui-build.md 1.2).
 * @type {Readonly<Record<'tempo' | 'transpose' | 'autoAdvance', Readonly<{ min: number, max: number, step: number, start: number }>>>}
 */
export const STEPPERS = Object.freeze({
  tempo: Object.freeze({ min: 0.4, max: 1, step: 0.05, start: 1 }),
  transpose: Object.freeze({ min: -12, max: 12, step: 1, start: 0 }),
  autoAdvance: Object.freeze({ min: 0, max: 10, step: 1, start: 3 }),
});

/**
 * The value one press of a stepper leads to: a step down or up, on the grid of the setting, within its limits.
 * @param {'tempo' | 'transpose' | 'autoAdvance'} key
 * @param {number} value  the setting now; anything that is not a number counts as the setting's first value
 * @param {-1 | 1} direction
 * @returns {number} the same value when it already stands at that limit
 */
export function stepValue(key, value, direction) {
  const { min, max, step, start } = STEPPERS[key];
  const from = Number.isFinite(value) ? value : start;
  const next = Math.round((from + direction * step) / step) * step;
  return Math.min(max, Math.max(min, Math.round(next * 100) / 100));
}

/**
 * A tempo setting in words.
 * @param {number} tempo  0.4 to 1
 * @param {number} [bpm]  the song's tempo as written; 0 or nothing when it is not known
 * @returns {{ text: string, sub: string }} '70%' and '81 BPM' ('' without a tempo of the song)
 */
export function tempoWords(tempo, bpm = 0) {
  const share = Number.isFinite(tempo) ? tempo : 1;
  return { text: `${Math.round(share * 100)}%`, sub: bpm > 0 ? `${Math.round(bpm * share)} BPM` : '' };
}

/**
 * A transposition in words.
 * @param {number} semitones  -12 to 12
 * @returns {{ text: string, sub: string }} 'As written' and '' · 'Up 2' and 'semitones' · 'Down 1' and 'semitone'
 */
export function transposeWords(semitones) {
  const by = Number.isFinite(semitones) ? Math.round(semitones) : 0;
  if (by === 0) return { text: 'As written', sub: '' };
  return { text: `${by > 0 ? 'Up' : 'Down'} ${Math.abs(by)}`, sub: Math.abs(by) === 1 ? 'semitone' : 'semitones' };
}

/**
 * After how many unsure tries the app moves on by itself, in words.
 * @param {number} tries  0 to 10
 * @returns {string} 'Never' · 'After 1 try' · 'After 3 tries'
 */
export function advanceWords(tries) {
  const count = Number.isFinite(tries) ? Math.round(tries) : 0;
  if (count <= 0) return 'Never';
  return `After ${count} ${count === 1 ? 'try' : 'tries'}`;
}

const STATUS_WORDS = {
  off: 'Off', starting: 'Starting', listening: 'Listening', paused: 'Paused', recovering: 'Coming back', error: 'Not working',
};
const INPUT_ABOUT = {
  mic: 'It hears your piano. Nothing is recorded or sent anywhere.',
  midi: 'Plug it in. Every key is read exactly.',
  keys: 'Tap the keys on the screen, or play the letter rows of a computer keyboard.',
};

/**
 * The line under one of the inputs in the menu.
 * @param {'mic' | 'midi' | 'keys'} way  the input the line stands under
 * @param {object} input  `model.input`
 * @returns {string} for the input that is running its state and its device ('Listening · Built-in microphone'),
 *   for any other what it is
 */
export function inputWords(way, input) {
  if (!input || input.source !== way) return INPUT_ABOUT[way] || '';
  if (way === 'keys') return `On. ${INPUT_ABOUT.keys}`;
  const state = STATUS_WORDS[input.status] || STATUS_WORDS.off;
  return input.device ? `${state} \u00b7 ${input.device}` : state;
}

const OCTAVE_WORDS = ['', 'the', 'two octaves', 'three octaves', 'four octaves'];

/**
 * Where a key is, counted in octaves from middle C: for the key a letter row starts from.
 * @param {number} midi
 * @param {string} name  the key's name as it is written in a sentence ('C', 'B♭')
 * @returns {string} 'middle C' · 'the C below middle C' · 'the C two octaves above middle C'; a key that is not
 *   a whole number of octaves from middle C is named with its octave number, 'D3'
 */
export function fromMiddleC(midi, name) {
  const away = (Math.round(midi) - 60) / 12;
  if (away === 0) return 'middle C';
  const far = OCTAVE_WORDS[Math.abs(away)];
  if (!Number.isInteger(away) || far === undefined) return `${name}${noteName(Math.round(midi)).replace(/^[A-G][b#]?/, '')}`;
  const side = away > 0 ? 'above' : 'below';
  return Math.abs(away) === 1 ? `the ${name} ${side} middle C` : `the ${name} ${far} ${side} middle C`;
}

/**
 * How the letter rows of a computer keyboard play, for the place the rows stand at.
 * @param {{ byCode: Map<string, number> } | null} letters  view-data.js letterKeys(shift), or null
 * @param {{ names: string[] } | null} display  the Display: it spells the keys
 * @returns {string} '' without letters; otherwise three sentences that name the keys the two rows start from
 */
export function lettersWords(letters, display) {
  if (!letters || !letters.byCode) return '';
  const spell = (code) => {
    const midi = letters.byCode.get(code);
    if (!Number.isFinite(midi)) return '';
    const name = (display && display.names && display.names[midi]) || noteName(midi, { octave: false });
    return fromMiddleC(midi, name.replace('b', '\u266d').replace('#', '\u266f'));
  };
  const low = spell('KeyZ');
  const high = spell('KeyQ');
  return (
    `On a computer keyboard the bottom letter row, Z to /, plays ten white keys${low ? ` from ${low}` : ''}, ` +
    'and the row above it the black keys between them. ' +
    `The top letter row, Q to P, plays ten white keys${high ? ` from ${high}` : ' an octave higher'}, with the digits as its black keys. ` +
    'The keys - and = move both rows an octave down or up.'
  );
}

/**
 * Whether the sound check can be run from the menu now: only while the microphone is the running input and is
 * neither starting nor broken (the controller ignores the action otherwise).
 * @param {object} model  the Model: `chart` and `input` are read
 * @returns {boolean}
 */
export function canCheck(model) {
  const input = (model && model.input) || {};
  return Boolean(model && model.chart) && input.source === 'mic' && ['listening', 'paused', 'recovering'].includes(input.status);
}

/**
 * The first sentence of a text and what follows it, so that an error can be set with its news in bold.
 * @param {string} text
 * @returns {[string, string]} the first sentence with its full stop, and the rest ('' when there is none)
 */
export function leadOf(text) {
  const whole = String(text || '').trim();
  const end = whole.search(/[.?]\s/);
  return end < 0 ? [whole, ''] : [whole.slice(0, end + 1), whole.slice(end + 1).trim()];
}

// ---------------------------------------------------------------- markup

const BOOLEANS = new Set(['through', 'loop', 'octaves', 'accompany', 'headphones', 'clicks', 'keySounds']);

const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const lab = (text, cls = '') => `<span class="lbl${cls ? ` ${cls}` : ''}">${textHtml(text)}</span>`;
const head = (text) => `<h3 class="mn-h">${lab(text)}</h3>`;
const note = (text, cls = '') => (text ? `<p class="mn-note${cls ? ` ${cls}` : ''}">${textHtml(text)}</p>` : '');
const TICK = `<span class="mn-tick">${iconSvg('tick')}</span>`;
// The two marks of a stepper, drawn like the shared marks (24 units square, in the colour of the text).
const mark = (d) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
const MINUS = mark('M4 9.5h16v5H4z');
const PLUS = mark('M9.5 4h5v5.5H20v5h-5.5V20h-5v-5.5H4v-5h5.5z');

// A row that is a button: something before its lines, something after them. `more` is a third line, as markup.
function row({ id, attrs, title, sub = '', more = '', lead = '', tail = '', cls = '' }) {
  return (
    `<button type="button" class="btn mn-row${cls ? ` ${cls}` : ''}" data-id="${esc(id)}" ${attrs}>${lead}` +
    `<span class="mn-t"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}${more}</span>${tail}</button>`
  );
}

// One of several: the chosen one is pressed and carries the tick.
function choice(key, value, on, title, sub) {
  return row({
    id: `${key}-${value}`,
    attrs: `data-set="${key}" data-value="${value}" aria-pressed="${on}"`,
    title: esc(title),
    sub: textHtml(sub),
    lead: TICK,
  });
}

// One of several with a short name: side by side.
function segment(key, value, on, title, say) {
  const name = say ? ` aria-label="${esc(say)}"` : '';
  return (
    `<button type="button" class="btn mn-pick" data-id="${key}-${value}" data-set="${key}" data-value="${value}" ` +
    `aria-pressed="${on}"${name}>${TICK}${lab(title)}</button>`
  );
}

function toggle(key, on, title, sub) {
  return row({
    id: `sw-${key}`,
    attrs: `role="switch" aria-checked="${on}" data-set="${key}" data-value="${!on}"`,
    title: esc(title),
    sub: textHtml(sub),
    tail: `<span class="mn-state">${lab(on ? 'On' : 'Off')}</span>`,
    cls: 'mn-sw',
  });
}

function stepper(key, value, { name, text, sub = '', less, more }) {
  const down = stepValue(key, value, -1);
  const up = stepValue(key, value, 1);
  const now = Number.isFinite(value) ? value : STEPPERS[key].start;
  const side = (to, say, id, drawn) => (
    `<button type="button" class="btn mn-nudge" data-id="${key}-${id}" data-set="${key}" data-value="${to}" aria-label="${esc(say)}"` +
    `${to === now ? ' aria-disabled="true"' : ''}>${drawn}</button>`
  );
  return (
    `<div class="mn-step" role="group" aria-label="${esc(name)}">${side(down, less, 'less', MINUS)}` +
    `<span class="mn-val" data-value="${now}">${lab(text)}${sub ? `<span class="mn-sub">${esc(sub)}</span>` : ''}</span>` +
    `${side(up, more, 'more', PLUS)}</div>`
  );
}

// ---- the blocks, each from the state alone

const MODES = [
  ['follow', 'Follow', 'The song waits for you. It moves on when it hears the right keys.'],
  ['along', 'Play along', 'The song keeps time and you keep up with it.'],
  ['listen', 'Listen', 'The app plays the song and shows the keys.'],
];

function modeBlock({ model }) {
  const mode = model.settings.mode;
  const choices = MODES.map(([value, title, sub]) => choice('mode', value, mode === value, title, sub)).join('');
  return `${head('What to do')}<div class="mn-list" role="group" aria-label="What to do">${choices}</div>`;
}

function handsBlock({ model }) {
  const hands = model.settings.hands;
  return (
    `${head('Hands')}<div class="mn-seg" role="group" aria-label="Hands">` +
    `${segment('hands', 'both', hands === 'both', 'Both', 'Both hands')}` +
    `${segment('hands', 'right', hands === 'right', 'Right', 'Right hand')}` +
    `${segment('hands', 'left', hands === 'left', 'Left', 'Left hand')}</div>`
  );
}

function mapBlock({ model }) {
  const sections = model.menu.sections || [];
  if (!sections.length) return '';
  const how = model.screen === 'practice' || model.screen === 'summary' ? 'go there' : 'start from it';
  const rows = sections
    .map((section) => {
      const share = Math.round(Math.min(1, Math.max(0, Number(section.done) || 0)) * 100);
      return `<li>${row({
        id: `section-${section.index}`,
        attrs:
          `data-act="section" data-index="${Number(section.index)}" data-done="${share}"` +
          `${section.current ? ' aria-current="true"' : ''}`,
        title: textHtml(section.name),
        sub: `bars ${esc(section.bars)}${section.current ? ' \u00b7 <span class="nb">you are here</span>' : ''}`,
        more:
          `<span class="mn-done"><span class="mn-meter" aria-hidden="true"><i style="width:${share}%"></i></span>` +
          `<span class="mn-share">${share}%<span class="vh"> confirmed</span></span></span>`,
        lead: `<span class="mn-letter boxed">${lab(section.letter)}</span>`,
        tail: section.current ? iconSvg('tri') : '',
        cls: 'mn-section',
      })}</li>`;
    })
    .join('');
  const half = Math.ceil(sections.length / 2);
  return (
    `${head('Song map')}${note(`Tap a section to ${how}. The bar shows how much of it has been confirmed.`)}` +
    `<ol class="mn-map" style="--rows:${half}">${rows}</ol>`
  );
}

function runBlock({ model }) {
  const { loop, through } = model.settings;
  return (
    `${head('At the end of a section')}<div class="mn-list">` +
    `${toggle('loop', Boolean(loop), 'Loop', 'Go round the section again without stopping.')}` +
    `${toggle('through', Boolean(through), 'Play on through the song', 'Off: stop after each section and show how it went.')}</div>`
  );
}

function tempoBlock({ model }) {
  const { tempo, mode } = model.settings;
  const words = tempoWords(tempo, model.song ? model.song.bpm : 0);
  return (
    `${head('Tempo')}${stepper('tempo', tempo, { name: 'Tempo', text: words.text, sub: words.sub, less: 'Slower', more: 'Faster' })}` +
    `${note(mode === 'follow' ? 'Follow has no tempo: it waits for you. Play along and Listen use this one.' : '')}`
  );
}

function inputBlock({ model, display, letters }) {
  const input = model.input || {};
  const chosen = model.settings.input;
  const ways = [['mic', 'Microphone'], ...(input.midiAvailable ? [['midi', 'MIDI keyboard']] : []), ['keys', 'Screen keys']];
  const warnings = (input.warnings || [])
    .map((warning) => `<p class="mn-warn">${iconSvg('ring')}<span>${textHtml(warning.message)}</span></p>`)
    .join('');
  return (
    `${head('Input')}<div class="mn-list" role="group" aria-label="Input">` +
    `${ways.map(([way, title]) => choice('input', way, chosen === way, title, inputWords(way, input))).join('')}</div>` +
    `${input.midiAvailable ? '' : note('This browser has no MIDI here, so a MIDI keyboard is not offered.')}${warnings}` +
    `${note(lettersWords(letters, display), 'mn-letters')}`
  );
}

function listeningBlock({ model }) {
  const { octaves, autoAdvance } = model.settings;
  return (
    `${head('Listening')}<div class="mn-list">` +
    `${toggle('octaves', Boolean(octaves), 'Accept other octaves', 'The right note counts in any octave.')}</div>` +
    `<p class="mn-name">Move on by itself</p>` +
    `${stepper('autoAdvance', autoAdvance, {
      name: 'Move on by itself', text: advanceWords(autoAdvance), less: 'Fewer tries', more: 'More tries',
    })}` +
    `${note('When the app cannot be sure it heard the right keys, it moves on after this many tries and marks the step not confirmed.')}`
  );
}

function soundBlock({ model }) {
  const { accompany, keySounds, clicks, headphones } = model.settings;
  return (
    `${head('Sound of the app')}<div class="mn-list">` +
    `${toggle('accompany', Boolean(accompany), 'Play the other hand', 'In Play along the app plays the hand you leave out.')}` +
    `${toggle('keySounds', Boolean(keySounds), 'Sound the keys I press', 'With the screen keys or a MIDI keyboard.')}` +
    `${toggle('clicks', Boolean(clicks), 'Count-in clicks', 'Clicks count you in before Play along starts.')}` +
    `${toggle('headphones', Boolean(headphones), 'I am wearing headphones', 'Lets the app sound while the microphone listens.')}</div>` +
    `${note('While the microphone listens the app stays silent, apart from the count-in: it would hear itself. ' +
      'With headphones on it can sound.')}`
  );
}

function transposeBlock({ model }) {
  const by = model.settings.transpose;
  const words = transposeWords(by);
  return (
    `${head('Transpose')}${stepper('transpose', by, {
      name: 'Transpose', text: words.text, sub: words.sub, less: 'Down a semitone', more: 'Up a semitone',
    })}` +
    `${note(model.song && model.song.keyName ? `The song is written in ${model.song.keyName}.` : '')}`
  );
}

function themeBlock({ model }) {
  const theme = model.settings.theme;
  return (
    `${head('Theme')}<div class="mn-seg" role="group" aria-label="Theme">` +
    `${segment('theme', 'auto', theme === 'auto', 'Auto', 'Auto: as the device')}` +
    `${segment('theme', 'light', theme === 'light', 'Light', '')}${segment('theme', 'dark', theme === 'dark', 'Dark', '')}</div>`
  );
}

function songsBlock({ model }) {
  const menu = model.menu;
  const songs = (menu.songs || [])
    .map((song, at) => {
      const pick = row({
        id: `song-${at}`,
        attrs: `data-act="song" data-song="${esc(song.id)}"${song.current ? ' aria-current="true"' : ''}`,
        title: textHtml(song.title),
        sub: `${song.builtIn ? 'Comes with the app' : 'Opened from a file'}${song.current ? ' \u00b7 on the stand now' : ''}`,
        lead: TICK,
        cls: 'mn-song',
      });
      const forget = song.builtIn
        ? ''
        : `<button type="button" class="btn mn-forget" data-id="forget-${at}" data-act="forget-song" data-song="${esc(song.id)}" ` +
          `aria-label="Forget ${esc(song.title)}">${iconSvg('cross')}${lab('Forget')}</button>`;
      return `<li${forget ? ' class="two"' : ''}>${pick}${forget}</li>`;
    })
    .join('');
  const busy = Boolean(menu.importBusy);
  const [lead, rest] = leadOf(menu.importError);
  const said = busy
    ? `<p class="mn-busy" id="mn-import-said">${iconSvg('ring')}<span>Reading the file.</span></p>`
    : menu.importError
      ? `<p class="mn-err" id="mn-import-said">${iconSvg('cross')}<span><b>${textHtml(lead)}</b>${rest ? ` ${textHtml(rest)}` : ''}</span></p>`
      : '';
  return (
    `${head('Songs')}<ul class="mn-songs">${songs}</ul>` +
    `<label class="btn mn-row mn-file${busy ? ' busy' : ''}"><span class="mn-t"><b>Open a MIDI file</b>` +
    `<span>A .mid or .midi file from this device. It is read here and sent nowhere.</span></span>${iconSvg('next')}` +
    `<input type="file" class="vh" accept=".mid,.midi" data-id="file"${busy ? ' disabled' : ''}` +
    `${said ? ' aria-describedby="mn-import-said"' : ''}></label>${said}`
  );
}

function pianoBlock({ model }) {
  const can = canCheck(model);
  return (
    `${head('Your piano')}${note(model.menu.tuning || 'The tuning has not been measured yet. The sound check measures it.', 'mn-tuning')}` +
    `<div class="mn-list">${row({
      id: 'check',
      attrs: `data-act="soundcheck-again"${can ? '' : ' aria-disabled="true"'}`,
      title: 'Run the sound check',
      sub: can ? 'A few keys, to hear how your piano comes through.' : 'It needs the microphone: turn it on first.',
      tail: iconSvg('mic'),
    })}</div>`
  );
}

function aboutBlock({ model }) {
  const menu = model.menu;
  return (
    `${head('Privacy')}${note('Your playing is analysed on this device. Nothing is recorded and nothing is sent anywhere.')}` +
    `${note(menu.storage || '', 'mn-storage')}${note(menu.version ? `Version ${menu.version}` : '', 'mn-version')}`
  );
}

const BLOCKS = [
  ['mode', modeBlock],
  ['hands', handsBlock],
  ['map', mapBlock],
  ['run', runBlock],
  ['tempo', tempoBlock],
  ['input', inputBlock],
  ['listening', listeningBlock],
  ['sound', soundBlock],
  ['transpose', transposeBlock],
  ['theme', themeBlock],
  ['songs', songsBlock],
  ['piano', pianoBlock],
  ['about', aboutBlock],
];

// ---------------------------------------------------------------- the part

/**
 * Makes the menu inside `root`. The contract is at the head of this file: what it is given, what it draws, what
 * it sends and what it never does.
 * @param {HTMLElement} root
 * @param {{ onAction: (action: object) => void }} hooks
 * @returns {{ update: (state: { model: object, layout: object, display: object | null, letters: object | null }) => void,
 *   destroy: () => void }}
 */
export function createMenu(root, { onAction }) {
  const doc = root.ownerDocument;
  const written = new WeakMap(); // element -> the markup it holds
  let shownLayout = null;
  let slots = {};

  // Writes a block again only when its markup changed. A control inside it that had the focus gets it back.
  function put(el, html) {
    if (!el || written.get(el) === html) return;
    const active = doc.activeElement;
    const held = active && active !== el && el.contains(active) && active.dataset ? active.dataset.id || '' : '';
    el.innerHTML = html;
    written.set(el, html);
    el.hidden = html === '';
    if (held) {
      const again = [...el.querySelectorAll('[data-id]')].find((one) => one.dataset.id === held);
      if (again) again.focus({ preventScroll: true });
    }
  }

  function build(layout) {
    shownLayout = layout;
    root.classList.toggle('mn-wide', layout.menu.w >= 520);
    root.innerHTML =
      `<div class="mn"><header class="mn-band"><h2 class="mn-title">${lab('Menu')}</h2>` +
      '<button type="button" class="btn mn-close" data-act="close" data-id="close" data-focus-first>' +
      `${iconSvg('close')}${lab('Close')}</button></header>` +
      `<div class="mn-body">${BLOCKS.map(([name]) => `<section class="mn-sec" data-slot="${name}"></section>`).join('')}</div></div>`;
    slots = {};
    for (const el of root.querySelectorAll('[data-slot]')) slots[el.dataset.slot] = el;
  }

  function onClick(event) {
    const target = event.target;
    const el = target && target.closest ? target.closest('[data-act], [data-set]') : null;
    if (!el || !root.contains(el) || el.getAttribute('aria-disabled') === 'true') return;
    const data = el.dataset;
    if (data.set) {
      const raw = data.value;
      const value = BOOLEANS.has(data.set) ? raw === 'true' : Object.hasOwn(STEPPERS, data.set) ? Number(raw) : raw;
      onAction({ type: 'set', key: data.set, value });
    } else if (data.act === 'close') onAction({ type: 'menu', open: false });
    else if (data.act === 'section') onAction({ type: 'section', index: Number(data.index) });
    else if (data.act === 'song') onAction({ type: 'song', id: data.song });
    else if (data.act === 'forget-song') onAction({ type: 'forget-song', id: data.song });
    else if (data.act === 'soundcheck-again') onAction({ type: 'soundcheck-again' });
  }

  function onChange(event) {
    const input = event.target;
    if (!input || input.type !== 'file') return;
    const file = input.files && input.files[0];
    if (file) onAction({ type: 'import', file });
    // So that choosing the same file again is a change again.
    input.value = '';
  }

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);

  return {
    update(state) {
      if (!state.model.menu) return;
      if (state.layout !== shownLayout) build(state.layout);
      for (const [name, html] of BLOCKS) put(slots[name], html(state));
    },
    destroy() {
      root.removeEventListener('click', onClick);
      root.removeEventListener('change', onChange);
      root.replaceChildren();
      root.classList.remove('mn-wide');
      shownLayout = null;
      slots = {};
    },
  };
}

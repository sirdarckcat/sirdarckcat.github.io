/**
 * view-menu.js: THE MENU. The sheet that opens over any screen: what to do and with which hands, how the part is shown and
 * what the notes are called, tempo and loop, the song map, the input, the sound of the app, the songs and the opening of a
 * MIDI file.
 *
 * WHAT IT IS GIVEN
 * - `root`: the sheet, an element of the view (view.js) which places it, makes it a dialog, shows and hides it, moves the
 *   focus in and out and keeps it inside, and closes the menu on Escape and on a tap beside the sheet. The part owns the
 *   children of root and nothing else.
 * - `update(state)` on every render while the menu is open, for the first time before the sheet is seen. `state` holds
 *   the Model (model.js), the Display (view-data.js; null without a song), the letter rows (view-data.js letterKeys;
 *   null unless the screen keys are the input) and `lack`, a sentence where sheet music has been chosen and there is none.
 *   Sizes come from the custom properties the view sets from the Layout: the part itself does not look at the Layout, and a
 *   new one changes nothing here but sizes.
 * - `onAction(action)` is the only way anything leaves the part. The Close button is marked `data-focus-first`: it gets
 *   the focus when the menu was opened from the keyboard.
 *
 * WHAT IT GUARANTEES
 * - The sheet is built once for every opening and starts at its top. After that a block is written again only when its
 *   own content has changed. The control used last stays where it is on the screen, whatever changes above it, and a
 *   control that has the focus keeps it.
 * - What one comes back for in the middle of practice (what to do, hands, tempo, loop) stands first, before the song
 *   map, and among it how the part is shown and what the notes are called: whoever cannot read them looks for that here.
 *   Where the sheet opens both are in sight in every window from 620 px on, and in a lower one upright the second begins in
 *   sight: so there is less air between the rows of a low window, and each thing to do has one line under it. Without a song
 *   the opening of a file stands first.
 * - A choice is a button with `aria-pressed`, and its filled block says which one is chosen; a switch is a button with
 *   `role="switch"` and the word On or Off; a number is two buttons round its value in words. What cannot be used now
 *   is `aria-disabled`, still readable, and says why. Every control is 64 px high.
 * - Nothing is announced (the sign's message line is the page's only live region). A passing notice of the app, which
 *   the sheet would hide, is shown in the sheet as well.
 * - It reads no file and stores nothing: the File goes to the controller.
 *
 * Its style sheet is view-pages.css, every selector under `.part-menu`.
 */

import { loadScore } from './score-load.js';
import { noteName, parseChord, symbolIn } from './theory.js';
import { chordText, iconSvg, textHtml } from './view-glyphs.js';
import { esc, keptHtml, leadOf, namesHtml, scoreHtml, segment, sentenceHtml, whereIsKey } from './view-text.js';
import { barsTitle, INPUT_ABOUT } from './words.js';

// ---------------------------------------------------------------- pure: numbers and words

/**
 * The settings that are numbers, with their limits and the step of one press.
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

/**
 * How the letter rows of a computer keyboard play, for the place the rows stand at. They need not reach every key
 * between the lowest and the highest: there may be a gap between the hands. No letter and no sign is named: a German or
 * a French keyboard has others on the same keys.
 * @param {{ low: number, high: number } | null} letters  view-data.js letterKeys: the lowest and the highest key
 *   the rows reach
 * @param {{ names: string[] } | null} display  the Display: it spells the keys
 * @param {'letters' | 'solfege'} [names='letters']  what the notes are called (`settings.names`)
 * @returns {string} '' without letters
 */
export function lettersWords(letters, display, names = 'letters') {
  if (!letters) return '';
  const called = (midi) => (display && display.names && display.names[midi]) || noteName(midi, { names, octave: false });
  const place = (midi) => whereIsKey(midi, called(midi), names);
  return (
    'On a computer keyboard the bottom and the top letter row play the white keys where this section is played, and the ' +
    `row above each its black keys. The lowest is ${place(letters.low)}, the highest ${place(letters.high)}. The two keys ` +
    'right of the 0 move them an octave down or up. The letters show on the keys once you have pressed one.'
  );
}

/**
 * The example the menu gives of the chord names, called as it is over the bars: the first chord of the song that is more
 * than a letter, for that alone could be the name of a key. Where the song has none it is B flat minor, as the key of the
 * song spells it.
 * @param {object | null} chart  `model.chart`: its steps and the key of its song are read
 * @param {'letters' | 'solfege'} names  what the notes are called (`settings.names`)
 * @returns {string} 'B♭m', 'Si♭m', 'A♯m'
 */
export function chordExample(chart, names) {
  const symbols = chart ? [...new Set(chart.steps.map((step) => step.chord))] : [];
  const telling = symbols.find((symbol) => symbol && parseChord(symbol)?.quality);
  return chordText(symbolIn(telling || 'Bbm', names, chart?.song.key ?? null));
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
 * What the loop goes round, and the bar it could go round instead.
 * @param {object} model  the Model: `screen`, `chart`, `practice` and `settings.loop` are read
 * @returns {{ round: string, bar: { title: string, from: number, to: number } | null }} `round`: the bars of a loop
 *   that is less or more than the section it lies in ('Bar 13'), else ''; `bar`: the bar play stands at with its first
 *   and its last step, null where there is none (off the practice screen) or where the loop already goes round just it
 */
export function loopPlan(model) {
  const { chart, practice } = model;
  if (model.screen !== 'practice' || !chart || !practice) return { round: '', bar: null };
  const { steps, sections } = chart;
  const { from, to } = practice.range;
  // Play that has run to its end stands behind the last step.
  const at = Math.min(practice.step, to);
  const { bar, section } = steps[at];
  const whole = from === sections[section].firstStep && to === sections[section].lastStep;
  let first = at;
  let last = at;
  while (first > 0 && steps[first - 1].bar === bar) first -= 1;
  while (last < steps.length - 1 && steps[last + 1].bar === bar) last += 1;
  const looped = Boolean(model.settings.loop);
  return {
    round: looped && !whole ? barsTitle(steps[from].bar, steps[to].bar) : '',
    bar: looped && first === from && last === to ? null : { title: barsTitle(bar, bar), from: first, to: last },
  };
}

// ---------------------------------------------------------------- markup

const BOOLEANS = new Set(['through', 'loop', 'chordNames', 'octaves', 'accompany', 'headphones', 'clicks', 'keySounds']);

const lab = (text, cls = '') => `<span class="lbl${cls ? ` ${cls}` : ''}">${textHtml(text)}</span>`;
const head = (text) => `<h3 class="mn-h">${lab(text)}</h3>`;
// `html`: what makes markup of the text; sentenceHtml for one that names notes.
const note = (text, cls = '', html = textHtml) => (text ? `<p class="mn-note${cls ? ` ${cls}` : ''}">${html(text)}</p>` : '');
// The two marks of a stepper, drawn like the shared marks (24 units square, in the colour of the text).
const mark = (d) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
const MINUS = mark('M4 9.5h16v5H4z');
const PLUS = mark('M9.5 4h5v5.5H20v5h-5.5V20h-5v-5.5H4v-5h5.5z');

// A row that is a button: its name, a line under it, and something at its end.
function row({ id, attrs, title, sub = '', tail = '', cls = '' }) {
  return (
    `<button type="button" class="btn mn-row${cls ? ` ${cls}` : ''}" data-id="${esc(id)}" ${attrs}>` +
    `<span class="mn-t"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</span>${tail}</button>`
  );
}

// One of several: the chosen one is pressed.
function choice(key, value, on, title, sub) {
  return row({
    id: `${key}-${value}`,
    attrs: `data-set="${key}" data-value="${value}" aria-pressed="${on}"`,
    title: esc(title),
    sub: textHtml(sub),
  });
}

// A switch. `sub` is markup.
function toggle(key, on, title, sub) {
  return row({
    id: `sw-${key}`,
    attrs: `role="switch" aria-checked="${on}" data-set="${key}" data-value="${!on}"`,
    title: esc(title),
    sub,
    tail: `<span class="mn-state">${lab(on ? 'On' : 'Off')}</span>`,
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
  ['follow', 'Follow', 'The song waits for the right keys.'],
  ['along', 'Play along', 'The song keeps time. You keep up.'],
  ['listen', 'Listen', 'The app plays and shows the keys.'],
];

function modeBlock({ model }) {
  const mode = model.settings.mode;
  const choices = MODES.map(([value, title, sub]) => choice('mode', value, mode === value, title, sub)).join('');
  return `${head('What to do')}<div class="mn-list" role="group" aria-label="What to do">${choices}</div>`;
}

const HANDS = [['both', 'Both', 'Both hands'], ['right', 'Right', 'Right hand'], ['left', 'Left', 'Left hand']];

function handsBlock({ model }) {
  const hands = model.settings.hands;
  const missing = model.menu.noHand;
  const picks = HANDS.map(([value, title, say]) => (
    segment('hands', value, hands === value, lab(title), { say, cannot: value === missing })
  ));
  return (
    `${head('Hands')}<div class="mn-seg" role="group" aria-label="Hands">${picks.join('')}</div>` +
    `${note(missing ? `This song has no ${missing} hand.` : '')}`
  );
}

function notesBlock({ model, lack = '' }) {
  const { score, names, chordNames } = model.settings;
  const such = `Over the bars, such as ${keptHtml(`${chordExample(model.chart, names)}.`)}`;
  return (
    `${head('Notes')}${scoreHtml(score, 'mn-seg', 2)}${note(lack)}${namesHtml(names, 'mn-seg')}` +
    `<div class="mn-list">${toggle('chordNames', Boolean(chordNames), 'Chord names', such)}</div>`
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

function loopBlock({ model }) {
  const { loop, through } = model.settings;
  const { round, bar } = loopPlan(model);
  const goes = round ? textHtml(`Now: ${round}. Turn it off to play on.`) : 'Go round the section again without stopping.';
  const one = bar
    ? row({
      id: 'loop-bar',
      attrs: `data-act="loop-spot" data-from="${bar.from}" data-to="${bar.to}"`,
      title: 'Loop this bar',
      sub: textHtml(`${bar.title}, where you are.`),
      tail: iconSvg('loop'),
    })
    : '';
  return (
    `${head('Loop or play on')}<div class="mn-list">${toggle('loop', Boolean(loop), 'Loop', goes)}${one}` +
    `${toggle('through', Boolean(through), 'Play on through the song',
      'For Follow and Play along. Off: stop after each section and show how it went.')}</div>`
  );
}

function mapBlock({ model }) {
  const sections = model.menu.sections;
  if (!sections.length) return '';
  const how = model.screen === 'practice' || model.screen === 'summary' ? 'go there' : 'start from it';
  const here = sections.find((section) => section.current);
  const cards = sections
    .map((section) => {
      const share = Math.round(Math.min(1, Math.max(0, Number(section.done) || 0)) * 100);
      // A part of a song without names of its own is called by its bars ('Bars 1\u20138').
      const bars = /^Bars \d/.test(section.name) ? '' : `<span class="mn-bars">bars ${esc(section.bars)}</span>`;
      return (
        `<li><button type="button" class="btn mn-card" data-id="section-${Number(section.index)}" data-act="section" ` +
        `data-index="${Number(section.index)}" data-done="${share}"${section.current ? ' aria-current="true"' : ''}>` +
        `<span class="mn-letter boxed" translate="no">${lab(section.letter)}</span><b>${textHtml(section.name)}</b>` +
        `${bars}<span class="mn-done"><span class="mn-meter" aria-hidden="true">` +
        `<i style="width:${share}%"></i></span><span class="mn-share">${share}%<span class="vh"> confirmed</span></span>` +
        '</span></button></li>'
      );
    })
    .join('');
  const where = here ? `${here.name} is where you are. ` : '';
  return (
    `${head('Song map')}${note(`${where}Tap a section to ${how}. The bar shows how much of it has been confirmed.`)}` +
    `<ol class="mn-map">${cards}</ol>`
  );
}

function inputBlock({ model, display, letters }) {
  const input = model.input;
  const { input: chosen, keySounds } = model.settings;
  const ways = [['mic', 'Microphone'], ...(input.midiAvailable ? [['midi', 'MIDI keyboard']] : []), ['keys', 'Screen keys']];
  const warnings = (input.warnings || [])
    .map((warning) => `<p class="mn-warn">${iconSvg('ring')}<span>${textHtml(warning.message)}</span></p>`)
    .join('');
  const silent = chosen === 'midi' && !keySounds
    ? 'If your keyboard makes no sound itself, turn on \u201cSound the keys I press\u201d below.'
    : '';
  return (
    `${head('Input')}<div class="mn-list" role="group" aria-label="Input">` +
    `${ways.map(([way, title]) => choice('input', way, chosen === way, title, inputWords(way, input))).join('')}</div>` +
    `${input.midiAvailable ? '' : note('This browser has no MIDI here, so a MIDI keyboard is not offered.')}${warnings}` +
    `${note(silent)}${note(lettersWords(model.practice ? letters : null, display, model.settings.names), 'mn-letters', sentenceHtml)}`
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
  const keyName = model.song ? model.song.keyName : '';
  return (
    `${head('Transpose')}${stepper('transpose', by, {
      name: 'Transpose', text: words.text, sub: words.sub, less: 'Down a semitone', more: 'Up a semitone',
    })}` +
    // The key named is the one it is in now: where it was moved to, once it was moved.
    `${note(keyName ? `The song is ${by ? 'now' : 'written'} in ${keyName}.` : '', '', sentenceHtml)}`
  );
}

function themeBlock({ model }) {
  const theme = model.settings.theme;
  return (
    `${head('Theme')}<div class="mn-seg" role="group" aria-label="Theme">` +
    `${segment('theme', 'auto', theme === 'auto', lab('Auto'), { say: 'Auto: as the device' })}` +
    `${segment('theme', 'light', theme === 'light', lab('Light'))}${segment('theme', 'dark', theme === 'dark', lab('Dark'))}</div>`
  );
}

function songsBlock({ model }) {
  const menu = model.menu;
  const songs = menu.songs
    .map((song, at) => {
      const pick = row({
        id: `song-${at}`,
        attrs: `data-act="song" data-song="${esc(song.id)}"${song.current ? ' aria-current="true"' : ''}`,
        title: textHtml(song.title),
        sub: `${song.builtIn ? 'Comes with the app' : 'Opened from a file'}${song.current ? ' \u00b7 on the stand now' : ''}`,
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
      ? `<p class="mn-err" id="mn-import-said">${iconSvg('cross')}<span><b>${textHtml(lead)}</b> ${textHtml(rest)}</span></p>`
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
  const why = model.chart ? 'It needs the microphone: turn it on first.' : 'It needs a song first.';
  return (
    `${head('Your piano')}${note(model.menu.tuning || 'The tuning has not been measured yet. The sound check measures it.', 'mn-tuning')}` +
    `<div class="mn-list">${row({
      id: 'check',
      attrs: `data-act="soundcheck-again"${can ? '' : ' aria-disabled="true"'}`,
      title: 'Run the sound check',
      sub: can ? 'A few keys, to hear how your piano comes through.' : why,
      tail: iconSvg('mic'),
    })}</div>`
  );
}

function aboutBlock({ model }) {
  const { storage, screenNote, version } = model.menu;
  return (
    `${head('This device')}${note('Your playing is analysed on this device. Nothing is recorded and nothing is sent anywhere.')}` +
    `${note(screenNote, 'mn-screen')}${note(storage, 'mn-storage')}${note(version ? `Version ${version}` : '', 'mn-version')}`
  );
}

const BLOCKS = {
  mode: modeBlock,
  hands: handsBlock,
  notes: notesBlock,
  tempo: tempoBlock,
  loop: loopBlock,
  map: mapBlock,
  input: inputBlock,
  listening: listeningBlock,
  sound: soundBlock,
  transpose: transposeBlock,
  theme: themeBlock,
  songs: songsBlock,
  piano: pianoBlock,
  about: aboutBlock,
  notice: ({ model }) => (model.notice ? textHtml(model.notice.text) : ''),
};

// ---------------------------------------------------------------- the part

/**
 * Makes the menu inside `root`: see the head of this file.
 * @param {HTMLElement} root
 * @param {{ onAction: (action: object) => void }} hooks
 * @returns {{ update: (state: { model: object, display: object | null, letters: object | null, lack: string }) => void,
 *   destroy: () => void }}
 */
export function createMenu(root, { onAction }) {
  const doc = root.ownerDocument;
  const written = new WeakMap(); // element -> the markup it holds
  let slots = {};
  let body = null; // the element that scrolls
  let used = ''; // data-id of the control used last

  const control = (id) => (id ? [...body.querySelectorAll('[data-id]')].find((el) => el.dataset.id === id) || null : null);

  // How far down the content of the sheet something stands, however far that is scrolled.
  function depth(el) {
    let y = 0;
    for (let at = el; at && at !== body; at = at.offsetParent) y += at.offsetTop;
    return y;
  }

  function build(hasSong) {
    const names = Object.keys(BLOCKS).filter((name) => name !== 'notice');
    const order = hasSong ? names : ['songs', ...names.filter((name) => name !== 'songs')];
    root.innerHTML =
      `<div class="mn"><header class="mn-band"><h2 class="mn-title">${lab('Menu')}</h2>` +
      '<button type="button" class="btn mn-close" data-act="close" data-id="close" data-focus-first>' +
      `${iconSvg('close')}${lab('Close')}</button></header>` +
      `<div class="mn-body">${order.map((name) => `<section class="mn-sec" data-slot="${name}"></section>`).join('')}</div>` +
      '<p class="mn-notice" data-slot="notice"></p></div>';
    slots = {};
    for (const el of root.querySelectorAll('[data-slot]')) slots[el.dataset.slot] = el;
    body = root.querySelector('.mn-body');
    used = '';
  }

  // Writes a block. A control inside it that had the focus gets it back; where that control is gone (a song was
  // forgotten) the first one of the block gets it, so that the focus never leaves the sheet.
  function put(el, html) {
    const active = doc.activeElement;
    const held = active && el.contains(active) ? active.dataset.id : '';
    el.innerHTML = html;
    written.set(el, html);
    el.hidden = html === '';
    if (!held) return;
    const again = control(held) || el.querySelector('[data-id]');
    if (again) again.focus({ preventScroll: true });
  }

  function onClick(event) {
    const el = event.target.closest('[data-act], [data-set]');
    if (!el || !root.contains(el) || el.getAttribute('aria-disabled') === 'true') return;
    const data = el.dataset;
    used = data.id;
    if (data.set === 'score') loadScore(); // at once; and again where it could not be fetched
    if (data.set) {
      const raw = data.value;
      const value = BOOLEANS.has(data.set) ? raw === 'true' : Object.hasOwn(STEPPERS, data.set) ? Number(raw) : raw;
      onAction({ type: 'set', key: data.set, value });
    } else if (data.act === 'close') onAction({ type: 'menu', open: false });
    else if (data.act === 'section') onAction({ type: 'section', index: Number(data.index) });
    else if (data.act === 'loop-spot') onAction({ type: 'loop-spot', from: Number(data.from), to: Number(data.to) });
    else if (data.act === 'song') onAction({ type: 'song', id: data.song });
    else if (data.act === 'forget-song') onAction({ type: 'forget-song', id: data.song });
    else if (data.act === 'soundcheck-again') onAction({ type: 'soundcheck-again' });
  }

  function onChange(event) {
    const input = event.target;
    if (input.type !== 'file') return;
    used = input.dataset.id;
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
      // A sheet that is not on the screen yet is being opened.
      if (!body || !root.getClientRects().length) build(Boolean(state.model.chart));
      const changed = Object.keys(BLOCKS)
        .map((name) => [slots[name], BLOCKS[name](state)])
        .filter(([el, html]) => written.get(el) !== html);
      if (!changed.length) return;
      const before = control(used);
      const above = before ? depth(before) - body.scrollTop : 0;
      for (const [el, html] of changed) put(el, html);
      const after = control(used);
      if (before && after) body.scrollTop = depth(after) - above;
    },
    destroy() {
      root.removeEventListener('click', onClick);
      root.removeEventListener('change', onChange);
      root.replaceChildren();
      slots = {};
      body = null;
    },
  };
}

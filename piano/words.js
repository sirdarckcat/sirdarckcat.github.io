// Every word the controller puts on the screen: note names in the key of the song and in the names the person knows them
// by, the one line of the listening sign, and the sentences of the summary, the sound check, the menu, the songs, the
// recordings and the trouble screen; and, for the page itself, what is said of recording, and how days, times and lengths are.
//
// Pure: text in, text out, nothing kept. Three rules run through all of it. The doubt is always the app's, never
// the player's ("not heard", never "you missed"). Nothing is praised and nothing ends in an exclamation mark: the
// sign is read in a glance from a music desk, with both hands busy. And no word here comes from a song: section
// names and titles are passed through as the song file gives them, and its lyrics do not come by here.

import { onlySeen } from './lyrics.js';
import { isBlackKey, nameIn, noteName, pitchClass } from './theory.js';

const FLAT = '\u266d';
const SHARP = '\u266f';
const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
// Under this many cents from A = 440 nobody would call a piano out of tune, and the measurement is no finer.
const IN_TUNE_CENTS = 5;
// What is heard besides the piano, said the same way under the sign and in the sound check, wherever there is only a line for it.
const NOISE = 'Noise in the room.';
const MAX_SENTENCE = 240; // characters of a module's own message that are shown before it is cut
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g; // they stand between words as blanks and line breaks do
// The languages whose speakers learn the notes as Do Re Mi, each by the first part of its code. Two are here a second time,
// under the older code that some browsers still give (iw for Hebrew, mo for Romanian); Breton and Basque for the countries
// they are spoken in.
const SAY_DO_RE_MI = new Set([
  'es', 'ca', 'gl', 'pt', 'fr', 'it', 'ro', 'mo', 'el', 'ru', 'uk', 'be', 'bg', 'mk', 'sq', 'tr', 'ar', 'he', 'iw', 'fa', 'vi',
  'oc', 'co', 'sc', 'fur', 'rm', 'lad', 'ast', 'an', 'wa', 'lij', 'scn', 'vec', 'br', 'eu',
]);

// The page is in English, whatever the language of the browser.
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
];

/** The most characters of a title. */
export const MAX_TITLE = 80;

const capital = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);
const numberWord = (n) => (Number.isInteger(n) && n >= 0 && n < NUMBER_WORDS.length ? NUMBER_WORDS[n] : String(n));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * What each way of playing is, in a sentence: under its button on the start page and in the menu.
 * @type {Readonly<{ mic: string, midi: string, keys: string, listen: string }>}
 */
export const INPUT_ABOUT = Object.freeze({
  mic: 'It hears your piano. Nothing is recorded or sent anywhere.',
  midi: 'Plug it in. Every key is read exactly.',
  keys: 'Tap the keys on the screen, or play the letter rows of a computer keyboard.',
  listen: 'The app plays and shows the keys.',
});

/**
 * What is said of recording wherever the microphone can be turned on, for each of the three things that can be so (`Model.recording`).
 * `long`, `short`: start page, trouble page, sound check. `mic`: under the microphone among the inputs. `about`: in the menu, under
 * This device. `why`: in the menu, under the switch.
 */
export const RECORDED = Object.freeze({
  device: Object.freeze({
    long: 'What the microphone hears while you play is recorded and kept in this browser on this device, so that you can hear it ' +
      'again. Nothing is sent anywhere.',
    short: 'What you play is recorded on this device only. Nothing is sent anywhere.',
    mic: 'It hears your piano. What you play is recorded on this device only. Nothing is sent anywhere.',
    about: 'Your playing is analysed on this device. What you play is recorded and kept in this browser, so that you can hear it ' +
      'again. Nothing is sent anywhere.',
    why: 'So that you can hear it again. Kept in this browser on this device, sent nowhere. The microphone hears voices in the ' +
      'room too.',
  }),
  page: Object.freeze({
    long: 'What the microphone hears while you play is recorded and kept until you close this page, so that you can hear it again. ' +
      'Nothing is sent anywhere.',
    short: 'Recorded, and gone when you close this page. Nothing is sent anywhere.',
    mic: 'It hears your piano. Recorded, and gone when you close this page. Nothing is sent anywhere.',
    about: 'Your playing is analysed on this device. What you play is recorded and kept until you close this page, so that you can ' +
      'hear it again. Nothing is sent anywhere.',
    why: 'So that you can hear it again until you close this page. Sent nowhere. The microphone hears voices in the room too.',
  }),
  off: Object.freeze({
    long: 'Nothing is recorded and nothing is sent anywhere.',
    short: 'Nothing is recorded or sent anywhere.',
    mic: INPUT_ABOUT.mic,
    about: 'Your playing is analysed on this device. Nothing is recorded and nothing is sent anywhere.',
    why: 'So that you can hear it again. It stays on this device and is sent nowhere. The microphone hears voices in the room ' +
      'too.',
  }),
});

/**
 * What decides how a key of the piano is called. Whoever names keys passes it on whole, so that no key has two names.
 * @typedef {object} Naming
 * @property {{ tonic: string, mode: string, raised?: number[] } | null} [key]  the key they are spelled in (chart.song.key);
 *   null when the song has none
 * @property {'letters' | 'solfege'} [names]  the setting: C D E or Do Re Mi; letters when left out
 */

/**
 * The names to begin with for somebody who has not chosen: Do Re Mi where the notes are learned as that, letters elsewhere.
 * @param {*} language  a language as a browser names it ('pt-BR'); anything that names none gives letters
 * @returns {'letters' | 'solfege'}
 */
export function namesFor(language) {
  const [code] = typeof language === 'string' ? language.trim().toLowerCase().split(/[-_]/) : [''];
  return SAY_DO_RE_MI.has(code) ? 'solfege' : 'letters';
}

// A name of theory.js as it is shown: with the flat and the sharp sign themselves.
const signed = (name) => name.replaceAll('b', FLAT).replaceAll('#', SHARP);

/**
 * The name of a key of the piano as it is shown.
 * @param {number} midi  MIDI key number
 * @param {Naming} [naming]
 * @returns {string} 'B\u266d', 'F\u266f', 'C'; 'Si\u266d', 'Fa\u266f', 'Do': never an octave number
 */
export function keyLabel(midi, { key = null, names = 'letters' } = {}) {
  return signed(noteName(midi, { key, names, octave: false }));
}

/**
 * What a song's key is called.
 * @param {{ tonic: string, mode: string } | null} key
 * @param {'letters' | 'solfege'} [names='letters']
 * @returns {string} 'B\u266d minor', 'Si\u266d minor', 'F\u266f major'; '' when the song has no key
 */
export function keyTitle(key, names = 'letters') {
  if (!key || typeof key.tonic !== 'string' || !key.tonic) return '';
  return `${signed(nameIn(key.tonic, names))} ${key.mode === 'minor' ? 'minor' : 'major'}`;
}

/**
 * A list as it is said: 'A', 'A and B', 'A, B and C'.
 * @param {string[]} items
 * @returns {string}
 */
export function listOf(items) {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// The name of one key of a step, told apart from the step's other keys where the bare name would not do: the
// bottom of a chord is 'low', and of two keys with one name the upper is 'high'.
function placedLabel(midi, stepKeys, naming) {
  const name = keyLabel(midi, naming);
  const twins = stepKeys.filter((other) => other !== midi && pitchClass(other) === pitchClass(midi));
  const lowest = stepKeys.length > 0 && midi === Math.min(...stepKeys);
  if (twins.some((other) => other < midi)) return `high ${name}`;
  if (twins.length > 0 || (lowest && stepKeys.length >= 3)) return `low ${name}`;
  return name;
}

/**
 * The line of the sign while the app waits for a step and has heard nothing of it yet.
 * Said only where it tells the player something the flags do not: at the start of a stretch that opens with a chord.
 * @param {object} facts
 * @param {number[]} facts.keys  the keys of the step
 * @param {boolean} facts.first  whether the step opens the stretch
 * @returns {string} 'Play all five keys.', 'Play both keys.' or ''
 */
export function waitingLine({ keys, first }) {
  if (!first || !Array.isArray(keys) || keys.length < 2) return '';
  return keys.length === 2 ? 'Play both keys.' : `Play all ${numberWord(keys.length)} keys.`;
}

/**
 * The line of the sign while a chord is being built key by key.
 * @param {object} facts
 * @param {number[]} facts.have  keys of the step that count so far
 * @param {number[]} facts.missing  keys of the step not heard yet
 * @param {number[]} facts.keys  all the keys of the step
 * @param {Naming} [facts.naming]
 * @returns {string} 'One more: low B\u266d.', 'Three of five keys so far.' or '' when nothing counts yet
 */
export function buildingLine({ have, missing, keys, naming = {} }) {
  if (!have.length) return '';
  if (missing.length === 1) return `One more: ${placedLabel(missing[0], keys, naming)}.`;
  return `${capital(numberWord(have.length))} of ${numberWord(have.length + missing.length)} keys so far.`;
}

// Where a key lies from the one that was struck instead, when that is a thing a hand can use: the very next key,
// or the next of its own colour. Further away the flag on the keyboard says it better than a sentence.
function whereFrom(struck, wanted) {
  const gap = Math.abs(wanted - struck);
  const side = wanted < struck ? 'left' : 'right';
  const colour = isBlackKey(wanted) ? 'black' : 'white';
  if (gap === 1) return ` It is the ${colour} key just to the ${side}.`;
  if (gap === 2 && isBlackKey(wanted) === isBlackKey(struck)) return ` It is the next ${colour} key to the ${side}.`;
  return '';
}

/**
 * The line of the sign after a wrong strike. Three wrong keys and more are counted, not named: so long a list is cut
 * short on the smallest phones, and the flags on the keyboard name them.
 * @param {object} facts
 * @param {number[]} facts.wrong  the keys the source heard instead (may be empty: wrong, but not known which)
 * @param {number[]} facts.keys  the keys of the step
 * @param {Naming} [facts.naming]
 * @returns {string} such as 'That was A. Play A\u266d. It is the black key just to the left.'
 */
export function wrongLine({ wrong, keys, naming = {} }) {
  const heard = Array.isArray(wrong) ? wrong : [];
  const names = keys.map((midi) => keyLabel(midi, naming));
  const wanted = keys.length === 1 ? names[0] : keys.length <= 3 ? listOf(keys.map((midi) => placedLabel(midi, keys, naming))) : '';
  if (heard.length === 0) return keys.length === 1 ? `That was not ${wanted}. Once more.` : 'That was not this chord. Once more.';
  const heardNames = heard.map((midi) => keyLabel(midi, naming));
  if (heard.length > 2) return `${capital(numberWord(heard.length))} wrong keys. ${wanted ? `Play ${wanted}` : 'Once more'}.`;
  const was = heard.length === 1 ? `That was ${heardNames[0]}.` : `Those were ${listOf(heardNames)}.`;
  if (keys.length === 1 && heard.length === 1) {
    const [struck] = heard;
    const [key] = keys;
    if (struck !== key && pitchClass(struck) === pitchClass(key)) {
      return `That was ${names[0]} too ${struck > key ? 'high' : 'low'}. Play it ${struck > key ? 'lower' : 'higher'}.`;
    }
    return `${was} Play ${wanted}.${whereFrom(struck, key)}`;
  }
  return wanted ? `${was} Play ${wanted}.` : `${was} ${heard.length === 1 ? 'It is' : 'They are'} not in this chord.`;
}

/**
 * The line of the sign after a strike the app could not make out. Two keys are named only by their bare names (a
 * line with 'low' and 'high' in it as well is cut short on the smallest phones); otherwise the flags say which.
 * @param {object} facts
 * @param {number[]} facts.missing  the keys of the step the source says it has not heard; empty when it did not say
 * @param {number[]} facts.keys  the keys of the step
 * @param {boolean} [facts.still=false]  whether the try before was one without the same single key
 * @param {Naming} [facts.naming]
 * @returns {string} 'Low B\u266d not heard. Again?', the second time 'Low B\u266d not heard. More firmly?', or 'Not
 *   sure that was it. Again?' when nothing is known
 */
export function unsureLine({ missing, keys, still = false, naming = {} }) {
  const gone = Array.isArray(missing) ? missing : [];
  if (gone.length === 0 || gone.length === keys.length) return 'Not sure that was it. Again?';
  if (gone.length === 1) {
    return `${capital(placedLabel(gone[0], keys, naming))} not heard. ${still ? 'More firmly?' : 'Again?'}`;
  }
  const twin = (midi) => keys.some((other) => other !== midi && pitchClass(other) === pitchClass(midi));
  const named = gone.length === 2 && !gone.some(twin) ? listOf(gone.map((midi) => keyLabel(midi, naming))) : '';
  return `${named || `${capital(numberWord(gone.length))} keys`} not heard. Again?`;
}

/**
 * The line of the sign for what the app makes of a step.
 * @param {object} facts
 * @param {{ kind: string, have: number[], missing: number[], wrong: number[] }} facts.verdict  see model.js Verdict
 * @param {number[]} facts.keys  the keys of the step
 * @param {boolean} facts.first  whether the step opens the stretch
 * @param {boolean} [facts.still=false]  whether the try before was one without the same single key
 * @param {Naming} [facts.naming]
 * @returns {string} '' where there is nothing to say
 */
export function verdictLine({ verdict, keys, first, still = false, naming = {} }) {
  const { kind, have, missing, wrong } = verdict;
  if (kind === 'wrong') return wrongLine({ wrong, keys, naming });
  if (kind === 'unsure') return unsureLine({ missing, keys, still, naming });
  if (kind === 'building') return buildingLine({ have, missing, keys, naming });
  return kind === 'waiting' ? waitingLine({ keys, first }) : '';
}

/**
 * The line of the sign after a strike that hardly stood out of a loud room, in place of 'Not sure that was it. Again?', when
 * it is not the first at the step.
 * @returns {string}
 */
export function noiseLine() {
  return `${NOISE} I could not hear that one. Again?`;
}

/**
 * The line of the sign just after a step was finished without being confirmed.
 * @param {'skipped' | 'unconfirmed'} status  how the step ended
 * @param {boolean} byPlayer  true when the player moved on ("I played it"), false when the app did after unsure tries
 * @returns {string}
 */
export function movedOnLine(status, byPlayer) {
  if (byPlayer) return 'Marked as played.';
  return status === 'unconfirmed' ? 'Moved on. I could not be sure of that one.' : '';
}

/**
 * The line of the sign when the step before was struck once more: the page is on the next one already.
 * @param {'hit' | 'skipped' | 'unconfirmed'} status  how that step ended
 * @returns {string}
 */
export function repeatLine(status) {
  return `${status === 'hit' ? 'That one is done.' : 'Moved on from that one.'} Here is the next.`;
}

/**
 * The line of the sign that offers one hand alone to somebody of whom only that one is heard where both are asked for. The two
 * buttons that come with it are the answers, and one of them names the hand. The question comes first: a phone has room for one
 * sentence, and with the name of the hand in it that would be cut short.
 * @returns {string}
 */
export function oneHandLine() {
  return 'Practise one hand? I hear only one.';
}

/**
 * The passing notice once that was taken: it holds for every song from then on, and the buttons that asked are gone.
 * @param {'right' | 'left'} hands
 * @returns {NoticeWords} 'Right hand only. For both hands again: in the menu.', 'Both hands: in the menu.'
 */
export function oneHandNotice(hands) {
  return { text: `${capital(hands)} hand only. For both hands again: in the menu.`, short: 'Both hands: in the menu.' };
}

/**
 * The line of the sign after going back.
 * @param {number} bar  the bar play went back to; 0 is a pickup bar
 * @returns {string} 'Back to bar 7.'
 */
export function backLine(bar) {
  return `Back to ${bar === 0 ? 'the pickup' : `bar ${bar}`}.`;
}

/**
 * The line of the sign when the source has caught up with a player who had moved on.
 * @param {number} steps  how many steps it jumped over, two or more
 * @returns {string} 'Caught up: three steps on.'
 */
export function caughtUpLine(steps) {
  return `Caught up: ${numberWord(steps)} steps on.`;
}

/**
 * The line of the sign for a state in which nothing is being judged.
 * @param {'follow' | 'along' | 'listen'} mode
 * @param {'ready' | 'countin' | 'playing' | 'paused' | 'finished'} state
 * @param {object} [facts]
 * @param {number} [facts.tempo]  the fraction of the written tempo play-along runs at
 * @param {number} [facts.bpm]  the beats a minute this makes where play starts
 * @param {boolean} [facts.cut=false]  play stopped because the browser took the sound away
 * @returns {string} such as '60%, 70 BPM. You are counted in.'; '' where the sign has nothing to add
 */
export function stateLine(mode, state, { tempo, bpm, cut = false } = {}) {
  if (state === 'paused' && cut) return 'The sound was interrupted. Press Continue.';
  if (state === 'paused') return mode === 'listen' ? 'Paused.' : 'Paused. Nothing is counted.';
  if (state === 'ready' && mode === 'along') return `${Math.round(tempo * 100)}%, ${bpm} BPM. You are counted in.`;
  if (state === 'ready' && mode === 'listen') return 'Press play to hear it.';
  if (state === 'finished' && mode === 'listen') return 'The end. Play starts it again.';
  return '';
}

/**
 * The notice when the address of the page was to be copied, for a browser that gives it a microphone.
 * @param {boolean} done  it has been; otherwise the person has to do it by hand
 * @returns {{ text: string, short: string }}
 */
export function copiedNotice(done) {
  return done
    ? { text: 'Copied. Now paste it into your browser.', short: 'Copied. Now paste it.' }
    : { text: 'It could not be copied. Select the address and copy it.', short: 'Not copied. Select it below.' };
}

/**
 * The line of the sign while the browser asks the person whether the page may have the input. (On a phone the sign has
 * room for the first sentence only.)
 * @param {'mic' | 'midi'} input
 * @param {boolean} [byClaude=false]  it is not the browser that asks, but the page around this one (host.js)
 * @returns {string}
 */
export function askingLine(input, byClaude = false) {
  return `Allow the ${input === 'midi' ? 'MIDI keyboard' : 'microphone'}. ${byClaude ? 'Claude' : 'The browser'} is asking.`;
}

// Each begins with the word the sign shows for that state. The sign does not write it twice, but the line is also
// what a screen reader is told.
const DEAF_LINES = Object.freeze({
  'no-midi-keyboard': 'No keyboard. Plug one in. It is used at once.',
  'no-sound': 'No sound. It may be muted. More in the menu.',
  interrupted: 'Interrupted. Muted, or in a call. It goes on when that ends.',
  recovering: 'Reconnecting. The microphone stopped. One moment.',
});

/**
 * The line of the sign while the input hears nothing at all.
 * @param {string} code  the code of one of its warnings, or its status
 * @returns {string} '' for a warning or a status with which it still hears
 */
export function deafLine(code) {
  return Object.hasOwn(DEAF_LINES, code) ? DEAF_LINES[code] : '';
}

/**
 * What a passing notice says.
 * @typedef {object} NoticeWords
 * @property {string} text
 * @property {string} short  the same in so few words that they stand on one line of a phone: sheet music goes on right under it
 */

/**
 * That the browser does not keep the screen on, and what helps: in the menu for as long as it is so.
 * @returns {string}
 */
export function darkLine() {
  return 'The screen may go dark here. Set a longer screen time-out.';
}

/**
 * The passing notice of the same, once.
 * @returns {NoticeWords}
 */
export function darkNotice() {
  const text = 'The screen may go dark.';
  return { text, short: text };
}

/**
 * The passing notice when the numbers of the fingers are seen for the first time.
 * @returns {NoticeWords}
 */
export function fingersNotice() {
  return {
    text: 'The small numbers are fingers: 1 is the thumb, 5 the little finger. You can switch them off in the menu.',
    short: 'Small numbers: 1 is the thumb.',
  };
}

/**
 * The passing notice, once, for somebody who has practised here when nothing was recorded yet.
 * @returns {NoticeWords}
 */
export function recordingNotice() {
  return {
    text: 'What you play is now recorded on this device, so that you can hear it again. You can switch that off in the menu.',
    short: 'Now recorded on this device.',
  };
}

/**
 * A stretch of bars as a title.
 * @param {number} first  first bar number (0 is a pickup bar)
 * @param {number} last  last bar number
 * @returns {string} 'Bar 7', 'Bars 7 to 8', 'Pickup', 'Pickup to bar 2'
 */
export function barsTitle(first, last) {
  if (first === last) return first === 0 ? 'Pickup' : `Bar ${first}`;
  return first === 0 ? `Pickup to bar ${last}` : `Bars ${first} to ${last}`;
}

/**
 * The place practice begins at, as the start page names it.
 * @param {string} section  name of the section; may be empty. The parts of a song that names none are called by their
 *   bars ('Bars 9\u201316'), and then the bar alone says it
 * @param {number} bar  bar number (0 is a pickup bar)
 * @returns {string} 'Verse 1 \u00b7 Bar 12'
 */
export function placeTitle(section, bar) {
  return [/^Bars \d/.test(section) ? '' : section, barsTitle(bar, bar)].filter(Boolean).join(' \u00b7 ');
}

/**
 * A stretch of bars as the song map writes it, with an en dash. A pickup bar is not counted: a section that
 * starts in it starts at bar 1.
 * @param {number} first
 * @param {number} last
 * @returns {string} '1\u20139', or '5' for a single bar
 */
export function barsSpan(first, last) {
  const from = Math.max(1, first);
  const to = Math.max(from, last);
  return from === to ? String(from) : `${from}\u2013${to}`;
}

/**
 * The label of a bar under the marked part of the summary.
 * @param {number} bar
 * @returns {string} the number, or 'P' for a pickup bar
 */
export function barLabel(bar) {
  return bar === 0 ? 'P' : String(bar);
}

/**
 * What went on at a hard spot, as the summary lists it: the two things that happened most, in a fixed order.
 * @param {{ moved?: number, unconfirmed?: number, missed?: number, wrong?: number, late?: number, early?: number }} counts
 * @param {'mic' | 'midi' | 'keys'} input  what judged it: a step the microphone missed was not heard, which is not to
 *   say that it was not played
 * @returns {string} '4 moved on \u00b7 1 not confirmed'
 */
export function spotText(counts, input) {
  const bits = [];
  if (counts.moved) bits.push(`${counts.moved} moved on`);
  if (counts.unconfirmed) bits.push(`${counts.unconfirmed} not confirmed`);
  if (counts.missed) bits.push(`${counts.missed} ${input === 'mic' ? 'not heard' : 'missed'}`);
  if (counts.wrong) bits.push(plural(counts.wrong, 'wrong key', 'wrong keys'));
  if (counts.late) bits.push(`${counts.late} late`);
  if (counts.early) bits.push(`${counts.early} early`);
  return bits.slice(0, 2).join(' \u00b7 ');
}

/**
 * The passing notice when a looped stretch comes round.
 * @param {object} facts
 * @param {number} facts.pass  which time round this was, from 1
 * @param {number} facts.confirmed  steps confirmed in it
 * @param {number} facts.steps  steps of the stretch
 * @returns {NoticeWords} 'Round 2: 14 of 16 confirmed.', 'Round 2: 14 of 16.'
 */
export function roundNotice({ pass, confirmed, steps }) {
  const count = `Round ${pass}: ${confirmed} of ${steps}`;
  return { text: `${count} confirmed.`, short: `${count}.` };
}

// 'n cents flat' as far as it goes, or '' for a piano that is in tune or not measured.
function centsOff(cents) {
  if (!Number.isFinite(cents) || Math.abs(cents) < IN_TUNE_CENTS) return '';
  return `${plural(Math.round(Math.abs(cents)), 'cent', 'cents')} ${cents < 0 ? 'flat' : 'sharp'}`;
}

/**
 * What the app measured of the piano's tuning, for the menu.
 * @param {number | null | undefined} cents  the profile's tuningCents: negative is flat; null when not measured
 * @returns {string} 'The piano is 18 cents flat. Adjusted.', 'The piano is in tune.' or '' when not measured
 */
export function tuningLine(cents) {
  if (!Number.isFinite(cents)) return '';
  const off = centsOff(cents);
  return off ? `The piano is ${off}. Adjusted.` : 'The piano is in tune.';
}

/**
 * The same for the sound check's list of findings.
 * @param {number} cents
 * @returns {string} '18 cents flat. I have tuned my ear to it.' or 'In tune.'
 */
export function tuningFinding(cents) {
  const off = centsOff(cents);
  return off ? `${capital(off)}. I have tuned my ear to it.` : 'In tune.';
}

/**
 * What the sound check says when the keys sound the same distance away from where they are.
 * @param {number} semitones  how far too high; negative when too low
 * @returns {string} 'I hear the keys a semitone too high. If your piano can transpose, set that to 0.'
 */
export function transposedFinding(semitones) {
  const far = Math.abs(semitones) === 1 ? 'a semitone' : plural(Math.abs(semitones), 'semitone', 'semitones');
  const way = semitones > 0 ? 'high' : 'low';
  return `I hear the keys ${far} too ${way}. If your piano can transpose, set that to 0.`;
}

/**
 * What the sound check says about the bottom of the keyboard.
 * @param {object} facts
 * @param {number} facts.midi  the lowest key that was asked for
 * @param {'done' | 'missed' | 'now' | 'todo'} facts.state  how it went
 * @param {number} facts.tries  unsure or wrong tries it took
 * @param {Naming} [facts.naming]
 * @returns {string} 'Low B\u266d was faint.', 'Low notes come through.' or '' while it has not been played
 */
export function lowNotesFinding({ midi, state, tries, naming = {} }) {
  if (state === 'missed') return `Low ${keyLabel(midi, naming)} was not heard. Move the device nearer the low keys.`;
  if (state === 'done') return tries > 0 ? `Low ${keyLabel(midi, naming)} was faint.` : 'Low notes come through.';
  return '';
}

/**
 * What the sound check says about how loud the piano arrives.
 * @param {'none' | 'quiet' | 'good' | 'loud'} zone
 * @returns {string}
 */
export function levelFinding(zone) {
  if (zone === 'quiet') return 'The piano arrives quietly. Move the device closer if keys are missed.';
  if (zone === 'loud') return 'The piano arrives very loud. Move the device a little away.';
  return zone === 'good' ? 'The piano arrives at a good level.' : '';
}

/**
 * What the sound check says when the keys hardly stood out of what else is to be heard in the room.
 * @returns {string}
 */
export function roomFinding() {
  return 'There is talking or other noise in the room. Keys and chords may need a second strike. '
    + 'A quieter room or the device nearer the piano helps.';
}

/**
 * What stands under the level while the sound check runs: what to do, and once the room makes itself heard, that.
 * @param {object} facts
 * @param {boolean} facts.noisy  whether noise costs strikes
 * @param {boolean} facts.chord  whether it is the chord that is asked for
 * @returns {string}
 */
export function checkNote({ noisy, chord }) {
  if (noisy) return `${NOISE} A ${chord ? 'chord' : 'key'} may need a second strike, or a quieter moment.`;
  return `${chord ? '' : 'One key at a time. '}A lamp lights under every key the app hears.`;
}

/**
 * What the sound check says while it asks for the chord: what to strike, and after a strike that was not all of it the same as
 * practice would.
 * @param {object} facts
 * @param {Array<{ midi: number, hand: 'R' | 'L' }>} facts.keys  the keys of the chord, from low to high
 * @param {number[]} facts.have  those that count so far
 * @param {number[]} facts.missing  those not heard yet; empty when that is not known
 * @param {boolean} facts.building  whether the last strike was one key more: it is found key by key
 * @param {number} facts.tries  strikes it has cost
 * @param {Naming} [facts.naming]
 * @returns {string} 'Now a chord: all six keys at once, both hands.', 'One more: low A\u266d.' while it is found key by key,
 *   'Low A\u266d not heard. Again?' after a strike at the whole of it. The first of them is the longest
 */
export function chordAsk({ keys, have, missing, building, tries, naming = {} }) {
  const midis = keys.map((key) => key.midi);
  if (building) return buildingLine({ have, missing, keys: midis, naming });
  if (tries > 0) return unsureLine({ missing, keys: midis, naming });
  const all = keys.length === 2 ? 'both keys' : `all ${numberWord(keys.length)} keys`;
  return `Now a chord: ${all} at once${new Set(keys.map((key) => key.hand)).size > 1 ? ', both hands' : ''}.`;
}

/**
 * How the sound check ended.
 * @param {object} facts
 * @param {number} facts.keys  how many keys it asked for
 * @param {string[]} facts.lost  the names of those that were not heard
 * @param {'done' | 'missed' | null} facts.chord  how the chord went; null when none was asked for
 * @returns {string} '4 of 4 keys and the chord heard.', '4 of 4 keys heard, but not this chord.', '3 of 4 keys heard. Not heard:
 *   A\u266d and the chord.'
 */
export function checkedLine({ keys, lost, chord }) {
  const count = `${keys - lost.length} of ${plural(keys, 'key', 'keys')}`;
  if (chord === 'missed' && !lost.length) return `${count} heard, but not this chord.`;
  const which = lost.length === keys ? [] : [...lost, ...(chord === 'missed' ? ['the chord'] : [])];
  return `${count}${chord === 'done' ? ' and the chord' : ''} heard.${which.length ? ` Not heard: ${listOf(which)}.` : ''}`;
}

/**
 * What the sound check found of the chord it asked for.
 * @param {object} facts
 * @param {Array<{ midi: number, hand: 'R' | 'L' }>} facts.keys  its keys, from low to high
 * @param {'done' | 'missed' | 'now' | 'todo'} facts.state  how it went
 * @param {number[]} facts.lost  the keys that came through at none of its strikes; empty when that is not known
 * @param {Naming} [facts.naming]
 * @returns {string} 'The chord came through.', 'The left hand\'s low A\u266d did not come through. Play the left hand as firmly
 *   as the right, or move the device nearer the low keys.' or '' while it is not over
 */
export function chordFinding({ keys, state, lost, naming = {} }) {
  if (state === 'done') return 'The chord came through.'; // no number: a key may be taken as heard that was not struck
  if (state !== 'missed') return '';
  const gone = keys.filter((key) => lost.includes(key.midi));
  if (!gone.length || gone.length === keys.length) {
    return 'The chord did not come through as a whole. Strike all its keys at once, and hold them a moment.';
  }
  const lead = (what) => `${what} did not come through.`;
  const named = (among) => (gone.length > 3
    ? `${numberWord(gone.length)} of ${numberWord(among.length)} keys`
    : listOf(gone.map((key) => placedLabel(key.midi, among.map(({ midi }) => midi), naming))));
  const { hand } = gone[0];
  const same = keys.filter((key) => key.hand === hand);
  // One hand's keys are lost and the other's are not: the two are not equally loud, or only one was played.
  if (same.length === keys.length || gone.some((key) => key.hand !== hand)) {
    return `${lead(capital(named(keys)))} Strike every key as firmly as the others, or move the device nearer.`;
  }
  const [side, other, end] = hand === 'L' ? ['left', 'right', 'low'] : ['right', 'left', 'high'];
  if (gone.length === same.length) {
    return `${lead(`The ${side} hand`)} Play it as firmly as the ${other}, or move the device nearer the ${end} keys. `
      + 'To play with one hand alone, choose it in the menu.';
  }
  return `${lead(`The ${side} hand's ${named(same)}`)} Play the ${side} hand as firmly as the ${other}, or move the device `
    + `nearer the ${end} keys.`;
}

/**
 * The one line the menu shows when nothing can be kept between visits.
 * @param {'ok' | 'missing' | 'full'} status  as store.js reports it
 * @returns {string} '' when storage works
 */
export function storageLine(status) {
  if (status === 'missing') return 'This browser keeps nothing for this page. Settings last until the page is closed.';
  if (status === 'full') return 'The browser has no room left to save. Some things last only until the page is closed.';
  return '';
}

/**
 * One readable sentence (or two short ones) for a MIDI file that could not be used. Never a stack, never a
 * message that was not written for a person: only the plain Errors the song modules throw are passed on.
 * @param {*} error  whatever was thrown, or one of the codes 'too-large', 'unreadable' and 'too-many'
 * @returns {string}
 */
export function importErrorLine(error) {
  if (error === 'too-large') return 'That file is too big to be a piano piece.';
  if (error === 'unreadable') return 'That file could not be read.';
  if (error === 'too-many') return 'No more songs can be kept. Delete some first.';
  const plain = error instanceof Error && error.constructor === Error && typeof error.message === 'string' ? error.message : '';
  const message = plain.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (/^Not a MIDI file/.test(message)) return 'That is not a MIDI file. Choose a file that ends in .mid or .midi.';
  if (/^Truncated MIDI file/.test(message)) return 'That MIDI file is incomplete. Try exporting or downloading it again.';
  if (/^Corrupt MIDI file/.test(message)) return 'That MIDI file is damaged and cannot be read.';
  if (!message || /^parseMidi|^Invalid song/.test(message)) return 'That file could not be used.';
  return message.length > MAX_SENTENCE ? `${message.slice(0, MAX_SENTENCE - 1)}\u2026` : message;
}

/**
 * A title as it is kept and shown: one line, without characters that cannot be seen, cut to 80.
 * @param {*} text  what a person has typed, or anything that was stored
 * @returns {string} '' when nothing is left, or when it was no text
 */
export function cleanTitle(text) {
  const line = onlySeen((typeof text === 'string' ? text : '').replace(CONTROLS, ' ')).replace(/\s+/g, ' ').trim();
  return line.slice(0, MAX_TITLE).replace(/[\ud800-\udbff]$/, '').trim(); // (nor is a character of two halves cut in two)
}

/**
 * A title for a song, from the name of its file.
 * @param {*} fileName  as the browser gives it; anything else gives the default
 * @returns {string} the name without its ending, as cleanTitle leaves it; 'Your song' when nothing is left
 */
export function titleFromFileName(fileName) {
  const name = typeof fileName === 'string' ? fileName : '';
  return cleanTitle(name.replace(/\.(mid|midi|kar|smf|rmi)$/i, '').replaceAll('_', ' ')) || 'Your song';
}

const isRefused = ({ as }) => as === 'refused';
const unusableLine = (count) => `${plural(count, 'file', 'files')} could not be used.`;
const NOT_KEPT = 'Not kept in this browser.';

/**
 * What came of several files, as far as they could be used.
 * @param {import('./library.js').Taken[]} taken
 * @returns {string} '3 songs added. 1 was there already.'; '' when none could be used
 */
export function addedLine(taken) {
  const added = taken.filter(({ as }) => as === 'added');
  const known = taken.filter(({ as }) => as === 'known').length;
  const loose = added.filter(({ kept }) => !kept);
  const said = [];
  if (added.length) said.push(`${plural(added.length, 'song', 'songs')} added.`);
  if (loose.length) {
    const alone = added.length === 1;
    const all = loose.length === added.length;
    const some = `${loose.length} of them`;
    if (loose.some(({ full }) => full)) said.push(`There was no room to keep ${alone ? 'it' : all ? 'any of them' : some}.`);
    else said.push(alone ? 'It could not be kept.' : all ? 'None of them could be kept.' : `${some} could not be kept.`);
    said.push(`${loose.length === 1 ? 'It stays' : 'They stay'} until the page is closed.`);
  }
  if (known) said.push(`${added.length ? plural(known, 'was', 'were') : plural(known, 'song was', 'songs were')} there already.`);
  return said.join(' ');
}

/**
 * Which files could not be used, and why the first of them could not.
 * @param {import('./library.js').Taken[]} taken
 * @returns {string} the reason alone for a file that was opened alone; '2 files could not be used. notes.txt: That is not a MIDI
 *   file.' otherwise; '' when all of them could be used
 */
export function refusedLine(taken) {
  const refused = taken.filter(isRefused);
  if (!refused.length) return '';
  const why = importErrorLine(refused[0].error);
  if (taken.length === 1) return why;
  const name = cleanTitle(refused[0].name);
  return `${unusableLine(refused.length)} ${name ? `${name}: ` : ''}${why}`;
}

// Of several: how many. A notice is gone in seconds, so which of them could not be used, and why, is left to refusedLine where
// others could. The short words are about what nobody expects: that a song is not kept, or else that a file is none.
function severalNotice(taken) {
  const said = addedLine(taken);
  const added = taken.filter(({ as }) => as === 'added');
  const loose = added.filter(({ kept }) => !kept);
  const refused = taken.filter(isRefused).length;
  const text = said && refused ? `${said} ${unusableLine(refused)}` : said || refusedLine(taken);
  let short = text.slice(0, text.indexOf('.') + 1);
  if (loose.length) short = loose.some(({ full }) => full) ? 'No room to keep them all.' : NOT_KEPT;
  else if (refused) short = added.length ? `${added.length} added. ${refused} could not be used.` : unusableLine(refused);
  return { text, short };
}

/**
 * The passing notice after files have been opened.
 * @param {import('./library.js').Taken[]} taken
 * @returns {NoticeWords} for a file that was opened alone what has become of it, for several how many
 */
export function openedNotice(taken) {
  if (taken.length > 1) return severalNotice(taken);
  const [one] = taken;
  if (isRefused(one)) return { text: refusedLine(taken), short: 'That file could not be used.' };
  if (one.as === 'known') return { text: 'This one was in Songs already.', short: 'In Songs already.' };
  if (!one.kept) {
    const stays = 'The song stays until the page is closed.';
    if (one.full) return { text: `There was no room to keep it. ${stays}`, short: 'No room to keep it.' };
    return { text: `It could not be kept. ${stays}`, short: NOT_KEPT };
  }
  if (one.lyrics) return { text: 'Kept in Songs, with its lyrics.', short: 'Kept, with its lyrics.' };
  return { text: 'Kept in Songs.', short: 'Kept in Songs.' };
}

/**
 * What the page says of the songs that are kept in the browser when it does not give them.
 * @returns {string}
 */
export function missedLine() {
  return 'The songs in this browser could not be read. Reload the page to try again.';
}

/**
 * The notice when a song of the list was chosen and could not be put on the stand.
 * @param {'unreadable' | 'gone' | 'missed'} why  what is kept of it is no song; another tab has deleted it; the browser gives nothing
 * @returns {NoticeWords}
 */
export function unopenedNotice(why) {
  if (why === 'missed') return { text: missedLine(), short: 'Reload the page to try again.' };
  if (why === 'gone') return { text: 'That song is not here any more.', short: 'That song is gone.' };
  return { text: 'That song cannot be read any more. Open its file again, or delete it.', short: 'That song cannot be read.' };
}

/**
 * The notice when a change to a song or to a recording could not be written down.
 * @param {'title' | 'deleted' | 'name' | 'take' | 'takes'} what  the new title of a song, or that one is deleted; the name of a
 *   recording, that one is deleted, or that several are
 * @returns {NoticeWords}
 */
export function unsavedNotice(what) {
  if (what === 'title') return { text: 'The new title could not be saved.', short: 'The title is not saved.' };
  if (what === 'name') return { text: 'The name could not be saved.', short: 'The name is not saved.' };
  if (what === 'takes') return { text: 'The recordings could not be deleted.', short: 'They could not be deleted.' };
  return { text: `The ${what === 'take' ? 'recording' : 'song'} could not be deleted.`, short: 'It could not be deleted.' };
}

/**
 * Why a song has no lyrics to show, under the switch for them.
 * @param {boolean} wereLeftOut  it was opened with a version of the page that did not read them
 * @returns {string}
 */
export function noLyricsLine(wereLeftOut) {
  return wereLeftOut ? 'They were left out when it was opened. Open its file again to see them.' : 'None were found in its file.';
}

const UNTIL_CLOSED = 'It can be heard until this page is closed.';
const TAKES_NOTES = Object.freeze({
  none: 'This browser keeps no recordings. What you play can be heard again until this page is closed.',
  full: `There was no room for the last recording. ${UNTIL_CLOSED}`,
  half: 'Only the beginning of the last recording could be kept. All of it can be heard until this page is closed.',
  named: 'Only recordings with a name are left, and they fill the room there is. Delete one, and new ones are kept again.',
  failed: `The last recording could not be saved. ${UNTIL_CLOSED}`,
});

/**
 * Why recordings cannot be kept, or what of the last one could not be, over the list of them.
 * @param {'' | 'none' | 'full' | 'half' | 'named' | 'failed'} why  this browser keeps none; there was no room for the last one, or
 *   only for its beginning; those that have a name fill all the room; it could not be written down. '' where all is well
 * @param {boolean} [older=false]  some of those that could not be kept have gone from memory too
 * @returns {string} '' where there is nothing to say
 */
export function takesNoteLine(why, older = false) {
  if (!Object.hasOwn(TAKES_NOTES, why)) return '';
  const gone = older ? ' The oldest that could not be kept have gone already: about 40 minutes of them can be held.' : '';
  return TAKES_NOTES[why] + gone;
}

/**
 * The notice when a new recording is not kept because those that have a name fill the room.
 * @returns {NoticeWords}
 */
export function fullOfNamesNotice() {
  return {
    text: 'The new recording is not kept: only those with a name are left. Delete one under Recordings in the menu.',
    short: 'No room for the new recording.',
  };
}

/**
 * The notice when a recording was chosen and cannot be heard.
 * @param {'newer' | 'unreadable' | 'gone' | 'missed'} why  a later version of the page has written it; what is kept of it is no
 *   recording; it has been deleted; the browser gives nothing
 * @returns {NoticeWords}
 */
export function unheardNotice(why) {
  if (why === 'newer') {
    const text = 'That recording was made with a newer version of this page. Reload the page to hear it.';
    return { text, short: 'Reload the page to hear it.' };
  }
  if (why === 'missed') {
    const text = 'The recordings in this browser could not be read. Reload the page to try again.';
    return { text, short: 'Reload the page to try again.' };
  }
  if (why === 'gone') return { text: 'That recording is not here any more.', short: 'That recording is gone.' };
  return { text: 'That recording cannot be read any more.', short: 'That recording cannot be read.' };
}

// A length or a day stands among other facts, and a line may end between two of them, but not within one.
const unbroken = (words) => words.replaceAll(' ', '\u00a0');

/**
 * How long something is.
 * @param {number} seconds
 * @returns {string} '48 s', '1 min 24 s', '2 min', '1 h 2 min', with no-break spaces. From an hour on the seconds are left out
 */
export function lengthWords(seconds) {
  const whole = Math.max(0, Math.round(seconds));
  if (whole >= 3600) {
    const minutes = Math.floor(whole / 60);
    return unbroken([`${Math.floor(minutes / 60)} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(' '));
  }
  const [minutes, rest] = [Math.floor(whole / 60), whole % 60];
  return unbroken([minutes && `${minutes} min`, (rest || !minutes) && `${rest} s`].filter(Boolean).join(' '));
}

const twoFigures = (number) => String(number).padStart(2, '0');

/**
 * The time of day, on the clock of the device.
 * @param {number} at  milliseconds since 1970
 * @returns {string} '18:42', '08:05'
 */
export function timeWords(at) {
  const time = new Date(at);
  return `${twoFigures(time.getHours())}:${twoFigures(time.getMinutes())}`;
}

// Which day something was, in the calendar of the device: 'today', 'yesterday', or '' for any other.
function nearDay(at, now) {
  const [day, today] = [new Date(at), new Date(now)];
  const isSame = (other) => day.toDateString() === other.toDateString();
  if (isSame(today)) return 'today';
  return isSame(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)) ? 'yesterday' : '';
}

// '19 December', with the year where that is not the one of `now`.
function dateWords(at, now) {
  const day = new Date(at);
  const year = day.getFullYear();
  return `${day.getDate()} ${MONTHS[day.getMonth()]}${year === new Date(now).getFullYear() ? '' : ` ${year}`}`;
}

/**
 * A day as a heading, in the calendar of the device.
 * @param {number} at  milliseconds since 1970
 * @param {number} now  likewise
 * @returns {string} 'Today', 'Yesterday', 'Saturday 19 December', or 'Friday 19 December 2025' in another year than that of `now`
 */
export function dayTitle(at, now) {
  return capital(nearDay(at, now)) || `${DAYS[new Date(at).getDay()]} ${dateWords(at, now)}`;
}

/**
 * A day in few letters, beside the word that says that something is heard again.
 * @param {number} at  milliseconds since 1970
 * @returns {string} '19 Dec', with a no-break space
 */
export function dayShort(at) {
  const day = new Date(at);
  return unbroken(`${day.getDate()} ${MONTHS[day.getMonth()].slice(0, 3)}`);
}

/**
 * What the list of the recordings holds, in one line: how many there are of the song on the stand, and from when the last one is.
 * @param {{ takes: Array<{ at: number }>, room: { count: number, songs: number }, now: number }} menu  the menu of the Model
 * @returns {string} '5 of this song, the last one today at 18:42', '1 of this song, made on 19 December', or, where there is none,
 *   'None of this song yet, 12 of other songs'
 */
export function takesLine({ takes, room, now }) {
  if (!takes.length) {
    const others = room.count > 0 ? `, ${room.count} of ${room.songs === 1 ? 'another song' : 'other songs'}` : '';
    return `None of this song yet${others}`;
  }
  const [{ at }] = takes;
  const near = nearDay(at, now);
  const when = near ? `${near} at ${timeWords(at)}` : `on ${dateWords(at, now)}`;
  return `${takes.length} of this song, ${takes.length === 1 ? 'made' : 'the last one'} ${when}`;
}

/**
 * Trouble with a MIDI keyboard, worded like the microphone's troubles in mic.js.
 * @param {'midi-unsupported' | 'midi-refused'} code
 * @returns {{ code: string, message: string, hint: string, detail: string }}
 */
export function midiTrouble(code) {
  if (code === 'midi-refused') {
    return {
      code,
      message: 'The MIDI keyboard was not allowed.',
      hint: 'Try again and choose Allow. If nothing asks you, allow MIDI devices for this site in the browser.',
      detail: '',
    };
  }
  return {
    code: 'midi-unsupported',
    message: 'This browser cannot use a MIDI keyboard on this page.',
    hint: 'Chrome, Edge and Firefox can. The microphone and the keys on the screen do without it.',
    detail: '',
  };
}

/**
 * The warning shown while MIDI is allowed and no keyboard is connected.
 * @returns {{ code: string, message: string }}
 */
export function noKeyboardWarning() {
  return { code: 'no-midi-keyboard', message: 'No MIDI keyboard is connected. Plug one in and it is used at once.' };
}

/**
 * Trouble starting sound at all, for an input that needs none of the microphone's wording.
 * @returns {NoticeWords} the passing notice shown when the app has to stay silent
 */
export function silentNotice() {
  return { text: 'This browser gives no sound. The rest works.', short: 'No sound in this browser.' };
}

/**
 * The notice when the hands asked for have nothing to play in a song.
 * @param {'right' | 'left'} hands
 * @returns {NoticeWords} 'This song has no left hand. Showing both.', 'No left hand in this song.'
 */
export function emptyHandNotice(hands) {
  return { text: `This song has no ${hands} hand. Showing both.`, short: `No ${hands} hand in this song.` };
}

/**
 * The notice when the hand asked for has nothing to play in the bars that were looped.
 * @param {'right' | 'left'} hands
 * @param {number} first  first of the bars
 * @param {number} last
 * @returns {NoticeWords} 'Bar 11: no left hand. Looping the section.', 'Bar 11: no left hand.'
 */
export function emptyBarsNotice(hands, first, last) {
  const short = `${barsTitle(first, last)}: no ${hands} hand.`;
  return { text: `${short} Looping the section.`, short };
}

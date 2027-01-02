/**
 * view-sign.js: the sign. The blocks of the practice screen that are lettered in words: the place line (where in the
 * song play is), the listening sign (what the app hears, what it makes of it, and its one line of message), the
 * controls, and the block in which play is counted in.
 *
 * createSign(roots, { onAction }) -> { update(state), heard({ level, notes }), destroy() }
 * - `roots`: `{ place, sign, controls, count }`, four empty elements that the view has placed at the Layout's rectangles
 *   of these names. The sign fills them and sets data attributes and classes on them; their inline style is the view's.
 *   `roots.count` lies where the listening sign is, and the view shows it only while play is counted in.
 * - `onAction(action)` is all that leaves it: `{ type: 'back' }`, `{ type: 'pause' }`, `{ type: 'main' }` and
 *   `{ type: 'menu', open: true }` from the controls, while one hand is offered `{ type: 'set', key: 'hands', value }` and
 *   `{ type: 'both-hands' }`, and in a replay `{ type: 'forward' }` and `{ type: 'replay', open: false }`;
 *   `{ type: 'section', index }` from the song map and `{ type: 'seek', step }` from the bars.
 * - `update(state)` shows a state: `state.model` is the Model (./model.js), of which the sign reads `practice`,
 *   `settings`, `input` and `replay`, in a replay with what was played on then as its input; `state.layout` the Layout
 *   (view-layout.js) and `state.display` the Display (view-data.js), the same objects for as long as nothing in them changes.
 * - `heard({ level, notes })` comes 10 to 20 times a second while an input listens: `level` in dBFS (-120 is silence),
 *   `notes` `[{ midi, strength 0..1 }]`, strongest first. It moves the lamp, the meter and the names after 'Hears',
 *   by classes, transforms and opacity; the names change at most four times a second.
 *
 * What the player can rely on:
 * - The message line is the only live region of the practice screen (aria-live="polite"): nothing else in any of its parts
 *   announces itself. (A page and a sheet over it tell what passes, the first page and the songs what came of files.) So the
 *   controller's sentences say the state too ('Paused. Nothing is counted.'), and a first sentence that is the state word is
 *   for the ear alone. The words of a message are the controller's and are shown as they are.
 * - Every verdict has a word and a shape of its own; colour only says it again. Nothing is set under 25 px but 'Done' on the
 *   narrowest phones, which is read while nobody plays: 22 px.
 * - Play-along says early, late and missed for about a second, where the state word stands, and nothing of a step in
 *   time. What the microphone gave no sign of was not heard, which is not to say that it was not played.
 * - The mark of the step before is gone within half a second of a key of the present one being heard.
 * - Where a clock runs, or will, the sign says how fast: always before the start, after it when that is not the tempo of
 *   the song.
 * - One tap stops play, and a tap on the same place goes on. Where a clock runs, the big button is 'Pause' itself. In
 *   Follow it is 'I played it', and Pause a button beside it (the Layout's `controls.pause`); once paused, the big one
 *   says 'Continue' and takes the room of both (`controls.whole`).
 * - Paused, the lamp is out and the meter with it, since nothing is counted. The microphone may go on hearing: somebody who
 *   has paused to answer the telephone does not see their own voice on it.
 * - 'I played it' is an outline, the way out, for as long as nothing is wrong or in doubt, and a block of ink, the way
 *   on, when something is. A tap on the big button is never lost: one that comes while the input is still starting
 *   counts as soon as it listens, so the button looks then as it always does.
 * - One hand alone is offered (`practice.offer`) in the line of message, and the two answers take the place of Back, Pause and
 *   the big button, or in a column of the last two: they are as large as that one. The no lies where 'I played it' was. Menu
 *   stays where it is.
 * - While play runs, sections and bars narrower than a finger take no taps: a hand that brushes the edge of the screen
 *   does not lose the place.
 * - In a replay (`model.replay`) the word is 'Replay', of a recording with the day it is of, and in the place of the tempo a clock
 *   runs. Nothing says that anything is listening, for nothing is. What the app said then stands in the line of message, and
 *   there also what play-along says of a step, whose place the word has. The controls are five: back a bar, hold and go on,
 *   on a bar, 'Done' and the menu, which has to go where five buttons have no room. Every section and bar takes taps.
 *
 * How it is built. Everything that can be decided without a document is a function of this file with a test of its own:
 * what the state word is (signWord, signFacts), what the clock of a replay says (clockText), what the big button says
 * (mainButton), how the bars of a section are filled (barCells), which sections lie behind (mapStates), how many segments of
 * the meter a level lights (meterLit, lampScale), which names follow 'Hears' (heardNames), where the sentences of a message end
 * (sentences) and how many of them its lines hold (sentencesFit), and how each line is set out in the width it has (placePlan,
 * cellsPlan, signMetrics, wordRowPlan, replayRowPlan, countPlan, fitButtonLabel, buttonPlan, buttonPlans, answerSeats,
 * replaySeats).
 *
 * The widths of the labels are not known before the browser has set them (the label face differs from device to
 * device), so they are measured, and with them every character a sentence is written in: once for a layout and a chart,
 * when either changes, never on a step. The plans are made from those widths; after that a step changes classes, a few
 * texts and transforms, and writes only what differs from what is on show.
 */

import { CAP_HEIGHT, iconSvg, nameSvg, nameWidth, sentenceHtml, STATUS_ICON, textHtml } from './view-glyphs.js';
import { COUNT_AIR, MIN_CONTROL, MIN_TEXT, rectIn } from './view-layout.js';
import { dayShort } from './words.js';

// ---------------------------------------------------------------- numbers of the drawing

const METER_SEGMENTS = 10;
const METER_SHORT = 6; // where the row is short the meter keeps six of its segments
const METER_FLOOR = -58; // dBFS at which the meter shows nothing; a firm note at arm's length arrives at -35 to -15
const METER_SPAN = 60; // dB from nothing to every segment lit: the last two of ten light above -10, where a piano clips
const METER_SEGMENT = 5; // px
const METER_GAP = 2;
const LIVE_MOST = 3; // names shown after 'Hears'
const LIVE_MS = 250; // they change at most four times a second
const SAID_MS = 1000; // how long play-along says what became of a step
const PIPS_MOST = 8;
const ROW_GAP = 9; // between the things of the sign's word row
const CHIP_GAP = 5;
const CLOSE = { gap: 6, chipGap: 4 }; // the same two where only that makes room for the names of the keys that were heard
const MARK = 14; // the mark of one key of a chord: a square for the left hand, a disc for the right
const ICON = 22; // the mark inside a state word
const ICON_GAP = 8;
const BLOCK_PAD = 9; // inside a state word that is a block, left and right
const BLOCK_BORDER = 3;
const POINT = 12; // the point of the blocks 'Early' and 'Late', as in view-sign.css
const TAP_LEAST = 24; // narrower than this, a section or a bar takes no taps while play runs
const MAP_GAP = 2;
const MAP_PITCH = 7; // the song map without letters: a cell of 5 px and a gap for every section, or wider
const MAP_PITCH_MOST = 14;
const MAP_LETTER_BOX = 10; // what a lettered cell of the map adds to its letter: two borders of 2 and 3 px of air each side
const TRACK_MIN = 40; // a track (a map or the bars as one line) says nothing when shorter
const CELLS_MIN = 40;
const CELL_PITCH = 7; // a bar cell narrower than 5 px cannot be told from a line: the bars become one track then
const BUTTON_ICON = 28;
const BUTTON_GAP = 10;
const BUTTON_ICON_SMALL = 22; // where the mark and the label do not fit a button side by side
const BUTTON_GAP_SMALL = 8;
const BUTTON_CLEAR = 10; // px kept clear inside the edge of a button: the focus ring is drawn there
const BUTTON_LINE = 1.04; // the height of a line of its label, in em, as in view-sign.css
const ANSWERS_APART = 14; // px between two buttons of which only one is meant
const WORDED = 70; // px a button needs for a word of four letters at 25 px
const DONE_CLEAR = 5; // px free at either end of 'Done', inside its edge
const LARGER = 1.1; // letters a tenth larger are worth a second line, and the mark beside it
const SQUEEZE_MOST = 0.85; // a label is never drawn narrower than this share of its width
const BEAT_LEAST = 16; // the square of a beat in the count-in
const BEAT_MOST = 32;
// The characters sentences are written in, and the signs of note names, which are drawn. Each is measured once in the face
// of this device, so that the width a sentence needs can be added up without measuring anything while the song is played.
const TEXT_CHARS =
  ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~\u266d\u266f\u266e';

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// ---------------------------------------------------------------- what the sign says

const SOURCE_ICON = { mic: 'mic', midi: 'midi', keys: 'keys' };
const IDLE_WORD = { mic: 'Listening', midi: 'MIDI keyboard', keys: 'Screen keys' };
const LIVE_WORD = { mic: 'Hears', midi: 'MIDI', keys: 'Keys' };
// Warnings that mean nothing can be heard at all: the state word says so itself.
const CRITICAL = Object.freeze({
  'no-sound': { word: 'No sound', icon: 'micoff' },
  interrupted: { word: 'Interrupted', icon: 'micoff' },
  'no-midi-keyboard': { word: 'No keyboard', icon: 'midi' },
});
/**
 * What the sign says of a warning of the input, by the warning's code. The messages of mic.js are written for a page
 * that is read with the hands free, and the menu and the sound check show them whole; on the message line of a phone
 * no more than two or three of their words could be read. Here the first sentence fits that line at every size, and
 * the rest is shown where there is room. A code that is not listed shows its own message.
 */
export const WARNING_LINES = Object.freeze({
  'no-sound': 'It may be muted. More in the menu.',
  interrupted: 'Muted, or in a call. It goes on when that ends.',
  'no-midi-keyboard': 'Plug one in. It is used at once.',
  'processing-on': 'Filtered for speech. Notes may be missed. More in the menu.',
  'low-sample-rate': 'Low sound quality. Chords may be missed. More in the menu.',
  'lossy-path': 'It may miss notes. More in the menu.',
  'main-thread-engine': 'It may react late. More in the menu.',
  'blocks-lost': 'Some sound was lost. Close other apps.',
  'cannot-keep-up': 'Too slow to keep up. Close other apps.',
});
// How the step before is called where a mark stands for it, in follow mode (the summary's words).
const LAST_WORD = Object.freeze({ hit: 'confirmed', skipped: 'moved on by you', unconfirmed: 'not confirmed' });
// What play-along says of a step that did not come in time. A step the microphone gave no sign of may have been played.
const SAID = Object.freeze({
  early: { word: 'Early', tone: 'early' },
  late: { word: 'Late', tone: 'late' },
  miss: { word: 'Missed', tone: 'miss' },
  unheard: { word: 'Not heard', tone: 'box' },
});
const outcome = (said, source) => SAID[said === 'miss' && source === 'mic' ? 'unheard' : said];

/**
 * Every state word the sign can show, for whoever must know how wide they are (the part measures them once per
 * layout). Labels are set in capitals by the CSS; here they are written as they are read aloud.
 * @type {ReadonlyArray<string>}
 */
export const SIGN_WORDS = Object.freeze([
  'Listening', 'Hears', 'MIDI keyboard', 'MIDI', 'Screen keys', 'Keys', 'Wrong key', 'Not sure', 'Paused', 'Count in', 'The end', 'Ready',
  'Playing', 'Not listening', 'Mic trouble', 'No input', 'Starting', 'Reconnecting', 'No sound', 'Interrupted', 'No keyboard', 'Mic paused',
  'Early', 'Late', 'Missed', 'Not heard', 'Replay',
]);

/**
 * The state word of the sign: what the app is doing with what it hears, in one or two words.
 *
 * The first of these that holds decides: a count-in ('Count in'); paused ('Paused'); the end of the stretch
 * ('The end'); listen mode ('Ready' before it plays, 'Playing' while it does); no input or one that is off
 * ('Not listening'); an input in trouble ('Mic trouble', or 'No input' for another source), starting ('Starting')
 * or getting its stream back ('Reconnecting'); a warning that means nothing can be heard ('No sound',
 * 'Interrupted', 'No keyboard'); an input that is held ('Mic paused'); not started yet ('Ready'); a wrong key
 * ('Wrong key'); what play-along says of the step that has just gone by ('Early', 'Late', 'Missed', or by microphone
 * 'Not heard'); a strike the app could not make out ('Not sure'); a chord being built and plain listening,
 * which are worded by the source: 'Listening' and, while keys sound, 'Hears' for the microphone, 'MIDI
 * keyboard' and 'MIDI', 'Screen keys' and 'Keys'.
 *
 * Before all of them comes a replay: 'Replay', and of a recording from the list the day it was made. In a box it is held.
 *
 * @param {{ practice: object, settings: object, input: object, replay: object | null }} model  the Model, or these fields of it
 * @param {'' | 'early' | 'late' | 'miss'} [said]  how the step ended of which play-along has something to say now
 * @returns {{ key: string, word: string, liveWord: string, tone: 'plain' | 'box' | 'unsure' | 'bad' | 'early' | 'late' | 'miss',
 *   icon: string, lamp: boolean, live: boolean }}
 *   `key`: 'replay' | 'count' | 'paused' | 'end' | 'ready' | 'playing' | 'off' | 'trouble' | 'starting' | 'recovering' | a
 *   code of a critical warning | 'held' | 'wrong' | 'said' | 'unsure' | 'building' | 'listening'. `word`: the text.
 *   `liveWord`: what replaces it while keys sound (only with `live`). `tone`: how the word is drawn: bare, in a
 *   box, in a dashed box (the app is in doubt, or cannot hear), as a block of the wrong-key colour, as a block that
 *   points back or on, in a box of the wrong-key colour. `icon`: a key of view-glyphs.js ICONS, or ''. `lamp`:
 *   whether the lamp is lit, which is whether what is played now is heard and counted; the meter shows a level then, and
 *   only then. `live`: whether the names of the keys sounding follow the word.
 */
export function signWord({ practice, settings, input, replay }, said = '') {
  const mode = settings.mode;
  const state = practice.state;
  const source = input.source;
  const warnings = Array.isArray(input.warnings) ? input.warnings : [];
  const critical = warnings.find((warning) => Object.hasOwn(CRITICAL, warning.code));
  const hearing = mode !== 'listen' && source !== 'none' && input.status === 'listening' && !critical;
  const say = (key, word, tone, icon = '', more = {}) => ({ key, word, liveWord: '', tone, icon, lamp: false, live: false, ...more });
  if (replay) {
    const day = replay.begun ? `\u00a0\u00b7 ${dayShort(replay.begun)}` : '';
    return say('replay', `Replay${day}`, ...(state === 'paused' ? ['box', 'pause'] : ['plain', 'listen']));
  }
  if (state === 'countin' && practice.countIn) return say('count', 'Count in', 'plain', '', { lamp: hearing });
  if (state === 'paused') return say('paused', 'Paused', 'box', 'pause');
  if (state === 'finished') return say('end', 'The end', 'box');
  if (mode === 'listen') return state === 'ready' ? say('ready', 'Ready', 'box') : say('playing', 'Playing', 'plain', 'listen');
  const mark = SOURCE_ICON[source] || 'micoff';
  if (source === 'none' || input.status === 'off') return say('off', 'Not listening', 'unsure', 'micoff');
  if (input.status === 'error') {
    return source === 'mic' ? say('trouble', 'Mic trouble', 'unsure', 'micoff') : say('trouble', 'No input', 'unsure', mark);
  }
  if (input.status === 'starting') return say('starting', 'Starting', 'unsure', mark);
  if (input.status === 'recovering') return say('recovering', 'Reconnecting', 'unsure', mark);
  if (critical) return say(critical.code, CRITICAL[critical.code].word, 'unsure', CRITICAL[critical.code].icon);
  if (input.status !== 'listening') return say('held', source === 'mic' ? 'Mic paused' : 'Paused', 'box', 'pause');
  if (state !== 'playing') return say('ready', 'Ready', 'box');
  const kind = practice.verdict.kind;
  if (kind === 'wrong') return say('wrong', 'Wrong key', 'bad', 'cross', { lamp: true });
  if (said) {
    const { word, tone } = outcome(said, source);
    return say('said', word, tone, STATUS_ICON[said], { lamp: true });
  }
  if (kind === 'unsure') return say('unsure', 'Not sure', 'unsure', 'q', { lamp: true });
  const live = LIVE_WORD[source] || LIVE_WORD.mic;
  if (kind === 'building') return say('building', live, 'plain', '', { lamp: true });
  return say('listening', IDLE_WORD[source] || IDLE_WORD.mic, 'plain', '', { lamp: true, live: true, liveWord: live });
}

/**
 * The clock of a replay, in minutes and seconds, and from an hour on in hours too.
 * @param {number} at  whole seconds: how far it is
 * @param {number} seconds  how long it is
 * @returns {{ long: string, short: string }}  '0:42 of 1:24' or '1:02:09 of 1:10:00', and what it says first, which stands alone
 *   where the row is short: '0:42'
 */
export function clockText(at, seconds) {
  const two = (n) => String(n).padStart(2, '0');
  const time = (all) => {
    const [h, m, s] = [Math.floor(all / 3600), Math.floor(all / 60) % 60, all % 60];
    return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
  };
  return { long: `${time(at)} of ${time(seconds)}`, short: time(at) };
}

/**
 * Everything the listening sign shows for a Model, as plain data: the state word and what stands beside it.
 *
 * @param {{ practice: object, settings: object, input: object, replay: object | null }} model
 * @param {{ names: string[], steps: object[] }} display  view-data.js Display: the names of the keys and the
 *   hands of the step that is due
 * @param {'' | 'early' | 'late' | 'miss'} [said]  as for signWord
 * @returns {{ word: ReturnType<typeof signWord>, listens: boolean,
 *   chips: Array<{ midi: number, name: string, kind: 'have' | 'wrong', hand: 'L' | 'R' | '' }>,
 *   pending: Array<'L' | 'R' | ''>, pips: { on: number, of: number } | null, beat: { beat: number, of: number } | null,
 *   last: { status: string, icon: string, label: string } | null, tempo: string, clock: { long: string, short: string } | null,
 *   message: string, warning: { code: string, message: string, critical: boolean } | null }}
 *   `listens`: whether there is an input whose lamp and level are worth a place (not in listen mode, not without
 *   a source). `chips`: the keys of a chord that count so far ('have': while it is being built, and after a strike that
 *   could not be made out), or the keys heard instead of the step's ('wrong'), from the lowest up, each with
 *   the hand that plays it at this step ('' when neither does). `pending`: one entry for every key of the step
 *   not heard yet: the hand that plays it.
 *   `pips`: the unsure tries at this step, when the app moves on by itself after `of` of them (at most 8 are
 *   drawn). `beat`: the beat of a count-in once it has begun. `last`: in follow mode, how the step before ended, for as
 *   long as the state is 'listening' (the controller lets a key of the present step ring for up to half a second before
 *   it calls that a chord being built). `tempo`: where a clock runs or will, how fast ('60%'): always before the start,
 *   after that when it is not the tempo of the song; '' otherwise. `message`: `practice.message`. `warning`: the
 *   warning of the input to show, one that means nothing can be heard before any other, in the words of WARNING_LINES;
 *   null when there is none.
 *   In a replay there are the word, the `clock` (clockText; null otherwise) and the message, and nothing else. What play-along
 *   says of a step is a message then, where the app itself said nothing.
 */
export function signFacts({ practice, settings, input, replay }, display, said = '') {
  const word = signWord({ practice, settings, input, replay }, said);
  if (replay) {
    return {
      word, listens: false, chips: [], pending: [], pips: null, beat: null, last: null, tempo: '',
      clock: clockText(replay.at, replay.seconds),
      message: practice.message || (said ? `${outcome(said, replay.input).word}.` : ''),
      warning: null,
    };
  }
  const verdict = practice.verdict;
  const view = display.steps[clamp(practice.step, 0, display.steps.length - 1)];
  const handOf = (midi) => (view && view.L && view.L.keys.includes(midi) ? 'L' : view && view.R && view.R.keys.includes(midi) ? 'R' : '');
  const named = (keys, kind) =>
    [...new Set(Array.isArray(keys) ? keys : [])]
      .sort((a, b) => a - b)
      .map((midi) => ({ midi, name: display.names[midi] || '', kind, hand: handOf(midi) }))
      .filter((chip) => chip.name);
  let chips = [];
  let pending = [];
  if (word.key === 'building' || word.key === 'unsure') {
    chips = named(verdict.have, 'have');
    pending = (Array.isArray(verdict.missing) ? verdict.missing : []).map(handOf);
  } else if (word.key === 'wrong') {
    chips = named(verdict.wrong, 'wrong');
  }
  const tries = Math.min(verdict.of, PIPS_MOST);
  const pips = word.key === 'unsure' && verdict.of > 0 ? { on: clamp(verdict.tries, 0, tries), of: tries } : null;
  const counted = word.key === 'count' ? practice.countIn : null;
  const beat = counted && counted.beat > 0 ? { beat: counted.beat, of: Math.max(counted.of, counted.beat) } : null;
  const advance = practice.lastAdvance;
  const follow = settings.mode === 'follow';
  const last = follow && word.key === 'listening' && advance && Object.hasOwn(LAST_WORD, advance.status)
    ? { status: advance.status, icon: STATUS_ICON[advance.status], label: `Last step: ${LAST_WORD[advance.status]}` }
    : null;
  const tempo = !follow && (practice.state === 'ready' || settings.tempo !== 1) ? `${Math.round(settings.tempo * 100)}%` : '';
  const warnings = Array.isArray(input.warnings) ? input.warnings.filter((warning) => warning && warning.message) : [];
  const first = warnings.find((warning) => Object.hasOwn(CRITICAL, warning.code)) || warnings[0] || null;
  const wording = first && Object.hasOwn(WARNING_LINES, first.code) ? WARNING_LINES[first.code] : first && first.message;
  const warning = first ? { code: first.code, message: wording, critical: Object.hasOwn(CRITICAL, first.code) } : null;
  const listens = settings.mode !== 'listen' && input.source !== 'none';
  return { word, listens, chips, pending, pips, beat, last, tempo, clock: null, message: practice.message || '', warning };
}

const PLAYED = 'I played it';

/**
 * What the big button does now, and says.
 *
 * Paused: 'Continue'. Running by the clock (play-along, listen, and their count-in): 'Pause'. Follow, while it
 * listens: 'I played it', with the dashed ring when this go at the step has had a strike the app could not make
 * out (the step will end as not confirmed) and the chevrons otherwise (moved on by the player). Anything else is
 * waiting to begin: 'Play' in listen mode, 'Start' otherwise. In a replay, whatever the mode was: 'Pause', 'Continue', and once it
 * is over 'Play again'.
 *
 * @param {{ practice: object, settings: object, replay: object | null }} model
 * @returns {{ key: 'continue' | 'pause' | 'again' | 'played' | 'played-unsure' | 'play' | 'start', label: string, icon: string,
 *   solid: boolean, pause: boolean }}  `solid`: whether the button is the way on, and so a block of ink. 'I played it' is
 *   that only while a wrong or unsure verdict stands; otherwise the way on is to play. `pause`: whether Pause belongs
 *   beside it: play is on, and this button does something else than stop it
 */
export function mainButton({ practice, settings, replay }) {
  const { state, verdict } = practice;
  const say = (key, label, icon, solid = true) => ({ key, label, icon, solid, pause: label === PLAYED });
  if (replay && state === 'finished') return say('again', 'Play again', 'again');
  if (state === 'playing' || state === 'countin') {
    if (replay || settings.mode !== 'follow') return say('pause', 'Pause', 'pause');
    const result = practice.results[practice.step];
    const solid = verdict.kind === 'wrong' || verdict.kind === 'unsure';
    return result && result.unclear > 0 ? say('played-unsure', PLAYED, 'ring', solid) : say('played', PLAYED, 'skip', solid);
  }
  const waiting = state === 'paused' ? ['continue', 'Continue'] : settings.mode === 'listen' ? ['play', 'Play'] : ['start', 'Start'];
  return say(...waiting, 'tri');
}

// ---------------------------------------------------------------- where play is

/**
 * The bars of the section play is in, each with how much of it lies behind.
 *
 * A bar fills with the share of its steps that have a result (anything but 'pending'); in listen mode, where
 * nothing is judged, with the share of its steps before the one sounding. A bar without steps (the practised
 * hand rests) is full once the step before it is. Bars outside the stretch being practised (a looped spot is
 * shorter than its section) are marked, and stay empty until play comes to them.
 *
 * @param {{ sections: object[], bars: object[], steps: object[] }} display  view-data.js Display
 * @param {{ step: number, section: number, results: Array<{ status: string }>, range: { from: number, to: number } }} practice
 * @param {'follow' | 'along' | 'listen'} mode
 * @returns {{ section: number, number: number, current: number,
 *   bars: Array<{ number: number, step: number, fill: number, inRange: boolean }> }}
 *   `section`: the index of the section (`practice.section`, kept inside the song). `number`: the number of the
 *   bar play is in (0: a pickup bar); once play has run to its end, of the last bar of the stretch. `current`: the
 *   index in `bars` of that bar, or -1 when it is not in this section or play is over. `bars[i].step`: where a tap on
 *   the bar goes: its first step (for a bar without steps, the next step after it). `fill`: 0 to 1.
 */
export function barCells(display, practice, mode) {
  const lastStep = display.steps.length - 1;
  const section = clamp(Math.floor(practice.section) || 0, 0, display.sections.length - 1);
  const { barFrom, barTo } = display.sections[section];
  const { from, to } = practice.range;
  const finished = practice.step > lastStep;
  const at = clamp(finished ? to : practice.step, 0, lastStep);
  const number = lastStep >= 0 ? display.steps[at].bar : 0;
  const results = practice.results;
  const listen = mode === 'listen';
  const judged = (i) => Boolean(results[i]) && results[i].status !== 'pending';
  const passed = (i) => i >= 0 && i <= lastStep && (judged(i) || (listen && i >= from && i < practice.step));
  // The bars the stretch begins and ends in: a bar without steps belongs to the stretch when it lies between them.
  const barOf = (step) => {
    const wanted = display.steps[clamp(step, 0, lastStep)].bar;
    for (let b = barFrom; b <= barTo; b++) if (display.bars[b].number === wanted) return b;
    return display.steps[clamp(step, 0, lastStep)].section < section ? -Infinity : Infinity;
  };
  const firstBar = lastStep >= 0 ? barOf(from) : 0;
  const lastBar = lastStep >= 0 ? barOf(to) : -1;
  const bars = [];
  let current = -1;
  for (let b = barFrom; b <= barTo; b++) {
    const bar = display.bars[b];
    const count = bar.lastStep - bar.firstStep + 1;
    let fill = 0;
    if (count > 0) {
      let done = 0;
      for (let i = bar.firstStep; i <= bar.lastStep; i++) if (passed(i)) done += 1;
      fill = done / count;
    } else {
      fill = passed(bar.firstStep - 1) ? 1 : 0;
    }
    const inRange = b >= (firstBar === -Infinity ? barFrom : firstBar) && b <= (lastBar === Infinity ? barTo : lastBar);
    if (!finished && bar.number === number) current = bars.length;
    bars.push({ number: bar.number, step: clamp(bar.firstStep, 0, Math.max(0, lastStep)), fill, inRange });
  }
  return { section, number, current, bars };
}

/**
 * The song map: which sections lie behind the place of play, which one it is in, which are still to come.
 * By place, not by marks: a section someone jumped over lies behind too.
 * @param {{ sections: object[] }} display
 * @param {{ section: number }} practice
 * @returns {Array<'done' | 'current' | 'todo'>} one for every section
 */
export function mapStates(display, practice) {
  const current = clamp(Math.floor(practice.section) || 0, 0, display.sections.length - 1);
  return display.sections.map((_, index) => (index < current ? 'done' : index === current ? 'current' : 'todo'));
}

// ---------------------------------------------------------------- what is heard

/**
 * How many segments of the level meter a level lights. The meter spans 60 dB from -58 dBFS: with ten segments
 * one lights for every 6 dB, the ninth above -10 dBFS (where the attack of a piano clips); with six, one for
 * every 10 dB.
 * @param {number} level  dBFS; -120 is digital silence
 * @param {number} [segments=10]
 * @returns {number} 0 to `segments`
 */
export function meterLit(level, segments = METER_SEGMENTS) {
  if (!Number.isFinite(level) || !(segments > 0)) return 0;
  return clamp(Math.ceil(((level - METER_FLOOR) / METER_SPAN) * segments - 1e-9), 0, segments);
}

/**
 * How large the core of the lamp is drawn for a level: half its size in silence, all of it from -10 dBFS, in
 * steps of a twentieth so that a steady level changes nothing.
 * @param {number} level  dBFS
 * @returns {number} 0.5 to 1
 */
export function lampScale(level) {
  if (!Number.isFinite(level)) return 0.5;
  return 0.5 + Math.round(clamp((level - METER_FLOOR) / (-10 - METER_FLOOR), 0, 1) * 10) / 20;
}

/**
 * The names that follow 'Hears': those of the strongest keys sounding, each name once (an octave is one name),
 * at most `most` of them, set from the lowest key up so that a chord reads the same from one event to the next.
 * @param {Array<{ midi: number, strength: number }>} notes  strongest first, as a `hear` event has them
 * @param {string[]} names  the name of every key by midi number (view-data.js Display.names)
 * @param {number} [most=3]
 * @returns {string[]}
 */
export function heardNames(notes, names, most = LIVE_MOST) {
  const picked = new Map(); // name -> the lowest key heard with it
  for (const note of Array.isArray(notes) ? notes : []) {
    const name = note ? names[note.midi] : '';
    if (!name) continue;
    if (picked.has(name)) picked.set(name, Math.min(picked.get(name), note.midi));
    else if (picked.size < most) picked.set(name, note.midi);
  }
  return [...picked].sort((a, b) => a[1] - b[1]).map(([name]) => name);
}

/**
 * The sentences of a message, each for itself, so that a line too short for all of them can show whole ones.
 * A sentence ends with a full stop or a question mark that is followed by a space or by nothing.
 * @param {string} text
 * @returns {string[]} without the spaces between them; empty for an empty text
 */
export function sentences(text) {
  const all = String(text ?? '');
  const list = [];
  let from = 0;
  for (let i = 0; i < all.length; i++) {
    if ((all[i] !== '.' && all[i] !== '?') || (i + 1 < all.length && all[i + 1].trim() !== '')) continue;
    const one = all.slice(from, i + 1).trim();
    if (one) list.push(one);
    from = i + 1;
  }
  const rest = all.slice(from).trim();
  if (rest) list.push(rest);
  return list;
}

/**
 * How many sentences of a message its lines hold whole, the words running on from line to line as text does. What would
 * be cut off in the middle is better left out: the first sentence says the most, the last one the least.
 * @param {string[]} list  the sentences
 * @param {(text: string) => number} widthOf  the width of a stretch of text, px
 * @param {number} room  the width of a line, px
 * @param {number} lines
 * @param {number} [lead=0]  what stands before the first word (a mark), px
 * @returns {number} 1 or more while there is a sentence: the first is shown even where it has to be cut short
 */
export function sentencesFit(list, widthOf, room, lines, lead = 0) {
  const space = widthOf(' ');
  let line = 1;
  let at = lead;
  for (const [i, sentence] of list.entries()) {
    for (const word of sentence.split(' ')) {
      const width = widthOf(word);
      const before = at === 0 || (at === lead && i === 0) ? at : at + space;
      if (before + width <= room) {
        at = before + width;
      } else {
        line += 1;
        at = width;
      }
      if (line > lines) return Math.max(1, i);
    }
  }
  return list.length;
}

// ---------------------------------------------------------------- setting a line out in the width it has

/**
 * How the place line is set out in its width.
 *
 * On two rows the section and the song map take the upper one, the bar and its cells the lower one. A name too long
 * for its row is cut short, and then a little shorter still, so that the map keeps a place.
 *
 * On one row the boxed letter and the number of the bar are kept before anything else, then the map and a cell for
 * every bar, then the name of the section: it is there whole, for every section of the song, or for none. A song of
 * which that is still too much has, the first of these that fits: the map with its letters alone; without them; as
 * one track beside the cells; as one track alone; nothing.
 *
 * The map carries its letters only where all of them fit at 25 px with everything else. Otherwise it is a row of
 * narrow cells, a button each all the same; and where there are too many sections even for that, one track with a
 * marker, which is a picture and no control.
 *
 * @param {object} facts
 * @param {number} facts.width  of the place line, px
 * @param {number} facts.margin  px kept free at both ends (the layout's)
 * @param {1 | 2} facts.rows
 * @param {number} facts.label  size of its labels, px
 * @param {number} facts.sections  how many sections the song has
 * @param {number} facts.longest  the most bars any section has
 * @param {{ letter: number, name: number, bar: number, number: number, mapLetter: number }} facts.widths  px, measured:
 *   the box of the widest rehearsal letter, the widest section name, the widest 'Bar 12', the widest block of a
 *   bar number, the widest letter at the size the map sets them
 * @returns {{ gap: number, apart: number, name: number, bar: 'word' | 'number', barWidth: number,
 *   map: { mode: 'letters' | 'cells' | 'track', width: number } | null, cells: number }}
 *   `gap`: between two things. `apart`: between the map and the cells on one row, which must not look like one.
 *   `name`: the width of the column the name stands in, 0 for no name. `barWidth`: the width of the column of the bar.
 *   `map`: null when there is no room, or one section. `cells`: the width the bar cells share, 0 for none.
 */
export function placePlan({ width, margin, rows, label, sections, longest, widths }) {
  const gap = Math.round(label * 0.3);
  const apart = Math.round(label * 0.7);
  const room = Math.max(0, width - 2 * margin);
  const many = sections > 1;
  const lettered = sections * (widths.mapLetter + MAP_LETTER_BOX) + (sections - 1) * MAP_GAP;
  const narrow = sections * MAP_PITCH - MAP_GAP;
  const widest = sections * MAP_PITCH_MOST - MAP_GAP;
  const roomy = sections * Math.round(label * 1.5) + (sections - 1) * MAP_GAP;
  const mapOf = (mode, mapWidth) => ({ mode, width: Math.floor(mapWidth) });

  if (rows === 2) {
    const most = Math.max(0, room - widths.letter - gap);
    const name = widths.name <= most ? widths.name : Math.max(Math.round(most * 0.5), most - (many ? narrow + gap : 0));
    const left = most - name - gap;
    let map = null;
    if (many && left >= lettered) map = mapOf('letters', Math.min(left, roomy));
    else if (many && left >= narrow) map = mapOf('cells', Math.min(left, widest));
    else if (many && left >= TRACK_MIN) map = mapOf('track', Math.min(left, 160));
    const bar = widths.bar <= room / 2 ? 'word' : 'number';
    const barWidth = bar === 'word' ? widths.bar : widths.number;
    const cells = Math.floor(room - barWidth - gap);
    return { gap, apart, name, bar, barWidth, map, cells: cells >= CELLS_MIN ? cells : 0 };
  }

  // One row: [letter] name | map | cells | bar.
  const rest = room - widths.letter - gap;
  const enough = Math.max(CELLS_MIN, clamp(longest, 1, 20) * CELL_PITCH) + gap; // every bar as a cell
  const least = (many ? narrow + apart : 0) + enough;
  const name = rest - widths.name - gap - widths.number >= least ? widths.name : 0;
  const before = name ? name + gap : 0;
  const bar = rest - before - widths.bar >= least ? 'word' : 'number';
  const barWidth = bar === 'word' ? widths.bar : widths.number;
  const left = rest - before - barWidth; // what the map and the cells share
  const beside = (mapWidth) => left >= mapWidth + apart + CELLS_MIN + gap;
  let map = null;
  if (many && left >= lettered + apart + enough) map = mapOf('letters', clamp(left * 0.42, lettered, roomy));
  else if (many && beside(narrow)) map = mapOf('cells', clamp(left * 0.3, narrow, widest));
  else if (many && left >= lettered + gap) map = mapOf('letters', lettered);
  else if (many && left >= narrow + gap) map = mapOf('cells', Math.min(left - gap, widest));
  else if (many && beside(TRACK_MIN)) map = mapOf('track', clamp(left * 0.3, TRACK_MIN, 160));
  else if (many && left >= TRACK_MIN + gap) map = mapOf('track', Math.min(left - gap, 160));
  const cells = Math.floor(left - gap - (map ? map.width + apart : 0));
  return { gap, apart, name, bar, barWidth, map, cells: cells >= CELLS_MIN ? cells : 0 };
}

/**
 * How the bars of one section share the width the place line has for them.
 * @param {number} width  px (placePlan's `cells`)
 * @param {number} count  bars in the section
 * @returns {{ mode: 'cells' | 'track', gap: number, border: number } | null}  null when there is no room at all.
 *   'cells': one cell for every bar, `gap` px apart, each with a line of `border` px round it (they are 5 px wide
 *   or more). 'track': the bars would be thinner than that: one line for the whole section, filled as far as
 *   play has come.
 */
export function cellsPlan(width, count) {
  if (!(width >= CELLS_MIN) || !(count >= 1)) return null;
  if ((width + 2) / count < CELL_PITCH) return { mode: 'track', gap: 0, border: 2 };
  const gap = (width + 3) / count >= 12 ? 3 : 2;
  const cell = (width + gap) / count - gap;
  return { mode: 'cells', gap, border: cell >= 8 ? 2 : 1.5 };
}

/**
 * The heights and sizes of the listening sign.
 * @param {{ h: number, lines: 1 | 2, label: number, text: number }} sign  `layout.sign`
 * @returns {{ top: number, message: number, messageLines: 1 | 2, lamp: number, meter: number, name: number, apart: number }}
 *   `top`: height of the row of the lamp, the meter and the state word (the word's block is as tall): 1.3 of the
 *   label where the sign has the height. `message`: height of one line of the message. `messageLines`: 2 where
 *   the sign is tall enough for a second line of it under a row of 1.12 of the label or more.
 *   `lamp`: diameter of the lamp. `meter`: height of the meter. `name`: size of the drawn names of the chips
 *   (25 or more). `apart`: between two bare names, half a capital: a flat must not seem to belong to the next name.
 */
export function signMetrics({ h, lines, label, text }) {
  const message = Math.ceil(text * 1.16);
  const roomy = Math.round(label * 1.3); // the row of the word where nothing presses on it
  const snug = Math.round(label * 1.12); // the lowest it is made to give the message its second line
  const two = h - 2 * message - 4; // what two lines of message leave the row
  const messageLines = lines === 2 && two >= snug ? 2 : 1;
  const top = lines === 1 ? Math.max(label, h - 6) : messageLines === 2 ? Math.min(roomy, two) : clamp(h - message, label, roomy);
  const name = clamp(Math.round(label * 1.06), MIN_TEXT, Math.max(MIN_TEXT, Math.floor((top - 6) / 0.7776)));
  const apart = Math.ceil((name * CAP_HEIGHT) / 2);
  return { top, message, messageLines, lamp: clamp(top - 8, 20, 31), meter: clamp(top - 10, 14, 24), name, apart };
}

/**
 * What the row of the state word shows in the width it has.
 *
 * The word always. Then, while room is left, in this order: the lamp if it comes first (`lampFirst`: beside a
 * plain word the lamp is the shape that says the app listens; a word in a block is its own shape), the try pips,
 * the first sentence of the message on a one-line sign (`first`), the lamp otherwise, the rest of the share the
 * message keeps of a one-line sign (`message`), what stands at the end of the row (`last`); then the chips and the
 * level meter: the chips first, unless `prefer` is 'meter' (then the meter with six segments comes before them).
 *
 * Chips are never shown in part: three names of five would say that two keys were not heard. Either every name
 * with a mark for every key still missing; or (`compact`) a mark for every key of the chord and no names; or
 * none. Only the names that follow 'Hears' (`upTo`) are as many as fit: they are the strongest of what sounds.
 *
 * @param {object} need  px each; 0 or empty for a thing that is not wanted now
 * @param {number} need.room  the width of the row
 * @param {number} need.word  the state word, block and mark included
 * @param {number} [need.message]  the least the message keeps of the row (a one-line sign) before anything after
 *   the lamp is added
 * @param {number} [need.first]  what the first sentence of the message needs, if less than `message`: the lamp
 *   gives way to this much only
 * @param {number} [need.lamp]
 * @param {boolean} [need.lampFirst]
 * @param {number} [need.pips]
 * @param {number} [need.last]  the mark of the last step, or the tempo
 * @param {number[]} [need.names]  the width of every name chip, in order
 * @param {number} [need.marks]  how many marks of keys still missing follow the names
 * @param {number} [need.compact]  how many marks the chord is when drawn without names; 0: it is never drawn so
 * @param {boolean} [need.upTo]  the names are those after 'Hears'
 * @param {'chips' | 'meter'} [need.prefer]
 * @param {[number, number]} [need.meter]  the meter with ten segments and with six
 * @param {number} [need.gap]  between two things (9)
 * @param {number} [need.chipGap]  between two chips or marks (5), and with `upTo` between 'Hears' and the first name
 * @param {number} [need.mark]  the width of a mark (14)
 * @returns {{ lamp: boolean, pips: boolean, last: boolean, chips: 'names' | 'marks' | 'none', names: number,
 *   meter: 10 | 6 | 0 }}  `names`: how many names are shown (with 'names': all of them, or with `upTo` the first so many)
 */
export function wordRowPlan({
  room, word, message = 0, first = message, lamp = 0, lampFirst = false, pips = 0, last = 0,
  names = [], marks = 0, compact = 0, upTo = false, prefer = 'chips', meter = [0, 0], gap = ROW_GAP, chipGap = CHIP_GAP, mark = MARK,
}) {
  let left = room - word;
  const take = (width) => {
    if (!(width > 0) || left < width + gap) return false;
    left -= width + gap;
    return true;
  };
  const plan = { lamp: lampFirst && take(lamp), pips: take(pips), last: false, chips: 'none', names: 0, meter: 0 };
  const share = message > 0 ? message + gap : 0;
  const opening = message > 0 ? Math.min(Math.max(first, 0), message) + gap : 0;
  left -= opening;
  if (!lampFirst) plan.lamp = take(lamp);
  left -= share - opening;
  plan.last = take(last);
  const run = (widths) => widths.reduce((sum, width) => sum + width, 0) + (widths.length - 1) * chipGap;
  // The meter belongs to the lamp: a level beside a lamp that is not there says nothing.
  const [long, short] = plan.lamp ? meter : [0, 0];
  if (prefer === 'meter' && take(short)) plan.meter = METER_SHORT;
  if (upTo) {
    for (const width of names) {
      if (left < width + chipGap) break;
      left -= width + chipGap;
      plan.names += 1;
    }
    if (plan.names) plan.chips = 'names';
  } else if (names.length + marks > 0 && take(run([...names, ...new Array(marks).fill(mark)]))) {
    plan.chips = 'names';
    plan.names = names.length;
  } else if (compact > 0 && take(run(new Array(compact).fill(mark)))) {
    plan.chips = 'marks';
  }
  if (plan.meter === METER_SHORT) {
    if (long > short && left >= long - short) plan.meter = METER_SEGMENTS;
  } else if (take(long)) {
    plan.meter = METER_SEGMENTS;
  } else if (take(short)) {
    plan.meter = METER_SHORT;
  }
  return plan;
}

/**
 * What the row of the state word shows in a replay, in the width it has. The word always, and with it its mark and the clock
 * with both of its numbers. Where that is too much, the first of these that fits: the clock with the first of them alone; that
 * without the mark; the mark without a clock; the word by itself.
 *
 * @param {object} need  px each
 * @param {number} need.room  the width of the row
 * @param {number} need.word  the state word, its block and its mark included
 * @param {number} need.mark  how much of that the mark takes
 * @param {number} need.long  the clock with both numbers, as wide as it gets
 * @param {number} need.short  the same with the first alone
 * @param {number} [need.message]  what the message keeps of the row (a one-line sign) before the clock has both numbers
 * @param {number} [need.first]  what its first sentence needs, if that is less: the rest of the row gives way to this much only
 * @returns {{ mark: boolean, clock: 'long' | 'short' | '' }}
 */
export function replayRowPlan({ room, word, mark, long, short, message = 0, first = message }) {
  const beside = (width) => (width > 0 ? width + ROW_GAP : 0);
  const ways = [
    [true, 'long', word + beside(long) + beside(message)],
    [true, 'short', word + beside(short) + beside(first)],
    [false, 'short', word - mark + beside(short) + beside(first)],
    [true, '', word + beside(first)],
  ];
  const [hasMark, clock] = ways.find(([,, width]) => width <= room) || [false, ''];
  return { mark: hasMark, clock };
}

/**
 * How the block of a count-in is set out: its numeral with capitals as high as the block allows, and beside it the
 * words 'Count in' over a square for every beat, or in a low block both on one line, the squares as tall as the words.
 * @param {{ h: number }} count  `layout.count`
 * @param {number} label  size of the words, px
 * @returns {{ numeral: number, lines: 1 | 2, beat: number, gap: number }}  `numeral`: its type size. `beat`: the side
 *   of a square. `gap`: from the words to the squares under them
 */
export function countPlan({ h }, label) {
  const inner = h - 2 * Math.min(COUNT_AIR, Math.round(h * 0.1));
  const gap = clamp(Math.round(inner * 0.12), 5, 12);
  const under = inner - Math.ceil(label * CAP_HEIGHT) - gap; // what the words leave for the squares under them
  const lines = under >= BEAT_LEAST ? 2 : 1;
  const beat = clamp(lines === 2 ? under : Math.ceil(label * CAP_HEIGHT), BEAT_LEAST, BEAT_MOST);
  return { numeral: Math.floor(inner / CAP_HEIGHT), lines, beat, gap };
}

/**
 * Fits a label into a width: at its size if it fits; else smaller, down to 25 px; else at 25 px and drawn
 * narrower, down to 0.85 of its width; else not at all.
 * @param {number} width  of the label at `size`, px
 * @param {number} room  px
 * @param {number} size  the size the label is wanted at, px
 * @returns {{ size: number, squeeze: number } | null}  `squeeze`: 1, or the share of its width it is drawn at
 */
export function fitButtonLabel(width, room, size) {
  if (!(width > 0) || !(room > 0)) return null;
  if (width <= room) return { size, squeeze: 1 };
  const smaller = Math.max(Math.min(size, MIN_TEXT), Math.floor((size * room) / width));
  const at = (width * smaller) / size;
  if (at <= room) return { size: smaller, squeeze: 1 };
  const squeeze = Math.floor((room / at) * 100) / 100;
  return squeeze >= SQUEEZE_MOST ? { size: smaller, squeeze } : null;
}

/**
 * How a button shows its mark and its label in the rectangle it has.
 *
 * Along a row: the mark (28 px) beside the label; else a smaller mark (22 px) beside the label, the label made
 * smaller and then narrower if that is what it takes (fitButtonLabel: down to 25 px and to 0.85 of its width); else
 * the label alone (fitButtonLabel again); else the mark alone. A label that may be broken takes a second line where
 * that makes its letters more than a tenth larger, and there it keeps the mark only if they lose no more than that by it.
 * In a column (`stacked`: a tall button at the side): the mark above the label, which is broken before it is made
 * smaller, into the fewest lines that fit; the mark is left out when the height is short, the label when no way of
 * breaking it fits.
 * A frame of 10 px inside the edge is kept clear: the focus ring is drawn there.
 *
 * @param {object} facts
 * @param {number} facts.w  the button, px
 * @param {number} facts.h
 * @param {boolean} facts.stacked
 * @param {number} facts.size  the size the label is wanted at
 * @param {number[][]} facts.breaks  the ways it can be broken into lines, the widths of the lines of each: the first
 *   is the whole label, the last has a word to a line
 * @returns {{ icon: 0 | 22 | 28, label: { size: number, squeeze: number } | null, broken: number }}  `icon`: the size of
 *   the mark, 0 for none. `broken`: the index of the way the label is broken
 */
export function buttonPlan({ w, h, stacked, size, breaks }) {
  const inner = h - 2 * BUTTON_CLEAR;
  if (!stacked) {
    const clear = w - 2 * BUTTON_CLEAR - 4;
    if (BUTTON_ICON + BUTTON_GAP + breaks[0][0] <= clear) return { icon: BUTTON_ICON, label: { size, squeeze: 1 }, broken: 0 };
    const set = (broken, icon) => {
      // Of lines one over the other only the capitals count: from the top of the first to the foot of the last.
      const most = broken ? Math.min(size, Math.floor(inner / (CAP_HEIGHT + (breaks[broken].length - 1) * BUTTON_LINE))) : size;
      const room = clear - (icon ? icon + BUTTON_GAP_SMALL : 0);
      const label = most < Math.min(size, MIN_TEXT) ? null : fitButtonLabel((Math.max(...breaks[broken]) * most) / size, room, most);
      return label ? { icon, label, broken } : { icon: BUTTON_ICON, label, broken: 0 };
    };
    const letters = ({ label }) => (label ? label.size * label.squeeze : 0);
    const better = (plan, other) => (letters(other) > letters(plan) * LARGER ? other : plan);
    // The mark says what a press will do (move on, or leave the step unconfirmed): on one line it gives way last.
    const beside = set(0, BUTTON_ICON_SMALL);
    let plan = beside.label ? beside : set(0, 0);
    for (let broken = 1; broken < breaks.length; broken++) plan = better(plan, better(set(broken, BUTTON_ICON_SMALL), set(broken, 0)));
    return plan;
  }
  for (let broken = breaks.length > 1 && breaks[0][0] > w - 2 * BUTTON_CLEAR ? 1 : 0; broken < breaks.length; broken++) {
    const label = fitButtonLabel(Math.max(...breaks[broken]), w - 2 * BUTTON_CLEAR, size);
    const height = label ? breaks[broken].length * Math.ceil(label.size * BUTTON_LINE) : Infinity;
    if (height <= inner) return { icon: BUTTON_ICON + 8 + height <= inner - 4 ? BUTTON_ICON : 0, label, broken };
  }
  return { icon: BUTTON_ICON, label: null, broken: 0 };
}

/**
 * The plans of every label one button can carry (buttonPlan for each), evened out so that the button does not
 * change its lettering when it changes its word: every label at the smallest size any of them needs, and the
 * small mark for all where one of them needs it.
 * @param {{ w: number, h: number, stacked: boolean, size: number }} button
 * @param {number[][][]} labels  the `breaks` of each
 * @returns {Array<ReturnType<typeof buttonPlan>>} in the order of `labels`
 */
export function buttonPlans(button, labels) {
  const plans = labels.map((breaks) => buttonPlan({ ...button, breaks }));
  const worded = plans.filter((plan) => plan.label);
  const size = Math.min(button.size, ...worded.map((plan) => plan.label.size));
  const small = worded.some((plan) => plan.icon === BUTTON_ICON_SMALL);
  const even = (plan) => ({ ...plan, icon: plan.icon && small ? BUTTON_ICON_SMALL : plan.icon, label: { ...plan.label, size } });
  return plans.map((plan) => (plan.label ? even(plan) : plan));
}

/**
 * Where the two answers go while one hand alone is offered: side by side from Back to the end of the big button, or in a
 * column one over the other from Pause to the end of it. The second, which changes nothing, is where 'I played it' was.
 * @param {{ direction: 'row' | 'column', back: import('./view-layout.js').Rect, whole: import('./view-layout.js').Rect }} controls
 *   `layout.controls`
 * @returns {[import('./view-layout.js').Rect, import('./view-layout.js').Rect]}
 */
export function answerSeats({ direction, back, whole }) {
  if (direction === 'column') {
    const h = Math.floor((whole.h - ANSWERS_APART) / 2);
    return [{ ...whole, h }, { ...whole, y: whole.y + whole.h - h, h }];
  }
  const end = whole.x + whole.w;
  const w = Math.floor((end - back.x - ANSWERS_APART) / 2);
  return [{ ...back, w }, { ...back, x: end - w, w }];
}

/**
 * How the five buttons of a replay share the block of the practice controls: along the row, or down the column. The big one has
 * what the others leave; along the row those are no wider than its word can spare. 'Done' has the width of its own word before that.
 * @param {{ y: number, h: number, direction: 'row' | 'column', back: import('./view-layout.js').Rect,
 *   menu: import('./view-layout.js').Rect }} controls  `layout.controls`
 * @returns {Record<'back' | 'main' | 'forward' | 'done', import('./view-layout.js').Rect>
 *   & { menu: import('./view-layout.js').Rect | null }}  `menu`: null where five buttons of 64 px have no room
 */
export function replaySeats({ y, h, direction, back, menu }) {
  const down = direction === 'column';
  const room = down ? h - 16 : menu.x + menu.w - back.x;
  const five = room >= 5 * MIN_CONTROL + 4 * 6;
  const n = five ? 4 : 3; // the gaps, and the buttons beside the big one
  const spare = room - (n + 1) * MIN_CONTROL;
  const gap = down ? clamp(Math.floor(spare / n), 6, 14) : clamp(Math.floor(spare / 6), 6, 16);
  const small = down
    ? clamp(Math.floor((room - n * gap) / (n + 1.5)), MIN_CONTROL, 76)
    : clamp(Math.floor((room - n * gap - 200) / n), MIN_CONTROL, back.h);
  // What 'Done' has more than the others is the big button's, as long as that keeps its 64 px.
  const done = down ? small : Math.max(small, Math.min(WORDED, room - n * (small + gap) - MIN_CONTROL + small));
  const main = room - n * (small + gap) - (done - small);
  const seats = {};
  let at = down ? y + 8 : back.x;
  for (const [name, size] of Object.entries({ back: small, main, forward: small, done, ...(five && { menu: small }) })) {
    seats[name] = down ? { ...back, y: at, h: size } : { ...back, x: at, w: size };
    at += size + gap;
  }
  return { menu: null, ...seats };
}

// ---------------------------------------------------------------- the part

// The labels of the big button, each with the ways it can be broken into lines.
const BUTTON_LABELS = Object.freeze({
  [PLAYED]: [[PLAYED], ['I played', 'it'], ['I', 'played', 'it']],
  Start: [['Start']],
  Play: [['Play']],
  Pause: [['Pause']],
  Continue: [['Continue']],
});
// The same of the answers while one hand is offered, by the hands they stand for, which are named as in the menu.
const ANSWER_LABELS = Object.freeze({
  right: [['Right hand'], ['Right', 'hand']],
  left: [['Left hand'], ['Left', 'hand']],
  both: [['Both hands'], ['Both', 'hands']],
});
// The same of the big button in a replay.
const REPLAY_LABELS = Object.freeze({
  Pause: [['Pause']],
  Continue: [['Continue']],
  'Play again': [['Play again'], ['Play', 'again']],
});
// The tempo as wide as it gets, with two figures and with three; and the clock of a replay, in both its forms.
const TEMPO_WIDEST = ['88%', '888%'];
const CLOCK_WIDEST = ['8:88 of 8:88', '88:88 of 88:88', '8:88:88 of 8:88:88', '8:88', '88:88', '8:88:88'];
const barWord = (number) => (number === 0 ? 'Pickup' : `Bar ${number}`);
const barShort = (number) => (number === 0 ? 'P' : String(number));

/**
 * Makes the sign in its four roots. The contract is the head of this file.
 * @param {{ place: HTMLElement, sign: HTMLElement, controls: HTMLElement, count: HTMLElement }} roots
 * @param {{ onAction: (action: object) => void }} hooks
 * @returns {{ update: (state: { model: object, layout: object, display: object, letters: object | null }) => void,
 *   heard: (event: { level: number, notes: Array<{ midi: number, strength: number }> }) => void, destroy: () => void }}
 */
export function createSign(roots, { onAction }) {
  const doc = roots.place.ownerDocument;
  const win = doc.defaultView;
  const el = (tag, cls, parent) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (parent) parent.append(node);
    return node;
  };
  const group = (cls, parent, label) => {
    const node = el('div', cls, parent);
    node.setAttribute('role', 'group');
    node.setAttribute('aria-label', label);
    return node;
  };
  // Puts things in order, which is also the order they are read in and that of the Tab key. What is moved in the document
  // loses the focus, so nothing is moved while the order stays.
  const arrange = (parent, nodes) => {
    if (nodes.length !== parent.children.length || nodes.some((node, i) => parent.children[i] !== node)) parent.replaceChildren(...nodes);
  };
  const px = (value) => `${Math.round(value * 100) / 100}px`;
  const vars = (node, values) => {
    for (const [name, value] of Object.entries(values)) node.style.setProperty(name, typeof value === 'number' ? px(value) : value);
  };

  // ---- the place line: [letter] name | song map | bar cells | bar
  const place = group('sg-place', roots.place, 'Where you are');
  const rowA = el('div', 'sg-row', place);
  const rowB = el('div', 'sg-row', place);
  const letterBox = el('span', 'sg-letter', null);
  const letterSpoken = el('span', 'vh', letterBox);
  const letterText = el('span', 'lbl', letterBox);
  letterText.translate = false; // a rehearsal letter is a mark, no word
  const nameBox = el('span', 'sg-name', null);
  const nameText = el('span', 'lbl', nameBox);
  const map = group('sg-map', null, 'Sections of the song');
  map.translate = false;
  const cells = group('sg-cells', null, 'Bars of this section');
  const barBox = el('span', 'sg-bar', null);
  const barBlock = el('span', 'sg-bar-in', barBox);
  const barSpoken = el('span', 'vh', barBlock); // what the number alone leaves out, for a screen reader
  const barText = el('span', 'lbl', barBlock);

  // ---- the listening sign: lamp, meter, state word, chips, pips | message
  const sign = group('sg-sign', roots.sign, 'What the app hears');
  const top = el('div', 'sg-top', sign);
  const lamp = el('span', 'sg-lamp', top);
  lamp.setAttribute('aria-hidden', 'true');
  const core = el('i', 'sg-core', lamp);
  const meter = el('span', 'sg-meter', top);
  meter.setAttribute('aria-hidden', 'true');
  const segments = [];
  for (let i = 0; i < METER_SEGMENTS; i++) segments.push(el('i', i >= METER_SEGMENTS - 2 ? 'hot' : '', meter));
  // The word and, in its place while keys sound, 'Hears' with their names: one stands where the other stood.
  const say = el('span', 'sg-say', top);
  const word = el('span', 'sg-word', say);
  const live = el('span', 'sg-live', say);
  const liveWord = el('span', 'lbl', live);
  const liveSlots = [];
  for (let i = 0; i < LIVE_MOST; i++) liveSlots.push({ node: el('span', 'sg-chip', live), name: '' });
  const chips = el('span', 'sg-chips', top);
  chips.setAttribute('role', 'group');
  const pips = el('span', 'sg-pips', top);
  pips.setAttribute('role', 'img');
  const lastMark = el('span', 'sg-last', top);
  lastMark.setAttribute('role', 'img');
  // The tempo, or the clock of a replay. What of that has no room is still there for whoever does not see it.
  const tempo = el('span', 'sg-tempo', top);
  const tempoLead = el('span', 'vh', tempo);
  const tempoText = el('span', 'lbl', tempo);
  const tempoRest = el('span', 'vh', tempo);
  const line = el('div', 'sg-line', sign);
  // The only live region of the page. It stays in the document, empty when there is nothing to say.
  const message = el('p', 'sg-msg txt', line);
  message.setAttribute('aria-live', 'polite');
  message.setAttribute('aria-atomic', 'true');
  const warn = el('p', 'sg-warn txt', line);

  // ---- the controls
  const controls = group('sg-controls', roots.controls, 'Practice controls');
  let offered = ''; // the hand that `yes` stands for
  const button = (cls, action) => {
    const node = el('button', `btn ${cls}`, controls);
    node.type = 'button';
    node.addEventListener('click', () => onAction(typeof action === 'function' ? action() : action));
    return node;
  };
  const back = button('sg-back', { type: 'back' });
  back.setAttribute('aria-label', 'Back');
  const pause = button('sg-pause', { type: 'pause' });
  pause.setAttribute('aria-label', 'Pause');
  pause.hidden = true;
  const main = button('sg-main sg-big', { type: 'main' });
  const yes = button('sg-answer sg-big', () => ({ type: 'set', key: 'hands', value: offered }));
  const no = button('sg-answer sg-big', { type: 'both-hands' });
  const menu = button('sg-menu', { type: 'menu', open: true });
  menu.setAttribute('aria-label', 'Menu');
  menu.setAttribute('aria-haspopup', 'dialog');
  const forward = button('sg-forward bare', { type: 'forward' });
  forward.setAttribute('aria-label', 'Forward');
  forward.innerHTML = iconSvg('forward');
  const done = button('sg-done', { type: 'replay', open: false });
  done.setAttribute('aria-label', 'Done');

  // ---- the block of a count-in. It stands where the sign is, which goes on saying the same for a screen reader.
  const count = el('div', 'sg-count', roots.count);
  count.setAttribute('aria-hidden', 'true');
  const numeral = el('span', 'lbl', el('span', 'sg-num', count));
  const counted = el('span', 'sg-counted', count);
  el('span', 'lbl', counted).textContent = 'Count in';
  const beats = el('span', 'sg-beats', counted);

  map.addEventListener('click', (event) => {
    const hit = event.target instanceof win.Element ? event.target.closest('.sg-sec') : null;
    if (hit && map.contains(hit)) onAction({ type: 'section', index: Number(hit.dataset.index) });
  });
  cells.addEventListener('click', (event) => {
    const hit = event.target instanceof win.Element ? event.target.closest('.sg-cell') : null;
    if (hit && cells.contains(hit)) onAction({ type: 'seek', step: Number(hit.dataset.step) });
  });

  // ---------------------------------------------------------------- what is known and what is shown

  let layout = null; // what the sizes were worked out for
  let display = null;
  let measuredAll = false; // false when the document could not be measured (it was not laid out): try again
  let plan = null; // placePlan
  let metrics = null; // signMetrics
  let charWidths = new Map(); // what each character of running text takes in the message line, px
  let charWide = 24; // a character never met
  let wordWidths = new Map(); // state word, tempo or clock -> px at the sign's label size
  let liveWidths = []; // the widest names three keys of this chart can have, drawn at the chips' size, the widest first
  let bigPlans = new Map(); // label of a big button -> how it is set (buttonPlans), and its lines
  let replayPlans = new Map(); // the same for the big button of a replay
  let replayAt = null; // replaySeats
  let inOrder = []; // the buttons as practice has them, from the first to the last
  let marked = []; // the small buttons whose mark may have a word beside it: [the button, the mark, the word]
  let isWorded = false; // whether it has, in practice
  let isReplaySet = null; // whether the buttons are those of a replay; null: neither, yet
  let mapNodes = []; // the buttons of the song map
  let mapFor = ''; // the sections they were made for, and how they are drawn
  let mapShown = [];
  let track = null; // the marker of a map drawn as one track
  let trackRun = 0; // the width the marker moves in, px
  let trackMark = 0; // the width of the marker, px
  let cellNodes = []; // [{ node, fill }] of the section on show
  let cellShown = []; // [{ fill, inRange }]
  let cellsMode = '';
  let sectionShown = -1;
  let currentShown = -2;
  let barShown = null;
  let placeKey = '';
  let resultsShown = null; // the practice.results the place line was drawn from
  let signKey = '';
  let clockForm = ''; // of a replay: 'long' | 'short' | ''
  let messageShown = null;
  let seenShown = ''; // which of its sentences are seen: 'from|to'
  let mainKey = '';
  let countKey = '';
  let lampOn = false;
  let liveOn = false;
  let liveMost = 0;
  let meterSegments = 0;
  let litShown = 0;
  let scaleShown = -1;
  let levelHeard = -120;
  let notesHeard = []; // the notes whose names follow 'Hears'
  let liveWanted = [];
  let liveShown = '';
  let liveAt = -Infinity;
  let liveTimer = 0;
  let modelShown = null;
  let advanceShown = null; // practice.lastAdvance as it was last seen
  let said = ''; // the status play-along is saying now
  let saidTimer = 0;
  let dead = false;

  // A message as its sentences, each an element of its own: where the line is one line, CSS shows as many whole
  // sentences as fit and cuts only a first sentence that is longer than the line. On two lines those after the first
  // `most` are for the ear alone. `mark`: markup that leads it.
  const sentencesHtml = (text, mark = '', most = Infinity) =>
    sentences(text)
      .map((one, i) => `<span${i < most ? '' : ' class="vh"'}>${i === 0 ? mark : ''}${sentenceHtml(one)}</span>`)
      .join(' ');

  // What was last written of each thing of the listening sign, by its name: a write that would change nothing is
  // not made, so that a step touches only what it changes.
  const written = new Map();
  const put = (name, value, write) => {
    if (written.get(name) === value) return;
    written.set(name, value);
    write(value);
  };

  // The widths of labels at given sizes, in one pass over the document. Only called when the layout or the chart
  // changed. A label that cannot be measured (nothing is laid out) is guessed, and the measuring is tried again.
  function widthsOf(items) {
    const box = el('div', 'sg-measure', null);
    box.setAttribute('aria-hidden', 'true');
    const probe = ({ text, size, face }) =>
      face === 'txt'
        ? `<span class="txt" style="font-size:${px(size)};white-space:pre">${textHtml(text)}</span>`
        : `<span class="lbl" style="--fs:${px(size)}">${textHtml(text)}</span>`;
    box.innerHTML = items.map(probe).join('');
    roots.place.append(box);
    const widths = items.map(({ text, size, face }, i) => {
      // A label: whole pixels and one to spare. A character of running text: as it is, to be added up.
      const width = face === 'txt' ? box.children[i].getBoundingClientRect().width : box.children[i].offsetWidth;
      if (width > 0) return face === 'txt' ? width : width + 1;
      measuredAll = false;
      return face === 'txt' ? String(text).length * size * 0.62 : Math.ceil(String(text).length * size * 0.58) + 2;
    });
    box.remove();
    return widths;
  }

  // The width of running text, from the widths of its characters (one never met is taken as a wide one), and what a
  // sentence of it needs on its line, with 4 px to spare.
  function textWidth(text) {
    let width = 0;
    for (const char of text) width += charWidths.get(char) ?? charWide;
    return width;
  }
  const sentenceWidth = (text) => Math.ceil(textWidth(text) + 4);

  // ---------------------------------------------------------------- built once for a layout and a chart

  function build(nextLayout, nextDisplay) {
    layout = nextLayout;
    display = nextDisplay;
    measuredAll = true;
    const { margin, place: placeAt, sign: signAt, controls: controlsAt, count: countAt } = layout;
    const sections = display.sections;
    const label = placeAt.label;
    const mapLetter = clamp(Math.round(label * 0.85), MIN_TEXT, 30);
    metrics = signMetrics(signAt);

    // -- measure every label whose width decides something
    const numbers = display.bars.map((bar) => bar.number);
    const digits = String(Math.max(0, ...numbers)).length;
    const pickup = numbers.includes(0);
    // The names likely to be the widest: all of them in a song of ordinary length, the longest otherwise.
    const allNames = sections.map((s) => s.name);
    const names = sections.length <= 40 ? allNames : allNames.sort((a, b) => b.length - a.length).slice(0, 16);
    const letters = sections.length <= 40 ? sections.map((s) => s.letter) : ['W'.repeat(sections[sections.length - 1].letter.length)];
    const buttonSize = controlsAt.label;
    const items = [
      { text: `Bar ${'8'.repeat(digits)}`, size: label },
      { text: pickup ? 'Pickup' : '', size: label },
      { text: '8'.repeat(digits), size: label },
      { text: 'Back', size: buttonSize },
      { text: 'Pause', size: buttonSize },
      { text: 'Menu', size: buttonSize },
    ];
    const fixed = items.length;
    for (const text of names) items.push({ text, size: label });
    for (const text of letters) items.push({ text, size: label }, { text, size: mapLetter });
    const words = [...SIGN_WORDS, ...TEMPO_WIDEST, ...CLOCK_WIDEST];
    for (const text of words) items.push({ text, size: signAt.label });
    for (const text of Object.values(BUTTON_LABELS).flat(2)) items.push({ text, size: buttonSize });
    for (const text of Object.values(ANSWER_LABELS).flat(2)) items.push({ text, size: buttonSize });
    for (const text of Object.values(REPLAY_LABELS).flat(2)) items.push({ text, size: buttonSize });
    items.push({ text: 'Done', size: buttonSize });
    for (const char of TEXT_CHARS) items.push({ text: char, size: signAt.text, face: 'txt' });
    const widths = widthsOf(items);
    charWidths = new Map([...TEXT_CHARS].map((char, i) => [char, widths[items.length - TEXT_CHARS.length + i]]));
    charWide = charWidths.get('W');
    let next = fixed;
    const take = (n) => widths.slice(next, (next += n));
    const nameWidths = take(names.length);
    const letterWidths = take(letters.length * 2);
    const measured = take(words.length);
    wordWidths = new Map(words.map((text, i) => [text, measured[i]]));
    const everyName = [...new Set(display.names.filter(Boolean))].map((name) => Math.ceil(nameWidth(name) * metrics.name));
    liveWidths = everyName.sort((a, b) => b - a).slice(0, LIVE_MOST);

    // -- the place line
    const tight = placeAt.row < label + 8; // a low row: thinner lines round the letter
    const border = tight ? 2 : 3;
    const letterPad = Math.round(label * 0.2);
    const blockPad = Math.round(label * 0.2);
    const letterWidth = Math.max(...letterWidths.filter((_, i) => i % 2 === 0)) + 2 * letterPad + 2 * border;
    plan = placePlan({
      width: placeAt.w,
      margin,
      rows: placeAt.rows,
      label,
      sections: sections.length,
      longest: Math.max(1, ...sections.map((s) => s.barTo - s.barFrom + 1)),
      widths: {
        letter: letterWidth,
        name: Math.max(...nameWidths),
        bar: Math.max(widths[0], widths[1]),
        number: Math.max(widths[2], pickup ? Math.ceil(label * 0.6) : 0) + 2 * blockPad,
        mapLetter: Math.max(...letterWidths.filter((_, i) => i % 2 === 1)),
      },
    });
    roots.place.dataset.rows = String(placeAt.rows);
    const boxHeight = Math.min(placeAt.row - (tight ? 2 : 6), Math.round(label * 1.22));
    const mapPitch = plan.map ? (plan.map.width + MAP_GAP) / sections.length : 0;
    vars(place, {
      '--sg-pad': margin,
      '--sg-gap': plan.gap,
      '--sg-apart': plan.cells ? plan.apart - plan.gap : 0,
      '--sg-label': label,
      '--sg-row': placeAt.row,
      '--sg-box': boxHeight,
      '--sg-border': border,
      '--sg-letter': letterWidth,
      '--sg-letter-pad': letterPad,
      '--sg-block-pad': blockPad,
      '--sg-name': plan.name,
      '--sg-bar': plan.barWidth,
      '--sg-map': plan.map ? plan.map.width : 0,
      '--sg-map-letter': mapLetter,
      '--sg-map-box': Math.min(placeAt.row - 4, mapLetter + 9),
      '--sg-map-border': mapPitch - MAP_GAP >= 8 ? 2 : 1.5,
      '--sg-cell': clamp(placeAt.row - 18, 14, 22),
    });
    arrange(rowA, placeAt.rows === 2 ? [letterBox, nameBox, map] : [letterBox, nameBox, map, cells, barBox]);
    arrange(rowB, placeAt.rows === 2 ? [barBox, cells] : []);
    rowB.hidden = placeAt.rows !== 2;
    barBox.dataset.form = plan.bar;
    nameBox.hidden = !plan.name;
    map.hidden = !plan.map;
    map.classList.toggle('fine', mapPitch < TAP_LEAST);
    cells.hidden = !plan.cells;
    map.dataset.mode = plan.map ? plan.map.mode : '';
    track = null;
    // The same buttons for the same sections, for whoever has come to one with Tab.
    const mapWanted = plan.map ? [plan.map.mode, ...sections.map((section) => `${section.letter} ${section.name}`)].join('\n') : '';
    const mapKept = mapNodes.length > 0 && mapWanted === mapFor;
    mapFor = mapWanted;
    if (mapKept) {
      for (const node of mapNodes) {
        node.classList.remove('done', 'cur');
        node.removeAttribute('aria-current');
      }
    } else {
      mapNodes = [];
    }
    if (plan.map && plan.map.mode === 'track') {
      map.innerHTML = '<span class="sg-track"><i></i></span>';
      track = map.firstElementChild.firstElementChild;
      // The marker moves inside the frame of the track (2 px a side), from one end right to the other.
      trackRun = Math.max(0, plan.map.width - 4);
      trackMark = Math.min(trackRun, Math.max(6, trackRun / sections.length));
      track.style.width = px(trackMark);
    } else if (plan.map && !mapKept) {
      const lettered = plan.map.mode === 'letters';
      map.replaceChildren();
      mapNodes = sections.map((section, index) => {
        const node = el('button', 'sg-sec', map);
        node.type = 'button';
        node.dataset.index = String(index);
        // The name is whatever the song's file called the section: it goes in as text, never as markup.
        node.setAttribute('aria-label', `Section ${section.letter}: ${section.name}`);
        const box = el('i', '', node);
        if (lettered) {
          const letter = el('span', 'lbl', box);
          letter.setAttribute('aria-hidden', 'true');
          letter.textContent = section.letter;
        }
        return node;
      });
    } else if (!plan.map) {
      map.replaceChildren();
    }
    mapShown = mapNodes.map(() => 'todo');
    sectionShown = -1;
    barShown = null;
    placeKey = '';

    // -- the listening sign
    roots.sign.dataset.lines = String(signAt.lines);
    roots.sign.dataset.at = signAt.lines === 1 ? 'line' : layout.signAt;
    vars(sign, {
      '--sg-pad': margin,
      '--sg-label': signAt.label,
      '--sg-text': signAt.text,
      '--sg-top': metrics.top,
      '--sg-msg': metrics.message,
      '--sg-msg-lines': String(metrics.messageLines),
      '--sg-lamp': metrics.lamp,
      '--sg-meter': metrics.meter,
      '--sg-chip': metrics.name,
      '--sg-apart': metrics.apart,
    });
    sign.dataset.msg = String(metrics.messageLines);
    signKey = '';

    // -- the controls
    const stacked = controlsAt.direction === 'column';
    roots.controls.dataset.dir = controlsAt.direction;
    const pauseAt = controlsAt.pause || controlsAt.whole; // where the Layout has no place for it, it never shows
    const [yesAt, noAt] = answerSeats(controlsAt);
    const placed = [
      [back, controlsAt.back], [pause, pauseAt], [main, controlsAt.main], [yes, yesAt], [no, noAt], [menu, controlsAt.menu],
    ];
    for (const [node, rect] of placed) seat(node, rect);
    // The Tab key goes through them as the eye does: along the row, or down the column (where Menu stands above
    // the big button).
    const along = stacked ? 'y' : 'x';
    inOrder = placed.sort(([, a], [, b]) => a[along] - b[along]).map(([node]) => node);
    replayAt = replaySeats(controlsAt);
    seat(forward, replayAt.forward);
    seat(done, replayAt.done);
    const labels = Object.entries(BUTTON_LABELS);
    const breaks = labels.map(([, ways]) => ways.map((lines) => take(lines.length)));
    const buttonAt = ({ w, h }) => ({ w, h, stacked, size: buttonSize });
    // In a row a label stays on one line, but for 'I played it' where Pause has taken half its room.
    const plans = buttonPlans(buttonAt(controlsAt.whole), stacked ? breaks : breaks.map((ways) => ways.slice(0, 1)));
    if (controlsAt.pause) {
      const at = labels.findIndex(([text]) => text === PLAYED);
      plans[at] = buttonPlan({ ...buttonAt(controlsAt.main), breaks: breaks[at] });
    }
    // `em`: how wide the label is for its size, to close up the room a narrowed label leaves at its ends.
    const planned = (how, ways, wide) => ({ ...how, lines: ways[how.broken], em: Math.max(...wide[how.broken]) / buttonSize });
    bigPlans = new Map(labels.map(([text, ways], i) => [text, planned(plans[i], ways, breaks[i])]));
    // The two answers are set alike, whichever hand is offered: as the widest of their labels has to be, line by line.
    const answers = Object.values(ANSWER_LABELS);
    const wide = answers.map((ways) => ways.map((lines) => take(lines.length)));
    const widest = answers[0].map((lines, way) => lines.map((_, line) => Math.max(...wide.map((one) => one[way][line]))));
    const alike = buttonPlan({ ...buttonAt(yesAt), breaks: widest });
    answers.forEach((ways, i) => bigPlans.set(ways[0][0], planned(alike, ways, wide[i])));
    // In a replay it has another width, and its three words are set for that: all of them or none, so that it keeps its face.
    const replayLabels = Object.entries(REPLAY_LABELS);
    const replayBreaks = replayLabels.map(([, ways]) => ways.map((lines) => take(lines.length)));
    const hows = buttonPlans(buttonAt(replayAt.main), replayBreaks);
    const isBare = hows.some((how) => !how.label);
    const alone = { icon: BUTTON_ICON, label: null };
    replayPlans = new Map(replayLabels.map(([text, ways], i) => [text, isBare ? alone : planned(hows[i], ways, replayBreaks[i])]));
    const doneWidth = take(1)[0] - 1; // without the pixel to spare: it has its own on either side
    const doneSize = Math.min(buttonSize, Math.floor((buttonSize * (replayAt.done.w - 2 * DONE_CLEAR)) / doneWidth));
    done.innerHTML = `<span class="lbl" aria-hidden="true" style="--fs:${px(doneSize)}">Done</span>`;
    // The words beside the marks of the small buttons: of all of them or of none, and in one size.
    const small = [[back, 'back', 'Back', widths[3], controlsAt.back], [menu, 'menu', 'Menu', widths[5], controlsAt.menu]];
    if (controlsAt.pause) small.push([pause, 'pause', 'Pause', widths[4], controlsAt.pause]);
    const fits = small.map(([,,, width, rect]) => fitButtonLabel(width, rect.w - 24 - BUTTON_ICON - BUTTON_GAP, buttonSize));
    marked = small.map(([node, name, text]) => [node, name, text]);
    isWorded = controlsAt.captions && fits.every((fit) => fit !== null && fit.squeeze === 1);
    if (isWorded) vars(controls, { '--sg-label': Math.min(...fits.map((fit) => fit.size)) });
    isReplaySet = null;
    mainKey = '';

    // -- the count-in
    const { numeral: size, lines, beat, gap } = countPlan(countAt, signAt.label);
    roots.count.dataset.lines = String(lines);
    vars(count, { '--sg-num': size, '--sg-label': signAt.label, '--sg-beat': beat, '--sg-beat-gap': gap });
    countKey = '';
  }

  // ---------------------------------------------------------------- the place line

  function drawPlace({ practice, settings: { mode }, replay }) {
    const runs = !replay && (practice.state === 'playing' || practice.state === 'countin');
    put('runs', runs, (on) => place.classList.toggle('runs', on));
    // The results are one array for as long as a run lasts, changed in place: the revision says when. A new run
    // has a new array, and may well begin at a revision and a step this line has drawn before.
    const key = `${practice.revision}|${practice.step}|${practice.section}|${practice.range.from}|${practice.range.to}|${mode}`;
    if (key === placeKey && practice.results === resultsShown) return;
    placeKey = key;
    resultsShown = practice.results;
    const facts = barCells(display, practice, mode);
    const section = display.sections[facts.section];

    if (facts.section !== sectionShown) {
      sectionShown = facts.section;
      letterSpoken.textContent = plan.name ? 'Section ' : `${section.name}, section `;
      letterText.textContent = section.letter;
      nameText.innerHTML = textHtml(section.name);
      const states = mapStates(display, practice);
      mapNodes.forEach((node, index) => {
        if (states[index] === mapShown[index]) return;
        mapShown[index] = states[index];
        node.classList.toggle('done', states[index] === 'done');
        node.classList.toggle('cur', states[index] === 'current');
        if (states[index] === 'current') node.setAttribute('aria-current', 'true');
        else node.removeAttribute('aria-current');
      });
      if (track) {
        const along = ((trackRun - trackMark) * facts.section) / Math.max(1, display.sections.length - 1);
        track.style.transform = `translateX(${px(along)})`;
      }
      // The cells of this section: built when play comes into it, changed by class and transform after that.
      const cellsAt = cellsPlan(plan.cells, facts.bars.length);
      cellsMode = cellsAt ? cellsAt.mode : '';
      cells.dataset.mode = cellsMode;
      cells.classList.toggle('fine', plan.cells / facts.bars.length < TAP_LEAST);
      cellNodes = [];
      if (cellsMode === 'cells') {
        vars(cells, { '--sg-cgap': cellsAt.gap, '--sg-cborder': cellsAt.border });
        // Not in the order of the Tab key: the arrow keys already go from bar to bar (the view's), and eighteen
        // stops before the controls would be in the way. The sections of the map are.
        const cellHtml = (bar) =>
          `<button type="button" class="sg-cell${bar.number === 0 ? ' pick' : ''}" tabindex="-1" data-step="${bar.step}"`
          + ` aria-label="${barWord(bar.number)}"><i><b></b></i></button>`;
        cells.innerHTML = facts.bars.map(cellHtml).join('');
        cellNodes = [...cells.children].map((node) => ({ node, fill: node.firstElementChild.firstElementChild }));
      } else if (cellsMode === 'track') {
        cells.innerHTML = '<span class="sg-track" aria-hidden="true"><b></b></span>';
        cellNodes = [{ node: cells.firstElementChild, fill: cells.firstElementChild.firstElementChild }];
      } else {
        cells.replaceChildren();
      }
      cellShown = cellNodes.map(() => ({ fill: -1, inRange: true }));
      currentShown = -2;
    }

    if (facts.number !== barShown) {
      barShown = facts.number;
      const worded = plan.bar === 'word';
      barSpoken.textContent = worded ? '' : facts.number === 0 ? 'Pickup' : 'Bar ';
      barText.textContent = worded ? barWord(facts.number) : barShort(facts.number);
      if (!worded && facts.number === 0) barText.setAttribute('aria-hidden', 'true');
      else barText.removeAttribute('aria-hidden');
    }

    if (cellsMode === 'cells') {
      facts.bars.forEach((bar, i) => {
        const shown = cellShown[i];
        const fill = Math.round(bar.fill * 1000) / 1000;
        if (fill !== shown.fill) {
          shown.fill = fill;
          cellNodes[i].fill.style.setProperty('--p', String(fill));
        }
        if (bar.inRange !== shown.inRange) {
          shown.inRange = bar.inRange;
          cellNodes[i].node.classList.toggle('out', !bar.inRange);
        }
      });
      if (facts.current !== currentShown) {
        for (const i of [currentShown, facts.current]) {
          if (i < 0 || !cellNodes[i]) continue;
          cellNodes[i].node.classList.toggle('cur', i === facts.current);
          if (i === facts.current) cellNodes[i].node.setAttribute('aria-current', 'true');
          else cellNodes[i].node.removeAttribute('aria-current');
        }
        currentShown = facts.current;
      }
    } else if (cellsMode === 'track') {
      // One line for the whole section: as much of it filled as there are bars behind.
      const fill = Math.round((facts.bars.reduce((sum, bar) => sum + bar.fill, 0) / facts.bars.length) * 1000) / 1000;
      if (fill !== cellShown[0].fill) {
        cellShown[0].fill = fill;
        cellNodes[0].fill.style.setProperty('--p', String(fill));
      }
    }
  }

  // ---------------------------------------------------------------- the listening sign

  const chipWidth = (chip) => Math.ceil(nameWidth(chip.name) * metrics.name) + (chip.kind ? 2 * Math.round(metrics.name * 0.14) : 0);
  // The width of a word of the sign. One that is in no list, 'Replay' with its day, is measured when it is first asked for.
  function widthAt(text) {
    if (!wordWidths.has(text)) wordWidths.set(text, widthsOf([{ text, size: layout.sign.label }])[0]);
    return wordWidths.get(text);
  }
  const blockWidth = (text, tone, icon) =>
    widthAt(text) + (icon ? ICON + ICON_GAP : 0) + (tone === 'plain' ? 0 : 2 * (BLOCK_PAD + BLOCK_BORDER))
    + (tone === 'early' || tone === 'late' ? POINT : 0);

  // The row of a replay (replayRowPlan), and the width its clock keeps: that of its widest form there, so that nothing moves while
  // it counts.
  function replayRow({ word: text, tone, icon }, seconds, share) {
    const widest = clockText(seconds, seconds);
    const [long, short] = [widest.long, widest.short].map((form) => widthAt(form.replace(/\d/g, '8')));
    const row = replayRowPlan({ ...share, word: blockWidth(text, tone, icon), mark: ICON + ICON_GAP, long, short });
    return { ...row, width: row.clock === 'long' ? long : short };
  }

  // Puts the names wanted after 'Hears' on show, not more often than four times a second. `now` true: at once
  // (the state changed, which is not a matter of the microphone's flicker).
  function showLive(now) {
    const key = liveWanted.join(' ');
    if (key === liveShown) return;
    const time = win.performance.now();
    if (!now && time - liveAt < LIVE_MS) {
      if (!liveTimer) {
        liveTimer = win.setTimeout(() => {
          liveTimer = 0;
          showLive(false);
        }, Math.ceil(LIVE_MS - (time - liveAt)) + 1);
      }
      return;
    }
    liveAt = time;
    liveShown = key;
    top.classList.toggle('hears', liveWanted.length > 0);
    liveSlots.forEach((slot, i) => {
      const name = liveWanted[i] || '';
      if (name === slot.name) return;
      slot.name = name;
      slot.node.hidden = !name;
      slot.node.innerHTML = name ? nameSvg(name) : '';
    });
  }

  function setLevel(level) {
    const lit = lampOn && meterSegments ? meterLit(level, meterSegments) : 0;
    if (lit !== litShown) {
      for (let i = Math.min(lit, litShown); i < Math.max(lit, litShown); i++) segments[i].classList.toggle('on', i < lit);
      litShown = lit;
    }
    const scale = lampOn ? lampScale(level) : 0;
    if (scale !== scaleShown) {
      scaleShown = scale;
      core.style.transform = `scale(${scale})`;
    }
  }

  // Play-along says for a moment how a step ended that did not come in time. The word stays its while also when the
  // next step is in time: it could not be read otherwise.
  function hearOut({ lastAdvance }, mode) {
    if (lastAdvance === advanceShown) return;
    advanceShown = lastAdvance;
    const status = mode === 'along' && lastAdvance ? lastAdvance.status : '';
    if (status === 'hit') return;
    win.clearTimeout(saidTimer);
    said = Object.hasOwn(SAID, status) ? status : '';
    if (!said) return;
    saidTimer = win.setTimeout(() => {
      said = '';
      drawSign(modelShown);
    }, SAID_MS);
  }

  function drawSign(model) {
    const facts = signFacts(model, display, said);
    const { word: state, clock } = facts;
    const counting = model.practice.state === 'countin' && Boolean(model.practice.countIn); // the block of the count stands here
    const oneLine = layout.sign.lines === 1;
    // The message is what a screen reader is told. 'Paused.' beside the word 'Paused' is for the ear alone.
    const told = sentences(facts.message);
    const repeat = told[0] === `${state.word}.`;
    const read = repeat ? told.slice(1) : told;
    const warned = Boolean(facts.warning) && !read.length; // the warning takes the line when there is nothing to read
    // On one line the message shares the row with the word: what its first sentence needs is added up from its
    // characters (a sentence is never measured on a step).
    const shared = oneLine ? (warned ? sentences(facts.warning.message) : read) : [];
    // A warning that the state word does not already say stands behind the mark of the input it is about.
    const warnMark = warned && !facts.warning.critical ? (model.input.source === 'midi' ? 'midi' : 'mic') : '';
    const opening = shared.length ? sentenceWidth(shared[0]) + (warnMark ? ICON + 8 : 0) : 0;
    // On two lines the message is running text: those of its sentences are shown that both lines hold whole.
    const wholeOf = (list, lead) =>
      metrics.messageLines === 2 ? sentencesFit(list, textWidth, layout.sign.w - 2 * layout.margin, 2, lead) : list.length;
    const warnWhole = warned ? wholeOf(sentences(facts.warning.message), warnMark ? ICON + 8 : 0) : 0;
    const key = [
      opening, shared.length > 1, warnMark, warnWhole, counting,
      state.key, state.word, state.tone, state.lamp, facts.listens, facts.tempo, clock ? model.replay.seconds : '',
      facts.chips.map((chip) => chip.kind + chip.midi).join(','), facts.pending.join(','),
      facts.pips ? `${facts.pips.on}/${facts.pips.of}` : '', facts.beat ? `${facts.beat.beat}/${facts.beat.of}` : '',
      facts.last ? facts.last.status : '', facts.warning ? `${facts.warning.code}:${facts.warning.message}` : '', warned,
      read.length > 0,
    ].join('|');

    if (key !== signKey) {
      signKey = key;
      put('counting', counting, (on) => sign.classList.toggle('counting', on));
      put('ears', !clock, (on) => sign.setAttribute('aria-label', on ? 'What the app hears' : 'What was heard'));
      const room = layout.sign.w - 2 * layout.margin;
      const building = state.key === 'building';
      const wordWidth = blockWidth(state.word, state.tone, state.icon);
      const pipsWidth = facts.pips ? facts.pips.of * 12 + (facts.pips.of - 1) * 3 : 0;
      // The first sentence whole, if the row can hold it; and where more sentences follow, a good half of the row.
      const share = { room, message: shared.length > 1 ? Math.max(opening, clamp(room * 0.55, 200, 360)) : opening, first: opening };
      const ask = (wordAt, chipsAt) =>
        wordRowPlan({
          ...share,
          word: wordAt,
          lamp: facts.listens ? metrics.lamp : 0,
          lampFirst: state.tone === 'plain',
          pips: pipsWidth,
          last: facts.last ? ICON + 2 : facts.tempo ? wordWidths.get(TEMPO_WIDEST[facts.tempo.length - 3]) : 0,
          meter: [METER_SEGMENTS * (METER_SEGMENT + METER_GAP) - METER_GAP, METER_SHORT * (METER_SEGMENT + METER_GAP) - METER_GAP],
          ...chipsAt,
        });
      // The keys of a chord come before the level while it is being built, and after a strike that was not sure: which of
      // them were heard is what the next strike needs. After a wrong key the level comes first: the message names that key.
      const wantsKeys = building || state.key === 'unsure';
      const keys = {
        names: facts.chips.map(chipWidth),
        marks: facts.pending.length,
        compact: building ? facts.chips.length + facts.pending.length : 0,
        prefer: wantsKeys ? 'chips' : 'meter',
      };
      let row = ask(wordWidth, keys);
      // After such a strike everything in the row stands closer before the keys that were heard go without their names.
      const closer = state.key === 'unsure' && row.chips === 'none' ? ask(wordWidth, { ...keys, ...CLOSE }) : row;
      put('close', closer.chips !== row.chips, (on) => top.classList.toggle('close', on));
      if (closer.chips !== row.chips) row = closer;
      liveMost = 0;
      if (state.live) {
        // While keys sound, 'Hears' and up to three names stand where the word stood: the row must hold both.
        const quiet = row;
        const sounding = ask(blockWidth(state.liveWord, 'plain', ''), { names: liveWidths, upTo: true, chipGap: metrics.apart });
        liveMost = sounding.names;
        const lampBoth = quiet.lamp && sounding.lamp;
        row = { ...quiet, lamp: lampBoth, meter: lampBoth ? Math.min(quiet.meter, sounding.meter) : 0, last: quiet.last && sounding.last };
      }
      const replayed = clock && replayRow(state, model.replay.seconds, share);

      lampOn = state.lamp;
      liveOn = state.live && liveMost > 0;
      // The row is planned anew whenever anything in it changes; of what it then shows, only what differs is
      // written (most often one mark: that of the last step).
      put('lamp', `${row.lamp}|${state.lamp}|${state.lamp && Boolean(facts.warning)}`, () => {
        lamp.hidden = !row.lamp;
        lamp.classList.toggle('on', state.lamp);
        lamp.classList.toggle('warn', state.lamp && Boolean(facts.warning));
      });
      put('meter', row.meter, () => {
        meterSegments = row.meter;
        meter.hidden = !row.meter;
        meter.dataset.segments = String(row.meter);
        for (let i = 0; i < litShown; i++) segments[i].classList.remove('on');
        litShown = 0;
      });
      setLevel(levelHeard);

      const spoken = counting && facts.beat ? `<span class="vh">: ${facts.beat.beat} of ${facts.beat.of}</span>` : '';
      const wordIcon = replayed && !replayed.mark ? '' : state.icon;
      put('word', `${state.tone}|${wordIcon}|${state.word}|${spoken}`, () => {
        word.dataset.tone = state.tone;
        word.innerHTML = `${wordIcon ? iconSvg(wordIcon) : ''}<span class="lbl">${state.word}</span>${spoken}`;
      });
      put('live', `${liveOn}|${state.liveWord}`, () => {
        live.hidden = !liveOn;
        liveWord.textContent = state.liveWord;
      });
      // What sounds goes on sounding from step to step, in the names in force now. Once something else has been said here,
      // the next event tells what sounds.
      if (!liveOn) notesHeard = [];
      liveWanted = heardNames(notesHeard, display.names, liveMost);
      showLive(true);

      // The chips: the names with a mark for each key still missing, or a mark for every key of the chord.
      const markOf = (hand, on) => `<i class="sg-sq${on ? ' on' : ''}${hand ? ` hand-${hand}` : ''}"></i>`;
      let chipsHtml = '';
      let chipsLabel = '';
      if (row.chips === 'names') {
        chipsHtml = facts.chips.map((chip) => `<span class="sg-chip ${chip.kind}">${nameSvg(chip.name)}</span>`).join('');
        const missing = facts.pending.map((hand) => markOf(hand, false)).join('');
        if (missing) chipsHtml += `<span class="sg-pending" aria-hidden="true">${missing}</span>`;
        if (facts.chips.length) chipsLabel = facts.chips[0].kind === 'wrong' ? 'Heard instead' : 'Heard';
      } else if (row.chips === 'marks') {
        const total = facts.chips.length + facts.pending.length;
        chipsHtml = `<span class="sg-pending" role="img" aria-label="${facts.chips.length} of ${total} keys heard">${
          facts.chips.map((chip) => markOf(chip.hand, true)).join('') + facts.pending.map((hand) => markOf(hand, false)).join('')}</span>`;
      }
      put('chips', `${row.chips}|${chipsLabel}|${chipsHtml}`, () => {
        chips.hidden = !chipsHtml;
        chips.dataset.shows = row.chips;
        if (chipsLabel) chips.setAttribute('aria-label', chipsLabel);
        else chips.removeAttribute('aria-label');
        chips.innerHTML = chipsHtml;
      });

      const pipsShown = Boolean(facts.pips && row.pips);
      put('pips', pipsShown ? `${facts.pips.on}/${facts.pips.of}` : '', () => {
        pips.hidden = !pipsShown;
        if (!pipsShown) return;
        pips.setAttribute('aria-label', `Try ${facts.pips.on} of ${facts.pips.of}`);
        pips.innerHTML = Array.from({ length: facts.pips.of }, (_, i) => `<i${i < facts.pips.on ? ' class="on"' : ''}></i>`).join('');
      });
      const lastShown = Boolean(facts.last && row.last);
      put('last', lastShown ? facts.last.status : '', () => {
        lastMark.hidden = !lastShown;
        if (!lastShown) return;
        lastMark.setAttribute('aria-label', facts.last.label);
        lastMark.dataset.status = facts.last.status;
        lastMark.innerHTML = iconSvg(facts.last.icon);
      });
      clockForm = replayed ? replayed.clock : '';
      put('tempo', clockForm ? `clock ${clockForm} ${replayed.width}` : row.last ? facts.tempo : '', (value) => {
        tempo.hidden = !value;
        tempo.classList.toggle('clock', Boolean(clockForm));
        tempoLead.textContent = clockForm ? '' : 'Tempo ';
        tempoText.textContent = clockForm ? '' : value;
        tempoRest.textContent = '';
        if (clockForm) vars(tempo, { '--sg-clock': replayed.width });
        written.delete('clock');
      });

      const warning = warned ? facts.warning : null;
      put('warn', warning ? `${warnMark}|${warnWhole}|${warning.message}` : '', () => {
        warn.hidden = !warning;
        warn.innerHTML = warning ? sentencesHtml(warning.message, warnMark ? iconSvg(warnMark) : '', warnWhole) : '';
      });
      put('quiet', !read.length && !warned, (quiet) => sign.classList.toggle('quiet', quiet));
    }

    // A second that passes changes a text, and nothing else.
    if (clockForm) {
      put('clock', clock.long, () => {
        tempoText.textContent = clock[clockForm];
        tempoRest.textContent = clock.long.slice(clock[clockForm].length);
      });
    }

    // The live region is touched only when the sentence changes, so that nothing is announced twice. Which of its sentences
    // are seen as well is a matter of classes.
    if (facts.message !== messageShown) {
      messageShown = facts.message;
      message.innerHTML = sentencesHtml(facts.message);
      seenShown = `0|${told.length}`;
    }
    const first = repeat ? 1 : 0;
    const end = first + wholeOf(read, 0);
    if (`${first}|${end}` !== seenShown) {
      seenShown = `${first}|${end}`;
      [...message.children].forEach((one, i) => one.classList.toggle('vh', i < first || i >= end));
    }
  }

  // ---------------------------------------------------------------- the controls and the count-in

  // Puts a button at its rectangle of the Layout.
  function seat(node, rect) {
    const at = rectIn(rect, layout.controls);
    vars(node, { '--bx': at.x, '--by': at.y, '--bw': at.w, '--bh': at.h });
  }

  // The buttons practice has, or the five of a replay: which there are, in which order, and where Back and Menu stand, which both
  // have. All of them stay in the document.
  function setOut(isReplay) {
    if (isReplay === isReplaySet) return;
    isReplaySet = isReplay;
    controls.setAttribute('aria-label', isReplay ? 'Replay controls' : 'Practice controls');
    arrange(controls, isReplay ? [back, main, forward, done, menu, pause, yes, no] : [...inOrder, forward, done]);
    const at = isReplay ? replayAt : layout.controls;
    seat(back, at.back);
    if (at.menu) seat(menu, at.menu);
    menu.hidden = !at.menu;
    forward.hidden = !isReplay;
    done.hidden = !isReplay;
    const hasWords = isWorded && !isReplay;
    for (const [node, name, text] of marked) {
      node.classList.toggle('bare', !hasWords);
      node.innerHTML = iconSvg(name) + (hasWords ? `<span class="lbl" aria-hidden="true">${text}</span>` : '');
    }
  }

  function drawControls(model) {
    const { offer } = model.practice;
    const isReplay = Boolean(model.replay);
    const facts = mainButton(model);
    const key = `${isReplay ? 'replay' : offer}|${facts.key}|${facts.solid}`;
    if (key === mainKey) return;
    mainKey = key;
    setOut(isReplay);
    const beside = !offer && facts.pause && layout.controls.pause !== null;
    pause.hidden = !beside;
    main.hidden = Boolean(offer);
    back.hidden = Boolean(offer) && layout.controls.direction === 'row';
    yes.hidden = !offer;
    no.hidden = !offer;
    if (offer) {
      offered = offer;
      letter(yes, { label: ANSWER_LABELS[offer][0][0], icon: offer, solid: true });
      letter(no, { label: ANSWER_LABELS.both[0][0], icon: 'both', solid: false });
      return;
    }
    seat(main, isReplay ? replayAt.main : beside ? layout.controls.main : layout.controls.whole);
    main.dataset.does = facts.key;
    main.classList.toggle('bare', isReplay && !replayPlans.get(facts.label).label); // its mark alone, as large as the others
    letter(main, facts, isReplay ? replayPlans : bigPlans);
  }

  // Letters a big button: a block of ink or an outline, with its mark and its label as they were planned for it.
  function letter(node, { label, icon, solid }, plans = bigPlans) {
    const how = plans.get(label);
    const stacked = layout.controls.direction === 'column';
    node.classList.toggle('out', !solid);
    node.classList.toggle('stack', stacked);
    node.classList.toggle('tight', how.icon === BUTTON_ICON_SMALL);
    node.setAttribute('aria-label', label);
    let inside = how.icon ? iconSvg(icon) : '';
    if (how.label) {
      const slack = stacked ? 0 : ((1 - how.label.squeeze) * how.em * how.label.size) / 2;
      const style = `--bfs:${px(how.label.size)};--bsq:${how.label.squeeze};--bpull:${px(-slack)}`;
      const lines = how.lines.map((text) => `<span><span class="lbl">${text}</span></span>`).join('');
      inside += `<span class="sg-words" aria-hidden="true" style="${style}">${lines}</span>`;
    }
    node.innerHTML = inside;
  }

  function drawCount(practice) {
    const counting = practice.state === 'countin' && practice.countIn;
    const key = counting ? `${practice.countIn.beat}/${practice.countIn.of}` : '';
    if (key === countKey) return;
    countKey = key;
    if (!counting) return;
    const { beat: now, of, barBeat } = practice.countIn;
    numeral.textContent = String(now > 0 ? barBeat : 1); // a count-in begins with a bar
    const total = clamp(Math.max(of, now), 0, PIPS_MOST);
    beats.innerHTML = Array.from({ length: total }, (_, i) => `<i${i < now ? ' class="on"' : ''}></i>`).join('');
  }

  return {
    update(state) {
      if (dead || !state || !state.model || !state.layout || !state.display) return;
      const { model } = state;
      if (!model.practice) return;
      if (state.layout !== layout || state.display !== display || !measuredAll) build(state.layout, state.display);
      modelShown = model;
      hearOut(model.practice, model.settings.mode);
      drawPlace(model);
      drawSign(model);
      drawControls(model);
      drawCount(model.practice);
    },
    heard(event) {
      if (dead || !layout || !event) return;
      levelHeard = Number.isFinite(event.level) ? event.level : -120;
      setLevel(levelHeard);
      if (!liveOn) return;
      notesHeard = event.notes;
      liveWanted = heardNames(notesHeard, display.names, liveMost);
      showLive(false);
    },
    destroy() {
      if (dead) return;
      dead = true;
      win.clearTimeout(liveTimer);
      win.clearTimeout(saidTimer);
      modelShown = null;
      resultsShown = null;
      notesHeard = [];
      written.clear();
      for (const root of [roots.place, roots.sign, roots.controls, roots.count]) {
        root.replaceChildren();
        for (const name of ['rows', 'lines', 'at', 'dir']) delete root.dataset[name];
      }
    },
  };
}

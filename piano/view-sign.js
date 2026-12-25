/**
 * view-sign.js: THE SIGN. The blocks of the practice screen that belong together: the place line (where am I),
 * the listening sign (what the app hears and what it decided), the three controls, and the numeral of a count-in.
 *
 * ---------------------------------------------------------------------------------------------------- contract
 *
 * export function createSign(roots, { onAction }) -> { update(state), heard({ level, notes }), destroy() }
 *
 * WHAT IT IS GIVEN
 * - `roots`: `{ place, sign, controls, count }`, four empty elements the view owns, classes `part part-sign
 *   part-sign-place`, `part part-sign part-sign-line`, `part part-sign part-sign-controls` and `part part-sign
 *   part-sign-count`, already placed and sized at `layout.place`, `layout.sign`, `layout.controls` and
 *   `layout.count` (position absolute, overflow hidden, `contain: strict`; each root's corner is the corner of
 *   its rectangle). The part owns their children and may toggle classes and data- attributes on them; it never
 *   sets their inline style. In the document the place line comes first and the sign and the controls last,
 *   which is also the order of the Tab key.
 *   `roots.count` is the square for the numeral of a count-in, 57 px or more on every phone, above the other
 *   blocks and deaf to the pointer. THE VIEW SHOWS IT ONLY DURING A COUNT-IN (`practice.state === 'countin'`
 *   with `practice.countIn`) and hides it otherwise. Where the sign has two lines it is the right-hand end of
 *   the sign, as tall as the sign (`layout.count.inSign` true: keep what the sign shows during a count-in out
 *   of its last `layout.count.w` px). Where the sign is one low line (a phone on its side) it stands over the
 *   far end of the strip's lanes (`inSign` false) and covers what the strip shows there: give it a ground.
 * - `onAction(action)`: the only way anything leaves the part. From the controls: `{ type: 'back' }`,
 *   `{ type: 'main' }`, `{ type: 'menu', open: true }`. From the song map and the bar cells of the place line:
 *   `{ type: 'section', index }` and `{ type: 'seek', step }`. Nothing else.
 * - `update(state)` on every render while the practice screen shows. Synchronous. `state` is a new object:
 *     - `model`: the Model of ui-build.md 1.2. Read `model.practice` (step, section, state 'ready' | 'countin' |
 *       'playing' | 'paused' | 'finished', countIn { beat, of, barBeat }, verdict { kind, have, missing, wrong, tries, of },
 *       lastAdvance { step, status }, message, results, range, revision), `model.settings` (mode, hands, loop,
 *       through, tempo), `model.input` (source, status, warnings), `model.song`, `model.chart.sections`.
 *     - `layout`: the Layout (view-layout.js), THE SAME OBJECT until the window or the facts change.
 *       `layout.place`: `rows` (2: the section and the song map above, the bar and its cells below, each `row` px
 *       high; 1: all on one line, the cells giving way first), `row`, `label` (size of its labels).
 *       `layout.sign`: `lines` (2: state word above the message line; 1: both on one line, in a block that may be
 *       as low as 39 px, which is why the count-in numeral has a root of its own), `label`, `text` (the
 *       message's size, 25 or more). `layout.count`: the square of `roots.count`, with `inSign`.
 *       `layout.signAt` ('row': the sign has a row of its own; 'beside': it stands left of the controls in the
 *       bottom row). `layout.controls`: `direction` ('row' along the bottom | 'column' down the
 *       right-hand side), `back`, `main`, `menu` (rectangles from the corner of the VIEW: place them with
 *       view-layout.js `rectIn(layout.controls.main, layout.controls)`; every one is 64 px or more each way),
 *       `captions` (room for a word beside the marks of Back and Menu), `label`. As custom properties: --label,
 *       --text, --small.
 *     - `display`: the Display (view-data.js); never null on the practice screen. `display.sections[i]`
 *       (`letter`, `name`, `firstStep`, `lastStep`, `barFrom`, `barTo`) for the song map, `display.bars` for the
 *       bar cells (`number`, `firstStep`, `lastStep`, `section`), `display.steps[step].bar`, `display.names[midi]`
 *       for the heard chips.
 *     - `letters`: not used by the sign.
 * - `heard({ level, notes })` on every `hear` event, 10 to 20 a second: `level` in dBFS (-120 is silence),
 *   `notes` `[{ midi, strength 0..1 }]`, strongest first. The lamp, the level meter and the heard chips move
 *   here: classes, transforms and opacity; chip texts change at most 4 times a second; no layout.
 *
 * WHAT IT MUST DRAW (ui-build.md section 4; the bandstand mock-up is the model)
 * - Place line: the section's rehearsal letter and name, the song map (every section a lettered cell, the
 *   current one filled, each a button), the bar number, and the cells of the bars of the stretch, which fill as
 *   they are played. Present at every height: on one row it keeps the letter, the name and the bar.
 * - Listening sign: a lamp and a state word for what the input is doing ('Listening', 'Paused', 'Starting',
 *   and the warnings of `model.input`, in the short words of WARNING_LINES while there is no message), the level,
 *   and the one message line (`practice.message`, set with view-glyphs.js textHtml so that flats and sharps are
 *   drawn). The message line is THE ONLY LIVE REGION of the whole page (`aria-live="polite"`): nothing else in any
 *   part announces itself. So the controller's sentences say the state too ('Paused. Nothing is counted.'); a first
 *   sentence that is the state word is not shown.
 *   The verdict by shape and word, never by colour alone: confirmed, wrong (cross), not sure (dashed ring),
 *   moved on by the player (chevrons). The heard chips (names of the keys sounding now) and the try pips
 *   (`verdict.tries` of `verdict.of`).
 * - Count-in: a large numeral filling `roots.count`, and a square for every beat of the count under it. The numeral
 *   is the beat of the bar (`practice.countIn.barBeat`): a player who comes in on the fourth beat is counted in 1 2
 *   3 4 1 2 3. The squares are the count itself (`.beat` of `.of`), so that its end is seen coming; the sign says
 *   that to a screen reader.
 * - Controls: real buttons at the Layout's rectangles. Back (`back`), the big button (`main`: in follow
 *   "I played it" with the dashed ring after an unsure strike and chevrons otherwise; in play-along and listen
 *   start, pause, continue; its label says which), Menu (`{ type: 'menu', open: true }`). Their marks are drawn
 *   (view-glyphs.js iconSvg), their names real text or aria-label.
 *
 * WHAT IT MUST NEVER DO
 * - Reach outside its roots, listen on document or window (Space, the arrows and Escape are the view's), set
 *   focus or keep it after a pointer tap (the view gives focus back to the page), start timers that outlive
 *   destroy().
 * - Measure the document on a step, rebuild on a step what did not change, or change a text more often than
 *   4 times a second from heard().
 * - Decide layout with media queries, or by reading the window.
 * - Import another part or view.js. It may import view-glyphs.js, view-layout.js, view-data.js and theory.js.
 * - Set any text under 25 px, make a control smaller than its rectangle, or say anything with an exclamation
 *   mark (the words are the controller's: show `practice.message` as it is).
 *
 * CSS: view-sign.css, every selector under `.part-sign`. Tokens and shared classes come from style.css.
 *
 * ------------------------------------------------------------------------------------------- how it is built
 *
 * Everything that can be decided without a document is a function of this file with a test of its own: what the
 * state word is (signWord, signFacts), what the big button says (mainButton), how the bars of a section are
 * filled (barCells), which sections lie behind (mapStates), how many segments of the meter a level lights
 * (meterLit, lampScale), which names follow 'Hears' (heardNames), where a message's sentences end (sentences),
 * and how each line is set out in the width it has (placePlan, cellsPlan, signMetrics, wordRowPlan, fitLabel,
 * buttonPlan, buttonPlans).
 *
 * The widths of the labels are not known before the browser has set them (the label face differs from device to
 * device), so they are measured, and with them every character a sentence is written in: ONCE for a layout and
 * a chart, when either changes, never on a step. The plans are made from those widths; after that a step
 * changes classes, a few texts and transforms, and writes only what differs from what is on show.
 *
 * The tags of createSign are on the function, at the end of this file.
 */

import { iconSvg, nameSvg, nameWidth, STATUS_ICON, textHtml } from './view-glyphs.js';
import { MIN_TEXT, rectIn } from './view-layout.js';

// ---------------------------------------------------------------- numbers of the drawing

const METER_SEGMENTS = 10;
const METER_SHORT = 6; // where the row is short the meter keeps six of its segments
const METER_FLOOR = -58; // dBFS at which the meter shows nothing; a firm note at arm's length arrives at -35 to -15
const METER_SPAN = 60; // dB from nothing to every segment lit: the last two of ten light above -10, where a piano clips
const METER_SEGMENT = 5; // px
const METER_GAP = 2;
const LIVE_MOST = 3; // names shown after 'Hears'
const LIVE_MS = 250; // they change at most four times a second
const PIPS_MOST = 8;
const ROW_GAP = 9; // between the things of the sign's word row
const CHIP_GAP = 5;
const MARK = 14; // the mark of one key of a chord: a square for the left hand, a disc for the right
const ICON = 22; // the mark inside a state word
const ICON_GAP = 8;
const BLOCK_PAD = 9; // inside a state word that is a block, left and right
const BLOCK_BORDER = 3;
const MAP_GAP = 2;
const MAP_PITCH = 7; // the song map without letters: a bar of 5 px and a gap for every section, or wider
const MAP_PITCH_MOST = 14;
const MAP_LETTER_BOX = 10; // what a lettered cell of the map adds to its letter: two borders of 2 and 3 px of air each side
const TRACK_MIN = 40; // a track (a map or the bars as one line) says nothing when shorter
const CELLS_MIN = 40;
const CELL_PITCH = 7; // a bar cell narrower than 5 px cannot be told from a line: the bars become one track then
const BUTTON_ICON = 28;
const BUTTON_GAP = 10;
const BUTTON_ICON_SMALL = 22; // where the mark and the label do not fit a button side by side
const BUTTON_GAP_SMALL = 8;
const SQUEEZE_MOST = 0.86; // a label is never drawn narrower than this share of its width
// The characters sentences are written in. Each is measured once in the face of this device, so that the width a
// sentence needs can be added up without measuring anything while the song is played.
const TEXT_CHARS = ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~';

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
// How a step that is finished is called where a mark stands for it (the summary's words).
const STATUS_WORD = Object.freeze({
  hit: 'confirmed', early: 'early', late: 'late', miss: 'missed', skipped: 'moved on by you', unconfirmed: 'not confirmed',
});

/**
 * Every state word the sign can show, for whoever must know how wide they are (the part measures them once per
 * layout). Labels are set in capitals by the CSS; here they are written as they are read aloud.
 * @type {ReadonlyArray<string>}
 */
export const SIGN_WORDS = Object.freeze([
  'Listening', 'Hears', 'MIDI keyboard', 'MIDI', 'Screen keys', 'Keys', 'Wrong key', 'Not sure', 'Paused', 'Count in', 'The end', 'Ready',
  'Playing', 'Not listening', 'Mic trouble', 'No input', 'Starting', 'Reconnecting', 'No sound', 'Interrupted', 'No keyboard', 'Mic paused',
]);

/**
 * The state word of the sign: what the app is doing with what it hears, in one or two words.
 *
 * The first of these that holds decides: a count-in ('Count in'); paused ('Paused'); the end of the stretch
 * ('The end'); listen mode ('Ready' before it plays, 'Playing' while it does); no input or one that is off
 * ('Not listening'); an input in trouble ('Mic trouble', or 'No input' for another source), starting ('Starting')
 * or getting its stream back ('Reconnecting'); a warning that means nothing can be heard ('No sound',
 * 'Interrupted', 'No keyboard'); an input that is held ('Mic paused'); not started yet ('Ready'); a wrong key
 * ('Wrong key'); a strike the app could not make out ('Not sure'); a chord being built and plain listening,
 * which are worded by the source: 'Listening' and, while keys sound, 'Hears' for the microphone, 'MIDI
 * keyboard' and 'MIDI', 'Screen keys' and 'Keys'.
 *
 * @param {{ practice: object, settings: object, input: object }} model  the Model, or these three fields of it
 * @returns {{ key: string, word: string, liveWord: string, tone: 'plain' | 'box' | 'unsure' | 'bad' | 'brass', icon: string,
 *   lamp: boolean, live: boolean }}
 *   `key`: 'count' | 'paused' | 'end' | 'ready' | 'playing' | 'off' | 'trouble' | 'starting' | 'recovering' | a
 *   code of a critical warning | 'held' | 'wrong' | 'unsure' | 'building' | 'listening'. `word`: the text.
 *   `liveWord`: what replaces it while keys sound (only with `live`). `tone`: how the word is drawn: bare, in a
 *   box, in a dashed box (the app is in doubt, or cannot hear), as a block of the wrong-key colour, as a block of
 *   brass. `icon`: a key of view-glyphs.js ICONS, or ''. `lamp`: whether the lamp is lit, which is whether what
 *   is played now is heard and counted. `live`: whether the names of the keys sounding follow the word.
 */
export function signWord({ practice, settings, input }) {
  const mode = settings.mode;
  const state = practice.state;
  const source = input.source;
  const warnings = Array.isArray(input.warnings) ? input.warnings : [];
  const critical = warnings.find((warning) => Object.hasOwn(CRITICAL, warning.code));
  const hearing = mode !== 'listen' && source !== 'none' && input.status === 'listening' && !critical;
  const say = (key, word, tone, icon = '', more = {}) => ({ key, word, liveWord: '', tone, icon, lamp: false, live: false, ...more });
  if (state === 'countin' && practice.countIn) return say('count', 'Count in', 'brass', '', { lamp: hearing });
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
  if (kind === 'unsure') return say('unsure', 'Not sure', 'unsure', 'q', { lamp: true });
  const live = LIVE_WORD[source] || LIVE_WORD.mic;
  if (kind === 'building') return say('building', live, 'plain', '', { lamp: true });
  return say('listening', IDLE_WORD[source] || IDLE_WORD.mic, 'plain', '', { lamp: true, live: true, liveWord: live });
}

/**
 * Everything the listening sign shows for a Model, as plain data: the state word and what stands beside it.
 *
 * @param {{ practice: object, settings: object, input: object }} model
 * @param {{ names: string[], steps: object[] }} display  view-data.js Display: the names of the keys and the
 *   hands of the step that is due
 * @returns {{ word: ReturnType<typeof signWord>, listens: boolean,
 *   chips: Array<{ midi: number, name: string, kind: 'have' | 'wrong', hand: 'L' | 'R' | '' }>,
 *   pending: Array<'L' | 'R' | ''>, pips: { on: number, of: number } | null, beat: { beat: number, of: number } | null,
 *   last: { status: string, icon: string, label: string } | null, message: string,
 *   warning: { code: string, message: string, critical: boolean } | null }}
 *   `listens`: whether there is an input whose lamp and level are worth a place (not in listen mode, not without
 *   a source). `chips`: the keys of a chord that count so far ('have': while it is being built, and after a strike that
 *   could not be made out), or the keys heard instead of the step's ('wrong'), from the lowest up, each with
 *   the hand that plays it at this step ('' when neither does). `pending`: one entry for every key of the step
 *   not heard yet: the hand that plays it.
 *   `pips`: the unsure tries at this step, when the app moves on by itself after `of` of them (at most 8 are
 *   drawn). `beat`: the beat of a count-in once it has begun. `last`: how the step before ended, while the
 *   next one is waited for. `message`: `practice.message`. `warning`: the warning of the input to show, one that
 *   means nothing can be heard before any other, in the words of WARNING_LINES; null when there is none.
 */
export function signFacts({ practice, settings, input }, display) {
  const word = signWord({ practice, settings, input });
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
  const waited = word.key === 'listening' || word.key === 'building';
  const last = waited && advance && Object.hasOwn(STATUS_ICON, advance.status)
    ? { status: advance.status, icon: STATUS_ICON[advance.status], label: `Last step: ${STATUS_WORD[advance.status]}` }
    : null;
  const warnings = Array.isArray(input.warnings) ? input.warnings.filter((warning) => warning && warning.message) : [];
  const first = warnings.find((warning) => Object.hasOwn(CRITICAL, warning.code)) || warnings[0] || null;
  const said = first && Object.hasOwn(WARNING_LINES, first.code) ? WARNING_LINES[first.code] : first && first.message;
  const warning = first ? { code: first.code, message: said, critical: Object.hasOwn(CRITICAL, first.code) } : null;
  const listens = settings.mode !== 'listen' && input.source !== 'none';
  return { word, listens, chips, pending, pips, beat, last, message: practice.message || '', warning };
}

/**
 * What the big button does now, and says.
 *
 * Paused: 'Continue'. Running by the clock (play-along, listen, and their count-in): 'Pause'. Follow, while it
 * listens: 'I played it', with the dashed ring when this go at the step has had a strike the app could not make
 * out (the step will end as not confirmed) and the chevrons otherwise (moved on by the player); `attention`
 * while a wrong or unsure verdict stands, which is when the button is the way on. Anything else is waiting to
 * begin: 'Play' in listen mode, 'Start' otherwise.
 *
 * @param {{ practice: object, settings: object }} model
 * @returns {{ key: 'continue' | 'pause' | 'played' | 'played-unsure' | 'play' | 'start', label: string, icon: string, attention: boolean }}
 */
export function mainButton({ practice, settings }) {
  const state = practice.state;
  if (state === 'paused') return { key: 'continue', label: 'Continue', icon: 'tri', attention: false };
  if (state === 'playing' || state === 'countin') {
    if (settings.mode !== 'follow') return { key: 'pause', label: 'Pause', icon: 'pause', attention: false };
    const result = practice.results[practice.step];
    const unsure = Boolean(result && result.unclear > 0);
    const kind = practice.verdict.kind;
    const attention = kind === 'wrong' || kind === 'unsure';
    return { key: unsure ? 'played-unsure' : 'played', label: 'I played it', icon: unsure ? 'ring' : 'skip', attention };
  }
  if (settings.mode === 'listen') return { key: 'play', label: 'Play', icon: 'tri', attention: false };
  return { key: 'start', label: 'Start', icon: 'tri', attention: false };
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
 *   bar play is in (0: a pickup bar); at the end of the stretch, of its last bar. `current`: the index in `bars`
 *   of that bar, or -1 when it is not in this section or the stretch is finished. `bars[i].step`: where a tap on
 *   the bar goes: its first step (for a bar without steps, the next step after it). `fill`: 0 to 1.
 */
export function barCells(display, practice, mode) {
  const lastStep = display.steps.length - 1;
  const section = clamp(Math.floor(practice.section) || 0, 0, display.sections.length - 1);
  const { barFrom, barTo } = display.sections[section];
  const finished = practice.step > lastStep;
  const at = clamp(practice.step, 0, lastStep);
  const number = lastStep >= 0 ? display.steps[at].bar : 0;
  const { from, to } = practice.range;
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

// ---------------------------------------------------------------- setting a line out in the width it has

/**
 * How the place line is set out in its width.
 *
 * Kept before anything else: the boxed letter, the name and the bar ('Bar 12'; where the three do not fit beside
 * one another, the number alone in a block). A name too long for the line is cut short, and then a little
 * shorter still, so that the map and the cells keep a place.
 *
 * On two rows the section and the map take the upper one, the bar and its cells the lower one. On one row the
 * map and the cells share what the three leave, the first of these that fits: the map with its letters beside
 * the cells; the map as narrow bars beside the cells; the map with its letters alone; as narrow bars alone; as
 * one track beside the cells; as one track alone; nothing.
 *
 * The map carries its letters only where all of them fit at 25 px (and, beside the cells, where the longest
 * section still has 8 px a bar). Otherwise it is a row of narrow bars, a button each all the same; and where
 * there are too many sections even for that, one track with a marker, which is a picture and no control.
 *
 * @param {object} facts
 * @param {number} facts.width  of the place line, px
 * @param {1 | 2} facts.rows
 * @param {number} facts.label  size of its labels, px
 * @param {number} facts.sections  how many sections the song has
 * @param {number} facts.longest  the most bars any section has
 * @param {{ letter: number, name: number, bar: number, number: number, mapLetter: number }} facts.widths  px, measured:
 *   the box of the widest rehearsal letter, the widest section name, the widest 'Bar 12', the widest block of a
 *   bar number, the widest letter at the size the map sets them
 * @returns {{ pad: number, gap: number, name: number, bar: 'word' | 'number', barWidth: number,
 *   map: { mode: 'letters' | 'cells' | 'track', width: number } | null, cells: number }}
 *   `pad`: space at both ends. `gap`: between two things. `name`: the width of the column the name stands in.
 *   `barWidth`: the width of the column of the bar. `map`: null when there is no room, or one section.
 *   `cells`: the width the bar cells share, 0 for none.
 */
export function placePlan({ width, rows, label, sections, longest, widths }) {
  const pad = width >= 700 ? 18 : 12;
  const gap = Math.round(label * 0.3);
  const room = Math.max(0, width - 2 * pad);
  const many = sections > 1;
  const lettered = sections * (widths.mapLetter + MAP_LETTER_BOX) + (sections - 1) * MAP_GAP;
  const narrow = sections * MAP_PITCH - MAP_GAP;
  const widest = sections * MAP_PITCH_MOST - MAP_GAP;
  const roomy = sections * Math.round(label * 1.5) + (sections - 1) * MAP_GAP;
  const wanted = clamp(longest, 1, 20) * 8;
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
    return { pad, gap, name, bar, barWidth, map, cells: cells >= CELLS_MIN ? cells : 0 };
  }

  // One row. The most the name can have is the row less the letter and the number of the bar.
  const most = Math.max(0, room - widths.letter - gap - widths.number - gap);
  let name = widths.name;
  if (name > most) {
    const others = (many ? narrow + gap : 0) + wanted + gap;
    name = clamp(room - widths.letter - gap - widths.bar - gap - others, Math.min(most, Math.round(room * 0.35)), most);
  }
  const bar = widths.letter + gap + name + gap + widths.bar <= room ? 'word' : 'number';
  const barWidth = bar === 'word' ? widths.bar : widths.number;
  // What the map and the cells share; each of them costs a gap as well.
  const left = room - widths.letter - gap - name - gap - barWidth;
  let map = null;
  let cells = 0;
  if (!many) {
    cells = left - gap;
  } else if (left >= lettered + gap + wanted + gap) {
    map = mapOf('letters', clamp(left * 0.42, lettered, roomy));
    cells = left - map.width - 2 * gap;
  } else if (left >= narrow + gap + CELLS_MIN + gap) {
    map = mapOf('cells', clamp(left * 0.3, narrow, widest));
    cells = left - map.width - 2 * gap;
  } else if (left >= lettered + gap) {
    map = mapOf('letters', lettered);
  } else if (left >= narrow + gap) {
    map = mapOf('cells', Math.min(left - gap, widest));
  } else if (left >= TRACK_MIN + gap + CELLS_MIN + gap) {
    map = mapOf('track', clamp(left * 0.3, TRACK_MIN, 160));
    cells = left - map.width - 2 * gap;
  } else if (left >= TRACK_MIN + gap) {
    map = mapOf('track', Math.min(left - gap, 160));
  }
  cells = Math.floor(cells);
  return { pad, gap, name, bar, barWidth, map, cells: cells >= CELLS_MIN ? cells : 0 };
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
 * @returns {{ top: number, message: number, messageLines: 1 | 2, lamp: number, meter: number, name: number }}
 *   `top`: height of the row of the lamp, the meter and the state word (the word's block is as tall): 1.3 of the
 *   label where the sign has the height. `message`: height of one line of the message. `messageLines`: 2 where
 *   the sign is tall enough for a second line of it under a row of 1.12 of the label or more.
 *   `lamp`: diameter of the lamp. `meter`: height of the meter. `name`: size of the drawn names of the chips
 *   (25 or more).
 */
export function signMetrics({ h, lines, label, text }) {
  const message = Math.ceil(text * 1.16);
  const roomy = Math.round(label * 1.3); // the row of the word where nothing presses on it
  const snug = Math.round(label * 1.12); // the lowest it is made to give the message its second line
  const two = h - 2 * message - 4; // what two lines of message leave the row
  const messageLines = lines === 2 && two >= snug ? 2 : 1;
  const top = lines === 1 ? Math.max(label, h - 6) : messageLines === 2 ? Math.min(roomy, two) : clamp(h - message, label, roomy);
  const name = clamp(Math.round(label * 1.06), MIN_TEXT, Math.max(MIN_TEXT, Math.floor((top - 6) / 0.7776)));
  return { top, message, messageLines, lamp: clamp(top - 8, 20, 31), meter: clamp(top - 10, 14, 24), name };
}

/**
 * What the row of the state word shows in the width it has.
 *
 * The word always. Then, while room is left, in this order: the lamp if it comes first (`lampFirst`: beside a
 * plain word the lamp is the shape that says the app listens; a word in a block is its own shape), the try pips,
 * the first sentence of the message on a one-line sign (`first`), the lamp otherwise, the rest of the share the
 * message keeps of a one-line sign (`message`), the mark of the last step; then the chips and the level meter: the
 * chips first, unless `prefer` is 'meter' (then the meter with six segments comes before them).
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
 * @param {number} [need.last]
 * @param {number[]} [need.names]  the width of every name chip, in order
 * @param {number} [need.marks]  how many marks of keys still missing follow the names
 * @param {number} [need.compact]  how many marks the chord is when drawn without names; 0: it is never drawn so
 * @param {boolean} [need.upTo]  the names are those after 'Hears'
 * @param {'chips' | 'meter'} [need.prefer]
 * @param {[number, number]} [need.meter]  the meter with ten segments and with six
 * @param {number} [need.gap]  between two things (9)
 * @param {number} [need.chipGap]  between two chips or marks (5)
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
      const cost = width + (plan.names ? chipGap : gap);
      if (left < cost) break;
      left -= cost;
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
 * Fits a label into a width: at its size if it fits; else smaller, down to 25 px; else at 25 px and drawn
 * narrower, down to 0.86 of its width; else not at all.
 * @param {number} width  of the label at `size`, px
 * @param {number} room  px
 * @param {number} size  the size the label is wanted at, px
 * @returns {{ size: number, squeeze: number } | null}  `squeeze`: 1, or the share of its width it is drawn at
 */
export function fitLabel(width, room, size) {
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
 * smaller and then narrower if that is what it takes (fitLabel: down to 25 px and to 0.86 of its width); else
 * the label alone (fitLabel again); else the mark alone.
 * In a column (`stacked`: a tall button at the side): the mark above the words, one word to a line; the mark is
 * left out when the height is short, the words when the widest of them cannot be fitted.
 * A frame of 10 px inside the edge is kept clear: the inner frame of the big button and the focus ring are
 * drawn there.
 *
 * @param {object} facts
 * @param {number} facts.w  the button, px
 * @param {number} facts.h
 * @param {boolean} facts.stacked
 * @param {number} facts.size  the size the label is wanted at
 * @param {number} facts.full  width of the whole label at that size
 * @param {number[]} facts.words  width of each of its words
 * @returns {{ icon: 0 | 22 | 28, label: { size: number, squeeze: number } | null, stacked: boolean }}  `icon`: the size
 *   of the mark, 0 for none
 */
export function buttonPlan({ w, h, stacked, size, full, words }) {
  const clear = w - 24;
  if (!stacked) {
    if (BUTTON_ICON + BUTTON_GAP + full <= clear) return { icon: BUTTON_ICON, label: { size, squeeze: 1 }, stacked };
    // The mark says what a press will do (move on, or leave the step unconfirmed): it gives way last.
    const beside = fitLabel(full, clear - BUTTON_ICON_SMALL - BUTTON_GAP_SMALL, size);
    if (beside) return { icon: BUTTON_ICON_SMALL, label: beside, stacked };
    const label = fitLabel(full, clear, size);
    return { icon: label ? 0 : BUTTON_ICON, label, stacked };
  }
  const label = fitLabel(Math.max(...words), w - 20, size);
  if (!label) return { icon: BUTTON_ICON, label: null, stacked };
  const lines = words.length * Math.ceil(label.size * 1.04);
  if (lines > h - 20) return { icon: BUTTON_ICON, label: null, stacked };
  return { icon: BUTTON_ICON + 8 + lines <= h - 24 ? BUTTON_ICON : 0, label, stacked };
}

/**
 * The plans of every label one button can carry (buttonPlan for each), evened out so that the button does not
 * change its lettering when it changes its word: every label at the smallest size any of them needs, and the
 * small mark for all where one of them needs it.
 * @param {{ w: number, h: number, stacked: boolean, size: number }} button
 * @param {Array<{ full: number, words: number[] }>} labels
 * @returns {Array<ReturnType<typeof buttonPlan>>} in the order of `labels`
 */
export function buttonPlans(button, labels) {
  const plans = labels.map((label) => buttonPlan({ ...button, ...label }));
  const worded = plans.filter((plan) => plan.label);
  const size = Math.min(button.size, ...worded.map((plan) => plan.label.size));
  const small = worded.some((plan) => plan.icon === BUTTON_ICON_SMALL);
  const even = (plan) => ({ ...plan, icon: plan.icon && small ? BUTTON_ICON_SMALL : plan.icon, label: { ...plan.label, size } });
  return plans.map((plan) => (plan.label ? even(plan) : plan));
}

// ---------------------------------------------------------------- the part

const WORDS_OF_BUTTONS = ['I played it', 'Start', 'Play', 'Pause', 'Continue'];
const barWord = (number) => (number === 0 ? 'Pickup' : `Bar ${number}`);
const barShort = (number) => (number === 0 ? 'P' : String(number));

/**
 * Makes the sign in its four roots. The contract is the head of this file: what it is given, what it must draw
 * and what it must never do.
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
  const px = (value) => `${Math.round(value * 100) / 100}px`;
  const vars = (node, values) => {
    for (const [name, value] of Object.entries(values)) node.style.setProperty(name, typeof value === 'number' ? px(value) : value);
  };

  // ---- the place line: [letter] name | song map | bar cells | bar
  const place = group('sg-place', roots.place, 'Where you are');
  const rowA = el('div', 'sg-row', place);
  const rowB = el('div', 'sg-row', place);
  const letterBox = el('span', 'sg-letter', null);
  letterBox.innerHTML = '<span class="vh">Section </span><span class="lbl"></span>';
  const letterText = letterBox.lastElementChild;
  const nameBox = el('span', 'sg-name', null);
  const nameText = el('span', 'lbl', nameBox);
  const map = group('sg-map', null, 'Sections of the song');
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
  const line = el('div', 'sg-line', sign);
  // THE ONLY LIVE REGION OF THE PAGE. It stays in the document, empty when there is nothing to say.
  const message = el('p', 'sg-msg txt', line);
  message.setAttribute('aria-live', 'polite');
  message.setAttribute('aria-atomic', 'true');
  const warn = el('p', 'sg-warn txt', line);

  // ---- the controls
  const controls = group('sg-controls', roots.controls, 'Practice controls');
  const button = (cls, action) => {
    const node = el('button', `btn ${cls}`, controls);
    node.type = 'button';
    node.addEventListener('click', () => onAction(action));
    return node;
  };
  const back = button('sg-back', { type: 'back' });
  back.setAttribute('aria-label', 'Back');
  const main = button('sg-main', { type: 'main' });
  const menu = button('sg-menu', { type: 'menu', open: true });
  menu.setAttribute('aria-label', 'Menu');
  menu.setAttribute('aria-haspopup', 'dialog');

  // ---- the numeral of a count-in (the sign says the same in words, so this is a picture only)
  const count = el('div', 'sg-count', roots.count);
  count.setAttribute('aria-hidden', 'true');
  const numeral = el('span', 'lbl', count);
  const beats = el('span', 'sg-beats', count);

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
  let signPad = 12; // the sign's space at both ends
  let charWidths = new Map(); // what each character of running text takes in the message line, px
  let charWide = 24; // a character never met
  let charSign = 16; // a drawn flat, sharp or natural
  let wordWidths = new Map(); // state word -> px at the sign's label size
  let liveNameWidth = 0; // the widest name a key of this chart can have, drawn at the chips' size
  let mainPlans = new Map(); // label of the big button -> how it is set (buttonPlans)
  let mapNodes = []; // the buttons of the song map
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
  let messageShown = null;
  let repeatShown = false;
  let mainKey = '';
  let countKey = '';
  let lampOn = false;
  let liveOn = false;
  let liveMost = 0;
  let meterSegments = 0;
  let litShown = 0;
  let scaleShown = -1;
  let levelHeard = -120;
  let liveWanted = [];
  let liveShown = '';
  let liveAt = -Infinity;
  let liveTimer = 0;
  let dead = false;

  // A message as its sentences, each an element of its own: where the line is one line, CSS shows as many whole
  // sentences as fit and cuts only a first sentence that is longer than the line. `mark`: markup that leads it.
  const sentencesHtml = (text, mark) => sentences(text).map((one, i) => `<span>${i === 0 ? mark : ''}${textHtml(one)}</span>`).join(' ');

  const clock = () => (win && win.performance && typeof win.performance.now === 'function' ? win.performance.now() : Date.now());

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

  // What a sentence of the message needs on its line, from the widths of its characters (a drawn sign of a note
  // name and a character never met are taken as wide ones), with 4 px to spare.
  function sentenceWidth(text) {
    let width = 4;
    for (const char of text) width += charWidths.get(char) ?? ('\u266d\u266f\u266e'.includes(char) ? charSign : charWide);
    return Math.ceil(width);
  }

  // ---------------------------------------------------------------- built once for a layout and a chart

  function build(nextLayout, nextDisplay) {
    layout = nextLayout;
    display = nextDisplay;
    measuredAll = true;
    const { place: placeAt, sign: signAt, controls: controlsAt, count: countAt } = layout;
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
      { text: 'Menu', size: buttonSize },
    ];
    const fixed = items.length;
    for (const text of names) items.push({ text, size: label });
    for (const text of letters) items.push({ text, size: label }, { text, size: mapLetter });
    for (const text of SIGN_WORDS) items.push({ text, size: signAt.label });
    for (const text of WORDS_OF_BUTTONS) for (const part of [text, ...text.split(' ')]) items.push({ text: part, size: buttonSize });
    for (const char of TEXT_CHARS) items.push({ text: char, size: signAt.text, face: 'txt' });
    const widths = widthsOf(items);
    charWidths = new Map([...TEXT_CHARS].map((char, i) => [char, widths[items.length - TEXT_CHARS.length + i]]));
    charWide = charWidths.get('W');
    charSign = signAt.text * 0.62;
    let next = fixed;
    const take = (n) => widths.slice(next, (next += n));
    const nameWidths = take(names.length);
    const letterWidths = take(letters.length * 2);
    wordWidths = new Map(SIGN_WORDS.map((text, i) => [text, widths[next + i]]));
    next += SIGN_WORDS.length;
    liveNameWidth = Math.ceil(Math.max(0, ...[...new Set(display.names.filter(Boolean))].map(nameWidth)) * metrics.name);

    // -- the place line
    const tight = placeAt.row < label + 8; // a low row: thinner lines round the letter
    const border = tight ? 2 : 3;
    const letterPad = Math.round(label * 0.2);
    const blockPad = Math.round(label * 0.2);
    const letterWidth = Math.max(...letterWidths.filter((_, i) => i % 2 === 0)) + 2 * letterPad + 2 * border;
    plan = placePlan({
      width: placeAt.w,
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
    vars(place, {
      '--sg-pad': plan.pad,
      '--sg-gap': plan.gap,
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
      '--sg-sky': Math.min(placeAt.row - 8, 26),
      '--sg-cell': clamp(placeAt.row - 18, 14, 22),
    });
    // The order of the things, which is also the order they are read in.
    if (placeAt.rows === 2) {
      rowA.replaceChildren(letterBox, nameBox, map);
      rowB.replaceChildren(barBox, cells);
    } else {
      rowA.replaceChildren(letterBox, nameBox, map, cells, barBox);
      rowB.replaceChildren();
    }
    rowB.hidden = placeAt.rows !== 2;
    barBox.dataset.form = plan.bar;
    map.hidden = !plan.map;
    cells.hidden = !plan.cells;
    map.dataset.mode = plan.map ? plan.map.mode : '';
    track = null;
    mapNodes = [];
    if (plan.map && plan.map.mode === 'track') {
      map.innerHTML = '<span class="sg-track"><i></i></span>';
      track = map.firstElementChild.firstElementChild;
      // The marker moves inside the frame of the track (2 px a side), from one end right to the other.
      trackRun = Math.max(0, plan.map.width - 4);
      trackMark = Math.min(trackRun, Math.max(6, trackRun / sections.length));
      track.style.width = px(trackMark);
    } else if (plan.map) {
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
    } else {
      map.replaceChildren();
    }
    mapShown = mapNodes.map(() => 'todo');
    sectionShown = -1;
    barShown = null;
    placeKey = '';

    // -- the listening sign
    const oneLine = signAt.lines === 1;
    roots.sign.dataset.lines = String(signAt.lines);
    roots.sign.dataset.at = oneLine ? 'line' : layout.signAt;
    signPad = layout.place.w >= 700 && !oneLine ? 18 : 12; // in line with the place line above it
    vars(sign, {
      '--sg-pad': signPad,
      '--sg-label': signAt.label,
      '--sg-text': signAt.text,
      '--sg-top': metrics.top,
      '--sg-msg': metrics.message,
      '--sg-msg-lines': String(metrics.messageLines),
      '--sg-lamp': metrics.lamp,
      '--sg-meter': metrics.meter,
      '--sg-chip': metrics.name,
      '--sg-count': countAt.inSign ? countAt.w : 0,
    });
    sign.dataset.msg = String(metrics.messageLines);
    signKey = '';

    // -- the controls
    const stacked = controlsAt.direction === 'column';
    roots.controls.dataset.dir = controlsAt.direction;
    vars(controls, { '--sg-label': buttonSize });
    const placed = [[back, controlsAt.back], [main, controlsAt.main], [menu, controlsAt.menu]];
    for (const [node, rect] of placed) {
      const at = rectIn(rect, controlsAt);
      vars(node, { '--bx': at.x, '--by': at.y, '--bw': at.w, '--bh': at.h });
    }
    // The Tab key goes through them as the eye does: along the row, or down the column (where Menu stands above
    // the big button). They are only moved when the order changes: moving a button takes the focus from it.
    const along = stacked ? 'y' : 'x';
    const order = placed.sort(([, a], [, b]) => a[along] - b[along]).map(([node]) => node);
    if (order.some((node, i) => controls.children[i] !== node)) controls.replaceChildren(...order);
    const labels = WORDS_OF_BUTTONS.map((text) => {
      const [full, ...words] = take(text.split(' ').length + 1);
      return { full, words };
    });
    const plans = buttonPlans({ w: controlsAt.main.w, h: controlsAt.main.h, stacked, size: buttonSize }, labels);
    // `em`: how wide the label is for its size, to close up the room a narrowed label leaves at its ends.
    mainPlans = new Map(WORDS_OF_BUTTONS.map((text, i) => [text, { ...plans[i], em: labels[i].full / buttonSize }]));
    const caption = (node, name, text, width, rect) => {
      const worded = controlsAt.captions && BUTTON_ICON + BUTTON_GAP + width <= rect.w - 24;
      node.innerHTML = iconSvg(name) + (worded ? `<span class="lbl" aria-hidden="true">${text}</span>` : '');
    };
    caption(back, 'back', 'Back', widths[3], controlsAt.back);
    caption(menu, 'menu', 'Menu', widths[4], controlsAt.menu);
    mainKey = '';

    // -- the numeral
    roots.count.dataset.at = countAt.inSign ? 'sign' : 'strip';
    const pipsRow = countAt.h >= 64;
    vars(count, { '--sg-num': Math.round(countAt.h * (pipsRow ? 0.66 : 0.76)) });
    beats.hidden = !pipsRow;
    countKey = '';
  }

  // ---------------------------------------------------------------- the place line

  function drawPlace(practice, mode) {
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
  const blockWidth = (text, tone, icon) =>
    (wordWidths.get(text) || 0) + (icon ? ICON + ICON_GAP : 0) + (tone === 'plain' ? 0 : 2 * (BLOCK_PAD + BLOCK_BORDER));

  // Puts the names wanted after 'Hears' on show, not more often than four times a second. `now` true: at once
  // (the state changed, which is not a matter of the microphone's flicker).
  function showLive(now) {
    const key = liveWanted.join(' ');
    if (key === liveShown) return;
    const time = clock();
    if (!now && time - liveAt < LIVE_MS) {
      if (!liveTimer && win) {
        liveTimer = win.setTimeout(() => {
          liveTimer = 0;
          if (!dead) showLive(false);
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

  function drawSign(model) {
    const facts = signFacts(model, display);
    const state = facts.word;
    const counting = state.key === 'count';
    const oneLine = layout.sign.lines === 1;
    // The message is what a screen reader is told. 'Paused.' beside the word 'Paused' is for the ear alone.
    const told = sentences(facts.message);
    const repeat = told[0] === `${state.word}.`;
    const read = repeat ? told.slice(1) : told;
    const warned = Boolean(facts.warning) && !read.length; // the warning takes the line when there is nothing to read
    // On one line the message shares the row with the word: what its first sentence needs is added up from its
    // characters (a sentence is never measured on a step).
    const said = oneLine ? (warned ? sentences(facts.warning.message) : read) : [];
    // A warning that the state word does not already say stands behind the mark of the input it is about.
    const warnMark = warned && !facts.warning.critical ? (model.input.source === 'midi' ? 'midi' : 'mic') : '';
    const opening = said.length ? sentenceWidth(said[0]) + (warnMark ? ICON + 8 : 0) : 0;
    const key = [
      opening, said.length > 1, warnMark,
      state.key, state.word, state.lamp, facts.listens, counting && layout.count.inSign,
      facts.chips.map((chip) => chip.kind + chip.midi).join(','), facts.pending.join(','),
      facts.pips ? `${facts.pips.on}/${facts.pips.of}` : '', facts.beat ? `${facts.beat.beat}/${facts.beat.of}` : '',
      facts.last ? facts.last.status : '', facts.warning ? `${facts.warning.code}:${facts.warning.message}` : '', warned,
      read.length > 0,
    ].join('|');

    if (key !== signKey) {
      signKey = key;
      const reserved = counting && layout.count.inSign ? layout.count.w : 0;
      put('counting', reserved > 0, (on) => sign.classList.toggle('counting', on));
      const room = layout.sign.w - 2 * signPad - reserved;
      const building = state.key === 'building';
      const wordWidth = blockWidth(state.word, state.tone, state.icon);
      const pipsWidth = facts.pips ? facts.pips.of * 12 + (facts.pips.of - 1) * 3 : 0;
      const ask = (wordAt, chipsAt) =>
        wordRowPlan({
          room,
          word: wordAt,
          // The first sentence whole, if the row can hold it; and where more sentences follow, a good half of the row.
          message: said.length > 1 ? Math.max(opening, clamp(room * 0.55, 200, 360)) : opening,
          first: opening,
          lamp: facts.listens ? metrics.lamp : 0,
          lampFirst: state.tone === 'plain',
          pips: pipsWidth,
          last: facts.last ? ICON + 2 : 0,
          meter: [METER_SEGMENTS * (METER_SEGMENT + METER_GAP) - METER_GAP, METER_SHORT * (METER_SEGMENT + METER_GAP) - METER_GAP],
          ...chipsAt,
        });
      // A chord being built is what the row is for then; after a wrong key or an unsure strike the level comes first.
      let row = ask(wordWidth, {
        names: facts.chips.map(chipWidth),
        marks: facts.pending.length,
        compact: building ? facts.chips.length + facts.pending.length : 0,
        prefer: building ? 'chips' : 'meter',
      });
      liveMost = 0;
      if (state.live) {
        // While keys sound, 'Hears' and up to three names stand where the word stood: the row must hold both.
        const quiet = row;
        const sounding = ask(blockWidth(state.liveWord, 'plain', ''), { names: new Array(LIVE_MOST).fill(liveNameWidth), upTo: true });
        liveMost = sounding.names;
        const lampBoth = quiet.lamp && sounding.lamp;
        row = { ...quiet, lamp: lampBoth, meter: lampBoth ? Math.min(quiet.meter, sounding.meter) : 0, last: quiet.last && sounding.last };
      }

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
      put('word', `${state.tone}|${state.icon}|${state.word}|${spoken}`, () => {
        word.dataset.tone = state.tone;
        word.innerHTML = `${state.icon ? iconSvg(state.icon) : ''}<span class="lbl">${state.word}</span>${spoken}`;
      });
      put('live', `${liveOn}|${state.liveWord}`, () => {
        live.hidden = !liveOn;
        liveWord.textContent = state.liveWord;
      });
      if (!liveOn) liveWanted = [];
      else liveWanted = liveWanted.slice(0, liveMost);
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

      const warning = warned ? facts.warning : null;
      put('warn', warning ? `${warnMark}|${warning.message}` : '', () => {
        warn.hidden = !warning;
        warn.innerHTML = warning ? sentencesHtml(warning.message, warnMark ? iconSvg(warnMark) : '') : '';
      });
      put('quiet', !read.length && !warned, (quiet) => sign.classList.toggle('quiet', quiet));
    }

    // The live region is touched only when the sentence changes, so that nothing is announced twice.
    if (facts.message !== messageShown) {
      messageShown = facts.message;
      message.innerHTML = sentencesHtml(facts.message, '');
      repeatShown = false;
    }
    if (repeat !== repeatShown) {
      repeatShown = repeat;
      message.firstElementChild.classList.toggle('vh', repeat);
    }
  }

  // ---------------------------------------------------------------- the controls and the numeral

  function drawControls(model) {
    const facts = mainButton(model);
    const key = `${facts.key}|${facts.attention}`;
    if (key === mainKey) return;
    mainKey = key;
    const how = mainPlans.get(facts.label) || { icon: BUTTON_ICON, label: null, stacked: false };
    main.classList.toggle('attn', facts.attention);
    main.classList.toggle('stack', how.stacked);
    main.classList.toggle('tight', how.icon === BUTTON_ICON_SMALL);
    main.dataset.does = facts.key;
    main.setAttribute('aria-label', facts.label);
    let inside = how.icon ? iconSvg(facts.icon) : '';
    if (how.label) {
      const words = how.stacked ? facts.label.split(' ') : [facts.label];
      const slack = how.stacked ? 0 : ((1 - how.label.squeeze) * (how.em || 0) * how.label.size) / 2;
      const style = `--bfs:${px(how.label.size)};--bsq:${how.label.squeeze};--bpull:${px(-slack)}`;
      const lines = words.map((text) => `<span><span class="lbl">${text}</span></span>`).join('');
      inside += `<span class="sg-words" aria-hidden="true" style="${style}">${lines}</span>`;
    }
    main.innerHTML = inside;
  }

  function drawCount(practice) {
    const counting = practice.state === 'countin' && practice.countIn;
    const key = counting ? `${practice.countIn.beat}/${practice.countIn.of}` : '';
    if (key === countKey) return;
    countKey = key;
    if (!counting) return;
    const { beat: now, of, barBeat } = practice.countIn;
    numeral.textContent = now > 0 ? String(barBeat) : '';
    const total = clamp(Math.max(of, now), 0, PIPS_MOST);
    beats.innerHTML = Array.from({ length: total }, (_, i) => `<i${i < now ? ' class="on"' : ''}></i>`).join('');
  }

  return {
    update(state) {
      if (dead || !state || !state.model || !state.layout || !state.display) return;
      const { model } = state;
      if (!model.practice) return;
      if (state.layout !== layout || state.display !== display || !measuredAll) build(state.layout, state.display);
      drawPlace(model.practice, model.settings.mode);
      drawSign(model);
      drawControls(model);
      drawCount(model.practice);
    },
    heard(event) {
      if (dead || !layout || !event) return;
      levelHeard = Number.isFinite(event.level) ? event.level : -120;
      setLevel(levelHeard);
      if (!liveOn) return;
      liveWanted = heardNames(event.notes, display.names, liveMost);
      showLive(false);
    },
    destroy() {
      if (dead) return;
      dead = true;
      if (liveTimer && win) win.clearTimeout(liveTimer);
      liveTimer = 0;
      resultsShown = null;
      written.clear();
      for (const root of [roots.place, roots.sign, roots.controls, roots.count]) {
        root.replaceChildren();
        for (const name of ['rows', 'lines', 'at', 'dir']) delete root.dataset[name];
      }
    },
  };
}

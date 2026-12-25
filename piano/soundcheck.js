// The sound check: a few single keys of the song, asked for one at a time from the bass up, to find out before
// practice starts whether this microphone hears this piano.
//
// A small state machine, pure: it is fed the engine's events and says what the engine should wait for next. Its
// targets are ordinary ones with ids from 1 000 000 up, which no step of a chart ever has, so that nothing it is
// told can be taken for practice and nothing said about a step can be taken for the check.

import { countsAsTry } from './session.js';
import { levelFinding, lowNotesFinding, transposedFinding, tuningFinding } from './words.js';

/** The id of the first target a sound check asks for; every later one is one higher. */
export const SOUND_CHECK_FIRST_ID = 1000000;

const KEYS_WANTED = 4;
const TRIES = 3; // unsure or wrong strikes at a key before it is given up as not heard
// The zones of the level meter, in dBFS of the loudest tenth of a second of a strike (`hear.level` is an RMS).
// A phone at arm's length delivers a firm piano note at -35 to -15; below -45 the quiet end of a note is down in
// the microphone's own noise, and above -10 the attack is clipping, since a piano's peaks stand 10 dB or more
// over its RMS.
const QUIET_BELOW = -45;
const LOUD_ABOVE = -10;
const RECENT_LEVELS = 24; // `hear` events looked back over for the peak of a strike: a second and a half at 15 a second
// What tells another strike from the last one ringing on. A string of the bass sounds for seconds, its partials swell
// and fade, and a detector may take that for strikes; but the sound as a whole then only fades, or swells slowly and
// far below where it began, while a strike makes it louder at once.
const ATTACK = 0.3; // s from a strike in which the sound may still be growing with it
const RISE = 6; // dB the sound grows by when there is a new strike ...
const RISE_REPORTS = 4; // ... within this many `hear` events, a quarter of a second
const SOFTER = 12; // dB below the last strike that a new one may still be
// A piano that is transposed (a digital one has a setting for it) sounds every key the same distance away from where it
// is. One key may be a slip of the hand; a whole octave is how a detector errs, and says nothing about the piano.
const SHIFTED_KEYS = 2; // so many more than were heard where they are
const FARTHEST_SHIFT = 11; // semitones
const MIDDLE_C = 60;

// What each warning of mic.js is about, for the label of its finding; one this list does not know is a 'Note'.
const WARNING_LABELS = {
  'processing-on': 'Microphone',
  'low-sample-rate': 'Microphone',
  'no-sound': 'Microphone',
  interrupted: 'Microphone',
  'lossy-path': 'Browser',
  'main-thread-engine': 'Browser',
  'blocks-lost': 'Sound',
  'cannot-keep-up': 'Device',
  'no-midi-keyboard': 'Keyboard',
};

/**
 * Chooses the keys a sound check asks for: single keys taken from the song, spread from its bass to its top.
 * The chart's range is cut into four equal bands and each gives the key struck most often in it (the lower one
 * when two are struck as often), so the check asks for keys the player is about to need. A song with four
 * different keys or fewer gives them all.
 *
 * @param {object} chart  a Chart from chart.js; the keys of its steps are counted, and those of `context` when it
 *   has no steps
 * @returns {number[]} one to four MIDI keys, ascending; middle C alone for a chart without notes
 */
export function soundCheckKeys(chart) {
  const counts = new Map();
  const count = (midi) => counts.set(midi, (counts.get(midi) || 0) + 1);
  for (const step of (chart && chart.steps) || []) for (const note of step.notes) count(note.midi);
  if (counts.size === 0) for (const note of (chart && chart.context) || []) count(note.midi);
  const keys = [...counts.keys()].filter(Number.isFinite).sort((a, b) => a - b);
  if (keys.length === 0) return [MIDDLE_C];
  if (keys.length <= KEYS_WANTED) return keys;
  const low = keys[0];
  const width = (keys[keys.length - 1] - low + 1) / KEYS_WANTED;
  const chosen = new Array(KEYS_WANTED).fill(null);
  for (const midi of keys) {
    const band = Math.min(KEYS_WANTED - 1, Math.floor((midi - low) / width));
    if (chosen[band] === null || counts.get(midi) > counts.get(chosen[band])) chosen[band] = midi;
  }
  return chosen.filter((midi) => midi !== null);
}

/**
 * Starts a sound check over the given keys.
 *
 * @param {object} options
 * @param {number[]} options.keys  the keys to ask for, ascending (see soundCheckKeys)
 * @param {number} [options.firstId=SOUND_CHECK_FIRST_ID]  the id of its first target: the `nextId` of the check
 *   before it, when there was one, so that what an engine still reports of that one is not taken for this one
 * @returns {{
 *   target: () => object | null,
 *   handle: (event: object) => boolean,
 *   restart: () => void,
 *   nextId: number,
 *   state: { keys: Array<{ midi: number, state: 'done' | 'now' | 'todo' | 'missed', tries: number }>,
 *     level: 'none' | 'quiet' | 'good' | 'loud', shift: number, finished: boolean } }}
 *
 * - `target()` is what the engine should wait for: the key that is asked for now, alone and with an empty queue,
 *   under an id of its own; null once every key is done or missed. Pass it to the source after every `handle`
 *   that answered true and after `restart`.
 * - `handle(event)` takes an event of the source and answers whether anything shown has changed. A `match` for
 *   the target ticks the key and asks for the next. An `unclear` or a `wrong` for the target is a try; the third
 *   marks the key missed and moves on. What is no try at a step in practice is none here (countsAsTry in
 *   session.js: an `unclear` that was hardly the key, and what comes within 0.4 s of the strike judged last).
 *   And one strike is one try, however often it is reported: what comes without the sound having grown since the
 *   strike before still belongs to that (by 6 dB within a quarter of a second, to no less than 12 dB below that
 *   strike; a source that has reported no level is judged by the time alone). Events for any other id are old news
 *   and ignored. `hear` events are only listened to for their level: the loudest of the last second and a half
 *   before a strike was judged is that strike's peak, and the peaks give the zone.
 * - `state` is one live object. `keys` lists every key with `state` 'done' (heard), 'now' (asked for), 'todo'
 *   or 'missed', and the `tries` it has cost. `level` is 'none' until a strike has been judged with a level to go
 *   by, then 'loud' when the loudest strike was above -10 dBFS, 'quiet' when the middle one of them was below -45,
 *   and 'good' otherwise. `shift` is how many semitones too high (positive) or too low the keys sound, 0 where that
 *   is not known: it takes two more keys that were missed at the same distance than keys that were heard where they
 *   are, and no other distance as common. A key was missed at a distance, of less than an octave, when all its
 *   strikes that the engine took for a single key were that far off. `finished` is true once no key is left.
 * - `restart()` begins again from the first key with nothing counted; ids are never used twice.
 * - `nextId` (a getter) is the first id this check has not used.
 */
export function createSoundCheck({ keys, firstId = SOUND_CHECK_FIRST_ID }) {
  const asked = (Array.isArray(keys) ? keys : []).filter(Number.isFinite);
  const state = { keys: [], level: 'none', shift: 0, finished: false };
  let nextId = Number.isInteger(firstId) && firstId >= SOUND_CHECK_FIRST_ID ? firstId : SOUND_CHECK_FIRST_ID;
  let id = 0; // of the target asked for now
  let current = 0; // index of that key
  let offs = []; // for every key, the distances in semitones at which its strikes were heard
  let recent = []; // the latest `hear` levels
  let peaks = []; // the peak of each strike judged
  let metered = false; // whether the source reports levels at all
  let judged = -Infinity; // when the strike judged last was made
  let since = []; // the latest levels since its attack
  let grown = false; // whether the sound has grown since then as only a strike makes it grow

  function ask() {
    id = nextId++;
    state.finished = current >= state.keys.length;
    if (!state.finished) state.keys[current].state = 'now';
  }

  function restart() {
    state.keys = asked.map((midi) => ({ midi, state: 'todo', tries: 0 }));
    state.level = 'none';
    state.shift = 0;
    current = 0;
    offs = asked.map(() => new Set());
    recent = [];
    peaks = [];
    metered = false;
    listenFrom(-Infinity);
    ask();
  }

  function zone() {
    if (peaks.length === 0) return 'none';
    const sorted = peaks.slice().sort((a, b) => a - b);
    if (sorted[sorted.length - 1] > LOUD_ABOVE) return 'loud';
    return sorted[sorted.length >> 1] < QUIET_BELOW ? 'quiet' : 'good';
  }

  function shift() {
    const inPlace = state.keys.filter((key) => key.state === 'done').length;
    const keys = new Map(); // distance -> how many keys were missed at it
    for (const [i, seen] of offs.entries()) {
      const [off] = seen;
      if (state.keys[i].state !== 'missed' || seen.size !== 1 || off === 0 || Math.abs(off) > FARTHEST_SHIFT) continue;
      keys.set(off, (keys.get(off) || 0) + 1);
    }
    const [first, second] = [...keys].sort((a, b) => b[1] - a[1]);
    if (!first || first[1] < inPlace + SHIFTED_KEYS || (second && second[1] === first[1])) return 0;
    return first[0];
  }

  function listenFrom(time) {
    judged = time;
    since = [];
    grown = false;
  }

  // A strike has been judged: what the microphone delivered around it is its level.
  function struck(event) {
    if (recent.length) peaks.push(Math.max(...recent));
    recent = [];
    state.level = zone();
    listenFrom(event.onsetTime);
  }

  function heard({ time, level }) {
    recent.push(level);
    if (recent.length > RECENT_LEVELS) recent.shift();
    metered = true;
    if (time < judged + ATTACK) return;
    const last = peaks.length ? peaks[peaks.length - 1] : -Infinity;
    if (level >= Math.min(...since) + RISE && level >= last - SOFTER) grown = true;
    since.push(level);
    if (since.length > RISE_REPORTS) since.shift();
  }

  const ringsOn = () => metered && !grown;

  function handle(event) {
    if (!event || typeof event !== 'object') return false;
    if (event.type === 'hear') {
      if (Number.isFinite(event.level)) heard(event);
      return false;
    }
    if (state.finished || event.id !== id) return false;
    const key = state.keys[current];
    if (event.type === 'match') {
      struck(event);
      key.state = 'done';
    } else if (event.type === 'unclear' || event.type === 'wrong') {
      if (!countsAsTry(event, event.onsetTime - judged) || ringsOn()) return false;
      struck(event);
      if (event.notes && event.notes.length === 1) offs[current].add(event.notes[0] - key.midi);
      key.tries += 1;
      if (key.tries < TRIES) return true;
      key.state = 'missed';
    } else {
      return false;
    }
    state.shift = shift();
    current += 1;
    ask();
    return true;
  }

  restart();
  return {
    target() {
      if (state.finished) return null;
      return { id, notes: [state.keys[current].midi], held: [], also: [], then: [] };
    },
    handle,
    restart,
    get nextId() {
      return nextId;
    },
    state,
  };
}

/**
 * The sound check as the Model shows it (SoundCheck in model.js).
 *
 * @param {object} state  the `state` of a sound check
 * @param {object} [facts]
 * @param {number | null} [facts.tuningCents]  from the engine's profile; null or left out when not measured
 * @param {Array<{ code: string, message: string }>} [facts.warnings]  the input's warnings, already worded
 * @param {Array<{ id: string, label: string, selected: boolean }>} [facts.devices]  microphones to choose from
 * @param {boolean} [facts.flats=true]  how black keys are named
 * @returns {{ keys: object[], level: string, findings: Array<{ label: string, text: string }>, devices: object[],
 *   finished: boolean }}  a new object that shares nothing with `state`. The findings, in order: the level when it is
 *   not good, the tuning once it is measured or the check is over, the low key once it was played or given up,
 *   and one for every warning that has a message. Where the keys sound away from where they are, that is said in
 *   place of the tuning and of the low key.
 */
export function soundCheckView(state, { tuningCents = null, warnings = [], devices = [], flats = true } = {}) {
  const findings = [];
  if (state.level === 'quiet' || state.level === 'loud') findings.push({ label: 'Level', text: levelFinding(state.level) });
  if (state.shift) {
    findings.push({ label: 'Tuning', text: transposedFinding(state.shift) });
  } else {
    if (Number.isFinite(tuningCents) || state.finished) findings.push({ label: 'Tuning', text: tuningFinding(tuningCents) });
    const low = state.keys[0];
    const lowText = low ? lowNotesFinding({ midi: low.midi, state: low.state, tries: low.tries, flats }) : '';
    if (lowText) findings.push({ label: 'Low notes', text: lowText });
  }
  for (const warning of warnings) {
    // A warning without words has nothing to show.
    if (!warning || typeof warning.message !== 'string' || !warning.message) continue;
    findings.push({ label: WARNING_LABELS[warning.code] || 'Note', text: warning.message });
  }
  return {
    keys: state.keys.map((key) => ({ midi: key.midi, state: key.state, tries: key.tries })),
    level: state.level,
    findings,
    devices: devices.map((device) => ({ id: device.id, label: device.label, selected: Boolean(device.selected) })),
    finished: state.finished,
  };
}

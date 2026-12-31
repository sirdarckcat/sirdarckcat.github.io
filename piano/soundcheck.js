// The sound check: a few single keys of the song, asked for one at a time from the bass up, and then one chord of it, to
// find out before practice starts whether this microphone hears this piano.
//
// A small state machine, pure: it is fed the engine's events and says what the engine should wait for next. Its
// targets are ordinary ones with ids from 1 000 000 up, which no step of a chart ever has, so that nothing it is
// told can be taken for practice and nothing said about a step can be taken for the check.

import { countsAsTry } from './session.js';
import { createStrikes } from './strikes.js';
import { chordFinding, levelFinding, lowNotesFinding, roomFinding, transposedFinding, tuningFinding } from './words.js';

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
const CLEAR = 3; // dB over the room under which a loud moment may be the voice and not the key that was struck into it
// What the room is like is said when the keys hardly stood out of it: from there on talk costs a strike now and then.
const ROOM_BELOW = 12; // dB of the middle one of the keys over the room
const ROOM_AFTER = 2; // keys struck under which that is not said
const REFUSED = 3; // answers in a row that were no strikes, after which it is the room that is heard
const FIRST_STEPS = 32; // of the song, among which a chord of both hands is looked for
const ANSWERED = 0.3; // s from a strike to the detector's word that it was some of the keys: it does not say when that was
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
 * Chooses the chord a sound check asks for after its keys: one that practice is about to ask for, with the hands, the octave
 * and the transposition of the chart.
 *
 * @param {object} chart  a Chart from chart.js
 * @returns {{ keys: Array<{ midi: number, hand: 'R' | 'L' }>, also: number[] } | null}  the keys of the first step that needs both
 *   hands, when there is one among the first 32, else of the first one that has more than one key, from low to high; and those
 *   the hand that is not practised may strike with it. null for a song without a chord
 */
export function soundCheckChord(chart) {
  const steps = (chart && chart.steps) || [];
  const needs = (step, hand) => step.notes.some((note) => note.hand === hand);
  const step = steps.slice(0, FIRST_STEPS).find((one) => needs(one, 'L') && needs(one, 'R')) || steps.find((one) => one.notes.length > 1);
  if (!step) return null;
  return { keys: step.notes.map(({ midi, hand }) => ({ midi, hand })), also: [...(step.also || [])] };
}

/**
 * Starts a sound check over the given keys, and a chord after them.
 *
 * @param {object} options
 * @param {number[]} options.keys  the keys to ask for, ascending (see soundCheckKeys)
 * @param {{ keys: Array<{ midi: number, hand: 'R' | 'L' }>, also: number[] } | null} [options.chord]  the chord to ask for after
 *   them (see soundCheckChord); null or left out for none
 * @param {number} [options.firstId=SOUND_CHECK_FIRST_ID]  the id of its first target: the `nextId` of the check
 *   before it, when there was one, so that what an engine still reports of that one is not taken for this one
 * @param {(answer: object) => void} [options.onStrike]  told of every event of the source that was a strike, once that is known,
 *   and of none that was taken for the room
 * @returns {{
 *   target: () => object | null,
 *   handle: (event: object) => boolean,
 *   restart: () => void,
 *   nextId: number,
 *   learning: boolean,
 *   state: { keys: Array<{ midi: number, state: 'done' | 'now' | 'todo' | 'missed', tries: number }>,
 *     chord: { keys: Array<{ midi: number, hand: 'R' | 'L' }>, state: 'done' | 'now' | 'todo' | 'missed', tries: number,
 *       have: number[], missing: number[], building: boolean, lost: number[] } | null,
 *     level: 'none' | 'quiet' | 'good' | 'loud', noisy: boolean, shift: number, finished: boolean } }}
 *
 * - `target()` is what the engine should wait for: the key that is asked for now, alone and with an empty queue, or the
 *   keys of the chord, under an id of its own; null once nothing is left to ask. Pass it to the source after every
 *   `handle` that answered true and after `restart`.
 * - `handle(event)` takes an event of the source, `hear` too, and answers whether anything has changed. A `match` for the
 *   target ticks the key and asks for the next; an `unclear` or a `wrong` for it is a try, and the third marks the key missed
 *   and moves on. What is no try at a step in practice is none here (countsAsTry in session.js: an `unclear` that was
 *   hardly the key, and what comes within 0.4 s of the strike judged last). But only a strike counts, and what the detector
 *   takes for one in talk, in humming, in a television or in a string that rings on is none (strikes.js). A match that was
 *   none has the same key asked for again under another id; to tell may take until half a second after it, and then it is
 *   a `hear` that is answered with true, as is one by which `level` or `noisy` changes. Events for any other id are old news
 *   and ignored.
 * - The chord is asked for when at least half of the keys were heard. A `match` ticks it. A `progress`, some of its keys, is a
 *   try as much as an `unclear` or a `wrong` is, unless it is one key more than before: that is how a chord is found key by
 *   key. The third try marks it missed.
 * - `state` is one live object. `keys` lists every key with `state` 'done' (heard), 'now' (asked for), 'todo'
 *   or 'missed', and the `tries` it has cost. `chord` is null when none is asked for; `have` and `missing` are what came through
 *   at its last strike, both empty when that is not known, `building` whether that was one key more than before, and `lost`
 *   the keys that came through at none. `level` is about the strikes at the keys that were judged: 'none' until there is one,
 *   then 'loud' when one was above -10 dBFS and stood out of the room, 'quiet' when the middle one was below -45, and 'good'
 *   otherwise. `noisy` is whether the room is so loud that it costs strikes: when the middle one of two keys or more stood
 *   less than 12 dB above it, or when three answers in a row were no strikes. `shift` is how many semitones too high
 *   (positive) or too low the keys sound, 0 where that is not known: it takes two more keys that were missed at the same
 *   distance than keys that were heard where they are, and no other distance as common. A key was missed at a distance, of
 *   less than an octave, when all its strikes that the engine took for a single key were that far off. `finished` is true
 *   once nothing is left to ask.
 * - `restart()` begins again from the first key with nothing counted; ids are never used twice.
 * - `nextId` (a getter) is the first id this check has not used.
 * - `learning` (a getter) is whether what the engine knows of the piano comes from single keys alone: false from the first
 *   strike at the chord on. What is kept for the next visit is what it knew before.
 */
export function createSoundCheck({ keys, chord = null, firstId = SOUND_CHECK_FIRST_ID, onStrike = () => {} }) {
  const asked = (Array.isArray(keys) ? keys : []).filter(Number.isFinite);
  const strikes = createStrikes();
  const state = { keys: [], chord: null, level: 'none', noisy: false, shift: 0, finished: false };
  let nextId = Number.isInteger(firstId) && firstId >= SOUND_CHECK_FIRST_ID ? firstId : SOUND_CHECK_FIRST_ID;
  let id = 0; // of the target asked for now
  let current = 0; // index of the key that is asked for, or of the chord after them
  let offs = []; // for every key, the distances in semitones at which its strikes were heard
  let peaks = []; // how loud the strikes at the keys were
  let heights = []; // how far above the room the keys were, in dB
  let refused = 0; // answers since the last strike that were none
  let judged = -Infinity; // when the strike judged last was made
  let weighing = false; // whether that was at a key, and it is not known yet how loud it was
  let doubtful = null; // a match of which it cannot be told yet whether something was struck
  let built = []; // the keys of the chord that were there at the last word of it: struck, and still ringing
  let found = new Set(); // those that came through at any of its strikes

  function ask() {
    id = nextId++;
    if (current === state.keys.length && state.chord) {
      const heard = state.keys.filter((key) => key.state === 'done').length;
      if (2 * heard < state.keys.length) state.chord = null;
    }
    const next = current < state.keys.length ? state.keys[current] : current === state.keys.length ? state.chord : null;
    if (next) next.state = 'now';
    state.finished = !next;
  }

  function restart() {
    state.keys = asked.map((midi) => ({ midi, state: 'todo', tries: 0 }));
    state.chord = chord && { keys: chord.keys, state: 'todo', tries: 0, have: [], missing: [], building: false, lost: [] };
    state.level = 'none';
    state.noisy = false;
    state.shift = 0;
    current = 0;
    offs = asked.map(() => new Set());
    peaks = [];
    heights = [];
    refused = 0;
    judged = -Infinity;
    weighing = false;
    doubtful = null;
    built = [];
    found = new Set();
    ask();
  }

  const middle = (numbers) => numbers.slice().sort((a, b) => a - b)[numbers.length >> 1];

  function zone() {
    if (peaks.length === 0) return 'none';
    if (Math.max(...peaks) > LOUD_ABOVE) return 'loud';
    return middle(peaks) < QUIET_BELOW ? 'quiet' : 'good';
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

  // Something was struck. (Several keys at once are louder than one, and it is single keys that the word for the level is about.)
  function struck(answer, onsetTime) {
    onStrike(answer);
    strikes.took(onsetTime);
    judged = onsetTime;
    refused = 0;
    weighing = current < state.keys.length;
    say();
  }

  // What is known of the level and of the room; answers whether that is something else than before.
  function say() {
    const loudness = weighing ? strikes.loudness() : null;
    if (loudness) {
      const { level, over } = loudness;
      weighing = false;
      peaks.push(over !== null && over < CLEAR ? Math.min(level, LOUD_ABOVE) : level);
      if (over !== null) heights.push(over);
    }
    const was = [state.level, state.noisy];
    state.level = zone();
    state.noisy = refused >= REFUSED || (heights.length >= ROOM_AFTER && middle(heights) < ROOM_BELOW);
    return state.level !== was[0] || state.noisy !== was[1];
  }

  // An answer that was no strike. After some of them in a row the page says why nothing happens.
  function refuse() {
    refused += 1;
    return say();
  }

  function next() {
    doubtful = null;
    state.shift = shift();
    current += 1;
    ask();
    return true;
  }

  // A match that is not settled yet: a strike, or the room, in which case the same is asked for once more.
  function settle() {
    const { onsetTime, confidence } = doubtful;
    const { chord: part } = state;
    const key = state.keys[current];
    const midis = key ? [key.midi] : part.keys.map(({ midi }) => midi);
    const verdict = strikes.judge({ onsetTime, keys: midis, confidence });
    if (verdict === 'wait') return false;
    if (verdict !== 'yes') {
      if (verdict === 'no') refuse();
      return askAgain();
    }
    struck(doubtful, onsetTime);
    if (key) key.state = 'done';
    else Object.assign(part, { state: 'done', have: midis, missing: [], building: false });
    return next();
  }

  function askAgain() {
    doubtful = null;
    id = nextId++;
    return true;
  }

  // A strike at the chord that was not all of it.
  function chordTry(event, onsetTime) {
    const { chord: part } = state;
    const midis = part.keys.map((key) => key.midi);
    const heard = event.type === 'progress' ? event.have : event.type === 'unclear' ? event.notes || [] : [];
    const have = midis.filter((midi) => heard.includes(midi));
    part.have = have;
    part.missing = have.length ? midis.filter((midi) => !have.includes(midi)) : [];
    part.building = event.type === 'progress' && have.length === built.length + 1 && built.every((midi) => have.includes(midi));
    if (event.type === 'progress') built = have;
    for (const midi of have) found.add(midi);
    struck(event, onsetTime);
    if (part.building && part.tries > 0) return true;
    part.tries += 1;
    if (part.tries < TRIES) return true;
    part.state = 'missed';
    part.lost = midis.filter((midi) => !found.has(midi));
    return next();
  }

  function handle(event) {
    if (!event || typeof event !== 'object') return false;
    if (event.type === 'hear') {
      strikes.hear(event);
      if (event.time < judged) judged = -Infinity; // the times have started anew
      const said = weighing && say();
      const settled = doubtful !== null && (event.time < doubtful.onsetTime ? askAgain() : settle());
      return said || settled;
    }
    if (state.finished || event.id !== id) return false;
    if (event.type === 'match') {
      doubtful = event;
      return settle();
    }
    const atKey = current < state.keys.length;
    if (event.type !== 'unclear' && event.type !== 'wrong' && !(event.type === 'progress' && !atKey)) return false;
    const onsetTime = event.type === 'progress' ? event.time - ANSWERED : event.onsetTime;
    if (!countsAsTry(event, onsetTime - judged)) return false;
    const verdict = strikes.judge({ onsetTime });
    if (verdict !== 'yes') return verdict === 'no' && refuse();
    if (!atKey) return chordTry(event, onsetTime);
    const key = state.keys[current];
    struck(event, onsetTime);
    if (event.notes && event.notes.length === 1) offs[current].add(event.notes[0] - key.midi);
    key.tries += 1;
    if (key.tries < TRIES) return true;
    key.state = 'missed';
    return next();
  }

  restart();
  return {
    target() {
      if (state.finished) return null;
      if (current < state.keys.length) return { id, notes: [state.keys[current].midi], held: [], also: [], then: [] };
      return { id, notes: chord.keys.map((key) => key.midi), held: [], also: [...chord.also], then: [] };
    },
    handle,
    restart,
    get nextId() {
      return nextId;
    },
    get learning() {
      return !state.chord || (state.chord.state !== 'done' && state.chord.tries === 0);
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
 * @param {import('./words.js').Naming} [facts.naming]  how keys are called
 * @returns {{ keys: object[], chord: object | null, level: string, noisy: boolean, findings: Array<{ label: string, text: string }>,
 *   devices: object[], finished: boolean }}  a new object that shares nothing with `state`. The findings, in order: the level when
 *   it is not good, the room when it is loud, the chord once it is over, the tuning once it is measured, the low key once it was
 *   played or given up, and one for every warning that has a message. Where the keys sound away from where they are, that is said
 *   in place of the tuning and of the low key.
 */
export function soundCheckView(state, { tuningCents = null, warnings = [], devices = [], naming = {} } = {}) {
  const { chord } = state;
  const findings = [];
  if (state.level === 'quiet' || state.level === 'loud') findings.push({ label: 'Level', text: levelFinding(state.level) });
  if (state.noisy) findings.push({ label: 'Room', text: roomFinding() });
  const chordText = chord ? chordFinding({ ...chord, naming }) : '';
  if (chordText) findings.push({ label: 'Chord', text: chordText });
  if (state.shift) {
    findings.push({ label: 'Tuning', text: transposedFinding(state.shift) });
  } else {
    if (Number.isFinite(tuningCents)) findings.push({ label: 'Tuning', text: tuningFinding(tuningCents) });
    const low = state.keys[0];
    const lowText = low ? lowNotesFinding({ midi: low.midi, state: low.state, tries: low.tries, naming }) : '';
    if (lowText) findings.push({ label: 'Low notes', text: lowText });
  }
  for (const warning of warnings) {
    // A warning without words has nothing to show.
    if (!warning || typeof warning.message !== 'string' || !warning.message) continue;
    findings.push({ label: WARNING_LABELS[warning.code] || 'Note', text: warning.message });
  }
  return {
    keys: state.keys.map((key) => ({ midi: key.midi, state: key.state, tries: key.tries })),
    chord: chord && {
      keys: chord.keys.map(({ midi, hand }) => ({ midi, hand })),
      state: chord.state,
      tries: chord.tries,
      have: [...chord.have],
      missing: [...chord.missing],
      building: chord.building,
      lost: [...chord.lost],
    },
    level: state.level,
    noisy: state.noisy,
    findings,
    devices: devices.map((device) => ({ id: device.id, label: device.label, selected: Boolean(device.selected) })),
    finished: state.finished,
  };
}

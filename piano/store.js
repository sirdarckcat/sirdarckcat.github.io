// What the app keeps between visits, but for the songs of the person, which are kept in library.js: the settings, what the
// engine learned about the piano, the place in each song and its key, the best pass of each stretch, the microphone picked, whether
// the sound check has been done, and what the person has been told once: that the screen may go dark, what the numbers of the
// fingers are, and that what is played is recorded. The one song that an earlier version kept here can be read and dropped: it
// moves to the library.
//
// Everything lives in memory first and is only copied to localStorage. Storage may be missing (a sandboxed frame
// throws on the very first touch), full, or hold anything at all (an older version, another page of the site, a
// curious visitor): every read is checked value by value and falls back to the default for just that value, and
// every write may fail without anything else noticing. Each kind of thing has its own key, so that a large one that
// does not fit cannot take the settings down with it. Several pages may be open at once: each writes down all of its own settings,
// and the last one is right. Not so with the switch for recordings, which is there for whoever does not want to be recorded: it is one
// for all of them, and has a key of its own that nobody but the switch writes.

import { decodeSong } from './song.js';
import { NOTE_NAMES } from './theory.js';

const PREFIX = 'piano-follow:v1:';
const NAMES = [
  'settings', 'recording', 'profile', 'places', 'moved', 'best', 'song', 'current', 'checked', 'device', 'noted', 'fingersNoted',
  'recordingNoted', 'stays',
];

const MODES = ['follow', 'along', 'listen'];
const HANDS = ['both', 'right', 'left'];
const INPUTS = ['mic', 'midi', 'keys'];
const SCORES = ['names', 'staff']; // how the part is shown: the notes by their names, or as sheet music
const THEMES = ['auto', 'light', 'dark'];
const TEMPO_MIN = 0.4;
const TEMPO_MAX = 1;
const TEMPO_STEPS = 20; // steps of 0.05, counted in whole numbers so that 0.7 stays 0.7
const TRANSPOSE_MAX = 12;
const AUTO_ADVANCE_MAX = 10;
// A profile is the engine's own business and is stored as it comes, but not at any size: the engine's is a few
// kilobytes, and something far larger is not a profile.
const PROFILE_MAX_CHARS = 200000;
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_MAX = 64;
const DEVICE_MAX = 256; // characters of a browser's name for a microphone: four times what any gives
const BEST_MAX = 6000; // stretches remembered: ten sections, three hand choices and two modes are sixty in a song
const BEST_KEY_MAX = 200;
const SONGS_MAX = 500; // whose place and transposition are remembered: as many as the library holds

/**
 * The settings of a first visit. Frozen.
 * @type {Readonly<{ mode: string, hands: string, input: string, tempo: number, through: boolean, loop: boolean,
 *   octaves: boolean, autoAdvance: number, accompany: boolean, headphones: boolean, clicks: boolean,
 *   keySounds: boolean, replay: boolean, transpose: number, score: string, names: string, chordNames: boolean,
 *   lyrics: boolean, fingers: boolean, theme: string }>}
 */
export const DEFAULT_SETTINGS = Object.freeze({
  mode: 'follow',
  hands: 'both',
  input: 'mic',
  tempo: 1,
  through: false,
  loop: false,
  octaves: false,
  autoAdvance: 3,
  accompany: false,
  headphones: false,
  clicks: true,
  keySounds: true,
  replay: true,
  transpose: 0,
  score: 'names',
  names: 'letters',
  chordNames: true,
  lyrics: true,
  fingers: true,
  theme: 'auto',
});

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isDevice = (value) => typeof value === 'string' && value.length <= DEVICE_MAX;
// A number as a menu may hand it over: itself, or the text of one (the value of a select).
const numberOf = (value) => (typeof value === 'string' && value.trim() !== '' ? Number(value) : value);

/**
 * Whether something can be the id of a song: small letters and digits, in parts with a hyphen between them, 64 characters
 * at most.
 * @param {*} value
 * @returns {boolean}
 */
export const isSongId = (value) => typeof value === 'string' && value.length <= ID_MAX && ID_PATTERN.test(value);

/**
 * One setting, made valid.
 * @param {string} key  a key of Settings
 * @param {*} value  what was stored, or what the menu sent
 * @returns {*} the value to use: a member of the setting's list, a boolean, `tempo` brought to a step of 0.05
 *   between 0.4 and 1, `transpose` to a whole number from -12 to 12, `autoAdvance` to a whole number from 0 to 10.
 *   `undefined` when the key is no setting or the value cannot be read as one (a number may come as its text)
 */
export function cleanSetting(key, value) {
  if (!Object.hasOwn(DEFAULT_SETTINGS, key)) return undefined;
  const list = { mode: MODES, hands: HANDS, input: INPUTS, score: SCORES, names: NOTE_NAMES, theme: THEMES }[key];
  if (list) return list.includes(value) ? value : undefined;
  if (typeof DEFAULT_SETTINGS[key] === 'boolean') return typeof value === 'boolean' ? value : undefined;
  const number = numberOf(value);
  if (typeof number !== 'number' || !Number.isFinite(number)) return undefined;
  if (key === 'tempo') return Math.round(Math.min(TEMPO_MAX, Math.max(TEMPO_MIN, number)) * TEMPO_STEPS) / TEMPO_STEPS;
  if (key === 'transpose') return Math.min(TRANSPOSE_MAX, Math.max(-TRANSPOSE_MAX, Math.round(number))) + 0;
  return Math.min(AUTO_ADVANCE_MAX, Math.max(0, Math.round(number))) + 0; // autoAdvance; + 0 turns -0 into 0
}

/**
 * A whole set of settings, made valid: every key of DEFAULT_SETTINGS and no other, each with a valid value.
 * @param {*} raw  anything: what was stored
 * @returns {Readonly<object>} frozen; values that cannot be used are replaced by the defaults
 */
export function cleanSettings(raw) {
  const out = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    // Its own values only: what an object merely inherits was not stored and was not chosen.
    const value = isObject(raw) && Object.hasOwn(raw, key) ? cleanSetting(key, raw[key]) : undefined;
    out[key] = value === undefined ? DEFAULT_SETTINGS[key] : value;
  }
  return Object.freeze(out);
}

// The engine's profile as it may be stored and handed back: a plain object of bounded size, or null.
function cleanProfile(raw) {
  if (!isObject(raw)) return null;
  try {
    const text = JSON.stringify(raw);
    return text.length <= PROFILE_MAX_CHARS ? JSON.parse(text) : null;
  } catch {
    return null; // something that cannot be written down (a cycle, a BigInt) is no profile
  }
}

// The tables are keyed by text that comes from outside (a stored file, the caller), so they are objects
// without a prototype: a key such as '__proto__' is then a key like any other.
const table = () => Object.create(null);

// songId -> { tick }: where in each song play was left.
function cleanPlaces(raw) {
  const out = table();
  if (!isObject(raw)) return out;
  for (const [id, place] of Object.entries(raw).slice(-SONGS_MAX)) {
    if (isSongId(id) && isObject(place) && Number.isFinite(place.tick) && place.tick >= 0) out[id] = { tick: place.tick };
  }
  return out;
}

// songId -> semitones: what each song is transposed by. One that is played as it is written is not there.
function cleanMoved(raw) {
  const out = table();
  if (!isObject(raw)) return out;
  for (const [id, value] of Object.entries(raw).slice(-SONGS_MAX)) {
    const semitones = cleanSetting('transpose', value);
    if (isSongId(id) && semitones) out[id] = semitones;
  }
  return out;
}

const isBest = (value) => {
  if (!isObject(value) || !Number.isInteger(value.confirmed) || !Number.isInteger(value.steps)) return false;
  return value.confirmed >= 0 && value.steps >= value.confirmed;
};

// stretch key -> { confirmed, steps }: the best pass of each stretch.
function cleanBest(raw) {
  const out = table();
  if (!isObject(raw)) return out;
  for (const [key, best] of Object.entries(raw).slice(-BEST_MAX)) {
    if (key.length <= BEST_KEY_MAX && isBest(best)) out[key] = { confirmed: best.confirmed, steps: best.steps };
  }
  return out;
}

// The song an earlier version kept as a Song, or null: decodeSong checks every value of it.
function cleanSong(raw) {
  try {
    return raw === undefined || raw === null ? null : decodeSong(raw);
  } catch {
    return null;
  }
}

// Sets an entry of a table that remembers `max` of them. The one set longest ago is the one to go: what is in use stays.
function remember(entries, key, value, max) {
  delete entries[key];
  const keys = Object.keys(entries);
  for (const oldest of keys.slice(0, Math.max(0, keys.length - max + 1))) delete entries[oldest];
  entries[key] = value;
}

/**
 * Opens the store over a localStorage-like object and reads everything in it once.
 *
 * @param {Storage | null} [storage]  `{ getItem, setItem, removeItem }`, or nothing where the browser has none
 *   to give. It is only ever touched inside try/catch.
 * @param {object} [options]
 * @param {'letters' | 'solfege'} [options.names='letters']  what the notes are called until the person has chosen
 * @returns {{
 *   status: 'ok' | 'missing' | 'full',
 *   settings: Readonly<object>, setSetting: (key: string, value: *) => Readonly<object>,
 *   use: (songId: string) => Readonly<object>, look: () => Readonly<object>,
 *   playMode: 'follow' | 'along',
 *   profile: object | null, setProfile: (profile: object | null) => void,
 *   place: (songId: string) => { tick: number } | null, setPlace: (songId: string, tick: number) => void,
 *   best: (key: string) => { confirmed: number, steps: number } | null,
 *   setBest: (key: string, best: { confirmed: number, steps: number }) => void,
 *   song: object | null, dropSong: () => void,
 *   current: string, setCurrent: (songId: string) => void,
 *   checked: boolean, setChecked: (done: boolean) => void,
 *   device: string, setDevice: (id: string) => void,
 *   noted: boolean, setNoted: (told: boolean) => void,
 *   fingersNoted: boolean, setFingersNoted: (told: boolean) => void,
 *   recordingNoted: boolean, setRecordingNoted: (told: boolean) => void,
 *   stays: boolean, setStays: (here: boolean) => void,
 *   returning: boolean,
 *   carry: (from: string, to: string) => void, forget: (songId: string) => void }}
 *
 * - `status` (a getter): 'missing' when there is no storage or it cannot be read at all, 'full' when the latest
 *   write of something failed (it is tried again with every later change), 'ok' otherwise. Nothing else tells:
 *   no call here throws, and what could not be written is still held in memory until the page goes.
 * - `settings` is always a complete, valid, frozen Settings object. `setSetting` changes one of them, if the value can
 *   be one (cleanSetting), and returns what is now in force. Five are kept in another way than they are told:
 *   `keySounds` is kept once for a MIDI keyboard, false at first, and once for the other inputs, and told and set for
 *   the one that `input` names; `chordNames` likewise once for sheet music, false at first, and once for the names, by
 *   what `score` says; `transpose` once for every song, 0 at first, and told and set for the one in use; listen mode is a
 *   visit, so that the `mode` a later visit begins with, and `playMode` at any time, is the last one that was not 'listen';
 *   and `names` is kept from the first time it is set, be it to what it was: before, it is what `options.names` says, on
 *   every visit anew. `replay`, the switch for recordings, is besides kept by itself, and what is written there is what counts.
 * - `use(songId)` says which song is in use from now on ('' for none, as at first), and returns the settings for it.
 * - `look()` reads the switch for recordings again, which another page may have turned, and returns the settings now in force.
 * - `profile` is what the engine's getProfile() returned, as plain JSON data, or null. `setProfile(null)` keeps
 *   the one there is: an engine that has nothing to say has not unlearned the piano.
 * - `place(songId)` is where play was left in a song, as the tick of the step, or null.
 * - `best(key)` is the best pass of a stretch; the key is the caller's (song, hands, mode and section). `setBest`
 *   keeps the pass only if it confirmed more steps than the one remembered.
 * - `song` is the song an earlier version has kept here, as a Song (decodeSong has checked it), or null. `dropSong()` removes it.
 * - `current` is the id of the song that was in use last ('' when none was noted).
 * - `checked`: whether a sound check has been finished or skipped once.
 * - `device`: the microphone the person picked, by the browser's id for it; '' leaves the choice to the browser.
 * - `noted`: whether the person has been told once that the screen may go dark here; `fingersNoted`: what the numbers of the
 *   fingers are; `recordingNoted`: that what they play is recorded.
 * - `stays`: whether they have been told once that there is no microphone here (host.js 'never'), and have chosen to stay.
 * - `returning`: whether an earlier visit practised here, that is, whether a place, a best pass or a finished
 *   sound check was stored when the store was opened. What this visit does to it changes nothing.
 * - `carry(from, to)` gives a song the place, the transposition and the best passes of another with the same notes. What it has of
 *   its own stays: its place and with it the key it is played in, and of every stretch the better pass.
 * - `forget(songId)` drops the place, the transposition and the best passes of a song (keys that start with the id and a bar).
 */
export function createStore(storage, { names = DEFAULT_SETTINGS.names } = {}) {
  const failed = new Set(); // names whose latest write did not get through
  let usable = false;
  try {
    usable = Boolean(storage) && ['getItem', 'setItem', 'removeItem'].every((name) => typeof storage[name] === 'function');
    if (usable) storage.getItem(PREFIX + NAMES[0]); // a frame without storage rights throws here, once and for all
  } catch {
    usable = false;
  }

  function read(name) {
    if (!usable) return undefined;
    try {
      const text = storage.getItem(PREFIX + name);
      return typeof text === 'string' ? JSON.parse(text) : undefined;
    } catch {
      return undefined;
    }
  }

  function write(name, value) {
    if (!usable) return;
    try {
      if (value === null || value === undefined) storage.removeItem(PREFIX + name);
      else storage.setItem(PREFIX + name, JSON.stringify(value));
      failed.delete(name);
    } catch {
      failed.add(name);
    }
  }

  // The settings as they are written down: see `settings` above for what differs from those in force.
  const written = read('settings');
  const on = (key) => isObject(written) && written[key] === true;
  const kept = { ...cleanSettings(written), midiSounds: on('midiSounds'), staffChords: on('staffChords') };
  if (kept.mode === 'listen') kept.mode = DEFAULT_SETTINGS.mode;
  if (!isObject(written) || cleanSetting('names', written.names) === undefined) kept.names = undefined; // which JSON leaves out
  function readSwitch() {
    const own = cleanSetting('replay', read('recording'));
    if (own !== undefined) kept.replay = own;
  }
  readSwitch();
  const moved = cleanMoved(read('moved'));
  let inUse = ''; // the song `transpose` is told and set for
  let listening = false;
  function inForce() {
    const { midiSounds, staffChords, ...told } = kept;
    told.transpose = moved[inUse] ?? 0;
    if (listening) told.mode = 'listen';
    if (kept.input === 'midi') told.keySounds = midiSounds;
    if (kept.score === 'staff') told.chordNames = staffChords;
    if (kept.names === undefined) told.names = cleanSetting('names', names) || DEFAULT_SETTINGS.names;
    return Object.freeze(told);
  }
  // Under which key a value is written down that is set for what is in force now.
  function keptAs(key) {
    if (key === 'keySounds' && kept.input === 'midi') return 'midiSounds';
    if (key === 'chordNames' && kept.score === 'staff') return 'staffChords';
    return key;
  }
  function transpose(songId, semitones) {
    if (!isSongId(songId)) return;
    if (semitones) remember(moved, songId, semitones, SONGS_MAX);
    else delete moved[songId];
    write('moved', moved);
  }
  let settings = inForce();
  let profile = cleanProfile(read('profile'));
  const places = cleanPlaces(read('places'));
  const best = cleanBest(read('best'));
  let song = cleanSong(read('song'));
  let current = ((id) => (isSongId(id) ? id : ''))(read('current'));
  if (kept.transpose) { // an earlier version had one for all songs: it was chosen for the one that was in use last
    transpose(current, kept.transpose);
    kept.transpose = 0;
    write('settings', kept);
  }
  let checked = read('checked') === true;
  let device = ((id) => (isDevice(id) ? id : ''))(read('device'));
  let noted = read('noted') === true;
  let fingersNoted = read('fingersNoted') === true;
  let recordingNoted = read('recordingNoted') === true;
  let stays = read('stays') === true;
  const returning = checked || Object.keys(places).length > 0 || Object.keys(best).length > 0;
  const stretchesOf = (songId) => Object.keys(best).filter((key) => key.startsWith(`${songId}|`));

  return {
    returning,
    get status() {
      return !usable ? 'missing' : failed.size ? 'full' : 'ok';
    },
    get settings() {
      return settings;
    },
    setSetting(key, value) {
      const clean = cleanSetting(key, value);
      if (clean === undefined) return settings;
      if (key === 'mode') listening = clean === 'listen';
      if (key === 'transpose') transpose(inUse, clean);
      else if (clean !== 'listen') kept[keptAs(key)] = clean;
      settings = inForce();
      write('settings', kept);
      if (key === 'replay') write('recording', clean);
      return settings;
    },
    use(songId) {
      inUse = songId;
      settings = inForce();
      return settings;
    },
    look() {
      if (!failed.has('recording')) readSwitch(); // or what is there is older than what is in force here
      settings = inForce();
      return settings;
    },
    get playMode() {
      return kept.mode;
    },
    get profile() {
      return profile;
    },
    setProfile(next) {
      const clean = cleanProfile(next);
      if (!clean) return;
      profile = clean;
      write('profile', profile);
    },
    place(songId) {
      return Object.hasOwn(places, songId) ? { ...places[songId] } : null;
    },
    setPlace(songId, tick) {
      if (!isSongId(songId) || !Number.isFinite(tick) || tick < 0) return;
      if (Object.hasOwn(places, songId) && places[songId].tick === tick) return;
      remember(places, songId, { tick }, SONGS_MAX);
      write('places', places);
    },
    best(key) {
      return Object.hasOwn(best, key) ? { ...best[key] } : null;
    },
    setBest(key, pass) {
      if (typeof key !== 'string' || key.length > BEST_KEY_MAX || !isBest(pass)) return;
      const known = Object.hasOwn(best, key) ? best[key] : null;
      if (known && known.steps === pass.steps && known.confirmed >= pass.confirmed) return;
      remember(best, key, { confirmed: pass.confirmed, steps: pass.steps }, BEST_MAX);
      write('best', best);
    },
    get song() {
      return song;
    },
    dropSong() {
      song = null;
      write('song', null);
    },
    get current() {
      return current;
    },
    setCurrent(songId) {
      if (!isSongId(songId) || songId === current) return;
      current = songId;
      write('current', current);
    },
    get checked() {
      return checked;
    },
    setChecked(done) {
      checked = done === true;
      write('checked', checked ? true : null);
    },
    get device() {
      return device;
    },
    setDevice(id) {
      if (!isDevice(id) || id === device) return;
      device = id;
      write('device', device || null);
    },
    get noted() {
      return noted;
    },
    setNoted(told) {
      noted = told === true;
      write('noted', noted ? true : null);
    },
    get fingersNoted() {
      return fingersNoted;
    },
    setFingersNoted(told) {
      fingersNoted = told === true;
      write('fingersNoted', fingersNoted ? true : null);
    },
    get recordingNoted() {
      return recordingNoted;
    },
    setRecordingNoted(told) {
      recordingNoted = told === true;
      write('recordingNoted', recordingNoted ? true : null);
    },
    get stays() {
      return stays;
    },
    setStays(here) {
      stays = here === true;
      write('stays', stays ? true : null);
    },
    carry(from, to) {
      if (!isSongId(to)) return;
      if (!Object.hasOwn(places, to)) {
        if (moved[from] && !moved[to]) transpose(to, moved[from]);
        if (Object.hasOwn(places, from)) {
          remember(places, to, { ...places[from] }, SONGS_MAX);
          write('places', places);
        }
      }
      const better = stretchesOf(from)
        .map((key) => ({ key: to + key.slice(from.length), pass: best[key] }))
        .filter(({ key, pass }) => {
          const own = best[key];
          return key.length <= BEST_KEY_MAX && (!own || (own.steps === pass.steps && own.confirmed < pass.confirmed));
        });
      for (const { key, pass } of better) remember(best, key, { ...pass }, BEST_MAX);
      if (better.length) write('best', best);
    },
    forget(songId) {
      if (Object.hasOwn(places, songId)) {
        delete places[songId];
        write('places', places);
      }
      if (moved[songId]) transpose(songId, 0);
      const keys = stretchesOf(songId);
      for (const key of keys) delete best[key];
      if (keys.length) write('best', best);
    },
  };
}

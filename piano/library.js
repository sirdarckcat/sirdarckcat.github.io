// The songs a person has opened from files, kept in their browser: a list of them, and apart from it what each is made of,
// so that the list is there without a file being read.
//
// What it promises:
// - Nothing in it throws, rejects or hangs. Whatever is asked of the box the songs are kept in has a limit. A box that has
//   given no answer in time is not waited for again until somebody looks into it afresh (`refresh`) or opens a file.
// - What cannot be kept lives in memory until the page is closed, and says so: `kept` is true only once it is written down.
// - The box tells the truth, and not what is remembered here: another tab may have added, renamed or deleted a song, and the
//   person may have cleared everything. A song that is not there any more is no error.
// - One thing is done after the other, in the order it was asked for. A file is read beside that, and holds nothing up.
//
// The box is anything with a few asynchronous methods (Box); in the browser it is IndexedDB (indexedBox, at the end).

import { parseMidi } from './midifile.js';
import { decodeSong, encodeSong, songFromMidi } from './song.js';
import { isSongId } from './store.js';
import { cleanTitle, titleFromFileName } from './words.js';

const OWN = 'own-'; // how the ids given here begin
const WAIT_SECONDS = 3; // for an answer of the box
const READ_SECONDS = 60; // for the bytes of a file, which may have to come from somewhere else first
// A MIDI file of a piano piece is tens of kilobytes. A file is refused beyond this before a byte of it is parsed, so that one
// chosen by mistake (a recording, a video) cannot stall the page. Two megabytes is also the size up to which song.js has been
// measured to refuse or convert whatever a file holds in bounded time and memory.
const FILE_MAX_BYTES = 2 * 1024 * 1024;
const SONGS_MAX = 500; // store.js remembers the places of as many
const NAME_MAX = 200; // characters of a file name that are kept
const CREDIT = 'Imported from a MIDI file';

/**
 * What the list knows of a song.
 * @typedef {object} SongRecord
 * @property {string} id  'own-' and a hash of the file, so that the same file is always the same song
 * @property {string} title
 * @property {string} file  the name of the file
 * @property {number} added  milliseconds since 1970, as `used`
 * @property {number} used  when it was last put on the stand, or opened from its file
 * @property {number} seconds  how long it is
 * @property {boolean} lyrics  it has words
 * @property {boolean} old  an earlier version of the page has made it, which left the words out, and has not kept the file: it is
 *   made of a song as encodeSong writes it, and its id is a hash of its notes. All the others are made of the bytes of their file
 */

/**
 * Where the songs are kept. Every method may throw, reject or never answer. An error called 'QuotaExceededError' says that
 * there is no room.
 * @typedef {object} Box
 * @property {() => Promise<void>} open  comes before everything else, and again after something has failed
 * @property {() => Promise<SongRecord[]>} list
 * @property {(id: string) => Promise<*>} contents  what a song is made of; undefined where it is not there
 * @property {(record: SongRecord, contents: *, instead: string) => Promise<void>} put  both of them or neither, and in the place
 *   of the song with the id `instead` ('' for none). It resolves when they are written
 * @property {(id: string, changes: object) => Promise<boolean>} change  the record of a song; false where it is not there
 * @property {(id: string) => Promise<void>} remove
 * @property {() => void} close
 */

/**
 * What became of a file.
 * @typedef {object} Taken
 * @property {'added' | 'known' | 'refused'} as  'known': it was in the list already
 * @property {string} name  of the file
 * @property {string} id  of the song; '' where the file is refused
 * @property {boolean} lyrics  it has words
 * @property {boolean} kept  it is written down
 * @property {boolean} full  it is not, because there was no room
 * @property {string} instead  the id of the old song (SongRecord) with the same notes; '' for none. Where the new one is kept it has
 *   taken the place of that one in the list
 * @property {*} error  why it is refused, for words.js importErrorLine; null otherwise
 */

// -------------------------------------------------------------------------------- waiting

const LATE = new Error('There was no answer in time.');
const MISSING = new Error('There is nothing to keep songs in.');

// Waiting with a limit, over the timers of the page. `within` does some work and never rejects: it resolves with { value }, or
// with { error } where the work throws, rejects or takes longer than `seconds`. `endAll` ends every wait at once, as if its time
// were over, and any that comes later.
function createLimits({ later, cancelLater }) {
  const waits = new Set();
  let ended = false;
  return {
    within(seconds, work) {
      if (ended) return Promise.resolve({ error: LATE });
      return new Promise((resolve) => {
        const end = (result) => {
          cancelLater(timer);
          waits.delete(giveUp);
          resolve(result);
        };
        const giveUp = () => end({ error: LATE });
        const timer = later(giveUp, seconds * 1000);
        waits.add(giveUp);
        Promise.resolve().then(work).then((value) => end({ value }), (error) => end({ error: error || MISSING }));
      });
    },
    endAll() {
      ended = true;
      for (const giveUp of [...waits]) giveUp();
    },
  };
}

// -------------------------------------------------------------------------------- what a song is known by

const STIR = [0x9e3779b1, 0x85ebca77, 0xc2b2ae3d, 0x27d4eb2f];

// 128 bits as 32 hexadecimal digits. It keeps no secret, but it is long enough that no two files of a person are ever taken for
// the same. (The browser has a better one only for pages that come over https.)
function hashOf(bytes) {
  const parts = Uint32Array.of(0x243f6a88, 0x85a308d3, 0x13198a2e, 0x03707344);
  for (const byte of bytes) {
    for (let i = 0; i < 4; i++) {
      const mixed = Math.imul(parts[i] ^ byte, STIR[i]);
      parts[i] = parts[(i + 1) % 4] ^ ((mixed << 13) | (mixed >>> 19));
    }
  }
  return [...parts].map((part) => part.toString(16).padStart(8, '0')).join('');
}

// Which keys are struck when, and at what tempo, as a hash: what two songs have in common that are the same music. How hard and
// how long a key is struck is left out, and so is the hand, which the app has mostly guessed.
function tuneOf({ ppq, tempo, notes }) {
  const numbers = [ppq, tempo.length];
  for (const { tick, bpm } of tempo) numbers.push(tick, bpm);
  notes.forEach(({ tick, midi }, i) => {
    const before = notes[i - 1];
    if (!before || before.tick !== tick || before.midi !== midi) numbers.push(tick, midi); // both hands may strike one key
  });
  return hashOf(new Uint8Array(Float64Array.from(numbers).buffer));
}

// How long a song is at its written tempo, to the end of its last note, in seconds: the `duration` of its chart.
function secondsOf({ ppq, tempo, notes }) {
  const end = notes.reduce((latest, note) => Math.max(latest, note.tick + note.dur), 0);
  return tempo.reduce((seconds, { tick, bpm }, i) => {
    const until = Math.min(end, i + 1 < tempo.length ? tempo[i + 1].tick : Infinity);
    return seconds + (Math.max(0, until - tick) * 60) / (bpm * ppq);
  }, 0);
}

// What the list knows of a song. `more`: what the song itself does not say.
const recordOf = (song, more) => ({
  id: song.id,
  title: song.title,
  file: '',
  seconds: secondsOf(song),
  lyrics: song.lyrics.length > 0,
  old: false,
  ...more,
});

// A record as it was read, value by value: other pages of the same site can write into the same box. Null where it is none.
function cleanRecord(raw) {
  if (typeof raw !== 'object' || raw === null || !isSongId(raw.id)) return null;
  const file = typeof raw.file === 'string' ? raw.file : '';
  const number = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
  return {
    id: raw.id,
    title: cleanTitle(raw.title) || titleFromFileName(file),
    file,
    added: number(raw.added),
    used: number(raw.used),
    seconds: number(raw.seconds),
    lyrics: raw.lyrics === true,
    old: raw.old === true,
  };
}

// -------------------------------------------------------------------------------- the library

/**
 * A song as the list shows it.
 * @typedef {{ id: string, title: string, seconds: number, lyrics: boolean, old: boolean, kept: boolean }} Listed  see SongRecord.
 *   `kept`: it is written down, and there on the next visit
 */

/**
 * Makes the library. It asks the box for nothing before one of its methods is called, the first of which is `begin`.
 *
 * @param {object} options
 * @param {Box | null} options.box  null where the browser has none
 * @param {(run: () => void, ms: number) => *} options.later  setTimeout
 * @param {(id: *) => void} options.cancelLater  clearTimeout
 * @param {() => number} [options.date]  the time, in milliseconds since 1970
 * @param {(bytes: ArrayBuffer, about: { id: string, title: string, credit: string }) => import('./song.js').Song} [options.read]
 *   makes a song of the bytes of a file; what it throws is the reason why the file is refused
 * @returns {{
 *   songs: Listed[], missed: boolean,
 *   begin: (id: string) => Promise<import('./song.js').Song | null>, refresh: () => Promise<void>,
 *   open: (id: string) => Promise<import('./song.js').Song | null>, openLast: () => Promise<import('./song.js').Song | null>,
 *   take: (files: File[]) => Promise<{ taken: Taken[], song: import('./song.js').Song | null }>,
 *   use: (id: string) => Promise<void>, rename: (id: string, title: string) => Promise<boolean>,
 *   forget: (id: string) => Promise<boolean>,
 *   adopt: (song: import('./song.js').Song) => string, holds: (id: string) => boolean,
 *   destroy: () => void }}
 *
 * - `songs` (a getter) is the list, the song used last first, and files opened together in their own order.
 * - `missed` (a getter): songs are most likely kept here that cannot be had, because the box does not answer.
 * - `begin(id)` is the song to begin with: the one with this id, which was on the stand last, or else the one used last of those
 *   that can be read. The list has been read by then, unless that song was at hand (`adopt`).
 * - `refresh()` reads the list again. What could not be written before is tried once more.
 * - `open(id)` is a song of the list, null where it cannot be read. One that is not in the box any more has then left the list;
 *   any other stays in it, so that it can be deleted. `openLast()` is the one used last of those that can be read.
 * - `take(files)` reads files one after another and keeps them, and says what became of each. `song` is the first that could be
 *   read. The page can do something else between two of them. Files that come meanwhile are taken after these.
 * - `use(id)` notes that a song has been put on the stand.
 * - `rename(id, title)` and `forget(id)` show in the list as soon as they are written, and resolve with false where they cannot be.
 * - `adopt(song)` takes in the song an earlier version of the page has kept somewhere else, and returns its id here. `holds(id)`
 *   says whether a song is in the box, as far as is known: from then on the other place can do without it.
 */
export function createLibrary(options) {
  const { box, later, cancelLater, date = Date.now, read = (bytes, about) => songFromMidi(parseMidi(bytes), about) } = options;
  const { within, endAll } = createLimits({ later, cancelLater });
  // id -> { record, inBox, contents }. `inBox`: it is written down there. `contents`: what it is made of, as long as they are not.
  const entries = new Map();
  let shut = box ? null : MISSING; // why the box is not asked for anything until it is looked into afresh
  let isOpen = false; // as far as is known
  let unread = null; // why the list could not be read the last time
  let hadSongs = false; // there has been a song in the box
  let latest = 0; // the last time that was given
  let turn = Promise.resolve();
  let taking = Promise.resolve();

  const holds = (id) => entries.has(id) && entries.get(id).inBox;
  const isAtHand = (id) => entries.has(id) && Boolean(entries.get(id).contents);
  // An old song that is not in the box yet is still kept where an earlier version has put it.
  const isKept = ({ record, inBox }) => inBox || record.old;

  // Does one thing after the other.
  function inTurn(work) {
    const done = turn.then(work);
    turn = done.catch(() => {});
    return done;
  }

  // Every time given is later than all before it, whatever the clock of the device does: the order of the list hangs on it.
  function stamp() {
    latest = Math.max(date(), latest + 1);
    return latest;
  }

  // ---- the box

  // Opens the box where it is not open, with one more try.
  async function openBox() {
    for (let tries = 0; !isOpen && tries < 2; tries++) {
      const { error = null } = await within(WAIT_SECONDS, () => box.open());
      isOpen = !error;
      shut = error;
    }
  }

  const isFull = (error) => Boolean(error) && error.name === 'QuotaExceededError';

  // Asks the box for something: { value } or { error }. It may have been closed since the last time (the person has cleared what
  // the browser keeps, another tab has a newer version of the page), so what fails is tried once more after opening it again.
  async function ask(work) {
    let result = { error: shut };
    for (let tries = 0; !shut && tries < 2; tries++) {
      await openBox();
      result = shut ? { error: shut } : await within(WAIT_SECONDS, () => work(box));
      if (!result.error || isFull(result.error)) break;
      isOpen = false;
      if (result.error === LATE) shut = LATE;
    }
    return result;
  }

  async function readList() {
    const { value, error = null } = await ask((it) => it.list());
    unread = error;
    if (error) return;
    const there = new Map(value.map(cleanRecord).filter(Boolean).map((record) => [record.id, record]));
    for (const [id, entry] of entries) {
      entry.inBox = there.has(id);
      if (!entry.inBox && !entry.contents) entries.delete(id);
    }
    for (const [id, record] of there) {
      const { contents = null } = entries.get(id) || {};
      entries.set(id, { record, inBox: true, contents });
      latest = Math.max(latest, record.used, record.added);
      hadSongs = true;
    }
  }

  // Writes a song down. It is in the list in any case. The one whose place it takes goes only when this one is safe.
  async function write(record, contents, instead = '') {
    const { error } = await ask((it) => it.put(record, contents, instead));
    const entry = { record, inBox: !error || holds(record.id), contents: error ? contents : null };
    entries.set(record.id, entry);
    if (!error) {
      entries.delete(instead);
      hadSongs = true;
    }
    return { kept: isKept(entry), full: isFull(error) };
  }

  async function writeRest() {
    for (const { record, contents } of [...entries.values()]) if (contents) await write(record, contents);
  }

  async function refresh() {
    if (shut && box) {
      // It is tried aside, so that nothing else has to wait for it.
      const { error } = await within(WAIT_SECONDS, () => box.open().then(() => box.list()));
      isOpen = !error;
      if (isOpen) shut = null;
    }
    await inTurn(readList);
    await inTurn(writeRest);
  }

  // ---- the songs

  function listed() {
    return [...entries.values()]
      .sort((a, b) => b.record.used - a.record.used || a.record.added - b.record.added)
      .map((entry) => {
        const { id, title, seconds, lyrics, old } = entry.record;
        return { id, title, seconds, lyrics, old, kept: isKept(entry) };
      });
  }

  // Makes a song of what is kept of it, or of a file. What it throws says why that cannot be done.
  function make(contents, { id, title, old = false }) {
    const song = old ? { ...decodeSong(contents), id, title } : read(contents, { id, title, credit: CREDIT });
    if (!song.notes.length) throw new Error('This MIDI file has no notes a piano could play.');
    return song;
  }

  async function contentsOf(id) {
    const { contents } = entries.get(id);
    if (contents) return contents;
    const { value, error } = await ask((it) => it.contents(id));
    if (!value && !error) await readList(); // another tab may have deleted it
    return value;
  }

  async function songOf(id) {
    if (!entries.has(id)) return null;
    const { record } = entries.get(id);
    const contents = await contentsOf(id);
    try {
      return make(contents, record);
    } catch {
      return null;
    }
  }

  // What is at hand need not wait for a box that may be slow.
  const open = (id) => (isAtHand(id) ? songOf(id) : inTurn(() => songOf(id)));

  async function openLast() {
    for (const { id } of listed()) {
      const song = await open(id);
      if (song) return song;
    }
    return null;
  }

  // ---- files

  const refused = (name, error) => (
    { taken: { as: 'refused', name, id: '', lyrics: false, kept: false, full: false, instead: '', error }, song: null }
  );

  async function bytesOf(file) {
    if (!file || typeof file.arrayBuffer !== 'function') return { error: 'unreadable' };
    if (file.size > FILE_MAX_BYTES) return { error: 'too-large' };
    const { value } = await within(READ_SECONDS, () => file.arrayBuffer());
    if (!value) return { error: 'unreadable' };
    return value.byteLength > FILE_MAX_BYTES ? { error: 'too-large' } : { value };
  }

  async function takeOne(file, used) {
    const name = file && typeof file.name === 'string' ? file.name.slice(0, NAME_MAX) : '';
    const { value: bytes, error } = await bytesOf(file);
    if (error) return refused(name, error);
    try {
      const song = make(bytes, { id: OWN + hashOf(new Uint8Array(bytes)), title: titleFromFileName(name) });
      return await inTurn(() => keep(song, bytes, name, used));
    } catch (reason) {
      return refused(name, reason);
    }
  }

  // Finds the place of a song that has just been read from its file, and writes it down there.
  async function keep(song, bytes, name, used) {
    const known = entries.get(song.id);
    const old = entries.get(OWN + tuneOf(song));
    if (!known && !old && entries.size >= SONGS_MAX) return refused(name, 'too-many');
    const { title, added } = (known || old || { record: { title: song.title, added: stamp() } }).record;
    const instead = old ? old.record.id : '';
    const record = recordOf(song, { title, file: name, added, used });
    const how = await write(record, bytes, instead);
    const as = known ? 'known' : 'added';
    return { taken: { as, name, id: record.id, lyrics: record.lyrics, ...how, instead, error: null }, song: { ...song, title } };
  }

  async function takeAll(files) {
    await refresh(); // what is known already is in the list as it is now, and a box that was only slow gets another chance
    const used = stamp();
    const all = [];
    let first = null;
    for (const file of files) {
      if (all.length) await within(0, () => new Promise(() => {})); // the page has its turn
      const { taken, song } = await takeOne(file, used);
      all.push(taken);
      first = first || song;
    }
    return { taken: all, song: first };
  }

  return {
    get songs() {
      return listed();
    },
    // A box that fails at once has most likely never kept anything (in a private window, in a frame), unless there was a song.
    get missed() {
      const why = shut || unread;
      return why === LATE || (why !== null && hadSongs);
    },
    async begin(id) {
      if (!isAtHand(id)) {
        hadSongs = id.startsWith(OWN);
        await inTurn(readList);
      }
      return (await open(id)) || openLast();
    },
    refresh,
    open,
    openLast,
    take(files) {
      const all = taking.then(() => takeAll(files));
      taking = all.catch(() => {});
      return all;
    },
    use: (id) => inTurn(async () => {
      const entry = entries.get(id);
      if (!entry || listed()[0].id === id) return;
      entry.record = { ...entry.record, used: stamp() };
      await ask((it) => it.change(id, { used: entry.record.used }));
    }),
    rename: (id, title) => inTurn(async () => {
      const entry = entries.get(id);
      if (!entry) return false;
      // One that is only in memory keeps its title there, but for an old one, which has another title where it is kept.
      const { value, error } = entry.inBox ? await ask((it) => it.change(id, { title })) : { value: !entry.record.old };
      if (value) entry.record = { ...entry.record, title };
      else if (!error) await readList(); // another tab may have deleted it
      return Boolean(value);
    }),
    forget: (id) => inTurn(async () => {
      const { error } = await ask((it) => it.remove(id));
      const isGone = !error || !holds(id); // what is only in memory goes in any case
      if (isGone) entries.delete(id);
      return isGone;
    }),
    adopt(song) {
      const id = OWN + tuneOf(song);
      const at = stamp();
      entries.set(id, { record: recordOf(song, { id, added: at, used: at, old: true }), inBox: false, contents: encodeSong(song) });
      return id;
    },
    holds,
    destroy() {
      endAll();
      try {
        if (box) box.close();
      } catch {
        // it was gone already
      }
    },
  };
}

// -------------------------------------------------------------------------------- the box of the browser

const DATABASE = 'piano-follow';
const VERSION = 1;
const LIST = 'songs'; // SongRecord, by its id
const FILES = 'files'; // what each song is made of, by the id of the song

/**
 * The songs in the browser's IndexedDB.
 * @param {IDBFactory | null | undefined} factory
 * @returns {Box | null} null where there is none
 */
export function indexedBox(factory) {
  if (!factory) return null;
  let database = null; // the connection in use. One that has been closed fails, and is opened anew

  // Does some work in a transaction of its own, and resolves once all of it is written with what the work gave to `answer`.
  const transact = (mode, work) => new Promise((resolve, reject) => {
    // 'strict': it is on the disk and not only on its way there. (Browsers that do not know the word take no notice.)
    const transaction = database.transaction([LIST, FILES], mode, { durability: 'strict' });
    let given;
    transaction.oncomplete = () => resolve(given);
    transaction.onabort = () => reject(transaction.error || new Error('The database gave up.'));
    work(transaction.objectStore(LIST), transaction.objectStore(FILES), (value) => {
      given = value;
    });
  });

  return {
    open: () => new Promise((resolve, reject) => {
      const request = factory.open(DATABASE, VERSION);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(LIST, { keyPath: 'id' });
        request.result.createObjectStore(FILES);
      };
      request.onerror = (event) => {
        event.preventDefault(); // Firefox tells the whole page of an error that nobody has dealt with
        reject(request.error);
      };
      request.onsuccess = () => {
        database = request.result;
        // Another tab has a newer version of this page, or the person deletes everything: neither must wait for this page.
        database.onversionchange = ({ target }) => target.close();
        resolve();
      };
    }),
    list: () => transact('readonly', (list, files, answer) => {
      list.getAll().onsuccess = ({ target }) => answer(target.result);
    }),
    contents: (id) => transact('readonly', (list, files, answer) => {
      files.get(id).onsuccess = ({ target }) => answer(target.result);
    }),
    put: (record, contents, instead) => transact('readwrite', (list, files) => {
      if (instead) {
        list.delete(instead);
        files.delete(instead);
      }
      list.put(record);
      files.put(contents, record.id);
    }),
    change: (id, changes) => transact('readwrite', (list, files, answer) => {
      list.get(id).onsuccess = ({ target }) => {
        answer(Boolean(target.result));
        if (target.result) list.put({ ...target.result, ...changes });
      };
    }),
    remove: (id) => transact('readwrite', (list, files) => {
      list.delete(id);
      files.delete(id);
    }),
    close() {
      if (database) database.close();
    },
  };
}

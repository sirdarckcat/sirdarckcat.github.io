// What a person has played, kept in their browser so that they can hear it again another day: a list of the recordings, and apart
// from it what each is made of, so that the list is there without any of that being read.
//
// What it promises:
// - Nothing in it throws, rejects or hangs, and whoever plays never has to wait for it. A box that has given no answer in time is
//   not waited for again until somebody looks into it afresh (`refresh`). Only what is done by itself is asked for all the same, for
//   one late answer must not cost what is being played.
// - A recording is written while it is being made, part by part, and with every part what the list knows of it, both or neither.
//   So at no moment is anything in the list that cannot be read, or anything in the box that no list knows of, whenever the page is
//   closed, crashes or loses its power.
// - One that is being made is in no list. One that is not finished and has had nothing written for a minute belongs to a page that
//   is gone: the next look ends it as it is, or removes it where it was not worth keeping yet.
// - A part that cannot be written, or has no room, costs no more than a crash at that moment would: no more of that recording is
//   written, and what there is of it is ended as it is, or removed where it was not worth keeping yet.
// - There is an end to the room they take (`limit`), and to their number. Where more is needed others go, one by one, see
//   inOrderOfGoing. One that has a name never goes by itself. A song does not have to give way: they leave it some room, and make
//   more where it needs more (`makeRoom`).
// - The box tells the truth, and not what is remembered here: another tab may have made, named or deleted recordings, and the
//   person may have cleared everything. A recording that is not there any more is no error.
// - One thing is done after the other, in the order it was asked for. Only a look into a box that was late comes when that answers.
//
// The box is anything with a few asynchronous methods (Box); in the browser it is IndexedDB (indexedTakesBox, at the end), in a
// database of its own, so that nothing that goes wrong with hundreds of megabytes reaches the songs (library.js).

import { createAsker, createDatabase, isFull, WAIT_SECONDS } from './box.js';
import { cleanSettings, isSongId } from './store.js';
import { cleanTitle } from './words.js';

const MOST_BYTES = 500e6; // all recordings together: about six hours of sound
const MOST = 1000; // so many without a name: a list of very many, however small they are, could not be read in time
const LEFT_FREE = 5e6; // bytes that are left to the songs where the browser has less room than it says: a hundred files and more
const SILENT = 60e3; // ms: a page that has written nothing for longer than this of what it was making is gone
// For how long it is waited until something is written or removed. A busy disk can take its time, an hour's recording has hundreds
// of parts, and nobody stands still for them.
const WRITE_SECONDS = 10;
const AT_ONCE = 20; // parts that are read at a time. All of a long recording at once would stop the page, and might be late
const NO_ROOM = Object.assign(new Error('The recordings have no more room.'), { name: 'QuotaExceededError' });

/**
 * What the list knows of a recording.
 * @typedef {object} TakeRecord
 * @property {string} id  'take-' and what makes it the only one
 * @property {string} song  the id of its song
 * @property {number} at  when it was begun, milliseconds since 1970
 * @property {string} name  as the person calls it; '' for none. One with a name is never removed to make room
 * @property {number} seconds  how long it is when it is heard again
 * @property {number} bytes  what it takes
 * @property {'mic' | 'midi' | 'keys'} input
 * @property {'follow' | 'along'} mode
 * @property {'both' | 'right' | 'left'} hands
 * @property {number} tempo
 * @property {number} transpose
 * @property {string} title  of the stretch, as the summary has it: 'Chorus 1', 'Bars 7 to 8'
 * @property {number} steps  of the stretch
 * @property {number} confirmed  as the summary counts them; of the last whole round where it went round
 * @property {number} rounds  how often the stretch was played to its end
 */

/**
 * What the box knows of it besides.
 * @typedef {TakeRecord & { parts: number, worth: boolean, making: number }} Kept  `parts`: how many it is made of. `worth`: it is
 *   worth keeping as it is. `making`: when its last part was written, milliseconds since 1970; 0 once it is complete
 */

/**
 * Where the recordings are kept. Every method may throw, reject or never answer. An error called 'QuotaExceededError' says that
 * there is no room. Each does all it is asked for or nothing, and nobody else comes in between: `decide` is told what is there at
 * that very moment.
 * @typedef {object} Box
 * @property {() => Promise<void>} open  comes before everything else, and again after something has failed
 * @property {() => Promise<Kept[]>} list  what they are made of is not touched
 * @property {(id: string, from: number, count: number) => Promise<object[]>} read  so many parts of a recording at most, in order
 * @property {(id: string, decide: (there: Kept | undefined) => Kept | null | undefined, number?: number, part?: object) =>
 *   Promise<Kept | null>} change  writes the record that `decide` makes of the one there is, and with it a part, if one is given,
 *   under its number. Where it makes none, nothing is written
 * @property {(decide: (all: Kept[]) => Kept[]) => Promise<Kept[]>} revise  makes the list what `decide` makes of it. A recording
 *   that is not in it any more goes with all its parts, and a record that is another object is written
 * @property {() => void} close
 */

// -------------------------------------------------------------------------------- what is said of a recording

// What something takes in the box. For a typed array that is its whole buffer, which is written however little of it the array
// shows. For the rest it is a guess at what browsers write.
function sizeOf(value, seen = new Set()) {
  if (typeof value === 'string') return 2 + value.length;
  if (typeof value !== 'object' || value === null) return 8;
  if (seen.has(value)) return 0; // what is there twice is written once
  seen.add(value);
  if (ArrayBuffer.isView(value)) return sizeOf(value.buffer, seen);
  if (value instanceof ArrayBuffer) return value.byteLength;
  const sizeOfName = Array.isArray(value) ? () => 0 : (name) => 2 + name.length;
  return Object.entries(value).reduce((sum, [name, item]) => sum + sizeOfName(name) + sizeOf(item, seen), 4);
}

const bytesOf = (records) => records.reduce((sum, { bytes }) => sum + bytes, 0);

// A record as it was read, value by value: other pages of the same site can write into the same box. Null where it is none.
function cleanRecord(raw) {
  if (typeof raw.id !== 'string') return null;
  const number = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
  const { input, hands, tempo, transpose } = cleanSettings(raw);
  return {
    id: raw.id,
    song: isSongId(raw.song) ? raw.song : '',
    at: number(raw.at),
    name: cleanTitle(raw.name),
    seconds: number(raw.seconds),
    bytes: number(raw.bytes),
    input,
    mode: raw.mode === 'along' ? 'along' : 'follow',
    hands,
    tempo,
    transpose,
    title: cleanTitle(raw.title),
    steps: number(raw.steps),
    confirmed: number(raw.confirmed),
    rounds: number(raw.rounds),
    parts: number(raw.parts),
    worth: raw.worth === true,
    making: number(raw.making),
  };
}

const cleaned = (raws) => raws.map(cleanRecord).filter(Boolean);

// The recordings that may go when room is needed, the first to go first: from the oldest on those that are not the only one left of
// their song and day, and only then the others. So for as long as there is room something stays of every day.
function inOrderOfGoing(records) {
  const days = new Map(records.map((one) => [one, `${one.song} ${new Date(one.at).toDateString()}`])); // on the clock on the wall
  const left = new Map(); // how many there are of a song and day
  for (const day of days.values()) left.set(day, (left.get(day) || 0) + 1);
  const first = [];
  const last = [];
  for (const one of records.filter(({ name }) => !name).sort((a, b) => a.at - b.at)) {
    const count = left.get(days.get(one));
    (count > 1 ? first : last).push(one);
    left.set(days.get(one), count - 1);
  }
  return [...first, ...last];
}

// -------------------------------------------------------------------------------- the recordings

/**
 * Makes the recordings. The box is asked for nothing before one of the methods is called, the first of which is `begin`.
 *
 * @param {object} options
 * @param {Box | null} options.box  null where the browser has none
 * @param {(run: () => void, ms: number) => *} options.later  setTimeout
 * @param {(id: *) => void} options.cancelLater  clearTimeout
 * @param {() => number} [options.date]  the time, in milliseconds since 1970
 * @param {() => Promise<{ usage: number, quota: number }>} [options.estimate]  what the browser says of its room, in bytes
 * @returns {{
 *   takes: TakeRecord[], bytes: number, limit: number, keeps: boolean | null,
 *   begin: () => Promise<void>, refresh: () => Promise<void>,
 *   write: (record: TakeRecord & { worth: boolean }, part: object) => Promise<'kept' | 'full' | 'failed'>,
 *   end: (record: TakeRecord & { worth: boolean }) => Promise<'kept' | 'full' | 'failed'>, drop: (id: string) => Promise<void>,
 *   parts: (id: string) => Promise<object[] | null>,
 *   rename: (id: string, name: string) => Promise<boolean>, forget: (ids: string | string[]) => Promise<boolean>,
 *   forgetSong: (song: string) => Promise<boolean>, moveSong: (from: string, to: string) => Promise<boolean>,
 *   makeRoom: (bytes: number) => Promise<boolean>, destroy: () => void }}
 *
 * - `takes` (a getter) are the recordings that are written down and complete, the newest first. It costs nothing to ask for them:
 *   the list is made when something is changed or looked at. Everybody gets the same one, so nobody sorts it or changes anything
 *   in it. `bytes` is what they take, all together.
 * - `limit` (a getter) is what they may take: 500 MB, or half of what is free where the browser has less, their own room counted
 *   as free. It is found out with every look. Where the browser turns out to have less room than it says, it is less until the page
 *   is closed, so that something stays free for the songs: others go for that, but one that is being made does not have to stop.
 * - `keeps` (a getter): whether anything can be kept here, as far as the last look, part or end shows; null before the first. A box
 *   that is only full is no reason for false. One that was late with anything is.
 * - `begin()` and `refresh()` look into the box: they read the list, put in order what a page that is gone has left behind, and try
 *   once more what could not be ended or removed before. Where there are more than a thousand without a name the rest goes.
 * - `write(record, part)` writes the next part of a recording that is being made. The first one begins it. The part is plain data
 *   that nobody changes any more, so no lists that still grow: it is copied when its turn comes. `record` is what is to be said of
 *   the recording if this was its last part, and `worth` whether it is worth keeping then. That has to be in every one, for of a
 *   page that is gone only what is worth it stays. The `bytes` are counted here. Resolves with 'kept' once it is written down.
 *   'full': there is no room for it. All the others have names, or are not enough, or some have gone and that was of no use. After
 *   one that is not 'kept' the recording is over, as if the page had crashed there: no more of it is written, `end` answers what
 *   that part was answered, and what is written of it is in the list as its last part told of it, now or after the next look, if
 *   it was worth keeping then. If it was not, it goes. 'failed' with `keeps` true says something about this recording alone
 *   (another tab has removed it while it rested, it has no song, its id was there before): another one can begin with the next part.
 * - `end(record)` says that it is complete: from now on it is in the list. It resolves as `write`. What could not be ended is
 *   written all the same: it is in the list after the next look that can end it.
 * - `drop(id)` removes one that is being made, or what has stayed of one that had to stop, worth keeping or not: now, or where that
 *   cannot be done, with the next look. One that has got a name stays. To one that is complete it does nothing: see `forget`.
 * - `parts(id)` is what a recording is made of, in order; null where it cannot be read. One that is not in the box any more has
 *   then left the list; any other stays in it, so that it can be deleted.
 * - `rename(id, name)` and `forget(ids)`, one or several, show in the list as soon as they are written, and resolve with false where
 *   they cannot be.
 * - `forgetSong(song)` deletes the recordings of a song that is deleted. `moveSong(from, to)` is for a song that has got another
 *   id. One that is being made goes on meanwhile. In the end it belongs to the song with the new id, and where its song is deleted it
 *   goes.
 * - `makeRoom(bytes)` is for a song that could not be kept because there was no room (library.js Taken.full): recordings go until
 *   there are so many bytes less, in the order in which they always go. It says false, and none goes, where not enough may go, or
 *   where some have gone before and that was of no use.
 * - After an answer that did not come in time `parts`, `rename` and `forget` say null or false at once, for somebody waits for them,
 *   until the box has answered again: a `refresh`, or any of the others, which ask it all the same, for nobody stands still for
 *   them. (But what is asked for while one of those is on its way comes after it, as always.)
 */
export function createRecordings(options) {
  const { box, later, cancelLater, date = Date.now, estimate } = options;
  const asker = createAsker({ box, later, cancelLater });
  const { within, inTurn, anyway } = asker;
  let records = new Map(); // id -> Kept: everything that is in the box, as far as is known
  let takes = [];
  let keeps = box ? null : false;
  let limit = MOST_BYTES; // they never take more than this
  let most = MOST_BYTES; // nor more than this as long as others can go: less where the browser has had less room than it says
  let wasInVain = false; // others have gone for something that was refused all the same, and nothing was written since
  const ours = new Map(); // id -> { parts, bytes }: what is written of the recordings that are being made here
  const unended = new Map(); // id -> record: those of them that are complete, but could not be ended
  const fates = new Map(); // id -> 'kept', 'full' or 'failed': what has become of the others that were made here
  const stopped = new Set(); // ids: those of them that are not complete, and of which something is in the box, or may be
  const dropped = new Set(); // ids: those of these that nobody wanted, so that nothing of them stays

  // (Another tab may have ended one that has only rested here for long.)
  const isBeingMade = ({ id, making }) => making > 0 || ours.has(id);

  // A box that was late with anything keeps nothing, as far as anybody can know, before a look, a part or an end has come off.
  async function ask(work, seconds) {
    const result = await asker.ask(work, seconds);
    if (asker.shut) keeps = false;
    return result;
  }

  // ---- what is known of the box

  function showList() {
    takes = [...records.values()].filter((one) => !isBeingMade(one)).sort((a, b) => b.at - a.at)
      .map(({ parts, worth, making, ...record }) => record);
  }

  function learn(all) {
    records = new Map(cleaned(all).map((record) => [record.id, record]));
    showList();
  }

  // Changes the list in the box: see Box.
  async function revise(decide) {
    const result = await ask((it) => it.revise(decide), WRITE_SECONDS);
    if (!result.error) learn(result.value);
    return result;
  }

  // A recording that is not finished and is not being made any more: it had to stop here, or its page is gone. (A clock that was
  // put back has nothing to say about that.) Or one that had to stop here and has been ended as it was, but was dropped.
  const isLeft = ({ id, name, making }) => (making > 0
    ? !ours.has(id) && (stopped.has(id) || Math.abs(date() - making) > SILENT)
    : dropped.has(id) && !name);

  // What stays of a recording that nobody goes on with, because its page is gone or because it was given up here: all there is of
  // it, if that is worth keeping and it was not dropped, or if it has a name (it may have been in a list before: in that of another
  // tab, which took it for finished while it rested here, or in this one, when it had to stop). Nothing, if its song is gone.
  const leave = (one) => (one.song && (one.name || (one.worth && !dropped.has(one.id))) ? [{ ...one, making: 0 }] : []);

  async function look() {
    const { value, error } = await ask((it) => it.list());
    keeps = !error;
    if (error) return;
    learn(value);
    if ([...records.values()].some(isLeft)) await revise((all) => all.flatMap((one) => (isLeft(one) ? leave(one) : [one])));
    if (takes.filter(({ name }) => !name).length > MOST) await letGo(() => 0);
    for (const [id, record] of [...unended]) {
      unended.delete(id); // `end` notes it again where it still cannot be done
      await end(record);
    }
  }

  async function findLimit() {
    if (!estimate) return;
    const { value } = await within(WAIT_SECONDS, estimate);
    const free = value ? value.quota - value.usage + bytesOf([...records.values()]) : NaN;
    if (Number.isFinite(free)) limit = Math.max(0, Math.min(MOST_BYTES, free / 2));
  }

  // (What was asked for before may shut the box until the turn of this comes. A look afresh it is all the same.)
  async function refresh() {
    await (asker.shut ? asker.afresh(look) : anyway(look));
    await findLimit();
  }

  // ---- room

  // Lets recordings go, one by one, until there are as many bytes less as `wanted` says of all there are, and no more than MOST; or
  // until none is left that may go. Where there would not even be as many bytes less as `needed` says none goes, and an error says so.
  async function letGo(needed, wanted = needed) {
    let short = 0;
    const { error } = await revise((all) => {
      const known = cleaned(all);
      const may = inOrderOfGoing(known.filter((one) => !isBeingMade(one)));
      const enough = wanted(known);
      const going = new Set();
      let less = 0;
      for (const { id, bytes } of may) {
        if (less >= enough && may.length - going.size <= MOST) break;
        going.add(id);
        less += bytes;
      }
      short = needed(known) - less;
      return short > 0 ? all : all.filter(({ id }) => !going.has(id));
    });
    return error || (short > 0 ? NO_ROOM : null);
  }

  // Lets others go where something of `size` bytes would be too much. An error says that there is no room for it.
  async function makeWay(size) {
    const needed = (all) => bytesOf(all) + size - limit;
    const wanted = (all) => bytesOf(all) + size - Math.min(limit, most);
    const known = [...records.values()];
    const canGo = takes.some(({ name }) => !name);
    return needed(known) > 0 || (wanted(known) > 0 && canGo) ? letGo(needed, wanted) : null;
  }

  // Has the box write something of `size` bytes. A browser may have less room than it says: where it refuses, others go for it, and
  // it is tried once more. Where that is of no use something else has taken the room, or the device is full. Then no more go in
  // vain before something could be written again. Where it is of use the recordings had the last of the room, and from now on they
  // leave some of it to the songs.
  async function put(size, work) {
    let result = await ask(work, WRITE_SECONDS);
    if (isFull(result.error) && !wasInVain) {
      const error = await letGo(() => 2 * size); // a little more than it takes, for `size` is a guess
      const bytes = bytesOf([...records.values()]);
      result = error ? { error } : await ask(work, WRITE_SECONDS);
      wasInVain = !error && isFull(result.error);
      if (result.value) most = Math.min(most, bytes - Math.min(LEFT_FREE, bytes / 4));
    }
    if (result.value) wasInVain = false;
    keeps = !result.error || isFull(result.error);
    return result;
  }

  // ---- a recording that is being made

  // Nothing more is written of it, and what there is of it stays or goes as `leave` has it: now, or where that cannot be done, with
  // the next look. (Where nothing of it can be there, what has the same id is something else.)
  async function giveUp(id, fate) {
    fates.set(id, fate);
    if (ours.delete(id)) stopped.add(id);
    if (stopped.has(id)) await revise((all) => all.flatMap((one) => (one.id === id ? leave(one) : [one])));
    return fate;
  }

  const fateOf = (error) => (isFull(error) ? 'full' : 'failed');

  async function write(record, part) {
    const { id } = record;
    const fate = fates.get(id);
    if (fate) return fate === 'kept' ? 'failed' : fate; // nothing is added to one that is complete
    const { parts, bytes } = ours.get(id) || { parts: 0, bytes: 0 };
    if (!parts && !isSongId(record.song)) return giveUp(id, 'failed'); // nobody would ever find it
    const size = sizeOf(part);
    const noRoom = await makeWay(size);
    if (noRoom) {
      keeps = isFull(noRoom);
      return giveUp(id, fateOf(noRoom));
    }
    const { value, error } = await put(size, (it) => it.change(id, (there) => {
      if (parts && !there) return null; // somebody has deleted what there was of it
      // Another one has had this id before. (But this very part may be there already, if only its answer was lost.)
      if (!parts && there && !(there.making && there.parts === 1)) return null;
      // The box knows better what its song is (that may have got another id), and whether it has got a name in another tab.
      const { song, name } = there || record;
      return { ...record, song, name, parts: parts + 1, bytes: bytes + size, making: date() };
    }, parts, part));
    if (error && !isFull(error)) stopped.add(id); // be it the first part: it may be there, and only the answer was late or lost
    if (!value) return giveUp(id, fateOf(error));
    ours.set(id, { parts: parts + 1, bytes: bytes + size });
    records.set(id, cleanRecord(value));
    return 'kept';
  }

  async function end(record) {
    const { id } = record;
    if (!ours.has(id)) return fates.get(id) || 'failed'; // it is over, or nothing was ever written of it
    const { value, error } = await put(sizeOf(record), (it) => it.change(id, (there) => {
      if (!there || !there.song) return null; // somebody has deleted it, or its song
      const { song, name, parts, bytes } = there;
      return { ...record, song, name, parts, bytes, making: 0 };
    }));
    if (error) {
      unended.set(id, record);
      return fateOf(error);
    }
    if (!value) return giveUp(id, 'failed');
    fates.set(id, 'kept');
    ours.delete(id);
    records.set(id, cleanRecord(value));
    showList();
    return 'kept';
  }

  // ---- one of the list

  // All that a recording is made of, as far as the list knows how much that is; null where the box has something else.
  async function allOf(id) {
    const { parts: count } = records.get(id) || { parts: 0 };
    const all = [];
    while (all.length < count) {
      const { value, error } = await ask((it) => it.read(id, all.length, AT_ONCE));
      if (error) return null;
      all.push(...value);
      if (value.length < AT_ONCE) break; // there is no more, whatever the list says
    }
    return count && all.length === count ? all : null;
  }

  async function read(id) {
    const all = await allOf(id);
    if (all) return all;
    await look(); // another tab may have deleted it, or gone on with it
    return allOf(id);
  }

  async function rename(id, name) {
    const { value, error } = await ask((it) => it.change(id, (there) => there && { ...there, name }), WRITE_SECONDS);
    if (value) {
      records.set(id, cleanRecord(value));
      showList();
    } else if (!error) {
      await look(); // another tab has deleted it
    }
    return Boolean(value);
  }

  const isRevised = async (decide) => !(await revise(decide)).error;

  return {
    get takes() {
      return takes;
    },
    get bytes() {
      return bytesOf(takes);
    },
    get limit() {
      return Math.min(limit, most);
    },
    get keeps() {
      return keeps;
    },
    begin: refresh,
    refresh,
    // (A record is taken as it is now, whatever becomes of it before its turn comes.)
    write(record, part) {
      const now = { ...record };
      return anyway(() => write(now, part));
    },
    end(record) {
      const now = { ...record };
      return anyway(() => end(now));
    },
    // (Whoever drops one may not know yet that it had to stop: the answer to its last part may still be on its way.)
    drop: (id) => anyway(async () => {
      if (!ours.has(id) && !stopped.has(id)) return; // it is complete, or nothing of it is there
      dropped.add(id);
      await giveUp(id, 'failed');
    }),
    parts: (id) => inTurn(() => read(id)),
    rename: (id, name) => inTurn(() => rename(id, name)),
    forget(ids) {
      const gone = new Set([ids].flat());
      return inTurn(() => isRevised((all) => all.filter(({ id }) => !gone.has(id))));
    },
    forgetSong: (song) => anyway(() => isRevised((all) => all.flatMap((one) => {
      if (one.song !== song) return [one];
      return isBeingMade(one) ? [{ ...one, song: '' }] : [];
    }))),
    moveSong: (from, to) => anyway(() => isRevised((all) => all.map((one) => (one.song === from ? { ...one, song: to } : one)))),
    makeRoom: (bytes) => anyway(async () => bytes >= 0 && !wasInVain && !(await letGo(() => bytes))),
    destroy: asker.destroy,
  };
}

// -------------------------------------------------------------------------------- the box of the browser

const DATABASE = {
  name: 'piano-follow-takes',
  version: 1,
  stores: {
    takes: { keyPath: 'id' }, // Kept
    parts: {}, // what they are made of, by [the id of the recording, the number of the part]
  },
};

/**
 * The recordings in the browser's IndexedDB.
 * @param {IDBFactory | null | undefined} factory
 * @returns {Box | null} null where there is none
 */
export function indexedTakesBox(factory) {
  if (!factory) return null;
  const { open, transact, close } = createDatabase(factory, DATABASE);
  const numbers = (id, first, last) => IDBKeyRange.bound([id, first], [id, last]);
  return {
    open,
    list: () => transact('readonly', (list, parts, answer) => {
      list.getAll().onsuccess = ({ target }) => answer(target.result);
    }),
    read: (id, from, count) => transact('readonly', (list, parts, answer) => {
      parts.getAll(numbers(id, from, from + count - 1)).onsuccess = ({ target }) => answer(target.result);
    }),
    change: (id, decide, number, part) => transact('readwrite', (list, parts, answer) => {
      list.get(id).onsuccess = ({ target }) => {
        const record = decide(target.result) || null;
        answer(record);
        if (!record) return;
        try {
          list.put(record);
          if (number !== undefined) parts.put(part, [id, number]);
        } catch {
          list.transaction.abort(); // one of them is nothing that can be written: then neither is
        }
      };
    }),
    revise: (decide) => transact('readwrite', (list, parts, answer) => {
      list.getAll().onsuccess = ({ target: { result: before } }) => {
        const all = decide(before);
        const left = new Set(all.map(({ id }) => id));
        const asBefore = new Set(before);
        for (const { id } of before) {
          if (left.has(id)) continue;
          list.delete(id);
          parts.delete(numbers(id, 0, Infinity));
        }
        for (const record of all) if (!asBefore.has(record)) list.put(record);
        answer(all);
      };
    }),
    close,
  };
}

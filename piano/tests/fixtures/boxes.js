// Places to keep songs and recordings in, for the tests: boxes in memory (library.js Box, recordings.js Box) that do what a
// browser's may do to their owner, and what such a box holds for a song or a recording.
//
// Plain ES module, so that the same file serves the Node tests and a page.

import { buildChart } from '../../chart.js';
import { encodeSong } from '../../song.js';

/**
 * A song as a box holds it, under the id it has: not as a file, but in the way the song of the version before is kept.
 * @param {object} song  a Song (song.js)
 * @param {object} [more]  what its record (library.js SongRecord) is to say otherwise
 * @returns {{ record: object, contents: object }}
 */
export function keptSong(song, more = {}) {
  const { duration } = buildChart(song);
  return {
    record: { id: song.id, title: song.title, file: '', added: 1, used: 1, seconds: duration, lyrics: false, old: true, ...more },
    contents: encodeSong(song),
  };
}

/** What a browser throws when there is no room. */
export const noRoom = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });

// A box over some Maps, which anybody can look into. `methodsOf(answer, tell)` is what it can do beside being opened and closed; all
// of it goes through `answer(line, work)`, or through `tell(line, work)` where nobody waits for an answer. As in a browser nothing
// that comes out of it is changed by what is done to it later. And as in a browser a page that is left gets no more answers, so that
// what was to be done with one is not done: not before the page is there again.
function connect(maps, methodsOf) {
  let isBack = Promise.resolve(); // while the page is left: a promise that it is there again,
  let comeBack = () => {}; // and what keeps it
  const needsOpen = () => {
    if (!box.isOpen) throw Object.assign(new Error('The database connection is closing.'), { name: 'InvalidStateError' });
  };
  const answer = async (line, work) => {
    box.asked.push(line);
    if (box.trouble) await box.trouble(line);
    await undefined; // it is never answered at once
    while (box.isLeft) await isBack;
    if (line === 'open') box.isOpen = true;
    needsOpen();
    return structuredClone(work());
  };
  // (Where there is trouble it is not done, and nobody hears of that.)
  const doUnheard = async (line, work) => {
    if (box.trouble) await box.trouble(line);
    work();
  };
  const tell = (line, work) => {
    needsOpen();
    box.asked.push(line);
    doUnheard(line, work).catch(() => {});
  };
  const box = {
    ...maps,
    asked: [],
    trouble: null,
    isOpen: false,
    isLeft: false,
    another: () => connect(maps, methodsOf),
    open: () => answer('open', () => undefined),
    ...methodsOf(answer, tell),
    close() {
      box.isOpen = false;
    },
    leave() {
      if (box.isLeft) return;
      box.isLeft = true;
      isBack = new Promise((resolve) => {
        comeBack = resolve;
      });
    },
    comeBack() {
      box.isLeft = false;
      comeBack();
    },
  };
  return box;
}

// The records as a database hands them out: in the order of their keys.
const inOrder = (records) => [...records].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, record]) => record);

/**
 * A box for songs in memory. As in a browser nothing that is put into it, or comes out of it, is changed by what is done to it
 * later. Two libraries that use it one after the other are two visits.
 * @param {Array<{ record: object, contents: * }>} [songs]  what is in it
 * @returns {object} a Box, with these besides its methods:
 *   - `records` and `files`: Maps by the id of the song, for looking and for making changes behind the back of the library
 *   - `asked`: a line for everything it was asked for, as 'open', 'list' or 'put own-1'
 *   - `trouble`: null, or a function that is given each such line before it is answered. What it throws is the answer; if it
 *     returns a promise the answer waits for that, and one that never resolves makes a box that never answers
 *   - `isOpen`: false until it has been opened and after it was closed, by whomever
 *   - `leave()` and `comeBack()`: the page is left (`isLeft`), and is there again. In between it gets no answer, and what was to be
 *     done with one is not done
 *   - `another()`: the same box as another tab has it open at the same time
 */
export function createBox(songs = []) {
  const records = new Map(songs.map(({ record }) => [record.id, record]));
  const files = new Map(songs.map(({ record, contents }) => [record.id, contents]));
  return connect({ records, files }, (answer) => ({
    list: () => answer('list', () => inOrder(records)),
    contents: (id) => answer(`contents ${id}`, () => files.get(id)),
    put: (record, contents, instead) => answer(`put ${record.id}`, () => {
      for (const map of [records, files]) map.delete(instead);
      records.set(record.id, structuredClone(record));
      files.set(record.id, structuredClone(contents));
    }),
    change: (id, changes) => answer(`change ${id}`, () => {
      if (records.has(id)) records.set(id, { ...records.get(id), ...changes });
      return records.has(id);
    }),
    remove: (id) => answer(`remove ${id}`, () => {
      for (const map of [records, files]) map.delete(id);
    }),
  }));
}

/**
 * A recording as a box holds it when it is complete.
 * @param {object} record  what the list knows of it (recordings.js TakeRecord)
 * @param {object[]} [parts]  what it is made of
 * @returns {{ record: object, parts: object[] }}
 */
export const keptTake = (record, parts = [{}]) => ({ record: { ...record, parts: parts.length, worth: true, making: 0 }, parts });

/**
 * A box for recordings in memory. The same as createBox in everything but what it holds and what it can do.
 * @param {Array<{ record: object, parts: object[] }>} [recordings]  what is in it
 * @returns {object} a Box as createBox makes one, with `records` by the id of the recording and `parts` by that and their number,
 *   'take-1 0'. The lines of `asked`: 'open', 'list', 'write take-1 0' for a part, 'change take-1', 'revise', 'read take-1 0', and
 *   'hurry take-1 3' for what is written from part 3 on without an answer
 */
export function createTakesBox(recordings = []) {
  const records = new Map(recordings.map(({ record }) => [record.id, record]));
  const parts = new Map(recordings.flatMap(({ record, parts: all }) => all.map((part, n) => [`${record.id} ${n}`, part])));
  const partsOf = (id) => [...parts.keys()].filter((key) => key.slice(0, key.lastIndexOf(' ')) === id);
  return connect({ records, parts }, (answer, tell) => ({
    list: () => answer('list', () => inOrder(records)),
    hurry(record, from, more) {
      const copies = structuredClone({ record, more }); // as it is at that moment, however late it is done
      tell(`hurry ${record.id} ${from}`, () => {
        records.set(record.id, copies.record);
        copies.more.forEach((part, i) => parts.set(`${record.id} ${from + i}`, part));
      });
    },
    read: (id, from, count) => answer(`read ${id} ${from}`, () => (
      Array.from({ length: count }, (_, i) => `${id} ${from + i}`).filter((key) => parts.has(key)).map((key) => parts.get(key))
    )),
    change: (id, decide, number, part) => answer(number === undefined ? `change ${id}` : `write ${id} ${number}`, () => {
      const written = structuredClone(part);
      const record = structuredClone(decide(structuredClone(records.get(id))));
      if (!record) return null;
      records.set(id, record);
      if (number !== undefined) parts.set(`${id} ${number}`, written);
      return record;
    }),
    revise: (decide) => answer('revise', () => {
      const before = structuredClone(inOrder(records));
      const after = decide(before);
      const left = new Set(after.map(({ id }) => id));
      for (const { id } of before) {
        if (left.has(id)) continue;
        records.delete(id);
        for (const key of partsOf(id)) parts.delete(key);
      }
      for (const record of after) if (!before.includes(record)) records.set(record.id, structuredClone(record));
      return after;
    }),
  }));
}

/**
 * What must never be so in a box of recordings, at no moment: a part that no record knows of, or a record without all its parts.
 * @param {object[]} records
 * @param {Array<[string, number]>} keys  of the parts: a recording and a number
 * @returns {string[]} a line for each; none where all is well
 */
export function flawsIn(records, keys) {
  const there = new Set(keys.map(([id, number]) => `${id} ${number}`));
  const known = new Set(records.flatMap(({ id, parts }) => Array.from({ length: parts }, (_, number) => `${id} ${number}`)));
  return [
    ...[...there].filter((key) => !known.has(key)).map((key) => `nothing knows of part ${key}`),
    ...[...known].filter((key) => !there.has(key)).map((key) => `part ${key} is missing`),
  ];
}

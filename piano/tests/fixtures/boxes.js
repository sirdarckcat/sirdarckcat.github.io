// Places to keep songs in, for the tests: a box (library.js Box) in memory that does what a browser's may do to the library, and
// what such a box holds for a song.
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

/**
 * A box in memory. As in a browser nothing that is put into it, or comes out of it, is changed by what is done to it later. Two
 * libraries that use it one after the other are two visits.
 * @param {Array<{ record: object, contents: * }>} [songs]  what is in it
 * @returns {object} a Box, with these besides its methods:
 *   - `records` and `files`: Maps by the id of the song, for looking and for making changes behind the back of the library
 *   - `asked`: a line for everything it was asked for, as 'open', 'list' or 'put own-1'
 *   - `trouble`: null, or a function that is given each such line before it is answered. What it throws is the answer; if it
 *     returns a promise the answer waits for that, and one that never resolves makes a box that never answers
 *   - `isOpen`: false until it has been opened and after it was closed, by whomever
 *   - `another()`: the same box as another tab has it open at the same time
 */
export function createBox(songs = []) {
  const records = new Map(songs.map(({ record }) => [record.id, record]));
  const files = new Map(songs.map(({ record, contents }) => [record.id, contents]));

  function connect() {
    const answer = async (line, work) => {
      box.asked.push(line);
      if (box.trouble) await box.trouble(line);
      if (line === 'open') box.isOpen = true;
      else if (!box.isOpen) throw Object.assign(new Error('The database connection is closing.'), { name: 'InvalidStateError' });
      return structuredClone(work());
    };
    const box = {
      records,
      files,
      asked: [],
      trouble: null,
      isOpen: false,
      another: connect,
      open: () => answer('open', () => undefined),
      list: () => answer('list', () => [...records].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, record]) => record)), // as a database does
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
      close() {
        box.isOpen = false;
      },
    };
    return box;
  }

  return connect();
}

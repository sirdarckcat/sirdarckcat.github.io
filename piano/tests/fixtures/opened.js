// A song as it is kept for somebody who has opened its file: what the tests of the page put on the stand.
//
// Plain ES module, so that the same file serves the Node tests and a page.

import { createLibrary } from '../../library.js';
import { createBox } from './boxes.js';
import { fileOf } from './midi-bytes.js';

/**
 * Opens a MIDI file in a library of its own, and returns what that has written down. Put into the box of another library (as
 * `createBox([it])`, or with `put`), the song is one that was opened there on an earlier visit.
 * @param {Uint8Array} bytes  of the file
 * @param {string} name  of the file: 'The_Entertainer.mid' makes a song called 'The Entertainer'
 * @returns {Promise<{ record: object, contents: ArrayBuffer }>}  see library.js SongRecord and Box
 */
export async function openedSong(bytes, name) {
  const box = createBox();
  const library = createLibrary({
    box, date: () => 1, later: (run, ms) => setTimeout(run, ms), cancelLater: (timer) => clearTimeout(timer),
  });
  const { taken: [{ id }] } = await library.take([fileOf(bytes, name)]);
  library.destroy();
  return { record: box.records.get(id), contents: box.files.get(id) };
}

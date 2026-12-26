// The song the tests play, "The Entertainer" (tests/songs/README.md), read from its MIDI file as the app reads a file that somebody
// opens. In Node: `songFrom(readFileSync(SONG_FILE))`; in a page: `songFrom(await (await fetch(SONG_FILE)).arrayBuffer())`.
import { parseMidi } from '../../midifile.js';
import { songFromMidi } from '../../song.js';

export const SONG_FILE = new URL('../songs/entertainer.mid', import.meta.url);
export const SONG_TITLE = 'The Entertainer';

/** The Song in the bytes of a MIDI file, under the title of ours. */
export function songFrom(bytes) {
  return songFromMidi(parseMidi(bytes), { title: SONG_TITLE });
}

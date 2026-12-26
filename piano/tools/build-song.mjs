// Converts a MIDI file into a song file for the app (piano/songs/<id>.json).
//
//   node piano/tools/build-song.mjs <file.mid> [--out <file.json>] [--id <id>] [--title <title>]
//                                              [--artist <artist>] [--credit <credit>]
//
// Only notes, timing, pedal, key, tempo and section markers are taken from the MIDI file. If words
// are sung to them they stay out of the song file, and the tool says so: a song file is there for
// everybody, and the words of a song belong to somebody. (The app shows them to whoever opens a MIDI
// file that has them.)
//
// The song in the repository, piano/songs/where-is-my-husband.json, is what this writes for
//
//   node piano/tools/build-song.mjs <file.mid> --title 'WHERE IS MY HUSBAND!' --artist 'RAYE' \
//     --credit 'Piano arrangement, imported from a MIDI file'
//
// Its id, and with it the name of the file, comes from the title. The quotes are single ones
// because an interactive shell takes a "!" inside double quotes for a history command. The MIDI
// file is not in the repository, so piano/tests/song.test.mjs keeps a checksum of the song file:
// after making the song again, run the tests where the MIDI file is and record the new checksum.

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseMidi } from '../midifile.js';
import { countWhile, encodeSong, songBars, songFromMidi } from '../song.js';

const USAGE = `Usage: node piano/tools/build-song.mjs <file.mid> [options]

  --out <file.json>   where to write the song (default: piano/songs/<id>.json)
  --id <id>           lower-case letters, digits and hyphens (default: made from the title)
  --title <title>     (default: the name of the MIDI file)
  --artist <artist>
  --credit <credit>   where the arrangement comes from`;

const OPTIONS = ['out', 'id', 'title', 'artist', 'credit'];
// The lists of a song file whose rows start with a tick. They are written a bar to a line.
const EVENT_LISTS = ['tempo', 'timeSignatures', 'sections', 'pedal', 'chords'];
const SONGS_DIRECTORY = fileURLToPath(new URL('../songs/', import.meta.url));

/**
 * Converts the bytes of a MIDI file to the text of a song file.
 * @param {ArrayBuffer | Uint8Array} bytes  a Standard MIDI File
 * @param {{ id?: string, title?: string, artist?: string, credit?: string }} [options]  as for
 *   songFromMidi
 * @returns {string} see formatSongFile
 * @throws {Error} when the bytes are not a MIDI file the app can use (see parseMidi, songFromMidi)
 */
export function buildSongFile(bytes, options = {}) {
  return formatSongFile(songFromMidi(parseMidi(bytes), options));
}

/**
 * Writes a Song as the text of a song file: the JSON of encodeSong(song), laid out so that the
 * same song always gives the same text and a change to the song changes few lines. Fields come
 * in a fixed order, and every list of events is written one bar to a line. The words of the song
 * are not in it.
 * @param {import('../song.js').Song} song
 * @returns {string} JSON text ending in a newline; decodeSong(JSON.parse(text)) gives the song
 *   back, without its words
 * @throws {Error} when `song` is not a valid Song
 */
export function formatSongFile(song) {
  const encoded = encodeSong({ ...song, lyrics: [] });
  const bars = songBars(song);
  const row = (values) => `[${values.map((value) => JSON.stringify(value)).join(', ')}]`;
  // A list of rows, each line holding the rows that start in one bar.
  const list = (name, rows, indent) => {
    const lines = new Map();
    for (const values of rows) {
      const bar = countWhile(bars, ({ tick }) => tick <= values[0]);
      lines.set(bar, lines.has(bar) ? `${lines.get(bar)}, ${row(values)}` : `${indent}  ${row(values)}`);
    }
    const body = rows.length ? `[\n${[...lines.values()].join(',\n')}\n${indent}]` : '[]';
    return `${indent}${JSON.stringify(name)}: ${body}`;
  };
  const members = Object.entries(encoded).map(([name, value]) => {
    if (EVENT_LISTS.includes(name)) return list(name, value, '  ');
    if (name === 'notes') return `  "notes": {\n${list('R', value.R, '    ')},\n${list('L', value.L, '    ')}\n  }`;
    if (name === 'key' && value !== null) {
      const fields = Object.entries(value).map(([field, fieldValue]) => `${JSON.stringify(field)}: ${JSON.stringify(fieldValue)}`);
      return `  "key": { ${fields.join(', ')} }`;
    }
    return `  ${JSON.stringify(name)}: ${JSON.stringify(value)}`;
  });
  return `{\n${members.join(',\n')}\n}\n`;
}

// Reads the command line: one MIDI file and options that each take a value.
function parseArguments(args) {
  const options = {};
  let file;
  for (let i = 0; i < args.length; i++) {
    const name = args[i].startsWith('--') ? args[i].slice(2) : null;
    if (name === null) {
      if (file !== undefined) throw new Error('Give one MIDI file.');
      file = args[i];
    } else if (!OPTIONS.includes(name)) {
      throw new Error(`Unknown option ${args[i]}.`);
    } else if (i + 1 >= args.length) {
      throw new Error(`${args[i]} needs a value.`);
    } else {
      options[name] = args[++i];
    }
  }
  if (file === undefined) throw new Error('Give the MIDI file to convert.');
  return { file, options };
}

function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }
  let file;
  let options;
  try {
    ({ file, options } = parseArguments(args));
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  try {
    const { out, title = basename(file, extname(file)), ...rest } = options;
    const song = songFromMidi(parseMidi(readFileSync(file)), { title, ...rest });
    const target = out === undefined ? join(SONGS_DIRECTORY, `${song.id}.json`) : resolve(out);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, formatSongFile(song));
    const count = (hand) => song.notes.filter((note) => note.hand === hand).length;
    console.log(`Wrote ${target}`);
    console.log(`  ${song.title}: ${count('R')} right-hand and ${count('L')} left-hand notes, ${songBars(song).length} bars,`);
    const key = song.key ? `${song.key.tonic} ${song.key.mode}` : 'unknown';
    console.log(`  ${song.sections.length} sections, ${song.chords.length} chord labels, key ${key}`);
    if (song.lyrics.length > 0) console.log(`  The words in the MIDI file (${song.lyrics.length} syllables) are left out.`);
  } catch (error) {
    console.error(`Could not convert ${file}: ${error.message}`);
    process.exitCode = 1;
  }
}

// Whether this file is the program node was started with, rather than imported by a test.
function isProgram() {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    // No script path at all, or one that is not a file: something else is running.
    return false;
  }
}

if (isProgram()) main(process.argv.slice(2));

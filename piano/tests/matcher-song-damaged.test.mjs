// Tests what piano/tests/matcher-song.test.mjs prints when its song file is damaged: that the
// file is not a valid song file, and not a word of it. The song file was made from a MIDI file
// that has the lyrics in it, and text of the song must never reach test output; but the reason a
// file does not decode may quote the file, so tests that passed the reason on would print
// whatever had got into the file.
// These tests are not in that file because they run it: a file that ran itself would have to be
// told when to stop.
// Run: node --test piano/tests/matcher-song-damaged.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SONG_TESTS = fileURLToPath(new URL('./matcher-song.test.mjs', import.meta.url));
const SONG_FILE = fileURLToPath(new URL('../songs/where-is-my-husband.json', import.meta.url));

// A word that is in no song and no path, for text that does not belong in the song file: found in
// what a run prints, it can only have come out of the file. It is one short word said three
// times, because whatever quotes a file may show no more than the start of a text.
const NONSENSE = 'frobnitz';
const WORDS = `${NONSENSE} ${NONSENSE} ${NONSENSE}`;

// Two ways for the words to be in the file: the first leaves it no JSON, the second JSON that is
// no song.
const DAMAGE = {
  'a line of words at its top': (text) => `${WORDS}\n${text}`,
  'words where a chord symbol belongs': (text) => text.replace(/("chords":\s*\[\s*\[\s*\d+\s*,\s*)"[^"]*"/, `$1"${WORDS}"`),
};

// Runs the song tests on a song file with the given text, the way `node --test` runs them.
// Returns the exit code of the run and everything it printed.
function runSongTestsOn(songText) {
  const folder = mkdtempSync(join(tmpdir(), 'piano-song-'));
  try {
    const file = join(folder, 'song.json');
    writeFileSync(file, songText);
    const env = { ...process.env, PIANO_SONG: file };
    // Node's test runner marks the processes it starts with this variable, and a run that finds
    // it set takes itself for one of them and runs no file.
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ['--test', SONG_TESTS], { env, encoding: 'utf8', timeout: 60000 });
    return { exitCode: run.status, printed: `${run.stdout}${run.stderr}` };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// Without this, a run that never got to read the file it was given would look just like one that
// read a damaged file and kept quiet about it.
test('the song tests pass on a copy of the song file, so what fails them on a damaged one is the damage', () => {
  const { exitCode } = runSongTestsOn(readFileSync(SONG_FILE, 'utf8'));
  assert.equal(exitCode, 0, 'the run on the copy has to pass');
});

for (const [what, damage] of Object.entries(DAMAGE)) {
  test(`the song tests fail on a song file with ${what}, and print not a word of it`, () => {
    const text = readFileSync(SONG_FILE, 'utf8');
    const damaged = damage(text);
    // The texts are compared and searched but never handed to an assertion, which would print
    // them when it fails.
    assert.ok(damaged !== text, 'no place for the words was found in the song file');
    const { exitCode, printed } = runSongTestsOn(damaged);
    assert.equal(exitCode, 1, 'the run on the damaged file has to fail');
    assert.ok(!printed.includes(NONSENSE), 'words of the damaged file are in what the run printed');
    assert.ok(printed.includes('is not a valid song file'), 'the run does not say that the song file is not valid');
  });
}

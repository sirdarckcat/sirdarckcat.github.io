// Unit tests for the song model, chord labelling, the song file format and the committed song.
// Run with: node --test piano/tests/song.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { buildChart } from '../chart.js';
import { parseMidi } from '../midifile.js';
import { countUpTo, countWhile, decodeSong, encodeSong, labelChords, songBars, songFromMidi, soundEnds, struckTogether } from '../song.js';
import { parseChord, transposeKey } from '../theory.js';
import { buildSongFile, formatSongFile } from '../tools/build-song.mjs';

const BEAT = 480;
const BAR = 4 * BEAT;

// The song the app ships with, the MIDI file it was made from where PIANO_MIDI says it is, and the
// tool that makes the one from the other.
const SONG_PATH = new URL('../songs/where-is-my-husband.json', import.meta.url);
const MIDI_PATH = process.env.PIANO_MIDI;
const TOOL_PATH = new URL('../tools/build-song.mjs', import.meta.url);
// What the tool was given besides the MIDI file, and the command that makes the song again, as
// the header of the tool records it.
const SONG_OPTIONS = { title: 'WHERE IS MY HUSBAND!', artist: 'RAYE', credit: 'Piano arrangement, imported from a MIDI file' };
const SONG_COMMAND = ['node piano/tools/build-song.mjs <file.mid>']
  .concat(Object.entries(SONG_OPTIONS).map(([name, value]) => `--${name} '${value}'`))
  .join(' ');
// The MIDI file is not in the repository, so most machines skip the tests that hold the song
// against it. This checksum of the song file stands in for them there: it is the file those tests
// passed on. Record a new one only on a machine that has the MIDI file, once they pass again.
const SONG_SHA256 = 'de5176c9e3de8b37b5fbd67183bafca0a152a8ff8729d2af68e454dac1cca9d4';
const songText = readFileSync(SONG_PATH, 'utf8');
const midiBytes = (() => {
  if (!MIDI_PATH) return null;
  return readFileSync(MIDI_PATH);
})();
const withoutMidi = midiBytes ? false : 'needs the original MIDI file: set PIANO_MIDI to its path';

// ------------------------------------------------------------- helpers

// What parseMidi would return for tracks written as { name, notes: [[tick, dur, midi, vel, channel]], pedal }.
function parsedFile({ tracks, ppq = BEAT, tempo, timeSignatures, keySignatures = [], markers = [], endTick }) {
  const built = tracks.map(({ name = '', notes, pedal = [] }, index) => {
    const list = notes.map(([tick, dur, midi, vel = 80, channel = 0]) => ({ tick, dur, midi, vel, channel }));
    list.sort((a, b) => a.tick - b.tick || a.midi - b.midi);
    const channels = [...new Set(list.map((note) => note.channel))].sort((a, b) => a - b);
    return { index, name, channels, isPercussion: channels.length > 0 && channels.every((channel) => channel === 9), notes: list, pedal };
  });
  const lastEnd = Math.max(0, ...built.flatMap((t) => t.notes.map((note) => note.tick + note.dur)));
  return {
    format: 1,
    ppq,
    tracks: built,
    tempo: tempo ?? [{ tick: 0, bpm: 120 }],
    timeSignatures: timeSignatures ?? [{ tick: 0, num: 4, den: 4 }],
    keySignatures,
    markers,
    endTick: endTick ?? lastEnd,
  };
}

// A Song from notes written as [tick, dur, midi, hand].
function makeSong(notes, extra = {}) {
  const list = notes.map(([tick, dur, midi, hand, vel = 80]) => ({ tick, dur, midi, hand, vel }));
  list.sort((a, b) => a.tick - b.tick || a.midi - b.midi || (a.hand === b.hand ? 0 : a.hand === 'L' ? -1 : 1));
  return {
    id: 'test',
    title: 'Test',
    artist: '',
    credit: '',
    ppq: BEAT,
    tempo: [{ tick: 0, bpm: 120 }],
    timeSignatures: [{ tick: 0, num: 4, den: 4 }],
    key: null,
    sections: [{ label: 'Song', tick: 0 }],
    notes: list,
    pedal: [],
    chords: [],
    lyrics: [],
    endTick: Math.max(0, ...list.map((note) => note.tick + note.dur)),
    ...extra,
  };
}

// A small seeded generator, so that a failing random case can be run again.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const chord = (tick, dur, keys, hand = 'L') => keys.map((midi) => [tick, dur, midi, hand]);
const labels = (song) => labelChords(song).map(({ tick, symbol }) => `${tick}:${symbol}`).join(' ');
const hands = (song) => song.notes.map(({ midi, hand }) => `${hand}${midi}`).join(' ');

function throwsInvalid(action, pattern, label) {
  assert.throws(
    action,
    (error) => {
      assert.equal(error.constructor, Error, `${label}: a plain Error, not ${error.constructor.name}: ${error.message}`);
      assert.match(error.message, /^Invalid song: .+\.$/, label);
      if (pattern) assert.match(error.message, pattern, label);
      return true;
    },
    label,
  );
}

// A small song with every kind of thing in it.
function sampleSong() {
  return makeSong(
    [
      ...chord(0, 240, [53], 'L'),
      ...chord(0, 240, [65, 69, 72], 'R'),
      ...chord(480, 1919, [46, 49, 53], 'L'),
      [480, 239, 70, 'R'],
      [720, 239, 73, 'R'],
      [960, 959, 77, 'R'],
      ...chord(2400, 1919, [49, 53, 56], 'L'),
      [2400, 479, 77, 'R', 115],
      [2880, 1439, 80, 'R'],
    ],
    {
      id: 'sample-song',
      title: 'Sample "Song"',
      artist: 'Somebody',
      credit: 'Written by hand',
      tempo: [{ tick: 0, bpm: 116 }, { tick: 2400, bpm: 98.5 }],
      timeSignatures: [{ tick: 0, num: 1, den: 4 }, { tick: 480, num: 4, den: 4 }],
      key: { tonic: 'Bb', mode: 'minor', accidentals: -5 },
      sections: [{ label: 'Intro', tick: 0 }, { label: 'Verse 1', tick: 2400 }],
      pedal: [{ down: 482, up: 2401 }, { down: 2402, up: 4320 }],
      chords: [{ tick: 0, symbol: 'F' }, { tick: 480, symbol: 'Bbm' }, { tick: 2400, symbol: 'Db' }],
      lyrics: [
        { tick: 480, text: 'Hum', joins: true, line: true },
        { tick: 720, text: 'ble', joins: false, line: false },
        { tick: 960, text: 'bees,', joins: false, line: true },
        { tick: 2400, text: 'ris', joins: true, line: false },
        { tick: 2880, text: 'ing', joins: false, line: false },
      ],
      endTick: 4320,
    },
  );
}

// ---------------------------------------------------- small utilities

test('countWhile is a binary search for where a sorted list stops passing a test', () => {
  const ticks = [0, 10, 10, 20, 35];
  assert.equal(countWhile(ticks, (tick) => tick <= -1), 0);
  assert.equal(countWhile(ticks, (tick) => tick <= 0), 1);
  assert.equal(countWhile(ticks, (tick) => tick <= 10), 3);
  assert.equal(countWhile(ticks, (tick) => tick < 10), 1);
  assert.equal(countWhile(ticks, (tick) => tick <= 34), 4);
  assert.equal(countWhile(ticks, (tick) => tick <= 99), 5);
  assert.equal(countWhile([], () => true), 0);
  assert.equal(countWhile(new Float64Array([1, 2, 3]), (value) => value < 2.5), 2);
});

test('countUpTo counts the numbers of an ascending list that are no more than a limit', () => {
  const ticks = Float64Array.from([0, 10, 10, 20, 35]);
  assert.equal(countUpTo(ticks, -1), 0);
  assert.equal(countUpTo(ticks, 0), 1);
  assert.equal(countUpTo(ticks, 9.5), 1);
  assert.equal(countUpTo(ticks, 10), 3);
  assert.equal(countUpTo(ticks, 34), 4);
  assert.equal(countUpTo(ticks, 35), 5);
  assert.equal(countUpTo(ticks, Infinity), 5);
  assert.equal(countUpTo(ticks, -Infinity), 0);
  assert.equal(countUpTo(new Float64Array(0), 5), 0);
  assert.equal(countUpTo([1, 2, 3], 2.5), 2, 'a plain list will do');
  // It is countWhile for numbers, whatever the list and the limit.
  const random = rng(5);
  for (let round = 0; round < 300; round++) {
    const values = Float64Array.from({ length: Math.floor(random() * 40) }, () => Math.floor(random() * 50)).sort();
    const limit = Math.floor(random() * 60) - 5 + (round % 3 === 0 ? 0.5 : 0);
    assert.equal(countUpTo(values, limit), countWhile(values, (value) => value <= limit), `[${values}] up to ${limit}`);
  }
});

test('songBars lays out bars from the time signatures, cutting a bar short where a new one starts', () => {
  const timeSignatures = [{ tick: 0, num: 1, den: 4 }, { tick: 480, num: 4, den: 4 }, { tick: 3360, num: 6, den: 8 }];
  assert.deepEqual(songBars({ ppq: BEAT, endTick: 6000, timeSignatures }), [
    { number: 0, tick: 0, end: 480, num: 1, den: 4 }, // a pickup is not counted
    { number: 1, tick: 480, end: 2400, num: 4, den: 4 },
    { number: 2, tick: 2400, end: 3360, num: 4, den: 4 }, // cut short by the change to 6/8
    { number: 3, tick: 3360, end: 4800, num: 6, den: 8 },
    { number: 4, tick: 4800, end: 6240, num: 6, den: 8 }, // the last bar is whole even though the song ends in it
  ]);
  const three = [{ tick: 0, num: 3, den: 4 }];
  assert.deepEqual(songBars({ ppq: 96, endTick: 0, timeSignatures: three }), [{ number: 1, tick: 0, end: 288, num: 3, den: 4 }]);
  assert.equal(songBars({ ppq: BEAT, endTick: 100 * BAR, timeSignatures: [{ tick: 0, num: 4, den: 4 }] }).length, 100);
});

test('struckTogether groups notes whose onsets are within the window of the first of them', () => {
  const notes = [0, 12, 24, 30, 31, 61, 62, 500].map((tick) => ({ tick }));
  const groups = struckTogether(notes, 30).map((group) => group.map((note) => note.tick));
  assert.deepEqual(groups, [[0, 12, 24, 30], [31, 61], [62], [500]]);
  assert.deepEqual(struckTogether([], 30), []);
});

test('soundEnds: a note sounds until its key comes up, the pedal comes up, or the key is struck again', () => {
  const notes = [
    { tick: 0, dur: 100, midi: 60 }, // released with the pedal up
    { tick: 150, dur: 100, midi: 62 }, // sounding when the pedal goes down at 200, released at 250 under it
    { tick: 300, dur: 50, midi: 64 }, // struck and released while the pedal is down
    { tick: 350, dur: 50, midi: 64 }, // the same key again
    { tick: 450, dur: 200, midi: 65 }, // held past the pedal coming up at 500
    { tick: 500, dur: 50, midi: 67 }, // struck as the pedal changes: caught by the new span
    { tick: 700, dur: 500, midi: 69 }, // struck again at 800 while its key is still down
    { tick: 800, dur: 100, midi: 69 },
  ];
  const pedal = [{ down: 200, up: 500 }, { down: 500, up: 640 }];
  assert.deepEqual(soundEnds(notes, pedal), [100, 500, 350, 500, 650, 640, 800, 900]);
  assert.deepEqual(soundEnds(notes, []), [100, 250, 350, 400, 650, 550, 800, 900]);
});

test('soundEnds: both hands striking one key together is one strike', () => {
  const notes = [
    { tick: 0, dur: 400, midi: 60 },
    { tick: 0, dur: 100, midi: 60 },
    { tick: 200, dur: 100, midi: 60 },
  ];
  assert.deepEqual(soundEnds(notes, []), [200, 100, 300]);
});

test('soundEnds: every pedal span is found, however many there are and wherever a key comes up', () => {
  // The slow way: the span that is down when the key comes up, looked for among all of them.
  const slowEnds = (notes, pedal) => {
    const ends = notes.map((note) => {
      const released = note.tick + note.dur;
      const span = pedal.find(({ down, up }) => down <= released && released < up);
      return span ? span.up : released;
    });
    notes.forEach((note, i) => {
      const next = notes.find((later, j) => j > i && later.midi === note.midi && later.tick > note.tick);
      if (next) ends[i] = Math.min(ends[i], next.tick);
    });
    return ends;
  };
  const random = rng(77);
  for (let round = 0; round < 40; round++) {
    const pedal = [];
    for (let tick = Math.floor(random() * 50); pedal.length < 1 + round * 20; ) {
      const up = tick + 1 + Math.floor(random() * 40);
      pedal.push({ down: tick, up });
      tick = up + Math.floor(random() * 3) * Math.floor(random() * 30);
    }
    const end = pedal[pedal.length - 1].up + 100;
    const whole = (below) => Math.floor(random() * below);
    const notes = Array.from({ length: 300 }, () => ({ tick: whole(end), dur: 1 + whole(60), midi: 40 + whole(30) }));
    notes.sort((a, b) => a.tick - b.tick || a.midi - b.midi);
    const distinct = notes.filter((note, i) => i === 0 || note.tick !== notes[i - 1].tick || note.midi !== notes[i - 1].midi);
    assert.deepEqual(soundEnds(distinct, pedal), slowEnds(distinct, pedal), `round ${round}, ${pedal.length} spans`);
  }
});

// ------------------------------------------------------- songFromMidi

test('with two tracks the higher one is the right hand, whichever comes first', () => {
  const low = { name: 'One', notes: [[0, 480, 48], [0, 480, 52], [480, 480, 43, 64]] };
  const high = { name: 'Two', notes: [[0, 240, 72, 100], [240, 240, 74], [480, 480, 76]] };
  for (const tracks of [[low, high], [high, low]]) {
    const song = songFromMidi(parsedFile({ tracks }), { title: 'Two Hands' });
    assert.equal(hands(song), 'L48 L52 R72 R74 L43 R76');
  }
  const parsed = parsedFile({ tracks: [high, low], tempo: [{ tick: 0, bpm: 96 }], endTick: 2000 });
  const song = songFromMidi(parsed, { title: 'Two Hands!', artist: 'A', credit: 'C' });
  assert.deepEqual(song, {
    id: 'two-hands',
    title: 'Two Hands!',
    artist: 'A',
    credit: 'C',
    ppq: 480,
    tempo: [{ tick: 0, bpm: 96 }],
    timeSignatures: [{ tick: 0, num: 4, den: 4 }],
    key: { tonic: 'C', mode: 'major', accidentals: 0 },
    sections: [{ label: 'Song', tick: 0 }],
    notes: [
      { tick: 0, dur: 480, midi: 48, hand: 'L', vel: 80 },
      { tick: 0, dur: 480, midi: 52, hand: 'L', vel: 80 },
      { tick: 0, dur: 240, midi: 72, hand: 'R', vel: 100 },
      { tick: 240, dur: 240, midi: 74, hand: 'R', vel: 80 },
      { tick: 480, dur: 480, midi: 43, hand: 'L', vel: 64 },
      { tick: 480, dur: 480, midi: 76, hand: 'R', vel: 80 },
    ],
    pedal: [],
    chords: [],
    lyrics: [],
    endTick: 2000,
  });
});

test('names and ids have sensible defaults', () => {
  const parsed = parsedFile({ tracks: [{ notes: [[0, 480, 60]] }] });
  const plain = songFromMidi(parsed);
  assert.deepEqual([plain.id, plain.title, plain.artist, plain.credit], ['untitled', 'Untitled', '', '']);
  assert.equal(songFromMidi(parsed, { title: '  WHERE IS MY HUSBAND!  ' }).id, 'where-is-my-husband');
  assert.equal(songFromMidi(parsed, { title: 'Ça ira — n° 5' }).id, 'a-ira-n-5');
  assert.equal(songFromMidi(parsed, { title: '!!!' }).id, 'song');
  assert.equal(songFromMidi(parsed, { title: 'x'.repeat(150) }).id.length, 64);
  assert.equal(songFromMidi(parsed, { title: 'Anything', id: 'my-id-2' }).id, 'my-id-2');
});

test('the hands option names the hand of each track, and null leaves a track out', () => {
  const tracks = [
    { notes: [[0, 480, 48]], pedal: [{ down: 0, up: 400 }] },
    { notes: [[0, 480, 72]], pedal: [{ down: 500, up: 600 }] },
    { notes: [[0, 480, 96]], pedal: [{ down: 700, up: 800 }] },
  ];
  const parsed = parsedFile({ tracks, endTick: 1000 });
  // Swapped on purpose: the option wins over the pitch.
  const swapped = songFromMidi(parsed, { hands: { 0: 'R', 1: 'L' } });
  assert.equal(hands(swapped), 'R48 L72');
  assert.deepEqual(swapped.pedal, [{ down: 0, up: 400 }, { down: 500, up: 600 }], 'only the pedal of the tracks used');
  // Leaving one out leaves two, which are told apart by pitch.
  assert.equal(hands(songFromMidi(parsed, { hands: { 0: null } })), 'L72 R96');
  assert.equal(hands(songFromMidi(parsed, { hands: { 0: 'L', 1: 'L', 2: 'R' } })), 'L48 L72 R96');
  assert.equal(hands(songFromMidi(parsed, { hands: { 2: 'L' } })), 'L96');
  assert.throws(() => songFromMidi(parsed, { hands: { 0: 'left' } }), /hand must be "R", "L" or null/);
  assert.throws(() => songFromMidi(parsed, { hands: { 0: null, 1: null, 2: null } }), /no notes a piano could play/);
});

test('one track is split between the hands at a point that follows the music', () => {
  const track = {
    notes: [
      ...[36, 40, 43, 72, 76, 79].map((midi) => [0, 480, midi]), // two triads far apart
      ...[60, 64, 84, 88].map((midi) => [480, 480, midi]), // both hands move up
      ...[36, 40, 55, 59].map((midi) => [960, 480, midi]), // and down: the right hand is now below where the left was
      [1440, 480, 31],
      [1440, 480, 91],
    ],
  };
  const song = songFromMidi(parsedFile({ tracks: [track] }));
  assert.equal(hands(song), 'L36 L40 L43 R72 R76 R79 L60 L64 R84 R88 L36 L40 R55 R59 L31 R91');
});

test('a hand is not given more than it can span', () => {
  // Six notes at once, all nearer to where the left hand is than to the right: the left hand takes
  // what it can reach (a ninth) and the top note goes to the right.
  const keys = [41, 45, 48, 52, 55, 59];
  const song = songFromMidi(parsedFile({ tracks: [{ notes: keys.map((midi) => [0, 480, midi]) }] }));
  assert.equal(hands(song), 'L41 L45 L48 L52 L55 R59');
});

test('one track that uses two channels is split by channel', () => {
  const track = {
    notes: [
      [0, 480, 72, 80, 3],
      [0, 480, 48, 80, 5],
      [480, 480, 50, 80, 3], // the upper voice dips below the lower one: still the right hand
      [480, 480, 55, 80, 5],
      [960, 480, 76, 80, 3],
    ],
  };
  assert.equal(hands(songFromMidi(parsedFile({ tracks: [track] }))), 'L48 R72 R50 L55 R76');
});

test('with more than two tracks the two piano tracks are the hands, or everything is merged and split', () => {
  const tracks = [
    { name: 'Vocals', notes: [[0, 480, 67]] },
    { name: 'Piano RH', notes: [[0, 480, 76]] },
    { name: 'Piano LH', notes: [[0, 480, 45]] },
    { name: 'Bass', notes: [[0, 480, 33]] },
  ];
  assert.equal(hands(songFromMidi(parsedFile({ tracks }))), 'L45 R76');
  const unnamed = tracks.map(({ notes }, i) => ({ name: `Track ${i}`, notes }));
  assert.equal(hands(songFromMidi(parsedFile({ tracks: unnamed }))), 'L33 L45 R67 R76');
});

test('percussion and notes off the piano are left out', () => {
  const tracks = [
    { name: 'Drums', notes: [[0, 120, 36, 100, 9], [480, 120, 38, 100, 9]] },
    { name: 'Right', notes: [[0, 480, 72], [0, 480, 109], [480, 480, 120]] },
    { name: 'Left', notes: [[0, 480, 48], [0, 480, 20], [480, 480, 21]] },
  ];
  const song = songFromMidi(parsedFile({ tracks }));
  assert.equal(hands(song), 'L48 R72 L21');
  const drumsOnly = parsedFile({ tracks: [tracks[0]] });
  assert.throws(() => songFromMidi(drumsOnly), /^Error: This MIDI file has no notes a piano could play\.$/);
  assert.throws(() => songFromMidi(parsedFile({ tracks: [] })), /no notes a piano could play/);
  assert.throws(() => songFromMidi(parsedFile({ tracks: [{ notes: [[0, 480, 5]] }] })), /no notes a piano could play/);
});

test('one hand cannot hold a key twice: doubled notes become one, a struck key ends its earlier note', () => {
  const tracks = [
    { notes: [[0, 480, 72, 70], [960, 960, 74, 70]] },
    { notes: [[0, 960, 72, 90], [1440, 240, 74, 60]] },
    { notes: [[0, 480, 48]] },
  ];
  const song = songFromMidi(parsedFile({ tracks }), { hands: { 0: 'R', 1: 'R', 2: 'L' } });
  assert.deepEqual(song.notes.filter((note) => note.hand === 'R'), [
    { tick: 0, dur: 960, midi: 72, hand: 'R', vel: 90 }, // the longer of the two, at the louder velocity
    { tick: 960, dur: 480, midi: 74, hand: 'R', vel: 70 }, // cut where the key is struck again
    { tick: 1440, dur: 240, midi: 74, hand: 'R', vel: 60 },
  ]);
  // The two hands may share a key: nothing is merged across hands.
  const shared = songFromMidi(parsedFile({ tracks: [{ notes: [[0, 480, 60], [0, 480, 64]] }, { notes: [[0, 240, 60], [0, 480, 55]] }] }));
  assert.equal(hands(shared), 'L55 L60 R60 R64');
});

test('sections come from the markers, in title case', () => {
  const tracks = [{ notes: [[0, 480, 72], [8 * BAR, 480, 72]] }, { notes: [[0, 480, 48]] }];
  const markers = [
    { tick: 0, text: 'CHORUS' },
    { tick: BAR, text: 'VERSE 1' },
    { tick: 2 * BAR, text: 'pre-chorus' },
    { tick: 3 * BAR, text: 'Bridge (soft)' },
    { tick: 4 * BAR, text: "DON'T STOP" },
    { tick: 5 * BAR, text: 'ÉTUDE 2A' },
    { tick: 6 * BAR, text: 'iPad Solo' },
    { tick: 7 * BAR, text: 'first' },
    { tick: 7 * BAR, text: 'second' }, // two at one tick: the later one
    { tick: 99 * BAR, text: 'AFTER THE END' },
  ];
  const song = songFromMidi(parsedFile({ tracks, markers }));
  assert.deepEqual(song.sections.map(({ label, tick }) => `${tick / BAR}:${label}`), [
    '0:Chorus', '1:Verse 1', '2:Pre-Chorus', '3:Bridge (soft)', "4:Don't Stop", '5:Étude 2a', '6:iPad Solo', '7:Second',
  ]);
});

test('a song without markers is cut into parts of eight bars, named by their bars', () => {
  const parts = (ticks, more) => {
    const { sections } = songFromMidi(parsedFile({ tracks: [{ notes: ticks.map((tick) => [tick, BEAT, 60]) }], ...more }));
    return sections.map(({ label, tick }) => `${tick / BEAT} ${label}`);
  };
  // A key in each of so many bars of 4/4.
  const barsOf = (count, more) => parts(Array.from({ length: count }, (_, bar) => bar * BAR), more);
  assert.deepEqual(barsOf(16), ['0 Bars 1\u20138', '32 Bars 9\u201316']);
  assert.deepEqual(barsOf(28), ['0 Bars 1\u20138', '32 Bars 9\u201316', '64 Bars 17\u201324', '96 Bars 25\u201328']);
  // Fewer than four bars are no part of their own, and a song of one part needs no names.
  assert.deepEqual(barsOf(27), ['0 Bars 1\u20138', '32 Bars 9\u201316', '64 Bars 17\u201327']);
  assert.deepEqual(barsOf(12), ['0 Bars 1\u20138', '32 Bars 9\u201312']);
  for (const count of [1, 8, 11]) assert.deepEqual(barsOf(count), ['0 Song'], `${count} bars`);
  // Bars in which nothing is played any more make no part, and no name speaks of them: the page has none of them.
  assert.deepEqual(barsOf(17, { endTick: 21 * BAR }), ['0 Bars 1\u20138', '32 Bars 9\u201317']);
  // A pickup goes with the first part. Parts begin on bar lines, however long the bars are.
  const pickup = [{ tick: 0, num: 1, den: 4 }, { tick: BEAT, num: 3, den: 4 }];
  const waltz = Array.from({ length: 17 }, (_, bar) => Math.max(0, 3 * bar - 2) * BEAT);
  assert.deepEqual(parts(waltz, { timeSignatures: pickup }), ['0 Bars 1\u20138', '25 Bars 9\u201316']);
  // Markers that name nothing are no markers.
  assert.deepEqual(barsOf(16, { markers: [{ tick: 0, text: '  ' }] }), barsOf(16));
});

test('the name of the last part ends with the last bar of the chart', () => {
  const lastBarOf = (song) => buildChart(song).bars.pop().number;
  // The last key goes down with bar 17 and is held for so long over its end, and the file may go on after it.
  const rung = (over, rest) => {
    const ticks = Array.from({ length: 16 }, (_, bar) => bar * BAR);
    const notes = [...ticks.map((tick) => [tick, BEAT, 60]), [16 * BAR, BAR + over, 62]];
    return songFromMidi(parsedFile({ tracks: [{ notes }], endTick: 17 * BAR + Math.max(0, over) + rest }));
  };
  for (const [over, last] of [[-BEAT, 17], [0, 17], [40, 17], [BEAT / 4, 17], [BEAT / 4 + 1, 18], [BAR + 40, 18], [2 * BAR, 19]]) {
    for (const rest of [0, 1, 3 * BAR]) {
      const song = rung(over, rest);
      assert.deepEqual([song.sections[1].label, lastBarOf(song)], [`Bars 9\u2013${last}`, last], `${over} ticks over, ${rest} more`);
    }
  }
  // The last strike is short, and a tick before a line, which is as good as on it.
  const beats = Array.from({ length: 17 * 4 }, (_, i) => [i * BEAT, BEAT, 60]);
  const short = songFromMidi(parsedFile({ tracks: [{ notes: [...beats, [17 * BAR - 1, 20, 62]] }], endTick: 18 * BAR }));
  assert.deepEqual([short.sections[1].label, lastBarOf(short)], ['Bars 9\u201318', 18]);
  const random = rng(77);
  let named = 0;
  for (let round = 0; round < 200; round++) {
    let song;
    try {
      song = songFromMidi({ ...randomFile(random), markers: [] });
    } catch {
      continue; // some of these files are refused
    }
    if (song.sections.length === 1) continue;
    named += 1;
    assert.equal(song.sections.pop().label.replace(/.*\u2013/, ''), String(lastBarOf(song)), `round ${round}`);
  }
  assert.ok(named > 50, `${named} songs have parts`);
});

test('music before the first marker is an intro unless it is a pickup', () => {
  const tracks = [{ notes: [[0, 480, 72], [BAR, 480, 74], [2 * BAR, 480, 76]] }, { notes: [[0, 480, 48]] }];
  const late = songFromMidi(parsedFile({ tracks, markers: [{ tick: BAR, text: 'VERSE' }] }));
  assert.deepEqual(late.sections, [{ label: 'Intro', tick: 0 }, { label: 'Verse', tick: BAR }]);
  const pickup = songFromMidi(parsedFile({ tracks, markers: [{ tick: BEAT, text: 'VERSE' }] }));
  assert.deepEqual(pickup.sections, [{ label: 'Verse', tick: BEAT }]);
  const long = songFromMidi(parsedFile({ tracks, markers: [{ tick: 0, text: 'x'.repeat(80) }] }));
  assert.equal(long.sections[0].label.length, 60);
});

test('the key comes from the key signature, and its mode from the notes', () => {
  const triad = (root, third) => [root, root + third, root + 7, root + 12].map((midi, i) => [i * BEAT, BEAT, midi]);
  const song = (rightNotes, keySignatures) => {
    const bass = [[0, 4 * BEAT, rightNotes[0][2] - 24]];
    return songFromMidi(parsedFile({ tracks: [{ notes: rightNotes }, { notes: bass }], keySignatures }));
  };
  const fiveFlats = [{ tick: 0, accidentals: -5, minor: false }];
  // The file says "major" in both cases, as most files do.
  assert.deepEqual(song(triad(70, 3), fiveFlats).key, { tonic: 'Bb', mode: 'minor', accidentals: -5 });
  assert.deepEqual(song(triad(61, 4), fiveFlats).key, { tonic: 'Db', mode: 'major', accidentals: -5 });
  const none = [{ tick: 0, accidentals: 0, minor: true }];
  assert.deepEqual(song(triad(60, 4), none).key, { tonic: 'C', mode: 'major', accidentals: 0 });
  assert.deepEqual(song(triad(69, 3), none).key, { tonic: 'A', mode: 'minor', accidentals: 0 });
  assert.deepEqual(song(triad(66, 3), [{ tick: 0, accidentals: 3, minor: false }]).key, { tonic: 'F#', mode: 'minor', accidentals: 3 });
  // A later key signature does not change the key of the song.
  assert.equal(song(triad(60, 4), [...none, { tick: BAR, accidentals: 2, minor: false }]).key.tonic, 'C');
  // These notes go with G major and with E minor nearly alike: it is home where the piece ends.
  const between = [[76, 4], [79, 5], [83, 3], [74, 2], [72, 2], [81, 2], [78, 1], [76, 1]];
  const ending = (bass) => {
    let tick = 0;
    const notes = between.map(([midi, beats]) => { tick += beats * BEAT; return [tick - beats * BEAT, beats * BEAT, midi]; });
    return songFromMidi(parsedFile({ tracks: [{ notes }, { notes: [[tick - BEAT, BEAT, bass]] }], keySignatures: [{ tick: 0, accidentals: 1, minor: false }] })).key;
  };
  assert.deepEqual(ending(43), { tonic: 'G', mode: 'major', accidentals: 1 });
  assert.deepEqual(ending(40), { tonic: 'E', mode: 'minor', accidentals: 1 });
});

test('without a key signature the key is the one the notes fit best, and so it is where C major is far from them', () => {
  const keyOf = (notes, keySignatures = []) => songFromMidi(parsedFile({ tracks: [{ notes }], keySignatures })).key;
  const says = (accidentals, minor = false) => [{ tick: 0, accidentals, minor }];
  // Four bars that name a key as plainly as a few chords can: home, the fourth, the fifth with its seventh, home.
  const cadence = (tonic, third) => {
    const bars = [[0, third, 7, 12], [0, 5, 5 + third, 12], [2, 5, 7, 11], [0, third, 7, 12]];
    return bars.flatMap((keys, bar) => keys.map((key) => [bar * BAR, BAR, tonic + key]));
  };
  for (const home of [{ tonic: 'C', mode: 'major' }, { tonic: 'A', mode: 'minor' }]) {
    for (let up = 0; up < 12; up++) {
      const notes = home.mode === 'minor' ? cadence(45 + up, 3) : cadence(48 + up, 4);
      const key = transposeKey(home, up);
      const name = `${key.tonic} ${key.mode}`;
      assert.deepEqual(keyOf(notes), key, `${name}, and the file is silent`);
      assert.deepEqual(keyOf(notes, says(0)), key, `${name}, and the file says C major`);
      // Every other signature is somebody's word for it, A minor included.
      for (const accidentals of [-7, -1, 1, 7]) assert.equal(keyOf(notes, says(accidentals)).accidentals, accidentals, name);
      assert.equal(keyOf(notes, says(0, true)).accidentals, 0, `${name}, and the file says A minor`);
    }
  }
  // G major and D major have much in common; the C natural is what tells them apart.
  let tick = 0;
  const tune = [[67, 8], [71, 3], [74, 6], [66, 7], [69, 4], [60, 2], [64, 2]].map(([midi, beats]) => {
    tick += beats * BEAT;
    return [tick - beats * BEAT, beats * BEAT, midi];
  });
  assert.deepEqual(keyOf(tune), { tonic: 'G', mode: 'major', accidentals: 1 });
  // Twelve keys used alike are in no key, and no reason to doubt the file either.
  const chromatic = Array.from({ length: 12 }, (_, i) => [i * BEAT, BEAT, 60 + i]);
  assert.equal(keyOf(chromatic), null);
  assert.equal(keyOf(chromatic, says(0)).accidentals, 0);
  // Nor is a doubt: these notes fit F major a little better than C major, and end in neither.
  const doubtful = [60, 62, 65, 67, 69, 67, 65, 64, 62, 60, 65, 65, 64].map((midi, i) => [i * BEAT, BEAT, midi]);
  assert.deepEqual([keyOf(doubtful, says(0)).tonic, keyOf(doubtful).tonic], ['C', 'F']);
});

test('tempo, time signatures and pedal are carried over', () => {
  const parsed = parsedFile({
    tracks: [
      { notes: [[0, 480, 72]], pedal: [{ down: 0, up: 300 }, { down: 900, up: 1000 }] },
      { notes: [[0, 480, 48]], pedal: [{ down: 200, up: 500 }, { down: 500, up: 700 }] },
    ],
    tempo: [{ tick: 0, bpm: 116 }, { tick: 960, bpm: 98.5 }],
    timeSignatures: [{ tick: 0, num: 1, den: 4 }, { tick: 480, num: 6, den: 8 }],
    endTick: 4000,
  });
  const song = songFromMidi(parsed);
  assert.deepEqual(song.tempo, [{ tick: 0, bpm: 116 }, { tick: 960, bpm: 98.5 }]);
  assert.deepEqual(song.timeSignatures, [{ tick: 0, num: 1, den: 4 }, { tick: 480, num: 6, den: 8 }]);
  assert.deepEqual(
    song.pedal,
    [{ down: 0, up: 500 }, { down: 500, up: 700 }, { down: 900, up: 1000 }],
    'overlapping spans joined, touching ones kept apart',
  );
  assert.equal(song.endTick, 4000);
  assert.notEqual(song.tempo[0], parsed.tempo[0], 'the song shares nothing with the parsed file');
});

test('a time signature the tick resolution cannot express is left out', () => {
  const tracks = [{ notes: [[0, 100, 72]] }, { notes: [[0, 100, 48]] }];
  const odd = songFromMidi(parsedFile({ tracks, ppq: 100, timeSignatures: [{ tick: 0, num: 3, den: 64 }, { tick: 400, num: 6, den: 8 }] }));
  assert.deepEqual(odd.timeSignatures, [{ tick: 0, num: 4, den: 4 }, { tick: 400, num: 6, den: 8 }]);
  const fine = songFromMidi(parsedFile({ tracks, ppq: 96, timeSignatures: [{ tick: 0, num: 3, den: 64 }] }));
  assert.deepEqual(fine.timeSignatures, [{ tick: 0, num: 3, den: 64 }]);
});

test('a file that would not make a valid song is refused', () => {
  const tracks = [{ notes: [[0, 480, 72]] }, { notes: [[0, 480, 48]] }];
  throwsInvalid(() => songFromMidi(parsedFile({ tracks }), { id: 'Not An Id' }), /"id" must be lower-case/, 'id');
  throwsInvalid(() => songFromMidi(parsedFile({ tracks }), { title: '   ' }), /"title" is empty/, 'title');
});

test('what is wrong with the file is said of the file, in words for whoever chose it', () => {
  // The page shows its visitor a sentence that starts 'This MIDI file' as it is, and puts 'That
  // file could not be used.' in the place of one that starts 'Invalid song', which is about a
  // song and not about a file: a file too fast or too long was answered with that.
  const tracks = [{ notes: [[0, 480, 72]] }, { notes: [[0, 480, 48]] }];
  const said = (action) => {
    try {
      action();
    } catch (error) {
      assert.equal(error.constructor, Error);
      return error.message;
    }
    return 'nothing: the file was taken';
  };
  assert.equal(
    said(() => songFromMidi(parsedFile({ tracks, tempo: [{ tick: 0, bpm: 60000000 }] }))),
    'This MIDI file has a tempo of 60000000 BPM, and this app handles 1 to 1000 BPM. Try another file of the piece.',
  );
  assert.equal(
    said(() => songFromMidi(parsedFile({ tracks, tempo: [{ tick: 0, bpm: 120 }, { tick: 480, bpm: 1000.5 }] }))),
    'This MIDI file has a tempo of 1000.5 BPM, and this app handles 1 to 1000 BPM. Try another file of the piece.',
  );
  assert.equal(songFromMidi(parsedFile({ tracks, tempo: [{ tick: 0, bpm: 1000 }] })).tempo[0].bpm, 1000);
  assert.equal(
    said(() => songFromMidi(parsedFile({ tracks, endTick: 480 * 50001 }))),
    'This MIDI file is 50001 beats long, and the longest this app handles is 50000 beats. '
      + 'Try a shorter piece, or another file of the piece.',
  );
  // The song itself is still refused in the words for a song.
  const song = songFromMidi(parsedFile({ tracks }));
  assert.equal(
    said(() => encodeSong({ ...song, tempo: [{ tick: 0, bpm: 60000000 }] })),
    'Invalid song: a tempo of 60000000 BPM is outside 1 to 1000.',
  );
  assert.equal(
    said(() => encodeSong({ ...song, endTick: 480 * 50001 })),
    'Invalid song: it is 50001 beats long, and the longest song this app handles is 50000 beats.',
  );
});

// The bytes of a small MIDI file, 96 ticks to a beat: a C for each of these texts, a beat long with a lyric event on it, over the
// chord of C, and a marker at the beginning.
function sungBytes(texts) {
  const u16 = (value) => [(value >> 8) & 0xff, value & 0xff];
  const u32 = (value) => [0, 0, (value >> 8) & 0xff, value & 0xff];
  const chunk = (tag, body) => [...[...tag].map((char) => char.charCodeAt(0)), ...u32(body.length), ...body];
  const event = (type, text) => [0xff, type, text.length, ...[...text].map((char) => char.charCodeAt(0))];
  const melody = texts.flatMap((text) => [0, ...event(0x05, text), 0, 0x90, 72, 100, 96, 0x80, 72, 0]);
  return Uint8Array.from([
    ...chunk('MThd', [...u16(1), ...u16(2), ...u16(96)]),
    ...chunk('MTrk', [0, ...event(0x06, 'VERSE'), ...melody, 0, 0xff, 0x2f, 0]),
    ...chunk('MTrk', [0, 0x90, 48, 90, 0, 52, 90, 0, 55, 90, 96, 48, 0, 0, 52, 0, 0, 55, 0, 0, 0xff, 0x2f, 0]),
  ]);
}

test('songFromMidi works from real bytes, end to end', () => {
  const song = songFromMidi(parseMidi(sungBytes(['hidden words'])), { title: 'Tiny' });
  assert.equal(hands(song), 'L48 L52 L55 R72');
  assert.deepEqual(song.sections, [{ label: 'Verse', tick: 0 }]);
  assert.deepEqual(song.chords, [{ tick: 0, symbol: 'C' }]);
  assert.ok(!JSON.stringify(song).includes('hidden'), 'one text in the whole file is a remark and does not reach the song');
});

test('the words of a MIDI file are in the song, and never a reason to refuse it', () => {
  const song = songFromMidi(parseMidi(sungBytes(['Hum', 'ble ', 'bees ', '\rrise '])), { title: 'Tiny' });
  assert.deepEqual(song.lyrics, [
    { tick: 0, text: 'Hum', joins: true, line: false },
    { tick: 96, text: 'ble', joins: false, line: false },
    { tick: 192, text: 'bees', joins: false, line: false },
    { tick: 288, text: 'rise', joins: false, line: true },
  ]);
  assert.deepEqual(decodeSong(JSON.parse(JSON.stringify(encodeSong(song)))), song);
  // The part of the singer may be left out: its words stay, and go on where the piano has ended.
  const bass = songFromMidi(parseMidi(sungBytes(['Hum', 'ble ', 'bees ', '\rrise '])), { title: 'Tiny', hands: { 0: null, 1: 'L' } });
  assert.equal(hands(bass), 'L48 L52 L55');
  assert.deepEqual(bass.lyrics, song.lyrics);
  // Nothing else of the song hangs on them.
  const without = songFromMidi(parseMidi(sungBytes(['', '', '', ''])), { title: 'Tiny' });
  assert.deepEqual({ ...song, lyrics: [] }, without);
  const noise = songFromMidi(parseMidi(sungBytes(Array(20).fill('\x81\x8d\0\x90'))), { title: 'Tiny' });
  assert.deepEqual([noise.notes.length, noise.lyrics], [23, []], 'bytes that are no text');
});

// -------------------------------------------------------- labelChords

test('block chords are named where they change', () => {
  const song = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...chord(BAR, BAR, [53, 57, 60]),
    ...chord(2 * BAR, BAR, [55, 59, 62]),
    ...chord(3 * BAR, BAR, [48, 52, 55]),
    ...[72, 76, 72, 77, 74, 79, 76, 72].map((midi, i) => [i * 2 * BEAT, 2 * BEAT, midi, 'R']),
  ]);
  assert.equal(labels(song), `0:C ${BAR}:F ${2 * BAR}:G ${3 * BAR}:C`);
});

test('minor, diminished and seventh chords are told apart', () => {
  const song = makeSong([
    ...chord(0, BAR, [46, 49, 53]), // Bb minor
    ...chord(BAR, BEAT, [36]), // C in the bass, then the rest of C diminished above it
    ...chord(BAR + BEAT, 3 * BEAT, [51, 54, 60]),
    ...chord(2 * BAR, BAR, [41, 45, 48, 51]), // F7
    ...chord(3 * BAR, BAR, [46, 49, 53, 56]), // Bbm7
    ...chord(4 * BAR, BAR, [49, 53, 56, 60]), // Dbmaj7
  ], { key: { tonic: 'Bb', mode: 'minor', accidentals: -5 } });
  assert.equal(labels(song), `0:Bbm ${BAR}:Cdim ${2 * BAR}:F7 ${3 * BAR}:Bbm7 ${4 * BAR}:Dbmaj7`);
});

test('quick passing notes and long melody notes do not change the name of the chord', () => {
  const sixteenths = Array.from({ length: 16 }, (_, i) => [i * 120, 119, i % 2 ? 65 : 62, 'R']); // D and F over C
  const song = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...sixteenths,
    ...chord(BAR, BAR, [48, 52, 55]),
    [BAR, BAR, 74, 'R'], // a whole-note D on top: still C, not Cadd9
    ...chord(2 * BAR, BAR, [48, 52, 55]),
    [2 * BAR + 360, 119, 70, 'R'], // one short B flat: still C, not C7
  ]);
  assert.equal(labels(song), '0:C');
});

test('a key struck again and again is measured against the beat it began in, also where the beat changes', () => {
  // The left hand holds C and G, and the third that makes a chord of them is only in the short
  // notes of the right hand: named if they count as harmony, not named if they are passing notes.
  const fifth = (tick) => [[tick, 4080, 36, 'L'], [tick, 4080, 43, 'L']];
  const sixteenths = (tick, count) => Array.from({ length: count }, (_, i) => [tick + 120 * i, 120, 76, 'R']);
  // A bar of 6/8, whose beat is an eighth note, and then 2/2, whose beat is a half note.
  const quickening = { timeSignatures: [{ tick: 0, num: 6, den: 8 }, { tick: 1440, num: 2, den: 2 }] };
  assert.equal(
    labels(makeSong([...fifth(1200), ...sixteenths(1320, 1)], quickening)), '1200:C', 'one 16th note in a beat of an eighth note',
  );
  assert.equal(labels(makeSong([...fifth(1200), ...sixteenths(1440, 1)], quickening)), '', 'one 16th note in a beat of a half note');
  assert.equal(labels(makeSong([...fifth(1200), ...sixteenths(1440, 2)], quickening)), '', 'two of them');
  assert.equal(labels(makeSong([...fifth(1200), ...sixteenths(1440, 4)], quickening)), '1200:C', 'four of them: half the beat');
  // Two that begin in the last eighth-note beat and end in the first half-note beat: half the beat they began in, and more.
  assert.equal(labels(makeSong([...fifth(1200), ...sixteenths(1320, 2)], quickening)), '1200:C', 'two across the change');
  // The other way round, two that begin in a half-note beat are a passing note, wherever they end.
  const slowing = { timeSignatures: [{ tick: 0, num: 2, den: 2 }, { tick: 1920, num: 6, den: 8 }] };
  assert.equal(labels(makeSong([...fifth(0), ...sixteenths(1800, 2)], slowing)), '', 'two across the change the other way');
  assert.equal(labels(makeSong([...fifth(0), ...sixteenths(1920, 2)], slowing)), '0:C', 'two after it');
});

test('the right hand supplies the chord when the left hand plays only the bass', () => {
  const song = makeSong([
    [0, BAR, 36, 'L'],
    ...chord(0, BAR, [64, 67, 72], 'R'),
    [BAR, BAR, 41, 'L'],
    ...chord(BAR, BAR, [65, 68, 72], 'R'),
  ]);
  assert.equal(labels(song), `0:C ${BAR}:Fm`);
});

test('a held bass note that is not the root is written after a slash until the root arrives', () => {
  const song = makeSong([
    [0, BEAT, 40, 'L'], // E alone in the bass
    ...chord(BEAT, 3 * BEAT, [55, 60, 64]), // C major above it
    [BAR, BEAT, 36, 'L'], // the root arrives
    ...chord(BAR + BEAT, 3 * BEAT, [55, 60, 64]),
  ]);
  assert.equal(labels(song), `0:C/E ${BAR}:C`);
});

test('the bottom note of a chord is not a slash bass, nor is a bass note that is not held', () => {
  const inversion = makeSong([...chord(0, BAR, [52, 55, 60])]); // E G C struck together
  assert.equal(labels(inversion), '0:C');
  const short = makeSong([[0, 120, 40, 'L'], ...chord(BEAT, 3 * BEAT, [55, 60, 64])]);
  assert.equal(labels(short), '0:C');
  const octaves = makeSong([[0, BEAT, 28, 'L'], [0, BEAT, 40, 'L'], ...chord(BEAT, 3 * BEAT, [55, 60, 64])]);
  assert.equal(labels(octaves), '0:C/E', 'octaves in the bass are a bass note');
});

test('a bar with no accompaniment is N.C.', () => {
  const song = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...[72, 74, 76, 77].map((midi, i) => [BAR + i * BEAT, BEAT, midi, 'R']), // melody alone
    ...chord(2 * BAR, BAR, [53, 57, 60]),
    ...[77, 76].map((midi, i) => [2 * BAR + i * 2 * BEAT, 2 * BEAT, midi, 'R']),
  ]);
  assert.equal(labels(song), `0:C ${BAR}:N.C. ${2 * BAR}:F`);
  // A rest in the middle of the song is no chord either; silence after the last chord is not labelled.
  const rest = makeSong([...chord(0, BAR, [48, 52, 55]), ...chord(2 * BAR, BAR, [48, 52, 55])], { endTick: 5 * BAR });
  assert.equal(labels(rest), `0:C ${BAR}:N.C. ${2 * BAR}:C`);
});

test('a passage too thin to be a chord keeps the label before it while its bass stays with that chord', () => {
  const song = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...chord(BAR, BAR, [40, 52]), // bare octaves on E
    ...chord(2 * BAR, BAR, [43, 55]), // and on G: a bass line through the notes of C, no new chord
    ...chord(3 * BAR, BAR, [53, 57, 60]),
  ]);
  assert.equal(labels(song), `0:C ${3 * BAR}:F`);
  // With no label before it there is nothing to keep, and nothing to end.
  const opening = makeSong([...chord(0, BAR, [38, 50]), ...chord(BAR, BAR, [53, 57, 60])]);
  assert.equal(labels(opening), `${BAR}:F`);
});

test('a label ends where the bass leaves its chord in a passage too thin to name', () => {
  // Bare octaves on D after C major: whatever the harmony is now, it is not C. The G after them
  // is a note of C again, but octaves alone do not bring a label back.
  const octaves = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...chord(BAR, BAR, [38, 50]),
    ...chord(2 * BAR, BAR, [43, 55]),
    ...chord(3 * BAR, BAR, [53, 57, 60]),
  ]);
  assert.equal(labels(octaves), `0:C ${BAR}:N.C. ${3 * BAR}:F`);
  // A bass note after which the left hand falls silent has not come back to the chord either.
  const dropped = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...chord(BAR, BEAT, [38, 50]),
    [BAR, BAR, 72, 'R'],
    ...chord(2 * BAR, BAR, [53, 57, 60]),
  ]);
  assert.equal(labels(dropped), `0:C ${BAR}:N.C. ${2 * BAR}:F`);
  // The same at the end of the song, and before bars of silence: no chord from that note on.
  const ending = makeSong([...chord(0, BAR, [48, 52, 55]), ...chord(BAR, BAR, [38, 50])]);
  assert.equal(labels(ending), `0:C ${BAR}:N.C.`);
  const beforeSilence = makeSong([
    ...chord(0, 7 * BEAT, [48, 52, 55]),
    ...chord(7 * BEAT, BEAT, [35, 47]),
    ...chord(4 * BAR, BAR, [45, 48, 52]),
  ]);
  assert.equal(labels(beforeSilence), `0:C ${7 * BEAT}:N.C. ${4 * BAR}:Am`);
});

test('a label ends on the beat in which the bass note that leaves its chord is first heard', () => {
  // A walk up to the dominant in octaves, with the melody a fourth above: E flat, then E natural
  // struck half-way through the second beat, then F, over which B flat minor arrives.
  const walk = makeSong([
    ...chord(0, BAR, [51, 55, 58]),
    ...chord(BAR, 719, [27, 39]),
    [BAR, 719, 68, 'R'],
    ...chord(BAR + 720, 719, [28, 40]),
    [BAR + 720, 719, 69, 'R'],
    ...chord(BAR + 1440, 959, [29, 41]),
    [BAR + 1440, 719, 70, 'R'],
    [2 * BAR + 240, 719, 70, 'R'],
    [2 * BAR + 480, 479, 29, 'L'],
    ...chord(2 * BAR + 960, 239, [34, 46]),
    ...chord(2 * BAR + 960, 239, [61, 65, 70], 'R'),
  ], { endTick: 3 * BAR });
  // E flat stays while its own root is in the bass; nothing that sounds from the E on is in it.
  assert.equal(labels(walk), `0:Eb ${BAR + BEAT}:N.C. ${BAR + 3 * BEAT}:Bbm/F ${2 * BAR + 2 * BEAT}:Bbm`);
  // The same when the passage is long enough to read as several chords on the way: octaves on E
  // for most of a bar, and on F sharp from the last eighth note of it.
  const long = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...chord(BAR, 3 * BEAT + 240, [28, 40]),
    ...chord(BAR + 3 * BEAT + 240, BAR + 240, [30, 42]),
    ...chord(3 * BAR, BAR, [53, 57, 60]),
  ]);
  assert.equal(labels(long), `0:C ${BAR + 3 * BEAT}:N.C. ${3 * BAR}:F`);
  // A note struck under the end of a chord takes over where the chord stops, not before.
  const under = makeSong([...chord(0, BAR, [48, 52, 55]), ...chord(BAR - 240, BAR + 240, [26, 38]), ...chord(2 * BAR, BAR, [53, 57, 60])]);
  assert.equal(labels(under), `0:C ${BAR}:N.C. ${2 * BAR}:F`);
});

// C major for a bar, then bare octaves in the bass: a beat on C, a beat on `second` and two beats
// on `third`, with the chord `next` in the bar after.
const bassLine = (second, third, next) => makeSong([
  ...chord(0, BAR, [48, 52, 55]),
  ...chord(BAR, BEAT, [36, 48]),
  ...chord(BAR + BEAT, BEAT, [second, second + 12]),
  ...chord(BAR + 2 * BEAT, 2 * BEAT, [third, third + 12]),
  ...chord(2 * BAR, BAR, next),
]);
// C major for two bars but for the last `length` ticks, which are bare octaves on `bass`, with
// the chord `next` in the bar after.
const leadIn = (bass, length, next) => makeSong([
  ...chord(0, 2 * BAR - length, [48, 52, 55]),
  ...chord(2 * BAR - length, length, [bass, bass + 12]),
  ...chord(2 * BAR, BAR, next),
]);

test('a passing note in the bass does not end the label', () => {
  // E flat, then a bass line in quarter notes: E flat, G, and down through F to E flat again.
  // The F is on its way from one note of the chord to another.
  const passing = makeSong([
    ...chord(0, BAR, [51, 55, 58]),
    ...chord(BAR, BEAT - 1, [39, 51]),
    ...chord(BAR + BEAT, BEAT - 1, [43, 55]),
    ...chord(BAR + 2 * BEAT, BEAT - 1, [41, 53]),
    ...chord(BAR + 3 * BEAT, BEAT - 1, [39, 51]),
    ...chord(2 * BAR, BAR, [46, 49, 53]),
  ]);
  assert.equal(labels(passing), `0:Eb ${2 * BAR}:Bbm`);
  assert.equal(labels(bassLine(38, 36, [43, 47, 50])), `0:C ${2 * BAR}:G`, 'C, D and back to C: a neighbour note');
  assert.equal(labels(bassLine(38, 40, [53, 57, 60])), `0:C ${2 * BAR}:F`, 'C, D, E');
  // It may lead into the next chord instead: under C the bass walks down through B to A minor.
  assert.equal(labels(leadIn(35, BEAT, [45, 48, 52])), `0:C ${2 * BAR}:Am`);
  // Notes shorter than a beat are a run, not bass notes of their own, in the chord or out of it.
  const run = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...[36, 38, 40, 41, 43, 45, 47, 48].flatMap((midi, i) => chord(BAR + i * 240, 239, [midi, midi + 12])),
    ...chord(2 * BAR, BAR, [53, 57, 60]),
  ]);
  assert.equal(labels(run), `0:C ${2 * BAR}:F`);
});

test('a bass note that leaps away, leads nowhere or lingers is not a passing note', () => {
  assert.equal(labels(bassLine(38, 43, [53, 57, 60])), `0:C ${BAR + BEAT}:N.C. ${2 * BAR}:F`, 'D, then a fourth up to G');
  assert.equal(labels(bassLine(39, 43, [53, 57, 60])), `0:C ${BAR + BEAT}:N.C. ${2 * BAR}:F`, 'E flat, then a third up to G');
  assert.equal(labels(bassLine(38, 39, [53, 57, 60])), `0:C ${BAR + BEAT}:N.C. ${2 * BAR}:F`, 'D, then E flat, which is not in C either');
  assert.equal(labels(leadIn(35, BEAT, [41, 45, 48])), `0:C ${7 * BEAT}:N.C. ${2 * BAR}:F`, 'B, then a leap into F');
  assert.equal(labels(leadIn(35, 2 * BEAT, [45, 48, 52])), `0:C ${6 * BEAT}:N.C. ${2 * BAR}:Am`, 'two beats of B before A minor');
  // Held for two beats, a neighbour note is not one.
  const held = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...chord(BAR, 2 * BEAT, [38, 50]),
    ...chord(BAR + 2 * BEAT, 2 * BEAT, [36, 48]),
    ...chord(2 * BAR, BAR, [43, 47, 50]),
  ]);
  assert.equal(labels(held), `0:C ${BAR}:N.C. ${2 * BAR}:G`);
});

test('a broken chord is a chord when the pedal lets its notes ring together', () => {
  const eighths = [36, 43, 52, 43, 48, 43, 52, 43].map((midi, i) => [i * 240, 239, midi, 'L']);
  assert.equal(labels(makeSong(eighths, { pedal: [{ down: 2, up: BAR - 2 }], endTick: BAR })), '0:C');
  assert.equal(labels(makeSong(eighths, { endTick: BAR })), '', 'without the pedal no two of its notes sound together');
});

test('a pedal that comes up just after the bar line does not carry the old bass into the new chord', () => {
  // Legato pedalling as files have it: up two ticks after the bar line, down again two ticks later.
  const song = makeSong([
    [0, BEAT, 34, 'L'],
    ...chord(BEAT, 3 * BEAT - 1, [53, 58, 61]),
    [BAR, BEAT, 37, 'L'],
    ...chord(BAR + BEAT, 3 * BEAT - 1, [53, 56, 61]),
    [2 * BAR, BEAT, 39, 'L'],
    ...chord(2 * BAR + BEAT, 3 * BEAT - 1, [55, 58, 63]),
  ], {
    pedal: [{ down: 4, up: BAR + 2 }, { down: BAR + 4, up: 2 * BAR + 2 }, { down: 2 * BAR + 4, up: 3 * BAR - 1 }],
    key: { tonic: 'Bb', mode: 'minor', accidentals: -5 },
  });
  assert.equal(labels(song), `0:Bbm ${BAR}:Db ${2 * BAR}:Eb`);
});

test('a chord on the pickup beat is labelled, and labels follow the bars after it', () => {
  const song = makeSong(
    [
      [0, 240, 53, 'L'], ...chord(0, 240, [65, 69, 72, 77], 'R'), ...chord(BEAT, BAR, [46, 49, 53]),
      ...chord(BEAT + BAR, 3 * BEAT, [51, 55, 58]), ...chord(BEAT + BAR + 3 * BEAT, BEAT, [53, 57, 60]),
    ],
    {
      timeSignatures: [{ tick: 0, num: 1, den: 4 }, { tick: BEAT, num: 4, den: 4 }],
      key: { tonic: 'Bb', mode: 'minor', accidentals: -5 },
    },
  );
  assert.equal(labels(song), `0:F ${BEAT}:Bbm ${BEAT + BAR}:Eb ${BEAT + BAR + 3 * BEAT}:F`);
});

test('chords are spelled to suit the key', () => {
  const notes = [
    ...chord(0, BAR, [52, 56, 59]),
    ...chord(BAR, BAR, [49, 52, 56]),
    ...chord(2 * BAR, BAR, [45, 49, 52]),
    ...chord(3 * BAR, BAR, [47, 51, 54]),
    ...chord(4 * BAR, BAR, [54, 58, 61]),
  ];
  assert.equal(
    labels(makeSong(notes, { key: { tonic: 'E', mode: 'major', accidentals: 4 } })),
    `0:E ${BAR}:C#m ${2 * BAR}:A ${3 * BAR}:B ${4 * BAR}:F#`,
  );
  assert.equal(
    labels(makeSong(notes, { key: { tonic: 'Db', mode: 'major', accidentals: -5 } })),
    `0:E ${BAR}:Dbm ${2 * BAR}:A ${3 * BAR}:B ${4 * BAR}:Gb`,
  );
  assert.equal(labels(makeSong(notes)), `0:E ${BAR}:Dbm ${2 * BAR}:A ${3 * BAR}:B ${4 * BAR}:Gb`, 'flats when the key is not known');
  // A note of the key is named as the key signature names it: with six flats, B is C flat.
  const inGFlat = makeSong(notes, { key: { tonic: 'Gb', mode: 'major', accidentals: -6 } });
  assert.equal(labels(inGFlat), `0:E ${BAR}:Dbm ${2 * BAR}:A ${3 * BAR}:Cb ${4 * BAR}:Gb`);
});

test('a slash bass is spelled as a note of its chord, whatever the key prefers', () => {
  // The third of a major chord alone in the bass for a beat, then the chord above it.
  const overThird = (root, key) => makeSong([
    [0, BEAT, root - 8, 'L'],
    ...chord(BEAT, 3 * BEAT, [root + 7, root + 12, root + 16]),
  ], { key });
  assert.equal(labels(overThird(45, { tonic: 'D', mode: 'minor', accidentals: -1 })), '0:A/C#', 'the dominant of D minor, a flat key');
  assert.equal(labels(overThird(50, { tonic: 'G', mode: 'minor', accidentals: -2 })), '0:D/F#', 'the dominant of G minor');
  assert.equal(labels(overThird(44, { tonic: 'C#', mode: 'minor', accidentals: 4 })), '0:G#/B#', 'the dominant of C sharp minor');
  assert.equal(labels(overThird(41, { tonic: 'Bb', mode: 'minor', accidentals: -5 })), '0:F/A', 'the dominant of B flat minor');
  assert.equal(labels(overThird(40, null)), '0:E/G#', 'key not known');
  // The chord keeps its name when its root arrives in the bass and the slash goes.
  const rootArrives = makeSong([
    [0, BEAT, 46, 'L'],
    ...chord(BEAT, 3 * BEAT, [61, 66, 70]),
    [BAR, BEAT, 42, 'L'],
    ...chord(BAR + BEAT, 3 * BEAT, [61, 66, 70]),
  ], { key: { tonic: 'E', mode: 'major', accidentals: 4 } });
  assert.equal(labels(rootArrives), `0:F#/A# ${BAR}:F#`);
});

test('there is at most one label per beat, and every label is on a beat', () => {
  // Chords that change every eighth note, faster than labels may.
  const notes = [];
  for (let i = 0; i < 32; i++) notes.push(...chord(i * 240, 239, i % 2 ? [53, 57, 60] : [48, 52, 55]));
  const found = labelChords(makeSong(notes));
  assert.ok(found.length >= 1 && found.length <= 16, `${found.length} labels for 16 beats`);
  found.forEach(({ tick, symbol }, i) => {
    assert.equal(tick % BEAT, 0, 'on a beat');
    assert.ok(parseChord(symbol), symbol);
    if (i > 0) assert.ok(tick > found[i - 1].tick && symbol !== found[i - 1].symbol, 'each label is a change');
  });
  // In 6/8 the beat is the eighth note.
  const compound = makeSong([...chord(0, 720, [48, 52, 55]), ...chord(720, 720, [53, 57, 60])], {
    timeSignatures: [{ tick: 0, num: 6, den: 8 }],
  });
  assert.equal(labels(compound), '0:C 720:F');
});

test('the labels of random songs are on beats, in order, and each a change', () => {
  // Octaves, single notes, fifths, triads and rests of random lengths in the left hand under a
  // random melody: chords, passages too thin to name and bass notes that leave them, in any order.
  const shapes = [[0, 12], [0, 12], [0], [0, 7], [12, 16, 19], [12, 15, 19], []];
  const keys = [null, { tonic: 'Gb', mode: 'major', accidentals: -6 }, { tonic: 'E', mode: 'major', accidentals: 4 }];
  let count = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const random = rng(seed);
    const pick = (list) => list[Math.floor(random() * list.length)];
    const notes = [];
    for (let tick = 0; tick < 24 * BEAT; ) {
      const length = pick([240, 480, 480, 720, 960, 1920]);
      const root = 28 + Math.floor(random() * 24);
      notes.push(...chord(tick, length - 1, pick(shapes).map((interval) => root + interval)));
      if (random() < 0.6) notes.push([tick + pick([0, 240]), 239, 72 + Math.floor(random() * 12), 'R']);
      tick += length;
    }
    const found = labelChords(makeSong(notes, { key: pick(keys) }));
    found.forEach(({ tick, symbol }, i) => {
      const where = `seed ${seed}, label ${i} (${symbol} at ${tick})`;
      assert.equal(tick % BEAT, 0, `${where} is off the beat`);
      assert.ok(parseChord(symbol), `${where} is not a chord symbol`);
      if (i > 0) assert.ok(tick > found[i - 1].tick && symbol !== found[i - 1].symbol, `${where} does not follow the label before it`);
    });
    count += found.length;
  }
  assert.ok(count > 1000, `only ${count} labels in 300 songs`);
});

// Random files with everything in them that the reading of a file and the labelling of its
// harmony turn on: one, two or three tracks, chords, octaves, broken chords, single notes and one
// key struck over and over in any mix, notes that begin and end on the grid of 16th notes or a
// tick or a 64th note to either side of it, the pedal, time signatures of every kind that change
// anywhere, markers and key signatures.
function randomFile(random) {
  const whole = (below) => Math.floor(random() * below);
  const pick = (list) => list[whole(list.length)];
  const ppq = pick([96, 480, 480, 960]);
  const sixteenth = ppq / 4;
  const length = sixteenth * (32 + whole(160));
  const shapes = [
    [0], [0, 12], [0, 7], [0, 4, 7], [0, 3, 7], [0, 3, 6, 9], [0, 4, 8], [0, 4, 7, 9], [0, 4, 7, 10], [0, 5, 7], [0, 2, 7], [0, 3, 6, 10],
    [0, 4, 7, 11],
  ];
  const nudge = () => pick([0, 0, 0, 0, 1, -1, ppq / 16, ppq / 16 + 1]);
  const lengths = [sixteenth - 1, sixteenth, 2 * sixteenth, 0.9 * ppq, ppq - 1, ppq, 1.1 * ppq, 2 * ppq, 4 * ppq, 9 * ppq].map(Math.round);
  const tracks = Array.from({ length: pick([1, 1, 2, 2, 2, 3]) }, (_, index) => {
    const notes = [];
    const low = pick([28, 36, 48, 60, 72]);
    for (let tick = whole(4) * sixteenth; tick < length; tick += sixteenth * pick([1, 2, 2, 4, 4, 4, 8, 16])) {
      const root = low + whole(14);
      const at = Math.max(0, tick + nudge());
      const dur = pick(lengths);
      const kind = random();
      if (kind < 0.55) for (const interval of pick(shapes)) notes.push([at, dur, root + interval, 20 + whole(100)]);
      else if (kind < 0.8) {
        pick(shapes).forEach((interval, i) => notes.push([at + i * pick([1, ppq / 32, sixteenth]), dur, root + interval, 64]));
      } else if (kind < 0.9) notes.push([at, pick(lengths), root + pick([0, 12, 24]), 90, pick([0, 0, 1])]);
      else {
        const gap = sixteenth * pick([1, 1, 2, 4]);
        for (let i = 0, count = 2 + whole(5); i < count; i++) {
          notes.push([at + i * gap, pick([sixteenth - 1, sixteenth / 2, gap]), root + 24, 70]);
        }
      }
    }
    const pedal = [];
    for (let tick = whole(2 * ppq); tick < length && index !== 1; ) {
      const up = tick + 1 + whole(pick([sixteenth, 2 * ppq, 6 * ppq]));
      pedal.push({ down: tick, up });
      tick = up + pick([0, 1, sixteenth - 1, 3 * ppq]);
    }
    return { name: pick(['', 'Piano', 'Piano', 'Strings', 'RH']), notes, pedal };
  });
  const changes = (count, entry) => {
    const ticks = [...new Set(Array.from({ length: count }, () => sixteenth * whole(length / sixteenth)))].sort((a, b) => a - b);
    return ticks.map((tick) => ({ tick, ...entry() }));
  };
  const signature = () => ({ num: pick([2, 3, 4, 4, 5, 6, 7, 12]), den: pick([2, 4, 4, 8, 16]) });
  return parsedFile({
    ppq,
    tracks,
    timeSignatures: [{ tick: 0, ...signature() }, ...changes(whole(4), signature).filter(({ tick }) => tick > 0)],
    keySignatures: random() < 0.3 ? [] : [{ tick: 0, accidentals: whole(15) - 7, minor: random() < 0.5 }],
    markers: changes(whole(7), () => ({ text: pick(['verse', 'CHORUS', 'Bridge', 'verse', 'pre-chorus 2', 'x']) })),
  });
}

test('what a file is made into has not changed: notes, hands, sections, key and chords of 400 random files', () => {
  // This is the test that holds the labelling to what it was, tie for tie and tick for tick:
  // the chords of the committed song were made with it, and are only made again the same if a
  // change here changes nothing. The checksum is that of the summary of all 400 songs. Where a
  // change is meant to change some of them, compare the songs one by one with those of the code
  // before it, and record a new checksum when nothing else is different.
  const random = rng(190511);
  const hash = createHash('sha256');
  let chords = 0;
  let split = 0;
  for (let round = 0; round < 400; round++) {
    const parsed = randomFile(random);
    let summary;
    try {
      const song = songFromMidi(parsed);
      chords += song.chords.length;
      split += parsed.tracks.length === 2 ? 0 : 1;
      summary = [
        song.notes.map(({ tick, dur, midi, hand, vel }) => [tick, dur, midi, hand, vel]),
        song.sections,
        song.key,
        song.pedal,
        song.chords,
        song.timeSignatures,
        song.endTick,
      ];
    } catch (error) {
      summary = String(error.message);
    }
    hash.update(JSON.stringify(summary));
  }
  assert.ok(chords > 4000 && split > 100, `${chords} chords, ${split} files split between the hands`);
  assert.equal(
    hash.digest('hex'), 'f2425789fce708368a5411c97984639484f0295393e5d41583ee3b64f9dfde66', 'the songs made of 400 random files',
  );
});

test('a song without notes has no chords, and labelling leaves the song alone', () => {
  assert.deepEqual(labelChords(makeSong([], { endTick: 4 * BAR })), []);
  const song = sampleSong();
  const before = JSON.stringify(song);
  labelChords(song);
  assert.equal(JSON.stringify(song), before);
});

test('labelling a long, dense song stays quick', { timeout: 60000 }, () => {
  const notes = [];
  for (let beat = 0; beat < 8000; beat++) {
    const root = 36 + ((beat >> 2) * 5) % 12;
    notes.push(...chord(beat * BEAT, BEAT, [root, root + 12, root + 16, root + 19]));
    for (let i = 0; i < 4; i++) notes.push([beat * BEAT + i * 120, 4 * BAR, 72 + ((beat + i) % 17), 'R']); // long overlapping notes
  }
  const song = makeSong(notes, { pedal: [{ down: 0, up: 8000 * BEAT }] });
  // Processor time rather than the clock: a busy machine must not fail this.
  const used = () => {
    const { user, system } = process.cpuUsage();
    return (user + system) / 1000;
  };
  const start = used();
  const found = labelChords(song);
  const elapsed = used() - start;
  assert.ok(found.length > 1000, `${found.length} labels`);
  assert.ok(elapsed < 5000, `took ${elapsed.toFixed(0)} ms of processor time`);
});

// --------------------------------------------------- encode and decode

test('encodeSong gives the documented compact form, fields in a fixed order', () => {
  const song = makeSong([[480, 240, 70, 'R', 96], [480, 1919, 46, 'L', 80], [480, 1919, 49, 'L', 80]], {
    id: 'tiny',
    title: 'Tiny',
    artist: 'Me',
    credit: 'By hand',
    tempo: [{ tick: 0, bpm: 116 }],
    timeSignatures: [{ tick: 0, num: 1, den: 4 }, { tick: 480, num: 4, den: 4 }],
    key: { tonic: 'Bb', mode: 'minor', accidentals: -5 },
    sections: [{ label: 'Chorus', tick: 0 }],
    pedal: [{ down: 500, up: 2000 }],
    chords: [{ tick: 480, symbol: 'Bbm' }],
    endTick: 2400,
  });
  const encoded = encodeSong(song);
  assert.deepEqual(encoded, {
    format: 'piano-follow-song',
    version: 1,
    id: 'tiny',
    title: 'Tiny',
    artist: 'Me',
    credit: 'By hand',
    ppq: 480,
    tempo: [[0, 116]],
    timeSignatures: [[0, 1, 4], [480, 4, 4]],
    key: { tonic: 'Bb', mode: 'minor', accidentals: -5 },
    sections: [[0, 'Chorus']],
    pedal: [[500, 2000]],
    chords: [[480, 'Bbm']],
    notes: { R: [[480, 240, 70, 96]], L: [[480, 1919, 46, 80], [480, 1919, 49, 80]] },
    endTick: 2400,
  });
  assert.deepEqual(Object.keys(encoded), [
    'format', 'version', 'id', 'title', 'artist', 'credit', 'ppq', 'tempo', 'timeSignatures', 'key', 'sections', 'pedal', 'chords', 'notes',
    'endTick',
  ]);
  assert.deepEqual(Object.keys(encoded.key), ['tonic', 'mode', 'accidentals']);
  assert.deepEqual(Object.keys(encoded.notes), ['R', 'L']);
});

test('encodeSong writes the words of a song after its chords, and nothing about them for a song without', () => {
  const song = sampleSong();
  const encoded = encodeSong(song);
  assert.deepEqual(encoded.lyrics, [[480, 'Hum', 3], [720, 'ble', 0], [960, 'bees,', 2], [2400, 'ris', 1], [2880, 'ing', 0]]);
  assert.deepEqual(Object.keys(encoded).slice(-4), ['chords', 'lyrics', 'notes', 'endTick']);
  const { lyrics, ...rest } = encoded;
  assert.deepEqual(encodeSong({ ...song, lyrics: [] }), rest);
  assert.deepEqual(encodeSong({ ...song, lyrics: undefined }), rest, 'a song put together by hand need not say that it has none');
  throwsInvalid(() => encodeSong({ ...song, lyrics: null }), /"lyrics" must be a list/, 'but it says nothing else in their place');
  assert.deepEqual(decodeSong(rest), { ...song, lyrics: [] }, 'a file without them is one of a song without words');
  assert.deepEqual(decodeSong({ ...rest, lyrics: [] }), { ...song, lyrics: [] });
});

test('a song survives encoding and decoding, also by way of JSON text', () => {
  const song = sampleSong();
  assert.deepEqual(decodeSong(encodeSong(song)), song);
  assert.deepEqual(decodeSong(JSON.parse(JSON.stringify(encodeSong(song)))), song);
  assert.deepEqual(encodeSong(decodeSong(encodeSong(song))), encodeSong(song));
  const bare = makeSong([], { endTick: 0, sections: [] });
  assert.deepEqual(decodeSong(encodeSong(bare)), bare, 'a song may be empty and have no key');
  // The same key in both hands at once comes back with the left hand first.
  const shared = makeSong([[0, 480, 60, 'R'], [0, 240, 60, 'L'], [0, 480, 64, 'R'], [0, 480, 55, 'L']]);
  assert.deepEqual(decodeSong(encodeSong(shared)), shared);
});

test('encoding and decoding share nothing with what they are given', () => {
  const song = sampleSong();
  const encoded = encodeSong(song);
  const decoded = decodeSong(encoded);
  encoded.notes.R[0][2] = 99;
  encoded.key.tonic = 'C';
  encoded.sections[0][1] = 'Changed';
  encoded.pedal[0][0] = 0;
  encoded.lyrics[0][1] = 'Changed';
  assert.deepEqual(song, sampleSong());
  assert.deepEqual(decoded, sampleSong());
});

test('encodeSong refuses a song that is not valid', () => {
  throwsInvalid(() => encodeSong({ ...sampleSong(), id: 'Bad Id' }), /"id"/, 'id');
  throwsInvalid(() => encodeSong({ ...sampleSong(), notes: [...sampleSong().notes].reverse() }), /out of order/, 'unsorted');
  throwsInvalid(() => encodeSong({ ...sampleSong(), endTick: 4000 }), /note 11 ends after the end of the song/, 'past the end');
});

test('decodeSong refuses what is not a song file', () => {
  for (const value of [null, undefined, 42, 'song', [], [1, 2], true]) {
    throwsInvalid(() => decodeSong(value), /must be an object/, JSON.stringify(value));
  }
  const base = encodeSong(sampleSong());
  throwsInvalid(() => decodeSong({ ...base, format: 'something-else' }), /"format" must be "piano-follow-song"/, 'format');
  throwsInvalid(() => decodeSong({ ...base, version: 2 }), /version 1 of the format, not 2/, 'version');
  throwsInvalid(() => decodeSong({ ...base, version: '1' }), /version/, 'version as text');
  throwsInvalid(() => decodeSong({}), /"format"/, 'empty object');
});

test('decodeSong refuses a missing field and an unknown one', () => {
  const base = encodeSong(sampleSong());
  for (const field of Object.keys(base)) {
    if (field === 'format' || field === 'version' || field === 'lyrics') continue;
    const without = { ...base };
    delete without[field];
    throwsInvalid(() => decodeSong(without), new RegExp(`has no "${field}"`), `without ${field}`);
  }
  throwsInvalid(() => decodeSong({ ...base, words: [[0, 'la', 0]] }), /the song has an unknown field "words"/, 'extra field');
  throwsInvalid(() => decodeSong({ ...base, key: { ...base.key, extra: 1 } }), /the key has an unknown field "extra"/, 'extra key field');
  throwsInvalid(() => decodeSong({ ...base, key: { tonic: 'Bb', mode: 'minor' } }), /the key has no "accidentals"/, 'short key');
  throwsInvalid(() => decodeSong({ ...base, notes: { ...base.notes, X: [] } }), /"notes" has an unknown field "X"/, 'a third hand');
  throwsInvalid(() => decodeSong({ ...base, notes: { R: base.notes.R } }), /"notes" has no "L"/, 'one hand');
  // What JSON.parse makes of a "__proto__" member is an ordinary field, and an unknown one.
  const polluted = JSON.parse(`{ "__proto__": { "polluted": true }, ${JSON.stringify(base).slice(1)}`);
  throwsInvalid(() => decodeSong(polluted), /unknown field "__proto__"/, '__proto__');
  assert.equal({}.polluted, undefined);
});

test('decodeSong refuses values of the wrong type or out of range', () => {
  const base = () => encodeSong(sampleSong());
  // Each case changes one thing in a valid song file.
  const cases = {
    'id with capitals': (o) => { o.id = 'Sample'; },
    'id with spaces': (o) => { o.id = 'a b'; },
    'id with a double hyphen': (o) => { o.id = 'a--b'; },
    'empty id': (o) => { o.id = ''; },
    'id too long': (o) => { o.id = 'a'.repeat(65); },
    'id as a number': (o) => { o.id = 5; },
    'empty title': (o) => { o.title = ''; },
    'blank title': (o) => { o.title = '   '; },
    'title too long': (o) => { o.title = 'x'.repeat(201); },
    'title as a number': (o) => { o.title = 7; },
    'artist null': (o) => { o.artist = null; },
    'credit as a list': (o) => { o.credit = ['x']; },
    'ppq zero': (o) => { o.ppq = 0; },
    'ppq fractional': (o) => { o.ppq = 480.5; },
    'ppq as text': (o) => { o.ppq = '480'; },
    'ppq too large': (o) => { o.ppq = 40000; },
    'endTick negative': (o) => { o.endTick = -1; },
    'endTick fractional': (o) => { o.endTick = 4320.5; },
    'endTick before the last note ends': (o) => { o.endTick = 4000; },
    'endTick absurdly far': (o) => { o.endTick = 480 * 50001; },
    'tempo empty': (o) => { o.tempo = []; },
    'tempo not a list': (o) => { o.tempo = { 0: 116 }; },
    'tempo not from tick 0': (o) => { o.tempo = [[10, 116]]; },
    'tempo zero': (o) => { o.tempo = [[0, 0]]; },
    'tempo negative': (o) => { o.tempo = [[0, -116]]; },
    'tempo too fast': (o) => { o.tempo = [[0, 1001]]; },
    'tempo as text': (o) => { o.tempo = [[0, '116']]; },
    'tempo NaN': (o) => { o.tempo = [[0, NaN]]; },
    'tempo twice at one tick': (o) => { o.tempo = [[0, 116], [0, 100]]; },
    'tempo out of order': (o) => { o.tempo = [[0, 116], [960, 100], [480, 90]]; },
    'tempo row too short': (o) => { o.tempo = [[0]]; },
    'tempo row too long': (o) => { o.tempo = [[0, 116, 1]]; },
    'tempo row not a list': (o) => { o.tempo = [{ tick: 0, bpm: 116 }]; },
    'time signature missing': (o) => { o.timeSignatures = []; },
    'time signature with no beats': (o) => { o.timeSignatures = [[0, 0, 4]]; },
    'time signature with too many beats': (o) => { o.timeSignatures = [[0, 256, 4]]; },
    'time signature in thirds': (o) => { o.timeSignatures = [[0, 4, 3]]; },
    'time signature in 128ths': (o) => { o.timeSignatures = [[0, 4, 128]]; },
    'time signature with half a beat': (o) => { o.timeSignatures = [[0, 4.5, 4]]; },
    'time signature the ticks cannot express': (o) => { o.ppq = 100; o.timeSignatures = [[0, 4, 64]]; },
    'time signature not from tick 0': (o) => { o.timeSignatures = [[480, 4, 4]]; },
    'key as text': (o) => { o.key = 'Bb minor'; },
    'key as a list': (o) => { o.key = ['Bb', 'minor', -5]; },
    'key with an unknown tonic': (o) => { o.key.tonic = 'H'; },
    'key with a long tonic': (o) => { o.key.tonic = 'Bbb'; },
    'key with an unknown mode': (o) => { o.key.mode = 'dorian'; },
    'key with eight flats': (o) => { o.key.accidentals = -8; },
    'key with half a sharp': (o) => { o.key.accidentals = 0.5; },
    'sections not a list': (o) => { o.sections = 'Intro'; },
    'section label empty': (o) => { o.sections = [[0, '']]; },
    'section label blank': (o) => { o.sections = [[0, '  ']]; },
    'section label too long': (o) => { o.sections = [[0, 'x'.repeat(61)]]; },
    'section label not text': (o) => { o.sections = [[0, 7]]; },
    'section after the end': (o) => { o.sections = [[5000, 'Late']]; },
    'sections out of order': (o) => { o.sections = [[2400, 'B'], [0, 'A']]; },
    'two sections at one tick': (o) => { o.sections = [[0, 'A'], [0, 'B']]; },
    'section at a negative tick': (o) => { o.sections = [[-1, 'A']]; },
    'section row with three values': (o) => { o.sections = [[0, 'A', 'B']]; },
    'notes as a list': (o) => { o.notes = [...o.notes.R, ...o.notes.L]; },
    'right hand not a list': (o) => { o.notes.R = 'none'; },
    'note row too short': (o) => { o.notes.R[0] = [0, 240, 65]; },
    'note row too long': (o) => { o.notes.R[0] = [0, 240, 65, 80, 1]; },
    'note row as an object': (o) => { o.notes.R[0] = { tick: 0, dur: 240, midi: 65, vel: 80 }; },
    'note at a negative tick': (o) => { o.notes.L[0][0] = -1; },
    'note at a fractional tick': (o) => { o.notes.L[0][0] = 0.5; },
    'note tick as text': (o) => { o.notes.L[0][0] = '0'; },
    'note of no length': (o) => { o.notes.L[0][1] = 0; },
    'note of negative length': (o) => { o.notes.L[0][1] = -5; },
    'note below the piano': (o) => { o.notes.L[0][2] = 20; },
    'note above the piano': (o) => { o.notes.R[0][2] = 109; },
    'note between keys': (o) => { o.notes.R[0][2] = 65.5; },
    'note with velocity 0': (o) => { o.notes.R[0][3] = 0; },
    'note with velocity 128': (o) => { o.notes.R[0][3] = 128; },
    'note with a null velocity': (o) => { o.notes.R[0][3] = null; },
    'note past the end': (o) => { o.notes.R[o.notes.R.length - 1][1] = 5000; },
    'right hand out of order': (o) => { o.notes.R.reverse(); },
    'left hand out of pitch order': (o) => { [o.notes.L[1], o.notes.L[2]] = [o.notes.L[2], o.notes.L[1]]; },
    'the same note twice': (o) => { o.notes.R.splice(1, 0, [...o.notes.R[0]]); },
    'pedal not a list': (o) => { o.pedal = null; },
    'pedal up before down': (o) => { o.pedal = [[500, 400]]; },
    'pedal of no length': (o) => { o.pedal = [[500, 500]]; },
    'pedal spans overlapping': (o) => { o.pedal = [[0, 600], [500, 700]]; },
    'pedal spans out of order': (o) => { o.pedal = [[1000, 1100], [0, 100]]; },
    'pedal past the end': (o) => { o.pedal = [[0, 5000]]; },
    'pedal at a fractional tick': (o) => { o.pedal = [[0.5, 100]]; },
    'pedal row too long': (o) => { o.pedal = [[0, 100, 127]]; },
    'chords not a list': (o) => { o.chords = {}; },
    'chord that is not a symbol': (o) => { o.chords = [[0, 'Hm']]; },
    'chord with words in it': (o) => { o.chords = [[0, 'la la la']]; },
    'chord symbol as a number': (o) => { o.chords = [[0, 7]]; },
    'chords out of order': (o) => { o.chords = [[480, 'C'], [0, 'F']]; },
    'two chords at one tick': (o) => { o.chords = [[0, 'C'], [0, 'F']]; },
    'chord past the end': (o) => { o.chords = [[5000, 'C']]; },
    'lyrics not a list': (o) => { o.lyrics = 'la la la'; },
    'lyrics null': (o) => { o.lyrics = null; },
    'syllable without its last number': (o) => { o.lyrics = [[0, 'la']]; },
    'syllable with one number too many': (o) => { o.lyrics = [[0, 'la', 0, 0]]; },
    'syllable as an object': (o) => { o.lyrics = [{ tick: 0, text: 'la', joins: false, line: false }]; },
    'syllable that is a number': (o) => { o.lyrics = [[0, 7, 0]]; },
    'syllable that is null': (o) => { o.lyrics = [[0, null, 0]]; },
    'syllable of nothing': (o) => { o.lyrics = [[0, '', 0]]; },
    'syllable that is a blank': (o) => { o.lyrics = [[0, ' ', 0]]; },
    'syllable with a blank at its end': (o) => { o.lyrics = [[0, 'la ', 0]]; },
    'syllable with two blanks in it': (o) => { o.lyrics = [[0, 'la  la', 0]]; },
    'syllable with a line break': (o) => { o.lyrics = [[0, 'la\nla', 0]]; },
    'syllable with a control character': (o) => { o.lyrics = [[0, 'la\u0007', 0]]; },
    'syllable that turns the writing round': (o) => { o.lyrics = [[0, '\u202ela', 0]]; },
    'syllable too long': (o) => { o.lyrics = [[0, 'l'.repeat(61), 0]]; },
    'syllable with an unknown ending': (o) => { o.lyrics = [[0, 'la', 4]]; },
    'syllable with half an ending': (o) => { o.lyrics = [[0, 'la', 0.5]]; },
    'syllable with a negative ending': (o) => { o.lyrics = [[0, 'la', -1]]; },
    'syllable with a true for an ending': (o) => { o.lyrics = [[0, 'la', true]]; },
    'syllable at a negative tick': (o) => { o.lyrics = [[-1, 'la', 0]]; },
    'syllable at a fractional tick': (o) => { o.lyrics = [[0.5, 'la', 0]]; },
    'syllable after the end': (o) => { o.lyrics = [[4321, 'la', 0]]; },
    'syllables out of order': (o) => { o.lyrics = [[480, 'la', 0], [0, 'la', 0]]; },
    'two syllables at one tick': (o) => { o.lyrics = [[0, 'la', 0], [0, 'li', 0]]; },
    'more syllables than there may be': (o) => {
      o.endTick = 480 * 50;
      o.lyrics = Array.from({ length: 20001 }, (_, i) => [i, 'la', 0]);
    },
  };
  for (const [name, damage] of Object.entries(cases)) {
    const damaged = base();
    damage(damaged);
    throwsInvalid(() => decodeSong(damaged), null, name);
    throwsInvalid(() => decodeSong(JSON.parse(JSON.stringify(damaged))), null, `${name}, by way of JSON`);
  }
  assert.doesNotThrow(() => decodeSong(base()));
});

test('decodeSong says what is wrong', () => {
  const base = () => encodeSong(sampleSong());
  const message = (damage) => {
    const damaged = base();
    damage(damaged);
    try {
      decodeSong(damaged);
    } catch (error) {
      return error.message;
    }
    return 'no error';
  };
  assert.equal(message((o) => { o.notes.R[0][2] = 109; }), 'Invalid song: note 2 is not a piano key (21 to 108): 109.');
  assert.equal(message((o) => { o.tempo = [[0, 5000]]; }), 'Invalid song: a tempo of 5000 BPM is outside 1 to 1000.');
  assert.equal(message((o) => { o.pedal = [[0, 600], [500, 700]]; }), 'Invalid song: pedal span 2 overlaps the one before it.');
  assert.equal(message((o) => { o.chords = [[0, 'Hm']]; }), 'Invalid song: "Hm" is not a chord symbol.');
  assert.equal(
    message((o) => {
      o.endTick = 480 * 50001;
    }),
    'Invalid song: it is 50001 beats long, and the longest song this app handles is 50000 beats.',
  );
  assert.equal(message((o) => { o.notes.R[1] = [720, 239]; }), 'Invalid song: entry 2 of "notes.R" must be a list of 4 numbers.');
  assert.equal(message((o) => { o.tempo = [[0, '116']]; }), 'Invalid song: entry 1 of "tempo" must be a list of 2 numbers.');
  assert.equal(message((o) => { o.sections = [[0, 7]]; }), 'Invalid song: entry 1 of "sections" must be a tick and a text.');
  assert.equal(message((o) => { o.lyrics = [[0, 'la']]; }), 'Invalid song: entry 1 of "lyrics" must be a tick, a text and a number.');
  assert.equal(message((o) => { o.lyrics[1][2] = 5; }), 'Invalid song: entry 2 of "lyrics" must end in 0, 1, 2 or 3, not 5.');
  assert.equal(message((o) => { o.lyrics[1][0] = 480; }), 'Invalid song: "lyrics" must be sorted by tick, one entry per tick.');
  // What a syllable says is nobody's business but the singer's: it is not in the message.
  assert.equal(
    message((o) => { o.lyrics[1][1] = 'ble '; }),
    'Invalid song: syllable 2 must be text of 1 to 60 characters, without blanks at its ends or two together, line breaks or characters '
      + 'nobody sees.',
  );
  assert.equal(message((o) => { o.lyrics[4][0] = 4321; }), 'Invalid song: syllable 5 comes after the end of the song.');
  assert.equal(
    message((o) => { o.timeSignatures = [[0, 4, 3]]; }),
    'Invalid song: the lower number of a time signature must be 1, 2, 4, 8, 16, 32 or 64, not 3.',
  );
  assert.equal(
    message((o) => { o.ppq = 100; o.timeSignatures = [[0, 4, 64]]; }),
    'Invalid song: a time signature over 64 does not fit 100 ticks per quarter note.',
  );
});

test('an error message shows only the start of a text it objects to, and never fails on an odd value', () => {
  const refusal = (action) => {
    try {
      action();
    } catch (error) {
      return error.message;
    }
    return 'no error';
  };
  const file = (change) => {
    const encoded = encodeSong(sampleSong());
    change(encoded);
    return encoded;
  };
  const words = 'la '.repeat(2000);
  assert.equal(
    refusal(() => decodeSong(file((o) => {
      o.chords = [[0, words]];
    }))),
    'Invalid song: "la la la la la la la..." is not a chord symbol.',
  );
  assert.equal(
    refusal(() => decodeSong(file((o) => { o.version = words; }))),
    'Invalid song: this app reads version 1 of the format, not "la la la la la la la...".',
  );
  assert.equal(
    refusal(() => decodeSong(file((o) => {
      o[words] = 1;
    }))),
    'Invalid song: the song has an unknown field "la la la la la la la...".',
  );
  assert.equal(
    refusal(() => decodeSong(file((o) => { o.version = { toString: 5 }; }))),
    'Invalid song: this app reads version 1 of the format, not an object.',
  );
  assert.equal(
    refusal(() => decodeSong(file((o) => {
      o.version = [1];
    }))),
    'Invalid song: this app reads version 1 of the format, not a list.',
  );
  // A song put together in code can hold anything at all.
  const odd = { toString: 5, valueOf: 5 };
  assert.equal(
    refusal(() => encodeSong({ ...sampleSong(), tempo: [{ tick: 0, bpm: odd }] })),
    'Invalid song: a tempo of an object BPM is outside 1 to 1000.',
  );
  assert.equal(
    refusal(() => encodeSong({ ...sampleSong(), tempo: [{ tick: 0, bpm: 10n }] })),
    'Invalid song: a tempo of a bigint BPM is outside 1 to 1000.',
  );
  assert.equal(
    refusal(() => encodeSong({ ...sampleSong(), notes: [{ tick: 0, dur: 1, midi: words, hand: 'R', vel: 80 }] })),
    'Invalid song: note 1 is not a piano key (21 to 108): "la la la la la la la...".',
  );
  assert.equal(
    refusal(() => encodeSong({ ...sampleSong(), chords: [{ tick: 0, symbol: odd }] })), 'Invalid song: an object is not a chord symbol.',
  );
  assert.equal(
    refusal(() => encodeSong({ ...sampleSong(), timeSignatures: [{ tick: 0, num: undefined, den: 4 }] })),
    'Invalid song: a time signature cannot have undefined beats in a bar.',
  );
  // A list with a hole in it is a list with an entry missing.
  const holed = [{ down: 0, up: 10 }];
  holed[2] = { down: 20, up: 30 };
  assert.equal(refusal(() => encodeSong({ ...sampleSong(), pedal: holed })), 'Invalid song: pedal span 2 must go down before it comes up.');
  const { lyrics } = sampleSong();
  delete lyrics[2];
  assert.equal(
    refusal(() => encodeSong({ ...sampleSong(), lyrics })), 'Invalid song: entry 3 of "lyrics" needs a whole, non-negative tick.',
  );
  const unsaid = sampleSong().lyrics.map(({ joins, ...rest }) => rest);
  assert.equal(
    refusal(() => encodeSong({ ...sampleSong(), lyrics: unsaid })),
    'Invalid song: syllable 1 needs "joins" and "line", each true or false.',
  );
  const rows = [[0, 120]];
  rows[2] = [480, 100];
  assert.equal(
    refusal(() => decodeSong(file((o) => {
      o.tempo = rows;
    }))),
    'Invalid song: entry 2 of "tempo" must be a list of 2 numbers.',
  );
});

// Values a damaged file or a careless caller could put anywhere. Made afresh for every use,
// because the damage that follows may change them.
const junk = () => [
  null, undefined, true, false, 0, -1, 1, 1.5, 480, 1e300, -1e300, NaN, Infinity, 2 ** 53, '', 'x', 'C', 'N.C.', 'R', '__proto__',
  'x'.repeat(5000), [], [[]], [0], [0, 0], [0, 0, 0, 0], [null], new Array(3), {}, { tick: 0 }, { toString: 5 },
  { valueOf: 5, toString: 5 }, { length: 2 }, { tonic: 'C', mode: 'major', accidentals: 0 }, 10n, Symbol('x'), () => 0, new Map(),
  new Date(0),
];

// Damages one place somewhere inside a nested value, in place.
function damage(root, random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  let container = root;
  for (;;) {
    const keys = Object.keys(container);
    if (keys.length === 0) break;
    const inner = container[pick(keys)];
    if (inner === null || typeof inner !== 'object' || random() < 0.3) break;
    container = inner;
  }
  const keys = Object.keys(container);
  const key = keys.length ? pick(keys) : 'extra';
  const isList = Array.isArray(container);
  // A name that may not be there yet; in a list, index 7 usually leaves holes before it.
  const otherName = pick(isList ? ['extra', '0', '7'] : ['extra', 'constructor', 'toString', '0']);
  const action = random();
  if (action < 0.55) container[key] = pick(junk());
  else if (action < 0.65) delete container[key]; // in a list this leaves a hole
  else if (action < 0.75) container[otherName] = pick(junk());
  else if (!isList) container[key] = pick(junk());
  else if (action < 0.82) container.splice(Number(key), 1);
  else if (action < 0.89) container.splice(Number(key), 0, container[key]);
  else if (action < 0.95) container.reverse();
  else container.length = Math.floor(random() * (container.length + 3));
}

// Runs `action` on damaged input: it has to give a result or refuse with the one kind of error
// the song functions promise, and say why in a message that does not grow with the input.
function resultOrRefusal(action, label) {
  try {
    return action();
  } catch (error) {
    const kind = error instanceof Error ? `${error.constructor.name}: ${error.message.slice(0, 200)}` : `a thrown ${typeof error}`;
    assert.ok(error instanceof Error && error.constructor === Error && error.message.startsWith('Invalid song: '), `${label}: ${kind}`);
    assert.ok(error.message.length <= 200, `${label}: a message of ${error.message.length} characters`);
    return null;
  }
}

test('decodeSong survives random damage to a song file: a valid song or a plain refusal', () => {
  const random = rng(20260607);
  let decoded = 0;
  for (let i = 0; i < 6000; i++) {
    const file = encodeSong(sampleSong());
    for (let n = 1 + Math.floor(random() * 3); n > 0; n--) damage(file, random);
    const song = resultOrRefusal(() => decodeSong(file), `damaged file ${i}`);
    if (!song) continue;
    decoded++;
    // Whatever is let through is a song the rest of the app can rely on.
    assert.deepEqual(decodeSong(encodeSong(song)), song, `damaged file ${i}`);
    assert.doesNotThrow(() => labelChords(song), `damaged file ${i}`);
  }
  assert.ok(decoded > 50 && decoded < 3000, `${decoded} of 6000 damaged files still decode`);
});

test('encodeSong survives random damage to a song: an encoded song or a plain refusal', () => {
  const random = rng(20260608);
  for (let i = 0; i < 4000; i++) {
    const song = sampleSong();
    for (let n = 1 + Math.floor(random() * 3); n > 0; n--) damage(song, random);
    const encoded = resultOrRefusal(() => encodeSong(song), `damaged song ${i}`);
    if (encoded) assert.doesNotThrow(() => decodeSong(JSON.parse(JSON.stringify(encoded))), `damaged song ${i}`);
  }
  for (const value of junk()) resultOrRefusal(() => encodeSong(value), 'not a song at all');
  for (const value of junk()) resultOrRefusal(() => decodeSong(value), 'not a song file at all');
});

// ------------------------------------------------- the committed song

// The tests below compare text out of the committed file and out of the MIDI file without
// quoting it when it differs: if words of the song ever got into either place, a failing test
// must not carry them into the test output as well. Numbers and chord symbols are shown.
const sameText = (actual, expected, what) =>
  assert.ok(isDeepStrictEqual(actual, expected), `${what}: not as expected (what was found is not shown)`);

// The committed song, decoded. Why a broken file does not decode is not passed on either, since
// the reason may quote the file; decodeSong gives it to whoever runs it by hand.
function committedSong() {
  let song = null;
  try {
    song = decodeSong(JSON.parse(songText));
  } catch {
    // Reported just below, without the reason.
  }
  assert.ok(song, 'piano/songs/where-is-my-husband.json is not a valid song file');
  return song;
}

test('the committed song decodes and has the measured shape', () => {
  const song = committedSong();
  sameText(
    [song.id, song.title, song.artist, song.credit],
    ['where-is-my-husband', SONG_OPTIONS.title, SONG_OPTIONS.artist, SONG_OPTIONS.credit],
    'id, title, artist and credit',
  );
  assert.ok(SONG_PATH.pathname.endsWith(`/songs/${song.id}.json`), 'the file is named after the id of the song, as the tool names it');
  assert.equal(song.ppq, 480);
  assert.deepEqual(song.tempo, [{ tick: 0, bpm: 116 }]);
  assert.deepEqual(song.timeSignatures, [{ tick: 0, num: 1, den: 4 }, { tick: 480, num: 4, den: 4 }]);
  assert.deepEqual(song.key, { tonic: 'Bb', mode: 'minor', accidentals: -5 });
  assert.equal(song.notes.filter((note) => note.hand === 'R').length, 1087, 'right-hand notes');
  assert.equal(song.notes.filter((note) => note.hand === 'L').length, 632, 'left-hand notes');
  assert.equal(song.notes.length, 1719);
  assert.equal(song.endTick, 176400);
  assert.equal(song.pedal.length, 36);
  assert.equal(songBars(song).length, 93, 'a pickup bar and 92 bars');
  const lowest = Math.min(...song.notes.map((note) => note.midi));
  const highest = Math.max(...song.notes.map((note) => note.midi));
  assert.deepEqual([lowest, highest], [27, 89], 'E flat 1 to F6');
});

test('the committed song has its ten sections', () => {
  const song = committedSong();
  assert.equal(song.sections.length, 10);
  sameText(
    song.sections.map((section) => section.label),
    ['Chorus', 'Verse 1', 'Pre-Chorus', 'Chorus', 'Verse 2', 'Pre-Chorus', 'Chorus', 'Bridge', 'Pre-Chorus', 'Chorus'],
    'section labels',
  );
  assert.deepEqual(song.sections.map((section) => section.tick), [0, 17760, 33120, 48480, 65760, 81120, 96480, 113760, 138720, 142560]);
  // Every section starts on a bar line.
  for (const { tick } of song.sections) assert.ok(tick === 0 || (tick - 480) % 1920 === 0);
});

test('the committed chord labels are what labelChords makes of the notes, and read as the song does', () => {
  const song = committedSong();
  assert.deepEqual(labelChords(song), song.chords);
  const bar = (number) => 480 + (number - 1) * 1920;
  const at = (tick) => song.chords[countWhile(song.chords, (chord) => chord.tick <= tick) - 1].symbol;
  // The opening: a pickup on F, then B flat minor, D flat, E flat, and E flat going to F on the last beat.
  assert.deepEqual(song.chords.slice(0, 5), [
    { tick: 0, symbol: 'F' },
    { tick: bar(1), symbol: 'Bbm' },
    { tick: bar(2), symbol: 'Db' },
    { tick: bar(3), symbol: 'Eb' },
    { tick: bar(4) + 3 * 480, symbol: 'F' },
  ]);
  // The rising bass line of the pre-chorus, a chord to a bar.
  assert.deepEqual(
    [18, 19, 20, 21, 22, 23, 24, 25].map((number) => at(bar(number))), ['Bbm', 'Cdim', 'Db', 'Eb', 'Ebm', 'Fm', 'Gb', 'F/A'],
  );
  // The bars in which the right hand plays alone.
  for (const number of [34, 59, 83]) assert.equal(at(bar(number)), 'N.C.', `bar ${number}`);
  // Bar 78: under E flat the bass walks down to the root, G, F, E flat. The F is a passing note.
  assert.deepEqual([at(bar(77)), at(bar(78) + 2 * 480), at(bar(79) - 1)], ['Eb', 'Eb', 'Eb']);
  // The end: a walk up in bare octaves from E flat through E natural to F, over which B flat
  // minor arrives. The E is struck half-way through the second beat of bar 91, and E flat ends
  // on that beat.
  assert.deepEqual(song.chords.slice(-4), [
    { tick: bar(90), symbol: 'Eb' },
    { tick: bar(91) + 480, symbol: 'N.C.' },
    { tick: bar(91) + 3 * 480, symbol: 'Bbm/F' },
    { tick: bar(92) + 2 * 480, symbol: 'Bbm' },
  ]);
  assert.equal(song.chords.length, 79);
  song.chords.forEach(({ tick, symbol }, i) => {
    assert.ok(tick % 480 === 0, 'every label is on a beat');
    assert.ok(symbol === 'N.C.' || /^[A-G]b?(m|dim)?(\/[A-G]b?)?$/.test(symbol), `plain symbols in a flat key: ${symbol}`);
    if (i > 0) assert.notEqual(symbol, song.chords[i - 1].symbol);
  });
});

test('the committed song holds no text but its names, labels and chord symbols (lyrics guard)', () => {
  let raw = null;
  try {
    raw = JSON.parse(songText);
  } catch {
    // A syntax error quotes the text around it; the assertion below does not.
  }
  assert.ok(raw, 'piano/songs/where-is-my-husband.json is not JSON');
  const strings = [];
  const fields = new Set();
  const walk = (value) => {
    if (typeof value === 'string') strings.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === 'object') {
      for (const [field, inner] of Object.entries(value)) {
        fields.add(field);
        walk(inner);
      }
    }
  };
  walk(raw);
  const knownFields = [
    'L', 'R', 'accidentals', 'artist', 'chords', 'credit', 'endTick', 'format', 'id', 'key', 'mode', 'notes', 'pedal', 'ppq', 'sections',
    'tempo', 'timeSignatures', 'title', 'tonic', 'version',
  ];
  sameText([...fields].sort(), knownFields, 'the names of the fields');

  const sectionLabels = raw.sections.map(([, label]) => label);
  const chordSymbols = raw.chords.map(([, symbol]) => symbol);
  const named = [raw.format, raw.id, raw.title, raw.artist, raw.credit, raw.key.tonic, raw.key.mode];
  assert.equal(strings.length, named.length + sectionLabels.length + chordSymbols.length, 'no string anywhere else in the file');
  const { title, artist, credit } = SONG_OPTIONS;
  const expectedNamed = ['piano-follow-song', 'where-is-my-husband', title, artist, credit, 'Bb', 'minor'];
  sameText(named, expectedNamed, 'format, id, title, artist, credit and key');
  const knownLabels = new Set(['Chorus', 'Verse 1', 'Verse 2', 'Pre-Chorus', 'Bridge']);
  assert.equal(sectionLabels.filter((label) => !knownLabels.has(label)).length, 0, 'section labels other than the known ones');
  const isSymbol = (symbol) => typeof symbol === 'string' && symbol.length <= 8 && parseChord(symbol) !== null && !/\s/.test(symbol);
  assert.equal(chordSymbols.filter((symbol) => !isSymbol(symbol)).length, 0, 'chord symbols that are not chord symbols');

  // And in the text of the file itself: outside its string literals there is not one letter.
  const outsideStrings = songText.replace(/"(?:[^"\\]|\\.)*"/g, '');
  assert.ok(/^[\s\d[\]{},:.-]*$/.test(outsideStrings), 'something other than numbers and punctuation outside the strings of the file');
  assert.ok(!/[\u0080-\uffff]/.test(songText), 'plain ASCII');
});

test('the committed song file is laid out the way the tool writes it', () => {
  const song = committedSong();
  assert.ok(
    formatSongFile(song) === songText, 'formatSongFile(decoded file) differs from the file: it was edited by hand or the tool has changed',
  );
  const lines = songText.split('\n');
  assert.ok(songText.endsWith('}\n'));
  assert.ok(lines.length > 200 && lines.length < 600, `${lines.length} lines: a bar to a line`);
  assert.ok(Math.max(...lines.map((line) => line.length)) < 1000, 'no giant line');
});

test('formatSongFile writes any song as JSON that decodes to the same song but for its words, a bar to a line', () => {
  const song = sampleSong();
  const text = formatSongFile(song);
  assert.deepEqual(decodeSong(JSON.parse(text)), { ...song, lyrics: [] });
  assert.equal(formatSongFile(song), text, 'the same song gives the same text');
  assert.equal(text, `{
  "format": "piano-follow-song",
  "version": 1,
  "id": "sample-song",
  "title": "Sample \\"Song\\"",
  "artist": "Somebody",
  "credit": "Written by hand",
  "ppq": 480,
  "tempo": [
    [0, 116],
    [2400, 98.5]
  ],
  "timeSignatures": [
    [0, 1, 4],
    [480, 4, 4]
  ],
  "key": { "tonic": "Bb", "mode": "minor", "accidentals": -5 },
  "sections": [
    [0, "Intro"],
    [2400, "Verse 1"]
  ],
  "pedal": [
    [482, 2401],
    [2402, 4320]
  ],
  "chords": [
    [0, "F"],
    [480, "Bbm"],
    [2400, "Db"]
  ],
  "notes": {
    "R": [
      [0, 240, 65, 80], [0, 240, 69, 80], [0, 240, 72, 80],
      [480, 239, 70, 80], [720, 239, 73, 80], [960, 959, 77, 80],
      [2400, 479, 77, 115], [2880, 1439, 80, 80]
    ],
    "L": [
      [0, 240, 53, 80],
      [480, 1919, 46, 80], [480, 1919, 49, 80], [480, 1919, 53, 80],
      [2400, 1919, 49, 80], [2400, 1919, 53, 80], [2400, 1919, 56, 80]
    ]
  },
  "endTick": 4320
}
`);
  const empty = makeSong([], { endTick: 0, sections: [] });
  assert.deepEqual(decodeSong(JSON.parse(formatSongFile(empty))), empty);
  const emptyLists = '  "key": null,\n  "sections": [],\n  "pedal": [],\n  "chords": [],\n  "notes": {\n    "R": [],\n    "L": []\n  },\n';
  assert.ok(formatSongFile(empty).includes(emptyLists), 'empty lists are written as []');
});

test('the tool leaves the words of a MIDI file out of the song file, and says so', () => {
  const folder = mkdtempSync(join(tmpdir(), 'piano-song-'));
  const [from, to] = ['tiny.mid', 'tiny.json'].map((name) => join(folder, name));
  const build = (texts) => {
    writeFileSync(from, sungBytes(texts));
    return execFileSync(process.execPath, [fileURLToPath(TOOL_PATH), from, '--out', to], { encoding: 'utf8' });
  };
  try {
    assert.match(build(['Hum', 'ble ', 'bees ', 'rise ']), /The words in the MIDI file \(4 syllables\) are left out\./);
    const written = readFileSync(to, 'utf8');
    assert.ok(!/bees|lyrics/.test(written), 'no word of them, and no list for them');
    assert.doesNotMatch(build(['', '', '', '']), /words/);
    assert.equal(readFileSync(to, 'utf8'), written, 'the file is the one the notes alone make');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the original MIDI file reads as measured', { skip: withoutMidi }, () => {
  const parsed = parseMidi(midiBytes);
  assert.equal(parsed.format, 1);
  assert.equal(parsed.ppq, 480);
  assert.equal(parsed.endTick, 176400);
  assert.deepEqual(parsed.tempo, [{ tick: 0, bpm: 116 }]);
  assert.deepEqual(parsed.timeSignatures, [{ tick: 0, num: 1, den: 4 }, { tick: 480, num: 4, den: 4 }]);
  assert.deepEqual(parsed.keySignatures, [{ tick: 0, accidentals: -5, minor: false }]);
  assert.deepEqual(parsed.tracks.map((track) => [track.notes.length, track.pedal.length]), [[1087, 0], [632, 36]]);
  sameText(parsed.tracks.map((track) => track.name), ['Piano', 'Piano'], 'track names');
  sameText(
    parsed.markers.map((marker) => marker.text),
    ['CHORUS', 'VERSE 1', 'PRE-CHORUS', 'CHORUS', 'VERSE 2', 'PRE-CHORUS', 'CHORUS', 'BRIDGE', 'PRE-CHORUS', 'CHORUS'],
    'markers',
  );
  assert.deepEqual(parsed.markers.map((marker) => marker.tick), [0, 17760, 33120, 48480, 65760, 81120, 96480, 113760, 138720, 142560]);
  // The words are where they belong and nowhere else: apart from them nothing but numbers, the track names and the markers comes out of
  // the parser.
  assert.deepEqual(parsed.tracks.map((track) => [track.lyrics.length, track.texts.length]), [[771, 0], [771, 0]]);
  const bare = { ...parsed, tracks: parsed.tracks.map((track) => ({ ...track, lyrics: [], texts: [] })) };
  const strings = JSON.stringify(bare).match(/"(?:[^"\\]|\\.)*"/g);
  const expected = new Set(['"Piano"', '"CHORUS"', '"VERSE 1"', '"VERSE 2"', '"PRE-CHORUS"', '"BRIDGE"']);
  const fieldNames = [
    'format', 'ppq', 'tracks', 'index', 'name', 'channels', 'isPercussion', 'notes', 'tick', 'dur', 'midi', 'vel', 'channel', 'pedal',
    'down', 'up', 'lyrics', 'texts', 'tempo', 'bpm', 'timeSignatures', 'num', 'den', 'keySignatures', 'accidentals', 'minor', 'markers',
    'text', 'endTick',
  ];
  for (const field of fieldNames) expected.add(JSON.stringify(field));
  assert.equal(strings.filter((string) => !expected.has(string)).length, 0, 'strings other than names and markers');
});

test('the committed song is what the tool makes of the original MIDI file with the recorded options', { skip: withoutMidi }, () => {
  const rebuilt = buildSongFile(midiBytes, SONG_OPTIONS);
  const lines = rebuilt.split('\n');
  const committed = songText.split('\n');
  const firstDifference = lines.findIndex((line, i) => line !== committed[i]);
  // No diff is printed: see the lyrics guard above.
  assert.ok(
    rebuilt === songText,
    `the tool no longer produces the committed file (first difference at line ${firstDifference + 1}). Make the song again `
      + `(${SONG_COMMAND}), review the change, and record the checksum of the new file as SONG_SHA256`,
  );
});

// The two tests above cannot run without the MIDI file. These two can.
test('the committed song file is the one that was checked against the MIDI file', () => {
  const found = createHash('sha256').update(readFileSync(SONG_PATH)).digest('hex');
  assert.ok(
    found === SONG_SHA256,
    `piano/songs/where-is-my-husband.json is not the file whose checksum is recorded: its SHA-256 is ${found}. If it was not meant `
      + `to change, restore it. If the song was made again on purpose (${SONG_COMMAND}), run these tests on a machine that has the `
      + 'MIDI file and, when they pass, record this checksum as SONG_SHA256',
  );
});

test('the tool records the command the committed song is made with', () => {
  // The header of the tool as one would type it: a command over two lines of comment made one.
  const typed = readFileSync(TOOL_PATH, 'utf8').replace(/ \\\n\/\/ +/g, ' ');
  assert.ok(typed.includes(SONG_COMMAND), `the header of piano/tools/build-song.mjs does not give the command ${SONG_COMMAND}`);
});

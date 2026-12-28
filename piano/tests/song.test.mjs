// Unit tests for the song model, chord labelling, the song file format and a whole song.
// Run with: node --test piano/tests/song.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildChart } from '../chart.js';
import { parseMidi } from '../midifile.js';
import { countUpTo, countWhile, decodeSong, encodeSong, labelChords, songBars, songFromMidi, soundEnds, struckTogether } from '../song.js';
import { parseChord, transposeKey } from '../theory.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

const BEAT = 480;
const BAR = 4 * BEAT;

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
// Strikes one after another, `step` ticks apart and `dur` ticks long: each a key, a list of keys or null for a rest.
const strikes = (tick, step, dur, list, hand = 'L') => (
  list.flatMap((keys, i) => (keys === null ? [] : chord(tick + i * step, dur, [keys].flat(), hand)))
);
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
      ...chord(0, 240, [48], 'L'),
      ...chord(0, 240, [60, 64, 67], 'R'),
      ...chord(480, 1919, [41, 45, 48], 'L'),
      [480, 239, 69, 'R'],
      [720, 239, 67, 'R'],
      [960, 959, 65, 'R'],
      ...chord(2400, 1919, [46, 50, 53], 'L'),
      [2400, 479, 74, 'R', 115],
      [2880, 1439, 70, 'R'],
    ],
    {
      id: 'sample-song',
      title: 'Sample "Song"',
      artist: 'Somebody',
      credit: 'Written by hand',
      tempo: [{ tick: 0, bpm: 116 }, { tick: 2400, bpm: 98.5 }],
      timeSignatures: [{ tick: 0, num: 1, den: 4 }, { tick: 480, num: 4, den: 4 }],
      key: { tonic: 'F', mode: 'major', accidentals: -1 },
      sections: [{ label: 'Intro', tick: 0 }, { label: 'Verse 1', tick: 2400 }],
      pedal: [{ down: 482, up: 2401 }, { down: 2402, up: 4320 }],
      chords: [{ tick: 0, symbol: 'C' }, { tick: 480, symbol: 'F' }, { tick: 2400, symbol: 'Bb' }],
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
    chords: [{ tick: 0, symbol: 'C' }],
    lyrics: [],
    endTick: 2000,
  });
});

test('names and ids have sensible defaults', () => {
  const parsed = parsedFile({ tracks: [{ notes: [[0, 480, 60]] }] });
  const plain = songFromMidi(parsed);
  assert.deepEqual([plain.id, plain.title, plain.artist, plain.credit], ['untitled', 'Untitled', '', '']);
  assert.equal(songFromMidi(parsed, { title: '  HARK, HARK! THE DOGS DO BARK!  ' }).id, 'hark-hark-the-dogs-do-bark');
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

test('what nobody sees is not in the name of a section, and names none', () => {
  const tracks = [{ notes: [[0, 480, 72], [8 * BAR, 480, 72]] }, { notes: [[0, 480, 48]] }];
  const markers = [
    { tick: 0, text: '\u202eVER\u200bSE 1' }, // written from right to left it would turn round what stands beside it on the page
    { tick: 2 * BAR, text: 'CHORUS\0' },
    { tick: 2 * BAR, text: '\u202e\ufeff' }, // two at one tick: the later one is none
    { tick: 4 * BAR, text: '\u200b' },
  ];
  const { sections } = songFromMidi(parsedFile({ tracks, markers }));
  assert.deepEqual(sections, [{ label: 'Verse 1', tick: 0 }, { label: 'Chorus', tick: 2 * BAR }]);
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

test('a short last chord that is struck a little before its bar has it in the name of the last part, as in the chart', () => {
  const lastBars = (song) => {
    const { bars, steps } = buildChart(song);
    return [song.sections[1].label, bars[bars.length - 1].number, steps[steps.length - 1].bar];
  };
  // Eighths that are never quite on the beat, and after bar 16 a chord that is let go soon, struck so many ms early at the tempo of the
  // second half, or at one that begins with it.
  const played = (early, bpm, isNew) => {
    const ticks = (ms) => Math.round((ms / 60000) * bpm * BEAT);
    const tune = Array.from({ length: 16 * 8 }, (_, i) => [Math.max(0, (i * BEAT) / 2 + ticks(((7 * i) % 31) - 15)), 200, 60 + (i % 5)]);
    const chord = [48, 64, 67].map((midi) => [16 * BAR - ticks(early), ticks(early) + 20, midi]);
    const tempo = [{ tick: 0, bpm: 120 }, { tick: isNew ? chord[0][0] : 8 * BAR, bpm }];
    return songFromMidi(parsedFile({ tracks: [{ notes: [...tune, ...chord] }], tempo, endTick: 17 * BAR }));
  };
  // A tenth of a beat and 20 ms are 120, 80, 60 and 48 ms at these tempos.
  for (const [bpm, most] of [[60, 120], [100, 80], [150, 60], [214, 48]]) {
    for (const isNew of [false, true]) {
      const at = `at ${bpm} BPM${isNew ? ', from the chord on' : ''}`;
      for (const early of [0, 5, 20, 40, most - 3]) {
        assert.deepEqual(lastBars(played(early, bpm, isNew)), ['Bars 9\u201317', 17, 17], `${early} ms early ${at}`);
      }
      assert.deepEqual(lastBars(played(most + 3, bpm, isNew)), ['Bars 9\u201316', 16, 16], `${most + 3} ms early ${at}`);
    }
  }
  // The last of some short values up to the line comes as near to it, and is no first beat: it is let go at the line, or a tick or a fifth
  // of its length later, also where the other hand holds a chord on over it for some ticks.
  const beats = Array.from({ length: 16 * 4 }, (_, i) => [i * BEAT, BEAT, 60]);
  for (const parts of [6, 8, 12, 16, 24]) {
    const value = BEAT / parts;
    const run = Array.from({ length: parts - 1 }, (_, i) => [16 * BAR - BEAT + i * value, value, 72 + (i % 5)]);
    for (const bpm of [60, 120, 240]) {
      for (const [tail, over] of [[0, 0], [0, 1], [0, 10], [0, 100], [1, 0], [1, 1], [value / 5, 0], [value / 5, 100]]) {
        const upper = [...beats, ...run, [16 * BAR - value, value + tail, 77]];
        const tracks = [{ notes: upper }, { notes: [48, 52].map((midi) => [15 * BAR, BAR + over, midi]) }];
        const song = songFromMidi(parsedFile({ tracks, tempo: [{ tick: 0, bpm }] }));
        const at = `${parts} in the last beat at ${bpm} BPM, the last ${tail} and a chord ${over} ticks over`;
        assert.deepEqual(lastBars(song), ['Bars 9\u201316', 16, 16], at);
      }
    }
  }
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
    const tracks = [{ notes }, { notes: [[tick - BEAT, BEAT, bass]] }];
    return songFromMidi(parsedFile({ tracks, keySignatures: [{ tick: 0, accidentals: 1, minor: false }] })).key;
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
    ...chord(0, BAR, [46, 50, 53, 57]), // Bbmaj7
    ...chord(BAR, BAR, [43, 46, 50, 53]), // Gm7
    ...chord(2 * BAR, BAR, [41, 45, 48, 51]), // F7
    ...chord(3 * BAR, BAR, [43, 46, 50]), // G minor
    ...chord(4 * BAR, BEAT, [33]), // A in the bass, then A diminished above it
    ...chord(4 * BAR + BEAT, 3 * BEAT, [45, 48, 51]),
  ], { key: { tonic: 'G', mode: 'minor', accidentals: -2 } });
  assert.equal(labels(song), `0:Bbmaj7 ${BAR}:Gm7 ${2 * BAR}:F7 ${3 * BAR}:Gm ${4 * BAR}:Adim`);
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

test('a short note that is come to and left by step only passes, and any other says what it is', () => {
  // The left hand holds C and G in C major. The E flat that makes C minor of them is only in short notes of the right hand.
  const over = (tune, step, more = {}) => labels(makeSong([...chord(0, BAR, [36, 43]), ...strikes(BEAT, step, step, tune, 'R')], {
    key: { tonic: 'C', mode: 'major', accidentals: 0 }, ...more,
  }));
  assert.equal(over([74, 75, 77], 120), '0:C', 'D, E flat, F in 16th notes');
  assert.equal(over([75, 74, 75, 74, 75], 120), '0:Cm', 'E flat first and last, with D between');
  assert.equal(over([75], 120), '0:Cm', 'E flat alone');
  assert.equal(over([79, 75, 74, 72], 120), '0:Cm', 'come to by a leap');
  assert.equal(over([74, 75, 79], 120), '0:Cm', 'left by a leap');
  assert.equal(over([74, 75, 77], 240), '0:Cm', 'in eighth notes, half a beat each');
  assert.equal(over([74, 75, 77], 240, { timeSignatures: [{ tick: 0, num: 2, den: 2 }] }), '0:C', 'where the beat is a half note');
  assert.equal(over([74, 75, 77], 120, { timeSignatures: [{ tick: 0, num: 8, den: 8 }] }), '0:Cm', 'where the beat is an eighth note');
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

test('the root takes the slash away down in the bass, and not up in the chord', () => {
  // E and C major above it, and a bar later nothing but the chord.
  const above = strikes(BEAT, BEAT, 240, [[55, 60, 64], [55, 60, 64], [55, 60, 64]]);
  const then = (keys) => labels(makeSong([[0, BEAT, 40, 'L'], ...above, ...strikes(BAR, BEAT, 240, [keys, keys, keys, keys])]));
  assert.equal(then([60, 64, 67]), '0:C/E', 'on the C in the middle of the keyboard');
  assert.equal(then([48, 52, 55]), `0:C/E ${BAR}:C`, 'an octave lower');
});

test('the bottom note of a chord is not a slash bass, nor is a note that the chord follows within the beat', () => {
  const inversion = makeSong([...chord(0, BAR, [52, 55, 60])]); // E G C struck together
  assert.equal(labels(inversion), '0:C');
  const under = (bass, from) => labels(makeSong([...bass, ...chord(from, BAR - from, [55, 60, 64])]));
  assert.equal(under([[0, 240, 40, 'L']], 240), '0:C', 'E, and the chord half a beat later');
  assert.equal(under([[0, BEAT, 40, 'L']], BEAT), '0:C/E', 'a beat later');
  assert.equal(under([[0, 120, 40, 'L']], BEAT), '0:C/E', 'let go at once it is the bass all the same, until the chord comes');
  assert.equal(under([[0, BEAT, 28, 'L'], [0, BEAT, 40, 'L']], BEAT), '0:C/E', 'octaves in the bass are a bass note');
});

test('under a chord that goes on, a bass that moves by step or is held is written after a slash', () => {
  // A bass note at the start of every bar, for a quarter note, and three chords of the right hand after it.
  const [c, am, f] = [[60, 64, 67], [60, 64, 69], [60, 65, 69]];
  const over = (basses, chords, bass = BEAT) => labels(makeSong(basses.flatMap((low, i) => [
    [i * BAR, bass, low, 'L'], ...strikes(i * BAR + BEAT, BEAT, 240, [chords[i], chords[i], chords[i]], 'R'),
  ])));
  assert.equal(over([48, 47, 45], [c, c, am]), `0:C ${BAR}:C/B ${2 * BAR}:Am`, 'down by step from C to A');
  assert.equal(over([48, 52, 53], [c, c, f]), `0:C ${BAR}:C/E ${2 * BAR}:F`, 'E leads up to F');
  assert.equal(over([48, 48, 52, 52, 53], [c, c, c, c, f]), `0:C ${2 * BAR}:C/E ${4 * BAR}:F`, 'and so it does when it is struck twice');
  assert.equal(over([48, 52, 48], [c, c, c]), '0:C', 'E on the way to and fro');
  assert.equal(over([48, 52, 48], [c, c, c], BAR), `0:C ${BAR}:C/E ${2 * BAR}:C`, 'E held for the bar');
  assert.equal(over([48, 50, 48], [c, c, c], BAR), `0:C ${BAR}:C/D ${2 * BAR}:C`, 'D held for the bar');
  // B flat and A lead to D under D minor: a bass that is neither in the chord nor on the way down from its root.
  const leading = makeSong([
    ...chord(0, BAR, [50, 53, 57]),
    [BAR, BEAT, 46, 'L'], [BAR + BEAT, BEAT, 45, 'L'], [BAR + 2 * BEAT, 2 * BEAT, 50, 'L'],
    [BAR, BEAT, 74, 'R'], [BAR + BEAT, 240, 77, 'R'], [BAR + BEAT + 240, 240, 76, 'R'], [BAR + 2 * BEAT, 2 * BEAT, 74, 'R'],
  ]);
  assert.equal(labels(leading), '0:Dm');
  // Down in octaves under a tune of long notes: C, then B in the middle of the bar, then A, over which D minor arrives before its own
  // root does.
  const down = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...chord(BAR, 1199, [36, 48]),
    [BAR, 1199, 67, 'R'],
    ...chord(BAR + 1200, 719, [35, 47]),
    [BAR + 1200, 719, 65, 'R'],
    ...chord(2 * BAR, 479, [33, 45]),
    ...chord(2 * BAR + 480, 479, [33, 45]),
    [2 * BAR, 959, 62, 'R'],
    ...chord(2 * BAR + 960, 959, [38, 50]),
    ...chord(2 * BAR + 960, 959, [62, 65, 69], 'R'),
  ]);
  assert.equal(labels(down), `0:C ${BAR + 2 * BEAT}:C/B ${2 * BAR}:Dm/A ${2 * BAR + 2 * BEAT}:Dm`);
});

test('G, B and D over C are the chord G/C, and Cmaj9 only when the E is played as well', () => {
  const inC = { tonic: 'C', mode: 'major', accidentals: 0 };
  // Bars of eighth notes on C with two chords above them, and the last one held.
  const pedal = (...bars) => labels(makeSong([
    ...bars.flatMap((keys, bar) => [
      ...strikes(bar * BAR, 240, 240, Array(8).fill(36)), ...strikes(bar * BAR, 2 * BEAT, 2 * BEAT, [keys, keys], 'R'),
    ]),
    ...chord(bars.length * BAR, BAR, [36, 43, 52]),
  ], { key: inC }));
  assert.equal(pedal([64, 67, 72], [65, 69, 72], [62, 67, 71]), `0:C ${BAR}:F/C ${2 * BAR}:G/C ${3 * BAR}:C`);
  assert.equal(pedal([65, 69, 72], [64, 71, 74, 79]), `0:F/C ${BAR}:Cmaj9 ${2 * BAR}:C`);
  assert.equal(pedal([65, 69, 72], [62, 67, 71], [64, 71, 74, 79]), `0:F/C ${BAR}:Cmaj9 ${3 * BAR}:C`, 'in its second bar');
  // With B flat it is the dominant of F, and named so with or without its third.
  assert.equal(pedal([65, 69, 72], [62, 67, 70]), `0:F/C ${BAR}:C9 ${2 * BAR}:C`);
  // With the C up in the chord the bass is the note below it.
  const overB = [[0, BAR, 47, 'L'], ...chord(0, BAR, [60, 62, 67, 71], 'R'), ...chord(BAR, BAR, [36, 43, 52])];
  assert.equal(labels(makeSong(overB, { key: inC })), `0:G/B ${BAR}:C`);
});

test('a bass that goes to and fro between the notes of a chord does not make it a slash chord', () => {
  const [low, high] = [[64, 67], [60, 64]];
  assert.equal(labels(makeSong(strikes(0, BEAT, 240, [48, low, 43, low, 48, low, 43, low]))), '0:C', 'root and fifth within the bar');
  assert.equal(labels(makeSong(strikes(0, BEAT, 240, [48, low, 52, low, 48, low, 52, low]))), '0:C', 'root and third');
  const waltz = strikes(0, BEAT, 240, [48, low, low, 43, low, low, 48, low, low, 43, high, high]);
  assert.equal(labels(makeSong(waltz, { timeSignatures: [{ tick: 0, num: 3, den: 4 }] })), '0:C', 'a bar on the root, a bar on the fifth');
  // It may begin with the third: E, and C in the middle of the bar. Coming from F, the E is part of a line and a bass of its own.
  const fromThird = (before) => labels(makeSong([...chord(0, BAR, before), ...strikes(BAR, BEAT, 240, [40, [55, 60], 36, [55, 60]])]));
  assert.equal(fromThird([45, 48, 52]), `0:Am ${BAR}:C`);
  assert.equal(fromThird([41, 45, 48]), `0:F ${BAR}:C/E ${BAR + 2 * BEAT}:C`);
});

test('a shuffle is the chord of its bass: the sixth and the seventh that come and go above it are a tune', () => {
  const inC = { tonic: 'C', mode: 'major', accidentals: 0 };
  const toSixth = [7, 7, 9, 9, 7, 7, 9, 9]; // semitones above the bass, strike by strike
  const toSeventh = [7, 7, 9, 9, 10, 10, 9, 9];
  const blues = [[48, toSixth], [41, toSixth], [48, toSeventh], [43, toSixth]];
  // `places` are the tick and the length of each strike within its bar.
  const shuffle = (places, tune = []) => makeSong([
    ...blues.flatMap(([bass, ups], bar) => ups.flatMap((up, i) => chord(bar * BAR + places[i][0], places[i][1], [bass, bass + up]))),
    ...tune,
  ], { key: inC });
  const even = toSixth.map((_, i) => [i * 240, 220]);
  const swung = toSixth.map((_, i) => [Math.floor(i / 2) * BEAT + (i % 2) * 320, i % 2 ? 150 : 300]);
  const named = `0:C ${BAR}:F ${2 * BAR}:C ${3 * BAR}:G`;
  assert.equal(labels(shuffle(even)), named);
  assert.equal(labels(shuffle(swung)), named, 'in swung eighths');
  const tune = strikes(0, BEAT, 440, [76, 79, 81, 79, 77, 81, 84, 81, 76, 79, 82, 79, 74, 79, 83, 79], 'R');
  assert.equal(labels(shuffle(even, tune)), named, 'under a tune');
  // In quarter notes, four strikes to the bar.
  const slow = [48, 41].flatMap((bass, bar) => strikes(bar * BAR, BEAT, 440, [7, 9, 10, 9].map((up) => [bass, bass + up])));
  assert.equal(labels(makeSong(slow, { key: inC })), `0:C ${BAR}:F`);
  // A third that moves over its bass is no other chord either.
  const thirds = strikes(0, 240, 220, [4, 4, 5, 5, 4, 4, 2, 2].map((up) => [48, 48 + up]));
  assert.equal(labels(makeSong(thirds, { key: inC })), '0:C');
  // Two strikes over one bass are two chords: the sixth, held for half a bar, and the fifth after it.
  const twice = [...chord(0, 2 * BEAT, [48, 57]), ...chord(2 * BEAT, 2 * BEAT, [48, 55])];
  assert.equal(labels(makeSong(twice, { key: inC })), `0:Am ${2 * BEAT}:C`);
});

test('a bass struck again and again, or broken into octaves, is one bass and has its slash', () => {
  // A chord of the right hand to a bar, and eighth notes in the left hand under it: on C, B, A and G.
  const [c, am] = [[64, 67, 72], [64, 69, 72]];
  const over = (basses) => labels(makeSong([
    ...basses.flatMap((keys, bar) => strikes(bar * BAR, 240, 200, [...keys, ...keys, ...keys, ...keys])),
    ...[c, c, am, am].flatMap((keys, bar) => chord(bar * BAR, BAR, keys, 'R')),
  ]));
  const line = `0:C ${BAR}:C/B ${2 * BAR}:Am ${3 * BAR}:Am7/G`;
  assert.equal(over([[48, 48], [47, 47], [45, 45], [43, 43]]), line, 'one key');
  assert.equal(over([[36, 48], [35, 47], [33, 45], [31, 43]]), line, 'octaves, the lower note first');
  assert.equal(over([[48, 36], [47, 35], [45, 33], [43, 31]]), line, 'the upper note first');
});

test('a note of the left hand above the chord of the right hand is no bass', () => {
  // The right hand goes on with C major in quarter notes; the left hand has its bass for a bar and then crosses over to hold an E above.
  const chords = strikes(0, BEAT, 440, Array.from({ length: 8 }, () => [64, 67, 72]), 'R');
  assert.equal(labels(makeSong([...chord(0, BAR, [36, 48]), [BAR, BAR, 88, 'L'], ...chords])), '0:C');
  const below = makeSong([...chord(0, BAR, [36, 48]), [BAR, BAR, 40, 'L'], ...chords]);
  assert.equal(labels(below), `0:C ${BAR}:C/E`, 'the same note below it is');
});

test('of two readings of the same notes the bass decides, also when the right hand is alone', () => {
  for (const hand of ['L', 'R']) {
    assert.equal(labels(makeSong(chord(0, BAR, [60, 64, 67, 69], hand))), '0:C6', hand);
    assert.equal(labels(makeSong(chord(0, BAR, [57, 60, 64, 67], hand))), '0:Am7', hand);
  }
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
  // The chord after it is taken for what it is, however short, and not for the one before it.
  const ending = makeSong([
    ...chord(0, BAR, [48, 52, 55, 58]),
    ...[72, 74, 76, 77].map((midi, i) => [BAR + i * BEAT, BEAT, midi, 'R']),
    ...chord(2 * BAR + 3 * BEAT, BEAT, [48, 52, 55]),
  ]);
  assert.equal(labels(ending), `0:C7 ${BAR}:N.C. ${2 * BAR + 3 * BEAT}:C`);
});

test('an accompaniment of sixteenths is heard as well where a program has written them short', () => {
  // A bass note and its chord in turn, a sixteenth each, between two chords that are held: a full 120 ticks long, a tick short,
  // and with a twentieth and a tenth of their value taken off.
  const stride = (dur) => makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...[48, 53, 55, 48].flatMap((root, bar) => [0, 1, 2, 3].flatMap((beat) => {
      const tick = (bar + 1) * BAR + beat * BEAT;
      return [
        [tick, dur, beat % 2 ? root - 5 : root, 'L'],
        ...chord(tick + BEAT / 2, dur, [root + 4, root + 7]),
        ...chord(tick, dur, [root + 28, root + 31], 'R'),
      ];
    })),
    ...chord(5 * BAR, BAR, [48, 52, 55]),
  ]);
  for (const dur of [120, 119, 113, 108]) assert.equal(labels(stride(dur)), `0:C ${2 * BAR}:F ${3 * BAR}:G ${4 * BAR}:C`, `${dur} ticks`);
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
    ...chord(0, BAR, [48, 52, 55]),
    ...chord(BAR, BAR, [35, 47]),
    ...chord(4 * BAR, BAR, [45, 48, 52]),
  ]);
  assert.equal(labels(beforeSilence), `0:C ${BAR}:N.C. ${4 * BAR}:Am`);
});

test('a passage too thin to name ends the label with a bar that begins on a note outside the chord', () => {
  // Octaves on E for most of a bar, and on F sharp from the last eighth note of it: C goes on to the end of the bar.
  const long = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...chord(BAR, 3 * BEAT + 240, [28, 40]),
    ...chord(BAR + 3 * BEAT + 240, BAR + 240, [30, 42]),
    ...chord(3 * BAR, BAR, [53, 57, 60]),
  ]);
  assert.equal(labels(long), `0:C ${2 * BAR}:N.C. ${3 * BAR}:F`);
  // A note struck under the end of a chord takes over where the chord stops, not before.
  const under = makeSong([...chord(0, BAR, [48, 52, 55]), ...chord(BAR - 240, BAR + 240, [26, 38]), ...chord(2 * BAR, BAR, [53, 57, 60])]);
  assert.equal(labels(under), `0:C ${BAR}:N.C. ${2 * BAR}:F`);
  // D for half a bar, then C again: the bar begins outside the chord.
  const held = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...chord(BAR, 2 * BEAT, [38, 50]),
    ...chord(BAR + 2 * BEAT, 2 * BEAT, [36, 48]),
    ...chord(2 * BAR, BAR, [43, 47, 50]),
  ]);
  assert.equal(labels(held), `0:C ${BAR}:N.C. ${2 * BAR}:G`);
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

test('bare octaves within a bar have no name of their own, wherever they lead', () => {
  // C, then a bass line in quarter notes: C, up to G, and down through F to E.
  // The F is on its way from one note of the chord to another.
  const passing = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...chord(BAR, BEAT - 1, [36, 48]),
    ...chord(BAR + BEAT, BEAT - 1, [43, 55]),
    ...chord(BAR + 2 * BEAT, BEAT - 1, [41, 53]),
    ...chord(BAR + 3 * BEAT, BEAT - 1, [40, 52]),
    ...chord(2 * BAR, BAR, [50, 53, 57]),
  ]);
  assert.equal(labels(passing), `0:C ${2 * BAR}:Dm`);
  assert.equal(labels(bassLine(38, 36, [43, 47, 50])), `0:C ${2 * BAR}:G`, 'C, D and back to C: a neighbour note');
  assert.equal(labels(bassLine(38, 40, [53, 57, 60])), `0:C ${2 * BAR}:F`, 'C, D, E');
  // It may lead into the next chord instead: under C the bass walks down through B to A minor.
  assert.equal(labels(leadIn(35, BEAT, [45, 48, 52])), `0:C ${2 * BAR}:Am`);
  assert.equal(labels(leadIn(35, 2 * BEAT, [45, 48, 52])), `0:C ${2 * BAR}:Am`, 'and takes half a bar over it');
  // By a leap it leads there as well.
  assert.equal(labels(leadIn(35, BEAT, [41, 45, 48])), `0:C ${2 * BAR}:F`, 'B, then F');
  assert.equal(labels(bassLine(38, 43, [53, 57, 60])), `0:C ${2 * BAR}:F`, 'D, then a fourth up to G');
  assert.equal(labels(bassLine(38, 39, [53, 57, 60])), `0:C ${2 * BAR}:F`, 'D, then E flat, neither of them in C');
  const half = [...chord(0, BAR, [48, 52, 55]), ...chord(BAR, 2 * BEAT, [30, 42]), ...chord(BAR + 2 * BEAT, 2 * BEAT, [41, 45, 48])];
  assert.equal(labels(makeSong(half)), `0:C ${BAR + 2 * BEAT}:F`, 'F sharp for half a bar, then F');
  // On another note of the chord they leave it as it is and put no slash to it, for a beat or for a bar.
  const c = chord(0, BAR, [48, 52, 55]);
  const onE = (dur) => labels(makeSong([...c, ...chord(BAR, dur, [40, 52]), ...chord(2 * BAR, BAR, [53, 57, 60])]));
  assert.deepEqual([onE(BEAT), onE(BAR)], [`0:C ${2 * BAR}:F`, `0:C ${2 * BAR}:F`]);
  // Notes shorter than a beat are a run, in the chord or out of it.
  const run = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...[36, 38, 40, 41, 43, 45, 47, 48].flatMap((midi, i) => chord(BAR + i * 240, 239, [midi, midi + 12])),
    ...chord(2 * BAR, BAR, [53, 57, 60]),
  ]);
  assert.equal(labels(run), `0:C ${2 * BAR}:F`);
});

test('a bass that walks has the name of the chord it walks through', () => {
  // A quarter note each, with the chord above every other one: up C E G A to F, and on from F by A, C and B to C.
  const [c, f] = [[64, 67, 72], [65, 69, 72]];
  const walking = makeSong([
    ...strikes(0, BEAT, 440, [36, 40, 43, 45, 41, 45, 48, 47, 48]),
    ...strikes(0, BEAT, 240, [null, c, null, c, null, f, null, f, c], 'R'),
  ]);
  assert.equal(labels(walking), `0:C ${BAR}:F ${2 * BAR}:C`);
  // Where it gets to the next chord in the middle of the bar, it is a bass again: A and C under A minor, D and F sharp under D7.
  const half = makeSong([
    ...strikes(0, BEAT, 440, [45, 48, 50, 42]),
    ...strikes(0, BEAT, 240, [null, [60, 64, 69], null, [60, 66, 69]], 'R'),
    ...chord(BAR, BAR, [43, 59, 62]),
  ]);
  assert.equal(labels(half), `0:Am ${2 * BEAT}:D7 ${BAR}:G`);
  // The notes it passes on its way are no colour of the chord.
  const under = (basses) => labels(makeSong([...strikes(0, BEAT, 440, basses), ...strikes(0, BEAT, 240, [c, c, c, c], 'R')]));
  assert.equal(under([48, 47, 45, 43]), '0:C', 'down C B A G');
  assert.equal(under([36, 38, 40, 38]), '0:C', 'up C D E and back');
  assert.equal(under([48, 47, 48, 48]), '0:C', 'C B C');
  const legato = [...strikes(0, BEAT, BEAT + 20, [48, 47, 45, 43]), ...strikes(0, BEAT, 240, [c, c, c, c], 'R')];
  assert.equal(labels(makeSong(legato)), '0:C', 'each key let go a little after the next one is down');
});

test('a note that is held over its neighbour is a note of the chord and does not only lead on', () => {
  // F G B D, one after another: all of them held they are G7, and let go in turn a G to which the F leads.
  const upwards = (dur) => labels(makeSong([
    ...chord(0, BAR, [48, 52, 55]), ...[53, 55, 59, 62].map((midi, i) => [BAR + i * 240, dur ?? BAR - i * 240, midi, 'L']),
  ]));
  assert.equal(upwards(), `0:C ${BAR}:G7/F`);
  assert.equal(upwards(240), `0:C ${BAR}:G`);
});

test('under chords a bass says on the first beat what the chord is, however soon it walks on', () => {
  const inC = { tonic: 'C', mode: 'major', accidentals: 0 };
  const [C, F, G7, Dm] = [[48, 52, 55], [41, 45, 48], [43, 47, 50, 53], [50, 53, 57]];
  // Between two chords, a bar in which the left hand walks in quarter notes with the right hand above it.
  const between = (before, walk, above, after) => labels(makeSong([
    ...chord(0, BAR, before), ...walk, ...strikes(BAR, BEAT, BEAT, above, 'R'), ...chord(2 * BAR, BAR, after),
  ], { key: inC }));
  const quarters = (...keys) => strikes(BAR, BEAT, BEAT, keys);
  assert.equal(between(C, quarters(45, 43, 41, 40), Array(4).fill([60, 64]), Dm), `0:C ${BAR}:Am ${2 * BAR}:Dm`);
  assert.equal(between(F, quarters(50, 48, 47, 45), [null, [65, 69], null, [65, 69]], G7), `0:F ${BAR}:Dm ${2 * BAR}:G7`, 'after-beats');
  const toDm = [null, [55, 60, 64], [55, 61, 64], [55, 61, 64]];
  assert.equal(between(C, quarters(45, 43, 45, 49), toDm, Dm), `0:C ${BAR}:Am7 ${BAR + 2 * BEAT}:A7 ${2 * BAR}:Dm`);
  for (const off of [-25, 25]) {
    const played = [[BAR + off, BEAT - off, 45, 'L'], ...strikes(BAR + BEAT, BEAT, BEAT, [43, 41, 40])];
    assert.equal(between(C, played, Array(4).fill([60, 64]), Dm), `0:C ${BAR}:Am ${2 * BAR}:Dm`, `${off} ticks off the beat`);
  }
  // From there on it only leads to the next chord: B and A are no part of C major.
  assert.equal(between(G7, quarters(48, 47, 45, 43), Array(4).fill([64, 67]), F), `0:G7 ${BAR}:C ${2 * BAR}:F`);
  // So does a bass that comes after the first beat.
  const late = [[BAR + 240, 240, 47, 'L'], ...strikes(BAR + BEAT, BEAT, BEAT, [48, 52, 55])];
  assert.equal(between(G7, late, Array(4).fill([64, 67]), C), `0:G7 ${BAR}:C`);
  // Under a tune alone it is a second voice, and its first note may lead on like any other: G7 goes on over B, C, D and F.
  const inTwoVoices = labels(makeSong([
    ...chord(0, BAR, [55, 59]), ...chord(0, BAR, [74, 77], 'R'),
    ...quarters(59, 60, 62, 65), ...strikes(BAR, BEAT, BEAT, [91, 88, 86, 83], 'R'),
    ...chord(2 * BAR, BAR, [64, 67, 72]),
  ], { key: inC }));
  assert.equal(inTwoVoices, `0:G7 ${BAR}:G7/B ${2 * BAR}:C`);
});

test('in 6/8 and 9/8 a chord changes with the beat of three eighth notes rather than inside it', () => {
  // What each hand plays one after another: [how many of the notes that the metre counts, the keys].
  const inMetre = (num, den, left, right) => {
    const inTurn = (list, hand) => {
      let tick = 0;
      return list.flatMap(([length, keys]) => {
        const dur = (length * 4 * BEAT) / den;
        tick += dur;
        return chord(tick - dur, dur, [keys].flat(), hand);
      });
    };
    return labels(makeSong([...inTurn(left, 'L'), ...inTurn(right, 'R')], {
      key: { tonic: 'C', mode: 'major', accidentals: 0 }, timeSignatures: [{ tick: 0, num, den }],
    }));
  };
  // A march: C, and G7 over D and G. D and F come first, but there is no D minor for two eighth notes.
  const [overC, overG7] = [[52, 55], [53, 59]];
  const march = [[2, 36], [1, overC], [2, 31], [1, overC], [2, 38], [1, overG7], [2, 31], [1, overG7], [6, [36, 43]]];
  assert.equal(inMetre(6, 8, march, [[2, 76], [1, 79], [3, 79], [2, 77], [1, 79], [2, 83], [1, 77], [6, 76]]), '0:C 1440:G7 2880:C');
  // A jig, with one chord to a beat: D minor, F, D minor.
  const jig = [...[38, 53, 45, 41, 45, 48, 38, 53, 45].map((key) => [1, key]), [9, [36, 43]]];
  const slip = [[1, 69], [2, 77], [1, 69], [2, 77], [2, 69], [1, 69], [9, 76]];
  assert.equal(inMetre(9, 8, jig, slip), '0:Dm 720:F 1440:Dm 2160:C');
  // Three times two eighth notes are three chords all the same.
  const pairs = [[2, [41, 45]], [2, [36, 52]], [2, [43, 47]], [6, [36, 43]]];
  assert.equal(inMetre(6, 8, pairs, [[2, 69], [2, 76], [2, 79], [6, 76]]), '0:F 480:C 960:G 1440:C');
  // In 6/4 and in 3/8 no beat is inside another one, and a bass with a tune above it is enough for a chord.
  const inSix = [[1, 76], [1, 72], [1, 77], [1, 69], [1, 77], [1, 69], [6, 76]];
  assert.equal(inMetre(6, 4, [[2, 45], [4, 41], [6, [36, 43]]], inSix), '0:Am 960:F 2880:C');
  assert.equal(inMetre(3, 8, [[1, 43], [1, 43], [1, 45], [3, [36, 43]]], [[1, 79], [1, 74], [1, 76], [3, 76]]), '0:G 480:Am 720:C');
});

test('octaves on a note outside the key with a chord struck on them have a chord of their own', () => {
  const octave = (key) => [key, key + 12];
  // Two bars of 3/4, each a bass, its chord and what the left hand has on the third beat, under the right hand.
  const waltz = (key, first, second) => labels(makeSong([first, second].flatMap(([left, right], bar) => [
    ...strikes(bar * 3 * BEAT, BEAT, BEAT, left),
    ...right.flatMap(([beat, beats, keys]) => chord((3 * bar + beat) * BEAT, beats * BEAT, keys, 'R')),
  ]), { key, timeSignatures: [{ tick: 0, num: 3, den: 4 }] }));
  const inG = { tonic: 'G', mode: 'major', accidentals: 1 };
  const d7 = [[octave(38), [54, 57], octave(39)], [[0, 2, [60, 66, 69]], [2, 1, [60, 66, 69]]]];
  const em = [[octave(40), [55, 59], [55, 59]], [[0, 3, [59, 64, 67]]]];
  assert.equal(waltz(inG, d7, em), '0:D7 960:D#dim7 1440:Em');
  // Octaves of the key, or with less than a chord on them, only lead on: B from C to A, C sharp from C to D.
  const inC = { tonic: 'C', mode: 'major', accidentals: 0 };
  const am = [[octave(33), [57, 60, 64], [57, 60, 64]], [[0, 3, [72, 76]]]];
  const dm = [[octave(38), [57, 62, 65], [57, 62, 65]], [[0, 3, [77]]]];
  const fromC = (key, above) => [[octave(36), [55, 60, 64], octave(key)], [[0, 2, [72, 76]], [2, 1, above]]];
  assert.equal(waltz(inC, fromC(35, [67, 72, 76]), am), '0:C 1440:Am', 'in the key');
  assert.equal(waltz(inC, fromC(37, [79]), dm), '0:C 1440:Dm', 'under a tune');
  const g7 = [[octave(31), [53, 59, 62], octave(32)], [[0, 2, [74, 77]], [2, 1, [74, 77]]]];
  assert.equal(waltz(inC, g7, am), '0:G7 1440:Am', 'under two notes');
  // A single note there is a bass that walks to the root of the next chord.
  const walk = makeSong([
    ...strikes(0, BEAT, BEAT, [43, 47, 50, 44]), ...strikes(0, BEAT, BEAT, Array(4).fill([59, 62, 65]), 'R'),
    [BAR, BAR, 45, 'L'], ...chord(BAR, BAR, [57, 60, 64], 'R'),
  ], { key: inC });
  assert.equal(labels(walk), `0:G7 ${BAR}:Am`);
});

test('a bass and the chord after it are one harmony, held, let go at once or joined by the pedal', () => {
  const lead = chord(0, BAR, [48, 52, 55]);
  const seventh = [43, [59, 62, 65], 43, [59, 62, 65]]; // G, and B D F above it, twice
  assert.equal(labels(makeSong([...lead, ...strikes(BAR, BEAT, BEAT, seventh)])), `0:C ${BAR}:G7`, 'held');
  assert.equal(labels(makeSong([...lead, ...strikes(BAR, BEAT, 60, seventh)])), `0:C ${BAR}:G7`, 'let go at once');
  for (const down of [BAR + 4, 0]) {
    const pedal = [{ down, up: 2 * BAR }];
    assert.equal(labels(makeSong([...lead, ...strikes(BAR, BEAT, 60, seventh)], { pedal })), `0:C ${BAR}:G7`, `pedal down at ${down}`);
  }
  // A waltz, and a march of eighth notes in 2/4, where the chord changes from beat to beat.
  const waltz = strikes(0, BEAT, 240, [48, [64, 67], [64, 67], 43, [65, 71], [65, 71]]);
  assert.equal(labels(makeSong(waltz, { timeSignatures: [{ tick: 0, num: 3, den: 4 }] })), `0:C ${3 * BEAT}:G7`);
  const march = strikes(0, 240, 120, [48, [64, 67], 43, [62, 65, 71], 48, [64, 67], 48, [64, 67]]);
  assert.equal(labels(makeSong(march, { timeSignatures: [{ tick: 0, num: 2, den: 4 }] })), `0:C ${BEAT}:G7 ${2 * BEAT}:C`);
  // A bass that is higher than the one before it, but lower than the chord between them.
  assert.equal(labels(makeSong(strikes(0, BEAT, 240, [36, [52, 55], 43, [53, 59]]))), `0:C ${2 * BEAT}:G7`);
  // The bass in the left hand and the chords after it in the right.
  const between = makeSong([
    ...strikes(0, BAR, 240, [48, 45, 41, 43]),
    ...[[64, 67, 72], [64, 69, 72], [65, 69, 72], [65, 71, 74]].flatMap((keys, bar) => (
      strikes(bar * BAR, 240, 120, [null, null, null, keys, null, null, keys, null], 'R')
    )),
  ]);
  assert.equal(labels(between), `0:C ${BAR}:Am ${2 * BAR}:F ${3 * BAR}:G7`);
});

test('a bass that the right hand has answered ends with the next note of the left hand, higher or lower', () => {
  const answered = (basses, answers) => labels(makeSong([
    ...strikes(0, 2 * BEAT, 440, basses), ...strikes(BEAT, 2 * BEAT, 200, answers, 'R'),
  ]));
  assert.equal(answered([36, 41], [[60, 64, 67], [60, 65, 69]]), `0:C ${2 * BEAT}:F`);
  // The top note of the answer goes on like the others: here it is the seventh.
  assert.equal(answered([36, 43], [[60, 64, 67], [59, 62, 65]]), `0:C ${2 * BEAT}:G7`);
  // Thirds that run along with the left hand are a tune and no answer. So F and C, F and A above it stay a broken chord.
  const tune = [[74, 77], [76, 79], [74, 77], [72, 76], [74, 77], [76, 79], [77, 81], [76, 79]];
  assert.equal(labels(makeSong([...strikes(0, BEAT, 440, [41, 48, 53, 57]), ...strikes(0, 240, 220, tune, 'R')])), '0:F');
});

test('a bass goes on under what the left hand strikes above it, but not under the bass of the next chord', () => {
  const key = { tonic: 'C', mode: 'major', accidentals: 0 };
  const c = [60, 64, 67];
  const g = [67, 71, 74];
  const over = (left, right = []) => labels(makeSong([...left, ...strikes(0, 2 * BEAT, 2 * BEAT, right, 'R')], { key }));
  const cThenG = `0:C ${2 * BEAT}:G`;
  // C and G in half notes. The notes of both chords together are Cmaj9, and nobody would write that for the second half.
  const halves = strikes(0, 2 * BEAT, 2 * BEAT, [36, 43]);
  assert.equal(over(halves, [c, g]), cThenG, 'a chord on each');
  assert.equal(over(halves, [c, c]), '0:C', 'the same chord on each');
  assert.equal(over(halves, [[64, 72], [71, 79]]), cThenG, 'a sixth on each');
  // Up to the G from a chord, and from a broken one.
  assert.equal(over(strikes(0, BEAT, BEAT, [36, [40, 43, 48], 43, [47, 50, 55]])), cThenG);
  assert.equal(over(strikes(0, 240, 240, [36, 40, 43, 40, 43, 47, 50, 47]), [c, g]), cThenG);
  // A chord on every beat of 3/4, over single notes that go up.
  const everyBeat = [...strikes(0, BEAT, BEAT, [36, 41, 43]), ...strikes(0, BEAT, BEAT, [c, [60, 65, 69], g], 'R')];
  assert.equal(labels(makeSong(everyBeat, { key, timeSignatures: [{ tick: 0, num: 3, den: 4 }] })), `0:C ${BEAT}:F ${2 * BEAT}:G`);
  // Octaves are basses wherever they are.
  const octaves = strikes(0, 2 * BEAT, 2 * BEAT, [[36, 48], [43, 55]]);
  assert.equal(over([...octaves, ...strikes(0, 240, 240, [72, 76, 79, 76, 79, 83, 86, 83], 'R')]), cThenG);
  // The chord may come with the second note of a bass that walks through it: A, then C, E and G over A, C, E and G.
  assert.equal(over([...strikes(0, BEAT, BEAT, [45, 48, 52, 55]), ...chord(BEAT, 3 * BEAT, c, 'R')]), '0:Am7');
});

test('what is struck is not heard beyond the next bass or the bar line', () => {
  const early = makeSong([
    ...strikes(0, 2 * BEAT, 440, [43, 36]),
    ...chord(240, 200, [59, 62, 65], 'R'),
    ...chord(3 * BEAT, 240, [64, 67, 72], 'R'),
  ]);
  assert.equal(labels(early), `0:G7 ${2 * BEAT}:C`, 'a chord over G, and none yet over the C after it');
  // The left hand stops, and the right hand goes on alone.
  const alone = (left, keys) => labels(makeSong([...left, ...strikes(BAR, BEAT, 240, [keys, keys, keys, keys], 'R')]));
  assert.equal(alone(chord(0, 240, [48, 52, 55]), [65, 69, 72]), `0:C ${BAR}:F`);
  assert.equal(alone(strikes(0, BEAT, 240, [36, [52, 55], [52, 55], [52, 55]]), [62, 65, 69]), `0:C ${BAR}:Dm`);
  const c = [60, 64, 67];
  const answered = [[0, 200, 36, 'L'], ...strikes(BEAT, BEAT, 200, [c, c, c], 'R')];
  assert.equal(alone([...answered, [BAR + 2 * BEAT, 200, 38, 'L']], [62, 65, 69]), `0:C ${BAR}:Dm`, 'and the next bass is late');
  // Nor do a bass and what is above it go on over the bar line: the A is a bass of its own, and the chord after it A minor seventh.
  const low = [48, 52, 55];
  const higher = [[0, BAR, 36, 'L'], ...chord(0, BAR, [64, 67, 72], 'R'), ...strikes(BAR, BEAT, 200, [45, low, low, low])];
  assert.equal(labels(makeSong(higher)), `0:C ${BAR}:Am7`);
});

test('a broken chord is one harmony, however its notes are spread', () => {
  const eighths = [36, 43, 52, 43, 48, 43, 52, 43];
  assert.equal(labels(makeSong(strikes(0, 240, 239, eighths))), '0:C');
  assert.equal(labels(makeSong(strikes(0, 240, 60, eighths))), '0:C', 'let go at once');
  assert.equal(labels(makeSong(strikes(0, 240, 239, eighths), { pedal: [{ down: 2, up: BAR - 2 }] })), '0:C', 'with the pedal');
  // Alberti basses, two to a bar. The F between two Gs is no passing note, but the seventh of G7.
  const alberti = [[48, 55, 52, 55], [48, 57, 53, 57], [50, 55, 53, 55], [48, 55, 52, 55]];
  assert.equal(labels(makeSong(alberti.flatMap((keys, bar) => strikes(bar * BAR, 240, 200, [...keys, ...keys])))),
    `0:C ${BAR}:F ${2 * BAR}:G7 ${3 * BAR}:C`);
  // Up and down over a bar: C, A minor, F, G.
  const arpeggios = [[36, 16], [33, 15], [29, 16], [31, 16]].flatMap(([low, third], bar) => (
    strikes(bar * BAR, 240, 200, [0, 7, 12, third, 19, third, 12, 7].map((up) => low + up))
  ));
  assert.equal(labels(makeSong(arpeggios)), `0:C ${BAR}:Am ${2 * BAR}:F ${3 * BAR}:G`);
  // From the top down no two notes of it are heard together: that it has all three is enough.
  const down = (notes) => labels(makeSong([...chord(0, BAR, [41, 45, 48]), ...notes, ...chord(2 * BAR, BAR, [41, 45, 48])]));
  assert.equal(down(strikes(BAR, 240, 220, [60, 55, 52, 48, 43, 40, 36, 36])), `0:F ${BAR}:C ${2 * BAR}:F`);
  assert.equal(down(strikes(BAR, BEAT, 440, [55, 52, 48, 43])), `0:F ${BAR}:C ${2 * BAR}:F`, 'from the fifth');
  // Two notes of it are, when the pedal joins them.
  assert.equal(labels(makeSong(strikes(0, 2 * BEAT, BEAT, [52, 36]), { pedal: [{ down: 10, up: BAR }] })), '0:C', 'E, and C below it');
  // Tenths, the lower note first and gone before the upper one comes; the fifth is nowhere.
  const tenths = [36, 41, 43].flatMap((low, bar) => strikes(bar * BAR, 2 * BEAT, BEAT, [low, low + 16]));
  assert.equal(labels(makeSong(tenths)), `0:C ${BAR}:F ${2 * BAR}:G`);
});

test('a chord that the right hand breaks is the harmony over its bass', () => {
  const inC = { tonic: 'C', mode: 'major', accidentals: 0 };
  // A bass to every bar, and the right hand going round the notes of a chord above it: `times` over, `step` ticks from note to note.
  const over = (bars, times, step, extra) => labels(makeSong(bars.flatMap(([bass, ...keys], bar) => [
    [bar * BAR, BAR - 60, bass, 'L'], ...strikes(bar * BAR, step, step, Array(times).fill(keys).flat(), 'R'),
  ]), { key: inC, ...extra }));
  assert.equal(over([[45, 64, 69, 73, 69]], 4, 120), '0:A', '16th notes');
  const triads = [[48, 67, 72, 76], [48, 69, 74, 77], [47, 67, 74, 79], [45, 69, 72, 76]];
  assert.equal(over(triads, 4, 160), `0:C ${BAR}:Dm7/C ${2 * BAR}:G/B ${3 * BAR}:Am`, 'triplets, as in a prelude');
  const sevenths = [[48, 64, 67, 71, 72], [50, 65, 69, 72, 74], [43, 65, 67, 71, 74], [48, 64, 67, 72, 76]];
  assert.equal(over(sevenths, 2, 240), `0:Cmaj7 ${BAR}:Dm7 ${2 * BAR}:G7 ${3 * BAR}:C`, 'eighth notes, the root a step from the seventh');
  const inThree = { timeSignatures: [{ tick: 0, num: 3, den: 4 }] };
  const waltz = makeSong([[41, 57, 60, 65], [43, 59, 62, 65]].flatMap(([bass, a, b, c], bar) => [
    [bar * 3 * BEAT, 3 * BEAT, bass, 'L'], ...strikes(bar * 3 * BEAT, 240, 240, [a, b, c, a, b, c], 'R'),
  ]), { key: inC, ...inThree });
  assert.equal(labels(waltz), `0:F ${3 * BEAT}:G7`, 'six notes, a bar of 3/4');
  // The note that comes last counts as well: the second F of G B G F D G F.
  const last = makeSong([...chord(0, 3 * BEAT, [43, 50]), ...strikes(0, 120, 120, [67, 71, 67, 65, 62, 67, 65], 'R')], { key: inC });
  assert.equal(labels(last), '0:G7');
  // It is accompaniment, also in bars in which the left hand rests, and ends with its bar: there is nothing of F in G.
  const alone = [[69, 72, 77, 72], [69, 72, 77, 72], [67, 71, 74, 71], [67, 71, 74, 71]].flat();
  const between = makeSong([
    ...chord(0, BAR, [48, 52, 55]), ...strikes(BAR, 240, 240, alone, 'R'), ...chord(3 * BAR, BAR, [48, 52, 55]),
  ], { key: inC });
  assert.equal(labels(between), `0:C ${BAR}:F ${2 * BAR}:G ${3 * BAR}:C`, 'the right hand alone');
});

test('a tune that runs, turns or goes to and fro is no broken chord', () => {
  const inC = { tonic: 'C', mode: 'major', accidentals: 0 };
  const over = (keys, tune, step = 240, extra = {}) => labels(makeSong([
    ...chord(0, 1440, keys), ...strikes(0, step, step, tune, 'R'),
  ], { key: inC, ...extra }));
  const again = (times, ...keys) => Array(times).fill(keys).flat();
  assert.equal(over([48, 52, 55], [69, 72, 69, 65, 69]), '0:C', 'five notes');
  assert.equal(over([48, 53, 57], [69, 64, 65, 69, 71, 74, 69, 64], 160), '0:F', 'an E that comes back after seven notes');
  const goesOn = [...chord(0, BAR, [48, 52, 55]), ...chord(BAR, BAR, [41, 48]), ...strikes(3 * BEAT, 160, 160, again(2, 76, 72, 67), 'R')];
  assert.equal(labels(makeSong(goesOn, { key: inC })), `0:C ${BAR}:F`, 'three notes before the bar line and three after it');
  assert.equal(over([48, 53, 57], again(4, 74, 69)), '0:F', 'two notes to and fro');
  assert.equal(over([50, 53, 57], [72, 72, 76, 76, 79, 79, 76, 76]), '0:Dm', 'every key twice');
  assert.equal(over([48, 52, 55], again(4, 72, 74, 72, 71), 120), '0:C', 'a turn round C');
  assert.equal(over([45, 52], [72, 71, 69, 67, 69, 71, 72, 74]), '0:Am', 'a run down and up');
  // What a run passes on the way out of the chord, or leaves behind, is no part of it: B and A after C E G twice, D and A before B and G.
  assert.equal(over([48], [64, 67, 72, 64, 67, 72, 71, 69, 67, 65, 64, 62], 160), '0:C', 'and on by step');
  assert.equal(over([43], [74, 69, 74, 69, 71, 67, 71, 67]), '0:G', 'a step on');
  // In a jig the tune itself goes round the notes of a chord, one to a beat.
  assert.equal(over([43, 50], [72, 76, 79, 76, 72, 76], 240, { timeSignatures: [{ tick: 0, num: 6, den: 8 }] }), '0:G', 'a jig');
  // The Entertainer begins with a run down through the octaves in which no note comes back: no chord, and none before the first one.
  const run = [74, 76, 72, 69, 71, 67].map((key) => [key, key + 12]);
  const opening = makeSong([...strikes(0, 120, 120, run, 'R'), ...chord(BAR, BAR, [48, 52, 55])], { key: inC });
  assert.equal(labels(opening), `${BAR}:C`);
});

test('a bare line is no broken chord', () => {
  // Between two bars of C, a bar of eighth notes in the left hand from D on, alone or with the right hand in unison above it.
  const between = (keys, doubled = true, step = 240) => labels(makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...strikes(BAR, step, step, keys),
    ...(doubled ? strikes(BAR, step, step, keys.map((key) => key + 24), 'R') : []),
    ...chord(2 * BAR, BAR, [48, 52, 55]),
  ]));
  const scale = [38, 40, 41, 43, 45, 47, 48, 50];
  assert.equal(between(scale), `0:C ${BAR}:N.C. ${2 * BAR}:C`, 'a scale in both hands');
  assert.equal(between(scale, false), `0:C ${BAR}:N.C. ${2 * BAR}:C`, 'in the left hand alone');
  const leaps = [38, 41, 45, 41, 38, 41, 45, 41];
  assert.equal(between(leaps), `0:C ${BAR}:N.C. ${2 * BAR}:C`, 'both hands in unison, whatever they play');
  assert.equal(between(leaps, false), `0:C ${BAR}:Dm ${2 * BAR}:C`, 'the left hand alone through the notes of D minor');
  const partly = makeSong([
    ...chord(0, BAR, [48, 52, 55]),
    ...strikes(BAR, 240, 240, scale),
    ...strikes(BAR, 240, 240, [62, 64, 65], 'R'),
    ...chord(2 * BAR, BAR, [48, 52, 55]),
  ]);
  assert.equal(labels(partly), `0:C ${BAR}:N.C. ${2 * BAR}:C`, 'both hands for three notes, and the left hand on alone');
  // An Alberti bass on G7 goes by steps as well, but not only by steps and thirds. Two notes may be the outline of a chord.
  assert.equal(between([47, 55, 53, 55, 47, 55, 53, 55], false), `0:C ${BAR}:G7 ${2 * BAR}:C`);
  assert.equal(between([43, 47], true, 2 * BEAT), `0:C ${BAR}:G ${2 * BAR}:C`);
});

test('a chord without its third has the third of the key', () => {
  const fifths = (keys, key) => labels(makeSong(keys.flatMap((low, bar) => chord(bar * BAR, BAR, [low, low + 7])), { key }));
  const inC = { tonic: 'C', mode: 'major', accidentals: 0 };
  assert.equal(fifths([48, 45, 50, 53, 43], inC), `0:C ${BAR}:Am ${2 * BAR}:Dm ${3 * BAR}:F ${4 * BAR}:G`);
  const inA = { tonic: 'A', mode: 'minor', accidentals: 0 };
  assert.equal(fifths([45, 50, 52, 48], inA), `0:Am ${BAR}:Dm ${2 * BAR}:E ${3 * BAR}:C`, 'the dominant of a minor key is major');
  assert.equal(fifths([45], null), '0:A', 'key not known');
  const late = makeSong([...chord(2 * BEAT, 2 * BEAT, [45, 52]), ...chord(BAR, BAR, [50, 53, 57])], { key: inA });
  assert.equal(labels(late), `${2 * BEAT}:Am ${BAR}:Dm`, 'a song that begins in the middle of a bar');
  // A third that is there says more than the key, were it only a short note of the melody off the beat.
  const lightly = makeSong([...chord(0, BAR, [48, 55]), [BEAT + 240, 240, 75, 'R']], { key: inC });
  assert.equal(labels(lightly), '0:Cm');
  const after = [...chord(0, BAR, [41, 45, 48]), ...lightly.notes.map(({ tick, dur, midi, hand }) => [BAR + tick, dur, midi, hand])];
  assert.equal(labels(makeSong(after, { key: inC })), `0:F ${BAR}:Cm`, 'after a bar in which there was none');
  const minor = makeSong([...chord(0, 2 * BEAT, [41, 57, 60]), ...chord(2 * BEAT, 2 * BEAT, [41, 56, 60])], { key: inC });
  assert.equal(labels(minor), `0:F ${2 * BEAT}:Fm`);
  // The third of the key may be heard in another chord of the bar, as the C of F is after a bare fifth on A: that is A minor all the same.
  const onAThenF = [...chord(0, 2 * BEAT, [45, 52]), ...chord(2 * BEAT, 2 * BEAT, [41, 48])];
  const beside = (tune) => labels(makeSong([...onAThenF, ...tune], { key: inC }));
  assert.equal(beside([[0, BEAT, 76, 'R'], [BEAT, BEAT, 81, 'R'], [2 * BEAT, 2 * BEAT, 77, 'R']]), `0:Am ${2 * BEAT}:F`);
  const withCSharp = [[0, BEAT, 76, 'R'], [BEAT, BEAT, 73, 'R'], [2 * BEAT, 2 * BEAT, 77, 'R']];
  assert.equal(beside(withCSharp), `0:A ${2 * BEAT}:F`, 'with a C sharp in the tune');
});

test('a chord begins where its root is: two notes of C major are not the A minor that follows them', () => {
  const inC = { tonic: 'C', mode: 'major', accidentals: 0 };
  // A bass note for half a bar and a third of the right hand over it: C and E over C, then over A. F and A over F, then over D.
  const thirds = (basses, third) => labels(makeSong(
    basses.flatMap((low, i) => [[i * 2 * BEAT, 2 * BEAT, low, 'L'], ...chord(i * 2 * BEAT, 2 * BEAT, third, 'R')]), { key: inC },
  ));
  assert.equal(thirds([48, 45], [72, 76]), `0:C ${2 * BEAT}:Am`);
  assert.equal(thirds([41, 50], [65, 69]), `0:F ${2 * BEAT}:Dm`);
  // The close of a phrase in a hymn: G7, then C without its fifth, and A minor to begin the next phrase.
  const close = makeSong([
    ...chord(0, 2 * BEAT, [43, 53]), ...chord(0, 2 * BEAT, [62, 71], 'R'),
    ...chord(2 * BEAT, 2 * BEAT, [48, 52]), ...chord(2 * BEAT, 2 * BEAT, [60, 72], 'R'),
    ...chord(BAR, BAR, [45, 52]), ...chord(BAR, BAR, [60, 69], 'R'),
  ], { key: inC });
  assert.equal(labels(close), `0:G7 ${2 * BEAT}:C ${BAR}:Am`);
  // The first chord of a song is taken up like any other, also after a bar of rest.
  const late = makeSong([
    [BAR, 2 * BEAT, 48, 'L'], ...chord(BAR, 2 * BEAT, [72, 76], 'R'),
    [BAR + 2 * BEAT, 2 * BEAT, 45, 'L'], ...chord(BAR + 2 * BEAT, 2 * BEAT, [72, 76], 'R'),
  ], { key: inC });
  assert.equal(labels(late), `${BAR}:C ${BAR + 2 * BEAT}:Am`);
  // In a stride the bass is struck alone and the third comes after it: C and A minor, F and D minor.
  const stride = makeSong(strikes(0, BEAT, 440, [36, [52, 55], 33, [48, 52], 41, [53, 57], 38, [53, 57]]), { key: inC });
  assert.equal(labels(stride), `0:C ${2 * BEAT}:Am ${BAR}:F ${BAR + 2 * BEAT}:Dm`);
  // The root may come with the chord after the bass: E alone, then G and C, is C from the E on.
  const inverted = makeSong(strikes(0, BEAT, 440, [40, [55, 60], 33, [52, 57, 60], 41, [53, 57, 60], 43, [55, 59, 62]]), { key: inC });
  assert.equal(labels(inverted), `0:C/E ${2 * BEAT}:Am ${BAR}:F ${BAR + 2 * BEAT}:G`);
});

test('a chord that the left hand breaks from its third or its fifth is that chord from the first note on', () => {
  const key = { tonic: 'C', mode: 'major', accidentals: 0 };
  // Two bars of 2/4 in eighth notes. The second chord goes up from its third, twice, then is an Alberti bass from its fifth,
  // then goes down from its fifth.
  const timeSignatures = [{ tick: 0, num: 2, den: 4 }];
  const inTwo = (list, tune = []) => labels(makeSong([...strikes(0, 240, 200, list), ...tune], { key, timeSignatures }));
  assert.equal(inTwo([48, 52, 55, 52, 53, 57, 62, 57]), `0:C ${2 * BEAT}:Dm`);
  assert.equal(inTwo([45, 48, 52, 48, 52, 55, 60, 55]), `0:Am ${2 * BEAT}:C`);
  assert.equal(inTwo([45, 52, 48, 52, 48, 57, 53, 57]), `0:Am ${2 * BEAT}:F`);
  assert.equal(inTwo([57, 60, 64, 60, 60, 57, 53, 57]), `0:Am ${2 * BEAT}:F`);
  assert.equal(inTwo([36, 52, 55, 52, 52, 60, 57, 60]), `0:C ${2 * BEAT}:Am`, 'the second chord more than an octave above the first bass');
  assert.equal(inTwo([45, 60, 52, 60, 55, 64, 72, 64]), `0:Am ${2 * BEAT}:C`, 'a wide one, which comes back from the top');
  // Thirds in the right hand on every other note of it do not make that note a bass.
  const thirds = strikes(0, BEAT, BEAT, [[72, 76], [76, 79], [71, 74], [71, 74]], 'R');
  assert.equal(inTwo([48, 52, 55, 52, 47, 50, 55, 50], thirds), `0:C ${2 * BEAT}:G`);
  // In quarter notes a figure is known by the notes that come back.
  const inFour = (step, list) => labels(makeSong(strikes(0, step, step - 40, list), { key }));
  assert.equal(inFour(BEAT, [45, 52, 48, 52, 48, 57, 53, 57]), `0:Am ${BAR}:F`);
  const twoInABar = [43, 50, 47, 50, 48, 55, 52, 55, 38, 41, 43, 47];
  assert.equal(inFour(BEAT, twoInABar), `0:G ${BAR}:C ${2 * BAR}:Dm ${2 * BAR + 2 * BEAT}:G`, 'D and F, then G and B');
});

test('the last note of a broken chord is no bass for the chord that begins on the next beat', () => {
  const inHalves = (list, { step = 240, metre: [num, den] = [4, 4], right = [] } = {}) => (
    labels(makeSong([...strikes(0, step, step - 20, list), ...right], { timeSignatures: [{ tick: 0, num, den }] }))
  );
  // C, E, G, E and then, higher, G, B, D, B: the hand goes down to that second E and up from it, as it does from a bass.
  const half = 2 * BEAT;
  const cAndG = [48, 52, 55, 52, 55, 59, 62, 59];
  const over = strikes(0, BEAT, 440, [[64, 67, 72], [64, 67, 72], [62, 67, 71], [62, 67, 71]], 'R');
  assert.equal(inHalves(cAndG), `0:C ${half}:G`);
  assert.equal(inHalves(cAndG, { right: over }), `0:C ${half}:G`, 'under chords');
  assert.equal(inHalves([53, 57, 60, 57, 60, 64, 67, 64]), `0:F ${half}:C`);
  assert.equal(inHalves([57, 60, 64, 60, 64, 67, 71, 67]), `0:Am ${half}:Em`);
  assert.equal(inHalves([48, 60, 55, 52, 55, 67, 62, 59]), `0:C ${half}:G`, 'down from the octave');
  assert.equal(inHalves([48, 52, 55, 52, 48, 52, 55, 52, 55, 59, 62, 59, 55, 59, 62, 59], { step: 120 }), `0:C ${half}:G`, 'sixteenths');
  // Six notes to a chord, in triplets and in eighths: in 12/8 the beat is three of them long, and so it is in 6/8.
  const sixEach = [48, 52, 55, 60, 55, 52, 55, 59, 62, 67, 62, 59];
  assert.equal(inHalves(sixEach, { step: 160 }), `0:C ${half}:G`, 'triplets');
  assert.equal(inHalves(sixEach, { metre: [12, 8] }), `0:C ${6 * 240}:G`, '12/8');
  assert.equal(inHalves([48, 55, 52, 55, 62, 59], { metre: [6, 8] }), `0:C ${3 * 240}:G`, '6/8');
  // Played, the second chord a little after the beat.
  const late = strikes(0, 240, 220, cAndG).map(([tick, ...note]) => [tick < half ? tick : tick + 40, ...note]);
  assert.equal(labels(makeSong(late)), `0:C ${half}:G`, 'late');
  // Up to that beat it is a bass: the C in B flat, G, C, G, which are half a bar of 2/2 here.
  assert.equal(inHalves([46, 55, 48, 55, 45, 53, 48, 53], { metre: [2, 2] }), `0:C7 ${half}:F`);
  // One that is lower than all before it in the bar is a bass that comes early, and one on a beat a bass as any other. And one that the
  // hand goes up to, after two notes struck together, belongs with what it goes on to from there.
  assert.equal(inHalves([48, 52, 55, 41, 57, 60, 57, 60]), `0:C ${half}:F`);
  assert.equal(inHalves([36, [48, 52], 43, null, 47, 50, 47, 50]), `0:C ${half}:G`);
  assert.equal(inHalves([[55, 58], 63, 67, 70, 67, 65], { metre: [3, 4] }), '0:Eb');
});

test('the next chord begins where the left hand gets to its bass', () => {
  const key = { tonic: 'C', mode: 'major', accidentals: 0 };
  const cThenA = `0:C ${2 * BEAT}:Am`;
  const said = (left, right = [], num = 4) => labels(makeSong([...left, ...right], { key, timeSignatures: [{ tick: 0, num, den: 4 }] }));
  // After a chord, after three notes of a chord one by one, or down from more than an octave above the bass before.
  assert.equal(said(strikes(0, 240, 200, [48, [52, 60], 48, [52, 60], 45, [48, 52], 45, [48, 52]])), cThenA);
  assert.equal(said(strikes(0, BEAT, 440, [48, [52, 60], 45, [48, 52]])), cThenA);
  assert.equal(said(strikes(0, 2 * BEAT, 900, [[48, 52], [45, 48]])), cThenA);
  assert.equal(said(strikes(0, 240, 200, [33, 36, 33, 40, 41, 45, 41, 48])), `0:Am ${2 * BEAT}:F`);
  const right = (step, list) => strikes(0, step, step, list, 'R');
  assert.equal(said(strikes(0, BEAT, 440, [33, 48, 41, 57]), right(BEAT, [72, 69, 65, 69])), `0:Am ${2 * BEAT}:F`);
  // A bass that goes up in half notes is no broken chord, nor is one that is struck again and again, alone or in octaves.
  assert.equal(said(strikes(0, 2 * BEAT, 900, [36, 45]), right(240, [72, 76, 79, 76, 81, 84, 88, 84])), cThenA);
  assert.equal(said(strikes(0, 240, 200, [36, 36, 36, 36, 45, 45, 45, 45]), right(2 * BEAT, [[64, 72], [64, 72]])), cThenA);
  assert.equal(said(strikes(0, 240, 200, [36, 48, 36, 48, 33, 45, 33, 45]), right(BEAT, [76, 72, 76, 72])), cThenA);
  // Each with a chord of the right hand on it, two notes are two basses. And after one with a chord the hand comes down to the next.
  assert.equal(said(strikes(0, BEAT, 440, [36, 41]), right(BEAT, [[60, 64], [65, 69]]), 2), `0:C ${BEAT}:F`);
  assert.equal(said(strikes(0, 240, 200, [48, 52, 45, 48]), right(240, [null, [60, 64, 67], null, [57, 60, 64]]), 2), `0:C ${BEAT}:Am`);
});

test('the keynote alone is the chord of the key, and any other note alone is none', () => {
  const last = (keys, key) => labels(makeSong([
    ...chord(0, BAR, [48, 52, 55]), ...chord(BAR, BAR, [43, 47, 50, 53]), ...chord(2 * BAR, BAR, keys),
  ], { key }));
  const inC = { tonic: 'C', mode: 'major', accidentals: 0 };
  assert.equal(last([36, 48], inC), `0:C ${BAR}:G7 ${2 * BAR}:C`);
  assert.equal(last([36, 48], { tonic: 'C', mode: 'minor', accidentals: -3 }), `0:C ${BAR}:G7 ${2 * BAR}:Cm`);
  assert.equal(last([40, 52], inC), `0:C ${BAR}:G7 ${2 * BAR}:N.C.`, 'E in C major');
  const fifth = makeSong([...chord(0, BAR, [41, 45, 48]), ...chord(BAR, BAR, [31, 43])], { key: inC });
  assert.equal(labels(fifth), `0:F ${BAR}:G`, 'the fifth above it, as at a half close');
  assert.equal(last([36, 48], null), `0:C ${BAR}:G7 ${2 * BAR}:N.C.`, 'key not known');
  // It is alone in its bar also when the player is an eighth of a beat early with the chord after it.
  const early = makeSong([
    ...chord(0, BAR, [43, 47, 50, 53]), ...chord(BAR, BAR, [36, 48]), ...chord(2 * BAR - 60, BAR, [43, 47, 50, 53]),
  ], { key: inC });
  assert.equal(labels(early), `0:G7 ${BAR}:C ${2 * BAR}:G7`);
  const late = makeSong([...chord(0, BAR + 60, [50, 53, 57]), ...chord(BAR, BAR, [36, 48])], { key: inC });
  assert.equal(labels(late), `0:Dm ${BAR}:C`, 'or late with letting go of the chord before it');
});

test('a chord of the right hand under a held note of the melody is harmony up to its top', () => {
  // E is held over short chords of E, G and B flat: the B flat is the seventh of C7, not a note of the tune.
  const seventh = [64, 67, 70];
  const held = makeSong([...chord(0, BAR, [36, 43]), [0, BAR, 76, 'R'], ...strikes(BEAT, BEAT, 120, [seventh, seventh, seventh], 'R')]);
  assert.equal(labels(held), '0:C7');
});

test('a strike that comes a little early belongs to the beat it is meant for', () => {
  // Chords a 64th note before their bar lines, as in a performance.
  const early = [[48, 52, 55], [53, 57, 60], [55, 59, 62]].flatMap((keys, bar) => chord(Math.max(0, bar * BAR - 30), BAR - 60, keys));
  assert.equal(labels(makeSong(early)), `0:C ${BAR}:F ${2 * BAR}:G`);
  // So does a bass with its chord after it.
  const stride = [[48, [64, 67]], [41, [57, 60]]].flatMap(([low, high], bar) => [
    [Math.max(0, bar * BAR - 30), 200, low, 'L'], ...strikes(bar * BAR + BEAT, BEAT, 200, [high, null, high]),
  ]);
  assert.equal(labels(makeSong(stride)), `0:C ${BAR}:F`);
  // Where the song ends before that beat, there is no such beat, and no label comes after the end.
  const last = makeSong([...chord(0, 3 * BEAT - 60, [48, 52, 55]), ...chord(3 * BEAT - 20, 10, [53, 57, 60])]);
  assert.equal(last.endTick, 3 * BEAT - 10);
  assert.equal(labels(last), '0:C');
});

test('a pedal that comes up just after the bar line does not carry the old bass into the new chord', () => {
  // Legato pedalling as files have it: up two ticks after the bar line, down again two ticks later. Every chord has the bass note
  // of the one before it a third below its root: with that it would be another chord, C major seventh and E minor seventh.
  const song = makeSong([
    [0, BEAT, 36, 'L'],
    ...chord(BEAT, 3 * BEAT - 1, [52, 55, 60]),
    [BAR, BEAT, 40, 'L'],
    ...chord(BAR + BEAT, 3 * BEAT - 1, [52, 55, 59]),
    [2 * BAR, BEAT, 43, 'L'],
    ...chord(2 * BAR + BEAT, 3 * BEAT - 1, [50, 55, 59]),
  ], {
    pedal: [{ down: 4, up: BAR + 2 }, { down: BAR + 4, up: 2 * BAR + 2 }, { down: 2 * BAR + 4, up: 3 * BAR - 1 }],
  });
  assert.equal(labels(song), `0:C ${BAR}:Em ${2 * BAR}:G`);
});

test('a chord on the pickup beat is labelled, and labels follow the bars after it', () => {
  const song = makeSong(
    [
      [0, 240, 43, 'L'], ...chord(0, 240, [59, 62, 67], 'R'), ...chord(BEAT, BAR, [48, 52, 55]),
      ...chord(BEAT + BAR, 3 * BEAT, [45, 48, 52]), ...chord(BEAT + BAR + 3 * BEAT, BEAT, [41, 45, 48]),
    ],
    { timeSignatures: [{ tick: 0, num: 1, den: 4 }, { tick: BEAT, num: 4, den: 4 }] },
  );
  assert.equal(labels(song), `0:G ${BEAT}:C ${BEAT + BAR}:Am ${BEAT + BAR + 3 * BEAT}:F`);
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
  // This is the test that holds the labelling to what it was, tie for tie and tick for tick: a
  // song is made again from its file at every visit, and whoever practises it finds it as it was
  // only if a change here changes nothing. The checksum is that of the summary of all 400 songs.
  // Where a change is meant to change some of them, compare the songs one by one with those of
  // the code before it, and record a new checksum when nothing else is different.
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
    hash.digest('hex'), '2c39aa1b0152c89b891447581b2420b238a438fc4193927ec24157707fbeaa36', 'the songs made of 400 random files',
  );
});

test('a song without notes has no chords, and labelling leaves the song alone', () => {
  assert.deepEqual(labelChords(makeSong([], { endTick: 4 * BAR })), []);
  const song = sampleSong();
  const before = JSON.stringify(song);
  labelChords(song);
  assert.equal(JSON.stringify(song), before);
});

// The labels of a song, and what they cost. That is processor time rather than the clock: a busy
// machine must not fail a test.
function timedLabels(song) {
  const used = () => {
    const { user, system } = process.cpuUsage();
    return (user + system) / 1000;
  };
  const start = used();
  const labels = labelChords(song);
  return { labels, ms: used() - start };
}

test('labelling a long, dense song stays quick', { timeout: 60000 }, () => {
  const notes = [];
  for (let beat = 0; beat < 8000; beat++) {
    const root = 36 + ((beat >> 2) * 5) % 12;
    notes.push(...chord(beat * BEAT, BEAT, [root, root + 12, root + 16, root + 19]));
    for (let i = 0; i < 4; i++) notes.push([beat * BEAT + i * 120, 4 * BAR, 72 + ((beat + i) % 17), 'R']); // long overlapping notes
  }
  const song = makeSong(notes, { pedal: [{ down: 0, up: 8000 * BEAT }] });
  const { labels, ms } = timedLabels(song);
  assert.ok(labels.length > 1000, `${labels.length} labels`);
  assert.ok(ms < 5000, `took ${ms.toFixed(0)} ms of processor time`);
});

test('bars as long as a file can have them take about as long to label as others', { timeout: 60000 }, () => {
  // The right hand leaps to and fro between two keys, then between two others, and so on. Each key
  // comes back once and then not for long, and no other is ever a step away.
  const notes = Array.from({ length: 50000 }, (_, i) => [i * 31, 20, 21 + 6 * (Math.floor(i / 4) % 15) + 3 * (i % 2), 'R']);
  const msInBarsOf = (num, den) => {
    const song = makeSong(notes, { timeSignatures: [{ tick: 0, num, den }] });
    return Math.min(timedLabels(song).ms, timedLabels(song).ms, timedLabels(song).ms);
  };
  const short = msInBarsOf(4, 4);
  const long = msInBarsOf(255, 1);
  assert.ok(long < 2 * short + 50, `${long.toFixed(0)} ms of processor time for bars of 255/1, ${short.toFixed(0)} for bars of 4/4`);
});

// --------------------------------------------------- encode and decode

test('encodeSong gives the documented compact form, fields in a fixed order', () => {
  const song = makeSong([[480, 240, 69, 'R', 96], [480, 1919, 41, 'L', 80], [480, 1919, 48, 'L', 80]], {
    id: 'tiny',
    title: 'Tiny',
    artist: 'Me',
    credit: 'By hand',
    tempo: [{ tick: 0, bpm: 116 }],
    timeSignatures: [{ tick: 0, num: 1, den: 4 }, { tick: 480, num: 4, den: 4 }],
    key: { tonic: 'F', mode: 'major', accidentals: -1 },
    sections: [{ label: 'Part A', tick: 0 }],
    pedal: [{ down: 500, up: 2000 }],
    chords: [{ tick: 480, symbol: 'F' }],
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
    key: { tonic: 'F', mode: 'major', accidentals: -1 },
    sections: [[0, 'Part A']],
    pedal: [[500, 2000]],
    chords: [[480, 'F']],
    notes: { R: [[480, 240, 69, 96]], L: [[480, 1919, 41, 80], [480, 1919, 48, 80]] },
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
  throwsInvalid(() => decodeSong({ ...base, key: { tonic: 'F', mode: 'major' } }), /the key has no "accidentals"/, 'short key');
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
    'key as text': (o) => { o.key = 'F major'; },
    'key as a list': (o) => { o.key = ['F', 'major', -1]; },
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
    'note row too short': (o) => { o.notes.R[0] = [0, 240, 60]; },
    'note row too long': (o) => { o.notes.R[0] = [0, 240, 60, 80, 1]; },
    'note row as an object': (o) => { o.notes.R[0] = { tick: 0, dur: 240, midi: 60, vel: 80 }; },
    'note at a negative tick': (o) => { o.notes.L[0][0] = -1; },
    'note at a fractional tick': (o) => { o.notes.L[0][0] = 0.5; },
    'note tick as text': (o) => { o.notes.L[0][0] = '0'; },
    'note of no length': (o) => { o.notes.L[0][1] = 0; },
    'note of negative length': (o) => { o.notes.L[0][1] = -5; },
    'note below the piano': (o) => { o.notes.L[0][2] = 20; },
    'note above the piano': (o) => { o.notes.R[0][2] = 109; },
    'note between keys': (o) => { o.notes.R[0][2] = 60.5; },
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

// ------------------------------------------------------- a whole song

// "The Entertainer" (songs/README.md). The numbers below were counted in its MIDI file by a reader written for that alone, and the
// harmony was read in the score. It is made in every test anew: a fault in the making fails these tests and leaves the others be.
const wholeSong = () => songFrom(readFileSync(SONG_FILE));

test('a whole song has the shape of its MIDI file', () => {
  const song = wholeSong();
  assert.deepEqual([song.id, song.title, song.artist, song.credit], ['the-entertainer', 'The Entertainer', '', '']);
  assert.equal(song.ppq, 480);
  assert.deepEqual(song.tempo, [{ tick: 0, bpm: 116 }]);
  assert.deepEqual(song.timeSignatures, [{ tick: 0, num: 1, den: 4 }, { tick: 480, num: 4, den: 4 }]);
  assert.deepEqual(song.key, { tonic: 'Db', mode: 'major', accidentals: -5 });
  assert.equal(song.notes.filter((note) => note.hand === 'R').length, 1373, 'right-hand notes');
  assert.equal(song.notes.filter((note) => note.hand === 'L').length, 1208, 'left-hand notes');
  assert.equal(song.notes.length, 2581);
  assert.equal(song.endTick, 142500);
  assert.equal(song.pedal.length, 18, 'the pedal is written into the track of either hand, and is one pedal');
  assert.equal(songBars(song).length, 75, 'a pickup bar and 74 bars');
  const lowest = Math.min(...song.notes.map((note) => note.midi));
  const highest = Math.max(...song.notes.map((note) => note.midi));
  assert.deepEqual([lowest, highest], [30, 91], 'G flat 1 to G6');
  assert.deepEqual(decodeSong(JSON.parse(JSON.stringify(encodeSong(song)))), song, 'and it survives being written down');
});

test('a whole song has the ten sections its file marks', () => {
  const song = wholeSong();
  assert.deepEqual(
    song.sections.map((section) => section.label),
    ['Part A', 'Part A', 'Part B', 'Part B', 'Part A', 'Trio', 'Trio', 'Bridge', 'Part C', 'Part C'],
  );
  assert.deepEqual(
    song.sections.map((section) => section.tick), [0, 15840, 31200, 46560, 61920, 77280, 92640, 108000, 111840, 127200],
  );
  // Every section starts on a bar line.
  for (const { tick } of song.sections) assert.ok(tick === 0 || (tick - 480) % 1920 === 0);
});

test('the chord labels of a whole song are the harmony of its score', () => {
  // Every strain as the score has it, a chord to a beat: there it is in C and two of its bars are one here, where it is in D flat. It is
  // played from each of the bars named before it, and has the same names every time. A dot is a beat about which nothing is said: the
  // score has another chord there than the label, as a rule one that lasts no longer than a beat.
  const strains = [
    // In the fourth bar the bass walks up from A flat to C, in the seventh down from D flat to A.
    [[1, 9, 33], '. . Gb Db | Db Ab7 Db Db | Db . Gb . | Eb7 Eb7 Ab7 Ab7 | . Db7 Gb Db | Db Ab7 Db Db | Db . Gb Gbm | Db Ab Db Db'],
    [[17, 25], 'Db Db Db Db | Gb . Db Db | Db Db Db Db | Ab Eb7 Ab Ab | Db Db Db Db | Gb . . Db7 | Gb Gdim7 Db Db | Eb7 Ab7 Db Db'],
    [[41, 49], 'Gb Gb B B | Ebm Ebm Abm Abm | Abm Abm . . | F7 F7 Bbm . | Gb Gb B B | Ebm Ebm Abm Abm | Abm Abm . D7 | Gb . Gb Gb'],
    [[57], 'Gb Gdim7 Db Db | Eb7 Ab7 Db Db'],
    [[59, 67], 'Ebm Ebm Ebm Ebm | Db Db Db Db | Ab7 Ab7 Ab7 Ab7 | Edim7 Edim7 Db Db'],
    [[63, 71], 'Ebm Ebm Ebm Ebm | Db Db Db Db | . . Db Db | Eb7 Ab7 Db Db'],
  ];
  const song = wholeSong();
  assert.deepEqual(song.chords[0], { tick: 0, symbol: 'Ab' }, 'the pickup');
  const at = (tick) => song.chords[countWhile(song.chords, (chord) => chord.tick <= tick) - 1].symbol;
  let said = 0;
  for (const [starts, harmony] of strains) {
    const bars = harmony.split(' | ').map((bar) => bar.split(' '));
    for (const start of starts) {
      const found = bars.map((beats, bar) => beats.map((symbol, beat) => (
        symbol === '.' ? '.' : at(480 + (start - 1 + bar) * 1920 + beat * 480)
      )));
      assert.deepEqual(found, bars, `the strain that begins in bar ${start}`);
      said += bars.flat().filter((symbol) => symbol !== '.').length;
    }
  }
  assert.equal(said, 258, 'beats of the 296 after the pickup');
  song.chords.forEach(({ tick, symbol }, i) => {
    assert.ok(tick % 480 === 0, 'every label is on a beat');
    assert.ok(/^[A-G]b?(m|dim|maj)?[79]?$/.test(symbol), `plain symbols in a flat key: ${symbol}`);
    if (i > 0) assert.notEqual(symbol, song.chords[i - 1].symbol);
  });
});

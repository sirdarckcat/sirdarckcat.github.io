// Unit tests for note names, keys and chord naming. Run with: node --test piano/tests/theory.test.mjs
import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChart } from '../chart.js';
import {
  CHORD_QUALITIES,
  NOTE_NAMES,
  chordFitter,
  chordSymbol,
  isBlackKey,
  keyFromSignature,
  keyPrefersFlats,
  midiToFreq,
  nameIn,
  noteName,
  parseChord,
  pitchClass,
  raisedInPiece,
  symbolIn,
  transposeKey,
  transposeSymbol,
} from '../theory.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

const SONG = songFrom(fs.readFileSync(SONG_FILE)); // in D flat major
// Ten beats made up by hand, each with a chord and one key of it, in B flat minor: The Entertainer has no part in minor.
const MINOR_BEATS = [
  ['Bbm', 58], ['F/A', 57], ['Db', 61], ['Eb', 63], ['Cdim', 60], ['Ebm', 63], ['Gb', 54], ['Fm', 60], ['Bbm/F', 53], ['F', 53],
];
const IN_MINOR = {
  title: 'In minor',
  ppq: 480,
  key: { tonic: 'Bb', mode: 'minor', accidentals: -5 },
  chords: MINOR_BEATS.map(([symbol], beat) => ({ tick: 480 * beat, symbol })),
  notes: MINOR_BEATS.map(([, midi], beat) => ({ tick: 480 * beat, dur: 400, midi, hand: 'L', vel: 80 })),
};

const close = (actual, expected, tolerance, label) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} is not within ${tolerance} of ${expected}`);
};

// ------------------------------------------------------------ pitches

test('midiToFreq follows equal temperament', () => {
  assert.equal(midiToFreq(69), 440);
  close(midiToFreq(60), 261.6256, 1e-3, 'middle C');
  close(midiToFreq(21), 27.5, 1e-9, 'A0');
  close(midiToFreq(108), 4186.009, 1e-3, 'C8');
  assert.equal(midiToFreq(69, 442), 442);
  close(midiToFreq(81, 415), 830, 1e-9, 'A5 at baroque pitch');
  close(midiToFreq(69.5), 452.893, 1e-3, 'a quarter tone sharp');
});

test('pitchClass counts from C and copes with negative and fractional numbers', () => {
  assert.equal(pitchClass(60), 0);
  assert.equal(pitchClass(70), 10);
  assert.equal(pitchClass(21), 9);
  assert.equal(pitchClass(0), 0);
  assert.equal(pitchClass(-1), 11);
  assert.equal(pitchClass(-12), 0);
  assert.equal(pitchClass(60.4), 0);
  assert.equal(pitchClass(60.6), 1);
});

test('isBlackKey knows the keyboard', () => {
  const black = [];
  for (let midi = 60; midi < 72; midi++) if (isBlackKey(midi)) black.push(midi);
  assert.deepEqual(black, [61, 63, 66, 68, 70]);
  let count = 0;
  for (let midi = 21; midi <= 108; midi++) if (isBlackKey(midi)) count++;
  assert.equal(count, 36, 'a piano has 36 black keys');
  assert.equal(isBlackKey(21), false);
  assert.equal(isBlackKey(22), true);
});

// ---------------------------------------------------------- note names

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const SIGNATURES = Array.from({ length: 15 }, (_, i) => i - 7); // seven flats to seven sharps
const ALL_KEYS = SIGNATURES.flatMap((accidentals) => [false, true].map((minor) => keyFromSignature(accidentals, minor)));
const PIANO = Array.from({ length: 128 }, (_, midi) => midi);
const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] }; // in semitones above the tonic
const pitchOf = (name) => parseChord(name).root;
// The twelve names of a key, from C up.
const octaveIn = (key, names) => Array.from({ length: 12 }, (_, pc) => noteName(60 + pc, { key, names, octave: false })).join(' ');

test('noteName names every key of the piano, with or without the octave', () => {
  assert.equal(noteName(70), 'Bb4');
  assert.equal(noteName(66), 'F#4');
  assert.equal(noteName(70, { octave: false }), 'Bb');
  assert.equal(noteName(60), 'C4');
  assert.equal(noteName(21), 'A0');
  assert.equal(noteName(108), 'C8');
  assert.equal(noteName(0), 'C-1');
  assert.equal(noteName(127), 'G9');
  assert.equal(noteName(59), 'B3');
  assert.equal(noteName(10, { octave: false }), 'Bb', 'a pitch class works as well as a key');
  assert.equal(noteName(59.6), 'C4', 'to the nearest key');
});

test('a note of the scale is written as the key signature writes it, any other as the degree it alters', () => {
  const spelled = {
    'C major': 'C C# D Eb E F F# G Ab A Bb B',
    'G major': 'C C# D Eb E F F# G G# A Bb B',
    'D major': 'C C# D D# E F F# G G# A Bb B',
    'F major': 'C Db D Eb E F F# G Ab A Bb B',
    'Bb major': 'C Db D Eb E F Gb G Ab A Bb B',
    'Gb major': 'C Db D Eb E F Gb G Ab A Bb Cb',
    'Cb major': 'C Db D Eb Fb F Gb G Ab A Bb Cb',
    'F# major': 'C C# D D# E E# F# G G# A A# B',
    'C# major': 'B# C# D D# E E# F# G G# A A# B',
    'A minor': 'C C# D D# E F F# G G# A Bb B',
    'E minor': 'C C# D D# E F F# G G# A A# B',
    'F# minor': 'C C# D D# E F F# G G# A A# B',
    'D minor': 'C C# D Eb E F F# G G# A Bb B',
    'G minor': 'C C# D Eb E F F# G Ab A Bb B',
    'C minor': 'C Db D Eb E F F# G Ab A Bb B',
    'Bb minor': 'C Db D Eb E F Gb G Ab A Bb B',
    'Eb minor': 'C Db D Eb E F Gb G Ab A Bb Cb',
    'D# minor': 'C C# D D# E E# F# G G# A A# B',
  };
  for (const [title, names] of Object.entries(spelled)) {
    const [tonic, mode] = title.split(' ');
    assert.equal(octaveIn({ tonic, mode }), names, title);
  }
  // No key at all, and one that has no signature, are spelled as C major. So is what is no key but its name, or anything else.
  for (const none of [null, undefined, { tonic: 'Fb', mode: 'major' }, { tonic: 'H', mode: 'minor' }, {}, 'Bb', 7, true]) {
    assert.equal(octaveIn(none), spelled['C major'], JSON.stringify(none));
    assert.equal(chordSymbol(10, 'm7', { key: none, bass: 1 }), 'Bbm7/Db', JSON.stringify(none));
  }
});

test('the same rule worked out from the key signature, in all thirty keys', () => {
  const alter = { flat: { '#': '', '': 'b' }, sharp: { b: '', '': '#' } }; // a sign that is missing here would be a double one
  for (const key of ALL_KEYS) {
    const title = `${key.tonic} ${key.mode}`;
    // The signature gives every letter its sign: flats come in the order B E A D G C F, sharps the other way round.
    const order = key.accidentals < 0 ? 'BEADGCF' : 'FCGDAEB';
    const signed = order.slice(0, Math.abs(key.accidentals));
    const scale = LETTERS.map((letter) => letter + (signed.includes(letter) ? (key.accidentals < 0 ? 'b' : '#') : ''));
    const wanted = new Map(scale.map((name) => [pitchOf(name), name]));
    const from = LETTERS.indexOf(key.tonic[0]);
    const degree = (number) => scale[(from + number - 1) % 7];
    const altered = key.mode === 'major'
      ? [[1, 'sharp'], [3, 'flat'], [4, 'sharp'], [6, 'flat'], [7, 'flat']]
      : [[2, 'flat'], [3, 'sharp'], [4, 'sharp'], [6, 'sharp'], [7, 'sharp']];
    for (const [number, way] of altered) {
      const name = degree(number);
      const pc = pitchClass(pitchOf(name) + (way === 'sharp' ? 1 : -1));
      const sign = alter[way][name.slice(1)];
      const white = LETTERS.find((letter) => pitchOf(letter) === pc);
      wanted.set(pc, white || `${name[0]}${sign}`);
    }
    assert.equal(wanted.size, 12, title);
    for (let pc = 0; pc < 12; pc++) assert.equal(noteName(pc, { key, octave: false }), wanted.get(pc), `${title}, ${pc}`);
  }
});

test('in every key each key of the piano has one name, that name is its pitch, and nothing takes two signs', () => {
  for (const key of [null, ...ALL_KEYS]) {
    for (const midi of PIANO) {
      const name = noteName(midi, { key, octave: false });
      assert.match(name, /^[A-G][#b]?$/);
      assert.equal(pitchOf(name), midi % 12);
      assert.equal(name, noteName(midi % 12, { key, octave: false }), 'the same in every octave');
      if (isBlackKey(midi)) assert.equal(name.length, 2, 'a black key has a sign');
    }
  }
});

test('a key with a list of its own of what it raises has other names for the black keys outside its scale, and for no others', () => {
  const inG = (raised) => octaveIn({ tonic: 'G', mode: 'major', raised });
  assert.equal(inG([1, 3, 6, 8, 10]), 'C C# D D# E F F# G G# A A# B', 'the F stays: a white key has its plain name');
  assert.equal(inG([]), 'C Db D Eb E F F# G Ab A Bb B', 'and so does the F sharp of the scale');
  assert.equal(octaveIn({ tonic: 'G', mode: 'major' }), 'C C# D Eb E F F# G G# A Bb B', 'the usual names are what they were');
  assert.equal(octaveIn({ tonic: 'F', mode: 'minor', raised: [1] }, 'solfege'), 'Do Reb Re Mib Mi Fa Fa# Sol Lab La Sib Si');
  for (const key of ALL_KEYS) for (const raised of [[], [1, 3, 4, 6, 8, 9, 10, 11]]) {
    const usual = octaveIn(key).split(' ');
    octaveIn({ ...key, raised }).split(' ').forEach((name, pc) => {
      const isOutside = isBlackKey(pc) && !SCALES[key.mode].includes((pc - pitchOf(key.tonic) + 12) % 12);
      if (isOutside) assert.deepEqual([pitchOf(name), name[1]], [pc, raised.length ? '#' : 'b']);
      else assert.equal(name, usual[pc]);
    });
  }
});

test('what a piece strikes says which notes between the degrees of its key are raised', () => {
  const inG = (...hands) => raisedInPiece(keyFromSignature(1, false), hands);
  const RAISED_A = [1, 3, 6]; // the A sharp, beside the G sharp and the C sharp that are usual
  // Thirds and sixths that a hand strikes with a note of the scale.
  assert.deepEqual(inG([[66, 70, 73]]), RAISED_A, 'F# A# C#');
  assert.equal(inG([[67, 70, 74]]), null, 'G Bb D');
  assert.deepEqual([inG([[70, 78]]), inG([[70, 79]]), inG([[66, 82]])], [RAISED_A, null, RAISED_A], 'over the octave as well');
  assert.deepEqual([inG([[70, 73]]), inG([[68, 77]]), inG([[65, 70]]), inG([[70, 71]])], [null, null, null, null], 'A# C#, no third');
  // Steps of a semitone, in one hand.
  assert.deepEqual(inG([[70], [71]]), RAISED_A, 'up to B');
  assert.deepEqual([inG([[70], [69]]), inG([[70], [69, 71]]), inG([[70], [74], [71]]), inG([[70]], [[71]])], [null, null, null, null]);
  // The usual name stands until more than a quarter more speaks for the other one.
  const [flat, sharp] = [[67, 70], [66, 70]];
  const mixed = (flats, sharps) => inG([...Array(flats).fill(flat), [60], ...Array(sharps).fill(sharp)]);
  assert.deepEqual([mixed(4, 5), mixed(4, 6), mixed(8, 10), mixed(8, 11)], [null, RAISED_A, null, RAISED_A]);
  assert.deepEqual(inG([[65, 68, 72]]), [6], 'what is raised as a rule can be lowered: F Ab C');
  assert.deepEqual(inG([[65, 68, 72]], [[61], [60]]), [], 'and all of it');
  assert.deepEqual(raisedInPiece(keyFromSignature(-3, true), [[[51, 54, 57]]]), [4, 9, 11], 'Eb Gb A in C minor, for Eb F# A');
  for (const none of [null, { tonic: 'Fb', mode: 'major' }]) assert.equal(raisedInPiece(none, [[[66, 70, 73], [71]]]), null);
});

test('a piece raises the same degrees in whatever key it is played', () => {
  // F sharp major in C, and what else a tune may bring: thirds of every kind, and steps up and down.
  const strikes = [[66, 70, 73], [66, 70], [67], [63, 67], [64], [68, 71], [69], [62, 70], [71], [61, 64], [60]];
  for (const minor of [false, true]) {
    const lists = SIGNATURES.map((accidentals) => {
      const key = keyFromSignature(accidentals, minor);
      return raisedInPiece(key, [strikes.map((keys) => keys.map((midi) => midi + pitchOf(key.tonic)))]);
    });
    assert.notEqual(lists[0], null);
    for (const list of lists) assert.deepEqual(list, lists[0]);
  }
});

test('the number of the octave goes with the letter', () => {
  const gFlat = keyFromSignature(-6, false);
  const cSharp = keyFromSignature(7, false);
  assert.equal(noteName(59, { key: gFlat }), 'Cb4', 'the C flat below middle C');
  assert.equal(noteName(60, { key: gFlat }), 'C4');
  assert.equal(noteName(60, { key: cSharp }), 'B#3', 'middle C as a B sharp');
  assert.equal(noteName(59, { key: cSharp }), 'B3');
  assert.equal(noteName(61, { key: cSharp }), 'C#4');
  assert.equal(noteName(11, { key: gFlat }), 'Cb0');
  // Read back: the letter's octave, and the sign on top.
  for (const key of ALL_KEYS) for (const midi of PIANO) {
    const [, letter, sign, octave] = /^([A-G])([#b]?)(-?\d+)$/.exec(noteName(midi, { key }));
    assert.equal(12 * (Number(octave) + 1) + pitchOf(letter) + (sign === '#' ? 1 : sign === 'b' ? -1 : 0), midi);
  }
});

test('a song with five flats has the names everybody knows, and is spelled soundly in every transposition', () => {
  const names = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  assert.deepEqual([SONG.key.mode, IN_MINOR.key.mode], ['major', 'minor']);
  for (const song of [SONG, IN_MINOR]) {
    assert.equal(song.key.accidentals, -5);
    for (const midi of PIANO) assert.equal(noteName(midi, { key: song.key }), `${names[midi % 12]}${Math.floor(midi / 12) - 1}`);
    for (let transpose = -12; transpose <= 12; transpose++) {
      const what = `${song.title} transposed by ${transpose}`;
      const { song: { key }, steps } = buildChart(song, { transpose });
      const called = new Map();
      for (const midi of PIANO) {
        const name = noteName(midi, { key, octave: false });
        assert.match(name, /^[A-G][#b]?$/, `${what}: no double sign`);
        if (!called.has(midi % 12)) called.set(midi % 12, name);
        assert.equal(called.get(midi % 12), name, `${what}: one name for a key`);
      }
      // The scale of the song is seven different letters: no two keys beside each other share one.
      const scale = SCALES[key.mode].map((above) => called.get((pitchOf(key.tonic) + above) % 12)[0]);
      assert.equal(new Set(scale).size, 7, what);
      assert.ok(steps.every((step) => step.notes.every((note) => called.has(pitchClass(note.midi)))));
    }
  }
});

test('Do Re Mi: the same names in fixed do, wherever the key is', () => {
  assert.deepEqual([...NOTE_NAMES], ['letters', 'solfege']);
  assert.ok(Object.isFrozen(NOTE_NAMES));
  const bFlatMinor = keyFromSignature(-5, true);
  assert.equal(octaveIn(bFlatMinor, 'solfege'), 'Do Reb Re Mib Mi Fa Solb Sol Lab La Sib Si');
  assert.equal(octaveIn(keyFromSignature(6, false), 'solfege'), 'Do Do# Re Re# Mi Mi# Fa# Sol Sol# La La# Si');
  assert.equal(noteName(70, { key: bFlatMinor, names: 'solfege' }), 'Sib4');
  assert.equal(noteName(59, { key: keyFromSignature(-6, false), names: 'solfege' }), 'Dob4');
  assert.equal(noteName(0, { names: 'solfege' }), 'Do-1');
  const syllables = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
  for (const key of ALL_KEYS) for (const midi of PIANO) {
    const inLetters = noteName(midi, { key });
    const wanted = syllables[inLetters[0]] + inLetters.slice(1);
    assert.equal(noteName(midi, { key, names: 'solfege' }), wanted);
    assert.equal(nameIn(inLetters, 'solfege'), wanted);
    assert.equal(noteName(midi, { key, names: 'letters' }), inLetters);
  }
  assert.equal(noteName(70, { names: 'doremi' }), 'Bb4', 'anything else is letters');
});

test('nameIn and symbolIn translate what is kept in letters, and leave everything else as it is', () => {
  assert.equal(nameIn('Bb', 'solfege'), 'Sib');
  assert.equal(nameIn('Bb', 'letters'), 'Bb');
  assert.equal(nameIn('F#', 'solfege'), 'Fa#');
  assert.equal(nameIn('G', 'solfege'), 'Sol');
  assert.equal(nameIn('C-1', 'solfege'), 'Do-1');
  for (const other of ['', 'H', 'c', 'Bbb', 'Bridge', 'A minor', 'Do']) assert.equal(nameIn(other, 'solfege'), other);
  assert.equal(nameIn(undefined, 'solfege'), undefined);
  const symbols = {
    'Bbm7/F': 'Sibm7/Fa', 'Gb': 'Solb', 'C#m7b5': 'Do#m7b5', 'A7sus4/D': 'La7sus4/Re', 'Ebmaj9': 'Mibmaj9', 'Gdim/Bb': 'Soldim/Sib',
    'Cadd9': 'Doadd9', 'Baug/D#': 'Siaug/Re#', 'F5': 'Fa5', 'E6': 'Mi6', 'N.C.': 'N.C.',
  };
  for (const [symbol, wanted] of Object.entries(symbols)) {
    assert.equal(symbolIn(symbol, 'solfege'), wanted);
    assert.equal(symbolIn(symbol, 'letters'), symbol);
  }
  for (const other of ['', 'Chorus', 'Cfoo', 'C/H', 'Do', 'Am / C', ' C']) assert.equal(symbolIn(other, 'solfege'), other);
  assert.equal(symbolIn(null, 'solfege'), null);
  // Every symbol there can be: the root and the bass, and nothing of the quality.
  for (const quality of CHORD_QUALITIES) for (const root of LETTERS) for (const bass of ['', ...LETTERS]) {
    const symbol = `${root}b${quality}${bass ? `/${bass}#` : ''}`;
    const wanted = `${nameIn(root, 'solfege')}b${quality}${bass ? `/${nameIn(bass, 'solfege')}#` : ''}`;
    assert.equal(symbolIn(symbol, 'solfege'), wanted);
  }
});

test('symbolIn with a key calls the root and the bass what noteName calls these keys', () => {
  const cSharpMinor = keyFromSignature(4, true);
  const read = (symbol, key) => [symbolIn(symbol, 'letters', key), symbolIn(symbol, 'solfege', key)];
  // The third of G# is B#, and in C sharp minor that key is called C everywhere else.
  assert.equal(noteName(60, { key: cSharpMinor }), 'C4');
  assert.deepEqual(read('G#/B#', cSharpMinor), ['G#/C', 'Sol#/Do']);
  assert.deepEqual(read('C#7/E#', keyFromSignature(3, true)), ['C#7/F', 'Do#7/Fa']);
  assert.deepEqual(read('Bbm', keyFromSignature(6, false)), ['A#m', 'La#m']);
  assert.deepEqual(read('Dbdim7', keyFromSignature(-1, true)), ['C#dim7', 'Do#dim7']);
  assert.deepEqual(read('B/D#', keyFromSignature(-6, true)), ['Cb/Eb', 'Dob/Mib']);
  assert.deepEqual(read('Gbmaj7/Bb', null), ['F#maj7/Bb', 'Fa#maj7/Sib'], 'no key: as in C major');
  for (const other of ['N.C.', '', 'Chorus', 'Do']) assert.deepEqual(read(other, cSharpMinor), [other, other]);
  // Every key of the piano in every key of music: another name at most, never another key, and nothing of the quality.
  for (const key of [...ALL_KEYS, null]) for (const symbol of ['Bbm7b5/F#', 'E6/G#', 'F#/B', 'Abadd9/Eb', 'C#m/D', 'B']) {
    const chord = parseChord(symbol);
    const called = symbolIn(symbol, 'letters', key);
    const wanted = [chord.root, chord.bass].filter((note) => note !== null).map((note) => noteName(note, { key, octave: false }));
    assert.deepEqual(parseChord(called), { ...chord, symbol: called });
    assert.equal(called, `${wanted[0]}${chord.quality}${wanted[1] ? `/${wanted[1]}` : ''}`);
    assert.equal(symbolIn(called, 'letters', key), called);
  }
});

test('no chord of a song calls a key by another name than the flags do, however it is transposed', () => {
  // In the key a song is written in, and in nearly every other, the chord names are what the song has. The others:
  const others = new Map([
    // A chord has flats in a key that has flats or no sign, and sharps in one that has sharps. But the keys just above the first and
    // the fourth note of a major scale are sharps, and here so is the one just below the third, which The Entertainer raises. It has
    // chords on all three (D7, Gdim7 and Edim7), and they fall on black keys in E flat, F, B flat and C major.
    [SONG, [
      '-10: Gbdim7', '-8: Gb7', '-8: Abdim7', '-3: Dbdim7', '-1: Gbdim7', '-1: Db7', '-1: Ebdim7',
      '2: Gbdim7', '4: Gb7', '4: Abdim7', '9: Dbdim7', '11: Gbdim7', '11: Db7', '11: Ebdim7',
    ]],
    // The chord on the fifth note of a minor scale over its third: by the chord a B sharp and an E sharp, everywhere else a C
    // and an F, in C sharp minor and F sharp minor.
    [IN_MINOR, ['-9: G#/B#', '-4: C#/E#', '3: G#/B#', '8: C#/E#']],
  ]);
  for (const [song, expected] of others) {
    const respelled = [];
    for (let by = -12; by <= 12; by++) {
      const chart = buildChart(song, { transpose: by });
      const { key } = chart.song;
      const symbols = new Set(chart.steps.map((step) => step.chord));
      assert.ok(symbols.size >= 10 && !symbols.has(null), `${song.title}: every step has a chord`);
      for (const names of NOTE_NAMES) for (const symbol of symbols) {
        const { root, bass, quality } = parseChord(symbol);
        const name = (note) => noteName(note, { key, names, octave: false });
        assert.equal(symbolIn(symbol, names, key), `${name(root)}${quality}${bass === null ? '' : `/${name(bass)}`}`);
      }
      for (const symbol of symbols) if (symbolIn(symbol, 'letters', key) !== symbol) respelled.push(`${by}: ${symbol}`);
    }
    assert.deepEqual(respelled, expected, song.title);
  }
});

// --------------------------------------------------------------- keys

test('keyFromSignature names the major and the minor key of a signature', () => {
  assert.deepEqual(keyFromSignature(-5, true), { tonic: 'Bb', mode: 'minor', accidentals: -5 });
  assert.deepEqual(keyFromSignature(-5, false), { tonic: 'Db', mode: 'major', accidentals: -5 });
  assert.deepEqual(keyFromSignature(0, false), { tonic: 'C', mode: 'major', accidentals: 0 });
  assert.deepEqual(keyFromSignature(0, true), { tonic: 'A', mode: 'minor', accidentals: 0 });
  assert.deepEqual(keyFromSignature(3, true), { tonic: 'F#', mode: 'minor', accidentals: 3 });
  assert.deepEqual(keyFromSignature(7, false), { tonic: 'C#', mode: 'major', accidentals: 7 });
  assert.deepEqual(keyFromSignature(-7, true), { tonic: 'Ab', mode: 'minor', accidentals: -7 });
  for (const accidentals of [-8, 8, 1.5, NaN, '2']) assert.throws(() => keyFromSignature(accidentals, false), RangeError);
});

test('the minor key of every signature is three semitones below the major one', () => {
  for (let accidentals = -7; accidentals <= 7; accidentals++) {
    const major = parseChord(keyFromSignature(accidentals, false).tonic).root;
    const minor = parseChord(keyFromSignature(accidentals, true).tonic).root;
    assert.equal(pitchClass(major - 3), minor, `${accidentals} accidentals`);
    assert.equal(major, pitchClass(accidentals * 7), `${accidentals} accidentals: fifths from C`);
  }
});

test('transposeKey moves a key and picks the usual spelling', () => {
  const bbMinor = { tonic: 'Bb', mode: 'minor', accidentals: -5 };
  assert.deepEqual(transposeKey(bbMinor, 0), bbMinor);
  assert.deepEqual(transposeKey(bbMinor, 2), { tonic: 'C', mode: 'minor', accidentals: -3 });
  assert.deepEqual(transposeKey(bbMinor, 1), { tonic: 'B', mode: 'minor', accidentals: 2 });
  assert.deepEqual(transposeKey(bbMinor, -1), { tonic: 'A', mode: 'minor', accidentals: 0 });
  assert.deepEqual(transposeKey(bbMinor, 12), bbMinor);
  assert.deepEqual(transposeKey(bbMinor, -24), bbMinor);
  assert.deepEqual(transposeKey({ tonic: 'C', mode: 'major' }, 6), { tonic: 'Gb', mode: 'major', accidentals: -6 }, 'flats win the tie');
  assert.deepEqual(transposeKey({ tonic: 'C', mode: 'major' }, 7), { tonic: 'G', mode: 'major', accidentals: 1 });
  assert.deepEqual(
    transposeKey({ tonic: 'C#', mode: 'major' }, 0), { tonic: 'Db', mode: 'major', accidentals: -5 }, 'seven sharps are respelled',
  );
  assert.equal(transposeKey(null, 3), null);
  assert.equal(transposeKey({ tonic: 'H', mode: 'major' }, 3), null);
});

test('keyPrefersFlats follows the key signature', () => {
  assert.equal(keyPrefersFlats({ tonic: 'Bb', mode: 'minor' }), true);
  assert.equal(keyPrefersFlats({ tonic: 'F', mode: 'major' }), true);
  assert.equal(keyPrefersFlats({ tonic: 'D', mode: 'minor' }), true);
  assert.equal(keyPrefersFlats({ tonic: 'C', mode: 'minor' }), true);
  assert.equal(keyPrefersFlats({ tonic: 'G', mode: 'major' }), false);
  assert.equal(keyPrefersFlats({ tonic: 'E', mode: 'minor' }), false);
  assert.equal(keyPrefersFlats({ tonic: 'B', mode: 'major' }), false);
  assert.equal(keyPrefersFlats({ tonic: 'F#', mode: 'minor' }), false);
  assert.equal(keyPrefersFlats({ tonic: 'C', mode: 'major' }), true);
  assert.equal(keyPrefersFlats({ tonic: 'A', mode: 'minor' }), false);
  assert.equal(keyPrefersFlats(null), true);
  assert.equal(keyPrefersFlats(undefined), true);
});

// ------------------------------------------------------------- chords

test('the chord vocabulary is the one the app promises', () => {
  const promised = [
    '', 'm', '7', 'maj7', 'm7', 'm7b5', 'dim', 'dim7', 'aug', 'sus2', 'sus4', '7sus4', '6', 'm6', '9', 'm9', 'maj9', 'add9', '5',
  ];
  assert.deepEqual([...CHORD_QUALITIES].sort(), [...promised].sort());
  assert.ok(Object.isFrozen(CHORD_QUALITIES));
  assert.deepEqual(CHORD_QUALITIES.slice(0, 2), ['', 'm'], 'plain triads come first');
});

test('parseChord reads root, quality and slash bass', () => {
  assert.deepEqual(parseChord('Bbm'), {
    symbol: 'Bbm', root: 10, quality: 'm', intervals: [0, 3, 7], bass: null, pitchClasses: [10, 1, 5],
  });
  assert.deepEqual(parseChord('C'), { symbol: 'C', root: 0, quality: '', intervals: [0, 4, 7], bass: null, pitchClasses: [0, 4, 7] });
  assert.deepEqual(parseChord('F/A'), { symbol: 'F/A', root: 5, quality: '', intervals: [0, 4, 7], bass: 9, pitchClasses: [5, 9, 0] });
  assert.deepEqual(parseChord('C/D').pitchClasses, [0, 4, 7, 2], 'a bass note outside the chord sounds too');
  assert.deepEqual(parseChord('F#m7b5'), {
    symbol: 'F#m7b5', root: 6, quality: 'm7b5', intervals: [0, 3, 6, 10], bass: null, pitchClasses: [6, 9, 0, 4],
  });
  assert.deepEqual(parseChord('Cmaj9').intervals, [0, 4, 7, 11, 14]);
  assert.deepEqual(parseChord('Cmaj9').pitchClasses, [0, 4, 7, 11, 2]);
  assert.deepEqual(parseChord('Bb5'), { symbol: 'Bb5', root: 10, quality: '5', intervals: [0, 7], bass: null, pitchClasses: [10, 5] });
  assert.equal(parseChord('Ebdim7').quality, 'dim7');
  assert.equal(parseChord('G7sus4/D').bass, 2);
  assert.equal(parseChord('Cb').root, 11);
  assert.equal(parseChord('B#').root, 0);
});

test('parseChord reads every quality on every root in both spellings', () => {
  const flat = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const sharp = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  for (let root = 0; root < 12; root++) {
    for (const spelled of [flat, sharp]) {
      for (const quality of CHORD_QUALITIES) {
        const symbol = `${spelled[root]}${quality}`;
        const chord = parseChord(symbol);
        assert.ok(chord, symbol);
        assert.equal(chord.root, root, symbol);
        assert.equal(chord.quality, quality, symbol);
        assert.equal(chord.pitchClasses.length, chord.intervals.length, symbol);
      }
    }
  }
});

test('parseChord knows "no chord" and refuses what is not a chord symbol', () => {
  assert.deepEqual(parseChord('N.C.'), { symbol: 'N.C.', root: null, quality: null, intervals: [], bass: null, pitchClasses: [] });
  for (const text of [
    '', 'H', 'c', 'Cfoo', 'C/', 'C/H', 'C//E', 'Cm/E/G', 'NC', 'N.C', ' C', 'C ', 'Cmin', 'C13', null, undefined, 7, {},
  ]) {
    assert.equal(parseChord(text), null, `parseChord(${JSON.stringify(text)})`);
  }
});

// Twelve weights from pairs of a pitch class and its weight.
const weighted = (entries) => {
  const list = new Array(12).fill(0);
  for (const [pc, weight] of entries) list[pc] = weight;
  return list;
};
// The fit of one chord.
const chordFit = (weights, root, quality, bass = null) => {
  const fits = [];
  chordFitter([quality])(weights, bass, fits);
  return fits[root];
};

test('the fit of a chord says how well it explains weighted notes', () => {
  const cMajor = weighted([[0, 2], [4, 1], [7, 1]]);
  assert.equal(chordFit(cMajor, 0, ''), 1);
  close(chordFit(cMajor, 0, '', 0), 1.15, 1e-12, 'root in the bass');
  assert.equal(chordFit(cMajor, 0, '', 4), 1);
  assert.ok(chordFit(cMajor, 0, '7') < chordFit(cMajor, 0, ''), 'a seventh that is not there costs something');
  assert.ok(chordFit(cMajor, 9, 'm') < 0.6, 'A minor explains only part of it');
  assert.equal(chordFit(weighted([[0, 1], [7, 1]]), 0, ''), 1, 'a chord need not be all there');
  assert.equal(chordFit(new Array(12).fill(0), 0, ''), 0);
  assert.equal(chordFit(weighted([[0, 1], [6, 1]]), 0, ''), 0, 'as much unexplained as explained');
  assert.ok(chordFit(weighted([[1, 1], [6, 3]]), 0, '') < 0, 'nothing explained');
  // The seventh is named once it carries more than a tenth of what sounds.
  const seventh = (weight) => weighted([[0, 1], [4, 1], [7, 1], [10, weight]]);
  assert.ok(chordFit(seventh(0.3), 0, '') > chordFit(seventh(0.3), 0, '7'));
  assert.ok(chordFit(seventh(0.4), 0, '7') > chordFit(seventh(0.4), 0, ''));
  // The third that is not the chord's own counts half as much again as another note that is not in it.
  const withNote = (pc) => weighted([[0, 2], [7, 1], [pc, 1]]);
  close(chordFit(withNote(2), 0, ''), 0.5, 1e-12, 'a D in C major');
  close(chordFit(withNote(3), 0, ''), 0.375, 1e-12, 'an E flat in C major');
  close(chordFit(withNote(2), 0, 'm'), 0.5, 1e-12, 'a D in C minor');
  close(chordFit(withNote(4), 0, 'm'), 0.375, 1e-12, 'an E in C minor');
  // B, D and F over D are B diminished, and a diminished seventh once an A flat is heard with them, however lightly.
  const overD = (aFlat) => weighted([[11, 1], [2, 1], [5, 1], [8, aFlat]]);
  assert.ok(chordFit(overD(0), 11, 'dim', 2) > chordFit(overD(0), 2, 'dim7', 2));
  assert.ok(chordFit(overD(0.05), 2, 'dim7', 2) > chordFit(overD(0.05), 11, 'dim', 2));
});

test('chordFitter gives the fit of every chord at once', () => {
  // The definition, plainly: what is explained, less what is not, less what the quality costs, and the bass; and the other third.
  const costs = new Map(CHORD_QUALITIES.map((quality) => {
    const { root, pitchClasses } = parseChord(`C${quality}`);
    return [quality, 1 - chordFit(weighted(pitchClasses.map((pc) => [pc, 1])), root, quality)];
  }));
  assert.equal(costs.get(''), 0);
  assert.ok(costs.get('m7') > 0 && costs.get('m9') > costs.get('m7'), 'richer chords cost more');
  const plainly = (weights, root, quality, bass) => {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total === 0) return 0;
    const { intervals, pitchClasses } = parseChord(`C${quality}`);
    const explained = pitchClasses.reduce((sum, pc) => sum + weights[(root + pc) % 12], 0);
    const otherThird = weights[(root + (intervals.includes(3) ? 4 : 3)) % 12];
    return (2 * explained - 0.5 * otherThird) / total - 1 - costs.get(quality) + (bass === root ? 0.15 : 0);
  };
  // A small seeded generator, so that a failing case can be run again.
  let seed = 20240607;
  const random = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const few = ['m7b5', '', 'sus4'];
  const lists = [CHORD_QUALITIES, few, ['maj7']];
  // Weights of every kind: full, sparse, tiny next to huge, all alike, and none at all.
  const makers = [
    () => Array.from({ length: 12 }, () => random()),
    () => Array.from({ length: 12 }, () => (random() < 0.7 ? 0 : random() * 4)),
    () => Array.from({ length: 12 }, () => (random() < 0.5 ? random() * 1e-12 : random() * 1e9)),
    () => new Array(12).fill(0.1),
    () => new Array(12).fill(0),
    () => Array.from({ length: 12 }, (_, pc) => (pc === 3 ? 1e-300 : 0)),
  ];
  let compared = 0;
  for (const [m, make] of makers.entries()) {
    for (const qualities of lists) {
      const fit = chordFitter(qualities);
      for (let round = 0; round < 20; round++) {
        const weights = make();
        const bass = round % 5 === 0 ? null : Math.floor(random() * 12);
        const fits = new Float64Array(12 * qualities.length).fill(NaN);
        fit(weights, bass, fits);
        qualities.forEach((quality, q) => {
          for (let root = 0; root < 12; root++) {
            close(
              fits[12 * q + root], plainly(weights, root, quality, bass), 1e-12,
              `weights of kind ${m}, round ${round}, ${root} "${quality}"`,
            );
            compared++;
          }
        });
      }
    }
  }
  assert.equal(compared, makers.length * 20 * 12 * (CHORD_QUALITIES.length + few.length + 1));

  // The weights may be twelve of a longer list, and the fits may go to a plain list.
  const fit = chordFitter(few);
  const long = Array.from({ length: 48 }, () => random());
  const plain = [];
  fit(long, 7, plain, 24);
  assert.equal(plain.length, 36);
  const alone = [];
  fit(long.slice(24, 36), 7, alone);
  assert.deepEqual(plain, alone);
  // A fitter is used again and again: what it was given before leaves no trace.
  const silence = new Float64Array(36).fill(NaN);
  fit(new Array(12).fill(0), 0, silence);
  assert.deepEqual([...silence], new Array(36).fill(0));
  const again = new Float64Array(36);
  fit(long, 7, again, 24);
  assert.deepEqual([...again], plain);

  assert.throws(() => chordFitter(['', 'minor']), RangeError);
  assert.doesNotThrow(() => chordFitter([]));
});

test('chordSymbol writes the root, the quality and a slash bass', () => {
  assert.equal(chordSymbol(0, ''), 'C');
  assert.equal(chordSymbol(10, 'm'), 'Bbm');
  assert.equal(chordSymbol(10, 'm', { flats: false }), 'A#m');
  assert.equal(chordSymbol(6, 'm7b5', { flats: false }), 'F#m7b5');
  assert.equal(chordSymbol(5, '', { bass: 9 }), 'F/A');
  assert.equal(chordSymbol(65, '', { bass: 57 }), 'F/A', 'keys work as well as pitch classes');
  assert.equal(chordSymbol(10, 'm', { bass: 41 }), 'Bbm/F');
  assert.equal(chordSymbol(0, '', { bass: null }), 'C');
  assert.equal(chordSymbol(0, '', { bass: 0 }), 'C/C', 'a bass is written when it is given, the root included');
  assert.throws(() => chordSymbol(0, 'minor'), RangeError);
  assert.throws(() => chordSymbol(0, 'minor', { bass: 4 }), RangeError);
});

test('a slash bass is spelled as a note of its chord, whatever the key prefers', () => {
  // The dominant over its third, in the twelve keys: the third of A is C sharp, never D flat.
  const up = (symbol, flats) => Array.from({ length: 12 }, (_, semitones) => transposeSymbol(symbol, semitones, { flats })).join(' ');
  assert.equal(up('F/A', true), 'F/A Gb/Bb G/B Ab/C A/C# Bb/D B/D# C/E Db/F D/F# Eb/G E/G#');
  assert.equal(up('F/A', false), 'F/A F#/A# G/B G#/B# A/C# A#/D B/D# C/E C#/E# D/F# D#/G E/G#');
  // Minor thirds and fifths.
  assert.equal(up('Bbm/Db', true), 'Bbm/Db Bm/D Cm/Eb Dbm/Fb Dm/F Ebm/Gb Em/G Fm/Ab Gbm/A Gm/Bb Abm/Cb Am/C');
  assert.equal(up('Bbm/F', false), 'A#m/E# Bm/F# Cm/G C#m/G# Dm/A D#m/A# Em/B Fm/C F#m/C# Gm/D G#m/D# Am/E');
  // Sevenths: the seventh of D flat is C flat, and that of C is B flat among sharps too.
  assert.equal(chordSymbol(1, '7', { bass: 11 }), 'Db7/Cb');
  assert.equal(chordSymbol(0, '7', { bass: 10, flats: false }), 'C7/Bb');
  assert.equal(chordSymbol(6, 'maj7', { bass: 5, flats: false }), 'F#maj7/E#');
  // A diminished or an augmented fifth is written as a fifth, the diminished seventh as a seventh.
  assert.equal(chordSymbol(11, 'dim', { bass: 5 }), 'Bdim/F');
  assert.equal(chordSymbol(0, 'dim', { bass: 6, flats: false }), 'Cdim/Gb');
  assert.equal(chordSymbol(0, 'm7b5', { bass: 6, flats: false }), 'Cm7b5/Gb');
  assert.equal(chordSymbol(0, 'aug', { bass: 8 }), 'Caug/G#');
  assert.equal(chordSymbol(4, 'aug', { bass: 0 }), 'Eaug/B#');
  assert.equal(chordSymbol(11, 'dim7', { bass: 8, flats: false }), 'Bdim7/Ab');
  assert.equal(chordSymbol(0, '6', { bass: 9 }), 'C6/A', 'the same distance is a sixth in a chord with a perfect fifth');
  // Notes that are not in the chord are named by their interval as well.
  assert.equal(chordSymbol(11, '', { bass: 1 }), 'B/C#');
  assert.equal(chordSymbol(4, '', { bass: 6 }), 'E/F#');
  assert.equal(chordSymbol(8, '', { bass: 1 }), 'Ab/Db');
  assert.equal(chordSymbol(0, 'add9', { bass: 2 }), 'Cadd9/D');
  assert.equal(chordSymbol(0, '', { bass: 1, flats: false }), 'C/Db', 'a semitone above the root is a second, not the root sharpened');
  assert.equal(chordSymbol(4, 'm', { bass: 5 }), 'Em/F');
});

test('a bass that would take a double sharp or flat, or that the chord does not place, gets its plain name', () => {
  assert.equal(chordSymbol(3, '', { bass: 7, flats: false }), 'D#/G', 'the third of D sharp is F double sharp');
  assert.equal(chordSymbol(10, '', { bass: 2, flats: false }), 'A#/D');
  assert.equal(chordSymbol(6, 'm', { bass: 9 }), 'Gbm/A', 'the third of G flat minor is B double flat');
  assert.equal(chordSymbol(0, 'dim7', { bass: 9 }), 'Cdim7/A');
  // Six semitones over a perfect fifth: an augmented fourth or a diminished fifth, as the key has it.
  assert.equal(chordSymbol(0, '', { bass: 6 }), 'C/Gb');
  assert.equal(chordSymbol(0, '', { bass: 6, flats: false }), 'C/F#');
});

test('with a key, a root in its scale is written as the key signature writes it', () => {
  const gFlat = keyFromSignature(-6, false);
  const eFlatMinor = keyFromSignature(-6, true);
  // Six flats: the fourth degree of G flat major, the sixth of E flat minor, is C flat.
  assert.equal(chordSymbol(11, '', { key: gFlat }), 'Cb');
  assert.equal(chordSymbol(11, '', { key: eFlatMinor }), 'Cb');
  assert.equal(chordSymbol(11, '', { bass: 3, key: eFlatMinor }), 'Cb/Eb', 'and its third is E flat, not D sharp');
  assert.equal(chordSymbol(11, 'maj7', { bass: 10, key: gFlat }), 'Cbmaj7/Bb');
  // Seven flats add F flat; six sharps write E sharp, and seven B sharp.
  assert.deepEqual([4, 11].map((root) => chordSymbol(root, '', { key: keyFromSignature(-7, false) })), ['Fb', 'Cb']);
  assert.equal(chordSymbol(5, 'dim', { key: keyFromSignature(6, false) }), 'E#dim');
  assert.equal(chordSymbol(5, 'dim', { bass: 8, key: keyFromSignature(6, true) }), 'E#dim/G#');
  assert.deepEqual([0, 5].map((root) => chordSymbol(root, 'm', { key: keyFromSignature(7, false) })), ['B#m', 'E#m']);
  // A root outside the scale comes from the list the key prefers.
  assert.equal(chordSymbol(4, '', { key: eFlatMinor }), 'E', 'E is not in E flat minor, so it is not F flat');
  assert.equal(chordSymbol(11, '', { key: keyFromSignature(-5, true) }), 'B', 'nor is C flat in B flat minor');
  assert.equal(chordSymbol(0, '', { key: keyFromSignature(6, false) }), 'C');
  assert.equal(chordSymbol(1, '', { key: keyFromSignature(-6, false) }), 'Db');
  assert.equal(chordSymbol(1, '', { key: keyFromSignature(6, false) }), 'C#');
  // The key takes the place of `flats`; without a key, `flats` decides and the lists are all there is.
  assert.equal(chordSymbol(3, '', { key: keyFromSignature(2, false), flats: true }), 'D#', 'D major prefers sharps');
  assert.equal(chordSymbol(3, '', { key: null, flats: false }), 'D#');
  assert.equal(chordSymbol(11, ''), 'B');
  // A key that has no signature is no help.
  assert.equal(chordSymbol(11, '', { key: { tonic: 'Fb', mode: 'major' } }), 'B');
  assert.equal(chordSymbol(11, '', { key: { tonic: 'H', mode: 'major' } }), 'B');
  // transposeSymbol spells the same way.
  assert.equal(transposeSymbol('Gb', 5, { key: eFlatMinor }), 'Cb');
  assert.equal(transposeSymbol('F/A', 5, { key: eFlatMinor }), 'Bb/D');
  assert.equal(transposeSymbol('N.C.', 5, { key: eFlatMinor }), 'N.C.');
});

test('in keys of up to five flats or sharps the key names every root as the lists do', () => {
  for (let accidentals = -5; accidentals <= 5; accidentals++) {
    for (const minor of [false, true]) {
      const key = keyFromSignature(accidentals, minor);
      const flats = keyPrefersFlats(key);
      for (let root = 0; root < 12; root++) {
        const fromLists = chordSymbol(root, 'm', { bass: root + 7, flats });
        assert.equal(chordSymbol(root, 'm', { bass: root + 7, key }), fromLists, `${key.tonic} ${key.mode}`);
      }
    }
  }
});

test('every symbol chordSymbol writes reads back as the chord it was given', () => {
  const keys = [-7, -6, -5, 0, 5, 6, 7].flatMap((accidentals) => [false, true].map((minor) => keyFromSignature(accidentals, minor)));
  const spellings = [{ flats: true }, { flats: false }, ...keys.map((key) => ({ key }))];
  for (const quality of CHORD_QUALITIES) {
    for (let root = 0; root < 12; root++) {
      for (const spelling of spellings) {
        for (const bass of [null, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
          // parseChord reads names with one sharp or flat at most, so this covers the spelling too.
          const symbol = chordSymbol(root, quality, { bass, ...spelling });
          const read = parseChord(symbol) ?? {};
          assert.deepEqual([read.root, read.quality, read.bass], [root, quality, bass], symbol);
        }
      }
    }
  }
});

test('transposeSymbol moves root and bass and keeps the quality', () => {
  assert.equal(transposeSymbol('Bbm', 2), 'Cm');
  assert.equal(transposeSymbol('F/A', 1), 'Gb/Bb');
  assert.equal(transposeSymbol('F/A', 1, { flats: false }), 'F#/A#');
  assert.equal(transposeSymbol('Cmaj7', -1), 'Bmaj7');
  assert.equal(transposeSymbol('C', 25), 'Db');
  assert.equal(transposeSymbol('C', -13), 'B');
  assert.equal(transposeSymbol('Ebm7b5', 3), 'Gbm7b5');
  assert.equal(transposeSymbol('A#m', 0), 'Bbm', 'no semitones respells');
  assert.equal(transposeSymbol('Bbm', 0, { flats: false }), 'A#m');
  assert.equal(transposeSymbol('N.C.', 5), 'N.C.');
  assert.equal(transposeSymbol('not a chord', 5), 'not a chord');
});

test('transposing a symbol twelve semitones in steps brings it back', () => {
  for (const symbol of ['C', 'Bbm', 'F/A', 'Gb7sus4', 'Dbmaj9/Ab', 'Edim7']) {
    let moved = symbol;
    for (let i = 0; i < 12; i++) moved = transposeSymbol(moved, 1);
    assert.equal(moved, symbol);
    assert.deepEqual(parseChord(transposeSymbol(symbol, 5)).intervals, parseChord(symbol).intervals);
  }
});

// Unit tests for note names, keys and chord naming. Run with: node --test piano/tests/theory.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHORD_QUALITIES,
  chordFitter,
  chordSymbol,
  isBlackKey,
  keyFromSignature,
  keyPrefersFlats,
  midiToFreq,
  noteName,
  parseChord,
  pitchClass,
  transposeKey,
  transposeSymbol,
} from '../theory.js';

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

test('noteName spells notes with flats or sharps, with or without the octave', () => {
  assert.equal(noteName(70), 'Bb4');
  assert.equal(noteName(70, { flats: false }), 'A#4');
  assert.equal(noteName(70, { octave: false }), 'Bb');
  assert.equal(noteName(70, { flats: false, octave: false }), 'A#');
  assert.equal(noteName(60), 'C4');
  assert.equal(noteName(21), 'A0');
  assert.equal(noteName(108), 'C8');
  assert.equal(noteName(0), 'C-1');
  assert.equal(noteName(127), 'G9');
  assert.equal(noteName(59), 'B3');
  assert.equal(noteName(10, { octave: false }), 'Bb', 'a pitch class works as well as a key');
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
  for (let root = 0; root < 12; root++) {
    for (const flats of [true, false]) {
      for (const quality of CHORD_QUALITIES) {
        const symbol = `${noteName(root, { flats, octave: false })}${quality}`;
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
});

test('chordFitter gives the fit of every chord at once', () => {
  // The definition, plainly: what is explained, less what is not, less what the quality costs, and the bass.
  const costs = new Map(CHORD_QUALITIES.map((quality) => {
    const { root, pitchClasses } = parseChord(`C${quality}`);
    return [quality, 1 - chordFit(weighted(pitchClasses.map((pc) => [pc, 1])), root, quality)];
  }));
  assert.equal(costs.get(''), 0);
  assert.ok(costs.get('m7') > 0 && costs.get('m9') > costs.get('m7'), 'richer chords cost more');
  const plainly = (weights, root, quality, bass) => {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total === 0) return 0;
    const explained = parseChord(`C${quality}`).pitchClasses.reduce((sum, pc) => sum + weights[(root + pc) % 12], 0);
    return (2 * explained) / total - 1 - costs.get(quality) + (bass === root ? 0.15 : 0);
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

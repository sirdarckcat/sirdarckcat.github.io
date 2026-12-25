// Note names, keys and chord naming. Pure functions over MIDI note numbers (middle C = 60,
// A4 = 69) and pitch classes (C = 0 ... B = 11). All names are ASCII: 'b' for flat, '#' for sharp.

const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const LETTERS = 'CDEFGAB';
const LETTER_PITCH = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const BLACK_KEYS = [false, true, false, true, false, false, true, false, true, false, true, false];
// How many letters above the root of a chord a note is written, by its distance from the root in
// semitones: seconds, thirds, a fourth, a fifth, sixths and sevenths. Six semitones are an
// augmented fourth as readily as a diminished fifth, so that one is left open (see lettersAbove).
const LETTERS_ABOVE_ROOT = [0, 1, 1, 2, 2, 3, null, 4, 5, 5, 6, 6];

// Tonics by key signature, seven flats to seven sharps.
const MAJOR_TONICS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const MINOR_TONICS = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];
// The letters a key signature flattens, in the order it adds them; it sharpens them from the
// other end.
const FLAT_ORDER = 'BEADGCF';

const NO_CHORD = 'N.C.';

// Chord vocabulary, simplest first; the order breaks ties, so a plain triad is named before
// anything fancier that fits equally well. `cost` is what a quality has to earn before it is
// preferred to a simpler one: at 0.2, a seventh chord is only named when the seventh itself
// carries more than a tenth of everything that sounds (see chordFit). Sixths cost more than
// sevenths because the same notes usually read better as the seventh chord a third below.
const QUALITIES = [
  { suffix: '', intervals: [0, 4, 7], cost: 0 },
  { suffix: 'm', intervals: [0, 3, 7], cost: 0 },
  { suffix: 'dim', intervals: [0, 3, 6], cost: 0.1 },
  { suffix: '7', intervals: [0, 4, 7, 10], cost: 0.2 },
  { suffix: 'm7', intervals: [0, 3, 7, 10], cost: 0.2 },
  { suffix: 'maj7', intervals: [0, 4, 7, 11], cost: 0.2 },
  { suffix: 'sus4', intervals: [0, 5, 7], cost: 0.2 },
  { suffix: 'sus2', intervals: [0, 2, 7], cost: 0.2 },
  { suffix: '5', intervals: [0, 7], cost: 0.2 },
  { suffix: 'm7b5', intervals: [0, 3, 6, 10], cost: 0.25 },
  { suffix: 'aug', intervals: [0, 4, 8], cost: 0.25 },
  { suffix: '6', intervals: [0, 4, 7, 9], cost: 0.3 },
  { suffix: 'm6', intervals: [0, 3, 7, 9], cost: 0.3 },
  { suffix: 'dim7', intervals: [0, 3, 6, 9], cost: 0.3 },
  { suffix: 'add9', intervals: [0, 4, 7, 14], cost: 0.3 },
  { suffix: '7sus4', intervals: [0, 5, 7, 10], cost: 0.35 },
  { suffix: '9', intervals: [0, 4, 7, 10, 14], cost: 0.4 },
  { suffix: 'm9', intervals: [0, 3, 7, 10, 14], cost: 0.4 },
  { suffix: 'maj9', intervals: [0, 4, 7, 11, 14], cost: 0.4 },
];
const QUALITY_BY_SUFFIX = new Map(QUALITIES.map((quality) => [quality.suffix, quality]));

const UNEXPLAINED = 1; // a sounding note the chord does not contain counts against it as much as one it does counts for it
const ROOT_IN_BASS = 0.15; // bonus for the reading whose root is the bass: C6 over C rather than Am7 over C
// What an absent chord tone costs when the notes are the whole chord (see chordFit).
const MISSING_ROOT = 0.5;
const MISSING_THIRD = 0.4;
const MISSING_FIFTH = 0.1; // the perfect fifth is the note players leave out
const MISSING_OTHER = 0.45; // a seventh, sixth, ninth, suspension or altered fifth is what the name is about

/**
 * Every chord quality this module can name, as the suffix that follows the root in a symbol,
 * simplest first: '' (major), 'm', 'dim', '7', 'm7', 'maj7', 'sus4', 'sus2', '5', 'm7b5', 'aug',
 * '6', 'm6', 'dim7', 'add9', '7sus4', '9', 'm9', 'maj9'.
 * @type {ReadonlyArray<string>}
 */
export const CHORD_QUALITIES = Object.freeze(QUALITIES.map((quality) => quality.suffix));

/**
 * Frequency of a MIDI note number in equal temperament.
 * @param {number} midi  MIDI note number, fractions allowed
 * @param {number} [a4=440]  tuning of A4 in Hz
 * @returns {number} Hz
 */
export function midiToFreq(midi, a4 = 440) {
  return a4 * 2 ** ((midi - 69) / 12);
}

/**
 * The (fractional) MIDI note number of a frequency: the inverse of midiToFreq.
 * @param {number} hz  frequency in Hz
 * @param {number} [a4=440]  tuning of A4 in Hz
 * @returns {number} MIDI note number, NaN when `hz` is not a positive number
 */
export function freqToMidi(hz, a4 = 440) {
  return hz > 0 ? 69 + 12 * Math.log2(hz / a4) : NaN;
}

/**
 * Pitch class of a MIDI note number: 0 for every C up to 11 for every B.
 * @param {number} midi  MIDI note number (rounded to the nearest key), negative numbers allowed
 * @returns {number} 0..11
 */
export function pitchClass(midi) {
  return ((Math.round(midi) % 12) + 12) % 12;
}

/**
 * Whether a MIDI note number is a black key of the piano.
 * @param {number} midi
 * @returns {boolean}
 */
export function isBlackKey(midi) {
  return BLACK_KEYS[pitchClass(midi)];
}

/**
 * Name of a MIDI note number, such as 'Bb4' for 70. Octaves follow scientific pitch notation:
 * middle C (60) is C4, A0 is 21.
 * @param {number} midi
 * @param {{ flats?: boolean, octave?: boolean }} [options]  `flats` (default true) spells black
 *   keys as flats rather than sharps; `octave` (default true) appends the octave number
 * @returns {string}
 */
export function noteName(midi, { flats = true, octave = true } = {}) {
  const name = (flats ? FLAT_NAMES : SHARP_NAMES)[pitchClass(midi)];
  return octave ? `${name}${Math.floor(Math.round(midi) / 12) - 1}` : name;
}

/**
 * The MIDI note number of a note name with an octave: 'Bb4' and 'A#4' are 70, 'C-1' is 0.
 * The letter may be in either case; accidentals are 'b' and '#', and may be repeated.
 * @param {string} name
 * @returns {number | null} null when the text is not a note name with an octave, or names a note
 *   outside 0..127
 */
export function parseNoteName(name) {
  const match = /^([A-Ga-g])([#b]*)(-?\d+)$/.exec(String(name).trim());
  if (!match) return null;
  let midi = LETTER_PITCH[match[1].toUpperCase()] + 12 * (Number(match[3]) + 1);
  for (const accidental of match[2]) midi += accidental === '#' ? 1 : -1;
  return midi >= 0 && midi <= 127 ? midi : null;
}

/**
 * The key with a given key signature.
 * @param {number} accidentals  -7 (seven flats) to 7 (seven sharps)
 * @param {boolean} minor  true for the minor key of that signature, false for the major one
 * @returns {{ tonic: string, mode: 'major' | 'minor', accidentals: number }}
 * @throws {RangeError} when `accidentals` is not an integer from -7 to 7
 */
export function keyFromSignature(accidentals, minor) {
  if (!Number.isInteger(accidentals) || accidentals < -7 || accidentals > 7) {
    throw new RangeError(`A key signature has -7 to 7 accidentals, not ${accidentals}.`);
  }
  return { tonic: (minor ? MINOR_TONICS : MAJOR_TONICS)[accidentals + 7], mode: minor ? 'minor' : 'major', accidentals };
}

/**
 * A key moved up or down by a number of semitones, spelled the way it is usually written: with
 * the fewest accidentals, and with flats when six flats and six sharps tie.
 * @param {{ tonic: string, mode: 'major' | 'minor' } | null} key
 * @param {number} semitones
 * @returns {{ tonic: string, mode: 'major' | 'minor', accidentals: number } | null} null for a
 *   null key or a tonic that is not a note name
 */
export function transposeKey(key, semitones) {
  const tonic = key ? parsePitchName(key.tonic) : null;
  if (tonic === null) return null;
  const minor = key.mode === 'minor';
  // A minor key shares the signature of the major key three semitones up; seven semitones up
  // adds one sharp, which makes the signature a walk round the circle of fifths.
  const sharps = (pitchClass(tonic + semitones + (minor ? 3 : 0)) * 7) % 12;
  return keyFromSignature(sharps > 5 ? sharps - 12 : sharps, minor);
}

/**
 * Whether note and chord names in a key read better with flats than with sharps.
 * @param {{ tonic: string, mode: 'major' | 'minor' } | null} key
 * @returns {boolean} true for keys with flats in their signature and, for want of a reason to
 *   do otherwise, for C major and for no key at all; false for sharp keys and for A minor,
 *   whose raised sixth and seventh are F# and G#
 */
export function keyPrefersFlats(key) {
  const tonic = key ? parsePitchName(key.tonic) : null;
  if (tonic === null) return true;
  if (key.tonic.includes('b')) return true;
  if (key.tonic.includes('#')) return false;
  const { accidentals } = transposeKey(key, 0);
  return accidentals === 0 ? key.mode !== 'minor' : accidentals < 0;
}

/**
 * Reads a chord symbol: a root (C, Db, F# ...), a quality from CHORD_QUALITIES and an optional
 * slash bass ('/F'). 'N.C.' (no chord) is a valid symbol too.
 * @param {string} symbol
 * @returns {{ symbol: string, root: number | null, quality: string | null, intervals: number[],
 *             bass: number | null, pitchClasses: number[] } | null}
 *   null when the text is not a chord symbol. Otherwise `root` and `bass` are pitch classes
 *   (`bass` is null without a slash), `intervals` are the chord tones in semitones above the root
 *   (a ninth is 14), and `pitchClasses` are the pitch classes that sound: the chord tones from
 *   the root up, then the slash bass when it is not one of them. For 'N.C.' the root and the
 *   quality are null and both lists are empty.
 */
export function parseChord(symbol) {
  if (symbol === NO_CHORD) return { symbol, root: null, quality: null, intervals: [], bass: null, pitchClasses: [] };
  const match = /^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/.exec(String(symbol));
  const quality = match ? QUALITY_BY_SUFFIX.get(match[2]) : undefined;
  if (!quality) return null;
  const root = parsePitchName(match[1]);
  const bass = match[3] === undefined ? null : parsePitchName(match[3]);
  const pitchClasses = quality.intervals.map((interval) => (root + interval) % 12);
  if (bass !== null && !pitchClasses.includes(bass)) pitchClasses.push(bass);
  return { symbol: match[0], root, quality: quality.suffix, intervals: [...quality.intervals], bass, pitchClasses };
}

/**
 * How well a chord explains a weighted set of pitch classes: the share of the weight on its
 * chord tones, minus the share on other notes, minus what its quality costs (a plain triad
 * costs nothing, richer chords more), plus a small bonus when its root is the bass.
 *
 * With `complete` the weights are taken to be the whole chord, so every chord tone that is
 * absent counts against it: the root and the third heavily, a perfect fifth hardly. Without it
 * they are a moment of a longer passage, in which a chord need not be all there at once.
 *
 * @param {ArrayLike<number>} weights  12 non-negative numbers, one per pitch class
 * @param {number} root  pitch class of the chord's root
 * @param {string} quality  one of CHORD_QUALITIES
 * @param {{ bass?: number | null, complete?: boolean }} [options]  `bass`: pitch class of the
 *   lowest sounding note, if known
 * @returns {number} about 1 for a chord that is all there and explains everything, falling below
 *   0 when more weight is unexplained than explained; 0 when all weights are 0
 * @throws {RangeError} for an unknown quality
 */
export function chordFit(weights, root, quality, { bass = null, complete = false } = {}) {
  const template = QUALITY_BY_SUFFIX.get(quality);
  if (!template) throw new RangeError(`Unknown chord quality "${quality}".`);
  let total = 0;
  for (let pc = 0; pc < 12; pc++) total += weights[pc];
  if (!(total > 0)) return 0;
  let explained = 0;
  let missing = 0;
  for (const interval of template.intervals) {
    const weight = weights[(root + interval) % 12];
    explained += weight;
    if (complete && !(weight > 0)) missing += missingCost(template, interval);
  }
  const share = explained / total;
  return share - UNEXPLAINED * (1 - share) - template.cost - missing + (bass === root ? ROOT_IN_BASS : 0);
}

/**
 * chordFit for many chords at once: every root of each of the `qualities`, for one set of
 * weights. Labelling a song asks for all of them beat after beat, and one call per beat costs a
 * fraction of one call per chord.
 * @param {ReadonlyArray<string>} qualities  each one of CHORD_QUALITIES
 * @returns {(weights: ArrayLike<number>, bass: number | null, fits: Float64Array | number[], offset?: number) => void}
 *   a function that reads the 12 weights from `weights[offset]` on (`offset` defaults to 0) and
 *   writes to `fits[12 * q + root]`, for every index q of `qualities` and every root from 0 to
 *   11, the very number `chordFit(those weights, root, qualities[q], { bass })` returns
 * @throws {RangeError} for an unknown quality
 */
export function chordFitter(qualities) {
  const templates = qualities.map((quality) => {
    const template = QUALITY_BY_SUFFIX.get(quality);
    if (!template) throw new RangeError(`Unknown chord quality "${quality}".`);
    return template;
  });
  // Every chord is given as many tones as the richest has, and five at the least, the missing ones
  // being a tone that is never there: adding a weight of 0 changes no sum, and the same few lines
  // without a branch do for every chord. Spelled out, the first five are several times as fast as
  // a loop over them, and no chord of the table has more.
  const size = Math.max(5, ...templates.map((template) => template.intervals.length));
  const absent = 24;
  const tones = new Int8Array(size * templates.length).fill(absent);
  templates.forEach((template, q) => tones.set(template.intervals.map((interval) => interval % 12), size * q));
  const costs = Float64Array.from(templates, (template) => template.cost);
  // The weights twice over, so that the tones of any root are read without wrapping round, and
  // then twelve zeros for the tone that is never there.
  const twice = new Float64Array(36);
  return (weights, bass, fits, offset = 0) => {
    let total = 0;
    for (let pc = 0; pc < 12; pc++) {
      const weight = weights[offset + pc];
      total += weight;
      twice[pc] = weight;
      twice[pc + 12] = weight;
    }
    if (!(total > 0)) {
      for (let at = 12 * templates.length - 1; at >= 0; at--) fits[at] = 0;
      return;
    }
    const bassRoot = typeof bass === 'number' ? bass : -1;
    for (let q = 0, at = 0; q < templates.length; q++) {
      const first = size * q;
      const a = tones[first];
      const b = tones[first + 1];
      const c = tones[first + 2];
      const d = tones[first + 3];
      const e = tones[first + 4];
      const cost = costs[q];
      for (let root = 0; root < 12; root++) {
        // The sum and the formula are those of chordFit, term for term and in its order, so that
        // the two agree to the last bit: a tie between two chords must not fall the other way here.
        let explained = 0 + twice[root + a] + twice[root + b] + twice[root + c] + twice[root + d] + twice[root + e];
        for (let i = first + 5; i < first + size; i++) explained += twice[root + tones[i]];
        const share = explained / total;
        fits[at++] = share - UNEXPLAINED * (1 - share) - cost + (bassRoot === root ? ROOT_IN_BASS : 0);
      }
    }
  };
}

function missingCost(template, interval) {
  if (interval === 0) return MISSING_ROOT;
  if (interval === 3 || interval === 4) return MISSING_THIRD;
  // In a power chord the fifth is the chord.
  if (interval === 7 && template.intervals.length > 2) return MISSING_FIFTH;
  return MISSING_OTHER;
}

/**
 * Names the chord a set of notes forms, preferring the simplest symbol that explains them.
 * Every pitch class counts once, however many octaves it is doubled in.
 * @param {Iterable<number>} notes  MIDI note numbers or pitch classes
 * @param {{ bass?: number | null, flats?: boolean, key?: { tonic: string, mode: string } | null }} [options]
 *   `bass`: the lowest note, as a MIDI number or pitch class. A reading with that root is
 *   preferred, and any other reading is written with a slash ('C/E'). Without it the symbol
 *   never has a slash. `flats` (default true) and `key` say how the symbol is spelled, as for
 *   chordSymbol.
 * @returns {{ symbol: string, root: number, quality: string, score: number } | null}
 *   `root` is a pitch class, `quality` one of CHORD_QUALITIES, and `score` runs from just above 0
 *   to 1 (every note explained and every chord tone present). null when fewer than two different
 *   pitch classes are given or no chord explains more of them than it leaves unexplained.
 */
export function nameChord(notes, { bass = null, flats = true, key = null } = {}) {
  const weights = new Array(12).fill(0);
  for (const note of notes) weights[pitchClass(note)] = 1;
  if (weights.reduce((count, weight) => count + weight, 0) < 2) return null;
  const bassClass = bass === null || bass === undefined ? null : pitchClass(bass);
  let best = null;
  for (const { suffix } of QUALITIES) {
    for (let root = 0; root < 12; root++) {
      const fit = chordFit(weights, root, suffix, { bass: bassClass, complete: true });
      if (!best || fit > best.fit) best = { fit, root, quality: suffix };
    }
  }
  if (best.fit <= 0) return null;
  const slash = bassClass !== null && bassClass !== best.root ? bassClass : null;
  const symbol = chordSymbol(best.root, best.quality, { bass: slash, flats, key });
  return { symbol, root: best.root, quality: best.quality, score: Math.min(1, best.fit) };
}

/**
 * Moves a chord symbol up or down by a number of semitones, quality and slash bass included.
 * With 0 semitones it respells the symbol.
 * @param {string} symbol  a chord symbol as parseChord reads them
 * @param {number} semitones
 * @param {{ flats?: boolean, key?: { tonic: string, mode: string } | null }} [options]  how the
 *   moved symbol is spelled, as for chordSymbol; `key` is the key it is moved into
 * @returns {string} the moved symbol; 'N.C.' and anything that is not a chord symbol come back unchanged
 */
export function transposeSymbol(symbol, semitones, { flats = true, key = null } = {}) {
  const chord = parseChord(symbol);
  if (!chord || chord.root === null) return symbol;
  return chordSymbol(chord.root + semitones, chord.quality, { bass: chord.bass === null ? null : chord.bass + semitones, flats, key });
}

/**
 * Writes a chord symbol as parseChord reads them: the root, the quality and, with `bass`, a
 * slash and the bass note.
 *
 * The root is spelled from one of two lists, C Db D Eb E F Gb G Ab A Bb B or the same with
 * sharps: the one `flats` chooses or, with a `key`, the one keyPrefersFlats(key) chooses. With a
 * key, a root that is a note of its scale is written as the key signature writes it, which
 * differs from the lists in keys of six or seven flats or sharps: the chord on the sixth degree
 * of E flat minor is 'Cb', not 'B', and the one on the seventh of F sharp major is 'E#dim'.
 *
 * The bass is spelled as the interval it makes with the root, whatever the key prefers, because
 * the notes of a chord are named after its root: the third of A is C sharp in a flat key as well
 * ('A/C#', not 'A/Db'), and the seventh of Db is C flat ('Db7/Cb'). A name takes one sharp or
 * flat at most, so a bass that would need two gets its plain name from the lists above: the
 * third of D#, F double sharp, is written 'D#/G'. So does a bass six semitones from the root of a
 * chord that has no diminished fifth, where it is an augmented fourth as readily as a fifth.
 *
 * @param {number} root  pitch class or MIDI note number
 * @param {string} quality  one of CHORD_QUALITIES
 * @param {{ bass?: number | null, flats?: boolean, key?: { tonic: string, mode: string } | null }} [options]
 *   `bass`: pitch class or MIDI note number of the note after the slash, null (the default) for
 *   no slash. `flats` (default true) spells a root on a black key as a flat rather than a sharp.
 *   `key` (default null): the key the symbol is written in; when it is given, `flats` is not used.
 * @returns {string}
 * @throws {RangeError} for an unknown quality
 */
export function chordSymbol(root, quality, { bass = null, flats = true, key = null } = {}) {
  const template = QUALITY_BY_SUFFIX.get(quality);
  if (!template) throw new RangeError(`Unknown chord quality "${quality}".`);
  const fromList = { flats: key ? keyPrefersFlats(key) : flats, octave: false };
  const rootName = (key ? scaleName(key, root) : null) ?? noteName(root, fromList);
  if (bass === null) return `${rootName}${quality}`;
  const letters = lettersAbove(template.intervals, pitchClass(bass - root));
  const spelled = letters === null ? null : spelledAs(LETTERS[(LETTERS.indexOf(rootName[0]) + letters) % LETTERS.length], bass);
  return `${rootName}${quality}/${spelled ?? noteName(bass, fromList)}`;
}

// The name a key gives a note of its scale, as its signature writes it ('Cb' for B in a key of
// six flats), or null for a note outside the scale and for a key that has no signature.
function scaleName(key, midi) {
  const signature = (key.mode === 'minor' ? MINOR_TONICS : MAJOR_TONICS).indexOf(key.tonic) - 7;
  if (signature < -7) return null;
  const altered = signature < 0 ? FLAT_ORDER.slice(0, -signature) : FLAT_ORDER.slice(FLAT_ORDER.length - signature);
  for (const letter of LETTERS) {
    const name = altered.includes(letter) ? `${letter}${signature < 0 ? 'b' : '#'}` : letter;
    if (parsePitchName(name) === pitchClass(midi)) return name;
  }
  return null;
}

// How many letters above the root of a chord with these `intervals` a note `semitones` above it
// is written; null when the chord does not say.
function lettersAbove(intervals, semitones) {
  // A diminished or an augmented fifth is still a fifth, and the seventh over a diminished fifth
  // is the diminished one, not a sixth.
  if ((semitones === 6 || semitones === 8) && intervals.includes(semitones)) return 4;
  if (semitones === 9 && intervals.includes(6)) return 6;
  return LETTERS_ABOVE_ROOT[semitones];
}

// The name of a note written with a given letter ('E' and F give 'E#'), or null when that takes
// more than one sharp or flat.
function spelledAs(letter, midi) {
  const shift = ((pitchClass(midi) - LETTER_PITCH[letter] + 18) % 12) - 6;
  if (shift === 0) return letter;
  return shift === 1 ? `${letter}#` : shift === -1 ? `${letter}b` : null;
}

// Pitch class of a note name without an octave ('Bb', 'F#'), or null.
function parsePitchName(name) {
  const match = /^([A-G])([#b]?)$/.exec(String(name));
  if (!match) return null;
  const shift = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
  return (LETTER_PITCH[match[1]] + shift + 12) % 12;
}

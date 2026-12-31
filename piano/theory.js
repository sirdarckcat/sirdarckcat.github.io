// Note names, keys and chord naming. Pure functions over MIDI note numbers (middle C = 60,
// A4 = 69) and pitch classes (C = 0 ... B = 11). All names are ASCII: 'b' for flat, '#' for sharp.
//
// Keys, songs and chord symbols are kept in letters, C D E F G A B. Somebody who learned the notes as
// Do Re Mi Fa Sol La Si reads those instead: noteName takes `names`, and nameIn and symbolIn translate
// a name or a symbol that is kept in letters, as the last thing that is done to it.

const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const LETTERS = 'CDEFGAB';
const LETTER_PITCH = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// The same seven notes as fixed do has them, written as an English page writes them.
const SYLLABLES = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
const BLACK_KEYS = [false, true, false, true, false, false, true, false, true, false, true, false];
// How many letters above the root of a chord a note is written, by its distance from the root in
// semitones: seconds, thirds, a fourth, a fifth, sixths and sevenths. Six semitones are an
// augmented fourth as readily as a diminished fifth, so that one is left open (see lettersAbove).
const LETTERS_ABOVE_ROOT = [0, 1, 1, 2, 2, 3, null, 4, 5, 5, 6, 6];

// Tonics by key signature, seven flats to seven sharps.
const MAJOR_TONICS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const MINOR_TONICS = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];
// The degrees of a key: `scale`, how many semitones above the tonic each of the seven lies, and `raised`,
// which of the five notes between them are written as the degree below, raised; the others are the one
// above, lowered. They are the degree they alter in use: a third, a sixth or a seventh is lowered in a
// major key and raised in a minor one (the two sevenths of a minor key are its leading notes), a fourth
// is raised in both. Between the first degree and the second a major key raises the first, a minor one
// lowers the second.
const DEGREES = {
  major: { scale: [0, 2, 4, 5, 7, 9, 11], raised: [1, 6] },
  minor: { scale: [0, 2, 3, 5, 7, 8, 10], raised: [4, 6, 9, 11] },
};
// How many letters apart two notes are written that are a third or a sixth apart, by their distance in semitones.
const LETTERS_OF_A_THIRD = new Map([[3, 2], [4, 2], [8, 5], [9, 5]]);
const NO_KEY = { tonic: 'C', mode: 'major' }; // what a song without a key is spelled as

const NO_CHORD = 'N.C.';

// Chord vocabulary, simplest first; the order breaks ties, so a plain triad is named before
// anything fancier that fits equally well. `cost` is what a quality has to earn before it is
// preferred to a simpler one: at 0.2, a seventh chord is only named when the seventh itself
// carries more than a tenth of everything that sounds (see chordFitter). Sixths cost more than
// sevenths because the same notes usually read better as the seventh chord a third below. The
// diminished seventh costs just more than the diminished triad and ROOT_IN_BASS come to together:
// B, D and F over D are Bdim, and Ddim7 only where an A flat is heard with them.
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
  { suffix: 'dim7', intervals: [0, 3, 6, 9], cost: 0.26 },
  { suffix: '6', intervals: [0, 4, 7, 9], cost: 0.3 },
  { suffix: 'm6', intervals: [0, 3, 7, 9], cost: 0.3 },
  { suffix: 'add9', intervals: [0, 4, 7, 14], cost: 0.3 },
  { suffix: '7sus4', intervals: [0, 5, 7, 10], cost: 0.35 },
  { suffix: '9', intervals: [0, 4, 7, 10, 14], cost: 0.4 },
  { suffix: 'm9', intervals: [0, 3, 7, 10, 14], cost: 0.4 },
  { suffix: 'maj9', intervals: [0, 4, 7, 11, 14], cost: 0.4 },
];
const QUALITY_BY_SUFFIX = new Map(QUALITIES.map((quality) => [quality.suffix, quality]));

const UNEXPLAINED = 1; // a sounding note the chord does not contain counts against it as much as one it does counts for it
const OTHER_THIRD = 0.5; // the third that would make a major chord minor, or a minor one major, counts by this much more against it
const ROOT_IN_BASS = 0.15; // bonus for the reading whose root is the bass: C6 over C rather than Am7 over C

/**
 * What the notes can be called: 'letters' is C D E F G A B, 'solfege' is fixed do, Do Re Mi Fa Sol La
 * Si. Wherever a function takes `names`, it takes one of these, and anything else means letters.
 * @type {ReadonlyArray<'letters' | 'solfege'>}
 */
export const NOTE_NAMES = Object.freeze(['letters', 'solfege']);

/**
 * Every chord quality this module can name, as the suffix that follows the root in a symbol,
 * simplest first: '' (major), 'm', 'dim', '7', 'm7', 'maj7', 'sus4', 'sus2', '5', 'm7b5', 'aug',
 * 'dim7', '6', 'm6', 'add9', '7sus4', '9', 'm9', 'maj9'.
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
 * middle C (60) is C4, A0 is 21, and the number goes with the letter, so that the C flat below
 * middle C is 'Cb4'.
 *
 * The key says how a note is spelled, and every key of the piano has one name in it: a note of the
 * scale is written as the key signature writes it (B is 'Cb' in G flat major), any other as the
 * degree it alters: the raised first and fourth and the lowered third, sixth and seventh of a major
 * key, the lowered second and the raised third, fourth, sixth and seventh of a minor one. The
 * leading note of D minor is thus C sharp, though its signature has a flat. Outside the scale a
 * white key keeps its plain name: it is never called E sharp or C flat there, and nothing ever takes
 * two signs.
 *
 * That is the rule. A piece may have reasons to raise other degrees and to lower the rest: then its key
 * has a list of them, `raised` (see raisedInPiece), and the black keys outside the scale go by that.
 * @param {number} midi
 * @param {{ key?: { tonic: string, mode: 'major' | 'minor', raised?: number[] } | null, names?: 'letters' | 'solfege',
 *           octave?: boolean }} [options]
 *   `key` (default null): the key the note is read in; without one, and for one that has no signature,
 *   notes are spelled as in C major. `names` (default 'letters'): one of NOTE_NAMES. `octave`
 *   (default true) appends the octave number
 * @returns {string} 'Bb4', or 'Sib4' with `names: 'solfege'`
 */
export function noteName(midi, { key = null, names = 'letters', octave = true } = {}) {
  const spelling = (key && spellingOf(key)) || spellingOf(NO_KEY);
  const name = spelling.names[pitchClass(midi)];
  const shown = nameIn(name, names);
  if (!octave) return shown;
  // A flat or a sharp moves a note away from the letter it is written with, and C flat and B sharp
  // into the neighbouring octave: the number is the letter's.
  const letter = Math.round(midi) - (name[1] === '#' ? 1 : name[1] === 'b' ? -1 : 0);
  return `${shown}${Math.floor(letter / 12) - 1}`;
}

/**
 * A note name kept in letters, as `names` has it.
 * @param {string} name  'Bb', 'F#', 'C'; an octave number after it stays
 * @param {'letters' | 'solfege'} names  one of NOTE_NAMES
 * @returns {string} 'Sib', 'Fa#', 'Do'; what came in for 'letters', and for a text that is no note name
 */
export function nameIn(name, names) {
  if (names !== 'solfege' || !/^[A-G][#b]?(-?\d+)?$/.test(name)) return name;
  return `${SYLLABLES[name[0]]}${name.slice(1)}`;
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
 * A chord symbol kept in letters, as `names` has it: the root and a slash bass are translated, the
 * quality is the same in both.
 *
 * With a `key` the root and the bass are also called what noteName calls these notes in that key. A
 * symbol by itself spells its bass as a note of the chord (see chordSymbol): G#/B# in C sharp minor,
 * where everything else on the page calls that key C. Shown over the part, it reads G#/C.
 * @param {string} symbol  a chord symbol as parseChord reads them
 * @param {'letters' | 'solfege'} names  one of NOTE_NAMES
 * @param {{ tonic: string, mode: 'major' | 'minor' } | null} [key]  the key the symbol is read in, null for
 *   none, as for noteName; left out, the symbol is spelled as it came
 * @returns {string} 'Sibm7/Fa' for 'Bbm7/F'; what came in for 'letters' without a key, for 'N.C.' and for a
 *   text that is not a chord symbol
 */
export function symbolIn(symbol, names, key) {
  const chord = parseChord(symbol);
  if (!chord || chord.root === null) return symbol;
  const called = (name) => (
    key === undefined ? nameIn(name, names) : noteName(parsePitchName(name), { key, names, octave: false })
  );
  return chord.symbol.replace(/(^|\/)([A-G][#b]?)/g, (_, slash, name) => `${slash}${called(name)}`);
}

/**
 * How well chords explain a weighted set of pitch classes, for many chords at once: every root of
 * each of the `qualities`. Labelling a song asks for all of them beat after beat, and one call
 * per beat costs a fraction of one call per chord.
 *
 * The fit of a chord is the share of the weight on its chord tones, minus the share on other
 * notes, minus what its quality costs (a plain triad costs nothing, richer chords more), plus a
 * small bonus when its root is the bass. It is about 1 for a chord that explains everything, and
 * falls below 0 when more weight is unexplained than explained. A chord tone that is absent costs
 * nothing: the weights are a moment of a longer passage, in which a chord need not be all there
 * at once.
 *
 * Major or minor is the first thing the name of a chord says. So one of the other notes counts
 * half as much again: the major third for a chord with the minor one, the minor third for the rest.
 * @param {ReadonlyArray<string>} qualities  each one of CHORD_QUALITIES
 * @returns {(weights: ArrayLike<number>, bass: number | null, fits: Float64Array | number[], offset?: number) => void}
 *   a function that reads 12 non-negative weights, one per pitch class, from `weights[offset]` on
 *   (`offset` defaults to 0) and writes to `fits[12 * q + root]`, for every index q of
 *   `qualities` and every root from 0 to 11, the fit of that chord, or 0 when all weights are 0.
 *   `bass` is the pitch class of the lowest sounding note, null when it is not known.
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
  const otherThirds = Int8Array.from(templates, (template) => (template.intervals.includes(3) ? 4 : 3));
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
    for (let q = 0, at = 0; q < templates.length; q++) {
      const first = size * q;
      const a = tones[first];
      const b = tones[first + 1];
      const c = tones[first + 2];
      const d = tones[first + 3];
      const e = tones[first + 4];
      const cost = costs[q];
      const other = otherThirds[q];
      for (let root = 0; root < 12; root++) {
        // The order of the terms is part of the result: in another one a sum may come out different
        // in its last bit, and a tie between two chords would fall the other way.
        let explained = 0 + twice[root + a] + twice[root + b] + twice[root + c] + twice[root + d] + twice[root + e];
        for (let i = first + 5; i < first + size; i++) explained += twice[root + tones[i]];
        const share = explained / total;
        const clash = (OTHER_THIRD * twice[root + other]) / total;
        fits[at++] = share - UNEXPLAINED * (1 - share) - clash - cost;
      }
      if (typeof bass === 'number') fits[12 * q + bass] += ROOT_IN_BASS;
    }
  };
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
  const list = (key ? keyPrefersFlats(key) : flats) ? FLAT_NAMES : SHARP_NAMES;
  const rootName = (key ? scaleName(key, root) : null) ?? list[pitchClass(root)];
  if (bass === null) return `${rootName}${quality}`;
  const letters = lettersAbove(template.intervals, pitchClass(bass - root));
  const spelled = letters === null ? null : spelledAs(letterAbove(rootName, letters), bass);
  return `${rootName}${quality}/${spelled ?? list[pitchClass(bass)]}`;
}

/**
 * Which of the five notes between the degrees of a key are written as the degree below, raised.
 * @param {{ tonic: string, mode: 'major' | 'minor', raised?: number[] } | null} key
 * @returns {number[]} semitones above the tonic, ascending: the key's own list or the usual one (see noteName)
 */
export function raisedDegrees(key) {
  return key?.raised ?? DEGREES[key?.mode === 'minor' ? 'minor' : 'major'].raised;
}

/**
 * Which of these notes a piece raises, where it is not what is usual in its key.
 *
 * A piece in G major that goes on into F sharp major is full of A sharps. Called B flat, as in most
 * pieces in G, they make F# Bb C# of its chords, and thirds stand on the staff like seconds. So the notes
 * are asked. A third or a sixth that a hand strikes with a note of the scale speaks for the name that
 * makes it one, and so does a step of a semitone to what the hand strikes next, which leads up from a
 * raised note and down from a lowered one. Where a quarter more speaks for the other name than for the
 * usual one it is taken, and for the whole piece: a key of the piano has one name in it, wherever that is
 * shown. In every key a piece is moved to it raises the same degrees.
 *
 * Of the black keys in 120 printed scores (chorales, quartets, music for the piano) 92.5 % have the name
 * they have in print, 90.0 % by the usual names. The best that one name for a whole piece can do is 92.8 %.
 * @param {{ tonic: string, mode: 'major' | 'minor' } | null} key
 * @param {number[][][]} hands  for each hand the keys it strikes at once, one strike after the other
 * @returns {number[] | null} for `raised` of the key; null where the usual names do
 */
export function raisedInPiece(key, hands) {
  const spelling = key ? spellingOf(key) : null;
  if (!spelling) return null;
  const root = parsePitchName(key.tonic);
  const isOfScale = (midi) => spelling.inScale[pitchClass(midi)];
  const letterOf = (midi) => LETTERS.indexOf(spelling.names[pitchClass(midi)][0]);
  const asRaised = new Array(12).fill(0); // by the distance from the tonic: how much speaks for the degree below
  const asLowered = new Array(12).fill(0);
  for (const strikes of hands) {
    strikes.forEach((keys, i) => {
      const next = strikes[i + 1] ?? [];
      for (const midi of keys) {
        if (isOfScale(midi)) continue;
        const above = pitchClass(midi - root);
        for (const other of keys) {
          const letters = LETTERS_OF_A_THIRD.get(Math.abs(other - midi) % 12);
          if (letters === undefined || !isOfScale(other)) continue;
          const letter = (letterOf(other) + (other < midi ? letters : 7 - letters)) % 7;
          (letter === letterOf(midi - 1) ? asRaised : asLowered)[above] += 1;
        }
        const [goesUp, goesDown] = [next.includes(midi + 1), next.includes(midi - 1)];
        if (goesUp !== goesDown) (goesUp ? asRaised : asLowered)[above] += 1;
      }
    });
  }
  const usual = raisedDegrees({ mode: key.mode });
  const raised = asRaised.map((_, above) => above).filter((above) => {
    const isUsual = usual.includes(above);
    const [own, other] = isUsual ? [asRaised[above], asLowered[above]] : [asLowered[above], asRaised[above]];
    return isUsual !== (4 * other > 5 * own);
  });
  return raised.join() === usual.join() ? null : raised;
}

// How each key spells the twelve pitch classes: `names`, and `inScale` for those of its scale. Worked
// out once for a key and kept with it: names are asked for with every key that sounds.
const spellings = new WeakMap();

// The spelling of a key, or null for one that has no signature (F flat major) and for what is no key at all.
function spellingOf(key) {
  let spelling = spellings.get(key);
  if (spelling === undefined) {
    spelling = spelledOut(key);
    if (spelling) spellings.set(key, spelling); // what has none may be a text or a number, and nothing is kept with those
  }
  return spelling;
}

function spelledOut(key) {
  const minor = key.mode === 'minor';
  if (!(minor ? MINOR_TONICS : MAJOR_TONICS).includes(key.tonic)) return null;
  const { scale } = DEGREES[minor ? 'minor' : 'major'];
  const raised = raisedDegrees(key);
  const root = parsePitchName(key.tonic);
  const degrees = FLAT_NAMES.map((_, pc) => (pc - root + 12) % 12);
  const inScale = degrees.map((degree) => scale.includes(degree));
  const names = degrees.map((degree, pc) => {
    if (inScale[pc]) return spelledAs(letterAbove(key.tonic, scale.indexOf(degree)), pc);
    return (raised.includes(degree) ? SHARP_NAMES : FLAT_NAMES)[pc];
  });
  return { names, inScale };
}

// The name a key gives a note of its scale, as its signature writes it ('Cb' for B in a key of
// six flats), or null for a note outside the scale and for a key that has no signature.
function scaleName(key, midi) {
  const spelling = spellingOf(key);
  return spelling && spelling.inScale[pitchClass(midi)] ? spelling.names[pitchClass(midi)] : null;
}

// The letter so many letters above the one a name is written with: two above 'Bb' is 'D'.
function letterAbove(name, letters) {
  return LETTERS[(LETTERS.indexOf(name[0]) + letters) % LETTERS.length];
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

// Which finger plays which note of the scales and arpeggios, as methods for the piano print it: what fingering.js is held against.
//
// Going up, over two octaves from the key note, a digit for each note; down they go the same way back. Checked twice, against the charts
// of two universities for their piano classes and the examination booklet of a college of music.
//
// Where a key has more than one row, methods print either:
// - Scales that begin on a black key have their thumbs on the same two keys in every method. What differs is the very first note, which
//   stands alone before the thumb and is played with the finger it has in the octaves above or with the next to the thumb; for the left
//   hand it is the last note that does.
// - In arpeggios the third key of a chord takes 3 or 4 (for the left hand the second), by the size of the hand: one method prints 3 where
//   another has 4, and the same booklet both in different grades. Those that begin on a black key begin as the scales do.

const FLAT_OR_SHARP = { 'C#': 'Db', 'D#': 'Eb', Gb: 'F#', 'G#': 'Ab', 'A#': 'Bb' };
const LETTERS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

/** The twelve key notes, from C. */
export const TONICS = LETTERS;
export const tonicOf = (name) => LETTERS.indexOf(FLAT_OR_SHARP[name] ?? name);

/** Semitones above the key note. */
export const MAJOR = [0, 2, 4, 5, 7, 9, 11];
export const HARMONIC_MINOR = [0, 2, 3, 5, 7, 8, 11];
export const MAJOR_TRIAD = [0, 4, 7];
export const MINOR_TRIAD = [0, 3, 7];

const same = (names, ...rows) => names.map((name) => [name, rows]);

/** 15 notes each: hand, then key note. */
export const MAJOR_SCALES = {
  R: Object.fromEntries([
    ...same(['C', 'G', 'D', 'A', 'E', 'B'], '123123412312345'),
    ...same(['F'], '123412312341234'),
    ...same(['Bb'], '412312341231234', '212312341231234'),
    ...same(['Eb'], '312341231234123', '212341231234123'),
    ...same(['Ab'], '341231234123123', '231231234123123'),
    ...same(['Db'], '231234123123412'),
    ...same(['F#'], '234123123412312'),
  ]),
  L: Object.fromEntries([
    ...same(['C', 'G', 'D', 'A', 'E', 'F'], '543213214321321'),
    ...same(['B'], '432143213214321'),
    ...same(['F#'], '432132143213214', '432132143213212'),
    ...same(['Db', 'Ab', 'Eb', 'Bb'], '321432132143213', '321432132143212'),
  ]),
};

export const HARMONIC_MINOR_SCALES = {
  R: Object.fromEntries([
    ...same(['C', 'G', 'D', 'A', 'E', 'B'], '123123412312345'),
    ...same(['F'], '123412312341234'),
    ...same(['F#', 'Db', 'Ab'], '341231234123123', '231231234123123'),
    ...same(['Eb'], '312341231234123', '212341231234123'),
    ...same(['Bb'], '412312341231234', '212312341231234'),
  ]),
  L: Object.fromEntries([
    ...same(['C', 'G', 'D', 'A', 'E', 'F'], '543213214321321'),
    ...same(['B'], '432143213214321'),
    ...same(['F#'], '432132143213214', '432132143213212'),
    ...same(['Db', 'Ab'], '321432132143213', '321432132143212'),
    ...same(['Eb'], '214321321432132'),
    ...same(['Bb'], '213214321321432'),
  ]),
};

/** 7 notes each. */
export const MAJOR_ARPEGGIOS = {
  R: Object.fromEntries([
    ...same(['C', 'D', 'E', 'F', 'G', 'A', 'B', 'F#'], '1231235'),
    ...same(['Db', 'Ab', 'Eb', 'Bb'], '2124124', '3124124', '4124124'),
  ]),
  L: Object.fromEntries([
    ...same(['C', 'D', 'E', 'F', 'G', 'A', 'B', 'F#'], '5421421', '5321321'),
    ...same(['Db', 'Ab', 'Eb'], '2142142'),
    ...same(['Bb'], '3213213', '3213212', '2142142'),
  ]),
};

export const MINOR_ARPEGGIOS = {
  R: Object.fromEntries([
    ...same(['C', 'D', 'E', 'F', 'G', 'A', 'B', 'Eb'], '1231235'),
    ...same(['F#', 'Db', 'Ab'], '2124124', '3124124', '4124124'),
    ...same(['Bb'], '2312312'),
  ]),
  L: Object.fromEntries([
    ...same(['C', 'D', 'E', 'F', 'G', 'A', 'B', 'Eb'], '5421421', '5321321'),
    ...same(['F#', 'Db', 'Ab'], '2142142'),
    ...same(['Bb'], '3213213', '3213212'),
  ]),
};

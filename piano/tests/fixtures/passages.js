// Short passages that learners play, with the fingers a teacher writes over them: what fingering.js is held against at several speeds,
// joined and detached.
//
// Tunes that belong to nobody any more, and the patterns that accompaniments are made of. Each is: what it is, the hand, seconds a beat,
// the keys, the fingers. The keys as `play` in fingering.test.mjs reads them: 'C4 E4+G4 - F4:2' is a key, a chord, a rest, and a key
// twice as long; a list where a hand has several voices at once. The fingers, a number for each strike: '/' stands between those that
// are as good, '|' between whole ways.
//
// Not among them, because fingering.js does not finger it as methods do: a boogie bass (C2 E2 G2 A2 Bb2 A2 G2 E2 is 5 3 2 1 2 1 2 3 in
// every one of them, the hand a little stretched; ours moves the hand and crosses 3 over the thumb, or puts the thumb on the black key).

const times = (text, count) => Array.from({ length: count }, () => text).join(' ');

export const PASSAGES = [
  // Tunes.
  ['Ode to Joy', 'R', 0.5,
    'E4 E4 F4 G4 G4 F4 E4 D4 C4 C4 D4 E4 E4:1.5 D4:0.5 D4:2 E4 E4 F4 G4 G4 F4 E4 D4 C4 C4 D4 E4 D4:1.5 C4:0.5 C4:2',
    '3 3 4 5 5 4 3 2 1 1 2 3 3 2 2 3 3 4 5 5 4 3 2 1 1 2 3 2 1 1'],
  ['Ode to Joy', 'L', 0.5,
    'E3 E3 F3 G3 G3 F3 E3 D3 C3 C3 D3 E3 E3:1.5 D3:0.5 D3:2 E3 E3 F3 G3 G3 F3 E3 D3 C3 C3 D3 E3 D3:1.5 C3:0.5 C3:2',
    '3 3 2 1 1 2 3 4 5 5 4 3 3 4 4 3 3 2 1 1 2 3 4 5 5 4 3 4 5 5'],
  ['Mary had a little lamb', 'R', 0.45,
    'E4 D4 C4 D4 E4 E4 E4:2 D4 D4 D4:2 E4 G4 G4:2 E4 D4 C4 D4 E4 E4 E4 E4 D4 D4 E4 D4 C4:4',
    '3 2 1 2 3 3 3 2 2 2 3 5 5 3 2 1 2 3 3 3 3 2 2 3 2 1'],
  ['Jingle Bells', 'R', 0.5,
    'E4 E4 E4:2 E4 E4 E4:2 E4 G4 C4:1.5 D4:0.5 E4:4 F4 F4 F4:1.5 F4:0.5 F4 E4 E4 E4:0.5 E4:0.5 E4 D4 D4 E4 D4:2 G4:2',
    '3 3 3 3 3 3 3 5 1 2 3 4 4 4 4 4 3 3 3 3 3 2 2 3 2 5'],
  ['When the Saints', 'L', 0.4,
    '- C3 E3 F3 G3:4 - C3 E3 F3 G3:4 - C3 E3 F3 G3:2 E3:2 C3:2 E3:2 D3:4',
    '5 3 2 1 5 3 2 1 5 3 2 1 3 5 3 4'],
  ['Frere Jacques', 'R', 0.4,
    'C4 D4 E4 C4 C4 D4 E4 C4 E4 F4 G4:2 E4 F4 G4:2 G4:0.5 A4:0.5 G4:0.5 F4:0.5 E4 C4 G4:0.5 A4:0.5 G4:0.5 F4:0.5 E4 C4',
    '1 2 3 1 1 2 3 1 3/2 4/3 5/4 3/2 4/3 5/4 4 5 4 3 2/3 1 4 5 4 3 2/3 1'],
  ['Amazing Grace', 'R', 0.5, 'D4 G4:2 B4:0.5 G4:0.5 B4:2 A4 G4:2 E4 D4:2', '1 2/3 4/5 2/3 4/5 3/4 2/3 1/2 1'],
  ['Happy Birthday', 'R', 0.4,
    `C4:0.75 C4:0.25 D4 C4 F4 E4:2 C4:0.75 C4:0.25 D4 C4 G4 F4:2 C4:0.75 C4:0.25 C5 A4 F4 E4 D4:2
     Bb4:0.75 Bb4:0.25 A4 F4 G4 F4:2`,
    `1 1 2 1 4 3 1 1 2 1 5 4 1 1 5 4/3 3/2/1 2/1 2/1 4 4 3 1 2 1|
     1 1 2 1 4 3 1 1 2 1 5 4 1 1 5 4/3 3/2/1 2/1 2/1 5 5 4 2 3 2`],
  ['a tune with rests', 'R', 0.4,
    'C5 E5 D5 C5 G5:2 -:2 F5 E5 D5 E5 C5:2 -:2 D5 F5 E5 D5 G5:2 -:2 E5 F5 G5 E5 C5:2',
    '1 3 2 1 5 4 3 2 3 1 2 4 3 2 5 3 4 5 3 1'],
  ['a tune with rests', 'L', 0.4,
    'C3 E3 D3 C3 G3:2 -:2 F3 E3 D3 E3 C3:2 -:2 D3 F3 E3 D3 G3:2 -:2 E3 F3 G3 E3 C3:2',
    '5 3 4 5 1 2 3 4 3 5 4 2 3 4 1 3 2 1 3 5'],

  // Two pieces that everybody wants to play. In the first the key before the rest is printed with the thumb, for which the next lies far.
  ['Fuer Elise', 'R', 0.2, 'E5 D#5 E5 D#5 E5 B4 D5 C5 A4:2 - C4 E4 A4 B4:2 - E4 G#4 B4 C5:2',
    '5 4 5 4 5 2 4 3 1/2 1 2 4 5 1 2/3 4 5|4 3 4 3 4 1 3 2 1 1 2 4 5 1 2/3 4 5'],
  ['Fuer Elise', 'L', 0.2, 'A2 E3 A3 -:3 E2 E3 G#3', '5 2 1 5 2 1|5 2 1 5 1 2'],
  ['Minuet in G', 'R', 0.45,
    `D5 G4:0.5 A4:0.5 B4:0.5 C5:0.5 D5 G4 G4 E5 C5:0.5 D5:0.5 E5:0.5 F#5:0.5 G5 G4 G4 C5 D5:0.5 C5:0.5 B4:0.5 A4:0.5
     B4 C5:0.5 B4:0.5 A4:0.5 G4:0.5 F#4 G4:0.5 A4:0.5 B4:0.5 G4:0.5 A4:3`,
    `5 1 2 3 4 5 1 1 5/3 1 2 3 4 5 1 1 4 5 4 3 2 3 4 3 2 1 2 1 2 3 1 2|
     5 1 2 3 4 5 1 1 5/3 1 2 3 4 5 1 1 4 5 4 3 2 3 4 3 2 1 2 3 4 5 3 4|
     5 1 2 3 4 5 1 1 5/3 1 2 3 4 5 1 1 4 5 4 3 2 3 5 4 3 2 1 2 3 4 2 3`],

  // Accompaniments.
  ['a waltz', 'L', 0.33,
    'C2 E3+G3+C4 E3+G3+C4 G2 F3+G3+B3 F3+G3+B3 C2 E3+G3+C4 E3+G3+C4',
    '5 421/431/521/531 421/431/521/531 5 421/431/521/531 421/431/521/531 5 421/431/521/531 421/431/521/531'],
  ['octaves and chords', 'L', 0.33,
    'C2+C3 E3+G3+C4 G1+G2 F3+G3+B3 C2+C3 E3+G3+C4 E2+E3 G3+C4+E4',
    '51 421/431/521/531 51 321/421/431/521/531 51 421/431/521/531 51 421/521'],
  ['root, fifth, octave', 'L', 0.3, 'C2 G2 C3 G2 A1 E2 A2 E2 F1 C2 F2 C2 G1 D2 G2 D2 C2:4', '5 2 1 2 5 2 1 1/2 5 2 1 2 5 2 1 2/4 5'],
  ['root, fifth, tenth', 'L', 0.35, 'C2 G2 E3 G2 A1 E2 C3 E2 F1 C2 A2 C2 G1 D2 B2 D2 C2:4', '5 2 1 2 5 2 1 1/2 5 2 1 2/3 5 2 1 2/4 5'],
  ['broken octaves', 'L', 0.15, 'C2 C3 C2 C3 D2 D3 D2 D3 E2 E3 E2 E3 F2 F3 F2 F3', times('5 1', 8)],
  ['chords', 'R', 0.5,
    'C4+E4+G4 B3+D4+G4 A3+C4+F4 G3+C4+E4 F3+A3+C4 E3+G3+C4 D3+F3+A3 G3+B3+D4',
    '125/135 125 125 135 125/135 125 123/124/125/134/135 125/135'],
  ['chords struck again', 'R', 0.25,
    `${times('C4+E4+G4', 4)} ${times('C4+F4+A4', 4)} ${times('B3+D4+G4', 4)}`, `${times('135', 8)} ${times('125', 4)}`],
  ['the left hand crosses over', 'L', 0.4, 'C2+C3 -:2 C6 -:2 G1+G2 -:2 B5', '51 1/2/3 51 1/2/3'],

  // More than one voice in a hand.
  ['a tune over a key that is held', 'R', 0.4, ['C4:4 C4:4', 'E4 G4 F4 D4 E4 F4 G4:2'], '13 5 4 2 13 4 5'],
  ['a key that is held over a tune', 'R', 0.4, ['G4:4 G4:4', 'C4 D4 E4 F4 E4 D4 C4:2'], '15 2 3 4 35 2 1'],
  ['a figure over a bass that is held', 'L', 0.4, ['C3:4 C3:4', '- E3 G3 E3 - F3 G3 F3'], '5 3 1 3 5 2 1 2'],
  ['a tune over a second voice', 'R', 0.4, ['G5:2 F5:2 E5:2 D5:2 C5:4', 'E5:2 D5:2 C5:2 B4:2 E4:4'], '35 24 13/15 14/15/24/25 13/14/15'],

  // Runs and figures.
  ['octaves with a key inside', 'R', 0.5,
    'C4+E4+C5 D4+F4+D5 E4+G4+E5 F4+C5+F5 G4+D5+G5 G4+E5+G5 A4+F5+A5', '125/135 125/135 125/135 135/145 135/145 145 135/145'],
  ['sixths', 'R', 0.35, 'E4+C5 F4+D5 G4+E5 A4+F5 G4+E5 F4+D5 E4+C5', times('14/15/24/25', 7)],
  ['thirds', 'R', 0.25, 'C5+E5 D5+F5 E5+G5 D5+F5 C5+E5 D5+F5 E5+G5:2', '13 24 35 24 13 24 35'],
  ['a trill and its ending', 'R', 0.09, 'D5 E5 D5 E5 D5 E5 D5 E5 D5 C#5 D5 G5:4',
    ['1 2', '1 3', '2 3', '3 4'].map((two) => `${times(two, 4)} 2/3 1/2 2/3 5`).join('|')],
  ['an arpeggio over three octaves', 'R', 0.11,
    'C3 E3 G3 C4 E4 G4 C5 E5 G5 C6 G5 E5 C5 G4 E4 C4 G3 E3 C3', '1 2 3 1 2 3 1 2 3 5 3 2 1 3 2 1 3 2 1'],
  ['an arpeggio over three octaves', 'L', 0.11,
    'C2 E2 G2 C3 E3 G3 C4 E4 G4 C5 G4 E4 C4 G3 E3 C3 G2 E2 C2', '5 3/4 2 1 3/4 2 1 3/4 2 1 2 3/4 1 2 3/4 1 2 3/4 5'],
  ['an arpeggio that begins on the third', 'R', 0.13, 'C4 E4 A4 C5 E5 A5 C6 A5 E5 C5 A4 E4 C4', '1 2 4 1 2 4 5 4 2 1 4 2 1'],
  ['G major, an octave', 'L', 0.25, 'G2 A2 B2 C3 D3 E3 F#3 G3 F#3 E3 D3 C3 B2 A2 G2', '5 4 3 2 1 3 2 1 2 3 1 2 3 4 5'],
];

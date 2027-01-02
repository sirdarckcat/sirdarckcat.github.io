// Unit tests for the engraving: where everything of a bar of written music stands.
// Run with: node --test piano/tests/engraving.test.mjs
//
// Two things carry most of it, and both look at nothing but what would be drawn. The geometry (problems, below) says
// what touches, hangs in the air or sticks out. The reader (readBar) takes clef, key, signs and heads from the paper as
// somebody at the piano does, and gives back the keys.
import fs from 'node:fs';
import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChart } from '../chart.js';
import { barNeeds, barReach, engraveBar, engraveHead, engraveLooseHead } from '../engraving.js';
import { GLYPHS, UNITS, WEIGHTS } from '../music-glyphs.js';
import { notate } from '../notation.js';
import { chartOf } from './fixtures/models-score.js';
import { PASSAGES } from './fixtures/passages.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

const HANDS = ['R', 'L'];
const CHOICES = { both: ['R', 'L'], right: ['R'], left: ['L'] };
const SONG = songFrom(fs.readFileSync(SONG_FILE));

const near = (actual, wanted, tolerance, label) => {
  assert.ok(Math.abs(actual - wanted) <= tolerance, `${label}: ${actual} is not within ${tolerance} of ${wanted}`);
};

// ------------------------------------------------------------ bars written by hand

const LETTERS = 'CDEFGAB';
const PITCH = [0, 2, 4, 5, 7, 9, 11];
const letterOf = (line) => ((line % 7) + 7) % 7; // of a line in steps from middle C
const plainKey = (line) => 60 + 12 * Math.floor(line / 7) + PITCH[letterOf(line)]; // the key without a sign
const ALTER = { '': 0, b: -1, '#': 1, bb: -2, x: 2 };
const SIGN = { _: 'flat', '=': 'natural', '^': 'sharp', __: 'doubleFlat', '^^': 'doubleSharp' };

// A note: its name, before it the sign that is written (_ flat, = natural, ^ sharp, with ? one that only reminds), and ~ on
// the side where it is tied: '_Eb5', '=F4', '?=B4', '~G3~'.
function noteOf(text) {
  const m = /^(~?)(\?)?(__|\^\^|[_=^])?([A-G])(bb|b|#|x)?(-?\d)(~?)$/.exec(text);
  assert.ok(m, `no note: ${text}`);
  const letter = LETTERS.indexOf(m[4]);
  return {
    midi: 12 * (Number(m[6]) + 1) + PITCH[letter] + ALTER[m[5] ?? ''],
    line: 7 * (Number(m[6]) - 4) + letter,
    sign: m[3] ? SIGN[m[3]] : null,
    courtesy: Boolean(m[2]),
    tieFrom: Boolean(m[1]),
    tieTo: Boolean(m[7]),
  };
}

// A voice: 'up: 4C5+E5 8D5( 8E5) {3:2 8C5( 8r 8D5) } g8F5 8E5' 4E5!'. A value, dots, notes; ( and ) around what shares a beam (a
// grace note between them has no part in it), {3:2 and } around a tuplet, g before a grace note, ' behind what is struck short,
// ! behind a rolled chord, r a rest, x a rest that is not seen.
let tuplets = 0;
function voiceOf(text, start, full) {
  const [, stems = 'free', rest] = /^(?:(up|down|free):)?(.*)$/s.exec(text.trim());
  const events = [];
  let at = start;
  let beam = -1;
  let open = null; // whether the notes under the beam are grace notes, null where none is open
  let tuplet = null;
  for (const token of rest.trim().split(/\s+/)) {
    const group = /^\{(\d+):(\d+)$/.exec(token);
    if (group) tuplet = { num: Number(group[1]), den: Number(group[2]), id: ++tuplets };
    if (token === '}') tuplet = null;
    if (group || token === '}') continue;
    const m = /^(g?)(\d+)(\.*)([^()'!]+)('?)(!?)([()]?)$/.exec(token);
    assert.ok(m, `no event: ${token}`);
    const [value, dots, grace, bracket] = [Number(m[2]), m[3].length, m[1] === 'g', m[7]];
    const silent = m[4] === 'r' || m[4] === 'x';
    let length = grace ? 0 : (96 / value) * [1, 1.5, 1.75][dots] * (tuplet ? tuplet.den / tuplet.num : 1);
    if (silent && value === 1 && !dots && at === start) length = full - start; // the rest of a whole bar
    if (bracket === '(') {
      beam++;
      open = grace;
    }
    events.push({
      kind: silent ? 'rest' : 'chord',
      at: Math.round(at * 1000) / 1000,
      length,
      value,
      dots,
      tuplet,
      notes: silent ? [] : m[4].split('+').map(noteOf).sort((a, b) => a.line - b.line || a.midi - b.midi),
      beam: open === grace && !silent ? beam : -1,
      rolled: m[6] === '!',
      short: m[5] === '\'',
      grace,
      hidden: m[4] === 'x',
      step: -1,
    });
    if (bracket === ')') open = null;
    at += length;
  }
  near(at, full, 0.01, `the length of ${text}`);
  return { stems, events };
}

// Steps are counted in the order of time, grace notes before what they lead to; what is only held on is no step. `apart`: each hand has
// steps of its own, also where both strike at one place, the right one first.
function countSteps(staves, apart = false) {
  const places = new Map();
  for (const hand of HANDS) {
    for (const { events } of staves[hand].voices) {
      for (const event of events) {
        if (event.kind !== 'chord' || event.notes.every(({ tieFrom }) => tieFrom)) continue;
        const same = events.filter(({ grace, at }) => grace && at === event.at);
        const key = event.at * 100 + (event.grace ? same.indexOf(event) - same.length : 0) + (apart && hand === 'L' ? 0.5 : 0);
        places.set(key, [...(places.get(key) ?? []), event]);
      }
    }
  }
  [...places.keys()].sort((a, b) => a - b).forEach((key, i) => {
    for (const event of places.get(key)) event.step = i;
  });
}

// A Measure of notation.js: bar('4/4', { R: ['4C5 4D5 2E5'], L: ['1r'] }).
function bar(metre, staves, { start = 0, newMetre = false, clefs = {}, octave = {}, number = 1 } = {}) {
  const [num, den] = metre.split('/').map(Number);
  const length = (96 * num) / den;
  const made = {};
  for (const hand of HANDS) {
    const voices = staves[hand] ?? [start ? `${96 / (length - start)}r` : '1r'];
    made[hand] = {
      clef: clefs[hand] ?? (hand === 'R' ? 'G' : 'F'),
      octave: octave[hand] ?? 0,
      voices: voices.map((text) => voiceOf(text, start, length)),
    };
  }
  countSteps(made);
  return { number, tick: 0, num, den, length, start, newMetre, staves: made };
}

const CASES = {
  even: [
    bar('4/4', { R: ['8C5( 8D5 8E5 8F5) 8G5( 8F5 8E5 8D5)'] }),
    bar('4/4', { R: ['16C5( 16D5 16E5 16F5) 16G5( 16A5 16G5 16F5) 16E5( 16D5 16C5 16B4) 16A4( 16G4 16F4 16E4)'], L: ['4C3 4E3 4G3 4C4'] }),
    bar('4/4', { R: ['4C5 4D5 4E5 4F5'], L: ['2C3 2G3'] }),
    bar('4/4', { R: ['1C5'], L: ['1C3+G3'] }),
  ],
  rhythms: [
    bar('4/4', {
      R: ['8.C5( 16D5) 16C5( 8.D5) 16C5( 8D5 16E5) 8E5( 16D5 16C5)'],
      L: ['8.C3( 16D3) 16C3( 8.D3) 16C3( 8D3 16E3) 8E3( 16D3 16C3)'],
    }),
    bar('4/4', {
      R: ['32C5( 32D5 32E5 32F5 32G5 32F5 32E5 32D5) 8C5( 32D5 32E5 32F5 32G5) 16A5( 32G5 32F5 16E5 16D5) 8.C5( 32D5 32E5)'],
    }),
    bar('4/4', { R: ['8.C5 8.F4 8E4 8.A5 16r 8G4 8r'], L: ['8.C3 8.F3 8E3 16A3 16r 16r 16G2 8G2 8r'] }),
    bar('4/4', { R: ['4.C5 8D5 4..F4 16F4'], L: ['2.F3 4r'] }),
  ],
  voices: [
    bar('4/4', { R: ['up: 2G5 2F5', 'down: 8C5( 8D5 8E5 8C5) 8D5( 8C5 8B4 8D5)'], L: ['up: 4r 4E3 4r 4E3', 'down: 2C3 2C3'] }),
    bar('4/4', { R: ['up: 2.D5 4C5', 'down: 4C5 4B4 4C5 4B4'], L: ['up: 2E3 4F3 4F3', 'down: 4E3 4D3 4F3 4G3'] }),
    bar('4/4', {
      R: ['up: 4.E5 8F5( 8G5 8F5 8E5 8D5)', 'down: 2.A4+C5 4r'],
      L: ['up: 8r 8E3 8G3( 8E3) 8r 8E3 8G3( 8E3)', 'down: 2C2 2C2'],
    }),
    bar('4/4', {
      R: ['up: 4r 8r 8C6 4r 4B5', 'down: 16C5( 16E5 16G5 16E5) 16C5( 16E5 16G5 16E5) 2D5'],
      L: ['up: 2.C4 4r', 'down: 4r 4F2 4r 4F2'],
    }),
    bar('4/4', { R: ['up: 8_Bb4 8r 4_Db5 2C5', 'down: 8.F4 16r 16_Gb4( 16r 8F4) 2F4'], L: ['up: 4.C3 8D3 2E3', 'down: 4.C3 8D3 2C3'] }),
    // Ties on the side where the flags hang.
    bar('4/4', {
      R: ['up: 8C5~ 4~C5 8_Db5~ 2~Db5', 'down: 8F4~ 4~F4 16F4~ 16~F4 2F4'],
      L: ['up: 16A3~ 8.~A3 4G3 8G3 32A3~ 32~A3 16r 4A3', 'down: 2C3 8D3~ 8.~D3 16C3~ 8~C3'],
    }),
    // The lower voice with a second in it, right under the upper one; a rest under one beam where the group has two.
    bar('4/4', {
      R: ['up: 4D5+A5 4D5+=G5 2C5', 'down: 4_Cb5+^C#5 4B4+C5 2C5+D5'],
      L: ['up: 8_Bb3( 16_Ab3 16=E3) 4A3 2B3', 'down: 16_Gb2( 16r 8A2) 4C3 2G2'],
    }),
    // Rests in a row, of which only one has the other voice in its way.
    bar('4/4', {
      R: ['up: 4F5 8r 16r 16G5 4.r 8F5', 'down: 4r 4.A4 4.F4'],
      L: ['up: 4E3 4r 2r', 'down: 8r 8C3 4F3 8r 16r 16C3 4B2'],
    }),
  ],
  clusters: [
    bar('4/4', { R: ['4C5+D5 4C5+D5+E5 4F4+G4 4E4+F4+G4+B4'], L: ['1C3+D3+G3'] }),
    bar('4/4', { R: ['2_Db5+=D5 2_Db5+=D5+_Eb5'], L: ['2C3+D3+E3 2=F3+^F#3'] }),
    bar('4/4', {
      R: ['4_Bb4+_Db5+_Gb5 4_Ab4+_Db5+_Fb5+_Ab5 4^F#4+^A#4+^C#5 4=G4+_Bb4+=E5'],
      L: ['4_Eb3+_Gb3+_Bb3 4_Db3+_Gb3 4_Db3+_Cb4 4_Db3+_Bb3'],
    }),
    bar('4/4', { R: ['4_Eb4+_Fb4+_Bb4 4=C6+=E6 4_Ab5+_Cb6 4__Bbb4+^^Fx5'], L: ['4=A2+=C3+=E3 4_Eb2+_Bb2 4_Bb1+_Bb2 4?_Ab2+?=G3'] }),
  ],
  tuplets: [
    bar('4/4', {
      R: ['{3:2 8C5( 8D5 8E5) } {3:2 8F5( 8E5 8D5) } {3:2 8E4( 8F4 8G4) } {3:2 8C5( 8D5 8E5) }'],
      L: ['8C3( 8D3 8E3 8F3) 8E3( 8D3 8C3 8B2)'],
    }),
    bar('4/4', {
      R: ['{3:2 4C5 4D5 4E5 } {3:2 8r 8C5( 8D5) } {3:2 4F4 8E4 }'],
      L: ['{3:2 8C3( 8r 8E3) } 4C3 {3:2 16C3( 16D3 16E3 16F3 16G3 16A3) } 4C3'],
    }),
    bar('4/4', {
      R: ['up: {3:2 8G5( 8F5 8E5) } 4G5 2G5', 'down: 4B4 {3:2 8C5( 8B4 8A4) } 2B4'],
      L: ['{5:4 16C3( 16D3 16E3 16F3 16G3) } 4C3 {7:8 32C3( 32D3 32E3 32F3 32G3 32A3 32B3) } 4C3'],
    }),
  ],
  graces: [
    bar('4/4', { R: ['g8D5 4C5 4E5 g8_Eb5 4D5 g16C5( g16D5) 4E5'], L: ['4C3 g8B2 4C3 2C3'] }),
    bar('4/4', { R: ['2C5+E5+G5+C6! 2_Bb4+_Eb5+_Gb5+_Bb5!'], L: ['2C3+G3+E4! 2_Eb2+_Bb2+_Gb3!'] }),
    bar('4/4', { R: ['8C5( 8D5 g8F5 8E5 8D5) 2C5'], L: ['g8C3 1C4'] }),
    bar('4/4', {
      R: ['8A4( 8B4 g8^C#5 8A4 8G4) 16E4( 16F4 g8=B4 16G4 16F4) 16G4( g8A4 16F4 16E4 g8D5 16D4)'],
      L: ['up: 4C4 2G3 4G3', 'down: g8=D3 4E3 g8^F#3 4C3 g8=E2 4F2 8E3( g8=A3 8D3)'],
    }),
    // Several before one note, which come without a beam.
    bar('4/4', {
      R: ['g8C5 g8D5 g8E5 4F5 8C5( g8D5 g8^F#5 8G5 8E5 8D5) g8_Bb5 g8=B5 4C6'],
      L: ['up: g8E3 g8F3 2G3 2G3', 'down: 4C3 g8=D3 g8_Eb3 g8F3 4E3 g8C2+C3 g8D2+D3 2E2'],
    }),
  ],
  ties: [
    bar('4/4', { R: ['4C5 4D5 4E5~ 8~E5( 8F5~)'], L: ['2C3~+E3~+G3~ 2~C3~+~E3~+~G3~'] }),
    bar('4/4', { R: ['8~F5( 8E5~) 8~E5( 8D5) 4.F4~ 8~F4~'], L: ['1~C3+~E3+~G3'] }),
    bar('4/4', { R: ['4~F4 4C5~+D5~+G5~ 8~C5+~D5+~G5( 16C5 16D5~) 8.~D5( 16E5~)'], L: ['up: 2G3~ 2~G3', 'down: 4C3 4E3~ 4~E3 4D3~'] }),
    bar('4/4', { R: ['4~E5 2.F4~+A4~+C5~+E5~'], L: ['4~D3 2.F3~+C4~'] }),
    bar('4/4', { R: ['1~F4+~A4+~C5+~E5'], L: ['1~F3+~C4'] }),
    // Notes on lines, whose dots stand where a tie begins: over them, under them, before a bar line, in chords and in two voices.
    bar('4/4', { R: ['4.D5~ 8~D5 8.B4~ 16~B4 4B4'], L: ['up: 2.F3~ 4~F3', 'down: 2.B2~ 4~B2'] }),
    bar('4/4', { R: ['4.G4~ 8~G4 4..E4~ 16~E4'], L: ['2.A3~+D3~ 4~A3+~D3'] }),
    bar('4/4', { R: ['4C5 2.D5~+F5~'], L: ['4C3 2.G2~+B2~+F3~'] }),
    bar('4/4', { R: ['1~D5+~F5'], L: ['1~G2+~B2+~F3'] }),
  ],
  // Struck short: heads on lines, in spaces, on ledger lines and beyond them, on either side of the staff and of their stems.
  shorts: [
    bar('4/4', {
      R: ['8F5\'( 8E5\' 8D5\' 8C5\') 8B4\'( 8A4\' 8G4\' 8F4\')'],
      L: ['8G2\'( 8A2\' 8B2\' 8C3\') 8D3\' 8r 8E3\' 8r'],
    }),
    bar('4/4', {
      R: ['8G5\'( 8A5\' 8B5\' 8C6\') 8E4\'( 8D4\' 8C4\' 8B3\')'],
      L: ['8C4+E4\'( 8D4+F4\') 8B1\'( 8C2\') 8E2\' 8r 8C4\' 8r'],
    }),
    bar('4/4', {
      R: ['8C4\'( 8D6\') 8B3\'( 8E6\') 8A3\'( 8F6\') 8C6\'( 8G3\')'],
      L: ['8E4\'( 8C2\') 8F4\'( 8A1\') 8G4\'( 8D2\') 8E2\'( 8D4\')'],
    }),
    bar('4/4', {
      R: ['8C5+D5\'( 8D5+E5\' 8F4+G4\' 8E4+F4+A4\') 8_Db5+=D5\' 8r 8A4+B4+C5\'! 8r'],
      L: ['8_Bb2\'( 8=B2\' 8_Db3\' 8^F#2\') 8_Eb3+_Gb3+_Bb3\'( 8_Ab2+_Ab3\' 8?=G2\' 8_Fb3\')'],
    }),
    bar('4/4', {
      R: ['16C5\'( 16D5\' 16E5\' 16F5\') 16D4( 8E4\' 16F4) 16r 8_Gb4\' 16_Ab4 16G5\'( 16r 8_Ab5\')'],
      L: ['{3:2 8C3\'( 8E3\' 8G3\') } {3:2 4C3 8_Gb3\' } {3:2 16C3\'( 16D3\' 16E3\' 16F3\' 16G3\' 16A3\') } {3:2 8E3\' 8r 8_Db3\' }'],
    }),
    // Two voices, where the dots stand at the ends of the stems.
    bar('4/4', {
      R: ['g8D5 8C5\'( 8E5\' g8_Gb5 8F5\' 8D5\') g16A4( g16B4) 8C5\' g8E4 8F4\' 4A4'],
      L: ['up: 2G3~ 2~G3', 'down: 8C3\'( 8_Db3\' 8E3\' 8C3\') 8F2\' 8r 8_Gb2\' 8r'],
    }),
    bar('4/4', {
      R: ['up: 8E5\'( 8G5\' 8C6\' 8E6\') 8D4\' 8r 8_Bb5\' 8r', 'down: 8C5\'( 8B4\' 8A4\' 8G4\') 4F3 8A3\' 8D5\''],
      L: [
        'up: {3:2 8C4\'( 8D4\' 8_Eb4\') } {3:2 8B3\' 8r 8D4\' } 8D3\'( 8E4\') 16F4\'( 16r 8C4\')',
        'down: 4C3 {3:2 8G2\'( 8F2\' 8E2\') } 2D2',
      ],
    }),
    bar('4/4', { R: ['8C7\'( 8E7\' 8G7\' 8B6\') 2C7'], L: ['8C1\'( 8G1\') 4C1 8E1\' 8r 8A0\' 8r'] }, { octave: { R: 1, L: -1 } }),
  ],
  ledgers: [
    bar('4/4', {
      R: ['16A5( 16C6 16E6 16C6) 16F6( 16E6 16D6 16C6) 8A3( 8C4 8E4 8G4)'],
      L: ['8C2( 8G2 8C3 8E3) 4E1 4C4+E4+G4'],
    }),
    bar('4/4', {
      R: ['16_Ab5( 16_Bb5 16_Cb6 16_Db6) 16=C6( 16B5 16=A5 16G5) 4B3+C4 4G3+A3+D4'],
      L: ['4_Eb1+_Eb2 4_Db4+_Eb4 4F1+C2+F2 4D4'],
    }),
    bar('4/4', { R: ['4B5+C6 4A5+B5+E6 2G5+A5'], L: ['4B1+C2 4D2+E2 4F4 4G4+A4'] }),
  ],
  octaves: [
    bar('4/4', { R: ['4C7 4E7 4G7 4E7'], L: ['4C1 4G1 4C1 4E1'] }, { octave: { R: 1, L: -1 } }),
    bar('4/4', { R: ['1r'], L: ['4C5 4E5 4G5 4E5'] }, { clefs: { L: 'G' } }),
    bar('3/4', { R: ['4C5 4E5 4G5'], L: ['2.C3'] }, { newMetre: true }),
    bar('12/8', { R: ['8C5( 8E5 8G5) 8C5( 8E5 8G5) 4.C5 4C5 8E5'], L: ['1.C3'] }, { newMetre: true }),
  ],
  // One 8va over a change of metre and of clef, over notes of different heights; under them an 8vb that begins later and ends sooner.
  runs: [
    bar('4/4', { R: ['8C6( 8D6 8E6 8F6) 2G6'], L: ['2C3 2G2'] }),
    bar('4/4', { R: ['4C7 4E7 4G7 4E7'], L: ['4C2 4G2 2C2'] }, { octave: { R: 1 } }),
    bar('3/4', { R: ['4C6 8D6( 8F6) 4E6'], L: ['4C1 4G1 4C1'] }, { octave: { R: 1, L: -1 }, newMetre: true }),
    bar('3/4', { R: ['4A7 2D7'], L: ['2.F1'] }, { octave: { R: 1, L: -1 } }),
    bar('3/4', { R: ['2.G6'], L: ['2.G2'] }, { octave: { R: 1 }, clefs: { R: 'F' } }),
    bar('4/4', { R: ['1C5'], L: ['1C3'] }, { newMetre: true }),
  ],
  metres: [
    bar('6/8', { R: ['8C5( 8D5 8E5) 8F5( 8E5 8D5)'], L: ['4.C3 4C3 8G3'] }),
    bar('6/8', { R: ['16C5( 16D5 16E5 16F5 16G5 16A5) 8.C5( 16D5 8E5)'], L: ['2.C3'] }),
    bar('7/16', { R: ['16C5( 16D5 16E5 16F5) 16G5( 16A5 16G5)'], L: ['8C3( 8E3) 8.G3'] }),
    bar('1/8', { R: ['8C5'] }),
    bar('4/4', {}),
    bar('4/4', { L: ['4C3 4C3 4C3 4C3'] }),
    bar('4/4', { R: ['8D5( 8C5)'], L: ['4r'] }, { start: 72 }),
  ],
  leaps: [
    bar('4/4', {
      R: ['8C4( 8C6) 8E4( 8C6) 16C5( 16C4 16E5 16E4) 8C6( 8C4)'],
      L: ['8C2( 8C3 8G2 8C3) 8C2( 8E3 8G2 8E3)'],
    }),
    bar('4/4', {
      R: ['8_Bb4( 8_Db5 8=E5 8_Gb5) 16^C#5( 16^D#5 16=E5 16^F#5) 16_Ab4( 16_Gb4 16_Fb4 16_Eb4)'],
      L: ['16_Bb2( 16_Db3 16=E3 16_Gb3) 16_Ab2( 16_Gb2 16_Fb2 16_Eb2) 2r'],
    }),
    bar('4/4', { R: ['8C5( 8r 8E5 8C5) 16C5( 16r 16r 16E5) 16C4( 16r 16E4 16C4)'], L: ['16C2( 16r 16E2 16C2) 4r 2r'] }),
  ],
};

// ------------------------------------------------------------ bars nobody wrote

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

// What may fill a beat, by its length in units; r before a value is a rest, g a grace note.
const BEATS = {
  48: ['2', '4 4', '4. 8', '8 4 8', 'r4 4', '8 8 8 8'],
  36: ['4.', '8 8 8', '4 8', '16 16 16 16 16 16', '8. 16 8', 'r8 8 8', '8 r8 8', '8 r4'],
  24: ['4', '4', '8 8', '8 8', '8. 16', '16 8.', '16 8 16', '8 16 16', '16 16 8', '16 16 16 16', 'r8 8', '8 r8', 'r16 8.',
    'r4', '3:8 8 8', '3:4 8', 'g8 4', '8 g8 8', '16 16 g8 16 16', '16 r16 8', 'r16 16 16 16', '32 32 32 32 32 32 32 32', '16 32 32 8',
    '8. 32 32', 'g8 g8 4', '8 g8 g8 g8 8', 'r8 r16 16'],
  12: ['8', '16 16', 'r8', '32 32 16'],
};

// One voice whose heads stand on the lines from `low` to `high` (steps from middle C), with ties or without.
function randomVoice(random, stems, { length, beat, low, high, ties }) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const between = (a, b) => a + Math.floor(random() * (b - a + 1));
  const events = [];
  let beam = -1;
  const notesOf = (most) => {
    const foot = between(low, high);
    const lines = new Set([foot]);
    for (let i = between(0, most); i > 0; i--) lines.add(between(foot, Math.min(high, foot + 8)));
    const notes = [...lines].sort((a, b) => a - b).map((line) => {
      const alter = random() < 0.35 ? pick([-1, 0, 1, -1, 0, 1, -2, 2]) : null;
      return {
        midi: plainKey(line) + (alter ?? 0),
        line,
        sign: alter === null ? null : ['doubleFlat', 'flat', 'natural', 'sharp', 'doubleSharp'][alter + 2],
        courtesy: alter !== null && random() < 0.1,
        tieFrom: false,
        tieTo: false,
      };
    });
    // Now and then a note and the same note raised.
    const highest = notes[notes.length - 1];
    if (notes.length < 4 && random() < 0.05) notes.push({ ...highest, midi: highest.midi + 1, sign: 'sharp' });
    return notes;
  };
  for (let at = 0; at < length; at += beat) {
    let here = at;
    const [first, ...others] = pick(BEATS[beat]).split(' ');
    const three = first.startsWith('3:') ? { num: 3, den: 2, id: ++tuplets } : null;
    beam++;
    for (const token of [first.replace('3:', ''), ...others]) {
      const [, mark, digits, dot] = /^([rg]?)(\d+)(\.?)$/.exec(token);
      const value = Number(digits);
      const size = (96 / value) * (dot ? 1.5 : 1) * (three ? 2 / 3 : 1);
      const event = {
        kind: mark === 'r' ? 'rest' : 'chord',
        at: here,
        length: mark === 'g' ? 0 : size,
        value,
        dots: dot ? 1 : 0,
        tuplet: three,
        notes: mark === 'r' ? [] : notesOf(mark === 'g' ? 1 : 3),
        beam: mark || value < 8 ? -1 : beam,
        rolled: false,
        short: false,
        grace: mark === 'g',
        hidden: false,
        step: -1,
      };
      const last = events[events.length - 1];
      if (ties && event.kind === 'chord' && last?.kind === 'chord' && !last.grace && !event.grace && random() < 0.15) {
        event.notes = last.notes.map((note) => ({ ...note, sign: null, courtesy: false, tieFrom: true, tieTo: false }));
        for (const note of last.notes) note.tieTo = true;
      } else if (event.kind === 'chord') event.rolled = event.notes.length > 1 && random() < 0.05;
      events.push(event);
      here += event.length;
      if (value < 8) beam++; // no beam goes over a quarter note
    }
  }
  // A beam that is left with one note is none.
  for (const event of events) if (events.filter((other) => other.beam === event.beam).length < 2) event.beam = -1;
  return { stems, events };
}

// `octave` where it is not left to chance.
function randomBar(seed, { octave = {}, newMetre = false } = {}) {
  const random = rng(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const [num, den] = pick([[4, 4], [4, 4], [3, 4], [2, 4], [6, 8], [9, 8], [5, 8], [2, 2]]);
  const length = (96 * num) / den;
  const beat = den === 8 && num % 3 === 0 ? 36 : 96 / den;
  const staves = {};
  for (const hand of HANDS) {
    const middle = hand === 'R' ? 6 : -6; // the middle line
    const voice = (stems, low, high, ties = true) => (
      randomVoice(random, stems, { length, beat, low: middle + low, high: middle + high, ties })
    );
    const centre = Math.floor(random() * 12) - 6;
    // Two voices that share their middle have no ties: a tie cannot keep clear of a head that is struck on its own line.
    const together = random();
    const far = random() < 0.05 ? (hand === 'R' ? 1 : -1) : 0;
    staves[hand] = {
      clef: hand === 'R' ? 'G' : 'F',
      octave: octave[hand] ?? far,
      voices: together < 0.7 ? [voice('free', centre - 6, centre + 6)]
        : together < 0.85 ? [voice('up', 1, 9, false), voice('down', -8, 1, false)] : [voice('up', 2, 9), voice('down', -8, 0)],
    };
    if (staves[hand].octave) {
      for (const { events } of staves[hand].voices) {
        for (const note of events.flatMap(({ notes }) => notes)) {
          note.line += 7 * staves[hand].octave;
          note.midi += 12 * staves[hand].octave;
        }
      }
    }
  }
  countSteps(staves, random() < 0.2);
  shorten(staves, rng(seed + 0.5e9));
  return { number: seed, tick: 0, num, den, length, start: 0, newMetre, staves };
}

// Some voices are struck short: all of their notes that may have a dot, or some of them.
function shorten(staves, random) {
  for (const hand of HANDS) {
    for (const { events } of staves[hand].voices) {
      const share = [0, 0, 0.5, 1][Math.floor(random() * 4)];
      for (const event of events) {
        const isTied = event.notes.some(({ tieFrom, tieTo }) => tieFrom || tieTo);
        event.short = event.kind === 'chord' && event.value >= 8 && !event.dots && !event.grace && !isTied && random() < share;
      }
    }
  }
}

// The last notes of a bar held on into the next one: a voice of the one staff takes over what a voice of the other ended with, where
// that stands on its own side of all that the other voices strike meanwhile.
function holdOn(before, after, random) {
  const [from, to] = [before, after].map(({ voices }) => voices[Math.floor(random() * voices.length)]);
  const last = from.events[from.events.length - 1];
  const [first] = to.events;
  if (before.octave !== after.octave || last.kind !== 'chord' || first.kind !== 'chord' || first.grace) return;
  if (first.notes.some(({ tieTo }) => tieTo)) return; // that goes on already
  const isClear = ({ voices }, own, meanwhile) => voices.filter((voice) => voice !== own).every(({ events }) => (
    events.filter(meanwhile).flatMap(({ notes }) => notes)
      .every(({ line }) => last.notes.every((note) => (own.stems === 'up' ? note.line - line : line - note.line) > 1))
  ));
  if (!isClear(before, from, ({ at }) => at >= last.at) || !isClear(after, to, ({ at }) => at === 0)) return;
  first.notes = last.notes.map((note) => ({ ...note, sign: null, courtesy: false, tieFrom: true, tieTo: false }));
  for (const note of last.notes) note.tieTo = true;
  last.short = false;
  Object.assign(first, { step: -1, rolled: false, short: false });
}

// Five bars that follow one another, with ties over their lines, an 8va over some of them and an 8vb under some.
function randomBars(seed) {
  const random = rng(seed);
  const runs = [1, -1].map((octave) => {
    const from = Math.floor(random() * 5);
    const to = from + Math.floor(random() * (6 - from));
    return (i) => (i >= from && i < to ? octave : 0);
  });
  const measures = Array.from({ length: 5 }, (_, i) => (
    randomBar(seed * 10 + i, { octave: { R: runs[0](i), L: runs[1](i) }, newMetre: i > 0 && random() < 0.4 })
  ));
  for (let i = 1; i < 5; i++) {
    for (const hand of HANDS) if (random() < 0.6) holdOn(measures[i - 1].staves[hand], measures[i].staves[hand], random);
  }
  return measures;
}

// ------------------------------------------------------------ what is drawn

// Points along the outline of a shape: engraving.js writes M, L, C and Z with absolute numbers.
function outline(d) {
  const points = [];
  let at = [0, 0];
  for (const [, command, text] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    const v = text.trim() ? text.trim().split(/[\s,]+/).map(Number) : [];
    assert.ok(v.every(Number.isFinite) && { M: 2, L: 2, C: 6, Z: 0 }[command] === v.length, `not the path data that was agreed on: ${d}`);
    if (command === 'C') {
      const [a, b, c, e] = [at, v.slice(0, 2), v.slice(2, 4), v.slice(4)];
      for (let i = 1; i <= 12; i++) {
        const t = i / 12;
        const u = 1 - t;
        points.push([0, 1].map((k) => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * e[k]));
      }
    } else if (v.length) points.push(v);
    if (v.length) at = v.slice(-2);
  }
  return points;
}

// The boxes that hold the ink of an item closely, and the one that holds all of it.
function inkOf(item) {
  if (item.kind === 'glyph') {
    const { box, bands = [box] } = GLYPHS[item.name];
    const scale = item.size / UNITS;
    return bands.map(([l, t, r, b]) => ({ l: item.x + l * scale, t: item.y + t * scale, r: item.x + r * scale, b: item.y + b * scale }));
  }
  if (item.kind === 'line') {
    const { x1, y1, x2, y2, w } = item;
    const [across, along] = [y1 === y2 ? 0 : w / 2, x1 === x2 ? 0 : w / 2]; // it ends square
    return [{ l: Math.min(x1, x2) - across, r: Math.max(x1, x2) + across, t: Math.min(y1, y2) - along, b: Math.max(y1, y2) + along }];
  }
  return [around(outline(item.d).map(([x, y]) => ({ l: x, r: x, t: y, b: y })))];
}
// The parts of a broken line, each in a box: engraving.js draws nothing but rectangles for one.
const partsOf = (d) => d.split('Z').filter(Boolean).map((part) => around(outline(part).map(([x, y]) => ({ l: x, r: x, t: y, b: y }))));
const isHook = ({ kind, d }) => kind === 'shape' && partsOf(d).some(({ t, b }) => b - t > 0.5); // the end of an 8va, which stands upright
// The box around all of them.
function around(boxes) {
  let [l, t, r, b] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const box of boxes) {
    l = Math.min(l, box.l);
    t = Math.min(t, box.t);
    r = Math.max(r, box.r);
    b = Math.max(b, box.b);
  }
  return { l, t, r, b };
}
const boxOf = (item) => around(inkOf(item));
const middleOf = (item) => (boxOf(item).l + boxOf(item).r) / 2;

const beside = (a, b, margin = 0) => a.t < b.b + margin && b.t < a.b + margin; // at one height
const touch = (a, b, margin = 0) => beside(a, b, margin) && a.l < b.r + margin && b.l < a.r + margin;

// The index of the column an item stands in. Grace notes have columns of their own with the same `at`, each before that of
// the note it leads to; what is no step (a rest, a note held on) stands in the last one. Two steps at one place count as one column.
function columnOf({ columns }, item) {
  const own = columns.findIndex(({ at, step }) => at === item.at && step === item.step && step >= 0);
  const found = own < 0 ? columns.findLastIndex(({ at }) => at === item.at) : own;
  return columns.findIndex(({ x }) => x === columns[found]?.x);
}

// ------------------------------------------------------------ the geometry

const ROLES = ['head', 'stem', 'flag', 'beam', 'sign', 'dot', 'staccato', 'rest', 'ledger', 'tie', 'roll', 'clef', 'key', 'metre', 'tuplet',
  'octave', 'finger'];
const SOLID = ['head', 'stem', 'flag', 'sign', 'dot', 'staccato', 'rest', 'ledger', 'roll'];

// So much stays white between two things of one column, at least: [these, those, how much].
const APART = [
  [['sign'], ['sign'], 0.06],
  [['sign'], ['ledger', 'stem', 'flag', 'dot', 'roll'], 0.05],
  [['dot'], ['head', 'flag', 'stem', 'rest'], 0.08],
  [['dot'], ['dot'], 0.05],
  [['staccato'], SOLID, 0.2],
  [['rest'], ['head', 'stem', 'sign', 'flag'], 0.12],
  [['roll'], ['head', 'sign', 'stem', 'ledger'], 0.08],
];

// Everything that is wrong with an engraved bar, in words; nothing when all is well. It looks at the items alone; the
// measure only says what should be there. `share`: how much of the white between two columns is asked for. `fingers`: the numbers that
// should be there.
function problems(measure, engraved, { hands = HANDS, reach = null, share = 1, fingers = null } = {}) {
  const found = new Set();
  engraved.columns.forEach(({ at, x, step }, i, all) => {
    const last = all[i - 1];
    if (!last || x > last.x) return;
    // Only what the hands strike at one place, each as a step of its own, stands at one x: the earlier step first.
    const both = x === last.x && at === last.at && last.step >= 0 && last.step < step;
    if (!both) found.add(`column ${i} does not stand behind the one before it`);
  });
  for (const hand of hands) {
    const say = (text) => found.add(`${hand} ${text}`);
    const { items } = engraved.staves[hand];
    const solid = items.filter(({ role }) => SOLID.includes(role)).map((item) => {
      const boxes = inkOf(item);
      return { item, column: columnOf(engraved, item), boxes, all: around(boxes) };
    });
    lookAtItems(items, say);
    lookAtColumns(solid, share, say);
    lookAtHeads(solid, say);
    lookAtStems(measure.staves[hand], solid, items, say);
    lookAtShort(measure.staves[hand], items, say);
    lookAtLedgers(solid, say);
    lookAtTies(items, say);
    lookAtRests(measure.staves[hand], items, say);
    lookAtOctave(items, say);
    lookAtFingers(measure.staves[hand], hand, items, fingers, say);
    lookAtBoxes(engraved, hand, say);
    lookAtReach(items, engraved, hand, reach, say);
  }
  return [...found];
}

function lookAtItems(items, say) {
  for (const item of items) {
    for (const [key, value] of Object.entries(item)) {
      if (typeof value === 'number' && !Number.isFinite(value)) say(`${item.role}: ${key} is ${value}`);
    }
    if (!ROLES.includes(item.role)) say(`no such role: ${item.role}`);
    if (!Number.isInteger(item.step)) say(`${item.role}: step is ${item.step}`);
    const wanted = { glyph: ['name', 'x', 'y', 'size'], line: ['x1', 'y1', 'x2', 'y2', 'w'], shape: ['d'] }[item.kind];
    if (!wanted?.every((key) => item[key] !== undefined)) say(`${item.role} is no ${item.kind}`);
    if (item.kind === 'glyph' && !GLYPHS[item.name]) say(`no such glyph: ${item.name}`);
    // Heads, signs and numbers of fingers have a key always, dots and ties where they have one, the rest never.
    const always = ['head', 'sign', 'finger'];
    const allowed = item.midi === null ? !always.includes(item.role) : [...always, 'dot', 'tie'].includes(item.role);
    if (!allowed) say(`${item.role}: midi is ${item.midi}`);
  }
}

function lookAtColumns(solid, share, say) {
  for (const { item, column } of solid) if (column < 0) say(`${item.role} at ${item.at} has no column`);
  solid.forEach((p, i) => {
    for (const q of solid.slice(i + 1)) {
      if (p.column === q.column || !touch(p.all, q.all, 0.2)) continue;
      const least = share * (p.item.role === 'stem' || q.item.role === 'stem' ? 0.1 : 0.15);
      for (const a of p.boxes) {
        for (const b of q.boxes) {
          const white = Math.max(a.l - b.r, b.l - a.r);
          if (!beside(a, b, 0.05) || white >= least) continue;
          say(`${p.item.role} at ${p.item.at} and ${q.item.role} at ${q.item.at} are ${white.toFixed(2)} apart`);
        }
      }
    }
  });
  for (const [these, those, white] of APART) {
    for (const p of solid.filter(({ item }) => these.includes(item.role))) {
      for (const q of solid) {
        if (q === p || q.column !== p.column || !those.includes(q.item.role) || !touch(p.all, q.all, 0.2)) continue;
        if (p.boxes.some((a) => q.boxes.some((b) => touch(a, b, white)))) say(`${p.item.role} and ${q.item.role} meet at ${p.item.at}`);
      }
    }
  }
  for (const { item: sign, column, boxes } of solid) {
    if (sign.role !== 'sign') continue;
    for (const other of solid) {
      if (other.item.role !== 'head' || other.column !== column) continue;
      const [head] = other.boxes;
      for (const box of boxes) {
        const white = head.l - box.r;
        if (beside(box, head, 0.02) && white < 0.2 && box.l < head.r) say(`a sign at ${sign.at} is ${white.toFixed(2)} from a head`);
      }
    }
  }
  for (const { item } of solid) if (item.role === 'dot' && Math.abs(item.y * 2) % 2 !== 1) say(`the dot at ${item.at} stands on a line`);
}

// The heads of one column: on one place they share it or stand side by side, and no stem goes through one that is not its own.
function lookAtHeads(solid, say) {
  const heads = solid.filter(({ item }) => item.role === 'head');
  const overlap = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l);
  heads.forEach((p, i) => {
    for (const q of heads.slice(i + 1)) {
      if (p.column !== q.column || Math.abs(p.item.y - q.item.y) > 0.9) continue;
      const shared = p.item.y === q.item.y && Math.abs(p.item.x - q.item.x) < 0.01;
      if (!shared && overlap(p.all, q.all) > WEIGHTS.stem + 0.06) say(`two heads at ${p.item.at} lie on each other`);
    }
  });
  for (const { item: stem, column, all } of solid) {
    if (stem.role !== 'stem') continue;
    for (const head of heads) {
      if (head.column !== column || !beside(all, head.all, -0.1)) continue;
      // Its own heads begin or end with it.
      const cut = overlap(all, head.all);
      const own = Math.abs(all.l - head.all.l) < 0.02 || Math.abs(all.r - head.all.r) < 0.02;
      if (cut > 0.02 && !own) say(`the stem at ${stem.at} goes through a head`);
    }
  }
}

// Whether a stem starts from the anchor of a head: the lower right corner of one that goes up, the upper left corner of one that goes down.
function startsAt(stem, head) {
  const up = stem.y2 < stem.y1;
  const anchor = GLYPHS[head.name][up ? 'stemUp' : 'stemDown'];
  if (!anchor || head.at !== stem.at) return false;
  const x = head.x + (anchor[0] / UNITS) * head.size + (up ? -1 : 1) * (WEIGHTS.stem / 2);
  return Math.abs(x - stem.x1) < 0.011 && Math.abs(head.y + (anchor[1] / UNITS) * head.size - stem.y1) < 0.011;
}

function lookAtStems(staff, solid, items, say) {
  const heads = solid.filter(({ item }) => item.role === 'head');
  const stems = solid.filter(({ item }) => item.role === 'stem').map(({ item }) => item);
  // A piece of a beam is a parallelogram: its upper left, upper right, lower right and lower left corner.
  const beams = items.filter(({ role }) => role === 'beam').map(({ d }) => {
    const [[l, top], [r, end], , [, foot]] = outline(d);
    return { l, r, thick: foot - top, top: (x) => top + ((end - top) * (x - l)) / (r - l) };
  });
  for (const stem of stems) {
    const from = heads.find(({ item }) => startsAt(stem, item));
    if (!from) say(`the stem at ${stem.at} starts from no head`);
    const long = Math.abs(stem.y2 - stem.y1);
    if (long < (from?.item.size < 1 ? 1.2 : 2)) say(`the stem at ${stem.at} is only ${long.toFixed(2)} long`);
  }
  for (const { events } of staff.voices) {
    for (const event of events) {
      if (event.kind !== 'chord' || event.value === 1) continue;
      const own = stems.filter(({ at, step, w }) => at === event.at && step === event.step && w < WEIGHTS.stem === event.grace);
      if (!own.length) say(`the notes at ${event.at} have no stem`);
      // Grace notes in a row share a beam, whether they come with one or not.
      const group = events.filter(({ kind, beam, grace, at }) => (
        kind === 'chord' && beam === event.beam && grace === event.grace && (beam >= 0 || (grace && at === event.at))
      ));
      if (group.length < 2) continue;
      const met = own.some(({ x1, y2 }) => beams.some(({ l, r, top, thick }) => (
        x1 >= l - 0.001 && x1 <= r + 0.001 && y2 >= top(x1) - 0.002 && y2 <= top(x1) + thick + 0.002
      )));
      if (!met) say(`no stem at ${event.at} meets its beam`);
      if (!event.grace || !own.length) continue;
      // One of them at least is as short as that of a grace note by itself, wherever the note after them stands.
      const [{ y1: foot, y2: tip }] = own;
      const others = stems.filter(({ at, w, y1, y2 }) => at === event.at && w < WEIGHTS.stem && y2 < y1 === tip < foot);
      const long = Math.min(...others.map((stem) => {
        const its = heads.filter(({ item }) => item.at === event.at && item.size < 1)
          .filter(({ all }) => all.l - 0.1 < stem.x1 && all.r + 0.1 > stem.x1);
        return Math.min(...its.map(({ item }) => Math.abs(item.y - stem.y2)));
      }));
      if (long > 2.5) say(`the small stems at ${event.at} are ${long.toFixed(2)} long at least`);
    }
  }
  for (const { l, r, top, thick } of beams) {
    const white = (box, x) => Math.max(top(x) - box.b, box.t - top(x) - thick);
    for (const { item, boxes } of solid) {
      if (!['head', 'sign', 'rest', 'dot', 'staccato'].includes(item.role)) continue;
      // Where either is a small one there is less white between them too. A dot over the middle of a slanted beam may be nearer in one
      // width than in another.
      const least = item.role === 'head' ? 0.5 * Math.min(item.size, thick / WEIGHTS.beam) : item.role === 'staccato' ? 0.15 : 0.08;
      for (const box of boxes) {
        if (box.r < l || box.l > r) continue;
        const places = item.role === 'head' ? [Math.min(Math.max((box.l + box.r) / 2, l), r)] : [Math.max(box.l, l), Math.min(box.r, r)];
        for (const x of places) if (white(box, x) < least) say(`a beam is ${white(box, x).toFixed(2)} from the ${item.role} at ${item.at}`);
      }
    }
  }
}

// What is struck short has a dot and nothing else has. It is as large as any dot and stands on no line: where there is one voice, over or
// under the head its stem starts from and away from that; where there are two, at the end of the stem, which is the outer side of either.
function lookAtShort(staff, items, say) {
  const dots = items.filter(({ role }) => role === 'staccato');
  const heads = items.filter(({ role, size }) => role === 'head' && size === 1);
  const voices = staff.voices.filter(({ events }) => events.some(({ kind, hidden }) => kind === 'chord' || !hidden));
  const alone = voices.length < 2;
  const shorts = voices.flatMap(({ stems, events }) => events.filter(({ short }) => short).map((event) => ({ stems, event })));
  if (dots.length !== shorts.length) say(`${dots.length} dots for ${shorts.length} chords that are struck short`);
  for (const { stems, event } of shorts) {
    const own = (item) => item.at === event.at && item.step === event.step && item.end === event.at + event.length;
    const stem = items.find((item) => (
      item.role === 'stem' && item.w === WEIGHTS.stem && own(item) && (alone || (item.y2 < item.y1) === (stems === 'up'))
    ));
    const up = stem.y2 < stem.y1;
    const head = heads.find((one) => startsAt(stem, one));
    const [x, y, out] = alone ? [middleOf(head), head.y, up ? 1 : -1] : [stem.x1, stem.y2, up ? -1 : 1];
    const stands = (dot) => {
      const away = out * (dot.y - y);
      return own(dot) && Math.abs(middleOf(dot) - x) < 0.01 && away >= (alone ? 1 : 0.5) && away <= (alone ? 1.5 : 1.75);
    };
    if (dots.filter(stands).length !== 1) say(`no dot belongs to the chord at ${event.at} that is struck short`);
  }
  const lines = items.filter(({ role }) => role === 'ledger');
  for (const dot of dots) {
    const what = `the dot of what is struck short at ${dot.at}`;
    const { l, r, b, t } = boxOf(dot);
    if (Math.abs(r - l - 0.4) > 0.001 || Math.abs(b - t - 0.4) > 0.001) say(`${what} is ${(r - l).toFixed(2)} wide`);
    const isOn = (line) => Math.abs(line - dot.y) < 0.45;
    if ([0, 1, 2, 3, 4].some(isOn)) say(`${what} stands on a line`);
    if (lines.some(({ x1, x2, y1 }) => x1 < r && x2 > l && isOn(y1))) say(`${what} stands on a ledger line`);
    if (items.some((item) => item.role === 'tuplet' && touch(boxOf(item), boxOf(dot), 0.15))) say(`${what} meets a tuplet`);
  }
}

function lookAtLedgers(solid, say) {
  const lines = solid.filter(({ item }) => item.role === 'ledger').map(({ item }) => item);
  const heads = solid.filter(({ item }) => item.role === 'head').map(({ item, boxes: [box] }) => ({ item, box }));
  for (const { item, box } of heads) {
    const wanted = [];
    for (let y = -1; y >= item.y; y--) wanted.push(y);
    for (let y = 5; y <= item.y; y++) wanted.push(y);
    for (const y of wanted) {
      const count = lines.filter((line) => line.y1 === y && line.x1 < box.l && line.x2 > box.r).length;
      if (count !== 1) say(`${count} ledger lines at ${y} for the head at ${item.at}`);
    }
  }
  for (const line of lines) {
    const used = heads.some(({ item, box }) => (line.y1 < 0 ? item.y <= line.y1 : item.y >= line.y1) && box.l < line.x2 && box.r > line.x1);
    const rest = solid.some(({ item }) => item.role === 'rest' && item.at === line.at && item.y === line.y1);
    if (!used && !rest) say(`a ledger line at ${line.y1} for nothing at ${line.at}`);
  }
}

// How far a point is from the outline of a shape.
function awayFrom(points, x, y) {
  return Math.min(...points.map(([x2, y2], i) => {
    const [x1, y1] = points.at(i - 1);
    const long = (x2 - x1) ** 2 + (y2 - y1) ** 2;
    const along = long && Math.min(1, Math.max(0, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / long));
    return Math.hypot(x - x1 - along * (x2 - x1), y - y1 - along * (y2 - y1));
  }));
}

function lookAtTies(items, say) {
  const dots = items.filter(({ role }) => role === 'dot' || role === 'staccato').map((item) => ({ item, box: boxOf(item) }));
  const heads = items.filter(({ role }) => role === 'head').map((item) => ({ item, box: boxOf(item) }));
  const flags = items.filter(({ role, kind }) => role === 'flag' && kind === 'glyph').map((item) => ({ item, boxes: inkOf(item) }));
  for (const tie of items.filter(({ role }) => role === 'tie')) {
    const points = outline(tie.d);
    for (const { item, boxes } of flags) {
      const inside = ([x, y]) => boxes.some(({ l, t, r, b }) => x > l && x < r && y > t && y < b);
      if (points.some(inside)) say(`the tie at ${tie.at} runs through the flag at ${item.at}`);
    }
    for (const { item, box } of heads) {
      const [wide, high] = [(box.r - box.l) / 2 + 0.02, (box.b - box.t) / 2 + 0.02];
      const inside = ([x, y]) => ((x - middleOf(item)) / wide) ** 2 + ((y - item.y) / high) ** 2 < 0.98;
      if (points.some(inside)) say(`the tie at ${tie.at} runs into the head at ${item.at}`);
    }
    for (const { item, box: { l, t, r, b } } of dots) {
      const white = awayFrom(points, (l + r) / 2, (t + b) / 2) - (r - l) / 2;
      if (white < 0.18) say(`the tie at ${tie.at} is ${white.toFixed(2)} from the dot at ${item.at}`); // the longest begin very flat
    }
  }
}

// Rests that follow one another in a voice are as far from where a rest usually stands, each like the others.
function lookAtRests(staff, items, say) {
  const rests = items.filter(({ role, kind }) => role === 'rest' && kind === 'glyph');
  // How far the rest of an event stands from its usual height; in two voices there may be two to choose from.
  const waysOf = ({ at, value }) => rests.filter((item) => item.at === at).map(({ y }) => y - (value === 1 ? 1 : 2));
  for (const { events } of staff.voices) {
    let row = [];
    for (const event of [...events, { kind: 'chord' }]) {
      if (event.kind === 'rest' && !event.hidden) {
        row.push(event);
        continue;
      }
      const [first, ...others] = row.map(waysOf);
      const level = !others.length || first.some((way) => others.every((ways) => ways.includes(way)));
      if (!level) say(`the rests from ${row[0].at} on are not level`);
      row = [];
    }
  }
}

// Nothing comes near the line of an 8va.
function lookAtOctave(items, say) {
  const line = items.filter(({ role }) => role === 'octave').flatMap((item) => (item.kind === 'shape' ? partsOf(item.d) : inkOf(item)));
  if (!line.length) return;
  for (const item of items) {
    if (item.role === 'octave') continue;
    if (inkOf(item).some((a) => line.some((b) => touch(a, b, 0.2)))) say(`the 8va is less than 0.2 from the ${item.role} at ${item.at}`);
  }
}

// Points along the edges of all parts of a shape, in short steps.
const edgesOf = (d) => d.split('Z').filter(Boolean).flatMap((part) => outline(part).flatMap(([x1, y1], i, points) => {
  const [x2, y2] = points.at(i - 1);
  const steps = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 0.1) || 1;
  return Array.from({ length: steps }, (_, k) => [x1 + ((x2 - x1) * k) / steps, y1 + ((y2 - y1) * k) / steps]);
}));

// Every head that is struck and has a number has it once, over the staff of the right hand and under that of the left, over or under
// its middle, clear of all other ink, and those of a chord in the order of its keys.
function lookAtFingers(staff, hand, items, fingers, say) {
  const numbers = items.filter(({ role }) => role === 'finger').map((item) => ({ item, box: boxOf(item) }));
  const wanted = staff.voices.flatMap(({ events }) => events).filter(({ step }) => fingers && step >= 0).flatMap((event) => (
    event.notes.filter(({ tieFrom }) => !tieFrom).map(({ midi }) => ({ event, midi, finger: fingers.of(event.step, midi) }))
  )).filter(({ finger }) => finger > 0);
  if (numbers.length !== wanted.length) say(`${numbers.length} numbers for ${wanted.length} heads`);
  for (const { event, midi, finger } of wanted) {
    const isOwn = (item) => item.step === event.step && item.at === event.at && item.midi === midi && item.end === event.at + event.length;
    const heads = items.filter((item) => item.role === 'head' && isOwn(item)); // two where one key is written as two notes
    const own = numbers.find(({ item }) => item.name === `fingering${finger}` && isOwn(item));
    if (!own) {
      say(`no ${finger} for the head at ${event.at}`);
      continue;
    }
    const what = `the ${finger} at ${event.at}`;
    const { t, b } = own.box;
    const off = Math.min(...heads.map((head) => Math.abs(middleOf(own.item) - middleOf(head))));
    if (off > 0.02) say(`${what} is ${off.toFixed(2)} from the middle of its head`);
    if (b - t < fingers.high - 0.001 || b - t > fingers.high * 1.03) say(`${what} is ${(b - t).toFixed(2)} high`);
    const inner = around(heads.map(boxOf));
    const outside = hand === 'R' ? Math.min(0, inner.t) - b : t - Math.max(4, inner.b);
    if (outside < 0.2) say(`${what} is not outside of the staff and its head`);
  }
  if (!numbers.length) return;
  const whiteTo = (box, other) => Math.hypot(Math.max(0, other.l - box.r, box.l - other.r), Math.max(0, other.t - box.b, box.t - other.b));
  const others = items.map((item) => ({ item, all: boxOf(item) }));
  for (const { item, box } of numbers) {
    const what = `the number at ${item.at}`;
    for (const { item: other, all } of others) {
      if (other === item || whiteTo(box, all) >= 0.1) continue;
      const ink = other.kind === 'shape' ? edgesOf(other.d).map(([x, y]) => ({ l: x, r: x, t: y, b: y })) : inkOf(other);
      const white = Math.min(...ink.map((part) => whiteTo(box, part)));
      if (white < 0.1) say(`${what} is ${white.toFixed(2)} from the ${other.role} at ${other.at}`);
    }
    for (const { item: other } of numbers) {
      const isOrdered = other.at !== item.at || other.step !== item.step || (other.midi - item.midi) * (other.y - item.y) <= 0;
      if (!isOrdered) say(`${what} stands on the wrong side of another of its chord`);
    }
  }
}

// The box of a column is that of the ink of all that is struck there.
function lookAtBoxes({ columns, staves }, hand, say) {
  const byStep = (list) => {
    const groups = new Map();
    for (const one of list) {
      const key = `step ${one.step} at ${one.at}`;
      groups.set(key, [...(groups.get(key) ?? []), one]);
    }
    return groups;
  };
  const told = byStep(columns.filter(({ boxes }) => boxes[hand]));
  const ink = byStep(staves[hand].items.filter(({ role, step }) => ['head', 'sign', 'dot', 'roll'].includes(role) && step >= 0));
  for (const key of new Set([...told.keys(), ...ink.keys()])) {
    if (!told.has(key) || !ink.has(key)) {
      say(`${key}: ${ink.has(key) ? 'no box' : 'a box for nothing'}`);
      continue;
    }
    const box = around(told.get(key).map(({ boxes }) => boxes[hand]).map(({ left: l, top: t, right: r, bottom: b }) => ({ l, t, r, b })));
    const all = around(ink.get(key).map(boxOf));
    for (const side of ['l', 't', 'r', 'b']) {
      if (Math.abs(box[side] - all[side]) > 0.02) say(`${key}: the box ends at ${box[side]}, the ink at ${all[side].toFixed(3)}`);
    }
  }
}

function lookAtReach(items, engraved, hand, reach, say) {
  const { top, bottom } = engraved.staves[hand].reach;
  if (!(top <= 0 && bottom >= 4)) say(`the reach is ${top} to ${bottom}`);
  if (reach && (reach[hand].top !== top || reach[hand].bottom !== bottom)) say('the reach is not that of barReach');
  const { left, right, width } = engraved;
  if (!(right <= width)) say(`the bar line stands at ${right} of ${width}`);
  for (const item of items) {
    const { l, r, t, b } = boxOf(item);
    const out = (from, to, what) => say(`${item.role} at ${item.at} goes from ${from.toFixed(2)} to ${to.toFixed(2)}, ${what}`);
    if (t < top - 0.002 || b > bottom + 0.002) out(t, b, `the reach from ${top} to ${bottom}`);
    // Behind the bar line there is nothing but the metre of the next row, and that keeps its distance.
    const [from, to] = item.role === 'metre' && l > right ? [right + 0.5, width] : [left, right];
    if (l < from - 0.002 || r > to + 0.002) out(l, r, `the bar from ${from} to ${to}`);
  }
}

// The bar in several widths, looked at: a list of what is wrong, each with where it was. A width is so many times what the bar needs, or
// 0 for what it likes. `beside`: what stands around it.
function inspect(measure, label, { hands = HANDS, widths = [1, 0], ...beside } = {}) {
  const { least, liked } = barNeeds(measure, hands, beside);
  assert.ok(least > 0 && liked >= least, `${label}: least ${least}, liked ${liked}`);
  const reach = barReach(measure, beside);
  return widths.flatMap((k) => {
    const width = k ? least * k : liked;
    const engraved = engraveBar(measure, { width, hands, ...beside });
    return problems(measure, engraved, { hands, reach, fingers: beside.fingers, share: k && k < 1 ? 0.5 : 1 })
      .map((text) => `${label}, ${hands.join('')}, ${width.toFixed(1)} wide: ${text}`);
  });
}

// Numbers for every head that is struck: those of a chart, or any at all for a bar that belongs to none.
const fingersIn = (chart, high = 1.4) => ({ of: (step, midi) => chart.steps[step].notes.find((note) => note.midi === midi).finger, high });
const anyFingers = (high = 1.4) => ({ of: (step, midi) => 1 + ((3 * step + midi) % 5), high });

// ------------------------------------------------------------ the reader

const ALTERATION = {
  accidentalFlat: -1, accidentalNatural: 0, accidentalSharp: 1, accidentalDoubleFlat: -2, accidentalDoubleSharp: 2,
};

// Reads the head of a row: where its notes stand and which of them the key alters.
function readHead(items) {
  const paper = { lineAt: null, key: new Map(), before: new Map(), octave: 0 };
  readClef(paper, items);
  for (const { name, y } of items.filter(({ role }) => role === 'key')) paper.key.set(letterOf(paper.lineAt(y)), ALTERATION[name]);
  return paper;
}

// A treble clef stands on the line of G4, a bass clef on that of F3.
function readClef(paper, items) {
  const clef = items.find(({ role }) => role === 'clef');
  if (clef) paper.lineAt = (y) => (clef.name === 'gClef' ? 4 : -4) + (clef.y - y) * 2;
}

// Reads a bar of one staff: [{ item, midi }], one for every head. A sign holds for its line to the end of the bar, a tie
// that comes over the bar line brings along what the note was before it, and an 8va counts from its letters to its hook, over
// all bars its line goes on. `paper` goes on to the next bar.
function readBar(paper, items, left) {
  const broken = items.filter(({ role }) => role === 'octave');
  const letters = broken.find(({ kind }) => kind === 'glyph');
  if (letters) {
    assert.equal(paper.octave, 0, 'an 8va begins where none goes on');
    paper.octave = letters.name === 'ottavaAlta' ? 1 : -1;
  }
  const { octave } = paper;
  assert.equal(broken.some(({ kind }) => kind === 'shape'), octave !== 0, 'it has a line from its letters to its hook');
  if (broken.some(isHook)) paper.octave = 0;
  const heads = items.filter(({ role }) => role === 'head').sort((a, b) => middleOf(a) - middleOf(b));
  // A sign belongs to the next head at its height; of two signs in a row before two heads the first to the first.
  const signs = new Map();
  for (const sign of items.filter(({ role }) => role === 'sign').sort((a, b) => a.x - b.x)) {
    const head = heads.find((other) => other.x > sign.x && other.y === sign.y && !signs.has(other));
    assert.ok(head, `a sign at ${sign.x} ${sign.y} stands before no head`);
    signs.set(head, ALTERATION[sign.name]);
  }
  const tied = new Set();
  for (const tie of items.filter(({ role }) => role === 'tie')) {
    const points = outline(tie.d);
    if (Math.min(...points.map(([x]) => x)) > left + 0.01) continue;
    const [x, y] = points.reduce((a, b) => (b[0] > a[0] ? b : a));
    const gap = (head) => Math.hypot(middleOf(head) - x, head.y - y);
    tied.add(heads.reduce((a, b) => (gap(b) < gap(a) ? b : a)));
  }
  const now = new Map();
  const read = heads.map((item) => {
    const line = paper.lineAt(item.y) + 7 * octave;
    // What is tied over is as it was, but it does not count for the notes after it.
    const held = tied.has(item) ? paper.before.get(line) : undefined;
    const alteration = signs.get(item) ?? now.get(line) ?? held ?? paper.key.get(letterOf(line)) ?? 0;
    if (signs.has(item)) now.set(line, alteration);
    return { item, line, alteration, midi: plainKey(line) + alteration };
  });
  paper.before = new Map(read.map(({ line, alteration }) => [line, alteration]));
  readClef(paper, items); // one at the end of the bar counts from the next one on
  return read;
}

// ------------------------------------------------------------ the song

const notations = new Map();
function song(hands, transpose) {
  const key = `${hands} ${transpose}`;
  if (!notations.has(key)) {
    const chart = buildChart(SONG, { hands, transpose });
    notations.set(key, { chart, ...notate(chart) });
  }
  return notations.get(key);
}
const TRANSPOSITIONS = Array.from({ length: 25 }, (_, i) => i - 12);

test('nothing touches in the song, whatever the hands, the key and the width', () => {
  for (const transpose of TRANSPOSITIONS) {
    for (const [name, hands] of Object.entries(CHOICES)) {
      const { measures } = song(name, transpose);
      const found = measures.flatMap((measure, i) => inspect(measure, `transposed by ${transpose}, bar ${measure.number}`, {
        hands,
        // Rows of four bars: every bar has its neighbours beside it, but for the first and the last of a row.
        previous: i % 4 ? measures[i - 1] : null,
        next: i % 4 < 3 ? measures[i + 1] ?? null : null,
        row: transpose % 2 ? measures.slice(i - (i % 4), i - (i % 4) + 4) : null,
        widths: transpose === 0 ? [1, 0, 1.6] : i % 2 ? [1] : [0],
      }));
      assert.deepEqual(found, []);
    }
  }
});

test('the numbers of the fingers touch nothing in the song, and each stands at its head', () => {
  for (const transpose of [0, 1, -11, -5, 6, 12]) {
    const isNear = transpose === 0 || transpose === 1; // the keys a player will have, in every width and with each hand alone
    for (const [name, hands] of isNear ? Object.entries(CHOICES) : [['both', HANDS]]) {
      const { chart, measures } = song(name, transpose);
      const fingers = fingersIn(chart, transpose === 1 ? 1.5 : 1.4);
      const found = measures.flatMap((measure, i) => {
        const beside = {
          hands,
          fingers,
          previous: i % 4 ? measures[i - 1] : null,
          next: i % 4 < 3 ? measures[i + 1] ?? null : null,
          row: measures.slice(i - (i % 4), i - (i % 4) + 4),
        };
        const { tight, least } = barNeeds(measure, hands, beside);
        return inspect(measure, `transposed by ${transpose}, bar ${measure.number}`, {
          ...beside, widths: isNear ? [Math.max(tight / least, 0.9), 0, 1.6] : [i % 2],
        });
      });
      assert.deepEqual(found, []);
    }
  }
});

test('the numbers of the fingers touch nothing in the passages that learners play', () => {
  const asText = (line) => line.trim().split(/\s+/).map((word) => {
    const [names, beats = '1'] = word.split(':');
    return `${names === '-' ? 'r' : names}:${24 * Number(beats)}`;
  }).join(' ');
  for (const [name, hand, , lines] of PASSAGES) {
    const chart = chartOf({ R: 'r:96', L: 'r:96', key: [0, false], [hand]: [lines].flat().map(asText).join(' | ') });
    const { measures } = notate(chart);
    for (const hands of [HANDS, [hand]]) {
      const found = measures.flatMap((measure, i) => inspect(measure, `${name}, bar ${measure.number}`, {
        hands, fingers: fingersIn(chart), previous: measures[i - 1] ?? null, next: measures[i + 1] ?? null, widths: [1, 0, 1.6],
      }));
      assert.deepEqual(found, []);
    }
  }
});

test('every step of the chart has exactly one column, with its keys in it', () => {
  for (const [name, hands] of Object.entries(CHOICES)) {
    for (const transpose of [0, 5]) {
      const { chart, measures } = song(name, transpose);
      const steps = [];
      for (const measure of measures) {
        const { columns, staves } = engraveBar(measure, { width: 30, hands });
        for (const { step, x } of columns) {
          if (step < 0) continue;
          steps.push(step);
          const heads = hands.flatMap((hand) => staves[hand].items.filter((item) => item.role === 'head' && item.step === step));
          const keys = (notes) => notes.map(({ midi }) => midi).sort((a, b) => a - b);
          assert.deepEqual(keys(heads), keys(chart.steps[step].notes));
          assert.ok(heads.some((head) => Math.abs(middleOf(head) - x) < 0.01), `step ${step}: a head stands at its column`);
        }
      }
      assert.deepEqual(steps, chart.steps.map((_, i) => i));
    }
  }
});

test('from heads, signs, clef and key alone a reader gets the keys back', () => {
  let count = 0;
  for (const transpose of TRANSPOSITIONS) {
    for (const [name, hands] of Object.entries(CHOICES)) {
      const { signature, measures } = song(name, transpose);
      const head = engraveHead({ clef: { R: measures[0].staves.R.clef, L: measures[0].staves.L.clef }, signature }, hands);
      for (const hand of hands) {
        const paper = readHead(head.staves[hand]);
        measures.forEach((measure, i) => {
          const engraved = engraveBar(measure, { width: 30, hands, previous: measures[i - 1] ?? null, next: measures[i + 1] ?? null });
          const read = readBar(paper, engraved.staves[hand].items, engraved.left);
          const events = measure.staves[hand].voices.flatMap((voice) => voice.events);
          const written = events.flatMap((event) => event.notes.map(({ midi }) => `${event.at} ${midi}`));
          const label = `transposed by ${transpose}, bar ${measure.number} ${hand}`;
          assert.deepEqual(read.map(({ item, midi }) => `${item.at} ${midi}`).sort(), written.sort(), label);
          for (const { item, midi } of read) assert.equal(item.midi, midi);
          count += read.length;
        });
      }
    }
  }
  // Every note of the song 25 times over, with both hands and with its own alone; two or three leave the piano at the farthest.
  assert.ok(count > 2 * 25 * SONG.notes.length - 500, `${count} heads were read`);
});

test('bars are as wide as was asked for: about 30 spaces for sixteen notes, about 19 for eight eighths', () => {
  near(barNeeds(CASES.even[1]).least, 30, 0.5, 'sixteen sixteenths');
  near(barNeeds(CASES.even[0]).least, 19, 0.5, 'eight eighths');
  const { measures } = song('both', 0);
  const needs = measures.map((measure) => ({ ...barNeeds(measure), count: engraveBar(measure, { width: 30 }).columns.length, measure }));
  const dense = needs.filter(({ count }) => count === 16);
  assert.ok(dense.length > 0 && needs.every(({ count }) => count <= 16));
  // Four to seven signs stand between the notes of these bars of the song, and one before a sixteenth takes up to a space.
  for (const { least, measure } of dense) near(least, 31.5, 1.5, `bar ${measure.number}`);
  assert.ok(Math.max(...needs.map(({ least }) => least)) < 34);
  for (const { least, liked, measure } of needs) near(liked / least, 1.25, 0.15, `what bar ${measure.number} likes by what it needs`);
  // One hand alone never needs more than both.
  for (const measure of measures) for (const hand of HANDS) assert.ok(barNeeds(measure, [hand]).least <= barNeeds(measure).least + 0.01);
});

test('all 75 bars are engraved in less than 60 ms', () => {
  const chart = buildChart(SONG, { hands: 'both', transpose: 0 });
  const times = [];
  // The machine may be busy with other things: what counts is the time of the processor, and that it can be done once is enough. One
  // that has more to do than it has processors takes longer for the same, too.
  const limit = os.loadavg()[0] > os.availableParallelism() ? 120 : 60;
  while (times.length < 40 && !times.some((ms) => ms < limit)) {
    const { measures } = notate(chart); // new ones every time: what was worked out for a measure is kept
    assert.equal(measures.length, 75);
    const before = process.cpuUsage();
    for (const measure of measures) barReach(measure);
    const widths = measures.map((measure) => barNeeds(measure).liked);
    measures.forEach((measure, i) => engraveBar(measure, { width: widths[i] }));
    const { user, system } = process.cpuUsage(before);
    times.push((user + system) / 1000);
  }
  assert.ok(times.some((ms) => ms < limit), `they take ${times.map((ms) => ms.toFixed(0))} ms`);
});

// ------------------------------------------------------------ other bars

test('nothing touches in bars with everything that imported songs bring', () => {
  for (const [name, list] of Object.entries(CASES)) {
    list.forEach((measure, i) => {
      for (const hands of Object.values(CHOICES)) {
        assert.deepEqual(inspect(measure, `${name} ${i + 1}`, { hands, widths: [1, 0, 1.6] }), []);
        const beside = { previous: list[i - 1] ?? null, next: list[i + 1] ?? null };
        assert.deepEqual(inspect(measure, `${name} ${i + 1} in a row`, { hands, ...beside }), []);
        assert.deepEqual(inspect(measure, `${name} ${i + 1} in a row that is known`, { hands, ...beside, row: list }), []);
        const ending = { ...beside, last: true, row: list.slice(0, i + 1) };
        assert.deepEqual(inspect(measure, `${name} ${i + 1} at the end of a row`, { hands, ...ending }), []);
      }
    });
  }
});

test('the numbers of the fingers touch nothing in bars with everything that imported songs bring, nor in bars nobody wrote', () => {
  for (const [name, list] of Object.entries(CASES)) {
    list.forEach((measure, i) => {
      for (const hands of Object.values(CHOICES)) {
        for (const high of [1.4, 1.5]) {
          const beside = { hands, fingers: anyFingers(high), previous: list[i - 1] ?? null, next: list[i + 1] ?? null, row: list };
          assert.deepEqual(inspect(measure, `${name} ${i + 1}`, { ...beside, widths: [1, 0, 1.6] }), []);
        }
      }
    });
  }
  for (let seed = 1; seed <= 200; seed++) {
    const beside = { hands: Object.values(CHOICES)[seed % 3], fingers: anyFingers() };
    assert.deepEqual(inspect(randomBar(seed), `random bar ${seed}`, beside), []);
  }
});

test('nothing touches in bars nobody wrote', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const measure = randomBar(seed);
    assert.deepEqual(inspect(measure, `random bar ${seed}`, { hands: Object.values(CHOICES)[seed % 3] }), []);
  }
  for (let seed = 1; seed <= 60; seed++) {
    const measures = randomBars(seed);
    // Four bars in a row, which is known or not, and the first one of the next.
    const row = seed % 2 ? measures.slice(0, 4) : null;
    measures.slice(0, 4).forEach((measure, i) => {
      const beside = { previous: measures[i - 1] ?? null, next: measures[i + 1], last: i === 3, row };
      assert.deepEqual(inspect(measure, `random row ${seed}, bar ${i + 1}`, { hands: Object.values(CHOICES)[seed % 3], ...beside }), []);
    });
  }
});

test('the geometry finds what is wrong', () => {
  const measure = bar('4/4', { R: ['16C6( 16_Eb5 16E5 16F5) 4.C5 8r 8F4\' 8r'], L: ['4C3 4D3~ 4~D3 4_Eb3+G3'] });
  const { liked } = barNeeds(measure);
  const engraved = engraveBar(measure, { width: liked });
  assert.deepEqual(problems(measure, engraved, { reach: barReach(measure) }), []);
  const spoil = (change, expected) => {
    const copy = structuredClone(engraved);
    change(copy, (role, at, hand = 'R') => copy.staves[hand].items.find((item) => item.role === role && item.at === at));
    const found = problems(measure, copy, { reach: barReach(measure) });
    assert.ok(found.some((text) => expected.test(text)), `${expected}: ${found}`);
  };
  spoil((_, item) => (item('head', 24).x += 0.1), /stem at 24 starts from no head/);
  spoil((_, item) => (item('head', 6).x -= 0.3), /sign at 6 is .* from a head/);
  spoil((_, item) => (item('head', 12).x -= 1.2), /head at 6 and head at 12 are/);
  spoil((_, item) => (item('sign', 6).x -= 0.6), /sign at 6 are/);
  spoil((_, item) => (item('stem', 12).y2 += 0.6), /no stem at 12 meets its beam/);
  spoil((_, item) => (item('stem', 24).y2 = 3), /stem at 24 is only/);
  spoil((_, item) => (item('head', 72, 'L').x -= 0.5), /the stem at 72 goes through a head/);
  spoil(({ staves }, item) => {
    const head = item('head', 72, 'L');
    staves.L.items.push({ ...head, y: head.y + 0.5 });
  }, /two heads at 72 lie on each other/);
  spoil((_, item) => (item('dot', 24).y = 1), /dot at 24 stands on a line/);
  spoil((_, item) => (item('dot', 24).x -= 0.3), /dot and head meet at 24/);
  spoil((_, item) => (item('staccato', 72).y -= 0.5), /struck short at 72 stands on a line/);
  spoil((_, item) => (item('staccato', 72).y -= 3), /no dot belongs to the chord at 72/);
  spoil((_, item) => (item('staccato', 72).x += 0.1), /no dot belongs to the chord at 72/);
  spoil((_, item) => (item('staccato', 72).size = 0.8), /struck short at 72 is 0.32 wide/);
  spoil(({ staves }, item) => staves.R.items.splice(staves.R.items.indexOf(item('staccato', 72)), 1), /0 dots for 1 chords/);
  spoil((_, item) => (item('beam', 0).d = 'M3 0L6 0L6 .5L3 .5Z'), /a beam is .* from the head at/);
  spoil((_, item) => (item('tie', 24, 'L').d = 'M8 2C9 2 12 2 14 2L14 2.1C12 2.1 9 2.1 8 2.1Z'), /tie at 24 runs into the head/);
  spoil(({ staves }) => staves.R.items.splice(staves.R.items.findIndex(({ role }) => role === 'ledger'), 1), /0 ledger lines at -1/);
  spoil(({ staves }, item) => staves.R.items.push({ ...item('ledger', 0), at: 24, x1: 14, x2: 16 }), /ledger line at -1 for nothing at 24/);
  spoil(({ staves }) => (staves.R.reach.top += 0.5), /the reach from/);
  spoil((_, item) => (item('head', 72, 'L').x = NaN), /x is NaN/);
  spoil(({ columns }) => (columns[3].x = columns[2].x), /column 3 does not stand behind/);
  spoil(({ columns }) => (columns[4].boxes.R.right -= 0.1), /step 4 at 24: the box ends at/);
  spoil(({ columns }) => delete columns[4].boxes.L, /step 4 at 24: no box/);
  spoil(({ columns }) => (columns[5].boxes.L = columns[4].boxes.L), /at 48: a box for nothing/);
  spoil(({ staves }, item) => {
    const [x, y] = outline(item('tie', 24, 'L').d)[3];
    staves.L.items.push({ ...item('dot', 24), x: x - 0.2, y: y + 0.3 });
  }, /tie at 24 is .* from the dot/);
  spoil(({ staves }, item) => {
    staves.R.items.push({ ...item('head', 0), role: 'octave', name: 'ottavaAlta', step: -1, midi: null, at: null });
  }, /the 8va is less than 0.2 from the head at 0/);
  spoil((copy) => (copy.right /= 2), /goes from .* to .*, the bar from 0 to/);
  const rests = bar('4/4', { R: ['4C5 8r 16r 16C5 2C5'] });
  const uneven = engraveBar(rests, { width: 30 });
  assert.deepEqual(problems(rests, uneven), []);
  uneven.staves.R.items.find(({ role }) => role === 'rest').y -= 1;
  assert.match(problems(rests, uneven).join(), /the rests from 24 on are not level/);
  const graces = bar('4/4', { R: ['g8E4 g8E4 1C5'] });
  const small = engraveBar(graces, { width: 20 });
  assert.deepEqual(problems(graces, small), []);
  small.staves.R.items.find(({ role }) => role === 'head').y -= 0.8;
  assert.match(problems(graces, small).join(), /a beam is .* from the head at 0/);
});

// ------------------------------------------------------------ what a musician expects

const engrave = (measure, { hands = HANDS, ...options } = {}) => (
  engraveBar(measure, { width: barNeeds(measure, hands, options).liked, hands, ...options })
);
const at = (engraved, role, place, hand = 'R') => engraved.staves[hand].items.filter((item) => item.role === role && item.at === place);
const upward = (stem) => stem.y2 < stem.y1;

test('stems point to the middle of the staff and are an octave long', () => {
  const stemOf = (note, hand = 'R') => {
    const measure = bar('4/4', { [hand]: [`4${note} 4r 2r`] });
    const [stem] = at(engrave(measure), 'stem', 0, hand);
    return { up: upward(stem), end: stem.y2, long: Math.abs(stem.y2 - at(engrave(measure), 'head', 0, hand)[0].y) };
  };
  for (const [note, up] of [['F4', true], ['A4', true], ['B4', false], ['C5', false], ['G5', false]]) {
    assert.deepEqual([stemOf(note).up, stemOf(note).long], [up, 3.5], note);
  }
  for (const [note, up] of [['A2', true], ['C3', true], ['D3', false], ['F3', false]]) assert.equal(stemOf(note, 'L').up, up, note);
  // From farther out than one ledger line they come back to the middle line.
  assert.equal(stemOf('C4').long, 3.5);
  for (const note of ['E6', 'C6', 'A3', 'F3']) assert.equal(stemOf(note).end, 2, note);
  // Of a chord the head farthest from the middle decides; when two are as far, the stem goes down.
  assert.equal(stemOf('F4+C5').up, true);
  assert.equal(stemOf('A4+F5').up, false);
  assert.equal(stemOf('G4+D5').up, false);
});

test('beams follow the notes, but never as steeply; repeated notes and hollows have level ones', () => {
  const beamOf = (notes) => {
    const [a, b, c, d] = notes.split(' ');
    const engraved = engrave(bar('4/4', { R: [`8${a}( 8${b} 8${c} 8${d}) 2r`] }));
    const ends = [0, 12, 24, 36].map((place) => at(engraved, 'stem', place)[0].y2);
    return { rise: ends[0] - ends[3], up: upward(at(engraved, 'stem', 0)[0]) };
  };
  assert.equal(beamOf('A4 A4 A4 A4').rise, 0);
  assert.equal(beamOf('C5 E5 C5 E5').rise, 0, 'a pattern');
  assert.equal(beamOf('C5 A4 B4 D5').rise > 0.5, false, 'a hollow');
  for (const [notes, way] of [['C5 D5 E5 F5', 1], ['F5 E5 D5 C5', -1], ['E4 F4 G4 A4', 1], ['C4 E4 G4 C5', 1]]) {
    const { rise } = beamOf(notes);
    assert.ok(rise * way > 0.2 && rise * way <= 1.25, `${notes}: ${rise}`);
  }
  assert.equal(beamOf('C5 D5 E5 F5').up, false);
  assert.equal(beamOf('E4 F4 G4 A4').up, true);
});

test('two notes a step apart stand on both sides of the stem, the lower one left', () => {
  for (const [low, high] of [['C5', 'D5'], ['F4', 'G4']]) {
    const engraved = engrave(bar('4/4', { R: [`4${low}+${high} 4r 2r`] }));
    const [stem] = at(engraved, 'stem', 0);
    const heads = at(engraved, 'head', 0).sort((a, b) => b.y - a.y);
    assert.ok(middleOf(heads[0]) < stem.x1 && middleOf(heads[1]) > stem.x1, `${low} ${high}`);
    near(boxOf(heads[1]).l - boxOf(heads[0]).r, -WEIGHTS.stem, 0.005, 'both touch the stem');
  }
});

test('of two voices a step apart the lower one stands right, and wholly so when it has a second itself', () => {
  const heads = (staves) => at(engrave(bar('4/4', { R: staves })), 'head', 0).map((head) => ({ x: head.x, y: head.y }));
  const [upper, lower] = heads(['up: 4D5 2.D5', 'down: 4C5 2.C5']).sort((a, b) => a.y - b.y);
  near(lower.x - upper.x, GLYPHS.noteheadBlack.box[2] / UNITS - WEIGHTS.stem, 0.01, 'their stems are one line');
  const three = heads(['up: 4D5 2.D5', 'down: 4_Cb5+^C#5 2.C5']).sort((a, b) => a.x - b.x);
  assert.equal(three[0].y, 1);
  assert.ok(three[1].x > three[0].x + 1.18, 'nothing of the lower chord is under the upper note');
  // The same note in both voices is one head with two stems.
  const shared = heads(['up: 4C5 2.D5', 'down: 4C5 2.C5']);
  assert.deepEqual(shared[0], shared[1]);
  // Unless one of them is hollow.
  const [black, hollow] = heads(['up: 4C5 2.D5', 'down: 2C5 2C5']);
  assert.notEqual(black.x, hollow.x);
});

test('signs of a chord take as few columns as they can', () => {
  const signs = (chord) => at(engrave(bar('4/4', { R: [`4${chord} 4r 2r`] })), 'sign', 0).sort((a, b) => a.x - b.x);
  const columns = (chord) => new Set(signs(chord).map(({ x }) => x)).size;
  assert.equal(columns('_Eb4+_Eb5'), 1, 'an octave');
  assert.equal(columns('_Eb4+_Db5'), 1, 'a seventh');
  assert.equal(columns('_Eb4+_Gb4'), 2, 'a third');
  assert.equal(columns('_Eb4+_Gb4+_Eb5'), 2, 'an octave with a third in it');
  assert.equal(columns('^C#4+^F#4+^C#5'), 2, 'an octave with a ledger line at one end');
  assert.equal(columns('_Eb4+_Gb4+_Bb4+_Eb5'), 3, 'an octave with two between');
  // A note and the same note raised: signs in the order of the heads.
  assert.deepEqual(signs('_Db5+=D5').map(({ name }) => name), ['accidentalFlat', 'accidentalNatural']);
  assert.deepEqual(signs('=F4+^F#4').map(({ name }) => name), ['accidentalNatural', 'accidentalSharp']);
});

test('dots stand in the spaces: over the line of their note, under it in the lower voice', () => {
  const dots = (staves, place = 0) => at(engrave(bar('4/4', staves)), 'dot', place).map(({ y }) => y).sort((a, b) => a - b);
  assert.deepEqual(dots({ R: ['2.C5 4r'] }), [1.5]);
  assert.deepEqual(dots({ R: ['2.B4 4r'] }), [1.5]);
  assert.deepEqual(dots({ R: ['2.G4+B4+D5 4r'] }), [0.5, 1.5, 2.5]);
  assert.deepEqual(dots({ R: ['2.A4+B4 4r'] }), [1.5, 2.5]);
  assert.deepEqual(dots({ R: ['up: 2.D5 4r', 'down: 2.G4 4r'] }), [0.5, 3.5]);
  const two = at(engrave(bar('4/4', { R: ['4..C5 16C5 2r'] })), 'dot', 0);
  assert.equal(two.length, 2);
  assert.ok(two[1].x > two[0].x + 0.5 && two[1].y === two[0].y);
});

test('what is struck short has its dot at the head, away from the stem, in the first space that is free', () => {
  // How far from the head its dot stands, over it (-) or under it.
  const dotOf = (notes, hand = 'R') => {
    const engraved = engrave(bar('4/4', { [hand]: [`8${notes}' 8r 4r 2r`] }));
    const [stem] = at(engraved, 'stem', 0, hand);
    const head = at(engraved, 'head', 0, hand).find((one) => startsAt(stem, one));
    const [dot] = at(engraved, 'staccato', 0, hand);
    near(middleOf(dot), middleOf(head), 0.002, `${notes}: over or under the middle of the head`);
    return dot.y - head.y;
  };
  // In a space the next one, on a line half a space more.
  for (const [note, away] of [['C5', -1], ['D5', -1.5], ['B4', -1.5], ['A4', 1], ['G4', 1.5]]) assert.equal(dotOf(note), away, note);
  // Where the staff ends there is no line to keep off.
  for (const [note, away] of [['E5', -1], ['F5', -1], ['G5', -1], ['A5', -1], ['E6', -1], ['F4', 1], ['E4', 1], ['C4', 1], ['G3', 1]]) {
    assert.equal(dotOf(note), away, note);
  }
  assert.deepEqual([dotOf('F3', 'L'), dotOf('G2', 'L')], [-1.5, 1]);
  // Of a chord it is at the head the stem starts from, also where that has another one beside it.
  assert.deepEqual([dotOf('C5+E5+G5'), dotOf('E4+G4+C5'), dotOf('F4+G4'), dotOf('C5+D5')], [-1, 1, 1, -1.5]);
  // Under a beam the stem may point the other way, and the dot stands between the note and the staff: there are ledger lines too.
  const leaps = engrave(bar('4/4', { R: ["8C4'( 8D6') 8B3'( 8E6') 8A3'( 8F6') 8C6'( 8G3')"] }));
  const dots = [0, 24, 48, 72].map((place) => at(leaps, 'staccato', place)[0].y);
  assert.deepEqual(dots, [3.5, 4.5, 4.5, -0.5]);
});

test('with two voices the dots stand on the outer side, at the ends of the stems, and the number of a triplet beyond them', () => {
  const measure = bar('4/4', { R: ["up: 8E5' 8r {3:2 8G5'( 8A5' 8B5') } 8D4' 8r 4E5", "down: 8C5'( 8A4') 4B4 4F3 8C5' 8r"] });
  const engraved = engrave(measure);
  for (const [place, up] of [[0, true], [0, false], [12, false], [24, true], [40, true], [48, true], [72, false]]) {
    const stem = at(engraved, 'stem', place).find((one) => upward(one) === up);
    const dot = at(engraved, 'staccato', place).find(({ y }) => y < 2 === up);
    near(middleOf(dot), stem.x1, 0.002, `at ${place} in the middle of its stem`);
    const beyond = up ? stem.y2 - dot.y : dot.y - stem.y2;
    assert.ok(beyond > 0.59 && beyond < 1.6, `at ${place} ${beyond} from its end`);
  }
  assert.equal(at(engraved, 'staccato', 48)[0].y, -0.5, 'where the stem ends in the staff it stands in a space');
  const [number] = at(engraved, 'tuplet', 24);
  assert.ok(boxOf(number).b < Math.min(...[24, 32, 40].map((place) => boxOf(at(engraved, 'staccato', place)[0]).t)) - 0.2);
});

test('rests stand in the middle; with two voices each on the side of its own', () => {
  const [rest] = at(engrave(bar('4/4', { R: ['4r 4C5 2C5'] })), 'rest', 0);
  assert.equal(rest.y, 2);
  const engraved = engrave(CASES.voices[0]);
  assert.ok(at(engraved, 'rest', 0, 'L')[0].y < 2, 'over the lower voice');
  const lower = engrave(bar('4/4', { R: ['up: 2A4 2A4', 'down: 4r 4F4 2F4'] }));
  assert.ok(boxOf(at(lower, 'rest', 0)[0]).t > boxOf(at(lower, 'head', 0)[0]).b, 'under the upper voice');
  // A rest for the sum is not seen; one of a whole bar stands in its middle and hangs from the second line.
  assert.equal(engrave(bar('4/4', { R: ['up: 2C5 2C5', 'down: 2x 2F4'] })).staves.R.items.some(({ role }) => role === 'rest'), false);
  for (const metre of ['4/4', '3/4', '6/8']) {
    const whole = engrave(bar(metre, { L: [metre === '4/4' ? '1C3' : '2.C3'] }));
    const [own] = at(whole, 'rest', 0);
    assert.deepEqual([own.name, own.y], ['restWhole', 1]);
    near(middleOf(own), whole.width / 2, 0.01, 'the middle of the bar');
  }
});

test('a rest that stands for both voices, since the other one shows nothing meanwhile, is in the middle', () => {
  const heights = (R) => at(engrave(bar('4/4', { R })), 'rest', 48).map(({ y }) => y);
  assert.deepEqual(heights(['up: 2C5 4r 4D5', 'down: 2E4 4x 4F4']), [2]);
  assert.deepEqual(heights(['up: 2C5 4x 4D5', 'down: 2E4 4r 4F4']), [2]);
  // Where something else sounds on, it is the rest of its own voice alone.
  assert.ok(heights(['up: 2C5 4r 4D5', 'down: 2.E4 4F4'])[0] < 2);
  assert.ok(heights(['up: 2.C5 4D5', 'down: 2E4 4r 4F4'])[0] > 2);
  // Those that follow one another stay level, also when only one of them is for both.
  const row = engrave(bar('4/4', { R: ['up: 2C5 8r 8r 4D5', 'down: 2E4 8F4 8x 4F4'] }));
  assert.equal(at(row, 'rest', 48)[0].y, at(row, 'rest', 60)[0].y);
  assert.ok(at(row, 'rest', 60)[0].y < 2);
});

test('rests that follow one another in a voice stand level: the one that has to go farthest takes the others along', () => {
  const rests = (staves, hand = 'R') => engrave(bar('4/4', staves)).staves[hand].items
    .filter(({ role, kind }) => role === 'rest' && kind === 'glyph').map(({ at: place, y }) => [place, y]);
  // Only the first of the two has the A4 of the lower voice in its way.
  assert.deepEqual(rests({ R: ['up: 2C5 8r 16r 16E5 4G5', 'down: 2x 4.A4 8x'] }), [[48, 0], [60, 0]]);
  assert.deepEqual(rests({ R: ['up: 2C5 8r 16r 16E5 4G5', 'down: 2x 4.F4 8x'] }), [[48, 1], [60, 1]]);
  // A note between them parts them.
  assert.deepEqual(rests({ R: ['up: 2D5 8r 16D5 16r 4A5', 'down: 2x 4.A4 8x'] }), [[48, 0], [66, 1]]);
  // That of a whole note hangs from the line above the others, and goes as far from there.
  const long = engrave(bar('6/4', { R: ['up: 2F4 1A4', 'down: 2r 1r'] }));
  assert.deepEqual([0, 48].map((place) => at(long, 'rest', place)[0].y), [5, 4]);
  // Under a beam that rises they are as low as the lower one has to be.
  const under = rests({ R: ['8C3( 8r 8r 8G3) 2C5'] });
  assert.equal(under[0][1], under[1][1]);
});

test('ties bend away from the stem, and the halves of one over the bar line meet', () => {
  const list = CASES.ties;
  const bow = (tie) => {
    const points = outline(tie.d);
    const [first] = points;
    const top = points.reduce((a, b) => (Math.abs(b[1] - first[1]) > Math.abs(a[1] - first[1]) ? b : a));
    return { up: top[1] < first[1], points };
  };
  const whole = engrave(list[0], { next: list[1] });
  assert.equal(bow(at(whole, 'tie', 48)[0]).up, true, 'E5 has its stem down');
  const chord = at(whole, 'tie', 0, 'L').sort((a, b) => outline(a.d)[0][1] - outline(b.d)[0][1]);
  assert.deepEqual([bow(chord[0]).up, bow(chord[2]).up], [true, false], 'the upper ones of a chord bend up, the lower ones down');
  let count = 0;
  list.slice(0, -1).forEach((measure, i) => {
    const before = engrave(measure, { next: list[i + 1] });
    const after = engrave(list[i + 1], { previous: measure });
    for (const hand of HANDS) {
      const halves = [before, after].map(({ staves, width }, side) => staves[hand].items
        .filter(({ role }) => role === 'tie')
        .map((tie) => ({ midi: tie.midi, edge: outline(tie.d).filter(([x]) => Math.abs(x - (side ? 0 : width)) < 1e-6).map(([, y]) => y) }))
        .filter(({ edge }) => edge.length)
        .map(({ midi, edge }) => ({ midi, top: Math.min(...edge), foot: Math.max(...edge) }))
        .sort((a, b) => a.midi - b.midi));
      assert.deepEqual(halves[0], halves[1], `bar ${i + 1} ${hand}`);
      count += halves[0].length;
      for (const { top, foot } of halves[0]) near(foot - top, WEIGHTS.tieMiddle, 0.002, 'as thick as in the middle');
    }
  });
  assert.equal(count, 1 + 3 + 1 + 1 + 1 + 4 + 2 + 5);
  // In two voices it bends to the side of its voice, unless the other one is struck there and not on the other side.
  const crossed = (lower) => {
    const measure = bar('4/4', { R: ['up: 2C5~ 2~C5', `down: 4F4 4${lower} 2F4`] });
    const engraved = engrave(measure);
    assert.deepEqual(problems(measure, engraved), []);
    return bow(at(engraved, 'tie', 0)[0]).up;
  };
  assert.equal(crossed('A4'), true);
  assert.equal(crossed('D5'), false);
  // Where a flag hangs in its way, it passes between that and the head, and a stem that goes up makes room for it.
  const flagged = bar('4/4', { R: ['up: 8C5~ 4~C5 8C5 2C5', 'down: 8F4~ 4~F4 8F4 2F4'], L: ['4A1+A2 8G1~+G2~ 4.~G1+~G2 4A1+A2'] });
  const drawn = engrave(flagged);
  assert.deepEqual(problems(flagged, drawn), []);
  assert.deepEqual(at(drawn, 'tie', 0).map((tie) => bow(tie).up), [true, false]);
  const length = ({ y1, y2 }) => Math.abs(y1 - y2);
  const stems = [0, 36].map((place) => at(drawn, 'stem', place).sort((a, b) => a.y2 - b.y2).map(length));
  assert.ok(stems[0][0] > stems[1][0] + 0.5, 'the upper voice has a longer stem over a tie');
  assert.equal(stems[0][1], stems[1][1], 'the lower one does not need it');
  // When only the second bar has two voices, the tie goes to the side of its voice from the start.
  const one = bar('4/4', { R: ['2C5 2E5~'] });
  const two = bar('4/4', { R: ['up: 2G5 2G5', 'down: 2~E5 2E5'] });
  assert.equal(bow(at(engrave(one), 'tie', 48)[0]).up, true);
  assert.equal(bow(at(engrave(one, { next: two }), 'tie', 48)[0]).up, false);
  assert.equal(bow(at(engrave(two, { previous: one }), 'tie', 0)[0]).points[0][1] > at(engrave(two), 'head', 0)[1].y, true);
  // But not through the flag of its note, which hangs just where it would begin.
  const short = bar('4/4', { R: ['2r 4r 8r 8A4~'] });
  const shared = bar('4/4', { R: ['up: 4~A4 2.C5', 'down: 1C4'] });
  for (const [measure, place, options] of [[short, 84, { next: shared }], [shared, 0, { previous: short }]]) {
    const engraved = engrave(measure, options);
    assert.deepEqual(problems(measure, engraved), []);
    const { y } = at(engraved, 'head', place).find(({ midi }) => midi === 69);
    assert.ok(outline(at(engraved, 'tie', place)[0].d).every(([, height]) => height > y), 'it bends down in both bars');
  }
});

test('a tie over the bar line is one bow: it is highest before the line, and goes through that and on to the note on its way down', () => {
  const [one, two] = [bar('4/4', { R: ['2E5 2E5~'], L: ['2C3 2C3~'] }), bar('4/4', { R: ['2~E5 2E5'], L: ['2~C3 2C3'] })];
  for (const [hand, way] of [['R', 1], ['L', -1]]) { // the one is above its note, the other below: `way` is to the note
    for (const wider of [1, 1.6]) {
      const wide = (measure) => barNeeds(measure).liked * wider;
      const before = engraveBar(one, { width: wide(one), next: two });
      const [first] = at(before, 'tie', 48, hand).map(({ d }) => outline(d));
      const [second] = at(engraveBar(two, { width: wide(two), previous: one }), 'tie', 0, hand).map(({ d }) => outline(d));
      // The outer edge of each, from left to right; the other edge comes after it in the outline.
      const edge = (points) => points.slice(0, points.length / 2).map(([x, y]) => [x, way * y]).sort((a, b) => a[0] - b[0]);
      const [rising, falling] = [edge(first), edge(second)];
      const top = rising.reduce((a, b) => (b[1] < a[1] ? b : a));
      const [begin, line] = [rising[0], rising[rising.length - 1]];
      const label = `${hand}, ${wider} times as wide`;
      near(line[0], before.right, 0.01, `${label}: the line`);
      const along = (top[0] - begin[0]) / (line[0] - begin[0]);
      assert.ok(along > 0.5 && along < 0.9, `${label}: highest at ${along.toFixed(2)} of the way to the line`);
      assert.ok(line[1] > top[1] + 0.04, `${label}: on its way down at the line`);
      falling.slice(1).forEach(([, y], i) => assert.ok(y > falling[i][1], `${label}: it goes down behind the line`));
      const slope = ([a, b]) => (b[1] - a[1]) / (b[0] - a[0]);
      near(slope(rising.slice(-2)), slope(falling.slice(0, 2)), 0.08, `${label}: as steep on either side of the line`);
    }
  }
});

test('a tie passes over the dot of its note, wherever that stands and however wide the bar is', () => {
  // The white between each tie and the nearest dot, and how far its ends are from the middle of the head they belong to.
  const look = (measure, options = {}) => [1, 1.3, 2.5].flatMap((k) => {
    const engraved = engraveBar(measure, { width: barNeeds(measure, HANDS, options).least * k, ...options });
    return HANDS.flatMap((hand) => {
      const { items } = engraved.staves[hand];
      const dots = items.filter(({ role }) => role === 'dot').map(boxOf);
      return items.filter(({ role }) => role === 'tie').map((tie) => {
        const points = outline(tie.d);
        const white = Math.min(...dots.map(({ l, t, r, b }) => awayFrom(points, (l + r) / 2, (t + b) / 2) - (r - l) / 2));
        const head = items.find(({ role, at: place, midi }) => role === 'head' && place === tie.at && midi === tie.midi);
        return { label: `${hand} at ${tie.at}, ${tie.midi}`, white, off: Math.abs(points[0][1] - head.y) };
      });
    });
  });
  const list = [
    // A tie that begins right of a stem. Then one over a stem that goes down, and one under the lower voice.
    [bar('4/4', { R: ['2C5 4.G4~+=B4~ 8~G4+~B4'], L: ['1C3'] })],
    [bar('9/8', { R: ['2.D5~ 4.~D5'], L: ['up: 2.F3~ 4.~F3', 'down: 2.B2~ 4.~B2'] })],
    // A whole chord over the bar line. A second under it has its dot below the line, where the lowest tie begins.
    [bar('4/4', { R: ['4E5 2.B4~'], L: ['4G2 2.A2~+D3~+F3~'] }), bar('4/4', { R: ['1~B4'], L: ['1~A2+~D3+~F3'] })],
    [bar('4/4', { R: ['2.E4~+F4 4~E4'], L: ['1C3'] })],
  ];
  for (const [measure, next = null] of list) {
    for (const { label, white, off } of look(measure, { next })) {
      assert.ok(white >= 0.2, `${label}: ${white.toFixed(2)} from the dot`);
      assert.ok(off < 1.05, `${label}: ${off.toFixed(2)} from its head`);
    }
  }
  // Where the dot stands beside the head there is nothing to pass over.
  for (const { off } of look(bar('4/4', { R: ['2.C5~ 4~C5'], L: ['1C3'] }))) near(off, 0.64, 0.06, 'as near to the head as any tie');
});

test('a tuplet has its number, and a bracket only where no beam holds it together', () => {
  const kinds = (engraved, hand, places) => engraved.staves[hand].items
    .filter((item) => item.role === 'tuplet' && item.at >= places[0] && item.at < places[1]).map(({ kind, name }) => name ?? kind);
  const [plain, mixed, odd] = CASES.tuplets.map((measure) => engrave(measure));
  for (const from of [0, 24, 48, 72]) assert.deepEqual(kinds(plain, 'R', [from, from + 24]), ['tuplet3']);
  assert.deepEqual(kinds(mixed, 'R', [0, 48]).sort(), ['shape', 'shape', 'tuplet3']);
  assert.deepEqual(kinds(mixed, 'R', [72, 96]).sort(), ['shape', 'shape', 'tuplet3']);
  assert.deepEqual(kinds(mixed, 'L', [0, 24]), ['tuplet3'], 'the beam goes over the rest in it');
  assert.deepEqual([kinds(odd, 'L', [0, 24]), kinds(odd, 'L', [48, 72])], [['tuplet5'], ['tuplet7']]);
});

test('columns are shared by both staves, and long notes get more room, but less than in proportion', () => {
  const measure = bar('4/4', { R: ['8C5( 8D5) 4C5 2C5'], L: ['4C3 4C3 4C3 4C3'] });
  for (const width of [18, 25, 40]) {
    const { columns, staves } = engraveBar(measure, { width });
    assert.deepEqual(columns.map(({ at: place, step }) => [place, step]), [[0, 0], [12, 1], [24, 2], [48, 3], [72, 4]]);
    for (const hand of HANDS) {
      for (const head of staves[hand].items.filter(({ role }) => role === 'head')) {
        near(middleOf(head), columns.find((column) => column.at === head.at).x, 0.002, `${hand} at ${head.at}`);
      }
    }
    const [eighth, , quarter] = columns.slice(1).map(({ x }, i) => x - columns[i].x);
    assert.ok(quarter > eighth * 1.2 && quarter < eighth * 1.7, `${width}: ${eighth} ${quarter}`);
  }
  // Triplets against eighths stay even.
  const against = engrave(bar('4/4', { R: ['{3:2 8C5( 8D5 8E5) } 4r 2r'], L: ['8C3( 8D3) 4r 2r'] }));
  const [a, , , b, c] = [0, 8, 12, 16, 24].map((place) => against.columns.find((column) => Math.abs(column.at - place) < 0.01).x);
  const second = against.columns.find((column) => column.at === 8).x;
  near(second - a, b - second, 0.25, 'the first and the second note of the triplet');
  near(b - second, c - b, 0.6, 'the second and the third');
});

test('every item says where the value is over that it belongs to', () => {
  const endsOf = (engraved, role, place, hand = 'R') => at(engraved, role, place, hand).map(({ end }) => end).sort((a, b) => a - b);
  const voices = engrave(bar('4/4', { R: ['up: 2.C5 8C5 8r', 'down: 8E4( 16F4) 16x 2G4 4F4'] }));
  for (const role of ['head', 'stem']) assert.deepEqual(endsOf(voices, role, 0), [12, 72], role);
  assert.deepEqual([endsOf(voices, 'beam', 0), endsOf(voices, 'beam', 12)], [[12], [18]], 'a piece of a beam, and that of a sixteenth');
  assert.deepEqual([endsOf(voices, 'dot', 0), endsOf(voices, 'flag', 72), endsOf(voices, 'rest', 84)], [[72], [84], [96]]);
  const tied = engrave(bar('4/4', { R: ['2C5~ 4~C5 {3:2 8C5( 8D5 8E5) }'], L: ['g8D3 4C3+G3! 4C3 2r'] }));
  assert.deepEqual([endsOf(tied, 'tie', 0), endsOf(tied, 'tuplet', 72)], [[48], [96]], 'a tie as its first note, a tuplet as a whole');
  assert.ok(at(tied, 'roll', 0, 'L').length > 0 && endsOf(tied, 'roll', 0, 'L').every((end) => end === 24), 'the line of a rolled chord');
  assert.ok(at(tied, 'head', 0, 'L').some(({ size, end }) => size < 1 && end === 0), 'a grace note takes no time');
  for (const list of [CASES.voices, CASES.ties]) {
    for (const measure of list) {
      const { staves } = engrave(measure);
      for (const hand of HANDS) {
        const events = measure.staves[hand].voices.flatMap((voice) => voice.events);
        for (const { role, at: place, end, midi } of staves[hand].items) {
          if (place === null) assert.equal(end, null, role);
          else {
            const same = events.filter((event) => event.at === place && (midi === null || event.notes.some((note) => note.midi === midi)));
            assert.ok(role === 'tuplet' || same.some((event) => event.at + event.length === end), `${role} at ${place}: over at ${end}`);
          }
        }
      }
    }
  }
  const loose = engraveLooseHead({ midi: 58, line: -1, sign: 'flat' }, { clef: 'G' });
  assert.ok(loose.items.every(({ at: place, end }) => place === null && end === null), 'what stands in no bar');
});

test('a column says how far what is struck there reaches; a step may have two columns, and a place two steps', () => {
  const measure = bar('4/4', { R: ['2._Eb5+^F#5! 4C5'], L: ['4C3~ 4~C3 2C3'] });
  const engraved = engrave(measure);
  const [first, held, , last] = [0, 24, 48, 72].map((place) => engraved.columns.find((column) => column.at === place));
  // From the wavy line to the dots, but without the stem.
  const parts = ['roll', 'sign', 'head', 'dot'].map((role) => around(at(engraved, role, 0).map(boxOf)));
  const { left, right, top, bottom } = first.boxes.R;
  assert.ok(parts[0].r < parts[1].l && parts[1].r < parts[2].l && parts[2].r < parts[3].l, 'the roll, the signs, the heads, the dots');
  near(left, parts[0].l, 0.02, 'its left end');
  near(right, parts[3].r, 0.002, 'its right end');
  near(top, around(parts).t, 0.02, 'its top');
  near(bottom, around(parts).b, 0.02, 'its foot');
  assert.ok(at(engraved, 'stem', 0)[0].y2 > bottom + 1);
  assert.deepEqual([Object.keys(first.boxes), Object.keys(last.boxes)], [['R', 'L'], ['R']]);
  assert.deepEqual([held.step, held.boxes], [-1, {}], 'a note that is only held is not struck');
  assert.deepEqual(Object.keys(engrave(measure, { hands: ['L'] }).columns[0].boxes), ['L']);
  // Five against four: the chart makes one step of what the hands strike almost together.
  const five = bar('1/4', { R: ['{5:4 16C5( 16D5 16E5 16F5 16G5) }'], L: ['16C3( 16D3 16E3 16F3)'] });
  const [quick, even] = HANDS.map((hand) => five.staves[hand].voices[0].events);
  [0, 1, 2, 4, 5].forEach((step, i) => (quick[i].step = step));
  [0, 1, 3, 5].forEach((step, i) => (even[i].step = step));
  const { columns } = engrave(five);
  assert.deepEqual(columns.map(({ step }) => step), [0, 1, 1, 2, 3, 4, 5, 5]);
  assert.deepEqual(columns.map(({ boxes }) => Object.keys(boxes).join('')), ['RL', 'R', 'L', 'R', 'L', 'R', 'L', 'R']);
  columns.forEach(({ x }, i) => assert.ok(!i || x - columns[i - 1].x >= 0.799, 'they stand 0.8 apart at least'));
  // The other way round: played one after the other, but written at one place.
  const both = bar('1/4', { R: ['8C5( 8D5)'], L: ['8C3( 8r)'] });
  both.staves.L.voices[0].events[0].step = 0;
  both.staves.R.voices[0].events.forEach((event, i) => (event.step = i + 1));
  const pair = engrave(both);
  assert.deepEqual(problems(both, pair), []);
  assert.deepEqual(pair.columns.map(({ at: place, step }) => [place, step]), [[0, 0], [0, 1], [12, 2]]);
  assert.deepEqual(pair.columns.map(({ boxes }) => Object.keys(boxes).join('')), ['L', 'R', 'R']);
  assert.equal(pair.columns[0].x, pair.columns[1].x);
});

test('the width that is given is filled, and in too small a one things only move together', () => {
  for (const measure of [CASES.even[0], CASES.even[1], CASES.graces[0], CASES.voices[1]]) {
    const { least, liked } = barNeeds(measure);
    let last = 0;
    for (const width of [least * 0.6, least, liked, liked * 1.5, liked * 2.5]) {
      const engraved = engraveBar(measure, { width });
      assert.equal(engraved.width, width);
      const { x } = engraved.columns[engraved.columns.length - 1];
      assert.ok(x > last && x < width, `the last column at ${x} of ${width}`);
      if (width >= liked) assert.ok(x > width * 0.75, `${x} of ${width}`);
      engraved.columns.forEach((column, i, all) => assert.ok(!i || column.x > all[i - 1].x));
      last = x;
    }
  }
});

test('in less room than it needs a bar gives up its white, everywhere the same share of it, and nothing touches', () => {
  // Signs before every chord, and before every other note of a run.
  const signs = [
    bar('4/4', {
      R: ['8^G5+=B5\'( 8_Gb5+_Bb5\') 8=G5+=B5\'( 8^F#5+_Bb5\') 8=F5+=A5\'( 8_Eb5+_Ab5\') 8=E5+=G5\'( 8^D#5+^F#5\')'],
      L: ['8r 8_Eb3+_Gb3\' 8r 8=E3+=G3\' 8r 8_Eb3+_Gb3\' 8r 8=D3+=F3\''],
    }),
    bar('4/4', { R: ['16F4( 16^F#4 16G4 16^G#4) 16A4( 16^A#4 16B4 16C5) 16^C#5( 16D5 16^D#5 16E5) 16=D5( 16=C5 16B4 16=A4)'] }),
  ];
  for (const list of [signs, ...Object.values(CASES)]) {
    list.forEach((measure, i) => {
      const beside = { previous: list[i - 1] ?? null, next: list[i + 1] ?? null };
      for (const hands of Object.values(CHOICES)) {
        const { tight, least } = barNeeds(measure, hands, beside);
        assert.ok(tight > 0 && tight <= least, `${tight} of ${least}`);
        for (const width of [tight, (tight + least) / 2]) {
          const engraved = engraveBar(measure, { width, hands, ...beside });
          assert.deepEqual(problems(measure, engraved, { hands, share: 0.5 }), [], `bar ${i + 1}, ${hands.join('')}, ${width} of ${least}`);
        }
      }
    });
  }
  // From each head of the run to the next one or to its sign.
  const whites = (width) => {
    const inks = signs[1].staves.R.voices[0].events.map(({ at: place }) => {
      const engraved = engraveBar(signs[1], { width, hands: ['R'] });
      return around([...at(engraved, 'head', place), ...at(engraved, 'sign', place)].map(boxOf));
    });
    return inks.slice(1).map(({ l }, i) => l - inks[i].r);
  };
  const { tight, least } = barNeeds(signs[1], ['R']);
  const all = whites(least);
  assert.ok(Math.max(...all) > 2 * Math.min(...all), 'there is less before a sign than before a head');
  for (const width of [tight, (tight + least) / 2]) {
    const shares = whites(width).map((white, i) => white / all[i]);
    assert.ok(Math.max(...shares) < 1 && Math.min(...shares) > 0.35, `${width} of ${least}: ${shares}`);
    near(Math.min(...shares), Math.max(...shares), 0.02, `the shares in ${width} of ${least}`);
  }
});

test('a pickup is as wide as its music asks for and stands at the right end', () => {
  const measure = CASES.metres[6];
  const { liked } = barNeeds(measure);
  const own = engraveBar(measure, { width: liked });
  const wide = engraveBar(measure, { width: liked + 14 });
  assert.equal(own.left, 0);
  near(wide.left, 14, 0.002, 'what is left over');
  wide.columns.forEach(({ x }, i) => near(x, own.columns[i].x + 14, 0.002, `column ${i}`));
  assert.ok(wide.staves.R.items.every((item) => boxOf(item).l >= 14));
  // Its metre stays where every other bar has it: beside the key signature, however far that is.
  const first = { ...measure, newMetre: true };
  const beside = { previous: CASES.metres[3] };
  const [near4, far4] = [0, 14].map((more) => engraveBar(first, { width: barNeeds(first, HANDS, beside).liked + more, ...beside }));
  const metre = ({ staves }) => HANDS.map((hand) => staves[hand].items.filter(({ role }) => role === 'metre'));
  assert.deepEqual(metre(near4).map(({ length }) => length), [2, 2]);
  assert.deepEqual(metre(far4), metre(near4));
  far4.columns.forEach(({ x }, i) => near(x, near4.columns[i].x + 14, 0.002, `column ${i} behind the metre`));
  // A bar that is not one begins at the left whatever its width.
  assert.equal(engraveBar(CASES.metres[3], { width: 60 }).left, 0);
});

test('only the staves that are asked for are there', () => {
  const [measure] = CASES.voices;
  for (const hands of [['R'], ['L']]) {
    const engraved = engrave(measure, { hands });
    assert.deepEqual(Object.keys(engraved.staves), hands);
    assert.ok(barNeeds(measure, hands).least <= barNeeds(measure).least);
  }
  assert.deepEqual(Object.keys(barReach(measure)).sort(), ['L', 'R']);
});

test('grace notes are small, stand before their note and have a column of their own', () => {
  const engraved = engrave(CASES.graces[0]);
  assert.deepEqual(engraved.columns.map(({ at: place }) => place), [0, 0, 24, 24, 48, 48, 72, 72, 72]);
  assert.deepEqual(engraved.columns.map(({ step }) => step), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const small = engraved.staves.R.items.filter(({ role, size }) => role === 'head' && size < 1);
  assert.deepEqual(small.map(({ step }) => step), [0, 4, 6, 7]);
  assert.ok(small.every(({ size }) => size > 0.6 && size < 0.75));
});

test('several grace notes before one note share a small beam of two lines; one by itself has a flag with a stroke', () => {
  const small = (engraved, hand, place) => {
    const items = engraved.staves[hand].items.filter((item) => item.at === place);
    const stems = items.filter(({ role, w }) => role === 'stem' && w < WEIGHTS.stem);
    return { stems, beams: items.filter(({ role }) => role === 'beam'), flags: items.filter(({ role }) => role === 'flag') };
  };
  const engraved = engrave(bar('4/4', {
    R: ['g8C5 g8D5 g8E5 4F5 g8G5 4F5 2F5'],
    L: ['up: 2G3 2G3', 'down: g8=D3 g8E3 4F3 4C3 2C3'],
  }));
  for (const [hand, count, way] of [['R', 3, -1], ['L', 2, 1]]) {
    const { stems, beams, flags } = small(engraved, hand, 0);
    assert.equal(stems.length, count);
    assert.equal(flags.length, 0, 'no flags and no strokes');
    assert.equal(beams.length, 2 * (count - 1), 'two lines from each stem to the next');
    for (const { y1, y2, x1 } of stems) {
      assert.equal(Math.sign(y2 - y1), way, 'up, or down in the lower voice');
      assert.ok(beams.map(boxOf).some(({ l, r, t, b }) => x1 > l - 0.01 && x1 < r + 0.01 && y2 > t && y2 < b), 'to the beam');
    }
    for (const { d } of beams) {
      const [[, top], , , [, foot]] = outline(d);
      near(foot - top, WEIGHTS.beam * 0.66, 0.01, 'as thick as they are large');
    }
  }
  // A piece steps back with the note at its left end.
  assert.deepEqual(small(engraved, 'R', 0).beams.map(({ step }) => step).sort(), [0, 0, 1, 1]);
  const alone = small(engraved, 'R', 24);
  assert.deepEqual([alone.beams.length, alone.flags.map(({ kind }) => kind)], [0, ['glyph', 'line']]);
  // Their stems are as long as that of one by itself, wherever the note stands that comes after them: it is not under their beam. Nor
  // do they come back from the ledger lines to the middle of the staff.
  const [{ y1, y2 }] = alone.stems;
  for (const notes of ['g8E4 g8E4 1C5', 'g8E4 g8F4 1C6', 'g8E4 g8F4 1C4', 'g8C4 g8C4 1E5', 'g8G3 g8A3 1A5', 'g8A5 g8G5 1C4']) {
    const long = small(engrave(bar('4/4', { R: [notes] })), 'R', 0).stems.map((stem) => stem.y1 - stem.y2);
    assert.ok(Math.min(...long) > 1.4 && Math.min(...long) < y1 - y2 + 0.05, `${notes}: they are ${long} long, one is ${y1 - y2}`);
  }
  // Those that come with a beam and a value of their own keep them.
  const given = small(engrave(bar('4/4', { R: ['g8C5( g8D5) 4E5 g32C5( g32D5) 4E5 2E5'] })), 'R', 0);
  assert.deepEqual([given.beams.length, given.flags.length], [1, 0]);
  // It does not begin just under a head of the chord before them, where one stands on the right of its stem.
  const close = engrave(bar('1/4', { R: ['8F5+G5( g8A4 g8A4 g8A4 8B3+C4+F4)'] }));
  const [end, start] = [at(close, 'head', 0).map((head) => boxOf(head).r), small(close, 'R', 12).beams.map((beam) => boxOf(beam).l)];
  assert.ok(Math.min(...start) > Math.max(...end) + 0.2, `the beam begins at ${Math.min(...start)}, the head ends at ${Math.max(...end)}`);
});

test('the stroke through a grace note crosses its stem, whichever way that goes', () => {
  let ways = '';
  for (const measure of [CASES.graces[0], CASES.graces[3]]) {
    const engraved = engrave(measure);
    for (const hand of HANDS) {
      for (const stroke of engraved.staves[hand].items.filter(({ role, kind }) => role === 'flag' && kind === 'line')) {
        const stem = engraved.staves[hand].items.find(({ role, step, w }) => role === 'stem' && step === stroke.step && w < WEIGHTS.stem);
        const y = stroke.y1 + ((stroke.y2 - stroke.y1) * (stem.x1 - stroke.x1)) / (stroke.x2 - stroke.x1);
        const [top, foot] = [stem.y1, stem.y2].sort((a, b) => a - b);
        assert.ok(y > top + 0.2 && y < foot - 0.2, `the stroke at ${stroke.at} meets the stem from ${top} to ${foot} at ${y}`);
        ways += upward(stem) ? 'u' : 'd';
      }
    }
  }
  assert.match(ways, /^u+d+$/);
});

test('a beam goes over a grace note in the middle of its group, and does not mind one that lies beyond it', () => {
  const beamAt = (notes) => {
    const engraved = engrave(bar('4/4', { R: [`8A4( 8A4 ${notes} 8A4 8A4) 2r`] }));
    const [stem] = at(engraved, 'stem', 0);
    const small = engraved.staves.R.items.filter(({ step, role }) => step === 2 && role !== 'ledger');
    return { y: stem.y2 - WEIGHTS.beam / 2, small: around(small.map(boxOf)) };
  };
  const plain = at(engrave(bar('4/4', { R: ['8A4( 8A4 8A4 8A4) 2r'] })), 'stem', 0)[0].y2 - WEIGHTS.beam / 2;
  const under = beamAt('g8C5');
  assert.ok(under.y < plain && under.y + WEIGHTS.beam < under.small.t, 'it goes farther out, over the flag');
  const beyond = beamAt('g8F6');
  assert.equal(beyond.y, plain);
  assert.ok(beyond.small.b < beyond.y);
});

test('a rolled chord has a wavy line before all of it', () => {
  const engraved = engrave(CASES.graces[1]);
  for (const [hand, place] of [['R', 0], ['R', 48], ['L', 0], ['L', 48]]) {
    const [roll, ...more] = at(engraved, 'roll', place, hand);
    assert.equal(more.length, 0);
    const heads = around(at(engraved, 'head', place, hand).map(boxOf));
    const line = boxOf(roll);
    assert.ok(line.t <= heads.t + 0.1 && line.b >= heads.b - 0.1, `${hand} at ${place}: from the highest note to the lowest`);
    const chord = [...at(engraved, 'head', place, hand), ...at(engraved, 'sign', place, hand)];
    assert.ok(line.r < Math.min(...chord.map((item) => boxOf(item).l)));
  }
});

test('8va stands over all of its bar and 8vb under it, and the heads an octave nearer to the staff', () => {
  const engraved = engrave(CASES.octaves[0]);
  const [head] = at(engraved, 'head', 0);
  assert.equal(head.y, -2, 'C7 stands where C6 does');
  for (const [hand, name] of [['R', 'ottavaAlta'], ['L', 'ottavaBassaVb']]) {
    const own = engraved.staves[hand].items.filter(({ role }) => role === 'octave');
    const others = around(engraved.staves[hand].items.filter(({ role }) => role !== 'octave').map(boxOf));
    assert.ok(own.some((item) => item.name === name));
    for (const item of own) assert.ok(hand === 'R' ? boxOf(item).b < others.t : boxOf(item).t > others.b, name);
  }
});

test('an 8va goes on over the bar lines: letters where it begins, a hook where it ends, at one height', () => {
  const list = CASES.runs;
  const lineOf = (engraved, hand) => {
    const own = engraved.staves[hand].items.filter(({ role }) => role === 'octave');
    const dashes = own.filter(({ kind }) => kind === 'shape').flatMap(({ d }) => partsOf(d)).filter(({ t, b }) => b - t < 0.5);
    return { letters: own.filter(({ kind }) => kind === 'glyph'), hook: own.some(isHook), dashes: dashes.sort((a, b) => a.l - b.l) };
  };
  // The bars in rows of so many: what stands beside each, as a view tells it. `most`: with all that can be told.
  const inRows = (long, most) => list.map((measure, i) => {
    const row = list.slice(i - (i % long), i - (i % long) + long);
    const last = measure === row[row.length - 1];
    const beside = { previous: i % long ? list[i - 1] : null, next: last && !most ? null : list[i + 1] ?? null };
    return engrave(measure, most ? { ...beside, last, row } : beside);
  });
  const marks = (row, hand) => row.map((engraved) => {
    const { letters, hook, dashes } = lineOf(engraved, hand);
    const names = letters.map(({ name }) => ({ ottavaAlta: '8va', ottavaBassaVb: '8vb' }[name]));
    return [...names, dashes.length ? '-' : '', hook ? '|' : ''].join('');
  });
  for (const most of [false, true]) {
    assert.deepEqual(marks(inRows(6, most), 'R'), ['', '8va-', '-', '-', '-|', '']);
    assert.deepEqual(marks(inRows(6, most), 'L'), ['', '', '8vb-', '-|', '', '']);
  }
  // A row writes the letters anew. It ends with a hook where nothing is known of the next bar, and else goes on to the bar line.
  assert.deepEqual(marks(inRows(3, false), 'R'), ['', '8va-', '-|', '8va-', '-|', '']);
  assert.deepEqual(marks(inRows(3, true), 'R'), ['', '8va-', '-', '8va-', '-|', '']);
  // From one bar to the next the line goes on: as high, and the gap over the bar line is one like the others.
  for (const most of [false, true]) {
    const row = inRows(6, most);
    for (const [hand, from, to] of [['R', 1, 4], ['L', 2, 3]]) {
      const lines = row.slice(from, to + 1).map((engraved) => ({ width: engraved.width, ...lineOf(engraved, hand) }));
      lines.slice(1).forEach(({ dashes: [first] }, i) => {
        const { width, dashes } = lines[i];
        const last = dashes[dashes.length - 1];
        near(width - last.r + first.l, 0.4, 0.12, 'the gap');
        near(first.t, last.t, 0.15, 'the height on both sides');
      });
      const heights = new Set(lines.flatMap(({ dashes }) => dashes.map(({ t }) => t)));
      if (most) assert.equal(heights.size, 1, 'where the row is known it is level');
    }
  }
  // It is as high as the bar needs it that has the highest notes.
  const own = list.slice(1, 5).map((measure) => lineOf(engrave(measure), 'R').dashes[0].t);
  assert.ok(Math.min(...own) < Math.max(...own) - 2, 'by itself each has it at another height');
  assert.equal(lineOf(inRows(6, true)[2], 'R').dashes[0].t, Math.min(...own));
});

// ------------------------------------------------------------ what changes between two bars, and the head of a row

test('a new metre stands at the beginning of its bar, a new clef at the end of the bar before', () => {
  const [plain, treble, three] = [CASES.even[2], CASES.octaves[1], CASES.octaves[2]];
  const roles = ({ staves }) => HANDS.map((hand) => (
    staves[hand].items.filter(({ role }) => ['clef', 'metre'].includes(role)).map(({ name }) => name)
  ));
  // At the head of a row they belong to the row.
  assert.deepEqual(roles(engrave(three)), [[], []]);
  assert.deepEqual(roles(engrave(three, { previous: plain })), [['timeSig3', 'timeSig4'], ['timeSig3', 'timeSig4']]);
  assert.deepEqual(roles(engrave(plain, { next: treble })), [[], ['gClef']]);
  assert.deepEqual(roles(engrave(treble, { previous: plain })), [[], []]);
  const engraved = engrave(plain, { next: treble });
  const clef = engraved.staves.L.items.find(({ role }) => role === 'clef');
  assert.ok(clef.size < 1 && boxOf(clef).l > Math.max(...engraved.columns.map(({ x }) => x)) && boxOf(clef).r < engraved.width);
  // They need room, a clef only where the notes of its own staff go on to the end.
  assert.ok(barNeeds(three, HANDS, { previous: plain }).least > barNeeds(three).least + 2);
  assert.equal(barNeeds(plain, HANDS, { next: treble }).least, barNeeds(plain).least);
  const [full] = CASES.leaps;
  assert.ok(barNeeds(full, HANDS, { next: treble }).least > barNeeds(full).least + 1);
});

test('the last bar of a row tells what changes in the next: the metre behind its bar line, the clef before it', () => {
  const [plain, treble, three] = [CASES.even[2], CASES.octaves[1], CASES.octaves[2]];
  const figures = (engraved, hand) => engraved.staves[hand].items.filter(({ role }) => role === 'metre');
  const told = { next: three, last: true };
  const engraved = engrave(plain, told);
  for (const hand of HANDS) {
    assert.deepEqual(figures(engraved, hand).map(({ name, y }) => [name, y]), [['timeSig3', 1], ['timeSig4', 3]]);
    const { l, r } = around(figures(engraved, hand).map(boxOf));
    assert.ok(l > engraved.right + 0.5 && r < engraved.width - 0.3, `from ${l} to ${r} behind ${engraved.right} of ${engraved.width}`);
    assert.ok(engraved.staves[hand].items.every((item) => item.role === 'metre' || boxOf(item).r < engraved.right));
  }
  // The bar is as it would be without them in what is left of the width, and needs so much more.
  const width = engraved.width - engraved.right;
  near(width, 3, 0.6, 'what they take');
  assert.deepEqual(engraved.columns, engraveBar(plain, { width: engraved.right }).columns);
  for (const need of ['least', 'liked']) near(barNeeds(plain, HANDS, told)[need] - barNeeds(plain)[need], width, 0.002, need);
  // Nothing of it where the next bar stands in the same row or has the same metre.
  for (const options of [{}, { next: three }, { next: plain, last: true }, { next: null, last: true }]) {
    const other = engrave(plain, options);
    assert.equal(other.right, other.width);
    assert.deepEqual(figures(other, 'R'), []);
  }
  // A clef stands before the bar line, wherever that is, and a tie goes on to it.
  const tied = bar('4/4', { R: ['2C5 2C5~'], L: ['1C3'] });
  const both = engrave(tied, { next: { ...treble, newMetre: true, num: 12, den: 8 }, last: true });
  const clef = both.staves.L.items.find(({ role }) => role === 'clef');
  near(both.right - boxOf(clef).r, 0.45, 0.01, 'from the clef to the bar line');
  near(boxOf(both.staves.R.items.find(({ role }) => role === 'tie')).r, both.right, 0.002, 'the end of the tie');
  assert.equal(figures(both, 'L').length, 3);
  // The first bar of a row writes its own metre when something stands before it, be it a bar with nothing in it.
  const nothing = bar('4/4', {});
  for (const hand of HANDS) nothing.staves[hand].voices = [];
  assert.equal(figures(engrave(three, { previous: Object.freeze(nothing) }), 'R').length, 2);
});

test('the head of a row: clef, key and metre, at one height in both staves', () => {
  // Where the signs of the key stand, by their names on the staff.
  const wanted = {
    G: { flats: 'B4 E5 A4 D5 G4 C5 F4', sharps: 'F5 C5 G5 D5 A4 E5 B4' },
    F: { flats: 'B2 E3 A2 D3 G2 C3 F2', sharps: 'F3 C3 G3 D3 A2 E3 B2' },
  };
  for (let signature = -7; signature <= 7; signature++) {
    for (const clef of [{ R: 'G', L: 'F' }, { R: 'F', L: 'G' }]) {
      const head = engraveHead({ clef, signature });
      const keys = {};
      for (const hand of HANDS) {
        const items = head.staves[hand];
        const paper = readHead(items);
        keys[hand] = items.filter(({ role }) => role === 'key');
        const names = keys[hand].map(({ y }) => `${LETTERS[letterOf(paper.lineAt(y))]}${Math.floor(paper.lineAt(y) / 7) + 4}`);
        const order = wanted[clef[hand]][signature < 0 ? 'flats' : 'sharps'].split(' ');
        assert.deepEqual(names, order.slice(0, Math.abs(signature)));
        const { l, r, t, b } = around(items.map(boxOf));
        const { top, bottom } = head.reach[hand];
        assert.ok(l >= 0 && r <= head.width && t >= top - 0.002 && b <= bottom + 0.002);
        // Flats lean into each other, but they do not touch.
        keys[hand].forEach((item, i, all) => assert.ok(!i || !inkOf(all[i - 1]).some((a) => inkOf(item).some((b) => touch(a, b, 0.01)))));
      }
      assert.deepEqual(keys.R.map(({ x }) => x), keys.L.map(({ x }) => x));
    }
  }
  const short = engraveHead({ clef: { R: 'G', L: 'F' }, signature: -5, metre: null });
  const long = engraveHead({ clef: { R: 'G', L: 'F' }, signature: -5, metre: [12, 8] });
  assert.ok(long.width > short.width + 2);
  const figures = long.staves.R.filter(({ role }) => role === 'metre');
  assert.deepEqual(figures.map(({ name, y }) => [name, y]), [['timeSig1', 1], ['timeSig2', 1], ['timeSig8', 3]]);
  const [one, two, eight] = figures.map(boxOf);
  near((one.l + two.r) / 2, (eight.l + eight.r) / 2, 0.01, 'one number stands over the middle of the other');
  assert.deepEqual(Object.keys(engraveHead({ clef: { L: 'F' }, signature: 2 }, ['L']).staves), ['L']);
});

test('a loose head has its sign and its ledger lines, with its middle at 0', () => {
  const plain = engraveLooseHead({ midi: 72, line: 7, sign: null }, { clef: 'G' });
  assert.deepEqual(plain.items.map(({ role }) => role), ['head']);
  near(middleOf(plain.items[0]), 0, 0.002, 'its middle');
  assert.equal(plain.items[0].y, 1.5);
  const low = engraveLooseHead({ midi: 58, line: -1, sign: 'flat' }, { clef: 'G' });
  assert.deepEqual(low.items.map(({ role }) => role).sort(), ['head', 'ledger', 'sign']);
  assert.equal(low.items.find(({ role }) => role === 'head').y, 5.5);
  const { l, t, r, b } = around(low.items.map(boxOf));
  [['left', l], ['top', t], ['right', r], ['bottom', b]].forEach(([side, value]) => near(low[side], value, 0.002, side));
  assert.equal(engraveLooseHead({ midi: 100, line: 23, sign: null }, { clef: 'G', octave: 1 }).items[0].role, 'ledger');
  assert.equal(engraveLooseHead({ midi: 41, line: -11, sign: null }, { clef: 'F' }).items[0].y, 4.5);
});

test('it takes every bar and leaves it as it was', () => {
  const list = [...Object.values(CASES).flat(), ...Array.from({ length: 40 }, (_, i) => randomBar(1000 + i))];
  for (const measure of list) {
    const before = JSON.stringify(measure);
    for (const width of [0.5, 5, 30, 200]) engraveBar(measure, { width });
    assert.equal(JSON.stringify(measure), before);
  }
  // Nothing to play at all, a sign that has no name, a value too short to have one.
  const strange = bar('4/4', { R: ['4C5 4D5 2E5'] });
  strange.staves.R.voices[0].events[0].notes[0].sign = 'quarterToneFlat';
  Object.assign(strange.staves.R.voices[0].events[1], { value: 64 });
  strange.staves.L.voices = [];
  const engraved = engrave(strange);
  assert.equal(engraved.columns.length, 3);
  assert.deepEqual(engraved.staves.L.items, []);
  const silent = bar('4/4', {});
  silent.staves.R.voices = [];
  silent.staves.L.voices = [];
  assert.equal(engrave(silent).columns.length, 1);
});

// Unit tests for the fingering: which finger plays each note of a hand, held against what methods for the piano print, and against
// the rules that no fingering may break where there is another way.
// Run with: node --test piano/tests/fingering.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildChart } from '../chart.js';
import { fingersOf } from '../fingering.js';
import {
  HARMONIC_MINOR, HARMONIC_MINOR_SCALES, MAJOR, MAJOR_ARPEGGIOS, MAJOR_SCALES, MAJOR_TRIAD, MINOR_ARPEGGIOS, MINOR_TRIAD, tonicOf, TONICS,
} from './fixtures/fingerings.js';
import { PASSAGES } from './fixtures/passages.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

// ------------------------------------------------------------- helpers

const LETTERS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SIGNS = { '': 0, '#': 1, b: -1 };

/** The number of a key by its name: C4 is 60. */
function keyOf(name) {
  const [, letter, sign, octave] = /^([A-G])([#b]?)(\d)$/.exec(name);
  return LETTERS[letter] + SIGNS[sign] + 12 * (Number(octave) + 1);
}

/** Keys struck one after the other, `beat` seconds apart, each held for as much of that as `hold` says; a list is a chord. */
function evenly(keys, { beat = 0.2, hold = 1 } = {}) {
  return keys.map((key, i) => [key].flat().sort((a, b) => a - b).map((midi) => ({ midi, time: i * beat, seconds: beat * hold })));
}

/**
 * What a hand plays, written as the names of its keys: 'C4 E4+G4 - F4:2' is a key, a chord, a rest, and a key twice as long. A list of
 * such lines is played at once, as the voices of a piece are.
 */
function play(lines, { beat = 0.2, hold = 1 } = {}) {
  const chords = new Map(); // by the beat they are struck on
  for (const line of [lines].flat()) {
    let at = 0;
    for (const word of line.trim().split(/\s+/)) {
      const [names, length = '1'] = word.split(':');
      const keys = names === '-' ? [] : names.split('+').map(keyOf);
      const notes = keys.map((midi) => ({ midi, time: at * beat, seconds: Number(length) * beat * hold }));
      if (notes.length > 0) chords.set(at, [...(chords.get(at) ?? []), ...notes]);
      at += Number(length);
    }
  }
  return [...chords].sort(([a], [b]) => a - b).map(([, notes]) => notes.sort((a, b) => a.midi - b.midi));
}

const times = (text, count) => Array.from({ length: count }, () => text).join(' ');

const spell = (fingers) => fingers.map((chord) => chord.join('')).join(' ');
const fingersFor = (lines, hand, options) => spell(fingersOf(play(lines, options), hand));

/** Whether a passage is fingered in one of these ways: '|' between whole ways, '/' between those for a chord. */
function isOneOf(fingers, ways) {
  const got = fingers.split(' ');
  return ways.split('|').some((way) => {
    const wanted = way.trim().split(/\s+/);
    return wanted.length === got.length && wanted.every((chord, i) => chord.split('/').includes(got[i]));
  });
}

/** Says how a passage is fingered, and that this is one of the ways to do it. */
function check(name, hand, lines, ways, options = {}) {
  const got = fingersFor(lines, hand, options);
  const how = Object.entries(options).map(([option, value]) => `${option} ${value}`).join(', ');
  const what = `${name}, ${hand === 'R' ? 'right' : 'left'} hand${how && ` (${how})`}: ${[lines].flat().join(', and ')}`;
  assert.ok(isOneOf(got, ways), `${what}\n  is fingered ${got}\n  and not     ${ways}`);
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

// ------------------------------------------------- scales and arpeggios

const BEATS = [0.12, 0.2, 0.4]; // seconds from note to note: quick, usual, slow

// How a scale is practised: seconds from note to note, and for how much of that a key is held.
const PACES = [[0.05, 1], [0.09, 1], [0.12, 1], [0.2, 1], [0.4, 1], [1, 1], [0.12, 0.8], [0.2, 0.8], [0.4, 0.8], [0.12, 0.5], [0.2, 0.5]];

/** Up and down again: `steps` above a key note, over two octaves. */
function upAndDown(tonic, steps) {
  const up = [0, 12].flatMap((octave) => steps.map((step) => tonic + octave + step)).concat(tonic + 24);
  return [...up, ...up.slice(0, -1).reverse()];
}

function checkTables(what, steps, tables, paces = PACES, others = { R: [], L: [] }) {
  const wrong = [];
  for (const [hand, lowest] of [['R', 48], ['L', 36]]) {
    for (const name of TONICS.filter((tonic) => !others[hand].includes(tonic))) {
      const printed = tables[hand][name];
      for (const [beat, hold] of paces) {
        const got = fingersOf(evenly(upAndDown(lowest + tonicOf(name), steps), { beat, hold }), hand).map(([finger]) => finger);
        const top = (got.length - 1) / 2;
        const ways = [got.slice(0, top + 1), got.slice(top).reverse()].map((way) => way.join(''));
        if (!ways.every((way) => printed.includes(way))) {
          const pace = `${beat} s a note, held for ${hold} of it`;
          wrong.push(`${name} ${what}, ${hand}, ${pace}: ${ways.join(' and back ')}, printed ${printed.join(' or ')}`);
        }
      }
    }
  }
  assert.deepEqual(wrong, []);
}

test('scales: all major and harmonic minor ones, two octaves up and down, joined or not, have the fingers that every method prints', () => {
  checkTables('major', MAJOR, MAJOR_SCALES);
  checkTables('harmonic minor', HARMONIC_MINOR, HARMONIC_MINOR_SCALES);
});

test('arpeggios: all major and minor triads, two octaves up and down, joined or not, have the fingers that methods print', () => {
  checkTables('major arpeggio', MAJOR_TRIAD, MAJOR_ARPEGGIOS);
  checkTables('minor arpeggio', MINOR_TRIAD, MINOR_ARPEGGIOS);
});

// One key in two or three seconds, and each let go long before the next: any finger could take any key then, and still it is the
// printed ones that somebody who practises a scale slowly wants to see.
const SLOWLY = [[0.3, 0.5], [0.4, 0.5], [0.6, 0.5], [1, 0.5], [1.5, 0.5], [0.6, 0.8], [1, 0.8], [1.5, 0.8]];

test('scales and arpeggios played slowly and detached keep the printed fingers, all but a few that are named', () => {
  // Those can be played as they come, and joined they are as printed. In the left hand's scales the thumb comes a key early, 4 takes a
  // key of 3, or those from B begin with the thumb; in the arpeggios 4 takes a key of 3, and those of B flat major turn elsewhere.
  checkTables('major', MAJOR, MAJOR_SCALES, SLOWLY, { R: [], L: ['Eb', 'Ab', 'Bb', 'B'] });
  checkTables('harmonic minor', HARMONIC_MINOR, HARMONIC_MINOR_SCALES, SLOWLY, { R: [], L: ['C', 'F', 'G', 'B'] });
  checkTables('major arpeggio', MAJOR_TRIAD, MAJOR_ARPEGGIOS, SLOWLY, { R: ['Bb'], L: ['Bb'] });
  checkTables('minor arpeggio', MINOR_TRIAD, MINOR_ARPEGGIOS, SLOWLY, { R: ['D', 'Eb', 'E', 'A'], L: [] });
});

test('a scale of one octave ends where the hand does', () => {
  check('C major', 'R', 'C4 D4 E4 F4 G4 A4 B4 C5 B4 A4 G4 F4 E4 D4 C4', '1 2 3 1 2 3 4 5 4 3 2 1 3 2 1');
  check('C major', 'L', 'C3 D3 E3 F3 G3 A3 B3 C4 B3 A3 G3 F3 E3 D3 C3', '5 4 3 2 1 3 2 1 2 3 1 2 3 4 5');
  check('F major', 'R', 'F4 G4 A4 Bb4 C5 D5 E5 F5 E5 D5 C5 Bb4 A4 G4 F4', '1 2 3 4 1 2 3 4 3 2 1 4 3 2 1');
  check('B flat major', 'R', 'Bb3 C4 D4 Eb4 F4 G4 A4 Bb4 A4 G4 F4 Eb4 D4 C4 Bb3', '2/4 1 2 3 1 2 3 4 3 2 1 3 2 1 2/4');
  check('C major arpeggio', 'R', 'C4 E4 G4 C5 G4 E4 C4', '1 2 3 5 3 2 1');
  check('C major arpeggio', 'L', 'C3 E3 G3 C4 G3 E3 C3', '5 4/3 2 1 2 4/3 5');
});

test('a chromatic scale: the thumb on the white keys between two black ones, a long finger on the black ones', () => {
  const up = 'C4 C#4 D4 D#4 E4 F4 F#4 G4 G#4 A4 A#4 B4 C5';
  const down = up.split(' ').reverse().join(' ');
  // The last keys of a run may be taken with the fingers that are left.
  check('up', 'R', up, '1 3/2 1 3/2 1 2 3 1 3/2 1 3/2 1/3 2/4', { beat: 0.15 });
  check('down', 'R', down, '2/3/4/5 1/2/3/4 3/2 1 3/2 1 3 2 1 3/2 1 3/2 1/2', { beat: 0.15 });
  check('up', 'L', up, '1/2/3 3/2 1 3/2 1/2 1/2 3/2 1 3/2 1 3 2 1', { beat: 0.15 });
  check('down', 'L', down, '1 2 3 1 3/2 1 3/2 1/2 1/2 3/2 1 3/2 1/2/3', { beat: 0.15 });
});

// ------------------------------------------------- what a hand finds without moving far

test('five keys next to each other have a finger each, in every key', () => {
  for (const [hand, lowest, fingers] of [['R', 60, '1 2 3 4 5 4 3 2 1'], ['L', 48, '5 4 3 2 1 2 3 4 5']]) {
    for (let tonic = lowest; tonic < lowest + 12; tonic++) {
      for (const scale of [MAJOR, HARMONIC_MINOR]) {
        const up = scale.slice(0, 5).map((step) => tonic + step);
        for (const beat of BEATS) {
          const got = spell(fingersOf(evenly([...up, ...up.slice(0, -1).reverse()], { beat }), hand));
          assert.equal(got, fingers, `${hand}, from key ${tonic}: ${up.join(' ')}`);
        }
      }
    }
  }
});

test('the hand stays over five keys however slowly they come, however short they are struck, and over rests', () => {
  for (const beat of [0.3, 0.5, 0.7, 1, 1.5]) {
    for (const hold of [0.1, 0.25, 0.5, 0.75]) {
      check('five keys', 'R', 'C4 D4 E4 F4 G4 F4 E4 D4 C4', '1 2 3 4 5 4 3 2 1', { beat, hold });
      check('five keys', 'L', 'C3 D3 E3 F3 G3 F3 E3 D3 C3', '5 4 3 2 1 2 3 4 5', { beat, hold });
    }
  }
  for (const beat of [0.4, 0.8]) {
    check('a rest after each', 'R', 'C4 - D4 - E4 - F4 - G4', '1 2 3 4 5', { beat });
    check('a rest after two or three', 'R', 'C4 D4 E4 -:2 F4 G4 -:2 F4 E4 -:2 D4 C4', '1 2 3 4 5 4 3 2 1', { beat });
    check('a rest after two or three', 'L', 'C3 D3 E3 -:2 F3 G3 -:2 F3 E3 -:2 D3 C3', '5 4 3 2 1 2 3 4 5', { beat });
  }
});

test('a gap makes a jump free, which has to be bridged by the thumb where the keys are joined', () => {
  const thumb = '1 2 3 1 2 3 4 1 2 3|1 2 3 4 1 2 3 1 2 3|1 2 3 1 2 1 2 3 4 5';
  check('ten keys', 'R', 'C4 D4 E4 F4 G4 A4 B4 C5 D5 E5', thumb);
  check('ten keys', 'L', 'C4 B3 A3 G3 F3 E3 D3 C3 B2 A2', thumb);
  check('twice five', 'R', 'C4 D4 E4 F4 G4 - A4 B4 C5 D5 E5', '1 2 3 4 5 1 2 3 4 5');
  check('twice five', 'L', 'C4 B3 A3 G3 F3 - E3 D3 C3 B2 A2', '1 2 3 4 5 1 2 3 4 5');
});

/** The white keys from C2 up, by number. */
const white = (degree) => 36 + 12 * Math.floor(degree / 7) + MAJOR[degree % 7];

test("the first exercise of Hanon's Virtuoso Pianist, both hands, two octaves up and down", () => {
  const figure = [0, 2, 3, 4, 5, 4, 3, 2];
  const up = Array.from({ length: 14 }, (_, bar) => figure.map((step) => white(7 + bar + step))).flat();
  const down = Array.from({ length: 15 }, (_, bar) => figure.map((step) => white(25 - bar - step))).flat();
  const [out, back] = ['1 2 3 4 5 4 3 2', '5 4 3 2 1 2 3 4'];
  for (const beat of [0.1, 0.14, 0.25]) {
    const fingers = (keys, hand) => spell(fingersOf(evenly(keys, { beat }), hand));
    assert.equal(fingers([...up, ...down], 'R'), `${times(out, 14)} ${times(back, 15)}`);
    assert.equal(fingers([...up, ...down].map((key) => key - 12), 'L'), `${times(back, 14)} ${times(out, 15)}`);
  }
});

test('a figure that climbs from key to key has the same fingers on each of them: number 15 of the same exercises', () => {
  const up = Array.from({ length: 14 }, (_, bar) => [0, 2, 1, 3, 2, 4, 3, 5].map((step) => white(7 + bar + step))).flat();
  for (const beat of BEATS) assert.equal(spell(fingersOf(evenly(up, { beat }), 'R')), times('1 2 1 3 2 4 3 5', 14), `${beat} s a note`);
});

test('passages that learners play have the fingers of a teacher, slow and quick, joined and detached', () => {
  const wrong = [];
  for (const [name, hand, beat, lines, ways] of PASSAGES) {
    for (const seconds of [0.7 * beat, beat, 1.5 * beat]) {
      for (const hold of [0.5, 0.8, 0.95, 1, 1.15]) {
        const got = fingersFor(lines, hand, { beat: seconds, hold });
        if (!isOneOf(got, ways)) wrong.push(`${name}, ${hand}, ${seconds.toFixed(2)} s a beat, held for ${hold} of it: ${got}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test('Alberti basses, and the other ways to break a chord under a tune', () => {
  check('C and G', 'L', 'C3 G3 E3 G3 C3 G3 E3 G3 B2 G3 D3 G3 C3 G3 E3 G3', '5 1 3 1 5 1 3 1 5 1 3/4 1 5 1 3 1');
  check('C, F and G7', 'L', 'C3 G3 E3 G3 C3 A3 F3 A3 B2 G3 F3 G3 C3 G3 E3 G3', '5 1 3 1 5 1 2/3 1 5 1 2 1 5 1 3 1');
  check('B flat', 'L', 'Bb2 F3 D3 F3 Bb2 F3 D3 F3 C3 F3 Eb3 F3 Bb2 F3 D3 F3', '5 1 3 1 5 1 3 1 4/5 1 2 1 5 1 3 1');
  check('E flat', 'L', 'Eb3 Bb3 G3 Bb3 Eb3 Bb3 G3 Bb3 D3 Bb3 F3 Bb3 Eb3 Bb3 G3 Bb3', '5 1 3 1 5 1 3 1 5 1 3/4 1 5 1 3 1');
  check('D', 'L', 'D3 A3 F#3 A3 D3 A3 F#3 A3 C#3 A3 G3 A3 D3 A3 F#3 A3', '5 1 3 1 5 1 3 1 5 1 2 1 5 1 3 1');
  check('C, right hand', 'R', 'C4 G4 E4 G4 C4 G4 E4 G4 B3 G4 D4 G4 C4 G4 E4 G4', '1 5 3 5 1 5 3 5 1 5 2/3 5 1 5 3 5');
  check('a waltz', 'L', 'C3 E3+G3 E3+G3 G2 D3+F3 D3+F3 C3 E3+G3 E3+G3', '5 31 31 5 31/21 31/21 5 31 31');
  check('up and down a triad', 'R', 'C4 E4 G4 E4 C4 E4 G4 E4', '1 3 5 3 1 3 5 3');
  check('up and down a triad', 'L', 'C3 E3 G3 E3 C3 E3 G3 E3', '5 3 1 3 5 3 1 3');
});

test('broken chords that climb keep the fingers of the chord', () => {
  for (const beat of [0.12, 0.2, 0.35]) {
    check('triads', 'R', 'C4 E4 G4 E4 G4 C5 G4 C5 E5', '1 3 5 1 2 5 1 3 5', { beat });
    check('triads', 'L', 'C3 E3 G3 E3 G3 C4 G3 C4 E4', '5 3 1 5 3 1 5 2 1', { beat });
    check('four keys', 'R', 'C4 E4 G4 C5 E4 G4 C5 E5 G4 C5 E5 G5 C5', '1 2 3 5 1 2 4 5 1 2 3/4 5 1', { beat });
    check('four keys', 'L', 'C3 E3 G3 C4 E3 G3 C4 E4 G3 C4 E4 G4 C4', '5 3/4 2 1 5 3/4 2 1 5 3/4 2 1 5/3', { beat });
  }
});

// ------------------------------------------------- keys struck together

test('triads, their inversions and seventh chords, on every key', () => {
  const chords = [
    // Steps above the root, then the fingers from the lowest key up: right hand, left hand.
    [[0, 4, 7], ['135'], ['531']], [[4, 7, 12], ['125'], ['531']], [[7, 12, 16], ['135'], ['521']],
    [[0, 3, 7], ['135'], ['531']], [[3, 7, 12], ['125'], ['531']], [[7, 12, 15], ['135'], ['521']],
    [[0, 4, 7, 12], ['1235'], ['5321', '5421']], [[4, 7, 12, 16], ['1245'], ['5321', '5421']],
    [[0, 3, 7, 12], ['1235'], ['5321', '5421']], [[3, 7, 12, 15], ['1245'], ['5321', '5421']],
    [[0, 4, 7, 10], ['1235', '1234'], ['5321', '4321']], [[0, 4, 7, 11], ['1235'], ['5321']],
    [[0, 3, 7, 10], ['1235', '1245'], ['5321', '5421']],
  ];
  const wrong = [];
  for (const [steps, right, left] of chords) {
    for (let root = 48; root < 60; root++) {
      for (const [hand, ways] of [['R', right], ['L', left]]) {
        const keys = steps.map((step) => root + step);
        const got = spell(fingersOf(evenly([keys]), hand));
        if (!ways.includes(got)) wrong.push(`${hand}: ${keys.join(' ')} is fingered ${got}, not ${ways.join(' or ')}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test('chords in a row', () => {
  const slow = { beat: 0.5 };
  check('C and its inversions', 'R', 'C4+E4+G4 E4+G4+C5 G4+C5+E5 C5+E5+G5 G4+C5+E5 E4+G4+C5 C4+E4+G4', '135 125 135 135 135 125 135', slow);
  check('C and its inversions', 'L', 'C3+E3+G3 E3+G3+C4 G3+C4+E4 C4+E4+G4 G3+C4+E4 E3+G3+C4 C3+E3+G3', '531 531 521 531 521 531 531', slow);
  check('one step after the other', 'R', 'C4+E4+G4 D4+F4+A4 E4+G4+B4 F4+A4+C5', '135 135 135 135', slow);
  check('I IV V7 I', 'R', 'C4+E4+G4 C4+F4+A4 B3+F4+G4 C4+E4+G4', '135 135 145 135', slow);
  check('I IV V7 I', 'L', 'C3+E3+G3 C3+F3+A3 B2+F3+G3 C3+E3+G3', '531 521 521 531', slow);
  check('a bass and its chords', 'L', 'C2 E3+G3+C4 G2 E3+G3+C4 C2 E3+G3+C4', '5 531/421 5 531/421 5 531/421', { beat: 0.35, hold: 0.6 });
  check('the same after an octave', 'L', 'C3+C4 D3 F3+A3+D4 D3 F3+A3+D4', '51 5 531/421 5 531/421', { hold: 0.6 });
});

test('octaves are played with 1 and 5, on black keys with 4 where it helps', () => {
  check('white keys', 'R', 'C4+C5 D4+D5 E4+E5 F4+F5 G4+G5 F4+F5', '15 15 15 15 15 15');
  check('with black ones', 'R', 'F4+F5 F#4+F#5 G4+G5 G#4+G#5 A4+A5', '15 15/14 15 15/14 15');
  check('with black ones', 'L', 'C3+C4 D3+D4 Eb3+Eb4 F3+F4 G3+G4 F#3+F#4', '51 51 51/41 51 51 51/41');
});

test('thirds and sixths', () => {
  check('thirds under one hand', 'R', 'C4+E4 D4+F4 E4+G4 D4+F4 C4+E4', '13 24 35 24 13');
  check('thirds under one hand', 'L', 'C3+E3 D3+F3 E3+G3 D3+F3 C3+E3', '53 42 31 42 53');
  // Going on, either the whole hand again and again, or 2 and 4, 1 and 3 in turn.
  const ways = '35 24 13 35 24 13 35 24 13|24 13 35 24 13 35 24 13 24|35 24 13 24 13 24 13 24 13';
  check('thirds going down', 'R', 'D5+F5 C5+E5 B4+D5 A4+C5 G4+B4 F4+A4 E4+G4 D4+F4 C4+E4', ways, { beat: 0.25 });
  // With 1 and 5 each time, or 4 before or after 5 where that joins the outer voice.
  check('sixths', 'R', 'C4+A4 D4+B4 E4+C5 F4+D5 G4+E5', '15/14 15 15 15 15/14');
  check('sixths', 'L', 'C3+A3 D3+B3 E3+C4 F3+D4 G3+E4', '51/41 51 51 51 51/41');
});

test('two keys, of which the outer one is a tune: it goes from finger to finger', () => {
  for (const beat of [0.25, 0.4]) {
    check('over a key that stays', 'R', 'C4+G4 C4+A4 C4+B4 C4+A4 C4+G4', '13 14 15 14 13', { beat });
    check('under one', 'L', 'C3+G3 B2+G3 A2+G3 B2+G3 C3+G3', '31 41 51 41 31', { beat });
    check('against one that goes the other way', 'R', 'E4+G4 D4+A4 C4+B4 D4+A4 E4+G4', '13 14 15 14 13', { beat });
  }
});

test('from a chord to a single key no long finger goes over the thumb, and none takes both', () => {
  for (const beat of [0.15, 0.25, 0.4]) {
    for (const hold of [0.5, 1]) {
      check('to the key below', 'R', times('B3+D4+F4 G3', 4), times('124/235/245 1', 4), { beat, hold });
      check('to the key above', 'L', times('A3+C4+E4 G4', 4), times('531/532/542 1', 4), { beat, hold });
      // The last key of the figure is struck again with another below: it is the top of the figure first.
      check('to a chord', 'R', 'C4 D4 A4 A4+D5 A4+C5 A4+D5', '1 2 4/5 25 24 25', { beat, hold });
    }
  }
});

// ------------------------------------------------- one key again and again, keys held, rests

test('a repeated key keeps its finger if there is time; trills are not left to the weak fingers', () => {
  const same = fingersFor('E4 E4 E4 E4 F4 F4 G4 G4', 'R').split(' ').map(Number);
  assert.deepEqual(same.map((finger) => finger - same[0]), [0, 0, 0, 0, 1, 1, 2, 2]);
  for (const hand of ['R', 'L']) {
    // Quicker than one finger can: each time the next one inwards, and from the thumb out again.
    const quick = fingersOf(play('A4 A4 A4 A4 A4 A4 A4', { beat: 0.12 }), hand).flat();
    const isInTurn = quick.slice(1).every((finger, i) => (quick[i] === 1 ? finger > 1 : finger < quick[i]));
    assert.ok(isInTurn, `${hand}: ${quick.join(' ')}`);
    for (const trill of ['D4 E4 D4 E4 D4 E4 D4 E4', 'F#4 G4 F#4 G4 F#4 G4 F#4 G4']) {
      const fingers = fingersOf(play(trill, { beat: 0.08 }), hand).flat();
      assert.ok(Math.max(...fingers) <= 3, `${trill}, ${hand}: ${fingers.join(' ')}`);
    }
  }
});

test('a line that needs more than five fingers changes them at a repeated key, where nobody hears the hand move', () => {
  for (const beat of BEATS) {
    check('up through an octave', 'R', 'E4 F4 G4 G4 A4 B4 C5 C5 D5 E5 F5', '1 2 3 1 2 3 4 1 2 3 4', { beat });
    check('down through an octave', 'L', 'C4 B3 A3 A3 G3 F3 E3 E3 D3 C3 B2', '1 2 3 1 2 3 4 1 2 3 4', { beat });
  }
});

test('a key that comes back has the finger it had', () => {
  for (const beat of BEATS) {
    check('to and fro', 'R', 'E4 C5 E4 C5 E4 C5 B4 A4 G4', '1 5 1 5 1 5 4 3 2/3', { beat });
    check('to and fro', 'L', 'C4 E3 C4 E3 C4 E3 F3 G3 A3', '1 5 1 5 1 5 4 3 2/3', { beat });
    check('around one key', 'R', 'G4 A4 G4 F4 G4 A4 G4 F4 E4', '3 4 3 2 3 4 3 2 1|4 5 4 3 4 5 4 3 2', { beat });
    check('around one key', 'L', 'A3 G3 A3 B3 A3 G3 A3 B3 C4', '3 4 3 2 3 4 3 2 1|4 5 4 3 4 5 4 3 2', { beat });
    // With each key held into the next but one, as in music for two voices.
    check('two voices', 'R', 'E4 F4 E4 B3 E4 B3', '4 5 4 1 4 1|3 4 3 1 3 1', { beat, hold: 1.9 });
    check('two voices', 'L', 'C4 B3 C4 F4 C4 F4', '4 5 4 1 4 1|3 4 3 1 3 1', { beat, hold: 1.9 });
    check('two voices', 'R', 'D5 G4 C5 G4 B4 G4 A4 G4', '5 1 4 1 3 1 2 1', { beat, hold: 1.9 });
    check('two voices', 'L', 'C3 G3 D3 G3 E3 G3 F3 G3', '5 1 4 1 3 1 2 1', { beat, hold: 1.9 });
  }
});

test('tunes that every beginner plays', () => {
  const beat = 0.5;
  check('Ode to Joy', 'R', 'E4 E4 F4 G4 G4 F4 E4 D4 C4 C4 D4 E4 E4:1.5 D4:0.5 D4:2', '3 3 4 5 5 4 3 2 1 1 2 3 3 2 2', { beat });
  check('Frere Jacques', 'R', 'C4 D4 E4 C4 C4 D4 E4 C4 E4 F4 G4:2 E4 F4 G4:2 G4:0.5 A4:0.5 G4:0.5 F4:0.5 E4 C4',
    '1 2 3 1 1 2 3 1 3/2 4/3 5/4 3/2 4/3 5/4 4 5 4 3 2 1', { beat });
});

test('a key that is held keeps its finger, and the others stay where they reach', () => {
  const held = [{ midi: keyOf('C3'), time: 0, seconds: 1.6 }];
  const moving = play('- E3 F3 G3 F3 E3 D3 E3').map(([note]) => [note]);
  assert.equal(spell(fingersOf([held, ...moving], 'L')), '5 3 2 1 2 3 4 3');
  // The same in the right hand, the held key on top and struck with the first of the others.
  const top = { midi: keyOf('G4'), time: 0, seconds: 1.6 };
  const [first, ...others] = play('C4 D4 E4 F4 E4 D4 C4');
  assert.equal(spell(fingersOf([[...first, top], ...others], 'R')), '15 2 3 4 3 2 1');
  // Nobody holds this one while the hand goes two octaves away: it is let go.
  const far = play('- E3 G3 C4 E4 G4 C5 E5').map(([note]) => [note]);
  const fingers = fingersOf([held, ...far], 'L').flat();
  assert.ok(fingers.every((finger) => finger >= 1 && finger <= 5), fingers.join(' '));
  // Two keys that are held keep the hand in its shape for as long as they are down: no 4 next to 5 a third apart, to save a move later.
  for (const beat of [0.3, 0.6]) check('held under a voice', 'L', ['G3+B3:3', 'F4 E4 F4 C4+E4 D4+F4 E4+G4'], '531 2 1 53 42 31', { beat });
  // A chord that is written longer than it can be held is let go as a whole: the fingers that could stay on are not kept from the rest.
  check('under a chord', 'R', ['Eb5+Ab5+B5:7 Ab5', '-:2 Ab4 G4 Ab4 Bb4 B4:2'], '135 2 1 2 3 1 5|135 3 2 3 4 1 5', { beat: 0.13 });
  check('under a chord', 'R', ['E5+A5+C6:7 A5', '-:2 A4 G#4 A4 B4 C5:2'], '135 2 1 2 3 1 5|135 3 2 3 4 1 5', { beat: 0.13 });
});

test('a tune over other keys of the hand, and a bass under them, goes from finger to finger as far as the hand reaches', () => {
  for (const beat of [0.15, 0.25, 0.4]) {
    // The little finger alone would do it too, and nobody can join two keys with one finger. Here it has the top key and the next.
    check('a tune', 'R', ['G4:4 A4:4 B4:4 C5:4 B4:4 A4:4 G4:4', times('C4 E4', 14)],
      '13 2 1 2 14 2 1 2 15 2 1 2 15 2 1 2 15 2 1 2 14 2 1 2 13 2 1 2', { beat });
    check('a bass', 'L', ['E3:4 D3:4 C3:4 B2:4 C3:4 D3:4 E3:4', times('B3 G3', 14)],
      '31 2 1 2 41 2 1 2 51 2 1 2 51 2 1 2 51 2 1 2 41 2 1 2 31 2 1 2', { beat });
  }
});

test('an octave within a line is taken with the outer fingers', () => {
  for (const beat of BEATS) check('up an octave', 'R', 'F4 C5 E5 C5 F4 D5 D6 C6 B5', '1 3 5 3 1 1/2 5 4 3', { beat });
});

test('two keys that are joined lie within reach of their fingers: the thumb goes under rather than 3 and 4 a fourth apart', () => {
  const ways = '1 2 1 2 3 2 1 2 1|1 2 1 3 4 3 1 2 1|1 2 1 4 5 4 1 2 1';
  for (const beat of BEATS) {
    check('a fourth in a line', 'R', 'C4 D4 E4 A4 B4 A4 E4 D4 C4', ways, { beat });
    check('a fourth in a line', 'L', 'C4 B3 A3 E3 D3 E3 A3 B3 C4', ways, { beat });
  }
});

test('single keys before and after a chord are taken by the fingers next to it, not by the thumb again', () => {
  for (const beat of [0.12, 0.2, 0.4, 0.7]) {
    for (const hold of [0.5, 1]) {
      check('keys up to a chord', 'R', 'C4 D4 E4 G4+B4+D5', '1 2 3 135', { beat, hold });
      check('a chord and keys down from it', 'R', 'G4+B4+D5 E4 D4 C4', '135 3 2 1', { beat, hold });
      check('keys down to a chord', 'L', 'E4 D4 C4 A3+F3+D3', '1 2 3 531', { beat, hold });
    }
  }
});

test('a broken chord that ends in the chord itself has the fingers of the chord', () => {
  for (const beat of BEATS) {
    check('up and struck', 'R', 'C4 E4 G4 C4+E4+G4+C5', '1 2 3 1235', { beat });
    check('down and struck', 'R', 'C5 G4 E4 C4+E4+G4+C5', '5 3 2 1235', { beat });
    check('down and struck', 'L', 'E4 C4 A3 E3+A3+C4+E4', '1 2 3 5321', { beat });
  }
});

test('a rest gives the hand time to go anywhere', () => {
  check('five keys, a rest, five keys from the top', 'R', 'C4 D4 E4 F4 G4 -:4 C6 B5 A5 G5 F5', '1 2 3 4 5 5 4 3 2 1');
  check('the same', 'L', 'G3 F3 E3 D3 C3 -:4 C2 D2 E2 F2 G2', '1 2 3 4 5 5 4 3 2 1');
});

// ------------------------------------------------- what does not fit a hand, and what is hardly there

test('a chord that no hand can hold is played one key after the other', () => {
  check('a tenth and more', 'L', 'C2+G2+E3+B3', '5 2 1 1|5 2 1 2|5321|5421|5211|5212');
  check('a tenth', 'L', 'A2+G3+C#4', '521');
  check('a tenth', 'R', 'E4+C5+G#5', '125/135');
  // Played, none of its keys comes first on purpose.
  const [tenth] = play('A2+G3+C#4');
  const played = tenth.map((note, k) => ({ ...note, time: [0.004, 0.009, 0][k] }));
  assert.equal(spell(fingersOf([played], 'L')), '521');
  for (const hand of ['R', 'L']) {
    const chord = play('C2+E4+C6')[0];
    const [fingers] = fingersOf([chord], hand);
    assert.ok(fingers.every((finger) => finger >= 1 && finger <= 5), `${hand}: ${fingers.join(' ')}`);
  }
});

test('more keys than fingers: the thumb takes two white ones, or a key is left out', () => {
  check('six', 'R', 'C4+D4+E4+G4+Bb4+C5', '112345');
  check('six', 'L', 'C3+D3+F3+G3+B3+C4', '543211');
  const [fingers] = fingersOf(evenly([[60, 61, 62, 63, 64, 65, 66, 67, 68]]), 'R');
  assert.deepEqual(fingers.filter((finger) => finger > 0), [1, 2, 3, 4, 5]);
  assert.deepEqual([fingers[0], fingers.at(-1)], [1, 5]);
});

test('a single key has a finger, an empty song none', () => {
  assert.deepEqual(fingersOf(play('F#5'), 'R').map((chord) => chord.length), [1]);
  assert.deepEqual(fingersOf([], 'R'), []);
  assert.deepEqual(fingersOf([[], ...play('C4'), []], 'L').map((chord) => chord.length), [0, 1, 0]);
});

// ------------------------------------------------- the rules that are broken only where there is no other way
//
// Said here in other words than in fingering.js. Keys are counted from the thumb outwards: up for the right hand, down for the left.

const sideOf = (hand) => (hand === 'R' ? 1 : -1);
const UNBROKEN = 0.1; // seconds from letting go of a key to striking the next: up to here they are one line
const HAND = 15; // semitones that a hand spans; what is further away it leaps to, and no finger crosses another

// How far apart two fingers of a grown hand can be put, in semitones ("MinPrac" and "MaxPrac" of Parncutt and others, 1997).
const REACH = {
  12: [1, 10], 13: [1, 12], 14: [1, 14], 15: [1, 15], 23: [1, 5], 24: [1, 7], 25: [2, 10], 34: [1, 4], 35: [1, 7], 45: [1, 5],
};

/** Every way to put fingers on keys that are down together, both from the thumb outwards: in their order, each once, within reach. */
function holdsOf(keys) {
  const holds = [];
  const choose = (fingers) => {
    if (fingers.length === keys.length) {
      holds.push(fingers);
      return;
    }
    for (let finger = (fingers.at(-1) ?? 0) + 1; finger <= 5; finger++) {
      if (isHold(keys, [...fingers, finger])) choose([...fingers, finger]);
    }
  };
  choose([]);
  return holds;
}

/** Whether a hand can have these fingers on these keys. */
function isHold(keys, fingers) {
  return fingers.every((upper, k) => fingers.slice(0, k).every((lower, i) => {
    const [least, most] = REACH[`${lower}${upper}`] ?? [Infinity, 0];
    return keys[k] - keys[i] >= least && keys[k] - keys[i] <= most;
  }));
}

/** Whether a finger may strike a key so many semitones outwards from the one that another has just struck, in an unbroken line. */
function isStep(one, two, semitones) {
  if (semitones === 0) return true;
  if (one === two) return false;
  if (Math.abs(semitones) > HAND) return true;
  const [inner, outer] = semitones > 0 ? [one, two] : [two, one];
  return inner < outer || (outer === 1 && inner !== 5); // the thumb under 2, 3 and 4, or these over it
}

/**
 * What a hand does one after the other: [{ keys, held, isLine, step }]. A chord it cannot hold is taken key by key. `keys`: those it
 * strikes, from the thumb outwards, each { x, end, move, k }: which it is, how long it is down, and where it is found here; `held`: those
 * it still has down when half of the time to the next strike is over (after the last: to its end); `isLine`: whether this goes on with a
 * line, key after key, and `step` how far.
 */
function movesOf(chords, hand) {
  const moves = chords.flatMap((chord) => {
    const keys = chord.map(({ midi, time, seconds }) => ({ x: sideOf(hand) * midi, end: time + seconds, time }));
    const outwards = [...keys].sort((a, b) => a.x - b.x);
    if (holdsOf(outwards.map(({ x }) => x)).length > 0) return [{ keys: outwards, time: keys[0].time, isRolled: false }];
    return keys.map((key, k) => ({ keys: [key], time: key.time, isRolled: k > 0 }));
  });
  moves.forEach(({ keys }, move) => keys.forEach((key, k) => Object.assign(key, { move, k })));
  let down = [];
  return moves.map((move, i) => {
    const [before, after] = [moves[i - 1], moves[i + 1]];
    const half = (move.time + (after?.time ?? Math.max(...move.keys.map(({ end }) => end)))) / 2;
    const held = move.isRolled ? [] : down.filter(({ x, end }) => end > half && move.keys.every((key) => key.x !== x));
    down = move.isRolled || after?.isRolled ? [] : [...held, ...move.keys];
    const isAlone = move.keys.length === 1 && before?.keys.length === 1;
    const isLine = isAlone && (move.isRolled || move.time - before.keys[0].end <= UNBROKEN || held.includes(before.keys[0]));
    return { ...move, held, isLine, step: isAlone ? move.keys[0].x - before.keys[0].x : 0 };
  });
}

/** What is wrong with one move, if anything. `fingers`: those of the keys each move strikes, in the order of its keys. */
function faultOf(moves, i, fingers, { held = moves[i].held } = {}) {
  const { keys, isLine, step } = moves[i];
  const down = [...keys, ...held].sort((a, b) => a.x - b.x);
  const at = down.map(({ x }) => x);
  const theirs = down.map(({ move, k }) => fingers[move][k]);
  if (!isHold(at, theirs)) return `${i}: no hand holds ${at.map(Math.abs).join(' ')} with ${theirs.join(' ')}`;
  if (!isLine) return null;
  const [one, two] = [fingers[i - 1][0], fingers[i][0]];
  return isStep(one, two, step) ? null : `${i}: ${one} to ${two}, ${step} semitones outwards`;
}
const faultsOf = (moves, fingers, options) => moves.map((_, i) => faultOf(moves, i, fingers, options)).filter(Boolean);

/** Whether there is a way through these moves that breaks no rule, found by trying all: with these fingers for the first of them. */
function isPossible(moves, fingers = []) {
  const i = fingers.length;
  if (i === moves.length) return true;
  return holdsOf(moves[i].keys.map(({ x }) => x)).some((next) => {
    const longer = [...fingers, next];
    return !faultOf(moves, i, longer) && isPossible(moves, longer);
  });
}

/**
 * Faults that need not be. Files hold keys too long as often as too short: letting go is a fault only if the keys could have been held to
 * their end, by some other way through everything since they were struck. What has to be let go before may be let go at once.
 */
function needlessFaultsOf(moves, fingers) {
  const faults = faultsOf(moves, fingers, { held: [] });
  moves.forEach(({ held }, i) => {
    const fault = held.length > 0 && faultOf(moves, i, fingers);
    if (!fault) return;
    const since = Math.min(...held.map(({ move }) => move));
    let last = i;
    while (held.every((key) => moves[last + 1]?.held.includes(key))) last++;
    if (isPossible(moves.slice(0, last + 1), fingers.slice(0, since))) faults.push(fault);
  });
  return faults;
}

/** The fingers of a hand, move by move, as movesOf counts them. */
function fingersByMove(chords, hand, moves) {
  const byKey = new Map();
  fingersOf(chords, hand).forEach((chord, c) => chord.forEach((finger, k) => {
    const { midi, time } = chords[c][k];
    byKey.set(`${sideOf(hand) * midi} ${time}`, finger);
  }));
  return moves.map(({ keys }) => keys.map(({ x, time }) => byKey.get(`${x} ${time}`)));
}

test('short passages: wherever trying all ways finds one that breaks no rule, ours breaks none', () => {
  const random = rng(20);
  const int = (from, to) => from + Math.floor(random() * (to - from + 1));
  let possible = 0;
  for (let n = 0; n < 2000; n++) {
    const hand = random() < 0.5 ? 'R' : 'L';
    const middle = int(40, 80);
    const beat = [0.11, 0.21, 0.41][int(0, 2)];
    let time = 0;
    const chords = Array.from({ length: int(2, 5) }, () => {
      const count = random() < 0.6 ? 1 : int(2, 4);
      const keys = new Set(Array.from({ length: count }, () => middle + int(-7, 7)));
      const chord = [...keys].sort((a, b) => a - b).map((midi) => ({ midi, time, seconds: beat * [0.6, 1, 1, 1, 2.2, 3.2][int(0, 5)] }));
      time += beat * int(1, 2);
      return chord;
    });
    const moves = movesOf(chords, hand);
    const fingers = fingersByMove(chords, hand, moves);
    const whole = `${n}, ${hand}: ${JSON.stringify(chords)}`;
    assert.deepEqual(faultsOf(moves, fingers, { held: [] }), [], whole);
    if (!isPossible(moves)) continue;
    possible++;
    assert.deepEqual(faultsOf(moves, fingers), [], whole);
  }
  assert.ok(possible > 1000, `only ${possible} passages can be played`);
});

/** Bars of eight strikes each that go up and down as they like: steps and leaps, chords now and then, rests and detached notes. */
function madeUp(seed, bars) {
  const random = rng(seed);
  const int = (from, to) => from + Math.floor(random() * (to - from + 1));
  const chords = [];
  let time = 0;
  let key = 60;
  for (let bar = 0; bar < bars; bar++) {
    const beat = [0.09, 0.14, 0.2, 0.33, 0.6][int(0, 4)];
    const widest = [2, 4, 9, 14, 24][int(0, 4)]; // the leaps of this bar, in semitones
    const chordal = [0, 0, 0.2, 0.7][int(0, 3)];
    const lengths = [[1], [0.5], [1, 1, 0.3]][int(0, 2)];
    for (let n = 0; n < 8; n++) {
      key = Math.min(96, Math.max(33, key + int(-widest, widest)));
      const count = random() < chordal ? int(2, 5) : 1;
      const wide = random() < 0.1 ? 26 : 14;
      const keys = [...new Set([key, ...Array.from({ length: count - 1 }, () => key + int(-wide / 2, wide / 2))])].sort((a, b) => a - b);
      if (random() > 0.06) chords.push(keys.map((midi) => ({ midi, time, seconds: beat * lengths[int(0, lengths.length - 1)] })));
      time += beat;
    }
  }
  return chords;
}

test('four thousand bars of made-up music break no rule', () => {
  for (const hand of ['R', 'L']) {
    const chords = madeUp(hand === 'R' ? 7 : 8, 2000);
    const moves = movesOf(chords, hand);
    assert.ok(moves.length > 15000);
    assert.deepEqual(faultsOf(moves, fingersByMove(chords, hand, moves)).slice(0, 5), []);
  }
});

// ------------------------------------------------- a whole song

const song = songFrom(readFileSync(SONG_FILE));

/** What one hand plays in the song, as buildChart gives it to fingersOf, with the fingers that the chart has. */
function handOfSong(hand) {
  const steps = buildChart(song, { hands: hand === 'R' ? 'right' : 'left' }).steps.map(({ notes }) => notes);
  return { chords: steps, fingers: steps.map((notes) => notes.map(({ finger }) => finger)) };
}

test('The Entertainer: every note has a finger, and no rule is broken', () => {
  for (const hand of ['R', 'L']) {
    const { chords, fingers } = handOfSong(hand);
    assert.deepEqual(fingersOf(chords, hand), fingers, 'the chart has other fingers');
    assert.ok(fingers.flat().every((finger) => Number.isInteger(finger) && finger >= 1 && finger <= 5));
    const moves = movesOf(chords, hand);
    assert.deepEqual(needlessFaultsOf(moves, fingersByMove(chords, hand, moves)), []);
  }
});

test('The Entertainer: a strain that comes again has the same fingers, but where it is entered and left', () => {
  const SEAM = 3; // strikes at either end that may differ: what stands around them does
  const LONG = 40; // strikes: the shortest of its strains has more
  let strains = 0;
  for (const hand of ['R', 'L']) {
    const { chords, fingers } = handOfSong(hand);
    const names = chords.map((chord, i) => {
      const next = chords[i + 1]?.[0].tick ?? chord[0].tick;
      return chord.map(({ midi, dur }) => `${midi} ${dur}`).join('+') + ` ${next - chord[0].tick}`;
    });
    for (let one = 0; one < chords.length; one++) {
      for (let two = one + 1; two < chords.length; two++) {
        if (names[one] !== names[two] || (one > 0 && names[one - 1] === names[two - 1])) continue;
        let length = 1;
        while (names[one + length] === names[two + length] && two + length < chords.length) length++;
        if (length < LONG) continue;
        strains++;
        const inside = (from) => fingers.slice(from + SEAM, from + length - SEAM).map((chord) => chord.join(''));
        assert.deepEqual(inside(one), inside(two), `${hand}: ${length} strikes from ${one} and from ${two}`);
      }
    }
  }
  assert.ok(strains >= 10, `only ${strains} strains come again`);
});

test('The Entertainer: a strike has the same fingers wherever the three before it and the three after it are the same', () => {
  const AROUND = 3;
  let places = 0;
  for (const hand of ['R', 'L']) {
    const { chords, fingers } = handOfSong(hand);
    const taken = new Map(); // by what is struck around a strike, and when: the fingers that it had there the first time
    for (let i = AROUND; i + AROUND < chords.length; i++) {
      const around = chords.slice(i - AROUND, i + AROUND + 1);
      const figure = around.map((chord) => `${chord.map(({ midi }) => midi).join('+')} ${chord[0].tick - chords[i][0].tick}`).join(', ');
      const first = taken.get(figure);
      if (first === undefined) {
        taken.set(figure, fingers[i]);
        continue;
      }
      places++;
      assert.deepEqual(fingers[i], first, `${hand}, strike ${i}: ${figure}`);
    }
  }
  assert.ok(places > 500, `only ${places} strikes come again`);
});

test('the same music has the same fingers every time, and is left as it was', () => {
  const chords = madeUp(3, 60);
  const before = structuredClone(chords);
  const fingers = fingersOf(chords, 'R');
  assert.deepEqual(chords, before);
  assert.deepEqual(fingersOf(before, 'R'), fingers);
});

test('the left hand is the right one in a mirror', () => {
  // The black keys lie the same way on both sides of a D. What no hand can hold is left out: both roll that upwards.
  const chords = madeUp(4, 200).filter((chord) => chord.length < 3 && chord.at(-1).midi - chord[0].midi <= HAND);
  const mirrored = chords.map((chord) => chord.map((note) => ({ ...note, midi: 124 - note.midi })).reverse());
  assert.deepEqual(fingersOf(mirrored, 'L').map((fingers) => fingers.reverse()), fingersOf(chords, 'R'));
});

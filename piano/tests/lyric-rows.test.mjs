// Tests for lyric-rows.js: which words are sung in a stretch, where the rows begin, and where the words are at a step or a moment.
// The words are Carroll's (fixtures/verses.js) or made up here.
// Run with: node --test piano/tests/lyric-rows.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildChart } from '../chart.js';
import { boxRoom, isSungIn, placeAtStep, placeAtTime, rowAt, rowsOf, sungIn } from '../lyric-rows.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { singTo } from './fixtures/verses.js';

const song = songFrom(readFileSync(SONG_FILE));

// The widths of Helvetica Bold from the blank to the tilde, in thousandths of its size; other letters are taken to be as wide as an n, and
// those of Chinese and Japanese and the long dash as wide as they are high.
const WIDTHS = [
  278, 333, 474, 556, 556, 889, 722, 278, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333,
  333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722,
  667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 278, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611,
  611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
const SIZE = 25;
const measure = (text, size) => [...text].reduce((all, letter) => {
  const code = letter.codePointAt(0);
  if (code >= 32 && code < 127) return all + WIDTHS[code - 32];
  return all + (code === 0x2014 || code > 0x2e80 ? 1000 : 611);
}, 0) * (size / 1000);
const LETTER = 0.54 * SIZE; // px of a letter of English on the average, blanks among them
const setIn = (sung, letters, size = SIZE) => rowsOf(sung, { width: letters * 0.54 * size, size, measure });

const textOf = ({ pieces }) => pieces.map(({ text, blank }, i) => text + (blank && i < pieces.length - 1 ? ' ' : '')).join('');
const texts = (rows) => rows.map(textOf);
const widthOf = (row, size = SIZE) => measure(textOf(row), size) + (row.number === null ? 0 : boxRoom(row.number, size));

// Words as syllables, a second apart unless it says otherwise. A blank ends a word, a hyphen parts the syllables of one, a stroke begins a
// line, and a number in brackets says for how many seconds the syllable before it lasts.
function sung(words, more = {}) {
  let time = 0;
  const lyrics = [];
  const starts = new Set();
  for (const word of words.trim().split(/\s+/)) {
    const line = word.startsWith('|');
    const syllables = word.replace('|', '').split('-');
    syllables.forEach((syllable, i) => {
      const [, text, long] = /^(.*?)(?:\(([\d.]+)\))?$/.exec(syllable);
      if (line && i === 0) starts.add(lyrics.length);
      const place = { tick: time * 480, time, step: lyrics.length, on: true };
      lyrics.push({ ...place, text: text.replaceAll('_', ' '), joins: i + 1 < syllables.length, line: line && i === 0 });
      time += Number(long ?? 1);
    });
  }
  const steps = lyrics.map(({ step }) => step);
  return { lyrics, since: steps, by: steps, lasts: steps.map(() => 0.8), loop: false, starts, opens: [], numbers: new Map(), ...more };
}

// What holds for the rows of any words: they say all of them, in order, and none is wider than it may be.
function check(rows, { lyrics }, letters, size = SIZE) {
  const bare = (text) => text.replace(/\s/g, '');
  const said = rows.map((row) => bare(textOf(row))).join('') === lyrics.map(({ text }) => bare(text)).join('');
  assert.ok(said, 'the rows do not say all the words in their order');
  rows.forEach((row, i) => {
    const wide = widthOf(row, size);
    assert.ok(wide <= letters * 0.54 * size + 1e-6 || row.pieces.length === 1, `row ${i} is ${wide.toFixed(1)} px wide`);
    assert.ok(row.from <= row.to && (i === 0 || row.from >= rows[i - 1].to), `row ${i} goes from ${row.from} to ${row.to}`);
    assert.ok(row.from === row.pieces[0].from && row.to === row.pieces[row.pieces.length - 1].to);
  });
  // No word is parted between two rows, but one that is wider than a row.
  for (const row of rows.slice(1)) {
    if (row.from > 0 && lyrics[row.from - 1].joins) assert.fail(`the word with syllable ${row.from} is parted`);
  }
}

const whole = (chart) => ({ from: 0, to: chart.steps.length - 1 });
const verses = buildChart(singTo(song));
const told = buildChart(singTo(song, { lines: true }));
const LINES = told.lyrics.flatMap(({ line }, i) => (line ? [i] : []));
// With every section, and after every rest, the verses begin again, and the line before that is broken off. What is left of it may be
// taken for the upbeat of what comes, so that nothing is said of the line behind it: these are the lines behind a whole one.
const FOLLOWING = LINES.filter((at, i) => i === 0 || at - LINES[i - 1] >= 6);

// ------------------------------------------------------------------------------------- where rows begin

test('where the file has a line a row begins, and a line that fits is one row', () => {
  const words = sungIn(told, whole(told), false);
  for (const letters of [24, 27, 40, 60, 90]) {
    const rows = setIn(words, letters);
    check(rows, words, letters);
    const begins = new Set(rows.map((row) => row.from));
    assert.deepEqual(LINES.filter((i) => !begins.has(i)), [], `${letters} letters: lines that begin within a row`);
  }
  assert.deepEqual(texts(setIn(words, 44)).slice(0, 4), [
    '\u2019Twas brillig, and the slithy toves', 'Did gyre and gimble in the wabe:', 'All mimsy were the borogoves,',
    'And the mome raths outgrabe.',
  ]);
});

test('without lines in the file the rows begin where the lines of the verses do, from the width on in which those fit', (t) => {
  const words = sungIn(verses, whole(verses), false);
  // In a phone's band a line of the verses takes two rows; what is asked of it there is that a row does not run over from one to the next.
  // At 27 letters one of the twelve does so every time it comes: 'and shun' stands alone or has 'The frumious' beside it.
  const wanted = [[24, 0.93, 2.1], [27, 0.88, 1.9], [32, 0.93, 1.35], [40, 0.95, 1.1], [60, 0.93, 1.05], [90, 0.93, 1.05]];
  for (const [letters, least, most] of wanted) {
    const rows = setIn(words, letters);
    check(rows, words, letters);
    const begins = new Set(rows.map((row) => row.from));
    const found = FOLLOWING.filter((i) => begins.has(i)).length;
    t.diagnostic(`${letters} letters: ${rows.length} rows; ${found} of ${FOLLOWING.length} lines begin one`);
    assert.ok(found >= least * FOLLOWING.length, `${letters} letters: ${found} of ${FOLLOWING.length} lines begin a row`);
    assert.ok(rows.length <= most * LINES.length, `${letters} letters: ${rows.length} rows for ${LINES.length} lines`);
  }
});

test('words without a sign or a capital are parted at the rests of the melody', () => {
  const words = sung(`the lamp is low the ket-tle sings(3) the cat is on the stair(4)
    and all the lit-tle sil-ver things(3) are shin-ing in the air(4)
    a wheel goes round a bell goes by(3) the milk is on the sill(4)
    and who-ev-er wakes will won-der why(3) the house is ver-y still`);
  const lines = [
    'the lamp is low the kettle sings', 'the cat is on the stair', 'and all the little silver things', 'are shining in the air',
    'a wheel goes round a bell goes by', 'the milk is on the sill', 'and whoever wakes will wonder why', 'the house is very still',
  ];
  assert.deepEqual(texts(setIn(words, 36)), lines);
  // Where there is room for more a row may take two of the lines, and where a line has to be parted there are more rows: they go on
  // from line to line all the same.
  for (const letters of [20, 24, 40, 60, 90]) {
    const rows = texts(setIn(words, letters));
    for (const line of lines) {
      const whole = rows.some((row) => row.includes(line));
      assert.ok(whole || rows.some((row) => line.startsWith(row)), `${letters} letters: "${line}" begins within ${rows.join(' / ')}`);
    }
  }
});

test('a sentence, a comma and a capital speak for a place, a capital I does not', () => {
  // Twelve words that fit in one and a half rows: they are parted at the sign.
  for (const [mark, next] of [['.', 'seven'], ['?', 'seven'], [',', 'seven'], ['!\u201d', 'seven'], ['', 'Seven']]) {
    const words = sung(`one two three four five${mark} ${next} eight nine ten eleven twelve`);
    assert.deepEqual(texts(setIn(words, 38)), [`one two three four five${mark}`, `${next} eight nine ten eleven twelve`]);
  }
  const begins = (word) => setIn(sung(`one two three ${word} saw five and six again at seven, eight and nine`), 34).map((row) => row.from);
  assert.ok(begins('They').includes(3) && !begins('they').includes(3), `${begins('They')} and ${begins('they')}`);
  for (const word of ['I', 'I\u2019ve', "I'm", '\u201cI']) assert.deepEqual(begins(word), begins(word.replace('I', 'i')), word);
  // Where every word has one they say nothing, and the rest says it.
  const loud = sung('ONE TWO THREE FOUR FIVE SIX(3) SEVEN EIGHT NINE TEN ELEVEN TWELVE');
  assert.deepEqual(texts(setIn(loud, 44)), ['ONE TWO THREE FOUR FIVE SIX', 'SEVEN EIGHT NINE TEN ELEVEN TWELVE']);
});

test('a longer rest is a better place than a shorter one', () => {
  const at = (rests) => texts(setIn(sung(`one two three four(${rests[0]}) five six seven(${rests[1]}) eight nine ten eleven twelve`), 42));
  assert.deepEqual(at([5, 2]), ['one two three four', 'five six seven eight nine ten eleven twelve']);
  assert.deepEqual(at([2, 5]), ['one two three four five six seven', 'eight nine ten eleven twelve']);
});

test('no row is a short word alone where it need not be, and rows are of about the same length', () => {
  const words = sung('so many people came to see the little boat go out to sea and no one knew where it would be');
  for (const letters of [20, 24, 30, 36, 50]) {
    const rows = setIn(words, letters);
    check(rows, words, letters);
    const wide = rows.map((row) => widthOf(row));
    assert.ok(Math.min(...wide) > 0.45 * Math.max(...wide), `${letters} letters: ${texts(rows).join(' / ')}`);
  }
  // Greedily the last row would be the one word that is left over.
  const last = sung('all of the boats are going home again now');
  const full = Math.ceil(measure('all of the boats are going home again', SIZE) / LETTER);
  assert.ok(texts(setIn(last, full)).pop().includes(' '), texts(setIn(last, full)).join(' / '));
  // Two words that would each begin a row, one after the other: the first of them does not stand alone for that.
  const both = texts(setIn(sung('the boats are go-ing home a-gain. Hey!(3) Come and see them all'), 40));
  assert.ok(both.length > 1 && !both.includes('Hey!'), both.join(' / '));
  // It does where a line of the file is no longer.
  assert.deepEqual(texts(setIn(sung('|oh |my |what a day it is'), 40)), ['oh', 'my', 'what a day it is']);
});

test('a row does not end with a short word that belongs to the next one', () => {
  const words = sung('everybody wanted something from the garden of another summer');
  for (const letters of [22, 26, 30, 34, 40]) {
    const rows = texts(setIn(words, letters)).slice(0, -1);
    assert.deepEqual(rows.filter((row) => /\b(?:the|of)$/.test(row)), [], `${letters} letters: ${rows.join(' / ')}`);
  }
});

// ------------------------------------------------------------------------------------- words that are wider, other scripts

test('a word is parted only where it is wider than a row, between its syllables if they fit', () => {
  const words = sung('and su-per-cal-i-frag-i-lis-tic boats are here');
  const wide = texts(setIn(words, 24));
  assert.ok(wide.some((row) => row.includes('supercalifragilistic')), wide.join(' / '));
  // Not even where the word before it stands alone then.
  const just = Math.ceil(measure('supercalifragilistic', SIZE) / LETTER);
  assert.deepEqual(texts(setIn(sung('a su-per-cal-i-frag-i-lis-tic'), just)), ['a', 'supercalifragilistic']);
  const rows = setIn(words, 12);
  assert.ok(rows.every((row) => widthOf(row) <= 12 * LETTER) && !texts(rows).includes('supercalifragilistic'), texts(rows).join(' / '));
  assert.equal(texts(rows).join('').replaceAll(' ', ''), 'andsupercalifragilisticboatsarehere');
  // Only between syllables: every row begins with a whole one.
  const syllables = words.lyrics.map((one) => one.text);
  for (const row of rows) assert.equal(row.pieces[0].text, syllables[row.from]);
});

test('a row is as wide as its syllables are one by one: letters of two of them are not set closer together', () => {
  // A lettering in which every letter stands 2 px closer to the one before it than the two are wide.
  const close = (text, size) => measure(text, size) - 2 * ([...text].length - 1);
  const words = sung('ba-na-na ba-na-na ba-na-na ba-na-na');
  const syllables = 2 * close('ba', SIZE) + 4 * close('na', SIZE);
  const two = syllables + close(' ', SIZE);
  assert.deepEqual(texts(rowsOf(words, { width: two, size: SIZE, measure: close })), ['banana banana', 'banana banana']);
  assert.equal(rowsOf(words, { width: two - 1, size: SIZE, measure: close }).length, 4);
});

test('a syllable of sixty letters is parted by letters, and no letter is torn apart', () => {
  const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'; // one picture of three people
  const flag = '\u{1f1eb}\u{1f1ee}';
  const hand = '\u{1f44d}\u{1f3fd}';
  const accents = ['e\u0301'.repeat(30), `\u0301${'e'.repeat(59)}`];
  for (const text of ['o'.repeat(60), ...accents, family.repeat(7), flag.repeat(15), hand.repeat(15)]) {
    const words = sung(`so ${text} now`);
    const rows = setIn(words, 14);
    const parts = rows.flatMap((row) => row.pieces).filter((piece) => piece.from === 1);
    assert.equal(parts.map((piece) => piece.text).join(''), text);
    assert.ok(parts.length > 1 && rows.every((row) => widthOf(row) <= 14 * LETTER + 1e-6));
    for (const part of parts) {
      const whole = part.text === text.slice(0, part.text.length) || !/^[\u0301\u200d\u{1f3fd}]/u.test(part.text);
      assert.ok(whole && !part.text.endsWith('\u200d'), 'a letter without its accent');
      if (text.startsWith(flag)) assert.equal([...part.text].length % 2, 0, 'half a flag');
    }
  }
});

test('a syllable of several words is parted between them, and is one piece where they stand side by side', () => {
  const words = sung('here_is_a_line_that_was_written_in_one_go(9) and_here_another_that_is_as_long_as_that');
  const rows = setIn(words, 24);
  assert.ok(rows.length >= 4 && rows.every((row) => row.pieces.length === 1), texts(rows).join(' / '));
  assert.equal(texts(rows).join(' '), words.lyrics.map((one) => one.text).join(' '));
  assert.ok(texts(rows).includes('here is a line') || rows[0].from === 0);
  assert.equal(rows.filter((row) => row.from === 0).length + rows.filter((row) => row.from === 1).length, rows.length);
  // Two voices at once: the row begins with the second of the two sentences.
  const both = setIn(sung('then ev-ery-bod-y went a-way_home._Now we are a-lone in the gar-den a-gain'), 38);
  assert.deepEqual(texts(both), ['then everybody went away home.', 'Now we are alone in the garden again']);
  assert.equal(both[0].to, both[1].from);
  // A dash behind a blank does not begin a row.
  const dash = texts(setIn(sung('long time the manxome foe he sought_\u2014 so rested he by the Tumtum tree'), 35));
  assert.ok(dash.every((row) => !row.startsWith('\u2014')), dash.join(' / '));
  const alone = texts(setIn(sung('long time the manxome foe he sought \u2014 so rested he by the Tumtum tree'), 35));
  assert.ok(alone.every((row) => !row.startsWith('\u2014')), alone.join(' / '));
});

test('a script without blanks is parted behind any letter, best at a rest or a sign', () => {
  // Twenty and more signs that are one word to the file: no blank anywhere.
  const chinese = [...'\u5c71\u4e0a\u6709\u6c34\u6c34\u4e2d\u6709\u6708'];
  const line = (rest) => chinese.map((sign, i) => (i === 7 ? `${sign}(${rest})` : sign)).join('-');
  const words = sung([line(4), line(4), line(1)].join('-'));
  const rows = setIn(words, 24); // 12.96 of them
  assert.deepEqual(texts(rows), Array(3).fill(chinese.join('')));
  const narrow = setIn(words, 12);
  assert.ok(narrow.every((row) => widthOf(row) <= 12 * LETTER) && narrow.length >= 4);
  const [four, more, five] = [chinese.slice(0, 4), chinese.slice(4), chinese.slice(0, 5)];
  const signs = sung(`${four.join('-')}\uff0c-${more.join('-')}\u3002-${five.join('-')}`);
  assert.deepEqual(texts(setIn(signs, 24)), [`${four.join('')}\uff0c${more.join('')}\u3002`, five.join('')]);
});

test('a word whose letters join is one piece, with all its syllables', () => {
  const words = sung('\u0645\u0631-\u062d\u0628\u0627 \u064a\u0627 \u0642\u0645\u0631');
  const [row] = setIn(words, 40);
  assert.deepEqual(row.pieces.map(({ from, to }) => [from, to]), [[0, 1], [2, 2], [3, 3]]);
  // Hebrew letters stand beside each other: its syllables are pieces as in English.
  assert.equal(setIn(sung('\u05e9\u05dc-\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd'), 40)[0].pieces.length, 3);
});

// ------------------------------------------------------------------------------------- the words of a stretch

// A small song in 4/4 at 60 to the minute, a bar 1920 ticks: a note with every syllable in the right hand, one on every first beat in the
// left. The places are in bars.
function small(places, { sections = [{ label: 'A', tick: 0 }], bars = 12, silent = [] } = {}) {
  const at = places.map((place) => Math.round(place * 1920));
  const notes = [
    ...at.map((tick) => ({ tick, dur: 240, midi: 72, velocity: 90, hand: 'R' })),
    ...Array.from({ length: bars }, (_, bar) => ({ tick: bar * 1920, dur: 960, midi: 48, velocity: 80, hand: 'L' })),
  ].filter(({ tick }) => !silent.includes(tick)).sort((a, b) => a.tick - b.tick || a.midi - b.midi);
  const lyrics = at.map((tick, i) => ({ tick, text: `s${i}`, joins: false, line: false }));
  return {
    id: 'small', title: 'Small', ppq: 480, tempo: [{ tick: 0, bpm: 60 }], timeSignatures: [{ tick: 0, num: 4, den: 4 }], sections, notes,
    pedal: [], chords: [], lyrics, endTick: bars * 1920,
  };
}
const said = ({ lyrics }) => lyrics.map(({ text }) => text);

test('after more than two bars without a word a row begins, and says in which bar', () => {
  // Bars from syllable to syllable: a quarter, two and an eighth, two, five.
  const chart = buildChart(small([0, 0.25, 2.375, 4.375, 9.375]));
  const words = sungIn(chart, whole(chart), false);
  assert.deepEqual([...words.numbers], [[2, 3], [4, 10]]);
  const rows = setIn(words, 40);
  assert.deepEqual(rows.map(({ from, to, number }) => [from, to, number]), [[0, 1, null], [2, 3, 3], [4, 4, 10]]);
  // The box takes its room from the row: the same words with one more in front of them would be too wide.
  const long = sung('one two three four five six', { numbers: new Map([[0, 12]]) });
  const full = measure('one two three four five six', SIZE) + 2;
  assert.equal(rowsOf(long, { width: full + boxRoom(12, SIZE), size: SIZE, measure }).length, 1);
  assert.equal(rowsOf(long, { width: full + boxRoom(12, SIZE) - 4, size: SIZE, measure }).length, 2);
  // A word that takes several rows has it in front of the first only.
  const wide = setIn({ ...sung('o'.repeat(60)), numbers: new Map([[0, 12]]) }, 20);
  assert.ok(wide.length > 2 && wide.every((row) => widthOf(row) <= 20 * LETTER));
  assert.deepEqual(wide.map((row) => row.number), wide.map((row, i) => (i === 0 ? 12 : null)));
  assert.ok(boxRoom(100, SIZE) > boxRoom(10, SIZE) && boxRoom(10, 40) > boxRoom(10, SIZE));
});

test('the first row of a stretch has a number where the words are late in it, or where a loop is silent for long', () => {
  const late = buildChart(small([2.25, 2.5]));
  assert.deepEqual([...sungIn(late, whole(late), false).numbers], [[0, 3]]);
  const soon = buildChart(small([1.75, 2, 2.5]));
  assert.deepEqual([...sungIn(soon, whole(soon), false).numbers], []);
  // The song has twelve bars, and nobody sings in the last nine: round the loop the first line comes after eleven.
  assert.deepEqual([...sungIn(soon, whole(soon), true).numbers], [[0, 2]]);
});

test('a word that is sung over a long rest, or over a line of the file, stays whole', () => {
  const given = small([0, 0.25, 3, 3.25]);
  given.lyrics[1].joins = true;
  given.lyrics[2].line = true;
  const chart = buildChart(given);
  const words = sungIn(chart, whole(chart), false);
  assert.deepEqual([[...words.starts], [...words.numbers]], [[], []]);
  assert.deepEqual(texts(setIn(words, 40)), ['s0 s1s2 s3']);
});

test('a section begins a row, with its upbeat where it has one', () => {
  const sections = [{ label: 'A', tick: 0 }, { label: 'B', tick: 4 * 1920 }];
  const places = [2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.25, 4.5, 4.75];
  const rowsWith = (change) => {
    const given = small(places, { sections });
    change(given.lyrics);
    const chart = buildChart(given);
    const words = sungIn(chart, whole(chart), false);
    assert.deepEqual(words.opens, [{ from: 4, to: 8 }]);
    return setIn(words, 60).map((row) => row.from);
  };
  assert.deepEqual(rowsWith(() => {}), [0, 8], 'with nothing that says otherwise it is the first syllable of the section');
  assert.deepEqual(rowsWith((lyrics) => { lyrics[5].text += '.'; }), [0, 6], 'a sentence begins two syllables before it');
  assert.deepEqual(rowsWith((lyrics) => { lyrics[2].text += '.'; }), [0, 8], 'and that one begins too early to be its upbeat');
  assert.deepEqual(rowsWith((lyrics) => { lyrics[6].line = true; }), [0, 6], 'a line of the file is not parted for it');
  assert.deepEqual(rowsWith((lyrics) => { lyrics[7].joins = true; }), [0, 7], 'nor is a word');
});

test('a stretch has the words that are sung in it, no others', () => {
  const sections = [{ label: 'A', tick: 0 }, { label: 'B', tick: 4 * 1920 }, { label: 'C', tick: 8 * 1920 }];
  const places = [0.5, 3.75, 4, 5.5, 7.875, 8.5, 9];
  const chart = buildChart(small(places, { sections }));
  const of = (range, loop = false) => said(sungIn(chart, range, loop));
  assert.deepEqual(of(whole(chart)), said(chart));
  const [a, b, c] = chart.sections.map(({ firstStep, lastStep }) => ({ from: firstStep, to: lastStep }));
  assert.deepEqual([of(a), of(b), of(c)], [['s0', 's1'], ['s2', 's3', 's4'], ['s5', 's6']]);
  // Bars in a loop: from the first strike of one to the end of another.
  const stepsOf = (first, last) => {
    const inside = chart.steps.filter((step) => step.bar >= first && step.bar <= last);
    return { from: inside[0].index, to: inside[inside.length - 1].index };
  };
  assert.deepEqual([of(stepsOf(5, 6), true), of(stepsOf(6, 6), true), of(stepsOf(7, 7), true)], [['s2', 's3'], ['s3'], []]);
  assert.deepEqual(setIn(sungIn(chart, stepsOf(7, 7), true), 40), []);
  // Whether anybody sings in one can be asked without them.
  const stretches = [whole(chart), a, b, c, ...chart.bars.map(({ number }) => stepsOf(number, number))];
  const asked = stretches.map((range) => isSungIn(chart, range));
  assert.deepEqual(asked, stretches.map((range) => of(range).length > 0));
  assert.ok(asked.includes(true) && asked.includes(false));
});

test('with the left hand alone a word belongs to the stretch it is sung in, and is sung once the strike before it is made', () => {
  const sections = [{ label: 'A', tick: 0 }, { label: 'B', tick: 4 * 1920 }];
  // Strikes on the first beat of every bar but the first of the song and the first of B.
  const chart = buildChart(small([0.25, 1.5, 3.5, 4.25, 5, 6.5], { sections, silent: [0, 4 * 1920] }), { hands: 'left' });
  assert.deepEqual(chart.lyrics.map(({ step, on }) => [step, on]), [[0, false], [0, false], [2, false], [2, false], [3, true], [4, false]]);
  const { since, by } = sungIn(chart, whole(chart), false);
  assert.deepEqual([since, by], [[0, 1, 3, 3, 3, 5], [-1, 0, 2, 2, 3, 4]]);
  const [a, b] = chart.sections.map(({ firstStep, lastStep }) => ({ from: firstStep, to: lastStep }));
  assert.deepEqual(said(sungIn(chart, a, false)), ['s0', 's1', 's2']);
  assert.deepEqual(said(sungIn(chart, b, false)), ['s3', 's4', 's5']);
  // On the line between them, where this hand strikes nothing, a word is the first of B.
  const onLine = buildChart(small([3.5, 4], { sections, silent: [0, 4 * 1920] }), { hands: 'left' });
  assert.deepEqual([a, b].map((range) => said(sungIn(onLine, range, false))), [['s0'], ['s1']]);
});

// ------------------------------------------------------------------------------------- where the words are

// What is sung now, or comes next where nothing is.
const now = ({ from, to }) => [from, to];

test('at a step: what is sung with it is sung now, what came before has been sung', () => {
  const chart = buildChart(small([0, 0.5, 1.5, 2], { bars: 4 }));
  const words = sungIn(chart, whole(chart), false);
  // Steps on 0, 0.5, 1 (the left hand alone), 1.5, 2 and 3.
  assert.deepEqual(chart.steps.map((step) => step.tick / 1920), [0, 0.5, 1, 1.5, 2, 3]);
  const at = chart.steps.concat(null).map((step, i) => now(placeAtStep(words, i)));
  assert.deepEqual(at, [[0, 1], [1, 2], [2, 2], [2, 3], [3, 4], [4, 4], [4, 4]]);
  // Round a loop the first line is the one to come once the last one has been sung.
  const round = sungIn(chart, whole(chart), true);
  assert.deepEqual([4, 5, 6].map((step) => now(placeAtStep(round, step))), [[3, 4], [0, 0], [0, 0]]);
});

test('at a step with several syllables they are sung now together', () => {
  const words = sung('one two three four', { since: [0, 1, 1, 2], by: [0, 1, 1, 2] });
  assert.deepEqual(now(placeAtStep(words, 1)), [1, 3]);
  words.since = [0, 1, 2, 2]; // the third is sung after the strike: it is still to come
  assert.deepEqual(now(placeAtStep(words, 1)), [1, 2]);
  assert.deepEqual(now(placeAtStep(words, 2)), [3, 4]);
});

test('a line that a file has in one event is sung with every step until the next one, or for as long as it may take', () => {
  // A strike on every beat, which is a second. The lines begin with the first of bars 1, 2 and 6.
  const beats = Array.from({ length: 48 }, (_, i) => i / 4);
  const song = small(beats, { bars: 12 });
  const lines = ['we went up the hill', 'and down', 'then we came home again'];
  song.lyrics = [0, 1, 5].map((bar, i) => ({ tick: bar * 1920, text: lines[i], joins: false, line: true }));
  const chart = buildChart(song);
  const words = sungIn(chart, whole(chart), false);
  // Five words may take 6 s, but after the first of the lines the next one comes sooner. Two words are no line: they go with their strike.
  assert.deepEqual([words.since, words.by], [[0, 4, 20], [3, 4, 25]]);
  assert.deepEqual([0, 3, 4, 5, 20, 25, 26].map((step) => now(placeAtStep(words, step))), [
    [0, 1], [0, 1], [1, 2], [2, 2], [2, 3], [2, 3], [3, 3],
  ]);
  const { lyrics } = words;
  const at = (time) => now(placeAtTime(words, time));
  assert.deepEqual([at(0), at(3.99), at(4), at(4.79), at(4.81)], [[0, 1], [0, 1], [1, 2], [1, 2], [2, 2]]);
  assert.deepEqual([at(lyrics[2].time + 5.9), at(lyrics[2].time + 6.1)], [[2, 3], [3, 3]]);
  // How much of it has passed: with each step as much as with any other, and by the clock.
  const passed = (places) => places.map(({ done }) => Number(done.toFixed(2)));
  assert.deepEqual(passed([0, 1, 3, 4, 5, 20, 23, 25, 26].map((step) => placeAtStep(words, step))), [0, 0.25, 0.75, 0, 0, 0, 0.5, 0.83, 0]);
  const times = [-1, 0, 1, 3.99, 4, lyrics[2].time + 3, lyrics[2].time + 5.999, lyrics[2].time + 6.1];
  assert.deepEqual(passed(times.map((time) => placeAtTime(words, time))), [0, 0, 0.25, 1, 0, 0.5, 1, 0]);
  // Practised by itself, it is sung within the stretch.
  assert.deepEqual(sungIn(chart, { from: 20, to: 23 }, true).by, [23]);
  // Where nothing is struck with it, it is sung with the strikes after it.
  song.lyrics[2].tick += 240;
  const late = buildChart(song);
  const after = sungIn(late, whole(late), false);
  assert.deepEqual([after.since[2], after.by[2]], [21, 26]);
  assert.deepEqual([20, 21, 26, 27].map((step) => now(placeAtStep(after, step))), [[2, 2], [2, 3], [2, 3], [3, 3]]);
  // Without blanks a word has about two characters.
  song.lyrics[2] = { tick: 5 * 1920, text: '\u5e8a\u524d\u660e\u6708\u5149\u7591\u662f\u5730\u4e0a\u971c', joins: false, line: true };
  const chinese = buildChart(song);
  assert.deepEqual(sungIn(chinese, whole(chinese), false).by[2], 25);
});

test('at a moment: a syllable is sung until the next one, or for a while before a rest', () => {
  const words = sung('one(1) two(0.25) three(4) four');
  const at = (time) => now(placeAtTime(words, time));
  assert.deepEqual(at(-1), [0, 0]);
  assert.deepEqual([at(0), at(0.99), at(1), at(1.2), at(1.25)], [[0, 1], [0, 1], [1, 2], [1, 2], [2, 3]]);
  assert.deepEqual(at(1.24995), [2, 3], 'a frame that comes a hair too early is on time');
  assert.deepEqual([at(2), at(2.1), at(5.2), at(5.25)], [[2, 3], [3, 3], [3, 3], [3, 4]]);
  assert.deepEqual([at(6), at(7), at(Infinity)], [[3, 4], [4, 4], [4, 4]]);
  assert.deepEqual(now(placeAtTime({ ...words, loop: true }, 7)), [0, 0]);
  // Never a rest that is over before it can be seen.
  const times = Array.from({ length: 200 }, (_, i) => 1 + i * 0.01);
  for (const rest of [0.79, 0.85, 1.1, 1.2, 1.21, 1.5]) {
    const near = sung(`one(${1 + rest}) two`);
    near.lyrics[0].time = 1;
    near.lyrics[1].time = 1 + rest;
    const silent = times.filter((time) => time < 1 + rest && placeAtTime(near, time).to === placeAtTime(near, time).from).length;
    assert.ok(silent === 0 || silent > 30, `${rest} s: silent for ${silent} hundredths`);
  }
});

test('the first row is the one with what is sung, or comes next', () => {
  const words = sung('one two three |four five |six');
  const rows = setIn(words, 40);
  assert.deepEqual(rows.map((row) => [row.from, row.to]), [[0, 2], [3, 4], [5, 5]]);
  const at = [[0, 0], [2, 3], [3, 3], [4, 5], [5, 6], [6, 6]].map(([from, to]) => rowAt(rows, { from, to, done: 0 }, 1));
  assert.deepEqual(at, [0, 0, 1, 1, 2, 2]);
});

test('a line that a file has in one event goes on through its rows while it is sung, as far as its end is not in sight', () => {
  const words = sung('|one |two_three_four_five_six_seven_eight_nine_ten |eleven |twelve', { since: [0, 1, 7, 8], by: [0, 6, 7, 8] });
  const rows = setIn(words, 12);
  assert.deepEqual(texts(rows), ['one', 'two three', 'four five six', 'seven eight', 'nine ten', 'eleven', 'twelve']);
  const at = (inSight) => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((step) => rowAt(rows, placeAtStep(words, step), inSight));
  assert.deepEqual(at(1), [0, 1, 1, 2, 3, 3, 4, 5, 6, 6]);
  assert.deepEqual(at(2), [0, 1, 1, 2, 2, 3, 3, 5, 6, 6]);
  assert.deepEqual(at(3), [0, 1, 1, 1, 2, 2, 2, 5, 6, 6]);
  for (const inSight of [4, 5]) assert.deepEqual(at(inSight), [0, 1, 1, 1, 1, 1, 1, 5, 6, 6], 'all of it is in sight: it stands still');
});

test('twenty thousand syllables are set in rows in no time', () => {
  const lyrics = Array.from({ length: 20000 }, (_, i) => ({ ...verses.lyrics[i % 500], time: i * 0.2, tick: i * 100, line: false }));
  const words = { lyrics, since: [], by: [], lasts: [], loop: false, starts: new Set(), opens: [], numbers: new Map() };
  const before = process.cpuUsage(); // the time of the processor: the machine may be busy with other things
  const rows = setIn(words, 90);
  const { user, system } = process.cpuUsage(before);
  assert.ok((user + system) / 1000 < 2000 && rows.length > 1000, `${rows.length} rows in ${(user + system) / 1000} ms`);
});

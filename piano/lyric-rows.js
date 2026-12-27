// How the words of a song become rows: which of them are sung in a stretch, where a row begins, and which syllable is sung at a
// step or at a moment. Pure arithmetic, no DOM: view-lyrics.js draws what it says, and how wide a text is comes from there.
//
// Few files say where a line of the words begins. Then a row begins where a singer would breathe: the longer the rest before a
// place the better, after the end of a sentence or a comma, with a capital. The rows of a passage are chosen together, so that what
// is best for one of them does not leave a word alone in the next.

import { wordsIn } from './lyrics.js';
import { countWhile } from './song.js';

/** @typedef {import('./chart.js').ChartLyric} ChartLyric */

/**
 * The words of a stretch of a song.
 * @typedef {object} Sung
 * @property {ChartLyric[]} lyrics  its syllables, in order
 * @property {number[]} since  for each of them the step it is sung with, or the first one after it
 * @property {number[]} by  and the step that has to be struck for it to count as sung: the same one, or the last one before it, -1 where it
 *   is sung before the first. A line that stands in one event is sung with every step from the one to the other
 * @property {number[]} lasts  s of the song: for so long each of them is taken to be sung where a rest follows
 * @property {boolean} loop  the first of them comes after the last one again
 * @property {Set<number>} starts  those that a row begins with whatever the words are: where the file has a line, and after a long rest
 * @property {Array<{ from: number, to: number }>} opens  for every section that begins within the stretch the syllables of which one
 *   begins a row: the first of the section, or one of the bar before it where the first line has an upbeat
 * @property {Map<number, number>} numbers  those that come more than two bars after what was sung last, each with the number of its bar:
 *   it stands in a box in front of the row
 */

/**
 * What is written in one go.
 * @typedef {object} Piece
 * @property {number} from  the syllable it is the text of, as an index into the lyrics
 * @property {number} to  the last one: another only where letters join, as in Arabic, and a word is written as a whole
 * @property {string} text
 * @property {boolean} blank  a blank follows it, if something follows it in its row
 */

/**
 * A row: one line of the band.
 * @typedef {object} Row
 * @property {number} from  its first syllable, as an index into the lyrics. One that is wider than a row begins in one and ends in another
 * @property {number} to  its last one
 * @property {number | null} number  of a bar: it stands in a box in front of the row
 * @property {Piece[]} pieces
 */

/**
 * How far the words have come.
 * @typedef {object} Place
 * @property {number} from  every syllable before this one has been sung
 * @property {number} to  and those from there up to this one, itself not among them, are sung now: none where the two are the same
 * @property {number} done  how much of the time of that which is sung now has passed, from 0 up to 1: a line that stands in one event
 *   goes on for many steps. 0 where nothing is sung, or several at once
 */

const LONG_REST = 2; // bars from one syllable to the next: after more than that a row says in which bar it begins
const UPBEAT = 1; // bar: so far before a section its first line may begin

// How wide rows are liked, in sizes of their type: about 36 letters, which are taken in at a glance. In a narrow band it is this share
// of its width, so that they need not end where the last word happens to fit.
const LIKED = 20;
const FILLED = 0.72;
const UNEVEN = 5; // what it costs a row to be twice as wide as is liked, or to have no width at all. To be half as wide costs a quarter
const LONELY = 3; // and what it costs besides to be a short word alone:
const LONELY_UNDER = 0.34; // to have less than this share of what is liked

// What speaks for a row that begins at a place. More than nothing altogether: one would rather begin there than not.
const ANYWHERE = -1.5;
const SENTENCE = 2.4; // behind the end of one
const COMMA = 1.3;
const CAPITAL = 3.2;
const AFTER_SHORT = -1; // a, the, to, I: a short word belongs to the one behind it, in most languages that have such words
const REST = 0.45; // times the square of how often the usual time from one word to the next is doubled before the place
const REST_MOST = 3;
const TOLD = 0.1; // so large a share of words with a sign or a capital says where rows begin. Where there are none, the rests count twice
const WITHIN = -9; // inside a word that is wider than a row, or before a dash that stands alone

const ENDS_SENTENCE = /[.!?\u2026\u3002\uff01\uff1f\u061f\u06d4][\p{Pe}\p{Pf}\p{Pi}"']*$/u;
const ENDS_PART = /[,;:\u2013\u2014\u3001\uff0c\uff1b\uff1a\u060c\u061b][\p{Pe}\p{Pf}\p{Pi}"']*$/u;
const BEGINS_LARGE = /^[\p{P}\p{S}]*\p{Lu}/u;
const ONLY_I = /^[\p{P}\p{S}]*I(?:['\u2019]|[^\p{L}\p{N}]*$)/u; // I, I'm, I'll: a capital wherever it stands
const SHORT_WORD = /^\P{L}*\p{L}{1,3}$/u;
const NO_WORD = /^[^\P{P}\p{Ps}\p{Pi}]+$/u; // punctuation, and none that opens anything
const NEXT_WORD = /\s+(?=\P{L}*[\p{L}\p{N}])/u;
// Scripts that are written without blanks between the words: a row may end behind any of their letters.
const UNSPACED = ['Han', 'Hiragana', 'Katakana', 'Thai', 'Lao', 'Khmer', 'Myanmar'].map((name) => `\\p{Script=${name}}`).join('');
const ENDS_UNSPACED = new RegExp(`[${UNSPACED}]\\P{L}*$`, 'u');
const BEGINS_UNSPACED = new RegExp(`^\\P{L}*[${UNSPACED}]`, 'u');
// Scripts whose letters have another shape where the next one joins them: a word of theirs is not written in pieces.
const JOINED = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Mongolian}\p{Script=Nko}]/u;
// A letter as a reader sees it, with its accents: a flag, which is two of them to a computer, or a sign and all that is hung on it.
const LETTER = /\p{Regional_Indicator}{2}|\P{M}(?:\p{M}|\u200d\P{M}|[\u{1f3fb}-\u{1f3ff}])*|\p{M}+/gu;

/**
 * A text letter by letter as a reader sees them, for whatever parts a text where it has no blank.
 * @param {string} text
 * @returns {string[]}
 */
export const lettersOf = (text) => text.match(LETTER) ?? [];

const HELD = 0.8; // s of the song: so long a syllable is taken to be sung when a rest follows,
const NO_REST = 1.2; // which is one when the next syllable is not sung within this time
const LINE = 3; // words: a text of so many is a line that a file has in one event. It may take as long a time for each of them
const EARLY = 1e-4; // s: a clock that is this much behind is on time

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// ------------------------------------------------------------------------------------- the words of a stretch

// Where a stretch begins and ends, in ticks: as the clock has it in play-along and listen.
function ticksOf({ steps, sections, bars }, { from, to }) {
  const section = sections.find((one) => one.firstStep === from && one.lastStep === to);
  const begin = from === 0 ? 0 : Math.min(steps[from].tick, section ? section.tick : Infinity);
  const after = steps[to + 1];
  if (!after) return { begin, end: Infinity };
  const line = section ? sections[after.section] : bars.find((bar) => bar.number > steps[to].bar);
  return { begin, end: line && line.tick > steps[to].tick ? Math.min(line.tick, after.tick) : after.tick };
}

// For how long a text is taken to be sung where a rest follows.
function timeFor(text) {
  const words = wordsIn(text);
  return words < LINE ? HELD : words * NO_REST;
}

// Whether a syllable belongs to a stretch: it is sung with one of its steps, or between them.
function isWithin(chart, range) {
  const { begin, end } = ticksOf(chart, range);
  return ({ tick, step, on }) => (on ? step >= range.from && step <= range.to : tick >= begin && tick < end);
}

/**
 * Whether anybody sings in a stretch of a song.
 * @param {import('./chart.js').Chart} chart
 * @param {{ from: number, to: number }} range  its first and its last step
 * @returns {boolean}
 */
export const isSungIn = (chart, range) => chart.lyrics.some(isWithin(chart, range));

/**
 * The words that are sung in a stretch of a song.
 * @param {import('./chart.js').Chart} chart
 * @param {{ from: number, to: number }} range  its first and its last step
 * @param {boolean} loop  it goes round
 * @returns {Sung}
 */
export function sungIn(chart, range, loop) {
  const { steps, sections, bars, song } = chart;
  const { begin, end } = ticksOf(chart, range);
  const lyrics = chart.lyrics.filter(isWithin(chart, range));
  const since = lyrics.map(({ tick, step, on }) => (on || tick < steps[step].tick ? step : step + 1));
  const lasts = lyrics.map(({ text }) => timeFor(text));
  const by = lyrics.map(({ time, on }, i) => {
    const struck = on ? since[i] : since[i] - 1;
    if (lasts[i] === HELD) return struck;
    const end = countWhile(steps, (step) => step.time < time + lasts[i]) - 1;
    return Math.max(struck, Math.min(end, range.to, i + 1 < lyrics.length ? since[i + 1] - 1 : Infinity));
  });
  const sung = { lyrics, since, by, lasts, loop, starts: new Set(), opens: [], numbers: new Map() };

  // In bars from the beginning of the song: 4.5 is the middle of the fifth.
  const placeOf = (tick) => {
    const bar = Math.max(0, countWhile(bars, (one) => one.tick <= tick) - 1);
    return bar + ((tick - bars[bar].tick) * bars[bar].den) / (bars[bar].num * 4 * song.ppq);
  };
  const barOf = ({ tick, step, on }) => (on ? steps[step].bar : bars[Math.floor(placeOf(tick))].number);
  const sectionOf = ({ tick, step, on }) => (on ? steps[step].section : Math.max(0, countWhile(sections, (one) => one.tick <= tick) - 1));
  const places = lyrics.map(({ tick }) => placeOf(tick));
  const round = loop ? (end === Infinity ? bars.length : placeOf(end)) - places[places.length - 1] : 0;
  lyrics.forEach((lyric, i) => {
    const before = lyrics[i - 1];
    if (!before || !before.joins) {
      const rest = places[i] - (before ? places[i - 1] : placeOf(begin) - round);
      if (rest > LONG_REST) sung.numbers.set(i, barOf(lyric));
      if (rest > LONG_REST || lyric.line) sung.starts.add(i);
    }
    if (before && sectionOf(lyric) !== sectionOf(before)) {
      const opening = placeOf(sections[sectionOf(lyric)].tick);
      sung.opens.push({ from: Math.min(i, countWhile(places, (place) => place < opening - UPBEAT)), to: i });
    }
  });
  return sung;
}

// ------------------------------------------------------------------------------------- rows

const textOf = (pieces) => pieces.map(({ text }) => text).join('');
const isUnspaced = (before, next) => ENDS_UNSPACED.test(before) && BEGINS_UNSPACED.test(next);

// The texts as they are written. A syllable of several words (two voices at once, or a whole line in one event) is parted: a row
// may begin with any of them.
function piecesOf(lyrics) {
  const pieces = [];
  lyrics.forEach(({ text, joins }, i) => {
    const before = pieces[pieces.length - 1];
    if (before && !before.blank && JOINED.test(before.text) && JOINED.test(text)) {
      Object.assign(before, { to: i, text: before.text + text, blank: !joins });
      return;
    }
    const words = text.split(NEXT_WORD);
    words.forEach((word, k) => pieces.push({ from: i, to: i, text: word, blank: k < words.length - 1 || !joins }));
  });
  return pieces;
}

// A piece in parts that fit.
function cutUp(piece, fits) {
  const parts = [''];
  for (const letter of lettersOf(piece.text)) {
    const text = parts[parts.length - 1] + letter;
    if (text === letter || fits(text)) parts[parts.length - 1] = text;
    else parts.push(letter);
  }
  return parts.map((text, i) => ({ ...piece, text, blank: piece.blank && i === parts.length - 1 }));
}

// What is not parted: a word as a rule, but a single syllable in a script without blanks, and where the word is wider than a row. `roomAt`:
// the width there is for a word that begins with a syllable; `within`: it goes on with a word.
function chunksOf(lyrics, widthOf, roomAt) {
  const chunks = [];
  const wideOf = (pieces) => pieces.reduce((wide, { text }) => wide + widthOf(text), 0); // one by one, as they are drawn
  const add = (pieces, within) => {
    const [first, last] = [pieces[0], pieces[pieces.length - 1]];
    chunks.push({ pieces, text: textOf(pieces), width: wideOf(pieces), blank: last.blank, within, from: first.from, to: last.to });
  };
  let word = [];
  piecesOf(lyrics).forEach((piece, i, all) => {
    word.push(piece);
    const next = all[i + 1];
    if (next && !piece.blank && !isUnspaced(piece.text, next.text)) return;
    const room = roomAt(word[0].from);
    if (wideOf(word) <= room) add(word, false);
    else word.flatMap((one) => cutUp(one, (text) => widthOf(text) <= room)).forEach((part, k) => add([part], k > 0));
    word = [];
  });
  return chunks;
}

// The usual time from a syllable to the next. One of several words is said to take as many times: where every event of a file is a whole
// line a rest follows each.
function usualTime(chunks, lyrics) {
  const words = new Array(lyrics.length).fill(0);
  for (const { from } of chunks) words[from] += 1;
  const times = lyrics.slice(1).map(({ time }, i) => (time - lyrics[i].time) / Math.max(1, words[i])).filter((time) => time > 0);
  return times.sort((a, b) => a - b)[times.length >> 1] || 1;
}

// How much speaks for a row that begins with each of the chunks.
function meritsOf(chunks, lyrics) {
  const beginsLarge = ({ text }) => BEGINS_LARGE.test(text) && !ONLY_I.test(text);
  // In a file that is written in capitals, or in a language that gives one to every noun, they say nothing, or little.
  const capital = CAPITAL * clamp(2 - (5 * chunks.filter(beginsLarge).length) / chunks.length, 0, 1);
  const signs = chunks.map((chunk, k) => {
    const before = chunks[k - 1];
    const large = beginsLarge(chunk) ? capital : 0;
    if (!before) return 0;
    if (ENDS_SENTENCE.test(before.text)) return large + SENTENCE;
    if (ENDS_PART.test(before.text) || (before.blank && isUnspaced(before.text, chunk.text))) return large + COMMA;
    return SHORT_WORD.test(before.text) ? large + AFTER_SHORT : large;
  });
  const told = signs.filter((merit) => merit > 0).length / chunks.length;
  const rest = REST * (2 - Math.min(1, told / TOLD));
  const usual = usualTime(chunks, lyrics);
  return chunks.map((chunk, k) => {
    if (k === 0) return 0;
    if (chunk.within || NO_WORD.test(chunk.text)) return WITHIN;
    const doubled = clamp(Math.log2((lyrics[chunk.from].time - lyrics[chunks[k - 1].to].time) / usual), 0, REST_MOST);
    return ANYWHERE + rest * doubled * doubled + signs[k];
  });
}

// The chunks that begin a row in any case. Of an upbeat and the section it leads into the best place does, unless one of them does anyway.
function firstOf({ lyrics, starts, opens }, chunks, merits) {
  const chunkOf = new Array(lyrics.length);
  chunks.forEach(({ from, to }, k) => {
    for (let i = from; i <= to; i++) chunkOf[i] ??= k;
  });
  const first = new Set([0, ...[...starts].map((i) => chunkOf[i])]);
  for (const { from, to } of opens) {
    let best = chunkOf[to];
    let isGiven = first.has(best);
    for (let k = best - 1; k >= chunkOf[from]; k--) {
      isGiven ||= first.has(k);
      if (merits[k] > merits[best]) best = k;
    }
    if (!isGiven) first.add(best);
  }
  return first;
}

// A row of the chunks from one up to another one. What stands side by side of the same syllable is written in one go.
function rowOf(chunks, begin, end, numbers) {
  const pieces = [];
  for (const piece of chunks.slice(begin, end).flatMap((chunk) => chunk.pieces)) {
    const before = pieces[pieces.length - 1];
    if (before && before.to === piece.from) {
      Object.assign(before, { text: `${before.text}${before.blank ? ' ' : ''}${piece.text}`, blank: piece.blank });
    } else {
      pieces.push({ ...piece });
    }
  }
  const { from } = chunks[begin];
  const goesOn = begin > 0 && chunks[begin - 1].to === from;
  return { from, to: chunks[end - 1].to, number: goesOn ? null : numbers.get(from) ?? null, pieces };
}

/**
 * Parts the words of a stretch into rows. To be asked once for a stretch and a width.
 *
 * No row is wider than `width`, and no word is parted but one that is wider than that by itself. Each of `starts` begins a row, and so
 * does every section, or its upbeat. For the others the places are chosen that are best together: the constants above say what
 * speaks for a place and how wide a row is liked.
 * @param {Sung} sung
 * @param {{ width: number, size: number, measure: (text: string, size: number) => number }} how  `width`: px a row can take; `size`: of
 *   its type, px; `measure`: how wide a text is at a size, px
 * @returns {Row[]}
 */
export function rowsOf(sung, { width, size, measure }) {
  const { lyrics, numbers } = sung;
  if (!lyrics.length) return [];
  const widths = new Map(); // the same words come again and again
  const widthOf = (text) => {
    if (!widths.has(text)) widths.set(text, measure(text, size));
    return widths.get(text);
  };
  const frontOf = (i) => (numbers.has(i) ? boxRoom(numbers.get(i), size) : 0);
  const chunks = chunksOf(lyrics, widthOf, (i) => width - frontOf(i));
  const merits = meritsOf(chunks, lyrics);
  const first = firstOf(sung, chunks, merits);
  const blank = widthOf(' ');
  const liked = Math.min(LIKED * size, FILLED * width);
  const worthOf = (wide) => {
    const off = wide / liked - 1;
    return -UNEVEN * off * off - (wide < LONELY_UNDER * liked ? LONELY : 0);
  };

  // For every number of chunks the best way to set so many of them in rows: what it is worth, and where its last row begins.
  const best = [{ worth: 0, begin: 0 }];
  for (let end = 1; end <= chunks.length; end++) {
    const merit = end === chunks.length || first.has(end) ? 0 : merits[end];
    let wide = 0;
    for (let begin = end - 1; begin >= 0; begin--) {
      const chunk = chunks[begin];
      wide += chunk.width + (chunk.blank && begin < end - 1 ? blank : 0);
      const row = wide + frontOf(chunk.from);
      if (row > width && best[end]) break;
      const worth = best[begin].worth + worthOf(row) + merit;
      if (!best[end] || worth > best[end].worth) best[end] = { worth, begin };
      if (first.has(begin)) break;
    }
  }
  const rows = [];
  for (let end = chunks.length; end > 0; end = best[end].begin) rows.push(rowOf(chunks, best[end].begin, end, numbers));
  return rows.reverse();
}

/**
 * The room a box with the number of a bar takes in front of a row, the air behind it included.
 * @param {number} number
 * @param {number} size  of the type of the row, px
 * @returns {number} px
 */
export const boxRoom = (number, size) => Math.ceil((0.75 + 0.5 * String(number).length) * size);

// ------------------------------------------------------------------------------------- where the words are

// At the end of a loop the first line is the one to come.
const around = ({ lyrics, loop }, place) => (loop && place.from === lyrics.length ? { from: 0, to: 0, done: 0 } : place);

/**
 * Where the words are when a step is the one to strike: what is sung with the steps before it has been sung.
 * @param {Sung} sung
 * @param {number} step  index of a step of the chart, or one behind the last
 * @returns {Place}
 */
export function placeAtStep(sung, step) {
  const { since, by } = sung;
  const from = countWhile(by, (one) => one < step);
  let to = from;
  while (since[to] <= step) to += 1;
  const done = to === from + 1 ? (step - since[from]) / (by[from] + 1 - since[from]) : 0;
  return around(sung, { from, to, done });
}

/**
 * Where the words are at a moment: a syllable is sung until the next one, or for a while where a rest follows (`lasts`).
 * @param {Sung} sung
 * @param {number} time  seconds of the song, at the written tempo
 * @returns {Place}
 */
export function placeAtTime(sung, time) {
  const { lyrics, lasts } = sung;
  const next = countWhile(lyrics, (one) => one.time <= time + EARLY);
  if (next === 0) return { from: 0, to: 0, done: 0 };
  const { time: begun } = lyrics[next - 1];
  const after = next < lyrics.length ? lyrics[next].time - begun : Infinity;
  const isSung = after <= NO_REST || time < begun + lasts[next - 1];
  const done = clamp((time - begun) / Math.min(after, lasts[next - 1]), 0, 1);
  return around(sung, isSung ? { from: next - 1, to: next, done } : { from: next, to: next, done: 0 });
}

/**
 * The row that stands first at a place: the one with the syllable that is sung, or is to be sung next, and the last one behind it. Of a
 * line that stands in one event and takes more rows than are in sight it is a later one the longer it is sung, so that its end
 * comes into sight as well.
 * @param {Row[]} rows  at least one
 * @param {Place} place
 * @param {number} inSight  how many rows are, from the first on
 * @returns {number} its index
 */
export function rowAt(rows, { from, done }, inSight) {
  const first = Math.min(rows.length - 1, countWhile(rows, (row) => row.to < from));
  let last = first;
  while (rows[last + 1]?.from === from) last += 1;
  const hidden = Math.max(0, last + 1 - first - inSight);
  return first + Math.min(hidden, Math.floor(done * (hidden + 1)));
}

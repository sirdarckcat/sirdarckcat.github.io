// Fixtures of the words' own (view-lyrics.js): the band under the music in every state it has. Opened as
// tests/views.html?fixture=lyrics:<name>; the shots tool takes the same names, and shows them with the names of the notes or, with
// `--score staff`, as sheet music.
//
// The words are those of verses.js, texts that belong to everybody because they are old (the first verse of the Bible, a poem of Li
// Bai's), and what was made up here.

import { buildChart } from '../../chart.js';
import { singTo } from './verses.js';

/** The names of the fixtures of this file, in the order they are listed. */
export const LYRICS_FIXTURE_NAMES = Object.freeze([
  'both', 'right', 'left', 'first', 'between', 'within', 'row-end', 'row-begin', 'before', 'rest', 'last-line', 'done', 'loop-end',
  'loop-round', 'loop-short', 'count-in', 'along', 'listen-paused', 'together', 'lines', 'whole-lines', 'long-word', 'long-syllable',
  'hebrew', 'arabic', 'chinese', 'mixed', 'signs', 'none', 'off', 'menu', 'menu-none',
]);

/**
 * A copy of a song that is sung to words of its own: a syllable with each strike of the right hand.
 * @param {object} song  a Song (song.js)
 * @param {string} words  a blank ends a word, a hyphen parts the syllables of one, a stroke begins a line, `_` is a blank within a
 *   syllable and `~` a strike with which nobody sings. They are sung over and over to the end of the song
 * @param {number} [bars]  of four quarters: for so many of them nobody sings at first
 * @returns {object} a Song with `lyrics`
 */
export function singWords(song, words, bars = 0) {
  const syllables = words.trim().split(/\s+/).flatMap((word) => word.replace('|', '').split('-').map((text, i, all) => (
    { text: text.replaceAll('_', ' '), joins: i + 1 < all.length, line: i === 0 && word.startsWith('|') }
  )));
  const ticks = [...new Set(song.notes.filter((note) => note.hand === 'R').map((note) => note.tick))].sort((a, b) => a - b);
  const sung = ticks.filter((tick) => tick >= bars * 4 * song.ppq).map((tick, i) => ({ tick, ...syllables[i % syllables.length] }));
  return { ...song, lyrics: sung.filter(({ text }) => text !== '~') };
}

const WORDS = {
  lines: '|The rain came down on Mon-day |and ran a-long the street, |it filled the shoes of Pe-ter |and wet his bro-ther\u2019s feet.',
  whole: '|The_rain_came_down_on_Monday ~ ~ ~ ~ ~ |and_ran_along_the_street, ~ ~ ~ ~ ~ ~ ' +
    '|it_filled_the_shoes_of_Peter_and_wet_his_feet. ~ ~ ~ ~',
  longWord: 'He wore the Do-nau-dampf-schiff-fahrts-ge-sell-schafts-ka-pi-t\u00e4ns-m\u00fct-zen-schirm, and so did I. ',
  longSyllable: 'We went to Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch by the ear-ly train.',
  hebrew: '\u05d1\u05b0\u05bc-\u05e8\u05b5\u05d0-\u05e9\u05b4\u05c1\u05d9\u05ea \u05d1\u05b8\u05bc-\u05e8\u05b8\u05d0 ' +
    '\u05d0\u05b1-\u05dc\u05b9-\u05d4\u05b4\u05d9\u05dd \u05d0\u05b5\u05ea ' +
    '\u05d4\u05b7-\u05e9\u05b8\u05bc\u05c1-\u05de\u05b7-\u05d9\u05b4\u05dd ' +
    '\u05d5\u05b0-\u05d0\u05b5\u05ea \u05d4\u05b8-\u05d0\u05b8-\u05e8\u05b6\u05e5.',
  arabic: '\u0627\u0644-\u0642-\u0645\u0631 \u0641\u0648\u0642 \u0627\u0644-\u0628\u062d\u0631\u060c ' +
    '\u0648\u0627\u0644-\u0644\u064a\u0644 \u0637-\u0648\u064a\u0644.',
  chinese: '\u5e8a-\u524d-\u660e-\u6708-\u5149\uff0c-\u7591-\u662f-\u5730-\u4e0a-\u971c\u3002-' +
    '\u4e3e-\u5934-\u671b-\u660e-\u6708\uff0c-\u4f4e-\u5934-\u601d-\u6545-\u4e61\u3002',
  mixed: '\u05e9\u05b8\u05c1-\u05dc\u05d5\u05b9\u05dd, Pe-ter, \u05de\u05b8\u05d4 ' +
    '\u05e0\u05b4-\u05e9\u05b0\u05c1-\u05de\u05b8\u05e2, \u05d5\u05b0-\u05d2\u05b7\u05dd Mon-day.',
  signs: '<b>la</b> &-amp; "la" \u{1f3b9} la, \u{1f1e8}\u{1f1f4}-\u{1f469}\u200d\u{1f3a4} cre\u0300-me bru\u0302-l\u00e9e \u2014 1 2 3!',
};

/**
 * @param {object} tools  from fixtureTools() of models.js
 * @returns {Record<string, { model: object, songTime?: number }>}
 */
export function fixtures(tools) {
  const { song, chart, model, practice, menu, stepIn } = tools;
  const both = chart('both', 0, true);
  const all = {};

  // The step a syllable is sung with, the nth of those with that text; and the step of the first place that a test holds for.
  const stepOf = (one, text, nth = 0) => one.lyrics.filter((lyric) => lyric.text === text)[nth].step;
  const sectionOf = (one, index) => ({ from: one.sections[index].firstStep, to: one.sections[index].lastStep });
  const show = (one, step, more = {}, settings = {}) => model({ chart: one, settings, practice: practice(one, { step, ...more }) });
  const silentAt = (one, step) => !one.lyrics.some((lyric) => lyric.on && lyric.step === step);
  const lastSung = (one, step) => one.lyrics.filter((lyric) => lyric.step < step).pop();

  // The syllable in the middle of a word is due, with both hands, with the right and with the left.
  all.both = { model: show(both, stepOf(both, 'mi', 1)) };
  const right = chart('right', 0, true);
  all.right = { model: show(right, stepOf(right, 'mi', 1), {}, { hands: 'right' }) };
  const left = chart('left', 0, true);
  const under = left.lyrics.findIndex((lyric, i) => i > 130 && lyric.on && lyric.text.length > 3);
  all.left = { model: show(left, left.lyrics[under].step, {}, { hands: 'left' }) };

  // The first word of the song. A chord of the left hand between two words, and one within a word.
  all.first = { model: show(both, 0) };
  const chords = both.steps.map((step) => step.index).filter((step) => step > 40 && silentAt(both, step));
  all.between = { model: show(both, chords.find((step) => !lastSung(both, step).joins)) };
  all.within = { model: show(both, chords.find((step) => lastSung(both, step).joins)) };

  // The last syllable of a line and the first of the next.
  all['row-end'] = { model: show(both, stepOf(both, 'catch!')) };
  all['row-begin'] = { model: show(both, stepOf(both, 'Did', 1)) };

  // Nobody sings in the first four bars, or for five bars in the middle: the line to come, with its bar.
  const late = buildChart(singTo(song, { silent: [[0, 3]] }));
  all.before = { model: show(late, 3) };
  all.rest = { model: show(both, stepIn(both, 28)) };

  // The last line of a section that is played once, and the time after it.
  const [first] = both.sections.map((section, index) => sectionOf(both, index));
  all['last-line'] = { model: show(both, first.to - 2, { range: first }) };
  all.done = { model: show(both, first.to, { range: first, finished: true }) };

  // In a loop the first line comes after the last one; and there are loops of a single line.
  const loop = { loop: true };
  const spot = { from: stepIn(both, 5), to: stepIn(both, 9) - 1 };
  const short = { from: stepIn(both, 5), to: stepIn(both, 6) - 1 };
  all['loop-end'] = { model: show(both, spot.to - 1, { range: spot }, loop) };
  all['loop-round'] = { model: show(both, spot.from, { range: spot, played: 'pending' }, loop) };
  all['loop-short'] = { model: show(both, short.from + 1, { range: short }, loop) };

  // By the clock: in a count, in the middle of play, and held while listening.
  const along = { mode: 'along' };
  const third = sectionOf(both, 2);
  all['count-in'] = {
    model: show(both, third.from, { range: third, state: 'countin', countIn: { beat: 2, of: 4, barBeat: 2 }, played: 'pending' }, along),
  };
  const middle = stepOf(both, 'mi', 1);
  all.along = { model: show(both, middle, {}, along), songTime: both.steps[middle].time + 0.02 };
  const whole = { from: 0, to: both.steps.length - 1 };
  all['listen-paused'] = {
    before: [show(both, middle, { range: whole }, { mode: 'listen' })],
    model: show(both, middle, { range: whole, state: 'paused' }, { mode: 'listen' }),
  };

  // Two syllables that are sung with one step: a chord that is rolled, or the notes of two singers.
  const pairs = { ...song, lyrics: singTo(song).lyrics.flatMap((one, i) => (
    i % 9 === 4 ? [{ ...one, text: 'oh', joins: false }, { ...one, tick: one.tick + 20, line: false }] : [one]
  )) };
  const together = buildChart(pairs);
  const pair = together.lyrics.findIndex((one, i, lyrics) => i > 20 && one.text === 'oh' && lyrics[i + 1].step === one.step);
  all.together = { model: show(together, together.lyrics[pair].step) };

  const sing = (words, nth, more, settings) => {
    const one = buildChart(singWords(song, WORDS[words], 1));
    return { model: show(one, one.lyrics[nth].step, more, settings) };
  };
  all.lines = sing('lines', 9); // the file says where the lines begin
  all['whole-lines'] = sing('whole', 1); // and has each of them in one event
  all['long-word'] = sing('longWord', 5);
  all['long-syllable'] = sing('longSyllable', 3);
  all.hebrew = sing('hebrew', 4);
  all.arabic = sing('arabic', 4);
  all.chinese = sing('chinese', 7);
  all.mixed = sing('mixed', 3);
  all.signs = sing('signs', 2);

  // A song without words, and one whose words are not wanted: the screen without a band.
  all.none = { model: show(chart('both'), middle) };
  all.off = { model: show(both, middle, {}, { lyrics: false }) };

  // The menu over a song with words and over one without.
  for (const [name, one] of [['menu', both], ['menu-none', chart('both')]]) {
    const held = practice(one, { step: middle, state: 'paused' });
    all[name] = { model: model({ chart: one, practice: held, menu: menu(one, held) }) };
  }

  return all;
}

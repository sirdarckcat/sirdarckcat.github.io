// Words for the tests to sing: three stanzas of Lewis Carroll's 'Jabberwocky' (1871), which belong to everybody. No test, fixture
// or picture of this project uses the lyrics of a song that belongs to somebody.
//
// Plain ES module without imports, so that the same file serves the Node tests and the fixture page.

// A blank ends a word, a hyphen parts the syllables of one, and every line is a line of the words.
const VERSES = `
\u2019Twas bril-lig, and the slith-y toves
Did gyre and gim-ble in the wabe:
All mim-sy were the bor-o-goves,
And the mome raths out-grabe.
\u201cBe-ware the Jab-ber-wock, my son!
The jaws that bite, the claws that catch!
Be-ware the Jub-jub bird, and shun
The fru-mi-ous Ban-der-snatch!\u201d
He took his vor-pal sword in hand:
Long time the manx-ome foe he sought \u2014
So rest-ed he by the Tum-tum tree,
And stood a-while in thought.
`;

/**
 * The words above as syllables, in the shape a Song has them in, but for their ticks.
 * @type {ReadonlyArray<{ text: string, joins: boolean, line: boolean }>}
 */
export const SYLLABLES = Object.freeze(VERSES.trim().split('\n').flatMap((line) => (
  line.replace(' \u2014', '\u00a0\u2014').split(' ').flatMap((word, at) => word.split('-').map((text, i, all) => (
    { text: text.replace('\u00a0', ' '), joins: i + 1 < all.length, line: at === 0 && i === 0 }
  )))
)));

/**
 * A copy of a song that is sung to those words, over and over: a syllable with every strike of the right hand, as closely as
 * a quick song has them, but none in the bars of `silent`. It begins again with the first word after every such rest, and with
 * every section.
 * @param {object} song  a Song (song.js)
 * @param {{ lines?: boolean, silent?: Array<[number, number]> }} [options]  `lines`: whether the lines of the words are marked, as
 *   few files have them (false). `silent`: stretches in which nobody sings, in bars of 4 quarters from the start of the song
 * @returns {object} a Song with `lyrics`
 */
export function singTo(song, { lines = false, silent = [[14, 15], [26, 30]] } = {}) {
  const bar = 4 * song.ppq;
  const rests = (tick) => silent.some(([from, to]) => tick >= from * bar && tick < (to + 1) * bar);
  const starts = song.sections.map((section) => section.tick);
  const lyrics = [];
  let at = 0;
  let last = -1;
  let resting = false;
  for (const note of song.notes) {
    if (note.hand !== 'R' || note.tick === last) continue;
    if (rests(note.tick)) {
      resting = true;
      continue;
    }
    if (resting || starts.some((tick) => tick > last && tick <= note.tick)) at = 0;
    resting = false;
    last = note.tick;
    const { text, joins, line } = SYLLABLES[at % SYLLABLES.length];
    lyrics.push({ tick: note.tick, text, joins, line: lines && line });
    at += 1;
  }
  // The last syllable before a rest or a new beginning ends its word.
  lyrics.forEach((one, i) => {
    const next = lyrics[i + 1];
    if (!next || (one.joins && next.text === SYLLABLES[0].text)) one.joins = false;
  });
  return { ...song, lyrics };
}

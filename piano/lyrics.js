// The words of a song, out of the lyric events of its MIDI file, or out of its text events where it is a karaoke file: a
// syllable for each tick at which one is sung.
//
// The standard has an event for a syllable and does not say how words, lines and verses are written with it. What programs do,
// and what is made of it here:
// - A word ends with a blank after its last syllable (the recommended practice RP-017, Yamaha's XF, MuseScore from 4.6 on, most
//   karaoke files) or before the first of the next one (abc2midi). It goes on where there is none, unless it was forgotten: after a
//   comma or a full stop, and before a capital.
// - Or a hyphen follows each syllable but the last. Where a file does so again and again the hyphen is a sign and is taken off.
//   Now and then it belongs to the word, as in merry-go-round.
// - A file with neither (MuseScore before 4.6, LilyPond) does not say where words end: each syllable stands alone. In Chinese,
//   Japanese and Thai, which are written without blanks, none is put between them.
// - A line begins after a CR or an LF (RP-017), after a / or \ or with one (.kar, abc2midi, XF), and with a < (XF).
// - A syllable that is held has nothing on the notes that follow, or a sign: _ - ~ + *
// - Verses stand at the same ticks, one after the other, and all of them again wherever the song is repeated (MuseScore): the first
//   is taken the first time, the second the second time.
// - {Tags} and [readings] (RP-026), the lines of .kar that begin with @ and the names of chords, which some arrangers write between the
//   words with a % (Tune 1000, Solton), are not sung. Nor are text events ("Piano", "Verse", a copyright), unless the file is a
//   karaoke file by its own signs.
//
// Nothing in here throws, and the time it takes grows as the file does, whatever is in it. A file whose words cannot be made
// out makes a song without words.

/** The most syllables a song may have: more than an hour of rap. */
export const MAX_SYLLABLES = 20000;
/** The most characters of a syllable. Where a file has a whole line in one event, that is about 40. */
export const MAX_SYLLABLE_LENGTH = 60;

const FEWEST = 3; // one or two words are a remark, whatever kind of event they stand in
const REST_BEATS = 8; // two bars: a voice that is silent for as long leaves room for the words of another
const MAX_VOICES = 64; // no song has more singers, and each takes a walk through all the words

// Characters nobody sees: controls (but for tabs and line breaks, which part words), marks that turn the direction of the
// writing round, and others without a width. (Joiners stay: some scripts need them.)
const UNSEEN = /[\0-\x08\x0e-\x1f\x7f-\x9f\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]+/g;

const BETWEEN = '\v'; // stands between the texts while all of them are decoded; in a text of a file it is a blank like any other
const NOT_SUNG = /\{[^{}\v]*\}|\[[^[\]\v]*\]|<[^<>\v]+>/g;
const NO_WORDS = /^(?:@|%[A-H])/; // so begins a line that says something of the song, and the name of a chord (H is a German B)
const AROUND = /[\s/\\_]/; // what may stand around a syllable and is no part of it
const NEW_LINE = /[\r\n/\\]/; // what of that begins a line; a blank ends a word
const HELD = /^[-~+*\s]*$/;
const HYPHEN = /[^\s-]-$/; // a single one: two are a dash
const UNSPACED = /[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Thai}\p{scx=Laoo}\p{scx=Khmr}\p{scx=Mymr}]/u;

/**
 * The words of a song.
 * @param {ReturnType<typeof import('./midifile.js').parseMidi>} parsed
 * @returns {Array<{ tick: number, text: string, joins: boolean, line: boolean }>} a new list, one entry a tick, sorted, before the
 *   end of the last note; each `text` as cleaned() leaves it and not empty. Empty where the file has no words, more than
 *   MAX_SYLLABLES, or so few that they are remarks. `joins`: the word goes on with the next entry; `line`: a line begins here
 */
export function lyricsOf(parsed) {
  const { ppq, tracks } = parsed;
  const end = tracks.reduce((latest, { notes }) => notes.reduce((tick, note) => Math.max(tick, note.tick + note.dur), latest), 0);
  const sung = asOne(voicesOf(tracks.map((track) => track.lyrics ?? []), end), ppq);
  if (areWords(sung, ppq)) return sung;
  const [told] = voicesOf([karaokeTexts(tracks)], end);
  return areWords(told, ppq) ? told : [];
}

/**
 * A text without the characters nobody sees. One that turns the direction of the writing round does so with all that stands beside the
 * text on the page: whatever a file brings, its lyrics, its name or the names of its sections, comes by here.
 * @param {string} text
 * @returns {string}
 */
export function onlySeen(text) {
  return text.replace(UNSEEN, '');
}

/**
 * A text as it may stand in a song: without what is not seen, line breaks and the blanks at its ends, and cut where it is
 * too long.
 * @param {string} text
 * @returns {string} '' where nothing is left
 */
export function cleaned(text) {
  const plain = onlySeen(text).replace(/\s+/g, ' ').trim();
  if (plain.length <= MAX_SYLLABLE_LENGTH) return plain;
  // Between two words if it has any, and never through a character that counts as two.
  const blank = plain.lastIndexOf(' ', MAX_SYLLABLE_LENGTH - 1);
  const head = blank > 0 ? plain.slice(0, blank) : plain.slice(0, MAX_SYLLABLE_LENGTH - 1).replace(/[\ud800-\udbff]$/, '');
  return `${head}\u2026`;
}

// Whether these are the words of a song. They come in passages, so that most are followed by the next within two bars (or two bars for
// each of its words, where a whole line stands in one event). What is said of a song, the names of its sections and who made it, stands
// alone.
function areWords(syllables, ppq) {
  const gaps = syllables.length - 1;
  if (gaps < FEWEST - 1 || gaps >= MAX_SYLLABLES) return false;
  const isFollowed = ({ tick, text }, i) => i < gaps && syllables[i + 1].tick - tick <= wordsIn(text) * REST_BEATS * ppq;
  return 2 * syllables.filter(isFollowed).length > gaps;
}

/**
 * How many words a text has. Where they are written without blanks one has about two characters.
 * @param {string} text  as cleaned() leaves it
 * @returns {number} 1 and more, not always whole
 */
export function wordsIn(text) {
  return UNSPACED.test(text) ? Math.max(1, text.length / 2) : text.split(' ').length;
}

// The text events of the track that holds the words of a karaoke file: it is called so, or its lines begin with slashes, or the
// file says of itself that it is one (@KMIDI KARAOKE FILE). An empty list for any other file.
function karaokeTexts(tracks) {
  const isCalledSo = ({ name }) => /\b(?:words|lyrics?)\b/i.test(name) && !/\bby\b/i.test(name); // "Words by" says who wrote them
  const hasSlashes = ({ texts }) => texts.filter(({ bytes }) => /^[/\\]/.test(bytes)).length >= FEWEST;
  const saysSo = ({ texts }) => texts.some(({ bytes }) => bytes.startsWith('@K'));
  const told = tracks.filter(({ texts = [] }) => texts.length > 0);
  const found = told.filter((track) => isCalledSo(track) || hasSlashes(track));
  const candidates = found.length === 0 && told.some(saysSo) ? told : found;
  return candidates.reduce((most, { texts }) => (texts.length > most.length ? texts : most), []);
}

// The words in the events of each of several tracks. How they are written is told from all of them: one program wrote them.
function voicesOf(lists, end) {
  const voices = withTexts(lists).map((events) => {
    const syllables = syllablesOf(inTurn(events.filter(({ tick }) => tick < end).map(partsOf)));
    return syllables.length <= MAX_SYLLABLES ? syllables : [];
  });
  const habits = habitsOf(voices.flat());
  return voices.map((syllables) => onePerTick(spelled(syllables, habits)));
}

// Lists of events with their texts, less what is not sung, in place of their bytes; empty ones where nobody can tell what the bytes
// mean. All are read at once: a decoder takes as long for one syllable as for a hundred, and a file can have half a million.
function withTexts(lists) {
  const bytes = lists.flatMap((events) => events.map((event) => event.bytes.replaceAll(BETWEEN, ' '))).join(BETWEEN);
  const texts = onlySeen(decoded(bytes) ?? '');
  if (!texts) return lists.map(() => []);
  // A file with tags may write a line break as a backslash and a letter (RP-026). In any other the slash begins a page and the letter
  // a word.
  const broken = /\{[@#]/.test(texts) ? texts.replace(/\\[rn]/g, '\n') : texts;
  // Yamaha's XF has signs of its own: ^ for a blank, > for a tab and < for a new page.
  const each = broken.replace(NOT_SUNG, '').replace(/[\^>]/g, ' ').replace(/</g, '\n').split(BETWEEN);
  let at = 0;
  return lists.map((events) => events.map(({ tick }) => ({ tick, text: each[at++] })));
}

// Bytes (a string with one character for each) as text, or null where they are in no encoding that can be told.
function decoded(bytes) {
  const data = new Uint8Array(bytes.length);
  let high = 0; // bytes that are not ASCII,
  let upper = 0; // those of them in the last quarter of all,
  let letters = 0; // the letters of ASCII,
  let kana = 0; // and the bytes of kana in Shift-JIS
  for (let i = 0; i < data.length; i++) {
    const byte = bytes.charCodeAt(i);
    const next = bytes.charCodeAt(i + 1);
    data[i] = byte;
    if (byte >= 0x80) high++;
    else if ((byte | 0x20) >= 0x61 && (byte | 0x20) <= 0x7a) letters++;
    if (byte >= 0xc0) upper++;
    if ((byte === 0x82 && next >= 0x9f && next <= 0xf1) || (byte === 0x83 && next >= 0x40 && next <= 0x96)) kana += 2;
  }
  if (high === 0) return bytes;
  const encodings = ['utf-8'];
  // The bytes kana begin with are a quotation mark and an f with a hook in a Western text, which hardly has them.
  if (/\{@JP\}/i.test(bytes) || 3 * kana > high) encodings.push('shift_jis');
  // In a Western text the letters with an accent are the fewer. Where they are not it is in another script. That of Russian is told by
  // where its letters stand, in the last quarter, and by the very last of them, which others hardly use; those cannot be told apart.
  if (high <= letters) encodings.push('windows-1252');
  else if (5 * upper > 4 * high && bytes.includes('\xff')) encodings.push('windows-1251');
  for (const encoding of encodings) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(data);
    } catch {
      // It is not in this one.
    }
  }
  return null;
}

// ------------------------------------------------------------------------------------- syllables

// An event taken apart: the syllable in it ('' where it has none), and what stands before and after that.
function partsOf({ tick, text }) {
  if (NO_WORDS.test(text)) return { tick, before: '', syllable: '', after: '' };
  let from = 0;
  let to = text.length;
  while (from < to && AROUND.test(text[from])) from++;
  while (to > from && AROUND.test(text[to - 1])) to--;
  const syllable = text.slice(from, to);
  if (HELD.test(syllable)) return { tick, before: text, syllable: '', after: '' };
  return { tick, before: text.slice(0, from), syllable, after: text.slice(to) };
}

// What is sung where several syllables stand at one tick. They are sung one after the other, and the same one twice is one (a program
// that makes one track of several repeats them). But where a quarter of the ticks have different ones they are verses.
function inTurn(events) {
  const seen = new Set();
  let at = -1;
  let ticks = 0;
  let several = 0;
  const distinct = events.filter(({ tick, syllable }) => {
    if (tick !== at) seen.clear();
    at = tick;
    if (!syllable) return true;
    if (seen.has(syllable)) return false;
    seen.add(syllable);
    if (seen.size === 1) ticks++;
    if (seen.size === 2) several++;
    return true;
  });
  return 4 * several < ticks ? distinct : verseByVerse(events);
}

// Of the verses at each tick the one whose turn it is: the first when a passage comes for the first time, the second when it is repeated.
// Whoever writes them all does so at every repeat, so that what stands at a tick comes as often as the passage does (or twice as often,
// where a verse has the same words twice). How often that is most of them say.
function verseByVerse(events) {
  const verses = new Map(); // tick -> the syllables there, as one text
  for (const { tick, syllable } of events) {
    if (syllable) verses.set(tick, verses.has(tick) ? `${verses.get(tick)}${BETWEEN}${syllable}` : syllable);
  }
  const total = timesOf([...verses.values()].filter((text) => text.includes(BETWEEN)));
  const [rounds] = [...timesOf(total.values())].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] ?? [1];
  const met = new Map();
  const turns = new Map(); // tick -> which of the syllables there
  for (const [tick, text] of verses) {
    if (!total.has(text)) continue;
    const times = met.get(text) ?? 0;
    met.set(text, times + 1);
    const inARound = Math.max(1, Math.floor(total.get(text) / rounds));
    turns.set(tick, Math.floor(times / inARound) % text.split(BETWEEN).length);
  }
  let at = -1;
  let nth = 0;
  return events.filter(({ tick, syllable }) => {
    if (!syllable) return true;
    nth = tick === at ? nth + 1 : 0;
    at = tick;
    return nth === (turns.get(tick) ?? 0);
  });
}

// How often each of these comes.
function timesOf(values) {
  const times = new Map();
  for (const value of values) times.set(value, (times.get(value) ?? 0) + 1);
  return times;
}

// The syllables of one track, each with whether a line begins with it and with what parts it from the next: 'line', 'blank' or
// nothing (''). The last one ends with a line.
function syllablesOf(events) {
  const syllables = [];
  let gap = '';
  for (const { tick, before, syllable, after } of events) {
    gap += before;
    if (!syllable) continue;
    const line = NEW_LINE.test(gap);
    if (syllables.length > 0) syllables[syllables.length - 1].parted = line ? 'line' : /\s/.test(gap) ? 'blank' : '';
    syllables.push({ tick, text: syllable, line, parted: 'line' });
    gap = after;
  }
  return syllables;
}

// What says where words end: blanks, where one in ten syllables has one after it (fewer are slips: even in a language of long words it
// is one in four) and most are no more than a word (a whole line ends one in any case), and hyphens, where one in twenty ends in one and,
// if there are blanks, they are what most have that go on.
function habitsOf(syllables) {
  const count = (test) => syllables.filter(test).length;
  const blanks = count(({ parted }) => parted === 'blank');
  const hyphens = count(({ text }) => HYPHEN.test(text));
  const goingOn = count(({ text, parted }) => parted === '' || HYPHEN.test(text));
  const areLines = 2 * count(({ text }) => /\s/.test(text)) > syllables.length;
  const byBlanks = blanks > 0 && 10 * blanks >= count(({ parted }) => parted !== 'line') && !areLines;
  const byHyphens = hyphens > 0 && 20 * hyphens >= syllables.length && (!byBlanks || 4 * hyphens >= 3 * goingOn);
  return { byBlanks, byHyphens };
}

// The syllables with whether their word goes on, and without the hyphens that only say so.
function spelled(syllables, { byBlanks, byHyphens }) {
  const goesOn = ({ text, parted }, next) => {
    if (!next) return false;
    if (byHyphens) return HYPHEN.test(text);
    if (parted !== '' || lacksBlank(text, next.text)) return false;
    return byBlanks || HYPHEN.test(text) || (UNSPACED.test(text) && UNSPACED.test(next.text));
  };
  return syllables.map((one, i) => {
    const joins = goesOn(one, syllables[i + 1]);
    return { tick: one.tick, text: joins && byHyphens ? one.text.slice(0, -1) : one.text, joins, line: one.line };
  });
}

// Whether a blank was forgotten between two texts, as happens even in files made with care: a word is over after a comma or a full stop,
// and where a capital follows a small letter. (It makes two words of MacDonald, which can be read as well.)
const lacksBlank = (text, next) => /[.,;:!?\u2026]["'\u2019\u201d)]*$/.test(text) || (/\p{Ll}$/u.test(text) && /^\p{Lu}/u.test(next));

// What is sung at one tick as one entry.
function onePerTick(syllables) {
  const entries = [];
  for (const one of syllables) {
    const last = entries[entries.length - 1];
    if (last && last.tick === one.tick) {
      last.text += (last.joins ? '' : ' ') + one.text;
      last.joins = one.joins;
    } else entries.push(one);
  }
  for (const entry of entries) entry.text = cleaned(entry.text);
  return entries;
}

// ------------------------------------------------------------------------------------- voices

// The words of several tracks as one text: those of the track that has the most, and of the others what they sing in its rests.
// What they sing at the same time is mostly the same words.
function asOne(voices, ppq) {
  const [first = [], ...others] = voices.filter((voice) => areWords(voice, ppq)).sort((a, b) => b.length - a.length).slice(0, MAX_VOICES);
  return others.reduce((words, voice) => withVoice(words, voice, ppq), first);
}

// `words` with those of another voice wherever they have a rest, but not within a beat of the end or the beginning of one: there it
// is the same syllable, struck a little later or earlier. A line begins with each change of the voice.
function withVoice(words, voice, ppq) {
  const together = [];
  let at = 0;
  for (let i = 0; i <= words.length; i++) {
    const before = words[i - 1];
    const next = words[i];
    const from = before ? before.tick + ppq : 0;
    const to = next ? next.tick - ppq : Infinity;
    while (at < voice.length && voice[at].tick < from) at++;
    const start = at;
    while (at < voice.length && voice[at].tick <= to) at++;
    const isRest = !before || !next || next.tick - before.tick >= REST_BEATS * ppq;
    if (isRest && at > start) {
      if (before) before.joins = false;
      voice[start].line = true;
      voice[at - 1].joins = false;
      if (next) next.line = true;
      for (let k = start; k < at; k++) together.push(voice[k]);
    }
    if (next) together.push(next);
  }
  return together;
}

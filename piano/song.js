// The song model used everywhere in the app, how to build it from a parsed MIDI file, how to
// label its harmony, and the compact JSON form in which an earlier version kept one.

/**
 * A song as the app holds it. Ticks count from the start of the song, `ppq` of them to a quarter
 * note.
 * @typedef {object} Song
 * @property {string} id  lower-case letters, digits and single hyphens, like 'the-entertainer'
 * @property {string} title
 * @property {string} artist
 * @property {string} credit  where the arrangement comes from
 * @property {number} ppq  ticks per quarter note
 * @property {Array<{ tick: number, bpm: number }>} tempo  first entry at tick 0
 * @property {Array<{ tick: number, num: number, den: number }>} timeSignatures  first entry at tick 0
 * @property {{ tonic: string, mode: 'major' | 'minor', accidentals: number } | null} key
 *   such as { tonic: 'Bb', mode: 'minor', accidentals: -5 }
 * @property {Array<{ label: string, tick: number }>} sections  sorted; labels in title case
 *   ('Chorus', 'Verse 1')
 * @property {Array<{ tick: number, dur: number, midi: number, hand: 'R' | 'L', vel: number }>} notes
 *   sorted by tick, then midi, then hand ('L' before 'R'); `midi` is a piano key (21..108)
 * @property {Array<{ down: number, up: number }>} pedal  sustain pedal spans in ticks, sorted,
 *   not overlapping
 * @property {Array<{ tick: number, symbol: string }>} chords  harmony labels, sorted; may be empty
 * @property {Array<{ tick: number, text: string, joins: boolean, line: boolean }>} lyrics  the words that are sung to it, a
 *   syllable at each tick, sorted; empty for a song without words. `text` is what is shown: 1 to 60 characters, no blanks at its
 *   ends, no line breaks and nothing that is not seen; `joins`: the word goes on with the next one; `line`: a line of the words
 *   begins with it
 * @property {number} endTick
 */

import { cleaned, lyricsOf, MAX_SYLLABLE_LENGTH, MAX_SYLLABLES, onlySeen } from './lyrics.js';
import { CHORD_QUALITIES, chordFitter, chordSymbol, keyFromSignature, parseChord, pitchClass } from './theory.js';

const FORMAT = 'piano-follow-song';
const VERSION = 1;
const FIELDS = [
  'format', 'version', 'id', 'title', 'artist', 'credit', 'ppq', 'tempo', 'timeSignatures', 'key', 'sections', 'pedal', 'chords',
  'notes', 'endTick',
];
const FIELDS_IF_ANY = ['lyrics']; // left out of the file of a song that has none

const PIANO_LOW = 21; // A0
const PIANO_HIGH = 108; // C8
const PERCUSSION_CHANNEL = 9;
const PIANO_TRACK_NAME = /piano|klavier|clavier|keyboard|\b[rl]\.?h\b|(right|left) hand/i;
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ID_LENGTH = 64;
const MAX_TEXT_LENGTH = 200;
const MAX_LABEL_LENGTH = 60;
const MAX_PPQ = 32767; // the most a MIDI file header can say
const MIN_BPM = 1;
const MAX_BPM = 1000;
const MAX_DENOMINATOR = 64;
const PART_BARS = 8; // of a song without sections of its own: as long as a phrase or two

/**
 * The most a song may hold. A file a visitor loads is not to be trusted, and everything that is
 * built from a song (its bars and beats, its chord labels, the steps of a chart) is built
 * eagerly: these ceilings are what keeps the time and the memory that takes within bounds,
 * whatever the file holds. songFromMidi, encodeSong and decodeSong refuse what is beyond them
 * (but for the words: a MIDI file with more makes a song without any).
 * - `notes` (50000): the notes of both hands. An hour of busy piano playing has about 40000. The
 *   worst file that could be made up with this many takes about a second to turn into a song and
 *   its chart, and about 200 MB (see songFromMidi), which is why the ceiling is not higher.
 * - `beats` (50000): the length, in beats of its time signatures. Seven hours at 120 BPM. Every
 *   time signature starts a bar, so a song has no more time signatures than beats either.
 * - `struckTogether` (64): notes struck within a 64th note (`ppq / 16` ticks) of one another,
 *   which is what a chart makes one step of. Ten fingers and a roll of grace notes come to a
 *   few dozen; more than this is not a piano part.
 * - `sections` (1000): named sections.
 * - `tempoChanges` (50000): entries of `tempo`. A tempo that is written out beat by beat for an
 *   hour of music comes to some 10000.
 * - `pedalSpans` (50000): entries of `pedal`, each one press of the sustain pedal.
 * - `lyrics` (20000): entries of `lyrics`, each a syllable. More than an hour of rap.
 * @type {Readonly<{ notes: number, beats: number, struckTogether: number, sections: number,
 *   tempoChanges: number, pedalSpans: number, lyrics: number }>}
 */
export const SONG_LIMITS = Object.freeze({
  notes: 50000,
  beats: 50000,
  struckTogether: 64,
  sections: 1000,
  tempoChanges: 50000,
  pedalSpans: 50000,
  lyrics: MAX_SYLLABLES,
});
const MAX_NOTES = SONG_LIMITS.notes;
const MAX_BEATS = SONG_LIMITS.beats;
const MAX_STRUCK_TOGETHER = SONG_LIMITS.struckTogether;
const MAX_SECTIONS = SONG_LIMITS.sections;
const MAX_TEMPO_CHANGES = SONG_LIMITS.tempoChanges;
const MAX_PEDAL_SPANS = SONG_LIMITS.pedalSpans;

// ------------------------------------------------------------------------------------- bars

/**
 * The bars of a song from tick 0 to its end, as its time signatures lay them out. A time
 * signature starts a new bar where it stands, cutting the bar before it short if need be.
 *
 * A pickup is recognised when the first time signature holds for exactly one bar, and that is
 * shorter than a bar of the signature that follows: that bar is number 0. Otherwise bars count
 * from 1.
 * @param {{ ppq: number, timeSignatures: Array<{ tick: number, num: number, den: number }>, endTick: number }} song
 * @returns {Array<{ number: number, tick: number, end: number, num: number, den: number }>} at
 *   least one bar; `end` is the tick the next bar starts at (the last bar is as long as its
 *   signature says, even when the song ends inside it)
 */
export function songBars(song) {
  const bars = [];
  const songEnd = Math.max(song.endTick, 1);
  const barTicks = ({ num, den }) => num * beatTicks(song.ppq, den);
  const [first, second] = song.timeSignatures;
  const pickup = second !== undefined && second.tick - first.tick === barTicks(first) && barTicks(first) < barTicks(second);
  song.timeSignatures.forEach((signature, i) => {
    const { tick: start, num, den } = signature;
    const length = barTicks(signature);
    const next = i + 1 < song.timeSignatures.length ? song.timeSignatures[i + 1].tick : Infinity;
    for (let tick = start; tick < Math.min(next, songEnd); tick += length) {
      bars.push({ number: bars.length + (pickup ? 0 : 1), tick, end: Math.min(tick + length, next), num, den });
    }
  });
  return bars;
}

function beatTicks(ppq, den) {
  return (4 * ppq) / den;
}

/**
 * Up to where the bars of a song are counted: up to its last strike, and as far as a key is held on from there. A key that is let go less
 * than a quarter of a beat after a bar line does not make a bar of its own, and the rest at the end of a file makes none. What is struck
 * a tick before a line, or a millisecond, is on it (nearGrid in chart.js), and has its bar. So has what somebody strikes a little earlier,
 * by up to a tenth of a beat and 20 ms (`reach` in chart.js), if more than a fifth of that itself lies after the line. The last of some
 * short values comes as near to a line, but is let go there or hardly later, whatever else is held on.
 * @param {{ notes: Array<{ tick: number, dur: number }>, ppq: number, tempo: Array<{ tick: number, bpm: number }> }} song  `notes` and
 *   `tempo` sorted by tick, at least one of each
 * @returns {number} the `endTick` for songBars, not always a whole number
 */
export function endOfPlaying({ notes, ppq, tempo }) {
  const last = notes[notes.length - 1].tick;
  const { bpm } = tempo[Math.max(0, countWhile(tempo, (mark) => mark.tick <= last) - 1)];
  const early = ppq / 10 + (0.02 * bpm * ppq) / 60;
  const upTo = (end, { tick, dur }) => Math.max(end, tick + Math.min(0.8 * dur, early), tick + dur - ppq / 4);
  return notes.reduce(upTo, last + Math.floor(ppq / 400) + 1);
}

/**
 * When each note stops sounding: where its key is let go, or, when the sustain pedal is down at
 * that moment, where the pedal comes up. Never later than the next strike of the same key,
 * which starts the string afresh.
 * @param {Array<{ tick: number, dur: number, midi: number }>} notes  sorted by tick, then midi
 * @param {Array<{ down: number, up: number }>} pedal  sorted, not overlapping
 * @returns {number[]} one tick per note, in the order of `notes`
 */
export function soundEnds(notes, pedal) {
  const ends = new Array(notes.length);
  const latestOfKey = new Map();
  const downs = Float64Array.from(pedal, (span) => span.down);
  notes.forEach((note, i) => {
    const released = note.tick + note.dur;
    const span = pedal[countUpTo(downs, released) - 1];
    ends[i] = span && released < span.up ? span.up : released;
    const earlier = latestOfKey.get(note.midi);
    if (earlier !== undefined && notes[earlier].tick < note.tick) {
      // Both hands may have struck the key at once; that is one strike, and all of it ends here.
      for (let j = earlier; j >= 0 && notes[j].midi === note.midi && notes[j].tick === notes[earlier].tick; j--) {
        ends[j] = Math.min(ends[j], note.tick);
      }
    }
    latestOfKey.set(note.midi, i);
  });
  return ends;
}

/**
 * Splits notes into the groups that are struck together: a note belongs with the notes before
 * it when it starts no more than `spread` ticks after the first of them, which is how a rolled
 * chord or a smear of grace notes is written.
 * @template {{ tick: number }} T
 * @param {T[]} notes  sorted by tick
 * @param {number} spread  ticks; the app uses a 64th note (ppq / 16)
 * @returns {T[][]} the groups in order, each in the order of `notes`
 */
export function struckTogether(notes, spread) {
  const groups = [];
  for (let from = 0; from < notes.length; ) {
    let to = from + 1;
    while (to < notes.length && notes[to].tick - notes[from].tick <= spread) to++;
    groups.push(notes.slice(from, to));
    from = to;
  }
  return groups;
}

/**
 * Binary search in a sorted list: how many items at its start pass `test`, for a test that
 * passes up to some point of the list and fails from there on. The last item at or before a
 * tick is at `countWhile(items, (item) => item.tick <= tick) - 1`.
 * @template T
 * @param {ArrayLike<T>} items
 * @param {(item: T) => boolean} test
 * @returns {number} 0 to items.length
 */
export function countWhile(items, test) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (test(items[middle])) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Binary search in an ascending list of numbers: how many of them are at most `limit`. The last
 * one at or before a tick is at `countUpTo(ticks, tick) - 1`. It does what countWhile does for a
 * list of objects, and is the one to use where a long list is searched many times over: numbers
 * side by side are found several times as fast as objects that each have to be fetched.
 * @param {ArrayLike<number>} values  ascending, typically a Float64Array
 * @param {number} limit
 * @param {number} [low]  what the answer is known to be at the least, and
 * @param {number} [high]  at the most
 * @returns {number} 0 to values.length
 */
export function countUpTo(values, limit, low = 0, high = values.length) {
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle] <= limit) low = middle + 1;
    else high = middle;
  }
  return low;
}

// ------------------------------------------------------------------------------- validation

const invalid = (detail) => new Error(`Invalid song: ${detail}.`);
const isTick = (value) => Number.isInteger(value) && value >= 0;
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

// How an error message shows a wrong value: a number as it is, the start of a text in quotes,
// anything else by its kind. A message can then neither grow with the input nor fail to build.
function shown(value) {
  if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) return String(value);
  if (typeof value === 'string') return JSON.stringify(value.length > 20 ? `${value.slice(0, 20)}...` : value);
  if (Array.isArray(value)) return 'a list';
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

// Throws unless `song` is a Song as described at the top of this file, within SONG_LIMITS.
// Everything that builds a Song goes through here, so the rest of the app can rely on the ranges,
// the ordering and the ceilings. Lists are walked by index, so that a hole in one reads as a
// missing entry and is refused.
function checkSong(song) {
  checkFrame(song);
  checkContents(song);
}

// The first half of checkSong: what the song is called and how long it is. It is cheap and looks
// at no note, so songFromMidi can refuse a file for its length before it builds anything for it.
function checkFrame(song) {
  if (!isPlainObject(song)) throw invalid('it must be an object');
  if (typeof song.id !== 'string' || song.id.length > MAX_ID_LENGTH || !ID_PATTERN.test(song.id)) {
    throw invalid('"id" must be lower-case letters, digits and single hyphens, like "my-song"');
  }
  for (const field of ['title', 'artist', 'credit']) {
    if (typeof song[field] !== 'string' || song[field].length > MAX_TEXT_LENGTH) {
      throw invalid(`"${field}" must be text of at most ${MAX_TEXT_LENGTH} characters`);
    }
  }
  if (!song.title.trim()) throw invalid('"title" is empty');
  if (!Number.isInteger(song.ppq) || song.ppq < 1 || song.ppq > MAX_PPQ) throw invalid(`"ppq" must be a whole number from 1 to ${MAX_PPQ}`);
  if (!isTick(song.endTick)) throw invalid('"endTick" must be a whole number of ticks');

  checkTimeline(song.tempo, 'tempo', true);
  if (song.tempo.length > MAX_TEMPO_CHANGES) {
    throw invalid(`it has ${song.tempo.length} changes of tempo, and the most this app handles is ${MAX_TEMPO_CHANGES}`);
  }
  for (const { bpm } of song.tempo) {
    const inRange = typeof bpm === 'number' && bpm >= MIN_BPM && bpm <= MAX_BPM;
    if (!inRange) throw invalid(`a tempo of ${shown(bpm)} BPM is outside ${MIN_BPM} to ${MAX_BPM}`);
  }
  checkTimeline(song.timeSignatures, 'timeSignatures', true);
  for (const { num, den } of song.timeSignatures) {
    if (!Number.isInteger(num) || num < 1 || num > 255) throw invalid(`a time signature cannot have ${shown(num)} beats in a bar`);
    if (!Number.isInteger(den) || den < 1 || den > MAX_DENOMINATOR || (den & (den - 1)) !== 0) {
      throw invalid(`the lower number of a time signature must be 1, 2, 4, 8, 16, 32 or ${MAX_DENOMINATOR}, not ${shown(den)}`);
    }
    if ((4 * song.ppq) % den !== 0) throw invalid(`a time signature over ${den} does not fit ${song.ppq} ticks per quarter note`);
  }
  const beats = countBeats(song);
  if (beats > MAX_BEATS) throw invalid(`it is ${beats} beats long, and the longest song this app handles is ${MAX_BEATS} beats`);
}

// The second half of checkSong: everything that happens in the song.
function checkContents(song) {
  if (song.key !== null) {
    const { tonic, mode, accidentals } = isPlainObject(song.key) ? song.key : {};
    if (typeof tonic !== 'string' || !/^[A-G][b#]?$/.test(tonic)) throw invalid('the key needs a tonic like "Bb"');
    if (mode !== 'major' && mode !== 'minor') throw invalid('the key\'s mode must be "major" or "minor"');
    if (!Number.isInteger(accidentals) || accidentals < -7 || accidentals > 7) throw invalid('the key has -7 to 7 accidentals');
  }

  checkTimeline(song.sections, 'sections', false);
  if (song.sections.length > MAX_SECTIONS) {
    throw invalid(`it has ${song.sections.length} sections, and the most this app handles is ${MAX_SECTIONS}`);
  }
  for (const { label, tick } of song.sections) {
    if (typeof label !== 'string' || !label.trim() || label.length > MAX_LABEL_LENGTH) {
      throw invalid(`a section label must be text of 1 to ${MAX_LABEL_LENGTH} characters`);
    }
    if (tick > song.endTick) throw invalid(`the section "${label}" starts after the end of the song`);
  }

  if (!Array.isArray(song.notes)) throw invalid('"notes" must be a list');
  if (song.notes.length > MAX_NOTES) throw invalid(`it has ${song.notes.length} notes, and the most this app handles is ${MAX_NOTES}`);
  for (let i = 0; i < song.notes.length; i++) {
    const note = song.notes[i];
    const { tick, dur, midi, hand, vel } = isPlainObject(note) ? note : {};
    const where = `note ${i + 1}`;
    if (!isTick(tick)) throw invalid(`${where} needs a whole, non-negative tick`);
    if (!Number.isInteger(dur) || dur < 1) throw invalid(`${where} needs a length of at least 1 tick`);
    if (!Number.isInteger(midi) || midi < PIANO_LOW || midi > PIANO_HIGH) {
      throw invalid(`${where} is not a piano key (${PIANO_LOW} to ${PIANO_HIGH}): ${shown(midi)}`);
    }
    if (hand !== 'R' && hand !== 'L') throw invalid(`${where} needs the hand "R" or "L"`);
    if (!Number.isInteger(vel) || vel < 1 || vel > 127) throw invalid(`${where} needs a velocity from 1 to 127`);
    if (tick + dur > song.endTick) throw invalid(`${where} ends after the end of the song`);
    if (i > 0 && compareNotes(song.notes[i - 1], note) >= 0) {
      throw invalid(`${where} is out of order or a duplicate: notes are sorted by tick, then pitch, then hand`);
    }
  }
  const crowd = crowdedAt(song.notes, song.ppq / 16);
  if (crowd >= 0) {
    const ceiling = `${MAX_STRUCK_TOGETHER} is the most this app handles`;
    throw invalid(`more than ${MAX_STRUCK_TOGETHER} of its notes are struck together (at tick ${crowd}), and ${ceiling}`);
  }

  if (!Array.isArray(song.pedal)) throw invalid('"pedal" must be a list');
  if (song.pedal.length > MAX_PEDAL_SPANS) {
    throw invalid(`it has ${song.pedal.length} pedal spans, and the most this app handles is ${MAX_PEDAL_SPANS}`);
  }
  for (let i = 0; i < song.pedal.length; i++) {
    const { down, up } = isPlainObject(song.pedal[i]) ? song.pedal[i] : {};
    if (!isTick(down) || !isTick(up) || up <= down) throw invalid(`pedal span ${i + 1} must go down before it comes up`);
    if (up > song.endTick) throw invalid(`pedal span ${i + 1} ends after the end of the song`);
    if (i > 0 && down < song.pedal[i - 1].up) throw invalid(`pedal span ${i + 1} overlaps the one before it`);
  }

  checkTimeline(song.chords, 'chords', false);
  for (const { tick, symbol } of song.chords) {
    if (typeof symbol !== 'string' || !parseChord(symbol)) throw invalid(`${shown(symbol)} is not a chord symbol`);
    if (tick > song.endTick) throw invalid(`the chord ${symbol} comes after the end of the song`);
  }

  const { lyrics = [] } = song; // a song put together by hand need not say that it has none, as for buildChart
  checkTimeline(lyrics, 'lyrics', false);
  if (lyrics.length > MAX_SYLLABLES) {
    throw invalid(`it has ${lyrics.length} syllables, and the most this app handles is ${MAX_SYLLABLES}`);
  }
  lyrics.forEach(({ tick, text, joins, line }, i) => {
    const where = `syllable ${i + 1}`;
    if (typeof text !== 'string' || !text || text !== cleaned(text)) {
      const without = 'blanks at its ends or two together, line breaks or characters nobody sees';
      throw invalid(`${where} must be text of 1 to ${MAX_SYLLABLE_LENGTH} characters, without ${without}`);
    }
    if (typeof joins !== 'boolean' || typeof line !== 'boolean') throw invalid(`${where} needs "joins" and "line", each true or false`);
    if (tick > song.endTick) throw invalid(`${where} comes after the end of the song`);
  });
}

// A list of things that each start at a tick: whole ticks, strictly rising, and for the lists
// that describe a state (tempo, time signature) a first entry at tick 0.
function checkTimeline(list, name, fromZero) {
  if (!Array.isArray(list)) throw invalid(`"${name}" must be a list`);
  for (let i = 0; i < list.length; i++) {
    if (!isPlainObject(list[i]) || !isTick(list[i].tick)) throw invalid(`entry ${i + 1} of "${name}" needs a whole, non-negative tick`);
    if (i > 0 && list[i].tick <= list[i - 1].tick) throw invalid(`"${name}" must be sorted by tick, one entry per tick`);
  }
  if (fromZero && (list.length === 0 || list[0].tick !== 0)) throw invalid(`"${name}" must start with an entry at tick 0`);
}

// The number of beats songBars() would lay out, without laying them out.
function countBeats(song) {
  const songEnd = Math.max(song.endTick, 1);
  let beats = 0;
  song.timeSignatures.forEach(({ tick, den }, i) => {
    const next = i + 1 < song.timeSignatures.length ? song.timeSignatures[i + 1].tick : Infinity;
    const stop = Math.min(next, songEnd);
    if (stop > tick) beats += Math.ceil((stop - tick) / beatTicks(song.ppq, den));
  });
  return beats;
}

function compareNotes(a, b) {
  return a.tick - b.tick || a.midi - b.midi || (a.hand === b.hand ? 0 : a.hand === 'L' ? -1 : 1);
}

// Where more notes are struck together than a song may have (SONG_LIMITS.struckTogether): the
// tick of the first note that has that many more within `spread` ticks after it, or -1. Every
// group struckTogether() makes of these notes, or of some of them, lies within such a stretch.
function crowdedAt(notes, spread) {
  for (let from = 0, to = 0; from < notes.length; from++) {
    while (to < notes.length && notes[to].tick - notes[from].tick <= spread) to++;
    if (to - from > MAX_STRUCK_TOGETHER) return notes[from].tick;
  }
  return -1;
}

// What songFromMidi says of a file that is beyond a ceiling: what is wrong with it, in a sentence
// for whoever chose the file, and what to try instead. Nothing a file holds may be answered with
// "Invalid song", which is what encodeSong and decodeSong say of a song that is not one: the page
// passes a sentence about the file on to its visitor and keeps the other to itself.
const beyond = (what, advice) => new Error(`This MIDI file ${what}. Try ${advice}.`);
const most = (ceiling) => `and the most this app handles is ${ceiling}`;
const ONLY_THE_PIANO = 'a file with only the piano part';
const ANOTHER_FILE = 'another file of the piece';
const tooManyNotes = (count) => beyond(`has ${count} notes, ${most(MAX_NOTES)}`, `${ONLY_THE_PIANO}, or a shorter piece`);
const tooManyTogether = () =>
  beyond(`has more than ${MAX_STRUCK_TOGETHER} notes struck at the same moment, which is not a piano part`, ONLY_THE_PIANO);
const tooManyTempoChanges = (count) => beyond(`changes tempo ${count} times, ${most(MAX_TEMPO_CHANGES)}`, ANOTHER_FILE);
const tooManyPedalSpans = (count) => beyond(`presses the pedal ${count} times, ${most(MAX_PEDAL_SPANS)}`, ANOTHER_FILE);
const tooLong = (beats) =>
  beyond(`is ${beats} beats long, and the longest this app handles is ${MAX_BEATS} beats`, `a shorter piece, or ${ANOTHER_FILE}`);
const tempoOutOfRange = (bpm) =>
  beyond(`has a tempo of ${shown(bpm)} BPM, and this app handles ${MIN_BPM} to ${MAX_BPM} BPM`, ANOTHER_FILE);

// --------------------------------------------------------------------------------- from MIDI

/**
 * Builds a Song from a parsed MIDI file (the result of parseMidi).
 *
 * Hands. `hands` may map track indices to 'R', 'L' or null. A track mapped to null is left
 * out. If any track is mapped to a hand, exactly the tracks mapped to a hand are used. Otherwise
 * the tracks that have notes off the percussion channel are divided like this: two tracks are
 * the two hands, the higher-pitched one the right; one track that uses two channels is split by
 * channel the same way, and any other single track is split at a split point that follows the
 * music, starting at middle C; with more than two tracks the two whose names say piano are the
 * hands, and failing that all tracks are merged and split.
 *
 * Notes outside the piano (A0 to C8) and percussion are dropped. The pedal is that of the tracks
 * used.
 *
 * Sections come from the markers, re-cased to title case when written all in capitals or all in
 * lower case. When a whole note or more of music comes before the first marker, an 'Intro'
 * section is added in front. A song without markers is cut into parts of eight bars, because a
 * song is learnt part by part, and they are named by their bars: 'Bars 1\u20138'. The last part
 * takes a rest of fewer than four bars along (rests after the last note are not counted). A song
 * that is one such part has one section, 'Song'.
 *
 * The key comes from the first key signature. Whether it is the major or the minor key of that
 * signature is decided from the notes, because many files flag every key as major. Without a
 * signature the key is the one the notes fit best, and null when they fit none well; and since
 * many programs write C major where nobody told them the key, that one gives way too where the
 * notes fit another key far better. Chords come from labelChords().
 *
 * Words come from lyricsOf() (lyrics.js), out of the tracks used and of all others: a singer often
 * has a track of their own. Whatever is wrong with them, too many, too few or in no script that can
 * be made out, makes a song without words and is no reason to refuse the file.
 *
 * Ceilings (SONG_LIMITS). The file may come from anywhere, so what it can cost is bounded. It is
 * refused, before anything is built for it, when the tracks used hold more than 50000 notes
 * (percussion is not counted, nor are the notes of a track that is left out, as the other
 * instruments are beside two piano tracks; notes outside the piano are, though they are dropped
 * later: such a file is not a piano part), when more than 64 notes are struck together (within a
 * 64th note of one another, the two hands counted as one), when it is longer than 50000 beats,
 * when it changes tempo more than 50000 times or has a tempo outside 1 to 1000 BPM, or when the
 * tracks used press the pedal more than 50000 times. Markers that would make more than 1000
 * sections are not the sections of a piece (some programs put one on every bar): the song is cut
 * into parts then, as one without markers is. Parts are longer than eight bars, sixteen or more,
 * in a song of more than 8000 bars.
 *
 * What it says. Whatever is wrong with the file is said of the file, for whoever chose it: a
 * plain Error whose message starts 'This MIDI file' and is short (160 characters at most for
 * anything a file of two megabytes can hold). Beyond a ceiling it says what the file has, what
 * this app handles and what to try: 'This MIDI file is 60016 beats long, and the longest this
 * app handles is 50000 beats. Try a shorter piece, or another file of the piece.' With nothing
 * in it for a piano: 'This MIDI file has no notes a piano could play.' A message that starts
 * 'Invalid song:' is about the options passed (`id`, `title`, `artist`, `credit`) and never
 * about what the file holds: the page shows its visitor the first kind as it is and keeps the
 * second to itself.
 *
 * What it costs. For whatever else a file holds, and however much of it, the time this takes
 * grows about as the file does (what is kept of it is sorted). Measured with the worst files of
 * two megabytes that could be made up (50000 notes that ring for 80 beats each over 50000 beats,
 * with a tempo, a time signature and a press of the pedal on every beat; or every key of the
 * piano ringing at every one of 50000 steps), on one core of a 2.1 GHz server that had other
 * work to do, in processor time: a file is refused within an eighth of a second, or converted
 * in 0.3 to 0.6 s. parseMidi before it takes up to 0.2 s for two megabytes (0.15 s for these
 * files), and buildChart after it 0.1 to 0.35 s. That is 0.65 to 1.05 s for the three together,
 * the more the busier the machine was. By the clock it was up to half as much again with as
 * many jobs on the machine as it has cores, and two to three times as much with three times as
 * many. The process (Node) grew to between 170 and 220 MB, of which 40 MB were there before a
 * file was read; what the song and its chart hold once everything else has been collected is
 * 65 to 77 MB of it. In Chromium on the same machine, which had more jobs than cores then, the
 * three took 0.7 to 1.5 s by the clock, and the process of the page grew from the 93 MB of an
 * empty page to between 230 and 250 MB, 35 to 40 MB of it for the song and its chart.
 * An hour of dense piano music (49000 notes) took 0.3 to 0.5 s for the three and 130 MB (in
 * Chromium 0.6 to 0.8 s by the clock and 160 MB). The ceilings are what keeps it there, and
 * lower ones would refuse real pieces. The cost goes by the notes and by the keys that ring at
 * each of them (a chart lists them step by step). The same notes over 20000 beats took up to a
 * quarter less time and a tenth less memory, but beats are those of the time signature, and an
 * hour of music in 12/16 time has close to 30000. 20000 syllables on top of all that take another
 * tenth of a second or two and 10 MB, and the most that two megabytes can hold (350000 of a letter
 * each, which make a song without words) 0.3 to 0.8 s and as much memory as those files.
 * Whoever calls this with a file from outside does well to build the chart of the song once.
 *
 * @param {ReturnType<typeof import('./midifile.js').parseMidi>} parsed
 * @param {{ id?: string, title?: string, artist?: string, credit?: string,
 *           hands?: Record<number, 'R' | 'L' | null> }} [options]  `title` defaults to
 *   'Untitled', `id` to the title in lower case with hyphens, `artist` and `credit` to ''
 * @returns {Song} see the top of this file
 * @throws {Error} with a short message that says what is wrong and, where there is one, what to
 *   do about it: when the file has no notes a piano could play or is beyond one of the ceilings
 *   above ('This MIDI file ...'), when `hands` is not valid, or when `id`, `title`, `artist` or
 *   `credit` would not make a valid Song ('Invalid song: ...')
 */
export function songFromMidi(parsed, { id, title = 'Untitled', artist = '', credit = '', hands } = {}) {
  if (parsed.tempo.length > MAX_TEMPO_CHANGES) throw tooManyTempoChanges(parsed.tempo.length);
  const wild = parsed.tempo.find(({ bpm }) => !(bpm >= MIN_BPM && bpm <= MAX_BPM));
  if (wild) throw tempoOutOfRange(wild.bpm);
  const parts = handParts(parsed, hands);
  const notes = [];
  for (const part of parts) {
    for (const { tick, dur, midi, vel } of part.notes) {
      if (midi >= PIANO_LOW && midi <= PIANO_HIGH) notes.push({ tick, dur, midi, hand: part.hand, vel });
    }
  }
  if (notes.length === 0) throw new Error('This MIDI file has no notes a piano could play.');
  notes.sort(compareNotes);
  const distinct = [];
  const latestOfKey = new Map();
  for (const note of notes) {
    const last = distinct[distinct.length - 1];
    // The same key twice at once in one hand is one strike; keep the one held longer.
    if (last && compareNotes(last, note) === 0) {
      last.dur = Math.max(last.dur, note.dur);
      last.vel = Math.max(last.vel, note.vel);
      continue;
    }
    // A key has to come up before the same hand can strike it again.
    const key = 2 * note.midi + (note.hand === 'R' ? 1 : 0);
    const earlier = latestOfKey.get(key);
    if (earlier && earlier.tick + earlier.dur > note.tick) earlier.dur = note.tick - earlier.tick;
    latestOfKey.set(key, note);
    distinct.push(note);
  }

  if (crowdedAt(distinct, parsed.ppq / 16) >= 0) throw tooManyTogether();

  const endTick = distinct.reduce((end, note) => Math.max(end, note.tick + note.dur), parsed.endTick);
  const timeSignatures = parsed.timeSignatures.filter(({ den }) => (4 * parsed.ppq) % den === 0);
  if (timeSignatures.length === 0 || timeSignatures[0].tick !== 0) timeSignatures.unshift({ tick: 0, num: 4, den: 4 });
  const song = {
    id: id === undefined ? slug(title) : id,
    title,
    artist,
    credit,
    ppq: parsed.ppq,
    tempo: parsed.tempo.map(({ tick, bpm }) => ({ tick, bpm })),
    timeSignatures: timeSignatures.map(({ tick, num, den }) => ({ tick, num, den })),
    key: null,
    sections: [],
    notes: distinct,
    pedal: [],
    chords: [],
    lyrics: [],
    endTick,
  };
  // A file that is too long is refused here, before its markers and its pedal are gone through,
  // and in words about the file: checkFrame would say the same of the song.
  const beats = countBeats(song);
  if (beats > MAX_BEATS) throw tooLong(beats);
  checkFrame(song);
  song.key = keyOf(parsed.keySignatures[0], distinct);
  song.sections = markedSections(parsed.markers, distinct[0].tick, parsed.ppq, endTick) ?? partsOf(song);
  song.pedal = mergeSpans([...new Set(parts.flatMap((part) => part.tracks))].flatMap((track) => track.pedal));
  if (song.pedal.length > MAX_PEDAL_SPANS) throw tooManyPedalSpans(song.pedal.length);
  song.lyrics = lyricsOf(parsed);
  checkContents(song);
  song.chords = labelChords(song);
  return song;
}

function slug(text) {
  return (
    String(text)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, MAX_ID_LENGTH)
      .replace(/-+$/, '') || 'song'
  );
}

// Decides which notes each hand plays: a list of { hand, notes, tracks }, `tracks` being the
// tracks the notes came from.
function handParts(parsed, hands = {}) {
  for (const hand of Object.values(hands)) {
    if (hand !== 'R' && hand !== 'L' && hand !== null) {
      throw new Error(`A track's hand must be "R", "L" or null, not ${JSON.stringify(hand)}.`);
    }
  }
  const candidates = parsed.tracks
    .filter((track) => hands[track.index] !== null)
    .map((track) => ({ tracks: [track], notes: track.notes.filter((note) => note.channel !== PERCUSSION_CHANNEL) }))
    .filter((part) => part.notes.length > 0);
  const named = candidates.filter((part) => hands[part.tracks[0].index] !== undefined);
  // The tracks that are used: those given a hand, else the two whose names say piano among more
  // than two, else all of them.
  let used = candidates;
  if (named.length > 0) used = named;
  else if (candidates.length > 2) {
    const pianos = candidates.filter((part) => PIANO_TRACK_NAME.test(part.tracks[0].name));
    if (pianos.length === 2) used = pianos;
  }
  // Their notes are counted before anything is sorted, merged or split: more notes than a song
  // may have are refused at once. The notes of a track that is left out are not the song's, and
  // an orchestra around a piano part does not make the piano part too long.
  const count = used.reduce((sum, part) => sum + part.notes.length, 0);
  if (count > MAX_NOTES) throw tooManyNotes(count);
  if (named.length > 0) return named.map((part) => ({ ...part, hand: hands[part.tracks[0].index] }));
  if (candidates.length === 0) throw new Error('This MIDI file has no notes a piano could play.');

  if (used.length === 2) return highAndLow(used);
  if (used.length === 1) {
    const [{ tracks, notes }] = used;
    const channels = [...new Set(notes.map((note) => note.channel))];
    if (channels.length === 2) {
      return highAndLow(channels.map((channel) => ({ tracks, notes: notes.filter((note) => note.channel === channel) })));
    }
  }
  const tracks = used.flatMap((part) => part.tracks);
  const merged = used.flatMap((part) => part.notes).sort((a, b) => a.tick - b.tick || a.midi - b.midi);
  // splitHands tries every way of dividing the notes struck together, which only works for as many as hands can strike.
  if (crowdedAt(merged, parsed.ppq / 16) >= 0) throw tooManyTogether();
  const split = splitHands(merged, parsed.ppq);
  return ['L', 'R'].map((hand) => ({ hand, tracks, notes: split[hand] }));
}

function highAndLow([first, second]) {
  const mean = (part) => part.notes.reduce((sum, note) => sum + note.midi, 0) / part.notes.length;
  const firstIsRight = mean(first) >= mean(second);
  return [
    { ...first, hand: firstIsRight ? 'R' : 'L' },
    { ...second, hand: firstIsRight ? 'L' : 'R' },
  ];
}

// Splits one stream of notes (sorted by tick) between the hands: { L: notes, R: notes }. Each
// hand is tracked by where it last played; notes struck together go to the hands in the way that
// moves both the least, low notes to the left. The split point this implies starts at middle C
// and follows the music.
function splitHands(notes, ppq) {
  const REACH = 14; // semitones one hand can cover: a ninth, and a tenth at a stretch
  const FOLLOW = 0.5; // how far a hand's remembered position moves towards what it just played
  const position = { L: 48, R: 72 };
  const hands = { L: [], R: [] };
  for (const struck of struckTogether(notes, ppq / 16)) {
    const group = struck.slice().sort((a, b) => a.midi - b.midi);
    let best = 0;
    let bestCost = Infinity;
    // The lowest `count` notes of the group go to the left hand.
    for (let count = 0; count <= group.length; count++) {
      let cost = 0;
      group.forEach(({ midi }, i) => {
        cost += Math.abs(midi - (i < count ? position.L : position.R));
      });
      const leftSpan = count > 1 ? group[count - 1].midi - group[0].midi : 0;
      const rightSpan = count < group.length - 1 ? group[group.length - 1].midi - group[count].midi : 0;
      cost += 100 * (Math.max(0, leftSpan - REACH) + Math.max(0, rightSpan - REACH));
      if (cost < bestCost) {
        bestCost = cost;
        best = count;
      }
    }
    for (const [hand, part] of [['L', group.slice(0, best)], ['R', group.slice(best)]]) {
      if (part.length === 0) continue;
      const centre = part.reduce((sum, { midi }) => sum + midi, 0) / part.length;
      position[hand] += FOLLOW * (centre - position[hand]);
      for (const note of part) hands[hand].push(note);
    }
  }
  return hands;
}

// Sorted, non-overlapping pedal spans from the spans of several tracks. Spans that only touch
// stay apart: that is a change of pedal, which lets go of the notes.
function mergeSpans(spans) {
  const merged = [];
  for (const { down, up } of spans.slice().sort((a, b) => a.down - b.down || a.up - b.up)) {
    const last = merged[merged.length - 1];
    if (last && down < last.up) last.up = Math.max(last.up, up);
    else merged.push({ down, up });
  }
  return merged;
}

// The sections the markers of a file name, or null when they name none or too many.
function markedSections(marked, firstNoteTick, ppq, endTick) {
  const markers = marked.map(({ tick, text }) => ({ tick, text: onlySeen(text) }));
  const sections = [];
  for (let i = 0; i < markers.length; i++) {
    const { tick, text } = markers[i];
    // Two markers at one tick: the later one is the one a sequencer shows. A marker that is
    // followed at its own tick by one that has a label (a text that starts with a character
    // always has) gives way to it whatever it says, so it is not read: a file can put markers
    // by the hundred thousand on one tick.
    const next = markers[i + 1];
    if (next && next.tick === tick && /^\S/.test(next.text)) continue;
    const label = sectionLabel(text);
    if (!label || tick > endTick) continue;
    if (sections.length && sections[sections.length - 1].tick === tick) sections.pop();
    sections.push({ label, tick });
    // Markers by the thousand are not the sections of a piece; the rest need not be read.
    if (sections.length > MAX_SECTIONS) return null;
  }
  if (sections.length === 0) return null;
  // Less than a whole note before the first marker is a pickup into that section, not an intro.
  if (sections[0].tick - firstNoteTick >= 4 * ppq) sections.unshift({ label: 'Intro', tick: 0 });
  return sections.length > MAX_SECTIONS ? null : sections;
}

// The parts of a song that names no sections: eight bars each, as a pianist would count them, so
// that a pickup goes with the first. The last takes what is less than half a part along.
function partsOf(song) {
  const bars = songBars({ ...song, endTick: endOfPlaying(song) }).filter((bar) => bar.number > 0);
  const lastStrike = song.notes[song.notes.length - 1].tick;
  const played = countWhile(bars, (bar) => bar.tick <= lastStrike);
  let size = PART_BARS;
  while (played > size * MAX_SECTIONS) size *= 2;
  const starts = [0];
  for (let at = size; at + size / 2 <= played; at += size) starts.push(at);
  if (starts.length === 1) return [{ label: 'Song', tick: 0 }];
  return starts.map((from, i) => {
    const to = (starts[i + 1] ?? bars.length) - 1;
    return { label: `Bars ${bars[from].number}\u2013${bars[to].number}`, tick: i ? bars[from].tick : 0 };
  });
}

// The label of a section from the text of a marker: in title case (see titleCase) and no longer
// than a label may be. A marker can be as long as its file. Whether such a text is all in one
// case is asked of the whole of it, but only its beginning is put in title case, twice the
// length of a label to be on the safe side of letters that grow when their case changes: the
// label is the same, and megabytes of text are not gone through word by word for it.
function sectionLabel(text) {
  const head = 2 * MAX_LABEL_LENGTH;
  if (text.length <= head) return titleCase(text).slice(0, MAX_LABEL_LENGTH).trim();
  const oneCase = text === text.toUpperCase() || text === text.toLowerCase();
  return (oneCase ? titleCase(text.toLowerCase().slice(0, head)) : text).slice(0, MAX_LABEL_LENGTH).trim();
}

// 'PRE-CHORUS' and 'verse 1' become 'Pre-Chorus' and 'Verse 1'. Mixed case is somebody's choice
// and is kept.
function titleCase(text) {
  if (text !== text.toUpperCase() && text !== text.toLowerCase()) return text;
  return text.toLowerCase().replace(/(^|[^\p{L}\p{N}'])(\p{L})/gu, (match, before, letter) => before + letter.toUpperCase());
}

// Krumhansl-Kessler key profiles: how strongly each degree of the scale, counted in semitones
// from the tonic, is felt to belong to a major or a minor key.
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10, 11]; // the raised seventh is at home in it as well

// How well notes have to fit a key to be in it at all: tunes come to 0.57 and more in their own key, a chromatic scale to
// less than 0.
const KEY_FIT = 0.55;
// How much better a key fits when its tonic is the last bass: pieces end at home. Of 726 recordings of piano pieces with their
// key in the title 95.3 % are told major from minor with it (93.3 % without), and 76.4 % find their key with no signature (70.4 %).
const ENDS_AT_HOME = 0.15;
// By how much they have to fit another key better for a C major not to be believed. Of the same pieces, all given a C major,
// 6 % of those in C major or A minor lose their key this way, and 73 % of the others get theirs.
const FAR_BETTER = 0.2;
const SIGNATURES = Array.from({ length: 12 }, (_, i) => i - 6); // six flats to five sharps: every key once

// The key of a song from its key signature, if it has one, and its notes. A signature fits a major
// key and the minor key three semitones below it. Of several keys it is the one whose profile goes
// best with how long each pitch class sounds, and whose scale leaves the least of that out: keys a
// fifth apart have much the same profile, and it is one note that tells them apart. A major key and
// its relative minor share even the scale, and there the last bass has a word in it.
function keyOf(signature, notes) {
  const sounding = new Array(12).fill(0);
  for (const note of notes) sounding[pitchClass(note.midi)] += note.dur;
  const all = sounding.reduce((sum, ticks) => sum + ticks);
  const home = lastBass(notes);
  const bestOf = (signatures) => {
    let best = { fit: -Infinity };
    for (const accidentals of signatures) {
      for (const minor of [false, true]) {
        const tonic = 7 * accidentals + (minor ? 9 : 0);
        const degrees = sounding.map((_, degree) => sounding[pitchClass(tonic + degree)]);
        const inScale = (minor ? MINOR_SCALE : MAJOR_SCALE).reduce((sum, degree) => sum + degrees[degree], 0);
        const notesFit = correlation(minor ? MINOR_PROFILE : MAJOR_PROFILE, degrees) - (1 - inScale / all) / 2;
        const fit = notesFit + (pitchClass(tonic) === home ? ENDS_AT_HOME : 0);
        if (fit > best.fit) best = { fit, notesFit, key: keyFromSignature(accidentals, minor) };
      }
    }
    return best;
  };
  const said = signature ? bestOf([signature.accidentals]) : null;
  if (said && (signature.accidentals !== 0 || signature.minor)) return said.key;
  const heard = bestOf(SIGNATURES);
  if (said) return heard.fit > said.fit + FAR_BETTER ? heard.key : said.key;
  return heard.notesFit >= KEY_FIT ? heard.key : null;
}

// The pitch class of the lowest key that sounds when the last one of the piece is struck.
function lastBass(notes) {
  const end = notes.reduce((tick, note) => Math.max(tick, note.tick), 0);
  let low = Infinity;
  for (const note of notes) if (note.tick === end || note.tick + note.dur > end) low = Math.min(low, note.midi);
  return pitchClass(low);
}

function correlation(a, b) {
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const meanA = mean(a);
  const meanB = mean(b);
  let cross = 0;
  let squaresA = 0;
  let squaresB = 0;
  for (let i = 0; i < a.length; i++) {
    cross += (a[i] - meanA) * (b[i] - meanB);
    squaresA += (a[i] - meanA) ** 2;
    squaresB += (b[i] - meanB) ** 2;
  }
  return squaresA > 0 && squaresB > 0 ? cross / Math.sqrt(squaresA * squaresB) : 0;
}

// ------------------------------------------------------------------------------ chord labels

// Chord labelling works beat by beat. Each beat gets a weight for every pitch class heard in it,
// each candidate chord a score for how well it explains those weights (chordFitter), and a
// best-path search picks one chord per beat, paying a price for every change so that a chord
// needs real evidence to appear and a stray note cannot dislodge one.
//
// The ear puts together what is not struck together: a bass note and the chord after it, the notes
// of a broken chord. So what is struck is heard until something takes its place, even when its keys
// are let go before, but not beyond the bar line, where the harmony is most likely to change:
//   - what the left hand strikes, until it strikes again;
//   - a bass note under what the hand strikes above it, until the next bass or the next chord (see
//     findFigures);
//   - a chord of the right hand, until its next chord or the next bass. Its top note ends with its
//     key, as any note of the melody does, unless the chord answers a bass (see markAnswers).
// The pedal adds no weight to that: in MIDI files it is often held over more than one harmony.
//
// Weights, per note and per beat it is heard for. The left hand carries the harmony and counts in
// full, the bass under what is struck above it for half. In the right hand the top note is the
// melody and the notes under it are harmony. In a chord of three notes or more the top one belongs
// to the chord as well, and of two notes the lower one may be a second voice of the melody: these
// two count for half. So do, or a little more, the notes of a chord that the right hand breaks (see
// brokenChords), which are melody and harmony at once. Any other melody note counts for a quarter,
// half of that when it is struck off the beat, and not at all when it only passes: a single note
// that is come to by step and left by step within less than half a beat.
//
// These numbers and the ones below come from trying where the chords are known: in folk tunes under
// eighteen kinds of accompaniment, and in rags. With one of them somewhat larger or smaller nothing
// to speak of changes, or the ones lose what the others gain.
const LEFT_WEIGHT = 1;
const BASS_BELOW_WEIGHT = 0.5;
const RIGHT_CHORD_WEIGHT = 0.75;
const CHORD_OR_MELODY_WEIGHT = 0.5;
const BROKEN_CHORD_WEIGHT = 0.6;
const MELODY_WEIGHT = 0.25;
const OFF_BEAT = 0.5;
const PASSING_BEATS = 0.45; // "less than half a beat", with room for a note that comes a tick early
// A chord that the right hand breaks is a run of this many notes at least, a bar of 3/4 in eighth
// notes: shorter ones are turns of a tune. They follow each other by half a beat, with room for one
// that comes late; in 6/8 a run of eighth notes is the tune itself, as in a jig. A note of the
// chord comes back within this many strikes: a broken seventh chord has four notes to go round.
const BROKEN_CHORD_RUN = 6;
const BROKEN_CHORD_BEATS = 0.6;
const BROKEN_CHORD_ROUND = 4;
// A single note of the left hand that moves on by step within a quarter note, with room for a tick
// more, leads to the next one and counts no more than melody (see isPassing). One that takes longer
// has stayed.
const PASSING_BASS_QUARTERS = 1.1;
// A chord that the left hand breaks goes up in quarter notes or shorter ones (see isAbove). In any other
// order it takes eighth notes or shorter ones to be heard as one, or notes that come back (see isOverBass).
// Both numbers have room for a note that comes late.
const RISING_QUARTERS = 1.1;
const FIGURE_QUARTERS = 0.6;
// A bass struck this often in a bar with one note above it that moves by step is a shuffle (see
// shuffleStrikes): four strikes are half a bar of eighths. Twice over one bass is a suspension
// that resolves, and both of those are chords.
const SHUFFLE_RUN = 4;
// A note has to sound for this share of a beat to be the beat's bass, to be heard in its bar or,
// when it is held over from the beat before, to count as harmony being there at all: the pedal
// coming up a tick after the bar line does not carry the old bass over, and a note struck a tick
// before it is not heard in the old bar. It is a quarter of the beat, with room for sixteenths that
// a program has written a tenth short.
const AUDIBLE_SHARE = 0.225;
// The price of changing chord, in the units of the weights above (a left-hand triad held for a
// beat weighs 3). Harmony moves on bar lines more readily than inside the bar, and least of all
// inside the beat of three eighth notes that is felt in 6/8, 9/8 and 12/8. Were that dearer still,
// a bar of 6/8 with three chords of two eighth notes would lose its chords.
const CHANGE_ON_DOWNBEAT = 0.75;
const CHANGE_MID_BAR = 1;
const CHANGE_ELSEWHERE = 1.25;
const CHANGE_IN_BEAT = 1.5;
// A chord begins where its root is. Two notes of it are also two notes of the chord a third below,
// C and E of A minor, and with nothing against it the chord that follows would be named from where
// its first notes are. So a chord taken up on a beat that has not got its root costs this much
// more (see rootsPerBeat). With less than 0.6 an A minor still takes the C and E before it in
// places; up to 0.8 nothing to speak of changes, and from 1 on other chords are lost.
const CHANGE_WITHOUT_ROOT = 0.6;
// In a bar with neither third above a root, a chord on it is taken to have the third of the key.
// That is worth as much in a beat as a left-hand note heard for a twentieth of it: enough to tell
// major from minor, and too little to outweigh a note that is there.
const THIRD_OF_KEY = 0.05;
// The third of the key may be in the bar as a note of another chord, the C of F after a bare fifth
// on A. Then major and minor fit that fifth alike, and the chord whose third nobody plays in the
// bar loses a fifth of the above: it decides between two chords that are level, and nothing else.
const THIRD_UNHEARD = 0.01;
const HELD = 0.9; // of the beat or the bar a note is "held" for, again with room for one that is short
// Every quality except the bare fifth, which is named as a triad with the third of the key.
const LABEL_QUALITIES = CHORD_QUALITIES.filter((quality) => quality !== '5');
const LABEL_TONES = LABEL_QUALITIES.map((quality) => parseChord(`C${quality}`).intervals);
// The states of the search are the chords there are to choose from: 12 * (index into
// LABEL_QUALITIES) + root, so the simplest reading comes first and wins ties.
const STATES = LABEL_QUALITIES.length * 12;
// The third of every state, or what it has in its place, as a bit of a 12-bit mask of pitch classes.
const THIRD_BITS = Uint16Array.from({ length: STATES }, (_, state) => 1 << ((state + LABEL_TONES[Math.floor(state / 12)][1]) % 12));
// The fit of every chord at once (theory.js): fits[state].
const fitChords = chordFitter(LABEL_QUALITIES);
// The third of the chord on each note of a key, by its distance from the tonic, both in semitones;
// 0 for a note that is not in the scale. The dominant of a minor key has the leading note in it.
const THIRDS_IN_KEY = { major: [4, 0, 3, 0, 3, 4, 0, 4, 0, 3, 0, 3], minor: [3, 0, 3, 4, 0, 3, 0, 4, 4, 0, 4, 3] };
const NO_CHORD = 'N.C.';
const ANY_NOTE = 0xfff; // all twelve pitch classes, as a 12-bit mask
const FIFTH = 7; // semitones
const OCTAVE = 12;

/**
 * Labels the harmony of a song the way a lead sheet does: at most one chord change per beat, each
 * label on a beat.
 *
 * What is struck one after another within a bar is put together as the ear does it. A bass and the
 * chord after it, a broken chord or a tenth are one harmony, whether the keys are held, let go at
 * once or joined by the pedal. The left hand, the bass and long notes weigh most, and passing notes
 * are all but ignored. The simplest symbol that explains the notes is used: a seventh or a
 * suspension has to carry real weight before it is named, and G, B and D over C are G/C rather than
 * a Cmaj9 without its third. A chord is only named if two notes of its triad are heard at the same
 * moment somewhere, or all three struck one after another within a bar; a third that is missing is
 * taken from the key.
 *
 * A slash bass is written when the chord arrives over a bass note of its own (a single note or
 * octaves in the left hand, not the bottom of a chord, with nothing struck after it for a beat or
 * more) that is not the root. The slash goes again when the root arrives in the bass. Such a note
 * is meant when it is held for the rest of its bar or part of a line that moves by step. One that
 * is not has no slash if the root follows within the bar. While the chord goes on and is heard over
 * another such note at the start of a bar, that is written only if it is meant, and either a note
 * of the chord or on the way down from its root (C, C/B, Am). So a bass that goes to and fro
 * between the notes of the chord does not make a slash chord.
 *
 * A passage too thin to name, such as bare octaves or a run that both hands play in unison, keeps
 * the label before it until a whole bar of it begins on a bass note that is not in that chord.
 * That bar is 'N.C.', or, when nothing but the keynote or the fifth above it is heard in it, the
 * chord of the key on that note. A whole bar in which the left hand is silent and the right hand
 * neither plays nor breaks a chord of three different notes is 'N.C.' as well.
 *
 * @param {Song} song  only ppq, timeSignatures, key, notes, pedal and endTick are used
 * @returns {Array<{ tick: number, symbol: string }>} sorted by tick, one entry per change of
 *   harmony; symbols as theory.js parseChord reads them, spelled for the key of the song the way
 *   chordSymbol spells them
 */
export function labelChords(song) {
  const beats = beatGrid(song);
  const evidence = gatherEvidence(beats, harmonicVoices(song, beats));
  const first = evidence.total.findIndex((total) => total > 0);
  if (first < 0) return [];
  markSilentBars(beats, evidence.support);
  const path = bestPath(beats, evidence, song.key, first);
  // `heard` are the notes of the bars the chord is in.
  const symbolOf = (state, bass = null, heard = ANY_NOTE) => {
    const root = state % 12;
    const quality = LABEL_QUALITIES[Math.floor(state / 12)];
    // C, G, B and D are G over C, as long as nobody plays the E of Cmaj9.
    if (quality === 'maj9' && !(heard & THIRD_BITS[state])) return symbolOf((root + FIFTH) % 12, bass ?? root);
    // A major seventh or a ninth that is the bass is no colour of the chord, and the slash says it: C/B, C/D.
    const added = quality === 'maj7' || quality === 'add9' ? tonesOf(state)[3] : -1;
    return chordSymbol(root, bass !== null && pitchClass(bass) === added ? '' : quality, { bass, key: song.key });
  };

  const labels = [];
  const put = (i, symbol) => {
    if (labels.length === 0 || labels[labels.length - 1].symbol !== symbol) labels.push({ tick: beats[i].tick, symbol });
  };
  // A passage too thin to name may run through several chords of the path. It is judged as a
  // whole, from the beat `thinFrom` up to the beat `until`, when the walk below gets to what
  // follows it.
  let thinFrom = -1;
  const closeThinPassage = (until) => {
    for (let i = thinFrom; i >= 0 && i < until && labels.length > 0; i = beats[i].bar.to) {
      const { bar } = beats[i];
      const bass = evidence.bass[i];
      const before = parseChord(labels[labels.length - 1].symbol);
      const leaves = i === bar.from && bar.to <= until && bass && !before.pitchClasses.includes(pitchClass(bass.midi));
      // 'N.C.' has no root: with no chord in force there is nothing for the bass to leave.
      if (leaves && before.root !== null) put(i, isKeynoteAlone(bar, path[i] % 12, song.key) ? symbolOf(path[i]) : NO_CHORD);
    }
    thinFrom = -1;
  };
  for (let start = first; start < beats.length; ) {
    const { texture } = beats[start].bar;
    let end = start + 1;
    while (end < beats.length && beats[end].bar.texture === texture && path[end] === path[start]) end++;
    if (texture === 'silence') {
      closeThinPassage(start);
      put(start, NO_CHORD);
    } else if (texture === 'chords' && isHeard(evidence, beats, start, end, path[start])) {
      // The chord is written where it is first played, not on a beat of melody before it.
      let at = start;
      while (at < end && !evidence.support[at]) at++;
      if (at === end) at = start;
      closeThinPassage(start);
      let heard = 0;
      for (let i = at; i < end; i = beats[i].bar.to) heard |= beats[i].bar.heard;
      for (const { beat, bass } of slashBasses(evidence, beats, at, end, path[start])) put(beat, symbolOf(path[start], bass, heard));
    } else if (thinFrom < 0) {
      thinFrom = start;
    }
    start = end;
  }
  closeThinPassage(beats.length);
  return labels;
}

// The pitch classes of the chord of a state: its root, third (or suspension) and fifth first.
const tonesOf = (state) => LABEL_TONES[Math.floor(state / 12)].map((interval) => (state + interval) % 12);

// Whether two keys are a semitone or a whole tone apart.
const isStep = (a, b) => a !== b && Math.abs(a - b) <= 2;

// Index of the beat a tick falls in; the last beat for a tick beyond the end of the grid. It is one
// of the beats that begin in the same cell as the tick or the last one that begins before that.
function beatIndex({ ticks, cells, cellTicks }, tick) {
  const cell = Math.min(Math.floor(tick / cellTicks), cells.length - 2);
  return countUpTo(ticks, tick, cells[cell], cells[cell + 1]) - 1;
}

// One entry per beat of the song, up to the last one that begins before the song ends: where it
// starts and ends, what a chord change costs there, the index of the beat that is felt there, its
// `pulse` (in 6/8, 9/8 and 12/8 the first of three, else the beat itself), and its `bar`. That has
// the indexes of its beats, `from` the first up to `to`, and of the one in the `middle` (-1 when
// there is none), the tick it ends at, and what is found out about it later: whether the right hand
// `hasChords` in it (markAnswers), the pitch classes `heard` in it, as a 12-bit mask
// (gatherEvidence), and its `texture`, which is 'chords' unless the bar tells nothing about the
// harmony: one bare 'line' (markBareLines) or 'silence' (markSilentBars).
// The list also has `ticks`, `ends` and `lengths`, the same as plain numbers side by side: a note
// held for the whole of a long song is weighed against every beat of it. And as the beat of every
// note is looked up several times over, it has a table of where to look (see beatIndex): the song is
// cut into as many cells as it has beats, each `cellTicks` long, and `cells` says how many beats
// begin before each cell, and in its last entry how many there are.
function beatGrid(song) {
  const beats = [];
  const songEnd = Math.max(song.endTick, 1); // as in songBars
  for (const { tick: barStart, end: barEnd, num, den } of songBars(song)) {
    const length = beatTicks(song.ppq, den);
    const from = beats.length;
    const bar = { from, to: from, middle: num % 2 === 0 ? from + num / 2 : -1, end: barEnd, hasChords: false, heard: 0, texture: 'chords' };
    const isInThrees = den >= 8 && num > 3 && num % 3 === 0;
    for (let tick = barStart; tick < Math.min(barEnd, songEnd); tick += length, bar.to++) {
      const pulse = isInThrees ? bar.to - ((bar.to - from) % 3) : bar.to;
      let change = CHANGE_ELSEWHERE;
      if (bar.to === from) change = CHANGE_ON_DOWNBEAT;
      else if (bar.to === bar.middle) change = CHANGE_MID_BAR;
      else if (bar.to !== pulse) change = CHANGE_IN_BEAT;
      beats.push({ tick, end: Math.min(tick + length, barEnd), length, change, pulse, bar });
    }
  }
  beats.ticks = new Float64Array(beats.length);
  beats.ends = new Float64Array(beats.length);
  beats.lengths = new Float64Array(beats.length);
  for (let i = 0; i < beats.length; i++) {
    beats.ticks[i] = beats[i].tick;
    beats.ends[i] = beats[i].end;
    beats.lengths[i] = beats[i].length;
  }
  beats.cellTicks = songEnd / beats.length;
  beats.cells = new Int32Array(beats.length + 1).fill(beats.length);
  for (let i = 0, cell = 0; i < beats.length; i++) {
    while (cell <= Math.floor(beats.ticks[i] / beats.cellTicks)) beats.cells[cell++] = i;
  }
  return beats;
}

// The notes that say something about the harmony, as voices (see voiceOf): `all` of them, and the
// ones a bass note can come from, which are the left hand's `basses` and the right hand's `chords`,
// without the melody.
function harmonicVoices(song, beats) {
  const left = strikesOf(song, 'L', song.pedal, beats);
  // The right hand is taken as written, without the pedal: a melody smeared over the bar says
  // nothing about the harmony.
  const right = strikesOf(song, 'R', [], beats);
  markBareLines(left, right, song.ppq / 16);
  markAnswers(left, right, song.ppq / 16);
  markOwnChords(left, right, song.key, song.ppq / 16);
  const bassTicks = findFigures(left, beats, song.ppq);
  const basses = leftVoices(left, song.ppq);
  const { chords, melody } = rightVoices(right, bassTicks, beats, song.ppq);
  return { all: [...basses, ...chords, ...melody], basses, chords, overBass: chordsOverBass(left, right, beats, song.ppq) };
}

// For each beat, the pitch classes of its bass and of the chords over it from that beat on, as a
// 12-bit mask: what the left hand strikes, together or one after the other, and what the right hand
// answers a bass with, in the beats of the bar before the next one that has a bass of its own.
function chordsOverBass(left, right, beats, ppq) {
  const chords = new Uint16Array(beats.length + 1);
  const hasBass = new Uint8Array(beats.length + 1);
  let bass = null;
  let since = 0; // what is struck from that bass on
  left.forEach((strike, k) => {
    if (!isOverBass(bass, since, strike, left[k - 1], left[k + 1], ppq)) {
      hasBass[strike.beat] = 1;
      bass = strike;
      since = 0;
    }
    const struck = maskOf(strike);
    since |= struck;
    chords[strike.beat] |= struck;
  });
  for (const strike of right) {
    if (strike.isAnswer) chords[strike.beat] |= maskOf(strike);
  }
  for (let i = beats.length - 2; i >= 0; i--) {
    if (i + 1 < beats[i].bar.to && !hasBass[i + 1]) chords[i] |= chords[i + 1];
  }
  return chords;
}

// Whether a strike of the left hand goes on with what the hand plays over `bass`, the last strike
// that did not. A chord does when it is struck above that bass. Of single notes, those do
//   - that have been struck `since` that bass;
//   - that the hand goes up to soon, as it breaks a chord;
//   - that follow another single note at once, for a chord may be broken in any order;
//   - that are above the bass and lead back to a note struck since.
// But once three notes of a chord have been struck, or the bass alone again and again, any other
// note is the next bass. So is one that the hand comes down to from more than an octave above the
// bass, and one with a chord of the right hand on it, unless the hand goes up to it from one without.
function isOverBass(bass, since, strike, before, next, ppq) {
  const { tick, size, low, bar, figureEnd, isWithChord } = strike;
  if (size > 1) return figureEnd === 0;
  if (!bass || bass.bar !== bar) return false;
  const isSaid = hasThree(since) || (before !== bass && since === 1 << pitchClass(bass.low));
  const quarters = (tick - before.tick) / ppq;
  const goesUp = !isSaid && figureEnd === 0 && quarters <= RISING_QUARTERS;
  if (isWithChord) return goesUp && !before.isWithChord;
  const isAgain = (note) => Boolean(note) && (since & (1 << pitchClass(note.low))) > 0;
  if (goesUp || isAgain(strike)) return true;
  const isNext = before.size === 1 && quarters <= FIGURE_QUARTERS;
  return !isSaid && before.low <= bass.low + OCTAVE && (isNext || (low > bass.low && isAgain(next)));
}

// Whether a mask of pitch classes has three of them or more.
function hasThree(mask) {
  const others = mask & (mask - 1);
  return (others & (others - 1)) > 0;
}

// One note of the harmony: the span it is heard for and its weight. What counts as accompaniment
// (see markSilentBars) also has the beat it is struck in, `struckIn`, which is -1 for the rest, and
// the tick it sounds until by its key or the pedal, `soundsUntil`. The last two are for a note that
// the left hand strikes on its own or in octaves rather than as part of a chord (see leftVoices):
// the tick up to which the hand strikes nothing else, `aloneUntil`, and whether it is a bass that
// `isMeant`, held for the rest of its bar or part of a line. All voices are objects of one kind,
// for which the loops over all of them are faster.
const voiceOf = (start, end, midi, weight, struckIn = -1, soundsUntil = end) => (
  { start, end, midi, weight, struckIn, soundsUntil, aloneUntil: start, isMeant: false });

// The strikes of one hand: the `notes` struck together, each with the tick its key is let go at and
// the tick it rings until, which are the same without the pedal; how many pitch classes they are
// (`size`), and the lowest and the highest key (`low`, `high`); the beat and the bar they belong to.
// A strike that comes no more than a 64th note before a beat is meant for it. The rest is for
// markAnswers (`isWithChord`, `hasNewChord`, `isAnswer`, `isAnswered`), markOwnChords (`hasOwnChord`) and
// findFigures (`figureEnd`, which stays 0 for a strike that is no bass, and `inLine`).
function strikesOf(song, hand, pedal, beats) {
  const spread = song.ppq / 16;
  const notes = song.notes.filter((note) => note.hand === hand);
  const ends = soundEnds(notes, pedal);
  const played = notes.map(({ tick, dur, midi }, i) => ({ tick, midi, released: Math.min(tick + dur, ends[i]), ringsUntil: ends[i] }));
  return struckTogether(played, spread).map((group) => {
    const { tick } = group[0];
    const keys = group.map((note) => note.midi);
    const size = keys.length === 1 ? 1 : new Set(keys.map(pitchClass)).size;
    const beat = beatIndex(beats, tick + spread);
    return {
      tick, notes: group, size, low: Math.min(...keys), high: Math.max(...keys), beat, isOnBeat: tick <= beats[beat].tick + spread,
      bar: beats[beat].bar, isWithChord: false, hasNewChord: false, isAnswer: false, isAnswered: false, hasOwnChord: false,
      figureEnd: 0, inLine: false,
    };
  });
}

// Marks the bars that are one bare line: more than two notes of the left hand, one at a time, to
// which the right hand adds nothing but the same notes in other octaves. It doubles all of them,
// or some or none while they run on, by steps for the most part and by nothing wider than a third.
// A broken chord has wider gaps, and two notes may be the outline of one.
function markBareLines(left, right, spread) {
  let l = 0;
  let r = 0;
  while (l < left.length) {
    const { bar } = left[l];
    const line = [];
    while (l < left.length && left[l].bar === bar) line.push(left[l++]);
    while (r < right.length && right[r].beat < bar.from) r++;
    const above = [];
    while (r < right.length && right[r].bar === bar) above.push(right[r++]);
    if (line.length <= 2 || line.some((strike) => strike.size > 1)) continue;
    let i = 0; // the strike of the line that one of the right hand may double
    const isDouble = ({ tick, size, low }) => {
      while (i < line.length - 1 && line[i].tick < tick - spread) i++;
      return size === 1 && isSameNote(low, line[i].low) && Math.abs(line[i].tick - tick) <= spread;
    };
    if (!above.every(isDouble)) continue;
    const moves = line.slice(1).map((strike, before) => Math.abs(strike.low - line[before].low));
    const runsOn = moves.every((move) => move <= 4) && 2 * moves.filter((move) => move === 1 || move === 2).length >= moves.length;
    if (above.length === line.length || runsOn) bar.texture = 'line';
  }
}

// The pitch classes of a strike, as a 12-bit mask.
const maskOf = ({ notes }) => notes.reduce((mask, { midi }) => mask | (1 << pitchClass(midi)), 0);

// Marks the chords of the right hand that answer a bass, and that bass: a single note of the left
// hand that is struck without a chord, and the chords after it in its bar before the next one.
// Marks what the left hand strikes with a chord of the right one, whether that is a new one, of three
// notes and not the one the right hand had before, and the bars that have such chords.
function markAnswers(left, right, spread) {
  const chords = right.filter((strike) => strike.size > 1);
  for (const { bar } of chords) bar.hasChords = true;
  let c = 0;
  left.forEach((bass, k) => {
    const next = k + 1 < left.length ? left[k + 1].tick - spread : Infinity;
    while (c < chords.length && chords[c].tick < bass.tick - spread) c++;
    bass.isWithChord = c < chords.length && chords[c].tick <= bass.tick + spread;
    bass.hasNewChord = bass.isWithChord && chords[c].size > 2 && (c === 0 || maskOf(chords[c]) !== maskOf(chords[c - 1]));
    const isAlone = bass.size === 1 && !bass.isWithChord;
    for (; c < chords.length && chords[c].tick < next; c++) {
      if (isAlone && chords[c].bar === bass.bar) bass.isAnswered = chords[c].isAnswer = true;
    }
  });
}

// Marks the octaves of the left hand that have a chord of their own, though the bass goes on from
// them by step: those on a note that is not in the key, with a chord of three notes struck on them,
// like the C sharp of C7, C#dim7, D minor. A single note there is how a bass that walks gets to the
// next chord, and octaves in the key walk under a chord that goes on.
function markOwnChords(left, right, key, spread) {
  if (!key) return;
  const tonic = parseChord(key.tonic).root;
  const chords = right.filter((strike) => strike.size > 2);
  let c = 0;
  for (const strike of left) {
    while (c < chords.length && chords[c].tick < strike.tick - spread) c++;
    const isUnderChord = c < chords.length && chords[c].tick <= strike.tick + spread;
    const isInKey = THIRDS_IN_KEY[key.mode][pitchClass(strike.low - tonic)] > 0;
    strike.hasOwnChord = isUnderChord && !isInKey && strike.size === 1 && strike.notes.length > 1;
  }
}

// Whether two keys are the same note, in whatever octaves.
const isSameNote = (a, b) => pitchClass(a - b) === 0;

// Finds the figures of the left hand, each a bass and what the hand strikes above it, within a bar,
// up to the next bass (see isAbove). The strike of the bass is told where its figure ends,
// `figureEnd`, and whether it moves by step to the next bass that is another note or from the last
// one, `inLine`. Returns the ticks of the basses.
// A note that the hand comes down to is a bass, and what goes up from it is its figure. But between
// two beats, and no lower than the hand has been in the bar, it is the last note of a chord that the
// hand breaks, like the second E of C, E, G, E. What the hand strikes in the next beat may be another
// chord, and may lie above it, like G, B, D: that is no longer its figure.
function findFigures(strikes, beats, ppq) {
  const basses = [];
  let endsChord = false; // whether the last bass is such a note
  let lowest = Infinity; // of the keys struck before this one in the bar
  strikes.forEach((strike, k) => {
    const { tick, low, beat, bar, isOnBeat } = strike;
    const { pulse } = beats[beat];
    const before = strikes[k - 1];
    const bass = basses[basses.length - 1];
    lowest = before && before.bar === bar ? Math.min(lowest, before.low) : Infinity;
    const isBass = !bass || !isAbove(bass, strike, before, ppq);
    if (bass && (isBass || (endsChord && pulse > beats[bass.beat].pulse))) bass.figureEnd = Math.min(bass.figureEnd, tick);
    if (!isBass) return;
    endsChord = !(isOnBeat && beat === pulse) && lowest <= low && low < before.low;
    strike.figureEnd = bar.end;
    basses.push(strike);
  });
  for (const order of [basses, [...basses].reverse()]) {
    let last = null;
    let other = null;
    for (const bass of order) {
      if (last !== null && !isSameNote(last.low, bass.low)) other = last;
      if (other !== null && isStep(other.low, bass.low)) bass.inLine = true;
      last = bass;
    }
  }
  return Float64Array.from(basses, (bass) => bass.tick);
}

// Whether a strike of the left hand is played above the bass of the figure before it. A single note
// is when the hand goes up to it from another one. But it is the next bass when it is struck in
// octaves, and when the harmony may move on with it:
//   - when the right hand has answered the note before it;
//   - when it has a chord of the right hand on it and comes later than the notes of a broken chord;
//   - when that is a new chord, and the note before had one too or it is the middle of the bar;
//   - in the middle of the bar also when it is a step on from the note before: there a bass that
//     walks gets to the next chord.
function isAbove(bass, strike, before, ppq) {
  const { tick, bar, beat, low, size, notes, isWithChord, hasNewChord } = strike;
  if (bass.size > 1 || bar !== bass.bar || low <= bass.low + 2) return false;
  if (size > 1) return true;
  if (before.size > 1 || low <= before.low || notes.length > 1 || before.isAnswered) return false;
  const isMiddle = beat === bar.middle;
  const isLate = tick - before.tick > RISING_QUARTERS * ppq;
  return !((isWithChord && isLate) || (hasNewChord && (before.isWithChord || isMiddle)) || (isMiddle && isStep(before.low, low)));
}

// The voices of the left hand: every strike until the next one, and the basses under them.
function leftVoices(strikes, ppq) {
  const sameUntil = sameNoteUntil(strikes);
  const inShuffle = shuffleStrikes(strikes);
  const voices = [];
  let lowest = Infinity; // of the keys struck before this one in the bar
  strikes.forEach((strike, k) => {
    const { tick, size, low, beat, bar, figureEnd, inLine } = strike;
    const before = strikes[k - 1];
    const next = strikes[k + 1];
    lowest = before && before.bar === bar ? Math.min(lowest, before.low) : Infinity;
    const until = Math.min(next ? next.tick : Infinity, bar.end);
    // G, F and G again over a lower note are no passing F, but the seventh of a broken chord.
    const isSeventh = next && lowest < low && low < next.low && before.low === next.low;
    const weight = next && !isSeventh && isPassing(strike, next, ppq) ? MELODY_WEIGHT : LEFT_WEIGHT;
    for (const { midi, released, ringsUntil } of onePerPitchClass(strike)) {
      const end = Math.max(released, until);
      // In a shuffle the bass is the harmony, with the fifth above it. What else moves over it is a tune.
      const isTune = inShuffle[k] && midi !== low && pitchClass(midi - low) !== FIFTH;
      const voice = voiceOf(tick, end, midi, isTune ? MELODY_WEIGHT : weight, beat, ringsUntil);
      if (size === 1) {
        voice.aloneUntil = Math.max(end, sameUntil[k]);
        voice.isMeant = inLine || released - tick >= HELD * (bar.end - tick);
      }
      voices.push(voice);
      if (size === 1 && figureEnd > end) voices.push(voiceOf(end, figureEnd, midi, BASS_BELOW_WEIGHT));
    }
  });
  return voices;
}

// For each strike of the left hand, the tick up to which the hand goes on with that one note and no
// other: a bass that is struck again and again, or broken into octaves, is one bass all the while.
// It ends with the bar.
function sameNoteUntil(strikes) {
  const until = new Float64Array(strikes.length);
  for (let k = strikes.length - 1; k >= 0; k--) {
    const { bar, size, low } = strikes[k];
    const next = strikes[k + 1];
    const saysItAgain = next && next.bar === bar && size === 1 && next.size === 1 && isSameNote(next.low, low);
    until[k] = saysItAgain ? until[k + 1] : Math.min(next ? next.tick : Infinity, bar.end);
  }
  return until;
}

// Marks the strikes of the left hand that are part of a shuffle, with 1: one bass struck SHUFFLE_RUN
// times or more within a bar, each time with one note above it that stays or goes on by step, as
// G, A and B flat over C.
function shuffleStrikes(strikes) {
  const inShuffle = new Uint8Array(strikes.length);
  const goesOn = (before, strike) => strike.bar === before.bar && strike.low === before.low && before.size === 2 && strike.size === 2
    && Math.abs(strike.high - before.high) <= 2;
  for (let from = 0, to; from < strikes.length; from = to) {
    let moves = 0;
    for (to = from + 1; to < strikes.length && goesOn(strikes[to - 1], strikes[to]); to++) {
      if (strikes[to].high !== strikes[to - 1].high) moves++;
    }
    if (to - from >= SHUFFLE_RUN && moves > 0) inShuffle.fill(1, from, to);
  }
  return inShuffle;
}

// The same note struck in several octaves is one note of the harmony, not several: the lowest of
// them, for as long as any of them sounds.
function onePerPitchClass({ notes, size }) {
  if (notes.length === size) return notes;
  const found = [];
  for (const { midi, released, ringsUntil } of notes) {
    const same = found.find((note) => isSameNote(note.midi, midi));
    if (same) {
      same.midi = Math.min(same.midi, midi);
      same.released = Math.max(same.released, released);
      same.ringsUntil = Math.max(same.ringsUntil, ringsUntil);
    } else {
      found.push({ midi, released, ringsUntil });
    }
  }
  return found;
}

// Whether a strike of the left hand only leads to the next one: a single note that soon goes on by
// step to another, and is not held over it. Under chords the first note of a bar does not: there a
// bass says what the chord is before it walks on. Nor does one with a chord of its own.
function isPassing(strike, next, ppq) {
  const { bar, beat, isOnBeat, hasOwnChord } = strike;
  if (hasOwnChord || (bar.hasChords && isOnBeat && beat === bar.from)) return false;
  return strike.size === 1 && next.size === 1 && isStep(strike.low, next.low)
    && next.tick - strike.tick <= PASSING_BASS_QUARTERS * ppq
    && strike.notes.every((note) => note.released <= next.tick + ppq / 16);
}

// The voices of the right hand: its `chords` without their top notes, and the `melody`. `bassTicks`
// says where the left hand strikes a bass.
function rightVoices(strikes, bassTicks, beats, ppq) {
  const spread = ppq / 16;
  const chords = [];
  const melody = [];
  const brokenUntil = brokenChords(strikes, bassTicks, beats, spread);
  const nextBass = nextOf(bassTicks);
  const nextChord = nextOf(strikes.filter((strike) => strike.size > 1).map((strike) => strike.tick));
  let tune = null; // the note of the melody that is down, or was the last one down
  strikes.forEach((strike, k) => {
    const { tick, notes, size, beat, bar, isOnBeat, isAnswer } = strike;
    let top = notes[0];
    for (const note of notes) {
      if (note.midi > top.midi) top = note;
    }
    // Under a note of the melody that is still held, a chord is harmony up to its top.
    if (tune === null || tune.midi <= top.midi || tune.released <= tick + spread) tune = top;
    const stress = isOnBeat ? 1 : OFF_BEAT;
    if (size > 1) {
      const until = Math.min(nextChord(tick), nextBass(tick + spread), bar.end);
      const isFull = size >= 3;
      const struckIn = isFull ? beat : -1;
      const melodyWeight = isFull ? CHORD_OR_MELODY_WEIGHT : MELODY_WEIGHT * stress;
      const chordWeight = isFull ? RIGHT_CHORD_WEIGHT : CHORD_OR_MELODY_WEIGHT;
      for (const note of notes) {
        const { midi, released } = note;
        const goesOn = Math.max(released, until);
        if (note === tune) melody.push(voiceOf(tick, isAnswer ? goesOn : released, midi, melodyWeight, struckIn, released));
        else chords.push(voiceOf(tick, goesOn, midi, chordWeight, struckIn, released));
      }
    } else if (brokenUntil[k] > 0) {
      chords.push(voiceOf(tick, Math.max(top.released, brokenUntil[k]), top.midi, BROKEN_CHORD_WEIGHT, beat, top.released));
    } else if (!onlyPasses(strikes[k - 1], strike, strikes[k + 1], beats)) {
      // One key, possibly doubled in octaves, which adds nothing to the harmony.
      melody.push(voiceOf(tick, top.released, top.midi, MELODY_WEIGHT * stress));
    }
  });
  return { chords, melody };
}

// Whether a single note of the right hand is a passing note: come to by step and soon left by step.
function onlyPasses(before, { tick, high, beat }, next, beats) {
  return Boolean(before && next) && isStep(before.high, high) && isStep(high, next.high)
    && next.tick - tick < PASSING_BEATS * beats[beat].length;
}

// Finds the chords that the right hand breaks. For every strike of it that is a note of one, this is
// the tick up to which it is heard, and 0 for the rest. Such a chord is a run of single notes in
// quick succession within a bar that goes round the same few notes, on three keys at the least. Its
// notes are those that come back. Each is heard until it does, and the last time until a note a step
// away takes its place, the next bass comes or the bar ends.
function brokenChords(strikes, bassTicks, beats, spread) {
  const heardUntil = new Float64Array(strikes.length);
  const nextBass = nextOf(bassTicks);
  const nextStep = nextSteps(strikes);
  // Whether strike k goes on with the run from strike `from` on. The same key once more does not, nor
  // does the second of two steps on end, as in a scale or a trill.
  const goesOn = (from, k) => {
    const before = strikes[k - 1];
    const { tick, size, low, bar } = strikes[k];
    return size === 1 && before.size === 1 && bar === before.bar && low !== before.low
      && tick - before.tick <= BROKEN_CHORD_BEATS * beats[before.beat].length
      && !(k - 2 >= from && isStep(strikes[k - 2].low, before.low) && isStep(before.low, low));
  };
  // The first of the strikes from `at` up to `end` with a key that passes the test.
  const find = (at, end, test) => {
    for (let k = at; k < end; k++) {
      if (test(strikes[k].low)) return strikes[k];
    }
    return undefined;
  };
  for (let from = 0, to; from < strikes.length; from = to) {
    to = from + 1;
    while (to < strikes.length && goesOn(from, to)) to++;
    if (to - from < BROKEN_CHORD_RUN) continue;
    const [one, two] = [strikes[from].low, strikes[from + 1].low];
    if (!find(from, to, (key) => key !== one && key !== two)) continue;
    for (let k = from; k < to; k++) {
      const { tick, low, bar } = strikes[k];
      const isSame = (key) => isSameNote(key, low);
      const again = find(k + 1, Math.min(k + 1 + BROKEN_CHORD_ROUND, to), isSame);
      if (!again && !find(Math.max(from, k - BROKEN_CHORD_ROUND), k, isSame)) continue;
      heardUntil[k] = Math.min(again ? again.tick : nextStep[k], nextBass(tick + spread), bar.end);
    }
  }
  return heardUntil;
}

// For each of the strikes, the tick at which the next one a step away from it comes, by their lowest
// keys, or Infinity. A bar may be as long as the song, and one walk from its end finds them all.
function nextSteps(strikes) {
  const steps = new Float64Array(strikes.length);
  const nextOfKey = new Float64Array(PIANO_HIGH + 3).fill(Infinity); // with room for a step above the highest key
  for (let k = strikes.length - 1; k >= 0; k--) {
    const { tick, low } = strikes[k];
    steps[k] = Math.min(nextOfKey[low - 2], nextOfKey[low - 1], nextOfKey[low + 1], nextOfKey[low + 2]);
    nextOfKey[low] = tick;
  }
  return steps;
}

// A function that says which of `ticks` is the first one after a tick, or Infinity where there is
// none. They are in ascending order, and so are the ticks it is asked for.
function nextOf(ticks) {
  let i = 0;
  return (tick) => {
    while (i < ticks.length && ticks[i] <= tick) i++;
    return i < ticks.length ? ticks[i] : Infinity;
  };
}

// What is heard in each beat:
//   weights    12 numbers per beat, one per pitch class, and `total` their sum
//   support    1 for a beat with accompaniment in it
//   bass       the lowest voice of the left hand, or null (see lowestPerBeat)
//   chordBass  the lowest note of a chord of the right hand, or null
//   bassClass  the pitch class of `bass`, or failing that of `chordBass`; -1 for a beat with neither
//   struck     the set of pitch classes that the accompaniment strikes in it, as a 12-bit mask
//   roots      the set of pitch classes on which a chord can begin in it (see rootsPerBeat)
//   together   the sets of pitch classes that are heard at the same moment (see togetherPerBeat)
// What is heard in a bar is left with the bar.
function gatherEvidence(beats, voices) {
  const count = beats.length;
  const gridEnd = beats[count - 1].end;
  const weights = new Float64Array(12 * count);
  const whole = new Float64Array(12 * (count + 1)); // difference array for the beats a note covers whole
  const heard = new Uint16Array(count); // the pitch classes heard for an audible share of each beat, as 12-bit masks
  const supportChange = new Int32Array(count + 1);
  const struck = new Uint16Array(count);

  for (const { start, end, midi, weight, struckIn, soundsUntil } of voices.all) {
    if (start >= gridEnd) continue;
    const pc = pitchClass(midi);
    const from = beatIndex(beats, start);
    const to = beatIndex(beats, end - 1);
    weights[12 * from + pc] += (weight * ticksIn(start, end, beats[from])) / beats[from].length;
    if (isAudible(start, end, beats[from])) heard[from] |= 1 << pc;
    if (to !== from) {
      weights[12 * to + pc] += (weight * ticksIn(start, end, beats[to])) / beats[to].length;
      if (isAudible(start, end, beats[to])) heard[to] |= 1 << pc;
    }
    if (to > from + 1) {
      whole[12 * (from + 1) + pc] += weight;
      whole[12 * to + pc] -= weight;
    }
    if (struckIn >= 0) {
      // What is struck in a beat is there in it, however short it is.
      const last = soundsUntil === end ? to : beatIndex(beats, soundsUntil - 1);
      const lastHeard = isAudible(start, soundsUntil, beats[last]) ? last : last - 1;
      struck[struckIn] |= 1 << pc;
      supportChange[struckIn]++;
      supportChange[Math.max(struckIn, lastHeard) + 1]--;
    }
  }

  const total = new Float64Array(count);
  const support = new Uint8Array(count);
  const running = new Float64Array(12);
  let supporting = 0;
  for (let i = 0; i < count; i++) {
    supporting += supportChange[i];
    support[i] = supporting > 0 ? 1 : 0;
    for (let pc = 0; pc < 12; pc++) {
      running[pc] += whole[12 * i + pc];
      // Sums of a difference array drift by rounding; a weight that should be 0 has to read as 0.
      const weight = weights[12 * i + pc] + running[pc];
      weights[12 * i + pc] = weight > 1e-9 ? weight : 0;
      total[i] += weights[12 * i + pc];
      if (running[pc] > 1e-9) heard[i] |= 1 << pc;
    }
    beats[i].bar.heard |= heard[i];
  }
  const bass = lowestPerBeat(beats, voices.basses);
  const chordBass = lowestPerBeat(beats, voices.chords);
  const bassClass = new Int8Array(count);
  for (let i = 0; i < count; i++) {
    const lowest = bass[i] ?? chordBass[i];
    bassClass[i] = lowest ? pitchClass(lowest.midi) : -1;
  }
  const roots = rootsPerBeat(heard, struck, voices.overBass);
  return { weights, total, support, bass, chordBass, bassClass, struck, roots, together: togetherPerBeat(beats, voices.all) };
}

// For each beat, the notes that are there for a chord to begin on as its root: what is heard in the
// beat or struck in it by the accompaniment, and what the chords over its bass bring later on. A
// bass and the chord after it are one harmony, and the root may be in either: E alone, then G and
// C above it, is C major from the E on. One note with nothing over it says nothing about where a
// chord begins, and any chord may begin on it.
function rootsPerBeat(heard, struck, overBass) {
  return heard.map((mask, i) => {
    const there = mask | struck[i] | overBass[i];
    return there & (there - 1) ? there : ANY_NOTE;
  });
}

// How many ticks of a beat lie between `start` and `end`, and whether that is enough of it to be
// heard.
const ticksIn = (start, end, beat) => Math.min(end, beat.end) - Math.max(start, beat.tick);
const isAudible = (start, end, beat) => ticksIn(start, end, beat) >= AUDIBLE_SHARE * beat.length;

// For each beat, the lowest of `voices` that is heard for an audible share of it, or null.
// The voices are gone through from the lowest key up, each taking the beats that are still free,
// and a beat that is taken is stepped over from then on. So the work goes by the number of
// voices and of beats, however long the notes are and however many of them sound at once.
function lowestPerBeat(beats, voices) {
  const lowest = new Array(beats.length).fill(null);
  const { ticks, ends, lengths } = beats;
  // Where to look on from beat i for a free one: i itself while it is free, else some beat after
  // it with none free in between. A beat that a new time signature cuts so short that nothing is
  // heard in it is never free. The search ends at the index after the last beat.
  const onwards = new Int32Array(beats.length + 1).fill(beats.length);
  for (let i = 0; i < beats.length; i++) onwards[i] = ends[i] - ticks[i] >= AUDIBLE_SHARE * lengths[i] ? i : i + 1;
  const nextFree = (i) => {
    while (onwards[i] !== i) {
      onwards[i] = onwards[onwards[i]];
      i = onwards[i];
    }
    return i;
  };
  const ofKey = Array.from({ length: PIANO_HIGH + 1 }, () => []);
  for (const voice of voices) ofKey[voice.midi].push(voice);
  for (const voice of ofKey.flat()) {
    const last = beatIndex(beats, voice.end - 1);
    for (let i = nextFree(beatIndex(beats, voice.start)); i <= last; i = nextFree(i + 1)) {
      // isAudible(voice.start, voice.end, beats[i]), from the numbers of the beat.
      const audible = Math.min(voice.end, ends[i]) - Math.max(voice.start, ticks[i]) >= AUDIBLE_SHARE * lengths[i];
      if (!audible) continue;
      lowest[i] = voice;
      onwards[i] = i + 1;
    }
  }
  return lowest;
}

// For each beat, every set of pitch classes that is heard at one moment in it, as 12-bit masks:
// `masks` holds them beat after beat, those of beat i from `from[i]` up to `from[i + 1]`. Here the
// pedal does join what it keeps ringing, as in an arpeggio that comes down.
function togetherPerBeat(beats, voices) {
  // Where each voice starts and ends, as one number each: 32 times the tick, plus 16 for a start,
  // plus the pitch class. In ascending order that is by tick, and at one tick the ends before the
  // starts: a note that stops as another starts does not sound with it.
  const events = new Float64Array(2 * voices.length);
  let count = 0;
  for (const { start, end, soundsUntil, midi } of voices) {
    events[count++] = 32 * start + 16 + pitchClass(midi);
    events[count++] = 32 * Math.max(end, soundsUntil) + pitchClass(midi);
  }
  events.sort();
  const { ticks, ends } = beats;
  const masks = new Uint16Array(count / 2 + beats.length);
  const from = new Int32Array(beats.length + 1);
  const sounding = new Int32Array(12);
  let mask = 0;
  let used = 0;
  let next = 0;
  // Takes the next event into account, and says whether it was a start.
  const apply = () => {
    const event = events[next++];
    const what = event - 32 * Math.floor(event / 32);
    const pc = what & 15;
    sounding[pc] += what < 16 ? -1 : 1;
    mask = sounding[pc] > 0 ? mask | (1 << pc) : mask & ~(1 << pc);
    return what >= 16;
  };
  for (let i = 0; i < beats.length; i++) {
    from[i] = used;
    while (next < count && events[next] < 32 * ticks[i] + 16) apply();
    // What is held over from the beat before sounds together in this one too.
    if (mask) masks[used++] = mask;
    while (next < count && events[next] < 32 * ends[i]) {
      if (apply()) masks[used++] = mask;
    }
  }
  from[beats.length] = used;
  return { masks, from };
}

// Marks the bars that have no accompaniment at all, between the first and the last beat of the song
// that has some: those bars are 'N.C.'.
function markSilentBars(beats, support) {
  const firstSupport = support.indexOf(1);
  const lastSupport = support.lastIndexOf(1);
  for (let i = 0; i < beats.length; i = beats[i].bar.to) {
    const { bar } = beats[i];
    if (i > firstSupport && bar.to <= lastSupport && !support.subarray(i, bar.to).includes(1)) bar.texture = 'silence';
  }
}

// The best chord for every beat from the beat `first` on, the first one in which anything sounds:
// the path through (beat, chord) that maximises the summed fit minus the price of the changes.
function bestPath(beats, evidence, key, first) {
  const { weights, bassClass, roots } = evidence;
  const count = beats.length;
  const { withKey, againstKey } = statesByKey(key);
  const byKey = new Float64Array(STATES); // what every chord gains or loses by the key in each beat of the bar
  const none = new Float64Array(STATES);
  // To get to a state the path either stays in it or changes from the best state of the beat
  // before, so one bit per state and one state per beat are enough to trace the path back.
  const rowBytes = Math.ceil(STATES / 8);
  const stayed = new Uint8Array(count * rowBytes);
  const changedFrom = new Int16Array(count);
  let score = new Float64Array(STATES);
  let next = new Float64Array(STATES);
  const fits = new Float64Array(STATES);
  const changedTo = new Float64Array(12); // the score a path has that changes to a chord on each root
  // The best state so far: the first of those with the highest score.
  let best = 0;
  for (let i = first; i < count; i++) {
    const { bar, change } = beats[i];
    const hasChords = bar.texture === 'chords';
    changedFrom[i] = best;
    // After a bar without harmony it starts afresh.
    const changed = score[best] - (hasChords && i > 0 && beats[i - 1].bar.texture !== 'chords' ? 0 : change);
    for (let root = 0; root < 12; root++) changedTo[root] = changed - (roots[i] & (1 << root) ? 0 : CHANGE_WITHOUT_ROOT);
    const total = hasChords ? evidence.total[i] : 0;
    if (i === first || i === bar.from) {
      for (const state of withKey) byKey[state] = bar.heard & ((1 << ((state + 3) % 12)) | (1 << ((state + 4) % 12))) ? 0 : THIRD_OF_KEY;
      for (const state of againstKey) byKey[state] = bar.heard & THIRD_BITS[state] ? 0 : -THIRD_UNHEARD;
    }
    // A beat in which nothing sounds fits every chord equally: not at all.
    if (total > 0) fitChords(weights, bassClass[i] < 0 ? null : bassClass[i], fits, 12 * i);
    else fits.fill(0);
    const more = total > 0 ? byKey : none;
    const row = i * rowBytes;
    let highest = -Infinity;
    best = 0;
    for (let state = 0; state < STATES; ) {
      for (let root = 0; root < 12; root++, state++) {
        // The first chord of all is taken up like any other.
        const stay = i > first && score[state] >= changedTo[root];
        if (stay) stayed[row + (state >> 3)] |= 1 << (state & 7);
        const reached = (stay ? score[state] : changedTo[root]) + total * fits[state] + more[state];
        next[state] = reached;
        if (reached > highest) {
          highest = reached;
          best = state;
        }
      }
    }
    const done = score;
    score = next;
    next = done;
  }
  const path = new Int16Array(count);
  for (let i = count - 1, state = best; i >= 0; i--) {
    path[i] = state;
    if (!(stayed[i * rowBytes + (state >> 3)] & (1 << (state & 7)))) state = changedFrom[i];
  }
  return path;
}

// The states whose chords have the third of the key above their root, `withKey`, and those on a
// note of the key that have the other third, `againstKey`: in C major A minor and A major.
function statesByKey(key) {
  const withKey = [];
  const againstKey = [];
  const tonic = key ? parseChord(key.tonic).root : 0;
  for (let state = 0; key && state < STATES; state++) {
    const third = LABEL_TONES[Math.floor(state / 12)][1];
    const ofKey = THIRDS_IN_KEY[key.mode][pitchClass(state - tonic)];
    if (third === ofKey) withKey.push(state);
    else if (ofKey > 0 && (third === 3 || third === 4)) againstKey.push(state);
  }
  return { withKey, againstKey };
}

// Whether the triad of a chord, its root, its third (or suspension) and its fifth, is heard
// somewhere in the beats [start, end): two notes of it at the same moment, or all three struck
// within a bar, as in a chord that is broken from the top down. A line that passes two of them one
// after another does not make a chord.
function isHeard({ struck, together: { masks, from } }, beats, start, end, state) {
  const triad = tonesOf(state).slice(0, 3).reduce((mask, pc) => mask | (1 << pc), 0);
  let inBar = 0;
  for (let i = start; i < end; i++) {
    inBar = (i === beats[i].bar.from ? 0 : inBar) | (struck[i] & triad);
    if (inBar === triad) return true;
    for (let m = from[i]; m < from[i + 1]; m++) {
      const heard = masks[m] & triad;
      if (heard & (heard - 1)) return true; // more than one bit
    }
  }
  return false;
}

// Whether nothing is heard in a bar but `root`, and that is the keynote or the fifth above it, as in
// the last bar of many a tune.
function isKeynoteAlone(bar, root, key) {
  return Boolean(key) && bar.heard === 1 << root && [0, 7].includes(pitchClass(root - parseChord(key.tonic).root));
}

// The bass notes to write after the slash of a chord that is named in the beats [at, end), as
// [{ beat, bass }] from `at` on, with null where there is none to write.
function slashBasses(evidence, beats, at, end, state) {
  const { bass: basses, chordBass } = evidence;
  const root = state % 12;
  const tones = tonesOf(state);
  // Whether the bass of beat i is a bass note in its own right: struck alone or in octaves rather
  // than as the bottom of a chord, and held, or followed by nothing but the same note, for a beat.
  // With the hands crossed, a note of the left one may lie above the chord, and that is no bass.
  const isOwn = (i) => basses[i] !== null && basses[i].aloneUntil - basses[i].start >= HELD * beats[i].length
    && (chordBass[i] === null || chordBass[i].midi > basses[i].midi);
  const found = [{ beat: at, bass: isOwn(at) && pitchClass(basses[at].midi) !== root ? basses[at].midi : null }];
  for (let i = at + 1; i < end; i++) {
    const last = found[found.length - 1];
    const { bass } = last;
    if (basses[i] === null || basses[i].struckIn !== i) continue;
    const { midi, isMeant } = basses[i];
    if (pitchClass(midi) === root) {
      // The root takes over the bass when it is down where the bass is rather than up in the chord:
      // no more than an octave above the note it replaces. A note that is not meant is no bass of
      // its own if the root comes within the bar.
      if (bass === null || midi > bass + 12) continue;
      if (beats[last.beat].bar === beats[i].bar && !basses[last.beat].isMeant) last.bass = null;
      else found.push({ beat: i, bass: null });
    } else if (i === beats[i].bar.from && isOwn(i) && isMeant && midi !== bass) {
      // Under a chord that goes on, a bass is one of its notes or on the way down from its root.
      const belongs = tones.includes(pitchClass(midi)) || [1, 2].includes(pitchClass(root - midi));
      if (belongs && isHeard(evidence, beats, i, Math.min(beats[i].bar.to, end), state)) found.push({ beat: i, bass: midi });
    }
  }
  return found;
}

// -------------------------------------------------------------------------------- file format

/**
 * Converts a Song to the compact, JSON-able form it is stored in:
 *
 *   { "format": "piano-follow-song", "version": 1, "id", "title", "artist", "credit", "ppq",
 *     "tempo": [[tick, bpm]], "timeSignatures": [[tick, num, den]],
 *     "key": { "tonic", "mode", "accidentals" } | null,
 *     "sections": [[tick, label]], "pedal": [[down, up]], "chords": [[tick, symbol]],
 *     "lyrics": [[tick, text, how]],
 *     "notes": { "R": [[tick, dur, midi, vel]], "L": [[tick, dur, midi, vel]] }, "endTick" }
 *
 * The keys always come in this order, so the same song always serialises to the same text. "lyrics"
 * is there only for a song with words; `how` is 1 where the word goes on with the next syllable, 2
 * where a line begins, 3 for both and 0 for neither.
 *
 * The library keeps songs as the bytes of their files. The one that an earlier version has kept, of
 * which there is no file, is written down there in this form (`adopt` in library.js).
 * @param {Song} song
 * @returns {object} shares nothing with `song`
 * @throws {Error} when `song` is not a valid Song (the same checks as decodeSong, the ceilings of
 *   SONG_LIMITS among them)
 */
export function encodeSong(song) {
  checkSong(song);
  const notesOf = (hand) => song.notes.filter((note) => note.hand === hand).map(({ tick, dur, midi, vel }) => [tick, dur, midi, vel]);
  const lyrics = (song.lyrics ?? []).map(({ tick, text, joins, line }) => [tick, text, (joins ? 1 : 0) + (line ? 2 : 0)]);
  return {
    format: FORMAT,
    version: VERSION,
    id: song.id,
    title: song.title,
    artist: song.artist,
    credit: song.credit,
    ppq: song.ppq,
    tempo: song.tempo.map(({ tick, bpm }) => [tick, bpm]),
    timeSignatures: song.timeSignatures.map(({ tick, num, den }) => [tick, num, den]),
    key: song.key && { tonic: song.key.tonic, mode: song.key.mode, accidentals: song.key.accidentals },
    sections: song.sections.map(({ label, tick }) => [tick, label]),
    pedal: song.pedal.map(({ down, up }) => [down, up]),
    chords: song.chords.map(({ tick, symbol }) => [tick, symbol]),
    ...(lyrics.length > 0 && { lyrics }),
    notes: { R: notesOf('R'), L: notesOf('L') },
    endTick: song.endTick,
  };
}

/**
 * Converts the compact form (see encodeSong) back to a Song, checking everything on the way:
 * the format name and version, that no unknown field is present, the type and range of every
 * value, the ordering of every list, that nothing lies beyond the end of the song, and that the
 * song is within SONG_LIMITS: at most 50000 notes, 50000 beats, 64 notes struck together (within
 * a 64th note of one another), 1000 sections, 50000 changes of tempo, 50000 pedal spans and 20000
 * syllables.
 * @param {unknown} obj  what was kept, as JSON.parse returns it
 * @returns {Song} shares nothing with `obj`
 * @throws {Error} with a message that says what is wrong, on any malformed input
 */
export function decodeSong(obj) {
  if (!isPlainObject(obj)) throw invalid('it must be an object');
  if (obj.format !== FORMAT) throw invalid(`its "format" must be "${FORMAT}"`);
  if (obj.version !== VERSION) throw invalid(`this app reads version ${VERSION} of the format, not ${shown(obj.version)}`);
  checkFields(obj, FIELDS, 'the song', FIELDS_IF_ANY);
  if (obj.key !== null) checkFields(obj.key, ['tonic', 'mode', 'accidentals'], 'the key');
  checkFields(obj.notes, ['R', 'L'], '"notes"');
  // Before a note is read: a list that is far too long is not gone through to say so.
  const noteRows = (Array.isArray(obj.notes.R) ? obj.notes.R.length : 0) + (Array.isArray(obj.notes.L) ? obj.notes.L.length : 0);
  if (noteRows > MAX_NOTES) throw invalid(`it has ${noteRows} notes, and the most this app handles is ${MAX_NOTES}`);
  const handNotes = (hand) => rows(obj.notes[hand], `notes.${hand}`, 4).map(([tick, dur, midi, vel]) => ({ tick, dur, midi, hand, vel }));
  const song = {
    id: obj.id,
    title: obj.title,
    artist: obj.artist,
    credit: obj.credit,
    ppq: obj.ppq,
    tempo: rows(obj.tempo, 'tempo', 2).map(([tick, bpm]) => ({ tick, bpm })),
    timeSignatures: rows(obj.timeSignatures, 'timeSignatures', 3).map(([tick, num, den]) => ({ tick, num, den })),
    key: obj.key && { tonic: obj.key.tonic, mode: obj.key.mode, accidentals: obj.key.accidentals },
    sections: rows(obj.sections, 'sections', 2, 1).map(([tick, label]) => ({ label, tick })),
    notes: interleave(handNotes('L'), handNotes('R')),
    pedal: rows(obj.pedal, 'pedal', 2).map(([down, up]) => ({ down, up })),
    chords: rows(obj.chords, 'chords', 2, 1).map(([tick, symbol]) => ({ tick, symbol })),
    lyrics: 'lyrics' in obj ? rows(obj.lyrics, 'lyrics', 3, 1).map(syllableOf) : [],
    endTick: obj.endTick,
  };
  checkSong(song);
  return song;
}

// An object with exactly the given fields: nothing missing but what is `optional` and, so that nothing
// unexpected can ride along in a song file, nothing extra.
function checkFields(value, fields, name, optional = []) {
  if (!isPlainObject(value)) throw invalid(`${name} must be an object`);
  for (const field of fields) {
    if (!(field in value)) throw invalid(`${name} has no "${field}"`);
  }
  for (const field of Object.keys(value)) {
    if (!fields.includes(field) && !optional.includes(field)) throw invalid(`${name} has an unknown field ${shown(field)}`);
  }
}

// An entry of `lyrics` from its row in a song file.
function syllableOf([tick, text, how], i) {
  if (![0, 1, 2, 3].includes(how)) throw invalid(`entry ${i + 1} of "lyrics" must end in 0, 1, 2 or 3, not ${shown(how)}`);
  return { tick, text, joins: how % 2 === 1, line: how >= 2 };
}

// A list of fixed-width rows, as the compact form writes every list of events: numbers, and in
// the lists that hold texts (sections, chords, lyrics) one in the column `textAt`. With the types
// checked here, nothing further on meets a value of some other kind, and a hole in a list is a
// missing row.
function rows(value, name, width, textAt = -1) {
  if (!Array.isArray(value)) throw invalid(`"${name}" must be a list`);
  const types = Array.from({ length: width }, (_, i) => (i === textAt ? 'string' : 'number'));
  for (let i = 0; i < value.length; i++) {
    const row = value[i];
    if (!Array.isArray(row) || row.length !== width || !types.every((type, cell) => typeof row[cell] === type)) {
      const wanted = textAt < 0 ? `a list of ${width} numbers` : `a tick${width > 2 ? ', a text and a number' : ' and a text'}`;
      throw invalid(`entry ${i + 1} of "${name}" must be ${wanted}`);
    }
  }
  return value;
}

// Merges the two hands' note lists into one. A merge keeps each list in its own order, so a list
// that was not sorted gives a result that is not sorted, which checkSong then refuses.
function interleave(left, right) {
  const merged = [];
  let l = 0;
  let r = 0;
  while (l < left.length || r < right.length) {
    const takeLeft = r >= right.length || (l < left.length && compareNotes(left[l], right[r]) <= 0);
    merged.push(takeLeft ? left[l++] : right[r++]);
  }
  return merged;
}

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
 *   worst file that could be made up with this many takes most of a second to turn into a song
 *   and its chart, and about 200 MB (see songFromMidi), which is why the ceiling is not higher.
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
 * a tick before a line, or a millisecond, is on it (nearGrid in chart.js), and has its bar.
 * @param {Array<{ tick: number, dur: number }>} notes  sorted by tick, at least one
 * @param {number} ppq
 * @returns {number} the `endTick` for songBars, not always a whole number
 */
export function endOfPlaying(notes, ppq) {
  const lastEnd = notes.reduce((end, { tick, dur }) => Math.max(end, tick + dur), 0);
  return Math.max(notes[notes.length - 1].tick + Math.floor(ppq / 400) + 1, lastEnd - ppq / 4);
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
 * @returns {number} 0 to values.length
 */
export function countUpTo(values, limit) {
  let low = 0;
  let high = values.length;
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
 * in 0.3 to 0.55 s. parseMidi before it takes up to 0.2 s for two megabytes (0.15 s for these
 * files), and buildChart after it 0.1 to 0.35 s. That is 0.55 to 0.95 s for the three together,
 * the more the busier the machine was. By the clock it was up to half as much again with as
 * many jobs on the machine as it has cores, and two to three times as much with three times as
 * many. The process (Node) grew to between 175 and 220 MB, of which 40 MB were there before a
 * file was read; what the song and its chart hold once everything else has been collected is
 * 65 to 77 MB of it. In Chromium on the same machine, which had more jobs than cores then, the
 * three took 0.7 to 1.5 s by the clock, and the process of the page grew from the 93 MB of an
 * empty page to between 230 and 250 MB, 35 to 40 MB of it for the song and its chart.
 * An hour of dense piano music (49000 notes) took 0.25 to 0.4 s for the three and 125 MB (in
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
  const bars = songBars({ ...song, endTick: endOfPlaying(song.notes, song.ppq) }).filter((bar) => bar.number > 0);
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

// Chord labelling works beat by beat. Each beat gets a weight for every pitch class sounding in
// it, each candidate chord a score for how well it explains those weights (chordFitter), and a
// best-path search picks one chord per beat, paying a price for every change so that a chord
// needs real evidence to appear and a stray note cannot dislodge one.
//
// Weights, per note and per beat it sounds for. The left hand carries the harmony, so it counts
// in full while its keys are down, and for a quarter while only the pedal keeps a note ringing:
// by then it is fading, and the pedalling in MIDI files is too loose to set against notes that
// are struck. In a right-hand chord the top note is the melody and the notes under it are
// harmony, which count for half. A melody note counts for a quarter, half of that when it is
// struck off the beat, and not at all when it is a single note over in less than half a beat:
// that is a passing note, unless the same key is being repeated.
const LEFT_WEIGHT = 1;
const PEDAL_WEIGHT = 0.25;
const RIGHT_CHORD_WEIGHT = 0.5;
const MELODY_WEIGHT = 0.25;
const OFF_BEAT = 0.5;
const PASSING_BEATS = 0.45; // "less than half a beat", with room for notes written a tick short
// A note has to sound for this share of a beat to be the beat's bass or to count as harmony being
// there at all: the pedal coming up a tick after the bar line does not carry the old bass over.
// It is a quarter of the beat, with room for sixteenths that a program has written a tenth short.
const AUDIBLE_SHARE = 0.225;
// The price of changing chord, in the units of the weights above (a left-hand triad held for a
// beat weighs 3). Harmony moves on bar lines more readily than inside the bar.
const CHANGE_ON_DOWNBEAT = 0.75;
const CHANGE_MID_BAR = 1;
const CHANGE_ELSEWHERE = 1.25;
const HELD_BEATS = 0.9; // a bass note is "held" from one beat up, again allowing for a tick short
// A held bass note that is not in the chord is a passing note if it is over after a beat, with room
// for one that runs into the next; held longer than that, it is the bass of some other harmony.
const PASSING_BASS_BEATS = 1.1;
// Every quality except the bare fifth: two notes are not enough to put a name on the harmony.
const LABEL_QUALITIES = CHORD_QUALITIES.filter((quality) => quality !== '5');
const LABEL_TONES = LABEL_QUALITIES.map((quality) => parseChord(`C${quality}`).intervals);
const STATES = LABEL_QUALITIES.length * 12;
// The fit of every chord at once (theory.js): fits[state] for the state 12 * quality + root.
const fitChords = chordFitter(LABEL_QUALITIES);
const NO_CHORD = 'N.C.';

/**
 * Labels the harmony of a song from the notes that sound: at most one chord change per beat,
 * each label on a beat.
 *
 * The left hand, the bass and long notes weigh most, and quick passing notes in the right hand
 * are ignored. The simplest symbol that explains the notes is used: a seventh or a suspension
 * has to carry real weight before it is named. A chord is only named if its root, its third (or
 * suspension) and one more of its notes sound together at some point. A slash bass is written
 * when the chord arrives over a bass note of its own (a single note or octaves in the left hand,
 * not the bottom of a chord, held for a beat or more) that is not the root, and the slash goes
 * again when the root arrives in the bass.
 *
 * A passage too thin to name, such as bare octaves, keeps the label before it for as long as its
 * bass stays with that chord. A bass note of its own that is not a note of the chord ends the
 * label: 'N.C.' is written on the first beat of the passage that the note is heard in. The
 * exception is a passing note, one that lasts about a beat and from which the bass steps on to a
 * note of the chord, or of the chord that comes next when it leads into that. A whole bar in
 * which the left hand is silent and the right hand plays no chord of three different notes is
 * 'N.C.' as well.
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
  const silent = silentBars(beats, evidence.support);
  const path = bestPath(beats, evidence, silent);
  const symbolOf = (root, quality, bass = null) => chordSymbol(root, quality, { bass, key: song.key });

  const labels = [];
  const put = (tick, symbol) => {
    if (labels.length === 0 || labels[labels.length - 1].symbol !== symbol) labels.push({ tick, symbol });
  };
  // A passage too thin to name may run through several chords of the path. It is judged as a
  // whole, from the beat `thinFrom` up to the beat `until`, when the walk below gets to what
  // follows it: `tonesAfter` are the pitch classes of the chord named there, if one is.
  let thinFrom = -1;
  const closeThinPassage = (until, tonesAfter = []) => {
    const before = thinFrom >= 0 && labels.length > 0 ? parseChord(labels[labels.length - 1].symbol) : null;
    // 'N.C.' has no root: with no chord in force there is nothing for the bass to leave.
    const left = before && before.root !== null ? bassLeaves(evidence.bass, beats, thinFrom, until, before.pitchClasses, tonesAfter) : -1;
    if (left >= 0) put(beats[left].tick, NO_CHORD);
    thinFrom = -1;
  };
  for (let start = first; start < beats.length; ) {
    let end = start + 1;
    if (silent[start]) {
      while (end < beats.length && silent[end]) end++;
      closeThinPassage(start);
      put(beats[start].tick, NO_CHORD);
    } else {
      while (end < beats.length && !silent[end] && path[end] === path[start]) end++;
      const quality = LABEL_QUALITIES[Math.floor(path[start] / 12)];
      const root = path[start] % 12;
      if (soundsTogether(evidence, start, end, root, quality)) {
        // The chord is written where it is first played, not on a beat of melody before it.
        let at = start;
        while (at < end && !evidence.support[at]) at++;
        if (at === end) at = start;
        let slash = slashBass(evidence.bass, beats[at], at, root);
        const symbol = symbolOf(root, quality, slash);
        closeThinPassage(start, parseChord(symbol).pitchClasses);
        put(beats[at].tick, symbol);
        for (let i = at + 1; i < end && slash !== null; i++) {
          if (rootArrives(evidence.bass, beats[i], i, root, slash)) {
            slash = null;
            put(beats[i].tick, symbolOf(root, quality));
          }
        }
      } else if (thinFrom < 0) {
        thinFrom = start;
      }
    }
    start = end;
  }
  closeThinPassage(beats.length);
  return labels;
}

// Index of the beat a tick falls in; the last beat for a tick beyond the end of the grid.
const beatIndex = (beats, tick) => countUpTo(beats.ticks, tick) - 1;

// One entry per beat of the song: where it starts and ends, and what a chord change costs there.
// The list also has `ticks`, `ends` and `lengths`, the same as plain numbers side by side: the
// beat of every note is looked up in them several times over, and a note held for the whole of a
// long song is weighed against every beat of it.
function beatGrid(song) {
  const beats = [];
  for (const bar of songBars(song)) {
    const length = beatTicks(song.ppq, bar.den);
    const half = bar.num >= 4 && bar.num % 2 === 0 ? bar.num / 2 : -1;
    for (let i = 0, tick = bar.tick; tick < bar.end; i++, tick += length) {
      const change = i === 0 ? CHANGE_ON_DOWNBEAT : i === half ? CHANGE_MID_BAR : CHANGE_ELSEWHERE;
      beats.push({ tick, end: Math.min(tick + length, bar.end), length, downbeat: i === 0, change });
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
  return beats;
}

// The notes that say something about the harmony, each with the span it sounds for and its
// weight: { all: [ { start, end, midi, weight, support, alone } ], leftKeys, rightChords }.
// `support` marks what counts as accompaniment (see silentBars). `leftKeys` and `rightChords` are
// the subsets a bass note can come from; in `leftKeys`, `alone` marks a note struck on its own or
// in octaves rather than as part of a chord. The other voices have it only so that all of them are
// objects of one kind, which the loops over all of them are faster for. Within each of these lists
// no key sounds twice at once.
function harmonicVoices(song, beats) {
  const spread = song.ppq / 16;
  // The notes of one hand, each with the tick its key comes up at and the tick it rings until,
  // which are the same without the pedal.
  const played = (hand, pedal) => {
    const notes = song.notes.filter((note) => note.hand === hand);
    const ends = soundEnds(notes, pedal);
    return notes.map(({ tick, dur, midi }, i) => ({ tick, midi, released: Math.min(tick + dur, ends[i]), ringsUntil: ends[i] }));
  };
  const pitchClasses = (group) => (group.length === 1 ? 1 : new Set(group.map((note) => pitchClass(note.midi))).size);

  const leftKeys = [];
  const pedalled = [];
  for (const group of struckTogether(played('L', song.pedal), spread)) {
    const alone = pitchClasses(group) === 1;
    for (const { tick, midi, released, ringsUntil } of group) {
      leftKeys.push({ start: tick, end: released, midi, weight: LEFT_WEIGHT, support: true, alone });
      if (ringsUntil <= released) continue;
      pedalled.push({ start: released, end: ringsUntil, midi, weight: PEDAL_WEIGHT, support: true, alone: false });
    }
  }
  // The same note ringing on in several octaves is one note of the harmony, not several.
  const ringing = [];
  for (const voice of pedalled.sort((a, b) => pitchClass(a.midi) - pitchClass(b.midi) || a.start - b.start)) {
    const last = ringing[ringing.length - 1];
    if (last && pitchClass(last.midi) === pitchClass(voice.midi) && voice.start <= last.end) last.end = Math.max(last.end, voice.end);
    else ringing.push(voice);
  }

  const rightChords = [];
  const melody = [];
  const voice = ({ tick, midi, released }, weight, support) => ({ start: tick, end: released, midi, weight, support, alone: false });
  // A run of single right-hand notes on one key: the first `runSize` entries of `run`, and the
  // length of the beat its first note is in. It is only harmony if it lasts: one short note is a
  // passing note, the same key struck again and again is being insisted on.
  const run = [];
  let runSize = 0;
  let runBeatLength = 0;
  const endRun = () => {
    let length = 0;
    for (let i = 0; i < runSize; i++) length = length + run[i].end - run[i].start;
    if (runSize > 0 && length >= PASSING_BEATS * runBeatLength) {
      for (let i = 0; i < runSize; i++) melody.push(run[i]);
    }
    runSize = 0;
  };
  // The right hand is taken as written, without the pedal: a melody smeared over the bar says
  // nothing about the harmony.
  for (const group of struckTogether(played('R', []), spread)) {
    let top = group[0];
    for (const note of group) {
      if (note.midi > top.midi) top = note;
    }
    const beat = beats[beatIndex(beats, group[0].tick)];
    const stress = group[0].tick - beat.tick <= spread ? 1 : OFF_BEAT;
    const size = pitchClasses(group);
    if (size > 1) {
      for (const note of group) {
        if (note === top) melody.push(voice(note, MELODY_WEIGHT * stress, size >= 3));
        else rightChords.push(voice(note, RIGHT_CHORD_WEIGHT, size >= 3));
      }
    } else {
      // One key, possibly doubled in octaves, which adds nothing to the harmony.
      const last = runSize > 0 ? run[runSize - 1] : null;
      if (last && (last.midi !== top.midi || top.tick - last.end > song.ppq)) endRun();
      if (runSize === 0) runBeatLength = beat.length;
      run[runSize++] = voice(top, MELODY_WEIGHT * stress, false);
    }
  }
  endRun();
  return { all: [...leftKeys, ...ringing, ...rightChords, ...melody], leftKeys, rightChords };
}

// What sounds in each beat:
//   weights    12 numbers per beat, one per pitch class, and `total` their sum
//   support    1 for a beat with accompaniment in it
//   bass       the lowest left-hand key that is down in each beat (see lowestPerBeat)
//   bassClass  the pitch class of that note, or failing that of the lowest note of a right-hand
//              chord; -1 for a beat with neither
//   together   the sets of pitch classes that sound at the same moment (see togetherPerBeat)
function gatherEvidence(beats, voices) {
  const count = beats.length;
  const gridEnd = beats[count - 1].end;
  const weights = new Float64Array(12 * count);
  const whole = new Float64Array(12 * (count + 1)); // difference array for the beats a note covers whole
  const supportChange = new Int32Array(count + 1);

  for (const voice of voices.all) {
    if (voice.start >= gridEnd) continue;
    const pc = pitchClass(voice.midi);
    const from = beatIndex(beats, voice.start);
    const to = beatIndex(beats, voice.end - 1);
    weights[12 * from + pc] += (voice.weight * ticksIn(voice, beats[from])) / beats[from].length;
    if (to !== from) weights[12 * to + pc] += (voice.weight * ticksIn(voice, beats[to])) / beats[to].length;
    if (to > from + 1) {
      whole[12 * (from + 1) + pc] += voice.weight;
      whole[12 * to + pc] -= voice.weight;
    }
    if (voice.support) {
      const firstHeard = isAudible(voice, beats[from]) ? from : from + 1;
      const lastHeard = isAudible(voice, beats[to]) ? to : to - 1;
      if (firstHeard <= lastHeard) {
        supportChange[firstHeard]++;
        supportChange[lastHeard + 1]--;
      }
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
    }
  }
  const bass = lowestPerBeat(beats, voices.leftKeys);
  const chordBass = lowestPerBeat(beats, voices.rightChords);
  const bassClass = new Int8Array(count);
  for (let i = 0; i < count; i++) {
    const lowest = bass.midi[i] >= 0 ? bass.midi[i] : chordBass.midi[i];
    bassClass[i] = lowest >= 0 ? pitchClass(lowest) : -1;
  }
  return { weights, total, support, bass, bassClass, together: togetherPerBeat(beats, voices.all) };
}

// How many ticks of a beat a voice sounds for, and whether that is enough of it to be heard.
const ticksIn = (voice, beat) => Math.min(voice.end, beat.end) - Math.max(voice.start, beat.tick);
const isAudible = (voice, beat) => ticksIn(voice, beat) >= AUDIBLE_SHARE * beat.length;

// For each beat, the lowest of `voices` that sounds for an audible share of it: its `midi` (-1
// when there is none), the `start` and `end` of that note, and whether it was struck `alone`.
// The voices are gone through from the lowest key up, each taking the beats that are still free,
// and a beat that is taken is stepped over from then on. So the work goes by the number of
// voices and of beats, however long the notes are and however many of them sound at once.
function lowestPerBeat(beats, voices) {
  const midi = new Int16Array(beats.length).fill(-1);
  const start = new Float64Array(beats.length);
  const end = new Float64Array(beats.length);
  const alone = new Uint8Array(beats.length);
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
  for (const voice of voices.slice().sort((a, b) => a.midi - b.midi)) {
    const last = beatIndex(beats, voice.end - 1);
    for (let i = nextFree(beatIndex(beats, voice.start)); i <= last; i = nextFree(i + 1)) {
      // isAudible(voice, beats[i]), from the numbers of the beat.
      const audible = Math.min(voice.end, ends[i]) - Math.max(voice.start, ticks[i]) >= AUDIBLE_SHARE * lengths[i];
      if (!audible) continue;
      midi[i] = voice.midi;
      start[i] = voice.start;
      end[i] = voice.end;
      alone[i] = voice.alone ? 1 : 0;
      onwards[i] = i + 1;
    }
  }
  return { midi, start, end, alone };
}

// For each beat, every set of pitch classes that sounds at one moment in it, as 12-bit masks:
// `masks` holds them beat after beat, those of beat i from `from[i]` up to `from[i + 1]`.
function togetherPerBeat(beats, voices) {
  // Where each voice starts and ends, as one number each: 32 times the tick, plus 16 for a start,
  // plus the pitch class. In ascending order that is by tick, and at one tick the ends before the
  // starts: a note that stops as another starts does not sound with it.
  const events = new Float64Array(2 * voices.length);
  let count = 0;
  for (const { start, end, midi } of voices) {
    if (end > start) {
      events[count++] = 32 * start + 16 + pitchClass(midi);
      events[count++] = 32 * end + pitchClass(midi);
    }
  }
  events.subarray(0, count).sort();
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

// Marks the beats of every bar that has no accompaniment at all, between the first and the last
// beat of the song that has some: those bars are 'N.C.'.
function silentBars(beats, support) {
  const silent = new Uint8Array(beats.length);
  const firstSupport = support.indexOf(1);
  const lastSupport = support.lastIndexOf(1);
  for (let start = 0; start < beats.length; ) {
    let end = start + 1;
    while (end < beats.length && !beats[end].downbeat) end++;
    if (start > firstSupport && end <= lastSupport && !support.subarray(start, end).includes(1)) silent.fill(1, start, end);
    start = end;
  }
  return silent;
}

// The best chord for every beat: the path through (beat, chord) that maximises the summed fit
// minus the price of the changes. A state is 12 * (index into LABEL_QUALITIES) + root, so the
// simplest reading comes first and wins ties.
function bestPath(beats, evidence, silent) {
  const count = beats.length;
  // To get to a state the path either stays in it or changes from the best state of the beat
  // before, so one bit per state and one state per beat are enough to trace the path back.
  const rowBytes = Math.ceil(STATES / 8);
  const stayed = new Uint8Array(count * rowBytes);
  const changedFrom = new Int16Array(count);
  let score = new Float64Array(STATES);
  let next = new Float64Array(STATES);
  const fits = new Float64Array(STATES);
  // The best state so far: the first of those with the highest score.
  let best = 0;
  for (let i = 0; i < count; i++) {
    changedFrom[i] = best;
    // After a bar of nothing the harmony starts afresh.
    const changed = score[best] - (i > 0 && silent[i - 1] && !silent[i] ? 0 : beats[i].change);
    const total = silent[i] ? 0 : evidence.total[i];
    // A beat in which nothing sounds fits every chord equally: not at all.
    if (total > 0) fitChords(evidence.weights, evidence.bassClass[i] < 0 ? null : evidence.bassClass[i], fits, 12 * i);
    else fits.fill(0);
    const row = i * rowBytes;
    let highest = -Infinity;
    best = 0;
    for (let state = 0; state < STATES; state++) {
      const stay = score[state] >= changed;
      if (stay) stayed[row + (state >> 3)] |= 1 << (state & 7);
      const reached = (stay ? score[state] : changed) + total * fits[state];
      next[state] = reached;
      if (reached > highest) {
        highest = reached;
        best = state;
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

// Whether, somewhere in the beats [start, end), the chord's root, its third (or suspension) and
// one more of its notes sound at the same moment. Three notes make a chord; a bass line that
// passes its notes one after another does not.
function soundsTogether({ together }, start, end, root, quality) {
  const tones = LABEL_TONES[LABEL_QUALITIES.indexOf(quality)].map((interval) => 1 << ((root + interval) % 12));
  const core = tones[0] | tones[1];
  for (let m = together.from[start]; m < together.from[end]; m++) {
    const mask = together.masks[m];
    if ((mask & core) === core && tones.filter((tone) => mask & tone).length >= 3) return true;
  }
  return false;
}

// The bass note of beat i (a MIDI number) if it is a bass note in its own right, or null: the
// lowest key down in the left hand, struck alone or in octaves rather than as the bottom of a
// chord, and held.
function ownBass(bass, beat, i) {
  const held = bass.end[i] - bass.start[i] >= HELD_BEATS * beat.length;
  return bass.midi[i] >= 0 && bass.alone[i] && held ? bass.midi[i] : null;
}

// The bass note (a MIDI number) to write after a slash for a chord first played in beat i, or
// null: a bass note in its own right that is not the root.
function slashBass(bass, beat, i, root) {
  const midi = ownBass(bass, beat, i);
  return midi !== null && pitchClass(midi) !== root ? midi : null;
}

// Where the bass leaves a chord in the beats [start, end) of a passage too thin to name: the
// index of the first beat in which a bass note in its own right that is not one of the chord's
// `tones` (pitch classes) is heard, or -1 when the bass stays with the chord. A passing note does
// not count: one that is over after a beat, with the bass going on by step to a note of the
// harmony it arrives in. That is the same chord inside the passage, and from its end on the
// chord that follows, whose pitch classes are `tonesAfter`.
function bassLeaves(bass, beats, start, end, tones, tonesAfter) {
  for (let i = start; i < end; i++) {
    const midi = ownBass(bass, beats[i], i);
    if (midi === null || tones.includes(pitchClass(midi))) continue;
    const note = { start: bass.start[i], end: bass.end[i] };
    // What the bass goes on to: the bass note of the first beat that has another one, if any.
    let next = i + 1;
    while (next < beats.length && bass.midi[next] === midi && bass.start[next] === note.start) next++;
    const after = next < beats.length ? bass.midi[next] : -1;
    const brief = note.end - note.start <= PASSING_BASS_BEATS * beats[i].length;
    const arrivesIn = next < end ? tones : tonesAfter;
    if (brief && after >= 0 && arrivesIn.includes(pitchClass(after)) && isStep(midi, after)) continue;
    // Struck late in a beat, a note is heard before the first beat in which it is the lowest.
    let heard = i;
    while (heard > start && isAudible(note, beats[heard - 1])) heard--;
    return heard;
  }
  return -1;
}

// Whether two notes are a semitone or a whole tone apart, in whatever octaves.
const isStep = (a, b) => [1, 2, 10, 11].includes(pitchClass(a - b));

// Whether the root of a chord written over the bass note `slash` takes over the bass in beat i:
// struck in the beat, the lowest note sounding, and down where the bass is rather than up in the
// chord (no more than an octave above the note it replaces).
function rootArrives(bass, beat, i, root, slash) {
  const midi = bass.midi[i];
  return midi >= 0 && pitchClass(midi) === root && bass.start[i] >= beat.tick && midi <= slash + 12;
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
